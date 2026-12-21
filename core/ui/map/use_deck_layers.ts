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
  DecodedRaster,
  ProjectionType,
  HeightmapConfig,
  CircleOverlayConfig,
  CityPoint,
  HistoricalBordersConfig,
  StadesterConfig,
} from '@framework/geopng/types.ts'
import {
  createHistoricalBordersBaseLayers,
  createHistoricalBordersOverlayLayers,
} from './use_historical_borders_layer'
import { buildRsnaDeckLayers, type RsnaConfig, type RsnaSliceData } from './use_rsna_layer'
import { getActiveFastGpuOverride } from '@framework/raster/gpu_fast_push.ts'
import type { LandMaskData } from '@framework/raster/land_mask_client.ts'
import { GlobeAntipodeCullExtension } from './layers/GlobeAntipodeCullExtension'
import { SafeSolidPolygonLayer } from './layers/SafeSolidPolygonLayer'
import {
  projectEqualEarth,
  transformGeometryToEqualEarth,
} from '@framework/geopng/equal_earth.ts'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import type { SubadminBinarySlice } from '@framework/atlas/dvsb_format.ts'
import { compareLabelsByPriorityAsc } from '@framework/stadester/stadester_label_metrics.ts'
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
import { filterStadesterLabelsInScreenspace } from './stadester_label_screenspace_filter.ts'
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

//Basemaps driven by MAP_CONFIG (config/map.json5); pair services/server.arcgisonline.com mirrors to double HTTP/1.1 tile concurrency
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
  landSurfaceRenderMode?: 'raster' | 'vector'
  landSurfaceVectorData?: any | null
  logSigma?: number
  maxVal: number
  midpoint?: number | null
  minVal: number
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

  let reconciled_stadester_labels = useMemo(() => {
    if (!is_cities_enabled || !is_labels_visible || !options.stadesterLabels || options.stadesterLabels.length === 0)
      return []
    if (options.stadesterLabels[0]?.projection && options.stadesterLabels[0].projection !== projection)
      return []
    if (is_reconciled_in_worker)
      return options.stadesterLabels

    let visible_label_cities = options.stadesterLabels.filter((arg0_c: any) =>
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
            border_lookup.active_capitals_list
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
          border_lookup.active_capitals_list
        )
      }
    }

    visible_label_cities.sort(compareLabelsByPriorityAsc)

    return visible_label_cities
  }, [
    is_cities_enabled,
    is_labels_visible,
    is_reconciled_in_worker,
    options.stadesterLabels,
    projection,
    border_lookup,
    authoritative_capitals_by_city,
    reconciled_capital_patch_map,
  ])

  let prev_screenspace_labels_ref = useRef<any[] | null>(null)
  let enable_label_collision = options.stadesterConfig?.labelCollision !== false
  let label_font_size = options.stadesterConfig?.labelFontSize ?? 1.0
  let viewport_h = Number(options.viewport?.height) || 800
  let viewport_w = Number(options.viewport?.width) || 1280
  let screenspace_stadester_labels = useMemo(() => {
    if (!reconciled_stadester_labels || reconciled_stadester_labels.length === 0) {
      prev_screenspace_labels_ref.current = reconciled_stadester_labels
      return reconciled_stadester_labels
    }
    let filtered = filterStadesterLabelsInScreenspace(
      reconciled_stadester_labels,
      projection,
      options.viewState,
      viewport_w,
      viewport_h,
      {
        enableCollision: enable_label_collision,
        fontReady: Boolean(options.fontReady),
        labelFontSize: label_font_size,
        previousOutput: prev_screenspace_labels_ref.current,
      }
    )
    prev_screenspace_labels_ref.current = filtered
    return filtered
  }, [
    enable_label_collision,
    label_font_size,
    options.fontReady,
    options.viewState,
    projection,
    reconciled_stadester_labels,
    viewport_h,
    viewport_w,
  ])

  let is_cartesian_proj = projection === 'Equirectangular' || projection === 'EqualEarth'
  let is_drawing_active = Boolean(options.isDrawing)
  let is_playing_active = Boolean(options.isPlaying)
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
    options.selectedCityKey,
    options.stadesterBinaryAttributes,
    options.stadesterConfig,
    options.stadesterLabels,
    options.stadesterPickTable,
    options.stadesterSelectedCityPoint,
    projection,
    screenspace_stadester_labels,
  ])

  //Memoise Equal Earth reprojection of Hollinger Land Surface vectors independently of hover/opacity updates
  let land_surface_vector_feats = useMemo(() => {
    if (
      options.activeLayerId !== 'land_surface' ||
      options.landSurfaceRenderMode !== 'vector' ||
      !options.landSurfaceVectorData ||
      !Array.isArray(options.landSurfaceVectorData.features)
    )
      return null

    if (projection !== 'EqualEarth')
      return options.landSurfaceVectorData.features

    return options.landSurfaceVectorData.features.map((arg0_f: any) => ({
      ...arg0_f,
      geometry: transformGeometryToEqualEarth(arg0_f.geometry),
    }))
  }, [options.activeLayerId, options.landSurfaceRenderMode, options.landSurfaceVectorData, projection])

  //Memoise static base Historical Borders / Unified Subadmin layers independently of hover, cursor, timeline ticks, or Stadestér updates
  let historical_borders_base_layers = useMemo(() => {
    return createHistoricalBordersBaseLayers({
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

  //Memoise all non-Stadestér layers independently so high-frequency Stadestér label/point updates never recreate basemap/raster/border layer instances
  let is_land_surface_vector_dep = Boolean(
    options.activeLayerId === 'land_surface' &&
    options.landSurfaceRenderMode === 'vector' &&
    land_surface_vector_feats
  )
  let has_active_custom_vector = Boolean(
    options.customVectorVisible !== false &&
    options.customVectorFeatures &&
    options.customVectorFeatures.length > 0
  )
  let non_stadester_timeline_year = (is_land_surface_vector_dep || has_active_custom_vector)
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
      if (land_data) {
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

    //3. GeoPNG Raster Layer (or Land Surface Vector / rSNA Vector Explorer mode)
    let is_rsna_active = Boolean(options.rsnaEnabled && options.rsnaConfig && options.rsnaGeometries)
    let is_land_surface_vector = Boolean(
      options.activeLayerId === 'land_surface' &&
      options.landSurfaceRenderMode === 'vector' &&
      land_surface_vector_feats
    )
    if (is_rsna_active) {
      //Rendered above borders in Section 6b so historical borders do not occlude or hijack rSNA clicks
    } else if (is_land_surface_vector) {
      let excluded_ids = Array.isArray(options.excludedCategoryIds) ? options.excludedCategoryIds : []
      let excluded_set = new Set<number>(excluded_ids)
      let isolated_ids = Array.isArray(options.isolatedCategoryIds) ? options.isolatedCategoryIds : []
      let isolated_set = new Set<number>(isolated_ids)
      let has_iso = isolated_set.size > 0
      let iso_key = `${isolated_ids.join(',')}|${excluded_ids.join(',')}`
      let non_land_op = (options.nonLandOpacity !== undefined && Number.isFinite(options.nonLandOpacity))
        ? Math.max(0, Math.min(1, options.nonLandOpacity))
        : ((options.activeLayer?.non_land_opacity !== undefined && Number.isFinite(options.activeLayer.non_land_opacity))
          ? Math.max(0, Math.min(1, options.activeLayer.non_land_opacity))
          : 1.0)
      let alpha_full = Math.round(opacity * 255)
      let ocean_alpha = excluded_set.has(0)
        ? 0
        : ((has_iso && !isolated_set.has(0)) ? Math.round(45 * non_land_op) : Math.round(alpha_full * non_land_op))
      let vector_feats = land_surface_vector_feats
      let ocean_poly: [number, number][] = []

      if (projection === 'EqualEarth') {
        for (let lng = -180; lng <= 180; lng += 2)
          ocean_poly.push(projectEqualEarth(lng, 90))
        for (let lat = 88; lat >= -90; lat -= 2)
          ocean_poly.push(projectEqualEarth(180, lat))
        for (let lng = 178; lng >= -180; lng -= 2)
          ocean_poly.push(projectEqualEarth(lng, -90))
        for (let lat = -88; lat <= 90; lat += 2)
          ocean_poly.push(projectEqualEarth(-180, lat))
      } else if (projection === 'Mercator') {
        ocean_poly = [
          [-180, -85.0511],
          [180, -85.0511],
          [180, 85.0511],
          [-180, 85.0511],
          [-180, -85.0511],
        ]
      } else {
        ocean_poly = [
          [-180, -90],
          [180, -90],
          [180, 90],
          [-180, 90],
          [-180, -90],
        ]
      }

      layers_array.push(
        new PolygonLayer({
          id: `hollinger-land-surface-ocean-${projection}`,
          data: [{ polygon: ocean_poly }],
          coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
          extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_CULL_EXTENSIONS : EMPTY_LAYER_EXTENSIONS,
          filled: true,
          getFillColor: [
            37,
            47,
            84,
            ocean_alpha,
          ],
          getPolygon: (arg0_d: any) => arg0_d.polygon,
          parameters: { depthTest: false },
          pickable: false,
          stroked: false,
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

      layers_array.push(
        new GeoJsonLayer({
          id: `hollinger-land-surface-vector-${projection}-${options.timelineYear ?? 1950}`,
          data: vector_feats,
          coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
          extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_CULL_EXTENSIONS : EMPTY_LAYER_EXTENSIONS,
          filled: true,
          getFillColor: (arg0_f: any) => {
            let phase = arg0_f.properties?.phase
            let phase_id = (phase === 'glacier') ? -1 : 1
            let is_excluded = excluded_set.has(phase_id)
            let is_dimmed = (has_iso && !isolated_set.has(phase_id))
            let target_alpha = is_excluded ? 0 : (is_dimmed ? 40 : alpha_full)
            if (phase === 'glacier')
              return [255, 255, 225, target_alpha]
            return [174, 255, 176, target_alpha]
          },
          getLineColor: (arg0_f: any) => {
            let phase = arg0_f.properties?.phase
            let phase_id = (phase === 'glacier') ? -1 : 1
            let is_excluded = excluded_set.has(phase_id)
            let is_dimmed = (has_iso && !isolated_set.has(phase_id))
            let target_alpha = is_excluded ? 0 : (is_dimmed ? 35 : Math.round(alpha_full * 0.65))
            return [20, 32, 42, target_alpha]
          },
          getLineWidth: 0.75,
          lineCapRounded: true,
          lineJointRounded: true,
          lineWidthMinPixels: 0.5,
          lineWidthUnits: 'pixels',
          parameters: { depthTest: false },
          pickable: !is_drawing,
          stroked: true,
          updateTriggers: {
            getFillColor: [opacity, iso_key],
            getLineColor: [opacity, iso_key],
          },
          _subLayerProps: {
            'polygons-fill': {
              tessellationResolution: 5,
              type: SafeSolidPolygonLayer as any,
            },
          },
        })
      )
    } else if (rendered_canvas) {
      layers_array.push(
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
          rasterData: raster?.data,
          rasterWidth: raster?.width,
          rasterHeight: raster?.height,
          minVal: min_val,
          maxVal: max_val,
          parameters: {
            depthTest: true,
            polygonOffset: [-2, -2],
          } as any,
          textureParameters: {
            minFilter: 'nearest',
            magFilter: 'nearest',
            mipmapFilter: 'nearest',
          },
        })
      )
    } else {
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
      layers_array.push(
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
          heightmapEnabled: heightmap_config.enabled,
          image: null,
          invertPalette: fast_ov ? fast_ov.invertPalette : Boolean(invert_palette),
          isolatedCategoryIds: fast_ov ? [] : (options.isolatedCategoryIds || []),
          landMask: fast_ov ? fast_ov.landMask : (options.landMask ?? null),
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
          parameters: {
            depthTest: true,
            polygonOffset: [-2, -2],
          } as any,
          pickable: has_gpu_raster && !is_drawing,
          projection,
          raster: has_gpu_raster ? eff_raster : null,
          rasterData: (has_gpu_raster && heightmap_config.enabled) ? eff_raster!.data : null,
          rasterHeight: has_gpu_raster ? eff_raster!.height : 0,
          rasterWidth: has_gpu_raster ? eff_raster!.width : 0,
          scaleType: (fast_ov ? fast_ov.scaleType : (options.scaleType || 'pseudo-log')) as any,
          visible: true,
          _imageCoordinateSystem: (projection === 'Globe') ? 'lnglat' : undefined,
        })
      )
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
      layers_array.push(elevation_spikes_layer)

    //5. High-Value Equal-Area Circle Pixels
    let circle_layers = buildCircleOverlayLayers({
      circle_overlay_config,
      circle_pixel_data,
      is_cartesian,
      is_drawing,
      projection,
    })
    for (let i = 0; i < circle_layers.length; i++)
      layers_array.push(circle_layers[i])

    let before_borders = layers_array
    let after_borders: any[] = []
    layers_array = after_borders

    //6b. rSNA Vector Explorer Layer (rendered above borders with authentic corpus areal masks)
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
        layers_array.push(rsna_layers[i])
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
      layers_array.push(custom_vector_layer)

    //8c. Finalized User-Drawn Measurement Polygon
    let drawn_polygon_layer = buildDrawnPolygonLayer({
      drawn_polygon_feature,
      is_cartesian,
      is_drawing,
      onSelectDrawnPolygon: options.onSelectDrawnPolygon,
      projection,
    })
    if (drawn_polygon_layer)
      layers_array.push(drawn_polygon_layer)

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
      layers_array.push(highlight_layers[i])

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
      layers_array.push(draw_tool_layers[i])

    //Return statement
    return { after_borders, before_borders }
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
    options.landSurfaceRenderMode,
    options.nonLandOpacity,
    land_surface_vector_feats,
    options.rsnaEnabled,
    options.rsnaConfig,
    options.rsnaGeometries,
    options.rsnaOpenTerritoryIds,
    options.rsnaSlice,
    options.hoveredRsnaTerritoryId,
  ])

  //Return statement
  return useMemo(() => {
    let combined: any[] = [...static_layer_buckets.before_borders]
    if (historical_borders_base_layers) {
      for (let i = 0; i < historical_borders_base_layers.length; i++)
        if (historical_borders_base_layers[i])
          combined.push(historical_borders_base_layers[i])
    }
    if (historical_borders_overlay_layers) {
      for (let i = 0; i < historical_borders_overlay_layers.length; i++)
        if (historical_borders_overlay_layers[i])
          combined.push(historical_borders_overlay_layers[i])
    }
    for (let i = 0; i < static_layer_buckets.after_borders.length; i++)
      combined.push(static_layer_buckets.after_borders[i])
    for (let i = 0; i < stadester_city_layers.length; i++)
      combined.push(stadester_city_layers[i])
    return combined
  }, [static_layer_buckets, historical_borders_base_layers, historical_borders_overlay_layers, stadester_city_layers])
}
