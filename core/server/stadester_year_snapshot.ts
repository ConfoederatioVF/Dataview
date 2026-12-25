import os from 'os'
import {
  FINE_GRID_CELLS,
  FINE_GRID_COLS,
  FINE_GRID_ROWS,
  FLAG_HAS_CAPITALS,
  FLAG_IS_BUGGED,
  MACRO_GRID_COLS,
  getStadesterModernMaxYear,
  type BinaryDatasetStore,
} from './stadester_binary_format.ts'
import {
  fastComputeGrowthRate,
  fastInterpolatePopulation,
  sortCellOrderDescByPop,
} from './stadester_snapshot_eval.ts'

export { fastComputeGrowthRate, fastInterpolatePopulation }

export interface YearSpatialSnapshot {
  cell_eval_floor: Float64Array
  cell_idxs: Array<Uint32Array | null>
  cell_max_pop: Float64Array
  cell_pops: Array<Float64Array | null>
  cell_ready: Uint8Array
  cell_scan_cursor: Uint32Array
  growth_cache: Float32Array | null
  hist_name_by_frac: Map<number, Map<number, number>>
  hist_name_default_frac: Int32Array | null
  is_fully_warm: boolean
  prewarm_cursor: number
  store: BinaryDatasetStore
  target_year: number
}

let MAX_CACHED_YEAR_SNAPSHOTS = (os.totalmem() >= 16*1024*1024*1024) ? 80 : 16
let PREWARM_CELLS_PER_TICK = 1200
let PREWARM_IDLE_DELAY_MS = 20

//Module-scoped reusable scratch buffers for cell evaluation and k-way max-heap bbox selection
let cell_eval_idxs = new Uint32Array(4096)
let cell_eval_order = new Uint32Array(4096)
let cell_eval_pops = new Float64Array(4096)
let kheap_cid = new Int32Array(4096)
let kheap_interior = new Uint8Array(4096)
let kheap_pop = new Float64Array(4096)
let kheap_pos = new Int32Array(4096)
let prewarm_active_store: BinaryDatasetStore | null = null
let prewarm_active_year: number | null = null
let prewarm_immediate: ReturnType<typeof setImmediate> | null = null
let prewarm_timer: ReturnType<typeof setTimeout> | null = null
let prewarm_token = 0
let snapshot_cache_by_store = new WeakMap<BinaryDatasetStore, Map<number, YearSpatialSnapshot>>()


/**
 * Cancels any queued background year-snapshot prewarm timer or tick.
 *
 * @returns {void}
 */
export function cancelYearSpatialPrewarm (): void {
  //Function body
  prewarm_token++
  prewarm_active_store = null
  prewarm_active_year = null
  if (prewarm_timer) {
    clearTimeout(prewarm_timer)
    prewarm_timer = null
  }
  if (prewarm_immediate) {
    clearImmediate(prewarm_immediate)
    prewarm_immediate = null
  }
}


/**
 * Clears all cached per-year spatial snapshots for a store (or stops prewarm).
 *
 * @param {BinaryDatasetStore} [arg0_store]
 *
 * @returns {void}
 */
export function clearYearSpatialSnapshots (arg0_store?: BinaryDatasetStore): void {
  //Convert from parameters
  let store = arg0_store

  //Function body
  cancelYearSpatialPrewarm()
  if (store)
    snapshot_cache_by_store.delete(store)
}


/**
 * Ensures reusable k-way cell heap arrays have at least `arg0_cap` capacity.
 *
 * @param {number} arg0_cap
 *
 * @returns {void}
 */
function ensureKHeapCapacity (arg0_cap: number): void {
  //Convert from parameters
  let cap = arg0_cap

  //Guard clauses
  if (kheap_cid.length >= cap)
    return

  //Declare local instance variables
  let next_cap = Math.max(cap, kheap_cid.length*2)
  let next_cid = new Int32Array(next_cap)
  let next_int = new Uint8Array(next_cap)
  let next_pop = new Float64Array(next_cap)
  let next_pos = new Int32Array(next_cap)

  //Function body
  next_cid.set(kheap_cid)
  next_int.set(kheap_interior)
  next_pop.set(kheap_pop)
  next_pos.set(kheap_pos)
  kheap_cid = next_cid
  kheap_interior = next_int
  kheap_pop = next_pop
  kheap_pos = next_pos
}


/**
 * Evaluates and caches alive settlements in one fine spatial cell down to `arg2_min_floor` (based on `store.max_pop`).
 * Because `store.cell_city_indices` is sorted descending by all-time `max_pop`, stopping at `arg2_min_floor` skips
 * evaluating tens of thousands of tiny villages unless a deeper zoom actually reaches them.
 *
 * @param {YearSpatialSnapshot} arg0_snap
 * @param {number} arg1_cid
 * @param {number} [arg2_min_floor=0]
 *
 * @returns {void}
 */
export function ensureFineCellEvaluated (
  arg0_snap: YearSpatialSnapshot,
  arg1_cid: number,
  arg2_min_floor: number = 0
): void {
  //Convert from parameters
  let cid = arg1_cid
  let min_floor = arg2_min_floor
  let snap = arg0_snap

  //Guard clauses
  if (snap.cell_ready[cid] === 1 || snap.cell_eval_floor[cid] <= min_floor)
    return

  //Declare local instance variables
  let store = snap.store
  let cell_len = store.fine_lens[cid]
  let target_year = snap.target_year

  //Guard clauses
  if (cell_len === 0) {
    snap.cell_eval_floor[cid] = 0
    snap.cell_idxs[cid] = null
    snap.cell_pops[cid] = null
    snap.cell_max_pop[cid] = 0
    snap.cell_ready[cid] = 1
    return
  }

  //Function body
  let prev_idxs = snap.cell_idxs[cid]
  let prev_pops = snap.cell_pops[cid]
  let prev_len = prev_idxs ? prev_idxs.length : 0
  let start_scan = snap.cell_scan_cursor[cid]
  let max_needed = prev_len + (cell_len - start_scan)
  if (cell_eval_idxs.length < max_needed) {
    let next_sz = Math.max(max_needed, cell_eval_idxs.length*2)
    cell_eval_idxs = new Uint32Array(next_sz)
    cell_eval_order = new Uint32Array(next_sz)
    cell_eval_pops = new Float64Array(next_sz)
  }

  let alive = prev_len
  let is_already_desc = true
  let prev_pop = Infinity
  if (prev_len > 0 && prev_idxs && prev_pops) {
    cell_eval_idxs.set(prev_idxs, 0)
    cell_eval_pops.set(prev_pops, 0)
    prev_pop = prev_pops[prev_len - 1]
  }

  let cell_city_indices = store.cell_city_indices
  let cell_off = store.fine_offs[cid]
  let flags_arr = store.flags
  let max_pop_arr = store.max_pop
  let max_yr_arr = store.max_year
  let min_yr_arr = store.min_year
  let modern_max_year = getStadesterModernMaxYear()
  let pop_len_arr = store.pop_len
  let target_cal_year = Math.floor(target_year)
  let i = start_scan

  for (; i < cell_len; i++) {
    let idx = cell_city_indices[cell_off + i]
    if (min_floor > 0 && max_pop_arr[idx] < min_floor)
      break
    if ((flags_arr[idx] & FLAG_IS_BUGGED) !== 0 || pop_len_arr[idx] === 0)
      continue

    let start_yr = min_yr_arr[idx]
    let end_yr = max_yr_arr[idx]
    let is_in_range = (
      (target_year >= start_yr && target_year <= end_yr) ||
      (end_yr >= 2015 && target_cal_year >= 2015 && target_cal_year <= modern_max_year) ||
      ((flags_arr[idx] & FLAG_HAS_CAPITALS) !== 0 && end_yr >= 2008 && target_cal_year >= 2008 && target_cal_year <= modern_max_year)
    )
    if (!is_in_range)
      continue

    let pop = fastInterpolatePopulation(store, idx, target_year)
    if (pop < 0.01)
      continue

    if (pop > prev_pop)
      is_already_desc = false
    prev_pop = pop
    cell_eval_idxs[alive] = idx
    cell_eval_pops[alive] = pop
    alive++
  }

  snap.cell_scan_cursor[cid] = i
  let exhausted = i >= cell_len
  snap.cell_eval_floor[cid] = exhausted ? 0 : min_floor
  snap.cell_ready[cid] = exhausted ? 1 : 0

  if (alive === 0) {
    snap.cell_idxs[cid] = null
    snap.cell_pops[cid] = null
    snap.cell_max_pop[cid] = exhausted ? 0 : (i < cell_len ? max_pop_arr[cell_city_indices[cell_off + i]] : 0)
    return
  }

  let out_idxs = new Uint32Array(alive)
  let out_pops = new Float64Array(alive)

  if (is_already_desc || alive === 1) {
    out_idxs.set(cell_eval_idxs.subarray(0, alive))
    out_pops.set(cell_eval_pops.subarray(0, alive))
  } else if (alive <= 32) {
    //Fast insertion sort descending for small cells (ties broken deterministically by store city index asc)
    out_idxs[0] = cell_eval_idxs[0]
    out_pops[0] = cell_eval_pops[0]
    for (let x = 1; x < alive; x++) {
      let cur_i = cell_eval_idxs[x]
      let cur_p = cell_eval_pops[x]
      let y = x - 1
      for (; y >= 0 && (out_pops[y] < cur_p || (out_pops[y] === cur_p && out_idxs[y] > cur_i)); y--) {
        out_idxs[y + 1] = out_idxs[y]
        out_pops[y + 1] = out_pops[y]
      }
      out_idxs[y + 1] = cur_i
      out_pops[y + 1] = cur_p
    }
  } else {
    let ord = cell_eval_order.subarray(0, alive)
    for (let x = 0; x < alive; x++)
      ord[x] = x
    sortCellOrderDescByPop(ord, cell_eval_pops, cell_eval_idxs)
    for (let x = 0; x < alive; x++) {
      let oi = ord[x]
      out_idxs[x] = cell_eval_idxs[oi]
      out_pops[x] = cell_eval_pops[oi]
    }
  }

  snap.cell_idxs[cid] = out_idxs
  snap.cell_pops[cid] = out_pops
  snap.cell_max_pop[cid] = out_pops[0]
}


/**
 * Returns (and lazily caches) the rounded annual growth rate for `arg1_city_idx` in `arg0_snap`.
 *
 * @param {YearSpatialSnapshot} arg0_snap
 * @param {number} arg1_city_idx
 *
 * @returns {number}
 */
export function getCachedRoundedGrowth (arg0_snap: YearSpatialSnapshot, arg1_city_idx: number): number {
  //Convert from parameters
  let city_idx = arg1_city_idx
  let snap = arg0_snap

  //Function body
  if (!snap.growth_cache) {
    let g_arr = new Float32Array(snap.store.count)
    g_arr.fill(NaN)
    snap.growth_cache = g_arr
  }
  let cached = snap.growth_cache[city_idx]
  if (cached === cached)
    return cached

  let g_raw = fastComputeGrowthRate(snap.store, city_idx, snap.target_year)
  let rounded = Math.round(g_raw*10000)/10000
  snap.growth_cache[city_idx] = rounded

  //Return statement
  return rounded
}


/**
 * Returns or creates the cached `YearSpatialSnapshot` for `(arg0_store, arg1_year)`.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_year
 *
 * @returns {YearSpatialSnapshot}
 */
export function getOrCreateYearSpatialSnapshot (
  arg0_store: BinaryDatasetStore,
  arg1_year: number
): YearSpatialSnapshot {
  //Convert from parameters
  let store = arg0_store
  let target_year = arg1_year

  //Declare local instance variables
  let by_year = snapshot_cache_by_store.get(store)

  //Function body
  if (!by_year) {
    by_year = new Map()
    snapshot_cache_by_store.set(store, by_year)
  }

  let existing = by_year.get(target_year)
  if (existing) {
    by_year.delete(target_year)
    by_year.set(target_year, existing)
    return existing
  }

  if (by_year.size >= MAX_CACHED_YEAR_SNAPSHOTS) {
    let oldest_year = by_year.keys().next().value
    if (oldest_year !== undefined)
      by_year.delete(oldest_year)
  }

  let eval_floor_arr = new Float64Array(FINE_GRID_CELLS)
  eval_floor_arr.fill(Infinity)
  let snap: YearSpatialSnapshot = {
    cell_eval_floor: eval_floor_arr,
    cell_idxs: new Array<Uint32Array | null>(FINE_GRID_CELLS).fill(null),
    cell_max_pop: new Float64Array(FINE_GRID_CELLS),
    cell_pops: new Array<Float64Array | null>(FINE_GRID_CELLS).fill(null),
    cell_ready: new Uint8Array(FINE_GRID_CELLS),
    cell_scan_cursor: new Uint32Array(FINE_GRID_CELLS),
    growth_cache: null,
    hist_name_by_frac: new Map(),
    hist_name_default_frac: null,
    is_fully_warm: false,
    prewarm_cursor: 0,
    store,
    target_year,
  }
  by_year.set(target_year, snap)

  //Return statement
  return snap
}


/**
 * Returns an existing `YearSpatialSnapshot` for `(arg0_store, arg1_year)` without allocating one.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_year
 *
 * @returns {YearSpatialSnapshot | null}
 */
export function peekYearSpatialSnapshot (
  arg0_store: BinaryDatasetStore,
  arg1_year: number
): YearSpatialSnapshot | null {
  //Convert from parameters
  let store = arg0_store
  let target_year = arg1_year

  //Declare local instance variables
  let by_year = snapshot_cache_by_store.get(store)

  //Return statement
  return (by_year && by_year.has(target_year)) ? by_year.get(target_year)! : null
}


/**
 * Schedules a non-blocking, idle-delayed incremental background prewarm of all fine cells for `(arg0_store, arg1_year)`.
 * Cancelled automatically if another year is queried within `PREWARM_IDLE_DELAY_MS` so timelapse playback incurs zero cost.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_year
 *
 * @returns {void}
 */
export function scheduleYearSpatialPrewarm (arg0_store: BinaryDatasetStore, arg1_year: number): void {
  //Convert from parameters
  let store = arg0_store
  let target_year = arg1_year

  //Declare local instance variables
  let snap = getOrCreateYearSpatialSnapshot(store, target_year)

  //Guard clauses
  if (snap.is_fully_warm)
    return
  if (prewarm_active_store === store && prewarm_active_year === target_year && (prewarm_timer || prewarm_immediate))
    return

  //Function body
  cancelYearSpatialPrewarm()
  prewarm_active_store = store
  prewarm_active_year = target_year
  let my_token = prewarm_token

  let runSlice = function (): void {
    prewarm_immediate = null
    if (my_token !== prewarm_token || snap.is_fully_warm)
      return

    let cur = snap.prewarm_cursor
    let evaluated = 0
    for (; cur < FINE_GRID_CELLS && evaluated < PREWARM_CELLS_PER_TICK; cur++) {
      if (snap.cell_ready[cur] === 0) {
        ensureFineCellEvaluated(snap, cur)
        if (store.fine_lens[cur] > 0)
          evaluated++
      }
    }
    snap.prewarm_cursor = cur

    if (cur >= FINE_GRID_CELLS) {
      snap.is_fully_warm = true
      prewarm_active_store = null
      prewarm_active_year = null
      return
    }

    prewarm_immediate = setImmediate(runSlice)
    prewarm_immediate.unref?.()
  }

  prewarm_timer = setTimeout(() => {
    prewarm_timer = null
    if (my_token !== prewarm_token || snap.is_fully_warm)
      return
    runSlice()
  }, PREWARM_IDLE_DELAY_MS)
  prewarm_timer.unref?.()
}


/**
 * Selects top non-capital settlements inside `arg2_bbox` strictly descending by population using a lazy k-way
 * max-heap over cached per-year fine cells (`YearSpatialSnapshot`), skipping coordinate tests for interior cells
 * and stopping immediately once `arg4_limit` entries are collected.
 *
 * @param {YearSpatialSnapshot} arg0_snap
 * @param {[number, number, number, number]} arg1_bbox
 * @param {number} arg2_min_pop
 * @param {number} arg3_limit - Maximum non-capital entries to collect (`0` = unlimited)
 * @param {Uint32Array} arg4_cap_stamp
 * @param {number} arg5_cap_gen
 *
 * @returns {{ count: number; idxs: Uint32Array; pops: Float64Array }}
 */
export function selectBBoxNonCapsFromSnapshot (
  arg0_snap: YearSpatialSnapshot,
  arg1_bbox: [number, number, number, number],
  arg2_min_pop: number,
  arg3_limit: number,
  arg4_cap_stamp: Uint32Array,
  arg5_cap_gen: number
): { count: number; idxs: Uint32Array; pops: Float64Array } {
  //Convert from parameters
  let bbox = arg1_bbox
  let cap_gen = arg5_cap_gen
  let cap_stamp = arg4_cap_stamp
  let limit = arg3_limit
  let min_pop = arg2_min_pop
  let snap = arg0_snap

  //Declare local instance variables
  let b0 = bbox[0]
  let b1 = bbox[1]
  let b2 = bbox[2]
  let b3 = bbox[3]
  let b_wrap = b0 > b2
  let cell_floor_arr = snap.cell_eval_floor
  let cell_idxs_arr = snap.cell_idxs
  let cell_max_arr = snap.cell_max_pop
  let cell_pops_arr = snap.cell_pops
  let cell_ready_arr = snap.cell_ready
  let lat_arr = snap.store.lat
  let lon_arr = snap.store.lon
  let store = snap.store

  //Guard clauses
  if (limit < 0)
    return { count: 0, idxs: new Uint32Array(0), pops: new Float64Array(0) }

  //Function body
  let min_cy = Math.max(0, Math.min(FINE_GRID_ROWS - 1, Math.floor((b1 + 90)/2)))
  let max_cy = Math.max(0, Math.min(FINE_GRID_ROWS - 1, Math.floor((b3 + 90)/2)))
  let lon_ranges: Array<[number, number]> = !b_wrap
    ? [[Math.max(0, Math.floor((b0 + 180)/2)), Math.min(FINE_GRID_COLS - 1, Math.floor((b2 + 180)/2))]]
    : [[Math.max(0, Math.floor((b0 + 180)/2)), FINE_GRID_COLS - 1], [0, Math.min(FINE_GRID_COLS - 1, Math.floor((b2 + 180)/2))]]
  let min_my = Math.floor(min_cy/5)
  let max_my = Math.floor(max_cy/5)

  let h_cid = kheap_cid
  let h_int = kheap_interior
  let h_len = 0
  let h_pop = kheap_pop
  let h_pos = kheap_pos
  let store_fine_lens = store.fine_lens
  let store_fine_max = store.fine_max_pop
  let store_macro_counts = store.macro_counts
  let store_macro_max = store.macro_max_pop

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
        if (store_macro_counts[mid] === 0 || store_macro_max[mid] < min_pop)
          continue

        let cx_lo = Math.max(range_cx0, mx*5)
        let cx_hi = Math.min(range_cx1, mx*5 + 4)
        for (let cy = cy_lo; cy <= cy_hi; cy++) {
          let row_off = cy*FINE_GRID_COLS
          let cell_lat_lo = -90 + cy*2
          let cell_lat_hi = cell_lat_lo + 2
          let lat_inside = cell_lat_lo >= b1 && cell_lat_hi <= b3

          for (let cx = cx_lo; cx <= cx_hi; cx++) {
            let cid = row_off + cx
            if (store_fine_lens[cid] === 0)
              continue

            let is_ready = cell_ready_arr[cid] === 1
            let has_partial = !is_ready && cell_floor_arr[cid] < Infinity && cell_idxs_arr[cid] !== null
            let upper_pop = (is_ready || has_partial)
              ? Math.max(cell_max_arr[cid], is_ready ? 0 : cell_floor_arr[cid])
              : store_fine_max[cid]
            if (upper_pop < min_pop)
              continue

            if (h_len >= h_cid.length) {
              ensureKHeapCapacity(h_len + 256)
              h_cid = kheap_cid
              h_int = kheap_interior
              h_pop = kheap_pop
              h_pos = kheap_pos
            }

            let cell_lon_lo = -180 + cx*2
            let cell_lon_hi = cell_lon_lo + 2
            let is_int = 0
            if (lat_inside) {
              if (!b_wrap)
                is_int = (cell_lon_lo >= b0 && cell_lon_hi <= b2) ? 1 : 0
              else
                is_int = (cell_lon_lo >= b0 || cell_lon_hi <= b2) ? 1 : 0
            }

            //Hole-sift up into max-heap
            let cur = h_len++
            let init_pos = (is_ready || (has_partial && cell_max_arr[cid] >= cell_floor_arr[cid])) ? 0 : -1
            for (; cur > 0;) {
              let parent = (cur - 1) >> 1
              if (h_pop[parent] >= upper_pop)
                break
              h_cid[cur] = h_cid[parent]
              h_int[cur] = h_int[parent]
              h_pop[cur] = h_pop[parent]
              h_pos[cur] = h_pos[parent]
              cur = parent
            }
            h_cid[cur] = cid
            h_int[cur] = is_int
            h_pop[cur] = upper_pop
            h_pos[cur] = init_pos
          }
        }
      }
    }
  }

  if (h_len === 0)
    return { count: 0, idxs: new Uint32Array(0), pops: new Float64Array(0) }

  let out_cap = limit > 0 ? limit : 4096
  let out_idxs = new Uint32Array(out_cap)
  let out_len = 0
  let out_pops = new Float64Array(out_cap)

  for (; h_len > 0;) {
    if (limit > 0 && out_len >= limit)
      break
    let top_pop = h_pop[0]
    if (top_pop < min_pop)
      break

    let cid = h_cid[0]
    let pos = h_pos[0]

    //Lazily evaluate fine cell progressively in descending bands so tiny villages are skipped on wide zooms
    if (pos < 0) {
      let emit_pos = -pos - 1
      let cur_floor = cell_floor_arr[cid]
      let next_floor: number
      if (limit <= 0 || store_fine_lens[cid] <= 128) {
        next_floor = 0
      } else if (cur_floor === Infinity) {
        next_floor = Math.max(min_pop, Math.min(top_pop*0.25, 25000))
      } else if (cur_floor > 4000) {
        next_floor = Math.max(min_pop, Math.floor(cur_floor*0.2))
      } else {
        next_floor = 0
      }
      ensureFineCellEvaluated(snap, cid, next_floor)
      let c_idxs_e = cell_idxs_arr[cid]
      let c_pops_e = cell_pops_arr[cid]
      let new_floor = cell_floor_arr[cid]
      let rep_cid: number
      let rep_int: number
      let rep_pop: number
      let rep_pos: number
      if (c_idxs_e && c_pops_e && emit_pos < c_idxs_e.length && c_pops_e[emit_pos] >= new_floor && c_pops_e[emit_pos] >= min_pop) {
        rep_cid = cid
        rep_int = h_int[0]
        rep_pop = c_pops_e[emit_pos]
        rep_pos = emit_pos
      } else if (cell_ready_arr[cid] === 0 && new_floor >= min_pop) {
        rep_cid = cid
        rep_int = h_int[0]
        rep_pop = new_floor
        rep_pos = -(emit_pos + 1)
      } else {
        h_len--
        if (h_len === 0)
          break
        rep_cid = h_cid[h_len]
        rep_int = h_int[h_len]
        rep_pop = h_pop[h_len]
        rep_pos = h_pos[h_len]
      }
      let cur = 0
      for (;;) {
        let l = (cur << 1) + 1
        if (l >= h_len)
          break
        let r = l + 1
        let largest = (r < h_len && h_pop[r] > h_pop[l]) ? r : l
        if (h_pop[largest] <= rep_pop)
          break
        h_cid[cur] = h_cid[largest]
        h_int[cur] = h_int[largest]
        h_pop[cur] = h_pop[largest]
        h_pos[cur] = h_pos[largest]
        cur = largest
      }
      h_cid[cur] = rep_cid
      h_int[cur] = rep_int
      h_pop[cur] = rep_pop
      h_pos[cur] = rep_pos
      continue
    }

    let c_idxs = cell_idxs_arr[cid]!
    let c_pops = cell_pops_arr[cid]!
    let is_int = h_int[0] === 1
    let idx = c_idxs[pos]
    let pop = c_pops[pos]
    let next_pos = pos + 1
    let c_floor = cell_floor_arr[cid]

    let rep_cid: number
    let rep_int: number
    let rep_pop: number
    let rep_pos: number
    if (next_pos < c_idxs.length && c_pops[next_pos] >= c_floor && c_pops[next_pos] >= min_pop) {
      rep_cid = cid
      rep_int = h_int[0]
      rep_pop = c_pops[next_pos]
      rep_pos = next_pos
    } else if (cell_ready_arr[cid] === 0 && c_floor >= min_pop) {
      //Need to evaluate deeper band of this cell before emitting items below c_floor
      let deeper_floor = c_floor > 4000 ? Math.max(min_pop, Math.floor(c_floor*0.2)) : 0
      ensureFineCellEvaluated(snap, cid, deeper_floor)
      let c_idxs2 = cell_idxs_arr[cid]
      let c_pops2 = cell_pops_arr[cid]
      let floor2 = cell_floor_arr[cid]
      //Skip any already-emitted prefix (everything > pop was emitted, and at equal pop advance past idx)
      let p2 = next_pos
      if (c_idxs2 && c_pops2) {
        //Locate next_pos safely since new items all have max_pop < c_floor <= pop, so prefix [0..pos] is unchanged!
        if (p2 < c_idxs2.length && c_pops2[p2] >= floor2 && c_pops2[p2] >= min_pop) {
          rep_cid = cid
          rep_int = h_int[0]
          rep_pop = c_pops2[p2]
          rep_pos = p2
        } else if (cell_ready_arr[cid] === 0 && floor2 >= min_pop) {
          rep_cid = cid
          rep_int = h_int[0]
          rep_pop = floor2
          rep_pos = -(p2 + 1)
        } else {
          h_len--
          rep_cid = h_len > 0 ? h_cid[h_len] : 0
          rep_int = h_len > 0 ? h_int[h_len] : 0
          rep_pop = h_len > 0 ? h_pop[h_len] : 0
          rep_pos = h_len > 0 ? h_pos[h_len] : 0
        }
      } else {
        h_len--
        rep_cid = h_len > 0 ? h_cid[h_len] : 0
        rep_int = h_len > 0 ? h_int[h_len] : 0
        rep_pop = h_len > 0 ? h_pop[h_len] : 0
        rep_pos = h_len > 0 ? h_pos[h_len] : 0
      }
    } else {
      h_len--
      if (h_len > 0) {
        rep_cid = h_cid[h_len]
        rep_int = h_int[h_len]
        rep_pop = h_pop[h_len]
        rep_pos = h_pos[h_len]
      } else {
        rep_cid = 0
        rep_int = 0
        rep_pop = 0
        rep_pos = 0
      }
    }

    if (h_len > 0) {
      let cur = 0
      for (;;) {
        let l = (cur << 1) + 1
        if (l >= h_len)
          break
        let r = l + 1
        let largest = (r < h_len && h_pop[r] > h_pop[l]) ? r : l
        if (h_pop[largest] <= rep_pop)
          break
        h_cid[cur] = h_cid[largest]
        h_int[cur] = h_int[largest]
        h_pop[cur] = h_pop[largest]
        h_pos[cur] = h_pos[largest]
        cur = largest
      }
      h_cid[cur] = rep_cid
      h_int[cur] = rep_int
      h_pop[cur] = rep_pop
      h_pos[cur] = rep_pos
    }

    if (cap_stamp[idx] === cap_gen)
      continue

    if (!is_int) {
      let c_lat = lat_arr[idx]
      let c_lon = lon_arr[idx]
      if (!b_wrap) {
        if (c_lon < b0 || c_lon > b2 || c_lat < b1 || c_lat > b3)
          continue
      } else {
        if ((c_lon < b0 && c_lon > b2) || c_lat < b1 || c_lat > b3)
          continue
      }
    }

    if (out_len >= out_cap) {
      let next_cap = out_cap*2
      let next_i = new Uint32Array(next_cap)
      let next_p = new Float64Array(next_cap)
      next_i.set(out_idxs)
      next_p.set(out_pops)
      out_idxs = next_i
      out_pops = next_p
      out_cap = next_cap
    }
    out_idxs[out_len] = idx
    out_pops[out_len] = pop
    out_len++
  }

  //Return statement
  return {
    count: out_len,
    idxs: out_idxs.subarray(0, out_len),
    pops: out_pops.subarray(0, out_len),
  }
}
