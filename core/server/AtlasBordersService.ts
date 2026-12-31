import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import type { ServerResponse } from 'http'
import { getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import { normaliseBorderDatasetId } from '../framework/geopng/types.ts'
import { UfDate, type UfDateObject } from '../framework/utils/uf_date.ts'
import { cullAndSimplifyGeometry } from './atlas_geometry_utils.ts'
import { clearCityResolverCache, findCityCoordsByName, getCachedStatesList, getStateCapitalInfo, type StateCapitalInfo } from './atlas_city_resolver.ts'
import {
  clearSubadminCache,
  getSubadminBordersAtYear,
  getSubadminBordersAtYearAsync,
  getSubadminBordersBinaryAsync,
  getSubadminEntityDetails,
  isSubadminDatasetId,
  tryGetSubadminBordersBinarySync,
} from './AtlasSubadminService.ts'
import { ensureSubadminFreshness } from './atlas_subadmin_refresh.ts'
import {
  getActiveSubadminRoot,
  getAdm0EntityDetailsV3,
  isSubadminLevelArchiveAvailable,
  isSubadminV3Available,
  queryAdm0ActiveStateColorsFromV3Sync,
  queryAdm0MetadataFromV3Sync,
  queryAdm0SingleFeatureFromV3Sync,
} from './atlas_subadmin_store.ts'
import { clearAtlasConfigCache, getAtlasDatasetPaths, type AtlasDatasetPaths } from './atlas_config_loader.ts'
import { FilepathDefines } from './filepath_defines.ts'
import {
  clearNaissanceCache, defacto_borders_slices, getEntityKeyframesSummary, getNaissanceFileMtime,
  type HistoricalBorderFeature, type HistoricalBorderKeyframe, isNaissanceCacheStale,
  loadNaissance, type NaissanceEntityRecord, parseNaissanceKeyframes, sliceNaissanceEntities,
} from './atlas_naissance_loader.ts'

export type { AtlasDatasetPaths, HistoricalBorderFeature, HistoricalBorderKeyframe }

export interface HistoricalBordersResponse {
  count: number
  date?: string
  domain: [number, number]
  features: HistoricalBorderFeature[]
  source: 'naissance'
  timestamp?: number
  year: number
}

//Bump whenever the cached border feature schema changes, to invalidate stale disk caches
let all_cache_clearers: Array<() => void> = []
let border_cache_version = 16
let cached_active_state_colors: Map<string, Map<number, string>> = new Map()
let cached_active_state_ids: Map<string, Set<number>> = new Map()
let max_active_state_cache_entries = 512
let cached_fallback_capitals: Record<string, any> | null = null
let cached_fallback_states: any[] | null = null
let cached_fallback_states_always: any[] = []
let cached_fallback_states_by_century: Map<number, any[]> | null = null
let in_memory_meta_lru: Map<string, any[]> = new Map()
let in_memory_slice_lru: Map<string, HistoricalBorderFeature[]> = new Map()
let last_freshness_check_ms: Map<string, number> = new Map()
let last_known_source_mtimes: Map<string, number> = new Map()
let max_lru_entries = 24
let max_meta_lru_entries = 120
let source_mtime_ttl_cache: Map<string, { checked_ms: number; mtime: number }> = new Map()
let state_names_fast: Record<string, string> | null = null
let state_names_load_promise: Promise<void> | null = null


/**
 * Parses `states.json` once and populates both `AtlasBordersService.states_by_id` and century-indexed fallback lists.
 *
 * @returns {any[]}
 */
function ensureFallbackStatesIndexed (): any[] {
  if (cached_fallback_states && AtlasBordersService.states_by_id)
    return cached_fallback_states

  let states_path = FilepathDefines.get().filepaths.atlas_states
  if (!fs.existsSync(states_path)) {
    if (!cached_fallback_states)
      cached_fallback_states = []
    if (!AtlasBordersService.states_by_id)
      AtlasBordersService.states_by_id = new Map()
    return cached_fallback_states
  }

  let list = cached_fallback_states
  if (!list) {
    let prewarmed_list = getCachedStatesList()
    list = prewarmed_list || JSON.parse(fs.readFileSync(states_path, 'utf-8'))
    if (!Array.isArray(list))
      list = []
    cached_fallback_states = list
    cached_fallback_states_always = []
    cached_fallback_states_by_century = new Map()
    for (let i = 0; i < list.length; i++) {
      let st_item = list[i]
      let s0 = st_item.start_year ?? -99999
      let s1 = st_item.stop_year ?? 99999
      let c0 = Math.floor(s0/100)
      let c1 = Math.floor(s1/100)
      if (s0 <= -10000 || s1 >= 10000 || (c1 - c0) > 120) {
        cached_fallback_states_always.push(st_item)
      } else {
        for (let c = c0; c <= c1; c++) {
          let bucket = cached_fallback_states_by_century.get(c)
          if (!bucket) {
            bucket = []
            cached_fallback_states_by_century.set(c, bucket)
          }
          bucket.push(st_item)
        }
      }
    }
  }

  if (!AtlasBordersService.states_by_id) {
    AtlasBordersService.states_by_id = new Map()
    for (let i = 0; i < list.length; i++) {
      let s = list[i]
      AtlasBordersService.states_by_id.set(s.state_id, s)
      AtlasBordersService.states_by_id.set(String(s.state_id), s)
    }
  }

  return cached_fallback_states!
}

/**
 * Inserts a lightweight border metadata frame into the bounded LRU cache.
 *
 * @param {string} arg0_key
 * @param {any[]} arg1_features
 *
 * @returns {void}
 */
function setBoundedMetaLru (arg0_key: string, arg1_features: any[]): void {
  if (in_memory_meta_lru.has(arg0_key))
    in_memory_meta_lru.delete(arg0_key)
  while (in_memory_meta_lru.size >= max_meta_lru_entries) {
    let oldest = in_memory_meta_lru.keys().next().value
    if (oldest !== undefined)
      in_memory_meta_lru.delete(oldest)
    else
      break
  }
  in_memory_meta_lru.set(arg0_key, arg1_features)
}

/**
 * Registers an external cache clearer to run when AtlasBordersService.clearCache() is called.
 *
 * @param {() => void} arg0_fn
 *
 * @returns {void}
 */
export function registerAtlasCacheClearer (arg0_fn: () => void): void {
  //Convert from parameters
  let fn = arg0_fn

  //Function body
  all_cache_clearers.push(fn)
}

/**
 * AtlasBordersService provides high-performance temporal slicing and streaming of historical GIS boundaries.
 */
export class AtlasBordersService {
  static states_by_id: Map<string | number, any> | null = null

  /**
   * Culls redundant and duplicate vertices in GeoJSON polygon geometries using Ramer-Douglas-Peucker algorithm.
   *
   * @param {any} arg0_geometry
   * @param {number} [arg1_tolerance=0.01]
   *
   * @returns {any}
   */
  static cullAndSimplifyGeometry (arg0_geometry: any, arg1_tolerance: number = 0.01): any {
    return cullAndSimplifyGeometry(arg0_geometry, arg1_tolerance)
  }

  /**
   * Resolves absolute file paths for GIS and boundary datasets dynamically from atlas.json5.
   *
   * @returns {AtlasDatasetPaths}
   */
  static getDatasetPaths (): AtlasDatasetPaths {
    return getAtlasDatasetPaths()
  }

  /**
   * Parses keyframes from a Naissance entity object, supporting stringified JSON,
   * numeric timestamps, and UF/Date natural/ISO/delimited date strings.
   *
   * @param {any} arg0_ent
   *
   * @returns {{ kf_map: Map<number, [any, any, any]>, sorted_ts: number[] } | null}
   */
  static parseNaissanceKeyframes (
    arg0_ent: any
  ): { kf_map: Map<number, [any, any, any]>; sorted_ts: number[] } | null {
    return parseNaissanceKeyframes(arg0_ent)
  }

  /**
   * Loads and indexes a .naissance file in memory on first access using SVEA History keyframe specifications.
   *
   * @param {string} [arg0_file_path]
   *
   * @returns {Map<string, NaissanceEntityRecord>}
   */
  static loadNaissance (arg0_file_path?: string): Map<string, NaissanceEntityRecord> {
    return loadNaissance(arg0_file_path || AtlasBordersService.getDatasetPaths().dejureNaissancePath)
  }

  /**
   * Returns a live `state_id -> #rrggbb` fill-colour map for active polities at a specific date.
   *
   * @param {number} arg0_year
   * @param {number} [arg1_month]
   * @param {number} [arg2_day]
   * @param {string} [arg3_dataset='defacto_borders']
   *
   * @returns {Map<number, string>}
   */
  static getActiveStateColorsAtDate (
    arg0_year: number,
    arg1_month?: number,
    arg2_day?: number,
    arg3_dataset: string = 'defacto_borders'
  ): Map<number, string> {
    //Convert from parameters
    let day = arg2_day !== undefined ? arg2_day : 1
    let month = arg1_month !== undefined ? arg1_month : 1
    let norm_dataset = normaliseBorderDatasetId(arg3_dataset, 'defacto_borders')
    let dataset = norm_dataset === 'dejure_borders' ? 'dejure_borders' : 'defacto_borders'
    let year = Math.floor(arg0_year)

    //Declare local instance variables
    let cache_key = `${dataset}_${year}_${month}_${day}`

    //Function body
    AtlasBordersService.ensureDatasetFreshness(dataset, year)

    let cached_map = cached_active_state_colors.get(cache_key)
    if (cached_map)
      return cached_map

    let target_ts = UfDate.getTimestamp({ day, hour: 0, minute: 0, month, year })
    let v3_colors = queryAdm0ActiveStateColorsFromV3Sync(dataset, target_ts)
    let color_map = v3_colors || new Map<number, string>()

    if (!v3_colors) {
      let borders_res = AtlasBordersService.getBordersMetadataAtYear(year, {
        dataset,
        day,
        month,
      })
      for (let i = 0; i < borders_res.features.length; i++) {
        let props = borders_res.features[i]?.properties
        if (!props || props.state_id === undefined || props.state_id === null)
          continue
        let sid_num = Number(props.state_id)
        let fill = props.polygonFill || props.symbol?.polygonFill || props.fill_color || props.fillColor || props.color
        if (Number.isFinite(sid_num) && typeof fill === 'string' && fill.length > 0 && fill !== '#FFDC00')
          color_map.set(sid_num, fill)
      }
    }

    if (cached_active_state_colors.size >= 160) {
      let oldest_key = cached_active_state_colors.keys().next().value
      if (oldest_key !== undefined)
        cached_active_state_colors.delete(oldest_key)
    }
    cached_active_state_colors.set(cache_key, color_map)

    //Return statement
    return color_map
  }

  /**
   * Returns a set of all active state IDs present in the de facto border slice at a specific date.
   *
   * @param {number} arg0_year
   * @param {number} [arg1_month]
   * @param {number} [arg2_day]
   *
   * @returns {Set<number>}
   */
  static getActiveStateIdsAtDate (
    arg0_year: number,
    arg1_month?: number,
    arg2_day?: number
  ): Set<number> {
    //Convert from parameters
    let day = arg2_day
    let month = arg1_month
    let year = arg0_year

    //Declare local instance variables
    let active_ids = new Set<number>()
    let cache_key = `${year}_${month !== undefined ? month : 1}_${day !== undefined ? day : 1}`

    //Guard clauses
    if (cached_active_state_ids.has(cache_key))
      return cached_active_state_ids.get(cache_key)!

    //Function body
    let borders_res = AtlasBordersService.getBordersMetadataAtYear(year, {
      dataset: 'defacto_borders',
      day,
      month,
    })

    for (let i = 0; i < borders_res.features.length; i++) {
      let feat = borders_res.features[i]
      let sid = feat.properties?.state_id
      if (sid !== undefined && sid !== null)
        active_ids.add(Number(sid))
    }

    if (cached_active_state_ids.size >= max_active_state_cache_entries) {
      let oldest_active_key = cached_active_state_ids.keys().next().value
      if (oldest_active_key !== undefined)
        cached_active_state_ids.delete(oldest_active_key)
    }
    cached_active_state_ids.set(cache_key, active_ids)

    //Return statement
    return active_ids
  }

  /**
   * Retrieves a single historical border feature by state_id, gwcode, or name at a given year.
   *
   * @param {number} arg0_year
   * @param {number | string} [arg1_state_id]
   * @param {string} [arg2_name]
   * @param {Object} [arg3_options]
   * @param {string} [arg3_options.dataset]
   * @param {number} [arg3_options.day]
   * @param {number} [arg3_options.month]
   *
   * @returns {HistoricalBorderFeature | null}
   */
  static getBorderFeature (
    arg0_year: number,
    arg1_state_id?: number | string,
    arg2_name?: string,
    arg3_options?: {
      dataset?: string
      day?: number
      month?: number
    }
  ): HistoricalBorderFeature | null {
    //Convert from parameters
    let name = arg2_name ? arg2_name.trim() : undefined
    let options = arg3_options || {}
    let state_id = arg1_state_id !== undefined && arg1_state_id !== null && String(arg1_state_id).trim() !== ''
      ? String(arg1_state_id).trim()
      : undefined
    let target_year = arg0_year

    //Guard clauses
    if (state_id === undefined && !name)
      return null

    //Declare local instance variables
    let datasets_to_search: string[] = []
    let primary_dataset = normaliseBorderDatasetId(options.dataset, 'defacto_borders')
    let q_name_lower = name ? name.toLowerCase() : ''
    let target_feature: HistoricalBorderFeature | null = null

    //Function body
    datasets_to_search.push(primary_dataset)
    if (primary_dataset !== 'defacto_borders')
      datasets_to_search.push('defacto_borders')
    if (primary_dataset !== 'dejure_borders')
      datasets_to_search.push('dejure_borders')

    let matchFeature = function (arg0_feat: HistoricalBorderFeature): boolean {
      let f = arg0_feat
      let clean_state_id = (state_id !== undefined) ? String(state_id).replace(/^naissance_/, '') : undefined

      if (q_name_lower) {
        let fn = (f.properties?.name || '').toLowerCase().trim()
        let fl = (f.properties?.name_long || '').toLowerCase().trim()
        if (fn !== q_name_lower && fl !== q_name_lower)
          return false
      }

      if (clean_state_id !== undefined) {
        let clean_f_id = String(f.id || '').replace(/^naissance_/, '').replace('detailed_', '').replace('defacto_', '')
        let clean_p_id = String(f.properties?.id || '').replace(/^naissance_/, '')
        let p_state_id = (f.properties?.state_id !== undefined) ? String(f.properties.state_id) : ''

        if (clean_f_id === clean_state_id || clean_p_id === clean_state_id || p_state_id === clean_state_id || (!q_name_lower && String(f.properties?.gwcode) === clean_state_id))
          return true

        return Boolean(q_name_lower)
      }

      return Boolean(q_name_lower)
    }

    let target_date_obj: UfDateObject = (options.day !== undefined && options.month !== undefined)
      ? { day: options.day, hour: 0, minute: 0, month: options.month, year: (target_year < 0 ? Math.ceil(target_year) : Math.floor(target_year)) }
      : (target_year !== Math.floor(target_year)
        ? UfDate.fromFractionalYear(target_year)
        : { day: 1, hour: 0, minute: 0, month: 1, year: target_year })
    let target_ts = UfDate.getTimestamp(target_date_obj)

    for (let i = 0; i < datasets_to_search.length; i++) {
      let ds = datasets_to_search[i]
      try {
        if (ds === 'defacto_borders' || ds === 'dejure_borders') {
          let v3_feat = queryAdm0SingleFeatureFromV3Sync(ds, target_date_obj, target_ts, state_id, name, AtlasBordersService.getStateById)
          if (v3_feat) {
            target_feature = v3_feat
            break
          }
        }
        let borders_res = AtlasBordersService.getBordersAtYear(target_year, { dataset: ds, day: options.day, month: options.month })
        if (borders_res && Array.isArray(borders_res.features)) {
          for (let x = 0; x < borders_res.features.length; x++) {
            if (matchFeature(borders_res.features[x])) {
              target_feature = borders_res.features[x]
              break
            }
          }
          if (target_feature)
            break

          if (q_name_lower) {
            for (let y = 0; y < borders_res.features.length; y++) {
              let feat = borders_res.features[y]
              let fn = (feat.properties?.name || '').toLowerCase()
              let fl = (feat.properties?.name_long || '').toLowerCase()
              if ((fn && (fn.includes(q_name_lower) || q_name_lower.includes(fn))) ||
                  (fl && (fl.includes(q_name_lower) || q_name_lower.includes(fl)))) {
                target_feature = feat
                break
              }
            }
            if (target_feature)
              break
          }
        }
      } catch {
        //Continue search
      }
    }

    if (target_feature)
      return target_feature

    if (state_id !== undefined) {
      let state = AtlasBordersService.getStateById(state_id)
      if (state) {
        let synth_feat: HistoricalBorderFeature = {
          geometry: state.bbox
            ? { coordinates: [[[state.bbox[0], state.bbox[1]], [state.bbox[2], state.bbox[1]], [state.bbox[2], state.bbox[3]], [state.bbox[0], state.bbox[3]], [state.bbox[0], state.bbox[1]]]], type: 'Polygon' }
            : { coordinates: [], type: 'Polygon' },
          id: String(state.state_id),
          properties: {
            area: 0,
            bbox: state.bbox,
            endDate: state.stop_date,
            endYear: state.stop_year,
            fill_color: state.fill_color,
            id: state.state_id,
            is_contemporary: state.is_contemporary,
            name: state.name,
            name_long: state.name,
            startDate: state.start_date,
            startYear: state.start_year,
            state_id: state.state_id,
          },
          type: 'Feature',
        }
        return synth_feat
      }
    }

    //Return statement
    return null
  }

  /**
   * Asynchronously builds a zero-JSON DVSB binary border packet for subadmin or Unified datasets.
   *
   * @param {number} arg0_year
   * @param {object} [arg1_options]
   *
   * @returns {Promise<Buffer>}
   */
  /**
   * Resolves a lightweight `{ name }` object for a `state_id` using compact `state_names_fast` first,
   * falling back to `getStateById` when full metadata is loaded.
   */
  static getStateNameObjById (arg0_state_id: string | number): { name: string } | null {
    if (arg0_state_id === undefined || arg0_state_id === null)
      return null
    if (state_names_fast) {
      let nm = state_names_fast[String(arg0_state_id)]
      return nm ? { name: nm } : null
    }
    return AtlasBordersService.getStateById(arg0_state_id)
  }

  /**
   * Synchronous warm fast path returning a packed DVSB v2 Buffer when all required stores and pages are hot.
   */
  static tryGetBordersBinarySync (
    arg0_year: number,
    arg1_options?: {
      bbox?: [number, number, number, number]
      dataset?: string
      day?: number
      minZoomAdm0?: number
      minZoomAdm1?: number
      minZoomAdm2?: number
      minZoomAdm3?: number
      month?: number
      zoom?: number
    } | string
  ): Buffer | null {
    let options = typeof arg1_options === 'string' ? { dataset: arg1_options } : (arg1_options || {})
    let target_year = arg0_year
    let dataset = normaliseBorderDatasetId(options.dataset, 'adm_unified_borders')
    let is_pure_adm0 = dataset === 'defacto_borders' || dataset === 'dejure_borders'
    if (!is_pure_adm0 && !state_names_fast && !AtlasBordersService.states_by_id)
      return null
    let is_unified = dataset === 'adm_unified_borders' || dataset === 'subadmin_borders'
    if (isSubadminDatasetId(dataset) || is_pure_adm0)
      ensureSubadminFreshness(dataset)
    if (is_unified && AtlasBordersService.ensureDatasetFreshness('defacto_borders', target_year))
      return null
    if (is_pure_adm0 && AtlasBordersService.ensureDatasetFreshness(dataset, target_year))
      return null

    return tryGetSubadminBordersBinarySync(
      target_year,
      {
        bbox: options.bbox,
        dataset,
        day: options.day,
        minZoomAdm0: options.minZoomAdm0,
        minZoomAdm1: options.minZoomAdm1,
        minZoomAdm2: options.minZoomAdm2,
        minZoomAdm3: options.minZoomAdm3,
        month: options.month,
        zoom: options.zoom,
      },
      AtlasBordersService.getStateNameObjById,
      AtlasBordersService.getStateById
    )
  }

  /**
   * Asynchronously builds a zero-JSON DVSB binary border packet for subadmin, Unified, de facto, or de jure datasets.
   *
   * @param {number} arg0_year
   * @param {object} [arg1_options]
   *
   * @returns {Promise<Buffer>}
   */
  static async getBordersBinaryAsync (
    arg0_year: number,
    arg1_options?: {
      bbox?: [number, number, number, number]
      dataset?: string
      day?: number
      minZoomAdm0?: number
      minZoomAdm1?: number
      minZoomAdm2?: number
      minZoomAdm3?: number
      month?: number
      signal?: AbortSignal
      zoom?: number
    } | string
  ): Promise<Buffer> {
    let options = typeof arg1_options === 'string' ? { dataset: arg1_options } : (arg1_options || {})
    let target_year = arg0_year
    let dataset = normaliseBorderDatasetId(options.dataset, 'adm_unified_borders')
    let is_pure_adm0 = dataset === 'defacto_borders' || dataset === 'dejure_borders'
    let is_unified = dataset === 'adm_unified_borders' || dataset === 'subadmin_borders'

    if (is_unified)
      AtlasBordersService.ensureDatasetFreshness('defacto_borders', target_year)
    else if (is_pure_adm0)
      AtlasBordersService.ensureDatasetFreshness(dataset, target_year)
    if (isSubadminDatasetId(dataset) || is_pure_adm0)
      ensureSubadminFreshness(dataset)
    if (!is_pure_adm0 && !state_names_fast)
      await AtlasBordersService.ensureStateNamesFastAsync()

    let adm0_source_mtime = 0
    if (is_unified) {
      let src_p = AtlasBordersService.getSourceDatasetPath('defacto_borders', target_year)
      if (src_p)
        adm0_source_mtime = last_known_source_mtimes.get(`defacto_borders::${src_p}`) || 0
    }

    let adm0_provider = is_unified
      ? async () => AtlasBordersService.getDefactoFeaturesAsync(target_year, options.day, options.month)
      : undefined

    return getSubadminBordersBinaryAsync(
      target_year,
      {
        adm0SourceMtime: adm0_source_mtime,
        bbox: options.bbox,
        dataset,
        day: options.day,
        minZoomAdm0: options.minZoomAdm0,
        minZoomAdm1: options.minZoomAdm1,
        minZoomAdm2: options.minZoomAdm2,
        minZoomAdm3: options.minZoomAdm3,
        month: options.month,
        signal: options.signal,
        zoom: options.zoom,
      },
      AtlasBordersService.getStateNameObjById,
      adm0_provider,
      AtlasBordersService.getStateById
    )
  }

  /**
   * Asynchronously ensures compact `state_id -> name` map is loaded (< 1 ms vs 21 ms for full `states.json`).
   *
   * @returns {Promise<void>}
   */
  static async ensureStateNamesFastAsync (): Promise<void> {
    if (state_names_fast)
      return
    if (state_names_load_promise)
      return state_names_load_promise

    state_names_load_promise = (async () => {
      try {
        let states_path = FilepathDefines.get().filepaths.atlas_states
        let names_path = path.join(getActiveSubadminRoot(), 'state_names.json')
        let states_stat = await fsp.stat(states_path).catch(() => null)
        let states_mtime = states_stat ? states_stat.mtimeMs : 0

        let raw_fast = await fsp.readFile(names_path, 'utf-8').catch(() => '')
        if (raw_fast) {
          try {
            let parsed_fast = JSON.parse(raw_fast)
            if (parsed_fast && parsed_fast.names && (!states_mtime || parsed_fast.mtime === states_mtime)) {
              state_names_fast = parsed_fast.names
              return
            }
          } catch {
            //Rebuild state_names.json if corrupted
          }
        }

        let raw_states = await fsp.readFile(states_path, 'utf-8').catch(() => '')
        let map: Record<string, string> = {}
        if (raw_states) {
          let list = JSON.parse(raw_states)
          if (Array.isArray(list)) {
            for (let i = 0; i < list.length; i++) {
              let s = list[i]
              if (s && s.state_id !== undefined && s.name)
                map[String(s.state_id)] = String(s.name)
            }
          }
        }
        state_names_fast = map

        if (states_mtime > 0) {
          await fsp.mkdir(path.dirname(names_path), { recursive: true }).catch(() => {})
          let tmp = `${names_path}.tmp`
          await fsp.writeFile(tmp, JSON.stringify({ mtime: states_mtime, names: map })).catch(() => {})
          await fsp.rename(tmp, names_path).catch(() => {})
        }
      } catch (arg0_err) {
        console.warn('[AtlasBordersService] Async failed to load state_names:', arg0_err)
        state_names_fast = state_names_fast || {}
      } finally {
        state_names_load_promise = null
      }
    })()

    return state_names_load_promise
  }

  /**
   * Cleans up both `states_by_id` and compact `state_names_fast` caches.
   */
  static clearStateNamesFastCache (): void {
    state_names_fast = null
  }

  /**
   * Asynchronously loads whole-year de facto ADM0 features for Unified DVSB binary packing.
   */
  static async getDefactoFeaturesAsync (
    arg0_year: number,
    arg1_day?: number,
    arg2_month?: number
  ): Promise<HistoricalBorderFeature[]> {
    let yr = arg0_year
    let month = arg2_month
    let day = arg1_day
    let target_date_obj: UfDateObject
    if (day !== undefined && month !== undefined) {
      target_date_obj = {
        day,
        hour: 0,
        minute: 0,
        month,
        year: (yr < 0 ? Math.ceil(yr) : Math.floor(yr)),
      }
    } else if (yr !== Math.floor(yr)) {
      target_date_obj = UfDate.fromFractionalYear(yr)
    } else {
      target_date_obj = { day: 1, hour: 0, minute: 0, month: 1, year: yr }
    }

    let lru_key = `defacto_borders_${target_date_obj.year}_${target_date_obj.month}_${target_date_obj.day}_all`
    if (in_memory_slice_lru.has(lru_key))
      return in_memory_slice_lru.get(lru_key)!

    let is_whole_year = Boolean(target_date_obj.day === 1 && target_date_obj.month === 1 && Number.isInteger(arg0_year))
    if (is_whole_year) {
      let disk_cache_path = path.join(AtlasBordersService.getDatasetPaths().cacheDir, `borders_defacto_borders_${target_date_obj.year}.json`)
      try {
        let raw = await fsp.readFile(disk_cache_path, 'utf-8')
        let parsed = JSON.parse(raw)
        if (parsed && parsed.v === border_cache_version && Array.isArray(parsed.features)) {
          if (in_memory_slice_lru.size >= max_lru_entries) {
            let oldest = in_memory_slice_lru.keys().next().value
            if (oldest !== undefined)
              in_memory_slice_lru.delete(oldest)
          }
          in_memory_slice_lru.set(lru_key, parsed.features)
          return parsed.features
        }
      } catch {
        //Fall through to synchronous slicer
      }
    }

    let defacto_res = AtlasBordersService.getBordersAtYear(arg0_year, {
      dataset: 'defacto_borders',
      day: arg1_day,
      month: arg2_month,
    })
    return defacto_res.features || []
  }

  /**
   * Asynchronously slices historical borders (using non-blocking DVSB v2 pages for subadmin datasets).
   *
   * @param {number} arg0_year
   * @param {object} [arg1_options]
   *
   * @returns {Promise<HistoricalBordersResponse>}
   */
  static async getBordersAtYearAsync (
    arg0_year: number,
    arg1_options?: {
      bbox?: [number, number, number, number]
      dataset?: string
      day?: number
      minZoomAdm0?: number
      minZoomAdm1?: number
      minZoomAdm2?: number
      minZoomAdm3?: number
      month?: number
      signal?: AbortSignal
      zoom?: number
    } | string
  ): Promise<HistoricalBordersResponse> {
    let options = typeof arg1_options === 'string' ? { dataset: arg1_options } : (arg1_options || {})
    let target_year = arg0_year
    let dataset = normaliseBorderDatasetId(options.dataset, 'dejure_borders')

    let has_v3_defacto = Boolean(isSubadminV3Available() && isSubadminLevelArchiveAvailable('adm0_defacto'))
    let has_v3_dejure = Boolean(isSubadminV3Available() && isSubadminLevelArchiveAvailable('adm0_dejure'))

    if (
      (dataset === 'defacto_borders' && has_v3_defacto) ||
      (dataset === 'dejure_borders' && has_v3_dejure)
    ) {
      AtlasBordersService.ensureDatasetFreshness(dataset, target_year)
      ensureSubadminFreshness(dataset)
      return getSubadminBordersAtYearAsync(
        target_year,
        {
          bbox: options.bbox,
          dataset,
          day: options.day,
          month: options.month,
          signal: options.signal,
          zoom: options.zoom ?? 4.8,
        },
        AtlasBordersService.getStateById
      )
    }

    if (isSubadminDatasetId(dataset)) {
      AtlasBordersService.ensureDatasetFreshness(dataset, target_year)
      let adm0_provider = ((dataset === 'adm_unified_borders' || dataset === 'subadmin_borders') && !has_v3_defacto)
        ? () => {
          let defacto_res = AtlasBordersService.getBordersAtYear(target_year, {
            dataset: 'defacto_borders',
            day: options.day,
            month: options.month,
          })
          return defacto_res.features || []
        }
        : undefined

      return getSubadminBordersAtYearAsync(
        target_year,
        {
          bbox: options.bbox,
          dataset,
          day: options.day,
          minZoomAdm0: options.minZoomAdm0,
          minZoomAdm1: options.minZoomAdm1,
          minZoomAdm2: options.minZoomAdm2,
          minZoomAdm3: options.minZoomAdm3,
          month: options.month,
          signal: options.signal,
          zoom: options.zoom,
        },
        AtlasBordersService.getStateById,
        adm0_provider
      )
    }

    return AtlasBordersService.getBordersAtYear(arg0_year, options)
  }

  /**
   * Slices active historical borders for a given year and dataset.
   * Supports sub-yearly continuous GMT timestamps and capped LRU caching.
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   * @param {[number, number, number, number]} [arg1_options.bbox]
   * @param {string} [arg1_options.dataset]
   * @param {number} [arg1_options.day]
   * @param {number} [arg1_options.month]
   *
   * @returns {HistoricalBordersResponse}
   */
  static getBordersAtYear (
    arg0_year: number,
    arg1_options?: {
      bbox?: [number, number, number, number]
      dataset?: string
      day?: number
      minZoomAdm0?: number
      minZoomAdm1?: number
      minZoomAdm2?: number
      minZoomAdm3?: number
      month?: number
      zoom?: number
    } | string
  ): HistoricalBordersResponse {
    //Convert from parameters
    let options = typeof arg1_options === 'string' ? { dataset: arg1_options } : (arg1_options || {})
    let target_year = arg0_year
    let bbox = options.bbox
    let dataset = normaliseBorderDatasetId(options.dataset, 'dejure_borders')
    let target_day = options.day
    let target_month = options.month

    //Delegate subadmin and unified ADM0-ADM3 datasets to spatial-temporal LOD cache
    if (isSubadminDatasetId(dataset)) {
      let adm0_provider = (dataset === 'adm_unified_borders' || dataset === 'subadmin_borders')
        ? () => {
          let defacto_res = AtlasBordersService.getBordersAtYear(target_year, {
            dataset: 'defacto_borders',
            day: target_day,
            month: target_month,
          })
          return defacto_res.features || []
        }
        : undefined

      return getSubadminBordersAtYear(
        target_year,
        {
          bbox,
          dataset,
          day: target_day,
          minZoomAdm0: options.minZoomAdm0,
          minZoomAdm1: options.minZoomAdm1,
          minZoomAdm2: options.minZoomAdm2,
          minZoomAdm3: options.minZoomAdm3,
          month: target_month,
          zoom: options.zoom,
        },
        AtlasBordersService.getStateById,
        adm0_provider
      )
    }

    //Declare local instance variables
    let dataset_paths = AtlasBordersService.getDatasetPaths()
    let disk_cache_path: string
    let domain: [number, number]
    let features: HistoricalBorderFeature[] = []
    let is_dejure = Boolean(dataset_paths.dejureDatasets[dataset])
    let is_whole_year_query: boolean
    let lru_key: string
    let source: 'naissance'
    let source_mtime: number
    let target_date_obj: UfDateObject
    let target_ts: number

    //Function body
    AtlasBordersService.ensureDatasetFreshness(dataset, target_year)
    source_mtime = AtlasBordersService.getSourceMtime(dataset, target_year)

    if (target_day !== undefined && target_month !== undefined) {
      target_date_obj = {
        day: target_day,
        hour: 0,
        minute: 0,
        month: target_month,
        year: (target_year < 0 ? Math.ceil(target_year) : Math.floor(target_year)),
      }
    } else if (target_year !== Math.floor(target_year)) {
      target_date_obj = UfDate.fromFractionalYear(target_year)
    } else {
      target_date_obj = {
        day: 1,
        hour: 0,
        minute: 0,
        month: 1,
        year: target_year,
      }
    }

    target_ts = UfDate.getTimestamp(target_date_obj)
    target_year = target_date_obj.year

    domain = [-3500, 2026]
    source = 'naissance'

    lru_key = `${dataset}_${target_date_obj.year}_${target_date_obj.month}_${target_date_obj.day}_${bbox ? bbox.join(',') : 'all'}`
    is_whole_year_query = Boolean(!bbox && target_date_obj.day === 1 && target_date_obj.month === 1 && Number.isInteger(arg0_year))

    if (in_memory_slice_lru.has(lru_key)) {
      let cached_list = in_memory_slice_lru.get(lru_key)!
      return {
        count: cached_list.length,
        date: UfDate.formatDate(target_date_obj),
        domain,
        features: cached_list,
        source,
        timestamp: target_ts,
        year: target_year,
      }
    }

    disk_cache_path = path.join(
      dataset_paths.cacheDir,
      `borders_${dataset}_${target_year}.json`
    )

    if (is_whole_year_query && fs.existsSync(disk_cache_path)) {
      try {
        let cache_stat = fs.statSync(disk_cache_path)
        let is_mtime_stale = Boolean(source_mtime > 0 && cache_stat.mtimeMs < source_mtime)

        if (is_mtime_stale) {
          try {
            fs.unlinkSync(disk_cache_path)
          } catch {}
        } else {
          let cached_json = JSON.parse(fs.readFileSync(disk_cache_path, 'utf-8'))
          let is_source_stale = Boolean(cached_json.source_mtime && source_mtime > 0 && cached_json.source_mtime < source_mtime)

          if (is_source_stale) {
            try {
              fs.unlinkSync(disk_cache_path)
            } catch {}
          } else {
            let is_valid_cache = Array.isArray(cached_json.features) &&
              (cached_json.features.length > 0 || target_year < -3000) &&
              (cached_json.features.length === 0 || cached_json.features[0].id !== undefined)
            let is_missing_cap_coords = cached_json.v !== border_cache_version &&
              cached_json.features &&
              cached_json.features.length > 20 &&
              !cached_json.features.some((arg0_f: any) => arg0_f.properties?.cap_coords) &&
              cached_json.features.some((arg0_f: any) => arg0_f.properties?.capname)
            if (is_valid_cache && !is_missing_cap_coords && cached_json.v === border_cache_version) {
              if (in_memory_slice_lru.size >= max_lru_entries) {
                let oldest_slice_key = in_memory_slice_lru.keys().next().value
                if (oldest_slice_key !== undefined)
                  in_memory_slice_lru.delete(oldest_slice_key)
              }
              in_memory_slice_lru.set(lru_key, cached_json.features)
              return {
                count: cached_json.features.length,
                date: cached_json.date || UfDate.formatDate(target_date_obj),
                domain,
                features: cached_json.features,
                source,
                timestamp: cached_json.timestamp || target_ts,
                year: target_year,
              }
            }
          }
        }
      } catch {
        //Ignore malformed cache
      }
    }

    if (dataset === 'defacto_borders') {
      let entities: Map<string, NaissanceEntityRecord>

      if (fs.existsSync(dataset_paths.defactoNaissancePath)) {
        entities = AtlasBordersService.loadNaissance(dataset_paths.defactoNaissancePath)
      } else {
        let slice = defacto_borders_slices.find((arg0_s) =>
          target_year >= arg0_s.domain[0] && (target_year < arg0_s.domain[1] || arg0_s.domain[1] === 2026)
        )
        if (!slice)
          slice = target_year < -3500 ? defacto_borders_slices[0] : defacto_borders_slices[defacto_borders_slices.length - 1]

        let slice_path = path.join(dataset_paths.detailedDir, slice.file)
        entities = AtlasBordersService.loadNaissance(slice_path)
      }

      features = sliceNaissanceEntities(entities, target_ts, target_year, {
        bbox,
        getStateById: AtlasBordersService.getStateById,
        id_prefix: 'defacto_',
        is_defacto: true,
        is_dejure,
      })
    } else {
      let entities = AtlasBordersService.loadNaissance(dataset_paths.dejureNaissancePath)

      features = sliceNaissanceEntities(entities, target_ts, target_year, {
        bbox,
        getStateById: AtlasBordersService.getStateById,
        id_prefix: 'naissance_',
        is_defacto: false,
        is_dejure,
      })
    }

    if (in_memory_slice_lru.size >= max_lru_entries) {
      let oldest_key = in_memory_slice_lru.keys().next().value
      if (oldest_key !== undefined)
        in_memory_slice_lru.delete(oldest_key)
    }
    in_memory_slice_lru.set(lru_key, features)

    if (is_whole_year_query && (features.length > 0 || target_year < -3000)) {
      try {
        let payload_to_cache = {
          count: features.length,
          date: UfDate.formatDate(target_date_obj),
          domain,
          features,
          source,
          source_mtime,
          timestamp: target_ts,
          v: border_cache_version,
          year: target_year,
        }
        fs.writeFileSync(disk_cache_path, JSON.stringify(payload_to_cache))

        let meta_features = features.map((arg0_f) => ({
          bbox: arg0_f.bbox,
          id: arg0_f.id,
          properties: arg0_f.properties,
        }))
        let meta_cache_path = path.join(dataset_paths.cacheDir, `borders_meta_${dataset}_${target_year}.json`)
        fs.writeFileSync(meta_cache_path, JSON.stringify({
          date: UfDate.formatDate(target_date_obj),
          features: meta_features,
          source_mtime,
          timestamp: target_ts,
          v: border_cache_version,
          year: target_year,
        }))
        setBoundedMetaLru(lru_key, meta_features)
      } catch {
        //Ignore write errors
      }
    }

    //Return statement
    return {
      count: features.length,
      date: UfDate.formatDate(target_date_obj),
      domain,
      features,
      source,
      timestamp: target_ts,
      year: target_year,
    }
  }

  /**
   * Returns lightweight property + bbox metadata for active borders at a given year without
   * parsing multi-megabyte GeoJSON polygon geometries or loading 599 MB .naissance files unnecessarily.
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {{ features: Array<{ bbox?: number[]; id?: any; properties: Record<string, any> }>; year: number }}
   */
  static getBordersMetadataAtYear (
    arg0_year: number,
    arg1_options?: {
      dataset?: string
      day?: number
      month?: number
    }
  ): { features: Array<{ bbox?: number[]; id?: any; properties: Record<string, any> }>; year: number } {
    //Convert from parameters
    let options = arg1_options || {}
    let target_year = arg0_year
    let dataset = normaliseBorderDatasetId(options.dataset, 'dejure_borders')
    let target_day = options.day
    let target_month = options.month

    //Declare local instance variables
    let dataset_paths = AtlasBordersService.getDatasetPaths()
    let target_date_obj: UfDateObject

    //Function body
    if (target_day !== undefined && target_month !== undefined) {
      target_date_obj = {
        day: target_day,
        hour: 0,
        minute: 0,
        month: target_month,
        year: (target_year < 0 ? Math.ceil(target_year) : Math.floor(target_year)),
      }
    } else if (target_year !== Math.floor(target_year)) {
      target_date_obj = UfDate.fromFractionalYear(target_year)
    } else {
      target_date_obj = {
        day: 1,
        hour: 0,
        minute: 0,
        month: 1,
        year: target_year,
      }
    }

    let yr = target_date_obj.year
    let lru_key = `${dataset}_${yr}_${target_date_obj.month}_${target_date_obj.day}_all`

    if (in_memory_meta_lru.has(lru_key))
      return { features: in_memory_meta_lru.get(lru_key)!, year: yr }

    if (in_memory_slice_lru.has(lru_key)) {
      let full = in_memory_slice_lru.get(lru_key)!
      let meta = full.map((arg0_f) => ({ bbox: arg0_f.bbox, id: arg0_f.id, properties: arg0_f.properties }))
      setBoundedMetaLru(lru_key, meta)
      return { features: meta, year: yr }
    }

    //Zero-disk < 0,5 ms fast path directly from compiled DVSB v3 resident meta.dvsb
    if (dataset === 'defacto_borders' || dataset === 'dejure_borders') {
      let v3_meta = queryAdm0MetadataFromV3Sync(
        dataset,
        target_date_obj,
        UfDate.getTimestamp(target_date_obj),
        AtlasBordersService.getStateById
      )
      if (v3_meta) {
        setBoundedMetaLru(lru_key, v3_meta)
        return { features: v3_meta, year: yr }
      }
    }

    let is_whole_year = Boolean(target_date_obj.day === 1 && target_date_obj.month === 1 && Number.isInteger(arg0_year))
    let meta_cache_path = path.join(dataset_paths.cacheDir, `borders_meta_${dataset}_${yr}.json`)
    let full_cache_path = path.join(dataset_paths.cacheDir, `borders_${dataset}_${yr}.json`)
    let source_mtime = AtlasBordersService.getSourceMtime(dataset, yr)

    if (is_whole_year && fs.existsSync(meta_cache_path)) {
      try {
        let cache_stat = fs.statSync(meta_cache_path)
        let is_mtime_stale = Boolean(source_mtime > 0 && cache_stat.mtimeMs < source_mtime)
        if (is_mtime_stale) {
          try {
            fs.unlinkSync(meta_cache_path)
          } catch {}
        } else {
          let parsed = JSON.parse(fs.readFileSync(meta_cache_path, 'utf-8'))
          if (parsed && parsed.v === border_cache_version && Array.isArray(parsed.features)) {
            setBoundedMetaLru(lru_key, parsed.features)
            return { features: parsed.features, year: yr }
          }
        }
      } catch {
        //Ignore malformed metadata cache
      }
    }

    if (is_whole_year && fs.existsSync(full_cache_path)) {
      try {
        let cache_stat = fs.statSync(full_cache_path)
        let is_mtime_stale = Boolean(source_mtime > 0 && cache_stat.mtimeMs < source_mtime)
        if (is_mtime_stale) {
          try {
            fs.unlinkSync(full_cache_path)
          } catch {}
        } else {
          let parsed_full = JSON.parse(fs.readFileSync(full_cache_path, 'utf-8'))
          if (parsed_full && parsed_full.v === border_cache_version && Array.isArray(parsed_full.features)) {
            let meta_features = parsed_full.features.map((arg0_f: any) => ({
              bbox: arg0_f.bbox,
              id: arg0_f.id,
              properties: arg0_f.properties,
            }))
            try {
              fs.writeFileSync(meta_cache_path, JSON.stringify({
                date: parsed_full.date,
                features: meta_features,
                source_mtime: parsed_full.source_mtime,
                timestamp: parsed_full.timestamp,
                v: border_cache_version,
                year: yr,
              }))
            } catch {
              //Ignore write errors
            }
            setBoundedMetaLru(lru_key, meta_features)
            return { features: meta_features, year: yr }
          }
        }
      } catch {
        //Ignore malformed full cache
      }
    }

    //Fallback: synthesise lightweight metadata from states.json + state_capitals.json without loading 599 MB .naissance
    let states_path = FilepathDefines.get().filepaths.atlas_states
    let capitals_path = FilepathDefines.get().filepaths.stadester_capitals
    let synth_features: Array<{ bbox?: number[]; id?: any; properties: Record<string, any> }> = []

    if (fs.existsSync(states_path)) {
      try {
        ensureFallbackStatesIndexed()
        if (!cached_fallback_capitals) {
          cached_fallback_capitals = fs.existsSync(capitals_path)
            ? JSON.parse(fs.readFileSync(capitals_path, 'utf-8'))
            : {}
        }
        let target_century = Math.floor(yr/100)
        let century_list = cached_fallback_states_by_century?.get(target_century) || []
        let states_list: any[] = cached_fallback_states_always.length > 0
          ? [...cached_fallback_states_always, ...century_list]
          : century_list
        let state_caps: Record<string, any> = cached_fallback_capitals!
        let target_frac = UfDate.toFractionalYear(target_date_obj)

        for (let i = 0; i < states_list.length; i++) {
          let s = states_list[i]
          let start_y = s.start_year ?? -99999
          let stop_y = s.stop_year ?? 99999
          if (yr < start_y || yr > stop_y)
            continue

          let sid = s.state_id
          let sc = sid !== undefined ? state_caps[String(sid)] : null
          let cap_name: string | undefined = undefined
          let cap_key: string | undefined = undefined
          let cap_coords: [number, number] | undefined = undefined

          if (sc && !sc.acapital && Array.isArray(sc.timeline)) {
            for (let x = 0; x < sc.timeline.length; x++) {
              let tl = sc.timeline[x]
              let sf = tl.start_frac ?? -99999
              let ef = tl.stop_frac ?? 99999
              if (target_frac >= sf && target_frac <= ef) {
                cap_name = tl.city
                cap_key = tl.key
                if (Array.isArray(tl.coords) && tl.coords.length >= 2)
                  cap_coords = [tl.coords[0], tl.coords[1]]
                break
              }
            }
          }

          synth_features.push({
            bbox: s.bbox,
            id: sid,
            properties: {
              cap_coords,
              capkey: cap_key,
              capname: cap_name,
              fill_color: s.fill_color,
              is_acapital: Boolean(sc?.acapital || (sc && Array.isArray(sc.timeline) && !cap_name)),
              name: s.name,
              state_id: sid,
            },
          })
        }
      } catch {
        //Ignore fallback error
      }
    }

    setBoundedMetaLru(lru_key, synth_features)

    //Return statement
    return { features: synth_features, year: yr }
  }

  /**
   * Streams sliced border feature collections in chunked JSON format.
   *
   * @param {ServerResponse} arg0_res
   * @param {number} arg1_year
   * @param {Object} [arg2_options]
   *
   * @returns {void}
   */
  static streamBorders (
    arg0_res: ServerResponse,
    arg1_year: number,
    arg2_options?: {
      bbox?: [number, number, number, number]
      dataset?: string
      day?: number
      minZoomAdm0?: number
      minZoomAdm1?: number
      minZoomAdm2?: number
      minZoomAdm3?: number
      month?: number
      zoom?: number
    }
  ): void {
    //Convert from parameters
    let options = arg2_options || {}
    let res = arg0_res
    let year = arg1_year

    //Declare local instance variables
    let borders_res = AtlasBordersService.getBordersAtYear(year, options)
    let features = borders_res.features

    //Function body
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Transfer-Encoding', 'chunked')
    res.setHeader('Cache-Control', 'public, max-age=3600')

    res.write('{\n')
    res.write(`  "type": "FeatureCollection",\n`)
    res.write(`  "year": ${borders_res.year},\n`)
    res.write(`  "date": "${borders_res.date || ''}",\n`)
    res.write(`  "timestamp": ${borders_res.timestamp || 0},\n`)
    res.write(`  "source": "${borders_res.source}",\n`)
    res.write(`  "domain": [${borders_res.domain[0]}, ${borders_res.domain[1]}],\n`)
    res.write(`  "count": ${features.length},\n`)
    res.write(`  "features": [\n`)

    for (let i = 0; i < features.length; i++) {
      let is_last = i === features.length - 1
      let chunk = `    ${JSON.stringify(features[i])}${is_last ? '' : ','}\n`
      res.write(chunk)
    }

    res.write('  ]\n')
    res.write('}\n')
    res.end()

    //Return statement
    return
  }

  /**
   * Retrieves full keyframe history and metadata for a specific entity.
   *
   * @param {string} arg0_id
   *
   * @returns {any}
   */
  static getEntityDetails (arg0_id: string): any {
    //Convert from parameters
    let target_id = arg0_id.replace(/^(naissance_|detailed_|defacto_|dejure_)/, '')

    //Delegate subadmin entity lookup to compiled spatial-temporal cache
    if (/^adm[123]_/.test(target_id))
      return getSubadminEntityDetails(target_id, AtlasBordersService.getStateById)

    //Delegate compiled ADM0 entity lookup to DVSB v3 entity_details.dvsb (< 1 ms, skips 599 MiB load)
    let v3_adm0_details = getAdm0EntityDetailsV3(arg0_id)
    if (v3_adm0_details)
      return v3_adm0_details

    //Declare local instance variables
    let dataset_paths = AtlasBordersService.getDatasetPaths()
    let default_entities = AtlasBordersService.loadNaissance()
    let search_entity_maps = [default_entities]

    //Function body
    if (fs.existsSync(dataset_paths.defactoNaissancePath)) {
      let defacto_entities = AtlasBordersService.loadNaissance(dataset_paths.defactoNaissancePath)
      if (!search_entity_maps.includes(defacto_entities))
        search_entity_maps.push(defacto_entities)
    }

    for (let i = 0; i < search_entity_maps.length; i++) {
      let entities = search_entity_maps[i]
      if (entities.has(target_id)) {
        let ent = entities.get(target_id)!
        let keyframes_detail: any[] = []
        let keyframes_summary = getEntityKeyframesSummary(ent)

        for (let x = 0; x < ent.sorted_timestamps.length; x++) {
          let ts = ent.sorted_timestamps[x]
          let kf = ent.keyframes.get(ts)
          let date_obj = UfDate.convertTimestampToDate(ts)
          let summary_item = keyframes_summary[x]

          keyframes_detail.push({
            date: UfDate.formatDate(date_obj),
            day: date_obj.day,
            hasGeometry: Boolean(kf && kf[0] && kf[0] !== null && kf[0] !== 'undefined'),
            label: summary_item?.label || (x === 0 ? 'Recorded keyframe' : 'Boundary updated'),
            month: date_obj.month,
            properties: kf?.[2] || {},
            symbol: kf?.[1] || {},
            timestamp: ts,
            year: date_obj.year,
          })
        }

        //Return statement
        return {
          class_name: ent.class_name,
          description: ent.description || ent.metadata?.description || (ent as any).descriptions,
          id: ent.id,
          keyframes: keyframes_detail,
          keyframes_summary,
          metadata: ent.metadata,
          name: ent.name,
          source: 'naissance',
          totalKeyframes: keyframes_detail.length,
        }
      }
    }

    //Return statement
    return null
  }

  /**
   * Retrieves state metadata by state ID from data/atlas/temp/states.json.
   *
   * @param {string | number} arg0_state_id
   *
   * @returns {any | null}
   */
  static getStateById (arg0_state_id: string | number): any {
    //Convert from parameters
    let state_id = arg0_state_id

    //Guard clauses
    if (state_id === undefined || state_id === null)
      return null

    //Function body
    if (!AtlasBordersService.states_by_id) {
      try {
        ensureFallbackStatesIndexed()
      } catch (arg0_err) {
        console.warn('[AtlasBordersService] Failed to load states.json:', arg0_err)
        if (!AtlasBordersService.states_by_id)
          AtlasBordersService.states_by_id = new Map()
      }
    }

    //Return statement
    let states_map = AtlasBordersService.states_by_id
    return states_map?.get(state_id) || states_map?.get(String(state_id)) || null
  }

  /**
   * Retrieves authoritative capital city info for a state at a fractional year.
   *
   * @param {number} arg0_state_id
   * @param {number} arg1_year_frac
   * @param {string} [arg2_entity_name]
   * @param {boolean} [arg3_is_authoritative_sid=false]
   *
   * @returns {StateCapitalInfo}
   */
  static getStateCapitalInfo (
    arg0_state_id: number,
    arg1_year_frac: number,
    arg2_entity_name?: string,
    arg3_is_authoritative_sid: boolean = false
  ): StateCapitalInfo {
    return getStateCapitalInfo(
      arg0_state_id,
      arg1_year_frac,
      arg2_entity_name,
      AtlasBordersService.getStateById,
      arg3_is_authoritative_sid
    )
  }

  /**
   * Resolves city coordinates and key from city name and optional country.
   *
   * @param {string} arg0_city_name
   * @param {string} [arg1_country]
   *
   * @returns {{ coords?: [number, number]; key?: string } | null}
   */
  static findCityCoordsByName (
    arg0_city_name: string,
    arg1_country?: string
  ): { coords?: [number, number]; key?: string } | null {
    return findCityCoordsByName(arg0_city_name, arg1_country)
  }

  /**
   * Clears the in-memory LRU cache and disk slice cache.
   *
   * @returns {void}
   */
  static clearCache (): void {
    //Function body
    AtlasBordersService.states_by_id = null
    state_names_fast = null
    cached_active_state_colors.clear()
    cached_active_state_ids.clear()
    cached_fallback_capitals = null
    cached_fallback_states = null
    cached_fallback_states_always = []
    cached_fallback_states_by_century = null
    clearAtlasConfigCache()
    clearCityResolverCache()
    clearNaissanceCache()
    clearSubadminCache()
    in_memory_meta_lru.clear()
    in_memory_slice_lru.clear()
    last_freshness_check_ms.clear()
    last_known_source_mtimes.clear()
    source_mtime_ttl_cache.clear()

    for (let i = 0; i < all_cache_clearers.length; i++) {
      try {
        all_cache_clearers[i]()
      } catch {}
    }

    let cache_dir = AtlasBordersService.getDatasetPaths().cacheDir
    if (fs.existsSync(cache_dir)) {
      let files = fs.readdirSync(cache_dir)
      for (let i = 0; i < files.length; i++) {
        if (files[i].startsWith('borders_') && files[i].endsWith('.json')) {
          try {
            fs.unlinkSync(path.join(cache_dir, files[i]))
          } catch {}
        }
      }
    }
  }

  /**
   * Clears in-memory and stale disk caches for a specific border dataset.
   *
   * @param {string} arg0_dataset
   * @param {string} [arg1_source_path]
   *
   * @returns {void}
   */
  static clearCacheForDataset (arg0_dataset: string, arg1_source_path?: string): void {
    //Convert from parameters
    let dataset = normaliseBorderDatasetId(arg0_dataset, 'dejure_borders')
    let source_path = arg1_source_path

    //Function body
    for (let key of in_memory_meta_lru.keys()) {
      if (key.startsWith(`${dataset}_`))
        in_memory_meta_lru.delete(key)
    }
    for (let key of in_memory_slice_lru.keys()) {
      if (key.startsWith(`${dataset}_`))
        in_memory_slice_lru.delete(key)
    }

    cached_active_state_colors.clear()
    cached_active_state_ids.clear()
    last_freshness_check_ms.clear()
    source_mtime_ttl_cache.clear()
    state_names_fast = null
    clearCityResolverCache()
    clearNaissanceCache(source_path)
    clearSubadminCache()

    for (let i = 0; i < all_cache_clearers.length; i++) {
      try {
        all_cache_clearers[i]()
      } catch {}
    }

    AtlasBordersService.purgeStaleDiskCaches(dataset)

    //Return statement
    return
  }

  /**
   * Validates whether the source .naissance file has been updated on disk, automatically invalidating stale caches.
   *
   * @param {string} arg0_dataset
   * @param {number} [arg1_year]
   *
   * @returns {boolean} True if caches were stale and purged, false if already fresh.
   */
  static ensureDatasetFreshness (arg0_dataset: string, arg1_year?: number): boolean {
    //Convert from parameters
    let dataset = normaliseBorderDatasetId(arg0_dataset, 'dejure_borders')
    let year = arg1_year

    if (dataset === 'adm_unified_borders' || dataset === 'subadmin_borders') {
      ensureSubadminFreshness(dataset)
      return AtlasBordersService.ensureDatasetFreshness('defacto_borders', year)
    }

    if (isSubadminDatasetId(dataset)) {
      ensureSubadminFreshness(dataset)
      return false
    }

    //TTL fast path avoids repeated statSync calls during warm border requests & year jumps
    let ttl_ms = getOptimisationConfig().config.atlas_subadmin_scaling?.source_mtime_ttl_ms ?? 30000
    let ttl_key = dataset
    let now = Date.now()
    let prev_check = last_freshness_check_ms.get(ttl_key)
    if (prev_check !== undefined && (now - prev_check) < ttl_ms)
      return false
    last_freshness_check_ms.set(ttl_key, now)

    //Declare local instance variables
    let cache_key: string
    let current_mtime: number
    let is_stale = false
    let last_mtime: number | undefined
    let source_path = AtlasBordersService.getSourceDatasetPath(dataset, year)

    //Guard clauses
    if (!source_path || !fs.existsSync(source_path))
      return false

    //Function body
    cache_key = `${dataset}::${source_path}`
    current_mtime = AtlasBordersService.getSourceMtime(dataset, year)
    last_mtime = last_known_source_mtimes.get(cache_key)

    if (last_mtime === undefined) {
      last_known_source_mtimes.set(cache_key, current_mtime)
      void AtlasBordersService.purgeStaleDiskCachesAsync(dataset)
    } else if (current_mtime !== last_mtime) {
      is_stale = true
    }

    if (isNaissanceCacheStale(source_path))
      is_stale = true

    last_known_source_mtimes.set(cache_key, current_mtime)

    if (is_stale) {
      console.log(`[AtlasBordersService] Detected update to ${path.basename(source_path)} (mtime: ${current_mtime}). Automatically invalidating caches...`)
      AtlasBordersService.clearCacheForDataset(dataset, source_path)
      if (dataset === 'defacto_borders' || dataset === 'dejure_borders')
        ensureSubadminFreshness(dataset, { force: true })
    }

    //Return statement
    return is_stale
  }

  /**
   * Resolves the primary source filesystem path for a historical border dataset.
   *
   * @param {string} arg0_dataset
   * @param {number} [arg1_year]
   *
   * @returns {string | null}
   */
  static getSourceDatasetPath (arg0_dataset: string, arg1_year?: number): string | null {
    //Convert from parameters
    let dataset = normaliseBorderDatasetId(arg0_dataset, 'dejure_borders')
    let year = arg1_year

    //Declare local instance variables
    let dataset_paths = AtlasBordersService.getDatasetPaths()

    //Function body
    if (dataset === 'defacto_borders') {
      if (fs.existsSync(dataset_paths.defactoNaissancePath))
        return dataset_paths.defactoNaissancePath

      if (year !== undefined && fs.existsSync(dataset_paths.detailedDir)) {
        let slice = defacto_borders_slices.find((arg0_s) =>
          year >= arg0_s.domain[0] && (year < arg0_s.domain[1] || arg0_s.domain[1] === 2026)
        )
        if (!slice)
          slice = year < -3500 ? defacto_borders_slices[0] : defacto_borders_slices[defacto_borders_slices.length - 1]

        let slice_path = path.join(dataset_paths.detailedDir, slice.file)
        if (fs.existsSync(slice_path))
          return slice_path
      }

      return dataset_paths.defactoNaissancePath
    }

    //Return statement
    return dataset_paths.dejureNaissancePath || dataset_paths.naissancePath || null
  }

  /**
   * Resolves the last-modified timestamp of the source .naissance file for a dataset.
   *
   * @param {string} arg0_dataset
   * @param {number} [arg1_year]
   *
   * @returns {number}
   */
  static getSourceMtime (arg0_dataset: string, arg1_year?: number): number {
    //Convert from parameters
    let dataset = arg0_dataset
    let year = arg1_year

    //Guard clauses
    let ttl_ms = getOptimisationConfig().config.atlas_subadmin_scaling?.source_mtime_ttl_ms ?? 30000
    let ttl_key = dataset
    let now_ms = Date.now()
    let ttl_hit = source_mtime_ttl_cache.get(ttl_key)
    if (ttl_hit && (now_ms - ttl_hit.checked_ms) < ttl_ms)
      return ttl_hit.mtime

    //Declare local instance variables
    let defines = FilepathDefines.get()
    let max_mtime = 0
    let sidecar_paths = [defines.filepaths.stadester_coords, defines.filepaths.stadester_capitals, defines.filepaths.stadester_metadata]
    let source_path = AtlasBordersService.getSourceDatasetPath(dataset, year)

    //Function body
    if (source_path)
      max_mtime = Math.max(max_mtime, getNaissanceFileMtime(source_path))
    for (let i = 0; i < sidecar_paths.length; i++) {
      let fp = sidecar_paths[i]
      if (fp && fs.existsSync(fp))
        max_mtime = Math.max(max_mtime, fs.statSync(fp).mtimeMs)
    }

    source_mtime_ttl_cache.set(ttl_key, { checked_ms: now_ms, mtime: max_mtime })

    //Return statement
    return max_mtime
  }

  /**
   * Purges disk cache files in cacheDir that are older than their corresponding .naissance source file.
   *
   * @param {string} [arg0_dataset]
   *
   * @returns {number} The count of deleted stale cache files.
   */
  static purgeStaleDiskCaches (arg0_dataset?: string): number {
    //Convert from parameters
    let target_dataset = arg0_dataset ? normaliseBorderDatasetId(arg0_dataset, 'dejure_borders') : undefined

    //Declare local instance variables
    let cache_dir = AtlasBordersService.getDatasetPaths().cacheDir
    let purged_count = 0

    //Guard clauses
    if (!fs.existsSync(cache_dir))
      return 0

    //Function body
    try {
      let files = fs.readdirSync(cache_dir)
      for (let i = 0; i < files.length; i++) {
        let f = files[i]
        if (!f.startsWith('borders_') || !f.endsWith('.json'))
          continue

        let file_path = path.join(cache_dir, f)
        let is_meta_file = f.startsWith('borders_meta_')
        let stripped = is_meta_file
          ? f.replace(/^borders_meta_/, '')
          : f.replace(/^borders_/, '')
        let parts = stripped.replace(/\.json$/, '').split('_')
        let file_year = parts.length > 1 ? Number(parts[parts.length - 1]) : undefined
        let ds = parts.slice(0, parts.length - 1).join('_')

        if (target_dataset && ds !== target_dataset)
          continue

        let source_mtime = AtlasBordersService.getSourceMtime(ds, file_year)
        if (source_mtime > 0) {
          let stat = fs.statSync(file_path)
          if (stat.mtimeMs < source_mtime) {
            try {
              fs.unlinkSync(file_path)
              purged_count++
            } catch {}
          }
        }
      }
    } catch (arg0_err) {
      console.warn('[AtlasBordersService] Error purging stale disk caches:', arg0_err)
    }

    if (purged_count > 0)
      console.log(`[AtlasBordersService] Purged ${purged_count} stale border disk cache file(s).`)

    //Return statement
    return purged_count
  }

  /**
   * Non-blocking asynchronous counterpart to `purgeStaleDiskCaches` so first requests never stall on directory scans.
   *
   * @param {string} [arg0_dataset]
   *
   * @returns {Promise<number>}
   */
  static async purgeStaleDiskCachesAsync (arg0_dataset?: string): Promise<number> {
    let target_dataset = arg0_dataset ? normaliseBorderDatasetId(arg0_dataset, 'dejure_borders') : undefined
    let cache_dir = AtlasBordersService.getDatasetPaths().cacheDir
    let purged_count = 0

    try {
      let files = await fsp.readdir(cache_dir)
      for (let i = 0; i < files.length; i++) {
        let f = files[i]
        if (!f.startsWith('borders_') || !f.endsWith('.json'))
          continue
        let file_path = path.join(cache_dir, f)
        let is_meta_file = f.startsWith('borders_meta_')
        let stripped = is_meta_file ? f.replace(/^borders_meta_/, '') : f.replace(/^borders_/, '')
        let parts = stripped.replace(/\.json$/, '').split('_')
        let file_year = parts.length > 1 ? Number(parts[parts.length - 1]) : undefined
        let ds = parts.slice(0, parts.length - 1).join('_')
        if (target_dataset && ds !== target_dataset)
          continue
        let source_mtime = AtlasBordersService.getSourceMtime(ds, file_year)
        if (source_mtime > 0) {
          let stat = await fsp.stat(file_path).catch(() => null)
          if (stat && stat.mtimeMs < source_mtime) {
            await fsp.unlink(file_path).catch(() => {})
            purged_count++
          }
        }
      }
    } catch {
      //Ignore missing directory or race on cleanup
    }
    return purged_count
  }
}
