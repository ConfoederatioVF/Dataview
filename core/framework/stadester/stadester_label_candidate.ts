import { formatCapitalNationalLabelParts } from '../atlas/polity_short_names.ts'
import {
  collidesInFlatGrid,
  getFlatCollisionNodes,
  insertPlacedBoxFlat,
  markDead4Box,
} from './stadester_collision_grid.ts'
import {
  calcLabelFontSizeFromHalfHeight,
  calcLabelFontSizePx,
  calcLabelHalfHeightPx,
  calcLabelWidthPxFromEm,
  calcSublabelExtraHeightPx,
  compareLabelsByPriorityAsc,
  computeCartographicLabelSlotLayout,
  computeViewportAlignedLabelLayout,
  estimateStringLabelWidthPx,
  getCartographicSlotOrder,
  isCityMarkerInViewport,
  LABEL_DOT_GAP_PX,
  LABEL_EDGE_REALIGN_X_GUARD_PX,
  LABEL_EDGE_REALIGN_Y_GUARD_PX,
  LABEL_MIN_WIDTH_PX,
  LABEL_VIEWPORT_EDGE_PAD_PX,
  type StadesterLabelAlignment,
  type ViewportAlignedLabelBox,
} from './stadester_label_metrics.ts'
import {
  ensureCachedEqualEarthXY,
  ensureCachedGlobeXYZ,
  getCachedLabelMeta,
  getCachedShortNameEm,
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

export interface PlacerState {
  apply_pop_floor: boolean
  cam_len: number
  cam_nx: number
  cam_ny: number
  cam_nz: number
  can_drop_dead_cells: boolean
  cap_arr: Uint8Array
  cap_col_map: Map<number, string>
  cap_name_map: Map<number, string>
  cap_sid_map: Map<number, number | string>
  cart_target_x: number
  cart_target_y: number
  coll_cell_gen: Uint32Array
  coll_cell_head: Int32Array
  coll_cols: number
  coll_gen: number
  coll_rows: number
  coords: Float32Array
  country_dict: string[]
  country_dict_len: number
  country_ids: Uint16Array | Uint8Array
  dead_bits: Uint32Array
  dead_cols: number
  dead_row_words: number
  dead_rows: number
  dead_tile_rows: number
  dead4_bits: Uint32Array
  dead4_cols: number
  dead4_row_words: number
  dead4_rows: number
  east_bound: number
  effective_max_labels: number
  empty_sectors: number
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
  grid: ColumnarSpatialGrid
  half_contrast: number
  half_h: number
  half_w: number
  hard_max_labels: number
  has_globe_mat: boolean
  hc_allow_noncap_multislot: boolean
  hc_noncap_pad_x: number
  hc_noncap_pad_y: number
  heap_size: number
  horizon_dot: number
  hot_f32: Float32Array
  hot_f64: Float64Array
  hot_u32: Uint32Array
  is_cartesian: boolean
  is_equal_earth: boolean
  is_globe: boolean
  is_unit_contrast: boolean
  label_alignment: StadesterLabelAlignment
  label_country_ratio: number
  label_font_scale: number
  label_force_middle: boolean
  label_halo: boolean
  label_pad_x: number
  label_pad_y: number
  lbl_wrap: boolean
  m_c_lng: number
  m_c_merc_y: number
  m_cos_b: number
  m_cos_p: number
  m_d: number
  m_sin_b: number
  m_sin_p: number
  m_world_size: number
  m_ws_over_360: number
  max_candidates: number
  max_radius: number
  max_x_lim: number
  max_y_lim: number
  merc_is_flat: boolean
  min_empty_sector_pop: number
  min_pop_floor: number
  min_radius: number
  min_x_lim: number
  min_y_lim: number
  n_bound: number
  non_cap_min_quota: number
  parseHexColorToRgba: (arg0_hex?: string, arg1_alpha?: number) => [number, number, number, number] | undefined
  placed_idx_set: Set<number>
  placed_labels: WorkerPlacedLabel[]
  placed_n: number
  placed_non_caps: number
  placed_x1: Float32Array
  placed_x2: Float32Array
  placed_y1: Float32Array
  placed_y2: Float32Array
  pops: Float32Array
  projection: string
  rad_mul: number
  render_cache: SliceRenderCache
  req: ColumnarLayoutRequest
  s: number
  scale: number
  sector_cols: number
  sector_counts: Uint8Array
  sector_inv_h: number
  sector_inv_w: number
  sector_rows: number
  show_national_labels: boolean
  slice: StadesterColumnarSlice
  stream_count: number
  use_collision: boolean
  use_dead_bits: boolean
  w: number
  window_h: number
  window_w: number
  zoom_factor: number
}

let INV_100K = 1/100000
let cap_rgba_cache = new Map<string, [number, number, number, number]>()
let tmp_aligned_box: ViewportAlignedLabelBox = {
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
 * Computes pixel bubble radius for a settlement population using hoisted layout constants.
 *
 * @param {PlacerState} arg0_st
 * @param {number} arg1_pop
 *
 * @returns {number}
 */
export function calcRadForPop (arg0_st: PlacerState, arg1_pop: number): number {
  let base_r = arg1_pop > 0 ? arg1_pop*INV_100K : 0
  let scaled_pow = arg0_st.is_unit_contrast ? Math.sqrt(base_r) : Math.pow(base_r, arg0_st.half_contrast)
  let raw_rad = (arg0_st.min_radius + scaled_pow*arg0_st.rad_mul)*arg0_st.zoom_factor

  //Return statement
  return Math.max(arg0_st.min_radius, Math.min(arg0_st.max_radius, raw_rad))
}


/**
 * Estimates the rendered pixel width and optional stacked country sublabel extra height of a
 * capital label when Atlas National Labels are enabled (`primary` city name with centred smaller
 * `(<ShortNation>)` sublabel above or beneath), so worker placement reserves the compact stacked
 * footprint rather than a wide single-line `(<ShortNation>) <City>` bar.
 *
 * @param {PlacerState} arg0_st
 * @param {number} arg1_s_idx
 * @param {number} arg2_font_size
 *
 * @returns {{ sub_extra_h: number; tw: number }}
 */
function computeCapitalNationalMetrics (
  arg0_st: PlacerState,
  arg1_s_idx: number,
  arg2_font_size: number
): { sub_extra_h: number; tw: number } {
  let st = arg0_st
  let s_idx = arg1_s_idx
  let meta = getCachedLabelMeta(st.slice, st.render_cache, s_idx, st.req.displayOptions)
  if (!meta.short_name)
    return { sub_extra_h: 0, tw: 0 }
  let polity_name = st.cap_name_map.get(s_idx)
  let parts = polity_name
    ? formatCapitalNationalLabelParts(polity_name, meta.short_name, [
        meta.full_name,
        meta.other_names ?? getColumnarOtherNames(st.slice, s_idx),
      ])
    : { primary: meta.short_name }

  let primary_tw = estimateStringLabelWidthPx(parts.primary, arg2_font_size, st.label_font_scale, st.label_halo)
  if (!parts.sublabel)
    return { sub_extra_h: 0, tw: primary_tw }

  let sub_font_px = Math.max(5, arg2_font_size*st.label_country_ratio)
  let sub_tw = estimateStringLabelWidthPx(parts.sublabel, sub_font_px, st.label_font_scale, st.label_halo)
  let sub_extra_h = calcSublabelExtraHeightPx(arg2_font_size, st.label_country_ratio)

  //Return statement
  return {
    sub_extra_h,
    tw: Math.max(primary_tw, sub_tw),
  }
}


/**
 * Tests fallback cartographic placement slots `1..7` (Above, Below, Left, diagonals) when slot `0`
 * collides in the flat collision grid, populating `tmp_aligned_box` with the first clear slot.
 *
 * @param {PlacerState} arg0_st
 * @param {number} arg1_sx
 * @param {number} arg2_sy
 * @param {number} arg3_rad
 * @param {number} arg4_tw
 * @param {number} arg5_hh
 *
 * @returns {boolean}
 */
function findFallbackCartographicSlot (
  arg0_st: PlacerState,
  arg1_sx: number,
  arg2_sy: number,
  arg3_rad: number,
  arg4_tw: number,
  arg5_hh: number,
  arg6_is_cap: boolean = false
): boolean {
  let st = arg0_st
  let extra_x = arg6_is_cap ? 0 : st.hc_noncap_pad_x
  let extra_y = arg6_is_cap ? 0 : st.hc_noncap_pad_y
  let coll_pad_x = (st.label_halo ? 0 : 4) + extra_x
  let coll_pad_y = (st.label_halo ? 0 : 2) + extra_y
  let slot_order = getCartographicSlotOrder(st.label_alignment, st.label_force_middle)
  for (let rank = 1; rank < slot_order.length; rank++) {
    let slot = slot_order[rank]
    if (!computeCartographicLabelSlotLayout(slot, arg1_sx, arg2_sy, arg3_rad, arg4_tw, arg5_hh, st.label_pad_x, st.label_pad_y, st.window_w, st.window_h, tmp_aligned_box, st.label_halo))
      continue
    if (!collidesInFlatGrid(tmp_aligned_box.box_x1, tmp_aligned_box.box_y1, tmp_aligned_box.box_x2, tmp_aligned_box.box_y2, st.placed_x1, st.placed_y1, st.placed_x2, st.placed_y2, st.coll_cols, st.coll_rows, st.coll_gen, coll_pad_x, coll_pad_y))
      return true
  }

  //Return statement
  return false
}


/**
 * Returns the screen-space spatial sector index for `(arg1_sx, arg2_sy)` in `[0, sector_cols*sector_rows)`.
 *
 * @param {PlacerState} arg0_st
 * @param {number} arg1_sx
 * @param {number} arg2_sy
 *
 * @returns {number}
 */
function getScreenSectorIndex (arg0_st: PlacerState, arg1_sx: number, arg2_sy: number): number {
  let sc = Math.floor(arg1_sx*arg0_st.sector_inv_w)
  let sr = Math.floor(arg2_sy*arg0_st.sector_inv_h)
  if (sc < 0) sc = 0
  else if (sc >= arg0_st.sector_cols) sc = arg0_st.sector_cols - 1
  if (sr < 0) sr = 0
  else if (sr >= arg0_st.sector_rows) sr = arg0_st.sector_rows - 1

  //Return statement
  return sr*arg0_st.sector_cols + sc
}


/**
 * Resolves viewport-aligned slot `0` and falls back through slots `1..7` if collision is detected.
 * Populates `tmp_aligned_box` when placed in a non-default slot or clamped to viewport edges.
 *
 * @returns {boolean} `true` if a collision-free placement exists (stored in `tmp_aligned_box`).
 */
function resolveBoxWithFallback (
  arg0_st: PlacerState,
  arg1_sx: number,
  arg2_sy: number,
  arg3_rad: number,
  arg4_tw: number,
  arg5_hh: number,
  arg6_allow_multislot: boolean,
  arg7_dead_row_off: number,
  arg8_sub_extra_h: number = 0,
  arg9_is_cap: boolean = false
): boolean {
  let st = arg0_st
  let extra_x = arg9_is_cap ? 0 : st.hc_noncap_pad_x
  let extra_y = arg9_is_cap ? 0 : st.hc_noncap_pad_y
  let coll_pad_x = (st.label_halo ? 0 : 4) + extra_x
  let coll_pad_y = (st.label_halo ? 0 : 2) + extra_y
  let sub_extra_h = arg8_sub_extra_h
  let win_w = st.window_w
  let win_h = st.window_h

  if (st.label_alignment !== 'left' || st.label_halo || !st.label_force_middle || sub_extra_h > 0) {
    let slot_order = getCartographicSlotOrder(st.label_alignment, st.label_force_middle)
    let limit = arg6_allow_multislot ? slot_order.length : 1
    let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, win_w*0.1, win_h*0.1)
    let any_fitted = false
    for (let rank = 0; rank < limit; rank++) {
      let slot = slot_order[rank]
      if (!computeCartographicLabelSlotLayout(slot, arg1_sx, arg2_sy, arg3_rad, arg4_tw, arg5_hh, st.label_pad_x, st.label_pad_y, win_w, win_h, tmp_aligned_box, st.label_halo))
        continue
      any_fitted = true
      if (sub_extra_h > 0) {
        let base_y1 = tmp_aligned_box.box_y1
        let base_y2 = tmp_aligned_box.box_y2
        //Prefer country sublabel beneath capital; flip above if occluded or clipping bottom edge
        if (base_y2 + sub_extra_h <= win_h - edge_pad) {
          if (!st.use_collision || st.placed_n === 0 || !collidesInFlatGrid(tmp_aligned_box.box_x1, base_y1, tmp_aligned_box.box_x2, base_y2 + sub_extra_h, st.placed_x1, st.placed_y1, st.placed_x2, st.placed_y2, st.coll_cols, st.coll_rows, st.coll_gen, coll_pad_x, coll_pad_y)) {
            tmp_aligned_box.box_y2 = base_y2 + sub_extra_h
            return true
          }
        }
        if (base_y1 - sub_extra_h >= edge_pad) {
          if (!st.use_collision || st.placed_n === 0 || !collidesInFlatGrid(tmp_aligned_box.box_x1, base_y1 - sub_extra_h, tmp_aligned_box.box_x2, base_y2, st.placed_x1, st.placed_y1, st.placed_x2, st.placed_y2, st.coll_cols, st.coll_rows, st.coll_gen, coll_pad_x, coll_pad_y)) {
            tmp_aligned_box.box_y1 = base_y1 - sub_extra_h
            return true
          }
        }
        continue
      }
      if (st.use_collision && st.placed_n > 0) {
        if (collidesInFlatGrid(tmp_aligned_box.box_x1, tmp_aligned_box.box_y1, tmp_aligned_box.box_x2, tmp_aligned_box.box_y2, st.placed_x1, st.placed_y1, st.placed_x2, st.placed_y2, st.coll_cols, st.coll_rows, st.coll_gen, coll_pad_x, coll_pad_y))
          continue
      }
      return true
    }
    if (!any_fitted) {
      computeViewportAlignedLabelLayout(arg1_sx, arg2_sy, arg3_rad, arg4_tw, arg5_hh, st.label_pad_x, st.label_pad_y, win_w, win_h, tmp_aligned_box, st.label_alignment, st.label_force_middle)
      if (sub_extra_h > 0) {
        if (tmp_aligned_box.box_y2 + sub_extra_h <= win_h - edge_pad)
          tmp_aligned_box.box_y2 += sub_extra_h
        else if (tmp_aligned_box.box_y1 - sub_extra_h >= edge_pad)
          tmp_aligned_box.box_y1 -= sub_extra_h
      }
      if (!st.use_collision || st.placed_n === 0 || !collidesInFlatGrid(tmp_aligned_box.box_x1, tmp_aligned_box.box_y1, tmp_aligned_box.box_x2, tmp_aligned_box.box_y2, st.placed_x1, st.placed_y1, st.placed_x2, st.placed_y2, st.coll_cols, st.coll_rows, st.coll_gen, coll_pad_x, coll_pad_y))
        return true
    }
    return false
  }

  let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, win_w*0.1, win_h*0.1)
  let box_x1 = arg1_sx + arg3_rad + LABEL_DOT_GAP_PX
  let box_x2 = box_x1 + arg4_tw
  let box_y1 = arg2_sy - arg5_hh
  let box_y2 = arg2_sy + arg5_hh

  if (box_x1 < edge_pad || box_x2 > win_w - edge_pad || box_y1 < edge_pad || box_y2 > win_h - edge_pad) {
    computeViewportAlignedLabelLayout(arg1_sx, arg2_sy, arg3_rad, arg4_tw, arg5_hh, st.label_pad_x, st.label_pad_y, win_w, win_h, tmp_aligned_box, st.label_alignment, st.label_force_middle)
    box_x1 = tmp_aligned_box.box_x1
    box_x2 = tmp_aligned_box.box_x2
    box_y1 = tmp_aligned_box.box_y1
    box_y2 = tmp_aligned_box.box_y2
  } else {
    if (arg7_dead_row_off >= 0) {
      let dtx2 = Math.floor((box_x2 - LABEL_MIN_WIDTH_PX + 80)*0.5)
      if (dtx2 >= 0 && dtx2 < st.dead_cols && (st.dead_bits[arg7_dead_row_off + (dtx2 >>> 5)] & (1 << (dtx2 & 31))) !== 0)
        return false
      if (arg4_tw > 52) {
        let dtxm = Math.floor(((box_x1 + box_x2 - LABEL_MIN_WIDTH_PX)*0.5 + 80)*0.5)
        if (dtxm >= 0 && dtxm < st.dead_cols && (st.dead_bits[arg7_dead_row_off + (dtxm >>> 5)] & (1 << (dtxm & 31))) !== 0)
          return false
      }
    }
    tmp_aligned_box.box_x1 = box_x1
    tmp_aligned_box.box_x2 = box_x2
    tmp_aligned_box.box_y1 = box_y1
    tmp_aligned_box.box_y2 = box_y2
    tmp_aligned_box.is_aligned = false
  }

  if (st.use_collision && st.placed_n > 0) {
    if (collidesInFlatGrid(box_x1, box_y1, box_x2, box_y2, st.placed_x1, st.placed_y1, st.placed_x2, st.placed_y2, st.coll_cols, st.coll_rows, st.coll_gen, coll_pad_x, coll_pad_y)) {
      if (!arg6_allow_multislot || !findFallbackCartographicSlot(st, arg1_sx, arg2_sy, arg3_rad, arg4_tw, arg5_hh, arg9_is_cap))
        return false
    }
  }

  //Return statement
  return true
}


/**
 * Commits a collision-free candidate settlement label into `arg0_st.placed_labels` and the flat collision grid.
 * Returns `true` when `hard_max_labels` or `(effective_max_labels && non_cap_min_quota)` has been reached.
 *
 * @returns {boolean}
 */
export function commitPlacedLabel (
  arg0_st: PlacerState,
  arg1_s_idx: number,
  arg2_is_c: boolean,
  arg3_pop: number,
  arg4_px: number,
  arg5_py: number,
  arg6_rad: number,
  arg7_box_x1: number,
  arg8_box_y1: number,
  arg9_box_x2: number,
  arg10_box_y2: number,
  arg11_aligned?: ViewportAlignedLabelBox
): boolean {
  let st = arg0_st
  let s_idx = arg1_s_idx
  let is_c = arg2_is_c
  if (st.placed_idx_set.has(s_idx))
    return false
  let meta = getCachedLabelMeta(st.slice, st.render_cache, s_idx, st.req.displayOptions)
  let short_name = meta.short_name
  if (!short_name)
    return false

  let box_idx = st.placed_n
  st.placed_x1[box_idx] = arg7_box_x1
  st.placed_y1[box_idx] = arg8_box_y1
  st.placed_x2[box_idx] = arg9_box_x2
  st.placed_y2[box_idx] = arg10_box_y2
  st.placed_n = box_idx + 1

  if (st.use_collision) {
    insertPlacedBoxFlat(box_idx, arg7_box_x1, arg8_box_y1, arg9_box_x2, arg10_box_y2, st.coll_cols, st.coll_rows, st.coll_gen, st.dead_cols, st.dead_rows, st.dead_row_words, st.use_dead_bits)
    if (!st.use_dead_bits)
      markDead4Box(arg7_box_x1, arg8_box_y1, arg9_box_x2, arg10_box_y2)
  }

  let cap_rgba: [number, number, number, number] | undefined = undefined
  if (is_c) {
    let raw_cap_c = st.cap_col_map.get(s_idx)
    if (raw_cap_c) {
      cap_rgba = cap_rgba_cache.get(raw_cap_c)
      if (!cap_rgba) {
        let parsed = st.parseHexColorToRgba(raw_cap_c)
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
    capitalOf: is_c ? st.cap_name_map.get(s_idx) : undefined,
    capitalStateId: is_c ? st.cap_sid_map.get(s_idx) : undefined,
    country: meta.country,
    isCapital: is_c,
    key: meta.key,
    keyShortHash: meta.key_short_hash,
    name: meta.full_name,
    other_names: meta.other_names ?? (is_c ? getColumnarOtherNames(st.slice, s_idx) : undefined),
    pixelRadius: arg6_rad,
    population: arg3_pop,
    position: st.is_equal_earth ? [arg4_px, arg5_py, 0] : meta.pos_geo,
    projection: st.projection,
    rawCoords: meta.raw_coords,
    shortName: short_name,
  }
  if (arg11_aligned && arg11_aligned.is_aligned) {
    placed_entry.labelAnchor = arg11_aligned.text_anchor
    placed_entry.labelBaseline = arg11_aligned.alignment_baseline
    placed_entry.labelOffsetX = arg11_aligned.offset_x
    placed_entry.labelOffsetY = arg11_aligned.offset_y
  }
  st.placed_idx_set.add(s_idx)
  st.placed_labels.push(placed_entry)
  if (!is_c)
    st.placed_non_caps++

  //Track screen-sector occupancy so sparse inhabited regions always get a leader label
  let cx = (arg7_box_x1 + arg9_box_x2)*0.5
  let cy = (arg8_box_y1 + arg10_box_y2)*0.5
  let sec_idx = getScreenSectorIndex(st, cx, cy)
  if (st.sector_counts[sec_idx] === 0 && st.empty_sectors > 0)
    st.empty_sectors--
  if (st.sector_counts[sec_idx] < 255)
    st.sector_counts[sec_idx]++

  //Return statement
  return (
    st.placed_labels.length >= st.hard_max_labels ||
    (st.placed_labels.length >= st.effective_max_labels && st.placed_non_caps >= st.non_cap_min_quota && st.empty_sectors === 0)
  )
}


/**
 * Sorts `arg0_labels` ascending by population in O(L) when already ordered as `(capitals desc, non-capitals desc)`,
 * falling back to standard sort otherwise.
 *
 * @param {WorkerPlacedLabel[]} arg0_labels
 *
 * @returns {WorkerPlacedLabel[]}
 */
export function sortPlacedLabelsAsc (arg0_labels: WorkerPlacedLabel[]): WorkerPlacedLabel[] {
  let labels = arg0_labels
  let n = labels.length
  if (n <= 1)
    return labels

  let cap_end = 0
  for (; cap_end < n && labels[cap_end].isCapital;)
    cap_end++
  let ok = true
  for (let i = 1; i < cap_end; i++) {
    if ((labels[i - 1].population || 0) < (labels[i].population || 0)) {
      ok = false
      break
    }
  }
  if (ok) {
    for (let i = cap_end + 1; i < n; i++) {
      if ((labels[i - 1].population || 0) < (labels[i].population || 0)) {
        ok = false
        break
      }
    }
  }
  if (!ok) {
    labels.sort(compareLabelsByPriorityAsc)
    return labels
  }
  if (cap_end === 0 || cap_end === n) {
    labels.reverse()
    return labels
  }
  //Painter's order: non-capitals ascending first, then capitals ascending last so capitals always draw on top
  let out: WorkerPlacedLabel[] = new Array(n)
  let w = 0
  for (let i = n - 1; i >= cap_end; i--)
    out[w++] = labels[i]
  for (let i = cap_end - 1; i >= 0; i--)
    out[w++] = labels[i]

  //Return statement
  return out
}


/**
 * Ultra-tight flat-Mercator candidate sweep reading ONLY the single L2-hot 32-byte city record
 * (`hot_f32`/`hot_u32`/`hot_f64`) warmed moments earlier by `packGrowthPointsFlat`:
 * ZERO `pops` reads, ZERO `cap_arr` reads, ZERO `Math.sqrt`, ZERO `Math.log10` for rejected candidates.
 *
 * @returns {boolean}
 */
export function sweepFlatMercatorCandidates (
  arg0_st: PlacerState,
  arg1_idxs: Uint32Array,
  arg2_start: number,
  arg3_end: number,
  arg4_step: number,
  arg5_force_cap: number,
  arg6_skip_caps: boolean,
  arg7_apply_floor: boolean,
  arg8_scanned_ref: { n: number }
): boolean {
  let st = arg0_st
  let idxs = arg1_idxs
  let coll_cell_gen = st.coll_cell_gen
  let coll_cell_head = st.coll_cell_head
  let coll_cols = st.coll_cols
  let coll_gen = st.coll_gen
  let coll_rows = st.coll_rows
  let nodes = getFlatCollisionNodes()
  let n_box = nodes.node_box
  let n_next = nodes.node_next
  let px1 = st.placed_x1
  let py1 = st.placed_y1
  let px2 = st.placed_x2
  let py2 = st.placed_y2
  let inv72 = 1/72
  let inv32 = 1/32
  let d4 = st.dead4_bits
  let d4_cols = st.dead4_cols
  let d4_rows = st.dead4_rows
  let d4_rw = st.dead4_row_words
  let east = st.east_bound
  let half_h = st.half_h
  let half_w = st.half_w
  let hf = st.hot_f32
  let h64 = st.hot_f64
  let hu = st.hot_u32
  let lbl_wrap = st.lbl_wrap
  let m_c_lng = st.m_c_lng
  let m_c_my = st.m_c_merc_y
  let m_ws = st.m_world_size
  let m_ws360 = st.m_ws_over_360
  let max_cand = st.max_candidates
  let max_r = st.max_radius
  let max_x = st.max_x_lim
  let max_y = st.max_y_lim
  let min_r = st.min_radius
  let min_sqrt_floor = arg7_apply_floor ? Math.sqrt(st.min_pop_floor*INV_100K) : 0
  let min_x = st.min_x_lim
  let min_y = st.min_y_lim
  let north = st.n_bound
  let pops = st.pops
  let rad_base = min_r*st.zoom_factor
  let rad_scale = st.rad_mul*st.zoom_factor
  let scanned = arg8_scanned_ref.n
  let south = st.s
  let use_coll = st.use_collision
  let west = st.w
  let win_h = st.window_h
  let win_w = st.window_w
  let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, win_w*0.1, win_h*0.1)
  let max_vp_x = win_w - edge_pad
  let max_vp_y = win_h - edge_pad
  let pad_x = st.label_pad_x
  let pad_y = st.label_pad_y
  let x_guard_lim = win_w - LABEL_EDGE_REALIGN_X_GUARD_PX
  let y_guard_lo = LABEL_EDGE_REALIGN_Y_GUARD_PX
  let y_guard_hi = win_h - LABEL_EDGE_REALIGN_Y_GUARD_PX

  for (let i = arg2_start; arg4_step > 0 ? i < arg3_end : i >= arg3_end; i += arg4_step) {
    if (scanned >= max_cand) {
      arg8_scanned_ref.n = scanned
      return true
    }
    let s_idx = idxs[i]
    let o8 = s_idx*8
    let is_c = arg5_force_cap === 1 ? true : (arg5_force_cap === 0 ? false : ((hu[o8 + 3] & 0x80000000) !== 0))
    if (arg6_skip_caps && is_c)
      continue
    if (is_c && st.non_cap_min_quota > 0 && st.placed_labels.length >= st.effective_max_labels)
      continue
    let sp = hf[o8 + 2]
    let below_floor = arg7_apply_floor && !is_c && sp < min_sqrt_floor && pops[s_idx] < st.min_pop_floor && st.placed_non_caps >= st.non_cap_min_quota
    if (below_floor && st.empty_sectors === 0)
      break
    let c_lon = hf[o8]
    let c_lat = hf[o8 + 1]
    if (c_lat < south || c_lat > north)
      continue
    if (!lbl_wrap ? (c_lon < west || c_lon > east) : (c_lon < west && c_lon > east))
      continue

    if (!is_c)
      scanned++
    let d_lon = c_lon - m_c_lng
    let sx = half_w + d_lon*m_ws360
    if (sx < min_x || sx > max_x)
      continue
    let my_v = h64[s_idx*4 + 3]
    if (my_v !== my_v) {
      my_v = calcMercatorYFast(c_lat)
      h64[s_idx*4 + 3] = my_v
    }
    let sy = half_h + (my_v - m_c_my)*m_ws
    if (sy < min_y || sy > max_y)
      continue

    let is_empty_sec = pops[s_idx] >= st.min_empty_sector_pop && st.sector_counts[getScreenSectorIndex(st, sx, sy)] === 0
    if (below_floor && !is_empty_sec)
      continue
    if (!is_c && st.placed_labels.length >= st.effective_max_labels && st.placed_non_caps >= st.non_cap_min_quota && !is_empty_sec)
      continue

    let raw_r = rad_base + sp*rad_scale
    let rad = raw_r > max_r ? max_r : raw_r
    if (!isCityMarkerInViewport(sx, sy, rad, win_w, win_h))
      continue

    let allow_multislot = is_c || is_empty_sec || (st.hc_allow_noncap_multislot && (pops[s_idx] >= 10000 || st.slice.count <= 16000))
    let box_x1 = sx + rad + LABEL_DOT_GAP_PX
    let is_interior_safe = box_x1 >= edge_pad && sx < x_guard_lim && sy >= y_guard_lo && sy <= y_guard_hi
    let d4_row_off = -1
    if (!allow_multislot && is_interior_safe && use_coll && st.placed_n > 0) {
      let d4y = Math.floor((sy + 40)*0.25)
      if (d4y >= 0 && d4y < d4_rows) {
        d4_row_off = d4y*d4_rw
        let d4x = Math.floor((box_x1 + 80)*0.25)
        if (d4x >= 0 && d4x < d4_cols && (d4[d4_row_off + (d4x >>> 5)] & (1 << (d4x & 31))) !== 0)
          continue
      }
    }
    let hh = hf[o8 + 5]
    if (hh === 0) {
      let fs_v = calcLabelFontSizePx(pops[s_idx])
      hh = calcLabelHalfHeightPx(fs_v)
      hf[o8 + 5] = hh
    }
    let sub_extra_h = 0
    let tw: number
    if (is_c && st.show_national_labels) {
      let nat_m = computeCapitalNationalMetrics(st, s_idx, calcLabelFontSizeFromHalfHeight(hh))
      tw = nat_m.tw
      sub_extra_h = nat_m.sub_extra_h
    } else {
      tw = hf[o8 + 4]
    }
    if (tw === 0)
      continue
    let box_y1 = sy - hh
    let box_y2 = sy + hh + sub_extra_h

    let aligned_ref: ViewportAlignedLabelBox | undefined = undefined
    let box_x2: number
    if (tw > 0) {
      box_x2 = box_x1 + tw
      if (box_x1 < edge_pad || box_x2 > max_vp_x || box_y1 < edge_pad || box_y2 > max_vp_y) {
        computeViewportAlignedLabelLayout(sx, sy, rad, tw, hh, pad_x, pad_y, win_w, win_h, tmp_aligned_box, st.label_alignment, st.label_force_middle)
        box_x1 = tmp_aligned_box.box_x1
        box_x2 = tmp_aligned_box.box_x2
        box_y1 = tmp_aligned_box.box_y1
        box_y2 = tmp_aligned_box.box_y2
        aligned_ref = tmp_aligned_box.is_aligned ? tmp_aligned_box : undefined
      } else if (d4_row_off >= 0) {
        let d4x2 = Math.floor((box_x2 - LABEL_MIN_WIDTH_PX + 80)*0.25)
        if (d4x2 >= 0 && d4x2 < d4_cols && (d4[d4_row_off + (d4x2 >>> 5)] & (1 << (d4x2 & 31))) !== 0)
          continue
        if (tw > 52) {
          let d4xm = Math.floor(((box_x1 + box_x2 - LABEL_MIN_WIDTH_PX)*0.5 + 80)*0.25)
          if (d4xm >= 0 && d4xm < d4_cols && (d4[d4_row_off + (d4xm >>> 5)] & (1 << (d4xm & 31))) !== 0)
            continue
        }
      }
      if (use_coll && st.placed_n > 0) {
        let f_pad_x = 4 + (is_c ? 0 : st.hc_noncap_pad_x)
        let f_pad_y = 2 + (is_c ? 0 : st.hc_noncap_pad_y)
        let gx1 = Math.floor((box_x1 - f_pad_x + 144)*inv72)
        if (gx1 < 0)
          gx1 = 0
        let gx2 = Math.floor((box_x2 + f_pad_x + 144)*inv72)
        if (gx2 >= coll_cols)
          gx2 = coll_cols - 1
        let gy1 = Math.floor((box_y1 - f_pad_y + 64)*inv32)
        if (gy1 < 0)
          gy1 = 0
        let gy2 = Math.floor((box_y2 + f_pad_y + 64)*inv32)
        if (gy2 >= coll_rows)
          gy2 = coll_rows - 1
        let hit = false
        for (let y = gy1; y <= gy2 && !hit; y++) {
          let row_off = y*coll_cols
          for (let x = gx1; x <= gx2; x++) {
            let cell = row_off + x
            if (coll_cell_gen[cell] !== coll_gen)
              continue
            for (let k = coll_cell_head[cell]; k !== -1; k = n_next[k]) {
              let bi = n_box[k]
              if (box_x1 < px2[bi] + f_pad_x && box_x2 > px1[bi] - f_pad_x && box_y1 < py2[bi] + f_pad_y && box_y2 > py1[bi] - f_pad_y) {
                hit = true
                break
              }
            }
            if (hit)
              break
          }
        }
        if (hit) {
          if (!allow_multislot || !findFallbackCartographicSlot(st, sx, sy, rad, tw, hh, is_c))
            continue
          box_x1 = tmp_aligned_box.box_x1
          box_x2 = tmp_aligned_box.box_x2
          box_y1 = tmp_aligned_box.box_y1
          box_y2 = tmp_aligned_box.box_y2
          aligned_ref = tmp_aligned_box
        }
      }
    } else {
      let fs = calcLabelFontSizeFromHalfHeight(hh)
      if (!allow_multislot && is_interior_safe && use_coll && st.placed_n > 0) {
        if (collidesInFlatGrid(box_x1, box_y1, box_x1 + LABEL_MIN_WIDTH_PX, box_y2, px1, py1, px2, py2, coll_cols, coll_rows, coll_gen))
          continue
      }
      let em_w = getCachedShortNameEm(st.slice, st.render_cache, s_idx, st.req.displayOptions)
      if (em_w <= 0) {
        hf[o8 + 4] = 0
        continue
      }
      tw = calcLabelWidthPxFromEm(em_w, fs)
      hf[o8 + 4] = tw
      if (!resolveBoxWithFallback(st, sx, sy, rad, tw, hh, allow_multislot, -1))
        continue
      box_x1 = tmp_aligned_box.box_x1
      box_x2 = tmp_aligned_box.box_x2
      box_y1 = tmp_aligned_box.box_y1
      box_y2 = tmp_aligned_box.box_y2
      aligned_ref = tmp_aligned_box.is_aligned ? tmp_aligned_box : undefined
    }

    let prev_n = st.placed_n
    let reached = commitPlacedLabel(st, s_idx, is_c, pops[s_idx], c_lon, c_lat, rad, box_x1, box_y1, box_x2, box_y2, aligned_ref)
    if (st.placed_n !== prev_n) {
      let cur_nodes = getFlatCollisionNodes()
      n_box = cur_nodes.node_box
      n_next = cur_nodes.node_next
    }
    if (reached) {
      arg8_scanned_ref.n = scanned
      return true
    }
  }

  arg8_scanned_ref.n = scanned

  //Return statement
  return false
}


/**
 * Projects, collision-tests, and (if clear) places one candidate settlement label with zero nested closures.
 * Returns `true` when `effective_max_labels` has been reached.
 *
 * @param {PlacerState} arg0_st
 * @param {number} arg1_s_idx
 * @param {boolean} arg2_is_c
 * @param {number} arg3_pop
 *
 * @returns {boolean}
 */
export function tryPlaceLabelCandidate (
  arg0_st: PlacerState,
  arg1_s_idx: number,
  arg2_is_c: boolean,
  arg3_pop: number
): boolean {
  let st = arg0_st
  let s_idx = arg1_s_idx
  let is_c = arg2_is_c
  let pop = arg3_pop
  if (st.placed_idx_set.has(s_idx))
    return false
  if (is_c && st.non_cap_min_quota > 0 && st.placed_labels.length >= st.effective_max_labels)
    return false
  let hf = st.hot_f32
  let o8 = s_idx*8
  let c_lon = hf[o8]
  let c_lat = hf[o8 + 1]
  let coords = st.coords
  let o2 = s_idx*2

  let px = c_lon
  let py = c_lat
  let sx: number
  let sy: number
  if (st.is_globe) {
    let g_arr = st.render_cache.globe_xyz
    let o3 = s_idx*3
    let ux: number
    let uy: number
    let uz: number
    if (g_arr && g_arr[o3] === g_arr[o3]) {
      ux = g_arr[o3]
      uy = g_arr[o3 + 1]
      uz = g_arr[o3 + 2]
    } else {
      g_arr = ensureCachedGlobeXYZ(st.render_cache, coords, s_idx)
      ux = g_arr[o3]
      uy = g_arr[o3 + 1]
      uz = g_arr[o3 + 2]
    }
    if (st.cam_len > 0.001 && (ux*st.cam_nx + uy*st.cam_ny + uz*st.cam_nz - st.horizon_dot) < -0.005)
      return false
    if (st.has_globe_mat) {
      let w_clip = st.g_p3*ux + st.g_p7*uy + st.g_p11*uz + st.g_p15
      if (w_clip === 0)
        return false
      let inv_w = 1/w_clip
      sx = (st.g_p0*ux + st.g_p4*uy + st.g_p8*uz + st.g_p12)*inv_w
      sy = (st.g_p1*ux + st.g_p5*uy + st.g_p9*uz + st.g_p13)*inv_w
    } else if (st.globe_viewport) {
      let gp = st.globe_viewport.project([c_lon, c_lat])
      sx = gp[0]
      sy = gp[1]
    } else {
      return false
    }
  } else if (st.is_cartesian) {
    if (st.is_equal_earth) {
      let ee_arr = st.render_cache.ee_xy
      if (ee_arr && ee_arr[o2] === ee_arr[o2]) {
        px = ee_arr[o2]
        py = ee_arr[o2 + 1]
      } else {
        ee_arr = ensureCachedEqualEarthXY(st.render_cache, coords, s_idx)
        px = ee_arr[o2]
        py = ee_arr[o2 + 1]
      }
    }
    sx = st.half_w + (px - st.cart_target_x)*st.scale
    sy = st.half_h - (py - st.cart_target_y)*st.scale
  } else if (st.merc_is_flat) {
    let d_lon = c_lon - st.m_c_lng
    let my_v = st.hot_f64[s_idx*4 + 3]
    if (my_v !== my_v) {
      my_v = calcMercatorYFast(c_lat)
      st.hot_f64[s_idx*4 + 3] = my_v
    }
    sx = st.half_w + d_lon*st.m_ws_over_360
    sy = st.half_h + (my_v - st.m_c_merc_y)*st.m_world_size
  } else {
    let d_lon = c_lon - st.m_c_lng
    let my_v = st.hot_f64[s_idx*4 + 3]
    if (my_v !== my_v) {
      my_v = calcMercatorYFast(c_lat)
      st.hot_f64[s_idx*4 + 3] = my_v
    }
    let dx = d_lon*st.m_ws_over_360
    let dy = (my_v - st.m_c_merc_y)*st.m_world_size
    let x_rot = dx*st.m_cos_b + dy*st.m_sin_b
    let y_rot = -dx*st.m_sin_b + dy*st.m_cos_b
    let z_cam = st.m_d - y_rot*st.m_sin_p
    if (z_cam <= 1.0)
      return false
    let inv_z = st.m_d/z_cam
    sx = st.half_w + x_rot*inv_z
    sy = st.half_h + y_rot*st.m_cos_p*inv_z
  }

  if (sx < st.min_x_lim || sx > st.max_x_lim || sy < st.min_y_lim || sy > st.max_y_lim || sx !== sx || sy !== sy)
    return false

  let rad: number
  if (st.is_unit_contrast) {
    let raw_r = (st.min_radius + hf[o8 + 2]*st.rad_mul)*st.zoom_factor
    rad = raw_r > st.max_radius ? st.max_radius : raw_r
  } else {
    rad = calcRadForPop(st, pop)
  }
  let win_w = st.window_w
  let win_h = st.window_h
  if (!isCityMarkerInViewport(sx, sy, rad, win_w, win_h))
    return false

  let is_empty_sec = pop >= st.min_empty_sector_pop && st.sector_counts[getScreenSectorIndex(st, sx, sy)] === 0
  if (!is_c && st.placed_labels.length >= st.effective_max_labels && st.placed_non_caps >= st.non_cap_min_quota && !is_empty_sec)
    return false
  if (st.apply_pop_floor && !is_c && pop < st.min_pop_floor && st.placed_non_caps >= st.non_cap_min_quota && !is_empty_sec)
    return false

  let allow_multislot = is_c || is_empty_sec || (st.hc_allow_noncap_multislot && (pop >= 10000 || st.slice.count <= 16000))
  let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, win_w*0.1, win_h*0.1)
  let box_x1 = sx + rad + LABEL_DOT_GAP_PX
  let is_interior_safe = (
    box_x1 >= edge_pad &&
    sx < win_w - LABEL_EDGE_REALIGN_X_GUARD_PX &&
    sy >= LABEL_EDGE_REALIGN_Y_GUARD_PX &&
    sy <= win_h - LABEL_EDGE_REALIGN_Y_GUARD_PX
  )

  //L1 exact 2x2px Minkowski dead-zone single-bit reject (slot-0-only fast path)
  let dty = 0
  let dead_row_off = -1
  if (!allow_multislot && is_interior_safe && st.use_dead_bits && st.placed_n > 0) {
    dty = Math.floor((sy + 40)*0.5)
    if (dty >= 0 && dty < st.dead_rows) {
      dead_row_off = dty*st.dead_row_words
      let dtx = Math.floor((box_x1 + 80)*0.5)
      if (dtx >= 0 && dtx < st.dead_cols) {
        if ((st.dead_bits[dead_row_off + (dtx >>> 5)] & (1 << (dtx & 31))) !== 0)
          return false
      }
    }
  }

  let sub_extra_h = 0
  let tw: number
  let hh: number
  if (st.label_font_scale !== 1 || st.label_halo || (is_c && st.show_national_labels)) {
    let fs_v = calcLabelFontSizePx(pop, st.label_font_scale)
    hh = calcLabelHalfHeightPx(fs_v, st.label_font_scale, st.label_halo)
    if (is_c && st.show_national_labels) {
      let nat_m = computeCapitalNationalMetrics(st, s_idx, fs_v)
      tw = nat_m.tw
      sub_extra_h = nat_m.sub_extra_h
    } else {
      let em_w = getCachedShortNameEm(st.slice, st.render_cache, s_idx, st.req.displayOptions)
      if (em_w <= 0)
        return false
      tw = calcLabelWidthPxFromEm(em_w, fs_v, st.label_font_scale, st.label_halo)
    }
    if (tw <= 0)
      return false
  } else {
    tw = hf[o8 + 4]
    if (tw === 0)
      return false
    hh = hf[o8 + 5]
    if (hh === 0) {
      let fs_v = calcLabelFontSizePx(pop)
      hh = calcLabelHalfHeightPx(fs_v)
      hf[o8 + 5] = hh
    }
    if (tw < 0) {
      let fs = calcLabelFontSizeFromHalfHeight(hh)
      if (!allow_multislot && is_interior_safe && st.use_collision && st.placed_n > 0) {
        if (collidesInFlatGrid(box_x1, sy - hh, box_x1 + LABEL_MIN_WIDTH_PX, sy + hh, st.placed_x1, st.placed_y1, st.placed_x2, st.placed_y2, st.coll_cols, st.coll_rows, st.coll_gen))
          return false
      }
      let em_w = getCachedShortNameEm(st.slice, st.render_cache, s_idx, st.req.displayOptions)
      if (em_w <= 0) {
        hf[o8 + 4] = 0
        return false
      }
      tw = calcLabelWidthPxFromEm(em_w, fs)
      hf[o8 + 4] = tw
    }
  }

  if (!resolveBoxWithFallback(st, sx, sy, rad, tw, hh, allow_multislot, dead_row_off, sub_extra_h, is_c))
    return false

  //Return statement
  return commitPlacedLabel(
    st,
    s_idx,
    is_c,
    pop,
    px,
    py,
    rad,
    tmp_aligned_box.box_x1,
    tmp_aligned_box.box_y1,
    tmp_aligned_box.box_x2,
    tmp_aligned_box.box_y2,
    tmp_aligned_box.is_aligned ? tmp_aligned_box : undefined
  )
}
