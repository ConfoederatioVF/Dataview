import { DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N } from '../geopng/types.ts'
import type { LabelHorizontalAnchor } from './stadester_label_metrics.ts'
import {
  decodeColumnarUtf8String,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'
import type {
  ColumnarSpatialGrid,
  WorkerPlacedLabel,
} from './stadester_worker_columnar.ts'
import type { ColumnarLayoutRequest } from './stadester_worker_layout.ts'

export let LABEL_HYSTERESIS_MAX_YEAR_GAP = 500
export let LABEL_HYSTERESIS_POP_MULT = 1.25
export let TOP_PRIORITY_HYSTERESIS_POP_MULT = 1.18

let FINE_COLS = 180
let FINE_ROWS = 90
let MAX_HISTORY_STYLES = 2
let MAX_HISTORY_YEARS_PER_STYLE = 180

export interface StickyLabelPlacement {
  anchor: LabelHorizontalAnchor
  has_custom_offset: boolean
  offset_x: number
  offset_y: number
}

export interface LabelTemporalEntry {
  anchor: 'start' | 'end'
  has_custom_offset: boolean
  is_capital: boolean
  is_top10: boolean
  lat: number
  lon: number
  offset_x: number
  offset_y: number
  population: number
  sticky_anchor: LabelHorizontalAnchor
}

export interface LabelTemporalState {
  by_key: Map<string, LabelTemporalEntry>
  projection: string
  view_sig: string
  year: number
}

export interface ResolvedTemporalBoosts {
  anchor_by_idx: Map<number, 'start' | 'end'>
  boosted_cap_eff_pops: Float64Array
  boosted_cap_idxs: Int32Array
  boosted_idx_set: Set<number>
  boosted_non_cap_eff_pops: Float64Array
  boosted_non_cap_idxs: Int32Array
  boosted_top_eff_pops: Float64Array
  boosted_top_idxs: Int32Array
  boosted_top_set: Set<number>
  has_priority_hysteresis: boolean
  sticky_by_idx: Map<number, StickyLabelPlacement>
}

export interface MergedPriorityItem {
  eff_pop: number
  from_boost: boolean
  s_idx: number
}

export interface MergedPriorityCursor {
  consume: () => void
  peek: () => MergedPriorityItem | null
}

let interactive_base_state: LabelTemporalState | null = null
let timeline_history_by_style = new Map<string, Map<number, LabelTemporalState>>()


/**
 * Creates a zero-sort 2-way descending priority stream merging a small boosted incumbent array
 * (`<= 200` items, sorted desc by `eff_pop`) with an already-sorted raw candidate stream (`pops` desc).
 * When `arg0_b_idxs` is empty (all static/paused frames), passes the raw stream through unchanged.
 *
 * @param {Int32Array | null} arg0_b_idxs
 * @param {Float64Array | null} arg1_b_effs
 * @param {Set<number> | null} arg2_b_set
 * @param {Float32Array} arg3_pops
 * @param {() => number} arg4_next_raw
 *
 * @returns {MergedPriorityCursor}
 */
export function createMergedPriorityCursor (
  arg0_b_idxs: Int32Array | null,
  arg1_b_effs: Float64Array | null,
  arg2_b_set: Set<number> | null,
  arg3_pops: Float32Array,
  arg4_next_raw: () => number
): MergedPriorityCursor {
  //Convert from parameters
  let b_effs = arg1_b_effs
  let b_idxs = arg0_b_idxs
  let b_set = arg2_b_set
  let next_raw = arg4_next_raw
  let pops = arg3_pops

  //Declare local instance variables
  let b_len = b_idxs ? b_idxs.length : 0
  let b_ptr = 0
  let item: MergedPriorityItem = { eff_pop: 0, from_boost: false, s_idx: -1 }
  let raw_done = false
  let raw_peek = -1

  //Function body
  let ensureRawPeek = (): number => {
    if (raw_peek === -1 && !raw_done) {
      for (;;) {
        let cand = next_raw()
        if (cand === -1) {
          raw_done = true
          break
        }
        if (b_set && b_set.has(cand))
          continue
        raw_peek = cand
        break
      }
    }
    return raw_peek
  }

  let peek = (): MergedPriorityItem | null => {
    let b_idx = b_ptr < b_len && b_idxs ? b_idxs[b_ptr] : -1
    let r_idx = ensureRawPeek()
    if (b_idx === -1 && r_idx === -1)
      return null

    if (b_idx !== -1 && b_effs) {
      let b_eff = b_effs[b_ptr]
      let r_eff = r_idx !== -1 ? pops[r_idx] : -1
      if (r_idx === -1 || b_eff >= r_eff) {
        item.eff_pop = b_eff
        item.from_boost = true
        item.s_idx = b_idx
        return item
      }
    }

    item.eff_pop = pops[r_idx]
    item.from_boost = false
    item.s_idx = r_idx
    return item
  }

  let consume = (): void => {
    if (item.from_boost)
      b_ptr++
    else
      raw_peek = -1
  }

  //Return statement
  return { consume, peek }
}


/**
 * Builds a quantised viewport/projection signature for scoping playback label temporal hysteresis.
 *
 * @param {ColumnarLayoutRequest} arg0_req
 *
 * @returns {string}
 */
export function buildLabelTemporalViewSignature (arg0_req: ColumnarLayoutRequest): string {
  //Convert from parameters
  let req = arg0_req

  //Declare local instance variables
  let fs = req.labelFontSize !== undefined ? req.labelFontSize : 1.0
  let top_n = (req.labelGuaranteedTopN !== undefined && Number.isFinite(req.labelGuaranteedTopN))
    ? Math.max(0, Math.round(req.labelGuaranteedTopN))
    : DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N
  let vs = req.viewState
  let vx = Array.isArray(vs?.target) ? Number(vs.target[0] || 0) : Number(vs?.longitude || 0)
  let vy = Array.isArray(vs?.target) ? Number(vs.target[1] || 0) : Number(vs?.latitude || 0)
  let vz = Array.isArray(vs?.zoom) ? Number(vs.zoom[0] || 1) : Number(vs?.zoom ?? 1.2)

  //Return statement
  return `${req.projection}:${vz.toFixed(2)}:${vx.toFixed(2)}:${vy.toFixed(2)}:${req.windowW}x${req.windowH}:${fs.toFixed(2)}:${top_n}:${req.labelPadding !== false ? 1 : 0}:${req.heuristicCulling ? 1 : 0}:${req.showCapitals ? 1 : 0}:${req.prefixedNationalLabels ? 1 : 0}`
}


/**
 * Captures a compact temporal snapshot of placed labels (key, anchor side, geographic coordinates,
 * capital/top-10 flags) for carrying hysteresis into the next chronological playback frame.
 *
 * @param {WorkerPlacedLabel[]} arg0_labels
 * @param {number} arg1_year
 * @param {string} arg2_projection
 * @param {string} arg3_view_sig
 *
 * @returns {LabelTemporalState}
 */
export function captureLabelTemporalState (
  arg0_labels: WorkerPlacedLabel[],
  arg1_year: number,
  arg2_projection: string,
  arg3_view_sig: string
): LabelTemporalState {
  //Convert from parameters
  let labels = arg0_labels
  let projection = arg2_projection
  let view_sig = arg3_view_sig
  let year = arg1_year

  //Declare local instance variables
  let by_key = new Map<string, LabelTemporalEntry>()

  //Function body
  for (let i = 0; i < labels.length; i++) {
    let lbl = labels[i]
    if (!lbl || !lbl.key)
      continue
    let lon = Array.isArray(lbl.rawCoords) && Number.isFinite(lbl.rawCoords[0])
      ? lbl.rawCoords[0]
      : (Array.isArray(lbl.position) ? lbl.position[0] : NaN)
    let lat = Array.isArray(lbl.rawCoords) && Number.isFinite(lbl.rawCoords[1])
      ? lbl.rawCoords[1]
      : (Array.isArray(lbl.position) ? lbl.position[1] : NaN)
    if (!Number.isFinite(lat) || !Number.isFinite(lon))
      continue
    let sticky_anchor: LabelHorizontalAnchor = lbl.labelAnchor === 'end'
      ? 'end'
      : (lbl.labelAnchor === 'middle' ? 'middle' : 'start')
    let ox = (lbl.labelOffsetX !== undefined && Number.isFinite(lbl.labelOffsetX)) ? lbl.labelOffsetX : 0
    let oy = (lbl.labelOffsetY !== undefined && Number.isFinite(lbl.labelOffsetY)) ? lbl.labelOffsetY : 0
    let has_custom_offset = Boolean(
      sticky_anchor === 'middle' ||
      Math.abs(oy) > 0.5 ||
      (lbl.labelOffsetX !== undefined && Number.isFinite(lbl.labelOffsetX) && Math.abs(ox) > 15)
    )
    by_key.set(lbl.key, {
      anchor: sticky_anchor === 'end' ? 'end' : 'start',
      has_custom_offset,
      is_capital: Boolean(lbl.isCapital),
      is_top10: Boolean(lbl.isTop10),
      lat,
      lon,
      offset_x: ox,
      offset_y: oy,
      population: Number.isFinite(lbl.population) ? lbl.population : 0,
      sticky_anchor,
    })
  }

  //Return statement
  return {
    by_key,
    projection,
    view_sig,
    year,
  }
}


/**
 * Clears all cached worker playback label temporal hysteresis history (e.g. on cache rebuild).
 *
 * @returns {void}
 */
export function clearLabelTemporalHistory (): void {
  //Function body
  interactive_base_state = null
  timeline_history_by_style.clear()
}


/**
 * Returns the closest chronologically preceding baked label state (`prev_year < arg1_year`) for a
 * playback style/view key, falling back cleanly to the latest static interactive state when
 * bridging paused -> playing on the first window frame.
 *
 * @param {string} arg0_style_key
 * @param {number} arg1_year
 * @param {string} arg2_projection
 * @param {string} arg3_view_sig
 *
 * @returns {LabelTemporalState | null}
 */
export function getPredecessorLabelTemporalState (
  arg0_style_key: string,
  arg1_year: number,
  arg2_projection: string,
  arg3_view_sig: string
): LabelTemporalState | null {
  //Convert from parameters
  let projection = arg2_projection
  let style_key = arg0_style_key
  let view_sig = arg3_view_sig
  let year = arg1_year

  //Declare local instance variables
  let best_state: LabelTemporalState | null = null
  let best_year = -Infinity
  let style_map = timeline_history_by_style.get(style_key)

  //Function body
  if (style_map && style_map.size > 0) {
    for (let [prev_yr, st] of style_map.entries()) {
      if (
        prev_yr < year &&
        (year - prev_yr) <= LABEL_HYSTERESIS_MAX_YEAR_GAP &&
        prev_yr > best_year &&
        st.projection === projection
      ) {
        best_year = prev_yr
        best_state = st
      }
    }
  }

  if (
    !best_state &&
    interactive_base_state &&
    interactive_base_state.projection === projection &&
    interactive_base_state.view_sig === view_sig &&
    interactive_base_state.year <= year &&
    (year - interactive_base_state.year) <= LABEL_HYSTERESIS_MAX_YEAR_GAP
  ) {
    best_state = interactive_base_state
  }

  //Return statement
  return best_state
}


/**
 * Resolves previously placed playback labels into slice indices in `O(|prev|)` via the slice's `2°x2°`
 * fine spatial grid, returning preferred horizontal anchor sides and descending `eff_pop`-sorted
 * boosted index streams for zero-flicker playback placement.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {ColumnarSpatialGrid} arg1_grid
 * @param {Uint8Array} arg2_cap_arr
 * @param {boolean} arg3_show_capitals
 * @param {LabelTemporalState | null | undefined} arg4_prev_state
 * @param {number} arg5_current_year
 * @param {string} arg6_projection
 * @param {(arg0_idx: number) => boolean} arg7_is_eligible
 *
 * @returns {ResolvedTemporalBoosts | null}
 */
export function resolveTemporalBoostsForSlice (
  arg0_slice: StadesterColumnarSlice,
  arg1_grid: ColumnarSpatialGrid,
  arg2_cap_arr: Uint8Array,
  arg3_show_capitals: boolean,
  arg4_prev_state: LabelTemporalState | null | undefined,
  arg5_current_year: number,
  arg6_projection: string,
  arg7_is_eligible: (arg0_idx: number) => boolean
): ResolvedTemporalBoosts | null {
  //Convert from parameters
  let cap_arr = arg2_cap_arr
  let current_year = arg5_current_year
  let grid = arg1_grid
  let is_eligible = arg7_is_eligible
  let prev_state = arg4_prev_state
  let projection = arg6_projection
  let show_capitals = arg3_show_capitals
  let slice = arg0_slice

  //Guard clauses
  if (!prev_state || prev_state.by_key.size === 0 || prev_state.projection !== projection)
    return null
  let year_gap = Math.abs(current_year - prev_state.year)
  if (year_gap > LABEL_HYSTERESIS_MAX_YEAR_GAP)
    return null

  //Declare local instance variables
  let anchor_by_idx = new Map<number, 'start' | 'end'>()
  let boosted_idx_set = new Set<number>()
  let boosted_top_set = new Set<number>()
  let coords = slice.coords
  let fine_lens = grid.fine_lens
  let fine_offs = grid.fine_offs
  let grid_indices = grid.grid_indices
  let has_priority_hysteresis = current_year !== prev_state.year
  let key_buf = slice.key_buf
  let key_offsets = slice.key_offsets
  let pops = slice.pops
  let sticky_by_idx = new Map<number, StickyLabelPlacement>()
  let tmp_caps: Array<{ eff_pop: number; s_idx: number }> = []
  let tmp_non_caps: Array<{ eff_pop: number; s_idx: number }> = []
  let tmp_top: Array<{ eff_pop: number; s_idx: number }> = []

  //Function body
  for (let [key_str, entry] of prev_state.by_key.entries()) {
    let raw_cx = Math.floor((entry.lon + 180)*0.5)
    let cx = raw_cx < 0 ? 0 : (raw_cx >= FINE_COLS ? FINE_COLS - 1 : raw_cx)
    let raw_cy = Math.floor((entry.lat + 90)*0.5)
    let cy = raw_cy < 0 ? 0 : (raw_cy >= FINE_ROWS ? FINE_ROWS - 1 : raw_cy)
    let fid = cy*FINE_COLS + cx
    let flen = fine_lens[fid]
    if (flen === 0)
      continue

    let foff = fine_offs[fid]
    let found_idx = -1
    for (let k = 0; k < flen; k++) {
      let s_idx = grid_indices[foff + k]
      let c_lat = coords[s_idx*2]
      let c_lon = coords[s_idx*2 + 1]
      if (Math.abs(c_lat - entry.lat) > 0.002 || Math.abs(c_lon - entry.lon) > 0.002)
        continue
      if (decodeColumnarUtf8String(key_buf, key_offsets, s_idx) === key_str) {
        found_idx = s_idx
        break
      }
    }

    if (found_idx === -1 || !(pops[found_idx] >= 0.01) || !is_eligible(found_idx))
      continue

    anchor_by_idx.set(found_idx, entry.anchor)
    sticky_by_idx.set(found_idx, {
      anchor: entry.sticky_anchor,
      has_custom_offset: entry.has_custom_offset,
      offset_x: entry.offset_x,
      offset_y: entry.offset_y,
    })
    if (has_priority_hysteresis) {
      let eff_pop = pops[found_idx]*LABEL_HYSTERESIS_POP_MULT
      boosted_idx_set.add(found_idx)
      if (entry.is_top10) {
        boosted_top_set.add(found_idx)
        tmp_top.push({ eff_pop: pops[found_idx]*TOP_PRIORITY_HYSTERESIS_POP_MULT, s_idx: found_idx })
      }
      if (show_capitals && cap_arr[found_idx] === 1)
        tmp_caps.push({ eff_pop, s_idx: found_idx })
      else
        tmp_non_caps.push({ eff_pop, s_idx: found_idx })
    }
  }

  if (anchor_by_idx.size === 0)
    return null

  let sortDesc = (
    arg0_a: { eff_pop: number; s_idx: number },
    arg1_b: { eff_pop: number; s_idx: number }
  ): number => {
    let diff = arg1_b.eff_pop - arg0_a.eff_pop
    return diff !== 0 ? diff : arg0_a.s_idx - arg1_b.s_idx
  }

  if (tmp_caps.length > 1)
    tmp_caps.sort(sortDesc)
  if (tmp_non_caps.length > 1)
    tmp_non_caps.sort(sortDesc)
  if (tmp_top.length > 1)
    tmp_top.sort(sortDesc)

  let boosted_cap_idxs = new Int32Array(tmp_caps.length)
  let boosted_cap_eff_pops = new Float64Array(tmp_caps.length)
  for (let i = 0; i < tmp_caps.length; i++) {
    boosted_cap_idxs[i] = tmp_caps[i].s_idx
    boosted_cap_eff_pops[i] = tmp_caps[i].eff_pop
  }

  let boosted_non_cap_idxs = new Int32Array(tmp_non_caps.length)
  let boosted_non_cap_eff_pops = new Float64Array(tmp_non_caps.length)
  for (let i = 0; i < tmp_non_caps.length; i++) {
    boosted_non_cap_idxs[i] = tmp_non_caps[i].s_idx
    boosted_non_cap_eff_pops[i] = tmp_non_caps[i].eff_pop
  }

  let boosted_top_idxs = new Int32Array(tmp_top.length)
  let boosted_top_eff_pops = new Float64Array(tmp_top.length)
  for (let i = 0; i < tmp_top.length; i++) {
    boosted_top_idxs[i] = tmp_top[i].s_idx
    boosted_top_eff_pops[i] = tmp_top[i].eff_pop
  }

  //Return statement
  return {
    anchor_by_idx,
    boosted_cap_eff_pops,
    boosted_cap_idxs,
    boosted_idx_set,
    boosted_non_cap_eff_pops,
    boosted_non_cap_idxs,
    boosted_top_eff_pops,
    boosted_top_idxs,
    boosted_top_set,
    has_priority_hysteresis,
    sticky_by_idx,
  }
}


/**
 * Stores a baked playback frame's label temporal state in the bounded per-style LRU map.
 *
 * @param {string} arg0_style_key
 * @param {LabelTemporalState} arg1_state
 *
 * @returns {void}
 */
export function saveLabelTemporalState (
  arg0_style_key: string,
  arg1_state: LabelTemporalState
): void {
  //Convert from parameters
  let state = arg1_state
  let style_key = arg0_style_key

  //Function body
  let style_map = timeline_history_by_style.get(style_key)
  if (!style_map) {
    for (; timeline_history_by_style.size >= MAX_HISTORY_STYLES;) {
      let oldest_style = timeline_history_by_style.keys().next().value
      if (oldest_style !== undefined)
        timeline_history_by_style.delete(oldest_style)
      else
        break
    }
    style_map = new Map<number, LabelTemporalState>()
    timeline_history_by_style.set(style_key, style_map)
  } else {
    timeline_history_by_style.delete(style_key)
    timeline_history_by_style.set(style_key, style_map)
  }

  if (style_map.has(state.year))
    style_map.delete(state.year)
  for (; style_map.size >= MAX_HISTORY_YEARS_PER_STYLE;) {
    let oldest_yr = style_map.keys().next().value
    if (oldest_yr !== undefined)
      style_map.delete(oldest_yr)
    else
      break
  }
  style_map.set(state.year, state)
}


/**
 * Builds a playback-only evaluation permutation, previous-anchor map, and sticky Ring 1–3 placement
 * map for main-thread screenspace label filtering so both Top-50 and standard labels resist near-tie
 * rank swaps and cluster cascade reflows without altering static/paused label layout.
 *
 * @param {any[]} arg0_ordered_labels
 * @param {any[] | null | undefined} arg1_prev_out
 * @param {boolean} arg2_is_playing
 *
 * @returns {{ eval_order: Int32Array | null; prev_anchor_by_key: Map<string, 'start' | 'end'> | null; prev_sticky_by_key: Map<string, StickyLabelPlacement> | null }}
 */
export function buildScreenspacePlaybackOrder (
  arg0_ordered_labels: any[],
  arg1_prev_out: any[] | null | undefined,
  arg2_is_playing: boolean
): {
  eval_order: Int32Array | null
  prev_anchor_by_key: Map<string, 'start' | 'end'> | null
  prev_sticky_by_key: Map<string, StickyLabelPlacement> | null
} {
  //Convert from parameters
  let is_playing = arg2_is_playing
  let ordered_labels = arg0_ordered_labels
  let prev_out = arg1_prev_out

  //Guard clauses
  if (!is_playing || !prev_out || prev_out.length === 0)
    return { eval_order: null, prev_anchor_by_key: null, prev_sticky_by_key: null }

  //Declare local instance variables
  let n = ordered_labels.length
  let prev_anchor_by_key = new Map<string, 'start' | 'end'>()
  let prev_sticky_by_key = new Map<string, StickyLabelPlacement>()
  let prev_top_keys = new Set<string>()

  //Function body
  for (let p = 0; p < prev_out.length; p++) {
    let pl = prev_out[p]
    if (pl && typeof pl.key === 'string' && pl.key) {
      let st_anchor: LabelHorizontalAnchor = pl.labelAnchor === 'end'
        ? 'end'
        : (pl.labelAnchor === 'middle' ? 'middle' : 'start')
      let ox = (pl.labelOffsetX !== undefined && Number.isFinite(pl.labelOffsetX)) ? pl.labelOffsetX : 0
      let oy = (pl.labelOffsetY !== undefined && Number.isFinite(pl.labelOffsetY)) ? pl.labelOffsetY : 0
      let has_custom = Boolean(
        st_anchor === 'middle' ||
        Math.abs(oy) > 0.5 ||
        (pl.labelOffsetX !== undefined && Number.isFinite(pl.labelOffsetX) && Math.abs(ox) > 15)
      )
      prev_anchor_by_key.set(pl.key, st_anchor === 'end' ? 'end' : 'start')
      prev_sticky_by_key.set(pl.key, {
        anchor: st_anchor,
        has_custom_offset: has_custom,
        offset_x: ox,
        offset_y: oy,
      })
      if (pl.isTop10)
        prev_top_keys.add(pl.key)
    }
  }
  if (prev_anchor_by_key.size === 0)
    return { eval_order: null, prev_anchor_by_key: null, prev_sticky_by_key: null }

  let eval_order: Int32Array | null = null
  if (n > 1) {
    eval_order = new Int32Array(n)
    for (let i = 0; i < n; i++)
      eval_order[i] = i
    eval_order.sort((arg0_ia, arg1_ib) => {
      let la = ordered_labels[arg0_ia]
      let lb = ordered_labels[arg1_ib]
      let a_top = la?.isTop10 ? 1 : 0
      let b_top = lb?.isTop10 ? 1 : 0
      let a_tier = Number.isFinite(la?.labelTier) ? la.labelTier : (a_top ? 4 : (la?.isCapital ? 3 : 2))
      let b_tier = Number.isFinite(lb?.labelTier) ? lb.labelTier : (b_top ? 4 : (lb?.isCapital ? 3 : 2))
      if (a_tier !== b_tier)
        return a_tier - b_tier
      let a_raw = (la?.population !== undefined && !isNaN(la.population)) ? la.population : 0
      let b_raw = (lb?.population !== undefined && !isNaN(lb.population)) ? lb.population : 0
      let a_key = typeof la?.key === 'string' ? la.key : ''
      let b_key = typeof lb?.key === 'string' ? lb.key : ''
      let a_pop = a_top === 1
        ? ((a_key && prev_top_keys.has(a_key)) ? a_raw*TOP_PRIORITY_HYSTERESIS_POP_MULT : a_raw)
        : ((a_key && prev_anchor_by_key.has(a_key)) ? a_raw*LABEL_HYSTERESIS_POP_MULT : a_raw)
      let b_pop = b_top === 1
        ? ((b_key && prev_top_keys.has(b_key)) ? b_raw*TOP_PRIORITY_HYSTERESIS_POP_MULT : b_raw)
        : ((b_key && prev_anchor_by_key.has(b_key)) ? b_raw*LABEL_HYSTERESIS_POP_MULT : b_raw)
      if (a_pop !== b_pop)
        return a_pop - b_pop
      return arg0_ia - arg1_ib
    })
  }

  //Return statement
  return { eval_order, prev_anchor_by_key, prev_sticky_by_key }
}


/**
 * Records the latest static/interactive placed label snapshot so starting playback from a paused
 * year seamlessly preserves the on-screen labels without a frame-1 flicker.
 *
 * @param {LabelTemporalState | null} arg0_state
 *
 * @returns {void}
 */
export function setInteractiveBaseLabelState (arg0_state: LabelTemporalState | null): void {
  //Function body
  interactive_base_state = arg0_state
}


/**
 * Helper for interactive/live worker layout: returns predecessor temporal state strictly when playing
 * (`null` on static/paused frames so static layout is untouched) and records placed labels afterwards.
 *
 * @param {ColumnarLayoutRequest} arg0_req
 * @param {number} arg1_year
 * @param {boolean} arg2_is_playing
 *
 * @returns {{ record: (arg0_labels: WorkerPlacedLabel[]) => void; state: LabelTemporalState | null }}
 */
export function prepareInteractiveTemporalLabelState (
  arg0_req: ColumnarLayoutRequest,
  arg1_year: number,
  arg2_is_playing: boolean
): { record: (arg0_labels: WorkerPlacedLabel[]) => void; state: LabelTemporalState | null } {
  //Convert from parameters
  let is_playing = arg2_is_playing
  let req = arg0_req
  let year = arg1_year

  //Declare local instance variables
  let view_sig = buildLabelTemporalViewSignature(req)
  let style_key = `live:${req.projection}:${view_sig}`
  let state = is_playing
    ? getPredecessorLabelTemporalState(style_key, year, req.projection, view_sig)
    : null

  //Return statement
  return {
    record: (arg0_labels: WorkerPlacedLabel[]) => {
      let captured = captureLabelTemporalState(arg0_labels, year, req.projection, view_sig)
      if (is_playing)
        saveLabelTemporalState(style_key, captured)
      else
        setInteractiveBaseLabelState(captured)
    },
    state,
  }
}
