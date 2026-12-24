import {
  computeDeadTileRevSum,
  isCellBoxDeadEnhanced,
  isScreenBoxDeadInMinkowski,
} from './stadester_collision_grid.ts'
import {
  calcRadForPop,
  tryPlaceLabelCandidate,
  type LabelPlacementContext,
  type PlacerState,
} from './stadester_label_candidate.ts'
import {
  calcMinLabelWidthPxForLen,
  LABEL_EDGE_REALIGN_X_GUARD_PX,
  LABEL_EDGE_REALIGN_Y_GUARD_PX,
  LABEL_VIEWPORT_EDGE_PAD_PX,
} from './stadester_label_metrics.ts'
import {
  acquireLabelHeapBuffers,
  getGlobeGridCellCentres,
} from './stadester_layout_accel.ts'
import {
  calcMercatorYFast,
  ensureFineCellEEBox,
  ensureFineCellGlobeCorners,
  ensureFineCellMercY,
  ensureL2GroupEEBox,
  ensureL2GroupGlobeCorners,
  ensureL2GroupMercY,
  ensureSubQuadL1EEBox,
  ensureSubQuadL1GlobeCorners,
  ensureSubQuadL1MercY,
  getOrBuildFineSubQuad,
  getOrBuildSubQuadL2,
} from './stadester_subquad.ts'

let FINE_COLS = 180
let FINE_ROWS = 90
let MACRO_COLS = 36
let SPLIT_MIN_ITEMS = 12
let SPLIT_REJECT_THRESHOLD = 2

let lheap_chk_rev = new Int32Array(16384)
let lheap_end = new Int32Array(16384)
let macro_lat_merc_y = new Float64Array(19)
for (let i = 0; i <= 18; i++)
  macro_lat_merc_y[i] = calcMercatorYFast(-90 + i*10)
let stream_arr: Uint32Array[] = new Array(16384)
let stream_c1 = new Int16Array(16384)
let stream_fid = new Int32Array(16384)
let stream_has_box = new Uint8Array(16384)
let stream_level = new Uint8Array(16384)
let stream_max_pop = new Float32Array(16384)
let stream_min_tw = new Float32Array(16384)
let stream_rejects = new Uint8Array(16384)
let stream_sx1 = new Float32Array(16384)
let stream_sx2 = new Float32Array(16384)
let stream_sy1 = new Float32Array(16384)
let stream_sy2 = new Float32Array(16384)
let tmp_box_out = new Float64Array(4)

let active_h_cap: Uint8Array = new Uint8Array(0)
let active_h_chk: Int32Array = lheap_chk_rev
let active_h_end: Int32Array = lheap_end
let active_h_pop: Float32Array = new Float32Array(0)
let active_h_pos: Int32Array = new Int32Array(0)
let active_h_sid: Int32Array = new Int32Array(0)
let active_h_sidx: Int32Array = new Int32Array(0)


/**
 * Advances a fine-cell stream start index past Phase-1 cities and unselected items.
 *
 * @returns {number}
 */
function advanceRangeStart (
  arg0_arr: Uint32Array,
  arg1_pos: number,
  arg2_end: number,
  arg3_has_cap: boolean,
  arg4_did_phase1: boolean,
  arg5_split_end: number,
  arg6_cap_arr: Uint8Array,
  arg7_check_sel: boolean,
  arg8_sel_gen: Uint32Array | null,
  arg9_sel_val: number
): number {
  let pos = arg1_pos
  if (arg4_did_phase1) {
    if (arg3_has_cap) {
      for (; pos < arg2_end && arg6_cap_arr[arg0_arr[pos]] === 1;)
        pos++
    }
    if (pos >= arg2_end || arg0_arr[arg2_end - 1] < arg5_split_end)
      return arg2_end
    if (arg0_arr[pos] < arg5_split_end) {
      let lo = pos
      let hi = arg2_end
      for (; lo < hi;) {
        let mid_p = (lo + hi) >>> 1
        if (arg0_arr[mid_p] < arg5_split_end)
          lo = mid_p + 1
        else
          hi = mid_p
      }
      pos = lo
    }
    if (pos >= arg2_end)
      return arg2_end
  }
  if (arg7_check_sel && arg8_sel_gen) {
    for (; pos < arg2_end && arg8_sel_gen[arg0_arr[pos]] !== arg9_sel_val;)
      pos++
  }

  //Return statement
  return pos
}


/**
 * Ensures module-scoped Phase-2 stream metadata arrays hold at least `arg0_cap` entries.
 *
 * @param {number} arg0_cap
 *
 * @returns {void}
 */
function ensureStreamCapacity (arg0_cap: number): void {
  if (stream_sx1.length >= arg0_cap)
    return
  let next_sz = Math.max(arg0_cap, stream_sx1.length*2)
  let n_c1 = new Int16Array(next_sz)
  let n_fid = new Int32Array(next_sz)
  let n_has = new Uint8Array(next_sz)
  let n_lvl = new Uint8Array(next_sz)
  let n_mp = new Float32Array(next_sz)
  let n_mtw = new Float32Array(next_sz)
  let n_rej = new Uint8Array(next_sz)
  let n_sx1 = new Float32Array(next_sz)
  let n_sx2 = new Float32Array(next_sz)
  let n_sy1 = new Float32Array(next_sz)
  let n_sy2 = new Float32Array(next_sz)
  n_c1.set(stream_c1)
  n_fid.set(stream_fid)
  n_has.set(stream_has_box)
  n_lvl.set(stream_level)
  n_mp.set(stream_max_pop)
  n_mtw.set(stream_min_tw)
  n_rej.set(stream_rejects)
  n_sx1.set(stream_sx1)
  n_sx2.set(stream_sx2)
  n_sy1.set(stream_sy1)
  n_sy2.set(stream_sy2)
  stream_arr.length = next_sz
  stream_c1 = n_c1
  stream_fid = n_fid
  stream_has_box = n_has
  stream_level = n_lvl
  stream_max_pop = n_mp
  stream_min_tw = n_mtw
  stream_rejects = n_rej
  stream_sx1 = n_sx1
  stream_sx2 = n_sx2
  stream_sy1 = n_sy1
  stream_sy2 = n_sy2
}


/**
 * Binary-searches sorted child `[arg1_off..arg2_end)` for the first item not strictly before `(cur_c, cur_p, cur_s)`.
 *
 * @returns {number}
 */
function findResumePos (
  arg0_arr: Uint32Array,
  arg1_off: number,
  arg2_end: number,
  arg3_cur_c: number,
  arg4_cur_p: number,
  arg5_cur_s: number,
  arg6_cap_arr: Uint8Array,
  arg7_pops: Float32Array,
  arg8_check_sel: boolean,
  arg9_sel_gen: Uint32Array | null,
  arg10_sel_val: number
): number {
  if (arg1_off >= arg2_end)
    return arg2_end
  let last_s = arg0_arr[arg2_end - 1]
  let last_c = arg6_cap_arr[last_s]
  let last_p = arg7_pops[last_s]
  if (last_c > arg3_cur_c || (last_c === arg3_cur_c && (last_p > arg4_cur_p || (last_p === arg4_cur_p && last_s < arg5_cur_s))))
    return arg2_end
  let lo = arg1_off
  let hi = arg2_end
  for (; lo < hi;) {
    let mid_p = (lo + hi) >>> 1
    let ms = arg0_arr[mid_p]
    let mc = arg6_cap_arr[ms]
    let mp = arg7_pops[ms]
    if (mc > arg3_cur_c || (mc === arg3_cur_c && (mp > arg4_cur_p || (mp === arg4_cur_p && ms < arg5_cur_s))))
      lo = mid_p + 1
    else
      hi = mid_p
  }
  if (arg8_check_sel && arg9_sel_gen) {
    for (; lo < arg2_end && arg9_sel_gen[arg0_arr[lo]] !== arg10_sel_val;)
      lo++
  }

  //Return statement
  return lo
}


/**
 * Zero-trig screen box projection from pre-cached projection-invariant corner arrays.
 * Returns `-1` (guaranteed off-screen/behind horizon), `0` (wrapping/unprunable), or `1` (box in `tmp_box_out[0..3]`).
 *
 * @returns {number}
 */
function projectPrecomputedBox (
  arg0_st: PlacerState,
  arg1_lon0: number,
  arg2_lat0: number,
  arg3_lon1: number,
  arg4_lat1: number,
  arg5_merc_y: Float64Array | null,
  arg6_ee_box: Float32Array | null,
  arg7_globe_c: Float32Array | null,
  arg8_idx: number
): number {
  let st = arg0_st
  let csx1: number
  let csx2: number
  let csy1: number
  let csy2: number

  if (st.merc_is_flat && arg5_merc_y) {
    let dl0 = arg1_lon0 - st.m_c_lng
    let dl1 = arg3_lon1 - st.m_c_lng
    let mo = arg8_idx*2
    csx1 = st.half_w + dl0*st.m_ws_over_360
    csx2 = st.half_w + dl1*st.m_ws_over_360
    csy1 = st.half_h + (arg5_merc_y[mo] - st.m_c_merc_y)*st.m_world_size
    csy2 = st.half_h + (arg5_merc_y[mo + 1] - st.m_c_merc_y)*st.m_world_size
  } else if (st.is_cartesian && !st.is_equal_earth) {
    csx1 = st.half_w + (arg1_lon0 - st.cart_target_x)*st.scale
    csx2 = st.half_w + (arg3_lon1 - st.cart_target_x)*st.scale
    csy1 = st.half_h - (arg4_lat1 - st.cart_target_y)*st.scale
    csy2 = st.half_h - (arg2_lat0 - st.cart_target_y)*st.scale
  } else if (st.is_equal_earth && arg6_ee_box) {
    let eo = arg8_idx*4
    let mn_x = st.half_w + (arg6_ee_box[eo] - st.cart_target_x)*st.scale
    let mx_x = st.half_w + (arg6_ee_box[eo + 1] - st.cart_target_x)*st.scale
    let mn_y = st.half_h - (arg6_ee_box[eo + 3] - st.cart_target_y)*st.scale
    let mx_y = st.half_h - (arg6_ee_box[eo + 2] - st.cart_target_y)*st.scale
    if ((mx_x - mn_x) > st.window_w*0.5 || (mx_y - mn_y) > st.window_h*0.5)
      return 0
    let pad = (arg3_lon1 - arg1_lon0 > 0.05 || arg4_lat1 - arg2_lat0 > 0.05) ? 2 : 0
    csx1 = mn_x - pad
    csx2 = mx_x + pad
    csy1 = mn_y - pad
    csy2 = mx_y + pad
  } else if (st.is_globe && st.has_globe_mat && arg7_globe_c) {
    let go = arg8_idx*12
    let mn_x = Infinity
    let mx_x = -Infinity
    let mn_y = Infinity
    let mx_y = -Infinity
    let min_dot = Infinity
    let max_dot = -Infinity
    let all_ok = true
    for (let i = 0; i < 12; i += 3) {
      let ux = arg7_globe_c[go + i]
      let uy = arg7_globe_c[go + i + 1]
      let uz = arg7_globe_c[go + i + 2]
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
        let vx = (st.g_p0*ux + st.g_p4*uy + st.g_p8*uz + st.g_p12)*inv_w
        let vy = (st.g_p1*ux + st.g_p5*uy + st.g_p9*uz + st.g_p13)*inv_w
        if (vx < mn_x)
          mn_x = vx
        if (vx > mx_x)
          mx_x = vx
        if (vy < mn_y)
          mn_y = vy
        if (vy > mx_y)
          mx_y = vy
      }
    }
    if (max_dot < -0.008)
      return -1
    if (!all_ok || min_dot < -0.006 || (mx_x - mn_x) > st.window_w*0.5 || (mx_y - mn_y) > st.window_h*0.5)
      return 0
    let pad = min_dot < 0.02 ? 3 : ((arg3_lon1 - arg1_lon0 > 0.05 || arg4_lat1 - arg2_lat0 > 0.05) ? 2 : 0)
    csx1 = mn_x - pad
    csx2 = mx_x + pad
    csy1 = mn_y - pad
    csy2 = mx_y + pad
  } else {
    return 0
  }

  if (csx2 < -85 || csx1 > st.window_w + 85 || csy2 < -70 || csy1 > st.window_h + 70)
    return -1
  tmp_box_out[0] = csx1
  tmp_box_out[1] = csx2
  tmp_box_out[2] = csy1
  tmp_box_out[3] = csy2

  //Return statement
  return 1
}


/**
 * Filters a candidate stream against occlusion and pushes it onto the Phase-2 max-heap.
 *
 * @returns {void}
 */
function pushHeapStream (
  arg0_st: PlacerState,
  arg1_arr: Uint32Array,
  arg2_pos: number,
  arg3_end: number,
  arg4_has_box: boolean,
  arg5_sx1: number,
  arg6_sx2: number,
  arg7_sy1: number,
  arg8_sy2: number,
  arg9_min_len: number,
  arg10_max_pop: number,
  arg11_level: number,
  arg12_fid: number,
  arg13_c1: number,
  arg14_sift_up: boolean
): void {
  let st = arg0_st
  let s0 = arg1_arr[arg2_pos]
  let c0 = st.cap_arr[s0]
  let p0 = st.pops[s0]
  if (st.apply_pop_floor && c0 === 0 && p0 < st.min_pop_floor && st.placed_non_caps >= st.non_cap_min_quota && st.empty_sectors === 0)
    return

  let init_rev = -1
  let min_tw = calcMinLabelWidthPxForLen(arg9_min_len)
  if (
    st.can_drop_dead_cells &&
    arg4_has_box &&
    st.placed_n >= 16 &&
    (arg6_sx2 - arg5_sx1) <= 220 &&
    (arg8_sy2 - arg7_sy1) <= 220 &&
    arg5_sx1 >= LABEL_VIEWPORT_EDGE_PAD_PX &&
    arg6_sx2 <= st.window_w - LABEL_EDGE_REALIGN_X_GUARD_PX &&
    arg7_sy1 >= LABEL_EDGE_REALIGN_Y_GUARD_PX &&
    arg8_sy2 <= st.window_h - LABEL_EDGE_REALIGN_Y_GUARD_PX
  ) {
    let rad_max = calcRadForPop(st, c0 === 0 ? p0 : arg10_max_pop)
    let ax1 = arg5_sx1 + st.min_radius + 4
    let ax2 = arg6_sx2 + rad_max + 4
    if (isCellBoxDeadEnhanced(ax1, arg7_sy1, ax2, arg8_sy2, min_tw, st.placed_x1, st.placed_y1, st.placed_x2, st.placed_y2, st.coll_cols, st.coll_rows, st.coll_gen, st.dead_cols, st.dead_rows, st.dead_row_words))
      return
    init_rev = computeDeadTileRevSum(ax1, arg7_sy1, ax2, arg8_sy2, st.dead_cols, st.dead_rows, st.dead_row_words, st.dead_tile_rows)
  }

  let hs = st.heap_size
  if (hs >= active_h_sid.length) {
    let nb = acquireLabelHeapBuffers(hs + 4096)
    let n_end = new Int32Array(nb.fid.length)
    let n_chk = new Int32Array(nb.fid.length)
    n_end.set(lheap_end)
    n_chk.set(lheap_chk_rev)
    lheap_end = n_end
    lheap_chk_rev = n_chk
    active_h_cap = nb.cap
    active_h_sid = nb.fid
    active_h_pop = nb.pop
    active_h_pos = nb.pos
    active_h_sidx = nb.sidx
    active_h_end = lheap_end
    active_h_chk = lheap_chk_rev
  }
  if (st.stream_count >= stream_sx1.length)
    ensureStreamCapacity(st.stream_count + 4096)

  let sid = st.stream_count++
  stream_arr[sid] = arg1_arr
  stream_c1[sid] = arg13_c1
  stream_fid[sid] = arg12_fid
  stream_has_box[sid] = arg4_has_box ? 1 : 0
  stream_level[sid] = arg11_level
  stream_rejects[sid] = 0
  if (arg4_has_box) {
    stream_sx1[sid] = arg5_sx1
    stream_sx2[sid] = arg6_sx2
    stream_sy1[sid] = arg7_sy1
    stream_sy2[sid] = arg8_sy2
    stream_min_tw[sid] = min_tw
    stream_max_pop[sid] = arg10_max_pop
  }

  if (arg14_sift_up) {
    siftUpLabelHeap(hs, c0, sid, p0, arg2_pos, s0, arg3_end, init_rev)
  } else {
    active_h_cap[hs] = c0
    active_h_sid[hs] = sid
    active_h_pop[hs] = p0
    active_h_pos[hs] = arg2_pos
    active_h_sidx[hs] = s0
    active_h_end[hs] = arg3_end
    active_h_chk[hs] = init_rev
  }
  st.heap_size = hs + 1
}


/**
 * Executes the true 2-stage lazy hierarchical occlusion priority queue (`2° -> 0,5° -> 0,125°`).
 *
 * @param {PlacerState} arg0_st
 * @param {LabelPlacementContext} arg1_ctx
 * @param {boolean} arg2_is_regional
 * @param {number} arg3_max_labels_thresh
 *
 * @returns {void}
 */
export function runLazyOcclusionHeap (
  arg0_st: PlacerState,
  arg1_ctx: LabelPlacementContext,
  arg2_is_regional: boolean,
  arg3_max_labels_thresh: number
): void {
  let st = arg0_st
  let ctx = arg1_ctx
  let grid = st.grid
  let gi = grid.grid_indices
  let fine_offs = grid.fine_offs
  let fine_lens = grid.fine_lens
  let fine_has_cap = grid.fine_has_cap
  let fine_max_pop = grid.fine_max_pop
  let fine_min_lat = grid.fine_min_lat
  let fine_max_lat = grid.fine_max_lat
  let fine_min_lon = grid.fine_min_lon
  let fine_max_lon = grid.fine_max_lon
  let fine_min_len = grid.fine_min_len
  let macro_counts = grid.macro_counts
  let macro_has_cap = grid.macro_has_cap
  let macro_max_pop = grid.macro_max_pop
  let check_sel = !ctx.all_visible_selected
  let sel_gen = ctx.sel_pos_gen
  let sel_val = ctx.sel_pos_gen_val
  let cap_arr = st.cap_arr
  let pops = st.pops
  let coords = st.coords
  let is_globe = st.is_globe

  //Phase 1: Zero-heap fast top-8000 sweep on globally sorted slices (> 4096 rows)
  let split_end = 0
  let is_global_sweep = Boolean(st.can_drop_dead_cells && grid.is_non_cap_desc && st.slice.count > 4096)
  if (is_global_sweep) {
    let caps = grid.cap_indices
    for (let i = 0; i < caps.length; i++) {
      let s_idx = caps[i]
      if (check_sel && sel_gen && sel_gen[s_idx] !== sel_val)
        continue
      if (!is_globe) {
        let c_lat = coords[s_idx*2]
        let c_lon = coords[s_idx*2 + 1]
        if (c_lat < st.s || c_lat > st.n_bound)
          continue
        if (!st.lbl_wrap) {
          if (c_lon < st.w || c_lon > st.east_bound)
            continue
        } else if (c_lon < st.w && c_lon > st.east_bound) {
          continue
        }
      }
      if (tryPlaceLabelCandidate(st, s_idx, true, pops[s_idx]))
        return
    }

    split_end = Math.min(st.slice.count, 8000)
    for (let i = 0; i < split_end; i++) {
      if (cap_arr[i] === 1)
        continue
      if (check_sel && sel_gen && sel_gen[i] !== sel_val)
        continue
      let pop = pops[i]
      if (pop < 0.01)
        continue
      if (!is_globe) {
        let c_lat = coords[i*2]
        let c_lon = coords[i*2 + 1]
        if (c_lat < st.s || c_lat > st.n_bound)
          continue
        if (!st.lbl_wrap) {
          if (c_lon < st.w || c_lon > st.east_bound)
            continue
        } else if (c_lon < st.w && c_lon > st.east_bound) {
          continue
        }
      }
      if (tryPlaceLabelCandidate(st, i, false, pop))
        return
    }
    if (split_end >= st.slice.count)
      return
  }

  let globe_centres = (is_globe && st.cam_len > 0.001) ? getGlobeGridCellCentres() : null
  let m_xyz = globe_centres ? globe_centres.macro_xyz : null
  let f_xyz = globe_centres ? globe_centres.fine_xyz : null
  let did_phase1 = split_end > 0

  let min_cy = is_globe ? 0 : Math.max(0, Math.min(FINE_ROWS - 1, Math.floor((st.s + 90)*0.5)))
  let max_cy = is_globe ? (FINE_ROWS - 1) : Math.max(0, Math.min(FINE_ROWS - 1, Math.floor((st.n_bound + 90)*0.5)))
  let lon_r0_min = 0
  let lon_r0_max = FINE_COLS - 1
  let lon_r1_min = 1
  let lon_r1_max = 0
  if (!is_globe) {
    let rx_w = Math.max(0, Math.min(FINE_COLS - 1, Math.floor((st.w + 180)*0.5)))
    let rx_e = Math.max(0, Math.min(FINE_COLS - 1, Math.floor((st.east_bound + 180)*0.5)))
    if (!st.lbl_wrap) {
      lon_r0_min = rx_w
      lon_r0_max = rx_e
    } else {
      lon_r0_min = rx_w
      lon_r0_max = FINE_COLS - 1
      lon_r1_min = 0
      lon_r1_max = rx_e
    }
  }

  let min_my = (min_cy*0.2) | 0
  let max_my = (max_cy*0.2) | 0
  let range_count = lon_r1_min <= lon_r1_max ? 2 : 1

  if (st.req.heuristicCulling && st.min_pop_floor > 1) {
    let non_cap_floor_thresh = Math.max(arg3_max_labels_thresh, st.non_cap_min_quota)
    let above_floor = 0
    if (!is_globe && st.slice.count > 1000 && arg2_is_regional) {
      for (let y = min_my; y <= max_my && above_floor <= non_cap_floor_thresh; y++) {
        let fy_s = Math.max(min_cy, y*5)
        let fy_e = Math.min(max_cy, y*5 + 4)
        for (let i = 0; i < range_count && above_floor <= non_cap_floor_thresh; i++) {
          let rx0 = i === 0 ? lon_r0_min : lon_r1_min
          let rx1 = i === 0 ? lon_r0_max : lon_r1_max
          let min_mx = (rx0*0.2) | 0
          let max_mx = (rx1*0.2) | 0
          for (let x = min_mx; x <= max_mx && above_floor <= non_cap_floor_thresh; x++) {
            let mid = y*MACRO_COLS + x
            if (macro_counts[mid] === 0)
              continue
            if (macro_max_pop[mid] < st.min_pop_floor)
              continue
            let fx_s = Math.max(rx0, x*5)
            let fx_e = Math.min(rx1, x*5 + 4)
            for (let cy = fy_s; cy <= fy_e && above_floor <= non_cap_floor_thresh; cy++) {
              let row_off = cy*FINE_COLS
              for (let cx = fx_s; cx <= fx_e && above_floor <= non_cap_floor_thresh; cx++) {
                let fid = row_off + cx
                let fl = fine_lens[fid]
                if (fl === 0)
                  continue
                if (fine_max_pop[fid] < st.min_pop_floor)
                  continue
                let fo = fine_offs[fid]
                let fe = fo + fl
                for (let a = fo; a < fe; a++) {
                  let s_idx = gi[a]
                  if (check_sel && sel_gen && sel_gen[s_idx] !== sel_val)
                    continue
                  if (cap_arr[s_idx] === 1)
                    continue
                  if (pops[s_idx] < st.min_pop_floor)
                    break
                  above_floor++
                  if (above_floor > non_cap_floor_thresh)
                    break
                }
              }
            }
          }
        }
      }
      st.apply_pop_floor = above_floor > non_cap_floor_thresh
    } else if (ctx.p_len > non_cap_floor_thresh) {
      if (ctx.all_visible_selected && grid.is_non_cap_desc) {
        for (let i = 0; i < st.slice.count && above_floor <= non_cap_floor_thresh; i++) {
          if (cap_arr[i] === 1)
            continue
          if (pops[i] < st.min_pop_floor)
            break
          above_floor++
        }
      } else if (ctx.selected_idxs) {
        let sel_idxs = ctx.selected_idxs
        for (let i = ctx.p_len - 1; i >= 0 && above_floor <= non_cap_floor_thresh; i--) {
          let s_idx = sel_idxs[i]
          if (cap_arr[s_idx] === 1)
            continue
          if (ctx.is_pop_asc && pops[s_idx] < st.min_pop_floor)
            break
          if (pops[s_idx] >= st.min_pop_floor)
            above_floor++
        }
      } else {
        for (let i = 0; i < st.slice.count && above_floor <= non_cap_floor_thresh; i++) {
          if (check_sel && sel_gen && sel_gen[i] !== sel_val)
            continue
          if (cap_arr[i] === 1)
            continue
          if (pops[i] >= st.min_pop_floor)
            above_floor++
        }
      }
      st.apply_pop_floor = above_floor > non_cap_floor_thresh
    }
  }

  let hbuf = acquireLabelHeapBuffers(16384)
  if (lheap_end.length < hbuf.fid.length) {
    lheap_end = new Int32Array(hbuf.fid.length)
    lheap_chk_rev = new Int32Array(hbuf.fid.length)
  }
  active_h_cap = hbuf.cap
  active_h_sid = hbuf.fid
  active_h_pop = hbuf.pop
  active_h_pos = hbuf.pos
  active_h_sidx = hbuf.sidx
  active_h_end = lheap_end
  active_h_chk = lheap_chk_rev
  st.heap_size = 0
  st.stream_count = 0

  let can_prune_macro = Boolean(st.can_drop_dead_cells && st.merc_is_flat && st.placed_n >= 16 && st.m_world_size <= 4096)
  for (let my = min_my; my <= max_my; my++) {
    let fy_s = Math.max(min_cy, my*5)
    let fy_e = Math.min(max_cy, my*5 + 4)
    let m_sy1 = can_prune_macro ? (st.half_h + (macro_lat_merc_y[my + 1] - st.m_c_merc_y)*st.m_world_size) : 0
    let m_sy2 = can_prune_macro ? (st.half_h + (macro_lat_merc_y[my] - st.m_c_merc_y)*st.m_world_size) : 0
    for (let r = 0; r < range_count; r++) {
      let rx0 = r === 0 ? lon_r0_min : lon_r1_min
      let rx1 = r === 0 ? lon_r0_max : lon_r1_max
      let min_mx = (rx0*0.2) | 0
      let max_mx = (rx1*0.2) | 0
      for (let mx = min_mx; mx <= max_mx; mx++) {
        let mid = my*MACRO_COLS + mx
        if (macro_counts[mid] === 0)
          continue
        if (st.apply_pop_floor && st.non_cap_min_quota <= 0 && macro_has_cap[mid] === 0 && macro_max_pop[mid] < st.min_pop_floor)
          continue
        if (m_xyz) {
          let mo = mid*3
          if ((m_xyz[mo]*st.cam_nx + m_xyz[mo + 1]*st.cam_ny + m_xyz[mo + 2]*st.cam_nz - st.horizon_dot) < -0.17)
            continue
        }
        if (can_prune_macro) {
          let dl0 = (-180 + mx*10) - st.m_c_lng
          let dl1 = (-170 + mx*10) - st.m_c_lng
          let msx1 = st.half_w + dl0*st.m_ws_over_360
          let msx2 = st.half_w + dl1*st.m_ws_over_360
          if (
            msx1 >= LABEL_VIEWPORT_EDGE_PAD_PX &&
            msx2 <= st.window_w - LABEL_EDGE_REALIGN_X_GUARD_PX &&
            m_sy1 >= LABEL_EDGE_REALIGN_Y_GUARD_PX &&
            m_sy2 <= st.window_h - LABEL_EDGE_REALIGN_Y_GUARD_PX &&
            isScreenBoxDeadInMinkowski(msx1 + st.min_radius + 4, m_sy1, msx2 + st.max_radius + 4, m_sy2, st.dead_cols, st.dead_rows, st.dead_row_words)
          )
            continue
        }
        let fx_s = Math.max(rx0, mx*5)
        let fx_e = Math.min(rx1, mx*5 + 4)
        for (let cy = fy_s; cy <= fy_e; cy++) {
          let row_off = cy*FINE_COLS
          for (let cx = fx_s; cx <= fx_e; cx++) {
            let fid = row_off + cx
            let fl = fine_lens[fid]
            if (fl === 0)
              continue
            if (st.apply_pop_floor && st.non_cap_min_quota <= 0 && fine_has_cap[fid] === 0 && fine_max_pop[fid] < st.min_pop_floor)
              continue
            if (f_xyz) {
              let fo3 = fid*3
              if ((f_xyz[fo3]*st.cam_nx + f_xyz[fo3 + 1]*st.cam_ny + f_xyz[fo3 + 2]*st.cam_nz - st.horizon_dot) < -0.06)
                continue
            }

            let fo = fine_offs[fid]
            let fe = fo + fl
            let first_pos = advanceRangeStart(gi, fo, fe, fine_has_cap[fid] === 1, did_phase1, split_end, cap_arr, check_sel, sel_gen, sel_val)
            if (first_pos >= fe)
              continue

            if (!st.can_drop_dead_cells) {
              pushHeapStream(st, gi, first_pos, fe, false, 0, 0, 0, 0, 1, fine_max_pop[fid], 2, fid, -1, false)
              continue
            }

            let f_my = st.merc_is_flat ? ensureFineCellMercY(st.render_cache, grid, fid) : null
            let f_ee = st.is_equal_earth ? ensureFineCellEEBox(st.render_cache, grid, fid) : null
            let f_gc = (is_globe && st.has_globe_mat) ? ensureFineCellGlobeCorners(st.render_cache, grid, fid) : null
            let st0 = projectPrecomputedBox(st, fine_min_lon[fid], fine_min_lat[fid], fine_max_lon[fid], fine_max_lat[fid], f_my, f_ee, f_gc, fid)
            if (st0 === -1)
              continue
            let eff_fine_min_len = st.req.displayOptions?.prefer_least_diacritics ? 1 : fine_min_len[fid]
            pushHeapStream(st, gi, first_pos, fe, st0 === 1, tmp_box_out[0], tmp_box_out[1], tmp_box_out[2], tmp_box_out[3], eff_fine_min_len, fine_max_pop[fid], 0, fid, -1, false)
          }
        }
      }
    }
  }

  for (let i = (st.heap_size >>> 1) - 1; i >= 0; i--)
    siftDownLabelHeap(i, st.heap_size, active_h_cap[i], active_h_sid[i], active_h_pop[i], active_h_pos[i], active_h_sidx[i], active_h_end[i], active_h_chk[i])

  let scanned = 0
  for (; st.heap_size > 0 && scanned < st.max_candidates;) {
    let s_idx = active_h_sidx[0]
    let c_flag = active_h_cap[0]
    let pop = active_h_pop[0]
    let sid = active_h_sid[0]
    let cur_pos = active_h_pos[0]
    let end_pos = active_h_end[0]
    let chk_val = active_h_chk[0]
    let cur_arr = stream_arr[sid]

    if (st.apply_pop_floor && c_flag === 0 && pop < st.min_pop_floor && st.placed_non_caps >= st.non_cap_min_quota && st.empty_sectors === 0)
      break

    //Re-test occlusion ONLY when a newly placed label touched this stream's 64x64px tiles
    if (st.can_drop_dead_cells && (end_pos - cur_pos) >= 3 && st.placed_n >= 16 && stream_has_box[sid] === 1) {
      let csx1 = stream_sx1[sid]
      let csx2 = stream_sx2[sid]
      let csy1 = stream_sy1[sid]
      let csy2 = stream_sy2[sid]
      if (
        (csx2 - csx1) <= 220 &&
        (csy2 - csy1) <= 220 &&
        csx1 >= LABEL_VIEWPORT_EDGE_PAD_PX &&
        csx2 <= st.window_w - LABEL_EDGE_REALIGN_X_GUARD_PX &&
        csy1 >= LABEL_EDGE_REALIGN_Y_GUARD_PX &&
        csy2 <= st.window_h - LABEL_EDGE_REALIGN_Y_GUARD_PX
      ) {
        let rad_max = calcRadForPop(st, c_flag === 0 ? pop : stream_max_pop[sid])
        let ax1 = csx1 + st.min_radius + 4
        let ax2 = csx2 + rad_max + 4
        let rev_sum = computeDeadTileRevSum(ax1, csy1, ax2, csy2, st.dead_cols, st.dead_rows, st.dead_row_words, st.dead_tile_rows)
        if (rev_sum !== -1 && rev_sum !== chk_val) {
          chk_val = rev_sum
          if (isCellBoxDeadEnhanced(ax1, csy1, ax2, csy2, stream_min_tw[sid], st.placed_x1, st.placed_y1, st.placed_x2, st.placed_y2, st.coll_cols, st.coll_rows, st.coll_gen, st.dead_cols, st.dead_rows, st.dead_row_words)) {
            st.heap_size--
            if (st.heap_size === 0)
              break
            let last = st.heap_size
            siftDownLabelHeap(0, last, active_h_cap[last], active_h_sid[last], active_h_pop[last], active_h_pos[last], active_h_sidx[last], active_h_end[last], active_h_chk[last])
            continue
          }
        }
      }
    }

    //True 2-stage lazy split: Level 0 (2°) -> <=16 Level 1 (0,5°), and ONLY hot Level 1 -> <=16 Level 2 (0,125°)
    if (
      st.can_drop_dead_cells &&
      st.placed_n >= 16 &&
      stream_rejects[sid] >= SPLIT_REJECT_THRESHOLD &&
      (end_pos - cur_pos) >= SPLIT_MIN_ITEMS &&
      stream_level[sid] < 2
    ) {
      let parent_lvl = stream_level[sid]
      let parent_fid = stream_fid[sid]
      let parent_c1 = stream_c1[sid]

      st.heap_size--
      if (st.heap_size > 0) {
        let last = st.heap_size
        siftDownLabelHeap(0, last, active_h_cap[last], active_h_sid[last], active_h_pop[last], active_h_pos[last], active_h_sidx[last], active_h_end[last], active_h_chk[last])
      }

      let sub = getOrBuildFineSubQuad(st.slice, st.render_cache, grid, cap_arr, parent_fid)
      if (parent_lvl === 0) {
        let l1_my = st.merc_is_flat ? ensureSubQuadL1MercY(sub) : null
        let l1_ee = st.is_equal_earth ? ensureSubQuadL1EEBox(sub) : null
        let l1_gc = (is_globe && st.has_globe_mat) ? ensureSubQuadL1GlobeCorners(sub) : null
        let sub_idx = sub.l1_indices
        for (let c1 = 0; c1 < sub.n1; c1++) {
          let p1 = findResumePos(sub_idx, sub.l1_off[c1], sub.l1_end[c1], c_flag, pop, s_idx, cap_arr, pops, check_sel, sel_gen, sel_val)
          if (p1 >= sub.l1_end[c1])
            continue
          let st1 = projectPrecomputedBox(st, sub.l1_min_lon[c1], sub.l1_min_lat[c1], sub.l1_max_lon[c1], sub.l1_max_lat[c1], l1_my, l1_ee, l1_gc, c1)
          if (st1 === -1)
            continue
          let nxt_lvl = (sub.l1_end[c1] - p1) >= SPLIT_MIN_ITEMS ? 1 : 2
          pushHeapStream(st, sub_idx, p1, sub.l1_end[c1], st1 === 1, tmp_box_out[0], tmp_box_out[1], tmp_box_out[2], tmp_box_out[3], sub.l1_min_len[c1], sub.l1_max_pop[c1], nxt_lvl, parent_fid, c1, true)
        }
      } else {
        let grp = getOrBuildSubQuadL2(st.slice, sub, cap_arr, parent_c1, st.render_cache)
        let l2_my = st.merc_is_flat ? ensureL2GroupMercY(grp) : null
        let l2_ee = st.is_equal_earth ? ensureL2GroupEEBox(grp) : null
        let l2_gc = (is_globe && st.has_globe_mat) ? ensureL2GroupGlobeCorners(grp) : null
        let grp_idx = grp.indices
        for (let c2 = 0; c2 < grp.n2; c2++) {
          let p2 = findResumePos(grp_idx, grp.off[c2], grp.end[c2], c_flag, pop, s_idx, cap_arr, pops, check_sel, sel_gen, sel_val)
          if (p2 >= grp.end[c2])
            continue
          let st2 = projectPrecomputedBox(st, grp.min_lon[c2], grp.min_lat[c2], grp.max_lon[c2], grp.max_lat[c2], l2_my, l2_ee, l2_gc, c2)
          if (st2 === -1)
            continue
          pushHeapStream(st, grp_idx, p2, grp.end[c2], st2 === 1, tmp_box_out[0], tmp_box_out[1], tmp_box_out[2], tmp_box_out[3], grp.min_len[c2], grp.max_pop[c2], 2, parent_fid, parent_c1, true)
        }
      }
      continue
    }

    //Root second-max peek: stay on root stream in registers without sifting while next items >= max(heap[1], heap[2])
    let next_best_cap = -1
    let next_best_pop = -1
    let next_best_sidx = 0x7FFFFFFF
    let hs_now = st.heap_size
    if (hs_now > 1) {
      let best_ch = 1
      if (hs_now > 2) {
        let c2 = active_h_cap[2]
        let c1 = active_h_cap[1]
        if (c2 > c1 || (c2 === c1 && (active_h_pop[2] > active_h_pop[1] || (active_h_pop[2] === active_h_pop[1] && active_h_sidx[2] < active_h_sidx[1]))))
          best_ch = 2
      }
      next_best_cap = active_h_cap[best_ch]
      next_best_pop = active_h_pop[best_ch]
      next_best_sidx = active_h_sidx[best_ch]
    }

    let hit_limit = false
    let cur_rej = stream_rejects[sid]
    let can_split_stream = Boolean(st.can_drop_dead_cells && stream_level[sid] < 2)
    let p_cur = cur_pos
    for (;;) {
      let cs = cur_arr[p_cur]
      let cc = cap_arr[cs]
      let cp = pops[cs]
      if (st.apply_pop_floor && cc === 0 && cp < st.min_pop_floor && st.placed_non_caps >= st.non_cap_min_quota) {
        p_cur = end_pos
        break
      }

      let in_bbox = true
      if (!is_globe) {
        let c_lat = coords[cs*2]
        let c_lon = coords[cs*2 + 1]
        if (c_lat < st.s || c_lat > st.n_bound)
          in_bbox = false
        else if (!st.lbl_wrap) {
          if (c_lon < st.w || c_lon > st.east_bound)
            in_bbox = false
        } else if (c_lon < st.w && c_lon > st.east_bound) {
          in_bbox = false
        }
      }

      if (in_bbox) {
        if (cc === 0)
          scanned++
        let prev_placed = st.placed_n
        if (tryPlaceLabelCandidate(st, cs, cc === 1, cp)) {
          hit_limit = true
          break
        }
        if (st.placed_n > prev_placed)
          cur_rej = 0
        else if (cur_rej < 255)
          cur_rej++
      }

      p_cur++
      if (check_sel && sel_gen) {
        for (; p_cur < end_pos && sel_gen[cur_arr[p_cur]] !== sel_val;)
          p_cur++
      }
      if (p_cur >= end_pos || scanned >= st.max_candidates)
        break
      if (can_split_stream && st.placed_n >= 16 && cur_rej >= SPLIT_REJECT_THRESHOLD && (end_pos - p_cur) >= SPLIT_MIN_ITEMS)
        break

      let ns = cur_arr[p_cur]
      let nc = cap_arr[ns]
      let np = pops[ns]
      if (nc < next_best_cap || (nc === next_best_cap && (np < next_best_pop || (np === next_best_pop && ns > next_best_sidx))))
        break
    }
    stream_rejects[sid] = cur_rej
    if (hit_limit)
      break

    if (p_cur < end_pos) {
      let ns = cur_arr[p_cur]
      let nc = cap_arr[ns]
      let np = pops[ns]
      if (st.apply_pop_floor && nc === 0 && np < st.min_pop_floor && st.placed_non_caps >= st.non_cap_min_quota) {
        st.heap_size--
        if (st.heap_size > 0) {
          let last = st.heap_size
          siftDownLabelHeap(0, last, active_h_cap[last], active_h_sid[last], active_h_pop[last], active_h_pos[last], active_h_sidx[last], active_h_end[last], active_h_chk[last])
        }
      } else {
        siftDownLabelHeap(0, st.heap_size, nc, sid, np, p_cur, ns, end_pos, chk_val)
      }
    } else {
      st.heap_size--
      if (st.heap_size > 0) {
        let last = st.heap_size
        siftDownLabelHeap(0, last, active_h_cap[last], active_h_sid[last], active_h_pop[last], active_h_pos[last], active_h_sidx[last], active_h_end[last], active_h_chk[last])
      }
    }
  }
}


/**
 * Sifts a stream down in the label k-way max-heap ordered by `(is_cap desc, pop desc, s_idx asc)`.
 *
 * @returns {void}
 */
function siftDownLabelHeap (
  arg0_start: number,
  arg1_heap_size: number,
  arg2_v_cap: number,
  arg3_v_sid: number,
  arg4_v_pop: number,
  arg5_v_pos: number,
  arg6_v_sidx: number,
  arg7_v_end: number,
  arg8_v_chk: number
): void {
  let cur = arg0_start
  let h_cap = active_h_cap
  let h_chk = active_h_chk
  let h_end = active_h_end
  let h_pop = active_h_pop
  let h_pos = active_h_pos
  let h_sid = active_h_sid
  let h_sidx = active_h_sidx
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
      if (rc > lc || (rc === lc && (h_pop[right] > h_pop[left] || (h_pop[right] === h_pop[left] && h_sidx[right] < h_sidx[left]))))
        best = right
    }
    let bc = h_cap[best]
    if (arg2_v_cap > bc || (arg2_v_cap === bc && (arg4_v_pop > h_pop[best] || (arg4_v_pop === h_pop[best] && arg6_v_sidx <= h_sidx[best]))))
      break
    h_cap[cur] = bc
    h_sid[cur] = h_sid[best]
    h_pop[cur] = h_pop[best]
    h_pos[cur] = h_pos[best]
    h_sidx[cur] = h_sidx[best]
    h_end[cur] = h_end[best]
    h_chk[cur] = h_chk[best]
    cur = best
  }
  h_cap[cur] = arg2_v_cap
  h_sid[cur] = arg3_v_sid
  h_pop[cur] = arg4_v_pop
  h_pos[cur] = arg5_v_pos
  h_sidx[cur] = arg6_v_sidx
  h_end[cur] = arg7_v_end
  h_chk[cur] = arg8_v_chk
}


/**
 * Sifts a newly inserted stream up in the label k-way max-heap ordered by `(is_cap desc, pop desc, s_idx asc)`.
 *
 * @returns {void}
 */
function siftUpLabelHeap (
  arg0_idx: number,
  arg1_v_cap: number,
  arg2_v_sid: number,
  arg3_v_pop: number,
  arg4_v_pos: number,
  arg5_v_sidx: number,
  arg6_v_end: number,
  arg7_v_chk: number
): void {
  let cur = arg0_idx
  let h_cap = active_h_cap
  let h_chk = active_h_chk
  let h_end = active_h_end
  let h_pop = active_h_pop
  let h_pos = active_h_pos
  let h_sid = active_h_sid
  let h_sidx = active_h_sidx

  for (; cur > 0;) {
    let parent = (cur - 1) >>> 1
    let pc = h_cap[parent]
    if (pc > arg1_v_cap || (pc === arg1_v_cap && (h_pop[parent] > arg3_v_pop || (h_pop[parent] === arg3_v_pop && h_sidx[parent] <= arg5_v_sidx))))
      break
    h_cap[cur] = pc
    h_sid[cur] = h_sid[parent]
    h_pop[cur] = h_pop[parent]
    h_pos[cur] = h_pos[parent]
    h_sidx[cur] = h_sidx[parent]
    h_end[cur] = h_end[parent]
    h_chk[cur] = h_chk[parent]
    cur = parent
  }
  h_cap[cur] = arg1_v_cap
  h_sid[cur] = arg2_v_sid
  h_pop[cur] = arg3_v_pop
  h_pos[cur] = arg4_v_pos
  h_sidx[cur] = arg5_v_sidx
  h_end[cur] = arg6_v_end
  h_chk[cur] = arg7_v_chk
}
