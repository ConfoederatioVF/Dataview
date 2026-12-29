import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N, type ProjectionType, type StadesterConfig } from '@framework/geopng/types.ts'
import { getStadesterCacheVersion } from './stadester_cache_version.ts'
import type { ScreenspaceFetchBudget } from './stadester_screenspace_cull.ts'
import {
  buildStadesterTimelineWindowKey,
  clearStadesterTimelineWindows,
  registerStadesterTimelineWindow,
  resolveStadesterPlaybackWindow,
  setStadesterLivePlaybackOwner,
  snapYearToAlignedWindow,
  unregisterStadesterTimelineWindow,
  type AlignedTimelineWindow,
  type StadesterTimelineWindowSpec,
} from './stadester_timeline_registry.ts'
import type { PrebuiltTimelineFrame } from './stadester_timeline_worker.ts'
import { buildStadesterOptsKey, buildStadesterViewKey } from './stadester_worker_client.ts'
import type { WorkerInMessage, WorkerOutMessage } from './stadester_worker_protocol.ts'

export interface UseStadesterTimelinePrebakeParams {
  borderDataset?: string
  config?: StadesterConfig
  dataset: string
  effectiveYear: number
  hasResult?: boolean
  includeAliases: boolean
  includePointsArray: boolean
  isOgCapture?: boolean
  isPlaying: boolean
  isViewportActive: boolean
  maxCities: number
  minPop: number
  playbackSpeed: number
  playbackYearsPerSec?: number
  prefixedNationalLabels?: boolean
  projection: ProjectionType
  selectedCityKey: string | null
  stadesterRevision: number
  viewState: any
  viewportBudget?: ScreenspaceFetchBudget
  windowH: number
  windowW: number
  workerRef: React.MutableRefObject<Worker | null>
}

export interface UseStadesterTimelinePrebakeResult {
  clearPrebuilt: () => void
  handleTimelineWorkerMessage: (arg0_msg: WorkerOutMessage) => boolean
  isTimelineActiveForYear: boolean
  isTimelinePending: boolean
  prebuiltFrame: PrebuiltTimelineFrame | undefined
  snappedYear: number
}

let MAX_PREBUILT_DESKTOP_BYTES = 160*1024*1024
let MAX_PREBUILT_DESKTOP_FRAMES = 180
let MAX_PREBUILT_MOBILE_BYTES = 24*1024*1024
let MAX_PREBUILT_MOBILE_FRAMES = 32


/**
 * Estimates total typed-array byte size of a single pre-baked `PrebuiltTimelineFrame` so dense
 * high-city eras (`minPop = 0`) stay strictly inside the main-thread memory budget.
 *
 * @param {PrebuiltTimelineFrame | undefined} arg0_frame
 *
 * @returns {number}
 */
function estimatePrebuiltFrameBytes (arg0_frame: PrebuiltTimelineFrame | undefined): number {
  //Convert from parameters
  let fr = arg0_frame

  //Guard clauses
  if (!fr)
    return 0

  //Declare local instance variables
  let attrs: any = fr.binaryAttributes
  let bytes = 8192

  //Function body
  if (attrs && typeof attrs === 'object') {
    let keys = Object.keys(attrs)
    for (let i = 0; i < keys.length; i++) {
      let v = attrs[keys[i]]
      if (v && typeof v.byteLength === 'number')
        bytes += v.byteLength
      else if (v?.value && typeof v.value.byteLength === 'number')
        bytes += v.value.byteLength
    }
  }
  if (Array.isArray(fr.labels))
    bytes += fr.labels.length*160
  if (Array.isArray(fr.points))
    bytes += fr.points.length*224

  //Return statement
  return bytes
}


/**
 * Manages off-thread fetching and pre-baking of `STADTL01` multi-year Stadestér GPU frames so
 * timelapse playback commits every year synchronously in `< 0,05 ms` with zero worker stalls.
 *
 * @param {UseStadesterTimelinePrebakeParams} arg0_params
 *
 * @returns {UseStadesterTimelinePrebakeResult}
 */
export function useStadesterTimelinePrebake (
  arg0_params: UseStadesterTimelinePrebakeParams
): UseStadesterTimelinePrebakeResult {
  //Convert from parameters
  let p = arg0_params

  //Declare local instance variables
  let [, set_prebuilt_tick] = useState<number>(0)
  let can_use_timeline_ref = useRef<boolean>(false)
  let completed_packs_ref = useRef<Set<string>>(new Set())
  let current_year_ref = useRef<number>(p.effectiveYear)
  let failed_packs_ref = useRef<Set<string>>(new Set())
  let in_flight_packs_ref = useRef<Map<string, StadesterTimelineWindowSpec>>(new Map())
  let last_served_year_ref = useRef<number>(-Infinity)
  let prebuilt_bytes_ref = useRef<number>(0)
  let prebuilt_frames_ref = useRef<Map<number, PrebuiltTimelineFrame>>(new Map())
  let prebuilt_style_key_ref = useRef<string>('')
  let schedule_prefetch_ref = useRef<() => void>(() => {})
  let active_window_range_ref = useRef<{ end: number; key: string; start: number } | null>(null)
  let is_mobile = typeof window !== 'undefined' && window.innerWidth < 768
  let was_playing_ref = useRef<boolean>(false)

  //Function body
  current_year_ref.current = p.effectiveYear

  let can_use_timeline = Boolean(
    p.config?.enabled &&
    p.isPlaying
  )
  can_use_timeline_ref.current = can_use_timeline

  //Use regional/local bbox STADTL01 packs only when genuinely zoomed in (`z >= ~3.2`); global pack covers wide/low-zoom views with zero HTTP on pan/zoom
  let vb = p.viewportBudget
  let use_local_bbox = Boolean(
    vb &&
    vb.isZoomedViewport &&
    vb.exactLonSpan < 110 &&
    vb.exactLatSpan < 60
  )
  let effective_bbox: [number, number, number, number] | undefined = use_local_bbox ? vb!.fetchBbox : undefined
  let effective_bbox_key = effective_bbox ? effective_bbox.map((arg0_v) => Number(arg0_v.toFixed(2))).join(',') : ''
  let global_cap = p.maxCities > 0 ? Math.min(p.maxCities, 16000) : 12000
  let timeline_bbox_cap = p.maxCities > 0 ? Math.min(vb?.serverMax ?? p.maxCities, p.maxCities) : Math.min(vb?.serverMax ?? 6000, 6000)
  let fetch_max_cities = use_local_bbox ? timeline_bbox_cap : global_cap
  let aligned_win: AlignedTimelineWindow = resolveStadesterPlaybackWindow(p.effectiveYear, is_mobile, use_local_bbox, p.playbackYearsPerSec)
  let snapped_year = snapYearToAlignedWindow(p.effectiveYear, aligned_win)
  current_year_ref.current = snapped_year

  let view_key = buildStadesterViewKey(p.viewState, p.windowW, p.windowH)
  let opts_key = p.config
    ? buildStadesterOptsKey(p.config, {
      expectViewportStream: false,
      expectWorldStream: false,
      includePointsArray: p.includePointsArray,
      maxCities: p.maxCities,
      minPop: p.minPop,
      prefixedNationalLabels: Boolean(p.prefixedNationalLabels),
      projection: p.projection,
      selectedCityKey: p.selectedCityKey,
    })
    : ''
  let border_dataset = (
    p.borderDataset === 'dejure_borders' ||
    p.borderDataset === 'simplified_borders' ||
    p.borderDataset === 'statistical_borders'
  ) ? 'dejure_borders' : 'defacto_borders'
  let cache_version = getStadesterCacheVersion(p.dataset)
  let cur_style_view_key = `${p.dataset}:${border_dataset}:${cache_version}:${p.minPop}:${fetch_max_cities}:${p.maxCities}:${p.includeAliases ? 1 : 0}:${effective_bbox_key}:${p.stadesterRevision}:${opts_key}:${view_key}`

  let clearPrebuilt = useCallback(() => {
    prebuilt_bytes_ref.current = 0
    prebuilt_frames_ref.current.clear()
    prebuilt_style_key_ref.current = ''
    completed_packs_ref.current.clear()
    failed_packs_ref.current.clear()
    in_flight_packs_ref.current.clear()
    active_window_range_ref.current = null
    last_served_year_ref.current = -Infinity
    clearStadesterTimelineWindows()
    p.workerRef.current?.postMessage({ type: 'CANCEL_TIMELINE_PACK' } as WorkerInMessage)
  }, [p.workerRef])

  let handleTimelineWorkerMessage = useCallback((arg0_msg: WorkerOutMessage): boolean => {
    if (arg0_msg.type === 'TIMELINE_PACK_ERROR') {
      let failed_spec = in_flight_packs_ref.current.get(arg0_msg.packKey)
      in_flight_packs_ref.current.delete(arg0_msg.packKey)
      failed_packs_ref.current.add(arg0_msg.packKey)
      if (failed_spec)
        unregisterStadesterTimelineWindow(failed_spec)
      if (active_window_range_ref.current?.key === arg0_msg.packKey)
        active_window_range_ref.current = null
      return true
    }

    if (arg0_msg.type !== 'TIMELINE_FRAMES_BATCH')
      return false

    if (arg0_msg.isFinal) {
      in_flight_packs_ref.current.delete(arg0_msg.packKey)
      if (arg0_msg.styleViewKey === prebuilt_style_key_ref.current)
        completed_packs_ref.current.add(arg0_msg.packKey)
    }

    if (arg0_msg.styleViewKey !== prebuilt_style_key_ref.current)
      return true

    let max_bytes = is_mobile ? MAX_PREBUILT_MOBILE_BYTES : MAX_PREBUILT_DESKTOP_BYTES
    let max_frames = is_mobile ? MAX_PREBUILT_MOBILE_FRAMES : MAX_PREBUILT_DESKTOP_FRAMES
    let map = prebuilt_frames_ref.current
    let cur_yr = current_year_ref.current
    let needed_cur_yr = !map.has(cur_yr)
    let should_wake = false
    let prev_served = last_served_year_ref.current

    for (let i = 0; i < arg0_msg.frames.length; i++) {
      let fr = arg0_msg.frames[i]
      //Do not overwrite the live currently-rendered playback year (prevents LIVE_DIRECT_SYNC vs LOAD_TIMELINE_PACK same-year flash)
      if (fr.renderedYear === cur_yr && map.has(fr.renderedYear))
        continue
      let fr_bytes = estimatePrebuiltFrameBytes(fr)
      let prev_fr = map.get(fr.renderedYear)
      if (prev_fr) {
        prebuilt_bytes_ref.current = Math.max(0, prebuilt_bytes_ref.current - estimatePrebuiltFrameBytes(prev_fr))
        map.delete(fr.renderedYear)
      }
      for (; map.size >= max_frames || (map.size > 0 && prebuilt_bytes_ref.current + fr_bytes > max_bytes);) {
        let oldest = map.keys().next().value
        if (oldest !== undefined) {
          let old_fr = map.get(oldest)
          if (old_fr)
            prebuilt_bytes_ref.current = Math.max(0, prebuilt_bytes_ref.current - estimatePrebuiltFrameBytes(old_fr))
          map.delete(oldest)
        } else {
          break
        }
      }
      map.set(fr.renderedYear, fr)
      prebuilt_bytes_ref.current += fr_bytes
      if (fr.renderedYear === cur_yr || (fr.renderedYear <= cur_yr && fr.renderedYear > prev_served))
        should_wake = true
    }

    //Wake React immediately whenever the current playback year OR a fresher monotonic catch-up frame arrives
    if (should_wake && (needed_cur_yr || prev_served < cur_yr))
      set_prebuilt_tick((arg0_prev) => arg0_prev + 1)

    //Chain the next lookahead pack immediately once this pack completes with zero idle gap
    if (arg0_msg.isFinal && can_use_timeline_ref.current)
      schedule_prefetch_ref.current()
    return true
  }, [is_mobile])

  let effective_bbox_ref = useRef<[number, number, number, number] | undefined>(effective_bbox)
  effective_bbox_ref.current = effective_bbox

  let build_layout_template = useCallback(() => {
    let vs = p.viewState
    let serialisable_view_state = vs
      ? {
          altitude: vs.altitude,
          bearing: vs.bearing,
          latitude: vs.latitude,
          longitude: vs.longitude,
          pitch: vs.pitch,
          position: Array.isArray(vs.position) ? [...vs.position] : undefined,
          rotationOrbit: vs.rotationOrbit,
          rotationX: vs.rotationX,
          target: Array.isArray(vs.target) ? [...vs.target] : undefined,
          zoom: vs.zoom,
        }
      : null
    let serialisable_display_options = p.config?.display_options
      ? Object.fromEntries(
          Object.entries(p.config.display_options).filter(([, arg0_val]) => typeof arg0_val !== 'function')
        )
      : undefined
    return {
      bubbleSize: p.config?.bubbleSize ?? 1.0,
      colorMode: p.config?.colorMode || 'growth',
      displayOptions: serialisable_display_options,
      excludedRegions: Array.isArray(p.config?.excludedRegions) && p.config!.excludedRegions.length > 0 ? [...p.config!.excludedRegions] : undefined,
      growthPalette: p.config?.growthPalette || 'Rainbow',
      heuristicCulling: p.config?.heuristicCulling !== undefined ? Boolean(p.config.heuristicCulling) : true,
      includePointsArray: p.includePointsArray,
      isMobile: is_mobile,
      labelCollision: p.config?.labelCollision !== false,
      labelFontSize: p.config?.labelFontSize ?? 1.0,
      labelGuaranteedTopN: p.config?.labelGuaranteedTopN ?? DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N,
      labelPadding: p.config?.labelPadding !== false,
      largeCityContrast: p.config?.largeCityContrast ?? 1.0,
      opacity: p.config?.opacity !== undefined ? p.config.opacity : 0.7,
      populationPalette: p.config?.populationPalette || 'Plasma',
      prefixedNationalLabels: Boolean(p.prefixedNationalLabels),
      projection: p.projection,
      regionPalette: p.config?.regionPalette || 'Default',
      selectedCityKey: p.selectedCityKey,
      selectedRegions: Array.isArray(p.config?.selectedRegions) && p.config!.selectedRegions.length > 0 ? [...p.config!.selectedRegions] : undefined,
      showCapitals: p.config?.showCapitals !== false,
      showLabels: p.config?.showLabels !== false,
      viewState: serialisable_view_state,
      windowH: p.windowH,
      windowW: p.windowW,
    }
  }, [is_mobile, p.config, p.includePointsArray, p.prefixedNationalLabels, p.projection, p.selectedCityKey, p.viewState, p.windowH, p.windowW])

  let dispatch_timeline_window = useCallback((
    arg0_win: AlignedTimelineWindow,
    arg1_register_active: boolean,
    arg2_is_prefetch: boolean = false
  ): 'busy' | 'covered' | 'dispatched' => {
    if (!p.workerRef.current || !p.config)
      return 'busy'

    if (prebuilt_style_key_ref.current !== cur_style_view_key) {
      active_window_range_ref.current = null
      prebuilt_bytes_ref.current = 0
      prebuilt_frames_ref.current.clear()
      completed_packs_ref.current.clear()
      failed_packs_ref.current.clear()
      in_flight_packs_ref.current.clear()
      last_served_year_ref.current = -Infinity
      prebuilt_style_key_ref.current = cur_style_view_key
    }

    let s_y = Math.max(-10000, Math.min(2026, arg0_win.startYear))
    let e_y = Math.max(s_y, Math.min(2026, arg0_win.endYear))
    let step = Math.max(1, arg0_win.step)
    let start_check_y = snapYearToAlignedWindow(s_y, arg0_win)
    let cur_check_y = snapYearToAlignedWindow(Math.max(s_y, Math.min(e_y, current_year_ref.current)), arg0_win)
    let end_check_y = snapYearToAlignedWindow(e_y, arg0_win)
    let mid_y = snapYearToAlignedWindow(Math.floor((s_y + e_y)/2), arg0_win)
    let map = prebuilt_frames_ref.current
    let spec: StadesterTimelineWindowSpec = {
      bboxKey: effective_bbox_key || undefined,
      borderDataset: border_dataset,
      dataset: p.dataset,
      endYear: e_y,
      includeAliases: p.includeAliases,
      maxCities: fetch_max_cities,
      minPop: p.minPop,
      startYear: s_y,
      step,
    }
    let pack_key = `${buildStadesterTimelineWindowKey(spec)}:${cur_style_view_key}`
    if (failed_packs_ref.current.has(pack_key))
      return 'busy'
    if (arg1_register_active)
      registerStadesterTimelineWindow(spec)

    let is_covered = Boolean(
      (completed_packs_ref.current.has(pack_key) && map.has(cur_check_y) && map.has(end_check_y)) ||
      (map.has(start_check_y) && map.has(mid_y) && map.has(end_check_y))
    )
    if (is_covered) {
      if (arg1_register_active && !arg2_is_prefetch)
        active_window_range_ref.current = { end: e_y, key: pack_key, start: s_y }
      return 'covered'
    }

    if (in_flight_packs_ref.current.has(pack_key))
      return 'busy'
    if (arg2_is_prefetch && in_flight_packs_ref.current.size > 0)
      return 'busy'

    //Worker cancels any previous LOAD_TIMELINE_PACK job; clear superseded in-flight entries so prefetch never stalls
    in_flight_packs_ref.current.clear()
    in_flight_packs_ref.current.set(pack_key, spec)
    if (arg1_register_active && (!arg2_is_prefetch || !active_window_range_ref.current))
      active_window_range_ref.current = { end: e_y, key: pack_key, start: s_y }

    let is_render_driver = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('render_driver') === '1'
    p.workerRef.current.postMessage({
      bbox: effective_bbox_ref.current,
      borderDataset: border_dataset,
      cacheVersion: cache_version,
      dataset: p.dataset,
      endYear: e_y,
      includeAliases: p.includeAliases,
      isPlaying: Boolean(p.isPlaying),
      layoutTemplate: build_layout_template(),
      maxCities: fetch_max_cities,
      minPop: p.minPop,
      packKey: pack_key,
      priorityYear: is_render_driver ? s_y : current_year_ref.current,
      startYear: s_y,
      step,
      styleViewKey: cur_style_view_key,
      type: 'LOAD_TIMELINE_PACK',
      viewportMaxCities: p.maxCities,
    } as WorkerInMessage)
    return 'dispatched'
  }, [
    build_layout_template,
    border_dataset,
    cache_version,
    cur_style_view_key,
    effective_bbox_key,
    fetch_max_cities,
    p.config,
    p.dataset,
    p.includeAliases,
    p.isPlaying,
    p.maxCities,
    p.minPop,
    p.playbackSpeed,
    p.workerRef,
  ])

  schedule_prefetch_ref.current = () => {
    if (!can_use_timeline_ref.current || in_flight_packs_ref.current.size > 0)
      return
    let base_win = resolveStadesterPlaybackWindow(current_year_ref.current, is_mobile, use_local_bbox, p.playbackYearsPerSec)
    if (base_win.endYear >= 2026)
      return
    let span_yrs = Math.max(1, base_win.endYear - base_win.startYear)
    let remaining_yrs = base_win.endYear - current_year_ref.current
    if (is_mobile || use_local_bbox) {
      if (remaining_yrs > Math.max(20, span_yrs*0.65))
        return
      let next_win = resolveStadesterPlaybackWindow(base_win.endYear + 1, is_mobile, use_local_bbox, p.playbackYearsPerSec)
      dispatch_timeline_window(next_win, true, true)
      return
    }
    //Desktop global: prefetch 1 window ahead once past the midpoint (or within 20 yrs), avoiding 4-window stalls and LRU eviction
    let yps = p.playbackYearsPerSec ?? 10
    if (remaining_yrs > Math.max(20, span_yrs*0.55) && yps < 30)
      return
    let max_ahead = yps >= 40 ? 2 : 1
    let cursor_end = base_win.endYear
    for (let ahead = 0; ahead < max_ahead && cursor_end < 2026 && in_flight_packs_ref.current.size === 0; ahead++) {
      let next_win = resolveStadesterPlaybackWindow(cursor_end + 1, false, false, p.playbackYearsPerSec)
      let status = dispatch_timeline_window(next_win, true, true)
      if (status !== 'covered')
        break
      cursor_end = next_win.endYear
    }
  }

  useLayoutEffect(() => {
    setStadesterLivePlaybackOwner(can_use_timeline ? `${p.dataset}:${border_dataset}` : null)
    return () => {
      setStadesterLivePlaybackOwner(null)
    }
  }, [border_dataset, can_use_timeline, p.dataset])

  //Dispatch `LOAD_TIMELINE_PACK` synchronously before paint when playback begins (aligned buckets prevent sliding-window storms)
  useLayoutEffect(() => {
    if (!can_use_timeline) {
      was_playing_ref.current = false
      active_window_range_ref.current = null
      return
    }
    let just_started_playing = !was_playing_ref.current
    if (just_started_playing) {
      was_playing_ref.current = true
      last_served_year_ref.current = -Infinity
    }
    if (!p.workerRef.current || !p.config)
      return

    if (prebuilt_style_key_ref.current !== cur_style_view_key) {
      active_window_range_ref.current = null
      prebuilt_bytes_ref.current = 0
      prebuilt_frames_ref.current.clear()
      completed_packs_ref.current.clear()
      failed_packs_ref.current.clear()
      in_flight_packs_ref.current.clear()
      last_served_year_ref.current = -Infinity
      prebuilt_style_key_ref.current = cur_style_view_key
    }

    let is_render_driver = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('render_driver') === '1'
    if (!is_render_driver && (just_started_playing || in_flight_packs_ref.current.size > 0))
      p.workerRef.current.postMessage({ priorityYear: snapped_year, type: 'UPDATE_TIMELINE_PRIORITY_YEAR' } as WorkerInMessage)

    //If the exact playhead year is not yet baked (e.g. cold start or mid-play pan/zoom), immediately run a
    //single-flight direct load on the parallel worker thread so Stadestér updates smoothly without waiting for a full pack.
    //Suppressed in `?render_driver=1` so parallel render workers strictly share canonical deterministic `STADTL01` packs.
    if (!is_render_driver && !prebuilt_frames_ref.current.has(snapped_year)) {
      p.workerRef.current.postMessage({
        bbox: effective_bbox_ref.current,
        borderDataset: border_dataset,
        cacheVersion: cache_version,
        dataset: p.dataset,
        includeAliases: p.includeAliases,
        layoutTemplate: build_layout_template(),
        maxCities: fetch_max_cities,
        minPop: p.minPop,
        styleViewKey: cur_style_view_key,
        targetYear: snapped_year,
        type: 'LIVE_DIRECT_SYNC',
        viewportMaxCities: p.maxCities,
      } as WorkerInMessage)
    }

    let cur_status = dispatch_timeline_window(aligned_win, true, false)
    if (cur_status === 'covered' && in_flight_packs_ref.current.size === 0)
      schedule_prefetch_ref.current()
  }, [aligned_win.endYear, aligned_win.startYear, aligned_win.step, border_dataset, build_layout_template, cache_version, can_use_timeline, cur_style_view_key, dispatch_timeline_window, fetch_max_cities, is_mobile, p.config, p.dataset, p.effectiveYear, p.includeAliases, p.maxCities, p.minPop, p.workerRef, snapped_year, use_local_bbox])

  //Idle background pre-bake for current aligned desktop window after first cities render settles so cold boot stays stutter-free
  useEffect(() => {
    if (p.isOgCapture || p.isPlaying || is_mobile || !p.config?.enabled || !p.workerRef.current || !p.hasResult)
      return
    let idle_id: number | null = null
    let timer_id = setTimeout(() => {
      let run_prebake = () => {
        idle_id = null
        dispatch_timeline_window(aligned_win, false)
      }
      if (typeof window !== 'undefined' && typeof (window as any).requestIdleCallback === 'function')
        idle_id = (window as any).requestIdleCallback(run_prebake, { timeout: 1500 })
      else
        run_prebake()
    }, 1800)
    return () => {
      clearTimeout(timer_id)
      if (idle_id !== null && typeof window !== 'undefined' && typeof (window as any).cancelIdleCallback === 'function')
        (window as any).cancelIdleCallback(idle_id)
    }
  }, [aligned_win.endYear, aligned_win.startYear, aligned_win.step, dispatch_timeline_window, is_mobile, p.config?.enabled, p.hasResult, p.includePointsArray, p.isOgCapture, p.isPlaying, p.workerRef])

  let prebuilt_frame: PrebuiltTimelineFrame | undefined = undefined
  let has_exact_prebuilt = false
  if (can_use_timeline && prebuilt_style_key_ref.current === cur_style_view_key) {
    let exact = prebuilt_frames_ref.current.get(snapped_year)
    if (exact) {
      has_exact_prebuilt = true
      prebuilt_frame = exact
      last_served_year_ref.current = snapped_year
    } else {
      //Monotonic forward fallback: if the exact year is still baking, serve the freshest baked year <= snapped_year (NEVER snapping backward)
      let min_allowed = (snapped_year >= last_served_year_ref.current) ? last_served_year_ref.current : aligned_win.startYear
      let best_yr = -Infinity
      for (let [yr, fr] of prebuilt_frames_ref.current.entries()) {
        if (yr <= snapped_year && yr >= min_allowed && yr > best_yr) {
          best_yr = yr
          prebuilt_frame = fr
        }
      }
      if (prebuilt_frame)
        last_served_year_ref.current = best_yr
    }
  }

  let aw = active_window_range_ref.current
  let is_timeline_active_for_year = Boolean(
    can_use_timeline &&
    (prebuilt_frame !== undefined || (aw !== null && p.effectiveYear >= aw.start && p.effectiveYear <= aw.end))
  )
  let is_timeline_pending = Boolean(is_timeline_active_for_year && !has_exact_prebuilt)

  //Return statement
  return {
    clearPrebuilt,
    handleTimelineWorkerMessage,
    isTimelineActiveForYear: is_timeline_active_for_year,
    isTimelinePending: is_timeline_pending,
    prebuiltFrame: prebuilt_frame,
    snappedYear: snapped_year,
  }
}


/**
 * Schedules idle off-thread full-year spatial prewarm in the worker so pan/zoom/projection jumps hit `< 1 ms` with zero HTTP.
 */
export function useStadesterIdleYearPrewarm (arg0_params: {
  dataset: string
  dateKey: string
  day?: number
  enableViewportStreaming: boolean
  enabled: boolean
  hasResult: boolean
  includeAliases: boolean
  isOgCapture?: boolean
  isPlaying: boolean
  minPop: number
  month?: number
  prewarmTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>
  prewarmedKeyRef: React.MutableRefObject<string>
  stadesterRevision: number
  workerRef: React.MutableRefObject<Worker | null>
  year: number
}): void {
  let p = arg0_params
  useEffect(() => {
    if (p.prewarmTimerRef.current) {
      clearTimeout(p.prewarmTimerRef.current)
      p.prewarmTimerRef.current = null
    }
    if (p.isOgCapture || !p.workerRef.current || !p.enabled || !p.enableViewportStreaming || !p.hasResult || p.isPlaying)
      return
    let cur_key = `${p.dataset}:${p.dateKey}:${p.minPop}:${p.includeAliases ? 1 : 0}`
    if (p.prewarmedKeyRef.current === cur_key)
      return
    p.prewarmTimerRef.current = setTimeout(() => {
      p.prewarmTimerRef.current = null
      p.workerRef.current?.postMessage({
        cacheVersion: getStadesterCacheVersion(p.dataset),
        dataset: p.dataset,
        day: p.day,
        includeAliases: p.includeAliases,
        minPop: p.minPop,
        month: p.month,
        type: 'PREWARM_YEAR',
        year: p.year,
      } as WorkerInMessage)
    }, 1200)
    return () => {
      if (p.prewarmTimerRef.current) {
        clearTimeout(p.prewarmTimerRef.current)
        p.prewarmTimerRef.current = null
      }
    }
  }, [
    p.dataset,
    p.dateKey,
    p.day,
    p.enableViewportStreaming,
    p.enabled,
    p.hasResult,
    p.includeAliases,
    p.isOgCapture,
    p.isPlaying,
    p.minPop,
    p.month,
    p.prewarmTimerRef,
    p.prewarmedKeyRef,
    p.stadesterRevision,
    p.workerRef,
    p.year,
  ])
}
