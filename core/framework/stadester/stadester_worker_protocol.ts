import type { StadesterDisplayOptions } from '../geopng/types.ts'
import type { ColumnarCapitalReconciliationResult } from './stadester_columnar_reconcile.ts'
import {
  getBBoxLonSpan,
  parseBinaryCitiesWireColumnar,
  scaleGeoBBox,
  snapGeoBBoxToGrid,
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
import type {
  ColumnarSpatialGrid,
  WorkerBinaryAttributes,
  WorkerCityInput,
  WorkerPickBase,
  WorkerPickTable,
  WorkerPlacedLabel,
  WorkerProcessedPoint,
} from './stadester_worker_columnar.ts'
import {
  runColumnarViewportLayout,
  type ColumnarLayoutRequest,
} from './stadester_worker_layout.ts'

export interface ActiveViewportMeta {
  dataset: string
  date_key: string
  exhausted: boolean
  is_complete: boolean
  is_world: boolean
  max_cities: number
  min_pop: number
  requested_max: number
  year: number
}

export interface LastGpuPointsState {
  all_slice_packed: boolean
  bleed_bbox: [number, number, number, number]
  is_world_unfiltered: boolean
  max_cities: number
  packed_exhaustive: boolean
  style_sig: string
  total_count: number
  visible_count: number
}

export interface TimelineLayoutTemplate {
  bubbleSize: number
  colorMode: 'growth' | 'population' | 'region' | 'continent'
  displayOptions?: StadesterDisplayOptions
  excludedRegions?: string[]
  growthPalette: string
  heuristicCulling?: boolean
  includePointsArray?: boolean
  isMobile?: boolean
  labelAlignment?: 'left' | 'center' | 'right'
  labelCollision: boolean
  labelCountryRatio?: number
  labelCullStrength?: number
  labelFontSize?: number
  labelForceMiddle?: boolean
  labelHalo?: boolean
  largeCityContrast?: number
  opacity?: number
  populationPalette?: string
  projection: string
  regionPalette?: string
  selectedCityKey?: string | null
  selectedRegions?: string[]
  showCapitals?: boolean
  showLabels: boolean
  showNationalLabels?: boolean
  viewState: any
  windowH: number
  windowW: number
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
      type: 'CANCEL_TIMELINE_PACK'
    }
  | {
      priorityYear: number
      type: 'UPDATE_TIMELINE_PRIORITY_YEAR'
    }
  | {
      bbox?: [number, number, number, number]
      borderDataset?: string
      cacheVersion?: string
      dataset: string
      includeAliases?: boolean
      layoutTemplate: TimelineLayoutTemplate
      maxCities: number
      minPop: number
      styleViewKey: string
      targetYear: number
      type: 'LIVE_DIRECT_SYNC'
      viewportMaxCities?: number
    }
  | {
      bbox?: [number, number, number, number]
      borderDataset?: string
      cacheVersion?: string
      dataset: string
      endYear: number
      includeAliases?: boolean
      isPlaying?: boolean
      layoutTemplate: TimelineLayoutTemplate
      maxCities: number
      minPop: number
      packKey: string
      priorityYear?: number
      startYear: number
      step?: number
      styleViewKey: string
      type: 'LOAD_TIMELINE_PACK'
      viewportMaxCities?: number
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
      cacheVersion?: string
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
      cacheVersion?: string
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
      bbox?: [number, number, number, number]
      cacheVersion?: string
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
      excludedRegions?: string[]
      expectViewportStream?: boolean
      expectWorldStream?: boolean
      forceEmit?: boolean
      growthPalette: string
      heuristicCulling?: boolean
      includePointsArray?: boolean
      isHalo: boolean
      isMobile?: boolean
      isPlaying?: boolean
      knownLabelsSig?: string
      knownPickBaseGen?: number
      labelAlignment?: 'left' | 'center' | 'right'
      labelCollision: boolean
      labelCountryRatio?: number
      labelCullStrength?: number
      labelFontSize?: number
      labelForceMiddle?: boolean
      labelHalo?: boolean
      largeCityContrast?: number
      maxCities?: number
      minPop?: number
      opacity?: number
      populationPalette?: string
      projection: string
      regionPalette?: string
      reqId: number
      selectedCityKey?: string | null
      selectedRegions?: string[]
      showCapitals?: boolean
      showLabels: boolean
      showNationalLabels?: boolean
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
      labelsSig?: string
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
  | {
      frames: Array<{
        binaryAttributes: WorkerBinaryAttributes
        labels: WorkerPlacedLabel[]
        renderedMaxCities: number
        renderedYear: number
        visibleCount: number
      }>
      isFinal: boolean
      packKey: string
      projection: string
      styleViewKey: string
      type: 'TIMELINE_FRAMES_BATCH'
    }
  | {
      error: string
      packKey: string
      type: 'TIMELINE_PACK_ERROR'
    }

export let EMPTY_GRID: ColumnarSpatialGrid = {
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

export let EMPTY_RECONCILED: ColumnarCapitalReconciliationResult = {
  cap_color_by_idx: new Map(),
  cap_name_by_idx: new Map(),
  cap_state_id_by_idx: new Map(),
  is_capital: new Uint8Array(0),
}


/**
 * Builds `/api/stadester/cities` query parameters for prewarm, prefetch, and streamed viewport fetches.
 *
 * @param {object} arg0_opts
 *
 * @returns {URLSearchParams}
 */
export function buildCitiesQueryParams (arg0_opts: {
  bbox?: [number, number, number, number]
  borderDataset?: string
  cacheVersion?: string
  dataset: string
  day?: number
  includeAliases?: boolean
  maxCities: number
  minPop: number
  month?: number
  stream?: boolean
  year: number
}): URLSearchParams {
  let opts = arg0_opts
  let url_params = new URLSearchParams({
    dataset: opts.dataset,
    format: 'bin',
    maxCities: String(opts.maxCities),
    minPop: String(opts.minPop),
    year: String(opts.year),
  })
  if (opts.borderDataset && opts.borderDataset !== 'defacto_borders')
    url_params.set('borderDataset', opts.borderDataset)
  if (opts.month !== undefined)
    url_params.set('month', String(opts.month))
  if (opts.day !== undefined)
    url_params.set('day', String(opts.day))
  if (opts.includeAliases)
    url_params.set('includeAliases', '1')
  if (opts.bbox)
    url_params.set('bbox', opts.bbox.join(','))
  if (opts.stream)
    url_params.set('stream', '1')
  if (opts.cacheVersion)
    url_params.set('v', opts.cacheVersion)

  //Return statement
  return url_params
}


/**
 * Reads a single-packet or length-prefixed `X-Stadwire-Stream` HTTP response, decoding each frame into a
 * `StadesterColumnarSlice` and invoking `arg3_on_flush` progressively while honouring cancellation.
 *
 * @param {Response} arg0_res
 * @param {() => boolean} arg1_is_aborted
 * @param {{ coalesce_ms: number; is_playing: boolean }} arg2_opts
 * @param {(arg0_all_chunks: StadesterColumnarSlice[], arg1_is_complete: boolean) => void} arg3_on_flush
 *
 * @returns {Promise<void>}
 */
export async function readBinaryCitiesStreamResponse (
  arg0_res: Response,
  arg1_is_aborted: () => boolean,
  arg2_opts: { coalesce_ms: number; is_playing: boolean },
  arg3_on_flush: (arg0_all_chunks: StadesterColumnarSlice[], arg1_is_complete: boolean) => void
): Promise<void> {
  let coalesce_ms = arg2_opts.coalesce_ms
  let is_aborted = arg1_is_aborted
  let is_playing = arg2_opts.is_playing
  let on_flush = arg3_on_flush
  let res = arg0_res

  let fetched_chunks: StadesterColumnarSlice[] = []
  let pending_count = 0
  let last_flush_ms = performance.now()
  let has_emitted_first = false

  let is_stream_resp = res.headers.get('X-Stadwire-Stream') === '1'
  if (!is_stream_resp || !res.body) {
    let ab = await res.arrayBuffer()
    if (is_aborted())
      return
    let parsed_single = parseBinaryCitiesWireColumnar(ab)
    if (parsed_single)
      fetched_chunks.push(parsed_single)
    on_flush(fetched_chunks, true)
    return
  }

  let reader = res.body.getReader()
  let acc: Uint8Array = new Uint8Array(0)

  for (;;) {
    let read_res = await reader.read()
    if (is_aborted()) {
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
          pending_count++
        }
        cursor += 4 + frame_len
      }
      if (cursor > 0)
        acc = cursor < acc.byteLength ? acc.slice(cursor) : new Uint8Array(0)

      let now_ms = performance.now()
      if (!is_playing && pending_count > 0 && (!has_emitted_first || (now_ms - last_flush_ms) >= coalesce_ms)) {
        pending_count = 0
        on_flush(fetched_chunks, Boolean(read_res.done))
        has_emitted_first = true
        last_flush_ms = performance.now()
      }
    }
    if (read_res.done) {
      on_flush(fetched_chunks, true)
      break
    }
  }
}


/**
 * Fetches and caches a speculative viewport tile in the background without touching active layout state.
 *
 * @param {Extract<WorkerInMessage, { type: 'PREFETCH_VIEWPORT' }>} arg0_msg
 * @param {Map<string, WorkerViewportCacheEntry>} arg1_cache
 * @param {Set<string>} arg2_in_flight
 *
 * @returns {void}
 */
export function runPrefetchViewport (
  arg0_msg: Extract<WorkerInMessage, { type: 'PREFETCH_VIEWPORT' }>,
  arg1_cache: Map<string, WorkerViewportCacheEntry>,
  arg2_in_flight: Set<string>
): void {
  let cache = arg1_cache
  let in_flight = arg2_in_flight
  let msg = arg0_msg

  if (msg.maxCities === 0 || msg.maxCities > 20000 || in_flight.size >= 2)
    return

  let viewport_max_cities = resolveViewportMaxCities(msg.viewportMaxCities, msg.maxCities)
  let meta_key = `${msg.dataset}:${msg.year}:${msg.month ?? 1}:${msg.day ?? 1}:${msg.minPop}:${msg.includeAliases ? 1 : 0}`
  let snapped_bbox = msg.bbox
    ? snapGeoBBoxToGrid(msg.bbox, getBBoxLonSpan(msg.bbox[0], msg.bbox[2]))
    : undefined
  let cache_bbox = snapped_bbox ? scaleGeoBBox(snapped_bbox, 1.0) : null
  let exact_cache_key = `${meta_key}:${cache_bbox ? cache_bbox.join(',') : 'world'}:${msg.maxCities}`
  if (
    in_flight.has(exact_cache_key) ||
    findMatchingViewportCacheEntry(cache, meta_key, msg.exactBbox || msg.bbox, msg.maxCities, viewport_max_cities)
  ) {
    return
  }

  let raw_area = msg.exactBbox
    ? Math.max(1e-6, (msg.exactBbox[3] - msg.exactBbox[1])*getBBoxLonSpan(msg.exactBbox[0], msg.exactBbox[2]))
    : (msg.exactArea || (360*180))
  let url_params = buildCitiesQueryParams({
    bbox: snapped_bbox,
    cacheVersion: msg.cacheVersion,
    dataset: msg.dataset,
    day: msg.day,
    includeAliases: msg.includeAliases,
    maxCities: msg.maxCities,
    minPop: msg.minPop,
    month: msg.month,
    year: msg.year,
  })

  in_flight.add(exact_cache_key)
  fetch(`/api/stadester/cities?${url_params.toString()}`, { cache: 'no-cache' })
    .then((arg0_res) => (arg0_res.ok ? arg0_res.arrayBuffer() : null))
    .then((arg0_ab) => {
      if (!arg0_ab)
        return
      let parsed = parseBinaryCitiesWireColumnar(arg0_ab)
      if (!parsed)
        return
      let is_exhausted = parsed.count > 0 && parsed.count < msg.maxCities
      saveViewportCacheEntry(cache, exact_cache_key, {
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
      in_flight.delete(exact_cache_key)
    })
}


/**
 * Runs silent TurboFan JIT warmup passes on macro and fine viewport paths while the worker is idle during prewarm.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {ColumnarCapitalReconciliationResult} arg1_rec
 * @param {ColumnarSpatialGrid} arg2_grid
 * @param {Extract<WorkerInMessage, { type: 'LAYOUT_VIEWPORT' }>} arg3_last_msg
 * @param {number} arg4_year
 *
 * @returns {void}
 */
export function runPrewarmJitPasses (
  arg0_slice: StadesterColumnarSlice,
  arg1_rec: ColumnarCapitalReconciliationResult,
  arg2_grid: ColumnarSpatialGrid,
  arg3_last_msg: Extract<WorkerInMessage, { type: 'LAYOUT_VIEWPORT' }>,
  arg4_year: number
): void {
  let last_msg = arg3_last_msg
  let warm_req: ColumnarLayoutRequest = {
    bubbleSize: last_msg.bubbleSize ?? 0.4,
    colorMode: last_msg.colorMode ?? 'growth',
    displayOptions: last_msg.displayOptions,
    forceEmit: false,
    globeViewport: null,
    growthPalette: last_msg.growthPalette ?? 'Rainbow',
    heuristicCulling: last_msg.heuristicCulling !== false,
    includePointsArray: false,
    isMobile: Boolean(last_msg.isMobile),
    labelAlignment: last_msg.labelAlignment ?? 'left',
    labelCollision: last_msg.labelCollision !== false,
    labelCountryRatio: last_msg.labelCountryRatio ?? 0.75,
    labelCullStrength: last_msg.labelCullStrength ?? (last_msg.heuristicCulling === false ? 0 : 1.0),
    labelFontSize: last_msg.labelFontSize ?? 1.0,
    labelForceMiddle: last_msg.labelForceMiddle !== false,
    labelHalo: Boolean(last_msg.labelHalo),
    largeCityContrast: last_msg.largeCityContrast ?? 1.0,
    maxCities: (last_msg.maxCities && last_msg.maxCities > 0) ? last_msg.maxCities : 4000,
    opacity: last_msg.opacity ?? 0.7,
    populationPalette: last_msg.populationPalette ?? 'Plasma',
    projection: 'Mercator',
    regionPalette: last_msg.regionPalette ?? 'Default',
    selectedCityKey: null,
    showCapitals: last_msg.showCapitals !== false,
    showLabels: last_msg.showLabels !== false,
    showNationalLabels: Boolean(last_msg.showNationalLabels),
    viewState: { bearing: 0, latitude: 48.5, longitude: 10, pitch: 0, zoom: 4.5 },
    windowH: last_msg.windowH || 900,
    windowW: last_msg.windowW || 1440,
  }
  for (let i = 0; i < 8; i++) {
    warm_req.viewState = { bearing: 0, latitude: 48.5, longitude: 10, pitch: 0, zoom: 4.5 }
    runColumnarViewportLayout(arg0_slice, arg1_rec, arg2_grid, warm_req, parseHexColorToRgba, { current_year: arg4_year }, { omitPickBase: true, pickBaseGen: 0 })
    warm_req.viewState = { bearing: 0, latitude: 50.5, longitude: 9.5, pitch: 0, zoom: 6.2 }
    runColumnarViewportLayout(arg0_slice, arg1_rec, arg2_grid, warm_req, parseHexColorToRgba, { current_year: arg4_year }, { omitPickBase: true, pickBaseGen: 0 })
  }
}


/**
 * Converts a `LAYOUT_VIEWPORT` worker message into a normalised `ColumnarLayoutRequest`.
 *
 * @param {Extract<WorkerInMessage, { type: 'LAYOUT_VIEWPORT' }>} arg0_msg
 * @param {any} arg1_globe_viewport
 * @param {number} arg2_window_w
 * @param {number} arg3_window_h
 *
 * @returns {ColumnarLayoutRequest}
 */
export function buildColumnarLayoutRequest (
  arg0_msg: Extract<WorkerInMessage, { type: 'LAYOUT_VIEWPORT' }>,
  arg1_globe_viewport: any,
  arg2_window_w: number,
  arg3_window_h: number
): ColumnarLayoutRequest {
  //Convert from parameters
  let globe_viewport = arg1_globe_viewport
  let msg = arg0_msg
  let window_h = arg3_window_h
  let window_w = arg2_window_w

  //Declare local instance variables
  let max_cities_val = msg.maxCities !== undefined ? msg.maxCities : 4000
  let bleed_scale = max_cities_val <= 0 ? 1.50 : 1.08

  //Return statement
  return {
    bleedScale: bleed_scale,
    bubbleSize: msg.bubbleSize ?? 1.0,
    colorMode: msg.colorMode || 'growth',
    displayOptions: msg.displayOptions,
    excludedRegions: Array.isArray(msg.excludedRegions) && msg.excludedRegions.length > 0 ? msg.excludedRegions : undefined,
    forceEmit: Boolean(msg.forceEmit),
    globeViewport: globe_viewport,
    growthPalette: msg.growthPalette || 'Rainbow',
    heuristicCulling: msg.heuristicCulling !== undefined ? Boolean(msg.heuristicCulling) : true,
    includePointsArray: Boolean(msg.includePointsArray),
    isMobile: Boolean(msg.isMobile),
    labelAlignment: msg.labelAlignment ?? 'left',
    labelCollision: msg.labelCollision !== false,
    labelCountryRatio: msg.labelCountryRatio ?? 0.75,
    labelCullStrength: msg.labelCullStrength ?? (msg.heuristicCulling === false ? 0 : 1.0),
    labelFontSize: msg.labelFontSize ?? 1.0,
    labelForceMiddle: msg.labelForceMiddle !== false,
    labelHalo: Boolean(msg.labelHalo),
    largeCityContrast: msg.largeCityContrast ?? 1.0,
    maxCities: max_cities_val,
    opacity: msg.opacity !== undefined ? msg.opacity : 0.7,
    populationPalette: msg.populationPalette || 'Plasma',
    projection: msg.projection,
    regionPalette: msg.regionPalette || 'Default',
    selectedCityKey: msg.selectedCityKey || null,
    selectedRegions: Array.isArray(msg.selectedRegions) && msg.selectedRegions.length > 0 ? msg.selectedRegions : undefined,
    showCapitals: msg.showCapitals !== false,
    showLabels: msg.showLabels !== false,
    showNationalLabels: Boolean(msg.showNationalLabels),
    viewState: msg.viewState || null,
    windowH: window_h,
    windowW: window_w,
  }
}
