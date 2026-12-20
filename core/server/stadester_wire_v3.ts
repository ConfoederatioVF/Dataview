import {
  FINE_GRID_COLS,
  FINE_GRID_ROWS,
  FLAG_HAS_CAPITALS,
  FLAG_IS_BUGGED,
  MACRO_GRID_COLS,
  getEraBandIndex,
  getStadesterModernMaxYear,
  type BinaryDatasetStore,
} from './stadester_binary_format.ts'
import { getCachedActiveCapitalStateIdsForYear } from './stadester_store_accel.ts'
import type { StadesterQueryOptions } from './stadester_types.ts'
import {
  fastComputeGrowthRate,
  fastInterpolatePopulation,
  getOrCreateYearSpatialSnapshot,
  scheduleYearSpatialPrewarm,
  selectBBoxNonCapsFromSnapshot,
} from './stadester_year_snapshot.ts'
export {
  fastComputeGrowthRate,
  fastInterpolatePopulation,
}
export {
  packSelectionSliceToStadwir3,
  queryStadwir3Buffer,
  streamStadwir3AtYear,
} from './stadester_wire_v3_pack.ts'

export let WIRE_V3_MAGIC = 'STADWIR3'

export interface AuthCapitalEntry {
  area?: number
  city_idx?: number
  color?: string
  name?: string
  state_id?: number | string
}

export interface BinaryCitySelection {
  auth_cap_by_idx: Map<number, AuthCapitalEntry>
  count: number
  idxs: Uint32Array
  is_cap: Uint8Array
  pops: Float64Array
  sid_by_idx: Map<number, number>
}

//Module-scoped reusable generation & radix scratch buffers to eliminate per-query Set/array churn
let bbox_spatial_index_cache = new WeakMap<BinaryDatasetStore, Map<string, Uint32Array>>()
let radix_buf = new ArrayBuffer(4)
let radix_counts = new Uint32Array(256)
let radix_f32 = new Float32Array(radix_buf)
let radix_keys = new Uint32Array(0)
let radix_tmp_keys = new Uint32Array(0)
let radix_tmp_ord = new Uint32Array(0)
let radix_u32 = new Uint32Array(radix_buf)
let seen_cap_gen = 1
let seen_cap_stamp = new Uint32Array(0)
let seen_heap_gen = 1
let seen_heap_stamp = new Uint32Array(0)


/**
 * Sorts index array `order` descending by positive finite `pops` using O(N) 32-bit IEEE-754 radix passes
 * for large inputs (`n > 2000`), refining Float32-equal ties in Float64 cleanly.
 */
function sortIndicesDescByPop (arg0_order: Uint32Array, arg1_pops: Float64Array): void {
  let n = arg0_order.length
  let pops = arg1_pops

  if (n <= 2000) {
    arg0_order.sort((arg0_a, arg1_b) => pops[arg1_b] - pops[arg0_a])
    return
  }

  if (radix_keys.length < n) {
    radix_keys = new Uint32Array(n)
    radix_tmp_ord = new Uint32Array(n)
    radix_tmp_keys = new Uint32Array(n)
  }

  let keys = radix_keys.subarray(0, n)
  for (let i = 0; i < n; i++) {
    radix_f32[0] = pops[arg0_order[i]]
    keys[i] = (radix_u32[0] ^ 0xFFFFFFFF) >>> 0
  }

  let counts = radix_counts
  let tmp_ord = radix_tmp_ord.subarray(0, n)
  let tmp_keys = radix_tmp_keys.subarray(0, n)
  let src_ord: Uint32Array = arg0_order
  let dst_ord: Uint32Array = tmp_ord
  let src_keys: Uint32Array = keys
  let dst_keys: Uint32Array = tmp_keys

  for (let shift = 0; shift < 32; shift += 8) {
    counts.fill(0)
    for (let i = 0; i < n; i++)
      counts[(src_keys[i] >>> shift) & 0xFF]++

    let sum = 0
    for (let b = 0; b < 256; b++) {
      let c = counts[b]
      counts[b] = sum
      sum += c
    }

    for (let i = 0; i < n; i++) {
      let k = src_keys[i]
      let bucket = (k >>> shift) & 0xFF
      let pos = counts[bucket]++
      dst_ord[pos] = src_ord[i]
      dst_keys[pos] = k
    }

    let sw_ord = src_ord
    src_ord = dst_ord
    dst_ord = sw_ord
    let sw_keys = src_keys
    src_keys = dst_keys
    dst_keys = sw_keys
  }

  //After 4 passes, src_ord === arg0_order! Refine any equal-Float32 tie spans by Float64 value
  for (let i = 1; i < n; i++) {
    if (src_keys[i] === src_keys[i - 1]) {
      let start = i - 1
      let key_v = src_keys[start]
      for (; i < n && src_keys[i] === key_v;)
        i++
      if (i - start > 1) {
        for (let a = start + 1; a < i; a++) {
          let cur_o = arg0_order[a]
          let cur_p = pops[cur_o]
          let b = a - 1
          for (; b >= start && pops[arg0_order[b]] < cur_p; b--)
            arg0_order[b + 1] = arg0_order[b]
          arg0_order[b + 1] = cur_o
        }
      }
    }
  }
}


/**
 * Ensures generation-stamped Uint32Array lookup masks match at least `store.count`.
 *
 * @param {number} arg0_count
 *
 * @returns {void}
 */
function ensureStampCapacity (arg0_count: number): void {
  //Convert from parameters
  let count = arg0_count

  //Function body
  if (seen_cap_stamp.length < count) {
    seen_cap_stamp = new Uint32Array(count)
    seen_cap_gen = 1
  } else {
    seen_cap_gen++
    if (seen_cap_gen >= 0xFFFFFFFE) {
      seen_cap_stamp.fill(0)
      seen_cap_gen = 1
    }
  }

  if (seen_heap_stamp.length < count) {
    seen_heap_stamp = new Uint32Array(count)
    seen_heap_gen = 1
  } else {
    seen_heap_gen++
    if (seen_heap_gen >= 0xFFFFFFFE) {
      seen_heap_stamp.fill(0)
      seen_heap_gen = 1
    }
  }
}


/**
 * Builds a single-pass, window-peak-sorted candidate list for a bounding box across `[arg2_start_year, arg3_end_year]`.
 * Each city's `peaks[i]` is a mathematically exact upper bound on its interpolated population anywhere in the window,
 * allowing multi-year `STADTL01` timeline packs to terminate top-K scans ~30-100x faster than scanning all-time `max_pop`.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {[number, number, number, number]} arg1_bbox
 * @param {number} arg2_start_year
 * @param {number} arg3_end_year
 * @param {number} arg4_min_pop
 *
 * @returns {{ count: number; idxs: Uint32Array; peaks: Float64Array }}
 */
export function buildWindowBBoxCandidates (
  arg0_store: BinaryDatasetStore,
  arg1_bbox: [number, number, number, number],
  arg2_start_year: number,
  arg3_end_year: number,
  arg4_min_pop: number
): { count: number; idxs: Uint32Array; peaks: Float64Array } {
  //Convert from parameters
  let b0 = arg1_bbox[0]
  let b1 = arg1_bbox[1]
  let b2 = arg1_bbox[2]
  let b3 = arg1_bbox[3]
  let end_y = arg3_end_year
  let min_pop = arg4_min_pop
  let start_y = arg2_start_year
  let store = arg0_store

  //Declare local instance variables
  let b_wrap = b0 > b2
  let flags_arr = store.flags
  let lat_arr = store.lat
  let lon_arr = store.lon
  let max_yr_arr = store.max_year
  let min_yr_arr = store.min_year
  let pop_len_arr = store.pop_len
  let pop_off_arr = store.pop_offset
  let pop_vals = store.pop_vals
  let pop_years = store.pop_years

  let bbox_key = `${b0.toFixed(2)},${b1.toFixed(2)},${b2.toFixed(2)},${b3.toFixed(2)}`
  let store_bbox_map = bbox_spatial_index_cache.get(store)
  if (!store_bbox_map) {
    store_bbox_map = new Map<string, Uint32Array>()
    bbox_spatial_index_cache.set(store, store_bbox_map)
  }
  let bbox_cities = store_bbox_map.get(bbox_key)
  if (!bbox_cities) {
    let min_cy = Math.max(0, Math.min(FINE_GRID_ROWS - 1, Math.floor((b1 + 90)/2)))
    let max_cy = Math.max(0, Math.min(FINE_GRID_ROWS - 1, Math.floor((b3 + 90)/2)))
    let lon_ranges: Array<[number, number]> = !b_wrap
      ? [[Math.max(0, Math.floor((b0 + 180)/2)), Math.min(FINE_GRID_COLS - 1, Math.floor((b2 + 180)/2))]]
      : [[Math.max(0, Math.floor((b0 + 180)/2)), FINE_GRID_COLS - 1], [0, Math.min(FINE_GRID_COLS - 1, Math.floor((b2 + 180)/2))]]
    let min_my = Math.floor(min_cy/5)
    let max_my = Math.floor(max_cy/5)
    let sp_cap = 16384
    let sp_idxs = new Uint32Array(sp_cap)
    let sp_len = 0

    for (let my = min_my; my <= max_my; my++) {
      let cy_lo = Math.max(min_cy, my*5)
      let cy_hi = Math.min(max_cy, my*5 + 4)

      for (let r = 0; r < lon_ranges.length; r++) {
        let range_cx0 = lon_ranges[r][0]
        let range_cx1 = lon_ranges[r][1]
        let min_mx = Math.floor(range_cx0/5)
        let max_mx = Math.floor(range_cx1/5)

        for (let mx = min_mx; mx <= max_mx; mx++) {
          let mid = my*MACRO_GRID_COLS + mx
          if (store.macro_counts[mid] === 0)
            continue

          let cx_lo = Math.max(range_cx0, mx*5)
          let cx_hi = Math.min(range_cx1, mx*5 + 4)
          for (let cy = cy_lo; cy <= cy_hi; cy++) {
            let row_off = cy*FINE_GRID_COLS
            for (let cx = cx_lo; cx <= cx_hi; cx++) {
              let cid = row_off + cx
              let c_len = store.fine_lens[cid]
              if (c_len === 0)
                continue

              let c_off = store.fine_offs[cid]
              for (let i = 0; i < c_len; i++) {
                let idx = store.cell_city_indices[c_off + i]
                if ((flags_arr[idx] & FLAG_IS_BUGGED) !== 0 || pop_len_arr[idx] === 0)
                  continue
                let c_lat = lat_arr[idx]
                let c_lon = lon_arr[idx]
                if (!b_wrap) {
                  if (c_lon < b0 || c_lon > b2 || c_lat < b1 || c_lat > b3)
                    continue
                } else {
                  if ((c_lon < b0 && c_lon > b2) || c_lat < b1 || c_lat > b3)
                    continue
                }
                if (sp_len >= sp_cap) {
                  let next_sp = new Uint32Array(sp_cap*2)
                  next_sp.set(sp_idxs)
                  sp_idxs = next_sp
                  sp_cap *= 2
                }
                sp_idxs[sp_len++] = idx
              }
            }
          }
        }
      }
    }
    bbox_cities = sp_idxs.subarray(0, sp_len)
    if (store_bbox_map.size >= 16) {
      let oldest_bk = store_bbox_map.keys().next().value
      if (oldest_bk !== undefined)
        store_bbox_map.delete(oldest_bk)
    }
    store_bbox_map.set(bbox_key, bbox_cities)
  }

  let modern_max_year = getStadesterModernMaxYear()
  let sp_n = bbox_cities.length
  let cap = Math.max(1024, Math.min(sp_n, 16384))
  let raw_idxs = new Uint32Array(cap)
  let raw_peaks = new Float64Array(cap)
  let raw_len = 0

  //Function body
  for (let i = 0; i < sp_n; i++) {
    let idx = bbox_cities[i]
    if (store.max_pop[idx] < min_pop)
      continue
    let sy = min_yr_arr[idx]
    let ey = max_yr_arr[idx]
    let in_win = (sy <= end_y && ey >= start_y) ||
      (ey >= 2015 && end_y >= 2015 && start_y <= modern_max_year) ||
      ((flags_arr[idx] & FLAG_HAS_CAPITALS) !== 0 && ey >= 2008 && end_y >= 2008 && start_y <= modern_max_year)
    if (!in_win)
      continue

    let p_off = pop_off_arr[idx]
    let p_len = pop_len_arr[idx]
    let p_end = p_off + p_len
    let lo = p_off
    let hi = p_end
    for (; lo < hi;) {
      let md = (lo + hi) >>> 1
      if (pop_years[md] < start_y)
        lo = md + 1
      else
        hi = md
    }
    let scan_start = lo > p_off ? (lo - 1) : p_off
    let peak = 0
    for (let k = scan_start; k < p_end; k++) {
      let pv = pop_vals[k]
      if (pv > peak)
        peak = pv
      if (pop_years[k] >= end_y)
        break
    }
    if (peak < min_pop)
      continue

    if (raw_len >= cap) {
      let next_cap = cap*2
      let next_i = new Uint32Array(next_cap)
      let next_p = new Float64Array(next_cap)
      next_i.set(raw_idxs)
      next_p.set(raw_peaks)
      raw_idxs = next_i
      raw_peaks = next_p
      cap = next_cap
    }
    raw_idxs[raw_len] = idx
    raw_peaks[raw_len] = peak
    raw_len++
  }

  let ord = new Uint32Array(raw_len)
  for (let i = 0; i < raw_len; i++)
    ord[i] = i
  sortIndicesDescByPop(ord, raw_peaks)

  let out_idxs = new Uint32Array(raw_len)
  let out_peaks = new Float64Array(raw_len)
  for (let i = 0; i < raw_len; i++) {
    let o = ord[i]
    out_idxs[i] = raw_idxs[o]
    out_peaks[i] = raw_peaks[o]
  }

  //Return statement
  return { count: raw_len, idxs: out_idxs, peaks: out_peaks }
}


/**
 * Performs Pass 1 selection directly against flat `BinaryDatasetStore` TypedArrays with zero JS object allocations.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_year
 * @param {StadesterQueryOptions} arg2_options
 * @param {Map<string, AuthCapitalEntry>} arg3_auth_capitals
 *
 * @returns {BinaryCitySelection}
 */
export function selectBinaryCitiesForWire (
  arg0_store: BinaryDatasetStore,
  arg1_year: number,
  arg2_options: StadesterQueryOptions,
  arg3_auth_capitals: Map<string, AuthCapitalEntry>
): BinaryCitySelection {
  //Convert from parameters
  let auth_capitals = arg3_auth_capitals
  let options = arg2_options
  let store = arg0_store
  let target_year = arg1_year

  //Declare local instance variables
  let active_caps = getCachedActiveCapitalStateIdsForYear(store, target_year, options.month, options.day)
  let auth_cap_by_idx = new Map<number, AuthCapitalEntry>()
  let bbox = options.bbox
  let count = store.count
  let flags_arr = store.flags
  let lat_arr = store.lat
  let lon_arr = store.lon
  let max_cities = options.max_cities !== undefined ? options.max_cities : 4000
  let max_yr_arr = store.max_year
  let min_pop = options.min_pop !== undefined ? Math.max(0.01, options.min_pop) : 0.01
  let min_yr_arr = store.min_year
  let pop_len_arr = store.pop_len
  let preserve_capitals = options.preserve_capitals !== false
  let sid_by_idx = active_caps.sid_by_idx

  //Function body
  ensureStampCapacity(count)
  let cap_gen = seen_cap_gen
  let cap_stamp = seen_cap_stamp
  let heap_gen = seen_heap_gen
  let heap_stamp = seen_heap_stamp

  for (let [, cap_info] of auth_capitals) {
    if (cap_info.city_idx !== undefined && !auth_cap_by_idx.has(cap_info.city_idx))
      auth_cap_by_idx.set(cap_info.city_idx, cap_info)
  }

  let cap_candidates: number[] = []
  let cap_pops: number[] = []

  let use_snapshot_bbox = Boolean(bbox && preserve_capitals && !options.skip_spatial_snapshot)
  let use_heap = max_cities > 0
  let heap_idxs = (!use_snapshot_bbox && use_heap) ? new Uint32Array(max_cities) : new Uint32Array(0)
  let heap_len = 0
  let heap_pops = (!use_snapshot_bbox && use_heap) ? new Float64Array(max_cities) : new Float64Array(0)

  let est_flat_cap = 16384
  if (!use_snapshot_bbox && !use_heap && !bbox) {
    let era_idx_est = getEraBandIndex(target_year)
    if (era_idx_est >= 0 && store.era_band_offs && store.era_band_offs.length > era_idx_est + 1)
      est_flat_cap = Math.min(count, Math.max(16384, store.era_band_offs[era_idx_est + 1] - store.era_band_offs[era_idx_est]))
    else
      est_flat_cap = Math.min(count, Math.max(16384, count))
  }
  let flat_cap = (use_snapshot_bbox || use_heap) ? 0 : est_flat_cap
  let flat_idxs = (use_snapshot_bbox || use_heap) ? new Uint32Array(0) : new Uint32Array(flat_cap)
  let flat_len = 0
  let flat_pops = (use_snapshot_bbox || use_heap) ? new Float64Array(0) : new Float64Array(flat_cap)

  let pushNonCap = function (arg0_idx: number, arg1_pop: number): void {
    if (heap_stamp[arg0_idx] === heap_gen)
      return

    if (use_heap) {
      if (heap_len >= max_cities) {
        if (arg1_pop <= heap_pops[0])
          return
        heap_stamp[heap_idxs[0]] = 0
        heap_stamp[arg0_idx] = heap_gen
        heap_idxs[0] = arg0_idx
        heap_pops[0] = arg1_pop
        let cur = 0
        for (let z = 0; z < 32; z++) {
          let l = (cur << 1) + 1
          if (l >= heap_len)
            break
          let r = l + 1
          let smallest = (r < heap_len && heap_pops[r] < heap_pops[l]) ? r : l
          if (heap_pops[smallest] >= heap_pops[cur])
            break
          let tmp_i = heap_idxs[cur]
          let tmp_p = heap_pops[cur]
          heap_idxs[cur] = heap_idxs[smallest]
          heap_pops[cur] = heap_pops[smallest]
          heap_idxs[smallest] = tmp_i
          heap_pops[smallest] = tmp_p
          cur = smallest
        }
        return
      }

      heap_stamp[arg0_idx] = heap_gen
      let cur = heap_len
      heap_idxs[cur] = arg0_idx
      heap_pops[cur] = arg1_pop
      heap_len++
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
      return
    }

    heap_stamp[arg0_idx] = heap_gen
    if (flat_len >= flat_cap) {
      let next_cap = flat_cap*2
      let next_i = new Uint32Array(next_cap)
      let next_p = new Float64Array(next_cap)
      next_i.set(flat_idxs)
      next_p.set(flat_pops)
      flat_idxs = next_i
      flat_pops = next_p
      flat_cap = next_cap
    }
    flat_idxs[flat_len] = arg0_idx
    flat_pops[flat_len] = arg1_pop
    flat_len++
  }

  let has_bbox = Boolean(bbox)
  let b0 = bbox ? bbox[0] : 0
  let b1 = bbox ? bbox[1] : 0
  let b2 = bbox ? bbox[2] : 0
  let b3 = bbox ? bbox[3] : 0
  let b_wrap = bbox ? b0 > b2 : false
  let modern_max_year = getStadesterModernMaxYear()
  let target_cal_year = Math.floor(target_year)

  let checkCandidate = function (arg0_idx: number): void {
    let idx = arg0_idx
    if (cap_stamp[idx] === cap_gen || (flags_arr[idx] & FLAG_IS_BUGGED) !== 0 || pop_len_arr[idx] === 0)
      return

    if (has_bbox) {
      let c_lat = lat_arr[idx]
      let c_lon = lon_arr[idx]
      if (!b_wrap) {
        if (c_lon < b0 || c_lon > b2 || c_lat < b1 || c_lat > b3)
          return
      } else {
        if ((c_lon < b0 && c_lon > b2) || c_lat < b1 || c_lat > b3)
          return
      }
    }

    let is_auth_cap = auth_cap_by_idx.has(idx)
    let start_yr = min_yr_arr[idx]
    let end_yr = max_yr_arr[idx]
    let is_in_range = (target_year >= start_yr && target_year <= end_yr) ||
      (end_yr >= 2015 && target_cal_year >= 2015 && target_cal_year <= modern_max_year) ||
      ((flags_arr[idx] & FLAG_HAS_CAPITALS) !== 0 && end_yr >= 2008 && target_cal_year >= 2008 && target_cal_year <= modern_max_year) ||
      is_auth_cap
    if (!is_in_range)
      return

    let pop = fastInterpolatePopulation(store, idx, target_year)
    if (pop < 0.01) {
      if (is_auth_cap)
        pop = store.pop_vals[store.pop_offset[idx]] || 1000
      else
        return
    }

    let is_active_cap = is_auth_cap || sid_by_idx.has(idx)
    if (is_active_cap && preserve_capitals) {
      cap_stamp[idx] = cap_gen
      cap_candidates.push(idx)
      cap_pops.push(pop)
      return
    }

    if (!is_active_cap && pop < min_pop)
      return

    pushNonCap(idx, pop)
  }

  let checkNonCapCandidate = function (arg0_idx: number): void {
    let idx = arg0_idx
    if (cap_stamp[idx] === cap_gen || heap_stamp[idx] === heap_gen || (flags_arr[idx] & FLAG_IS_BUGGED) !== 0 || pop_len_arr[idx] === 0)
      return

    if (has_bbox) {
      let c_lat = lat_arr[idx]
      let c_lon = lon_arr[idx]
      if (!b_wrap) {
        if (c_lon < b0 || c_lon > b2 || c_lat < b1 || c_lat > b3)
          return
      } else {
        if ((c_lon < b0 && c_lon > b2) || c_lat < b1 || c_lat > b3)
          return
      }
    }

    let start_yr = min_yr_arr[idx]
    let end_yr = max_yr_arr[idx]
    let is_in_range = (target_year >= start_yr && target_year <= end_yr) ||
      (end_yr >= 2015 && target_cal_year >= 2015 && target_cal_year <= modern_max_year) ||
      ((flags_arr[idx] & FLAG_HAS_CAPITALS) !== 0 && end_yr >= 2008 && target_cal_year >= 2008 && target_cal_year <= modern_max_year)
    if (!is_in_range)
      return

    let pop = fastInterpolatePopulation(store, idx, target_year)
    if (pop < min_pop)
      return

    pushNonCap(idx, pop)
  }

  //1a. Pre-register active capitals for target date/year
  if (preserve_capitals) {
    let active_cap_idxs = active_caps.cap_idxs
    for (let i = 0; i < active_cap_idxs.length; i++)
      checkCandidate(active_cap_idxs[i])
    for (let idx of auth_cap_by_idx.keys())
      checkCandidate(idx)
  }

  //1a-fast. Per-year lazy spatial snapshot fast path for interactive zoomed bbox queries (skipped in multi-year timeline packs so 80-year builds only scan visible cells)
  if (has_bbox && bbox && preserve_capitals && !options.skip_spatial_snapshot) {
    let snap = getOrCreateYearSpatialSnapshot(store, target_year)
    scheduleYearSpatialPrewarm(store, target_year)

    let cap_n = cap_candidates.length
    let cap_ord = new Uint32Array(cap_n)
    for (let i = 0; i < cap_n; i++)
      cap_ord[i] = i
    if (cap_n > 1)
      cap_ord.sort((arg0_a, arg1_b) => cap_pops[arg1_b] - cap_pops[arg0_a])

    let non_cap_res = (max_cities > 0 && cap_n >= max_cities)
      ? { count: 0, idxs: new Uint32Array(0), pops: new Float64Array(0) }
      : selectBBoxNonCapsFromSnapshot(
          snap,
          bbox,
          min_pop,
          max_cities > 0 ? (max_cities - cap_n) : 0,
          cap_stamp,
          cap_gen
        )

    let nc_n = non_cap_res.count
    let nc_idxs = non_cap_res.idxs
    let nc_pops = non_cap_res.pops
    let final_n = cap_n + nc_n
    let out_idxs = new Uint32Array(final_n)
    let out_pops = new Float64Array(final_n)
    let out_caps = new Uint8Array(final_n)

    let c_ptr = 0
    let n_ptr = 0
    let w_ptr = 0
    for (; c_ptr < cap_n && n_ptr < nc_n;) {
      let co = cap_ord[c_ptr]
      let cp = cap_pops[co]
      let np = nc_pops[n_ptr]
      if (cp >= np) {
        out_idxs[w_ptr] = cap_candidates[co]
        out_pops[w_ptr] = cp
        out_caps[w_ptr] = 1
        c_ptr++
      } else {
        out_idxs[w_ptr] = nc_idxs[n_ptr]
        out_pops[w_ptr] = np
        out_caps[w_ptr] = 0
        n_ptr++
      }
      w_ptr++
    }
    for (; c_ptr < cap_n;) {
      let co = cap_ord[c_ptr++]
      out_idxs[w_ptr] = cap_candidates[co]
      out_pops[w_ptr] = cap_pops[co]
      out_caps[w_ptr] = 1
      w_ptr++
    }
    for (; n_ptr < nc_n;) {
      out_idxs[w_ptr] = nc_idxs[n_ptr]
      out_pops[w_ptr] = nc_pops[n_ptr]
      out_caps[w_ptr] = 0
      n_ptr++
      w_ptr++
    }

    //Return statement
    return {
      auth_cap_by_idx,
      count: final_n,
      idxs: out_idxs,
      is_cap: out_caps,
      pops: out_pops,
      sid_by_idx,
    }
  }

  //Schedule idle-delayed background prewarm after interactive global queries (skipped in multi-year timeline packs)
  if (!has_bbox && !options.skip_spatial_snapshot)
    scheduleYearSpatialPrewarm(store, target_year)

  //1b. Scan pre-sorted window bbox index (multi-year packs), 2-level spatial cells (bbox), or era peak-pop index (!bbox)
  if (options.window_candidates) {
    let wc = options.window_candidates
    let wc_idxs = wc.idxs
    let wc_peaks = wc.peaks
    let wc_cnt = wc.count
    for (let i = 0; i < wc_cnt; i++) {
      let mp = wc_peaks[i]
      if (mp < min_pop)
        break
      if (use_heap && heap_len >= max_cities && mp <= heap_pops[0])
        break
      if (preserve_capitals)
        checkNonCapCandidate(wc_idxs[i])
      else
        checkCandidate(wc_idxs[i])
    }
  } else if (has_bbox && bbox) {
    let min_cy = Math.max(0, Math.min(FINE_GRID_ROWS - 1, Math.floor((b1 + 90)/2)))
    let max_cy = Math.max(0, Math.min(FINE_GRID_ROWS - 1, Math.floor((b3 + 90)/2)))
    let lon_ranges: Array<[number, number]> = !b_wrap
      ? [[Math.max(0, Math.floor((b0 + 180)/2)), Math.min(FINE_GRID_COLS - 1, Math.floor((b2 + 180)/2))]]
      : [[Math.max(0, Math.floor((b0 + 180)/2)), FINE_GRID_COLS - 1], [0, Math.min(FINE_GRID_COLS - 1, Math.floor((b2 + 180)/2))]]
    let min_my = Math.floor(min_cy/5)
    let max_my = Math.floor(max_cy/5)
    let matching_cells: Array<{ cid: number; max_pop: number }> = []
    let fine_candidate_total = 0

    for (let my = min_my; my <= max_my; my++) {
      let cy_lo = Math.max(min_cy, my*5)
      let cy_hi = Math.min(max_cy, my*5 + 4)

      for (let r = 0; r < lon_ranges.length; r++) {
        let range_cx0 = lon_ranges[r][0]
        let range_cx1 = lon_ranges[r][1]
        let min_mx = Math.floor(range_cx0/5)
        let max_mx = Math.floor(range_cx1/5)

        for (let mx = min_mx; mx <= max_mx; mx++) {
          let mid = my*MACRO_GRID_COLS + mx
          if (store.macro_counts[mid] === 0 || store.macro_max_pop[mid] < min_pop)
            continue

          let cx_lo = Math.max(range_cx0, mx*5)
          let cx_hi = Math.min(range_cx1, mx*5 + 4)
          for (let cy = cy_lo; cy <= cy_hi; cy++) {
            let row_off = cy*FINE_GRID_COLS
            for (let cx = cx_lo; cx <= cx_hi; cx++) {
              let cid = row_off + cx
              let c_len = store.fine_lens[cid]
              if (c_len === 0)
                continue
              let f_max = store.fine_max_pop[cid]
              if (f_max >= min_pop) {
                matching_cells.push({ cid, max_pop: f_max })
                fine_candidate_total += c_len
              }
            }
          }
        }
      }
    }

    let era_idx = getEraBandIndex(target_year)
    let has_era_band = Boolean(era_idx >= 0 && store.era_band_offs && store.era_band_offs.length > era_idx + 1)
    let era_start = has_era_band ? store.era_band_offs[era_idx] : 0
    let era_end = has_era_band ? store.era_band_offs[era_idx + 1] : 0
    let prefer_era_scan = has_era_band && ((era_end - era_start) < fine_candidate_total)

    if (prefer_era_scan) {
      let band_idxs = store.era_city_indices
      let band_pops = store.era_band_max_pop
      for (let i = era_start; i < era_end; i++) {
        let mp = band_pops[i]
        if (mp < min_pop)
          break
        if (use_heap && heap_len >= max_cities && mp <= heap_pops[0])
          break
        if (preserve_capitals)
          checkNonCapCandidate(band_idxs[i])
        else
          checkCandidate(band_idxs[i])
      }
    } else {
      matching_cells.sort((arg0_a, arg1_b) => arg1_b.max_pop - arg0_a.max_pop)

      for (let c = 0; c < matching_cells.length; c++) {
        let cell_cutoff = (use_heap && heap_len >= max_cities) ? Math.max(min_pop, heap_pops[0]) : min_pop
        if (matching_cells[c].max_pop < cell_cutoff)
          break

        let cid = matching_cells[c].cid
        let cell_len = store.fine_lens[cid]
        let cell_off = store.fine_offs[cid]
        for (let i = 0; i < cell_len; i++) {
          let idx = store.cell_city_indices[cell_off + i]
          let cur_cutoff = (use_heap && heap_len >= max_cities) ? Math.max(min_pop, heap_pops[0]) : min_pop
          if (store.max_pop[idx] < cur_cutoff)
            break
          if (preserve_capitals)
            checkNonCapCandidate(idx)
          else
            checkCandidate(idx)
        }
      }
    }
  } else {
    let era_idx = getEraBandIndex(target_year)
    if (era_idx >= 0 && store.era_band_offs && store.era_band_offs.length > era_idx + 1) {
      let band_start = store.era_band_offs[era_idx]
      let band_end = store.era_band_offs[era_idx + 1]
      let band_idxs = store.era_city_indices
      let band_pops = store.era_band_max_pop
      if (!use_heap && preserve_capitals) {
        for (let i = band_start; i < band_end; i++) {
          let mp = band_pops[i]
          if (mp < min_pop)
            break
          let idx = band_idxs[i]
          if (cap_stamp[idx] === cap_gen || heap_stamp[idx] === heap_gen || (flags_arr[idx] & FLAG_IS_BUGGED) !== 0 || pop_len_arr[idx] === 0)
            continue
          let start_yr = min_yr_arr[idx]
          let end_yr = max_yr_arr[idx]
          if (!((target_year >= start_yr && target_year <= end_yr) || (end_yr >= 2015 && target_cal_year >= 2015 && target_cal_year <= modern_max_year) || ((flags_arr[idx] & FLAG_HAS_CAPITALS) !== 0 && end_yr >= 2008 && target_cal_year >= 2008 && target_cal_year <= modern_max_year)))
            continue
          let pop = fastInterpolatePopulation(store, idx, target_year)
          if (pop < min_pop)
            continue
          heap_stamp[idx] = heap_gen
          if (flat_len >= flat_cap) {
            let next_cap = flat_cap*2
            let next_i = new Uint32Array(next_cap)
            let next_p = new Float64Array(next_cap)
            next_i.set(flat_idxs)
            next_p.set(flat_pops)
            flat_idxs = next_i
            flat_pops = next_p
            flat_cap = next_cap
          }
          flat_idxs[flat_len] = idx
          flat_pops[flat_len] = pop
          flat_len++
        }
      } else {
        for (let i = band_start; i < band_end; i++) {
          let mp = band_pops[i]
          if (mp < min_pop)
            break
          if (use_heap && heap_len >= max_cities && mp <= heap_pops[0])
            break
          if (preserve_capitals)
            checkNonCapCandidate(band_idxs[i])
          else
            checkCandidate(band_idxs[i])
        }
      }
    } else {
      let max_pop_arr = store.max_pop
      for (let i = 0; i < count; i++) {
        let mp = max_pop_arr[i]
        if (mp < min_pop)
          break
        if (use_heap && heap_len >= max_cities && mp <= heap_pops[0])
          break
        if (preserve_capitals)
          checkNonCapCandidate(i)
        else
          checkCandidate(i)
      }
    }
  }

  //Merge capitals and non-capitals cleanly and sort descending by population
  let non_cap_len = use_heap ? heap_len : flat_len
  let non_cap_idxs = use_heap ? heap_idxs : flat_idxs
  let non_cap_pops = use_heap ? heap_pops : flat_pops
  let cap_len = cap_candidates.length

  if (!preserve_capitals && use_heap) {
    for (let i = 0; i < non_cap_len; i++) {
      let c_idx = non_cap_idxs[i]
      if ((flags_arr[c_idx] & FLAG_HAS_CAPITALS) !== 0 && sid_by_idx.has(c_idx))
        cap_stamp[c_idx] = cap_gen
      else if (auth_cap_by_idx.has(c_idx))
        cap_stamp[c_idx] = cap_gen
    }
  }

  let total_raw = cap_len + non_cap_len
  let merged_idxs = new Uint32Array(total_raw)
  let merged_pops = new Float64Array(total_raw)
  let merged_caps = new Uint8Array(total_raw)

  for (let i = 0; i < cap_len; i++) {
    merged_idxs[i] = cap_candidates[i]
    merged_pops[i] = cap_pops[i]
    merged_caps[i] = 1
  }
  for (let i = 0; i < non_cap_len; i++) {
    let dst = cap_len + i
    merged_idxs[dst] = non_cap_idxs[i]
    merged_pops[dst] = non_cap_pops[i]
    merged_caps[dst] = cap_stamp[non_cap_idxs[i]] === cap_gen ? 1 : 0
  }

  let order = new Uint32Array(total_raw)
  for (let i = 0; i < total_raw; i++)
    order[i] = i
  sortIndicesDescByPop(order, merged_pops)

  let final_count = total_raw
  if (max_cities > 0 && max_cities < total_raw) {
    final_count = max_cities
  }

  let out_idxs = new Uint32Array(final_count)
  let out_pops = new Float64Array(final_count)
  let out_caps = new Uint8Array(final_count)

  if (max_cities > 0 && max_cities < total_raw && preserve_capitals) {
    let caps_outside = 0
    for (let i = max_cities; i < total_raw; i++) {
      if (merged_caps[order[i]] === 1)
        caps_outside++
    }
    if (caps_outside === 0) {
      for (let i = 0; i < max_cities; i++) {
        let oi = order[i]
        out_idxs[i] = merged_idxs[oi]
        out_pops[i] = merged_pops[oi]
        out_caps[i] = merged_caps[oi]
      }
    } else {
      let kept_cap_order: number[] = []
      let kept_non_order: number[] = []
      for (let i = 0; i < total_raw; i++) {
        let oi = order[i]
        if (merged_caps[oi] === 1)
          kept_cap_order.push(oi)
        else if (i < max_cities)
          kept_non_order.push(oi)
      }
      let slots_non_cap = Math.max(0, max_cities - kept_cap_order.length)
      let combined_len = kept_cap_order.length + Math.min(slots_non_cap, kept_non_order.length)
      let pick_order = new Uint32Array(combined_len)
      let p_cur = 0
      for (let i = 0; i < kept_cap_order.length; i++)
        pick_order[p_cur++] = kept_cap_order[i]
      for (let i = 0; i < slots_non_cap && i < kept_non_order.length; i++)
        pick_order[p_cur++] = kept_non_order[i]
      pick_order.sort((arg0_a, arg1_b) => merged_pops[arg1_b] - merged_pops[arg0_a])
      if (p_cur > out_idxs.length) {
        out_idxs = new Uint32Array(p_cur)
        out_pops = new Float64Array(p_cur)
        out_caps = new Uint8Array(p_cur)
      }
      final_count = p_cur
      for (let i = 0; i < p_cur; i++) {
        let oi = pick_order[i]
        out_idxs[i] = merged_idxs[oi]
        out_pops[i] = merged_pops[oi]
        out_caps[i] = merged_caps[oi]
      }
    }
  } else {
    for (let i = 0; i < final_count; i++) {
      let oi = order[i]
      out_idxs[i] = merged_idxs[oi]
      out_pops[i] = merged_pops[oi]
      out_caps[i] = merged_caps[oi]
    }
  }

  //Return statement
  return {
    auth_cap_by_idx,
    count: final_count,
    idxs: out_idxs.subarray(0, final_count),
    is_cap: out_caps.subarray(0, final_count),
    pops: out_pops.subarray(0, final_count),
    sid_by_idx,
  }
}
