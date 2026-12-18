import type { SliceRenderCache } from './stadester_layout_accel.ts'
import { projectEqualEarthInline } from './stadester_layout_accel.ts'
import {
  hasColumnarOtherNames,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'
import type { ColumnarSpatialGrid } from './stadester_worker_columnar.ts'

export interface FlatL2Group {
  ee_box: Float32Array | null
  end: Int32Array
  globe_cxyz: Float32Array | null
  has_cap: Uint8Array
  indices: Uint32Array
  max_lat: Float32Array
  max_lon: Float32Array
  max_pop: Float32Array
  min_lat: Float32Array
  min_len: Uint8Array
  min_lon: Float32Array
  merc_y: Float64Array | null
  n2: number
  off: Int32Array
}

export interface FlatFineSubQuad {
  cell_lat0: number
  cell_lon0: number
  l1_ee_box: Float32Array | null
  l1_end: Int32Array
  l1_globe_cxyz: Float32Array | null
  l1_has_cap: Uint8Array
  l1_indices: Uint32Array
  l1_max_lat: Float32Array
  l1_max_lon: Float32Array
  l1_max_pop: Float32Array
  l1_max_sidx: Uint32Array
  l1_merc_y: Float64Array | null
  l1_min_lat: Float32Array
  l1_min_len: Uint8Array
  l1_min_lon: Float32Array
  l1_off: Int32Array
  l1_slot: Uint8Array
  l2_groups: Array<FlatL2Group | null>
  n1: number
}

let DEG_TO_RAD = Math.PI/180
let INV_PI = 1/Math.PI
let QUARTER_PI = Math.PI*0.25

//Module-scoped reusable scratch buffers for zero-GC lazy sub-quad partitioning
let ee_box_tmp = new Float64Array(8)
let sub_cnt = new Int32Array(16)
let sub_cur = new Int32Array(16)
let sub_map = new Int32Array(16)


/**
 * Computes normalised Mercator Y (`[0, 1]`) for a single latitude in degrees.
 *
 * @param {number} arg0_lat
 *
 * @returns {number}
 */
export function calcMercatorYFast (arg0_lat: number): number {
  let lat_c = Math.max(-85.051129, Math.min(85.051129, arg0_lat))
  return (1 - Math.log(Math.tan(QUARTER_PI + lat_c*DEG_TO_RAD*0.5))*INV_PI)*0.5
}


/**
 * Populates a 4-float Equal Earth box `[min_ex, max_ex, min_ey, max_ey]` into `arg4_out` at `arg5_off`.
 *
 * @returns {void}
 */
function writeEEBox4 (
  arg0_lon0: number,
  arg1_lat0: number,
  arg2_lon1: number,
  arg3_lat1: number,
  arg4_out: Float32Array,
  arg5_off: number
): void {
  projectEqualEarthInline(arg0_lon0, arg1_lat0, ee_box_tmp, 0)
  projectEqualEarthInline(arg2_lon1, arg1_lat0, ee_box_tmp, 2)
  projectEqualEarthInline(arg0_lon0, arg3_lat1, ee_box_tmp, 4)
  projectEqualEarthInline(arg2_lon1, arg3_lat1, ee_box_tmp, 6)
  let mn_x = ee_box_tmp[0]
  let mx_x = mn_x
  let mn_y = ee_box_tmp[1]
  let mx_y = mn_y
  for (let i = 2; i < 8; i += 2) {
    let x = ee_box_tmp[i]
    let y = ee_box_tmp[i + 1]
    if (x < mn_x)
      mn_x = x
    if (x > mx_x)
      mx_x = x
    if (y < mn_y)
      mn_y = y
    if (y > mx_y)
      mx_y = y
  }
  arg4_out[arg5_off] = mn_x
  arg4_out[arg5_off + 1] = mx_x
  arg4_out[arg5_off + 2] = mn_y
  arg4_out[arg5_off + 3] = mx_y
}


/**
 * Populates 4 unit-sphere corner vectors (12 floats) into `arg4_out` at `arg5_off`.
 *
 * @returns {void}
 */
function writeGlobeCorners12 (
  arg0_lon0: number,
  arg1_lat0: number,
  arg2_lon1: number,
  arg3_lat1: number,
  arg4_out: Float32Array,
  arg5_off: number
): void {
  let lam0 = arg0_lon0*DEG_TO_RAD
  let lam1 = arg2_lon1*DEG_TO_RAD
  let phi0 = arg1_lat0*DEG_TO_RAD
  let phi1 = arg3_lat1*DEG_TO_RAD
  let sl0 = Math.sin(lam0)
  let cl0 = Math.cos(lam0)
  let sl1 = Math.sin(lam1)
  let cl1 = Math.cos(lam1)
  let cp0 = Math.cos(phi0)
  let sp0 = Math.sin(phi0)
  let cp1 = Math.cos(phi1)
  let sp1 = Math.sin(phi1)

  arg4_out[arg5_off] = sl0*cp0
  arg4_out[arg5_off + 1] = -cl0*cp0
  arg4_out[arg5_off + 2] = sp0
  arg4_out[arg5_off + 3] = sl0*cp1
  arg4_out[arg5_off + 4] = -cl0*cp1
  arg4_out[arg5_off + 5] = sp1
  arg4_out[arg5_off + 6] = sl1*cp0
  arg4_out[arg5_off + 7] = -cl1*cp0
  arg4_out[arg5_off + 8] = sp0
  arg4_out[arg5_off + 9] = sl1*cp1
  arg4_out[arg5_off + 10] = -cl1*cp1
  arg4_out[arg5_off + 11] = sp1
}


/**
 * Computes a mathematically conservative lower bound on `short_name.length` directly from raw UTF-8 name bytes
 * without allocating JS strings.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {number} arg1_idx
 *
 * @returns {number}
 */
export function estimateConservativeMinLabelLen (
  arg0_slice: StadesterColumnarSlice,
  arg1_idx: number,
  arg2_prefer_least_diacritics: boolean = false
): number {
  //Convert from parameters
  let idx = arg1_idx
  let prefer_ld = arg2_prefer_least_diacritics
  let slice = arg0_slice

  //Guard clauses
  if (prefer_ld && hasColumnarOtherNames(slice, idx))
    return 1

  let name_buf = slice.name_buf
  let ns = slice.name_offsets[idx]
  let ne = slice.name_offsets[idx + 1]
  let byte_len = ne - ns
  if (byte_len <= 0)
    return 1

  let b0 = name_buf[ns]
  let b_last = name_buf[ne - 1]
  if (
    b0 <= 32 || b_last <= 32 ||
    b0 === 45 || b0 === 46 || b0 === 44 || b0 === 95 ||
    (byte_len === 1 && b0 === 48) ||
    (byte_len === 7 && b0 === 85 && name_buf[ns + 1] === 110 && name_buf[ns + 2] === 107) ||
    (byte_len === 10 && b0 === 83 && name_buf[ns + 1] === 101 && name_buf[ns + 2] === 116)
  ) {
    return 1
  }

  //Function body
  let chars = 0
  for (let i = ns; i < ne; i++) {
    let ch = name_buf[i]
    if (ch < 0x80) {
      if (ch === 59 || ch === 40 || ch === 91 || ch === 63)
        return 1
      chars++
    } else if ((ch & 0xC0) !== 0x80) {
      if (ch === 0xEF && i + 2 < ne && name_buf[i + 1] === 0xBF && name_buf[i + 2] === 0xBD)
        return 1
      if (ch === 0xC3 && i + 5 < ne && name_buf[i + 1] === 0xAF && name_buf[i + 2] === 0xC2 && name_buf[i + 3] === 0xBF && name_buf[i + 4] === 0xC2 && name_buf[i + 5] === 0xBD)
        return 1
      chars += (ch & 0xF8) === 0xF0 ? 2 : 1
    }
  }

  //Return statement
  return chars > 1 ? (chars < 255 ? chars : 255) : 1
}


/**
 * Lazily caches `[merc_y(max_lat), merc_y(min_lat)]` for fine cell `arg2_fid`.
 *
 * @returns {Float64Array}
 */
export function ensureFineCellMercY (
  arg0_cache: SliceRenderCache,
  arg1_grid: ColumnarSpatialGrid,
  arg2_fid: number
): Float64Array {
  let arr = arg0_cache.fine_merc_y
  if (!arr) {
    arr = new Float64Array(32400)
    arr.fill(NaN)
    arg0_cache.fine_merc_y = arr
  }
  let off = arg2_fid*2
  if (arr[off] === arr[off])
    return arr
  let lat0 = arg1_grid.fine_min_lat[arg2_fid]
  let lat1 = arg1_grid.fine_max_lat[arg2_fid]
  let y1 = calcMercatorYFast(lat1)
  arr[off] = y1
  arr[off + 1] = (lat0 === lat1) ? y1 : calcMercatorYFast(lat0)
  return arr
}


/**
 * Lazily caches Equal Earth `[min_ex, max_ex, min_ey, max_ey]` for fine cell `arg2_fid`.
 *
 * @returns {Float32Array}
 */
export function ensureFineCellEEBox (
  arg0_cache: SliceRenderCache,
  arg1_grid: ColumnarSpatialGrid,
  arg2_fid: number
): Float32Array {
  let arr = arg0_cache.fine_ee_box
  if (!arr) {
    arr = new Float32Array(64800)
    arr.fill(NaN)
    arg0_cache.fine_ee_box = arr
  }
  let off = arg2_fid*4
  if (arr[off] === arr[off])
    return arr
  writeEEBox4(
    arg1_grid.fine_min_lon[arg2_fid],
    arg1_grid.fine_min_lat[arg2_fid],
    arg1_grid.fine_max_lon[arg2_fid],
    arg1_grid.fine_max_lat[arg2_fid],
    arr,
    off
  )
  return arr
}


/**
 * Lazily caches 4 unit-sphere corner vectors (12 floats) for fine cell `arg2_fid`.
 *
 * @returns {Float32Array}
 */
export function ensureFineCellGlobeCorners (
  arg0_cache: SliceRenderCache,
  arg1_grid: ColumnarSpatialGrid,
  arg2_fid: number
): Float32Array {
  let arr = arg0_cache.fine_globe_cxyz
  if (!arr) {
    arr = new Float32Array(194400)
    arr.fill(NaN)
    arg0_cache.fine_globe_cxyz = arr
  }
  let off = arg2_fid*12
  if (arr[off] === arr[off])
    return arr
  writeGlobeCorners12(
    arg1_grid.fine_min_lon[arg2_fid],
    arg1_grid.fine_min_lat[arg2_fid],
    arg1_grid.fine_max_lon[arg2_fid],
    arg1_grid.fine_max_lat[arg2_fid],
    arr,
    off
  )
  return arr
}


/**
 * Lazily caches Mercator Y bounds for Level-1 (`0,5°`) sub-cells of `arg0_sub`.
 *
 * @returns {Float64Array}
 */
export function ensureSubQuadL1MercY (arg0_sub: FlatFineSubQuad): Float64Array {
  if (arg0_sub.l1_merc_y)
    return arg0_sub.l1_merc_y
  let m1 = new Float64Array(arg0_sub.n1*2)
  for (let i = 0; i < arg0_sub.n1; i++) {
    let y1 = calcMercatorYFast(arg0_sub.l1_max_lat[i])
    m1[i*2] = y1
    m1[i*2 + 1] = (arg0_sub.l1_min_lat[i] === arg0_sub.l1_max_lat[i]) ? y1 : calcMercatorYFast(arg0_sub.l1_min_lat[i])
  }
  arg0_sub.l1_merc_y = m1
  return m1
}


/**
 * Lazily caches Equal Earth boxes for Level-1 (`0,5°`) sub-cells of `arg0_sub`.
 *
 * @returns {Float32Array}
 */
export function ensureSubQuadL1EEBox (arg0_sub: FlatFineSubQuad): Float32Array {
  if (arg0_sub.l1_ee_box)
    return arg0_sub.l1_ee_box
  let b1 = new Float32Array(arg0_sub.n1*4)
  for (let i = 0; i < arg0_sub.n1; i++)
    writeEEBox4(arg0_sub.l1_min_lon[i], arg0_sub.l1_min_lat[i], arg0_sub.l1_max_lon[i], arg0_sub.l1_max_lat[i], b1, i*4)
  arg0_sub.l1_ee_box = b1
  return b1
}


/**
 * Lazily caches 4 unit-sphere corner vectors for Level-1 (`0,5°`) sub-cells of `arg0_sub`.
 *
 * @returns {Float32Array}
 */
export function ensureSubQuadL1GlobeCorners (arg0_sub: FlatFineSubQuad): Float32Array {
  if (arg0_sub.l1_globe_cxyz)
    return arg0_sub.l1_globe_cxyz
  let g1 = new Float32Array(arg0_sub.n1*12)
  for (let i = 0; i < arg0_sub.n1; i++)
    writeGlobeCorners12(arg0_sub.l1_min_lon[i], arg0_sub.l1_min_lat[i], arg0_sub.l1_max_lon[i], arg0_sub.l1_max_lat[i], g1, i*12)
  arg0_sub.l1_globe_cxyz = g1
  return g1
}


/**
 * Lazily caches Mercator Y bounds for Level-2 (`0,125°`) leaves of `arg0_grp`.
 *
 * @returns {Float64Array}
 */
export function ensureL2GroupMercY (arg0_grp: FlatL2Group): Float64Array {
  if (arg0_grp.merc_y)
    return arg0_grp.merc_y
  let m2 = new Float64Array(arg0_grp.n2*2)
  for (let i = 0; i < arg0_grp.n2; i++) {
    let y1 = calcMercatorYFast(arg0_grp.max_lat[i])
    m2[i*2] = y1
    m2[i*2 + 1] = (arg0_grp.min_lat[i] === arg0_grp.max_lat[i]) ? y1 : calcMercatorYFast(arg0_grp.min_lat[i])
  }
  arg0_grp.merc_y = m2
  return m2
}


/**
 * Lazily caches Equal Earth boxes for Level-2 (`0,125°`) leaves of `arg0_grp`.
 *
 * @returns {Float32Array}
 */
export function ensureL2GroupEEBox (arg0_grp: FlatL2Group): Float32Array {
  if (arg0_grp.ee_box)
    return arg0_grp.ee_box
  let b2 = new Float32Array(arg0_grp.n2*4)
  for (let i = 0; i < arg0_grp.n2; i++)
    writeEEBox4(arg0_grp.min_lon[i], arg0_grp.min_lat[i], arg0_grp.max_lon[i], arg0_grp.max_lat[i], b2, i*4)
  arg0_grp.ee_box = b2
  return b2
}


/**
 * Lazily caches 4 unit-sphere corner vectors for Level-2 (`0,125°`) leaves of `arg0_grp`.
 *
 * @returns {Float32Array}
 */
export function ensureL2GroupGlobeCorners (arg0_grp: FlatL2Group): Float32Array {
  if (arg0_grp.globe_cxyz)
    return arg0_grp.globe_cxyz
  let g2 = new Float32Array(arg0_grp.n2*12)
  for (let i = 0; i < arg0_grp.n2; i++)
    writeGlobeCorners12(arg0_grp.min_lon[i], arg0_grp.min_lat[i], arg0_grp.max_lon[i], arg0_grp.max_lat[i], g2, i*12)
  arg0_grp.globe_cxyz = g2
  return g2
}


/**
 * Lazily builds ONLY Level-1 (`0,5°`, <= 16 buckets) for fine cell `arg4_fid`, preserving exact
 * `(is_cap desc, pop desc, s_idx asc)` order in every `0,5°` bucket. Level-2 (`0,125°`) is deferred per `c1`.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {SliceRenderCache} arg1_cache
 * @param {ColumnarSpatialGrid} arg2_grid
 * @param {Uint8Array} arg3_cap_arr
 * @param {number} arg4_fid
 *
 * @returns {FlatFineSubQuad}
 */
export function getOrBuildFineSubQuad (
  arg0_slice: StadesterColumnarSlice,
  arg1_cache: SliceRenderCache,
  arg2_grid: ColumnarSpatialGrid,
  arg3_cap_arr: Uint8Array,
  arg4_fid: number
): FlatFineSubQuad {
  //Convert from parameters
  let cache = arg1_cache
  let cap_arr = arg3_cap_arr
  let fid = arg4_fid
  let grid = arg2_grid
  let slice = arg0_slice

  //Guard clauses
  if (cache.sub_quad_cap_ref !== cap_arr) {
    cache.sub_quad_by_fid.clear()
    cache.sub_quad_cap_ref = cap_arr
  }
  let cached = cache.sub_quad_by_fid.get(fid)
  if (cached)
    return cached

  //Declare local instance variables
  let cell_lat0 = -90 + Math.floor(fid/180)*2
  let cell_lon0 = -180 + (fid % 180)*2
  let fl = grid.fine_lens[fid]
  let fo = grid.fine_offs[fid]
  let g_coords = grid.grid_coords
  let g_pops = grid.grid_pops
  let gi = grid.grid_indices
  let prefer_ld = cache.display_opts_key === 'ld1'
  let short_len = cache.short_len

  //Function body
  sub_cnt.fill(0)
  for (let i = fo, end_i = fo + fl; i < end_i; i++) {
    let bx = Math.max(0, Math.min(3, Math.floor((g_coords[i*2 + 1] - cell_lon0)*2)))
    let by = Math.max(0, Math.min(3, Math.floor((g_coords[i*2] - cell_lat0)*2)))
    sub_cnt[(by << 2) | bx]++
  }

  let n1 = 0
  let run = 0
  for (let i = 0; i < 16; i++) {
    let cnt = sub_cnt[i]
    if (cnt > 0) {
      sub_map[i] = n1++
      sub_cur[i] = run
      run += cnt
    } else {
      sub_map[i] = -1
    }
  }

  let l1_end = new Int32Array(n1)
  let l1_has_cap = new Uint8Array(n1)
  let l1_indices = new Uint32Array(fl)
  let l1_max_lat = new Float32Array(n1)
  let l1_max_lon = new Float32Array(n1)
  let l1_max_pop = new Float32Array(n1)
  let l1_max_sidx = new Uint32Array(n1)
  let l1_min_lat = new Float32Array(n1)
  let l1_min_len = new Uint8Array(n1)
  let l1_min_lon = new Float32Array(n1)
  let l1_off = new Int32Array(n1)
  let l1_slot = new Uint8Array(n1)

  for (let i = 0; i < 16; i++) {
    let c1 = sub_map[i]
    if (c1 === -1)
      continue
    l1_off[c1] = sub_cur[i]
    l1_end[c1] = sub_cur[i] + sub_cnt[i]
    l1_min_lat[c1] = Infinity
    l1_max_lat[c1] = -Infinity
    l1_min_lon[c1] = Infinity
    l1_max_lon[c1] = -Infinity
    l1_min_len[c1] = 255
    l1_slot[c1] = i
  }

  for (let i = fo, end_i = fo + fl; i < end_i; i++) {
    let s_idx = gi[i]
    let lat = g_coords[i*2]
    let lon = g_coords[i*2 + 1]
    let bx = Math.max(0, Math.min(3, Math.floor((lon - cell_lon0)*2)))
    let by = Math.max(0, Math.min(3, Math.floor((lat - cell_lat0)*2)))
    let b1 = (by << 2) | bx
    let c1 = sub_map[b1]
    l1_indices[sub_cur[b1]++] = s_idx
    if (lat < l1_min_lat[c1])
      l1_min_lat[c1] = lat
    if (lat > l1_max_lat[c1])
      l1_max_lat[c1] = lat
    if (lon < l1_min_lon[c1])
      l1_min_lon[c1] = lon
    if (lon > l1_max_lon[c1])
      l1_max_lon[c1] = lon
    if (cap_arr[s_idx] === 1)
      l1_has_cap[c1] = 1
    let p = g_pops[i]
    if (p > l1_max_pop[c1])
      l1_max_pop[c1] = p
    if (s_idx > l1_max_sidx[c1])
      l1_max_sidx[c1] = s_idx
    if (l1_min_len[c1] > 1) {
      let sl_v = short_len ? short_len[s_idx] : 0
      let eff_l = (sl_v > 0 && sl_v < 254) ? sl_v : estimateConservativeMinLabelLen(slice, s_idx, prefer_ld)
      if (eff_l < l1_min_len[c1])
        l1_min_len[c1] = eff_l
    }
  }

  let l2_groups: Array<FlatL2Group | null> = new Array(n1)
  for (let i = 0; i < n1; i++)
    l2_groups[i] = null

  let out: FlatFineSubQuad = {
    cell_lat0,
    cell_lon0,
    l1_ee_box: null,
    l1_end,
    l1_globe_cxyz: null,
    l1_has_cap,
    l1_indices,
    l1_max_lat,
    l1_max_lon,
    l1_max_pop,
    l1_max_sidx,
    l1_merc_y: null,
    l1_min_lat,
    l1_min_len,
    l1_min_lon,
    l1_off,
    l1_slot,
    l2_groups,
    n1,
  }
  cache.sub_quad_by_fid.set(fid, out)

  //Return statement
  return out
}


/**
 * Lazily builds Level-2 (`0,125°`, <= 16 leaves) for a SINGLE dense `0,5°` sub-cell `arg3_c1`
 * ONLY when that sub-cell surfaces to the top of the occlusion heap and rejects repeatedly.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {FlatFineSubQuad} arg1_sub
 * @param {Uint8Array} arg2_cap_arr
 * @param {number} arg3_c1
 *
 * @returns {FlatL2Group}
 */
export function getOrBuildSubQuadL2 (
  arg0_slice: StadesterColumnarSlice,
  arg1_sub: FlatFineSubQuad,
  arg2_cap_arr: Uint8Array,
  arg3_c1: number,
  arg4_cache?: SliceRenderCache
): FlatL2Group {
  //Convert from parameters
  let c1 = arg3_c1
  let cache = arg4_cache
  let cap_arr = arg2_cap_arr
  let slice = arg0_slice
  let sub = arg1_sub

  //Guard clauses
  let cached = sub.l2_groups[c1]
  if (cached)
    return cached

  //Declare local instance variables
  let b1 = sub.l1_slot[c1]
  let coords = slice.coords
  let end = sub.l1_end[c1]
  let off = sub.l1_off[c1]
  let len = end - off
  let pops = slice.pops
  let src = sub.l1_indices
  let sub_lat0 = sub.cell_lat0 + (b1 >>> 2)*0.5
  let sub_lon0 = sub.cell_lon0 + (b1 & 3)*0.5

  //Function body
  sub_cnt.fill(0)
  for (let i = off; i < end; i++) {
    let s_idx = src[i]
    let bx2 = Math.max(0, Math.min(3, Math.floor((coords[s_idx*2 + 1] - sub_lon0)*8)))
    let by2 = Math.max(0, Math.min(3, Math.floor((coords[s_idx*2] - sub_lat0)*8)))
    sub_cnt[(by2 << 2) | bx2]++
  }

  let n2 = 0
  let run = 0
  for (let i = 0; i < 16; i++) {
    let cnt = sub_cnt[i]
    if (cnt > 0) {
      sub_map[i] = n2++
      sub_cur[i] = run
      run += cnt
    } else {
      sub_map[i] = -1
    }
  }

  let end_arr = new Int32Array(n2)
  let has_cap = new Uint8Array(n2)
  let indices = new Uint32Array(len)
  let max_lat = new Float32Array(n2)
  let max_lon = new Float32Array(n2)
  let max_pop = new Float32Array(n2)
  let min_lat = new Float32Array(n2)
  let min_len = new Uint8Array(n2)
  let min_lon = new Float32Array(n2)
  let off_arr = new Int32Array(n2)

  for (let i = 0; i < 16; i++) {
    let c2 = sub_map[i]
    if (c2 === -1)
      continue
    off_arr[c2] = sub_cur[i]
    end_arr[c2] = sub_cur[i] + sub_cnt[i]
    min_lat[c2] = Infinity
    max_lat[c2] = -Infinity
    min_lon[c2] = Infinity
    max_lon[c2] = -Infinity
    min_len[c2] = 255
  }

  let prefer_ld = Boolean(cache && cache.display_opts_key === 'ld1')
  let short_len = cache ? cache.short_len : null
  for (let i = off; i < end; i++) {
    let s_idx = src[i]
    let lat = coords[s_idx*2]
    let lon = coords[s_idx*2 + 1]
    let bx2 = Math.max(0, Math.min(3, Math.floor((lon - sub_lon0)*8)))
    let by2 = Math.max(0, Math.min(3, Math.floor((lat - sub_lat0)*8)))
    let b2 = (by2 << 2) | bx2
    let c2 = sub_map[b2]
    indices[sub_cur[b2]++] = s_idx
    if (lat < min_lat[c2])
      min_lat[c2] = lat
    if (lat > max_lat[c2])
      max_lat[c2] = lat
    if (lon < min_lon[c2])
      min_lon[c2] = lon
    if (lon > max_lon[c2])
      max_lon[c2] = lon
    if (cap_arr[s_idx] === 1)
      has_cap[c2] = 1
    let p = pops[s_idx]
    if (p > max_pop[c2])
      max_pop[c2] = p
    if (min_len[c2] > 1) {
      let sl_v = short_len ? short_len[s_idx] : 0
      let eff_l = (sl_v > 0 && sl_v < 254) ? sl_v : estimateConservativeMinLabelLen(slice, s_idx, prefer_ld)
      if (eff_l < min_len[c2])
        min_len[c2] = eff_l
    }
  }

  let grp: FlatL2Group = {
    ee_box: null,
    end: end_arr,
    globe_cxyz: null,
    has_cap,
    indices,
    max_lat,
    max_lon,
    max_pop,
    merc_y: null,
    min_lat,
    min_len,
    min_lon,
    n2,
    off: off_arr,
  }
  sub.l2_groups[c1] = grp

  //Return statement
  return grp
}
