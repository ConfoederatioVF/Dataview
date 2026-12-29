/**
 * Lossless full-session Map Settings JSON Import/Export & strict schema validation.
 *
 * Captures and restores the complete Confoederatio Dataview map state across sessions,
 * combining both `localStorage` state (primary settings blob + legacy Dataview storage keys)
 * and URL state (canonical semantic path, short hash, exact full-precision camera,
 * timeline year/`Now` lock, selected countries, and UI visibility).
 *
 * Schema: `dataview_map_settings_v1`
 *
 * @module core/framework/utils/map_settings_io
 */

import type { SupportedLocale } from '@localisation'
import type { ProjectionType } from '../geopng/types.ts'
import { UfDate } from './uf_date.ts'
import {
  HASH_TOKEN_REGEX,
  parseUrlState,
  type ParsedUrlState,
  type UrlCameraState,
} from './url_state.ts'
import { normaliseAngle, normaliseLongitude } from './url_state_codec.ts'
import {
  LEGACY_STORAGE_KEYS,
  USER_SETTINGS_STORAGE_KEY,
  getAccessibleLocalStorage,
  readLocalStorageItem,
  removeLocalStorageItem,
  sanitisePersistedUserSettings,
  writeLocalStorageItem,
  type PersistedUserSettings,
} from './user_settings_storage.ts'

export interface MapSettingsUrlStatePayload {
  camera?: UrlCameraState
  hash?: string
  hashPath?: string
  isNow?: boolean
  selectedCountryKeys?: string[]
  semanticPath: string
  timelineYear?: number
  uiVisible?: boolean
}

export interface MapSettingsRuntimeStatePayload {
  analyticsOpen?: boolean
  camerasByProjection?: Partial<Record<ProjectionType, UrlCameraState>>
  drawnPolygonPoints?: [number, number][]
  infoPanelOpen?: boolean
  isSchedulerOpen?: boolean
  legendOpacity?: number
  legendSubtitle?: string
  legendTitle?: string
  locale?: SupportedLocale
  rsnaPinnedTerritoryIds?: string[]
  rsnaSelectedTerritoryId?: string | null
  selectedCityKey?: string | null
}

export interface DataviewMapSettingsExportV1 {
  exportedAt: string
  localStorage: {
    legacyKeys: Record<string, string>
    userSettings: PersistedUserSettings
  }
  runtimeState?: MapSettingsRuntimeStatePayload
  schema: 'dataview_map_settings_v1'
  urlState: MapSettingsUrlStatePayload
  version: 1
}

export interface BuildMapSettingsExportOptions {
  camera: UrlCameraState
  isNow: boolean
  legacyKeysOverride?: Record<string, string>
  runtimeState?: MapSettingsRuntimeStatePayload
  selectedCountryKeys: string[]
  shareLinks: {
    hash?: string
    hashPath?: string
    semanticPath: string
  }
  timelineYear: number
  uiVisible: boolean
  userSettings: PersistedUserSettings
}

export interface ParsedMapSettingsImport {
  explicitUrlCamera?: Partial<UrlCameraState>
  hasLocalStorage: boolean
  hasUrlState: boolean
  legacyKeys: Record<string, string>
  legacyKeysPresent: boolean
  parsedUrlState: ParsedUrlState
  runtimeState: MapSettingsRuntimeStatePayload
  semanticPath: string
  semanticUrlCamera?: Partial<UrlCameraState>
  urlHash?: string
  userSettings: PersistedUserSettings | null
}

export interface MapSettingsImportResult {
  data?: ParsedMapSettingsImport
  error?: string
}

export let MAP_SETTINGS_EXPORT_SCHEMA = 'dataview_map_settings_v1'

let BOOLEAN_LEGACY_KEYS = new Set<string>([
  'dataview_polity_desc_collapsed',
  'dataview_polity_info_collapsed',
  'dataview_polity_keyframes_collapsed',
  'dataview_sources_collapsed',
])
let EXCLUDED_LEGACY_KEYS = new Set<string>([
  '__dataview_ls_probe__',
  'dataview_url_hash_cache_v1',
  USER_SETTINGS_STORAGE_KEY,
])
let NUMERIC_LEGACY_KEY_BOUNDS: Record<string, { max: number; min: number }> = {
  dataview_analytics_height: { max: 1000, min: 280 },
  dataview_analytics_width: { max: 1200, min: 380 },
  dataview_mapmodes_height: { max: 900, min: 260 },
  dataview_mapmodes_width: { max: 800, min: 280 },
  dataview_settings_drawer_height_rem: { max: 80, min: 12.5 },
}
let VALID_LOCALES = new Set<string>(['de', 'en-GB', 'fr'])
let VALID_PROJECTION_NAMES: ProjectionType[] = ['EqualEarth', 'Equirectangular', 'Globe', 'Mercator']


/**
 * Writes imported legacy Dataview `localStorage` keys and optionally removes any omitted
 * known legacy keys so stale panel widths or collapse flags do not leak across sessions.
 *
 * @param {Record<string, string>} arg0_legacy_keys
 * @param {boolean} [arg1_clear_omitted=true]
 *
 * @returns {boolean}
 */
export function applyLegacyStorageSnapshot (
  arg0_legacy_keys: Record<string, string>,
  arg1_clear_omitted: boolean = true
): boolean {
  //Convert from parameters
  let clear_omitted = Boolean(arg1_clear_omitted)
  let legacy_keys = arg0_legacy_keys || {}

  //Declare local instance variables
  let all_ok = true
  let keys = Object.keys(legacy_keys)

  //Function body
  if (clear_omitted) {
    for (let i = 0; i < LEGACY_STORAGE_KEYS.length; i++) {
      let known_key = LEGACY_STORAGE_KEYS[i]
      if (!Object.prototype.hasOwnProperty.call(legacy_keys, known_key)) {
        if (!removeLocalStorageItem(known_key))
          all_ok = false
      }
    }
  }

  for (let i = 0; i < keys.length; i++) {
    let k = keys[i]
    if (!writeLocalStorageItem(k, legacy_keys[k]))
      all_ok = false
  }

  //Return statement
  return all_ok
}


/**
 * Builds a complete, lossless `dataview_map_settings_v1` export object from live App state,
 * `localStorage`, and URL state.
 *
 * @param {BuildMapSettingsExportOptions} arg0_options
 *
 * @returns {DataviewMapSettingsExportV1}
 */
export function buildMapSettingsExport (
  arg0_options: BuildMapSettingsExportOptions
): DataviewMapSettingsExportV1 {
  //Convert from parameters
  let opts = arg0_options

  //Declare local instance variables
  let active_locale = opts.runtimeState?.locale
  let legacy_keys = opts.legacyKeysOverride
    ? sanitiseLegacyKeysMap(opts.legacyKeysOverride)
    : collectLegacyStorageSnapshot(active_locale)
  let runtime_state: MapSettingsRuntimeStatePayload = {}
  let url_state: MapSettingsUrlStatePayload = {
    camera: {
      bearing: Number.isFinite(opts.camera.bearing) ? normaliseAngle(opts.camera.bearing!) : 0,
      lat: Number.isFinite(opts.camera.lat) ? Math.max(-90, Math.min(90, opts.camera.lat)) : 20,
      lng: Number.isFinite(opts.camera.lng) ? normaliseLongitude(opts.camera.lng) : 0,
      pitch: Number.isFinite(opts.camera.pitch) ? Math.max(0, Math.min(85, opts.camera.pitch!)) : 0,
      zoom: Number.isFinite(opts.camera.zoom) ? Math.max(0, Math.min(18, opts.camera.zoom)) : 0.95,
    },
    ...(opts.shareLinks.hash ? { hash: opts.shareLinks.hash } : {}),
    ...(opts.shareLinks.hashPath ? { hashPath: opts.shareLinks.hashPath } : {}),
    isNow: Boolean(opts.isNow),
    selectedCountryKeys: Array.isArray(opts.selectedCountryKeys)
      ? opts.selectedCountryKeys.filter((arg0_k) => typeof arg0_k === 'string' && arg0_k.trim().length > 0)
      : [],
    semanticPath: String(opts.shareLinks.semanticPath || '/'),
    timelineYear: Number.isFinite(opts.timelineYear) ? opts.timelineYear : 1950,
    uiVisible: Boolean(opts.uiVisible),
  }

  //Function body
  if (opts.runtimeState) {
    if (typeof opts.runtimeState.analyticsOpen === 'boolean')
      runtime_state.analyticsOpen = opts.runtimeState.analyticsOpen
    if (opts.runtimeState.camerasByProjection && typeof opts.runtimeState.camerasByProjection === 'object') {
      let clean_cams = sanitiseCamerasByProjection(opts.runtimeState.camerasByProjection)
      if (clean_cams)
        runtime_state.camerasByProjection = clean_cams
    }
    if (Array.isArray(opts.runtimeState.drawnPolygonPoints)) {
      let clean_pts = sanitisePolygonPoints(opts.runtimeState.drawnPolygonPoints)
      if (clean_pts.length >= 3)
        runtime_state.drawnPolygonPoints = clean_pts
    }
    if (typeof opts.runtimeState.infoPanelOpen === 'boolean')
      runtime_state.infoPanelOpen = opts.runtimeState.infoPanelOpen
    if (typeof opts.runtimeState.isSchedulerOpen === 'boolean')
      runtime_state.isSchedulerOpen = opts.runtimeState.isSchedulerOpen
    if (typeof opts.runtimeState.legendOpacity === 'number' && Number.isFinite(opts.runtimeState.legendOpacity))
      runtime_state.legendOpacity = Math.max(0, Math.min(1, opts.runtimeState.legendOpacity))
    if (typeof opts.runtimeState.legendSubtitle === 'string')
      runtime_state.legendSubtitle = opts.runtimeState.legendSubtitle
    if (typeof opts.runtimeState.legendTitle === 'string')
      runtime_state.legendTitle = opts.runtimeState.legendTitle
    if (opts.runtimeState.locale && VALID_LOCALES.has(opts.runtimeState.locale))
      runtime_state.locale = opts.runtimeState.locale
    if (Array.isArray(opts.runtimeState.rsnaPinnedTerritoryIds)) {
      let clean_pins = sanitiseStringList(opts.runtimeState.rsnaPinnedTerritoryIds, 64, 128)
      if (clean_pins.length > 0)
        runtime_state.rsnaPinnedTerritoryIds = clean_pins
    }
    if (typeof opts.runtimeState.rsnaSelectedTerritoryId === 'string' && opts.runtimeState.rsnaSelectedTerritoryId.trim())
      runtime_state.rsnaSelectedTerritoryId = opts.runtimeState.rsnaSelectedTerritoryId.trim().slice(0, 128)
    if (typeof opts.runtimeState.selectedCityKey === 'string' && opts.runtimeState.selectedCityKey.trim())
      runtime_state.selectedCityKey = opts.runtimeState.selectedCityKey.trim().slice(0, 256)
  }

  //Return statement
  return {
    exportedAt: new Date().toISOString(),
    localStorage: {
      legacyKeys: legacy_keys,
      userSettings: opts.userSettings,
    },
    ...(Object.keys(runtime_state).length > 0 ? { runtimeState: runtime_state } : {}),
    schema: 'dataview_map_settings_v1',
    urlState: url_state,
    version: 1,
  }
}


/**
 * Serialises a complete lossless map settings snapshot into formatted JSON.
 *
 * @param {BuildMapSettingsExportOptions} arg0_options
 *
 * @returns {string}
 */
export function buildMapSettingsExportJson (arg0_options: BuildMapSettingsExportOptions): string {
  //Convert from parameters
  let opts = arg0_options

  //Return statement
  return JSON.stringify(buildMapSettingsExport(opts), null, 2)
}


/**
 * Clamps a numeric candidate to `[arg1_min, arg2_max]`, returning `undefined` if non-finite.
 *
 * @param {any} arg0_raw
 * @param {number} arg1_min
 * @param {number} arg2_max
 *
 * @returns {number | undefined}
 */
function clampFinite (arg0_raw: any, arg1_min: number, arg2_max: number): number | undefined {
  //Convert from parameters
  let max_val = arg2_max
  let min_val = arg1_min
  let raw = arg0_raw

  //Guard clauses
  if (typeof raw !== 'number' || !Number.isFinite(raw))
    return undefined

  //Return statement
  return Math.max(min_val, Math.min(max_val, raw))
}


/**
 * Collects all Dataview legacy `localStorage` keys (plus any additional `dataview_*` keys
 * excluding the main settings blob and ephemeral hash caches) in deterministic sorted key order.
 *
 * @param {SupportedLocale} [arg0_active_locale]
 *
 * @returns {Record<string, string>}
 */
export function collectLegacyStorageSnapshot (arg0_active_locale?: SupportedLocale): Record<string, string> {
  //Convert from parameters
  let active_locale = arg0_active_locale

  //Declare local instance variables
  let raw_map: Record<string, string> = {}
  let storage = getAccessibleLocalStorage()

  //Function body
  if (storage) {
    try {
      for (let i = 0; i < storage.length; i++) {
        let key = storage.key(i)
        if (!key || !key.startsWith('dataview_') || EXCLUDED_LEGACY_KEYS.has(key))
          continue
        let val = storage.getItem(key)
        if (typeof val === 'string')
          raw_map[key] = val
      }
    } catch {
      //Fall back to explicit known keys below if enumeration is blocked
    }
  }

  for (let i = 0; i < LEGACY_STORAGE_KEYS.length; i++) {
    let known_key = LEGACY_STORAGE_KEYS[i]
    if (Object.prototype.hasOwnProperty.call(raw_map, known_key))
      continue
    let val = readLocalStorageItem(known_key)
    if (typeof val === 'string')
      raw_map[known_key] = val
  }

  if (active_locale && VALID_LOCALES.has(active_locale))
    raw_map.dataview_locale = active_locale

  //Return statement
  return sanitiseLegacyKeysMap(raw_map)
}


/**
 * Triggers a browser file download of a serialised map settings JSON string.
 *
 * @param {string} arg0_json
 * @param {string} [arg1_filename]
 *
 * @returns {boolean}
 */
export function downloadMapSettingsJson (arg0_json: string, arg1_filename?: string): boolean {
  //Convert from parameters
  let filename = arg1_filename || `dataview_map_settings_${new Date().toISOString().slice(0, 10)}.json`
  let json_str = arg0_json

  //Guard clauses
  if (typeof document === 'undefined' || !json_str)
    return false

  //Function body
  try {
    let blob = new Blob([json_str], { type: 'application/json;charset=utf-8' })
    let url = URL.createObjectURL(blob)
    let anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return true
  } catch (arg0_err) {
    console.error('[MapSettingsIO] Failed to trigger settings JSON download:', arg0_err)
    return false
  }
}


/**
 * Parses, validates, and sanitises an imported full map settings JSON string.
 * Accepts canonical `dataview_map_settings_v1` envelopes as well as standalone
 * `localStorage` (`PersistedUserSettings`) or `urlState` payloads.
 *
 * @param {string} arg0_raw_json
 *
 * @returns {MapSettingsImportResult}
 */
export function parseAndSanitiseMapSettingsImport (arg0_raw_json: string): MapSettingsImportResult {
  //Convert from parameters
  let raw_json = String(arg0_raw_json || '').trim()

  //Guard clauses
  if (!raw_json)
    return { error: 'Empty JSON file.' }

  //Declare local instance variables
  let parsed: any

  //Function body
  try {
    parsed = JSON.parse(raw_json)
  } catch (arg0_err: any) {
    return { error: `Invalid JSON: ${arg0_err?.message || 'syntax error'}` }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return { error: 'Settings file must contain a JSON object.' }

  if (typeof parsed.schema === 'string' && parsed.schema !== MAP_SETTINGS_EXPORT_SCHEMA)
    return { error: `Unsupported settings schema "${parsed.schema}".` }

  //1. Parse and sanitise localStorage section
  let legacy_keys: Record<string, string> = {}
  let legacy_keys_present = false
  let raw_ls = (parsed.localStorage && typeof parsed.localStorage === 'object' && !Array.isArray(parsed.localStorage))
    ? parsed.localStorage
    : null
  let raw_user_settings: any = null

  if (raw_ls) {
    if (raw_ls.userSettings && typeof raw_ls.userSettings === 'object' && !Array.isArray(raw_ls.userSettings))
      raw_user_settings = raw_ls.userSettings
    if (raw_ls.legacyKeys && typeof raw_ls.legacyKeys === 'object' && !Array.isArray(raw_ls.legacyKeys)) {
      legacy_keys = sanitiseLegacyKeysMap(raw_ls.legacyKeys)
      legacy_keys_present = true
    }
  } else if (
    parsed.schema === undefined &&
    parsed.version === 1 &&
    (parsed.display || parsed.borders || parsed.stadester || parsed.visualisation || parsed.activeLayerId !== undefined)
  ) {
    raw_user_settings = parsed
  }

  let user_settings = raw_user_settings ? sanitisePersistedUserSettings(raw_user_settings) : null
  if (user_settings && Object.keys(user_settings).length <= 1)
    user_settings = null

  //2. Parse and sanitise urlState section
  let explicit_url_camera: Partial<UrlCameraState> | undefined = undefined
  let parsed_url_state: ParsedUrlState = {
    hasAnyState: false,
    isDynamicUrl: false,
    isHeadlessExport: false,
    isOgCapture: false,
  }
  let raw_url = (parsed.urlState && typeof parsed.urlState === 'object' && !Array.isArray(parsed.urlState))
    ? parsed.urlState
    : null
  let semantic_path = ''
  let semantic_url_camera: Partial<UrlCameraState> | undefined = undefined
  let url_hash: string | undefined = undefined

  if (raw_url) {
    if (typeof raw_url.semanticPath === 'string') {
      let trimmed_path = raw_url.semanticPath.trim()
      if (trimmed_path.startsWith('/') && trimmed_path.length <= 8192) {
        let q_idx = trimmed_path.indexOf('?')
        let split_pathname = q_idx >= 0 ? (trimmed_path.slice(0, q_idx) || '/') : trimmed_path
        let split_search = q_idx >= 0 ? trimmed_path.slice(q_idx) : ''
        let decoded = parseUrlState(split_pathname, split_search)
        parsed_url_state = {
          ...decoded,
          isHeadlessExport: false,
          isOgCapture: false,
        }
        if (decoded.camera && Object.keys(decoded.camera).length > 0)
          semantic_url_camera = { ...decoded.camera }
        semantic_path = trimmed_path
      }
    }

    if (typeof raw_url.hash === 'string' && HASH_TOKEN_REGEX.test(raw_url.hash.trim()))
      url_hash = raw_url.hash.trim()

    if (raw_url.camera && typeof raw_url.camera === 'object' && !Array.isArray(raw_url.camera)) {
      let cam_explicit: Partial<UrlCameraState> = {}
      let cam_ov: Partial<UrlCameraState> = { ...(parsed_url_state.camera || {}) }
      let c_lat = clampFinite(raw_url.camera.lat, -90, 90)
      let c_lng = (typeof raw_url.camera.lng === 'number' && Number.isFinite(raw_url.camera.lng))
        ? normaliseLongitude(raw_url.camera.lng)
        : undefined
      let c_zoom = clampFinite(raw_url.camera.zoom, 0, 18)
      let c_pitch = clampFinite(raw_url.camera.pitch, 0, 85)
      let c_bearing = (typeof raw_url.camera.bearing === 'number' && Number.isFinite(raw_url.camera.bearing))
        ? normaliseAngle(raw_url.camera.bearing)
        : undefined

      if (c_lat !== undefined) {
        cam_explicit.lat = c_lat
        cam_ov.lat = c_lat
      }
      if (c_lng !== undefined) {
        cam_explicit.lng = c_lng
        cam_ov.lng = c_lng
      }
      if (c_zoom !== undefined) {
        cam_explicit.zoom = c_zoom
        cam_ov.zoom = c_zoom
      }
      if (c_pitch !== undefined) {
        cam_explicit.pitch = c_pitch
        cam_ov.pitch = c_pitch
      }
      if (c_bearing !== undefined) {
        cam_explicit.bearing = c_bearing
        cam_ov.bearing = c_bearing
      }

      if (Object.keys(cam_explicit).length > 0)
        explicit_url_camera = cam_explicit
      if (Object.keys(cam_ov).length > 0) {
        parsed_url_state.camera = cam_ov
        parsed_url_state.hasAnyState = true
      }
    }

    if (typeof raw_url.isNow === 'boolean') {
      parsed_url_state.isNow = raw_url.isNow
      parsed_url_state.hasAnyState = true
      if (raw_url.isNow)
        parsed_url_state.timelineYear = UfDate.getCurrentGmtFractionalYear()
    }

    if (!parsed_url_state.isNow) {
      let t_year = clampFinite(raw_url.timelineYear, -10000, 9999)
      if (t_year !== undefined) {
        parsed_url_state.timelineYear = t_year === 0 ? 1 : t_year
        parsed_url_state.hasAnyState = true
      }
    }

    if (Array.isArray(raw_url.selectedCountryKeys)) {
      let clean_keys: string[] = []
      let seen_keys = new Set<string>()
      for (let i = 0; i < raw_url.selectedCountryKeys.length && clean_keys.length < 256; i++) {
        let raw_k = raw_url.selectedCountryKeys[i]
        if (typeof raw_k !== 'string')
          continue
        let trimmed_k = raw_k.trim().slice(0, 128)
        if (trimmed_k && !seen_keys.has(trimmed_k)) {
          seen_keys.add(trimmed_k)
          clean_keys.push(trimmed_k)
        }
      }
      parsed_url_state.selectedCountryKeys = clean_keys
      if (clean_keys.length > 0)
        parsed_url_state.hasAnyState = true
    }

    if (typeof raw_url.uiVisible === 'boolean') {
      parsed_url_state.display = {
        ...(parsed_url_state.display || {}),
        uiVisible: raw_url.uiVisible,
      }
      parsed_url_state.hasAnyState = true
    }
  }

  //3. Parse and sanitise runtimeState section
  let runtime_state: MapSettingsRuntimeStatePayload = {}
  let raw_rt = (parsed.runtimeState && typeof parsed.runtimeState === 'object' && !Array.isArray(parsed.runtimeState))
    ? parsed.runtimeState
    : null
  if (raw_rt) {
    if (typeof raw_rt.analyticsOpen === 'boolean')
      runtime_state.analyticsOpen = raw_rt.analyticsOpen
    if (raw_rt.camerasByProjection && typeof raw_rt.camerasByProjection === 'object') {
      let clean_cams = sanitiseCamerasByProjection(raw_rt.camerasByProjection)
      if (clean_cams)
        runtime_state.camerasByProjection = clean_cams
    }
    if (Array.isArray(raw_rt.drawnPolygonPoints)) {
      let clean_pts = sanitisePolygonPoints(raw_rt.drawnPolygonPoints)
      if (clean_pts.length >= 3)
        runtime_state.drawnPolygonPoints = clean_pts
    }
    if (typeof raw_rt.infoPanelOpen === 'boolean')
      runtime_state.infoPanelOpen = raw_rt.infoPanelOpen
    if (typeof raw_rt.isSchedulerOpen === 'boolean')
      runtime_state.isSchedulerOpen = raw_rt.isSchedulerOpen
    let leg_op = clampFinite(raw_rt.legendOpacity, 0, 1)
    if (leg_op !== undefined)
      runtime_state.legendOpacity = leg_op
    if (typeof raw_rt.legendSubtitle === 'string')
      runtime_state.legendSubtitle = raw_rt.legendSubtitle.slice(0, 256)
    if (typeof raw_rt.legendTitle === 'string')
      runtime_state.legendTitle = raw_rt.legendTitle.slice(0, 256)
    if (typeof raw_rt.locale === 'string' && VALID_LOCALES.has(raw_rt.locale))
      runtime_state.locale = raw_rt.locale as SupportedLocale
    if (Array.isArray(raw_rt.rsnaPinnedTerritoryIds))
      runtime_state.rsnaPinnedTerritoryIds = sanitiseStringList(raw_rt.rsnaPinnedTerritoryIds, 64, 128)
    if (raw_rt.rsnaSelectedTerritoryId === null)
      runtime_state.rsnaSelectedTerritoryId = null
    else if (typeof raw_rt.rsnaSelectedTerritoryId === 'string' && raw_rt.rsnaSelectedTerritoryId.trim())
      runtime_state.rsnaSelectedTerritoryId = raw_rt.rsnaSelectedTerritoryId.trim().slice(0, 128)
    if (raw_rt.selectedCityKey === null)
      runtime_state.selectedCityKey = null
    else if (typeof raw_rt.selectedCityKey === 'string' && raw_rt.selectedCityKey.trim())
      runtime_state.selectedCityKey = raw_rt.selectedCityKey.trim().slice(0, 256)
  }

  if (!runtime_state.locale && legacy_keys.dataview_locale && VALID_LOCALES.has(legacy_keys.dataview_locale))
    runtime_state.locale = legacy_keys.dataview_locale as SupportedLocale
  if (runtime_state.locale && !legacy_keys.dataview_locale)
    legacy_keys.dataview_locale = runtime_state.locale

  let has_local_storage = Boolean(user_settings || legacy_keys_present || Object.keys(legacy_keys).length > 0)
  let has_url_state = Boolean(parsed_url_state.hasAnyState || semantic_path)

  if (!has_local_storage && !has_url_state)
    return { error: 'No valid Dataview localStorage or URL state found in file.' }

  //Return statement
  return {
    data: {
      ...(explicit_url_camera ? { explicitUrlCamera: explicit_url_camera } : {}),
      hasLocalStorage: has_local_storage,
      hasUrlState: has_url_state,
      legacyKeys: legacy_keys,
      legacyKeysPresent: legacy_keys_present,
      parsedUrlState: parsed_url_state,
      runtimeState: runtime_state,
      semanticPath: semantic_path,
      ...(semantic_url_camera ? { semanticUrlCamera: semantic_url_camera } : {}),
      urlHash: url_hash,
      userSettings: user_settings,
    },
  }
}


/**
 * Sanitises a per-projection dictionary of camera states (`EqualEarth`, `Equirectangular`, `Globe`, `Mercator`).
 *
 * @param {Record<string, any>} arg0_raw_cams
 *
 * @returns {Partial<Record<ProjectionType, UrlCameraState>> | undefined}
 */
function sanitiseCamerasByProjection (
  arg0_raw_cams: Record<string, any>
): Partial<Record<ProjectionType, UrlCameraState>> | undefined {
  //Convert from parameters
  let raw_cams = arg0_raw_cams || {}

  //Declare local instance variables
  let out: Partial<Record<ProjectionType, UrlCameraState>> = {}

  //Function body
  for (let i = 0; i < VALID_PROJECTION_NAMES.length; i++) {
    let proj = VALID_PROJECTION_NAMES[i]
    let rc = raw_cams[proj]
    if (!rc || typeof rc !== 'object' || Array.isArray(rc))
      continue
    let lat = clampFinite(rc.lat, -90, 90)
    let lng = (typeof rc.lng === 'number' && Number.isFinite(rc.lng)) ? normaliseLongitude(rc.lng) : undefined
    let zoom = clampFinite(rc.zoom, 0, 18)
    if (lat === undefined || lng === undefined || zoom === undefined)
      continue
    let pitch = clampFinite(rc.pitch, 0, 85) ?? 0
    let bearing = (typeof rc.bearing === 'number' && Number.isFinite(rc.bearing)) ? normaliseAngle(rc.bearing) : 0
    out[proj] = { bearing, lat, lng, pitch, zoom }
  }

  //Return statement
  return Object.keys(out).length > 0 ? out : undefined
}


/**
 * Validates and normalises a dictionary of Dataview legacy `localStorage` string keys,
 * returning keys in deterministic alphabetical order.
 *
 * @param {Record<string, any>} arg0_raw_map
 *
 * @returns {Record<string, string>}
 */
function sanitiseLegacyKeysMap (arg0_raw_map: Record<string, any>): Record<string, string> {
  //Convert from parameters
  let raw_map = arg0_raw_map || {}

  //Declare local instance variables
  let clean: Record<string, string> = {}
  let sorted_keys = Object.keys(raw_map).sort()

  //Function body
  for (let i = 0; i < sorted_keys.length && Object.keys(clean).length < 64; i++) {
    let key = sorted_keys[i]
    if (EXCLUDED_LEGACY_KEYS.has(key) || !/^dataview_[A-Za-z0-9_.-]{1,96}$/.test(key))
      continue

    let raw_val = raw_map[key]
    if (typeof raw_val !== 'string' || raw_val.length > 4096)
      continue

    if (key === 'dataview_locale') {
      if (VALID_LOCALES.has(raw_val))
        clean[key] = raw_val
      continue
    }

    if (BOOLEAN_LEGACY_KEYS.has(key)) {
      if (raw_val === 'true' || raw_val === 'false')
        clean[key] = raw_val
      continue
    }

    let num_bounds = NUMERIC_LEGACY_KEY_BOUNDS[key]
    if (num_bounds) {
      let parsed_num = parseInt(raw_val, 10)
      if (Number.isFinite(parsed_num))
        clean[key] = String(Math.max(num_bounds.min, Math.min(num_bounds.max, parsed_num)))
      continue
    }

    clean[key] = raw_val
  }

  //Return statement
  return clean
}


/**
 * Sanitises an array of `[lng, lat]` polygon vertex coordinates for drawn region restoration.
 *
 * @param {any[]} arg0_raw_points
 *
 * @returns {[number, number][]}
 */
function sanitisePolygonPoints (arg0_raw_points: any[]): [number, number][] {
  //Convert from parameters
  let raw_points = arg0_raw_points

  //Declare local instance variables
  let out: [number, number][] = []

  //Guard clauses
  if (!Array.isArray(raw_points))
    return out

  //Function body
  for (let i = 0; i < raw_points.length && out.length < 2048; i++) {
    let pt = raw_points[i]
    if (!Array.isArray(pt) || pt.length < 2)
      continue
    let lng = pt[0]
    let lat = pt[1]
    if (typeof lng === 'number' && Number.isFinite(lng) && typeof lat === 'number' && Number.isFinite(lat))
      out.push([normaliseLongitude(lng), Math.max(-90, Math.min(90, lat))])
  }

  //Return statement
  return out
}


/**
 * Sanitises a bounded list of trimmed unique non-empty strings.
 *
 * @param {any[]} arg0_raw_list
 * @param {number} arg1_max_items
 * @param {number} arg2_max_len
 *
 * @returns {string[]}
 */
function sanitiseStringList (arg0_raw_list: any[], arg1_max_items: number, arg2_max_len: number): string[] {
  //Convert from parameters
  let max_items = arg1_max_items
  let max_len = arg2_max_len
  let raw_list = arg0_raw_list

  //Declare local instance variables
  let out: string[] = []
  let seen = new Set<string>()

  //Guard clauses
  if (!Array.isArray(raw_list))
    return out

  //Function body
  for (let i = 0; i < raw_list.length && out.length < max_items; i++) {
    let item = raw_list[i]
    if (typeof item !== 'string')
      continue
    let trimmed = item.trim().slice(0, max_len)
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }

  //Return statement
  return out
}
