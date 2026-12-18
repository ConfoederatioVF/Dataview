import type { FlatFineSubQuad } from './stadester_subquad.ts'
import type { ColumnarSpatialGrid } from './stadester_worker_columnar.ts'
import type { StadesterDisplayOptions } from '../geopng/types.ts'
import { EQUAL_EARTH_SCALE } from '../geopng/equal_earth.ts'
import { pickBestCityDisplayName } from './stadester_utils.ts'
import {
  decodeColumnarUtf8String,
  getColumnarOtherNames,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'

export interface CachedLabelMeta {
  full_name: string
  key: string
  other_names?: string[]
  short_name: string
}

export interface SliceRenderCache {
  display_opts_key: string
  ee_xy: Float32Array | null
  fine_ee_box: Float32Array | null
  fine_globe_cxyz: Float32Array | null
  fine_merc_y: Float64Array | null
  globe_xyz: Float32Array | null
  label_meta: Map<number, CachedLabelMeta>
  merc_y: Float64Array | null
  n: number
  short_len: Uint8Array | null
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

//Module-scoped reusable 3-pass Float32 ascending radix sort buffers (11 + 11 + 10 bits)
let radix_c0 = new Uint32Array(2048)
let radix_c1 = new Uint32Array(2048)
let radix_c2 = new Uint32Array(1024)
let radix_keys = new Uint32Array(0)
let radix_tmp = new Uint32Array(0)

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
  let other_list = prefer_least_diacritics ? getColumnarOtherNames(slice, idx) : undefined
  let short_name: string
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
  if (is_clean_direct)
    short_name = full_name
  else
    short_name = pickBestCityDisplayName(full_name, other_list ?? getColumnarOtherNames(slice, idx), display_opts)

  let clean_short = (short_name && short_name.trim().length > 0) ? short_name : ''
  if (!prefer_least_diacritics && clean_short.length > 0)
    other_list = getColumnarOtherNames(slice, idx)

  let meta: CachedLabelMeta = {
    full_name,
    key: decodeColumnarUtf8String(slice.key_buf, slice.key_offsets, idx),
    other_names: other_list,
    short_name: clean_short,
  }
  cache.label_meta.set(idx, meta)
  if (cache.short_len)
    cache.short_len[idx] = clean_short.length === 0 ? 255 : (clean_short.length < 254 ? clean_short.length : 254)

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
  if (byte_len > 0 && (!prefer_ld || !slice.other_by_idx.has(idx))) {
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
      label_meta: new Map(),
      merc_y: null,
      n: slice.count,
      short_len: null,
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
    cached.label_meta.clear()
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
  if (cached && cached.sub_quad_by_fid.size > 0)
    cached.sub_quad_by_fid.clear()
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
 * Sorts slice indices ascending by positive Float32 population in O(N) using a 3-pass (11+11+10-bit) LSD radix sort.
 * Returns a newly owned `Uint32Array` of length `arg0_indices.length`.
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
  //Convert from parameters
  let indices = arg0_indices
  let pops = arg1_pops

  //Declare local instance variables
  let n = indices.length
  let out = new Uint32Array(n)

  //Guard clauses
  if (n <= 1) {
    if (n === 1)
      out[0] = indices[0]
    return out
  }

  //Function body
  let pop_u32 = new Uint32Array(pops.buffer, pops.byteOffset, pops.length)
  if (radix_tmp.length < n) {
    let next_sz = Math.max(n, radix_tmp.length*2)
    radix_tmp = new Uint32Array(next_sz)
    radix_keys = new Uint32Array(next_sz)
  }
  let keys = radix_keys
  let tmp = radix_tmp

  radix_c0.fill(0)
  radix_c1.fill(0)
  radix_c2.fill(0)

  for (let i = 0; i < n; i++) {
    let raw = pop_u32[indices[i]]
    let k = (raw & 0x80000000) !== 0 ? 0 : raw
    keys[i] = k
    radix_c0[k & 0x7FF]++
    radix_c1[(k >>> 11) & 0x7FF]++
    radix_c2[(k >>> 22) & 0x3FF]++
  }

  let sum0 = 0
  for (let i = 0; i < 2048; i++) {
    let c = radix_c0[i]
    radix_c0[i] = sum0
    sum0 += c
  }
  let sum1 = 0
  for (let i = 0; i < 2048; i++) {
    let c = radix_c1[i]
    radix_c1[i] = sum1
    sum1 += c
  }
  let sum2 = 0
  for (let i = 0; i < 1024; i++) {
    let c = radix_c2[i]
    radix_c2[i] = sum2
    sum2 += c
  }

  for (let i = 0; i < n; i++)
    out[radix_c0[keys[i] & 0x7FF]++] = indices[i]

  for (let i = 0; i < n; i++) {
    let idx = out[i]
    let raw = pop_u32[idx]
    let k = (raw & 0x80000000) !== 0 ? 0 : raw
    tmp[radix_c1[(k >>> 11) & 0x7FF]++] = idx
  }

  for (let i = 0; i < n; i++) {
    let idx = tmp[i]
    let raw = pop_u32[idx]
    let k = (raw & 0x80000000) !== 0 ? 0 : raw
    out[radix_c2[(k >>> 22) & 0x3FF]++] = idx
  }

  //Return statement
  return out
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
