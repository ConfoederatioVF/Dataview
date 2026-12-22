import { projectEqualEarth } from '../geopng/equal_earth.ts'
import type { ProjectionType } from '../geopng/types.ts'
import { decodeDeltaInt16ToFloat32 } from '../atlas/dvsb_format.ts'
import {
  buildUnifiedTimelineSpans,
  compactIndexArray,
  DVHT_HEADER_BYTES,
  DVHT_MAGIC,
  DVHV_VERSION,
  parseDvhvPacket,
  parseDvhtTimelinePacket,
} from './dvhv_format.ts'

export interface HollingerWorkerFrameRequest {
  globe_sub_deg?: number
  projection: ProjectionType
  request_id: number
  type: 'fetch_frame'
  url: string
}

export interface HollingerWorkerTimelineRequest {
  globe_sub_deg?: number
  projection: ProjectionType
  request_id: number
  type: 'fetch_timeline'
  url: string
}

export interface HollingerWorkerCancelRequest {
  request_id: number
  type: 'cancel'
}

export type HollingerWorkerRequest =
  | HollingerWorkerCancelRequest
  | HollingerWorkerFrameRequest
  | HollingerWorkerTimelineRequest

let in_flight_controllers = new Map<number, AbortController>()


/**
 * Splits a convex 2D polygon `[x0, y0, x1, y1, ...]` by an axis-aligned meridian or parallel
 * `coord[arg1_axis] = arg2_val`, returning `[low_fragment, high_fragment]`.
 *
 * @param {number[]} arg0_poly
 * @param {0 | 1} arg1_axis
 * @param {number} arg2_val
 *
 * @returns {[number[] | null, number[] | null]}
 */
function clipConvexPolyByAxisLine (
  arg0_poly: number[],
  arg1_axis: 0 | 1,
  arg2_val: number
): [number[] | null, number[] | null] {
  //Convert from parameters
  let axis = arg1_axis
  let poly = arg0_poly
  let val = arg2_val

  //Declare local instance variables
  let has_strict_high = false
  let has_strict_low = false
  let high: number[] = []
  let low: number[] = []
  let n = poly.length >>> 1
  let other = axis === 0 ? 1 : 0

  //Guard clauses
  if (n < 3)
    return [null, null]

  //Function body
  let prev_x = poly[(n - 1)*2]
  let prev_y = poly[(n - 1)*2 + 1]
  let prev_a = axis === 0 ? prev_x : prev_y
  let prev_o = other === 0 ? prev_x : prev_y
  let prev_d = prev_a - val

  for (let i = 0; i < n; i++) {
    let cur_x = poly[i*2]
    let cur_y = poly[i*2 + 1]
    let cur_a = axis === 0 ? cur_x : cur_y
    let cur_o = other === 0 ? cur_x : cur_y
    let cur_d = cur_a - val

    if ((prev_d < 0 && cur_d > 0) || (prev_d > 0 && cur_d < 0)) {
      let t = (val - prev_a)/(cur_a - prev_a)
      let inter_o = prev_o + t*(cur_o - prev_o)
      let ix = axis === 0 ? val : inter_o
      let iy = axis === 0 ? inter_o : val
      low.push(ix, iy)
      high.push(ix, iy)
    }

    if (cur_d <= 0) {
      low.push(cur_x, cur_y)
      if (cur_d < -1e-9)
        has_strict_low = true
    }
    if (cur_d >= 0) {
      high.push(cur_x, cur_y)
      if (cur_d > 1e-9)
        has_strict_high = true
    }

    prev_a = cur_a
    prev_o = cur_o
    prev_d = cur_d
  }

  //Return statement
  return [
    (has_strict_low && low.length >= 6) ? low : null,
    (has_strict_high && high.length >= 6) ? high : null,
  ]
}


/**
 * Projects an interleaved `(lng, lat)` Float32Array into Equal Earth coordinates in-place.
 *
 * @param {Float32Array} arg0_pos
 *
 * @returns {Float32Array}
 */
function projectEqualEarthInPlace (arg0_pos: Float32Array): Float32Array {
  //Convert from parameters
  let pos = arg0_pos

  //Function body
  for (let i = 0; i < pos.length; i += 2) {
    let pr = projectEqualEarth(pos[i], pos[i + 1])
    pos[i] = pr[0]
    pos[i + 1] = pr[1]
  }

  //Return statement
  return pos
}


/**
 * Refines an indexed triangle mesh along regular `arg3_step_deg` meridians and parallels
 * so Globe-mode landmasses hug the 3D sphere without chord puncture.
 *
 * @param {Float32Array} arg0_positions
 * @param {Uint8Array} arg1_phase_ids
 * @param {Uint32Array} arg2_indices
 * @param {number} arg3_step_deg
 *
 * @returns {{ indices: Uint32Array; phase_ids: Uint8Array; positions: Float32Array }}
 */
function refineFillTrianglesForGlobe (
  arg0_positions: Float32Array,
  arg1_phase_ids: Uint8Array,
  arg2_indices: Uint32Array,
  arg3_step_deg: number
): { indices: Uint32Array; phase_ids: Uint8Array; positions: Float32Array } {
  //Convert from parameters
  let indices = arg2_indices
  let phase_ids = arg1_phase_ids
  let positions = arg0_positions
  let step_deg = Math.max(1, arg3_step_deg || 5)

  //Declare local instance variables
  let orig_vc = positions.length >>> 1

  //Guard clauses
  if (orig_vc === 0 || indices.length < 3)
    return { indices, phase_ids, positions }

  let inv_step = 1/step_deg
  let out_tri_cap = Math.max(96, Math.ceil(indices.length*1.5))
  let out_tri_cnt = 0
  let out_tris = new Uint32Array(out_tri_cap)
  let out_v_cap = Math.max(64, Math.ceil(orig_vc*1.5))
  let out_v_cnt = orig_vc
  let out_phase = new Uint8Array(out_v_cap)
  let out_pos = new Float32Array(out_v_cap*2)

  let ensureVerts = (arg0_need: number) => {
    if (arg0_need <= out_v_cap)
      return
    let next_cap = out_v_cap
    for (; next_cap < arg0_need;)
      next_cap *= 2
    let np = new Float32Array(next_cap*2)
    np.set(out_pos.subarray(0, out_v_cnt*2))
    out_pos = np
    let nph = new Uint8Array(next_cap)
    nph.set(out_phase.subarray(0, out_v_cnt))
    out_phase = nph
    out_v_cap = next_cap
  }

  let ensureTris = (arg0_need: number) => {
    if (arg0_need <= out_tri_cap)
      return
    let next_cap = out_tri_cap
    for (; next_cap < arg0_need;)
      next_cap *= 2
    let nt = new Uint32Array(next_cap)
    nt.set(out_tris.subarray(0, out_tri_cnt))
    out_tris = nt
    out_tri_cap = next_cap
  }

  //Function body
  out_pos.set(positions.subarray(0, orig_vc*2))
  out_phase.set(phase_ids.subarray(0, orig_vc))

  for (let i = 0; i < indices.length; i += 3) {
    let i0 = indices[i]
    let i1 = indices[i + 1]
    let i2 = indices[i + 2]
    let ax = positions[i0*2]
    let ay = positions[i0*2 + 1]
    let bx = positions[i1*2]
    let by = positions[i1*2 + 1]
    let cx = positions[i2*2]
    let cy = positions[i2*2 + 1]

    let min_x = Math.min(ax, bx, cx)
    let max_x = Math.max(ax, bx, cx)
    let min_y = Math.min(ay, by, cy)
    let max_y = Math.max(ay, by, cy)
    let gx_lo = Math.floor((min_x + 1e-7)*inv_step) + 1
    let gx_hi = Math.floor((max_x - 1e-7)*inv_step)
    let gy_lo = Math.floor((min_y + 1e-7)*inv_step) + 1
    let gy_hi = Math.floor((max_y - 1e-7)*inv_step)

    if ((gx_lo > gx_hi && gy_lo > gy_hi) || (max_x - min_x) >= 180) {
      ensureTris(out_tri_cnt + 3)
      out_tris[out_tri_cnt++] = i0
      out_tris[out_tri_cnt++] = i1
      out_tris[out_tri_cnt++] = i2
      continue
    }

    let frags: number[][] = [[ax, ay, bx, by, cx, cy]]

    for (let x = gx_lo; x <= gx_hi && frags.length > 0; x++) {
      let cut_x = x*step_deg
      let next_frags: number[][] = []
      for (let y = 0; y < frags.length; y++) {
        let [lo, hi] = clipConvexPolyByAxisLine(frags[y], 0, cut_x)
        if (lo)
          next_frags.push(lo)
        if (hi)
          next_frags.push(hi)
      }
      frags = next_frags
    }

    for (let x = gy_lo; x <= gy_hi && frags.length > 0; x++) {
      let cut_y = x*step_deg
      let next_frags: number[][] = []
      for (let y = 0; y < frags.length; y++) {
        let [lo, hi] = clipConvexPolyByAxisLine(frags[y], 1, cut_y)
        if (lo)
          next_frags.push(lo)
        if (hi)
          next_frags.push(hi)
      }
      frags = next_frags
    }

    let ph = phase_ids[i0]
    for (let x = 0; x < frags.length; x++) {
      let frag = frags[x]
      let fn = frag.length >>> 1
      if (fn < 3)
        continue
      let base_v = out_v_cnt
      ensureVerts(base_v + fn)
      for (let y = 0; y < fn; y++) {
        out_pos[(base_v + y)*2] = frag[y*2]
        out_pos[(base_v + y)*2 + 1] = frag[y*2 + 1]
        out_phase[base_v + y] = ph
      }
      out_v_cnt += fn
      ensureTris(out_tri_cnt + (fn - 2)*3)
      for (let y = 1; y < fn - 1; y++) {
        out_tris[out_tri_cnt++] = base_v
        out_tris[out_tri_cnt++] = base_v + y
        out_tris[out_tri_cnt++] = base_v + y + 1
      }
    }
  }

  if (out_v_cnt === orig_vc && out_tri_cnt === indices.length)
    return { indices, phase_ids, positions }

  //Return statement
  return {
    indices: out_tris.subarray(0, out_tri_cnt).slice(),
    phase_ids: out_phase.subarray(0, out_v_cnt).slice(),
    positions: out_pos.subarray(0, out_v_cnt*2).slice(),
  }
}


/**
 * Refines indexed `GL_LINES` coastline segments along `arg3_step_deg` meridians and parallels
 * so strokes align identically with Globe-subdivided fills without lifting off the sphere.
 *
 * @param {Float32Array} arg0_positions
 * @param {Uint8Array} arg1_phase_ids
 * @param {Uint32Array} arg2_indices
 * @param {number} arg3_step_deg
 *
 * @returns {{ indices: Uint32Array; phase_ids: Uint8Array; positions: Float32Array }}
 */
function refineStrokeLinesForGlobe (
  arg0_positions: Float32Array,
  arg1_phase_ids: Uint8Array,
  arg2_indices: Uint32Array,
  arg3_step_deg: number
): { indices: Uint32Array; phase_ids: Uint8Array; positions: Float32Array } {
  //Convert from parameters
  let indices = arg2_indices
  let phase_ids = arg1_phase_ids
  let positions = arg0_positions
  let step_deg = Math.max(1, arg3_step_deg || 5)

  //Declare local instance variables
  let orig_vc = positions.length >>> 1

  //Guard clauses
  if (orig_vc === 0 || indices.length < 2)
    return { indices, phase_ids, positions }

  let cut_order: number[] = []
  let cut_t: number[] = []
  let cut_x: number[] = []
  let cut_y: number[] = []
  let inv_step = 1/step_deg
  let out_idx_cap = Math.max(64, Math.ceil(indices.length*1.25))
  let out_idx_cnt = 0
  let out_idx = new Uint32Array(out_idx_cap)
  let out_v_cap = Math.max(64, Math.ceil(orig_vc*1.25))
  let out_v_cnt = orig_vc
  let out_phase = new Uint8Array(out_v_cap)
  let out_pos = new Float32Array(out_v_cap*2)

  let ensureVerts = (arg0_need: number) => {
    if (arg0_need <= out_v_cap)
      return
    let next_cap = out_v_cap
    for (; next_cap < arg0_need;)
      next_cap *= 2
    let np = new Float32Array(next_cap*2)
    np.set(out_pos.subarray(0, out_v_cnt*2))
    out_pos = np
    let nph = new Uint8Array(next_cap)
    nph.set(out_phase.subarray(0, out_v_cnt))
    out_phase = nph
    out_v_cap = next_cap
  }

  let ensureIdx = (arg0_need: number) => {
    if (arg0_need <= out_idx_cap)
      return
    let next_cap = out_idx_cap
    for (; next_cap < arg0_need;)
      next_cap *= 2
    let ni = new Uint32Array(next_cap)
    ni.set(out_idx.subarray(0, out_idx_cnt))
    out_idx = ni
    out_idx_cap = next_cap
  }

  //Function body
  out_pos.set(positions.subarray(0, orig_vc*2))
  out_phase.set(phase_ids.subarray(0, orig_vc))

  for (let i = 0; i < indices.length; i += 2) {
    let i0 = indices[i]
    let i1 = indices[i + 1]
    let x0 = positions[i0*2]
    let y0 = positions[i0*2 + 1]
    let x1 = positions[i1*2]
    let y1 = positions[i1*2 + 1]
    let dx = x1 - x0
    let dy = y1 - y0
    let adx = Math.abs(dx)
    let ady = Math.abs(dy)

    let min_x = x0 < x1 ? x0 : x1
    let max_x = x0 > x1 ? x0 : x1
    let min_y = y0 < y1 ? y0 : y1
    let max_y = y0 > y1 ? y0 : y1
    let gx_lo = Math.floor((min_x + 1e-7)*inv_step) + 1
    let gx_hi = Math.floor((max_x - 1e-7)*inv_step)
    let gy_lo = Math.floor((min_y + 1e-7)*inv_step) + 1
    let gy_hi = Math.floor((max_y - 1e-7)*inv_step)

    if ((gx_lo > gx_hi && gy_lo > gy_hi) || adx >= 180) {
      ensureIdx(out_idx_cnt + 2)
      out_idx[out_idx_cnt++] = i0
      out_idx[out_idx_cnt++] = i1
      continue
    }

    let cut_cnt = 0
    if (adx > 1e-9 && gx_lo <= gx_hi) {
      for (let gx = gx_lo; gx <= gx_hi; gx++) {
        let cx = gx*step_deg
        let t = (cx - x0)/dx
        if (t > 1e-6 && t < 1 - 1e-6) {
          cut_t[cut_cnt] = t
          cut_x[cut_cnt] = cx
          cut_y[cut_cnt] = y0 + dy*t
          cut_order[cut_cnt] = cut_cnt
          cut_cnt++
        }
      }
    }
    if (ady > 1e-9 && gy_lo <= gy_hi) {
      for (let gy = gy_lo; gy <= gy_hi; gy++) {
        let cy = gy*step_deg
        let t = (cy - y0)/dy
        if (t > 1e-6 && t < 1 - 1e-6) {
          cut_t[cut_cnt] = t
          cut_x[cut_cnt] = x0 + dx*t
          cut_y[cut_cnt] = cy
          cut_order[cut_cnt] = cut_cnt
          cut_cnt++
        }
      }
    }

    if (cut_cnt === 0) {
      ensureIdx(out_idx_cnt + 2)
      out_idx[out_idx_cnt++] = i0
      out_idx[out_idx_cnt++] = i1
      continue
    }

    for (let y = 1; y < cut_cnt; y++) {
      let key_idx = cut_order[y]
      let key_t = cut_t[key_idx]
      let z = y - 1
      for (; z >= 0 && cut_t[cut_order[z]] > key_t; z--)
        cut_order[z + 1] = cut_order[z]
      cut_order[z + 1] = key_idx
    }

    let ph = phase_ids[i0]
    let prev_v = i0
    let last_x = x0
    let last_y = y0
    ensureVerts(out_v_cnt + cut_cnt)
    ensureIdx(out_idx_cnt + (cut_cnt + 1)*2)

    for (let y = 0; y < cut_cnt; y++) {
      let c_idx = cut_order[y]
      let nx = cut_x[c_idx]
      let ny = cut_y[c_idx]
      if (Math.abs(nx - last_x) <= 1e-5 && Math.abs(ny - last_y) <= 1e-5)
        continue
      if (Math.abs(nx - x1) <= 1e-5 && Math.abs(ny - y1) <= 1e-5)
        continue
      let nv = out_v_cnt++
      out_pos[nv*2] = nx
      out_pos[nv*2 + 1] = ny
      out_phase[nv] = ph
      out_idx[out_idx_cnt++] = prev_v
      out_idx[out_idx_cnt++] = nv
      prev_v = nv
      last_x = nx
      last_y = ny
    }
    out_idx[out_idx_cnt++] = prev_v
    out_idx[out_idx_cnt++] = i1
  }

  if (out_v_cnt === orig_vc && out_idx_cnt === indices.length)
    return { indices, phase_ids, positions }

  //Return statement
  return {
    indices: out_idx.subarray(0, out_idx_cnt).slice(),
    phase_ids: out_phase.subarray(0, out_v_cnt).slice(),
    positions: out_pos.subarray(0, out_v_cnt*2).slice(),
  }
}


/**
 * Decodes a `DVHT1` timeline packet and refines each unique deduplicated tile ONCE for 3D Globe rendering
 * before assembling per-frame `Uint32Array` index buffers.
 *
 * @param {ArrayBuffer} arg0_ab
 * @param {number} arg1_step_deg
 *
 * @returns {object}
 */
function parseDvhtTimelineForGlobe (arg0_ab: ArrayBuffer, arg1_step_deg: number) {
  //Convert from parameters
  let ab = arg0_ab
  let dv = new DataView(ab)
  let step_deg = arg1_step_deg

  //Guard clauses
  if (ab.byteLength < DVHT_HEADER_BYTES || dv.getUint32(0, true) !== DVHT_MAGIC || dv.getUint32(4, true) !== DVHV_VERSION)
    throw new Error('Invalid DVHT packet for Globe decode')

  //Declare local instance variables
  let lod_idx = dv.getUint32(8, true)
  let num_frames = dv.getUint32(12, true)
  let num_unique = dv.getUint32(16, true)
  let off = DVHT_HEADER_BYTES
  let total_fill_delta = dv.getUint32(24, true)
  let total_fill_tris = dv.getUint32(28, true)
  let total_fill_verts = dv.getUint32(20, true)
  let total_refs = dv.getUint32(44, true)
  let total_stroke_delta = dv.getUint32(36, true)
  let total_stroke_lines = dv.getUint32(40, true)
  let total_stroke_verts = dv.getUint32(32, true)

  //Function body
  let tile_phase = new Uint8Array(ab, off, num_unique); off += (num_unique + 3) & ~3
  let tile_fv_starts = new Uint32Array(ab, off, num_unique + 1); off += (num_unique + 1)*4
  let tile_ft_starts = new Uint32Array(ab, off, num_unique + 1); off += (num_unique + 1)*4
  let tile_sv_starts = new Uint32Array(ab, off, num_unique + 1); off += (num_unique + 1)*4
  let tile_sl_starts = new Uint32Array(ab, off, num_unique + 1); off += (num_unique + 1)*4

  let raw_fill_pos = total_fill_verts > 0
    ? decodeDeltaInt16ToFloat32(new Int16Array(ab, off, total_fill_delta), total_fill_verts)
    : new Float32Array(0)
  off += (total_fill_delta*2 + 3) & ~3
  let raw_fill_tris = new Uint32Array(ab, off, total_fill_tris)
  off += total_fill_tris*4

  let raw_stroke_pos = total_stroke_verts > 0
    ? decodeDeltaInt16ToFloat32(new Int16Array(ab, off, total_stroke_delta), total_stroke_verts)
    : new Float32Array(0)
  off += (total_stroke_delta*2 + 3) & ~3
  let raw_stroke_lines = new Uint32Array(ab, off, total_stroke_lines)
  off += total_stroke_lines*4

  let frame_years = new Int32Array(ab, off, num_frames).slice(); off += num_frames*4
  let frame_ref_starts = new Uint32Array(ab, off, num_frames + 1); off += (num_frames + 1)*4
  let frame_tile_refs = new Uint32Array(ab, off, total_refs)

  //Refine each unique tile ONCE
  let ref_fill_tiles: Array<{ indices: Uint32Array; phase_ids: Uint8Array; positions: Float32Array }> = new Array(num_unique)
  let ref_stroke_tiles: Array<{ indices: Uint32Array; phase_ids: Uint8Array; positions: Float32Array }> = new Array(num_unique)
  let out_fv_total = 0
  let out_ft_total = 0
  let out_sv_total = 0
  let out_sl_total = 0

  for (let t = 0; t < num_unique; t++) {
    let ph = tile_phase[t]
    let fv0 = tile_fv_starts[t]
    let fv1 = tile_fv_starts[t + 1]
    let ft0 = tile_ft_starts[t]
    let ft1 = tile_ft_starts[t + 1]
    let t_fpos = raw_fill_pos.subarray(fv0*2, fv1*2)
    let t_fph = new Uint8Array(fv1 - fv0)
    if (ph !== 0)
      t_fph.fill(ph)
    let t_fidx = raw_fill_tris.subarray(ft0, ft1)
    let rf = refineFillTrianglesForGlobe(t_fpos, t_fph, t_fidx, step_deg)
    ref_fill_tiles[t] = rf
    out_fv_total += rf.positions.length >>> 1
    out_ft_total += rf.indices.length

    let sv0 = tile_sv_starts[t]
    let sv1 = tile_sv_starts[t + 1]
    let sl0 = tile_sl_starts[t]
    let sl1 = tile_sl_starts[t + 1]
    let t_spos = raw_stroke_pos.subarray(sv0*2, sv1*2)
    let t_sph = new Uint8Array(sv1 - sv0)
    if (ph !== 0)
      t_sph.fill(ph)
    let t_sidx = raw_stroke_lines.subarray(sl0, sl1)
    let rs = refineStrokeLinesForGlobe(t_spos, t_sph, t_sidx, step_deg)
    ref_stroke_tiles[t] = rs
    out_sv_total += rs.positions.length >>> 1
    out_sl_total += rs.indices.length
  }

  let fill_positions = new Float32Array(out_fv_total*2)
  let fill_phase_ids = new Uint8Array(out_fv_total)
  let shifted_fill = new Uint32Array(out_ft_total)
  let new_ft_starts = new Uint32Array(num_unique + 1)

  let stroke_positions = new Float32Array(out_sv_total*2)
  let stroke_phase_ids = new Uint8Array(out_sv_total)
  let shifted_stroke = new Uint32Array(out_sl_total)
  let new_sl_starts = new Uint32Array(num_unique + 1)

  let fv_cur = 0
  let ft_cur = 0
  let sv_cur = 0
  let sl_cur = 0

  for (let t = 0; t < num_unique; t++) {
    let rf = ref_fill_tiles[t]
    let fvc = rf.positions.length >>> 1
    let f_base = fv_cur
    if (fvc > 0) {
      fill_positions.set(rf.positions, f_base*2)
      fill_phase_ids.set(rf.phase_ids, f_base)
      fv_cur += fvc
    }
    new_ft_starts[t] = ft_cur
    for (let i = 0; i < rf.indices.length; i++)
      shifted_fill[ft_cur++] = rf.indices[i] + f_base

    let rs = ref_stroke_tiles[t]
    let svc = rs.positions.length >>> 1
    let s_base = sv_cur
    if (svc > 0) {
      stroke_positions.set(rs.positions, s_base*2)
      stroke_phase_ids.set(rs.phase_ids, s_base)
      sv_cur += svc
    }
    new_sl_starts[t] = sl_cur
    for (let i = 0; i < rs.indices.length; i++)
      shifted_stroke[sl_cur++] = rs.indices[i] + s_base
  }
  new_ft_starts[num_unique] = ft_cur
  new_sl_starts[num_unique] = sl_cur

  //Pack static + dynamic unique tiles into ONE unified GPU index buffer with per-frame multi-draw spans
  let fill_spans = buildUnifiedTimelineSpans({
    frame_ref_starts,
    frame_tile_refs,
    num_frames,
    num_unique_tiles: num_unique,
    shifted_indices: shifted_fill,
    tile_idx_starts: new_ft_starts,
    vert_count: out_fv_total,
  })
  let stroke_spans = buildUnifiedTimelineSpans({
    frame_ref_starts,
    frame_tile_refs,
    num_frames,
    num_unique_tiles: num_unique,
    shifted_indices: shifted_stroke,
    tile_idx_starts: new_sl_starts,
    vert_count: out_sv_total,
  })

  //Return statement
  return {
    fill_indices: fill_spans.pool_indices,
    fill_phase_ids,
    fill_positions,
    fill_vert_count: out_fv_total,
    frame_fill_counts: fill_spans.frame_counts,
    frame_fill_offsets: fill_spans.frame_offsets,
    frame_stroke_counts: stroke_spans.frame_counts,
    frame_stroke_offsets: stroke_spans.frame_offsets,
    frame_years,
    lod_idx,
    num_frames,
    stroke_indices: stroke_spans.pool_indices,
    stroke_phase_ids,
    stroke_positions,
    stroke_vert_count: out_sv_total,
  }
}


let worker_self: any = self

worker_self.onmessage = async (arg0_ev: MessageEvent<HollingerWorkerRequest>) => {
  let msg = arg0_ev.data
  if (!msg)
    return

  if (msg.type === 'cancel') {
    let ctrl = in_flight_controllers.get(msg.request_id)
    if (ctrl) {
      ctrl.abort()
      in_flight_controllers.delete(msg.request_id)
    }
    return
  }

  let req_id = msg.request_id
  let controller = new AbortController()
  in_flight_controllers.set(req_id, controller)

  try {
    let resp = await fetch(msg.url, { signal: controller.signal })
    if (!resp.ok)
      throw new Error(`HTTP ${resp.status}`)
    let ab = await resp.arrayBuffer()
    if (controller.signal.aborted)
      return

    let globe_step = msg.globe_sub_deg || 5

    if (msg.type === 'fetch_frame') {
      let mesh = parseDvhvPacket(ab)
      let fill_positions = mesh.fill_positions
      let fill_phase_ids = mesh.fill_phase_ids
      let fill_indices_u32 = mesh.fill_indices as Uint32Array
      let stroke_positions = mesh.stroke_positions
      let stroke_phase_ids = mesh.stroke_phase_ids
      let stroke_indices_u32 = mesh.stroke_indices as Uint32Array

      if (msg.projection === 'EqualEarth') {
        projectEqualEarthInPlace(fill_positions)
        projectEqualEarthInPlace(stroke_positions)
      } else if (msg.projection === 'Globe') {
        let rf = refineFillTrianglesForGlobe(fill_positions, fill_phase_ids, fill_indices_u32, globe_step)
        fill_positions = rf.positions
        fill_phase_ids = rf.phase_ids
        fill_indices_u32 = rf.indices
        let rs = refineStrokeLinesForGlobe(stroke_positions, stroke_phase_ids, stroke_indices_u32, globe_step)
        stroke_positions = rs.positions
        stroke_phase_ids = rs.phase_ids
        stroke_indices_u32 = rs.indices
      }

      //Compact to Uint16 whenever vertex count <= 65535 (2x smaller GPU index upload & VRAM!)
      let fill_indices = compactIndexArray(fill_indices_u32, fill_positions.length >>> 1)
      let stroke_indices = compactIndexArray(stroke_indices_u32, stroke_positions.length >>> 1)

      let transfers: ArrayBuffer[] = [
        fill_positions.buffer as ArrayBuffer,
        fill_phase_ids.buffer as ArrayBuffer,
        fill_indices.buffer as ArrayBuffer,
        stroke_positions.buffer as ArrayBuffer,
        stroke_phase_ids.buffer as ArrayBuffer,
        stroke_indices.buffer as ArrayBuffer,
      ]
      worker_self.postMessage(
        {
          fill_indices,
          fill_phase_ids,
          fill_positions,
          lod_idx: mesh.lod_idx,
          ok: true,
          request_id: req_id,
          snap_year: mesh.snap_year,
          stroke_indices,
          stroke_phase_ids,
          stroke_positions,
          type: 'frame_result',
        },
        transfers
      )
    } else if (msg.type === 'fetch_timeline') {
      let pool = msg.projection === 'Globe'
        ? parseDvhtTimelineForGlobe(ab, globe_step)
        : parseDvhtTimelinePacket(ab)

      if (msg.projection === 'EqualEarth') {
        projectEqualEarthInPlace(pool.fill_positions)
        projectEqualEarthInPlace(pool.stroke_positions)
      }

      let transfers: ArrayBuffer[] = [
        pool.fill_positions.buffer as ArrayBuffer,
        pool.fill_phase_ids.buffer as ArrayBuffer,
        pool.fill_indices.buffer as ArrayBuffer,
        pool.stroke_positions.buffer as ArrayBuffer,
        pool.stroke_phase_ids.buffer as ArrayBuffer,
        pool.stroke_indices.buffer as ArrayBuffer,
        pool.frame_years.buffer as ArrayBuffer,
      ]
      for (let i = 0; i < pool.frame_fill_counts.length; i++) {
        transfers.push(pool.frame_fill_counts[i].buffer as ArrayBuffer)
        transfers.push(pool.frame_fill_offsets[i].buffer as ArrayBuffer)
        transfers.push(pool.frame_stroke_counts[i].buffer as ArrayBuffer)
        transfers.push(pool.frame_stroke_offsets[i].buffer as ArrayBuffer)
      }

      worker_self.postMessage(
        {
          fill_indices: pool.fill_indices,
          fill_phase_ids: pool.fill_phase_ids,
          fill_positions: pool.fill_positions,
          frame_fill_counts: pool.frame_fill_counts,
          frame_fill_offsets: pool.frame_fill_offsets,
          frame_stroke_counts: pool.frame_stroke_counts,
          frame_stroke_offsets: pool.frame_stroke_offsets,
          frame_years: pool.frame_years,
          lod_idx: pool.lod_idx,
          ok: true,
          request_id: req_id,
          stroke_indices: pool.stroke_indices,
          stroke_phase_ids: pool.stroke_phase_ids,
          stroke_positions: pool.stroke_positions,
          type: 'timeline_result',
        },
        transfers
      )
    }
  } catch (arg0_err: any) {
    if (arg0_err?.name === 'AbortError' || controller.signal.aborted)
      return
    worker_self.postMessage({
      error: arg0_err?.message || String(arg0_err),
      ok: false,
      request_id: req_id,
      type: 'error',
    })
  } finally {
    in_flight_controllers.delete(req_id)
  }
}
