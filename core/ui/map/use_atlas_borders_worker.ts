import type { DvsbTierSlice, SubadminBinarySlice } from '../../framework/atlas/dvsb_format.ts'
import {
  rehydrateDvtlFrameSlice,
  type DvtlGpuTimelinePool,
  type DvtlSerializedFrame,
} from '../../framework/atlas/dvsb_timeline_format.ts'
import { notifyBordersUpdate } from '../../framework/config/config_hot_reload.ts'
import type { ProjectionType } from '../../framework/geopng/types.ts'
import { UfDate } from '../../framework/utils/uf_date.ts'

export interface WorkerBordersFetchOptions {
  deduplicateStrokes?: boolean
  projection: ProjectionType
  signal?: AbortSignal
  skipSpatialIndex?: boolean
  strokeColorRgba?: [number, number, number, number]
  url: string
}

export interface WorkerTimelineFetchOptions {
  maxPoolVerts?: number
  onBatch: (arg0_slices: SubadminBinarySlice[]) => void
  priorityYear?: number
  projection: ProjectionType
  signal?: AbortSignal
  strokeColorRgba?: [number, number, number, number]
  url: string
}

export type WorkerBordersFetchResult =
  | { binary: SubadminBinarySlice; cache_status?: string; is_json: false; manifest_sig?: string }
  | { cache_status?: string; is_json: true; json_payload: any; manifest_sig?: string }

interface PendingTimelineEntry {
  gpu_timeline_pool: DvtlGpuTimelinePool | null
  onBatch: (arg0_slices: SubadminBinarySlice[]) => void
  reject: (arg0_e: any) => void
  resolve: (arg0_count: number) => void
  shared_meta: { json_bytes: Uint8Array; json_offsets: Uint32Array; parsed_cache: Array<any> } | null
  total_frames: number
}

let next_req_id = 1
let poll_timer_id: ReturnType<typeof setTimeout> | null = null
let pending_requests = new Map<number, { reject: (arg0_e: any) => void; resolve: (arg0_r: WorkerBordersFetchResult) => void }>()
let pending_timeline_requests = new Map<number, PendingTimelineEntry>()
let shared_worker: Worker | null = null

/**
 * Polls `/api/atlas/subadmin/status` when the server is compiling or revalidating stale subadmin archives,
 * triggering `notifyBordersUpdate()` as soon as updated DVSB v3 caches are ready.
 *
 * @param {string} arg0_seen_manifest_sig
 *
 * @returns {void}
 */
export function scheduleSubadminRefreshPoll (arg0_seen_manifest_sig: string): void {
  //Convert from parameters
  let seen_manifest_sig = arg0_seen_manifest_sig

  //Guard clauses
  if (typeof window === 'undefined' || typeof fetch === 'undefined' || poll_timer_id !== null)
    return

  //Declare local instance variables
  let idle_poll_count = 0
  let last_missing_count: number | null = null

  //Function body
  let runPoll = () => {
    poll_timer_id = null
    fetch('/api/atlas/subadmin/status', { cache: 'no-store' })
      .then((arg0_res) => (arg0_res.ok ? arg0_res.json() : null))
      .then((arg0_status: any) => {
        if (!arg0_status) {
          idle_poll_count++
          if (idle_poll_count < 200)
            poll_timer_id = setTimeout(runPoll, 3000)
          return
        }
        let missing_cnt = Array.isArray(arg0_status.missing_levels) ? arg0_status.missing_levels.length : 0
        let sig_changed = Boolean(arg0_status.manifest_sig && arg0_status.manifest_sig !== 'missing' && arg0_status.manifest_sig !== seen_manifest_sig)
        if (!arg0_status.compiling && (arg0_status.is_fresh || sig_changed)) {
          notifyBordersUpdate({
            manifest_sig: arg0_status.manifest_sig,
            reason: 'subadmin-auto-refresh',
          })
          return
        }
        if (last_missing_count !== null && missing_cnt < last_missing_count) {
          //Progressive refresh as individual levels (e.g. adm1 -> adm2 -> adm3) finish compiling
          notifyBordersUpdate({
            manifest_sig: arg0_status.manifest_sig,
            reason: 'subadmin-level-ready',
          })
        }
        last_missing_count = missing_cnt
        if (arg0_status.compiling) {
          idle_poll_count = 0
          poll_timer_id = setTimeout(runPoll, 3000)
          return
        }
        idle_poll_count++
        if (idle_poll_count < 200)
          poll_timer_id = setTimeout(runPoll, 3000)
      })
      .catch(() => {
        idle_poll_count++
        if (idle_poll_count < 200)
          poll_timer_id = setTimeout(runPoll, 3000)
      })
  }

  poll_timer_id = setTimeout(runPoll, 3000)
}

/**
 * Rehydrates a `SubadminBinarySlice` in `< 0,05 ms` on the main thread from zero-copy worker transferables.
 */
function rehydrateSliceFromWorkerMessage (arg0_msg: any): SubadminBinarySlice {
  let ab: ArrayBuffer = arg0_msg.wire_ab
  let wo = arg0_msg.wire_offsets
  let poly_ring_starts = new Uint32Array(ab, wo.poly_ring_off, arg0_msg.poly_count + 1)
  let ring_vert_starts = new Uint32Array(ab, wo.ring_vert_off, arg0_msg.ring_count + 1)
  let feature_poly_starts = new Uint32Array(ab, wo.feat_poly_off, arg0_msg.feature_count + 1)
  let bboxes = new Float32Array(ab, wo.bbox_off, arg0_msg.feature_count * 4)
  let feature_adm_levels = new Uint8Array(ab, wo.adm_off, wo.adm_len)
  let state_ids = new Int32Array(ab, wo.state_off, arg0_msg.feature_count)
  let start_years = new Int16Array(ab, wo.start_y_off, arg0_msg.feature_count)
  let end_years = new Int16Array(ab, wo.end_y_off, arg0_msg.feature_count)
  let feature_fill_rgba = new Uint32Array(ab, wo.rgba_off, arg0_msg.feature_count)
  let str_offsets = new Uint32Array(ab, wo.str_offs_off, arg0_msg.feature_count * 4 + 1)
  let str_bytes = new Uint8Array(ab, wo.str_bytes_off, wo.str_bytes_len)

  let fill_poly_vert_starts = (wo.tri_index_cnt > 0 && wo.fill_poly_cnt > 0)
    ? new Uint32Array(ab, wo.fill_poly_vert_starts_off, wo.fill_poly_cnt + 1)
    : undefined
  let fill_poly_to_feature = (wo.tri_index_cnt > 0 && wo.fill_poly_cnt > 0)
    ? new Uint32Array(ab, wo.fill_poly_to_feature_off, wo.fill_poly_cnt)
    : undefined
  let tri_indices = wo.tri_index_cnt > 0
    ? new Uint32Array(ab, wo.tri_indices_off, wo.tri_index_cnt)
    : undefined

  let positions: Float32Array = arg0_msg.positions
  let ring_to_feature: Uint32Array = arg0_msg.ring_to_feature
  let ee_tier_positions: Array<Float32Array | null> = [null, null, null, null]
  let ee_stroke_positions: Array<Float32Array | null> = [null, null, null, null]

  let tiers = arg0_msg.tier_payloads.map((arg0_tp: any, arg1_t: number): DvsbTierSlice => {
    ee_tier_positions[arg1_t] = arg0_tp.equal_earth_positions || null
    ee_stroke_positions[arg1_t] = arg0_tp.equal_earth_stroke_positions || null
    return {
      adm_level: arg0_tp.adm_level,
      feat_count: arg0_tp.feat_count,
      feat_start: arg0_tp.feat_start,
      ...(arg1_t === 0 && tri_indices ? {
        fill_poly_count: arg0_tp.fill_poly_count,
        fill_poly_to_feature,
        fill_poly_vert_starts,
        fill_positions: arg0_tp.fill_positions || undefined,
        fill_rgba_u8: arg0_tp.fill_rgba_u8 || undefined,
        tri_indices,
      } : {}),
      path_start_indices: arg0_tp.path_start_indices,
      poly_count: arg0_tp.poly_count,
      poly_start: arg0_tp.poly_start,
      positions: positions.subarray(arg0_tp.vert_start * 2, (arg0_tp.vert_start + arg0_tp.vert_count) * 2),
      ring_count: arg0_tp.ring_count,
      ring_start: arg0_tp.ring_start,
      ring_to_feature: ring_to_feature.subarray(arg0_tp.ring_start, arg0_tp.ring_start + arg0_tp.ring_count),
      stroke_positions: arg0_tp.stroke_positions || undefined,
      stroke_ring_count: arg0_tp.stroke_ring_count || 0,
      stroke_start_indices: arg0_tp.stroke_start_indices || undefined,
      vert_count: arg0_tp.vert_count,
      vert_start: arg0_tp.vert_start,
    }
  }) as [DvsbTierSlice, DvsbTierSlice, DvsbTierSlice, DvsbTierSlice]

  return {
    adm0_meta: arg0_msg.adm0_meta || [],
    bboxes,
    byte_length: arg0_msg.byte_length,
    day: arg0_msg.day,
    domain: arg0_msg.domain,
    end_years,
    equal_earth_fill_positions: arg0_msg.equal_earth_fill_positions || null,
    equal_earth_positions: null,
    equal_earth_stroke_positions: ee_stroke_positions,
    equal_earth_tier_positions: ee_tier_positions,
    feature_adm_levels,
    feature_count: arg0_msg.feature_count,
    feature_fill_rgba,
    feature_poly_starts,
    id_to_index_map: null,
    materialized_cache: new Map(),
    month: arg0_msg.month,
    poly_count: arg0_msg.poly_count,
    poly_ring_starts,
    poly_to_feature: arg0_msg.poly_to_feature,
    positions,
    ring_count: arg0_msg.ring_count,
    ring_to_feature,
    ring_vert_starts,
    spatial_index: arg0_msg.spatial_index || null,
    stadester_compact_features: arg0_msg.stadester_compact_features || null,
    start_years,
    state_ids,
    str_bytes,
    str_offsets,
    string_cache: new Array(arg0_msg.feature_count * 4),
    tiers,
    timestamp: arg0_msg.timestamp,
    valid_from_ts: arg0_msg.valid_from_ts,
    valid_until_ts: arg0_msg.valid_until_ts,
    vertex_count: arg0_msg.vertex_count,
    year: arg0_msg.year,
  }
}

/**
 * Terminates the active borders worker cleanly and rejects all pending requests.
 *
 * @param {unknown} arg0_reason
 */
function resetBordersWorker (arg0_reason: unknown): void {
  //Convert from parameters
  let reason = arg0_reason

  //Function body
  if (shared_worker) {
    try {
      shared_worker.terminate()
    } catch {}
    shared_worker = null
  }
  if (pending_requests.size > 0) {
    let entries = Array.from(pending_requests.values())
    pending_requests.clear()
    for (let i = 0; i < entries.length; i++)
      entries[i].reject(reason instanceof Error ? reason : new Error(String(reason)))
  }
  if (pending_timeline_requests.size > 0) {
    let tl_entries = Array.from(pending_timeline_requests.values())
    pending_timeline_requests.clear()
    for (let i = 0; i < tl_entries.length; i++)
      tl_entries[i].reject(reason instanceof Error ? reason : new Error(String(reason)))
  }
}

/**
 * Ensures singleton module Web Worker for offloading DVSB fetch, delta decode, stroke deduplication, and Equal Earth projection.
 */
function ensureBordersWorker (): Worker | null {
  if (typeof Worker === 'undefined')
    return null
  if (shared_worker)
    return shared_worker

  let worker: Worker
  try {
    worker = new Worker(new URL('../../framework/atlas/atlas_borders.worker.ts', import.meta.url), {
      type: 'module',
    })
  } catch (arg0_err) {
    console.warn('[AtlasBordersWorker] Worker initialisation failed, falling back to main thread:', arg0_err)
    return null
  }

  worker.onmessage = (arg0_e: MessageEvent<any>) => {
    let msg = arg0_e.data
    if (!msg || msg.request_id === undefined)
      return

    if (msg.type === 'timeline_meta' || msg.type === 'timeline_batch' || msg.type === 'timeline_error') {
      let tl_entry = pending_timeline_requests.get(msg.request_id)
      if (!tl_entry)
        return
      if (msg.type === 'timeline_error' || !msg.ok) {
        pending_timeline_requests.delete(msg.request_id)
        if (msg.aborted)
          tl_entry.reject(new DOMException('Aborted', 'AbortError'))
        else
          tl_entry.reject(new Error(msg.error || 'Borders timeline worker error'))
        return
      }
      if (msg.type === 'timeline_meta') {
        tl_entry.gpu_timeline_pool = msg.gpu_timeline_pool || null
        tl_entry.shared_meta = (msg.meta_adm0_json_bytes && msg.meta_adm0_json_offsets)
          ? { json_bytes: msg.meta_adm0_json_bytes, json_offsets: msg.meta_adm0_json_offsets, parsed_cache: [] }
          : null
        return
      }
      let raw_frames: DvtlSerializedFrame[] = Array.isArray(msg.frames) ? msg.frames : []
      let slices: SubadminBinarySlice[] = new Array(raw_frames.length)
      for (let i = 0; i < raw_frames.length; i++) {
        let rf = raw_frames[i]
        let date_str = UfDate.formatDate({ day: rf.day, month: rf.month, year: rf.year })
        slices[i] = rehydrateDvtlFrameSlice(rf, tl_entry.shared_meta, date_str, tl_entry.gpu_timeline_pool)
      }
      tl_entry.total_frames += slices.length
      if (slices.length > 0)
        tl_entry.onBatch(slices)
      if (msg.is_final) {
        pending_timeline_requests.delete(msg.request_id)
        tl_entry.resolve(tl_entry.total_frames)
      }
      return
    }

    let entry = pending_requests.get(msg.request_id)
    if (!entry)
      return
    pending_requests.delete(msg.request_id)

    if (!msg.ok) {
      if (msg.aborted)
        entry.reject(new DOMException('Aborted', 'AbortError'))
      else
        entry.reject(new Error(msg.error || 'Borders worker error'))
      return
    }
    if (msg.is_json) {
      entry.resolve({
        cache_status: msg.cache_status || 'fresh',
        is_json: true,
        json_payload: msg.json_payload,
        manifest_sig: msg.manifest_sig || '',
      })
      return
    }
    entry.resolve({
      binary: rehydrateSliceFromWorkerMessage(msg),
      cache_status: msg.cache_status || 'fresh',
      is_json: false,
      manifest_sig: msg.manifest_sig || '',
    })
  }
  worker.onerror = (arg0_err) => {
    resetBordersWorker(arg0_err instanceof Error ? arg0_err : new Error('Borders worker error'))
  }
  worker.onmessageerror = () => {
    resetBordersWorker(new Error('Borders worker message deserialisation error'))
  }
  shared_worker = worker
  return worker
}

/**
 * Fetches and decodes a DVSB binary border packet off-thread via Web Worker (zero main-thread decode/projection jank),
 * returning null if Web Workers are unavailable so callers can cleanly fall back to main-thread fetch.
 *
 * @param {WorkerBordersFetchOptions} arg0_opts
 *
 * @returns {Promise<WorkerBordersFetchResult | null>}
 */
export function fetchAndDecodeBordersInWorker (
  arg0_opts: WorkerBordersFetchOptions
): Promise<WorkerBordersFetchResult | null> {
  if (arg0_opts.signal?.aborted)
    return Promise.reject(new DOMException('Aborted', 'AbortError'))

  let worker = ensureBordersWorker()
  if (!worker)
    return Promise.resolve(null)

  let abs_url = (typeof window !== 'undefined' && window.location)
    ? new URL(arg0_opts.url, window.location.href).href
    : arg0_opts.url
  let req_id = next_req_id++

  return new Promise((arg0_resolve, arg1_reject) => {
    let settled = false
    let timeout_id: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (settled || !pending_requests.has(req_id))
        return
      pending_requests.delete(req_id)
      arg0_opts.signal?.removeEventListener('abort', onAbort)
      settled = true
      resetBordersWorker(new Error('Borders worker timed out'))
      arg1_reject(new Error('Borders worker timed out'))
    }, 25000)

    let cleanup = () => {
      if (timeout_id !== null) {
        clearTimeout(timeout_id)
        timeout_id = null
      }
      arg0_opts.signal?.removeEventListener('abort', onAbort)
    }

    let onAbort = () => {
      if (settled)
        return
      settled = true
      cleanup()
      if (pending_requests.has(req_id)) {
        pending_requests.delete(req_id)
        try {
          worker?.postMessage({ request_id: req_id, type: 'cancel' })
        } catch {}
      }
      arg1_reject(new DOMException('Aborted', 'AbortError'))
    }
    if (arg0_opts.signal)
      arg0_opts.signal.addEventListener('abort', onAbort, { once: true })

    pending_requests.set(req_id, {
      reject: (arg0_e) => {
        if (settled)
          return
        settled = true
        cleanup()
        arg1_reject(arg0_e)
      },
      resolve: (arg0_r) => {
        if (settled)
          return
        settled = true
        cleanup()
        arg0_resolve(arg0_r)
      },
    })

    try {
      worker!.postMessage({
        deduplicate_strokes: arg0_opts.deduplicateStrokes !== false,
        projection: arg0_opts.projection,
        request_id: req_id,
        skip_spatial_index: Boolean(arg0_opts.skipSpatialIndex),
        stroke_color_rgba: arg0_opts.strokeColorRgba || [212, 175, 55, 255],
        type: 'fetch_and_decode',
        url: abs_url,
      })
    } catch (arg0_post_err) {
      if (!settled) {
        settled = true
        pending_requests.delete(req_id)
        cleanup()
        resetBordersWorker(arg0_post_err)
        arg1_reject(arg0_post_err)
      }
    }
  })
}

/**
 * Updates the borders worker's live playback priority year so in-flight `DVTL1` timeline decoding
 * always emits frames at or immediately ahead of the playhead next.
 *
 * @param {number} arg0_year
 *
 * @returns {void}
 */
export function updateBordersTimelinePriorityYear (arg0_year: number): void {
  if (shared_worker) {
    try {
      shared_worker.postMessage({ priority_year: arg0_year, type: 'update_priority_year' })
    } catch {}
  }
}

/**
 * Fetches and decodes a deduplicated `DVTL1` multi-year timeline pack off-thread in streaming batches,
 * invoking `onBatch` as soon as the first frames decode so timelapse playback begins immediately.
 *
 * @param {WorkerTimelineFetchOptions} arg0_opts
 *
 * @returns {Promise<number>}
 */
export function fetchAndDecodeTimelineInWorker (
  arg0_opts: WorkerTimelineFetchOptions
): Promise<number> {
  if (arg0_opts.signal?.aborted)
    return Promise.reject(new DOMException('Aborted', 'AbortError'))

  let worker = ensureBordersWorker()
  if (!worker)
    return Promise.resolve(0)

  let abs_url = (typeof window !== 'undefined' && window.location)
    ? new URL(arg0_opts.url, window.location.href).href
    : arg0_opts.url
  let req_id = next_req_id++

  return new Promise((arg0_resolve, arg1_reject) => {
    let settled = false
    let timeout_id: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (settled || !pending_timeline_requests.has(req_id))
        return
      pending_timeline_requests.delete(req_id)
      arg0_opts.signal?.removeEventListener('abort', onAbort)
      settled = true
      try {
        worker?.postMessage({ request_id: req_id, type: 'cancel' })
      } catch {}
      arg1_reject(new Error('Borders timeline worker timed out'))
    }, 30000)

    let cleanup = () => {
      if (timeout_id !== null) {
        clearTimeout(timeout_id)
        timeout_id = null
      }
      arg0_opts.signal?.removeEventListener('abort', onAbort)
    }

    let onAbort = () => {
      if (settled)
        return
      settled = true
      cleanup()
      if (pending_timeline_requests.has(req_id)) {
        pending_timeline_requests.delete(req_id)
        try {
          worker?.postMessage({ request_id: req_id, type: 'cancel' })
        } catch {}
      }
      arg1_reject(new DOMException('Aborted', 'AbortError'))
    }
    if (arg0_opts.signal)
      arg0_opts.signal.addEventListener('abort', onAbort, { once: true })

    pending_timeline_requests.set(req_id, {
      gpu_timeline_pool: null,
      onBatch: arg0_opts.onBatch,
      reject: (arg0_e) => {
        if (settled)
          return
        settled = true
        cleanup()
        arg1_reject(arg0_e)
      },
      resolve: (arg0_cnt) => {
        if (settled)
          return
        settled = true
        cleanup()
        arg0_resolve(arg0_cnt)
      },
      shared_meta: null,
      total_frames: 0,
    })

    try {
      worker!.postMessage({
        max_pool_verts: arg0_opts.maxPoolVerts,
        priority_year: arg0_opts.priorityYear,
        projection: arg0_opts.projection,
        request_id: req_id,
        stroke_color_rgba: arg0_opts.strokeColorRgba || [212, 175, 55, 255],
        type: 'fetch_and_decode_timeline',
        url: abs_url,
      })
    } catch (arg0_post_err) {
      if (!settled) {
        settled = true
        pending_timeline_requests.delete(req_id)
        cleanup()
        resetBordersWorker(arg0_post_err)
        arg1_reject(arg0_post_err)
      }
    }
  })
}
