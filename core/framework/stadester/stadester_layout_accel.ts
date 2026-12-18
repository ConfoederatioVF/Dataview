import type { SliceMacroGrid } from './stadester_macro_grid.ts'
import type { FlatFineSubQuad } from './stadester_subquad.ts'
import type { ColumnarSpatialGrid } from './stadester_worker_columnar.ts'
import type { StadesterDisplayOptions } from '../geopng/types.ts'
import { EQUAL_EARTH_SCALE } from '../geopng/equal_earth.ts'
import { pickBestCityDisplayName } from './stadester_utils.ts'
import {
  decodeColumnarUtf8String,
  getColumnarOtherNames,
  hasColumnarOtherNames,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'

export interface CachedLabelMeta {
  country: string | undefined
  full_name: string
  key: string
  key_short_hash: number
  other_names?: string[]
  pos_geo: [number, number, number]
  raw_coords: [number, number]
  short_name: string
}

export interface SliceHotArrays {
  f32: Float32Array
  f64: Float64Array
  u32: Uint32Array
}

export interface SliceRenderCache {
  display_opts_key: string
  ee_xy: Float32Array | null
  fine_ee_box: Float32Array | null
  fine_globe_cxyz: Float32Array | null
  fine_merc_y: Float64Array | null
  globe_xyz: Float32Array | null
  hot_cap_dirty: boolean
  hot_cap_ref: Uint8Array | null
  hot_f32: Float32Array | null
  hot_f64: Float64Array | null
  hot_label_dirty: boolean
  hot_u32: Uint32Array | null
  label_meta: Map<number, CachedLabelMeta>
  macro_grid: SliceMacroGrid | null
  merc_y: Float64Array | null
  n: number
  short_len: Uint8Array | null
  short_len_populated: boolean
  spatial_grid: ColumnarSpatialGrid | null
  spatial_grid_cap_ref: Uint8Array | null
  sub_quad_by_fid: Map<number, FlatFineSubQuad>
  sub_quad_cap_ref: Uint8Array | null
}

//Equal Earth constants (matching core/framework/geopng/equal_earth.ts bit-for-bit)
let DEG_TO_RAD = Math.PI/180
let EE_A1 = 1.340264
let EE_A2 = -0.081106
let EE_A3 = 0.000893
let EE_A4 = 0.003796
let EE_M = Math.sqrt(3)/2
let HALF_PI = Math.PI*0.5
let INV_PI = 1/Math.PI
let QUARTER_PI = Math.PI*0.25

let slice_render_cache_map = new WeakMap<StadesterColumnarSlice, SliceRenderCache>()

//Module-scoped reusable k-way spatial cell max-heap for label placement
let lheap_cap = new Uint8Array(16384)
let lheap_fid = new Int32Array(16384)
let lheap_pop = new Float32Array(16384)
let lheap_pos = new Int32Array(16384)
let lheap_sidx = new Int32Array(16384)

//Module-scoped reusable 1-pass MSB bucket + 3-pass fallback radix sort buffers
let CIURA_GAPS = [701, 301, 132, 57, 23, 10, 4, 1]
let msb_cnt = new Uint32Array(8192)
let msb_off = new Uint32Array(8192)
let msb_keys = new Uint32Array(0)
let r10_c0 = new Uint32Array(1024)
let r10_c1 = new Uint32Array(1024)
let r10_tmp = new Uint32Array(0)
let sidx_b_cnt = new Uint32Array(2048)
let sidx_b_off = new Uint32Array(2048)
let bleed_b_cnt = new Uint32Array(2048)


/**
 * In-place ascending Ciura-gap Shell sort for a small/medium `Uint32Array` range `[arg1_lo..arg2_hi)`.
 *
 * @returns {void}
 */
function shellSortU32Asc (arg0_arr: Uint32Array, arg1_lo: number, arg2_hi: number): void {
  let len = arg2_hi - arg1_lo
  if (len <= 1)
    return
  if (len <= 16) {
    for (let i = arg1_lo + 1; i < arg2_hi; i++) {
      let v = arg0_arr[i]
      let j = i - 1
      for (; j >= arg1_lo && arg0_arr[j] > v; j--)
        arg0_arr[j + 1] = arg0_arr[j]
      arg0_arr[j + 1] = v
    }
    return
  }
  for (let g = 0; g < CIURA_GAPS.length; g++) {
    let gap = CIURA_GAPS[g]
    if (gap >= len)
      continue
    for (let i = arg1_lo + gap; i < arg2_hi; i++) {
      let v = arg0_arr[i]
      let j = i
      for (; j >= arg1_lo + gap && arg0_arr[j - gap] > v; j -= gap)
        arg0_arr[j] = arg0_arr[j - gap]
      arg0_arr[j] = v
    }
  }
}


/**
 * In-place descending Ciura-gap Shell sort for a small/medium `Uint32Array` range `[arg1_lo..arg2_hi)`.
 *
 * @returns {void}
 */
function shellSortU32Desc (arg0_arr: Uint32Array, arg1_lo: number, arg2_hi: number): void {
  let len = arg2_hi - arg1_lo
  if (len <= 1)
    return
  if (len <= 16) {
    for (let i = arg1_lo + 1; i < arg2_hi; i++) {
      let v = arg0_arr[i]
      let j = i - 1
      for (; j >= arg1_lo && arg0_arr[j] < v; j--)
        arg0_arr[j + 1] = arg0_arr[j]
      arg0_arr[j + 1] = v
    }
    return
  }
  for (let g = 0; g < CIURA_GAPS.length; g++) {
    let gap = CIURA_GAPS[g]
    if (gap >= len)
      continue
    for (let i = arg1_lo + gap; i < arg2_hi; i++) {
      let v = arg0_arr[i]
      let j = i
      for (; j >= arg1_lo + gap && arg0_arr[j - gap] < v; j -= gap)
        arg0_arr[j] = arg0_arr[j - gap]
      arg0_arr[j] = v
    }
  }
}
let radix_c0 = new Uint32Array(2048)
let radix_c1 = new Uint32Array(2048)
let radix_c2 = new Uint32Array(1024)
let radix_keys = new Uint32Array(0)
let radix_keys2 = new Uint32Array(0)
let radix_tmp = new Uint32Array(0)
let sub_c0 = new Uint32Array(256)
let sub_c1 = new Uint32Array(256)
let sub_ti = new Uint32Array(0)
let sub_tk = new Uint32Array(0)

//Lazy unit-sphere centre vectors for 36x18 macro cells and 180x90 fine cells (Globe horizon pruning)
let fine_cell_unit_xyz: Float32Array | null = null
let macro_cell_unit_xyz: Float32Array | null = null

//Module-scoped reusable generation-stamped slice->selection index map (replaces O(N) fill(-1) per frame)
let sel_pos_cur_gen = 1
let sel_pos_gen = new Uint32Array(0)
let sel_pos_val = new Int32Array(0)


/**
 * Ensures reusable k-way label heap scratch arrays hold at least `arg0_cap` entries.
 *
 * @param {number} arg0_cap
 *
 * @returns {{ cap: Uint8Array; fid: Int32Array; pop: Float32Array; pos: Int32Array; sidx: Int32Array }}
 */
export function acquireLabelHeapBuffers (arg0_cap: number): {
  cap: Uint8Array
  fid: Int32Array
  pop: Float32Array
  pos: Int32Array
  sidx: Int32Array
} {
  //Convert from parameters
  let cap = arg0_cap

  //Function body
  if (lheap_fid.length < cap) {
    let next_sz = Math.max(cap, lheap_fid.length*2)
    let n_cap = new Uint8Array(next_sz)
    let n_fid = new Int32Array(next_sz)
    let n_pop = new Float32Array(next_sz)
    let n_pos = new Int32Array(next_sz)
    let n_sidx = new Int32Array(next_sz)
    n_cap.set(lheap_cap)
    n_fid.set(lheap_fid)
    n_pop.set(lheap_pop)
    n_pos.set(lheap_pos)
    n_sidx.set(lheap_sidx)
    lheap_cap = n_cap
    lheap_fid = n_fid
    lheap_pop = n_pop
    lheap_pos = n_pos
    lheap_sidx = n_sidx
  }

  //Return statement
  return {
    cap: lheap_cap,
    fid: lheap_fid,
    pop: lheap_pop,
    pos: lheap_pos,
    sidx: lheap_sidx,
  }
}


/**
 * Acquires an O(1) generation-stamped `slice_idx -> selected_pos` table without per-frame `.fill(-1)`.
 *
 * @param {number} arg0_slice_count
 *
 * @returns {{ gen: number; gen_arr: Uint32Array; val_arr: Int32Array }}
 */
export function acquireSelPosStamp (
  arg0_slice_count: number
): { gen: number; gen_arr: Uint32Array; val_arr: Int32Array } {
  //Convert from parameters
  let n = arg0_slice_count

  //Function body
  if (sel_pos_gen.length < n) {
    sel_pos_gen = new Uint32Array(n)
    sel_pos_val = new Int32Array(n)
    sel_pos_cur_gen = 1
  } else {
    sel_pos_cur_gen++
    if (sel_pos_cur_gen >= 0xFFFFFFFE) {
      sel_pos_gen.fill(0)
      sel_pos_cur_gen = 1
    }
  }

  //Return statement
  return {
    gen: sel_pos_cur_gen,
    gen_arr: sel_pos_gen,
    val_arr: sel_pos_val,
  }
}


/**
 * Computes Equal Earth `[px, py]` directly into `arg0_cache.ee_xy` at `arg2_idx` with zero array allocations.
 *
 * @param {SliceRenderCache} arg0_cache
 * @param {Float32Array} arg1_coords
 * @param {number} arg2_idx
 *
 * @returns {Float32Array}
 */
export function ensureCachedEqualEarthXY (
  arg0_cache: SliceRenderCache,
  arg1_coords: Float32Array,
  arg2_idx: number
): Float32Array {
  //Convert from parameters
  let cache = arg0_cache
  let coords = arg1_coords
  let idx = arg2_idx

  //Function body
  let arr = cache.ee_xy
  if (!arr) {
    arr = new Float32Array(cache.n*2)
    arr.fill(NaN)
    cache.ee_xy = arr
  }
  let off = idx*2
  let ex = arr[off]
  if (ex === ex)
    return arr

  let lat = coords[off]
  let lon = coords[off + 1]
  let c_lon = Math.max(-180, Math.min(180, lon))
  let c_lat = Math.max(-90, Math.min(90, lat))
  let lambda = c_lon*DEG_TO_RAD
  let phi = Math.max(-HALF_PI, Math.min(HALF_PI, c_lat*DEG_TO_RAD))
  let m_sin = Math.max(-1, Math.min(1, EE_M*Math.sin(phi)))
  let l = Math.asin(m_sin)
  let l2 = l*l
  let l6 = l2*l2*l2
  let denom = EE_M*(EE_A1 + 3*EE_A2*l2 + l6*(7*EE_A3 + 9*EE_A4*l2))
  arr[off] = ((lambda*Math.cos(l))/denom)*EQUAL_EARTH_SCALE
  arr[off + 1] = (l*(EE_A1 + EE_A2*l2 + l6*(EE_A3 + EE_A4*l2)))*EQUAL_EARTH_SCALE

  //Return statement
  return arr
}


/**
 * Lazily computes and caches unit-sphere 3D coordinates `(ux, uy, uz)` matching Deck.gl `GlobeViewport.projectPosition`
 * divided by `GLOBE_RADIUS = 256` into `arg0_cache.globe_xyz` at `[idx*3 .. idx*3 + 2]`.
 *
 * @param {SliceRenderCache} arg0_cache
 * @param {Float32Array} arg1_coords
 * @param {number} arg2_idx
 *
 * @returns {Float32Array}
 */
export function ensureCachedGlobeXYZ (
  arg0_cache: SliceRenderCache,
  arg1_coords: Float32Array,
  arg2_idx: number
): Float32Array {
  //Convert from parameters
  let cache = arg0_cache
  let coords = arg1_coords
  let idx = arg2_idx

  //Function body
  let arr = cache.globe_xyz
  if (!arr) {
    arr = new Float32Array(cache.n*3)
    arr.fill(NaN)
    cache.globe_xyz = arr
  }
  let off3 = idx*3
  let ux = arr[off3]
  if (ux === ux)
    return arr

  let lat = coords[idx*2]
  let lon = coords[idx*2 + 1]
  let lambda = lon*DEG_TO_RAD
  let phi = lat*DEG_TO_RAD
  let cos_phi = Math.cos(phi)
  arr[off3] = Math.sin(lambda)*cos_phi
  arr[off3 + 1] = -Math.cos(lambda)*cos_phi
  arr[off3 + 2] = Math.sin(phi)

  //Return statement
  return arr
}


/**
 * Lazily resolves and caches display label strings (`full_name`, `short_name`, `key`, `other_names`)
 * for slice index `arg2_idx`, eliminating repeated UTF-8 decoding and regex cleaning across pan/zoom frames.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {SliceRenderCache} arg1_cache
 * @param {number} arg2_idx
 * @param {StadesterDisplayOptions} [arg3_display_opts]
 *
 * @returns {CachedLabelMeta}
 */
export function getCachedLabelMeta (
  arg0_slice: StadesterColumnarSlice,
  arg1_cache: SliceRenderCache,
  arg2_idx: number,
  arg3_display_opts?: StadesterDisplayOptions
): CachedLabelMeta {
  //Convert from parameters
  let cache = arg1_cache
  let display_opts = arg3_display_opts
  let idx = arg2_idx
  let slice = arg0_slice

  //Guard clauses
  let hit = cache.label_meta.get(idx)
  if (hit)
    return hit

  //Function body
  let prefer_least_diacritics = Boolean(display_opts?.prefer_least_diacritics)
  let full_name = decodeColumnarUtf8String(slice.name_buf, slice.name_offsets, idx)
  let sl_cached = cache.short_len ? cache.short_len[idx] : 0
  let other_list: string[] | undefined = undefined
  let short_name: string
  if (sl_cached > 0 && sl_cached < 254) {
    short_name = full_name
  } else {
    other_list = prefer_least_diacritics ? getColumnarOtherNames(slice, idx) : undefined
    let is_clean_direct = Boolean(
      (!prefer_least_diacritics || !other_list) &&
      full_name.length > 0 &&
      full_name.charCodeAt(0) > 32 &&
      full_name.charCodeAt(full_name.length - 1) > 32 &&
      full_name !== '0' &&
      full_name !== 'Unknown' &&
      full_name !== 'Settlement' &&
      !full_name.includes(';') &&
      !full_name.includes('(') &&
      !full_name.includes('[') &&
      !full_name.includes('?') &&
      !full_name.includes('\uFFFD') &&
      !full_name.includes('\u00EF\u00BF\u00BD') &&
      !full_name.startsWith('-') &&
      !full_name.startsWith('.') &&
      !full_name.startsWith(',') &&
      !full_name.startsWith('_')
    )
    if (is_clean_direct) {
      short_name = full_name
    } else if (!prefer_least_diacritics) {
      let direct_attempt = pickBestCityDisplayName(full_name, undefined, display_opts)
      let direct_clean = Boolean(
        direct_attempt &&
        direct_attempt.trim().length > 0 &&
        !direct_attempt.includes('?') &&
        !direct_attempt.includes('\uFFFD') &&
        !direct_attempt.includes('\u00EF\u00BF\u00BD')
      )
      short_name = direct_clean
        ? direct_attempt
        : pickBestCityDisplayName(full_name, getColumnarOtherNames(slice, idx), display_opts)
    } else {
      short_name = pickBestCityDisplayName(full_name, other_list ?? getColumnarOtherNames(slice, idx), display_opts)
    }
  }

  let clean_short = (short_name && short_name.trim().length > 0) ? short_name : ''
  let cid = slice.country_ids[idx]
  let c_lat = slice.coords[idx*2]
  let c_lon = slice.coords[idx*2 + 1]
  let key_str = decodeColumnarUtf8String(slice.key_buf, slice.key_offsets, idx)
  let kh = 2166136261 >>> 0
  for (let c = 0; c < key_str.length; c++) {
    kh ^= key_str.charCodeAt(c)
    kh = Math.imul(kh, 16777619)
  }
  kh ^= 1
  kh = Math.imul(kh, 16777619)
  for (let c = 0; c < clean_short.length; c++) {
    kh ^= clean_short.charCodeAt(c)
    kh = Math.imul(kh, 16777619)
  }
  let meta: CachedLabelMeta = {
    country: (cid !== 65535 && cid < slice.country_dict.length) ? slice.country_dict[cid] : undefined,
    full_name,
    key: key_str,
    key_short_hash: kh >>> 0,
    other_names: other_list,
    pos_geo: [c_lon, c_lat, 0],
    raw_coords: [c_lon, c_lat],
    short_name: clean_short,
  }
  cache.label_meta.set(idx, meta)
  if (cache.short_len)
    cache.short_len[idx] = clean_short.length === 0 ? 255 : (clean_short.length < 254 ? clean_short.length : 254)
  if (cache.hot_f32) {
    let o8 = idx*8
    let fs = cache.hot_f32[o8 + 5]*2 - 4
    cache.hot_f32[o8 + 4] = clean_short.length === 0 ? 0 : clean_short.length*(fs*0.58) + 12
  }

  //Return statement
  return meta
}


/**
 * Returns the exact UTF-16 `short_name.length` for slice index `arg2_idx` (`0` if empty),
 * caching into a flat `Uint8Array` directly from raw UTF-8 bytes for clean names without string allocation.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {SliceRenderCache} arg1_cache
 * @param {number} arg2_idx
 * @param {StadesterDisplayOptions} [arg3_display_opts]
 *
 * @returns {number}
 */
export function getCachedShortNameLen (
  arg0_slice: StadesterColumnarSlice,
  arg1_cache: SliceRenderCache,
  arg2_idx: number,
  arg3_display_opts?: StadesterDisplayOptions
): number {
  //Convert from parameters
  let cache = arg1_cache
  let display_opts = arg3_display_opts
  let idx = arg2_idx
  let slice = arg0_slice

  //Function body
  let sl = cache.short_len
  if (!sl) {
    sl = new Uint8Array(cache.n)
    cache.short_len = sl
  }
  let cached = sl[idx]
  if (cached > 0) {
    if (cached === 255)
      return 0
    if (cached < 254)
      return cached
    return getCachedLabelMeta(slice, cache, idx, display_opts).short_name.length
  }

  let prefer_ld = Boolean(display_opts?.prefer_least_diacritics)
  let name_buf = slice.name_buf
  let ns = slice.name_offsets[idx]
  let ne = slice.name_offsets[idx + 1]
  let byte_len = ne - ns
  if (byte_len > 0 && (!prefer_ld || !hasColumnarOtherNames(slice, idx))) {
    let b0 = name_buf[ns]
    let b_last = name_buf[ne - 1]
    let maybe_clean = Boolean(
      b0 > 32 && b_last > 32 &&
      b0 !== 45 && b0 !== 46 && b0 !== 44 && b0 !== 95 &&
      !(byte_len === 1 && b0 === 48) &&
      !(byte_len === 7 && b0 === 85 && name_buf[ns + 1] === 110 && name_buf[ns + 2] === 107) &&
      !(byte_len === 10 && b0 === 83 && name_buf[ns + 1] === 101 && name_buf[ns + 2] === 116)
    )
    if (maybe_clean) {
      let u16_len = 0
      let clean = true
      for (let i = ns; i < ne; i++) {
        let ch = name_buf[i]
        if (ch < 0x80) {
          if (ch === 59 || ch === 40 || ch === 91 || ch === 63) {
            clean = false
            break
          }
          u16_len++
        } else if ((ch & 0xC0) !== 0x80) {
          if (ch === 0xEF && i + 2 < ne && name_buf[i + 1] === 0xBF && name_buf[i + 2] === 0xBD) {
            clean = false
            break
          }
          if (ch === 0xC3 && i + 5 < ne && name_buf[i + 1] === 0xAF && name_buf[i + 2] === 0xC2 && name_buf[i + 3] === 0xBF && name_buf[i + 4] === 0xC2 && name_buf[i + 5] === 0xBD) {
            clean = false
            break
          }
          u16_len += (ch & 0xF8) === 0xF0 ? 2 : 1
        }
      }
      if (clean && u16_len > 0) {
        sl[idx] = u16_len < 254 ? u16_len : 254
        if (cache.hot_f32) {
          let o8 = idx*8
          let fs = cache.hot_f32[o8 + 5]*2 - 4
          cache.hot_f32[o8 + 4] = u16_len*(fs*0.58) + 12
        }
        return u16_len
      }
    }
  }

  let meta = getCachedLabelMeta(slice, cache, idx, display_opts)
  let len = meta.short_name.length
  sl[idx] = len === 0 ? 255 : (len < 254 ? len : 254)

  //Return statement
  return len
}


/**
 * Lazily computes and caches normalised Web Mercator Y (`[0, 1]`) for slice index `arg2_idx`.
 *
 * @param {SliceRenderCache} arg0_cache
 * @param {Float32Array} arg1_coords
 * @param {number} arg2_idx
 *
 * @returns {number}
 */
export function getCachedMercatorY (
  arg0_cache: SliceRenderCache,
  arg1_coords: Float32Array,
  arg2_idx: number
): number {
  //Convert from parameters
  let cache = arg0_cache
  let coords = arg1_coords
  let idx = arg2_idx

  //Function body
  let arr = cache.merc_y
  if (!arr) {
    arr = new Float64Array(cache.n)
    arr.fill(NaN)
    cache.merc_y = arr
  }
  let v = arr[idx]
  if (v === v)
    return v

  let lat = coords[idx*2]
  let lat_c = Math.max(-85.051129, Math.min(85.051129, lat))
  let y = (1 - Math.log(Math.tan(QUARTER_PI + lat_c*DEG_TO_RAD*0.5))*INV_PI)*0.5
  arr[idx] = y

  //Return statement
  return y
}


/**
 * Returns precomputed unit-sphere centre vectors for all 648 `10°x10°` macro cells and 16,200 `2°x2°` fine cells
 * for conservative Globe back-hemisphere cell pruning.
 *
 * @returns {{ fine_xyz: Float32Array; macro_xyz: Float32Array }}
 */
export function getGlobeGridCellCentres (): { fine_xyz: Float32Array; macro_xyz: Float32Array } {
  if (!macro_cell_unit_xyz || !fine_cell_unit_xyz) {
    let m_xyz = new Float32Array(36*18*3)
    for (let y = 0; y < 18; y++) {
      let phi = (-85 + y*10)*DEG_TO_RAD
      let cos_phi = Math.cos(phi)
      let sin_phi = Math.sin(phi)
      for (let x = 0; x < 36; x++) {
        let lambda = (-175 + x*10)*DEG_TO_RAD
        let off = (y*36 + x)*3
        m_xyz[off] = Math.sin(lambda)*cos_phi
        m_xyz[off + 1] = -Math.cos(lambda)*cos_phi
        m_xyz[off + 2] = sin_phi
      }
    }

    let f_xyz = new Float32Array(180*90*3)
    for (let y = 0; y < 90; y++) {
      let phi = (-89 + y*2)*DEG_TO_RAD
      let cos_phi = Math.cos(phi)
      let sin_phi = Math.sin(phi)
      for (let x = 0; x < 180; x++) {
        let lambda = (-179 + x*2)*DEG_TO_RAD
        let off = (y*180 + x)*3
        f_xyz[off] = Math.sin(lambda)*cos_phi
        f_xyz[off + 1] = -Math.cos(lambda)*cos_phi
        f_xyz[off + 2] = sin_phi
      }
    }

    macro_cell_unit_xyz = m_xyz
    fine_cell_unit_xyz = f_xyz
  }

  //Return statement
  return {
    fine_xyz: fine_cell_unit_xyz,
    macro_xyz: macro_cell_unit_xyz,
  }
}


/**
 * Returns the cached `ColumnarSpatialGrid` for `(arg0_slice, arg1_is_cap)` if previously registered.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {Uint8Array} arg1_is_cap
 *
 * @returns {ColumnarSpatialGrid | null}
 */
export function getRegisteredSliceSpatialGrid (
  arg0_slice: StadesterColumnarSlice,
  arg1_is_cap: Uint8Array
): ColumnarSpatialGrid | null {
  //Convert from parameters
  let is_cap = arg1_is_cap
  let slice = arg0_slice

  //Function body
  let cached = slice_render_cache_map.get(slice)
  if (!cached || cached.n !== slice.count || cached.spatial_grid_cap_ref !== is_cap)
    return null

  //Return statement
  return cached.spatial_grid
}


/**
 * Returns (or lazily creates) the per-slice projection, sub-quad & label metadata cache.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {StadesterDisplayOptions} [arg1_display_opts]
 *
 * @returns {SliceRenderCache}
 */
export function getSliceRenderCache (
  arg0_slice: StadesterColumnarSlice,
  arg1_display_opts?: StadesterDisplayOptions
): SliceRenderCache {
  //Convert from parameters
  let display_opts = arg1_display_opts
  let slice = arg0_slice

  //Declare local instance variables
  let cached = slice_render_cache_map.get(slice)
  let opts_key = display_opts?.prefer_least_diacritics ? 'ld1' : 'ld0'

  //Function body
  if (!cached || cached.n !== slice.count) {
    cached = {
      display_opts_key: opts_key,
      ee_xy: null,
      fine_ee_box: null,
      fine_globe_cxyz: null,
      fine_merc_y: null,
      globe_xyz: null,
      hot_cap_dirty: true,
      hot_cap_ref: null,
      hot_f32: null,
      hot_f64: null,
      hot_label_dirty: true,
      hot_u32: null,
      label_meta: new Map(),
      macro_grid: null,
      merc_y: null,
      n: slice.count,
      short_len: null,
      short_len_populated: false,
      spatial_grid: null,
      spatial_grid_cap_ref: null,
      sub_quad_by_fid: new Map(),
      sub_quad_cap_ref: null,
    }
    slice_render_cache_map.set(slice, cached)
    return cached
  }

  if (cached.display_opts_key !== opts_key) {
    cached.display_opts_key = opts_key
    cached.hot_label_dirty = true
    cached.label_meta.clear()
    cached.sub_quad_by_fid.clear()
    cached.short_len_populated = false
    if (cached.short_len)
      cached.short_len.fill(0)
  }

  //Return statement
  return cached
}


/**
 * Invalidates cached lazy sub-cell quadtrees for `arg0_slice` (e.g. after in-place capital flag mutation).
 *
 * @param {StadesterColumnarSlice} arg0_slice
 *
 * @returns {void}
 */
export function invalidateSliceSubQuads (arg0_slice: StadesterColumnarSlice): void {
  let cached = slice_render_cache_map.get(arg0_slice)
  if (cached) {
    cached.hot_cap_dirty = true
    cached.macro_grid = null
    if (cached.sub_quad_by_fid.size > 0)
      cached.sub_quad_by_fid.clear()
  }
}


/**
 * Ensures the unified 32-byte-per-city cache-line buffer (`[lon, lat, sqrt_pop_100k, meta_u32, text_w, half_h, merc_y_f64]`)
 * is built and synchronised with `arg2_cap_arr` and `arg3_display_opts`.
 * Reading one city in GPU point packing pulls all label placement fields (`text_w`, `half_h`, `merc_y`) into L2 cache.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {SliceRenderCache} arg1_cache
 * @param {Uint8Array | null} [arg2_cap_arr]
 * @param {StadesterDisplayOptions} [arg3_display_opts]
 *
 * @returns {SliceHotArrays}
 */
export function ensureSliceHotArrays (
  arg0_slice: StadesterColumnarSlice,
  arg1_cache: SliceRenderCache,
  arg2_cap_arr?: Uint8Array | null,
  arg3_display_opts?: StadesterDisplayOptions,
  arg4_eager_labels?: boolean
): SliceHotArrays {
  let cache = arg1_cache
  let cap_arr = arg2_cap_arr ?? null
  let slice = arg0_slice
  let n = slice.count
  let eager = arg4_eager_labels !== undefined ? arg4_eager_labels : (n >= 40000)

  if (!cache.hot_f32 || !cache.hot_u32 || !cache.hot_f64) {
    let sl = eager ? (cache.short_len || populateSliceShortLen(slice, cache, arg3_display_opts)) : cache.short_len
    let buf = new ArrayBuffer(n*32)
    let f32 = new Float32Array(buf)
    let u32 = new Uint32Array(buf)
    let f64 = new Float64Array(buf)
    let coords = slice.coords
    let pops = slice.pops
    let growth = slice.growth
    let my_existing = cache.merc_y
    let inv_100k = 1/100000
    let inv_span_1023 = 1023/0.13
    let inv_span_255 = 255/0.13

    for (let i = 0; i < n; i++) {
      let o8 = i*8
      let o2 = i*2
      let lat = coords[o2]
      let lon = coords[o2 + 1]
      let pop = pops[i]
      let gr = growth[i]

      let li_1024 = 1024
      let li_256 = 256
      if (gr === gr && gr !== Infinity && gr !== -Infinity) {
        let g_adj = gr + 0.05
        let r1023 = g_adj*inv_span_1023
        li_1024 = r1023 <= 0 ? 0 : (r1023 >= 1023 ? 1023 : ((r1023 + 0.5) | 0))
        let r255 = g_adj*inv_span_255
        li_256 = r255 <= 0 ? 0 : (r255 >= 255 ? 255 : ((r255 + 0.5) | 0))
      }
      let cap_bit = (cap_arr && cap_arr[i] === 1) ? 0x80000000 : 0

      f32[o8] = lon
      f32[o8 + 1] = lat
      f32[o8 + 2] = pop > 0 ? Math.sqrt(pop*inv_100k) : 0
      u32[o8 + 3] = (li_1024 | (li_256 << 11) | cap_bit) >>> 0

      if (eager && sl) {
        let fs = 9 + Math.log10(pop > 1000 ? pop : 1000)*0.9
        if (fs < 10)
          fs = 10
        else if (fs > 15)
          fs = 15
        let len_v = sl[i]
        f32[o8 + 4] = (len_v > 0 && len_v < 254) ? (len_v*(fs*0.58) + 12) : (len_v === 255 ? 0 : -1)
        f32[o8 + 5] = (fs + 4)*0.5
        if (my_existing && my_existing[i] === my_existing[i]) {
          f64[i*4 + 3] = my_existing[i]
        } else {
          let lat_c = lat < -85.051129 ? -85.051129 : (lat > 85.051129 ? 85.051129 : lat)
          f64[i*4 + 3] = (1 - Math.log(Math.tan(QUARTER_PI + lat_c*DEG_TO_RAD*0.5))*INV_PI)*0.5
        }
      } else {
        f32[o8 + 4] = -1
        f32[o8 + 5] = 0
        f64[i*4 + 3] = (my_existing && my_existing[i] === my_existing[i]) ? my_existing[i] : NaN
      }
    }

    cache.hot_f32 = f32
    cache.hot_u32 = u32
    cache.hot_f64 = f64
    cache.hot_cap_ref = cap_arr
    cache.hot_cap_dirty = !cap_arr
    cache.hot_label_dirty = !eager
    return { f32, f64, u32 }
  }

  let f32 = cache.hot_f32
  let u32 = cache.hot_u32
  let f64 = cache.hot_f64

  if (cap_arr && (cache.hot_cap_dirty || cache.hot_cap_ref !== cap_arr)) {
    for (let i = 0; i < n; i++) {
      let o = i*8 + 3
      let v = u32[o] & 0x7FFFFFFF
      u32[o] = cap_arr[i] === 1 ? ((v | 0x80000000) >>> 0) : v
    }
    cache.hot_cap_ref = cap_arr
    cache.hot_cap_dirty = false
  }

  if (eager && cache.hot_label_dirty) {
    let sl = populateSliceShortLen(slice, cache, arg3_display_opts)
    let pops = slice.pops
    for (let i = 0; i < n; i++) {
      let o8 = i*8
      let pop = pops[i]
      let fs = 9 + Math.log10(pop > 1000 ? pop : 1000)*0.9
      if (fs < 10)
        fs = 10
      else if (fs > 15)
        fs = 15
      let len_v = sl[i]
      f32[o8 + 4] = (len_v > 0 && len_v < 254) ? (len_v*(fs*0.58) + 12) : (len_v === 255 ? 0 : -1)
      f32[o8 + 5] = (fs + 4)*0.5
      let my_cur = f64[i*4 + 3]
      if (my_cur !== my_cur) {
        let lat = f32[o8 + 1]
        let lat_c = lat < -85.051129 ? -85.051129 : (lat > 85.051129 ? 85.051129 : lat)
        f64[i*4 + 3] = (1 - Math.log(Math.tan(QUARTER_PI + lat_c*DEG_TO_RAD*0.5))*INV_PI)*0.5
      }
    }
    cache.hot_label_dirty = false
  }

  return { f32, f64, u32 }
}


/**
 * Populates `arg1_cache.short_len` across all settlements in `arg0_slice` via a single linear UTF-8 byte scan.
 *
 * @returns {Uint8Array}
 */
function populateSliceShortLen (
  arg0_slice: StadesterColumnarSlice,
  arg1_cache: SliceRenderCache,
  arg2_display_opts?: StadesterDisplayOptions
): Uint8Array {
  let cache = arg1_cache
  if (cache.short_len && cache.short_len_populated)
    return cache.short_len
  let slice = arg0_slice
  let n = slice.count
  let sl = cache.short_len || new Uint8Array(n)
  let name_buf = slice.name_buf
  let name_offsets = slice.name_offsets
  let prefer_ld = Boolean(arg2_display_opts?.prefer_least_diacritics)
  for (let i = 0; i < n; i++) {
    if (sl[i] !== 0)
      continue
    let ns = name_offsets[i]
    let ne = name_offsets[i + 1]
    let byte_len = ne - ns
    if (byte_len <= 0) {
      sl[i] = 255
      continue
    }
    if (prefer_ld && hasColumnarOtherNames(slice, i))
      continue
    let b0 = name_buf[ns]
    let b_last = name_buf[ne - 1]
    let maybe_clean = !(
      b0 <= 32 || b_last <= 32 ||
      b0 === 45 || b0 === 46 || b0 === 44 || b0 === 95 ||
      (byte_len === 1 && b0 === 48) ||
      (byte_len === 7 && b0 === 85 && name_buf[ns + 1] === 110 && name_buf[ns + 2] === 107) ||
      (byte_len === 10 && b0 === 83 && name_buf[ns + 1] === 101 && name_buf[ns + 2] === 116)
    )
    let u16_len = 0
    let clean = maybe_clean
    if (clean) {
      for (let k = ns; k < ne; k++) {
        let ch = name_buf[k]
        if (ch < 0x80) {
          if (ch === 59 || ch === 40 || ch === 91 || ch === 63) {
            clean = false
            break
          }
          u16_len++
        } else if ((ch & 0xC0) !== 0x80) {
          if (ch === 0xEF && k + 2 < ne && name_buf[k + 1] === 0xBF && name_buf[k + 2] === 0xBD) {
            clean = false
            break
          }
          if (ch === 0xC3 && k + 5 < ne && name_buf[k + 1] === 0xAF && name_buf[k + 2] === 0xC2 && name_buf[k + 3] === 0xBF && name_buf[k + 4] === 0xC2 && name_buf[k + 5] === 0xBD) {
            clean = false
            break
          }
          u16_len += (ch & 0xF8) === 0xF0 ? 2 : 1
        }
      }
    }
    if (clean && u16_len > 0) {
      sl[i] = u16_len < 254 ? u16_len : 254
    } else if (!prefer_ld) {
      let full_nm = decodeColumnarUtf8String(name_buf, name_offsets, i)
      let direct_nm = pickBestCityDisplayName(full_nm, undefined, arg2_display_opts)
      let direct_ok = Boolean(
        direct_nm &&
        direct_nm.trim().length > 0 &&
        !direct_nm.includes('?') &&
        !direct_nm.includes('\uFFFD') &&
        !direct_nm.includes('\u00EF\u00BF\u00BD')
      )
      if (direct_ok) {
        let d_len = direct_nm.length
        sl[i] = d_len < 254 ? d_len : 254
      }
    }
  }
  cache.short_len = sl
  cache.short_len_populated = true
  return sl
}


/**
 * Pre-populates the unified 32-byte city render cache during idle background prewarm so first visits to any region
 * perform zero transcendentals, UTF-8 length scans, or cold DRAM buffer builds.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {StadesterDisplayOptions} [arg1_display_opts]
 * @param {Uint8Array | null} [arg2_cap_arr]
 *
 * @returns {void}
 */
export function prewarmSliceRenderCache (
  arg0_slice: StadesterColumnarSlice,
  arg1_display_opts?: StadesterDisplayOptions,
  arg2_cap_arr?: Uint8Array | null
): void {
  let slice = arg0_slice
  if (slice.count === 0)
    return
  let cache = getSliceRenderCache(slice, arg1_display_opts)
  ensureSliceHotArrays(slice, cache, arg2_cap_arr ?? null, arg1_display_opts, true)
  let warm_meta_n = Math.min(slice.count, 8000)
  for (let i = 0; i < warm_meta_n; i++)
    getCachedLabelMeta(slice, cache, i, arg1_display_opts)
}


/**
 * Computes Equal Earth `[px, py]` for an arbitrary `(lon, lat)` without allocating a pair (writes into `arg2_out`).
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {Float64Array} arg2_out
 * @param {number} arg3_off
 *
 * @returns {void}
 */
export function projectEqualEarthInline (
  arg0_lon: number,
  arg1_lat: number,
  arg2_out: Float64Array,
  arg3_off: number
): void {
  let c_lon = Math.max(-180, Math.min(180, arg0_lon))
  let c_lat = Math.max(-90, Math.min(90, arg1_lat))
  let lambda = c_lon*DEG_TO_RAD
  let phi = Math.max(-HALF_PI, Math.min(HALF_PI, c_lat*DEG_TO_RAD))
  let m_sin = Math.max(-1, Math.min(1, EE_M*Math.sin(phi)))
  let l = Math.asin(m_sin)
  let l2 = l*l
  let l6 = l2*l2*l2
  let denom = EE_M*(EE_A1 + 3*EE_A2*l2 + l6*(7*EE_A3 + 9*EE_A4*l2))
  arg2_out[arg3_off] = ((lambda*Math.cos(l))/denom)*EQUAL_EARTH_SCALE
  arg2_out[arg3_off + 1] = (l*(EE_A1 + EE_A2*l2 + l6*(EE_A3 + EE_A4*l2)))*EQUAL_EARTH_SCALE
}


/**
 * Sorts a dense bucket `[arg2_lo..arg3_hi)` ascending by low 16 bits of `arg1_keys` via 2-pass 8-bit LSD radix.
 *
 * @returns {void}
 */
function radixSortSubBucketLow16 (
  arg0_idxs: Uint32Array,
  arg1_keys: Uint32Array,
  arg2_lo: number,
  arg3_hi: number
): void {
  let len = arg3_hi - arg2_lo
  if (sub_ti.length < len) {
    let sz = Math.max(len, sub_ti.length*2, 256)
    sub_ti = new Uint32Array(sz)
    sub_tk = new Uint32Array(sz)
  }
  sub_c0.fill(0)
  sub_c1.fill(0)
  let xor_d = 0
  let k0 = arg1_keys[arg2_lo]
  for (let i = arg2_lo; i < arg3_hi; i++) {
    let k = arg1_keys[i]
    xor_d |= (k ^ k0)
    sub_c0[k & 0xFF]++
    sub_c1[(k >>> 8) & 0xFF]++
  }
  if ((xor_d & 0xFFFF) === 0)
    return
  let p0 = (xor_d & 0xFF) !== 0
  let p1 = ((xor_d >>> 8) & 0xFF) !== 0
  if (p0 && p1) {
    let s0 = 0
    let s1 = 0
    for (let i = 0; i < 256; i++) {
      let c0 = sub_c0[i]
      sub_c0[i] = s0
      s0 += c0
      let c1 = sub_c1[i]
      sub_c1[i] = s1
      s1 += c1
    }
    for (let i = arg2_lo; i < arg3_hi; i++) {
      let k = arg1_keys[i]
      let d = sub_c0[k & 0xFF]++
      sub_ti[d] = arg0_idxs[i]
      sub_tk[d] = k
    }
    for (let i = 0; i < len; i++) {
      let k = sub_tk[i]
      let d = arg2_lo + sub_c1[(k >>> 8) & 0xFF]++
      arg0_idxs[d] = sub_ti[i]
      arg1_keys[d] = k
    }
  } else if (p0) {
    let s0 = 0
    for (let i = 0; i < 256; i++) {
      let c0 = sub_c0[i]
      sub_c0[i] = s0
      s0 += c0
    }
    for (let i = arg2_lo; i < arg3_hi; i++) {
      let k = arg1_keys[i]
      let d = sub_c0[k & 0xFF]++
      sub_ti[d] = arg0_idxs[i]
      sub_tk[d] = k
    }
    arg0_idxs.set(sub_ti.subarray(0, len), arg2_lo)
    arg1_keys.set(sub_tk.subarray(0, len), arg2_lo)
  } else {
    let s1 = 0
    for (let i = 0; i < 256; i++) {
      let c1 = sub_c1[i]
      sub_c1[i] = s1
      s1 += c1
    }
    for (let i = arg2_lo; i < arg3_hi; i++) {
      let k = arg1_keys[i]
      let d = sub_c1[(k >>> 8) & 0xFF]++
      sub_ti[d] = arg0_idxs[i]
      sub_tk[d] = k
    }
    arg0_idxs.set(sub_ti.subarray(0, len), arg2_lo)
    arg1_keys.set(sub_tk.subarray(0, len), arg2_lo)
  }
}


/**
 * Single-pass MSB 16-bit bucket + L1 insertion sort for pre-collected `(indices, u32_keys)` with optional
 * exact `top_k` cutoff skipping (skips scattering/sorting buckets strictly below the top `arg3_top_k` elements).
 * Performs ZERO random reads into `slice.pops` and returns an owned ascending `Uint32Array`.
 *
 * @param {Uint32Array} arg0_indices
 * @param {Uint32Array} arg1_keys
 * @param {number} arg2_len
 * @param {number} [arg3_top_k=0]
 *
 * @returns {Uint32Array}
 */
export function sortIndicesByU32KeyAsc (
  arg0_indices: Uint32Array,
  arg1_keys: Uint32Array,
  arg2_len: number,
  arg3_top_k: number = 0
): Uint32Array {
  let idxs = arg0_indices
  let keys = arg1_keys
  let n = arg2_len
  let top_k = arg3_top_k

  if (n <= 1) {
    let single = new Uint32Array(n)
    if (n === 1)
      single[0] = idxs[0]
    return single
  }

  let b_min = 0xFFFF
  let b_max = 0
  for (let i = 0; i < n; i++) {
    let b = keys[i] >>> 16
    if (b < b_min)
      b_min = b
    if (b > b_max)
      b_max = b
  }

  let b_span = b_max - b_min + 1
  if (b_span <= 8192) {
    msb_cnt.fill(0, 0, b_span)
    for (let i = 0; i < n; i++)
      msb_cnt[(keys[i] >>> 16) - b_min]++

    let b_start = 0
    let keep_n = n
    if (top_k > 0 && n > top_k) {
      let acc = 0
      for (let b = b_span - 1; b >= 0; b--) {
        acc += msb_cnt[b]
        if (acc >= top_k) {
          b_start = b
          keep_n = acc
          break
        }
      }
    }

    let sum = 0
    for (let b = b_start; b < b_span; b++) {
      msb_off[b] = sum
      sum += msb_cnt[b]
    }

    if (msb_keys.length < keep_n)
      msb_keys = new Uint32Array(Math.max(keep_n, msb_keys.length*2, 4096))
    let out = new Uint32Array(keep_n)
    let ok = msb_keys

    if (b_start === 0) {
      for (let i = 0; i < n; i++) {
        let k = keys[i]
        let p = msb_off[(k >>> 16) - b_min]++
        out[p] = idxs[i]
        ok[p] = k
      }
    } else {
      let b_cut_abs = b_min + b_start
      for (let i = 0; i < n; i++) {
        let k = keys[i]
        let b_abs = k >>> 16
        if (b_abs < b_cut_abs)
          continue
        let p = msb_off[b_abs - b_min]++
        out[p] = idxs[i]
        ok[p] = k
      }
    }

    let cur = 0
    for (let b = b_start; b < b_span; b++) {
      let cnt = msb_cnt[b]
      if (cnt > 1) {
        let end = cur + cnt
        if (cnt <= 16) {
          for (let i = cur + 1; i < end; i++) {
            let kv = ok[i]
            let iv = out[i]
            let j = i - 1
            for (; j >= cur && ok[j] > kv; j--) {
              ok[j + 1] = ok[j]
              out[j + 1] = out[j]
            }
            ok[j + 1] = kv
            out[j + 1] = iv
          }
        } else if (cnt <= 192) {
          for (let gap = 13; gap > 0; gap = gap === 13 ? 4 : (gap === 4 ? 1 : 0)) {
            for (let i = cur + gap; i < end; i++) {
              let kv = ok[i]
              let iv = out[i]
              let j = i
              for (; j >= cur + gap && ok[j - gap] > kv; j -= gap) {
                ok[j] = ok[j - gap]
                out[j] = out[j - gap]
              }
              ok[j] = kv
              out[j] = iv
            }
          }
        } else {
          radixSortSubBucketLow16(out, ok, cur, end)
        }
      }
      cur += cnt
    }

    if (top_k > 0 && keep_n > top_k)
      return out.subarray(keep_n - top_k, keep_n)
    return out
  }

  //Fallback: 3-pass (11+11+10-bit) LSD radix sort for unusually wide key spans
  let out = new Uint32Array(n)
  if (radix_tmp.length < n) {
    let next_sz = Math.max(n, radix_tmp.length*2)
    radix_tmp = new Uint32Array(next_sz)
    radix_keys2 = new Uint32Array(next_sz)
  }
  let tmp = radix_tmp
  let tk = radix_keys2
  radix_c0.fill(0)
  radix_c1.fill(0)
  radix_c2.fill(0)
  for (let i = 0; i < n; i++) {
    let k = keys[i]
    radix_c0[k & 0x7FF]++
    radix_c1[(k >>> 11) & 0x7FF]++
    radix_c2[(k >>> 22) & 0x3FF]++
  }
  let s0 = 0
  for (let i = 0; i < 2048; i++) {
    let c = radix_c0[i]
    radix_c0[i] = s0
    s0 += c
  }
  let s1 = 0
  for (let i = 0; i < 2048; i++) {
    let c = radix_c1[i]
    radix_c1[i] = s1
    s1 += c
  }
  let s2 = 0
  for (let i = 0; i < 1024; i++) {
    let c = radix_c2[i]
    radix_c2[i] = s2
    s2 += c
  }
  for (let i = 0; i < n; i++) {
    let k = keys[i]
    let p = radix_c0[k & 0x7FF]++
    out[p] = idxs[i]
    tk[p] = k
  }
  for (let i = 0; i < n; i++) {
    let k = tk[i]
    let p = radix_c1[(k >>> 11) & 0x7FF]++
    tmp[p] = out[i]
    keys[p] = k
  }
  for (let i = 0; i < n; i++)
    out[radix_c2[(keys[i] >>> 22) & 0x3FF]++] = tmp[i]
  return (top_k > 0 && n > top_k) ? out.subarray(n - top_k, n) : out
}


/**
 * Single-pass exact Top-K + bleed + descending-`s_idx` (`pop asc, idx desc`) bucket sort for slices
 * where non-capitals are globally ordered by `(pop desc, s_idx asc)`.
 * Uses a `2.4 KB` L1-resident `s_idx >>> 9` histogram with ZERO `pops` reads and ZERO auxiliary key arrays!
 *
 * @returns {{ on_kept: number; sorted_desc: Uint32Array }}
 */
export function sortNonCapTopKBySidxDesc (
  arg0_on_buf: Uint32Array,
  arg1_on_len: number,
  arg2_rem_on: number,
  arg3_bleed_buf: Uint32Array,
  arg4_bleed_len: number,
  arg5_rem_bleed: number,
  arg6_slice_n: number
): { on_kept: number; sorted_desc: Uint32Array } {
  let bleed_buf = arg3_bleed_buf
  let bleed_len = arg4_bleed_len
  let on_buf = arg0_on_buf
  let on_len = arg1_on_len
  let rem_bleed = arg5_rem_bleed
  let rem_on = arg2_rem_on

  if (on_len === 0 && (rem_bleed <= 0 || bleed_len === 0))
    return { on_kept: 0, sorted_desc: new Uint32Array(0) }

  let num_buckets = ((arg6_slice_n + 511) >>> 9) + 1
  if (sidx_b_cnt.length < num_buckets) {
    let next_b = Math.max(num_buckets, sidx_b_cnt.length*2)
    sidx_b_cnt = new Uint32Array(next_b)
    sidx_b_off = new Uint32Array(next_b)
    bleed_b_cnt = new Uint32Array(next_b)
  }

  //1. Histogram on-screen indices by (s_idx >>> 9) -> ascending bucket = descending pop!
  let b_min = num_buckets - 1
  let b_max = 0
  for (let i = 0; i < on_len; i++) {
    let b = on_buf[i] >>> 9
    if (b < b_min)
      b_min = b
    if (b > b_max)
      b_max = b
  }
  if (on_len === 0) {
    b_min = 0
    b_max = 0
  }
  sidx_b_cnt.fill(0, b_min, b_max + 1)
  for (let i = 0; i < on_len; i++)
    sidx_b_cnt[on_buf[i] >>> 9]++

  //2. Exact cutoff bucket b_cut for top rem_on smallest s_idx (largest pop)
  let b_cut = b_max
  let on_kept = on_len
  let cutoff_sidx = 0x7FFFFFFF
  let cut_bucket_need = 0
  let pre_cut_cnt = 0
  if (on_len > rem_on) {
    let acc = 0
    for (let b = b_min; b <= b_max; b++) {
      let c = sidx_b_cnt[b]
      if (acc + c >= rem_on) {
        b_cut = b
        pre_cut_cnt = acc
        cut_bucket_need = rem_on - acc
        on_kept = rem_on
        break
      }
      acc += c
    }
    //Find exact cut_bucket_need-th smallest s_idx in bucket b_cut
    let cb_len = sidx_b_cnt[b_cut]
    if (cb_len > 0) {
      if (radix_tmp.length < cb_len)
        radix_tmp = new Uint32Array(Math.max(cb_len, radix_tmp.length*2, 512))
      let cb_arr = radix_tmp
      let w = 0
      for (let i = 0; i < on_len; i++) {
        let v = on_buf[i]
        if ((v >>> 9) === b_cut)
          cb_arr[w++] = v
      }
      shellSortU32Asc(cb_arr, 0, cb_len)
      cutoff_sidx = cb_arr[cut_bucket_need - 1]
    }
    sidx_b_cnt[b_cut] = cut_bucket_need
  }

  //3. Filter bleed <= cutoff_sidx (and cap at rem_bleed smallest s_idx via O(B) bucket cut, zero O(n^2)!)
  let bleed_kept = 0
  let bleed_max_sidx = cutoff_sidx
  let bleed_min_b = b_min
  let bleed_max_b = b_cut
  if (rem_bleed > 0 && bleed_len > 0) {
    let f_len = 0
    let fb_min = num_buckets - 1
    let fb_max = 0
    for (let i = 0; i < bleed_len; i++) {
      let v = bleed_buf[i]
      if (v <= cutoff_sidx) {
        bleed_buf[f_len++] = v
        let b = v >>> 9
        if (b < fb_min)
          fb_min = b
        if (b > fb_max)
          fb_max = b
      }
    }
    if (f_len > rem_bleed) {
      bleed_b_cnt.fill(0, fb_min, fb_max + 1)
      for (let i = 0; i < f_len; i++)
        bleed_b_cnt[bleed_buf[i] >>> 9]++
      let acc = 0
      let bb_cut = fb_max
      let bb_need = 0
      for (let b = fb_min; b <= fb_max; b++) {
        let c = bleed_b_cnt[b]
        if (acc + c >= rem_bleed) {
          bb_cut = b
          bb_need = rem_bleed - acc
          break
        }
        acc += c
      }
      let bcb_len = bleed_b_cnt[bb_cut]
      if (radix_tmp.length < bcb_len)
        radix_tmp = new Uint32Array(Math.max(bcb_len, radix_tmp.length*2, 512))
      let bcb_arr = radix_tmp
      let bw = 0
      for (let i = 0; i < f_len; i++) {
        let v = bleed_buf[i]
        if ((v >>> 9) === bb_cut)
          bcb_arr[bw++] = v
      }
      shellSortU32Asc(bcb_arr, 0, bcb_len)
      bleed_max_sidx = bcb_arr[bb_need - 1]
      let k_len = 0
      for (let i = 0; i < f_len; i++) {
        let v = bleed_buf[i]
        if (v <= bleed_max_sidx)
          bleed_buf[k_len++] = v
      }
      f_len = k_len
    }
    bleed_kept = f_len
    for (let i = 0; i < f_len; i++) {
      let b = bleed_buf[i] >>> 9
      if (b < bleed_min_b) {
        sidx_b_cnt.fill(0, b, bleed_min_b)
        bleed_min_b = b
      }
      if (b > bleed_max_b) {
        sidx_b_cnt.fill(0, bleed_max_b + 1, b + 1)
        bleed_max_b = b
      }
      sidx_b_cnt[b]++
    }
  }

  let total_out = on_kept + bleed_kept
  if (total_out === 0)
    return { on_kept: 0, sorted_desc: new Uint32Array(0) }

  //4. Reverse prefix sum: highest bucket (smallest pop) -> lowest bucket (largest pop) = exact s_idx DESC!
  let sum = 0
  for (let b = bleed_max_b; b >= bleed_min_b; b--) {
    sidx_b_off[b] = sum
    sum += sidx_b_cnt[b]
  }

  let out = new Uint32Array(total_out)
  if (on_len > rem_on) {
    for (let i = 0; i < on_len; i++) {
      let v = on_buf[i]
      if (v <= cutoff_sidx)
        out[sidx_b_off[v >>> 9]++] = v
    }
  } else {
    for (let i = 0; i < on_len; i++) {
      let v = on_buf[i]
      out[sidx_b_off[v >>> 9]++] = v
    }
  }
  for (let i = 0; i < bleed_kept; i++) {
    let v = bleed_buf[i]
    if (v <= bleed_max_sidx)
      out[sidx_b_off[v >>> 9]++] = v
  }

  //5. Sort each tiny bucket descending by s_idx in L1 cache!
  let cur = 0
  for (let b = bleed_max_b; b >= bleed_min_b; b--) {
    let cnt = sidx_b_cnt[b]
    if (cnt > 1)
      shellSortU32Desc(out, cur, cur + cnt)
    cur += cnt
  }

  return { on_kept, sorted_desc: out }
}


/**
 * Sorts an entire selection array descending by `s_idx` (equivalent to exact ascending population painter's order
 * when `grid.is_all_pop_desc` holds) in a 2-pass `10+10`-bit L1-resident LSD radix sort (ZERO `pops` reads,
 * ZERO comparisons, ~1.8ms for 200k cities!).
 *
 * @param {Uint32Array} arg0_indices
 * @param {number} arg1_slice_n
 *
 * @returns {Uint32Array}
 */
export function sortIndicesDescBySidx (
  arg0_indices: Uint32Array,
  arg1_slice_n: number
): Uint32Array {
  let idxs = arg0_indices
  let n = idxs.length
  if (n <= 1)
    return new Uint32Array(idxs)

  if (arg1_slice_n <= 1048576) {
    let hi_buckets = ((arg1_slice_n + 1023) >>> 10)
    if (hi_buckets > 1024)
      hi_buckets = 1024
    let max_hi = hi_buckets - 1
    if (r10_tmp.length < n)
      r10_tmp = new Uint32Array(Math.max(n, r10_tmp.length*2, 4096))
    let tmp = r10_tmp
    let out = new Uint32Array(n)
    r10_c0.fill(0)
    r10_c1.fill(0, 0, hi_buckets)

    for (let i = 0; i < n; i++) {
      let v = idxs[i]
      r10_c0[1023 - (v & 0x3FF)]++
      r10_c1[max_hi - (v >>> 10)]++
    }
    let s0 = 0
    for (let i = 0; i < 1024; i++) {
      let c = r10_c0[i]
      r10_c0[i] = s0
      s0 += c
    }
    let s1 = 0
    for (let i = 0; i < hi_buckets; i++) {
      let c = r10_c1[i]
      r10_c1[i] = s1
      s1 += c
    }
    for (let i = 0; i < n; i++) {
      let v = idxs[i]
      tmp[r10_c0[1023 - (v & 0x3FF)]++] = v
    }
    for (let i = 0; i < n; i++) {
      let v = tmp[i]
      out[r10_c1[max_hi - (v >>> 10)]++] = v
    }
    return out
  }

  let out = new Uint32Array(idxs)
  out.sort((arg0_a, arg1_b) => arg1_b - arg0_a)
  return out
}


/**
 * Sorts slice indices ascending by positive Float32 population in O(N) using single-pass MSB bucketing
 * (with 3-pass LSD fallback). Reads `arg1_pops` once and returns an owned ascending `Uint32Array`.
 *
 * @param {Uint32Array} arg0_indices
 * @param {Float32Array} arg1_pops
 *
 * @returns {Uint32Array}
 */
export function radixSortIndicesByPopAsc (
  arg0_indices: Uint32Array,
  arg1_pops: Float32Array
): Uint32Array {
  let indices = arg0_indices
  let pops = arg1_pops
  let n = indices.length
  if (n <= 1) {
    let out = new Uint32Array(n)
    if (n === 1)
      out[0] = indices[0]
    return out
  }
  let pop_u32 = new Uint32Array(pops.buffer, pops.byteOffset, pops.length)
  if (radix_keys.length < n)
    radix_keys = new Uint32Array(Math.max(n, radix_keys.length*2, 4096))
  let keys = radix_keys
  for (let i = 0; i < n; i++) {
    let raw = pop_u32[indices[i]]
    keys[i] = (raw & 0x80000000) !== 0 ? 0 : raw
  }
  return sortIndicesByU32KeyAsc(indices, keys, n, 0)
}


/**
 * Associates a built `ColumnarSpatialGrid` with `(arg0_slice, arg1_is_cap)` in the WeakMap render cache
 * so screenspace culling and repeat worker viewport layouts can reuse it in O(1).
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {Uint8Array} arg1_is_cap
 * @param {ColumnarSpatialGrid} arg2_grid
 *
 * @returns {void}
 */
export function registerSliceSpatialGrid (
  arg0_slice: StadesterColumnarSlice,
  arg1_is_cap: Uint8Array,
  arg2_grid: ColumnarSpatialGrid
): void {
  //Convert from parameters
  let grid = arg2_grid
  let is_cap = arg1_is_cap
  let slice = arg0_slice

  //Function body
  let cache = getSliceRenderCache(slice)
  cache.spatial_grid = grid
  cache.spatial_grid_cap_ref = is_cap
}
