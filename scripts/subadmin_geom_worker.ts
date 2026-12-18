import { parentPort } from 'worker_threads'
import earcutRaw from 'earcut'
import { DVSB_DELTA_SCALE } from '../core/framework/atlas/dvsb_format.ts'
import {
  computeRingSignedArea,
  sanitizePolygonCoordinatesMulti,
  sanitizePolygonGeometry,
} from '../core/framework/geopng/polygon_sanitizer.ts'
import { computeGeometryBBox, cullAndSimplifyGeometry } from '../core/server/atlas_geometry_utils.ts'

let runEarcut: (arg0_data: number[] | ArrayLike<number>, arg1_holes?: number[] | null, arg2_dim?: number) => number[] =
  (earcutRaw as any)?.default || (earcutRaw as any)

let EMPTY_F32 = new Float32Array(0)
let EMPTY_U32 = new Uint32Array(0)
let INV_DELTA_SCALE = 1/DVSB_DELTA_SCALE
let KEY_Y_STRIDE = 20000000
let KEY_X_BIAS = 10000000
let KEY_Y_BIAS = 5000000

export interface WorkerFlatLod {
  bbox: [number, number, number, number]
  fill_poly_vert_counts: Uint32Array
  fill_verts: Float32Array
  hilbert: number
  poly_ring_counts: Uint32Array
  ring_vert_counts: Uint32Array
  tri_indices: Uint32Array
  verts: Float32Array
}

export interface GeomWorkerJob {
  geoms: any[]
  globe_subdivision_deg?: number
  job_id: number
  pretriangulate?: boolean
  skerry_lods: [number, number, number, number]
  tol_lods: [number, number, number, number]
}


/**
 * Splits a convex 2D polygon `[x0, y0, x1, y1, ...]` by an axis-aligned line `coord[arg1_axis] = arg2_val`,
 * returning `[low_fragment, high_fragment]` (either `null` when empty or degenerate).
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
      if (cur_d < -1e-11)
        has_strict_low = true
    }
    if (cur_d >= 0) {
      high.push(cur_x, cur_y)
      if (cur_d > 1e-11)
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
 * Evaluates triangle winding and area accuracy against a polygon's signed area.
 *
 * @param {number[]} arg0_flat
 * @param {number[]} arg1_tris
 * @param {number} arg2_expected_area
 *
 * @returns {{ abs_area: number; neg_tris: number; ok: boolean; signed_area: number }}
 */
function evaluateTriangulation (
  arg0_flat: number[],
  arg1_tris: number[],
  arg2_expected_area: number
): { abs_area: number; neg_tris: number; ok: boolean; signed_area: number } {
  //Convert from parameters
  let expected_area = arg2_expected_area
  let flat = arg0_flat
  let tris = arg1_tris

  //Declare local instance variables
  let abs_area = 0
  let err_tol = Math.max(1e-3, Math.abs(expected_area)*1e-3)
  let neg_tris = 0
  let signed_area = 0

  //Function body
  for (let i = 0; i < tris.length; i += 3) {
    let i0 = tris[i]*2
    let i1 = tris[i + 1]*2
    let i2 = tris[i + 2]*2
    let a = 0.5*((flat[i1] - flat[i0])*(flat[i2 + 1] - flat[i0 + 1]) - (flat[i2] - flat[i0])*(flat[i1 + 1] - flat[i0 + 1]))
    signed_area += a
    abs_area += Math.abs(a)
    if (a < -1e-8)
      neg_tris++
  }

  let ok = (
    tris.length >= 3 &&
    neg_tris === 0 &&
    Math.abs(signed_area - expected_area) <= err_tol &&
    Math.abs(abs_area - expected_area) <= err_tol
  )

  //Return statement
  return { abs_area, neg_tris, ok, signed_area }
}


/**
 * Flattens a sanitised Polygon/MultiPolygon into quantized Float32 vertices + typed ring/polygon counts,
 * optionally culling sub-pixel secondary islands/holes while always preserving each entity's largest ring,
 * and optionally generating pre-triangulated fill buffers.
 *
 * @param {any} arg0_geom
 * @param {number} arg1_skerry_tol_deg
 * @param {[number, number, number, number]} [arg2_fallback_bbox]
 * @param {boolean} [arg3_pretriangulate]
 * @param {number} [arg4_globe_sub_deg=10]
 *
 * @returns {WorkerFlatLod}
 */
export function flattenSimplifiedGeometry (
  arg0_geom: any,
  arg1_skerry_tol_deg: number,
  arg2_fallback_bbox?: [number, number, number, number],
  arg3_pretriangulate?: boolean,
  arg4_globe_sub_deg: number = 10
): WorkerFlatLod {
  //Convert from parameters
  let fallback_bbox = arg2_fallback_bbox
  let g = arg0_geom
  let globe_sub_deg = arg4_globe_sub_deg
  let pretriangulate = arg3_pretriangulate
  let tol = arg1_skerry_tol_deg

  //Declare local instance variables
  let best_poly_idx = 0
  let best_span = -1
  let g_max_x = -180
  let g_max_y = -90
  let g_min_x = 180
  let g_min_y = 90
  let kept_polys: any[] = []
  let kept_rings_nested: number[][][][] = []
  let poly_ring_counts: number[] = []
  let polys_raw: any[] = g?.type === 'Polygon' ? [g.coordinates] : (g?.type === 'MultiPolygon' ? g.coordinates : [])
  let poly_spans: number[] = new Array(polys_raw.length)
  let ring_vert_counts: number[] = []
  let total_verts = 0

  //Function body
  for (let p = 0; p < polys_raw.length; p++) {
    let outer = polys_raw[p]?.[0]
    let p_min_x = 180
    let p_min_y = 90
    let p_max_x = -180
    let p_max_y = -90
    if (Array.isArray(outer)) {
      for (let v = 0; v < outer.length; v++) {
        let px = outer[v][0]
        let py = outer[v][1]
        if (px < p_min_x) p_min_x = px
        if (px > p_max_x) p_max_x = px
        if (py < p_min_y) p_min_y = py
        if (py > p_max_y) p_max_y = py
      }
    }
    let span = Math.max(p_max_x - p_min_x, p_max_y - p_min_y)
    poly_spans[p] = span
    if (span > best_span) {
      best_span = span
      best_poly_idx = p
    }
    if (p_min_x < g_min_x) g_min_x = p_min_x
    if (p_min_y < g_min_y) g_min_y = p_min_y
    if (p_max_x > g_max_x) g_max_x = p_max_x
    if (p_max_y > g_max_y) g_max_y = p_max_y
  }

  for (let p = 0; p < polys_raw.length; p++) {
    if (tol > 0 && p !== best_poly_idx && poly_spans[p] < tol)
      continue
    kept_polys.push(polys_raw[p])
  }
  if (kept_polys.length === 0 && polys_raw.length > 0)
    kept_polys.push(polys_raw[best_poly_idx])

  for (let p = 0; p < kept_polys.length; p++) {
    let poly = kept_polys[p]
    let poly_out_rings: number[][][] = []
    let had_quant_change = false
    for (let r = 0; r < poly.length; r++) {
      let ring = poly[r]
      if (!Array.isArray(ring) || ring.length < 3)
        continue
      if (r > 0 && tol > 0) {
        let r_min_x = 180
        let r_min_y = 90
        let r_max_x = -180
        let r_max_y = -90
        for (let v = 0; v < ring.length; v++) {
          let px = ring[v][0]
          let py = ring[v][1]
          if (px < r_min_x) r_min_x = px
          if (px > r_max_x) r_max_x = px
          if (py < r_min_y) r_min_y = py
          if (py > r_max_y) r_max_y = py
        }
        if (Math.max(r_max_x - r_min_x, r_max_y - r_min_y) < tol)
          continue
      }
      let q_ring: number[][] = new Array(ring.length)
      for (let v = 0; v < ring.length; v++) {
        let rx = ring[v][0]
        let ry = ring[v][1]
        let qx = quantizeDeltaCoord(rx)
        let qy = quantizeDeltaCoord(ry)
        if (qx !== rx || qy !== ry)
          had_quant_change = true
        q_ring[v] = [qx, qy]
      }
      poly_out_rings.push(q_ring)
    }

    if (poly_out_rings.length === 0)
      continue

    if (had_quant_change) {
      let clean_multi = sanitizePolygonCoordinatesMulti(poly_out_rings)
      for (let x = 0; x < clean_multi.length; x++) {
        let clean_poly = clean_multi[x]
        let final_rings: number[][][] = []
        for (let r = 0; r < clean_poly.length; r++) {
          let ring = clean_poly[r]
          if (ring.length < 4)
            continue
          final_rings.push(ring)
          ring_vert_counts.push(ring.length)
          total_verts += ring.length
        }
        if (final_rings.length > 0) {
          poly_ring_counts.push(final_rings.length)
          kept_rings_nested.push(final_rings)
        }
      }
    } else {
      for (let r = 0; r < poly_out_rings.length; r++) {
        ring_vert_counts.push(poly_out_rings[r].length)
        total_verts += poly_out_rings[r].length
      }
      poly_ring_counts.push(poly_out_rings.length)
      kept_rings_nested.push(poly_out_rings)
    }
  }

  //Fallback if quantization collapsed every polygon of a microscopic feature
  if (kept_rings_nested.length === 0 && polys_raw.length > 0 && Array.isArray(polys_raw[best_poly_idx]?.[0])) {
    let fallback_outer = polys_raw[best_poly_idx][0]
    if (fallback_outer.length >= 3) {
      poly_ring_counts.push(1)
      ring_vert_counts.push(fallback_outer.length)
      total_verts += fallback_outer.length
      kept_rings_nested.push([fallback_outer])
    }
  }

  let verts = new Float32Array(total_verts*2)
  let off = 0
  for (let p = 0; p < kept_rings_nested.length; p++) {
    let rings = kept_rings_nested[p]
    for (let r = 0; r < rings.length; r++) {
      let ring = rings[r]
      for (let v = 0; v < ring.length; v++) {
        verts[off++] = ring[v][0]
        verts[off++] = ring[v][1]
      }
    }
  }

  let pretri = pretriangulate
    ? pretriangulatePolygons(kept_rings_nested, globe_sub_deg)
    : { fill_poly_vert_counts: EMPTY_U32, fill_verts: EMPTY_F32, tri_indices: EMPTY_U32 }

  let final_bbox: [number, number, number, number] = (g_min_x <= g_max_x && g_min_y <= g_max_y)
    ? [g_min_x, g_min_y, g_max_x, g_max_y]
    : (fallback_bbox || [-180, -90, 180, 90])
  let cx = ((final_bbox[0] + final_bbox[2])*0.5 + 180)/360
  let cy = ((final_bbox[1] + final_bbox[3])*0.5 + 90)/180

  //Return statement
  return {
    bbox: final_bbox,
    fill_poly_vert_counts: pretri.fill_poly_vert_counts,
    fill_verts: pretri.fill_verts,
    hilbert: hilbertIndex2D(cx, cy),
    poly_ring_counts: new Uint32Array(poly_ring_counts),
    ring_vert_counts: new Uint32Array(ring_vert_counts),
    tri_indices: pretri.tri_indices,
    verts,
  }
}


/**
 * Computes 16-bit Hilbert curve index for normalised `[0, 1] x [0, 1]` coordinates.
 *
 * @param {number} arg0_nx
 * @param {number} arg1_ny
 *
 * @returns {number}
 */
function hilbertIndex2D (arg0_nx: number, arg1_ny: number): number {
  //Convert from parameters
  let n = 65536
  let x = Math.max(0, Math.min(n - 1, Math.floor(arg0_nx*n)))
  let y = Math.max(0, Math.min(n - 1, Math.floor(arg1_ny*n)))

  //Declare local instance variables
  let d = 0
  let rx = 0
  let ry = 0

  //Function body
  for (let s = n >> 1; s > 0; s >>= 1) {
    rx = (x & s) > 0 ? 1 : 0
    ry = (y & s) > 0 ? 1 : 0
    d += s*s*((3*rx) ^ ry)
    if (ry === 0) {
      if (rx === 1) {
        x = n - 1 - x
        y = n - 1 - y
      }
      let tmp = x
      x = y
      y = tmp
    }
  }

  //Return statement
  return d
}


/**
 * Builds packed flat coordinates, hole vertex offsets, and total signed area for open polygon rings.
 *
 * @param {number[][][]} arg0_rings
 *
 * @returns {{ flat: number[]; hole_verts: number[]; poly_area: number }}
 */
function packOpenRingsForEarcut (arg0_rings: number[][][]): { flat: number[]; hole_verts: number[]; poly_area: number } {
  //Convert from parameters
  let rings = arg0_rings

  //Declare local instance variables
  let flat: number[] = []
  let hole_verts: number[] = []
  let poly_area = 0

  //Function body
  for (let r = 0; r < rings.length; r++) {
    let ring = rings[r]
    if (r > 0)
      hole_verts.push(flat.length >>> 1)
    poly_area += computeRingSignedArea(ring)

    let v_end = ring.length
    if (v_end >= 2 && ring[0][0] === ring[v_end - 1][0] && ring[0][1] === ring[v_end - 1][1])
      v_end -= 1

    for (let v = 0; v < v_end; v++)
      flat.push(ring[v][0], ring[v][1])
  }

  //Return statement
  return { flat, hole_verts, poly_area }
}


/**
 * Pre-triangulates kept simple polygon rings via validated `earcut`, then subdivides only triangles
 * crossing `arg1_globe_sub_deg` grid boundaries using exact convex triangle clipping (avoiding
 * Sutherland-Hodgman concave bridge and hole-clipping defects completely).
 *
 * @param {number[][][][]} arg0_polys
 * @param {number} arg1_globe_sub_deg
 *
 * @returns {{ fill_poly_vert_counts: Uint32Array; fill_verts: Float32Array; tri_indices: Uint32Array }}
 */
function pretriangulatePolygons (
  arg0_polys: number[][][][],
  arg1_globe_sub_deg: number
): {
  fill_poly_vert_counts: Uint32Array
  fill_verts: Float32Array
  tri_indices: Uint32Array
} {
  //Convert from parameters
  let polys = arg0_polys
  let sub_deg = arg1_globe_sub_deg

  //Declare local instance variables
  let fill_coords: number[] = []
  let fill_poly_counts: number[] = []
  let tri_out: number[] = []
  let v_base = 0

  //Function body
  for (let p = 0; p < polys.length; p++) {
    let rings = polys[p]
    if (!rings || rings.length === 0)
      continue

    let tri_res = triangulatePolygonValidated(rings)
    if (!tri_res || tri_res.tris.length < 3)
      continue

    let flat = tri_res.flat
    let tris = tri_res.tris
    let base_vc = flat.length >>> 1

    let p_min_x = 180
    let p_max_x = -180
    let p_min_y = 90
    let p_max_y = -90
    for (let v = 0; v < base_vc; v++) {
      let px = flat[v*2]
      let py = flat[v*2 + 1]
      if (px < p_min_x) p_min_x = px
      if (px > p_max_x) p_max_x = px
      if (py < p_min_y) p_min_y = py
      if (py > p_max_y) p_max_y = py
    }

    let span = Math.max(p_max_x - p_min_x, p_max_y - p_min_y)
    let needs_grid_sub = sub_deg > 0 && span > sub_deg && (p_max_x - p_min_x) < 355

    if (!needs_grid_sub) {
      let local_tris: number[] = []
      for (let t = 0; t < tris.length; t += 3) {
        let i0 = tris[t]
        let i1 = tris[t + 1]
        let i2 = tris[t + 2]
        let ax = flat[i0*2]
        let ay = flat[i0*2 + 1]
        let bx = flat[i1*2]
        let by = flat[i1*2 + 1]
        let cx = flat[i2*2]
        let cy = flat[i2*2 + 1]
        let cross = (bx - ax)*(cy - ay) - (cx - ax)*(by - ay)
        if (Math.abs(cross) < 1e-13)
          continue
        if (cross < 0)
          local_tris.push(i0 + v_base, i2 + v_base, i1 + v_base)
        else
          local_tris.push(i0 + v_base, i1 + v_base, i2 + v_base)
      }
      if (local_tris.length < 3)
        continue

      fill_poly_counts.push(base_vc)
      for (let i = 0; i < flat.length; i++)
        fill_coords.push(flat[i])
      for (let i = 0; i < local_tris.length; i++)
        tri_out.push(local_tris[i])
      v_base += base_vc
      continue
    }

    //Subdivide any triangle crossing a grid meridian/parallel via exact convex clipping
    let poly_coords: number[] = flat.slice()
    let poly_tris: number[] = []
    let vert_cache = new Map<number, number>()
    for (let v = 0; v < base_vc; v++) {
      let qx = Math.round(poly_coords[v*2]*DVSB_DELTA_SCALE)
      let qy = Math.round(poly_coords[v*2 + 1]*DVSB_DELTA_SCALE)
      let key = (qx + KEY_X_BIAS)*KEY_Y_STRIDE + (qy + KEY_Y_BIAS)
      if (!vert_cache.has(key))
        vert_cache.set(key, v)
    }

    let getOrAddQuantizedVert = function (arg0_x: number, arg1_y: number): number {
      let qx = Math.round(Math.fround(arg0_x)*DVSB_DELTA_SCALE)
      let qy = Math.round(Math.fround(arg1_y)*DVSB_DELTA_SCALE)
      let key = (qx + KEY_X_BIAS)*KEY_Y_STRIDE + (qy + KEY_Y_BIAS)
      let existing = vert_cache.get(key)
      if (existing !== undefined)
        return existing
      let idx = poly_coords.length >>> 1
      poly_coords.push(Math.fround(qx*INV_DELTA_SCALE), Math.fround(qy*INV_DELTA_SCALE))
      vert_cache.set(key, idx)
      return idx
    }

    for (let t = 0; t < tris.length; t += 3) {
      let i0 = tris[t]
      let i1 = tris[t + 1]
      let i2 = tris[t + 2]
      let ax = flat[i0*2]
      let ay = flat[i0*2 + 1]
      let bx = flat[i1*2]
      let by = flat[i1*2 + 1]
      let cx = flat[i2*2]
      let cy = flat[i2*2 + 1]
      let cross = (bx - ax)*(cy - ay) - (cx - ax)*(by - ay)
      if (Math.abs(cross) < 1e-13)
        continue
      if (cross < 0) {
        let tmp_i = i1; i1 = i2; i2 = tmp_i
        let tmp_x = bx; bx = cx; cx = tmp_x
        let tmp_y = by; by = cy; cy = tmp_y
      }

      let t_min_x = Math.min(ax, bx, cx)
      let t_max_x = Math.max(ax, bx, cx)
      let t_min_y = Math.min(ay, by, cy)
      let t_max_y = Math.max(ay, by, cy)
      let gx0 = Math.floor((t_min_x + 1e-9)/sub_deg)
      let gx1 = Math.floor((t_max_x - 1e-9)/sub_deg)
      let gy0 = Math.floor((t_min_y + 1e-9)/sub_deg)
      let gy1 = Math.floor((t_max_y - 1e-9)/sub_deg)

      if ((gx0 >= gx1 && gy0 >= gy1) || (t_max_x - t_min_x) >= 355) {
        poly_tris.push(i0, i1, i2)
        continue
      }

      let frags: number[][] = [[ax, ay, bx, by, cx, cy]]

      for (let gx = gx0 + 1; gx <= gx1 && frags.length > 0; gx++) {
        let cut_x = gx*sub_deg
        let next_frags: number[][] = []
        for (let f = 0; f < frags.length; f++) {
          let [lo, hi] = clipConvexPolyByAxisLine(frags[f], 0, cut_x)
          if (lo)
            next_frags.push(lo)
          if (hi)
            next_frags.push(hi)
        }
        frags = next_frags
      }

      for (let gy = gy0 + 1; gy <= gy1 && frags.length > 0; gy++) {
        let cut_y = gy*sub_deg
        let next_frags: number[][] = []
        for (let f = 0; f < frags.length; f++) {
          let [lo, hi] = clipConvexPolyByAxisLine(frags[f], 1, cut_y)
          if (lo)
            next_frags.push(lo)
          if (hi)
            next_frags.push(hi)
        }
        frags = next_frags
      }

      for (let f = 0; f < frags.length; f++) {
        let frag = frags[f]
        let f_n = frag.length >>> 1
        let f_idx: number[] = []
        for (let k = 0; k < f_n; k++) {
          let vi = getOrAddQuantizedVert(frag[k*2], frag[k*2 + 1])
          if (f_idx.length === 0 || f_idx[f_idx.length - 1] !== vi)
            f_idx.push(vi)
        }
        if (f_idx.length >= 2 && f_idx[0] === f_idx[f_idx.length - 1])
          f_idx.pop()
        if (f_idx.length < 3)
          continue

        let v0 = f_idx[0]
        let x0 = poly_coords[v0*2]
        let y0 = poly_coords[v0*2 + 1]
        for (let m = 1; m < f_idx.length - 1; m++) {
          let v1 = f_idx[m]
          let v2 = f_idx[m + 1]
          let fc = (poly_coords[v1*2] - x0)*(poly_coords[v2*2 + 1] - y0) - (poly_coords[v2*2] - x0)*(poly_coords[v1*2 + 1] - y0)
          if (Math.abs(fc) < 1e-13)
            continue
          if (fc < 0)
            poly_tris.push(v0, v2, v1)
          else
            poly_tris.push(v0, v1, v2)
        }
      }
    }

    if (poly_tris.length < 3)
      continue

    let out_vc = poly_coords.length >>> 1
    fill_poly_counts.push(out_vc)
    for (let i = 0; i < poly_coords.length; i++)
      fill_coords.push(poly_coords[i])
    for (let i = 0; i < poly_tris.length; i++)
      tri_out.push(poly_tris[i] + v_base)
    v_base += out_vc
  }

  //Return statement
  return {
    fill_poly_vert_counts: new Uint32Array(fill_poly_counts),
    fill_verts: new Float32Array(fill_coords),
    tri_indices: new Uint32Array(tri_out),
  }
}


/**
 * Snaps a coordinate onto the exact Float32 grid decoded from DVSB Int16 delta encoding.
 *
 * @param {number} arg0_val
 *
 * @returns {number}
 */
function quantizeDeltaCoord (arg0_val: number): number {
  //Return statement
  return Math.fround(Math.round(Math.fround(arg0_val)*DVSB_DELTA_SCALE)*INV_DELTA_SCALE)
}


/**
 * Runs `earcut` on a clean polygon and validates signed/absolute triangle area against the ring area;
 * if any degenerate hole breaks bridging, recovers cleanly by filtering holes largest-to-smallest.
 *
 * @param {number[][][]} arg0_rings
 *
 * @returns {{ flat: number[]; tris: number[] } | null}
 */
function triangulatePolygonValidated (arg0_rings: number[][][]): { flat: number[]; tris: number[] } | null {
  //Convert from parameters
  let rings = arg0_rings

  //Declare local instance variables
  let packed = packOpenRingsForEarcut(rings)
  let tris: number[]

  //Guard clauses
  if (packed.flat.length < 6)
    return null

  //Function body
  tris = runEarcut(packed.flat, packed.hole_verts.length > 0 ? packed.hole_verts : undefined, 2)
  if (evaluateTriangulation(packed.flat, tris, packed.poly_area).ok)
    return { flat: packed.flat, tris }

  //Recovery fallback: test exterior alone, then isolate valid holes via divide-and-conquer
  if (rings.length > 1) {
    let ext_packed = packOpenRingsForEarcut([rings[0]])
    let ext_tris = runEarcut(ext_packed.flat, undefined, 2)
    let best_flat = ext_packed.flat
    let best_tris = ext_tris
    let accepted: number[][][] = [rings[0]]

    let sorted_holes = rings.slice(1).sort(
      (arg0_a, arg1_b) => Math.abs(computeRingSignedArea(arg1_b)) - Math.abs(computeRingSignedArea(arg0_a))
    )

    let addValidHoleGroup = (arg0_group: number[][][]): void => {
      if (arg0_group.length === 0)
        return
      let cand_rings = accepted.concat(arg0_group)
      let cand_packed = packOpenRingsForEarcut(cand_rings)
      let cand_tris = runEarcut(cand_packed.flat, cand_packed.hole_verts, 2)
      if (evaluateTriangulation(cand_packed.flat, cand_tris, cand_packed.poly_area).ok) {
        accepted = cand_rings
        best_flat = cand_packed.flat
        best_tris = cand_tris
        return
      }
      if (arg0_group.length === 1)
        return
      let mid = arg0_group.length >>> 1
      addValidHoleGroup(arg0_group.slice(0, mid))
      addValidHoleGroup(arg0_group.slice(mid))
    }

    addValidHoleGroup(sorted_holes)

    if (best_tris && best_tris.length >= 3)
      return { flat: best_flat, tris: best_tris }
  }

  //Return statement
  return tris && tris.length >= 3 ? { flat: packed.flat, tris } : null
}


/**
 * Quantises all coordinates of a Polygon or MultiPolygon geometry onto the DVSB Float32 delta grid.
 *
 * @param {any} arg0_geom
 *
 * @returns {any}
 */
function quantizeGeometryToDeltaGrid (arg0_geom: any): any {
  //Convert from parameters
  let geom = arg0_geom

  //Guard clauses
  if (!geom || !geom.coordinates || !geom.type)
    return geom

  //Function body
  let quantizeRing = (arg0_ring: number[][]): number[][] => {
    let out: number[][] = new Array(arg0_ring.length)
    for (let i = 0; i < arg0_ring.length; i++)
      out[i] = [quantizeDeltaCoord(arg0_ring[i][0]), quantizeDeltaCoord(arg0_ring[i][1])]
    return out
  }

  if (geom.type === 'Polygon') {
    let out_rings: number[][][] = new Array(geom.coordinates.length)
    for (let r = 0; r < geom.coordinates.length; r++)
      out_rings[r] = quantizeRing(geom.coordinates[r])
    return { ...geom, coordinates: out_rings }
  }

  if (geom.type === 'MultiPolygon') {
    let out_polys: number[][][][] = new Array(geom.coordinates.length)
    for (let p = 0; p < geom.coordinates.length; p++) {
      let poly = geom.coordinates[p]
      let out_rings: number[][][] = new Array(poly.length)
      for (let r = 0; r < poly.length; r++)
        out_rings[r] = quantizeRing(poly[r])
      out_polys[p] = out_rings
    }
    return { ...geom, coordinates: out_polys }
  }

  //Return statement
  return geom
}


if (parentPort) {
  parentPort.on('message', (arg0_job: GeomWorkerJob) => {
    let job = arg0_job
    let pretri = Boolean(job.pretriangulate)
    let globe_sub_deg = job.globe_subdivision_deg ?? 10
    let [t0, t1, t2, t3] = job.tol_lods
    let [s0, s1, s2, s3] = job.skerry_lods
    let out: Array<{
      bbox: [number, number, number, number]
      l0: WorkerFlatLod
      l1: WorkerFlatLod
      l2: WorkerFlatLod
      l3: WorkerFlatLod
    }> = new Array(job.geoms.length)
    let transfer_set = new Set<ArrayBuffer>()
    let addPackTransfers = (arg0_p: WorkerFlatLod) => {
      transfer_set.add(arg0_p.poly_ring_counts.buffer)
      transfer_set.add(arg0_p.ring_vert_counts.buffer)
      transfer_set.add(arg0_p.verts.buffer)
      if (pretri) {
        transfer_set.add(arg0_p.fill_poly_vert_counts.buffer)
        transfer_set.add(arg0_p.fill_verts.buffer)
        transfer_set.add(arg0_p.tri_indices.buffer)
      }
    }

    for (let i = 0; i < job.geoms.length; i++) {
      let raw = quantizeGeometryToDeltaGrid(job.geoms[i])
      let san = sanitizePolygonGeometry(raw)
      let bb = computeGeometryBBox(san)
      let g3 = cullAndSimplifyGeometry(san, t3, true)
      let g2 = cullAndSimplifyGeometry(g3, t2, true)
      let g1 = cullAndSimplifyGeometry(g2, t1, true)
      let g0 = cullAndSimplifyGeometry(g1, t0, true)

      let l0 = flattenSimplifiedGeometry(g0, s0, bb, pretri, globe_sub_deg)
      let l1 = flattenSimplifiedGeometry(g1, s1, bb, pretri, globe_sub_deg)
      let l2 = flattenSimplifiedGeometry(g2, s2, bb, pretri, globe_sub_deg)
      let l3 = flattenSimplifiedGeometry(g3, s3, bb, pretri, globe_sub_deg)
      out[i] = { bbox: bb, l0, l1, l2, l3 }

      addPackTransfers(l0)
      addPackTransfers(l1)
      addPackTransfers(l2)
      addPackTransfers(l3)
    }

    parentPort!.postMessage({ job_id: job.job_id, results: out }, Array.from(transfer_set))
  })
}
