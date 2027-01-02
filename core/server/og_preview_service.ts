/**
 * Dynamic server-side compressed JPEG screenshot capture service for OpenGraph embeds (`/og/<hash>.jpg`).
 *
 * Maintains a warm, idle-expiring headless Chromium instance via `puppeteer-core`
 * with bounded concurrency, single-flight deduplication, request interception
 * (blocking external fonts/analytics during capture), tight basemap tile grace,
 * and a strict synchronous crawler deadline guard.
 *
 * @module core/server/og_preview_service
 */

import { spawn, spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import puppeteer, { type Browser, type CDPSession, type Page } from 'puppeteer-core'
import { buildCanonicalCapturePath, parseUrlState } from '../framework/utils/url_state.ts'
import {
  ensureOgHashIndexLoaded,
  flushOgHashIndexToDisk,
  getCachedOgPreviewHead,
  getOgCachedJpeg,
  getOgHashIndexRecord,
  readRootBannerBuffer,
  registerOgPreviewTarget,
  resolveOgPreviewTargetByHash,
  setOgRamCacheEntry,
  writeOgDiskCache,
  type OgPreviewHeadInfo,
} from './og_cache_store.ts'
import { computePreviewHash, loadOgConfig, type OgConfig } from './og_meta_service.ts'
import { ensureServerUrlIdRegistryLoaded } from './url_ids_server.ts'
import { waitForBackgroundIoSlotAsync } from './server_io_priority.ts'

export {
  getCachedOgPreviewHead,
  readRootBannerBuffer,
  registerOgPreviewTarget,
  resolveOgPreviewTargetByHash,
  type OgPreviewHeadInfo,
}

export interface OgPreviewResult {
  buffer: Buffer
  cache_hit: boolean
  etag: string
  hash: string
  is_fallback: boolean
  is_now: boolean
}

export interface OgPreviewRequestOptions {
  config_dir: string
  local_origin: string
  preview_hash?: string
  root_dir: string
  sync_budget_ms?: number
  target_path?: string
}

let BLOCKED_CAPTURE_URL_PATTERNS = [
  '*cloudflareinsights.com*',
  '*google-analytics.com*',
  '*googletagmanager.com*',
]

let MAX_CAPTURE_WAIT_QUEUE = 12
let active_capture_count = 0
let browser_boot_scheduled = false
let browser_idle_timer: NodeJS.Timeout | null = null
let browser_launch_promise: Promise<Browser | null> | null = null
let capture_wait_queue: Array<() => void> = []
let exit_hook_installed = false
let in_flight_captures = new Map<string, Promise<Buffer | null>>()
let warm_browser: Browser | null = null


/**
 * Races an async operation against a hard millisecond timeout so a wedged Chromium/CDP call
 * can never leak a capture slot or stall forever.
 *
 * @param {Promise<T>} arg0_promise
 * @param {number} arg1_timeout_ms
 * @param {string} arg2_label
 *
 * @returns {Promise<T>}
 */
function withTimeoutAsync<T> (arg0_promise: Promise<T>, arg1_timeout_ms: number, arg2_label: string): Promise<T> {
  //Convert from parameters
  let label = arg2_label
  let promise = arg0_promise
  let timeout_ms = Math.max(500, arg1_timeout_ms)

  //Return statement
  return new Promise<T>((arg0_resolve, arg1_reject) => {
    let settled = false
    let timer = setTimeout(() => {
      if (settled)
        return
      settled = true
      arg1_reject(new Error(`[OgPreviewService] ${label} timed out after ${timeout_ms}ms`))
    }, timeout_ms)
    if (typeof timer.unref === 'function')
      timer.unref()

    promise.then(
      (arg0_val) => {
        if (settled)
          return
        settled = true
        clearTimeout(timer)
        arg0_resolve(arg0_val)
      },
      (arg0_err) => {
        if (settled)
          return
        settled = true
        clearTimeout(timer)
        arg1_reject(arg0_err)
      }
    )
  })
}


/**
 * Forcefully closes a Chromium browser instance with a 3 s timeout and OS process-tree kill fallback
 * so hung headless Chrome instances never become zombies or hold open stdio pipes.
 *
 * @param {Browser | null} arg0_browser
 *
 * @returns {Promise<void>}
 */
async function forceCloseBrowserAsync (arg0_browser: Browser | null): Promise<void> {
  //Convert from parameters
  let browser = arg0_browser

  //Guard clauses
  if (!browser)
    return

  //Declare local instance variables
  let child_proc = typeof browser.process === 'function' ? browser.process() : null
  let child_pid = child_proc?.pid || 0

  //Function body
  try {
    await withTimeoutAsync(browser.close(), 3000, 'browser.close')
  } catch {
    if (process.platform === 'win32' && child_pid > 0) {
      try {
        spawn('taskkill', ['/PID', String(child_pid), '/T', '/F'], { stdio: 'ignore' })
      } catch {}
    }
    if (child_proc) {
      try {
        child_proc.kill('SIGKILL')
      } catch {}
    }
  }
}


/**
 * Ensures any warm headless Chromium process tree is terminated if the host Node process exits.
 *
 * @returns {void}
 */
function ensureBrowserExitHook (): void {
  //Guard clauses
  if (exit_hook_installed)
    return

  //Function body
  exit_hook_installed = true
  process.once('exit', () => {
    if (!warm_browser)
      return
    let child_proc = typeof warm_browser.process === 'function' ? warm_browser.process() : null
    let child_pid = child_proc?.pid || 0
    warm_browser = null
    if (process.platform === 'win32' && child_pid > 0) {
      try {
        spawnSync('taskkill', ['/PID', String(child_pid), '/T', '/F'], { stdio: 'ignore', timeout: 1500 })
      } catch {}
    }
    if (child_proc) {
      try {
        child_proc.kill('SIGKILL')
      } catch {}
    }
  })
}


/**
 * Acquires a concurrency slot for headless preview capture, rejecting overflow bursts cleanly.
 *
 * @param {number} arg0_max_concurrency
 *
 * @returns {Promise<boolean>}
 */
function acquireCaptureSlot (arg0_max_concurrency: number): Promise<boolean> {
  //Convert from parameters
  let max_concurrency = Math.max(1, arg0_max_concurrency)

  //Guard clauses
  if (active_capture_count < max_concurrency) {
    active_capture_count++
    return Promise.resolve(true)
  }
  if (capture_wait_queue.length >= MAX_CAPTURE_WAIT_QUEUE)
    return Promise.resolve(false)

  //Return statement
  return new Promise<boolean>((arg0_resolve) => {
    capture_wait_queue.push(() => {
      active_capture_count++
      arg0_resolve(true)
    })
  })
}


/**
 * Captures a single compressed 1200x630 JPEG screenshot of a canonical Dataview URL using warm headless Chromium.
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
  let capture_q = Math.max(40, Math.min(95, og_cfg.capture_jpeg_quality || 84))
  let capture_w = og_cfg.capture_width || 1200
  let cdp: CDPSession | null = null
  let page: Page | null = null
  let separator = canonical_path.includes('?') ? '&' : '?'
  let target_url = `${local_origin}${canonical_path}${separator}og_capture=1`
  let tile_grace_ms = Math.max(1000, Math.min(10000, og_cfg.capture_tile_grace_ms || 7500))
  let timeout_ms = Math.max(8000, og_cfg.capture_timeout_ms || 22000)
  let vp_h = og_cfg.capture_viewport_height || 1008
  let vp_w = og_cfg.capture_viewport_width || 1920

  //Function body
  let acquired = await acquireCaptureSlot(og_cfg.capture_concurrency || 2)
  if (!acquired)
    return null
  clearBrowserIdleTimer()

  let browser_wedged = false
  try {
    browser = await withTimeoutAsync(getOrLaunchBrowserAsync(og_cfg), 15000, 'getOrLaunchBrowser')
    if (!browser)
      return null

    page = await withTimeoutAsync(browser.newPage(), 8000, 'browser.newPage')
    await withTimeoutAsync(page.setViewport({
      deviceScaleFactor: 1,
      height: vp_h,
      width: vp_w,
    }), 5000, 'page.setViewport')

    //Block third-party analytics natively via CDP Network.setBlockedURLs (never use page.setRequestInterception, which deadlocks module Web Workers on 2nd+ pages in warm Chromium)
    try {
      cdp = await withTimeoutAsync(page.createCDPSession(), 5000, 'page.createCDPSession')
      await withTimeoutAsync(cdp.send('Network.enable'), 4000, 'cdp.Network.enable')
      await withTimeoutAsync(cdp.send('Network.setBlockedURLs', { urls: BLOCKED_CAPTURE_URL_PATTERNS }), 4000, 'cdp.setBlockedURLs')
    } catch (arg0_cdp_err) {
      console.warn('[OgPreviewService] Could not configure CDP blocked URLs:', arg0_cdp_err)
    }

    page.on('pageerror', (arg0_err) => {
      console.warn('[OgPreviewService] Capture page error:', arg0_err)
    })

    let start_ms = Date.now()
    await page.goto(target_url, {
      timeout: timeout_ms,
      waitUntil: 'domcontentloaded',
    })

    //Step 1: Wait for DeckGL canvas and readiness hook
    let remain_ms = Math.max(1500, timeout_ms - (Date.now() - start_ms) - 1500)
    await page.waitForFunction(
      'Boolean(document.querySelector("#deckgl-overlay")) && Boolean(window.__ogCaptureStatus)',
      { polling: 40, timeout: Math.min(5500, remain_ms) }
    ).catch(() => {})

    //Step 2: Wait for core data layers (raster, Atlas borders, Stadestér + city labels, Karla webfont) AND a committed DeckGL WebGL frame
    let data_budget = Math.max(4000, timeout_ms - (Date.now() - start_ms) - Math.min(tile_grace_ms, 3000) - 500)
    let data_committed = false
    try {
      await page.waitForFunction(
        'Boolean(window.__ogCaptureStatus && window.__ogCaptureStatus.dataReady === true && window.__ogCaptureStatus.frameCommitted === true)',
        { polling: 50, timeout: data_budget }
      )
      data_committed = true
    } catch {}

    //Step 3: Wait for external ArcGIS basemap tiles (exits immediately when live TileLayer tileset reports all selected tiles loaded)
    let all_ready = false
    if (data_committed) {
      try {
        let grace_budget = Math.min(tile_grace_ms, Math.max(1200, timeout_ms - (Date.now() - start_ms) - 400))
        await page.waitForFunction(
          'Boolean(window.__ogCaptureStatus && window.__ogCaptureStatus.allReady === true)',
          { polling: 40, timeout: grace_budget }
        )
        all_ready = true
      } catch {}
    }

    //Force final WebGL redraw after font & basemap settlement, wait 2 rAFs, and verify capture completeness before caching
    let final_check: {
      basemapLoadedCount: number
      basemapReady: boolean
      basemapTileCount: number
      dataReady: boolean
      frameCommitted: boolean
      labels: number
      points: number
      status: any
    } | null = await withTimeoutAsync(page.evaluate(`(function () {
      var font_wait = (document.fonts && document.fonts.ready)
        ? Promise.race([document.fonts.ready, new Promise(function (r) { setTimeout(r, 400); })])
        : Promise.resolve();
      return font_wait.then(function () {
        try {
          var deck_wrap = window.deck;
          var deck_inst = (deck_wrap && deck_wrap.deck) ? deck_wrap.deck : deck_wrap;
          if (deck_inst && typeof deck_inst.redraw === 'function')
            deck_inst.redraw('og-preview-final');
        } catch (e) {}
        return new Promise(function (resolve) {
          var done = false;
          var finish = function () {
            if (done) return;
            done = true;
            var st = window.__ogCaptureStatus || null;
            resolve({
              basemapLoadedCount: (st && typeof st.basemapLoadedCount === 'number') ? st.basemapLoadedCount : 0,
              basemapReady: Boolean(st && st.basemapReady === true),
              basemapTileCount: (st && typeof st.basemapTileCount === 'number') ? st.basemapTileCount : 0,
              dataReady: Boolean(st && st.dataReady === true),
              frameCommitted: Boolean(st && st.frameCommitted === true),
              labels: window.__stadesterLabelCount || 0,
              points: window.__stadesterPointCount || 0,
              status: st,
            });
          };
          setTimeout(finish, 1200);
          requestAnimationFrame(function () {
            requestAnimationFrame(finish);
          });
        });
      });
    })()`), 6000, 'page.evaluate.final_check').catch(() => null) as any

    //Never poison the persistent 24h cache with an incomplete, borderless, labelless, or partially-tiled basemap frame
    let has_partial_basemap_tiles = Boolean(
      final_check &&
      !final_check.basemapReady &&
      final_check.basemapTileCount > 0 &&
      final_check.basemapLoadedCount > 0 &&
      final_check.basemapLoadedCount < final_check.basemapTileCount
    )
    if (!final_check || !final_check.dataReady || !final_check.frameCommitted || has_partial_basemap_tiles) {
      console.warn(
        `[OgPreviewService] Aborting incomplete capture for ${canonical_path} after ${Date.now() - start_ms} ms:`,
        JSON.stringify(final_check ? final_check.status : null)
      )
      return null
    }

    await new Promise<void>((arg0_resolve) => {
      setTimeout(arg0_resolve, all_ready ? 60 : 120)
    })

    let downscale_ratio = (vp_w > 0 && vp_h > 0) ? Math.min(capture_w/vp_w, capture_h/vp_h) : 1
    let shot = await withTimeoutAsync(page.screenshot({
      clip: {
        height: vp_h,
        scale: downscale_ratio,
        width: vp_w,
        x: 0,
        y: 0,
      },
      encoding: 'binary',
      quality: capture_q,
      type: 'jpeg',
    }), 10000, 'page.screenshot')

    let jpeg_buf = Buffer.isBuffer(shot) ? shot : Buffer.from(shot)

    //Return statement
    return jpeg_buf.length > 512 ? jpeg_buf : null
  } catch (arg0_err: any) {
    let err_msg = String(arg0_err?.message || arg0_err || '')
    if (err_msg.includes('timed out') || err_msg.includes('Protocol error') || err_msg.includes('Target closed'))
      browser_wedged = true
    console.error(`[OgPreviewService] Failed capturing preview for ${canonical_path}:`, arg0_err)
    return null
  } finally {
    if (cdp)
      await withTimeoutAsync(cdp.detach(), 2000, 'cdp.detach').catch(() => {})
    if (page) {
      try {
        await withTimeoutAsync(page.close(), 3000, 'page.close')
      } catch {
        browser_wedged = true
      }
    }
    if (browser_wedged && browser && warm_browser === browser && active_capture_count <= 1) {
      warm_browser = null
      console.warn('[OgPreviewService] Recycling unresponsive headless Chromium instance...')
      await forceCloseBrowserAsync(browser)
    }
    releaseCaptureSlot()
    scheduleBrowserIdleShutdown(og_cfg.capture_browser_idle_ms || 1800000)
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
 * Returns the cached or freshly rendered compressed JPEG preview for a dynamic Dataview URL or hash,
 * honouring an optional synchronous crawler deadline guard and gracefully falling back to `og_banner.jpg`.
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
  let requested_hash = (arg0_options.preview_hash || '').trim().toLowerCase()
  let root_dir = arg0_options.root_dir
  let sync_budget_ms = arg0_options.sync_budget_ms
  let target_path = (arg0_options.target_path || '').trim()

  //Declare local instance variables
  ensureServerUrlIdRegistryLoaded(config_dir)
  let now = new Date()
  let og_cfg = loadOgConfig(config_dir)
  let cache_dir = path.resolve(root_dir, og_cfg.cache_dir || 'data/0.socials/og_cache')
  let canonical_path = ''
  let is_now = false
  let preview_hash = ''

  //Function body
  ensureOgHashIndexLoaded(cache_dir)

  if (target_path) {
    let parsed_url = new URL(target_path, 'http://localhost')
    let parsed_state = parseUrlState(parsed_url.pathname, parsed_url.search, now)
    canonical_path = buildCanonicalCapturePath(parsed_state)
    is_now = Boolean(parsed_state.isNow)
    preview_hash = computePreviewHash(canonical_path, is_now, now)
    registerOgPreviewTarget(root_dir, config_dir, preview_hash, canonical_path, is_now)
  } else if (requested_hash) {
    preview_hash = requested_hash
    let index_rec = getOgHashIndexRecord(cache_dir, preview_hash)
    if (index_rec) {
      canonical_path = index_rec.canonical_path
      is_now = index_rec.is_now
    }
  } else {
    let fallback_buf = readRootBannerBuffer(root_dir, og_cfg.banner_filename)
    return {
      buffer: fallback_buf,
      cache_hit: false,
      etag: '"og-fallback"',
      hash: '',
      is_fallback: true,
      is_now: false,
    }
  }

  let ttl_ms = is_now ? (og_cfg.cache_ttl_now_ms || 1800000) : (og_cfg.cache_ttl_historical_ms || 86400000)
  let etag = `"og-${preview_hash}"`

  //1. Check two-tier RAM LRU + persistent disk cache
  let cached = getOgCachedJpeg(cache_dir, preview_hash, ttl_ms)
  if (cached) {
    return {
      buffer: cached.buffer,
      cache_hit: true,
      etag: cached.etag,
      hash: preview_hash,
      is_fallback: false,
      is_now: is_now,
    }
  }

  //2. If hash was unknown and uncached on disk, return fallback cleanly
  if (!canonical_path) {
    let fallback_buf = readRootBannerBuffer(root_dir, og_cfg.banner_filename)
    return {
      buffer: fallback_buf,
      cache_hit: false,
      etag: '"og-fallback"',
      hash: preview_hash,
      is_fallback: true,
      is_now: is_now,
    }
  }

  //3. Single-flight deduplicated capture (continues populating cache even if crawler deadline expires)
  let capture_promise = in_flight_captures.get(preview_hash)
  if (!capture_promise) {
    capture_promise = capturePreviewBufferAsync(canonical_path, local_origin, og_cfg)
      .then((arg0_buf) => {
        if (arg0_buf && arg0_buf.length > 512) {
          setOgRamCacheEntry(preview_hash, arg0_buf, etag)
          writeOgDiskCache(cache_dir, preview_hash, arg0_buf, og_cfg.cache_max_entries || 400)
        }
        return arg0_buf
      })
      .finally(() => {
        in_flight_captures.delete(preview_hash)
      })
    in_flight_captures.set(preview_hash, capture_promise)
  }

  let captured_buf: Buffer | null = null
  if (sync_budget_ms !== undefined && sync_budget_ms > 0) {
    let budget_timer: NodeJS.Timeout | null = null
    captured_buf = await Promise.race<Buffer | null>([
      capture_promise,
      new Promise<null>((arg0_resolve) => {
        budget_timer = setTimeout(() => {
          arg0_resolve(null)
        }, sync_budget_ms)
      }),
    ])
    if (budget_timer)
      clearTimeout(budget_timer)
  } else {
    captured_buf = await capture_promise
  }

  if (captured_buf && captured_buf.length > 512) {
    return {
      buffer: captured_buf,
      cache_hit: false,
      etag: etag,
      hash: preview_hash,
      is_fallback: false,
      is_now: is_now,
    }
  }

  //4. Graceful fallback to root banner JPEG (non-cached so next retry serves the warmed capture)
  let fallback_buf = readRootBannerBuffer(root_dir, og_cfg.banner_filename)

  //Return statement
  return {
    buffer: fallback_buf,
    cache_hit: false,
    etag: '"og-fallback"',
    hash: preview_hash,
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

      let vp_w = og_cfg.capture_viewport_width || 1920
      let vp_h = og_cfg.capture_viewport_height || 1008
      let protocol_timeout_ms = Math.max(30000, (og_cfg.capture_timeout_ms || 22000) + 10000)
      ensureBrowserExitHook()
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
          `--window-size=${vp_w},${vp_h}`,
        ],
        defaultViewport: {
          deviceScaleFactor: 1,
          height: vp_h,
          width: vp_w,
        },
        executablePath: executable_path,
        headless: true,
        protocolTimeout: protocol_timeout_ms,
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
 * Triggers a non-blocking background capture to warm the cache for a dynamic shareable link or hash.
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
  void getOrCaptureOgPreviewAsync({
    ...options,
    sync_budget_ms: 0,
  }).catch(() => {})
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
      void forceCloseBrowserAsync(closing)
    }
  }, idle_ms)
  if (typeof browser_idle_timer.unref === 'function')
    browser_idle_timer.unref()
}


/**
 * Schedules a non-blocking background warm-up of headless Chromium shortly after server boot
 * so the first real Discord / social bot share avoids cold browser startup latency.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {void}
 */
export function scheduleWarmBrowserBoot (arg0_config_dir: string): void {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Guard clauses
  if (browser_boot_scheduled)
    return

  //Declare local instance variables
  let og_cfg = loadOgConfig(config_dir)

  //Guard clauses
  if (!og_cfg.capture_prewarm_browser_on_boot)
    return

  //Function body
  browser_boot_scheduled = true
  let boot_timer = setTimeout(() => {
    void (async () => {
      try {
        await waitForBackgroundIoSlotAsync({ grace_ms: 1500 })
        let b = await getOrLaunchBrowserAsync(og_cfg)
        if (b)
          scheduleBrowserIdleShutdown(og_cfg.capture_browser_idle_ms || 1800000)
      } catch {}
    })()
  }, 5000)
  if (typeof boot_timer.unref === 'function')
    boot_timer.unref()
}


/**
 * Cleanly shuts down any running headless preview browser instance and flushes pending hash index state.
 *
 * @returns {Promise<void>}
 */
export async function shutdownOgPreviewService (): Promise<void> {
  //Function body
  clearBrowserIdleTimer()
  flushOgHashIndexToDisk()
  if (warm_browser) {
    let closing = warm_browser
    warm_browser = null
    await forceCloseBrowserAsync(closing)
  }
}
