import type { DvsbTierSlice, SubadminBinarySlice } from '../../framework/atlas/dvsb_format.ts'
import type { ProjectionType } from '../../framework/geopng/types.ts'

export interface WorkerBordersFetchOptions {
  deduplicateStrokes?: boolean
  projection: ProjectionType
  signal?: AbortSignal
  strokeColorRgba?: [number, number, number, number]
  url: string
}

export type WorkerBordersFetchResult =
  | { binary: SubadminBinarySlice; is_json: false }
  | { is_json: true; json_payload: any }

let next_req_id = 1
let shared_worker: Worker | null = null
let pending_requests = new Map<number, { reject: (arg0_e: any) => void; resolve: (arg0_r: WorkerBordersFetchResult) => void }>()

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
 * Ensures singleton module Web Worker for offloading DVSB fetch, delta decode, stroke deduplication, and Equal Earth projection.
 */
function ensureBordersWorker (): Worker | null {
  if (typeof Worker === 'undefined')
    return null
  if (shared_worker)
    return shared_worker

  let worker = new Worker(new URL('../../framework/atlas/atlas_borders.worker.ts', import.meta.url), {
    type: 'module',
  })
  worker.onmessage = (arg0_e: MessageEvent<any>) => {
    let msg = arg0_e.data
    if (!msg || msg.request_id === undefined)
      return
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
      entry.resolve({ is_json: true, json_payload: msg.json_payload })
      return
    }
    entry.resolve({ binary: rehydrateSliceFromWorkerMessage(msg), is_json: false })
  }
  worker.onerror = (arg0_err) => {
    pending_requests.forEach((arg0_entry) => arg0_entry.reject(arg0_err))
    pending_requests.clear()
    shared_worker = null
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

  let req_id = next_req_id++
  return new Promise((arg0_resolve, arg1_reject) => {
    let onAbort = () => {
      if (pending_requests.has(req_id)) {
        pending_requests.delete(req_id)
        worker!.postMessage({ request_id: req_id, type: 'cancel' })
        arg1_reject(new DOMException('Aborted', 'AbortError'))
      }
    }
    if (arg0_opts.signal)
      arg0_opts.signal.addEventListener('abort', onAbort, { once: true })

    pending_requests.set(req_id, {
      reject: (arg0_e) => {
        arg0_opts.signal?.removeEventListener('abort', onAbort)
        arg1_reject(arg0_e)
      },
      resolve: (arg0_r) => {
        arg0_opts.signal?.removeEventListener('abort', onAbort)
        arg0_resolve(arg0_r)
      },
    })

    worker!.postMessage({
      deduplicate_strokes: arg0_opts.deduplicateStrokes !== false,
      projection: arg0_opts.projection,
      request_id: req_id,
      stroke_color_rgba: arg0_opts.strokeColorRgba || [212, 175, 55, 255],
      type: 'fetch_and_decode',
      url: arg0_opts.url,
    })
  })
}
