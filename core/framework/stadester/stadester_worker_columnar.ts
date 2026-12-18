export {
  buildTransferablePickBase,
  runColumnarViewportLayout,
  type ColumnarLayoutOutput,
  type ColumnarLayoutRequest,
} from './stadester_worker_layout.ts'
import type { CityPoint } from '../geopng/types.ts'
import {
  invalidateSliceSubQuads,
  registerSliceSpatialGrid,
} from './stadester_layout_accel.ts'
import { estimateConservativeMinLabelLen } from './stadester_subquad.ts'
import {
  decodeColumnarUtf8String,
  packColumnarStrings,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'

export interface WorkerCityInput {
  area?: number
  capitalColor?: [number, number, number, number] | string
  capitalOf?: string
  capitalStateId?: number | string
  capital_color?: [number, number, number, number] | string
  capital_state_id?: number | string
  capital_state_name?: string
  colour?: [number, number, number]
  coords: [number, number]
  country?: string
  density?: number
  growthRate?: number
  id: number | string
  isCapital?: boolean
  is_capital?: boolean
  key: string
  name: string
  other_names?: string | string[]
  population: number
  region?: string
}

export interface WorkerProcessedPoint {
  capitalColor?: [number, number, number, number]
  capitalOf?: string
  capitalStateId?: number | string
  color: [number, number, number, number]
  coords?: [number, number]
  country?: string
  growthRate?: number
  isCapital?: boolean
  key: string
  keyShortHash?: number
  name: string
  other_names?: string | string[]
  pixelRadius: number
  population: number
  position: [number, number, number]
  projection?: string
  rawCapitalColor?: string
  rawCoords?: [number, number]
  region?: string
  shortName: string
}

export interface WorkerPlacedLabel {
  capitalColor?: [number, number, number, number]
  capitalOf?: string
  capitalStateId?: number | string
  country?: string
  isCapital?: boolean
  key: string
  keyShortHash?: number
  name: string
  other_names?: string | string[]
  pixelRadius: number
  population: number
  position: [number, number, number]
  projection?: string
  rawCoords?: [number, number]
  shortName: string
}

export interface WorkerBinaryAttributes {
  fillColors: Uint8Array
  length: number
  lineColors: Uint8Array
  positions: Float32Array
  radii: Float32Array
}

export interface WorkerPickBase {
  coords: Float32Array
  countryDict: string[]
  countryIds: Uint16Array | Uint8Array
  growthRates: Float32Array
  keyBuf: Uint8Array
  keyOffsets: Uint32Array
  nameBuf: Uint8Array
  nameOffsets: Uint32Array
  populations: Float32Array
  regionDict: string[]
  regionIds: Uint16Array | Uint8Array
}

export interface WorkerPickTable {
  capitalColorByIdx?: Record<number, string>
  capitalColors?: (string | null)[]
  capitalOfByIdx?: Record<number, string>
  capitalOfs?: (string | null)[]
  capitalStateIdByIdx?: Record<number, number | string>
  capitalStateIds?: Int32Array
  countries?: (string | null)[]
  countryDict?: string[]
  countryIds?: Uint16Array | Uint8Array
  growthRates?: Float32Array
  isCapitalByIdx?: Record<number, number>
  isCapitals?: Uint8Array
  keyBuf?: Uint8Array
  keyOffsets?: Uint32Array
  keys?: string[]
  lats?: Float32Array
  lons?: Float32Array
  nameBuf?: Uint8Array
  nameOffsets?: Uint32Array
  names?: string[]
  pickBase?: WorkerPickBase
  pickBaseGen?: number
  populations?: Float32Array
  regionDict?: string[]
  regionIds?: Uint16Array | Uint8Array
  regions?: (string | null)[]
  sliceIndices?: Uint32Array
}

export interface ColumnarSpatialGrid {
  cap_indices: Uint32Array
  fine_has_cap: Uint8Array
  fine_lens: Uint32Array
  fine_max_lat: Float32Array
  fine_max_lon: Float32Array
  fine_max_pop: Float64Array
  fine_min_lat: Float32Array
  fine_min_len: Uint8Array
  fine_min_lon: Float32Array
  fine_offs: Uint32Array
  grid_coords: Float32Array
  grid_indices: Uint32Array
  grid_pops: Float32Array
  is_all_pop_desc?: boolean
  is_non_cap_desc: boolean
  macro_counts: Uint32Array
  macro_has_cap: Uint8Array
  macro_max_pop: Float64Array
}

let FINE_CELLS = 16200
let FINE_COLS = 180
let FINE_ROWS = 90
let MACRO_CELLS = 648
let MACRO_COLS = 36
let merge_hash_gen = 1
let merge_hash_slot_gen = new Uint32Array(0)
let merge_hash_slot_idx = new Int32Array(0)
let tmp_city_fids = new Int32Array(0)
let tmp_cursors = new Uint32Array(FINE_CELLS)


/**
 * Computes a fast 32-bit FNV-1a hash directly over a raw UTF-8 byte slice without allocating JS strings.
 *
 * @param {Uint8Array} arg0_buf
 * @param {number} arg1_start
 * @param {number} arg2_end
 *
 * @returns {number}
 */
function hashUtf8Range (arg0_buf: Uint8Array, arg1_start: number, arg2_end: number): number {
  let h = 2166136261
  for (let i = arg1_start; i < arg2_end; i++) {
    h ^= arg0_buf[i]
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}


/**
 * Checks byte-for-byte equality between two UTF-8 byte ranges with zero string allocation.
 *
 * @param {Uint8Array} arg0_a
 * @param {number} arg1_a0
 * @param {number} arg2_a1
 * @param {Uint8Array} arg3_b
 * @param {number} arg4_b0
 * @param {number} arg5_b1
 *
 * @returns {boolean}
 */
function equalUtf8Range (
  arg0_a: Uint8Array,
  arg1_a0: number,
  arg2_a1: number,
  arg3_b: Uint8Array,
  arg4_b0: number,
  arg5_b1: number
): boolean {
  let len = arg2_a1 - arg1_a0
  if (len !== (arg5_b1 - arg4_b0))
    return false
  for (let i = 0; i < len; i++) {
    if (arg0_a[arg1_a0 + i] !== arg3_b[arg4_b0 + i])
      return false
  }
  return true
}


/**
 * Builds an empty `StadesterColumnarSlice` with zero rows.
 *
 * @returns {StadesterColumnarSlice}
 */
export function createEmptyColumnarSlice (): StadesterColumnarSlice {
  return {
    cap_color_by_idx: new Map(),
    cap_name_by_idx: new Map(),
    capitals: new Uint8Array(0),
    coords: new Float32Array(0),
    count: 0,
    country_dict: [],
    country_ids: new Uint16Array(0),
    growth: new Float32Array(0),
    key_buf: new Uint8Array(0),
    key_offsets: new Uint32Array(1),
    name_buf: new Uint8Array(0),
    name_offsets: new Uint32Array(1),
    other_by_idx: new Map(),
    pops: new Float32Array(0),
    region_dict: [],
    region_ids: new Uint16Array(0),
    state_ids: new Int32Array(0),
  }
}


/**
 * Adapts an array of `WorkerCityInput` JS objects into a `StadesterColumnarSlice`.
 *
 * @param {WorkerCityInput[]} arg0_cities
 *
 * @returns {StadesterColumnarSlice}
 */
export function convertWorkerCitiesToColumnar (arg0_cities: WorkerCityInput[]): StadesterColumnarSlice {
  let cities = arg0_cities
  let n = cities.length
  if (n === 0)
    return createEmptyColumnarSlice()

  let cap_color_by_idx = new Map<number, string>()
  let cap_name_by_idx = new Map<number, string>()
  let capitals = new Uint8Array(n)
  let coords = new Float32Array(n*2)
  let country_dict: string[] = []
  let country_ids = new Uint16Array(n)
  let country_map = new Map<string, number>()
  let growth = new Float32Array(n)
  let keys: string[] = new Array(n)
  let names: string[] = new Array(n)
  let other_by_idx = new Map<number, string[]>()
  let pops = new Float32Array(n)
  let region_dict: string[] = []
  let region_ids = new Uint16Array(n)
  let region_map = new Map<string, number>()
  let state_ids = new Int32Array(n)

  for (let i = 0; i < n; i++) {
    let c = cities[i]
    keys[i] = c.key || String(c.id || i)
    names[i] = c.name || ''
    coords[i*2] = c.coords ? c.coords[0] : 0
    coords[i*2 + 1] = c.coords ? c.coords[1] : 0
    pops[i] = c.population || 0
    growth[i] = c.growthRate || 0

    let is_cap = Boolean(c.isCapital || c.is_capital)
    capitals[i] = is_cap ? 1 : 0
    let raw_sid = Number(c.capitalStateId ?? c.capital_state_id)
    state_ids[i] = Number.isFinite(raw_sid) ? raw_sid : -1

    let raw_col = c.capitalColor || c.capital_color
    if (typeof raw_col === 'string' && raw_col)
      cap_color_by_idx.set(i, raw_col)
    else if (Array.isArray(raw_col) && raw_col.length >= 3)
      cap_color_by_idx.set(i, `#${Math.round(raw_col[0]).toString(16).padStart(2, '0')}${Math.round(raw_col[1]).toString(16).padStart(2, '0')}${Math.round(raw_col[2]).toString(16).padStart(2, '0')}`)

    let cap_of = c.capitalOf || c.capital_state_name
    if (cap_of)
      cap_name_by_idx.set(i, cap_of)

    if (c.country) {
      let cid = country_map.get(c.country)
      if (cid === undefined) {
        cid = country_dict.length < 65535 ? country_dict.length : 65535
        if (cid < 65535) {
          country_dict.push(c.country)
          country_map.set(c.country, cid)
        }
      }
      country_ids[i] = cid
    } else {
      country_ids[i] = 65535
    }

    if (c.region) {
      let rid = region_map.get(c.region)
      if (rid === undefined) {
        rid = region_dict.length < 65535 ? region_dict.length : 65535
        if (rid < 65535) {
          region_dict.push(c.region)
          region_map.set(c.region, rid)
        }
      }
      region_ids[i] = rid
    } else {
      region_ids[i] = 65535
    }

    if (Array.isArray(c.other_names) && c.other_names.length > 0)
      other_by_idx.set(i, c.other_names)
    else if (typeof c.other_names === 'string' && c.other_names)
      other_by_idx.set(i, [c.other_names])
  }

  let pk = packColumnarStrings(keys)
  let pn = packColumnarStrings(names)

  return {
    cap_color_by_idx,
    cap_name_by_idx,
    capitals,
    coords,
    count: n,
    country_dict,
    country_ids,
    growth,
    key_buf: pk.buf,
    key_offsets: pk.offsets,
    name_buf: pn.buf,
    name_offsets: pn.offsets,
    other_by_idx,
    pops,
    region_dict,
    region_ids,
    state_ids,
  }
}


/**
 * Merges ordered columnar slices (e.g. from progressive `STADWIR3` stream chunks) into one contiguous slice
 * without decoding per-city JS strings or allocating per-city objects.
 *
 * @param {StadesterColumnarSlice[]} arg0_slices
 *
 * @returns {StadesterColumnarSlice}
 */
export function mergeOrderedColumnarSlices (arg0_slices: StadesterColumnarSlice[]): StadesterColumnarSlice {
  let slices = arg0_slices
  if (slices.length === 0)
    return createEmptyColumnarSlice()
  if (slices.length === 1)
    return slices[0]

  let total = 0
  let total_key_bytes = 0
  let total_name_bytes = 0
  let country_dict: string[] = []
  let country_map = new Map<string, number>()
  let region_dict: string[] = []
  let region_map = new Map<string, number>()

  for (let s = 0; s < slices.length; s++) {
    let sl = slices[s]
    total += sl.count
    total_key_bytes += sl.key_buf.byteLength
    total_name_bytes += sl.name_buf.byteLength
  }

  let capitals = new Uint8Array(total)
  let coords = new Float32Array(total*2)
  let country_ids = new Uint16Array(total)
  let growth = new Float32Array(total)
  let key_buf = new Uint8Array(total_key_bytes)
  let key_offsets = new Uint32Array(total + 1)
  let name_buf = new Uint8Array(total_name_bytes)
  let name_offsets = new Uint32Array(total + 1)
  let pops = new Float32Array(total)
  let region_ids = new Uint16Array(total)
  let state_ids = new Int32Array(total)
  let cap_color_by_idx = new Map<number, string>()
  let cap_name_by_idx = new Map<number, string>()
  let other_by_idx = new Map<number, string[]>()

  let cur_idx = 0
  let cur_kb = 0
  let cur_nb = 0

  for (let s = 0; s < slices.length; s++) {
    let sl = slices[s]
    let cnt = sl.count
    if (cnt === 0)
      continue

    let c_remap = new Uint16Array(sl.country_dict.length)
    for (let i = 0; i < sl.country_dict.length; i++) {
      let cs = sl.country_dict[i]
      let mapped = country_map.get(cs)
      if (mapped === undefined) {
        mapped = country_dict.length < 65535 ? country_dict.length : 65535
        if (mapped < 65535) {
          country_dict.push(cs)
          country_map.set(cs, mapped)
        }
      }
      c_remap[i] = mapped
    }

    let r_remap = new Uint16Array(sl.region_dict.length)
    for (let i = 0; i < sl.region_dict.length; i++) {
      let rs = sl.region_dict[i]
      let mapped = region_map.get(rs)
      if (mapped === undefined) {
        mapped = region_dict.length < 65535 ? region_dict.length : 65535
        if (mapped < 65535) {
          region_dict.push(rs)
          region_map.set(rs, mapped)
        }
      }
      r_remap[i] = mapped
    }

    coords.set(sl.coords, cur_idx*2)
    pops.set(sl.pops, cur_idx)
    growth.set(sl.growth, cur_idx)
    if (sl.cap_state_id_by_idx) {
      state_ids.fill(-1, cur_idx, cur_idx + cnt)
      for (let [k, v] of sl.cap_state_id_by_idx)
        state_ids[cur_idx + k] = v
    } else if (sl.state_ids.length >= cnt) {
      state_ids.set(sl.state_ids, cur_idx)
    } else {
      state_ids.fill(-1, cur_idx, cur_idx + cnt)
    }
    capitals.set(sl.capitals, cur_idx)
    key_buf.set(sl.key_buf, cur_kb)
    name_buf.set(sl.name_buf, cur_nb)

    for (let i = 0; i < cnt; i++) {
      key_offsets[cur_idx + i] = cur_kb + sl.key_offsets[i]
      name_offsets[cur_idx + i] = cur_nb + sl.name_offsets[i]
      let cid = sl.country_ids[i]
      country_ids[cur_idx + i] = cid < c_remap.length ? c_remap[cid] : 65535
      let rid = sl.region_ids[i]
      region_ids[cur_idx + i] = rid < r_remap.length ? r_remap[rid] : 65535
    }

    for (let [k, v] of sl.cap_color_by_idx)
      cap_color_by_idx.set(cur_idx + k, v)
    for (let [k, v] of sl.cap_name_by_idx)
      cap_name_by_idx.set(cur_idx + k, v)
    for (let [k, v] of sl.other_by_idx)
      other_by_idx.set(cur_idx + k, v)

    cur_idx += cnt
    cur_kb += sl.key_buf.byteLength
    cur_nb += sl.name_buf.byteLength
  }

  key_offsets[cur_idx] = cur_kb
  name_offsets[cur_idx] = cur_nb

  return {
    cap_color_by_idx,
    cap_name_by_idx,
    capitals,
    coords,
    count: cur_idx,
    country_dict,
    country_ids,
    growth,
    key_buf,
    key_offsets,
    name_buf,
    name_offsets,
    other_by_idx,
    pops,
    region_dict,
    region_ids,
    state_ids,
  }
}


/**
 * Builds the 2-level spatial index (`10°x10°` macro + `2°x2°` fine cells) over a `StadesterColumnarSlice`
 * sorted descending by population per cell (with active capitals grouped first).
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {Uint8Array} arg1_is_cap
 *
 * @returns {ColumnarSpatialGrid}
 */
export function buildColumnarSpatialGrid (
  arg0_slice: StadesterColumnarSlice,
  arg1_is_cap: Uint8Array
): ColumnarSpatialGrid {
  let is_cap = arg1_is_cap
  let slice = arg0_slice
  let n = slice.count

  let fine_has_cap = new Uint8Array(FINE_CELLS)
  let fine_lens = new Uint32Array(FINE_CELLS)
  let fine_max_lat = new Float32Array(FINE_CELLS)
  let fine_max_lon = new Float32Array(FINE_CELLS)
  let fine_max_pop = new Float64Array(FINE_CELLS)
  let fine_min_lat = new Float32Array(FINE_CELLS)
  let fine_min_len = new Uint8Array(FINE_CELLS)
  let fine_min_lon = new Float32Array(FINE_CELLS)
  let fine_offs = new Uint32Array(FINE_CELLS)
  let macro_counts = new Uint32Array(MACRO_CELLS)
  let macro_has_cap = new Uint8Array(MACRO_CELLS)
  let macro_max_pop = new Float64Array(MACRO_CELLS)

  if (n === 0) {
    return {
      cap_indices: new Uint32Array(0),
      fine_has_cap,
      fine_lens,
      fine_max_lat,
      fine_max_lon,
      fine_max_pop,
      fine_min_lat,
      fine_min_len,
      fine_min_lon,
      fine_offs,
      grid_coords: new Float32Array(0),
      grid_indices: new Uint32Array(0),
      grid_pops: new Float32Array(0),
      is_all_pop_desc: true,
      is_non_cap_desc: true,
      macro_counts,
      macro_has_cap,
      macro_max_pop,
    }
  }

  let cap_list: number[] = []
  let coords = slice.coords
  let is_all_pop_desc = true
  let is_non_cap_desc = true
  let pops = slice.pops
  let prev_all_pop = Infinity
  let prev_non_cap_pop = Infinity
  let used_fids: number[] = []
  let valid_count = 0

  if (tmp_city_fids.length < n)
    tmp_city_fids = new Int32Array(Math.max(n, tmp_city_fids.length*2))
  let city_fids = tmp_city_fids

  for (let i = 0; i < n; i++) {
    let lat = coords[i*2]
    let lon = coords[i*2 + 1]
    let pop = pops[i]
    if (lat !== lat || lon !== lon || pop !== pop || pop < 0.01 || lat === Infinity || lat === -Infinity || lon === Infinity || lon === -Infinity) {
      city_fids[i] = -1
      continue
    }

    let raw_cx = Math.floor((lon + 180)*0.5)
    let cx = raw_cx < 0 ? 0 : (raw_cx >= FINE_COLS ? FINE_COLS - 1 : raw_cx)
    let raw_cy = Math.floor((lat + 90)*0.5)
    let cy = raw_cy < 0 ? 0 : (raw_cy >= FINE_ROWS ? FINE_ROWS - 1 : raw_cy)
    let fid = cy*FINE_COLS + cx
    let mid = ((cy*0.2) | 0)*MACRO_COLS + ((cx*0.2) | 0)

    city_fids[i] = fid
    if (fine_lens[fid] === 0) {
      used_fids.push(fid)
      fine_min_lat[fid] = lat
      fine_max_lat[fid] = lat
      fine_min_lon[fid] = lon
      fine_max_lon[fid] = lon
      fine_min_len[fid] = 255
    } else {
      if (lat < fine_min_lat[fid])
        fine_min_lat[fid] = lat
      if (lat > fine_max_lat[fid])
        fine_max_lat[fid] = lat
      if (lon < fine_min_lon[fid])
        fine_min_lon[fid] = lon
      if (lon > fine_max_lon[fid])
        fine_max_lon[fid] = lon
    }
    fine_lens[fid]++
    macro_counts[mid]++
    valid_count++

    //Compute mathematically conservative lower bound on short_name.length for this fine cell
    if (fine_min_len[fid] > 1) {
      let eff_len = estimateConservativeMinLabelLen(slice, i)
      if (eff_len < fine_min_len[fid])
        fine_min_len[fid] = eff_len
    }

    if (pop > fine_max_pop[fid])
      fine_max_pop[fid] = pop
    if (pop > macro_max_pop[mid])
      macro_max_pop[mid] = pop
    if (pop > prev_all_pop)
      is_all_pop_desc = false
    prev_all_pop = pop
    if (is_cap[i] === 1) {
      fine_has_cap[fid] = 1
      macro_has_cap[mid] = 1
      cap_list.push(i)
    } else {
      if (pop > prev_non_cap_pop)
        is_non_cap_desc = false
      prev_non_cap_pop = pop
    }
  }

  if (cap_list.length > 1) {
    cap_list.sort((arg0_a, arg1_b) => {
      let diff = pops[arg1_b] - pops[arg0_a]
      return diff !== 0 ? diff : arg0_a - arg1_b
    })
  }
  let cap_indices = new Uint32Array(cap_list)

  let running = 0
  for (let u = 0; u < used_fids.length; u++) {
    let fid = used_fids[u]
    fine_offs[fid] = running
    tmp_cursors[fid] = running
    running += fine_lens[fid]
  }

  let grid_indices = new Uint32Array(valid_count)
  for (let i = 0; i < n; i++) {
    let fid = city_fids[i]
    if (fid !== -1)
      grid_indices[tmp_cursors[fid]++] = i
  }

  //Guarantee EVERY non-empty fine cell is strictly ordered (is_cap desc, pop desc) so k-way heaps need zero sorting
  for (let u = 0; u < used_fids.length; u++) {
    let fid = used_fids[u]
    let fl = fine_lens[fid]
    if (fl <= 1)
      continue
    let fo = fine_offs[fid]
    let has_c = fine_has_cap[fid] === 1

    if (!has_c) {
      let is_desc = true
      let prev_p = pops[grid_indices[fo]]
      for (let k = 1; k < fl; k++) {
        let p = pops[grid_indices[fo + k]]
        if (p > prev_p) {
          is_desc = false
          break
        }
        prev_p = p
      }
      if (!is_desc) {
        if (fl <= 32) {
          for (let a = 1; a < fl; a++) {
            let cur_i = grid_indices[fo + a]
            let cur_p = pops[cur_i]
            let b = a - 1
            for (; b >= 0 && pops[grid_indices[fo + b]] < cur_p; b--)
              grid_indices[fo + b + 1] = grid_indices[fo + b]
            grid_indices[fo + b + 1] = cur_i
          }
        } else {
          let bucket = grid_indices.subarray(fo, fo + fl)
          bucket.sort((arg0_a, arg1_b) => pops[arg1_b] - pops[arg0_a])
        }
      }
      continue
    }

    //Cell has capitals: preserve incoming descending order when possible while pulling capitals first
    let cap_items: number[] = []
    let non_items: number[] = []
    let is_cap_desc = true
    let is_non_desc = true
    let prev_cp = Infinity
    let prev_np = Infinity
    for (let k = 0; k < fl; k++) {
      let idx = grid_indices[fo + k]
      let p = pops[idx]
      if (is_cap[idx] === 1) {
        if (p > prev_cp)
          is_cap_desc = false
        prev_cp = p
        cap_items.push(idx)
      } else {
        if (p > prev_np)
          is_non_desc = false
        prev_np = p
        non_items.push(idx)
      }
    }
    if (!is_cap_desc && cap_items.length > 1)
      cap_items.sort((arg0_a, arg1_b) => pops[arg1_b] - pops[arg0_a])
    if (!is_non_desc && non_items.length > 1)
      non_items.sort((arg0_a, arg1_b) => pops[arg1_b] - pops[arg0_a])
    let pos_w = fo
    for (let k = 0; k < cap_items.length; k++)
      grid_indices[pos_w++] = cap_items[k]
    for (let k = 0; k < non_items.length; k++)
      grid_indices[pos_w++] = non_items[k]
  }

  let grid_coords = new Float32Array(valid_count*2)
  let grid_pops = new Float32Array(valid_count)
  for (let k = 0; k < valid_count; k++) {
    let idx = grid_indices[k]
    grid_pops[k] = pops[idx]
    grid_coords[k*2] = coords[idx*2]
    grid_coords[k*2 + 1] = coords[idx*2 + 1]
  }

  let grid_out: ColumnarSpatialGrid = {
    cap_indices,
    fine_has_cap,
    fine_lens,
    fine_max_lat,
    fine_max_lon,
    fine_max_pop,
    fine_min_lat,
    fine_min_len,
    fine_min_lon,
    fine_offs,
    grid_coords,
    grid_indices,
    grid_pops,
    is_all_pop_desc,
    is_non_cap_desc,
    macro_counts,
    macro_has_cap,
    macro_max_pop,
  }
  registerSliceSpatialGrid(slice, is_cap, grid_out)

  return grid_out
}


/**
 * Updates spatial grid capital presence flags after a fast borders-context capital reconciliation
 * without rebuilding the entire spatial index, re-partitioning only fine cells whose capital set changed
 * so every fine cell remains strictly ordered `(is_cap desc, pop desc)`.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {Uint8Array} arg1_is_cap
 * @param {ColumnarSpatialGrid} arg2_grid
 *
 * @returns {void}
 */
export function refreshColumnarGridCapitalFlags (
  arg0_slice: StadesterColumnarSlice,
  arg1_is_cap: Uint8Array,
  arg2_grid: ColumnarSpatialGrid
): void {
  let grid = arg2_grid
  let is_cap = arg1_is_cap
  let slice = arg0_slice
  let n = slice.count

  let cap_list: number[] = []
  let dirty_fids: number[] = []
  let prev_fine_cap = new Uint8Array(grid.fine_has_cap)
  grid.fine_has_cap.fill(0)
  grid.macro_has_cap.fill(0)

  let coords = slice.coords
  let is_non_cap_desc = true
  let pops = slice.pops
  let prev_non_cap_pop = Infinity
  for (let i = 0; i < n; i++) {
    let pop = pops[i]
    if (!Number.isFinite(pop) || pop < 0.01)
      continue
    let lat = coords[i*2]
    let lon = coords[i*2 + 1]
    if (!Number.isFinite(lat) || !Number.isFinite(lon))
      continue
    if (is_cap[i] !== 1) {
      if (pop > prev_non_cap_pop)
        is_non_cap_desc = false
      prev_non_cap_pop = pop
      continue
    }
    cap_list.push(i)
    let cx = Math.max(0, Math.min(FINE_COLS - 1, Math.floor((lon + 180)/2)))
    let cy = Math.max(0, Math.min(FINE_ROWS - 1, Math.floor((lat + 90)/2)))
    let fid = cy*FINE_COLS + cx
    if (grid.fine_has_cap[fid] === 0) {
      grid.fine_has_cap[fid] = 1
      let mid = Math.floor(cy/5)*MACRO_COLS + Math.floor(cx/5)
      grid.macro_has_cap[mid] = 1
      dirty_fids.push(fid)
    }
  }
  grid.is_non_cap_desc = is_non_cap_desc
  if (cap_list.length > 1) {
    cap_list.sort((arg0_a, arg1_b) => {
      let diff = pops[arg1_b] - pops[arg0_a]
      return diff !== 0 ? diff : arg0_a - arg1_b
    })
  }
  grid.cap_indices = new Uint32Array(cap_list)

  for (let fid = 0; fid < FINE_CELLS; fid++) {
    if (prev_fine_cap[fid] === 1 && grid.fine_has_cap[fid] === 0)
      dirty_fids.push(fid)
  }

  let gi = grid.grid_indices
  let g_coords = grid.grid_coords
  let g_pops = grid.grid_pops
  for (let u = 0; u < dirty_fids.length; u++) {
    let fid = dirty_fids[u]
    let fl = grid.fine_lens[fid]
    if (fl <= 1)
      continue
    let fo = grid.fine_offs[fid]
    let cap_items: number[] = []
    let non_items: number[] = []
    for (let k = 0; k < fl; k++) {
      let idx = gi[fo + k]
      if (is_cap[idx] === 1)
        cap_items.push(idx)
      else
        non_items.push(idx)
    }
    if (cap_items.length > 1) {
      cap_items.sort((arg0_a, arg1_b) => {
        let diff = pops[arg1_b] - pops[arg0_a]
        return diff !== 0 ? diff : arg0_a - arg1_b
      })
    }
    if (non_items.length > 1) {
      non_items.sort((arg0_a, arg1_b) => {
        let diff = pops[arg1_b] - pops[arg0_a]
        return diff !== 0 ? diff : arg0_a - arg1_b
      })
    }
    let pos_w = fo
    for (let k = 0; k < cap_items.length; k++) {
      let idx = cap_items[k]
      gi[pos_w] = idx
      g_pops[pos_w] = pops[idx]
      g_coords[pos_w*2] = coords[idx*2]
      g_coords[pos_w*2 + 1] = coords[idx*2 + 1]
      pos_w++
    }
    for (let k = 0; k < non_items.length; k++) {
      let idx = non_items[k]
      gi[pos_w] = idx
      g_pops[pos_w] = pops[idx]
      g_coords[pos_w*2] = coords[idx*2]
      g_coords[pos_w*2 + 1] = coords[idx*2 + 1]
      pos_w++
    }
  }

  if (dirty_fids.length > 0)
    invalidateSliceSubQuads(slice)
  registerSliceSpatialGrid(slice, is_cap, grid)
}


/**
 * Merges zoomed viewport slice + base slice up to `merge_cap`, deduplicating by key cleanly.
 *
 * @param {StadesterColumnarSlice} arg0_viewport
 * @param {StadesterColumnarSlice | null} arg1_base
 * @param {number} arg2_requested_max
 * @param {boolean} arg3_is_world_fetch
 * @param {boolean} [arg4_vp_is_complete=false]
 *
 * @returns {StadesterColumnarSlice}
 */
export function mergeColumnarActiveWithBase (
  arg0_viewport: StadesterColumnarSlice,
  arg1_base: StadesterColumnarSlice | null,
  arg2_requested_max: number,
  arg3_is_world_fetch: boolean,
  arg4_vp_is_complete: boolean = false
): StadesterColumnarSlice {
  let base = arg1_base
  let is_world = arg3_is_world_fetch
  let req_max = arg2_requested_max
  let vp = arg0_viewport

  if (!base || base.count === 0)
    return vp
  if (is_world && req_max > 0 && vp.count >= req_max)
    return vp
  if (is_world && req_max <= 0 && arg4_vp_is_complete && vp.count > 0)
    return vp
  if (vp.count === 0)
    return base

  let merge_cap: number
  if (req_max <= 0)
    merge_cap = 0
  else if (is_world)
    merge_cap = req_max
  else
    merge_cap = Math.max(req_max, vp.count) + Math.min(2000, base.count)

  //Bulk-preserve vp rows [0..vp_take) directly via TypedArray.set() and deduplicate base rows using a
  //zero-string-allocation raw UTF-8 FNV-1a open-addressing hash table.
  let vp_take = (merge_cap > 0 && vp.count > merge_cap) ? merge_cap : vp.count
  let vp_kbuf = vp.key_buf
  let vp_koffs = vp.key_offsets
  let base_kbuf = base.key_buf
  let base_koffs = base.key_offsets

  //Build open-addressing hash table over vp[0..vp_take) keys without decoding JS strings
  let tbl_sz = 1024
  let min_tbl = Math.max(1024, vp_take*2 + 64)
  for (; tbl_sz < min_tbl;)
    tbl_sz <<= 1
  if (merge_hash_slot_gen.length < tbl_sz) {
    merge_hash_slot_gen = new Uint32Array(tbl_sz)
    merge_hash_slot_idx = new Int32Array(tbl_sz)
    merge_hash_gen = 1
  } else {
    merge_hash_gen++
    if (merge_hash_gen >= 0xFFFFFFFE) {
      merge_hash_slot_gen.fill(0)
      merge_hash_gen = 1
    }
  }
  let h_gen = merge_hash_gen
  let h_mask = tbl_sz - 1
  let h_sgen = merge_hash_slot_gen
  let h_sidx = merge_hash_slot_idx

  for (let i = 0; i < vp_take; i++) {
    let ks = vp_koffs[i]
    let ke = vp_koffs[i + 1]
    let slot = hashUtf8Range(vp_kbuf, ks, ke) & h_mask
    for (; h_sgen[slot] === h_gen;)
      slot = (slot + 1) & h_mask
    h_sgen[slot] = h_gen
    h_sidx[slot] = i
  }

  let base_picked: number[] = []
  let base_extra_kb = 0
  let base_extra_nb = 0
  let base_noffs = base.name_offsets
  let max_base_extra = merge_cap > 0 ? Math.max(0, merge_cap - vp_take) : base.count

  if (max_base_extra > 0) {
    for (let i = 0; i < base.count; i++) {
      let bks = base_koffs[i]
      let bke = base_koffs[i + 1]
      let slot = hashUtf8Range(base_kbuf, bks, bke) & h_mask
      let dup = false
      for (; h_sgen[slot] === h_gen;) {
        let vi = h_sidx[slot]
        if (equalUtf8Range(base_kbuf, bks, bke, vp_kbuf, vp_koffs[vi], vp_koffs[vi + 1])) {
          dup = true
          break
        }
        slot = (slot + 1) & h_mask
      }
      if (!dup) {
        base_picked.push(i)
        base_extra_kb += bke - bks
        base_extra_nb += base_noffs[i + 1] - base_noffs[i]
        if (base_picked.length >= max_base_extra)
          break
      }
    }
  }

  let base_n = base_picked.length
  if (base_n === 0 && vp_take === vp.count)
    return vp

  let out_n = vp_take + base_n
  let vp_kb_len = vp_koffs[vp_take]
  let vp_nb_len = vp.name_offsets[vp_take]
  let tot_kb = vp_kb_len + base_extra_kb
  let tot_nb = vp_nb_len + base_extra_nb

  let capitals = new Uint8Array(out_n)
  let coords = new Float32Array(out_n*2)
  let country_dict: string[] = [...vp.country_dict]
  let country_ids = new Uint16Array(out_n)
  let country_map = new Map<string, number>()
  for (let i = 0; i < country_dict.length; i++)
    country_map.set(country_dict[i], i)
  let growth = new Float32Array(out_n)
  let key_buf = new Uint8Array(tot_kb)
  let key_offsets = new Uint32Array(out_n + 1)
  let name_buf = new Uint8Array(tot_nb)
  let name_offsets = new Uint32Array(out_n + 1)
  let pops = new Float32Array(out_n)
  let region_dict: string[] = [...vp.region_dict]
  let region_ids = new Uint16Array(out_n)
  let region_map = new Map<string, number>()
  for (let i = 0; i < region_dict.length; i++)
    region_map.set(region_dict[i], i)
  let state_ids = new Int32Array(out_n)
  let cap_color_by_idx = new Map<number, string>()
  let cap_name_by_idx = new Map<number, string>()
  let other_by_idx = new Map<number, string[]>()

  //1. Bulk memcpy vp prefix [0..vp_take) with native TypedArray.set()
  coords.set(vp.coords.subarray(0, vp_take*2), 0)
  pops.set(vp.pops.subarray(0, vp_take), 0)
  growth.set(vp.growth.subarray(0, vp_take), 0)
  capitals.set(vp.capitals.subarray(0, vp_take), 0)
  key_offsets.set(vp_koffs.subarray(0, vp_take), 0)
  name_offsets.set(vp.name_offsets.subarray(0, vp_take), 0)
  key_buf.set(vp_kbuf.subarray(0, vp_kb_len), 0)
  name_buf.set(vp.name_buf.subarray(0, vp_nb_len), 0)

  if (vp.cap_state_id_by_idx) {
    state_ids.fill(-1, 0, vp_take)
    for (let [k, v] of vp.cap_state_id_by_idx) {
      if (k < vp_take)
        state_ids[k] = v
    }
  } else if (vp.state_ids.length >= vp_take) {
    state_ids.set(vp.state_ids.subarray(0, vp_take), 0)
  } else {
    state_ids.fill(-1, 0, vp_take)
  }

  let vp_cids = vp.country_ids
  let vp_cdict_len = vp.country_dict.length
  let vp_c_u8 = vp_cids instanceof Uint8Array
  if (!vp_c_u8) {
    country_ids.set(vp_cids.subarray(0, vp_take), 0)
  } else {
    for (let i = 0; i < vp_take; i++) {
      let c = vp_cids[i]
      country_ids[i] = c < vp_cdict_len ? c : 65535
    }
  }

  let vp_rids = vp.region_ids
  let vp_rdict_len = vp.region_dict.length
  let vp_r_u8 = vp_rids instanceof Uint8Array
  if (!vp_r_u8) {
    region_ids.set(vp_rids.subarray(0, vp_take), 0)
  } else {
    for (let i = 0; i < vp_take; i++) {
      let r = vp_rids[i]
      region_ids[i] = r < vp_rdict_len ? r : 65535
    }
  }

  for (let [k, v] of vp.cap_color_by_idx) {
    if (k < vp_take)
      cap_color_by_idx.set(k, v)
  }
  for (let [k, v] of vp.cap_name_by_idx) {
    if (k < vp_take)
      cap_name_by_idx.set(k, v)
  }
  if (vp.other_by_idx.size > 0) {
    for (let [k, v] of vp.other_by_idx) {
      if (k < vp_take)
        other_by_idx.set(k, v)
    }
  }

  //2. Precompute dictionary remaps for base once (O(dict_size) instead of O(rows))
  let base_c_remap = new Uint16Array(base.country_dict.length)
  for (let i = 0; i < base.country_dict.length; i++) {
    let cs = base.country_dict[i]
    let mapped = country_map.get(cs)
    if (mapped === undefined) {
      mapped = country_dict.length < 65535 ? country_dict.length : 65535
      if (mapped < 65535) {
        country_dict.push(cs)
        country_map.set(cs, mapped)
      }
    }
    base_c_remap[i] = mapped
  }
  let base_r_remap = new Uint16Array(base.region_dict.length)
  for (let i = 0; i < base.region_dict.length; i++) {
    let rs = base.region_dict[i]
    let mapped = region_map.get(rs)
    if (mapped === undefined) {
      mapped = region_dict.length < 65535 ? region_dict.length : 65535
      if (mapped < 65535) {
        region_dict.push(rs)
        region_map.set(rs, mapped)
      }
    }
    base_r_remap[i] = mapped
  }

  //3. Append deduplicated base rows
  let base_nbuf = base.name_buf
  let base_cids = base.country_ids
  let base_rids = base.region_ids
  let base_coords = base.coords
  let base_pops = base.pops
  let base_growth = base.growth
  let base_caps = base.capitals
  let base_sid_map = base.cap_state_id_by_idx
  let base_sids = base.state_ids
  let base_cap_cols = base.cap_color_by_idx
  let base_cap_nms = base.cap_name_by_idx
  let base_has_other = base.other_by_idx.size > 0
  let base_other = base_has_other ? base.other_by_idx : null
  let k_cur = vp_kb_len
  let n_cur = vp_nb_len

  for (let x = 0; x < base_n; x++) {
    let i = vp_take + x
    let s_idx = base_picked[x]

    coords[i*2] = base_coords[s_idx*2]
    coords[i*2 + 1] = base_coords[s_idx*2 + 1]
    pops[i] = base_pops[s_idx]
    growth[i] = base_growth[s_idx]
    let is_c = base_caps[s_idx]
    capitals[i] = is_c
    state_ids[i] = is_c === 1
      ? (base_sid_map ? (base_sid_map.get(s_idx) ?? -1) : (s_idx < base_sids.length ? base_sids[s_idx] : -1))
      : -1

    let scid = base_cids[s_idx]
    country_ids[i] = scid < base_c_remap.length ? base_c_remap[scid] : 65535
    let srid = base_rids[s_idx]
    region_ids[i] = srid < base_r_remap.length ? base_r_remap[srid] : 65535

    if (is_c === 1) {
      let col = base_cap_cols.get(s_idx)
      if (col)
        cap_color_by_idx.set(i, col)
      let cname = base_cap_nms.get(s_idx)
      if (cname)
        cap_name_by_idx.set(i, cname)
    }
    if (base_other) {
      let on = base_other.get(s_idx)
      if (on)
        other_by_idx.set(i, on)
    }

    key_offsets[i] = k_cur
    let ks = base_koffs[s_idx]
    let ke = base_koffs[s_idx + 1]
    for (let b = ks; b < ke; b++)
      key_buf[k_cur++] = base_kbuf[b]

    name_offsets[i] = n_cur
    let ns = base_noffs[s_idx]
    let ne = base_noffs[s_idx + 1]
    for (let b = ns; b < ne; b++)
      name_buf[n_cur++] = base_nbuf[b]
  }
  key_offsets[out_n] = k_cur
  name_offsets[out_n] = n_cur

  return {
    cap_color_by_idx,
    cap_name_by_idx,
    capitals,
    coords,
    count: out_n,
    country_dict,
    country_ids,
    growth,
    key_buf,
    key_offsets,
    name_buf,
    name_offsets,
    other_by_idx,
    pops,
    region_dict,
    region_ids,
    state_ids,
  }
}


/**
 * Resolves a clicked/hovered `CityPoint` from an indexed `WorkerPickTable` (and shared `pickBase`)
 * without per-frame string copying or object allocation.
 *
 * @param {number} arg0_index
 * @param {any[]} arg1_points
 * @param {WorkerPickTable} [arg2_pick_table]
 *
 * @returns {CityPoint | null}
 */
export function resolveColumnarPickedCity (
  arg0_index: number,
  arg1_points: any[],
  arg2_pick_table?: WorkerPickTable
): CityPoint | null {
  //Convert from parameters
  let index = arg0_index
  let pick_table = arg2_pick_table
  let points = arg1_points

  //Guard clauses
  if (index < 0)
    return null
  if (points && index < points.length)
    return points[index]
  if (!pick_table)
    return null

  let pb = pick_table.pickBase
  let base_idx = pick_table.sliceIndices ? pick_table.sliceIndices[index] : index
  let row_count = pick_table.sliceIndices
    ? pick_table.sliceIndices.length
    : (pick_table.lats ? pick_table.lats.length : (pick_table.keys ? pick_table.keys.length : 0))
  if (index >= row_count)
    return null

  //Declare local instance variables
  let k_buf = pb ? pb.keyBuf : pick_table.keyBuf
  let k_offs = pb ? pb.keyOffsets : pick_table.keyOffsets
  let key_str = (k_buf && k_offs)
    ? decodeColumnarUtf8String(k_buf, k_offs, base_idx)
    : (pick_table.keys ? pick_table.keys[index] : '')
  if (!key_str)
    return null

  let n_buf = pb ? pb.nameBuf : pick_table.nameBuf
  let n_offs = pb ? pb.nameOffsets : pick_table.nameOffsets
  let name_str = (n_buf && n_offs)
    ? decodeColumnarUtf8String(n_buf, n_offs, base_idx)
    : (pick_table.names ? pick_table.names[index] : '')
  let is_cap = pick_table.isCapitalByIdx
    ? Boolean(pick_table.isCapitalByIdx[index])
    : Boolean(pick_table.isCapitals && pick_table.isCapitals[index])
  let cap_sid: number | string | undefined = undefined
  if (pick_table.capitalStateIdByIdx) {
    let sparse_sid = pick_table.capitalStateIdByIdx[index]
    if (sparse_sid !== undefined && sparse_sid !== -1)
      cap_sid = sparse_sid
  } else if (pick_table.capitalStateIds) {
    let raw_sid = pick_table.capitalStateIds[index]
    if (raw_sid !== -1)
      cap_sid = raw_sid
  }
  let cap_color = pick_table.capitalColorByIdx
    ? pick_table.capitalColorByIdx[index]
    : (pick_table.capitalColors ? (pick_table.capitalColors[index] || undefined) : undefined)
  let cap_of = pick_table.capitalOfByIdx
    ? pick_table.capitalOfByIdx[index]
    : (pick_table.capitalOfs ? (pick_table.capitalOfs[index] || undefined) : undefined)
  let c_ids = pb ? pb.countryIds : pick_table.countryIds
  let c_dict = pb ? pb.countryDict : pick_table.countryDict
  let cid = c_ids ? c_ids[base_idx] : 65535
  let country_str = (c_dict && cid !== 65535 && cid < c_dict.length)
    ? c_dict[cid]
    : (pick_table.countries ? (pick_table.countries[index] || undefined) : undefined)
  let r_ids = pb ? pb.regionIds : pick_table.regionIds
  let r_dict = pb ? pb.regionDict : pick_table.regionDict
  let rid = r_ids ? r_ids[base_idx] : 65535
  let region_str = (r_dict && rid !== 65535 && rid < r_dict.length)
    ? r_dict[rid]
    : (pick_table.regions ? (pick_table.regions[index] || undefined) : undefined)
  let lat_val = pb ? pb.coords[base_idx*2] : pick_table.lats![index]
  let lon_val = pb ? pb.coords[base_idx*2 + 1] : pick_table.lons![index]
  let growth_val = pb ? pb.growthRates[base_idx] : (pick_table.growthRates ? pick_table.growthRates[index] : 0)
  let pop_val = pb ? pb.populations[base_idx] : (pick_table.populations ? pick_table.populations[index] : 0)

  //Return statement
  return {
    capitalColor: cap_color,
    capitalOf: cap_of,
    capitalStateId: cap_sid,
    capital_color: cap_color,
    capital_state_id: cap_sid,
    capital_state_name: cap_of,
    coords: [lat_val, lon_val],
    country: country_str,
    growthRate: growth_val,
    id: key_str,
    isCapital: is_cap,
    is_capital: is_cap,
    key: key_str,
    name: name_str,
    population: pop_val,
    region: region_str,
  }
}


/**
 * Computes a complete FNV-1a signature over all placed labels, projection, year, and data generation
 * so any label text, capital state, colour, position, radius, or population change invalidates cached labels.
 *
 * @param {WorkerPlacedLabel[]} arg0_labels
 * @param {string} arg1_projection
 * @param {number} arg2_year
 * @param {number} arg3_data_gen
 *
 * @returns {string}
 */
export function computeFullLabelsSignature (
  arg0_labels: WorkerPlacedLabel[],
  arg1_projection: string,
  arg2_year: number,
  arg3_data_gen: number
): string {
  //Convert from parameters
  let data_gen = arg3_data_gen
  let labels = arg0_labels
  let projection = arg1_projection
  let year = arg2_year

  //Declare local instance variables
  let len = labels.length
  if (len === 0)
    return `${data_gen}:${year}:${projection}:0`

  let hash = 2166136261 >>> 0

  //Function body
  for (let i = 0; i < len; i++) {
    let lbl = labels[i]
    if (lbl.keyShortHash !== undefined) {
      hash ^= lbl.keyShortHash
      hash = Math.imul(hash, 16777619)
    } else {
      let k = lbl.key
      for (let c = 0; c < k.length; c++) {
        hash ^= k.charCodeAt(c)
        hash = Math.imul(hash, 16777619)
      }
      hash ^= 1
      hash = Math.imul(hash, 16777619)

      let sn = lbl.shortName
      for (let c = 0; c < sn.length; c++) {
        hash ^= sn.charCodeAt(c)
        hash = Math.imul(hash, 16777619)
      }
    }
    hash ^= lbl.isCapital ? 0x9E : 0x3D
    hash = Math.imul(hash, 16777619)

    let cc = lbl.capitalColor
    if (cc) {
      hash ^= ((cc[0] & 0xFF) | ((cc[1] & 0xFF) << 8) | ((cc[2] & 0xFF) << 16) | ((cc[3] & 0xFF) << 24))
    } else {
      hash ^= 0x51515151
    }
    hash = Math.imul(hash, 16777619)

    let qpx = Math.round((lbl.position[0] || 0)*1000)
    let qpy = Math.round((lbl.position[1] || 0)*1000)
    let qrad = Math.round((lbl.pixelRadius || 0)*10)
    let qpop = Math.round(lbl.population || 0)
    hash ^= qpx
    hash = Math.imul(hash, 16777619)
    hash ^= qpy
    hash = Math.imul(hash, 16777619)
    hash ^= qrad
    hash = Math.imul(hash, 16777619)
    hash ^= qpop
    hash = Math.imul(hash, 16777619)
  }

  //Return statement
  return `${data_gen}:${year}:${projection}:${len}:${(hash >>> 0).toString(16)}`
}
