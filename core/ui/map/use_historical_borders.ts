import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import type { SubadminBinarySlice } from '@framework/atlas/dvsb_format.ts'
import { onBordersUpdate } from '@framework/config/config_hot_reload'
import { normaliseBorderDatasetId, type ProjectionType, type UnifiedBorderTierConfig } from '@framework/geopng/types.ts'
import { resolveStadesterPlaybackWindow, snapYearToAlignedWindow } from '@framework/stadester/stadester_timeline_registry.ts'
import { UfDate } from '@framework/utils/uf_date'
import {
  buildAtlasTimelineUrl, clearClientBordersCache, client_borders_cache,
  client_borders_cache_meta, computeOverscanBBox, deleteClientBordersCacheEntry,
  findBestMonotonicCachedBorder, findCoveringClientBordersEntry,
  type HistoricalBordersCollection, isAtlasTimelineWindowCached, isBinaryBorderDataset,
  isLoadedBorderStateCovering, isSubadminBorderDataset, parseStrokeHexRgba,
  resolveCanonicalSubadminQueryZoom, resolveSubadminZoomTag, setClientBordersCacheEntry,
  type SubadminLoadedState, wrapBinarySliceAsBordersCollection,
} from './historical_borders_cache.ts'
import { fetchHistoricalBordersAsync } from './historical_borders_fetch.ts'
import {
  type BorderTargetHead, buildBorderCommitCandidate, buildDisplayedBorderState,
  type DisplayedBorderState, evaluateBorderFrameCommit, isBorderBboxCovering,
  resolveBorderTimestamp, shouldAbortInFlightBorderFetch,
} from './historical_borders_frame_gate.ts'
import { clearStandbyGpuTimelinePools, setStandbyGpuTimelinePool } from './historical_borders_gpu_pool.ts'
import {
  fetchAndDecodeTimelineInWorker, updateBordersTimelinePriorityYear,
} from './use_atlas_borders_worker.ts'

export { clearClientBordersCache, fetchHistoricalBordersAsync, type HistoricalBordersCollection, isBinaryBorderDataset, isSubadminBorderDataset }

export interface HistoricalBordersHookResult {
  bordersData: {
    binary?: SubadminBinarySlice
    count?: number
    date?: string
    features: HistoricalBorderFeature[]
    tag?: string
    type: 'FeatureCollection'
    year?: number
    [key: string]: any
  } | null
  domain: [number, number] | null
  error: string | null
  isLoading: boolean
  source: 'naissance' | null
  year: number
}

/**
 * Race-free React hook to asynchronously fetch, cache, and contain-skip historical borders
 * using monotonic request epochs, canonical LOD zoom bucketing, and overscan bbox containment.
 */
export let useHistoricalBorders = function (
  arg0_active_layer_id?: string | null,
  arg1_timeline_year: number = 1950,
  arg2_enabled: boolean = false,
  arg3_dataset?: string,
  arg4_options?: {
    bbox?: [number, number, number, number]
    isMobile?: boolean
    isOgCapture?: boolean
    isPlaying?: boolean
    playbackSpeed?: number
    playbackYearsPerSec?: number
    projection?: ProjectionType
    snapToKeyframes?: boolean
    strokeColor?: string
    unifiedTiers?: UnifiedBorderTierConfig
    zoom?: number
  } | boolean
): HistoricalBordersHookResult {
  //Convert from parameters
  let active_layer_id = arg0_active_layer_id
  let custom_dataset = arg3_dataset
  let enabled = arg2_enabled
  let options = (typeof arg4_options === 'object' && arg4_options !== null) ? arg4_options : { isPlaying: Boolean(arg4_options) }
  let timeline_year = arg1_timeline_year

  //Declare local instance variables
  let active_controller_ref = useRef<AbortController | null>(null)
  let active_fetch_ref = useRef<boolean>(false)
  let borders_data: HistoricalBordersHookResult['bordersData']
  let cache_key: string
  let dataset = normaliseBorderDatasetId(
    custom_dataset || (active_layer_id && active_layer_id.includes('border') ? active_layer_id : undefined),
    'dejure_borders'
  )
  let debounce_timer_ref = useRef<NodeJS.Timeout | null>(null)
  let domain: [number, number] | null
  let effective_day: number
  let effective_month: number
  let effective_year: number
  let error: string | null
  let has_loaded_ref = useRef<boolean>(false)
  let in_flight_target_key_ref = useRef<string>('')
  let in_flight_target_ref = useRef<BorderTargetHead | null>(null)
  let is_active: boolean
  let is_active_ref = useRef<boolean>(false)
  let is_loading: boolean
  let is_mobile = Boolean(options.isMobile)
  let is_og_capture = Boolean(options.isOgCapture)
  let is_playing = Boolean(options.isPlaying)
  let playback_speed = options.playbackSpeed ?? 1
  let playback_years_per_sec = options.playbackYearsPerSec
  let active_timeline_window_ref = useRef<{ dataset: string; end: number; end_ts?: number; key: string; mode: 'idle_prewarm' | 'playback' | 'prefetch' | 'subannual'; received_first_batch: boolean; start: number; start_ts?: number; started_ms: number; zoom_tag: string } | null>(null)
  let subannual_pack_coverage_ref = useRef<{ dataset: string; end_ts: number; start_ts: number; zoom_tag: string } | null>(null)
  let completed_timeline_keys_ref = useRef<Set<string>>(new Set())
  let failed_timeline_keys_ref = useRef<Set<string>>(new Set())
  let last_displayed_borders_ref = useRef<DisplayedBorderState | null>(null)
  let timeline_ctrl_ref = useRef<AbortController | null>(null)
  let timeline_epoch_ref = useRef<number>(0)
  let timeline_in_flight_ref = useRef<Set<string>>(new Set())
  let latest_target_ref = useRef<BorderTargetHead>({
    bbox_key: '',
    cache_key: '',
    dataset,
    day: 1,
    is_annual_playback: false,
    is_playing: false,
    month: 1,
    raw_target_ts: 0,
    target_ts: 0,
    year: 1950,
    zoom_tag: '',
  })
  let last_dispatch_ms_ref = useRef<number>(0)
  let loaded_state_ref = useRef<SubadminLoadedState | null>(null)
  let prev_annual_playback_ref = useRef<boolean>(false)
  let prev_dataset_ref = useRef<string>(dataset)
  let prev_date_key_ref = useRef<string>('')
  let prev_zoom_tag_ref = useRef<string>('')
  let pump_queue: () => void
  let rendered_key_ref = useRef<string>('')
  let request_epoch_ref = useRef<number>(0)
  let schedule_tl_prefetch_ref = useRef<() => void>(() => {})
  let tl_playback_state_ref = useRef<{ active: boolean; year: number }>({ active: false, year: 1950 })
  let set_borders_data: React.Dispatch<React.SetStateAction<HistoricalBordersHookResult['bordersData']>>
  let set_domain: React.Dispatch<React.SetStateAction<[number, number] | null>>
  let set_error: React.Dispatch<React.SetStateAction<string | null>>
  let set_is_loading: React.Dispatch<React.SetStateAction<boolean>>
  let set_source: React.Dispatch<React.SetStateAction<'naissance' | null>>
  let _snap_to_keyframes = Boolean(options.snapToKeyframes)
  let source: 'naissance' | null
  let was_playing_ref = useRef<boolean>(is_playing)

  //Function body
  ;[borders_data, set_borders_data] = useState<HistoricalBordersHookResult['bordersData']>(null)
  ;[domain, set_domain] = useState<[number, number] | null>(null)
  ;[error, set_error] = useState<string | null>(null)
  ;[is_loading, set_is_loading] = useState<boolean>(false)
  ;[source, set_source] = useState<'naissance' | null>(null)

  is_active =
    enabled ||
    active_layer_id === 'dejure_borders' ||
    active_layer_id === 'defacto_borders' ||
    active_layer_id === 'statistical_borders' ||
    active_layer_id === 'detailed_borders' ||
    active_layer_id === 'simplified_borders' ||
    Boolean(active_layer_id && active_layer_id.includes('border'))
  is_active_ref.current = is_active

  let is_binary_ds = isBinaryBorderDataset(dataset)
  let is_subadmin = isSubadminBorderDataset(dataset)
  let raw_zoom = options.zoom ?? 2
  let min_z0 = options.unifiedTiers ? (options.unifiedTiers.adm0Visible === false ? 999 : options.unifiedTiers.adm0MinZoom) : undefined
  let min_z1 = options.unifiedTiers ? (options.unifiedTiers.adm1Visible === false ? 999 : options.unifiedTiers.adm1MinZoom) : undefined
  let min_z2 = options.unifiedTiers ? (options.unifiedTiers.adm2Visible === false ? 999 : options.unifiedTiers.adm2MinZoom) : undefined
  let min_z3 = options.unifiedTiers ? (options.unifiedTiers.adm3Visible === false ? 999 : options.unifiedTiers.adm3MinZoom) : undefined
  let zoom_tag = resolveSubadminZoomTag(dataset, raw_zoom, min_z0, min_z1, min_z2, min_z3)
  let quant_zoom = is_binary_ds ? resolveCanonicalSubadminQueryZoom(dataset, raw_zoom, min_z0, min_z1, min_z2, min_z3) : undefined
  let overscan_bbox = is_binary_ds ? computeOverscanBBox(options.bbox, dataset, raw_zoom) : undefined
  let overscan_bbox_key = overscan_bbox ? overscan_bbox.join(',') : ''
  let overscan_bbox_ref = useRef<[number, number, number, number] | undefined>(overscan_bbox)
  overscan_bbox_ref.current = overscan_bbox
  //Use compact 20-year DVTL1 buckets on zoomed Subadmin or dense ADM2/ADM3 so packs stay within client LRU limits
  let use_short_tl_window = Boolean(is_subadmin && (dataset === 'adm2_borders' || dataset === 'adm3_borders' || (overscan_bbox_key !== '' && overscan_bbox_key !== '-180,-90,180,90')))

  let is_annual_playback = Boolean(is_playing && playback_speed > 0.1)
  let date_fields = useMemo(() => {
    let d_obj = UfDate.fromFractionalYear(timeline_year)
    let raw_year = d_obj.year
    let e_year = raw_year
    if (is_annual_playback && is_binary_ds) {
      let win = resolveStadesterPlaybackWindow(raw_year, is_mobile, use_short_tl_window, playback_years_per_sec)
      if (win.step > 1)
        e_year = snapYearToAlignedWindow(raw_year, win)
    }
    let e_month = is_annual_playback ? 1 : (is_subadmin ? d_obj.month : ((e_year < 1886) ? 1 : d_obj.month))
    let e_day = is_annual_playback ? 1 : (is_subadmin ? d_obj.day : ((e_year < 1886) ? 1 : d_obj.day))
    let raw_ts = UfDate.getTimestamp({ day: d_obj.day, hour: 0, minute: 0, month: d_obj.month, year: raw_year })
    let t_ts = UfDate.getTimestamp({ day: e_day, hour: 0, minute: 0, month: e_month, year: e_year })
    return { e_day, e_month, e_year, raw_ts, t_ts }
  }, [is_annual_playback, is_binary_ds, is_mobile, is_subadmin, playback_years_per_sec, timeline_year, use_short_tl_window])
  effective_year = date_fields.e_year
  effective_month = date_fields.e_month
  effective_day = date_fields.e_day
  let raw_target_ts = date_fields.raw_ts
  let target_ts = date_fields.t_ts
  tl_playback_state_ref.current.active = Boolean(is_active && is_binary_ds && is_annual_playback)
  tl_playback_state_ref.current.year = effective_year

  cache_key = is_binary_ds
    ? `${dataset}:${effective_year}-${effective_month}-${effective_day}:${zoom_tag}:${overscan_bbox_key}`
    : `${dataset}:${effective_year}-${effective_month}-${effective_day}`
  let viewport_bbox_key = options.bbox ? options.bbox.join(',') : ''

  //Keep latest_target_ref synced synchronously during render so async worker/fetch callbacks NEVER read a stale head
  let head_target: BorderTargetHead = {
    bbox: overscan_bbox,
    bbox_key: overscan_bbox_key,
    cache_key,
    dataset,
    day: effective_day,
    is_annual_playback,
    is_playing,
    minZoomAdm0: min_z0,
    minZoomAdm1: min_z1,
    minZoomAdm2: min_z2,
    minZoomAdm3: min_z3,
    month: effective_month,
    projection: options.projection,
    raw_target_ts,
    stroke_color: options.strokeColor,
    target_ts,
    viewport_bbox: options.bbox,
    year: effective_year,
    zoom: quant_zoom,
    zoom_tag,
  }
  latest_target_ref.current = head_target

  let abort_active_single_fetch = useCallback(function (): void {
    request_epoch_ref.current++
    if (active_controller_ref.current) {
      try {
        active_controller_ref.current.abort()
      } catch {}
      active_controller_ref.current = null
    }
    active_fetch_ref.current = false
    in_flight_target_key_ref.current = ''
    in_flight_target_ref.current = null
  }, [])

  let abort_active_timeline_fetch = useCallback(function (): void {
    timeline_epoch_ref.current++
    if (timeline_ctrl_ref.current) {
      try {
        timeline_ctrl_ref.current.abort()
      } catch {}
      timeline_ctrl_ref.current = null
    }
    timeline_in_flight_ref.current.clear()
    active_timeline_window_ref.current = null
  }, [])

  pump_queue = useCallback(function () {
    let target = latest_target_ref.current
    if (!is_active_ref.current)
      return
    if (typeof window !== 'undefined' && (window as any).__renderDriverIsPreroll)
      return
    let is_bin = isBinaryBorderDataset(target.dataset)

    //Compute freshest already-cached valid frame up to current head for head-recency gating & stale-fetch abortion
    let freshest_cached_hit = is_bin
      ? findBestMonotonicCachedBorder(
        target.dataset,
        target.zoom_tag,
        target.bbox_key,
        target.target_ts,
        -Infinity,
        target.viewport_bbox,
        target.is_playing
      )
      : null
    let freshest_cached_ts = freshest_cached_hit ? freshest_cached_hit.timestamp : -Infinity

    //Mid-year annual play start: if already displaying a later date in the same year, hold it cleanly without fetching Jan 1
    let disp_now = last_displayed_borders_ref.current
    if (
      target.is_playing &&
      target.is_annual_playback &&
      disp_now &&
      disp_now.dataset === target.dataset &&
      disp_now.zoom_tag === target.zoom_tag &&
      isBorderBboxCovering(disp_now.loaded_bbox, target.viewport_bbox) &&
      disp_now.timestamp > target.target_ts &&
      disp_now.timestamp <= Math.max(target.target_ts, target.raw_target_ts)
    ) {
      if (active_fetch_ref.current && shouldAbortInFlightBorderFetch(in_flight_target_ref.current, target, disp_now, freshest_cached_ts))
        abort_active_single_fetch()
      return
    }

    if (rendered_key_ref.current === target.cache_key && client_borders_cache.has(target.cache_key)) {
      if (active_fetch_ref.current && in_flight_target_key_ref.current !== target.cache_key)
        abort_active_single_fetch()
      return
    }

    //0. Overscan viewport + temporal validity containment skip for all binary border datasets
    if (is_bin && isLoadedBorderStateCovering(loaded_state_ref.current, target.dataset, target.zoom_tag, target.viewport_bbox, target.target_ts)) {
      rendered_key_ref.current = loaded_state_ref.current!.slice_key
      if (active_fetch_ref.current && shouldAbortInFlightBorderFetch(in_flight_target_ref.current, target, disp_now, freshest_cached_ts))
        abort_active_single_fetch()
      return
    }

    //1. Instant client-side exact or covering spatial-temporal cache hit
    let cached_hit: HistoricalBordersCollection | undefined = undefined
    let cached_meta: SubadminLoadedState | undefined = undefined
    let resolved_key = target.cache_key
    if (client_borders_cache.has(target.cache_key)) {
      cached_hit = client_borders_cache.get(target.cache_key)!
      cached_meta = client_borders_cache_meta.get(target.cache_key)
    } else if (is_bin) {
      let covering = findCoveringClientBordersEntry(target.dataset, target.zoom_tag, target.viewport_bbox, target.target_ts, target.is_playing)
      if (covering) {
        cached_hit = covering.coll
        cached_meta = covering.meta
        resolved_key = covering.meta.slice_key
      }
    }

    if (cached_hit) {
      if ((cached_hit.features && cached_hit.features.length > 0) || cached_hit.binary || target.year < -3000 || is_bin) {
        let coll = (cached_hit as any).collection || {
          binary: cached_hit.binary,
          count: cached_hit.count,
          date: cached_hit.date || cached_hit.features[0]?.properties?.date,
          features: cached_hit.features,
          tag: resolved_key,
          type: 'FeatureCollection',
          year: cached_hit.year,
        }
        let hit_bbox = cached_meta?.loaded_bbox || target.bbox
        let cand = buildBorderCommitCandidate(coll, target.dataset, target.zoom_tag, resolved_key, target.target_ts, hit_bbox)
        let decision = evaluateBorderFrameCommit(cand, target, last_displayed_borders_ref.current, freshest_cached_ts)
        if (active_fetch_ref.current && in_flight_target_key_ref.current !== resolved_key)
          abort_active_single_fetch()
        if (decision.allow || !last_displayed_borders_ref.current || !target.is_playing) {
          rendered_key_ref.current = resolved_key
          has_loaded_ref.current = true
          if (cached_hit.binary && hit_bbox) {
            loaded_state_ref.current = cached_meta || {
              dataset: target.dataset,
              loaded_bbox: hit_bbox,
              slice_key: resolved_key,
              valid_from_ts: cached_hit.binary.valid_from_ts,
              valid_until_ts: cached_hit.binary.valid_until_ts,
              zoom_tag: target.zoom_tag,
            }
          }
          if (decision.allow) {
            last_displayed_borders_ref.current = buildDisplayedBorderState(
              coll, target.dataset, target.zoom_tag, resolved_key, target.target_ts,
              cached_hit.domain, cached_hit.source, hit_bbox
            )
          }
          //During playback, resolved_borders_data already returned the cached slice synchronously during render; skip redundant setState churn
          if (!target.is_playing || !cached_hit.binary) {
            set_borders_data(coll)
            set_domain(cached_hit.domain)
            set_source(cached_hit.source)
            set_is_loading(false)
            set_error(null)
          }
        }
        return
      }
      deleteClientBordersCacheEntry(resolved_key)
    }

    //1b. Skip duplicate per-slice borders.bin briefly while a covering annual or sub-annual DVTL1 pack is actively arriving,
    //but never starve the playhead if a pack takes longer than 1,5 s (or 12 s in deterministic RenderDriver mode)
    let active_tl = active_timeline_window_ref.current
    let active_tl_age = active_tl ? (Date.now() - active_tl.started_ms) : 0
    let is_render_driver_win = typeof window !== 'undefined' && Boolean((window as any).__dataviewRenderDriver)
    let active_tl_wait_ms = is_render_driver_win ? 12000 : 1500
    if (
      is_bin &&
      (has_loaded_ref.current || is_render_driver_win) &&
      target.is_playing &&
      active_tl &&
      active_tl.mode !== 'idle_prewarm' &&
      active_tl_age < active_tl_wait_ms &&
      active_tl.dataset === target.dataset &&
      active_tl.zoom_tag === target.zoom_tag &&
      (
        (target.is_annual_playback && active_tl.mode !== 'subannual' && target.year >= active_tl.start && target.year <= active_tl.end) ||
        (!target.is_annual_playback && active_tl.mode === 'subannual' && active_tl.start_ts !== undefined && target.target_ts >= active_tl.start_ts && target.year <= active_tl.end)
      )
    ) {
      return
    }

    //2. Deduplicate or cancel obsolete in-flight fetch safely via monotonic epoch
    if (active_fetch_ref.current) {
      if (in_flight_target_key_ref.current === target.cache_key)
        return
      if (shouldAbortInFlightBorderFetch(in_flight_target_ref.current, target, last_displayed_borders_ref.current, freshest_cached_ts))
        abort_active_single_fetch()
      else
        return
    }

    //3. Dispatch single in-flight network request guarded by monotonic request epoch
    let my_epoch = ++request_epoch_ref.current
    last_dispatch_ms_ref.current = Date.now()
    active_fetch_ref.current = true
    let controller = new AbortController()
    active_controller_ref.current = controller

    let current_target = target
    let target_key = target.cache_key
    in_flight_target_key_ref.current = target_key
    in_flight_target_ref.current = current_target
    if (!has_loaded_ref.current)
      set_is_loading(true)

    fetchHistoricalBordersAsync(
      current_target.dataset,
      current_target.year,
      current_target.month,
      current_target.day,
      controller.signal,
      {
        bbox: current_target.bbox,
        isPlaying: current_target.is_playing,
        minZoomAdm0: current_target.minZoomAdm0,
        minZoomAdm1: current_target.minZoomAdm1,
        minZoomAdm2: current_target.minZoomAdm2,
        minZoomAdm3: current_target.minZoomAdm3,
        projection: current_target.projection,
        strokeColor: current_target.stroke_color,
        zoom: current_target.zoom,
      }
    )
      .then((arg0_data) => {
        if (request_epoch_ref.current !== my_epoch || !is_active_ref.current)
          return

        active_fetch_ref.current = false
        active_controller_ref.current = null
        in_flight_target_key_ref.current = ''
        in_flight_target_ref.current = null

        let coll = (arg0_data as any).collection || {
          binary: arg0_data.binary,
          count: arg0_data.count,
          date: arg0_data.date || arg0_data.features[0]?.properties?.date,
          features: arg0_data.features,
          tag: target_key,
          type: 'FeatureCollection',
          year: arg0_data.year,
        }

        let head_now = latest_target_ref.current
        let head_is_bin = isBinaryBorderDataset(head_now.dataset)
        let freshest_now = head_is_bin
          ? findBestMonotonicCachedBorder(
            head_now.dataset,
            head_now.zoom_tag,
            head_now.bbox_key,
            head_now.target_ts,
            -Infinity,
            head_now.viewport_bbox,
            head_now.is_annual_playback
          )
          : null
        let freshest_now_ts = freshest_now ? freshest_now.timestamp : -Infinity
        let cand = buildBorderCommitCandidate(coll, current_target.dataset, current_target.zoom_tag, target_key, current_target.target_ts, current_target.bbox)
        let decision = evaluateBorderFrameCommit(cand, head_now, last_displayed_borders_ref.current, freshest_now_ts)

        if (decision.allow) {
          rendered_key_ref.current = target_key
          has_loaded_ref.current = true
          if (arg0_data.binary && current_target.bbox) {
            loaded_state_ref.current = {
              dataset: current_target.dataset, loaded_bbox: current_target.bbox, slice_key: target_key,
              valid_from_ts: arg0_data.binary.valid_from_ts, valid_until_ts: arg0_data.binary.valid_until_ts,
              zoom_tag: current_target.zoom_tag,
            }
          }
          last_displayed_borders_ref.current = buildDisplayedBorderState(
            coll, current_target.dataset, current_target.zoom_tag, target_key, current_target.target_ts,
            arg0_data.domain, arg0_data.source, current_target.bbox
          )
          set_borders_data(coll)
          set_domain(arg0_data.domain)
          set_source(arg0_data.source)
          set_is_loading(false)
          set_error(null)
        } else if (decision.reason === 'superseded-by-fresher-cache' && freshest_now && (freshest_now.coll as any).collection) {
          //If a strictly fresher valid slice is already cached closer to the head, commit THAT slice instead of the stale response
          let fresh_coll = (freshest_now.coll as any).collection
          let fresh_bbox = freshest_now.meta?.loaded_bbox || head_now.bbox
          let fresh_cand = buildBorderCommitCandidate(fresh_coll, head_now.dataset, head_now.zoom_tag, freshest_now.key, freshest_now.timestamp, fresh_bbox)
          if (evaluateBorderFrameCommit(fresh_cand, head_now, last_displayed_borders_ref.current, freshest_now_ts).allow) {
            rendered_key_ref.current = freshest_now.key
            has_loaded_ref.current = true
            if (freshest_now.coll.binary && fresh_bbox) {
              loaded_state_ref.current = freshest_now.meta || {
                dataset: head_now.dataset, loaded_bbox: fresh_bbox, slice_key: freshest_now.key,
                valid_from_ts: freshest_now.coll.binary.valid_from_ts, valid_until_ts: freshest_now.coll.binary.valid_until_ts,
                zoom_tag: head_now.zoom_tag,
              }
            }
            last_displayed_borders_ref.current = buildDisplayedBorderState(
              fresh_coll, head_now.dataset, head_now.zoom_tag, freshest_now.key, freshest_now.timestamp,
              freshest_now.coll.domain, freshest_now.coll.source, fresh_bbox
            )
            set_borders_data(fresh_coll)
            set_domain(freshest_now.coll.domain)
            set_source(freshest_now.coll.source)
            set_is_loading(false)
            set_error(null)
          }
        } else if (has_loaded_ref.current) {
          set_is_loading(false)
        }

        let next_target = latest_target_ref.current
        if (is_active_ref.current && next_target.cache_key !== target_key)
          pump_queue()
      })
      .catch((arg0_err: any) => {
        //Stale/superseded epoch must NEVER overwrite newer in-flight refs or trigger extra requests
        if (request_epoch_ref.current !== my_epoch)
          return

        active_fetch_ref.current = false
        active_controller_ref.current = null
        in_flight_target_key_ref.current = ''
        in_flight_target_ref.current = null

        if (arg0_err?.name === 'AbortError') {
          if (is_active_ref.current && (latest_target_ref.current.cache_key !== target_key || !controller.signal.aborted)) {
            setTimeout(() => {
              if (request_epoch_ref.current === my_epoch && is_active_ref.current)
                pump_queue()
            }, 150)
          }
          return
        }

        console.error('[useHistoricalBorders] Failed to load borders:', arg0_err)
        set_error(arg0_err?.message || 'Error loading historical borders')
        set_is_loading(false)
      })
  }, [abort_active_single_fetch])

  useEffect(() => {
    if (!is_active) {
      abort_active_single_fetch()
      abort_active_timeline_fetch()
      has_loaded_ref.current = false
      last_displayed_borders_ref.current = null
      loaded_state_ref.current = null
      rendered_key_ref.current = ''
      set_borders_data(null)
      set_is_loading(false)
      set_error(null)
      return
    }

    let dataset_changed = prev_dataset_ref.current !== dataset
    prev_dataset_ref.current = dataset
    if (dataset_changed) {
      abort_active_single_fetch()
      abort_active_timeline_fetch()
      last_displayed_borders_ref.current = null
      loaded_state_ref.current = null
    }

    let zoom_changed = prev_zoom_tag_ref.current !== '' && prev_zoom_tag_ref.current !== zoom_tag
    prev_zoom_tag_ref.current = zoom_tag
    if (zoom_changed)
      abort_active_timeline_fetch()

    let annual_changed = prev_annual_playback_ref.current !== is_annual_playback
    prev_annual_playback_ref.current = is_annual_playback
    //Abort any running annual DVTL1 stream when switching between annual and sub-annual playback so packs never contend
    if (
      annual_changed ||
      (is_playing && !is_annual_playback && active_timeline_window_ref.current !== null && active_timeline_window_ref.current.mode !== 'subannual')
    ) {
      abort_active_timeline_fetch()
      subannual_pack_coverage_ref.current = null
    }

    let cur_date_key = `${effective_year}-${effective_month}-${effective_day}`
    let date_changed = prev_date_key_ref.current !== '' && prev_date_key_ref.current !== cur_date_key
    prev_date_key_ref.current = cur_date_key

    let just_stopped = was_playing_ref.current && !is_playing
    was_playing_ref.current = is_playing

    //Abort obsolete in-flight single-slice fetch immediately (even before debounce when scrubbing/pausing)
    if (active_fetch_ref.current && shouldAbortInFlightBorderFetch(in_flight_target_ref.current, latest_target_ref.current, last_displayed_borders_ref.current))
      abort_active_single_fetch()

    //0. Fast containment skip (zero debounce, zero fetch)
    if (!dataset_changed && is_binary_ds && isLoadedBorderStateCovering(loaded_state_ref.current, dataset, zoom_tag, options.bbox, target_ts))
      return

    //1. Instant client-side exact or spatial-temporal covering cache hit
    if (
      client_borders_cache.has(cache_key) ||
      (is_binary_ds && findCoveringClientBordersEntry(dataset, zoom_tag, options.bbox, target_ts, is_annual_playback) !== null)
    ) {
      if (debounce_timer_ref.current)
        clearTimeout(debounce_timer_ref.current)
      pump_queue()
      return
    }

    //2. Execute immediately on idle initial load, playback stop, dataset switch, or discrete idle date jump
    let is_idle_date_jump = Boolean(
      date_changed &&
      !is_playing &&
      !active_fetch_ref.current &&
      (Date.now() - last_dispatch_ms_ref.current) >= 120
    )
    if ((!has_loaded_ref.current && !active_fetch_ref.current) || just_stopped || dataset_changed || is_idle_date_jump) {
      if (debounce_timer_ref.current)
        clearTimeout(debounce_timer_ref.current)
      pump_queue()
      return
    }

    //3. If playing, pump queue immediately (single-flight concurrency prevents flooding)
    if (is_playing) {
      pump_queue()
      return
    }

    //4. Debounce continuous panning/scrubbing (crisp on desktop, calmer on mobile to avoid pinch abort loops)
    if (debounce_timer_ref.current)
      clearTimeout(debounce_timer_ref.current)
    debounce_timer_ref.current = setTimeout(() => {
      pump_queue()
    }, is_mobile ? 100 : 40)

    return () => {
      if (debounce_timer_ref.current)
        clearTimeout(debounce_timer_ref.current)
    }
  }, [abort_active_single_fetch, abort_active_timeline_fetch, cache_key, dataset, effective_day, effective_month, effective_year, is_active, is_annual_playback, is_mobile, is_playing, pump_queue, viewport_bbox_key, zoom_tag])

  //Proactively stream deduplicated DVTL1 timeline windows (1 HTTP request for up to 80 years, 20 years when zoomed)
  let request_timeline_window = useCallback((
    arg0_start: number,
    arg1_end: number,
    arg2_step: number = 1,
    arg3_mode: 'idle_prewarm' | 'playback' | 'prefetch' = 'playback'
  ): 'busy' | 'covered' | 'dispatched' => {
    let mode = arg3_mode
    let is_prefetch = mode === 'prefetch'
    let s_y = Math.max(-10000, Math.min(2026, arg0_start))
    let e_y = Math.max(s_y, Math.min(2026, arg1_end))
    let step = Math.max(1, Math.min(200, Math.round(arg2_step)))
    let tl_key = `${dataset}:${s_y}-${e_y}:s${step}:${zoom_tag}:${overscan_bbox_key}:${options.projection || 'Mercator'}`
    if (failed_timeline_keys_ref.current.has(tl_key))
      return 'busy'
    if (isAtlasTimelineWindowCached({
      completed_keys: completed_timeline_keys_ref.current, current_year: tl_playback_state_ref.current.year,
      dataset, end_y: e_y, overscan_bbox_key, start_y: s_y, step, tl_key, zoom_tag,
    })) {
      return 'covered'
    }
    if (timeline_in_flight_ref.current.has(tl_key))
      return 'busy'
    if ((is_prefetch || mode === 'idle_prewarm') && timeline_in_flight_ref.current.size > 0)
      return 'busy'

    //Cancel any superseded DVTL1 timeline pack so stale windows/viewports never pile up behind the playhead
    if (timeline_ctrl_ref.current) {
      try { timeline_ctrl_ref.current.abort() } catch {}
      timeline_ctrl_ref.current = null
    }
    timeline_in_flight_ref.current.clear()
    timeline_in_flight_ref.current.add(tl_key)
    let my_tl_epoch = ++timeline_epoch_ref.current

    let cur_overscan = overscan_bbox_ref.current
    let url = buildAtlasTimelineUrl({
      dataset, end_y: e_y, is_subadmin, min_z0, min_z1, min_z2, min_z3,
      overscan_bbox_key: cur_overscan ? overscan_bbox_key : '', quant_zoom, start_y: s_y, step,
    })

    let stroke_rgba = parseStrokeHexRgba(options.strokeColor)
    let ctrl = new AbortController()
    timeline_ctrl_ref.current = ctrl
    let win_bbox: [number, number, number, number] = cur_overscan ? [...cur_overscan] as [number, number, number, number] : [-180, -90, 180, 90]
    if (!is_prefetch || !active_timeline_window_ref.current)
      active_timeline_window_ref.current = { dataset, end: e_y, key: tl_key, mode, received_first_batch: false, start: s_y, started_ms: Date.now(), zoom_tag }

    void fetchAndDecodeTimelineInWorker({
      maxPoolVerts: is_mobile ? 450000 : 900000,
      onBatch: (arg0_slices) => {
        if (timeline_epoch_ref.current !== my_tl_epoch || !is_active_ref.current)
          return
        if (active_timeline_window_ref.current?.key === tl_key)
          active_timeline_window_ref.current.received_first_batch = true
        if (!is_prefetch && arg0_slices.length > 0 && arg0_slices[0].gpu_timeline_pool)
          setStandbyGpuTimelinePool(`${dataset}:${zoom_tag}:${overscan_bbox_key}`, arg0_slices[0].gpu_timeline_pool)

        let target_now = latest_target_ref.current
        let target_key_now = target_now.cache_key
        let best_batch_entry: { coll_wrap: HistoricalBordersCollection; key: string; ts: number } | null = null
        let exact_batch_entry: { coll_wrap: HistoricalBordersCollection; key: string; ts: number } | null = null

        for (let i = 0; i < arg0_slices.length; i++) {
          let sl = arg0_slices[i]
          let day_mid_ts = UfDate.getTimestamp({ day: sl.day, hour: 0, minute: 0, month: sl.month, year: sl.year })
          let subday_suffix = (Number.isFinite(sl.timestamp) && sl.timestamp > day_mid_ts) ? `@${Math.round(sl.timestamp)}` : ''
          let f_key = `${dataset}:${sl.year}-${sl.month}-${sl.day}${subday_suffix}:${zoom_tag}:${overscan_bbox_key}`
          let entry = wrapBinarySliceAsBordersCollection(sl, f_key)
          setClientBordersCacheEntry(f_key, entry, {
            dataset, loaded_bbox: win_bbox, slice_key: f_key,
            valid_from_ts: sl.valid_from_ts, valid_until_ts: sl.valid_until_ts, zoom_tag,
          })
          let sl_ts = resolveBorderTimestamp(entry, -Infinity)
          if (f_key === target_key_now)
            exact_batch_entry = { coll_wrap: entry, key: f_key, ts: sl_ts }
          if (
            dataset === target_now.dataset &&
            zoom_tag === target_now.zoom_tag &&
            sl_ts <= target_now.target_ts &&
            (!best_batch_entry || sl_ts > best_batch_entry.ts)
          ) {
            best_batch_entry = { coll_wrap: entry, key: f_key, ts: sl_ts }
          }
        }

        //Idle prewarm only warms the cache & standby GPU pool — it MUST NEVER flash over the user's current paused/sub-annual frame
        if (mode === 'idle_prewarm' && has_loaded_ref.current)
          return
        //During sub-annual playback, annual 1-Jan DVTL1 batches must never commit unless exact match
        if (target_now.is_playing && !target_now.is_annual_playback && !exact_batch_entry)
          return

        let picked = exact_batch_entry || best_batch_entry
        if (!picked || !(picked.coll_wrap as any).collection)
          return
        let picked_coll = (picked.coll_wrap as any).collection
        let freshest_now = findBestMonotonicCachedBorder(
          target_now.dataset,
          target_now.zoom_tag,
          target_now.bbox_key,
          target_now.target_ts,
          -Infinity,
          target_now.viewport_bbox,
          target_now.is_annual_playback
        )
        let freshest_now_ts = freshest_now ? freshest_now.timestamp : -Infinity
        let cand = buildBorderCommitCandidate(picked_coll, dataset, zoom_tag, picked.key, picked.ts, win_bbox)
        let decision = evaluateBorderFrameCommit(cand, target_now, last_displayed_borders_ref.current, freshest_now_ts)
        if (decision.allow) {
          if (active_fetch_ref.current && shouldAbortInFlightBorderFetch(in_flight_target_ref.current, target_now, last_displayed_borders_ref.current, Math.max(freshest_now_ts, picked.ts)))
            abort_active_single_fetch()
          rendered_key_ref.current = picked.key
          has_loaded_ref.current = true
          if (picked.coll_wrap.binary) {
            loaded_state_ref.current = {
              dataset,
              loaded_bbox: win_bbox,
              slice_key: picked.key,
              valid_from_ts: picked.coll_wrap.binary.valid_from_ts,
              valid_until_ts: picked.coll_wrap.binary.valid_until_ts,
              zoom_tag,
            }
          }
          last_displayed_borders_ref.current = buildDisplayedBorderState(
            picked_coll, dataset, zoom_tag, picked.key, picked.ts,
            picked.coll_wrap.domain, picked.coll_wrap.source, win_bbox
          )
          set_borders_data(picked_coll)
          set_domain(picked.coll_wrap.domain)
          set_source(picked.coll_wrap.source)
          set_is_loading(false)
          set_error(null)
        }
      },
      priorityYear: tl_playback_state_ref.current.year,
      projection: options.projection || 'Mercator',
      signal: ctrl.signal,
      strokeColorRgba: stroke_rgba,
      url,
    })
      .then(() => {
        if (timeline_epoch_ref.current === my_tl_epoch)
          completed_timeline_keys_ref.current.add(tl_key)
      })
      .catch((arg0_err: any) => {
        if (arg0_err?.name !== 'AbortError' && !ctrl.signal.aborted)
          failed_timeline_keys_ref.current.add(tl_key)
      })
      .finally(() => {
        timeline_in_flight_ref.current.delete(tl_key)
        if (active_timeline_window_ref.current?.key === tl_key)
          active_timeline_window_ref.current = null
        if (timeline_epoch_ref.current === my_tl_epoch && is_active_ref.current) {
          let tgt = latest_target_ref.current
          if (
            rendered_key_ref.current !== tgt.cache_key &&
            !isLoadedBorderStateCovering(loaded_state_ref.current, tgt.dataset, tgt.zoom_tag, tgt.viewport_bbox, tgt.target_ts)
          ) {
            pump_queue()
          }
          if (tl_playback_state_ref.current.active)
            schedule_tl_prefetch_ref.current()
        }
      })
    return 'dispatched'
  }, [
    abort_active_single_fetch, dataset, is_mobile, is_subadmin, min_z0, min_z1, min_z2, min_z3,
    options.projection, options.strokeColor, overscan_bbox_key, quant_zoom, zoom_tag,
  ])

  schedule_tl_prefetch_ref.current = () => {
    if (!tl_playback_state_ref.current.active || timeline_in_flight_ref.current.size > 0)
      return
    let cur_yr = tl_playback_state_ref.current.year
    let base_win = resolveStadesterPlaybackWindow(cur_yr, is_mobile, use_short_tl_window, playback_years_per_sec)
    if (base_win.endYear >= 2026)
      return
    let win_span = Math.max(1, base_win.endYear - base_win.startYear)
    let rem_yrs = base_win.endYear - cur_yr
    if (is_mobile || use_short_tl_window) {
      if (rem_yrs > Math.max(20, win_span*0.65))
        return
      let next_win = resolveStadesterPlaybackWindow(base_win.endYear + 1, is_mobile, use_short_tl_window, playback_years_per_sec)
      request_timeline_window(next_win.startYear, next_win.endYear, next_win.step, 'prefetch')
      return
    }
    //Desktop global: prefetch 1 window ahead once past the midpoint (2 when >= 40 yrs/s) so heavy future packs never starve the worker or evict the playhead
    let yps = playback_years_per_sec ?? 10
    if (rem_yrs > Math.max(20, win_span*0.55) && yps < 30)
      return
    let max_ahead = yps >= 40 ? 2 : 1
    let cursor_end = base_win.endYear
    for (let ahead = 0; ahead < max_ahead && cursor_end < 2026 && timeline_in_flight_ref.current.size === 0; ahead++) {
      let next_win = resolveStadesterPlaybackWindow(cursor_end + 1, false, false, playback_years_per_sec)
      let status = request_timeline_window(next_win.startYear, next_win.endYear, next_win.step, 'prefetch')
      if (status !== 'covered')
        break
      cursor_end = next_win.endYear
    }
  }

  useLayoutEffect(() => {
    if (!is_active || !is_binary_ds || !is_annual_playback)
      return
    if (timeline_in_flight_ref.current.size > 0)
      updateBordersTimelinePriorityYear(effective_year)
    let win = resolveStadesterPlaybackWindow(effective_year, is_mobile, use_short_tl_window, playback_years_per_sec)
    let cur_status = request_timeline_window(win.startYear, win.endYear, win.step, 'playback')
    if (cur_status === 'covered' && timeline_in_flight_ref.current.size === 0)
      schedule_tl_prefetch_ref.current()
  }, [effective_year, is_active, is_annual_playback, is_binary_ds, is_mobile, playback_years_per_sec, request_timeline_window, use_short_tl_window])

  //Proactively stream deduplicated sub-annual DVTL1 GPU timeline packs (up to 96 border keyframes per pack)
  //so dense sub-annual periods (e.g. WW1/WW2) switch frames via a 0,05 ms GPU bitmask uniform instead of
  //hundreds of single-slice HTTP fetches and WebGL buffer re-uploads.
  let request_subannual_timeline_pack = useCallback((
    arg0_start_ts: number,
    arg1_is_prefetch: boolean = false
  ): 'busy' | 'covered' | 'dispatched' => {
    let start_ts = arg0_start_ts
    let is_prefetch = Boolean(arg1_is_prefetch)
    let existing = findCoveringClientBordersEntry(dataset, zoom_tag, overscan_bbox_ref.current, start_ts, true)
    if (existing?.coll?.binary?.gpu_timeline_pool)
      return 'covered'
    let rounded_ts = Math.round(start_ts)
    let tl_key = `${dataset}:sub:${rounded_ts}:${zoom_tag}:${overscan_bbox_key}:${options.projection || 'Mercator'}`
    if (failed_timeline_keys_ref.current.has(tl_key))
      return 'busy'
    if (timeline_in_flight_ref.current.has(tl_key))
      return 'busy'
    if (is_prefetch && timeline_in_flight_ref.current.size > 0)
      return 'busy'

    //Do NOT abort an in-flight subannual pack that already starts at or before `start_ts` within the same forward range
    let cur_tl = active_timeline_window_ref.current
    if (
      cur_tl &&
      cur_tl.mode === 'subannual' &&
      cur_tl.dataset === dataset &&
      cur_tl.zoom_tag === zoom_tag &&
      cur_tl.start_ts !== undefined &&
      rounded_ts >= cur_tl.start_ts &&
      rounded_ts <= cur_tl.start_ts + 525960*10 &&
      timeline_in_flight_ref.current.has(cur_tl.key)
    ) {
      return 'busy'
    }

    if (timeline_ctrl_ref.current) {
      try { timeline_ctrl_ref.current.abort() } catch {}
      timeline_ctrl_ref.current = null
    }
    timeline_in_flight_ref.current.clear()
    timeline_in_flight_ref.current.add(tl_key)
    let my_tl_epoch = ++timeline_epoch_ref.current

    let cur_overscan = overscan_bbox_ref.current
    let start_d = UfDate.convertTimestampToDate(start_ts)
    let s_y = Math.max(-10000, Math.min(2026, start_d.year === 0 ? 1 : start_d.year))
    let e_y = Math.min(2026, s_y + 40)
    let is_render_driver_win = typeof window !== 'undefined' && Boolean((window as any).__dataviewRenderDriver)
    let url = buildAtlasTimelineUrl({
      dataset,
      end_y: e_y,
      is_subadmin,
      max_frames: is_render_driver_win ? 128 : 96,
      min_z0,
      min_z1,
      min_z2,
      min_z3,
      overscan_bbox_key: cur_overscan ? overscan_bbox_key : '',
      quant_zoom,
      start_ts: rounded_ts,
      start_y: s_y,
      step: 1,
      subannual: true,
    })

    let stroke_rgba = parseStrokeHexRgba(options.strokeColor)
    let ctrl = new AbortController()
    timeline_ctrl_ref.current = ctrl
    let win_bbox: [number, number, number, number] = cur_overscan ? [...cur_overscan] as [number, number, number, number] : [-180, -90, 180, 90]
    active_timeline_window_ref.current = {
      dataset,
      end: e_y,
      key: tl_key,
      mode: 'subannual',
      received_first_batch: false,
      start: s_y,
      start_ts: rounded_ts,
      started_ms: Date.now(),
      zoom_tag,
    }
    let pack_max_until_ts = rounded_ts

    void fetchAndDecodeTimelineInWorker({
      maxPoolVerts: is_mobile ? 450000 : (is_render_driver_win ? 4500000 : 1500000),
      onBatch: (arg0_slices) => {
        if (timeline_epoch_ref.current !== my_tl_epoch || !is_active_ref.current)
          return
        if (active_timeline_window_ref.current?.key === tl_key)
          active_timeline_window_ref.current.received_first_batch = true
        if (!is_prefetch && arg0_slices.length > 0 && arg0_slices[0].gpu_timeline_pool)
          setStandbyGpuTimelinePool(`${dataset}:${zoom_tag}:${overscan_bbox_key}`, arg0_slices[0].gpu_timeline_pool)

        let target_now = latest_target_ref.current
        let covering_entry: { coll_wrap: HistoricalBordersCollection; key: string; ts: number } | null = null

        for (let i = 0; i < arg0_slices.length; i++) {
          let sl = arg0_slices[i]
          let day_mid_ts = UfDate.getTimestamp({ day: sl.day, hour: 0, minute: 0, month: sl.month, year: sl.year })
          let subday_suffix = (Number.isFinite(sl.timestamp) && sl.timestamp > day_mid_ts) ? `@${Math.round(sl.timestamp)}` : ''
          let f_key = `${dataset}:${sl.year}-${sl.month}-${sl.day}${subday_suffix}:${zoom_tag}:${overscan_bbox_key}`
          let entry = wrapBinarySliceAsBordersCollection(sl, f_key)
          setClientBordersCacheEntry(f_key, entry, {
            dataset,
            loaded_bbox: win_bbox,
            slice_key: f_key,
            valid_from_ts: sl.valid_from_ts,
            valid_until_ts: sl.valid_until_ts,
            zoom_tag,
          })
          if (Number.isFinite(sl.valid_until_ts) && sl.valid_until_ts > pack_max_until_ts)
            pack_max_until_ts = sl.valid_until_ts
          if (
            dataset === target_now.dataset &&
            zoom_tag === target_now.zoom_tag &&
            target_now.target_ts >= sl.valid_from_ts &&
            target_now.target_ts < sl.valid_until_ts
          ) {
            covering_entry = { coll_wrap: entry, key: f_key, ts: resolveBorderTimestamp(entry, sl.timestamp) }
          }
        }

        subannual_pack_coverage_ref.current = {
          dataset,
          end_ts: pack_max_until_ts,
          start_ts: rounded_ts,
          zoom_tag,
        }

        if (!covering_entry || !(covering_entry.coll_wrap as any).collection)
          return
        let picked_coll = (covering_entry.coll_wrap as any).collection
        let freshest_now = findBestMonotonicCachedBorder(
          target_now.dataset,
          target_now.zoom_tag,
          target_now.bbox_key,
          target_now.target_ts,
          -Infinity,
          target_now.viewport_bbox,
          true
        )
        let freshest_now_ts = freshest_now ? freshest_now.timestamp : -Infinity
        let cand = buildBorderCommitCandidate(picked_coll, dataset, zoom_tag, covering_entry.key, covering_entry.ts, win_bbox)
        let decision = evaluateBorderFrameCommit(cand, target_now, last_displayed_borders_ref.current, freshest_now_ts)
        if (decision.allow) {
          if (active_fetch_ref.current && shouldAbortInFlightBorderFetch(in_flight_target_ref.current, target_now, last_displayed_borders_ref.current, Math.max(freshest_now_ts, covering_entry.ts)))
            abort_active_single_fetch()
          rendered_key_ref.current = covering_entry.key
          has_loaded_ref.current = true
          if (covering_entry.coll_wrap.binary) {
            loaded_state_ref.current = {
              dataset,
              loaded_bbox: win_bbox,
              slice_key: covering_entry.key,
              valid_from_ts: covering_entry.coll_wrap.binary.valid_from_ts,
              valid_until_ts: covering_entry.coll_wrap.binary.valid_until_ts,
              zoom_tag,
            }
          }
          last_displayed_borders_ref.current = buildDisplayedBorderState(
            picked_coll, dataset, zoom_tag, covering_entry.key, covering_entry.ts,
            covering_entry.coll_wrap.domain, covering_entry.coll_wrap.source, win_bbox
          )
          set_borders_data(picked_coll)
          set_domain(covering_entry.coll_wrap.domain)
          set_source(covering_entry.coll_wrap.source)
          set_is_loading(false)
          set_error(null)
        }
      },
      priorityYear: s_y,
      projection: options.projection || 'Mercator',
      signal: ctrl.signal,
      strokeColorRgba: stroke_rgba,
      url,
    })
      .then(() => {
        if (timeline_epoch_ref.current === my_tl_epoch)
          completed_timeline_keys_ref.current.add(tl_key)
      })
      .catch((arg0_err: any) => {
        if (arg0_err?.name !== 'AbortError' && !ctrl.signal.aborted)
          failed_timeline_keys_ref.current.add(tl_key)
      })
      .finally(() => {
        timeline_in_flight_ref.current.delete(tl_key)
        if (active_timeline_window_ref.current?.key === tl_key)
          active_timeline_window_ref.current = null
        if (timeline_epoch_ref.current === my_tl_epoch && is_active_ref.current) {
          let tgt = latest_target_ref.current
          if (
            rendered_key_ref.current !== tgt.cache_key &&
            !isLoadedBorderStateCovering(loaded_state_ref.current, tgt.dataset, tgt.zoom_tag, tgt.viewport_bbox, tgt.target_ts)
          ) {
            pump_queue()
          }
        }
      })

    return 'dispatched'
  }, [
    abort_active_single_fetch, dataset, is_mobile, is_subadmin, min_z0, min_z1, min_z2, min_z3,
    options.projection, options.strokeColor, overscan_bbox_key, quant_zoom, zoom_tag,
  ])

  let current_valid_until_ts = (borders_data?.binary?.valid_until_ts ?? loaded_state_ref.current?.valid_until_ts) ?? null

  //Drive sub-annual GPU timeline pack loading & seamless lookahead prefetch during sub-annual playback
  useLayoutEffect(() => {
    if (!is_active || !is_binary_ds || !is_playing || is_annual_playback || is_mobile)
      return
    if (typeof window !== 'undefined' && (window as any).__renderDriverIsPreroll)
      return
    let covered = findCoveringClientBordersEntry(dataset, zoom_tag, overscan_bbox_ref.current, target_ts, true)
    if (!covered || !covered.coll.binary?.gpu_timeline_pool) {
      request_subannual_timeline_pack(target_ts, false)
      return
    }
    let cov = subannual_pack_coverage_ref.current
    if (
      cov &&
      cov.dataset === dataset &&
      cov.zoom_tag === zoom_tag &&
      cov.end_ts > cov.start_ts &&
      timeline_in_flight_ref.current.size === 0
    ) {
      let span = cov.end_ts - cov.start_ts
      let rem = cov.end_ts - target_ts
      let is_render_driver_win = typeof window !== 'undefined' && Boolean((window as any).__dataviewRenderDriver)
      let prefetch_rem_ratio = is_render_driver_win ? 0.85 : 0.35
      if (rem <= span*prefetch_rem_ratio) {
        let max_ts = UfDate.getTimestamp({ day: 31, hour: 0, minute: 0, month: 12, year: 2026 })
        if (cov.end_ts <= max_ts)
          request_subannual_timeline_pack(cov.end_ts, true)
      }
    }
  }, [
    current_valid_until_ts, dataset, is_active, is_annual_playback, is_binary_ds,
    is_mobile, is_playing, request_subannual_timeline_pack, target_ts, zoom_tag,
  ])

  //Idle background prewarm for desktop binary timeline window (ADM0 and Subadmin, global AND zoomed-in) after initial paint settles
  let has_borders_loaded = Boolean(borders_data)
  useEffect(() => {
    if (is_og_capture || is_playing || is_mobile || !is_active || !is_binary_ds || !has_borders_loaded)
      return
    let win = resolveStadesterPlaybackWindow(effective_year, false, use_short_tl_window, playback_years_per_sec)
    let idle_id: number | null = null
    let timer_id = setTimeout(() => {
      let run_prewarm = () => {
        idle_id = null
        request_timeline_window(win.startYear, win.endYear, win.step, 'idle_prewarm')
      }
      if (typeof window !== 'undefined' && typeof (window as any).requestIdleCallback === 'function')
        idle_id = (window as any).requestIdleCallback(run_prewarm, { timeout: 1500 })
      else
        run_prewarm()
    }, 2400)
    return () => {
      clearTimeout(timer_id)
      if (idle_id !== null && typeof window !== 'undefined' && typeof (window as any).cancelIdleCallback === 'function')
        (window as any).cancelIdleCallback(idle_id)
    }
  }, [effective_year, has_borders_loaded, is_active, is_binary_ds, is_mobile, is_og_capture, is_playing, request_timeline_window, use_short_tl_window])

  useEffect(() => {
    let unsubscribe = onBordersUpdate(() => {
      abort_active_single_fetch()
      abort_active_timeline_fetch()
      completed_timeline_keys_ref.current.clear()
      failed_timeline_keys_ref.current.clear()
      clearClientBordersCache()
      clearStandbyGpuTimelinePools()
      last_displayed_borders_ref.current = null
      loaded_state_ref.current = null
      rendered_key_ref.current = ''
      has_loaded_ref.current = false
      if (is_active)
        pump_queue()
    })

    return () => {
      unsubscribe()
    }
  }, [abort_active_single_fetch, abort_active_timeline_fetch, is_active, pump_queue])

  //Zero-stall synchronous render-pass cache lookup with strict exact-timestamp monotonic frame gating
  let resolved_borders_data = borders_data
  let resolved_domain = domain
  let resolved_source = source
  let resolved_key = borders_data?.tag || cache_key
  let resolved_bbox: [number, number, number, number] | undefined = overscan_bbox
  let prev_disp = (last_displayed_borders_ref.current && last_displayed_borders_ref.current.dataset === dataset)
    ? last_displayed_borders_ref.current
    : null

  if (is_active) {
    let effective_head_ceiling_ts = Math.max(target_ts, raw_target_ts)
    let sync_hit_coll: HistoricalBordersCollection | null = null
    let sync_hit_key = cache_key
    let sync_hit_bbox: [number, number, number, number] | undefined = overscan_bbox

    if (is_binary_ds) {
      let exact_entry = client_borders_cache.get(cache_key)
      if (exact_entry && exact_entry.binary) {
        sync_hit_coll = exact_entry
        sync_hit_key = cache_key
        sync_hit_bbox = client_borders_cache_meta.get(cache_key)?.loaded_bbox || overscan_bbox
      } else {
        let covering = findCoveringClientBordersEntry(dataset, zoom_tag, options.bbox, target_ts, is_playing)
        if (covering && covering.coll.binary) {
          sync_hit_coll = covering.coll
          sync_hit_key = covering.meta.slice_key
          sync_hit_bbox = covering.meta.loaded_bbox
        } else if (is_playing) {
          let min_ts = (prev_disp && prev_disp.timestamp <= effective_head_ceiling_ts)
            ? prev_disp.timestamp
            : -Infinity
          let mono_hit = findBestMonotonicCachedBorder(
            dataset,
            zoom_tag,
            overscan_bbox_key,
            target_ts,
            min_ts,
            options.bbox,
            is_playing
          )
          if (mono_hit && mono_hit.coll.binary) {
            sync_hit_coll = mono_hit.coll
            sync_hit_key = mono_hit.key
            sync_hit_bbox = mono_hit.meta?.loaded_bbox || overscan_bbox
          }
        }
      }
    }

    let picked_sync = false
    if (sync_hit_coll && (sync_hit_coll as any).collection) {
      let sync_inner = (sync_hit_coll as any).collection
      let sync_cand = buildBorderCommitCandidate(sync_inner, dataset, zoom_tag, sync_hit_key, target_ts, sync_hit_bbox)
      if (!prev_disp || evaluateBorderFrameCommit(sync_cand, head_target, prev_disp).allow) {
        resolved_borders_data = sync_inner
        resolved_key = sync_hit_key
        resolved_bbox = sync_hit_bbox
        if (sync_hit_coll.domain)
          resolved_domain = sync_hit_coll.domain
        if (sync_hit_coll.source)
          resolved_source = sync_hit_coll.source
        picked_sync = true
      }
    }

    if (!picked_sync && prev_disp && prev_disp.data) {
      let state_allowed = false
      if (borders_data && borders_data !== prev_disp.data) {
        let state_key = borders_data.tag || cache_key
        let state_bbox = client_borders_cache_meta.get(state_key)?.loaded_bbox || overscan_bbox
        let state_cand = buildBorderCommitCandidate(borders_data, dataset, zoom_tag, state_key, target_ts, state_bbox)
        state_allowed = evaluateBorderFrameCommit(state_cand, head_target, prev_disp).allow
      }
      if (!state_allowed) {
        //Hold the present rendered keyframe instead of snapping back to stale `borders_data` React state while buffering or pausing
        resolved_borders_data = prev_disp.data
        resolved_domain = prev_disp.domain ?? resolved_domain
        resolved_source = prev_disp.source ?? resolved_source
        resolved_key = prev_disp.cache_key
        resolved_bbox = prev_disp.loaded_bbox
      }
    }

    if (resolved_borders_data) {
      if (prev_disp && resolved_borders_data === prev_disp.data) {
        last_displayed_borders_ref.current = prev_disp
      } else {
        last_displayed_borders_ref.current = buildDisplayedBorderState(
          resolved_borders_data,
          dataset,
          zoom_tag,
          resolved_key,
          target_ts,
          resolved_domain,
          resolved_source,
          resolved_bbox
        )
      }
    }
  }

  //Return statement
  return useMemo(() => ({
    bordersData: resolved_borders_data,
    domain: resolved_domain,
    error,
    isLoading: is_loading,
    source: resolved_source,
    year: timeline_year,
  }), [resolved_borders_data, resolved_domain, error, is_loading, resolved_source, timeline_year])
}
