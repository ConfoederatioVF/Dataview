import { formatPrefixedCapitalNationalLabel } from '../atlas/polity_short_names.ts'
import { DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N } from '../geopng/types.ts'
import {
  collidesInLabelGrid,
  collidesLabelBoxesInGrid,
  findConflictsInLabelGrid,
  hasNearbyDuplicateLabelName,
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
  computeStickyLabelSlotBox,
  estimateStringLabelWidthPx,
  getPreferredHorizontalSlotForRule,
  isBoxAllowedByLabelRule,
  isCityMarkerInViewport,
  isStrictSideLockedRule,
  LABEL_DUPLICATE_NAME_RADIUS_PX,
  LABEL_SLOT_COUNT,
  normaliseLabelNameForDedup,
  resolveCapitalEnvelopeSlot,
  resolveLabelCollisionPadding,
  resolveLabelPlacementRule,
  resolveStandardEnvelopeSlot,
  resolveTop50FallbackSlot,
  type MiddleAlignedLabelBox,
} from './stadester_label_metrics.ts'
import {
  buildLabelProjectionParams,
  projectCityToScreen,
  tmp_label_proj_out,
} from './stadester_label_projection.ts'
import {
  createMergedPriorityCursor,
  resolveTemporalBoostsForSlice,
  type LabelTemporalState,
} from './stadester_label_temporal.ts'
import {
  getCachedLabelMeta,
  getCachedShortNameEm,
  getSliceRenderCache,
} from './stadester_layout_accel.ts'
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
  temporal_state?: LabelTemporalState | null
  zoom: number
  zoom_factor: number
}

interface Top10PlacedMeta {
  hh: number
  is_side_locked: boolean
  rad: number
  s_idx: number
  slot: number
  sx: number
  sy: number
  tw: number
}

let INV_100K = 1/100000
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
 * Places non-overlapping, strictly `vertical-align: middle` settlement labels for the active viewport.
 *
 * Three-tier strict descending-population priority with exact 24h-ago zoom population floors and
 * zero sparse-sector rescue:
 * - Tier 0: Top N largest on-screen settlements (configurable, default 50; guaranteed displayed with single-swap horizontal resolution).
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
  let label_padding = req.labelPadding !== false
  let coll_pad = resolveLabelCollisionPadding(label_padding, label_font_scale)
  let pops = slice.pops
  let prefixed_national = Boolean(req.prefixedNationalLabels)
  let render_cache = getSliceRenderCache(slice, req.displayOptions)
  let show_capitals = req.showCapitals
  let top_priority_count = (req.labelGuaranteedTopN !== undefined && Number.isFinite(req.labelGuaranteedTopN))
    ? Math.max(0, Math.round(req.labelGuaranteedTopN))
    : DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N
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

  let raw_effective_max = req.heuristicCulling
    ? thresholds.maxLabels
    : (use_collision ? Math.max(500, thresholds.maxLabels) : Math.min(ctx.p_len, 2000))
  let effective_max_labels = Math.max(Math.min(top_priority_count, ctx.p_len), raw_effective_max)
  let max_candidates = req.heuristicCulling ? thresholds.maxLabelCandidates : 0x7FFFFFFF
  let min_pop_floor = thresholds.labelMinPop
  let proj = buildLabelProjectionParams(req, zoom)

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

  let nextNonCapDesc = (arg0_cursor: { idx: number }): number => {
    if (stream_mode === 'slice_desc') {
      for (; arg0_cursor.idx < slice.count;) {
        let idx = arg0_cursor.idx++
        if (show_capitals && cap_arr[idx] === 1)
          continue
        if (!(pops[idx] >= 0.01))
          continue
        if (!inBbox(idx))
          continue
        return idx
      }
    } else if (stream_mode === 'sel_asc' && ctx.selected_idxs) {
      let sel_idxs = ctx.selected_idxs
      for (; arg0_cursor.idx >= 0;) {
        let s_idx = sel_idxs[arg0_cursor.idx--]
        if (show_capitals && cap_arr[s_idx] === 1)
          continue
        if (!inBbox(s_idx))
          continue
        return s_idx
      }
    } else if (stream_mode === 'two_desc' && ctx.raw_selected_idxs) {
      let raw_idxs = ctx.raw_selected_idxs
      for (; arg0_cursor.idx < ctx.p_len;) {
        let s_idx = raw_idxs[arg0_cursor.idx++]
        if (show_capitals && cap_arr[s_idx] === 1)
          continue
        if (!inBbox(s_idx))
          continue
        return s_idx
      }
    } else if (non_cap_sorted_fallback) {
      if (arg0_cursor.idx < non_cap_sorted_fallback.length)
        return non_cap_sorted_fallback[arg0_cursor.idx++]
    }
    return -1
  }

  let forEachNonCapDesc = (arg0_cb: (arg0_idx: number) => boolean): void => {
    let cursor = { idx: stream_mode === 'sel_asc' ? ctx.p_len - 1 : 0 }
    for (let s_idx = nextNonCapDesc(cursor); s_idx !== -1; s_idx = nextNonCapDesc(cursor)) {
      if (arg0_cb(s_idx))
        break
    }
  }

  //Playback-only temporal hysteresis (null on all static/paused views so static layout is 100% untouched)
  let min_sel_pop = 0
  if (!ctx.all_visible_selected && !ctx.sel_pos_gen && ctx.p_len > 0) {
    if (ctx.is_pop_asc && ctx.selected_idxs)
      min_sel_pop = pops[ctx.selected_idxs[0]]
    else if (ctx.is_two_desc_runs && ctx.raw_selected_idxs)
      min_sel_pop = pops[ctx.raw_selected_idxs[ctx.p_len - 1]]
  }
  let temporal_boosts = ctx.temporal_state
    ? resolveTemporalBoostsForSlice(
        slice,
        grid,
        cap_arr,
        show_capitals,
        ctx.temporal_state,
        ctx.current_year,
        req.projection,
        (arg0_idx) => {
          if (!inBbox(arg0_idx))
            return false
          if (ctx.all_visible_selected)
            return true
          if (ctx.sel_pos_gen)
            return ctx.sel_pos_gen[arg0_idx] === ctx.sel_pos_gen_val
          return (show_capitals && cap_arr[arg0_idx] === 1) || pops[arg0_idx] >= min_sel_pop
        }
      )
    : null
  let tb_anchors = temporal_boosts ? temporal_boosts.anchor_by_idx : null
  let tb_cap_idxs = temporal_boosts?.has_priority_hysteresis ? temporal_boosts.boosted_cap_idxs : null
  let tb_cap_effs = temporal_boosts?.has_priority_hysteresis ? temporal_boosts.boosted_cap_eff_pops : null
  let tb_nc_idxs = temporal_boosts?.has_priority_hysteresis ? temporal_boosts.boosted_non_cap_idxs : null
  let tb_nc_effs = temporal_boosts?.has_priority_hysteresis ? temporal_boosts.boosted_non_cap_eff_pops : null
  let tb_set = temporal_boosts?.has_priority_hysteresis ? temporal_boosts.boosted_idx_set : null
  let tb_sticky = temporal_boosts ? temporal_boosts.sticky_by_idx : null
  let tb_top_effs = temporal_boosts?.has_priority_hysteresis ? temporal_boosts.boosted_top_eff_pops : null
  let tb_top_idxs = temporal_boosts?.has_priority_hysteresis ? temporal_boosts.boosted_top_idxs : null
  let tb_top_set = temporal_boosts?.has_priority_hysteresis ? temporal_boosts.boosted_top_set : null

  let makeCapCursor = () => {
    let raw_ptr = 0
    return createMergedPriorityCursor(
      tb_cap_idxs,
      tb_cap_effs,
      tb_set,
      pops,
      () => (raw_ptr < cap_cands.length ? cap_cands[raw_ptr++] : -1)
    )
  }
  let makeNonCapCursor = () => {
    let raw_cursor = { idx: stream_mode === 'sel_asc' ? ctx.p_len - 1 : 0 }
    return createMergedPriorityCursor(
      tb_nc_idxs,
      tb_nc_effs,
      tb_set,
      pops,
      () => nextNonCapDesc(raw_cursor)
    )
  }

  //Exact monotonic population-floor eligibility check for non-capitals matching 24h-ago heuristics
  let apply_pop_floor = false
  if (req.heuristicCulling && min_pop_floor > 1) {
    let above_floor = 0
    forEachNonCapDesc((arg0_idx) => {
      if (pops[arg0_idx] < min_pop_floor)
        return true
      above_floor++
      if (above_floor > thresholds.maxLabels) {
        apply_pop_floor = true
        return true
      }
      return false
    })
  }

  let cap_label_limit = effective_max_labels
  resetLabelCollisionGrid(
    window_w,
    window_h,
    Math.min(4000, Math.max(512, effective_max_labels*2)),
    coll_pad.pad_x,
    coll_pad.pad_y,
    coll_pad.ink_trim_x,
    coll_pad.ink_trim_y
  )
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
    arg12_other_names: string[] | undefined,
    arg13_tier: number,
    arg14_is_side_locked?: boolean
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
        arg10_norm_name,
        coords[arg0_s_idx*2],
        coords[arg0_s_idx*2 + 1]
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
      labelTier: arg13_tier,
      name: arg11_meta.full_name,
      other_names: arg12_other_names,
      pixelRadius: arg5_rad,
      population: arg6_pop,
      position: proj.is_equal_earth ? [tmp_label_proj_out.px, tmp_label_proj_out.py, 0] : arg11_meta.pos_geo,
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
        is_side_locked: Boolean(arg14_is_side_locked),
        rad: arg5_rad,
        s_idx: arg0_s_idx,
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

  //Tier 0: Top N largest on-screen settlements (strictly raw pop desc on static/paused frames;
  //during playback applies 1,18x incumbency hysteresis + sticky Ring 1–3 slots to eliminate cluster reflow cascades)
  let t0_cap_ptr = 0
  let t0_nc_cursor = { idx: stream_mode === 'sel_asc' ? ctx.p_len - 1 : 0 }
  let t0_next_c = t0_cap_ptr < cap_cands.length ? cap_cands[t0_cap_ptr++] : -1
  let t0_next_n = nextNonCapDesc(t0_nc_cursor)
  let nextRawTopCand = (): number => {
    if (t0_next_c === -1 && t0_next_n === -1)
      return -1
    let pick_c = (t0_next_c !== -1 && t0_next_n !== -1)
      ? pops[t0_next_c] >= pops[t0_next_n]
      : t0_next_c !== -1
    if (pick_c) {
      let res = t0_next_c
      t0_next_c = t0_cap_ptr < cap_cands.length ? cap_cands[t0_cap_ptr++] : -1
      return res
    }
    let res = t0_next_n
    t0_next_n = nextNonCapDesc(t0_nc_cursor)
    return res
  }
  let t0_stream = createMergedPriorityCursor(tb_top_idxs, tb_top_effs, tb_top_set, pops, nextRawTopCand)

  let top10_target = Math.min(top_priority_count, effective_max_labels)
  let top10_probes = 0
  let max_top10_probes = Math.max(1500, top10_target*4)
  let dup_r2 = LABEL_DUPLICATE_NAME_RADIUS_PX*LABEL_DUPLICATE_NAME_RADIUS_PX
  let t0_cands: Array<{
    hh: number
    is_c: boolean
    meta: ReturnType<typeof getCachedLabelMeta>
    norm_name: string
    other_names: string[] | undefined
    pop: number
    px: number
    py: number
    rad: number
    s_idx: number
    sx: number
    sy: number
    tw: number
  }> = []
  let t0_seen_idx = new Set<number>()

  //Pre-collect all Top-50 on-screen candidates so fallback placement protects every Top-50 marker dot from being stolen
  for (; t0_cands.length < top10_target && top10_probes < max_top10_probes;) {
    let t0_item = t0_stream.peek()
    if (!t0_item)
      break
    let s_idx = t0_item.s_idx
    t0_stream.consume()
    if (t0_seen_idx.has(s_idx))
      continue
    if (!projectCityToScreen(proj, slice, render_cache, s_idx))
      continue

    let sx = tmp_label_proj_out.sx
    let sy = tmp_label_proj_out.sy
    let pop = pops[s_idx]
    let rad = calcRad(pop)
    if (!isCityMarkerInViewport(sx, sy, rad, window_w, window_h))
      continue
    top10_probes++

    let is_c = Boolean(show_capitals && cap_arr[s_idx] === 1)
    let meta = getCachedLabelMeta(slice, render_cache, s_idx, req.displayOptions)
    if (!meta.short_name)
      continue
    let norm_name = normaliseLabelNameForDedup(meta.short_name)
    if (use_collision && norm_name) {
      let dup_found = false
      for (let d = 0; d < t0_cands.length; d++) {
        let prev_c = t0_cands[d]
        if (prev_c.norm_name === norm_name) {
          let ddx = sx - prev_c.sx
          let ddy = sy - prev_c.sy
          if (ddx*ddx + ddy*ddy < dup_r2) {
            dup_found = true
            break
          }
        }
      }
      if (dup_found)
        continue
    }

    let other_names = meta.other_names ?? (is_c ? getColumnarOtherNames(slice, s_idx) : undefined)
    let fs = calcLabelFontSizePx(pop, label_font_scale)
    let hh = calcLabelHalfHeightPx(fs, label_font_scale)
    let tw = resolveLabelWidthPx(s_idx, is_c, fs, meta.short_name, meta.full_name, other_names)
    if (tw <= 0)
      continue

    t0_seen_idx.add(s_idx)
    t0_cands.push({
      hh, is_c, meta, norm_name, other_names, pop,
      px: tmp_label_proj_out.px, py: tmp_label_proj_out.py, rad, s_idx, sx, sy, tw,
    })
  }

  let overlapsOtherTop50Marker = (
    arg0_ci: number,
    arg1_x1: number,
    arg2_y1: number,
    arg3_x2: number,
    arg4_y2: number
  ): boolean => {
    for (let j = 0; j < t0_cands.length; j++) {
      if (j === arg0_ci)
        continue
      let oc = t0_cands[j]
      if (arg2_y1 >= oc.sy + 7.5 || arg4_y2 <= oc.sy - 7.5)
        continue
      let m_pad = Math.max(3.25, Math.min(6, oc.rad)) + 1.5
      if (arg1_x1 < oc.sx + m_pad && arg3_x2 > oc.sx - m_pad && arg2_y1 < oc.sy + m_pad && arg4_y2 > oc.sy - m_pad)
        return true
    }
    return false
  }

  let tight_pad_x = coll_pad.tight_delta_x
  let tight_pad_y = coll_pad.tight_delta_y

  for (let ci = 0; ci < t0_cands.length; ci++) {
    let cand = t0_cands[ci]
    let hh = cand.hh
    let is_c = cand.is_c
    let meta = cand.meta
    let norm_name = cand.norm_name
    let other_names = cand.other_names
    let pop = cand.pop
    let rad = cand.rad
    let s_idx = cand.s_idx
    let sx = cand.sx
    let sy = cand.sy
    let tw = cand.tw
    tmp_label_proj_out.px = cand.px
    tmp_label_proj_out.py = cand.py

    let label_rule = resolveLabelPlacementRule(meta.short_name, meta.key, ctx.current_year)
    let is_side_locked = isStrictSideLockedRule(label_rule)
    let is_strict_vertical = Boolean(is_side_locked && (label_rule!.side === 'north' || label_rule!.side === 'south'))
    let has_prev_side = Boolean(tb_anchors && tb_anchors.has(s_idx))
    let pref_slot_0 = getPreferredHorizontalSlotForRule(label_rule, (tb_anchors && tb_anchors.get(s_idx) === 'end') ? 1 : 0)
    let slot_count_0 = is_side_locked ? 1 : LABEL_SLOT_COUNT
    let prev_sticky = tb_sticky ? tb_sticky.get(s_idx) : undefined
    let chosen_slot = -1

    //0. Playback-only sticky custom slot: preserve exact previous envelope placement when still clear & within 1 line height
    if (prev_sticky && prev_sticky.has_custom_offset) {
      if (
        computeStickyLabelSlotBox(prev_sticky, sx, sy, tw, hh, label_pad_x, window_w, window_h, tmp_slot_box, rad) &&
        isBoxAllowedByLabelRule(tmp_slot_box, sx, sy, label_rule) &&
        (!use_collision || !collidesLabelBoxesInGrid(tmp_slot_box.box_x1, tmp_slot_box.box_y1, tmp_slot_box.box_x2, tmp_slot_box.box_y2, tight_pad_y, tight_pad_x))
      ) {
        chosen_slot = 99
      }
    }

    //1. Try clean non-overlapping middle-aligned horizontal slot (protect all Top-50 dots on static/new cities; preserve incumbent side on playback)
    if (!is_strict_vertical) {
      for (let m_pass = (has_prev_side ? 1 : 0); m_pass < 2 && chosen_slot === -1; m_pass++) {
        let guard_all_dots = m_pass === 0
        for (let si = 0; si < slot_count_0 && chosen_slot === -1; si++) {
          let slot = si === 0 ? pref_slot_0 : (1 - pref_slot_0)
          if (!computeMiddleAlignedLabelSlot(slot, sx, sy, rad, tw, hh, label_pad_x, window_w, window_h, tmp_slot_box))
            continue
          if (use_collision && collidesInLabelGrid(tmp_slot_box.box_x1, tmp_slot_box.box_y1, tmp_slot_box.box_x2, tmp_slot_box.box_y2, label_font_scale))
            continue
          if (use_collision && guard_all_dots && overlapsOtherTop50Marker(ci, tmp_slot_box.box_x1, tmp_slot_box.box_y1, tmp_slot_box.box_x2, tmp_slot_box.box_y2))
            continue
          chosen_slot = slot
        }
      }
    }

    //2. Single-swap resolution: if blocked by exactly one earlier Top-50 horizontal label, flip it to its opposite side
    //(during playback never flip an incumbent that already held a sticky side on the previous frame; never flip side-locked labels)
    if (chosen_slot === -1 && use_collision && !is_strict_vertical) {
      let new_m_pad = Math.max(3.25, Math.min(6, rad)) + 1.5
      for (let si = 0; si < slot_count_0 && chosen_slot === -1; si++) {
        let slot = si === 0 ? pref_slot_0 : (1 - pref_slot_0)
        if (!computeMiddleAlignedLabelSlot(slot, sx, sy, rad, tw, hh, label_pad_x, window_w, window_h, tmp_slot_box))
          continue
        let conf = findConflictsInLabelGrid(tmp_slot_box.box_x1, tmp_slot_box.box_y1, tmp_slot_box.box_x2, tmp_slot_box.box_y2, -1)
        if (conf.blocker_count !== 1 || conf.last_blocker_idx < 0 || conf.last_blocker_idx >= top10_meta.length)
          continue

        let b_idx = conf.last_blocker_idx
        let b_meta = top10_meta[b_idx]
        if (b_meta.is_side_locked || (b_meta.slot !== 0 && b_meta.slot !== 1))
          continue
        if (tb_sticky && tb_sticky.has(b_meta.s_idx))
          continue
        let b_alt_slot = 1 - b_meta.slot
        if (!computeMiddleAlignedLabelSlot(b_alt_slot, b_meta.sx, b_meta.sy, b_meta.rad, b_meta.tw, b_meta.hh, label_pad_x, window_w, window_h, tmp_alt_slot_box))
          continue

        //Ensure blocker's opposite side is clear of all other placed labels, the new box, and the new dot
        let b_conf = findConflictsInLabelGrid(tmp_alt_slot_box.box_x1, tmp_alt_slot_box.box_y1, tmp_alt_slot_box.box_x2, tmp_alt_slot_box.box_y2, b_idx)
        if (b_conf.blocker_count !== 0)
          continue
        if (
          tmp_alt_slot_box.box_x1 < tmp_slot_box.box_x2 + coll_pad.pad_x &&
          tmp_alt_slot_box.box_x2 > tmp_slot_box.box_x1 - coll_pad.pad_x &&
          tmp_alt_slot_box.box_y1 < tmp_slot_box.box_y2 + coll_pad.pad_y &&
          tmp_alt_slot_box.box_y2 > tmp_slot_box.box_y1 - coll_pad.pad_y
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

    //3..6. Shared Top-50 fallback cascade: exhaust vertical-align: middle + tight wedges protecting all Top-50 dots first
    if (chosen_slot === -1) {
      chosen_slot = resolveTop50FallbackSlot(
        sx,
        sy,
        rad,
        tw,
        hh,
        label_pad_x,
        window_w,
        window_h,
        pref_slot_0,
        (arg0_box) => !use_collision || !collidesLabelBoxesInGrid(arg0_box.box_x1, arg0_box.box_y1, arg0_box.box_x2, arg0_box.box_y2, tight_pad_y, tight_pad_x),
        (arg0_box) => !use_collision || !overlapsOtherTop50Marker(ci, arg0_box.box_x1, arg0_box.box_y1, arg0_box.box_x2, arg0_box.box_y2),
        tmp_slot_box,
        label_rule
      )
    }

    if (chosen_slot === -1)
      continue

    commitEntry(s_idx, is_c, true, sx, sy, rad, pop, tw, hh, chosen_slot, norm_name, meta, other_names, 4, is_side_locked)
  }

  let tryPlace = (arg0_s_idx: number, arg1_is_c: boolean, arg2_tier: number, arg3_tier_limit: number): boolean => {
    let s_idx = arg0_s_idx
    if (placed_idx_set.has(s_idx))
      return false

    if (!projectCityToScreen(proj, slice, render_cache, s_idx))
      return false

    let sx = tmp_label_proj_out.sx
    let sy = tmp_label_proj_out.sy
    let pop = pops[s_idx]
    let rad = calcRad(pop)
    if (!isCityMarkerInViewport(sx, sy, rad, window_w, window_h))
      return false

    tier_scanned++

    let meta = getCachedLabelMeta(slice, render_cache, s_idx, req.displayOptions)
    if (!meta.short_name)
      return false

    let is_major_cap = arg1_is_c && arg2_tier >= 3
    let norm_name = normaliseLabelNameForDedup(meta.short_name)
    if (use_collision) {
      if (is_major_cap) {
        if (hasNearbyDuplicateLabelName(sx, sy, norm_name))
          return false
      } else if (hasNearbyPlacedMarkerOrDuplicate(sx, sy, norm_name)) {
        return false
      }
    }

    let other_names = meta.other_names ?? (arg1_is_c ? getColumnarOtherNames(slice, s_idx) : undefined)
    let fs = calcLabelFontSizePx(pop, label_font_scale)
    let hh = calcLabelHalfHeightPx(fs, label_font_scale)
    let tw = resolveLabelWidthPx(s_idx, arg1_is_c, fs, meta.short_name, meta.full_name, other_names)
    if (tw <= 0)
      return false

    let label_rule = resolveLabelPlacementRule(meta.short_name, meta.key, ctx.current_year)
    let is_side_locked = isStrictSideLockedRule(label_rule)
    let is_strict_vertical = Boolean(is_side_locked && (label_rule!.side === 'north' || label_rule!.side === 'south'))
    let pref_slot = getPreferredHorizontalSlotForRule(label_rule, (tb_anchors && tb_anchors.get(s_idx) === 'end') ? 1 : 0)
    let prev_sticky = tb_sticky ? tb_sticky.get(s_idx) : undefined
    let chosen_slot = -1

    let isStrictClear = (arg0_box: MiddleAlignedLabelBox): boolean => (
      !use_collision ||
      !collidesInLabelGrid(arg0_box.box_x1, arg0_box.box_y1, arg0_box.box_x2, arg0_box.box_y2, label_font_scale)
    )
    let isTightTextClear = (arg0_box: MiddleAlignedLabelBox): boolean => (
      !use_collision ||
      !collidesLabelBoxesInGrid(arg0_box.box_x1, arg0_box.box_y1, arg0_box.box_x2, arg0_box.box_y2, tight_pad_y, tight_pad_x)
    )

    //Playback-only sticky custom slot: keep prior envelope placement stable across frames when still clear & within 1 line height
    if (prev_sticky && prev_sticky.has_custom_offset && arg2_tier !== 1) {
      if (
        computeStickyLabelSlotBox(prev_sticky, sx, sy, tw, hh, label_pad_x, window_w, window_h, tmp_slot_box, rad) &&
        isBoxAllowedByLabelRule(tmp_slot_box, sx, sy, label_rule) &&
        (is_major_cap ? isTightTextClear(tmp_slot_box) : isStrictClear(tmp_slot_box))
      ) {
        chosen_slot = 99
      }
    }

    if (chosen_slot === -1) {
      if (is_major_cap) {
        chosen_slot = resolveCapitalEnvelopeSlot(
          sx, sy, rad, tw, hh, label_pad_x, window_w, window_h, pref_slot,
          isStrictClear, isTightTextClear, tmp_slot_box, label_rule
        )
      } else if ((!arg1_is_c && arg2_tier >= 2) || is_strict_vertical) {
        chosen_slot = resolveStandardEnvelopeSlot(
          sx, sy, rad, tw, hh, label_pad_x, window_w, window_h, pref_slot,
          isStrictClear, tmp_slot_box, label_rule
        )
      } else {
        let slot_limit = is_side_locked ? 1 : LABEL_SLOT_COUNT
        for (let si = 0; si < slot_limit; si++) {
          let slot = si === 0 ? pref_slot : (1 - pref_slot)
          if (computeMiddleAlignedLabelSlot(slot, sx, sy, rad, tw, hh, label_pad_x, window_w, window_h, tmp_slot_box) && isStrictClear(tmp_slot_box)) {
            chosen_slot = slot
            break
          }
        }
      }
    }
    if (chosen_slot === -1)
      return false

    commitEntry(s_idx, arg1_is_c, false, sx, sy, rad, pop, tw, hh, chosen_slot, norm_name, meta, other_names, arg2_tier)
    return arg1_is_c
      ? placed_cap_count >= arg3_tier_limit
      : placed_non_cap_count >= arg3_tier_limit
  }

  let cap_stream = makeCapCursor()
  let major_cap_floor = min_pop_floor*0.52
  let nc_stream = makeNonCapCursor()

  //Tier 3: Major capitals (`eff_pop >= major_cap_floor`) strictly descending by population
  tier_scanned = 0
  if (placed_cap_count < cap_label_limit) {
    for (; tier_scanned < max_candidates;) {
      let item = cap_stream.peek()
      if (!item || item.eff_pop < major_cap_floor)
        break
      let c_idx = item.s_idx
      cap_stream.consume()
      if (tryPlace(c_idx, true, 3, cap_label_limit))
        break
    }
  }

  //Tier 2: Major non-capitals (`eff_pop >= major_cap_floor`) before minor microstate capitals
  let non_cap_label_limit = req.heuristicCulling
    ? Math.max(effective_max_labels - placed_cap_count, Math.round(effective_max_labels*0.85))
    : Math.max(0, effective_max_labels - placed_cap_count)
  tier_scanned = 0
  if (placed_non_cap_count < non_cap_label_limit) {
    for (; tier_scanned < max_candidates;) {
      let item = nc_stream.peek()
      if (!item || item.eff_pop < major_cap_floor)
        break
      let n_idx = item.s_idx
      nc_stream.consume()
      if (tryPlace(n_idx, false, 2, non_cap_label_limit))
        break
    }
  }

  //Tier 1: Minor / microstate capitals (`eff_pop < min_pop_floor`) in remaining open areas
  tier_scanned = 0
  if (placed_cap_count < cap_label_limit && (placed_cap_count + placed_non_cap_count) < effective_max_labels) {
    for (; tier_scanned < max_candidates;) {
      let item = cap_stream.peek()
      if (!item)
        break
      let c_idx = item.s_idx
      cap_stream.consume()
      if (tryPlace(c_idx, true, 1, cap_label_limit))
        break
      if ((placed_cap_count + placed_non_cap_count) >= effective_max_labels)
        break
    }
  }

  //Tier 0: Remaining non-capitals (`eff_pop < min_pop_floor`, unless capped by monotonic 24h-ago population floor)
  non_cap_label_limit = req.heuristicCulling
    ? Math.max(effective_max_labels - placed_cap_count, Math.round(effective_max_labels*0.85))
    : Math.max(0, effective_max_labels - placed_cap_count)
  tier_scanned = 0
  if (!apply_pop_floor && placed_non_cap_count < non_cap_label_limit) {
    for (; tier_scanned < max_candidates;) {
      let item = nc_stream.peek()
      if (!item)
        break
      let n_idx = item.s_idx
      nc_stream.consume()
      if (tryPlace(n_idx, false, 0, non_cap_label_limit))
        break
    }
  }

  //Painter's order: non-capitals asc -> capitals asc -> Top-10 asc so Top-10 and capitals draw on top
  placed_labels.sort(compareLabelsByPriorityAsc)

  //Return statement
  return placed_labels
}
