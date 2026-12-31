import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { WebMercatorViewport } from '@deck.gl/core'
import DeckGL from '@deck.gl/react'
import {
  CountryFeature,
  loadCountriesGeoJson,
} from '@framework/geopng/polygon_binning.ts'
import {
  generateEqualEarthGraticule,
  invertEqualEarth,
  transformGeometryToEqualEarth,
} from '@framework/geopng/equal_earth.ts'
import { hasRasterPixelData } from '@framework/geopng/raster_pixel_utils.ts'
import {
  type ActiveRasterRenderEntry,
  type CityPoint,
  type InspectionData,
  isAtlasOverlaysEnabled,
  isNativeNamesActive,
  isSubadminBorderDatasetId,
} from '@framework/geopng/types.ts'
import { MAP_CONFIG, getDefaultBorderColourForBasemap } from '@common'
import { getAppViewportSize, getTouchCssPixelScale, isMobileDesktopMode } from '@framework/utils/mobile_viewport.ts'
import { UI_LAYOUT } from '@framework/utils/ui_layout.ts'
import { ClickInfoPanel, type CursorPosStore } from './click_info_panel'
import { MapmodesTray } from '@ui/rightbar/mapmodes_tray'
import type {
  MapmodeSettingsContextProps,
  MapmodeSettingsKey,
} from '@ui/rightbar/mapmodes/mapmode_settings_popout'
import { MapViewerHUD } from '@ui/topbar/map_viewer_hud'
import type { PaginatedLegendSelection } from '@ui/topbar/paginated_legend_card'
import type { MapDisplaySettingsContentProps } from '@ui/topbar/map_display_settings_drawer'
import { useMapClearance } from './use_map_clearance'
import {
  applyLiveMapCameraPatch,
  getMapPositionLocked,
  registerLiveMapViewResetter,
  useMapViewState,
} from './use_map_view_state'
import { clearStuckControllerState, resetSmoothPinchState, syncDeckTouchState } from './smooth_controllers'
import { useElevationSpikes } from './use_elevation_spikes'
import { useCircleOverlay } from './use_circle_overlay'
import { useDeckLayers } from './use_deck_layers'
import { useNelsonNativeNamesData } from './deck_native_names_layer.ts'
import { useStatisticalRegionsData } from './deck_statistical_regions_layer.ts'
import { resolveStadesterDateQuery } from '@framework/stadester/stadester_utils'
import { useStadesterWorker } from '@framework/stadester/use_stadester_worker'
import { useHistoricalBorders } from './use_historical_borders'
import { useHollingerVector } from './use_hollinger_vector'
import { type MapRsnaIndicatorOptions, type RsnaConfig, useRsnaInteraction } from './use_rsna_layer'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import { materializeBinaryFeature } from '@framework/atlas/dvsb_format.ts'
import { FloatingInfoPanelsOverlay } from './floating_info_panels_overlay'
import type { MapDisambiguationCandidate, MapDisambiguationState } from './map_click_disambiguation.ts'
import { MapEntityDisambiguationPopup } from './map_entity_disambiguation_popup'
import { type FloatingInfoPanelItem, useFloatingInfoPanels } from './use_floating_info_panels'
import { useLocalisation } from '@localisation'
import { useMapViewerDrawing } from './use_map_viewer_drawing.ts'
import { useMapViewerSampling } from './use_map_viewer_sampling.ts'
import { useMapViewerDetailsNav } from './use_map_viewer_details_nav.ts'
import { useMapViewerContainerEvents } from './use_map_viewer_container_events.ts'
import type { MapViewerProps } from './map_viewer_types.ts'

export type { MapViewerProps }

let RsnaCatalogBrowser = lazy(() =>
  import('./rsna_catalog_browser').then((arg0_m) => ({ default: arg0_m.RsnaCatalogBrowser }))
)

let DECK_CONTAINER_STYLE: React.CSSProperties = { imageRendering: 'pixelated', touchAction: 'none' }
let DECK_DESKTOP_EVENT_RECOGNIZER_OPTIONS = {
  click: { threshold: 8, time: 1500 },
}
let DECK_GL_STYLE: Partial<CSSStyleDeclaration> = { touchAction: 'none' }
let DECK_TOUCH_EVENT_RECOGNIZER_OPTIONS = {
  click: { threshold: 14, time: 2500 },
}
let EMPTY_ARRAY: any[] = []
let NOOP_FN = () => { }
let RENDER_DRIVER_DEVICE_PROPS: any = { webgl: { antialias: true, preserveDrawingBuffer: true } }
let cached_equal_earth_land_geo_json: any = null
let cached_land_geo_json: any = null
let land_geo_json_promise: Promise<any> | null = null

/**
 * Normalises and clamps raw viewport bounds into a valid lon/lat bbox, falling back to full longitudinal span on antimeridian straddles.
 *
 * @param {number[]} arg0_bounds
 *
 * @returns {[number, number, number, number] | null}
 */
function normaliseViewportBBox (arg0_bounds: number[]): [number, number, number, number] | null {
  //Convert from parameters
  let bounds = arg0_bounds

  //Guard clauses
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite))
    return null

  //Declare local instance variables
  let max_y = Math.max(-90, Math.min(90, Math.max(bounds[1], bounds[3])))
  let min_y = Math.max(-90, Math.min(90, Math.min(bounds[1], bounds[3])))
  let raw_max_x = Math.max(bounds[0], bounds[2])
  let raw_min_x = Math.min(bounds[0], bounds[2])
  let raw_w = raw_max_x - raw_min_x
  let w0: number
  let w1: number

  //Guard clauses
  if (max_y - min_y <= 0.001)
    return [-180, -90, 180, 90]
  if (raw_w >= 359)
    return [-180, min_y, 180, max_y]

  //Function body
  let wrapLng = (arg0_lng: number) => ((((arg0_lng + 180)%360) + 360)%360) - 180
  w0 = wrapLng(raw_min_x)
  w1 = wrapLng(raw_max_x)
  if (w0 >= w1 || Math.abs((w1 - w0) - raw_w) > 0.05)
    return [-180, min_y, 180, max_y]

  //Return statement
  return [w0, min_y, w1, max_y]
}

/**
 * Main map viewer component rendering multi-projection deck.gl views with 2D/3D overlays.
 *
 * @param {MapViewerProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let MapViewer: React.FC<MapViewerProps> = React.memo(function (arg0_props: MapViewerProps) {
  //Convert from parameters
  let props = (arg0_props) ? arg0_props : ({} as MapViewerProps)
  let analytics_open = props.analyticsOpen
  let breaks = props.breaks
  let circle_overlay_config = props.circleOverlayConfig
  let clip_max = Boolean(props.clipMax)
  let colourbar_width = props.colourbarWidth
  let countries_mode = props.countriesMode
  let country_stats = props.countryStats
  let cursor_lng_lat = props.cursorLngLat
  let custom_vector_dataset_id = props.customVectorDatasetId
  let custom_vector_features = props.customVectorFeatures || EMPTY_ARRAY
  let custom_vector_visible = props.customVectorVisible !== false
  let draw_points = props.drawPoints || EMPTY_ARRAY
  let drawn_polygon_feature = props.drawnPolygonFeature
  let fetch_full_city_record = props.fetchFullCityRecord
  let frame_sync_pending_ref = props.frameSyncPendingRef
  let heightmap_config = props.heightmapConfig
  let hide_colourbar = Boolean(props.hideColourbar)
  let historical_borders_config = props.historicalBordersConfig
  let hovered_country = props.hoveredCountry
  let info_panel_open = props.infoPanelOpen ?? false
  let invert_palette = props.invertPalette
  let is_calculating_stats = props.isCalculatingStats
  let is_drawing = Boolean(props.isDrawing)
  let is_editing_shape = Boolean(props.isEditingShape)
  let is_mobile = props.isMobile ?? false
  let is_og_capture = Boolean(props.isOgCapture)
  let is_playing = props.isPlaying ?? false
  let is_render_driver = Boolean(props.isRenderDriver)
  let is_timelapse_exporting = props.isTimelapseExporting ?? false
  let legend_position = ((props.legendPosition || 'top-left') as string).replace('centre', 'center') as 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right'
  let legend_subtitle = props.legendSubtitle
  let legend_title = props.legendTitle
  let log_sigma = props.logSigma
  let map_modes = props.mapModes
  let max_val = props.maxVal
  let midpoint = props.midpoint
  let min_val = props.minVal
  let on_add_country = props.onAddCountry
  let on_add_draw_point = props.onAddDrawPoint
  let on_cancel_draw = props.onCancelDraw
  let on_change_legend_position = props.onChangeLegendPosition
  let on_clear_countries = props.onClearCountries
  let on_clear_drawn_polygon = props.onClearDrawnPolygon
  let on_close_city_details = props.onCloseCityDetails
  let on_close_info_panel = props.onCloseInfoPanel
  let on_delete_draw_point = props.onDeleteDrawPoint
  let on_delete_last_draw_point = props.onDeleteLastDrawPoint
  let on_deselect_country = props.onDeselectCountry
  let on_edit_polygon = props.onEditPolygon
  let on_finish_draw = props.onFinishDraw
  let on_floating_panels_state_change = props.onFloatingPanelsStateChange
  let on_hover_city = props.onHoverCity
  let on_hover_country = props.onHoverCountry
  let on_insert_draw_point = props.onInsertDrawPoint
  let on_inspect = props.onInspect
  let on_move_draw_point = props.onMoveDrawPoint
  let on_open_overlay_graph_appearance = props.onOpenOverlayGraphAppearance
  let on_reorder_map_modes = props.onReorderMapModes
  let on_resize_colourbar_width = props.onResizeColourbarWidth
  let on_select_city = props.onSelectCity
  let on_select_country = props.onSelectCountry
  let on_set_cursor_lng_lat = props.onSetCursorLngLat
  let on_toggle_analytics = props.onToggleAnalytics
  let on_toggle_countries_mode = props.onToggleCountriesMode
  let on_toggle_country = props.onToggleCountry
  let on_toggle_draw = props.onToggleDraw
  let on_toggle_map_mode = props.onToggleMapMode
  let on_toggle_settings_drawer = props.onToggleSettingsDrawer
  let on_toggle_ui = props.onToggleUi
  let on_update_breaks = props.onUpdateBreaks
  let opacity = props.opacity
  let overlay_graph_config = props.overlayGraphConfig
  let palette = props.palette
  let pick_radius = props.pickRadius
  let playback_speed = props.playbackSpeed ?? 1
  let playback_years_per_sec = props.playbackYearsPerSec
  let projection = props.projection
  let raster = props.raster
  let raster_bounds = props.rasterBounds
  let raster_version = props.rasterVersion
  let rendered_canvas = props.renderedCanvas
  let scale_type = props.scaleType
  let selected_city = props.selectedCity
  let selected_city_key = props.selectedCityKey
  let selected_countries = props.selectedCountries
  let selected_country = props.selectedCountry
  let set_circle_overlay_config = props.setCircleOverlayConfig
  let set_heightmap_config = props.setHeightmapConfig
  let set_historical_borders_config = props.setHistoricalBordersConfig
  let set_projection = props.setProjection
  let set_stadester_config = props.setStadesterConfig
  let sidebar_width = props.sidebarWidth
  let snap_to_keyframes = props.snapToKeyframes ?? false
  let stadester_cities = props.stadesterCities
  let stadester_config = props.stadesterConfig
  let stadester_is_loading = Boolean(props.stadesterIsLoading)
  let stadester_wire_buffer = props.stadesterWireBuffer
  let stadester_wire_meta = props.stadesterWireMeta
  let timeline_year = props.timelineYear
  let ui_visible = props.uiVisible !== undefined ? props.uiVisible : true

  //Declare local instance variables
  let active_layer: any = null
  let circle_pixel_data: any
  let container_ref = useRef<HTMLDivElement>(null)
  let deck_ref = useRef<any>(null)
  let default_desktop_pick_radius: number
  let default_touch_pick_radius: number
  let effective_pick_radius: number
  let elevation_spikes_data: any
  let equal_earth_land_geo_json: any
  let event_recognizer_options: any
  let graticule_paths: { path: [number, number][] }[]
  let handle_reset_view: () => void
  let is_touch_layout: boolean
  let last_pointer_type_ref = useRef<string | null>(null)
  let layers: any[]
  let safe_handle_view_state_change: (arg0_e: any) => void
  let touch_css_scale: number

  //Function body
  is_touch_layout = is_mobile || isMobileDesktopMode()
  touch_css_scale = is_touch_layout ? getTouchCssPixelScale() : 1
  event_recognizer_options = useMemo(
    () => (is_touch_layout ? DECK_TOUCH_EVENT_RECOGNIZER_OPTIONS : DECK_DESKTOP_EVENT_RECOGNIZER_OPTIONS),
    [is_touch_layout]
  )
  default_desktop_pick_radius = MAP_CONFIG.desktopPickRadius ?? 2
  default_touch_pick_radius = Math.min(56, Math.round((MAP_CONFIG.touchPickRadius ?? 28)*touch_css_scale))
  effective_pick_radius = (pick_radius !== undefined) ? pick_radius : (is_touch_layout ? default_touch_pick_radius : default_desktop_pick_radius)

  let [internal_flyout_open, set_internal_flyout_open] = useState(false)
  let flyout_open = (props.settingsDrawerOpen !== undefined) ? props.settingsDrawerOpen : internal_flyout_open
  let set_flyout_open = on_toggle_settings_drawer || set_internal_flyout_open
  let [is_mobile_display_settings_foreground, set_is_mobile_display_settings_foreground] = useState<boolean>(false)
  let flyout_open_ref = useRef<boolean>(flyout_open)
  flyout_open_ref.current = flyout_open
  let is_mobile_ref = useRef<boolean>(is_mobile)
  is_mobile_ref.current = is_mobile

  let [disambiguation_state, set_disambiguation_state] = useState<MapDisambiguationState | null>(null)
  let [hovered_city, set_hovered_city] = useState<CityPoint | null>(null)
  let [hovered_city_pos, set_hovered_city_pos] = useState<{ x: number; y: number } | null>(null)
  let [hovered_historical_feature, set_hovered_historical_feature] = useState<HistoricalBorderFeature | null>(null)
  let [viewport_dims, set_viewport_dims] = useState<{ height: number; width: number }>(() => getAppViewportSize())
  let { t } = useLocalisation()

  let handle_toggle_stadester_region = useCallback((arg0_region_key: string | null, arg1_mode?: 'cycle' | 'exclude') => {
    if (!set_stadester_config)
      return
    set_stadester_config((arg0_prev) => {
      if (arg0_region_key === null)
        return { ...arg0_prev, excludedRegions: [], selectedRegions: [] }
      let prev_excluded = Array.isArray(arg0_prev.excludedRegions) ? arg0_prev.excludedRegions : []
      let prev_selected = Array.isArray(arg0_prev.selectedRegions) ? arg0_prev.selectedRegions : []
      let is_excluded = prev_excluded.includes(arg0_region_key)
      let is_selected = prev_selected.includes(arg0_region_key)

      if (arg1_mode === 'exclude') {
        if (is_excluded) {
          return {
            ...arg0_prev,
            excludedRegions: prev_excluded.filter((arg0_r) => arg0_r !== arg0_region_key),
          }
        }
        return {
          ...arg0_prev,
          excludedRegions: [...prev_excluded, arg0_region_key],
          selectedRegions: prev_selected.filter((arg0_r) => arg0_r !== arg0_region_key),
        }
      }

      //Default tri-state cycle: neutral -> include (green) -> exclude (red) -> neutral
      if (is_selected) {
        return {
          ...arg0_prev,
          excludedRegions: is_excluded ? prev_excluded : [...prev_excluded, arg0_region_key],
          selectedRegions: prev_selected.filter((arg0_r) => arg0_r !== arg0_region_key),
        }
      }
      if (is_excluded) {
        return {
          ...arg0_prev,
          excludedRegions: prev_excluded.filter((arg0_r) => arg0_r !== arg0_region_key),
        }
      }
      return {
        ...arg0_prev,
        selectedRegions: [...prev_selected, arg0_region_key],
      }
    })
  }, [set_stadester_config])

  useEffect(() => {
    set_disambiguation_state(null)
  }, [is_drawing, props.activeLayerId, projection])

  useEffect(() => {
    let updateViewportDims = () => {
      let el = container_ref.current
      let next_h = el && el.clientHeight > 0 ? Math.round(el.clientHeight) : getAppViewportSize().height
      let next_w = el && el.clientWidth > 0 ? Math.round(el.clientWidth) : getAppViewportSize().width
      set_viewport_dims((arg0_prev) => {
        if (Math.abs(arg0_prev.width - next_w) <= 2 && Math.abs(arg0_prev.height - next_h) <= 2)
          return arg0_prev
        return { height: next_h, width: next_w }
      })
    }

    updateViewportDims()
    let ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateViewportDims) : null
    if (ro && container_ref.current)
      ro.observe(container_ref.current)
    window.addEventListener('resize', updateViewportDims)

    return () => {
      if (ro)
        ro.disconnect()
      window.removeEventListener('resize', updateViewportDims)
    }
  }, [])

  let active_layer_obj: any = null
  if (props.activeLayerId && props.dataLayers) {
    active_layer_obj = props.dataLayers[props.activeLayerId] || null
    if (!active_layer_obj && props.activeLayerId.includes('.')) {
      let parent_id = props.activeLayerId.split('.')[0]
      let parent = props.dataLayers[parent_id]
      if (parent && parent.sub_layers)
        active_layer_obj = parent.sub_layers.find((arg0_sub: any) => arg0_sub.id === props.activeLayerId) || null
    }
  }
  let is_rsna_active = Boolean(active_layer_obj?.type === 'vector.rsna')
  let checkRequiredMapFonts = () => {
    if (typeof document === 'undefined' || !document.fonts || typeof document.fonts.check !== 'function')
      return true
    try {
      return (
        document.fonts.check('600 14px "Karla"', 'London') &&
        document.fonts.check('italic 600 14px "Karla"', 'Lake Chad') &&
        document.fonts.check('600 14px "Karla"', 'Āčōśț') &&
        document.fonts.check('italic 600 14px "Karla"', 'Āčōśț')
      )
    } catch {
      return document.fonts.status === 'loaded'
    }
  }
  let [fonts_ready, set_fonts_ready] = useState<boolean>(() => checkRequiredMapFonts())
  let [font_version, set_font_version] = useState<number>(0)

  useEffect(() => {
    if (typeof document === 'undefined' || !document.fonts)
      return
    let cancelled = false
    let markReady = () => {
      if (cancelled)
        return
      set_fonts_ready(true)
      set_font_version((arg0_v) => arg0_v + 1)
    }
    let handleLoadingDone = () => {
      if (!cancelled)
        set_font_version((arg0_v) => arg0_v + 1)
    }
    if (typeof document.fonts.addEventListener === 'function')
      document.fonts.addEventListener('loadingdone', handleLoadingDone)

    let fallback_timer: ReturnType<typeof setTimeout> | null = null
    if (!checkRequiredMapFonts()) {
      fallback_timer = setTimeout(markReady, 2000)
      Promise.all([
        document.fonts.load('600 14px "Karla"', 'London').catch(() => []),
        document.fonts.load('700 14px "Karla"', 'London').catch(() => []),
        document.fonts.load('italic 600 14px "Karla"', 'Lake Chad').catch(() => []),
        document.fonts.load('600 14px "Karla"', 'Āčōśț').catch(() => []),
        document.fonts.load('italic 600 14px "Karla"', 'Āčōśț').catch(() => []),
      ])
        .then(markReady)
        .catch(markReady)
    } else if (!fonts_ready) {
      markReady()
    }
    return () => {
      cancelled = true
      if (fallback_timer)
        clearTimeout(fallback_timer)
      if (typeof document.fonts.removeEventListener === 'function')
        document.fonts.removeEventListener('loadingdone', handleLoadingDone)
    }
  }, [])

  let view_state_mgmt = useMapViewState({
    allCamerasRef: props.allCamerasRef,
    cameraStateRef: props.cameraStateRef,
    heightmapConfig: heightmap_config,
    initialCamera: props.initialCamera,
    onCameraCommit: props.onCameraCommit,
    projection,
    registerCameraSetter: props.registerCameraSetter,
  })
  let {
    cameraTilt: camera_tilt,
    effectiveViewState: effective_view_state,
    handleResetView: raw_handle_reset_view,
    handleViewStateChange: handle_view_state_change,
    isPositionLocked: is_position_locked,
    projViewStates: proj_view_states,
    setProjViewStates: set_proj_view_states,
    views,
  } = view_state_mgmt

  let border_dataset = historical_borders_config?.dataset || (props.activeLayerId && props.activeLayerId.includes('border') ? props.activeLayerId : 'dejure_borders')
  let is_historical_borders_active = Boolean(
    historical_borders_config?.enabled ||
    props.historicalBordersEnabled ||
    props.activeLayerId === 'dejure_borders' ||
    props.activeLayerId === 'defacto_borders' ||
    props.activeLayerId === 'statistical_borders' ||
    props.activeLayerId === 'simplified_borders' ||
    props.activeLayerId === 'detailed_borders' ||
    (props.activeLayerId && props.activeLayerId.includes('border')) ||
    map_modes.find((arg0_m) => arg0_m.id === 'historical_borders')?.active
  )
  let is_subadmin_borders_active = Boolean(
    is_historical_borders_active && isSubadminBorderDatasetId(border_dataset)
  )

  let current_zoom = Number((effective_view_state as any)?.zoom ?? (proj_view_states[projection] as any)?.zoom ?? 1.5)
  let is_land_surface_enabled = Boolean(
    props.activeLayerId === 'land_surface' ||
    props.enabledRasterIds?.includes('land_surface')
  )
  let is_hollinger_vec_active = Boolean(is_land_surface_enabled && props.landSurfaceMode === 'vector')
  let viewport_bbox = useMemo<[number, number, number, number] | undefined>(() => {
    if (!is_historical_borders_active && !is_hollinger_vec_active)
      return undefined

    let vp_el = container_ref.current
    let vp_h = Math.max(1, vp_el?.clientHeight || viewport_dims.height)
    let vp_w = Math.max(1, vp_el?.clientWidth || viewport_dims.width)
    let vs: any = effective_view_state || proj_view_states[projection] || {}

    if (projection === 'Mercator') {
      try {
        let merc_vp = new WebMercatorViewport({
          bearing: Number(vs.bearing ?? 0),
          height: vp_h,
          latitude: Math.max(-85, Math.min(85, Number(vs.latitude ?? 20))),
          longitude: Number(vs.longitude ?? 0),
          pitch: Math.max(0, Math.min(60, Number(vs.pitch ?? 0))),
          width: vp_w,
          zoom: Math.max(0, current_zoom),
        })
        let norm_merc = normaliseViewportBBox(merc_vp.getBounds())
        if (norm_merc)
          return norm_merc
      } catch {}
    }

    if (deck_ref.current) {
      try {
        let deck_inst = deck_ref.current?.deck || deck_ref.current
        let vp = deck_inst?.getViewports ? deck_inst.getViewports()[0] : null
        if (vp && typeof vp.getBounds === 'function') {
          let norm_vp = normaliseViewportBBox(vp.getBounds())
          if (norm_vp)
            return norm_vp
        }
      } catch {}
    }

    let cx = Number(vs.longitude ?? (Array.isArray(vs.target) ? vs.target[0] : 0))
    let cy = Number(vs.latitude ?? (Array.isArray(vs.target) ? vs.target[1] : 0))
    if (projection === 'EqualEarth' && Array.isArray(vs.target)) {
      let inv = invertEqualEarth(cx, cy)
      cx = Number.isFinite(inv[0]) ? inv[0] : 0
      cy = Number.isFinite(inv[1]) ? inv[1] : 0
    }
    cx = ((((cx + 180)%360) + 360)%360) - 180

    let aspect_h = Math.max(1, vp_h/vp_w)
    let span_lng = Math.min(180, 360/Math.pow(2, Math.max(0, current_zoom)))
    let span_lat = Math.min(90, (180*aspect_h)/Math.pow(2, Math.max(0, current_zoom)))
    return normaliseViewportBBox([cx - span_lng, cy - span_lat, cx + span_lng, cy + span_lat]) || [-180, -90, 180, 90]
  }, [is_historical_borders_active, is_hollinger_vec_active, projection, proj_view_states, effective_view_state, current_zoom, viewport_dims])

  let historical_borders_result = useHistoricalBorders(
    props.activeLayerId,
    timeline_year || 1950,
    is_historical_borders_active,
    border_dataset,
    {
      bbox: viewport_bbox,
      isMobile: is_mobile,
      isOgCapture: Boolean(props.isOgCapture),
      isPlaying: is_playing,
      playbackSpeed: playback_speed,
      playbackYearsPerSec: playback_years_per_sec,
      projection,
      snapToKeyframes: snap_to_keyframes,
      strokeColor: historical_borders_config?.strokeColor,
      unifiedTiers: historical_borders_config?.unifiedTiers,
      zoom: current_zoom,
    }
  )

  let close_panels_side_effect_ref = useRef<((arg0_closed: FloatingInfoPanelItem[], arg1_remaining: FloatingInfoPanelItem[]) => void) | null>(null)
  let floating_panels = useFloatingInfoPanels({
    bordersData: historical_borders_result.bordersData,
    escapeDisabled: Boolean(disambiguation_state),
    onClosePanels: (arg0_closed, arg1_remaining) => {
      if (close_panels_side_effect_ref.current)
        close_panels_side_effect_ref.current(arg0_closed, arg1_remaining)
    },
  })

  let hollinger_vector = useHollingerVector({
    bbox: viewport_bbox,
    enabled: is_hollinger_vec_active,
    isPlaying: is_playing,
    projection,
    snapToKeyframes: snap_to_keyframes,
    timelineYear: timeline_year ?? 1950,
    zoom: current_zoom,
  })

  let drawing_system = useMapViewerDrawing({
    deck_ref,
    draw_points,
    is_drawing,
    is_editing_shape,
    is_mobile,
    on_add_draw_point,
    on_cancel_draw,
    on_delete_draw_point,
    on_delete_last_draw_point,
    on_finish_draw,
    on_insert_draw_point,
    on_move_draw_point,
    on_set_cursor_lng_lat,
    projection,
  })
  let {
    dragged_vertex_idx,
    dragged_vertex_idx_ref,
    handleDoubleClickCapture,
    handleMapClick,
    handlePointerDownCapture,
    handleTouchStartCapture,
    hovered_vertex_idx,
    suppress_post_draw_click_until_ref,
  } = drawing_system

  useEffect(() => {
    set_hovered_city(null)
    set_hovered_city_pos(null)
  }, [stadester_config?.enabled, props.activeLayerId, map_modes, projection])

  let clearance = useMapClearance({
    analyticsOpen: analytics_open,
    flyoutOpen: flyout_open,
    mapModes: map_modes,
    uiVisible: ui_visible,
  })
  let {
    colourbarClearance: colourbar_clearance,
    effectiveMapmodesBottom: effective_mapmodes_bottom,
    mapmodesBounds: mapmodes_bounds,
    mapmodesClearance: mapmodes_clearance,
    mapmodesHeight: mapmodes_height,
    mapmodesTakenRight: mapmodes_taken_right,
    mapmodesWidth: mapmodes_width,
    timelineBounds: timeline_bounds,
    timelineClearance: timeline_clearance,
    topRightTaken: top_right_taken,
    topbarClearance: topbar_clearance,
  } = clearance

  safe_handle_view_state_change = useCallback(
    (arg0_e: any) => {
      let e = arg0_e
      if (dragged_vertex_idx_ref.current !== null)
        return
      handle_view_state_change(e)
    },
    [dragged_vertex_idx_ref, handle_view_state_change]
  )

  let details_nav = useMapViewerDetailsNav({
    custom_vector_features,
    custom_vector_visible,
    deck_ref,
    drawn_polygon_feature,
    historical_borders_result,
    is_drawing,
    on_add_country,
    on_clear_countries,
    on_clear_drawn_polygon,
    on_close_city_details,
    on_close_panel: floating_panels.closePanel,
    on_edit_polygon,
    on_open_city_panel: floating_panels.openCityPanel,
    on_open_country_panel: floating_panels.openCountryPanel,
    on_select_city,
    on_select_country,
    on_toggle_country,
    proj_view_states,
    projection,
    selected_city,
    selected_city_key,
    selected_countries,
    selected_country,
    set_proj_view_states,
    storage_sync_nonce: props.storageSyncNonce,
    timeline_year,
  })
  let {
    active_panel_type,
    center_on_coordinates,
    handle_clear_polygon,
    handle_close_all_details,
    handle_edit_polygon,
    handle_map_select_city,
    handle_select_city_from_country,
    handle_select_country_from_city,
    selected_historical_feature,
    set_active_panel_type,
    set_nav_history,
    set_selected_historical_anchor_coord,
    set_selected_historical_anchor_screen,
    set_selected_historical_feature,
  } = details_nav

  let [internal_basemap, set_internal_basemap] = useState<string>(MAP_CONFIG.basemapLayers[0]?.id || 'dark')
  let [internal_show_graticule, set_internal_show_graticule] = useState(true)
  let [internal_show_tooltips, set_internal_show_tooltips] = useState(true)
  let basemap = (props.basemap !== undefined) ? props.basemap : internal_basemap
  let handle_internal_set_basemap = useCallback<React.Dispatch<React.SetStateAction<string>>>((arg0_next) => {
    set_internal_basemap((arg0_prev_bm) => {
      let resolved_next = (typeof arg0_next === 'function') ? arg0_next(arg0_prev_bm) : arg0_next
      if (set_historical_borders_config) {
        set_historical_borders_config((arg0_prev) => {
          if (arg0_prev.hasCustomStrokeColor)
            return arg0_prev
          let next_stroke = getDefaultBorderColourForBasemap(resolved_next, arg0_prev.strokeColor)
          if (arg0_prev.strokeColor && arg0_prev.strokeColor.toLowerCase() === next_stroke.toLowerCase())
            return arg0_prev
          return { ...arg0_prev, strokeColor: next_stroke }
        })
      }
      return resolved_next
    })
  }, [set_historical_borders_config])
  let set_basemap = props.setBasemap || handle_internal_set_basemap
  let show_graticule = (props.showGraticule !== undefined) ? props.showGraticule : internal_show_graticule
  let set_show_graticule = props.setShowGraticule || set_internal_show_graticule
  let show_tooltips = (props.showTooltips !== undefined) ? props.showTooltips : internal_show_tooltips
  let set_show_tooltips = props.setShowTooltips || set_internal_show_tooltips
  let [inspect_state, set_inspect_state] = useState<{ data: InspectionData | null; layerId: string | null }>({
    data: null,
    layerId: null,
  })
  let [selected_raster_legend_id, set_selected_raster_legend_id] = useState<string | null>(null)
  let handle_select_legend_item = useCallback((arg0_selection: PaginatedLegendSelection | null) => {
    if (!arg0_selection) {
      set_selected_raster_legend_id(null)
      return
    }
    if (arg0_selection.dataLayerId)
      set_selected_raster_legend_id(arg0_selection.dataLayerId)
  }, [])
  let cursor_pos_val_ref = useRef<{ x: number; y: number } | null>(null)
  let cursor_pos_listeners_ref = useRef<Set<(arg0_pos: { x: number; y: number } | null) => void>>(new Set())
  let cursor_pos_store_ref = useRef<CursorPosStore | null>(null)
  if (!cursor_pos_store_ref.current) {
    cursor_pos_store_ref.current = {
      get: () => cursor_pos_val_ref.current,
      set: (arg0_next) => {
        cursor_pos_val_ref.current = arg0_next
        cursor_pos_listeners_ref.current.forEach((arg0_fn) => arg0_fn(arg0_next))
      },
      subscribe: (arg0_fn) => {
        cursor_pos_listeners_ref.current.add(arg0_fn)
        return () => {
          cursor_pos_listeners_ref.current.delete(arg0_fn)
        }
      },
    }
  }
  let cursor_pos_store = cursor_pos_store_ref.current
  let set_cursor_pos = cursor_pos_store.set

  let rsna_ui = useRsnaInteraction({
    activeLayer: active_layer_obj,
    deckRef: deck_ref,
    isPlaying: is_playing,
    isRsnaActive: is_rsna_active,
    onChangeRsnaConfig: props.onChangeRsnaConfig,
    onOpenRsnaPanel: floating_panels.openRsnaPanel,
    projViewStates: proj_view_states,
    projection,
    rsnaConfig: props.rsnaConfig,
    setCursorPos: set_cursor_pos,
    timelineYear: timeline_year || 1950,
  })
  let effective_rsna_cfg = rsna_ui.effectiveRsnaConfig
  let handle_map_rsna_indicator_raw = rsna_ui.handleMapRsnaIndicator
  let on_change_year = props.onChangeYear
  let on_select_layer = props.onSelectLayer
  let rsna_result = rsna_ui.rsnaResult
  let pending_rsna_map_indicator_ref = useRef<{
    bucket: string
    indicator: string
    options?: MapRsnaIndicatorOptions
    source?: RsnaConfig['source']
  } | null>(null)

  useEffect(() => {
    if (!is_rsna_active || !pending_rsna_map_indicator_ref.current)
      return
    let timer_id = setTimeout(() => {
      let pending = pending_rsna_map_indicator_ref.current
      if (pending) {
        pending_rsna_map_indicator_ref.current = null
        handle_map_rsna_indicator_raw(pending.bucket, pending.indicator, pending.source, pending.options)
      }
    }, 0)
    return () => clearTimeout(timer_id)
  }, [handle_map_rsna_indicator_raw, is_rsna_active, props.activeLayerId])

  let handle_map_rsna_indicator_with_layer = useCallback((
    arg0_bucket: string,
    arg1_indicator: string,
    arg2_source?: RsnaConfig['source'],
    arg3_options?: MapRsnaIndicatorOptions
  ) => {
    let resolved_domain: [number, number] | null = null
    if (
      Array.isArray(arg3_options?.yearDomain) &&
      arg3_options.yearDomain.length === 2 &&
      Number.isFinite(arg3_options.yearDomain[0]) &&
      Number.isFinite(arg3_options.yearDomain[1])
    ) {
      resolved_domain = [
        Math.min(arg3_options.yearDomain[0], arg3_options.yearDomain[1]),
        Math.max(arg3_options.yearDomain[0], arg3_options.yearDomain[1]),
      ]
    } else if (rsna_result.catalog?.groups) {
      let group_lists = Object.values(rsna_result.catalog.groups) as any[][]
      for (let i = 0; i < group_lists.length && !resolved_domain; i++) {
        let arr = group_lists[i]
        if (!Array.isArray(arr))
          continue
        let tbl = arr.find((arg0_t) => arg0_t?.id === arg0_bucket)
        if (!tbl)
          continue
        let ind = Array.isArray(tbl.indicators) ? tbl.indicators.find((arg0_i: any) => arg0_i?.id === arg1_indicator) : null
        let raw_dom = (Array.isArray(ind?.year_domain) && ind.year_domain.length === 2)
          ? ind.year_domain
          : (Array.isArray(tbl.year_domain) && tbl.year_domain.length === 2 ? tbl.year_domain : null)
        if (raw_dom && Number.isFinite(Number(raw_dom[0])) && Number.isFinite(Number(raw_dom[1])))
          resolved_domain = [Math.min(Number(raw_dom[0]), Number(raw_dom[1])), Math.max(Number(raw_dom[0]), Number(raw_dom[1]))]
      }
    }

    if (resolved_domain && on_change_year) {
      let cur_yr = Math.round(timeline_year || 1950)
      if (cur_yr < resolved_domain[0])
        on_change_year(resolved_domain[0])
      else if (cur_yr > resolved_domain[1])
        on_change_year(resolved_domain[1])
    }

    if (!is_rsna_active && on_select_layer) {
      let target_layer_id = 'rsna_explorer'
      if (arg2_source === 'global_collaboratory' || arg0_bucket.startsWith('GC_'))
        target_layer_id = 'rsna_global_collaboratory'
      else if (arg2_source === 'wid' || arg0_bucket.startsWith('WID_'))
        target_layer_id = 'rsna_wid'
      else if (arg2_source === 'br_mitchell')
        target_layer_id = 'rsna_br_mitchell'

      pending_rsna_map_indicator_ref.current = {
        bucket: arg0_bucket,
        indicator: arg1_indicator,
        options: arg3_options,
        source: arg2_source,
      }
      on_select_layer(target_layer_id)
      return
    }
    handle_map_rsna_indicator_raw(arg0_bucket, arg1_indicator, arg2_source, arg3_options)
  }, [handle_map_rsna_indicator_raw, is_rsna_active, on_change_year, on_select_layer, rsna_result.catalog, timeline_year])

  let [land_geo_json, set_land_geo_json] = useState<any>(() => cached_land_geo_json)
  let [country_features, set_country_features] = useState<CountryFeature[]>([])
  let needs_land_geo_json = basemap === 'none' || projection === 'EqualEarth'
  let needs_country_features = Boolean(
    countries_mode ||
    !is_historical_borders_active ||
    (props.initialSelectedCountryKeys && props.initialSelectedCountryKeys.length > 0)
  )

  useEffect(() => {
    if (!needs_land_geo_json || land_geo_json)
      return
    let cancelled = false
    if (!land_geo_json_promise) {
      land_geo_json_promise = fetch('/data/ne_50m_land.geojson')
        .then((arg0_r) => arg0_r.json())
        .then((arg0_data) => {
          cached_land_geo_json = arg0_data
          return arg0_data
        })
        .catch((arg0_err) => {
          land_geo_json_promise = null
          console.error('Failed to load land geojson:', arg0_err)
          return null
        })
    }
    void land_geo_json_promise.then((arg0_data) => {
      if (!cancelled && arg0_data)
        set_land_geo_json(arg0_data)
    })
    return () => {
      cancelled = true
    }
  }, [land_geo_json, needs_land_geo_json])

  useEffect(() => {
    if (!needs_country_features || country_features.length > 0)
      return
    let cancelled = false
    void loadCountriesGeoJson().then((arg0_feats) => {
      if (!cancelled && arg0_feats.length > 0)
        set_country_features(arg0_feats)
    })
    return () => {
      cancelled = true
    }
  }, [country_features.length, needs_country_features])

  equal_earth_land_geo_json = useMemo(() => {
    if (projection !== 'EqualEarth' || !land_geo_json)
      return null
    if (cached_equal_earth_land_geo_json)
      return cached_equal_earth_land_geo_json
    try {
      cached_equal_earth_land_geo_json = {
        features: land_geo_json.features.map((arg0_f: any) => ({
          ...arg0_f,
          geometry: transformGeometryToEqualEarth(arg0_f.geometry),
        })),
        type: 'FeatureCollection',
      }
      return cached_equal_earth_land_geo_json
    } catch {
      return land_geo_json
    }
  }, [land_geo_json, projection])

  graticule_paths = useMemo(() => {
    if (projection === 'EqualEarth')
      return generateEqualEarthGraticule(10, 20)

    let lat_interval = MAP_CONFIG.mapDefines?.graticule?.latInterval || 10
    let lng_interval = MAP_CONFIG.mapDefines?.graticule?.lngInterval || 20
    let paths_array: { path: [number, number][] }[] = []

    for (let i = -80; i <= 80; i += lat_interval) {
      let local_line: [number, number][] = []
      for (let x = -180; x <= 180; x += 5)
        local_line.push([x, i])
      paths_array.push({ path: local_line })
    }

    for (let i = -180; i <= 180; i += lng_interval) {
      let local_line: [number, number][] = []
      for (let x = -85; x <= 85; x += 5)
        local_line.push([i, x])
      paths_array.push({ path: local_line })
    }

    return paths_array
  }, [projection])

  let effective_country_features = useMemo(() => {
    if (is_historical_borders_active && !is_subadmin_borders_active && historical_borders_result.bordersData?.features && historical_borders_result.bordersData.features.length > 0)
      return historical_borders_result.bordersData.features as unknown as CountryFeature[]
    return country_features
  }, [is_historical_borders_active, is_subadmin_borders_active, historical_borders_result.bordersData, country_features])

  let last_applied_country_nonce_ref = useRef<number>(-1)
  let country_keys_nonce = props.selectedCountryKeysNonce ?? 0
  useEffect(() => {
    if (last_applied_country_nonce_ref.current === country_keys_nonce)
      return
    if (!props.initialSelectedCountryKeys || props.initialSelectedCountryKeys.length === 0) {
      last_applied_country_nonce_ref.current = country_keys_nonce
      return
    }
    let pool = effective_country_features.length > 0 ? effective_country_features : country_features
    if (pool.length === 0 || !on_add_country)
      return
    last_applied_country_nonce_ref.current = country_keys_nonce
    let wanted = new Set(props.initialSelectedCountryKeys.map((arg0_k) => arg0_k.toLowerCase().trim()))
    for (let i = 0; i < pool.length; i++) {
      let feat = pool[i]
      let iso = String(feat.properties?.iso_a3 || '').toLowerCase().trim()
      let name = String(feat.properties?.name || '').toLowerCase().trim()
      let fid = (feat.id !== undefined && feat.id !== null) ? String(feat.id).replace(/^naissance_/, '').toLowerCase().trim() : ''
      if ((iso && wanted.has(iso)) || (name && wanted.has(name)) || (fid && wanted.has(fid)))
        on_add_country(feat)
    }
  }, [country_features, country_keys_nonce, effective_country_features, on_add_country, props.initialSelectedCountryKeys])

  let selected_legend_raster_entry: ActiveRasterRenderEntry | null = null
  if (
    !rendered_canvas &&
    !is_rsna_active &&
    selected_raster_legend_id &&
    Array.isArray(props.activeRasterEntries)
  ) {
    selected_legend_raster_entry = props.activeRasterEntries.find(
      (arg0_e) => arg0_e.layerId === selected_raster_legend_id
    ) || null
  }
  let is_tooltip_primary = Boolean(
    !selected_legend_raster_entry ||
    selected_legend_raster_entry.layerId === props.activeLayerId
  )
  let tooltip_layer_id = selected_legend_raster_entry
    ? selected_legend_raster_entry.layerId
    : (props.activeLayerId || null)
  let set_inspect_data = useCallback<React.Dispatch<React.SetStateAction<InspectionData | null>>>((arg0_next) => {
    set_inspect_state((arg0_prev) => {
      let next_data = (typeof arg0_next === 'function') ? arg0_next(arg0_prev.data) : arg0_next
      let next_layer_id = next_data ? tooltip_layer_id : null
      if (arg0_prev.data === next_data && arg0_prev.layerId === next_layer_id)
        return arg0_prev
      return {
        data: next_data,
        layerId: next_layer_id,
      }
    })
  }, [tooltip_layer_id])

  let inspect_data = (inspect_state.data && inspect_state.layerId === tooltip_layer_id)
    ? inspect_state.data
    : null
  let tooltip_layer_obj = is_tooltip_primary
    ? active_layer_obj
    : (selected_legend_raster_entry?.layer || active_layer_obj)
  let tooltip_raster = is_tooltip_primary
    ? raster
    : (selected_legend_raster_entry?.raster || null)
  let tooltip_visual_state = (tooltip_layer_id && props.rasterStates)
    ? props.rasterStates[tooltip_layer_id]
    : undefined
  let tooltip_clip_max = is_tooltip_primary
    ? clip_max
    : Boolean(tooltip_visual_state?.clipMax)
  let tooltip_opacity = is_tooltip_primary
    ? opacity
    : selected_legend_raster_entry?.opacity
  let tooltip_breaks = is_tooltip_primary
    ? breaks
    : selected_legend_raster_entry?.breaks
  let tooltip_min_val = is_tooltip_primary
    ? min_val
    : selected_legend_raster_entry?.minVal
  let tooltip_max_val = is_tooltip_primary
    ? max_val
    : selected_legend_raster_entry?.maxVal
  let tooltip_raster_version = is_tooltip_primary
    ? raster_version
    : selected_legend_raster_entry?.rasterVersion
  let tooltip_variable_selectors = is_tooltip_primary
    ? props.activeVariableSelectors
    : tooltip_visual_state?.variableSelectors

  let is_categorical_or_triphase = Boolean(
    tooltip_layer_obj?.legend?.type === 'categorical' ||
    tooltip_layer_obj?.legend?.type === 'land_surface_triphase'
  )
  let is_country_isolated = Boolean(
    countries_mode &&
    selected_countries &&
    selected_countries.length > 0 &&
    country_stats &&
    country_stats.validCount > 0 &&
    Number.isFinite(country_stats.min) &&
    Number.isFinite(country_stats.max)
  )
  let is_land_surface_vector = Boolean(
    tooltip_layer_id === 'land_surface' &&
    props.landSurfaceMode === 'vector' &&
    hollinger_vector.meshData
  )
  let is_raster_displayed = Boolean(
    !is_rsna_active &&
    !is_land_surface_vector &&
    hasRasterPixelData(tooltip_raster) &&
    (tooltip_opacity === undefined || tooltip_opacity > 0)
  )
  let sample_max_val: number | undefined
  let sample_min_val: number | undefined
  if (is_categorical_or_triphase) {
    sample_max_val = undefined
    sample_min_val = undefined
  } else if (is_country_isolated && is_tooltip_primary) {
    sample_max_val = country_stats!.max
    sample_min_val = country_stats!.min
  } else if (tooltip_breaks && tooltip_breaks.length >= 2) {
    sample_max_val = Math.max(...tooltip_breaks)
    sample_min_val = Math.min(...tooltip_breaks)
  } else {
    sample_max_val = tooltip_max_val
    sample_min_val = tooltip_min_val
  }

  let hover_clickable_tier_ref = useRef<0 | 1 | 2>(0)
  let hover_raster_data_ref = useRef<boolean>(false)
  let resolve_candidate_ref = useRef<((
    arg0_candidate: MapDisambiguationCandidate,
    arg1_coord: [number, number] | null,
    arg2_screen: { x: number; y: number } | null
  ) => void) | null>(null)
  let stadester_pick_ctx_ref = useRef<{ binary_attributes?: any; pick_table?: any; points?: any[] }>({})

  let resolve_map_cursor = useCallback((arg0_is_dragging?: boolean) => {
    if (dragged_vertex_idx !== null)
      return 'grabbing'
    if (is_drawing) {
      if (hovered_vertex_idx !== null && hovered_vertex_idx >= 0)
        return 'grab'
      return is_editing_shape ? 'default' : 'crosshair'
    }
    if (arg0_is_dragging && !is_position_locked)
      return 'grabbing'
    if (hover_clickable_tier_ref.current >= 2)
      return 'crosshair'
    if (hover_clickable_tier_ref.current === 1)
      return 'pointer'
    if (hover_raster_data_ref.current)
      return 'crosshair'
    return is_position_locked ? 'default' : 'grab'
  }, [dragged_vertex_idx, hovered_vertex_idx, is_drawing, is_editing_shape, is_position_locked])

  let sync_map_cursor = useCallback(() => {
    let deck_inst = deck_ref.current?.deck || deck_ref.current
    let next_cursor = resolve_map_cursor(Boolean(deck_inst?.cursorState?.isDragging))
    let target = (
      deck_inst?.props?.parent ||
      deck_inst?.canvas ||
      container_ref.current?.querySelector('#deckgl-overlay-wrapper') ||
      container_ref.current?.querySelector('#deckgl-overlay')
    ) as HTMLElement | null
    if (target && target.style && target.style.cursor !== next_cursor)
      target.style.cursor = next_cursor
  }, [resolve_map_cursor])

  let handle_hover_clickable_tier_change = useCallback((arg0_tier: 0 | 1 | 2) => {
    if (hover_clickable_tier_ref.current !== arg0_tier) {
      hover_clickable_tier_ref.current = arg0_tier
      sync_map_cursor()
    }
  }, [sync_map_cursor])

  let handle_hover_raster_data_change = useCallback((arg0_has_data: boolean) => {
    if (hover_raster_data_ref.current !== arg0_has_data) {
      hover_raster_data_ref.current = arg0_has_data
      sync_map_cursor()
    }
  }, [sync_map_cursor])

  useEffect(() => {
    sync_map_cursor()
  }, [sync_map_cursor])

  useEffect(() => {
    if (!is_raster_displayed)
      handle_hover_raster_data_change(false)
  }, [handle_hover_raster_data_change, is_raster_displayed])

  let sampling_system = useMapViewerSampling({
    clip_max: tooltip_clip_max,
    countries_mode,
    country_features,
    custom_vector_features,
    custom_vector_visible,
    deck_ref,
    drawn_polygon_feature,
    effective_country_features,
    handleMapClick,
    historical_borders_binary: historical_borders_result.bordersData?.binary,
    historical_borders_dataset: border_dataset,
    historical_borders_features: historical_borders_result.bordersData?.features,
    is_country_isolated,
    is_drawing,
    is_editing_shape,
    is_historical_borders_active,
    is_mobile,
    is_playing,
    is_raster_displayed,
    is_rsna_active,
    is_subadmin_borders_active,
    last_pointer_type_ref,
    max_val: sample_max_val,
    min_val: sample_min_val,
    on_hover_clickable_tier_change: handle_hover_clickable_tier_change,
    on_hover_country,
    on_hover_raster_data_change: handle_hover_raster_data_change,
    on_hover_rsna_feature: rsna_ui.handleHoverRsnaTerritory,
    on_inspect,
    on_resolve_candidate: (arg0_cand, arg1_coord, arg2_screen) => {
      if (resolve_candidate_ref.current)
        resolve_candidate_ref.current(arg0_cand, arg1_coord, arg2_screen)
    },
    on_set_disambiguation: set_disambiguation_state,
    pick_radius: effective_pick_radius,
    projection,
    raster: tooltip_raster,
    rsna_features: rsna_result.geometries?.features,
    selected_countries,
    set_cursor_pos,
    set_hovered_city,
    set_hovered_city_pos,
    set_hovered_historical_feature,
    set_inspect_data,
    show_tooltips,
    stadester_enabled: Boolean(stadester_config?.enabled),
    stadester_pick_ctx_ref,
    suppress_post_draw_click_until_ref,
    t,
    unified_tiers: historical_borders_config?.unifiedTiers,
  })
  let {
    handle_click,
    handle_hover,
    hover_raf_ref,
    is_interacting_ref,
    pending_pointer_pos_ref,
    pending_touch_pos_ref,
    sample_pointer_at,
    touch_pick_raf_ref,
  } = sampling_system

  let container_events = useMapViewerContainerEvents({
    countries_mode,
    deck_ref,
    drawing_system,
    hover_raf_ref,
    hovered_city_pos,
    is_drawing,
    is_interacting_ref,
    last_pointer_type_ref,
    on_hover_clickable_tier_change: handle_hover_clickable_tier_change,
    on_hover_country,
    on_hover_raster_data_change: handle_hover_raster_data_change,
    pending_pointer_pos_ref,
    pending_touch_pos_ref,
    sample_pointer_at,
    set_cursor_pos,
    set_hovered_city,
    set_hovered_city_pos,
    set_hovered_historical_feature,
    set_inspect_data,
    show_tooltips,
    touch_pick_raf_ref,
  })
  let {
    on_pointer_cancel,
    on_pointer_down,
    on_pointer_leave,
    on_pointer_move,
    on_pointer_up,
    on_touch_cancel,
    on_touch_end,
    on_touch_move,
    on_touch_start,
  } = container_events

  handle_reset_view = useCallback(() => {
    if (getMapPositionLocked())
      return
    resetSmoothPinchState()
    syncDeckTouchState(deck_ref.current, 0)
    if (hover_raf_ref.current !== null) {
      cancelAnimationFrame(hover_raf_ref.current)
      hover_raf_ref.current = null
    }
    if (touch_pick_raf_ref.current !== null) {
      cancelAnimationFrame(touch_pick_raf_ref.current)
      touch_pick_raf_ref.current = null
    }
    pending_pointer_pos_ref.current = null
    pending_touch_pos_ref.current = null
    is_interacting_ref.current = false
    set_inspect_data(null)
    set_cursor_pos(null)
    set_hovered_city(null)
    set_hovered_city_pos(null)
    set_hovered_historical_feature(null)
    handle_hover_clickable_tier_change(0)
    handle_hover_raster_data_change(false)
    rsna_ui.clearHoveredRsna()
    raw_handle_reset_view()
  }, [handle_hover_clickable_tier_change, handle_hover_raster_data_change, hover_raf_ref, is_interacting_ref, pending_pointer_pos_ref, pending_touch_pos_ref, raw_handle_reset_view, set_inspect_data, touch_pick_raf_ref])

  useEffect(() => {
    registerLiveMapViewResetter(handle_reset_view)
    return () => {
      registerLiveMapViewResetter(null)
    }
  }, [handle_reset_view])

  useEffect(() => {
    if (!is_position_locked)
      return
    clearStuckControllerState(deck_ref.current)
    is_interacting_ref.current = false
  }, [is_interacting_ref, is_position_locked])

  elevation_spikes_data = useElevationSpikes({
    clipMax: clip_max,
    countriesMode: countries_mode,
    countryStats: country_stats,
    heightmapConfig: heightmap_config,
    invertPalette: invert_palette,
    logSigma: log_sigma,
    maxVal: max_val,
    minVal: min_val,
    palette,
    projection,
    raster,
    scaleType: scale_type,
    selectedCountries: selected_countries,
    selectedCountry: selected_country,
  })

  circle_pixel_data = useCircleOverlay({
    circleOverlayConfig: circle_overlay_config,
    clipMax: clip_max,
    countriesMode: countries_mode,
    heightmapConfig: heightmap_config,
    invertPalette: invert_palette,
    maxVal: max_val,
    minVal: min_val,
    palette,
    projection,
    raster,
    selectedCountries: selected_countries,
    selectedCountry: selected_country,
  })

  useEffect(() => {
    set_hovered_historical_feature((arg0_prev) => {
      if (!arg0_prev || !arg0_prev.properties?.is_custom || arg0_prev.properties?.is_drawn)
        return arg0_prev
      if (!custom_vector_visible || custom_vector_features.length === 0)
        return null

      let prev_id = String(arg0_prev.id || arg0_prev.properties?.id || '').replace(/^naissance_/, '')
      let still_present = custom_vector_features.some((arg0_f) => {
        let f_id = String(arg0_f.id || arg0_f.properties?.id || '').replace(/^naissance_/, '')
        return Boolean(prev_id && f_id && prev_id === f_id)
      })
      return still_present ? arg0_prev : null
    })
  }, [custom_vector_features, custom_vector_visible])

  let sovereign_adm0_cache_ref = useRef<{ data: any; slice_key: string } | null>(null)
  let needs_materialized_adm0 = floating_panels.openPanels.length > 0 || Boolean(selected_city) || Boolean(countries_mode)
  let sovereign_borders_data = useMemo(() => {
    if (!is_historical_borders_active || !historical_borders_result.bordersData)
      return null
    let bd = historical_borders_result.bordersData
    let is_unified_adm0 = Boolean(
      is_subadmin_borders_active &&
      (border_dataset === 'adm_unified_borders' || border_dataset === 'subadmin_borders') &&
      (historical_borders_config?.unifiedTiers?.adm0Visible ?? true)
    )
    if (!is_subadmin_borders_active || is_unified_adm0) {
      if (bd.binary && bd.binary.tiers[0].feat_count > 0) {
        if (!needs_materialized_adm0)
          return null
        let bin = bd.binary
        let slice_key = `${border_dataset}:${bd.tag || `${bin.year}-${bin.month}-${bin.day}`}`
        if (sovereign_adm0_cache_ref.current && sovereign_adm0_cache_ref.current.slice_key === slice_key)
          return sovereign_adm0_cache_ref.current.data
        let n0 = bin.tiers[0].feat_count
        let adm0_features: HistoricalBorderFeature[] = new Array(n0)
        for (let i = 0; i < n0; i++)
          adm0_features[i] = materializeBinaryFeature(bin, i)!
        let built = {
          count: n0,
          date: bd.date,
          domain: (historical_borders_result.domain || [-3500, 2026]) as [number, number],
          features: adm0_features,
          source: 'naissance' as const,
          year: bd.year,
        }
        sovereign_adm0_cache_ref.current = { data: built, slice_key }
        return built
      }
      if (!is_subadmin_borders_active)
        return bd
      let adm0_features = bd.features.filter(
        (arg0_f) => Number(arg0_f.properties?.adm_level) === 0 || (!arg0_f.properties?.is_subadmin && arg0_f.properties?.adm_level === undefined)
      )
      if (adm0_features.length > 0) {
        return {
          ...bd,
          count: adm0_features.length,
          features: adm0_features,
        }
      }
    }
    return null
  }, [is_historical_borders_active, is_subadmin_borders_active, border_dataset, historical_borders_config?.unifiedTiers?.adm0Visible, historical_borders_result.bordersData, historical_borders_result.domain, needs_materialized_adm0])

  let active_borders_for_stadester = useMemo(() => {
    if (!is_historical_borders_active || !historical_borders_result.bordersData)
      return null
    let bd = historical_borders_result.bordersData
    if (!is_subadmin_borders_active) {
      return bd.binary
        ? { binary: bd.binary, date: bd.date, year: bd.year }
        : bd
    }
    if (border_dataset === 'adm_unified_borders' && (historical_borders_config?.unifiedTiers?.adm0Visible ?? true)) {
      if (bd.binary && bd.binary.tiers[0].feat_count > 0)
        return { binary: bd.binary, date: bd.date, year: bd.year }
      return sovereign_borders_data
    }
    return null
  }, [
    is_historical_borders_active,
    is_subadmin_borders_active,
    border_dataset,
    historical_borders_config?.unifiedTiers?.adm0Visible,
    historical_borders_result.bordersData,
    sovereign_borders_data,
  ])
  let hovered_city_region = (stadester_config?.colorMode === 'region' || stadester_config?.colorMode === 'continent')
    ? (hovered_city?.region ? hovered_city.region.toLowerCase().trim() : null)
    : null

  let use_prefixed_national_labels = Boolean(
    is_historical_borders_active &&
    isAtlasOverlaysEnabled(historical_borders_config) &&
    historical_borders_config?.showNationalLabels &&
    historical_borders_config?.prefixedNationalLabels
  )

  let worker_result = useStadesterWorker({
    borderDataset: border_dataset,
    bordersData: active_borders_for_stadester,
    cities: stadester_cities || EMPTY_ARRAY,
    config: stadester_config,
    enableViewportStreaming: true,
    hoveredRegion: hovered_city_region,
    isInteractingRef: is_interacting_ref,
    isOgCapture: Boolean(props.isOgCapture),
    isPlaying: is_playing,
    playbackSpeed: playback_speed,
    playbackYearsPerSec: playback_years_per_sec,
    prefixedNationalLabels: use_prefixed_national_labels,
    projection,
    selectedCityKey: selected_city_key,
    viewState: proj_view_states[projection],
    viewport: viewport_dims,
    wireBuffer: stadester_wire_buffer,
    wireMeta: stadester_wire_meta,
    year: timeline_year || 1950,
  })
  let native_names_payload = useNelsonNativeNamesData(isNativeNamesActive(historical_borders_config))
  let statistical_regions_payload = useStatisticalRegionsData(
    Boolean(!is_touch_layout && overlay_graph_config?.enabled && overlay_graph_config?.showStatisticalRegions),
    overlay_graph_config?.regionPreset
  )
  let statistical_region_continent_names = useMemo<Record<string, string>>(() => ({
    africa: t.overlayGraph?.continentAfrica || 'Africa',
    asia: t.overlayGraph?.continentAsia || 'Asia',
    europe: t.overlayGraph?.continentEurope || 'Europe',
    north_america: t.overlayGraph?.continentNorthAmerica || 'North America',
    oceania: t.overlayGraph?.continentOceania || 'Oceania',
    south_america: t.overlayGraph?.continentSouthAmerica || 'South America',
  }), [t.overlayGraph])
  let pending_native_names_ready = !isNativeNamesActive(historical_borders_config) || Boolean(native_names_payload)
  let pending_raster_sig = ''
  if (Array.isArray(props.activeRasterEntries) && props.activeRasterEntries.length > 0) {
    let r_parts: string[] = []
    for (let i = 0; i < props.activeRasterEntries.length; i++) {
      let e = props.activeRasterEntries[i]
      if (!e || !e.layerId)
        continue
      if (e.layerId === 'land_surface' && props.landSurfaceMode === 'vector')
        continue
      if (String(e.layer?.type || '').startsWith('vector.'))
        continue
      let ys = e.layer?.available_years || e.layer?.years || []
      if (!e.raster || e.raster.width <= 0 || e.raster.height <= 0 || e.raster.isLodPreview || e.landMaskMissing)
        r_parts.push(`${e.layerId}:loading`)
      else if (ys.length === 0)
        r_parts.push(`${e.layerId}:static`)
      else if (typeof e.loadedYear === 'number' && Number.isFinite(e.loadedYear))
        r_parts.push(`${e.layerId}:${e.loadedYear}`)
      else
        r_parts.push(`${e.layerId}:loading`)
    }
    pending_raster_sig = r_parts.join('|')
  }
  let pending_border_meta = {
    dataset: is_historical_borders_active ? border_dataset : null,
    tag: is_historical_borders_active ? (historical_borders_result.bordersData?.tag ?? null) : null,
    year: is_historical_borders_active
      ? (historical_borders_result.bordersData?.year ?? historical_borders_result.bordersData?.binary?.year ?? null)
      : null,
  }
  let pending_stadester_meta = {
    dateKey: worker_result.renderedDateKey,
    year: worker_result.renderedYear,
  }
  let border_render_meta_ref = useRef<{ dataset: string | null; tag: string | null; year: number | null }>({
    dataset: null,
    tag: null,
    year: null,
  })
  let native_names_render_meta_ref = useRef<boolean>(false)
  let raster_render_meta_ref = useRef<string>('')
  let stadester_render_meta_ref = useRef<{ dateKey: string | null; year: number | null }>({
    dateKey: null,
    year: null,
  })
  let committed_map_rev_ref = useRef<number>(0)
  let expected_stadester_date = resolveStadesterDateQuery(timeline_year || 1950, is_playing, playback_speed)
  let expected_stadester_max_cities = (stadester_config?.maxCities !== undefined) ? stadester_config.maxCities : 4000
  let max_cities_matches = (
    worker_result.renderedMaxCities === null ||
    worker_result.renderedMaxCities === expected_stadester_max_cities ||
    worker_result.renderedMaxCities >= expected_stadester_max_cities
  )
  let worker_rendered_target = Boolean(
    worker_result.hasResult &&
    !worker_result.isCalculating &&
    worker_result.renderedYear === expected_stadester_date.year &&
    (worker_result.renderedDateKey === null || worker_result.renderedDateKey === expected_stadester_date.dateKey) &&
    max_cities_matches
  )
  if (frame_sync_pending_ref) {
    if (!stadester_config?.enabled || worker_rendered_target) {
      frame_sync_pending_ref.current = false
    } else {
      frame_sync_pending_ref.current = Boolean(
        stadester_is_loading ||
        worker_result.isCalculating ||
        !worker_result.hasResult ||
        worker_result.renderedYear !== expected_stadester_date.year ||
        (worker_result.renderedDateKey !== null && worker_result.renderedDateKey !== expected_stadester_date.dateKey) ||
        !max_cities_matches ||
        (stadester_wire_meta !== null && stadester_wire_meta !== undefined && stadester_wire_meta.year !== expected_stadester_date.year)
      )
    }
  }
  if (typeof window !== 'undefined') {
    let win_any = window as any
    let og_layers_loaded = Boolean(win_any.__layersLoaded)
    let is_hollinger_vec_mode = Boolean(props.activeLayerId === 'land_surface' && props.landSurfaceMode === 'vector')
    let is_raster_layer_needed = Boolean(
      props.activeLayerId &&
      props.activeLayerId !== 'default_basemap' &&
      active_layer_obj?.type !== 'vector.basemap' &&
      !is_rsna_active &&
      !is_hollinger_vec_mode
    )
    let og_legend_ready = !active_layer_obj || (win_any.__legendSyncedLayerId === props.activeLayerId)
    let og_raster_ready = !is_raster_layer_needed || Boolean(
      !props.isLoadingRaster &&
      raster &&
      raster.width > 0 &&
      raster.height > 0 &&
      !raster.isLodPreview &&
      win_any.__rasterLoadedLayerId === props.activeLayerId &&
      !win_any.__rasterMorphPending
    )
    let og_borders_ready = !is_historical_borders_active || Boolean(
      !historical_borders_result.isLoading &&
      historical_borders_result.bordersData
    )
    let stadester_point_count = worker_result.binaryAttributes?.length ?? worker_result.points.length
    let stadester_labels_enabled = Boolean(stadester_config?.enabled && stadester_config?.showLabels !== false)
    let og_stadester_labels_ready = !stadester_labels_enabled || stadester_point_count === 0 || worker_result.labels.length > 0
    let expected_stadester_min_pop = Math.max(0.01, stadester_config?.minPop ?? 0)
    let og_stadester_wire_matches = (
      stadester_wire_meta === null ||
      stadester_wire_meta === undefined ||
      (
        stadester_wire_meta.year === expected_stadester_date.year &&
        Math.abs((stadester_wire_meta.minPop ?? 0) - expected_stadester_min_pop) < 1
      )
    )
    let og_stadester_ready = !stadester_config?.enabled || Boolean(
      og_layers_loaded &&
      worker_rendered_target &&
      !stadester_is_loading &&
      !worker_result.isViewportStreamPending &&
      !worker_result.isBordersPending &&
      og_stadester_labels_ready &&
      og_stadester_wire_matches
    )
    let og_rsna_ready = !is_rsna_active || Boolean(
      !rsna_result.isLoading &&
      rsna_result.slice &&
      rsna_result.geometries
    )
    let og_hollinger_vec_ready = !is_hollinger_vec_active || Boolean(
      !hollinger_vector.isLoading &&
      hollinger_vector.meshData
    )
    let og_land_mask_ready = !props.landMaskNeeded || Boolean(
      !props.landMaskLoading &&
      props.landMask
    )
    let active_basemap_tile_count = 0
    let active_basemap_loaded_count = 0
    let og_basemap_ready = (basemap === 'none' || projection === 'EqualEarth')
      ? Boolean(projection === 'EqualEarth' ? equal_earth_land_geo_json : land_geo_json)
      : false
    if (basemap !== 'none' && projection !== 'EqualEarth') {
      let deck_inst_cur = (deck_ref.current as any)?.deck
      let managed_layers_cur = deck_inst_cur?.layerManager?.getLayers?.()
      let tile_layer_cur = Array.isArray(managed_layers_cur)
        ? managed_layers_cur.find((arg0_l: any) =>
            arg0_l &&
            typeof arg0_l.id === 'string' &&
            arg0_l.id.startsWith('esri-basemap-') &&
            Boolean(arg0_l.state?.tileset)
          )
        : null
      if (tile_layer_cur?.state?.tileset) {
        let cur_tileset = tile_layer_cur.state.tileset
        let cur_sel = Array.isArray(cur_tileset.selectedTiles) ? cur_tileset.selectedTiles : []
        active_basemap_tile_count = cur_sel.length
        for (let i = 0; i < cur_sel.length; i++) {
          if (cur_sel[i]?.isLoaded)
            active_basemap_loaded_count++
        }
        og_basemap_ready = Boolean(cur_sel.length > 0 && cur_tileset.isLoaded)
      } else {
        og_basemap_ready = (win_any.__basemapViewportLoadedKey === `${projection}:${basemap}`)
      }
    }
    let needs_url_countries = Boolean(props.initialSelectedCountryKeys && props.initialSelectedCountryKeys.length > 0)
    let og_countries_ready = !countries_mode || Boolean(
      country_features.length > 0 &&
      !is_calculating_stats &&
      (!needs_url_countries || (selected_countries && selected_countries.length > 0))
    )
    let og_fonts_ready = !props.isOgCapture || fonts_ready
    let og_data_ready = Boolean(
      og_layers_loaded &&
      og_legend_ready &&
      og_fonts_ready &&
      og_raster_ready &&
      og_borders_ready &&
      og_stadester_ready &&
      og_rsna_ready &&
      og_hollinger_vec_ready &&
      og_land_mask_ready &&
      og_countries_ready
    )

    win_any.__borderDataset = is_historical_borders_active ? border_dataset : null
    win_any.__borderRenderedDate = is_historical_borders_active
      ? (historical_borders_result.bordersData?.date ?? null)
      : null
    win_any.__borderRenderedTimestamp = is_historical_borders_active
      ? (historical_borders_result.bordersData?.binary?.timestamp ?? null)
      : null
    win_any.__borderRenderedYear = is_historical_borders_active
      ? (historical_borders_result.bordersData?.year ?? historical_borders_result.bordersData?.binary?.year ?? null)
      : null
    if (is_render_driver) {
      let all_active_rasters_present = !Array.isArray(props.activeRasterEntries) || props.activeRasterEntries.every(
        (arg0_e) => Boolean(arg0_e?.raster && arg0_e.raster.width > 0 && arg0_e.raster.height > 0 && !arg0_e.raster.isLodPreview)
      )
      win_any.__renderDriverStatus = {
        borderTag: is_historical_borders_active
          ? (historical_borders_result.bordersData?.tag ?? null)
          : null,
        borderValidFromTs: is_historical_borders_active
          ? (historical_borders_result.bordersData?.binary?.valid_from_ts ?? null)
          : null,
        borderValidUntilTs: is_historical_borders_active
          ? (historical_borders_result.bordersData?.binary?.valid_until_ts ?? null)
          : null,
        loadedRasterSig: pending_raster_sig,
        multiRasterReady: Boolean(!props.isLoadingRaster && all_active_rasters_present),
        nativeNamesReady: pending_native_names_ready,
        stadesterBordersPending: Boolean(worker_result.isBordersPending),
        stadesterExpectedYear: typeof worker_result.snappedYear === 'number'
          ? worker_result.snappedYear
          : expected_stadester_date.year,
        stadesterTimelinePending: Boolean(worker_result.isTimelinePending),
        stadesterViewportStreamPending: Boolean(worker_result.isViewportStreamPending),
      }
    } else if (win_any.__renderDriverStatus) {
      delete win_any.__renderDriverStatus
    }
    win_any.__hollingerVectorSnapYear = is_hollinger_vec_mode
      ? (hollinger_vector.snapYear ?? null)
      : null
    let expect_stadester_labels = Boolean(stadester_labels_enabled && worker_result.labels.length > 0)
    let og_commit_sig = `${props.activeLayerId || ''}:${worker_result.labels.length}:${stadester_point_count}:${fonts_ready ? 1 : 0}:${raster?.width || 0}x${raster?.height || 0}:${props.landMask?.key || ''}:${historical_borders_result.bordersData?.tag || ''}`
    if (!og_data_ready || win_any.__ogLastCommittedSig !== og_commit_sig)
      win_any.__ogFrameCommitted = false
    win_any.__ogCommitSig = og_commit_sig
    win_any.__ogExpectRaster = is_raster_layer_needed
    win_any.__ogExpectStadesterLabels = expect_stadester_labels
    win_any.__ogExpectedLabelCount = worker_result.labels.length
    win_any.__ogCaptureStatus = {
      allReady: Boolean(og_data_ready && og_basemap_ready && win_any.__ogFrameCommitted),
      basemapLoadedCount: active_basemap_loaded_count,
      basemapReady: og_basemap_ready,
      basemapTileCount: active_basemap_tile_count,
      bordersReady: og_borders_ready,
      countriesReady: og_countries_ready,
      dataReady: og_data_ready,
      deckRenderCount: win_any.__deckRenderCount || 0,
      deckRendered: Boolean(win_any.__deckRendered),
      fontsReady: og_fonts_ready,
      frameCommitted: Boolean(win_any.__ogFrameCommitted),
      hollingerVectorReady: og_hollinger_vec_ready,
      landMaskReady: og_land_mask_ready,
      layersLoaded: og_layers_loaded,
      legendReady: og_legend_ready,
      rasterReady: og_raster_ready,
      rsnaReady: og_rsna_ready,
      stadesterLabelsReady: og_stadester_labels_ready,
      stadesterReady: og_stadester_ready,
    }
    win_any.__rsnaRenderedYear = is_rsna_active ? (rsna_result.slice?.year ?? null) : null
    win_any.__stadesterCalculating = Boolean(stadester_config?.enabled && (stadester_is_loading || worker_result.isCalculating))
    win_any.__stadesterLabelCount = worker_result.labels.length
    win_any.__stadesterPointCount = worker_result.binaryAttributes?.length ?? worker_result.points.length
    win_any.__stadesterRenderedDateKey = worker_result.renderedDateKey
    win_any.__stadesterRenderedMaxCities = worker_result.renderedMaxCities
    win_any.__stadesterRenderedYear = worker_result.renderedYear
    win_any.__timelineCurrentYear = timeline_year ?? null
  }
  useEffect(() => {
    if (is_playing) {
      set_hovered_city(null)
      set_hovered_city_pos(null)
    }
  }, [is_playing])
  stadester_pick_ctx_ref.current = {
    binary_attributes: worker_result.binaryAttributes,
    pick_table: worker_result.pickTable,
    points: worker_result.points,
  }

  let handle_deck_hover_city = useCallback(
    (arg0_city: CityPoint | null, arg1_x?: number, arg2_y?: number) => {
      if (is_drawing)
        return
      set_hovered_city((arg0_prev) => ((arg0_prev?.key || null) === (arg0_city?.key || null) ? arg0_prev : arg0_city))
      if (!arg0_city) {
        set_hovered_city_pos((arg0_prev) => (arg0_prev === null ? arg0_prev : null))
      } else if (arg1_x !== undefined && arg2_y !== undefined) {
        set_hovered_city_pos((arg0_prev) => (
          (arg0_prev && arg0_prev.x === arg1_x && arg0_prev.y === arg2_y)
            ? arg0_prev
            : { x: arg1_x, y: arg2_y }
        ))
      }
      if (on_hover_city)
        on_hover_city(arg0_city, arg1_x, arg2_y)
    },
    [is_drawing, on_hover_city]
  )

  let handle_hover_historical_feature = useCallback(
    (arg0_feat: any) => {
      if (is_drawing)
        return
      let feat = arg0_feat ? (arg0_feat as HistoricalBorderFeature) : null
      set_hovered_historical_feature((arg0_prev) => (arg0_prev === feat ? arg0_prev : feat))
    },
    [is_drawing]
  )

  let handle_select_border_feature = useCallback(
    (arg0_feat: any, arg1_coord?: [number, number], arg2_x?: number, arg3_y?: number) => {
      if (is_drawing)
        return
      let hist_feat = arg0_feat as unknown as HistoricalBorderFeature
      set_nav_history([])
      set_active_panel_type('country')
      set_selected_historical_feature(hist_feat)
      if (arg1_coord)
        set_selected_historical_anchor_coord([arg1_coord[0], arg1_coord[1]])
      if (arg2_x !== undefined && arg3_y !== undefined)
        set_selected_historical_anchor_screen({ x: arg2_x, y: arg3_y })
      floating_panels.openCountryPanel(
        hist_feat,
        arg1_coord || null,
        (arg2_x !== undefined && arg3_y !== undefined) ? { x: arg2_x, y: arg3_y } : null
      )
      if (on_add_country)
        on_add_country(arg0_feat as unknown as CountryFeature)
      else if (on_toggle_country)
        on_toggle_country(arg0_feat as unknown as CountryFeature)
      else if (on_select_country)
        on_select_country(arg0_feat as unknown as CountryFeature)
    },
    [
      floating_panels,
      is_drawing,
      on_add_country,
      on_select_country,
      on_toggle_country,
      set_active_panel_type,
      set_nav_history,
      set_selected_historical_anchor_coord,
      set_selected_historical_anchor_screen,
      set_selected_historical_feature,
    ]
  )

  let resolve_disambiguation_candidate = useCallback(
    (
      arg0_candidate: MapDisambiguationCandidate,
      arg1_coord: [number, number] | null,
      arg2_screen: { x: number; y: number } | null
    ) => {
      set_disambiguation_state(null)
      if (arg0_candidate.kind === 'city') {
        handle_map_select_city(
          arg0_candidate.city,
          arg1_coord || arg0_candidate.coord || undefined,
          arg2_screen?.x,
          arg2_screen?.y
        )
        return
      }
      if (arg0_candidate.kind === 'country') {
        handle_select_border_feature(
          arg0_candidate.feature,
          arg1_coord || arg0_candidate.coord || undefined,
          arg2_screen?.x,
          arg2_screen?.y
        )
        return
      }
      rsna_ui.handleSelectRsnaTerritory(
        arg0_candidate.feature,
        arg1_coord || arg0_candidate.coord || null,
        arg2_screen || null
      )
    },
    [handle_map_select_city, handle_select_border_feature, rsna_ui]
  )
  resolve_candidate_ref.current = resolve_disambiguation_candidate

  let handle_panels_closed = useCallback(
    (arg0_closed: FloatingInfoPanelItem[], arg1_remaining: FloatingInfoPanelItem[]) => {
      let has_closed_city = arg0_closed.some((arg0_p) => arg0_p.type === 'city')
      let has_closed_display_settings = arg0_closed.some((arg0_p) => arg0_p.type === 'display_settings')
      let closed_countries = arg0_closed.filter(
        (arg0_p): arg0_p is Extract<FloatingInfoPanelItem, { type: 'country' }> => arg0_p.type === 'country'
      )
      let has_closed_rsna = arg0_closed.some((arg0_p) => arg0_p.type === 'rsna')

      if (has_closed_display_settings && is_mobile_ref.current && flyout_open_ref.current)
        set_flyout_open(false)

      if (has_closed_city && !arg1_remaining.some((arg0_p) => arg0_p.type === 'city')) {
        if (on_close_city_details)
          on_close_city_details()
      }

      if (closed_countries.length > 0) {
        if (on_deselect_country) {
          for (let i = 0; i < closed_countries.length; i++)
            on_deselect_country(closed_countries[i].feature as unknown as CountryFeature, closed_countries[i].featureKey)
        } else if (on_clear_countries && !arg1_remaining.some((arg0_p) => arg0_p.type === 'country')) {
          on_clear_countries()
        }

        let rem_countries = arg1_remaining.filter(
          (arg0_p): arg0_p is Extract<FloatingInfoPanelItem, { type: 'country' }> => arg0_p.type === 'country'
        )
        if (rem_countries.length > 0) {
          let top_country = rem_countries.reduce(
            (arg0_best, arg1_cur) => (arg1_cur.zIndex > arg0_best.zIndex ? arg1_cur : arg0_best),
            rem_countries[0]
          )
          set_selected_historical_feature(top_country.feature)
        } else {
          set_selected_historical_feature(null)
        }
      }

      if (has_closed_rsna) {
        let rem_rsna = arg1_remaining.filter(
          (arg0_p): arg0_p is Extract<FloatingInfoPanelItem, { type: 'rsna' }> => arg0_p.type === 'rsna'
        )
        if (rem_rsna.length > 0) {
          let top_rsna = rem_rsna.reduce(
            (arg0_best, arg1_cur) => (arg1_cur.zIndex > arg0_best.zIndex ? arg1_cur : arg0_best),
            rem_rsna[0]
          )
          if (props.onChangeRsnaConfig) {
            let next_tid = top_rsna.territoryId
            props.onChangeRsnaConfig((arg0_prev) => ({
              ...arg0_prev,
              selectedTerritoryId: next_tid,
            }))
          }
        } else {
          rsna_ui.handleCloseRsnaPanel()
        }
      }
    },
    [on_clear_countries, on_close_city_details, on_deselect_country, props.onChangeRsnaConfig, rsna_ui, set_flyout_open, set_selected_historical_feature]
  )
  close_panels_side_effect_ref.current = handle_panels_closed

  let handle_close_floating_panel = useCallback(
    (arg0_id: string) => {
      floating_panels.closePanel(arg0_id)
    },
    [floating_panels]
  )

  let close_all_floating_panels_impl_ref = useRef<() => void>(() => {})
  close_all_floating_panels_impl_ref.current = () => {
    floating_panels.closeAllPanels()
    handle_close_all_details()
    rsna_ui.handleCloseRsnaPanel()
  }
  let handle_close_all_floating_panels = useCallback(() => {
    close_all_floating_panels_impl_ref.current()
  }, [])

  useEffect(() => {
    if (on_floating_panels_state_change)
      on_floating_panels_state_change(floating_panels.openPanels.length, handle_close_all_floating_panels)
  }, [floating_panels.openPanels.length, handle_close_all_floating_panels, on_floating_panels_state_change])

  let open_rsna_ids = useMemo(() => {
    return floating_panels.openPanels
      .filter((arg0_p): arg0_p is Extract<typeof arg0_p, { type: 'rsna' }> => arg0_p.type === 'rsna')
      .map((arg0_p) => arg0_p.territoryId)
  }, [floating_panels.openPanels])

  let open_mapmode_settings_keys = useMemo(() => {
    let keys = new Set<string>()
    for (let i = 0; i < floating_panels.openPanels.length; i++) {
      let panel = floating_panels.openPanels[i]
      if (panel.type === 'mapmode_settings')
        keys.add(panel.settingsKey)
    }
    return keys
  }, [floating_panels.openPanels])

  let prev_open_settings_sig_ref = useRef<string>('')
  let on_open_mapmode_settings_keys_change = props.onOpenMapmodeSettingsKeysChange
  useEffect(() => {
    let arr = Array.from(open_mapmode_settings_keys).sort()
    let sig = arr.join('|')
    if (sig !== prev_open_settings_sig_ref.current) {
      prev_open_settings_sig_ref.current = sig
      if (on_open_mapmode_settings_keys_change)
        on_open_mapmode_settings_keys_change(arr)
    }
  }, [on_open_mapmode_settings_keys_change, open_mapmode_settings_keys])

  let handle_open_mapmode_settings = useCallback((
    arg0_key: MapmodeSettingsKey,
    arg1_title: string,
    arg2_icon: string,
    arg3_screen?: { x: number; y: number } | null,
    arg4_toggle_if_open?: boolean
  ) => {
    if (arg0_key === 'overlay_graph' && is_touch_layout)
      return
    let should_toggle = arg4_toggle_if_open !== undefined ? arg4_toggle_if_open : !is_mobile
    floating_panels.openMapmodeSettingsPanel(arg0_key, arg1_title, arg2_icon, arg3_screen, should_toggle)
  }, [floating_panels, is_mobile, is_touch_layout])

  let register_mapmode_settings_opener = props.registerMapmodeSettingsOpener
  useEffect(() => {
    if (register_mapmode_settings_opener)
      register_mapmode_settings_opener(handle_open_mapmode_settings)
    return () => {
      if (register_mapmode_settings_opener)
        register_mapmode_settings_opener(null)
    }
  }, [handle_open_mapmode_settings, register_mapmode_settings_opener])

  let active_mapmode_settings_keys_sig = useMemo(() => {
    let active_keys: string[] = []
    if (isAtlasOverlaysEnabled(historical_borders_config))
      active_keys.push('atlas_overlays')
    if (is_historical_borders_active)
      active_keys.push('historical_borders')
    if (stadester_config?.enabled)
      active_keys.push('stadester')
    if (is_rsna_active)
      active_keys.push('rsna')
    if (countries_mode)
      active_keys.push('country_analysis')
    if (heightmap_config?.enabled)
      active_keys.push('spike_map')
    if (circle_overlay_config?.enabled)
      active_keys.push('circle_sizing')
    if (!is_touch_layout && overlay_graph_config?.enabled)
      active_keys.push('overlay_graph')
    let enabled_rids = props.enabledRasterIds || []
    for (let i = 0; i < enabled_rids.length; i++)
      active_keys.push(`raster:${enabled_rids[i]}`)
    if (
      props.activeLayerId &&
      props.activeLayerId !== 'default_basemap' &&
      props.activeLayerId !== 'basemap_only' &&
      !is_rsna_active &&
      !enabled_rids.includes(props.activeLayerId)
    ) {
      let cur_layer = props.dataLayers?.[props.activeLayerId]
      if (!cur_layer || !String(cur_layer.type || '').startsWith('vector.'))
        active_keys.push(`raster:${props.activeLayerId}`)
    }
    active_keys.sort()
    return active_keys.join('|')
  }, [
    circle_overlay_config?.enabled,
    countries_mode,
    heightmap_config?.enabled,
    historical_borders_config,
    is_historical_borders_active,
    is_rsna_active,
    is_touch_layout,
    overlay_graph_config?.enabled,
    props.activeLayerId,
    props.dataLayers,
    props.enabledRasterIds,
    stadester_config?.enabled,
  ])

  useEffect(() => {
    let active_set = new Set(active_mapmode_settings_keys_sig ? active_mapmode_settings_keys_sig.split('|') : [])
    floating_panels.closeMapmodeSettingsPanelsNotIn(active_set)
  }, [active_mapmode_settings_keys_sig, floating_panels])

  let last_reset_nonce_panels_ref = useRef<number>(props.resetNonce ?? 0)
  useEffect(() => {
    let cur_nonce = props.resetNonce ?? 0
    if (cur_nonce !== last_reset_nonce_panels_ref.current) {
      last_reset_nonce_panels_ref.current = cur_nonce
      handle_close_all_floating_panels()
    }
  }, [handle_close_all_floating_panels, props.resetNonce])

  let on_mobile_display_settings_active_change = props.onMobileDisplaySettingsActiveChange
  let handle_mobile_display_settings_active_change = useCallback((arg0_active: boolean) => {
    set_is_mobile_display_settings_foreground(arg0_active)
    if (on_mobile_display_settings_active_change)
      on_mobile_display_settings_active_change(arg0_active)
  }, [on_mobile_display_settings_active_change])

  let close_panel_silent = floating_panels.closePanelSilent
  let open_display_settings_panel = floating_panels.openDisplaySettingsPanel

  useEffect(() => {
    if (is_mobile && flyout_open)
      open_display_settings_panel()
    else
      close_panel_silent('display_settings')
  }, [close_panel_silent, flyout_open, is_mobile, open_display_settings_panel, props.settingsFocusNonce])

  let handle_toggle_hud_settings = useCallback((arg0_next_open: boolean) => {
    if (is_mobile) {
      if (arg0_next_open) {
        set_flyout_open(true)
        open_display_settings_panel()
      } else {
        set_flyout_open(false)
      }
      return
    }
    set_flyout_open(arg0_next_open)
  }, [is_mobile, open_display_settings_panel, set_flyout_open])

  let handle_toggle_tooltips_cb = useCallback(() => {
    set_show_tooltips((arg0_prev) => !arg0_prev)
  }, [set_show_tooltips])

  let display_settings_ctx = useMemo<MapDisplaySettingsContentProps>(() => ({
    basemap,
    legendPosition: legend_position,
    lightMode: Boolean(props.lightMode),
    onChangeLegendPosition: on_change_legend_position,
    onExportSettings: props.onExportSettings,
    onImportSettings: props.onImportSettings,
    onResetDefaults: props.onResetDefaults,
    onSetLightMode: props.onSetLightMode,
    onToggleLightMode: props.onToggleLightMode,
    onToggleTooltips: handle_toggle_tooltips_cb,
    projection,
    setBasemap: set_basemap,
    setProjection: set_projection,
    setShowGraticule: set_show_graticule,
    showGraticule: show_graticule,
    showTooltips: show_tooltips,
  }), [
    basemap,
    handle_toggle_tooltips_cb,
    legend_position,
    on_change_legend_position,
    projection,
    props.lightMode,
    props.onExportSettings,
    props.onImportSettings,
    props.onResetDefaults,
    props.onSetLightMode,
    props.onToggleLightMode,
    set_basemap,
    set_projection,
    set_show_graticule,
    show_graticule,
    show_tooltips,
  ])

  let handle_set_camera_tilt = useCallback((arg0_tilt: number) => {
    applyLiveMapCameraPatch({ pitch: arg0_tilt })
  }, [])

  let mapmode_settings_ctx = useMemo<MapmodeSettingsContextProps>(() => ({
    activeLayerId: props.activeLayerId,
    allCountries: (sovereign_borders_data?.features && sovereign_borders_data.features.length > 0)
      ? (sovereign_borders_data.features as unknown as CountryFeature[])
      : (effective_country_features.length > 0 ? effective_country_features : country_features),
    basemap,
    cameraTilt: camera_tilt,
    circleOverlayConfig: circle_overlay_config,
    countriesMode: Boolean(countries_mode),
    countryStats: country_stats,
    heightmapConfig: heightmap_config,
    historicalBordersConfig: historical_borders_config,
    isCalculatingStats: is_calculating_stats,
    landOpacityByLayer: props.landOpacityByLayer,
    landSurfaceMode: props.landSurfaceMode,
    layers: props.dataLayers,
    nonLandOpacityByLayer: props.nonLandOpacityByLayer,
    onChangeLandOpacity: props.onChangeLandOpacity,
    onChangeLandSurfaceMode: props.onChangeLandSurfaceMode,
    onChangeNonLandOpacity: props.onChangeNonLandOpacity,
    onChangeRsnaConfig: props.onChangeRsnaConfig,
    onClearCountries: on_clear_countries || NOOP_FN,
    onOpenOverlayGraphAppearance: on_open_overlay_graph_appearance,
    onSetCameraTilt: handle_set_camera_tilt,
    onToggleCountriesMode: on_toggle_countries_mode,
    onToggleCountry: on_toggle_country || NOOP_FN,
    onToggleRsnaBrowser: rsna_ui.toggleCatalogBrowser,
    onUpdateRasterVisualState: props.onUpdateRasterVisualState,
    overlayGraphConfig: overlay_graph_config,
    primaryRasterVisualState: props.primaryRasterVisualState,
    rasterStates: props.rasterStates,
    rsnaBrowserOpen: rsna_ui.isCatalogBrowserOpen,
    rsnaCatalog: rsna_result.catalog,
    rsnaConfig: effective_rsna_cfg,
    rsnaSliceCount: rsna_result.slice?.count ?? 0,
    rsnaSliceUnit: rsna_result.slice?.unit,
    selectedCountries: selected_countries || EMPTY_ARRAY,
    setCircleOverlayConfig: set_circle_overlay_config || NOOP_FN,
    setHeightmapConfig: set_heightmap_config || NOOP_FN,
    setHistoricalBordersConfig: set_historical_borders_config,
    setOverlayGraphConfig: props.setOverlayGraphConfig,
    setStadesterConfig: set_stadester_config,
    stadesterCityCount: worker_result.visibleCount !== undefined ? worker_result.visibleCount : (stadester_cities?.length || 0),
    stadesterConfig: stadester_config,
  }), [
    basemap,
    camera_tilt,
    circle_overlay_config,
    countries_mode,
    country_features,
    country_stats,
    effective_country_features,
    effective_rsna_cfg,
    handle_set_camera_tilt,
    heightmap_config,
    historical_borders_config,
    is_calculating_stats,
    on_clear_countries,
    on_open_overlay_graph_appearance,
    on_toggle_countries_mode,
    on_toggle_country,
    overlay_graph_config,
    props.activeLayerId,
    props.dataLayers,
    props.landOpacityByLayer,
    props.landSurfaceMode,
    props.nonLandOpacityByLayer,
    props.onChangeLandOpacity,
    props.onChangeLandSurfaceMode,
    props.onChangeNonLandOpacity,
    props.onChangeRsnaConfig,
    props.onUpdateRasterVisualState,
    props.primaryRasterVisualState,
    props.rasterStates,
    props.setOverlayGraphConfig,
    rsna_result.catalog,
    rsna_result.slice?.count,
    rsna_result.slice?.unit,
    rsna_ui.isCatalogBrowserOpen,
    rsna_ui.toggleCatalogBrowser,
    selected_countries,
    set_circle_overlay_config,
    set_heightmap_config,
    set_historical_borders_config,
    set_stadester_config,
    sovereign_borders_data?.features,
    stadester_cities?.length,
    stadester_config,
    worker_result.visibleCount,
  ])

  if (props.activeLayerId && props.dataLayers) {
    active_layer = props.dataLayers[props.activeLayerId] || null
    if (!active_layer && props.activeLayerId.includes('.')) {
      let parent_id = props.activeLayerId.split('.')[0]
      let parent = props.dataLayers[parent_id]
      if (parent && parent.sub_layers) {
        active_layer = parent.sub_layers.find((arg0_sub: any) => arg0_sub.id === props.activeLayerId) || null
      }
    }
  }

  layers = useDeckLayers({
    activeLayer: active_layer,
    activeLayerId: props.activeLayerId,
    activeRasterEntries: props.activeRasterEntries,
    basemap,
    breaks,
    circleOverlayConfig: circle_overlay_config,
    circlePixelData: circle_pixel_data,
    clipMax: clip_max,
    countriesMode: countries_mode,
    countryStats: country_stats,
    cursorLngLat: cursor_lng_lat,
    customVectorDatasetId: custom_vector_dataset_id,
    customVectorFeatures: custom_vector_features,
    customVectorVisible: custom_vector_visible,
    draggedVertexIndex: dragged_vertex_idx,
    drawPoints: draw_points,
    drawnPolygonFeature: drawn_polygon_feature,
    elevationSpikesData: elevation_spikes_data,
    equalEarthLandGeoJson: equal_earth_land_geo_json,
    excludedCategoryIds: props.excludedCategoryIds,
    fontReady: fonts_ready,
    fontVersion: font_version,
    graticulePaths: graticule_paths,
    heightmapConfig: heightmap_config,
    historicalBordersConfig: historical_borders_config,
    historicalBordersData: is_historical_borders_active ? historical_borders_result.bordersData : null,
    hoveredCity: hovered_city,
    hoveredCountry: hovered_country,
    hoveredHistoricalFeature: hovered_historical_feature,
    hoveredRsnaTerritoryId: rsna_ui.hoveredRsnaTerritoryId,
    hoveredVertexIndex: hovered_vertex_idx,
    invertPalette: invert_palette,
    isDrawing: is_drawing,
    isEditingShape: is_editing_shape,
    isMobile: is_mobile,
    isPlaying: is_playing,
    isolatedCategoryIds: props.isolatedCategoryIds,
    landGeoJson: land_geo_json,
    landMask: props.landMask,
    landOpacity: props.landOpacity,
    landSurfaceRenderMode: props.landSurfaceMode,
    landSurfaceVectorFrameIndex: hollinger_vector.frameIndex,
    landSurfaceVectorMesh: hollinger_vector.meshData,
    layerZOrder: props.layerZOrder,
    lightMode: Boolean(props.lightMode),
    logSigma: log_sigma,
    maxVal: max_val,
    midpoint,
    minVal: min_val,
    nativeNamesPayload: native_names_payload,
    nonLandOpacity: props.nonLandOpacity,
    onFinishDraw: on_finish_draw,
    onHoverCity: handle_deck_hover_city,
    onHoverCustomVectorFeature: handle_hover_historical_feature,
    onHoverHistoricalFeature: handle_hover_historical_feature,
    onHoverRsnaTerritory: rsna_ui.handleHoverRsnaTerritory,
    onSelectCity: undefined,
    onSelectCustomVectorFeature: undefined,
    onSelectDrawnPolygon: undefined,
    onSelectHistoricalFeature: undefined,
    onSelectRsnaTerritory: undefined,
    opacity,
    overlayGraphRects: props.overlayGraphRects,
    palette,
    projection,
    raster,
    rasterBounds: raster_bounds,
    rasterVersion: raster_version,
    renderedCanvas: rendered_canvas,
    rsnaConfig: effective_rsna_cfg,
    rsnaEnabled: is_rsna_active,
    rsnaGeometries: rsna_result.geometries,
    rsnaOpenTerritoryIds: open_rsna_ids,
    rsnaSlice: rsna_result.slice,
    scaleType: scale_type,
    selectedCityKey: selected_city_key,
    selectedCountries: selected_countries,
    selectedCountry: selected_country,
    selectedHistoricalFeature: selected_historical_feature,
    showGraticule: show_graticule,
    stadesterBinaryAttributes: worker_result.binaryAttributes,
    stadesterCities: stadester_cities || EMPTY_ARRAY,
    stadesterConfig: stadester_config,
    stadesterHasWorkerResult: worker_result.hasResult,
    stadesterLabels: worker_result.labels,
    stadesterPickTable: worker_result.pickTable,
    stadesterPoints: worker_result.points,
    stadesterReconciledInWorker: worker_result.reconciledInWorker,
    stadesterSelectedCityPoint: worker_result.selectedCityPoint,
    statisticalRegionContinentNames: statistical_region_continent_names,
    statisticalRegionsPayload: statistical_regions_payload,
    timelineYear: timeline_year ?? 1950,
    viewState: effective_view_state,
    viewport: viewport_dims,
  })

  //Commit render metadata ONLY in useLayoutEffect (after child <DeckGL> has called deck.setProps({ layers }))
  //and ONLY when actual Deck.gl layers or map metadata change, preventing stray rAF draws or unrelated
  //React re-renders from stamping stale frames or spinning commit revision counters.
  useLayoutEffect(() => {
    committed_map_rev_ref.current++
    border_render_meta_ref.current = pending_border_meta
    native_names_render_meta_ref.current = pending_native_names_ready
    raster_render_meta_ref.current = pending_raster_sig
    stadester_render_meta_ref.current = pending_stadester_meta
    if (typeof window !== 'undefined') {
      let win_any = window as any
      win_any.__mapCommittedRev = committed_map_rev_ref.current
      win_any.__mapCommittedBorderTag = pending_border_meta.tag
    }
  }, [
    layers,
    pending_border_meta.dataset,
    pending_border_meta.tag,
    pending_border_meta.year,
    pending_native_names_ready,
    pending_raster_sig,
    pending_stadester_meta.dateKey,
    pending_stadester_meta.year,
  ])

  useEffect(() => {
    if (is_drawing || is_interacting_ref.current)
      return
    let cur_pos = cursor_pos_store.get()
    if (!cur_pos) {
      set_inspect_data(null)
      handle_hover_clickable_tier_change(0)
      handle_hover_raster_data_change(false)
      return
    }
    let raf_id = requestAnimationFrame(() => {
      if (!is_interacting_ref.current && !is_drawing)
        sample_pointer_at(cur_pos.x, cur_pos.y)
    })
    return () => cancelAnimationFrame(raf_id)
  }, [
    countries_mode,
    cursor_pos_store,
    custom_vector_features,
    custom_vector_visible,
    drawn_polygon_feature,
    handle_hover_clickable_tier_change,
    handle_hover_raster_data_change,
    historical_borders_config?.unifiedTiers,
    historical_borders_result.bordersData,
    is_country_isolated,
    is_drawing,
    is_historical_borders_active,
    is_interacting_ref,
    is_playing,
    is_raster_displayed,
    is_rsna_active,
    projection,
    rsna_result.geometries,
    sample_max_val,
    sample_min_val,
    sample_pointer_at,
    selected_countries,
    set_inspect_data,
    stadester_config?.enabled,
    tooltip_clip_max,
    tooltip_layer_id,
    tooltip_opacity,
    tooltip_raster,
    tooltip_raster_version,
  ])

  let handle_deck_interaction_state_change = useCallback((arg0_state: any) => {
    let state = arg0_state
    let is_active = Boolean(state.isDragging || state.isPanning || state.isRotating || state.isZooming)
    let was_active = is_interacting_ref.current
    is_interacting_ref.current = is_active
    if (is_active) {
      if (hover_raf_ref.current !== null) {
        cancelAnimationFrame(hover_raf_ref.current)
        hover_raf_ref.current = null
      }
    } else if (was_active && !is_drawing) {
      let cur_pos = cursor_pos_store.get()
      if (cur_pos && hover_raf_ref.current === null) {
        hover_raf_ref.current = requestAnimationFrame(() => {
          hover_raf_ref.current = null
          if (!is_interacting_ref.current)
            sample_pointer_at(cur_pos.x, cur_pos.y)
        })
      }
    }
  }, [cursor_pos_store, hover_raf_ref, is_drawing, is_interacting_ref, sample_pointer_at])

  //Flush WebGL2 raster upload & draw immediately after React commits a new raster frame (skipping already fast-pushed frames)
  useLayoutEffect(() => {
    if (!props.raster || (typeof window !== 'undefined' && (window as any).__lastFastPushedRaster === props.raster))
      return
    let deck_inst = (deck_ref.current as any)?.deck
    if (deck_inst && typeof deck_inst.redraw === 'function') {
      try {
        deck_inst.redraw('raster-update')
      } catch {}
    }
  }, [props.raster, props.rasterVersion])

  let handle_deck_after_render = useCallback(() => {
    if (typeof window !== 'undefined') {
      let win_any = window as any
      win_any.__deckRenderCount = (win_any.__deckRenderCount || 0) + 1
      win_any.__deckRendered = true
      win_any.__deckRenderedCommitRev = committed_map_rev_ref.current
      win_any.__deckRenderedBorderDataset = border_render_meta_ref.current.dataset
      win_any.__deckRenderedBorderTag = border_render_meta_ref.current.tag
      win_any.__deckRenderedBorderYear = border_render_meta_ref.current.year
      win_any.__deckRenderedNativeNamesReady = native_names_render_meta_ref.current
      let deck_inst_r = (deck_ref.current as any)?.deck
      let managed_r = deck_inst_r?.layerManager?.getLayers?.()
      let all_gpu_rasters_drawn = true
      if (Array.isArray(managed_r)) {
        for (let i = 0; i < managed_r.length; i++) {
          let rl = managed_r[i]
          if (
            rl &&
            typeof rl.id === 'string' &&
            rl.id.startsWith('geopng-raster-') &&
            !rl.id.startsWith('geopng-raster-cpu-') &&
            rl.props?.visible !== false
          ) {
            let has_r = Boolean(rl.props?.raster && rl.props.raster.width > 0 && rl.props.raster.height > 0)
            let has_tex = Boolean(rl.state?.activeNumericTexture)
            let tok_ok = rl.state?.lastRasterToken === rl.props?.raster
            let delta_ok = !rl.props?.raster?.deltaBaseRaster || Boolean(rl.props.raster.deltaIsIdentity) || Boolean(rl.state?.activeDeltaTexture)
            if (!has_r || !has_tex || !tok_ok || !delta_ok) {
              all_gpu_rasters_drawn = false
              break
            }
          }
        }
      }
      if (all_gpu_rasters_drawn)
        win_any.__deckRenderedRasterSig = raster_render_meta_ref.current
      win_any.__deckRenderedStadesterDateKey = stadester_render_meta_ref.current.dateKey
      win_any.__deckRenderedStadesterYear = stadester_render_meta_ref.current.year
      win_any.deck = deck_ref.current
      if (win_any.__ogCaptureStatus) {
        win_any.__ogCaptureStatus.deckRenderCount = win_any.__deckRenderCount
        win_any.__ogCaptureStatus.deckRendered = true
        let deck_inst = (deck_ref.current as any)?.deck
        let rendered_layers = deck_inst?.props?.layers
        let managed_layers = deck_inst?.layerManager?.getLayers?.()
        let tile_layer = Array.isArray(managed_layers)
          ? managed_layers.find((arg0_l: any) =>
              arg0_l &&
              typeof arg0_l.id === 'string' &&
              arg0_l.id.startsWith('esri-basemap-') &&
              Boolean(arg0_l.state?.tileset)
            )
          : null
        if (tile_layer?.state?.tileset) {
          let tileset = tile_layer.state.tileset
          let sel_tiles = Array.isArray(tileset.selectedTiles) ? tileset.selectedTiles : []
          let loaded_tiles = 0
          for (let i = 0; i < sel_tiles.length; i++) {
            if (sel_tiles[i]?.isLoaded)
              loaded_tiles++
          }
          win_any.__ogCaptureStatus.basemapTileCount = sel_tiles.length
          win_any.__ogCaptureStatus.basemapLoadedCount = loaded_tiles
          win_any.__ogCaptureStatus.basemapReady = Boolean(sel_tiles.length > 0 && tileset.isLoaded)
        }
        let has_labels_layer = !win_any.__ogExpectStadesterLabels || (
          Array.isArray(rendered_layers) &&
          rendered_layers.some((arg0_l: any) =>
            arg0_l &&
            typeof arg0_l.id === 'string' &&
            arg0_l.id.startsWith('stadester-labels-') &&
            Array.isArray(arg0_l.props?.data) &&
            arg0_l.props.data.length > 0
          )
        )
        let has_raster_layer = !win_any.__ogExpectRaster || (
          Array.isArray(rendered_layers) &&
          rendered_layers.some((arg0_l: any) =>
            arg0_l &&
            typeof arg0_l.id === 'string' &&
            (
              (arg0_l.id.startsWith('geopng-raster-cpu-') && Boolean(arg0_l.props?.image)) ||
              (arg0_l.id.startsWith('geopng-raster-') && Boolean(arg0_l.props?.raster))
            )
          )
        )
        if (win_any.__ogCaptureStatus.dataReady && has_labels_layer && has_raster_layer) {
          win_any.__ogFrameCommitted = true
          win_any.__ogLastCommittedSig = win_any.__ogCommitSig || ''
          win_any.__ogLastCommittedLabelCount = win_any.__ogExpectedLabelCount || 0
          win_any.__ogCaptureStatus.frameCommitted = true
        }
        win_any.__ogCaptureStatus.allReady = Boolean(
          win_any.__ogCaptureStatus.dataReady &&
          win_any.__ogCaptureStatus.basemapReady &&
          win_any.__ogCaptureStatus.frameCommitted
        )
      }
    }
  }, [])

  let handle_deck_get_cursor = useCallback(({ isDragging }: { isDragging?: boolean }) => {
    return resolve_map_cursor(Boolean(isDragging))
  }, [resolve_map_cursor])

  let handle_prevent_context_menu = useCallback((arg0_e: React.MouseEvent) => {
    arg0_e.preventDefault()
  }, [])

  //Return statement
  return (
    <div
      ref={container_ref}
      id="dataview-map-container"
      className="relative w-full h-full overflow-hidden select-none bg-background font-sans"
      style={DECK_CONTAINER_STYLE}
      onContextMenu={handle_prevent_context_menu}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerDown={on_pointer_down}
      onTouchStartCapture={handleTouchStartCapture}
      onDoubleClickCapture={handleDoubleClickCapture}
      onPointerLeave={on_pointer_leave}
      onPointerMove={on_pointer_move}
      onPointerUp={on_pointer_up}
      onPointerCancel={on_pointer_cancel}
      onTouchStart={on_touch_start}
      onTouchMove={on_touch_move}
      onTouchEnd={on_touch_end}
      onTouchCancel={on_touch_cancel}
    >
      <DeckGL
        ref={deck_ref}
        id="deckgl-overlay"
        style={DECK_GL_STYLE}
        deviceProps={is_render_driver ? RENDER_DRIVER_DEVICE_PROPS : undefined}
        useDevicePixels={is_render_driver ? (typeof window !== 'undefined' ? (window.devicePixelRatio || 1.5) : 1.5) : true}
        views={views}
        viewState={effective_view_state}
        onViewStateChange={safe_handle_view_state_change}
        onInteractionStateChange={handle_deck_interaction_state_change}
        controller={false}
        eventRecognizerOptions={event_recognizer_options}
        layers={layers}
        onClick={handle_click}
        onHover={handle_hover}
        pickingRadius={effective_pick_radius}
        onAfterRender={handle_deck_after_render}
        getCursor={handle_deck_get_cursor}
      />

      {/* Unified Floating Tooltip Container (HUD Inspector & Stadestér City) */}
      {ui_visible && show_tooltips && !is_drawing && !disambiguation_state && (
        <ClickInfoPanel
          activeLayer={tooltip_layer_obj}
          activeVariableSelectors={tooltip_variable_selectors}
          cursorPosStore={cursor_pos_store}
          hoveredCity={hovered_city}
          hoveredHistoricalFeature={hovered_historical_feature}
          hoveredRsnaInfo={rsna_ui.hoveredRsnaInfo}
          info={inspect_data}
          isMobile={is_mobile}
          pos={hovered_city_pos}
          stadesterConfig={stadester_config}
        />
      )}

      {/* Map-Bound Disambiguation Popup for Overlapping Entities (Desktop & Mobile) */}
      {ui_visible && disambiguation_state && (
        <MapEntityDisambiguationPopup
          deckRef={deck_ref}
          isMobile={is_mobile}
          isTouch={is_touch_layout}
          onClose={() => set_disambiguation_state(null)}
          onSelectCandidate={(arg0_cand) => {
            resolve_disambiguation_candidate(
              arg0_cand,
              disambiguation_state?.anchorCoord || arg0_cand.coord || null,
              disambiguation_state?.anchorScreen || null
            )
          }}
          projViewStates={proj_view_states}
          projection={projection}
          state={disambiguation_state}
        />
      )}

      {/* Multi-Instance Draggable Info Popups (Cities, Historical Borders/Subadmins, rSNA Masks) */}
      {ui_visible && !is_mobile && (
        <FloatingInfoPanelsOverlay
          activeRsnaBucket={effective_rsna_cfg.bucket}
          activeRsnaIndicator={effective_rsna_cfg.indicator}
          activeRsnaSource={effective_rsna_cfg.source}
          bordersData={sovereign_borders_data || historical_borders_result.bordersData}
          cities={stadester_cities}
          countryStats={country_stats}
          currentYear={timeline_year || 1950}
          dataLayers={props.dataLayers}
          deckRef={deck_ref}
          fetchFullCityRecord={fetch_full_city_record}
          historicalBordersConfig={historical_borders_config}
          isCalculatingStats={is_calculating_stats}
          isSubadminBordersActive={is_subadmin_borders_active && !sovereign_borders_data}
          mapmodeSettingsCtx={mapmode_settings_ctx}
          onCenterCoordinates={center_on_coordinates}
          onChangeYear={props.onChangeYear}
          onClearPolygon={handle_clear_polygon}
          onClosePanel={handle_close_floating_panel}
          onEditPolygon={handle_edit_polygon}
          onFocusPanel={floating_panels.focusPanel}
          onMapRsnaIndicator={handle_map_rsna_indicator_with_layer}
          onOpenAnalytics={() => {
            if (!analytics_open && on_toggle_analytics)
              on_toggle_analytics()
          }}
          onOpenGlobalRsnaExplorer={rsna_ui.openCatalogBrowser}
          onOpenRsnaPanel={(arg0_tid, arg1_screen, arg2_label, arg3_source_label, arg4_focus) => rsna_ui.handleSelectRsnaId(arg0_tid, arg1_screen, arg2_label, arg3_source_label, arg4_focus)}
          onSelectCityFromCountry={handle_select_city_from_country}
          onSelectCountryFromCity={handle_select_country_from_city}
          openPanels={floating_panels.openPanels}
          projViewStates={proj_view_states}
          projection={projection}
          raster={raster}
          sidebarWidth={sidebar_width}
        />
      )}

      {/* rSNA Draggable Section/Table/Indicator Catalog Window */}
      {ui_visible && rsna_ui.isCatalogBrowserOpen && (
        <Suspense fallback={null}>
          <RsnaCatalogBrowser
            catalog={rsna_result.catalog}
            config={effective_rsna_cfg}
            currentYear={Math.round(timeline_year || 1950)}
            highlightTerritoryId={rsna_ui.catalogBrowserTarget?.territoryId}
            initialBucket={rsna_ui.catalogBrowserTarget?.bucket}
            initialIndicator={rsna_ui.catalogBrowserTarget?.indicator}
            initialTab={rsna_ui.catalogBrowserTarget?.tab}
            isOpen={rsna_ui.isCatalogBrowserOpen}
            navigationNonce={rsna_ui.catalogBrowserTarget?.nonce}
            onChangeSource={rsna_ui.handleChangeRsnaSource}
            onClose={() => rsna_ui.setCatalogBrowserOpen(false)}
            onOpenTerritory={(arg0_tid, arg1_screen, arg2_label, arg3_source_label, arg4_focus) => {
              rsna_ui.handleSelectRsnaId(arg0_tid, arg1_screen, arg2_label, arg3_source_label, arg4_focus)
            }}
            onSelectIndicator={handle_map_rsna_indicator_with_layer}
            sidebarWidth={sidebar_width}
          />
        </Suspense>
      )}

      {/* Top Left: Value Colourbar & Information Flyout Container, Top Right Tools */}
      {(() => {
        let has_canvas = Boolean(rendered_canvas)
        let is_country_relative = Boolean(
          countries_mode &&
          ((selected_countries && selected_countries.length > 0) || Boolean(hovered_country)) &&
          country_stats &&
          country_stats.validCount > 0 &&
          Number.isFinite(country_stats.min) &&
          Number.isFinite(country_stats.max) &&
          country_stats.max > country_stats.min
        )
        let legend_min = (is_country_relative) ? country_stats!.min : min_val
        let legend_max = (is_country_relative) ? country_stats!.max : max_val
        if (is_country_relative && midpoint === 0) {
          let abs_max = Math.max(Math.abs(legend_min), Math.abs(legend_max))
          if (abs_max === 0)
            abs_max = 1
          legend_min = -abs_max
          legend_max = abs_max
        }
        let legend_breaks = (is_country_relative) ? undefined : breaks
        let legend_country_name = (is_country_relative) ? country_stats!.name : undefined

        let current_sidebar_width = sidebar_width ?? UI_LAYOUT.sidebarWidth
        if (is_timelapse_exporting || is_mobile)
          current_sidebar_width = 0
        let current_colourbar_width = colourbar_width ?? 336
        let colourbar_left = (is_timelapse_exporting || is_mobile)
          ? UI_LAYOUT.margin
          : UI_LAYOUT.margin + current_sidebar_width + UI_LAYOUT.gap

        return (
          <MapViewerHUD
            activeLayer={active_layer}
            activeLayerId={props.activeLayerId}
            activeRasterEntries={props.activeRasterEntries}
            analyticsOpen={analytics_open}
            basemap={basemap}
            cameraTilt={camera_tilt}
            circleOverlayConfig={circle_overlay_config}
            colorPalette={palette}
            colourbarLeft={colourbar_left}
            colourbarWidth={current_colourbar_width}
            drawPointsCount={draw_points.length}
            effectiveMapmodesBottom={effective_mapmodes_bottom}
            excludedCategoryIds={props.excludedCategoryIds}
            flyoutOpen={is_mobile ? is_mobile_display_settings_foreground : flyout_open}
            hasCanvas={has_canvas || (is_rsna_active && Boolean(rsna_result.slice))}
            hasDrawnPolygon={Boolean(drawn_polygon_feature)}
            heightmapConfig={heightmap_config}
            hideColourbar={hide_colourbar}
            hoveredCity={hovered_city}
            infoPanelOpen={info_panel_open}
            inspectData={inspect_data}
            invertPalette={invert_palette}
            isDrawing={is_drawing}
            isEditingShape={is_editing_shape}
            isMobile={is_mobile}
            isOgCapture={is_og_capture}
            isPlaying={is_playing}
            isPositionLocked={is_position_locked}
            isTimelapseExporting={is_timelapse_exporting}
            isolatedCategoryIds={props.isolatedCategoryIds}
            landSurfaceMode={props.landSurfaceMode}
            legendBreaks={legend_breaks}
            legendCountryName={legend_country_name || undefined}
            legendMax={(is_rsna_active && rsna_result.slice) ? rsna_result.slice.max : legend_max}
            legendMin={(is_rsna_active && rsna_result.slice) ? rsna_result.slice.min : legend_min}
            legendOpacity={props.legendOpacity}
            layerZOrder={props.layerZOrder}
            midpoint={midpoint}
            legendPosition={legend_position}
            legendsVisible={props.legendsVisible}
            legendSubtitle={is_rsna_active
              ? (rsna_result.slice?.unit || rsna_result.catalog?.indicator_meta?.[effective_rsna_cfg.bucket]?.[effective_rsna_cfg.indicator]?.unit || legend_subtitle)
              : legend_subtitle}
            legendTitle={(is_rsna_active && rsna_result.slice?.indicator_name) ? rsna_result.slice.indicator_name : legend_title}
            lightMode={props.lightMode}
            logSigma={log_sigma}
            mapModes={map_modes}
            mapmodesBounds={mapmodes_bounds}
            mapmodesClearance={mapmodes_clearance}
            mapmodesHeight={mapmodes_height}
            mapmodesTakenRight={mapmodes_taken_right}
            mapmodesWidth={mapmodes_width}
            onCancelDraw={on_cancel_draw}
            onChangeLegendPosition={on_change_legend_position}
            onClearDrawnPolygon={on_clear_drawn_polygon}
            onCloseInfoPanel={on_close_info_panel}
            onDeleteLastDrawPoint={on_delete_last_draw_point}
            onDoubleClick={handle_reset_view}
            onExportSettings={props.onExportSettings}
            onFinishDraw={on_finish_draw}
            onImportSettings={props.onImportSettings}
            onIsolateCategory={props.onIsolateCategory}
            onResetDefaults={props.onResetDefaults}
            onResizeColourbarWidth={on_resize_colourbar_width}
            onSelectLegendItem={handle_select_legend_item}
            onSetLightMode={props.onSetLightMode}
            onToggleAnalytics={on_toggle_analytics}
            onToggleDraw={on_toggle_draw}
            onToggleLightMode={props.onToggleLightMode}
            onToggleStadesterRegion={handle_toggle_stadester_region}
            onToggleTooltips={() => set_show_tooltips((arg0_prev) => !arg0_prev)}
            onToggleUi={on_toggle_ui}
            onUpdateBreaks={on_update_breaks}
            projection={projection}
            raster={raster}
            rasterVersion={raster_version}
            sampledLayerId={tooltip_layer_id}
            scaleType={scale_type}
            selectedCountries={selected_countries}
            setBasemap={set_basemap}
            setFlyoutOpen={handle_toggle_hud_settings}
            setProjection={set_projection}
            setShowGraticule={set_show_graticule}
            showGraticule={show_graticule}
            showTooltips={show_tooltips}
            stadesterCities={stadester_cities}
            stadesterCityCount={worker_result.visibleCount !== undefined ? worker_result.visibleCount : (stadester_cities?.length || 0)}
            stadesterConfig={stadester_config}
            timelineBounds={timeline_bounds}
            timelineClearance={timeline_clearance}
            topRightTaken={top_right_taken}
            topbarClearance={topbar_clearance}
            uiVisible={ui_visible}
          />
        )
      })()}

      {/* Bottom Right Tray: Unified Mapmodes (appearance settings pop out into windows / mobile tabs) */}
      {ui_visible && (
        <MapmodesTray
          activeLayerId={props.activeLayerId}
          activeVariableSelectors={props.activeVariableSelectors}
          analyticsOpen={props.analyticsOpen}
          basemap={basemap}
          bordersData={sovereign_borders_data || historical_borders_result.bordersData}
          bottomClearance={effective_mapmodes_bottom}
          countryStats={country_stats}
          displaySettingsCtx={display_settings_ctx}
          enabledRasterIds={props.enabledRasterIds}
          expandedNodes={props.mapmodesExpandedNodes}
          fetchFullCityRecord={fetch_full_city_record}
          focusedPanelId={floating_panels.focusedPanelId}
          historicalBordersConfig={historical_borders_config}
          isCalculatingStats={is_calculating_stats}
          isCollapsed={props.mapmodesCollapsed}
          isLoadingLayers={props.isLoadingLayers}
          isMobile={is_mobile}
          isSubadminBordersActive={is_subadmin_borders_active && !sovereign_borders_data}
          layers={props.dataLayers}
          legendPosition={legend_position}
          mapModes={map_modes}
          mapmodeSettingsCtx={mapmode_settings_ctx}
          onChangeExpandedNodes={props.onChangeMapmodesExpandedNodes}
          onChangeVariableSelector={props.onChangeVariableSelector}
          onClearPolygon={handle_clear_polygon}
          onCloseAllPanels={handle_close_all_floating_panels}
          onClosePanel={handle_close_floating_panel}
          onEditPolygon={handle_edit_polygon}
          onFocusPanel={floating_panels.focusPanel}
          onJumpToYear={(arg0_yr) => {
            if (props.onChangeYear)
              props.onChangeYear(arg0_yr)
          }}
          onMapRsnaIndicator={handle_map_rsna_indicator_with_layer}
          onMobileDisplaySettingsActiveChange={handle_mobile_display_settings_active_change}
          onOpenAnalytics={() => {
            if (!analytics_open && on_toggle_analytics)
              on_toggle_analytics()
          }}
          onOpenGlobalRsnaExplorer={rsna_ui.openCatalogBrowser}
          onOpenMapmodeSettings={handle_open_mapmode_settings}
          onOpenRsnaPanel={(arg0_tid, arg1_screen, arg2_label, arg3_source_label, arg4_focus) => rsna_ui.handleSelectRsnaId(arg0_tid, arg1_screen, arg2_label, arg3_source_label, arg4_focus)}
          onSelectCity={handle_select_city_from_country}
          onSelectCountry={handle_select_country_from_city}
          onSelectLayer={props.onSelectLayer}
          onToggleCollapsed={props.onToggleMapmodesCollapsed}
          onToggleMapMode={on_toggle_map_mode}
          onToggleRasterLayer={props.onToggleRasterLayer}
          onToggleSyncMonth={props.onToggleSyncMonth}
          openMapmodeSettingsKeys={open_mapmode_settings_keys}
          openPanels={floating_panels.openPanels}
          raster={raster}
          resetNonce={props.resetNonce}
          rsnaConfig={effective_rsna_cfg}
          rsnaGeometries={rsna_result.geometries}
          rsnaSliceUnit={rsna_result.slice?.unit}
          setHistoricalBordersConfig={set_historical_borders_config}
          setStadesterConfig={set_stadester_config}
          settingsOpen={flyout_open}
          stadesterCities={stadester_cities}
          stadesterConfig={stadester_config}
          storageSyncNonce={props.storageSyncNonce}
          syncMonthWithTimeline={props.syncMonthWithTimeline}
          timelineYear={timeline_year || 1950}
          userRole={props.userRole}
        />
      )}
    </div>
  )
})

export default MapViewer
