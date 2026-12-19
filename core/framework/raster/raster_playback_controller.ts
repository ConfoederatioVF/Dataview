import type { DataFormat, DecodedRaster } from '@/framework/geopng/types'
import { cullRasterCache, fetchRasterKeyframe } from './raster_fetch_utils'

export interface PlaybackCallbacks {
  cache: Map<string, DecodedRaster>
  getYrsPerSec: () => number
  onCommitFrame: (
    arg0_raster: DecodedRaster,
    arg1_year: number,
    arg2_cache_key: string,
    arg3_layer_id: string,
    arg4_sel_part: string,
    arg5_preserve_keys: string[]
  ) => void
  onResetMonotonic: () => void
}

export interface PlaybackTarget {
  cacheKey: string
  canBeUninhabited: boolean
  effectiveFormat: DataFormat
  effectiveSelectors: Record<string, string | string[]>
  hasSelectors: boolean
  layerId: string
  layerPixelOffset: number | { covariate?: string; x?: number; y?: number } | undefined
  layerThreshold: number | undefined
  performantMode: boolean
  poKey: string
  selPart: string
  targetIdx: number
  targetYear: number
  timelineYear: number
  years: number[]
}

export interface RasterPlaybackState {
  avg_frame_ms: number
  epoch: number
  is_active: boolean
  last_displayed_sel_part: string
  last_displayed_year: number | null
  last_layer_id: string | null
  last_timeline_year: number | null
  latest_target: PlaybackTarget | null
  live_controller: AbortController | null
  live_in_flight: boolean
  live_target_key: string
  live_target_sel_part: string
  live_target_year: number | null
  lookahead_controller: AbortController | null
  lookahead_in_flight: boolean
  lookahead_target_key: string
  lookahead_target_year: number | null
}

/**
 * Aborts the active live-head fetch and clears its single-flight tracking state.
 *
 * @param {RasterPlaybackState} arg0_state
 *
 * @returns {void}
 */
function abortLiveHead (arg0_state: RasterPlaybackState): void {
  //Convert from parameters
  let state = arg0_state

  //Function body
  if (state.live_controller) {
    try {
      state.live_controller.abort()
    } catch {}
    state.live_controller = null
  }
  state.live_in_flight = false
  state.live_target_key = ''
  state.live_target_sel_part = ''
  state.live_target_year = null
}


/**
 * Aborts the active low-priority lookahead fetch and clears its tracking state.
 *
 * @param {RasterPlaybackState} arg0_state
 *
 * @returns {void}
 */
function abortLookahead (arg0_state: RasterPlaybackState): void {
  //Convert from parameters
  let state = arg0_state

  //Function body
  if (state.lookahead_controller) {
    try {
      state.lookahead_controller.abort()
    } catch {}
    state.lookahead_controller = null
  }
  state.lookahead_in_flight = false
  state.lookahead_target_key = ''
  state.lookahead_target_year = null
}


/**
 * Builds the canonical full-resolution raster cache key for a target keyframe year.
 *
 * @param {PlaybackTarget} arg0_target
 * @param {number} arg1_year
 *
 * @returns {string}
 */
function buildCacheKeyForYear (arg0_target: PlaybackTarget, arg1_year: number): string {
  //Convert from parameters
  let target = arg0_target
  let year = arg1_year

  //Return statement
  return (target.hasSelectors && target.selPart.length > 0)
    ? `${target.layerId}:${target.selPart}:${year}:${target.effectiveFormat}:${target.poKey}`
    : `${target.layerId}:${year}:${target.effectiveFormat}:${target.poKey}`
}


/**
 * Builds the list of cache keys around the live playhead that must survive cache culling.
 *
 * @param {RasterPlaybackState} arg0_state
 * @param {string} arg1_primary_key
 *
 * @returns {string[]}
 */
function buildPreserveKeys (arg0_state: RasterPlaybackState, arg1_primary_key: string): string[] {
  //Convert from parameters
  let primary_key = arg1_primary_key
  let state = arg0_state

  //Declare local instance variables
  let keys: string[] = [primary_key]

  //Function body
  if (state.latest_target && state.latest_target.cacheKey !== primary_key)
    keys.push(state.latest_target.cacheKey)
  if (state.live_target_key && !keys.includes(state.live_target_key))
    keys.push(state.live_target_key)
  if (state.lookahead_target_key && !keys.includes(state.lookahead_target_key))
    keys.push(state.lookahead_target_key)

  //Return statement
  return keys
}


/**
 * Creates a fresh mutable playback controller state object for a `useRasterPipeline` instance.
 *
 * @returns {RasterPlaybackState}
 */
export function createRasterPlaybackState (): RasterPlaybackState {
  //Return statement
  return {
    avg_frame_ms: 120,
    epoch: 0,
    is_active: false,
    last_displayed_sel_part: '',
    last_displayed_year: null,
    last_layer_id: null,
    last_timeline_year: null,
    latest_target: null,
    live_controller: null,
    live_in_flight: false,
    live_target_key: '',
    live_target_sel_part: '',
    live_target_year: null,
    lookahead_controller: null,
    lookahead_in_flight: false,
    lookahead_target_key: '',
    lookahead_target_year: null,
  }
}


/**
 * Selects the best single uncached lookahead keyframe ahead of the current playhead.
 *
 * @param {PlaybackTarget} arg0_target
 * @param {RasterPlaybackState} arg1_state
 * @param {PlaybackCallbacks} arg2_callbacks
 *
 * @returns {{ cacheKey: string; year: number } | null}
 */
function pickLookaheadKeyframe (
  arg0_target: PlaybackTarget,
  arg1_state: RasterPlaybackState,
  arg2_callbacks: PlaybackCallbacks
): { cacheKey: string; year: number } | null {
  //Convert from parameters
  let callbacks = arg2_callbacks
  let state = arg1_state
  let target = arg0_target

  //Declare local instance variables
  let max_scan = Math.min(target.years.length - 1, target.targetIdx + 8)
  let yrs_per_sec = Math.max(0.5, callbacks.getYrsPerSec())

  //Guard clauses
  if (target.targetIdx < 0 || target.targetIdx >= target.years.length - 1)
    return null

  //Function body
  let lead_yrs = (state.avg_frame_ms/1000)*yrs_per_sec
  let desired_yr = target.timelineYear + lead_yrs
  let fallback: { cacheKey: string; year: number } | null = null

  for (let i = target.targetIdx + 1; i <= max_scan; i++) {
    let fy = target.years[i]
    let fk = buildCacheKeyForYear(target, fy)
    if (callbacks.cache.has(fk) || fk === state.live_target_key || fk === state.lookahead_target_key)
      continue
    if (!fallback)
      fallback = { cacheKey: fk, year: fy }
    if (fy >= desired_yr)
      return { cacheKey: fk, year: fy }
  }

  //Return statement
  return fallback
}


/**
 * Pumps the single-flight high-priority live-head stream. Inspired by Stadestér `handleLiveDirectSync`
 * and Atlas `pump_queue`: at most ONE live-head request is ever active, and upon completion it
 * immediately leapfrogs straight to the newest playhead target with zero stale backlog.
 *
 * @param {RasterPlaybackState} arg0_state
 * @param {PlaybackCallbacks} arg1_callbacks
 *
 * @returns {void}
 */
function pumpLiveHead (arg0_state: RasterPlaybackState, arg1_callbacks: PlaybackCallbacks): void {
  //Convert from parameters
  let callbacks = arg1_callbacks
  let state = arg0_state

  //Guard clauses
  if (!state.is_active || !state.latest_target || state.live_in_flight)
    return

  //Declare local instance variables
  let target = state.latest_target

  //Function body
  //Fast path: live head already arrived in cache (e.g. via lookahead or replay)
  let cached = callbacks.cache.get(target.cacheKey)
  if (cached) {
    let sel_changed = state.last_displayed_sel_part !== target.selPart
    let can_advance = sel_changed || state.last_displayed_year === null || target.targetYear > state.last_displayed_year
    if (can_advance) {
      state.last_displayed_year = target.targetYear
      state.last_displayed_sel_part = target.selPart
      callbacks.onCommitFrame(
        cached,
        target.targetYear,
        target.cacheKey,
        target.layerId,
        target.selPart,
        buildPreserveKeys(state, target.cacheKey)
      )
    }
    pumpLookahead(state, callbacks)
    return
  }

  //Cancel obsolete lookahead behind the live playhead (never cancel if lookahead is fetching this exact head key!)
  if (
    state.lookahead_in_flight &&
    state.lookahead_target_key !== target.cacheKey &&
    state.lookahead_target_year !== null &&
    state.lookahead_target_year < target.targetYear
  )
    abortLookahead(state)

  let adopted_lookahead = Boolean(state.lookahead_in_flight && state.lookahead_target_key === target.cacheKey)
  let controller = adopted_lookahead && state.lookahead_controller ? state.lookahead_controller : new AbortController()
  if (adopted_lookahead) {
    state.lookahead_controller = null
    state.lookahead_in_flight = false
    state.lookahead_target_key = ''
    state.lookahead_target_year = null
  }
  let my_epoch = state.epoch
  let start_ms = performance.now()
  let use_direct_gpu = !adopted_lookahead

  state.live_controller = controller
  state.live_in_flight = true
  state.live_target_key = target.cacheKey
  state.live_target_sel_part = target.selPart
  state.live_target_year = target.targetYear

  void fetchRasterKeyframe(
    target.layerId,
    target.targetYear,
    target.effectiveSelectors,
    target.effectiveFormat,
    callbacks.cache,
    target.hasSelectors,
    target.layerPixelOffset,
    target.performantMode,
    controller.signal,
    target.canBeUninhabited,
    target.layerThreshold,
    'full',
    use_direct_gpu,
    'high'
  )
    .then((arg0_fetched) => {
      if (state.live_controller === controller) {
        state.live_controller = null
        state.live_in_flight = false
        state.live_target_key = ''
        state.live_target_sel_part = ''
        state.live_target_year = null
      }

      if (!arg0_fetched || my_epoch !== state.epoch || !state.is_active)
        return

      let dt_ms = Math.min(2000, Math.max(8, performance.now() - start_ms))
      state.avg_frame_ms = state.avg_frame_ms*0.65 + dt_ms*0.35

      let cur = state.latest_target
      if (!cur || cur.layerId !== target.layerId)
        return

      let sel_matches = cur.selPart === target.selPart
      if (!sel_matches)
        return

      let disp_yr = state.last_displayed_year
      let sel_changed = state.last_displayed_sel_part !== target.selPart
      let allow_commit =
        sel_changed ||
        disp_yr === null ||
        target.targetYear >= disp_yr ||
        cur.targetYear < disp_yr

      if (allow_commit) {
        state.last_displayed_year = target.targetYear
        state.last_displayed_sel_part = target.selPart
        let preserve = buildPreserveKeys(state, target.cacheKey)
        cullRasterCache(callbacks.cache, target.performantMode, preserve, true)
        callbacks.onCommitFrame(
          arg0_fetched,
          target.targetYear,
          target.cacheKey,
          target.layerId,
          target.selPart,
          preserve
        )
      }
    })
    .catch(() => {
      if (state.live_controller === controller) {
        state.live_controller = null
        state.live_in_flight = false
        state.live_target_key = ''
        state.live_target_sel_part = ''
        state.live_target_year = null
      }
    })
    .finally(() => {
      if (my_epoch !== state.epoch || !state.is_active || !state.latest_target)
        return
      if (state.latest_target.cacheKey !== target.cacheKey && !callbacks.cache.has(state.latest_target.cacheKey))
        pumpLiveHead(state, callbacks)
      else
        pumpLookahead(state, callbacks)
    })
}


/**
 * Pumps at most ONE low-priority lookahead prefetch ahead of the playhead without starving
 * cold-disk live-head compiles.
 *
 * @param {RasterPlaybackState} arg0_state
 * @param {PlaybackCallbacks} arg1_callbacks
 *
 * @returns {void}
 */
function pumpLookahead (arg0_state: RasterPlaybackState, arg1_callbacks: PlaybackCallbacks): void {
  //Convert from parameters
  let callbacks = arg1_callbacks
  let state = arg0_state

  //Guard clauses
  if (!state.is_active || !state.latest_target || state.lookahead_in_flight)
    return

  let target = state.latest_target
  if (target.performantMode)
    return

  //Never compete with a slow cold-disk live-head compile (> 200 ms avg); dedicate 100% of disk/workers to LIVE_HEAD
  if (state.live_in_flight && state.avg_frame_ms > 200)
    return

  //Declare local instance variables
  let next_kf = pickLookaheadKeyframe(target, state, callbacks)

  if (!next_kf)
    return

  //Function body
  let controller = new AbortController()
  let my_epoch = state.epoch
  let pf_key = next_kf.cacheKey
  let pf_year = next_kf.year

  state.lookahead_controller = controller
  state.lookahead_in_flight = true
  state.lookahead_target_key = pf_key
  state.lookahead_target_year = pf_year

  void fetchRasterKeyframe(
    target.layerId,
    pf_year,
    target.effectiveSelectors,
    target.effectiveFormat,
    callbacks.cache,
    target.hasSelectors,
    target.layerPixelOffset,
    target.performantMode,
    controller.signal,
    target.canBeUninhabited,
    target.layerThreshold,
    'full',
    false,
    'low'
  )
    .then((arg0_fetched) => {
      if (state.lookahead_controller === controller) {
        state.lookahead_controller = null
        state.lookahead_in_flight = false
        state.lookahead_target_key = ''
        state.lookahead_target_year = null
      }

      if (!arg0_fetched || my_epoch !== state.epoch || !state.is_active)
        return

      let cur = state.latest_target
      if (!cur || cur.layerId !== target.layerId || cur.selPart !== target.selPart)
        return

      //If the playhead has already arrived at or passed this prefetched frame, present it immediately
      let disp_yr = state.last_displayed_year
      let sel_changed = state.last_displayed_sel_part !== target.selPart
      if (pf_year <= cur.targetYear && (sel_changed || disp_yr === null || pf_year > disp_yr)) {
        state.last_displayed_year = pf_year
        state.last_displayed_sel_part = target.selPart
        if (
          state.live_in_flight &&
          state.live_target_sel_part === target.selPart &&
          state.live_target_year !== null &&
          state.live_target_year < pf_year
        )
          abortLiveHead(state)
        let preserve = buildPreserveKeys(state, pf_key)
        cullRasterCache(callbacks.cache, target.performantMode, preserve, true)
        callbacks.onCommitFrame(
          arg0_fetched,
          pf_year,
          pf_key,
          target.layerId,
          target.selPart,
          preserve
        )
      }
    })
    .catch(() => {
      if (state.lookahead_controller === controller) {
        state.lookahead_controller = null
        state.lookahead_in_flight = false
        state.lookahead_target_key = ''
        state.lookahead_target_year = null
      }
    })
    .finally(() => {
      if (my_epoch !== state.epoch || !state.is_active || !state.latest_target)
        return
      if (!state.live_in_flight && !callbacks.cache.has(state.latest_target.cacheKey))
        pumpLiveHead(state, callbacks)
      else
        pumpLookahead(state, callbacks)
    })
}


/**
 * Stops active raster playback streaming, bumps the monotonic epoch, and aborts in-flight playback fetches.
 *
 * @param {RasterPlaybackState} arg0_state
 *
 * @returns {void}
 */
export function stopRasterPlayback (arg0_state: RasterPlaybackState): void {
  //Convert from parameters
  let state = arg0_state

  //Function body
  state.epoch++
  state.is_active = false
  state.last_displayed_sel_part = ''
  state.last_displayed_year = null
  state.last_layer_id = null
  state.last_timeline_year = null
  state.latest_target = null
  abortLiveHead(state)
  abortLookahead(state)
}


/**
 * Synchronises the playback controller with the latest timeline playhead tick in O(1) time.
 * Detects fresh playback starts, layer switches, selector changes, and rewinds/loop wraps,
 * ensuring the live head is always streamed first without stale queues.
 *
 * @param {RasterPlaybackState} arg0_state
 * @param {PlaybackTarget} arg1_target
 * @param {PlaybackCallbacks} arg2_callbacks
 *
 * @returns {void}
 */
export function syncRasterPlaybackTarget (
  arg0_state: RasterPlaybackState,
  arg1_target: PlaybackTarget,
  arg2_callbacks: PlaybackCallbacks
): void {
  //Convert from parameters
  let callbacks = arg2_callbacks
  let state = arg0_state
  let target = arg1_target

  //Declare local instance variables
  let is_fresh_start = !state.is_active
  let is_layer_change = state.last_layer_id !== null && state.last_layer_id !== target.layerId
  let is_rewind = state.last_timeline_year !== null && target.timelineYear < state.last_timeline_year - 0.05

  //Function body
  if (is_fresh_start || is_layer_change || is_rewind) {
    state.epoch++
    abortLiveHead(state)
    abortLookahead(state)
    state.last_displayed_sel_part = ''
    state.last_displayed_year = null
    if (is_fresh_start)
      state.avg_frame_ms = 120
    callbacks.onResetMonotonic()
  }

  state.is_active = true
  state.last_layer_id = target.layerId
  state.last_timeline_year = target.timelineYear
  state.latest_target = target

  //If an in-flight LIVE_HEAD fetch is now strictly behind what is already displayed on screen, abort and leapfrog
  if (
    state.live_in_flight &&
    state.live_target_sel_part === target.selPart &&
    state.live_target_year !== null &&
    state.last_displayed_year !== null &&
    state.live_target_year < state.last_displayed_year
  )
    abortLiveHead(state)

  //If lookahead is now strictly behind the playhead, cancel it immediately to free disk/workers
  if (
    state.lookahead_in_flight &&
    state.lookahead_target_key !== target.cacheKey &&
    state.lookahead_target_key !== state.live_target_key &&
    state.lookahead_target_year !== null &&
    state.lookahead_target_year < target.targetYear
  )
    abortLookahead(state)

  //Cache hit at the exact live playhead: render pass displays synchronously in < 0,05 ms; only warm lookahead
  if (callbacks.cache.has(target.cacheKey)) {
    state.last_displayed_year = target.targetYear
    state.last_displayed_sel_part = target.selPart
    pumpLookahead(state, callbacks)
    return
  }

  pumpLiveHead(state, callbacks)
  pumpLookahead(state, callbacks)
}
