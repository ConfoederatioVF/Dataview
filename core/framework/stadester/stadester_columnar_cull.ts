import { computeViewportBoundingBox } from './stadester_heuristics.ts'
import {
  ensureCachedEqualEarthXY,
  ensureCachedGlobeXYZ,
  getCachedMercatorY,
  getGlobeGridCellCentres,
  getRegisteredSliceSpatialGrid,
  getSliceRenderCache,
  type SliceRenderCache,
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
  bleedScale?: number
  globeViewport?: any
  maxCities: number
  projection: string
  showCapitals: boolean
  viewState: any
  windowH: number
  windowW: number
}

export interface ColumnarScreenspaceResult {
  cap_run_end?: number
  is_two_desc_runs?: boolean
  on_screen_count: number
  selected_idxs: Uint32Array
}

interface CullState {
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

let CULL_DEG_TO_RAD = Math.PI/180
let CULL_FINE_COLS = 180
let CULL_FINE_ROWS = 90
let CULL_MACRO_COLS = 36

let cull_cell_cls = new Uint8Array(16384)
let cull_cell_fid = new Int32Array(16384)
let cull_heap_cap = new Uint8Array(16384)
let cull_heap_cls = new Uint8Array(16384)
let cull_heap_end = new Int32Array(16384)
let cull_heap_pop = new Float32Array(16384)
let cull_heap_pos = new Int32Array(16384)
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
 * Advances a fine-cell slice `[arg2_fo, arg3_fe)` past leading capitals and past all non-capitals
 * with `s_idx <= arg4_scan_i` via binary search (valid whenever `grid.is_non_cap_desc === true`).
 *
 * @param {Uint32Array} arg0_gi
 * @param {Uint8Array} arg1_is_cap
 * @param {number} arg2_fo
 * @param {number} arg3_fe
 * @param {number} arg4_scan_i
 *
 * @returns {number}
 */
function advanceNonCapCellPos (
  arg0_gi: Uint32Array,
  arg1_is_cap: Uint8Array,
  arg2_fo: number,
  arg3_fe: number,
  arg4_scan_i: number
): number {
  //Convert from parameters
  let fe = arg3_fe
  let gi = arg0_gi
  let is_cap = arg1_is_cap
  let lo = arg2_fo
  let scan_i = arg4_scan_i

  //Function body
  for (; lo < fe && is_cap[gi[lo]] === 1;)
    lo++
  if (scan_i < 0 || lo >= fe)
    return lo
  let hi = fe
  for (; lo < hi;) {
    let mid = (lo + hi) >>> 1
    if (gi[mid] <= scan_i)
      lo = mid + 1
    else
      hi = mid
  }

  //Return statement
  return lo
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
function classifyFineCellInCull (arg0_st: CullState, arg1_fid: number): number {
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
    return (lat_in_exact && lon_in_exact) ? 2 : 1
  }
  if (st.is_cartesian && !st.is_equal_earth) {
    let sx0 = st.half_w + (lon0 - st.target_x)*st.scale
    let sx1 = st.half_w + (lon1 - st.target_x)*st.scale
    let sy0 = st.half_h - (lat1 - st.target_y)*st.scale
    let sy1 = st.half_h - (lat0 - st.target_y)*st.scale
    if (sx1 < -st.bleed_px_x || sx0 > st.window_w + st.bleed_px_x || sy1 < -st.bleed_px_y || sy0 > st.window_h + st.bleed_px_y)
      return 0
    return (sx0 >= 0 && sx1 <= st.window_w && sy0 >= 0 && sy1 <= st.window_h) ? 2 : 1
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
      if (bbox_ok)
        return 2
    }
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
        if (bbox_ok)
          return 2
      }
    }
    return 1
  }

  //Return statement
  return 1
}


/**
 * Classifies one settlement index into `0` (outside), `1` (bleed ring), or `2` (on-screen)
 * without allocating a closure context.
 *
 * @param {CullState} arg0_st
 * @param {number} arg1_idx
 * @param {number} arg2_lat
 * @param {number} arg3_lon
 *
 * @returns {number}
 */
function classifyPointInCull (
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
      if (!st.b_wrap) {
        if (lon < st.bw || lon > st.be)
          return 0
      } else if (lon < st.bw && lon > st.be) {
        return 0
      }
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
  if (!st.b_wrap) {
    if (lon < st.bw || lon > st.be)
      return 0
  } else if (lon < st.bw && lon > st.be) {
    return 0
  }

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
    if (!st.e_wrap)
      return (lon >= st.ew && lon <= st.ee) ? 2 : 1
    return (lon >= st.ew || lon <= st.ee) ? 2 : 1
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
  n_cap.set(cull_heap_cap)
  n_cls.set(cull_heap_cls)
  n_end.set(cull_heap_end)
  n_pop.set(cull_heap_pop)
  n_pos.set(cull_heap_pos)
  cull_heap_cap = n_cap
  cull_heap_cls = n_cls
  cull_heap_end = n_end
  cull_heap_pop = n_pop
  cull_heap_pos = n_pos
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
  arg4_cap: number,
  arg5_pop: number,
  arg6_cls: number
): void {
  let cur = arg0_start
  let h_cap = cull_heap_cap
  let h_cls = cull_heap_cls
  let h_end = cull_heap_end
  let h_pop = cull_heap_pop
  let h_pos = cull_heap_pos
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
    if (arg4_cap > bc || (arg4_cap === bc && arg5_pop >= h_pop[best]))
      break
    h_pos[cur] = h_pos[best]
    h_end[cur] = h_end[best]
    h_cap[cur] = bc
    h_pop[cur] = h_pop[best]
    h_cls[cur] = h_cls[best]
    cur = best
  }
  h_pos[cur] = arg2_pos
  h_end[cur] = arg3_end
  h_cap[cur] = arg4_cap
  h_pop[cur] = arg5_pop
  h_cls[cur] = arg6_cls
}


/**
 * Selects visible screenspace indices directly from a `StadesterColumnarSlice` without creating JS objects
 * or nested closure contexts. Uses zero-trig cached fine-cell box classification, conservative interior bulk copy,
 * L1-cache sequential scan for wide/regional zooms, and a root-batched k-way fine-cell heap for deep zooms.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {Uint8Array} arg1_is_cap
 * @param {ColumnarScreenspaceOptions} arg2_req
 * @param {ColumnarSpatialGrid} [arg3_grid]
 *
 * @returns {ColumnarScreenspaceResult}
 */
export function selectColumnarScreenspaceIndices (
  arg0_slice: StadesterColumnarSlice,
  arg1_is_cap: Uint8Array,
  arg2_req: ColumnarScreenspaceOptions,
  arg3_grid?: ColumnarSpatialGrid
): ColumnarScreenspaceResult {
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
    let cap_run_end = 0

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
      cap_run_end = on_screen_count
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

    let guaranteed_runs = Boolean(grid && grid.is_non_cap_desc && use_cap_stamp)
    return {
      cap_run_end: guaranteed_runs ? cap_run_end : undefined,
      is_two_desc_runs: guaranteed_runs ? true : undefined,
      on_screen_count,
      selected_idxs: out_idxs.subarray(0, on_screen_count),
    }
  }

  let bleed_scale = (req.bleedScale && req.bleedScale > 1.0) ? req.bleedScale : 1.08
  let bleed_bbox = computeViewportBoundingBox(view_state, projection, window_w, window_h, bleed_scale)
  let bleed_px_x = window_w*Math.max(0.08, (bleed_scale - 1.0)*0.5)
  let bleed_px_y = window_h*Math.max(0.08, (bleed_scale - 1.0)*0.5)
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

  let st: CullState = {
    b_wrap, be, bleed_px_x, bleed_px_y, bn, bs, bw,
    cam_len, cam_nx, cam_ny, cam_nz, coords,
    e_wrap, ee, ee_margin, en, es, ew,
    fine_max_lat: grid ? grid.fine_max_lat : null,
    fine_max_lon: grid ? grid.fine_max_lon : null,
    fine_min_lat: grid ? grid.fine_min_lat : null,
    fine_min_lon: grid ? grid.fine_min_lon : null,
    g_p0, g_p1, g_p11, g_p12, g_p13, g_p15, g_p3, g_p4, g_p5, g_p7, g_p8, g_p9,
    globe_viewport, grid, half_h, half_w, has_globe_mat, horizon_dot,
    is_cartesian, is_equal_earth, is_flat_merc, is_globe,
    m_c_lng, m_c_merc_y, m_cos_b, m_cos_p, m_d, m_sin_b, m_sin_p, m_world_size, m_ws_over_360,
    mercator_needs_project, render_cache, scale, skip_globe_bbox_precheck,
    target_x, target_y, window_h, window_w,
  }

  //Spatial-grid accelerated screenspace selection
  if (grid && grid.grid_indices.length > 0 && n > 512) {
    let gi = grid.grid_indices
    let g_coords = grid.grid_coords
    let g_pops = grid.grid_pops
    let fine_offs = grid.fine_offs
    let fine_lens = grid.fine_lens
    let fine_has_cap = grid.fine_has_cap
    let macro_counts = grid.macro_counts
    let globe_centres = (is_globe && cam_len > 0.001) ? getGlobeGridCellCentres() : null
    let m_xyz = globe_centres ? globe_centres.macro_xyz : null
    let f_xyz = globe_centres ? globe_centres.fine_xyz : null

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

    //Fast macro-cell density pre-check ONLY for wide/continental viewports (>= 450 sq deg) where
    //10x10 macro cells approximate viewport area accurately: avoids classifying 500-2000 fine cells!
    let vp_area_deg = (is_globe && skip_globe_bbox_precheck) ? 64800 : (Math.max(0, bn - bs)*getBBoxLonSpan(bw, be))
    let seq_frac = (is_flat_merc || (is_cartesian && !is_equal_earth)) ? 0.12 : 0.16
    let macro_cand_pts = 0
    if (max_cities > 0 && preserve_capitals && grid.is_non_cap_desc && vp_area_deg >= 450) {
      for (let my = min_my; my <= max_my; my++) {
        for (let r = 0; r < range_count; r++) {
          let min_mx = ((r === 0 ? lon_r0_min : lon_r1_min)*0.2) | 0
          let max_mx = ((r === 0 ? lon_r0_max : lon_r1_max)*0.2) | 0
          for (let mx = min_mx; mx <= max_mx; mx++) {
            let mid = my*CULL_MACRO_COLS + mx
            let mc = macro_counts[mid]
            if (mc === 0)
              continue
            if (m_xyz) {
              let mo = mid*3
              if ((m_xyz[mo]*cam_nx + m_xyz[mo + 1]*cam_ny + m_xyz[mo + 2]*cam_nz - horizon_dot) < -0.17)
                continue
            }
            macro_cand_pts += mc
          }
        }
      }
    }

    let max_total = max_cities > 0 ? (max_cities + max_bleed) : n
    let seq_out_idxs: Uint32Array | null = null
    let seq_out_len = 0
    let seq_bleed_count = 0
    let seq_cap_run_end = 0
    let seq_scan_i = -1
    let did_seq_scan = false

    if (max_cities > 0 && preserve_capitals && grid.is_non_cap_desc && vp_area_deg >= 450 && macro_cand_pts > max_cities && macro_cand_pts >= n*seq_frac) {
      did_seq_scan = true
      seq_out_idxs = new Uint32Array(Math.min(n, max_total))
      let caps = grid.cap_indices
      for (let i = 0; i < caps.length && on_screen_count < max_cities; i++) {
        let ci = caps[i]
        let cls = classifyPointInCull(st, ci, coords[ci*2], coords[ci*2 + 1])
        if (cls === 2) {
          seq_out_idxs[seq_out_len++] = ci
          on_screen_count++
        } else if (cls === 1 && seq_bleed_count < max_bleed) {
          seq_out_idxs[seq_out_len++] = ci
          seq_bleed_count++
        }
      }
      seq_cap_run_end = seq_out_len

      let scan_limit = Math.min(n, max_cities*9)
      if (on_screen_count < max_cities) {
        if (is_flat_merc) {
          for (let i = 0; i < scan_limit; i++) {
            seq_scan_i = i
            if (is_cap[i] === 1)
              continue
            let clat = coords[i*2]
            if (!(clat >= bs && clat <= bn))
              continue
            let clon = coords[i*2 + 1]
            if (!b_wrap ? (clon < bw || clon > be) : (clon < bw && clon > be))
              continue
            if (!(pops[i] >= 0.01))
              continue
            if (clat >= es && clat <= en && (!e_wrap ? (clon >= ew && clon <= ee) : (clon >= ew || clon <= ee))) {
              seq_out_idxs[seq_out_len++] = i
              on_screen_count++
              if (on_screen_count >= max_cities)
                break
            } else if (seq_bleed_count < max_bleed) {
              seq_out_idxs[seq_out_len++] = i
              seq_bleed_count++
            }
          }
        } else if (is_cartesian && !is_equal_earth) {
          for (let i = 0; i < scan_limit; i++) {
            seq_scan_i = i
            if (is_cap[i] === 1)
              continue
            let clat = coords[i*2]
            if (!(clat >= bs && clat <= bn))
              continue
            let clon = coords[i*2 + 1]
            if (!b_wrap ? (clon < bw || clon > be) : (clon < bw && clon > be))
              continue
            if (!(pops[i] >= 0.01))
              continue
            let sx = half_w + (clon - target_x)*scale
            let sy = half_h - (clat - target_y)*scale
            if (sx < -bleed_px_x || sx > window_w + bleed_px_x || sy < -bleed_px_y || sy > window_h + bleed_px_y)
              continue
            if (sx >= 0 && sx <= window_w && sy >= 0 && sy <= window_h) {
              seq_out_idxs[seq_out_len++] = i
              on_screen_count++
              if (on_screen_count >= max_cities)
                break
            } else if (seq_bleed_count < max_bleed) {
              seq_out_idxs[seq_out_len++] = i
              seq_bleed_count++
            }
          }
        } else {
          let do_bbox_pre = !(is_globe && skip_globe_bbox_precheck)
          for (let i = 0; i < scan_limit; i++) {
            seq_scan_i = i
            if (is_cap[i] === 1)
              continue
            let clat = coords[i*2]
            let clon = coords[i*2 + 1]
            if (do_bbox_pre) {
              if (!(clat >= bs && clat <= bn))
                continue
              if (!b_wrap ? (clon < bw || clon > be) : (clon < bw && clon > be))
                continue
            } else if (!(clat === clat && clon === clon)) {
              continue
            }
            if (!(pops[i] >= 0.01))
              continue
            let cls = classifyPointInCull(st, i, clat, clon)
            if (cls === 2) {
              seq_out_idxs[seq_out_len++] = i
              on_screen_count++
              if (on_screen_count >= max_cities)
                break
            } else if (cls === 1 && seq_bleed_count < max_bleed) {
              seq_out_idxs[seq_out_len++] = i
              seq_bleed_count++
            }
          }
        }
      }

      if (on_screen_count >= max_cities || seq_scan_i >= n - 1) {
        return {
          cap_run_end: seq_cap_run_end,
          is_two_desc_runs: true,
          on_screen_count,
          selected_idxs: seq_out_idxs.subarray(0, seq_out_len),
        }
      }
    }

    let cell_count = 0
    let interior_pts = 0
    let total_cand_pts = 0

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
              cull_cell_fid[cell_count] = fid
              cull_cell_cls[cell_count] = cell_cls
              cell_count++
              total_cand_pts += fl
              if (cell_cls === 2)
                interior_pts += fl
            }
          }
        }
      }
    }

    //Unbounded (maxCities <= 0) OR trivially below both budgets: direct zero-heap bulk copy!
    let fits_all_without_cap = Boolean(max_cities <= 0 || (!did_seq_scan && total_cand_pts <= max_cities && (total_cand_pts - interior_pts) <= max_bleed))
    if (fits_all_without_cap) {
      if (cull_out_buf.length < n)
        cull_out_buf = new Uint32Array(Math.max(n, cull_out_buf.length*2))
      let out_buf = cull_out_buf
      let out_len = 0

      for (let c = 0; c < cell_count; c++) {
        let fid = cull_cell_fid[c]
        let cell_cls = cull_cell_cls[c]
        let fo = fine_offs[fid]
        let fl = fine_lens[fid]
        if (cell_cls === 2) {
          out_buf.set(gi.subarray(fo, fo + fl), out_len)
          out_len += fl
          on_screen_count += fl
          continue
        }
        if (is_flat_merc) {
          for (let k = fo, ke = fo + fl; k < ke; k++) {
            let clat = g_coords[k*2]
            let clon = g_coords[k*2 + 1]
            if (clat < bs || clat > bn)
              continue
            if (!b_wrap ? (clon < bw || clon > be) : (clon < bw && clon > be))
              continue
            out_buf[out_len++] = gi[k]
            if (clat >= es && clat <= en && (!e_wrap ? (clon >= ew && clon <= ee) : (clon >= ew || clon <= ee)))
              on_screen_count++
          }
        } else {
          for (let k = fo, ke = fo + fl; k < ke; k++) {
            let s_idx = gi[k]
            let cls = classifyPointInCull(st, s_idx, g_coords[k*2], g_coords[k*2 + 1])
            if (cls === 2) {
              out_buf[out_len++] = s_idx
              on_screen_count++
            } else if (cls === 1) {
              out_buf[out_len++] = s_idx
            }
          }
        }
      }

      return {
        is_two_desc_runs: false,
        on_screen_count,
        selected_idxs: new Uint32Array(out_buf.subarray(0, out_len)),
      }
    }

    //Bounded max_cities > 0: finish via root-batched k-way fine-cell max-heap!
    let out_idxs = seq_out_idxs ?? new Uint32Array(Math.min(n, max_total))
    let out_len = seq_out_len
    let bleed_count = seq_bleed_count
    let cap_run_end = seq_cap_run_end
    let heap_size = 0
    ensureCullHeapCapacity(Math.max(4096, cell_count*2 + 16))
    let h_cap = cull_heap_cap
    let h_cls = cull_heap_cls
    let h_end = cull_heap_end
    let h_pop = cull_heap_pop
    let h_pos = cull_heap_pos

    if (did_seq_scan) {
      for (let c = 0; c < cell_count; c++) {
        let fid = cull_cell_fid[c]
        let fo = fine_offs[fid]
        let fe = fo + fine_lens[fid]
        let pos = advanceNonCapCellPos(gi, is_cap, fo, fe, seq_scan_i)
        if (pos >= fe)
          continue
        h_pos[heap_size] = pos
        h_end[heap_size] = fe
        h_cap[heap_size] = 0
        h_pop[heap_size] = g_pops[pos]
        h_cls[heap_size] = cull_cell_cls[c]
        heap_size++
      }
    } else {
      for (let c = 0; c < cell_count; c++) {
        let fid = cull_cell_fid[c]
        let cell_cls = cull_cell_cls[c]
        let fo = fine_offs[fid]
        let fe = fo + fine_lens[fid]
        let has_c = fine_has_cap[fid] === 1
        if (!preserve_capitals && has_c) {
          let split = fo
          for (; split < fe && is_cap[gi[split]] === 1;)
            split++
          if (split > fo) {
            h_pos[heap_size] = fo
            h_end[heap_size] = split
            h_cap[heap_size] = 0
            h_pop[heap_size] = g_pops[fo]
            h_cls[heap_size] = cell_cls
            heap_size++
          }
          if (split < fe) {
            h_pos[heap_size] = split
            h_end[heap_size] = fe
            h_cap[heap_size] = 0
            h_pop[heap_size] = g_pops[split]
            h_cls[heap_size] = cell_cls
            heap_size++
          }
        } else {
          let s0 = gi[fo]
          h_pos[heap_size] = fo
          h_end[heap_size] = fe
          h_cap[heap_size] = (preserve_capitals && has_c) ? is_cap[s0] : 0
          h_pop[heap_size] = g_pops[fo]
          h_cls[heap_size] = cell_cls | ((preserve_capitals && has_c) ? 4 : 0)
          heap_size++
        }
      }
    }

    for (let start = (heap_size >>> 1) - 1; start >= 0; start--)
      siftDownCullHeap(start, heap_size, h_pos[start], h_end[start], h_cap[start], h_pop[start], h_cls[start])

    for (; heap_size > 0 && on_screen_count < max_cities;) {
      let raw_cls = h_cls[0]
      let cell_cls = raw_cls & 3
      let cell_has_c = (raw_cls & 4) !== 0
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
        if (!cell_has_c) {
          for (; cur_pos < end_pos && on_screen_count < max_cities;) {
            out_idxs[out_len++] = gi[cur_pos]
            on_screen_count++
            cur_pos++
            if (cur_pos >= end_pos || on_screen_count >= max_cities || next_cap > 0 || g_pops[cur_pos] < next_pop)
              break
          }
        } else {
          for (; cur_pos < end_pos && on_screen_count < max_cities;) {
            let s_idx = gi[cur_pos]
            if (is_cap[s_idx] === 1)
              cap_run_end = out_len + 1
            out_idxs[out_len++] = s_idx
            on_screen_count++
            cur_pos++
            if (cur_pos >= end_pos || on_screen_count >= max_cities)
              break
            let nc = is_cap[gi[cur_pos]]
            let np = g_pops[cur_pos]
            if (nc < next_cap || (nc === next_cap && np < next_pop))
              break
          }
        }
      } else if (is_flat_merc) {
        for (; cur_pos < end_pos && on_screen_count < max_cities;) {
          let clat = g_coords[cur_pos*2]
          let clon = g_coords[cur_pos*2 + 1]
          if (clat >= bs && clat <= bn && (!b_wrap ? (clon >= bw && clon <= be) : (clon >= bw || clon <= be))) {
            let s_idx = gi[cur_pos]
            if (clat >= es && clat <= en && (!e_wrap ? (clon >= ew && clon <= ee) : (clon >= ew || clon <= ee))) {
              if (cell_has_c && is_cap[s_idx] === 1)
                cap_run_end = out_len + 1
              out_idxs[out_len++] = s_idx
              on_screen_count++
            } else if (bleed_count < max_bleed) {
              if (cell_has_c && is_cap[s_idx] === 1)
                cap_run_end = out_len + 1
              out_idxs[out_len++] = s_idx
              bleed_count++
            }
          }
          cur_pos++
          if (cur_pos >= end_pos || on_screen_count >= max_cities)
            break
          let nc = cell_has_c ? is_cap[gi[cur_pos]] : 0
          let np = g_pops[cur_pos]
          if (nc < next_cap || (nc === next_cap && np < next_pop))
            break
        }
      } else {
        for (; cur_pos < end_pos && on_screen_count < max_cities;) {
          let s_idx = gi[cur_pos]
          let cls = classifyPointInCull(st, s_idx, g_coords[cur_pos*2], g_coords[cur_pos*2 + 1])
          if (cls === 2) {
            if (cell_has_c && is_cap[s_idx] === 1)
              cap_run_end = out_len + 1
            out_idxs[out_len++] = s_idx
            on_screen_count++
          } else if (cls === 1 && bleed_count < max_bleed) {
            if (cell_has_c && is_cap[s_idx] === 1)
              cap_run_end = out_len + 1
            out_idxs[out_len++] = s_idx
            bleed_count++
          }
          cur_pos++
          if (cur_pos >= end_pos || on_screen_count >= max_cities)
            break
          let nc = cell_has_c ? is_cap[gi[cur_pos]] : 0
          let np = g_pops[cur_pos]
          if (nc < next_cap || (nc === next_cap && np < next_pop))
            break
        }
      }

      if (cur_pos < end_pos) {
        let nc = cell_has_c ? is_cap[gi[cur_pos]] : 0
        siftDownCullHeap(0, heap_size, cur_pos, end_pos, nc, g_pops[cur_pos], raw_cls)
      } else {
        heap_size--
        if (heap_size === 0)
          break
        siftDownCullHeap(0, heap_size, h_pos[heap_size], h_end[heap_size], h_cap[heap_size], h_pop[heap_size], h_cls[heap_size])
      }
    }

    return {
      cap_run_end: preserve_capitals ? cap_run_end : 0,
      is_two_desc_runs: true,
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
      if (on_screen_count >= max_cities)
        break
      if (is_cap[i] !== 1)
        continue
      let lat = coords[i*2]
      let lon = coords[i*2 + 1]
      let pop = pops[i]
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
        continue
      let cls = classifyPointInCull(st, i, lat, lon)
      if (cls === 2) {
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
    if (max_cities > 0 && on_screen_count >= max_cities)
      break
    if (sel_flags && sel_flags[i] === sel_gen)
      continue
    let lat = coords[i*2]
    let lon = coords[i*2 + 1]
    let pop = pops[i]
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
      continue
    let cls = classifyPointInCull(st, i, lat, lon)
    if (cls === 2) {
      selected_list.push(i)
      on_screen_count++
    } else if (cls === 1 && (max_cities <= 0 || bleed_count < max_bleed)) {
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
