import {
  isVideoRenderAllowedInBrowser,
  isVideoRenderPort,
} from '../video_render/video_render_port_guard.ts'

export type DataFormat = 'float32' | 'float32_preserve_zero' | 'int32' | 'uint32'
export type AppMode = 'Single Image' | 'Image Difference'
export type ProjectionType = 'Equirectangular' | 'Mercator' | 'Globe' | 'EqualEarth'
export type ScaleType = 'linear' | 'pseudo-log'
export type ColorPalette =
  | 'Viridis'
  | 'Plasma'
  | 'Inferno'
  | 'Magma'
  | 'Cividis'
  | 'Turbo'
  | 'Warm'
  | 'Cool'
  | 'CubehelixDefault'
  | 'Rainbow'
  | 'Sinebow'
  | 'Spectral'
  | 'Blues'
  | 'Greens'
  | 'Greys'
  | 'Oranges'
  | 'Purples'
  | 'Reds'
  | 'BuGn'
  | 'BuPu'
  | 'GnBu'
  | 'OrRd'
  | 'PuBu'
  | 'PuBuGn'
  | 'PuRd'
  | 'RdPu'
  | 'YlGn'
  | 'YlGnBu'
  | 'YlOrBr'
  | 'YlOrRd'
  | 'BrBG'
  | 'PRGn'
  | 'PiYG'
  | 'PuOr'
  | 'RdBu'
  | 'RdGy'
  | 'RdYlBu'
  | 'RdYlGn'

export interface ColorSchemeInfo {
  id: ColorPalette
  name: string
  category: 'Sequential (Multi-Hue)' | 'Sequential (Single-Hue)' | 'Diverging' | 'Cyclical'
}
export type BoundsMode = 'Manual' | 'Percentile' | 'Absolute'

export type DownsampleMethod = 'average' | 'minimum' | 'maximum' | 'near'

export interface BinningConfig {
  enabled: boolean
  width: number
  height: number
  method: DownsampleMethod
}

export type SpikeHeightScaleMode = 'linear' | 'percentile' | 'blend'

export interface HeightmapConfig {
  enabled: boolean
  elevationScale: number // height multiplier in meters
  opacity?: number // 0.0 to 1.0 (defaults to 0.9)
  opacityByPercentile?: boolean // tie opacity to cell empirical percentile rank
  opacityByPercentileStrength?: number // 0.0 to 10.0 (pseudo-log ramp, defaults to 1.0)
  resolutionArcmin?: number // resolution / granularity in arcminutes (bounded to 5-arcmin at most)
  heightScaleMode?: SpikeHeightScaleMode // 'linear' (colourbar scale), 'percentile', or 'blend'
  blendWeight?: number // 0.0 (pure linear) to 1.0 (pure percentile), defaults to 0.5
}

export type MapModeId = 'default' | 'country_analysis' | 'spike_map' | 'circle_sizing' | 'overlay_graph' | 'historical_borders'

export interface MapModeItem {
  id: MapModeId
  label: string
  active: boolean
}

export type StadesterColorMode = 'growth' | 'population' | 'region' | 'continent'
export type StadesterDatasetId = string
export type StadesterVersionLabel = string | Record<string, string>

export interface StadesterVersionDefinition {
  available?: boolean
  id: string
  metadata_path?: string
  name: StadesterVersionLabel
  path: string
}

export interface StadesterDisplayOptions {
  bubble_size?: number
  bubbleSize?: number
  bubble_size_range?: [number, number] | { max: number; min: number }
  bubbleSizeRange?: [number, number] | { max: number; min: number }
  bubble_size_step?: number
  bubbleSizeStep?: number
  capital_color_mode?: 'state' | 'constant'
  capitalColorMode?: 'state' | 'constant'
  capital_constant_color?: string
  capitalConstantColor?: string
  color_mode?: StadesterColorMode
  colorMode?: StadesterColorMode
  dataset?: StadesterDatasetId
  filled?: boolean
  growth_palette?: string
  growthPalette?: string
  halo?: boolean
  heuristic_culling?: boolean
  heuristicCulling?: boolean
  label_background_color?: string
  labelBackgroundColor?: string
  label_collision?: boolean
  labelCollision?: boolean
  label_font_size?: number
  labelFontSize?: number
  label_guaranteed_top_n?: number
  labelGuaranteedTopN?: number
  label_guaranteed_top_n_range?: [number, number] | { max: number; min: number }
  labelGuaranteedTopNRange?: [number, number] | { max: number; min: number }
  label_guaranteed_top_n_step?: number
  labelGuaranteedTopNStep?: number
  label_halo?: boolean
  labelHalo?: boolean
  label_opacity?: number
  labelOpacity?: number
  label_padding?: StadesterLabelPaddingOption
  labelPadding?: StadesterLabelPaddingOption
  large_city_contrast?: number
  largeCityContrast?: number
  max_cities?: number
  maxCities?: number
  min_pop?: number
  minPop?: number
  mobile_heuristic_culling?: boolean
  mobileHeuristicCulling?: boolean
  opacity?: number
  population_palette?: string
  populationPalette?: string
  prefer_least_diacritics?: boolean
  region_palette?: string
  regionPalette?: string
  show_capitals?: boolean
  showCapitals?: boolean
  show_capital_underlines?: boolean
  showCapitalUnderlines?: boolean
  show_labels?: boolean
  showLabels?: boolean
  skip_unknown_unicode?: boolean
  strip_parentheses?: boolean
  [key: string]: any
}

export interface StadesterLabelPaddingConfig {
  default?: boolean
  end_user?: boolean
  endUser?: boolean
  render?: boolean
  video_render?: boolean
  videoRender?: boolean
  [port: string]: boolean | undefined
}

export type StadesterLabelPaddingOption = boolean | StadesterLabelPaddingConfig

export interface StadesterConfig {
  bubbleSize: number
  capitalColorMode?: 'state' | 'constant'
  capitalConstantColor?: string
  colorMode: StadesterColorMode
  dataset: StadesterDatasetId
  display_options?: StadesterDisplayOptions
  enabled: boolean
  excludedRegions?: string[]
  filled?: boolean
  growthPalette?: string
  halo?: boolean
  heuristicCulling?: boolean
  labelBackgroundColor?: string
  labelCollision: boolean
  labelFontSize?: number
  labelGuaranteedTopN?: number
  labelHalo?: boolean
  labelOpacity?: number
  labelPadding?: boolean
  largeCityContrast?: number
  maxCities: number
  minPop: number
  opacity?: number
  populationPalette?: string
  regionPalette?: string
  selectedRegions?: string[]
  showCapitals?: boolean
  showCapitalUnderlines?: boolean
  showLabels: boolean
}

export interface CityPoint {
  area?: number
  colour?: [number, number, number]
  coords: [number, number] // [lat, lng]
  country?: string
  density?: number
  growthRate?: number
  historical_names?: Array<{ date: string; name: string; year_frac: number }>
  id: number | string
  isCapital?: boolean
  is_capital?: boolean
  capitalColor?: [number, number, number, number] | string
  capital_color?: string
  capitalOf?: string
  capitalStateId?: number | string
  capital_state_name?: string
  capital_state_id?: number | string
  key: string
  lat?: number
  lon?: number
  name: string
  other_names?: string | string[]
  pixelRadius?: number
  population: number
  region?: string
  shortName?: string
}

export interface CityFullRecord {
  angel_region?: string
  area?: Record<string, number>
  capital?: Record<string, number | string>
  capitalColor?: [number, number, number, number] | string
  capital_color?: string
  capitalOf?: string
  capital_state_name?: string
  capital_state_id?: number | string
  centre_density?: Record<string, number>
  clark_region?: string
  colour?: [number, number, number]
  coords: [number, number]
  country?: string
  density?: Record<string, number>
  elevation?: number
  historical_names?: Array<{ date: string; name: string; year_frac: number }>
  id?: number | string
  isCapital?: boolean
  is_capital?: boolean
  key: string
  name: string
  name_coords?: Record<string, [number, number]>
  name_peaks?: Record<string, number>
  original_names?: string | string[]
  other_names?: string | string[]
  pixel_coords?: [number, number]
  population?: Record<string, number>
  position?: string
  'prov.'?: string
  region?: string
  resolved_sources?: string[]
  rni?: Record<string, number>
  source?: string
  sources?: string[]
  type?: string
}

/**
 * Structured infobox property field descriptor: locale labels plus optional formatting flags.
 */
export interface BorderPropertyFieldConfig {
  'en-GB'?: string
  bracket_property?: string
  de?: string
  fr?: string
  show_in_brackets?: boolean
  [key: string]: boolean | string | undefined
}

/**
 * Infobox property label or field descriptor: a plain string, locale map, or structured field config.
 */
export type BorderPropertyFieldLabel = string | BorderPropertyFieldConfig

/**
 * Keyframe [2] property keys mapped to infobox labels, in display order. Configured per layer in common/layers/atlas.json5.
 */
export type BorderPropertyFields = Record<string, BorderPropertyFieldLabel>

export interface HistoricalBordersDisplayOptions {
  fill_opacity?: number
  fill_opacity_range?: [number, number]
  fill_opacity_step?: number
  fillOpacity?: number
  fillOpacityRange?: [number, number]
  fillOpacityStep?: number
  stroke_color?: string
  stroke_colour?: string
  stroke_width?: number
  stroke_width_range?: [number, number]
  stroke_width_step?: number
  strokeColor?: string
  strokeColour?: string
  strokeWidth?: number
  strokeWidthRange?: [number, number]
  strokeWidthStep?: number
}

export interface UnifiedBorderTierConfig {
  adm0MinZoom: number
  adm0Visible: boolean
  adm1MinZoom: number
  adm1Visible: boolean
  adm2MinZoom: number
  adm2Visible: boolean
  adm3MinZoom: number
  adm3Visible: boolean
}

export interface HistoricalBordersConfig {
  borderStrokesAboveSettlements?: boolean
  dashArray?: [number, number]
  dataset?: string
  display_options?: HistoricalBordersDisplayOptions
  enabled: boolean
  fillOpacity: number
  fillOpacityRange?: [number, number]
  fillOpacityStep?: number
  hasCustomStrokeColor?: boolean
  lineStyle?: 'solid' | 'dashed' | 'dotted'
  overlaysEnabled?: boolean
  prefixedNationalLabels?: boolean
  showNationalLabels?: boolean
  showNativeNames?: boolean
  strokeColor: string
  strokeWidth: number
  strokeWidthRange?: [number, number]
  strokeWidthStep?: number
  unifiedTiers?: UnifiedBorderTierConfig
}

export let DEFAULT_UNIFIED_TIERS: UnifiedBorderTierConfig = {
  adm0MinZoom: 0,
  adm0Visible: true,
  adm1MinZoom: 0,
  adm1Visible: true,
  adm2MinZoom: 3.5,
  adm2Visible: true,
  adm3MinZoom: 6.0,
  adm3Visible: true,
}

export let DEFAULT_HISTORICAL_BORDERS_CONFIG: HistoricalBordersConfig = {
  borderStrokesAboveSettlements: true,
  dataset: 'dejure_borders',
  enabled: false,
  fillOpacity: 0.25,
  fillOpacityRange: [0.0, 0.5],
  fillOpacityStep: 0.05,
  lineStyle: 'solid',
  overlaysEnabled: true,
  prefixedNationalLabels: false,
  showNationalLabels: false,
  showNativeNames: false,
  strokeColor: '#ffffff',
  strokeWidth: 1.25,
  strokeWidthRange: [0.5, 5.0],
  strokeWidthStep: 0.25,
  unifiedTiers: { ...DEFAULT_UNIFIED_TIERS },
}


/**
 * Checks whether a layer identifier refers to the shared Atlas Overlays data layer/mapmode.
 *
 * @param {string | null} [arg0_layer_id]
 *
 * @returns {boolean}
 */
export let isAtlasOverlaysLayerId = function (arg0_layer_id?: string | null): boolean {
  //Convert from parameters
  let layer_id = arg0_layer_id

  //Return statement
  return layer_id === 'atlas_overlays'
}


/**
 * Checks whether the Atlas Overlays mapmode is currently toggled on (defaults to true when unset).
 *
 * @param {Pick<HistoricalBordersConfig, 'overlaysEnabled'> | null} [arg0_config]
 *
 * @returns {boolean}
 */
export let isAtlasOverlaysEnabled = function (
  arg0_config?: Pick<HistoricalBordersConfig, 'overlaysEnabled'> | null
): boolean {
  //Convert from parameters
  let config = arg0_config

  //Return statement
  return Boolean(config && config.overlaysEnabled !== false)
}


/**
 * Checks whether Border Strokes Above Settlements is effectively active for the current Atlas state.
 *
 * @param {HistoricalBordersConfig | null} [arg0_config]
 *
 * @returns {boolean}
 */
export let isBorderStrokesAboveSettlementsActive = function (
  arg0_config?: HistoricalBordersConfig | null
): boolean {
  //Convert from parameters
  let config = arg0_config

  //Return statement
  return Boolean(
    config?.enabled &&
    isAtlasOverlaysEnabled(config) &&
    config.borderStrokesAboveSettlements !== false
  )
}


/**
 * Checks whether Atlas National Labels are effectively active for the current Atlas state.
 *
 * @param {HistoricalBordersConfig | null} [arg0_config]
 *
 * @returns {boolean}
 */
export let isNationalLabelsActive = function (
  arg0_config?: HistoricalBordersConfig | null
): boolean {
  //Convert from parameters
  let config = arg0_config

  //Return statement
  return Boolean(
    config?.enabled &&
    isAtlasOverlaysEnabled(config) &&
    config.showNationalLabels
  )
}


/**
 * Checks whether Prefixed National Labels are effectively active for the current Atlas state.
 *
 * @param {HistoricalBordersConfig | null} [arg0_config]
 *
 * @returns {boolean}
 */
export let isPrefixedNationalLabelsActive = function (
  arg0_config?: HistoricalBordersConfig | null
): boolean {
  //Convert from parameters
  let config = arg0_config

  //Return statement
  return Boolean(
    isNationalLabelsActive(config) &&
    config?.prefixedNationalLabels
  )
}


/**
 * Checks whether Atlas Native Names are effectively active for the current Atlas state.
 *
 * @param {HistoricalBordersConfig | null} [arg0_config]
 *
 * @returns {boolean}
 */
export let isNativeNamesActive = function (
  arg0_config?: HistoricalBordersConfig | null
): boolean {
  //Convert from parameters
  let config = arg0_config

  //Return statement
  return Boolean(
    isAtlasOverlaysEnabled(config) &&
    config?.showNativeNames
  )
}


/**
 * Checks whether a border dataset identifier belongs to the Subadmin category
 * (ADM1, ADM2, ADM3, Unified ADM0-ADM3, or the parent subadmin_borders layer).
 *
 * @param {string} [arg0_dataset]
 *
 * @returns {boolean}
 */
export let isSubadminBorderDatasetId = function (arg0_dataset?: string): boolean {
  //Convert from parameters
  let dataset = String(arg0_dataset || '').toLowerCase()

  //Return statement
  return (
    dataset === 'subadmin_borders' ||
    dataset === 'adm_unified_borders' ||
    dataset === 'adm1_borders' ||
    dataset === 'adm2_borders' ||
    dataset === 'adm3_borders'
  )
}


/**
 * Checks whether a historical or subadmin border dataset is backed by compiled DVSB binary streaming
 * (`defacto_borders`, `dejure_borders`, `subadmin_borders`, `adm_unified_borders`, and `adm1_borders`–`adm3_borders`).
 *
 * @param {string} [arg0_dataset]
 *
 * @returns {boolean}
 */
export let isBinaryBorderDatasetId = function (arg0_dataset?: string): boolean {
  //Convert from parameters
  let dataset = normaliseBorderDatasetId(arg0_dataset, '')

  //Return statement
  return (
    dataset === 'defacto_borders' ||
    dataset === 'dejure_borders' ||
    isSubadminBorderDatasetId(dataset)
  )
}


/**
 * Normalises a historical or subadmin border dataset identifier while preserving subadmin keys.
 *
 * @param {string} [arg0_dataset]
 * @param {string} [arg1_fallback='dejure_borders']
 *
 * @returns {string}
 */
export let normaliseBorderDatasetId = function (
  arg0_dataset?: string,
  arg1_fallback = 'dejure_borders'
): string {
  //Convert from parameters
  let dataset = arg0_dataset
  let fallback = arg1_fallback

  //Guard clauses
  if (!dataset)
    return fallback

  //Function body
  if (dataset === 'defacto_borders' || dataset === 'detailed_borders')
    return 'defacto_borders'

  if (dataset === 'dejure_borders' || dataset === 'simplified_borders' || dataset === 'statistical_borders')
    return 'dejure_borders'

  if (dataset === 'subadmin_borders')
    return 'adm_unified_borders'

  if (
    dataset === 'adm1_borders' ||
    dataset === 'adm2_borders' ||
    dataset === 'adm3_borders' ||
    dataset === 'adm_unified_borders'
  ) {
    return dataset
  }

  //Return statement
  return dataset || fallback
}


/**
 * Resolves whether the polity Description section should be hidden for a specific border feature.
 * Unified Subadmin datasets (`subadmin_borders` / `adm_unified_borders`) set `hide_description: true`
 * for ADM1–ADM3 divisions, while ADM0 de facto polities rendered inside them inherit `defacto_borders`.
 *
 * @param {Record<string, any> | null | undefined} arg0_layers
 * @param {string | undefined} arg1_dataset
 * @param {any} arg2_feature
 *
 * @returns {boolean}
 */
export let resolveBorderFeatureHideDescription = function (
  arg0_layers: Record<string, any> | null | undefined,
  arg1_dataset: string | undefined,
  arg2_feature: any
): boolean {
  //Convert from parameters
  let layers = arg0_layers
  let dataset = arg1_dataset
  let feature = arg2_feature

  //Declare local instance variables
  let active_layer = resolveBorderLayerFromDataset(layers, dataset)
  let adm_level_raw = feature?.properties?.adm_level
  let adm_level_num = (adm_level_raw !== undefined && adm_level_raw !== null) ? Number(adm_level_raw) : NaN
  let defacto_layer = resolveBorderLayerFromDataset(layers, 'defacto_borders')
  let dejure_layer = resolveBorderLayerFromDataset(layers, 'dejure_borders')
  let feat_id = String(feature?.id || feature?.properties?.id || '')
  let is_drawn = Boolean(feature?.properties?.is_drawn)
  let is_explicit_defacto = Boolean(feature?.properties?.dejure === false || /^defacto_/.test(feat_id))
  let norm_dataset = normaliseBorderDatasetId(dataset, '')
  let is_dejure = Boolean(
    feature?.properties?.dejure === true ||
    /^dejure_/.test(feat_id) ||
    (!is_explicit_defacto && norm_dataset === 'dejure_borders')
  )
  let is_subadmin = Boolean(
    feature?.properties?.is_subadmin ||
    (Number.isFinite(adm_level_num) && adm_level_num >= 1) ||
    /^adm[123]_/.test(feat_id)
  )
  let subadmin_layer = resolveBorderLayerFromDataset(layers, 'subadmin_borders')

  //Guard clauses
  if (!feature || is_drawn)
    return Boolean(active_layer?.hide_description)

  //Return statement
  if (is_subadmin) {
    return Boolean(active_layer?.hide_description ?? subadmin_layer?.hide_description ?? true)
  } else if (is_dejure) {
    return Boolean(dejure_layer?.hide_description ?? active_layer?.hide_description ?? true)
  } else {
    return Boolean(defacto_layer?.hide_description)
  }
}


/**
 * Resolves the parsed layer metadata entry corresponding to a border dataset identifier,
 * distinguishing Subadmin (`adm_unified_borders`, `adm1_borders`–`adm3_borders`) from
 * `dejure_borders` and `defacto_borders`.
 *
 * @param {Record<string, any> | null | undefined} arg0_layers
 * @param {string} [arg1_dataset]
 *
 * @returns {any | null}
 */
export let resolveBorderLayerFromDataset = function (
  arg0_layers: Record<string, any> | null | undefined,
  arg1_dataset?: string
): any | null {
  //Convert from parameters
  let dataset = arg1_dataset
  let layers = arg0_layers

  //Guard clauses
  if (!layers || !dataset)
    return null

  //Declare local instance variables
  let norm_dataset: string

  //Function body
  if (layers[dataset])
    return layers[dataset]
  if (isSubadminBorderDatasetId(dataset))
    return layers['subadmin_borders'] || null

  norm_dataset = normaliseBorderDatasetId(dataset, '')
  if (norm_dataset === 'dejure_borders')
    return layers['dejure_borders'] || layers['simplified_borders'] || layers['statistical_borders'] || null
  if (norm_dataset === 'defacto_borders')
    return layers['defacto_borders'] || layers['detailed_borders'] || null

  //Return statement
  return null
}


/**
 * Resolves default border appearance and slider ranges from a layer or display_options config object.
 *
 * @param {any} arg0_source
 * @param {Partial<HistoricalBordersConfig>} [arg1_fallback]
 *
 * @returns {Pick<HistoricalBordersConfig, 'fillOpacity' | 'fillOpacityRange' | 'fillOpacityStep' | 'strokeColor' | 'strokeWidth' | 'strokeWidthRange' | 'strokeWidthStep'>}
 */
export let resolveHistoricalBordersAppearance = function (
  arg0_source: any,
  arg1_fallback?: Partial<HistoricalBordersConfig>
): Pick<
  HistoricalBordersConfig,
  'fillOpacity' | 'fillOpacityRange' | 'fillOpacityStep' | 'strokeColor' | 'strokeWidth' | 'strokeWidthRange' | 'strokeWidthStep'
> {
  //Convert from parameters
  let fallback = (arg1_fallback) ? arg1_fallback : DEFAULT_HISTORICAL_BORDERS_CONFIG
  let source = (arg0_source && typeof arg0_source === 'object') ? arg0_source : {}

  //Declare local instance variables
  let fill_opacity: number
  let fill_opacity_range: [number, number]
  let fill_opacity_step: number
  let raw_fill_opacity: any
  let raw_fill_range: any
  let raw_fill_step: any
  let raw_opts: Record<string, any>
  let raw_stroke_color: any
  let raw_stroke_range: any
  let raw_stroke_step: any
  let raw_stroke_width: any
  let stroke_color: string
  let stroke_width: number
  let stroke_width_range: [number, number]
  let stroke_width_step: number

  //Function body
  raw_opts = {
    ...(source.appearance && typeof source.appearance === 'object' ? source.appearance : {}),
    ...(source.border_appearance && typeof source.border_appearance === 'object' ? source.border_appearance : {}),
    ...(source.display_options && typeof source.display_options === 'object' ? source.display_options : {}),
    ...source,
  }

  raw_stroke_range =
    raw_opts.stroke_width_range ??
    raw_opts.strokeWidthRange ??
    raw_opts.width_range ??
    raw_opts.widthRange ??
    raw_opts.stroke_range ??
    raw_opts.strokeRange ??
    (raw_opts.stroke_width && typeof raw_opts.stroke_width === 'object' ? raw_opts.stroke_width.range : undefined) ??
    (raw_opts.strokeWidth && typeof raw_opts.strokeWidth === 'object' ? raw_opts.strokeWidth.range : undefined)

  if (
    Array.isArray(raw_stroke_range) &&
    raw_stroke_range.length >= 2 &&
    Number.isFinite(Number(raw_stroke_range[0])) &&
    Number.isFinite(Number(raw_stroke_range[1]))
  ) {
    let min_w = Math.max(0, Number(raw_stroke_range[0]))
    let max_w = Math.max(0, Number(raw_stroke_range[1]))
    stroke_width_range = [Math.min(min_w, max_w), Math.max(min_w, max_w)]
  } else {
    stroke_width_range = fallback.strokeWidthRange || DEFAULT_HISTORICAL_BORDERS_CONFIG.strokeWidthRange || [0.5, 5.0]
  }

  raw_fill_range =
    raw_opts.fill_opacity_range ??
    raw_opts.fillOpacityRange ??
    raw_opts.opacity_range ??
    raw_opts.opacityRange ??
    raw_opts.fill_range ??
    raw_opts.fillRange ??
    raw_opts.slider_range ??
    raw_opts.sliderRange ??
    (raw_opts.fill_opacity && typeof raw_opts.fill_opacity === 'object' ? raw_opts.fill_opacity.range : undefined) ??
    (raw_opts.fillOpacity && typeof raw_opts.fillOpacity === 'object' ? raw_opts.fillOpacity.range : undefined)

  if (
    Array.isArray(raw_fill_range) &&
    raw_fill_range.length >= 2 &&
    Number.isFinite(Number(raw_fill_range[0])) &&
    Number.isFinite(Number(raw_fill_range[1]))
  ) {
    let raw_a = Number(raw_fill_range[0])
    let raw_b = Number(raw_fill_range[1])
    let norm_a = (raw_a > 1 || raw_b > 1) ? raw_a / 100 : raw_a
    let norm_b = (raw_a > 1 || raw_b > 1) ? raw_b / 100 : raw_b
    let clamped_a = Math.min(1, Math.max(0, norm_a))
    let clamped_b = Math.min(1, Math.max(0, norm_b))
    fill_opacity_range = [Math.min(clamped_a, clamped_b), Math.max(clamped_a, clamped_b)]
  } else {
    fill_opacity_range = fallback.fillOpacityRange || DEFAULT_HISTORICAL_BORDERS_CONFIG.fillOpacityRange || [0.0, 0.5]
  }

  raw_stroke_color =
    raw_opts.stroke_colour ??
    raw_opts.stroke_color ??
    raw_opts.strokeColour ??
    raw_opts.strokeColor ??
    raw_opts.colour ??
    raw_opts.color
  stroke_color = (typeof raw_stroke_color === 'string' && raw_stroke_color.trim().length > 0)
    ? raw_stroke_color.trim()
    : (fallback.strokeColor || DEFAULT_HISTORICAL_BORDERS_CONFIG.strokeColor)

  raw_stroke_width = (raw_opts.stroke_width && typeof raw_opts.stroke_width === 'object')
    ? raw_opts.stroke_width.default
    : (raw_opts.stroke_width ??
       (raw_opts.strokeWidth && typeof raw_opts.strokeWidth === 'object' ? raw_opts.strokeWidth.default : raw_opts.strokeWidth) ??
       raw_opts.width)
  if (raw_stroke_width !== undefined && Number.isFinite(Number(raw_stroke_width))) {
    stroke_width = Math.min(stroke_width_range[1], Math.max(stroke_width_range[0], Number(raw_stroke_width)))
  } else {
    let fb_w = fallback.strokeWidth ?? DEFAULT_HISTORICAL_BORDERS_CONFIG.strokeWidth
    stroke_width = Math.min(stroke_width_range[1], Math.max(stroke_width_range[0], fb_w))
  }

  raw_fill_opacity = (raw_opts.fill_opacity && typeof raw_opts.fill_opacity === 'object')
    ? raw_opts.fill_opacity.default
    : (raw_opts.fill_opacity ??
       (raw_opts.fillOpacity && typeof raw_opts.fillOpacity === 'object' ? raw_opts.fillOpacity.default : raw_opts.fillOpacity) ??
       raw_opts.opacity)
  if (raw_fill_opacity !== undefined && Number.isFinite(Number(raw_fill_opacity))) {
    let num_op = Number(raw_fill_opacity)
    let norm_op = (num_op > 1) ? num_op / 100 : num_op
    fill_opacity = Math.min(fill_opacity_range[1], Math.max(fill_opacity_range[0], norm_op))
  } else {
    let fb_op = fallback.fillOpacity ?? DEFAULT_HISTORICAL_BORDERS_CONFIG.fillOpacity
    fill_opacity = Math.min(fill_opacity_range[1], Math.max(fill_opacity_range[0], fb_op))
  }

  raw_stroke_step = raw_opts.stroke_width_step ?? raw_opts.strokeWidthStep
  if (raw_stroke_step !== undefined && Number.isFinite(Number(raw_stroke_step)) && Number(raw_stroke_step) > 0) {
    stroke_width_step = Number(raw_stroke_step)
  } else if (
    Math.round(stroke_width_range[0]*100) % 25 !== 0 ||
    Math.round(stroke_width_range[1]*100) % 25 !== 0 ||
    Math.round(stroke_width*100) % 25 !== 0
  ) {
    stroke_width_step = 0.05
  } else {
    stroke_width_step = fallback.strokeWidthStep ?? DEFAULT_HISTORICAL_BORDERS_CONFIG.strokeWidthStep ?? 0.25
  }

  raw_fill_step = raw_opts.fill_opacity_step ?? raw_opts.fillOpacityStep
  if (raw_fill_step !== undefined && Number.isFinite(Number(raw_fill_step)) && Number(raw_fill_step) > 0) {
    fill_opacity_step = Number(raw_fill_step)
  } else if (
    Math.round(fill_opacity_range[0]*100) % 5 !== 0 ||
    Math.round(fill_opacity_range[1]*100) % 5 !== 0 ||
    Math.round(fill_opacity*100) % 5 !== 0
  ) {
    fill_opacity_step = 0.01
  } else {
    fill_opacity_step = fallback.fillOpacityStep ?? DEFAULT_HISTORICAL_BORDERS_CONFIG.fillOpacityStep ?? 0.05
  }

  //Return statement
  return {
    fillOpacity: fill_opacity,
    fillOpacityRange: fill_opacity_range,
    fillOpacityStep: fill_opacity_step,
    strokeColor: stroke_color,
    strokeWidth: stroke_width,
    strokeWidthRange: stroke_width_range,
    strokeWidthStep: stroke_width_step,
  }
}


export let DEFAULT_STADESTER_BUBBLE_SIZE_RANGE: [number, number] = [0.1, 2.5]
export let DEFAULT_STADESTER_BUBBLE_SIZE_STEP = 0.05
export let DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N = 50
export let DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N_RANGE: [number, number] = [0, 500]
export let DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N_STEP = 5
export let DEFAULT_STADESTER_LABEL_PADDING = true
export let DEFAULT_STADESTER_LABEL_PADDING_VIDEO_RENDER = false


/**
 * Resolves the configurable bubble-size slider range (`[min, max]`) and step increment
 * from a Stadestér layer config or `display_options` object (`common/layers/stadester.json5`).
 *
 * @param {any} [arg0_source]
 *
 * @returns {{ max: number; min: number; range: [number, number]; step: number }}
 */
export function resolveStadesterBubbleSizeBounds (
  arg0_source?: any
): { max: number; min: number; range: [number, number]; step: number } {
  //Convert from parameters
  let source = (arg0_source && typeof arg0_source === 'object') ? arg0_source : {}

  //Declare local instance variables
  let bubble_range: [number, number] = [
    DEFAULT_STADESTER_BUBBLE_SIZE_RANGE[0],
    DEFAULT_STADESTER_BUBBLE_SIZE_RANGE[1],
  ]
  let bubble_step = DEFAULT_STADESTER_BUBBLE_SIZE_STEP
  let raw_default: any
  let raw_opts: Record<string, any>
  let raw_range: any
  let raw_step: any

  //Function body
  raw_opts = {
    ...(source.display_options && typeof source.display_options === 'object' ? source.display_options : {}),
    ...source,
  }

  raw_range = raw_opts.bubble_size_range ?? raw_opts.bubbleSizeRange
  if (Array.isArray(raw_range) && raw_range.length >= 2) {
    let raw_a = Number(raw_range[0])
    let raw_b = Number(raw_range[1])
    if (Number.isFinite(raw_a) && Number.isFinite(raw_b)) {
      let lo = Math.max(0.01, Math.min(raw_a, raw_b))
      let hi = Math.max(lo + 0.01, Math.max(raw_a, raw_b))
      bubble_range = [lo, hi]
    }
  } else if (raw_range && typeof raw_range === 'object') {
    let raw_a = Number(raw_range.min)
    let raw_b = Number(raw_range.max)
    if (Number.isFinite(raw_a) && Number.isFinite(raw_b)) {
      let lo = Math.max(0.01, Math.min(raw_a, raw_b))
      let hi = Math.max(lo + 0.01, Math.max(raw_a, raw_b))
      bubble_range = [lo, hi]
    }
  }

  raw_default = raw_opts.bubble_size ?? raw_opts.bubbleSize
  raw_step = raw_opts.bubble_size_step ?? raw_opts.bubbleSizeStep
  if (raw_step !== undefined && Number.isFinite(Number(raw_step)) && Number(raw_step) > 0) {
    bubble_step = Number(raw_step)
  } else if (
    Math.round(bubble_range[0]*100) % 5 !== 0 ||
    Math.round(bubble_range[1]*100) % 5 !== 0 ||
    (raw_default !== undefined && Number.isFinite(Number(raw_default)) && Math.round(Number(raw_default)*100) % 5 !== 0)
  ) {
    bubble_step = 0.01
  }

  //Return statement
  return {
    max: bubble_range[1],
    min: bubble_range[0],
    range: bubble_range,
    step: bubble_step,
  }
}


/**
 * Resolves the configurable guaranteed Top-N settlement labels default, slider/input range (`[min, max]`),
 * and step increment from a Stadestér layer config or `display_options` object (`common/layers/stadester.json5`).
 *
 * @param {any} [arg0_source]
 *
 * @returns {{ defaultCount: number; max: number; min: number; range: [number, number]; step: number }}
 */
export function resolveStadesterLabelGuaranteedTopNBounds (
  arg0_source?: any
): { defaultCount: number; max: number; min: number; range: [number, number]; step: number } {
  //Convert from parameters
  let source = (arg0_source && typeof arg0_source === 'object') ? arg0_source : {}

  //Declare local instance variables
  let default_count = DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N
  let raw_default: any
  let raw_opts: Record<string, any>
  let raw_range: any
  let raw_step: any
  let top_n_range: [number, number] = [
    DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N_RANGE[0],
    DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N_RANGE[1],
  ]
  let top_n_step = DEFAULT_STADESTER_LABEL_GUARANTEED_TOP_N_STEP

  //Function body
  raw_opts = {
    ...(source.display_options && typeof source.display_options === 'object' ? source.display_options : {}),
    ...source,
  }

  raw_range = raw_opts.label_guaranteed_top_n_range ?? raw_opts.labelGuaranteedTopNRange
  if (Array.isArray(raw_range) && raw_range.length >= 2) {
    let raw_a = Number(raw_range[0])
    let raw_b = Number(raw_range[1])
    if (Number.isFinite(raw_a) && Number.isFinite(raw_b)) {
      let lo = Math.max(0, Math.round(Math.min(raw_a, raw_b)))
      let hi = Math.max(lo + 1, Math.round(Math.max(raw_a, raw_b)))
      top_n_range = [lo, hi]
    }
  } else if (raw_range && typeof raw_range === 'object') {
    let raw_a = Number(raw_range.min)
    let raw_b = Number(raw_range.max)
    if (Number.isFinite(raw_a) && Number.isFinite(raw_b)) {
      let lo = Math.max(0, Math.round(Math.min(raw_a, raw_b)))
      let hi = Math.max(lo + 1, Math.round(Math.max(raw_a, raw_b)))
      top_n_range = [lo, hi]
    }
  }

  raw_step = raw_opts.label_guaranteed_top_n_step ?? raw_opts.labelGuaranteedTopNStep
  if (raw_step !== undefined && Number.isFinite(Number(raw_step)) && Number(raw_step) >= 1)
    top_n_step = Math.max(1, Math.round(Number(raw_step)))

  raw_default = raw_opts.label_guaranteed_top_n ?? raw_opts.labelGuaranteedTopN
  if (raw_default !== undefined && Number.isFinite(Number(raw_default)))
    default_count = Math.round(Number(raw_default))
  default_count = Math.min(top_n_range[1], Math.max(top_n_range[0], default_count))

  //Return statement
  return {
    defaultCount: default_count,
    max: top_n_range[1],
    min: top_n_range[0],
    range: top_n_range,
    step: top_n_step,
  }
}


/**
 * Resolves the effective default Stadestér `label_padding` boolean from a layer or
 * `display_options` config (`common/layers/stadester.json5`), supporting both plain
 * booleans and JSON objects (`{ default: true, video_render: false }`, plus optional
 * explicit TCP port keys such as `"15000"` or `"15001"`).
 *
 * @param {any} [arg0_source]
 * @param {{ isVideoRender?: boolean; port?: number | string | null }} [arg1_options]
 *
 * @returns {boolean}
 */
export function resolveStadesterLabelPadding (
  arg0_source?: any,
  arg1_options?: { isVideoRender?: boolean; port?: number | string | null }
): boolean {
  //Convert from parameters
  let source = (arg0_source && typeof arg0_source === 'object') ? arg0_source : {}
  let options = (arg1_options) ? arg1_options : {}

  //Declare local instance variables
  let active_port = ''
  let fallback_default: boolean
  let is_video_render: boolean
  let raw_opts: Record<string, any>
  let raw_value: any
  let win_obj = (globalThis as any).window

  //Function body
  if (options.isVideoRender !== undefined) {
    is_video_render = Boolean(options.isVideoRender)
  } else if (options.port !== undefined && options.port !== null && options.port !== '') {
    is_video_render = isVideoRenderPort(options.port)
  } else {
    is_video_render = isVideoRenderAllowedInBrowser()
  }

  if (options.port !== undefined && options.port !== null && options.port !== '') {
    active_port = String(options.port).trim()
  } else if (win_obj?.location?.port) {
    active_port = String(win_obj.location.port).trim()
  }

  fallback_default = is_video_render
    ? DEFAULT_STADESTER_LABEL_PADDING_VIDEO_RENDER
    : DEFAULT_STADESTER_LABEL_PADDING

  raw_opts = {
    ...(source.display_options && typeof source.display_options === 'object' ? source.display_options : {}),
    ...source,
  }
  raw_value = raw_opts.label_padding !== undefined ? raw_opts.label_padding : raw_opts.labelPadding

  if (typeof raw_value === 'boolean')
    return raw_value

  if (raw_value && typeof raw_value === 'object' && !Array.isArray(raw_value)) {
    if (active_port && typeof raw_value[active_port] === 'boolean')
      return raw_value[active_port]

    if (is_video_render) {
      let render_val = raw_value.video_render ?? raw_value.videoRender ?? raw_value.render
      if (typeof render_val === 'boolean')
        return render_val
      return DEFAULT_STADESTER_LABEL_PADDING_VIDEO_RENDER
    }

    let default_val = raw_value.default ?? raw_value.end_user ?? raw_value.endUser
    if (typeof default_val === 'boolean')
      return default_val
    return DEFAULT_STADESTER_LABEL_PADDING
  }

  //Return statement
  return fallback_default
}


/**
 * Determines whether a specified layer ID matches the active historical borders dataset configuration.
 *
 * @param {string} [arg0_config_dataset]
 * @param {string} [arg1_layer_id]
 *
 * @returns {boolean}
 */
export let isBorderDatasetMatch = function (
  arg0_config_dataset?: string,
  arg1_layer_id?: string
): boolean {
  //Convert from parameters
  let config_dataset = arg0_config_dataset
  let layer_id = arg1_layer_id

  //Guard clauses
  if (!layer_id)
    return false

  if (!config_dataset)
    return normaliseBorderDatasetId(layer_id) === 'dejure_borders'

  if (layer_id === 'subadmin_borders')
    return isSubadminBorderDatasetId(config_dataset)

  if (
    layer_id === 'defacto_borders' ||
    layer_id === 'detailed_borders' ||
    layer_id === 'dejure_borders' ||
    layer_id === 'simplified_borders' ||
    layer_id === 'statistical_borders'
  ) {
    return normaliseBorderDatasetId(config_dataset) === normaliseBorderDatasetId(layer_id)
  }

  //Return statement
  return config_dataset === layer_id
}

export interface CircleOverlayConfig {
  enabled: boolean
  percentileCutoff: number // e.g. 99 for P99
  baseRadius: number // base size scale
  strokeWidth: number // coloured stroke width in pixels
  haloWidth: number // black halo width in pixels
}

export type OverlayGraphBorderMode = 'defacto' | 'dejure'
export type OverlayGraphRegionPresetId =
  | 'world'
  | 'europe'
  | 'ancient_near_east_and_india'
  | 'africa'
  | 'india'
  | 'spring_and_autumn_period'
  | 'pre_columbian_mesoamerica'

export let OVERLAY_GRAPH_REGION_PRESET_IDS: OverlayGraphRegionPresetId[] = [
  'world',
  'europe',
  'ancient_near_east_and_india',
  'africa',
  'india',
  'spring_and_autumn_period',
  'pre_columbian_mesoamerica',
]

let OVERLAY_GRAPH_REGION_PRESET_SET = new Set<string>(OVERLAY_GRAPH_REGION_PRESET_IDS)


/**
 * Normalises a raw Overlay Graph regional preset token to a canonical `OverlayGraphRegionPresetId`.
 *
 * @param {string | null | undefined} arg0_raw
 *
 * @returns {OverlayGraphRegionPresetId}
 */
export function normaliseOverlayGraphRegionPreset (
  arg0_raw?: string | null
): OverlayGraphRegionPresetId {
  //Convert from parameters
  let raw = String(arg0_raw || '').toLowerCase().trim().replace(/[\s-]+/g, '_')

  //Return statement
  return OVERLAY_GRAPH_REGION_PRESET_SET.has(raw) ? (raw as OverlayGraphRegionPresetId) : 'world'
}
export type OverlayGraphChartId =
  | 'economy'
  | 'population'
  | 'gini'
  | 'cities'
  | 'pyramids'
  | 'area'
  | 'sectors'
  | 'events'
export type OverlayGraphChartOrder = OverlayGraphChartId[]
export type OverlayGraphFontColourMode = 'polity' | 'constant'
export type OverlayGraphGiniSortMode = 'gdp_rank' | 'gini_desc'
export type OverlayGraphScaleMode = 'linear' | 'log'
export type OverlayGraphStrokeColourMode = 'polity' | 'custom'
export type OverlayGraphTimeWindow = 'auto' | '50' | '100' | '250' | '500' | 'all'
export type OverlayGraphWorldIndicatorMode = 'always' | 'first_polities' | 'after_year' | 'off'

export interface OverlayGraphAppearanceConfig {
  axisColour: string
  backgroundOpacity: number
  barOpacity: number
  clipUnderlyingLabels?: boolean
  customStrokeColour: string
  eventBoxBgOpacity?: number
  fontColour: string
  fontColourMode: OverlayGraphFontColourMode
  fontScale: number
  giniSortMode: OverlayGraphGiniSortMode
  graphWidthPct: number
  gridColour: string
  lineWidth: number
  showGridlines: boolean
  showTextHalo: boolean
  showWorldIndicators: boolean
  strokeColourMode: OverlayGraphStrokeColourMode
  timeWindow: OverlayGraphTimeWindow
  worldGdpAfterYear: number | null
  worldGdpMode: OverlayGraphWorldIndicatorMode
  worldIndicatorScale: number
  worldPopAfterYear: number | null
  worldPopMode: OverlayGraphWorldIndicatorMode
  yScale: OverlayGraphScaleMode
}

export interface OverlayGraphCountsConfig {
  area?: number
  ne: number
  nw: number
  pyramids?: number
  se: number
  sectors?: number
  sw: number
}

export interface OverlayGraphPosition {
  bottom: number
  left: number
}

export interface OverlayDatePosition extends OverlayGraphPosition {
  anchorX?: 'left' | 'right'
  right?: number
}

export interface OverlayGraphSize {
  height: number
  width: number
}

export interface OverlayCompositorWindow {
  backgroundOpacity?: number
  charts: OverlayGraphChartId[]
  columns?: number
  eventBoxBgOpacity?: number
  eventBoxWidthPx?: number
  fontScale?: number
  graphWidthPct?: number
  id: string
  locked?: boolean
  position: OverlayGraphPosition | null
  size: OverlayGraphSize
}

export interface OverlayGraphConfig {
  appearance: OverlayGraphAppearanceConfig
  borderMode: OverlayGraphBorderMode
  chartOrder: OverlayGraphChartOrder
  counts: OverlayGraphCountsConfig
  enabled: boolean
  eventBoxWidthPx?: number
  locked: boolean
  position: OverlayGraphPosition | null
  regionPreset?: OverlayGraphRegionPresetId
  showStatisticalRegions?: boolean
  size: OverlayGraphSize
  windows?: OverlayCompositorWindow[]
}

export type OverlayDateFormat =
  | 'd_mmmm_yyyy_era'
  | 'd_mmm_yyyy_era'
  | 'dd_dot_mm_dot_yyyy'
  | 'dd_sp_mm_sp_yyyy'
  | 'dd_slash_mm_yyyy'
  | 'yyyy_mm_dd'
  | 'mmmm_yyyy_era'
  | 'yyyy_era'

export type OverlayDateTextAlign = 'center' | 'justified' | 'left' | 'right'

export interface OverlayDateConfig {
  backgroundOpacity: number
  dateFormat: OverlayDateFormat
  fontColour: string
  fontSize: number
  justifiedPadding: number
  locked: boolean
  position: OverlayDatePosition | null
  showTextHalo: boolean
  textAlign: OverlayDateTextAlign
}

export let DEFAULT_OVERLAY_DATE_CONFIG: OverlayDateConfig = {
  backgroundOpacity: 0,
  dateFormat: 'd_mmmm_yyyy_era',
  fontColour: 'auto',
  fontSize: 28,
  justifiedPadding: 10,
  locked: false,
  position: null,
  showTextHalo: true,
  textAlign: 'justified',
}

export let DEFAULT_OVERLAY_GRAPH_CHART_ORDER: OverlayGraphChartOrder = [
  'economy',
  'population',
  'gini',
  'cities',
]

export let DEFAULT_OVERLAY_GRAPH_APPEARANCE: OverlayGraphAppearanceConfig = {
  axisColour: 'auto',
  backgroundOpacity: 0,
  barOpacity: 0.85,
  clipUnderlyingLabels: true,
  customStrokeColour: '#c82828',
  eventBoxBgOpacity: 0.55,
  fontColour: 'auto',
  fontColourMode: 'polity',
  fontScale: 1.0,
  giniSortMode: 'gdp_rank',
  graphWidthPct: 66,
  gridColour: 'auto',
  lineWidth: 1.6,
  showGridlines: true,
  showTextHalo: true,
  showWorldIndicators: true,
  strokeColourMode: 'polity',
  timeWindow: 'auto',
  worldGdpAfterYear: null,
  worldGdpMode: 'first_polities',
  worldIndicatorScale: 1.45,
  worldPopAfterYear: null,
  worldPopMode: 'always',
  yScale: 'linear',
}

export let DEFAULT_OVERLAY_GRAPH_CONFIG: OverlayGraphConfig = {
  appearance: { ...DEFAULT_OVERLAY_GRAPH_APPEARANCE },
  borderMode: 'defacto',
  chartOrder: [...DEFAULT_OVERLAY_GRAPH_CHART_ORDER] as OverlayGraphChartOrder,
  counts: {
    area: 20,
    ne: 20,
    nw: 20,
    pyramids: 10,
    se: 10,
    sectors: 10,
    sw: 20,
  },
  enabled: false,
  eventBoxWidthPx: 540,
  locked: false,
  position: null,
  regionPreset: 'world',
  showStatisticalRegions: false,
  size: {
    height: 540,
    width: 540,
  },
}

export interface RasterLayerVisualState {
  absoluteBreaks: string
  boundsMode: BoundsMode
  clipMax: boolean
  colorPalette: ColorPalette
  excludedCategoryIds: number[]
  invertPalette: boolean
  isolatedCategoryIds: number[]
  landOpacity?: number
  legendOpacity: number
  legendSubtitle: string
  legendTitle: string
  logSigma: number
  maxValOverride: string
  minValOverride: string
  nonLandOpacity?: number
  opacity: number
  percentileList: string
  scaleType: ScaleType
  variableSelectors: Record<string, string | string[]>
}

export interface ActiveRasterRenderEntry {
  breaks: number[]
  colorPalette: ColorPalette
  excludedCategoryIds: number[]
  invertPalette: boolean
  isolatedCategoryIds: number[]
  landMask: any | null
  landMaskMissing?: boolean
  landOpacity: number
  layer: any
  layerId: string
  legendOpacity: number
  legendSubtitle: string
  legendTitle: string
  loadedYear?: number | null
  logSigma: number
  maxVal: number
  midpoint: number | null
  minVal: number
  nonLandOpacity: number
  opacity: number
  raster: DecodedRaster | null
  rasterVersion: number
  scaleType: ScaleType
}

export interface DecodedRaster {
  data: Float32Array
  width: number
  height: number
  fullWidth?: number
  fullHeight?: number
  isLodPreview?: boolean
  bounds: [number, number, number, number] // [west, south, east, north] (e.g. [-180, -90, 180, 90])
  min: number
  max: number
  mean: number
  stdDev: number
  validCount: number
  totalCells: number
  total?: number // Sum of all valid raster cell values
  histogram?: { bins: number[]; counts: number[]; min: number; max: number }
  quantiles?: Record<number, number>
  percentiles101?: Float32Array
  gpuPreUploadedTexture?: any
  gpuTextureFormat?: 'r32float' | 'r8unorm'
  gpuUploadToken?: number
  rawUint8Data?: Uint8Array
  stripeViews?: Array<{ f32?: Float32Array; rows: number; u8?: Uint8Array; y0: number }>
  deltaBaseRaster?: DecodedRaster
  deltaIsIdentity?: boolean
  deltaRg8Data?: Uint8Array
  deltaStripeViews?: Array<{ rg8: Uint8Array; rows: number; y0: number }>
}

export interface InspectionData {
  pixelX: number
  pixelY: number
  lng: number
  lat: number
  value: number | null
  rawRGBA?: [number, number, number, number]
  countryName?: string | null
}

export interface TransectPoint {
  distanceRatio: number // 0 to 1
  lng: number
  lat: number
  value: number | null
}

export type { CountryFeature } from './polygon_binning.ts'
