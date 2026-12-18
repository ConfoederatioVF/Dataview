import {
  buildCullState,
  classifyPointInCull,
  collectActiveFineCells,
  CULL_FINE_COLS,
  CULL_FINE_ROWS,
  CULL_MACRO_COLS,
  type CullState,
} from './stadester_cull_classify.ts'
import { selectTopKByPopThreshold } from './stadester_cull_topk.ts'
import { computeViewportBoundingBox } from './stadester_heuristics.ts'
import { getRegisteredSliceSpatialGrid } from './stadester_layout_accel.ts'
import {
  collectActiveMacroCells,
  ensureSliceMacroGrid,
} from './stadester_macro_grid.ts'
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
  is_pop_asc?: boolean
  is_two_desc_runs?: boolean
  on_screen_count: number
  selected_caps?: Uint32Array
  selected_idxs: Uint32Array
}

//Reusable module-scoped scratch buffers (zero per-frame heap allocations)
let cull_cell_cls = new Uint8Array(16384)
let cull_cell_fid = new Int32Array(16384)
let cull_cell_w = new Uint16Array(16384)
let cull_out_buf: Uint32Array = new Uint32Array(0)
let cull_sel_gen = 1
let cull_sel_stamp = new Uint32Array(0)


/**
 * Returns a generation-stamped Uint32Array mask of at least `arg0_n` entries without per-call allocations.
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
 * Zero-heap bulk copy for unbounded (`maxCities <= 0`) or trivially under-budget viewports.
 *
 * @param {CullState} arg0_st
 * @param {ColumnarSpatialGrid} arg1_grid
 * @param {number} arg2_n
 * @param {number} arg3_cell_count
 *
 * @returns {ColumnarScreenspaceResult}
 */
function selectUnboundedFromCells (
  arg0_st: CullState,
  arg1_grid: ColumnarSpatialGrid,
  arg2_n: number,
  arg3_cell_count: number
): ColumnarScreenspaceResult {
  let cell_count = arg3_cell_count
  let grid = arg1_grid
  let n = arg2_n
  let st = arg0_st

  if (cull_out_buf.length < n)
    cull_out_buf = new Uint32Array(Math.max(n, cull_out_buf.length*2))
  let out_buf = cull_out_buf
  let out_len = 0
  let on_screen_count = 0
  let gi = grid.grid_indices
  let g_coords = grid.grid_coords
  let fine_offs = grid.fine_offs
  let fine_lens = grid.fine_lens

  let b_wrap = st.b_wrap
  let be = st.be
  let bn = st.bn
  let bs = st.bs
  let bw = st.bw
  let e_wrap = st.e_wrap
  let ee = st.ee
  let en = st.en
  let es = st.es
  let ew = st.ew
  let is_flat_merc = st.is_flat_merc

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

  //Return statement
  return {
    is_two_desc_runs: false,
    on_screen_count,
    selected_idxs: new Uint32Array(out_buf.subarray(0, out_len)),
  }
}


/**
 * Selects visible screenspace indices directly from a `StadesterColumnarSlice` without creating JS objects
 * or nested closure contexts.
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
  let max_bleed = max_cities > 0 ? Math.max(80, Math.round(max_cities*0.25)) : 0
  let st = buildCullState(slice, grid, projection, view_state, window_w, window_h, req.globeViewport, exact_bbox, bleed_scale)

  //Spatial-grid accelerated screenspace selection
  if (grid && grid.grid_indices.length > 0 && n > 512) {
    let min_cy: number
    let max_cy: number
    let lon_r0_min: number
    let lon_r0_max: number
    let lon_r1_min = 1
    let lon_r1_max = 0
    if (st.is_globe && st.skip_globe_bbox_precheck) {
      min_cy = 0
      max_cy = CULL_FINE_ROWS - 1
      lon_r0_min = 0
      lon_r0_max = CULL_FINE_COLS - 1
    } else {
      min_cy = Math.max(0, Math.min(CULL_FINE_ROWS - 1, Math.floor((st.bs + 90)*0.5)))
      max_cy = Math.max(0, Math.min(CULL_FINE_ROWS - 1, Math.floor((st.bn + 90)*0.5)))
      let raw_cx0 = Math.max(0, Math.min(CULL_FINE_COLS - 1, Math.floor((st.bw + 180)*0.5)))
      let raw_cx1 = Math.max(0, Math.min(CULL_FINE_COLS - 1, Math.floor((st.be + 180)*0.5)))
      if (!st.b_wrap) {
        lon_r0_min = raw_cx0
        lon_r0_max = raw_cx1
      } else {
        lon_r0_min = raw_cx0
        lon_r0_max = CULL_FINE_COLS - 1
        lon_r1_min = 0
        lon_r1_max = raw_cx1
      }
    }

    //Macro 10°x10° tier (~10-30 runs instead of 150-800 fine cells) for regional/continental views
    let fine_lon_cols = (lon_r0_max - lon_r0_min + 1) + (lon_r1_min <= lon_r1_max ? (lon_r1_max - lon_r1_min + 1) : 0)
    let fine_bbox_cells = (max_cy - min_cy + 1)*fine_lon_cols
    if (n >= 20000 && max_cities > 0 && fine_bbox_cells >= 85) {
      let min_my = (min_cy*0.2) | 0
      let max_my = (max_cy*0.2) | 0
      let mx0_min = (lon_r0_min*0.2) | 0
      let mx0_max = (lon_r0_max*0.2) | 0
      let mx1_min = lon_r1_min <= lon_r1_max ? ((lon_r1_min*0.2) | 0) : 1
      let mx1_max = lon_r1_min <= lon_r1_max ? ((lon_r1_max*0.2) | 0) : 0
      let macro_cand = 0
      let rc = mx1_min <= mx1_max ? 2 : 1
      let mc = grid.macro_counts
      for (let my = min_my; my <= max_my; my++) {
        let mo = my*CULL_MACRO_COLS
        for (let r = 0; r < rc; r++) {
          let m0 = r === 0 ? mx0_min : mx1_min
          let m1 = r === 0 ? mx0_max : mx1_max
          for (let mx = m0; mx <= m1; mx++)
            macro_cand += mc[mo + mx]
        }
      }
      if (macro_cand > max_cities*2) {
        let mg = ensureSliceMacroGrid(slice, st.render_cache, grid, is_cap)
        let m_col = collectActiveMacroCells(st, mg, cull_cell_fid, cull_cell_cls, cull_cell_w, min_my, max_my, mx0_min, mx0_max, mx1_min, mx1_max)
        let allow_macro = Boolean(m_col.total_cand_pts > max_cities && (m_col.interior_pts > 0 || st.is_flat_merc || (st.is_cartesian && !st.is_equal_earth)))
        if (allow_macro) {
          return selectTopKByPopThreshold(
            st, slice, is_cap, grid, max_cities, max_bleed, m_col.cell_count, preserve_capitals,
            mg.macro_indices, mg.macro_coords, mg.macro_pops_u32, mg.macro_offs, mg.macro_lens, mg.macro_has_cap,
            cull_cell_fid, cull_cell_cls, cull_cell_w
          )
        }
      }
    }

    let collected = collectActiveFineCells(st, grid, cull_cell_fid, cull_cell_cls, cull_cell_w, min_cy, max_cy, lon_r0_min, lon_r0_max, lon_r1_min, lon_r1_max)
    let fits_all = Boolean(max_cities <= 0 || (collected.total_cand_pts <= max_cities && (collected.total_cand_pts - collected.interior_pts) <= max_bleed))
    if (fits_all)
      return selectUnboundedFromCells(st, grid, n, collected.cell_count)

    let fine_pops_u32 = new Uint32Array(grid.grid_pops.buffer, grid.grid_pops.byteOffset, grid.grid_pops.length)
    return selectTopKByPopThreshold(
      st, slice, is_cap, grid, max_cities, max_bleed, collected.cell_count, preserve_capitals,
      grid.grid_indices, grid.grid_coords, fine_pops_u32, grid.fine_offs, grid.fine_lens, grid.fine_has_cap,
      cull_cell_fid, cull_cell_cls, cull_cell_w
    )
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
