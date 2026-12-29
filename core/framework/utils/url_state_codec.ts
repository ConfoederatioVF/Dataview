/**
 * Shared URL state types, camera coordinate transforms, UF timestamp codec,
 * and low-level token helpers for Confoederatio Dataview.
 *
 * Contains zero DOM or Node.js `fs` dependencies so both client React hooks
 * and server middleware use identical parsing, clamping, and canonicalisation.
 *
 * @module core/framework/utils/url_state_codec
 */

import { invertEqualEarth, projectEqualEarth } from '../geopng/equal_earth.ts'
import type {
  BinningConfig,
  BoundsMode,
  CircleOverlayConfig,
  ColorPalette,
  HeightmapConfig,
  HistoricalBordersConfig,
  OverlayGraphConfig,
  ProjectionType,
  ScaleType,
  StadesterConfig,
} from '../geopng/types.ts'
import { formatRgbaColour, parseCssColour } from './colour_utils.ts'
import { UfDate, type UfDateObject } from './uf_date.ts'

export type LegendPosition =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'

export interface UrlCameraState {
  bearing?: number
  lat: number
  lng: number
  pitch?: number
  zoom: number
}

export interface UrlRsnaOverride {
  bucket?: string
  granularity?: 'active' | 'country' | 'subadmin' | 'city'
  indicator?: string
  source?: 'all' | 'harmonised' | 'br_mitchell' | 'wid' | 'global_collaboratory'
  windowYears?: number
}

export interface UrlVisualisationOverride {
  absoluteBreaks?: string
  boundsMode?: BoundsMode
  clipMax?: boolean
  colorPalette?: ColorPalette
  invertPalette?: boolean
  logSigma?: number
  maxValOverride?: string
  minValOverride?: string
  opacity?: number
  percentileList?: string
  scaleType?: ScaleType
  snapToKeyframes?: boolean
}

export interface UrlDisplayOverride {
  basemap?: string
  legendPosition?: LegendPosition
  legendsVisible?: boolean
  lightMode?: boolean
  showGraticule?: boolean
  showTooltips?: boolean
  uiVisible?: boolean
}

export interface ParsedUrlState {
  activeLayerId?: string
  activeVariableSelectors?: Record<string, string[]>
  binning?: Partial<BinningConfig>
  borders?: Partial<HistoricalBordersConfig> & { enabled?: boolean }
  camera?: Partial<UrlCameraState>
  circleOverlay?: Partial<CircleOverlayConfig>
  countriesMode?: boolean
  dateObj?: UfDateObject
  display?: UrlDisplayOverride
  excludedCategoryIds?: number[]
  hasAnyState: boolean
  heightmap?: Partial<HeightmapConfig>
  isDynamicUrl: boolean
  isHeadlessExport: boolean
  isNow?: boolean
  isOgCapture: boolean
  isolatedCategoryIds?: number[]
  landSurfaceMode?: 'raster' | 'vector'
  overlayGraph?: Partial<Omit<OverlayGraphConfig, 'appearance' | 'counts' | 'size'>> & {
    appearance?: Partial<OverlayGraphConfig['appearance']>
    counts?: Partial<OverlayGraphConfig['counts']>
    size?: Partial<OverlayGraphConfig['size']>
  }
  projection?: ProjectionType
  rsna?: UrlRsnaOverride
  selectedCountryKeys?: string[]
  stadester?: Partial<StadesterConfig> & { enabled?: boolean }
  syncMonthWithTimeline?: boolean
  timelineYear?: number
  ufTimestamp?: number
  visualisation?: UrlVisualisationOverride
}

export interface ShareUrlSnapshot {
  absoluteBreaks: string
  activeLayerId: string | null
  activeVariableSelectors: Record<string, string | string[]>
  basemap: string
  binningConfig: BinningConfig
  boundsMode: BoundsMode
  camera: UrlCameraState
  circleOverlayConfig: CircleOverlayConfig
  clipMax: boolean
  colorPalette: ColorPalette
  countriesMode: boolean
  excludedCategoryIds: number[]
  heightmapConfig: HeightmapConfig
  historicalBordersConfig: HistoricalBordersConfig
  invertPalette: boolean
  isNow: boolean
  isolatedCategoryIds: number[]
  landSurfaceMode: 'raster' | 'vector'
  legendPosition: LegendPosition
  lightMode: boolean
  logSigma: number
  maxValOverride: string
  minValOverride: string
  opacity: number
  overlayGraphConfig?: OverlayGraphConfig
  percentileList: string
  projection: ProjectionType
  rsnaConfig: {
    bucket: string
    granularity: 'active' | 'country' | 'subadmin' | 'city'
    indicator: string
    source: 'all' | 'harmonised' | 'br_mitchell' | 'wid' | 'global_collaboratory'
    windowYears: number
  }
  scaleType: ScaleType
  selectedCountryKeys: string[]
  showGraticule: boolean
  showTooltips: boolean
  snapToKeyframes: boolean
  stadesterConfig: StadesterConfig
  syncMonthWithTimeline: boolean
  timelineYear: number
  uiVisible: boolean
}

export interface ShareUrlDefaultsContext {
  borderDefaults?: {
    fillOpacity?: number
    lineStyle?: 'solid' | 'dashed' | 'dotted'
    strokeColor?: string
    strokeWidth?: number
  }
  defaultPercentileBreaks?: string
  layerDefaults?: {
    defaultRenderMode?: 'raster' | 'vector'
    hasSyncMonth?: boolean
    hasVariableSelectors?: boolean
    invertPalette?: boolean
    isRsna?: boolean
    logSigma?: number
    palette?: ColorPalette
    rsnaBucket?: string
    rsnaIndicator?: string
    rsnaSource?: string
    scaleType?: ScaleType
  }
  stadesterDefaults?: Partial<StadesterConfig>
}

export interface ParsedDateResult {
  dateObj: UfDateObject
  isNow: boolean
  timelineYear: number
  ufTimestamp: number
}

export let ANALYTICAL_BIT_CIRCLE = 2
export let ANALYTICAL_BIT_COUNTRY = 4
export let ANALYTICAL_BIT_OVERLAY_GRAPH = 8
export let ANALYTICAL_BIT_SPIKE = 1
export let CAMERA_PATH_REGEX = /^\/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)z(?:,(-?\d+(?:\.\d+)?)p)?(?:,(-?\d+(?:\.\d+)?)b)?\/?$/
export let DEFAULT_PERCENTILE_LIST = '0, 1, 5, 25, 50, 75, 95, 99, 100'
export let DEFAULT_UF_TIMESTAMP_1950 = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year: 1950 })
export let MIN_UF_TIMESTAMP = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year: -10000 })

export let STATE_QUERY_KEYS = [
  'b',
  'bin',
  'bn',
  'bo',
  'bord',
  'bs',
  'ci',
  'circle',
  'country',
  'cs',
  'd',
  'date',
  'disp',
  'dp',
  'exc',
  'iso',
  'l',
  'lat',
  'layer',
  'legend_position',
  'lm',
  'lng',
  'lsm',
  'm',
  'og',
  'overlay_graph',
  'p',
  'proj',
  'projection',
  'r',
  'rsna',
  's',
  'sm',
  'so',
  'sp',
  'spike',
  'st',
  'stad',
  't',
  'v',
  'vars',
  'vi',
  'vis',
  'zoom',
]

export let VALID_BASEMAPS = new Set<string>(['dark', 'light', 'none', 'satellite', 'topo'])
export let VALID_BOUNDS_MODES = new Set<string>(['Absolute', 'Manual', 'Percentile'])
export let VALID_DOWNSAMPLE_METHODS = new Set<string>(['average', 'maximum', 'minimum', 'near'])
export let VALID_LEGEND_POSITIONS = new Set<string>([
  'bottom-center',
  'bottom-left',
  'bottom-right',
  'top-center',
  'top-left',
  'top-right',
])
export let VALID_PALETTES = new Set<string>([
  'Blues', 'BrBG', 'BuGn', 'BuPu', 'Cividis', 'Cool', 'CubehelixDefault', 'GnBu',
  'Greens', 'Greys', 'Inferno', 'Magma', 'OrRd', 'Oranges', 'PRGn', 'PiYG',
  'Plasma', 'PuBu', 'PuBuGn', 'PuOr', 'PuRd', 'Purples', 'Rainbow', 'RdBu',
  'RdGy', 'RdPu', 'RdYlBu', 'RdYlGn', 'Reds', 'Sinebow', 'Spectral', 'Turbo',
  'Viridis', 'Warm', 'YlGn', 'YlGnBu', 'YlOrBr', 'YlOrRd',
])
export let VALID_PROJECTIONS: Record<string, ProjectionType> = {
  ee: 'EqualEarth',
  eq: 'Equirectangular',
  equalearth: 'EqualEarth',
  equirectangular: 'Equirectangular',
  g: 'Globe',
  globe: 'Globe',
  m: 'Mercator',
  mercator: 'Mercator',
}
export let VALID_RSNA_GRANULARITIES = new Set<string>(['active', 'city', 'country', 'subadmin'])
export let VALID_RSNA_SOURCES = new Set<string>(['all', 'br_mitchell', 'global_collaboratory', 'harmonised', 'wid'])
export let VALID_SPIKE_MODES = new Set<string>(['blend', 'linear', 'percentile'])
export let VALID_STADESTER_COLOR_MODES = new Set<string>(['continent', 'growth', 'population', 'region'])


/**
 * Applies a geographic camera specification onto a Deck.gl projection view state object.
 *
 * @param {ProjectionType} arg0_projection
 * @param {Partial<UrlCameraState>} arg1_camera
 * @param {any} arg2_base_view_state
 *
 * @returns {any}
 */
export function applyCameraLngLatToViewState (
  arg0_projection: ProjectionType,
  arg1_camera: Partial<UrlCameraState>,
  arg2_base_view_state: any
): any {
  //Convert from parameters
  let base_vs = (arg2_base_view_state && typeof arg2_base_view_state === 'object') ? { ...arg2_base_view_state } : {}
  let camera = arg1_camera
  let projection = arg0_projection

  //Declare local instance variables
  let has_lat = camera.lat !== undefined && Number.isFinite(camera.lat)
  let has_lng = camera.lng !== undefined && Number.isFinite(camera.lng)
  let lat = has_lat ? Math.max(-90, Math.min(90, camera.lat!)) : undefined
  let lng = has_lng ? normaliseLongitude(camera.lng!) : undefined

  //Function body
  //Clear any active Deck.gl transition/inertia fields so programmatic camera jumps settle verbatim
  delete base_vs.transitionDuration
  delete base_vs.transitionEasing
  delete base_vs.transitionInterpolator
  delete base_vs.transitionInterruption

  if (camera.zoom !== undefined && Number.isFinite(camera.zoom)) {
    let max_z = (projection === 'EqualEarth' || projection === 'Equirectangular') ? 10 : 18
    let min_z = (projection === 'EqualEarth' || projection === 'Equirectangular') ? 0.2 : 0
    base_vs.zoom = Math.max(min_z, Math.min(max_z, camera.zoom))
  }

  if (projection === 'EqualEarth') {
    if (lat !== undefined || lng !== undefined) {
      let cur_geo = (lat === undefined || lng === undefined) ? extractCameraLngLat('EqualEarth', base_vs) : null
      let eff_lng = lng !== undefined ? lng : cur_geo!.lng
      let eff_lat = lat !== undefined ? lat : cur_geo!.lat
      let projected = projectEqualEarth(eff_lng, eff_lat)
      base_vs.target = [projected[0], projected[1], 0]
    }
    if (camera.pitch !== undefined && Number.isFinite(camera.pitch))
      base_vs.rotationX = -Math.max(0, Math.min(85, Math.abs(camera.pitch)))
    if (camera.bearing !== undefined && Number.isFinite(camera.bearing))
      base_vs.rotationOrbit = normaliseAngle(camera.bearing)
  } else if (projection === 'Equirectangular') {
    if (lat !== undefined || lng !== undefined) {
      let cur_geo = (lat === undefined || lng === undefined) ? extractCameraLngLat('Equirectangular', base_vs) : null
      let eff_lng = lng !== undefined ? lng : cur_geo!.lng
      let eff_lat = lat !== undefined ? lat : cur_geo!.lat
      base_vs.target = [eff_lng, eff_lat, 0]
    }
    if (camera.pitch !== undefined && Number.isFinite(camera.pitch))
      base_vs.rotationX = -Math.max(0, Math.min(85, Math.abs(camera.pitch)))
    if (camera.bearing !== undefined && Number.isFinite(camera.bearing))
      base_vs.rotationOrbit = normaliseAngle(camera.bearing)
  } else {
    if (lat !== undefined)
      base_vs.latitude = Math.max(-85, Math.min(85, lat))
    if (lng !== undefined)
      base_vs.longitude = lng
    if (camera.pitch !== undefined && Number.isFinite(camera.pitch))
      base_vs.pitch = Math.max(0, Math.min(85, camera.pitch))
    if (camera.bearing !== undefined && Number.isFinite(camera.bearing))
      base_vs.bearing = normaliseAngle(camera.bearing)
  }

  //Return statement
  return base_vs
}


/**
 * Encodes a token inside a `~`-delimited compound query parameter while preserving readable safe characters.
 *
 * @param {string} arg0_val
 *
 * @returns {string}
 */
export function encodeQueryToken (arg0_val: string): string {
  //Convert from parameters
  let val = String(arg0_val)

  //Return statement
  return encodeURIComponent(val).replace(/%2C/g, ',').replace(/%2E/g, '.').replace(/%5F/g, '_')
}


/**
 * Encodes a top-level query value while keeping safe filename/ID characters unescaped.
 *
 * @param {string} arg0_val
 *
 * @returns {string}
 */
export function encodeQueryValue (arg0_val: string): string {
  //Convert from parameters
  let val = String(arg0_val)

  //Return statement
  return encodeURIComponent(val).replace(/%2E/g, '.').replace(/%5F/g, '_')
}


/**
 * Extracts a geographic camera position (`lat`, `lng`, `zoom`, `pitch`, `bearing`) from any Deck.gl projection view state.
 *
 * @param {ProjectionType} arg0_projection
 * @param {any} arg1_view_state
 *
 * @returns {UrlCameraState}
 */
export function extractCameraLngLat (
  arg0_projection: ProjectionType,
  arg1_view_state: any
): UrlCameraState {
  //Convert from parameters
  let projection = arg0_projection
  let vs = (arg1_view_state && typeof arg1_view_state === 'object') ? arg1_view_state : {}

  //Declare local instance variables
  let bearing = 0
  let lat = 20
  let lng = 0
  let pitch = 0
  let zoom = Number.isFinite(Number(vs.zoom)) ? Number(vs.zoom) : 0.95

  //Function body
  if (projection === 'EqualEarth') {
    let tx = Array.isArray(vs.target) && Number.isFinite(Number(vs.target[0])) ? Number(vs.target[0]) : 0
    let ty = Array.isArray(vs.target) && Number.isFinite(Number(vs.target[1])) ? Number(vs.target[1]) : 0
    let inv = invertEqualEarth(tx, ty)
    lng = Number.isFinite(inv[0]) ? inv[0] : 0
    lat = Number.isFinite(inv[1]) ? inv[1] : 0
    pitch = Math.max(0, Math.min(85, Math.abs(Number(vs.rotationX || 0))))
    bearing = normaliseAngle(Number(vs.rotationOrbit || 0))
  } else if (projection === 'Equirectangular') {
    lng = Array.isArray(vs.target) && Number.isFinite(Number(vs.target[0])) ? normaliseLongitude(Number(vs.target[0])) : 0
    lat = Array.isArray(vs.target) && Number.isFinite(Number(vs.target[1])) ? Math.max(-90, Math.min(90, Number(vs.target[1]))) : 0
    pitch = Math.max(0, Math.min(85, Math.abs(Number(vs.rotationX || 0))))
    bearing = normaliseAngle(Number(vs.rotationOrbit || 0))
  } else {
    lat = Number.isFinite(Number(vs.latitude)) ? Math.max(-85, Math.min(85, Number(vs.latitude))) : 20
    lng = Number.isFinite(Number(vs.longitude)) ? normaliseLongitude(Number(vs.longitude)) : 0
    pitch = Math.max(0, Math.min(85, Number(vs.pitch || 0)))
    bearing = normaliseAngle(Number(vs.bearing || 0))
  }

  //Return statement
  return {
    bearing,
    lat,
    lng,
    pitch,
    zoom,
  }
}


/**
 * Formats a finite number cleanly with at most `arg1_decimals` decimal places and no trailing zeroes.
 *
 * @param {number} arg0_num
 * @param {number} [arg1_decimals=2]
 *
 * @returns {string}
 */
export function formatCompactNumber (arg0_num: number, arg1_decimals: number = 2): string {
  //Convert from parameters
  let decimals = Math.max(0, Math.min(6, Math.trunc(arg1_decimals)))
  let num = arg0_num

  //Guard clauses
  if (!Number.isFinite(num))
    return '0'

  //Declare local instance variables
  let fixed = num.toFixed(decimals)
  let trimmed = fixed.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '')

  //Return statement
  return (trimmed === '-0') ? '0' : trimmed
}


/**
 * Formats a UfDateObject into a legacy ISO-like date string (`YYYY-MM-DD` or `-YYYY-MM-DD`).
 *
 * @param {UfDateObject} arg0_date
 *
 * @returns {string}
 */
export function formatUrlDate (arg0_date: UfDateObject): string {
  //Convert from parameters
  let date = arg0_date

  //Declare local instance variables
  let day = String(Math.max(1, Math.min(31, Math.trunc(date.day || 1)))).padStart(2, '0')
  let month = String(Math.max(1, Math.min(12, Math.trunc(date.month || 1)))).padStart(2, '0')
  let year = Math.trunc(date.year || 1950)

  //Function body
  if (year === 0)
    year = 1

  //Return statement
  return `${year}-${month}-${day}`
}


/**
 * Converts a `UfDateObject` or fractional timeline year into a canonical signed integer UF timestamp
 * (minutes from 1 January 0AD 00:00 GMT+0), optionally snapping to daily 00:00 GMT+0 for cache determinism.
 *
 * @param {UfDateObject | number} arg0_date_or_year
 * @param {boolean} [arg1_snap_to_day=true]
 *
 * @returns {number}
 */
export function formatUrlUfTimestamp (
  arg0_date_or_year: UfDateObject | number,
  arg1_snap_to_day: boolean = true
): number {
  //Convert from parameters
  let input = arg0_date_or_year
  let snap_to_day = Boolean(arg1_snap_to_day)

  //Declare local instance variables
  let date_obj: UfDateObject

  //Function body
  if (typeof input === 'number') {
    date_obj = Number.isFinite(input)
      ? UfDate.fromFractionalYear(input)
      : { day: 1, hour: 0, minute: 0, month: 1, year: 1950 }
  } else {
    date_obj = { ...input }
  }

  let year = Math.trunc(date_obj.year || 1950)
  if (year === 0)
    year = 1
  let month = Math.max(1, Math.min(12, Math.trunc(date_obj.month || 1)))
  let max_day = UfDate.getDaysInMonth(year, month)
  let day = Math.max(1, Math.min(max_day, Math.trunc(date_obj.day || 1)))
  let hour = snap_to_day ? 0 : Math.max(0, Math.min(23, Math.trunc(date_obj.hour || 0)))
  let minute = snap_to_day ? 0 : Math.max(0, Math.min(59, Math.trunc(date_obj.minute || 0)))

  //Return statement
  return Math.trunc(UfDate.getTimestamp({ day, hour, minute, month, year }))
}


/**
 * Returns whether a fractional year represents the live present ("Now") milestone in GMT+0.
 *
 * @param {number} arg0_timeline_year
 * @param {Date} [arg1_now]
 *
 * @returns {boolean}
 */
export function isDateLockedToNow (arg0_timeline_year: number, arg1_now?: Date): boolean {
  //Convert from parameters
  let now = (arg1_now) ? arg1_now : new Date()
  let timeline_year = arg0_timeline_year

  //Guard clauses
  if (!Number.isFinite(timeline_year))
    return false

  //Declare local instance variables
  let parsed = UfDate.fromFractionalYear(timeline_year)
  let today = UfDate.getCurrentGmtDate(now)
  let today_frac = UfDate.toFractionalYear(today)

  //Function body
  if (parsed.year === today.year && parsed.month === today.month && parsed.day === today.day)
    return true
  if (timeline_year >= today_frac - 0.5/366)
    return true

  //Return statement
  return false
}


/**
 * Returns whether a URL pathname and query string represent a dynamic shareable map link rather than the base homepage.
 *
 * @param {string} arg0_pathname
 * @param {string} [arg1_search='']
 *
 * @returns {boolean}
 */
export function isDynamicMapUrl (arg0_pathname: string, arg1_search: string = ''): boolean {
  //Convert from parameters
  let pathname = String(arg0_pathname || '/')
  let search = String(arg1_search || '')

  //Guard clauses
  if (isShareableMapPathname(pathname))
    return true

  //Declare local instance variables
  let params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)

  //Function body
  for (let i = 0; i < STATE_QUERY_KEYS.length; i++) {
    if (params.has(STATE_QUERY_KEYS[i]))
      return true
  }

  //Return statement
  return false
}


/**
 * Returns whether a pathname matches the Google Maps-style camera path `/@<lat>,<lng>,<zoom>z[,<pitch>p][,<bearing>b]`.
 * Explicitly excludes Vite internal paths such as `/@vite/client` or `/@react-refresh`.
 *
 * @param {string} arg0_pathname
 *
 * @returns {boolean}
 */
export function isShareableMapPathname (arg0_pathname: string): boolean {
  //Convert from parameters
  let pathname = String(arg0_pathname || '')

  //Return statement
  return CAMERA_PATH_REGEX.test(pathname)
}


/**
 * Wraps an angle in degrees into the canonical `(-180, 180]` range.
 *
 * @param {number} arg0_deg
 *
 * @returns {number}
 */
export function normaliseAngle (arg0_deg: number): number {
  //Convert from parameters
  let deg = arg0_deg

  //Guard clauses
  if (!Number.isFinite(deg))
    return 0
  if (deg > -180 && deg <= 180)
    return deg === 0 ? 0 : deg

  //Declare local instance variables
  let wrapped = ((((deg + 180)%360) + 360)%360) - 180

  //Return statement
  return wrapped
}


/**
 * Wraps a longitude into `[-180, 180]`.
 *
 * @param {number} arg0_lng
 *
 * @returns {number}
 */
export function normaliseLongitude (arg0_lng: number): number {
  //Convert from parameters
  let lng = arg0_lng

  //Guard clauses
  if (!Number.isFinite(lng))
    return 0
  if (lng >= -180 && lng <= 180)
    return lng

  //Return statement
  return normaliseAngle(lng)
}


/**
 * Normalises a comma-separated numeric break list into a compact `n1,n2,n3` token string.
 *
 * @param {string} arg0_list
 *
 * @returns {string}
 */
export function normaliseNumberListString (arg0_list: string): string {
  //Convert from parameters
  let list = String(arg0_list || '')

  //Declare local instance variables
  let nums = list
    .split(/[\s,]+/)
    .map((arg0_s) => parseFloat(arg0_s.trim()))
    .filter((arg0_n) => Number.isFinite(arg0_n))

  //Return statement
  return nums.map((arg0_n) => formatCompactNumber(arg0_n, 4)).join(',')
}


/**
 * Parses a boolean flag from URL tokens (`1`/`true`/`yes` vs `0`/`false`/`no`).
 *
 * @param {string | undefined} arg0_raw
 *
 * @returns {boolean | undefined}
 */
export function parseBoolToken (arg0_raw: string | undefined): boolean | undefined {
  //Convert from parameters
  let raw = arg0_raw

  //Guard clauses
  if (raw === undefined || raw === null || raw === '')
    return undefined

  //Declare local instance variables
  let lower = raw.trim().toLowerCase()

  //Return statement
  if (lower === '1' || lower === 'true' || lower === 'yes')
    return true
  if (lower === '0' || lower === 'false' || lower === 'no')
    return false
  return undefined
}


/**
 * Parses a compound `~`-delimited `key:value` query string into a plain dictionary.
 *
 * @param {string | null} arg0_raw
 *
 * @returns {Record<string, string>}
 */
export function parseCompoundMap (arg0_raw: string | null): Record<string, string> {
  //Convert from parameters
  let raw = arg0_raw

  //Declare local instance variables
  let result: Record<string, string> = {}

  //Guard clauses
  if (!raw)
    return result

  //Function body
  let segments = raw.split('~')
  for (let i = 0; i < segments.length; i++) {
    let seg = segments[i]
    if (!seg)
      continue
    let colon_idx = seg.indexOf(':')
    if (colon_idx <= 0)
      continue
    let key = seg.slice(0, colon_idx).trim()
    let val = seg.slice(colon_idx + 1).trim()
    if (key) {
      try {
        result[key] = decodeURIComponent(val)
      } catch {
        result[key] = val
      }
    }
  }

  //Return statement
  return result
}


/**
 * Parses a raw hex (6/8-digit, with or without leading `#`) or `rgb(...)`/`rgba(...)` colour token into canonical RGBA notation.
 *
 * @param {string | undefined} arg0_raw
 *
 * @returns {string | undefined}
 */
export function parseHexColourToken (arg0_raw: string | undefined): string | undefined {
  //Convert from parameters
  let parsed = parseCssColour(arg0_raw)

  //Guard clauses
  if (!parsed)
    return undefined

  //Return statement
  return formatRgbaColour(parsed)
}


/**
 * Parses a finite number within optional `[min, max]` bounds.
 *
 * @param {string | undefined | null} arg0_raw
 * @param {number} [arg1_min]
 * @param {number} [arg2_max]
 *
 * @returns {number | undefined}
 */
export function parseNumberToken (
  arg0_raw: string | undefined | null,
  arg1_min?: number,
  arg2_max?: number
): number | undefined {
  //Convert from parameters
  let max_val = arg2_max
  let min_val = arg1_min
  let raw = arg0_raw

  //Guard clauses
  if (raw === undefined || raw === null || raw === '')
    return undefined

  //Declare local instance variables
  let num = parseFloat(raw)

  //Guard clauses
  if (!Number.isFinite(num))
    return undefined

  //Function body
  if (min_val !== undefined)
    num = Math.max(min_val, num)
  if (max_val !== undefined)
    num = Math.min(max_val, num)

  //Return statement
  return num
}


/**
 * Parses a legacy date query string (`now`, `YYYY-MM-DD`, `-YYYY-MM-DD`, `YYYY`, or UF date string) into date state.
 *
 * @param {string} arg0_raw
 * @param {Date} [arg1_now]
 *
 * @returns {ParsedDateResult | null}
 */
export function parseUrlDateToken (
  arg0_raw: string,
  arg1_now?: Date
): ParsedDateResult | null {
  //Convert from parameters
  let now = (arg1_now) ? arg1_now : new Date()
  let raw = String(arg0_raw || '').trim()

  //Guard clauses
  if (!raw)
    return null

  //Declare local instance variables
  let today = UfDate.getCurrentGmtDate(now)
  let today_frac = UfDate.toFractionalYear(today)
  let today_ts = UfDate.getTimestamp(today)

  //Function body
  if (raw.toLowerCase() === 'now') {
    return {
      dateObj: today,
      isNow: true,
      timelineYear: today_frac,
      ufTimestamp: today_ts,
    }
  }

  let iso_match = raw.match(/^(-?\d+)-(\d{1,2})-(\d{1,2})$/)
  if (iso_match) {
    let yr = parseInt(iso_match[1], 10)
    if (yr === 0)
      yr = 1
    yr = Math.max(-10000, Math.min(today.year + 5, yr))
    let month = Math.max(1, Math.min(12, parseInt(iso_match[2], 10)))
    let max_day = UfDate.getDaysInMonth(yr, month)
    let day = Math.max(1, Math.min(max_day, parseInt(iso_match[3], 10)))
    let date_obj: UfDateObject = { day, hour: 0, minute: 0, month, year: yr }
    let frac = UfDate.toFractionalYear(date_obj)
    let ts = UfDate.getTimestamp(date_obj)
    let locked_now = (yr === today.year && month === today.month && day === today.day) || frac >= today_frac - 0.5/366

    return {
      dateObj: locked_now ? today : date_obj,
      isNow: locked_now,
      timelineYear: locked_now ? today_frac : frac,
      ufTimestamp: locked_now ? today_ts : ts,
    }
  }

  if (/^-?\d+(\.\d+)?$/.test(raw)) {
    let frac_yr = parseFloat(raw)
    if (Math.abs(frac_yr) < 0.001)
      frac_yr = 1
    frac_yr = Math.max(-10000, Math.min(today_frac, frac_yr))
    let date_obj = UfDate.fromFractionalYear(frac_yr)
    let locked_now = isDateLockedToNow(frac_yr, now)
    let snapped_ts = formatUrlUfTimestamp(date_obj, true)
    return {
      dateObj: locked_now ? today : date_obj,
      isNow: locked_now,
      timelineYear: locked_now ? today_frac : frac_yr,
      ufTimestamp: locked_now ? today_ts : snapped_ts,
    }
  }

  let uf_parsed = UfDate.convertStringToDate(raw)
  if (uf_parsed) {
    let yr = uf_parsed.year === 0 ? 1 : Math.max(-10000, Math.min(today.year + 5, uf_parsed.year))
    let month = Math.max(1, Math.min(12, uf_parsed.month || 1))
    let day = Math.max(1, Math.min(UfDate.getDaysInMonth(yr, month), uf_parsed.day || 1))
    let date_obj: UfDateObject = { day, hour: 0, minute: 0, month, year: yr }
    let frac = UfDate.toFractionalYear(date_obj)
    let locked_now = isDateLockedToNow(frac, now)
    let ts = UfDate.getTimestamp(date_obj)
    return {
      dateObj: locked_now ? today : date_obj,
      isNow: locked_now,
      timelineYear: locked_now ? today_frac : frac,
      ufTimestamp: locked_now ? today_ts : ts,
    }
  }

  //Return statement
  return null
}


/**
 * Parses a native Confoederatio UF timestamp token (`t=833034240`, `t=-23048640`, `t=t_833034240`, or `t=now`)
 * into exact `UfDateObject`, fractional `timelineYear`, and `ufTimestamp` state.
 *
 * @param {string} arg0_raw
 * @param {Date} [arg1_now]
 *
 * @returns {ParsedDateResult | null}
 */
export function parseUrlUfTimestampToken (
  arg0_raw: string,
  arg1_now?: Date
): ParsedDateResult | null {
  //Convert from parameters
  let now = (arg1_now) ? arg1_now : new Date()
  let raw = String(arg0_raw || '').trim()

  //Guard clauses
  if (!raw)
    return null

  //Declare local instance variables
  let today = UfDate.getCurrentGmtDate(now)
  let today_frac = UfDate.toFractionalYear(today)
  let today_ts = UfDate.getTimestamp(today)

  //Function body
  if (raw.toLowerCase() === 'now') {
    return {
      dateObj: today,
      isNow: true,
      timelineYear: today_frac,
      ufTimestamp: today_ts,
    }
  }

  if (!/^(?:t_|tz_)?-?\d+$/.test(raw))
    return null

  let parsed_int = Math.trunc(UfDate.convertTimestampToInt(raw))
  if (!Number.isFinite(parsed_int))
    return null

  let max_ts = UfDate.getTimestamp({ day: 31, hour: 23, minute: 59, month: 12, year: today.year + 5 })
  let clamped_ts = Math.max(MIN_UF_TIMESTAMP, Math.min(max_ts, parsed_int))
  let date_obj = UfDate.convertTimestampToDate(clamped_ts)

  //Normalise astronomical year 0 cleanly to 1AD
  if (date_obj.year === 0) {
    date_obj = {
      day: date_obj.day,
      hour: date_obj.hour || 0,
      minute: date_obj.minute || 0,
      month: date_obj.month,
      year: 1,
    }
    clamped_ts = Math.trunc(UfDate.getTimestamp(date_obj))
  }

  let locked_now = (
    clamped_ts >= today_ts ||
    (date_obj.year === today.year && date_obj.month === today.month && date_obj.day === today.day)
  )
  let frac = UfDate.toFractionalYear(date_obj)

  //Return statement
  return {
    dateObj: locked_now ? today : date_obj,
    isNow: locked_now,
    timelineYear: locked_now ? today_frac : frac,
    ufTimestamp: locked_now ? today_ts : clamped_ts,
  }
}
