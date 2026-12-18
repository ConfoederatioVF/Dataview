import {
  collidesInFlatGrid,
  computeDeadTileRevSum,
  getFlatCollisionNodes,
  insertPlacedBoxFlat,
  isCellBoxDeadEnhanced,
  isScreenBoxDeadInMinkowski,
  markDead4Box,
  resetFlatCollisionState,
} from './stadester_collision_grid.ts'
import {
  computeViewportBoundingBox,
  getZoomPopulationThreshold,
} from './stadester_heuristics.ts'
import {
  acquireLabelHeapBuffers,
  ensureCachedEqualEarthXY,
  ensureCachedGlobeXYZ,
  ensureSliceHotArrays,
  getCachedLabelMeta,
  getCachedMercatorY,
  getCachedShortNameLen,
  getGlobeGridCellCentres,
  getSliceRenderCache,
  type SliceRenderCache,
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
import type { ColumnarCapitalReconciliationResult } from './stadester_columnar_reconcile.ts'
import type { StadesterColumnarSlice } from './stadester_wire_decoder.ts'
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

interface PlacerState {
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
  has_globe_mat: boolean
  heap_size: number
  horizon_dot: number
  hot_f32: Float32Array
  hot_f64: Float64Array
  hot_u32: Uint32Array
  is_cartesian: boolean
  is_equal_earth: boolean
  is_globe: boolean
  is_unit_contrast: boolean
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
  min_pop_floor: number
  min_radius: number
  min_x_lim: number
  min_y_lim: number
  n_bound: number
  parseHexColorToRgba: (arg0_hex?: string, arg1_alpha?: number) => [number, number, number, number] | undefined
  placed_labels: WorkerPlacedLabel[]
  placed_n: number
  pops: Float32Array
  projection: string
  rad_mul: number
  render_cache: SliceRenderCache
  req: ColumnarLayoutRequest
  s: number
  scale: number
  slice: StadesterColumnarSlice
  stream_count: number
  use_collision: boolean
  use_dead_bits: boolean
  w: number
  window_h: number
  window_w: number
  zoom_factor: number
}

let DEG_TO_RAD = Math.PI/180
let FINE_COLS = 180
let FINE_ROWS = 90
let INV_100K = 1/100000
let MACRO_COLS = 36
let SPLIT_MIN_ITEMS = 12
let SPLIT_REJECT_THRESHOLD = 2

let cap_rgba_cache = new Map<string, [number, number, number, number]>()
let lheap_chk_rev = new Int32Array(16384)
let lheap_end = new Int32Array(16384)
let macro_lat_merc_y = new Float64Array(19)
for (let i = 0; i <= 18; i++)
  macro_lat_merc_y[i] = calcMercatorYFast(-90 + i*10)
let placed_x1 = new Float32Array(512)
let placed_x2 = new Float32Array(512)
let placed_y1 = new Float32Array(512)
let placed_y2 = new Float32Array(512)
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
 * Computes pixel bubble radius for a settlement population using hoisted layout constants.
 *
 * @returns {number}
 */
function calcRadForPop (arg0_st: PlacerState, arg1_pop: number): number {
  let base_r = arg1_pop > 0 ? arg1_pop*INV_100K : 0
  let scaled_pow = arg0_st.is_unit_contrast ? Math.sqrt(base_r) : Math.pow(base_r, arg0_st.half_contrast)
  let raw_rad = (arg0_st.min_radius + scaled_pow*arg0_st.rad_mul)*arg0_st.zoom_factor
  return Math.max(arg0_st.min_radius, Math.min(arg0_st.max_radius, raw_rad))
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
    if (dl0 > 180)
      dl0 -= 360
    else if (dl0 < -180)
      dl0 += 360
    let dl1 = arg3_lon1 - st.m_c_lng
    if (dl1 > 180)
      dl1 -= 360
    else if (dl1 < -180)
      dl1 += 360
    if (dl1 < dl0)
      return 0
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

  if (csx2 < -85 || csx1 > st.window_w + 85 || csy2 < -45 || csy1 > st.window_h + 45)
    return -1
  tmp_box_out[0] = csx1
  tmp_box_out[1] = csx2
  tmp_box_out[2] = csy1
  tmp_box_out[3] = csy2
  return 1
}


/**
 * Commits a collision-free candidate settlement label into `arg0_st.placed_labels` and the flat collision grid.
 * Returns `true` when `effective_max_labels` has been reached.
 *
 * @returns {boolean}
 */
function commitPlacedLabel (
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
  arg10_box_y2: number
): boolean {
  let st = arg0_st
  let s_idx = arg1_s_idx
  let is_c = arg2_is_c
  let meta = getCachedLabelMeta(st.slice, st.render_cache, s_idx, st.req.displayOptions)
  let short_name = meta.short_name
  if (!short_name)
    return false

  let box_idx = st.placed_n
  placed_x1[box_idx] = arg7_box_x1
  placed_y1[box_idx] = arg8_box_y1
  placed_x2[box_idx] = arg9_box_x2
  placed_y2[box_idx] = arg10_box_y2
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

  st.placed_labels.push({
    capitalColor: cap_rgba,
    capitalOf: is_c ? st.cap_name_map.get(s_idx) : undefined,
    capitalStateId: is_c ? st.cap_sid_map.get(s_idx) : undefined,
    country: meta.country,
    isCapital: is_c,
    key: meta.key,
    keyShortHash: meta.key_short_hash,
    name: meta.full_name,
    other_names: meta.other_names,
    pixelRadius: arg6_rad,
    population: arg3_pop,
    position: st.is_equal_earth ? [arg4_px, arg5_py, 0] : meta.pos_geo,
    projection: st.projection,
    rawCoords: meta.raw_coords,
    shortName: short_name,
  })

  return st.placed_labels.length >= st.effective_max_labels
}


/**
 * Ultra-tight flat-Mercator candidate sweep reading ONLY the single L2-hot 32-byte city record
 * (`hot_f32`/`hot_u32`/`hot_f64`) warmed moments earlier by `packGrowthPointsFlat`:
 * ZERO `pops` reads, ZERO `cap_arr` reads, ZERO `Math.sqrt`, ZERO `Math.log10` for rejected candidates!
 *
 * @returns {boolean} True when `effective_max_labels` or `max_candidates` was reached
 */
function sweepFlatMercatorCandidates (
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
  let px1 = placed_x1
  let py1 = placed_y1
  let px2 = placed_x2
  let py2 = placed_y2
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
    let sp = hf[o8 + 2]
    if (arg7_apply_floor && !is_c && sp < min_sqrt_floor && pops[s_idx] < st.min_pop_floor)
      break
    let c_lon = hf[o8]
    let c_lat = hf[o8 + 1]
    if (c_lat < south || c_lat > north)
      continue
    if (!lbl_wrap ? (c_lon < west || c_lon > east) : (c_lon < west && c_lon > east))
      continue

    scanned++
    let d_lon = c_lon - m_c_lng
    if (d_lon > 180)
      d_lon -= 360
    else if (d_lon < -180)
      d_lon += 360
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

    let raw_r = rad_base + sp*rad_scale
    let rad = raw_r > max_r ? max_r : raw_r
    let box_x1 = sx + rad + 4
    let d4_row_off = -1
    if (use_coll && st.placed_n > 0) {
      let d4y = Math.floor((sy + 40)*0.25)
      if (d4y >= 0 && d4y < d4_rows) {
        d4_row_off = d4y*d4_rw
        let d4x = Math.floor((box_x1 + 80)*0.25)
        if (d4x >= 0 && d4x < d4_cols && (d4[d4_row_off + (d4x >>> 5)] & (1 << (d4x & 31))) !== 0)
          continue
      }
    }
    let tw = hf[o8 + 4]
    if (tw === 0)
      continue
    let hh = hf[o8 + 5]
    if (hh === 0) {
      let pop_v = pops[s_idx]
      let fs_v = 9 + Math.log10(pop_v > 1000 ? pop_v : 1000)*0.9
      if (fs_v < 10)
        fs_v = 10
      else if (fs_v > 15)
        fs_v = 15
      hh = (fs_v + 4)*0.5
      hf[o8 + 5] = hh
    }
    let box_y1 = sy - hh
    let box_y2 = sy + hh

    let box_x2: number
    if (tw > 0) {
      box_x2 = box_x1 + tw
      if (d4_row_off >= 0) {
        let d4x2 = Math.floor((box_x2 + 62.2)*0.25)
        if (d4x2 >= 0 && d4x2 < d4_cols && (d4[d4_row_off + (d4x2 >>> 5)] & (1 << (d4x2 & 31))) !== 0)
          continue
        if (tw > 52) {
          let d4xm = Math.floor(((box_x1 + box_x2 - 17.8)*0.5 + 80)*0.25)
          if (d4xm >= 0 && d4xm < d4_cols && (d4[d4_row_off + (d4xm >>> 5)] & (1 << (d4xm & 31))) !== 0)
            continue
        }
      }
      if (use_coll && st.placed_n > 0) {
        let gx1 = Math.floor((box_x1 + 140)*inv72)
        if (gx1 < 0)
          gx1 = 0
        let gx2 = Math.floor((box_x2 + 148)*inv72)
        if (gx2 >= coll_cols)
          gx2 = coll_cols - 1
        let gy1 = Math.floor((box_y1 + 62)*inv32)
        if (gy1 < 0)
          gy1 = 0
        let gy2 = Math.floor((box_y2 + 66)*inv32)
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
              if (box_x1 < px2[bi] + 4 && box_x2 > px1[bi] - 4 && box_y1 < py2[bi] + 2 && box_y2 > py1[bi] - 2) {
                hit = true
                break
              }
            }
            if (hit)
              break
          }
        }
        if (hit)
          continue
      }
    } else {
      let fs = hh*2 - 4
      if (use_coll && st.placed_n > 0) {
        if (collidesInFlatGrid(box_x1, box_y1, box_x1 + fs*0.58 + 12, box_y2, px1, py1, px2, py2, coll_cols, coll_rows, coll_gen))
          continue
      }
      let slen = getCachedShortNameLen(st.slice, st.render_cache, s_idx, st.req.displayOptions)
      if (slen === 0) {
        hf[o8 + 4] = 0
        continue
      }
      tw = slen*(fs*0.58) + 12
      hf[o8 + 4] = tw
      box_x2 = box_x1 + tw
      if (use_coll && st.placed_n > 0) {
        if (collidesInFlatGrid(box_x1, box_y1, box_x2, box_y2, px1, py1, px2, py2, coll_cols, coll_rows, coll_gen))
          continue
      }
    }

    let prev_n = st.placed_n
    let reached = commitPlacedLabel(st, s_idx, is_c, pops[s_idx], c_lon, c_lat, rad, box_x1, box_y1, box_x2, box_y2)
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
  return false
}


/**
 * Sorts `arg0_labels` ascending by population in O(L) when already ordered as `(capitals desc, non-capitals desc)`,
 * falling back to standard sort otherwise.
 *
 * @returns {WorkerPlacedLabel[]}
 */
function sortPlacedLabelsAsc (arg0_labels: WorkerPlacedLabel[]): WorkerPlacedLabel[] {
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
    labels.sort((arg0_a, arg1_b) => (arg0_a.population || 0) - (arg1_b.population || 0))
    return labels
  }
  if (cap_end === 0 || cap_end === n) {
    labels.reverse()
    return labels
  }
  let out: WorkerPlacedLabel[] = new Array(n)
  let c = cap_end - 1
  let k = n - 1
  let w = 0
  for (; c >= 0 && k >= cap_end;) {
    if ((labels[c].population || 0) <= (labels[k].population || 0))
      out[w++] = labels[c--]
    else
      out[w++] = labels[k--]
  }
  for (; c >= 0;)
    out[w++] = labels[c--]
  for (; k >= cap_end;)
    out[w++] = labels[k--]
  return out
}


/**
 * Projects, collision-tests, and (if clear) places one candidate settlement label with zero nested closures.
 * Returns `true` when `effective_max_labels` has been reached.
 *
 * @returns {boolean}
 */
function tryPlaceLabelCandidate (
  arg0_st: PlacerState,
  arg1_s_idx: number,
  arg2_is_c: boolean,
  arg3_pop: number
): boolean {
  let st = arg0_st
  let s_idx = arg1_s_idx
  let is_c = arg2_is_c
  let pop = arg3_pop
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
    if (d_lon > 180)
      d_lon -= 360
    else if (d_lon < -180)
      d_lon += 360
    let my_v = st.hot_f64[s_idx*4 + 3]
    if (my_v !== my_v) {
      my_v = calcMercatorYFast(c_lat)
      st.hot_f64[s_idx*4 + 3] = my_v
    }
    sx = st.half_w + d_lon*st.m_ws_over_360
    sy = st.half_h + (my_v - st.m_c_merc_y)*st.m_world_size
  } else {
    let d_lon = c_lon - st.m_c_lng
    if (d_lon > 180)
      d_lon -= 360
    else if (d_lon < -180)
      d_lon += 360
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
  let box_x1 = sx + rad + 4

  //L1 exact 2x2px Minkowski dead-zone single-bit reject (left anchor)
  let dty = 0
  let dead_row_off = -1
  if (st.use_dead_bits && st.placed_n > 0) {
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

  let tw = hf[o8 + 4]
  if (tw === 0)
    return false
  let hh = hf[o8 + 5]
  if (hh === 0) {
    let fs_v = 9 + Math.log10(pop > 1000 ? pop : 1000)*0.9
    if (fs_v < 10)
      fs_v = 10
    else if (fs_v > 15)
      fs_v = 15
    hh = (fs_v + 4)*0.5
    hf[o8 + 5] = hh
  }
  let box_y1 = sy - hh
  let box_y2 = sy + hh
  let box_x2: number
  if (tw > 0) {
    box_x2 = box_x1 + tw
    if (dead_row_off >= 0) {
      let dtx2 = Math.floor((box_x2 - 17.8 + 80)*0.5)
      if (dtx2 >= 0 && dtx2 < st.dead_cols && (st.dead_bits[dead_row_off + (dtx2 >>> 5)] & (1 << (dtx2 & 31))) !== 0)
        return false
      if (tw > 52) {
        let dtxm = Math.floor(((box_x1 + box_x2 - 17.8)*0.5 + 80)*0.5)
        if (dtxm >= 0 && dtxm < st.dead_cols && (st.dead_bits[dead_row_off + (dtxm >>> 5)] & (1 << (dtxm & 31))) !== 0)
          return false
      }
    }
    if (st.use_collision && st.placed_n > 0) {
      if (collidesInFlatGrid(box_x1, box_y1, box_x2, box_y2, placed_x1, placed_y1, placed_x2, placed_y2, st.coll_cols, st.coll_rows, st.coll_gen))
        return false
    }
  } else {
    let fs = hh*2 - 4
    if (st.use_collision && st.placed_n > 0) {
      if (collidesInFlatGrid(box_x1, box_y1, box_x1 + fs*0.58 + 12, box_y2, placed_x1, placed_y1, placed_x2, placed_y2, st.coll_cols, st.coll_rows, st.coll_gen))
        return false
    }
    let slen = getCachedShortNameLen(st.slice, st.render_cache, s_idx, st.req.displayOptions)
    if (slen === 0) {
      hf[o8 + 4] = 0
      return false
    }
    tw = slen*(fs*0.58) + 12
    hf[o8 + 4] = tw
    box_x2 = box_x1 + tw
    if (dead_row_off >= 0) {
      let dtx2 = Math.floor((box_x2 - 17.8 + 80)*0.5)
      if (dtx2 >= 0 && dtx2 < st.dead_cols && (st.dead_bits[dead_row_off + (dtx2 >>> 5)] & (1 << (dtx2 & 31))) !== 0)
        return false
    }
    if (st.use_collision && st.placed_n > 0) {
      if (collidesInFlatGrid(box_x1, box_y1, box_x2, box_y2, placed_x1, placed_y1, placed_x2, placed_y2, st.coll_cols, st.coll_rows, st.coll_gen))
        return false
    }
  }

  return commitPlacedLabel(st, s_idx, is_c, pop, px, py, rad, box_x1, box_y1, box_x2, box_y2)
}


/**
 * Advances a fine-cell stream start past Phase-1 items and unselected rows.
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
  return pos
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
  return lo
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
  if (st.apply_pop_floor && c0 === 0 && p0 < st.min_pop_floor)
    return

  let init_rev = -1
  let min_tw = (arg9_min_len > 0 ? arg9_min_len : 1)*5.8 + 12
  if (st.can_drop_dead_cells && arg4_has_box && st.placed_n >= 16 && (arg6_sx2 - arg5_sx1) <= 220 && (arg8_sy2 - arg7_sy1) <= 220) {
    let rad_max = calcRadForPop(st, c0 === 0 ? p0 : arg10_max_pop)
    let ax1 = arg5_sx1 + st.min_radius + 4
    let ax2 = arg6_sx2 + rad_max + 4
    if (isCellBoxDeadEnhanced(ax1, arg7_sy1, ax2, arg8_sy2, min_tw, placed_x1, placed_y1, placed_x2, placed_y2, st.coll_cols, st.coll_rows, st.coll_gen, st.dead_cols, st.dead_rows, st.dead_row_words))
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
 * @returns {void}
 */
function runLazyOcclusionHeap (
  arg0_st: PlacerState,
  arg1_ctx: LabelPlacementContext,
  arg2_is_regional: boolean,
  arg3_max_labels_thresh: number,
  arg4_zoom: number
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
  //Saturates 60-90% of the screen with major labels in ~0.1-0.3ms BEFORE Phase 2 builds the heap!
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
    if (!is_globe && st.slice.count > 1000 && arg2_is_regional) {
      let intersecting_macro = 0
      for (let y = min_my; y <= max_my; y++) {
        for (let i = 0; i < range_count; i++) {
          let min_mx = ((i === 0 ? lon_r0_min : lon_r1_min)*0.2) | 0
          let max_mx = ((i === 0 ? lon_r0_max : lon_r1_max)*0.2) | 0
          for (let x = min_mx; x <= max_mx; x++)
            intersecting_macro += macro_counts[y*MACRO_COLS + x]
        }
      }
      st.apply_pop_floor = intersecting_macro > arg3_max_labels_thresh
    } else {
      st.apply_pop_floor = ctx.p_len > arg3_max_labels_thresh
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
        if (st.apply_pop_floor && macro_has_cap[mid] === 0 && macro_max_pop[mid] < st.min_pop_floor)
          continue
        if (m_xyz) {
          let mo = mid*3
          if ((m_xyz[mo]*st.cam_nx + m_xyz[mo + 1]*st.cam_ny + m_xyz[mo + 2]*st.cam_nz - st.horizon_dot) < -0.17)
            continue
        }
        if (can_prune_macro) {
          let dl0 = (-180 + mx*10) - st.m_c_lng
          if (dl0 > 180)
            dl0 -= 360
          else if (dl0 < -180)
            dl0 += 360
          let dl1 = (-170 + mx*10) - st.m_c_lng
          if (dl1 > 180)
            dl1 -= 360
          else if (dl1 < -180)
            dl1 += 360
          if (dl1 >= dl0) {
            let msx1 = st.half_w + dl0*st.m_ws_over_360
            let msx2 = st.half_w + dl1*st.m_ws_over_360
            if (isScreenBoxDeadInMinkowski(msx1 + st.min_radius + 4, m_sy1, msx2 + st.max_radius + 4, m_sy2, st.dead_cols, st.dead_rows, st.dead_row_words))
              continue
          }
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
            if (st.apply_pop_floor && fine_has_cap[fid] === 0 && fine_max_pop[fid] < st.min_pop_floor)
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

    if (st.apply_pop_floor && c_flag === 0 && pop < st.min_pop_floor)
      break

    //Re-test occlusion ONLY when a newly placed label touched this stream's 64x64px tiles
    if (st.can_drop_dead_cells && (end_pos - cur_pos) >= 3 && st.placed_n >= 16 && stream_has_box[sid] === 1) {
      let csx1 = stream_sx1[sid]
      let csx2 = stream_sx2[sid]
      let csy1 = stream_sy1[sid]
      let csy2 = stream_sy2[sid]
      if ((csx2 - csx1) <= 220 && (csy2 - csy1) <= 220) {
        let rad_max = calcRadForPop(st, c_flag === 0 ? pop : stream_max_pop[sid])
        let ax1 = csx1 + st.min_radius + 4
        let ax2 = csx2 + rad_max + 4
        let rev_sum = computeDeadTileRevSum(ax1, csy1, ax2, csy2, st.dead_cols, st.dead_rows, st.dead_row_words, st.dead_tile_rows)
        if (rev_sum !== -1 && rev_sum !== chk_val) {
          chk_val = rev_sum
          if (isCellBoxDeadEnhanced(ax1, csy1, ax2, csy2, stream_min_tw[sid], placed_x1, placed_y1, placed_x2, placed_y2, st.coll_cols, st.coll_rows, st.coll_gen, st.dead_cols, st.dead_rows, st.dead_row_words)) {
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

    //True 2-stage lazy split: Level 0 (2°) -> <=16 Level 1 (0.5°), and ONLY hot Level 1 -> <=16 Level 2 (0.125°)!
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

    //Root second-max peek: stay on root stream in registers without sifting while next items >= max(heap[1], heap[2])!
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
      if (st.apply_pop_floor && cc === 0 && cp < st.min_pop_floor) {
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
      if (st.apply_pop_floor && nc === 0 && np < st.min_pop_floor) {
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
  let thresholds = getZoomPopulationThreshold(zoom, req.projection, window_w, window_h, ctx.current_year)
  let raw_label_bbox = computeViewportBoundingBox(view_state, req.projection, window_w, window_h)
  let raw_wrap = raw_label_bbox[0] > raw_label_bbox[2]
  let raw_lon_span = !raw_wrap ? (raw_label_bbox[2] - raw_label_bbox[0]) : ((180 - raw_label_bbox[0]) + (raw_label_bbox[2] + 180))
  let is_regional_bbox = (raw_lon_span < 180 || (raw_label_bbox[3] - raw_label_bbox[1]) < 120)
  let label_bbox = (ctx.all_visible_selected && req.heuristicCulling && !is_globe && is_regional_bbox)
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

  let effective_max_labels = req.heuristicCulling
    ? thresholds.maxLabels
    : (req.labelCollision ? Math.max(500, thresholds.maxLabels) : Math.min(ctx.p_len, 2000))
  let max_candidates = req.heuristicCulling ? thresholds.maxLabelCandidates : 0x7FFFFFFF

  if (placed_x1.length < effective_max_labels) {
    let cap_sz = Math.max(512, effective_max_labels)
    placed_x1 = new Float32Array(cap_sz)
    placed_y1 = new Float32Array(cap_sz)
    placed_x2 = new Float32Array(cap_sz)
    placed_y2 = new Float32Array(cap_sz)
  }

  let can_drop_dead_cells = Boolean(req.labelCollision && !req.heuristicCulling)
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
    has_globe_mat,
    heap_size: 0,
    horizon_dot,
    hot_f32: hot.f32,
    hot_f64: hot.f64,
    hot_u32: hot.u32,
    is_cartesian,
    is_equal_earth,
    is_globe,
    is_unit_contrast: ctx.is_unit_contrast,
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
    max_x_lim: window_w + 80,
    max_y_lim: window_h + 40,
    merc_is_flat,
    min_pop_floor: thresholds.labelMinPop,
    min_radius: ctx.min_radius,
    min_x_lim: -80,
    min_y_lim: -40,
    n_bound: label_bbox[3],
    parseHexColorToRgba,
    placed_labels: [],
    placed_n: 0,
    pops: slice.pops,
    projection: req.projection,
    rad_mul: ctx.rad_mul,
    render_cache,
    req,
    s: label_bbox[1],
    scale: Math.pow(2, zoom),
    slice,
    stream_count: 0,
    use_collision: req.labelCollision,
    use_dead_bits,
    w: label_bbox[0],
    window_h,
    window_w,
    zoom_factor: ctx.zoom_factor,
  }

  //Zero-heap direct global sweep for hc=on on non-regional global views
  if (req.heuristicCulling && ctx.all_visible_selected && grid.is_non_cap_desc && !is_regional_bbox && !is_globe) {
    let apply_floor = Boolean(ctx.p_len > thresholds.maxLabels && thresholds.labelMinPop > 1)
    let scanned = 0
    let done = false
    let caps = grid.cap_indices
    for (let i = 0; i < caps.length && scanned < max_candidates; i++) {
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
      scanned++
      if (tryPlaceLabelCandidate(st, s_idx, true, st.pops[s_idx])) {
        done = true
        break
      }
    }
    if (!done) {
      for (let i = 0; i < slice.count && scanned < max_candidates; i++) {
        if (st.cap_arr[i] === 1)
          continue
        let pop = st.pops[i]
        if (pop < 0.01)
          continue
        if (apply_floor && pop < st.min_pop_floor)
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
    return sortPlacedLabelsAsc(st.placed_labels)
  }

  let can_use_grid = Boolean(grid.grid_indices.length > 0 && (ctx.all_visible_selected || ctx.sel_pos_gen !== null))
  let has_linear_ordered = Boolean((ctx.raw_selected_idxs && ctx.is_two_desc_runs) || (ctx.selected_idxs && ctx.is_pop_asc))
  let use_kway_heap = Boolean(
    can_use_grid && (
      !has_linear_ordered ||
      (!req.heuristicCulling && (is_regional_bbox || ctx.p_len > 1024))
    )
  )
  let use_flat_merc_fast = Boolean(merc_is_flat && ctx.is_unit_contrast && !use_dead_bits)

  if (use_kway_heap) {
    runLazyOcclusionHeap(st, ctx, is_regional_bbox, thresholds.maxLabels, zoom)
  } else if (ctx.is_pop_asc && ctx.selected_idxs) {
    let sel_idxs = ctx.selected_idxs
    let apply_floor = Boolean(req.heuristicCulling && ctx.p_len > thresholds.maxLabels && thresholds.labelMinPop > 1)
    let skip_caps = Boolean(req.showCapitals && ctx.selected_caps && ctx.selected_caps.length > 0)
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
        for (let i = 0; i < caps.length && scanned < max_candidates; i++) {
          let s_idx = caps[i]
          if (!is_globe) {
            let c_lat = st.coords[s_idx*2]
            let c_lon = st.coords[s_idx*2 + 1]
            if (c_lat < st.s || c_lat > st.n_bound)
              continue
            if (!st.lbl_wrap ? (c_lon < st.w || c_lon > st.east_bound) : (c_lon < st.w && c_lon > st.east_bound))
              continue
          }
          scanned++
          if (tryPlaceLabelCandidate(st, s_idx, true, st.pops[s_idx])) {
            done = true
            break
          }
        }
      }
      if (!done) {
        for (let i = ctx.p_len - 1; i >= 0 && scanned < max_candidates; i--) {
          let s_idx = sel_idxs[i]
          let is_c = st.cap_arr[s_idx] === 1
          if (skip_caps && is_c)
            continue
          let pop = st.pops[s_idx]
          if (apply_floor && !is_c && pop < st.min_pop_floor)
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
    let apply_floor = Boolean(req.heuristicCulling && ctx.p_len > thresholds.maxLabels && thresholds.labelMinPop > 1)
    if (use_flat_merc_fast) {
      let scanned_ref = { n: 0 }
      sweepFlatMercatorCandidates(st, raw_idxs, 0, ctx.p_len, 1, -1, false, apply_floor, scanned_ref)
    } else {
      let scanned = 0
      for (let i = 0; i < ctx.p_len && scanned < max_candidates; i++) {
        let s_idx = raw_idxs[i]
        let is_c = st.cap_arr[s_idx] === 1
        let pop = st.pops[s_idx]
        if (apply_floor && !is_c && pop < st.min_pop_floor)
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
        scanned++
        if (tryPlaceLabelCandidate(st, s_idx, is_c, pop))
          break
      }
    }
  } else if (ctx.selected_idxs) {
    let sel_idxs = ctx.selected_idxs
    let apply_floor = Boolean(req.heuristicCulling && ctx.p_len > thresholds.maxLabels && thresholds.labelMinPop > 1)
    let cap_cands: number[] = []
    let non_cands: number[] = []
    for (let i = ctx.p_len - 1; i >= 0; i--) {
      let s_idx = sel_idxs[i]
      let is_c = st.cap_arr[s_idx] === 1
      let pop = st.pops[s_idx]
      if (apply_floor && !is_c && pop < st.min_pop_floor)
        continue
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
    for (let i = 0; i < cap_cands.length && scanned < max_candidates; i++) {
      scanned++
      if (tryPlaceLabelCandidate(st, cap_cands[i], true, st.pops[cap_cands[i]])) {
        done = true
        break
      }
    }
    if (!done) {
      for (let i = 0; i < non_cands.length && scanned < max_candidates; i++) {
        scanned++
        if (tryPlaceLabelCandidate(st, non_cands[i], false, st.pops[non_cands[i]]))
          break
      }
    }
  }

  //Return statement
  return sortPlacedLabelsAsc(st.placed_labels)
}
