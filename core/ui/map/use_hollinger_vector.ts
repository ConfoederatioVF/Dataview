import { useEffect, useRef, useState } from 'react'
import type { ProjectionType } from '@framework/geopng/types.ts'
import { subscribeQueueAdmitted } from '@framework/queue/queue_client.ts'
import type { HollingerGpuRenderData } from './layers/HollingerLandSurfaceLayer.ts'

export interface UseHollingerVectorOptions {
  bbox?: [number, number, number, number]
  enabled: boolean
  isPlaying?: boolean
  projection: ProjectionType
  snapToKeyframes?: boolean
  timelineYear: number
  zoom?: number
}

export interface UseHollingerVectorResult {
  frameIndex: number
  isLoading: boolean
  meshData: HollingerGpuRenderData | null
  snapYear: number | null
}

interface CachedFrameEntry {
  bbox: [number, number, number, number] | null
  lod_idx: number
  mesh: HollingerGpuRenderData
  projection: ProjectionType
  snap_year: number
}

interface CachedTimelinePoolEntry {
  bbox: [number, number, number, number] | null
  end_year: number
  lod_idx: number
  mesh: HollingerGpuRenderData
  projection: ProjectionType
  start_year: number
}

let GLOBE_SUB_DEG = 7.5
let HOLLINGER_WORKER_TIMEOUT_MS = 45000
let LOD_TILE_DEGS: [number, number, number, number] = [15, 10, 10, 10]
let LOD_ZOOM_THRESHOLDS: [number, number, number] = [2.8, 4.7, 6.6]
let MAX_FRAME_CACHE = 40
let MAX_TIMELINE_POOL_CACHE = 6
let OVERSCAN_PAD_FACTOR = 0.25
let TIMELINE_WINDOW_FRAMES = 80

let frame_cache = new Map<string, CachedFrameEntry>()
let frame_in_flight = new Map<string, Promise<CachedFrameEntry | null>>()
let next_mesh_token = 1
let next_worker_req_id = 1
let pending_worker_reqs = new Map<number, { reject: (arg0_e: any) => void; resolve: (arg0_msg: any) => void; timeoutId: ReturnType<typeof setTimeout> }>()
let shared_worker: Worker | null = null
let timeline_pool_cache = new Map<string, CachedTimelinePoolEntry>()
let timeline_in_flight = new Map<string, Promise<CachedTimelinePoolEntry | null>>()


/**
 * Resets a crashed or stalled Hollinger vector Web Worker and rejects all in-flight promises
 * cleanly so callers never hang permanently and the next fetch spawns a healthy worker.
 *
 * @param {string} arg0_label
 * @param {any} arg1_err
 *
 * @returns {void}
 */
function resetHollingerWorker (arg0_label: string, arg1_err: any): void {
  //Convert from parameters
  let err = arg1_err
  let label = arg0_label

  //Function body
  console.warn(`[HollingerVector] Worker ${label}:`, err)
  let dead_worker = shared_worker
  shared_worker = null
  if (dead_worker) {
    try {
      dead_worker.terminate()
    } catch {}
  }
  let failure_err = new Error(`Hollinger worker ${label}`)
  for (let [req_id, entry] of Array.from(pending_worker_reqs.entries())) {
    clearTimeout(entry.timeoutId)
    pending_worker_reqs.delete(req_id)
    entry.reject(failure_err)
  }
}


/**
 * Lazily initialises the shared background Web Worker for Hollinger binary vector decoding.
 *
 * @returns {Worker}
 */
function getHollingerWorker (): Worker {
  //Function body
  if (!shared_worker) {
    shared_worker = new Worker(
      new URL('../../framework/hollinger/hollinger_vector.worker.ts', import.meta.url),
      { type: 'module' }
    )
    shared_worker.onmessage = (arg0_ev: MessageEvent<any>) => {
      let msg = arg0_ev.data
      if (!msg || typeof msg.request_id !== 'number')
        return
      let pending = pending_worker_reqs.get(msg.request_id)
      if (!pending)
        return
      clearTimeout(pending.timeoutId)
      pending_worker_reqs.delete(msg.request_id)
      if (msg.ok)
        pending.resolve(msg)
      else
        pending.reject(new Error(msg.error || 'Hollinger worker decode error'))
    }
    shared_worker.onerror = (arg0_err) => {
      resetHollingerWorker('error', arg0_err)
    }
    shared_worker.onmessageerror = (arg0_err) => {
      resetHollingerWorker('messageerror', arg0_err)
    }
  }

  //Return statement
  return shared_worker
}


/**
 * Resolves the target LOD index (`0..3`) for the active viewport zoom and playback state.
 *
 * @param {number} arg0_zoom
 * @param {boolean} arg1_is_playing
 *
 * @returns {number}
 */
function resolveTargetLod (arg0_zoom: number, arg1_is_playing: boolean): number {
  //Convert from parameters
  let is_playing = arg1_is_playing
  let z = Number.isFinite(arg0_zoom) ? arg0_zoom : 1.5

  //Function body
  //During continuous playback, cap at LOD1 (when zoomed in) or LOD0 (global) for locked 60 FPS
  if (is_playing) {
    if (z >= LOD_ZOOM_THRESHOLDS[1])
      return 1
    return 0
  }
  if (z >= LOD_ZOOM_THRESHOLDS[2])
    return 3
  if (z >= LOD_ZOOM_THRESHOLDS[1])
    return 2
  if (z >= LOD_ZOOM_THRESHOLDS[0])
    return 1

  //Return statement
  return 0
}


/**
 * Expands a geographic viewport bbox by `+25%` on each axis and snaps to the LOD's tile grid
 * so small pans hit existing cached GPU buffers without re-fetching.
 *
 * @param {[number, number, number, number] | undefined} arg0_bbox
 * @param {number} arg1_lod_idx
 *
 * @returns {[number, number, number, number] | null}
 */
function computeSnappedOverscanBBox (
  arg0_bbox: [number, number, number, number] | undefined,
  arg1_lod_idx: number
): [number, number, number, number] | null {
  //Convert from parameters
  let bbox = arg0_bbox
  let lod_idx = arg1_lod_idx

  //Guard clauses
  if (lod_idx === 0 || !bbox)
    return null

  //Declare local instance variables
  let east = bbox[2]
  let north = bbox[3]
  let south = bbox[1]
  let tile_deg = LOD_TILE_DEGS[lod_idx] || 10
  let west = bbox[0]

  //Function body
  let lat_span = Math.max(2, north - south)
  let lng_span = west <= east ? Math.max(2, east - west) : Math.max(2, (180 - west) + (east + 180))
  if (lng_span >= 220 || lat_span >= 120)
    return null

  let pad_x = Math.min(40, lng_span*OVERSCAN_PAD_FACTOR)
  let pad_y = Math.min(25, lat_span*OVERSCAN_PAD_FACTOR)

  let p_south = Math.max(-90, Math.floor((south - pad_y + 90)/tile_deg)*tile_deg - 90)
  let p_north = Math.min(90, Math.ceil((north + pad_y + 90)/tile_deg)*tile_deg - 90)

  if (west <= east && (west - pad_x) >= -180 && (east + pad_x) <= 180) {
    let p_west = Math.max(-180, Math.floor((west - pad_x + 180)/tile_deg)*tile_deg - 180)
    let p_east = Math.min(180, Math.ceil((east + pad_x + 180)/tile_deg)*tile_deg - 180)
    return [p_west, p_south, p_east, p_north]
  }

  //Antimeridian-crossing viewport: wrap west/east cleanly into [-180, 180]
  let wrap = (arg0_x: number) => ((((arg0_x + 180)%360) + 360)%360) - 180
  let p_west = Math.floor((wrap(west - pad_x) + 180)/tile_deg)*tile_deg - 180
  let p_east = Math.ceil((wrap(east + pad_x) + 180)/tile_deg)*tile_deg - 180
  if (p_east > 180)
    p_east = 180

  //Return statement
  return [p_west, p_south, p_east, p_north]
}


/**
 * Checks whether a loaded tile bbox completely covers the currently visible viewport bbox.
 *
 * @param {[number, number, number, number] | null} arg0_loaded
 * @param {[number, number, number, number] | undefined} arg1_viewport
 *
 * @returns {boolean}
 */
function doesBBoxCoverViewport (
  arg0_loaded: [number, number, number, number] | null,
  arg1_viewport: [number, number, number, number] | undefined
): boolean {
  //Convert from parameters
  let loaded = arg0_loaded
  let vp = arg1_viewport

  //Guard clauses
  if (!loaded)
    return true
  if (!vp)
    return false

  //Declare local instance variables
  let le = loaded[2]
  let ln = loaded[3]
  let ls = loaded[1]
  let lw = loaded[0]
  let ve = vp[2]
  let vn = vp[3]
  let vs = vp[1]
  let vw = vp[0]

  //Function body
  if (vs < ls - 0.05 || vn > ln + 0.05)
    return false
  if (lw <= le) {
    if (vw > ve)
      return false
    return vw >= lw - 0.05 && ve <= le + 0.05
  }
  //Loaded spans antimeridian `[lw..180] U [-180..le]`
  if (vw <= ve)
    return (vw >= lw - 0.05) || (ve <= le + 0.05)
  return vw >= lw - 0.05 && ve <= le + 0.05
}


/**
 * Finds the target keyframe index inside a sorted `Int32Array` of frame years using either
 * nearest-keyframe snapping (`'nearest'`) or floor-keyframe snapping (`'floor'`, largest `<= target`).
 *
 * @param {Int32Array} arg0_years
 * @param {number} arg1_target
 * @param {'nearest' | 'floor'} [arg2_snap_mode='nearest']
 *
 * @returns {number}
 */
function findPoolFrameIndex (
  arg0_years: Int32Array,
  arg1_target: number,
  arg2_snap_mode: 'nearest' | 'floor' = 'nearest'
): number {
  //Convert from parameters
  let snap_mode = arg2_snap_mode || 'nearest'
  let target = arg1_target
  let years = arg0_years

  //Guard clauses
  if (years.length <= 1)
    return 0
  if (target <= years[0])
    return 0
  let hi = years.length - 1
  if (target >= years[hi])
    return hi

  //Declare local instance variables
  let lo = 0

  //Function body
  for (; lo <= hi;) {
    let mid = (lo + hi) >>> 1
    let y = years[mid]
    if (y === target)
      return mid
    if (y < target)
      lo = mid + 1
    else
      hi = mid - 1
  }
  if (snap_mode === 'floor')
    return hi

  let d_lo = Math.abs(years[lo] - target)
  let d_hi = Math.abs(years[hi] - target)

  //Return statement
  return d_hi <= d_lo ? hi : lo
}


/**
 * Inserts a decoded single-frame mesh into the bounded LRU cache.
 *
 * @param {string} arg0_key
 * @param {CachedFrameEntry} arg1_entry
 *
 * @returns {void}
 */
function putFrameCache (arg0_key: string, arg1_entry: CachedFrameEntry): void {
  //Convert from parameters
  let entry = arg1_entry
  let key = arg0_key

  //Function body
  if (frame_cache.has(key))
    frame_cache.delete(key)
  for (; frame_cache.size >= MAX_FRAME_CACHE;) {
    let oldest = frame_cache.keys().next().value
    if (oldest !== undefined)
      frame_cache.delete(oldest)
    else
      break
  }
  frame_cache.set(key, entry)
}


/**
 * Inserts a decoded deduplicated timeline pool into the bounded LRU cache.
 *
 * @param {string} arg0_key
 * @param {CachedTimelinePoolEntry} arg1_entry
 *
 * @returns {void}
 */
function putTimelinePoolCache (arg0_key: string, arg1_entry: CachedTimelinePoolEntry): void {
  //Convert from parameters
  let entry = arg1_entry
  let key = arg0_key

  //Function body
  if (timeline_pool_cache.has(key))
    timeline_pool_cache.delete(key)
  for (; timeline_pool_cache.size >= MAX_TIMELINE_POOL_CACHE;) {
    let oldest = timeline_pool_cache.keys().next().value
    if (oldest !== undefined)
      timeline_pool_cache.delete(oldest)
    else
      break
  }
  timeline_pool_cache.set(key, entry)
}


/**
 * Searches cached timeline pools for one covering `(year, lod, projection, viewport_bbox, snap_mode)`.
 *
 * @param {number} arg0_year
 * @param {number} arg1_lod_idx
 * @param {ProjectionType} arg2_projection
 * @param {[number, number, number, number] | undefined} arg3_vp_bbox
 * @param {'nearest' | 'floor'} [arg4_snap_mode='nearest']
 *
 * @returns {{ entry: CachedTimelinePoolEntry; frame_idx: number } | null}
 */
function findCoveringTimelinePool (
  arg0_year: number,
  arg1_lod_idx: number,
  arg2_projection: ProjectionType,
  arg3_vp_bbox: [number, number, number, number] | undefined,
  arg4_snap_mode: 'nearest' | 'floor' = 'nearest'
): { entry: CachedTimelinePoolEntry; frame_idx: number } | null {
  //Convert from parameters
  let lod_idx = arg1_lod_idx
  let projection = arg2_projection
  let snap_mode = arg4_snap_mode || 'nearest'
  let vp_bbox = arg3_vp_bbox
  let year = arg0_year

  //Function body
  for (let entry of timeline_pool_cache.values()) {
    if (entry.projection !== projection || entry.lod_idx !== lod_idx)
      continue
    if (year < entry.start_year - 50 || year > entry.end_year + 50)
      continue
    if (year < entry.start_year && entry.start_year > -10000)
      continue
    if (year > entry.end_year && entry.end_year < 2026)
      continue
    if (!doesBBoxCoverViewport(entry.bbox, vp_bbox))
      continue
    let fy = entry.mesh.frame_years
    if (!fy || fy.length === 0)
      continue
    let fi = findPoolFrameIndex(fy, year, snap_mode)
    return { entry, frame_idx: fi }
  }

  //Return statement
  return null
}


/**
 * Searches cached single frames for one matching `(year, lod, projection)` and covering `vp_bbox`.
 *
 * @param {number} arg0_year
 * @param {number} arg1_lod_idx
 * @param {ProjectionType} arg2_projection
 * @param {[number, number, number, number] | undefined} arg3_vp_bbox
 *
 * @returns {CachedFrameEntry | null}
 */
function findCoveringFrameEntry (
  arg0_year: number,
  arg1_lod_idx: number,
  arg2_projection: ProjectionType,
  arg3_vp_bbox: [number, number, number, number] | undefined
): CachedFrameEntry | null {
  //Convert from parameters
  let lod_idx = arg1_lod_idx
  let projection = arg2_projection
  let vp_bbox = arg3_vp_bbox
  let year = arg0_year

  //Function body
  for (let entry of frame_cache.values()) {
    if (entry.projection !== projection || entry.lod_idx !== lod_idx)
      continue
    if (entry.snap_year !== year)
      continue
    if (doesBBoxCoverViewport(entry.bbox, vp_bbox))
      return entry
  }

  //Return statement
  return null
}


/**
 * Fetches and decodes a single-frame `DVHV1` binary mesh inside the background Web Worker.
 *
 * @param {number} arg0_year
 * @param {number} arg1_lod_idx
 * @param {ProjectionType} arg2_projection
 * @param {[number, number, number, number] | null} arg3_snapped_bbox
 *
 * @returns {Promise<CachedFrameEntry | null>}
 */
function fetchHollingerFrameInWorker (
  arg0_year: number,
  arg1_lod_idx: number,
  arg2_projection: ProjectionType,
  arg3_snapped_bbox: [number, number, number, number] | null,
  arg4_snap_mode: 'nearest' | 'floor' = 'nearest'
): Promise<CachedFrameEntry | null> {
  //Convert from parameters
  let lod_idx = arg1_lod_idx
  let projection = arg2_projection
  let snap_mode = arg4_snap_mode || 'nearest'
  let snapped_bbox = arg3_snapped_bbox
  let year = arg0_year

  //Declare local instance variables
  let bbox_str = snapped_bbox ? snapped_bbox.join(',') : 'world'
  let snap_tag = snap_mode === 'floor' ? ':fl' : ''
  let key = `f:${year}${snap_tag}:l${lod_idx}:${projection}:${bbox_str}`

  //Guard clauses
  let cached = frame_cache.get(key)
  if (cached)
    return Promise.resolve(cached)
  let existing = frame_in_flight.get(key)
  if (existing)
    return existing

  //Function body
  let snap_q = snap_mode === 'floor' ? '&snap=floor' : ''
  let url = `/api/hollinger/land_surface_vector.bin?year=${encodeURIComponent(String(year))}&lod=${lod_idx}${snap_q}${snapped_bbox ? `&bbox=${encodeURIComponent(bbox_str)}` : ''}`
  let worker = getHollingerWorker()
  let req_id = next_worker_req_id++

  let promise = new Promise<CachedFrameEntry | null>((arg0_resolve) => {
    let timeout_id = setTimeout(() => {
      let stale = pending_worker_reqs.get(req_id)
      if (!stale)
        return
      pending_worker_reqs.delete(req_id)
      stale.reject(new Error(`Hollinger frame request timed out after ${HOLLINGER_WORKER_TIMEOUT_MS} ms`))
    }, HOLLINGER_WORKER_TIMEOUT_MS)

    pending_worker_reqs.set(req_id, {
      reject: (arg0_err) => {
        console.warn('[HollingerVector] Binary frame decode failed:', arg0_err)
        arg0_resolve(null)
      },
      resolve: (arg0_msg) => {
        let token = next_mesh_token++
        let mesh: HollingerGpuRenderData = {
          fill_indices: arg0_msg.fill_indices,
          fill_phase_ids: arg0_msg.fill_phase_ids,
          fill_positions: arg0_msg.fill_positions,
          id_token: token,
          is_timeline_pool: false,
          lod_idx: arg0_msg.lod_idx,
          snap_year: arg0_msg.snap_year,
          stroke_indices: arg0_msg.stroke_indices,
          stroke_phase_ids: arg0_msg.stroke_phase_ids,
          stroke_positions: arg0_msg.stroke_positions,
        }
        let entry: CachedFrameEntry = {
          bbox: snapped_bbox,
          lod_idx: arg0_msg.lod_idx,
          mesh,
          projection,
          snap_year: arg0_msg.snap_year,
        }
        putFrameCache(key, entry)
        if (arg0_msg.snap_year !== year)
          putFrameCache(`f:${arg0_msg.snap_year}:l${arg0_msg.lod_idx}:${projection}:${bbox_str}`, entry)
        arg0_resolve(entry)
      },
      timeoutId: timeout_id,
    })
    try {
      worker.postMessage({
        globe_sub_deg: GLOBE_SUB_DEG,
        projection,
        request_id: req_id,
        type: 'fetch_frame',
        url,
      })
    } catch (arg0_post_err) {
      clearTimeout(timeout_id)
      pending_worker_reqs.delete(req_id)
      console.warn('[HollingerVector] Failed to dispatch frame request:', arg0_post_err)
      arg0_resolve(null)
    }
  }).finally(() => {
    frame_in_flight.delete(key)
  })

  frame_in_flight.set(key, promise)

  //Return statement
  return promise
}


/**
 * Fetches and decodes a deduplicated multi-frame `DVHT1` timeline pool inside the background Web Worker.
 *
 * @param {number} arg0_year
 * @param {number} arg1_lod_idx
 * @param {ProjectionType} arg2_projection
 * @param {[number, number, number, number] | null} arg3_snapped_bbox
 *
 * @returns {Promise<CachedTimelinePoolEntry | null>}
 */
function fetchHollingerTimelineInWorker (
  arg0_year: number,
  arg1_lod_idx: number,
  arg2_projection: ProjectionType,
  arg3_snapped_bbox: [number, number, number, number] | null,
  arg4_snap_mode: 'nearest' | 'floor' = 'nearest'
): Promise<CachedTimelinePoolEntry | null> {
  //Convert from parameters
  let lod_idx = arg1_lod_idx
  let projection = arg2_projection
  let snap_mode = arg4_snap_mode || 'nearest'
  let snapped_bbox = arg3_snapped_bbox
  let year = arg0_year

  //Declare local instance variables
  let bbox_str = snapped_bbox ? snapped_bbox.join(',') : 'world'
  //Coarse bucket key prevents redundant concurrent timeline fetches for adjacent years in the same window
  let bucket = year >= 1950
    ? Math.floor((year - 1950)/TIMELINE_WINDOW_FRAMES)
    : Math.floor(year/500)
  let inflight_key = `tl:${bucket}:l${lod_idx}:${projection}:${bbox_str}`

  //Guard clauses
  let existing = timeline_in_flight.get(inflight_key)
  if (existing)
    return existing

  //Function body
  let snap_q = snap_mode === 'floor' ? '&snap=floor' : ''
  let url = `/api/hollinger/land_surface_timeline.bin?year=${encodeURIComponent(String(year))}&lod=${lod_idx}&window=${TIMELINE_WINDOW_FRAMES}${snap_q}${snapped_bbox ? `&bbox=${encodeURIComponent(bbox_str)}` : ''}`
  let worker = getHollingerWorker()
  let req_id = next_worker_req_id++

  let promise = new Promise<CachedTimelinePoolEntry | null>((arg0_resolve) => {
    let timeout_id = setTimeout(() => {
      let stale = pending_worker_reqs.get(req_id)
      if (!stale)
        return
      pending_worker_reqs.delete(req_id)
      stale.reject(new Error(`Hollinger timeline request timed out after ${HOLLINGER_WORKER_TIMEOUT_MS} ms`))
    }, HOLLINGER_WORKER_TIMEOUT_MS)

    pending_worker_reqs.set(req_id, {
      reject: (arg0_err) => {
        console.warn('[HollingerVector] Timeline pool decode failed:', arg0_err)
        arg0_resolve(null)
      },
      resolve: (arg0_msg) => {
        let frame_years: Int32Array = arg0_msg.frame_years
        if (!frame_years || frame_years.length === 0) {
          arg0_resolve(null)
          return
        }
        let start_y = frame_years[0]
        let end_y = frame_years[frame_years.length - 1]
        let cache_key = `tl:${start_y}-${end_y}:l${arg0_msg.lod_idx}:${projection}:${bbox_str}`
        let existing_cached = timeline_pool_cache.get(cache_key)
        if (existing_cached) {
          arg0_resolve(existing_cached)
          return
        }

        let token = next_mesh_token++
        let mesh: HollingerGpuRenderData = {
          fill_indices: arg0_msg.fill_indices,
          fill_phase_ids: arg0_msg.fill_phase_ids,
          fill_positions: arg0_msg.fill_positions,
          frame_fill_counts: arg0_msg.frame_fill_counts,
          frame_fill_offsets: arg0_msg.frame_fill_offsets,
          frame_stroke_counts: arg0_msg.frame_stroke_counts,
          frame_stroke_offsets: arg0_msg.frame_stroke_offsets,
          frame_years,
          id_token: token,
          is_timeline_pool: true,
          lod_idx: arg0_msg.lod_idx,
          snap_year: start_y,
          stroke_indices: arg0_msg.stroke_indices,
          stroke_phase_ids: arg0_msg.stroke_phase_ids,
          stroke_positions: arg0_msg.stroke_positions,
        }
        let entry: CachedTimelinePoolEntry = {
          bbox: snapped_bbox,
          end_year: end_y,
          lod_idx: arg0_msg.lod_idx,
          mesh,
          projection,
          start_year: start_y,
        }
        putTimelinePoolCache(cache_key, entry)
        arg0_resolve(entry)
      },
      timeoutId: timeout_id,
    })
    try {
      worker.postMessage({
        globe_sub_deg: GLOBE_SUB_DEG,
        projection,
        request_id: req_id,
        type: 'fetch_timeline',
        url,
      })
    } catch (arg0_post_err) {
      clearTimeout(timeout_id)
      pending_worker_reqs.delete(req_id)
      console.warn('[HollingerVector] Failed to dispatch timeline request:', arg0_post_err)
      arg0_resolve(null)
    }
  }).finally(() => {
    timeline_in_flight.delete(inflight_key)
  })

  timeline_in_flight.set(inflight_key, promise)

  //Return statement
  return promise
}


/**
 * Streams zoom-adaptive, spatially viewport-culled `DVHV1` binary meshes and zero-upload `DVHT1`
 * GPU timeline pools for Hollinger Land Surface vector rendering.
 *
 * @param {UseHollingerVectorOptions} arg0_options
 *
 * @returns {UseHollingerVectorResult}
 */
export function useHollingerVector (arg0_options: UseHollingerVectorOptions): UseHollingerVectorResult {
  //Convert from parameters
  let options = arg0_options
  let enabled = options.enabled
  let is_playing = Boolean(options.isPlaying)
  let projection = options.projection
  let raw_year = Number.isFinite(options.timelineYear) ? options.timelineYear : 1950
  let snap_to_keyframes = Boolean(options.snapToKeyframes)
  let snap_mode: 'nearest' | 'floor' = (is_playing && !snap_to_keyframes) ? 'floor' : 'nearest'
  let request_year = snap_mode === 'floor' ? Math.floor(raw_year) : Math.round(raw_year)
  let vp_bbox = options.bbox
  let zoom = options.zoom ?? 1.5

  //Declare local instance variables
  let [is_loading, set_is_loading] = useState<boolean>(false)
  let last_render_ref = useRef<{
    bbox: [number, number, number, number] | null
    frame_idx: number
    lod_idx: number
    mesh: HollingerGpuRenderData
    projection: ProjectionType
    snap_year: number
  } | null>(null)
  let [, set_revision] = useState<number>(0)
  let retry_count_ref = useRef<{ count: number; key: string }>({ count: 0, key: '' })
  let [retry_tick, set_retry_tick] = useState<number>(0)
  let retry_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let target_lod = resolveTargetLod(zoom, is_playing)
  let snapped_bbox = computeSnappedOverscanBBox(vp_bbox, target_lod)
  let bbox_sig = snapped_bbox ? snapped_bbox.join(',') : 'world'
  let snap_tag = snap_mode === 'floor' ? ':fl' : ''

  useEffect(() => {
    if (!enabled || typeof window === 'undefined')
      return
    let trigger_recovery = () => {
      retry_count_ref.current = { count: 0, key: '' }
      if (retry_timer_ref.current !== null) {
        clearTimeout(retry_timer_ref.current)
        retry_timer_ref.current = null
      }
      set_retry_tick((arg0_v) => arg0_v + 1)
    }
    let unsub_queue = subscribeQueueAdmitted(trigger_recovery)
    window.addEventListener('online', trigger_recovery)
    return () => {
      unsub_queue()
      window.removeEventListener('online', trigger_recovery)
      if (retry_timer_ref.current !== null) {
        clearTimeout(retry_timer_ref.current)
        retry_timer_ref.current = null
      }
    }
  }, [enabled])

  //Synchronous cache lookup so timeline playback and pans switch frames with 0 React effect latency
  let sync_frame_idx = 0
  let sync_mesh: HollingerGpuRenderData | null = null
  let sync_snap_year: number | null = null
  let sync_exact_hit = false

  if (enabled) {
    //1. Prefer resident GPU timeline pool when playing or when pool already covers (year, lod, bbox)
    let pool_hit = findCoveringTimelinePool(raw_year, target_lod, projection, vp_bbox, snap_mode)
    if (pool_hit) {
      sync_mesh = pool_hit.entry.mesh
      sync_frame_idx = pool_hit.frame_idx
      sync_snap_year = pool_hit.entry.mesh.frame_years![pool_hit.frame_idx]
      sync_exact_hit = true
    } else {
      //2. Check exact single-frame binary cache (both direct requested-year key and snapped key)
      let direct_hit = frame_cache.get(`f:${request_year}${snap_tag}:l${target_lod}:${projection}:${bbox_sig}`)
      let frame_hit = direct_hit || findCoveringFrameEntry(request_year, target_lod, projection, vp_bbox)
      if (frame_hit) {
        sync_mesh = frame_hit.mesh
        sync_frame_idx = 0
        sync_snap_year = frame_hit.snap_year
        sync_exact_hit = true
      } else if (
        last_render_ref.current &&
        last_render_ref.current.projection === projection &&
        last_render_ref.current.lod_idx === target_lod &&
        last_render_ref.current.snap_year === request_year &&
        doesBBoxCoverViewport(last_render_ref.current.bbox, vp_bbox)
      ) {
        sync_mesh = last_render_ref.current.mesh
        sync_frame_idx = last_render_ref.current.frame_idx
        sync_snap_year = last_render_ref.current.snap_year
        sync_exact_hit = true
      }
    }

    if (sync_mesh && sync_snap_year !== null) {
      last_render_ref.current = {
        bbox: pool_hit ? pool_hit.entry.bbox : snapped_bbox,
        frame_idx: sync_frame_idx,
        lod_idx: sync_mesh.lod_idx,
        mesh: sync_mesh,
        projection,
        snap_year: sync_snap_year,
      }
    }
  }

  //Function body
  useEffect(() => {
    if (!enabled)
      return

    let active = true
    let target_key = `${is_playing ? 'tl' : 'f'}:${request_year}:${target_lod}:${projection}:${bbox_sig}`

    let schedule_retry = () => {
      if (!active)
        return
      if (retry_timer_ref.current !== null)
        clearTimeout(retry_timer_ref.current)
      if (retry_count_ref.current.key !== target_key)
        retry_count_ref.current = { count: 0, key: target_key }
      if (retry_count_ref.current.count >= 3)
        return
      let delays_ms = [1000, 2500, 5000]
      let attempt_idx = retry_count_ref.current.count++
      retry_timer_ref.current = setTimeout(() => {
        retry_timer_ref.current = null
        set_retry_tick((arg0_v) => arg0_v + 1)
      }, delays_ms[Math.min(attempt_idx, delays_ms.length - 1)])
    }

    if (is_playing) {
      let pool_hit = findCoveringTimelinePool(raw_year, target_lod, projection, vp_bbox, snap_mode)
      if (pool_hit) {
        set_is_loading(false)
        //Proactively prefetch the NEXT multi-frame timeline window before reaching the end of the current pool
        let fy = pool_hit.entry.mesh.frame_years!
        if (pool_hit.frame_idx >= fy.length - 8 && pool_hit.entry.end_year < 2026) {
          let next_anchor = Math.min(2026, pool_hit.entry.end_year + 1)
          if (!findCoveringTimelinePool(next_anchor, target_lod, projection, vp_bbox, snap_mode))
            void fetchHollingerTimelineInWorker(next_anchor, target_lod, projection, snapped_bbox, snap_mode)
        }
        return () => {
          active = false
        }
      }

      //Fetch deduplicated multi-frame timeline pool for zero-upload playback
      set_is_loading(!last_render_ref.current)
      void fetchHollingerTimelineInWorker(request_year, target_lod, projection, snapped_bbox, snap_mode).then((arg0_pool) => {
        if (!active)
          return
        if (arg0_pool && arg0_pool.mesh.frame_years) {
          retry_count_ref.current = { count: 0, key: '' }
          let fi = findPoolFrameIndex(arg0_pool.mesh.frame_years, raw_year, snap_mode)
          last_render_ref.current = {
            bbox: arg0_pool.bbox,
            frame_idx: fi,
            lod_idx: arg0_pool.lod_idx,
            mesh: arg0_pool.mesh,
            projection,
            snap_year: arg0_pool.mesh.frame_years[fi],
          }
          set_revision((arg0_r) => arg0_r + 1)
        } else {
          schedule_retry()
        }
        set_is_loading(false)
      })

      return () => {
        active = false
      }
    }

    //Paused / scrubbing / panning / zooming: check if current loaded mesh already satisfies (year, lod, bbox)
    if (sync_exact_hit) {
      set_is_loading(false)
      return () => {
        active = false
      }
    }

    set_is_loading(!last_render_ref.current || last_render_ref.current.projection !== projection)
    void fetchHollingerFrameInWorker(request_year, target_lod, projection, snapped_bbox, snap_mode).then((arg0_entry) => {
      if (!active)
        return
      if (arg0_entry) {
        retry_count_ref.current = { count: 0, key: '' }
        last_render_ref.current = {
          bbox: arg0_entry.bbox,
          frame_idx: 0,
          lod_idx: arg0_entry.lod_idx,
          mesh: arg0_entry.mesh,
          projection,
          snap_year: arg0_entry.snap_year,
        }
        set_revision((arg0_r) => arg0_r + 1)
      } else {
        schedule_retry()
      }
      set_is_loading(false)
    })

    return () => {
      active = false
    }
  }, [bbox_sig, enabled, is_playing, projection, raw_year, request_year, retry_tick, snap_mode, sync_exact_hit, target_lod])

  //Keep previous same-projection mesh mounted while higher-LOD tiles stream in (zero blank flash)
  let fallback = (last_render_ref.current && last_render_ref.current.projection === projection)
    ? last_render_ref.current
    : null
  let final_mesh = enabled ? (sync_mesh ?? fallback?.mesh ?? null) : null
  let final_frame_idx = enabled ? (sync_mesh ? sync_frame_idx : (fallback?.frame_idx ?? 0)) : 0
  let final_snap_year = enabled ? (sync_snap_year ?? fallback?.snap_year ?? null) : null

  //Return statement
  return {
    frameIndex: final_frame_idx,
    isLoading: enabled && !final_mesh && is_loading,
    meshData: final_mesh,
    snapYear: final_snap_year,
  }
}
