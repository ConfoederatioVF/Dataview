import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { isSubadminBorderDatasetId } from '../framework/geopng/types.ts'
import { FilepathDefines } from './filepath_defines.ts'
import { UfDate, type UfDateObject } from '../framework/utils/uf_date.ts'
import type { HistoricalBorderFeature, HistoricalBorderKeyframe, HistoricalBordersResponse } from './AtlasBordersService.ts'

let MAX_TILE_CACHE = 400
let cached_level_indices: Record<string, { entity_count: number; rows: any[]; tile_deg: number }> = {}
let cached_sources_map: Record<string, string> | null = null
let cached_sources_mtime: number = 0
let cached_tiles_lru = new Map<string, any[]>()

export interface SubadminQueryOptions {
  bbox?: [number, number, number, number]
  dataset: string
  day?: number
  minZoomAdm0?: number
  minZoomAdm1?: number
  minZoomAdm2?: number
  minZoomAdm3?: number
  month?: number
  zoom?: number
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
 * Resolves subadmin source cache directory.
 *
 * @returns {string}
 */
function getSubadminCacheRoot (): string {
  let defines = FilepathDefines.get()
  return path.join(defines.root_folders.l_atlas, 'cache', 'subadmin')
}

/**
 * Loads merged semicolon-delimited citation dictionary (subadmin_sources.json).
 *
 * @returns {Record<string, string>}
 */
export function getSubadminSourcesMap (): Record<string, string> {
  let fp = path.join(getSubadminCacheRoot(), 'subadmin_sources.json')
  if (!fs.existsSync(fp)) {
    cached_sources_map = {}
    cached_sources_mtime = 0
    return cached_sources_map
  }
  try {
    let mtime = fs.statSync(fp).mtimeMs
    if (cached_sources_map && mtime === cached_sources_mtime)
      return cached_sources_map
    let parsed = JSON.parse(fs.readFileSync(fp, 'utf8'))
    cached_sources_map = parsed.sources || {}
    cached_sources_mtime = mtime
  } catch {
    cached_sources_map = {}
    cached_sources_mtime = 0
  }
  return cached_sources_map!
}

/**
 * Resolves numeric/semicolon source IDs into deduplicated MLA-9 Markdown citation strings.
 *
 * @param {string | number} [arg0_raw_source]
 *
 * @returns {string[]}
 */
export function resolveSubadminSourceCitations (arg0_raw_source?: string | number): string[] {
  if (arg0_raw_source === undefined || arg0_raw_source === null)
    return []
  let dict = getSubadminSourcesMap()
  let ids = String(arg0_raw_source).split(';').map((arg0_s) => arg0_s.trim()).filter(Boolean)
  let out: string[] = []
  let seen = new Set<string>()
  for (let i = 0; i < ids.length; i++) {
    let citation = dict[ids[i]] || ids[i]
    if (!seen.has(citation)) {
      seen.add(citation)
      out.push(citation)
    }
  }
  return out
}

/**
 * Clears in-memory subadmin indices and tile LRU caches.
 *
 * @returns {void}
 */
export function clearSubadminCache (): void {
  cached_sources_map = null
  cached_sources_mtime = 0
  cached_level_indices = {}
  cached_tiles_lru.clear()
}

/**
 * Selects LOD directory tier from Deck.gl zoom level.
 *
 * @param {number} [arg0_zoom=2]
 *
 * @returns {'lod0' | 'lod1' | 'lod2'}
 */
function resolveLodTier (arg0_zoom: number = 2): 'lod0' | 'lod1' | 'lod2' {
  if (arg0_zoom >= 7)
    return 'lod2'
  if (arg0_zoom >= 4)
    return 'lod1'
  return 'lod0'
}

/**
 * Loads level tile index JSON (lazy cached in memory).
 *
 * @param {'adm1' | 'adm2' | 'adm3'} arg0_level
 *
 * @returns {{ entity_count: number; rows: any[]; tile_deg: number } | null}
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
 * Loads a single gzipped spatial tile with bounded LRU eviction.
 *
 * @param {'adm1' | 'adm2' | 'adm3'} arg0_level
 * @param {'lod0' | 'lod1' | 'lod2'} arg1_lod
 * @param {string} arg2_tile_key
 *
 * @returns {any[]}
 */
function loadLevelTile (
  arg0_level: 'adm1' | 'adm2' | 'adm3',
  arg1_lod: 'lod0' | 'lod1' | 'lod2',
  arg2_tile_key: string
): any[] {
  let key = `${arg0_level}|${arg1_lod}|${arg2_tile_key}`
  if (cached_tiles_lru.has(key))
    return cached_tiles_lru.get(key)!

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
 * Computes tile keys intersecting a viewport bbox (full globe if bbox omitted).
 *
 * @param {[number, number, number, number] | undefined} arg0_bbox
 * @param {number} arg1_tile_deg
 *
 * @returns {string[]}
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
 * Queries one compiled subadmin level (`adm1` | `adm2` | `adm3`) at a timestamp & viewport bbox.
 *
 * @param {'adm1' | 'adm2' | 'adm3'} arg0_level
 * @param {number} arg1_ts
 * @param {[number, number, number, number] | undefined} arg2_bbox
 * @param {number} arg3_zoom
 * @param {(arg0_sid: number) => any} [arg4_get_state_by_id]
 *
 * @returns {HistoricalBorderFeature[]}
 */
function querySubadminLevel (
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

      //Locate active keyframe snapshot at target timestamp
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

      let kf_summary: HistoricalBorderKeyframe[] = kfs.map((arg0_kf: any) => {
        let d = UfDate.convertTimestampToDate(arg0_kf.start_ts ?? arg0_kf.ts ?? 0)
        return {
          date: UfDate.formatDate(d),
          day: d.day,
          label: UfDate.formatDate(d),
          month: d.month,
          properties: {
            ...arg0_kf.props,
            resolved_sources: resolveSubadminSourceCitations(arg0_kf.props?.source),
          },
          timestamp: arg0_kf.start_ts ?? arg0_kf.ts,
          year: d.year,
        }
      })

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
 * Main entrypoint for querying subadmin & Unified ADM0-ADM3 borders from compiled spatial-temporal cache
 * (merging de facto ADM0 polities in Unified mode).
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
  let date_obj: UfDateObject = (opts.day !== undefined && opts.month !== undefined)
    ? { day: opts.day, hour: 0, minute: 0, month: opts.month, year: Math.floor(arg0_year) }
    : (arg0_year !== Math.floor(arg0_year)
      ? UfDate.fromFractionalYear(arg0_year)
      : { day: 1, hour: 0, minute: 0, month: 1, year: arg0_year })

  let ts = UfDate.getTimestamp(date_obj)
  let ds = String(opts.dataset || '').toLowerCase()
  let features: HistoricalBorderFeature[] = []

  if (ds === 'adm1_borders') {
    features = querySubadminLevel('adm1', ts, opts.bbox, zoom, arg2_get_state_by_id)
  } else if (ds === 'adm2_borders') {
    features = querySubadminLevel('adm2', ts, opts.bbox, zoom, arg2_get_state_by_id)
  } else if (ds === 'adm3_borders') {
    features = querySubadminLevel('adm3', ts, opts.bbox, zoom, arg2_get_state_by_id)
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
      features.push(...querySubadminLevel('adm1', ts, opts.bbox, zoom, arg2_get_state_by_id))
    if (zoom >= min_z2)
      features.push(...querySubadminLevel('adm2', ts, opts.bbox, zoom, arg2_get_state_by_id))
    if (zoom >= min_z3)
      features.push(...querySubadminLevel('adm3', ts, opts.bbox, zoom, arg2_get_state_by_id))
  }

  return {
    count: features.length,
    date: UfDate.formatDate(date_obj),
    domain: [-3500, 2026],
    features: features,
    source: 'naissance',
    timestamp: ts,
    year: date_obj.year,
  }
}

/**
 * Fetches keyframe timeline details for a single compiled subadmin entity by composite ID.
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

  return {
    adm_level: level === 'adm1' ? 1 : (level === 'adm2' ? 2 : 3),
    id: ent.id,
    is_subadmin: true,
    keyframes: ent.kfs.map((arg0_kf: any) => {
      let d = UfDate.convertTimestampToDate(arg0_kf.start_ts ?? arg0_kf.ts ?? 0)
      return {
        date: UfDate.formatDate(d),
        day: d.day,
        label: UfDate.formatDate(d),
        month: d.month,
        properties: {
          ...arg0_kf.props,
          resolved_sources: resolveSubadminSourceCitations(arg0_kf.props?.source),
        },
        timestamp: arg0_kf.start_ts ?? arg0_kf.ts,
        year: d.year,
      }
    }),
    name: first_props.name || first_props.endonym || ent.id,
    parent_state_name: parent_state?.name,
    resolved_sources: resolveSubadminSourceCitations(first_props.source),
  }
}
