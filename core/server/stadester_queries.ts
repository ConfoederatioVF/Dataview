import { AtlasBordersService, registerAtlasCacheClearer } from './AtlasBordersService.ts'
import { getPrimaryCityName, isBuggedCityName } from '../framework/stadester/city_name_framework.ts'
import {
  getCityActiveCapitalRecord,
  getMaxTemporalInterpolationGap,
  normalizeCapitalNameStem,
  normalizePrimaryCityKey,
} from '../framework/stadester/city_metadata_framework.ts'
import {
  shouldReplaceSharedCapital,
} from '../framework/stadester/stadester_border_context.ts'
import {
  getBuggedCitiesSet,
  isCityInsideStateBBox,
  type CityIndexEntry,
  type CityRenderPoint,
  type CompactCitiesPayload,
  type StadesterQueryOptions,
} from './stadester_types.ts'
import {
  getStateById,
  isStateAcapital,
  resolveCityNameAtYear,
} from './stadester_metadata.ts'
import {
  getBinaryDatasetStore,
  getBinaryDatasetStoreAsync,
  getNearbyCityKeys,
  loadDataset,
} from './stadester_loader.ts'
import { getHotBinaryStoreSync, registerBinaryStoreSwapListener } from './stadester_compiler.ts'
import {
  buildCompactPayloadFromCities,
  getBinaryAuthoritativeCapitalsAtYear,
  queryBinaryCitiesAtYear,
  streamBinaryCitiesAtYear,
} from './stadester_binary_queries.ts'
import {
  getStadesterModernMaxYear,
  normalizeStadesterCalendarYear,
  type BinaryDatasetStore,
} from './stadester_binary_format.ts'
import { queryStadwir3Buffer, streamStadwir3AtYear } from './stadester_wire_v3.ts'
import { clearYearSpatialSnapshots } from './stadester_year_snapshot.ts'
import { getDefaultStadesterDatasetId } from './stadester_config_loader.ts'

export let _cache_authoritative_capitals_by_year = new Map<string, Map<string, { area?: number; color: string; name?: string; state_id?: number | string }>>()
export let _cache_cities_at_year = new Map<string, CityRenderPoint[]>()
export let _cache_compact_cities = new Map<string, CompactCitiesPayload>()


/**
 * Evicts cached query responses for a specific dataset stem, or all datasets when omitted.
 *
 * @param {string} [arg0_dataset_stem]
 *
 * @returns {void}
 */
export function clearStadesterQueryCaches (arg0_dataset_stem?: string): void {
  //Convert from parameters
  let dataset_stem = (arg0_dataset_stem) ? arg0_dataset_stem : ''

  //Function body
  clearYearSpatialSnapshots()
  if (!dataset_stem) {
    _cache_authoritative_capitals_by_year.clear()
    _cache_cities_at_year.clear()
    _cache_compact_cities.clear()
    return
  }

  let clean_stem = dataset_stem.endsWith('.json') ? dataset_stem.slice(0, -5) : dataset_stem
  let prefix = `${clean_stem}:`
  let prefix_json = `${clean_stem}.json:`

  for (let key of _cache_authoritative_capitals_by_year.keys()) {
    if (key.startsWith(prefix) || key.startsWith(prefix_json))
      _cache_authoritative_capitals_by_year.delete(key)
  }
  for (let key of _cache_cities_at_year.keys()) {
    if (key.startsWith(prefix) || key.startsWith(prefix_json))
      _cache_cities_at_year.delete(key)
  }
  for (let key of _cache_compact_cities.keys()) {
    if (key.startsWith(prefix) || key.startsWith(prefix_json))
      _cache_compact_cities.delete(key)
  }
}

registerBinaryStoreSwapListener((arg0_dataset_stem) => {
  clearStadesterQueryCaches(arg0_dataset_stem)
})
registerAtlasCacheClearer(() => {
  clearStadesterQueryCaches()
})

/**
 * Binary-searches sorted ascending years for the first index whose value is >= target_year.
 *
 * @param {number[]} arg0_sorted_years
 * @param {number} arg1_target_year
 *
 * @returns {number}
 */
export function findLowerBoundIndex (arg0_sorted_years: number[], arg1_target_year: number): number {
  //Convert from parameters
  let sorted_years = arg0_sorted_years
  let target_year = arg1_target_year

  //Declare local instance variables
  let hi = sorted_years.length
  let lo = 0

  //Function body
  for (let i = 0; i < 32 && lo < hi; i++) {
    let mid = (lo + hi) >> 1
    if (sorted_years[mid] < target_year) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }

  //Return statement
  return lo
}


/**
 * Computes continuous compound annual growth rate around target_year,
 * suppressing single-step annual source splice discontinuities (e.g. 2024->2025 projection scalars).
 *
 * @param {Record<string, number> | undefined} arg0_population
 * @param {number[]} arg1_pop_years
 * @param {number} arg2_target_year
 *
 * @returns {number}
 */
export function computeCityAnnualGrowthRate (
  arg0_population: Record<string, number> | undefined,
  arg1_pop_years: number[],
  arg2_target_year: number
): number {
  //Convert from parameters
  let pop_years = arg1_pop_years
  let population = arg0_population
  let target_year = arg2_target_year

  //Declare local instance variables
  let idx: number
  let max_gap: number
  let median_rate: number
  let n = pop_years ? pop_years.length : 0
  let p0: number
  let p1: number
  let prev_rate: number
  let raw_rate: number
  let window_rates: number[] = []
  let y0: number
  let y1: number

  //Guard clauses
  if (!population || n < 2)
    return 0

  //Function body
  if (target_year <= pop_years[0]) {
    idx = 1
  } else if (target_year >= pop_years[n - 1]) {
    idx = n - 1
  } else {
    idx = Math.max(1, findLowerBoundIndex(pop_years, target_year))
    if (idx >= n)
      idx = n - 1
  }

  y0 = pop_years[idx - 1]
  y1 = pop_years[idx]
  p0 = population[String(y0)] || 0
  p1 = population[String(y1)] || 0
  max_gap = getMaxTemporalProximityGap(y0, y1)

  if (p0 < 0.01 || p1 < 0.01 || y1 <= y0 || (y1 - y0) > max_gap)
    return 0

  raw_rate = Math.pow(p1/p0, 1/(y1 - y0)) - 1

  if ((y1 - y0) <= 2) {
    let end_k = Math.min(n - 1, idx + 1)
    let start_k = Math.max(1, idx - 2)

    for (let i = start_k; i <= end_k; i++) {
      let wy0 = pop_years[i - 1]
      let wy1 = pop_years[i]
      let wp0 = population[String(wy0)] || 0
      let wp1 = population[String(wy1)] || 0

      if ((wy1 - wy0) <= 2 && wp0 >= 0.01 && wp1 >= 0.01)
        window_rates.push(Math.pow(wp1/wp0, 1/(wy1 - wy0)) - 1)
    }

    if (window_rates.length >= 3) {
      window_rates.sort((arg0_a, arg0_b) => arg0_a - arg0_b)
      let mid = window_rates.length >> 1
      median_rate = (window_rates.length%2 === 1)
        ? window_rates[mid]
        : 0.5*(window_rates[mid - 1] + window_rates[mid])

      if (Math.abs(raw_rate - median_rate) > 0.015)
        return median_rate
    } else if (idx === n - 1 && idx >= 2 && (y0 - pop_years[idx - 2]) <= 2) {
      let p_prev2 = population[String(pop_years[idx - 2])] || 0
      if (p_prev2 >= 0.01) {
        prev_rate = Math.pow(p0/p_prev2, 1/(y0 - pop_years[idx - 2])) - 1
        if (Math.abs(raw_rate - prev_rate) > 0.015)
          return prev_rate
      }
    }
  }

  //Return statement
  return raw_rate
}

/**
 * Returns the HYDE benchmark step interval (in years) at a given historical year.
 *
 * @param {number} arg0_year
 *
 * @returns {number}
 */
export function getHydeIntervalAtYear (arg0_year: number): number {
  //Convert from parameters
  let year = Number(arg0_year)

  //Guard clauses
  if (!Number.isFinite(year))
    return 200

  //Function body
  if (year < 0)
    return 1000
  if (year < 1700)
    return 100
  if (year < 1950)
    return 10

  //Return statement
  return 10
}

/**
 * Returns the maximum allowed temporal proximity gap between two strictly positive anchor years.
 *
 * @param {number} arg0_y0
 * @param {number} [arg1_y1]
 *
 * @returns {number}
 */
export function getMaxTemporalProximityGap (arg0_y0: number, arg1_y1?: number): number {
  //Return statement
  return getMaxTemporalInterpolationGap(arg0_y0, arg1_y1)
}

/**
 * Resolves and caches authoritative border capitals mapped to their best/closest contemporaneous cities.
 *
 * @param {string} [arg0_dataset_name='stadester_2.0']
 * @param {number} [arg1_year=1950]
 * @param {number} [arg2_month=1]
 * @param {number} [arg3_day=1]
 * @param {string} [arg4_border_dataset='defacto_borders']
 *
 * @returns {Map<string, { area?: number; color: string; name?: string; state_id?: number | string }>}
 */
export function getAuthoritativeCapitalsAtYear (
  arg0_dataset_name?: string,
  arg1_year?: number,
  arg2_month?: number,
  arg3_day?: number,
  arg4_border_dataset?: string
): Map<string, { area?: number; color: string; name?: string; state_id?: number | string }> {
  //Convert from parameters
  let border_dataset = (arg4_border_dataset) ? arg4_border_dataset : 'defacto_borders'
  let dataset_name = (arg0_dataset_name) ? arg0_dataset_name : getDefaultStadesterDatasetId()
  let day = arg3_day !== undefined ? arg3_day : 1
  let month = arg2_month !== undefined ? arg2_month : 1
  let year = arg1_year !== undefined ? Math.floor(arg1_year) : 1950

  //Declare local instance variables
  let binary_store = getBinaryDatasetStore(dataset_name)
  let borders: any
  let cache_key = `${dataset_name}:${year}:${month}:${day}:${border_dataset}`
  let capitals_by_city = new Map<string, { area?: number; color: string; name?: string; state_id?: number | string }>()
  let indexed: Record<string, CityIndexEntry>

  //Guard clauses
  if (_cache_authoritative_capitals_by_year.has(cache_key))
    return _cache_authoritative_capitals_by_year.get(cache_key)!

  if (binary_store) {
    capitals_by_city = getBinaryAuthoritativeCapitalsAtYear(binary_store, year, month, day, border_dataset)
    if (_cache_authoritative_capitals_by_year.size >= 512) {
      let oldest_cap_key = _cache_authoritative_capitals_by_year.keys().next().value
      if (oldest_cap_key !== undefined)
        _cache_authoritative_capitals_by_year.delete(oldest_cap_key)
    }
    if (_cache_authoritative_capitals_by_year.size >= 512) {
    let oldest_cap_key = _cache_authoritative_capitals_by_year.keys().next().value
    if (oldest_cap_key !== undefined)
      _cache_authoritative_capitals_by_year.delete(oldest_cap_key)
  }
  _cache_authoritative_capitals_by_year.set(cache_key, capitals_by_city)
    return capitals_by_city
  }

  indexed = loadDataset(dataset_name)

  //Function body
  try {
    borders = AtlasBordersService.getBordersAtYear(year, { dataset: border_dataset, day, month })
    if ((!borders || !borders.features || borders.features.length === 0) && (border_dataset === 'defacto_borders' || border_dataset === 'detailed_borders'))
      borders = AtlasBordersService.getBordersAtYear(year, { dataset: 'dejure_borders', day, month })

    if (borders && borders.features) {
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

        let candidate_keys = getNearbyCityKeys(dataset_name, cap_lat, cap_lon, 0.20)
        if (p.capkey && !candidate_keys.includes(p.capkey) && indexed[p.capkey])
          candidate_keys.push(p.capkey)

        let best_city: CityIndexEntry | null = null
        let best_score = -1

        for (let x = 0; x < candidate_keys.length; x++) {
          let c = indexed[candidate_keys[x]]
          if (!c || !c.coords)
            continue

          let is_alive = (year >= (c.min_year ?? -99999) && year <= (c.max_year ?? 99999)) ||
            (c.max_year !== undefined && c.max_year >= 2015 && year >= 2015)
          if (!is_alive)
            continue

          if (year < 1975 && c.key.startsWith('ghsl-'))
            continue

          let c_lat = c.coords[0]
          let c_lon = c.coords[1]
          let dist = Math.hypot(c_lon - cap_lon, c_lat - cap_lat)
          if (dist > 0.20)
            continue

          if (feat.bbox) {
            let span = Math.max(Math.abs(feat.bbox[2] - feat.bbox[0]), Math.abs(feat.bbox[3] - feat.bbox[1]))
            let pad = span < 1.5 ? Math.min(1.0, Math.max(0.5, span*1.5)) : 1.0
            if (c_lon < feat.bbox[0] - pad || c_lon > feat.bbox[2] + pad || c_lat < feat.bbox[1] - pad || c_lat > feat.bbox[3] + pad)
              continue
          }

          let score = 0
          let c_prim_key = normalizePrimaryCityKey(c.key || '')
          let p_prim_key = p.capkey ? normalizePrimaryCityKey(p.capkey) : ''
          let is_key_match = Boolean(
            p.capkey &&
            (c.key === p.capkey || c.id === p.capkey || (c_prim_key && p_prim_key && c_prim_key === p_prim_key))
          )
          let is_state_match = Boolean(
            p.state_id !== undefined &&
            c.capital_records?.some((arg0_rec) => String(arg0_rec.state_id) === String(p.state_id))
          )
          if (is_key_match)
            score += 200000

          let c_name_lower = (c.name || '').toLowerCase().trim()
          let c_name_nfd = c_name_lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
          let cap_name_lower = (p.capname || '').toLowerCase().trim()
          let cap_name_nfd = cap_name_lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
          let cap_stem = normalizeCapitalNameStem(p.capname || '')

          let is_name_match = false
          if (cap_name_lower) {
            let clean_c_name = c_name_nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').split(';')[0].trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/\bsaint\b/g, 'st').replace(/\./g, '')
            let clean_cap_name = cap_name_nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').split(';')[0].trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/\bsaint\b/g, 'st').replace(/\./g, '')
            let c_stem = normalizeCapitalNameStem(c.name || '')
            let key_base_raw = String(c.key || '').replace(/^(stadester|ghsl|oxford)-/i, '').split('-')[0].replace(/\(.*?\)/g, '').trim()
            let key_base_name = key_base_raw.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            let key_base_stem = normalizeCapitalNameStem(key_base_raw)
            if (
              c_name_lower === cap_name_lower ||
              c_name_nfd === cap_name_nfd ||
              clean_c_name === clean_cap_name ||
              (c_stem.length >= 3 && c_stem === cap_stem) ||
              (key_base_name && key_base_name === clean_cap_name) ||
              (key_base_stem.length >= 3 && key_base_stem === cap_stem)
            ) {
              is_name_match = true
            } else {
              let alias_pool: string[] = []
              if (Array.isArray(c.other_names)) {
                alias_pool.push(...c.other_names)
              } else if (typeof c.other_names === 'string') {
                alias_pool.push(c.other_names)
              }
              if (Array.isArray(c.historical_names)) {
                for (let h = 0; h < c.historical_names.length; h++)
                  alias_pool.push(c.historical_names[h].name)
              }
              is_name_match = alias_pool.some((arg0_on: string) => {
                let on_clean = String(arg0_on || '').replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').trim().toLowerCase()
                let on_nfd = on_clean.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
                let on_stem = normalizeCapitalNameStem(arg0_on || '')
                return (
                  on_clean === cap_name_lower ||
                  on_nfd === cap_name_nfd ||
                  (cap_stem.length >= 3 && on_stem === cap_stem)
                )
              })
            }
          }

          let c_country_l = (c.country || '').toLowerCase().trim()
          let p_name_l = (p.name || '').toLowerCase().trim()
          let is_ghsl_country_coord = Boolean(
            p.capkey?.startsWith('ghsl-') &&
            dist <= 0.12 &&
            c_country_l &&
            p_name_l &&
            (p_name_l.includes(c_country_l) || c_country_l.includes(p_name_l))
          )
          let is_exact_coord_match = dist <= 0.01 || is_ghsl_country_coord || (is_state_match && dist <= 0.20)
          if (!is_key_match && !is_name_match && !is_exact_coord_match)
            continue

          if (is_name_match)
            score += 100000
          if (is_state_match)
            score += 50000
          if (year < 1975 && c.key.startsWith('stadester-'))
            score += 25000
          if (year >= 1975 && c.key.startsWith('ghsl-'))
            score += 25000
          if (c.years && c.years.length > 0 && year >= c.years[0] && year <= c.years[c.years.length - 1])
            score += 15000
          if (c.capital_records && c.capital_records.length > 0)
            score += 10000
          if (c.key && !c.key.includes('agglomeration'))
            score += 5000
          score += Math.max(0, Math.round((0.25 - dist) * 5000))
          score += Math.min(1000, Math.round((c.max_pop || 0) / 1000))

          if (score > best_score) {
            best_score = score
            best_city = c
          }
        }

        if (best_city) {
          let cap_color_val = p.polygonFill || p.symbol?.polygonFill || p.fill_color || p.fillColor || p.color || (p.state_id ? getStateById(p.state_id)?.fill_color : null) || '#FFDC00'
          let feat_area = p.area !== undefined ? Number(p.area) : 0
          if (!feat_area && feat.bbox)
            feat_area = Math.max(0, (feat.bbox[2] - feat.bbox[0])*(feat.bbox[3] - feat.bbox[1]))

          let cap_entry = {
            area: feat_area,
            color: cap_color_val,
            name: p.name,
            state_id: p.state_id || p.gwcode,
          }

          let existing_entry = capitals_by_city.get(best_city.key)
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
            best_city.country
          )

          if (should_set) {
            capitals_by_city.set(best_city.key, cap_entry)
            if (best_city.id && String(best_city.id) !== best_city.key)
              capitals_by_city.set(String(best_city.id), cap_entry)
          }
        }
      }
    }
  } catch (arg0_err) {
    console.error('[StadesterQueries] Error resolving border capitals by coordinate:', arg0_err)
  }

  if (_cache_authoritative_capitals_by_year.size >= 512) {
    let oldest_cap_key = _cache_authoritative_capitals_by_year.keys().next().value
    if (oldest_cap_key !== undefined)
      _cache_authoritative_capitals_by_year.delete(oldest_cap_key)
  }
  _cache_authoritative_capitals_by_year.set(cache_key, capitals_by_city)

  //Return statement
  return capitals_by_city
}


/**
 * Retrieves active cities interpolated at a specific historical year.
 *
 * @param {string} [arg0_dataset_name='stadester_2.0']
 * @param {number} [arg1_year=1950]
 * @param {StadesterQueryOptions} [arg2_options]
 *
 * @returns {CityRenderPoint[]}
 */
export function getCitiesAtYear (
  arg0_dataset_name?: string,
  arg1_year?: number,
  arg2_options?: StadesterQueryOptions
): CityRenderPoint[] {
  //Convert from parameters
  let dataset_name = (arg0_dataset_name) ? arg0_dataset_name : getDefaultStadesterDatasetId()
  let options = (arg2_options) ? arg2_options : {}
  let target_year = arg1_year !== undefined ? arg1_year : 1950

  //Declare local instance variables
  let active_state_ids: Set<number>
  let all_city_keys: string[]
  let binary_store = getBinaryDatasetStore(dataset_name)
  let bugged_set: Set<string>
  let cache_key = `${dataset_name}:${options.dataset || 'defacto_borders'}:${target_year}:${options.month !== undefined ? options.month : 1}:${options.day !== undefined ? options.day : 1}:${options.min_pop !== undefined ? Math.max(0.01, options.min_pop) : 0.01}:${options.max_cities !== undefined ? options.max_cities : 4000}:${options.bbox ? options.bbox.join(',') : ''}:${options.preserve_capitals !== false}:${Boolean(options.include_other_names)}`
  let cshapes_capitals_by_city_key = new Map<string, { area?: number; city_idx?: number; color?: string; name?: string; state_id?: number | string }>()
  let indexed: Record<string, CityIndexEntry>
  let max_cities = options.max_cities !== undefined ? options.max_cities : 4000
  let min_pop = options.min_pop !== undefined ? Math.max(0.01, options.min_pop) : 0.01
  let modern_max_year = getStadesterModernMaxYear()
  let result_cities: CityRenderPoint[] = []
  let target_cal_year = Math.floor(target_year)

  //Guard clauses
  if (_cache_cities_at_year.has(cache_key))
    return _cache_cities_at_year.get(cache_key)!

  if (binary_store) {
    if (binary_store.count === 0)
      return []

    cshapes_capitals_by_city_key = getAuthoritativeCapitalsAtYear(
      dataset_name,
      target_year,
      options.month,
      options.day,
      options.dataset || 'defacto_borders'
    )
    result_cities = queryBinaryCitiesAtYear(binary_store, dataset_name, target_year, options, cshapes_capitals_by_city_key)

    if (_cache_cities_at_year.size >= 100) {
      let oldest_key = _cache_cities_at_year.keys().next().value
      if (oldest_key !== undefined)
        _cache_cities_at_year.delete(oldest_key)
    }
    _cache_cities_at_year.set(cache_key, result_cities)

    //Return statement
    return result_cities
  }

  indexed = loadDataset(dataset_name)
  if (!indexed || Object.keys(indexed).length === 0)
    return []

  //Function body
  let active_state_colors = AtlasBordersService.getActiveStateColorsAtDate(
    Math.floor(target_year),
    options.month,
    options.day,
    options.dataset || 'defacto_borders'
  )
  active_state_ids = options.active_state_ids || AtlasBordersService.getActiveStateIdsAtDate(
    Math.floor(target_year),
    options.month,
    options.day
  )
  bugged_set = getBuggedCitiesSet()
  all_city_keys = Object.keys(indexed)

  //Pre-resolve authoritative border capitals by coordinate proximity across all eras
  cshapes_capitals_by_city_key = getAuthoritativeCapitalsAtYear(
    dataset_name,
    target_year,
    options.month,
    options.day,
    options.dataset || 'defacto_borders'
  )

  for (let i = 0; i < all_city_keys.length; i++) {
    let city = indexed[all_city_keys[i]]
    let pop_years = city.years

    if (pop_years.length === 0 || !city.coords)
      continue

    if (isBuggedCityName(city.name, bugged_set) || (city.key && isBuggedCityName(city.key, bugged_set)))
      continue

    if (options.bbox) {
      let b = options.bbox
      let c_lat = city.coords[0]
      let c_lon = city.coords[1]
      if (b[0] <= b[2]) {
        if (c_lon < b[0] || c_lon > b[2] || c_lat < b[1] || c_lat > b[3])
          continue
      } else {
        if ((c_lon < b[0] && c_lon > b[2]) || c_lat < b[1] || c_lat > b[3])
          continue
      }
    }

    let start_yr = city.min_year
    let end_yr = city.max_year

    //Allow cities alive at target_year (with 1975+ extension for modern metropolitan entries)
    let is_in_range = (target_year >= start_yr && target_year <= end_yr) ||
      (end_yr >= 2015 && target_cal_year >= 2015 && target_cal_year <= modern_max_year) ||
      cshapes_capitals_by_city_key.has(city.key)

    if (!is_in_range)
      continue

    let pop = 0
    let prev_yr = pop_years[0]
    let next_yr = pop_years[pop_years.length - 1]
    let growth_rate = 0

    //Interpolate population
    if (city.population && city.population[String(target_year)] !== undefined) {
      pop = city.population[String(target_year)]
    } else if (target_year <= start_yr) {
      pop = city.population ? (city.population[String(start_yr)] || 0) : 0
    } else if (target_year >= end_yr) {
      pop = city.population ? (city.population[String(end_yr)] || 0) : 0
    } else {
      let pop_idx = Math.max(1, findLowerBoundIndex(pop_years, target_year))
      if (pop_idx >= pop_years.length)
        pop_idx = pop_years.length - 1
      prev_yr = pop_years[pop_idx - 1]
      next_yr = pop_years[pop_idx]

      let p0 = city.population ? (city.population[String(prev_yr)] || 0) : 0
      let p1 = city.population ? (city.population[String(next_yr)] || 0) : 0
      let max_gap = getMaxTemporalProximityGap(prev_yr, next_yr)

      if ((next_yr - prev_yr) > max_gap && target_year > prev_yr && target_year < next_yr) {
        pop = 0
      } else if (p0 >= 0.01 && p1 >= 0.01 && next_yr > prev_yr) {
        let t = (target_year - prev_yr)/(next_yr - prev_yr)
        let log_val = Math.log10(p0) + t*(Math.log10(p1) - Math.log10(p0))
        let calc_pop = Math.pow(10, log_val)
        pop = calc_pop >= 1 ? Math.round(calc_pop) : Math.round(calc_pop * 1000) / 1000
      } else if (p0 < 0.01) {
        pop = 0
      } else if (p1 < 0.01 && next_yr > prev_yr) {
        let decay_pop = p0*(1 - (target_year - prev_yr)/(next_yr - prev_yr))
        pop = decay_pop >= 1 ? Math.round(decay_pop) : (decay_pop >= 0.01 ? Math.round(decay_pop*1000)/1000 : 0)
      } else {
        pop = 0
      }
    }

    //Calculate continuous annual growth rate around target_year (despiking single-step annual splice jumps)
    growth_rate = computeCityAnnualGrowthRate(city.population, pop_years, target_year)

    if (pop < 0.01) {
      if (cshapes_capitals_by_city_key.has(city.key)) {
        pop = city.population ? (city.population[String(start_yr)] || 1000) : 1000
      } else {
        continue
      }
    }

    //Resolve area and density at target year if available
    let area_val: number | undefined = undefined
    let density_val: number | undefined = undefined

    if (city.area) {
      if (city.area[String(target_year)] !== undefined) {
        area_val = city.area[String(target_year)]
      } else {
        let area_keys = Object.keys(city.area).map(Number).sort((arg0_a, arg0_b) => arg0_a - arg0_b)
        for (let y = area_keys.length - 1; y >= 0; y--) {
          if (area_keys[y] <= target_year) {
            area_val = city.area[String(area_keys[y])]
            break
          }
        }
        if (area_val === undefined && area_keys.length > 0)
          area_val = city.area[String(area_keys[0])]
      }
    }

    if (city.density) {
      if (city.density[String(target_year)] !== undefined) {
        density_val = city.density[String(target_year)]
      } else {
        let density_keys = Object.keys(city.density).map(Number).sort((arg0_a, arg0_b) => arg0_a - arg0_b)
        for (let z = density_keys.length - 1; z >= 0; z--) {
          if (density_keys[z] <= target_year) {
            density_val = city.density[String(density_keys[z])]
            break
          }
        }
        if (density_val === undefined && density_keys.length > 0)
          density_val = city.density[String(density_keys[0])]
      }
    }

    let cap_rec = getCityActiveCapitalRecord(city, target_year, (arg0_sid, arg0_y_frac) => {
      let sid_num = Number(arg0_sid)
      let state = getStateById(arg0_sid)
      if (!state)
        return false
      if (isStateAcapital(arg0_sid))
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
      if (!isCityInsideStateBBox(city, state, 0.75))
        return false
      return true
    })

    let cs_cap = cshapes_capitals_by_city_key.get(city.key)
    let cap_state = cap_rec?.state_id ? getStateById(cap_rec.state_id) : null
    let is_capital_val = Boolean(cs_cap || (cap_rec && cap_state))

    //Protect active capitals from population threshold culling
    if (!is_capital_val && pop < min_pop)
      continue

    let cap_color_val = (cs_cap?.color && cs_cap.color !== '#FFDC00')
      ? cs_cap.color
      : (cap_state?.fill_color || cs_cap?.color || null)
    let cap_state_id = cs_cap?.state_id || cap_rec?.state_id || undefined
    let polity_name = cs_cap?.name || cap_state?.name || undefined

    //Resolve conflicting capital polities in favour of larger country / country-matching polity
    if (cs_cap && cap_state && String(cs_cap.state_id) !== String(cap_rec?.state_id)) {
      let cs_state = cs_cap.state_id !== undefined ? getStateById(cs_cap.state_id) : null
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
          state_id: cap_rec?.state_id ?? undefined,
        },
        city.country
      )
      if (prefer_state) {
        cap_color_val = cap_state.fill_color || cap_color_val
        cap_state_id = cap_rec?.state_id ?? undefined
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

    let resolved_date = (options.month !== undefined || options.day !== undefined)
      ? `${Math.floor(target_year)}.${options.month || 1}.${options.day || 1}`
      : target_year
    let resolved_name = resolveCityNameAtYear(city, resolved_date)

    result_cities.push({
      area: area_val,
      capital_color: cap_color_val || undefined,
      capital_state_id: cap_state_id,
      capital_state_name: polity_name,
      capitalOf: polity_name,
      colour: city.colour,
      coords: city.coords,
      country: city.country,
      density: density_val,
      growthRate: growth_rate,
      historical_names: city.historical_names,
      id: city.id,
      is_capital: is_capital_val,
      isCapital: is_capital_val,
      key: city.key,
      metadata_name: city.metadata_name,
      name: resolved_name,
      other_names: city.other_names,
      population: pop,
      region: city.region,
    })
  }

  //Sort descending by population
  result_cities.sort((arg0_a, arg0_b) => arg0_b.population - arg0_a.population)

  //Apply max_cities limit, but ensure active capitals are always preserved (unless preserve_capitals is false)
  if (max_cities > 0 && max_cities < result_cities.length) {
    if (options.preserve_capitals !== false) {
      let top_cities = result_cities.slice(0, max_cities)
      let capitals_outside_slice = result_cities.slice(max_cities).filter((c) => c.isCapital)
      if (capitals_outside_slice.length > 0) {
        let non_capitals: CityRenderPoint[] = []
        let preserved_list: CityRenderPoint[] = []
        for (let i = 0; i < top_cities.length; i++) {
          if (top_cities[i].isCapital) {
            preserved_list.push(top_cities[i])
          } else {
            non_capitals.push(top_cities[i])
          }
        }
        let slots_for_non_capitals = Math.max(0, max_cities - preserved_list.length - capitals_outside_slice.length)
        result_cities = [...preserved_list, ...capitals_outside_slice, ...non_capitals.slice(0, slots_for_non_capitals)]
        result_cities.sort((arg0_a, arg0_b) => arg0_b.population - arg0_a.population)
      } else {
        result_cities = top_cities
      }
    } else {
      result_cities = result_cities.slice(0, max_cities)
    }
  }

  if (_cache_cities_at_year.size >= 100) {
    let oldest_key = _cache_cities_at_year.keys().next().value
    if (oldest_key !== undefined)
      _cache_cities_at_year.delete(oldest_key)
  }
  _cache_cities_at_year.set(cache_key, result_cities)

  //Return statement
  return result_cities
}


/**
 * Returns top N largest cities at a specific year for chart visualisations.
 *
 * @param {string} [arg0_dataset_name='stadester_2.0']
 * @param {number} [arg1_year=1950]
 * @param {number} [arg2_limit=20]
 * @param {{ day?: number; month?: number }} [arg3_options]
 *
 * @returns {CityRenderPoint[]}
 */
export function getLargestCitiesAtYear (
  arg0_dataset_name?: string,
  arg1_year?: number,
  arg2_limit?: number,
  arg3_options?: { day?: number; month?: number }
): CityRenderPoint[] {
  //Convert from parameters
  let dataset_name = (arg0_dataset_name) ? arg0_dataset_name : getDefaultStadesterDatasetId()
  let limit = arg2_limit !== undefined ? Math.max(1, arg2_limit) : 20
  let options = (arg3_options) ? arg3_options : {}
  let year = normalizeStadesterCalendarYear(arg1_year !== undefined ? arg1_year : 1950, 1950)

  //Declare local instance variables
  let raw_cities: CityRenderPoint[]

  //Function body
  raw_cities = getCitiesAtYear(dataset_name, year, {
    day: options.day,
    max_cities: limit,
    min_pop: 0.01,
    month: options.month,
    preserve_capitals: false,
  })
  raw_cities.sort((arg0_a, arg0_b) => arg0_b.population - arg0_a.population)
  raw_cities = raw_cities.slice(0, limit)

  for (let i = 0; i < raw_cities.length; i++) {
    raw_cities[i].name = getPrimaryCityName(raw_cities[i].name, raw_cities[i].population)
  }

  //Return statement
  return raw_cities
}


/**
 * Returns compact columnar arrays for fast transfer and minimal JSON serialization overhead.
 *
 * @param {string} [arg0_dataset_name='stadester_2.0']
 * @param {number} [arg1_year=1950]
 * @param {StadesterQueryOptions} [arg2_options]
 *
 * @returns {CompactCitiesPayload}
 */
export function getCompactCitiesAtYear (
  arg0_dataset_name?: string,
  arg1_year?: number,
  arg2_options?: StadesterQueryOptions
): CompactCitiesPayload {
  //Convert from parameters
  let dataset_name = (arg0_dataset_name) ? arg0_dataset_name : getDefaultStadesterDatasetId()
  let options = (arg2_options) ? arg2_options : {}
  let year = arg1_year !== undefined ? arg1_year : 1950

  //Declare local instance variables
  let cache_key = `${dataset_name}:${options.dataset || 'defacto_borders'}:${year}:${options.month !== undefined ? options.month : 1}:${options.day !== undefined ? options.day : 1}:${options.min_pop !== undefined ? Math.max(0.01, options.min_pop) : 0.01}:${options.max_cities !== undefined ? options.max_cities : 4000}:${options.bbox ? options.bbox.join(',') : ''}:${options.preserve_capitals !== false}:${Boolean(options.include_other_names)}`
  let cities: CityRenderPoint[]
  let payload: CompactCitiesPayload

  //Guard clauses
  if (_cache_compact_cities.has(cache_key))
    return _cache_compact_cities.get(cache_key)!

  //Function body
  cities = getCitiesAtYear(dataset_name, year, options)
  payload = buildCompactPayloadFromCities(cities, Boolean(options.include_other_names))

  if (_cache_compact_cities.size >= 100) {
    let oldest_key = _cache_compact_cities.keys().next().value
    if (oldest_key !== undefined)
      _cache_compact_cities.delete(oldest_key)
  }
  _cache_compact_cities.set(cache_key, payload)

  //Return statement
  return payload
}


/**
 * Progressively streams compact binary `STADWIRE` city chunks from the binary store
 * (active capitals and largest settlements first), falling back to a single chunk for legacy JSON stores.
 *
 * @param {string} arg0_dataset_name
 * @param {number} arg1_year
 * @param {StadesterQueryOptions} arg2_options
 * @param {number} arg3_initial_chunk_size
 * @param {number} arg4_chunk_size
 * @param {(arg0_wire_buf: Buffer, arg1_chunk_idx: number) => void} arg5_on_chunk
 * @param {() => boolean} [arg6_should_abort]
 *
 * @returns {Promise<number>} Total cities streamed
 */
export async function streamCompactBinaryCitiesAtYear (
  arg0_dataset_name: string | undefined,
  arg1_year: number,
  arg2_options: StadesterQueryOptions,
  arg3_initial_chunk_size: number,
  arg4_chunk_size: number,
  arg5_on_chunk: (arg0_wire_buf: Buffer, arg1_chunk_idx: number) => void,
  arg6_should_abort?: () => boolean
): Promise<number> {
  //Convert from parameters
  let chunk_size = arg4_chunk_size
  let dataset_name = (arg0_dataset_name) ? arg0_dataset_name : getDefaultStadesterDatasetId()
  let initial_chunk_size = arg3_initial_chunk_size
  let on_chunk = arg5_on_chunk
  let options = (arg2_options) ? arg2_options : {}
  let should_abort = arg6_should_abort
  let target_year = arg1_year

  //Declare local instance variables
  let load_res = await getBinaryDatasetStoreAsync(dataset_name)
  let binary_store = load_res.store

  //Guard clauses
  if (should_abort && should_abort())
    return 0

  //Function body
  if (binary_store && binary_store.count > 0) {
    let auth_capitals = getAuthoritativeCapitalsAtYear(
      dataset_name,
      target_year,
      options.month,
      options.day,
      options.dataset || 'defacto_borders'
    )
    return await streamBinaryCitiesAtYear(
      binary_store,
      dataset_name,
      target_year,
      options,
      auth_capitals,
      initial_chunk_size,
      chunk_size,
      on_chunk,
      should_abort
    )
  }

  let compact_payload = getCompactCitiesAtYear(dataset_name, target_year, options)
  let cities_count = compact_payload.count || compact_payload.keys.length
  if (should_abort && should_abort())
    return 0

  let cities = getCitiesAtYear(dataset_name, target_year, options)
  let cursor = 0
  let chunk_idx = 0
  let first_end = Math.min(cities.length, Math.max(100, initial_chunk_size))
  let first_payload = buildCompactPayloadFromCities(cities.slice(0, first_end))
  let { packBinaryCitiesResponse } = await import('./stadester_binary_queries.ts')
  on_chunk(packBinaryCitiesResponse(first_payload), chunk_idx++)
  cursor = first_end

  while (cursor < cities.length) {
    await new Promise<void>((arg0_resolve) => setImmediate(arg0_resolve))
    if (should_abort && should_abort())
      return cursor
    let end = Math.min(cities.length, cursor + Math.max(200, chunk_size))
    let batch_payload = buildCompactPayloadFromCities(cities.slice(cursor, end))
    on_chunk(packBinaryCitiesResponse(batch_payload), chunk_idx++)
    cursor = end
  }

  //Return statement
  return cities_count
}


/**
 * Synchronously encodes a single `STADWIR3` binary city Buffer directly from an already-hot `BinaryDatasetStore`.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {string} arg1_dataset_name
 * @param {number} arg2_year
 * @param {StadesterQueryOptions} arg3_options
 *
 * @returns {Buffer}
 */
export function queryStadwir3Sync (
  arg0_store: BinaryDatasetStore,
  arg1_dataset_name: string,
  arg2_year: number,
  arg3_options: StadesterQueryOptions
): Buffer {
  //Convert from parameters
  let dataset_name = arg1_dataset_name
  void dataset_name
  let options = arg3_options
  let store = arg0_store
  let target_year = arg2_year

  //Declare local instance variables
  let auth_capitals = getBinaryAuthoritativeCapitalsAtYear(
    store,
    Math.floor(target_year),
    options.month !== undefined ? options.month : 1,
    options.day !== undefined ? options.day : 1,
    options.dataset || 'defacto_borders'
  )

  //Return statement
  return queryStadwir3Buffer(store, target_year, options, auth_capitals)
}


/**
 * Queries and directly packs a `STADWIR3` binary Buffer for a dataset/year/options,
 * falling back cleanly to `STADWIR2` on legacy uncompiled JSON datasets.
 *
 * @param {string | undefined} arg0_dataset_name
 * @param {number} arg1_year
 * @param {StadesterQueryOptions} arg2_options
 *
 * @returns {Promise<Buffer>}
 */
export async function queryStadwir3AtYear (
  arg0_dataset_name: string | undefined,
  arg1_year: number,
  arg2_options: StadesterQueryOptions
): Promise<Buffer> {
  //Convert from parameters
  let dataset_name = (arg0_dataset_name) ? arg0_dataset_name : getDefaultStadesterDatasetId()
  let options = (arg2_options) ? arg2_options : {}
  let target_year = arg1_year

  //Function body
  let hot = getHotBinaryStoreSync(dataset_name)
  let store = hot?.store || (await getBinaryDatasetStoreAsync(dataset_name)).store
  if (store && store.count > 0)
    return queryStadwir3Sync(store, dataset_name, target_year, options)

  let { packBinaryCitiesResponse } = await import('./stadester_binary_queries.ts')
  let compact_payload = getCompactCitiesAtYear(dataset_name, target_year, options)

  //Return statement
  return packBinaryCitiesResponse(compact_payload)
}


/**
 * Streams length-prefixed `STADWIR3` binary frames directly from a `BinaryDatasetStore`
 * (or legacy `STADWIR2` frames if the store is uncompiled), optionally returning the concatenated framed Buffer.
 *
 * @param {string | undefined} arg0_dataset_name
 * @param {number} arg1_year
 * @param {StadesterQueryOptions} arg2_options
 * @param {number} arg3_initial_chunk_size
 * @param {number} arg4_chunk_size
 * @param {(arg0_wire_buf: Buffer, arg1_chunk_idx: number) => void} arg5_on_chunk
 * @param {() => boolean} [arg6_should_abort]
 * @param {boolean} [arg7_collect_framed=false]
 *
 * @returns {Promise<{ framed_buf: Buffer | null; total_streamed: number }>}
 */
export async function streamCompactBinaryV3CitiesAtYear (
  arg0_dataset_name: string | undefined,
  arg1_year: number,
  arg2_options: StadesterQueryOptions,
  arg3_initial_chunk_size: number,
  arg4_chunk_size: number,
  arg5_on_chunk: (arg0_wire_buf: Buffer, arg1_chunk_idx: number) => void,
  arg6_should_abort?: () => boolean,
  arg7_collect_framed: boolean = false
): Promise<{ framed_buf: Buffer | null; total_streamed: number }> {
  //Convert from parameters
  let chunk_size = arg4_chunk_size
  let collect_framed = arg7_collect_framed
  let dataset_name = (arg0_dataset_name) ? arg0_dataset_name : getDefaultStadesterDatasetId()
  let initial_chunk_size = arg3_initial_chunk_size
  let on_chunk = arg5_on_chunk
  let options = (arg2_options) ? arg2_options : {}
  let should_abort = arg6_should_abort
  let target_year = arg1_year

  //Guard clauses
  if (should_abort && should_abort())
    return { framed_buf: null, total_streamed: 0 }

  //Function body
  let hot = getHotBinaryStoreSync(dataset_name)
  let store = hot?.store || (await getBinaryDatasetStoreAsync(dataset_name)).store
  if (should_abort && should_abort())
    return { framed_buf: null, total_streamed: 0 }

  if (store && store.count > 0) {
    let auth_capitals = getBinaryAuthoritativeCapitalsAtYear(
      store,
      Math.floor(target_year),
      options.month !== undefined ? options.month : 1,
      options.day !== undefined ? options.day : 1,
      options.dataset || 'defacto_borders'
    )
    return await streamStadwir3AtYear(
      store,
      target_year,
      options,
      auth_capitals,
      initial_chunk_size,
      chunk_size,
      on_chunk,
      should_abort,
      collect_framed
    )
  }

  let total_streamed = await streamCompactBinaryCitiesAtYear(
    dataset_name,
    target_year,
    options,
    initial_chunk_size,
    chunk_size,
    on_chunk,
    should_abort
  )

  //Return statement
  return { framed_buf: null, total_streamed }
}
