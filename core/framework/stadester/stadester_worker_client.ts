import type { CityPoint, ProjectionType, StadesterConfig } from '@framework/geopng/types.ts'
import { parseCssColour } from '@framework/utils/colour_utils.ts'
import type { computeViewportFetchBudget } from './stadester_screenspace_cull.ts'
import { isGeoBBoxContained } from './stadester_wire_decoder.ts'
import type {
  WorkerBinaryAttributes,
  WorkerInMessage,
  WorkerOutMessage,
  WorkerPickBase,
  WorkerPickTable,
  WorkerPlacedLabel,
  WorkerProcessedPoint,
} from './stadester.worker.ts'

export interface LastStreamRequestState {
  base_meta_key: string
  bbox: [number, number, number, number] | null
  exact_area: number
  exhausted: boolean
  requested_max: number
  stream_id: number
}

export interface StadesterLayoutPayloadOptions {
  config: StadesterConfig
  dataset: string
  dateKey: string
  expectViewportStream: boolean
  expectWorldStream: boolean
  forceEmit: boolean
  includePointsArray: boolean
  isPlaying: boolean
  knownLabelsSig?: string
  knownPickBaseGen: number
  maxCities: number
  minPop: number
  projection: ProjectionType
  reqId: number
  selectedCityKey: string | null
  showNationalLabels?: boolean
  targetYear: number
  viewState: any
  windowH: number
  windowW: number
}

export interface StadesterStreamPayloadOptions {
  bbox?: [number, number, number, number]
  cacheVersion?: string
  coalesceMs: number
  dataset: string
  day?: number
  exactArea: number
  exactBbox?: [number, number, number, number]
  includeAliases: boolean
  isPlaying: boolean
  maxCities: number
  minPop: number
  month?: number
  normZoom: number
  streamId: number
  streamMinCitiesThreshold: number
  viewportMaxCities: number
  year: number
}

export interface UseStadesterWorkerParams {
  borderDataset?: string
  bordersData?: { binary?: any; date?: any; features?: any[]; year?: number } | null
  cities: CityPoint[]
  config?: StadesterConfig
  enableViewportStreaming?: boolean
  hoveredRegion?: string | null
  isInteractingRef?: React.MutableRefObject<boolean>
  isOgCapture?: boolean
  isPlaying?: boolean
  playbackSpeed?: number
  projection: ProjectionType
  selectedCityKey?: string | null
  showNationalLabels?: boolean
  viewState: any
  viewport?: { height: number; width: number }
  wireBuffer?: ArrayBuffer | null
  wireMeta?: {
    borderDataset?: string
    dataset: string
    dateKey?: string
    day?: number
    includeAliases?: boolean
    maxCities: number
    minPop: number
    month?: number
    year: number
  } | null
  year: number
}

export interface UseStadesterWorkerResult {
  binaryAttributes?: WorkerBinaryAttributes
  hasResult: boolean
  isBordersPending?: boolean
  isCalculating: boolean
  isViewportStreamPending?: boolean
  labels: WorkerPlacedLabel[]
  pickTable?: WorkerPickTable
  points: WorkerProcessedPoint[]
  reconciledInWorker: boolean
  renderedDateKey: string | null
  renderedMaxCities: number | null
  renderedYear: number | null
  selectedCityPoint?: WorkerProcessedPoint | null
  visibleCount?: number
}

export type ViewportFetchBudget = ReturnType<typeof computeViewportFetchBudget>

export type LayoutResultMessage = WorkerOutMessage & { type: 'LAYOUT_RESULT' }


/**
 * Builds a serialisable `LAYOUT_VIEWPORT` worker message from the active display config and camera view state.
 *
 * @param {StadesterLayoutPayloadOptions} arg0_options
 *
 * @returns {WorkerInMessage}
 */
export function buildLayoutViewportMessage (arg0_options: StadesterLayoutPayloadOptions): WorkerInMessage {
  //Convert from parameters
  let options = arg0_options

  //Declare local instance variables
  let config = options.config
  let view_state = options.viewState

  //Function body
  let serialisable_display_options = config.display_options
    ? Object.fromEntries(
        Object.entries(config.display_options).filter(([, arg0_val]) => typeof arg0_val !== 'function')
      )
    : undefined
  let serialisable_view_state = view_state
    ? {
        bearing: view_state.bearing,
        latitude: view_state.latitude,
        longitude: view_state.longitude,
        pitch: view_state.pitch,
        rotationOrbit: view_state.rotationOrbit,
        rotationX: view_state.rotationX,
        target: Array.isArray(view_state.target) ? [...view_state.target] : undefined,
        zoom: view_state.zoom,
      }
    : null

  //Return statement
  return {
    bubbleSize: config.bubbleSize ?? 1.0,
    colorMode: config.colorMode || 'growth',
    dataset: options.dataset,
    dateKey: options.dateKey,
    displayOptions: serialisable_display_options,
    excludedRegions: Array.isArray(config.excludedRegions) && config.excludedRegions.length > 0 ? [...config.excludedRegions] : undefined,
    expectViewportStream: options.expectViewportStream,
    expectWorldStream: options.expectWorldStream,
    forceEmit: options.forceEmit,
    growthPalette: config.growthPalette || 'Rainbow',
    heuristicCulling: (config.heuristicCulling !== undefined)
      ? Boolean(config.heuristicCulling)
      : true,
    includePointsArray: options.includePointsArray,
    isHalo: config.halo !== false && !config.filled,
    isMobile: Boolean(options.windowW < 768),
    isPlaying: options.isPlaying,
    knownLabelsSig: options.knownLabelsSig,
    knownPickBaseGen: options.knownPickBaseGen,
    labelAlignment: config.labelAlignment ?? 'left',
    labelCollision: config.labelCollision !== false,
    labelCountryRatio: config.labelCountryRatio ?? 0.75,
    labelCullStrength: config.labelCullStrength ?? (config.heuristicCulling === false ? 0 : 1.0),
    labelFontSize: config.labelFontSize ?? 1.0,
    labelForceMiddle: config.labelForceMiddle !== false,
    labelHalo: Boolean(config.labelHalo) || ((parseCssColour(config.labelBackgroundColor || '#000000')?.a ?? 1) <= 0.004),
    largeCityContrast: config.largeCityContrast ?? 1.0,
    maxCities: options.maxCities,
    minPop: options.minPop,
    opacity: (config.opacity !== undefined) ? config.opacity : 0.7,
    populationPalette: config.populationPalette || 'Plasma',
    projection: options.projection,
    regionPalette: config.regionPalette || 'Default',
    reqId: options.reqId,
    selectedCityKey: options.selectedCityKey,
    selectedRegions: Array.isArray(config.selectedRegions) && config.selectedRegions.length > 0 ? [...config.selectedRegions] : undefined,
    showCapitals: config.showCapitals !== false,
    showLabels: config.showLabels !== false,
    showNationalLabels: Boolean(options.showNationalLabels),
    targetYear: options.targetYear,
    type: 'LAYOUT_VIEWPORT',
    viewState: serialisable_view_state,
    windowH: options.windowH,
    windowW: options.windowW,
  } as WorkerInMessage
}


/**
 * Builds a `PREFETCH_VIEWPORT` worker message for an upcoming playback year.
 *
 * @param {Omit<StadesterStreamPayloadOptions, 'coalesceMs' | 'day' | 'isPlaying' | 'month' | 'normZoom' | 'streamId' | 'streamMinCitiesThreshold'>} arg0_options
 *
 * @returns {WorkerInMessage}
 */
export function buildPrefetchViewportMessage (
  arg0_options: Omit<
    StadesterStreamPayloadOptions,
    'coalesceMs' | 'day' | 'isPlaying' | 'month' | 'normZoom' | 'streamId' | 'streamMinCitiesThreshold'
  >
): WorkerInMessage {
  //Convert from parameters
  let options = arg0_options

  //Return statement
  return {
    bbox: options.bbox,
    cacheVersion: options.cacheVersion,
    dataset: options.dataset,
    exactArea: options.exactArea,
    exactBbox: options.exactBbox,
    includeAliases: options.includeAliases,
    maxCities: options.maxCities,
    minPop: options.minPop,
    type: 'PREFETCH_VIEWPORT',
    viewportMaxCities: options.viewportMaxCities,
    year: options.year,
  } as WorkerInMessage
}


/**
 * Builds a `STREAM_VIEWPORT` worker message for spatial/world viewport streaming.
 *
 * @param {StadesterStreamPayloadOptions} arg0_options
 *
 * @returns {WorkerInMessage}
 */
export function buildStreamViewportMessage (arg0_options: StadesterStreamPayloadOptions): WorkerInMessage {
  //Convert from parameters
  let options = arg0_options

  //Return statement
  return {
    bbox: options.bbox,
    cacheVersion: options.cacheVersion,
    coalesceMs: options.coalesceMs,
    dataset: options.dataset,
    day: options.day,
    exactArea: options.exactArea,
    exactBbox: options.exactBbox,
    includeAliases: options.includeAliases,
    isPlaying: options.isPlaying,
    maxCities: options.maxCities,
    minPop: options.minPop,
    month: options.month,
    normZoom: options.normZoom,
    streamId: options.streamId,
    streamMinCitiesThreshold: options.streamMinCitiesThreshold,
    type: 'STREAM_VIEWPORT',
    viewportMaxCities: options.viewportMaxCities,
    year: options.year,
  } as WorkerInMessage
}


/**
 * Builds the canonical options cache key used to detect non-camera style or filter changes.
 *
 * @param {StadesterConfig} arg0_config
 * @param {object} arg1_options
 * @param {boolean} arg1_options.expectViewportStream
 * @param {boolean} arg1_options.expectWorldStream
 * @param {boolean} arg1_options.includePointsArray
 * @param {number} arg1_options.maxCities
 * @param {number} arg1_options.minPop
 * @param {ProjectionType} arg1_options.projection
 * @param {string | null} arg1_options.selectedCityKey
 *
 * @returns {string}
 */
export function buildStadesterOptsKey (
  arg0_config: StadesterConfig,
  arg1_options: {
    expectViewportStream: boolean
    expectWorldStream: boolean
    includePointsArray: boolean
    maxCities: number
    minPop: number
    projection: ProjectionType
    selectedCityKey: string | null
    showNationalLabels?: boolean
  }
): string {
  //Convert from parameters
  let config = arg0_config
  let options = arg1_options

  //Return statement
  return JSON.stringify([
    config.bubbleSize ?? 1.0,
    config.colorMode || 'growth',
    config.dataset || '',
    config.display_options || null,
    config.growthPalette || 'Rainbow',
    config.populationPalette || 'Plasma',
    config.regionPalette || 'Default',
    Array.isArray(config.selectedRegions) && config.selectedRegions.length > 0 ? [...config.selectedRegions].sort().join(',') : '',
    Array.isArray(config.excludedRegions) && config.excludedRegions.length > 0 ? [...config.excludedRegions].sort().join(',') : '',
    config.halo !== false && !config.filled,
    config.heuristicCulling !== undefined ? Boolean(config.heuristicCulling) : true,
    config.labelAlignment ?? 'left',
    config.labelCollision !== false,
    config.labelCountryRatio ?? 0.75,
    config.labelCullStrength ?? (config.heuristicCulling === false ? 0 : 1.0),
    config.labelFontSize ?? 1.0,
    config.labelForceMiddle !== false,
    Boolean(config.labelHalo) || ((parseCssColour(config.labelBackgroundColor || '#000000')?.a ?? 1) <= 0.004),
    config.largeCityContrast ?? 1.0,
    options.maxCities,
    options.minPop,
    config.opacity ?? 0.7,
    config.showCapitals !== false,
    config.showLabels !== false,
    Boolean(options.showNationalLabels),
    options.includePointsArray,
    options.expectViewportStream,
    options.expectWorldStream,
    options.selectedCityKey,
    options.projection,
  ])
}


/**
 * Builds the canonical worker prewarm cache key for `(dataset, dateKey, minPop, includeAliases)`.
 *
 * @param {string} arg0_dataset
 * @param {string} arg1_date_key
 * @param {number} arg2_min_pop
 * @param {boolean} arg3_include_aliases
 *
 * @returns {string}
 */
export function buildStadesterPrewarmKey (
  arg0_dataset: string,
  arg1_date_key: string,
  arg2_min_pop: number,
  arg3_include_aliases: boolean
): string {
  //Convert from parameters
  let dataset = arg0_dataset
  let date_key = arg1_date_key
  let min_pop = arg2_min_pop
  let include_aliases = arg3_include_aliases

  //Return statement
  return `${dataset}:${date_key}:${min_pop}:${include_aliases ? 1 : 0}`
}


/**
 * Builds a deterministic quantised camera key used to suppress redundant layout worker dispatches.
 *
 * @param {any} arg0_view_state
 * @param {number} arg1_window_w
 * @param {number} arg2_window_h
 *
 * @returns {string}
 */
export function buildStadesterViewKey (
  arg0_view_state: any,
  arg1_window_w: number,
  arg2_window_h: number
): string {
  //Convert from parameters
  let view_state = arg0_view_state
  let window_w = arg1_window_w
  let window_h = arg2_window_h

  //Guard clauses
  if (!view_state)
    return `null:${window_w}x${window_h}`

  //Function body
  let target_str = Array.isArray(view_state.target)
    ? view_state.target.map((arg0_v: number) => Math.round((arg0_v || 0)*1000)).join(',')
    : ''

  //Return statement
  return `${Math.round((view_state.longitude ?? 0)*10000)}:${Math.round((view_state.latitude ?? 0)*10000)}:${Math.round((view_state.zoom ?? 0)*10000)}:${Math.round((view_state.bearing ?? 0)*100)}:${Math.round((view_state.pitch ?? 0)*100)}:${target_str}:${window_w}x${window_h}`
}


/**
 * Checks whether an incoming `cities` array is a strict append-only delta of the previously sent array.
 *
 * @param {CityPoint[]} arg0_prev
 * @param {CityPoint[]} arg1_next
 *
 * @returns {boolean}
 */
export function canAppendCityDelta (arg0_prev: CityPoint[], arg1_next: CityPoint[]): boolean {
  //Convert from parameters
  let prev = arg0_prev
  let next = arg1_next

  //Return statement
  return (
    prev.length > 0 &&
    next.length > prev.length &&
    next[0]?.key === prev[0]?.key &&
    next[prev.length - 1]?.key === prev[prev.length - 1]?.key
  )
}


/**
 * Clears a pending `setTimeout` stored in a mutable ref and resets the ref to `null`.
 *
 * @param {{ current: ReturnType<typeof setTimeout> | null }} arg0_timer_ref
 *
 * @returns {void}
 */
export function clearRefTimeout (arg0_timer_ref: { current: ReturnType<typeof setTimeout> | null }): void {
  //Convert from parameters
  let timer_ref = arg0_timer_ref

  //Function body
  if (timer_ref.current) {
    clearTimeout(timer_ref.current)
    timer_ref.current = null
  }
}


/**
 * Checks whether an already-fetched STADWIR3 wire metadata block matches the active query parameters.
 * When `arg6_allow_playback_lag` is enabled, accepts slightly trailing playback dates on the same dataset and filter
 * so slow-speed sub-annual playback renders live wire arrivals without waiting for exact playhead-day equality.
 *
 * @param {UseStadesterWorkerParams['wireMeta']} arg0_wire_meta
 * @param {string} arg1_dataset
 * @param {number} arg2_year
 * @param {string} arg3_date_key
 * @param {number} arg4_min_pop
 * @param {boolean} arg5_include_aliases
 * @param {boolean} [arg6_allow_playback_lag=false]
 *
 * @returns {boolean}
 */
export function doesWireMetaMatch (
  arg0_wire_meta: UseStadesterWorkerParams['wireMeta'],
  arg1_dataset: string,
  arg2_year: number,
  arg3_date_key: string,
  arg4_min_pop: number,
  arg5_include_aliases: boolean,
  arg6_allow_playback_lag: boolean = false,
  arg7_border_dataset?: string
): boolean {
  //Convert from parameters
  let allow_playback_lag = arg6_allow_playback_lag
  let border_dataset = arg7_border_dataset
  let dataset = arg1_dataset
  let date_key = arg3_date_key
  let include_aliases = arg5_include_aliases
  let min_pop = arg4_min_pop
  let wire_meta = arg0_wire_meta
  let year = arg2_year

  //Guard clauses
  if (!wire_meta)
    return false

  //Return statement
  return (
    wire_meta.dataset === dataset &&
    (!border_dataset || !wire_meta.borderDataset || wire_meta.borderDataset === border_dataset) &&
    Math.abs(wire_meta.minPop - min_pop) < 1e-6 &&
    (wire_meta.includeAliases === undefined || wire_meta.includeAliases === include_aliases) &&
    (
      allow_playback_lag ||
      (wire_meta.year === year && (!wire_meta.dateKey || wire_meta.dateKey === date_key))
    )
  )
}


/**
 * Returns whether two selected city point payloads represent the same city at the same projected radius and position.
 *
 * @param {WorkerProcessedPoint | null | undefined} arg0_prev
 * @param {WorkerProcessedPoint | null | undefined} arg1_next
 *
 * @returns {boolean}
 */
export function isSameSelectedCityPoint (
  arg0_prev: WorkerProcessedPoint | null | undefined,
  arg1_next: WorkerProcessedPoint | null | undefined
): boolean {
  //Convert from parameters
  let prev = arg0_prev
  let next = arg1_next

  //Guard clauses
  if (prev === next)
    return true
  if (!prev || !next)
    return false

  //Return statement
  return (
    prev.key === next.key &&
    prev.pixelRadius === next.pixelRadius &&
    prev.position[0] === next.position[0] &&
    prev.position[1] === next.position[1]
  )
}


/**
 * Checks whether an existing completed/in-flight viewport stream request already covers the requested budget.
 *
 * @param {LastStreamRequestState | null} arg0_prev_req
 * @param {string} arg1_base_meta_key
 * @param {boolean} arg2_is_zoomed_viewport
 * @param {ViewportFetchBudget} arg3_budget
 * @param {number} arg4_max_cities
 *
 * @returns {boolean}
 */
export function isStreamRequestCovered (
  arg0_prev_req: LastStreamRequestState | null,
  arg1_base_meta_key: string,
  arg2_is_zoomed_viewport: boolean,
  arg3_budget: ViewportFetchBudget,
  arg4_max_cities: number
): boolean {
  //Convert from parameters
  let prev_req = arg0_prev_req
  let base_meta_key = arg1_base_meta_key
  let is_zoomed_viewport = arg2_is_zoomed_viewport
  let budget = arg3_budget
  let max_cities = arg4_max_cities

  //Guard clauses
  if (!prev_req || prev_req.base_meta_key !== base_meta_key)
    return false

  //Function body
  if (is_zoomed_viewport) {
    if (prev_req.bbox === null || !isGeoBBoxContained(budget.exactBbox, prev_req.bbox))
      return false
    if (prev_req.exhausted)
      return true

    //Return statement
    return (
      (prev_req.requested_max === 0 || (budget.serverMax > 0 && prev_req.requested_max >= budget.serverMax)) &&
      budget.exactArea >= prev_req.exact_area*0.40
    )
  }

  //Return statement
  return (
    prev_req.bbox === null &&
    (prev_req.exhausted || prev_req.requested_max === 0 || (max_cities > 0 && prev_req.requested_max >= max_cities))
  )
}


/**
 * Coalesces a newly arrived `LAYOUT_RESULT` with an uncommitted earlier result so `pointsChanged`,
 * `pickBase`, and same-generation `labelsChanged` payloads are never dropped by a subsequent no-op frame.
 *
 * @param {LayoutResultMessage | null} arg0_prev_pending
 * @param {LayoutResultMessage} arg1_msg
 *
 * @returns {LayoutResultMessage}
 */
export function mergePendingLayoutResult (
  arg0_prev_pending: LayoutResultMessage | null,
  arg1_msg: LayoutResultMessage
): LayoutResultMessage {
  //Convert from parameters
  let prev_pending = arg0_prev_pending
  let msg = arg1_msg

  //Guard clauses
  if (!prev_pending)
    return msg

  //Declare local instance variables
  let merged_msg: LayoutResultMessage = { ...msg }

  //Function body
  if (prev_pending.pointsChanged && !msg.pointsChanged) {
    merged_msg.binaryAttributes = prev_pending.binaryAttributes
    merged_msg.pickTable = prev_pending.pickTable
    merged_msg.points = prev_pending.points
    merged_msg.pointsChanged = true
  }
  if (
    merged_msg.pickTable &&
    !merged_msg.pickTable.pickBase &&
    prev_pending.pickTable?.pickBase &&
    merged_msg.pickTable.pickBaseGen === prev_pending.pickTable.pickBaseGen
  ) {
    merged_msg.pickTable = {
      ...merged_msg.pickTable,
      pickBase: prev_pending.pickTable.pickBase,
    }
  }
  if (
    prev_pending.labelsChanged !== false &&
    msg.labelsChanged === false &&
    msg.renderedYear === prev_pending.renderedYear &&
    msg.projection === prev_pending.projection
  ) {
    merged_msg.labels = prev_pending.labels
    merged_msg.labelsChanged = true
    if (prev_pending.labelsSig !== undefined)
      merged_msg.labelsSig = prev_pending.labelsSig
  }

  //Return statement
  return merged_msg
}


/**
 * Resolves the next `WorkerPickTable` from a worker result, re-attaching the cached `pickBase` when
 * only the generation number was transmitted to avoid duplicating static metadata across frames.
 *
 * @param {WorkerPickTable | undefined} arg0_next_pick
 * @param {React.MutableRefObject<WorkerPickBase | undefined>} arg1_pick_base_ref
 * @param {React.MutableRefObject<number>} arg2_pick_base_gen_ref
 *
 * @returns {WorkerPickTable | undefined}
 */
export function resolveWorkerPickTable (
  arg0_next_pick: WorkerPickTable | undefined,
  arg1_pick_base_ref: { current: WorkerPickBase | undefined },
  arg2_pick_base_gen_ref: { current: number }
): WorkerPickTable | undefined {
  //Convert from parameters
  let next_pick = arg0_next_pick
  let pick_base_ref = arg1_pick_base_ref
  let pick_base_gen_ref = arg2_pick_base_gen_ref

  //Guard clauses
  if (!next_pick)
    return undefined

  //Function body
  if (next_pick.pickBase) {
    pick_base_ref.current = next_pick.pickBase
    pick_base_gen_ref.current = next_pick.pickBaseGen ?? -1

    //Return statement
    return next_pick
  }
  if (
    next_pick.pickBaseGen !== undefined &&
    next_pick.pickBaseGen === pick_base_gen_ref.current &&
    pick_base_ref.current
  ) {
    //Return statement
    return { ...next_pick, pickBase: pick_base_ref.current }
  }

  //Return statement
  return next_pick
}


export interface StadesterWorkerMessageContext {
  commitPendingResult: () => void
  is_interacting_ref?: { current: boolean }
  last_committed_req_id_ref: { current: number }
  last_sent_dataset_ref: { current: string }
  last_sent_include_aliases_ref: { current: boolean }
  last_sent_min_pop_ref: { current: number }
  last_stream_req_ref: { current: LastStreamRequestState | null }
  min_accepted_req_id_ref: { current: number }
  pending_first_queued_ms_ref: { current: number }
  pending_microtask_ref: { current: boolean }
  pending_raf_ref: { current: number | null }
  pending_result_ref: { current: LayoutResultMessage | null }
  pick_base_gen_ref: { current: number }
  pick_base_ref: { current: WorkerPickBase | undefined }
  prewarmed_key_ref: { current: string }
  req_id_ref: { current: number }
  set_calculating_safe: (arg0_v: boolean) => void
  set_stream_pending_safe: (arg0_v: boolean) => void
  stream_debounce_ref: { current: ReturnType<typeof setTimeout> | null }
  stream_id_ref: { current: number }
  timeline_msg_handler_ref: { current: ((arg0_msg: WorkerOutMessage) => boolean) | null }
  viewport_active_sent_ref: { current: boolean }
  worker_retry_count_ref: { current: number }
}


/**
 * Handles an incoming Stadestér worker message (timeline prebake, prewarm, error recovery, or layout commit scheduling).
 *
 * @param {WorkerOutMessage | null | undefined} arg0_msg
 * @param {StadesterWorkerMessageContext} arg1_ctx
 *
 * @returns {void}
 */
export function handleStadesterWorkerMessage (
  arg0_msg: WorkerOutMessage | null | undefined,
  arg1_ctx: StadesterWorkerMessageContext
): void {
  //Convert from parameters
  let ctx = arg1_ctx
  let msg = arg0_msg

  //Guard clauses
  if (!msg)
    return
  if (ctx.timeline_msg_handler_ref.current && ctx.timeline_msg_handler_ref.current(msg))
    return

  //Function body
  if (msg.type === 'LAYOUT_ERROR') {
    if (msg.reqId === ctx.req_id_ref.current) {
      console.error('[useStadesterWorker] Worker error:', msg.error)
      ctx.set_calculating_safe(false)
    }
    return
  }

  if (msg.type === 'PREWARM_READY') {
    ctx.worker_retry_count_ref.current = 0
    ctx.prewarmed_key_ref.current = msg.prewarmKey
    if (msg.pickBase && msg.pickBaseGen !== undefined) {
      ctx.pick_base_ref.current = msg.pickBase
      ctx.pick_base_gen_ref.current = msg.pickBaseGen
    }
    clearRefTimeout(ctx.stream_debounce_ref)
    ctx.set_stream_pending_safe(false)
    return
  }

  if (msg.type === 'STREAM_ERROR') {
    ctx.last_stream_req_ref.current = null
    ctx.viewport_active_sent_ref.current = false
    if (msg.streamId === ctx.stream_id_ref.current) {
      ctx.set_stream_pending_safe(false)
      ctx.set_calculating_safe(false)
    }
    return
  }

  if (msg.type === 'LAYOUT_RESULT') {
    ctx.worker_retry_count_ref.current = 0
    let next_prewarm = updateStreamCompletionState(
      msg,
      ctx.last_stream_req_ref.current,
      ctx.last_sent_dataset_ref.current,
      ctx.last_sent_min_pop_ref.current,
      ctx.last_sent_include_aliases_ref.current
    )
    if (next_prewarm !== null)
      ctx.prewarmed_key_ref.current = next_prewarm

    let is_monotonic_req = msg.reqId >= ctx.min_accepted_req_id_ref.current && msg.reqId >= ctx.last_committed_req_id_ref.current
    let is_current_stream = Boolean(msg.isFromStream && msg.streamId === ctx.stream_id_ref.current)
    if (!is_monotonic_req && !is_current_stream)
      return

    ctx.pending_result_ref.current = mergePendingLayoutResult(ctx.pending_result_ref.current, msg)
    if (ctx.pending_first_queued_ms_ref.current === 0)
      ctx.pending_first_queued_ms_ref.current = performance.now()

    if ((msg.isFromStream && !msg.streamComplete) || ctx.is_interacting_ref?.current) {
      if (ctx.pending_raf_ref.current === null)
        ctx.pending_raf_ref.current = requestAnimationFrame(ctx.commitPendingResult)
    } else if (!ctx.pending_microtask_ref.current) {
      ctx.pending_microtask_ref.current = true
      queueMicrotask(ctx.commitPendingResult)
    }
  }
}


export interface StadesterWorkerMirrorRefs {
  borders_version_ref: { current: number }
  data_version_ref: { current: number }
  force_next_emit_ref: { current: boolean }
  has_worker_data_ref: { current: boolean }
  last_borders_sig_ref: { current: string }
  last_committed_labels_sig_ref: { current: string }
  last_dispatched_borders_ver_ref: { current: number }
  last_dispatched_cities_ref: { current: CityPoint[] | null }
  last_dispatched_data_ver_ref: { current: number }
  last_dispatched_opts_key_ref: { current: string }
  last_dispatched_view_key_ref: { current: string }
  last_dispatched_wire_ref: { current: ArrayBuffer | null }
  last_sent_bin_key_ref: { current: string }
  last_sent_borders_ref: { current: any }
  last_sent_cities_ref: { current: CityPoint[] }
  last_sent_dataset_ref: { current: string }
  last_sent_enabled_ref: { current: boolean }
  last_sent_include_aliases_ref: { current: boolean }
  last_sent_wire_buf_ref: { current: ArrayBuffer | null }
  last_stream_req_ref: { current: LastStreamRequestState | null }
  pending_first_queued_ms_ref: { current: number }
  pending_result_ref: { current: LayoutResultMessage | null }
  pick_base_gen_ref: { current: number }
  pick_base_ref: { current: WorkerPickBase | undefined }
  prewarmed_key_ref: { current: string }
  viewport_active_sent_ref: { current: boolean }
}


/**
 * Resets all main-thread refs mirroring worker-internal state so a newly spawned or cache-cleared
 * Web Worker (e.g. after Vite HMR / Fast Refresh or backend rebuild) is re-hydrated with borders,
 * wire data, viewport streams, and layout parameters without losing the previously painted frame.
 *
 * @param {StadesterWorkerMirrorRefs} arg0_refs
 *
 * @returns {void}
 */
export function resetStadesterWorkerRefs (arg0_refs: StadesterWorkerMirrorRefs): void {
  //Convert from parameters
  let refs = arg0_refs

  //Function body
  refs.borders_version_ref.current++
  refs.data_version_ref.current++
  refs.force_next_emit_ref.current = true
  refs.has_worker_data_ref.current = false
  refs.last_borders_sig_ref.current = ''
  refs.last_committed_labels_sig_ref.current = ''
  refs.last_dispatched_borders_ver_ref.current = -1
  refs.last_dispatched_cities_ref.current = null
  refs.last_dispatched_data_ver_ref.current = -1
  refs.last_dispatched_opts_key_ref.current = ''
  refs.last_dispatched_view_key_ref.current = ''
  refs.last_dispatched_wire_ref.current = null
  refs.last_sent_bin_key_ref.current = ''
  refs.last_sent_borders_ref.current = undefined
  refs.last_sent_cities_ref.current = []
  refs.last_sent_dataset_ref.current = ''
  refs.last_sent_enabled_ref.current = false
  refs.last_sent_include_aliases_ref.current = false
  refs.last_sent_wire_buf_ref.current = null
  refs.last_stream_req_ref.current = null
  refs.pending_first_queued_ms_ref.current = 0
  refs.pending_result_ref.current = null
  refs.pick_base_gen_ref.current = -1
  refs.pick_base_ref.current = undefined
  refs.prewarmed_key_ref.current = ''
  refs.viewport_active_sent_ref.current = false
}


/**
 * Updates cached viewport stream exhaustion and world-prewarm state upon receiving a completed stream layout frame.
 *
 * @param {LayoutResultMessage} arg0_msg
 * @param {LastStreamRequestState | null} arg1_last_stream_req
 * @param {string} arg2_dataset
 * @param {number} arg3_min_pop
 * @param {boolean} arg4_include_aliases
 *
 * @returns {string | null} Updated prewarm key if the stream exhausted the full world, otherwise `null`
 */
export function updateStreamCompletionState (
  arg0_msg: LayoutResultMessage,
  arg1_last_stream_req: LastStreamRequestState | null,
  arg2_dataset: string,
  arg3_min_pop: number,
  arg4_include_aliases: boolean
): string | null {
  //Convert from parameters
  let msg = arg0_msg
  let last_stream_req = arg1_last_stream_req
  let dataset = arg2_dataset
  let min_pop = arg3_min_pop
  let include_aliases = arg4_include_aliases

  //Guard clauses
  if (
    !msg.isFromStream ||
    !msg.streamComplete ||
    !last_stream_req ||
    last_stream_req.stream_id !== msg.streamId
  ) {
    return null
  }

  //Function body
  let req_max = msg.streamRequestedMax || 0
  let res_cnt = msg.streamResultCount || 0
  if (req_max === 0 || res_cnt < req_max)
    last_stream_req.exhausted = true
  if (msg.streamWorldExhausted) {
    last_stream_req.bbox = null
    last_stream_req.exhausted = true
    last_stream_req.requested_max = 0

    //Return statement
    return buildStadesterPrewarmKey(
      dataset,
      msg.renderedDateKey ?? String(msg.renderedYear),
      min_pop,
      include_aliases
    )
  }

  //Return statement
  return null
}
