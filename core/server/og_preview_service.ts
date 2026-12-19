/**
 * Dynamic server-side compressed JPEG screenshot capture and caching service for OpenGraph embeds.
 *
 * Maintains a lazy, idle-expiring headless Chromium instance via `puppeteer-core` with bounded
 * concurrency, single-flight deduplication, two-tier RAM/disk caching, and authoritative Deck.gl
 * layer readiness checks.
 *
 * @module core/server/og_preview_service
 */

import fs from 'fs'
import path from 'path'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { buildCanonicalCapturePath, parseUrlState } from '../framework/utils/url_state.ts'
import { computePreviewHash, loadOgConfig, type OgConfig } from './og_meta_service.ts'

export interface OgPreviewResult {
  buffer: Buffer
  cache_hit: boolean
  etag: string
  is_fallback: boolean
  is_now: boolean
}

export interface OgPreviewRequestOptions {
  config_dir: string
  local_origin: string
  root_dir: string
  target_path: string
}

let MAX_RAM_CACHE_ENTRIES = 64

let active_capture_count = 0
let browser_idle_timer: NodeJS.Timeout | null = null
let browser_launch_promise: Promise<Browser | null> | null = null
let capture_wait_queue: Array<() => void> = []
let in_flight_captures = new Map<string, Promise<Buffer | null>>()
let ram_jpeg_cache = new Map<string, { buffer: Buffer; cached_at_ms: number; etag: string }>()
let warm_browser: Browser | null = null


/**
 * Acquires a concurrency slot for headless preview capture.
 *
 * @param {number} arg0_max_concurrency
 *
 * @returns {Promise<void>}
 */
function acquireCaptureSlot (arg0_max_concurrency: number): Promise<void> {
  //Convert from parameters
  let max_concurrency = Math.max(1, arg0_max_concurrency)

  //Guard clauses
  if (active_capture_count < max_concurrency) {
    active_capture_count++
    return Promise.resolve()
  }

  //Return statement
  return new Promise<void>((arg0_resolve) => {
    capture_wait_queue.push(() => {
      active_capture_count++
      arg0_resolve()
    })
  })
}


/**
 * Captures a single compressed 1200x630 JPEG screenshot of a canonical Dataview URL using headless Chrome.
 *
 * @param {string} arg0_canonical_path
 * @param {string} arg1_local_origin
 * @param {OgConfig} arg2_og_cfg
 *
 * @returns {Promise<Buffer | null>}
 */
async function capturePreviewBufferAsync (
  arg0_canonical_path: string,
  arg1_local_origin: string,
  arg2_og_cfg: OgConfig
): Promise<Buffer | null> {
  //Convert from parameters
  let canonical_path = arg0_canonical_path
  let local_origin = arg1_local_origin.replace(/\/+$/, '')
  let og_cfg = arg2_og_cfg

  //Declare local instance variables
  let browser: Browser | null = null
  let capture_h = og_cfg.capture_height || 630
  let capture_q = Math.max(40, Math.min(95, og_cfg.capture_jpeg_quality || 82))
  let capture_w = og_cfg.capture_width || 1200
  let page: Page | null = null
  let separator = canonical_path.includes('?') ? '&' : '?'
  let target_url = `${local_origin}${canonical_path}${separator}og_capture=1`
  let timeout_ms = Math.max(5000, og_cfg.capture_timeout_ms || 14000)

  //Function body
  await acquireCaptureSlot(og_cfg.capture_concurrency || 2)
  clearBrowserIdleTimer()

  try {
    browser = await getOrLaunchBrowserAsync(og_cfg)
    if (!browser)
      return null

    page = await browser.newPage()
    await page.setViewport({
      deviceScaleFactor: 1,
      height: capture_h,
      width: capture_w,
    })

    //Suppress verbose console spam but surface fatal WebGL errors in server logs
    page.on('pageerror', (arg0_err) => {
      console.warn('[OgPreviewService] Capture page error:', arg0_err)
    })

    let start_ms = Date.now()
    await page.goto(target_url, {
      timeout: Math.min(9000, timeout_ms),
      waitUntil: 'domcontentloaded',
    })

    //Wait for DeckGL canvas and initial layers registry
    let elapsed_after_goto = Date.now() - start_ms
    let remain_ms = Math.max(1500, timeout_ms - elapsed_after_goto - 1500)
    await page.waitForFunction(
      'Boolean(document.querySelector("#deckgl-overlay")) && Boolean(window.__ogCaptureStatus)',
      { timeout: Math.min(6000, remain_ms) }
    ).catch(() => {})

    //Phase 1: Wait for all active data layers AND basemap tiles AND DeckGL render
    let phase1_budget = Math.max(1500, timeout_ms - (Date.now() - start_ms) - 1800)
    let all_ready = false
    try {
      await page.waitForFunction(
        'Boolean(window.__ogCaptureStatus && window.__ogCaptureStatus.allReady === true)',
        { polling: 60, timeout: phase1_budget }
      )
      all_ready = true
    } catch {
      //Phase 2: If only external basemap tiles were slow, wait briefly for core data layers to finish
      let phase2_budget = Math.max(500, timeout_ms - (Date.now() - start_ms) - 800)
      if (phase2_budget > 300) {
        await page.waitForFunction(
          'Boolean(window.__ogCaptureStatus && window.__ogCaptureStatus.dataReady === true && window.__ogCaptureStatus.deckRendered === true)',
          { polling: 60, timeout: phase2_budget }
        ).catch(() => {})
      }
    }

    //Force final WebGL redraw and allow two composited frames so labels, rasters, and borders settle cleanly
    await page.evaluate(`(function () {
      try {
        var deck_wrap = window.deck;
        var deck_inst = (deck_wrap && deck_wrap.deck) ? deck_wrap.deck : deck_wrap;
        if (deck_inst && typeof deck_inst.redraw === 'function')
          deck_inst.redraw('og-preview-final');
      } catch (e) {}
      return new Promise(function (resolve) {
        requestAnimationFrame(function () {
          requestAnimationFrame(function () { resolve(true); });
        });
      });
    })()`).catch(() => {})

    await new Promise<void>((arg0_resolve) => {
      setTimeout(arg0_resolve, all_ready ? 120 : 250)
    })

    let shot = await page.screenshot({
      encoding: 'binary',
      quality: capture_q,
      type: 'jpeg',
    })

    let jpeg_buf = Buffer.isBuffer(shot) ? shot : Buffer.from(shot)

    //Return statement
    return jpeg_buf.length > 512 ? jpeg_buf : null
  } catch (arg0_err) {
    console.error(`[OgPreviewService] Failed capturing preview for ${canonical_path}:`, arg0_err)
    return null
  } finally {
    if (page) {
      await page.close().catch(() => {})
    }
    releaseCaptureSlot()
    scheduleBrowserIdleShutdown(og_cfg.capture_browser_idle_ms || 300000)
  }
}


/**
 * Clears any pending browser idle shutdown timer.
 *
 * @returns {void}
 */
function clearBrowserIdleTimer (): void {
  //Function body
  if (browser_idle_timer) {
    clearTimeout(browser_idle_timer)
    browser_idle_timer = null
  }
}


/**
 * Finds a local Chromium, Google Chrome, or Microsoft Edge executable across Windows, Linux, and macOS.
 *
 * @returns {string}
 */
export function findPreviewBrowserExecutable (): string {
  //Declare local instance variables
  let candidates = [
    process.env.CHROME_PATH || '',
    process.env.PUPPETEER_EXECUTABLE_PATH || '',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ]

  //Function body
  for (let i = 0; i < candidates.length; i++) {
    let candidate = candidates[i]
    if (candidate && fs.existsSync(candidate))
      return candidate
  }

  //Return statement
  return ''
}


/**
 * Returns the cached or freshly rendered compressed JPEG preview for a dynamic Dataview URL,
 * gracefully falling back to the root banner JPEG on capture failure.
 *
 * @param {OgPreviewRequestOptions} arg0_options
 *
 * @returns {Promise<OgPreviewResult>}
 */
export async function getOrCaptureOgPreviewAsync (
  arg0_options: OgPreviewRequestOptions
): Promise<OgPreviewResult> {
  //Convert from parameters
  let config_dir = arg0_options.config_dir
  let local_origin = arg0_options.local_origin
  let root_dir = arg0_options.root_dir
  let target_path = arg0_options.target_path || '/'

  //Declare local instance variables
  let now = new Date()
  let og_cfg = loadOgConfig(config_dir)
  let parsed_url = new URL(target_path, 'http://localhost')
  let parsed_state = parseUrlState(parsed_url.pathname, parsed_url.search, now)
  let canonical_path = buildCanonicalCapturePath(parsed_state)
  let is_now = Boolean(parsed_state.isNow)
  let preview_hash = computePreviewHash(canonical_path, is_now, now)
  let ttl_ms = is_now ? (og_cfg.cache_ttl_now_ms || 1800000) : (og_cfg.cache_ttl_historical_ms || 86400000)
  let cache_dir = path.resolve(root_dir, og_cfg.cache_dir || 'data/og_cache')
  let disk_path = path.join(cache_dir, `${preview_hash}.jpg`)
  let etag = `"og-${preview_hash}"`

  //Function body
  //1. Check in-memory LRU cache
  let mem_entry = ram_jpeg_cache.get(preview_hash)
  if (mem_entry && (Date.now() - mem_entry.cached_at_ms) < ttl_ms) {
    ram_jpeg_cache.delete(preview_hash)
    ram_jpeg_cache.set(preview_hash, mem_entry)
    return {
      buffer: mem_entry.buffer,
      cache_hit: true,
      etag: mem_entry.etag,
      is_fallback: false,
      is_now: is_now,
    }
  }

  //2. Check persistent disk cache
  try {
    if (fs.existsSync(disk_path)) {
      let st = fs.statSync(disk_path)
      if (st.size > 512 && (Date.now() - st.mtimeMs) < ttl_ms) {
        let disk_buf = fs.readFileSync(disk_path)
        setRamCacheEntry(preview_hash, disk_buf, etag)
        return {
          buffer: disk_buf,
          cache_hit: true,
          etag: etag,
          is_fallback: false,
          is_now: is_now,
        }
      }
    }
  } catch {}

  //3. Single-flight deduplicated capture
  let capture_promise = in_flight_captures.get(preview_hash)
  if (!capture_promise) {
    capture_promise = capturePreviewBufferAsync(canonical_path, local_origin, og_cfg)
      .then((arg0_buf) => {
        if (arg0_buf && arg0_buf.length > 512) {
          setRamCacheEntry(preview_hash, arg0_buf, etag)
          writeDiskCacheAsync(cache_dir, disk_path, arg0_buf, og_cfg.cache_max_entries || 400)
        }
        return arg0_buf
      })
      .finally(() => {
        in_flight_captures.delete(preview_hash)
      })
    in_flight_captures.set(preview_hash, capture_promise)
  }

  let captured_buf = await capture_promise
  if (captured_buf && captured_buf.length > 512) {
    return {
      buffer: captured_buf,
      cache_hit: false,
      etag: etag,
      is_fallback: false,
      is_now: is_now,
    }
  }

  //4. Graceful fallback to root banner JPEG
  let fallback_buf = readRootBannerBuffer(root_dir, og_cfg.banner_filename)

  //Return statement
  return {
    buffer: fallback_buf,
    cache_hit: false,
    etag: '"og-fallback"',
    is_fallback: true,
    is_now: is_now,
  }
}


/**
 * Returns the shared warm headless browser instance, launching it lazily if needed.
 *
 * @param {OgConfig} arg0_og_cfg
 *
 * @returns {Promise<Browser | null>}
 */
async function getOrLaunchBrowserAsync (arg0_og_cfg: OgConfig): Promise<Browser | null> {
  //Convert from parameters
  let og_cfg = arg0_og_cfg

  //Guard clauses
  if (warm_browser && warm_browser.connected)
    return warm_browser

  if (browser_launch_promise)
    return browser_launch_promise

  //Function body
  browser_launch_promise = (async () => {
    try {
      let executable_path = findPreviewBrowserExecutable()
      if (!executable_path) {
        console.warn('[OgPreviewService] No Chrome/Chromium/Edge binary found; dynamic OG previews will fall back to root banner.')
        return null
      }

      let capture_w = og_cfg.capture_width || 1200
      let capture_h = og_cfg.capture_height || 630
      let launched = await puppeteer.launch({
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--use-gl=angle',
          '--enable-webgl',
          '--ignore-gpu-blocklist',
          '--disable-background-timer-throttling',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
          '--hide-scrollbars',
          '--mute-audio',
          `--window-size=${capture_w},${capture_h}`,
        ],
        defaultViewport: {
          deviceScaleFactor: 1,
          height: capture_h,
          width: capture_w,
        },
        executablePath: executable_path,
        headless: true,
      })

      launched.once('disconnected', () => {
        if (warm_browser === launched)
          warm_browser = null
      })

      warm_browser = launched
      return launched
    } catch (arg0_err) {
      console.error('[OgPreviewService] Failed to launch headless browser:', arg0_err)
      warm_browser = null
      return null
    } finally {
      browser_launch_promise = null
    }
  })()

  //Return statement
  return browser_launch_promise
}


/**
 * Triggers a non-blocking background capture to warm the cache for a dynamic shareable link.
 *
 * @param {OgPreviewRequestOptions} arg0_options
 *
 * @returns {void}
 */
export function prewarmOgPreview (arg0_options: OgPreviewRequestOptions): void {
  //Convert from parameters
  let options = arg0_options

  //Guard clauses
  if (capture_wait_queue.length >= 6)
    return

  //Function body
  void getOrCaptureOgPreviewAsync(options).catch(() => {})
}


/**
 * Reads the root generic banner JPEG from the repository root (or `dist/` fallback).
 *
 * @param {string} arg0_root_dir
 * @param {string} [arg1_filename='og_banner.jpg']
 *
 * @returns {Buffer}
 */
export function readRootBannerBuffer (arg0_root_dir: string, arg1_filename: string = 'og_banner.jpg'): Buffer {
  //Convert from parameters
  let filename = arg1_filename
  let root_dir = arg0_root_dir

  //Declare local instance variables
  let root_path = path.join(root_dir, filename)
  let dist_path = path.join(root_dir, 'dist', filename)

  //Function body
  try {
    if (fs.existsSync(root_path))
      return fs.readFileSync(root_path)
    if (fs.existsSync(dist_path))
      return fs.readFileSync(dist_path)
  } catch {}

  //Return statement
  return Buffer.alloc(0)
}


/**
 * Releases a capture concurrency slot and wakes the next queued capture task if any.
 *
 * @returns {void}
 */
function releaseCaptureSlot (): void {
  //Function body
  active_capture_count = Math.max(0, active_capture_count - 1)
  if (capture_wait_queue.length > 0) {
    let next_wake = capture_wait_queue.shift()
    if (next_wake)
      next_wake()
  }
}


/**
 * Schedules automatic shutdown of the idle warm browser to reclaim system memory when unused.
 *
 * @param {number} arg0_idle_ms
 *
 * @returns {void}
 */
function scheduleBrowserIdleShutdown (arg0_idle_ms: number): void {
  //Convert from parameters
  let idle_ms = Math.max(30000, arg0_idle_ms)

  //Guard clauses
  if (active_capture_count > 0 || capture_wait_queue.length > 0)
    return

  //Function body
  clearBrowserIdleTimer()
  browser_idle_timer = setTimeout(() => {
    browser_idle_timer = null
    if (active_capture_count === 0 && capture_wait_queue.length === 0 && warm_browser) {
      let closing = warm_browser
      warm_browser = null
      void closing.close().catch(() => {})
    }
  }, idle_ms)
  if (typeof browser_idle_timer.unref === 'function')
    browser_idle_timer.unref()
}


/**
 * Inserts a JPEG buffer into the bounded in-memory LRU preview cache.
 *
 * @param {string} arg0_key
 * @param {Buffer} arg1_buffer
 * @param {string} arg2_etag
 *
 * @returns {void}
 */
function setRamCacheEntry (arg0_key: string, arg1_buffer: Buffer, arg2_etag: string): void {
  //Convert from parameters
  let buffer = arg1_buffer
  let etag = arg2_etag
  let key = arg0_key

  //Function body
  if (ram_jpeg_cache.has(key))
    ram_jpeg_cache.delete(key)
  for (; ram_jpeg_cache.size >= MAX_RAM_CACHE_ENTRIES;) {
    let oldest = ram_jpeg_cache.keys().next().value
    if (oldest !== undefined)
      ram_jpeg_cache.delete(oldest)
    else
      break
  }
  ram_jpeg_cache.set(key, { buffer, cached_at_ms: Date.now(), etag })
}


/**
 * Cleanly shuts down any running headless preview browser instance (called on HTTP server close).
 *
 * @returns {Promise<void>}
 */
export async function shutdownOgPreviewService (): Promise<void> {
  //Function body
  clearBrowserIdleTimer()
  if (warm_browser) {
    let closing = warm_browser
    warm_browser = null
    await closing.close().catch(() => {})
  }
}


/**
 * Writes a rendered JPEG buffer to the persistent disk cache and prunes the oldest files beyond `arg3_max_entries`.
 *
 * @param {string} arg0_cache_dir
 * @param {string} arg1_disk_path
 * @param {Buffer} arg2_buffer
 * @param {number} arg3_max_entries
 *
 * @returns {void}
 */
function writeDiskCacheAsync (
  arg0_cache_dir: string,
  arg1_disk_path: string,
  arg2_buffer: Buffer,
  arg3_max_entries: number
): void {
  //Convert from parameters
  let buffer = arg2_buffer
  let cache_dir = arg0_cache_dir
  let disk_path = arg1_disk_path
  let max_entries = Math.max(20, arg3_max_entries)

  //Function body
  try {
    if (!fs.existsSync(cache_dir))
      fs.mkdirSync(cache_dir, { recursive: true })
    let tmp_path = `${disk_path}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp_path, buffer)
    fs.renameSync(tmp_path, disk_path)

    let files = fs.readdirSync(cache_dir).filter((arg0_f) => arg0_f.endsWith('.jpg'))
    if (files.length > max_entries) {
      let stats_array = files
        .map((arg0_f) => {
          let full_p = path.join(cache_dir, arg0_f)
          try {
            return { mtime: fs.statSync(full_p).mtimeMs, path: full_p }
          } catch {
            return { mtime: 0, path: full_p }
          }
        })
        .sort((arg0_a, arg1_b) => arg0_a.mtime - arg1_b.mtime)

      let remove_count = stats_array.length - max_entries
      for (let i = 0; i < remove_count; i++) {
        try {
          fs.unlinkSync(stats_array[i].path)
        } catch {}
      }
    }
  } catch (arg0_err) {
    console.warn('[OgPreviewService] Disk cache write failed:', arg0_err)
  }
}
