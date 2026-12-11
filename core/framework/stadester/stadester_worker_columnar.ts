export {
  runColumnarViewportLayout,
  type ColumnarLayoutOutput,
  type ColumnarLayoutRequest,
} from './stadester_worker_layout.ts'
import type { CityPoint } from '../geopng/types.ts'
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
  capitalStateIds: Int32Array
  countries?: (string | null)[]
  countryDict?: string[]
  countryIds?: Uint16Array | Uint8Array
  growthRates?: Float32Array
  isCapitals: Uint8Array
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
  fine_has_cap: Uint8Array
  fine_lens: Uint32Array
  fine_max_pop: Float64Array
  fine_offs: Uint32Array
  grid_indices: Uint32Array
  macro_counts: Uint32Array
  macro_has_cap: Uint8Array
  macro_max_pop: Float64Array
}

let FINE_CELLS = 16200
let FINE_COLS = 180
let FINE_ROWS = 90
let MACRO_CELLS = 648
let MACRO_COLS = 36
let tmp_cursors = new Uint32Array(FINE_CELLS)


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
  let fine_max_pop = new Float64Array(FINE_CELLS)
  let fine_offs = new Uint32Array(FINE_CELLS)
  let macro_counts = new Uint32Array(MACRO_CELLS)
  let macro_has_cap = new Uint8Array(MACRO_CELLS)
  let macro_max_pop = new Float64Array(MACRO_CELLS)

  if (n === 0) {
    return {
      fine_has_cap,
      fine_lens,
      fine_max_pop,
      fine_offs,
      grid_indices: new Uint32Array(0),
      macro_counts,
      macro_has_cap,
      macro_max_pop,
    }
  }

  let coords = slice.coords
  let pops = slice.pops
  let cap_fids: number[] = []
  let used_fids: number[] = []
  let valid_count = 0

  for (let i = 0; i < n; i++) {
    let lat = coords[i*2]
    let lon = coords[i*2 + 1]
    let pop = pops[i]
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
      continue

    let cx = Math.max(0, Math.min(FINE_COLS - 1, Math.floor((lon + 180)/2)))
    let cy = Math.max(0, Math.min(FINE_ROWS - 1, Math.floor((lat + 90)/2)))
    let fid = cy*FINE_COLS + cx
    let mid = Math.floor(cy/5)*MACRO_COLS + Math.floor(cx/5)

    if (fine_lens[fid] === 0)
      used_fids.push(fid)
    fine_lens[fid]++
    macro_counts[mid]++
    valid_count++

    if (pop > fine_max_pop[fid])
      fine_max_pop[fid] = pop
    if (pop > macro_max_pop[mid])
      macro_max_pop[mid] = pop
    if (is_cap[i] === 1) {
      if (fine_has_cap[fid] === 0) {
        fine_has_cap[fid] = 1
        cap_fids.push(fid)
      }
      macro_has_cap[mid] = 1
    }
  }

  let running = 0
  for (let u = 0; u < used_fids.length; u++) {
    let fid = used_fids[u]
    fine_offs[fid] = running
    tmp_cursors[fid] = running
    running += fine_lens[fid]
  }

  let grid_indices = new Uint32Array(valid_count)
  for (let i = 0; i < n; i++) {
    let lat = coords[i*2]
    let lon = coords[i*2 + 1]
    let pop = pops[i]
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
      continue
    let cx = Math.max(0, Math.min(FINE_COLS - 1, Math.floor((lon + 180)/2)))
    let cy = Math.max(0, Math.min(FINE_ROWS - 1, Math.floor((lat + 90)/2)))
    let fid = cy*FINE_COLS + cx
    grid_indices[tmp_cursors[fid]++] = i
  }

  for (let u = 0; u < cap_fids.length; u++) {
    let fid = cap_fids[u]
    let fl = fine_lens[fid]
    if (fl <= 1)
      continue
    let fo = fine_offs[fid]
    //Preserve incoming descending-pop order while pulling is_cap === 1 entries to the front without TypedArray.sort overhead
    let cap_items: number[] = []
    let non_items: number[] = []
    let is_desc = true
    let prev_pop = Infinity
    for (let k = 0; k < fl; k++) {
      let idx = grid_indices[fo + k]
      let p = pops[idx]
      if (p > prev_pop)
        is_desc = false
      prev_pop = p
      if (is_cap[idx] === 1)
        cap_items.push(idx)
      else
        non_items.push(idx)
    }
    if (is_desc) {
      let pos_w = fo
      for (let k = 0; k < cap_items.length; k++)
        grid_indices[pos_w++] = cap_items[k]
      for (let k = 0; k < non_items.length; k++)
        grid_indices[pos_w++] = non_items[k]
    } else {
      let bucket = grid_indices.subarray(fo, fo + fl)
      bucket.sort((arg0_a, arg1_b) => {
        let ac = is_cap[arg0_a]
        let bc = is_cap[arg1_b]
        if (ac !== bc)
          return bc - ac
        return pops[arg1_b] - pops[arg0_a]
      })
    }
  }

  return {
    fine_has_cap,
    fine_lens,
    fine_max_pop,
    fine_offs,
    grid_indices,
    macro_counts,
    macro_has_cap,
    macro_max_pop,
  }
}


/**
 * Updates spatial grid capital presence flags after a fast borders-context capital reconciliation
 * without rebuilding or re-sorting the entire spatial index.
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

  grid.fine_has_cap.fill(0)
  grid.macro_has_cap.fill(0)

  let coords = slice.coords
  let pops = slice.pops
  for (let i = 0; i < n; i++) {
    if (is_cap[i] !== 1 || pops[i] < 0.01)
      continue
    let lat = coords[i*2]
    let lon = coords[i*2 + 1]
    if (!Number.isFinite(lat) || !Number.isFinite(lon))
      continue
    let cx = Math.max(0, Math.min(FINE_COLS - 1, Math.floor((lon + 180)/2)))
    let cy = Math.max(0, Math.min(FINE_ROWS - 1, Math.floor((lat + 90)/2)))
    let fid = cy*FINE_COLS + cx
    if (grid.fine_has_cap[fid] === 0) {
      grid.fine_has_cap[fid] = 1
      let mid = Math.floor(cy/5)*MACRO_COLS + Math.floor(cx/5)
      grid.macro_has_cap[mid] = 1
    }
  }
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

  let seen_keys = new Set<string>()
  let picked: Array<{ idx: number; is_vp: boolean }> = []

  for (let i = 0; i < vp.count; i++) {
    let k = decodeColumnarUtf8String(vp.key_buf, vp.key_offsets, i)
    if (!seen_keys.has(k)) {
      seen_keys.add(k)
      picked.push({ idx: i, is_vp: true })
      if (merge_cap > 0 && picked.length >= merge_cap)
        break
    }
  }

  if (merge_cap <= 0 || picked.length < merge_cap) {
    for (let i = 0; i < base.count; i++) {
      let k = decodeColumnarUtf8String(base.key_buf, base.key_offsets, i)
      if (!seen_keys.has(k)) {
        seen_keys.add(k)
        picked.push({ idx: i, is_vp: false })
        if (merge_cap > 0 && picked.length >= merge_cap)
          break
      }
    }
  }

  let out_n = picked.length
  let vp_kb = vp.key_offsets
  let vp_nb = vp.name_offsets
  let bs_kb = base.key_offsets
  let bs_nb = base.name_offsets
  let tot_kb = 0
  let tot_nb = 0
  for (let i = 0; i < out_n; i++) {
    let p = picked[i]
    let ko = p.is_vp ? vp_kb : bs_kb
    let no = p.is_vp ? vp_nb : bs_nb
    tot_kb += ko[p.idx + 1] - ko[p.idx]
    tot_nb += no[p.idx + 1] - no[p.idx]
  }

  let capitals = new Uint8Array(out_n)
  let coords = new Float32Array(out_n*2)
  let country_dict: string[] = []
  let country_ids = new Uint16Array(out_n)
  let country_map = new Map<string, number>()
  let growth = new Float32Array(out_n)
  let key_buf = new Uint8Array(tot_kb)
  let key_offsets = new Uint32Array(out_n + 1)
  let name_buf = new Uint8Array(tot_nb)
  let name_offsets = new Uint32Array(out_n + 1)
  let pops = new Float32Array(out_n)
  let region_dict: string[] = []
  let region_ids = new Uint16Array(out_n)
  let region_map = new Map<string, number>()
  let state_ids = new Int32Array(out_n)
  let cap_color_by_idx = new Map<number, string>()
  let cap_name_by_idx = new Map<number, string>()
  let other_by_idx = new Map<number, string[]>()

  let k_cur = 0
  let n_cur = 0
  for (let i = 0; i < out_n; i++) {
    let p = picked[i]
    let src = p.is_vp ? vp : base
    let s_idx = p.idx

    coords[i*2] = src.coords[s_idx*2]
    coords[i*2 + 1] = src.coords[s_idx*2 + 1]
    pops[i] = src.pops[s_idx]
    growth[i] = src.growth[s_idx]
    capitals[i] = src.capitals[s_idx]
    state_ids[i] = src.cap_state_id_by_idx
      ? (src.cap_state_id_by_idx.get(s_idx) ?? -1)
      : (s_idx < src.state_ids.length ? src.state_ids[s_idx] : -1)

    let scid = src.country_ids[s_idx]
    if (scid !== 65535 && scid < src.country_dict.length) {
      let cs = src.country_dict[scid]
      let mapped = country_map.get(cs)
      if (mapped === undefined) {
        mapped = country_dict.length < 65535 ? country_dict.length : 65535
        if (mapped < 65535) {
          country_dict.push(cs)
          country_map.set(cs, mapped)
        }
      }
      country_ids[i] = mapped
    } else {
      country_ids[i] = 65535
    }

    let srid = src.region_ids[s_idx]
    if (srid !== 65535 && srid < src.region_dict.length) {
      let rs = src.region_dict[srid]
      let mapped = region_map.get(rs)
      if (mapped === undefined) {
        mapped = region_dict.length < 65535 ? region_dict.length : 65535
        if (mapped < 65535) {
          region_dict.push(rs)
          region_map.set(rs, mapped)
        }
      }
      region_ids[i] = mapped
    } else {
      region_ids[i] = 65535
    }

    let col = src.cap_color_by_idx.get(s_idx)
    if (col)
      cap_color_by_idx.set(i, col)
    let cname = src.cap_name_by_idx.get(s_idx)
    if (cname)
      cap_name_by_idx.set(i, cname)
    let on = src.other_by_idx.get(s_idx)
    if (on)
      other_by_idx.set(i, on)

    key_offsets[i] = k_cur
    let ks = src.key_offsets[s_idx]
    let ke = src.key_offsets[s_idx + 1]
    for (let b = ks; b < ke; b++)
      key_buf[k_cur++] = src.key_buf[b]

    name_offsets[i] = n_cur
    let ns = src.name_offsets[s_idx]
    let ne = src.name_offsets[s_idx + 1]
    for (let b = ns; b < ne; b++)
      name_buf[n_cur++] = src.name_buf[b]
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
  let is_cap = Boolean(pick_table.isCapitals[index])
  let raw_sid = pick_table.capitalStateIds[index]
  let cap_sid = raw_sid !== -1 ? raw_sid : undefined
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
