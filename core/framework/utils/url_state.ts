/**
 * Shared URL state encoder/decoder for Confoederatio Dataview.
 *
 * Encodes camera coordinates (`/@lat,lng,zoomz[,pitchp][,bearingb]`), date (or `now`),
 * projection, active mapmodes, and display settings into compact, shareable URLs.
 * Contains zero DOM dependencies so both client React hooks and Node.js server middleware
 * parse and canonicalise URLs identically.
 *
 * @module core/framework/utils/url_state
 */

import { invertEqualEarth, projectEqualEarth } from '../geopng/equal_earth.ts'
import {
  DEFAULT_HISTORICAL_BORDERS_CONFIG,
  DEFAULT_UNIFIED_TIERS,
  normaliseBorderDatasetId,
  type BinningConfig,
  type BoundsMode,
  type CircleOverlayConfig,
  type ColorPalette,
  type DownsampleMethod,
  type HeightmapConfig,
  type HistoricalBordersConfig,
  type ProjectionType,
  type ScaleType,
  type SpikeHeightScaleMode,
  type StadesterColorMode,
  type StadesterConfig,
  type UnifiedBorderTierConfig,
} from '../geopng/types.ts'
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
  performantMode?: boolean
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
  hasAnyState: boolean
  heightmap?: Partial<HeightmapConfig>
  isDynamicUrl: boolean
  isHeadlessExport: boolean
  isNow?: boolean
  isOgCapture: boolean
  isolatedCategoryId?: number | null
  landSurfaceMode?: 'raster' | 'vector'
  projection?: ProjectionType
  rsna?: UrlRsnaOverride
  selectedCountryKeys?: string[]
  stadester?: Partial<StadesterConfig> & { enabled?: boolean }
  syncMonthWithTimeline?: boolean
  timelineYear?: number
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
  heightmapConfig: HeightmapConfig
  historicalBordersConfig: HistoricalBordersConfig
  invertPalette: boolean
  isNow: boolean
  isolatedCategoryId: number | null
  landSurfaceMode: 'raster' | 'vector'
  legendPosition: LegendPosition
  logSigma: number
  maxValOverride: string
  minValOverride: string
  opacity: number
  percentileList: string
  performantMode: boolean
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

let CAMERA_PATH_REGEX = /^\/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?)z(?:,(-?\d+(?:\.\d+)?)p)?(?:,(-?\d+(?:\.\d+)?)b)?\/?$/
let DEFAULT_PERCENTILE_LIST = '0, 1, 5, 25, 50, 75, 95, 99, 100'
let VALID_BASEMAPS = new Set<string>(['dark', 'light', 'none', 'satellite', 'topo'])
let VALID_BOUNDS_MODES = new Set<string>(['Absolute', 'Manual', 'Percentile'])
let VALID_DOWNSAMPLE_METHODS = new Set<string>(['average', 'maximum', 'minimum', 'near'])
let VALID_LEGEND_POSITIONS = new Set<string>([
  'bottom-center',
  'bottom-left',
  'bottom-right',
  'top-center',
  'top-left',
  'top-right',
])
let VALID_PALETTES = new Set<string>([
  'Blues', 'BrBG', 'BuGn', 'BuPu', 'Cividis', 'Cool', 'CubehelixDefault', 'GnBu',
  'Greens', 'Greys', 'Inferno', 'Magma', 'OrRd', 'Oranges', 'PRGn', 'PiYG',
  'Plasma', 'PuBu', 'PuBuGn', 'PuOr', 'PuRd', 'Purples', 'Rainbow', 'RdBu',
  'RdGy', 'RdPu', 'RdYlBu', 'RdYlGn', 'Reds', 'Sinebow', 'Spectral', 'Turbo',
  'Viridis', 'Warm', 'YlGn', 'YlGnBu', 'YlOrBr', 'YlOrRd',
])
let VALID_PROJECTIONS: Record<string, ProjectionType> = {
  ee: 'EqualEarth',
  eq: 'Equirectangular',
  equalearth: 'EqualEarth',
  equirectangular: 'Equirectangular',
  g: 'Globe',
  globe: 'Globe',
  m: 'Mercator',
  mercator: 'Mercator',
}
let VALID_RSNA_GRANULARITIES = new Set<string>(['active', 'city', 'country', 'subadmin'])
let VALID_RSNA_SOURCES = new Set<string>(['all', 'br_mitchell', 'global_collaboratory', 'harmonised', 'wid'])
let VALID_SPIKE_MODES = new Set<string>(['blend', 'linear', 'percentile'])
let VALID_STADESTER_COLOR_MODES = new Set<string>(['continent', 'growth', 'population', 'region'])
let STATE_QUERY_KEYS = [
  'bin',
  'bord',
  'bs',
  'ci',
  'circle',
  'country',
  'cs',
  'd',
  'date',
  'disp',
  'iso',
  'l',
  'lat',
  'layer',
  'legend_position',
  'lng',
  'lsm',
  'proj',
  'projection',
  'rsna',
  'sm',
  'sp',
  'spike',
  'st',
  'stad',
  'v',
  'vars',
  'vis',
  'zoom',
]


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
  if (camera.zoom !== undefined && Number.isFinite(camera.zoom)) {
    let max_z = (projection === 'EqualEarth' || projection === 'Equirectangular') ? 10 : 18
    let min_z = (projection === 'EqualEarth' || projection === 'Equirectangular') ? 0.2 : 0
    base_vs.zoom = Math.max(min_z, Math.min(max_z, camera.zoom))
  }

  if (projection === 'EqualEarth') {
    if (lat !== undefined && lng !== undefined) {
      let projected = projectEqualEarth(lng, lat)
      base_vs.target = [projected[0], projected[1], 0]
    }
    if (camera.pitch !== undefined && Number.isFinite(camera.pitch))
      base_vs.rotationX = -Math.max(0, Math.min(85, Math.abs(camera.pitch)))
    if (camera.bearing !== undefined && Number.isFinite(camera.bearing))
      base_vs.rotationOrbit = normaliseAngle(camera.bearing)
  } else if (projection === 'Equirectangular') {
    if (lat !== undefined && lng !== undefined)
      base_vs.target = [lng, lat, 0]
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
 * Builds a clean, human-readable Google Maps-style shareable URL (`/@lat,lng,zoomz?...`) from live application state.
 *
 * @param {ShareUrlSnapshot} arg0_snapshot
 * @param {ShareUrlDefaultsContext} [arg1_defaults]
 *
 * @returns {string}
 */
export function buildShareUrl (
  arg0_snapshot: ShareUrlSnapshot,
  arg1_defaults?: ShareUrlDefaultsContext
): string {
  //Convert from parameters
  let defaults = (arg1_defaults) ? arg1_defaults : {}
  let snap = arg0_snapshot

  //Declare local instance variables
  let b_defaults = defaults.borderDefaults || {}
  let cam = snap.camera
  let cam_lat = formatCompactNumber(Math.max(-90, Math.min(90, cam.lat)), 4)
  let cam_lng = formatCompactNumber(normaliseLongitude(cam.lng), 4)
  let cam_zoom = formatCompactNumber(Math.max(0, Math.min(18, cam.zoom)), 2)
  let l_defaults = defaults.layerDefaults || {}
  let params_array: string[] = []
  let path_segment = `/@${cam_lat},${cam_lng},${cam_zoom}z`
  let s_defaults = defaults.stadesterDefaults || {}

  //Function body
  if (cam.pitch !== undefined && Number.isFinite(cam.pitch) && Math.abs(cam.pitch) >= 0.5)
    path_segment += `,${formatCompactNumber(Math.max(0, Math.min(85, Math.abs(cam.pitch))), 1)}p`
  if (cam.bearing !== undefined && Number.isFinite(cam.bearing) && Math.abs(normaliseAngle(cam.bearing)) >= 0.5)
    path_segment += `,${formatCompactNumber(normaliseAngle(cam.bearing), 1)}b`

  //1. Date (or 'now' when locked to present)
  if (snap.isNow || isDateLockedToNow(snap.timelineYear)) {
    params_array.push('d=now')
  } else {
    let date_obj = UfDate.fromFractionalYear(snap.timelineYear)
    params_array.push(`d=${formatUrlDate(date_obj)}`)
  }

  //2. Projection
  params_array.push(`proj=${snap.projection}`)

  //3. Active primary mapmode layer & variable selectors
  let layer_id = snap.activeLayerId || 'default_basemap'
  params_array.push(`l=${encodeQueryValue(layer_id)}`)

  if (l_defaults.hasVariableSelectors && snap.activeVariableSelectors) {
    let sel_parts: string[] = []
    let sel_keys = Object.keys(snap.activeVariableSelectors).sort()
    for (let i = 0; i < sel_keys.length; i++) {
      let sk = sel_keys[i]
      let raw_v = snap.activeVariableSelectors[sk]
      let vals = Array.isArray(raw_v) ? raw_v : (raw_v ? [raw_v] : [])
      let clean_vals = vals.filter((arg0_v) => typeof arg0_v === 'string' && arg0_v.length > 0)
      if (clean_vals.length > 0)
        sel_parts.push(`${encodeQueryToken(sk)}:${clean_vals.map(encodeQueryToken).join(',')}`)
    }
    if (sel_parts.length > 0)
      params_array.push(`v=${sel_parts.join('~')}`)
  }

  if (l_defaults.hasSyncMonth && !snap.syncMonthWithTimeline)
    params_array.push('sm=0')

  if (layer_id === 'land_surface') {
    let def_lsm = l_defaults.defaultRenderMode || 'raster'
    if (snap.landSurfaceMode !== def_lsm)
      params_array.push(`lsm=${snap.landSurfaceMode}`)
  }

  if (snap.isolatedCategoryId !== null && snap.isolatedCategoryId !== undefined && Number.isFinite(snap.isolatedCategoryId))
    params_array.push(`iso=${Math.trunc(snap.isolatedCategoryId)}`)

  if (l_defaults.isRsna && snap.rsnaConfig) {
    let rsna_parts: string[] = []
    if (snap.rsnaConfig.bucket && snap.rsnaConfig.bucket !== (l_defaults.rsnaBucket || 'J_NATIONAL_ACCOUNTS'))
      rsna_parts.push(`b:${encodeQueryToken(snap.rsnaConfig.bucket)}`)
    if (snap.rsnaConfig.indicator && snap.rsnaConfig.indicator !== (l_defaults.rsnaIndicator || 'gdp_fy2000'))
      rsna_parts.push(`i:${encodeQueryToken(snap.rsnaConfig.indicator)}`)
    if (snap.rsnaConfig.source && snap.rsnaConfig.source !== (l_defaults.rsnaSource || 'harmonised'))
      rsna_parts.push(`s:${encodeQueryToken(snap.rsnaConfig.source)}`)
    if (snap.rsnaConfig.granularity && snap.rsnaConfig.granularity !== 'active')
      rsna_parts.push(`g:${encodeQueryToken(snap.rsnaConfig.granularity)}`)
    if (snap.rsnaConfig.windowYears && snap.rsnaConfig.windowYears !== 5)
      rsna_parts.push(`w:${Math.trunc(snap.rsnaConfig.windowYears)}`)
    if (rsna_parts.length > 0)
      params_array.push(`rsna=${rsna_parts.join('~')}`)
  }

  //4. Stadestér cities overlay & display overrides
  if (!snap.stadesterConfig.enabled) {
    params_array.push('stad=0')
  } else {
    let stad_ds = snap.stadesterConfig.dataset || 'stadester_2.0'
    params_array.push(`stad=${encodeQueryValue(stad_ds)}`)

    let st_parts: string[] = []
    let def_cm = s_defaults.colorMode ?? 'growth'
    let def_gp = s_defaults.growthPalette ?? 'Rainbow'
    let def_pp = s_defaults.populationPalette ?? 'Plasma'
    let def_rp = s_defaults.regionPalette ?? 'Default'
    let def_filled = s_defaults.filled ?? true
    let def_halo = s_defaults.halo ?? false
    let def_op = s_defaults.opacity ?? 0.7
    let def_mp = s_defaults.minPop ?? 1000
    let def_mc = s_defaults.maxCities ?? 4000
    let def_bs = s_defaults.bubbleSize ?? 0.4
    let def_lc = s_defaults.largeCityContrast ?? 1.0
    let def_lb = s_defaults.showLabels ?? true
    let def_col = s_defaults.labelCollision ?? true
    let def_hc = s_defaults.heuristicCulling ?? true
    let def_cap = s_defaults.showCapitals ?? true
    let def_cu = s_defaults.showCapitalUnderlines ?? false
    let def_ccm = s_defaults.capitalColorMode ?? 'state'
    let def_ccc = (s_defaults.capitalConstantColor ?? '#FFDC00').replace(/^#/, '').toLowerCase()

    if (snap.stadesterConfig.colorMode !== def_cm)
      st_parts.push(`cm:${snap.stadesterConfig.colorMode}`)
    if (snap.stadesterConfig.growthPalette && snap.stadesterConfig.growthPalette !== def_gp)
      st_parts.push(`gp:${encodeQueryToken(snap.stadesterConfig.growthPalette)}`)
    if (snap.stadesterConfig.populationPalette && snap.stadesterConfig.populationPalette !== def_pp)
      st_parts.push(`pp:${encodeQueryToken(snap.stadesterConfig.populationPalette)}`)
    if (snap.stadesterConfig.regionPalette && snap.stadesterConfig.regionPalette !== def_rp)
      st_parts.push(`rp:${encodeQueryToken(snap.stadesterConfig.regionPalette)}`)
    if ((snap.stadesterConfig.filled ?? true) !== def_filled)
      st_parts.push(`f:${(snap.stadesterConfig.filled ?? true) ? 1 : 0}`)
    if (Boolean(snap.stadesterConfig.halo) !== def_halo)
      st_parts.push(`h:${snap.stadesterConfig.halo ? 1 : 0}`)
    if (snap.stadesterConfig.opacity !== undefined && Math.abs(snap.stadesterConfig.opacity - def_op) > 0.005)
      st_parts.push(`op:${formatCompactNumber(snap.stadesterConfig.opacity, 2)}`)
    if (Math.abs((snap.stadesterConfig.minPop ?? 0) - def_mp) > 0.5)
      st_parts.push(`mp:${Math.round(snap.stadesterConfig.minPop ?? 0)}`)
    if ((snap.stadesterConfig.maxCities ?? 4000) !== def_mc)
      st_parts.push(`mc:${Math.round(snap.stadesterConfig.maxCities ?? 4000)}`)
    if (Math.abs((snap.stadesterConfig.bubbleSize ?? 0.4) - def_bs) > 0.005)
      st_parts.push(`bs:${formatCompactNumber(snap.stadesterConfig.bubbleSize, 2)}`)
    if (snap.stadesterConfig.largeCityContrast !== undefined && Math.abs(snap.stadesterConfig.largeCityContrast - def_lc) > 0.005)
      st_parts.push(`lc:${formatCompactNumber(snap.stadesterConfig.largeCityContrast, 2)}`)
    if (snap.stadesterConfig.showLabels !== def_lb)
      st_parts.push(`lb:${snap.stadesterConfig.showLabels ? 1 : 0}`)
    if (snap.stadesterConfig.labelCollision !== def_col)
      st_parts.push(`col:${snap.stadesterConfig.labelCollision ? 1 : 0}`)
    if (Boolean(snap.stadesterConfig.heuristicCulling ?? true) !== def_hc)
      st_parts.push(`hc:${(snap.stadesterConfig.heuristicCulling ?? true) ? 1 : 0}`)
    if ((snap.stadesterConfig.showCapitals ?? true) !== def_cap)
      st_parts.push(`cap:${(snap.stadesterConfig.showCapitals ?? true) ? 1 : 0}`)
    if (Boolean(snap.stadesterConfig.showCapitalUnderlines) !== def_cu)
      st_parts.push(`cu:${snap.stadesterConfig.showCapitalUnderlines ? 1 : 0}`)
    if ((snap.stadesterConfig.capitalColorMode ?? 'state') !== def_ccm)
      st_parts.push(`ccm:${snap.stadesterConfig.capitalColorMode}`)
    let cur_ccc = (snap.stadesterConfig.capitalConstantColor || '#FFDC00').replace(/^#/, '').toLowerCase()
    if (cur_ccc !== def_ccc && /^[0-9a-f]{6}$/.test(cur_ccc))
      st_parts.push(`ccc:${cur_ccc}`)

    if (st_parts.length > 0)
      params_array.push(`st=${st_parts.join('~')}`)
  }

  //5. Atlas historical borders / subadmin overlay & appearance overrides
  if (!snap.historicalBordersConfig.enabled) {
    params_array.push('bord=0')
  } else {
    let bord_ds = normaliseBorderDatasetId(snap.historicalBordersConfig.dataset, 'defacto_borders')
    params_array.push(`bord=${encodeQueryValue(bord_ds)}`)

    let bs_parts: string[] = []
    let def_sc = (b_defaults.strokeColor || DEFAULT_HISTORICAL_BORDERS_CONFIG.strokeColor).replace(/^#/, '').toLowerCase()
    let def_sw = b_defaults.strokeWidth ?? 0.75
    let def_fo = b_defaults.fillOpacity ?? 0.1
    let def_ls = b_defaults.lineStyle ?? 'solid'

    let cur_sc = (snap.historicalBordersConfig.strokeColor || '#ffffff').replace(/^#/, '').toLowerCase()
    if (cur_sc !== def_sc && /^[0-9a-f]{6}$/.test(cur_sc))
      bs_parts.push(`sc:${cur_sc}`)
    if (Math.abs((snap.historicalBordersConfig.strokeWidth ?? def_sw) - def_sw) > 0.005)
      bs_parts.push(`sw:${formatCompactNumber(snap.historicalBordersConfig.strokeWidth, 2)}`)
    if (Math.abs((snap.historicalBordersConfig.fillOpacity ?? def_fo) - def_fo) > 0.005)
      bs_parts.push(`fo:${formatCompactNumber(snap.historicalBordersConfig.fillOpacity, 2)}`)
    if ((snap.historicalBordersConfig.lineStyle || 'solid') !== def_ls)
      bs_parts.push(`ls:${snap.historicalBordersConfig.lineStyle}`)

    if (bord_ds === 'adm_unified_borders' && snap.historicalBordersConfig.unifiedTiers) {
      let ut = snap.historicalBordersConfig.unifiedTiers
      if (ut.adm0Visible !== DEFAULT_UNIFIED_TIERS.adm0Visible)
        bs_parts.push(`t0v:${ut.adm0Visible ? 1 : 0}`)
      if (Math.abs(ut.adm0MinZoom - DEFAULT_UNIFIED_TIERS.adm0MinZoom) > 0.05)
        bs_parts.push(`t0z:${formatCompactNumber(ut.adm0MinZoom, 1)}`)
      if (ut.adm1Visible !== DEFAULT_UNIFIED_TIERS.adm1Visible)
        bs_parts.push(`t1v:${ut.adm1Visible ? 1 : 0}`)
      if (Math.abs(ut.adm1MinZoom - DEFAULT_UNIFIED_TIERS.adm1MinZoom) > 0.05)
        bs_parts.push(`t1z:${formatCompactNumber(ut.adm1MinZoom, 1)}`)
      if (ut.adm2Visible !== DEFAULT_UNIFIED_TIERS.adm2Visible)
        bs_parts.push(`t2v:${ut.adm2Visible ? 1 : 0}`)
      if (Math.abs(ut.adm2MinZoom - DEFAULT_UNIFIED_TIERS.adm2MinZoom) > 0.05)
        bs_parts.push(`t2z:${formatCompactNumber(ut.adm2MinZoom, 1)}`)
      if (ut.adm3Visible !== DEFAULT_UNIFIED_TIERS.adm3Visible)
        bs_parts.push(`t3v:${ut.adm3Visible ? 1 : 0}`)
      if (Math.abs(ut.adm3MinZoom - DEFAULT_UNIFIED_TIERS.adm3MinZoom) > 0.05)
        bs_parts.push(`t3z:${formatCompactNumber(ut.adm3MinZoom, 1)}`)
    }

    if (bs_parts.length > 0)
      params_array.push(`bs=${bs_parts.join('~')}`)
  }

  //6. Analytical overlays: 3D Elevation (spike_map), Outlier View (circle_sizing), Country Statistics (country_analysis)
  if (snap.heightmapConfig.enabled) {
    params_array.push('spike=1')
    let sp_parts: string[] = []
    if (Math.abs(snap.heightmapConfig.elevationScale - 800000) > 1)
      sp_parts.push(`es:${Math.round(snap.heightmapConfig.elevationScale)}`)
    if (snap.heightmapConfig.opacity !== undefined && Math.abs(snap.heightmapConfig.opacity - 0.9) > 0.005)
      sp_parts.push(`op:${formatCompactNumber(snap.heightmapConfig.opacity, 2)}`)
    if (snap.heightmapConfig.opacityByPercentile)
      sp_parts.push('obp:1')
    if (snap.heightmapConfig.opacityByPercentileStrength !== undefined && Math.abs(snap.heightmapConfig.opacityByPercentileStrength - 1.0) > 0.01)
      sp_parts.push(`obps:${formatCompactNumber(snap.heightmapConfig.opacityByPercentileStrength, 2)}`)
    if (snap.heightmapConfig.resolutionArcmin !== undefined && snap.heightmapConfig.resolutionArcmin !== 60)
      sp_parts.push(`res:${Math.round(snap.heightmapConfig.resolutionArcmin)}`)
    if (snap.heightmapConfig.heightScaleMode && snap.heightmapConfig.heightScaleMode !== 'linear')
      sp_parts.push(`hsm:${snap.heightmapConfig.heightScaleMode}`)
    if (snap.heightmapConfig.blendWeight !== undefined && Math.abs(snap.heightmapConfig.blendWeight - 0.5) > 0.005)
      sp_parts.push(`bw:${formatCompactNumber(snap.heightmapConfig.blendWeight, 2)}`)
    if (sp_parts.length > 0)
      params_array.push(`sp=${sp_parts.join('~')}`)
  }

  if (snap.circleOverlayConfig.enabled) {
    params_array.push('circle=1')
    let ci_parts: string[] = []
    if (Math.abs(snap.circleOverlayConfig.percentileCutoff - 99) > 0.01)
      ci_parts.push(`pc:${formatCompactNumber(snap.circleOverlayConfig.percentileCutoff, 1)}`)
    if (Math.abs(snap.circleOverlayConfig.baseRadius - 1.0) > 0.01)
      ci_parts.push(`br:${formatCompactNumber(snap.circleOverlayConfig.baseRadius, 2)}`)
    if (Math.abs(snap.circleOverlayConfig.strokeWidth - 2) > 0.01)
      ci_parts.push(`sw:${formatCompactNumber(snap.circleOverlayConfig.strokeWidth, 1)}`)
    if (Math.abs(snap.circleOverlayConfig.haloWidth - 1) > 0.01)
      ci_parts.push(`hw:${formatCompactNumber(snap.circleOverlayConfig.haloWidth, 1)}`)
    if (ci_parts.length > 0)
      params_array.push(`ci=${ci_parts.join('~')}`)
  }

  if (snap.countriesMode) {
    params_array.push('country=1')
    if (snap.selectedCountryKeys.length > 0) {
      let clean_countries = snap.selectedCountryKeys
        .map((arg0_c) => encodeURIComponent(arg0_c.trim()))
        .filter((arg0_c) => arg0_c.length > 0)
      if (clean_countries.length > 0)
        params_array.push(`cs=${clean_countries.join(',')}`)
    }
  }

  //7. Visualisation overrides (only differences from layer defaults)
  let vis_parts: string[] = []
  let def_pal = l_defaults.palette ?? 'Plasma'
  let def_inv = l_defaults.invertPalette ?? false
  let def_scale = l_defaults.scaleType ?? 'pseudo-log'
  let def_sigma = l_defaults.logSigma ?? 1.0
  let def_pct_norm = normaliseNumberListString(defaults.defaultPercentileBreaks || DEFAULT_PERCENTILE_LIST)

  if (Math.abs(snap.opacity - 0.85) > 0.005)
    vis_parts.push(`op:${formatCompactNumber(snap.opacity, 2)}`)
  if (layer_id !== 'default_basemap') {
    if (snap.colorPalette !== def_pal)
      vis_parts.push(`pal:${snap.colorPalette}`)
    if (snap.invertPalette !== def_inv)
      vis_parts.push(`inv:${snap.invertPalette ? 1 : 0}`)
    if (snap.clipMax)
      vis_parts.push('clip:1')
    if (snap.scaleType !== def_scale)
      vis_parts.push(`sc:${snap.scaleType}`)
    if (snap.scaleType === 'pseudo-log' && Math.abs(snap.logSigma - def_sigma) > 0.0005)
      vis_parts.push(`sig:${formatCompactNumber(snap.logSigma, 4)}`)
    if (snap.boundsMode !== 'Manual')
      vis_parts.push(`bm:${snap.boundsMode}`)
    if (snap.boundsMode === 'Manual') {
      if (snap.minValOverride.trim() !== '')
        vis_parts.push(`min:${encodeQueryToken(snap.minValOverride.trim())}`)
      if (snap.maxValOverride.trim() !== '')
        vis_parts.push(`max:${encodeQueryToken(snap.maxValOverride.trim())}`)
    } else if (snap.boundsMode === 'Percentile') {
      let cur_pct = normaliseNumberListString(snap.percentileList)
      if (cur_pct && cur_pct !== def_pct_norm)
        vis_parts.push(`pct:${cur_pct}`)
    } else if (snap.boundsMode === 'Absolute') {
      let cur_abs = normaliseNumberListString(snap.absoluteBreaks)
      if (cur_abs)
        vis_parts.push(`abs:${cur_abs}`)
    }
  }
  if (snap.snapToKeyframes)
    vis_parts.push('snap:1')

  if (vis_parts.length > 0)
    params_array.push(`vis=${vis_parts.join('~')}`)

  //8. Grid downsampling / binning
  if (snap.binningConfig.enabled) {
    let bw = Math.max(60, Math.min(4320, Math.round(snap.binningConfig.width)))
    let bh = Math.max(30, Math.min(2160, Math.round(snap.binningConfig.height)))
    let bmethod = VALID_DOWNSAMPLE_METHODS.has(snap.binningConfig.method) ? snap.binningConfig.method : 'average'
    params_array.push(`bin=${bw}x${bh}:${bmethod}`)
  }

  //9. Map Display Settings overrides
  let disp_parts: string[] = []
  if (snap.basemap && snap.basemap !== 'dark')
    disp_parts.push(`bm:${encodeQueryToken(snap.basemap)}`)
  if (!snap.showGraticule)
    disp_parts.push('grat:0')
  if (snap.legendPosition && snap.legendPosition !== 'top-left')
    disp_parts.push(`leg:${snap.legendPosition}`)
  if (!snap.showTooltips)
    disp_parts.push('tip:0')
  if (!snap.uiVisible)
    disp_parts.push('ui:0')
  if (snap.performantMode)
    disp_parts.push('perf:1')
  if (disp_parts.length > 0)
    params_array.push(`disp=${disp_parts.join('~')}`)

  //Return statement
  return params_array.length > 0 ? `${path_segment}?${params_array.join('&')}` : path_segment
}


/**
 * Builds a deterministic canonical preview URL and query string from a parsed state (used by server OG renderer).
 *
 * @param {ParsedUrlState} arg0_parsed
 *
 * @returns {string}
 */
export function buildCanonicalCapturePath (arg0_parsed: ParsedUrlState): string {
  //Convert from parameters
  let parsed = arg0_parsed

  //Declare local instance variables
  let lat = parsed.camera?.lat !== undefined ? parsed.camera.lat : 20
  let lng = parsed.camera?.lng !== undefined ? parsed.camera.lng : 0
  let proj = parsed.projection || 'Mercator'
  let default_zoom = (proj === 'Globe') ? 3 : ((proj === 'EqualEarth' || proj === 'Equirectangular') ? 2.8 : 0.95)
  let zoom = parsed.camera?.zoom !== undefined ? parsed.camera.zoom : default_zoom
  let path_segment = `/@${formatCompactNumber(lat, 4)},${formatCompactNumber(lng, 4)},${formatCompactNumber(zoom, 2)}z`
  let params_array: string[] = []

  //Function body
  if (parsed.camera?.pitch !== undefined && Math.abs(parsed.camera.pitch) >= 0.5)
    path_segment += `,${formatCompactNumber(Math.abs(parsed.camera.pitch), 1)}p`
  if (parsed.camera?.bearing !== undefined && Math.abs(normaliseAngle(parsed.camera.bearing)) >= 0.5)
    path_segment += `,${formatCompactNumber(normaliseAngle(parsed.camera.bearing), 1)}b`

  if (parsed.isNow) {
    params_array.push('d=now')
  } else if (parsed.dateObj) {
    params_array.push(`d=${formatUrlDate(parsed.dateObj)}`)
  } else if (parsed.timelineYear !== undefined) {
    params_array.push(`d=${formatUrlDate(UfDate.fromFractionalYear(parsed.timelineYear))}`)
  } else {
    params_array.push('d=1950-01-01')
  }

  params_array.push(`proj=${proj}`)

  if (parsed.activeLayerId)
    params_array.push(`l=${encodeQueryValue(parsed.activeLayerId)}`)

  if (parsed.activeVariableSelectors) {
    let sel_keys = Object.keys(parsed.activeVariableSelectors).sort()
    let sel_parts: string[] = []
    for (let i = 0; i < sel_keys.length; i++) {
      let sk = sel_keys[i]
      let vals = parsed.activeVariableSelectors[sk]
      if (vals && vals.length > 0)
        sel_parts.push(`${encodeQueryToken(sk)}:${vals.map(encodeQueryToken).join(',')}`)
    }
    if (sel_parts.length > 0)
      params_array.push(`v=${sel_parts.join('~')}`)
  }

  if (parsed.syncMonthWithTimeline === false)
    params_array.push('sm=0')
  if (parsed.landSurfaceMode)
    params_array.push(`lsm=${parsed.landSurfaceMode}`)
  if (parsed.isolatedCategoryId !== undefined && parsed.isolatedCategoryId !== null)
    params_array.push(`iso=${Math.trunc(parsed.isolatedCategoryId)}`)

  if (parsed.rsna) {
    let rp: string[] = []
    if (parsed.rsna.bucket)
      rp.push(`b:${encodeQueryToken(parsed.rsna.bucket)}`)
    if (parsed.rsna.indicator)
      rp.push(`i:${encodeQueryToken(parsed.rsna.indicator)}`)
    if (parsed.rsna.source)
      rp.push(`s:${encodeQueryToken(parsed.rsna.source)}`)
    if (parsed.rsna.granularity)
      rp.push(`g:${encodeQueryToken(parsed.rsna.granularity)}`)
    if (parsed.rsna.windowYears !== undefined)
      rp.push(`w:${Math.trunc(parsed.rsna.windowYears)}`)
    if (rp.length > 0)
      params_array.push(`rsna=${rp.join('~')}`)
  }

  if (parsed.stadester) {
    if (parsed.stadester.enabled === false) {
      params_array.push('stad=0')
    } else if (parsed.stadester.dataset) {
      params_array.push(`stad=${encodeQueryValue(parsed.stadester.dataset)}`)
    }
    if (parsed.stadester.enabled !== false) {
      let st_parts = serialiseStadesterOverrides(parsed.stadester)
      if (st_parts.length > 0)
        params_array.push(`st=${st_parts.join('~')}`)
    }
  }

  if (parsed.borders) {
    if (parsed.borders.enabled === false) {
      params_array.push('bord=0')
    } else if (parsed.borders.dataset) {
      params_array.push(`bord=${encodeQueryValue(parsed.borders.dataset)}`)
    }
    if (parsed.borders.enabled !== false) {
      let bs_parts = serialiseBorderOverrides(parsed.borders)
      if (bs_parts.length > 0)
        params_array.push(`bs=${bs_parts.join('~')}`)
    }
  }

  if (parsed.heightmap?.enabled) {
    params_array.push('spike=1')
    let sp_parts = serialiseHeightmapOverrides(parsed.heightmap)
    if (sp_parts.length > 0)
      params_array.push(`sp=${sp_parts.join('~')}`)
  }

  if (parsed.circleOverlay?.enabled) {
    params_array.push('circle=1')
    let ci_parts = serialiseCircleOverrides(parsed.circleOverlay)
    if (ci_parts.length > 0)
      params_array.push(`ci=${ci_parts.join('~')}`)
  }

  if (parsed.countriesMode) {
    params_array.push('country=1')
    if (parsed.selectedCountryKeys && parsed.selectedCountryKeys.length > 0)
      params_array.push(`cs=${parsed.selectedCountryKeys.map((arg0_c) => encodeURIComponent(arg0_c)).join(',')}`)
  }

  if (parsed.visualisation) {
    let vis_parts = serialiseVisualisationOverrides(parsed.visualisation)
    if (vis_parts.length > 0)
      params_array.push(`vis=${vis_parts.join('~')}`)
  }

  if (parsed.binning?.enabled) {
    let bw = Math.max(60, Math.min(4320, Math.round(parsed.binning.width || 720)))
    let bh = Math.max(30, Math.min(2160, Math.round(parsed.binning.height || 360)))
    let bm = parsed.binning.method || 'average'
    params_array.push(`bin=${bw}x${bh}:${bm}`)
  }

  if (parsed.display) {
    let disp_parts: string[] = []
    if (parsed.display.basemap)
      disp_parts.push(`bm:${encodeQueryToken(parsed.display.basemap)}`)
    if (parsed.display.showGraticule === false)
      disp_parts.push('grat:0')
    if (parsed.display.legendPosition && parsed.display.legendPosition !== 'top-left')
      disp_parts.push(`leg:${parsed.display.legendPosition}`)
    if (parsed.display.showTooltips === false)
      disp_parts.push('tip:0')
    if (parsed.display.uiVisible === false)
      disp_parts.push('ui:0')
    if (parsed.display.performantMode === true)
      disp_parts.push('perf:1')
    if (disp_parts.length > 0)
      params_array.push(`disp=${disp_parts.join('~')}`)
  }

  //Return statement
  return params_array.length > 0 ? `${path_segment}?${params_array.join('&')}` : path_segment
}


/**
 * Encodes a token inside a `~`-delimited compound query parameter while preserving readable safe characters.
 *
 * @param {string} arg0_val
 *
 * @returns {string}
 */
function encodeQueryToken (arg0_val: string): string {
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
function encodeQueryValue (arg0_val: string): string {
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
 * Formats a UfDateObject into a compact URL date string (`YYYY-MM-DD` or `-YYYY-MM-DD`).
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
 * Returns whether a fractional year or date represents the live present ("Now") milestone in GMT+0.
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
function normaliseAngle (arg0_deg: number): number {
  //Convert from parameters
  let deg = arg0_deg

  //Guard clauses
  if (!Number.isFinite(deg))
    return 0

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
function normaliseLongitude (arg0_lng: number): number {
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
function normaliseNumberListString (arg0_list: string): string {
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
function parseBoolToken (arg0_raw: string | undefined): boolean | undefined {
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
function parseCompoundMap (arg0_raw: string | null): Record<string, string> {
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
 * Parses a raw hex colour token (with or without leading `#`) into a lowercase `#rrggbb` string.
 *
 * @param {string | undefined} arg0_raw
 *
 * @returns {string | undefined}
 */
function parseHexColourToken (arg0_raw: string | undefined): string | undefined {
  //Convert from parameters
  let raw = (arg0_raw || '').trim().replace(/^#/, '').toLowerCase()

  //Return statement
  return /^[0-9a-f]{6}$/.test(raw) ? `#${raw}` : undefined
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
function parseNumberToken (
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
 * Parses a date query string (`now`, `YYYY-MM-DD`, `-YYYY-MM-DD`, `YYYY`, or UF date string) into date state.
 *
 * @param {string} arg0_raw
 * @param {Date} [arg1_now]
 *
 * @returns {{ dateObj: UfDateObject; isNow: boolean; timelineYear: number } | null}
 */
export function parseUrlDateToken (
  arg0_raw: string,
  arg1_now?: Date
): { dateObj: UfDateObject; isNow: boolean; timelineYear: number } | null {
  //Convert from parameters
  let now = (arg1_now) ? arg1_now : new Date()
  let raw = String(arg0_raw || '').trim()

  //Guard clauses
  if (!raw)
    return null

  //Declare local instance variables
  let today = UfDate.getCurrentGmtDate(now)
  let today_frac = UfDate.toFractionalYear(today)

  //Function body
  if (raw.toLowerCase() === 'now') {
    return {
      dateObj: today,
      isNow: true,
      timelineYear: today_frac,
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
    let locked_now = (yr === today.year && month === today.month && day === today.day) || frac >= today_frac - 0.5/366

    return {
      dateObj: locked_now ? today : date_obj,
      isNow: locked_now,
      timelineYear: locked_now ? today_frac : frac,
    }
  }

  if (/^-?\d+(\.\d+)?$/.test(raw)) {
    let frac_yr = parseFloat(raw)
    if (Math.abs(frac_yr) < 0.001)
      frac_yr = 1
    frac_yr = Math.max(-10000, Math.min(today_frac, frac_yr))
    let date_obj = UfDate.fromFractionalYear(frac_yr)
    let locked_now = isDateLockedToNow(frac_yr, now)
    return {
      dateObj: locked_now ? today : date_obj,
      isNow: locked_now,
      timelineYear: locked_now ? today_frac : frac_yr,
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
    return {
      dateObj: locked_now ? today : date_obj,
      isNow: locked_now,
      timelineYear: locked_now ? today_frac : frac,
    }
  }

  //Return statement
  return null
}


/**
 * Parses a URL pathname and query string into a sanitised `ParsedUrlState`.
 *
 * @param {string} arg0_pathname
 * @param {string} [arg1_search='']
 * @param {Date} [arg2_now]
 *
 * @returns {ParsedUrlState}
 */
export function parseUrlState (
  arg0_pathname: string,
  arg1_search: string = '',
  arg2_now?: Date
): ParsedUrlState {
  //Convert from parameters
  let now = (arg2_now) ? arg2_now : new Date()
  let pathname = String(arg0_pathname || '/')
  let search = String(arg1_search || '')

  //Declare local instance variables
  let cam_match = pathname.match(CAMERA_PATH_REGEX)
  let params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  let result: ParsedUrlState = {
    hasAnyState: false,
    isDynamicUrl: isDynamicMapUrl(pathname, search),
    isHeadlessExport: params.get('export_mode') === '1',
    isOgCapture: params.get('og_capture') === '1',
  }

  //Function body
  //1. Camera from `/@lat,lng,zoomz[,pitchp][,bearingb]` or fallback query params
  let camera: Partial<UrlCameraState> = {}
  if (cam_match) {
    let lat = parseNumberToken(cam_match[1], -90, 90)
    let lng = parseNumberToken(cam_match[2])
    let zoom = parseNumberToken(cam_match[3], 0, 18)
    let pitch = parseNumberToken(cam_match[4], 0, 85)
    let bearing = parseNumberToken(cam_match[5])
    if (lat !== undefined)
      camera.lat = lat
    if (lng !== undefined)
      camera.lng = normaliseLongitude(lng)
    if (zoom !== undefined)
      camera.zoom = zoom
    if (pitch !== undefined)
      camera.pitch = pitch
    if (bearing !== undefined)
      camera.bearing = normaliseAngle(bearing)
  } else {
    let q_lat = parseNumberToken(params.get('lat'), -90, 90)
    let q_lng = parseNumberToken(params.get('lng'))
    let q_zoom = parseNumberToken(params.get('zoom'), 0, 18)
    if (q_lat !== undefined)
      camera.lat = q_lat
    if (q_lng !== undefined)
      camera.lng = normaliseLongitude(q_lng)
    if (q_zoom !== undefined)
      camera.zoom = q_zoom
  }
  if (Object.keys(camera).length > 0) {
    result.camera = camera
    result.hasAnyState = true
  }

  //2. Date
  let raw_date = params.get('d') || params.get('date')
  if (raw_date) {
    let parsed_date = parseUrlDateToken(raw_date, now)
    if (parsed_date) {
      result.dateObj = parsed_date.dateObj
      result.isNow = parsed_date.isNow
      result.timelineYear = parsed_date.timelineYear
      result.hasAnyState = true
    }
  }

  //3. Projection
  let raw_proj = (params.get('proj') || params.get('projection') || '').trim().toLowerCase()
  if (raw_proj && VALID_PROJECTIONS[raw_proj]) {
    result.projection = VALID_PROJECTIONS[raw_proj]
    result.hasAnyState = true
  }

  //4. Active Layer & Variable Selectors
  let raw_layer = (params.get('l') || params.get('layer') || '').trim()
  if (raw_layer && /^[A-Za-z0-9_.-]+$/.test(raw_layer)) {
    result.activeLayerId = raw_layer
    result.hasAnyState = true
  }

  let raw_vars = params.get('v') || params.get('vars')
  if (raw_vars) {
    let var_map = parseCompoundMap(raw_vars)
    let parsed_selectors: Record<string, string[]> = {}
    let var_keys = Object.keys(var_map)
    for (let i = 0; i < var_keys.length; i++) {
      let vk = var_keys[i]
      if (!/^[A-Za-z0-9_-]+$/.test(vk))
        continue
      let vals = var_map[vk]
        .split(',')
        .map((arg0_s) => arg0_s.trim())
        .filter((arg0_s) => /^[A-Za-z0-9_.-]+$/.test(arg0_s))
      if (vals.length > 0)
        parsed_selectors[vk] = vals
    }
    if (Object.keys(parsed_selectors).length > 0) {
      result.activeVariableSelectors = parsed_selectors
      result.hasAnyState = true
    }
  }

  let sync_month = parseBoolToken(params.get('sm') || undefined)
  if (sync_month !== undefined) {
    result.syncMonthWithTimeline = sync_month
    result.hasAnyState = true
  }

  let raw_lsm = (params.get('lsm') || '').trim().toLowerCase()
  if (raw_lsm === 'raster' || raw_lsm === 'vector') {
    result.landSurfaceMode = raw_lsm
    result.hasAnyState = true
  }

  let raw_iso = params.get('iso')
  if (raw_iso !== null && raw_iso !== '') {
    let parsed_iso = parseInt(raw_iso, 10)
    if (Number.isFinite(parsed_iso)) {
      result.isolatedCategoryId = parsed_iso
      result.hasAnyState = true
    }
  }

  let raw_rsna = params.get('rsna')
  if (raw_rsna) {
    let rm = parseCompoundMap(raw_rsna)
    let rsna_ov: UrlRsnaOverride = {}
    if (rm.b && /^[A-Za-z0-9_.-]+$/.test(rm.b))
      rsna_ov.bucket = rm.b
    if (rm.i && /^[A-Za-z0-9_.-]+$/.test(rm.i))
      rsna_ov.indicator = rm.i
    if (rm.s && VALID_RSNA_SOURCES.has(rm.s))
      rsna_ov.source = rm.s as UrlRsnaOverride['source']
    if (rm.g && VALID_RSNA_GRANULARITIES.has(rm.g))
      rsna_ov.granularity = rm.g as UrlRsnaOverride['granularity']
    let rw = parseNumberToken(rm.w, 1, 100)
    if (rw !== undefined)
      rsna_ov.windowYears = Math.round(rw)
    if (Object.keys(rsna_ov).length > 0) {
      result.rsna = rsna_ov
      result.hasAnyState = true
    }
  }

  //5. Stadestér overlay & display settings
  let raw_stad = params.get('stad')
  let raw_st = params.get('st')
  if (raw_stad !== null || raw_st !== null) {
    let stad_ov: Partial<StadesterConfig> & { enabled?: boolean } = {}
    if (raw_stad !== null) {
      let clean_stad = raw_stad.trim()
      if (clean_stad === '0' || clean_stad.toLowerCase() === 'false') {
        stad_ov.enabled = false
      } else if (clean_stad === '1' || clean_stad.toLowerCase() === 'true') {
        stad_ov.enabled = true
      } else if (/^[A-Za-z0-9_.-]+$/.test(clean_stad)) {
        stad_ov.enabled = true
        stad_ov.dataset = clean_stad
      }
    }
    if (raw_st) {
      let sm = parseCompoundMap(raw_st)
      if (sm.cm && VALID_STADESTER_COLOR_MODES.has(sm.cm))
        stad_ov.colorMode = sm.cm as StadesterColorMode
      if (sm.gp && VALID_PALETTES.has(sm.gp))
        stad_ov.growthPalette = sm.gp
      if (sm.pp && VALID_PALETTES.has(sm.pp))
        stad_ov.populationPalette = sm.pp
      if (sm.rp && (sm.rp === 'Default' || VALID_PALETTES.has(sm.rp)))
        stad_ov.regionPalette = sm.rp
      let f = parseBoolToken(sm.f)
      if (f !== undefined)
        stad_ov.filled = f
      let h = parseBoolToken(sm.h)
      if (h !== undefined)
        stad_ov.halo = h
      let op = parseNumberToken(sm.op, 0.1, 1.0)
      if (op !== undefined)
        stad_ov.opacity = op
      let mp = parseNumberToken(sm.mp, 0, 50000000)
      if (mp !== undefined)
        stad_ov.minPop = mp
      let mc = parseNumberToken(sm.mc, 0, 250000)
      if (mc !== undefined)
        stad_ov.maxCities = Math.round(mc)
      let bs = parseNumberToken(sm.bs, 0.1, 5.0)
      if (bs !== undefined)
        stad_ov.bubbleSize = bs
      let lc = parseNumberToken(sm.lc, 0.2, 5.0)
      if (lc !== undefined)
        stad_ov.largeCityContrast = lc
      let lb = parseBoolToken(sm.lb)
      if (lb !== undefined)
        stad_ov.showLabels = lb
      let col = parseBoolToken(sm.col)
      if (col !== undefined)
        stad_ov.labelCollision = col
      let hc = parseBoolToken(sm.hc)
      if (hc !== undefined)
        stad_ov.heuristicCulling = hc
      let cap = parseBoolToken(sm.cap)
      if (cap !== undefined)
        stad_ov.showCapitals = cap
      let cu = parseBoolToken(sm.cu)
      if (cu !== undefined)
        stad_ov.showCapitalUnderlines = cu
      if (sm.ccm === 'state' || sm.ccm === 'constant')
        stad_ov.capitalColorMode = sm.ccm
      let ccc = parseHexColourToken(sm.ccc)
      if (ccc)
        stad_ov.capitalConstantColor = ccc
    }
    if (Object.keys(stad_ov).length > 0) {
      result.stadester = stad_ov
      result.hasAnyState = true
    }
  }

  //6. Historical borders / Atlas overlay & appearance settings
  let raw_bord = params.get('bord')
  let raw_bs = params.get('bs')
  if (raw_bord !== null || raw_bs !== null) {
    let bord_ov: Partial<HistoricalBordersConfig> & { enabled?: boolean } = {}
    if (raw_bord !== null) {
      let clean_bord = raw_bord.trim()
      if (clean_bord === '0' || clean_bord.toLowerCase() === 'false') {
        bord_ov.enabled = false
      } else if (clean_bord === '1' || clean_bord.toLowerCase() === 'true') {
        bord_ov.enabled = true
      } else if (/^[A-Za-z0-9_.-]+$/.test(clean_bord)) {
        bord_ov.enabled = true
        bord_ov.dataset = normaliseBorderDatasetId(clean_bord, 'defacto_borders')
      }
    }
    if (raw_bs) {
      let bm = parseCompoundMap(raw_bs)
      let sc = parseHexColourToken(bm.sc)
      if (sc)
        bord_ov.strokeColor = sc
      let sw = parseNumberToken(bm.sw, 0, 10)
      if (sw !== undefined)
        bord_ov.strokeWidth = sw
      let fo = parseNumberToken(bm.fo, 0, 1)
      if (fo !== undefined)
        bord_ov.fillOpacity = fo
      if (bm.ls === 'solid' || bm.ls === 'dashed' || bm.ls === 'dotted')
        bord_ov.lineStyle = bm.ls

      let has_tier = false
      let tiers: UnifiedBorderTierConfig = { ...DEFAULT_UNIFIED_TIERS }
      let t0v = parseBoolToken(bm.t0v)
      if (t0v !== undefined) { tiers.adm0Visible = t0v; has_tier = true }
      let t0z = parseNumberToken(bm.t0z, 0, 18)
      if (t0z !== undefined) { tiers.adm0MinZoom = t0z; has_tier = true }
      let t1v = parseBoolToken(bm.t1v)
      if (t1v !== undefined) { tiers.adm1Visible = t1v; has_tier = true }
      let t1z = parseNumberToken(bm.t1z, 0, 18)
      if (t1z !== undefined) { tiers.adm1MinZoom = t1z; has_tier = true }
      let t2v = parseBoolToken(bm.t2v)
      if (t2v !== undefined) { tiers.adm2Visible = t2v; has_tier = true }
      let t2z = parseNumberToken(bm.t2z, 0, 18)
      if (t2z !== undefined) { tiers.adm2MinZoom = t2z; has_tier = true }
      let t3v = parseBoolToken(bm.t3v)
      if (t3v !== undefined) { tiers.adm3Visible = t3v; has_tier = true }
      let t3z = parseNumberToken(bm.t3z, 0, 18)
      if (t3z !== undefined) { tiers.adm3MinZoom = t3z; has_tier = true }
      if (has_tier)
        bord_ov.unifiedTiers = tiers
    }
    if (Object.keys(bord_ov).length > 0) {
      result.borders = bord_ov
      result.hasAnyState = true
    }
  }

  //7. Analytical overlays: 3D Elevation, Outlier View, Country Statistics
  let spike_on = parseBoolToken(params.get('spike') || undefined)
  let raw_sp = params.get('sp')
  if (spike_on !== undefined || raw_sp !== null) {
    let hm_ov: Partial<HeightmapConfig> = {}
    if (spike_on !== undefined)
      hm_ov.enabled = spike_on
    if (raw_sp) {
      let spm = parseCompoundMap(raw_sp)
      let es = parseNumberToken(spm.es, 1000, 10000000)
      if (es !== undefined)
        hm_ov.elevationScale = es
      let op = parseNumberToken(spm.op, 0.05, 1.0)
      if (op !== undefined)
        hm_ov.opacity = op
      let obp = parseBoolToken(spm.obp)
      if (obp !== undefined)
        hm_ov.opacityByPercentile = obp
      let obps = parseNumberToken(spm.obps, 0, 10)
      if (obps !== undefined)
        hm_ov.opacityByPercentileStrength = obps
      let res = parseNumberToken(spm.res, 5, 120)
      if (res !== undefined)
        hm_ov.resolutionArcmin = Math.round(res)
      if (spm.hsm && VALID_SPIKE_MODES.has(spm.hsm))
        hm_ov.heightScaleMode = spm.hsm as SpikeHeightScaleMode
      let bw = parseNumberToken(spm.bw, 0, 1)
      if (bw !== undefined)
        hm_ov.blendWeight = bw
    }
    if (Object.keys(hm_ov).length > 0) {
      result.heightmap = hm_ov
      result.hasAnyState = true
    }
  }

  let circle_on = parseBoolToken(params.get('circle') || undefined)
  let raw_ci = params.get('ci')
  if (circle_on !== undefined || raw_ci !== null) {
    let ci_ov: Partial<CircleOverlayConfig> = {}
    if (circle_on !== undefined)
      ci_ov.enabled = circle_on
    if (raw_ci) {
      let cim = parseCompoundMap(raw_ci)
      let pc = parseNumberToken(cim.pc, 0, 100)
      if (pc !== undefined)
        ci_ov.percentileCutoff = pc
      let br = parseNumberToken(cim.br, 0.1, 10)
      if (br !== undefined)
        ci_ov.baseRadius = br
      let sw = parseNumberToken(cim.sw, 1, 10)
      if (sw !== undefined)
        ci_ov.strokeWidth = sw
      let hw = parseNumberToken(cim.hw, 0, 10)
      if (hw !== undefined)
        ci_ov.haloWidth = hw
    }
    if (Object.keys(ci_ov).length > 0) {
      result.circleOverlay = ci_ov
      result.hasAnyState = true
    }
  }

  let country_on = parseBoolToken(params.get('country') || undefined)
  if (country_on !== undefined) {
    result.countriesMode = country_on
    result.hasAnyState = true
  }
  let raw_cs = params.get('cs')
  if (raw_cs) {
    let c_keys = raw_cs
      .split(',')
      .map((arg0_s) => {
        try {
          return decodeURIComponent(arg0_s).trim()
        } catch {
          return arg0_s.trim()
        }
      })
      .filter((arg0_s) => arg0_s.length > 0)
    if (c_keys.length > 0) {
      result.selectedCountryKeys = c_keys
      result.hasAnyState = true
    }
  }

  //8. Visualisation overrides
  let raw_vis = params.get('vis')
  if (raw_vis) {
    let vm = parseCompoundMap(raw_vis)
    let vis_ov: UrlVisualisationOverride = {}
    let op = parseNumberToken(vm.op, 0.05, 1.0)
    if (op !== undefined)
      vis_ov.opacity = op
    if (vm.pal && VALID_PALETTES.has(vm.pal))
      vis_ov.colorPalette = vm.pal as ColorPalette
    let inv = parseBoolToken(vm.inv)
    if (inv !== undefined)
      vis_ov.invertPalette = inv
    let clip = parseBoolToken(vm.clip)
    if (clip !== undefined)
      vis_ov.clipMax = clip
    if (vm.sc === 'linear' || vm.sc === 'pseudo-log')
      vis_ov.scaleType = vm.sc
    let sig = parseNumberToken(vm.sig, 0.0001, 100000000)
    if (sig !== undefined)
      vis_ov.logSigma = sig
    if (vm.bm && VALID_BOUNDS_MODES.has(vm.bm))
      vis_ov.boundsMode = vm.bm as BoundsMode
    if (vm.min !== undefined && vm.min !== '' && Number.isFinite(parseFloat(vm.min)))
      vis_ov.minValOverride = vm.min
    if (vm.max !== undefined && vm.max !== '' && Number.isFinite(parseFloat(vm.max)))
      vis_ov.maxValOverride = vm.max
    if (vm.pct) {
      let norm_pct = normaliseNumberListString(vm.pct)
      if (norm_pct)
        vis_ov.percentileList = norm_pct.split(',').join(', ')
    }
    if (vm.abs) {
      let norm_abs = normaliseNumberListString(vm.abs)
      if (norm_abs)
        vis_ov.absoluteBreaks = norm_abs.split(',').join(', ')
    }
    let snap = parseBoolToken(vm.snap)
    if (snap !== undefined)
      vis_ov.snapToKeyframes = snap

    if (Object.keys(vis_ov).length > 0) {
      result.visualisation = vis_ov
      result.hasAnyState = true
    }
  }

  //9. Binning
  let raw_bin = params.get('bin')
  if (raw_bin) {
    let bin_match = raw_bin.match(/^(\d+)x(\d+)(?::([a-z]+))?$/i)
    if (bin_match) {
      let bw = Math.max(60, Math.min(4320, parseInt(bin_match[1], 10)))
      let bh = Math.max(30, Math.min(2160, parseInt(bin_match[2], 10)))
      let raw_m = (bin_match[3] || 'average').toLowerCase()
      let bmethod: DownsampleMethod = VALID_DOWNSAMPLE_METHODS.has(raw_m) ? (raw_m as DownsampleMethod) : 'average'
      result.binning = { enabled: true, height: bh, method: bmethod, width: bw }
      result.hasAnyState = true
    }
  }

  //10. Map display settings (including legacy legend_position)
  let disp_ov: UrlDisplayOverride = {}
  let raw_disp = params.get('disp')
  if (raw_disp) {
    let dm = parseCompoundMap(raw_disp)
    if (dm.bm && VALID_BASEMAPS.has(dm.bm))
      disp_ov.basemap = dm.bm
    let grat = parseBoolToken(dm.grat)
    if (grat !== undefined)
      disp_ov.showGraticule = grat
    if (dm.leg) {
      let norm_leg = dm.leg.replace('centre', 'center')
      if (VALID_LEGEND_POSITIONS.has(norm_leg))
        disp_ov.legendPosition = norm_leg as LegendPosition
    }
    let tip = parseBoolToken(dm.tip)
    if (tip !== undefined)
      disp_ov.showTooltips = tip
    let ui = parseBoolToken(dm.ui)
    if (ui !== undefined)
      disp_ov.uiVisible = ui
    let perf = parseBoolToken(dm.perf)
    if (perf !== undefined)
      disp_ov.performantMode = perf
  }

  let legacy_leg = params.get('legend_position')
  if (legacy_leg && !disp_ov.legendPosition) {
    let norm_leg = legacy_leg.replace('centre', 'center')
    if (VALID_LEGEND_POSITIONS.has(norm_leg))
      disp_ov.legendPosition = norm_leg as LegendPosition
  }

  if (Object.keys(disp_ov).length > 0) {
    result.display = disp_ov
    result.hasAnyState = true
  }

  //Return statement
  return result
}


/**
 * Serialises partial border overrides into compound `k:v` tokens.
 *
 * @param {Partial<HistoricalBordersConfig>} arg0_borders
 *
 * @returns {string[]}
 */
function serialiseBorderOverrides (arg0_borders: Partial<HistoricalBordersConfig>): string[] {
  //Convert from parameters
  let b = arg0_borders

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  if (b.strokeColor)
    parts.push(`sc:${b.strokeColor.replace(/^#/, '').toLowerCase()}`)
  if (b.strokeWidth !== undefined)
    parts.push(`sw:${formatCompactNumber(b.strokeWidth, 2)}`)
  if (b.fillOpacity !== undefined)
    parts.push(`fo:${formatCompactNumber(b.fillOpacity, 2)}`)
  if (b.lineStyle)
    parts.push(`ls:${b.lineStyle}`)
  if (b.unifiedTiers) {
    let ut = b.unifiedTiers
    if (ut.adm0Visible !== DEFAULT_UNIFIED_TIERS.adm0Visible)
      parts.push(`t0v:${ut.adm0Visible ? 1 : 0}`)
    if (Math.abs(ut.adm0MinZoom - DEFAULT_UNIFIED_TIERS.adm0MinZoom) > 0.05)
      parts.push(`t0z:${formatCompactNumber(ut.adm0MinZoom, 1)}`)
    if (ut.adm1Visible !== DEFAULT_UNIFIED_TIERS.adm1Visible)
      parts.push(`t1v:${ut.adm1Visible ? 1 : 0}`)
    if (Math.abs(ut.adm1MinZoom - DEFAULT_UNIFIED_TIERS.adm1MinZoom) > 0.05)
      parts.push(`t1z:${formatCompactNumber(ut.adm1MinZoom, 1)}`)
    if (ut.adm2Visible !== DEFAULT_UNIFIED_TIERS.adm2Visible)
      parts.push(`t2v:${ut.adm2Visible ? 1 : 0}`)
    if (Math.abs(ut.adm2MinZoom - DEFAULT_UNIFIED_TIERS.adm2MinZoom) > 0.05)
      parts.push(`t2z:${formatCompactNumber(ut.adm2MinZoom, 1)}`)
    if (ut.adm3Visible !== DEFAULT_UNIFIED_TIERS.adm3Visible)
      parts.push(`t3v:${ut.adm3Visible ? 1 : 0}`)
    if (Math.abs(ut.adm3MinZoom - DEFAULT_UNIFIED_TIERS.adm3MinZoom) > 0.05)
      parts.push(`t3z:${formatCompactNumber(ut.adm3MinZoom, 1)}`)
  }

  //Return statement
  return parts
}


/**
 * Serialises partial circle overlay overrides into compound `k:v` tokens.
 *
 * @param {Partial<CircleOverlayConfig>} arg0_circle
 *
 * @returns {string[]}
 */
function serialiseCircleOverrides (arg0_circle: Partial<CircleOverlayConfig>): string[] {
  //Convert from parameters
  let c = arg0_circle

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  if (c.percentileCutoff !== undefined)
    parts.push(`pc:${formatCompactNumber(c.percentileCutoff, 1)}`)
  if (c.baseRadius !== undefined)
    parts.push(`br:${formatCompactNumber(c.baseRadius, 2)}`)
  if (c.strokeWidth !== undefined)
    parts.push(`sw:${formatCompactNumber(c.strokeWidth, 1)}`)
  if (c.haloWidth !== undefined)
    parts.push(`hw:${formatCompactNumber(c.haloWidth, 1)}`)

  //Return statement
  return parts
}


/**
 * Serialises partial heightmap / spike overrides into compound `k:v` tokens.
 *
 * @param {Partial<HeightmapConfig>} arg0_heightmap
 *
 * @returns {string[]}
 */
function serialiseHeightmapOverrides (arg0_heightmap: Partial<HeightmapConfig>): string[] {
  //Convert from parameters
  let h = arg0_heightmap

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  if (h.elevationScale !== undefined)
    parts.push(`es:${Math.round(h.elevationScale)}`)
  if (h.opacity !== undefined)
    parts.push(`op:${formatCompactNumber(h.opacity, 2)}`)
  if (h.opacityByPercentile !== undefined)
    parts.push(`obp:${h.opacityByPercentile ? 1 : 0}`)
  if (h.opacityByPercentileStrength !== undefined)
    parts.push(`obps:${formatCompactNumber(h.opacityByPercentileStrength, 2)}`)
  if (h.resolutionArcmin !== undefined)
    parts.push(`res:${Math.round(h.resolutionArcmin)}`)
  if (h.heightScaleMode)
    parts.push(`hsm:${h.heightScaleMode}`)
  if (h.blendWeight !== undefined)
    parts.push(`bw:${formatCompactNumber(h.blendWeight, 2)}`)

  //Return statement
  return parts
}


/**
 * Serialises partial Stadestér overrides into compound `k:v` tokens.
 *
 * @param {Partial<StadesterConfig>} arg0_stadester
 *
 * @returns {string[]}
 */
function serialiseStadesterOverrides (arg0_stadester: Partial<StadesterConfig>): string[] {
  //Convert from parameters
  let s = arg0_stadester

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  if (s.colorMode)
    parts.push(`cm:${s.colorMode}`)
  if (s.growthPalette)
    parts.push(`gp:${encodeQueryToken(s.growthPalette)}`)
  if (s.populationPalette)
    parts.push(`pp:${encodeQueryToken(s.populationPalette)}`)
  if (s.regionPalette)
    parts.push(`rp:${encodeQueryToken(s.regionPalette)}`)
  if (s.filled !== undefined)
    parts.push(`f:${s.filled ? 1 : 0}`)
  if (s.halo !== undefined)
    parts.push(`h:${s.halo ? 1 : 0}`)
  if (s.opacity !== undefined)
    parts.push(`op:${formatCompactNumber(s.opacity, 2)}`)
  if (s.minPop !== undefined)
    parts.push(`mp:${Math.round(s.minPop)}`)
  if (s.maxCities !== undefined)
    parts.push(`mc:${Math.round(s.maxCities)}`)
  if (s.bubbleSize !== undefined)
    parts.push(`bs:${formatCompactNumber(s.bubbleSize, 2)}`)
  if (s.largeCityContrast !== undefined)
    parts.push(`lc:${formatCompactNumber(s.largeCityContrast, 2)}`)
  if (s.showLabels !== undefined)
    parts.push(`lb:${s.showLabels ? 1 : 0}`)
  if (s.labelCollision !== undefined)
    parts.push(`col:${s.labelCollision ? 1 : 0}`)
  if (s.heuristicCulling !== undefined)
    parts.push(`hc:${s.heuristicCulling ? 1 : 0}`)
  if (s.showCapitals !== undefined)
    parts.push(`cap:${s.showCapitals ? 1 : 0}`)
  if (s.showCapitalUnderlines !== undefined)
    parts.push(`cu:${s.showCapitalUnderlines ? 1 : 0}`)
  if (s.capitalColorMode)
    parts.push(`ccm:${s.capitalColorMode}`)
  if (s.capitalConstantColor)
    parts.push(`ccc:${s.capitalConstantColor.replace(/^#/, '').toLowerCase()}`)

  //Return statement
  return parts
}


/**
 * Serialises partial visualisation overrides into compound `k:v` tokens.
 *
 * @param {UrlVisualisationOverride} arg0_vis
 *
 * @returns {string[]}
 */
function serialiseVisualisationOverrides (arg0_vis: UrlVisualisationOverride): string[] {
  //Convert from parameters
  let v = arg0_vis

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  if (v.opacity !== undefined)
    parts.push(`op:${formatCompactNumber(v.opacity, 2)}`)
  if (v.colorPalette)
    parts.push(`pal:${v.colorPalette}`)
  if (v.invertPalette !== undefined)
    parts.push(`inv:${v.invertPalette ? 1 : 0}`)
  if (v.clipMax !== undefined)
    parts.push(`clip:${v.clipMax ? 1 : 0}`)
  if (v.scaleType)
    parts.push(`sc:${v.scaleType}`)
  if (v.logSigma !== undefined)
    parts.push(`sig:${formatCompactNumber(v.logSigma, 4)}`)
  if (v.boundsMode)
    parts.push(`bm:${v.boundsMode}`)
  if (v.minValOverride !== undefined)
    parts.push(`min:${encodeQueryToken(v.minValOverride)}`)
  if (v.maxValOverride !== undefined)
    parts.push(`max:${encodeQueryToken(v.maxValOverride)}`)
  if (v.percentileList)
    parts.push(`pct:${normaliseNumberListString(v.percentileList)}`)
  if (v.absoluteBreaks)
    parts.push(`abs:${normaliseNumberListString(v.absoluteBreaks)}`)
  if (v.snapToKeyframes !== undefined)
    parts.push(`snap:${v.snapToKeyframes ? 1 : 0}`)

  //Return statement
  return parts
}
