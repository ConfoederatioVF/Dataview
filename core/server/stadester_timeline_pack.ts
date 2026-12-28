import { getPrimaryCityName } from '../framework/stadester/city_name_framework.ts'
import {
  STADTL_HEADER_BYTES,
  STADTL_MAGIC,
  STADTL_VERSION,
} from '../framework/stadester/stadester_timeline_format.ts'
import { AtlasBordersService, registerAtlasCacheClearer } from './AtlasBordersService.ts'
import {
  FLAG_HAS_HIST_NAMES,
  readPackedString,
  type BinaryDatasetStore,
} from './stadester_binary_format.ts'
import {
  getBinaryStoreSignature,
  registerBinaryStoreSwapListener,
} from './stadester_compiler.ts'
import { getDefaultStadesterDatasetId, getStadesterConfig } from './stadester_config_loader.ts'
import { getBinaryDatasetStoreAsync } from './stadester_loader.ts'
import { getAuthoritativeCapitalsAtYear } from './stadester_queries.ts'
import {
  ACCEL_NAME_NEEDS_CLEAN,
  ACCEL_NAME_POP_DEPENDENT,
  getStoreAccel,
  type StadesterStoreAccel,
} from './stadester_store_accel.ts'
import {
  buildWindowBBoxCandidates,
  fastComputeGrowthRate,
  selectBinaryCitiesForWire,
  type BinaryCitySelection,
} from './stadester_wire_v3.ts'
import {
  resolveCapitalAttributesForWire,
  resolveHistNameIdxIfDifferent,
} from './stadester_wire_v3_pack.ts'
import { isForegroundIoBusy, waitForBackgroundIoSlotAsync } from './server_io_priority.ts'

export interface StadesterTimelinePackInput {
  background?: boolean
  bbox?: [number, number, number, number]
  borderDataset?: string
  dataset?: string
  endYear: number
  includeAliases?: boolean
  isCancelled?: () => boolean
  maxCities?: number
  minPop?: number
  startYear: number
  step?: number
}

interface CapRecord {
  color_id: number
  local_idx: number
  name_id: number
  state_id: number
}

interface NameOverrideRecord {
  buf: Buffer
  local_idx: number
}

interface PackedFrameData {
  caps: CapRecord[]
  growths: Float32Array
  name_overrides: NameOverrideRecord[]
  pool_idxs: Uint32Array
  pops: Float32Array
  year: number
}

let MAX_STADESTER_TL_FRAMES = 128
let MAX_TL_CACHE_BYTES = 256*1024*1024
let MAX_TL_CACHE_ENTRIES = 48
let timeline_pack_lru = new Map<string, Buffer>()
let timeline_pack_lru_bytes = 0
let default_prewarm_promise: Promise<void> | null = null


/**
 * Clears cached `STADTL01` binary timeline packs.
 *
 * @returns {void}
 */
export function clearStadesterTimelinePackCache (): void {
  //Function body
  timeline_pack_lru.clear()
  timeline_pack_lru_bytes = 0
  default_prewarm_promise = null
}

registerBinaryStoreSwapListener(() => {
  clearStadesterTimelinePackCache()
})
registerAtlasCacheClearer(() => {
  clearStadesterTimelinePackCache()
})


/**
 * Looks up a cached `STADTL01` Buffer while refreshing LRU recency.
 *
 * @param {string} arg0_key
 *
 * @returns {Buffer | undefined}
 */
export function getCachedStadesterTimelinePack (arg0_key: string): Buffer | undefined {
  //Convert from parameters
  let key = arg0_key

  //Declare local instance variables
  let hit = timeline_pack_lru.get(key)

  //Guard clauses
  if (!hit)
    return undefined

  //Function body
  timeline_pack_lru.delete(key)
  timeline_pack_lru.set(key, hit)

  //Return statement
  return hit
}


/**
 * Stores a packed `STADTL01` Buffer in the bounded RAM LRU cache.
 *
 * @param {string} arg0_key
 * @param {Buffer} arg1_buf
 *
 * @returns {void}
 */
function putStadesterTimelinePackCache (arg0_key: string, arg1_buf: Buffer): void {
  //Convert from parameters
  let buf = arg1_buf
  let key = arg0_key

  //Guard clauses
  if (buf.byteLength > 48*1024*1024)
    return

  //Function body
  let prev = timeline_pack_lru.get(key)
  if (prev) {
    timeline_pack_lru_bytes = Math.max(0, timeline_pack_lru_bytes - prev.byteLength)
    timeline_pack_lru.delete(key)
  }

  for (; timeline_pack_lru.size >= MAX_TL_CACHE_ENTRIES ||
    (timeline_pack_lru.size > 0 && (timeline_pack_lru_bytes + buf.byteLength) > MAX_TL_CACHE_BYTES);) {
    let oldest = timeline_pack_lru.keys().next().value
    if (oldest === undefined)
      break
    let ev = timeline_pack_lru.get(oldest)!
    timeline_pack_lru_bytes = Math.max(0, timeline_pack_lru_bytes - ev.byteLength)
    timeline_pack_lru.delete(oldest)
  }

  timeline_pack_lru.set(key, buf)
  timeline_pack_lru_bytes += buf.byteLength
}


/**
 * Builds canonical year sequence for a Stadestér timeline pack, skipping astronomical year 0.
 *
 * @param {number} arg0_start_year
 * @param {number} arg1_end_year
 * @param {number} arg2_step
 *
 * @returns {number[]}
 */
function buildYearList (arg0_start_year: number, arg1_end_year: number, arg2_step: number): number[] {
  //Convert from parameters
  let end_y = Math.max(-10000, Math.min(2026, Math.floor(arg1_end_year)))
  let start_y = Math.max(-10000, Math.min(2026, Math.floor(arg0_start_year)))
  let step = Math.max(1, Math.min(200, Math.round(arg2_step)))

  //Guard clauses
  if (end_y < start_y) {
    let tmp = start_y
    start_y = end_y
    end_y = tmp
  }

  //Declare local instance variables
  let years: number[] = []

  //Function body
  for (let y = start_y; y <= end_y && years.length < MAX_STADESTER_TL_FRAMES; y += step) {
    let adj = (y === 0) ? 1 : y
    if (years.length === 0 || years[years.length - 1] !== adj)
      years.push(adj)
  }
  if (years.length > 0 && years[years.length - 1] < end_y && years.length < MAX_STADESTER_TL_FRAMES) {
    let last_y = (end_y === 0) ? 1 : end_y
    if (years[years.length - 1] !== last_y)
      years.push(last_y)
  }

  //Return statement
  return years
}


/**
 * Resolves the canonical default UTF-8 display name Buffer for a pool city index.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {StadesterStoreAccel} arg1_accel
 * @param {number} arg2_city_idx
 *
 * @returns {Buffer}
 */
function resolveDefaultPoolNameBuf (
  arg0_store: BinaryDatasetStore,
  arg1_accel: StadesterStoreAccel,
  arg2_city_idx: number
): Buffer {
  let clean_b = arg1_accel.clean_name_bufs.get(arg2_city_idx)
  if (clean_b)
    return clean_b
  let clean_ovr = arg1_accel.clean_name_overrides.get(arg2_city_idx)
  if (clean_ovr)
    return Buffer.from(clean_ovr, 'utf8')
  let s = arg0_store.name_offsets[arg2_city_idx]
  let e = arg0_store.name_offsets[arg2_city_idx + 1]
  return arg0_store.name_buf.subarray(s, e)
}


/**
 * Packs a deduplicated `STADTL01` binary timeline Buffer across `[startYear..endYear]` with bit-exact
 * parity to `/api/stadester/cities.json` (`STADWIR3`).
 *
 * @param {StadesterTimelinePackInput} arg0_opts
 *
 * @returns {Promise<Buffer | null>}
 */
let inflight_stadester_packs = new Map<string, Promise<Buffer | null>>()

/**
 * Builds a deduplicated `STADTL01` binary timeline pack across `[startYear..endYear]`.
 *
 * @param {StadesterTimelinePackInput} arg0_opts
 *
 * @returns {Promise<Buffer | null>}
 */
export async function buildStadesterTimelinePackAsync (arg0_opts: StadesterTimelinePackInput): Promise<Buffer | null> {
  //Convert from parameters
  let opts = arg0_opts

  //Declare local instance variables
  let dataset = opts.dataset || getDefaultStadesterDatasetId()
  let include_aliases = Boolean(opts.includeAliases)
  let max_cities = (opts.maxCities !== undefined) ? Math.max(0, Math.floor(opts.maxCities)) : 4000
  let min_pop = (opts.minPop !== undefined) ? Math.max(0.01, opts.minPop) : 0.01
  let step = Math.max(1, Math.min(200, Math.round(opts.step ?? 1)))
  let years = buildYearList(opts.startYear, opts.endYear, step)

  //Guard clauses
  if (years.length === 0)
    return null

  let border_dataset: 'defacto_borders' | 'dejure_borders' = (
    opts.borderDataset === 'dejure_borders' ||
    opts.borderDataset === 'simplified_borders' ||
    opts.borderDataset === 'statistical_borders'
  ) ? 'dejure_borders' : 'defacto_borders'
  let bbox_tag = opts.bbox ? opts.bbox.map((arg0_v) => Number(arg0_v.toFixed(2))).join(',') : ''

  let store_res = await getBinaryDatasetStoreAsync(dataset)
  let store = store_res?.store
  if (!store || store.count === 0)
    return null

  let store_sig = getBinaryStoreSignature(dataset)
  let cache_key = `${dataset}:${store_sig}:${border_dataset}:${years[0]}:${years[years.length - 1]}:s${step}:${min_pop}:${max_cities}:${include_aliases ? 1 : 0}:${bbox_tag}`
  let cached = getCachedStadesterTimelinePack(cache_key)
  if (cached)
    return cached

  let existing_inflight = inflight_stadester_packs.get(cache_key)
  if (existing_inflight)
    return existing_inflight

  let shared_promise = buildStadesterTimelinePackUncachedAsync(
    opts,
    store,
    cache_key,
    border_dataset,
    years,
    min_pop,
    max_cities,
    include_aliases,
    dataset,
    step
  ).finally(() => {
    if (inflight_stadester_packs.get(cache_key) === shared_promise)
      inflight_stadester_packs.delete(cache_key)
  })
  inflight_stadester_packs.set(cache_key, shared_promise)

  //Return statement
  return shared_promise
}


/**
 * Internal uncached builder for a deduplicated `STADTL01` binary timeline pack.
 *
 * @param {StadesterTimelinePackInput} arg0_opts
 * @param {any} arg1_store
 * @param {string} arg2_cache_key
 * @param {'defacto_borders' | 'dejure_borders'} arg3_border_dataset
 * @param {number[]} arg4_years
 * @param {number} arg5_min_pop
 * @param {number} arg6_max_cities
 * @param {boolean} arg7_include_aliases
 * @param {string} arg8_dataset
 * @param {number} arg9_step
 *
 * @returns {Promise<Buffer | null>}
 */
async function buildStadesterTimelinePackUncachedAsync (
  arg0_opts: StadesterTimelinePackInput,
  arg1_store: any,
  arg2_cache_key: string,
  arg3_border_dataset: 'defacto_borders' | 'dejure_borders',
  arg4_years: number[],
  arg5_min_pop: number,
  arg6_max_cities: number,
  arg7_include_aliases: boolean,
  arg8_dataset: string,
  arg9_step: number
): Promise<Buffer | null> {
  //Convert from parameters
  let border_dataset = arg3_border_dataset
  let cache_key = arg2_cache_key
  let dataset = arg8_dataset
  let include_aliases = arg7_include_aliases
  let max_cities = arg6_max_cities
  let min_pop = arg5_min_pop
  let opts = arg0_opts.background ? arg0_opts : { ...arg0_opts, isCancelled: undefined }
  let step = arg9_step
  let store = arg1_store
  let years = arg4_years

  //Function body
  let accel = getStoreAccel(store)
  let store_c_dict = accel.country_dict
  let store_c_idx = accel.country_idx
  let store_n_flags = accel.name_flags
  let store_flags = store.flags
  let store_r_idx = store.region_idx
  let store_regions = store.regions

  //Deduplicated city pool + dictionary tables
  let city_to_pool = new Int32Array(store.count)
  city_to_pool.fill(-1)
  let pool_city_idxs: number[] = []
  let pool_default_name_bufs: Buffer[] = []

  let country_remap = new Int32Array(Math.max(1024, store_c_dict.length))
  country_remap.fill(-1)
  let local_country_dict: string[] = []

  let region_remap = new Int32Array(Math.max(1024, store_regions.length))
  region_remap.fill(-1)
  let local_region_dict: string[] = []

  let cap_color_map = new Map<string, number>()
  let cap_color_dict: string[] = []
  let cap_name_map = new Map<string, number>()
  let cap_name_dict: string[] = []
  let hist_clean_cache = new Map<number, Buffer>()

  let getPoolIdx = (arg0_c_idx: number): number => {
    let existing = city_to_pool[arg0_c_idx]
    if (existing !== -1)
      return existing
    let pid = pool_city_idxs.length
    city_to_pool[arg0_c_idx] = pid
    pool_city_idxs.push(arg0_c_idx)
    pool_default_name_bufs.push(resolveDefaultPoolNameBuf(store, accel, arg0_c_idx))

    let cid = store_c_idx[arg0_c_idx]
    if (cid !== 65535 && cid < store_c_dict.length && country_remap[cid] === -1) {
      if (local_country_dict.length < 65535) {
        country_remap[cid] = local_country_dict.length
        local_country_dict.push(store_c_dict[cid])
      } else {
        country_remap[cid] = 65535
      }
    }
    let rid = store_r_idx[arg0_c_idx]
    if (rid !== 65535 && rid < store_regions.length && region_remap[rid] === -1) {
      if (local_region_dict.length < 65535 && store_regions[rid]) {
        region_remap[rid] = local_region_dict.length
        local_region_dict.push(store_regions[rid])
      } else {
        region_remap[rid] = 65535
      }
    }
    return pid
  }

  let getCapColorId = (arg0_val: string | null): number => {
    if (!arg0_val)
      return 65535
    let hit = cap_color_map.get(arg0_val)
    if (hit !== undefined)
      return hit
    if (cap_color_dict.length >= 65534)
      return 65535
    let id = cap_color_dict.length
    cap_color_dict.push(arg0_val)
    cap_color_map.set(arg0_val, id)
    return id
  }

  let getCapNameId = (arg0_val: string | null): number => {
    if (!arg0_val)
      return 65535
    let hit = cap_name_map.get(arg0_val)
    if (hit !== undefined)
      return hit
    if (cap_name_dict.length >= 65534)
      return 65535
    let id = cap_name_dict.length
    cap_name_dict.push(arg0_val)
    cap_name_map.set(arg0_val, id)
    return id
  }

  let frames: PackedFrameData[] = new Array(years.length)
  let total_frame_entries = 0
  let total_cap_entries = 0
  let total_name_overrides = 0
  let override_str_bytes_len = 0

  let window_candidates = (opts.bbox && years.length > 1)
    ? buildWindowBBoxCandidates(store, opts.bbox, years[0], years[years.length - 1], min_pop)
    : undefined

  for (let fi = 0; fi < years.length; fi++) {
    if (opts.isCancelled && opts.isCancelled())
      return null
    if (fi > 0) {
      if (opts.background) {
        if (isForegroundIoBusy())
          await waitForBackgroundIoSlotAsync({ should_abort: opts.isCancelled })
        else
          await new Promise<void>((arg0_r) => setImmediate(arg0_r))
      } else if ((fi & 3) === 0 && years.length > 8) {
        await new Promise<void>((arg0_r) => setImmediate(arg0_r))
      }
    }
    if (opts.isCancelled && opts.isCancelled())
      return null
    let yr = years[fi]
    let auth_caps = getAuthoritativeCapitalsAtYear(dataset, yr, undefined, undefined, border_dataset)
    let live_state_colors = AtlasBordersService.getActiveStateColorsAtDate(yr, undefined, undefined, border_dataset)
    let sel: BinaryCitySelection = selectBinaryCitiesForWire(
      store,
      yr,
      {
        bbox: opts.bbox,
        dataset: border_dataset,
        include_other_names: include_aliases,
        max_cities,
        min_pop,
        preserve_capitals: true,
        skip_spatial_snapshot: true,
        window_candidates,
      },
      auth_caps
    )

    let n = sel.count
    let pool_idxs = new Uint32Array(n)
    let pops = new Float32Array(n)
    let growths = new Float32Array(n)
    let caps: CapRecord[] = []
    let name_overrides: NameOverrideRecord[] = []

    for (let i = 0; i < n; i++) {
      let c_idx = sel.idxs[i]
      let pop = sel.pops[i]
      let pid = getPoolIdx(c_idx)
      pool_idxs[i] = pid
      pops[i] = pop
      growths[i] = fastComputeGrowthRate(store, c_idx, yr)

      if (sel.is_cap[i] === 1) {
        let cap_attrs = resolveCapitalAttributesForWire(
          store,
          accel,
          c_idx,
          sel.auth_cap_by_idx.get(c_idx),
          sel.sid_by_idx.get(c_idx),
          live_state_colors
        )
        caps.push({
          color_id: getCapColorId(cap_attrs.cap_color),
          local_idx: i,
          name_id: getCapNameId(cap_attrs.cap_name),
          state_id: cap_attrs.cap_sid,
        })
      }

      //Resolve historical or pop-dependent name overrides relative to the pool default name
      let ovr_buf: Buffer | null = null
      if ((store_flags[c_idx] & FLAG_HAS_HIST_NAMES) !== 0) {
        let hr = resolveHistNameIdxIfDifferent(store, c_idx, yr)
        if (hr !== -1) {
          let cached_hb = hist_clean_cache.get(hr)
          if (!cached_hb) {
            let hist_nm = readPackedString(store.hist_name_buf, store.hist_name_off, hr)
            let cleaned = getPrimaryCityName(hist_nm, pop*1000)
            cached_hb = Buffer.from(cleaned, 'utf8')
            hist_clean_cache.set(hr, cached_hb)
          }
          ovr_buf = cached_hb
        }
      } else if ((store_n_flags[c_idx] & (ACCEL_NAME_POP_DEPENDENT | ACCEL_NAME_NEEDS_CLEAN)) !== 0) {
        if ((store_n_flags[c_idx] & ACCEL_NAME_POP_DEPENDENT) !== 0) {
          let raw_nm = readPackedString(store.name_buf, store.name_offsets, c_idx)
          let cleaned = getPrimaryCityName(raw_nm, pop*1000)
          let def_buf = pool_default_name_bufs[pid]
          let cand_buf = Buffer.from(cleaned, 'utf8')
          if (!cand_buf.equals(def_buf))
            ovr_buf = cand_buf
        }
      }

      if (ovr_buf && !ovr_buf.equals(pool_default_name_bufs[pid])) {
        name_overrides.push({ buf: ovr_buf, local_idx: i })
        override_str_bytes_len += ovr_buf.byteLength
      }
    }

    frames[fi] = {
      caps,
      growths,
      name_overrides,
      pool_idxs,
      pops,
      year: yr,
    }
    total_frame_entries += n
    total_cap_entries += caps.length
    total_name_overrides += name_overrides.length
  }

  let num_frames = frames.length
  let num_pool_cities = pool_city_idxs.length
  let key_bytes_len = 0
  let name_bytes_len = 0
  for (let p = 0; p < num_pool_cities; p++) {
    let c_idx = pool_city_idxs[p]
    key_bytes_len += (store.key_offsets[c_idx + 1] - store.key_offsets[c_idx])
    name_bytes_len += pool_default_name_bufs[p].byteLength
  }

  let country_dict_buf = local_country_dict.length > 0 ? Buffer.from(local_country_dict.join('\0'), 'utf8') : Buffer.alloc(0)
  let region_dict_buf = local_region_dict.length > 0 ? Buffer.from(local_region_dict.join('\0'), 'utf8') : Buffer.alloc(0)
  let cap_col_dict_buf = cap_color_dict.length > 0 ? Buffer.from(cap_color_dict.join('\0'), 'utf8') : Buffer.alloc(0)
  let cap_nm_dict_buf = cap_name_dict.length > 0 ? Buffer.from(cap_name_dict.join('\0'), 'utf8') : Buffer.alloc(0)

  let a4 = (arg0_n: number) => (arg0_n + 3) & ~3
  let pool_idx_bytes = (num_pool_cities <= 65535) ? a4(total_frame_entries*2) : total_frame_entries*4
  let pop_growth_bytes = a4(total_frame_entries*2)*2

  let total_bytes =
    STADTL_HEADER_BYTES +
    num_pool_cities*8 +
    a4(num_pool_cities*2)*2 +
    (num_pool_cities + 1)*4 +
    a4(key_bytes_len) +
    (num_pool_cities + 1)*4 +
    a4(name_bytes_len) +
    4 + a4(country_dict_buf.byteLength) +
    4 + a4(region_dict_buf.byteLength) +
    num_frames*4 +
    (num_frames + 1)*4 +
    pool_idx_bytes +
    pop_growth_bytes +
    4 + a4(cap_col_dict_buf.byteLength) +
    4 + a4(cap_nm_dict_buf.byteLength) +
    (num_frames + 1)*4 +
    a4(total_cap_entries*2) +
    total_cap_entries*4 +
    a4(total_cap_entries*2)*2 +
    (num_frames + 1)*4 +
    a4(total_name_overrides*2) +
    (total_name_overrides + 1)*4 +
    a4(override_str_bytes_len)

  let out = Buffer.allocUnsafeSlow(total_bytes)
  out.write(STADTL_MAGIC, 0, 8, 'ascii')
  out.writeUInt32LE(STADTL_VERSION, 8)
  out.writeInt32LE(years[0], 12)
  out.writeInt32LE(years[years.length - 1], 16)
  out.writeInt32LE(step, 20)
  out.writeUInt32LE(num_frames, 24)
  out.writeUInt32LE(num_pool_cities, 28)
  out.writeUInt32LE(local_country_dict.length, 32)
  out.writeUInt32LE(local_region_dict.length, 36)
  out.writeUInt32LE(key_bytes_len, 40)
  out.writeUInt32LE(name_bytes_len, 44)
  out.writeUInt32LE(total_frame_entries, 48)
  out.writeUInt32LE(total_cap_entries, 52)
  out.writeUInt32LE(total_name_overrides, 56)
  out.writeUInt32LE(override_str_bytes_len, 60)

  let ab = out.buffer
  let bo = out.byteOffset
  let off = STADTL_HEADER_BYTES

  let writeDictBuf = (arg0_buf: Buffer) => {
    out.writeUInt32LE(arg0_buf.byteLength, off); off += 4
    if (arg0_buf.byteLength > 0) {
      arg0_buf.copy(out, off)
      let al = a4(arg0_buf.byteLength)
      if (al > arg0_buf.byteLength)
        out.fill(0, off + arg0_buf.byteLength, off + al)
      off += al
    }
  }

  //Section 1: Shared city pool
  let p_coords = new Float32Array(ab, bo + off, num_pool_cities*2); off += num_pool_cities*8
  let p_cids = new Uint16Array(ab, bo + off, num_pool_cities)
  if (a4(num_pool_cities*2) > num_pool_cities*2) out.fill(0, off + num_pool_cities*2, off + a4(num_pool_cities*2))
  off += a4(num_pool_cities*2)
  let p_rids = new Uint16Array(ab, bo + off, num_pool_cities)
  if (a4(num_pool_cities*2) > num_pool_cities*2) out.fill(0, off + num_pool_cities*2, off + a4(num_pool_cities*2))
  off += a4(num_pool_cities*2)
  let p_koffs = new Uint32Array(ab, bo + off, num_pool_cities + 1); off += (num_pool_cities + 1)*4
  let p_kstart = off
  if (a4(key_bytes_len) > key_bytes_len) out.fill(0, p_kstart + key_bytes_len, p_kstart + a4(key_bytes_len))
  off += a4(key_bytes_len)
  let p_noffs = new Uint32Array(ab, bo + off, num_pool_cities + 1); off += (num_pool_cities + 1)*4
  let p_nstart = off
  if (a4(name_bytes_len) > name_bytes_len) out.fill(0, p_nstart + name_bytes_len, p_nstart + a4(name_bytes_len))
  off += a4(name_bytes_len)

  let k_rel = 0
  let n_rel = 0
  for (let p = 0; p < num_pool_cities; p++) {
    let c_idx = pool_city_idxs[p]
    p_coords[p*2] = store.lat[c_idx]
    p_coords[p*2 + 1] = store.lon[c_idx]
    let cid = store_c_idx[c_idx]
    p_cids[p] = (cid !== 65535 && cid < store_c_dict.length && country_remap[cid] !== -1) ? country_remap[cid] : 65535
    let rid = store_r_idx[c_idx]
    p_rids[p] = (rid !== 65535 && rid < store_regions.length && region_remap[rid] !== -1) ? region_remap[rid] : 65535

    p_koffs[p] = k_rel
    let ks = store.key_offsets[c_idx]
    let ke = store.key_offsets[c_idx + 1]
    if (ke > ks) {
      store.key_buf.copy(out, p_kstart + k_rel, ks, ke)
      k_rel += (ke - ks)
    }

    p_noffs[p] = n_rel
    let nb = pool_default_name_bufs[p]
    if (nb.byteLength > 0) {
      nb.copy(out, p_nstart + n_rel)
      n_rel += nb.byteLength
    }
  }
  p_koffs[num_pool_cities] = k_rel
  p_noffs[num_pool_cities] = n_rel

  writeDictBuf(country_dict_buf)
  writeDictBuf(region_dict_buf)

  //Section 2: Per-frame entries
  let f_years = new Int32Array(ab, bo + off, num_frames); off += num_frames*4
  let f_ent_starts = new Uint32Array(ab, bo + off, num_frames + 1); off += (num_frames + 1)*4
  let e_pool_u16 = (num_pool_cities <= 65535) ? new Uint16Array(ab, bo + off, total_frame_entries) : null
  let e_pool_u32 = (num_pool_cities > 65535) ? new Uint32Array(ab, bo + off, total_frame_entries) : null
  if (e_pool_u16 && pool_idx_bytes > total_frame_entries*2)
    out.fill(0, off + total_frame_entries*2, off + pool_idx_bytes)
  off += pool_idx_bytes
  let pop_u16_bytes = a4(total_frame_entries*2)
  let e_pop_delta = new Uint16Array(ab, bo + off, total_frame_entries)
  if (pop_u16_bytes > total_frame_entries*2)
    out.fill(0, off + total_frame_entries*2, off + pop_u16_bytes)
  off += pop_u16_bytes
  let e_growth_i16 = new Int16Array(ab, bo + off, total_frame_entries)
  if (pop_u16_bytes > total_frame_entries*2)
    out.fill(0, off + total_frame_entries*2, off + pop_u16_bytes)
  off += pop_u16_bytes

  let ent_cur = 0
  let log2_inv = 2048/Math.LN2
  for (let fi = 0; fi < num_frames; fi++) {
    let fr = frames[fi]
    f_years[fi] = fr.year
    f_ent_starts[fi] = ent_cur
    let n = fr.pool_idxs.length
    if (e_pool_u16) {
      for (let i = 0; i < n; i++)
        e_pool_u16[ent_cur + i] = fr.pool_idxs[i]
    } else {
      e_pool_u32!.set(fr.pool_idxs, ent_cur)
    }
    let prev_q = 0
    for (let i = 0; i < n; i++) {
      let pv = fr.pops[i]
      let q = pv > 0 ? Math.max(1, Math.min(65535, Math.round(Math.log(Math.max(1e-3, pv)*1000)*log2_inv))) : 0
      e_pop_delta[ent_cur + i] = (i === 0) ? q : ((prev_q - q) & 0xFFFF)
      prev_q = q
      let gv = fr.growths[i]
      e_growth_i16[ent_cur + i] = Number.isFinite(gv) ? Math.max(-32767, Math.min(32767, Math.round(gv*20))) : 0
    }
    ent_cur += n
  }
  f_ent_starts[num_frames] = ent_cur

  //Section 3: Sparse capitals
  writeDictBuf(cap_col_dict_buf)
  writeDictBuf(cap_nm_dict_buf)

  let f_cap_starts = new Uint32Array(ab, bo + off, num_frames + 1); off += (num_frames + 1)*4
  let cap_loc_out = new Uint16Array(ab, bo + off, total_cap_entries)
  if (a4(total_cap_entries*2) > total_cap_entries*2) out.fill(0, off + total_cap_entries*2, off + a4(total_cap_entries*2))
  off += a4(total_cap_entries*2)
  let cap_sid_out = new Int32Array(ab, bo + off, total_cap_entries); off += total_cap_entries*4
  let cap_col_out = new Uint16Array(ab, bo + off, total_cap_entries)
  if (a4(total_cap_entries*2) > total_cap_entries*2) out.fill(0, off + total_cap_entries*2, off + a4(total_cap_entries*2))
  off += a4(total_cap_entries*2)
  let cap_nm_out = new Uint16Array(ab, bo + off, total_cap_entries)
  if (a4(total_cap_entries*2) > total_cap_entries*2) out.fill(0, off + total_cap_entries*2, off + a4(total_cap_entries*2))
  off += a4(total_cap_entries*2)

  let cap_cur = 0
  for (let fi = 0; fi < num_frames; fi++) {
    f_cap_starts[fi] = cap_cur
    let caps = frames[fi].caps
    for (let i = 0; i < caps.length; i++) {
      let c = caps[i]
      cap_loc_out[cap_cur] = c.local_idx
      cap_sid_out[cap_cur] = c.state_id
      cap_col_out[cap_cur] = c.color_id
      cap_nm_out[cap_cur] = c.name_id
      cap_cur++
    }
  }
  f_cap_starts[num_frames] = cap_cur

  //Section 4: Sparse historical name overrides
  let f_ovr_starts = new Uint32Array(ab, bo + off, num_frames + 1); off += (num_frames + 1)*4
  let ovr_loc_out = new Uint16Array(ab, bo + off, total_name_overrides)
  if (a4(total_name_overrides*2) > total_name_overrides*2) out.fill(0, off + total_name_overrides*2, off + a4(total_name_overrides*2))
  off += a4(total_name_overrides*2)
  let ovr_offs_out = new Uint32Array(ab, bo + off, total_name_overrides + 1); off += (total_name_overrides + 1)*4
  let ovr_str_start = off
  if (a4(override_str_bytes_len) > override_str_bytes_len)
    out.fill(0, ovr_str_start + override_str_bytes_len, ovr_str_start + a4(override_str_bytes_len))

  let ovr_cur = 0
  let ovr_rel = 0
  for (let fi = 0; fi < num_frames; fi++) {
    f_ovr_starts[fi] = ovr_cur
    let ovrs = frames[fi].name_overrides
    for (let i = 0; i < ovrs.length; i++) {
      let o = ovrs[i]
      ovr_loc_out[ovr_cur] = o.local_idx
      ovr_offs_out[ovr_cur] = ovr_rel
      o.buf.copy(out, ovr_str_start + ovr_rel)
      ovr_rel += o.buf.byteLength
      ovr_cur++
    }
  }
  f_ovr_starts[num_frames] = ovr_cur
  ovr_offs_out[total_name_overrides] = ovr_rel

  putStadesterTimelinePackCache(cache_key, out)

  //Return statement
  return out
}


/**
 * Non-blockingly prewarms the default `1950..2025` `STADTL01` timeline pack so cold client playback hits `< 1 ms` server latency.
 *
 * @returns {Promise<void>}
 */
export function prewarmDefaultStadesterTimelinePackAsync (): Promise<void> {
  if (default_prewarm_promise)
    return default_prewarm_promise

  default_prewarm_promise = (async () => {
    try {
      let ds = getDefaultStadesterDatasetId()
      let st_cfg = getStadesterConfig()
      let raw_mp = st_cfg.displayOptions?.min_pop ?? st_cfg.displayOptions?.minPop ?? 1000
      let default_mp = Math.max(0.01, Number(raw_mp) || 1000)
      await waitForBackgroundIoSlotAsync()
      await buildStadesterTimelinePackAsync({
        background: true,
        dataset: ds,
        endYear: 2026,
        includeAliases: false,
        maxCities: 4000,
        minPop: default_mp,
        startYear: 1950,
        step: 1,
      })

      //Background-warm remaining aligned global eras with event-loop yields so ALL 5.526 years hit < 1 ms server RAM
      let bg_windows: Array<{ endYear: number; minPop: number; startYear: number; step: number }> = [
        { endYear: 1949, minPop: default_mp, startYear: 1870, step: 1 },
        { endYear: 1869, minPop: default_mp, startYear: 1790, step: 1 },
        { endYear: 1789, minPop: default_mp, startYear: 1390, step: 5 },
        { endYear: 1389, minPop: default_mp, startYear: 1000, step: 5 },
        { endYear: 999, minPop: default_mp, startYear: 200, step: 10 },
        { endYear: 199, minPop: default_mp, startYear: -600, step: 10 },
        { endYear: -601, minPop: default_mp, startYear: -1000, step: 10 },
        { endYear: -1001, minPop: default_mp, startYear: -3500, step: 50 },
        { endYear: -3501, minPop: default_mp, startYear: -10000, step: 100 },
      ]
      if (Math.abs(default_mp - 0.01) > 1e-6) {
        bg_windows.push(
          { endYear: 2026, minPop: 0.01, startYear: 1950, step: 1 },
          { endYear: 1949, minPop: 0.01, startYear: 1870, step: 1 }
        )
      }
      let runNextBg = (arg0_idx: number) => {
        if (arg0_idx >= bg_windows.length)
          return
        let t = setTimeout(async () => {
          try {
            await waitForBackgroundIoSlotAsync()
            let w = bg_windows[arg0_idx]
            await buildStadesterTimelinePackAsync({
              background: true,
              dataset: ds,
              endYear: w.endYear,
              includeAliases: false,
              maxCities: 4000,
              minPop: w.minPop,
              startYear: w.startYear,
              step: w.step,
            })
          } catch {}
          runNextBg(arg0_idx + 1)
        }, 40)
        if (typeof t.unref === 'function')
          t.unref()
      }
      runNextBg(0)
    } catch {
      //Non-fatal background prewarm error
    }
  })()

  return default_prewarm_promise
}
