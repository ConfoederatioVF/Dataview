import {
  ensureCachedEqualEarthXY,
  ensureCachedGlobeXYZ,
  type SliceRenderCache,
} from './stadester_layout_accel.ts'
import { calcMercatorYFast } from './stadester_subquad.ts'
import type { StadesterColumnarSlice } from './stadester_wire_decoder.ts'
import type { ColumnarLayoutRequest } from './stadester_worker_layout.ts'

export interface LabelProjectionParams {
  cam_len: number
  cam_nx: number
  cam_ny: number
  cam_nz: number
  cart_target_x: number
  cart_target_y: number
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
  half_h: number
  half_w: number
  has_globe_mat: boolean
  horizon_dot: number
  is_cartesian: boolean
  is_equal_earth: boolean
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
  merc_is_flat: boolean
  scale: number
}

let DEG_TO_RAD = Math.PI/180
export let tmp_label_proj_out = { px: 0, py: 0, sx: 0, sy: 0 }


/**
 * Builds hoisted camera projection parameters matching Deck.gl for Mercator, Equal Earth,
 * Equirectangular, and Globe viewports.
 *
 * @param {ColumnarLayoutRequest} arg0_req
 * @param {number} arg1_zoom
 *
 * @returns {LabelProjectionParams}
 */
export function buildLabelProjectionParams (
  arg0_req: ColumnarLayoutRequest,
  arg1_zoom: number
): LabelProjectionParams {
  //Convert from parameters
  let req = arg0_req
  let zoom = arg1_zoom

  //Declare local instance variables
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
  let globe_viewport = req.globeViewport
  let has_globe_mat = false
  let horizon_dot = 0
  let is_cartesian = req.projection === 'EqualEarth' || req.projection === 'Equirectangular'
  let is_equal_earth = req.projection === 'EqualEarth'
  let is_globe = req.projection === 'Globe'
  let view_state = req.viewState
  let window_h = req.windowH
  let window_w = req.windowW

  let merc_bearing = view_state?.bearing ?? 0
  let merc_pitch = Math.max(0, Math.min(85, view_state?.pitch ?? 0))
  let merc_is_flat = Boolean(!is_cartesian && !is_globe && merc_pitch === 0 && merc_bearing === 0)
  let m_world_size = (!is_cartesian && !is_globe) ? 512*Math.pow(2, view_state?.zoom ?? 1.2) : 0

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
      g_p1 = m[1]*256
      g_p3 = m[3]*256
      g_p4 = m[4]*256
      g_p5 = m[5]*256
      g_p7 = m[7]*256
      g_p8 = m[8]*256
      g_p9 = m[9]*256
      g_p11 = m[11]*256
      g_p12 = m[12]
      g_p13 = m[13]
      g_p15 = m[15]
    }
  }

  //Return statement
  return {
    cam_len,
    cam_nx,
    cam_ny,
    cam_nz,
    cart_target_x: view_state?.target?.[0] ?? 0,
    cart_target_y: view_state?.target?.[1] ?? 0,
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
    half_h: window_h*0.5,
    half_w: window_w*0.5,
    has_globe_mat,
    horizon_dot,
    is_cartesian,
    is_equal_earth,
    is_globe,
    m_c_lng: view_state?.longitude ?? 0,
    m_c_merc_y: (!is_cartesian && !is_globe) ? calcMercatorYFast(view_state?.latitude ?? 20) : 0,
    m_cos_b: merc_is_flat ? 1 : Math.cos(merc_bearing*DEG_TO_RAD),
    m_cos_p: merc_is_flat ? 1 : Math.cos(merc_pitch*DEG_TO_RAD),
    m_d: 1.5*window_h,
    m_sin_b: merc_is_flat ? 0 : Math.sin(merc_bearing*DEG_TO_RAD),
    m_sin_p: merc_is_flat ? 0 : Math.sin(merc_pitch*DEG_TO_RAD),
    m_world_size,
    m_ws_over_360: m_world_size/360,
    merc_is_flat,
    scale: Math.pow(2, zoom),
  }
}


/**
 * Projects slice index `arg3_s_idx` into screen coordinates `(sx, sy)` and Deck.gl position `(px, py)`.
 * Writes results into `tmp_label_proj_out` and returns `false` if hidden behind the Globe horizon or invalid.
 *
 * @param {LabelProjectionParams} arg0_proj
 * @param {StadesterColumnarSlice} arg1_slice
 * @param {SliceRenderCache} arg2_render_cache
 * @param {number} arg3_s_idx
 *
 * @returns {boolean}
 */
export function projectCityToScreen (
  arg0_proj: LabelProjectionParams,
  arg1_slice: StadesterColumnarSlice,
  arg2_render_cache: SliceRenderCache,
  arg3_s_idx: number
): boolean {
  //Convert from parameters
  let proj = arg0_proj
  let render_cache = arg2_render_cache
  let s_idx = arg3_s_idx
  let slice = arg1_slice

  //Declare local instance variables
  let coords = slice.coords
  let o2 = s_idx*2
  let c_lat = coords[o2]
  let c_lon = coords[o2 + 1]
  let px = c_lon
  let py = c_lat
  let sx = 0
  let sy = 0

  //Function body
  if (proj.is_globe) {
    let g_arr = render_cache.globe_xyz
    let o3 = s_idx*3
    let ux: number
    let uy: number
    let uz: number
    if (g_arr && g_arr[o3] === g_arr[o3]) {
      ux = g_arr[o3]
      uy = g_arr[o3 + 1]
      uz = g_arr[o3 + 2]
    } else {
      g_arr = ensureCachedGlobeXYZ(render_cache, coords, s_idx)
      ux = g_arr[o3]
      uy = g_arr[o3 + 1]
      uz = g_arr[o3 + 2]
    }
    if (proj.cam_len > 0.001 && (ux*proj.cam_nx + uy*proj.cam_ny + uz*proj.cam_nz - proj.horizon_dot) < -0.005)
      return false
    if (proj.has_globe_mat) {
      let w_clip = proj.g_p3*ux + proj.g_p7*uy + proj.g_p11*uz + proj.g_p15
      if (w_clip <= 0)
        return false
      let inv_w = 1/w_clip
      sx = (proj.g_p0*ux + proj.g_p4*uy + proj.g_p8*uz + proj.g_p12)*inv_w
      sy = (proj.g_p1*ux + proj.g_p5*uy + proj.g_p9*uz + proj.g_p13)*inv_w
    } else if (proj.globe_viewport) {
      let gp = proj.globe_viewport.project([c_lon, c_lat])
      sx = gp[0]
      sy = gp[1]
    } else {
      return false
    }
  } else if (proj.is_cartesian) {
    if (proj.is_equal_earth) {
      let ee_arr = render_cache.ee_xy
      if (ee_arr && ee_arr[o2] === ee_arr[o2]) {
        px = ee_arr[o2]
        py = ee_arr[o2 + 1]
      } else {
        ee_arr = ensureCachedEqualEarthXY(render_cache, coords, s_idx)
        px = ee_arr[o2]
        py = ee_arr[o2 + 1]
      }
    }
    sx = proj.half_w + (px - proj.cart_target_x)*proj.scale
    sy = proj.half_h - (py - proj.cart_target_y)*proj.scale
  } else if (proj.merc_is_flat) {
    let my_v = calcMercatorYFast(c_lat)
    sx = proj.half_w + (c_lon - proj.m_c_lng)*proj.m_ws_over_360
    sy = proj.half_h + (my_v - proj.m_c_merc_y)*proj.m_world_size
  } else {
    let my_v = calcMercatorYFast(c_lat)
    let dx = (c_lon - proj.m_c_lng)*proj.m_ws_over_360
    let dy = (my_v - proj.m_c_merc_y)*proj.m_world_size
    let x_rot = dx*proj.m_cos_b + dy*proj.m_sin_b
    let y_rot = -dx*proj.m_sin_b + dy*proj.m_cos_b
    let z_cam = proj.m_d - y_rot*proj.m_sin_p
    if (z_cam <= 1.0)
      return false
    let inv_z = proj.m_d/z_cam
    sx = proj.half_w + x_rot*inv_z
    sy = proj.half_h + y_rot*proj.m_cos_p*inv_z
  }

  if (sx !== sx || sy !== sy)
    return false

  tmp_label_proj_out.px = px
  tmp_label_proj_out.py = py
  tmp_label_proj_out.sx = sx
  tmp_label_proj_out.sy = sy

  //Return statement
  return true
}

