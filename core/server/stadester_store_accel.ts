import fs from 'fs'
import path from 'path'
import { DEFAULT_STADESTER_SCALING_CONFIG, getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import { parseYearMonthDay } from '../framework/stadester/city_metadata_framework.ts'
import { getPrimaryCityName, isCorruptedCityName } from '../framework/stadester/city_name_framework.ts'
import { AtlasBordersService } from './AtlasBordersService.ts'
import {
  CAP_STATE_ID_NULL,
  getActiveBinaryCapitalStateId,
  readSectionedBinaryFile,
  toTypedArray,
  writeSectionedBinaryFile,
  type BinaryDatasetStore,
} from './stadester_binary_format.ts'
import { getStateById, getStateCapitals, isStateAcapital } from './stadester_metadata.ts'
import { isCityInsideStateBBox } from './stadester_types.ts'

export let ACCEL_MAGIC = 'STADACC1'
export let ACCEL_VERSION = 1
export let ACCEL_NAME_NEEDS_CLEAN = 1
export let ACCEL_NAME_POP_DEPENDENT = 2
export let ACCEL_NAME_NEEDS_OTHER = 4

export interface CachedYearActiveCapitals {
  cap_idxs: Uint32Array
  cap_sids: Int32Array
  sid_by_idx: Map<number, number>
}

export interface StadesterStoreAccel {
  cap_max_year: Int16Array
  cap_min_year: Int16Array
  clean_name_bufs: Map<number, Buffer>
  clean_name_overrides: Map<number, string>
  country_dict: string[]
  country_idx: Uint16Array
  name_flags: Uint8Array
}

let accel_by_store = new WeakMap<BinaryDatasetStore, StadesterStoreAccel>()
let active_cap_cache_by_store = new WeakMap<BinaryDatasetStore, Map<string, CachedYearActiveCapitals>>()
let detail_fd_idle_timer: ReturnType<typeof setTimeout> | null = null
let detail_fd_pool = new Map<string, number>()
let max_active_cap_cache_entries = 200
let max_detail_fds = 16


/**
 * Schedules idle closure of pooled `.detail.pack` file descriptors so Windows shard renames never hit EPERM locks.
 *
 * @returns {void}
 */
function scheduleDetailFdPoolClose (): void {
  if (detail_fd_idle_timer)
    clearTimeout(detail_fd_idle_timer)
  detail_fd_idle_timer = setTimeout(() => {
    detail_fd_idle_timer = null
    closeDetailPackFdPool()
  }, 500)
  detail_fd_idle_timer.unref?.()
}


/**
 * Builds in-memory (and optionally disk-persisted) acceleration sidecar arrays for a `BinaryDatasetStore`:
 * - deduplicated country dictionary + `Uint16Array` country index per city;
 * - name normalisation bitflags + sparse pre-cleaned name overrides;
 * - temporal `[cap_min_year, cap_max_year]` bounds over `store.capital_city_indices`.
 *
 * @param {BinaryDatasetStore} arg0_store
 *
 * @returns {StadesterStoreAccel}
 */
function buildStoreAccel (arg0_store: BinaryDatasetStore): StadesterStoreAccel {
  //Convert from parameters
  let store = arg0_store

  //Declare local instance variables
  let cap_count = store.capital_city_indices.length
  let cap_max_year = new Int16Array(cap_count)
  let cap_min_year = new Int16Array(cap_count)
  let clean_indices: number[] = []
  let clean_name_bufs = new Map<number, Buffer>()
  let clean_name_overrides = new Map<number, string>()
  let clean_strings: string[] = []
  let count = store.count
  let country_dict: string[] = []
  let country_idx = new Uint16Array(count)
  let country_map = new Map<string, number>()
  let last_c_end = 0
  let last_c_id = 65535
  let last_c_start = 0
  let name_flags = new Uint8Array(count)

  //Function body
  let c_buf = store.country_buf
  let c_offs = store.country_offsets
  let n_buf = store.name_buf
  let n_offs = store.name_offsets

  for (let i = 0; i < count; i++) {
    let cs = c_offs[i]
    let ce = c_offs[i + 1]
    if (ce <= cs) {
      country_idx[i] = 65535
    } else {
      let c_len = ce - cs
      if (
        last_c_id !== 65535 &&
        c_len === (last_c_end - last_c_start) &&
        c_buf.compare(c_buf, last_c_start, last_c_end, cs, ce) === 0
      ) {
        country_idx[i] = last_c_id
      } else {
        let c_str = c_buf.toString('utf8', cs, ce)
        let cid = country_map.get(c_str)
        if (cid === undefined) {
          cid = country_dict.length
          if (cid < 65535) {
            country_dict.push(c_str)
            country_map.set(c_str, cid)
          } else {
            cid = 65535
          }
        }
        country_idx[i] = cid
        if (cid !== 65535) {
          last_c_id = cid
          last_c_start = cs
          last_c_end = ce
        }
      }
    }

    let ns = n_offs[i]
    let ne = n_offs[i + 1]
    let n_len = ne - ns
    //Quick ASCII byte scan for `;`, `(`, `[`, `?` and non-ASCII bytes
    let has_semi = false
    let has_syntax = false
    let has_q = false
    let has_non_ascii = false
    for (let b = ns; b < ne; b++) {
      let ch = n_buf[b]
      if (ch === 59) {
        has_semi = true
        has_syntax = true
      } else if (ch === 40 || ch === 91) {
        has_syntax = true
      } else if (ch === 63) {
        has_q = true
      } else if (ch >= 128) {
        has_non_ascii = true
      }
    }

    let nf = 0
    let first_ch = n_len > 0 ? n_buf[ns] : 0
    let needs_check = (
      has_semi ||
      has_q ||
      has_syntax ||
      has_non_ascii ||
      n_len <= 10 ||
      first_ch === 45 ||
      first_ch === 103 ||
      first_ch === 115 ||
      first_ch === 111
    )
    if (needs_check) {
      let nm_str = n_buf.toString('utf8', ns, ne)
      if (has_semi || isCorruptedCityName(nm_str))
        nf |= ACCEL_NAME_NEEDS_OTHER

      let p_lo = getPrimaryCityName(nm_str, 1000)
      let p_hi = getPrimaryCityName(nm_str, 200000)
      if (p_lo !== p_hi) {
        nf |= ACCEL_NAME_POP_DEPENDENT
      } else if (p_lo !== nm_str) {
        nf |= ACCEL_NAME_NEEDS_CLEAN
        clean_indices.push(i)
        clean_strings.push(p_lo)
        clean_name_overrides.set(i, p_lo)
        clean_name_bufs.set(i, Buffer.from(p_lo, 'utf8'))
      }
    }
    name_flags[i] = nf
  }

  for (let i = 0; i < cap_count; i++) {
    let idx = store.capital_city_indices[i]
    let len = store.cap_city_len[idx]
    if (len === 0) {
      cap_min_year[i] = 32767
      cap_max_year[i] = -32768
      continue
    }
    let off = store.cap_city_off[idx]
    let first_yr = Math.floor(store.cap_year_frac[off]) - 1
    let last_sid = store.cap_state_id[off + len - 1]
    let last_yr = (last_sid === CAP_STATE_ID_NULL || !last_sid)
      ? Math.ceil(store.cap_year_frac[off + len - 1]) + 1
      : 32767
    cap_min_year[i] = Math.max(-32768, Math.min(32767, first_yr))
    cap_max_year[i] = Math.max(-32768, Math.min(32767, last_yr))
  }

  //Persist compact sidecar asynchronously-safe on first build when dataset_dir exists
  let opt_scaling = getOptimisationConfig().config?.stadester_scaling || DEFAULT_STADESTER_SCALING_CONFIG
  if (opt_scaling.enable_accel_sidecar !== false && store.dataset_dir) {
    try {
      let accel_path = path.join(store.dataset_dir, 'accel_v1.bin')
      let hot_sig = getHotIndexSigForDir(store.dataset_dir)
      let clean_buf = Buffer.from(JSON.stringify({ idx: clean_indices, str: clean_strings }), 'utf8')
      let c_dict_buf = Buffer.from(JSON.stringify(country_dict), 'utf8')
      writeSectionedBinaryFile(
        accel_path,
        ACCEL_MAGIC,
        {
          count,
          hot_sig,
          version: ACCEL_VERSION,
        },
        [
          { data: country_idx, name: 'country_idx' },
          { data: name_flags, name: 'name_flags' },
          { data: cap_min_year, name: 'cap_min_year' },
          { data: cap_max_year, name: 'cap_max_year' },
          { data: c_dict_buf, name: 'country_dict' },
          { data: clean_buf, name: 'clean_overrides' },
        ]
      )
    } catch {
      //Ignore non-fatal sidecar write failures on read-only mounts
    }
  }

  //Return statement
  return {
    cap_max_year,
    cap_min_year,
    clean_name_bufs,
    clean_name_overrides,
    country_dict,
    country_idx,
    name_flags,
  }
}


/**
 * Closes all pooled `.detail.pack` file descriptors (invoked on store reload or cache clear).
 *
 * @returns {void}
 */
export function closeDetailPackFdPool (): void {
  //Function body
  if (detail_fd_idle_timer) {
    clearTimeout(detail_fd_idle_timer)
    detail_fd_idle_timer = null
  }
  for (let fd of detail_fd_pool.values()) {
    try {
      fs.closeSync(fd)
    } catch {}
  }
  detail_fd_pool.clear()
}


/**
 * Resolves and caches active capital state IDs for `(year, month, day)` across all `store.capital_city_indices`.
 * Eliminates scanning all ~4 500 capital records on every single viewport/year query.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_year
 * @param {number} [arg2_month]
 * @param {number} [arg3_day]
 *
 * @returns {CachedYearActiveCapitals}
 */
export function getCachedActiveCapitalStateIdsForYear (
  arg0_store: BinaryDatasetStore,
  arg1_year: number,
  arg2_month?: number,
  arg3_day?: number
): CachedYearActiveCapitals {
  //Convert from parameters
  let day = arg3_day
  let month = arg2_month
  let store = arg0_store
  let target_year = arg1_year

  //Declare local instance variables
  let accel = getStoreAccel(store)
  let cache = active_cap_cache_by_store.get(store)
  let cap_target_frac = (month !== undefined || day !== undefined)
    ? parseYearMonthDay(`${Math.floor(target_year)}.${month || 1}.${day || 1}`).year_frac
    : target_year
  let floor_yr = Math.floor(target_year)
  let cache_key = `${cap_target_frac}:${floor_yr}`

  //Guard clauses
  if (!cache) {
    cache = new Map()
    active_cap_cache_by_store.set(store, cache)
  }
  if (cache.has(cache_key))
    return cache.get(cache_key)!

  //Function body
  let active_state_ids = AtlasBordersService.getActiveStateIdsAtDate(floor_yr, month, day)
  let cap_idxs_list: number[] = []
  let cap_sids_list: number[] = []
  let sid_by_idx = new Map<number, number>()
  let state_cache = new Map<number, any>()

  let getCachedState = function (arg0_sid: number): any {
    if (state_cache.has(arg0_sid))
      return state_cache.get(arg0_sid)
    let st = getStateById(arg0_sid)
    state_cache.set(arg0_sid, st)
    return st
  }

  let cap_indices = store.capital_city_indices
  let cap_max_arr = accel.cap_max_year
  let cap_min_arr = accel.cap_min_year
  let coord_ref = { lat: 0, lon: 0 }

  for (let i = 0; i < cap_indices.length; i++) {
    if (floor_yr < cap_min_arr[i] || floor_yr > cap_max_arr[i])
      continue

    let idx = cap_indices[i]
    coord_ref.lat = store.lat[idx]
    coord_ref.lon = store.lon[idx]
    let found_sid = getActiveBinaryCapitalStateId(store, idx, cap_target_frac, (arg0_sid, arg1_y_frac) => {
      let state = getCachedState(arg0_sid)
      if (!state || isStateAcapital(arg0_sid))
        return false
      let start_bound = state._start_frac !== undefined ? state._start_frac : (state.start_year !== undefined ? state.start_year : -99999)
      let stop_bound = state._stop_frac !== undefined ? state._stop_frac : (state.stop_year !== undefined ? state.stop_year : 99999)
      let is_time_valid = (arg1_y_frac >= start_bound && arg1_y_frac <= stop_bound) ||
        (Math.floor(arg1_y_frac) >= (state.start_year ?? -99999) && Math.floor(arg1_y_frac) <= (state.stop_year ?? 99999))
      if (!is_time_valid)
        return false
      if (active_state_ids && active_state_ids.size > 0) {
        if (!active_state_ids.has(arg0_sid) && !state.is_contemporary && !(state.stop_year >= 2020 && arg1_y_frac >= 1975))
          return false
      }
      if (!isCityInsideStateBBox(coord_ref, state, 0.75))
        return false
      return true
    })

    if (found_sid !== null && getCachedState(found_sid)) {
      cap_idxs_list.push(idx)
      cap_sids_list.push(found_sid)
      sid_by_idx.set(idx, found_sid)
    }
  }

  let entry: CachedYearActiveCapitals = {
    cap_idxs: new Uint32Array(cap_idxs_list),
    cap_sids: new Int32Array(cap_sids_list),
    sid_by_idx,
  }

  if (cache.size >= max_active_cap_cache_entries) {
    let oldest = cache.keys().next().value
    if (oldest !== undefined)
      cache.delete(oldest)
  }
  cache.set(cache_key, entry)

  //Return statement
  return entry
}


/**
 * Computes filesystem signature string (`size:mtimeMs`) for a dataset's `hot_index.bin`.
 *
 * @param {string} arg0_dataset_dir
 *
 * @returns {string}
 */
function getHotIndexSigForDir (arg0_dataset_dir: string): string {
  //Convert from parameters
  let dataset_dir = arg0_dataset_dir

  //Function body
  try {
    let hot_path = path.join(dataset_dir, 'hot_index.bin')
    if (!fs.existsSync(hot_path))
      return 'missing'
    let st = fs.statSync(hot_path)
    return `${st.size}:${Math.round(st.mtimeMs)}`
  } catch {
    return 'error'
  }
}


/**
 * Returns (or lazily loads/builds and attaches) the `StadesterStoreAccel` sidecar for a binary store.
 *
 * @param {BinaryDatasetStore} arg0_store
 *
 * @returns {StadesterStoreAccel}
 */
export function getStoreAccel (arg0_store: BinaryDatasetStore): StadesterStoreAccel {
  //Convert from parameters
  let store = arg0_store

  //Guard clauses
  let existing = accel_by_store.get(store)
  if (existing)
    return existing

  //Warm states registry & state capitals once before first capital resolution
  getStateById(1)
  getStateCapitals()

  //Function body
  let opt_scaling = getOptimisationConfig().config?.stadester_scaling || DEFAULT_STADESTER_SCALING_CONFIG
  if (opt_scaling.enable_accel_sidecar !== false && store.dataset_dir) {
    let accel_path = path.join(store.dataset_dir, 'accel_v1.bin')
    if (fs.existsSync(accel_path)) {
      try {
        let hot_sig = getHotIndexSigForDir(store.dataset_dir)
        let loaded = readSectionedBinaryFile(accel_path, ACCEL_MAGIC)
        if (
          Number(loaded.meta?.version || 0) === ACCEL_VERSION &&
          Number(loaded.meta?.count || 0) === store.count &&
          loaded.meta?.hot_sig === hot_sig
        ) {
          let sec = loaded.sections
          let country_dict: string[] = JSON.parse(sec.get('country_dict')!.toString('utf8'))
          let clean_obj: { idx: number[]; str: string[] } = JSON.parse(sec.get('clean_overrides')!.toString('utf8'))
          let clean_name_bufs = new Map<number, Buffer>()
          let clean_name_overrides = new Map<number, string>()
          for (let i = 0; i < clean_obj.idx.length; i++) {
            clean_name_overrides.set(clean_obj.idx[i], clean_obj.str[i])
            clean_name_bufs.set(clean_obj.idx[i], Buffer.from(clean_obj.str[i], 'utf8'))
          }

          let accel: StadesterStoreAccel = {
            cap_max_year: toTypedArray(sec.get('cap_max_year')!, Int16Array, 2),
            cap_min_year: toTypedArray(sec.get('cap_min_year')!, Int16Array, 2),
            clean_name_bufs,
            clean_name_overrides,
            country_dict,
            country_idx: toTypedArray(sec.get('country_idx')!, Uint16Array, 2),
            name_flags: sec.get('name_flags')!,
          }
          accel_by_store.set(store, accel)
          return accel
        }
      } catch {
        //Rebuild sidecar if corrupt or stale
      }
    }
  }

  let built = buildStoreAccel(store)
  accel_by_store.set(store, built)

  //Return statement
  return built
}


/**
 * Reads a single city's JSON detail record from a shard `.detail.pack` file via O(1) pread
 * using an LRU pool of open file descriptors to eliminate open/close syscall overhead.
 *
 * @param {string} arg0_pack_path
 * @param {number} arg1_offset
 * @param {number} arg2_length
 *
 * @returns {any | null}
 */
export function readDetailPackRecordPooled (
  arg0_pack_path: string,
  arg1_offset: number,
  arg2_length: number
): any | null {
  //Convert from parameters
  let length = arg2_length
  let offset = arg1_offset
  let pack_path = arg0_pack_path

  //Guard clauses
  if (!pack_path || length <= 0)
    return null

  //Declare local instance variables
  let buf = Buffer.allocUnsafe(length)
  let fd: number | undefined = detail_fd_pool.get(pack_path)

  //Function body
  if (fd === undefined) {
    if (!fs.existsSync(pack_path))
      return null
    try {
      fd = fs.openSync(pack_path, 'r')
    } catch {
      return null
    }
    if (detail_fd_pool.size >= max_detail_fds) {
      let oldest_path = detail_fd_pool.keys().next().value
      if (oldest_path !== undefined) {
        let old_fd = detail_fd_pool.get(oldest_path)
        detail_fd_pool.delete(oldest_path)
        if (old_fd !== undefined) {
          try {
            fs.closeSync(old_fd)
          } catch {}
        }
      }
    }
    detail_fd_pool.set(pack_path, fd)
  } else {
    //Touch LRU order
    detail_fd_pool.delete(pack_path)
    detail_fd_pool.set(pack_path, fd)
  }

  try {
    let n_read = fs.readSync(fd, buf, 0, length, offset)
    scheduleDetailFdPoolClose()
    if (n_read < length)
      return null
    //Return statement
    return JSON.parse(buf.toString('utf8'))
  } catch {
    //Handle stale/closed FD transparently on next attempt
    detail_fd_pool.delete(pack_path)
    try {
      fs.closeSync(fd)
    } catch {}
    //Return statement
    return null
  }
}
