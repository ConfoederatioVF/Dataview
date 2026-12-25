import { resetFlatCollisionState } from './stadester_collision_grid.ts'
import type { ColumnarCapitalReconciliationResult } from './stadester_columnar_reconcile.ts'
import {
  computeViewportBoundingBox,
  getEraScale,
  getZoomPopulationThreshold,
} from './stadester_heuristics.ts'
import {
  sortPlacedLabelsAsc,
  sweepFlatMercatorCandidates,
  tryPlaceLabelCandidate,
  type LabelPlacementContext,
  type PlacerState,
} from './stadester_label_candidate.ts'
import { runLazyOcclusionHeap } from './stadester_label_heap.ts'
import {
  computeCrowdedCullParams,
  resolveLabelCullStrength,
} from './stadester_label_metrics.ts'
import {
  ensureSliceHotArrays,
  getSliceRenderCache,
} from './stadester_layout_accel.ts'
import { calcMercatorYFast } from './stadester_subquad.ts'
import type { StadesterColumnarSlice } from './stadester_wire_decoder.ts'
import type {
  ColumnarSpatialGrid,
  WorkerPlacedLabel,
} from './stadester_worker_columnar.ts'
import type { ColumnarLayoutRequest } from './stadester_worker_layout.ts'

export type { LabelPlacementContext }

let DEG_TO_RAD = Math.PI/180
let placed_x1 = new Float32Array(512)
let placed_x2 = new Float32Array(512)
let placed_y1 = new Float32Array(512)
let placed_y2 = new Float32Array(512)


/**
 * Determines whether strictly more than `arg3_max_labels` candidates in a descending non-capital slice
 * (plus capitals) satisfy the heuristic population floor, keeping label culling strictly monotonic as
 * the user lowers `minPop`.
 *
 * @param {Float32Array} arg0_pops
 * @param {Uint8Array} arg1_cap_arr
 * @param {number} arg2_slice_count
 * @param {number} arg3_cap_count
 * @param {number} arg4_min_pop_floor
 * @param {number} arg5_max_labels
 *
 * @returns {boolean}
 */
function hasEnoughAboveFloorInDescSlice (
  arg0_pops: Float32Array,
  arg1_cap_arr: Uint8Array,
  arg2_slice_count: number,
  arg3_cap_count: number,
  arg4_min_pop_floor: number,
  arg5_max_labels: number
): boolean {
  //Convert from parameters
  let cap_arr = arg1_cap_arr
  let cap_count = arg3_cap_count
  let max_labels = arg5_max_labels
  let min_pop_floor = arg4_min_pop_floor
  let pops = arg0_pops
  let slice_count = arg2_slice_count

  //Guard clauses
  if (min_pop_floor <= 1)
    return false

  //Declare local instance variables
  let above_floor = 0
  void cap_count

  //Function body
  for (let i = 0; i < slice_count; i++) {
    if (cap_arr[i] === 1)
      continue
    if (pops[i] < min_pop_floor)
      break
    above_floor++
    if (above_floor > max_labels)
      return true
  }

  //Return statement
  return false
}


/**
 * Determines whether strictly more than `arg5_max_labels` selected candidates are active capitals or
 * meet `arg4_min_pop_floor`, guaranteeing monotonic label visibility when lowering `minPop`.
 *
 * @param {Float32Array} arg0_pops
 * @param {Uint8Array} arg1_cap_arr
 * @param {Uint32Array} arg2_idxs
 * @param {number} arg3_len
 * @param {number} arg4_min_pop_floor
 * @param {number} arg5_max_labels
 * @param {'asc' | 'two_desc' | 'unsorted'} arg6_order
 * @param {number} [arg7_precounted_caps=0]
 *
 * @returns {boolean}
 */
function hasEnoughAboveFloorInSelection (
  arg0_pops: Float32Array,
  arg1_cap_arr: Uint8Array,
  arg2_idxs: Uint32Array,
  arg3_len: number,
  arg4_min_pop_floor: number,
  arg5_max_labels: number,
  arg6_order: 'asc' | 'two_desc' | 'unsorted',
  arg7_precounted_caps: number = 0
): boolean {
  //Convert from parameters
  let cap_arr = arg1_cap_arr
  let idxs = arg2_idxs
  let len = arg3_len
  let max_labels = arg5_max_labels
  let min_pop_floor = arg4_min_pop_floor
  let order = arg6_order
  let pops = arg0_pops
  let precounted_caps = arg7_precounted_caps

  //Guard clauses
  if (min_pop_floor <= 1 || len <= max_labels)
    return false

  //Declare local instance variables
  let above_floor = 0
  void precounted_caps

  //Function body
  if (order === 'asc') {
    for (let i = len - 1; i >= 0; i--) {
      let s_idx = idxs[i]
      if (cap_arr[s_idx] === 1)
        continue
      if (pops[s_idx] < min_pop_floor)
        break
      above_floor++
      if (above_floor > max_labels)
        return true
    }
  } else if (order === 'two_desc') {
    for (let i = 0; i < len; i++) {
      let s_idx = idxs[i]
      if (cap_arr[s_idx] === 1)
        continue
      if (pops[s_idx] < min_pop_floor)
        break
      above_floor++
      if (above_floor > max_labels)
        return true
    }
  } else {
    for (let i = len - 1; i >= 0; i--) {
      let s_idx = idxs[i]
      if (cap_arr[s_idx] === 1)
        continue
      if (pops[s_idx] >= min_pop_floor) {
        above_floor++
        if (above_floor > max_labels)
          return true
      }
    }
  }

  //Return statement
  return false
}


/**
 * Places non-overlapping settlement labels for the active viewport using a true 2-stage lazy hierarchical
 * occlusion priority queue (`2° -> 0,5° -> 0,125°`) with zero-closure TurboFan hot loops.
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
  let globe_viewport = req.globeViewport
  let is_cartesian = req.projection === 'EqualEarth' || req.projection === 'Equirectangular'
  let is_equal_earth = req.projection === 'EqualEarth'
  let is_globe = req.projection === 'Globe'
  let view_state = req.viewState
  let window_h = req.windowH
  let window_w = req.windowW
  let zoom = ctx.zoom

  //Function body
  let cull_strength = resolveLabelCullStrength(req.labelCullStrength, req.heuristicCulling)
  let use_heuristic_culling = cull_strength > 0.001
  let thresholds = getZoomPopulationThreshold(zoom, req.projection, window_w, window_h, ctx.current_year, undefined, undefined, cull_strength)
  let raw_label_bbox = computeViewportBoundingBox(view_state, req.projection, window_w, window_h)
  let raw_wrap = raw_label_bbox[0] > raw_label_bbox[2]
  let raw_lon_span = !raw_wrap ? (raw_label_bbox[2] - raw_label_bbox[0]) : ((180 - raw_label_bbox[0]) + (raw_label_bbox[2] + 180))
  let is_regional_bbox = (raw_lon_span < 180 || (raw_label_bbox[3] - raw_label_bbox[1]) < 120)
  let label_bbox = (ctx.all_visible_selected && use_heuristic_culling && !is_globe && is_regional_bbox)
    ? computeViewportBoundingBox(view_state, req.projection, window_w, window_h, 1.08)
    : raw_label_bbox

  let merc_pitch = Math.max(0, Math.min(85, view_state?.pitch ?? 0))
  let merc_bearing = view_state?.bearing ?? 0
  let merc_is_flat = Boolean(!is_cartesian && !is_globe && merc_pitch === 0 && merc_bearing === 0)
  let m_world_size = (!is_cartesian && !is_globe) ? 512*Math.pow(2, view_state?.zoom ?? 1.2) : 0

  let cam_len = 0
  let cam_nx = 0
  let cam_ny = 0
  let cam_nz = 0
  let horizon_dot = 0
  let has_globe_mat = false
  let g_p0 = 0
  let g_p1 = 0
  let g_p3 = 0
  let g_p4 = 0
  let g_p5 = 0
  let g_p7 = 0
  let g_p8 = 0
  let g_p9 = 0
  let g_p11 = 0
  let g_p12 = 0
  let g_p13 = 0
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

  let effective_max_labels = use_heuristic_culling
    ? thresholds.maxLabels
    : (req.labelCollision ? Math.max(500, thresholds.maxLabels) : Math.min(ctx.p_len, 2000))
  let non_cap_min_quota = use_heuristic_culling ? Math.max(24, Math.round(thresholds.maxLabels*0.75)) : 0
  let hard_max_labels = use_heuristic_culling
    ? Math.min(520, effective_max_labels + non_cap_min_quota)
    : effective_max_labels
  let max_candidates = use_heuristic_culling ? thresholds.maxLabelCandidates : 0x7FFFFFFF
  let era_scale = getEraScale(ctx.current_year)
  let min_empty_sector_pop = Math.min(
    thresholds.labelMinPop,
    Math.max(Math.round(thresholds.labelMinPop*0.18), Math.round(10000*era_scale))
  )

  let norm_zoom = is_cartesian ? (zoom - 1.2) : (is_globe ? (zoom - 1.65) : zoom)
  let crowd_params = computeCrowdedCullParams(norm_zoom, cull_strength)
  let hc_allow_noncap_multislot = crowd_params.allow_noncap_multislot
  let hc_noncap_pad_x = crowd_params.noncap_pad_x
  let hc_noncap_pad_y = crowd_params.noncap_pad_y

  let sector_cols = Math.max(5, Math.min(14, Math.round(window_w/190)))
  let sector_rows = Math.max(4, Math.min(10, Math.round(window_h/155)))
  let sector_counts = new Uint8Array(sector_cols*sector_rows)
  let needed_box_cap = hard_max_labels + sector_cols*sector_rows
  if (placed_x1.length < needed_box_cap) {
    let cap_sz = Math.max(512, needed_box_cap)
    placed_x1 = new Float32Array(cap_sz)
    placed_y1 = new Float32Array(cap_sz)
    placed_x2 = new Float32Array(cap_sz)
    placed_y2 = new Float32Array(cap_sz)
  }

  let label_alignment: 'left' | 'center' | 'right' = req.labelAlignment === 'center' || req.labelAlignment === 'right'
    ? req.labelAlignment
    : 'left'
  let label_country_ratio = (req.labelCountryRatio !== undefined && Number.isFinite(req.labelCountryRatio))
    ? Math.max(0.45, Math.min(1.0, req.labelCountryRatio))
    : 0.75
  let label_font_scale = (req.labelFontSize !== undefined && Number.isFinite(req.labelFontSize))
    ? Math.max(0.5, Math.min(2.0, req.labelFontSize))
    : 1.0
  let label_force_middle = req.labelForceMiddle !== false
  let label_halo = Boolean(req.labelHalo)
  let is_unit_font_scale = Math.abs(label_font_scale - 1.0) <= 1e-4
  let is_default_slot_layout = is_unit_font_scale && label_alignment === 'left' && !label_halo && label_force_middle
  let eff_font_scale = is_unit_font_scale ? 1.0 : label_font_scale
  let can_drop_dead_cells = Boolean(req.labelCollision && !use_heuristic_culling && is_default_slot_layout && slice.count > 16000)
  let use_dead_bits = can_drop_dead_cells
  let coll_state = resetFlatCollisionState(window_w, window_h, use_dead_bits)
  let render_cache = getSliceRenderCache(slice, req.displayOptions)
  let hot = ensureSliceHotArrays(slice, render_cache, reconciled.is_capital, req.displayOptions)

  let st: PlacerState = {
    apply_pop_floor: false,
    cam_len,
    cam_nx,
    cam_ny,
    cam_nz,
    can_drop_dead_cells,
    cap_arr: reconciled.is_capital,
    cap_col_map: reconciled.cap_color_by_idx,
    cap_name_map: reconciled.cap_name_by_idx,
    cap_sid_map: reconciled.cap_state_id_by_idx,
    cart_target_x: view_state?.target?.[0] ?? 0,
    cart_target_y: view_state?.target?.[1] ?? 0,
    coll_cell_gen: coll_state.cell_gen,
    coll_cell_head: coll_state.cell_head,
    coll_cols: coll_state.coll_cols,
    coll_gen: coll_state.coll_gen,
    coll_rows: coll_state.coll_rows,
    coords: slice.coords,
    country_dict: slice.country_dict,
    country_dict_len: slice.country_dict.length,
    country_ids: slice.country_ids,
    dead_bits: coll_state.dead_bits,
    dead_cols: coll_state.dead_cols,
    dead_row_words: coll_state.dead_row_words,
    dead_rows: coll_state.dead_rows,
    dead_tile_rows: coll_state.dead_tile_rows,
    dead4_bits: coll_state.dead4_bits,
    dead4_cols: coll_state.dead4_cols,
    dead4_row_words: coll_state.dead4_row_words,
    dead4_rows: coll_state.dead4_rows,
    east_bound: label_bbox[2],
    effective_max_labels,
    empty_sectors: sector_cols*sector_rows,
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
    half_contrast: ctx.half_contrast,
    half_h: window_h*0.5,
    half_w: window_w*0.5,
    hard_max_labels,
    has_globe_mat,
    hc_allow_noncap_multislot,
    hc_noncap_pad_x,
    hc_noncap_pad_y,
    heap_size: 0,
    horizon_dot,
    hot_f32: hot.f32,
    hot_f64: hot.f64,
    hot_u32: hot.u32,
    is_cartesian,
    is_equal_earth,
    is_globe,
    is_unit_contrast: ctx.is_unit_contrast,
    label_alignment,
    label_country_ratio,
    label_font_scale: eff_font_scale,
    label_force_middle,
    label_halo,
    label_pad_x: label_halo ? 0 : 4*eff_font_scale,
    label_pad_y: label_halo ? 0 : 2*eff_font_scale,
    lbl_wrap: label_bbox[0] > label_bbox[2],
    m_c_lng: view_state?.longitude ?? 0,
    m_c_merc_y: (!is_cartesian && !is_globe) ? calcMercatorYFast(view_state?.latitude ?? 20) : 0,
    m_cos_b: merc_is_flat ? 1 : Math.cos(merc_bearing*DEG_TO_RAD),
    m_cos_p: merc_is_flat ? 1 : Math.cos(merc_pitch*DEG_TO_RAD),
    m_d: 1.5*window_h,
    m_sin_b: merc_is_flat ? 0 : Math.sin(merc_bearing*DEG_TO_RAD),
    m_sin_p: merc_is_flat ? 0 : Math.sin(merc_pitch*DEG_TO_RAD),
    m_world_size,
    m_ws_over_360: m_world_size/360,
    max_candidates,
    max_radius: ctx.max_radius,
    max_x_lim: window_w + ctx.max_radius,
    max_y_lim: window_h + ctx.max_radius,
    merc_is_flat,
    min_empty_sector_pop,
    min_pop_floor: thresholds.labelMinPop,
    min_radius: ctx.min_radius,
    min_x_lim: -ctx.max_radius,
    min_y_lim: -ctx.max_radius,
    n_bound: label_bbox[3],
    non_cap_min_quota,
    parseHexColorToRgba,
    placed_idx_set: new Set<number>(),
    placed_labels: [],
    placed_n: 0,
    placed_non_caps: 0,
    placed_x1,
    placed_x2,
    placed_y1,
    placed_y2,
    pops: slice.pops,
    projection: req.projection,
    rad_mul: ctx.rad_mul,
    render_cache,
    req,
    s: label_bbox[1],
    scale: Math.pow(2, zoom),
    sector_cols,
    sector_counts,
    sector_inv_h: sector_rows/Math.max(1, window_h),
    sector_inv_w: sector_cols/Math.max(1, window_w),
    sector_rows,
    show_national_labels: Boolean(req.showNationalLabels),
    slice,
    stream_count: 0,
    use_collision: req.labelCollision,
    use_dead_bits,
    w: label_bbox[0],
    window_h,
    window_w,
    zoom_factor: ctx.zoom_factor,
  }

  //Sparse screen-sector rescue: when dense regions filled hard_max_labels before sparse inhabited
  //screen tiles (e.g. Eastern Siberia / Yakutsk, Komi, Kamchatka, Northern Canada) received a leader label,
  //allow up to one largest visible city per empty screen sector cleanly without duplicates or dense clutter.
  let runSparseSectorRescue = () => {
    if (st.empty_sectors <= 0 || !use_heuristic_culling)
      return
    let min_rescue_pop = st.min_empty_sector_pop
    let prev_hard = st.hard_max_labels
    let prev_eff = st.effective_max_labels
    let prev_floor = st.apply_pop_floor
    st.hard_max_labels = st.placed_labels.length + st.empty_sectors
    st.effective_max_labels = st.placed_labels.length
    st.apply_pop_floor = false
    let rescue_budget = Math.min(slice.count, 16000)
    if (ctx.is_pop_asc && ctx.selected_idxs) {
      let sel_idxs = ctx.selected_idxs
      for (let i = ctx.p_len - 1; i >= 0 && st.empty_sectors > 0 && (ctx.p_len - 1 - i) < rescue_budget; i--) {
        let s_idx = sel_idxs[i]
        if (st.placed_idx_set.has(s_idx))
          continue
        let pop = st.pops[s_idx]
        if (pop < min_rescue_pop)
          continue
        if (!is_globe) {
          let c_lat = st.coords[s_idx*2]
          let c_lon = st.coords[s_idx*2 + 1]
          if (c_lat < st.s || c_lat > st.n_bound)
            continue
          if (!st.lbl_wrap ? (c_lon < st.w || c_lon > st.east_bound) : (c_lon < st.w && c_lon > st.east_bound))
            continue
        }
        tryPlaceLabelCandidate(st, s_idx, st.cap_arr[s_idx] === 1, pop)
      }
    }
    if (st.empty_sectors > 0 && (!req.selectedRegions?.length && !req.excludedRegions?.length)) {
      for (let i = 0; i < rescue_budget && st.empty_sectors > 0; i++) {
        if (st.placed_idx_set.has(i))
          continue
        let pop = st.pops[i]
        if (pop < min_rescue_pop)
          continue
        if (!is_globe) {
          let c_lat = st.coords[i*2]
          let c_lon = st.coords[i*2 + 1]
          if (c_lat < st.s || c_lat > st.n_bound)
            continue
          if (!st.lbl_wrap ? (c_lon < st.w || c_lon > st.east_bound) : (c_lon < st.w && c_lon > st.east_bound))
            continue
        }
        tryPlaceLabelCandidate(st, i, st.cap_arr[i] === 1, pop)
      }
    }
    st.hard_max_labels = prev_hard
    st.effective_max_labels = prev_eff
    st.apply_pop_floor = prev_floor
  }

  //Zero-heap direct global sweep for hc=on on non-regional global views
  if (use_heuristic_culling && ctx.all_visible_selected && grid.is_non_cap_desc && !is_regional_bbox && !is_globe) {
    let caps = grid.cap_indices
    let apply_floor = Boolean(
      ctx.p_len > thresholds.maxLabels &&
      thresholds.labelMinPop > 1 &&
      hasEnoughAboveFloorInDescSlice(st.pops, st.cap_arr, slice.count, caps.length, thresholds.labelMinPop, thresholds.maxLabels)
    )
    let scanned = 0
    let done = false
    for (let i = 0; i < caps.length; i++) {
      let s_idx = caps[i]
      let c_lat = st.coords[s_idx*2]
      let c_lon = st.coords[s_idx*2 + 1]
      if (c_lat < st.s || c_lat > st.n_bound)
        continue
      if (!st.lbl_wrap) {
        if (c_lon < st.w || c_lon > st.east_bound)
          continue
      } else if (c_lon < st.w && c_lon > st.east_bound) {
        continue
      }
      if (tryPlaceLabelCandidate(st, s_idx, true, st.pops[s_idx])) {
        done = true
        break
      }
    }
    if (!done) {
      st.apply_pop_floor = apply_floor
      for (let i = 0; i < slice.count && scanned < max_candidates; i++) {
        if (st.cap_arr[i] === 1)
          continue
        let pop = st.pops[i]
        if (pop < 0.01)
          continue
        if (apply_floor && pop < st.min_pop_floor && st.placed_non_caps >= st.non_cap_min_quota && st.empty_sectors === 0)
          break
        let c_lat = st.coords[i*2]
        let c_lon = st.coords[i*2 + 1]
        if (c_lat < st.s || c_lat > st.n_bound)
          continue
        if (!st.lbl_wrap) {
          if (c_lon < st.w || c_lon > st.east_bound)
            continue
        } else if (c_lon < st.w && c_lon > st.east_bound) {
          continue
        }
        scanned++
        if (tryPlaceLabelCandidate(st, i, false, pop))
          break
      }
    }
    runSparseSectorRescue()
    return sortPlacedLabelsAsc(st.placed_labels)
  }

  let can_use_grid = Boolean(grid.grid_indices.length > 0 && (ctx.all_visible_selected || ctx.sel_pos_gen !== null))
  let has_linear_ordered = Boolean((ctx.raw_selected_idxs && ctx.is_two_desc_runs) || (ctx.selected_idxs && ctx.is_pop_asc))
  let use_kway_heap = Boolean(
    can_use_grid && (
      !has_linear_ordered ||
      (!use_heuristic_culling && (is_regional_bbox || ctx.p_len > 1024))
    )
  )
  let use_flat_merc_fast = Boolean(merc_is_flat && ctx.is_unit_contrast && !use_dead_bits && is_default_slot_layout)

  if (use_kway_heap) {
    runLazyOcclusionHeap(st, ctx, is_regional_bbox, thresholds.maxLabels)
  } else if (ctx.is_pop_asc && ctx.selected_idxs) {
    let sel_idxs = ctx.selected_idxs
    let skip_caps = Boolean(req.showCapitals && ctx.selected_caps && ctx.selected_caps.length > 0)
    let apply_floor = Boolean(
      use_heuristic_culling &&
      ctx.p_len > thresholds.maxLabels &&
      thresholds.labelMinPop > 1 &&
      hasEnoughAboveFloorInSelection(
        st.pops,
        st.cap_arr,
        sel_idxs,
        ctx.p_len,
        thresholds.labelMinPop,
        thresholds.maxLabels,
        'asc',
        skip_caps && ctx.selected_caps ? ctx.selected_caps.length : 0
      )
    )
    if (use_flat_merc_fast) {
      let scanned_ref = { n: 0 }
      let done = false
      if (skip_caps && ctx.selected_caps)
        done = sweepFlatMercatorCandidates(st, ctx.selected_caps, 0, ctx.selected_caps.length, 1, 1, false, false, scanned_ref)
      if (!done)
        sweepFlatMercatorCandidates(st, sel_idxs, ctx.p_len - 1, 0, -1, -1, skip_caps, apply_floor, scanned_ref)
    } else {
      let scanned = 0
      let done = false
      if (skip_caps && ctx.selected_caps) {
        let caps = ctx.selected_caps
        for (let i = 0; i < caps.length; i++) {
          let s_idx = caps[i]
          if (!is_globe) {
            let c_lat = st.coords[s_idx*2]
            let c_lon = st.coords[s_idx*2 + 1]
            if (c_lat < st.s || c_lat > st.n_bound)
              continue
            if (!st.lbl_wrap ? (c_lon < st.w || c_lon > st.east_bound) : (c_lon < st.w && c_lon > st.east_bound))
              continue
          }
          if (tryPlaceLabelCandidate(st, s_idx, true, st.pops[s_idx])) {
            done = true
            break
          }
        }
      }
      if (!done) {
        st.apply_pop_floor = apply_floor
        for (let i = ctx.p_len - 1; i >= 0 && scanned < max_candidates; i--) {
          let s_idx = sel_idxs[i]
          let is_c = st.cap_arr[s_idx] === 1
          if (skip_caps && is_c)
            continue
          let pop = st.pops[s_idx]
          if (apply_floor && !is_c && pop < st.min_pop_floor && st.placed_non_caps >= st.non_cap_min_quota && st.empty_sectors === 0)
            break
          if (!is_globe) {
            let c_lat = st.coords[s_idx*2]
            let c_lon = st.coords[s_idx*2 + 1]
            if (c_lat < st.s || c_lat > st.n_bound)
              continue
            if (!st.lbl_wrap ? (c_lon < st.w || c_lon > st.east_bound) : (c_lon < st.w && c_lon > st.east_bound))
              continue
          }
          scanned++
          if (tryPlaceLabelCandidate(st, s_idx, is_c, pop))
            break
        }
      }
    }
  } else if (ctx.raw_selected_idxs && ctx.is_two_desc_runs) {
    let raw_idxs = ctx.raw_selected_idxs
    let apply_floor = Boolean(
      use_heuristic_culling &&
      ctx.p_len > thresholds.maxLabels &&
      thresholds.labelMinPop > 1 &&
      hasEnoughAboveFloorInSelection(st.pops, st.cap_arr, raw_idxs, ctx.p_len, thresholds.labelMinPop, thresholds.maxLabels, 'two_desc')
    )
    if (use_flat_merc_fast) {
      let scanned_ref = { n: 0 }
      sweepFlatMercatorCandidates(st, raw_idxs, 0, ctx.p_len, 1, -1, false, apply_floor, scanned_ref)
    } else {
      st.apply_pop_floor = apply_floor
      let scanned = 0
      for (let i = 0; i < ctx.p_len && scanned < max_candidates; i++) {
        let s_idx = raw_idxs[i]
        let is_c = st.cap_arr[s_idx] === 1
        let pop = st.pops[s_idx]
        if (apply_floor && !is_c && pop < st.min_pop_floor && st.placed_non_caps >= st.non_cap_min_quota && st.empty_sectors === 0)
          break
        if (!is_globe) {
          let c_lat = st.coords[s_idx*2]
          let c_lon = st.coords[s_idx*2 + 1]
          if (c_lat < st.s || c_lat > st.n_bound)
            continue
          if (!st.lbl_wrap) {
            if (c_lon < st.w || c_lon > st.east_bound)
              continue
          } else if (c_lon < st.w && c_lon > st.east_bound) {
            continue
          }
        }
        if (!is_c)
          scanned++
        if (tryPlaceLabelCandidate(st, s_idx, is_c, pop))
          break
      }
    }
  } else if (ctx.selected_idxs) {
    let sel_idxs = ctx.selected_idxs
    let apply_floor = Boolean(
      use_heuristic_culling &&
      ctx.p_len > thresholds.maxLabels &&
      thresholds.labelMinPop > 1 &&
      hasEnoughAboveFloorInSelection(st.pops, st.cap_arr, sel_idxs, ctx.p_len, thresholds.labelMinPop, thresholds.maxLabels, 'unsorted')
    )
    let cap_cands: number[] = []
    let non_cands: number[] = []
    for (let i = ctx.p_len - 1; i >= 0; i--) {
      let s_idx = sel_idxs[i]
      let is_c = st.cap_arr[s_idx] === 1
      let pop = st.pops[s_idx]
      if (!is_globe) {
        let c_lat = st.coords[s_idx*2]
        let c_lon = st.coords[s_idx*2 + 1]
        if (c_lat < st.s || c_lat > st.n_bound)
          continue
        if (!st.lbl_wrap) {
          if (c_lon < st.w || c_lon > st.east_bound)
            continue
        } else if (c_lon < st.w && c_lon > st.east_bound) {
          continue
        }
      }
      if (is_c)
        cap_cands.push(s_idx)
      else
        non_cands.push(s_idx)
    }
    let scanned = 0
    let done = false
    for (let i = 0; i < cap_cands.length; i++) {
      if (tryPlaceLabelCandidate(st, cap_cands[i], true, st.pops[cap_cands[i]])) {
        done = true
        break
      }
    }
    if (!done) {
      for (let i = 0; i < non_cands.length && scanned < max_candidates; i++) {
        let s_idx = non_cands[i]
        let pop = st.pops[s_idx]
        if (apply_floor && pop < st.min_pop_floor && st.placed_non_caps >= st.non_cap_min_quota)
          continue
        scanned++
        if (tryPlaceLabelCandidate(st, s_idx, false, pop))
          break
      }
    }
  }

  runSparseSectorRescue()

  //Return statement
  return sortPlacedLabelsAsc(st.placed_labels)
}
