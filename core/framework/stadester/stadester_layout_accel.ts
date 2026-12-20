import type { SliceMacroGrid } from './stadester_macro_grid.ts'
import type { FlatFineSubQuad } from './stadester_subquad.ts'
import type { ColumnarSpatialGrid } from './stadester_worker_columnar.ts'
import type { StadesterDisplayOptions } from '../geopng/types.ts'
import { EQUAL_EARTH_SCALE } from '../geopng/equal_earth.ts'
import {
  calcLabelFontSizeFromHalfHeight,
  calcLabelFontSizePx,
  calcLabelHalfHeightPx,
  calcLabelWidthPxFromEm,
  estimateStringLabelEm,
  estimateUtf8LabelEm,
} from './stadester_label_metrics.ts'
import { pickBestCityDisplayName } from './stadester_utils.ts'
import {
  decodeColumnarUtf8String,
  getColumnarOtherNames,
  hasColumnarOtherNames,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'

export {
  acquireLabelHeapBuffers,
  acquireSelPosStamp,
  radixSortIndicesByPopAsc,
  sortIndicesByU32KeyAsc,
  sortIndicesDescBySidx,
  sortNonCapTopKBySidxDesc,
} from './stadester_radix_sort.ts'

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
  short_em: Float32Array | null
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

//Lazy unit-sphere centre vectors for 36x18 macro cells and 180x90 fine cells (Globe horizon pruning)
let fine_cell_unit_xyz: Float32Array | null = null
let macro_cell_unit_xyz: Float32Array | null = null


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
  let em_val = clean_short.length === 0 ? 0 : estimateStringLabelEm(clean_short)
  cache.label_meta.set(idx, meta)
  if (cache.short_len)
    cache.short_len[idx] = clean_short.length === 0 ? 255 : (clean_short.length < 254 ? clean_short.length : 254)
  if (cache.short_em)
    cache.short_em[idx] = em_val
  if (cache.hot_f32) {
    let o8 = idx*8
    let hh = cache.hot_f32[o8 + 5]
    if (hh > 0) {
      let fs = calcLabelFontSizeFromHalfHeight(hh)
      cache.hot_f32[o8 + 4] = clean_short.length === 0 ? 0 : calcLabelWidthPxFromEm(em_val, fs)
    } else if (clean_short.length === 0) {
      cache.hot_f32[o8 + 4] = 0
    }
  }

  //Return statement
  return meta
}


/**
 * Returns the character-weighted label width in em units (`0` if empty) for slice index `arg2_idx`,
 * caching into a flat `Float32Array` directly from raw UTF-8 bytes for clean names without string allocation.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {SliceRenderCache} arg1_cache
 * @param {number} arg2_idx
 * @param {StadesterDisplayOptions} [arg3_display_opts]
 *
 * @returns {number}
 */
export function getCachedShortNameEm (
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
  let sem = cache.short_em
  if (!sem) {
    sem = new Float32Array(cache.n)
    sem.fill(-1)
    cache.short_em = sem
  }
  let cached_em = sem[idx]
  if (cached_em >= 0)
    return cached_em

  let sl = cache.short_len
  if (!sl) {
    sl = new Uint8Array(cache.n)
    cache.short_len = sl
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
        let em_v = estimateUtf8LabelEm(name_buf, ns, ne)
        sl[idx] = u16_len < 254 ? u16_len : 254
        sem[idx] = em_v
        if (cache.hot_f32) {
          let o8 = idx*8
          let hh = cache.hot_f32[o8 + 5]
          if (hh > 0)
            cache.hot_f32[o8 + 4] = calcLabelWidthPxFromEm(em_v, calcLabelFontSizeFromHalfHeight(hh))
        }
        return em_v
      }
    }
  }

  let meta = getCachedLabelMeta(slice, cache, idx, display_opts)
  let len = meta.short_name.length
  let em_v = len === 0 ? 0 : estimateStringLabelEm(meta.short_name)
  sl[idx] = len === 0 ? 255 : (len < 254 ? len : 254)
  sem[idx] = em_v

  //Return statement
  return em_v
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
  getCachedShortNameEm(slice, cache, idx, display_opts)
  let sl = cache.short_len
  let cached = sl ? sl[idx] : 0
  if (cached === 255 || cached === 0)
    return 0
  if (cached < 254)
    return cached

  //Return statement
  return getCachedLabelMeta(slice, cache, idx, display_opts).short_name.length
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
      short_em: null,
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
    if (cached.short_em)
      cached.short_em.fill(-1)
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
        let fs = calcLabelFontSizePx(pop)
        let sem = cache.short_em
        let em_v = sem ? sem[i] : -1
        f32[o8 + 4] = em_v > 0 ? calcLabelWidthPxFromEm(em_v, fs) : (em_v === 0 ? 0 : -1)
        f32[o8 + 5] = calcLabelHalfHeightPx(fs)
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
    populateSliceShortLen(slice, cache, arg3_display_opts)
    let sem = cache.short_em
    let pops = slice.pops
    for (let i = 0; i < n; i++) {
      let o8 = i*8
      let pop = pops[i]
      let fs = calcLabelFontSizePx(pop)
      let em_v = sem ? sem[i] : -1
      f32[o8 + 4] = em_v > 0 ? calcLabelWidthPxFromEm(em_v, fs) : (em_v === 0 ? 0 : -1)
      f32[o8 + 5] = calcLabelHalfHeightPx(fs)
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
  let sem = cache.short_em
  if (!sem) {
    sem = new Float32Array(n)
    sem.fill(-1)
  }
  let name_buf = slice.name_buf
  let name_offsets = slice.name_offsets
  let prefer_ld = Boolean(arg2_display_opts?.prefer_least_diacritics)
  for (let i = 0; i < n; i++) {
    if (sl[i] !== 0 && sem[i] >= 0)
      continue
    let ns = name_offsets[i]
    let ne = name_offsets[i + 1]
    let byte_len = ne - ns
    if (byte_len <= 0) {
      sl[i] = 255
      sem[i] = 0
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
      sem[i] = estimateUtf8LabelEm(name_buf, ns, ne)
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
        sem[i] = estimateStringLabelEm(direct_nm)
      }
    }
  }
  cache.short_em = sem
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
