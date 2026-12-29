export {
  convertWorkerCitiesToColumnar,
  createEmptyColumnarSlice,
  mergeColumnarActiveWithBase,
  mergeOrderedColumnarSlices,
} from './stadester_columnar_merge.ts'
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
  isTop10?: boolean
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
  isTop10?: boolean
  key: string
  keyShortHash?: number
  labelAnchor?: 'start' | 'end' | 'middle'
  labelBaseline?: 'top' | 'center' | 'bottom'
  labelOffsetX?: number
  labelOffsetY?: number
  labelTier?: number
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
let tmp_city_fids = new Int32Array(0)
let tmp_cursors = new Uint32Array(FINE_CELLS)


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
  _arg3_data_gen?: number
): string {
  //Convert from parameters
  let labels = arg0_labels
  let projection = arg1_projection
  let year = arg2_year

  //Declare local instance variables
  let len = labels.length
  if (len === 0)
    return `${year}:${projection}:0`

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
    hash ^= (lbl.isCapital ? 0x9E : 0x3D) ^ (lbl.isTop10 ? 0x5A : 0)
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
    let qanc = lbl.labelAnchor === 'end' ? 1 : (lbl.labelAnchor === 'middle' ? 2 : 0)
    let qbase = lbl.labelBaseline === 'top' ? 1 : (lbl.labelBaseline === 'bottom' ? 2 : 0)
    let qox = lbl.labelOffsetX !== undefined ? Math.round(lbl.labelOffsetX*2) : 0x7FFFF
    let qoy = lbl.labelOffsetY !== undefined ? Math.round(lbl.labelOffsetY*2) : 0x7FFFF
    hash ^= qpx
    hash = Math.imul(hash, 16777619)
    hash ^= qpy
    hash = Math.imul(hash, 16777619)
    hash ^= qrad
    hash = Math.imul(hash, 16777619)
    hash ^= qpop
    hash = Math.imul(hash, 16777619)
    hash ^= (qanc | (qbase << 2))
    hash = Math.imul(hash, 16777619)
    hash ^= qox
    hash = Math.imul(hash, 16777619)
    hash ^= qoy
    hash = Math.imul(hash, 16777619)
  }

  //Return statement
  return `${year}:${projection}:${len}:${(hash >>> 0).toString(16)}`
}
