/**
 * Global macro-cell spatial coverage reserve for Stadestér wire slices.
 *
 * Ensures that when a global viewport query caps non-capital cities via `max_cities`,
 * sparse inhabited regions (e.g. Yakutia, Komi, Kamchatka, Northern Canada, Outback Australia)
 * always retain at least their single largest active regional settlement (`>= reserve_min_pop`)
 * rather than being completely excluded by a dense-region global population cutoff.
 *
 * @module core/server/stadester_spatial_reserve
 */

import {
  FINE_GRID_COLS,
  FINE_GRID_ROWS,
  FLAG_HAS_CAPITALS,
  FLAG_IS_BUGGED,
  MACRO_GRID_COLS,
  getStadesterModernMaxYear,
  type BinaryDatasetStore,
} from './stadester_binary_format.ts'
import { fastInterpolatePopulation } from './stadester_year_snapshot.ts'

let MACRO_CELL_COUNT = 648
let covered_macro_stamp = new Uint32Array(MACRO_CELL_COUNT)
let covered_macro_gen = 1

export interface SpatialReserveResult {
  idxs: Uint32Array
  pops: Float64Array
  count: number
}


/**
 * Finds up to one largest active non-capital settlement per uncovered inhabited `10°×10°` macro cell
 * when a global `max_cities` heap query would otherwise leave sparse regions completely empty.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_target_year
 * @param {number} arg2_min_pop
 * @param {number[]} arg3_cap_idxs
 * @param {Uint32Array} arg4_heap_idxs
 * @param {number} arg5_heap_len
 * @param {Uint32Array} arg6_cap_stamp
 * @param {number} arg7_cap_gen
 * @param {Uint32Array} arg8_heap_stamp
 * @param {number} arg9_heap_gen
 *
 * @returns {SpatialReserveResult}
 */
export function collectUncoveredMacroCellLeaders (
  arg0_store: BinaryDatasetStore,
  arg1_target_year: number,
  arg2_min_pop: number,
  arg3_cap_idxs: number[],
  arg4_heap_idxs: Uint32Array,
  arg5_heap_len: number,
  arg6_cap_stamp: Uint32Array,
  arg7_cap_gen: number,
  arg8_heap_stamp: Uint32Array,
  arg9_heap_gen: number,
  arg10_bbox?: [number, number, number, number]
): SpatialReserveResult {
  //Convert from parameters
  let bbox = arg10_bbox
  let cap_gen = arg7_cap_gen
  let cap_idxs = arg3_cap_idxs
  let cap_stamp = arg6_cap_stamp
  let heap_gen = arg9_heap_gen
  let heap_idxs = arg4_heap_idxs
  let heap_len = arg5_heap_len
  let heap_stamp = arg8_heap_stamp
  let min_pop = arg2_min_pop
  let store = arg0_store
  let target_year = arg1_target_year

  //Declare local instance variables
  let b0 = bbox ? bbox[0] : -180
  let b1 = bbox ? bbox[1] : -90
  let b2 = bbox ? bbox[2] : 180
  let b3 = bbox ? bbox[3] : 90
  let b_wrap = bbox ? b0 > b2 : false
  let flags_arr = store.flags
  let has_bbox = Boolean(bbox)
  let lat_arr = store.lat
  let lon_arr = store.lon
  let max_yr_arr = store.max_year
  let min_yr_arr = store.min_year
  let modern_max_year = getStadesterModernMaxYear()
  let pop_len_arr = store.pop_len
  let reserve_min_pop = Math.max(
    min_pop,
    target_year >= 1800 ? 1000 : (target_year >= 1000 ? 250 : 50)
  )
  let target_cal_year = Math.floor(target_year)

  //Function body
  covered_macro_gen++
  if (covered_macro_gen >= 0xFFFFFFFE) {
    covered_macro_stamp.fill(0)
    covered_macro_gen = 1
  }
  let m_gen = covered_macro_gen

  let markCityMacro = (arg0_idx: number) => {
    let lat = lat_arr[arg0_idx]
    let lon = lon_arr[arg0_idx]
    if (!Number.isFinite(lat) || !Number.isFinite(lon))
      return
    let mx = Math.max(0, Math.min(MACRO_GRID_COLS - 1, Math.floor((lon + 180)/10)))
    let my = Math.max(0, Math.min(17, Math.floor((lat + 90)/10)))
    covered_macro_stamp[my*MACRO_GRID_COLS + mx] = m_gen
  }

  for (let i = 0; i < cap_idxs.length; i++)
    markCityMacro(cap_idxs[i])
  for (let i = 0; i < heap_len; i++) {
    let idx = heap_idxs[i]
    heap_stamp[idx] = heap_gen
    markCityMacro(idx)
  }

  let min_my = has_bbox ? Math.max(0, Math.min(17, Math.floor((b1 + 90)/10))) : 0
  let max_my = has_bbox ? Math.max(0, Math.min(17, Math.floor((b3 + 90)/10))) : 17
  let mx_ranges: Array<[number, number]> = !has_bbox
    ? [[0, MACRO_GRID_COLS - 1]]
    : (!b_wrap
        ? [[Math.max(0, Math.min(MACRO_GRID_COLS - 1, Math.floor((b0 + 180)/10))), Math.max(0, Math.min(MACRO_GRID_COLS - 1, Math.floor((b2 + 180)/10)))]]
        : [[Math.max(0, Math.min(MACRO_GRID_COLS - 1, Math.floor((b0 + 180)/10))), MACRO_GRID_COLS - 1], [0, Math.max(0, Math.min(MACRO_GRID_COLS - 1, Math.floor((b2 + 180)/10)))]])

  let res_idxs = new Uint32Array(MACRO_CELL_COUNT)
  let res_pops = new Float64Array(MACRO_CELL_COUNT)
  let res_count = 0

  for (let my = min_my; my <= max_my; my++) {
    let cy0 = my*5
    let cy1 = Math.min(FINE_GRID_ROWS - 1, cy0 + 4)
    for (let r = 0; r < mx_ranges.length; r++) {
      let rx0 = mx_ranges[r][0]
      let rx1 = mx_ranges[r][1]
      for (let mx = rx0; mx <= rx1; mx++) {
        let mid = my*MACRO_GRID_COLS + mx
        if (covered_macro_stamp[mid] === m_gen)
          continue
        if (store.macro_counts[mid] === 0 || store.macro_max_pop[mid] < reserve_min_pop)
          continue

        let cx0 = mx*5
        let cx1 = Math.min(FINE_GRID_COLS - 1, cx0 + 4)
        let best_idx = -1
        let best_pop = reserve_min_pop - 1e-6

        for (let cy = cy0; cy <= cy1; cy++) {
          let row_off = cy*FINE_GRID_COLS
          for (let cx = cx0; cx <= cx1; cx++) {
            let cid = row_off + cx
            let c_len = store.fine_lens[cid]
            if (c_len === 0 || store.fine_max_pop[cid] <= best_pop)
              continue
            let c_off = store.fine_offs[cid]
            for (let i = 0; i < c_len; i++) {
              let idx = store.cell_city_indices[c_off + i]
              if (store.max_pop[idx] <= best_pop)
                break
              if (cap_stamp[idx] === cap_gen || heap_stamp[idx] === heap_gen || (flags_arr[idx] & FLAG_IS_BUGGED) !== 0 || pop_len_arr[idx] === 0)
                continue
              if (has_bbox) {
                let c_lat = lat_arr[idx]
                let c_lon = lon_arr[idx]
                if (!b_wrap) {
                  if (c_lon < b0 || c_lon > b2 || c_lat < b1 || c_lat > b3)
                    continue
                } else if ((c_lon < b0 && c_lon > b2) || c_lat < b1 || c_lat > b3) {
                  continue
                }
              }
              let sy = min_yr_arr[idx]
              let ey = max_yr_arr[idx]
              let is_in_range = (target_year >= sy && target_year <= ey) ||
                (ey >= 2015 && target_cal_year >= 2015 && target_cal_year <= modern_max_year) ||
                ((flags_arr[idx] & FLAG_HAS_CAPITALS) !== 0 && ey >= 2008 && target_cal_year >= 2008 && target_cal_year <= modern_max_year)
              if (!is_in_range)
                continue
              let pop = fastInterpolatePopulation(store, idx, target_year)
              if (pop > best_pop || (pop === best_pop && (best_idx === -1 || idx < best_idx))) {
                best_pop = pop
                best_idx = idx
              }
            }
          }
        }

        if (best_idx !== -1) {
          heap_stamp[best_idx] = heap_gen
          res_idxs[res_count] = best_idx
          res_pops[res_count] = best_pop
          res_count++
        }
      }
    }
  }

  //Return statement
  return {
    count: res_count,
    idxs: res_idxs.subarray(0, res_count),
    pops: res_pops.subarray(0, res_count),
  }
}


/**
 * Merges descending-sorted bbox non-capital cities with uncovered macro-cell spatial reserve leaders
 * while respecting `max_non_caps`, returning a strictly descending `(idxs, pops)` pair.
 *
 * @returns {SpatialReserveResult}
 */
export function mergeBBoxNonCapsWithReserve (
  arg0_store: BinaryDatasetStore,
  arg1_target_year: number,
  arg2_min_pop: number,
  arg3_max_non_caps: number,
  arg4_bbox: [number, number, number, number],
  arg5_cap_idxs: number[],
  arg6_nc_idxs: Uint32Array,
  arg7_nc_pops: Float64Array,
  arg8_nc_count: number,
  arg9_cap_stamp: Uint32Array,
  arg10_cap_gen: number,
  arg11_heap_stamp: Uint32Array,
  arg12_heap_gen: number
): SpatialReserveResult {
  let max_nc = arg3_max_non_caps
  let nc_n = arg8_nc_count
  if (!(max_nc > 0 && nc_n >= max_nc)) {
    return { count: nc_n, idxs: arg6_nc_idxs, pops: arg7_nc_pops }
  }

  let res = collectUncoveredMacroCellLeaders(
    arg0_store,
    arg1_target_year,
    arg2_min_pop,
    arg5_cap_idxs,
    arg6_nc_idxs,
    nc_n,
    arg9_cap_stamp,
    arg10_cap_gen,
    arg11_heap_stamp,
    arg12_heap_gen,
    arg4_bbox
  )
  if (res.count === 0)
    return { count: nc_n, idxs: arg6_nc_idxs, pops: arg7_nc_pops }

  //Sort reserve leaders descending and merge into top `(max_nc - res.count)` bbox non-capitals
  let r_cnt = Math.min(res.count, max_nc)
  let r_ord = new Uint32Array(res.count)
  for (let i = 0; i < res.count; i++)
    r_ord[i] = i
  if (res.count > 1) {
    r_ord.sort((arg0_a, arg1_b) => {
      let diff = res.pops[arg1_b] - res.pops[arg0_a]
      return diff !== 0 ? diff : res.idxs[arg0_a] - res.idxs[arg1_b]
    })
  }

  let keep_base = Math.max(0, max_nc - r_cnt)
  let total = keep_base + r_cnt
  let out_idxs = new Uint32Array(total)
  let out_pops = new Float64Array(total)
  let b_ptr = 0
  let r_ptr = 0
  let w_ptr = 0
  for (; b_ptr < keep_base && r_ptr < r_cnt;) {
    let bp = arg7_nc_pops[b_ptr]
    let ro = r_ord[r_ptr]
    let rp = res.pops[ro]
    if (bp >= rp) {
      out_idxs[w_ptr] = arg6_nc_idxs[b_ptr]
      out_pops[w_ptr] = bp
      b_ptr++
    } else {
      out_idxs[w_ptr] = res.idxs[ro]
      out_pops[w_ptr] = rp
      r_ptr++
    }
    w_ptr++
  }
  for (; b_ptr < keep_base;) {
    out_idxs[w_ptr] = arg6_nc_idxs[b_ptr]
    out_pops[w_ptr] = arg7_nc_pops[b_ptr]
    b_ptr++
    w_ptr++
  }
  for (; r_ptr < r_cnt;) {
    let ro = r_ord[r_ptr++]
    out_idxs[w_ptr] = res.idxs[ro]
    out_pops[w_ptr] = res.pops[ro]
    w_ptr++
  }

  //Return statement
  return { count: total, idxs: out_idxs, pops: out_pops }
}


/**
 * Applies `max_cities` capping over population-sorted `(merged_idxs, merged_pops, merged_caps)` whilst
 * preserving all active capitals (when `preserve_capitals`) and macro-cell spatial reserve leaders.
 *
 * @returns {{ count: number; idxs: Uint32Array; is_cap: Uint8Array; pops: Float64Array }}
 */
export function finaliseWireSelectionWithReserve (
  arg0_merged_idxs: Uint32Array,
  arg1_merged_pops: Float64Array,
  arg2_merged_caps: Uint8Array,
  arg3_order: Uint32Array,
  arg4_max_cities: number,
  arg5_preserve_capitals: boolean,
  arg6_reserved_mask: Uint8Array | null
): { count: number; idxs: Uint32Array; is_cap: Uint8Array; pops: Float64Array } {
  let max_cities = arg4_max_cities
  let merged_caps = arg2_merged_caps
  let merged_idxs = arg0_merged_idxs
  let merged_pops = arg1_merged_pops
  let order = arg3_order
  let preserve_capitals = arg5_preserve_capitals
  let reserved_mask = arg6_reserved_mask
  let total_raw = order.length
  let final_count = (max_cities > 0 && max_cities < total_raw) ? max_cities : total_raw

  let out_idxs = new Uint32Array(final_count)
  let out_pops = new Float64Array(final_count)
  let out_caps = new Uint8Array(final_count)

  if (max_cities > 0 && max_cities < total_raw && (preserve_capitals || reserved_mask !== null)) {
    let must_keep_outside = 0
    for (let i = max_cities; i < total_raw; i++) {
      let oi = order[i]
      if ((preserve_capitals && merged_caps[oi] === 1) || (reserved_mask && reserved_mask[oi] === 1))
        must_keep_outside++
    }
    if (must_keep_outside > 0) {
      let kept_must_order: number[] = []
      let kept_non_order: number[] = []
      for (let i = 0; i < total_raw; i++) {
        let oi = order[i]
        if ((preserve_capitals && merged_caps[oi] === 1) || (reserved_mask && reserved_mask[oi] === 1))
          kept_must_order.push(oi)
        else if (i < max_cities)
          kept_non_order.push(oi)
      }
      let slots_non_cap = Math.max(0, max_cities - kept_must_order.length)
      let combined_len = kept_must_order.length + Math.min(slots_non_cap, kept_non_order.length)
      let pick_order = new Uint32Array(combined_len)
      let p_cur = 0
      for (let i = 0; i < kept_must_order.length; i++)
        pick_order[p_cur++] = kept_must_order[i]
      for (let i = 0; i < slots_non_cap && i < kept_non_order.length; i++)
        pick_order[p_cur++] = kept_non_order[i]
      pick_order.sort((arg0_a, arg1_b) => {
        let diff = merged_pops[arg1_b] - merged_pops[arg0_a]
        return diff !== 0 ? diff : merged_idxs[arg0_a] - merged_idxs[arg1_b]
      })
      if (p_cur > out_idxs.length) {
        out_idxs = new Uint32Array(p_cur)
        out_pops = new Float64Array(p_cur)
        out_caps = new Uint8Array(p_cur)
      }
      for (let i = 0; i < p_cur; i++) {
        let oi = pick_order[i]
        out_idxs[i] = merged_idxs[oi]
        out_pops[i] = merged_pops[oi]
        out_caps[i] = merged_caps[oi]
      }
      return {
        count: p_cur,
        idxs: out_idxs.subarray(0, p_cur),
        is_cap: out_caps.subarray(0, p_cur),
        pops: out_pops.subarray(0, p_cur),
      }
    }
  }

  for (let i = 0; i < final_count; i++) {
    let oi = order[i]
    out_idxs[i] = merged_idxs[oi]
    out_pops[i] = merged_pops[oi]
    out_caps[i] = merged_caps[oi]
  }

  //Return statement
  return {
    count: final_count,
    idxs: out_idxs.subarray(0, final_count),
    is_cap: out_caps.subarray(0, final_count),
    pops: out_pops.subarray(0, final_count),
  }
}
