import React, { startTransition, useState, useLayoutEffect, useRef, useCallback } from 'react'
import { AppMode, BoundsMode, DataFormat, DecodedRaster, ProjectionType } from '@/framework/geopng/types'
import { computeRasterDifference } from '@/framework/geopng/decoder'
import { ParsedDataLayer } from '@server/layer_parser'
import { interpolateRasters } from '@/framework/geopng/interpolate'
import { evaluateCategoricalMorphRaster, evaluateNearestCategoricalFallback, evaluatePhaseMorphRaster } from '@/framework/geopng/spatial_transition_morph'
import { clearMorphPlanCache, getCachedMorphPlan } from '@/framework/geopng/morph_client'
import { warmupDvrsV2WorkerPool } from '@/framework/geopng/dvrs_v2_stream_decoder'
import { clearActiveFastGpuOverride, clearRasterDirectFromDeck, executeFastLayerSelection } from './gpu_fast_push'
import { resolveMonthlyExactKeyframeYear } from './monthly_keyframe_utils'
import { cullRasterCache, fetchInterpolatedRasterAsync, fetchRasterKeyframe, getSelectorCombinations, putRasterCacheEntry, resolveSyncPlaybackRaster, shiftRasterNorth } from './raster_fetch_utils'
import { createRasterPlaybackState, stopRasterPlayback, syncRasterPlaybackTarget, type RasterPlaybackState } from './raster_playback_controller'
import { buildMorphPlanIfNeeded, scheduleUpcomingPrefetch } from './raster_prefetch_utils'
import { getTimelapsePackFrameSync, warmTimelapsePackLookahead } from './timelapse_pack_client'
import { UfDate } from '@framework/utils/uf_date'

//Re-export utilities for external consumers
export { cullRasterCache, fetchInterpolatedRasterAsync, fetchRasterKeyframe, getSelectorCombinations, shiftRasterNorth }

export interface UseRasterPipelineParams {
  absoluteBreaks?: string
  activeLayer: ParsedDataLayer | null
  activeLayerId: string | null
  activeVariableSelectors: Record<string, string | string[]>
  appMode: AppMode
  boundsMode?: BoundsMode
  dataFormat: DataFormat
  disableFastGpuPush?: boolean
  isHeadlessExport?: boolean
  isOgCapture?: boolean
  isPlaying: boolean
  landOpacityByLayer?: Record<string, number>
  nonLandOpacityByLayer?: Record<string, number>
  percentileList?: string
  projection?: ProjectionType
  snapToKeyframes: boolean
  suppressFetch?: boolean
  syncMonthWithTimeline?: boolean
  timelineYear: number
}

export interface UseRasterPipelineResult {
  activeFileName: string
  clearCache: () => void
  diffNameA: string
  diffNameB: string
  displayRaster: DecodedRaster | null
  isLoadingRaster: boolean
  loadedYear: number | null
  rasterA: DecodedRaster | null
  rasterB: DecodedRaster | null
  rasterCacheRef: React.MutableRefObject<Map<string, DecodedRaster>>
  rasterVersion: number
  rawBytesA: Uint8Array | null
  rawBytesB: Uint8Array | null
  selectLayerFast: (
    arg0_layer: ParsedDataLayer | null,
    arg1_selectors: Record<string, string | string[]>,
    arg2_commit_react: () => void
  ) => boolean
  setActiveFileName: React.Dispatch<React.SetStateAction<string>>
  setDiffNameA: React.Dispatch<React.SetStateAction<string>>
  setDiffNameB: React.Dispatch<React.SetStateAction<string>>
  setRasterA: React.Dispatch<React.SetStateAction<DecodedRaster | null>>
  setRasterB: React.Dispatch<React.SetStateAction<DecodedRaster | null>>
  setRasterVersion: React.Dispatch<React.SetStateAction<number>>
  setRawBytesA: React.Dispatch<React.SetStateAction<Uint8Array | null>>
  setRawBytesB: React.Dispatch<React.SetStateAction<Uint8Array | null>>
}

/**
 * Custom hook to manage asynchronous raster keyframe loading, memory-capped caching, and interpolation.
 *
 * @param {UseRasterPipelineParams} arg0_params
 *
 * @returns {UseRasterPipelineResult}
 */


export function useRasterPipeline (arg0_params: UseRasterPipelineParams): UseRasterPipelineResult {
  //Convert from parameters
  let absolute_breaks = arg0_params.absoluteBreaks || ''
  let active_layer = arg0_params.activeLayer
  let active_layer_id = arg0_params.activeLayerId
  let active_variable_selectors = arg0_params.activeVariableSelectors
  let app_mode = arg0_params.appMode
  let bounds_mode: BoundsMode = arg0_params.boundsMode || 'Manual'
  let data_format = arg0_params.dataFormat
  let disable_fast_gpu_push = Boolean(arg0_params.disableFastGpuPush)
  let is_headless_export = Boolean(arg0_params.isHeadlessExport)
  let is_og_capture = Boolean(arg0_params.isOgCapture)
  let is_playing = arg0_params.isPlaying
  let land_opacity_by_layer = arg0_params.landOpacityByLayer
  let non_land_opacity_by_layer = arg0_params.nonLandOpacityByLayer
  let percentile_list = arg0_params.percentileList || '5, 25, 50, 75, 95'
  let projection: ProjectionType = arg0_params.projection || 'Mercator'
  let snap_to_keyframes = arg0_params.snapToKeyframes
  let suppress_fetch = Boolean(arg0_params.suppressFetch)
  let sync_month_with_timeline = Boolean(arg0_params.syncMonthWithTimeline)
  let timeline_year = arg0_params.timelineYear

  //Declare local instance variables
  let abort_controller_ref = useRef<AbortController | null>(null)
  let [active_file_name, set_active_file_name] = useState<string>('')
  let active_layer_id_ref = useRef<string | null>(active_layer_id)
  let avg_decode_ms_ref = useRef<number>(120)
  let clear_cache: () => void
  let current_interp_years_ref = useRef<{ next_year: number; prev_year: number } | null>(null)
  let [diff_name_a, set_diff_name_a] = useState<string>('')
  let [diff_name_b, set_diff_name_b] = useState<string>('')
  let display_raster: DecodedRaster | null
  let displayed_year_ref = useRef<number | null>(null)
  let fast_push_pending_ref = useRef<boolean>(false)
  let idle_prefetch_controller_ref = useRef<AbortController | null>(null)
  let in_flight_fetches_count_ref = useRef<number>(0)
  let in_flight_full_key_ref = useRef<string>('')
  let in_flight_pair_key_ref = useRef<string>('')
  let interp_buffer_ref = useRef<Float32Array | null>(null)
  let [is_loading_raster, set_is_loading_raster] = useState<boolean>(false)
  let is_loading_raster_ref = useRef<boolean>(false)
  let last_applied_pair_key_ref = useRef<string>('')
  let last_interp_pair_ref = useRef<{ a: DecodedRaster | null; b: DecodedRaster | null; t: number } | null>(null)
  let last_interp_raster_ref = useRef<DecodedRaster | null>(null)
  let last_interp_ts_ref = useRef<number>(0)
  let last_sync_raster_ref = useRef<{ layer_sel: string; raster: DecodedRaster; year: number } | null>(null)
  let last_vel_sample_ref = useRef<{ ts: number; yr: number } | null>(null)
  let latest_is_playing_ref = useRef<boolean>(is_playing)
  let latest_sel_part_ref = useRef<string>('')
  let latest_timeline_year_ref = useRef<number>(timeline_year)
  let load_req_id_ref = useRef<number>(0)
  let loaded_layer_id_ref = useRef<string | null>(null)
  let loading_delay_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let [morph_plan_version, set_morph_plan_version] = useState<number>(0)
  let playback_state_ref = useRef<RasterPlaybackState>(createRasterPlaybackState())
  let prefetch_in_flight_ref = useRef<Set<string>>(new Set())
  let primed_hit_ref = useRef<{ layer_id: string; pair_key: string; year: number } | null>(null)
  let [raster_a, set_raster_a] = useState<DecodedRaster | null>(null)
  let [raster_b, set_raster_b] = useState<DecodedRaster | null>(null)
  let raster_cache_ref = useRef<Map<string, DecodedRaster>>(new Map())
  let [raster_version, set_raster_version] = useState<number>(0)
  let [raw_bytes_a, set_raw_bytes_a] = useState<Uint8Array | null>(null)
  let [raw_bytes_b, set_raw_bytes_b] = useState<Uint8Array | null>(null)
  let select_token_ref = useRef<number>(0)
  let yrs_per_sec_ref = useRef<number>(22)

  //Function body

  active_layer_id_ref.current = active_layer_id
  latest_is_playing_ref.current = is_playing
  latest_timeline_year_ref.current = timeline_year

  //Track live playback velocity (years/sec) so predictive raster loading stays lockstep ahead of the playhead
  if (is_playing) {
    let now_v = performance.now()
    let prev_v = last_vel_sample_ref.current
    if (prev_v && (now_v - prev_v.ts) >= 40) {
      let dt_s = (now_v - prev_v.ts)/1000
      let dy = timeline_year - prev_v.yr
      if (dy > 0.05 && dt_s > 0.01 && dt_s < 2.0) {
        let inst_rate = Math.max(1, Math.min(400, dy/dt_s))
        yrs_per_sec_ref.current = yrs_per_sec_ref.current*0.75 + inst_rate*0.25
      }
      last_vel_sample_ref.current = { ts: now_v, yr: timeline_year }
    } else if (!prev_v) {
      last_vel_sample_ref.current = { ts: now_v, yr: timeline_year }
    }
  } else {
    last_vel_sample_ref.current = null
  }

  let set_loading_raster_safe = useCallback((arg0_next: boolean) => {
    if (arg0_next) {
      if (is_loading_raster_ref.current || loading_delay_timer_ref.current !== null)
        return
      //Defer spinner state by 80 ms so sub-frame binary loads avoid an extra React re-render and visual flicker
      loading_delay_timer_ref.current = setTimeout(() => {
        loading_delay_timer_ref.current = null
        if (!is_loading_raster_ref.current && in_flight_fetches_count_ref.current > 0) {
          is_loading_raster_ref.current = true
          set_is_loading_raster(true)
        }
      }, 80)
    } else {
      if (loading_delay_timer_ref.current !== null) {
        clearTimeout(loading_delay_timer_ref.current)
        loading_delay_timer_ref.current = null
      }
      if (is_loading_raster_ref.current) {
        is_loading_raster_ref.current = false
        set_is_loading_raster(false)
      }
    }
  }, [])

  clear_cache = useCallback(() => {
    stopRasterPlayback(playback_state_ref.current)
    if (idle_prefetch_controller_ref.current) {
      idle_prefetch_controller_ref.current.abort()
      idle_prefetch_controller_ref.current = null
    }
    raster_cache_ref.current.clear()
    clearMorphPlanCache()
    current_interp_years_ref.current = null
    in_flight_full_key_ref.current = ''
    in_flight_pair_key_ref.current = ''
    last_applied_pair_key_ref.current = ''
    last_interp_pair_ref.current = null
    last_interp_raster_ref.current = null
    last_sync_raster_ref.current = null
    loaded_layer_id_ref.current = null
  }, [])

  //Pre-warm parallel DVRS v2 stripe decoder Web Workers on mount (skipped during single-frame OG captures to avoid spawning unused workers on vector/basemap views)
  useLayoutEffect(() => {
    if (!is_og_capture)
      warmupDvrsV2WorkerPool()
  }, [is_og_capture])

  //Abort in-flight raster fetches on unmount or layer switch and reset per-layer interpolation refs
  useLayoutEffect(() => {
    let primed = primed_hit_ref.current
    primed_hit_ref.current = null
    avg_decode_ms_ref.current = 80
    current_interp_years_ref.current = null
    if (!primed || primed.layer_id !== active_layer_id) {
      displayed_year_ref.current = null
      last_applied_pair_key_ref.current = ''
    }
    last_interp_pair_ref.current = null
    last_interp_raster_ref.current = null
    last_sync_raster_ref.current = null
    return () => {
      stopRasterPlayback(playback_state_ref.current)
      if (loading_delay_timer_ref.current !== null) {
        clearTimeout(loading_delay_timer_ref.current)
        loading_delay_timer_ref.current = null
      }
      if (abort_controller_ref.current) {
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
      }
      if (idle_prefetch_controller_ref.current) {
        idle_prefetch_controller_ref.current.abort()
        idle_prefetch_controller_ref.current = null
      }
      in_flight_full_key_ref.current = ''
      in_flight_pair_key_ref.current = ''
      in_flight_fetches_count_ref.current = 0
      set_loading_raster_safe(false)
    }
  }, [active_layer_id, set_loading_raster_safe])

  //Watchdog: guarantee the raster loading indicator can never wedge indefinitely after HMR or transient network stalls
  React.useEffect(() => {
    if (!is_loading_raster)
      return
    let watchdog = setInterval(() => {
      if (in_flight_fetches_count_ref.current <= 0) {
        in_flight_pair_key_ref.current = ''
        set_loading_raster_safe(false)
      }
    }, 3000)
    let hard_cap = setTimeout(() => {
      in_flight_fetches_count_ref.current = 0
      in_flight_pair_key_ref.current = ''
      set_loading_raster_safe(false)
    }, 24000)
    return () => {
      clearInterval(watchdog)
      clearTimeout(hard_cap)
    }
  }, [is_loading_raster, set_loading_raster_safe])

  //Fetch raster keyframes immediately before paint on year/layer/selector update
  useLayoutEffect(() => {
    if (suppress_fetch || !active_layer || String(active_layer.type || '').startsWith('vector.')) {
      stopRasterPlayback(playback_state_ref.current)
      if (abort_controller_ref.current) {
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
      }
      if (idle_prefetch_controller_ref.current) {
        idle_prefetch_controller_ref.current.abort()
        idle_prefetch_controller_ref.current = null
      }
      in_flight_full_key_ref.current = ''
      in_flight_pair_key_ref.current = ''
      in_flight_fetches_count_ref.current = 0
      loaded_layer_id_ref.current = null
      set_loading_raster_safe(false)
      return
    }

    let requested_layer_id = active_layer_id
    if (!requested_layer_id)
      return

    let years = active_layer.available_years || (active_layer as any).years
    if (!years || years.length === 0)
      return

    let can_be_uninhabited = Boolean(active_layer.can_be_uninhabited)
    let layer_pixel_offset = active_layer.pixel_offset
    let layer_threshold = active_layer.threshold

    let effective_format: DataFormat = (active_layer.encoding as DataFormat) || (active_layer as any).format || data_format
    let effective_selectors: Record<string, string | string[]> = {}
    let has_selectors = Boolean(active_layer.variable_selectors && Object.keys(active_layer.variable_selectors).length > 0)

    if (has_selectors && active_layer.variable_selectors) {
      let valid_keys = Object.keys(active_layer.variable_selectors)
      for (let i = 0; i < valid_keys.length; i++) {
        let sk = valid_keys[i]
        let sel_def = active_layer.variable_selectors[sk]
        let opt_keys = Object.keys(sel_def.options || {})
        let raw_val = active_variable_selectors[sk]
        let chosen_vals = Array.isArray(raw_val) ? raw_val : [raw_val || opt_keys[0] || '']
        let valid_chosen_vals = chosen_vals.filter((arg0_val) => sel_def.options[arg0_val])
        if (valid_chosen_vals.length === 0 && opt_keys.length > 0)
          valid_chosen_vals = [opt_keys[0]]
        effective_selectors[sk] = valid_chosen_vals
      }
      //Resolve synced timeline month synchronously when paused/scrubbing; keep month stable during fast playback to prevent abort-starving monthly rasters
      if (!is_playing && sync_month_with_timeline && active_layer.sync_month_with_timeline && active_layer.variable_selectors.month) {
        let parsed_date = UfDate.fromFractionalYear(timeline_year)
        let month_str = String(Math.max(1, Math.min(12, parsed_date.month))).padStart(2, '0')
        if (active_layer.variable_selectors.month.options?.[month_str])
          effective_selectors.month = [month_str]
      }
    }

    let exact_monthly_year = resolveMonthlyExactKeyframeYear(active_layer, effective_selectors, timeline_year, years)
    let prev_year = years[0]
    let next_year = years[years.length - 1]

    if (exact_monthly_year !== null) {
      prev_year = exact_monthly_year
      next_year = exact_monthly_year
    } else {
      for (let i = 0; i < years.length; i++) {
        if (years[i] <= timeline_year)
          prev_year = years[i]
        if (years[i] >= timeline_year) {
          next_year = years[i]
          break
        }
      }
    }

    let primary_year = prev_year
    if (exact_monthly_year !== null) {
      primary_year = exact_monthly_year
    } else if (snap_to_keyframes) {
      primary_year = Math.abs(timeline_year - prev_year) <= Math.abs(timeline_year - next_year)
        ? prev_year
        : next_year
    }

    //During live non-export playback, stream exact full-4K keyframes at the latest playhead
    //(eliminates 2x pair decode load, 36 MB CPU interpolation loops, and SDF morph stalls)
    let is_live_playback = Boolean(is_playing && !is_headless_export && app_mode !== 'Image Difference')
    let is_dense_playback = Boolean(is_live_playback && (next_year - prev_year) <= 2)
    let is_interpolating = exact_monthly_year === null && !snap_to_keyframes && !is_live_playback && prev_year !== next_year && timeline_year > prev_year && timeline_year < next_year

    let po_key = typeof layer_pixel_offset === 'number'
      ? `po${layer_pixel_offset}`
      : (layer_pixel_offset && typeof layer_pixel_offset === 'object' && layer_pixel_offset.covariate
        ? `po${layer_pixel_offset.y || 0}_${layer_pixel_offset.covariate}`
        : 'po0')
    let sel_keys = has_selectors ? Object.keys(effective_selectors).sort() : []
    let sel_part = sel_keys.map((arg0_k) => {
      let val = effective_selectors[arg0_k]
      let str_val = Array.isArray(val) ? val.slice().sort().join(',') : val
      return `${arg0_k}=${str_val}`
    }).join(':')
    latest_sel_part_ref.current = sel_part

    let cache_key_a = has_selectors && sel_part.length > 0
      ? `${requested_layer_id}:${sel_part}:${is_interpolating ? prev_year : primary_year}:${effective_format}:${po_key}`
      : `${requested_layer_id}:${is_interpolating ? prev_year : primary_year}:${effective_format}:${po_key}`

    let cache_key_b = has_selectors && sel_part.length > 0
      ? `${requested_layer_id}:${sel_part}:${next_year}:${effective_format}:${po_key}`
      : `${requested_layer_id}:${next_year}:${effective_format}:${po_key}`

    let active_pair_key = is_interpolating ? `${cache_key_a}|${cache_key_b}` : cache_key_a
    let curr_next_idx = years.indexOf(next_year)

    //Single-flight latest-head playback streaming (inspired by Stadestér LIVE_DIRECT_SYNC & Atlas pump_queue):
    //streams the live playhead with priority=high directly into WebGL2, leapfrogs stale years, and bounds lookahead to 1 low-priority slot.
    if (is_live_playback) {
      clearActiveFastGpuOverride()
      interp_buffer_ref.current = null
      last_interp_pair_ref.current = null
      last_interp_raster_ref.current = null
      if (abort_controller_ref.current) {
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
      }
      if (idle_prefetch_controller_ref.current) {
        idle_prefetch_controller_ref.current.abort()
        idle_prefetch_controller_ref.current = null
      }
      current_interp_years_ref.current = null
      in_flight_full_key_ref.current = ''
      in_flight_pair_key_ref.current = ''
      in_flight_fetches_count_ref.current = 0
      set_loading_raster_safe(false)

      let target_idx = years.indexOf(primary_year)
      if (!has_selectors && !layer_pixel_offset) {
        warmTimelapsePackLookahead(requested_layer_id, primary_year)
        let tp_hit = getTimelapsePackFrameSync(requested_layer_id, primary_year)
        if (tp_hit && !raster_cache_ref.current.has(cache_key_a))
          putRasterCacheEntry(raster_cache_ref.current, cache_key_a, tp_hit, cache_key_a, true)
      }
      if (raster_cache_ref.current.has(cache_key_a)) {
        displayed_year_ref.current = primary_year
        last_applied_pair_key_ref.current = cache_key_a
        loaded_layer_id_ref.current = requested_layer_id
      }

      syncRasterPlaybackTarget(
        playback_state_ref.current,
        {
          cacheKey: cache_key_a,
          canBeUninhabited: can_be_uninhabited,
          effectiveFormat: effective_format,
          effectiveSelectors: effective_selectors,
          hasSelectors: has_selectors,
          layerId: requested_layer_id,
          layerPixelOffset: layer_pixel_offset,
          layerThreshold: layer_threshold,
          poKey: po_key,
          selPart: sel_part,
          targetIdx: target_idx,
          targetYear: primary_year,
          timelineYear: timeline_year,
          years,
        },
        {
          cache: raster_cache_ref.current,
          getYrsPerSec: () => yrs_per_sec_ref.current,
          onCommitFrame: (arg0_raster, arg1_year, arg2_key, arg3_layer_id, arg4_sel_part) => {
            if (active_layer_id_ref.current !== arg3_layer_id || latest_sel_part_ref.current !== arg4_sel_part)
              return
            displayed_year_ref.current = arg1_year
            last_applied_pair_key_ref.current = arg2_key
            loaded_layer_id_ref.current = arg3_layer_id
            last_sync_raster_ref.current = {
              layer_sel: `${arg3_layer_id}:${arg4_sel_part}`,
              raster: arg0_raster,
              year: arg1_year,
            }
            set_raster_a(arg0_raster)
            set_raster_b(null)
            set_active_file_name('')
            set_raster_version((arg0_v) => arg0_v + 1)
          },
          onResetMonotonic: () => {
            displayed_year_ref.current = null
            last_sync_raster_ref.current = null
          },
        }
      )
      return
    }

    //Paused / scrubbing / headless-export path: stop any active playback pump so exact paused target loads cleanly
    if (playback_state_ref.current.is_active) {
      stopRasterPlayback(playback_state_ref.current)
      last_applied_pair_key_ref.current = ''
      last_sync_raster_ref.current = null
    }
    if (last_applied_pair_key_ref.current !== active_pair_key)
      clearActiveFastGpuOverride()

    let playback_stride = 1
    let lookahead_count = 1
    let upcoming_years: number[] = []
    let upcoming_keys: string[] = []
    if (!is_headless_export && !is_og_capture && curr_next_idx !== -1) {
      for (let i = 1; i <= lookahead_count; i++) {
        let target_idx = curr_next_idx + i*playback_stride
        if (target_idx >= years.length)
          break
        let fy = years[target_idx]
        let fk = has_selectors && sel_part.length > 0
          ? `${requested_layer_id}:${sel_part}:${fy}:${effective_format}:${po_key}`
          : `${requested_layer_id}:${fy}:${effective_format}:${po_key}`
        upcoming_years.push(fy)
        upcoming_keys.push(fk)
      }
    }
    let preserve_keys_list = is_interpolating
      ? [cache_key_a, cache_key_b, ...upcoming_keys]
      : [cache_key_a, ...upcoming_keys]
    let pair_cached = is_interpolating
      ? (raster_cache_ref.current.has(cache_key_a) && raster_cache_ref.current.has(cache_key_b))
      : raster_cache_ref.current.has(cache_key_a)

    //Do NOT abort and restart an identical in-flight fetch or background full-res hydration on selector/playback ticks
    if (last_applied_pair_key_ref.current === active_pair_key && (pair_cached || in_flight_full_key_ref.current === active_pair_key))
      return
    if (!pair_cached && (in_flight_pair_key_ref.current === active_pair_key || in_flight_full_key_ref.current === active_pair_key) && abort_controller_ref.current)
      return

    let current_req_id = ++load_req_id_ref.current
    if (!pair_cached) {
      if (!is_playing && abort_controller_ref.current)
        abort_controller_ref.current.abort()
      if (!is_playing || !abort_controller_ref.current)
        abort_controller_ref.current = new AbortController()
      in_flight_pair_key_ref.current = active_pair_key
    } else if (!is_playing && in_flight_pair_key_ref.current !== '' && in_flight_pair_key_ref.current !== active_pair_key) {
      if (abort_controller_ref.current) {
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
      }
      in_flight_pair_key_ref.current = ''
    }
    let controller = abort_controller_ref.current || new AbortController()
    let fetch_signal = is_playing ? undefined : controller.signal

    let schedule_upcoming_prefetch = () => {
      if (is_og_capture)
        return
      if (idle_prefetch_controller_ref.current)
        idle_prefetch_controller_ref.current.abort()
      idle_prefetch_controller_ref.current = new AbortController()
      scheduleUpcomingPrefetch({
        activeLayerIdRef: active_layer_id_ref,
        avgDecodeMsRef: avg_decode_ms_ref,
        cache: raster_cache_ref.current,
        canBeUninhabited: can_be_uninhabited,
        displayedYearRef: displayed_year_ref,
        effectiveFormat: effective_format,
        effectiveSelectors: effective_selectors,
        hasSelectors: has_selectors,
        inFlightFetchesCountRef: in_flight_fetches_count_ref,
        interpMode: active_layer.interpolation || 'linear',
        isDensePlayback: is_dense_playback,
        isHeadlessExport: is_headless_export,
        isPlaying: is_playing,
        latestIsPlayingRef: latest_is_playing_ref,
        latestSelPartRef: latest_sel_part_ref,
        latestTimelineYearRef: latest_timeline_year_ref,
        layerPixelOffset: layer_pixel_offset,
        layerThreshold: layer_threshold,
        onApplyPrefetched: (arg0_f, arg1_y, arg2_k, arg3_lid) => {
          displayed_year_ref.current = arg1_y
          last_applied_pair_key_ref.current = arg2_k
          loaded_layer_id_ref.current = arg3_lid
          set_raster_a(arg0_f)
          set_raster_b(null)
          set_active_file_name('')
          set_raster_version((arg0_v) => arg0_v + 1)
        },
        poKey: po_key,
        prefetchInFlightRef: prefetch_in_flight_ref,
        requestedLayerId: requested_layer_id,
        selPart: sel_part,
        signal: idle_prefetch_controller_ref.current.signal,
        upcomingKeys: upcoming_keys,
        upcomingYears: upcoming_years,
        years,
      })
    }

    if (is_interpolating) {
      let has_a = raster_cache_ref.current.has(cache_key_a)
      let has_b = raster_cache_ref.current.has(cache_key_b)
      let interp_mode = active_layer.interpolation || 'linear'
      let morph_plan_key = `${requested_layer_id}:${interp_mode}:${prev_year}:${next_year}`

      let triggerMorphPlanBuild = (arg0_a: DecodedRaster, arg1_b: DecodedRaster) => {
        buildMorphPlanIfNeeded(arg0_a, arg1_b, {
          activeLayerIdRef: active_layer_id_ref,
          cache: raster_cache_ref.current,
          interpMode: interp_mode,
          layerPixelOffset: layer_pixel_offset,
          morphPlanKey: morph_plan_key,
          nextYear: next_year,
          onMorphPlanReady: () => set_morph_plan_version((arg0_v) => arg0_v + 1),
          prevYear: prev_year,
          requestedLayerId: requested_layer_id,
          signal: controller.signal,
        })
      }

      if (has_a && has_b) {
        let cached_a = raster_cache_ref.current.get(cache_key_a)!
        let cached_b = raster_cache_ref.current.get(cache_key_b)!
        current_interp_years_ref.current = { next_year, prev_year }
        displayed_year_ref.current = timeline_year
        if (last_applied_pair_key_ref.current !== active_pair_key) {
          last_applied_pair_key_ref.current = active_pair_key
          loaded_layer_id_ref.current = requested_layer_id
          set_raster_a(cached_a)
          set_raster_b(cached_b)
          set_active_file_name('')
          set_raster_version((arg0_v) => arg0_v + 1)
          cullRasterCache(raster_cache_ref.current, preserve_keys_list, is_playing)
          triggerMorphPlanBuild(cached_a, cached_b)
        }
        set_loading_raster_safe(false)
        schedule_upcoming_prefetch()
      } else {
        set_loading_raster_safe(true)
        in_flight_fetches_count_ref.current++
        let fetch_t0 = performance.now()

        Promise.all([
          fetchRasterKeyframe(requested_layer_id, prev_year, effective_selectors, effective_format, raster_cache_ref.current, has_selectors, layer_pixel_offset, fetch_signal, can_be_uninhabited, layer_threshold, 'full'),
          fetchRasterKeyframe(requested_layer_id, next_year, effective_selectors, effective_format, raster_cache_ref.current, has_selectors, layer_pixel_offset, fetch_signal, can_be_uninhabited, layer_threshold, 'full'),
        ])
          .then(([arg0_primary, arg0_secondary]) => {
            let dt_ms = Math.max(5, performance.now() - fetch_t0)
            avg_decode_ms_ref.current = avg_decode_ms_ref.current*0.7 + dt_ms*0.3
            in_flight_fetches_count_ref.current = Math.max(0, in_flight_fetches_count_ref.current - 1)
            if (in_flight_pair_key_ref.current === active_pair_key)
              in_flight_pair_key_ref.current = ''
            if (in_flight_fetches_count_ref.current === 0)
              set_loading_raster_safe(false)

            if (active_layer_id_ref.current !== requested_layer_id || latest_sel_part_ref.current !== sel_part)
              return
            if (!latest_is_playing_ref.current && load_req_id_ref.current !== current_req_id)
              return

            if (arg0_primary) {
              if (latest_is_playing_ref.current) {
                let disp_yr = displayed_year_ref.current ?? -Infinity
                if (prev_year < disp_yr && latest_timeline_year_ref.current >= disp_yr)
                  return
              }
              current_interp_years_ref.current = { next_year, prev_year }
              displayed_year_ref.current = Math.min(latest_timeline_year_ref.current, next_year)
              last_applied_pair_key_ref.current = active_pair_key
              loaded_layer_id_ref.current = requested_layer_id
              set_raster_a(arg0_primary)
              if (arg0_secondary) {
                set_raster_b(arg0_secondary)
                triggerMorphPlanBuild(arg0_primary, arg0_secondary)
              }
              set_active_file_name('')
              set_raster_version((arg0_v) => arg0_v + 1)
              cullRasterCache(raster_cache_ref.current, preserve_keys_list, is_playing)
              schedule_upcoming_prefetch()
            }
          })
          .catch((arg0_err) => {
            in_flight_fetches_count_ref.current = Math.max(0, in_flight_fetches_count_ref.current - 1)
            if (in_flight_pair_key_ref.current === active_pair_key)
              in_flight_pair_key_ref.current = ''
            if (in_flight_fetches_count_ref.current === 0)
              set_loading_raster_safe(false)
            if (arg0_err?.name !== 'AbortError')
              console.error('Failed to load raster keyframe pair:', arg0_err)
          })
      }
    } else {
      current_interp_years_ref.current = null
      let cached_full = raster_cache_ref.current.get(cache_key_a)
      if (cached_full) {
        displayed_year_ref.current = primary_year
        if (!is_playing && last_applied_pair_key_ref.current !== active_pair_key) {
          last_applied_pair_key_ref.current = active_pair_key
          loaded_layer_id_ref.current = requested_layer_id
          set_raster_a(cached_full)
          set_raster_b(null)
          set_active_file_name('')
          set_raster_version((arg0_v) => arg0_v + 1)
        } else if (is_playing) {
          last_applied_pair_key_ref.current = active_pair_key
        }
        set_loading_raster_safe(false)
        schedule_upcoming_prefetch()
      } else if (
        !is_playing ||
        (typeof window !== 'undefined' && Boolean((window as any).__dataviewRenderDriver)) ||
        (in_flight_fetches_count_ref.current + prefetch_in_flight_ref.current.size) < 3
      ) {
        if (!is_playing)
          set_loading_raster_safe(true)
        in_flight_fetches_count_ref.current++
        let fetch_t0 = performance.now()

        fetchRasterKeyframe(
          requested_layer_id, primary_year, effective_selectors, effective_format, raster_cache_ref.current,
          has_selectors, layer_pixel_offset, fetch_signal, can_be_uninhabited, layer_threshold, 'full'
        )
          .then((arg0_primary) => {
            let dt_ms = Math.max(5, performance.now() - fetch_t0)
            avg_decode_ms_ref.current = avg_decode_ms_ref.current*0.7 + dt_ms*0.3
            in_flight_fetches_count_ref.current = Math.max(0, in_flight_fetches_count_ref.current - 1)
            if (in_flight_pair_key_ref.current === active_pair_key)
              in_flight_pair_key_ref.current = ''
            if (in_flight_fetches_count_ref.current === 0)
              set_loading_raster_safe(false)

            if (active_layer_id_ref.current !== requested_layer_id || latest_sel_part_ref.current !== sel_part)
              return
            if (!latest_is_playing_ref.current && load_req_id_ref.current !== current_req_id)
              return

            if (arg0_primary) {
              let is_render_driver_win = typeof window !== 'undefined' && Boolean((window as any).__dataviewRenderDriver)
              if (latest_is_playing_ref.current && !is_render_driver_win) {
                let disp_yr = displayed_year_ref.current ?? -Infinity
                if (primary_year <= disp_yr && latest_timeline_year_ref.current >= disp_yr)
                  return
              }
              displayed_year_ref.current = primary_year
              last_applied_pair_key_ref.current = active_pair_key
              loaded_layer_id_ref.current = requested_layer_id
              set_raster_a(arg0_primary)
              set_raster_b(null)
              set_active_file_name('')
              set_raster_version((arg0_v) => arg0_v + 1)
              cullRasterCache(raster_cache_ref.current, preserve_keys_list, is_playing)
              schedule_upcoming_prefetch()
            }
          })
          .catch((arg0_err) => {
            in_flight_fetches_count_ref.current = Math.max(0, in_flight_fetches_count_ref.current - 1)
            if (in_flight_pair_key_ref.current === active_pair_key)
              in_flight_pair_key_ref.current = ''
            if (in_flight_fetches_count_ref.current === 0)
              set_loading_raster_safe(false)
            if (arg0_err?.name !== 'AbortError')
              console.error('Failed to load raster keyframe:', arg0_err)
          })
      }
    }
  }, [
    active_layer,
    active_layer_id,
    active_variable_selectors,
    app_mode,
    data_format,
    is_headless_export,
    is_og_capture,
    is_playing,
    snap_to_keyframes,
    suppress_fetch,
    sync_month_with_timeline,
    timeline_year,
  ])

  //Compute active display raster based on app mode (Single Image or Image Difference)
  //During live playback, also perform synchronous render-pass cache lookup so cached keyframes swap in < 0,05 ms
  let sync_playback_raster: DecodedRaster | null = null
  if (!suppress_fetch && app_mode !== 'Image Difference' && is_playing && !is_headless_export && active_layer && active_layer_id && !String(active_layer.type || '').startsWith('vector.')) {
    let render_sel_part = ''
    if (active_layer.variable_selectors && Object.keys(active_layer.variable_selectors).length > 0) {
      let r_keys = Object.keys(active_layer.variable_selectors).sort()
      render_sel_part = r_keys.map((arg0_sk) => {
        let sel_def = active_layer.variable_selectors![arg0_sk]
        let opt_keys = Object.keys(sel_def.options || {})
        let raw_val = active_variable_selectors[arg0_sk]
        let chosen = Array.isArray(raw_val) ? raw_val : [raw_val || opt_keys[0] || '']
        let valid = chosen.filter((arg0_v) => sel_def.options[arg0_v])
        if (valid.length === 0 && opt_keys.length > 0)
          valid = [opt_keys[0]]
        return `${arg0_sk}=${valid.slice().sort().join(',')}`
      }).join(':')
    }
    let sync_hit = resolveSyncPlaybackRaster({
      activeLayer: active_layer,
      activeLayerId: active_layer_id,
      cache: raster_cache_ref.current,
      dataFormat: data_format,
      lastSync: last_sync_raster_ref.current,
      selPart: render_sel_part,
      snapToKeyframes: snap_to_keyframes,
      timelineYear: timeline_year,
    })
    if (sync_hit) {
      sync_playback_raster = sync_hit.raster
      displayed_year_ref.current = sync_hit.year
      loaded_layer_id_ref.current = active_layer_id
      last_sync_raster_ref.current = { layer_sel: sync_hit.layerSel, raster: sync_hit.raster, year: sync_hit.year }
      playback_state_ref.current.last_displayed_year = sync_hit.year
      playback_state_ref.current.last_displayed_sel_part = render_sel_part
    }
  }

  let is_raster_morph_pending = false
  if (sync_playback_raster) {
    display_raster = sync_playback_raster
  } else if (app_mode === 'Image Difference') {
    if (raster_a && raster_b) {
      display_raster = computeRasterDifference(raster_a, raster_b)
      ;(display_raster as any).isInterpolated = true
    } else {
      display_raster = raster_a
    }
  } else {
    if (!snap_to_keyframes && raster_a && raster_b) {
      let years = active_layer?.available_years || (active_layer as any)?.years || []
      let p_yr = years[0]
      let n_yr = years[years.length - 1]
      for (let i = 0; i < years.length; i++) {
        if (years[i] <= timeline_year)
          p_yr = years[i]
        if (years[i] >= timeline_year) {
          n_yr = years[i]
          break
        }
      }
      if (
        p_yr !== n_yr &&
        timeline_year > p_yr &&
        timeline_year < n_yr &&
        current_interp_years_ref.current &&
        current_interp_years_ref.current.prev_year === p_yr &&
        current_interp_years_ref.current.next_year === n_yr
      ) {
        let t = (timeline_year - p_yr)/(n_yr - p_yr)
        let interp_mode = active_layer?.interpolation || 'linear'
        let morph_plan_key = `${active_layer_id}:${interp_mode}:${p_yr}:${n_yr}:${raster_a.width}x${raster_a.height}`
        let cached_morph = (interp_mode === 'phase_sdf' || interp_mode === 'categorical_sdf')
          ? getCachedMorphPlan(morph_plan_key)
          : null
        if ((interp_mode === 'phase_sdf' || interp_mode === 'categorical_sdf') && !cached_morph)
          is_raster_morph_pending = true
        let last_interp = last_interp_pair_ref.current
        let same_dims = raster_a.width === raster_b.width && raster_a.height === raster_b.height

        let t_diff_threshold = is_playing ? 0.05 : 0.0001
        let now_interp_ms = performance.now()
        let within_play_throttle = Boolean(is_playing && (now_interp_ms - last_interp_ts_ref.current) < 40)
        if (!same_dims) {
          display_raster = raster_a
        } else if (
          last_interp &&
          last_interp.a === raster_a &&
          last_interp.b === raster_b &&
          (last_interp as any).morphVersion === morph_plan_version &&
          (Math.abs(last_interp.t - t) < t_diff_threshold || within_play_throttle) &&
          last_interp_raster_ref.current
        ) {
          display_raster = last_interp_raster_ref.current
          displayed_year_ref.current = p_yr + last_interp.t*(n_yr - p_yr)
        } else {
          last_interp_ts_ref.current = now_interp_ms
          let req_len = raster_a.width*raster_a.height
          if (!interp_buffer_ref.current || interp_buffer_ref.current.length !== req_len)
            interp_buffer_ref.current = new Float32Array(req_len)

          if (interp_mode === 'phase_sdf' && cached_morph && cached_morph.kind === 'phase_sdf') {
            display_raster = evaluatePhaseMorphRaster(raster_a, raster_b, cached_morph, t, interp_buffer_ref.current)
            ;(display_raster as any).isInterpolated = true
          } else if (interp_mode === 'categorical_sdf') {
            if (cached_morph && cached_morph.kind === 'categorical_sdf') {
              display_raster = evaluateCategoricalMorphRaster(raster_a, raster_b, cached_morph, t, interp_buffer_ref.current)
              ;(display_raster as any).isInterpolated = true
            } else {
              display_raster = evaluateNearestCategoricalFallback(raster_a, raster_b, t)
            }
          } else {
            let filter_uninhabited = !active_layer?.can_be_uninhabited
            display_raster = interpolateRasters(raster_a, raster_b, t, filter_uninhabited, interp_buffer_ref.current)
            ;(display_raster as any).isInterpolated = true
          }
          if (raster_a.fullWidth && raster_a.fullHeight) {
            display_raster.fullWidth = raster_a.fullWidth
            display_raster.fullHeight = raster_a.fullHeight
            display_raster.isLodPreview = Boolean(raster_a.isLodPreview)
          }
          displayed_year_ref.current = timeline_year
          last_interp_pair_ref.current = { a: raster_a, b: raster_b, morphVersion: morph_plan_version, t } as any
          last_interp_raster_ref.current = display_raster
        }
      } else {
        display_raster = raster_a
      }
    } else {
      display_raster = raster_a
    }
  }

  if (typeof window !== 'undefined' && !fast_push_pending_ref.current) {
    let is_current_layer_loaded = Boolean(display_raster && loaded_layer_id_ref.current === active_layer_id)
    ;(window as any).__rasterDisplayedYear = is_current_layer_loaded ? displayed_year_ref.current : null
    ;(window as any).__rasterFullResReady = Boolean(is_current_layer_loaded && !display_raster!.isLodPreview)
    ;(window as any).__rasterHeight = is_current_layer_loaded ? display_raster!.height : 0
    ;(window as any).__rasterLayerId = active_layer_id || null
    ;(window as any).__rasterLoadedLayerId = loaded_layer_id_ref.current
    ;(window as any).__rasterLoading = is_loading_raster
    ;(window as any).__rasterMorphPending = is_raster_morph_pending
    ;(window as any).__rasterWidth = is_current_layer_loaded ? display_raster!.width : 0
  }

  //Zero-stall direct-to-GPU layer switch delegated to gpu_fast_push helper
  let select_layer_fast = useCallback((
    arg0_layer: ParsedDataLayer | null,
    arg1_selectors: Record<string, string | string[]>,
    arg2_commit_react: () => void
  ): boolean => {
    let my_token = ++select_token_ref.current
    let target_layer = arg0_layer
    if (!target_layer || String(target_layer.type || '').startsWith('vector.')) {
      fast_push_pending_ref.current = false
      clearRasterDirectFromDeck()
      return false
    }
    if (disable_fast_gpu_push || app_mode === 'Image Difference' || is_headless_export || latest_is_playing_ref.current)
      return false

    return executeFastLayerSelection({
      absoluteBreaks: absolute_breaks,
      boundsMode: bounds_mode,
      cache: raster_cache_ref.current,
      commitReact: arg2_commit_react,
      dataFormat: data_format,
      isCurrentToken: () => select_token_ref.current === my_token,
      isPlaying: () => latest_is_playing_ref.current,
      landOpacityByLayer: land_opacity_by_layer,
      layer: target_layer,
      nonLandOpacityByLayer: non_land_opacity_by_layer,
      onCommitRaster: (arg0_r, arg1_with_react) => {
        startTransition(() => {
          if (select_token_ref.current !== my_token)
            return
          set_raster_a(arg0_r)
          set_raster_b(null)
          if (arg1_with_react)
            arg2_commit_react()
          else
            set_raster_version((arg0_v) => arg0_v + 1)
        })
      },
      onFullHydrationDone: (arg0_key) => {
        if (in_flight_full_key_ref.current === arg0_key)
          in_flight_full_key_ref.current = ''
      },
      onStartFastPush: (arg0_lid, arg1_key, arg2_yr, arg3_is_lod) => {
        primed_hit_ref.current = { layer_id: arg0_lid, pair_key: arg1_key, year: arg2_yr }
        displayed_year_ref.current = arg2_yr
        last_applied_pair_key_ref.current = arg1_key
        loaded_layer_id_ref.current = arg0_lid
        if (arg3_is_lod)
          in_flight_full_key_ref.current = arg1_key
        fast_push_pending_ref.current = true
      },
      onStopPending: () => {
        fast_push_pending_ref.current = false
      },
      percentileList: percentile_list,
      projection,
      selectors: arg1_selectors,
      snapToKeyframes: snap_to_keyframes,
      syncMonthWithTimeline: sync_month_with_timeline,
      timelineYear: latest_timeline_year_ref.current,
    })
  }, [absolute_breaks, app_mode, bounds_mode, data_format, disable_fast_gpu_push, is_headless_export, land_opacity_by_layer, non_land_opacity_by_layer, percentile_list, projection, snap_to_keyframes, sync_month_with_timeline])

  //Return statement
  return {
    activeFileName: active_file_name,
    clearCache: clear_cache,
    diffNameA: diff_name_a,
    diffNameB: diff_name_b,
    displayRaster: display_raster,
    isLoadingRaster: is_loading_raster,
    loadedYear: (display_raster && loaded_layer_id_ref.current === active_layer_id) ? displayed_year_ref.current : null,
    rasterA: raster_a,
    rasterB: raster_b,
    rasterCacheRef: raster_cache_ref,
    rasterVersion: raster_version,
    rawBytesA: raw_bytes_a,
    rawBytesB: raw_bytes_b,
    selectLayerFast: select_layer_fast,
    setActiveFileName: set_active_file_name,
    setDiffNameA: set_diff_name_a,
    setDiffNameB: set_diff_name_b,
    setRasterA: set_raster_a,
    setRasterB: set_raster_b,
    setRasterVersion: set_raster_version,
    setRawBytesA: set_raw_bytes_a,
    setRawBytesB: set_raw_bytes_b,
  }
}
