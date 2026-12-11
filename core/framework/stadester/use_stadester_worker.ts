import { startTransition, useEffect, useRef, useState } from 'react'
import { CLIENT_STADESTER_SCALING } from '../../../common/optimisation/stadester_scaling_client.ts'
import { STADESTER_CONFIG } from '@common'
import { CityPoint, ProjectionType, StadesterConfig } from '@framework/geopng/types.ts'
import { computeViewportFetchBudget } from './stadester_screenspace_cull.ts'
import { resolveDefaultStadesterDataset } from './stadester_versions.ts'
import {
  computeBordersContextSignature,
  extractCompactBorderFeatures,
  isGeoBBoxContained,
} from './stadester_wire_decoder.ts'
import type {
  WorkerBinaryAttributes,
  WorkerInMessage,
  WorkerOutMessage,
  WorkerPickBase,
  WorkerPickTable,
  WorkerPlacedLabel,
  WorkerProcessedPoint,
} from './stadester.worker.ts'

export interface UseStadesterWorkerParams {
  bordersData?: { binary?: any; date?: any; features?: any[]; year?: number } | null
  cities: CityPoint[]
  config?: StadesterConfig
  enableViewportStreaming?: boolean
  hoveredRegion?: string | null
  isInteractingRef?: React.MutableRefObject<boolean>
  isPlaying?: boolean
  projection: ProjectionType
  selectedCityKey?: string | null
  viewState: any
  wireBuffer?: ArrayBuffer | null
  wireMeta?: { dataset: string; maxCities: number; minPop: number; year: number } | null
  year: number
}

export interface UseStadesterWorkerResult {
  binaryAttributes?: WorkerBinaryAttributes
  isCalculating: boolean
  labels: WorkerPlacedLabel[]
  pickTable?: WorkerPickTable
  points: WorkerProcessedPoint[]
  reconciledInWorker: boolean
  selectedCityPoint?: WorkerProcessedPoint | null
  visibleCount?: number
}

interface LastStreamRequestState {
  base_meta_key: string
  bbox: [number, number, number, number] | null
  exact_area: number
  exhausted: boolean
  requested_max: number
  stream_id: number
}

/**
 * Hook to asynchronously compute settlement viewport streaming, capital reconciliation,
 * projection, zoom heuristics, and label collisions via Web Worker with rAF-paced commits.
 *
 * @param {UseStadesterWorkerParams} arg0_options
 *
 * @returns {UseStadesterWorkerResult}
 */
export function useStadesterWorker (arg0_options: UseStadesterWorkerParams): UseStadesterWorkerResult {
  //Convert from parameters
  let options = arg0_options
  let borders_data = options.bordersData
  let cities = options.cities
  let config = options.config
  let enable_viewport_streaming = Boolean(options.enableViewportStreaming)
  let hovered_region = options.hoveredRegion || null
  let is_interacting_ref = options.isInteractingRef
  let is_playing = Boolean(options.isPlaying)
  let projection = options.projection
  let selected_city_key = options.selectedCityKey || null
  let view_state = options.viewState
  let wire_buffer = options.wireBuffer || null
  let wire_meta = options.wireMeta || null
  let year = options.year

  //Declare local instance variables
  let [binary_attributes, set_binary_attributes] = useState<WorkerBinaryAttributes | undefined>(undefined)
  let borders_version_ref = useRef<number>(0)
  let debounce_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let defer_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let [is_calculating, set_is_calculating] = useState<boolean>(false)
  let is_firefox = typeof navigator !== 'undefined' && /firefox|fxios/i.test(navigator.userAgent)
  let [labels, set_labels] = useState<WorkerPlacedLabel[]>([])
  let last_borders_sig_ref = useRef<string>('')
  let last_dispatch_ms_ref = useRef<number>(0)
  let last_dispatched_borders_ver_ref = useRef<number>(-1)
  let last_dispatched_cities_ref = useRef<CityPoint[] | null>(null)
  let last_dispatched_opts_key_ref = useRef<string>('')
  let last_dispatched_view_key_ref = useRef<string>('')
  let last_dispatched_wire_ref = useRef<ArrayBuffer | null>(null)
  let last_dispatched_year_ref = useRef<number>(Math.round(year || 1950))
  let force_next_emit_ref = useRef<boolean>(true)
  let last_projection_ref = useRef<ProjectionType>(projection)
  let last_sent_bin_key_ref = useRef<string>('')
  let last_sent_borders_ref = useRef<any>(undefined)
  let last_sent_cities_ref = useRef<CityPoint[]>([])
  let last_sent_dataset_ref = useRef<string>('')
  let last_sent_enabled_ref = useRef<boolean>(false)
  let last_sent_max_cities_ref = useRef<number>(4000)
  let last_sent_min_pop_ref = useRef<number>(0.01)
  let last_sent_wire_buf_ref = useRef<ArrayBuffer | null>(null)
  let last_sent_year_ref = useRef<number>(Math.round(year || 1950))
  let last_stream_req_ref = useRef<LastStreamRequestState | null>(null)
  let pending_first_queued_ms_ref = useRef<number>(0)
  let pending_raf_ref = useRef<number | null>(null)
  let pending_result_ref = useRef<(WorkerOutMessage & { type: 'LAYOUT_RESULT' }) | null>(null)
  let [pick_table, set_pick_table] = useState<WorkerPickTable | undefined>(undefined)
  let pick_base_gen_ref = useRef<number>(-1)
  let pick_base_ref = useRef<WorkerPickBase | undefined>(undefined)
  let [points, set_points] = useState<WorkerProcessedPoint[]>([])
  let [reconciled_in_worker, set_reconciled_in_worker] = useState<boolean>(false)
  let req_id_ref = useRef<number>(0)
  let [selected_city_point, set_selected_city_point] = useState<WorkerProcessedPoint | null | undefined>(null)
  let stream_debounce_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let stream_id_ref = useRef<number>(0)
  let viewport_active_sent_ref = useRef<boolean>(false)
  let [visible_count, set_visible_count] = useState<number | undefined>(undefined)
  let worker_ref = useRef<Worker | null>(null)

  //Function body
  let include_points_array = Boolean(is_firefox || hovered_region)

  //1. Initialise worker with rAF + startTransition commit pacing
  useEffect(() => {
    let worker: Worker | null = null

    let commitPendingResult = function (): void {
      pending_raf_ref.current = null
      let msg = pending_result_ref.current
      if (!msg)
        return

      //During active pan/zoom drags, defer non-critical background spatial stream GPU uploads briefly
      let defer_limit_ms = CLIENT_STADESTER_SCALING.worker_defer_during_interaction_ms
      if (
        msg.isFromStream &&
        is_interacting_ref?.current &&
        (performance.now() - pending_first_queued_ms_ref.current) < defer_limit_ms
      ) {
        if (defer_timer_ref.current === null) {
          defer_timer_ref.current = setTimeout(() => {
            defer_timer_ref.current = null
            if (pending_result_ref.current && pending_raf_ref.current === null)
              pending_raf_ref.current = requestAnimationFrame(commitPendingResult)
          }, 40)
        }
        return
      }

      pending_result_ref.current = null
      pending_first_queued_ms_ref.current = 0

      if (msg.projection && msg.projection !== last_projection_ref.current)
        return

      let applyUpdates = function (): void {
        if (msg.pointsChanged) {
          set_points(msg.points || [])
          set_binary_attributes(msg.binaryAttributes)
          let next_pick = msg.pickTable
          if (next_pick) {
            if (next_pick.pickBase) {
              pick_base_ref.current = next_pick.pickBase
              pick_base_gen_ref.current = next_pick.pickBaseGen ?? -1
              set_pick_table(next_pick)
            } else if (next_pick.pickBaseGen !== undefined && next_pick.pickBaseGen === pick_base_gen_ref.current && pick_base_ref.current) {
              set_pick_table({ ...next_pick, pickBase: pick_base_ref.current })
            } else {
              set_pick_table(next_pick)
            }
          } else {
            set_pick_table(undefined)
          }
        }
        if (msg.labelsChanged !== false && msg.labels !== undefined)
          set_labels(msg.labels)
        let next_sel = msg.selectedCityPoint ?? null
        set_selected_city_point((arg0_prev) => {
          if (arg0_prev === next_sel)
            return arg0_prev
          if (
            arg0_prev &&
            next_sel &&
            arg0_prev.key === next_sel.key &&
            arg0_prev.pixelRadius === next_sel.pixelRadius &&
            arg0_prev.position[0] === next_sel.position[0] &&
            arg0_prev.position[1] === next_sel.position[1]
          ) {
            return arg0_prev
          }
          return next_sel
        })
        set_reconciled_in_worker(Boolean(msg.reconciledInWorker))
        set_visible_count(msg.visibleCount)
        set_is_calculating(false)
      }

      if (msg.isFromStream)
        startTransition(applyUpdates)
      else
        applyUpdates()
    }

    try {
      worker = new Worker(new URL('./stadester.worker.ts', import.meta.url), {
        type: 'module',
      })

      worker.onmessage = (arg0_e: MessageEvent<WorkerOutMessage>) => {
        let msg = arg0_e.data
        if (!msg)
          return

        if (msg.type === 'LAYOUT_ERROR') {
          if (msg.reqId === req_id_ref.current) {
            console.error('[useStadesterWorker] Worker error:', msg.error)
            set_is_calculating(false)
          }
          return
        }

        if (msg.type === 'LAYOUT_RESULT') {
          if (
            msg.isFromStream &&
            msg.streamComplete &&
            last_stream_req_ref.current &&
            last_stream_req_ref.current.stream_id === msg.streamId
          ) {
            let req_max = msg.streamRequestedMax || 0
            let res_cnt = msg.streamResultCount || 0
            if (req_max === 0 || res_cnt < req_max)
              last_stream_req_ref.current.exhausted = true
          }

          let is_current_req = msg.reqId === req_id_ref.current
          let is_current_stream = Boolean(msg.isFromStream && msg.streamId === stream_id_ref.current)
          if (!is_current_req && !is_current_stream)
            return

          //Preserve pointsChanged and labelsChanged if an earlier unread frame updated them before a no-op frame
          let prev_pending = pending_result_ref.current
          if (prev_pending) {
            let merged_msg: WorkerOutMessage & { type: 'LAYOUT_RESULT' } = { ...msg }
            if (prev_pending.pointsChanged && !msg.pointsChanged) {
              merged_msg.binaryAttributes = prev_pending.binaryAttributes
              merged_msg.pickTable = prev_pending.pickTable
              merged_msg.points = prev_pending.points
              merged_msg.pointsChanged = true
            }
            if (prev_pending.labelsChanged !== false && msg.labelsChanged === false) {
              merged_msg.labels = prev_pending.labels
              merged_msg.labelsChanged = true
            }
            pending_result_ref.current = merged_msg
          } else {
            pending_result_ref.current = msg
          }

          if (pending_first_queued_ms_ref.current === 0)
            pending_first_queued_ms_ref.current = performance.now()

          if (pending_raf_ref.current === null)
            pending_raf_ref.current = requestAnimationFrame(commitPendingResult)
        }
      }

      worker_ref.current = worker
    } catch (arg0_err) {
      console.warn('[useStadesterWorker] Failed to initialise worker:', arg0_err)
    }

    return () => {
      if (debounce_timer_ref.current)
        clearTimeout(debounce_timer_ref.current)
      if (stream_debounce_ref.current)
        clearTimeout(stream_debounce_ref.current)
      if (defer_timer_ref.current)
        clearTimeout(defer_timer_ref.current)
      if (pending_raf_ref.current !== null)
        cancelAnimationFrame(pending_raf_ref.current)
      if (worker)
        worker.terminate()
      worker_ref.current = null
    }
  }, [is_interacting_ref])

  //2. Sync historical borders lookup context to worker once per year / border dataset update
  useEffect(() => {
    if (!worker_ref.current || !config?.enabled)
      return

    let rounded_year = Math.round(year || 1950)
    if (borders_data?.year !== undefined && Math.round(borders_data.year) !== rounded_year)
      return
    if (last_sent_borders_ref.current === borders_data)
      return

    let next_sig = computeBordersContextSignature(borders_data)
    if (next_sig === last_borders_sig_ref.current)
      return

    last_borders_sig_ref.current = next_sig
    last_sent_borders_ref.current = borders_data
    borders_version_ref.current++
    let compact_features = extractCompactBorderFeatures(borders_data)
    worker_ref.current.postMessage({
      contextSignature: next_sig,
      features: compact_features,
      type: 'SET_BORDERS_CONTEXT',
      year: rounded_year,
    } as WorkerInMessage)
  }, [borders_data, config?.enabled, year])

  //3. Update base dataset on year/dataset/config/wire/cities change
  useEffect(() => {
    if (!worker_ref.current)
      return

    let dataset = config?.dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
    let max_cities = (config?.maxCities !== undefined) ? config.maxCities : 4000
    let min_pop = (config?.minPop !== undefined) ? Math.max(0.01, config.minPop) : 0.01
    let rounded_year = Math.round(year || 1950)

    if (!config?.enabled) {
      last_sent_bin_key_ref.current = ''
      last_sent_cities_ref.current = []
      last_sent_dataset_ref.current = ''
      last_sent_enabled_ref.current = false
      last_sent_wire_buf_ref.current = null
      last_stream_req_ref.current = null
      viewport_active_sent_ref.current = false
      set_visible_count(undefined)
      worker_ref.current.postMessage({
        cities: [],
        dataset: '',
        maxCities: max_cities,
        minPop: min_pop,
        preserveBase: false,
        type: 'SET_DATA',
        year: 0,
      } as WorkerInMessage)
      return
    }

    let wire_matches = Boolean(
      wire_buffer &&
      wire_meta &&
      wire_meta.dataset === dataset &&
      wire_meta.year === rounded_year &&
      Math.abs(wire_meta.minPop - min_pop) < 1e-6
    )

    if (wire_matches && wire_buffer && wire_meta) {
      let bin_key = `${dataset}:${rounded_year}:${min_pop}:${wire_meta.maxCities}`
      let is_new_wire = wire_buffer !== last_sent_wire_buf_ref.current || !last_sent_enabled_ref.current
      if (is_new_wire) {
        if (rounded_year !== last_sent_year_ref.current || dataset !== last_sent_dataset_ref.current || min_pop !== last_sent_min_pop_ref.current) {
          last_stream_req_ref.current = null
          viewport_active_sent_ref.current = false
        }
        last_sent_wire_buf_ref.current = wire_buffer
        last_sent_bin_key_ref.current = bin_key
        last_sent_cities_ref.current = cities
        last_sent_dataset_ref.current = dataset
        last_sent_enabled_ref.current = true
        last_sent_max_cities_ref.current = max_cities
        last_sent_min_pop_ref.current = min_pop
        last_sent_year_ref.current = rounded_year

        let xfer_buf = wire_buffer.slice(0)
        worker_ref.current.postMessage({
          buffer: xfer_buf,
          dataset,
          maxCities: max_cities,
          minPop: min_pop,
          preserveBase: false,
          type: 'SET_DATA_BIN',
          year: rounded_year,
        } as WorkerInMessage, [xfer_buf])
        return
      }

      if (last_sent_bin_key_ref.current === bin_key) {
        last_sent_cities_ref.current = cities
        last_sent_max_cities_ref.current = max_cities
        return
      }
    }

    let prev = last_sent_cities_ref.current
    let cities_changed = cities !== prev
    let dataset_changed = dataset !== last_sent_dataset_ref.current
    let max_cities_changed = max_cities !== last_sent_max_cities_ref.current
    let min_pop_changed = min_pop !== last_sent_min_pop_ref.current
    let year_changed = rounded_year !== last_sent_year_ref.current

    let can_append = Boolean(
      last_sent_enabled_ref.current &&
      !year_changed &&
      !dataset_changed &&
      !min_pop_changed &&
      prev.length > 0 &&
      cities.length > prev.length &&
      cities[0]?.key === prev[0]?.key &&
      cities[prev.length - 1]?.key === prev[prev.length - 1]?.key
    )

    if (can_append) {
      let delta = cities.slice(prev.length)
      last_sent_cities_ref.current = cities
      worker_ref.current.postMessage({
        cities: delta as any,
        type: 'APPEND_DATA',
        year: rounded_year,
      } as WorkerInMessage)
      return
    }

    if (year_changed || dataset_changed || min_pop_changed) {
      last_stream_req_ref.current = null
      viewport_active_sent_ref.current = false
    }

    let send_cities: CityPoint[]
    let preserve_base = false

    if ((year_changed || dataset_changed || min_pop_changed) && !cities_changed) {
      //Avoid tagging old dataset/year cities under the new dataset while useStadesterCities fetches
      send_cities = []
      preserve_base = false
    } else if (!cities_changed && max_cities_changed && last_sent_enabled_ref.current) {
      send_cities = []
      preserve_base = true
    } else {
      send_cities = cities
      preserve_base = false
    }

    last_sent_cities_ref.current = cities
    last_sent_dataset_ref.current = dataset
    last_sent_enabled_ref.current = true
    last_sent_max_cities_ref.current = max_cities
    last_sent_min_pop_ref.current = min_pop
    last_sent_year_ref.current = rounded_year

    worker_ref.current.postMessage({
      cities: send_cities as any,
      dataset,
      maxCities: max_cities,
      minPop: min_pop,
      preserveBase: preserve_base,
      type: 'SET_DATA',
      year: rounded_year,
    } as WorkerInMessage)
  }, [cities, wire_buffer, wire_meta, year, config?.enabled, config?.dataset, config?.maxCities, config?.minPop])

  //4. Off-thread screenspace viewport streaming (and high-cap/All world streaming) inside the Web Worker
  useEffect(() => {
    if (!worker_ref.current)
      return

    let cancelStream = function (arg0_restore_base: boolean): void {
      if (stream_debounce_ref.current) {
        clearTimeout(stream_debounce_ref.current)
        stream_debounce_ref.current = null
      }
      if (viewport_active_sent_ref.current) {
        viewport_active_sent_ref.current = false
        last_stream_req_ref.current = null
        stream_id_ref.current++
        worker_ref.current?.postMessage({
          restoreBase: arg0_restore_base,
          type: 'CANCEL_VIEWPORT',
        } as WorkerInMessage)
      }
    }

    let max_cities = (config?.maxCities !== undefined) ? config.maxCities : 4000
    let window_w = (typeof window !== 'undefined') ? window.innerWidth : 1920
    let window_h = (typeof window !== 'undefined') ? window.innerHeight : 1080
    let budget = computeViewportFetchBudget(view_state, projection, window_w, window_h, max_cities)
    let is_zoomed_viewport = budget.isZoomedViewport
    let needs_world_worker_fetch = Boolean(!is_zoomed_viewport && (max_cities === 0 || max_cities > 4000))
    let is_viewport_active = Boolean(
      enable_viewport_streaming &&
      CLIENT_STADESTER_SCALING.enable_viewport_tiles &&
      config?.enabled &&
      !is_playing &&
      view_state &&
      (is_zoomed_viewport || needs_world_worker_fetch)
    )

    if (!is_viewport_active) {
      cancelStream(Boolean(config?.enabled))
      return
    }

    let dataset = config?.dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
    let include_aliases = Boolean(config?.display_options?.prefer_least_diacritics)
    let is_cartesian = projection === 'EqualEarth' || projection === 'Equirectangular'
    let min_pop = (config?.minPop !== undefined) ? Math.max(0.01, config.minPop) : 0.01
    let rounded_year = Math.round(year || 1950)
    let zoom = view_state?.zoom ?? (projection === 'Globe' ? 3 : 1.2)
    let norm_zoom = is_cartesian ? zoom - 1.2 : (projection === 'Globe' ? zoom - 1.65 : zoom)
    let prev_req = last_stream_req_ref.current

    if (is_zoomed_viewport) {
      let base_meta_key = `bbox:${dataset}:${rounded_year}:${min_pop}:${include_aliases ? 1 : 0}`
      let prev_covers_bbox = Boolean(
        prev_req &&
        prev_req.base_meta_key === base_meta_key &&
        prev_req.bbox !== null &&
        isGeoBBoxContained(budget.exactBbox, prev_req.bbox)
      )
      let prev_has_capacity = Boolean(
        prev_req && (
          prev_req.exhausted || (
            (prev_req.requested_max === 0 || (budget.serverMax > 0 && prev_req.requested_max >= budget.serverMax)) &&
            budget.exactArea >= prev_req.exact_area*0.55
          )
        )
      )

      if (prev_covers_bbox && prev_has_capacity)
        return

      if (stream_debounce_ref.current) {
        clearTimeout(stream_debounce_ref.current)
        stream_debounce_ref.current = null
      }

      let is_immediate_meta = !prev_req || prev_req.base_meta_key !== base_meta_key || prev_req.requested_max !== budget.serverMax
      let delay_ms = is_immediate_meta ? 16 : 100

      stream_debounce_ref.current = setTimeout(() => {
        stream_debounce_ref.current = null
        let next_stream_id = ++stream_id_ref.current
        last_stream_req_ref.current = {
          base_meta_key,
          bbox: budget.fetchBbox,
          exact_area: budget.exactArea,
          exhausted: false,
          requested_max: budget.serverMax,
          stream_id: next_stream_id,
        }
        viewport_active_sent_ref.current = true
        worker_ref.current?.postMessage({
          bbox: budget.fetchBbox,
          coalesceMs: CLIENT_STADESTER_SCALING.worker_chunk_coalesce_ms,
          dataset,
          exactArea: budget.exactArea,
          exactBbox: budget.exactBbox,
          includeAliases: include_aliases,
          maxCities: budget.serverMax,
          minPop: min_pop,
          normZoom: norm_zoom,
          streamId: next_stream_id,
          streamMinCitiesThreshold: CLIENT_STADESTER_SCALING.stream_min_cities_threshold,
          type: 'STREAM_VIEWPORT',
          viewportMaxCities: max_cities,
          year: rounded_year,
        } as WorkerInMessage)
      }, delay_ms)
    } else {
      let base_meta_key = `world:${dataset}:${rounded_year}:${min_pop}:${include_aliases ? 1 : 0}`
      if (
        prev_req &&
        prev_req.base_meta_key === base_meta_key &&
        prev_req.bbox === null &&
        (prev_req.exhausted || prev_req.requested_max === 0 || (max_cities > 0 && prev_req.requested_max >= max_cities))
      ) {
        return
      }

      if (stream_debounce_ref.current) {
        clearTimeout(stream_debounce_ref.current)
        stream_debounce_ref.current = null
      }

      stream_debounce_ref.current = setTimeout(() => {
        stream_debounce_ref.current = null
        let next_stream_id = ++stream_id_ref.current
        last_stream_req_ref.current = {
          base_meta_key,
          bbox: null,
          exact_area: budget.exactArea,
          exhausted: false,
          requested_max: max_cities,
          stream_id: next_stream_id,
        }
        viewport_active_sent_ref.current = true
        worker_ref.current?.postMessage({
          coalesceMs: CLIENT_STADESTER_SCALING.worker_chunk_coalesce_ms,
          dataset,
          exactArea: budget.exactArea,
          includeAliases: include_aliases,
          maxCities: max_cities,
          minPop: min_pop,
          normZoom: norm_zoom,
          streamId: next_stream_id,
          streamMinCitiesThreshold: CLIENT_STADESTER_SCALING.stream_min_cities_threshold,
          type: 'STREAM_VIEWPORT',
          viewportMaxCities: max_cities,
          year: rounded_year,
        } as WorkerInMessage)
      }, 16)
    }

    return () => {
      if (stream_debounce_ref.current) {
        clearTimeout(stream_debounce_ref.current)
        stream_debounce_ref.current = null
      }
    }
  }, [
    config?.dataset,
    config?.display_options?.prefer_least_diacritics,
    config?.enabled,
    config?.maxCities,
    config?.minPop,
    enable_viewport_streaming,
    is_playing,
    projection,
    view_state,
    year,
  ])

  //5. Dispatch layout computation on camera/viewport/style/border changes
  useEffect(() => {
    if (last_projection_ref.current !== projection) {
      last_projection_ref.current = projection
      last_dispatched_view_key_ref.current = ''
      force_next_emit_ref.current = true
      pending_result_ref.current = null
      set_points([])
      set_labels([])
      set_binary_attributes(undefined)
      set_pick_table(undefined)
      set_selected_city_point(null)
      set_reconciled_in_worker(false)
    }

    if (!config?.enabled) {
      last_dispatched_view_key_ref.current = ''
      force_next_emit_ref.current = true
      pending_result_ref.current = null
      set_points([])
      set_labels([])
      set_binary_attributes(undefined)
      set_pick_table(undefined)
      set_selected_city_point(null)
      set_reconciled_in_worker(false)
      set_visible_count(undefined)
      set_is_calculating(false)
      last_dispatched_cities_ref.current = null
      return
    }

    if (!worker_ref.current)
      return

    let growth_palette = config.growthPalette || 'Rainbow'
    let max_cities = (config.maxCities !== undefined) ? config.maxCities : 4000
    let population_palette = config.populationPalette || 'Plasma'
    let region_palette = config.regionPalette || 'Default'
    let rounded_year = Math.round(year || 1950)
    let show_capitals = config.showCapitals !== false
    let window_h = (typeof window !== 'undefined') ? window.innerHeight : 1080
    let window_w = (typeof window !== 'undefined') ? window.innerWidth : 1920
    let view_key = view_state
      ? `${Math.round((view_state.longitude ?? 0)*10000)}:${Math.round((view_state.latitude ?? 0)*10000)}:${Math.round((view_state.zoom ?? 0)*10000)}:${Math.round((view_state.bearing ?? 0)*100)}:${Math.round((view_state.pitch ?? 0)*100)}:${Array.isArray(view_state.target) ? view_state.target.map((arg0_v: number) => Math.round((arg0_v || 0)*1000)).join(',') : ''}:${window_w}x${window_h}`
      : `null:${window_w}x${window_h}`
    let opts_key = JSON.stringify([
      config.bubbleSize ?? 1.0,
      config.colorMode || 'growth',
      config.dataset || '',
      config.display_options || null,
      growth_palette,
      population_palette,
      region_palette,
      config.halo !== false && !config.filled,
      config.heuristicCulling !== undefined ? Boolean(config.heuristicCulling) : true,
      config.labelCollision !== false,
      config.largeCityContrast ?? 1.0,
      max_cities,
      config.minPop ?? 0.01,
      config.opacity ?? 0.7,
      show_capitals,
      config.showLabels !== false,
      include_points_array,
      selected_city_key,
      projection,
    ])
    let is_non_view_change = Boolean(
      force_next_emit_ref.current ||
      last_dispatched_wire_ref.current !== wire_buffer ||
      last_dispatched_cities_ref.current !== cities ||
      last_dispatched_year_ref.current !== rounded_year ||
      last_dispatched_opts_key_ref.current !== opts_key ||
      last_dispatched_borders_ver_ref.current !== borders_version_ref.current
    )

    //Skip redundant worker dispatches when neither style/data nor actual numeric camera coordinates changed
    if (!is_non_view_change && view_key === last_dispatched_view_key_ref.current)
      return

    let current_req_id = ++req_id_ref.current

    let dispatchLayout = function (): void {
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
            target: Array.isArray(view_state.target) ? [...view_state.target] : undefined,
            zoom: view_state.zoom,
          }
        : null
      let should_force_emit = force_next_emit_ref.current

      force_next_emit_ref.current = false
      last_dispatch_ms_ref.current = performance.now()
      last_dispatched_borders_ver_ref.current = borders_version_ref.current
      last_dispatched_cities_ref.current = cities
      last_dispatched_wire_ref.current = wire_buffer
      last_dispatched_year_ref.current = rounded_year
      last_dispatched_opts_key_ref.current = opts_key
      last_dispatched_view_key_ref.current = view_key
      if (is_non_view_change)
        set_is_calculating(true)

      worker_ref.current?.postMessage({
        bubbleSize: config.bubbleSize ?? 1.0,
        colorMode: config.colorMode || 'growth',
        displayOptions: serialisable_display_options,
        forceEmit: should_force_emit,
        growthPalette: growth_palette,
        heuristicCulling: (config.heuristicCulling !== undefined)
          ? Boolean(config.heuristicCulling)
          : true,
        includePointsArray: include_points_array,
        isHalo: config.halo !== false && !config.filled,
        isMobile: Boolean(window_w < 768),
        labelCollision: config.labelCollision !== false,
        largeCityContrast: config.largeCityContrast ?? 1.0,
        maxCities: max_cities,
        opacity: (config.opacity !== undefined) ? config.opacity : 0.7,
        populationPalette: population_palette,
        projection,
        regionPalette: region_palette,
        reqId: current_req_id,
        selectedCityKey: selected_city_key,
        showCapitals: show_capitals,
        showLabels: config.showLabels !== false,
        type: 'LAYOUT_VIEWPORT',
        viewState: serialisable_view_state,
        windowH: window_h,
        windowW: window_w,
      } as WorkerInMessage)
    }

    if (debounce_timer_ref.current) {
      clearTimeout(debounce_timer_ref.current)
      debounce_timer_ref.current = null
    }

    if (is_non_view_change) {
      dispatchLayout()
    } else {
      let elapsed_ms = performance.now() - last_dispatch_ms_ref.current
      if (elapsed_ms >= 48) {
        dispatchLayout()
      } else {
        debounce_timer_ref.current = setTimeout(() => {
          debounce_timer_ref.current = null
          dispatchLayout()
        }, Math.max(4, Math.ceil(48 - elapsed_ms)))
      }
    }

    return () => {
      if (debounce_timer_ref.current) {
        clearTimeout(debounce_timer_ref.current)
        debounce_timer_ref.current = null
      }
    }
  }, [
    borders_data,
    cities,
    wire_buffer,
    year,
    config?.enabled,
    config?.bubbleSize,
    config?.colorMode,
    config?.dataset,
    config?.display_options,
    config?.growthPalette,
    config?.halo,
    config?.heuristicCulling,
    config?.filled,
    config?.labelCollision,
    config?.largeCityContrast,
    config?.maxCities,
    config?.minPop,
    config?.opacity,
    config?.populationPalette,
    config?.regionPalette,
    config?.showCapitals,
    config?.showLabels,
    include_points_array,
    selected_city_key,
    projection,
    view_state,
  ])

  //Return statement
  return {
    binaryAttributes: binary_attributes,
    isCalculating: is_calculating,
    labels,
    pickTable: pick_table,
    points,
    reconciledInWorker: reconciled_in_worker,
    selectedCityPoint: selected_city_point,
    visibleCount: visible_count,
  }
}
