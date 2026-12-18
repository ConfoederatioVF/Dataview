import { computeViewportBoundingBox } from './stadester_heuristics.ts'
import {
  ensureCachedEqualEarthXY,
  ensureCachedGlobeXYZ,
  getCachedMercatorY,
  getGlobeGridCellCentres,
  getRegisteredSliceSpatialGrid,
  getSliceRenderCache,
} from './stadester_layout_accel.ts'
import {
  ensureFineCellEEBox,
  ensureFineCellGlobeCorners,
} from './stadester_subquad.ts'
import {
  getBBoxLonSpan,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'
import type { ColumnarSpatialGrid } from './stadester_worker_columnar.ts'

export interface ColumnarScreenspaceOptions {
  globeViewport?: any
  maxCities: number
  projection: string
  showCapitals: boolean
  viewState: any
  windowH: number
  windowW: number
}

let CULL_DEG_TO_RAD = Math.PI/180
let CULL_FINE_COLS = 180
let CULL_FINE_ROWS = 90
let CULL_MACRO_COLS = 36

let cull_heap_cap = new Uint8Array(16384)
let cull_heap_cls = new Uint8Array(16384)
let cull_heap_end = new Int32Array(16384)
let cull_heap_pop = new Float32Array(16384)
let cull_heap_pos = new Int32Array(16384)
let cull_heap_sidx = new Int32Array(16384)
let cull_out_buf = new Uint32Array(0)
let cull_sel_gen = 1
let cull_sel_stamp = new Uint32Array(0)


/**
 * Returns a generation-stamped Uint32Array mask of at least `arg0_n` entries without per-call heap allocations.
 *
 * @param {number} arg0_n
 *
 * @returns {{ gen: number; stamp: Uint32Array }}
 */
function acquireCullSelStamp (arg0_n: number): { gen: number; stamp: Uint32Array } {
  //Convert from parameters
  let n = arg0_n

  //Function body
  if (cull_sel_stamp.length < n) {
    cull_sel_stamp = new Uint32Array(n)
    cull_sel_gen = 1
  } else {
    cull_sel_gen++
    if (cull_sel_gen >= 0xFFFFFFFE) {
      cull_sel_stamp.fill(0)
      cull_sel_gen = 1
    }
  }

  //Return statement
  return { gen: cull_sel_gen, stamp: cull_sel_stamp }
}


/**
 * Ensures reusable k-way cull heap buffers hold at least `arg0_cap` streams.
 *
 * @param {number} arg0_cap
 *
 * @returns {void}
 */
function ensureCullHeapCapacity (arg0_cap: number): void {
  //Convert from parameters
  let cap = arg0_cap

  //Guard clauses
  if (cull_heap_pos.length >= cap)
    return

  //Function body
  let next_sz = Math.max(cap, cull_heap_pos.length*2)
  let n_cap = new Uint8Array(next_sz)
  let n_cls = new Uint8Array(next_sz)
  let n_end = new Int32Array(next_sz)
  let n_pop = new Float32Array(next_sz)
  let n_pos = new Int32Array(next_sz)
  let n_sidx = new Int32Array(next_sz)
  n_cap.set(cull_heap_cap)
  n_cls.set(cull_heap_cls)
  n_end.set(cull_heap_end)
  n_pop.set(cull_heap_pop)
  n_pos.set(cull_heap_pos)
  n_sidx.set(cull_heap_sidx)
  cull_heap_cap = n_cap
  cull_heap_cls = n_cls
  cull_heap_end = n_end
  cull_heap_pop = n_pop
  cull_heap_pos = n_pos
  cull_heap_sidx = n_sidx
}


/**
 * Sifts a stream entry down in the k-way cull max-heap ordered by `(cap desc, pop desc)`.
 *
 * @returns {void}
 */
function siftDownCullHeap (
  arg0_start: number,
  arg1_heap_size: number,
  arg2_pos: number,
  arg3_end: number,
  arg4_sidx: number,
  arg5_cap: number,
  arg6_pop: number,
  arg7_cls: number
): void {
  let cur = arg0_start
  let h_cap = cull_heap_cap
  let h_cls = cull_heap_cls
  let h_end = cull_heap_end
  let h_pop = cull_heap_pop
  let h_pos = cull_heap_pos
  let h_sidx = cull_heap_sidx
  let heap_size = arg1_heap_size

  for (;;) {
    let left = (cur << 1) + 1
    if (left >= heap_size)
      break
    let best = left
    let right = left + 1
    if (right < heap_size) {
      let rc = h_cap[right]
      let lc = h_cap[left]
      if (rc > lc || (rc === lc && h_pop[right] > h_pop[left]))
        best = right
    }
    let bc = h_cap[best]
    if (arg5_cap > bc || (arg5_cap === bc && arg6_pop >= h_pop[best]))
      break
    h_pos[cur] = h_pos[best]
    h_end[cur] = h_end[best]
    h_sidx[cur] = h_sidx[best]
    h_cap[cur] = bc
    h_pop[cur] = h_pop[best]
    h_cls[cur] = h_cls[best]
    cur = best
  }
  h_pos[cur] = arg2_pos
  h_end[cur] = arg3_end
  h_sidx[cur] = arg4_sidx
  h_cap[cur] = arg5_cap
  h_pop[cur] = arg6_pop
  h_cls[cur] = arg7_cls
}


/**
 * Selects visible screenspace indices directly from a `StadesterColumnarSlice` without creating JS objects.
 * Uses the 2-level spatial index, zero-trig cached fine-cell box classification, conservative interior bulk copy,
 * instant interior-cell drop once `on_screen_count === maxCities`, and root second-max heap batching.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {Uint8Array} arg1_is_cap
 * @param {ColumnarScreenspaceOptions} arg2_req
 * @param {ColumnarSpatialGrid} [arg3_grid]
 *
 * @returns {{ on_screen_count: number; selected_idxs: Uint32Array }}
 */
export function selectColumnarScreenspaceIndices (
  arg0_slice: StadesterColumnarSlice,
  arg1_is_cap: Uint8Array,
  arg2_req: ColumnarScreenspaceOptions,
  arg3_grid?: ColumnarSpatialGrid
): { on_screen_count: number; selected_idxs: Uint32Array } {
  //Convert from parameters
  let is_cap = arg1_is_cap
  let req = arg2_req
  let slice = arg0_slice

  //Declare local instance variables
  let coords = slice.coords
  let globe_viewport = req.globeViewport
  let grid = arg3_grid ?? getRegisteredSliceSpatialGrid(slice, is_cap)
  let max_cities = req.maxCities
  let n = slice.count
  let pops = slice.pops
  let preserve_capitals = req.showCapitals
  let projection = req.projection
  let view_state = req.viewState
  let window_h = req.windowH
  let window_w = req.windowW

  //Guard clauses
  if (n === 0)
    return { on_screen_count: 0, selected_idxs: new Uint32Array(0) }

  //Function body
  let exact_bbox = computeViewportBoundingBox(view_state, projection, window_w, window_h, 1.0)
  let is_cartesian = projection === 'EqualEarth' || projection === 'Equirectangular'
  let is_equal_earth = projection === 'EqualEarth'
  let is_globe = projection === 'Globe'
  let is_zoomed = Boolean(view_state && (getBBoxLonSpan(exact_bbox[0], exact_bbox[2]) < 300 || (exact_bbox[3] - exact_bbox[1]) < 130))
  let use_filter = Boolean(view_state && (is_zoomed || is_globe))
  let on_screen_count = 0

  if (!use_filter) {
    let cap_cap = max_cities > 0 ? Math.min(n, max_cities) : n
    let out_idxs = new Uint32Array(cap_cap)

    if (max_cities <= 0 && grid && grid.grid_indices.length === n) {
      for (let i = 0; i < n; i++)
        out_idxs[i] = i
      return { on_screen_count: n, selected_idxs: out_idxs }
    }

    let use_cap_stamp = Boolean(preserve_capitals && max_cities > 0)
    let stamp_ctx = use_cap_stamp ? acquireCullSelStamp(n) : null
    let sel_flags = stamp_ctx ? stamp_ctx.stamp : null
    let sel_gen = stamp_ctx ? stamp_ctx.gen : 0

    if (sel_flags) {
      if (grid && grid.cap_indices.length > 0) {
        let caps = grid.cap_indices
        for (let i = 0; i < caps.length && on_screen_count < cap_cap; i++) {
          let ci = caps[i]
          sel_flags[ci] = sel_gen
          out_idxs[on_screen_count++] = ci
        }
      } else {
        for (let i = 0; i < n; i++) {
          if (on_screen_count >= cap_cap)
            break
          if (is_cap[i] !== 1)
            continue
          let lat = coords[i*2]
          let lon = coords[i*2 + 1]
          let pop = pops[i]
          if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
            continue
          sel_flags[i] = sel_gen
          out_idxs[on_screen_count++] = i
        }
      }
    }

    for (let i = 0; i < n; i++) {
      if (max_cities > 0 && on_screen_count >= max_cities)
        break
      if (sel_flags && sel_flags[i] === sel_gen)
        continue
      let lat = coords[i*2]
      let lon = coords[i*2 + 1]
      let pop = pops[i]
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
        continue
      out_idxs[on_screen_count++] = i
    }

    return { on_screen_count, selected_idxs: out_idxs.subarray(0, on_screen_count) }
  }

  let bleed_bbox = computeViewportBoundingBox(view_state, projection, window_w, window_h, 1.08)
  let bleed_px_x = window_w*0.08
  let bleed_px_y = window_h*0.08
  let bw = bleed_bbox[0]
  let bs = bleed_bbox[1]
  let be = bleed_bbox[2]
  let bn = bleed_bbox[3]
  let b_wrap = bw > be
  let ew = exact_bbox[0]
  let es = exact_bbox[1]
  let ee = exact_bbox[2]
  let en = exact_bbox[3]
  let e_wrap = ew > ee

  let cam_len = 0
  let cam_nx = 0
  let cam_ny = 0
  let cam_nz = 0
  let horizon_dot = 0
  let max_bleed = max_cities > 0 ? Math.max(80, Math.round(max_cities*0.25)) : 0
  let mercator_needs_project = Boolean(!is_cartesian && !is_globe && ((view_state.pitch ?? 0) > 0.5 || Math.abs(view_state.bearing ?? 0) > 0.5))
  let is_flat_merc = !is_cartesian && !is_globe && !mercator_needs_project
  let scale = Math.pow(2, view_state.zoom ?? 2.8)
  let ee_margin = Math.max(4, scale*0.025)
  let skip_globe_bbox_precheck = Boolean(is_globe && (view_state.pitch ?? 0) > 15)
  let target = view_state.target || [0, 0, 0]
  let target_x = target[0]
  let target_y = target[1]
  let half_w = window_w*0.5
  let half_h = window_h*0.5
  let render_cache = getSliceRenderCache(slice)

  //Hoisted Globe projection matrix (column-major 4x4 pre-multiplied by GLOBE_RADIUS=256)
  let has_globe_mat = false
  let g_p0 = 0
  let g_p4 = 0
  let g_p8 = 0
  let g_p12 = 0
  let g_p1 = 0
  let g_p5 = 0
  let g_p9 = 0
  let g_p13 = 0
  let g_p3 = 0
  let g_p7 = 0
  let g_p11 = 0
  let g_p15 = 1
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

  //Hoisted pitched/rotated Mercator constants
  let m_world_size = 0
  let m_ws_over_360 = 0
  let m_c_lng = 0
  let m_c_merc_y = 0
  let m_cos_b = 1
  let m_sin_b = 0
  let m_cos_p = 1
  let m_sin_p = 0
  let m_d = 1.5*window_h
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

  let classifyIdx = function (arg0_idx: number, arg1_lat: number, arg2_lon: number): number {
    if (is_globe) {
      if (!skip_globe_bbox_precheck) {
        if (arg1_lat < bs || arg1_lat > bn)
          return 0
        if (!b_wrap) {
          if (arg2_lon < bw || arg2_lon > be)
            return 0
        } else if (arg2_lon < bw && arg2_lon > be) {
          return 0
        }
      }
      let g_arr = render_cache.globe_xyz
      let o3 = arg0_idx*3
      let ux: number
      let uy: number
      let uz: number
      if (g_arr && g_arr[o3] === g_arr[o3]) {
        ux = g_arr[o3]
        uy = g_arr[o3 + 1]
        uz = g_arr[o3 + 2]
      } else {
        g_arr = ensureCachedGlobeXYZ(render_cache, coords, arg0_idx)
        ux = g_arr[o3]
        uy = g_arr[o3 + 1]
        uz = g_arr[o3 + 2]
      }
      let v_globe_dot = 1.0
      if (cam_len > 0.001) {
        v_globe_dot = ux*cam_nx + uy*cam_ny + uz*cam_nz - horizon_dot
        if (v_globe_dot < -0.03)
          return 0
      }
      if (has_globe_mat) {
        let w_clip = g_p3*ux + g_p7*uy + g_p11*uz + g_p15
        if (w_clip === 0)
          return 0
        let inv_w = 1/w_clip
        let sx = (g_p0*ux + g_p4*uy + g_p8*uz + g_p12)*inv_w
        let sy = (g_p1*ux + g_p5*uy + g_p9*uz + g_p13)*inv_w
        if (sx !== sx || sy !== sy || sx < -bleed_px_x || sx > window_w + bleed_px_x || sy < -bleed_px_y || sy > window_h + bleed_px_y)
          return 0
        return (v_globe_dot >= -0.005 && sx >= 0 && sx <= window_w && sy >= 0 && sy <= window_h) ? 2 : 1
      }
      if (globe_viewport) {
        let proj = globe_viewport.project([arg2_lon, arg1_lat])
        let sx = proj[0]
        let sy = proj[1]
        if (!Number.isFinite(sx) || !Number.isFinite(sy))
          return 0
        if (sx < -bleed_px_x || sx > window_w + bleed_px_x || sy < -bleed_px_y || sy > window_h + bleed_px_y)
          return 0
        return (v_globe_dot >= -0.005 && sx >= 0 && sx <= window_w && sy >= 0 && sy <= window_h) ? 2 : 1
      }
      return (v_globe_dot >= -0.005) ? 2 : 1
    }

    if (arg1_lat < bs || arg1_lat > bn)
      return 0
    if (!b_wrap) {
      if (arg2_lon < bw || arg2_lon > be)
        return 0
    } else if (arg2_lon < bw && arg2_lon > be) {
      return 0
    }

    if (is_cartesian) {
      let px = arg2_lon
      let py = arg1_lat
      if (is_equal_earth) {
        let ee_arr = render_cache.ee_xy
        let o2 = arg0_idx*2
        if (ee_arr && ee_arr[o2] === ee_arr[o2]) {
          px = ee_arr[o2]
          py = ee_arr[o2 + 1]
        } else {
          ee_arr = ensureCachedEqualEarthXY(render_cache, coords, arg0_idx)
          px = ee_arr[o2]
          py = ee_arr[o2 + 1]
        }
      }
      if (px !== px || py !== py)
        return 0
      let sx = half_w + (px - target_x)*scale
      let sy = half_h - (py - target_y)*scale
      if (sx < -bleed_px_x || sx > window_w + bleed_px_x || sy < -bleed_px_y || sy > window_h + bleed_px_y)
        return 0
      return (sx >= 0 && sx <= window_w && sy >= 0 && sy <= window_h) ? 2 : 1
    }

    if (!mercator_needs_project) {
      if (arg1_lat < es || arg1_lat > en)
        return 1
      if (!e_wrap)
        return (arg2_lon >= ew && arg2_lon <= ee) ? 2 : 1
      return (arg2_lon >= ew || arg2_lon <= ee) ? 2 : 1
    }

    let d_lon = arg2_lon - m_c_lng
    if (d_lon > 180)
      d_lon -= 360
    else if (d_lon < -180)
      d_lon += 360
    let dx = d_lon*m_ws_over_360
    let dy = (getCachedMercatorY(render_cache, coords, arg0_idx) - m_c_merc_y)*m_world_size
    let x_rot = dx*m_cos_b + dy*m_sin_b
    let y_rot = -dx*m_sin_b + dy*m_cos_b
    let z_cam = m_d - y_rot*m_sin_p
    if (z_cam <= 1.0)
      return 0
    let inv_z = m_d/z_cam
    let sx = half_w + x_rot*inv_z
    let sy = half_h + y_rot*m_cos_p*inv_z
    if (sx < -bleed_px_x || sx > window_w + bleed_px_x || sy < -bleed_px_y || sy > window_h + bleed_px_y)
      return 0
    return (sx >= 0 && sx <= window_w && sy >= 0 && sy <= window_h) ? 2 : 1
  }

  //Spatial-grid accelerated screenspace selection
  if (grid && grid.grid_indices.length > 0 && n > 512) {
    let gi = grid.grid_indices
    let fine_offs = grid.fine_offs
    let fine_lens = grid.fine_lens
    let fine_has_cap = grid.fine_has_cap
    let fine_min_lat = grid.fine_min_lat
    let fine_max_lat = grid.fine_max_lat
    let fine_min_lon = grid.fine_min_lon
    let fine_max_lon = grid.fine_max_lon
    let macro_counts = grid.macro_counts
    let globe_centres = (is_globe && cam_len > 0.001) ? getGlobeGridCellCentres() : null
    let m_xyz = globe_centres ? globe_centres.macro_xyz : null
    let f_xyz = globe_centres ? globe_centres.fine_xyz : null

    //Classifies a fine cell using zero-trig precomputed boxes:
    //0 = completely outside bleed, 1 = boundary/straddling, 2 = strictly interior (guaranteed cls=2 for every city!)
    let classifyFineCell = function (arg0_fid: number): number {
      let lat0 = fine_min_lat[arg0_fid]
      let lat1 = fine_max_lat[arg0_fid]
      let lon0 = fine_min_lon[arg0_fid]
      let lon1 = fine_max_lon[arg0_fid]

      if (is_flat_merc) {
        if (lat1 < bs || lat0 > bn)
          return 0
        if (!b_wrap && (lon1 < bw || lon0 > be))
          return 0
        let lat_in_exact = lat0 >= es && lat1 <= en
        let lon_in_exact = !e_wrap ? (lon0 >= ew && lon1 <= ee) : (lon0 >= ew || lon1 <= ee)
        return (lat_in_exact && lon_in_exact) ? 2 : 1
      }
      if (is_cartesian && !is_equal_earth) {
        let sx0 = half_w + (lon0 - target_x)*scale
        let sx1 = half_w + (lon1 - target_x)*scale
        let sy0 = half_h - (lat1 - target_y)*scale
        let sy1 = half_h - (lat0 - target_y)*scale
        if (sx1 < -bleed_px_x || sx0 > window_w + bleed_px_x || sy1 < -bleed_px_y || sy0 > window_h + bleed_px_y)
          return 0
        return (sx0 >= 0 && sx1 <= window_w && sy0 >= 0 && sy1 <= window_h) ? 2 : 1
      }
      if (is_equal_earth) {
        let eb = ensureFineCellEEBox(render_cache, grid, arg0_fid)
        let eo = arg0_fid*4
        let min_sx = half_w + (eb[eo] - target_x)*scale
        let max_sx = half_w + (eb[eo + 1] - target_x)*scale
        let min_sy = half_h - (eb[eo + 3] - target_y)*scale
        let max_sy = half_h - (eb[eo + 2] - target_y)*scale
        if (max_sx < -bleed_px_x - ee_margin || min_sx > window_w + bleed_px_x + ee_margin || max_sy < -bleed_px_y - ee_margin || min_sy > window_h + bleed_px_y + ee_margin)
          return 0
        if (min_sx >= ee_margin && max_sx <= window_w - ee_margin && min_sy >= ee_margin && max_sy <= window_h - ee_margin) {
          let bbox_ok = lat0 >= bs && lat1 <= bn && (!b_wrap ? (lon0 >= bw && lon1 <= be) : (lon0 >= bw || lon1 <= be))
          if (bbox_ok)
            return 2
        }
        return 1
      }
      if (is_globe && has_globe_mat) {
        let gc = ensureFineCellGlobeCorners(render_cache, grid, arg0_fid)
        let go = arg0_fid*12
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
          let vdot = cam_len > 0.001 ? (ux*cam_nx + uy*cam_ny + uz*cam_nz - horizon_dot) : 1.0
          if (vdot < min_dot)
            min_dot = vdot
          if (vdot > max_dot)
            max_dot = vdot
          let w_clip = g_p3*ux + g_p7*uy + g_p11*uz + g_p15
          if (w_clip <= 1e-6) {
            all_ok = false
          } else {
            let inv_w = 1/w_clip
            let csx = (g_p0*ux + g_p4*uy + g_p8*uz + g_p12)*inv_w
            let csy = (g_p1*ux + g_p5*uy + g_p9*uz + g_p13)*inv_w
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
        if (all_ok && min_dot >= 0.04 && (max_sx - min_sx) < window_w*0.5 && (max_sy - min_sy) < window_h*0.5) {
          if (max_sx < -bleed_px_x - 8 || min_sx > window_w + bleed_px_x + 8 || max_sy < -bleed_px_y - 8 || min_sy > window_h + bleed_px_y + 8)
            return 0
          if (min_sx >= 8 && max_sx <= window_w - 8 && min_sy >= 8 && max_sy <= window_h - 8) {
            let bbox_ok = skip_globe_bbox_precheck || (lat0 >= bs && lat1 <= bn && (!b_wrap ? (lon0 >= bw && lon1 <= be) : (lon0 >= bw || lon1 <= be)))
            if (bbox_ok)
              return 2
          }
        }
        return 1
      }
      return 1
    }

    let min_cy: number
    let max_cy: number
    let lon_r0_min: number
    let lon_r0_max: number
    let lon_r1_min = 1
    let lon_r1_max = 0
    if (is_globe && skip_globe_bbox_precheck) {
      min_cy = 0
      max_cy = CULL_FINE_ROWS - 1
      lon_r0_min = 0
      lon_r0_max = CULL_FINE_COLS - 1
    } else {
      min_cy = Math.max(0, Math.min(CULL_FINE_ROWS - 1, Math.floor((bs + 90)*0.5)))
      max_cy = Math.max(0, Math.min(CULL_FINE_ROWS - 1, Math.floor((bn + 90)*0.5)))
      let raw_cx0 = Math.max(0, Math.min(CULL_FINE_COLS - 1, Math.floor((bw + 180)*0.5)))
      let raw_cx1 = Math.max(0, Math.min(CULL_FINE_COLS - 1, Math.floor((be + 180)*0.5)))
      if (!b_wrap) {
        lon_r0_min = raw_cx0
        lon_r0_max = raw_cx1
      } else {
        lon_r0_min = raw_cx0
        lon_r0_max = CULL_FINE_COLS - 1
        lon_r1_min = 0
        lon_r1_max = raw_cx1
      }
    }

    let min_my = (min_cy*0.2) | 0
    let max_my = (max_cy*0.2) | 0
    let range_count = lon_r1_min <= lon_r1_max ? 2 : 1

    if (max_cities <= 0) {
      if (cull_out_buf.length < n)
        cull_out_buf = new Uint32Array(Math.max(n, cull_out_buf.length*2))
      let out_buf = cull_out_buf
      let out_len = 0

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
                let fo = fine_offs[fid]
                let cell_cls = classifyFineCell(fid)
                if (cell_cls === 0)
                  continue
                if (cell_cls === 2) {
                  out_buf.set(gi.subarray(fo, fo + fl), out_len)
                  out_len += fl
                  on_screen_count += fl
                  continue
                }
                if (is_flat_merc) {
                  for (let k = 0; k < fl; k++) {
                    let s_idx = gi[fo + k]
                    let clat = coords[s_idx*2]
                    let clon = coords[s_idx*2 + 1]
                    if (clat < bs || clat > bn)
                      continue
                    if (!b_wrap) {
                      if (clon < bw || clon > be)
                        continue
                    } else if (clon < bw && clon > be) {
                      continue
                    }
                    out_buf[out_len++] = s_idx
                    if (clat >= es && clat <= en && (!e_wrap ? (clon >= ew && clon <= ee) : (clon >= ew || clon <= ee)))
                      on_screen_count++
                  }
                } else {
                  for (let k = 0; k < fl; k++) {
                    let s_idx = gi[fo + k]
                    let cls = classifyIdx(s_idx, coords[s_idx*2], coords[s_idx*2 + 1])
                    if (cls === 2) {
                      out_buf[out_len++] = s_idx
                      on_screen_count++
                    } else if (cls === 1) {
                      out_buf[out_len++] = s_idx
                    }
                  }
                }
              }
            }
          }
        }
      }

      return {
        on_screen_count,
        selected_idxs: new Uint32Array(out_buf.subarray(0, out_len)),
      }
    }

    //Bounded max_cities > 0: k-way fine-cell max-heap with off-screen cell pruning,
    //instant interior-cell drop once on_screen_count === max_cities, and root second-max batching!
    let heap_size = 0
    ensureCullHeapCapacity(4096)
    let h_cap = cull_heap_cap
    let h_cls = cull_heap_cls
    let h_end = cull_heap_end
    let h_pop = cull_heap_pop
    let h_pos = cull_heap_pos
    let h_sidx = cull_heap_sidx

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
              let cell_cls = classifyFineCell(fid)
              if (cell_cls === 0)
                continue
              if (heap_size + 2 >= h_pos.length) {
                ensureCullHeapCapacity(heap_size + 1024)
                h_cap = cull_heap_cap
                h_cls = cull_heap_cls
                h_end = cull_heap_end
                h_pop = cull_heap_pop
                h_pos = cull_heap_pos
                h_sidx = cull_heap_sidx
              }
              let fo = fine_offs[fid]
              let fe = fo + fl
              if (!preserve_capitals && fine_has_cap[fid] === 1) {
                let split = fo
                for (; split < fe && is_cap[gi[split]] === 1;)
                  split++
                if (split > fo) {
                  let s0 = gi[fo]
                  h_pos[heap_size] = fo
                  h_end[heap_size] = split
                  h_sidx[heap_size] = s0
                  h_cap[heap_size] = 0
                  h_pop[heap_size] = pops[s0]
                  h_cls[heap_size] = cell_cls
                  heap_size++
                }
                if (split < fe) {
                  let s1 = gi[split]
                  h_pos[heap_size] = split
                  h_end[heap_size] = fe
                  h_sidx[heap_size] = s1
                  h_cap[heap_size] = 0
                  h_pop[heap_size] = pops[s1]
                  h_cls[heap_size] = cell_cls
                  heap_size++
                }
              } else {
                let s0 = gi[fo]
                h_pos[heap_size] = fo
                h_end[heap_size] = fe
                h_sidx[heap_size] = s0
                h_cap[heap_size] = preserve_capitals ? is_cap[s0] : 0
                h_pop[heap_size] = pops[s0]
                h_cls[heap_size] = cell_cls
                heap_size++
              }
            }
          }
        }
      }
    }

    for (let start = (heap_size >>> 1) - 1; start >= 0; start--)
      siftDownCullHeap(start, heap_size, h_pos[start], h_end[start], h_sidx[start], h_cap[start], h_pop[start], h_cls[start])

    let max_total = max_cities + max_bleed
    let out_idxs = new Uint32Array(Math.min(n, max_total))
    let out_len = 0
    let bleed_count = 0

    for (; heap_size > 0 && (on_screen_count < max_cities || bleed_count < max_bleed);) {
      let cell_cls = h_cls[0]

      //Once visible screen budget is full, drop strictly-interior cells in O(1) instead of popping & discarding thousands of cities!
      if (on_screen_count >= max_cities && cell_cls === 2) {
        heap_size--
        if (heap_size === 0)
          break
        siftDownCullHeap(0, heap_size, h_pos[heap_size], h_end[heap_size], h_sidx[heap_size], h_cap[heap_size], h_pop[heap_size], h_cls[heap_size])
        continue
      }

      let cur_pos = h_pos[0]
      let end_pos = h_end[0]

      //Root second-max peek to avoid sifting when consecutive items stay >= max(heap[1], heap[2])
      let next_cap = -1
      let next_pop = -1
      if (heap_size > 1) {
        let best_ch = 1
        if (heap_size > 2) {
          let rc = h_cap[2]
          let lc = h_cap[1]
          if (rc > lc || (rc === lc && h_pop[2] > h_pop[1]))
            best_ch = 2
        }
        next_cap = h_cap[best_ch]
        next_pop = h_pop[best_ch]
      }

      if (cell_cls === 2) {
        for (; cur_pos < end_pos && on_screen_count < max_cities;) {
          let s_idx = gi[cur_pos]
          out_idxs[out_len++] = s_idx
          on_screen_count++
          cur_pos++
          if (cur_pos >= end_pos || on_screen_count >= max_cities)
            break
          let ns = gi[cur_pos]
          let nc = preserve_capitals ? is_cap[ns] : 0
          let np = pops[ns]
          if (nc < next_cap || (nc === next_cap && np < next_pop))
            break
        }
      } else {
        for (; cur_pos < end_pos && (on_screen_count < max_cities || bleed_count < max_bleed);) {
          let s_idx = gi[cur_pos]
          let cls = classifyIdx(s_idx, coords[s_idx*2], coords[s_idx*2 + 1])
          if (cls === 2) {
            if (on_screen_count < max_cities) {
              out_idxs[out_len++] = s_idx
              on_screen_count++
            }
          } else if (cls === 1) {
            if (bleed_count < max_bleed) {
              out_idxs[out_len++] = s_idx
              bleed_count++
            }
          }
          cur_pos++
          if (cur_pos >= end_pos || (on_screen_count >= max_cities && bleed_count >= max_bleed))
            break
          let ns = gi[cur_pos]
          let nc = preserve_capitals ? is_cap[ns] : 0
          let np = pops[ns]
          if (nc < next_cap || (nc === next_cap && np < next_pop))
            break
        }
      }

      if (cur_pos < end_pos && !(on_screen_count >= max_cities && cell_cls === 2)) {
        let ns = gi[cur_pos]
        siftDownCullHeap(0, heap_size, cur_pos, end_pos, ns, preserve_capitals ? is_cap[ns] : 0, pops[ns], cell_cls)
      } else {
        heap_size--
        if (heap_size === 0)
          break
        siftDownCullHeap(0, heap_size, h_pos[heap_size], h_end[heap_size], h_sidx[heap_size], h_cap[heap_size], h_pop[heap_size], h_cls[heap_size])
      }
    }

    return {
      on_screen_count,
      selected_idxs: out_idxs.subarray(0, out_len),
    }
  }

  //Fallback linear path for small slices or slices without a spatial grid
  let selected_list: number[] = []
  let bleed_count = 0
  let use_cap_stamp = Boolean(preserve_capitals && max_cities > 0)
  let stamp_ctx = use_cap_stamp ? acquireCullSelStamp(n) : null
  let sel_flags = stamp_ctx ? stamp_ctx.stamp : null
  let sel_gen = stamp_ctx ? stamp_ctx.gen : 0

  if (sel_flags) {
    for (let i = 0; i < n; i++) {
      if (on_screen_count >= max_cities && bleed_count >= max_bleed)
        break
      if (is_cap[i] !== 1)
        continue
      let lat = coords[i*2]
      let lon = coords[i*2 + 1]
      let pop = pops[i]
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
        continue
      let cls = classifyIdx(i, lat, lon)
      if (cls === 2 && on_screen_count < max_cities) {
        sel_flags[i] = sel_gen
        selected_list.push(i)
        on_screen_count++
      } else if (cls === 1 && bleed_count < max_bleed) {
        sel_flags[i] = sel_gen
        selected_list.push(i)
        bleed_count++
      }
    }
  }

  for (let i = 0; i < n; i++) {
    if (max_cities > 0 && on_screen_count >= max_cities && bleed_count >= max_bleed)
      break
    if (sel_flags && sel_flags[i] === sel_gen)
      continue
    let lat = coords[i*2]
    let lon = coords[i*2 + 1]
    let pop = pops[i]
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
      continue
    let cls = classifyIdx(i, lat, lon)
    if (cls === 2) {
      if (max_cities > 0 && on_screen_count >= max_cities)
        continue
      selected_list.push(i)
      on_screen_count++
    } else if (cls === 1) {
      if (max_cities > 0 && bleed_count >= max_bleed)
        continue
      selected_list.push(i)
      bleed_count++
    }
  }

  //Return statement
  return {
    on_screen_count,
    selected_idxs: new Uint32Array(selected_list),
  }
}
