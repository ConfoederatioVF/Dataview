/**
 * Cross-session LocalStorage persistence, permission probing, sanitisation, and
 * startup hydration merging for Confoederatio Dataview user settings and active mapmodes.
 *
 * Gracefully degrades to no-op when browser storage permissions are unavailable
 * (e.g. strict privacy modes, sandboxed iframes, or quota exhaustion).
 *
 * @module core/framework/utils/user_settings_storage
 */

import {
  DEFAULT_UNIFIED_TIERS,
  normaliseBorderDatasetId,
  normaliseOverlayGraphRegionPreset,
  type AppMode,
  type BinningConfig,
  type BoundsMode,
  type CircleOverlayConfig,
  type ColorPalette,
  type DataFormat,
  type DownsampleMethod,
  type HeightmapConfig,
  type HistoricalBordersConfig,
  type MapModeId,
  type OverlayCompositorWindow,
  type OverlayDateConfig,
  type OverlayDateFormat,
  type OverlayDateTextAlign,
  type OverlayGraphAppearanceConfig,
  type OverlayGraphBorderMode,
  type OverlayGraphChartId,
  type OverlayGraphChartOrder,
  type OverlayGraphCountsConfig,
  type OverlayGraphFontColourMode,
  type OverlayGraphGiniSortMode,
  type OverlayGraphScaleMode,
  type OverlayGraphStrokeColourMode,
  type OverlayGraphTimeWindow,
  type OverlayGraphWorldIndicatorMode,
  type ProjectionType,
  type RasterLayerVisualState,
  type ScaleType,
  type SpikeHeightScaleMode,
  type StadesterColorMode,
  type StadesterConfig,
  type UnifiedBorderTierConfig,
} from '../geopng/types.ts'
import type { UserRole } from '@common'
import { areCssColoursEqual } from './colour_utils.ts'
import {
  VALID_BASEMAPS,
  VALID_BOUNDS_MODES,
  VALID_DOWNSAMPLE_METHODS,
  VALID_LEGEND_POSITIONS,
  VALID_PALETTES,
  VALID_PROJECTIONS,
  VALID_RSNA_GRANULARITIES,
  VALID_RSNA_SOURCES,
  VALID_SPIKE_MODES,
  VALID_STADESTER_COLOR_MODES,
  parseHexColourToken,
  type LegendPosition,
  type ParsedUrlState,
  type UrlDisplayOverride,
  type UrlRsnaOverride,
  type UrlVisualisationOverride,
} from './url_state_codec.ts'

export interface PersistedMapModeEntry {
  active: boolean
  id: MapModeId
}

export interface PersistedManualUploadSettings {
  activeTab?: 'raster' | 'vector'
  appMode?: AppMode
  customVectorVisible?: boolean
  dataFormat?: DataFormat
}

export interface PersistedLayoutSettings {
  colourbarWidth?: number
  isSidebarCollapsed?: boolean
  mapmodesCollapsed?: boolean
  mapmodesExpandedNodes?: Record<string, boolean>
  openFolders?: Record<string, boolean>
  sidebarWidth?: number
  userRole?: UserRole
}

export interface PersistedPlaybackScheduleDate {
  day: number
  hour?: number
  minute?: number
  month: number
  year: number
}

export interface PersistedPlaybackScheduleItem {
  delaySeconds?: number
  endDate: PersistedPlaybackScheduleDate
  id: string
  showCountdown?: boolean
  speed: {
    days: number
    months: number
    years: number
  }
  startDate: PersistedPlaybackScheduleDate
  type?: 'delay' | 'interval'
}

export interface PersistedPlaybackSchedulerConfig {
  enabled: boolean
  items: PersistedPlaybackScheduleItem[]
}

export interface PersistedTimelineSettings {
  customSpeedIncrement?: {
    days: number
    months: number
    years: number
  }
  isCollapsed?: boolean
  isLooping?: boolean
  overlayDate?: Partial<OverlayDateConfig>
  playbackScheduler?: PersistedPlaybackSchedulerConfig
  playbackSpeed?: number
  playbackSpeedMode?: 'preset' | 'custom'
}

export interface PersistedUserSettings {
  activeLayerId?: string | null
  activeVariableSelectors?: Record<string, string[]>
  binning?: Partial<BinningConfig>
  borders?: Partial<HistoricalBordersConfig> & { enabled?: boolean }
  circleOverlay?: Partial<CircleOverlayConfig>
  countriesMode?: boolean
  display?: UrlDisplayOverride & { projection?: ProjectionType }
  enabledRasterIds?: string[]
  excludedCategoryIds?: number[]
  heightmap?: Partial<HeightmapConfig>
  isolatedCategoryIds?: number[]
  landOpacityByLayer?: Record<string, number>
  landSurfaceMode?: 'raster' | 'vector'
  layerZOrder?: string[]
  layout?: PersistedLayoutSettings
  manualUpload?: PersistedManualUploadSettings
  mapModes?: PersistedMapModeEntry[]
  nonLandOpacityByLayer?: Record<string, number>
  overlayGraph?: ParsedUrlState['overlayGraph']
  rasterStates?: Record<string, RasterLayerVisualState>
  rsna?: UrlRsnaOverride
  stadester?: Partial<StadesterConfig> & { enabled?: boolean }
  syncMonthWithTimeline?: boolean
  timeline?: PersistedTimelineSettings
  version: 1
  visualisation?: UrlVisualisationOverride
}

export let LEGACY_STORAGE_KEYS: string[] = [
  'dataview_analytics_height',
  'dataview_analytics_width',
  'dataview_locale',
  'dataview_mapmodes_height',
  'dataview_mapmodes_width',
  'dataview_polity_desc_collapsed',
  'dataview_polity_info_collapsed',
  'dataview_polity_keyframes_collapsed',
  'dataview_settings_drawer_height_rem',
  'dataview_sources_collapsed',
]

export let USER_SETTINGS_STORAGE_KEY = 'dataview_user_settings_v1'

let STORAGE_PROBE_KEY = '__dataview_ls_probe__'
let VALID_MAP_MODE_IDS = new Set<string>([
  'circle_sizing',
  'country_analysis',
  'default',
  'historical_borders',
  'overlay_graph',
  'spike_map',
])
let VALID_USER_ROLES = new Set<string>(['default', 'developer', 'member', 'owner', 'privileged'])


/**
 * Clamps a finite numeric candidate to `[arg1_min, arg2_max]`, returning `undefined` if invalid.
 *
 * @param {any} arg0_raw
 * @param {number} arg1_min
 * @param {number} arg2_max
 *
 * @returns {number | undefined}
 */
function clampFiniteNumber (arg0_raw: any, arg1_min: number, arg2_max: number): number | undefined {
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
 * Removes the main settings blob and every Dataview legacy LocalStorage key if storage permissions allow.
 *
 * @returns {boolean}
 */
export function clearAllPersistedSettings (): boolean {
  //Declare local instance variables
  let storage = getAccessibleLocalStorage()

  //Guard clauses
  if (!storage)
    return false

  //Function body
  try {
    storage.removeItem(USER_SETTINGS_STORAGE_KEY)
    for (let i = 0; i < LEGACY_STORAGE_KEYS.length; i++)
      storage.removeItem(LEGACY_STORAGE_KEYS[i])
  } catch {
    return false
  }

  //Return statement
  return true
}


/**
 * Returns `window.localStorage` only when browser permissions permit reading and writing to it.
 *
 * @returns {Storage | null}
 */
export function getAccessibleLocalStorage (): Storage | null {
  //Guard clauses
  if (typeof window === 'undefined')
    return null

  //Function body
  try {
    let storage = window.localStorage
    if (!storage)
      return null
    storage.setItem(STORAGE_PROBE_KEY, '1')
    storage.removeItem(STORAGE_PROBE_KEY)
    return storage
  } catch {
    return null
  }
}


/**
 * Returns whether the current browser context permits reading and writing to `localStorage`.
 *
 * @returns {boolean}
 */
export function hasLocalStoragePermission (): boolean {
  //Return statement
  return getAccessibleLocalStorage() !== null
}


/**
 * Reads and sanitises persisted user settings and active mapmodes from `localStorage`.
 * Returns `null` when unavailable, blocked by permissions, empty, or malformed.
 *
 * @returns {PersistedUserSettings | null}
 */
export function loadUserSettings (): PersistedUserSettings | null {
  //Declare local instance variables
  let raw_str = readLocalStorageItem(USER_SETTINGS_STORAGE_KEY)

  //Guard clauses
  if (!raw_str)
    return null

  //Function body
  try {
    let parsed = JSON.parse(raw_str)
    return sanitisePersistedUserSettings(parsed)
  } catch (arg0_err) {
    console.error('[UserSettingsStorage] Failed to parse saved settings:', arg0_err)
    return null
  }
}


/**
 * Merges URL-derived state with LocalStorage-persisted settings using strict precedence:
 * - Headless export / OG capture: ignores LocalStorage completely.
 * - Full shareable snapshot URL (`/@lat,lng,zoomz?...`): URL governs all URL-tracked map/display state.
 * - Base URL (`/`) or partial query URL: explicit URL tokens win, falling back to saved LocalStorage settings.
 *
 * @param {ParsedUrlState} arg0_url_state
 * @param {PersistedUserSettings | null} arg1_saved
 * @param {boolean} arg2_is_full_share_url
 *
 * @returns {ParsedUrlState}
 */
export function mergeInitialStateWithSavedSettings (
  arg0_url_state: ParsedUrlState,
  arg1_saved: PersistedUserSettings | null,
  arg2_is_full_share_url: boolean
): ParsedUrlState {
  //Convert from parameters
  let is_full_share_url = Boolean(arg2_is_full_share_url)
  let saved = arg1_saved
  let url_state = arg0_url_state

  //Guard clauses
  if (!saved || url_state.isHeadlessExport || url_state.isOgCapture)
    return url_state

  //On full share / live `/v/<hash>` reloads, explicit URL tokens still govern URL-tracked state,
  //whilst non-URL-encoded local preferences (national/native labels, split compositor windows, event box width/bg)
  //fall back cleanly to saved LocalStorage whenever the URL did not explicitly specify them.
  if (is_full_share_url) {
    let merged_share: ParsedUrlState = { ...url_state }
    if (
      saved.borders &&
      (
        saved.borders.borderStrokesAboveSettlements !== undefined ||
        saved.borders.overlaysEnabled !== undefined ||
        saved.borders.prefixedNationalLabels !== undefined ||
        saved.borders.showNationalLabels !== undefined ||
        saved.borders.showNativeNames !== undefined
      )
    ) {
      let url_requests_overlay = Boolean(
        url_state.borders?.showNationalLabels ||
        url_state.borders?.showNativeNames ||
        url_state.borders?.prefixedNationalLabels
      )
      merged_share.borders = {
        ...(url_state.borders || {}),
        ...(url_state.borders?.borderStrokesAboveSettlements === undefined && saved.borders.borderStrokesAboveSettlements !== undefined
          ? { borderStrokesAboveSettlements: saved.borders.borderStrokesAboveSettlements }
          : {}),
        ...(url_state.borders?.overlaysEnabled === undefined && saved.borders.overlaysEnabled !== undefined && !url_requests_overlay
          ? { overlaysEnabled: saved.borders.overlaysEnabled }
          : {}),
        ...(url_state.borders?.prefixedNationalLabels === undefined && saved.borders.prefixedNationalLabels !== undefined
          ? { prefixedNationalLabels: saved.borders.prefixedNationalLabels }
          : {}),
        ...(url_state.borders?.showNationalLabels === undefined && saved.borders.showNationalLabels !== undefined
          ? { showNationalLabels: saved.borders.showNationalLabels }
          : {}),
        ...(url_state.borders?.showNativeNames === undefined && saved.borders.showNativeNames !== undefined
          ? { showNativeNames: saved.borders.showNativeNames }
          : {}),
      }
    }
    if (saved.overlayGraph) {
      let url_og = url_state.overlayGraph
      merged_share.overlayGraph = {
        ...(url_og || {}),
        ...(url_og?.enabled === undefined && saved.overlayGraph.enabled !== undefined
          ? { enabled: saved.overlayGraph.enabled }
          : {}),
        ...(url_og?.regionPreset === undefined && saved.overlayGraph.regionPreset
          ? { regionPreset: saved.overlayGraph.regionPreset }
          : {}),
        ...(url_og?.showStatisticalRegions === undefined && saved.overlayGraph.showStatisticalRegions !== undefined
          ? { showStatisticalRegions: saved.overlayGraph.showStatisticalRegions }
          : {}),
        ...(url_og?.chartOrder === undefined && saved.overlayGraph.chartOrder
          ? { chartOrder: [...saved.overlayGraph.chartOrder] }
          : {}),
        ...(url_og?.eventBoxWidthPx === undefined && saved.overlayGraph.eventBoxWidthPx !== undefined
          ? { eventBoxWidthPx: saved.overlayGraph.eventBoxWidthPx }
          : {}),
        ...(url_og?.windows === undefined && Array.isArray(saved.overlayGraph.windows)
          ? {
              windows: saved.overlayGraph.windows.map((arg0_w) => ({
                ...arg0_w,
                charts: [...arg0_w.charts],
                position: arg0_w.position ? { ...arg0_w.position } : null,
                size: { ...arg0_w.size },
              })),
            }
          : {}),
        appearance: {
          ...(saved.overlayGraph.appearance?.clipUnderlyingLabels !== undefined
            ? { clipUnderlyingLabels: saved.overlayGraph.appearance.clipUnderlyingLabels }
            : {}),
          ...(saved.overlayGraph.appearance?.eventBoxBgOpacity !== undefined
            ? { eventBoxBgOpacity: saved.overlayGraph.appearance.eventBoxBgOpacity }
            : {}),
          ...(url_og?.appearance || {}),
        },
        counts: {
          ...(saved.overlayGraph.counts?.area !== undefined ? { area: saved.overlayGraph.counts.area } : {}),
          ...(saved.overlayGraph.counts?.pyramids !== undefined ? { pyramids: saved.overlayGraph.counts.pyramids } : {}),
          ...(saved.overlayGraph.counts?.sectors !== undefined ? { sectors: saved.overlayGraph.counts.sectors } : {}),
          ...(url_og?.counts || {}),
        },
        size: {
          ...(saved.overlayGraph.size || {}),
          ...(url_og?.size || {}),
        },
      }
    }
    return merged_share
  }

  //Declare local instance variables
  let merged: ParsedUrlState = { ...url_state }
  let url_changed_layer = Boolean(
    url_state.activeLayerId &&
    saved.activeLayerId &&
    url_state.activeLayerId !== saved.activeLayerId
  )

  //Function body
  if (merged.activeLayerId === undefined && saved.activeLayerId)
    merged.activeLayerId = saved.activeLayerId

  if (merged.activeVariableSelectors === undefined && saved.activeVariableSelectors && !url_changed_layer)
    merged.activeVariableSelectors = saved.activeVariableSelectors

  if (merged.syncMonthWithTimeline === undefined && saved.syncMonthWithTimeline !== undefined)
    merged.syncMonthWithTimeline = saved.syncMonthWithTimeline

  if (merged.landSurfaceMode === undefined && saved.landSurfaceMode && !url_changed_layer)
    merged.landSurfaceMode = saved.landSurfaceMode

  if (merged.isolatedCategoryIds === undefined && saved.isolatedCategoryIds !== undefined && !url_changed_layer)
    merged.isolatedCategoryIds = saved.isolatedCategoryIds

  if (merged.excludedCategoryIds === undefined && saved.excludedCategoryIds !== undefined && !url_changed_layer)
    merged.excludedCategoryIds = saved.excludedCategoryIds

  if (saved.rsna && !url_changed_layer)
    merged.rsna = { ...saved.rsna, ...(url_state.rsna || {}) }

  if (saved.borders) {
    let url_changed_border_ds = Boolean(
      url_state.borders?.dataset &&
      saved.borders.dataset &&
      normaliseBorderDatasetId(url_state.borders.dataset) !== normaliseBorderDatasetId(saved.borders.dataset)
    )
    if (url_changed_border_ds) {
      merged.borders = { ...url_state.borders }
    } else {
      merged.borders = {
        ...saved.borders,
        ...(url_state.borders || {}),
      }
    }
  }

  if (saved.stadester) {
    merged.stadester = {
      ...saved.stadester,
      ...(url_state.stadester || {}),
    }
  }

  if (saved.heightmap) {
    merged.heightmap = {
      ...saved.heightmap,
      ...(url_state.heightmap || {}),
    }
  }

  if (saved.circleOverlay) {
    merged.circleOverlay = {
      ...saved.circleOverlay,
      ...(url_state.circleOverlay || {}),
    }
  }

  if (saved.overlayGraph) {
    merged.overlayGraph = {
      ...saved.overlayGraph,
      ...(url_state.overlayGraph || {}),
      appearance: {
        ...(saved.overlayGraph.appearance || {}),
        ...(url_state.overlayGraph?.appearance || {}),
      },
      counts: {
        ...(saved.overlayGraph.counts || {}),
        ...(url_state.overlayGraph?.counts || {}),
      },
      size: {
        ...(saved.overlayGraph.size || {}),
        ...(url_state.overlayGraph?.size || {}),
      },
    }
  }

  if (merged.countriesMode === undefined && saved.countriesMode !== undefined)
    merged.countriesMode = saved.countriesMode

  if (merged.projection === undefined && saved.display?.projection)
    merged.projection = saved.display.projection

  if (saved.display) {
    let saved_disp: UrlDisplayOverride = {
      basemap: saved.display.basemap,
      legendPosition: saved.display.legendPosition,
      legendsVisible: saved.display.legendsVisible,
      lightMode: saved.display.lightMode,
      showGraticule: saved.display.showGraticule,
      showTooltips: saved.display.showTooltips,
    }
    merged.display = {
      ...saved_disp,
      ...(url_state.display || {}),
    }
  }

  if (saved.binning) {
    merged.binning = {
      ...saved.binning,
      ...(url_state.binning || {}),
    }
  }

  if (saved.visualisation) {
    let base_vis: UrlVisualisationOverride = url_changed_layer
      ? {
          absoluteBreaks: saved.visualisation.absoluteBreaks,
          boundsMode: saved.visualisation.boundsMode,
          clipMax: saved.visualisation.clipMax,
          opacity: saved.visualisation.opacity,
          percentileList: saved.visualisation.percentileList,
          snapToKeyframes: saved.visualisation.snapToKeyframes,
        }
      : { ...saved.visualisation }
    merged.visualisation = {
      ...base_vis,
      ...(url_state.visualisation || {}),
    }
  }

  //Return statement
  return merged
}


/**
 * Safely reads a single string item from `localStorage`, returning `null` if denied or unavailable.
 *
 * @param {string} arg0_key
 *
 * @returns {string | null}
 */
export function readLocalStorageItem (arg0_key: string): string | null {
  //Convert from parameters
  let key = arg0_key

  //Guard clauses
  if (typeof window === 'undefined' || !key)
    return null

  //Function body
  try {
    let storage = window.localStorage
    if (!storage)
      return null
    return storage.getItem(key)
  } catch {
    return null
  }
}


/**
 * Safely removes a single key from `localStorage`, returning whether the operation succeeded.
 *
 * @param {string} arg0_key
 *
 * @returns {boolean}
 */
export function removeLocalStorageItem (arg0_key: string): boolean {
  //Convert from parameters
  let key = arg0_key

  //Guard clauses
  if (typeof window === 'undefined' || !key)
    return false

  //Function body
  try {
    let storage = window.localStorage
    if (!storage)
      return false
    storage.removeItem(key)
    return true
  } catch {
    return false
  }
}


/**
 * Sanitises a record of boolean flags (e.g. open folders or expanded tree nodes).
 *
 * @param {any} arg0_raw
 *
 * @returns {Record<string, boolean> | undefined}
 */
function sanitiseBoolRecord (arg0_raw: any): Record<string, boolean> | undefined {
  //Convert from parameters
  let raw = arg0_raw

  //Guard clauses
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return undefined

  //Declare local instance variables
  let keys = Object.keys(raw)
  let out: Record<string, boolean> = {}

  //Function body
  for (let i = 0; i < keys.length; i++) {
    let k = keys[i]
    if (typeof raw[k] === 'boolean' && k.length > 0 && k.length <= 128)
      out[k] = raw[k]
  }

  //Return statement
  return Object.keys(out).length > 0 ? out : undefined
}


/**
 * Sanitises a raw parsed JSON object into a safe `PersistedUserSettings` object.
 *
 * @param {any} arg0_raw
 *
 * @returns {PersistedUserSettings | null}
 */
export function sanitisePersistedUserSettings (arg0_raw: any): PersistedUserSettings | null {
  //Convert from parameters
  let raw = arg0_raw

  //Guard clauses
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return null

  //Declare local instance variables
  let out: PersistedUserSettings = { version: 1 }

  //Function body
  if (typeof raw.activeLayerId === 'string' && /^[A-Za-z0-9_.-]+$/.test(raw.activeLayerId))
    out.activeLayerId = raw.activeLayerId
  else if (raw.activeLayerId === null)
    out.activeLayerId = null

  if (raw.activeVariableSelectors && typeof raw.activeVariableSelectors === 'object' && !Array.isArray(raw.activeVariableSelectors)) {
    let sel_keys = Object.keys(raw.activeVariableSelectors)
    let clean_sels: Record<string, string[]> = {}
    for (let i = 0; i < sel_keys.length; i++) {
      let sk = sel_keys[i]
      if (!/^[A-Za-z0-9_-]+$/.test(sk))
        continue
      let raw_val = raw.activeVariableSelectors[sk]
      let raw_arr = Array.isArray(raw_val) ? raw_val : (typeof raw_val === 'string' ? [raw_val] : [])
      let clean_arr = raw_arr.filter((arg0_v: any) => typeof arg0_v === 'string' && /^[A-Za-z0-9_.-]+$/.test(arg0_v))
      if (clean_arr.length > 0)
        clean_sels[sk] = clean_arr
    }
    if (Object.keys(clean_sels).length > 0)
      out.activeVariableSelectors = clean_sels
  }

  if (typeof raw.syncMonthWithTimeline === 'boolean')
    out.syncMonthWithTimeline = raw.syncMonthWithTimeline

  if (raw.landSurfaceMode === 'raster' || raw.landSurfaceMode === 'vector')
    out.landSurfaceMode = raw.landSurfaceMode

  if (Array.isArray(raw.isolatedCategoryIds)) {
    let clean_iso: number[] = []
    for (let i = 0; i < raw.isolatedCategoryIds.length; i++) {
      let n = raw.isolatedCategoryIds[i]
      if (typeof n === 'number' && Number.isFinite(n)) {
        let t = Math.trunc(n)
        if (!clean_iso.includes(t))
          clean_iso.push(t)
      }
    }
    out.isolatedCategoryIds = clean_iso
  } else if (typeof raw.isolatedCategoryId === 'number' && Number.isFinite(raw.isolatedCategoryId)) {
    out.isolatedCategoryIds = [Math.trunc(raw.isolatedCategoryId)]
  }

  if (Array.isArray(raw.excludedCategoryIds)) {
    let clean_exc: number[] = []
    for (let i = 0; i < raw.excludedCategoryIds.length; i++) {
      let n = raw.excludedCategoryIds[i]
      if (typeof n === 'number' && Number.isFinite(n)) {
        let t = Math.trunc(n)
        if (!clean_exc.includes(t))
          clean_exc.push(t)
      }
    }
    out.excludedCategoryIds = clean_exc
  }

  if (raw.rsna && typeof raw.rsna === 'object') {
    let r: UrlRsnaOverride = {}
    if (typeof raw.rsna.bucket === 'string' && /^[A-Za-z0-9_.-]+$/.test(raw.rsna.bucket))
      r.bucket = raw.rsna.bucket
    if (typeof raw.rsna.indicator === 'string' && /^[A-Za-z0-9_.-]+$/.test(raw.rsna.indicator))
      r.indicator = raw.rsna.indicator
    if (typeof raw.rsna.source === 'string' && VALID_RSNA_SOURCES.has(raw.rsna.source))
      r.source = raw.rsna.source as UrlRsnaOverride['source']
    if (typeof raw.rsna.granularity === 'string' && VALID_RSNA_GRANULARITIES.has(raw.rsna.granularity))
      r.granularity = raw.rsna.granularity as UrlRsnaOverride['granularity']
    let rw = clampFiniteNumber(raw.rsna.windowYears, 1, 100)
    if (rw !== undefined)
      r.windowYears = Math.round(rw)
    if (Object.keys(r).length > 0)
      out.rsna = r
  }

  if (raw.borders && typeof raw.borders === 'object') {
    let b: Partial<HistoricalBordersConfig> & { enabled?: boolean } = {}
    if (typeof raw.borders.enabled === 'boolean')
      b.enabled = raw.borders.enabled
    if (typeof raw.borders.dataset === 'string' && /^[A-Za-z0-9_.-]+$/.test(raw.borders.dataset))
      b.dataset = normaliseBorderDatasetId(raw.borders.dataset, 'defacto_borders')
    let fo = clampFiniteNumber(raw.borders.fillOpacity, 0, 1)
    if (fo !== undefined)
      b.fillOpacity = fo
    if (raw.borders.lineStyle === 'solid' || raw.borders.lineStyle === 'dashed' || raw.borders.lineStyle === 'dotted')
      b.lineStyle = raw.borders.lineStyle
    if (typeof raw.borders.borderStrokesAboveSettlements === 'boolean')
      b.borderStrokesAboveSettlements = raw.borders.borderStrokesAboveSettlements
    if (typeof raw.borders.overlaysEnabled === 'boolean')
      b.overlaysEnabled = raw.borders.overlaysEnabled
    if (typeof raw.borders.prefixedNationalLabels === 'boolean')
      b.prefixedNationalLabels = raw.borders.prefixedNationalLabels
    if (typeof raw.borders.showNationalLabels === 'boolean')
      b.showNationalLabels = raw.borders.showNationalLabels
    if (typeof raw.borders.showNativeNames === 'boolean')
      b.showNativeNames = raw.borders.showNativeNames
    let sc = parseHexColourToken(raw.borders.strokeColor)
    if (sc)
      b.strokeColor = sc
    if (typeof raw.borders.hasCustomStrokeColor === 'boolean') {
      b.hasCustomStrokeColor = raw.borders.hasCustomStrokeColor
    } else if (sc && !areCssColoursEqual(sc, '#ffffff')) {
      b.hasCustomStrokeColor = true
    }
    let sw = clampFiniteNumber(raw.borders.strokeWidth, 0, 10)
    if (sw !== undefined)
      b.strokeWidth = sw
    if (raw.borders.unifiedTiers && typeof raw.borders.unifiedTiers === 'object') {
      let ut = raw.borders.unifiedTiers
      let tiers: UnifiedBorderTierConfig = { ...DEFAULT_UNIFIED_TIERS }
      if (typeof ut.adm0Visible === 'boolean') tiers.adm0Visible = ut.adm0Visible
      let z0 = clampFiniteNumber(ut.adm0MinZoom, 0, 18)
      if (z0 !== undefined) tiers.adm0MinZoom = z0
      if (typeof ut.adm1Visible === 'boolean') tiers.adm1Visible = ut.adm1Visible
      let z1 = clampFiniteNumber(ut.adm1MinZoom, 0, 18)
      if (z1 !== undefined) tiers.adm1MinZoom = z1
      if (typeof ut.adm2Visible === 'boolean') tiers.adm2Visible = ut.adm2Visible
      let z2 = clampFiniteNumber(ut.adm2MinZoom, 0, 18)
      if (z2 !== undefined) tiers.adm2MinZoom = z2
      if (typeof ut.adm3Visible === 'boolean') tiers.adm3Visible = ut.adm3Visible
      let z3 = clampFiniteNumber(ut.adm3MinZoom, 0, 18)
      if (z3 !== undefined) tiers.adm3MinZoom = z3
      b.unifiedTiers = tiers
    }
    if (Object.keys(b).length > 0)
      out.borders = b
  }

  if (raw.stadester && typeof raw.stadester === 'object') {
    let s: Partial<StadesterConfig> & { enabled?: boolean } = {}
    let rs = raw.stadester
    if (typeof rs.enabled === 'boolean') s.enabled = rs.enabled
    if (typeof rs.dataset === 'string' && /^[A-Za-z0-9_.-]+$/.test(rs.dataset)) s.dataset = rs.dataset
    let bs = clampFiniteNumber(rs.bubbleSize, 0.01, 10.0)
    if (bs !== undefined) s.bubbleSize = bs
    if (rs.capitalColorMode === 'state' || rs.capitalColorMode === 'constant') s.capitalColorMode = rs.capitalColorMode
    let ccc = parseHexColourToken(rs.capitalConstantColor)
    if (ccc) s.capitalConstantColor = ccc
    if (typeof rs.colorMode === 'string' && VALID_STADESTER_COLOR_MODES.has(rs.colorMode)) s.colorMode = rs.colorMode as StadesterColorMode
    if (typeof rs.filled === 'boolean') s.filled = rs.filled
    if (typeof rs.growthPalette === 'string' && VALID_PALETTES.has(rs.growthPalette)) s.growthPalette = rs.growthPalette
    if (typeof rs.halo === 'boolean') s.halo = rs.halo
    if (typeof rs.heuristicCulling === 'boolean') s.heuristicCulling = rs.heuristicCulling
    let lbg = parseHexColourToken(rs.labelBackgroundColor)
    if (lbg) s.labelBackgroundColor = lbg
    if (typeof rs.labelCollision === 'boolean') s.labelCollision = rs.labelCollision
    let lfs = clampFiniteNumber(rs.labelFontSize, 0.5, 2.0)
    if (lfs !== undefined) s.labelFontSize = lfs
    let ltn = clampFiniteNumber(rs.labelGuaranteedTopN, 0, 5000)
    if (ltn !== undefined) s.labelGuaranteedTopN = Math.round(ltn)
    if (typeof rs.labelHalo === 'boolean') s.labelHalo = rs.labelHalo
    let lop = clampFiniteNumber(rs.labelOpacity, 0, 1.0)
    if (lop !== undefined) s.labelOpacity = lop
    if (typeof rs.labelPadding === 'boolean') s.labelPadding = rs.labelPadding
    let lc = clampFiniteNumber(rs.largeCityContrast, 0.2, 5.0)
    if (lc !== undefined) s.largeCityContrast = lc
    let mc = clampFiniteNumber(rs.maxCities, 0, 250000)
    if (mc !== undefined) s.maxCities = Math.round(mc)
    let mp = clampFiniteNumber(rs.minPop, 0, 50000000)
    if (mp !== undefined) s.minPop = mp
    let op = clampFiniteNumber(rs.opacity, 0.1, 1.0)
    if (op !== undefined) s.opacity = op
    if (typeof rs.populationPalette === 'string' && VALID_PALETTES.has(rs.populationPalette)) s.populationPalette = rs.populationPalette
    if (typeof rs.regionPalette === 'string' && (rs.regionPalette === 'Default' || VALID_PALETTES.has(rs.regionPalette))) s.regionPalette = rs.regionPalette
    if (Array.isArray(rs.selectedRegions)) {
      let clean_sr = rs.selectedRegions
        .filter((arg0_r: any) => typeof arg0_r === 'string' && /^[A-Za-z0-9_-]+$/.test(arg0_r))
      s.selectedRegions = Array.from(new Set(clean_sr))
    }
    if (Array.isArray(rs.excludedRegions)) {
      let clean_er = rs.excludedRegions
        .filter((arg0_r: any) => typeof arg0_r === 'string' && /^[A-Za-z0-9_-]+$/.test(arg0_r))
      s.excludedRegions = Array.from(new Set(clean_er))
    }
    if (typeof rs.showCapitals === 'boolean') s.showCapitals = rs.showCapitals
    if (typeof rs.showCapitalUnderlines === 'boolean') s.showCapitalUnderlines = rs.showCapitalUnderlines
    if (typeof rs.showLabels === 'boolean') s.showLabels = rs.showLabels
    if (Object.keys(s).length > 0)
      out.stadester = s
  }

  if (raw.heightmap && typeof raw.heightmap === 'object') {
    let h: Partial<HeightmapConfig> = {}
    let rh = raw.heightmap
    if (typeof rh.enabled === 'boolean') h.enabled = rh.enabled
    let bw = clampFiniteNumber(rh.blendWeight, 0, 1)
    if (bw !== undefined) h.blendWeight = bw
    let es = clampFiniteNumber(rh.elevationScale, 1000, 10000000)
    if (es !== undefined) h.elevationScale = es
    if (typeof rh.heightScaleMode === 'string' && VALID_SPIKE_MODES.has(rh.heightScaleMode)) h.heightScaleMode = rh.heightScaleMode as SpikeHeightScaleMode
    let op = clampFiniteNumber(rh.opacity, 0.05, 1.0)
    if (op !== undefined) h.opacity = op
    if (typeof rh.opacityByPercentile === 'boolean') h.opacityByPercentile = rh.opacityByPercentile
    let obps = clampFiniteNumber(rh.opacityByPercentileStrength, 0, 10)
    if (obps !== undefined) h.opacityByPercentileStrength = obps
    let res = clampFiniteNumber(rh.resolutionArcmin, 5, 120)
    if (res !== undefined) h.resolutionArcmin = Math.round(res)
    if (Object.keys(h).length > 0)
      out.heightmap = h
  }

  if (raw.circleOverlay && typeof raw.circleOverlay === 'object') {
    let c: Partial<CircleOverlayConfig> = {}
    let rc = raw.circleOverlay
    if (typeof rc.enabled === 'boolean') c.enabled = rc.enabled
    let br = clampFiniteNumber(rc.baseRadius, 0.1, 10)
    if (br !== undefined) c.baseRadius = br
    let hw = clampFiniteNumber(rc.haloWidth, 0, 10)
    if (hw !== undefined) c.haloWidth = hw
    let pc = clampFiniteNumber(rc.percentileCutoff, 0, 100)
    if (pc !== undefined) c.percentileCutoff = pc
    let sw = clampFiniteNumber(rc.strokeWidth, 1, 10)
    if (sw !== undefined) c.strokeWidth = sw
    if (Object.keys(c).length > 0)
      out.circleOverlay = c
  }

  if (raw.overlayGraph && typeof raw.overlayGraph === 'object') {
    let og: NonNullable<PersistedUserSettings['overlayGraph']> = {}
    let rog = raw.overlayGraph
    let valid_chart_ids = new Set<string>(['economy', 'population', 'gini', 'cities', 'pyramids', 'area', 'sectors', 'events'])
    if (typeof rog.enabled === 'boolean') og.enabled = rog.enabled
    if (rog.borderMode === 'defacto' || rog.borderMode === 'dejure')
      og.borderMode = rog.borderMode as OverlayGraphBorderMode
    if (typeof rog.regionPreset === 'string' && rog.regionPreset.trim())
      og.regionPreset = normaliseOverlayGraphRegionPreset(rog.regionPreset)
    if (typeof rog.showStatisticalRegions === 'boolean')
      og.showStatisticalRegions = rog.showStatisticalRegions
    if (typeof rog.locked === 'boolean') og.locked = rog.locked
    let eb_w = clampFiniteNumber(rog.eventBoxWidthPx, 160, 1200)
    if (eb_w !== undefined) og.eventBoxWidthPx = Math.round(eb_w)
    if (Array.isArray(rog.chartOrder)) {
      let clean_ord: OverlayGraphChartId[] = []
      let seen_ord = new Set<string>()
      for (let k = 0; k < rog.chartOrder.length; k++) {
        let cid = rog.chartOrder[k]
        if (typeof cid === 'string' && valid_chart_ids.has(cid) && !seen_ord.has(cid)) {
          seen_ord.add(cid)
          clean_ord.push(cid as OverlayGraphChartId)
        }
      }
      og.chartOrder = clean_ord as OverlayGraphChartOrder
    }
    if (Array.isArray(rog.windows)) {
      let clean_wins: OverlayCompositorWindow[] = []
      let used_charts = new Set<string>()
      for (let w_idx = 0; w_idx < rog.windows.length && clean_wins.length < 8; w_idx++) {
        let rw = rog.windows[w_idx]
        if (!rw || typeof rw !== 'object' || !Array.isArray(rw.charts))
          continue
        let w_charts: OverlayGraphChartId[] = []
        for (let c = 0; c < rw.charts.length; c++) {
          let cid = rw.charts[c]
          if (typeof cid === 'string' && valid_chart_ids.has(cid) && !used_charts.has(cid)) {
            used_charts.add(cid)
            w_charts.push(cid as OverlayGraphChartId)
          }
        }
        if (w_charts.length === 0)
          continue
        let w_sw = clampFiniteNumber(rw.size?.width, 180, 3840) ?? 540
        let w_sh = clampFiniteNumber(rw.size?.height, 140, 2000) ?? 540
        if (w_idx === 0 && Math.round(w_sw) === 740 && Math.round(w_sh) === 400) {
          w_sw = 540
          w_sh = 540
        }
        let w_pos: { bottom: number; left: number } | null = null
        if (rw.position && typeof rw.position === 'object') {
          let pl = clampFiniteNumber(rw.position.left, 0, 4000)
          let pb = clampFiniteNumber(rw.position.bottom, 0, 2500)
          if (pl !== undefined && pb !== undefined)
            w_pos = { bottom: Math.round(pb), left: Math.round(pl) }
        }
        let w_bg_op = clampFiniteNumber(rw.backgroundOpacity, 0, 0.95)
        let w_cols = clampFiniteNumber(rw.columns, 1, 4)
        let w_eb_bg = clampFiniteNumber(rw.eventBoxBgOpacity, 0, 0.95)
        let w_eb = clampFiniteNumber(rw.eventBoxWidthPx, 160, 1200)
        let w_fs = clampFiniteNumber(rw.fontScale, 0.7, 1.6)
        let w_gw = clampFiniteNumber(rw.graphWidthPct, 45, 85)
        clean_wins.push({
          ...(w_bg_op !== undefined ? { backgroundOpacity: w_bg_op } : {}),
          charts: w_charts,
          ...(w_cols !== undefined ? { columns: Math.round(w_cols) } : {}),
          ...(w_eb_bg !== undefined ? { eventBoxBgOpacity: w_eb_bg } : {}),
          ...(w_eb !== undefined ? { eventBoxWidthPx: Math.round(w_eb) } : {}),
          ...(w_fs !== undefined ? { fontScale: w_fs } : {}),
          ...(w_gw !== undefined ? { graphWidthPct: Math.round(w_gw) } : {}),
          id: typeof rw.id === 'string' && rw.id.trim() ? rw.id.trim().slice(0, 32) : `win_${clean_wins.length + 1}`,
          ...(typeof rw.locked === 'boolean' ? { locked: rw.locked } : {}),
          position: w_pos,
          size: { height: Math.round(w_sh), width: Math.round(w_sw) },
        })
      }
      og.windows = clean_wins
    }
    if (rog.counts && typeof rog.counts === 'object') {
      let c_ov: Partial<OverlayGraphCountsConfig> = {}
      let c_nw = clampFiniteNumber(rog.counts.nw, 1, 50)
      if (c_nw !== undefined) c_ov.nw = Math.round(c_nw)
      let c_sw = clampFiniteNumber(rog.counts.sw, 1, 50)
      if (c_sw !== undefined) c_ov.sw = Math.round(c_sw)
      let c_ne = clampFiniteNumber(rog.counts.ne, 1, 50)
      if (c_ne !== undefined) c_ov.ne = Math.round(c_ne)
      let c_se = clampFiniteNumber(rog.counts.se, 1, 50)
      if (c_se !== undefined) c_ov.se = Math.round(c_se)
      let c_area = clampFiniteNumber(rog.counts.area, 1, 50)
      if (c_area !== undefined) c_ov.area = Math.round(c_area)
      let c_pyr = clampFiniteNumber(rog.counts.pyramids, 1, 15)
      if (c_pyr !== undefined) c_ov.pyramids = Math.round(c_pyr)
      let c_sec = clampFiniteNumber(rog.counts.sectors, 1, 15)
      if (c_sec !== undefined) c_ov.sectors = Math.round(c_sec)
      if (Object.keys(c_ov).length > 0) og.counts = c_ov
    }
    if (rog.size && typeof rog.size === 'object') {
      let sw = clampFiniteNumber(rog.size.width, 320, 3840)
      let sh = clampFiniteNumber(rog.size.height, 240, 2000)
      if (sw !== undefined && sh !== undefined && Math.round(sw) === 740 && Math.round(sh) === 400) {
        sw = 540
        sh = 540
      }
      if (sw !== undefined || sh !== undefined) {
        og.size = {}
        if (sw !== undefined) og.size.width = Math.round(sw)
        if (sh !== undefined) og.size.height = Math.round(sh)
      }
    }
    if (rog.position === null) {
      og.position = null
    } else if (rog.position && typeof rog.position === 'object') {
      let pl = clampFiniteNumber(rog.position.left, 0, 4000)
      let pb = clampFiniteNumber(rog.position.bottom, 0, 2500)
      if (pl !== undefined && pb !== undefined)
        og.position = { bottom: Math.round(pb), left: Math.round(pl) }
    }
    if (rog.appearance && typeof rog.appearance === 'object') {
      let ra = rog.appearance
      let app: Partial<OverlayGraphAppearanceConfig> = {}
      if (ra.fontColour === 'auto') app.fontColour = 'auto'
      else {
        let fc = parseHexColourToken(ra.fontColour)
        if (fc) app.fontColour = fc
      }
      if (ra.fontColourMode === 'polity' || ra.fontColourMode === 'constant')
        app.fontColourMode = ra.fontColourMode as OverlayGraphFontColourMode
      else if (app.fontColour && app.fontColour !== 'auto')
        app.fontColourMode = 'constant'
      let gwp = clampFiniteNumber(ra.graphWidthPct, 45, 85)
      if (gwp !== undefined) app.graphWidthPct = Math.round(gwp)
      if (ra.strokeColourMode === 'polity' || ra.strokeColourMode === 'custom')
        app.strokeColourMode = ra.strokeColourMode as OverlayGraphStrokeColourMode
      let csc = parseHexColourToken(ra.customStrokeColour)
      if (csc) app.customStrokeColour = csc
      if (ra.axisColour === 'auto') app.axisColour = 'auto'
      else {
        let ac = parseHexColourToken(ra.axisColour)
        if (ac) app.axisColour = ac
      }
      if (ra.gridColour === 'auto') app.gridColour = 'auto'
      else {
        let gc = parseHexColourToken(ra.gridColour)
        if (gc) app.gridColour = gc
      }
      let lw = clampFiniteNumber(ra.lineWidth, 0.5, 5.0)
      if (lw !== undefined) app.lineWidth = lw
      let bo = clampFiniteNumber(ra.barOpacity, 0.1, 1.0)
      if (bo !== undefined) app.barOpacity = bo
      let fs = clampFiniteNumber(ra.fontScale, 0.7, 1.6)
      if (fs !== undefined) app.fontScale = fs
      let bgo = clampFiniteNumber(ra.backgroundOpacity, 0, 0.95)
      if (bgo !== undefined) app.backgroundOpacity = bgo
      let ebbgo = clampFiniteNumber(ra.eventBoxBgOpacity, 0, 0.95)
      if (ebbgo !== undefined) app.eventBoxBgOpacity = ebbgo
      if (typeof ra.clipUnderlyingLabels === 'boolean') app.clipUnderlyingLabels = ra.clipUnderlyingLabels
      if (typeof ra.showTextHalo === 'boolean') app.showTextHalo = ra.showTextHalo
      if (typeof ra.showGridlines === 'boolean') app.showGridlines = ra.showGridlines
      if (typeof ra.showWorldIndicators === 'boolean') app.showWorldIndicators = ra.showWorldIndicators
      if (ra.worldGdpMode === 'always' || ra.worldGdpMode === 'first_polities' || ra.worldGdpMode === 'after_year' || ra.worldGdpMode === 'off')
        app.worldGdpMode = ra.worldGdpMode as OverlayGraphWorldIndicatorMode
      if (ra.worldGdpAfterYear === null) app.worldGdpAfterYear = null
      else {
        let wga = clampFiniteNumber(ra.worldGdpAfterYear, -10000, 9999)
        if (wga !== undefined) app.worldGdpAfterYear = Math.round(wga)
      }
      if (ra.worldPopMode === 'always' || ra.worldPopMode === 'first_polities' || ra.worldPopMode === 'after_year' || ra.worldPopMode === 'off')
        app.worldPopMode = ra.worldPopMode as OverlayGraphWorldIndicatorMode
      if (ra.worldPopAfterYear === null) app.worldPopAfterYear = null
      else {
        let wpa = clampFiniteNumber(ra.worldPopAfterYear, -10000, 9999)
        if (wpa !== undefined) app.worldPopAfterYear = Math.round(wpa)
      }
      let wis = clampFiniteNumber(ra.worldIndicatorScale, 1.0, 2.4)
      if (wis !== undefined) app.worldIndicatorScale = wis
      if (ra.timeWindow === 'auto' || ra.timeWindow === '50' || ra.timeWindow === '100' || ra.timeWindow === '250' || ra.timeWindow === '500' || ra.timeWindow === 'all')
        app.timeWindow = ra.timeWindow as OverlayGraphTimeWindow
      if (ra.yScale === 'linear' || ra.yScale === 'log')
        app.yScale = ra.yScale as OverlayGraphScaleMode
      if (ra.giniSortMode === 'gdp_rank' || ra.giniSortMode === 'gini_desc')
        app.giniSortMode = ra.giniSortMode as OverlayGraphGiniSortMode
      if (Object.keys(app).length > 0) og.appearance = app
    }
    if (Object.keys(og).length > 0)
      out.overlayGraph = og
  }

  if (Array.isArray(raw.enabledRasterIds)) {
    let clean_r = raw.enabledRasterIds
      .filter((arg0_id: any) => typeof arg0_id === 'string' && arg0_id.trim().length > 0 && arg0_id.length <= 128)
      .slice(0, 8)
    out.enabledRasterIds = Array.from(new Set(clean_r))
  }

  if (Array.isArray(raw.layerZOrder)) {
    let clean_z = raw.layerZOrder
      .filter((arg0_id: any) => typeof arg0_id === 'string' && arg0_id.trim().length > 0 && arg0_id.length <= 128)
      .slice(0, 32)
    if (clean_z.length > 0)
      out.layerZOrder = Array.from(new Set(clean_z))
  }

  if (raw.landOpacityByLayer && typeof raw.landOpacityByLayer === 'object' && !Array.isArray(raw.landOpacityByLayer)) {
    let clean_lo: Record<string, number> = {}
    let lo_keys = Object.keys(raw.landOpacityByLayer).slice(0, 48)
    for (let i = 0; i < lo_keys.length; i++) {
      let k = lo_keys[i]
      let v = clampFiniteNumber(raw.landOpacityByLayer[k], 0, 1)
      if (k && k.length <= 64 && v !== undefined)
        clean_lo[k] = v
    }
    if (Object.keys(clean_lo).length > 0)
      out.landOpacityByLayer = clean_lo
  }

  if (raw.nonLandOpacityByLayer && typeof raw.nonLandOpacityByLayer === 'object' && !Array.isArray(raw.nonLandOpacityByLayer)) {
    let clean_nlo: Record<string, number> = {}
    let nlo_keys = Object.keys(raw.nonLandOpacityByLayer).slice(0, 48)
    for (let i = 0; i < nlo_keys.length; i++) {
      let k = nlo_keys[i]
      let v = clampFiniteNumber(raw.nonLandOpacityByLayer[k], 0, 1)
      if (k && k.length <= 64 && v !== undefined)
        clean_nlo[k] = v
    }
    if (Object.keys(clean_nlo).length > 0)
      (out as any).nonLandOpacityByLayer = clean_nlo
  }

  if (raw.rasterStates && typeof raw.rasterStates === 'object' && !Array.isArray(raw.rasterStates)) {
    let clean_rs: Record<string, RasterLayerVisualState> = {}
    let rs_keys = Object.keys(raw.rasterStates).slice(0, 24)
    for (let i = 0; i < rs_keys.length; i++) {
      let k = rs_keys[i]
      let rs = raw.rasterStates[k]
      if (!k || k.length > 64 || !rs || typeof rs !== 'object')
        continue
      let op = clampFiniteNumber(rs.opacity, 0, 1) ?? 0.85
      let leg_op = clampFiniteNumber(rs.legendOpacity, 0, 1) ?? 1.0
      let lo = clampFiniteNumber(rs.landOpacity, 0, 1)
      let nlo = clampFiniteNumber(rs.nonLandOpacity, 0, 1)
      let iso = Array.isArray(rs.isolatedCategoryIds)
        ? rs.isolatedCategoryIds.filter((arg0_n: any) => typeof arg0_n === 'number' && Number.isFinite(arg0_n)).slice(0, 64)
        : []
      let exc = Array.isArray(rs.excludedCategoryIds)
        ? rs.excludedCategoryIds.filter((arg0_n: any) => typeof arg0_n === 'number' && Number.isFinite(arg0_n)).slice(0, 64)
        : []
      let clean_vs: Record<string, string | string[]> = {}
      if (rs.variableSelectors && typeof rs.variableSelectors === 'object' && !Array.isArray(rs.variableSelectors)) {
        let vs_keys = Object.keys(rs.variableSelectors).slice(0, 32)
        for (let x = 0; x < vs_keys.length; x++) {
          let vsk = vs_keys[x]
          if (!/^[A-Za-z0-9_-]+$/.test(vsk))
            continue
          let raw_vsv = rs.variableSelectors[vsk]
          if (typeof raw_vsv === 'string' && /^[A-Za-z0-9_.-]+$/.test(raw_vsv)) {
            clean_vs[vsk] = raw_vsv
          } else if (Array.isArray(raw_vsv)) {
            let clean_arr = raw_vsv.filter((arg0_v: any) => typeof arg0_v === 'string' && /^[A-Za-z0-9_.-]+$/.test(arg0_v))
            if (clean_arr.length > 0)
              clean_vs[vsk] = clean_arr
          }
        }
      }
      clean_rs[k] = {
        absoluteBreaks: typeof rs.absoluteBreaks === 'string' ? rs.absoluteBreaks.slice(0, 256) : '0, 10, 50, 100, 500, 1000',
        boundsMode: (typeof rs.boundsMode === 'string' && VALID_BOUNDS_MODES.has(rs.boundsMode)) ? (rs.boundsMode as BoundsMode) : 'Manual',
        clipMax: Boolean(rs.clipMax),
        colorPalette: (typeof rs.colorPalette === 'string' && VALID_PALETTES.has(rs.colorPalette)) ? (rs.colorPalette as ColorPalette) : 'Plasma',
        excludedCategoryIds: exc,
        invertPalette: Boolean(rs.invertPalette),
        isolatedCategoryIds: iso,
        ...(lo !== undefined ? { landOpacity: lo } : {}),
        legendOpacity: leg_op,
        legendSubtitle: typeof rs.legendSubtitle === 'string' ? rs.legendSubtitle.slice(0, 256) : '',
        legendTitle: typeof rs.legendTitle === 'string' ? rs.legendTitle.slice(0, 256) : k,
        logSigma: clampFiniteNumber(rs.logSigma, 0.0001, 100000000) ?? 1.0,
        maxValOverride: typeof rs.maxValOverride === 'string' ? rs.maxValOverride.slice(0, 64) : '',
        minValOverride: typeof rs.minValOverride === 'string' ? rs.minValOverride.slice(0, 64) : '',
        ...(nlo !== undefined ? { nonLandOpacity: nlo } : {}),
        opacity: op,
        percentileList: typeof rs.percentileList === 'string' ? rs.percentileList.slice(0, 256) : '0, 1, 5, 25, 50, 75, 95, 99, 100',
        scaleType: rs.scaleType === 'linear' ? 'linear' : 'pseudo-log',
        variableSelectors: clean_vs,
      }
    }
    if (Object.keys(clean_rs).length > 0)
      (out as any).rasterStates = clean_rs
  }

  if (typeof raw.countriesMode === 'boolean')
    out.countriesMode = raw.countriesMode

  if (Array.isArray(raw.mapModes)) {
    let clean_modes: PersistedMapModeEntry[] = []
    let seen_ids = new Set<string>()
    for (let i = 0; i < raw.mapModes.length; i++) {
      let m = raw.mapModes[i]
      if (m && typeof m.id === 'string' && VALID_MAP_MODE_IDS.has(m.id) && !seen_ids.has(m.id)) {
        seen_ids.add(m.id)
        clean_modes.push({
          active: Boolean(m.active),
          id: m.id as MapModeId,
        })
      }
    }
    if (clean_modes.length > 0)
      out.mapModes = clean_modes
  }

  if (raw.display && typeof raw.display === 'object') {
    let d: UrlDisplayOverride & { projection?: ProjectionType } = {}
    let rd = raw.display
    if (typeof rd.basemap === 'string' && (VALID_BASEMAPS.has(rd.basemap) || /^[A-Za-z0-9_-]+$/.test(rd.basemap)))
      d.basemap = rd.basemap
    if (typeof rd.legendPosition === 'string') {
      let norm_leg = rd.legendPosition.replace('centre', 'center')
      if (VALID_LEGEND_POSITIONS.has(norm_leg))
        d.legendPosition = norm_leg as LegendPosition
    }
    if (typeof rd.legendsVisible === 'boolean')
      d.legendsVisible = rd.legendsVisible
    if (typeof rd.lightMode === 'boolean')
      d.lightMode = rd.lightMode
    if (typeof rd.projection === 'string') {
      let resolved_proj = VALID_PROJECTIONS[rd.projection.toLowerCase()]
      if (resolved_proj)
        d.projection = resolved_proj
    }
    if (typeof rd.showGraticule === 'boolean')
      d.showGraticule = rd.showGraticule
    if (typeof rd.showTooltips === 'boolean')
      d.showTooltips = rd.showTooltips
    if (Object.keys(d).length > 0)
      out.display = d
  }

  if (raw.binning && typeof raw.binning === 'object') {
    let bn: Partial<BinningConfig> = {}
    let rbn = raw.binning
    if (typeof rbn.enabled === 'boolean') bn.enabled = rbn.enabled
    let bh = clampFiniteNumber(rbn.height, 30, 2160)
    if (bh !== undefined) bn.height = Math.round(bh)
    if (typeof rbn.method === 'string' && VALID_DOWNSAMPLE_METHODS.has(rbn.method)) bn.method = rbn.method as DownsampleMethod
    let bw = clampFiniteNumber(rbn.width, 60, 4320)
    if (bw !== undefined) bn.width = Math.round(bw)
    if (Object.keys(bn).length > 0)
      out.binning = bn
  }

  if (raw.visualisation && typeof raw.visualisation === 'object') {
    let v: UrlVisualisationOverride = {}
    let rv = raw.visualisation
    if (typeof rv.absoluteBreaks === 'string' && rv.absoluteBreaks.length <= 256) v.absoluteBreaks = rv.absoluteBreaks
    if (typeof rv.boundsMode === 'string' && VALID_BOUNDS_MODES.has(rv.boundsMode)) v.boundsMode = rv.boundsMode as BoundsMode
    if (typeof rv.clipMax === 'boolean') v.clipMax = rv.clipMax
    if (typeof rv.colorPalette === 'string' && VALID_PALETTES.has(rv.colorPalette)) v.colorPalette = rv.colorPalette as ColorPalette
    if (typeof rv.invertPalette === 'boolean') v.invertPalette = rv.invertPalette
    let sig = clampFiniteNumber(rv.logSigma, 0.0001, 100000000)
    if (sig !== undefined) v.logSigma = sig
    if (typeof rv.maxValOverride === 'string' && rv.maxValOverride.length <= 64) v.maxValOverride = rv.maxValOverride
    if (typeof rv.minValOverride === 'string' && rv.minValOverride.length <= 64) v.minValOverride = rv.minValOverride
    let op = clampFiniteNumber(rv.opacity, 0, 1.0)
    if (op !== undefined) v.opacity = op
    if (typeof rv.percentileList === 'string' && rv.percentileList.length <= 256) v.percentileList = rv.percentileList
    if (rv.scaleType === 'linear' || rv.scaleType === 'pseudo-log') v.scaleType = rv.scaleType as ScaleType
    if (typeof rv.snapToKeyframes === 'boolean') v.snapToKeyframes = rv.snapToKeyframes
    if (Object.keys(v).length > 0)
      out.visualisation = v
  }

  if (raw.timeline && typeof raw.timeline === 'object') {
    let tl: PersistedTimelineSettings = {}
    let rtl = raw.timeline
    if (typeof rtl.isCollapsed === 'boolean') tl.isCollapsed = rtl.isCollapsed
    if (typeof rtl.isLooping === 'boolean') tl.isLooping = rtl.isLooping
    let spd = clampFiniteNumber(rtl.playbackSpeed, 0.001, 100)
    if (spd !== undefined)
      tl.playbackSpeed = Math.max(0.001, Math.round(spd*1000)/1000)
    if (rtl.playbackSpeedMode === 'preset' || rtl.playbackSpeedMode === 'custom')
      tl.playbackSpeedMode = rtl.playbackSpeedMode
    if (rtl.customSpeedIncrement && typeof rtl.customSpeedIncrement === 'object') {
      let d_val = clampFiniteNumber(rtl.customSpeedIncrement.days, 0, 36500) ?? 0
      let m_val = clampFiniteNumber(rtl.customSpeedIncrement.months, 0, 12000) ?? 0
      let y_val = clampFiniteNumber(rtl.customSpeedIncrement.years, 0, 10000) ?? 0
      tl.customSpeedIncrement = {
        days: Math.round(d_val),
        months: Math.round(m_val),
        years: Math.round(y_val),
      }
    }
    if (rtl.playbackScheduler && typeof rtl.playbackScheduler === 'object' && !Array.isArray(rtl.playbackScheduler)) {
      let raw_ps = rtl.playbackScheduler
      let clean_items: PersistedPlaybackScheduleItem[] = []
      let seen_ids = new Set<string>()
      if (Array.isArray(raw_ps.items)) {
        for (let i = 0; i < raw_ps.items.length && clean_items.length < 64; i++) {
          let it = raw_ps.items[i]
          if (!it || typeof it !== 'object')
            continue
          let id_str = (typeof it.id === 'string' && it.id.trim().length > 0 && it.id.length <= 64)
            ? it.id.trim()
            : `sched_item_${i + 1}`
          if (seen_ids.has(id_str))
            id_str = `${id_str}_${i + 1}`
          seen_ids.add(id_str)
          let parseDateObj = (arg0_d: any, arg1_fallback_year: number): PersistedPlaybackScheduleDate => {
            let y_raw = clampFiniteNumber(arg0_d?.year, -10000, 9999)
            let y = y_raw !== undefined ? Math.trunc(y_raw) : arg1_fallback_year
            if (y === 0)
              y = 1
            let m = Math.round(clampFiniteNumber(arg0_d?.month, 1, 12) ?? 1)
            let d = Math.round(clampFiniteNumber(arg0_d?.day, 1, 31) ?? 1)
            return { day: d, hour: 0, minute: 0, month: m, year: y }
          }
          let sd = parseDateObj(it.startDate, 1900)
          let ed = parseDateObj(it.endDate, 1950)
          let spd_d = Math.round(clampFiniteNumber(it.speed?.days, 0, 36500) ?? 0)
          let spd_m = Math.round(clampFiniteNumber(it.speed?.months, 0, 12000) ?? 0)
          let spd_y = Math.round(clampFiniteNumber(it.speed?.years, 0, 10000) ?? 0)
          let item_type: 'delay' | 'interval' = it.type === 'delay' ? 'delay' : 'interval'
          let delay_sec = Math.round(clampFiniteNumber(it.delaySeconds, 1, 300) ?? 3)
          let show_cd = typeof it.showCountdown === 'boolean' ? it.showCountdown : true
          clean_items.push({
            delaySeconds: delay_sec,
            endDate: ed,
            id: id_str,
            showCountdown: show_cd,
            speed: { days: spd_d, months: spd_m, years: spd_y },
            startDate: sd,
            type: item_type,
          })
        }
      }
      tl.playbackScheduler = {
        enabled: Boolean(raw_ps.enabled),
        items: clean_items,
      }
    }
    if (rtl.overlayDate && typeof rtl.overlayDate === 'object') {
      let rod = rtl.overlayDate
      let od: Partial<OverlayDateConfig> = {}
      let valid_formats = new Set<string>([
        'd_mmmm_yyyy_era',
        'd_mmm_yyyy_era',
        'dd_dot_mm_dot_yyyy',
        'dd_sp_mm_sp_yyyy',
        'dd_slash_mm_yyyy',
        'yyyy_mm_dd',
        'mmmm_yyyy_era',
        'yyyy_era',
      ])
      let od_bg = clampFiniteNumber(rod.backgroundOpacity, 0, 0.95)
      if (od_bg !== undefined) od.backgroundOpacity = od_bg
      if (typeof rod.dateFormat === 'string' && valid_formats.has(rod.dateFormat))
        od.dateFormat = rod.dateFormat as OverlayDateFormat
      if (rod.fontColour === 'auto') od.fontColour = 'auto'
      else {
        let fc = parseHexColourToken(rod.fontColour)
        if (fc) od.fontColour = fc
      }
      let od_fs = clampFiniteNumber(rod.fontSize, 14, 72)
      if (od_fs !== undefined) od.fontSize = Math.round(od_fs)
      let od_pad = clampFiniteNumber(rod.justifiedPadding, 0, 48)
      if (od_pad !== undefined) od.justifiedPadding = Math.round(od_pad)
      if (typeof rod.locked === 'boolean') od.locked = rod.locked
      if (typeof rod.showTextHalo === 'boolean') od.showTextHalo = rod.showTextHalo
      if (rod.textAlign === 'left' || rod.textAlign === 'center' || rod.textAlign === 'right' || rod.textAlign === 'justified')
        od.textAlign = rod.textAlign as OverlayDateTextAlign
      if (rod.position === null) {
        od.position = null
      } else if (rod.position && typeof rod.position === 'object') {
        let pl = clampFiniteNumber(rod.position.left, 0, 4000)
        let pb = clampFiniteNumber(rod.position.bottom, 0, 2500)
        let pr = clampFiniteNumber(rod.position.right, 0, 4000)
        if (pl !== undefined && pb !== undefined) {
          od.position = {
            ...(rod.position.anchorX === 'right' || rod.position.anchorX === 'left' ? { anchorX: rod.position.anchorX } : {}),
            bottom: Math.round(pb),
            left: Math.round(pl),
            ...(pr !== undefined ? { right: Math.round(pr) } : {}),
          }
        }
      }
      if (Object.keys(od).length > 0)
        tl.overlayDate = od
    }
    if (Object.keys(tl).length > 0)
      out.timeline = tl
  }

  if (raw.manualUpload && typeof raw.manualUpload === 'object') {
    let mu: PersistedManualUploadSettings = {}
    let rmu = raw.manualUpload
    if (rmu.activeTab === 'raster' || rmu.activeTab === 'vector')
      mu.activeTab = rmu.activeTab
    if (rmu.appMode === 'Single Image' || rmu.appMode === 'Image Difference')
      mu.appMode = rmu.appMode
    if (typeof rmu.customVectorVisible === 'boolean')
      mu.customVectorVisible = rmu.customVectorVisible
    if (rmu.dataFormat === 'float32' || rmu.dataFormat === 'int32')
      mu.dataFormat = rmu.dataFormat
    if (Object.keys(mu).length > 0)
      out.manualUpload = mu
  }

  if (raw.layout && typeof raw.layout === 'object') {
    let lay: PersistedLayoutSettings = {}
    let rl = raw.layout
    let cw = clampFiniteNumber(rl.colourbarWidth, 200, 1200)
    if (cw !== undefined) lay.colourbarWidth = Math.round(cw)
    if (typeof rl.isSidebarCollapsed === 'boolean') lay.isSidebarCollapsed = rl.isSidebarCollapsed
    if (typeof rl.mapmodesCollapsed === 'boolean') lay.mapmodesCollapsed = rl.mapmodesCollapsed
    let exp_nodes = sanitiseBoolRecord(rl.mapmodesExpandedNodes)
    if (exp_nodes) lay.mapmodesExpandedNodes = exp_nodes
    let open_folders = sanitiseBoolRecord(rl.openFolders)
    if (open_folders) lay.openFolders = open_folders
    let sw = clampFiniteNumber(rl.sidebarWidth, 280, 1200)
    if (sw !== undefined) lay.sidebarWidth = Math.round(sw)
    if (typeof rl.userRole === 'string' && VALID_USER_ROLES.has(rl.userRole)) lay.userRole = rl.userRole as UserRole
    if (Object.keys(lay).length > 0)
      out.layout = lay
  }

  //Return statement
  return out
}


/**
 * Serialises and saves user settings and active mapmodes into `localStorage` if permissions allow.
 *
 * @param {PersistedUserSettings} arg0_settings
 *
 * @returns {boolean}
 */
export function saveUserSettings (arg0_settings: PersistedUserSettings): boolean {
  //Convert from parameters
  let settings = arg0_settings

  //Guard clauses
  if (!settings || typeof settings !== 'object') {
    console.error('[UserSettingsStorage] Invalid settings payload supplied to saveUserSettings.')
    return false
  }

  //Function body
  try {
    let serialised = JSON.stringify(settings)
    return writeLocalStorageItem(USER_SETTINGS_STORAGE_KEY, serialised)
  } catch (arg0_err) {
    console.error('[UserSettingsStorage] Failed to serialise settings:', arg0_err)
    return false
  }
}


/**
 * Safely writes a single string item to `localStorage`, returning whether the write succeeded.
 *
 * @param {string} arg0_key
 * @param {string} arg1_value
 *
 * @returns {boolean}
 */
export function writeLocalStorageItem (arg0_key: string, arg1_value: string): boolean {
  //Convert from parameters
  let key = arg0_key
  let value = arg1_value

  //Guard clauses
  if (typeof window === 'undefined' || !key)
    return false

  //Function body
  try {
    let storage = window.localStorage
    if (!storage)
      return false
    storage.setItem(key, value)
    return true
  } catch {
    return false
  }
}
