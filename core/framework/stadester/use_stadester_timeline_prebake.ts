import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ProjectionType, StadesterConfig } from '@framework/geopng/types.ts'
import {
  buildStadesterTimelineWindowKey,
  clearStadesterTimelineWindows,
  registerStadesterTimelineWindow,
  resolveStadesterPlaybackWindow,
  unregisterStadesterTimelineWindow,
  type StadesterTimelineWindowSpec,
} from './stadester_timeline_registry.ts'
import type { PrebuiltTimelineFrame } from './stadester_timeline_worker.ts'
import { buildStadesterOptsKey, buildStadesterViewKey } from './stadester_worker_client.ts'
import type { WorkerInMessage, WorkerOutMessage } from './stadester_worker_protocol.ts'

export interface UseStadesterTimelinePrebakeParams {
  config?: StadesterConfig
  dataset: string
  effectiveYear: number
  includeAliases: boolean
  includePointsArray: boolean
  isPlaying: boolean
  isViewportActive: boolean
  maxCities: number
  minPop: number
  playbackSpeed: number
  projection: ProjectionType
  selectedCityKey: string | null
  stadesterRevision: number
  viewState: any
  windowH: number
  windowW: number
  workerRef: React.MutableRefObject<Worker | null>
}

export interface UseStadesterTimelinePrebakeResult {
  clearPrebuilt: () => void
  handleTimelineWorkerMessage: (arg0_msg: WorkerOutMessage) => boolean
  isTimelineActiveForYear: boolean
  prebuiltFrame: PrebuiltTimelineFrame | undefined
}

let MAX_PREBUILT_DESKTOP_FRAMES = 96
let MAX_PREBUILT_MOBILE_FRAMES = 24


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
  let current_year_ref = useRef<number>(p.effectiveYear)
  let in_flight_packs_ref = useRef<Map<string, StadesterTimelineWindowSpec>>(new Map())
  let prebuilt_frames_ref = useRef<Map<number, PrebuiltTimelineFrame>>(new Map())
  let prebuilt_style_key_ref = useRef<string>('')
  let active_window_range_ref = useRef<{ end: number; key: string; start: number } | null>(null)
  let is_mobile = typeof window !== 'undefined' && window.innerWidth < 768

  //Function body
  current_year_ref.current = p.effectiveYear

  let can_use_timeline = Boolean(
    p.config?.enabled &&
    p.isPlaying &&
    p.playbackSpeed > 0.1 &&
    !p.isViewportActive &&
    !p.includePointsArray
  )

  let view_key = buildStadesterViewKey(p.viewState, p.windowW, p.windowH)
  let opts_key = p.config
    ? buildStadesterOptsKey(p.config, {
      expectViewportStream: false,
      expectWorldStream: false,
      includePointsArray: false,
      maxCities: p.maxCities,
      minPop: p.minPop,
      projection: p.projection,
      selectedCityKey: p.selectedCityKey,
    })
    : ''
  let cur_style_view_key = `${p.dataset}:${p.minPop}:${p.maxCities}:${p.includeAliases ? 1 : 0}:${p.stadesterRevision}:${opts_key}:${view_key}`

  let clearPrebuilt = useCallback(() => {
    prebuilt_frames_ref.current.clear()
    prebuilt_style_key_ref.current = ''
    in_flight_packs_ref.current.clear()
    active_window_range_ref.current = null
    clearStadesterTimelineWindows()
    p.workerRef.current?.postMessage({ type: 'CANCEL_TIMELINE_PACK' } as WorkerInMessage)
  }, [p.workerRef])

  let handleTimelineWorkerMessage = useCallback((arg0_msg: WorkerOutMessage): boolean => {
    if (arg0_msg.type === 'TIMELINE_PACK_ERROR') {
      let failed_spec = in_flight_packs_ref.current.get(arg0_msg.packKey)
      in_flight_packs_ref.current.delete(arg0_msg.packKey)
      if (failed_spec)
        unregisterStadesterTimelineWindow(failed_spec)
      if (active_window_range_ref.current?.key === arg0_msg.packKey)
        active_window_range_ref.current = null
      return true
    }

    if (arg0_msg.type !== 'TIMELINE_FRAMES_BATCH')
      return false

    if (arg0_msg.isFinal)
      in_flight_packs_ref.current.delete(arg0_msg.packKey)

    if (arg0_msg.styleViewKey !== prebuilt_style_key_ref.current)
      return true

    let max_frames = is_mobile ? MAX_PREBUILT_MOBILE_FRAMES : MAX_PREBUILT_DESKTOP_FRAMES
    let map = prebuilt_frames_ref.current
    let cur_yr = current_year_ref.current
    let needed_cur_yr = !map.has(cur_yr)
    let cur_yr_arrived = false

    for (let i = 0; i < arg0_msg.frames.length; i++) {
      let fr = arg0_msg.frames[i]
      if (map.has(fr.renderedYear))
        map.delete(fr.renderedYear)
      for (; map.size >= max_frames;) {
        let oldest = map.keys().next().value
        if (oldest !== undefined)
          map.delete(oldest)
        else
          break
      }
      map.set(fr.renderedYear, fr)
      if (fr.renderedYear === cur_yr)
        cur_yr_arrived = true
    }

    //Only trigger a React render if the currently awaited playback year just arrived
    if (needed_cur_yr && cur_yr_arrived)
      set_prebuilt_tick((arg0_prev) => arg0_prev + 1)
    return true
  }, [is_mobile])

  let dispatch_timeline_window = useCallback((arg0_start: number, arg1_end: number, arg2_register_active: boolean) => {
    if (!p.workerRef.current || !p.config)
      return

    if (prebuilt_style_key_ref.current !== cur_style_view_key) {
      prebuilt_frames_ref.current.clear()
      in_flight_packs_ref.current.clear()
      prebuilt_style_key_ref.current = cur_style_view_key
    }

    let s_y = Math.max(-3500, Math.min(2026, arg0_start))
    let e_y = Math.max(s_y, Math.min(2026, arg1_end))
    let mid_y = Math.min(e_y, s_y + Math.min(6, Math.floor((e_y - s_y)/2)))
    let map = prebuilt_frames_ref.current
    let spec: StadesterTimelineWindowSpec = {
      dataset: p.dataset,
      endYear: e_y,
      includeAliases: p.includeAliases,
      maxCities: p.maxCities,
      minPop: p.minPop,
      startYear: s_y,
    }
    if (arg2_register_active)
      registerStadesterTimelineWindow(spec)
    if (map.has(s_y) && map.has(mid_y) && map.has(e_y)) {
      if (arg2_register_active)
        active_window_range_ref.current = { end: e_y, key: `${buildStadesterTimelineWindowKey(spec)}:${cur_style_view_key}`, start: s_y }
      return
    }

    let pack_key = `${buildStadesterTimelineWindowKey(spec)}:${cur_style_view_key}`
    if (in_flight_packs_ref.current.has(pack_key))
      return

    in_flight_packs_ref.current.set(pack_key, spec)
    if (arg2_register_active)
      active_window_range_ref.current = { end: e_y, key: pack_key, start: s_y }

    p.workerRef.current.postMessage({
      dataset: p.dataset,
      endYear: e_y,
      includeAliases: p.includeAliases,
      layoutTemplate: {
        bubbleSize: p.config.bubbleSize ?? 1.0,
        colorMode: p.config.colorMode || 'growth',
        displayOptions: p.config.display_options,
        growthPalette: p.config.growthPalette || 'Rainbow',
        heuristicCulling: p.config.heuristicCulling !== undefined ? Boolean(p.config.heuristicCulling) : true,
        isMobile: is_mobile,
        labelCollision: p.config.labelCollision !== false,
        largeCityContrast: p.config.largeCityContrast ?? 1.0,
        opacity: p.config.opacity !== undefined ? p.config.opacity : 0.7,
        populationPalette: p.config.populationPalette || 'Plasma',
        projection: p.projection,
        regionPalette: p.config.regionPalette || 'Default',
        selectedCityKey: p.selectedCityKey,
        showCapitals: p.config.showCapitals !== false,
        showLabels: p.config.showLabels !== false,
        viewState: p.viewState,
        windowH: p.windowH,
        windowW: p.windowW,
      },
      maxCities: p.maxCities,
      minPop: p.minPop,
      packKey: pack_key,
      priorityYear: p.effectiveYear,
      startYear: s_y,
      step: 1,
      styleViewKey: cur_style_view_key,
      type: 'LOAD_TIMELINE_PACK',
    } as WorkerInMessage)
  }, [
    cur_style_view_key,
    is_mobile,
    p.config,
    p.dataset,
    p.effectiveYear,
    p.includeAliases,
    p.maxCities,
    p.minPop,
    p.projection,
    p.selectedCityKey,
    p.viewState,
    p.windowH,
    p.windowW,
    p.workerRef,
  ])

  //Dispatch `LOAD_TIMELINE_PACK` synchronously before paint when playback begins so `useStadesterCities` skips redundant per-year HTTP calls
  useLayoutEffect(() => {
    if (!can_use_timeline || !p.workerRef.current || !p.config)
      return

    let win = resolveStadesterPlaybackWindow(p.effectiveYear, is_mobile)
    dispatch_timeline_window(win.startYear, win.endYear, true)
    if (win.endYear < 2026 && (win.endYear - p.effectiveYear) <= 12)
      dispatch_timeline_window(win.endYear + 1, Math.min(2026, win.endYear + win.windowLen), true)
  }, [can_use_timeline, dispatch_timeline_window, is_mobile, p.config, p.effectiveYear, p.workerRef])

  //Idle background pre-bake for desktop modern timeline window (1950..2026) so initial Play starts with zero buffering
  useEffect(() => {
    if (p.isPlaying || is_mobile || !p.config?.enabled || p.isViewportActive || p.includePointsArray || !p.workerRef.current)
      return
    if (p.effectiveYear < 1950 || p.effectiveYear > 2026)
      return
    let timer_id = setTimeout(() => {
      dispatch_timeline_window(1950, 2026, false)
    }, 180)
    return () => {
      clearTimeout(timer_id)
    }
  }, [dispatch_timeline_window, is_mobile, p.config?.enabled, p.effectiveYear, p.includePointsArray, p.isPlaying, p.isViewportActive, p.workerRef])

  let prebuilt_frame = (
    can_use_timeline &&
    prebuilt_style_key_ref.current === cur_style_view_key
  )
    ? prebuilt_frames_ref.current.get(p.effectiveYear)
    : undefined

  let aw = active_window_range_ref.current
  let is_timeline_active_for_year = Boolean(
    can_use_timeline &&
    (prebuilt_frame !== undefined || (aw !== null && p.effectiveYear >= aw.start && p.effectiveYear <= aw.end))
  )

  //Return statement
  return {
    clearPrebuilt,
    handleTimelineWorkerMessage,
    isTimelineActiveForYear: is_timeline_active_for_year,
    prebuiltFrame: prebuilt_frame,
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
    if (!p.workerRef.current || !p.enabled || !p.enableViewportStreaming || !p.hasResult || p.isPlaying)
      return
    let cur_key = `${p.dataset}:${p.dateKey}:${p.minPop}:${p.includeAliases ? 1 : 0}`
    if (p.prewarmedKeyRef.current === cur_key)
      return
    p.prewarmTimerRef.current = setTimeout(() => {
      p.prewarmTimerRef.current = null
      p.workerRef.current?.postMessage({
        dataset: p.dataset,
        day: p.day,
        includeAliases: p.includeAliases,
        minPop: p.minPop,
        month: p.month,
        type: 'PREWARM_YEAR',
        year: p.year,
      } as WorkerInMessage)
    }, 100)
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
