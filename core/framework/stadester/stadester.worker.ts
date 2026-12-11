import type { StadesterDisplayOptions } from '../geopng/types.ts'
import { SmoothGlobeViewport } from './SmoothGlobeViewport.ts'
import {
  reconcileColumnarCapitals,
  type ColumnarCapitalReconciliationResult,
} from './stadester_columnar_reconcile.ts'
import {
  buildBorderLookup,
  decodeColumnarUtf8String,
  getBBoxLonSpan,
  isGeoBBoxContained,
  parseBinaryCitiesWireColumnar,
  scaleGeoBBox,
  snapGeoBBoxToGrid,
  type BorderLookup,
  type CompactBorderFeature,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'
import {
  buildColumnarSpatialGrid,
  convertWorkerCitiesToColumnar,
  createEmptyColumnarSlice,
  mergeColumnarActiveWithBase,
  mergeOrderedColumnarSlices,
  refreshColumnarGridCapitalFlags,
  type ColumnarSpatialGrid,
  type WorkerBinaryAttributes,
  type WorkerCityInput,
  type WorkerPickBase,
  type WorkerPickTable,
  type WorkerPlacedLabel,
  type WorkerProcessedPoint,
} from './stadester_worker_columnar.ts'
import {
  runColumnarViewportLayout,
  type ColumnarLayoutRequest,
} from './stadester_worker_layout.ts'

export type {
  WorkerBinaryAttributes,
  WorkerCityInput,
  WorkerPickBase,
  WorkerPickTable,
  WorkerPlacedLabel,
  WorkerProcessedPoint,
}

export type WorkerInMessage =
  | {
      cities: WorkerCityInput[]
      type: 'APPEND_DATA'
      year: number
    }
  | {
      restoreBase: boolean
      type: 'CANCEL_VIEWPORT'
    }
  | {
      contextSignature?: string
      features: CompactBorderFeature[]
      type: 'SET_BORDERS_CONTEXT'
      year: number
    }
  | {
      cities: WorkerCityInput[]
      dataset?: string
      maxCities?: number
      minPop?: number
      preserveBase?: boolean
      type: 'SET_DATA'
      year: number
    }
  | {
      buffer: ArrayBuffer
      dataset?: string
      maxCities?: number
      minPop?: number
      preserveBase?: boolean
      type: 'SET_DATA_BIN'
      year: number
    }
  | {
      bbox?: [number, number, number, number]
      coalesceMs?: number
      colorMode?: string
      dataset: string
      day?: number
      exactArea?: number
      exactBbox?: [number, number, number, number]
      includeAliases?: boolean
      maxCities: number
      minPop: number
      month?: number
      normZoom: number
      streamId: number
      streamMinCitiesThreshold?: number
      type: 'STREAM_VIEWPORT'
      viewportMaxCities?: number
      year: number
    }
  | {
      bubbleSize: number
      colorMode: 'growth' | 'population' | 'region' | 'continent'
      displayOptions?: StadesterDisplayOptions
      forceEmit?: boolean
      growthPalette: string
      heuristicCulling?: boolean
      includePointsArray?: boolean
      isHalo: boolean
      isMobile?: boolean
      labelCollision: boolean
      largeCityContrast?: number
      maxCities?: number
      opacity?: number
      populationPalette?: string
      projection: string
      regionPalette?: string
      reqId: number
      selectedCityKey?: string | null
      showCapitals?: boolean
      showLabels: boolean
      type: 'LAYOUT_VIEWPORT'
      viewState: any
      windowH: number
      windowW: number
    }

export type WorkerOutMessage =
  | {
      binaryAttributes?: WorkerBinaryAttributes
      isFromStream?: boolean
      labels?: WorkerPlacedLabel[]
      labelsChanged: boolean
      pickTable?: WorkerPickTable
      points?: WorkerProcessedPoint[]
      pointsChanged: boolean
      projection?: string
      reconciledInWorker: boolean
      reqId: number
      selectedCityPoint?: WorkerProcessedPoint | null
      streamComplete?: boolean
      streamId?: number
      streamRequestedMax?: number
      streamResultCount?: number
      totalCount: number
      type: 'LAYOUT_RESULT'
      visibleCount: number
    }
  | {
      error: string
      reqId: number
      type: 'LAYOUT_ERROR'
    }

interface WorkerViewportCacheEntry {
  bbox: [number, number, number, number] | null
  dataset: string
  exact_area: number
  exhausted: boolean
  meta_key: string
  min_pop: number
  requested_max: number
  slice: StadesterColumnarSlice
  viewport_max_cities: number
  year: number
}

let EMPTY_RECONCILED: ColumnarCapitalReconciliationResult = {
  cap_color_by_idx: new Map(),
  cap_name_by_idx: new Map(),
  cap_state_id_by_idx: new Map(),
  is_capital: new Uint8Array(0),
}
let EMPTY_GRID: ColumnarSpatialGrid = {
  fine_has_cap: new Uint8Array(16200),
  fine_lens: new Uint32Array(16200),
  fine_max_pop: new Float64Array(16200),
  fine_offs: new Uint32Array(16200),
  grid_indices: new Uint32Array(0),
  macro_counts: new Uint32Array(648),
  macro_has_cap: new Uint8Array(648),
  macro_max_pop: new Float64Array(648),
}
let MAX_VIEWPORT_CACHE_ENTRIES = 24
let active_base_dataset = ''
let active_base_max_cities = 4000
let active_base_min_pop = 0.01
let active_base_year = 1950
let active_border_lookup: BorderLookup | null = null
let active_grid: ColumnarSpatialGrid = EMPTY_GRID
let active_reconciled: ColumnarCapitalReconciliationResult = EMPTY_RECONCILED
let active_slice: StadesterColumnarSlice = createEmptyColumnarSlice()
let active_slice_gen = 0
let active_stream_id = 0
let base_slice: StadesterColumnarSlice | null = null
let current_year = 1950
let hex_rgba_cache = new Map<string, [number, number, number, number]>()
let last_borders_sig = ''
let last_labels_sig = ''
let last_layout_msg: Extract<WorkerInMessage, { type: 'LAYOUT_VIEWPORT' }> | null = null
let sent_pick_base_gen = -1
let state_year_ref = { current_year: 1950 }
let viewport_stream_controller: AbortController | null = null
let worker_viewport_cache = new Map<string, WorkerViewportCacheEntry>()


/**
 * Parses a hex colour string into a cached 4-byte RGBA tuple for Deck.gl labels/points.
 *
 * @param {string} [arg0_hex]
 * @param {number} [arg1_alpha=255]
 *
 * @returns {[number, number, number, number] | undefined}
 */
function parseHexColorToRgba (
  arg0_hex?: string,
  arg1_alpha: number = 255
): [number, number, number, number] | undefined {
  let alpha = arg1_alpha
  let hex = arg0_hex

  if (!hex || typeof hex !== 'string')
    return undefined

  let cache_key = `${hex}:${alpha}`
  let cached = hex_rgba_cache.get(cache_key)
  if (cached)
    return cached

  let clean = hex.trim().replace('#', '')
  if (clean.length === 3)
    clean = `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`
  if (clean.length < 6)
    return undefined

  let r = parseInt(clean.slice(0, 2), 16)
  let g = parseInt(clean.slice(2, 4), 16)
  let b = parseInt(clean.slice(4, 6), 16)
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b))
    return undefined

  let rgba: [number, number, number, number] = [r, g, b, alpha]
  hex_rgba_cache.set(cache_key, rgba)
  return rgba
}


/**
 * Cancels any active viewport stream in the worker.
 *
 * @returns {void}
 */
function abortActiveViewportStream (): void {
  active_stream_id++
  if (viewport_stream_controller) {
    viewport_stream_controller.abort()
    viewport_stream_controller = null
  }
}


/**
 * Applies a columnar slice into worker active state, reconciling against cached border polities and building spatial grids.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {boolean} [arg1_rebuild_grid=true]
 *
 * @returns {void}
 */
function activateColumnarSlice (arg0_slice: StadesterColumnarSlice, arg1_rebuild_grid: boolean = true): void {
  if (arg0_slice !== active_slice)
    active_slice_gen++
  active_slice = arg0_slice
  last_labels_sig = ''
  if (active_slice.count === 0) {
    active_reconciled = EMPTY_RECONCILED
    active_grid = EMPTY_GRID
    return
  }

  active_reconciled = active_border_lookup
    ? reconcileColumnarCapitals(active_slice, active_border_lookup, current_year)
    : {
        cap_color_by_idx: active_slice.cap_color_by_idx,
        cap_name_by_idx: active_slice.cap_name_by_idx,
        cap_state_id_by_idx: new Map(),
        is_capital: active_slice.capitals,
      }

  if (arg1_rebuild_grid || active_grid.grid_indices.length !== active_slice.count) {
    active_grid = buildColumnarSpatialGrid(active_slice, active_reconciled.is_capital)
  } else {
    refreshColumnarGridCapitalFlags(active_slice, active_reconciled.is_capital, active_grid)
  }
}


/**
 * Computes a concise signature for placed labels so steady camera pans avoid resending identical JS label arrays.
 *
 * @param {WorkerPlacedLabel[]} arg0_labels
 * @param {string} arg1_projection
 *
 * @returns {string}
 */
function buildLabelsSignature (arg0_labels: WorkerPlacedLabel[], arg1_projection: string): string {
  let labels = arg0_labels
  let len = labels.length
  if (len === 0)
    return `0:${arg1_projection}`
  let f = labels[0]
  let m = labels[len >> 1]
  let l = labels[len - 1]
  return `${len}:${arg1_projection}:${f.key}:${f.shortName}:${Boolean(f.isCapital)}:${m.key}:${l.key}:${l.shortName}`
}


/**
 * Runs columnar viewport layout on the current active slice and posts zero-copy GPU attribute buffers.
 *
 * @param {Extract<WorkerInMessage, { type: 'LAYOUT_VIEWPORT' }>} arg0_msg
 * @param {Record<string, any>} [arg1_stream_meta]
 *
 * @returns {void}
 */
function executeAndPostLayout (
  arg0_msg: Extract<WorkerInMessage, { type: 'LAYOUT_VIEWPORT' }>,
  arg1_stream_meta?: Record<string, any>
): void {
  let msg = arg0_msg
  let view_state = msg.viewState || null
  let window_h = msg.windowH || 1080
  let window_w = msg.windowW || 1920
  let globe_viewport: SmoothGlobeViewport | null = null

  if (msg.projection === 'Globe' && view_state) {
    globe_viewport = new SmoothGlobeViewport({
      altitude: view_state.altitude ?? 1.5,
      bearing: view_state.bearing ?? 0,
      height: window_h,
      latitude: view_state.latitude ?? 20,
      longitude: view_state.longitude ?? 0,
      pitch: view_state.pitch ?? 0,
      position: view_state.position,
      width: window_w,
      zoom: view_state.zoom ?? 2,
    })
  }

  let layout_req: ColumnarLayoutRequest = {
    bubbleSize: msg.bubbleSize ?? 1.0,
    colorMode: msg.colorMode || 'growth',
    displayOptions: msg.displayOptions,
    forceEmit: Boolean(msg.forceEmit),
    globeViewport: globe_viewport,
    growthPalette: msg.growthPalette || 'Rainbow',
    heuristicCulling: msg.heuristicCulling !== undefined ? Boolean(msg.heuristicCulling) : true,
    includePointsArray: Boolean(msg.includePointsArray),
    isMobile: Boolean(msg.isMobile),
    labelCollision: msg.labelCollision !== false,
    largeCityContrast: msg.largeCityContrast ?? 1.0,
    maxCities: msg.maxCities !== undefined ? msg.maxCities : 4000,
    opacity: msg.opacity !== undefined ? msg.opacity : 0.7,
    populationPalette: msg.populationPalette || 'Plasma',
    projection: msg.projection,
    regionPalette: msg.regionPalette || 'Default',
    selectedCityKey: msg.selectedCityKey || null,
    showCapitals: msg.showCapitals !== false,
    showLabels: msg.showLabels !== false,
    viewState: view_state,
    windowH: window_h,
    windowW: window_w,
  }

  state_year_ref.current_year = current_year
  let need_pick_base = !layout_req.includePointsArray && active_slice_gen !== sent_pick_base_gen
  let out = runColumnarViewportLayout(
    active_slice,
    active_reconciled,
    active_grid,
    layout_req,
    parseHexColorToRgba,
    state_year_ref,
    {
      omitPickBase: !need_pick_base,
      pickBaseGen: active_slice_gen,
    }
  )
  if (need_pick_base)
    sent_pick_base_gen = active_slice_gen

  let next_labels_sig = buildLabelsSignature(out.labels, msg.projection)
  let labels_changed = Boolean(msg.forceEmit || !last_labels_sig || next_labels_sig !== last_labels_sig)
  last_labels_sig = next_labels_sig

  let response: WorkerOutMessage = {
    binaryAttributes: out.binaryAttributes,
    labels: labels_changed ? out.labels : undefined,
    labelsChanged: labels_changed,
    pickTable: out.pickTable,
    points: out.points,
    pointsChanged: true,
    projection: msg.projection,
    reconciledInWorker: Boolean(active_border_lookup && active_border_lookup.active_capitals_list.length > 0),
    reqId: msg.reqId,
    selectedCityPoint: out.selectedCityPoint,
    totalCount: out.totalCount,
    type: 'LAYOUT_RESULT',
    visibleCount: out.visibleCount,
    ...(arg1_stream_meta || {}),
  }

  ;(self as unknown as Worker).postMessage(response, out.transfers)
}


/**
 * Checks whether a cached columnar viewport entry covers the requested meta key, bbox, and budget.
 *
 * @param {string} arg0_meta_key
 * @param {[number, number, number, number] | undefined} arg1_bbox
 * @param {number} arg2_requested_max
 * @param {number} arg3_viewport_max
 *
 * @returns {WorkerViewportCacheEntry | null}
 */
function findMatchingViewportCacheEntry (
  arg0_meta_key: string,
  arg1_bbox: [number, number, number, number] | undefined,
  arg2_requested_max: number,
  arg3_viewport_max: number
): WorkerViewportCacheEntry | null {
  let req_bbox = arg1_bbox
  let req_area = req_bbox ? (req_bbox[3] - req_bbox[1])*getBBoxLonSpan(req_bbox[0], req_bbox[2]) : (360*180)
  let needed_cap = arg2_requested_max > 0 ? Math.min(arg2_requested_max, arg3_viewport_max) : arg3_viewport_max
  let best_entry: WorkerViewportCacheEntry | null = null

  for (let [, entry] of worker_viewport_cache) {
    if (entry.meta_key !== arg0_meta_key)
      continue
    if (!entry.exhausted && entry.requested_max !== 0 && entry.requested_max < needed_cap)
      continue
    if (entry.bbox && req_bbox) {
      if (!isGeoBBoxContained(req_bbox, entry.bbox))
        continue
      let area_ratio = req_area > 0 ? (entry.exact_area/req_area) : 1
      if (area_ratio > 2.25 && !entry.exhausted && entry.requested_max > 0)
        continue
    }
    best_entry = entry
  }

  return best_entry
}


/**
 * Stores a columnar viewport result into the worker LRU cache.
 *
 * @param {string} arg0_cache_key
 * @param {WorkerViewportCacheEntry} arg1_entry
 *
 * @returns {void}
 */
function saveViewportCacheEntry (arg0_cache_key: string, arg1_entry: WorkerViewportCacheEntry): void {
  if (worker_viewport_cache.has(arg0_cache_key))
    worker_viewport_cache.delete(arg0_cache_key)
  for (; worker_viewport_cache.size >= MAX_VIEWPORT_CACHE_ENTRIES;) {
    let oldest = worker_viewport_cache.keys().next().value
    if (oldest)
      worker_viewport_cache.delete(oldest)
    else
      break
  }
  worker_viewport_cache.set(arg0_cache_key, arg1_entry)
}


/**
 * Appends `chunk` onto `acc`, returning a compact buffer without O(n^2) quadratic reallocations when tail is consumed.
 */
function appendStreamBytes (arg0_acc: Uint8Array, arg1_chunk: Uint8Array): Uint8Array {
  if (arg0_acc.byteLength === 0)
    return arg1_chunk
  let combined = new Uint8Array(arg0_acc.byteLength + arg1_chunk.byteLength)
  combined.set(arg0_acc, 0)
  combined.set(arg1_chunk, arg0_acc.byteLength)
  return combined
}


self.onmessage = async (arg0_event: MessageEvent<WorkerInMessage>) => {
  let msg = arg0_event.data
  if (!msg)
    return

  if (msg.type === 'SET_BORDERS_CONTEXT') {
    if (msg.year !== undefined) {
      current_year = msg.year
      state_year_ref.current_year = msg.year
    }
    let next_sig = msg.contextSignature || ''
    if (next_sig && next_sig === last_borders_sig)
      return
    last_borders_sig = next_sig

    active_border_lookup = (msg.features && msg.features.length > 0)
      ? buildBorderLookup(msg.features)
      : null

    //Reconcile in-place and refresh capital flags WITHOUT rebuilding spatial grid or re-sorting active slice
    if (active_slice.count > 0) {
      activateColumnarSlice(active_slice, false)
      if (last_layout_msg) {
        try {
          executeAndPostLayout({ ...last_layout_msg, forceEmit: true })
        } catch (arg0_err: any) {
          console.error('[stadester.worker] Re-layout on border context failed:', arg0_err)
        }
      }
    }
    return
  }

  if (msg.type === 'SET_DATA_BIN') {
    abortActiveViewportStream()
    current_year = msg.year
    state_year_ref.current_year = msg.year
    let parsed = parseBinaryCitiesWireColumnar(msg.buffer) || createEmptyColumnarSlice()
    if (!msg.preserveBase) {
      base_slice = parsed
      if (msg.dataset !== undefined)
        active_base_dataset = msg.dataset
      if (msg.maxCities !== undefined)
        active_base_max_cities = msg.maxCities
      if (msg.minPop !== undefined)
        active_base_min_pop = msg.minPop
      active_base_year = msg.year
      activateColumnarSlice(parsed, true)
    } else {
      activateColumnarSlice(mergeColumnarActiveWithBase(parsed, base_slice, msg.maxCities || 0, false), true)
    }
    if (last_layout_msg) {
      try {
        executeAndPostLayout({ ...last_layout_msg, forceEmit: true })
      } catch (arg0_err: any) {
        console.error('[stadester.worker] Layout after SET_DATA_BIN failed:', arg0_err)
      }
    }
    return
  }

  if (msg.type === 'SET_DATA') {
    abortActiveViewportStream()
    current_year = msg.year
    state_year_ref.current_year = msg.year
    let converted = convertWorkerCitiesToColumnar(msg.cities || [])
    if (!msg.preserveBase) {
      base_slice = converted
      if (msg.dataset !== undefined)
        active_base_dataset = msg.dataset
      if (msg.maxCities !== undefined)
        active_base_max_cities = msg.maxCities
      if (msg.minPop !== undefined)
        active_base_min_pop = msg.minPop
      active_base_year = msg.year
      activateColumnarSlice(converted, true)
    } else {
      activateColumnarSlice(mergeColumnarActiveWithBase(converted, base_slice, msg.maxCities || 0, false), true)
    }
    return
  }

  if (msg.type === 'APPEND_DATA') {
    current_year = msg.year
    state_year_ref.current_year = msg.year
    let extra = convertWorkerCitiesToColumnar(msg.cities || [])
    if (extra.count > 0) {
      let merged = mergeOrderedColumnarSlices([active_slice, extra])
      activateColumnarSlice(merged, true)
      if (last_layout_msg) {
        try {
          executeAndPostLayout({ ...last_layout_msg, forceEmit: true })
        } catch (arg0_err: any) {
          console.error('[stadester.worker] Layout after APPEND_DATA failed:', arg0_err)
        }
      }
    }
    return
  }

  if (msg.type === 'CANCEL_VIEWPORT') {
    abortActiveViewportStream()
    if (msg.restoreBase && base_slice)
      activateColumnarSlice(base_slice, true)
    return
  }

  if (msg.type === 'STREAM_VIEWPORT') {
    abortActiveViewportStream()
    let stream_id = active_stream_id
    let controller = new AbortController()
    viewport_stream_controller = controller

    let coalesce_ms = Math.max(40, msg.coalesceMs || 120)
    let is_world_fetch = !msg.bbox
    let viewport_max_cities = msg.viewportMaxCities || msg.maxCities || 4000
    let requested_max = msg.maxCities
    let stream_min_thresh = msg.streamMinCitiesThreshold || 10000
    let raw_area = msg.exactBbox
      ? Math.max(1e-6, (msg.exactBbox[3] - msg.exactBbox[1])*getBBoxLonSpan(msg.exactBbox[0], msg.exactBbox[2]))
      : (msg.exactArea || (360*180))
    let meta_key = `${msg.dataset}:${msg.year}:${msg.month ?? 1}:${msg.day ?? 1}:${msg.minPop}:${msg.includeAliases ? 1 : 0}`
    let snapped_bbox = msg.bbox
      ? snapGeoBBoxToGrid(msg.bbox, getBBoxLonSpan(msg.bbox[0], msg.bbox[2]))
      : undefined
    let cache_bbox = snapped_bbox ? scaleGeoBBox(snapped_bbox, 1.0) : null
    let exact_cache_key = `${meta_key}:${cache_bbox ? cache_bbox.join(',') : 'world'}:${requested_max}`

    let cached_hit = findMatchingViewportCacheEntry(
      meta_key,
      msg.exactBbox || msg.bbox,
      requested_max,
      viewport_max_cities
    )

    if (cached_hit) {
      let matches_active_base = Boolean(
        base_slice &&
        active_base_dataset === msg.dataset &&
        active_base_year === msg.year &&
        Math.abs(active_base_min_pop - msg.minPop) < 1e-6
      )
      let merged_cached = mergeColumnarActiveWithBase(
        cached_hit.slice,
        matches_active_base ? base_slice : null,
        viewport_max_cities,
        is_world_fetch
      )
      current_year = msg.year
      state_year_ref.current_year = msg.year
      activateColumnarSlice(merged_cached, true)
      if (last_layout_msg) {
        executeAndPostLayout(
          { ...last_layout_msg, forceEmit: true, maxCities: viewport_max_cities },
          {
            isFromStream: true,
            streamComplete: true,
            streamId: msg.streamId,
            streamRequestedMax: requested_max,
            streamResultCount: cached_hit.slice.count,
          }
        )
      }
      return
    }

    let url_params = new URLSearchParams({
      dataset: msg.dataset,
      format: 'bin',
      maxCities: String(requested_max),
      minPop: String(msg.minPop),
      year: String(msg.year),
    })
    if (msg.month !== undefined)
      url_params.set('month', String(msg.month))
    if (msg.day !== undefined)
      url_params.set('day', String(msg.day))
    if (msg.includeAliases)
      url_params.set('includeAliases', '1')
    if (snapped_bbox)
      url_params.set('bbox', snapped_bbox.join(','))
    if (requested_max === 0 || requested_max >= stream_min_thresh)
      url_params.set('stream', '1')

    let fetched_chunks: StadesterColumnarSlice[] = []
    let pending_chunks: StadesterColumnarSlice[] = []
    let last_flush_ms = performance.now()
    let has_emitted_first = false

    let flushChunks = function (arg0_is_complete: boolean): void {
      if (stream_id !== active_stream_id || controller.signal.aborted)
        return
      if (pending_chunks.length === 0 && !arg0_is_complete)
        return
      pending_chunks = []

      let combined_viewport = mergeOrderedColumnarSlices(fetched_chunks)
      let matches_base = Boolean(
        base_slice &&
        active_base_dataset === msg.dataset &&
        active_base_year === msg.year &&
        Math.abs(active_base_min_pop - msg.minPop) < 1e-6
      )
      let merged_active = mergeColumnarActiveWithBase(
        combined_viewport,
        matches_base ? base_slice : null,
        viewport_max_cities,
        is_world_fetch
      )
      current_year = msg.year
      state_year_ref.current_year = msg.year
      activateColumnarSlice(merged_active, true)

      if (arg0_is_complete) {
        let is_exhausted = requested_max === 0 || (combined_viewport.count > 0 && combined_viewport.count < requested_max)
        saveViewportCacheEntry(exact_cache_key, {
          bbox: cache_bbox,
          dataset: msg.dataset,
          exact_area: raw_area,
          exhausted: is_exhausted,
          meta_key,
          min_pop: msg.minPop,
          requested_max,
          slice: combined_viewport,
          viewport_max_cities,
          year: msg.year,
        })
      }

      if (last_layout_msg) {
        executeAndPostLayout(
          { ...last_layout_msg, forceEmit: true, maxCities: viewport_max_cities },
          {
            isFromStream: true,
            streamComplete: arg0_is_complete,
            streamId: msg.streamId,
            streamRequestedMax: requested_max,
            streamResultCount: combined_viewport.count,
          }
        )
      }
      has_emitted_first = true
      last_flush_ms = performance.now()
    }

    try {
      let res = await fetch(`/api/stadester/cities?${url_params.toString()}`, { signal: controller.signal })
      if (!res.ok || stream_id !== active_stream_id || controller.signal.aborted)
        return

      let is_stream_resp = res.headers.get('X-Stadwire-Stream') === '1'
      if (!is_stream_resp || !res.body) {
        let ab = await res.arrayBuffer()
        if (stream_id !== active_stream_id || controller.signal.aborted)
          return
        let parsed_single = parseBinaryCitiesWireColumnar(ab)
        if (parsed_single) {
          fetched_chunks.push(parsed_single)
          pending_chunks.push(parsed_single)
        }
        flushChunks(true)
        return
      }

      let reader = res.body.getReader()
      let acc: Uint8Array = new Uint8Array(0)

      for (;;) {
        let read_res = await reader.read()
        if (stream_id !== active_stream_id || controller.signal.aborted) {
          reader.cancel().catch(() => {})
          return
        }
        if (read_res.value && read_res.value.byteLength > 0) {
          acc = appendStreamBytes(acc, read_res.value)
          let cursor = 0
          for (; cursor + 4 <= acc.byteLength;) {
            let dv = new DataView(acc.buffer, acc.byteOffset + cursor, 4)
            let frame_len = dv.getUint32(0, true)
            if (cursor + 4 + frame_len > acc.byteLength)
              break
            let frame_ab = acc.slice(cursor + 4, cursor + 4 + frame_len).buffer
            let frame_slice = parseBinaryCitiesWireColumnar(frame_ab)
            if (frame_slice) {
              fetched_chunks.push(frame_slice)
              pending_chunks.push(frame_slice)
            }
            cursor += 4 + frame_len
          }
          if (cursor > 0)
            acc = cursor < acc.byteLength ? acc.slice(cursor) : new Uint8Array(0)

          let now_ms = performance.now()
          if (pending_chunks.length > 0 && (!has_emitted_first || (now_ms - last_flush_ms) >= coalesce_ms))
            flushChunks(Boolean(read_res.done))
        }
        if (read_res.done) {
          flushChunks(true)
          break
        }
      }
    } catch (arg0_err: any) {
      if (arg0_err?.name === 'AbortError')
        return
      console.error('[stadester.worker] Viewport stream error:', arg0_err)
    } finally {
      if (viewport_stream_controller === controller)
        viewport_stream_controller = null
    }
    return
  }

  if (msg.type === 'LAYOUT_VIEWPORT') {
    last_layout_msg = msg
    try {
      executeAndPostLayout(msg)
    } catch (arg0_err: any) {
      let err_msg: WorkerOutMessage = {
        error: arg0_err?.message || 'Worker layout failed',
        reqId: msg.reqId,
        type: 'LAYOUT_ERROR',
      }
      ;(self as unknown as Worker).postMessage(err_msg)
    }
  }
}
