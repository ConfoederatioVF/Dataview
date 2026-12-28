/**
 * High-speed direct binary-store Top-N settlement compiler for Overlay Graph annual city caches.
 *
 * Evaluates `BinaryDatasetStore` era-banded sorted TypedArrays directly with zero border-metadata
 * overhead and zero per-year object churn, producing identical Top-N settlement rankings and
 * historical names across 12 026 annual years in seconds.
 *
 * @module core/server/overlay_graph_cities_fast
 */

import { getPrimaryCityName } from '../framework/stadester/city_name_framework.ts'
import type { OverlayGraphCityFrame } from './overlay_graph_cache_types.ts'
import {
  FLAG_HAS_CAPITALS,
  FLAG_HAS_HIST_NAMES,
  FLAG_IS_BUGGED,
  getEraBandIndex,
  getStadesterModernMaxYear,
  readPackedString,
  resolveBinaryCityNameAtFrac,
  type BinaryDatasetStore,
} from './stadester_binary_format.ts'
import { interpolateBinaryPopulation } from './stadester_binary_queries.ts'
import { getBinaryDatasetStore } from './stadester_loader.ts'
import { isCoordInRegionMask, type CompiledRegionalRasterMask } from './overlay_graph_region_mask.ts'

export interface FastRegionalCityWriter {
  frames: OverlayGraphCityFrame[]
  key_idx_map: Map<string, number>
  keys: string[]
  mask: CompiledRegionalRasterMask
  name_idx_map: Map<string, number>
  names: string[]
  region_idx_map: Map<string, number>
  regions: string[]
  year_set: Set<number>
  years: number[]
}

interface FilteredBandSlice {
  idxs: Uint32Array
  pops: Float32Array
}


/**
 * Compiles global Top-N settlement frames directly from `BinaryDatasetStore`.
 * Returns `null` when no compiled binary store exists so the caller can fall back cleanly.
 *
 * @param {string} arg0_dataset
 * @param {number[]} arg1_years
 * @param {number} arg2_max_cities
 *
 * @returns {{ frames: OverlayGraphCityFrame[]; keys: string[]; names: string[]; regions: string[] } | null}
 */
export function compileFastBinaryCitiesGlobal (
  arg0_dataset: string,
  arg1_years: number[],
  arg2_max_cities: number
): { frames: OverlayGraphCityFrame[]; keys: string[]; names: string[]; regions: string[] } | null {
  //Convert from parameters
  let dataset = arg0_dataset
  let max_cities = Math.max(1, Math.trunc(arg2_max_cities))
  let years = arg1_years

  //Declare local instance variables
  let store = getBinaryDatasetStore(dataset)

  //Guard clauses
  if (!store || store.count === 0)
    return null

  let default_name_cache = new Map<number, string>()
  let frames: OverlayGraphCityFrame[] = new Array(years.length)
  let heap_idxs = new Int32Array(max_cities)
  let heap_pops = new Float64Array(max_cities)
  let key_cache = new Map<number, string>()
  let key_idx_map = new Map<string, number>()
  let keys: string[] = []
  let modern_max_year = getStadesterModernMaxYear()
  let name_idx_map = new Map<string, number>()
  let names: string[] = []
  let region_idx_map = new Map<string, number>()
  let regions: string[] = []
  let start_ms = Date.now()

  //Function body
  for (let i = 0; i < years.length; i++) {
    let yr = years[i]
    let era_idx = getEraBandIndex(yr)
    let heap_size = 0

    if (era_idx >= 0 && store.era_band_offs && store.era_band_offs.length > era_idx + 1) {
      heap_size = scanBandIntoMinHeap(
        store,
        store.era_city_indices,
        store.era_band_max_pop,
        store.era_band_offs[era_idx],
        store.era_band_offs[era_idx + 1],
        yr,
        modern_max_year,
        max_cities,
        heap_idxs,
        heap_pops
      )
    } else {
      heap_size = scanModernIntoMinHeap(
        store,
        yr,
        modern_max_year,
        max_cities,
        heap_idxs,
        heap_pops
      )
    }

    frames[i] = buildCityFrameFromHeap(
      store,
      yr,
      heap_idxs,
      heap_pops,
      heap_size,
      key_cache,
      default_name_cache,
      key_idx_map,
      keys,
      name_idx_map,
      names,
      region_idx_map,
      regions
    )

    if ((i + 1)%2000 === 0 || i === years.length - 1)
      console.log(`[OverlayGraphCompiler] Fast binary cities ${dataset}: ${i + 1}/${years.length} years (${((Date.now() - start_ms)/1000).toFixed(1)}s)`)
  }

  //Return statement
  return { frames, keys, names, regions }
}


/**
 * Compiles Top-N settlement frames for multiple regional presets directly from `BinaryDatasetStore`
 * by pre-filtering each era band once per regional polygon mask.
 * Returns `false` when no compiled binary store exists so the caller can fall back cleanly.
 *
 * @param {string} arg0_dataset
 * @param {number[]} arg1_union_years
 * @param {number} arg2_max_cities
 * @param {FastRegionalCityWriter[]} arg3_writers
 *
 * @returns {boolean}
 */
export function compileFastBinaryCitiesRegional (
  arg0_dataset: string,
  arg1_union_years: number[],
  arg2_max_cities: number,
  arg3_writers: FastRegionalCityWriter[]
): boolean {
  //Convert from parameters
  let dataset = arg0_dataset
  let max_cities = Math.max(1, Math.trunc(arg2_max_cities))
  let union_years = arg1_union_years
  let writers = arg3_writers

  //Declare local instance variables
  let store = getBinaryDatasetStore(dataset)

  //Guard clauses
  if (!store || store.count === 0)
    return false

  let default_name_cache = new Map<number, string>()
  let heap_idxs = new Int32Array(max_cities)
  let heap_pops = new Float64Array(max_cities)
  let key_cache = new Map<number, string>()
  let modern_max_year = getStadesterModernMaxYear()
  let start_ms = Date.now()
  let writer_bands: FilteredBandSlice[][] = new Array(writers.length)

  //Function body
  //Pre-filter the 5 historical era bands + modern global band once per regional mask
  let flags = store.flags
  let lat = store.lat
  let lon = store.lon
  let pop_len = store.pop_len
  let has_era_bands = Boolean(store.era_band_offs && store.era_band_offs.length >= 6)

  for (let w = 0; w < writers.length; w++) {
    let mask = writers[w].mask
    let in_mask = new Uint8Array(store.count)
    for (let idx = 0; idx < store.count; idx++) {
      if ((flags[idx] & FLAG_IS_BUGGED) !== 0 || pop_len[idx] === 0)
        continue
      if (isCoordInRegionMask(lat[idx], lon[idx], mask))
        in_mask[idx] = 1
    }

    let bands: FilteredBandSlice[] = new Array(6)
    for (let b = 0; b < 5; b++) {
      if (has_era_bands) {
        let b_start = store.era_band_offs[b]
        let b_end = store.era_band_offs[b + 1]
        let tmp_i: number[] = []
        let tmp_p: number[] = []
        for (let i = b_start; i < b_end; i++) {
          let cidx = store.era_city_indices[i]
          if (in_mask[cidx] !== 0) {
            tmp_i.push(cidx)
            tmp_p.push(store.era_band_max_pop[i])
          }
        }
        bands[b] = { idxs: Uint32Array.from(tmp_i), pops: Float32Array.from(tmp_p) }
      } else {
        bands[b] = { idxs: new Uint32Array(0), pops: new Float32Array(0) }
      }
    }

    let mod_i: number[] = []
    let mod_p: number[] = []
    for (let idx = 0; idx < store.count; idx++) {
      if (in_mask[idx] !== 0) {
        mod_i.push(idx)
        mod_p.push(store.max_pop[idx])
      }
    }
    bands[5] = { idxs: Uint32Array.from(mod_i), pops: Float32Array.from(mod_p) }
    writer_bands[w] = bands
  }

  for (let i = 0; i < union_years.length; i++) {
    let yr = union_years[i]
    let era_idx = getEraBandIndex(yr)
    let band_slot = (era_idx >= 0 && has_era_bands) ? era_idx : 5

    for (let w = 0; w < writers.length; w++) {
      let writer = writers[w]
      if (!writer.year_set.has(yr))
        continue

      let slice = writer_bands[w][band_slot]
      let heap_size = scanBandIntoMinHeap(
        store,
        slice.idxs,
        slice.pops,
        0,
        slice.idxs.length,
        yr,
        modern_max_year,
        max_cities,
        heap_idxs,
        heap_pops
      )

      let frame = buildCityFrameFromHeap(
        store,
        yr,
        heap_idxs,
        heap_pops,
        heap_size,
        key_cache,
        default_name_cache,
        writer.key_idx_map,
        writer.keys,
        writer.name_idx_map,
        writer.names,
        writer.region_idx_map,
        writer.regions
      )
      writer.years.push(yr)
      writer.frames.push(frame)
    }

    if ((i + 1)%2000 === 0 || i === union_years.length - 1)
      console.log(`[OverlayGraphRegionalCompiler] Fast binary cities ${i + 1}/${union_years.length} (yr=${yr}) (${((Date.now() - start_ms)/1000).toFixed(1)}s)`)
  }

  //Return statement
  return true
}


/**
 * Hydrates and interns the Top-N winners held in the min-heap into a compact `OverlayGraphCityFrame`.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_year
 * @param {Int32Array} arg2_heap_idxs
 * @param {Float64Array} arg3_heap_pops
 * @param {number} arg4_heap_size
 * @param {Map<number, string>} arg5_key_cache
 * @param {Map<number, string>} arg6_default_name_cache
 * @param {Map<string, number>} arg7_key_idx_map
 * @param {string[]} arg8_keys
 * @param {Map<string, number>} arg9_name_idx_map
 * @param {string[]} arg10_names
 * @param {Map<string, number>} arg11_region_idx_map
 * @param {string[]} arg12_regions
 *
 * @returns {OverlayGraphCityFrame}
 */
function buildCityFrameFromHeap (
  arg0_store: BinaryDatasetStore,
  arg1_year: number,
  arg2_heap_idxs: Int32Array,
  arg3_heap_pops: Float64Array,
  arg4_heap_size: number,
  arg5_key_cache: Map<number, string>,
  arg6_default_name_cache: Map<number, string>,
  arg7_key_idx_map: Map<string, number>,
  arg8_keys: string[],
  arg9_name_idx_map: Map<string, number>,
  arg10_names: string[],
  arg11_region_idx_map: Map<string, number>,
  arg12_regions: string[]
): OverlayGraphCityFrame {
  //Convert from parameters
  let default_name_cache = arg6_default_name_cache
  let heap_idxs = arg2_heap_idxs
  let heap_pops = arg3_heap_pops
  let heap_size = arg4_heap_size
  let key_cache = arg5_key_cache
  let key_idx_map = arg7_key_idx_map
  let keys = arg8_keys
  let name_idx_map = arg9_name_idx_map
  let names = arg10_names
  let region_idx_map = arg11_region_idx_map
  let regions = arg12_regions
  let store = arg0_store
  let year = arg1_year

  //Declare local instance variables
  let fk: number[] = []
  let fn: number[] = []
  let fp: number[] = []
  let fr: number[] = []
  let ranked: Array<{ idx: number; pop: number }> = new Array(heap_size)

  //Function body
  for (let i = 0; i < heap_size; i++)
    ranked[i] = { idx: heap_idxs[i], pop: heap_pops[i] }
  ranked.sort((arg0_a, arg1_b) => arg1_b.pop !== arg0_a.pop ? (arg1_b.pop - arg0_a.pop) : (arg0_a.idx - arg1_b.idx))

  for (let i = 0; i < ranked.length; i++) {
    let idx = ranked[i].idx
    let pop_num = Math.round(ranked[i].pop)
    if (pop_num <= 0)
      continue

    let def_name = default_name_cache.get(idx)
    if (def_name === undefined) {
      def_name = readPackedString(store.name_buf, store.name_offsets, idx).trim()
      default_name_cache.set(idx, def_name)
    }

    let key_str = key_cache.get(idx)
    if (key_str === undefined) {
      let raw_key = readPackedString(store.key_buf, store.key_offsets, idx).trim()
      let raw_id = raw_key ? '' : readPackedString(store.id_buf, store.id_offsets, idx).trim()
      key_str = raw_key || raw_id || def_name
      key_cache.set(idx, key_str)
    }

    let resolved_name = (store.flags[idx] & FLAG_HAS_HIST_NAMES) !== 0
      ? resolveBinaryCityNameAtFrac(store, idx, def_name, year)
      : def_name
    let primary_name = getPrimaryCityName(String(resolved_name || key_str).trim(), pop_num)
    let name_str = String(primary_name || key_str).trim()
    let raw_reg_idx = store.region_idx[idx]
    let region_str = (raw_reg_idx !== 65535 && raw_reg_idx < store.regions.length)
      ? String(store.regions[raw_reg_idx] || '').trim()
      : ''

    let k_idx = internLocalString(key_idx_map, keys, key_str)
    let n_idx = internLocalString(name_idx_map, names, name_str)
    let r_idx = region_str ? internLocalString(region_idx_map, regions, region_str) : -1

    fk.push(k_idx)
    fn.push(n_idx)
    fp.push(pop_num)
    fr.push(r_idx)
  }

  //Return statement
  return { k: fk, n: fn, p: fp, r: fr }
}


/**
 * Interns a string into a deduplicated table and returns its index.
 *
 * @param {Map<string, number>} arg0_map
 * @param {string[]} arg1_table
 * @param {string} arg2_value
 *
 * @returns {number}
 */
function internLocalString (
  arg0_map: Map<string, number>,
  arg1_table: string[],
  arg2_value: string
): number {
  //Convert from parameters
  let map = arg0_map
  let table = arg1_table
  let value = arg2_value

  //Declare local instance variables
  let existing = map.get(value)

  //Guard clauses
  if (existing !== undefined)
    return existing

  //Function body
  let idx = table.length
  table.push(value)
  map.set(value, idx)

  //Return statement
  return idx
}


/**
 * Pushes `(arg0_idx, arg1_pop)` into a fixed-capacity binary min-heap and returns the updated heap size.
 *
 * @param {number} arg0_idx
 * @param {number} arg1_pop
 * @param {number} arg2_max_size
 * @param {Int32Array} arg3_heap_idxs
 * @param {Float64Array} arg4_heap_pops
 * @param {number} arg5_heap_size
 *
 * @returns {number}
 */
function pushBoundedMinHeap (
  arg0_idx: number,
  arg1_pop: number,
  arg2_max_size: number,
  arg3_heap_idxs: Int32Array,
  arg4_heap_pops: Float64Array,
  arg5_heap_size: number
): number {
  //Convert from parameters
  let heap_idxs = arg3_heap_idxs
  let heap_pops = arg4_heap_pops
  let heap_size = arg5_heap_size
  let idx = arg0_idx
  let max_size = arg2_max_size
  let pop = arg1_pop

  //Function body
  if (heap_size >= max_size) {
    if (pop <= heap_pops[0])
      return heap_size
    heap_idxs[0] = idx
    heap_pops[0] = pop
    let cur = 0
    for (let z = 0; z < 32; z++) {
      let l = (cur << 1) + 1
      let r = l + 1
      let smallest = cur
      if (l < heap_size && heap_pops[l] < heap_pops[smallest])
        smallest = l
      if (r < heap_size && heap_pops[r] < heap_pops[smallest])
        smallest = r
      if (smallest === cur)
        break
      let tmp_i = heap_idxs[cur]
      let tmp_p = heap_pops[cur]
      heap_idxs[cur] = heap_idxs[smallest]
      heap_pops[cur] = heap_pops[smallest]
      heap_idxs[smallest] = tmp_i
      heap_pops[smallest] = tmp_p
      cur = smallest
    }
    return heap_size
  }

  let cur = heap_size
  heap_idxs[cur] = idx
  heap_pops[cur] = pop
  heap_size++
  for (let z = 0; cur > 0 && z < 32; z++) {
    let parent = (cur - 1) >> 1
    if (heap_pops[parent] <= heap_pops[cur])
      break
    let tmp_i = heap_idxs[cur]
    let tmp_p = heap_pops[cur]
    heap_idxs[cur] = heap_idxs[parent]
    heap_pops[cur] = heap_pops[parent]
    heap_idxs[parent] = tmp_i
    heap_pops[parent] = tmp_p
    cur = parent
  }

  //Return statement
  return heap_size
}


/**
 * Scans a descending-sorted `(band_idxs, band_pops)` slice with early min-heap floor pruning.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {Uint32Array} arg1_band_idxs
 * @param {Float32Array} arg2_band_pops
 * @param {number} arg3_start
 * @param {number} arg4_end
 * @param {number} arg5_year
 * @param {number} arg6_modern_max_year
 * @param {number} arg7_max_cities
 * @param {Int32Array} arg8_heap_idxs
 * @param {Float64Array} arg9_heap_pops
 *
 * @returns {number}
 */
function scanBandIntoMinHeap (
  arg0_store: BinaryDatasetStore,
  arg1_band_idxs: Uint32Array,
  arg2_band_pops: Float32Array,
  arg3_start: number,
  arg4_end: number,
  arg5_year: number,
  arg6_modern_max_year: number,
  arg7_max_cities: number,
  arg8_heap_idxs: Int32Array,
  arg9_heap_pops: Float64Array
): number {
  //Convert from parameters
  let band_end = arg4_end
  let band_idxs = arg1_band_idxs
  let band_pops = arg2_band_pops
  let band_start = arg3_start
  let heap_idxs = arg8_heap_idxs
  let heap_pops = arg9_heap_pops
  let max_cities = arg7_max_cities
  let modern_max_year = arg6_modern_max_year
  let store = arg0_store
  let year = arg5_year

  //Declare local instance variables
  let flags = store.flags
  let heap_size = 0
  let max_year = store.max_year
  let min_year = store.min_year
  let pop_len = store.pop_len
  let target_cal_year = Math.floor(year)

  //Function body
  for (let i = band_start; i < band_end; i++) {
    let mp = band_pops[i]
    if (mp < 0.01)
      break
    if (heap_size >= max_cities && mp <= heap_pops[0])
      break

    let idx = band_idxs[i]
    if ((flags[idx] & FLAG_IS_BUGGED) !== 0 || pop_len[idx] === 0)
      continue

    let start_yr = min_year[idx]
    let end_yr = max_year[idx]
    let is_in_range = (year >= start_yr && year <= end_yr) ||
      (end_yr >= 2015 && target_cal_year >= 2015 && target_cal_year <= modern_max_year) ||
      ((flags[idx] & FLAG_HAS_CAPITALS) !== 0 && end_yr >= 2008 && target_cal_year >= 2008 && target_cal_year <= modern_max_year)
    if (!is_in_range)
      continue

    let pop = interpolateBinaryPopulation(store, idx, year)
    if (pop < 0.01)
      continue

    heap_size = pushBoundedMinHeap(idx, pop, max_cities, heap_idxs, heap_pops, heap_size)
  }

  //Return statement
  return heap_size
}


/**
 * Scans the modern global `0..store.count-1` list (sorted descending by `store.max_pop`) with early pruning.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_year
 * @param {number} arg2_modern_max_year
 * @param {number} arg3_max_cities
 * @param {Int32Array} arg4_heap_idxs
 * @param {Float64Array} arg5_heap_pops
 *
 * @returns {number}
 */
function scanModernIntoMinHeap (
  arg0_store: BinaryDatasetStore,
  arg1_year: number,
  arg2_modern_max_year: number,
  arg3_max_cities: number,
  arg4_heap_idxs: Int32Array,
  arg5_heap_pops: Float64Array
): number {
  //Convert from parameters
  let heap_idxs = arg4_heap_idxs
  let heap_pops = arg5_heap_pops
  let max_cities = arg3_max_cities
  let modern_max_year = arg2_modern_max_year
  let store = arg0_store
  let year = arg1_year

  //Declare local instance variables
  let count = store.count
  let flags = store.flags
  let heap_size = 0
  let max_pop = store.max_pop
  let max_year = store.max_year
  let min_year = store.min_year
  let pop_len = store.pop_len
  let target_cal_year = Math.floor(year)

  //Function body
  for (let idx = 0; idx < count; idx++) {
    let mp = max_pop[idx]
    if (mp < 0.01)
      break
    if (heap_size >= max_cities && mp <= heap_pops[0])
      break
    if ((flags[idx] & FLAG_IS_BUGGED) !== 0 || pop_len[idx] === 0)
      continue

    let start_yr = min_year[idx]
    let end_yr = max_year[idx]
    let is_in_range = (year >= start_yr && year <= end_yr) ||
      (end_yr >= 2015 && target_cal_year >= 2015 && target_cal_year <= modern_max_year) ||
      ((flags[idx] & FLAG_HAS_CAPITALS) !== 0 && end_yr >= 2008 && target_cal_year >= 2008 && target_cal_year <= modern_max_year)
    if (!is_in_range)
      continue

    let pop = interpolateBinaryPopulation(store, idx, year)
    if (pop < 0.01)
      continue

    heap_size = pushBoundedMinHeap(idx, pop, max_cities, heap_idxs, heap_pops, heap_size)
  }

  //Return statement
  return heap_size
}
