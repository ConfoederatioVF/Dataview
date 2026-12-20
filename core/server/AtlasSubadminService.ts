import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { isSubadminBorderDatasetId } from '../framework/geopng/types.ts'
import { FilepathDefines } from './filepath_defines.ts'
import { UfDate, type UfDateObject } from '../framework/utils/uf_date.ts'
import type { HistoricalBorderFeature, HistoricalBorderKeyframe, HistoricalBordersResponse } from './AtlasBordersService.ts'
import { buildSubadminKeyframeLabel } from './atlas_naissance_loader.ts'
import {
  clearSubadminBinaryStore,
  getSubadminEntityDetailsV2,
  getSubadminSourcesMapCached,
  isSubadminV2Available,
  resolveSubadminCitationsCached,
} from './atlas_subadmin_store.ts'
import { querySubadminBinaryV2Async, querySubadminGeoJsonV2Async, tryQuerySubadminBinaryV2Sync } from './atlas_subadmin_query.ts'

let MAX_TILE_CACHE = 400
let cached_level_indices: Record<string, { entity_count: number; rows: any[]; tile_deg: number }> = {}
let cached_tiles_lru = new Map<string, any[]>()

export interface SubadminQueryOptions {
  adm0SourceMtime?: number
  bbox?: [number, number, number, number]
  dataset: string
  day?: number
  minZoomAdm0?: number
  minZoomAdm1?: number
  minZoomAdm2?: number
  minZoomAdm3?: number
  month?: number
  signal?: AbortSignal
  zoom?: number
}

/**
 * Resolves a year + optional month/day into a UF date object and GMT+0 timestamp.
 */
function resolveSubadminDateTarget (
  arg0_year: number,
  arg1_day?: number,
  arg2_month?: number
): { date_obj: UfDateObject; ts: number } {
  let date_obj: UfDateObject = (arg1_day !== undefined && arg2_month !== undefined)
    ? { day: arg1_day, hour: 0, minute: 0, month: arg2_month, year: (arg0_year < 0 ? Math.ceil(arg0_year) : Math.floor(arg0_year)) }
    : (arg0_year !== Math.floor(arg0_year)
      ? UfDate.fromFractionalYear(arg0_year)
      : { day: 1, hour: 0, minute: 0, month: 1, year: arg0_year })
  return {
    date_obj,
    ts: UfDate.getTimestamp(date_obj),
  }
}

/**
 * Checks whether a dataset identifier belongs to ADM1, ADM2, ADM3, or Unified ADM0-ADM3 Subadmin layers.
 *
 * @param {string} [arg0_dataset]
 *
 * @returns {boolean}
 */
export function isSubadminDatasetId (arg0_dataset?: string): boolean {
  return isSubadminBorderDatasetId(arg0_dataset)
}

/**
 * Resolves subadmin source cache directory (legacy fallback).
 */
function getSubadminCacheRoot (): string {
  let defines = FilepathDefines.get()
  return path.join(defines.root_folders.l_atlas, 'cache', 'subadmin')
}

/**
 * Loads merged semicolon-delimited citation dictionary using TTL stat cache.
 *
 * @returns {Record<string, string>}
 */
export function getSubadminSourcesMap (): Record<string, string> {
  return getSubadminSourcesMapCached()
}

/**
 * Resolves numeric/semicolon source IDs into deduplicated MLA-9 Markdown citation strings.
 *
 * @param {string | number} [arg0_raw_source]
 *
 * @returns {string[]}
 */
export function resolveSubadminSourceCitations (arg0_raw_source?: string | number): string[] {
  return resolveSubadminCitationsCached(arg0_raw_source)
}

/**
 * Clears in-memory subadmin binary stores, ADM0 binary packs, and legacy tile LRU caches.
 *
 * @returns {void}
 */
export function clearSubadminCache (): void {
  clearSubadminBinaryStore()
  cached_level_indices = {}
  cached_tiles_lru.clear()
}

/**
 * Selects LOD directory tier from Deck.gl zoom level (legacy fallback).
 */
function resolveLodTier (arg0_zoom: number = 2): 'lod0' | 'lod1' | 'lod2' {
  if (arg0_zoom >= 7)
    return 'lod2'
  if (arg0_zoom >= 4)
    return 'lod1'
  return 'lod0'
}

/**
 * Loads legacy level tile index JSON (fallback when subadmin_v2 is absent).
 */
function loadLevelIndex (arg0_level: 'adm1' | 'adm2' | 'adm3'): { entity_count: number; rows: any[]; tile_deg: number } | null {
  if (cached_level_indices[arg0_level])
    return cached_level_indices[arg0_level]
  let idx_path = path.join(getSubadminCacheRoot(), arg0_level, 'index.json')
  if (!fs.existsSync(idx_path))
    return null
  let parsed = JSON.parse(fs.readFileSync(idx_path, 'utf8'))
  cached_level_indices[arg0_level] = parsed
  return parsed
}

/**
 * Loads a single legacy gzipped spatial tile with bounded LRU eviction.
 */
function loadLevelTile (
  arg0_level: 'adm1' | 'adm2' | 'adm3',
  arg1_lod: 'lod0' | 'lod1' | 'lod2',
  arg2_tile_key: string
): any[] {
  let key = `${arg0_level}|${arg1_lod}|${arg2_tile_key}`
  if (cached_tiles_lru.has(key)) {
    let hit = cached_tiles_lru.get(key)!
    cached_tiles_lru.delete(key)
    cached_tiles_lru.set(key, hit)
    return hit
  }

  let tile_path = path.join(getSubadminCacheRoot(), arg0_level, `tiles_${arg1_lod}`, `${arg2_tile_key}.json.gz`)
  if (!fs.existsSync(tile_path))
    return []

  let decoded = JSON.parse(zlib.gunzipSync(fs.readFileSync(tile_path)).toString('utf8'))
  if (cached_tiles_lru.size >= MAX_TILE_CACHE) {
    let oldest = cached_tiles_lru.keys().next().value
    if (oldest)
      cached_tiles_lru.delete(oldest)
  }
  cached_tiles_lru.set(key, decoded)
  return decoded
}

/**
 * Computes tile keys intersecting a viewport bbox (legacy fallback).
 */
function getIntersectingTileKeys (arg0_bbox: [number, number, number, number] | undefined, arg1_tile_deg: number): string[] {
  let bb: [number, number, number, number] = arg0_bbox || [-180, -90, 180, 90]
  let tx0 = Math.floor((Math.max(-180, bb[0]) + 180) / arg1_tile_deg)
  let tx1 = Math.floor((Math.min(179.999, bb[2]) + 180) / arg1_tile_deg)
  let ty0 = Math.floor((Math.max(-90, bb[1]) + 90) / arg1_tile_deg)
  let ty1 = Math.floor((Math.min(89.999, bb[3]) + 90) / arg1_tile_deg)
  let keys: string[] = []
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++)
      keys.push(`${tx}_${ty}`)
  }
  return keys
}

/**
 * Legacy fallback level query (used only when `subadmin_v2` DVSB archive is not compiled).
 */
function querySubadminLevelLegacy (
  arg0_level: 'adm1' | 'adm2' | 'adm3',
  arg1_ts: number,
  arg2_bbox: [number, number, number, number] | undefined,
  arg3_zoom: number,
  arg4_get_state_by_id?: (arg0_sid: number) => any
): HistoricalBorderFeature[] {
  let idx_data = loadLevelIndex(arg0_level)
  if (!idx_data)
    return []

  let lod = resolveLodTier(arg3_zoom)
  let tile_keys = getIntersectingTileKeys(arg2_bbox, idx_data.tile_deg)
  let seen = new Set<string>()
  let features: HistoricalBorderFeature[] = []
  let adm_num = arg0_level === 'adm1' ? 1 : (arg0_level === 'adm2' ? 2 : 3)
  let max_feats = (arg0_level === 'adm3' && !arg2_bbox) ? 4500 : 12000

  for (let t = 0; t < tile_keys.length; t++) {
    if (features.length >= max_feats)
      break
    let entities = loadLevelTile(arg0_level, lod, tile_keys[t])
    for (let i = 0; i < entities.length; i++) {
      let ent = entities[i]
      if (seen.has(ent.id))
        continue
      if (arg1_ts < ent.start_ts || arg1_ts >= ent.end_ts)
        continue
      seen.add(ent.id)

      let kfs = ent.kfs
      let active_kf = null
      for (let k = kfs.length - 1; k >= 0; k--) {
        if (kfs[k].ts <= arg1_ts || (kfs[k].start_ts !== undefined && kfs[k].start_ts <= arg1_ts)) {
          active_kf = kfs[k]
          break
        }
      }
      if (!active_kf || !active_kf.geom_key)
        continue

      let geom = ent.geoms[active_kf.geom_key]
      if (!geom)
        continue

      let props = active_kf.props || {}
      let st_id = props.state_id !== undefined ? Number(props.state_id) : undefined
      let parent_state = (st_id !== undefined && arg4_get_state_by_id) ? arg4_get_state_by_id(st_id) : null
      let resolved_citations = resolveSubadminSourceCitations(props.source)

      let kf_summary: HistoricalBorderKeyframe[] = []
      let prev_geom_key: string | undefined = undefined
      let prev_kf_name = ''
      let prev_kf_parent_state: any = null
      let prev_kf_state_id: number | undefined = undefined
      for (let x = 0; x < kfs.length; x++) {
        let cur_kf = kfs[x]
        let d = UfDate.convertTimestampToDate(cur_kf.start_ts ?? cur_kf.ts ?? 0)
        let cur_props = cur_kf.props || {}
        let cur_sid = cur_props.state_id !== undefined ? Number(cur_props.state_id) : undefined
        let cur_parent = (cur_sid !== undefined && arg4_get_state_by_id) ? arg4_get_state_by_id(cur_sid) : null
        let cur_name = cur_props.name || ''
        let has_geom = Boolean(cur_kf.geom_key)
        let kf_label = buildSubadminKeyframeLabel({
          geom_changed: prev_geom_key !== undefined && cur_kf.geom_key !== prev_geom_key,
          has_geometry: has_geom,
          hidden: cur_props.hidden === true,
          index: x,
          name: cur_name,
          parent_state: cur_parent,
          prev_name: prev_kf_name,
          prev_parent_state: prev_kf_parent_state,
          prev_state_id: prev_kf_state_id,
          state_id: cur_sid,
        })
        kf_summary.push({
          date: UfDate.formatDate(d),
          day: d.day,
          hasGeometry: has_geom,
          label: kf_label,
          month: d.month,
          properties: {
            ...cur_props,
            resolved_sources: resolveSubadminSourceCitations(cur_props.source),
          },
          timestamp: cur_kf.start_ts ?? cur_kf.ts,
          year: d.year,
        })
        prev_geom_key = cur_kf.geom_key
        if (cur_name)
          prev_kf_name = cur_name
        if (cur_sid !== undefined) {
          prev_kf_state_id = cur_sid
          prev_kf_parent_state = cur_parent
        }
      }

      let start_d = UfDate.convertTimestampToDate(ent.start_ts)
      let end_d = ent.end_ts < 999999999990 ? UfDate.convertTimestampToDate(ent.end_ts) : null

      features.push({
        geometry: geom,
        id: ent.id,
        properties: {
          ...props,
          _sanitized: true,
          adm_level: props.adm_level ?? adm_num,
          endDate: end_d ? UfDate.formatDate(end_d) : 'Present',
          endYear: end_d ? end_d.year : 2026,
          id: ent.id,
          is_subadmin: true,
          keyframes: kf_summary,
          name: props.name || props.endonym || ent.id,
          parent_state_name: parent_state?.name || undefined,
          resolved_sources: resolved_citations,
          startDate: UfDate.formatDate(start_d),
          startYear: start_d.year,
          symbol: active_kf.sym || undefined,
        },
        type: 'Feature',
      })
      if (features.length >= max_feats)
        break
    }
  }

  return features
}

/**
 * Synchronous warm fast path for compiled `subadmin_v2` DVSB binary frames (returns `null` if any cache misses).
 *
 * @param {number} arg0_year
 * @param {SubadminQueryOptions} arg1_options
 * @param {(arg0_sid: number) => any} [arg2_get_state_by_id]
 *
 * @returns {Buffer | null}
 */
export function tryGetSubadminBordersBinarySync (
  arg0_year: number,
  arg1_options: SubadminQueryOptions,
  arg2_get_state_by_id?: (arg0_sid: number) => any,
  arg3_get_full_state_by_id?: (arg0_sid: number) => any
): Buffer | null {
  let opts = arg1_options
  let { date_obj, ts } = resolveSubadminDateTarget(arg0_year, opts.day, opts.month)
  return tryQuerySubadminBinaryV2Sync({
    bbox: opts.bbox,
    dataset: String(opts.dataset || '').toLowerCase(),
    dateObj: date_obj,
    getFullStateById: arg3_get_full_state_by_id || arg2_get_state_by_id,
    getStateById: arg2_get_state_by_id,
    minZoomAdm0: opts.minZoomAdm0,
    minZoomAdm1: opts.minZoomAdm1,
    minZoomAdm2: opts.minZoomAdm2,
    minZoomAdm3: opts.minZoomAdm3,
    ts,
    zoom: opts.zoom ?? 2,
  })
}

/**
 * Asynchronously queries compiled `subadmin_v3` / `subadmin_v2` DVSB binary archive into a zero-JSON `DVSB` Buffer.
 *
 * @param {number} arg0_year
 * @param {SubadminQueryOptions} arg1_options
 * @param {(arg0_sid: number) => any} [arg2_get_state_by_id]
 * @param {() => Promise<HistoricalBorderFeature[]> | HistoricalBorderFeature[]} [arg3_get_adm0_features]
 * @param {(arg0_sid: number) => any} [arg4_get_full_state_by_id]
 *
 * @returns {Promise<Buffer>}
 */
export async function getSubadminBordersBinaryAsync (
  arg0_year: number,
  arg1_options: SubadminQueryOptions,
  arg2_get_state_by_id?: (arg0_sid: number) => any,
  arg3_get_adm0_features?: () => Promise<HistoricalBorderFeature[]> | HistoricalBorderFeature[],
  arg4_get_full_state_by_id?: (arg0_sid: number) => any
): Promise<Buffer> {
  let opts = arg1_options
  let { date_obj, ts } = resolveSubadminDateTarget(arg0_year, opts.day, opts.month)
  let zoom = opts.zoom ?? 2
  let ds = String(opts.dataset || '').toLowerCase()

  return querySubadminBinaryV2Async({
    adm0Provider: ((ds === 'adm_unified_borders' || ds === 'subadmin_borders') && zoom >= (opts.minZoomAdm0 ?? 0))
      ? arg3_get_adm0_features
      : undefined,
    adm0SourceMtime: opts.adm0SourceMtime,
    bbox: opts.bbox,
    dataset: ds,
    dateObj: date_obj,
    getFullStateById: arg4_get_full_state_by_id || arg2_get_state_by_id,
    getStateById: arg2_get_state_by_id,
    minZoomAdm0: opts.minZoomAdm0,
    minZoomAdm1: opts.minZoomAdm1,
    minZoomAdm2: opts.minZoomAdm2,
    minZoomAdm3: opts.minZoomAdm3,
    signal: opts.signal,
    ts,
    zoom,
  })
}

/**
 * Asynchronously queries subadmin & Unified ADM0-ADM3 borders as GeoJSON (using DVSB v2 when available).
 *
 * @param {number} arg0_year
 * @param {SubadminQueryOptions} arg1_options
 * @param {(arg0_sid: number) => any} [arg2_get_state_by_id]
 * @param {() => HistoricalBorderFeature[]} [arg3_get_adm0_features]
 *
 * @returns {Promise<HistoricalBordersResponse>}
 */
export async function getSubadminBordersAtYearAsync (
  arg0_year: number,
  arg1_options: SubadminQueryOptions,
  arg2_get_state_by_id?: (arg0_sid: number) => any,
  arg3_get_adm0_features?: () => HistoricalBorderFeature[]
): Promise<HistoricalBordersResponse> {
  if (!isSubadminV2Available())
    return getSubadminBordersAtYear(arg0_year, arg1_options, arg2_get_state_by_id, arg3_get_adm0_features)

  let opts = arg1_options
  let { date_obj, ts } = resolveSubadminDateTarget(arg0_year, opts.day, opts.month)
  let zoom = opts.zoom ?? 2
  let ds = String(opts.dataset || '').toLowerCase()
  let adm0_features = (
    (ds === 'adm_unified_borders' || ds === 'subadmin_borders') &&
    zoom >= (opts.minZoomAdm0 ?? 0) &&
    arg3_get_adm0_features
  )
    ? arg3_get_adm0_features()
    : undefined

  let features = await querySubadminGeoJsonV2Async({
    adm0Features: adm0_features,
    bbox: opts.bbox,
    dataset: ds,
    dateObj: date_obj,
    getFullStateById: arg2_get_state_by_id,
    getStateById: arg2_get_state_by_id,
    minZoomAdm0: opts.minZoomAdm0,
    minZoomAdm1: opts.minZoomAdm1,
    minZoomAdm2: opts.minZoomAdm2,
    minZoomAdm3: opts.minZoomAdm3,
    signal: opts.signal,
    ts,
    zoom,
  })

  return {
    count: features.length,
    date: UfDate.formatDate(date_obj),
    domain: [-3500, 2026],
    features,
    source: 'naissance',
    timestamp: ts,
    year: date_obj.year,
  }
}

/**
 * Synchronous legacy subadmin query (fallback for callers invoking `getBordersAtYear` synchronously).
 *
 * @param {number} arg0_year
 * @param {SubadminQueryOptions} arg1_options
 * @param {(arg0_sid: number) => any} [arg2_get_state_by_id]
 * @param {() => HistoricalBorderFeature[]} [arg3_get_adm0_features]
 *
 * @returns {HistoricalBordersResponse}
 */
export function getSubadminBordersAtYear (
  arg0_year: number,
  arg1_options: SubadminQueryOptions,
  arg2_get_state_by_id?: (arg0_sid: number) => any,
  arg3_get_adm0_features?: () => HistoricalBorderFeature[]
): HistoricalBordersResponse {
  let opts = arg1_options
  let zoom = opts.zoom ?? 2
  let { date_obj, ts } = resolveSubadminDateTarget(arg0_year, opts.day, opts.month)
  let ds = String(opts.dataset || '').toLowerCase()
  let features: HistoricalBorderFeature[] = []

  if (ds === 'adm1_borders') {
    features = querySubadminLevelLegacy('adm1', ts, opts.bbox, zoom, arg2_get_state_by_id)
  } else if (ds === 'adm2_borders') {
    features = querySubadminLevelLegacy('adm2', ts, opts.bbox, zoom, arg2_get_state_by_id)
  } else if (ds === 'adm3_borders') {
    features = querySubadminLevelLegacy('adm3', ts, opts.bbox, zoom, arg2_get_state_by_id)
  } else if (ds === 'adm_unified_borders' || ds === 'subadmin_borders') {
    let min_z0 = opts.minZoomAdm0 ?? 0
    let min_z1 = opts.minZoomAdm1 ?? 0
    let min_z2 = opts.minZoomAdm2 ?? 3.5
    let min_z3 = opts.minZoomAdm3 ?? 6.0

    if (zoom >= min_z0 && arg3_get_adm0_features) {
      let adm0_all = arg3_get_adm0_features()
      let bb = opts.bbox
      for (let i = 0; i < adm0_all.length; i++) {
        let feat = adm0_all[i]
        if (bb && Array.isArray(feat.bbox) && feat.bbox.length >= 4) {
          if (feat.bbox[2] < bb[0] || feat.bbox[0] > bb[2] || feat.bbox[3] < bb[1] || feat.bbox[1] > bb[3])
            continue
        }
        features.push({
          ...feat,
          properties: {
            ...feat.properties,
            adm_level: 0,
            is_subadmin: false,
          },
        })
      }
    }
    if (zoom >= min_z1)
      features.push(...querySubadminLevelLegacy('adm1', ts, opts.bbox, zoom, arg2_get_state_by_id))
    if (zoom >= min_z2)
      features.push(...querySubadminLevelLegacy('adm2', ts, opts.bbox, zoom, arg2_get_state_by_id))
    if (zoom >= min_z3)
      features.push(...querySubadminLevelLegacy('adm3', ts, opts.bbox, zoom, arg2_get_state_by_id))
  }

  return {
    count: features.length,
    date: UfDate.formatDate(date_obj),
    domain: [-3500, 2026],
    features,
    source: 'naissance',
    timestamp: ts,
    year: date_obj.year,
  }
}

/**
 * Fetches keyframe timeline details for a single subadmin entity by ID (`O(1)` in v2, tile fallback in v1).
 *
 * @param {string} arg0_entity_id
 * @param {(arg0_sid: number) => any} [arg1_get_state_by_id]
 *
 * @returns {any | null}
 */
export function getSubadminEntityDetails (
  arg0_entity_id: string,
  arg1_get_state_by_id?: (arg0_sid: number) => any
): any | null {
  if (isSubadminV2Available()) {
    let v2_res = getSubadminEntityDetailsV2(arg0_entity_id, arg1_get_state_by_id)
    if (v2_res)
      return v2_res
  }

  let clean_id = String(arg0_entity_id || '').replace(/^naissance_/, '')
  let level: 'adm1' | 'adm2' | 'adm3' | null = clean_id.startsWith('adm1_')
    ? 'adm1'
    : clean_id.startsWith('adm2_')
      ? 'adm2'
      : clean_id.startsWith('adm3_')
        ? 'adm3'
        : null
  if (!level)
    return null

  let idx_data = loadLevelIndex(level)
  if (!idx_data)
    return null

  let row = idx_data.rows.find((arg0_r: any) => arg0_r[0] === clean_id)
  if (!row)
    return null

  let tile_keys: string[] = row[7] || []
  if (tile_keys.length === 0)
    return null

  let entities = loadLevelTile(level, 'lod0', tile_keys[0])
  let ent = entities.find((arg0_e: any) => arg0_e.id === clean_id)
  if (!ent)
    return null

  let first_props = ent.kfs[0]?.props || {}
  let st_id = first_props.state_id !== undefined ? Number(first_props.state_id) : undefined
  let parent_state = (st_id !== undefined && arg1_get_state_by_id) ? arg1_get_state_by_id(st_id) : null

  let tile_kfs: HistoricalBorderKeyframe[] = []
  let prev_geom_key: string | undefined = undefined
  let prev_kf_name = ''
  let prev_kf_parent_state: any = null
  let prev_kf_state_id: number | undefined = undefined
  for (let x = 0; x < ent.kfs.length; x++) {
    let cur_kf = ent.kfs[x]
    let d = UfDate.convertTimestampToDate(cur_kf.start_ts ?? cur_kf.ts ?? 0)
    let cur_props = cur_kf.props || {}
    let cur_sid = cur_props.state_id !== undefined ? Number(cur_props.state_id) : undefined
    let cur_parent = (cur_sid !== undefined && arg1_get_state_by_id) ? arg1_get_state_by_id(cur_sid) : null
    let cur_name = cur_props.name || ''
    let has_geom = Boolean(cur_kf.geom_key)
    let kf_label = buildSubadminKeyframeLabel({
      geom_changed: prev_geom_key !== undefined && cur_kf.geom_key !== prev_geom_key,
      has_geometry: has_geom,
      hidden: cur_props.hidden === true,
      index: x,
      name: cur_name,
      parent_state: cur_parent,
      prev_name: prev_kf_name,
      prev_parent_state: prev_kf_parent_state,
      prev_state_id: prev_kf_state_id,
      state_id: cur_sid,
    })
    tile_kfs.push({
      date: UfDate.formatDate(d),
      day: d.day,
      hasGeometry: has_geom,
      label: kf_label,
      month: d.month,
      properties: {
        ...cur_props,
        resolved_sources: resolveSubadminSourceCitations(cur_props.source),
      },
      timestamp: cur_kf.start_ts ?? cur_kf.ts,
      year: d.year,
    })
    prev_geom_key = cur_kf.geom_key
    if (cur_name)
      prev_kf_name = cur_name
    if (cur_sid !== undefined) {
      prev_kf_state_id = cur_sid
      prev_kf_parent_state = cur_parent
    }
  }

  return {
    adm_level: level === 'adm1' ? 1 : (level === 'adm2' ? 2 : 3),
    id: ent.id,
    is_subadmin: true,
    keyframes: tile_kfs,
    name: first_props.name || first_props.endonym || ent.id,
    parent_state_name: parent_state?.name,
    resolved_sources: resolveSubadminSourceCitations(first_props.source),
  }
}
