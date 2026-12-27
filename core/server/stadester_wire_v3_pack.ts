import { parseYearMonthDay } from '../framework/stadester/city_metadata_framework.ts'
import { getPrimaryCityName, isCorruptedCityName, isNonLatinCanonicalName } from '../framework/stadester/city_name_framework.ts'
import { AtlasBordersService } from './AtlasBordersService.ts'
import {
  FLAG_HAS_HIST_NAMES,
  FLAG_IS_GHSL,
  readPackedString,
  type BinaryDatasetStore,
} from './stadester_binary_format.ts'
import { getStateById } from './stadester_metadata.ts'
import {
  ACCEL_NAME_NEEDS_CLEAN,
  ACCEL_NAME_NEEDS_OTHER,
  ACCEL_NAME_POP_DEPENDENT,
  getStoreAccel,
  type StadesterStoreAccel,
} from './stadester_store_accel.ts'
import type { StadesterQueryOptions } from './stadester_types.ts'
import {
  fastComputeGrowthRate,
  selectBinaryCitiesForWire,
  WIRE_V3_MAGIC,
  type AuthCapitalEntry,
  type BinaryCitySelection,
} from './stadester_wire_v3.ts'
import { peekYearSpatialSnapshot } from './stadester_year_snapshot.ts'

//Module-scoped reusable country/region remap & hist-name scratch buffers to avoid per-query allocations
let WIRE_FLAG_HAS_CAPS = 1
let WIRE_FLAG_HAS_OTHERS = 2
let WIRE_FLAG_BINARY_TAIL = 4
let WIRE_FLAG_SPARSE_CAP_COLS = 8
let WIRE_FLAG_U8_COUNTRY = 16
let WIRE_FLAG_U8_REGION = 32
let country_remap_buf = new Int32Array(1024)
let hist_clean_buf_by_store = new WeakMap<BinaryDatasetStore, Map<number, Buffer | null>>()
let region_remap_buf = new Int32Array(1024)
let tmp_hist_rec = new Int32Array(8192)


/**
 * Resolves the active historical name record index at `target_frac` without decoding strings.
 * Returns `-1` when the settlement's default `name_buf` entry is identical or applies unchanged.
 */
export function resolveHistNameIdxIfDifferent (
  arg0_store: BinaryDatasetStore,
  arg1_idx: number,
  arg2_target_frac: number
): number {
  let idx = arg1_idx
  let store = arg0_store
  let len = store.hist_city_len[idx]
  if (len === 0)
    return -1

  let off = store.hist_city_off[idx]
  let is_ghsl = (store.flags[idx] & FLAG_IS_GHSL) !== 0
  let target_frac = arg2_target_frac
  let picked = -1

  if (!is_ghsl || target_frac < 1975) {
    picked = -1
    for (let i = len - 1; i >= 0; i--) {
      if (target_frac >= store.hist_year_frac[off + i]) {
        let cand_nm = readPackedString(store.hist_name_buf, store.hist_name_off, off + i)
        if (cand_nm && !isCorruptedCityName(cand_nm) && !isNonLatinCanonicalName(cand_nm)) {
          picked = off + i
          break
        }
      }
    }
    if (picked === -1) {
      for (let i = 0; i < len; i++) {
        let first_nm = readPackedString(store.hist_name_buf, store.hist_name_off, off + i)
        if (first_nm && !isCorruptedCityName(first_nm) && !isNonLatinCanonicalName(first_nm)) {
          picked = off + i
          break
        }
      }
    }
    if (picked === -1)
      return -1
  } else {
    let active_1975_idx = -1
    let first_post_1975_idx = -1
    let latest_post_1975_idx = -1
    for (let i = 0; i < len; i++) {
      let rec_frac = store.hist_year_frac[off + i]
      if (rec_frac < 1975) {
        active_1975_idx = off + i
      } else {
        if (first_post_1975_idx === -1)
          first_post_1975_idx = off + i
        if (rec_frac <= target_frac)
          latest_post_1975_idx = off + i
      }
    }
    if (latest_post_1975_idx !== -1)
      picked = latest_post_1975_idx
    else if (first_post_1975_idx !== -1 && active_1975_idx !== -1)
      picked = active_1975_idx
    else
      return -1
  }

  let hs = store.hist_name_off[picked]
  let he = store.hist_name_off[picked + 1]
  let ns = store.name_offsets[idx]
  let ne = store.name_offsets[idx + 1]
  let h_len = he - hs
  if (h_len !== (ne - ns))
    return picked

  let h_buf = store.hist_name_buf
  let n_buf = store.name_buf
  for (let i = 0; i < h_len; i++) {
    if (h_buf[hs + i] !== n_buf[ns + i])
      return picked
  }
  return -1
}


/**
 * Resolves exact capital colour, state ID, and polity name for a capital city matching `hydrateCity` semantics.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {StadesterStoreAccel} arg1_accel
 * @param {number} arg2_city_idx
 * @param {AuthCapitalEntry | undefined} arg3_cs_cap
 * @param {number | undefined} arg4_active_sid
 * @param {Map<number, string>} [arg5_live_state_colors]
 *
 * @returns {{ cap_color: string | null; cap_name: string | null; cap_sid: number }}
 */
export function resolveCapitalAttributesForWire (
  arg0_store: BinaryDatasetStore,
  arg1_accel: StadesterStoreAccel,
  arg2_city_idx: number,
  arg3_cs_cap: AuthCapitalEntry | undefined,
  arg4_active_sid: number | undefined,
  arg5_live_state_colors?: Map<number, string>
): { cap_color: string | null; cap_name: string | null; cap_sid: number } {
  //Convert from parameters
  let accel = arg1_accel
  let active_cap_sid = arg4_active_sid
  let city_idx = arg2_city_idx
  let cs_cap = arg3_cs_cap
  let live_state_colors = arg5_live_state_colors
  let store = arg0_store
  void store

  //Declare local instance variables
  let cap_state = active_cap_sid !== undefined ? getStateById(active_cap_sid) : null
  let cap_color_val = (cs_cap?.color && cs_cap.color !== '#FFDC00')
    ? cs_cap.color
    : (cap_state?.fill_color || cs_cap?.color || null)
  let cap_state_id = cs_cap?.state_id || active_cap_sid
  let polity_name = cs_cap?.name || cap_state?.name || null

  //Function body
  if (cs_cap && cap_state && String(cs_cap.state_id) !== String(active_cap_sid)) {
    let c_id = accel.country_idx[city_idx]
    let city_country = (c_id !== 65535 ? accel.country_dict[c_id] : '').toLowerCase().trim()
    let cs_name = (cs_cap.name || '').toLowerCase().trim()
    let cs_state = cs_cap.state_id !== undefined ? getStateById(cs_cap.state_id) : null
    let cs_bbox_area = cs_state?.bbox ? Math.max(0, (cs_state.bbox[2] - cs_state.bbox[0])*(cs_state.bbox[3] - cs_state.bbox[1])) : 0
    let cs_matches = Boolean(city_country && (cs_name.includes(city_country) || city_country.includes(cs_name)))
    let state_name = (cap_state.name || '').toLowerCase().trim()
    let state_bbox_area = cap_state.bbox ? Math.max(0, (cap_state.bbox[2] - cap_state.bbox[0])*(cap_state.bbox[3] - cap_state.bbox[1])) : 0
    let state_matches = Boolean(city_country && (state_name.includes(city_country) || city_country.includes(state_name)))

    if (state_matches && !cs_matches) {
      cap_color_val = cap_state.fill_color || cap_color_val
      cap_state_id = active_cap_sid
      polity_name = cap_state.name || null
    } else if (!state_matches && cs_matches) {
      cap_color_val = (cs_cap.color && cs_cap.color !== '#FFDC00') ? cs_cap.color : (cs_state?.fill_color || cap_color_val)
      cap_state_id = cs_cap.state_id
      polity_name = cs_cap.name || null
    } else if (state_bbox_area > cs_bbox_area) {
      cap_color_val = cap_state.fill_color || cap_color_val
      cap_state_id = active_cap_sid
      polity_name = cap_state.name || null
    } else {
      cap_color_val = (cs_cap.color && cs_cap.color !== '#FFDC00') ? cs_cap.color : (cs_state?.fill_color || cap_color_val)
      cap_state_id = cs_cap.state_id
      polity_name = cs_cap.name || null
    }
  }

  let raw_sid = Number(cap_state_id)
  let clean_sid = (cap_state_id !== undefined && cap_state_id !== null && Number.isFinite(raw_sid)) ? raw_sid : -1
  let live_color = (clean_sid >= 0 && live_state_colors) ? live_state_colors.get(clean_sid) : undefined
  if (live_color && live_color !== '#FFDC00')
    cap_color_val = live_color

  //Return statement
  return {
    cap_color: cap_color_val || null,
    cap_name: polity_name || null,
    cap_sid: clean_sid,
  }
}


/**
 * Packs a slice `[start..end)` of a `BinaryCitySelection` directly from `BinaryDatasetStore` columnar buffers
 * into an aligned `STADWIR3` Buffer with zero intermediate `CityRenderPoint` or `CompactCitiesPayload` objects.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {StadesterStoreAccel} arg1_accel
 * @param {BinaryCitySelection} arg2_sel
 * @param {number} arg3_start
 * @param {number} arg4_end
 * @param {number} arg5_target_year
 * @param {number} arg6_name_target_frac
 * @param {boolean} arg7_include_other_names
 * @param {Map<number, string>} [arg8_live_state_colors]
 *
 * @returns {Buffer}
 */
export function packSelectionSliceToStadwir3 (
  arg0_store: BinaryDatasetStore,
  arg1_accel: StadesterStoreAccel,
  arg2_sel: BinaryCitySelection,
  arg3_start: number,
  arg4_end: number,
  arg5_target_year: number,
  arg6_name_target_frac: number,
  arg7_include_other_names: boolean,
  arg8_live_state_colors?: Map<number, string>
): Buffer {
  //Convert from parameters
  let accel = arg1_accel
  let end = arg4_end
  let include_other_names = arg7_include_other_names
  let live_state_colors = arg8_live_state_colors
  let name_target_frac = arg6_name_target_frac
  let sel = arg2_sel
  let start = arg3_start
  let store = arg0_store
  let target_year = arg5_target_year

  //Declare local instance variables
  let n = Math.max(0, end - start)
  let idxs = sel.idxs
  let is_caps = sel.is_cap
  let pops_sel = sel.pops
  let auth_cap_by_idx = sel.auth_cap_by_idx
  let sid_by_idx = sel.sid_by_idx

  let accel_c_dict = accel.country_dict
  let accel_c_idx = accel.country_idx
  let accel_n_flags = accel.name_flags
  let clean_bufs = accel.clean_name_bufs
  let clean_overrides = accel.clean_name_overrides
  let store_c_dict_len = accel_c_dict.length

  let snap = peekYearSpatialSnapshot(store, target_year)
  let hist_default_arr: Int32Array | null = null
  let hist_cache: Map<number, number> | null = null
  if (snap) {
    if (name_target_frac === target_year) {
      if (!snap.hist_name_default_frac) {
        let arr = new Int32Array(store.count)
        arr.fill(-2)
        snap.hist_name_default_frac = arr
      }
      hist_default_arr = snap.hist_name_default_frac
    } else {
      hist_cache = snap.hist_name_by_frac.get(name_target_frac) || null
      if (!hist_cache) {
        hist_cache = new Map()
        if (snap.hist_name_by_frac.size >= 8) {
          let oldest_frac = snap.hist_name_by_frac.keys().next().value
          if (oldest_frac !== undefined)
            snap.hist_name_by_frac.delete(oldest_frac)
        }
        snap.hist_name_by_frac.set(name_target_frac, hist_cache)
      }
    }
  }
  if (tmp_hist_rec.length < n)
    tmp_hist_rec = new Int32Array(Math.max(n, tmp_hist_rec.length*2))

  let h_u8 = store.hist_name_buf
  let has_any_hist_raw = false
  let hist_clean_cache = hist_clean_buf_by_store.get(store)
  if (!hist_clean_cache) {
    hist_clean_cache = new Map()
    hist_clean_buf_by_store.set(store, hist_clean_cache)
  }
  let k_off = store.key_offsets
  let k_u8 = new Uint8Array(store.key_buf.buffer, store.key_buf.byteOffset, store.key_buf.byteLength)
  let n_off = store.name_offsets
  let n_u8 = new Uint8Array(store.name_buf.buffer, store.name_buf.byteOffset, store.name_buf.byteLength)
  let lat_arr = store.lat
  let lon_arr = store.lon
  let r_idx_arr = store.region_idx
  let store_flags = store.flags

  //Ensure reusable country and region remap tables cover dictionary sizes
  if (country_remap_buf.length < store_c_dict_len)
    country_remap_buf = new Int32Array(Math.max(1024, store_c_dict_len))
  country_remap_buf.fill(-1, 0, store_c_dict_len)

  let r_len = store.regions.length
  if (region_remap_buf.length < r_len)
    region_remap_buf = new Int32Array(Math.max(1024, r_len))
  region_remap_buf.fill(-1, 0, r_len)

  let local_country_dict: string[] = []
  let local_region_dict: string[] = []
  let cap_colors_sparse: (string | null)[] = []
  let cap_indices: number[] = []
  let cap_names_sparse: (string | null)[] = []
  let cap_sids_sparse: number[] = []
  let other_indices: number[] = []
  let other_vals: string[][] = []
  let override_names: Map<number, Buffer> | null = null

  let key_bytes = 0
  let name_bytes = 0

  //Pass 1 over slice: measure exact UTF-8 string bytes, remap local countries/regions, and resolve sparse capitals/names/aliases
  for (let i = 0; i < n; i++) {
    let src_pos = start + i
    let c_idx = idxs[src_pos]
    let pop = pops_sel[src_pos]

    key_bytes += k_off[c_idx + 1] - k_off[c_idx]

    let c_id = accel_c_idx[c_idx]
    if (c_id !== 65535 && c_id < store_c_dict_len) {
      if (country_remap_buf[c_id] === -1) {
        if (local_country_dict.length < 65535) {
          country_remap_buf[c_id] = local_country_dict.length
          local_country_dict.push(accel_c_dict[c_id])
        } else {
          country_remap_buf[c_id] = 65535
        }
      }
    }

    let r_id = r_idx_arr[c_idx]
    if (r_id !== 65535 && r_id < r_len) {
      if (region_remap_buf[r_id] === -1) {
        if (local_region_dict.length < 65535 && store.regions[r_id]) {
          region_remap_buf[r_id] = local_region_dict.length
          local_region_dict.push(store.regions[r_id])
        } else {
          region_remap_buf[r_id] = 65535
        }
      }
    }

    let nf = accel_n_flags[c_idx]
    let has_hist = (store_flags[c_idx] & FLAG_HAS_HIST_NAMES) !== 0
    let hist_rec_idx = -1
    if (has_hist) {
      if (hist_default_arr) {
        let cached_hr = hist_default_arr[c_idx]
        if (cached_hr !== -2) {
          hist_rec_idx = cached_hr
        } else {
          hist_rec_idx = resolveHistNameIdxIfDifferent(store, c_idx, name_target_frac)
          hist_default_arr[c_idx] = hist_rec_idx
        }
      } else if (hist_cache) {
        let cached_hr = hist_cache.get(c_idx)
        if (cached_hr !== undefined) {
          hist_rec_idx = cached_hr
        } else {
          hist_rec_idx = resolveHistNameIdxIfDifferent(store, c_idx, name_target_frac)
          hist_cache.set(c_idx, hist_rec_idx)
        }
      } else {
        hist_rec_idx = resolveHistNameIdxIfDifferent(store, c_idx, name_target_frac)
      }
    }
    tmp_hist_rec[i] = -1
    let primary_name_str: string | null = null

    if (hist_rec_idx !== -1 || (nf & (ACCEL_NAME_NEEDS_CLEAN | ACCEL_NAME_POP_DEPENDENT)) !== 0) {
      if (hist_rec_idx !== -1) {
        let cached_h = hist_clean_cache.get(hist_rec_idx)
        if (cached_h !== undefined) {
          if (cached_h === null) {
            tmp_hist_rec[i] = hist_rec_idx
            has_any_hist_raw = true
            name_bytes += store.hist_name_off[hist_rec_idx + 1] - store.hist_name_off[hist_rec_idx]
          } else {
            if (!override_names)
              override_names = new Map()
            override_names.set(i, cached_h)
            name_bytes += cached_h.byteLength
          }
        } else {
          let hs = store.hist_name_off[hist_rec_idx]
          let he = store.hist_name_off[hist_rec_idx + 1]
          let h_len = he - hs
          let has_syntax = false
          let has_q = false
          let has_non_ascii = false
          for (let b = hs; b < he; b++) {
            let ch = h_u8[b]
            if (ch === 59 || ch === 40 || ch === 91)
              has_syntax = true
            else if (ch === 63)
              has_q = true
            else if (ch >= 128)
              has_non_ascii = true
          }
          let first_ch = h_len > 0 ? h_u8[hs] : 0
          let h_needs_check = (
            has_syntax ||
            has_q ||
            has_non_ascii ||
            h_len <= 10 ||
            first_ch === 45 ||
            first_ch === 103 ||
            first_ch === 115 ||
            first_ch === 111
          )
          if (!h_needs_check) {
            hist_clean_cache.set(hist_rec_idx, null)
            tmp_hist_rec[i] = hist_rec_idx
            has_any_hist_raw = true
            name_bytes += h_len
          } else {
            let hist_nm = readPackedString(store.hist_name_buf, store.hist_name_off, hist_rec_idx)
            let p_lo = getPrimaryCityName(hist_nm, 1000)
            let p_hi = getPrimaryCityName(hist_nm, 200000)
            if (p_lo === p_hi) {
              if (p_lo === hist_nm) {
                hist_clean_cache.set(hist_rec_idx, null)
                tmp_hist_rec[i] = hist_rec_idx
                has_any_hist_raw = true
                name_bytes += h_len
              } else {
                let nm_buf = Buffer.from(p_lo, 'utf8')
                hist_clean_cache.set(hist_rec_idx, nm_buf)
                primary_name_str = p_lo
                if (!override_names)
                  override_names = new Map()
                override_names.set(i, nm_buf)
                name_bytes += nm_buf.byteLength
              }
            } else {
              primary_name_str = getPrimaryCityName(hist_nm, pop)
              let nm_buf = Buffer.from(primary_name_str, 'utf8')
              if (!override_names)
                override_names = new Map()
              override_names.set(i, nm_buf)
              name_bytes += nm_buf.byteLength
            }
          }
        }
      } else if ((nf & ACCEL_NAME_POP_DEPENDENT) !== 0) {
        let base_nm = readPackedString(store.name_buf, n_off, c_idx)
        primary_name_str = getPrimaryCityName(base_nm, pop)
        let nm_buf = Buffer.from(primary_name_str, 'utf8')
        if (!override_names)
          override_names = new Map()
        override_names.set(i, nm_buf)
        name_bytes += nm_buf.byteLength
      } else {
        let cached_nm_buf = clean_bufs.get(c_idx)
        if (cached_nm_buf) {
          if (!override_names)
            override_names = new Map()
          override_names.set(i, cached_nm_buf)
          name_bytes += cached_nm_buf.byteLength
        } else {
          primary_name_str = clean_overrides.get(c_idx) ?? readPackedString(store.name_buf, n_off, c_idx)
          let nm_buf = Buffer.from(primary_name_str, 'utf8')
          if (!override_names)
            override_names = new Map()
          override_names.set(i, nm_buf)
          name_bytes += nm_buf.byteLength
        }
      }
    } else {
      name_bytes += n_off[c_idx + 1] - n_off[c_idx]
    }

    let is_cap = is_caps[src_pos] === 1
    if (is_cap) {
      let resolved_cap = resolveCapitalAttributesForWire(
        store,
        accel,
        c_idx,
        auth_cap_by_idx.get(c_idx),
        sid_by_idx.get(c_idx),
        live_state_colors
      )
      cap_indices.push(i)
      cap_colors_sparse.push(resolved_cap.cap_color)
      cap_names_sparse.push(resolved_cap.cap_name)
      cap_sids_sparse.push(resolved_cap.cap_sid)
    }

    let need_other = is_cap || include_other_names || (nf & ACCEL_NAME_NEEDS_OTHER) !== 0
    if (need_other) {
      let other_str = readPackedString(store.other_buf, store.other_offsets, c_idx)
      let has_cap_hist = is_cap && store.hist_city_len[c_idx] > 0
      let canon_nm = is_cap ? readPackedString(store.name_buf, n_off, c_idx) : ''
      if (other_str || has_cap_hist || canon_nm) {
        let nm_for_dedup = primary_name_str !== null
          ? primary_name_str
          : (hist_rec_idx !== -1
              ? readPackedString(store.hist_name_buf, store.hist_name_off, hist_rec_idx)
              : (clean_overrides.get(c_idx) ?? readPackedString(store.name_buf, n_off, c_idx)))
        let max_aliases = is_cap ? 16 : 8
        let compact_aliases: string[] = []
        let seen_alias = new Set<string>()
        seen_alias.add(nm_for_dedup.toLowerCase().trim())

        let pushAlias = (arg0_raw: string) => {
          if (compact_aliases.length >= max_aliases)
            return
          let on = arg0_raw.trim()
          let on_l = on.toLowerCase()
          if (on && !seen_alias.has(on_l)) {
            seen_alias.add(on_l)
            compact_aliases.push(on)
          }
        }

        //For capitals, include canonical modern name + all historical names so city-state deduplication catches endonyms (e.g. Dublin/Dyflin)
        if (is_cap) {
          if (canon_nm)
            pushAlias(canon_nm)
          let h_len = store.hist_city_len[c_idx]
          if (h_len > 0) {
            let h_off = store.hist_city_off[c_idx]
            for (let x = 0; x < h_len && compact_aliases.length < max_aliases; x++)
              pushAlias(readPackedString(store.hist_name_buf, store.hist_name_off, h_off + x))
          }
        }

        if (other_str) {
          let parts = other_str.split('\x1f')
          for (let x = 0; x < parts.length && compact_aliases.length < max_aliases; x++)
            pushAlias(parts[x])
        }

        if (compact_aliases.length > 0) {
          other_indices.push(i)
          other_vals.push(compact_aliases)
        }
      }
    }
  }

  let use_u8_country = local_country_dict.length <= 254
  let use_u8_region = local_region_dict.length <= 254
  let use_sparse_cap_cols = true

  let sanitizeTailStr = function (arg0_s: string | null | undefined): string {
    if (!arg0_s)
      return ''
    return arg0_s.includes('\0') ? arg0_s.replace(/\0/g, '') : arg0_s
  }

  let dict_str_list: string[] = []
  for (let i = 0; i < local_country_dict.length; i++)
    dict_str_list.push(sanitizeTailStr(local_country_dict[i]))
  for (let i = 0; i < local_region_dict.length; i++)
    dict_str_list.push(sanitizeTailStr(local_region_dict[i]))
  for (let i = 0; i < cap_indices.length; i++)
    dict_str_list.push(sanitizeTailStr(cap_colors_sparse[i]))
  for (let i = 0; i < cap_indices.length; i++)
    dict_str_list.push(sanitizeTailStr(cap_names_sparse[i]))
  let dict_joined = dict_str_list.length > 0 ? dict_str_list.join('\0') : ''
  let dict_str_bytes = dict_joined ? Buffer.byteLength(dict_joined, 'utf8') : 0

  let other_str_list: string[] = []
  for (let i = 0; i < other_indices.length; i++) {
    let aliases = other_vals[i]
    let clean_a: string[] = new Array(aliases.length)
    for (let x = 0; x < aliases.length; x++)
      clean_a[x] = sanitizeTailStr(aliases[x]).replace(/\x1f/g, ' ')
    other_str_list.push(clean_a.join('\x1f'))
  }
  let other_joined = other_str_list.length > 0 ? other_str_list.join('\0') : ''
  let other_str_bytes = other_joined ? Buffer.byteLength(other_joined, 'utf8') : 0

  let dict_bytes = 24 + cap_indices.length*8 + other_indices.length*4 + dict_str_bytes + other_str_bytes

  let pad4 = function (arg0_v: number): number {
    return (arg0_v + 3) & ~3
  }
  let coords_bytes = n*8
  let pops_bytes = n*4
  let growth_bytes = n*4
  let state_ids_bytes = use_sparse_cap_cols ? 0 : n*4
  let key_offs_bytes = (n + 1)*4
  let name_offs_bytes = (n + 1)*4
  let country_ids_bytes = use_u8_country ? pad4(n) : pad4(n*2)
  let region_ids_bytes = use_u8_region ? pad4(n) : pad4(n*2)
  let caps_bytes = use_sparse_cap_cols ? 0 : pad4(n)
  let key_buf_bytes = pad4(key_bytes)
  let name_buf_bytes = pad4(name_bytes)
  let header_bytes = 32
  let total_bytes = (
    header_bytes +
    coords_bytes +
    pops_bytes +
    growth_bytes +
    state_ids_bytes +
    key_offs_bytes +
    name_offs_bytes +
    country_ids_bytes +
    region_ids_bytes +
    caps_bytes +
    key_buf_bytes +
    name_buf_bytes +
    dict_bytes
  )

  let ab = new ArrayBuffer(total_bytes)
  let out = Buffer.from(ab)
  let out_u8 = new Uint8Array(ab)
  let flags_bits = WIRE_FLAG_BINARY_TAIL |
    (use_sparse_cap_cols ? WIRE_FLAG_SPARSE_CAP_COLS : 0) |
    (cap_indices.length > 0 ? WIRE_FLAG_HAS_CAPS : 0) |
    (other_indices.length > 0 ? WIRE_FLAG_HAS_OTHERS : 0) |
    (use_u8_country ? WIRE_FLAG_U8_COUNTRY : 0) |
    (use_u8_region ? WIRE_FLAG_U8_REGION : 0)

  out.write(WIRE_V3_MAGIC, 0, 8, 'ascii')
  out.writeUInt32LE(n, 8)
  out.writeUInt32LE(flags_bits, 12)
  out.writeUInt32LE(key_bytes, 16)
  out.writeUInt32LE(name_bytes, 20)
  out.writeUInt32LE(dict_bytes, 24)
  out.writeUInt32LE(0, 28)

  let off = header_bytes
  let out_coords = new Float32Array(ab, off, n*2)
  off += coords_bytes
  let out_pops = new Float32Array(ab, off, n)
  off += pops_bytes
  let out_growth = new Float32Array(ab, off, n)
  off += growth_bytes
  let out_sids = use_sparse_cap_cols ? null : new Int32Array(ab, off, n)
  off += state_ids_bytes
  let out_key_offs = new Uint32Array(ab, off, n + 1)
  off += key_offs_bytes
  let out_name_offs = new Uint32Array(ab, off, n + 1)
  off += name_offs_bytes
  let raw_c_len = use_u8_country ? n : n*2
  let out_country_u8 = use_u8_country ? new Uint8Array(ab, off, n) : null
  let out_country_u16 = use_u8_country ? null : new Uint16Array(ab, off, n)
  if (country_ids_bytes > raw_c_len)
    out_u8.fill(0, off + raw_c_len, off + country_ids_bytes)
  off += country_ids_bytes
  let raw_r_len = use_u8_region ? n : n*2
  let out_region_u8 = use_u8_region ? new Uint8Array(ab, off, n) : null
  let out_region_u16 = use_u8_region ? null : new Uint16Array(ab, off, n)
  if (region_ids_bytes > raw_r_len)
    out_u8.fill(0, off + raw_r_len, off + region_ids_bytes)
  off += region_ids_bytes
  let out_capitals = use_sparse_cap_cols ? null : new Uint8Array(ab, off, n)
  if (caps_bytes > n)
    out_u8.fill(0, off + n, off + caps_bytes)
  off += caps_bytes
  let key_base = off
  if (key_buf_bytes > key_bytes)
    out_u8.fill(0, off + key_bytes, off + key_buf_bytes)
  off += key_buf_bytes
  let name_base = off
  if (name_buf_bytes > name_bytes)
    out_u8.fill(0, off + name_bytes, off + name_buf_bytes)
  off += name_buf_bytes

  let cap_sid_by_local: Map<number, number> | null = null
  if (out_sids && cap_indices.length > 0) {
    cap_sid_by_local = new Map()
    for (let i = 0; i < cap_indices.length; i++)
      cap_sid_by_local.set(cap_indices[i], cap_sids_sparse[i])
  }

  let growth_cache_arr: Float32Array | null = null
  if (snap) {
    if (!snap.growth_cache) {
      let g_arr = new Float32Array(store.count)
      g_arr.fill(NaN)
      snap.growth_cache = g_arr
    }
    growth_cache_arr = snap.growth_cache
  }

  let k_cur = 0
  let n_cur = 0

  for (let i = 0; i < n; i++) {
    let src_pos = start + i
    let c_idx = idxs[src_pos]

    out_coords[i*2] = lat_arr[c_idx]
    out_coords[i*2 + 1] = lon_arr[c_idx]
    out_pops[i] = pops_sel[src_pos]
    if (growth_cache_arr) {
      let cg = growth_cache_arr[c_idx]
      if (cg === cg) {
        out_growth[i] = cg
      } else {
        let g_raw = fastComputeGrowthRate(store, c_idx, target_year)
        let g_r = Math.round(g_raw*10000)/10000
        growth_cache_arr[c_idx] = g_r
        out_growth[i] = g_r
      }
    } else {
      let g_raw = fastComputeGrowthRate(store, c_idx, target_year)
      out_growth[i] = Math.round(g_raw*10000)/10000
    }

    if (out_capitals && out_sids) {
      let is_c = is_caps[src_pos]
      out_capitals[i] = is_c
      if (is_c === 1) {
        if (cap_sid_by_local && cap_sid_by_local.has(i)) {
          out_sids[i] = cap_sid_by_local.get(i)!
        } else {
          let raw_sid = sid_by_idx.get(c_idx) ?? auth_cap_by_idx.get(c_idx)?.state_id
          let num_sid = Number(raw_sid)
          out_sids[i] = (raw_sid !== undefined && raw_sid !== null && Number.isFinite(num_sid)) ? num_sid : -1
        }
      } else {
        out_sids[i] = -1
      }
    }

    let c_id = accel_c_idx[c_idx]
    let remapped_c = (c_id !== 65535 && c_id < store_c_dict_len) ? country_remap_buf[c_id] : 65535
    if (out_country_u8)
      out_country_u8[i] = remapped_c === 65535 ? 255 : remapped_c
    else
      out_country_u16![i] = remapped_c

    let r_id = r_idx_arr[c_idx]
    let remapped_r = (r_id !== 65535 && r_id < r_len) ? region_remap_buf[r_id] : 65535
    if (out_region_u8)
      out_region_u8[i] = remapped_r === 65535 ? 255 : remapped_r
    else
      out_region_u16![i] = remapped_r

    out_key_offs[i] = k_cur
    let ks = k_off[c_idx]
    let ke = k_off[c_idx + 1]
    let dst_k = key_base + k_cur
    for (let b = ks; b < ke; b++)
      out_u8[dst_k++] = k_u8[b]
    k_cur += ke - ks

    out_name_offs[i] = n_cur
    let nm_ovr = override_names ? override_names.get(i) : undefined
    let hist_ovr_idx = has_any_hist_raw ? tmp_hist_rec[i] : -1
    if (nm_ovr) {
      out_u8.set(nm_ovr, name_base + n_cur)
      n_cur += nm_ovr.byteLength
    } else if (hist_ovr_idx !== -1) {
      let hs = store.hist_name_off[hist_ovr_idx]
      let he = store.hist_name_off[hist_ovr_idx + 1]
      let dst_n = name_base + n_cur
      for (let b = hs; b < he; b++)
        out_u8[dst_n++] = h_u8[b]
      n_cur += he - hs
    } else {
      let ns = n_off[c_idx]
      let ne = n_off[c_idx + 1]
      let dst_n = name_base + n_cur
      for (let b = ns; b < ne; b++)
        out_u8[dst_n++] = n_u8[b]
      n_cur += ne - ns
    }
  }

  out_key_offs[n] = k_cur
  out_name_offs[n] = n_cur

  //Write aligned integer arrays + single contiguous UTF-8 string block tail
  let t_off = off
  out.writeUInt16LE(local_country_dict.length, t_off)
  out.writeUInt16LE(local_region_dict.length, t_off + 2)
  out.writeUInt32LE(cap_indices.length, t_off + 4)
  out.writeUInt32LE(other_indices.length, t_off + 8)
  out.writeUInt32LE(dict_str_bytes, t_off + 12)
  out.writeUInt32LE(other_str_bytes, t_off + 16)
  out.writeUInt32LE(0, t_off + 20)
  t_off += 24

  if (cap_indices.length > 0) {
    let t_cap_idxs = new Uint32Array(ab, t_off, cap_indices.length)
    t_off += cap_indices.length*4
    let t_cap_sids = new Int32Array(ab, t_off, cap_indices.length)
    t_off += cap_indices.length*4
    for (let i = 0; i < cap_indices.length; i++) {
      t_cap_idxs[i] = cap_indices[i]
      t_cap_sids[i] = cap_sids_sparse[i]
    }
  }
  if (other_indices.length > 0) {
    let t_other_idxs = new Uint32Array(ab, t_off, other_indices.length)
    t_off += other_indices.length*4
    for (let i = 0; i < other_indices.length; i++)
      t_other_idxs[i] = other_indices[i]
  }
  if (dict_str_bytes > 0) {
    out.write(dict_joined, t_off, dict_str_bytes, 'utf8')
    t_off += dict_str_bytes
  }
  if (other_str_bytes > 0)
    out.write(other_joined, t_off, other_str_bytes, 'utf8')

  //Return statement
  return out
}


/**
 * Computes and packs a single `STADWIR3` Buffer directly from `BinaryDatasetStore`.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_year
 * @param {StadesterQueryOptions} arg2_options
 * @param {Map<string, AuthCapitalEntry>} arg3_auth_capitals
 *
 * @returns {Buffer}
 */
export function queryStadwir3Buffer (
  arg0_store: BinaryDatasetStore,
  arg1_year: number,
  arg2_options: StadesterQueryOptions,
  arg3_auth_capitals: Map<string, AuthCapitalEntry>
): Buffer {
  //Convert from parameters
  let auth_capitals = arg3_auth_capitals
  let options = arg2_options
  let store = arg0_store
  let target_year = arg1_year

  //Declare local instance variables
  let accel = getStoreAccel(store)
  let live_state_colors = AtlasBordersService.getActiveStateColorsAtDate(
    Math.floor(target_year),
    options.month,
    options.day,
    options.dataset || 'defacto_borders'
  )
  let name_target_frac = (options.month !== undefined || options.day !== undefined)
    ? parseYearMonthDay(`${Math.floor(target_year)}.${options.month || 1}.${options.day || 1}`).year_frac
    : target_year
  let sel = selectBinaryCitiesForWire(store, target_year, options, auth_capitals)

  //Return statement
  return packSelectionSliceToStadwir3(
    store,
    accel,
    sel,
    0,
    sel.count,
    target_year,
    name_target_frac,
    Boolean(options.include_other_names),
    live_state_colors
  )
}


/**
 * Progressively packs and streams length-prefixed `STADWIR3` chunks directly from `BinaryDatasetStore`
 * without allocating intermediate `CityRenderPoint` objects. Optionally returns the concatenated
 * framed Buffer for HTTP response caching when `collect_framed` is true.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_year
 * @param {StadesterQueryOptions} arg2_options
 * @param {Map<string, AuthCapitalEntry>} arg3_auth_capitals
 * @param {number} arg4_initial_chunk_size
 * @param {number} arg5_chunk_size
 * @param {(arg0_wire_buf: Buffer, arg1_chunk_idx: number) => void} arg6_on_chunk
 * @param {() => boolean} [arg7_should_abort]
 * @param {boolean} [arg8_collect_framed=false]
 *
 * @returns {Promise<{ framed_buf: Buffer | null; total_streamed: number }>}
 */
export async function streamStadwir3AtYear (
  arg0_store: BinaryDatasetStore,
  arg1_year: number,
  arg2_options: StadesterQueryOptions,
  arg3_auth_capitals: Map<string, AuthCapitalEntry>,
  arg4_initial_chunk_size: number,
  arg5_chunk_size: number,
  arg6_on_chunk: (arg0_wire_buf: Buffer, arg1_chunk_idx: number) => void,
  arg7_should_abort?: () => boolean,
  arg8_collect_framed: boolean = false
): Promise<{ framed_buf: Buffer | null; total_streamed: number }> {
  //Convert from parameters
  let auth_capitals = arg3_auth_capitals
  let chunk_size = Math.max(200, arg5_chunk_size)
  let collect_framed = arg8_collect_framed
  let initial_chunk_size = Math.max(100, arg4_initial_chunk_size)
  let on_chunk = arg6_on_chunk
  let options = arg2_options
  let should_abort = arg7_should_abort
  let store = arg0_store
  let target_year = arg1_year

  //Guard clauses
  if (should_abort && should_abort())
    return { framed_buf: null, total_streamed: 0 }

  //Declare local instance variables
  let accel = getStoreAccel(store)
  let chunk_idx = 0
  let framed_parts: Buffer[] = []
  let include_other = Boolean(options.include_other_names)
  let live_state_colors = AtlasBordersService.getActiveStateColorsAtDate(
    Math.floor(target_year),
    options.month,
    options.day,
    options.dataset || 'defacto_borders'
  )
  let name_target_frac = (options.month !== undefined || options.day !== undefined)
    ? parseYearMonthDay(`${Math.floor(target_year)}.${options.month || 1}.${options.day || 1}`).year_frac
    : target_year
  let sel = selectBinaryCitiesForWire(store, target_year, options, auth_capitals)
  let total = sel.count

  //Function body
  let first_end = Math.min(total, initial_chunk_size)
  let chunk0 = packSelectionSliceToStadwir3(store, accel, sel, 0, first_end, target_year, name_target_frac, include_other, live_state_colors)
  if (should_abort && should_abort())
    return { framed_buf: null, total_streamed: 0 }

  on_chunk(chunk0, chunk_idx++)
  if (collect_framed) {
    let hdr0 = Buffer.allocUnsafe(4)
    hdr0.writeUInt32LE(chunk0.byteLength, 0)
    framed_parts.push(hdr0, chunk0)
  }

  let cursor = first_end
  let max_chunks = Math.ceil(total/chunk_size) + 2
  let total_streamed = first_end

  for (let c = 0; c < max_chunks && cursor < total; c++) {
    await new Promise<void>((arg0_resolve) => setImmediate(arg0_resolve))
    if (should_abort && should_abort())
      return { framed_buf: null, total_streamed }

    let end_cursor = Math.min(total, cursor + chunk_size)
    let chunk_k = packSelectionSliceToStadwir3(store, accel, sel, cursor, end_cursor, target_year, name_target_frac, include_other, live_state_colors)
    on_chunk(chunk_k, chunk_idx++)
    if (collect_framed) {
      let hdr_k = Buffer.allocUnsafe(4)
      hdr_k.writeUInt32LE(chunk_k.byteLength, 0)
      framed_parts.push(hdr_k, chunk_k)
    }
    total_streamed += end_cursor - cursor
    cursor = end_cursor
  }

  //Return statement
  return {
    framed_buf: collect_framed ? Buffer.concat(framed_parts) : null,
    total_streamed,
  }
}
