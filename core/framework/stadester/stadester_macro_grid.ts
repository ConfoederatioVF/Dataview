import type { CullState } from './stadester_cull_classify.ts'
import {
  CULL_MACRO_COLS,
} from './stadester_cull_classify.ts'
import {
  getGlobeGridCellCentres,
  projectEqualEarthInline,
  type SliceRenderCache,
} from './stadester_layout_accel.ts'
import type { StadesterColumnarSlice } from './stadester_wire_decoder.ts'
import type { ColumnarSpatialGrid } from './stadester_worker_columnar.ts'

export interface SliceMacroGrid {
  cap_ref: Uint8Array
  macro_coords: Float32Array
  macro_ee_box: Float32Array | null
  macro_globe_cxyz: Float32Array | null
  macro_has_cap: Uint8Array
  macro_indices: Uint32Array
  macro_lens: Uint32Array
  macro_max_lat: Float32Array
  macro_max_lon: Float32Array
  macro_min_lat: Float32Array
  macro_min_lon: Float32Array
  macro_offs: Uint32Array
  macro_pops: Float32Array
  macro_pops_u32: Uint32Array
}

let DEG_TO_RAD = Math.PI/180
let MACRO_CELLS = 648
let MACRO_ROWS = 18
let ee_sample_tmp = new Float64Array(2)
let mg_cur = new Uint32Array(648)


/**
 * Computes exact overlap weight in `[0..256]` between two 2D rectangles `[ax0..ax1] x [ay0..ay1]`
 * and `[bx0..bx1] x [by0..by1]`.
 *
 * @returns {number}
 */
function calcMacroOverlapWeight256 (
  arg0_ax0: number,
  arg1_ax1: number,
  arg2_ay0: number,
  arg3_ay1: number,
  arg4_bx0: number,
  arg5_bx1: number,
  arg6_by0: number,
  arg7_by1: number
): number {
  let ox = Math.min(arg1_ax1, arg5_bx1) - Math.max(arg0_ax0, arg4_bx0)
  if (ox <= 0)
    return 0
  let oy = Math.min(arg3_ay1, arg7_by1) - Math.max(arg2_ay0, arg6_by0)
  if (oy <= 0)
    return 0
  let aw = arg1_ax1 - arg0_ax0
  let ah = arg3_ay1 - arg2_ay0
  let frac = (aw > 1e-5 && ah > 1e-5) ? (ox*oy)/(aw*ah) : 0.5
  let w = Math.round(frac*256)
  return w < 0 ? 0 : (w > 256 ? 256 : w)
}


/**
 * Lazily computes Equal Earth bounding boxes `[min_ex, max_ex, min_ey, max_ey]` across all 648 macro cells
 * using 6 boundary samples (corners + top/bottom midpoints) to guarantee conservative enclosure of curved edges.
 *
 * @returns {Float32Array}
 */
function ensureMacroEEBoxes (arg0_mg: SliceMacroGrid): Float32Array {
  let mg = arg0_mg
  if (mg.macro_ee_box)
    return mg.macro_ee_box
  let out = new Float32Array(MACRO_CELLS*4)
  out.fill(NaN)
  for (let mid = 0; mid < MACRO_CELLS; mid++) {
    if (mg.macro_lens[mid] === 0)
      continue
    let lon0 = mg.macro_min_lon[mid]
    let lon1 = mg.macro_max_lon[mid]
    let lat0 = mg.macro_min_lat[mid]
    let lat1 = mg.macro_max_lat[mid]
    let lonm = (lon0 + lon1)*0.5
    let latm = (lat0 + lat1)*0.5
    let mn_x = Infinity
    let mx_x = -Infinity
    let mn_y = Infinity
    let mx_y = -Infinity
    let sample_lons = [lon0, lonm, lon1, lon0, lonm, lon1, lon0, lon1]
    let sample_lats = [lat0, lat0, lat0, lat1, lat1, lat1, latm, latm]
    for (let i = 0; i < 8; i++) {
      projectEqualEarthInline(sample_lons[i], sample_lats[i], ee_sample_tmp, 0)
      let x = ee_sample_tmp[0]
      let y = ee_sample_tmp[1]
      if (x < mn_x)
        mn_x = x
      if (x > mx_x)
        mx_x = x
      if (y < mn_y)
        mn_y = y
      if (y > mx_y)
        mx_y = y
    }
    let off = mid*4
    out[off] = mn_x
    out[off + 1] = mx_x
    out[off + 2] = mn_y
    out[off + 3] = mx_y
  }
  mg.macro_ee_box = out
  return out
}


/**
 * Lazily computes 4 unit-sphere corner vectors (12 floats) per non-empty `10°x10°` macro cell for Globe culling.
 *
 * @returns {Float32Array}
 */
function ensureMacroGlobeCorners (arg0_mg: SliceMacroGrid): Float32Array {
  let mg = arg0_mg
  if (mg.macro_globe_cxyz)
    return mg.macro_globe_cxyz
  let out = new Float32Array(MACRO_CELLS*12)
  out.fill(NaN)
  for (let mid = 0; mid < MACRO_CELLS; mid++) {
    if (mg.macro_lens[mid] === 0)
      continue
    let lam0 = mg.macro_min_lon[mid]*DEG_TO_RAD
    let lam1 = mg.macro_max_lon[mid]*DEG_TO_RAD
    let phi0 = mg.macro_min_lat[mid]*DEG_TO_RAD
    let phi1 = mg.macro_max_lat[mid]*DEG_TO_RAD
    let sl0 = Math.sin(lam0)
    let cl0 = Math.cos(lam0)
    let sl1 = Math.sin(lam1)
    let cl1 = Math.cos(lam1)
    let cp0 = Math.cos(phi0)
    let sp0 = Math.sin(phi0)
    let cp1 = Math.cos(phi1)
    let sp1 = Math.sin(phi1)
    let off = mid*12
    out[off] = sl0*cp0
    out[off + 1] = -cl0*cp0
    out[off + 2] = sp0
    out[off + 3] = sl0*cp1
    out[off + 4] = -cl0*cp1
    out[off + 5] = sp1
    out[off + 6] = sl1*cp0
    out[off + 7] = -cl1*cp0
    out[off + 8] = sp0
    out[off + 9] = sl1*cp1
    out[off + 10] = -cl1*cp1
    out[off + 11] = sp1
  }
  mg.macro_globe_cxyz = out
  return out
}


/**
 * Builds or returns the cached `10°x10°` macro spatial grid (648 cells) sorted `(is_cap desc, pop desc, idx asc)`
 * per cell. When `arg2_grid.is_non_cap_desc` holds, builds in two linear passes with ZERO sorting (~2.5ms for 315k rows).
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {SliceRenderCache} arg1_cache
 * @param {ColumnarSpatialGrid} arg2_grid
 * @param {Uint8Array} arg3_is_cap
 *
 * @returns {SliceMacroGrid}
 */
export function ensureSliceMacroGrid (
  arg0_slice: StadesterColumnarSlice,
  arg1_cache: SliceRenderCache,
  arg2_grid: ColumnarSpatialGrid,
  arg3_is_cap: Uint8Array
): SliceMacroGrid {
  let cache = arg1_cache
  let is_cap = arg3_is_cap
  if (cache.macro_grid && cache.macro_grid.cap_ref === is_cap)
    return cache.macro_grid

  let grid = arg2_grid
  let slice = arg0_slice
  let coords = slice.coords
  let pops = slice.pops
  let n = slice.count

  let macro_lens = new Uint32Array(grid.macro_counts)
  let macro_offs = new Uint32Array(MACRO_CELLS)
  let macro_has_cap = new Uint8Array(MACRO_CELLS)
  let macro_min_lat = new Float32Array(MACRO_CELLS)
  let macro_max_lat = new Float32Array(MACRO_CELLS)
  let macro_min_lon = new Float32Array(MACRO_CELLS)
  let macro_max_lon = new Float32Array(MACRO_CELLS)
  macro_min_lat.fill(Infinity)
  macro_max_lat.fill(-Infinity)
  macro_min_lon.fill(Infinity)
  macro_max_lon.fill(-Infinity)

  let total = 0
  for (let m = 0; m < MACRO_CELLS; m++) {
    macro_offs[m] = total
    mg_cur[m] = total
    total += macro_lens[m]
  }

  let macro_indices = new Uint32Array(total)
  let macro_coords = new Float32Array(total*2)
  let macro_pops = new Float32Array(total)

  if (grid.is_non_cap_desc) {
    //Capitals first (already globally sorted pop desc)
    let caps = grid.cap_indices
    for (let i = 0; i < caps.length; i++) {
      let s_idx = caps[i]
      let lat = coords[s_idx*2]
      let lon = coords[s_idx*2 + 1]
      let mx = Math.max(0, Math.min(35, Math.floor((lon + 180)*0.1)))
      let my = Math.max(0, Math.min(17, Math.floor((lat + 90)*0.1)))
      let mid = my*CULL_MACRO_COLS + mx
      let dst = mg_cur[mid]++
      macro_indices[dst] = s_idx
      macro_coords[dst*2] = lat
      macro_coords[dst*2 + 1] = lon
      macro_pops[dst] = pops[s_idx]
      macro_has_cap[mid] = 1
      if (lat < macro_min_lat[mid])
        macro_min_lat[mid] = lat
      if (lat > macro_max_lat[mid])
        macro_max_lat[mid] = lat
      if (lon < macro_min_lon[mid])
        macro_min_lon[mid] = lon
      if (lon > macro_max_lon[mid])
        macro_max_lon[mid] = lon
    }
    //Non-capitals in global descending population order
    for (let i = 0; i < n; i++) {
      if (is_cap[i] === 1)
        continue
      let lat = coords[i*2]
      let lon = coords[i*2 + 1]
      let pop = pops[i]
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
        continue
      let mx = Math.max(0, Math.min(35, Math.floor((lon + 180)*0.1)))
      let my = Math.max(0, Math.min(17, Math.floor((lat + 90)*0.1)))
      let mid = my*CULL_MACRO_COLS + mx
      let dst = mg_cur[mid]++
      macro_indices[dst] = i
      macro_coords[dst*2] = lat
      macro_coords[dst*2 + 1] = lon
      macro_pops[dst] = pop
      if (lat < macro_min_lat[mid])
        macro_min_lat[mid] = lat
      if (lat > macro_max_lat[mid])
        macro_max_lat[mid] = lat
      if (lon < macro_min_lon[mid])
        macro_min_lon[mid] = lon
      if (lon > macro_max_lon[mid])
        macro_max_lon[mid] = lon
    }
  } else {
    //Fallback: populate from fine grid and sort each non-empty macro bucket
    let gi = grid.grid_indices
    let g_coords = grid.grid_coords
    let g_pops = grid.grid_pops
    for (let i = 0; i < gi.length; i++) {
      let s_idx = gi[i]
      let lat = g_coords[i*2]
      let lon = g_coords[i*2 + 1]
      let mx = Math.max(0, Math.min(35, Math.floor((lon + 180)*0.1)))
      let my = Math.max(0, Math.min(17, Math.floor((lat + 90)*0.1)))
      let mid = my*CULL_MACRO_COLS + mx
      let dst = mg_cur[mid]++
      macro_indices[dst] = s_idx
      if (is_cap[s_idx] === 1)
        macro_has_cap[mid] = 1
      if (lat < macro_min_lat[mid])
        macro_min_lat[mid] = lat
      if (lat > macro_max_lat[mid])
        macro_max_lat[mid] = lat
      if (lon < macro_min_lon[mid])
        macro_min_lon[mid] = lon
      if (lon > macro_max_lon[mid])
        macro_max_lon[mid] = lon
    }
    for (let mid = 0; mid < MACRO_CELLS; mid++) {
      let ml = macro_lens[mid]
      if (ml === 0)
        continue
      let mo = macro_offs[mid]
      let sub = macro_indices.subarray(mo, mo + ml)
      if (ml > 1) {
        sub.sort((arg0_a, arg1_b) => {
          let ca = is_cap[arg0_a]
          let cb = is_cap[arg1_b]
          if (ca !== cb)
            return cb - ca
          let pd = pops[arg1_b] - pops[arg0_a]
          return pd !== 0 ? pd : (arg0_a - arg1_b)
        })
      }
      for (let k = mo, ke = mo + ml; k < ke; k++) {
        let s_idx = macro_indices[k]
        macro_coords[k*2] = coords[s_idx*2]
        macro_coords[k*2 + 1] = coords[s_idx*2 + 1]
        macro_pops[k] = pops[s_idx]
      }
    }
  }

  let mg: SliceMacroGrid = {
    cap_ref: is_cap,
    macro_coords,
    macro_ee_box: null,
    macro_globe_cxyz: null,
    macro_has_cap,
    macro_indices,
    macro_lens,
    macro_max_lat,
    macro_max_lon,
    macro_min_lat,
    macro_min_lon,
    macro_offs,
    macro_pops,
    macro_pops_u32: new Uint32Array(macro_pops.buffer, macro_pops.byteOffset, macro_pops.length),
  }
  cache.macro_grid = mg
  return mg
}


/**
 * Collects and classifies active `10°x10°` macro cells intersecting the viewport into `arg2_out_mid`,
 * `arg3_out_cls` (`1` = boundary, `2` = strictly interior), and `arg4_out_w` (`[0..256]` overlap weight).
 *
 * @returns {{ cell_count: number; interior_pts: number; total_cand_pts: number }}
 */
export function collectActiveMacroCells (
  arg0_st: CullState,
  arg1_mg: SliceMacroGrid,
  arg2_out_mid: Int32Array,
  arg3_out_cls: Uint8Array,
  arg4_out_w: Uint16Array,
  arg5_min_my: number,
  arg6_max_my: number,
  arg7_mx0_min: number,
  arg8_mx0_max: number,
  arg9_mx1_min: number,
  arg10_mx1_max: number
): { cell_count: number; interior_pts: number; total_cand_pts: number } {
  let mg = arg1_mg
  let out_cls = arg3_out_cls
  let out_mid = arg2_out_mid
  let out_w = arg4_out_w
  let st = arg0_st

  let bs = st.bs
  let bn = st.bn
  let bw = st.bw
  let be = st.be
  let b_wrap = st.b_wrap
  let es = st.es
  let en = st.en
  let ew = st.ew
  let ee = st.ee
  let e_wrap = st.e_wrap
  let lens = mg.macro_lens
  let min_lat = mg.macro_min_lat
  let max_lat = mg.macro_max_lat
  let min_lon = mg.macro_min_lon
  let max_lon = mg.macro_max_lon
  let range_count = arg9_mx1_min <= arg10_mx1_max ? 2 : 1
  let cell_count = 0
  let interior_pts = 0
  let total_cand_pts = 0

  let ee_boxes = st.is_equal_earth ? ensureMacroEEBoxes(mg) : null
  let globe_c = (st.is_globe && st.has_globe_mat) ? ensureMacroGlobeCorners(mg) : null
  let m_xyz = (st.is_globe && st.cam_len > 0.001) ? getGlobeGridCellCentres().macro_xyz : null
  let ee_pad = Math.max(12, st.scale*0.08)

  let min_my = Math.max(0, arg5_min_my)
  let max_my = Math.min(MACRO_ROWS - 1, arg6_max_my)

  for (let my = min_my; my <= max_my; my++) {
    let row_off = my*CULL_MACRO_COLS
    for (let r = 0; r < range_count; r++) {
      let mx0 = r === 0 ? arg7_mx0_min : arg9_mx1_min
      let mx1 = r === 0 ? arg8_mx0_max : arg10_mx1_max
      for (let mx = mx0; mx <= mx1; mx++) {
        let mid = row_off + mx
        let ml = lens[mid]
        if (ml === 0)
          continue
        let lat0 = min_lat[mid]
        let lat1 = max_lat[mid]
        let lon0 = min_lon[mid]
        let lon1 = max_lon[mid]

        if (st.is_flat_merc) {
          if (lat1 < bs || lat0 > bn)
            continue
          if (!b_wrap && (lon1 < bw || lon0 > be))
            continue
          let lat_in = lat0 >= es && lat1 <= en
          let lon_in = !e_wrap ? (lon0 >= ew && lon1 <= ee) : (lon0 >= ew || lon1 <= ee)
          if (lat_in && lon_in) {
            out_mid[cell_count] = mid
            out_cls[cell_count] = 2
            out_w[cell_count] = 256
            cell_count++
            total_cand_pts += ml
            interior_pts += ml
          } else {
            out_mid[cell_count] = mid
            out_cls[cell_count] = 1
            out_w[cell_count] = !e_wrap ? calcMacroOverlapWeight256(lon0, lon1, lat0, lat1, ew, ee, es, en) : 128
            cell_count++
            total_cand_pts += ml
          }
          continue
        }

        if (st.is_cartesian && !st.is_equal_earth) {
          let sx0 = st.half_w + (lon0 - st.target_x)*st.scale
          let sx1 = st.half_w + (lon1 - st.target_x)*st.scale
          let sy0 = st.half_h - (lat1 - st.target_y)*st.scale
          let sy1 = st.half_h - (lat0 - st.target_y)*st.scale
          if (sx1 < -st.bleed_px_x || sx0 > st.window_w + st.bleed_px_x || sy1 < -st.bleed_px_y || sy0 > st.window_h + st.bleed_px_y)
            continue
          if (sx0 >= 0 && sx1 <= st.window_w && sy0 >= 0 && sy1 <= st.window_h) {
            out_mid[cell_count] = mid
            out_cls[cell_count] = 2
            out_w[cell_count] = 256
            cell_count++
            total_cand_pts += ml
            interior_pts += ml
          } else {
            out_mid[cell_count] = mid
            out_cls[cell_count] = 1
            out_w[cell_count] = calcMacroOverlapWeight256(sx0, sx1, sy0, sy1, 0, st.window_w, 0, st.window_h)
            cell_count++
            total_cand_pts += ml
          }
          continue
        }

        if (st.is_equal_earth && ee_boxes) {
          let eo = mid*4
          let min_sx = st.half_w + (ee_boxes[eo] - st.target_x)*st.scale
          let max_sx = st.half_w + (ee_boxes[eo + 1] - st.target_x)*st.scale
          let min_sy = st.half_h - (ee_boxes[eo + 3] - st.target_y)*st.scale
          let max_sy = st.half_h - (ee_boxes[eo + 2] - st.target_y)*st.scale
          if (max_sx < -st.bleed_px_x - ee_pad || min_sx > st.window_w + st.bleed_px_x + ee_pad || max_sy < -st.bleed_px_y - ee_pad || min_sy > st.window_h + st.bleed_px_y + ee_pad)
            continue
          if (min_sx >= ee_pad && max_sx <= st.window_w - ee_pad && min_sy >= ee_pad && max_sy <= st.window_h - ee_pad) {
            let bbox_ok = lat0 >= bs && lat1 <= bn && (!b_wrap ? (lon0 >= bw && lon1 <= be) : (lon0 >= bw || lon1 <= be))
            if (bbox_ok) {
              out_mid[cell_count] = mid
              out_cls[cell_count] = 2
              out_w[cell_count] = 256
              cell_count++
              total_cand_pts += ml
              interior_pts += ml
              continue
            }
          }
          out_mid[cell_count] = mid
          out_cls[cell_count] = 1
          out_w[cell_count] = calcMacroOverlapWeight256(min_sx, max_sx, min_sy, max_sy, 0, st.window_w, 0, st.window_h)
          cell_count++
          total_cand_pts += ml
          continue
        }

        if (st.is_globe && globe_c) {
          if (m_xyz) {
            let mo = mid*3
            if ((m_xyz[mo]*st.cam_nx + m_xyz[mo + 1]*st.cam_ny + m_xyz[mo + 2]*st.cam_nz - st.horizon_dot) < -0.17)
              continue
          }
          let go = mid*12
          let min_sx = Infinity
          let max_sx = -Infinity
          let min_sy = Infinity
          let max_sy = -Infinity
          let min_dot = Infinity
          let max_dot = -Infinity
          let all_ok = true
          for (let i = 0; i < 12; i += 3) {
            let ux = globe_c[go + i]
            let uy = globe_c[go + i + 1]
            let uz = globe_c[go + i + 2]
            let vdot = st.cam_len > 0.001 ? (ux*st.cam_nx + uy*st.cam_ny + uz*st.cam_nz - st.horizon_dot) : 1.0
            if (vdot < min_dot)
              min_dot = vdot
            if (vdot > max_dot)
              max_dot = vdot
            let w_clip = st.g_p3*ux + st.g_p7*uy + st.g_p11*uz + st.g_p15
            if (w_clip <= 1e-6) {
              all_ok = false
            } else {
              let inv_w = 1/w_clip
              let csx = (st.g_p0*ux + st.g_p4*uy + st.g_p8*uz + st.g_p12)*inv_w
              let csy = (st.g_p1*ux + st.g_p5*uy + st.g_p9*uz + st.g_p13)*inv_w
              if (csx < min_sx)
                min_sx = csx
              if (csx > max_sx)
                max_sx = csx
              if (csy < min_sy)
                min_sy = csy
              if (csy > max_sy)
                max_sy = csy
            }
          }
          if (max_dot < -0.12)
            continue
          if (all_ok && min_dot >= 0.10 && (max_sx - min_sx) < st.window_w*0.75 && (max_sy - min_sy) < st.window_h*0.75) {
            if (max_sx < -st.bleed_px_x - 48 || min_sx > st.window_w + st.bleed_px_x + 48 || max_sy < -st.bleed_px_y - 48 || min_sy > st.window_h + st.bleed_px_y + 48)
              continue
            if (min_sx >= 48 && max_sx <= st.window_w - 48 && min_sy >= 48 && max_sy <= st.window_h - 48) {
              let bbox_ok = st.skip_globe_bbox_precheck || (lat0 >= bs && lat1 <= bn && (!b_wrap ? (lon0 >= bw && lon1 <= be) : (lon0 >= bw || lon1 <= be)))
              if (bbox_ok) {
                out_mid[cell_count] = mid
                out_cls[cell_count] = 2
                out_w[cell_count] = 256
                cell_count++
                total_cand_pts += ml
                interior_pts += ml
                continue
              }
            }
            out_mid[cell_count] = mid
            out_cls[cell_count] = 1
            out_w[cell_count] = calcMacroOverlapWeight256(min_sx, max_sx, min_sy, max_sy, 0, st.window_w, 0, st.window_h)
            cell_count++
            total_cand_pts += ml
            continue
          }
          out_mid[cell_count] = mid
          out_cls[cell_count] = 1
          out_w[cell_count] = 96
          cell_count++
          total_cand_pts += ml
          continue
        }

        out_mid[cell_count] = mid
        out_cls[cell_count] = 1
        out_w[cell_count] = 128
        cell_count++
        total_cand_pts += ml
      }
    }
  }

  return { cell_count, interior_pts, total_cand_pts }
}
