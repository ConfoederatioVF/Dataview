import type { ProjectionType } from '@framework/geopng/types.ts'
import { UfDate } from '@framework/utils/uf_date.ts'

export interface BorderCommitCandidate {
  bbox?: [number, number, number, number]
  cache_key: string
  dataset: string
  has_gpu_pool: boolean
  timestamp: number
  valid_from_ts: number
  valid_until_ts: number
  year: number
  zoom_tag: string
}

export interface BorderTargetHead {
  bbox?: [number, number, number, number]
  bbox_key: string
  cache_key: string
  dataset: string
  day: number
  is_annual_playback: boolean
  is_playing: boolean
  minZoomAdm0?: number
  minZoomAdm1?: number
  minZoomAdm2?: number
  minZoomAdm3?: number
  month: number
  projection?: ProjectionType
  raw_target_ts: number
  stroke_color?: string
  target_ts: number
  viewport_bbox?: [number, number, number, number]
  year: number
  zoom?: number
  zoom_tag: string
}

export interface DisplayedBorderState {
  cache_key: string
  data: any
  dataset: string
  domain: [number, number] | null
  has_gpu_pool: boolean
  loaded_bbox?: [number, number, number, number]
  source: 'naissance' | null
  timestamp: number
  valid_from_ts: number
  valid_until_ts: number
  year: number
  zoom_tag: string
}

export interface BorderFrameCommitDecision {
  allow: boolean
  reason: string
}

/**
 * Builds a `BorderCommitCandidate` metadata snapshot from a border collection or binary slice.
 *
 * @param {any} arg0_coll
 * @param {string} arg1_dataset
 * @param {string} arg2_zoom_tag
 * @param {string} arg3_cache_key
 * @param {number} arg4_fallback_ts
 * @param {[number, number, number, number]} [arg5_bbox]
 *
 * @returns {BorderCommitCandidate}
 */
export function buildBorderCommitCandidate (
  arg0_coll: any,
  arg1_dataset: string,
  arg2_zoom_tag: string,
  arg3_cache_key: string,
  arg4_fallback_ts: number,
  arg5_bbox?: [number, number, number, number]
): BorderCommitCandidate {
  //Convert from parameters
  let bbox = arg5_bbox
  let cache_key = arg3_cache_key
  let coll = arg0_coll
  let dataset = arg1_dataset
  let fallback_ts = arg4_fallback_ts
  let zoom_tag = arg2_zoom_tag

  //Declare local instance variables
  let bin = coll?.binary
  let has_pool = Boolean(bin?.gpu_timeline_pool && bin.gpu_timeline_frame_idx !== undefined && bin.gpu_timeline_frame_idx >= 0)
  let ts = resolveBorderTimestamp(coll, fallback_ts)

  //Return statement
  return {
    bbox,
    cache_key,
    dataset,
    has_gpu_pool: has_pool,
    timestamp: ts,
    valid_from_ts: bin ? bin.valid_from_ts : ts,
    valid_until_ts: bin ? bin.valid_until_ts : (ts + 1),
    year: bin?.year ?? coll?.year ?? UfDate.convertTimestampToDate(ts).year,
    zoom_tag,
  }
}

/**
 * Builds a `DisplayedBorderState` watermark snapshot from a rendered border collection.
 *
 * @param {any} arg0_coll
 * @param {string} arg1_dataset
 * @param {string} arg2_zoom_tag
 * @param {string} arg3_cache_key
 * @param {number} arg4_fallback_ts
 * @param {[number, number] | null} arg5_domain
 * @param {'naissance' | null} arg6_source
 * @param {[number, number, number, number]} [arg7_bbox]
 *
 * @returns {DisplayedBorderState}
 */
export function buildDisplayedBorderState (
  arg0_coll: any,
  arg1_dataset: string,
  arg2_zoom_tag: string,
  arg3_cache_key: string,
  arg4_fallback_ts: number,
  arg5_domain: [number, number] | null,
  arg6_source: 'naissance' | null,
  arg7_bbox?: [number, number, number, number]
): DisplayedBorderState {
  //Convert from parameters
  let bbox = arg7_bbox
  let cache_key = arg3_cache_key
  let coll = arg0_coll
  let dataset = arg1_dataset
  let domain = arg5_domain
  let fallback_ts = arg4_fallback_ts
  let source = arg6_source
  let zoom_tag = arg2_zoom_tag

  //Declare local instance variables
  let bin = coll?.binary
  let has_pool = Boolean(bin?.gpu_timeline_pool && bin.gpu_timeline_frame_idx !== undefined && bin.gpu_timeline_frame_idx >= 0)
  let ts = resolveBorderTimestamp(coll, fallback_ts)

  //Return statement
  return {
    cache_key: cache_key || coll?.tag || '',
    data: coll,
    dataset,
    domain,
    has_gpu_pool: has_pool,
    loaded_bbox: bbox,
    source,
    timestamp: ts,
    valid_from_ts: bin ? bin.valid_from_ts : ts,
    valid_until_ts: bin ? bin.valid_until_ts : (ts + 1),
    year: bin?.year ?? coll?.year ?? UfDate.convertTimestampToDate(ts).year,
    zoom_tag,
  }
}

/**
 * Checks whether a loaded overscan bounding box fully contains the requested viewport bounding box.
 *
 * @param {[number, number, number, number] | undefined} arg0_loaded_bbox
 * @param {[number, number, number, number] | undefined} arg1_viewport_bbox
 *
 * @returns {boolean}
 */
export function isBorderBboxCovering (
  arg0_loaded_bbox: [number, number, number, number] | undefined,
  arg1_viewport_bbox: [number, number, number, number] | undefined
): boolean {
  //Convert from parameters
  let loaded_bbox = arg0_loaded_bbox
  let viewport_bbox = arg1_viewport_bbox

  //Guard clauses
  if (!loaded_bbox)
    return !viewport_bbox
  if (!viewport_bbox)
    return loaded_bbox[0] <= -179 && loaded_bbox[2] >= 179 && loaded_bbox[1] <= -89 && loaded_bbox[3] >= 89

  //Return statement
  return (
    viewport_bbox[0] >= loaded_bbox[0] &&
    viewport_bbox[1] >= loaded_bbox[1] &&
    viewport_bbox[2] <= loaded_bbox[2] &&
    viewport_bbox[3] <= loaded_bbox[3]
  )
}

/**
 * Resolves the exact Confoederatio minute timestamp of a border collection or binary slice,
 * falling back to parsing its `date` string or `year` when `timestamp` is absent.
 *
 * @param {any} arg0_coll_or_slice
 * @param {number} [arg1_fallback_ts=0]
 *
 * @returns {number}
 */
export function resolveBorderTimestamp (arg0_coll_or_slice: any, arg1_fallback_ts: number = 0): number {
  //Convert from parameters
  let fallback_ts = arg1_fallback_ts
  let item = arg0_coll_or_slice

  //Guard clauses
  if (!item)
    return fallback_ts

  //Function body
  if (typeof item.binary?.timestamp === 'number' && Number.isFinite(item.binary.timestamp))
    return item.binary.timestamp
  if (typeof item.timestamp === 'number' && Number.isFinite(item.timestamp))
    return item.timestamp
  if (item.binary && typeof item.binary.year === 'number') {
    return UfDate.getTimestamp({
      day: item.binary.day || 1,
      hour: 0,
      minute: 0,
      month: item.binary.month || 1,
      year: item.binary.year,
    })
  }
  if (typeof item.date === 'string' && item.date.trim().length > 0) {
    let parsed = UfDate.convertStringToDate(item.date)
    if (parsed)
      return UfDate.getTimestamp(parsed)
  }
  if (typeof item.year === 'number' && Number.isFinite(item.year))
    return UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year: item.year })

  //Return statement
  return fallback_ts
}

/**
 * Checks whether a candidate border slice temporally covers the requested target timestamp
 * (either by exact `cache_key` match or by `[valid_from_ts, valid_until_ts)` containment).
 *
 * @param {BorderCommitCandidate} arg0_candidate
 * @param {BorderTargetHead} arg1_head
 *
 * @returns {boolean}
 */
export function doesCandidateCoverHead (
  arg0_candidate: BorderCommitCandidate,
  arg1_head: BorderTargetHead
): boolean {
  //Convert from parameters
  let candidate = arg0_candidate
  let head = arg1_head

  //Return statement
  return Boolean(
    candidate.cache_key === head.cache_key ||
    (
      Number.isFinite(candidate.valid_from_ts) &&
      Number.isFinite(candidate.valid_until_ts) &&
      candidate.valid_until_ts > candidate.valid_from_ts &&
      head.target_ts >= candidate.valid_from_ts &&
      head.target_ts < candidate.valid_until_ts
    )
  )
}

/**
 * Determines whether an asynchronously resolved or cached border slice may be committed to render
 * without violating monotonic forward progression, head recency, or paused target accuracy.
 *
 * Enforces the strict invariant that anything prior to the most recent rendered or cached frame
 * to the playhead MUST NEVER render.
 *
 * @param {BorderCommitCandidate} arg0_candidate
 * @param {BorderTargetHead} arg1_head
 * @param {DisplayedBorderState | null} arg2_displayed
 * @param {number} [arg3_freshest_cached_ts=-Infinity]
 *
 * @returns {BorderFrameCommitDecision}
 */
export function evaluateBorderFrameCommit (
  arg0_candidate: BorderCommitCandidate,
  arg1_head: BorderTargetHead,
  arg2_displayed: DisplayedBorderState | null,
  arg3_freshest_cached_ts: number = -Infinity
): BorderFrameCommitDecision {
  //Convert from parameters
  let candidate = arg0_candidate
  let displayed = arg2_displayed
  let freshest_cached_ts = arg3_freshest_cached_ts
  let head = arg1_head

  //Guard clauses
  if (candidate.dataset !== head.dataset)
    return { allow: false, reason: 'dataset-mismatch' }
  if (candidate.zoom_tag !== head.zoom_tag)
    return { allow: false, reason: 'zoom-tag-mismatch' }
  if (
    candidate.cache_key !== head.cache_key &&
    candidate.bbox &&
    head.viewport_bbox &&
    !isBorderBboxCovering(candidate.bbox, head.viewport_bbox)
  ) {
    return { allow: false, reason: 'bbox-uncovered' }
  }

  //Declare local instance variables
  let covers_head = doesCandidateCoverHead(candidate, head)
  let disp_matches_context = Boolean(
    displayed &&
    displayed.dataset === head.dataset &&
    displayed.zoom_tag === head.zoom_tag &&
    (!head.viewport_bbox || !displayed.loaded_bbox || isBorderBboxCovering(displayed.loaded_bbox, head.viewport_bbox))
  )
  let effective_head_ceiling_ts = Math.max(head.target_ts, head.raw_target_ts)

  //Function body
  //1. Paused / static scrub mode: only render a slice that matches or covers the active head
  if (!head.is_playing) {
    if (!covers_head)
      return { allow: false, reason: 'paused-stale-target' }
    if (
      disp_matches_context &&
      displayed &&
      (
        displayed.cache_key === head.cache_key ||
        (
          Number.isFinite(displayed.valid_from_ts) &&
          Number.isFinite(displayed.valid_until_ts) &&
          displayed.valid_until_ts > displayed.valid_from_ts &&
          head.target_ts >= displayed.valid_from_ts &&
          head.target_ts < displayed.valid_until_ts
        )
      )
    ) {
      let is_gpu_upgrade = Boolean(candidate.has_gpu_pool && !displayed.has_gpu_pool && candidate.cache_key === head.cache_key)
      let is_exact_replace = Boolean(candidate.cache_key === head.cache_key && displayed.cache_key !== head.cache_key && candidate.timestamp > displayed.timestamp)
      if (!is_gpu_upgrade && !is_exact_replace)
        return { allow: false, reason: 'paused-already-covered' }
    }
    return { allow: true, reason: 'paused-head-match' }
  }

  //2. Active playback: never render a slice strictly ahead of the playhead unless it covers the head
  if (!covers_head && candidate.timestamp > head.target_ts)
    return { allow: false, reason: 'ahead-of-head' }

  //3. Monotonic forward floor against currently displayed frame (active whenever playhead has not looped/seeked backwards)
  let forward_floor_active = Boolean(
    disp_matches_context &&
    displayed &&
    displayed.timestamp <= effective_head_ceiling_ts
  )
  if (forward_floor_active && displayed) {
    if (candidate.timestamp < displayed.timestamp)
      return { allow: false, reason: 'behind-displayed-frame' }
    if (candidate.timestamp === displayed.timestamp) {
      let is_pool_upgrade = Boolean(head.is_annual_playback && candidate.has_gpu_pool && !displayed.has_gpu_pool)
      let disp_covers_head = Boolean(
        displayed.cache_key === head.cache_key ||
        (
          Number.isFinite(displayed.valid_from_ts) &&
          Number.isFinite(displayed.valid_until_ts) &&
          displayed.valid_until_ts > displayed.valid_from_ts &&
          head.target_ts >= displayed.valid_from_ts &&
          head.target_ts < displayed.valid_until_ts
        )
      )
      if (!is_pool_upgrade && (!covers_head || disp_covers_head))
        return { allow: false, reason: 'same-timestamp-no-upgrade' }
    }
  }

  //4. Head-recency gate: never render a frame if a strictly fresher valid frame is already available up to the head
  if (!covers_head && freshest_cached_ts > candidate.timestamp && freshest_cached_ts <= head.target_ts)
    return { allow: false, reason: 'superseded-by-fresher-cache' }

  //Return statement
  return { allow: true, reason: 'monotonic-advance' }
}

/**
 * Checks whether an in-flight single-slice fetch has become obsolete relative to the current playhead
 * and displayed frame, and should therefore be aborted immediately instead of wasting worker/network time.
 *
 * @param {BorderTargetHead | null} arg0_in_flight
 * @param {BorderTargetHead} arg1_head
 * @param {DisplayedBorderState | null} arg2_displayed
 * @param {number} [arg3_freshest_cached_ts=-Infinity]
 *
 * @returns {boolean}
 */
export function shouldAbortInFlightBorderFetch (
  arg0_in_flight: BorderTargetHead | null,
  arg1_head: BorderTargetHead,
  arg2_displayed: DisplayedBorderState | null,
  arg3_freshest_cached_ts: number = -Infinity
): boolean {
  //Convert from parameters
  let displayed = arg2_displayed
  let freshest_cached_ts = arg3_freshest_cached_ts
  let head = arg1_head
  let in_flight = arg0_in_flight

  //Guard clauses
  if (!in_flight)
    return false
  if (in_flight.cache_key === head.cache_key)
    return false

  //Function body
  if (!head.is_playing)
    return true
  if (in_flight.dataset !== head.dataset || in_flight.zoom_tag !== head.zoom_tag)
    return true
  if (in_flight.is_annual_playback !== head.is_annual_playback)
    return true
  if (in_flight.bbox && head.viewport_bbox && !isBorderBboxCovering(in_flight.bbox, head.viewport_bbox))
    return true
  //Abort immediately on backward loop wrap or backward scrub (in-flight request is ahead of current head)
  if (in_flight.target_ts > head.target_ts)
    return true
  //Abort immediately if a strictly fresher frame is ALREADY displayed or cached for the current context
  let disp_matches_context = Boolean(
    displayed &&
    displayed.dataset === head.dataset &&
    displayed.zoom_tag === head.zoom_tag &&
    (!head.viewport_bbox || !displayed.loaded_bbox || isBorderBboxCovering(displayed.loaded_bbox, head.viewport_bbox))
  )
  if (
    disp_matches_context &&
    displayed &&
    displayed.timestamp <= Math.max(head.target_ts, head.raw_target_ts) &&
    in_flight.target_ts <= displayed.timestamp
  ) {
    return true
  }
  if (freshest_cached_ts > in_flight.target_ts && freshest_cached_ts <= head.target_ts)
    return true

  //Return statement
  return false
}
