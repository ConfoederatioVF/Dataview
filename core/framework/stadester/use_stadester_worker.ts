import { startTransition, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CLIENT_STADESTER_SCALING } from '../../../common/optimisation/stadester_scaling_client.ts'
import { STADESTER_CONFIG } from '@common'
import { onServerReconnect, onStadesterUpdate } from '@framework/config/config_hot_reload.ts'
import { CityPoint, ProjectionType } from '@framework/geopng/types.ts'
import { getStadesterCacheVersion } from './stadester_cache_version.ts'
import { LABEL_PLACEMENT_VERSION } from './stadester_label_slots.ts'
import { computeViewportFetchBudget } from './stadester_screenspace_cull.ts'
import { computeUpcomingPlaybackYears, resolveStadesterDateQuery } from './stadester_utils.ts'
import { resolveDefaultStadesterDataset } from './stadester_versions.ts'
import { computeBordersContextSignature, extractCompactBorderFeatures } from './stadester_wire_decoder.ts'
import { isStadesterTimelineWindowCovered } from './stadester_timeline_registry.ts'
import { useStadesterIdleYearPrewarm, useStadesterTimelinePrebake } from './use_stadester_timeline_prebake.ts'
import {
  buildLayoutViewportMessage, buildPrefetchViewportMessage, buildStadesterOptsKey,
  buildStadesterPrewarmKey, buildStadesterViewKey, buildStreamViewportMessage,
  canAppendCityDelta, clearRefTimeout, doesWireMetaMatch, handleStadesterWorkerMessage,
  isSameSelectedCityPoint, isStreamRequestCovered, resetStadesterWorkerRefs, resolveWorkerPickTable,
  type LastStreamRequestState, type LayoutResultMessage,
  type UseStadesterWorkerParams, type UseStadesterWorkerResult,
} from './stadester_worker_client.ts'
import type {
  WorkerBinaryAttributes, WorkerInMessage, WorkerOutMessage, WorkerPickBase,
  WorkerPickTable, WorkerPlacedLabel, WorkerProcessedPoint,
} from './stadester.worker.ts'

export type { UseStadesterWorkerParams, UseStadesterWorkerResult }

let EMPTY_WORKER_POINTS: WorkerProcessedPoint[] = []
let WORKER_MODULE_EPOCH = Date.now() + LABEL_PLACEMENT_VERSION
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
  let raw_border_ds = options.borderDataset || 'defacto_borders'
  let effective_border_dataset = (
    raw_border_ds === 'dejure_borders' ||
    raw_border_ds === 'simplified_borders' ||
    raw_border_ds === 'statistical_borders'
  ) ? 'dejure_borders' : 'defacto_borders'
  let borders_data = options.bordersData
  let cities = options.cities
  let config = options.config
  let enable_viewport_streaming = Boolean(options.enableViewportStreaming)
  let hovered_region = options.hoveredRegion || null
  let is_interacting_ref = options.isInteractingRef
  let is_og_capture = Boolean(options.isOgCapture)
  let is_playing = Boolean(options.isPlaying)
  let playback_speed = options.playbackSpeed ?? 1
  let playback_years_per_sec = options.playbackYearsPerSec
  let prefixed_national_labels = Boolean(options.prefixedNationalLabels)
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
  let has_worker_data_ref = useRef<boolean>(false)
  let mounted_module_epoch_ref = useRef<number>(WORKER_MODULE_EPOCH)
  let [worker_epoch, set_worker_epoch] = useState<number>(0)
  let [worker_retry_nonce, set_worker_retry_nonce] = useState<number>(0)
  let worker_retry_count_ref = useRef<number>(0)
  let worker_retry_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let [is_calculating, set_is_calculating] = useState<boolean>(false)
  let is_calculating_ref = useRef<boolean>(false)
  let set_calculating_safe = (arg0_v: boolean): void => {
    if (is_calculating_ref.current !== arg0_v) {
      is_calculating_ref.current = arg0_v
      set_is_calculating(arg0_v)
    }
  }
  let [is_stream_pending, set_is_stream_pending] = useState<boolean>(false)
  let is_stream_pending_ref = useRef<boolean>(false)
  let set_stream_pending_safe = (arg0_v: boolean): void => {
    if (is_stream_pending_ref.current !== arg0_v) {
      is_stream_pending_ref.current = arg0_v
      set_is_stream_pending(arg0_v)
    }
  }
  let is_firefox = typeof navigator !== 'undefined' && /firefox|fxios/i.test(navigator.userAgent)
  let [labels, set_labels] = useState<WorkerPlacedLabel[]>([])
  let last_borders_sig_ref = useRef<string>('')
  let last_committed_labels_sig_ref = useRef<string>('')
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
  let last_rendered_frame_ref = useRef<{ binaryAttributes: WorkerBinaryAttributes | undefined; labels: WorkerPlacedLabel[]; points?: WorkerProcessedPoint[]; projection: ProjectionType; renderedMaxCities: number | null; renderedYear: number; visibleCount: number | undefined } | null>(null)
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
  let pending_result_ref = useRef<LayoutResultMessage | null>(null)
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
  let [stream_completed_key, set_stream_completed_key] = useState<string>('')
  let stream_debounce_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let stream_id_ref = useRef<number>(0)
  let timeline_msg_handler_ref = useRef<((arg0_msg: WorkerOutMessage) => boolean) | null>(null)
  let viewport_active_sent_ref = useRef<boolean>(false)
  let [visible_count, set_visible_count] = useState<number | undefined>(undefined)
  let was_playing_layout_ref = useRef<boolean>(false)
  let worker_ref = useRef<Worker | null>(null)
  let mirror_refs_ref = useRef({
    borders_version_ref, data_version_ref, force_next_emit_ref, has_worker_data_ref,
    last_borders_sig_ref, last_committed_labels_sig_ref, last_dispatched_borders_ver_ref, last_dispatched_cities_ref,
    last_dispatched_data_ver_ref, last_dispatched_opts_key_ref, last_dispatched_view_key_ref,
    last_dispatched_wire_ref, last_sent_bin_key_ref, last_sent_borders_ref, last_sent_cities_ref,
    last_sent_dataset_ref, last_sent_enabled_ref, last_sent_include_aliases_ref,
    last_sent_wire_buf_ref, last_stream_req_ref, pending_first_queued_ms_ref, pending_result_ref,
    pick_base_gen_ref, pick_base_ref, prewarmed_key_ref, viewport_active_sent_ref,
  })

  //Function body
  let effective_dataset = config?.dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
  let effective_include_aliases = Boolean(config?.display_options?.prefer_least_diacritics)
  let effective_max_cities = (config?.maxCities !== undefined) ? config.maxCities : 4000
  let effective_min_pop = (config?.minPop !== undefined) ? Math.max(0.01, config.minPop) : 0.01
  let include_points_array = Boolean(is_firefox || hovered_region)
  let window_h = (options.viewport && Number.isFinite(options.viewport.height) && options.viewport.height > 0)
    ? options.viewport.height
    : ((typeof window !== 'undefined') ? window.innerHeight : 1080)
  let window_w = (options.viewport && Number.isFinite(options.viewport.width) && options.viewport.width > 0)
    ? options.viewport.width
    : ((typeof window !== 'undefined') ? window.innerWidth : 1920)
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

  let timeline_prebake = useStadesterTimelinePrebake({
    borderDataset: effective_border_dataset, config, dataset: effective_dataset, effectiveYear: effective_year, hasResult: has_result, includeAliases: effective_include_aliases,
    includePointsArray: include_points_array, isOgCapture: is_og_capture, isPlaying: is_playing, isViewportActive: is_viewport_active,
    maxCities: effective_max_cities, minPop: effective_min_pop, playbackSpeed: playback_speed, playbackYearsPerSec: playback_years_per_sec, prefixedNationalLabels: prefixed_national_labels, projection,
    selectedCityKey: selected_city_key, stadesterRevision: stadester_revision + worker_epoch + LABEL_PLACEMENT_VERSION*100000, viewState: view_state,
    viewportBudget: viewport_budget, windowH: window_h, windowW: window_w, workerRef: worker_ref,
  })
  timeline_msg_handler_ref.current = timeline_prebake.handleTimelineWorkerMessage
  let prebuilt_frame = timeline_prebake.prebuiltFrame
  let is_timeline_active_for_year = timeline_prebake.isTimelineActiveForYear

  //1a. Detect Vite HMR reload of this module or worker dependency graph and respawn worker cleanly
  useEffect(() => {
    if (mounted_module_epoch_ref.current !== WORKER_MODULE_EPOCH) {
      mounted_module_epoch_ref.current = WORKER_MODULE_EPOCH
      set_worker_retry_nonce((arg0_prev) => arg0_prev + 1)
    }
  })

  //1. Initialise worker with rAF + startTransition commit pacing
  useEffect(() => {
    let worker: Worker | null = null
    resetStadesterWorkerRefs(mirror_refs_ref.current)
    clearRefTimeout(worker_retry_timer_ref)

    let commitPendingResult = function (): void {
      pending_raf_ref.current = null
      pending_microtask_ref.current = false
      let msg = pending_result_ref.current
      if (!msg)
        return

      //During active pan/zoom drags, defer only incomplete background spatial stream chunks briefly
      let defer_limit_ms = CLIENT_STADESTER_SCALING.worker_defer_during_interaction_ms
      if (
        msg.isFromStream &&
        !msg.streamComplete &&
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
          set_pick_table(resolveWorkerPickTable(msg.pickTable, pick_base_ref, pick_base_gen_ref))
        }
        if (msg.labelsChanged !== false && msg.labels !== undefined) {
          set_labels(msg.labels)
          last_committed_labels_sig_ref.current = msg.labelsSig || ''
        } else if (msg.labelsSig) {
          last_committed_labels_sig_ref.current = msg.labelsSig
        }
        let next_sel = msg.selectedCityPoint ?? null
        set_selected_city_point((arg0_prev) => isSameSelectedCityPoint(arg0_prev, next_sel) ? arg0_prev : next_sel)
        set_reconciled_in_worker(Boolean(msg.reconciledInWorker))
        set_visible_count(msg.visibleCount)
        set_has_result(true)
        set_rendered_year(msg.renderedYear)
        set_rendered_date_key(msg.renderedDateKey ?? String(msg.renderedYear))
        set_rendered_max_cities(msg.renderedMaxCities ?? null)
        set_calculating_safe(msg.reqId < req_id_ref.current)
        if (
          (msg.isFromStream && msg.streamComplete && msg.streamId === stream_id_ref.current) ||
          (msg.completedStreamId !== undefined && msg.completedStreamId === stream_id_ref.current)
        ) {
          set_stream_pending_safe(false)
          if (last_stream_req_ref.current?.base_meta_key)
            set_stream_completed_key(last_stream_req_ref.current.base_meta_key)
        }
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
        handleStadesterWorkerMessage(arg0_e.data, {
          commitPendingResult, is_interacting_ref, last_committed_req_id_ref, last_sent_dataset_ref,
          last_sent_include_aliases_ref, last_sent_min_pop_ref, last_stream_req_ref, min_accepted_req_id_ref,
          pending_first_queued_ms_ref, pending_microtask_ref, pending_raf_ref, pending_result_ref,
          pick_base_gen_ref, pick_base_ref, prewarmed_key_ref, req_id_ref, set_calculating_safe,
          set_stream_pending_safe, stream_debounce_ref, stream_id_ref, timeline_msg_handler_ref,
          viewport_active_sent_ref, worker_retry_count_ref,
        })
      }

      worker.onerror = (arg0_err) => {
        console.warn('[useStadesterWorker] Worker runtime error (may be transient during HMR/server reload):', arg0_err?.message || arg0_err)
        set_calculating_safe(false)
        set_stream_pending_safe(false)
        if (worker_retry_count_ref.current < 3 && worker_retry_timer_ref.current === null) {
          worker_retry_count_ref.current++
          let retry_ms = worker_retry_count_ref.current*800
          worker_retry_timer_ref.current = setTimeout(() => {
            worker_retry_timer_ref.current = null
            set_worker_retry_nonce((arg0_prev) => arg0_prev + 1)
          }, retry_ms)
        }
      }

      worker_ref.current = worker
      set_stream_completed_key('')
      set_worker_epoch((arg0_prev) => arg0_prev + 1)
    } catch (arg0_err) {
      console.warn('[useStadesterWorker] Failed to initialise worker:', arg0_err)
    }

    return () => {
      pending_microtask_ref.current = false
      clearRefTimeout(debounce_timer_ref)
      clearRefTimeout(stream_debounce_ref)
      clearRefTimeout(defer_timer_ref)
      clearRefTimeout(prewarm_timer_ref)
      clearRefTimeout(worker_retry_timer_ref)
      if (pending_raf_ref.current !== null)
        cancelAnimationFrame(pending_raf_ref.current)
      resetStadesterWorkerRefs(mirror_refs_ref.current)
      if (worker)
        worker.terminate()
      worker_ref.current = null
    }
  }, [is_interacting_ref, worker_retry_nonce])

  //1b. Clear worker caches on backend rebuild or dev server reconnect without wiping displayed cities
  useEffect(() => {
    let unsub_stadester = onStadesterUpdate(() => {
      resetStadesterWorkerRefs(mirror_refs_ref.current)
      timeline_prebake.clearPrebuilt()
      worker_ref.current?.postMessage({ type: 'CLEAR_CACHE' } as WorkerInMessage)
      set_stream_completed_key('')
      set_stadester_revision((arg0_prev) => arg0_prev + 1)
    })
    let unsub_reconnect = onServerReconnect(() => {
      worker_retry_count_ref.current = 0
      last_stream_req_ref.current = null
      viewport_active_sent_ref.current = false
      prewarmed_key_ref.current = ''
      force_next_emit_ref.current = true
      data_version_ref.current++
      timeline_prebake.clearPrebuilt()
      worker_ref.current?.postMessage({ type: 'CLEAR_CACHE' } as WorkerInMessage)
      set_stream_completed_key('')
      if (!worker_ref.current)
        set_worker_retry_nonce((arg0_prev) => arg0_prev + 1)
      else
        set_stadester_revision((arg0_prev) => arg0_prev + 1)
    })
    return () => {
      unsub_stadester()
      unsub_reconnect()
    }
  }, [timeline_prebake.clearPrebuilt])

  //2. Sync historical borders lookup context to worker synchronously before layout (skipped while playing since STADWIR3 already carries server-authoritative capitals)
  useLayoutEffect(() => {
    if (!worker_ref.current || !config?.enabled || is_playing)
      return

    if (borders_data?.year !== undefined && Math.floor(borders_data.year) !== effective_year)
      return
    if (last_sent_borders_ref.current === borders_data)
      return

    let next_sig = computeBordersContextSignature(borders_data)
    if (next_sig === last_borders_sig_ref.current && last_sent_year_ref.current === effective_year) {
      last_sent_borders_ref.current = borders_data
      return
    }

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
  }, [borders_data, config?.enabled, effective_year, is_playing, worker_epoch])

  //3. Update base dataset synchronously before Effect 5 LAYOUT_VIEWPORT so SET_DATA_BIN ALWAYS precedes layout (eliminates 12s stale-year deadlock)
  useLayoutEffect(() => {
    if (!worker_ref.current)
      return

    let dataset = effective_dataset
    let include_aliases = effective_include_aliases
    let max_cities = effective_max_cities
    let min_pop = effective_min_pop
    let expect_vp_stream = is_viewport_active_ref.current

    if (!config?.enabled) {
      resetStadesterWorkerRefs(mirror_refs_ref.current)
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
      doesWireMetaMatch(wire_meta, dataset, effective_year, effective_date_key, min_pop, include_aliases, is_playing, effective_border_dataset)
    )

    if (wire_matches && wire_buffer && wire_meta) {
      let wire_year = is_playing ? wire_meta.year : effective_year
      let wire_date_key = is_playing ? (wire_meta.dateKey || String(wire_meta.year)) : effective_date_key
      let is_stale_play_wire = Boolean(
        is_playing &&
        last_sent_enabled_ref.current &&
        dataset === last_sent_dataset_ref.current &&
        wire_year < last_sent_year_ref.current &&
        effective_year >= last_sent_year_ref.current
      )
      if (is_stale_play_wire)
        return
      let bin_key = `${dataset}:${effective_border_dataset}:${wire_date_key}:${min_pop}:${wire_meta.maxCities}:${include_aliases ? 1 : 0}`
      let is_new_wire = wire_buffer !== last_sent_wire_buf_ref.current || !last_sent_enabled_ref.current
      if (is_new_wire) {
        if (
          last_sent_enabled_ref.current &&
          (
            wire_year !== last_sent_year_ref.current ||
            dataset !== last_sent_dataset_ref.current ||
            min_pop !== last_sent_min_pop_ref.current ||
            include_aliases !== last_sent_include_aliases_ref.current
          )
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
        last_sent_year_ref.current = wire_year
        has_worker_data_ref.current = true

        let xfer_buf = wire_buffer.slice(0)
        worker_ref.current.postMessage({
          buffer: xfer_buf,
          dataset,
          dateKey: wire_date_key,
          expectViewportStream: expect_vp_stream,
          maxCities: max_cities,
          minPop: min_pop,
          preserveBase: false,
          type: 'SET_DATA_BIN',
          year: wire_year,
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
      canAppendCityDelta(prev, cities)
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
      if (cities.length === 0 && !has_worker_data_ref.current)
        return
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
    if (send_cities.length > 0 || preserve_base)
      has_worker_data_ref.current = true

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
    cities, wire_buffer, wire_meta, effective_border_dataset, effective_year, effective_date_key, is_playing,
    config?.enabled, config?.dataset, config?.display_options?.prefer_least_diacritics,
    config?.maxCities, config?.minPop, stadester_revision, worker_epoch,
  ])

  //4. Off-thread screenspace viewport streaming (and high-cap/All world streaming) inside the Web Worker
  useEffect(() => {
    if (!worker_ref.current)
      return

    let cancelStream = function (arg0_restore_base: boolean): void {
      clearRefTimeout(stream_debounce_ref)
      set_stream_pending_safe(false)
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
    if (is_playing && (prebuilt_frame || is_timeline_active_for_year)) {
      cancelStream(false)
      return
    }

    let cur_prewarm_key = buildStadesterPrewarmKey(effective_dataset, effective_date_key, effective_min_pop, effective_include_aliases)
    if (prewarmed_key_ref.current === cur_prewarm_key) {
      clearRefTimeout(stream_debounce_ref)
      set_stream_pending_safe(false)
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

    let is_covered = isStreamRequestCovered(prev_req, base_meta_key, is_zoomed_viewport, budget, max_cities)

    if (is_covered)
      return

    clearRefTimeout(stream_debounce_ref)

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
      has_worker_data_ref.current = true
      set_stream_pending_safe(true)
      let cache_version = getStadesterCacheVersion(dataset)
      worker_ref.current?.postMessage(buildStreamViewportMessage({
        bbox: is_zoomed_viewport ? budget.fetchBbox : undefined,
        cacheVersion: cache_version,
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
        viewportMaxCities: max_cities,
        year: effective_year,
      }))

      if (is_playing && req_cap > 0 && req_cap <= 20000) {
        let next_years = computeUpcomingPlaybackYears(effective_year, year || 1950, playback_speed, false, undefined, 3)
        for (let i = 0; i < next_years.length; i++) {
          worker_ref.current?.postMessage(buildPrefetchViewportMessage({
            bbox: is_zoomed_viewport ? budget.fetchBbox : undefined,
            cacheVersion: cache_version,
            dataset,
            exactArea: budget.exactArea,
            exactBbox: is_zoomed_viewport ? budget.exactBbox : undefined,
            includeAliases: include_aliases,
            maxCities: req_cap,
            minPop: min_pop,
            viewportMaxCities: max_cities,
            year: next_years[i],
          }))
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
      clearRefTimeout(stream_debounce_ref)
    }
  }, [
    config?.dataset, config?.display_options?.prefer_least_diacritics, config?.enabled,
    config?.maxCities, config?.minPop, effective_date_key, effective_year, enable_viewport_streaming,
    is_playing, is_timeline_active_for_year, playback_speed, prebuilt_frame, projection,
    stadester_revision, view_state, worker_epoch,
  ])

  //4b. Idle off-thread full-year spatial prewarm so every subsequent pan/zoom/projection jump resolves in <1ms with zero HTTP
  useStadesterIdleYearPrewarm({
    dataset: effective_dataset, dateKey: effective_date_key, day: date_query.day,
    enableViewportStreaming: Boolean(enable_viewport_streaming && CLIENT_STADESTER_SCALING.enable_viewport_tiles),
    enabled: Boolean(config?.enabled), hasResult: has_result, includeAliases: effective_include_aliases,
    isOgCapture: is_og_capture, isPlaying: is_playing, minPop: effective_min_pop, month: date_query.month,
    prewarmTimerRef: prewarm_timer_ref, prewarmedKeyRef: prewarmed_key_ref,
    stadesterRevision: stadester_revision + worker_epoch, workerRef: worker_ref, year: effective_year,
  })

  //4c. Synchronous pre-React viewport dispatch so pan/zoom runs in parallel with React + Deck.gl
  let sync_dispatch_fn_ref = useRef<((arg0_proj: string, arg1_vs: any) => void) | null>(null)
  sync_dispatch_fn_ref.current = (arg0_proj: string, arg1_vs: any): void => {
    if (!worker_ref.current || !has_worker_data_ref.current || !config?.enabled || !arg1_vs || arg0_proj !== projection || is_playing)
      return
    let cur_prewarm_key = buildStadesterPrewarmKey(effective_dataset, effective_date_key, effective_min_pop, effective_include_aliases)
    let has_prewarmed_world = prewarmed_key_ref.current === cur_prewarm_key
    if (last_dispatched_year_ref.current !== effective_year || last_dispatched_date_key_ref.current !== effective_date_key)
      return
    if ((performance.now() - last_dispatch_ms_ref.current) < 16)
      return
    let next_view_key = buildStadesterViewKey(arg1_vs, window_w, window_h)
    if (next_view_key === last_dispatched_view_key_ref.current)
      return

    clearRefTimeout(debounce_timer_ref)
    let force_sync = Boolean(force_next_emit_ref.current || last_dispatched_data_ver_ref.current !== data_version_ref.current || last_dispatched_borders_ver_ref.current !== borders_version_ref.current)
    let next_req_id = ++req_id_ref.current
    force_next_emit_ref.current = false
    last_dispatched_data_ver_ref.current = data_version_ref.current
    last_dispatched_borders_ver_ref.current = borders_version_ref.current
    last_dispatch_ms_ref.current = performance.now()
    last_dispatched_view_key_ref.current = next_view_key
    worker_ref.current.postMessage(buildLayoutViewportMessage({
      config, dataset: effective_dataset, dateKey: effective_date_key,
      expectViewportStream: is_viewport_active_ref.current && !has_prewarmed_world,
      expectWorldStream: needs_world_worker_fetch && !has_prewarmed_world,
      forceEmit: force_sync, includePointsArray: include_points_array, isPlaying: false,
      knownLabelsSig: last_committed_labels_sig_ref.current, knownPickBaseGen: pick_base_gen_ref.current,
      maxCities: effective_max_cities, minPop: effective_min_pop, prefixedNationalLabels: prefixed_national_labels, projection, reqId: next_req_id,
      selectedCityKey: selected_city_key, targetYear: effective_year, viewState: arg1_vs, windowH: window_h, windowW: window_w,
    }))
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
    let resetLayoutState = function (): void {
      last_committed_labels_sig_ref.current = ''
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

    if (last_projection_ref.current !== projection) {
      last_projection_ref.current = projection
      last_rendered_frame_ref.current = null
      resetLayoutState()
    }

    if (!config?.enabled) {
      last_rendered_frame_ref.current = null
      resetLayoutState()
      set_visible_count(undefined)
      set_calculating_safe(false)
      set_stream_pending_safe(false)
      last_dispatched_cities_ref.current = null
      return
    }

    if (!worker_ref.current)
      return
    if (!has_worker_data_ref.current && !is_viewport_active)
      return

    let just_stopped_playing = was_playing_layout_ref.current && !is_playing
    was_playing_layout_ref.current = is_playing

    //Zero-stall fast path: pre-baked STADTL01 GPU frame already satisfied this playback year synchronously during render
    if (prebuilt_frame)
      return
    //If a STADTL01 batch is actively streaming for this playback year, wait for its arrival instead of dispatching a stale-year layout
    if (is_timeline_active_for_year)
      return

    let max_cities = effective_max_cities
    let view_key = buildStadesterViewKey(view_state, window_w, window_h)
    let cur_prewarm_key = buildStadesterPrewarmKey(effective_dataset, effective_date_key, effective_min_pop, effective_include_aliases)
    let has_prewarmed_world = prewarmed_key_ref.current === cur_prewarm_key
    let has_timeline_slice = isStadesterTimelineWindowCovered(effective_dataset, effective_year, effective_min_pop, max_cities, effective_include_aliases)
    let opts_key = buildStadesterOptsKey(config, {
      expectViewportStream: is_viewport_active && !has_prewarmed_world,
      expectWorldStream: needs_world_worker_fetch && !has_prewarmed_world,
      includePointsArray: include_points_array,
      maxCities: max_cities,
      minPop: effective_min_pop,
      prefixedNationalLabels: prefixed_national_labels,
      projection,
      selectedCityKey: selected_city_key,
    })
    let wire_changed = !is_viewport_active && !has_prewarmed_world && last_dispatched_wire_ref.current !== wire_buffer
    let data_ver_changed = last_dispatched_data_ver_ref.current !== data_version_ref.current
    let borders_ver_changed = last_dispatched_borders_ver_ref.current !== borders_version_ref.current
    let cities_changed_fallback = !wire_buffer && !has_prewarmed_world && last_dispatched_cities_ref.current !== cities
    let wire_matches_play = Boolean(
      is_playing && wire_buffer && !is_viewport_active && !has_prewarmed_world && !has_timeline_slice &&
      doesWireMetaMatch(wire_meta, effective_dataset, effective_year, effective_date_key, effective_min_pop, effective_include_aliases, true)
    )
    let layout_year = (wire_matches_play && wire_meta) ? wire_meta.year : effective_year
    let layout_date_key = (wire_matches_play && wire_meta) ? (wire_meta.dateKey || String(wire_meta.year)) : effective_date_key
    let is_waiting_for_wire = Boolean(!is_viewport_active && !has_prewarmed_world && !has_timeline_slice && !wire_matches_play && wire_meta && (wire_meta.year !== effective_year || (wire_meta.dateKey && wire_meta.dateKey !== effective_date_key)))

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
      just_stopped_playing ||
      wire_changed ||
      data_ver_changed ||
      borders_ver_changed ||
      cities_changed_fallback ||
      last_dispatched_year_ref.current !== layout_year ||
      last_dispatched_date_key_ref.current !== layout_date_key ||
      last_dispatched_opts_key_ref.current !== opts_key
    )

    //Skip redundant worker dispatches when neither style/data nor actual numeric camera coordinates changed
    if (!is_non_view_change && view_key === last_dispatched_view_key_ref.current)
      return

    let current_req_id = ++req_id_ref.current
    let force_for_data = Boolean(force_next_emit_ref.current || just_stopped_playing || wire_changed || data_ver_changed || borders_ver_changed)

    let dispatchLayout = function (): void {
      force_next_emit_ref.current = false
      last_dispatch_ms_ref.current = performance.now()
      last_dispatched_borders_ver_ref.current = borders_version_ref.current
      last_dispatched_data_ver_ref.current = data_version_ref.current
      last_dispatched_cities_ref.current = cities
      last_dispatched_wire_ref.current = wire_buffer
      last_dispatched_year_ref.current = layout_year
      last_dispatched_date_key_ref.current = layout_date_key
      last_dispatched_opts_key_ref.current = opts_key
      last_dispatched_view_key_ref.current = view_key
      if (is_non_view_change)
        set_calculating_safe(true)

      worker_ref.current?.postMessage(buildLayoutViewportMessage({
        config, dataset: effective_dataset, dateKey: layout_date_key,
        expectViewportStream: is_viewport_active && !has_prewarmed_world,
        expectWorldStream: needs_world_worker_fetch && !has_prewarmed_world,
        forceEmit: force_for_data, includePointsArray: include_points_array, isPlaying: is_playing,
        knownLabelsSig: last_committed_labels_sig_ref.current, knownPickBaseGen: pick_base_gen_ref.current, maxCities: max_cities, minPop: effective_min_pop,
        prefixedNationalLabels: prefixed_national_labels, projection, reqId: current_req_id, selectedCityKey: selected_city_key, targetYear: layout_year,
        viewState: view_state, windowH: window_h, windowW: window_w,
      }))
    }

    clearRefTimeout(debounce_timer_ref)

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
      clearRefTimeout(debounce_timer_ref)
    }
  }, [
    borders_data, cities, wire_buffer, wire_meta, effective_year, effective_date_key, playback_speed,
    config?.enabled, config?.bubbleSize, config?.colorMode, config?.dataset, config?.display_options,
    config?.growthPalette, config?.halo, config?.heuristicCulling, config?.filled, config?.labelCollision,
    config?.labelFontSize, config?.labelGuaranteedTopN, config?.labelPadding, config?.largeCityContrast, config?.maxCities, config?.minPop, config?.opacity, config?.populationPalette,
    config?.regionPalette, config?.selectedRegions, config?.excludedRegions, config?.showCapitals, config?.showLabels, enable_viewport_streaming,
    include_points_array, is_playing, is_timeline_active_for_year, prebuilt_frame, prefixed_national_labels, selected_city_key,
    stadester_revision, projection, view_state, window_h, window_w, worker_epoch,
  ])

  //Return statement
  if (prebuilt_frame) {
    last_committed_labels_sig_ref.current = ''
    let cur_snap = {
      binaryAttributes: prebuilt_frame.binaryAttributes,
      labels: prebuilt_frame.labels,
      points: prebuilt_frame.points,
      projection,
      renderedMaxCities: prebuilt_frame.renderedMaxCities,
      renderedYear: prebuilt_frame.renderedYear,
      visibleCount: prebuilt_frame.visibleCount,
    }
    last_rendered_frame_ref.current = cur_snap
    return {
      binaryAttributes: cur_snap.binaryAttributes, hasResult: true, isBordersPending: false, isCalculating: false,
      isTimelinePending: timeline_prebake.isTimelinePending, isViewportStreamPending: false,
      labels: cur_snap.labels, pickTable: undefined, points: cur_snap.points || EMPTY_WORKER_POINTS,
      reconciledInWorker: true, renderedDateKey: effective_date_key,
      renderedMaxCities: cur_snap.renderedMaxCities, renderedYear: cur_snap.renderedYear,
      selectedCityPoint: null, snappedYear: timeline_prebake.snappedYear, visibleCount: cur_snap.visibleCount,
    }
  }

  let held_frame = last_rendered_frame_ref.current
  let has_live_frame = Boolean(has_result && rendered_year !== null && (binary_attributes || (include_points_array && points.length > 0)))
  let live_is_stale_vs_held = Boolean(
    held_frame && (!has_live_frame || (rendered_year! < held_frame.renderedYear && held_frame.renderedYear <= effective_year))
  )
  let can_hold_frame = Boolean(
    held_frame && config?.enabled &&
    held_frame.projection === projection &&
    (!include_points_array || (held_frame.points && held_frame.points.length > 0)) &&
    (live_is_stale_vs_held || (!is_playing && rendered_year !== effective_year))
  )
  if (can_hold_frame && held_frame) {
    last_committed_labels_sig_ref.current = ''
    //Preserve the present rendered keyframe during buffering or pause instead of snapping back to the pre-playback start frame
    return {
      binaryAttributes: held_frame.binaryAttributes, hasResult: true,
      isCalculating: !is_playing && (is_calculating || is_stream_pending),
      isTimelinePending: timeline_prebake.isTimelinePending,
      labels: held_frame.labels, pickTable: undefined, points: held_frame.points || EMPTY_WORKER_POINTS,
      reconciledInWorker: true, renderedDateKey: effective_date_key,
      renderedMaxCities: held_frame.renderedMaxCities, renderedYear: held_frame.renderedYear,
      selectedCityPoint: null, snappedYear: timeline_prebake.snappedYear, visibleCount: held_frame.visibleCount,
    }
  }

  if (config?.enabled && has_result && rendered_year !== null && (binary_attributes || (include_points_array && points.length > 0))) {
    last_rendered_frame_ref.current = {
      binaryAttributes: binary_attributes, labels, points: include_points_array ? points : undefined, projection,
      renderedMaxCities: rendered_max_cities, renderedYear: rendered_year, visibleCount: visible_count,
    }
  }

  let cur_prewarm_ret_key = buildStadesterPrewarmKey(effective_dataset, effective_date_key, effective_min_pop, effective_include_aliases)
  let expected_stream_key = `${is_zoomed_viewport ? 'bbox' : 'world'}:${effective_dataset}:${effective_date_key}:${effective_min_pop}:${effective_include_aliases ? 1 : 0}`
  let is_borders_pending = Boolean(
    config?.enabled && !is_playing && borders_data &&
    (borders_data.year === undefined || Math.floor(borders_data.year) === effective_year) &&
    last_sent_borders_ref.current !== borders_data &&
    computeBordersContextSignature(borders_data) !== last_borders_sig_ref.current
  )
  let is_vp_stream_pending = Boolean(
    config?.enabled && is_viewport_active && prewarmed_key_ref.current !== cur_prewarm_ret_key &&
    (is_stream_pending || stream_completed_key !== expected_stream_key)
  )

  return {
    binaryAttributes: binary_attributes, hasResult: has_result, isBordersPending: is_borders_pending,
    isCalculating: is_calculating || is_stream_pending, isTimelinePending: timeline_prebake.isTimelinePending,
    isViewportStreamPending: is_vp_stream_pending,
    labels, pickTable: pick_table, points, reconciledInWorker: reconciled_in_worker,
    renderedDateKey: rendered_date_key, renderedMaxCities: rendered_max_cities,
    renderedYear: rendered_year, selectedCityPoint: selected_city_point, snappedYear: timeline_prebake.snappedYear,
    visibleCount: visible_count,
  }
}
