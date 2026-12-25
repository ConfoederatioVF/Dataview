import {
  reconcileColumnarCapitals,
  type ColumnarCapitalReconciliationResult,
} from './stadester_columnar_reconcile.ts'
import { computeViewportBoundingBox } from './stadester_heuristics.ts'
import {
  clearLabelTemporalHistory,
  prepareInteractiveTemporalLabelState,
} from './stadester_label_temporal.ts'
import {
  getRegisteredSliceSpatialGrid,
  getSliceRenderCache,
  prewarmSliceRenderCache,
} from './stadester_layout_accel.ts'
import { ensureSliceMacroGrid } from './stadester_macro_grid.ts'
import { isZoomedViewportBBox } from './stadester_screenspace_cull.ts'
import {
  buildGlobeViewportIfNeeded, cancelActiveTimelinePackJob, clearTimelineWorkerPackCache,
  fetchAndCachePrewarmYear, handleLiveDirectSync, handleLoadTimelinePack,
  putYearSliceCache, updateTimelinePriorityYear,
} from './stadester_timeline_worker.ts'
import {
  buildBorderLookup,
  getBBoxLonSpan,
  isGeoBBoxContained,
  parseBinaryCitiesWireColumnar,
  scaleGeoBBox,
  snapGeoBBoxToGrid,
  type BorderLookup,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'
import {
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
} from './stadester_worker_layout.ts'
import {
  buildCitiesQueryParams,
  buildColumnarLayoutRequest,
  EMPTY_GRID,
  EMPTY_RECONCILED,
  readBinaryCitiesStreamResponse,
  runPrefetchViewport,
  runPrewarmJitPasses,
  type ActiveViewportMeta,
  type LastGpuPointsState,
  type WorkerInMessage,
  type WorkerOutMessage,
} from './stadester_worker_protocol.ts'

export type {
  WorkerBinaryAttributes,
  WorkerCityInput,
  WorkerInMessage,
  WorkerOutMessage,
  WorkerPickBase,
  WorkerPickTable,
  WorkerPlacedLabel,
  WorkerProcessedPoint,
}

let active_base_dataset = ''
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
let active_viewport_meta: ActiveViewportMeta | null = null
let active_viewport_slice: StadesterColumnarSlice | null = null
let base_slice: StadesterColumnarSlice | null = null
let current_year = 1950
let last_borders_sig = ''
let last_completed_stream_id = 0
let last_gpu_points_state: LastGpuPointsState | null = null
let last_labels_sig = ''
let last_layout_msg: Extract<WorkerInMessage, { type: 'LAYOUT_VIEWPORT' }> | null = null
let last_stream_labels_key = ''
let last_stream_labels_sig = ''
let prewarm_controller: AbortController | null = null
let prewarm_in_flight_key = ''
let reconciled_by_slice = new WeakMap<StadesterColumnarSlice, { borders_sig: string; result: ColumnarCapitalReconciliationResult; year: number }>()
let sent_pick_base_gen = -1
let state_year_ref = { current_year: 1950 }
let viewport_prefetch_in_flight = new Set<string>()
let viewport_stream_controller: AbortController | null = null
let worker_viewport_cache = new Map<string, WorkerViewportCacheEntry>()
let worker_year_slice_cache = new Map<string, StadesterColumnarSlice>()
let MAX_WORKER_YEAR_SLICES = 64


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
      cap_state_id_by_idx: arg0_slice.cap_state_id_by_idx || new Map(),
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
  let msg = arg0_msg
  let view_state = msg.viewState || null
  let window_h = msg.windowH || 1080
  let window_w = msg.windowW || 1920
  let globe_viewport = buildGlobeViewportIfNeeded(msg.projection, view_state, window_w, window_h)
  let layout_req = buildColumnarLayoutRequest(msg, globe_viewport, window_w, window_h)
  let bleed_scale = layout_req.bleedScale ?? 1.08

  state_year_ref.current_year = current_year
  let is_cartesian = msg.projection === 'EqualEarth' || msg.projection === 'Equirectangular'
  let is_globe = msg.projection === 'Globe'
  let zoom = view_state?.zoom ?? (is_globe ? 3 : 1.2)
  let zoom_factor = Math.max(1.0, Math.min(1.8, 1.0 + (is_cartesian ? (zoom - 2.8)*0.12 : (is_globe ? (zoom - 3.0)*0.08 : (zoom - 1.2)*0.08))))
  let exc_reg_sig = (layout_req.excludedRegions && layout_req.excludedRegions.length > 0) ? layout_req.excludedRegions.join(',') : ''
  let sel_reg_sig = (layout_req.selectedRegions && layout_req.selectedRegions.length > 0) ? layout_req.selectedRegions.join(',') : ''
  let cur_style_sig = `${active_slice_gen}:${active_data_gen}:${current_year}:${msg.projection}:${layout_req.bubbleSize}:${layout_req.colorMode}:${layout_req.growthPalette}:${layout_req.populationPalette}:${layout_req.regionPalette}:${sel_reg_sig}:${exc_reg_sig}:${layout_req.largeCityContrast}:${layout_req.opacity}:${layout_req.isMobile ? 1 : 0}:${layout_req.showCapitals ? 1 : 0}:${layout_req.maxCities}:${Math.round(zoom_factor*10000)}`
  let cur_exact_bbox = computeViewportBoundingBox(view_state, msg.projection, window_w, window_h, 1.0)
  let cur_is_zoomed = Boolean(view_state && isZoomedViewportBBox(cur_exact_bbox))
  let is_flat_2d = Boolean(!is_globe && (view_state?.pitch ?? 0) <= 0.5 && Math.abs(view_state?.bearing ?? 0) <= 0.5)

  let can_skip_points = Boolean(
    !msg.forceEmit &&
    !arg1_stream_meta &&
    !layout_req.includePointsArray &&
    sel_reg_sig === '' &&
    exc_reg_sig === '' &&
    active_slice.count > 0 &&
    last_gpu_points_state !== null &&
    last_gpu_points_state.style_sig === cur_style_sig &&
    (
      (!cur_is_zoomed && !is_globe && last_gpu_points_state.is_world_unfiltered && last_gpu_points_state.all_slice_packed) ||
      (is_flat_2d && (layout_req.maxCities <= 0 || last_gpu_points_state.packed_exhaustive) && isGeoBBoxContained(cur_exact_bbox, last_gpu_points_state.bleed_bbox))
    )
  )

  let need_pick_base = !msg.isPlaying && !can_skip_points && !layout_req.includePointsArray && (
    active_slice_gen !== sent_pick_base_gen ||
    (msg.knownPickBaseGen !== undefined && msg.knownPickBaseGen !== active_slice_gen)
  )
  let temporal_ctx = prepareInteractiveTemporalLabelState(layout_req, current_year, Boolean(msg.isPlaying))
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
          temporalLabelState: temporal_ctx.state,
        }
      : {
          omitPickBase: !need_pick_base,
          pickBaseGen: active_slice_gen,
          temporalLabelState: temporal_ctx.state,
        }
  )
  temporal_ctx.record(out.labels)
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

  let next_labels_sig = computeFullLabelsSignature(out.labels, msg.projection, current_year, 0)
  let stream_dedup_key = arg1_stream_meta?.isFromStream ? `${arg1_stream_meta.streamId ?? 0}:${msg.reqId}` : ''
  let known_sig = (arg1_stream_meta?.isFromStream && !arg1_stream_meta.streamComplete && stream_dedup_key === last_stream_labels_key)
    ? last_stream_labels_sig
    : (msg.knownLabelsSig !== undefined ? msg.knownLabelsSig : last_labels_sig)
  let labels_changed = Boolean(msg.forceEmit || !next_labels_sig || known_sig !== next_labels_sig)
  last_labels_sig = next_labels_sig
  if (arg1_stream_meta?.isFromStream) {
    last_stream_labels_key = stream_dedup_key
    last_stream_labels_sig = next_labels_sig
  }

  let border_matches_year = Boolean(
    msg.isPlaying ||
    (active_border_lookup &&
      active_border_lookup.active_capitals_list.length > 0 &&
      (active_border_year === null || active_border_year === current_year))
  )
  let response: WorkerOutMessage = {
    binaryAttributes: out.pointsChanged ? out.binaryAttributes : undefined,
    completedStreamId: last_completed_stream_id,
    dataGen: active_data_gen,
    labels: labels_changed ? out.labels : undefined,
    labelsChanged: labels_changed,
    labelsSig: next_labels_sig,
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
    let next_max_cities = msg.maxCities ?? 4000
    let slice_cache_k = `${next_dataset}:${next_date_key}:${next_min_pop}:${next_max_cities}`
    let parsed = worker_year_slice_cache.get(slice_cache_k)
    if (!parsed) {
      parsed = parseBinaryCitiesWireColumnar(msg.buffer) || createEmptyColumnarSlice()
      if (parsed.count > 0)
        putYearSliceCache(worker_year_slice_cache, slice_cache_k, parsed, MAX_WORKER_YEAR_SLICES)
    } else {
      putYearSliceCache(worker_year_slice_cache, slice_cache_k, parsed, MAX_WORKER_YEAR_SLICES)
    }

    if (!msg.preserveBase) {
      base_slice = parsed
      if (msg.dataset !== undefined)
        active_base_dataset = msg.dataset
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
        if (current_year !== msg.year || active_date_key !== next_date_key || active_slice.count === 0) {
          active_date_key = next_date_key
          current_year = msg.year
          state_year_ref.current_year = msg.year
          activateColumnarSlice(parsed, true)
          if (last_layout_msg && (!last_layout_msg.isPlaying || last_layout_msg.targetYear === msg.year))
            executeAndPostLayout({ ...last_layout_msg, forceEmit: true })
        }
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
    last_completed_stream_id = 0; last_gpu_points_state = null; last_labels_sig = ''; last_stream_labels_key = ''; last_stream_labels_sig = ''; sent_pick_base_gen = -1
    abortActivePrewarm()
    abortActiveViewportStream()
    cancelActiveTimelinePackJob()
    clearTimelineWorkerPackCache()
    clearLabelTemporalHistory()
    worker_viewport_cache.clear()
    worker_year_slice_cache.clear()
    viewport_prefetch_in_flight.clear()
    return
  }

  if (msg.type === 'CANCEL_TIMELINE_PACK') {
    cancelActiveTimelinePackJob()
    return
  }
  if (msg.type === 'UPDATE_TIMELINE_PRIORITY_YEAR') {
    abortActivePrewarm()
    abortActiveViewportStream()
    updateTimelinePriorityYear(msg.priorityYear)
    return
  }
  if (msg.type === 'LOAD_TIMELINE_PACK' || msg.type === 'LIVE_DIRECT_SYNC') {
    if (msg.type === 'LIVE_DIRECT_SYNC' || msg.isPlaying) {
      abortActivePrewarm()
      abortActiveViewportStream()
    }
    let worker_self = self as unknown as Worker
    let tl_ctx = {
      maxYearSlices: MAX_WORKER_YEAR_SLICES,
      postMessage: (arg0_out: WorkerOutMessage, arg1_transfers?: Transferable[]) => {
        worker_self.postMessage(arg0_out, arg1_transfers && arg1_transfers.length > 0 ? arg1_transfers : [])
      },
      yearSliceCache: worker_year_slice_cache,
    }
    void (msg.type === 'LOAD_TIMELINE_PACK' ? handleLoadTimelinePack(msg, tl_ctx) : handleLiveDirectSync(msg, tl_ctx))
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
      if (last_layout_msg && arg0_slice.count >= 20000)
        runPrewarmJitPasses(arg0_slice, rec, grid, last_layout_msg, msg.year)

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

    fetchAndCachePrewarmYear(
      msg,
      worker_viewport_cache,
      cache_key,
      meta_key,
      controller,
      () => prewarm_controller === controller,
      promotePrewarmedSlice,
      () => {
        if (prewarm_controller === controller) {
          prewarm_controller = null
          prewarm_in_flight_key = ''
        }
      }
    )
    return
  }

  if (msg.type === 'PREFETCH_VIEWPORT') {
    runPrefetchViewport(msg, worker_viewport_cache, viewport_prefetch_in_flight)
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
          { ...last_layout_msg, forceEmit: false, maxCities: viewport_max_cities },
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

    let url_params = buildCitiesQueryParams({
      bbox: snapped_bbox,
      cacheVersion: msg.cacheVersion,
      dataset: msg.dataset,
      day: msg.day,
      includeAliases: msg.includeAliases,
      maxCities: requested_max,
      minPop: msg.minPop,
      month: msg.month,
      stream: !msg.isPlaying && (requested_max === 0 || requested_max >= stream_min_thresh),
      year: msg.year,
    })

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

    let handleStreamFlush = function (
      arg0_all_chunks: StadesterColumnarSlice[],
      arg1_is_complete: boolean
    ): void {
      if (stream_id !== active_stream_id || controller.signal.aborted)
        return
      let combined_viewport = mergeOrderedColumnarSlices(arg0_all_chunks)
      let is_exhausted = arg1_is_complete
        ? (requested_max === 0 || combined_viewport.count < requested_max)
        : false
      if (arg1_is_complete) {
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
      commitViewportSlice(combined_viewport, arg1_is_complete, is_exhausted)
    }

    try {
      let res = await fetch(`/api/stadester/cities?${url_params.toString()}`, { cache: 'no-cache', signal: controller.signal })
      if (!res.ok) {
        fallbackToBaseOnStreamError()
        return
      }
      if (stream_id !== active_stream_id || controller.signal.aborted)
        return

      await readBinaryCitiesStreamResponse(
        res,
        () => stream_id !== active_stream_id || controller.signal.aborted,
        { coalesce_ms, is_playing: Boolean(msg.isPlaying) },
        handleStreamFlush
      )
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
      if (msg.isPlaying && stream_running_for_target && (current_year !== target_year || active_date_key !== target_date_key))
        return
      if (!vp_matches_target && (current_year !== target_year || active_date_key !== target_date_key || active_slice.count === 0)) {
        if (base_slice && active_base_year === target_year && active_base_dataset === target_dataset && Math.abs(active_base_min_pop - target_min_pop) < 1e-6) {
          active_date_key = target_date_key
          current_year = target_year
          state_year_ref.current_year = target_year
          activateColumnarSlice(base_slice, true)
        } else {
          return
        }
      }
    }
    if (!msg.expectViewportStream && msg.targetYear !== undefined && msg.targetYear !== current_year) {
      let target_date_key = msg.dateKey || String(msg.targetYear)
      let target_ds = msg.dataset !== undefined ? msg.dataset : active_base_dataset
      let target_min_pop = msg.minPop !== undefined ? msg.minPop : active_base_min_pop
      let target_max_c = msg.maxCities ?? 4000
      let hit_slice = worker_year_slice_cache.get(`${target_ds}:${target_date_key}:${target_min_pop}:${target_max_c}`)
      if (hit_slice) {
        active_base_dataset = target_ds
        active_base_min_pop = target_min_pop
        active_base_year = msg.targetYear
        active_date_key = target_date_key
        active_viewport_meta = null
        active_viewport_slice = null
        current_year = msg.targetYear
        state_year_ref.current_year = msg.targetYear
        base_slice = hit_slice
        activateColumnarSlice(hit_slice, true)
      }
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
