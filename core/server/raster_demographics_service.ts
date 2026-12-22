import fs from 'fs'
import { getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import { AtlasBordersService } from './AtlasBordersService.ts'
import { queryRasterCubeSpans } from './raster_cube_format.ts'
import {
  AGE_COHORTS,
  BAKED_DEMOGRAPHICS_PATH,
  BAKED_SECTORS_PATH,
  NATURAL_EARTH_PATH,
  SECTOR_KEYS,
  clearRasterCubeCaches,
  findClosestYear,
  getAvailableDemographicYears,
  getAvailableSectorYears,
  getDemographicSourceMaxMtimeAsync,
  getLayerYearSourceMtimeAsync,
  getOrBuildRasterCubeAsync,
  getSectorSourceMaxMtimeAsync,
} from './raster_cube_service.ts'
import {
  clearScanlineSpanCache,
  computeScanlineSpans,
  getCachedPackedScanlineSpans,
  hasCachedScanlineSpans,
  hashGeometry,
  type ScanlineSpan,
} from './raster_scanline.ts'

export type { ScanlineSpan }
export {
  computeScanlineSpans,
  findClosestYear,
  getAvailableDemographicYears,
  getAvailableSectorYears,
  getLayerYearSourceMtimeAsync,
}

export interface DemographicCohortResult {
  configSig?: string
  country: string
  dependencyRatio: number
  female: Record<string, number>
  lastModified?: number
  male: Record<string, number>
  oldAgeDependencyRatio?: number
  sexRatio: number
  totalFemale: number
  totalMale: number
}

export interface SectorBreakdownResult {
  byCountry: Record<string, Record<string, number>>
  global: Record<string, number>
  lastModified?: number
}

interface CountryGeometryIndex {
  candidates: Array<{ geom: any; name: string }>
  exact: Map<string, any>
}

let atlas_index_cache = new WeakMap<any[], CountryGeometryIndex>()
let baked_demo_flush_timer: NodeJS.Timeout | null = null
let baked_global_demographics: Record<string, DemographicCohortResult> = {}
let baked_global_sectors: Record<string, Record<string, any>> = {}
let baked_sec_flush_timer: NodeJS.Timeout | null = null
let cached_natural_earth_features: any[] | null = null
let natural_earth_index: CountryGeometryIndex | null = null

/**
 * Builds an O(1) exact-name lookup map plus lowercase substring candidate list from GeoJSON features.
 */
function buildGeometryIndex (arg0_features: any[], arg1_is_natural_earth: boolean): CountryGeometryIndex {
  //Convert from parameters
  let features = arg0_features
  let is_ne = arg1_is_natural_earth

  //Declare local instance variables
  let candidates: Array<{ geom: any; name: string }> = []
  let exact = new Map<string, any>()

  //Function body
  for (let i = 0; i < features.length; i++) {
    let f = features[i]
    let p = f?.properties
    if (!p || !f.geometry)
      continue

    if (is_ne) {
      let keys = [p.NAME, p.name, p.ADMIN, p.NAME_LONG, p.ISO_A3, p.ADM0_A3]
      for (let k = 0; k < keys.length; k++) {
        let raw = keys[k]
        if (raw) {
          let norm = String(raw).toLowerCase().trim()
          if (norm && !exact.has(norm))
            exact.set(norm, f.geometry)
        }
      }
      let cand = String(p.NAME || p.name || p.ADMIN || p.NAME_LONG || '').toLowerCase().trim()
      if (cand)
        candidates.push({ geom: f.geometry, name: cand })
    } else {
      let keys = [p.name, p.cntry_name, p.name_long, p.adm0_a3, p.iso_a3, p.id, p.gwcode]
      for (let k = 0; k < keys.length; k++) {
        let raw = keys[k]
        if (raw !== undefined && raw !== null) {
          let norm = String(raw).toLowerCase().trim()
          if (norm && !exact.has(norm))
            exact.set(norm, f.geometry)
        }
      }
      let cand = String(p.name || p.cntry_name || p.name_long || p.adm0_a3 || '').toLowerCase().trim()
      if (cand)
        candidates.push({ geom: f.geometry, name: cand })
    }
  }

  //Return statement
  return { candidates, exact }
}

/**
 * Converts raw Float64 cohort channel sums (36 channels: 0..17 female, 18..35 male) into DemographicCohortResult.
 */
function buildDemographicResultFromSums (
  arg0_country: string,
  arg1_sums: Float64Array,
  arg2_mtime: number
): DemographicCohortResult {
  //Convert from parameters
  let country_name = arg0_country
  let last_modified = arg2_mtime
  let sums = arg1_sums

  //Declare local instance variables
  let female_map: Record<string, number> = {}
  let male_map: Record<string, number> = {}
  let num_cohorts = AGE_COHORTS.length
  let old_age_dependency_ratio: number
  let raw_old_count = 0
  let raw_total_female = 0
  let raw_total_male = 0
  let raw_working_count = 0
  let sex_ratio: number

  //Function body
  for (let i = 0; i < num_cohorts; i++) {
    let cid = AGE_COHORTS[i]
    let raw_f = Math.max(0, sums[i] || 0)
    let raw_m = Math.max(0, sums[num_cohorts + i] || 0)
    let f_thousands = Math.round((raw_f/1000)*1e6)/1e6
    let m_thousands = Math.round((raw_m/1000)*1e6)/1e6

    female_map[cid] = f_thousands
    male_map[cid] = m_thousands
    raw_total_female += raw_f
    raw_total_male += raw_m

    let raw_cohort_total = raw_f + raw_m
    if (i >= 14)
      raw_old_count += raw_cohort_total
    else if (i >= 4)
      raw_working_count += raw_cohort_total
  }

  sex_ratio = raw_total_female > 0 ? Math.round((raw_total_male/raw_total_female)*1000)/1000 : 0
  old_age_dependency_ratio = raw_working_count > 0 ? Math.round((raw_old_count/raw_working_count)*1000)/10 : 0

  //Return statement
  return {
    country: country_name,
    dependencyRatio: old_age_dependency_ratio,
    female: female_map,
    lastModified: last_modified,
    male: male_map,
    oldAgeDependencyRatio: old_age_dependency_ratio,
    sexRatio: sex_ratio,
    totalFemale: Math.round((raw_total_female/1000)*1e6)/1e6,
    totalMale: Math.round((raw_total_male/1000)*1e6)/1e6,
  }
}

/**
 * Converts raw Float64 sector channel sums (5 channels matching SECTOR_KEYS) into rounded percentages.
 */
function buildSectorSharesFromSums (
  arg0_sums: Float64Array,
  arg1_fallback_shares?: Record<string, number>
): Record<string, number> {
  //Convert from parameters
  let fallback_shares = arg1_fallback_shares
  let sums = arg0_sums

  //Declare local instance variables
  let active_workforce = (sums[0] || 0) + (sums[1] || 0) + (sums[2] || 0) + (sums[3] || 0)
  let not_in_work_denom = active_workforce + (sums[4] || 0)
  let shares: Record<string, number> = {}

  //Function body
  for (let i = 0; i < SECTOR_KEYS.length; i++) {
    let s = SECTOR_KEYS[i]
    if (s === 'not_in_work') {
      shares[s] = not_in_work_denom > 0 ? Math.round(((sums[i] || 0)/not_in_work_denom)*1000)/10 : 0
    } else {
      shares[s] = active_workforce > 0
        ? Math.round(((sums[i] || 0)/active_workforce)*1000)/10
        : (fallback_shares?.[s] ?? 0)
    }
  }

  //Return statement
  return shares
}

/**
 * Asynchronously calculates demographic population pyramid cohort values from sparse .dvcube caches.
 *
 * @param {object} arg0_options
 * @param {string} [arg0_options.country]
 * @param {boolean} [arg0_options.force_refresh=false]
 * @param {any} [arg0_options.geometry]
 * @param {AbortSignal} [arg0_options.signal]
 * @param {number} arg0_options.year
 *
 * @returns {Promise<DemographicCohortResult>}
 */
export async function calculateDemographicPyramidAsync (arg0_options: {
  country?: string
  force_refresh?: boolean
  geom_hash?: string
  geometry?: any
  signal?: AbortSignal
  year: number
}): Promise<DemographicCohortResult> {
  //Convert from parameters
  let options = arg0_options
  let country_name = options.country || 'Global'
  let force_refresh = Boolean(options.force_refresh)
  let geometry = options.geometry
  let precomputed_hash = options.geom_hash
  let signal = options.signal
  let year = options.year

  //Declare local instance variables
  let is_global: boolean
  let keyframe_year: number
  let opt = getOptimisationConfig()
  let source_max_mtime: number
  let yr_str: string

  //Function body
  if (!geometry && !precomputed_hash && country_name.toLowerCase().trim() !== 'global')
    geometry = resolveCountryGeometry(country_name, year)

  is_global = (!geometry && !precomputed_hash) || country_name.toLowerCase().trim() === 'global'
  keyframe_year = findClosestYear(year, getAvailableDemographicYears())
  yr_str = String(keyframe_year)
  source_max_mtime = await getDemographicSourceMaxMtimeAsync(keyframe_year, force_refresh)

  //1. Instant Global fast-path from baked global JSON (invalidated only on source mtime or rasterConfigSig change)
  if (!force_refresh && is_global && baked_global_demographics[yr_str]) {
    let baked = baked_global_demographics[yr_str]
    let baked_mtime = baked.lastModified || 0
    let sig_matches = !baked.configSig || baked.configSig === opt.rasterConfigSig
    let mtime_fresh = source_max_mtime <= 0 || source_max_mtime <= baked_mtime
    if (sig_matches && mtime_fresh) {
      let baked_oadr = baked.oldAgeDependencyRatio !== undefined ? baked.oldAgeDependencyRatio : baked.dependencyRatio
      return {
        country: 'Global',
        dependencyRatio: baked_oadr,
        female: baked.female,
        lastModified: baked.lastModified,
        male: baked.male,
        oldAgeDependencyRatio: baked_oadr,
        sexRatio: baked.sexRatio,
        totalFemale: baked.totalFemale,
        totalMale: baked.totalMale,
      }
    }
    delete baked_global_demographics[yr_str]
  }

  if (signal?.aborted)
    throw new Error('AbortError')

  let cube = await getOrBuildRasterCubeAsync({
    force_refresh,
    kind: 'demographics',
    priority: 'high',
    signal,
    year: keyframe_year,
  })

  if (!cube) {
    return buildDemographicResultFromSums(
      is_global ? 'Global' : country_name,
      new Float64Array(AGE_COHORTS.length*2),
      source_max_mtime
    )
  }

  if (is_global) {
    let res = buildDemographicResultFromSums('Global', cube.global_sums, source_max_mtime)
    saveBakedGlobalDemographic(keyframe_year, res, opt.rasterConfigSig, source_max_mtime)
    return res
  }

  let geom_hash = precomputed_hash || hashGeometry(geometry)
  if (!geometry && !hasCachedScanlineSpans(geom_hash, cube.width, cube.height))
    geometry = resolveCountryGeometry(country_name, year)
  let packed_spans = getCachedPackedScanlineSpans(geometry, geom_hash, cube.width, cube.height)
  let sums = queryRasterCubeSpans(cube, packed_spans)

  //Return statement
  return buildDemographicResultFromSums(country_name, sums, source_max_mtime)
}

/**
 * Asynchronously calculates sectoral employment shares from sparse .dvcube caches in a single pass.
 *
 * @param {object} arg0_options
 * @param {string[]} [arg0_options.countries]
 * @param {boolean} [arg0_options.force_refresh=false]
 * @param {Array<{ geometry: any; name: string }>} [arg0_options.geometries]
 * @param {AbortSignal} [arg0_options.signal]
 * @param {number} arg0_options.year
 *
 * @returns {Promise<SectorBreakdownResult>}
 */
export async function calculateSectorBreakdownAsync (arg0_options: {
  countries?: string[]
  force_refresh?: boolean
  geom_hashes?: string[]
  geometries?: Array<{ geometry: any; name: string }>
  signal?: AbortSignal
  year: number
}): Promise<SectorBreakdownResult> {
  //Convert from parameters
  let options = arg0_options
  let countries = options.countries || []
  let force_refresh = Boolean(options.force_refresh)
  let geom_hashes = options.geom_hashes
  let geometries = options.geometries || []
  let signal = options.signal
  let year = options.year

  //Declare local instance variables
  let by_country: Record<string, Record<string, number>> = {}
  let global_shares: Record<string, number> = {}
  let keyframe_year: number
  let opt = getOptimisationConfig()
  let source_max_mtime: number
  let target_entities: Array<{ geom_hash?: string; geometry: any; name: string }> = []
  let yr_str: string

  //Function body
  for (let i = 0; i < geometries.length; i++) {
    if (geometries[i].name && geometries[i].geometry)
      target_entities.push({ geom_hash: geom_hashes?.[i], geometry: geometries[i].geometry, name: geometries[i].name })
  }

  for (let i = 0; i < countries.length; i++) {
    let c_name = countries[i]
    if (c_name.toLowerCase().trim() === 'global')
      continue
    let provided_hash = geom_hashes?.[i]
    if (!target_entities.some((arg0_t) => arg0_t.name === c_name)) {
      if (provided_hash && hasCachedScanlineSpans(provided_hash, opt.width, opt.height)) {
        target_entities.push({ geom_hash: provided_hash, geometry: null, name: c_name })
      } else {
        let geom = resolveCountryGeometry(c_name, year)
        if (geom)
          target_entities.push({ geom_hash: provided_hash, geometry: geom, name: c_name })
      }
    }
  }

  keyframe_year = findClosestYear(year, getAvailableSectorYears())
  yr_str = String(keyframe_year)
  source_max_mtime = await getSectorSourceMaxMtimeAsync(keyframe_year, force_refresh)

  //1. Check baked global sectors cache
  if (!force_refresh && baked_global_sectors[yr_str]) {
    let baked = baked_global_sectors[yr_str]
    let baked_mtime = baked.lastModified || 0
    let sig_matches = !baked.configSig || baked.configSig === opt.rasterConfigSig
    let mtime_fresh = source_max_mtime <= 0 || source_max_mtime <= baked_mtime
    if (sig_matches && mtime_fresh) {
      for (let i = 0; i < SECTOR_KEYS.length; i++) {
        let s = SECTOR_KEYS[i]
        if (typeof baked[s] === 'number')
          global_shares[s] = baked[s]
      }
    } else {
      delete baked_global_sectors[yr_str]
    }
  }

  if (target_entities.length === 0 && Object.keys(global_shares).length > 0) {
    return {
      byCountry: by_country,
      global: global_shares,
      lastModified: source_max_mtime || (baked_global_sectors[yr_str]?.lastModified ?? 0),
    }
  }

  if (signal?.aborted)
    throw new Error('AbortError')

  let cube = await getOrBuildRasterCubeAsync({
    force_refresh,
    kind: 'sectors',
    priority: 'high',
    signal,
    year: keyframe_year,
  })

  if (!cube) {
    return {
      byCountry: by_country,
      global: global_shares,
      lastModified: source_max_mtime,
    }
  }

  if (Object.keys(global_shares).length === 0) {
    global_shares = buildSectorSharesFromSums(cube.global_sums)
    saveBakedGlobalSector(keyframe_year, global_shares, opt.rasterConfigSig, source_max_mtime)
  }

  //Single-pass evaluation across all requested country entities using the same loaded CSR cube
  for (let i = 0; i < target_entities.length; i++) {
    let entity = target_entities[i]
    let geom_hash = entity.geom_hash || hashGeometry(entity.geometry)
    let packed_spans = getCachedPackedScanlineSpans(entity.geometry, geom_hash, cube.width, cube.height)
    let sums = queryRasterCubeSpans(cube, packed_spans)
    by_country[entity.name] = buildSectorSharesFromSums(sums)
  }

  //Return statement
  return {
    byCountry: by_country,
    global: global_shares,
    lastModified: source_max_mtime || (baked_global_sectors[yr_str]?.lastModified ?? 0),
  }
}

/**
 * Clears all demographic, sector, cube, scanline, and baked in-memory caches and reloads baked JSONs.
 *
 * @returns {void}
 */
export function clearDemographicsServiceCaches (): void {
  //Function body
  atlas_index_cache = new WeakMap()
  cached_natural_earth_features = null
  clearRasterCubeCaches()
  clearScanlineSpanCache()
  natural_earth_index = null
  loadBakedGlobalDemographics()
  loadBakedGlobalSectors()
}

/**
 * Loads Natural Earth GeoJSON features and builds an O(1) lookup index on first access.
 */
function getNaturalEarthIndex (): CountryGeometryIndex {
  //Guard clauses
  if (natural_earth_index)
    return natural_earth_index

  //Function body
  try {
    if (fs.existsSync(NATURAL_EARTH_PATH)) {
      let raw = fs.readFileSync(NATURAL_EARTH_PATH, 'utf8')
      let parsed = JSON.parse(raw)
      cached_natural_earth_features = parsed.features || []
    } else {
      cached_natural_earth_features = []
    }
  } catch (arg0_err) {
    console.error('[RasterDemographicsService] Failed to load Natural Earth:', arg0_err)
    cached_natural_earth_features = []
  }

  natural_earth_index = buildGeometryIndex(cached_natural_earth_features!, true)

  //Return statement
  return natural_earth_index
}

/**
 * Loads baked global demographics from disk into memory cache.
 */
function loadBakedGlobalDemographics (): void {
  //Function body
  try {
    if (fs.existsSync(BAKED_DEMOGRAPHICS_PATH)) {
      let file_mtime = fs.statSync(BAKED_DEMOGRAPHICS_PATH).mtimeMs
      let raw = fs.readFileSync(BAKED_DEMOGRAPHICS_PATH, 'utf8')
      baked_global_demographics = JSON.parse(raw)
      let all_years = Object.keys(baked_global_demographics)
      for (let i = 0; i < all_years.length; i++) {
        let yr = all_years[i]
        if (!baked_global_demographics[yr].lastModified)
          baked_global_demographics[yr].lastModified = file_mtime
      }
    }
  } catch (arg0_err) {
    console.error('[RasterDemographicsService] Failed to load baked global demographics:', arg0_err)
  }
}

/**
 * Loads baked global sectors from disk into memory cache.
 */
function loadBakedGlobalSectors (): void {
  //Function body
  try {
    if (fs.existsSync(BAKED_SECTORS_PATH)) {
      let file_mtime = fs.statSync(BAKED_SECTORS_PATH).mtimeMs
      let raw = fs.readFileSync(BAKED_SECTORS_PATH, 'utf8')
      baked_global_sectors = JSON.parse(raw)
      let all_years = Object.keys(baked_global_sectors)
      for (let i = 0; i < all_years.length; i++) {
        let yr = all_years[i]
        if (!baked_global_sectors[yr].lastModified)
          baked_global_sectors[yr].lastModified = file_mtime
      }
    }
  } catch (arg0_err) {
    console.error('[RasterDemographicsService] Failed to load baked global sectors:', arg0_err)
  }
}

loadBakedGlobalDemographics()
loadBakedGlobalSectors()

/**
 * Resolves a polygon geometry for a given country name or identifier at a given year in O(1) average time.
 * Checks AtlasBordersService (historical borders) first, then Natural Earth.
 *
 * @param {string} arg0_name
 * @param {number} arg1_year
 *
 * @returns {any | null}
 */
export function resolveCountryGeometry (arg0_name: string, arg1_year: number): any | null {
  //Convert from parameters
  let name = arg0_name
  let year = arg1_year

  //Guard clauses
  if (!name || name.toLowerCase().trim() === 'global')
    return null

  //Declare local instance variables
  let clean = name.toLowerCase().trim()
  let hist_res = AtlasBordersService.getBordersAtYear(year)

  //Function body
  if (hist_res && hist_res.features) {
    let idx = atlas_index_cache.get(hist_res.features)
    if (!idx) {
      idx = buildGeometryIndex(hist_res.features, false)
      atlas_index_cache.set(hist_res.features, idx)
    }

    if (idx.exact.has(clean))
      return idx.exact.get(clean)

    for (let i = 0; i < idx.candidates.length; i++) {
      let cand = idx.candidates[i]
      if (
        (clean.length >= 4 && cand.name.includes(clean)) ||
        (cand.name.length >= 4 && clean.includes(cand.name))
      ) {
        return cand.geom
      }
    }
  }

  let ne_idx = getNaturalEarthIndex()
  if (ne_idx.exact.has(clean))
    return ne_idx.exact.get(clean)

  for (let i = 0; i < ne_idx.candidates.length; i++) {
    let cand = ne_idx.candidates[i]
    if (
      (clean.length >= 4 && cand.name.includes(clean)) ||
      (cand.name.length >= 4 && clean.includes(cand.name))
    ) {
      return cand.geom
    }
  }

  //Return statement
  return null
}

/**
 * Saves a baked global demographic result into memory cache and schedules a debounced atomic disk flush.
 */
function saveBakedGlobalDemographic (
  arg0_year: number,
  arg1_result: DemographicCohortResult,
  arg2_config_sig: string,
  arg3_src_mtime: number
): void {
  //Convert from parameters
  let config_sig = arg2_config_sig
  let result = arg1_result
  let src_mtime = arg3_src_mtime
  let year = arg0_year

  //Declare local instance variables
  let yr_str = String(year)

  //Function body
  result.lastModified = src_mtime > 0 ? src_mtime : Date.now()
  result.configSig = config_sig
  baked_global_demographics[yr_str] = result

  if (baked_demo_flush_timer)
    clearTimeout(baked_demo_flush_timer)
  baked_demo_flush_timer = setTimeout(() => {
    baked_demo_flush_timer = null
    let tmp_path = `${BAKED_DEMOGRAPHICS_PATH}.${process.pid}.tmp`
    void fs.promises
      .writeFile(tmp_path, JSON.stringify(baked_global_demographics, null, 2), 'utf8')
      .then(() => fs.promises.rename(tmp_path, BAKED_DEMOGRAPHICS_PATH))
      .catch((arg0_err) => {
        console.error('[RasterDemographicsService] Failed flushing baked demographics:', arg0_err)
      })
  }, 500)
  if (typeof baked_demo_flush_timer.unref === 'function')
    baked_demo_flush_timer.unref()
}

/**
 * Saves a baked global sector result into memory cache and schedules a debounced atomic disk flush.
 */
function saveBakedGlobalSector (
  arg0_year: number,
  arg1_sectors: Record<string, number>,
  arg2_config_sig: string,
  arg3_src_mtime: number
): void {
  //Convert from parameters
  let config_sig = arg2_config_sig
  let sectors = arg1_sectors
  let src_mtime = arg3_src_mtime
  let year = arg0_year

  //Declare local instance variables
  let clean_sectors: Record<string, any> = {}
  let yr_str = String(year)

  //Function body
  for (let i = 0; i < SECTOR_KEYS.length; i++) {
    let s = SECTOR_KEYS[i]
    if (typeof sectors[s] === 'number')
      clean_sectors[s] = sectors[s]
  }
  clean_sectors.lastModified = src_mtime > 0 ? src_mtime : Date.now()
  clean_sectors.configSig = config_sig
  baked_global_sectors[yr_str] = clean_sectors

  if (baked_sec_flush_timer)
    clearTimeout(baked_sec_flush_timer)
  baked_sec_flush_timer = setTimeout(() => {
    baked_sec_flush_timer = null
    let tmp_path = `${BAKED_SECTORS_PATH}.${process.pid}.tmp`
    void fs.promises
      .writeFile(tmp_path, JSON.stringify(baked_global_sectors, null, 2), 'utf8')
      .then(() => fs.promises.rename(tmp_path, BAKED_SECTORS_PATH))
      .catch((arg0_err) => {
        console.error('[RasterDemographicsService] Failed flushing baked sectors:', arg0_err)
      })
  }, 500)
  if (typeof baked_sec_flush_timer.unref === 'function')
    baked_sec_flush_timer.unref()
}

export default {
  calculateDemographicPyramidAsync,
  calculateSectorBreakdownAsync,
  clearDemographicsServiceCaches,
  computeScanlineSpans,
  findClosestYear,
  getAvailableDemographicYears,
  getAvailableSectorYears,
  getLayerYearSourceMtimeAsync,
  resolveCountryGeometry,
}
