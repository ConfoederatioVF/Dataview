import { DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N } from '../geopng/types.ts'
import { SmoothGlobeViewport } from './SmoothGlobeViewport.ts'
import type { ColumnarCapitalReconciliationResult } from './stadester_columnar_reconcile.ts'
import {
  buildLabelTemporalViewSignature,
  captureLabelTemporalState,
  clearLabelTemporalHistory,
  getPredecessorLabelTemporalState,
  saveLabelTemporalState,
} from './stadester_label_temporal.ts'
import { getRegisteredSliceSpatialGrid } from './stadester_layout_accel.ts'
import {
  materializeStadesterTimelineFrame,
  parseStadesterTimelinePacket,
} from './stadester_timeline_format.ts'
import type { StadesterColumnarSlice } from './stadester_wire_decoder.ts'
import { parseHexColorToRgba } from './stadester_worker_cache.ts'
import {
  buildColumnarSpatialGrid,
  type WorkerBinaryAttributes,
  type WorkerPlacedLabel,
  type WorkerProcessedPoint,
} from './stadester_worker_columnar.ts'
import {
  runColumnarViewportLayout,
  type ColumnarLayoutRequest,
} from './stadester_worker_layout.ts'
import {
  buildCitiesQueryParams,
  type WorkerInMessage,
  type WorkerOutMessage,
} from './stadester_worker_protocol.ts'
import {
  parseBinaryCitiesWireColumnar,
} from './stadester_wire_decoder.ts'
import { saveViewportCacheEntry, type WorkerViewportCacheEntry } from './stadester_worker_cache.ts'

/**
 * Constructs a `SmoothGlobeViewport` when Globe projection is active with a valid view state.
 *
 * @param {string} arg0_projection
 * @param {any} arg1_view_state
 * @param {number} arg2_window_w
 * @param {number} arg3_window_h
 *
 * @returns {SmoothGlobeViewport | null}
 */
export function buildGlobeViewportIfNeeded (
  arg0_projection: string,
  arg1_view_state: any,
  arg2_window_w: number,
  arg3_window_h: number
): SmoothGlobeViewport | null {
  if (arg0_projection !== 'Globe' || !arg1_view_state)
    return null
  return new SmoothGlobeViewport({
    altitude: arg1_view_state.altitude ?? 1.5,
    bearing: arg1_view_state.bearing ?? 0,
    height: arg3_window_h,
    latitude: arg1_view_state.latitude ?? 20,
    longitude: arg1_view_state.longitude ?? 0,
    pitch: arg1_view_state.pitch ?? 0,
    position: arg1_view_state.position,
    width: arg2_window_w,
    zoom: arg1_view_state.zoom ?? 2,
  })
}

/**
 * Fetches full-world city data for a single idle `PREWARM_YEAR` request, caching it in `worker_viewport_cache` and invoking `on_ready`.
 */
export function fetchAndCachePrewarmYear (
  arg0_msg: Extract<WorkerInMessage, { type: 'PREWARM_YEAR' }>,
  arg1_cache: Map<string, WorkerViewportCacheEntry>,
  arg2_cache_key: string,
  arg3_meta_key: string,
  arg4_controller: AbortController,
  arg5_is_current: () => boolean,
  arg6_on_ready: (arg0_slice: StadesterColumnarSlice) => void,
  arg7_on_finally: () => void
): void {
  let url_params = buildCitiesQueryParams({
    cacheVersion: arg0_msg.cacheVersion,
    dataset: arg0_msg.dataset,
    day: arg0_msg.day,
    includeAliases: arg0_msg.includeAliases,
    maxCities: 0,
    minPop: arg0_msg.minPop,
    month: arg0_msg.month,
    year: arg0_msg.year,
  })
  fetch(`/api/stadester/cities?${url_params.toString()}`, {
    cache: 'no-cache',
    priority: 'low',
    signal: arg4_controller.signal,
  } as RequestInit)
    .then((arg0_res) => (arg0_res.ok ? arg0_res.arrayBuffer() : null))
    .then((arg0_ab) => {
      if (!arg0_ab || arg4_controller.signal.aborted || !arg5_is_current())
        return
      let parsed = parseBinaryCitiesWireColumnar(arg0_ab)
      if (!parsed || parsed.count === 0)
        return
      saveViewportCacheEntry(arg1_cache, arg2_cache_key, {
        bbox: null,
        dataset: arg0_msg.dataset,
        exact_area: 360*180,
        exhausted: true,
        meta_key: arg3_meta_key,
        min_pop: arg0_msg.minPop,
        requested_max: 0,
        slice: parsed,
        viewport_max_cities: 0,
        year: arg0_msg.year,
      })
      arg6_on_ready(parsed)
    })
    .catch(() => {})
    .finally(arg7_on_finally)
}

export interface PrebuiltTimelineFrame {
  binaryAttributes: WorkerBinaryAttributes
  labels: WorkerPlacedLabel[]
  points?: WorkerProcessedPoint[]
  renderedMaxCities: number
  renderedYear: number
  visibleCount: number
}

export interface TimelineWorkerContext {
  maxYearSlices: number
  postMessage: (arg0_msg: WorkerOutMessage, arg1_transfers?: Transferable[]) => void
  yearSliceCache: Map<string, StadesterColumnarSlice>
}

let active_timeline_controller: AbortController | null = null
let active_timeline_job_id = 0
let active_tl_pack: {
  bbox_key: string
  border_dataset: string
  cache_version: string
  dataset: string
  include_aliases: boolean
  max_cities: number
  min_pop: number
  parsed: ReturnType<typeof parseStadesterTimelinePacket>
  year_to_idx: Map<number, number>
} | null = null
let direct_sync_controller: AbortController | null = null
let direct_sync_gen = 0
let direct_sync_in_flight = false
let in_flight_tl_fetch: { controller: AbortController; promise: Promise<ArrayBuffer>; url: string } | null = null
let latest_timeline_priority_year: number | null = null
let pending_direct_sync_msg: Extract<WorkerInMessage, { type: 'LIVE_DIRECT_SYNC' }> | null = null
let yield_channel: MessageChannel | null = null
let yield_queue: Array<() => void> = []


/**
 * Clears the cached parsed `STADTL01` timeline packet held in worker RAM (e.g. on cache rebuild).
 *
 * @returns {void}
 */
export function clearTimelineWorkerPackCache (): void {
  active_tl_pack = null
  clearLabelTemporalHistory()
  if (in_flight_tl_fetch) {
    try { in_flight_tl_fetch.controller.abort() } catch {}
    in_flight_tl_fetch = null
  }
}

/**
 * Yields to the worker message queue in `< 0,1 ms` without Chrome's 4 ms nested `setTimeout(0)` clamp.
 *
 * @returns {Promise<void>}
 */
function yieldWorkerMacrotask (): Promise<void> {
  if (typeof MessageChannel !== 'undefined') {
    if (!yield_channel) {
      yield_channel = new MessageChannel()
      yield_channel.port1.onmessage = () => {
        let next_resolve = yield_queue.shift()
        if (next_resolve)
          next_resolve()
      }
    }
    let ch = yield_channel
    return new Promise<void>((arg0_resolve) => {
      yield_queue.push(arg0_resolve)
      ch.port2.postMessage(0)
    })
  }
  return new Promise<void>((arg0_resolve) => setTimeout(arg0_resolve, 0))
}


/**
 * Updates the live playback target year so an active background `STADTL01` bake job always
 * prioritises the exact year the user is viewing right now instead of baking already-passed years.
 *
 * @param {number} arg0_year
 *
 * @returns {void}
 */
export function updateTimelinePriorityYear (arg0_year: number): void {
  if (Number.isFinite(arg0_year))
    latest_timeline_priority_year = arg0_year
}


/**
 * Cancels any in-flight parallel-thread single-year direct-load pump.
 *
 * @returns {void}
 */
export function cancelLiveDirectSync (): void {
  direct_sync_gen++
  pending_direct_sync_msg = null
  if (direct_sync_controller) {
    try {
      direct_sync_controller.abort()
    } catch {}
    direct_sync_controller = null
  }
}


/**
 * Cancels any in-flight `STADTL01` timeline fetch or background frame baking loop.
 *
 * @param {boolean} [arg0_keep_direct=false]
 *
 * @returns {void}
 */
export function cancelActiveTimelinePackJob (arg0_keep_direct?: boolean, arg1_keep_fetch_url?: string): void {
  active_timeline_job_id++
  if (active_timeline_controller) {
    active_timeline_controller.abort()
    active_timeline_controller = null
  }
  if (in_flight_tl_fetch && (!arg1_keep_fetch_url || in_flight_tl_fetch.url !== arg1_keep_fetch_url)) {
    try { in_flight_tl_fetch.controller.abort() } catch {}
    in_flight_tl_fetch = null
  }
  if (!arg0_keep_direct)
    cancelLiveDirectSync()
}


/**
 * Single-flight parallel-thread direct-load pump for Stadestér playback:
 * loads ONE live playhead year directly on the worker thread without blocking playback,
 * transfers the GPU frame immediately, and upon completion immediately launches ONE
 * fresh direct load for the latest playhead year (zero stale backlog!).
 *
 * @param {Extract<WorkerInMessage, { type: 'LIVE_DIRECT_SYNC' }>} arg0_msg
 * @param {TimelineWorkerContext} arg1_ctx
 *
 * @returns {Promise<void>}
 */
export async function handleLiveDirectSync (
  arg0_msg: Extract<WorkerInMessage, { type: 'LIVE_DIRECT_SYNC' }>,
  arg1_ctx: TimelineWorkerContext
): Promise<void> {
  let ctx = arg1_ctx
  pending_direct_sync_msg = arg0_msg
  if (direct_sync_in_flight)
    return

  direct_sync_in_flight = true
  let my_gen = direct_sync_gen

  try {
    for (; pending_direct_sync_msg !== null && my_gen === direct_sync_gen;) {
      let msg = pending_direct_sync_msg
      pending_direct_sync_msg = null

      let yr = msg.targetYear
      let border_ds = msg.borderDataset || 'defacto_borders'
      let cache_ver = msg.cacheVersion || ''
      let bbox_key = msg.bbox ? msg.bbox.map((arg0_v) => Number(arg0_v.toFixed(2))).join(',') : ''
      let slice_suffix = bbox_key ? `:${bbox_key}` : ''
      let ver_suffix = cache_ver ? `:v${cache_ver}` : ''
      let yk = `${msg.dataset}:${border_ds}:${yr}:${msg.minPop}:${msg.maxCities}${slice_suffix}${ver_suffix}`
      let slice = ctx.yearSliceCache.get(yk)
      let fetch_ok = Boolean(slice)

      //Fast-path RAM materialisation when LOAD_TIMELINE_PACK already downloaded STADTL01 (0 HTTP, < 0,5 ms)
      if (
        !slice &&
        active_tl_pack &&
        active_tl_pack.dataset === msg.dataset &&
        active_tl_pack.border_dataset === border_ds &&
        active_tl_pack.cache_version === cache_ver &&
        active_tl_pack.bbox_key === bbox_key &&
        active_tl_pack.max_cities === msg.maxCities &&
        active_tl_pack.include_aliases === Boolean(msg.includeAliases) &&
        Math.abs(active_tl_pack.min_pop - msg.minPop) < 1e-6
      ) {
        let fi = active_tl_pack.year_to_idx.get(yr)
        if (fi !== undefined) {
          //If LOAD_TIMELINE_PACK is actively baking this exact pack right now, defer to its priority-first batch instead of duplicating layout work
          if (active_timeline_controller !== null) {
            latest_timeline_priority_year = yr
            continue
          }
          slice = materializeStadesterTimelineFrame(active_tl_pack.parsed, fi)
          putYearSliceCache(ctx.yearSliceCache, yk, slice, ctx.maxYearSlices)
          fetch_ok = true
        }
      }

      if (!slice && !fetch_ok) {
        let controller = new AbortController()
        direct_sync_controller = controller
        let url_params = buildCitiesQueryParams({
          bbox: msg.bbox,
          borderDataset: border_ds,
          cacheVersion: cache_ver,
          dataset: msg.dataset,
          includeAliases: msg.includeAliases,
          maxCities: msg.maxCities,
          minPop: msg.minPop,
          year: yr,
        })
        try {
          let res = await fetch(`/api/stadester/cities.json?${url_params.toString()}`, {
            cache: 'no-cache',
            priority: 'high',
            signal: controller.signal,
          } as RequestInit)
          if (my_gen !== direct_sync_gen || controller.signal.aborted)
            break
          if (res.ok) {
            let ab = await res.arrayBuffer()
            if (my_gen !== direct_sync_gen || controller.signal.aborted)
              break
            let parsed = parseBinaryCitiesWireColumnar(ab)
            if (parsed) {
              slice = parsed
              fetch_ok = true
              putYearSliceCache(ctx.yearSliceCache, yk, parsed, ctx.maxYearSlices)
            }
          }
        } catch (arg0_err: any) {
          if (arg0_err?.name === 'AbortError' || my_gen !== direct_sync_gen)
            break
        } finally {
          if (direct_sync_controller === controller)
            direct_sync_controller = null
        }
      }

      if (my_gen !== direct_sync_gen)
        break
      if (!fetch_ok)
        continue

      let tpl = msg.layoutTemplate
      let frame: PrebuiltTimelineFrame
      if (!slice || slice.count === 0) {
        frame = {
          binaryAttributes: {
            fillColors: new Uint8Array(0),
            length: 0,
            lineColors: new Uint8Array(0),
            positions: new Float32Array(0),
            radii: new Float32Array(0),
          },
          labels: [],
          points: tpl.includePointsArray ? [] : undefined,
          renderedMaxCities: msg.viewportMaxCities ?? msg.maxCities,
          renderedYear: yr,
          visibleCount: 0,
        }
      } else {
        let view_state = tpl.viewState || null
        let window_h = tpl.windowH || 1080
        let window_w = tpl.windowW || 1920
        let globe_viewport = buildGlobeViewportIfNeeded(tpl.projection, view_state, window_w, window_h)
        let layout_req: ColumnarLayoutRequest = {
          bleedScale: msg.maxCities <= 0 ? 1.50 : 1.08,
          bubbleSize: tpl.bubbleSize ?? 1.0,
          colorMode: tpl.colorMode || 'growth',
          displayOptions: tpl.displayOptions,
          excludedRegions: tpl.excludedRegions,
          forceEmit: true,
          globeViewport: globe_viewport,
          growthPalette: tpl.growthPalette || 'Rainbow',
          heuristicCulling: tpl.heuristicCulling !== undefined ? Boolean(tpl.heuristicCulling) : true,
          includePointsArray: Boolean(tpl.includePointsArray),
          isMobile: Boolean(tpl.isMobile),
          labelCollision: tpl.labelCollision !== false,
          labelFontSize: tpl.labelFontSize ?? 1.0,
          labelGuaranteedTopN: tpl.labelGuaranteedTopN ?? DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N,
          labelPadding: tpl.labelPadding !== false,
          largeCityContrast: tpl.largeCityContrast ?? 1.0,
          maxCities: msg.viewportMaxCities ?? msg.maxCities,
          opacity: tpl.opacity !== undefined ? tpl.opacity : 0.7,
          populationPalette: tpl.populationPalette || 'Plasma',
          prefixedNationalLabels: Boolean(tpl.prefixedNationalLabels),
          projection: tpl.projection,
          regionPalette: tpl.regionPalette || 'Default',
          selectedCityKey: tpl.selectedCityKey || null,
          selectedRegions: tpl.selectedRegions,
          showCapitals: tpl.showCapitals !== false,
          showLabels: tpl.showLabels !== false,
          viewState: view_state,
          windowH: window_h,
          windowW: window_w,
        }
        let reconciled: ColumnarCapitalReconciliationResult = {
          cap_color_by_idx: slice.cap_color_by_idx,
          cap_name_by_idx: slice.cap_name_by_idx,
          cap_state_id_by_idx: slice.cap_state_id_by_idx || new Map(),
          is_capital: slice.capitals,
        }
        let grid = getRegisteredSliceSpatialGrid(slice, reconciled.is_capital)
          || buildColumnarSpatialGrid(slice, reconciled.is_capital)
        let view_sig = buildLabelTemporalViewSignature(layout_req)
        let prev_temporal = getPredecessorLabelTemporalState(msg.styleViewKey, yr, tpl.projection, view_sig)
        let out = runColumnarViewportLayout(
          slice,
          reconciled,
          grid,
          layout_req,
          parseHexColorToRgba,
          { current_year: yr },
          { omitPickBase: true, temporalLabelState: prev_temporal }
        )
        let placed_labels = out.labels || []
        saveLabelTemporalState(msg.styleViewKey, captureLabelTemporalState(placed_labels, yr, tpl.projection, view_sig))
        frame = {
          binaryAttributes: out.binaryAttributes || {
            fillColors: new Uint8Array(0),
            length: 0,
            lineColors: new Uint8Array(0),
            positions: new Float32Array(0),
            radii: new Float32Array(0),
          },
          labels: placed_labels,
          points: tpl.includePointsArray ? (out.points || []) : undefined,
          renderedMaxCities: msg.viewportMaxCities ?? msg.maxCities,
          renderedYear: yr,
          visibleCount: out.visibleCount || 0,
        }
      }

      if (my_gen !== direct_sync_gen)
        break

      let transfers = collectPrebuiltFrameTransferables([frame])
      ctx.postMessage(
        {
          frames: [frame],
          isFinal: false,
          packKey: 'direct_sync',
          projection: tpl.projection,
          styleViewKey: msg.styleViewKey,
          type: 'TIMELINE_FRAMES_BATCH',
        },
        transfers
      )
      await yieldWorkerMacrotask()
    }
  } finally {
    direct_sync_in_flight = false
    if (pending_direct_sync_msg !== null && my_gen === direct_sync_gen) {
      let next_msg = pending_direct_sync_msg
      pending_direct_sync_msg = null
      void handleLiveDirectSync(next_msg, ctx)
    }
  }
}


/**
 * Collects zero-copy Transferable buffers from a batch of pre-baked Stadestér GPU frames.
 *
 * @param {PrebuiltTimelineFrame[]} arg0_frames
 *
 * @returns {Transferable[]}
 */
function collectPrebuiltFrameTransferables (arg0_frames: PrebuiltTimelineFrame[]): Transferable[] {
  let seen = new Set<ArrayBuffer>()
  let add = (arg0_v: ArrayBufferView | undefined) => {
    if (arg0_v && arg0_v.buffer && arg0_v.buffer.byteLength > 0)
      seen.add(arg0_v.buffer as ArrayBuffer)
  }
  for (let i = 0; i < arg0_frames.length; i++) {
    let ba = arg0_frames[i].binaryAttributes
    if (!ba)
      continue
    add(ba.positions)
    add(ba.fillColors)
    add(ba.lineColors)
    add(ba.radii)
  }
  return Array.from(seen)
}


/**
 * Stores a `StadesterColumnarSlice` in the worker's LRU per-year slice cache.
 *
 * @param {Map<string, StadesterColumnarSlice>} arg0_cache
 * @param {string} arg1_key
 * @param {StadesterColumnarSlice} arg2_slice
 * @param {number} arg3_max_entries
 *
 * @returns {void}
 */
export function putYearSliceCache (
  arg0_cache: Map<string, StadesterColumnarSlice>,
  arg1_key: string,
  arg2_slice: StadesterColumnarSlice,
  arg3_max_entries: number
): void {
  if (arg0_cache.has(arg1_key))
    arg0_cache.delete(arg1_key)
  for (; arg0_cache.size >= arg3_max_entries;) {
    let oldest = arg0_cache.keys().next().value
    if (oldest !== undefined)
      arg0_cache.delete(oldest)
    else
      break
  }
  arg0_cache.set(arg1_key, arg2_slice)
}


/**
 * Fetches (unless already cached in `worker_year_slice_cache`) a deduplicated `STADTL01` timeline pack,
 * materialises each year into `worker_year_slice_cache`, and progressively bakes & transfers GPU-ready
 * frames so `useStadesterWorker` commits each playback year synchronously in `< 0,05 ms`.
 *
 * @param {Extract<WorkerInMessage, { type: 'LOAD_TIMELINE_PACK' }>} arg0_msg
 * @param {TimelineWorkerContext} arg1_ctx
 *
 * @returns {Promise<void>}
 */
export async function handleLoadTimelinePack (
  arg0_msg: Extract<WorkerInMessage, { type: 'LOAD_TIMELINE_PACK' }>,
  arg1_ctx: TimelineWorkerContext
): Promise<void> {
  //Convert from parameters
  let ctx = arg1_ctx
  let msg = arg0_msg

  //Function body
  let border_ds = msg.borderDataset || 'defacto_borders'
  let cache_ver = msg.cacheVersion || ''
  let step = Math.max(1, Math.min(200, Math.round(msg.step || 1)))
  let bbox_key = msg.bbox ? msg.bbox.map((arg0_v) => Number(arg0_v.toFixed(2))).join(',') : ''
  let url_params = new URLSearchParams({
    dataset: msg.dataset,
    endYear: String(msg.endYear),
    maxCities: String(msg.maxCities),
    minPop: String(msg.minPop),
    startYear: String(msg.startYear),
    step: String(step),
  })
  if (border_ds !== 'defacto_borders')
    url_params.set('borderDataset', border_ds)
  if (bbox_key)
    url_params.set('bbox', bbox_key)
  if (msg.includeAliases)
    url_params.set('includeAliases', '1')
  if (cache_ver)
    url_params.set('v', cache_ver)
  let pack_url = `/api/stadester/timeline.bin?${url_params.toString()}`

  //Preserve an already-downloading identical STADTL pack so style/play transitions never discard 95%-done WAN transfers
  cancelActiveTimelinePackJob(true, pack_url)
  let my_job_id = ++active_timeline_job_id
  let controller = new AbortController()
  active_timeline_controller = controller
  if (msg.priorityYear !== undefined && (latest_timeline_priority_year === null || msg.isPlaying))
    latest_timeline_priority_year = msg.priorityYear

  let years: number[] = []
  for (let y = msg.startYear; y <= msg.endYear; y += step) {
    let adj = (y === 0) ? 1 : y
    if (years.length === 0 || years[years.length - 1] !== adj)
      years.push(adj)
  }
  if (years.length > 0 && years[years.length - 1] < msg.endYear) {
    let last_y = (msg.endYear === 0) ? 1 : msg.endYear
    if (years[years.length - 1] !== last_y)
      years.push(last_y)
  }
  if (years.length === 0)
    return

  let slice_suffix = bbox_key ? `:${bbox_key}` : ''
  let ver_suffix = cache_ver ? `:v${cache_ver}` : ''
  let parsed_tl: ReturnType<typeof parseStadesterTimelinePacket> | null = null
  let tl_year_to_idx: Map<number, number> | null = null

  //Reuse resident STADTL01 pack in RAM if it already covers this exact query window (0 HTTP on replay / LRU roll)
  let resident_matches = Boolean(
    active_tl_pack &&
    active_tl_pack.dataset === msg.dataset &&
    active_tl_pack.border_dataset === border_ds &&
    active_tl_pack.cache_version === cache_ver &&
    active_tl_pack.bbox_key === bbox_key &&
    active_tl_pack.max_cities === msg.maxCities &&
    active_tl_pack.include_aliases === Boolean(msg.includeAliases) &&
    Math.abs(active_tl_pack.min_pop - msg.minPop) < 1e-6
  )

  //Check if all requested years are already resident in `worker_year_slice_cache` or `active_tl_pack`
  let missing_any = false
  for (let i = 0; i < years.length; i++) {
    let yk = `${msg.dataset}:${border_ds}:${years[i]}:${msg.minPop}:${msg.maxCities}${slice_suffix}${ver_suffix}`
    if (!ctx.yearSliceCache.has(yk)) {
      if (resident_matches && active_tl_pack!.year_to_idx.has(years[i]))
        continue
      missing_any = true
      break
    }
  }
  if (!missing_any && resident_matches && active_tl_pack) {
    parsed_tl = active_tl_pack.parsed
    tl_year_to_idx = active_tl_pack.year_to_idx
  }

  try {
    if (missing_any) {
      let fetch_entry = (in_flight_tl_fetch && in_flight_tl_fetch.url === pack_url && !in_flight_tl_fetch.controller.signal.aborted)
        ? in_flight_tl_fetch
        : null
      if (!fetch_entry) {
        let fetch_ctrl = new AbortController()
        let fetch_promise = fetch(pack_url, {
          cache: 'no-cache',
          priority: 'low',
          signal: fetch_ctrl.signal,
        } as RequestInit).then((arg0_res) => {
          if (!arg0_res.ok)
            throw new Error(`HTTP ${arg0_res.status} loading Stadestér timeline pack`)
          return arg0_res.arrayBuffer()
        })
        fetch_entry = { controller: fetch_ctrl, promise: fetch_promise, url: pack_url }
        in_flight_tl_fetch = fetch_entry
        void fetch_promise.finally(() => {
          if (in_flight_tl_fetch === fetch_entry)
            in_flight_tl_fetch = null
        }).catch(() => {})
      }

      let ab = await fetch_entry.promise
      if (my_job_id !== active_timeline_job_id || controller.signal.aborted)
        return

      parsed_tl = parseStadesterTimelinePacket(ab)
      tl_year_to_idx = new Map<number, number>()
      for (let fi = 0; fi < parsed_tl.num_frames; fi++)
        tl_year_to_idx.set(parsed_tl.frame_years[fi], fi)
      active_tl_pack = {
        bbox_key,
        border_dataset: border_ds,
        cache_version: cache_ver,
        dataset: msg.dataset,
        include_aliases: Boolean(msg.includeAliases),
        max_cities: msg.maxCities,
        min_pop: msg.minPop,
        parsed: parsed_tl,
        year_to_idx: tl_year_to_idx,
      }
      //Abort redundant per-year HTTP direct-sync now that the full STADTL01 window is resident in RAM
      if (latest_timeline_priority_year !== null && tl_year_to_idx.has(latest_timeline_priority_year))
        cancelLiveDirectSync()
    }

    if (my_job_id !== active_timeline_job_id || controller.signal.aborted)
      return

    let tpl = msg.layoutTemplate
    let view_state = tpl.viewState || null
    let window_h = tpl.windowH || 1080
    let window_w = tpl.windowW || 1920
    let globe_viewport = buildGlobeViewportIfNeeded(tpl.projection, view_state, window_w, window_h)

    let layout_req: ColumnarLayoutRequest = {
      bleedScale: msg.maxCities <= 0 ? 1.50 : 1.08,
      bubbleSize: tpl.bubbleSize ?? 1.0,
      colorMode: tpl.colorMode || 'growth',
      displayOptions: tpl.displayOptions,
      excludedRegions: tpl.excludedRegions,
      forceEmit: true,
      globeViewport: globe_viewport,
      growthPalette: tpl.growthPalette || 'Rainbow',
      heuristicCulling: tpl.heuristicCulling !== undefined ? Boolean(tpl.heuristicCulling) : true,
      includePointsArray: Boolean(tpl.includePointsArray),
      isMobile: Boolean(tpl.isMobile),
      labelCollision: tpl.labelCollision !== false,
      labelFontSize: tpl.labelFontSize ?? 1.0,
      labelGuaranteedTopN: tpl.labelGuaranteedTopN ?? DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N,
      labelPadding: tpl.labelPadding !== false,
      largeCityContrast: tpl.largeCityContrast ?? 1.0,
      maxCities: msg.viewportMaxCities ?? msg.maxCities,
      opacity: tpl.opacity !== undefined ? tpl.opacity : 0.7,
      populationPalette: tpl.populationPalette || 'Plasma',
      prefixedNationalLabels: Boolean(tpl.prefixedNationalLabels),
      projection: tpl.projection,
      regionPalette: tpl.regionPalette || 'Default',
      selectedCityKey: tpl.selectedCityKey || null,
      selectedRegions: tpl.selectedRegions,
      showCapitals: tpl.showCapitals !== false,
      showLabels: tpl.showLabels !== false,
      viewState: view_state,
      windowH: window_h,
      windowW: window_w,
    }

    //Dynamic priority queue: always bake the user's LIVE playback year first (never overwrite live priority updates that arrived while HTTP was in flight!)
    let remaining_years = new Set<number>(years)
    let pickNextBatchYears = (arg0_limit: number): number[] => {
      let target_yr = (latest_timeline_priority_year !== null && latest_timeline_priority_year >= years[0] && latest_timeline_priority_year <= years[years.length - 1])
        ? latest_timeline_priority_year
        : (msg.priorityYear ?? years[0])
      let start_idx = 0
      for (let i = 0; i < years.length; i++) {
        if (years[i] >= target_yr) {
          start_idx = i
          break
        }
      }
      let batch: number[] = []
      for (let i = start_idx; i < years.length && batch.length < arg0_limit; i++) {
        let yr = years[i]
        if (remaining_years.has(yr)) {
          remaining_years.delete(yr)
          batch.push(yr)
        }
      }
      for (let i = 0; i < start_idx && batch.length < arg0_limit; i++) {
        let yr = years[i]
        if (remaining_years.has(yr)) {
          remaining_years.delete(yr)
          batch.push(yr)
        }
      }
      return batch
    }

    let year_ref = { current_year: years[0] }
    let view_sig = buildLabelTemporalViewSignature(layout_req)
    let batch_num = 0

    for (; remaining_years.size > 0;) {
      if (my_job_id !== active_timeline_job_id || controller.signal.aborted)
        return

      let batch_size = msg.isPlaying
        ? ((batch_num === 0) ? 1 : 3)
        : ((batch_num === 0) ? 2 : 6)
      let batch_years = pickNextBatchYears(batch_size)
      if (batch_years.length === 0)
        break
      let batch_frames: PrebuiltTimelineFrame[] = []

      for (let bi = 0; bi < batch_years.length; bi++) {
        let yr = batch_years[bi]
        let yk = `${msg.dataset}:${border_ds}:${yr}:${msg.minPop}:${msg.maxCities}${slice_suffix}${ver_suffix}`
        let slice = ctx.yearSliceCache.get(yk)
        if (!slice && parsed_tl && tl_year_to_idx) {
          let fi = tl_year_to_idx.get(yr)
          if (fi !== undefined) {
            slice = materializeStadesterTimelineFrame(parsed_tl, fi)
            putYearSliceCache(ctx.yearSliceCache, yk, slice, ctx.maxYearSlices)
          }
        }
        if (!slice || slice.count === 0) {
          batch_frames.push({
            binaryAttributes: {
              fillColors: new Uint8Array(0),
              length: 0,
              lineColors: new Uint8Array(0),
              positions: new Float32Array(0),
              radii: new Float32Array(0),
            },
            labels: [],
            points: tpl.includePointsArray ? [] : undefined,
            renderedMaxCities: msg.viewportMaxCities ?? msg.maxCities,
            renderedYear: yr,
            visibleCount: 0,
          })
          continue
        }

        year_ref.current_year = yr
        let reconciled: ColumnarCapitalReconciliationResult = {
          cap_color_by_idx: slice.cap_color_by_idx,
          cap_name_by_idx: slice.cap_name_by_idx,
          cap_state_id_by_idx: slice.cap_state_id_by_idx || new Map(),
          is_capital: slice.capitals,
        }
        let grid = getRegisteredSliceSpatialGrid(slice, reconciled.is_capital)
          || buildColumnarSpatialGrid(slice, reconciled.is_capital)
        let prev_temporal = getPredecessorLabelTemporalState(msg.styleViewKey, yr, tpl.projection, view_sig)

        let out = runColumnarViewportLayout(
          slice,
          reconciled,
          grid,
          layout_req,
          parseHexColorToRgba,
          year_ref,
          { omitPickBase: true, temporalLabelState: prev_temporal }
        )
        let placed_labels = out.labels || []
        saveLabelTemporalState(msg.styleViewKey, captureLabelTemporalState(placed_labels, yr, tpl.projection, view_sig))
        batch_frames.push({
          binaryAttributes: out.binaryAttributes || {
            fillColors: new Uint8Array(0),
            length: 0,
            lineColors: new Uint8Array(0),
            positions: new Float32Array(0),
            radii: new Float32Array(0),
          },
          labels: placed_labels,
          points: tpl.includePointsArray ? (out.points || []) : undefined,
          renderedMaxCities: msg.viewportMaxCities ?? msg.maxCities,
          renderedYear: yr,
          visibleCount: out.visibleCount || 0,
        })
      }

      if (my_job_id !== active_timeline_job_id || controller.signal.aborted)
        return

      let is_final = remaining_years.size === 0
      let transfers = collectPrebuiltFrameTransferables(batch_frames)
      ctx.postMessage(
        {
          frames: batch_frames,
          isFinal: is_final,
          packKey: msg.packKey,
          projection: tpl.projection,
          styleViewKey: msg.styleViewKey,
          type: 'TIMELINE_FRAMES_BATCH',
        },
        transfers
      )
      batch_num++

      //Yield cleanly without Chrome's 4 ms setTimeout clamp so interactive/priority messages preempt in < 0,1 ms
      if (!is_final)
        await yieldWorkerMacrotask()
    }
  } catch (arg0_err: any) {
    if (arg0_err?.name === 'AbortError' || my_job_id !== active_timeline_job_id)
      return
    ctx.postMessage({
      error: arg0_err?.message || String(arg0_err),
      packKey: msg.packKey,
      type: 'TIMELINE_PACK_ERROR',
    })
  } finally {
    if (active_timeline_controller === controller)
      active_timeline_controller = null
  }
}
