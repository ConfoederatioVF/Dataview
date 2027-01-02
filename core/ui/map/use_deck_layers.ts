import { useMemo, useRef } from 'react'
import { COORDINATE_SYSTEM } from '@deck.gl/core'
import {
  BitmapLayer,
  GeoJsonLayer,
  PathLayer,
  PolygonLayer,
} from '@deck.gl/layers'
import { TileLayer } from '@deck.gl/geo-layers'
import { CountryFeature } from '@framework/geopng/polygon_binning.ts'
import {
  ActiveRasterRenderEntry,
  DecodedRaster,
  ProjectionType,
  HeightmapConfig,
  CircleOverlayConfig,
  CityPoint,
  HistoricalBordersConfig,
  isBorderStrokesAboveSettlementsActive,
  isNationalLabelsActive,
  isNativeNamesActive,
  isPrefixedNationalLabelsActive,
  StadesterConfig,
} from '@framework/geopng/types.ts'
import { assembleOrderedMapLayers, type OrderedMapLayerBuckets } from './deck_layer_z_order.ts'
import { formatPrefixedCapitalNationalLabel } from '@framework/atlas/polity_short_names.ts'
import { buildNationalLabelsLayers } from './deck_national_labels_layer.ts'
import { buildNativeNamesLayers, type NelsonNativeNamesPayload } from './deck_native_names_layer.ts'
import { buildStatisticalRegionsLayers } from './deck_statistical_regions_layer.ts'
import type { StatisticalRegionsPayload } from '@framework/overlay_graph/statistical_regions_client.ts'
import {
  createHistoricalBordersBaseLayers,
  createHistoricalBordersFillLayers,
  createHistoricalBordersOverlayLayers,
  createHistoricalBordersStrokeLayers,
} from './use_historical_borders_layer'
import { buildRsnaDeckLayers, type RsnaConfig, type RsnaSliceData } from './use_rsna_layer'
import { getActiveFastGpuOverride } from '@framework/raster/gpu_fast_push.ts'
import type { LandMaskData } from '@framework/raster/land_mask_client.ts'
import { GlobeAntipodeCullExtension } from './layers/GlobeAntipodeCullExtension'
import {
  HollingerLandSurfaceLayer,
  type HollingerGpuRenderData,
} from './layers/HollingerLandSurfaceLayer'
import { SafeSolidPolygonLayer } from './layers/SafeSolidPolygonLayer'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import type { SubadminBinarySlice } from '@framework/atlas/dvsb_format.ts'
import { compareLabelsByPriorityAsc, LABEL_PLACEMENT_VERSION } from '@framework/stadester/stadester_label_metrics.ts'
import {
  buildBorderLookup,
  extractCompactBorderFeaturesFromBinary,
  type BorderLookup,
} from '@framework/stadester/stadester_wire_decoder.ts'
import {
  buildAuthoritativeCapitalsByCity,
  reconcileCitiesWithAuthoritativeBorders,
} from './deck_capital_reconciliation.ts'
import { MAP_CONFIG } from '@common'
import {
  EquirectangularTileset2D,
  GpuNumericRasterLayer,
  WarpedTileBitmapLayer,
  TesselatedBitmapLayer,
} from './deck_layers'
import type { ParsedDataLayer } from '@server/layer_parser.ts'
import { ElevationSpikePoint } from './use_elevation_spikes'
import { CirclePixelPoint } from './use_circle_overlay'
import type {
  WorkerBinaryAttributes,
  WorkerPickTable,
  WorkerProcessedPoint,
} from '@framework/stadester/stadester.worker.ts'
import {
  buildStadesterCityLayers,
  buildStadesterCityPoints,
} from './deck_stadester_layers.ts'
import { syncLabelsWithLiveBorders } from './live_border_capital_sync.ts'
import {
  filterStadesterLabelsInScreenspace,
  type ScreenspaceOccupiedBox,
} from './stadester_label_screenspace_filter.ts'
import {
  buildCircleOverlayLayers,
  buildCountryHighlightLayers,
  buildCustomVectorLayer,
  buildDrawToolLayers,
  buildDrawnPolygonLayer,
  buildElevationSpikesLayer,
} from './deck_vector_and_draw_layers.ts'

let EMPTY_BORDER_LOOKUP: BorderLookup = buildBorderLookup()
let EMPTY_CAPITALS_MAP = new Map<string, any>()
let EMPTY_LAYER_EXTENSIONS: any[] = []
let EMPTY_STADESTER_ARRAY: any[] = []
let GLOBE_ANTIPODE_CULL_EXTENSIONS: any[] = [new GlobeAntipodeCullExtension({ cullThreshold: -0.005 })]


/**
 * Records that the active basemap viewport tiles have finished loading and notifies any active OG capture waiter.
 *
 * @param {string} arg0_key
 *
 * @returns {void}
 */
function markBasemapViewportLoaded (arg0_key: string): void {
  //Convert from parameters
  let key = arg0_key

  //Function body
  if (typeof window === 'undefined')
    return
  let win_any = window as any
  win_any.__basemapViewportLoadedKey = key
  if (win_any.__ogCaptureStatus) {
    win_any.__ogCaptureStatus.basemapReady = true
    win_any.__ogCaptureStatus.allReady = Boolean(
      win_any.__ogCaptureStatus.dataReady &&
      win_any.__ogCaptureStatus.basemapReady &&
      win_any.__ogCaptureStatus.frameCommitted
    )
  }
}

//Basemaps driven by MAP_CONFIG (common/defines/map_defines.json5); pair services/server.arcgisonline.com mirrors to double HTTP/1.1 tile concurrency
let esri_basemap_urls_obj: Record<string, string | string[]> = {}
for (let i = 0; i < MAP_CONFIG.basemapLayers.length; i++) {
  let local_layer = MAP_CONFIG.basemapLayers[i]
  if (local_layer.url) {
    if (local_layer.url.startsWith('https://services.arcgisonline.com/')) {
      esri_basemap_urls_obj[local_layer.id] = [
        local_layer.url,
        local_layer.url.replace('https://services.arcgisonline.com/', 'https://server.arcgisonline.com/'),
      ]
    } else {
      esri_basemap_urls_obj[local_layer.id] = local_layer.url
    }
  }
}

export interface UseDeckLayersParams {
  activeLayer?: ParsedDataLayer | null
  activeLayerId?: string | null
  activeRasterEntries?: ActiveRasterRenderEntry[]
  basemap: string
  breaks?: number[]
  circleOverlayConfig: CircleOverlayConfig
  circlePixelData: CirclePixelPoint[]
  clipMax?: boolean
  countriesMode?: boolean
  countryStats?: { max: number; min: number; validCount: number } | null
  cursorLngLat?: [number, number] | null
  customVectorDatasetId?: string
  customVectorFeatures?: CountryFeature[]
  customVectorVisible?: boolean
  draggedVertexIndex?: number | null
  drawPoints?: [number, number][]
  drawnPolygonFeature?: CountryFeature | null
  elevationSpikesData: { points: ElevationSpikePoint[] }
  equalEarthLandGeoJson: any
  excludedCategoryIds?: number[]
  fontReady?: boolean
  fontVersion?: number
  graticulePaths: { path: [number, number][] }[]
  heightmapConfig: HeightmapConfig
  historicalBordersConfig?: HistoricalBordersConfig
  historicalBordersData?: {
    binary?: SubadminBinarySlice
    count?: number
    date?: string
    features: HistoricalBorderFeature[]
    tag?: string
    type: 'FeatureCollection'
    year?: number
    [key: string]: any
  } | null
  hoveredCity?: CityPoint | null
  hoveredCountry?: CountryFeature | null
  hoveredHistoricalFeature?: HistoricalBorderFeature | null
  hoveredRsnaTerritoryId?: string | null
  hoveredVertexIndex?: number | null
  invertPalette?: boolean
  isDrawing?: boolean
  isEditingShape?: boolean
  isMobile?: boolean
  isPlaying?: boolean
  isolatedCategoryIds?: number[]
  landGeoJson: any
  landMask?: LandMaskData | null
  landOpacity?: number
  landSurfaceRenderMode?: 'raster' | 'vector'
  landSurfaceVectorFrameIndex?: number
  landSurfaceVectorMesh?: HollingerGpuRenderData | null
  layerZOrder?: string[]
  lightMode?: boolean
  logSigma?: number
  maxVal: number
  midpoint?: number | null
  minVal: number
  nationalLabelsLayers?: any[]
  nativeNamesLayers?: any[]
  nativeNamesPayload?: NelsonNativeNamesPayload | null
  nonLandOpacity?: number
  onFinishDraw?: () => void
  onHoverCity?: (city: CityPoint | null, x?: number, y?: number) => void
  onHoverCustomVectorFeature?: (arg0_feature: CountryFeature | null, arg1_x?: number, arg2_y?: number) => void
  onHoverHistoricalFeature?: (arg0_feature: HistoricalBorderFeature | null, arg1_x?: number, arg2_y?: number) => void
  onHoverRsnaTerritory?: (arg0_feat: any | null, arg1_info?: any) => void
  onSelectCity?: (city: CityPoint, coord?: [number, number], screen_x?: number, screen_y?: number) => void
  onSelectCustomVectorFeature?: (arg0_feature: CountryFeature, arg1_coord?: [number, number], arg2_x?: number, arg3_y?: number) => void
  onSelectDrawnPolygon?: (arg0_feature: CountryFeature, arg1_coord?: [number, number], arg2_x?: number, arg3_y?: number) => void
  onSelectHistoricalFeature?: (arg0_feature: HistoricalBorderFeature, arg1_coord?: [number, number], arg2_x?: number, arg3_y?: number) => void
  onSelectRsnaTerritory?: (arg0_feat: any, arg1_info?: any) => void
  opacity: number
  overlayGraphRects?: ScreenspaceOccupiedBox[]
  palette: any
  projection: ProjectionType
  raster: DecodedRaster | null
  rasterBounds: [number, number, number, number]
  rasterVersion?: number
  renderedCanvas: HTMLCanvasElement | null
  rsnaConfig?: RsnaConfig
  rsnaEnabled?: boolean
  rsnaGeometries?: any | null
  rsnaOpenTerritoryIds?: string[]
  rsnaSlice?: RsnaSliceData | null
  scaleType?: string
  selectedCityKey?: string | null
  selectedCountries?: CountryFeature[]
  selectedCountry?: CountryFeature | null
  selectedHistoricalFeature?: HistoricalBorderFeature | null
  showGraticule: boolean
  stadesterBinaryAttributes?: WorkerBinaryAttributes
  stadesterCities?: CityPoint[]
  stadesterConfig?: StadesterConfig
  stadesterHasWorkerResult?: boolean
  stadesterLabels?: any[]
  stadesterPickTable?: WorkerPickTable
  stadesterPoints?: any[]
  stadesterReconciledInWorker?: boolean
  stadesterSelectedCityPoint?: WorkerProcessedPoint | null
  statisticalRegionContinentNames?: Record<string, string>
  statisticalRegionsPayload?: StatisticalRegionsPayload | null
  timelineYear?: number
  viewState?: any
  viewport?: any
}

/**
 * Hook to assemble the deck.gl layer stack across 2D/3D projections.
 * Composes basemaps, graticules, raster surface, elevation spikes, equal-area circles, and country masks.
 *
 * @param {UseDeckLayersParams} arg0_options
 *
 * @returns {Array}
 */
export function useDeckLayers (arg0_options: UseDeckLayersParams): any[] {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : ({} as UseDeckLayersParams)

  //Memoize Stadestér points to prevent GPU buffer re-uploading on mouse moves
  let b_scale = (options.stadesterConfig?.bubbleSize !== undefined) ? options.stadesterConfig.bubbleSize : 1
  let color_mode = options.stadesterConfig?.colorMode || 'growth'
  let growth_palette = options.stadesterConfig?.growthPalette || 'Rainbow'
  let population_palette = options.stadesterConfig?.populationPalette || 'Plasma'
  let region_palette = options.stadesterConfig?.regionPalette || 'Default'
  let hovered_city_region = (color_mode === 'region' || color_mode === 'continent')
    ? (options.hoveredCity?.region ? options.hoveredCity.region.toLowerCase().trim() : null)
    : null
  let is_cities_enabled = Boolean(options.stadesterConfig?.enabled)
  let is_labels_visible = (options.stadesterConfig?.showLabels !== undefined) ? options.stadesterConfig.showLabels : true
  let is_mobile = Boolean(options.isMobile)
  let projection = options.projection
  let stadester_cities = options.stadesterCities
  let is_reconciled_in_worker = Boolean(options.stadesterReconciledInWorker)
  let is_worker_binary_ready = Boolean(
    options.stadesterBinaryAttributes &&
    options.stadesterBinaryAttributes.length > 0 &&
    !hovered_city_region
  )
  let is_worker_points_matching_proj = Boolean(
    options.stadesterHasWorkerResult ||
    is_reconciled_in_worker ||
    (options.stadesterPoints &&
      options.stadesterPoints.length > 0 &&
      (!options.stadesterPoints[0]?.projection || options.stadesterPoints[0]?.projection === projection)) ||
    is_worker_binary_ready
  )

  let stadester_points_data = useMemo(() => {
    if (is_worker_points_matching_proj)
      return []
    let max_cities = (options.stadesterConfig?.maxCities !== undefined) ? options.stadesterConfig.maxCities : 4000
    let fallback_cities = (max_cities > 0 && stadester_cities && stadester_cities.length > max_cities)
      ? stadester_cities.slice(0, max_cities)
      : stadester_cities
    return buildStadesterCityPoints({
      b_scale,
      color_mode,
      excluded_regions: options.stadesterConfig?.excludedRegions,
      growth_palette,
      is_cities_enabled,
      is_mobile,
      population_palette,
      projection,
      region_palette,
      selected_regions: options.stadesterConfig?.selectedRegions,
      stadester_cities: fallback_cities,
    })
  }, [
    is_worker_points_matching_proj,
    is_cities_enabled,
    stadester_cities,
    options.stadesterConfig?.maxCities,
    options.stadesterConfig?.excludedRegions,
    options.stadesterConfig?.selectedRegions,
    b_scale,
    color_mode,
    growth_palette,
    is_mobile,
    population_palette,
    projection,
    region_palette,
  ])

  let effective_points = is_worker_points_matching_proj
    ? (options.stadesterPoints || EMPTY_STADESTER_ARRAY)
    : stadester_points_data

  let border_ds = options.historicalBordersConfig?.dataset
  let is_pure_subadmin_dataset = Boolean(
    border_ds === 'adm1_borders' ||
    border_ds === 'adm2_borders' ||
    border_ds === 'adm3_borders'
  )

  let border_lookup = useMemo((): BorderLookup => {
    if (!is_cities_enabled || is_worker_binary_ready || is_reconciled_in_worker || is_pure_subadmin_dataset)
      return EMPTY_BORDER_LOOKUP
    let bin = options.historicalBordersData?.binary
    if (bin && bin.tiers[0].feat_count > 0)
      return buildBorderLookup(extractCompactBorderFeaturesFromBinary(bin))
    if (border_ds === 'adm_unified_borders' || border_ds === 'subadmin_borders') {
      let adm0_feats = (options.historicalBordersData?.features || []).filter(
        (arg0_f: any) => Number(arg0_f.properties?.adm_level) === 0 || (!arg0_f.properties?.is_subadmin && arg0_f.properties?.adm_level === undefined)
      )
      return buildBorderLookup(adm0_feats)
    }
    return buildBorderLookup(options.historicalBordersData?.features)
  }, [is_cities_enabled, is_worker_binary_ready, is_reconciled_in_worker, is_pure_subadmin_dataset, border_ds, options.historicalBordersData])

  let capital_source_points = (stadester_cities && stadester_cities.length > 0) ? stadester_cities : effective_points

  let authoritative_capitals_by_city = useMemo(() => {
    if (!is_cities_enabled || is_worker_binary_ready || is_reconciled_in_worker)
      return EMPTY_CAPITALS_MAP
    return buildAuthoritativeCapitalsByCity(
      border_lookup.active_capitals_list,
      capital_source_points,
      options.timelineYear
    )
  }, [is_cities_enabled, is_worker_binary_ready, is_reconciled_in_worker, border_lookup.active_capitals_list, capital_source_points, options.timelineYear])

  let reconciled_capital_patch_map = useMemo(() => {
    let patch_map = new Map<string, any>()
    if (!is_cities_enabled || is_worker_binary_ready || is_reconciled_in_worker)
      return patch_map
    if (!capital_source_points || capital_source_points.length === 0)
      return patch_map
    if (
      border_lookup.active_capitals_by_key.size === 0 &&
      border_lookup.active_capitals_by_name.size === 0 &&
      border_lookup.active_capitals_list.length === 0 &&
      border_lookup.acapital_state_ids.size === 0 &&
      border_lookup.active_state_ids.size === 0
    ) {
      return patch_map
    }

    let reconciled_all = reconcileCitiesWithAuthoritativeBorders(
      capital_source_points,
      border_lookup.active_capitals_by_key,
      border_lookup.active_capitals_by_name,
      border_lookup.acapital_state_ids,
      border_lookup.active_state_capitals_by_sid,
      border_lookup.active_state_ids,
      border_lookup.active_polity_names,
      authoritative_capitals_by_city,
      border_lookup.active_capitals_list,
      border_lookup.polity_features
    )
    for (let i = 0; i < reconciled_all.length; i++) {
      let c = reconciled_all[i]
      if (c && c.key)
        patch_map.set(c.key, c)
    }
    return patch_map
  }, [is_reconciled_in_worker, capital_source_points, border_lookup, authoritative_capitals_by_city])

  let prev_reconciled_input_ref = useRef<any[] | undefined>(undefined)
  let prev_reconciled_output_ref = useRef<any[] | null>(null)
  let reconciled_stadester_labels = useMemo(() => {
    if (!is_cities_enabled || !is_labels_visible || !options.stadesterLabels || options.stadesterLabels.length === 0)
      return []
    if (options.stadesterLabels[0]?.projection && options.stadesterLabels[0].projection !== projection)
      return []

    let visible_label_cities: any[]
    if (is_reconciled_in_worker) {
      visible_label_cities = options.stadesterLabels
    } else {
      visible_label_cities = options.stadesterLabels.filter((arg0_c: any) =>
        arg0_c &&
        arg0_c.position &&
        Number.isFinite(arg0_c.position[0]) &&
        Number.isFinite(arg0_c.position[1]) &&
        typeof arg0_c.shortName === 'string' &&
        arg0_c.shortName.trim().length > 0
      )

      if (visible_label_cities.length === 0)
        return []

      if (
        border_lookup.active_capitals_by_key.size > 0 ||
        border_lookup.active_capitals_by_name.size > 0 ||
        border_lookup.active_capitals_list.length > 0 ||
        border_lookup.acapital_state_ids.size > 0 ||
        border_lookup.active_state_ids.size > 0
      ) {
        if (reconciled_capital_patch_map.size > 0) {
          let missing_indices: number[] = []
          let missing_items: any[] = []
          let patched_labels = new Array(visible_label_cities.length)

          for (let i = 0; i < visible_label_cities.length; i++) {
            let lbl = visible_label_cities[i]
            let patched = lbl.key ? reconciled_capital_patch_map.get(lbl.key) : undefined
            if (patched) {
              patched_labels[i] = {
                ...lbl,
                capitalColor: patched.capitalColor,
                capitalOf: patched.capitalOf,
                capitalStateId: patched.capitalStateId,
                capital_color: patched.capital_color,
                capital_state_id: patched.capital_state_id,
                capital_state_name: patched.capital_state_name,
                isCapital: patched.isCapital,
                is_capital: patched.is_capital,
              }
            } else {
              missing_indices.push(i)
              missing_items.push(lbl)
            }
          }

          if (missing_items.length > 0) {
            let reconciled_missing = reconcileCitiesWithAuthoritativeBorders(
              missing_items,
              border_lookup.active_capitals_by_key,
              border_lookup.active_capitals_by_name,
              border_lookup.acapital_state_ids,
              border_lookup.active_state_capitals_by_sid,
              border_lookup.active_state_ids,
              border_lookup.active_polity_names,
              authoritative_capitals_by_city,
              border_lookup.active_capitals_list,
              border_lookup.polity_features
            )
            for (let i = 0; i < missing_indices.length; i++)
              patched_labels[missing_indices[i]] = reconciled_missing[i]
          }
          visible_label_cities = patched_labels
        } else {
          visible_label_cities = reconcileCitiesWithAuthoritativeBorders(
            visible_label_cities,
            border_lookup.active_capitals_by_key,
            border_lookup.active_capitals_by_name,
            border_lookup.acapital_state_ids,
            border_lookup.active_state_capitals_by_sid,
            border_lookup.active_state_ids,
            border_lookup.active_polity_names,
            authoritative_capitals_by_city,
            border_lookup.active_capitals_list,
            border_lookup.polity_features
          )
        }
      }

      visible_label_cities.sort(compareLabelsByPriorityAsc)
    }

    //Guarantee 100% frame-exact capital city colour & active-polity sync against live historical borders
    //(including mid-year sub-annual polity colour/regime changes while Stadestér plays annual STADTL1 frames).
    if (!is_pure_subadmin_dataset && options.historicalBordersData)
      visible_label_cities = syncLabelsWithLiveBorders(visible_label_cities, options.historicalBordersData)

    //Prefixed National Labels mode: prefix capitals with abbreviated country name (e.g. `(Ghana) Koumbi Saleh`, `(Pr.) Berlin`)
    //and deduplicate city-states cleanly (e.g. `(Pate)`, not `(Pate) Pate`). Copy-on-write to preserve array identity when unchanged.
    if (isPrefixedNationalLabelsActive(options.historicalBordersConfig)) {
      let any_prefixed = false
      let prefixed_out: any[] | null = null
      for (let i = 0; i < visible_label_cities.length; i++) {
        let lbl = visible_label_cities[i]
        let next_lbl = lbl
        if (lbl && lbl.isCapital) {
          let polity_name = String(lbl.capital_state_name || lbl.capitalOf || '').trim()
          if (polity_name) {
            let formatted_text = formatPrefixedCapitalNationalLabel(polity_name, lbl.shortName, [
              lbl.name,
              lbl.other_names,
              lbl.historical_names,
            ])
            if (formatted_text !== lbl.shortName)
              next_lbl = { ...lbl, shortName: formatted_text }
          }
        }
        if (next_lbl !== lbl) {
          if (!any_prefixed) {
            any_prefixed = true
            prefixed_out = visible_label_cities.slice(0, i)
          }
          prefixed_out!.push(next_lbl)
        } else if (any_prefixed) {
          prefixed_out!.push(lbl)
        }
      }
      if (any_prefixed && prefixed_out)
        visible_label_cities = prefixed_out
    }

    //Preserve array identity across sub-annual border updates when no capital colour, status, or label text changed
    let prev_out = prev_reconciled_output_ref.current
    if (
      prev_out &&
      prev_reconciled_input_ref.current === options.stadesterLabels &&
      prev_out.length === visible_label_cities.length
    ) {
      let identical = true
      for (let i = 0; i < visible_label_cities.length; i++) {
        let a = visible_label_cities[i]
        let b = prev_out[i]
        if (a === b)
          continue
        if (
          !a ||
          !b ||
          a.key !== b.key ||
          a.shortName !== b.shortName ||
          Boolean(a.isCapital) !== Boolean(b.isCapital) ||
          a.capitalColor !== b.capitalColor ||
          a.capitalStateId !== b.capitalStateId ||
          a.capitalOf !== b.capitalOf
        ) {
          identical = false
          break
        }
      }
      if (identical)
        return prev_out
    }
    prev_reconciled_input_ref.current = options.stadesterLabels
    prev_reconciled_output_ref.current = visible_label_cities

    return visible_label_cities
  }, [
    is_cities_enabled,
    is_labels_visible,
    is_pure_subadmin_dataset,
    is_reconciled_in_worker,
    options.historicalBordersConfig?.enabled,
    options.historicalBordersConfig?.overlaysEnabled,
    options.historicalBordersConfig?.prefixedNationalLabels,
    options.historicalBordersConfig?.showNationalLabels,
    options.historicalBordersData,
    options.stadesterLabels,
    projection,
    border_lookup,
    authoritative_capitals_by_city,
    reconciled_capital_patch_map,
  ])

  let prev_screenspace_labels_ref = useRef<any[] | null>(null)
  let enable_label_collision = options.stadesterConfig?.labelCollision !== false
  let label_font_size = options.stadesterConfig?.labelFontSize ?? 1.0
  let label_padding = options.stadesterConfig?.labelPadding !== false
  let viewport_h = Number(options.viewport?.height) || 800
  let viewport_w = Number(options.viewport?.width) || 1280

  let is_show_national_labels = isNationalLabelsActive(options.historicalBordersConfig)
  let use_prefixed_national_labels = Boolean(
    is_show_national_labels &&
    options.historicalBordersConfig?.prefixedNationalLabels &&
    is_cities_enabled &&
    is_labels_visible
  )

  let is_playing_active = Boolean(options.isPlaying)
  let last_label_placement_ver_ref = useRef<number>(LABEL_PLACEMENT_VERSION)
  let prev_hysteresis_year_ref = useRef<number | null>(null)
  let prev_top10_labels_ref = useRef<any[] | null>(null)
  let cur_hysteresis_yr = options.timelineYear ?? 1950
  if (
    last_label_placement_ver_ref.current !== LABEL_PLACEMENT_VERSION ||
    (
      prev_hysteresis_year_ref.current !== null &&
      (cur_hysteresis_yr < prev_hysteresis_year_ref.current || (cur_hysteresis_yr - prev_hysteresis_year_ref.current) > 500)
    )
  ) {
    last_label_placement_ver_ref.current = LABEL_PLACEMENT_VERSION
    prev_top10_labels_ref.current = null
    prev_screenspace_labels_ref.current = null
  }
  prev_hysteresis_year_ref.current = cur_hysteresis_yr

  //Pre-pass for Top-50 settlements and Tier-1 national capitals when standalone national labels are enabled:
  //guarantees Top-50 megacities and national capitals (e.g. Berlin, Roma, Lisboa, Washington, Bern, Bruxelles)
  //stay anchored to their markers while standalone `(Polity)` badges step cleanly into open national territory.
  let top10_prepass_boxes = useMemo<ScreenspaceOccupiedBox[]>(() => {
    if (
      !is_show_national_labels ||
      use_prefixed_national_labels ||
      !reconciled_stadester_labels ||
      reconciled_stadester_labels.length === 0
    ) {
      prev_top10_labels_ref.current = null
      return []
    }
    let priority_only: any[] = []
    for (let i = 0; i < reconciled_stadester_labels.length; i++) {
      let lbl = reconciled_stadester_labels[i]
      if (lbl && (lbl.isTop10 || (lbl.isCapital && (lbl.labelTier === undefined || lbl.labelTier >= 3))))
        priority_only.push(lbl)
    }
    if (priority_only.length === 0) {
      prev_top10_labels_ref.current = null
      return []
    }
    let boxes: ScreenspaceOccupiedBox[] = []
    let kept = filterStadesterLabelsInScreenspace(
      priority_only,
      projection,
      options.viewState,
      viewport_w,
      viewport_h,
      {
        enableCollision: enable_label_collision,
        excludedScreenBoxes: options.overlayGraphRects,
        fontReady: Boolean(options.fontReady),
        isPlaying: is_playing_active,
        labelFontSize: label_font_size,
        labelPadding: label_padding,
        nationalLabelBoxes: undefined,
        outOccupiedBoxes: boxes,
        previousOutput: prev_top10_labels_ref.current,
        year: cur_hysteresis_yr,
      }
    )
    prev_top10_labels_ref.current = kept
    //Pad reserved boxes by 1 px X / 2 px Y so national badges (LABEL_COLLISION_PAD_Y = 1,5) strictly clear NAT_LABEL_PAD_Y = 3
    for (let i = 0; i < boxes.length; i++) {
      boxes[i].x1 -= 1
      boxes[i].x2 += 1
      boxes[i].y1 -= 2
      boxes[i].y2 += 2
    }
    return boxes
  }, [
    enable_label_collision,
    is_playing_active,
    is_show_national_labels,
    label_font_size,
    label_padding,
    options.fontReady,
    options.fontVersion,
    options.overlayGraphRects,
    options.viewState,
    projection,
    reconciled_stadester_labels,
    use_prefixed_national_labels,
    viewport_h,
    viewport_w,
    cur_hysteresis_yr,
  ])

  let areOccupiedBoxesEqual = (
    arg0_a: ScreenspaceOccupiedBox[] | null,
    arg1_b: ScreenspaceOccupiedBox[] | null
  ): boolean => {
    if (arg0_a === arg1_b)
      return true
    if (!arg0_a || !arg1_b || arg0_a.length !== arg1_b.length)
      return false
    for (let i = 0; i < arg0_a.length; i++) {
      let a = arg0_a[i]
      let b = arg1_b[i]
      if (
        a.x1 !== b.x1 ||
        a.y1 !== b.y1 ||
        a.x2 !== b.x2 ||
        a.y2 !== b.y2 ||
        a.cx !== b.cx ||
        a.cy !== b.cy ||
        a.polityName !== b.polityName ||
        a.stateId !== b.stateId
      ) {
        return false
      }
    }
    return true
  }

  let prev_prefixed_nat_boxes_ref = useRef<ScreenspaceOccupiedBox[]>([])
  let prev_stadester_boxes_ref = useRef<ScreenspaceOccupiedBox[]>([])
  let prev_standalone_nat_boxes_ref = useRef<ScreenspaceOccupiedBox[]>([])

  //Standalone Atlas National Labels layer computed after Top-10 reservation and before non-Top-10 settlements
  let nat_cap_color_mode = options.stadesterConfig?.capitalColorMode
  let nat_cap_const_color = options.stadesterConfig?.capitalConstantColor
  let nat_label_bg_color = options.stadesterConfig?.labelBackgroundColor
  let nat_label_font_size = options.stadesterConfig?.labelFontSize
  let nat_label_halo = options.stadesterConfig?.labelHalo
  let nat_label_opacity = options.stadesterConfig?.labelOpacity
  let standalone_national_labels_result = useMemo<{ layers: any[]; occupiedBoxes: ScreenspaceOccupiedBox[] }>(() => {
    if (!is_show_national_labels || use_prefixed_national_labels || !options.historicalBordersData) {
      if (prev_standalone_nat_boxes_ref.current.length > 0)
        prev_standalone_nat_boxes_ref.current = []
      return { layers: [], occupiedBoxes: prev_standalone_nat_boxes_ref.current }
    }
    let nat_occupied_boxes: ScreenspaceOccupiedBox[] = []
    let nat_excluded_boxes: ScreenspaceOccupiedBox[] | undefined = options.overlayGraphRects
    if (top10_prepass_boxes.length > 0) {
      nat_excluded_boxes = options.overlayGraphRects
        ? [...options.overlayGraphRects, ...top10_prepass_boxes]
        : top10_prepass_boxes
    }
    let nat_style_cfg = {
      capitalColorMode: nat_cap_color_mode,
      capitalConstantColor: nat_cap_const_color,
      labelBackgroundColor: nat_label_bg_color,
      labelFontSize: nat_label_font_size,
      labelHalo: nat_label_halo,
      labelOpacity: nat_label_opacity,
    } as StadesterConfig
    let nat_layers = buildNationalLabelsLayers({
      bordersData: options.historicalBordersData,
      excludedScreenBoxes: nat_excluded_boxes,
      fontReady: Boolean(options.fontReady),
      isLightMode: Boolean(options.lightMode),
      outOccupiedBoxes: nat_occupied_boxes,
      projection,
      stadesterConfig: nat_style_cfg,
      viewState: options.viewState,
      viewport: { height: viewport_h, width: viewport_w },
    })
    let stable_boxes = areOccupiedBoxesEqual(nat_occupied_boxes, prev_standalone_nat_boxes_ref.current)
      ? prev_standalone_nat_boxes_ref.current
      : nat_occupied_boxes
    prev_standalone_nat_boxes_ref.current = stable_boxes
    return { layers: nat_layers, occupiedBoxes: stable_boxes }
  }, [
    is_show_national_labels,
    nat_cap_color_mode,
    nat_cap_const_color,
    nat_label_bg_color,
    nat_label_font_size,
    nat_label_halo,
    nat_label_opacity,
    options.fontReady,
    options.fontVersion,
    options.historicalBordersData,
    options.lightMode,
    options.overlayGraphRects,
    options.viewState,
    projection,
    top10_prepass_boxes,
    use_prefixed_national_labels,
    viewport_h,
    viewport_w,
  ])

  //City labels run AFTER standalone national labels (avoiding national label hitboxes & deduplicating city-states)
  let screenspace_stadester_result = useMemo<{ labels: any[]; occupiedBoxes: ScreenspaceOccupiedBox[] }>(() => {
    if (!reconciled_stadester_labels || reconciled_stadester_labels.length === 0) {
      prev_screenspace_labels_ref.current = reconciled_stadester_labels
      return { labels: reconciled_stadester_labels, occupiedBoxes: [] }
    }
    let occupied_boxes: ScreenspaceOccupiedBox[] = []
    let filtered = filterStadesterLabelsInScreenspace(
      reconciled_stadester_labels,
      projection,
      options.viewState,
      viewport_w,
      viewport_h,
      {
        enableCollision: enable_label_collision,
        excludedScreenBoxes: options.overlayGraphRects,
        fontReady: Boolean(options.fontReady),
        isPlaying: is_playing_active,
        labelFontSize: label_font_size,
        labelPadding: label_padding,
        nationalLabelBoxes: use_prefixed_national_labels ? undefined : standalone_national_labels_result.occupiedBoxes,
        outOccupiedBoxes: occupied_boxes,
        previousOutput: prev_screenspace_labels_ref.current,
        year: cur_hysteresis_yr,
      }
    )
    prev_screenspace_labels_ref.current = filtered
    let stable_boxes = areOccupiedBoxesEqual(occupied_boxes, prev_stadester_boxes_ref.current)
      ? prev_stadester_boxes_ref.current
      : occupied_boxes
    prev_stadester_boxes_ref.current = stable_boxes
    return { labels: filtered, occupiedBoxes: stable_boxes }
  }, [
    enable_label_collision,
    is_playing_active,
    label_font_size,
    label_padding,
    options.fontReady,
    options.fontVersion,
    options.overlayGraphRects,
    options.viewState,
    projection,
    reconciled_stadester_labels,
    standalone_national_labels_result.occupiedBoxes,
    use_prefixed_national_labels,
    viewport_h,
    viewport_w,
    cur_hysteresis_yr,
  ])
  let screenspace_stadester_labels = screenspace_stadester_result.labels
  let stadester_occupied_boxes = screenspace_stadester_result.occupiedBoxes

  //Prefixed-mode fallback national labels for acapital polities (or unplaced capitals) and detached exclaves
  let prefixed_national_labels_result = useMemo<{ layers: any[]; occupiedBoxes: ScreenspaceOccupiedBox[] }>(() => {
    if (!use_prefixed_national_labels || !options.historicalBordersData)
      return { layers: [], occupiedBoxes: [] }
    let skip_sids = new Set<string>()
    let skip_names = new Set<string>()
    let pre_seeded_anchors = new Map<string, [number, number]>()
    if (screenspace_stadester_labels) {
      for (let i = 0; i < screenspace_stadester_labels.length; i++) {
        let lbl = screenspace_stadester_labels[i]
        if (!lbl || !lbl.isCapital)
          continue
        let sid = lbl.capitalStateId ?? lbl.capital_state_id
        let pname = String(lbl.capital_state_name || lbl.capitalOf || '').trim().toLowerCase()
        let rc = Array.isArray(lbl.rawCoords) && lbl.rawCoords.length >= 2
          ? [lbl.rawCoords[0], lbl.rawCoords[1]] as [number, number]
          : (Array.isArray(lbl.position) ? [lbl.position[0], lbl.position[1]] as [number, number] : null)
        if (sid !== undefined && sid !== null)
          skip_sids.add(String(sid))
        if (pname) {
          skip_names.add(pname)
          if (rc)
            pre_seeded_anchors.set(pname, rc)
        }
      }
    }
    let combined_excluded: ScreenspaceOccupiedBox[] = []
    if (options.overlayGraphRects) {
      for (let i = 0; i < options.overlayGraphRects.length; i++)
        combined_excluded.push(options.overlayGraphRects[i])
    }
    for (let i = 0; i < stadester_occupied_boxes.length; i++)
      combined_excluded.push(stadester_occupied_boxes[i])
    let nat_occupied_boxes: ScreenspaceOccupiedBox[] = []
    let nat_style_cfg = {
      capitalColorMode: nat_cap_color_mode,
      capitalConstantColor: nat_cap_const_color,
      labelBackgroundColor: nat_label_bg_color,
      labelFontSize: nat_label_font_size,
      labelHalo: nat_label_halo,
      labelOpacity: nat_label_opacity,
    } as StadesterConfig
    let nat_layers = buildNationalLabelsLayers({
      bordersData: options.historicalBordersData,
      excludedScreenBoxes: combined_excluded,
      fontReady: Boolean(options.fontReady),
      isLightMode: Boolean(options.lightMode),
      outOccupiedBoxes: nat_occupied_boxes,
      preSeededPolityAnchors: pre_seeded_anchors,
      projection,
      skipPrimaryPolityNames: skip_names,
      skipPrimaryStateIds: skip_sids,
      stadesterConfig: nat_style_cfg,
      viewState: options.viewState,
      viewport: { height: viewport_h, width: viewport_w },
    })
    let stable_boxes = areOccupiedBoxesEqual(nat_occupied_boxes, prev_prefixed_nat_boxes_ref.current)
      ? prev_prefixed_nat_boxes_ref.current
      : nat_occupied_boxes
    prev_prefixed_nat_boxes_ref.current = stable_boxes
    return { layers: nat_layers, occupiedBoxes: stable_boxes }
  }, [
    nat_cap_color_mode,
    nat_cap_const_color,
    nat_label_bg_color,
    nat_label_font_size,
    nat_label_halo,
    nat_label_opacity,
    options.fontReady,
    options.fontVersion,
    options.historicalBordersData,
    options.lightMode,
    options.overlayGraphRects,
    options.viewState,
    projection,
    screenspace_stadester_labels,
    stadester_occupied_boxes,
    use_prefixed_national_labels,
    viewport_h,
    viewport_w,
  ])

  let computed_national_labels_layers = use_prefixed_national_labels
    ? prefixed_national_labels_result.layers
    : standalone_national_labels_result.layers
  let national_label_occupied_boxes = use_prefixed_national_labels
    ? prefixed_national_labels_result.occupiedBoxes
    : standalone_national_labels_result.occupiedBoxes

  //Nelson Native Names Layer (italic Karla, uniform map-consistent halo styling, landward-oriented, non-occluding against Overlay Graphs & Settlement/National Labels)
  //Quantise to integer calendar year so sub-annual 60 FPS playback does not rerun placement & atlas packing every animation frame
  let raw_nn_year = options.timelineYear ?? 1950
  let native_names_year = raw_nn_year < 0 ? Math.floor(raw_nn_year) : Math.max(1, Math.floor(raw_nn_year))
  let computed_native_names_layers = useMemo(() => {
    if (!isNativeNamesActive(options.historicalBordersConfig) || !options.nativeNamesPayload)
      return []
    let label_excluded: ScreenspaceOccupiedBox[] = []
    for (let i = 0; i < stadester_occupied_boxes.length; i++)
      label_excluded.push(stadester_occupied_boxes[i])
    for (let i = 0; i < national_label_occupied_boxes.length; i++)
      label_excluded.push(national_label_occupied_boxes[i])
    return buildNativeNamesLayers({
      activeRasterEntries: options.activeRasterEntries,
      excludedScreenBoxes: options.overlayGraphRects,
      fontReady: Boolean(options.fontReady),
      labelExcludedBoxes: label_excluded,
      labelHaloColor: nat_label_bg_color,
      landGeoJson: options.landGeoJson,
      layerZOrder: options.layerZOrder,
      payload: options.nativeNamesPayload,
      projection,
      timelineYear: native_names_year,
      viewState: options.viewState,
      viewport: { height: viewport_h, width: viewport_w },
    })
  }, [
    nat_label_bg_color,
    national_label_occupied_boxes,
    native_names_year,
    options.activeRasterEntries,
    options.fontReady,
    options.fontVersion,
    options.historicalBordersConfig?.overlaysEnabled,
    options.historicalBordersConfig?.showNativeNames,
    options.landGeoJson,
    options.layerZOrder,
    options.nativeNamesPayload,
    options.overlayGraphRects,
    options.viewState,
    projection,
    stadester_occupied_boxes,
    viewport_h,
    viewport_w,
  ])

  let is_cartesian_proj = projection === 'Equirectangular' || projection === 'EqualEarth'
  let is_drawing_active = Boolean(options.isDrawing)
  let stadester_city_layers = useMemo(() => {
    return buildStadesterCityLayers({
      acapital_state_ids: border_lookup.acapital_state_ids,
      active_capitals_by_key: border_lookup.active_capitals_by_key,
      active_capitals_by_name: border_lookup.active_capitals_by_name,
      active_capitals_list: border_lookup.active_capitals_list,
      active_polity_names: border_lookup.active_polity_names,
      active_state_capitals_by_sid: border_lookup.active_state_capitals_by_sid,
      active_state_ids: border_lookup.active_state_ids,
      authoritative_capitals_by_city,
      binary_attributes: options.stadesterBinaryAttributes,
      effective_points,
      font_ready: Boolean(options.fontReady),
      hovered_region: hovered_city_region,
      is_cartesian: is_cartesian_proj,
      is_drawing: is_drawing_active,
      is_mobile,
      is_playing: is_playing_active,
      onHoverCity: options.onHoverCity,
      onSelectCity: options.onSelectCity,
      pick_table: options.stadesterPickTable,
      polity_features: border_lookup.polity_features,
      projection,
      reconciled_labels: screenspace_stadester_labels,
      selectedCityKey: options.selectedCityKey,
      selected_city_point: options.stadesterSelectedCityPoint,
      stadesterConfig: options.stadesterConfig,
      stadesterLabels: options.stadesterLabels,
    })
  }, [
    authoritative_capitals_by_city,
    border_lookup,
    effective_points,
    hovered_city_region,
    is_cartesian_proj,
    is_drawing_active,
    is_mobile,
    is_playing_active,
    options.onHoverCity,
    options.onSelectCity,
    options.fontReady,
    options.fontVersion,
    options.selectedCityKey,
    options.stadesterBinaryAttributes,
    options.stadesterConfig,
    options.stadesterLabels,
    options.stadesterPickTable,
    options.stadesterSelectedCityPoint,
    projection,
    screenspace_stadester_labels,
  ])

  //Resolve Land Surface entry (whether focused primary or stacked beneath/above other mapmodes)
  let ls_active_entry = useMemo(() => {
    let entries = options.activeRasterEntries || []
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].layerId === 'land_surface')
        return entries[i]
    }
    return null
  }, [options.activeRasterEntries])
  let is_rsna_active_top = Boolean(options.rsnaEnabled && options.rsnaConfig && options.rsnaGeometries)
  let is_land_surface_vector_active = Boolean(
    !is_rsna_active_top &&
    (options.activeLayerId === 'land_surface' || ls_active_entry !== null) &&
    options.landSurfaceRenderMode === 'vector' &&
    options.landSurfaceVectorMesh
  )

  //Memoise bare-metal WebGL2 Hollinger Land Surface vector layers independently of basemap/borders/cities so playback never recreates sibling layers
  let hollinger_land_surface_layers = useMemo(() => {
    if (!is_land_surface_vector_active || !options.landSurfaceVectorMesh)
      return null

    let use_entry = ls_active_entry !== null
    let ls_layer = use_entry ? ls_active_entry!.layer : options.activeLayer
    let ls_opacity = use_entry
      ? Math.max(0, Math.min(1, ls_active_entry!.opacity))
      : Math.max(0, Math.min(1, options.opacity))
    let excluded_ids = use_entry
      ? (Array.isArray(ls_active_entry!.excludedCategoryIds) ? ls_active_entry!.excludedCategoryIds : [])
      : (Array.isArray(options.excludedCategoryIds) ? options.excludedCategoryIds : [])
    let excluded_set = new Set<number>(excluded_ids)
    let isolated_ids = use_entry
      ? (Array.isArray(ls_active_entry!.isolatedCategoryIds) ? ls_active_entry!.isolatedCategoryIds : [])
      : (Array.isArray(options.isolatedCategoryIds) ? options.isolatedCategoryIds : [])
    let isolated_set = new Set<number>(isolated_ids)
    let has_iso = isolated_set.size > 0
    let raw_non_land_op = use_entry ? ls_active_entry!.nonLandOpacity : options.nonLandOpacity
    let non_land_op = (raw_non_land_op !== undefined && Number.isFinite(raw_non_land_op))
      ? Math.max(0, Math.min(1, raw_non_land_op))
      : ((ls_layer?.non_land_opacity !== undefined && Number.isFinite(ls_layer.non_land_opacity))
        ? Math.max(0, Math.min(1, ls_layer.non_land_opacity))
        : 1.0)
    let raw_land_op = use_entry ? ls_active_entry!.landOpacity : options.landOpacity
    let land_op = (raw_land_op !== undefined && Number.isFinite(raw_land_op))
      ? Math.max(0, Math.min(1, raw_land_op))
      : 1.0
    let alpha_full = Math.round(ls_opacity*255)
    let ocean_alpha = excluded_set.has(0)
      ? 0
      : ((has_iso && !isolated_set.has(0)) ? Math.round(45*non_land_op) : Math.round(alpha_full*non_land_op))

    let land_alpha = excluded_set.has(1)
      ? 0
      : ((has_iso && !isolated_set.has(1)) ? Math.round(40*land_op) : Math.round(alpha_full*land_op))
    let glacier_alpha = excluded_set.has(-1)
      ? 0
      : ((has_iso && !isolated_set.has(-1)) ? Math.round(40*land_op) : Math.round(alpha_full*land_op))
    let land_stroke_alpha = excluded_set.has(1)
      ? 0
      : ((has_iso && !isolated_set.has(1)) ? Math.round(30*land_op) : Math.round(alpha_full*0.52*land_op))
    let glacier_stroke_alpha = excluded_set.has(-1)
      ? 0
      : ((has_iso && !isolated_set.has(-1)) ? Math.round(30*land_op) : Math.round(alpha_full*0.52*land_op))
    let coord_sys = (projection === 'Equirectangular' || projection === 'EqualEarth')
      ? COORDINATE_SYSTEM.CARTESIAN
      : COORDINATE_SYSTEM.LNGLAT

    return [
      new HollingerLandSurfaceLayer({
        coordinateSystem: coord_sys,
        frameIndex: options.landSurfaceVectorFrameIndex ?? 0,
        glacierFillColor: [255, 255, 225, glacier_alpha],
        glacierStrokeColor: [20, 32, 42, glacier_stroke_alpha],
        id: `hollinger-land-surface-vector-${projection}`,
        landFillColor: [174, 255, 176, land_alpha],
        landStrokeColor: [20, 32, 42, land_stroke_alpha],
        meshData: options.landSurfaceVectorMesh,
        oceanColor: [37, 47, 84, ocean_alpha],
        pickable: false,
        projection,
        visible: ls_opacity > 0.001,
      }),
    ]
  }, [
    is_land_surface_vector_active,
    ls_active_entry,
    options.activeLayer,
    options.excludedCategoryIds,
    options.isolatedCategoryIds,
    options.landOpacity,
    options.landSurfaceVectorFrameIndex,
    options.landSurfaceVectorMesh,
    options.nonLandOpacity,
    options.opacity,
    projection,
  ])

  let split_border_strokes = isBorderStrokesAboveSettlementsActive(options.historicalBordersConfig)

  //Memoise static base Historical Borders / Unified Subadmin layers independently of hover, cursor, timeline ticks, or Stadestér updates
  let historical_borders_base_layers = useMemo(() => {
    let base_opts = {
      config: options.historicalBordersConfig,
      historicalBordersData: options.historicalBordersData,
      isDrawing: Boolean(options.isDrawing),
      onHoverHistoricalFeature: options.onHoverHistoricalFeature,
      onSelectHistoricalFeature: options.onSelectHistoricalFeature,
      projection,
      timelineYear: options.historicalBordersData?.year ?? 1950,
    }
    return split_border_strokes
      ? createHistoricalBordersFillLayers(base_opts)
      : createHistoricalBordersBaseLayers(base_opts)
  }, [
    options.historicalBordersConfig,
    options.historicalBordersData,
    options.isDrawing,
    options.onHoverHistoricalFeature,
    options.onSelectHistoricalFeature,
    projection,
    split_border_strokes,
  ])

  let historical_borders_stroke_layers = useMemo(() => {
    if (!split_border_strokes)
      return null
    return createHistoricalBordersStrokeLayers({
      config: options.historicalBordersConfig,
      historicalBordersData: options.historicalBordersData,
      isDrawing: Boolean(options.isDrawing),
      onHoverHistoricalFeature: options.onHoverHistoricalFeature,
      onSelectHistoricalFeature: options.onSelectHistoricalFeature,
      projection,
      timelineYear: options.historicalBordersData?.year ?? 1950,
    })
  }, [
    options.historicalBordersConfig,
    options.historicalBordersData,
    options.isDrawing,
    options.onHoverHistoricalFeature,
    options.onSelectHistoricalFeature,
    projection,
    split_border_strokes,
  ])

  //Memoise lightweight hover/selection border overlay independently of base GPU geometry buffers
  let historical_borders_overlay_layers = useMemo(() => {
    let hf = options.hoveredHistoricalFeature
    if (!hf)
      return null
    let sel_list: any[] = []
    if (options.selectedCountries && options.selectedCountries.length > 0)
      sel_list = options.selectedCountries
    else if (options.selectedCountry)
      sel_list = [options.selectedCountry]
    else if (options.selectedHistoricalFeature)
      sel_list = [options.selectedHistoricalFeature]

    let hf_id = (hf.id !== undefined && hf.id !== null)
      ? String(hf.id).replace(/^naissance_/, '')
      : (hf.properties?.id !== undefined && hf.properties?.id !== null ? String(hf.properties.id).replace(/^naissance_/, '') : '')
    let is_hovered_selected = sel_list.some((arg0_c: any) => {
      if (arg0_c === hf)
        return true
      let c_id = (arg0_c?.id !== undefined && arg0_c?.id !== null)
        ? String(arg0_c.id).replace(/^naissance_/, '')
        : (arg0_c?.properties?.id !== undefined && arg0_c?.properties?.id !== null ? String(arg0_c.properties.id).replace(/^naissance_/, '') : '')
      if (c_id && hf_id && c_id === hf_id)
        return true
      if (hf.properties?.name && arg0_c?.properties?.name && arg0_c.properties.name === hf.properties.name)
        return true
      return false
    })
    if (is_hovered_selected)
      return null

    return createHistoricalBordersOverlayLayers({
      config: options.historicalBordersConfig,
      historicalBordersData: options.historicalBordersData,
      hoveredHistoricalId: hf.id || hf.properties?.id,
      isDrawing: Boolean(options.isDrawing),
      projection,
      selectedHistoricalId: null,
      timelineYear: options.historicalBordersData?.year ?? 1950,
    })
  }, [
    options.historicalBordersConfig,
    options.historicalBordersData,
    options.hoveredHistoricalFeature,
    options.isDrawing,
    options.selectedCountries,
    options.selectedCountry,
    options.selectedHistoricalFeature,
    projection,
  ])

  //Memoise all non-Stadestér layers independently so high-frequency Stadestér or Hollinger timeline updates never recreate basemap/raster/border layer instances
  let has_active_custom_vector = Boolean(
    options.customVectorVisible !== false &&
    options.customVectorFeatures &&
    options.customVectorFeatures.length > 0
  )
  let non_stadester_timeline_year = has_active_custom_vector
    ? options.timelineYear
    : 0

  let static_layer_buckets = useMemo(() => {
    //Declare local instance variables
    let basemap = options.basemap
    let circle_overlay_config = options.circleOverlayConfig
    let circle_pixel_data = options.circlePixelData
    let countries_mode = options.countriesMode
    let cursor_lng_lat = options.cursorLngLat
    let custom_vector_dataset_id = options.customVectorDatasetId
    let custom_vector_features = options.customVectorFeatures
    let custom_vector_visible = options.customVectorVisible !== false
    let dragged_vertex_index = options.draggedVertexIndex ?? null
    let draw_points = options.drawPoints || []
    let drawn_polygon_feature = options.drawnPolygonFeature
    let effective_selected_array: CountryFeature[] = []
    let elevation_spikes_data = options.elevationSpikesData
    let equal_earth_land_geo_json = options.equalEarthLandGeoJson
    let graticule_paths = options.graticulePaths
    let heightmap_config = options.heightmapConfig
    let hovered_country = options.hoveredCountry
    let hovered_vertex_index = options.hoveredVertexIndex ?? null
    let invert_palette = options.invertPalette
    let is_cartesian: boolean
    let is_drawing = Boolean(options.isDrawing)
    let is_editing_shape = Boolean(options.isEditingShape)
    let land_data: any
    let land_geo_json = options.landGeoJson
    let layers_array: any[] = []
    let max_val = options.maxVal
    let min_val = options.minVal
    let opacity = options.opacity
    let palette = options.palette
    let projection = options.projection
    let raster = options.raster
    let raster_bounds = options.rasterBounds
    let rendered_canvas = options.renderedCanvas
    let selected_countries = options.selectedCountries
    let selected_country = options.selectedCountry
    let show_graticule = options.showGraticule

    is_cartesian = (projection === 'Equirectangular' || projection === 'EqualEarth')

    if (selected_countries && selected_countries.length > 0) {
      effective_selected_array = [...selected_countries]
      if (options.selectedHistoricalFeature) {
        let hist_feat = options.selectedHistoricalFeature as unknown as CountryFeature
        let hist_id = (hist_feat.id !== undefined && hist_feat.id !== null)
          ? String(hist_feat.id).replace(/^naissance_/, '')
          : (hist_feat.properties?.id !== undefined && hist_feat.properties?.id !== null ? String(hist_feat.properties.id).replace(/^naissance_/, '') : '')
        let hist_name = hist_feat.properties?.name

        let already_in = effective_selected_array.some((arg0_c: any) => {
          if (arg0_c === hist_feat)
            return true
          let c_id = (arg0_c.id !== undefined && arg0_c.id !== null)
            ? String(arg0_c.id).replace(/^naissance_/, '')
            : (arg0_c.properties?.id !== undefined && arg0_c.properties?.id !== null ? String(arg0_c.properties.id).replace(/^naissance_/, '') : '')
          if (c_id && hist_id && c_id === hist_id)
            return true
          if (hist_name && arg0_c.properties?.name && arg0_c.properties.name === hist_name)
            return true
          return false
        })
        if (!already_in)
          effective_selected_array.push(hist_feat)
      }
    } else if (selected_country) {
      effective_selected_array = [selected_country]
    } else if (options.selectedHistoricalFeature) {
      effective_selected_array = [options.selectedHistoricalFeature as unknown as CountryFeature]
    }

    let basemap_layers: any[] = []
    let circle_sizing_layers: any[] = []
    let custom_vector_layers: any[] = []
    let drawing_layers: any[] = []
    let graticule_layers: any[] = []
    let highlight_layers_out: any[] = []
    let rasters_by_id = new Map<string, any[]>()
    let rsna_layers_out: any[] = []
    let spike_map_layers: any[] = []

    layers_array = basemap_layers

    //1. Basemap Layer
    if (basemap === 'none' || projection === 'EqualEarth') {
      if (projection !== 'EqualEarth') {
        layers_array.push(
          new PolygonLayer({
            id: `ocean-base-${projection}`,
            data: [
              {
                polygon: [
                  [-180, -90],
                  [180, -90],
                  [180, 90],
                  [-180, 90],
                  [-180, -90],
                ],
              },
            ],
            coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
            _imageCoordinateSystem: (projection === 'Globe') ? 'lnglat' : undefined,
            extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_CULL_EXTENSIONS : EMPTY_LAYER_EXTENSIONS,
            filled: true,
            getPolygon: (d: any) => d.polygon,
            getFillColor: [14, 18, 26, 255],
            stroked: false,
            parameters: { depthTest: false },
            _subLayerProps: (projection === 'Globe')
              ? {
                  'polygons-fill': {
                    tessellationResolution: 5,
                    type: SafeSolidPolygonLayer as any,
                  },
                }
              : undefined,
          })
        )
      }

      land_data = (projection === 'EqualEarth') ? equal_earth_land_geo_json : land_geo_json
      if (land_data && !(is_land_surface_vector_active && projection === 'EqualEarth')) {
        layers_array.push(
          new GeoJsonLayer({
            id: `ne-land-${projection}`,
            data: land_data,
            coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
            filled: true,
            getFillColor: [32, 36, 46, 255],
            stroked: true,
            getLineColor: [55, 62, 78, 255],
            getLineWidth: 1,
            lineCapRounded: true,
            lineJointRounded: true,
            lineWidthUnits: 'pixels',
            parameters: { depthTest: false },
            extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_CULL_EXTENSIONS : EMPTY_LAYER_EXTENSIONS,
          })
        )
      }
    } else {
      if (projection === 'Mercator') {
        layers_array.push(
          new TileLayer({
            id: `esri-basemap-mercator-${basemap}`,
            data: esri_basemap_urls_obj[basemap],
            maxCacheSize: 160,
            maxRequests: 24,
            maxZoom: 18,
            minZoom: 0,
            onViewportLoad: (arg0_tiles?: any[]) => {
              if (Array.isArray(arg0_tiles) && arg0_tiles.length > 0)
                markBasemapViewportLoaded(`Mercator:${basemap}`)
            },
            refinementStrategy: 'no-overlap',
            tileSize: 256,
            renderSubLayers: (props: any) => {
              let local_bounding_box = props.tile.boundingBox
              return new BitmapLayer(props, {
                data: undefined,
                image: props.data,
                bounds: [
                  local_bounding_box[0][0],
                  local_bounding_box[0][1],
                  local_bounding_box[1][0],
                  local_bounding_box[1][1],
                ],
              })
            },
          })
        )
      } else if (projection === 'Globe') {
        layers_array.push(
          new TileLayer({
            id: `esri-basemap-globe-${basemap}`,
            data: esri_basemap_urls_obj[basemap],
            maxCacheSize: 256,
            maxRequests: 24,
            maxZoom: 18,
            minZoom: 0,
            onViewportLoad: (arg0_tiles?: any[]) => {
              if (Array.isArray(arg0_tiles) && arg0_tiles.length > 0)
                markBasemapViewportLoaded(`Globe:${basemap}`)
            },
            refinementStrategy: 'no-overlap',
            tileSize: 256,
            renderSubLayers: (props: any) => {
              let local_bounding_box = props.tile.boundingBox
              return new BitmapLayer(props, {
                data: undefined,
                image: props.data,
                bounds: [
                  local_bounding_box[0][0],
                  local_bounding_box[0][1],
                  local_bounding_box[1][0],
                  local_bounding_box[1][1],
                ],
                _imageCoordinateSystem: 'cartesian',
              })
            },
          })
        )
      } else if (projection === 'Equirectangular') {
        layers_array.push(
          new TileLayer({
            id: `esri-basemap-equirectangular-${basemap}`,
            data: esri_basemap_urls_obj[basemap],
            TilesetClass: EquirectangularTileset2D,
            maxCacheSize: 160,
            maxRequests: 24,
            maxZoom: 18,
            minZoom: 0,
            onViewportLoad: (arg0_tiles?: any[]) => {
              if (Array.isArray(arg0_tiles) && arg0_tiles.length > 0)
                markBasemapViewportLoaded(`Equirectangular:${basemap}`)
            },
            refinementStrategy: 'no-overlap',
            tileSize: 256,
            renderSubLayers: (props: any) => {
              let local_bbox = props.tile.bbox
              if (!local_bbox)
                return null
              return new WarpedTileBitmapLayer(props, {
                data: undefined,
                image: props.data,
                bounds: [local_bbox.west, local_bbox.south, local_bbox.east, local_bbox.north],
              })
            },
          })
        )
      }
    }

    //2. Graticule Lines Layer
    layers_array = graticule_layers
    if (show_graticule) {
      layers_array.push(
        new PathLayer({
          id: `graticule-layer-${projection}`,
          data: graticule_paths,
          extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_CULL_EXTENSIONS : EMPTY_LAYER_EXTENSIONS,
          getPath: (d: any) => d.path,
          getColor: [255, 255, 255, 38],
          coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
          widthUnits: 'pixels',
          widthMinPixels: 1,
          widthMaxPixels: 1,
          getWidth: 1,
          pickable: false,
        })
      )
    }

    //3. GeoPNG Raster Layer(s) (or Land Surface Vector / rSNA Vector Explorer mode)
    let is_rsna_active = Boolean(options.rsnaEnabled && options.rsnaConfig && options.rsnaGeometries)
    let flat_raster_blend_params: any = {
      blend: true,
      blendAlphaDstFactor: 'one-minus-src-alpha',
      blendAlphaOperation: 'add',
      blendAlphaSrcFactor: 'one',
      blendColorDstFactor: 'one-minus-src-alpha',
      blendColorOperation: 'add',
      blendColorSrcFactor: 'src-alpha',
      depthMask: false,
      depthTest: false,
    }
    let heightmap_raster_params: any = {
      depthTest: true,
      polygonOffset: [-2, -2],
    }
    let active_raster_entries = options.activeRasterEntries || []

    if (is_rsna_active) {
      //Rendered via rsna bucket
    } else if (rendered_canvas) {
      let cpu_id = options.activeLayerId || 'manual_raster'
      rasters_by_id.set(cpu_id, [
        new TesselatedBitmapLayer({
          id: `geopng-raster-cpu-${projection}`,
          bounds: raster_bounds,
          extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_CULL_EXTENSIONS : EMPTY_LAYER_EXTENSIONS,
          image: rendered_canvas,
          opacity: opacity,
          pickable: !is_drawing,
          coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
          _imageCoordinateSystem: (projection === 'Globe') ? 'lnglat' : undefined,
          projection,
          heightmapEnabled: heightmap_config.enabled,
          elevationScale: heightmap_config.elevationScale,
          rasterData: heightmap_config.enabled ? raster?.data : null,
          rasterWidth: raster?.width,
          rasterHeight: raster?.height,
          minVal: min_val,
          maxVal: max_val,
          parameters: heightmap_config.enabled ? heightmap_raster_params : flat_raster_blend_params,
          textureParameters: {
            minFilter: 'nearest',
            magFilter: 'nearest',
            mipmapFilter: 'nearest',
          },
        }),
      ])
    } else if (active_raster_entries.length > 0) {
      let c_stats = options.countryStats
      for (let r_idx = 0; r_idx < active_raster_entries.length; r_idx++) {
        let entry = active_raster_entries[r_idx]
        if (entry.layerId === 'land_surface' && is_land_surface_vector_active)
          continue
        let is_primary = entry.layerId === options.activeLayerId
        let fast_ov = (is_primary && active_raster_entries.length === 1)
          ? getActiveFastGpuOverride(options.activeLayerId, entry.raster, projection, is_playing_active)
          : null
        let eff_raster = fast_ov ? fast_ov.raster : entry.raster
        let has_gpu_raster = Boolean(eff_raster && eff_raster.width > 0 && eff_raster.height > 0)
        let is_country_isolated = Boolean(
          is_primary &&
          !fast_ov &&
          has_gpu_raster &&
          countries_mode &&
          effective_selected_array.length > 0 &&
          c_stats &&
          c_stats.validCount > 0 &&
          Number.isFinite(c_stats.min) &&
          Number.isFinite(c_stats.max)
        )
        let gpu_min = fast_ov ? fast_ov.minVal : entry.minVal
        let gpu_max = fast_ov ? fast_ov.maxVal : entry.maxVal
        let eff_midpoint = fast_ov
          ? fast_ov.midpoint
          : (entry.midpoint !== null && entry.midpoint !== undefined ? entry.midpoint : undefined)
        if (is_country_isolated) {
          gpu_min = c_stats!.min
          gpu_max = c_stats!.max
          if (eff_midpoint === 0) {
            let abs_m = Math.max(Math.abs(gpu_min), Math.abs(gpu_max)) || 1
            gpu_min = -abs_m
            gpu_max = abs_m
          }
        }
        let layer_id_str = (active_raster_entries.length === 1 && is_primary)
          ? `geopng-raster-${projection}`
          : `geopng-raster-${entry.layerId}-${projection}`

        rasters_by_id.set(entry.layerId, [
          new GpuNumericRasterLayer({
            id: layer_id_str,
            activeCountries: is_country_isolated ? effective_selected_array : null,
            bounds: fast_ov ? fast_ov.bounds : raster_bounds,
            breaks: fast_ov ? fast_ov.breaks : entry.breaks,
            categories: fast_ov ? fast_ov.categories : entry.layer?.legend?.categories,
            clipMax: is_primary ? Boolean(options.clipMax) : false,
            colorPalette: fast_ov ? fast_ov.colorPalette : entry.colorPalette,
            coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
            elevationScale: heightmap_config.elevationScale,
            excludedCategoryIds: fast_ov ? [] : (entry.excludedCategoryIds || []),
            extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_CULL_EXTENSIONS : EMPTY_LAYER_EXTENSIONS,
            gpuSlotId: entry.layerId,
            heightmapEnabled: is_primary && heightmap_config.enabled,
            image: null,
            invertPalette: fast_ov ? fast_ov.invertPalette : Boolean(entry.invertPalette),
            isolatedCategoryIds: fast_ov ? [] : (entry.isolatedCategoryIds || []),
            landMask: fast_ov ? fast_ov.landMask : (entry.landMask ?? null),
            landOpacity: fast_ov
              ? fast_ov.landOpacity
              : Math.max(0, Math.min(1, entry.landOpacity)),
            legendType: fast_ov ? fast_ov.legendType : (entry.layer?.legend?.type || ''),
            logSigma: fast_ov ? fast_ov.logSigma : (entry.logSigma ?? 1.0),
            maxVal: gpu_max,
            midpoint: eff_midpoint,
            minVal: gpu_min,
            nonLandOpacity: fast_ov
              ? fast_ov.nonLandOpacity
              : Math.max(0, Math.min(1, entry.nonLandOpacity)),
            opacity: Math.max(0, Math.min(1, entry.opacity)),
            parameters: (is_primary && heightmap_config.enabled) ? heightmap_raster_params : flat_raster_blend_params,
            pickable: is_primary && has_gpu_raster && !is_drawing,
            projection,
            raster: has_gpu_raster ? eff_raster : null,
            rasterData: (has_gpu_raster && is_primary && heightmap_config.enabled) ? eff_raster!.data : null,
            rasterHeight: has_gpu_raster ? eff_raster!.height : 0,
            rasterWidth: has_gpu_raster ? eff_raster!.width : 0,
            scaleType: (fast_ov ? fast_ov.scaleType : (entry.scaleType || 'pseudo-log')) as any,
            visible: entry.opacity > 0.001,
            _imageCoordinateSystem: (projection === 'Globe') ? 'lnglat' : undefined,
          }),
        ])
      }
    } else if (!is_land_surface_vector_active) {
      let fast_ov = getActiveFastGpuOverride(options.activeLayerId, raster, projection, is_playing_active)
      let eff_raster = fast_ov ? fast_ov.raster : raster
      let has_gpu_raster = Boolean(eff_raster && eff_raster.width > 0 && eff_raster.height > 0)
      let c_stats = options.countryStats
      let is_country_isolated = Boolean(
        !fast_ov &&
        has_gpu_raster &&
        countries_mode &&
        effective_selected_array.length > 0 &&
        c_stats &&
        c_stats.validCount > 0 &&
        Number.isFinite(c_stats.min) &&
        Number.isFinite(c_stats.max)
      )
      let gpu_min = fast_ov ? fast_ov.minVal : min_val
      let gpu_max = fast_ov ? fast_ov.maxVal : max_val
      let eff_midpoint = fast_ov
        ? fast_ov.midpoint
        : (options.midpoint !== null && options.midpoint !== undefined ? options.midpoint : undefined)
      if (is_country_isolated) {
        gpu_min = c_stats!.min
        gpu_max = c_stats!.max
        if (eff_midpoint === 0) {
          let abs_m = Math.max(Math.abs(gpu_min), Math.abs(gpu_max)) || 1
          gpu_min = -abs_m
          gpu_max = abs_m
        }
      }

      //Keep GpuNumericRasterLayer permanently mounted so WebGL2 shader & mesh VAO compile once during idle boot
      let fallback_id = options.activeLayerId || 'default'
      rasters_by_id.set(fallback_id, [
        new GpuNumericRasterLayer({
          id: `geopng-raster-${projection}`,
          activeCountries: is_country_isolated ? effective_selected_array : null,
          bounds: fast_ov ? fast_ov.bounds : raster_bounds,
          breaks: fast_ov ? fast_ov.breaks : options.breaks,
          categories: fast_ov ? fast_ov.categories : options.activeLayer?.legend?.categories,
          clipMax: Boolean(options.clipMax),
          colorPalette: fast_ov ? fast_ov.colorPalette : palette,
          coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
          elevationScale: heightmap_config.elevationScale,
          excludedCategoryIds: fast_ov ? [] : (options.excludedCategoryIds || []),
          extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_CULL_EXTENSIONS : EMPTY_LAYER_EXTENSIONS,
          gpuSlotId: fallback_id,
          heightmapEnabled: heightmap_config.enabled,
          image: null,
          invertPalette: fast_ov ? fast_ov.invertPalette : Boolean(invert_palette),
          isolatedCategoryIds: fast_ov ? [] : (options.isolatedCategoryIds || []),
          landMask: fast_ov ? fast_ov.landMask : (options.landMask ?? null),
          landOpacity: fast_ov
            ? fast_ov.landOpacity
            : ((options.landOpacity !== undefined && Number.isFinite(options.landOpacity))
              ? Math.max(0, Math.min(1, options.landOpacity))
              : 1.0),
          legendType: fast_ov ? fast_ov.legendType : (options.activeLayer?.legend?.type || ''),
          logSigma: fast_ov ? fast_ov.logSigma : (options.logSigma ?? 1.0),
          maxVal: gpu_max,
          midpoint: eff_midpoint,
          minVal: gpu_min,
          nonLandOpacity: fast_ov
            ? fast_ov.nonLandOpacity
            : ((options.nonLandOpacity !== undefined && Number.isFinite(options.nonLandOpacity))
              ? Math.max(0, Math.min(1, options.nonLandOpacity))
              : (options.activeLayer?.non_land_opacity !== undefined ? options.activeLayer.non_land_opacity : 1.0)),
          opacity: opacity,
          parameters: heightmap_config.enabled ? heightmap_raster_params : flat_raster_blend_params,
          pickable: has_gpu_raster && !is_drawing,
          projection,
          raster: has_gpu_raster ? eff_raster : null,
          rasterData: (has_gpu_raster && heightmap_config.enabled) ? eff_raster!.data : null,
          rasterHeight: has_gpu_raster ? eff_raster!.height : 0,
          rasterWidth: has_gpu_raster ? eff_raster!.width : 0,
          scaleType: (fast_ov ? fast_ov.scaleType : (options.scaleType || 'pseudo-log')) as any,
          visible: true,
          _imageCoordinateSystem: (projection === 'Globe') ? 'lnglat' : undefined,
        }),
      ])
    }

    //4. 3D Elevation Spikes
    let elevation_spikes_layer = buildElevationSpikesLayer({
      countries_mode,
      effective_selected_array,
      elevation_spikes_data,
      heightmap_config,
      invert_palette,
      is_cartesian,
      is_drawing,
      palette,
      projection,
    })
    if (elevation_spikes_layer)
      spike_map_layers.push(elevation_spikes_layer)

    //5. High-Value Equal-Area Circle Pixels
    let circle_layers = buildCircleOverlayLayers({
      circle_overlay_config,
      circle_pixel_data,
      is_cartesian,
      is_drawing,
      projection,
    })
    for (let i = 0; i < circle_layers.length; i++)
      circle_sizing_layers.push(circle_layers[i])

    //6b. rSNA Vector Explorer Layer
    if (is_rsna_active && options.rsnaConfig) {
      let rsna_layers = buildRsnaDeckLayers({
        config: options.rsnaConfig,
        geometries: options.rsnaGeometries,
        hoveredTerritoryId: options.hoveredRsnaTerritoryId || null,
        invertPalette: invert_palette,
        isDrawing: is_drawing,
        onHoverTerritory: options.onHoverRsnaTerritory || (() => {}),
        onSelectTerritory: options.onSelectRsnaTerritory,
        opacity: opacity,
        openTerritoryIds: options.rsnaOpenTerritoryIds,
        palette: palette,
        projection: projection,
        slice: options.rsnaSlice || null,
      })
      for (let i = 0; i < rsna_layers.length; i++)
        rsna_layers_out.push(rsna_layers[i])
    }

    //8b. Custom Vector Layer (.naissance / .geojson)
    let custom_vector_layer = buildCustomVectorLayer({
      custom_vector_dataset_id,
      custom_vector_features,
      custom_vector_visible,
      is_cartesian,
      is_drawing,
      onHoverCustomVectorFeature: options.onHoverCustomVectorFeature,
      onSelectCustomVectorFeature: options.onSelectCustomVectorFeature,
      projection,
      timeline_year: options.timelineYear,
    })
    if (custom_vector_layer)
      custom_vector_layers.push(custom_vector_layer)

    //8c. Finalized User-Drawn Measurement Polygon
    let drawn_polygon_layer = buildDrawnPolygonLayer({
      drawn_polygon_feature,
      is_cartesian,
      is_drawing,
      onSelectDrawnPolygon: options.onSelectDrawnPolygon,
      projection,
    })
    if (drawn_polygon_layer)
      highlight_layers_out.push(drawn_polygon_layer)

    //8c-2 / 8c-3. Country Highlights
    let highlight_layers = buildCountryHighlightLayers({
      countries_mode,
      effective_selected_array,
      hovered_country,
      is_cartesian,
      is_drawing,
      projection,
    })
    for (let i = 0; i < highlight_layers.length; i++)
      highlight_layers_out.push(highlight_layers[i])

    //8d. In-Progress Polygon Draw Tool (Vertices, Elastic Path, and Area Fill Preview)
    let draw_tool_layers = buildDrawToolLayers({
      cursor_lng_lat,
      dragged_vertex_index,
      draw_points,
      hovered_vertex_index,
      is_cartesian,
      is_drawing,
      is_editing_shape,
      onFinishDraw: options.onFinishDraw,
      projection,
    })
    for (let i = 0; i < draw_tool_layers.length; i++)
      drawing_layers.push(draw_tool_layers[i])

    //Return statement
    return {
      basemap: basemap_layers,
      circle_sizing: circle_sizing_layers,
      custom_vector: custom_vector_layers,
      drawing: drawing_layers,
      graticule: graticule_layers,
      highlights: highlight_layers_out,
      rasters_by_id,
      rsna: rsna_layers_out,
      spike_map: spike_map_layers,
    }
  }, [
    options.projection,
    options.basemap,
    options.landGeoJson,
    options.equalEarthLandGeoJson,
    options.showGraticule,
    options.graticulePaths,
    options.renderedCanvas,
    options.rasterBounds,
    options.opacity,
    options.heightmapConfig,
    options.elevationSpikesData,
    options.circleOverlayConfig,
    options.circlePixelData,
    options.raster,
    options.palette,
    options.invertPalette,
    options.minVal,
    options.maxVal,
    options.selectedCountry,
    options.selectedCountries,
    options.countriesMode,
    options.hoveredCountry,
    non_stadester_timeline_year,
    options.activeLayer,
    options.activeLayerId,
    options.activeRasterEntries,
    options.breaks,
    options.clipMax,
    options.countryStats,
    options.logSigma,
    options.midpoint,
    options.rasterVersion,
    options.scaleType,
    options.customVectorDatasetId,
    options.customVectorFeatures,
    options.customVectorVisible,
    options.draggedVertexIndex,
    options.drawnPolygonFeature,
    options.drawPoints,
    options.cursorLngLat,
    options.hoveredVertexIndex,
    options.isDrawing,
    options.isEditingShape,
    is_playing_active,
    options.onFinishDraw,
    options.onSelectCustomVectorFeature,
    options.onHoverCustomVectorFeature,
    options.onSelectDrawnPolygon,
    options.excludedCategoryIds,
    options.isolatedCategoryIds,
    options.landMask,
    options.landOpacity,
    options.landSurfaceRenderMode,
    options.nonLandOpacity,
    is_land_surface_vector_active,
    options.rsnaEnabled,
    options.rsnaConfig,
    options.rsnaGeometries,
    options.rsnaOpenTerritoryIds,
    options.rsnaSlice,
    options.hoveredRsnaTerritoryId,
  ])

  let statistical_regions_buckets = useMemo(() => {
    if (!options.statisticalRegionsPayload)
      return { fills: [], overlays: [] }
    return buildStatisticalRegionsLayers({
      continentNames: options.statisticalRegionContinentNames,
      fontReady: Boolean(options.fontReady),
      isLightMode: Boolean(options.lightMode),
      payload: options.statisticalRegionsPayload,
      projection,
    })
  }, [
    options.fontReady,
    options.fontVersion,
    options.lightMode,
    options.statisticalRegionContinentNames,
    options.statisticalRegionsPayload,
    projection,
  ])

  //Return statement
  return useMemo(() => {
    let rasters_map = new Map<string, any[]>(static_layer_buckets.rasters_by_id)
    if (hollinger_land_surface_layers && hollinger_land_surface_layers.length > 0)
      rasters_map.set('land_surface', hollinger_land_surface_layers)

    let historical_borders_all: any[] = []
    let historical_borders_strokes_all: any[] = []
    if (historical_borders_base_layers) {
      for (let i = 0; i < historical_borders_base_layers.length; i++)
        if (historical_borders_base_layers[i])
          historical_borders_all.push(historical_borders_base_layers[i])
    }
    if (historical_borders_stroke_layers) {
      for (let i = 0; i < historical_borders_stroke_layers.length; i++)
        if (historical_borders_stroke_layers[i])
          historical_borders_strokes_all.push(historical_borders_stroke_layers[i])
    }
    if (historical_borders_overlay_layers) {
      let target_ov_bucket = split_border_strokes ? historical_borders_strokes_all : historical_borders_all
      for (let i = 0; i < historical_borders_overlay_layers.length; i++)
        if (historical_borders_overlay_layers[i])
          target_ov_bucket.push(historical_borders_overlay_layers[i])
    }

    let all_nat_layers = (options.nationalLabelsLayers && options.nationalLabelsLayers.length > 0)
      ? options.nationalLabelsLayers
      : computed_national_labels_layers
    let all_native_layers = (options.nativeNamesLayers && options.nativeNamesLayers.length > 0)
      ? options.nativeNamesLayers
      : computed_native_names_layers

    let stadester_bubbles: any[] = []
    let stadester_text_labels: any[] = []
    for (let i = 0; i < stadester_city_layers.length; i++) {
      let lyr = stadester_city_layers[i]
      if (!lyr)
        continue
      if (typeof lyr.id === 'string' && lyr.id.startsWith('stadester-labels-'))
        stadester_text_labels.push(lyr)
      else
        stadester_bubbles.push(lyr)
    }

    let buckets: OrderedMapLayerBuckets = {
      basemap: static_layer_buckets.basemap,
      circle_sizing: static_layer_buckets.circle_sizing,
      custom_vector: static_layer_buckets.custom_vector,
      drawing: static_layer_buckets.drawing,
      graticule: static_layer_buckets.graticule,
      highlights: static_layer_buckets.highlights,
      historical_borders: historical_borders_all,
      historical_borders_strokes: historical_borders_strokes_all,
      national_labels: all_nat_layers,
      native_names: all_native_layers,
      rasters_by_id: rasters_map,
      rsna: static_layer_buckets.rsna,
      spike_map: static_layer_buckets.spike_map,
      stadester: stadester_bubbles,
      stadester_labels: stadester_text_labels,
      statistical_regions: statistical_regions_buckets.overlays,
      statistical_regions_fills: statistical_regions_buckets.fills,
    }

    return assembleOrderedMapLayers(buckets, options.layerZOrder || [])
  }, [
    static_layer_buckets,
    hollinger_land_surface_layers,
    historical_borders_base_layers,
    historical_borders_stroke_layers,
    historical_borders_overlay_layers,
    split_border_strokes,
    stadester_city_layers,
    statistical_regions_buckets,
    computed_national_labels_layers,
    computed_native_names_layers,
    options.layerZOrder,
    options.nationalLabelsLayers,
    options.nativeNamesLayers,
  ])
}
