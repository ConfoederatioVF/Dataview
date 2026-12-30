import path from 'path'
import { AtlasBordersService, registerAtlasCacheClearer } from './AtlasBordersService.ts'
import { getDefaultStadesterDatasetId } from './stadester_config_loader.ts'
import { mergeStadesterRawSourceIds, resolveStadesterSourceCitations } from './stadester_sources.ts'
import { readDetailPackRecordPooled } from './stadester_store_accel.ts'
import {
  getPrimaryCityName,
  isBuggedCityName,
  isCorruptedCityName,
} from '../framework/stadester/city_name_framework.ts'
import {
  computeHaversineDistanceKm,
  getCityActiveCapitalRecord,
  normalizeCapitalNameStem,
  normalizePrimaryCityKey,
  parseYearMonthDay,
  resolveHistoricalCityName,
} from '../framework/stadester/city_metadata_framework.ts'
import {
  shouldReplaceSharedCapital,
} from '../framework/stadester/stadester_border_context.ts'
import {
  deduplicateOtherNames,
  getBuggedCitiesSet,
  isCityInsideStateBBox,
  type CityRenderPoint,
  type CompactCitiesPayload,
  type StadesterQueryOptions,
} from './stadester_types.ts'
import {
  getStateById,
  isStateAcapital,
} from './stadester_metadata.ts'
import {
  FINE_GRID_COLS,
  FINE_GRID_ROWS,
  FLAG_HAS_CAPITALS,
  FLAG_HAS_HIST_NAMES,
  FLAG_IS_BUGGED,
  FLAG_IS_GHSL,
  MACRO_GRID_COLS,
  fnv1a32,
  getActiveBinaryCapitalStateId,
  getBinaryCityCapitalRecords,
  getBinaryCityHistoricalNames,
  getBinaryMaxTemporalGap,
  getEraBandIndex,
  getStadesterModernMaxYear,
  hasBinaryCityCapitalState,
  readPackedString,
  resolveBinaryCityNameAtFrac,
  type BinaryDatasetStore,
} from './stadester_binary_format.ts'

export let WIRE_MAGIC = 'STADWIRE'
export let WIRE_V2_MAGIC = 'STADWIR2'

let MAX_BINARY_STEM_CACHE = 4096
let NON_ASCII_RE = /[^\u0020-\u007E]/
let atlas_cap_clear_gen = 0
let auth_cap_cache_by_store = new WeakMap<BinaryDatasetStore, Map<string, Map<string, { area?: number; city_idx?: number; color: string; name?: string; state_id?: number | string }>>>()
let binary_cap_stem_cache = new Map<string, string>()


function normalizeCapitalNameStemCached (arg0_name: string): string {
  if (!arg0_name)
    return ''
  let hit = binary_cap_stem_cache.get(arg0_name)
  if (hit !== undefined)
    return hit
  let val = normalizeCapitalNameStem(arg0_name)
  if (binary_cap_stem_cache.size >= MAX_BINARY_STEM_CACHE)
    binary_cap_stem_cache.clear()
  binary_cap_stem_cache.set(arg0_name, val)
  return val
}

registerAtlasCacheClearer(() => {
  atlas_cap_clear_gen++
})

/**
 * Binary-searches a slice of a flat Int16Array for the first index >= target_year.
 *
 * @param {Int16Array} arg0_years
 * @param {number} arg1_offset
 * @param {number} arg2_len
 * @param {number} arg3_target_year
 *
 * @returns {number} Local index within [0, arg2_len]
 */
function lowerBoundInt16Slice (
  arg0_years: Int16Array,
  arg1_offset: number,
  arg2_len: number,
  arg3_target_year: number
): number {
  //Convert from parameters
  let len = arg2_len
  let offset = arg1_offset
  let target_year = arg3_target_year
  let years = arg0_years

  //Declare local instance variables
  let hi = len
  let lo = 0

  //Function body
  for (let i = 0; i < 32 && lo < hi; i++) {
    let mid = (lo + hi) >> 1
    if (years[offset + mid] < target_year) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }

  //Return statement
  return lo
}


/**
 * Returns maximum allowed temporal interpolation gap between two anchor years.
 *
 * @param {number} arg0_y0
 * @param {number} arg1_y1
 *
 * @returns {number}
 */
function getMaxTemporalGap (arg0_y0: number, arg1_y1: number): number {
  return getBinaryMaxTemporalGap(arg0_y0, arg1_y1)
}


/**
 * Interpolates city population directly from flat TypedArrays without object or string allocations.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_city_idx
 * @param {number} arg2_target_year
 *
 * @returns {number}
 */
export function interpolateBinaryPopulation (
  arg0_store: BinaryDatasetStore,
  arg1_city_idx: number,
  arg2_target_year: number
): number {
  //Convert from parameters
  let city_idx = arg1_city_idx
  let store = arg0_store
  let target_year = arg2_target_year

  //Declare local instance variables
  let len = store.pop_len[city_idx]
  let off = store.pop_offset[city_idx]
  let vals = store.pop_vals
  let years = store.pop_years

  //Guard clauses
  if (len === 0)
    return 0

  //Function body
  let first_yr = years[off]
  let last_yr = years[off + len - 1]
  if (target_year <= first_yr)
    return vals[off] || 0
  if (target_year >= last_yr)
    return vals[off + len - 1] || 0

  let local_idx = lowerBoundInt16Slice(years, off, len, target_year)
  if (local_idx < len && years[off + local_idx] === target_year)
    return vals[off + local_idx] || 0

  let pop_idx = Math.max(1, local_idx)
  if (pop_idx >= len)
    pop_idx = len - 1

  let y0 = years[off + pop_idx - 1]
  let y1 = years[off + pop_idx]
  let p0 = vals[off + pop_idx - 1] || 0
  let p1 = vals[off + pop_idx] || 0
  let max_gap = getMaxTemporalGap(y0, y1)

  if ((y1 - y0) > max_gap && target_year > y0 && target_year < y1)
    return 0
  if (p0 >= 0.01 && p1 >= 0.01 && y1 > y0) {
    let t = (target_year - y0)/(y1 - y0)
    let log_val = Math.log10(p0) + t*(Math.log10(p1) - Math.log10(p0))
    let calc_pop = Math.pow(10, log_val)
    return calc_pop >= 1 ? Math.round(calc_pop) : Math.round(calc_pop*1000)/1000
  }
  if (p0 < 0.01)
    return 0
  if (p1 < 0.01 && y1 > y0) {
    let decay_pop = p0*(1 - (target_year - y0)/(y1 - y0))
    return decay_pop >= 1 ? Math.round(decay_pop) : (decay_pop >= 0.01 ? Math.round(decay_pop*1000)/1000 : 0)
  }

  //Return statement
  return 0
}


/**
 * Computes continuous annual growth rate directly from flat TypedArrays.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_city_idx
 * @param {number} arg2_target_year
 *
 * @returns {number}
 */
export function computeBinaryGrowthRate (
  arg0_store: BinaryDatasetStore,
  arg1_city_idx: number,
  arg2_target_year: number
): number {
  //Convert from parameters
  let city_idx = arg1_city_idx
  let store = arg0_store
  let target_year = arg2_target_year

  //Declare local instance variables
  let n = store.pop_len[city_idx]
  let off = store.pop_offset[city_idx]
  let vals = store.pop_vals
  let years = store.pop_years

  //Guard clauses
  if (n < 2)
    return 0

  //Function body
  let idx: number
  if (target_year <= years[off]) {
    idx = 1
  } else if (target_year >= years[off + n - 1]) {
    idx = n - 1
  } else {
    idx = Math.max(1, lowerBoundInt16Slice(years, off, n, target_year))
    if (idx >= n)
      idx = n - 1
  }

  let y0 = years[off + idx - 1]
  let y1 = years[off + idx]
  let p0 = vals[off + idx - 1] || 0
  let p1 = vals[off + idx] || 0
  let max_gap = getMaxTemporalGap(y0, y1)

  if (p0 < 0.01 || p1 < 0.01 || y1 <= y0 || (y1 - y0) > max_gap)
    return 0

  let raw_rate = Math.pow(p1/p0, 1/(y1 - y0)) - 1
  if ((y1 - y0) <= 2) {
    let end_k = Math.min(n - 1, idx + 1)
    let start_k = Math.max(1, idx - 2)
    let window_rates: number[] = []

    for (let i = start_k; i <= end_k; i++) {
      let wy0 = years[off + i - 1]
      let wy1 = years[off + i]
      let wp0 = vals[off + i - 1] || 0
      let wp1 = vals[off + i] || 0
      if ((wy1 - wy0) <= 2 && wp0 >= 0.01 && wp1 >= 0.01)
        window_rates.push(Math.pow(wp1/wp0, 1/(wy1 - wy0)) - 1)
    }

    if (window_rates.length >= 3) {
      window_rates.sort((arg0_a, arg1_b) => arg0_a - arg1_b)
      let mid = window_rates.length >> 1
      let median_rate = (window_rates.length % 2 === 1)
        ? window_rates[mid]
        : 0.5*(window_rates[mid - 1] + window_rates[mid])
      if (Math.abs(raw_rate - median_rate) > 0.015)
        return median_rate
    } else if (idx === n - 1 && idx >= 2 && (y0 - years[off + idx - 2]) <= 2) {
      let p_prev2 = vals[off + idx - 2] || 0
      if (p_prev2 >= 0.01) {
        let prev_rate = Math.pow(p0/p_prev2, 1/(y0 - years[off + idx - 2])) - 1
        if (Math.abs(raw_rate - prev_rate) > 0.015)
          return prev_rate
      }
    }
  }

  //Return statement
  return raw_rate
}


/**
 * Collects candidate city indices within a 2-deg spatial grid bounding box around (lat, lon).
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_lat
 * @param {number} arg2_lon
 * @param {number} [arg3_deg_radius=0.25]
 *
 * @returns {number[]}
 */
export function getNearbyBinaryCityIndices (
  arg0_store: BinaryDatasetStore,
  arg1_lat: number,
  arg2_lon: number,
  arg3_deg_radius: number = 0.25
): number[] {
  //Convert from parameters
  let lat = arg1_lat
  let lon = arg2_lon
  let radius = arg3_deg_radius
  let store = arg0_store

  //Declare local instance variables
  let max_cx = Math.min(FINE_GRID_COLS - 1, Math.floor((lon + radius + 180)/2))
  let max_cy = Math.min(FINE_GRID_ROWS - 1, Math.floor((lat + radius + 90)/2))
  let min_cx = Math.max(0, Math.floor((lon - radius + 180)/2))
  let min_cy = Math.max(0, Math.floor((lat - radius + 90)/2))
  let out: number[] = []

  //Function body
  for (let cy = min_cy; cy <= max_cy; cy++) {
    let row_off = cy*FINE_GRID_COLS
    for (let cx = min_cx; cx <= max_cx; cx++) {
      let cid = row_off + cx
      let len = store.fine_lens[cid]
      if (len === 0)
        continue
      let off = store.fine_offs[cid]
      for (let i = 0; i < len; i++) {
        let idx = store.cell_city_indices[off + i]
        if (Math.abs(store.lat[idx] - lat) <= radius && Math.abs(store.lon[idx] - lon) <= radius)
          out.push(idx)
      }
    }
  }

  //Return statement
  return out
}


/**
 * Resolves authoritative border capitals against the binary store using 2-deg spatial cells.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_year
 * @param {number} [arg2_month=1]
 * @param {number} [arg3_day=1]
 * @param {string} [arg4_border_dataset='defacto_borders']
 *
 * @returns {Map<string, { area?: number; city_idx?: number; color: string; name?: string; state_id?: number | string }>}
 */
export function getBinaryAuthoritativeCapitalsAtYear (
  arg0_store: BinaryDatasetStore,
  arg1_year: number,
  arg2_month: number = 1,
  arg3_day: number = 1,
  arg4_border_dataset: string = 'defacto_borders'
): Map<string, { area?: number; city_idx?: number; color: string; name?: string; state_id?: number | string }> {
  //Convert from parameters
  let border_dataset = arg4_border_dataset
  let day = arg3_day
  let month = arg2_month
  let store = arg0_store
  let year = Math.floor(arg1_year)

  //Declare local instance variables
  let cache_key = `${atlas_cap_clear_gen}:${year}:${month}:${day}:${border_dataset}`
  let capitals_by_city = new Map<string, { area?: number; city_idx?: number; color: string; name?: string; state_id?: number | string }>()
  let store_cap_cache = auth_cap_cache_by_store.get(store)

  //Guard clauses
  if (!store_cap_cache) {
    store_cap_cache = new Map()
    auth_cap_cache_by_store.set(store, store_cap_cache)
  }
  if (store_cap_cache.has(cache_key))
    return store_cap_cache.get(cache_key)!

  //Function body
  try {
    let borders = AtlasBordersService.getBordersMetadataAtYear(year, { dataset: border_dataset, day, month })
    if ((!borders || !borders.features || borders.features.length === 0) && (border_dataset === 'defacto_borders' || border_dataset === 'detailed_borders'))
      borders = AtlasBordersService.getBordersMetadataAtYear(year, { dataset: 'dejure_borders', day, month })

    if (!borders || !borders.features)
      return capitals_by_city

    for (let i = 0; i < borders.features.length; i++) {
      let feat = borders.features[i]
      let p = feat.properties
      if (!p || p.is_acapital)
        continue

      let cap_lat: number | undefined
      let cap_lon: number | undefined
      if (p.cap_coords && Array.isArray(p.cap_coords) && p.cap_coords.length >= 2) {
        cap_lon = p.cap_coords[0]
        cap_lat = p.cap_coords[1]
      } else if (p.caplong !== undefined && p.caplat !== undefined) {
        cap_lon = Number(p.caplong)
        cap_lat = Number(p.caplat)
      }
      if (cap_lat === undefined || cap_lon === undefined)
        continue

      let best_idx = -1
      let best_score = -1

      if (p.capkey) {
        let direct_idx = findBinaryCityIndexByKey(store, p.capkey)
        if (direct_idx !== -1) {
          let d_min_yr = store.min_year[direct_idx]
          let d_max_yr = store.max_year[direct_idx]
          let d_alive = (year >= d_min_yr && year <= d_max_yr) || (d_max_yr >= 1975 && year >= 1975)
          let d_ghsl = (store.flags[direct_idx] & FLAG_IS_GHSL) !== 0
          if (d_alive && !(year < 1975 && d_ghsl)) {
            let d_dist = Math.hypot(store.lon[direct_idx] - cap_lon, store.lat[direct_idx] - cap_lat)
            if (d_dist <= 0.25)
              best_idx = direct_idx
          }
        }
      }

      let cand_indices = best_idx === -1 ? getNearbyBinaryCityIndices(store, cap_lat, cap_lon, 0.22) : []
      if (best_idx === -1 && p.capkey) {
        let direct_idx = findBinaryCityIndexByKey(store, p.capkey)
        if (direct_idx !== -1 && !cand_indices.includes(direct_idx))
          cand_indices.push(direct_idx)
      }

      let p_prim_key = p.capkey ? normalizePrimaryCityKey(p.capkey) : ''
      let cap_name_lower = (p.capname || '').toLowerCase().trim()
      let cap_name_nfd = cap_name_lower && NON_ASCII_RE.test(cap_name_lower)
        ? cap_name_lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        : cap_name_lower
      let cap_stem = cap_name_lower ? normalizeCapitalNameStemCached(p.capname || '') : ''
      let clean_cap_name = cap_name_lower
        ? ((!cap_name_nfd.includes('(') && !cap_name_nfd.includes('[') && !cap_name_nfd.includes(';') && !cap_name_nfd.includes('.') && !cap_name_nfd.includes('-') && !cap_name_nfd.includes('saint'))
            ? cap_name_nfd
            : cap_name_nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').split(';')[0].trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/\bsaint\b/g, 'st').replace(/\./g, ''))
        : ''
      let p_name_l = (p.name || '').toLowerCase().trim()
      let is_ghsl_capkey = Boolean(p.capkey?.startsWith('ghsl-'))

      for (let x = 0; x < cand_indices.length; x++) {
        let idx = cand_indices[x]
        let min_yr = store.min_year[idx]
        let max_yr = store.max_year[idx]
        let is_alive = (year >= min_yr && year <= max_yr) || (max_yr >= 1975 && year >= 1975)
        if (!is_alive)
          continue

        let is_ghsl = (store.flags[idx] & FLAG_IS_GHSL) !== 0
        if (year < 1975 && is_ghsl)
          continue

        let c_lat = store.lat[idx]
        let c_lon = store.lon[idx]
        let dist = Math.hypot(c_lon - cap_lon, c_lat - cap_lat)
        if (dist > 0.20)
          continue

        if (feat.bbox) {
          let span = Math.max(Math.abs(feat.bbox[2] - feat.bbox[0]), Math.abs(feat.bbox[3] - feat.bbox[1]))
          let pad = span < 1.5 ? Math.min(0.5, Math.max(0.25, span*0.75)) : 0.5
          if (c_lon < feat.bbox[0] - pad || c_lon > feat.bbox[2] + pad || c_lat < feat.bbox[1] - pad || c_lat > feat.bbox[3] + pad)
            continue
        }

        let c_key = readPackedString(store.key_buf, store.key_offsets, idx)
        let has_cap_recs = (store.flags[idx] & FLAG_HAS_CAPITALS) !== 0

        let score = 0
        let is_direct_key = Boolean(p.capkey && (c_key === p.capkey || readPackedString(store.id_buf, store.id_offsets, idx) === p.capkey))
        let is_key_match = is_direct_key
        if (!is_key_match && p.capkey && p_prim_key) {
          let c_prim_key = normalizePrimaryCityKey(c_key)
          is_key_match = Boolean(c_prim_key && c_prim_key === p_prim_key)
        }
        let is_state_match = Boolean(
          has_cap_recs &&
          p.state_id !== undefined &&
          hasBinaryCityCapitalState(store, idx, p.state_id)
        )
        if (is_key_match)
          score += 200000

        let c_name = cap_name_lower ? readPackedString(store.name_buf, store.name_offsets, idx) : ''
        let is_name_match = false
        if (cap_name_lower) {
          let c_name_lower = c_name.toLowerCase().trim()
          if (c_name_lower === cap_name_lower) {
            is_name_match = true
          } else {
            let c_name_nfd = NON_ASCII_RE.test(c_name_lower) ? c_name_lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : c_name_lower
            let clean_c_name = (!c_name_nfd.includes('(') && !c_name_nfd.includes('[') && !c_name_nfd.includes(';') && !c_name_nfd.includes('.') && !c_name_nfd.includes('-') && !c_name_nfd.includes('saint'))
              ? c_name_nfd
              : c_name_nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').split(';')[0].trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/\bsaint\b/g, 'st').replace(/\./g, '')
            let c_stem = normalizeCapitalNameStemCached(c_name)
            let key_base_raw = c_key.replace(/^(stadester|ghsl|oxford)-/i, '').split('-')[0].replace(/\(.*?\)/g, '').trim()
            let key_base_low = key_base_raw.toLowerCase()
            let key_base_name = NON_ASCII_RE.test(key_base_low) ? key_base_low.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : key_base_low
            let key_base_stem = normalizeCapitalNameStemCached(key_base_raw)

            if (
              c_name_nfd === cap_name_nfd ||
              clean_c_name === clean_cap_name ||
              (c_stem.length >= 3 && c_stem === cap_stem) ||
              (key_base_name && key_base_name === clean_cap_name) ||
              (key_base_stem.length >= 3 && key_base_stem === cap_stem)
            ) {
              is_name_match = true
            } else {
              let other_str = readPackedString(store.other_buf, store.other_offsets, idx)
              let alias_pool: string[] = other_str ? other_str.split('\x1f') : []
              let hist_len = store.hist_city_len[idx]
              if (hist_len > 0) {
                let hist_off = store.hist_city_off[idx]
                for (let h = 0; h < hist_len; h++)
                  alias_pool.push(readPackedString(store.hist_name_buf, store.hist_name_off, hist_off + h))
              }
              is_name_match = alias_pool.some((arg0_on) => {
                let on_clean = String(arg0_on || '').replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').trim().toLowerCase()
                let on_nfd = NON_ASCII_RE.test(on_clean) ? on_clean.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : on_clean
                let on_stem = normalizeCapitalNameStemCached(arg0_on || '')
                return (
                  on_clean === cap_name_lower ||
                  on_nfd === cap_name_nfd ||
                  (cap_stem.length >= 3 && on_stem === cap_stem)
                )
              })
            }
          }
        }

        let is_ghsl_country_coord = false
        if (is_ghsl_capkey && dist <= 0.12 && p_name_l) {
          let c_country_l = readPackedString(store.country_buf, store.country_offsets, idx).toLowerCase().trim()
          if (c_country_l && (p_name_l.includes(c_country_l) || c_country_l.includes(p_name_l)))
            is_ghsl_country_coord = true
        }
        let is_exact_coord_match = dist <= 0.01 || is_ghsl_country_coord || (is_state_match && dist <= 0.20)
        if (!is_key_match && !is_name_match && !is_exact_coord_match)
          continue

        if (is_name_match)
          score += 100000
        if (is_state_match)
          score += 50000
        if (year < 1975 && c_key.startsWith('stadester-'))
          score += 25000
        if (year >= 1975 && is_ghsl)
          score += 25000
        if (year >= min_yr && year <= max_yr)
          score += 15000
        if (has_cap_recs)
          score += 10000
        if (!c_key.includes('agglomeration'))
          score += 5000
        score += Math.max(0, Math.round((0.25 - dist)*5000))
        score += Math.min(1000, Math.round((store.max_pop[idx] || 0)/1000))

        if (score > best_score) {
          best_score = score
          best_idx = idx
        }
      }

      if (best_idx !== -1) {
        let best_key = readPackedString(store.key_buf, store.key_offsets, best_idx)
        let best_id = readPackedString(store.id_buf, store.id_offsets, best_idx)
        let best_country = readPackedString(store.country_buf, store.country_offsets, best_idx)
        let cap_color_val = p.polygonFill || p.symbol?.polygonFill || p.fill_color || p.fillColor || p.color || (p.state_id ? getStateById(p.state_id)?.fill_color : null) || '#FFDC00'
        let feat_area = p.area !== undefined ? Number(p.area) : 0
        if (!feat_area && feat.bbox)
          feat_area = Math.max(0, (feat.bbox[2] - feat.bbox[0])*(feat.bbox[3] - feat.bbox[1]))

        let cap_entry = {
          area: feat_area,
          city_idx: best_idx,
          color: cap_color_val,
          name: p.name,
          state_id: p.state_id || p.gwcode,
        }

        let existing_entry = capitals_by_city.get(best_key)
        let should_set = shouldReplaceSharedCapital(
          existing_entry
            ? {
                area: existing_entry.area,
                polity_name: existing_entry.name,
                state_id: existing_entry.state_id,
              }
            : undefined,
          {
            area: feat_area,
            polity_name: p.name,
            state_id: cap_entry.state_id,
          },
          best_country
        )

        if (should_set) {
          capitals_by_city.set(best_key, cap_entry)
          if (best_id && best_id !== best_key)
            capitals_by_city.set(best_id, cap_entry)
        }
      }
    }
  } catch (arg0_err) {
    console.error('[StadesterBinaryQueries] Error resolving border capitals:', arg0_err)
  }

  if (store_cap_cache.size >= 200) {
    let oldest_cap_k = store_cap_cache.keys().next().value
    if (oldest_cap_k !== undefined)
      store_cap_cache.delete(oldest_cap_k)
  }
  store_cap_cache.set(cache_key, capitals_by_city)

  //Return statement
  return capitals_by_city
}


/**
 * Internal planner for year-based binary settlement queries: executes numeric candidate selection
 * over the 2-level spatial hierarchy and returns a lazy per-city string hydration function.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_year
 * @param {StadesterQueryOptions} arg2_options
 * @param {Map<string, { area?: number; city_idx?: number; color?: string; name?: string; state_id?: number | string }>} arg3_auth_capitals
 *
 * @returns {{ cap_candidates: number[]; cap_pops: number[]; heap_idxs: number[]; heap_pops: number[]; hydrateCity: (arg0_idx: number, arg1_pop: number) => CityRenderPoint | null; max_cities: number; preserve_capitals: boolean }}
 */
function createBinaryYearQueryExecutor (
  arg0_store: BinaryDatasetStore,
  arg1_year: number,
  arg2_options: StadesterQueryOptions,
  arg3_auth_capitals: Map<string, { area?: number; city_idx?: number; color?: string; name?: string; state_id?: number | string }>
): {
  cap_candidates: number[]
  cap_pops: number[]
  heap_idxs: number[]
  heap_pops: number[]
  hydrateCity: (arg0_idx: number, arg1_pop: number) => CityRenderPoint | null
  max_cities: number
  preserve_capitals: boolean
} {
  //Convert from parameters
  let auth_capitals = arg3_auth_capitals
  let options = arg2_options
  let store = arg0_store
  let target_year = arg1_year

  //Declare local instance variables
  let active_cap_sid_by_idx = new Map<number, number>()
  let active_state_colors = AtlasBordersService.getActiveStateColorsAtDate(
    Math.floor(target_year),
    options.month,
    options.day,
    options.dataset || 'defacto_borders'
  )
  let active_state_ids = options.active_state_ids || AtlasBordersService.getActiveStateIdsAtDate(
    Math.floor(target_year),
    options.month,
    options.day
  )
  let auth_city_idx_set = new Set<number>()
  let bbox = options.bbox
  let cap_target_frac = target_year
  let count = store.count
  let max_cities = options.max_cities !== undefined ? options.max_cities : 4000
  let min_pop = options.min_pop !== undefined ? Math.max(0.01, options.min_pop) : 0.01
  let modern_max_year = getStadesterModernMaxYear()
  let name_target_frac = (options.month !== undefined || options.day !== undefined)
    ? parseYearMonthDay(`${Math.floor(target_year)}.${options.month || 1}.${options.day || 1}`).year_frac
    : target_year
  let preserve_capitals = options.preserve_capitals !== false
  let state_lookup_cache = new Map<string | number, any>()
  let target_cal_year = Math.floor(target_year)

  let getCachedState = function (arg0_sid: string | number): any {
    if (state_lookup_cache.has(arg0_sid))
      return state_lookup_cache.get(arg0_sid)
    let st = getStateById(arg0_sid)
    state_lookup_cache.set(arg0_sid, st)
    return st
  }

  //Zero-allocation active-capital evaluator backed by flat v3 capital columns and memoised per query
  let resolveActiveCapStateId = function (arg0_idx: number): number | null {
    let idx = arg0_idx
    if ((store.flags[idx] & FLAG_HAS_CAPITALS) === 0)
      return null
    if (active_cap_sid_by_idx.has(idx)) {
      let cached_sid = active_cap_sid_by_idx.get(idx)!
      return cached_sid !== -1 ? cached_sid : null
    }
    let c_lat = store.lat[idx]
    let c_lon = store.lon[idx]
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
      if (!isCityInsideStateBBox({ lat: c_lat, lon: c_lon }, state, 0.75))
        return false
      return true
    })
    let resolved_sid = (found_sid !== null && getCachedState(found_sid)) ? found_sid : -1
    active_cap_sid_by_idx.set(idx, resolved_sid)
    return resolved_sid !== -1 ? resolved_sid : null
  }

  //Pre-collect authoritative capital indices in O(K_auth)
  for (let [, cap_info] of auth_capitals) {
    if (cap_info.city_idx !== undefined)
      auth_city_idx_set.add(cap_info.city_idx)
  }

  //Pass 1: Zero-string-allocation numeric selection via bounded min-heap + capital candidates
  let cap_candidates: number[] = []
  let cap_pops: number[] = []
  let cap_seen = new Set<number>()
  let heap_idxs: number[] = []
  let heap_pops: number[] = []
  let heap_seen = new Set<number>()

  let heapPush = function (arg0_idx: number, arg1_pop: number): void {
    if (heap_seen.has(arg0_idx))
      return
    if (max_cities > 0 && heap_idxs.length >= max_cities) {
      if (arg1_pop <= heap_pops[0])
        return
      heap_seen.delete(heap_idxs[0])
      heap_seen.add(arg0_idx)
      heap_idxs[0] = arg0_idx
      heap_pops[0] = arg1_pop
      let cur = 0
      let h_len = heap_idxs.length
      for (let z = 0; z < 32; z++) {
        let l = (cur << 1) + 1
        let r = l + 1
        let smallest = cur
        if (l < h_len && heap_pops[l] < heap_pops[smallest])
          smallest = l
        if (r < h_len && heap_pops[r] < heap_pops[smallest])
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
      return
    }

    heap_seen.add(arg0_idx)
    let cur = heap_idxs.length
    heap_idxs.push(arg0_idx)
    heap_pops.push(arg1_pop)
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
  }

  let checkNumericCandidate = function (arg0_idx: number): void {
    let idx = arg0_idx
    if (cap_seen.has(idx) || (store.flags[idx] & FLAG_IS_BUGGED) !== 0 || store.pop_len[idx] === 0)
      return

    let c_lat = store.lat[idx]
    let c_lon = store.lon[idx]
    if (bbox) {
      if (bbox[0] <= bbox[2]) {
        if (c_lon < bbox[0] || c_lon > bbox[2] || c_lat < bbox[1] || c_lat > bbox[3])
          return
      } else {
        if ((c_lon < bbox[0] && c_lon > bbox[2]) || c_lat < bbox[1] || c_lat > bbox[3])
          return
      }
    }

    let is_auth_cap = auth_city_idx_set.has(idx)
    let start_yr = store.min_year[idx]
    let end_yr = store.max_year[idx]
    let is_in_range = (target_year >= start_yr && target_year <= end_yr) ||
      (end_yr >= 2015 && target_cal_year >= 2015 && target_cal_year <= modern_max_year) ||
      ((store.flags[idx] & FLAG_HAS_CAPITALS) !== 0 && end_yr >= 2008 && target_cal_year >= 2008 && target_cal_year <= modern_max_year) ||
      is_auth_cap
    if (!is_in_range)
      return

    let pop = interpolateBinaryPopulation(store, idx, target_year)
    if (pop < 0.01) {
      if (is_auth_cap)
        pop = store.pop_vals[store.pop_offset[idx]] || 1000
      else
        return
    }

    let is_active_cap = is_auth_cap || ((store.flags[idx] & FLAG_HAS_CAPITALS) !== 0 && resolveActiveCapStateId(idx) !== null)
    if (is_active_cap && preserve_capitals) {
      cap_seen.add(idx)
      cap_candidates.push(idx)
      cap_pops.push(pop)
      return
    }

    if (!is_active_cap && pop < min_pop)
      return

    heapPush(idx, pop)
  }

  //1a. Pre-filter genuinely active capitals in Pass 1 so inactive historical capitals skip Pass 2 hydration
  if (preserve_capitals) {
    for (let i = 0; i < store.capital_city_indices.length; i++) {
      let cap_idx = store.capital_city_indices[i]
      if (auth_city_idx_set.has(cap_idx) || resolveActiveCapStateId(cap_idx) !== null)
        checkNumericCandidate(cap_idx)
    }
    for (let idx of auth_city_idx_set)
      checkNumericCandidate(idx)
  }

  //1b. Scan 2-level spatial hierarchy sorted descending by cell peak pop so heap cutoff prunes early
  if (bbox) {
    let min_cy = Math.max(0, Math.min(FINE_GRID_ROWS - 1, Math.floor((bbox[1] + 90)/2)))
    let max_cy = Math.max(0, Math.min(FINE_GRID_ROWS - 1, Math.floor((bbox[3] + 90)/2)))
    let west = bbox[0]
    let east = bbox[2]
    let lon_ranges: Array<[number, number]> = west <= east
      ? [[Math.max(0, Math.floor((west + 180)/2)), Math.min(FINE_GRID_COLS - 1, Math.floor((east + 180)/2))]]
      : [[Math.max(0, Math.floor((west + 180)/2)), FINE_GRID_COLS - 1], [0, Math.min(FINE_GRID_COLS - 1, Math.floor((east + 180)/2))]]

    let min_my = Math.floor(min_cy/5)
    let max_my = Math.floor(max_cy/5)
    let matching_cells: Array<{ cid: number; max_pop: number }> = []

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
              if (store.fine_lens[cid] === 0)
                continue
              let f_max = store.fine_max_pop[cid]
              if (f_max >= min_pop)
                matching_cells.push({ cid, max_pop: f_max })
            }
          }
        }
      }
    }

    //Visit highest-peak cells first so the bounded min-heap floor rises rapidly and prunes remaining cells
    matching_cells.sort((arg0_a, arg1_b) => arg1_b.max_pop - arg0_a.max_pop)

    for (let c = 0; c < matching_cells.length; c++) {
      let cell_cutoff = (max_cities > 0 && heap_idxs.length >= max_cities) ? Math.max(min_pop, heap_pops[0]) : min_pop
      if (matching_cells[c].max_pop < cell_cutoff)
        break

      let cid = matching_cells[c].cid
      let cell_len = store.fine_lens[cid]
      let cell_off = store.fine_offs[cid]
      for (let i = 0; i < cell_len; i++) {
        let idx = store.cell_city_indices[cell_off + i]
        let cur_cutoff = (max_cities > 0 && heap_idxs.length >= max_cities) ? Math.max(min_pop, heap_pops[0]) : min_pop
        if (store.max_pop[idx] < cur_cutoff)
          break
        checkNumericCandidate(idx)
      }
    }
  } else {
    let era_idx = getEraBandIndex(target_year)
    if (era_idx >= 0 && store.era_band_offs && store.era_band_offs.length > era_idx + 1) {
      let band_start = store.era_band_offs[era_idx]
      let band_end = store.era_band_offs[era_idx + 1]
      let band_idxs = store.era_city_indices
      let band_pops = store.era_band_max_pop
      for (let i = band_start; i < band_end; i++) {
        let mp = band_pops[i]
        if (mp < min_pop)
          break
        if (max_cities > 0 && heap_idxs.length >= max_cities && mp <= heap_pops[0])
          break
        checkNumericCandidate(band_idxs[i])
      }
    } else {
      for (let i = 0; i < count; i++) {
        let mp = store.max_pop[i]
        if (mp < min_pop)
          break
        if (max_cities > 0 && heap_idxs.length >= max_cities && mp <= heap_pops[0])
          break
        checkNumericCandidate(i)
      }
    }
  }

  //Pass 2 helper: Hydrate strings, growth, historical names, and active capital status ONLY for selected indices
  let hydrateCity = function (arg0_idx: number, arg1_pop: number): CityRenderPoint | null {
    let idx = arg0_idx
    let pop = arg1_pop
    let c_lat = store.lat[idx]
    let c_lon = store.lon[idx]
    let c_key = readPackedString(store.key_buf, store.key_offsets, idx)
    let cs_cap = auth_capitals.get(c_key)

    let active_cap_sid = resolveActiveCapStateId(idx)
    let cap_state = active_cap_sid !== null ? getCachedState(active_cap_sid) : null
    let is_capital_val = Boolean(cs_cap || cap_state)
    if (!is_capital_val && pop < min_pop)
      return null

    let growth_rate = computeBinaryGrowthRate(store, idx, target_year)
    let c_country = readPackedString(store.country_buf, store.country_offsets, idx)
    let c_id = readPackedString(store.id_buf, store.id_offsets, idx)
    let c_name = readPackedString(store.name_buf, store.name_offsets, idx)
    let need_other_names = Boolean(
      is_capital_val ||
      options.include_other_names ||
      c_name.includes(';') ||
      isCorruptedCityName(c_name)
    )
    let c_other_str = need_other_names ? readPackedString(store.other_buf, store.other_offsets, idx) : ''
    let r_idx = store.region_idx[idx]
    let c_region = (r_idx !== 65535 && r_idx < store.regions.length) ? store.regions[r_idx] : undefined

    let cap_color_val = (cs_cap?.color && cs_cap.color !== '#FFDC00')
      ? cs_cap.color
      : (cap_state?.fill_color || cs_cap?.color || null)
    let cap_state_id = cs_cap?.state_id || (active_cap_sid ?? undefined)
    let polity_name = cs_cap?.name || cap_state?.name || undefined

    if (cs_cap && cap_state && String(cs_cap.state_id) !== String(active_cap_sid)) {
      let cs_state = cs_cap.state_id !== undefined ? getCachedState(cs_cap.state_id) : null
      let cs_area = (cs_cap.area !== undefined && cs_cap.area > 0)
        ? cs_cap.area
        : (cs_state?.bbox ? Math.max(0, (cs_state.bbox[2] - cs_state.bbox[0])*(cs_state.bbox[3] - cs_state.bbox[1])) : 0)
      let state_area = (cap_state.area !== undefined && Number(cap_state.area) > 0)
        ? Number(cap_state.area)
        : (cap_state.bbox ? Math.max(0, (cap_state.bbox[2] - cap_state.bbox[0])*(cap_state.bbox[3] - cap_state.bbox[1])) : 0)

      let prefer_state = shouldReplaceSharedCapital(
        {
          area: cs_area,
          polity_name: cs_cap.name,
          state_id: cs_cap.state_id,
        },
        {
          area: state_area,
          polity_name: cap_state.name,
          state_id: active_cap_sid ?? undefined,
        },
        c_country
      )
      if (prefer_state) {
        cap_color_val = cap_state.fill_color || cap_color_val
        cap_state_id = active_cap_sid ?? undefined
        polity_name = cap_state.name
      } else {
        cap_color_val = (cs_cap.color && cs_cap.color !== '#FFDC00') ? cs_cap.color : (cs_state?.fill_color || cap_color_val)
        cap_state_id = cs_cap.state_id
        polity_name = cs_cap.name
      }
    }

    let live_fill = (cap_state_id !== undefined && Number.isFinite(Number(cap_state_id)))
      ? active_state_colors.get(Number(cap_state_id))
      : undefined
    if (live_fill && live_fill !== '#FFDC00')
      cap_color_val = live_fill

    let resolved_name = (store.flags[idx] & FLAG_HAS_HIST_NAMES) !== 0
      ? resolveBinaryCityNameAtFrac(store, idx, c_name, name_target_frac)
      : c_name

    let merged_other_names: string[] | undefined = undefined
    if (need_other_names) {
      let list: string[] = []
      if (is_capital_val) {
        if (c_name)
          list.push(c_name)
        let h_len = store.hist_city_len[idx]
        if (h_len > 0) {
          let h_off = store.hist_city_off[idx]
          for (let x = 0; x < h_len; x++) {
            let hn = readPackedString(store.hist_name_buf, store.hist_name_off, h_off + x)
            if (hn)
              list.push(hn)
          }
        }
      }
      if (c_other_str) {
        let parts = c_other_str.split('\x1f')
        for (let x = 0; x < parts.length; x++) {
          if (parts[x])
            list.push(parts[x])
        }
      }
      let unique_list = deduplicateOtherNames(list)
      if (unique_list.length > 0)
        merged_other_names = unique_list
    }

    return {
      capital_color: cap_color_val || undefined,
      capital_state_id: cap_state_id,
      capital_state_name: polity_name,
      capitalOf: polity_name,
      coords: [c_lat, c_lon],
      country: c_country || undefined,
      growthRate: growth_rate,
      id: c_id || c_key,
      is_capital: is_capital_val,
      isCapital: is_capital_val,
      key: c_key,
      metadata_name: c_name,
      name: resolved_name,
      other_names: merged_other_names,
      population: pop,
      region: c_region,
    }
  }

  return {
    cap_candidates,
    cap_pops,
    heap_idxs,
    heap_pops,
    hydrateCity,
    max_cities,
    preserve_capitals,
  }
}


/**
 * Packs an array of CityRenderPoints into the columnar CompactCitiesPayload structure.
 *
 * @param {CityRenderPoint[]} arg0_cities
 *
 * @returns {CompactCitiesPayload}
 */
export function buildCompactPayloadFromCities (
  arg0_cities: CityRenderPoint[],
  arg1_include_other_names: boolean = false
): CompactCitiesPayload {
  //Convert from parameters
  let cities = arg0_cities
  let include_other_names = arg1_include_other_names

  //Declare local instance variables
  let n = cities.length
  let capital_colors: (string | null)[] = new Array(n)
  let capital_names: (string | null)[] = new Array(n)
  let capital_state_ids: (number | null)[] = new Array(n)
  let capitals: number[] = new Array(n)
  let coords: number[] = new Array(n*2)
  let countries: (string | undefined)[] = new Array(n)
  let growth: number[] = new Array(n)
  let keys: string[] = new Array(n)
  let names: string[] = new Array(n)
  let other_names: (string[] | null)[] = new Array(n)
  let pops: number[] = new Array(n)
  let regions: (string | undefined)[] = new Array(n)

  //Function body
  for (let i = 0; i < n; i++) {
    let c = cities[i]
    let is_cap = Boolean(c.isCapital || c.is_capital)
    let primary_name = getPrimaryCityName(c.name, c.population)
    keys[i] = c.key
    names[i] = primary_name

    if (c.other_names && (is_cap || include_other_names || isCorruptedCityName(primary_name))) {
      let compact_aliases: string[] = []
      let seen_alias = new Set<string>()
      seen_alias.add(primary_name.toLowerCase().trim())

      if (Array.isArray(c.other_names)) {
        let max_aliases = is_cap ? 16 : 8
        for (let x = 0; x < c.other_names.length && compact_aliases.length < max_aliases; x++) {
          let on = String(c.other_names[x] || '').trim()
          let on_l = on.toLowerCase()
          if (on && !seen_alias.has(on_l)) {
            seen_alias.add(on_l)
            compact_aliases.push(on)
          }
        }
      } else if (typeof c.other_names === 'string' && c.other_names.trim()) {
        let on = c.other_names.trim()
        if (!seen_alias.has(on.toLowerCase()))
          compact_aliases.push(on)
      }
      other_names[i] = compact_aliases.length > 0 ? compact_aliases : null
    } else {
      other_names[i] = null
    }

    countries[i] = c.country
    coords[i*2] = c.coords[0]
    coords[i*2 + 1] = c.coords[1]
    pops[i] = c.population
    growth[i] = c.growthRate !== undefined ? Math.round(c.growthRate*10000)/10000 : 0
    regions[i] = c.region
    capitals[i] = is_cap ? 1 : 0
    capital_colors[i] = c.capital_color || null
    capital_names[i] = c.capitalOf || c.capital_state_name || null
    capital_state_ids[i] = (c.capital_state_id !== undefined && c.capital_state_id !== null) ? Number(c.capital_state_id) : null
  }

  //Return statement
  return {
    capital_colors,
    capital_names,
    capital_state_ids,
    capitals,
    coords,
    count: n,
    countries,
    growth,
    keys,
    names,
    other_names,
    pops,
    regions,
  }
}


/**
 * Evaluates active cities at a year using the binary TypedArray store with 2-level spatial pruning
 * and early max_pop cutoff for global top-K queries.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {string} arg1_dataset_name
 * @param {number} arg2_year
 * @param {StadesterQueryOptions} arg3_options
 * @param {Map<string, { area?: number; city_idx?: number; color: string; name?: string; state_id?: number | string }>} arg4_auth_capitals
 *
 * @returns {CityRenderPoint[]}
 */
export function queryBinaryCitiesAtYear (
  arg0_store: BinaryDatasetStore,
  _arg1_dataset_name: string,
  arg2_year: number,
  arg3_options: StadesterQueryOptions,
  arg4_auth_capitals: Map<string, { area?: number; city_idx?: number; color?: string; name?: string; state_id?: number | string }>
): CityRenderPoint[] {
  //Convert from parameters
  let plan = createBinaryYearQueryExecutor(arg0_store, arg2_year, arg3_options, arg4_auth_capitals)

  //Declare local instance variables
  let max_cities = plan.max_cities
  let preserve_capitals = plan.preserve_capitals
  let result_cities: CityRenderPoint[] = []

  //Function body
  for (let i = 0; i < plan.cap_candidates.length; i++) {
    let hydrated = plan.hydrateCity(plan.cap_candidates[i], plan.cap_pops[i])
    if (hydrated)
      result_cities.push(hydrated)
  }
  for (let i = 0; i < plan.heap_idxs.length; i++) {
    let hydrated = plan.hydrateCity(plan.heap_idxs[i], plan.heap_pops[i])
    if (hydrated)
      result_cities.push(hydrated)
  }

  result_cities.sort((arg0_a, arg1_b) => arg1_b.population - arg0_a.population)

  if (max_cities > 0 && max_cities < result_cities.length) {
    if (preserve_capitals) {
      let top_cities = result_cities.slice(0, max_cities)
      let capitals_outside_slice = result_cities.slice(max_cities).filter((arg0_c) => arg0_c.isCapital)
      if (capitals_outside_slice.length > 0) {
        let non_capitals: CityRenderPoint[] = []
        let preserved_list: CityRenderPoint[] = []
        for (let i = 0; i < top_cities.length; i++) {
          if (top_cities[i].isCapital)
            preserved_list.push(top_cities[i])
          else
            non_capitals.push(top_cities[i])
        }
        let slots_for_non_capitals = Math.max(0, max_cities - preserved_list.length - capitals_outside_slice.length)
        result_cities = [...preserved_list, ...capitals_outside_slice, ...non_capitals.slice(0, slots_for_non_capitals)]
        result_cities.sort((arg0_a, arg1_b) => arg1_b.population - arg0_a.population)
      } else {
        result_cities = top_cities
      }
    } else {
      result_cities = result_cities.slice(0, max_cities)
    }
  }

  //Return statement
  return result_cities
}


/**
 * Progressively hydrates and streams binary `STADWIRE` city chunks ordered by importance
 * (active capitals and top settlements first), yielding between chunks and supporting cancellation.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {string} arg1_dataset_name
 * @param {number} arg2_year
 * @param {StadesterQueryOptions} arg3_options
 * @param {Map<string, { area?: number; city_idx?: number; color?: string; name?: string; state_id?: number | string }>} arg4_auth_capitals
 * @param {number} arg5_initial_chunk_size
 * @param {number} arg6_chunk_size
 * @param {(arg0_packet_buf: Buffer, arg1_chunk_idx: number) => void} arg7_on_chunk
 * @param {() => boolean} [arg8_should_abort]
 *
 * @returns {Promise<number>} Total cities streamed
 */
export async function streamBinaryCitiesAtYear (
  arg0_store: BinaryDatasetStore,
  _arg1_dataset_name: string,
  arg2_year: number,
  arg3_options: StadesterQueryOptions,
  arg4_auth_capitals: Map<string, { area?: number; city_idx?: number; color?: string; name?: string; state_id?: number | string }>,
  arg5_initial_chunk_size: number,
  arg6_chunk_size: number,
  arg7_on_chunk: (arg0_packet_buf: Buffer, arg1_chunk_idx: number) => void,
  arg8_should_abort?: () => boolean
): Promise<number> {
  //Convert from parameters
  let auth_capitals = arg4_auth_capitals
  let chunk_size = Math.max(200, arg6_chunk_size)
  let initial_chunk_size = Math.max(100, arg5_initial_chunk_size)
  let on_chunk = arg7_on_chunk
  let options = arg3_options
  let should_abort = arg8_should_abort
  let store = arg0_store
  let target_year = arg2_year

  //Guard clauses
  if (should_abort && should_abort())
    return 0

  //Declare local instance variables
  let chunk_idx = 0
  let plan = createBinaryYearQueryExecutor(store, target_year, options, auth_capitals)
  let total_budget = plan.max_cities > 0 ? plan.max_cities : (plan.cap_candidates.length + plan.heap_idxs.length)
  let total_streamed = 0

  //Function body
  //Rank non-capital numeric candidates descending by population BEFORE string hydration
  let heap_order: Array<{ idx: number; pop: number }> = []
  for (let i = 0; i < plan.heap_idxs.length; i++)
    heap_order.push({ idx: plan.heap_idxs[i], pop: plan.heap_pops[i] })
  heap_order.sort((arg0_a, arg1_b) => arg1_b.pop - arg0_a.pop)

  //Hydrate active capitals + potential capitals first, filtering non-capitals cleanly back or emitting active ones
  let active_capitals: CityRenderPoint[] = []
  let force_preserve_capitals = (plan.max_cities <= 0 || plan.preserve_capitals)
  let inactive_caps: Array<{ idx: number; pop: number }> = []
  for (let i = 0; i < plan.cap_candidates.length; i++) {
    if (should_abort && should_abort())
      return total_streamed
    let hydrated = plan.hydrateCity(plan.cap_candidates[i], plan.cap_pops[i])
    if (hydrated) {
      if (hydrated.isCapital && force_preserve_capitals)
        active_capitals.push(hydrated)
      else if (hydrated.population >= (options.min_pop !== undefined ? Math.max(0.01, options.min_pop) : 0.01))
        inactive_caps.push({ idx: plan.cap_candidates[i], pop: plan.cap_pops[i] })
    }
  }
  active_capitals.sort((arg0_a, arg1_b) => arg1_b.population - arg0_a.population)

  if (inactive_caps.length > 0) {
    for (let i = 0; i < inactive_caps.length; i++)
      heap_order.push(inactive_caps[i])
    heap_order.sort((arg0_a, arg1_b) => arg1_b.pop - arg0_a.pop)
  }

  let cap_emit_list = (plan.max_cities > 0 && !plan.preserve_capitals)
    ? []
    : (plan.max_cities > 0 ? active_capitals.slice(0, plan.max_cities) : active_capitals)
  let remaining_budget = Math.max(0, total_budget - cap_emit_list.length)
  let non_cap_limit = plan.max_cities > 0 ? Math.min(heap_order.length, remaining_budget) : heap_order.length

  //Chunk 0: emit active capitals + top largest cities up to initial_chunk_size (never starve first paint)
  let first_batch: CityRenderPoint[] = [...cap_emit_list]
  let first_non_cap_count = first_batch.length < initial_chunk_size
    ? Math.min(non_cap_limit, initial_chunk_size - first_batch.length)
    : Math.min(non_cap_limit, 150)

  let cursor = 0
  while (cursor < first_non_cap_count) {
    let item = heap_order[cursor++]
    let hydrated = plan.hydrateCity(item.idx, item.pop)
    if (hydrated)
      first_batch.push(hydrated)
  }
  first_batch.sort((arg0_a, arg1_b) => arg1_b.population - arg0_a.population)

  if (should_abort && should_abort())
    return total_streamed

  if (first_batch.length > 0 || non_cap_limit === 0) {
    let payload0 = buildCompactPayloadFromCities(first_batch, Boolean(options.include_other_names))
    let wire0 = packBinaryCitiesResponse(payload0)
    on_chunk(wire0, chunk_idx++)
    total_streamed += first_batch.length
  }

  //Subsequent progressive chunks yielded cleanly between event-loop turns
  while (cursor < non_cap_limit) {
    await new Promise<void>((arg0_resolve) => setImmediate(arg0_resolve))
    if (should_abort && should_abort())
      return total_streamed

    let end_cursor = Math.min(non_cap_limit, cursor + chunk_size)
    let batch: CityRenderPoint[] = []
    while (cursor < end_cursor) {
      let item = heap_order[cursor++]
      let hydrated = plan.hydrateCity(item.idx, item.pop)
      if (hydrated)
        batch.push(hydrated)
    }
    if (batch.length > 0) {
      let payload_k = buildCompactPayloadFromCities(batch, Boolean(options.include_other_names))
      let wire_k = packBinaryCitiesResponse(payload_k)
      on_chunk(wire_k, chunk_idx++)
      total_streamed += batch.length
    }
  }

  //Return statement
  return total_streamed
}


/**
 * Performs O(1) FNV-1a bucket lookup for a city key or exact normalised name in the binary store.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {string} arg1_key
 *
 * @returns {number} City index or -1
 */
export function findBinaryCityIndexByKey (arg0_store: BinaryDatasetStore, arg1_key: string): number {
  //Convert from parameters
  let raw_key = arg1_key
  let store = arg0_store

  //Guard clauses
  if (!raw_key || store.count === 0)
    return -1

  //Fast exact-key / bare / prefixed probe BEFORE running Unicode NFD normalisation & regexes
  let exact_h = fnv1a32(raw_key)
  let exact_bucket = exact_h & store.hash_mask
  let exact_ptr = store.hash_bucket_heads[exact_bucket]
  for (let z = 0; exact_ptr !== -1 && z < 64; z++) {
    if (store.hash_entry_hashes[exact_ptr] === exact_h) {
      let c_idx = store.hash_entry_city[exact_ptr]
      if (readPackedString(store.key_buf, store.key_offsets, c_idx) === raw_key)
        return c_idx
    }
    exact_ptr = store.hash_entry_next[exact_ptr]
  }

  //Declare local instance variables
  let bare_key = raw_key.replace(/^(stadester-|ghsl-|oxford-)/i, '')
  let bare_nfd = (NON_ASCII_RE.test(bare_key) ? bare_key.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : bare_key).toLowerCase().trim()
  let has_country_hyphen = bare_nfd.includes('-')
  let clean_city_name = !has_country_hyphen
    ? bare_nfd.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim()
    : ''
  let primary_key = normalizePrimaryCityKey(raw_key)
  let raw_nfd = (NON_ASCII_RE.test(raw_key) ? raw_key.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : raw_key).toLowerCase().trim()
  let probes = [
    raw_key,
    bare_key,
    'stadester-' + bare_key,
    'ghsl-' + bare_key,
    'oxford-' + bare_key,
    raw_nfd,
    bare_nfd,
    'stadester-' + bare_nfd,
    primary_key,
    clean_city_name,
  ]

  //Function body
  for (let p = 0; p < probes.length; p++) {
    let probe = probes[p]
    if (!probe)
      continue
    let h = fnv1a32(probe)
    let bucket = h & store.hash_mask
    let ptr = store.hash_bucket_heads[bucket]
    for (let z = 0; ptr !== -1 && z < 64; z++) {
      if (store.hash_entry_hashes[ptr] === h) {
        let c_idx = store.hash_entry_city[ptr]
        let c_key = readPackedString(store.key_buf, store.key_offsets, c_idx)
        let c_id = readPackedString(store.id_buf, store.id_offsets, c_idx)
        let c_nm_raw = readPackedString(store.name_buf, store.name_offsets, c_idx)
        let c_name_nfd = (NON_ASCII_RE.test(c_nm_raw) ? c_nm_raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : c_nm_raw).toLowerCase().trim()
        let c_name_clean = c_name_nfd.includes('(') ? c_name_nfd.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim() : c_name_nfd
        let c_key_nfd = (NON_ASCII_RE.test(c_key) ? c_key.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : c_key).toLowerCase().trim()
        let c_bare_nfd = c_key_nfd.replace(/^(stadester-|ghsl-|oxford-)/, '')
        let c_primary = normalizePrimaryCityKey(c_key)
        if (
          c_key === probe ||
          c_id === probe ||
          c_key_nfd === probe ||
          c_bare_nfd === probe ||
          c_primary === probe ||
          (!has_country_hyphen && (c_name_nfd === probe || c_name_clean === probe))
        ) {
          return c_idx
        }
      }
      ptr = store.hash_entry_next[ptr]
    }
  }

  //Return statement
  return -1
}


/**
 * Resolves full historical city details in O(1) via hash/spatial lookup and pread from shard detail pack.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {string} arg1_dataset_name
 * @param {string} [arg2_city_key]
 * @param {number | string} [arg3_year]
 * @param {number} [arg4_month]
 * @param {number} [arg5_day]
 * @param {object} [arg6_options]
 *
 * @returns {any | null}
 */
export function queryBinaryCityByKey (
  arg0_store: BinaryDatasetStore,
  arg1_dataset_name: string,
  arg2_city_key?: string,
  arg3_year?: number | string,
  arg4_month?: number,
  arg5_day?: number,
  arg6_options?: { coords?: [number, number]; country?: string; dataset?: string; name?: string; state_id?: number | string }
): any | null {
  //Convert from parameters
  let city_key = arg2_city_key || ''
  let dataset_name = arg1_dataset_name || getDefaultStadesterDatasetId()
  let day = arg5_day
  let month = arg4_month
  let options = (arg6_options) ? arg6_options : {}
  let store = arg0_store
  let year = arg3_year

  //Declare local instance variables
  let bugged_set = getBuggedCitiesSet()
  let found_idx = -1

  //Guard clauses
  if (!city_key && !options.coords)
    return null
  if (city_key && isBuggedCityName(city_key, bugged_set))
    return null

  //Function body
  if (city_key)
    found_idx = findBinaryCityIndexByKey(store, city_key)

  if (found_idx === -1 && options.name)
    found_idx = findBinaryCityIndexByKey(store, options.name)

  if (found_idx === -1 && !options.coords && (city_key || options.name)) {
    let key_city = ''
    let key_country = ''
    if (city_key.includes('-')) {
      let parts = city_key.split('-')
      if (parts.length >= 3 && (parts[0] === 'stadester' || parts[0] === 'ghsl' || parts[0] === 'oxford')) {
        key_city = parts[1]
        key_country = parts.slice(2).join('-')
      } else if (parts.length >= 2) {
        key_city = parts[0]
        key_country = parts.slice(1).join('-')
      }
    }
    let resolved = AtlasBordersService.findCityCoordsByName(options.name || key_city || city_key, options.country || key_country)
    if (resolved && resolved.coords) {
      options = { ...options, coords: [resolved.coords[1], resolved.coords[0]] }
      if (resolved.key)
        found_idx = findBinaryCityIndexByKey(store, resolved.key)
    }
  }

  if (found_idx === -1 && options.coords) {
    let nearby = getNearbyBinaryCityIndices(store, options.coords[0], options.coords[1], 0.35)
    let best_score = -1e12
    let search_name = (options.name || city_key || '').toLowerCase().trim()
    let search_nfd = search_name.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    let req_yr = (year !== undefined && year !== null)
      ? (typeof year === 'number' ? Math.floor(year) : parseYearMonthDay(year).year)
      : undefined

    for (let i = 0; i < nearby.length; i++) {
      let idx = nearby[i]
      if ((store.flags[idx] & FLAG_IS_BUGGED) !== 0)
        continue
      let d_km = computeHaversineDistanceKm(store.lat[idx], store.lon[idx], options.coords[0], options.coords[1])
      if (d_km > 35)
        continue
      let e_name = readPackedString(store.name_buf, store.name_offsets, idx).toLowerCase().trim()
      let e_nfd = e_name.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      let score = Math.max(0, Math.round((35 - d_km)*10000))
      if (search_name && (e_name === search_name || e_nfd === search_nfd))
        score += 1000000000
      else if (search_nfd && (e_nfd.includes(search_nfd) || search_nfd.includes(e_nfd)))
        score += 500000000
      if (req_yr !== undefined) {
        let min_y = store.min_year[idx]
        let max_y = store.max_year[idx]
        if ((req_yr >= min_y && req_yr <= max_y) || (max_y >= 1975 && req_yr >= 1975))
          score += 50000000
      }
      if (options.country) {
        let e_c = readPackedString(store.country_buf, store.country_offsets, idx).toLowerCase().trim()
        let req_c = options.country.toLowerCase().trim()
        if (e_c === req_c || req_c.includes(e_c) || e_c.includes(req_c))
          score += 10000000
      }
      score += Math.min(store.max_pop[idx] || 0, 999999)
      if (score > best_score) {
        best_score = score
        found_idx = idx
      }
    }
  }

  if (found_idx === -1 || (store.flags[found_idx] & FLAG_IS_BUGGED) !== 0)
    return null

  let hydrateRecord = function (arg0_idx: number): any {
    let idx = arg0_idx
    let s_idx = store.shard_idx[idx]
    let detail: any = null
    if (s_idx !== 65535 && s_idx < store.shard_files.length) {
      let pack_path = path.join(store.dataset_dir, 'shards', store.shard_files[s_idx])
      detail = readDetailPackRecordPooled(pack_path, store.detail_offset[idx], store.detail_len[idx])
    }
    let key_str = readPackedString(store.key_buf, store.key_offsets, idx)
    let name_str = readPackedString(store.name_buf, store.name_offsets, idx)
    let country_str = readPackedString(store.country_buf, store.country_offsets, idx)
    let id_str = readPackedString(store.id_buf, store.id_offsets, idx)
    let other_str = readPackedString(store.other_buf, store.other_offsets, idx)
    let r_idx = store.region_idx[idx]
    let reg_str = (r_idx !== 65535 && r_idx < store.regions.length) ? store.regions[r_idx] : undefined

    let buildStorePopulation = function (): { population: Record<string, number>; years: number[] } {
      let pop_obj: Record<string, number> = {}
      let yrs: number[] = []
      let p_off = store.pop_offset[idx]
      let p_len = store.pop_len[idx]
      for (let x = 0; x < p_len; x++) {
        let yr = store.pop_years[p_off + x]
        yrs.push(yr)
        pop_obj[String(yr)] = store.pop_vals[p_off + x]
      }
      return { population: pop_obj, years: yrs }
    }

    if (!detail) {
      let built = buildStorePopulation()
      detail = {
        coords: [store.lat[idx], store.lon[idx]],
        country: country_str || undefined,
        id: id_str || key_str,
        key: key_str,
        max_pop: store.max_pop[idx],
        max_year: store.max_year[idx],
        min_year: store.min_year[idx],
        name: name_str,
        other_names: other_str ? other_str.split('\x1f') : undefined,
        population: built.population,
        region: reg_str,
        years: built.years,
      }
    } else if (
      store.pop_len[idx] > 0 &&
      (!detail.population || typeof detail.population !== 'object' || Object.keys(detail.population).length === 0)
    ) {
      let built = buildStorePopulation()
      detail.population = built.population
      if (!Array.isArray(detail.years) || detail.years.length === 0)
        detail.years = built.years
    }

    detail.name = name_str || detail.name
    detail.metadata_name = name_str
    let cap_recs = getBinaryCityCapitalRecords(store, idx)
    if (cap_recs)
      detail.capital_records = cap_recs
    let hist_recs = getBinaryCityHistoricalNames(store, idx)
    if (hist_recs)
      detail.historical_names = hist_recs
    return detail
  }

  let entry = hydrateRecord(found_idx)
  let cp_idx = store.counterpart_idx[found_idx]
  let cp = (cp_idx >= 0 && cp_idx < store.count) ? hydrateRecord(cp_idx) : null

  let effective_year = (year !== undefined && year !== null) ? year : 1950
  let num_yr = typeof effective_year === 'number' ? Math.floor(effective_year) : parseYearMonthDay(effective_year).year
  let num_mo = month !== undefined ? month : (typeof effective_year === 'string' ? parseYearMonthDay(effective_year).month : undefined)
  let num_day = day !== undefined ? day : (typeof effective_year === 'string' ? parseYearMonthDay(effective_year).day : undefined)
  let active_state_ids = AtlasBordersService.getActiveStateIdsAtDate(num_yr, num_mo, num_day)

  let cap_rec = getCityActiveCapitalRecord(entry, effective_year, (arg0_sid, arg0_y_frac) => {
    let sid_num = Number(arg0_sid)
    let state = getStateById(arg0_sid)
    if (!state || isStateAcapital(arg0_sid))
      return false
    let start_bound = state._start_frac !== undefined ? state._start_frac : (state.start_year !== undefined ? state.start_year : -99999)
    let stop_bound = state._stop_frac !== undefined ? state._stop_frac : (state.stop_year !== undefined ? state.stop_year : 99999)
    let is_time_valid = (arg0_y_frac >= start_bound && arg0_y_frac <= stop_bound) ||
      (Math.floor(arg0_y_frac) >= (state.start_year ?? -99999) && Math.floor(arg0_y_frac) <= (state.stop_year ?? 99999))
    if (!is_time_valid)
      return false
    if (active_state_ids && active_state_ids.size > 0) {
      if (!active_state_ids.has(sid_num) && !state.is_contemporary && !(state.stop_year >= 2020 && arg0_y_frac >= 1975))
        return false
    }
    if (!isCityInsideStateBBox(entry, state, 0.75))
      return false
    return true
  })

  let cap_state = cap_rec?.state_id ? getStateById(cap_rec.state_id) : null
  let cap_color: string | undefined = cap_state?.fill_color || undefined
  let cap_sid: number | string | undefined = cap_rec?.state_id || undefined
  let is_capital = Boolean(cap_rec && cap_state)
  let polity_name = cap_state?.name || undefined

  if (num_yr !== undefined && entry.coords) {
    try {
      let cshapes_capitals = getBinaryAuthoritativeCapitalsAtYear(
        store,
        num_yr,
        num_mo ?? 1,
        num_day ?? 1,
        options.dataset || 'defacto_borders'
      )
      let cap_info = cshapes_capitals.get(entry.key) || (entry.id ? cshapes_capitals.get(String(entry.id)) : undefined)
      if (cap_info) {
        let should_override = true
        if (cap_state && String(cap_info.state_id) !== String(cap_state.state_id)) {
          let cap_state_obj = cap_info.state_id !== undefined ? getStateById(cap_info.state_id) : null
          let cap_area = (cap_info.area !== undefined && cap_info.area > 0)
            ? cap_info.area
            : (cap_state_obj?.bbox ? Math.max(0, (cap_state_obj.bbox[2] - cap_state_obj.bbox[0])*(cap_state_obj.bbox[3] - cap_state_obj.bbox[1])) : 0)
          let state_area = (cap_state.area !== undefined && Number(cap_state.area) > 0)
            ? Number(cap_state.area)
            : (cap_state.bbox ? Math.max(0, (cap_state.bbox[2] - cap_state.bbox[0])*(cap_state.bbox[3] - cap_state.bbox[1])) : 0)

          should_override = shouldReplaceSharedCapital(
            {
              area: state_area,
              polity_name: cap_state.name,
              state_id: cap_state.state_id,
            },
            {
              area: cap_area,
              polity_name: cap_info.name,
              state_id: cap_info.state_id,
            },
            entry.country
          )
        }
        if (should_override) {
          cap_color = cap_info.color
          cap_sid = cap_info.state_id
          is_capital = true
          polity_name = cap_info.name
        }
      }
    } catch {
      //Ignore borders lookup error
    }
  }

  if (cap_sid !== undefined && Number.isFinite(Number(cap_sid))) {
    let live_colors = AtlasBordersService.getActiveStateColorsAtDate(
      num_yr,
      num_mo,
      num_day,
      options.dataset || 'defacto_borders'
    )
    let live_fill = live_colors.get(Number(cap_sid))
    if (live_fill && live_fill !== '#FFDC00')
      cap_color = live_fill
  }

  let merged_pop = cp?.population ? { ...cp.population, ...entry.population } : entry.population
  let merged_area = cp?.area ? { ...cp.area, ...entry.area } : entry.area
  let merged_density = cp?.density ? { ...cp.density, ...entry.density } : entry.density
  let merged_other_names = entry.other_names
  if (entry.other_names && cp?.other_names && Array.isArray(entry.other_names) && Array.isArray(cp.other_names))
    merged_other_names = Array.from(new Set([...entry.other_names, ...cp.other_names]))
  else if (!merged_other_names && cp?.other_names)
    merged_other_names = cp.other_names

  let raw_sources: string[] = []
  if (Array.isArray(entry.sources)) {
    for (let i = 0; i < entry.sources.length; i++)
      raw_sources.push(entry.sources[i])
  } else if (typeof entry.type === 'string' && entry.type) {
    raw_sources.push(entry.type)
  }
  if (cp) {
    if (Array.isArray(cp.sources)) {
      for (let i = 0; i < cp.sources.length; i++)
        raw_sources.push(cp.sources[i])
    } else if (typeof cp.type === 'string' && cp.type) {
      raw_sources.push(cp.type)
    }
  }
  let merged_sources = raw_sources.length > 0
    ? Array.from(new Set(raw_sources.map((arg0_s) => String(arg0_s || '').trim()).filter(Boolean)))
    : undefined
  let merged_source_id = mergeStadesterRawSourceIds(entry.source, cp?.source)
  let resolved_source_citations = resolveStadesterSourceCitations(merged_source_id, dataset_name, merged_sources)

  //Return statement
  return {
    ...entry,
    area: merged_area,
    capital_color: cap_color,
    capital_state_id: cap_sid,
    capital_state_name: polity_name,
    capitalColor: cap_color,
    capitalOf: polity_name,
    capitalStateId: cap_sid,
    counterpart_key: cp?.key,
    density: merged_density,
    is_capital: is_capital,
    isCapital: is_capital,
    name: resolveHistoricalCityName(entry, effective_year),
    other_names: merged_other_names,
    population: merged_pop,
    resolved_sources: resolved_source_citations.length > 0 ? resolved_source_citations : undefined,
    source: merged_source_id,
    sources: merged_sources,
  }
}


/**
 * Serialises a CompactCitiesPayload into a compact dictionary-encoded binary wire Buffer (`STADWIR2`)
 * with 4-byte-aligned TypedArrays, country/region dictionaries, and sparse capital/alias tails.
 *
 * @param {CompactCitiesPayload} arg0_payload
 *
 * @returns {Buffer}
 */
export function packBinaryCitiesResponse (arg0_payload: CompactCitiesPayload): Buffer {
  //Convert from parameters
  let payload = arg0_payload

  //Declare local instance variables
  let cap_colors_sparse: (string | null)[] = []
  let cap_indices: number[] = []
  let cap_names_sparse: (string | null)[] = []
  let count = payload.count || payload.keys.length
  let country_dict: string[] = []
  let country_ids = new Uint16Array(count)
  let country_map = new Map<string, number>()
  let other_indices: number[] = []
  let other_vals: string[][] = []
  let region_dict: string[] = []
  let region_ids = new Uint8Array(count)
  let region_map = new Map<string, number>()

  //Function body
  for (let i = 0; i < count; i++) {
    let c_str = payload.countries ? payload.countries[i] : undefined
    if (c_str) {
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
      country_ids[i] = cid
    } else {
      country_ids[i] = 65535
    }

    let r_str = payload.regions ? payload.regions[i] : undefined
    if (r_str) {
      let rid = region_map.get(r_str)
      if (rid === undefined) {
        rid = region_dict.length
        if (rid < 255) {
          region_dict.push(r_str)
          region_map.set(r_str, rid)
        } else {
          rid = 255
        }
      }
      region_ids[i] = rid
    } else {
      region_ids[i] = 255
    }

    let c_col = payload.capital_colors ? payload.capital_colors[i] : null
    let c_nm = payload.capital_names ? payload.capital_names[i] : null
    if (c_col || c_nm) {
      cap_indices.push(i)
      cap_colors_sparse.push(c_col || null)
      cap_names_sparse.push(c_nm || null)
    }

    let o_arr = payload.other_names ? payload.other_names[i] : null
    if (o_arr && o_arr.length > 0) {
      other_indices.push(i)
      other_vals.push(o_arr)
    }
  }

  let tail_obj: Record<string, any> = {
    cc: cap_colors_sparse,
    cd: country_dict,
    ci: cap_indices,
    cn: cap_names_sparse,
    k: payload.keys,
    n: payload.names,
    rd: region_dict,
  }
  if (other_indices.length > 0) {
    tail_obj.oi = other_indices
    tail_obj.on = other_vals
  }

  let string_tail_buf = Buffer.from(JSON.stringify(tail_obj), 'utf8')
  let header_bytes = 16
  let coords_bytes = count*8
  let pops_bytes = count*4
  let growth_bytes = count*4
  let state_ids_bytes = count*4
  let country_idx_bytes = count*2
  let region_idx_bytes = count
  let caps_bytes = count
  let total_bytes = header_bytes + coords_bytes + pops_bytes + growth_bytes + state_ids_bytes + country_idx_bytes + region_idx_bytes + caps_bytes + string_tail_buf.byteLength
  let out = Buffer.allocUnsafe(total_bytes)

  out.write(WIRE_V2_MAGIC, 0, 8, 'ascii')
  out.writeUInt32LE(count, 8)
  out.writeUInt32LE(string_tail_buf.byteLength, 12)

  let offset = header_bytes
  for (let i = 0; i < count*2; i++) {
    out.writeFloatLE(payload.coords[i] || 0, offset)
    offset += 4
  }
  for (let i = 0; i < count; i++) {
    out.writeFloatLE(payload.pops[i] || 0, offset)
    offset += 4
  }
  for (let i = 0; i < count; i++) {
    out.writeFloatLE(payload.growth[i] || 0, offset)
    offset += 4
  }
  for (let i = 0; i < count; i++) {
    let sid = payload.capital_state_ids ? payload.capital_state_ids[i] : null
    out.writeInt32LE((sid !== null && sid !== undefined && Number.isFinite(Number(sid))) ? Number(sid) : -1, offset)
    offset += 4
  }
  for (let i = 0; i < count; i++) {
    out.writeUInt16LE(country_ids[i], offset)
    offset += 2
  }
  Buffer.from(region_ids.buffer, region_ids.byteOffset, region_ids.byteLength).copy(out, offset)
  offset += count
  for (let i = 0; i < count; i++) {
    out[offset++] = payload.capitals && payload.capitals[i] ? 1 : 0
  }
  string_tail_buf.copy(out, offset)

  //Return statement
  return out
}
