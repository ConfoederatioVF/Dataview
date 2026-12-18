import type { StadesterDisplayOptions } from '../geopng/types.ts'
import { SmoothGlobeViewport } from './SmoothGlobeViewport.ts'
import {
  reconcileColumnarCapitals,
  type ColumnarCapitalReconciliationResult,
} from './stadester_columnar_reconcile.ts'
import { computeViewportBoundingBox } from './stadester_heuristics.ts'
import {
  getRegisteredSliceSpatialGrid,
  getSliceRenderCache,
  prewarmSliceRenderCache,
} from './stadester_layout_accel.ts'
import { ensureSliceMacroGrid } from './stadester_macro_grid.ts'
import { isZoomedViewportBBox } from './stadester_screenspace_cull.ts'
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
  appendStreamBytes,
  findMatchingViewportCacheEntry,
  parseHexColorToRgba,
  resolveViewportMaxCities,
  saveViewportCacheEntry,
  type WorkerViewportCacheEntry,
} from './stadester_worker_cache.ts'
import {
  buildColumnarSpatialGrid,
  computeFullLabelsSignature,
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
  buildTransferablePickBase,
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
      type: 'CLEAR_CACHE'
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
      dateKey?: string
      expectViewportStream?: boolean
      maxCities?: number
      minPop?: number
      preserveBase?: boolean
      type: 'SET_DATA'
      year: number
    }
  | {
      buffer: ArrayBuffer
      dataset?: string
      dateKey?: string
      expectViewportStream?: boolean
      maxCities?: number
      minPop?: number
      preserveBase?: boolean
      type: 'SET_DATA_BIN'
      year: number
    }
  | {
      dataset: string
      day?: number
      includeAliases?: boolean
      minPop: number
      month?: number
      type: 'PREWARM_YEAR'
      year: number
    }
  | {
      bbox?: [number, number, number, number]
      dataset: string
      day?: number
      exactArea?: number
      exactBbox?: [number, number, number, number]
      includeAliases?: boolean
      maxCities: number
      minPop: number
      month?: number
      type: 'PREFETCH_VIEWPORT'
      viewportMaxCities?: number
      year: number
    }
  | {
      dataset: string
      day?: number
      includeAliases?: boolean
      minPop: number
      month?: number
      type: 'PREWARM_YEAR'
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
      isPlaying?: boolean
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
      dataset?: string
      dateKey?: string
      displayOptions?: StadesterDisplayOptions
      expectViewportStream?: boolean
      expectWorldStream?: boolean
      forceEmit?: boolean
      growthPalette: string
      heuristicCulling?: boolean
      includePointsArray?: boolean
      isHalo: boolean
      isMobile?: boolean
      isPlaying?: boolean
      knownPickBaseGen?: number
      labelCollision: boolean
      largeCityContrast?: number
      maxCities?: number
      minPop?: number
      opacity?: number
      populationPalette?: string
      projection: string
      regionPalette?: string
      reqId: number
      selectedCityKey?: string | null
      showCapitals?: boolean
      showLabels: boolean
      targetYear?: number
      type: 'LAYOUT_VIEWPORT'
      viewState: any
      windowH: number
      windowW: number
    }

export type WorkerOutMessage =
  | {
      binaryAttributes?: WorkerBinaryAttributes
      completedStreamId?: number
      dataGen: number
      isFromStream?: boolean
      labels?: WorkerPlacedLabel[]
      labelsChanged: boolean
      pickTable?: WorkerPickTable
      points?: WorkerProcessedPoint[]
      pointsChanged: boolean
      projection?: string
      reconciledInWorker: boolean
      renderedDateKey?: string
      renderedMaxCities: number
      renderedYear: number
      reqId: number
      selectedCityPoint?: WorkerProcessedPoint | null
      streamComplete?: boolean
      streamId?: number
      streamRequestedMax?: number
      streamResultCount?: number
      streamWorldExhausted?: boolean
      totalCount: number
      type: 'LAYOUT_RESULT'
      visibleCount: number
      workerDebug?: string
      workerMs?: number
    }
  | {
      pickBase?: WorkerPickBase
      pickBaseGen?: number
      prewarmKey: string
      type: 'PREWARM_READY'
    }
  | {
      error: string
      reqId: number
      type: 'LAYOUT_ERROR'
    }
  | {
      streamId: number
      type: 'STREAM_ERROR'
    }

let EMPTY_RECONCILED: ColumnarCapitalReconciliationResult = {
  cap_color_by_idx: new Map(),
  cap_name_by_idx: new Map(),
  cap_state_id_by_idx: new Map(),
  is_capital: new Uint8Array(0),
}
let EMPTY_GRID: ColumnarSpatialGrid = {
  cap_indices: new Uint32Array(0),
  fine_has_cap: new Uint8Array(16200),
  fine_lens: new Uint32Array(16200),
  fine_max_lat: new Float32Array(16200),
  fine_max_lon: new Float32Array(16200),
  fine_max_pop: new Float64Array(16200),
  fine_min_lat: new Float32Array(16200),
  fine_min_len: new Uint8Array(16200),
  fine_min_lon: new Float32Array(16200),
  fine_offs: new Uint32Array(16200),
  grid_coords: new Float32Array(0),
  grid_indices: new Uint32Array(0),
  grid_pops: new Float32Array(0),
  is_non_cap_desc: true,
  macro_counts: new Uint32Array(648),
  macro_has_cap: new Uint8Array(648),
  macro_max_pop: new Float64Array(648),
}
let active_base_dataset = ''
let active_base_max_cities = 4000
let active_base_min_pop = 0.01
let active_base_year = 1950
let active_border_lookup: BorderLookup | null = null
let active_border_year: number | null = null
let active_data_gen = 0
let active_date_key = '1950'
let active_grid: ColumnarSpatialGrid = EMPTY_GRID
let active_reconciled: ColumnarCapitalReconciliationResult = EMPTY_RECONCILED
let active_slice: StadesterColumnarSlice = createEmptyColumnarSlice()
let active_slice_gen = 0
let active_stream_id = 0
let active_stream_is_world = false
let active_stream_meta_key = ''
let active_stream_year: number | null = null
let active_viewport_meta: {
  dataset: string
  date_key: string
  exhausted: boolean
  is_complete: boolean
  is_world: boolean
  max_cities: number
  min_pop: number
  requested_max: number
  year: number
} | null = null
let active_viewport_slice: StadesterColumnarSlice | null = null
let base_slice: StadesterColumnarSlice | null = null
let current_year = 1950
interface LastGpuPointsState {
  all_slice_packed: boolean
  bleed_bbox: [number, number, number, number]
  is_world_unfiltered: boolean
  max_cities: number
  packed_exhaustive: boolean
  style_sig: string
  total_count: number
  visible_count: number
}

let last_borders_sig = ''
let last_completed_stream_id = 0
let last_emitted_data_gen = -1
let last_gpu_points_state: LastGpuPointsState | null = null
let last_labels_sig = ''
let last_layout_msg: Extract<WorkerInMessage, { type: 'LAYOUT_VIEWPORT' }> | null = null
let prewarm_controller: AbortController | null = null
let prewarm_in_flight_key = ''
let reconciled_by_slice = new WeakMap<StadesterColumnarSlice, { borders_sig: string; result: ColumnarCapitalReconciliationResult; year: number }>()
let sent_pick_base_gen = -1
let state_year_ref = { current_year: 1950 }
let viewport_prefetch_in_flight = new Set<string>()
let viewport_stream_controller: AbortController | null = null
let worker_viewport_cache = new Map<string, WorkerViewportCacheEntry>()


/**
 * Cancels any in-flight background full-year spatial prewarm.
 *
 * @returns {void}
 */
function abortActivePrewarm (): void {
  prewarm_in_flight_key = ''
  if (prewarm_controller) {
    prewarm_controller.abort()
    prewarm_controller = null
  }
}


/**
 * Cancels any active viewport stream in the worker.
 *
 * @returns {void}
 */
function abortActiveViewportStream (): void {
  active_stream_id++
  active_stream_meta_key = ''
  active_stream_year = null
  if (viewport_stream_controller) {
    viewport_stream_controller.abort()
    viewport_stream_controller = null
  }
}


/**
 * Reconciles capitals for `arg0_slice` with WeakMap memoisation keyed by `(last_borders_sig, arg1_year)`.
 *
 * @returns {ColumnarCapitalReconciliationResult}
 */
function getOrReconcileSliceCapitals (
  arg0_slice: StadesterColumnarSlice,
  arg1_year: number
): ColumnarCapitalReconciliationResult {
  let border_matches_year = Boolean(
    active_border_lookup &&
    (active_border_year === null || active_border_year === arg1_year)
  )
  if (!border_matches_year) {
    return {
      cap_color_by_idx: arg0_slice.cap_color_by_idx,
      cap_name_by_idx: arg0_slice.cap_name_by_idx,
      cap_state_id_by_idx: new Map(),
      is_capital: arg0_slice.capitals,
    }
  }
  let cached = reconciled_by_slice.get(arg0_slice)
  if (cached && cached.borders_sig === last_borders_sig && cached.year === arg1_year)
    return cached.result
  let result = reconcileColumnarCapitals(arg0_slice, active_border_lookup!, arg1_year)
  reconciled_by_slice.set(arg0_slice, { borders_sig: last_borders_sig, result, year: arg1_year })
  return result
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
  active_data_gen++
  active_slice = arg0_slice
  last_gpu_points_state = null
  last_labels_sig = ''
  if (active_slice.count === 0) {
    active_reconciled = EMPTY_RECONCILED
    active_grid = EMPTY_GRID
    return
  }

  active_reconciled = getOrReconcileSliceCapitals(active_slice, current_year)

  let cached_grid = getRegisteredSliceSpatialGrid(active_slice, active_reconciled.is_capital)
  if (cached_grid) {
    active_grid = cached_grid
  } else if (arg1_rebuild_grid || active_grid.grid_indices.length !== active_slice.count) {
    active_grid = buildColumnarSpatialGrid(active_slice, active_reconciled.is_capital)
  } else {
    refreshColumnarGridCapitalFlags(active_slice, active_reconciled.is_capital, active_grid)
  }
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
  let t_exec0 = performance.now()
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

  let max_cities_val = msg.maxCities !== undefined ? msg.maxCities : 4000
  let bleed_scale = max_cities_val <= 0 ? 1.50 : 1.08
  let layout_req: ColumnarLayoutRequest = {
    bleedScale: bleed_scale,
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
    maxCities: max_cities_val,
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
  let is_cartesian = msg.projection === 'EqualEarth' || msg.projection === 'Equirectangular'
  let is_globe = msg.projection === 'Globe'
  let zoom = view_state?.zoom ?? (is_globe ? 3 : 1.2)
  let zoom_factor = Math.max(1.0, Math.min(1.8, 1.0 + (is_cartesian ? (zoom - 2.8)*0.12 : (is_globe ? (zoom - 3.0)*0.08 : (zoom - 1.2)*0.08))))
  let cur_style_sig = `${active_slice_gen}:${active_data_gen}:${current_year}:${msg.projection}:${layout_req.bubbleSize}:${layout_req.colorMode}:${layout_req.growthPalette}:${layout_req.populationPalette}:${layout_req.regionPalette}:${layout_req.largeCityContrast}:${layout_req.opacity}:${layout_req.isMobile ? 1 : 0}:${layout_req.showCapitals ? 1 : 0}:${layout_req.maxCities}:${Math.round(zoom_factor*10000)}`
  let cur_exact_bbox = computeViewportBoundingBox(view_state, msg.projection, window_w, window_h, 1.0)
  let cur_is_zoomed = Boolean(view_state && isZoomedViewportBBox(cur_exact_bbox))
  let is_flat_2d = Boolean(!is_globe && (view_state?.pitch ?? 0) <= 0.5 && Math.abs(view_state?.bearing ?? 0) <= 0.5)

  let can_skip_points = Boolean(
    !msg.forceEmit &&
    !arg1_stream_meta &&
    !layout_req.includePointsArray &&
    active_slice.count > 0 &&
    last_gpu_points_state !== null &&
    last_gpu_points_state.style_sig === cur_style_sig &&
    (
      (!cur_is_zoomed && !is_globe && last_gpu_points_state.is_world_unfiltered && last_gpu_points_state.all_slice_packed) ||
      (is_flat_2d && (layout_req.maxCities <= 0 || last_gpu_points_state.packed_exhaustive) && isGeoBBoxContained(cur_exact_bbox, last_gpu_points_state.bleed_bbox))
    )
  )

  let need_pick_base = !can_skip_points && !layout_req.includePointsArray && (
    active_slice_gen !== sent_pick_base_gen ||
    (msg.knownPickBaseGen !== undefined && msg.knownPickBaseGen !== active_slice_gen)
  )
  let out = runColumnarViewportLayout(
    active_slice,
    active_reconciled,
    active_grid,
    layout_req,
    parseHexColorToRgba,
    state_year_ref,
    can_skip_points && last_gpu_points_state
      ? {
          allVisibleSelected: true,
          cachedTotalCount: last_gpu_points_state.total_count,
          cachedVisibleCount: last_gpu_points_state.visible_count,
          skipPointsPack: true,
        }
      : {
          omitPickBase: !need_pick_base,
          pickBaseGen: active_slice_gen,
        }
  )
  if (!can_skip_points) {
    if (need_pick_base)
      sent_pick_base_gen = active_slice_gen
    let packed_bleed_bbox = computeViewportBoundingBox(view_state, msg.projection, window_w, window_h, bleed_scale)
    let packed_exhaustive = Boolean(
      layout_req.maxCities <= 0 ||
      active_slice.count <= layout_req.maxCities ||
      out.visibleCount < layout_req.maxCities
    )
    last_gpu_points_state = {
      all_slice_packed: out.totalCount === active_slice.count,
      bleed_bbox: packed_bleed_bbox,
      is_world_unfiltered: !cur_is_zoomed && !is_globe,
      max_cities: layout_req.maxCities,
      packed_exhaustive,
      style_sig: cur_style_sig,
      total_count: out.totalCount,
      visible_count: out.visibleCount,
    }
  }

  let next_labels_sig = computeFullLabelsSignature(out.labels, msg.projection, current_year, active_data_gen)
  let labels_changed = Boolean(
    msg.forceEmit ||
    active_data_gen !== last_emitted_data_gen ||
    !last_labels_sig ||
    next_labels_sig !== last_labels_sig
  )
  last_labels_sig = next_labels_sig
  last_emitted_data_gen = active_data_gen

  let border_matches_year = Boolean(
    active_border_lookup &&
    active_border_lookup.active_capitals_list.length > 0 &&
    (active_border_year === null || active_border_year === current_year)
  )
  let response: WorkerOutMessage = {
    binaryAttributes: out.pointsChanged ? out.binaryAttributes : undefined,
    completedStreamId: last_completed_stream_id,
    dataGen: active_data_gen,
    labels: labels_changed ? out.labels : undefined,
    labelsChanged: labels_changed,
    pickTable: out.pointsChanged ? out.pickTable : undefined,
    points: out.pointsChanged ? out.points : undefined,
    pointsChanged: out.pointsChanged,
    projection: msg.projection,
    reconciledInWorker: border_matches_year,
    renderedDateKey: active_date_key,
    renderedMaxCities: layout_req.maxCities,
    renderedYear: current_year,
    reqId: msg.reqId,
    selectedCityPoint: out.selectedCityPoint,
    totalCount: out.totalCount,
    type: 'LAYOUT_RESULT',
    visibleCount: out.visibleCount,
    workerDebug: `${out.debugBreakdown || `skipPack=1 n=${active_slice.count}`} tw0=${(performance.timeOrigin + t_exec0).toFixed(2)} tw1=${(performance.timeOrigin + performance.now()).toFixed(2)}`,
    workerMs: +(performance.now() - t_exec0).toFixed(3),
    ...(arg1_stream_meta || {}),
  }

  ;(self as unknown as Worker).postMessage(response, out.transfers)
}


self.onmessage = async (arg0_event: MessageEvent<WorkerInMessage>) => {
  let msg = arg0_event.data
  if (!msg)
    return

  if (msg.type === 'SET_BORDERS_CONTEXT') {
    let prev_border_year = active_border_year
    let next_border_year = (msg.features && msg.features.length > 0 && msg.year !== undefined)
      ? msg.year
      : null
    let next_sig = msg.contextSignature || ''
    active_border_year = next_border_year

    if (next_sig && next_sig === last_borders_sig) {
      if (active_slice.count > 0 && prev_border_year !== current_year && next_border_year === current_year)
        activateColumnarSlice(active_slice, false)
      return
    }
    last_borders_sig = next_sig

    active_border_lookup = (msg.features && msg.features.length > 0)
      ? buildBorderLookup(msg.features)
      : null

    //Reconcile in-place and refresh capital flags WITHOUT rebuilding spatial grid or re-sorting active slice
    if (active_slice.count > 0)
      activateColumnarSlice(active_slice, false)
    return
  }

  if (msg.type === 'SET_DATA_BIN') {
    let next_date_key = msg.dateKey || String(msg.year)
    let next_dataset = msg.dataset !== undefined ? msg.dataset : active_base_dataset
    let next_min_pop = msg.minPop !== undefined ? msg.minPop : active_base_min_pop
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

      let same_year_vp_ready = Boolean(
        active_viewport_slice &&
        active_viewport_meta &&
        active_viewport_meta.dataset === next_dataset &&
        active_viewport_meta.year === msg.year &&
        active_viewport_meta.date_key === next_date_key &&
        Math.abs(active_viewport_meta.min_pop - next_min_pop) < 1e-6
      )
      let same_year_stream_running = Boolean(
        viewport_stream_controller &&
        active_stream_year === msg.year &&
        active_stream_meta_key.startsWith(`${next_dataset}:${msg.year}:`)
      )

      let prewarm_matches_bin = Boolean(
        prewarm_in_flight_key &&
        prewarm_in_flight_key.startsWith(`${next_dataset}:${msg.year}:`)
      )
      if (same_year_vp_ready && active_viewport_slice && active_viewport_meta) {
        active_date_key = next_date_key
        current_year = msg.year
        state_year_ref.current_year = msg.year
        if (active_viewport_meta.is_world && active_viewport_meta.requested_max === 0 && active_viewport_meta.is_complete)
          return
        let merged_vp = mergeColumnarActiveWithBase(
          active_viewport_slice,
          base_slice,
          active_viewport_meta.max_cities,
          active_viewport_meta.is_world,
          active_viewport_meta.is_complete
        )
        activateColumnarSlice(merged_vp, true)
      } else if (msg.expectViewportStream || same_year_stream_running) {
        return
      } else {
        active_date_key = next_date_key
        current_year = msg.year
        state_year_ref.current_year = msg.year
        active_viewport_slice = null
        active_viewport_meta = null
        last_completed_stream_id = 0
        if (!prewarm_matches_bin)
          abortActivePrewarm()
        abortActiveViewportStream()
        activateColumnarSlice(parsed, true)
      }
    } else {
      active_date_key = next_date_key
      current_year = msg.year
      state_year_ref.current_year = msg.year
      active_viewport_slice = null
      active_viewport_meta = null
      last_completed_stream_id = 0
      abortActiveViewportStream()
      activateColumnarSlice(mergeColumnarActiveWithBase(parsed, base_slice, msg.maxCities || 0, false), true)
    }
    return
  }

  if (msg.type === 'SET_DATA') {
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
      if (msg.expectViewportStream && converted.count > 0)
        return
      active_date_key = msg.dateKey || String(msg.year)
      current_year = msg.year
      state_year_ref.current_year = msg.year
      active_viewport_slice = null
      active_viewport_meta = null
      last_completed_stream_id = 0
      abortActiveViewportStream()
      activateColumnarSlice(converted, true)
    } else {
      active_date_key = msg.dateKey || String(msg.year)
      current_year = msg.year
      state_year_ref.current_year = msg.year
      active_viewport_slice = null
      active_viewport_meta = null
      last_completed_stream_id = 0
      abortActiveViewportStream()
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
    }
    return
  }

  if (msg.type === 'CANCEL_VIEWPORT') {
    let keep_prewarmed_world = Boolean(
      msg.restoreBase &&
      active_viewport_slice &&
      active_viewport_meta &&
      active_viewport_meta.is_world &&
      active_viewport_meta.exhausted &&
      active_viewport_meta.requested_max === 0 &&
      active_viewport_meta.year === current_year
    )
    if (keep_prewarmed_world) {
      abortActiveViewportStream()
      return
    }
    active_viewport_slice = null
    active_viewport_meta = null
    last_completed_stream_id = 0
    abortActiveViewportStream()
    if (msg.restoreBase && base_slice)
      activateColumnarSlice(base_slice, true)
    return
  }

  if (msg.type === 'CLEAR_CACHE') {
    active_viewport_slice = null
    active_viewport_meta = null
    last_completed_stream_id = 0
    abortActivePrewarm()
    abortActiveViewportStream()
    worker_viewport_cache.clear()
    viewport_prefetch_in_flight.clear()
    return
  }

  if (msg.type === 'PREWARM_YEAR') {
    let date_key = (msg.month !== undefined || msg.day !== undefined)
      ? `${msg.year}-${msg.month ?? 1}-${msg.day ?? 1}`
      : String(msg.year)
    let meta_key = `${msg.dataset}:${msg.year}:${msg.month ?? 1}:${msg.day ?? 1}:${msg.minPop}:${msg.includeAliases ? 1 : 0}`
    let prewarm_key = `${msg.dataset}:${date_key}:${msg.minPop}:${msg.includeAliases ? 1 : 0}`
    let cache_key = `${meta_key}:world:0`

    let promotePrewarmedSlice = function (arg0_slice: StadesterColumnarSlice): void {
      let rec = getOrReconcileSliceCapitals(arg0_slice, msg.year)
      let grid = getRegisteredSliceSpatialGrid(arg0_slice, rec.is_capital)
      if (!grid)
        grid = buildColumnarSpatialGrid(arg0_slice, rec.is_capital)
      prewarmSliceRenderCache(arg0_slice, last_layout_msg?.displayOptions, rec.is_capital)
      if (arg0_slice.count >= 20000)
        ensureSliceMacroGrid(arg0_slice, getSliceRenderCache(arg0_slice, last_layout_msg?.displayOptions), grid, rec.is_capital)

      //Silent TurboFan JIT warmup for macro + fine viewport hot paths while worker is idle
      if (last_layout_msg && arg0_slice.count >= 20000) {
        let warm_req: ColumnarLayoutRequest = {
          bubbleSize: last_layout_msg.bubbleSize ?? 0.4,
          colorMode: last_layout_msg.colorMode ?? 'growth',
          displayOptions: last_layout_msg.displayOptions,
          forceEmit: false,
          globeViewport: null,
          growthPalette: last_layout_msg.growthPalette ?? 'Rainbow',
          heuristicCulling: last_layout_msg.heuristicCulling !== false,
          includePointsArray: false,
          isMobile: Boolean(last_layout_msg.isMobile),
          labelCollision: last_layout_msg.labelCollision !== false,
          largeCityContrast: last_layout_msg.largeCityContrast ?? 1.0,
          maxCities: (last_layout_msg.maxCities && last_layout_msg.maxCities > 0) ? last_layout_msg.maxCities : 4000,
          opacity: last_layout_msg.opacity ?? 0.7,
          populationPalette: last_layout_msg.populationPalette ?? 'Plasma',
          projection: 'Mercator',
          regionPalette: last_layout_msg.regionPalette ?? 'Default',
          selectedCityKey: null,
          showCapitals: last_layout_msg.showCapitals !== false,
          showLabels: last_layout_msg.showLabels !== false,
          viewState: { bearing: 0, latitude: 48.5, longitude: 10, pitch: 0, zoom: 4.5 },
          windowH: last_layout_msg.windowH || 900,
          windowW: last_layout_msg.windowW || 1440,
        }
        for (let w = 0; w < 8; w++) {
          warm_req.viewState = { bearing: 0, latitude: 48.5, longitude: 10, pitch: 0, zoom: 4.5 }
          runColumnarViewportLayout(arg0_slice, rec, grid, warm_req, parseHexColorToRgba, { current_year: msg.year }, { omitPickBase: true, pickBaseGen: 0 })
          warm_req.viewState = { bearing: 0, latitude: 50.5, longitude: 9.5, pitch: 0, zoom: 6.2 }
          runColumnarViewportLayout(arg0_slice, rec, grid, warm_req, parseHexColorToRgba, { current_year: msg.year }, { omitPickBase: true, pickBaseGen: 0 })
        }
      }

      let matches_active = Boolean(
        !viewport_stream_controller &&
        (current_year === msg.year || active_slice.count === 0) &&
        (active_date_key === date_key || active_slice.count === 0) &&
        (active_base_dataset === '' || active_base_dataset === msg.dataset) &&
        (active_slice.count === 0 || Math.abs(active_base_min_pop - msg.minPop) < 1e-6)
      )
      let ready_msg: WorkerOutMessage = { prewarmKey: prewarm_key, type: 'PREWARM_READY' }
      let ready_transfers: Transferable[] = []
      if (matches_active) {
        if (active_slice !== arg0_slice) {
          current_year = msg.year
          state_year_ref.current_year = msg.year
          active_date_key = date_key
          active_viewport_slice = arg0_slice
          active_viewport_meta = {
            dataset: msg.dataset,
            date_key,
            exhausted: true,
            is_complete: true,
            is_world: true,
            max_cities: 0,
            min_pop: msg.minPop,
            requested_max: 0,
            year: msg.year,
          }
          activateColumnarSlice(arg0_slice, true)
        }
        if (active_slice_gen !== sent_pick_base_gen) {
          let pb = buildTransferablePickBase(arg0_slice)
          ready_msg.pickBase = pb.pickBase
          ready_msg.pickBaseGen = active_slice_gen
          ready_transfers = pb.transfers
          sent_pick_base_gen = active_slice_gen
        }
      }
      ;(self as unknown as Worker).postMessage(ready_msg, ready_transfers)
    }

    let existing_world = worker_viewport_cache.get(cache_key)
    if (existing_world && existing_world.slice.count > 0) {
      promotePrewarmedSlice(existing_world.slice)
      return
    }
    if (prewarm_in_flight_key === meta_key || (viewport_stream_controller && active_stream_is_world && active_stream_meta_key === meta_key))
      return

    abortActivePrewarm()
    let controller = new AbortController()
    prewarm_controller = controller
    prewarm_in_flight_key = meta_key

    let url_params = new URLSearchParams({
      dataset: msg.dataset,
      format: 'bin',
      maxCities: '0',
      minPop: String(msg.minPop),
      year: String(msg.year),
    })
    if (msg.month !== undefined)
      url_params.set('month', String(msg.month))
    if (msg.day !== undefined)
      url_params.set('day', String(msg.day))
    if (msg.includeAliases)
      url_params.set('includeAliases', '1')

    fetch(`/api/stadester/cities?${url_params.toString()}`, { signal: controller.signal })
      .then((arg0_res) => (arg0_res.ok ? arg0_res.arrayBuffer() : null))
      .then((arg0_ab) => {
        if (!arg0_ab || controller.signal.aborted || prewarm_controller !== controller)
          return
        let parsed = parseBinaryCitiesWireColumnar(arg0_ab)
        if (!parsed || parsed.count === 0)
          return
        saveViewportCacheEntry(worker_viewport_cache, cache_key, {
          bbox: null,
          dataset: msg.dataset,
          exact_area: 360*180,
          exhausted: true,
          meta_key,
          min_pop: msg.minPop,
          requested_max: 0,
          slice: parsed,
          viewport_max_cities: 0,
          year: msg.year,
        })
        promotePrewarmedSlice(parsed)
      })
      .catch(() => {})
      .finally(() => {
        if (prewarm_controller === controller) {
          prewarm_controller = null
          prewarm_in_flight_key = ''
        }
      })
    return
  }

  if (msg.type === 'PREFETCH_VIEWPORT') {
    if (msg.maxCities === 0 || msg.maxCities > 20000 || viewport_prefetch_in_flight.size >= 2)
      return

    let viewport_max_cities = resolveViewportMaxCities(msg.viewportMaxCities, msg.maxCities)
    let meta_key = `${msg.dataset}:${msg.year}:${msg.month ?? 1}:${msg.day ?? 1}:${msg.minPop}:${msg.includeAliases ? 1 : 0}`
    let snapped_bbox = msg.bbox
      ? snapGeoBBoxToGrid(msg.bbox, getBBoxLonSpan(msg.bbox[0], msg.bbox[2]))
      : undefined
    let cache_bbox = snapped_bbox ? scaleGeoBBox(snapped_bbox, 1.0) : null
    let exact_cache_key = `${meta_key}:${cache_bbox ? cache_bbox.join(',') : 'world'}:${msg.maxCities}`
    if (
      viewport_prefetch_in_flight.has(exact_cache_key) ||
      findMatchingViewportCacheEntry(worker_viewport_cache, meta_key, msg.exactBbox || msg.bbox, msg.maxCities, viewport_max_cities)
    ) {
      return
    }

    let raw_area = msg.exactBbox
      ? Math.max(1e-6, (msg.exactBbox[3] - msg.exactBbox[1])*getBBoxLonSpan(msg.exactBbox[0], msg.exactBbox[2]))
      : (msg.exactArea || (360*180))
    let url_params = new URLSearchParams({
      dataset: msg.dataset,
      format: 'bin',
      maxCities: String(msg.maxCities),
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

    viewport_prefetch_in_flight.add(exact_cache_key)
    fetch(`/api/stadester/cities?${url_params.toString()}`)
      .then((arg0_res) => (arg0_res.ok ? arg0_res.arrayBuffer() : null))
      .then((arg0_ab) => {
        if (!arg0_ab)
          return
        let parsed = parseBinaryCitiesWireColumnar(arg0_ab)
        if (!parsed)
          return
        let is_exhausted = parsed.count > 0 && parsed.count < msg.maxCities
        saveViewportCacheEntry(worker_viewport_cache, exact_cache_key, {
          bbox: cache_bbox,
          dataset: msg.dataset,
          exact_area: raw_area,
          exhausted: is_exhausted,
          meta_key,
          min_pop: msg.minPop,
          requested_max: msg.maxCities,
          slice: parsed,
          viewport_max_cities,
          year: msg.year,
        })
      })
      .catch(() => {})
      .finally(() => {
        viewport_prefetch_in_flight.delete(exact_cache_key)
      })
    return
  }

  if (msg.type === 'STREAM_VIEWPORT') {
    if (msg.isPlaying)
      abortActivePrewarm()
    abortActiveViewportStream()
    let stream_id = active_stream_id
    let controller = new AbortController()
    let meta_key = `${msg.dataset}:${msg.year}:${msg.month ?? 1}:${msg.day ?? 1}:${msg.minPop}:${msg.includeAliases ? 1 : 0}`
    let stream_date_key = (msg.month !== undefined || msg.day !== undefined)
      ? `${msg.year}-${msg.month ?? 1}-${msg.day ?? 1}`
      : String(msg.year)
    viewport_stream_controller = controller
    active_stream_is_world = !msg.bbox
    active_stream_meta_key = meta_key
    active_stream_year = msg.year

    let coalesce_ms = Math.max(40, msg.coalesceMs || 120)
    let is_world_fetch = !msg.bbox
    let viewport_max_cities = resolveViewportMaxCities(msg.viewportMaxCities, msg.maxCities)
    let requested_max = msg.maxCities
    let stream_min_thresh = msg.streamMinCitiesThreshold || 10000
    let raw_area = msg.exactBbox
      ? Math.max(1e-6, (msg.exactBbox[3] - msg.exactBbox[1])*getBBoxLonSpan(msg.exactBbox[0], msg.exactBbox[2]))
      : (msg.exactArea || (360*180))
    let snapped_bbox = msg.bbox
      ? snapGeoBBoxToGrid(msg.bbox, getBBoxLonSpan(msg.bbox[0], msg.bbox[2]))
      : undefined
    let cache_bbox = snapped_bbox ? scaleGeoBBox(snapped_bbox, 1.0) : null
    let exact_cache_key = `${meta_key}:${cache_bbox ? cache_bbox.join(',') : 'world'}:${requested_max}`

    let commitViewportSlice = function (
      arg0_vp_slice: StadesterColumnarSlice,
      arg1_is_complete: boolean,
      arg2_is_exhausted: boolean
    ): void {
      let matches_base = Boolean(
        base_slice &&
        active_base_dataset === msg.dataset &&
        active_base_year === msg.year &&
        Math.abs(active_base_min_pop - msg.minPop) < 1e-6
      )
      let merged_active = mergeColumnarActiveWithBase(
        arg0_vp_slice,
        matches_base ? base_slice : null,
        viewport_max_cities,
        is_world_fetch,
        arg1_is_complete
      )
      current_year = msg.year
      state_year_ref.current_year = msg.year
      active_date_key = stream_date_key
      active_viewport_slice = arg0_vp_slice
      active_viewport_meta = {
        dataset: msg.dataset,
        date_key: stream_date_key,
        exhausted: arg2_is_exhausted,
        is_complete: arg1_is_complete,
        is_world: is_world_fetch,
        max_cities: viewport_max_cities,
        min_pop: msg.minPop,
        requested_max,
        year: msg.year,
      }
      if (arg1_is_complete)
        last_completed_stream_id = msg.streamId
      activateColumnarSlice(merged_active, true)
      if (last_layout_msg) {
        executeAndPostLayout(
          { ...last_layout_msg, forceEmit: true, maxCities: viewport_max_cities },
          {
            isFromStream: true,
            streamComplete: arg1_is_complete,
            streamId: msg.streamId,
            streamRequestedMax: requested_max,
            streamResultCount: arg0_vp_slice.count,
            streamWorldExhausted: Boolean(arg1_is_complete && is_world_fetch && (arg2_is_exhausted || requested_max === 0)),
          }
        )
      }
    }

    let cached_hit = findMatchingViewportCacheEntry(
      worker_viewport_cache,
      meta_key,
      msg.exactBbox || msg.bbox,
      requested_max,
      viewport_max_cities
    )

    if (cached_hit) {
      if (viewport_stream_controller === controller) {
        viewport_stream_controller = null
        active_stream_meta_key = ''
        active_stream_year = null
      }
      let is_full_world_hit = Boolean(cached_hit.bbox === null && (cached_hit.exhausted || cached_hit.requested_max === 0))
      let already_active_same_vp = Boolean(
        cached_hit.slice === active_slice &&
        active_viewport_meta &&
        active_viewport_meta.dataset === msg.dataset &&
        active_viewport_meta.year === msg.year &&
        active_viewport_meta.date_key === stream_date_key &&
        Math.abs(active_viewport_meta.min_pop - msg.minPop) < 1e-6 &&
        (is_full_world_hit || (active_viewport_meta.max_cities === viewport_max_cities && active_viewport_meta.is_world === is_world_fetch))
      )
      if (already_active_same_vp) {
        last_completed_stream_id = msg.streamId
        if (last_layout_msg) {
          executeAndPostLayout(
            { ...last_layout_msg, maxCities: viewport_max_cities },
            {
              isFromStream: true,
              streamComplete: true,
              streamId: msg.streamId,
              streamRequestedMax: requested_max,
              streamResultCount: cached_hit.slice.count,
              streamWorldExhausted: is_full_world_hit,
            }
          )
        }
        return
      }
      let matches_base = Boolean(
        base_slice &&
        active_base_dataset === msg.dataset &&
        active_base_year === msg.year &&
        Math.abs(active_base_min_pop - msg.minPop) < 1e-6
      )
      let base_for_merge = matches_base ? base_slice : null
      let merged_cached = is_full_world_hit
        ? cached_hit.slice
        : (
            (
              cached_hit.merged_slice &&
              cached_hit.merged_base_ref === base_for_merge &&
              cached_hit.merged_vp_max === viewport_max_cities
            )
              ? cached_hit.merged_slice
              : mergeColumnarActiveWithBase(cached_hit.slice, base_for_merge, viewport_max_cities, is_world_fetch, true)
          )
      cached_hit.merged_slice = merged_cached
      cached_hit.merged_base_ref = base_for_merge
      cached_hit.merged_vp_max = viewport_max_cities

      current_year = msg.year
      state_year_ref.current_year = msg.year
      active_date_key = stream_date_key
      active_viewport_slice = cached_hit.slice
      active_viewport_meta = {
        dataset: msg.dataset,
        date_key: stream_date_key,
        exhausted: cached_hit.exhausted,
        is_complete: true,
        is_world: is_full_world_hit || is_world_fetch,
        max_cities: is_full_world_hit ? 0 : viewport_max_cities,
        min_pop: msg.minPop,
        requested_max: is_full_world_hit ? 0 : requested_max,
        year: msg.year,
      }
      last_completed_stream_id = msg.streamId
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
            streamWorldExhausted: is_full_world_hit,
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
    if (!msg.isPlaying && (requested_max === 0 || requested_max >= stream_min_thresh))
      url_params.set('stream', '1')

    let fetched_chunks: StadesterColumnarSlice[] = []
    let pending_chunks: StadesterColumnarSlice[] = []
    let last_flush_ms = performance.now()
    let has_emitted_first = false

    let fallbackToBaseOnStreamError = function (): void {
      if (stream_id !== active_stream_id || controller.signal.aborted)
        return
      ;(self as unknown as Worker).postMessage({ streamId: msg.streamId, type: 'STREAM_ERROR' } as WorkerOutMessage)
      if (base_slice && active_base_year === msg.year && active_base_dataset === msg.dataset && last_layout_msg) {
        current_year = msg.year
        state_year_ref.current_year = msg.year
        active_date_key = stream_date_key
        activateColumnarSlice(base_slice, true)
        executeAndPostLayout({ ...last_layout_msg, forceEmit: true })
      }
    }

    let flushChunks = function (arg0_is_complete: boolean): void {
      if (stream_id !== active_stream_id || controller.signal.aborted)
        return
      if (pending_chunks.length === 0 && !arg0_is_complete)
        return
      pending_chunks = []

      let combined_viewport = mergeOrderedColumnarSlices(fetched_chunks)
      let is_exhausted = arg0_is_complete
        ? (requested_max === 0 || combined_viewport.count < requested_max)
        : false
      if (arg0_is_complete) {
        saveViewportCacheEntry(worker_viewport_cache, exact_cache_key, {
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
      commitViewportSlice(combined_viewport, arg0_is_complete, is_exhausted)
      has_emitted_first = true
      last_flush_ms = performance.now()
    }

    try {
      let res = await fetch(`/api/stadester/cities?${url_params.toString()}`, { signal: controller.signal })
      if (!res.ok) {
        fallbackToBaseOnStreamError()
        return
      }
      if (stream_id !== active_stream_id || controller.signal.aborted)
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
          if (!msg.isPlaying && pending_chunks.length > 0 && (!has_emitted_first || (now_ms - last_flush_ms) >= coalesce_ms))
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
      fallbackToBaseOnStreamError()
    } finally {
      if (viewport_stream_controller === controller) {
        viewport_stream_controller = null
        active_stream_meta_key = ''
        active_stream_year = null
      }
    }
    return
  }

  if (msg.type === 'LAYOUT_VIEWPORT') {
    last_layout_msg = msg
    if (msg.expectViewportStream) {
      let target_year = msg.targetYear ?? current_year
      let target_date_key = msg.dateKey || String(target_year)
      let target_dataset = msg.dataset !== undefined ? msg.dataset : active_base_dataset
      let target_min_pop = msg.minPop !== undefined ? msg.minPop : active_base_min_pop
      let target_max_cities = msg.maxCities !== undefined ? msg.maxCities : 4000
      let stream_running_for_target = Boolean(
        viewport_stream_controller !== null &&
        active_stream_year === target_year
      )
      let vp_matches_target = Boolean(
        active_viewport_meta !== null &&
        active_viewport_meta.year === target_year &&
        active_viewport_meta.date_key === target_date_key &&
        active_viewport_meta.dataset === target_dataset &&
        Math.abs(active_viewport_meta.min_pop - target_min_pop) < 1e-6 &&
        (active_viewport_meta.is_world || !msg.expectWorldStream) &&
        (active_viewport_meta.exhausted ||
          active_viewport_meta.requested_max === 0 ||
          (target_max_cities > 0 && active_viewport_meta.requested_max >= target_max_cities)) &&
        (!msg.isPlaying || active_viewport_meta.is_complete)
      )
      if ((msg.isPlaying && stream_running_for_target) || !vp_matches_target)
        return
    }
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
