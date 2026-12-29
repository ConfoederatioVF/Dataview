import type React from 'react'
import type {
  ActiveRasterRenderEntry,
  CircleOverlayConfig,
  CityFullRecord,
  CityPoint,
  DecodedRaster,
  HeightmapConfig,
  HistoricalBordersConfig,
  InspectionData,
  MapModeId,
  MapModeItem,
  OverlayGraphConfig,
  ProjectionType,
  RasterLayerVisualState,
  ScaleType,
  StadesterConfig,
} from '@framework/geopng/types.ts'
import type {
  CountryFeature,
  CountryStats,
} from '@framework/geopng/polygon_binning.ts'
import type { ParsedDataLayer } from '@server/layer_parser.ts'
import type { LandMaskData } from '@framework/raster/land_mask_client.ts'
import type { UrlCameraState } from '@framework/utils/url_state.ts'
import type { UserRole } from '@common'
import type { MapmodeSettingsKey } from '@ui/rightbar/mapmodes/mapmode_settings_popout'
import type { RsnaConfig } from './use_rsna_layer'
import type { FetchFullCityHints } from './use_stadester_cities'

export interface MapViewerProps {
  activeLayerId?: string | null
  activeRasterEntries?: ActiveRasterRenderEntry[]
  activeVariableSelectors?: Record<string, string | string[]>
  allCamerasRef?: React.MutableRefObject<Partial<Record<ProjectionType, UrlCameraState>>>
  analyticsOpen: boolean
  basemap?: string
  breaks?: number[]
  cameraStateRef?: React.MutableRefObject<UrlCameraState>
  circleOverlayConfig: CircleOverlayConfig
  clipMax?: boolean
  colourbarWidth?: number
  countriesMode?: boolean
  countryStats?: CountryStats | null
  cursorLngLat?: [number, number] | null
  customVectorDatasetId?: string
  customVectorFeatures?: CountryFeature[]
  customVectorVisible?: boolean
  dataLayers?: Record<string, ParsedDataLayer>
  deferredSelectedCountries?: CountryFeature[]
  drawPoints?: [number, number][]
  drawnPolygonFeature?: CountryFeature | null
  enabledRasterIds?: string[]
  excludedCategoryIds?: number[]
  fetchFullCityRecord?: (arg0_key: string, arg1_hints?: FetchFullCityHints) => Promise<CityFullRecord | null>
  frameSyncPendingRef?: React.MutableRefObject<boolean>
  heightmapConfig: HeightmapConfig
  hideColourbar?: boolean
  historicalBordersConfig?: HistoricalBordersConfig
  historicalBordersEnabled?: boolean
  hoveredCountry?: CountryFeature | null
  infoPanelOpen?: boolean
  initialCamera?: Partial<UrlCameraState>
  initialSelectedCountryKeys?: string[]
  invertPalette?: boolean
  isCalculatingStats?: boolean
  isDrawing?: boolean
  isEditingShape?: boolean
  isLoadingLayers?: boolean
  isLoadingRaster?: boolean
  isMobile?: boolean
  isOgCapture?: boolean
  isPlaying?: boolean
  isRenderDriver?: boolean
  isTimelapseExporting?: boolean
  isolatedCategoryIds?: number[]
  landMask?: LandMaskData | null
  landMaskLoading?: boolean
  landMaskNeeded?: boolean
  landOpacity?: number
  landOpacityByLayer?: Record<string, number>
  landSurfaceMode?: 'raster' | 'vector'
  layerZOrder?: string[]
  legendOpacity?: number
  legendPosition?: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right' | 'top-centre' | 'bottom-centre'
  legendSubtitle?: string
  legendTitle: string
  legendsVisible?: boolean
  lightMode?: boolean
  logSigma: number
  mapModes: MapModeItem[]
  mapmodesCollapsed?: boolean
  mapmodesExpandedNodes?: Record<string, boolean>
  maxVal: number
  midpoint?: number | null
  minVal: number
  nonLandOpacity?: number
  nonLandOpacityByLayer?: Record<string, number>
  onAddCountry?: (arg0_country: CountryFeature) => void
  onAddDrawPoint?: (arg0_point: [number, number]) => void
  onCameraCommit?: (arg0_camera: UrlCameraState) => void
  onCancelDraw?: () => void
  onChangeLegendPosition?: (pos: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right') => void
  onChangeLandOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeLandSurfaceMode?: (arg0_mode: 'raster' | 'vector') => void
  onChangeNonLandOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeMapmodesExpandedNodes?: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  onChangeRasterOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeRsnaConfig?: React.Dispatch<React.SetStateAction<RsnaConfig>>
  onChangeVariableSelector?: (arg0_key: string, arg1_option: string | string[]) => void
  onChangeYear?: (arg0_year: number) => void
  onClearCountries?: () => void
  onClearDrawnPolygon?: () => void
  onCloseCityDetails?: () => void
  onCloseInfoPanel?: () => void
  onDeleteDrawPoint?: (arg0_index: number) => void
  onDeleteLastDrawPoint?: () => void
  onDeselectCountry?: (arg0_country: CountryFeature | string, arg1_key?: string) => void
  onEditPolygon?: (arg0_feature: CountryFeature) => void
  onExportSettings?: () => boolean
  onFinishDraw?: () => void
  onFloatingPanelsStateChange?: (arg0_count: number, arg1_close_all: () => void) => void
  onImportSettings?: (arg0_raw_json: string) => { error?: string; ok: boolean }
  onIsolateCategory?: (arg0_id: number | null, arg1_mode?: 'cycle' | 'exclude') => void
  onHoverCity?: (city: CityPoint | null, x?: number, y?: number) => void
  onHoverCountry?: (country: CountryFeature | null) => void
  onInsertDrawPoint?: (arg0_index: number, arg1_point: [number, number]) => void
  onInspect?: (data: InspectionData | null) => void
  onMobileDisplaySettingsActiveChange?: (arg0_active: boolean) => void
  onMoveDrawPoint?: (arg0_index: number, arg1_point: [number, number]) => void
  onOpenMapmodeSettingsKeysChange?: (arg0_keys: string[]) => void
  onOpenOverlayGraphAppearance?: () => void
  onReorderLayerZOrder?: (arg0_order: string[]) => void
  onReorderMapModes: (newModes: MapModeItem[]) => void
  onResetDefaults?: () => void
  onResizeColourbarWidth?: (width: number) => void
  onSelectCity?: (city: CityPoint) => void
  onSelectCountry?: (country: CountryFeature | null) => void
  onSelectLayer?: (arg0_layer_id: string) => void
  onSetCursorLngLat?: (arg0_coord: [number, number] | null) => void
  onSetLightMode?: (arg0_light: boolean) => void
  onToggleAnalytics: () => void
  onToggleCountriesMode?: (enabled: boolean) => void
  onToggleCountry?: (country: CountryFeature) => void
  onToggleDraw?: () => void
  onToggleHistoricalBorders?: (arg0_enabled: boolean) => void
  onToggleInfoPanel?: () => void
  onToggleLightMode?: () => void
  onToggleMapMode: (id: MapModeId) => void
  onToggleMapmodesCollapsed?: React.Dispatch<React.SetStateAction<boolean>>
  onToggleRasterLayer?: (arg0_layer_id: string) => void
  onToggleSettingsDrawer?: (open: boolean) => void
  onToggleSyncMonth?: (arg0_sync: boolean) => void
  onToggleUi?: () => void
  onUpdateBreaks?: (breaks: number[]) => void
  onUpdateRasterVisualState?: (arg0_layer_id: string, arg1_patch: Partial<RasterLayerVisualState>) => void
  opacity: number
  overlayGraphConfig?: OverlayGraphConfig
  overlayGraphRects?: Array<{ x1: number; x2: number; y1: number; y2: number }>
  palette: any
  pickRadius?: number
  playbackSpeed?: number
  playbackYearsPerSec?: number
  primaryRasterVisualState?: RasterLayerVisualState
  projection: ProjectionType
  raster: DecodedRaster | null
  rasterBounds: [number, number, number, number]
  rasterStates?: Record<string, RasterLayerVisualState>
  rasterVersion?: number
  registerCameraSetter?: (
    arg0_fn: ((arg0_proj: ProjectionType, arg1_cam: Partial<UrlCameraState>, arg2_is_active?: boolean) => void) | null
  ) => void
  registerMapmodeSettingsOpener?: (
    arg0_fn: ((
      arg0_key: MapmodeSettingsKey,
      arg1_title: string,
      arg2_icon: string,
      arg3_screen?: { x: number; y: number } | null,
      arg4_toggle_if_open?: boolean
    ) => void) | null
  ) => void
  renderedCanvas: HTMLCanvasElement | null
  resetNonce?: number
  rsnaConfig?: RsnaConfig
  scaleType: string
  selectedCity?: CityFullRecord | null
  selectedCityKey?: string | null
  selectedCountries?: CountryFeature[]
  selectedCountry?: CountryFeature | null
  selectedCountryKeysNonce?: number
  setBasemap?: (arg0_id: string) => void
  setCircleOverlayConfig?: React.Dispatch<React.SetStateAction<CircleOverlayConfig>>
  setHeightmapConfig?: React.Dispatch<React.SetStateAction<HeightmapConfig>>
  setHistoricalBordersConfig?: React.Dispatch<React.SetStateAction<HistoricalBordersConfig>>
  setOverlayGraphConfig?: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
  setProjection: (p: ProjectionType) => void
  setShowGraticule?: React.Dispatch<React.SetStateAction<boolean>>
  setShowTooltips?: React.Dispatch<React.SetStateAction<boolean>>
  setStadesterConfig?: React.Dispatch<React.SetStateAction<StadesterConfig>>
  settingsDrawerOpen?: boolean
  settingsFocusNonce?: number
  showGraticule?: boolean
  showTooltips?: boolean
  sidebarWidth?: number
  snapToKeyframes?: boolean
  stadesterCities?: CityPoint[]
  stadesterConfig?: StadesterConfig
  stadesterIsLoading?: boolean
  stadesterWireBuffer?: ArrayBuffer | null
  stadesterWireMeta?: {
    dataset: string
    dateKey?: string
    day?: number
    includeAliases?: boolean
    maxCities: number
    minPop: number
    month?: number
    year: number
  } | null
  storageSyncNonce?: number
  syncMonthWithTimeline?: boolean
  timelineYear?: number
  uiVisible?: boolean
  userRole?: UserRole
}
