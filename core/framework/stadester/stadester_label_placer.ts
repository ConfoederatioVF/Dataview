import { formatPrefixedCapitalNationalLabel } from '../atlas/polity_short_names.ts'
import {
  collidesInLabelGrid,
  findConflictsInLabelGrid,
  hasNearbyDuplicateName,
  hasNearbyPlacedMarkerOrDuplicate,
  insertLabelIntoGrid,
  resetLabelCollisionGrid,
  updateLabelBoxInGrid,
} from './stadester_collision_grid.ts'
import type { ColumnarCapitalReconciliationResult } from './stadester_columnar_reconcile.ts'
import {
  computeViewportBoundingBox,
  getZoomPopulationThreshold,
} from './stadester_heuristics.ts'
import {
  calcLabelFontSizePx,
  calcLabelHalfHeightPx,
  calcLabelWidthPxFromEm,
  compareLabelsByPriorityAsc,
  computeMiddleAlignedLabelSlot,
  estimateStringLabelWidthPx,
  isCityMarkerInViewport,
  LABEL_COLLISION_PAD_X,
  LABEL_COLLISION_PAD_Y,
  LABEL_SLOT_COUNT,
  normaliseLabelNameForDedup,
  type MiddleAlignedLabelBox,
} from './stadester_label_metrics.ts'
import {
  ensureCachedEqualEarthXY,
  ensureCachedGlobeXYZ,
  getCachedLabelMeta,
  getCachedShortNameEm,
  getSliceRenderCache,
  type SliceRenderCache,
} from './stadester_layout_accel.ts'
import { calcMercatorYFast } from './stadester_subquad.ts'
import {
  getColumnarOtherNames,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'
import type {
  ColumnarSpatialGrid,
  WorkerPlacedLabel,
} from './stadester_worker_columnar.ts'
import type { ColumnarLayoutRequest } from './stadester_worker_layout.ts'

export interface LabelPlacementContext {
  all_visible_selected: boolean
  current_year: number
  half_contrast: number
  is_pop_asc?: boolean
  is_two_desc_runs: boolean
  is_unit_contrast: boolean
  max_radius: number
  min_radius: number
  p_len: number
  rad_mul: number
  raw_selected_idxs: Uint32Array | null
  sel_pos_gen: Uint32Array | null
  sel_pos_gen_val: number
  selected_caps?: Uint32Array | null
  selected_idxs: Uint32Array | null
  zoom: number
  zoom_factor: number
}

interface ProjectionParams {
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

interface Top10PlacedMeta {
  hh: number
  rad: number
  slot: number
  sx: number
  sy: number
  tw: number
}

let DEG_TO_RAD = Math.PI/180
let INV_100K = 1/100000
let TOP_PRIORITY_LABEL_COUNT = 10
let cap_rgba_cache = new Map<string, [number, number, number, number]>()
let tmp_alt_slot_box: MiddleAlignedLabelBox = {
  alignment_baseline: 'center',
  box_x1: 0,
  box_x2: 0,
  box_y1: 0,
  box_y2: 0,
  is_aligned: false,
  offset_x: 0,
  offset_y: 0,
  text_anchor: 'start',
}
let tmp_proj_out = { px: 0, py: 0, sx: 0, sy: 0 }
let tmp_slot_box: MiddleAlignedLabelBox = {
  alignment_baseline: 'center',
  box_x1: 0,
  box_x2: 0,
  box_y1: 0,
  box_y2: 0,
  is_aligned: false,
  offset_x: 0,
  offset_y: 0,
  text_anchor: 'start',
}


/**
 * Builds hoisted camera projection parameters matching Deck.gl for Mercator, Equal Earth,
 * Equirectangular, and Globe viewports.
 *
 * @param {ColumnarLayoutRequest} arg0_req
 * @param {number} arg1_zoom
 *
 * @returns {ProjectionParams}
 */
function buildProjectionParams (arg0_req: ColumnarLayoutRequest, arg1_zoom: number): ProjectionParams {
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
 * Writes results into `tmp_proj_out` and returns `false` if hidden behind the Globe horizon or invalid.
 *
 * @param {ProjectionParams} arg0_proj
 * @param {StadesterColumnarSlice} arg1_slice
 * @param {SliceRenderCache} arg2_render_cache
 * @param {number} arg3_s_idx
 *
 * @returns {boolean}
 */
function projectCityToScreen (
  arg0_proj: ProjectionParams,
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

  tmp_proj_out.px = px
  tmp_proj_out.py = py
  tmp_proj_out.sx = sx
  tmp_proj_out.sy = sy

  //Return statement
  return true
}


/**
 * Places non-overlapping, strictly `vertical-align: middle` settlement labels for the active viewport.
 *
 * Three-tier strict descending-population priority with exact 24h-ago zoom population floors and
 * zero sparse-sector rescue:
 * - Tier 0: Top 10 largest on-screen settlements (guaranteed displayed, with single-swap horizontal resolution).
 * - Tier 1: Remaining capitals strictly descending by population (independent scan budget).
 * - Tier 2: Remaining non-capitals strictly descending by population (non-starving budget, exact `labelMinPop` floor).
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {ColumnarCapitalReconciliationResult} arg1_reconciled
 * @param {ColumnarSpatialGrid} arg2_grid
 * @param {ColumnarLayoutRequest} arg3_req
 * @param {(arg0_hex?: string, arg1_alpha?: number) => [number, number, number, number] | undefined} arg4_parse_rgba
 * @param {LabelPlacementContext} arg5_ctx
 *
 * @returns {WorkerPlacedLabel[]}
 */
export function placeColumnarViewportLabels (
  arg0_slice: StadesterColumnarSlice,
  arg1_reconciled: ColumnarCapitalReconciliationResult,
  arg2_grid: ColumnarSpatialGrid,
  arg3_req: ColumnarLayoutRequest,
  arg4_parse_rgba: (arg0_hex?: string, arg1_alpha?: number) => [number, number, number, number] | undefined,
  arg5_ctx: LabelPlacementContext
): WorkerPlacedLabel[] {
  //Convert from parameters
  let ctx = arg5_ctx
  let grid = arg2_grid
  let parseHexColorToRgba = arg4_parse_rgba
  let reconciled = arg1_reconciled
  let req = arg3_req
  let slice = arg0_slice

  //Guard clauses
  if (!req.showLabels || ctx.p_len <= 0 || slice.count === 0)
    return []

  //Declare local instance variables
  let cap_arr = reconciled.is_capital
  let cap_col_map = reconciled.cap_color_by_idx
  let cap_name_map = reconciled.cap_name_by_idx
  let cap_sid_map = reconciled.cap_state_id_by_idx
  let coords = slice.coords
  let is_globe = req.projection === 'Globe'
  let label_font_scale = (req.labelFontSize !== undefined && Number.isFinite(req.labelFontSize))
    ? Math.max(0.5, Math.min(2.0, req.labelFontSize))
    : 1.0
  let label_pad_x = 4*label_font_scale
  let pops = slice.pops
  let prefixed_national = Boolean(req.prefixedNationalLabels)
  let render_cache = getSliceRenderCache(slice, req.displayOptions)
  let show_capitals = req.showCapitals
  let use_collision = req.labelCollision
  let view_state = req.viewState
  let window_h = req.windowH
  let window_w = req.windowW
  let zoom = ctx.zoom

  //Function body
  let thresholds = getZoomPopulationThreshold(zoom, req.projection, window_w, window_h, ctx.current_year)
  let raw_label_bbox = computeViewportBoundingBox(view_state, req.projection, window_w, window_h)
  let raw_wrap = raw_label_bbox[0] > raw_label_bbox[2]
  let raw_lon_span = !raw_wrap ? (raw_label_bbox[2] - raw_label_bbox[0]) : ((180 - raw_label_bbox[0]) + (raw_label_bbox[2] + 180))
  let is_regional_bbox = (raw_lon_span < 180 || (raw_label_bbox[3] - raw_label_bbox[1]) < 120)
  let label_bbox = (ctx.all_visible_selected && req.heuristicCulling && !is_globe && is_regional_bbox)
    ? computeViewportBoundingBox(view_state, req.projection, window_w, window_h, 1.08)
    : raw_label_bbox

  let east = label_bbox[2]
  let north = label_bbox[3]
  let south = label_bbox[1]
  let west = label_bbox[0]
  let wrap = west > east

  let inBbox = (arg0_idx: number): boolean => {
    if (is_globe)
      return true
    let c_lat = coords[arg0_idx*2]
    if (c_lat < south || c_lat > north)
      return false
    let c_lon = coords[arg0_idx*2 + 1]
    if (!wrap)
      return c_lon >= west && c_lon <= east
    return c_lon >= west || c_lon <= east
  }

  let effective_max_labels = req.heuristicCulling
    ? thresholds.maxLabels
    : (use_collision ? Math.max(500, thresholds.maxLabels) : Math.min(ctx.p_len, 2000))
  let max_candidates = req.heuristicCulling ? thresholds.maxLabelCandidates : 0x7FFFFFFF
  let min_pop_floor = thresholds.labelMinPop
  let proj = buildProjectionParams(req, zoom)

  //Collect capitals (small set, always sorted strictly descending by population)
  let cap_cands: number[] = []
  let cap_already_desc = false
  if (show_capitals) {
    if (ctx.all_visible_selected && grid.cap_indices.length > 0) {
      let caps = grid.cap_indices
      for (let i = 0; i < caps.length; i++) {
        if (inBbox(caps[i]))
          cap_cands.push(caps[i])
      }
      cap_already_desc = true
    } else if (ctx.is_pop_asc && ctx.selected_caps && ctx.selected_caps.length > 0) {
      let caps = ctx.selected_caps
      for (let i = 0; i < caps.length; i++) {
        if (inBbox(caps[i]))
          cap_cands.push(caps[i])
      }
      cap_already_desc = true
    } else if (ctx.raw_selected_idxs && ctx.is_two_desc_runs) {
      let raw_idxs = ctx.raw_selected_idxs
      for (let i = 0; i < ctx.p_len; i++) {
        let s_idx = raw_idxs[i]
        if (cap_arr[s_idx] !== 1)
          break
        if (inBbox(s_idx))
          cap_cands.push(s_idx)
      }
      cap_already_desc = true
    } else if (ctx.selected_idxs) {
      let sel_idxs = ctx.selected_idxs
      for (let i = ctx.p_len - 1; i >= 0; i--) {
        let s_idx = sel_idxs[i]
        if (cap_arr[s_idx] === 1 && inBbox(s_idx))
          cap_cands.push(s_idx)
      }
      cap_already_desc = Boolean(ctx.is_pop_asc)
    } else {
      let sel_gen = ctx.sel_pos_gen
      let sel_val = ctx.sel_pos_gen_val
      let caps = grid.cap_indices
      for (let i = 0; i < caps.length; i++) {
        let s_idx = caps[i]
        if (sel_gen && sel_gen[s_idx] !== sel_val)
          continue
        if (inBbox(s_idx))
          cap_cands.push(s_idx)
      }
      cap_already_desc = true
    }
    if (!cap_already_desc && cap_cands.length > 1) {
      cap_cands.sort((arg0_a, arg1_b) => {
        let diff = pops[arg1_b] - pops[arg0_a]
        return diff !== 0 ? diff : arg0_a - arg1_b
      })
    }
  }

  //Determine direct streaming mode for non-capitals (zero-allocation when already pop-desc)
  let non_cap_sorted_fallback: number[] | null = null
  let stream_mode: 'slice_desc' | 'sel_asc' | 'two_desc' | 'array_desc'
  if (ctx.all_visible_selected && grid.is_non_cap_desc) {
    stream_mode = 'slice_desc'
  } else if (ctx.selected_idxs && ctx.is_pop_asc) {
    stream_mode = 'sel_asc'
  } else if (ctx.raw_selected_idxs && ctx.is_two_desc_runs) {
    stream_mode = 'two_desc'
  } else {
    stream_mode = 'array_desc'
    non_cap_sorted_fallback = []
    if (ctx.selected_idxs) {
      let sel_idxs = ctx.selected_idxs
      for (let i = 0; i < ctx.p_len; i++) {
        let s_idx = sel_idxs[i]
        if (show_capitals && cap_arr[s_idx] === 1)
          continue
        if (pops[s_idx] >= 0.01 && inBbox(s_idx))
          non_cap_sorted_fallback.push(s_idx)
      }
    } else {
      let sel_gen = ctx.sel_pos_gen
      let sel_val = ctx.sel_pos_gen_val
      for (let i = 0; i < slice.count; i++) {
        if (show_capitals && cap_arr[i] === 1)
          continue
        if (sel_gen && sel_gen[i] !== sel_val)
          continue
        if (pops[i] >= 0.01 && inBbox(i))
          non_cap_sorted_fallback.push(i)
      }
    }
    if (non_cap_sorted_fallback.length > 1) {
      non_cap_sorted_fallback.sort((arg0_a, arg1_b) => {
        let diff = pops[arg1_b] - pops[arg0_a]
        return diff !== 0 ? diff : arg0_a - arg1_b
      })
    }
  }

  //Exact monotonic population-floor eligibility check for non-capitals matching 24h-ago heuristics
  let apply_pop_floor = false
  if (req.heuristicCulling && min_pop_floor > 1) {
    let above_floor = 0
    if (stream_mode === 'slice_desc') {
      for (let i = 0; i < slice.count; i++) {
        if (show_capitals && cap_arr[i] === 1)
          continue
        if (pops[i] < min_pop_floor)
          break
        if (!inBbox(i))
          continue
        above_floor++
        if (above_floor > thresholds.maxLabels) {
          apply_pop_floor = true
          break
        }
      }
    } else if (stream_mode === 'sel_asc' && ctx.selected_idxs) {
      let sel_idxs = ctx.selected_idxs
      for (let i = ctx.p_len - 1; i >= 0; i--) {
        let s_idx = sel_idxs[i]
        if (show_capitals && cap_arr[s_idx] === 1)
          continue
        if (pops[s_idx] < min_pop_floor)
          break
        if (!inBbox(s_idx))
          continue
        above_floor++
        if (above_floor > thresholds.maxLabels) {
          apply_pop_floor = true
          break
        }
      }
    } else if (stream_mode === 'two_desc' && ctx.raw_selected_idxs) {
      let raw_idxs = ctx.raw_selected_idxs
      for (let i = 0; i < ctx.p_len; i++) {
        let s_idx = raw_idxs[i]
        if (show_capitals && cap_arr[s_idx] === 1)
          continue
        if (pops[s_idx] < min_pop_floor)
          break
        if (!inBbox(s_idx))
          continue
        above_floor++
        if (above_floor > thresholds.maxLabels) {
          apply_pop_floor = true
          break
        }
      }
    } else if (non_cap_sorted_fallback) {
      for (let i = 0; i < non_cap_sorted_fallback.length; i++) {
        if (pops[non_cap_sorted_fallback[i]] < min_pop_floor)
          break
        above_floor++
        if (above_floor > thresholds.maxLabels) {
          apply_pop_floor = true
          break
        }
      }
    }
  }

  let cap_label_limit = effective_max_labels
  resetLabelCollisionGrid(window_w, window_h, Math.min(2000, effective_max_labels*2))
  let placed_cap_count = 0
  let placed_idx_set = new Set<number>()
  let placed_labels: WorkerPlacedLabel[] = []
  let placed_non_cap_count = 0
  let tier_scanned = 0
  let top10_meta: Top10PlacedMeta[] = []

  let calcRad = (arg0_pop: number): number => {
    let ratio = arg0_pop > 0 ? arg0_pop*INV_100K : 0
    let scaled_pow = ctx.is_unit_contrast ? Math.sqrt(ratio) : Math.pow(ratio, ctx.half_contrast)
    let raw_rad = (ctx.min_radius + scaled_pow*ctx.rad_mul)*ctx.zoom_factor
    return Math.max(ctx.min_radius, Math.min(ctx.max_radius, raw_rad))
  }

  let resolveLabelWidthPx = (
    arg0_s_idx: number,
    arg1_is_c: boolean,
    arg2_fs: number,
    arg3_short_name: string,
    arg4_full_name: string,
    arg5_other_names: string[] | undefined
  ): number => {
    if (prefixed_national && arg1_is_c) {
      let polity_name = cap_name_map.get(arg0_s_idx)
      if (polity_name) {
        let prefixed = formatPrefixedCapitalNationalLabel(polity_name, arg3_short_name, [arg4_full_name, arg5_other_names])
        if (prefixed && prefixed !== arg3_short_name)
          return estimateStringLabelWidthPx(prefixed, arg2_fs, label_font_scale)
      }
    }
    let em_w = getCachedShortNameEm(slice, render_cache, arg0_s_idx, req.displayOptions)
    return em_w > 0 ? calcLabelWidthPxFromEm(em_w, arg2_fs, label_font_scale) : 0
  }

  let commitEntry = (
    arg0_s_idx: number,
    arg1_is_c: boolean,
    arg2_is_top10: boolean,
    arg3_sx: number,
    arg4_sy: number,
    arg5_rad: number,
    arg6_pop: number,
    arg7_tw: number,
    arg8_hh: number,
    arg9_slot: number,
    arg10_norm_name: string,
    arg11_meta: ReturnType<typeof getCachedLabelMeta>,
    arg12_other_names: string[] | undefined
  ): void => {
    if (use_collision) {
      insertLabelIntoGrid(
        tmp_slot_box.box_x1,
        tmp_slot_box.box_y1,
        tmp_slot_box.box_x2,
        tmp_slot_box.box_y2,
        arg3_sx,
        arg4_sy,
        arg5_rad,
        arg10_norm_name
      )
    }

    let cap_rgba: [number, number, number, number] | undefined = undefined
    if (arg1_is_c) {
      let raw_cap_c = cap_col_map.get(arg0_s_idx)
      if (raw_cap_c) {
        cap_rgba = cap_rgba_cache.get(raw_cap_c)
        if (!cap_rgba) {
          let parsed = parseHexColorToRgba(raw_cap_c)
          if (parsed) {
            if (cap_rgba_cache.size > 512)
              cap_rgba_cache.clear()
            cap_rgba_cache.set(raw_cap_c, parsed)
            cap_rgba = parsed
          }
        }
      }
    }

    let placed_entry: WorkerPlacedLabel = {
      capitalColor: cap_rgba,
      capitalOf: arg1_is_c ? cap_name_map.get(arg0_s_idx) : undefined,
      capitalStateId: arg1_is_c ? cap_sid_map.get(arg0_s_idx) : undefined,
      country: arg11_meta.country,
      isCapital: arg1_is_c,
      isTop10: arg2_is_top10 ? true : undefined,
      key: arg11_meta.key,
      keyShortHash: arg11_meta.key_short_hash,
      name: arg11_meta.full_name,
      other_names: arg12_other_names,
      pixelRadius: arg5_rad,
      population: arg6_pop,
      position: proj.is_equal_earth ? [tmp_proj_out.px, tmp_proj_out.py, 0] : arg11_meta.pos_geo,
      projection: req.projection,
      rawCoords: arg11_meta.raw_coords,
      shortName: arg11_meta.short_name,
    }
    if (tmp_slot_box.is_aligned) {
      placed_entry.labelAnchor = tmp_slot_box.text_anchor
      placed_entry.labelBaseline = tmp_slot_box.alignment_baseline
      placed_entry.labelOffsetX = tmp_slot_box.offset_x
      placed_entry.labelOffsetY = tmp_slot_box.offset_y
    }

    placed_idx_set.add(arg0_s_idx)
    placed_labels.push(placed_entry)
    if (arg2_is_top10) {
      top10_meta.push({
        hh: arg8_hh,
        rad: arg5_rad,
        slot: arg9_slot,
        sx: arg3_sx,
        sy: arg4_sy,
        tw: arg7_tw,
      })
    }
    if (arg1_is_c)
      placed_cap_count++
    else
      placed_non_cap_count++
  }

  //Tier 0: Top 10 largest on-screen settlements (strictly pop desc across capitals & non-capitals combined)
  let t0_cap_ptr = 0
  let t0_nc_idx = stream_mode === 'sel_asc' ? ctx.p_len - 1 : 0
  let t0_nc_peek = -1

  let peekNextNonCap = (): number => {
    if (t0_nc_peek !== -1)
      return t0_nc_peek
    if (stream_mode === 'slice_desc') {
      for (; t0_nc_idx < slice.count; t0_nc_idx++) {
        let idx = t0_nc_idx
        if (show_capitals && cap_arr[idx] === 1)
          continue
        if (!(pops[idx] >= 0.01))
          continue
        if (!inBbox(idx))
          continue
        t0_nc_idx++
        t0_nc_peek = idx
        return idx
      }
    } else if (stream_mode === 'sel_asc' && ctx.selected_idxs) {
      let sel_idxs = ctx.selected_idxs
      for (; t0_nc_idx >= 0; t0_nc_idx--) {
        let s_idx = sel_idxs[t0_nc_idx]
        if (show_capitals && cap_arr[s_idx] === 1)
          continue
        if (!inBbox(s_idx))
          continue
        t0_nc_idx--
        t0_nc_peek = s_idx
        return s_idx
      }
    } else if (stream_mode === 'two_desc' && ctx.raw_selected_idxs) {
      let raw_idxs = ctx.raw_selected_idxs
      for (; t0_nc_idx < ctx.p_len; t0_nc_idx++) {
        let s_idx = raw_idxs[t0_nc_idx]
        if (show_capitals && cap_arr[s_idx] === 1)
          continue
        if (!inBbox(s_idx))
          continue
        t0_nc_idx++
        t0_nc_peek = s_idx
        return s_idx
      }
    } else if (non_cap_sorted_fallback) {
      if (t0_nc_idx < non_cap_sorted_fallback.length) {
        t0_nc_peek = non_cap_sorted_fallback[t0_nc_idx++]
        return t0_nc_peek
      }
    }
    return -1
  }

  let top10_target = Math.min(TOP_PRIORITY_LABEL_COUNT, effective_max_labels)
  let top10_placed = 0
  let top10_probes = 0
  let max_top10_probes = 400

  for (; top10_placed < top10_target && top10_probes < max_top10_probes;) {
    let next_c = t0_cap_ptr < cap_cands.length ? cap_cands[t0_cap_ptr] : -1
    let next_n = peekNextNonCap()
    if (next_c === -1 && next_n === -1)
      break

    let pick_c: boolean
    if (next_c !== -1 && next_n !== -1) {
      pick_c = pops[next_c] >= pops[next_n]
    } else {
      pick_c = next_c !== -1
    }

    let s_idx: number
    let is_c: boolean
    if (pick_c) {
      s_idx = next_c
      is_c = true
      t0_cap_ptr++
    } else {
      s_idx = next_n
      is_c = false
      t0_nc_peek = -1
    }

    if (placed_idx_set.has(s_idx))
      continue
    if (!projectCityToScreen(proj, slice, render_cache, s_idx))
      continue

    let sx = tmp_proj_out.sx
    let sy = tmp_proj_out.sy
    let pop = pops[s_idx]
    let rad = calcRad(pop)
    if (!isCityMarkerInViewport(sx, sy, rad, window_w, window_h))
      continue

    top10_probes++

    let meta = getCachedLabelMeta(slice, render_cache, s_idx, req.displayOptions)
    if (!meta.short_name)
      continue
    let other_names = meta.other_names ?? (is_c ? getColumnarOtherNames(slice, s_idx) : undefined)
    let norm_name = normaliseLabelNameForDedup(meta.short_name)
    if (use_collision && hasNearbyDuplicateName(sx, sy, norm_name))
      continue

    let fs = calcLabelFontSizePx(pop, label_font_scale)
    let hh = calcLabelHalfHeightPx(fs, label_font_scale)
    let tw = resolveLabelWidthPx(s_idx, is_c, fs, meta.short_name, meta.full_name, other_names)
    if (tw <= 0)
      continue

    let chosen_slot = -1
    //1. Try clean non-overlapping middle-aligned horizontal slot (Right = 0, Left = 1)
    for (let slot = 0; slot < LABEL_SLOT_COUNT; slot++) {
      if (!computeMiddleAlignedLabelSlot(slot, sx, sy, rad, tw, hh, label_pad_x, window_w, window_h, tmp_slot_box))
        continue
      if (!use_collision || !collidesInLabelGrid(tmp_slot_box.box_x1, tmp_slot_box.box_y1, tmp_slot_box.box_x2, tmp_slot_box.box_y2)) {
        chosen_slot = slot
        break
      }
    }

    //2. Single-swap resolution: if blocked by exactly one earlier Top-10 label, flip that label to its opposite side
    if (chosen_slot === -1 && use_collision) {
      let new_m_pad = Math.max(3.25, Math.min(6, rad)) + 1.5
      for (let slot = 0; slot < LABEL_SLOT_COUNT && chosen_slot === -1; slot++) {
        if (!computeMiddleAlignedLabelSlot(slot, sx, sy, rad, tw, hh, label_pad_x, window_w, window_h, tmp_slot_box))
          continue
        let conf = findConflictsInLabelGrid(tmp_slot_box.box_x1, tmp_slot_box.box_y1, tmp_slot_box.box_x2, tmp_slot_box.box_y2, -1)
        if (conf.blocker_count !== 1 || conf.last_blocker_idx < 0 || conf.last_blocker_idx >= top10_meta.length)
          continue

        let b_idx = conf.last_blocker_idx
        let b_meta = top10_meta[b_idx]
        let b_alt_slot = 1 - b_meta.slot
        if (!computeMiddleAlignedLabelSlot(b_alt_slot, b_meta.sx, b_meta.sy, b_meta.rad, b_meta.tw, b_meta.hh, label_pad_x, window_w, window_h, tmp_alt_slot_box))
          continue

        //Ensure blocker's opposite side is clear of all other placed labels, the new box, and the new dot
        let b_conf = findConflictsInLabelGrid(tmp_alt_slot_box.box_x1, tmp_alt_slot_box.box_y1, tmp_alt_slot_box.box_x2, tmp_alt_slot_box.box_y2, b_idx)
        if (b_conf.blocker_count !== 0)
          continue
        if (
          tmp_alt_slot_box.box_x1 < tmp_slot_box.box_x2 + LABEL_COLLISION_PAD_X &&
          tmp_alt_slot_box.box_x2 > tmp_slot_box.box_x1 - LABEL_COLLISION_PAD_X &&
          tmp_alt_slot_box.box_y1 < tmp_slot_box.box_y2 + LABEL_COLLISION_PAD_Y &&
          tmp_alt_slot_box.box_y2 > tmp_slot_box.box_y1 - LABEL_COLLISION_PAD_Y
        )
          continue
        if (
          tmp_alt_slot_box.box_x1 < sx + new_m_pad &&
          tmp_alt_slot_box.box_x2 > sx - new_m_pad &&
          tmp_alt_slot_box.box_y1 < sy + new_m_pad &&
          tmp_alt_slot_box.box_y2 > sy - new_m_pad
        )
          continue

        //Ensure new box does not cover blocker's marker dot either
        let b_m_pad = Math.max(3.25, Math.min(6, b_meta.rad)) + 1.5
        if (
          tmp_slot_box.box_x1 < b_meta.sx + b_m_pad &&
          tmp_slot_box.box_x2 > b_meta.sx - b_m_pad &&
          tmp_slot_box.box_y1 < b_meta.sy + b_m_pad &&
          tmp_slot_box.box_y2 > b_meta.sy - b_m_pad
        )
          continue

        //Commit swap on blocker b_idx and accept new Top-10 label collision-free
        updateLabelBoxInGrid(b_idx, tmp_alt_slot_box.box_x1, tmp_alt_slot_box.box_y1, tmp_alt_slot_box.box_x2, tmp_alt_slot_box.box_y2)
        b_meta.slot = b_alt_slot
        let b_lbl = placed_labels[b_idx]
        if (tmp_alt_slot_box.is_aligned) {
          b_lbl.labelAnchor = tmp_alt_slot_box.text_anchor
          b_lbl.labelBaseline = tmp_alt_slot_box.alignment_baseline
          b_lbl.labelOffsetX = tmp_alt_slot_box.offset_x
          b_lbl.labelOffsetY = tmp_alt_slot_box.offset_y
        } else {
          delete b_lbl.labelAnchor
          delete b_lbl.labelBaseline
          delete b_lbl.labelOffsetX
          delete b_lbl.labelOffsetY
        }
        chosen_slot = slot
      }
    }

    //3. Guaranteed Top-10 fallback: choose the in-viewport horizontal slot with minimal overlap
    if (chosen_slot === -1) {
      let best_slot = -1
      let best_area = Infinity
      for (let slot = 0; slot < LABEL_SLOT_COUNT; slot++) {
        if (!computeMiddleAlignedLabelSlot(slot, sx, sy, rad, tw, hh, label_pad_x, window_w, window_h, tmp_slot_box))
          continue
        let area = use_collision
          ? findConflictsInLabelGrid(tmp_slot_box.box_x1, tmp_slot_box.box_y1, tmp_slot_box.box_x2, tmp_slot_box.box_y2, -1).overlap_area
          : 0
        if (area < best_area) {
          best_area = area
          best_slot = slot
        }
      }
      if (best_slot !== -1) {
        computeMiddleAlignedLabelSlot(best_slot, sx, sy, rad, tw, hh, label_pad_x, window_w, window_h, tmp_slot_box)
        chosen_slot = best_slot
      }
    }

    if (chosen_slot === -1)
      continue

    commitEntry(s_idx, is_c, true, sx, sy, rad, pop, tw, hh, chosen_slot, norm_name, meta, other_names)
    top10_placed++
  }

  let tryPlace = (arg0_s_idx: number, arg1_is_c: boolean, arg2_tier_limit: number): boolean => {
    let s_idx = arg0_s_idx
    if (placed_idx_set.has(s_idx))
      return false

    if (!projectCityToScreen(proj, slice, render_cache, s_idx))
      return false

    let sx = tmp_proj_out.sx
    let sy = tmp_proj_out.sy
    let pop = pops[s_idx]
    let rad = calcRad(pop)
    if (!isCityMarkerInViewport(sx, sy, rad, window_w, window_h))
      return false

    tier_scanned++

    let meta = getCachedLabelMeta(slice, render_cache, s_idx, req.displayOptions)
    if (!meta.short_name)
      return false

    let norm_name = normaliseLabelNameForDedup(meta.short_name)
    if (use_collision && hasNearbyPlacedMarkerOrDuplicate(sx, sy, norm_name))
      return false

    let other_names = meta.other_names ?? (arg1_is_c ? getColumnarOtherNames(slice, s_idx) : undefined)
    let fs = calcLabelFontSizePx(pop, label_font_scale)
    let hh = calcLabelHalfHeightPx(fs, label_font_scale)
    let tw = resolveLabelWidthPx(s_idx, arg1_is_c, fs, meta.short_name, meta.full_name, other_names)
    if (tw <= 0)
      return false

    //Strictly vertical-align: middle horizontal slots: 0 = Right of marker, 1 = Left of marker
    let chosen_slot = -1
    for (let slot = 0; slot < LABEL_SLOT_COUNT; slot++) {
      if (!computeMiddleAlignedLabelSlot(slot, sx, sy, rad, tw, hh, label_pad_x, window_w, window_h, tmp_slot_box))
        continue
      if (use_collision && collidesInLabelGrid(tmp_slot_box.box_x1, tmp_slot_box.box_y1, tmp_slot_box.box_x2, tmp_slot_box.box_y2))
        continue
      chosen_slot = slot
      break
    }
    if (chosen_slot === -1)
      return false

    commitEntry(s_idx, arg1_is_c, false, sx, sy, rad, pop, tw, hh, chosen_slot, norm_name, meta, other_names)
    return arg1_is_c
      ? placed_cap_count >= arg2_tier_limit
      : placed_non_cap_count >= arg2_tier_limit
  }

  //Tier 1: Remaining capitals strictly descending by population (independent scan budget so capitals never starve non-capitals)
  tier_scanned = 0
  if (placed_cap_count < cap_label_limit) {
    for (let i = 0; i < cap_cands.length && tier_scanned < max_candidates; i++) {
      if (tryPlace(cap_cands[i], true, cap_label_limit))
        break
    }
  }

  //Tier 2: Remaining non-capitals strictly descending by population (honouring monotonic 24h-ago population floor)
  let non_cap_label_limit = req.heuristicCulling
    ? Math.max(effective_max_labels - placed_cap_count, Math.round(effective_max_labels*0.85))
    : Math.max(0, effective_max_labels - placed_cap_count)
  tier_scanned = 0
  if (placed_non_cap_count < non_cap_label_limit) {
    if (stream_mode === 'slice_desc') {
      for (let i = 0; i < slice.count && tier_scanned < max_candidates; i++) {
        if (show_capitals && cap_arr[i] === 1)
          continue
        let pop = pops[i]
        if (!(pop >= 0.01))
          continue
        if (apply_pop_floor && pop < min_pop_floor)
          break
        if (!inBbox(i))
          continue
        if (tryPlace(i, false, non_cap_label_limit))
          break
      }
    } else if (stream_mode === 'sel_asc' && ctx.selected_idxs) {
      let sel_idxs = ctx.selected_idxs
      for (let i = ctx.p_len - 1; i >= 0 && tier_scanned < max_candidates; i--) {
        let s_idx = sel_idxs[i]
        if (show_capitals && cap_arr[s_idx] === 1)
          continue
        let pop = pops[s_idx]
        if (apply_pop_floor && pop < min_pop_floor)
          break
        if (!inBbox(s_idx))
          continue
        if (tryPlace(s_idx, false, non_cap_label_limit))
          break
      }
    } else if (stream_mode === 'two_desc' && ctx.raw_selected_idxs) {
      let raw_idxs = ctx.raw_selected_idxs
      for (let i = 0; i < ctx.p_len && tier_scanned < max_candidates; i++) {
        let s_idx = raw_idxs[i]
        if (show_capitals && cap_arr[s_idx] === 1)
          continue
        let pop = pops[s_idx]
        if (apply_pop_floor && pop < min_pop_floor)
          break
        if (!inBbox(s_idx))
          continue
        if (tryPlace(s_idx, false, non_cap_label_limit))
          break
      }
    } else if (non_cap_sorted_fallback) {
      for (let i = 0; i < non_cap_sorted_fallback.length && tier_scanned < max_candidates; i++) {
        let s_idx = non_cap_sorted_fallback[i]
        if (apply_pop_floor && pops[s_idx] < min_pop_floor)
          break
        if (tryPlace(s_idx, false, non_cap_label_limit))
          break
      }
    }
  }

  //Painter's order: non-capitals asc -> capitals asc -> Top-10 asc so Top-10 and capitals draw on top
  placed_labels.sort(compareLabelsByPriorityAsc)

  //Return statement
  return placed_labels
}
