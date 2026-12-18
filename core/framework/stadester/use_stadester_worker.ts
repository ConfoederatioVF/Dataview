import { startTransition, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CLIENT_STADESTER_SCALING } from '../../../common/optimisation/stadester_scaling_client.ts'
import { STADESTER_CONFIG } from '@common'
import { onStadesterUpdate } from '@framework/config/config_hot_reload.ts'
import { CityPoint, ProjectionType, StadesterConfig } from '@framework/geopng/types.ts'
import { computeViewportFetchBudget } from './stadester_screenspace_cull.ts'
import { computeUpcomingPlaybackYears, resolveStadesterDateQuery } from './stadester_utils.ts'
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
  playbackSpeed?: number
  projection: ProjectionType
  selectedCityKey?: string | null
  viewState: any
  wireBuffer?: ArrayBuffer | null
  wireMeta?: {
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
  isCalculating: boolean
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

interface LastStreamRequestState {
  base_meta_key: string
  bbox: [number, number, number, number] | null
  exact_area: number
  exhausted: boolean
  requested_max: number
  stream_id: number
}

let active_sync_view_dispatcher: ((arg0_projection: string, arg1_view_state: any) => void) | null = null


/**
 * Dispatches a viewport layout update synchronously to the Stadester Web Worker before React
 * begins re-rendering `MapViewer`, running worker culling/layout in parallel with React + Deck.gl.
 *
 * @param {string} arg0_projection
 * @param {any} arg1_view_state
 *
 * @returns {void}
 */
export function emitStadesterViewStateSync (arg0_projection: string, arg1_view_state: any): void {
  if (active_sync_view_dispatcher)
    active_sync_view_dispatcher(arg0_projection, arg1_view_state)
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
  let playback_speed = options.playbackSpeed ?? 1
  let projection = options.projection
  let selected_city_key = options.selectedCityKey || null
  let view_state = options.viewState
  let wire_buffer = options.wireBuffer || null
  let wire_meta = options.wireMeta || null
  let year = options.year

  let date_query = resolveStadesterDateQuery(year || 1950, is_playing, playback_speed)
  let effective_date_key = date_query.dateKey
  let effective_year = date_query.year

  //Declare local instance variables
  let [binary_attributes, set_binary_attributes] = useState<WorkerBinaryAttributes | undefined>(undefined)
  let borders_version_ref = useRef<number>(0)
  let data_version_ref = useRef<number>(0)
  let debounce_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let defer_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let [has_result, set_has_result] = useState<boolean>(false)
  let [is_calculating, set_is_calculating] = useState<boolean>(false)
  let [is_stream_pending, set_is_stream_pending] = useState<boolean>(false)
  let is_firefox = typeof navigator !== 'undefined' && /firefox|fxios/i.test(navigator.userAgent)
  let [labels, set_labels] = useState<WorkerPlacedLabel[]>([])
  let last_borders_sig_ref = useRef<string>('')
  let last_committed_req_id_ref = useRef<number>(0)
  let last_dispatch_ms_ref = useRef<number>(0)
  let last_dispatched_borders_ver_ref = useRef<number>(-1)
  let last_dispatched_cities_ref = useRef<CityPoint[] | null>(null)
  let last_dispatched_data_ver_ref = useRef<number>(-1)
  let last_dispatched_date_key_ref = useRef<string>('')
  let last_dispatched_opts_key_ref = useRef<string>('')
  let last_dispatched_view_key_ref = useRef<string>('')
  let last_dispatched_wire_ref = useRef<ArrayBuffer | null>(null)
  let last_dispatched_year_ref = useRef<number>(effective_year)
  let force_next_emit_ref = useRef<boolean>(true)
  let last_projection_ref = useRef<ProjectionType>(projection)
  let last_sent_bin_key_ref = useRef<string>('')
  let last_sent_borders_ref = useRef<any>(undefined)
  let last_sent_cities_ref = useRef<CityPoint[]>([])
  let last_sent_dataset_ref = useRef<string>('')
  let last_sent_enabled_ref = useRef<boolean>(false)
  let last_sent_include_aliases_ref = useRef<boolean>(false)
  let last_sent_max_cities_ref = useRef<number>(4000)
  let last_sent_min_pop_ref = useRef<number>(0.01)
  let last_sent_wire_buf_ref = useRef<ArrayBuffer | null>(null)
  let last_sent_year_ref = useRef<number>(effective_year)
  let last_stream_req_ref = useRef<LastStreamRequestState | null>(null)
  let min_accepted_req_id_ref = useRef<number>(0)
  let pending_first_queued_ms_ref = useRef<number>(0)
  let pending_microtask_ref = useRef<boolean>(false)
  let pending_raf_ref = useRef<number | null>(null)
  let pending_result_ref = useRef<(WorkerOutMessage & { type: 'LAYOUT_RESULT' }) | null>(null)
  let [pick_table, set_pick_table] = useState<WorkerPickTable | undefined>(undefined)
  let pick_base_gen_ref = useRef<number>(-1)
  let pick_base_ref = useRef<WorkerPickBase | undefined>(undefined)
  let [points, set_points] = useState<WorkerProcessedPoint[]>([])
  let prewarm_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let prewarmed_key_ref = useRef<string>('')
  let [reconciled_in_worker, set_reconciled_in_worker] = useState<boolean>(false)
  let [rendered_date_key, set_rendered_date_key] = useState<string | null>(null)
  let [rendered_max_cities, set_rendered_max_cities] = useState<number | null>(null)
  let [rendered_year, set_rendered_year] = useState<number | null>(null)
  let req_id_ref = useRef<number>(0)
  let [selected_city_point, set_selected_city_point] = useState<WorkerProcessedPoint | null | undefined>(null)
  let [stadester_revision, set_stadester_revision] = useState<number>(0)
  let stream_debounce_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let stream_id_ref = useRef<number>(0)
  let viewport_active_sent_ref = useRef<boolean>(false)
  let [visible_count, set_visible_count] = useState<number | undefined>(undefined)
  let worker_ref = useRef<Worker | null>(null)

  //Function body
  let effective_dataset = config?.dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
  let effective_include_aliases = Boolean(config?.display_options?.prefer_least_diacritics)
  let effective_max_cities = (config?.maxCities !== undefined) ? config.maxCities : 4000
  let effective_min_pop = (config?.minPop !== undefined) ? Math.max(0.01, config.minPop) : 0.01
  let include_points_array = Boolean(is_firefox || hovered_region)
  let window_h = (typeof window !== 'undefined') ? window.innerHeight : 1080
  let window_w = (typeof window !== 'undefined') ? window.innerWidth : 1920
  let viewport_budget = computeViewportFetchBudget(view_state, projection, window_w, window_h, effective_max_cities)
  let is_zoomed_viewport = viewport_budget.isZoomedViewport
  let needs_world_worker_fetch = Boolean(!is_zoomed_viewport && (effective_max_cities === 0 || effective_max_cities > 4000))
  let is_viewport_active = Boolean(
    enable_viewport_streaming &&
    CLIENT_STADESTER_SCALING.enable_viewport_tiles &&
    config?.enabled &&
    view_state &&
    (is_zoomed_viewport || needs_world_worker_fetch)
  )
  let is_viewport_active_ref = useRef<boolean>(is_viewport_active)
  is_viewport_active_ref.current = is_viewport_active

  //1. Initialise worker with rAF + startTransition commit pacing
  useEffect(() => {
    let worker: Worker | null = null

    let commitPendingResult = function (): void {
      pending_raf_ref.current = null
      pending_microtask_ref.current = false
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
        last_committed_req_id_ref.current = Math.max(last_committed_req_id_ref.current, msg.reqId)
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
        set_has_result(true)
        set_rendered_year(msg.renderedYear)
        set_rendered_date_key(msg.renderedDateKey ?? String(msg.renderedYear))
        set_rendered_max_cities(msg.renderedMaxCities ?? null)
        set_is_calculating(msg.reqId < req_id_ref.current)
        if (
          (msg.isFromStream && msg.streamComplete && msg.streamId === stream_id_ref.current) ||
          (msg.completedStreamId !== undefined && msg.completedStreamId === stream_id_ref.current)
        )
          set_is_stream_pending(false)
      }

      if (msg.isFromStream && !msg.streamComplete)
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

        if (msg.type === 'PREWARM_READY') {
          prewarmed_key_ref.current = msg.prewarmKey
          if (msg.pickBase && msg.pickBaseGen !== undefined) {
            pick_base_ref.current = msg.pickBase
            pick_base_gen_ref.current = msg.pickBaseGen
          }
          if (stream_debounce_ref.current) {
            clearTimeout(stream_debounce_ref.current)
            stream_debounce_ref.current = null
          }
          set_is_stream_pending(false)
          return
        }

        if (msg.type === 'STREAM_ERROR') {
          if (msg.streamId === stream_id_ref.current) {
            set_is_stream_pending(false)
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
            if (msg.streamWorldExhausted) {
              last_stream_req_ref.current.bbox = null
              last_stream_req_ref.current.exhausted = true
              last_stream_req_ref.current.requested_max = 0
              prewarmed_key_ref.current = `${last_sent_dataset_ref.current}:${msg.renderedDateKey ?? String(msg.renderedYear)}:${last_sent_min_pop_ref.current}:${last_sent_include_aliases_ref.current ? 1 : 0}`
            }
          }

          let is_monotonic_req = msg.reqId >= min_accepted_req_id_ref.current && msg.reqId >= last_committed_req_id_ref.current
          let is_current_stream = Boolean(msg.isFromStream && msg.streamId === stream_id_ref.current)
          if (!is_monotonic_req && !is_current_stream)
            return

          //Preserve pointsChanged and same-generation labelsChanged if an earlier unread frame updated them before a no-op frame
          let prev_pending = pending_result_ref.current
          if (prev_pending) {
            let merged_msg: WorkerOutMessage & { type: 'LAYOUT_RESULT' } = { ...msg }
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
            if (prev_pending.labelsChanged !== false && msg.labelsChanged === false && msg.dataGen === prev_pending.dataGen) {
              merged_msg.labels = prev_pending.labels
              merged_msg.labelsChanged = true
            }
            pending_result_ref.current = merged_msg
          } else {
            pending_result_ref.current = msg
          }

          if (pending_first_queued_ms_ref.current === 0)
            pending_first_queued_ms_ref.current = performance.now()

          if ((msg.isFromStream && !msg.streamComplete) || is_interacting_ref?.current) {
            if (pending_raf_ref.current === null)
              pending_raf_ref.current = requestAnimationFrame(commitPendingResult)
          } else if (!pending_microtask_ref.current) {
            pending_microtask_ref.current = true
            queueMicrotask(commitPendingResult)
          }
        }
      }

      worker_ref.current = worker
    } catch (arg0_err) {
      console.warn('[useStadesterWorker] Failed to initialise worker:', arg0_err)
    }

    return () => {
      pending_microtask_ref.current = false
      if (debounce_timer_ref.current)
        clearTimeout(debounce_timer_ref.current)
      if (stream_debounce_ref.current)
        clearTimeout(stream_debounce_ref.current)
      if (defer_timer_ref.current)
        clearTimeout(defer_timer_ref.current)
      if (prewarm_timer_ref.current)
        clearTimeout(prewarm_timer_ref.current)
      if (pending_raf_ref.current !== null)
        cancelAnimationFrame(pending_raf_ref.current)
      if (worker)
        worker.terminate()
      worker_ref.current = null
    }
  }, [is_interacting_ref])

  //1b. Clear worker viewport cache and force fresh stream on backend Stadestér cache rebuild
  useEffect(() => {
    return onStadesterUpdate(() => {
      last_stream_req_ref.current = null
      prewarmed_key_ref.current = ''
      viewport_active_sent_ref.current = false
      last_sent_wire_buf_ref.current = null
      last_sent_bin_key_ref.current = ''
      force_next_emit_ref.current = true
      data_version_ref.current++
      worker_ref.current?.postMessage({ type: 'CLEAR_CACHE' } as WorkerInMessage)
      set_stadester_revision((arg0_prev) => arg0_prev + 1)
    })
  }, [])

  //2. Sync historical borders lookup context to worker once per year / border dataset update
  useEffect(() => {
    if (!worker_ref.current || !config?.enabled)
      return

    if (borders_data?.year !== undefined && Math.floor(borders_data.year) !== effective_year)
      return
    if (last_sent_borders_ref.current === borders_data)
      return

    let next_sig = computeBordersContextSignature(borders_data)
    if (next_sig === last_borders_sig_ref.current && last_sent_year_ref.current === effective_year)
      return

    last_borders_sig_ref.current = next_sig
    last_sent_borders_ref.current = borders_data
    borders_version_ref.current++
    let compact_features = extractCompactBorderFeatures(borders_data)
    worker_ref.current.postMessage({
      contextSignature: next_sig,
      features: compact_features,
      type: 'SET_BORDERS_CONTEXT',
      year: effective_year,
    } as WorkerInMessage)
  }, [borders_data, config?.enabled, effective_year])

  //3. Update base dataset on year/dataset/config/wire/cities change
  useEffect(() => {
    if (!worker_ref.current)
      return

    let dataset = effective_dataset
    let include_aliases = effective_include_aliases
    let max_cities = effective_max_cities
    let min_pop = effective_min_pop
    let expect_vp_stream = is_viewport_active_ref.current

    if (!config?.enabled) {
      last_sent_bin_key_ref.current = ''
      last_sent_cities_ref.current = []
      last_sent_dataset_ref.current = ''
      last_sent_enabled_ref.current = false
      last_sent_include_aliases_ref.current = false
      last_sent_wire_buf_ref.current = null
      last_stream_req_ref.current = null
      prewarmed_key_ref.current = ''
      viewport_active_sent_ref.current = false
      data_version_ref.current++
      set_visible_count(undefined)
      worker_ref.current.postMessage({
        cities: [],
        dataset: '',
        dateKey: '',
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
      wire_meta.year === effective_year &&
      Math.abs(wire_meta.minPop - min_pop) < 1e-6 &&
      (wire_meta.includeAliases === undefined || wire_meta.includeAliases === include_aliases) &&
      (!wire_meta.dateKey || wire_meta.dateKey === effective_date_key)
    )

    if (wire_matches && wire_buffer && wire_meta) {
      let bin_key = `${dataset}:${effective_date_key}:${min_pop}:${wire_meta.maxCities}:${include_aliases ? 1 : 0}`
      let is_new_wire = wire_buffer !== last_sent_wire_buf_ref.current || !last_sent_enabled_ref.current
      if (is_new_wire) {
        if (
          effective_year !== last_sent_year_ref.current ||
          dataset !== last_sent_dataset_ref.current ||
          min_pop !== last_sent_min_pop_ref.current ||
          include_aliases !== last_sent_include_aliases_ref.current
        ) {
          last_stream_req_ref.current = null
          viewport_active_sent_ref.current = false
        }
        if (!expect_vp_stream)
          data_version_ref.current++
        last_sent_wire_buf_ref.current = wire_buffer
        last_sent_bin_key_ref.current = bin_key
        last_sent_cities_ref.current = cities
        last_sent_dataset_ref.current = dataset
        last_sent_enabled_ref.current = true
        last_sent_include_aliases_ref.current = include_aliases
        last_sent_max_cities_ref.current = max_cities
        last_sent_min_pop_ref.current = min_pop
        last_sent_year_ref.current = effective_year

        let xfer_buf = wire_buffer.slice(0)
        worker_ref.current.postMessage({
          buffer: xfer_buf,
          dataset,
          dateKey: effective_date_key,
          expectViewportStream: expect_vp_stream,
          maxCities: max_cities,
          minPop: min_pop,
          preserveBase: false,
          type: 'SET_DATA_BIN',
          year: effective_year,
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
    let year_changed = effective_year !== last_sent_year_ref.current

    let can_append = Boolean(
      !wire_buffer &&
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
      data_version_ref.current++
      last_sent_cities_ref.current = cities
      worker_ref.current.postMessage({
        cities: delta as any,
        type: 'APPEND_DATA',
        year: effective_year,
      } as WorkerInMessage)
      return
    }

    //Wait cleanly for incoming STADWIR3 wire without wiping the worker with an empty frame mid-playback
    if (year_changed && !dataset_changed && !min_pop_changed && !cities_changed)
      return

    if (year_changed || dataset_changed || min_pop_changed) {
      last_stream_req_ref.current = null
      prewarmed_key_ref.current = ''
      viewport_active_sent_ref.current = false
    }

    let send_cities: CityPoint[]
    let preserve_base = false

    if ((dataset_changed || min_pop_changed) && !cities_changed) {
      //Avoid tagging old dataset cities under a new dataset/threshold while useStadesterCities fetches
      send_cities = []
      preserve_base = false
    } else if (!cities_changed && max_cities_changed && last_sent_enabled_ref.current) {
      send_cities = []
      preserve_base = true
    } else if (!wire_buffer) {
      send_cities = cities
      preserve_base = false
    } else {
      return
    }

    if (!expect_vp_stream)
      data_version_ref.current++
    last_sent_cities_ref.current = cities
    last_sent_dataset_ref.current = dataset
    last_sent_enabled_ref.current = true
    last_sent_include_aliases_ref.current = include_aliases
    last_sent_max_cities_ref.current = max_cities
    last_sent_min_pop_ref.current = min_pop
    last_sent_year_ref.current = effective_year

    worker_ref.current.postMessage({
      cities: send_cities as any,
      dataset,
      dateKey: effective_date_key,
      expectViewportStream: expect_vp_stream,
      maxCities: max_cities,
      minPop: min_pop,
      preserveBase: preserve_base,
      type: 'SET_DATA',
      year: effective_year,
    } as WorkerInMessage)
  }, [
    cities,
    wire_buffer,
    wire_meta,
    effective_year,
    effective_date_key,
    config?.enabled,
    config?.dataset,
    config?.display_options?.prefer_least_diacritics,
    config?.maxCities,
    config?.minPop,
    stadester_revision,
  ])

  //4. Off-thread screenspace viewport streaming (and high-cap/All world streaming) inside the Web Worker
  useEffect(() => {
    if (!worker_ref.current)
      return

    let cancelStream = function (arg0_restore_base: boolean): void {
      if (stream_debounce_ref.current) {
        clearTimeout(stream_debounce_ref.current)
        stream_debounce_ref.current = null
      }
      set_is_stream_pending(false)
      if (viewport_active_sent_ref.current) {
        viewport_active_sent_ref.current = false
        last_stream_req_ref.current = null
        stream_id_ref.current++
        data_version_ref.current++
        worker_ref.current?.postMessage({
          restoreBase: arg0_restore_base,
          type: 'CANCEL_VIEWPORT',
        } as WorkerInMessage)
      }
    }

    if (!config?.enabled) {
      cancelStream(false)
      return
    }

    let cur_prewarm_key = `${effective_dataset}:${effective_date_key}:${effective_min_pop}:${effective_include_aliases ? 1 : 0}`
    if (prewarmed_key_ref.current === cur_prewarm_key) {
      if (stream_debounce_ref.current) {
        clearTimeout(stream_debounce_ref.current)
        stream_debounce_ref.current = null
      }
      set_is_stream_pending(false)
      return
    }

    let max_cities = effective_max_cities
    let budget = viewport_budget

    if (!is_viewport_active) {
      cancelStream(Boolean(config?.enabled))
      return
    }

    let dataset = effective_dataset
    let include_aliases = effective_include_aliases
    let is_cartesian = projection === 'EqualEarth' || projection === 'Equirectangular'
    let min_pop = effective_min_pop
    let zoom = view_state?.zoom ?? (projection === 'Globe' ? 3 : 1.2)
    let norm_zoom = is_cartesian ? zoom - 1.2 : (projection === 'Globe' ? zoom - 1.65 : zoom)
    let prev_req = last_stream_req_ref.current
    let req_cap = is_zoomed_viewport ? budget.serverMax : max_cities
    let base_meta_key = `${is_zoomed_viewport ? 'bbox' : 'world'}:${dataset}:${effective_date_key}:${min_pop}:${include_aliases ? 1 : 0}`

    let is_covered = is_zoomed_viewport
      ? Boolean(
          prev_req &&
          prev_req.base_meta_key === base_meta_key &&
          prev_req.bbox !== null &&
          isGeoBBoxContained(budget.exactBbox, prev_req.bbox) &&
          (prev_req.exhausted || ((prev_req.requested_max === 0 || (budget.serverMax > 0 && prev_req.requested_max >= budget.serverMax)) && budget.exactArea >= prev_req.exact_area*0.40))
        )
      : Boolean(
          prev_req &&
          prev_req.base_meta_key === base_meta_key &&
          prev_req.bbox === null &&
          (prev_req.exhausted || prev_req.requested_max === 0 || (max_cities > 0 && prev_req.requested_max >= max_cities))
        )

    if (is_covered)
      return

    if (stream_debounce_ref.current) {
      clearTimeout(stream_debounce_ref.current)
      stream_debounce_ref.current = null
    }

    let dispatchStream = function (): void {
      let next_stream_id = ++stream_id_ref.current
      last_stream_req_ref.current = {
        base_meta_key,
        bbox: is_zoomed_viewport ? budget.fetchBbox : null,
        exact_area: budget.exactArea,
        exhausted: false,
        requested_max: req_cap,
        stream_id: next_stream_id,
      }
      viewport_active_sent_ref.current = true
      set_is_stream_pending(true)
      worker_ref.current?.postMessage({
        bbox: is_zoomed_viewport ? budget.fetchBbox : undefined,
        coalesceMs: CLIENT_STADESTER_SCALING.worker_chunk_coalesce_ms,
        dataset,
        day: date_query.day,
        exactArea: budget.exactArea,
        exactBbox: is_zoomed_viewport ? budget.exactBbox : undefined,
        includeAliases: include_aliases,
        isPlaying: is_playing,
        maxCities: req_cap,
        minPop: min_pop,
        month: date_query.month,
        normZoom: norm_zoom,
        streamId: next_stream_id,
        streamMinCitiesThreshold: CLIENT_STADESTER_SCALING.stream_min_cities_threshold,
        type: 'STREAM_VIEWPORT',
        viewportMaxCities: max_cities,
        year: effective_year,
      } as WorkerInMessage)

      if (is_playing && req_cap > 0 && req_cap <= 20000) {
        let next_years = computeUpcomingPlaybackYears(effective_year, year || 1950, playback_speed, false, undefined, 3)
        for (let i = 0; i < next_years.length; i++) {
          worker_ref.current?.postMessage({
            bbox: is_zoomed_viewport ? budget.fetchBbox : undefined,
            dataset,
            exactArea: budget.exactArea,
            exactBbox: is_zoomed_viewport ? budget.exactBbox : undefined,
            includeAliases: include_aliases,
            maxCities: req_cap,
            minPop: min_pop,
            type: 'PREFETCH_VIEWPORT',
            viewportMaxCities: max_cities,
            year: next_years[i],
          } as WorkerInMessage)
        }
      }
    }

    let is_immediate = is_playing || !is_zoomed_viewport || !prev_req || prev_req.base_meta_key !== base_meta_key || (prev_req.requested_max === 0) !== (req_cap === 0)
    if (is_immediate) {
      dispatchStream()
    } else {
      stream_debounce_ref.current = setTimeout(() => {
        stream_debounce_ref.current = null
        dispatchStream()
      }, 20)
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
    effective_date_key,
    effective_year,
    enable_viewport_streaming,
    is_playing,
    playback_speed,
    projection,
    stadester_revision,
    view_state,
  ])

  //4b. Idle off-thread full-year spatial prewarm so every subsequent pan/zoom/projection jump resolves in <1ms with zero HTTP
  useEffect(() => {
    if (prewarm_timer_ref.current) {
      clearTimeout(prewarm_timer_ref.current)
      prewarm_timer_ref.current = null
    }
    if (
      !worker_ref.current ||
      !config?.enabled ||
      !enable_viewport_streaming ||
      !CLIENT_STADESTER_SCALING.enable_viewport_tiles ||
      !has_result ||
      is_playing
    ) {
      return
    }
    let cur_prewarm_key = `${effective_dataset}:${effective_date_key}:${effective_min_pop}:${effective_include_aliases ? 1 : 0}`
    if (prewarmed_key_ref.current === cur_prewarm_key)
      return

    prewarm_timer_ref.current = setTimeout(() => {
      prewarm_timer_ref.current = null
      worker_ref.current?.postMessage({
        dataset: effective_dataset,
        day: date_query.day,
        includeAliases: effective_include_aliases,
        minPop: effective_min_pop,
        month: date_query.month,
        type: 'PREWARM_YEAR',
        year: effective_year,
      } as WorkerInMessage)
    }, 100)

    return () => {
      if (prewarm_timer_ref.current) {
        clearTimeout(prewarm_timer_ref.current)
        prewarm_timer_ref.current = null
      }
    }
  }, [
    config?.dataset,
    config?.display_options?.prefer_least_diacritics,
    config?.enabled,
    config?.minPop,
    effective_date_key,
    effective_year,
    enable_viewport_streaming,
    has_result,
    is_playing,
    stadester_revision,
  ])

  //4c. Synchronous pre-React viewport dispatch so pan/zoom runs in parallel with React + Deck.gl
  let sync_dispatch_fn_ref = useRef<((arg0_proj: string, arg1_vs: any) => void) | null>(null)
  sync_dispatch_fn_ref.current = (arg0_proj: string, arg1_vs: any): void => {
    if (!worker_ref.current || !config?.enabled || !arg1_vs || arg0_proj !== projection || is_playing)
      return
    let cur_prewarm_key = `${effective_dataset}:${effective_date_key}:${effective_min_pop}:${effective_include_aliases ? 1 : 0}`
    if (prewarmed_key_ref.current !== cur_prewarm_key)
      return
    if (last_dispatched_year_ref.current !== effective_year || last_dispatched_date_key_ref.current !== effective_date_key)
      return
    let elapsed_ms = performance.now() - last_dispatch_ms_ref.current
    if (elapsed_ms < 16)
      return

    let next_view_key = `${Math.round((arg1_vs.longitude ?? 0)*10000)}:${Math.round((arg1_vs.latitude ?? 0)*10000)}:${Math.round((arg1_vs.zoom ?? 0)*10000)}:${Math.round((arg1_vs.bearing ?? 0)*100)}:${Math.round((arg1_vs.pitch ?? 0)*100)}:${Array.isArray(arg1_vs.target) ? arg1_vs.target.map((arg0_v: number) => Math.round((arg0_v || 0)*1000)).join(',') : ''}:${window_w}x${window_h}`
    if (next_view_key === last_dispatched_view_key_ref.current)
      return

    if (debounce_timer_ref.current) {
      clearTimeout(debounce_timer_ref.current)
      debounce_timer_ref.current = null
    }
    let force_sync = Boolean(
      force_next_emit_ref.current ||
      last_dispatched_data_ver_ref.current !== data_version_ref.current ||
      last_dispatched_borders_ver_ref.current !== borders_version_ref.current
    )
    let next_req_id = ++req_id_ref.current
    let serialisable_display_options = config.display_options
      ? Object.fromEntries(
          Object.entries(config.display_options).filter(([, arg0_val]) => typeof arg0_val !== 'function')
        )
      : undefined
    force_next_emit_ref.current = false
    last_dispatched_data_ver_ref.current = data_version_ref.current
    last_dispatched_borders_ver_ref.current = borders_version_ref.current
    last_dispatch_ms_ref.current = performance.now()
    last_dispatched_view_key_ref.current = next_view_key

    worker_ref.current.postMessage({
      bubbleSize: config.bubbleSize ?? 1.0,
      colorMode: config.colorMode || 'growth',
      dataset: effective_dataset,
      dateKey: effective_date_key,
      displayOptions: serialisable_display_options,
      expectViewportStream: false,
      expectWorldStream: false,
      forceEmit: force_sync,
      growthPalette: config.growthPalette || 'Rainbow',
      heuristicCulling: (config.heuristicCulling !== undefined) ? Boolean(config.heuristicCulling) : true,
      includePointsArray: include_points_array,
      isHalo: config.halo !== false && !config.filled,
      isMobile: Boolean(window_w < 768),
      isPlaying: false,
      knownPickBaseGen: pick_base_gen_ref.current,
      labelCollision: config.labelCollision !== false,
      largeCityContrast: config.largeCityContrast ?? 1.0,
      maxCities: effective_max_cities,
      minPop: effective_min_pop,
      opacity: (config.opacity !== undefined) ? config.opacity : 0.7,
      populationPalette: config.populationPalette || 'Plasma',
      projection,
      regionPalette: config.regionPalette || 'Default',
      reqId: next_req_id,
      selectedCityKey: selected_city_key,
      showCapitals: config.showCapitals !== false,
      showLabels: config.showLabels !== false,
      targetYear: effective_year,
      type: 'LAYOUT_VIEWPORT',
      viewState: {
        bearing: arg1_vs.bearing,
        latitude: arg1_vs.latitude,
        longitude: arg1_vs.longitude,
        pitch: arg1_vs.pitch,
        target: Array.isArray(arg1_vs.target) ? [...arg1_vs.target] : undefined,
        zoom: arg1_vs.zoom,
      },
      windowH: window_h,
      windowW: window_w,
    } as WorkerInMessage)
  }

  useLayoutEffect(() => {
    let handler = (arg0_proj: string, arg1_vs: any): void => {
      if (sync_dispatch_fn_ref.current)
        sync_dispatch_fn_ref.current(arg0_proj, arg1_vs)
    }
    active_sync_view_dispatcher = handler
    return () => {
      if (active_sync_view_dispatcher === handler)
        active_sync_view_dispatcher = null
    }
  }, [])

  //5. Dispatch layout computation on camera/viewport/style/border changes BEFORE browser paint
  useLayoutEffect(() => {
    if (last_projection_ref.current !== projection) {
      last_projection_ref.current = projection
      last_dispatched_view_key_ref.current = ''
      last_dispatched_data_ver_ref.current = -1
      last_dispatched_borders_ver_ref.current = -1
      force_next_emit_ref.current = true
      pending_result_ref.current = null
      pending_microtask_ref.current = false
      min_accepted_req_id_ref.current = ++req_id_ref.current
      set_has_result(false)
      set_rendered_year(null)
      set_rendered_date_key(null)
      set_rendered_max_cities(null)
      set_points([])
      set_labels([])
      set_binary_attributes(undefined)
      set_pick_table(undefined)
      set_selected_city_point(null)
      set_reconciled_in_worker(false)
    }

    if (!config?.enabled) {
      last_dispatched_view_key_ref.current = ''
      last_dispatched_data_ver_ref.current = -1
      last_dispatched_borders_ver_ref.current = -1
      force_next_emit_ref.current = true
      pending_result_ref.current = null
      pending_microtask_ref.current = false
      min_accepted_req_id_ref.current = ++req_id_ref.current
      set_has_result(false)
      set_rendered_year(null)
      set_rendered_date_key(null)
      set_rendered_max_cities(null)
      set_points([])
      set_labels([])
      set_binary_attributes(undefined)
      set_pick_table(undefined)
      set_selected_city_point(null)
      set_reconciled_in_worker(false)
      set_visible_count(undefined)
      set_is_calculating(false)
      set_is_stream_pending(false)
      last_dispatched_cities_ref.current = null
      return
    }

    if (!worker_ref.current)
      return

    let growth_palette = config.growthPalette || 'Rainbow'
    let max_cities = effective_max_cities
    let population_palette = config.populationPalette || 'Plasma'
    let region_palette = config.regionPalette || 'Default'
    let show_capitals = config.showCapitals !== false
    let view_key = view_state
      ? `${Math.round((view_state.longitude ?? 0)*10000)}:${Math.round((view_state.latitude ?? 0)*10000)}:${Math.round((view_state.zoom ?? 0)*10000)}:${Math.round((view_state.bearing ?? 0)*100)}:${Math.round((view_state.pitch ?? 0)*100)}:${Array.isArray(view_state.target) ? view_state.target.map((arg0_v: number) => Math.round((arg0_v || 0)*1000)).join(',') : ''}:${window_w}x${window_h}`
      : `null:${window_w}x${window_h}`
    let cur_prewarm_key = `${effective_dataset}:${effective_date_key}:${effective_min_pop}:${effective_include_aliases ? 1 : 0}`
    let has_prewarmed_world = prewarmed_key_ref.current === cur_prewarm_key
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
      effective_min_pop,
      config.opacity ?? 0.7,
      show_capitals,
      config.showLabels !== false,
      include_points_array,
      is_viewport_active && !has_prewarmed_world,
      needs_world_worker_fetch && !has_prewarmed_world,
      selected_city_key,
      projection,
    ])
    let wire_changed = !is_viewport_active && !has_prewarmed_world && last_dispatched_wire_ref.current !== wire_buffer
    let data_ver_changed = last_dispatched_data_ver_ref.current !== data_version_ref.current
    let borders_ver_changed = last_dispatched_borders_ver_ref.current !== borders_version_ref.current
    let cities_changed_fallback = !wire_buffer && !has_prewarmed_world && last_dispatched_cities_ref.current !== cities
    let is_waiting_for_wire = Boolean(!is_viewport_active && !has_prewarmed_world && wire_meta && (wire_meta.year !== effective_year || (wire_meta.dateKey && wire_meta.dateKey !== effective_date_key)))

    //Do not dispatch a redundant layout on the old year's wire while the new year's STADWIR3 fetch is still in flight
    if (
      is_waiting_for_wire &&
      view_key === last_dispatched_view_key_ref.current &&
      last_dispatched_opts_key_ref.current === opts_key &&
      !force_next_emit_ref.current &&
      !data_ver_changed &&
      !borders_ver_changed
    ) {
      return
    }

    let is_non_view_change = Boolean(
      force_next_emit_ref.current ||
      wire_changed ||
      data_ver_changed ||
      borders_ver_changed ||
      cities_changed_fallback ||
      last_dispatched_year_ref.current !== effective_year ||
      last_dispatched_date_key_ref.current !== effective_date_key ||
      last_dispatched_opts_key_ref.current !== opts_key
    )

    //Skip redundant worker dispatches when neither style/data nor actual numeric camera coordinates changed
    if (!is_non_view_change && view_key === last_dispatched_view_key_ref.current)
      return

    let current_req_id = ++req_id_ref.current
    let force_for_data = Boolean(force_next_emit_ref.current || wire_changed || data_ver_changed || borders_ver_changed)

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

      force_next_emit_ref.current = false
      last_dispatch_ms_ref.current = performance.now()
      last_dispatched_borders_ver_ref.current = borders_version_ref.current
      last_dispatched_data_ver_ref.current = data_version_ref.current
      last_dispatched_cities_ref.current = cities
      last_dispatched_wire_ref.current = wire_buffer
      last_dispatched_year_ref.current = effective_year
      last_dispatched_date_key_ref.current = effective_date_key
      last_dispatched_opts_key_ref.current = opts_key
      last_dispatched_view_key_ref.current = view_key
      if (is_non_view_change)
        set_is_calculating(true)

      worker_ref.current?.postMessage({
        bubbleSize: config.bubbleSize ?? 1.0,
        colorMode: config.colorMode || 'growth',
        dataset: effective_dataset,
        dateKey: effective_date_key,
        displayOptions: serialisable_display_options,
        expectViewportStream: is_viewport_active && !has_prewarmed_world,
        expectWorldStream: needs_world_worker_fetch && !has_prewarmed_world,
        forceEmit: force_for_data,
        growthPalette: growth_palette,
        heuristicCulling: (config.heuristicCulling !== undefined)
          ? Boolean(config.heuristicCulling)
          : true,
        includePointsArray: include_points_array,
        isHalo: config.halo !== false && !config.filled,
        isMobile: Boolean(window_w < 768),
        isPlaying: is_playing,
        knownPickBaseGen: pick_base_gen_ref.current,
        labelCollision: config.labelCollision !== false,
        largeCityContrast: config.largeCityContrast ?? 1.0,
        maxCities: max_cities,
        minPop: effective_min_pop,
        opacity: (config.opacity !== undefined) ? config.opacity : 0.7,
        populationPalette: population_palette,
        projection,
        regionPalette: region_palette,
        reqId: current_req_id,
        selectedCityKey: selected_city_key,
        showCapitals: show_capitals,
        showLabels: config.showLabels !== false,
        targetYear: effective_year,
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
      if (elapsed_ms >= 16) {
        dispatchLayout()
      } else {
        debounce_timer_ref.current = setTimeout(() => {
          debounce_timer_ref.current = null
          dispatchLayout()
        }, Math.max(4, Math.ceil(16 - elapsed_ms)))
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
    wire_meta,
    effective_year,
    effective_date_key,
    playback_speed,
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
    enable_viewport_streaming,
    include_points_array,
    is_playing,
    selected_city_key,
    projection,
    view_state,
  ])

  //Return statement
  return {
    binaryAttributes: binary_attributes,
    hasResult: has_result,
    isCalculating: is_calculating || is_stream_pending,
    labels,
    pickTable: pick_table,
    points,
    reconciledInWorker: reconciled_in_worker,
    renderedDateKey: rendered_date_key,
    renderedMaxCities: rendered_max_cities,
    renderedYear: rendered_year,
    selectedCityPoint: selected_city_point,
    visibleCount: visible_count,
  }
}
