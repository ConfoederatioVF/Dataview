import { projectEqualEarth } from '../geopng/equal_earth.ts'
import type { ProjectionType } from '../geopng/types.ts'
import { buildBinarySliceSpatialIndex } from './binary_slice_spatial_index.ts'
import {
  DVSB_HEADER_BYTES,
  DVSB_HEADER_BYTES_V3,
  DVSB_VERSION_V3,
  parseDvsbWirePacket,
  type SubadminBinarySlice,
} from './dvsb_format.ts'
import {
  buildDvtlGpuTimelinePool,
  buildDvtlSerializedFrame,
  parseDvtlTimelinePacket,
  type DvtlSerializedFrame,
} from './dvsb_timeline_format.ts'

export interface WorkerDecodeRequest {
  deduplicate_strokes: boolean
  projection: ProjectionType
  request_id: number
  skip_spatial_index?: boolean
  stroke_color_rgba: [number, number, number, number]
  type: 'fetch_and_decode'
  url: string
}

export interface WorkerTimelineDecodeRequest {
  max_pool_verts?: number
  priority_year?: number
  projection: ProjectionType
  request_id: number
  stroke_color_rgba: [number, number, number, number]
  type: 'fetch_and_decode_timeline'
  url: string
}

export interface WorkerCancelRequest {
  request_id: number
  type: 'cancel'
}

export interface WorkerPriorityYearRequest {
  priority_year: number
  type: 'update_priority_year'
}

let in_flight_controllers = new Map<number, AbortController>()
let latest_priority_year: number | null = null
let yield_channel: MessageChannel | null = null
let yield_queue: Array<() => void> = []

function yieldWorkerMacrotask (): Promise<void> {
  if (typeof MessageChannel === 'undefined')
    return new Promise((arg0_r) => setTimeout(arg0_r, 0))
  if (!yield_channel) {
    yield_channel = new MessageChannel()
    yield_channel.port1.onmessage = () => {
      let next_resolve = yield_queue.shift()
      if (next_resolve)
        next_resolve()
    }
  }
  let ch = yield_channel
  return new Promise((arg0_resolve) => {
    yield_queue.push(arg0_resolve)
    ch.port2.postMessage(0)
  })
}
let dedup_gen = 1
let dedup_table_cap = 0
let dedup_seen_a = new Float64Array(0)
let dedup_seen_b = new Float64Array(0)
let dedup_seen_gen = new Uint32Array(0)
let MAX_DEDUP_RETAIN_CAP = 1048576
let MAX_DEDUP_SEGS = 2500000

/**
 * Ensures reusable generation-stamped open-addressing scratch tables have capacity >= `arg0_cap`.
 */
function ensureDedupScratchTables (arg0_cap: number): void {
  if (dedup_table_cap >= arg0_cap)
    return
  dedup_table_cap = arg0_cap
  dedup_seen_a = new Float64Array(arg0_cap)
  dedup_seen_b = new Float64Array(arg0_cap)
  dedup_seen_gen = new Uint32Array(arg0_cap)
  dedup_gen = 1
}

/**
 * Releases oversized deduplication scratch tables after unusually dense slices so worker memory stays compact.
 */
function trimDedupScratchTables (): void {
  if (dedup_table_cap <= MAX_DEDUP_RETAIN_CAP)
    return
  dedup_table_cap = 0
  dedup_seen_a = new Float64Array(0)
  dedup_seen_b = new Float64Array(0)
  dedup_seen_gen = new Uint32Array(0)
  dedup_gen = 1
}

/**
 * Deduplicates shared interior boundary segments across rings of a single tier using an
 * open-addressing integer hash table (zero string allocations), emitting contiguous open polylines.
 */
function deduplicateTierStrokes (
  arg0_slice: SubadminBinarySlice,
  arg1_tier_idx: number
): {
  stroke_positions: Float32Array
  stroke_ring_count: number
  stroke_start_indices: Uint32Array
} {
  let tier = arg0_slice.tiers[arg1_tier_idx]
  if (tier.ring_count === 0 || tier.vert_count === 0) {
    return {
      stroke_positions: new Float32Array(0),
      stroke_ring_count: 0,
      stroke_start_indices: new Uint32Array(0),
    }
  }

  let total_segs = Math.max(16, tier.vert_count - tier.ring_count)
  if (total_segs > MAX_DEDUP_SEGS) {
    return {
      stroke_positions: new Float32Array(0),
      stroke_ring_count: 0,
      stroke_start_indices: new Uint32Array(0),
    }
  }

  let cap = 64
  while (cap < total_segs * 2)
    cap <<= 1
  ensureDedupScratchTables(cap)
  dedup_gen++
  if (dedup_gen >= 0xFFFFFFFE) {
    dedup_seen_gen.fill(0)
    dedup_gen = 1
  }
  let cur_gen = dedup_gen
  let mask = cap - 1
  let seen_a = dedup_seen_a
  let seen_b = dedup_seen_b
  let seen_gen = dedup_seen_gen

  let pos = arg0_slice.positions
  let r_start = tier.ring_start
  let r_end = r_start + tier.ring_count
  let ring_starts = arg0_slice.ring_vert_starts

  let out_coords = new Float32Array(Math.max(32, tier.vert_count*2))
  let out_len = 0
  let chain_starts = new Uint32Array(Math.max(16, (tier.vert_count >>> 1) + 2))
  let chain_len = 0
  let scale = 10000

  for (let r = r_start; r < r_end; r++) {
    let v0 = ring_starts[r]
    let v1 = ring_starts[r + 1]
    if (v1 - v0 < 2)
      continue

    let in_chain = false
    let x0 = pos[v0*2]
    let y0 = pos[v0*2 + 1]
    let qx0 = (x0*scale + (x0 >= 0 ? 0.5 : -0.5)) | 0
    let qy0 = (y0*scale + (y0 >= 0 ? 0.5 : -0.5)) | 0
    let k0 = (qx0 + 2000000)*1800001 + (qy0 + 1000000)

    for (let v = v0 + 1; v < v1; v++) {
      let x1 = pos[v*2]
      let y1 = pos[v*2 + 1]
      let qx1 = (x1*scale + (x1 >= 0 ? 0.5 : -0.5)) | 0
      let qy1 = (y1*scale + (y1 >= 0 ? 0.5 : -0.5)) | 0
      if (qx0 === qx1 && qy0 === qy1) {
        x0 = x1
        y0 = y1
        continue
      }

      //Lossless 43-bit packed coordinate key stored exactly in IEEE-754 Float64 (max 6,84e12 < 2^53)
      let k1 = (qx1 + 2000000)*1800001 + (qy1 + 1000000)
      let ea = k0 <= k1 ? k0 : k1
      let eb = k0 <= k1 ? k1 : k0
      let ea_h = (ea | 0) ^ ((ea/4294967296) | 0)
      let eb_h = (eb | 0) ^ ((eb/4294967296) | 0)

      let h = ((Math.imul(ea_h, 0x9E3779B1) ^ Math.imul(eb_h, 0x85EBCA6B)) >>> 0) & mask
      let is_new = true
      while (seen_gen[h] === cur_gen) {
        if (seen_a[h] === ea && seen_b[h] === eb) {
          is_new = false
          break
        }
        h = (h + 1) & mask
      }

      if (is_new) {
        seen_gen[h] = cur_gen
        seen_a[h] = ea
        seen_b[h] = eb

        if (!in_chain) {
          if (chain_len + 1 > chain_starts.length) {
            let next_starts = new Uint32Array(chain_starts.length*2)
            next_starts.set(chain_starts)
            chain_starts = next_starts
          }
          chain_starts[chain_len++] = out_len >>> 1
          if (out_len + 4 > out_coords.length) {
            let next_coords = new Float32Array(out_coords.length*2)
            next_coords.set(out_coords)
            out_coords = next_coords
          }
          out_coords[out_len++] = x0
          out_coords[out_len++] = y0
          out_coords[out_len++] = x1
          out_coords[out_len++] = y1
          in_chain = true
        } else {
          if (out_len + 2 > out_coords.length) {
            let next_coords = new Float32Array(out_coords.length*2)
            next_coords.set(out_coords)
            out_coords = next_coords
          }
          out_coords[out_len++] = x1
          out_coords[out_len++] = y1
        }
      } else {
        in_chain = false
      }

      x0 = x1
      y0 = y1
      qx0 = qx1
      qy0 = qy1
      k0 = k1
    }
  }

  if (chain_len + 1 > chain_starts.length) {
    let next_starts = new Uint32Array(chain_starts.length*2)
    next_starts.set(chain_starts)
    chain_starts = next_starts
  }
  chain_starts[chain_len++] = out_len >>> 1
  trimDedupScratchTables()
  return {
    stroke_positions: out_coords.subarray(0, out_len).slice(),
    stroke_ring_count: Math.max(0, chain_len - 1),
    stroke_start_indices: chain_starts.subarray(0, chain_len).slice(),
  }
}

/**
 * Builds packed per-vertex `Uint8Array` RGBA fill colours (`alpha = 255` for valid polity fills)
 * for pre-triangulated Tier 0 fill vertices so `SafeSolidPolygonLayer` binds zero accessors.
 */
function buildTier0FillRgbaBuffer (
  arg0_slice: SubadminBinarySlice,
  arg1_fallback_rgba: [number, number, number, number]
): Uint8Array {
  let tier0 = arg0_slice.tiers[0]
  if (!tier0.fill_positions || !tier0.fill_poly_vert_starts || !tier0.fill_poly_to_feature)
    return new Uint8Array(0)

  let vc = tier0.fill_positions.length >>> 1
  let poly_cnt = tier0.fill_poly_count || 0
  let p_starts = tier0.fill_poly_vert_starts
  let p_to_f = tier0.fill_poly_to_feature
  let f_rgba = arg0_slice.feature_fill_rgba
  let out = new Uint8Array(vc * 4)
  let fb_r = arg1_fallback_rgba[0]
  let fb_g = arg1_fallback_rgba[1]
  let fb_b = arg1_fallback_rgba[2]

  for (let p = 0; p < poly_cnt; p++) {
    let f_idx = p_to_f[p]
    let rgba = f_rgba[f_idx]
    let r = rgba !== 0 ? ((rgba >>> 24) & 255) : fb_r
    let g = rgba !== 0 ? ((rgba >>> 16) & 255) : fb_g
    let b = rgba !== 0 ? ((rgba >>> 8) & 255) : fb_b
    let a = rgba !== 0 ? 255 : 90
    let v0 = p_starts[p]
    let v1 = p_starts[p + 1]
    for (let v = v0; v < v1; v++) {
      let o = v * 4
      out[o + 0] = r
      out[o + 1] = g
      out[o + 2] = b
      out[o + 3] = a
    }
  }

  return out
}

/**
 * Projects an interleaved `Float32Array` of `(lng, lat)` pairs into Equal Earth coordinates.
 */
function projectFloat32EqualEarth (arg0_src: Float32Array): Float32Array {
  let out = new Float32Array(arg0_src.length)
  for (let i = 0; i < arg0_src.length; i += 2) {
    let pr = projectEqualEarth(arg0_src[i], arg0_src[i + 1])
    out[i] = pr[0]
    out[i + 1] = pr[1]
  }
  return out
}

/**
 * Serialises slice metadata + standalone Transferable TypedArrays so the main thread
 * rehydrates `SubadminBinarySlice` in `< 0,1 ms` without decoding deltas, JSON, or building indices.
 */
function transferDecodedSlice (
  arg0_req_id: number,
  arg1_wire_ab: ArrayBuffer,
  arg2_slice: SubadminBinarySlice,
  arg3_atlas_fmt: string,
  arg4_cache_meta?: { cache_status: string; manifest_sig: string }
): void {
  let slice = arg2_slice
  let ab = arg1_wire_ab
  let dv = new DataView(ab)
  let version = dv.getUint32(4, true)
  let hdr_bytes = version === DVSB_VERSION_V3 ? DVSB_HEADER_BYTES_V3 : DVSB_HEADER_BYTES
  let pos_delta_bytes = dv.getUint32(144, true)
  let str_bytes_len = dv.getUint32(136, true)
  let adm0_meta_len = dv.getUint32(140, true)

  let off = hdr_bytes + ((pos_delta_bytes + 3) & ~3)
  let poly_ring_off = off; off += (slice.poly_count + 1) * 4
  let ring_vert_off = off; off += (slice.ring_count + 1) * 4
  let feat_poly_off = off; off += (slice.feature_count + 1) * 4
  let bbox_off = off; off += slice.feature_count * 16
  let adm_off = off; off += (slice.feature_count + 3) & ~3
  let state_off = off; off += slice.feature_count * 4
  let start_y_off = off; off += (slice.feature_count * 2 + 3) & ~3
  let end_y_off = off; off += (slice.feature_count * 2 + 3) & ~3
  let rgba_off = off; off += slice.feature_count * 4
  let str_offs_off = off; off += (slice.feature_count * 4 + 1) * 4
  let str_bytes_off = off; off += (str_bytes_len + 3) & ~3
  off += (adm0_meta_len + 3) & ~3

  let fill_delta_bytes = version === DVSB_VERSION_V3 ? dv.getUint32(160, true) : 0
  let fill_poly_cnt = version === DVSB_VERSION_V3 ? dv.getUint32(156, true) : 0
  let tri_index_cnt = version === DVSB_VERSION_V3 ? dv.getUint32(164, true) : 0
  let fill_poly_vert_starts_off = 0
  let fill_poly_to_feature_off = 0
  let tri_indices_off = 0
  if (version === DVSB_VERSION_V3 && tri_index_cnt > 0 && fill_poly_cnt > 0) {
    off += (fill_delta_bytes + 3) & ~3
    fill_poly_vert_starts_off = off; off += (fill_poly_cnt + 1) * 4
    fill_poly_to_feature_off = off; off += fill_poly_cnt * 4
    tri_indices_off = off
  }

  let transfer_set = new Set<ArrayBuffer>()
  let addBuf = (arg0_view: ArrayBufferView | null | undefined) => {
    if (arg0_view && arg0_view.buffer && arg0_view.buffer.byteLength > 0 && arg0_view.buffer !== ab)
      transfer_set.add(arg0_view.buffer as ArrayBuffer)
  }

  transfer_set.add(ab)
  addBuf(slice.positions)
  addBuf(slice.poly_to_feature)
  addBuf(slice.ring_to_feature)
  addBuf(slice.equal_earth_positions)
  addBuf(slice.equal_earth_fill_positions)
  if (slice.spatial_index) {
    addBuf(slice.spatial_index.cell_offsets)
    addBuf(slice.spatial_index.cell_features)
    addBuf(slice.spatial_index.large_features)
  }

  let tier_payloads = slice.tiers.map((arg0_t, arg1_idx) => {
    addBuf(arg0_t.path_start_indices)
    addBuf(arg0_t.fill_positions)
    addBuf(arg0_t.fill_rgba_u8)
    addBuf(arg0_t.stroke_positions)
    addBuf(arg0_t.stroke_start_indices)
    addBuf(slice.equal_earth_tier_positions[arg1_idx])
    addBuf(slice.equal_earth_stroke_positions?.[arg1_idx])
    return {
      adm_level: arg0_t.adm_level,
      equal_earth_positions: slice.equal_earth_tier_positions[arg1_idx] || null,
      equal_earth_stroke_positions: slice.equal_earth_stroke_positions?.[arg1_idx] || null,
      feat_count: arg0_t.feat_count,
      feat_start: arg0_t.feat_start,
      fill_poly_count: arg0_t.fill_poly_count || 0,
      fill_positions: arg0_t.fill_positions || null,
      fill_rgba_u8: arg0_t.fill_rgba_u8 || null,
      path_start_indices: arg0_t.path_start_indices,
      poly_count: arg0_t.poly_count,
      poly_start: arg0_t.poly_start,
      ring_count: arg0_t.ring_count,
      ring_start: arg0_t.ring_start,
      stroke_positions: arg0_t.stroke_positions || null,
      stroke_ring_count: arg0_t.stroke_ring_count || 0,
      stroke_start_indices: arg0_t.stroke_start_indices || null,
      vert_count: arg0_t.vert_count,
      vert_start: arg0_t.vert_start,
    }
  })

  ;(self as any).postMessage(
    {
      adm0_meta: slice.adm0_meta,
      atlas_fmt: arg3_atlas_fmt,
      byte_length: slice.byte_length,
      cache_status: arg4_cache_meta?.cache_status || 'fresh',
      day: slice.day,
      domain: slice.domain,
      equal_earth_fill_positions: slice.equal_earth_fill_positions || null,
      feature_count: slice.feature_count,
      manifest_sig: arg4_cache_meta?.manifest_sig || '',
      month: slice.month,
      ok: true,
      poly_count: slice.poly_count,
      poly_to_feature: slice.poly_to_feature,
      positions: slice.positions,
      request_id: arg0_req_id,
      ring_count: slice.ring_count,
      ring_to_feature: slice.ring_to_feature,
      spatial_index: slice.spatial_index || null,
      stadester_compact_features: null,
      tier_payloads,
      timestamp: slice.timestamp,
      valid_from_ts: slice.valid_from_ts,
      valid_until_ts: slice.valid_until_ts,
      vertex_count: slice.vertex_count,
      wire_ab: ab,
      wire_offsets: {
        adm_off,
        adm_len: slice.feature_count,
        bbox_off,
        end_y_off,
        feat_poly_off,
        fill_poly_cnt,
        fill_poly_to_feature_off,
        fill_poly_vert_starts_off,
        poly_ring_off,
        rgba_off,
        ring_vert_off,
        start_y_off,
        state_off,
        str_bytes_len,
        str_bytes_off,
        str_offs_off,
        tri_index_cnt,
        tri_indices_off,
      },
      year: slice.year,
    },
    Array.from(transfer_set)
  )
}

/**
 * Collects all standalone Transferable `ArrayBuffer`s belonging to a batch of serialized `DVTL1` frames.
 *
 * @param {DvtlSerializedFrame[]} arg0_frames
 *
 * @returns {ArrayBuffer[]}
 */
function collectDvtlBatchTransferables (arg0_frames: DvtlSerializedFrame[]): ArrayBuffer[] {
  let seen = new Set<ArrayBuffer>()
  let add = (arg0_v: ArrayBufferView | null | undefined) => {
    if (arg0_v && arg0_v.buffer && arg0_v.buffer.byteLength > 0)
      seen.add(arg0_v.buffer as ArrayBuffer)
  }
  for (let i = 0; i < arg0_frames.length; i++) {
    let f = arg0_frames[i]
    add(f.positions)
    add(f.poly_ring_starts)
    add(f.ring_vert_starts)
    add(f.feature_poly_starts)
    add(f.poly_to_feature)
    add(f.ring_to_feature)
    add(f.bboxes)
    add(f.feature_adm_levels)
    add(f.state_ids)
    add(f.start_years)
    add(f.end_years)
    add(f.feature_fill_rgba)
    add(f.str_offsets)
    add(f.str_bytes)
    add(f.frame_meta_ids)
    add(f.fill_positions)
    add(f.fill_rgba_u8)
    add(f.fill_poly_vert_starts)
    add(f.fill_poly_to_feature)
    add(f.tri_indices)
    add(f.equal_earth_fill_positions)
    for (let t = 0; t < f.equal_earth_tier_positions.length; t++)
      add(f.equal_earth_tier_positions[t])
    for (let t = 0; t < f.tier_counts.length; t++)
      add(f.tier_counts[t].path_start_indices)
  }
  return Array.from(seen)
}

self.onmessage = async (arg0_e: MessageEvent<WorkerDecodeRequest | WorkerTimelineDecodeRequest | WorkerCancelRequest | WorkerPriorityYearRequest>) => {
  let msg = arg0_e.data
  if (!msg)
    return

  if (msg.type === 'update_priority_year') {
    latest_priority_year = msg.priority_year
    return
  }

  if (msg.type === 'cancel') {
    let ctrl = in_flight_controllers.get(msg.request_id)
    if (ctrl) {
      in_flight_controllers.delete(msg.request_id)
      ctrl.abort()
    }
    return
  }

  let req_id = msg.request_id
  let controller = new AbortController()
  in_flight_controllers.set(req_id, controller)

  if (msg.type === 'fetch_and_decode_timeline') {
    if (msg.priority_year !== undefined)
      latest_priority_year = msg.priority_year
    try {
      let res = await fetch(msg.url, { priority: 'low', signal: controller.signal } as RequestInit)
      if (!res.ok)
        throw new Error(`HTTP error ${res.status}`)
      let ab = await res.arrayBuffer()
      if (controller.signal.aborted)
        return

      let tl = parseDvtlTimelinePacket(ab, msg.projection)
      let gpu_timeline_pool = buildDvtlGpuTimelinePool(tl, msg.stroke_color_rgba, msg.max_pool_verts)
      let meta_bytes_copy = tl.meta_adm0_json_bytes.slice()
      let meta_offs_copy = tl.meta_adm0_json_offsets.slice()
      let meta_transfer_set = new Set<ArrayBuffer>([meta_bytes_copy.buffer, meta_offs_copy.buffer])
      let addMetaBuf = (arg0_v: ArrayBufferView | null | undefined) => {
        if (arg0_v && arg0_v.buffer && arg0_v.buffer.byteLength > 0)
          meta_transfer_set.add(arg0_v.buffer as ArrayBuffer)
      }
      if (gpu_timeline_pool) {
        addMetaBuf(gpu_timeline_pool.stroke_positions)
        addMetaBuf(gpu_timeline_pool.stroke_start_indices)
        addMetaBuf(gpu_timeline_pool.stroke_frame_masks)
        addMetaBuf(gpu_timeline_pool.fill_positions)
        addMetaBuf(gpu_timeline_pool.fill_rgba_u8)
        addMetaBuf(gpu_timeline_pool.fill_poly_vert_starts)
        addMetaBuf(gpu_timeline_pool.fill_tri_indices)
        addMetaBuf(gpu_timeline_pool.fill_frame_masks)
        addMetaBuf(gpu_timeline_pool.equal_earth_stroke_positions)
        addMetaBuf(gpu_timeline_pool.equal_earth_fill_positions)
        if (gpu_timeline_pool.tier_stroke_pools) {
          for (let t = 1; t <= 3; t++) {
            let tp = gpu_timeline_pool.tier_stroke_pools[t]
            if (!tp)
              continue
            addMetaBuf(tp.stroke_positions)
            addMetaBuf(tp.stroke_start_indices)
            addMetaBuf(tp.stroke_frame_masks)
            addMetaBuf(tp.equal_earth_stroke_positions)
          }
        }
      }
      let meta_transfers = Array.from(meta_transfer_set)
      ;(self as any).postMessage(
        {
          gpu_timeline_pool,
          meta_adm0_json_bytes: meta_bytes_copy,
          meta_adm0_json_offsets: meta_offs_copy,
          num_frames: tl.num_frames,
          ok: true,
          request_id: req_id,
          type: 'timeline_meta',
        },
        meta_transfers
      )

      let has_adm0_gpu_pool = Boolean(gpu_timeline_pool && gpu_timeline_pool.fill_poly_count > 0 && gpu_timeline_pool.stroke_ring_count > 0)
      let pooled_tier_mask = has_adm0_gpu_pool ? 1 : 0
      if (gpu_timeline_pool?.tier_stroke_pools) {
        for (let t = 1; t <= 3; t++) {
          if (gpu_timeline_pool.tier_stroke_pools[t]?.stroke_ring_count)
            pooled_tier_mask |= (1 << t)
        }
      }
      let remaining = new Uint8Array(tl.num_frames)
      remaining.fill(1)
      let remaining_count = tl.num_frames
      let batch_idx = 0

      for (; remaining_count > 0;) {
        if (controller.signal.aborted)
          return
        let min_y = tl.frame_years[0]
        let max_y = tl.frame_years[tl.num_frames - 1]
        let target_yr = (latest_priority_year !== null && latest_priority_year >= min_y && latest_priority_year <= max_y)
          ? latest_priority_year
          : (msg.priority_year ?? min_y)
        let start_fi = 0
        for (let i = 0; i < tl.num_frames; i++) {
          if (tl.frame_years[i] >= target_yr) {
            start_fi = i
            break
          }
        }
        let batch_limit = (batch_idx === 0) ? 4 : 10
        let batch_frames: DvtlSerializedFrame[] = []
        for (let i = start_fi; i < tl.num_frames && batch_frames.length < batch_limit; i++) {
          if (remaining[i] === 1) {
            remaining[i] = 0
            remaining_count--
            batch_frames.push(buildDvtlSerializedFrame(tl, i, msg.stroke_color_rgba, has_adm0_gpu_pool, pooled_tier_mask))
          }
        }
        for (let i = 0; i < start_fi && batch_frames.length < batch_limit; i++) {
          if (remaining[i] === 1) {
            remaining[i] = 0
            remaining_count--
            batch_frames.push(buildDvtlSerializedFrame(tl, i, msg.stroke_color_rgba, has_adm0_gpu_pool, pooled_tier_mask))
          }
        }
        if (controller.signal.aborted)
          return
        let is_final = remaining_count === 0
        let transfers = collectDvtlBatchTransferables(batch_frames)
        ;(self as any).postMessage(
          {
            frames: batch_frames,
            is_final,
            ok: true,
            request_id: req_id,
            type: 'timeline_batch',
          },
          transfers
        )
        batch_idx++
        if (!is_final)
          await yieldWorkerMacrotask()
      }
      if (tl.num_frames === 0) {
        ;(self as any).postMessage({
          frames: [],
          is_final: true,
          ok: true,
          request_id: req_id,
          type: 'timeline_batch',
        })
      }
    } catch (arg0_err: any) {
      if (arg0_err?.name === 'AbortError' || controller.signal.aborted) {
        ;(self as any).postMessage({ aborted: true, ok: false, request_id: req_id, type: 'timeline_error' })
        return
      }
      ;(self as any).postMessage({
        error: arg0_err?.message || String(arg0_err),
        ok: false,
        request_id: req_id,
        type: 'timeline_error',
      })
    } finally {
      in_flight_controllers.delete(req_id)
    }
    return
  }

  try {
    let res = await fetch(msg.url, { priority: 'high', signal: controller.signal } as RequestInit)
    if (!res.ok)
      throw new Error(`HTTP error ${res.status}`)

    let atlas_fmt = (res.headers.get('x-atlas-format') || '').toLowerCase()
    let cache_status = (res.headers.get('x-atlas-cache-status') || 'fresh').toLowerCase()
    let content_type = (res.headers.get('content-type') || '').toLowerCase()
    let manifest_sig = res.headers.get('x-atlas-manifest-sig') || ''
    if (!(atlas_fmt === 'dvsb-v3' || atlas_fmt === 'dvsb-v2' || atlas_fmt === 'dvsb-v1' || content_type.includes('octet-stream'))) {
      let json_payload = await res.json()
      if (controller.signal.aborted)
        return
      ;(self as any).postMessage({
        cache_status,
        is_json: true,
        json_payload,
        manifest_sig,
        ok: true,
        request_id: req_id,
      })
      return
    }

    let ab = await res.arrayBuffer()
    if (controller.signal.aborted)
      return

    let slice = parseDvsbWirePacket(ab)

    //Precompute zero-copy pre-triangulated vertex colours for Tier 0 when present
    if (slice.tiers[0].tri_indices && slice.tiers[0].tri_indices.length > 0)
      slice.tiers[0].fill_rgba_u8 = buildTier0FillRgbaBuffer(slice, msg.stroke_color_rgba)

    //Deduplicate shared subadmin boundaries off-thread for ADM1-ADM3 tiers
    if (msg.deduplicate_strokes) {
      slice.equal_earth_stroke_positions = [null, null, null, null]
      for (let t = 1; t <= 3; t++) {
        if (slice.tiers[t].ring_count > 0) {
          let dedup = deduplicateTierStrokes(slice, t)
          slice.tiers[t].stroke_positions = dedup.stroke_positions
          slice.tiers[t].stroke_ring_count = dedup.stroke_ring_count
          slice.tiers[t].stroke_start_indices = dedup.stroke_start_indices
        }
      }
    }

    //Pre-project Equal Earth positions off-thread when active
    if (msg.projection === 'EqualEarth') {
      if (slice.tiers[0].fill_positions && slice.tiers[0].fill_positions.length > 0)
        slice.equal_earth_fill_positions = projectFloat32EqualEarth(slice.tiers[0].fill_positions)
      if (!slice.equal_earth_stroke_positions)
        slice.equal_earth_stroke_positions = [null, null, null, null]
      for (let t = 0; t < 4; t++) {
        let tr = slice.tiers[t]
        if (tr.vert_count > 0 && (!tr.stroke_positions || t === 0))
          slice.equal_earth_tier_positions[t] = projectFloat32EqualEarth(tr.positions)
        if (tr.stroke_positions && tr.stroke_positions.length > 0)
          slice.equal_earth_stroke_positions[t] = projectFloat32EqualEarth(tr.stroke_positions)
      }
    }

    //Prebuild 5° spatial hash grid off-thread unless playback skips it (built lazily on first hover/click)
    if (!msg.skip_spatial_index)
      slice.spatial_index = buildBinarySliceSpatialIndex(slice)

    if (controller.signal.aborted)
      return

    transferDecodedSlice(req_id, ab, slice, atlas_fmt, { cache_status, manifest_sig })
  } catch (arg0_err: any) {
    if (arg0_err?.name === 'AbortError' || controller.signal.aborted) {
      ;(self as any).postMessage({ aborted: true, ok: false, request_id: req_id })
      return
    }
    ;(self as any).postMessage({ error: arg0_err?.message || String(arg0_err), ok: false, request_id: req_id })
  } finally {
    in_flight_controllers.delete(req_id)
  }
}
