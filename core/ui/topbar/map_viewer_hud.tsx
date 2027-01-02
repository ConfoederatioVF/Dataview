import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ActiveRasterRenderEntry,
  CountryFeature,
  ProjectionType,
  HeightmapConfig,
  CircleOverlayConfig,
  MapModeItem,
  CityPoint,
  StadesterConfig,
} from '@framework/geopng/types.ts'
import { getAppViewportSize, isMobileDesktopMode } from '@framework/utils/mobile_viewport.ts'
import { UI_LAYOUT } from '@framework/utils/ui_layout'
import { getUiSurfaceZ, useUiSurfaceZ } from '@framework/utils/ui_surface_z.ts'
import { OVERLAY_DATE_RECT_EVENT } from '@ui/bottombar/overlay_date_panel'
import { useLocalisation } from '@localisation'
import { ColorBarLegend } from './color_bar_legend'
import { CategoricalLegend } from './categorical_legend'
import {
  PaginatedLegendCard,
  type PaginatedLegendItem,
  type PaginatedLegendSelection,
} from './paginated_legend_card'
import { StadesterLegendCard } from './stadester_legend_card'
import { ParsedDataLayer } from '@server/layer_parser'
import { AdjustPositionWindow } from './adjust_position_window'
import { InfoFlyoutPanel } from './info_flyout_panel'
import { MapDisplaySettingsDrawer } from './map_display_settings_drawer'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@ui/components/tooltip'

export interface MapViewerHUDProps {
  activeLayer?: ParsedDataLayer | null
  activeLayerId?: string | null
  activeRasterEntries?: ActiveRasterRenderEntry[]
  analyticsOpen: boolean
  basemap: string
  cameraTilt: number
  circleOverlayConfig: CircleOverlayConfig
  colorPalette: any
  colourbarLeft?: number
  colourbarWidth?: number
  drawPointsCount?: number
  excludedCategoryIds?: number[]
  flyoutOpen: boolean
  hasCanvas?: boolean
  hasDrawnPolygon?: boolean
  heightmapConfig: HeightmapConfig
  hideColourbar?: boolean
  hoveredCity?: CityPoint | null
  infoPanelOpen?: boolean
  inspectData?: any
  invertPalette?: boolean
  isDrawing?: boolean
  isEditingShape?: boolean
  isMobile?: boolean
  isOgCapture?: boolean
  isPlaying?: boolean
  isPositionLocked?: boolean
  isTimelapseExporting?: boolean
  isolatedCategoryIds?: number[]
  landSurfaceMode?: 'raster' | 'vector'
  effectiveMapmodesBottom?: number
  legendBreaks?: number[]
  legendCountryName?: string
  legendMax: number
  legendMin: number
  legendOpacity?: number
  midpoint?: number | null
  layerZOrder?: string[]
  legendPosition: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right'
  legendsVisible?: boolean
  legendSubtitle?: string
  legendTitle: string
  lightMode?: boolean
  logSigma: number
  mapModes: MapModeItem[]
  mapmodesBounds?: { height?: number; left: number; right: number; top: number; width?: number } | null
  mapmodesClearance?: number
  mapmodesHeight?: number
  mapmodesTakenRight?: number
  mapmodesWidth?: number
  onChangeLegendPosition?: (arg0_pos: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right') => void
  onCancelDraw?: () => void
  onClearDrawnPolygon?: () => void
  onCloseInfoPanel?: () => void
  onDeleteLastDrawPoint?: () => void
  onDoubleClick?: () => void
  onExportSettings?: () => boolean
  onFinishDraw?: () => void
  onImportSettings?: (arg0_raw_json: string) => { error?: string; ok: boolean }
  onIsolateCategory?: (arg0_id: number | null, arg1_mode?: 'cycle' | 'exclude') => void
  onResetDefaults?: () => void
  onResizeColourbarWidth?: (arg0_w: number) => void
  onSelectLegendItem?: (arg0_selection: PaginatedLegendSelection | null) => void
  onSetLightMode?: (arg0_light: boolean) => void
  onToggleAnalytics: () => void
  onToggleDraw?: () => void
  onToggleLightMode?: () => void
  onToggleStadesterRegion?: (arg0_region_key: string | null, arg1_mode?: 'cycle' | 'exclude') => void
  onToggleTooltips?: () => void
  onToggleUi?: () => void
  onUpdateBreaks?: (arg0_breaks: number[]) => void
  projection: ProjectionType
  raster?: any
  rasterVersion?: number
  sampledLayerId?: string | null
  scaleType: string
  selectedCountries?: CountryFeature[]
  setBasemap: (arg0_id: string) => void
  setFlyoutOpen: (arg0_open: boolean) => void
  setProjection: (arg0_p: ProjectionType) => void
  setShowGraticule: React.Dispatch<React.SetStateAction<boolean>>
  showGraticule: boolean
  showTooltips?: boolean
  stadesterCities?: CityPoint[]
  stadesterCityCount?: number
  stadesterConfig?: StadesterConfig
  timelineBounds?: { left: number; right: number; top: number } | null
  timelineClearance?: number
  topRightTaken?: number
  topbarClearance?: number
  uiVisible: boolean
}

/**
 * Shallow-compares MapViewerHUD props while ignoring stateless inline toggle callbacks so high-frequency
 * viewport pan/zoom updates in MapViewer do not re-render the static HUD tree.
 *
 * @param {MapViewerHUDProps} arg0_prev
 * @param {MapViewerHUDProps} arg1_next
 *
 * @returns {boolean}
 */
function areMapViewerHudPropsEqual (arg0_prev: MapViewerHUDProps, arg1_next: MapViewerHUDProps): boolean {
  //Convert from parameters
  let next_props = arg1_next as Record<string, any>
  let prev_props = arg0_prev as Record<string, any>

  //Function body
  let prev_keys = Object.keys(prev_props)
  let next_keys = Object.keys(next_props)
  if (prev_keys.length !== next_keys.length)
    return false
  for (let i = 0; i < prev_keys.length; i++) {
    let key = prev_keys[i]
    if (key === 'onToggleTooltips')
      continue
    if (!Object.is(prev_props[key], next_props[key]))
      return false
  }

  //Return statement
  return true
}


/**
 * HUD overlays component containing legend bars, top-right tools, and map settings flyout.
 *
 * @param {MapViewerHUDProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let MapViewerHUD: React.FC<MapViewerHUDProps> = React.memo(function (
  arg0_props: MapViewerHUDProps
) {
  //Convert from parameters
  let props = arg0_props
  let active_layer = props.activeLayer
  let active_layer_id = props.activeLayerId
  let active_raster_entries = props.activeRasterEntries || []
  let analytics_open = props.analyticsOpen
  let basemap = props.basemap
  let camera_tilt = props.cameraTilt
  let circle_overlay_config = props.circleOverlayConfig
  let color_palette = props.colorPalette
  let colourbar_left = props.colourbarLeft ?? 24
  let is_mobile = props.isMobile ?? false
  let current_colourbar_width = is_mobile
    ? Math.min(props.colourbarWidth ?? 336, typeof window !== 'undefined' ? window.innerWidth - 32 : 320)
    : (props.colourbarWidth ?? 336)
  let draw_points_count = props.drawPointsCount ?? 0
  let effective_mapmodes_bottom = props.effectiveMapmodesBottom
  let excluded_category_ids = props.excludedCategoryIds || []
  let flyout_open = props.flyoutOpen
  let has_canvas = Boolean(props.hasCanvas)
  let has_drawn_polygon = Boolean(props.hasDrawnPolygon)
  let heightmap_config = props.heightmapConfig
  let hide_colourbar = Boolean(props.hideColourbar)
  let hovered_city = props.hoveredCity
  let info_panel_open = props.infoPanelOpen
  let inspect_data = props.inspectData
  let invert_palette = props.invertPalette
  let is_drawing = Boolean(props.isDrawing)
  let is_editing_shape = Boolean(props.isEditingShape)
  let is_og_capture = Boolean(props.isOgCapture)
  let is_playing = Boolean(props.isPlaying)
  let is_position_locked = Boolean(props.isPositionLocked)
  let is_timelapse_exporting = props.isTimelapseExporting
  let isolated_category_ids = props.isolatedCategoryIds || []
  let land_surface_mode = props.landSurfaceMode || 'raster'
  let legend_breaks = props.legendBreaks
  let legend_country_name = props.legendCountryName
  let legend_max = props.legendMax
  let legend_min = props.legendMin
  let legend_opacity = props.legendOpacity !== undefined ? props.legendOpacity : 1.0
  let legend_position = props.legendPosition
  let legends_visible = props.legendsVisible !== false
  let legend_subtitle = props.legendSubtitle
  let legend_title = props.legendTitle
  let layer_z_order = props.layerZOrder || []
  let light_mode = Boolean(props.lightMode)
  let log_sigma = props.logSigma
  let midpoint = props.midpoint
  let map_modes = props.mapModes
  let mapmodes_bounds = props.mapmodesBounds
  let mapmodes_clearance_prop = props.mapmodesClearance
  let mapmodes_height = props.mapmodesHeight ?? 0
  let mapmodes_taken_right = props.mapmodesTakenRight ?? 352
  let mapmodes_width = props.mapmodesWidth ?? 0
  let on_cancel_draw = props.onCancelDraw
  let on_change_legend_position = props.onChangeLegendPosition
  let on_clear_drawn_polygon = props.onClearDrawnPolygon
  let on_close_info_panel = props.onCloseInfoPanel
  let on_delete_last_draw_point = props.onDeleteLastDrawPoint
  let on_double_click = props.onDoubleClick
  let on_export_settings = props.onExportSettings
  let on_finish_draw = props.onFinishDraw
  let on_import_settings = props.onImportSettings
  let on_isolate_category = props.onIsolateCategory
  let on_reset_defaults = props.onResetDefaults
  let on_resize_colourbar_width = props.onResizeColourbarWidth
  let on_select_legend_item = props.onSelectLegendItem
  let on_set_light_mode = props.onSetLightMode
  let on_toggle_analytics = props.onToggleAnalytics
  let on_toggle_draw = props.onToggleDraw
  let on_toggle_light_mode = props.onToggleLightMode
  let on_toggle_tooltips = props.onToggleTooltips
  let on_toggle_ui = props.onToggleUi
  let on_update_breaks = props.onUpdateBreaks
  let projection = props.projection
  let raster = props.raster
  let raster_version = props.rasterVersion ?? 0
  let sampled_layer_id = props.sampledLayerId
  let scale_type = props.scaleType
  let selected_countries = props.selectedCountries
  let set_basemap = props.setBasemap
  let set_flyout_open = props.setFlyoutOpen
  let set_projection = props.setProjection
  let set_show_graticule = props.setShowGraticule
  let show_graticule = props.showGraticule
  let show_tooltips = props.showTooltips ?? true
  let stadester_cities = props.stadesterCities
  let stadester_city_count = props.stadesterCityCount
  let stadester_config = props.stadesterConfig
  let timeline_bounds = props.timelineBounds
  let timeline_clearance = props.timelineClearance ?? 128
  let top_right_taken = props.topRightTaken ?? 0
  let topbar_clearance_prop = props.topbarClearance
  let ui_visible = props.uiVisible

  let { t } = useLocalisation()

  //Declare local instance variables
  let [adjust_position_open, set_adjust_position_open] = useState<boolean>(false)
  let [is_mobile_toolbar_revealed, set_is_mobile_toolbar_revealed] = useState<boolean>(false)
  let [is_occluded_by_date_overlay, set_is_occluded_by_date_overlay] = useState<boolean>(false)
  let [is_toolbar_clicked_above_date, set_is_toolbar_clicked_above_date] = useState<boolean>(false)
  let [is_toolbar_hovered, set_is_toolbar_hovered] = useState<boolean>(false)
  let is_toolbar_hovered_ref = useRef<boolean>(false)
  let legend_surface = useUiSurfaceZ('legend', 30)
  let toolbar_ref = useRef<HTMLDivElement | null>(null)
  let top_right_toolbar_surface = useUiSurfaceZ('top_right_toolbar', 30)
  let available_top_width: number
  let container_style: React.CSSProperties = {}
  let effective_bottom: number
  let effective_right: number
  let effective_sidebar_left: number
  let effective_top_right: number
  let effective_topbar_clearance: number
  let is_bottom = legend_position.startsWith('bottom')
  let is_center_pos = legend_position.includes('center') || legend_position.includes('centre')
  let is_mobile_client = Boolean(is_mobile || isMobileDesktopMode())
  let is_toolbar_auto_hidden: boolean
  let is_toolbar_revealed: boolean
  let is_top_right_occupied: boolean
  let is_topbar_active: boolean
  let mapmodes_clearance: number
  let max_allowed_width: number
  let rightbar_target_width: number
  let top_right_clearance: number
  let top_right_offset: number
  let topbar_clearance: number
  let vp_size: { height: number; width: number }
  let window_h: number
  let window_w: number

  //Function body
  vp_size = getAppViewportSize()
  window_h = vp_size.height
  window_w = vp_size.width

  is_topbar_active = Boolean(is_drawing) || Boolean(info_panel_open) || (legends_visible && !hide_colourbar && legend_title !== 'None' && ((Boolean(raster) || Boolean(has_canvas)) || Boolean(stadester_config?.enabled)))
  is_top_right_occupied = is_topbar_active && legend_position === 'top-center'

  effective_topbar_clearance = (topbar_clearance_prop !== undefined && topbar_clearance_prop > 40)
    ? topbar_clearance_prop
    : 112

  top_right_clearance = is_top_right_occupied
    ? effective_topbar_clearance
    : UI_LAYOUT.margin
  topbar_clearance = top_right_clearance

  effective_sidebar_left = (!is_mobile && ui_visible && !is_timelapse_exporting)
    ? colourbar_left
    : UI_LAYOUT.margin
  effective_top_right = (is_mobile ? Math.max(top_right_taken, 44) : top_right_taken) + UI_LAYOUT.gap

  available_top_width = Math.max(0, window_w - effective_sidebar_left - effective_top_right)
  mapmodes_clearance = (mapmodes_clearance_prop !== undefined)
    ? mapmodes_clearance_prop
    : ((mapmodes_bounds && mapmodes_bounds.top > 0)
      ? Math.max(0, window_h - mapmodes_bounds.top + UI_LAYOUT.gap)
      : UI_LAYOUT.margin)

  if (is_mobile) {
    if (is_bottom) {
      container_style.bottom = '12px'
      container_style.left = '8px'
      container_style.maxWidth = 'calc(100vw - 16px)'
      container_style.right = '8px'
      container_style.transform = 'none'
      container_style.width = 'auto'
    } else {
      container_style.top = '54px'
      container_style.transform = 'none'

      if (legend_position === 'top-right') {
        container_style.maxWidth = `calc(100vw - ${effective_top_right + 16}px)`
        container_style.right = `${effective_top_right}px`
        container_style.width = `min(380px, calc(100vw - ${effective_top_right + 16}px))`
      } else if (legend_position === 'top-center') {
        container_style.left = '8px'
        container_style.maxWidth = `calc(100vw - ${effective_top_right + 16}px)`
        container_style.right = `${effective_top_right}px`
        container_style.width = 'auto'
      } else {
        // 'top-left'
        container_style.left = '8px'
        container_style.maxWidth = `calc(100vw - ${effective_top_right + 16}px)`
        container_style.width = `min(380px, calc(100vw - ${effective_top_right + 16}px))`
      }
    }
  } else if (legend_position === 'bottom-center') {
    container_style.bottom = `${timeline_clearance}px`
    container_style.left = '0px'
    container_style.marginLeft = 'auto'
    container_style.marginRight = 'auto'
    container_style.maxWidth = 'min(1100px, calc(100vw - 64px))'
    container_style.right = '0px'
    container_style.transform = 'none'
    container_style.width = 'min(1100px, calc(100vw - 64px))'
  } else if (legend_position === 'bottom-left') {
    max_allowed_width = Math.max(0, window_w - effective_sidebar_left - UI_LAYOUT.margin)
    container_style.bottom = `${timeline_clearance}px`
    container_style.left = `${effective_sidebar_left}px`
    container_style.maxWidth = `${max_allowed_width}px`
    container_style.transform = 'none'
    container_style.width = `${Math.min(current_colourbar_width, max_allowed_width)}px`
  } else if (legend_position === 'bottom-right') {
    effective_bottom = (effective_mapmodes_bottom !== undefined ? effective_mapmodes_bottom : UI_LAYOUT.margin) + (mapmodes_height > 0 ? (mapmodes_height + UI_LAYOUT.gap) : 0)
    rightbar_target_width = (mapmodes_width > 0) ? mapmodes_width : 340
    max_allowed_width = Math.max(0, window_w - effective_sidebar_left - UI_LAYOUT.margin)
    container_style.bottom = `${effective_bottom}px`
    container_style.maxHeight = `calc(100dvh - ${effective_bottom + UI_LAYOUT.margin}px)`
    container_style.maxWidth = `${max_allowed_width}px`
    container_style.overflowY = 'auto'
    container_style.right = `${UI_LAYOUT.margin}px`
    container_style.transform = 'none'
    container_style.width = `${Math.min(rightbar_target_width, max_allowed_width)}px`
  } else if (legend_position === 'top-center') {
    container_style.top = `${UI_LAYOUT.margin}px`
    container_style.left = '0px'
    container_style.marginLeft = 'auto'
    container_style.marginRight = 'auto'
    container_style.maxWidth = 'min(1100px, calc(100vw - 64px))'
    container_style.right = '0px'
    container_style.transform = 'none'
    container_style.width = 'min(1100px, calc(100vw - 64px))'
  } else if (legend_position === 'top-right') {
    top_right_offset = effective_top_right
    max_allowed_width = Math.max(0, window_w - effective_sidebar_left - top_right_offset)
    container_style.top = `${UI_LAYOUT.margin}px`
    container_style.right = `${top_right_offset}px`
    container_style.maxWidth = `${max_allowed_width}px`
    container_style.width = `${Math.min(current_colourbar_width, max_allowed_width)}px`
  } else {
    // 'top-left'
    max_allowed_width = Math.max(0, window_w - effective_sidebar_left - effective_top_right)
    container_style.top = `${UI_LAYOUT.margin}px`
    container_style.left = `${effective_sidebar_left}px`
    container_style.maxWidth = `${max_allowed_width}px`
    container_style.width = `${Math.min(current_colourbar_width, max_allowed_width)}px`
  }

  let effective_max_height = is_bottom
    ? `calc(100dvh - ${Math.max(timeline_clearance, 120) + (topbar_clearance || UI_LAYOUT.margin) + UI_LAYOUT.gap}px)`
    : `calc(100dvh - ${UI_LAYOUT.margin + Math.max(timeline_clearance, 120) + UI_LAYOUT.gap}px)`

  if (!container_style.maxHeight)
    container_style.maxHeight = effective_max_height

  is_toolbar_hovered_ref.current = is_toolbar_hovered
  is_toolbar_auto_hidden = !ui_visible || (!is_mobile_client && is_occluded_by_date_overlay)
  is_toolbar_revealed = !is_toolbar_auto_hidden || (is_mobile_client ? is_mobile_toolbar_revealed : is_toolbar_hovered)

  //Track live bounding-box overlap between #dataview-top-right-toolbar and the undocked Overlay Date panel
  useLayoutEffect(() => {
    if (is_timelapse_exporting || is_og_capture || is_mobile_client || typeof window === 'undefined') {
      set_is_occluded_by_date_overlay(false)
      return
    }

    let checkOverlap = (arg0_date_rect?: DOMRect | null) => {
      let toolbar_el = toolbar_ref.current
      if (!toolbar_el) {
        set_is_occluded_by_date_overlay(false)
        return
      }
      let date_rect = arg0_date_rect !== undefined
        ? arg0_date_rect
        : (document.querySelector('[data-overlay-date-panel="true"]')?.getBoundingClientRect() ?? null)
      if (!date_rect || date_rect.width <= 0 || date_rect.height <= 0) {
        set_is_occluded_by_date_overlay(false)
        return
      }
      let tr = toolbar_el.getBoundingClientRect()
      if (tr.width <= 0 || tr.height <= 0) {
        set_is_occluded_by_date_overlay(false)
        return
      }
      let overlaps = (
        date_rect.left < tr.right &&
        date_rect.right > tr.left &&
        date_rect.top < tr.bottom &&
        date_rect.bottom > tr.top
      )
      set_is_occluded_by_date_overlay((arg0_prev) => (arg0_prev === overlaps ? arg0_prev : overlaps))
    }

    let handleDateRectEvent = (arg0_e: Event) => {
      let detail = (arg0_e as CustomEvent<DOMRect | null>).detail
      checkOverlap(detail)
    }
    let handleResize = () => checkOverlap()

    checkOverlap()
    window.addEventListener(OVERLAY_DATE_RECT_EVENT, handleDateRectEvent)
    window.addEventListener('resize', handleResize)
    return () => {
      window.removeEventListener(OVERLAY_DATE_RECT_EVENT, handleDateRectEvent)
      window.removeEventListener('resize', handleResize)
    }
  }, [is_mobile_client, is_og_capture, is_timelapse_exporting, top_right_clearance, ui_visible])

  //Reset mobile tap-reveal state whenever Hide UI toggles or layout switches
  useEffect(() => {
    set_is_mobile_toolbar_revealed(false)
  }, [is_mobile_client, ui_visible])

  //Desktop hover detection across the top-right tray footprint (works even when Overlay Date sits at a higher z-index)
  useEffect(() => {
    if (!is_toolbar_auto_hidden || is_mobile_client || is_timelapse_exporting || is_og_capture || typeof window === 'undefined') {
      set_is_toolbar_hovered(false)
      return
    }

    let handleMouseMove = (arg0_e: MouseEvent) => {
      let toolbar_el = toolbar_ref.current
      if (!toolbar_el)
        return
      let tr = toolbar_el.getBoundingClientRect()
      if (tr.width <= 0 || tr.height <= 0)
        return
      let inside = (
        arg0_e.clientX >= tr.left - 4 &&
        arg0_e.clientX <= tr.right + 4 &&
        arg0_e.clientY >= tr.top - 4 &&
        arg0_e.clientY <= tr.bottom + 4
      )
      if (inside) {
        if (!is_toolbar_hovered_ref.current && arg0_e.buttons !== 0)
          return
        if (!is_toolbar_hovered_ref.current)
          set_is_toolbar_hovered(true)
      } else if (is_toolbar_hovered_ref.current) {
        set_is_toolbar_hovered(false)
      }
    }

    let handleLeave = () => {
      if (is_toolbar_hovered_ref.current)
        set_is_toolbar_hovered(false)
    }

    window.addEventListener('mousemove', handleMouseMove, { passive: true })
    window.addEventListener('blur', handleLeave)
    document.addEventListener('mouseleave', handleLeave)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('blur', handleLeave)
      document.removeEventListener('mouseleave', handleLeave)
    }
  }, [is_mobile_client, is_og_capture, is_timelapse_exporting, is_toolbar_auto_hidden])

  //Reset clicked-above-date elevation whenever occlusion clears or pointer leaves the toolbar
  useEffect(() => {
    if (!is_occluded_by_date_overlay || !is_toolbar_hovered)
      set_is_toolbar_clicked_above_date(false)
  }, [is_occluded_by_date_overlay, is_toolbar_hovered])

  //Mobile outside-tap dismissal when the hidden top-right tray has been revealed by a tap
  useEffect(() => {
    if (!is_mobile_client || !is_toolbar_auto_hidden || !is_mobile_toolbar_revealed || typeof window === 'undefined')
      return

    let handleOutsidePointerDown = (arg0_e: PointerEvent) => {
      let target = arg0_e.target as HTMLElement | null
      if (target && typeof target.closest === 'function' && target.closest('#dataview-top-right-toolbar'))
        return
      set_is_mobile_toolbar_revealed(false)
    }

    window.addEventListener('pointerdown', handleOutsidePointerDown, true)
    return () => {
      window.removeEventListener('pointerdown', handleOutsidePointerDown, true)
    }
  }, [is_mobile_client, is_mobile_toolbar_revealed, is_toolbar_auto_hidden])

  let overlay_date_z = getUiSurfaceZ('overlay_date', 45)
  let effective_toolbar_z = is_mobile
    ? 30
    : is_occluded_by_date_overlay
      ? (is_toolbar_clicked_above_date
        ? Math.max(top_right_toolbar_surface.zIndex, overlay_date_z + 2)
        : Math.max(1, Math.min(top_right_toolbar_surface.zIndex, overlay_date_z - 1)))
      : top_right_toolbar_surface.zIndex

  //Return statement
  if (is_og_capture)
    return null

  return (
    <>
      {/* Standalone Drawing Mode Floating Action Banner (Top Center of Map) */}
      {ui_visible && is_drawing && !is_timelapse_exporting && (
        <div
          id="dataview-drawing-hud-banner"
          className="absolute top-3 left-1/2 -translate-x-1/2 z-40 pointer-events-auto bg-card border border-[rgb(200,40,40)] shadow-2xl py-1.5 px-3.5 flex items-center gap-3 text-[var(--body-font-size)] font-sans select-none min-w-max max-w-[calc(100vw-32px)]"
        >
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-5 h-5 flex items-center justify-center shrink-0">
              <Icon name="edit" className="text-sm text-[rgb(200,40,40)]" />
            </div>
            {is_editing_shape ? (
              <span className="font-semibold text-foreground whitespace-nowrap truncate text-xs">
                {t.hud.editShapePrompt || 'Drag red squares to adjust shape. Double-tap to delete point.'}
              </span>
            ) : draw_points_count < 3 ? (
              <span className="font-semibold text-foreground whitespace-nowrap truncate text-xs">
                {draw_points_count === 0
                  ? t.hud.drawStartPrompt
                  : `${draw_points_count} ${t.mapPanels.historicalBorders.vertices || 'vertices'}`}
              </span>
            ) : (
              <span className="font-semibold text-foreground whitespace-nowrap truncate text-xs">
                {draw_points_count} {t.mapPanels.historicalBorders.vertices || 'vertices'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 border-l border-border pl-2.5 shrink-0">
            {draw_points_count >= 3 && (
              <Button
                size="sm"
                variant="secondary"
                onClick={(arg0_e) => {
                  arg0_e.stopPropagation()
                  if (on_finish_draw)
                    on_finish_draw()
                }}
                className="h-7 px-3 text-xs bg-emerald-600 hover:bg-emerald-500 text-white rounded-none cursor-pointer font-bold flex items-center gap-1.5 shadow-xs"
              >
                <Icon name="check" className="text-sm" />
                <span>{t.hud.finishDraw}</span>
              </Button>
            )}
            {draw_points_count > 0 && !is_editing_shape && (
              <Button
                size="sm"
                variant="ghost"
                onClick={on_delete_last_draw_point}
                className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/40 rounded-none cursor-pointer flex items-center gap-1"
                title={t.hud.deleteLastPoint}
                aria-label={t.hud.deleteLastPoint}
              >
                <Icon name="undo" className="text-xs" />
                <span>{t.hud.undo}</span>
              </Button>
            )}
            <Button
              size="icon"
              variant="ghost"
              onClick={on_cancel_draw}
              className="h-7 w-7 p-0 text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded-none cursor-pointer flex items-center justify-center shrink-0"
              title={t.hud.cancel}
              aria-label={t.hud.cancel}
            >
              <Icon name="close" className="text-sm" />
            </Button>
          </div>
        </div>
      )}

      {/* Floating Paginated Legend & Info Flyout Container */}
      {(() => {
        let multi_entries = legends_visible && active_raster_entries.length > 0 && !has_canvas
          ? (() => {
              let by_id = new Map<string, ActiveRasterRenderEntry>()
              for (let i = 0; i < active_raster_entries.length; i++)
                by_id.set(active_raster_entries[i].layerId, active_raster_entries[i])
              let ordered: ActiveRasterRenderEntry[] = []
              for (let i = 0; i < layer_z_order.length; i++) {
                let k = layer_z_order[i]
                if (k.startsWith('raster:')) {
                  let ent = by_id.get(k.slice('raster:'.length))
                  if (ent) {
                    ordered.push(ent)
                    by_id.delete(ent.layerId)
                  }
                }
              }
              by_id.forEach((arg0_e) => ordered.push(arg0_e))
              return ordered.filter((arg0_e) => {
                let is_vector_land_surface = arg0_e.layerId === 'land_surface' && land_surface_mode === 'vector'
                if (arg0_e.legendOpacity <= 0.004 || (!arg0_e.raster && !is_vector_land_surface))
                  return false
                let is_cat = Boolean(
                  arg0_e.layer?.legend?.type === 'categorical' ||
                  arg0_e.layer?.legend?.type === 'land_surface_triphase'
                )
                if (is_cat)
                  return Boolean(arg0_e.layer?.legend?.categories)
                return !arg0_e.layer?.hide_colourbar && arg0_e.legendTitle !== 'None'
              })
            })()
          : []
        let use_multi_legends = legends_visible && active_raster_entries.length > 0 && !has_canvas
        let is_categorical_legend = Boolean(
          active_layer?.legend?.type === 'categorical' ||
          active_layer?.legend?.type === 'land_surface_triphase'
        )
        let is_active_vector_land_surface = Boolean(active_layer_id === 'land_surface' && land_surface_mode === 'vector')
        let show_categorical_card = legends_visible && !use_multi_legends && legend_opacity > 0.004 && is_categorical_legend && (Boolean(raster) || Boolean(has_canvas) || is_active_vector_land_surface)
        let show_continuous_card = legends_visible && !use_multi_legends && legend_opacity > 0.004 && !is_categorical_legend && !hide_colourbar && legend_title !== 'None' && (Boolean(raster) || Boolean(has_canvas))
        let card_width = is_mobile || is_center_pos || legend_position === 'bottom-right' ? '100%' : current_colourbar_width
        let can_resize_legend = !is_mobile && !is_center_pos && legend_position !== 'bottom-right'

        let effective_sampled_layer_id = sampled_layer_id ?? active_layer_id
        let legend_items: PaginatedLegendItem[] = []
        if (legends_visible) {
          if (use_multi_legends) {
            for (let i = 0; i < multi_entries.length; i++) {
              let entry = multi_entries[i]
              let is_primary = entry.layerId === active_layer_id
              let is_sampled = entry.layerId === effective_sampled_layer_id
              let is_cat = Boolean(
                entry.layer?.legend?.type === 'categorical' ||
                entry.layer?.legend?.type === 'land_surface_triphase'
              )
              let eff_op = Math.max(0, Math.min(1, entry.legendOpacity))
              if (is_cat && entry.layer?.legend?.categories) {
                legend_items.push({
                  dataLayerId: entry.layerId,
                  id: `legend-cat-${entry.layerId}`,
                  opacity: eff_op,
                  render: (arg0_ctx) => (
                    <CategoricalLegend
                      activeValue={is_sampled ? (inspect_data?.value ?? null) : null}
                      categories={entry.layer.legend!.categories!}
                      collapseControl={arg0_ctx.collapseControl}
                      embedded={true}
                      excludedClassIds={entry.excludedCategoryIds}
                      groups={entry.layer.legend!.groups}
                      isLandSurface={entry.layer.legend!.type === 'land_surface_triphase'}
                      isMinimised={arg0_ctx.isMinimised}
                      isolatedClassIds={entry.isolatedCategoryIds}
                      legendSubtitle={entry.legendSubtitle}
                      legendTitle={entry.legendTitle || entry.layer.name}
                      onToggleIsolateClass={is_primary ? on_isolate_category : undefined}
                      onToggleMinimised={arg0_ctx.onToggleMinimised}
                      width="100%"
                    />
                  ),
                  title: entry.legendTitle || entry.layer.name,
                })
              } else {
                legend_items.push({
                  dataLayerId: entry.layerId,
                  id: `legend-bar-${entry.layerId}`,
                  opacity: eff_op,
                  render: (arg0_ctx) => (
                    <ColorBarLegend
                      key={`colorbar-${entry.layerId}-${entry.rasterVersion}-${entry.legendTitle}-${entry.legendSubtitle}-${entry.colorPalette}`}
                      palette={entry.colorPalette}
                      invertPalette={entry.invertPalette}
                      collapseControl={arg0_ctx.collapseControl}
                      embedded={true}
                      isMinimised={arg0_ctx.isMinimised}
                      isMobile={is_mobile}
                      minVal={is_primary ? legend_min : entry.minVal}
                      maxVal={is_primary ? legend_max : entry.maxVal}
                      midpoint={entry.midpoint}
                      legendTitle={entry.legendTitle}
                      legendSubtitle={entry.legendSubtitle}
                      scaleType={entry.scaleType}
                      logSigma={entry.logSigma}
                      currentVal={is_sampled ? (inspect_data?.value ?? null) : null}
                      breaks={is_primary ? legend_breaks : entry.breaks}
                      countryName={is_primary ? legend_country_name : undefined}
                      onToggleMinimised={arg0_ctx.onToggleMinimised}
                      onUpdateBreaks={is_primary ? on_update_breaks : undefined}
                      width="100%"
                    />
                  ),
                  title: entry.legendTitle || entry.layer?.name || entry.layerId,
                })
              }
            }
          } else {
            if (show_categorical_card && active_layer?.legend?.categories) {
              legend_items.push({
                dataLayerId: active_layer_id || undefined,
                id: 'legend-single-categorical',
                opacity: legend_opacity,
                render: (arg0_ctx) => (
                  <CategoricalLegend
                    activeValue={inspect_data?.value ?? null}
                    categories={active_layer.legend!.categories!}
                    collapseControl={arg0_ctx.collapseControl}
                    embedded={true}
                    excludedClassIds={excluded_category_ids}
                    groups={active_layer.legend!.groups}
                    isLandSurface={active_layer.legend!.type === 'land_surface_triphase'}
                    isMinimised={arg0_ctx.isMinimised}
                    isolatedClassIds={isolated_category_ids}
                    legendSubtitle={legend_subtitle}
                    legendTitle={legend_title || active_layer.name}
                    onToggleIsolateClass={on_isolate_category}
                    onToggleMinimised={arg0_ctx.onToggleMinimised}
                    width="100%"
                  />
                ),
                title: legend_title || active_layer.name,
              })
            }
            if (show_continuous_card) {
              legend_items.push({
                dataLayerId: active_layer_id || undefined,
                id: 'legend-single-continuous',
                opacity: legend_opacity,
                render: (arg0_ctx) => (
                  <ColorBarLegend
                    key={`colorbar-${active_layer_id ?? 'layer'}-${raster_version}-${legend_title}-${legend_subtitle}-${color_palette}`}
                    palette={color_palette}
                    invertPalette={invert_palette}
                    collapseControl={arg0_ctx.collapseControl}
                    embedded={true}
                    isMinimised={arg0_ctx.isMinimised}
                    isMobile={is_mobile}
                    minVal={legend_min}
                    maxVal={legend_max}
                    midpoint={midpoint}
                    legendTitle={legend_title}
                    legendSubtitle={legend_subtitle}
                    scaleType={scale_type}
                    logSigma={log_sigma}
                    currentVal={inspect_data?.value ?? null}
                    breaks={legend_breaks}
                    countryName={legend_country_name}
                    onToggleMinimised={arg0_ctx.onToggleMinimised}
                    onUpdateBreaks={on_update_breaks}
                    width="100%"
                  />
                ),
                title: legend_title,
              })
            }
          }

          if (stadester_config?.enabled) {
            legend_items.push({
              id: 'legend-stadester',
              opacity: 1.0,
              render: (arg0_ctx) => (
                <StadesterLegendCard
                  collapseControl={arg0_ctx.collapseControl}
                  config={stadester_config}
                  embedded={true}
                  hoveredCity={hovered_city}
                  isMinimised={arg0_ctx.isMinimised}
                  isMobile={is_mobile}
                  onToggleMinimised={arg0_ctx.onToggleMinimised}
                  onToggleRegion={props.onToggleStadesterRegion}
                  settlementCount={stadester_city_count !== undefined ? stadester_city_count : (stadester_cities?.length ?? 0)}
                  width="100%"
                />
              ),
              title: t.mapPanels.stadesterLegend.settlements,
            })
          }
        }

        let has_any_content = legend_items.length > 0 || Boolean(info_panel_open && !is_mobile)
        if (is_timelapse_exporting || !ui_visible || !has_any_content)
          return null
        return (
        <div
          id="dataview-legend-card-container"
          onMouseDownCapture={is_mobile ? undefined : legend_surface.bringToFront}
          onPointerDownCapture={is_mobile ? undefined : legend_surface.bringToFront}
          style={{
            ...container_style,
            zIndex: is_mobile ? 30 : legend_surface.zIndex,
          }}
          className={`absolute pointer-events-none flex flex-col gap-2 min-h-0 overflow-hidden ${is_bottom ? 'justify-end' : 'justify-start'
            }`}
        >
          {legend_items.length > 0 && (
            <div className="pointer-events-auto w-full flex justify-center shrink-0">
              <PaginatedLegendCard
                isMobile={is_mobile}
                items={legend_items}
                onActiveItemChange={on_select_legend_item}
                onResizeWidth={can_resize_legend ? on_resize_colourbar_width : undefined}
                width={card_width}
              />
            </div>
          )}

          {/* Information & Controls Flyout Panel */}
          {info_panel_open && !is_mobile && (
            <div className="pointer-events-auto flex-1 min-h-0 flex flex-col overflow-hidden">
              <InfoFlyoutPanel
                isOpen={info_panel_open}
                isMobile={is_mobile}
                onClose={on_close_info_panel || (() => { })}
                mapModes={map_modes}
                heightmapConfig={heightmap_config}
                circleOverlayConfig={circle_overlay_config}
                selectedCountries={selected_countries || []}
                projection={projection}
                cameraTilt={camera_tilt}
                width={current_colourbar_width}
                className="flex-1 min-h-0"
              />
            </div>
          )}
        </div>
        )
      })()}

      {/* Map Control Tools Toolbar (Top Right) - auto-hides on Hide UI or Date Overlay occlusion (hover on desktop, tap on mobile) */}
      {!is_timelapse_exporting && (
        <TooltipProvider delayDuration={150}>
          <div
            ref={toolbar_ref}
            id="dataview-top-right-toolbar"
            data-toolbar-auto-hidden={is_toolbar_auto_hidden ? 'true' : 'false'}
            data-toolbar-clicked-above-date={is_toolbar_clicked_above_date ? 'true' : 'false'}
            data-toolbar-occluded-by-date={is_occluded_by_date_overlay ? 'true' : 'false'}
            data-toolbar-revealed={is_toolbar_revealed ? 'true' : 'false'}
            onMouseDownCapture={is_mobile ? undefined : (arg0_e) => {
              top_right_toolbar_surface.bringToFront()
              if (is_occluded_by_date_overlay && arg0_e.button === 0)
                set_is_toolbar_clicked_above_date(true)
            }}
            onPointerDownCapture={is_mobile ? undefined : (arg0_e) => {
              top_right_toolbar_surface.bringToFront()
              if (is_occluded_by_date_overlay && arg0_e.button === 0)
                set_is_toolbar_clicked_above_date(true)
            }}
            style={{
              right: `${UI_LAYOUT.margin}px`,
              top: is_mobile
                ? (is_top_right_occupied ? `${Math.max(54, top_right_clearance)}px` : '54px')
                : `${top_right_clearance}px`,
              zIndex: effective_toolbar_z,
            }}
            className={`absolute flex flex-col gap-2 ${
              is_toolbar_auto_hidden && !is_toolbar_revealed && !is_mobile_client
                ? 'pointer-events-none'
                : 'pointer-events-auto'
            }`}
          >
            {/* Mobile Tap-to-Reveal Hit Zone when Hide UI is active */}
            {is_mobile_client && is_toolbar_auto_hidden && !is_toolbar_revealed && (
              <button
                type="button"
                data-top-right-tap-reveal="true"
                aria-label={t.hud.showUi || 'Show UI'}
                onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
                onClick={(arg0_e) => {
                  arg0_e.stopPropagation()
                  arg0_e.preventDefault()
                  set_is_mobile_toolbar_revealed(true)
                }}
                className="absolute -inset-2 z-20 bg-transparent border-0 p-0 cursor-pointer touch-manipulation pointer-events-auto"
              />
            )}

            {/* Inner Toolbar Controls (fade out cleanly while auto-hidden and non-interactive until revealed) */}
            <div
              className={`flex flex-col gap-2 transition-opacity duration-150 ${
                is_toolbar_revealed
                  ? 'opacity-100 pointer-events-auto'
                  : 'opacity-0 pointer-events-none'
              }`}
            >
              {/* Tools Container */}
              <div className="flex flex-col gap-[var(--cell-padding)] bg-card p-[var(--cell-padding)] rounded-none border border-border shadow-md">
                {/* Map Display Settings Toggle */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant={flyout_open ? 'secondary' : 'ghost'}
                      size="icon"
                      onClick={() => set_flyout_open(!flyout_open)}
                      className="h-7 w-7 rounded-none text-foreground cursor-pointer"
                      aria-label={t.settings.title}
                    >
                      <Icon name="settings" className="text-current" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="left">
                    <span>{t.settings.title}</span>
                  </TooltipContent>
                </Tooltip>

                {/* Toggle Raster Calculator View Panel */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant={analytics_open ? 'secondary' : 'ghost'}
                      size="icon"
                      onClick={on_toggle_analytics}
                      className="h-7 w-7 rounded-none text-foreground cursor-pointer"
                      aria-label={t.analytics.title}
                    >
                      <Icon name="analytics" className="text-current" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="left">
                    <span>{t.analytics.title}</span>
                  </TooltipContent>
                </Tooltip>

                {/* Toggle Polygon Draw Measurement Tool / Delete Drawn Polygon */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant={is_drawing ? 'secondary' : 'ghost'}
                      size="icon"
                      onClick={has_drawn_polygon && !is_drawing ? on_clear_drawn_polygon : on_toggle_draw}
                      className={`h-7 w-7 rounded-none cursor-pointer transition-colors ${
                        is_drawing
                          ? 'bg-[rgb(200,40,40)] hover:bg-[rgb(220,50,50)] text-white shadow-md'
                          : has_drawn_polygon
                            ? 'text-red-500 hover:text-red-400 hover:bg-red-500/20'
                            : 'text-foreground'
                      }`}
                      aria-label={
                        is_drawing
                          ? t.hud.cancelDraw
                          : has_drawn_polygon
                            ? t.hud.clearDrawnPolygon
                            : t.hud.drawPolygon
                      }
                    >
                      <Icon
                        name={
                          has_drawn_polygon && !is_drawing
                            ? 'delete_sweep'
                            : 'polyline'
                        }
                        className={has_drawn_polygon && !is_drawing ? 'text-red-500' : 'text-current'}
                      />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="left">
                    <span>
                      {is_drawing
                        ? t.hud.cancelDraw
                        : has_drawn_polygon
                          ? t.hud.clearDrawnPolygon
                          : t.hud.drawPolygon}
                    </span>
                  </TooltipContent>
                </Tooltip>
              </div>

              {/* View Options Container */}
              <div className="flex flex-col gap-[var(--cell-padding)] bg-card p-[var(--cell-padding)] rounded-none border border-border shadow-md">
                {/* Map Controls (pops out draggable, resizable Adjust Position window) */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      id="dataview-map-controls-btn"
                      variant={adjust_position_open ? 'secondary' : 'ghost'}
                      size="icon"
                      onClick={() => set_adjust_position_open((arg0_prev) => !arg0_prev)}
                      className="h-7 w-7 rounded-none text-foreground cursor-pointer"
                      aria-label={is_position_locked
                        ? (t.hud.mapControlsLocked || 'Map Controls (Position Locked)')
                        : (t.hud.mapControls || 'Map Controls')}
                      aria-pressed={adjust_position_open}
                    >
                      <Icon
                        name="explore"
                        className={is_position_locked && !adjust_position_open ? 'text-primary' : 'text-current'}
                      />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="left">
                    <span>
                      {is_position_locked
                        ? (t.hud.mapControlsLocked || 'Map Controls (Position Locked)')
                        : (t.hud.mapControls || 'Map Controls')}
                    </span>
                  </TooltipContent>
                </Tooltip>

                {/* Toggle Fullscreen / UI Visibility */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      id="dataview-toggle-ui-btn"
                      variant={ui_visible ? 'ghost' : 'secondary'}
                      size="icon"
                      onClick={on_toggle_ui}
                      className="h-7 w-7 rounded-none text-foreground cursor-pointer"
                      aria-label={ui_visible ? t.hud.hideUi : t.hud.showUi}
                    >
                      <Icon name={ui_visible ? 'visibility' : 'visibility_off'} className="text-current" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="left">
                    <span>{ui_visible ? t.hud.hideUi : t.hud.showUi}</span>
                  </TooltipContent>
                </Tooltip>
              </div>
            </div>
          </div>

          {/* Popped-out Draggable, Resizable Adjust Position Window */}
          <AdjustPositionWindow
            anchorPos={{
              x: Math.max(16, window_w - UI_LAYOUT.adjustPositionWidth - Math.max(top_right_taken, 44) - UI_LAYOUT.gap),
              y: is_mobile ? Math.max(54, top_right_clearance) : top_right_clearance,
            }}
            isMobile={is_mobile}
            isOpen={adjust_position_open && ui_visible && !is_timelapse_exporting && !is_og_capture}
            onClose={() => set_adjust_position_open(false)}
            onResetView={on_double_click}
            projection={projection}
            topRightClearance={top_right_clearance}
          />

          {/* Map Display Settings Flyout Panel */}
          <MapDisplaySettingsDrawer
            basemap={basemap}
            isMobile={is_mobile}
            isOpen={Boolean(flyout_open && ui_visible)}
            legendPosition={legend_position}
            lightMode={light_mode}
            onChangeLegendPosition={on_change_legend_position}
            onClose={() => set_flyout_open(false)}
            onExportSettings={on_export_settings}
            onImportSettings={on_import_settings}
            onResetDefaults={on_reset_defaults}
            onSetLightMode={on_set_light_mode}
            onToggleLightMode={on_toggle_light_mode}
            onToggleTooltips={on_toggle_tooltips}
            projection={projection}
            setBasemap={set_basemap}
            setProjection={set_projection}
            setShowGraticule={set_show_graticule}
            showGraticule={show_graticule}
            showTooltips={show_tooltips}
            topRightClearance={top_right_clearance}
          />
        </TooltipProvider>
      )}
    </>
  )
}, areMapViewerHudPropsEqual)
