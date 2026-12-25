import { projectEqualEarth } from '../geopng/equal_earth.ts'
import type { ProjectionType } from '../geopng/types.ts'
import {
  decodeDeltaInt16ToFloat32,
  type DvsbTierSlice,
  type SubadminBinarySlice,
} from './dvsb_format.ts'

export let DVTL_MAGIC = 0x314C5456
export let DVTL_VERSION = 1
export let DVTL_HEADER_BYTES = 96

export interface DvtlParsedTimeline {
  domain: [number, number]
  end_year: number
  flags: number
  frame_days: Int32Array
  frame_months: Int32Array
  frame_ref_starts: Uint32Array
  frame_timestamps: Float64Array
  frame_valid_from: Float64Array
  frame_valid_until: Float64Array
  frame_years: Int32Array
  geom_bbox: Float32Array
  geom_fill_poly_starts: Uint32Array | null
  geom_fill_vert_starts: Uint32Array | null
  geom_poly_starts: Uint32Array
  geom_ring_starts: Uint32Array
  geom_tri_starts: Uint32Array | null
  geom_vert_starts: Uint32Array
  lod_idx: number
  meta_adm0_json_bytes: Uint8Array
  meta_adm0_json_offsets: Uint32Array
  meta_adm_levels: Uint8Array
  meta_end_years: Int16Array
  meta_fill_rgba: Uint32Array
  meta_start_years: Int16Array
  meta_state_ids: Int32Array
  meta_str_bytes: Uint8Array
  meta_str_offsets: Uint32Array
  num_frames: number
  num_geoms: number
  num_metas: number
  poly_ring_counts: Uint32Array
  pool_ee_fill_positions: Float32Array | null
  pool_ee_positions: Float32Array | null
  pool_fill_poly_vert_counts: Uint32Array | null
  pool_fill_positions: Float32Array | null
  pool_positions: Float32Array
  pool_tri_indices_local: Uint32Array | null
  ref_geom_idx: Uint32Array
  ref_meta_idx: Uint32Array
  ring_vert_counts: Uint32Array
  start_year: number
  step: number
  total_fill_verts: number
  total_geom_verts: number
}

export interface DvtlGpuTimelinePool {
  equal_earth_fill_positions: Float32Array | null
  equal_earth_stroke_positions: Float32Array | null
  fill_frame_masks: Uint32Array
  fill_poly_count: number
  fill_poly_vert_starts: Uint32Array
  fill_positions: Float32Array
  fill_rgba_u8: Uint8Array
  fill_tri_indices: Uint32Array
  num_frames: number
  stroke_frame_masks: Uint32Array
  stroke_positions: Float32Array
  stroke_ring_count: number
  stroke_start_indices: Uint32Array
}

export interface DvtlSerializedFrame {
  bboxes: Float32Array
  byte_length: number
  day: number
  domain: [number, number]
  end_years: Int16Array
  equal_earth_fill_positions: Float32Array | null
  equal_earth_tier_positions: Array<Float32Array | null>
  feature_adm_levels: Uint8Array
  feature_count: number
  feature_fill_rgba: Uint32Array
  feature_poly_starts: Uint32Array
  fill_poly_count: number
  fill_poly_to_feature: Uint32Array | null
  fill_poly_vert_starts: Uint32Array | null
  fill_positions: Float32Array | null
  fill_rgba_u8: Uint8Array | null
  frame_idx: number
  frame_meta_ids: Uint32Array
  month: number
  poly_count: number
  poly_ring_starts: Uint32Array
  poly_to_feature: Uint32Array
  positions: Float32Array
  ring_count: number
  ring_to_feature: Uint32Array
  ring_vert_starts: Uint32Array
  start_years: Int16Array
  state_ids: Int32Array
  str_bytes: Uint8Array
  str_offsets: Uint32Array
  tier_counts: Array<{
    adm_level: number
    feat_count: number
    feat_start: number
    path_start_indices: Uint32Array
    poly_count: number
    poly_start: number
    ring_count: number
    ring_start: number
    vert_count: number
    vert_start: number
  }>
  timestamp: number
  tri_indices: Uint32Array | null
  valid_from_ts: number
  valid_until_ts: number
  vertex_count: number
  year: number
}

/**
 * Projects an interleaved `Float32Array` of `(lng, lat)` coordinates into Equal Earth coordinates once for the deduplicated geometry pool.
 *
 * @param {Float32Array} arg0_src
 *
 * @returns {Float32Array}
 */
function projectPoolEqualEarth (arg0_src: Float32Array): Float32Array {
  //Convert from parameters
  let src = arg0_src

  //Declare local instance variables
  let out = new Float32Array(src.length)

  //Function body
  for (let i = 0; i < src.length; i += 2) {
    let pr = projectEqualEarth(src[i], src[i + 1])
    out[i] = pr[0]
    out[i + 1] = pr[1]
  }

  //Return statement
  return out
}

/**
 * Parses a deduplicated `DVTL1` binary timeline pack, decoding all unique geometries ONCE.
 *
 * @param {ArrayBuffer} arg0_buffer
 * @param {ProjectionType} [arg1_projection='Mercator']
 *
 * @returns {DvtlParsedTimeline}
 */
export function parseDvtlTimelinePacket (
  arg0_buffer: ArrayBuffer,
  arg1_projection: ProjectionType = 'Mercator'
): DvtlParsedTimeline {
  //Convert from parameters
  let ab = arg0_buffer
  let dv = new DataView(ab)
  let projection = arg1_projection

  //Guard clauses
  if (ab.byteLength < DVTL_HEADER_BYTES)
    throw new Error(`Invalid DVTL packet: byteLength=${ab.byteLength} < ${DVTL_HEADER_BYTES}`)
  let magic = dv.getUint32(0, true)
  if (magic !== DVTL_MAGIC)
    throw new Error(`Invalid DVTL magic: 0x${magic.toString(16)}`)
  let version = dv.getUint32(4, true)
  if (version !== DVTL_VERSION)
    throw new Error(`Unsupported DVTL version: ${version}`)

  //Declare local instance variables
  let domain_max = dv.getInt32(28, true)
  let domain_min = dv.getInt32(24, true)
  let end_year = dv.getInt32(16, true)
  let flags = dv.getUint32(88, true)
  let lod_idx = dv.getUint32(8, true)
  let num_frames = dv.getUint32(32, true)
  let num_geoms = dv.getUint32(36, true)
  let num_metas = dv.getUint32(40, true)
  let off = DVTL_HEADER_BYTES
  let start_year = dv.getInt32(12, true)
  let step = dv.getInt32(20, true)
  let total_adm0_meta_bytes = dv.getUint32(80, true)
  let total_fill_delta_bytes = dv.getUint32(68, true)
  let total_fill_polys = dv.getUint32(60, true)
  let total_fill_verts = dv.getUint32(64, true)
  let total_frame_refs = dv.getUint32(84, true)
  let total_geom_polys = dv.getUint32(44, true)
  let total_geom_rings = dv.getUint32(48, true)
  let total_geom_verts = dv.getUint32(52, true)
  let total_pos_delta_bytes = dv.getUint32(56, true)
  let total_str_bytes = dv.getUint32(76, true)
  let total_tri_indices = dv.getUint32(72, true)

  //Function body
  //Section 1: Unique geometry pool
  let geom_poly_starts = new Uint32Array(ab, off, num_geoms + 1); off += (num_geoms + 1)*4
  let geom_ring_starts = new Uint32Array(ab, off, num_geoms + 1); off += (num_geoms + 1)*4
  let geom_vert_starts = new Uint32Array(ab, off, num_geoms + 1); off += (num_geoms + 1)*4
  let geom_bbox = new Float32Array(ab, off, num_geoms*4); off += num_geoms*16
  let poly_ring_counts = new Uint32Array(ab, off, total_geom_polys); off += total_geom_polys*4
  let ring_vert_counts = new Uint32Array(ab, off, total_geom_rings); off += total_geom_rings*4

  let pos_delta = new Int16Array(ab, off, total_pos_delta_bytes >>> 1)
  let pool_positions = decodeDeltaInt16ToFloat32(pos_delta, total_geom_verts)
  off += (total_pos_delta_bytes + 3) & ~3

  let geom_fill_poly_starts: Uint32Array | null = null
  let geom_fill_vert_starts: Uint32Array | null = null
  let geom_tri_starts: Uint32Array | null = null
  let pool_fill_poly_vert_counts: Uint32Array | null = null
  let pool_fill_positions: Float32Array | null = null
  let pool_tri_indices_local: Uint32Array | null = null

  if (total_tri_indices > 0 && total_fill_verts > 0 && total_fill_polys > 0) {
    geom_fill_poly_starts = new Uint32Array(ab, off, num_geoms + 1); off += (num_geoms + 1)*4
    geom_fill_vert_starts = new Uint32Array(ab, off, num_geoms + 1); off += (num_geoms + 1)*4
    geom_tri_starts = new Uint32Array(ab, off, num_geoms + 1); off += (num_geoms + 1)*4
    pool_fill_poly_vert_counts = new Uint32Array(ab, off, total_fill_polys); off += total_fill_polys*4

    let fill_delta = new Int16Array(ab, off, total_fill_delta_bytes >>> 1)
    pool_fill_positions = decodeDeltaInt16ToFloat32(fill_delta, total_fill_verts)
    off += (total_fill_delta_bytes + 3) & ~3

    pool_tri_indices_local = new Uint32Array(ab, off, total_tri_indices); off += total_tri_indices*4
  }

  //Section 2: Unique feature metadata pool
  let meta_adm_levels = new Uint8Array(ab, off, num_metas); off += (num_metas + 3) & ~3
  let meta_state_ids = new Int32Array(ab, off, num_metas); off += num_metas*4
  let meta_start_years = new Int16Array(ab, off, num_metas); off += (num_metas*2 + 3) & ~3
  let meta_end_years = new Int16Array(ab, off, num_metas); off += (num_metas*2 + 3) & ~3
  let meta_fill_rgba = new Uint32Array(ab, off, num_metas); off += num_metas*4
  let meta_str_offsets = new Uint32Array(ab, off, num_metas*4 + 1); off += (num_metas*4 + 1)*4
  let meta_str_bytes = new Uint8Array(ab, off, total_str_bytes); off += (total_str_bytes + 3) & ~3
  let meta_adm0_json_offsets = new Uint32Array(ab, off, num_metas + 1); off += (num_metas + 1)*4
  let meta_adm0_json_bytes = new Uint8Array(ab, off, total_adm0_meta_bytes); off += (total_adm0_meta_bytes + 3) & ~3

  //Section 3: Per-frame manifest
  let frame_years = new Int32Array(ab, off, num_frames); off += num_frames*4
  let frame_months = new Int32Array(ab, off, num_frames); off += num_frames*4
  let frame_days = new Int32Array(ab, off, num_frames); off += num_frames*4
  off = (off + 7) & ~7
  let frame_timestamps = new Float64Array(ab, off, num_frames); off += num_frames*8
  let frame_valid_from = new Float64Array(ab, off, num_frames); off += num_frames*8
  let frame_valid_until = new Float64Array(ab, off, num_frames); off += num_frames*8
  let frame_ref_starts = new Uint32Array(ab, off, num_frames + 1); off += (num_frames + 1)*4
  let ref_meta_idx = new Uint32Array(ab, off, total_frame_refs); off += total_frame_refs*4
  let ref_geom_idx = new Uint32Array(ab, off, total_frame_refs)

  //Pre-project deduplicated pools ONCE when Equal Earth is active
  let pool_ee_positions: Float32Array | null = null
  let pool_ee_fill_positions: Float32Array | null = null
  if (projection === 'EqualEarth') {
    pool_ee_positions = projectPoolEqualEarth(pool_positions)
    if (pool_fill_positions)
      pool_ee_fill_positions = projectPoolEqualEarth(pool_fill_positions)
  }

  //Return statement
  return {
    domain: [domain_min, domain_max],
    end_year,
    flags,
    frame_days,
    frame_months,
    frame_ref_starts,
    frame_timestamps,
    frame_valid_from,
    frame_valid_until,
    frame_years,
    geom_bbox,
    geom_fill_poly_starts,
    geom_fill_vert_starts,
    geom_poly_starts,
    geom_ring_starts,
    geom_tri_starts,
    geom_vert_starts,
    lod_idx,
    meta_adm0_json_bytes,
    meta_adm0_json_offsets,
    meta_adm_levels,
    meta_end_years,
    meta_fill_rgba,
    meta_start_years,
    meta_state_ids,
    meta_str_bytes,
    meta_str_offsets,
    num_frames,
    num_geoms,
    num_metas,
    poly_ring_counts,
    pool_ee_fill_positions,
    pool_ee_positions,
    pool_fill_poly_vert_counts,
    pool_fill_positions,
    pool_positions,
    pool_tri_indices_local,
    ref_geom_idx,
    ref_meta_idx,
    ring_vert_counts,
    start_year,
    step,
    total_fill_verts,
    total_geom_verts,
  }
}

/**
 * Builds a single GPU-resident deduplicated ADM0 timeline pool (`<= 128` frames) with 128-bit per-vertex
 * visibility bitmasks so switching years updates only a 16-byte GPU uniform with zero buffer uploads.
 *
 * @param {DvtlParsedTimeline} arg0_tl
 * @param {[number, number, number, number]} arg1_fallback_rgba
 *
 * @returns {DvtlGpuTimelinePool | null}
 */
export function buildDvtlGpuTimelinePool (
  arg0_tl: DvtlParsedTimeline,
  arg1_fallback_rgba: [number, number, number, number]
): DvtlGpuTimelinePool | null {
  //Convert from parameters
  let fb_rgba = arg1_fallback_rgba
  let tl = arg0_tl

  //Guard clauses
  if (tl.num_frames <= 0 || tl.num_frames > 128)
    return null
  if (
    !tl.geom_fill_poly_starts ||
    !tl.geom_fill_vert_starts ||
    !tl.geom_tri_starts ||
    !tl.pool_fill_positions ||
    !tl.pool_fill_poly_vert_counts ||
    !tl.pool_tri_indices_local
  )
    return null

  //Declare local instance variables
  let fb_b = fb_rgba[2]
  let fb_g = fb_rgba[1]
  let fb_r = fb_rgba[0]
  let fill_entries: Array<{ gid: number; m0: number; m1: number; m2: number; m3: number; rgba: number }> = []
  let fill_key_to_idx = new Map<string, number>()
  let stroke_masks = new Uint32Array(tl.num_geoms*4)
  let stroke_seen = new Uint8Array(tl.num_geoms)

  //Function body
  //Pass 1: accumulate 128-bit active-frame bitmasks per unique stroke geometry and per unique (geom, fill_rgba) pair
  for (let fi = 0; fi < tl.num_frames; fi++) {
    let bit = (1 << (fi & 31)) >>> 0
    let r0 = tl.frame_ref_starts[fi]
    let r1 = tl.frame_ref_starts[fi + 1]
    let word = fi >>> 5
    for (let i = r0; i < r1; i++) {
      let mid = tl.ref_meta_idx[i]
      if (tl.meta_adm_levels[mid] !== 0)
        continue
      let gid = tl.ref_geom_idx[i]
      let rgba = tl.meta_fill_rgba[mid]
      stroke_seen[gid] = 1
      stroke_masks[gid*4 + word] = (stroke_masks[gid*4 + word] | bit) >>> 0

      let fk = `${gid}:${rgba}`
      let e_idx = fill_key_to_idx.get(fk)
      let entry: { gid: number; m0: number; m1: number; m2: number; m3: number; rgba: number }
      if (e_idx === undefined) {
        entry = { gid, m0: 0, m1: 0, m2: 0, m3: 0, rgba }
        fill_key_to_idx.set(fk, fill_entries.length)
        fill_entries.push(entry)
      } else {
        entry = fill_entries[e_idx]
      }
      if (word === 0) entry.m0 = (entry.m0 | bit) >>> 0
      else if (word === 1) entry.m1 = (entry.m1 | bit) >>> 0
      else if (word === 2) entry.m2 = (entry.m2 | bit) >>> 0
      else entry.m3 = (entry.m3 | bit) >>> 0
    }
  }

  //Pass 2: measure exact stroke and fill pool buffer sizes
  let total_stroke_rings = 0
  let total_stroke_verts = 0
  for (let gid = 0; gid < tl.num_geoms; gid++) {
    if (!stroke_seen[gid])
      continue
    total_stroke_rings += tl.geom_ring_starts[gid + 1] - tl.geom_ring_starts[gid]
    total_stroke_verts += tl.geom_vert_starts[gid + 1] - tl.geom_vert_starts[gid]
  }

  let total_fill_polys = 0
  let total_fill_tris = 0
  let total_fill_verts = 0
  for (let i = 0; i < fill_entries.length; i++) {
    let gid = fill_entries[i].gid
    let g_tc = tl.geom_tri_starts[gid + 1] - tl.geom_tri_starts[gid]
    if (g_tc <= 0)
      continue
    total_fill_polys += tl.geom_fill_poly_starts[gid + 1] - tl.geom_fill_poly_starts[gid]
    total_fill_verts += tl.geom_fill_vert_starts[gid + 1] - tl.geom_fill_vert_starts[gid]
    total_fill_tris += g_tc
  }

  if (
    total_stroke_verts === 0 ||
    total_fill_verts === 0 ||
    total_fill_tris === 0 ||
    total_stroke_verts > 450000 ||
    total_fill_verts > 450000
  )
    return null

  //Pass 3: pack deduplicated stroke pool + 128-bit per-vertex bitmasks
  let ee_stroke_positions = tl.pool_ee_positions ? new Float32Array(total_stroke_verts*2) : null
  let stroke_frame_masks = new Uint32Array(total_stroke_verts*4)
  let stroke_positions = new Float32Array(total_stroke_verts*2)
  let stroke_start_indices = new Uint32Array(total_stroke_rings + 1)
  let sr_cur = 0
  let sv_cur = 0

  for (let gid = 0; gid < tl.num_geoms; gid++) {
    if (!stroke_seen[gid])
      continue
    let gr0 = tl.geom_ring_starts[gid]
    let gr1 = tl.geom_ring_starts[gid + 1]
    let gv0 = tl.geom_vert_starts[gid]
    let gv1 = tl.geom_vert_starts[gid + 1]
    let gvc = gv1 - gv0
    let v_base = sv_cur
    for (let r = gr0; r < gr1; r++) {
      stroke_start_indices[sr_cur++] = sv_cur
      sv_cur += tl.ring_vert_counts[r]
    }
    if (gvc > 0) {
      stroke_positions.set(tl.pool_positions.subarray(gv0*2, gv1*2), v_base*2)
      if (ee_stroke_positions && tl.pool_ee_positions)
        ee_stroke_positions.set(tl.pool_ee_positions.subarray(gv0*2, gv1*2), v_base*2)
      let m0 = stroke_masks[gid*4 + 0]
      let m1 = stroke_masks[gid*4 + 1]
      let m2 = stroke_masks[gid*4 + 2]
      let m3 = stroke_masks[gid*4 + 3]
      let m_end = (v_base + gvc)*4
      for (let o = v_base*4; o < m_end; o += 4) {
        stroke_frame_masks[o + 0] = m0
        stroke_frame_masks[o + 1] = m1
        stroke_frame_masks[o + 2] = m2
        stroke_frame_masks[o + 3] = m3
      }
    }
  }
  stroke_start_indices[sr_cur] = sv_cur

  //Pass 4: pack deduplicated fill pool + RGBA + shifted triangle indices + 128-bit per-vertex bitmasks
  let ee_fill_positions = tl.pool_ee_fill_positions ? new Float32Array(total_fill_verts*2) : null
  let fill_frame_masks = new Uint32Array(total_fill_verts*4)
  let fill_poly_vert_starts = new Uint32Array(total_fill_polys + 1)
  let fill_positions = new Float32Array(total_fill_verts*2)
  let fill_rgba_u8 = new Uint8Array(total_fill_verts*4)
  let fill_tri_indices = new Uint32Array(total_fill_tris)
  let fp_cur = 0
  let ft_cur = 0
  let fv_cur = 0

  for (let i = 0; i < fill_entries.length; i++) {
    let e = fill_entries[i]
    let gid = e.gid
    let gt0 = tl.geom_tri_starts[gid]
    let gt1 = tl.geom_tri_starts[gid + 1]
    if (gt1 <= gt0)
      continue
    let gfp0 = tl.geom_fill_poly_starts[gid]
    let gfp1 = tl.geom_fill_poly_starts[gid + 1]
    let gfv0 = tl.geom_fill_vert_starts[gid]
    let gfv1 = tl.geom_fill_vert_starts[gid + 1]
    let g_fvc = gfv1 - gfv0
    let fv_base = fv_cur

    for (let fp = gfp0; fp < gfp1; fp++) {
      fill_poly_vert_starts[fp_cur++] = fv_cur
      fv_cur += tl.pool_fill_poly_vert_counts[fp]
    }
    if (g_fvc > 0) {
      fill_positions.set(tl.pool_fill_positions.subarray(gfv0*2, gfv1*2), fv_base*2)
      if (ee_fill_positions && tl.pool_ee_fill_positions)
        ee_fill_positions.set(tl.pool_ee_fill_positions.subarray(gfv0*2, gfv1*2), fv_base*2)
      let rgba = e.rgba
      let cr = rgba !== 0 ? ((rgba >>> 24) & 255) : fb_r
      let cg = rgba !== 0 ? ((rgba >>> 16) & 255) : fb_g
      let cb = rgba !== 0 ? ((rgba >>> 8) & 255) : fb_b
      let ca = rgba !== 0 ? 255 : 90
      let m0 = e.m0
      let m1 = e.m1
      let m2 = e.m2
      let m3 = e.m3
      let o_end = (fv_base + g_fvc)*4
      for (let o = fv_base*4; o < o_end; o += 4) {
        fill_rgba_u8[o + 0] = cr
        fill_rgba_u8[o + 1] = cg
        fill_rgba_u8[o + 2] = cb
        fill_rgba_u8[o + 3] = ca
        fill_frame_masks[o + 0] = m0
        fill_frame_masks[o + 1] = m1
        fill_frame_masks[o + 2] = m2
        fill_frame_masks[o + 3] = m3
      }
    }
    for (let k = gt0; k < gt1; k++)
      fill_tri_indices[ft_cur++] = tl.pool_tri_indices_local[k] + fv_base
  }
  fill_poly_vert_starts[fp_cur] = fv_cur

  //Return statement
  return {
    equal_earth_fill_positions: ee_fill_positions,
    equal_earth_stroke_positions: ee_stroke_positions,
    fill_frame_masks,
    fill_poly_count: total_fill_polys,
    fill_poly_vert_starts,
    fill_positions,
    fill_rgba_u8,
    fill_tri_indices,
    num_frames: tl.num_frames,
    stroke_frame_masks,
    stroke_positions,
    stroke_ring_count: total_stroke_rings,
    stroke_start_indices,
  }
}

/**
 * Assembles one standalone Transferable frame from a decoded `DvtlParsedTimeline` pool in `< 0,1 ms` using fast TypedArray copies.
 *
 * @param {DvtlParsedTimeline} arg0_tl
 * @param {number} arg1_frame_idx
 * @param {[number, number, number, number]} arg2_fallback_rgba
 * @param {boolean} [arg3_skip_fill_copy=false]
 *
 * @returns {DvtlSerializedFrame}
 */
export function buildDvtlSerializedFrame (
  arg0_tl: DvtlParsedTimeline,
  arg1_frame_idx: number,
  arg2_fallback_rgba: [number, number, number, number],
  arg3_skip_fill_copy: boolean = false
): DvtlSerializedFrame {
  //Convert from parameters
  let fb_rgba = arg2_fallback_rgba
  let fi = arg1_frame_idx
  let skip_fill_copy = arg3_skip_fill_copy
  let tl = arg0_tl

  //Declare local instance variables
  let r0 = tl.frame_ref_starts[fi]
  let r1 = tl.frame_ref_starts[fi + 1]
  let feat_cnt = r1 - r0
  let total_polys = 0
  let total_rings = 0
  let total_verts = 0
  let total_str_bytes = 0
  let fill_poly_cnt = 0
  let fill_vert_cnt = 0
  let tri_cnt = 0
  let tier_f_cnt: [number, number, number, number] = [0, 0, 0, 0]
  let tier_p_cnt: [number, number, number, number] = [0, 0, 0, 0]
  let tier_r_cnt: [number, number, number, number] = [0, 0, 0, 0]
  let tier_v_cnt: [number, number, number, number] = [0, 0, 0, 0]
  let has_pool_tri = Boolean(
    !skip_fill_copy &&
    tl.geom_fill_poly_starts &&
    tl.geom_fill_vert_starts &&
    tl.geom_tri_starts &&
    tl.pool_fill_positions &&
    tl.pool_fill_poly_vert_counts &&
    tl.pool_tri_indices_local
  )

  //Function body
  //Pass 1: measure exact per-frame array lengths
  for (let i = 0; i < feat_cnt; i++) {
    let ref_i = r0 + i
    let mid = tl.ref_meta_idx[ref_i]
    let gid = tl.ref_geom_idx[ref_i]
    let adm = tl.meta_adm_levels[mid]
    let pc = tl.geom_poly_starts[gid + 1] - tl.geom_poly_starts[gid]
    let rc = tl.geom_ring_starts[gid + 1] - tl.geom_ring_starts[gid]
    let vc = tl.geom_vert_starts[gid + 1] - tl.geom_vert_starts[gid]
    total_polys += pc
    total_rings += rc
    total_verts += vc
    tier_f_cnt[adm]++
    tier_p_cnt[adm] += pc
    tier_r_cnt[adm] += rc
    tier_v_cnt[adm] += vc

    let s0 = tl.meta_str_offsets[mid*4]
    let s4 = tl.meta_str_offsets[mid*4 + 4]
    total_str_bytes += (s4 - s0)

    if (has_pool_tri && adm === 0) {
      let g_tc = tl.geom_tri_starts![gid + 1] - tl.geom_tri_starts![gid]
      if (g_tc > 0) {
        fill_poly_cnt += tl.geom_fill_poly_starts![gid + 1] - tl.geom_fill_poly_starts![gid]
        fill_vert_cnt += tl.geom_fill_vert_starts![gid + 1] - tl.geom_fill_vert_starts![gid]
        tri_cnt += g_tc
      }
    }
  }

  let positions = new Float32Array(total_verts*2)
  let ee_positions = tl.pool_ee_positions ? new Float32Array(total_verts*2) : null
  let poly_ring_starts = new Uint32Array(total_polys + 1)
  let ring_vert_starts = new Uint32Array(total_rings + 1)
  let feature_poly_starts = new Uint32Array(feat_cnt + 1)
  let poly_to_feature = new Uint32Array(total_polys)
  let ring_to_feature = new Uint32Array(total_rings)
  let bboxes = new Float32Array(feat_cnt*4)
  let feature_adm_levels = new Uint8Array(feat_cnt)
  let state_ids = new Int32Array(feat_cnt)
  let start_years = new Int16Array(feat_cnt)
  let end_years = new Int16Array(feat_cnt)
  let feature_fill_rgba = new Uint32Array(feat_cnt)
  let str_offsets = new Uint32Array(feat_cnt*4 + 1)
  let str_bytes = new Uint8Array(total_str_bytes)
  let frame_meta_ids = new Uint32Array(feat_cnt)

  let has_tri = has_pool_tri && tri_cnt > 0 && fill_vert_cnt > 0 && fill_poly_cnt > 0
  let fill_positions = has_tri ? new Float32Array(fill_vert_cnt*2) : null
  let ee_fill_positions = (has_tri && tl.pool_ee_fill_positions) ? new Float32Array(fill_vert_cnt*2) : null
  let fill_rgba_u8 = has_tri ? new Uint8Array(fill_vert_cnt*4) : null
  let fill_poly_vert_starts = has_tri ? new Uint32Array(fill_poly_cnt + 1) : null
  let fill_poly_to_feature = has_tri ? new Uint32Array(fill_poly_cnt) : null
  let tri_indices = has_tri ? new Uint32Array(tri_cnt) : null

  let p_cur = 0
  let r_cur = 0
  let v_cur = 0
  let sb_cur = 0
  let so_cur = 0
  let fp_cur = 0
  let fv_cur = 0
  let tri_cur = 0

  let fb_r = fb_rgba[0]
  let fb_g = fb_rgba[1]
  let fb_b = fb_rgba[2]
  let src_pos = tl.pool_positions
  let src_ee_pos = tl.pool_ee_positions
  let src_fpos = tl.pool_fill_positions
  let src_ee_fpos = tl.pool_ee_fill_positions
  let src_tris = tl.pool_tri_indices_local
  let src_str = tl.meta_str_bytes

  //Pass 2: copy from pre-decoded pools into frame typed arrays
  for (let i = 0; i < feat_cnt; i++) {
    let ref_i = r0 + i
    let mid = tl.ref_meta_idx[ref_i]
    let gid = tl.ref_geom_idx[ref_i]
    let adm = tl.meta_adm_levels[mid]
    let rgba = tl.meta_fill_rgba[mid]

    frame_meta_ids[i] = mid
    feature_poly_starts[i] = p_cur
    bboxes[i*4 + 0] = tl.geom_bbox[gid*4 + 0]
    bboxes[i*4 + 1] = tl.geom_bbox[gid*4 + 1]
    bboxes[i*4 + 2] = tl.geom_bbox[gid*4 + 2]
    bboxes[i*4 + 3] = tl.geom_bbox[gid*4 + 3]
    feature_adm_levels[i] = adm
    state_ids[i] = tl.meta_state_ids[mid]
    start_years[i] = tl.meta_start_years[mid]
    end_years[i] = tl.meta_end_years[mid]
    feature_fill_rgba[i] = rgba

    let gp0 = tl.geom_poly_starts[gid]
    let gp1 = tl.geom_poly_starts[gid + 1]
    for (let p = gp0; p < gp1; p++) {
      poly_to_feature[p_cur] = i
      poly_ring_starts[p_cur++] = r_cur
      let pr_cnt = tl.poly_ring_counts[p]
      for (let k = 0; k < pr_cnt; k++)
        ring_to_feature[r_cur + k] = i
      r_cur += pr_cnt
    }

    let gr0 = tl.geom_ring_starts[gid]
    let gr1 = tl.geom_ring_starts[gid + 1]
    let r_write = r_cur - (gr1 - gr0)
    let gv0 = tl.geom_vert_starts[gid]
    let gv1 = tl.geom_vert_starts[gid + 1]
    let v_base = v_cur
    for (let r = gr0; r < gr1; r++) {
      ring_vert_starts[r_write++] = v_cur
      v_cur += tl.ring_vert_counts[r]
    }
    if (gv1 > gv0) {
      positions.set(src_pos.subarray(gv0*2, gv1*2), v_base*2)
      if (ee_positions && src_ee_pos)
        ee_positions.set(src_ee_pos.subarray(gv0*2, gv1*2), v_base*2)
    }

    let m_so = mid*4
    for (let slot = 0; slot < 4; slot++) {
      str_offsets[so_cur++] = sb_cur
      let a = tl.meta_str_offsets[m_so + slot]
      let b = tl.meta_str_offsets[m_so + slot + 1]
      if (b > a) {
        str_bytes.set(src_str.subarray(a, b), sb_cur)
        sb_cur += (b - a)
      }
    }

    if (has_tri && adm === 0) {
      let gt0 = tl.geom_tri_starts![gid]
      let gt1 = tl.geom_tri_starts![gid + 1]
      let g_tc = gt1 - gt0
      if (g_tc > 0) {
        let gfp0 = tl.geom_fill_poly_starts![gid]
        let gfp1 = tl.geom_fill_poly_starts![gid + 1]
        let gfv0 = tl.geom_fill_vert_starts![gid]
        let gfv1 = tl.geom_fill_vert_starts![gid + 1]
        let fv_base = fv_cur
        let g_fvc = gfv1 - gfv0

        for (let fp = gfp0; fp < gfp1; fp++) {
          fill_poly_to_feature![fp_cur] = i
          fill_poly_vert_starts![fp_cur++] = fv_cur
          fv_cur += tl.pool_fill_poly_vert_counts![fp]
        }
        if (g_fvc > 0) {
          fill_positions!.set(src_fpos!.subarray(gfv0*2, gfv1*2), fv_base*2)
          if (ee_fill_positions && src_ee_fpos)
            ee_fill_positions.set(src_ee_fpos.subarray(gfv0*2, gfv1*2), fv_base*2)

          let cr = rgba !== 0 ? ((rgba >>> 24) & 255) : fb_r
          let cg = rgba !== 0 ? ((rgba >>> 16) & 255) : fb_g
          let cb = rgba !== 0 ? ((rgba >>> 8) & 255) : fb_b
          let ca = rgba !== 0 ? 255 : 90
          let fill_u8 = fill_rgba_u8!
          let o_end = (fv_base + g_fvc)*4
          for (let o = fv_base*4; o < o_end; o += 4) {
            fill_u8[o + 0] = cr
            fill_u8[o + 1] = cg
            fill_u8[o + 2] = cb
            fill_u8[o + 3] = ca
          }
        }
        let dst_tris = tri_indices!
        for (let k = gt0; k < gt1; k++)
          dst_tris[tri_cur++] = src_tris![k] + fv_base
      }
    }
  }

  feature_poly_starts[feat_cnt] = p_cur
  poly_ring_starts[total_polys] = r_cur
  ring_vert_starts[total_rings] = v_cur
  str_offsets[so_cur] = sb_cur
  if (fill_poly_vert_starts)
    fill_poly_vert_starts[fill_poly_cnt] = fv_cur

  let tier_counts: DvtlSerializedFrame['tier_counts'] = []
  let ee_tier_positions: Array<Float32Array | null> = [null, null, null, null]
  let f_off = 0
  let p_off = 0
  let r_off = 0
  let v_off = 0
  for (let t = 0; t < 4; t++) {
    let tf = tier_f_cnt[t]
    let tp = tier_p_cnt[t]
    let tr = tier_r_cnt[t]
    let tv = tier_v_cnt[t]
    let path_starts: Uint32Array
    if (tr === 0) {
      path_starts = new Uint32Array(0)
    } else if (v_off === 0) {
      path_starts = ring_vert_starts.slice(0, tr + 1)
    } else {
      path_starts = new Uint32Array(tr + 1)
      for (let r = 0; r <= tr; r++)
        path_starts[r] = ring_vert_starts[r_off + r] - v_off
    }
    if (ee_positions && tv > 0)
      ee_tier_positions[t] = ee_positions.slice(v_off*2, (v_off + tv)*2)
    tier_counts.push({
      adm_level: t,
      feat_count: tf,
      feat_start: f_off,
      path_start_indices: path_starts,
      poly_count: tp,
      poly_start: p_off,
      ring_count: tr,
      ring_start: r_off,
      vert_count: tv,
      vert_start: v_off,
    })
    f_off += tf
    p_off += tp
    r_off += tr
    v_off += tv
  }

  let byte_length =
    positions.byteLength +
    (fill_positions?.byteLength || 0) +
    (fill_rgba_u8?.byteLength || 0) +
    (tri_indices?.byteLength || 0) +
    bboxes.byteLength +
    str_bytes.byteLength

  //Return statement
  return {
    bboxes,
    byte_length,
    day: tl.frame_days[fi],
    domain: tl.domain,
    end_years,
    equal_earth_fill_positions: ee_fill_positions,
    equal_earth_tier_positions: ee_tier_positions,
    feature_adm_levels,
    feature_count: feat_cnt,
    feature_fill_rgba,
    feature_poly_starts,
    fill_poly_count: fill_poly_cnt,
    fill_poly_to_feature,
    fill_poly_vert_starts,
    fill_positions,
    fill_rgba_u8,
    frame_idx: fi,
    frame_meta_ids,
    month: tl.frame_months[fi],
    poly_count: total_polys,
    poly_ring_starts,
    poly_to_feature,
    positions,
    ring_count: total_rings,
    ring_to_feature,
    ring_vert_starts,
    start_years,
    state_ids,
    str_bytes,
    str_offsets,
    tier_counts,
    timestamp: tl.frame_timestamps[fi],
    tri_indices,
    valid_from_ts: tl.frame_valid_from[fi],
    valid_until_ts: tl.frame_valid_until[fi],
    vertex_count: total_verts,
    year: tl.frame_years[fi],
  }
}

/**
 * Rehydrates a transferred `DvtlSerializedFrame` into a standard `SubadminBinarySlice` on the main thread in `< 0,02 ms`.
 *
 * @param {DvtlSerializedFrame} arg0_frame
 * @param {{ json_bytes: Uint8Array; json_offsets: Uint32Array } | null} arg1_shared_adm0_meta
 * @param {string} arg2_date_str
 * @param {DvtlGpuTimelinePool | null} [arg3_gpu_pool=null]
 *
 * @returns {SubadminBinarySlice}
 */
export function rehydrateDvtlFrameSlice (
  arg0_frame: DvtlSerializedFrame,
  arg1_shared_adm0_meta: { json_bytes: Uint8Array; json_offsets: Uint32Array; parsed_cache?: Array<any> } | null,
  arg2_date_str: string,
  arg3_gpu_pool: DvtlGpuTimelinePool | null = null
): SubadminBinarySlice {
  //Convert from parameters
  let date_str = arg2_date_str
  let f = arg0_frame
  let gpu_pool = arg3_gpu_pool
  let shared_meta = arg1_shared_adm0_meta

  //Declare local instance variables
  let positions = f.positions
  let ring_to_feature = f.ring_to_feature
  let tiers = f.tier_counts.map((arg0_tc, arg1_t): DvsbTierSlice => ({
    adm_level: arg0_tc.adm_level,
    feat_count: arg0_tc.feat_count,
    feat_start: arg0_tc.feat_start,
    ...(arg1_t === 0 && f.tri_indices ? {
      fill_poly_count: f.fill_poly_count,
      fill_poly_to_feature: f.fill_poly_to_feature || undefined,
      fill_poly_vert_starts: f.fill_poly_vert_starts || undefined,
      fill_positions: f.fill_positions || undefined,
      fill_rgba_u8: f.fill_rgba_u8 || undefined,
      tri_indices: f.tri_indices,
    } : {}),
    path_start_indices: arg0_tc.path_start_indices,
    poly_count: arg0_tc.poly_count,
    poly_start: arg0_tc.poly_start,
    positions: positions.subarray(arg0_tc.vert_start*2, (arg0_tc.vert_start + arg0_tc.vert_count)*2),
    ring_count: arg0_tc.ring_count,
    ring_start: arg0_tc.ring_start,
    ring_to_feature: ring_to_feature.subarray(arg0_tc.ring_start, arg0_tc.ring_start + arg0_tc.ring_count),
    vert_count: arg0_tc.vert_count,
    vert_start: arg0_tc.vert_start,
  })) as [DvsbTierSlice, DvsbTierSlice, DvsbTierSlice, DvsbTierSlice]

  //Return statement
  return {
    adm0_meta: [],
    bboxes: f.bboxes,
    byte_length: f.byte_length,
    day: f.day,
    domain: f.domain,
    end_years: f.end_years,
    equal_earth_fill_positions: f.equal_earth_fill_positions,
    equal_earth_positions: null,
    equal_earth_stroke_positions: [null, null, null, null],
    equal_earth_tier_positions: f.equal_earth_tier_positions,
    feature_adm_levels: f.feature_adm_levels,
    feature_count: f.feature_count,
    feature_fill_rgba: f.feature_fill_rgba,
    feature_poly_starts: f.feature_poly_starts,
    gpu_timeline_frame_idx: gpu_pool ? f.frame_idx : undefined,
    gpu_timeline_pool: gpu_pool,
    id_to_index_map: null,
    lazy_adm0_meta: shared_meta
      ? {
        date_str,
        json_bytes: shared_meta.json_bytes,
        json_offsets: shared_meta.json_offsets,
        meta_ids: f.frame_meta_ids,
        parsed_cache: shared_meta.parsed_cache,
      }
      : null,
    materialized_cache: new Map(),
    month: f.month,
    poly_count: f.poly_count,
    poly_ring_starts: f.poly_ring_starts,
    poly_to_feature: f.poly_to_feature,
    positions,
    ring_count: f.ring_count,
    ring_to_feature,
    ring_vert_starts: f.ring_vert_starts,
    spatial_index: null,
    stadester_compact_features: null,
    start_years: f.start_years,
    state_ids: f.state_ids,
    str_bytes: f.str_bytes,
    str_offsets: f.str_offsets,
    string_cache: new Array(f.feature_count*4),
    tiers,
    timestamp: f.timestamp,
    valid_from_ts: f.valid_from_ts,
    valid_until_ts: f.valid_until_ts,
    vertex_count: f.vertex_count,
    year: f.year,
  }
}
