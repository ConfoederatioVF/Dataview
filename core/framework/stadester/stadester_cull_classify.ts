import { computeViewportBoundingBox } from './stadester_heuristics.ts'
import {
  ensureCachedEqualEarthXY,
  ensureCachedGlobeXYZ,
  getCachedMercatorY,
  getGlobeGridCellCentres,
  getSliceRenderCache,
  type SliceRenderCache,
} from './stadester_layout_accel.ts'
import {
  ensureFineCellEEBox,
  ensureFineCellGlobeCorners,
} from './stadester_subquad.ts'
import type { StadesterColumnarSlice } from './stadester_wire_decoder.ts'
import type { ColumnarSpatialGrid } from './stadester_worker_columnar.ts'

export interface CullState {
  b_wrap: boolean
  be: number
  bleed_px_x: number
  bleed_px_y: number
  bn: number
  bs: number
  bw: number
  cam_len: number
  cam_nx: number
  cam_ny: number
  cam_nz: number
  coords: Float32Array
  e_wrap: boolean
  ee: number
  ee_margin: number
  en: number
  es: number
  ew: number
  fine_max_lat: Float32Array | null
  fine_max_lon: Float32Array | null
  fine_min_lat: Float32Array | null
  fine_min_lon: Float32Array | null
  g_p0: number
  g_p1: number
  g_p11: number
  g_p12: number
  g_p13: number
  g_p15: number
  g_p3: number
  g_p4: number
  g_p5: number
  g_p7: number
  g_p8: number
  g_p9: number
  globe_viewport: any
  grid: ColumnarSpatialGrid | null
  half_h: number
  half_w: number
  has_globe_mat: boolean
  horizon_dot: number
  is_cartesian: boolean
  is_equal_earth: boolean
  is_flat_merc: boolean
  is_globe: boolean
  m_c_lng: number
  m_c_merc_y: number
  m_cos_b: number
  m_cos_p: number
  m_d: number
  m_sin_b: number
  m_sin_p: number
  m_world_size: number
  m_ws_over_360: number
  mercator_needs_project: boolean
  render_cache: SliceRenderCache
  scale: number
  skip_globe_bbox_precheck: boolean
  target_x: number
  target_y: number
  window_h: number
  window_w: number
}

export let CULL_FINE_COLS = 180
export let CULL_FINE_ROWS = 90
export let CULL_MACRO_COLS = 36

let CULL_DEG_TO_RAD = Math.PI/180
let last_cell_weight = 256


/**
 * Computes exact overlap weight in `[1..256]` between two 2D rectangles `[ax0..ax1] x [ay0..ay1]`
 * and `[bx0..bx1] x [by0..by1]`.
 *
 * @returns {number}
 */
function calcRectOverlapWeight256 (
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
 * Builds a monomorphic `CullState` holding precomputed projection matrices, camera vectors,
 * and exact/bleed bounds for zero-closure culling.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {ColumnarSpatialGrid | null} arg1_grid
 * @param {string} arg2_projection
 * @param {any} arg3_view_state
 * @param {number} arg4_window_w
 * @param {number} arg5_window_h
 * @param {any} arg6_globe_viewport
 * @param {[number, number, number, number]} arg7_exact_bbox
 * @param {number} arg8_bleed_scale
 *
 * @returns {CullState}
 */
export function buildCullState (
  arg0_slice: StadesterColumnarSlice,
  arg1_grid: ColumnarSpatialGrid | null,
  arg2_projection: string,
  arg3_view_state: any,
  arg4_window_w: number,
  arg5_window_h: number,
  arg6_globe_viewport: any,
  arg7_exact_bbox: [number, number, number, number],
  arg8_bleed_scale: number
): CullState {
  //Convert from parameters
  let bleed_scale = arg8_bleed_scale
  let exact_bbox = arg7_exact_bbox
  let globe_viewport = arg6_globe_viewport
  let grid = arg1_grid
  let projection = arg2_projection
  let slice = arg0_slice
  let view_state = arg3_view_state
  let window_h = arg5_window_h
  let window_w = arg4_window_w

  //Declare local instance variables
  let bleed_bbox = computeViewportBoundingBox(view_state, projection, window_w, window_h, bleed_scale)
  let bleed_px_x = window_w*Math.max(0.08, (bleed_scale - 1.0)*0.5)
  let bleed_px_y = window_h*Math.max(0.08, (bleed_scale - 1.0)*0.5)
  let cam_len = 0
  let cam_nx = 0
  let cam_ny = 0
  let cam_nz = 0
  let g_p0 = 0
  let g_p1 = 0
  let g_p11 = 0
  let g_p12 = 0
  let g_p13 = 0
  let g_p15 = 1
  let g_p3 = 0
  let g_p4 = 0
  let g_p5 = 0
  let g_p7 = 0
  let g_p8 = 0
  let g_p9 = 0
  let has_globe_mat = false
  let horizon_dot = 0
  let is_cartesian = projection === 'EqualEarth' || projection === 'Equirectangular'
  let is_equal_earth = projection === 'EqualEarth'
  let is_globe = projection === 'Globe'
  let m_c_lng = 0
  let m_c_merc_y = 0
  let m_cos_b = 1
  let m_cos_p = 1
  let m_d = 1.5*window_h
  let m_sin_b = 0
  let m_sin_p = 0
  let m_world_size = 0
  let m_ws_over_360 = 0
  let mercator_needs_project = Boolean(!is_cartesian && !is_globe && ((view_state.pitch ?? 0) > 0.5 || Math.abs(view_state.bearing ?? 0) > 0.5))
  let scale = Math.pow(2, view_state.zoom ?? 2.8)
  let target = view_state.target || [0, 0, 0]

  //Function body
  if (is_globe && globe_viewport) {
    let cam_pos = globe_viewport.cameraPosition
    cam_len = Math.hypot(cam_pos[0], cam_pos[1], cam_pos[2])
    if (cam_len > 0.001) {
      cam_nx = cam_pos[0]/cam_len
      cam_ny = cam_pos[1]/cam_len
      cam_nz = cam_pos[2]/cam_len
      horizon_dot = 256/cam_len
    }
    let m = globe_viewport.pixelProjectionMatrix
    if (m && m.length >= 16) {
      has_globe_mat = true
      g_p0 = m[0]*256
      g_p4 = m[4]*256
      g_p8 = m[8]*256
      g_p12 = m[12]
      g_p1 = m[1]*256
      g_p5 = m[5]*256
      g_p9 = m[9]*256
      g_p13 = m[13]
      g_p3 = m[3]*256
      g_p7 = m[7]*256
      g_p11 = m[11]*256
      g_p15 = m[15]
    }
  }

  if (mercator_needs_project) {
    let bearing_rad = ((view_state.bearing ?? 0)*Math.PI)/180
    let pitch_clamped = Math.max(0, Math.min(85, view_state.pitch ?? 0))
    let pitch_rad = (pitch_clamped*Math.PI)/180
    let c_lat_c = Math.max(-85.051129, Math.min(85.051129, view_state.latitude ?? 20))
    m_world_size = 512*Math.pow(2, view_state.zoom ?? 1.2)
    m_ws_over_360 = m_world_size/360
    m_c_lng = view_state.longitude ?? 0
    m_c_merc_y = (1 - Math.log(Math.tan(Math.PI*0.25 + (c_lat_c*CULL_DEG_TO_RAD)*0.5))/Math.PI)*0.5
    m_cos_b = Math.cos(bearing_rad)
    m_sin_b = Math.sin(bearing_rad)
    m_cos_p = Math.cos(pitch_rad)
    m_sin_p = Math.sin(pitch_rad)
  }

  //Return statement
  return {
    b_wrap: bleed_bbox[0] > bleed_bbox[2],
    be: bleed_bbox[2],
    bleed_px_x,
    bleed_px_y,
    bn: bleed_bbox[3],
    bs: bleed_bbox[1],
    bw: bleed_bbox[0],
    cam_len,
    cam_nx,
    cam_ny,
    cam_nz,
    coords: slice.coords,
    e_wrap: exact_bbox[0] > exact_bbox[2],
    ee: exact_bbox[2],
    ee_margin: Math.max(4, scale*0.025),
    en: exact_bbox[3],
    es: exact_bbox[1],
    ew: exact_bbox[0],
    fine_max_lat: grid ? grid.fine_max_lat : null,
    fine_max_lon: grid ? grid.fine_max_lon : null,
    fine_min_lat: grid ? grid.fine_min_lat : null,
    fine_min_lon: grid ? grid.fine_min_lon : null,
    g_p0,
    g_p1,
    g_p11,
    g_p12,
    g_p13,
    g_p15,
    g_p3,
    g_p4,
    g_p5,
    g_p7,
    g_p8,
    g_p9,
    globe_viewport,
    grid,
    half_h: window_h*0.5,
    half_w: window_w*0.5,
    has_globe_mat,
    horizon_dot,
    is_cartesian,
    is_equal_earth,
    is_flat_merc: !is_cartesian && !is_globe && !mercator_needs_project,
    is_globe,
    m_c_lng,
    m_c_merc_y,
    m_cos_b,
    m_cos_p,
    m_d,
    m_sin_b,
    m_sin_p,
    m_world_size,
    m_ws_over_360,
    mercator_needs_project,
    render_cache: getSliceRenderCache(slice),
    scale,
    skip_globe_bbox_precheck: Boolean(is_globe && (view_state.pitch ?? 0) > 15),
    target_x: target[0],
    target_y: target[1],
    window_h,
    window_w,
  }
}


/**
 * Classifies fine cell `arg1_fid` using zero-trig precomputed corner bounds:
 * `0` = completely outside bleed, `1` = boundary/straddling, `2` = strictly interior.
 *
 * @param {CullState} arg0_st
 * @param {number} arg1_fid
 *
 * @returns {number}
 */
export function classifyFineCellInCull (arg0_st: CullState, arg1_fid: number): number {
  //Convert from parameters
  let fid = arg1_fid
  let st = arg0_st

  //Declare local instance variables
  let lat0 = st.fine_min_lat![fid]
  let lat1 = st.fine_max_lat![fid]
  let lon0 = st.fine_min_lon![fid]
  let lon1 = st.fine_max_lon![fid]

  //Function body
  if (st.is_flat_merc) {
    if (lat1 < st.bs || lat0 > st.bn)
      return 0
    if (!st.b_wrap && (lon1 < st.bw || lon0 > st.be))
      return 0
    let lat_in_exact = lat0 >= st.es && lat1 <= st.en
    let lon_in_exact = !st.e_wrap ? (lon0 >= st.ew && lon1 <= st.ee) : (lon0 >= st.ew || lon1 <= st.ee)
    if (lat_in_exact && lon_in_exact) {
      last_cell_weight = 256
      return 2
    }
    if (!st.e_wrap)
      last_cell_weight = calcRectOverlapWeight256(lon0, lon1, lat0, lat1, st.ew, st.ee, st.es, st.en)
    else
      last_cell_weight = 128
    return 1
  }
  if (st.is_cartesian && !st.is_equal_earth) {
    let sx0 = st.half_w + (lon0 - st.target_x)*st.scale
    let sx1 = st.half_w + (lon1 - st.target_x)*st.scale
    let sy0 = st.half_h - (lat1 - st.target_y)*st.scale
    let sy1 = st.half_h - (lat0 - st.target_y)*st.scale
    if (sx1 < -st.bleed_px_x || sx0 > st.window_w + st.bleed_px_x || sy1 < -st.bleed_px_y || sy0 > st.window_h + st.bleed_px_y)
      return 0
    if (sx0 >= 0 && sx1 <= st.window_w && sy0 >= 0 && sy1 <= st.window_h) {
      last_cell_weight = 256
      return 2
    }
    last_cell_weight = calcRectOverlapWeight256(sx0, sx1, sy0, sy1, 0, st.window_w, 0, st.window_h)
    return 1
  }
  if (st.is_equal_earth) {
    let eb = ensureFineCellEEBox(st.render_cache, st.grid!, fid)
    let eo = fid*4
    let min_sx = st.half_w + (eb[eo] - st.target_x)*st.scale
    let max_sx = st.half_w + (eb[eo + 1] - st.target_x)*st.scale
    let min_sy = st.half_h - (eb[eo + 3] - st.target_y)*st.scale
    let max_sy = st.half_h - (eb[eo + 2] - st.target_y)*st.scale
    let em = st.ee_margin
    if (max_sx < -st.bleed_px_x - em || min_sx > st.window_w + st.bleed_px_x + em || max_sy < -st.bleed_px_y - em || min_sy > st.window_h + st.bleed_px_y + em)
      return 0
    if (min_sx >= em && max_sx <= st.window_w - em && min_sy >= em && max_sy <= st.window_h - em) {
      let bbox_ok = lat0 >= st.bs && lat1 <= st.bn && (!st.b_wrap ? (lon0 >= st.bw && lon1 <= st.be) : (lon0 >= st.bw || lon1 <= st.be))
      if (bbox_ok) {
        last_cell_weight = 256
        return 2
      }
    }
    last_cell_weight = calcRectOverlapWeight256(min_sx, max_sx, min_sy, max_sy, 0, st.window_w, 0, st.window_h)
    return 1
  }
  if (st.is_globe && st.has_globe_mat) {
    let gc = ensureFineCellGlobeCorners(st.render_cache, st.grid!, fid)
    let go = fid*12
    let min_sx = Infinity
    let max_sx = -Infinity
    let min_sy = Infinity
    let max_sy = -Infinity
    let min_dot = Infinity
    let max_dot = -Infinity
    let all_ok = true
    for (let i = 0; i < 12; i += 3) {
      let ux = gc[go + i]
      let uy = gc[go + i + 1]
      let uz = gc[go + i + 2]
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
    if (max_dot < -0.032)
      return 0
    if (all_ok && min_dot >= 0.04 && (max_sx - min_sx) < st.window_w*0.5 && (max_sy - min_sy) < st.window_h*0.5) {
      if (max_sx < -st.bleed_px_x - 8 || min_sx > st.window_w + st.bleed_px_x + 8 || max_sy < -st.bleed_px_y - 8 || min_sy > st.window_h + st.bleed_px_y + 8)
        return 0
      if (min_sx >= 8 && max_sx <= st.window_w - 8 && min_sy >= 8 && max_sy <= st.window_h - 8) {
        let bbox_ok = st.skip_globe_bbox_precheck || (lat0 >= st.bs && lat1 <= st.bn && (!st.b_wrap ? (lon0 >= st.bw && lon1 <= st.be) : (lon0 >= st.bw || lon1 <= st.be)))
        if (bbox_ok) {
          last_cell_weight = 256
          return 2
        }
      }
      last_cell_weight = calcRectOverlapWeight256(min_sx, max_sx, min_sy, max_sy, 0, st.window_w, 0, st.window_h)
      return 1
    }
    last_cell_weight = 96
    return 1
  }

  //Return statement
  last_cell_weight = 128
  return 1
}


/**
 * Classifies one settlement index into `0` (outside), `1` (bleed ring), or `2` (on-screen).
 *
 * @param {CullState} arg0_st
 * @param {number} arg1_idx
 * @param {number} arg2_lat
 * @param {number} arg3_lon
 *
 * @returns {number}
 */
export function classifyPointInCull (
  arg0_st: CullState,
  arg1_idx: number,
  arg2_lat: number,
  arg3_lon: number
): number {
  //Convert from parameters
  let idx = arg1_idx
  let lat = arg2_lat
  let lon = arg3_lon
  let st = arg0_st

  //Function body
  if (st.is_globe) {
    if (!st.skip_globe_bbox_precheck) {
      if (lat < st.bs || lat > st.bn)
        return 0
      if (!st.b_wrap ? (lon < st.bw || lon > st.be) : (lon < st.bw && lon > st.be))
        return 0
    }
    let g_arr = st.render_cache.globe_xyz
    let o3 = idx*3
    let ux: number
    let uy: number
    let uz: number
    if (g_arr && g_arr[o3] === g_arr[o3]) {
      ux = g_arr[o3]
      uy = g_arr[o3 + 1]
      uz = g_arr[o3 + 2]
    } else {
      g_arr = ensureCachedGlobeXYZ(st.render_cache, st.coords, idx)
      ux = g_arr[o3]
      uy = g_arr[o3 + 1]
      uz = g_arr[o3 + 2]
    }
    let v_globe_dot = 1.0
    if (st.cam_len > 0.001) {
      v_globe_dot = ux*st.cam_nx + uy*st.cam_ny + uz*st.cam_nz - st.horizon_dot
      if (v_globe_dot < -0.03)
        return 0
    }
    if (st.has_globe_mat) {
      let w_clip = st.g_p3*ux + st.g_p7*uy + st.g_p11*uz + st.g_p15
      if (w_clip === 0)
        return 0
      let inv_w = 1/w_clip
      let sx = (st.g_p0*ux + st.g_p4*uy + st.g_p8*uz + st.g_p12)*inv_w
      let sy = (st.g_p1*ux + st.g_p5*uy + st.g_p9*uz + st.g_p13)*inv_w
      if (sx !== sx || sy !== sy || sx < -st.bleed_px_x || sx > st.window_w + st.bleed_px_x || sy < -st.bleed_px_y || sy > st.window_h + st.bleed_px_y)
        return 0
      return (v_globe_dot >= -0.005 && sx >= 0 && sx <= st.window_w && sy >= 0 && sy <= st.window_h) ? 2 : 1
    }
    if (st.globe_viewport) {
      let proj = st.globe_viewport.project([lon, lat])
      let sx = proj[0]
      let sy = proj[1]
      if (!Number.isFinite(sx) || !Number.isFinite(sy))
        return 0
      if (sx < -st.bleed_px_x || sx > st.window_w + st.bleed_px_x || sy < -st.bleed_px_y || sy > st.window_h + st.bleed_px_y)
        return 0
      return (v_globe_dot >= -0.005 && sx >= 0 && sx <= st.window_w && sy >= 0 && sy <= st.window_h) ? 2 : 1
    }
    return (v_globe_dot >= -0.005) ? 2 : 1
  }

  if (lat < st.bs || lat > st.bn)
    return 0
  if (!st.b_wrap ? (lon < st.bw || lon > st.be) : (lon < st.bw && lon > st.be))
    return 0

  if (st.is_cartesian) {
    let px = lon
    let py = lat
    if (st.is_equal_earth) {
      let ee_arr = st.render_cache.ee_xy
      let o2 = idx*2
      if (ee_arr && ee_arr[o2] === ee_arr[o2]) {
        px = ee_arr[o2]
        py = ee_arr[o2 + 1]
      } else {
        ee_arr = ensureCachedEqualEarthXY(st.render_cache, st.coords, idx)
        px = ee_arr[o2]
        py = ee_arr[o2 + 1]
      }
    }
    if (px !== px || py !== py)
      return 0
    let sx = st.half_w + (px - st.target_x)*st.scale
    let sy = st.half_h - (py - st.target_y)*st.scale
    if (sx < -st.bleed_px_x || sx > st.window_w + st.bleed_px_x || sy < -st.bleed_px_y || sy > st.window_h + st.bleed_px_y)
      return 0
    return (sx >= 0 && sx <= st.window_w && sy >= 0 && sy <= st.window_h) ? 2 : 1
  }

  if (!st.mercator_needs_project) {
    if (lat < st.es || lat > st.en)
      return 1
    return (!st.e_wrap ? (lon >= st.ew && lon <= st.ee) : (lon >= st.ew || lon <= st.ee)) ? 2 : 1
  }

  let d_lon = lon - st.m_c_lng
  if (d_lon > 180)
    d_lon -= 360
  else if (d_lon < -180)
    d_lon += 360
  let dx = d_lon*st.m_ws_over_360
  let dy = (getCachedMercatorY(st.render_cache, st.coords, idx) - st.m_c_merc_y)*st.m_world_size
  let x_rot = dx*st.m_cos_b + dy*st.m_sin_b
  let y_rot = -dx*st.m_sin_b + dy*st.m_cos_b
  let z_cam = st.m_d - y_rot*st.m_sin_p
  if (z_cam <= 1.0)
    return 0
  let inv_z = st.m_d/z_cam
  let sx = st.half_w + x_rot*inv_z
  let sy = st.half_h + y_rot*st.m_cos_p*inv_z
  if (sx < -st.bleed_px_x || sx > st.window_w + st.bleed_px_x || sy < -st.bleed_px_y || sy > st.window_h + st.bleed_px_y)
    return 0

  //Return statement
  return (sx >= 0 && sx <= st.window_w && sy >= 0 && sy <= st.window_h) ? 2 : 1
}


/**
 * Collects all non-empty visible fine cells intersecting the viewport into `arg2_out_fid`/`arg3_out_cls`.
 *
 * @param {CullState} arg0_st
 * @param {ColumnarSpatialGrid} arg1_grid
 * @param {Int32Array} arg2_out_fid
 * @param {Uint8Array} arg3_out_cls
 * @param {number} arg4_min_cy
 * @param {number} arg5_max_cy
 * @param {number} arg6_lon_r0_min
 * @param {number} arg7_lon_r0_max
 * @param {number} arg8_lon_r1_min
 * @param {number} arg9_lon_r1_max
 *
 * @returns {{ cell_count: number; interior_pts: number; total_cand_pts: number }}
 */
export function collectActiveFineCells (
  arg0_st: CullState,
  arg1_grid: ColumnarSpatialGrid,
  arg2_out_fid: Int32Array,
  arg3_out_cls: Uint8Array,
  arg4_out_w: Uint16Array,
  arg5_min_cy: number,
  arg6_max_cy: number,
  arg7_lon_r0_min: number,
  arg8_lon_r0_max: number,
  arg9_lon_r1_min: number,
  arg10_lon_r1_max: number
): { cell_count: number; interior_pts: number; total_cand_pts: number } {
  //Convert from parameters
  let grid = arg1_grid
  let lon_r0_max = arg8_lon_r0_max
  let lon_r0_min = arg7_lon_r0_min
  let lon_r1_max = arg10_lon_r1_max
  let lon_r1_min = arg9_lon_r1_min
  let max_cy = arg6_max_cy
  let min_cy = arg5_min_cy
  let out_cls = arg3_out_cls
  let out_fid = arg2_out_fid
  let out_w = arg4_out_w
  let st = arg0_st

  //Declare local instance variables
  let cam_nx = st.cam_nx
  let cam_ny = st.cam_ny
  let cam_nz = st.cam_nz
  let cell_count = 0
  let fine_lens = grid.fine_lens
  let globe_centres = (st.is_globe && st.cam_len > 0.001) ? getGlobeGridCellCentres() : null
  let f_xyz = globe_centres ? globe_centres.fine_xyz : null
  let horizon_dot = st.horizon_dot
  let interior_pts = 0
  let m_xyz = globe_centres ? globe_centres.macro_xyz : null
  let macro_counts = grid.macro_counts
  let max_my = (max_cy*0.2) | 0
  let min_my = (min_cy*0.2) | 0
  let range_count = lon_r1_min <= lon_r1_max ? 2 : 1
  let total_cand_pts = 0

  //Function body
  if (st.is_flat_merc) {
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
    let f_min_lat = st.fine_min_lat!
    let f_max_lat = st.fine_max_lat!
    let f_min_lon = st.fine_min_lon!
    let f_max_lon = st.fine_max_lon!
    for (let my = min_my; my <= max_my; my++) {
      let fy_s = Math.max(min_cy, my*5)
      let fy_e = Math.min(max_cy, my*5 + 4)
      for (let r = 0; r < range_count; r++) {
        let rx0 = r === 0 ? lon_r0_min : lon_r1_min
        let rx1 = r === 0 ? lon_r0_max : lon_r1_max
        let min_mx = (rx0*0.2) | 0
        let max_mx = (rx1*0.2) | 0
        for (let mx = min_mx; mx <= max_mx; mx++) {
          let mid = my*CULL_MACRO_COLS + mx
          if (macro_counts[mid] === 0)
            continue
          let fx_s = Math.max(rx0, mx*5)
          let fx_e = Math.min(rx1, mx*5 + 4)
          for (let cy = fy_s; cy <= fy_e; cy++) {
            let row_off = cy*CULL_FINE_COLS
            for (let cx = fx_s; cx <= fx_e; cx++) {
              let fid = row_off + cx
              let fl = fine_lens[fid]
              if (fl === 0)
                continue
              let lat0 = f_min_lat[fid]
              let lat1 = f_max_lat[fid]
              if (lat1 < bs || lat0 > bn)
                continue
              let lon0 = f_min_lon[fid]
              let lon1 = f_max_lon[fid]
              if (!b_wrap && (lon1 < bw || lon0 > be))
                continue
              let lat_in = lat0 >= es && lat1 <= en
              let lon_in = !e_wrap ? (lon0 >= ew && lon1 <= ee) : (lon0 >= ew || lon1 <= ee)
              if (lat_in && lon_in) {
                out_fid[cell_count] = fid
                out_cls[cell_count] = 2
                out_w[cell_count] = 256
                cell_count++
                total_cand_pts += fl
                interior_pts += fl
              } else {
                out_fid[cell_count] = fid
                out_cls[cell_count] = 1
                out_w[cell_count] = !e_wrap ? calcRectOverlapWeight256(lon0, lon1, lat0, lat1, ew, ee, es, en) : 128
                cell_count++
                total_cand_pts += fl
              }
            }
          }
        }
      }
    }
    return { cell_count, interior_pts, total_cand_pts }
  }

  for (let my = min_my; my <= max_my; my++) {
    let fy_s = Math.max(min_cy, my*5)
    let fy_e = Math.min(max_cy, my*5 + 4)
    for (let r = 0; r < range_count; r++) {
      let rx0 = r === 0 ? lon_r0_min : lon_r1_min
      let rx1 = r === 0 ? lon_r0_max : lon_r1_max
      let min_mx = (rx0*0.2) | 0
      let max_mx = (rx1*0.2) | 0
      for (let mx = min_mx; mx <= max_mx; mx++) {
        let mid = my*CULL_MACRO_COLS + mx
        if (macro_counts[mid] === 0)
          continue
        if (m_xyz) {
          let mo = mid*3
          if ((m_xyz[mo]*cam_nx + m_xyz[mo + 1]*cam_ny + m_xyz[mo + 2]*cam_nz - horizon_dot) < -0.17)
            continue
        }
        let fx_s = Math.max(rx0, mx*5)
        let fx_e = Math.min(rx1, mx*5 + 4)
        for (let cy = fy_s; cy <= fy_e; cy++) {
          let row_off = cy*CULL_FINE_COLS
          for (let cx = fx_s; cx <= fx_e; cx++) {
            let fid = row_off + cx
            let fl = fine_lens[fid]
            if (fl === 0)
              continue
            if (f_xyz) {
              let fo3 = fid*3
              if ((f_xyz[fo3]*cam_nx + f_xyz[fo3 + 1]*cam_ny + f_xyz[fo3 + 2]*cam_nz - horizon_dot) < -0.06)
                continue
            }
            let cell_cls = classifyFineCellInCull(st, fid)
            if (cell_cls === 0)
              continue
            out_fid[cell_count] = fid
            out_cls[cell_count] = cell_cls
            out_w[cell_count] = last_cell_weight
            cell_count++
            total_cand_pts += fl
            if (cell_cls === 2)
              interior_pts += fl
          }
        }
      }
    }
  }

  //Return statement
  return { cell_count, interior_pts, total_cand_pts }
}
