/**
 * Parallel isolated headless Chromium worker pool for high-throughput 4K regional renders.
 *
 * Drives `W` concurrent `puppeteer-core` Chrome instances on hardware ANGLE D3D11 + NVENC,
 * injects the localhost ArcGIS tile-proxy rewrite cleanly via `evaluateOnNewDocument`
 * (avoiding CDP request-interception worker deadlocks), recycles browser instances
 * periodically to keep memory flat, and reports real-time aggregate FPS & ETA telemetry.
 *
 * @module core/server/video_render/RenderWorkerPool
 */

import fs from 'fs'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import type { RenderSliceSpec, RenderSliceStats } from '../../framework/video_render/render_driver_types.ts'
import { extractPortFromUrl, isVideoRenderPort } from '../../framework/video_render/video_render_port_guard.ts'
import type { VideoRenderBackendId, VideoRenderCodec } from '../../../common/video_render/video_render.ts'
import { CommonDefines } from '../common_defines.ts'
import type { RenderFrameServer } from './render_frame_server.ts'
import type { PlannedRenderSlice } from './render_schedule_planner.ts'

export interface RenderSliceWorkItem {
  outputPath: string
  slice: PlannedRenderSlice
}

export interface RenderWorkerPoolOptions {
  backend: VideoRenderBackendId
  bitrateBps: number
  codec: VideoRenderCodec
  cq: number
  dataviewOrigin: string
  dpr: number
  fpsDen: number
  fpsNum: number
  frameReadyTimeoutMs: number
  frameServer: RenderFrameServer
  gopFrames: number
  height: number
  maxRetries: number
  maxrateBps: number
  nvencPreset: string
  onSliceComplete?: (arg0_item: RenderSliceWorkItem, arg1_stats: RenderSliceStats) => void
  rawSettingsJson: string
  recycleAfterSlices?: number
  stallTimeoutMs: number
  width: number
  workers: number
}

export interface RenderWorkerPoolResult {
  aggregateFps: number
  cachedMapFrames: number
  realtimeMultiplier: number
  skippedIdenticalFrames: number
  sliceStats: RenderSliceStats[]
  totalFrames: number
  uniqueMapFrames: number
  wallMs: number
}


/**
 * Finds the installed Google Chrome or Microsoft Edge binary on Windows.
 *
 * @returns {string}
 */
export function findChromiumExecutable (): string {
  //Declare local instance variables
  let candidates = [
    process.env.CHROME_PATH || '',
    process.env.PUPPETEER_EXECUTABLE_PATH || '',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ]

  //Function body
  for (let i = 0; i < candidates.length; i++) {
    let p = candidates[i]
    if (p && fs.existsSync(p))
      return p
  }

  throw new Error('[RenderWorkerPool] No local Chrome or Edge executable found.')
}


/**
 * Builds the GPU-accelerated isolated headless Chrome launch arguments.
 *
 * @param {number} arg0_css_w
 * @param {number} arg1_css_h
 * @param {number} [arg2_dpr=1.5]
 *
 * @returns {string[]}
 */
export function buildHeadlessChromeArgs (
  arg0_css_w: number,
  arg1_css_h: number,
  arg2_dpr: number = 1.5
): string[] {
  //Convert from parameters
  let css_h = Math.round(arg1_css_h)
  let css_w = Math.round(arg0_css_w)
  let dpr = Math.max(0.5, arg2_dpr || 1.5)

  //Return statement
  return [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--use-gl=angle',
    '--use-angle=d3d11',
    '--enable-webgl',
    '--enable-webgl2',
    '--ignore-gpu-blocklist',
    '--disable-gpu-vsync',
    '--enable-accelerated-video-encode',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--hide-scrollbars',
    '--mute-audio',
    `--force-device-scale-factor=${dpr}`,
    `--window-size=${css_w},${css_h}`,
  ]
}


/**
 * Installs a lightweight external ArcGIS tile-URL rewriter on `window.fetch` and `Image.prototype.src`
 * so parallel headless workers read basemap tiles from the shared local disk+RAM cache with CORS headers.
 *
 * @param {Page} arg0_page
 * @param {string} arg1_tile_proxy_origin
 *
 * @returns {Promise<void>}
 */
export async function installBasemapTileProxyOnPage (
  arg0_page: Page,
  arg1_tile_proxy_origin: string
): Promise<void> {
  //Convert from parameters
  let page = arg0_page
  let proxy_origin = arg1_tile_proxy_origin

  //Function body
  await page.evaluateOnNewDocument((arg0_origin: string) => {
    let rewriteUrl = (arg0_u: string): string => {
      if (
        typeof arg0_u === 'string' &&
        (
          arg0_u.startsWith('https://services.arcgisonline.com/') ||
          arg0_u.startsWith('https://server.arcgisonline.com/')
        )
      ) {
        return `${arg0_origin}/tile-proxy?url=${encodeURIComponent(arg0_u)}`
      }
      return arg0_u
    }

    let orig_fetch = window.fetch.bind(window)
    window.fetch = ((arg0_input: any, arg1_init?: any) => {
      if (typeof arg0_input === 'string') {
        let next_u = rewriteUrl(arg0_input)
        return orig_fetch(next_u, arg1_init)
      }
      if (arg0_input instanceof Request) {
        let next_u = rewriteUrl(arg0_input.url)
        if (next_u !== arg0_input.url)
          return orig_fetch(new Request(next_u, arg0_input), arg1_init)
      }
      return orig_fetch(arg0_input, arg1_init)
    }) as typeof window.fetch

    let desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')
    if (desc && desc.set && desc.get) {
      let orig_set = desc.set
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        enumerable: true,
        get: desc.get,
        set: function (arg0_val: string) {
          orig_set.call(this, rewriteUrl(arg0_val))
        },
      })
    }
  }, proxy_origin)
}


/**
 * Executes a batch of GOP-aligned render slices concurrently across isolated headless Chrome workers.
 */
export class RenderWorkerPool {
  private readonly executable_path: string
  private readonly options: RenderWorkerPoolOptions
  private warm_workers: Array<{ browser: Browser; page: Page; slicesOnBrowser: number } | null> = []

  constructor (arg0_options: RenderWorkerPoolOptions) {
    //Convert from parameters
    this.options = arg0_options
    this.executable_path = findChromiumExecutable()
  }

  /**
   * Closes all persistent headless Chrome worker instances owned by this pool.
   *
   * @returns {Promise<void>}
   */
  public async dispose (): Promise<void> {
    //Function body
    let slots = this.warm_workers.splice(0, this.warm_workers.length)
    await Promise.all(
      slots.map(async (arg0_slot) => {
        if (arg0_slot?.browser)
          await arg0_slot.browser.close().catch(() => {})
      })
    )
  }

  /**
   * Launches one isolated headless Chrome worker, loads Dataview `?render_driver=1`,
   * and imports the target regional settings JSON.
   *
   * @param {number} arg0_worker_id
   *
   * @returns {Promise<{ browser: Browser; page: Page }>}
   */
  private async launchPreparedWorker (
    arg0_worker_id: number,
    arg1_initial_year?: number
  ): Promise<{ browser: Browser; page: Page }> {
    //Convert from parameters
    let initial_year = arg1_initial_year
    let worker_id = arg0_worker_id

    //Declare local instance variables
    let css_h = Math.round(this.options.height/this.options.dpr)
    let css_w = Math.round(this.options.width/this.options.dpr)
    let launch_args = buildHeadlessChromeArgs(css_w, css_h, this.options.dpr)
    let required_render_port = CommonDefines.getVideoRenderPort()
    let target_url = `${this.options.dataviewOrigin.replace(/\/+$/, '')}/?render_driver=1`

    //Guard clauses
    if (!isVideoRenderPort(extractPortFromUrl(this.options.dataviewOrigin), required_render_port))
      throw new Error(`[RenderWorkerPool] Video render pathways require port ${required_render_port}, but dataviewOrigin targets "${this.options.dataviewOrigin}".`)

    //Function body
    let browser = await puppeteer.launch({
      args: launch_args,
      defaultViewport: {
        deviceScaleFactor: this.options.dpr,
        height: css_h,
        width: css_w,
      },
      executablePath: this.executable_path,
      headless: true,
      protocolTimeout: 1800000,
    })

    let page = await browser.newPage()
    await page.setViewport({
      deviceScaleFactor: this.options.dpr,
      height: css_h,
      width: css_w,
    })
    await installBasemapTileProxyOnPage(page, this.options.frameServer.getHttpOrigin())

    page.on('pageerror', (arg0_err) => {
      console.error(`[RenderWorker ${worker_id} PageError]`, arg0_err)
    })
    page.on('console', (arg0_msg) => {
      let msg_type = arg0_msg.type()
      if (msg_type === 'error') {
        let txt = arg0_msg.text()
        if (!txt.includes('favicon'))
          console.warn(`[RenderWorker ${worker_id} ConsoleError]`, txt)
      } else if (msg_type === 'warn') {
        let txt = arg0_msg.text()
        if (txt.includes('[RenderDriver]'))
          console.warn(`[RenderWorker ${worker_id} Warn]`, txt)
      }
    })

    await page.goto(target_url, {
      timeout: 60000,
      waitUntil: 'domcontentloaded',
    })

    await page.waitForFunction(
      'Boolean(window.__dataviewRenderDriver) && Boolean(window.__layersLoaded)',
      { polling: 50, timeout: 45000 }
    )

    let loaded = await page.evaluate(
      (arg0_raw_json: string, arg1_init_year: number | null) =>
        (window as any).__dataviewRenderDriver.loadSettingsJson(arg0_raw_json, {
          initialYear: arg1_init_year !== null ? arg1_init_year : undefined,
          skipInitialSeek: true,
        }),
      this.options.rawSettingsJson,
      typeof initial_year === 'number' && Number.isFinite(initial_year) ? initial_year : null
    )
    if (!loaded?.ok)
      throw new Error(`[RenderWorker ${worker_id}] loadSettingsJson failed.`)

    //Return statement
    return { browser, page }
  }

  /**
   * Processes all slice work items across `options.workers` parallel headless Chrome instances.
   *
   * @param {RenderSliceWorkItem[]} arg0_work_items
   *
   * @returns {Promise<RenderWorkerPoolResult>}
   */
  public async runSlices (arg0_work_items: RenderSliceWorkItem[]): Promise<RenderWorkerPoolResult> {
    //Convert from parameters
    let work_items = arg0_work_items.slice()

    //Declare local instance variables
    let all_stats: RenderSliceStats[] = []
    let completed_frames = 0
    let failed_error: Error | null = null
    let pool_size = Math.max(1, Math.min(this.options.workers, work_items.length))
    let queue = work_items.slice()
    let recycle_limit = Math.max(1, this.options.recycleAfterSlices ?? 16)
    let target_fps = this.options.fpsNum/this.options.fpsDen
    let total_planned_frames = 0
    let wall_t0 = Date.now()

    for (let i = 0; i < work_items.length; i++)
      total_planned_frames += work_items[i].slice.frameCount

    //Function body
    let workerLoop = async (arg0_worker_id: number): Promise<void> => {
      let worker_id = arg0_worker_id
      let existing_slot = this.warm_workers[worker_id] || null
      let browser: Browser | null = existing_slot?.browser || null
      let page: Page | null = existing_slot?.page || null
      let slices_on_browser = existing_slot?.slicesOnBrowser || 0
      this.warm_workers[worker_id] = null

      let closeBrowser = async (): Promise<void> => {
        if (browser) {
          let b = browser
          browser = null
          page = null
          slices_on_browser = 0
          await b.close().catch(() => {})
        }
      }

      try {
        for (;;) {
          if (failed_error)
            break
          let item = queue.shift()
          if (!item)
            break

          let slice_done = false
          let last_err: Error | null = null

          for (let attempt = 0; attempt <= this.options.maxRetries && !slice_done; attempt++) {
            try {
              if (!browser || !page || !browser.connected || slices_on_browser >= recycle_limit) {
                await closeBrowser()
                let init_yr = item.slice.startYear
                let launched = await this.launchPreparedWorker(worker_id, init_yr)
                browser = launched.browser
                page = launched.page
              }

              let ws_url = this.options.frameServer.registerSlice({
                backend: this.options.backend,
                bitrateBps: this.options.bitrateBps,
                codec: this.options.codec,
                cq: this.options.cq,
                fpsDen: this.options.fpsDen,
                fpsNum: this.options.fpsNum,
                gopFrames: this.options.gopFrames,
                height: this.options.height,
                maxrateBps: this.options.maxrateBps,
                nvencPreset: this.options.nvencPreset,
                outputPath: item.outputPath,
                sliceId: item.slice.sliceId,
                width: this.options.width,
              })

              let slice_spec: RenderSliceSpec = {
                backend: this.options.backend,
                bitrateBps: this.options.bitrateBps,
                codec: this.options.codec,
                cq: this.options.cq,
                dpr: this.options.dpr,
                endFrameExclusive: item.slice.endFrameExclusive,
                fpsDen: this.options.fpsDen,
                fpsNum: this.options.fpsNum,
                frameReadyTimeoutMs: this.options.frameReadyTimeoutMs,
                gopFrames: this.options.gopFrames,
                height: this.options.height,
                prerollSteps: item.slice.prerollSteps,
                sliceId: item.slice.sliceId,
                startFrame: item.slice.startFrame,
                width: this.options.width,
                wsUrl: ws_url,
              }

              let slice_timeout_ms = Math.max(
                this.options.stallTimeoutMs,
                Math.round((item.slice.frameCount/Math.max(1, target_fps))*1000*2)
              )

              let stats: RenderSliceStats = await Promise.race([
                page.evaluate(
                  (arg0_s: RenderSliceSpec) => (window as any).__dataviewRenderDriver.renderSlice(arg0_s),
                  slice_spec
                ),
                new Promise<never>((_arg0_res, arg1_rej) => {
                  setTimeout(() => {
                    arg1_rej(new Error(`[RenderWorker ${worker_id}] Slice ${item.slice.sliceId} exceeded timeout (${slice_timeout_ms} ms)`))
                  }, slice_timeout_ms)
                }),
              ])

              this.options.frameServer.unregisterSlice(item.slice.sliceId)
              slices_on_browser++
              slice_done = true
              all_stats.push(stats)
              completed_frames += stats.totalFrames

              let elapsed_wall_s = Math.max(0.01, (Date.now() - wall_t0)/1000)
              let agg_fps = completed_frames/elapsed_wall_s
              let agg_rt = agg_fps/target_fps
              let map_skip_pct = stats.totalFrames > 0 ? (stats.cachedMapFrames*100)/stats.totalFrames : 0
              let eta_s = agg_fps > 0 ? Math.max(0, (total_planned_frames - completed_frames)/agg_fps) : 0
              console.log(
                `[RenderPool W${worker_id}] ${stats.sliceId} (${stats.totalFrames}f) done in ${(stats.wallMs/1000).toFixed(1)}s ` +
                `(${stats.fps.toFixed(1)} fps / ${stats.realtimeMultiplier.toFixed(2)}x) | ` +
                `map_skip=${map_skip_pct.toFixed(1)}% (map=${(stats.mapWaitMs/1000).toFixed(1)}s ov=${(stats.overlayDrawMs/1000).toFixed(1)}s comp=${(stats.compositeMs/1000).toFixed(1)}s enc=${(stats.encodeMs/1000).toFixed(1)}s) | ` +
                `AGG=${agg_fps.toFixed(1)} fps (${agg_rt.toFixed(2)}x RT) ETA=${Math.round(eta_s)}s`
              )

              if (this.options.onSliceComplete)
                this.options.onSliceComplete(item, stats)
            } catch (arg0_err: any) {
              this.options.frameServer.unregisterSlice(item.slice.sliceId)
              last_err = arg0_err instanceof Error ? arg0_err : new Error(String(arg0_err))
              console.warn(`[RenderWorker ${worker_id}] Slice ${item.slice.sliceId} attempt ${attempt + 1} failed: ${last_err.message}`)
              await closeBrowser()
            }
          }

          if (!slice_done) {
            failed_error = last_err || new Error(`Slice ${item.slice.sliceId} failed after retries.`)
            break
          }
        }
      } finally {
        if (!failed_error && browser && page && browser.connected && slices_on_browser < recycle_limit) {
          this.warm_workers[worker_id] = { browser, page, slicesOnBrowser: slices_on_browser }
        } else {
          await closeBrowser()
        }
      }
    }

    let worker_promises: Promise<void>[] = []
    for (let w = 0; w < pool_size; w++)
      worker_promises.push(workerLoop(w))

    await Promise.all(worker_promises)
    if (failed_error)
      throw failed_error

    let wall_ms = Math.max(1, Date.now() - wall_t0)
    let total_frames = 0
    let unique_map = 0
    let cached_map = 0
    let skipped_ident = 0
    for (let i = 0; i < all_stats.length; i++) {
      total_frames += all_stats[i].totalFrames
      unique_map += all_stats[i].uniqueMapFrames
      cached_map += all_stats[i].cachedMapFrames
      skipped_ident += all_stats[i].skippedIdenticalFrames
    }

    let agg_fps = (total_frames*1000)/wall_ms

    //Return statement
    return {
      aggregateFps: Math.round(agg_fps*100)/100,
      cachedMapFrames: cached_map,
      realtimeMultiplier: Math.round((agg_fps/target_fps)*100)/100,
      skippedIdenticalFrames: skipped_ident,
      sliceStats: all_stats,
      totalFrames: total_frames,
      uniqueMapFrames: unique_map,
      wallMs: wall_ms,
    }
  }
}

