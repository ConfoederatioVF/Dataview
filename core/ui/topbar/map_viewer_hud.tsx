import React, { useState } from 'react'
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
import { getAppViewportSize } from '@framework/utils/mobile_viewport.ts'
import { UI_LAYOUT } from '@framework/utils/ui_layout'
import { MAP_CONFIG } from '@common'
import { useLocalisation, type SupportedLocale } from '@localisation'
import { ColorBarLegend } from './color_bar_legend'
import { CategoricalLegend } from './categorical_legend'
import { StadesterLegendCard } from './stadester_legend_card'
import { ParsedDataLayer } from '@server/layer_parser'
import { AdjustPositionWindow } from './adjust_position_window'
import { InfoFlyoutPanel } from './info_flyout_panel'
import { MapSettingsIoRow } from './map_settings_io_row'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui/components/select'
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

  let { formatString, locale, setLocale, t } = useLocalisation()

  //Declare local instance variables
  let [adjust_position_open, set_adjust_position_open] = useState<boolean>(false)
  let available_top_width: number
  let container_style: React.CSSProperties = {}
  let effective_bottom: number
  let effective_right: number
  let effective_sidebar_left: number
  let effective_top_right: number
  let effective_topbar_clearance: number
  let is_bottom = legend_position.startsWith('bottom')
  let is_center_pos = legend_position.includes('center') || legend_position.includes('centre')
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

  is_topbar_active = Boolean(is_drawing) || (!hide_colourbar && legend_title !== 'None' && ((Boolean(raster) || Boolean(has_canvas)) || Boolean(stadester_config?.enabled) || Boolean(info_panel_open)))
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

      {/* Floating Legend Container */}
      {(() => {
        let multi_entries = active_raster_entries.length > 0 && !has_canvas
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
        let use_multi_legends = active_raster_entries.length > 0 && !has_canvas
        let is_categorical_legend = Boolean(
          active_layer?.legend?.type === 'categorical' ||
          active_layer?.legend?.type === 'land_surface_triphase'
        )
        let is_active_vector_land_surface = Boolean(active_layer_id === 'land_surface' && land_surface_mode === 'vector')
        let show_categorical_card = !use_multi_legends && legend_opacity > 0.004 && is_categorical_legend && (Boolean(raster) || Boolean(has_canvas) || is_active_vector_land_surface)
        let show_continuous_card = !use_multi_legends && legend_opacity > 0.004 && !is_categorical_legend && !hide_colourbar && legend_title !== 'None' && (Boolean(raster) || Boolean(has_canvas))
        let has_any_legend = multi_entries.length > 0 || show_categorical_card || show_continuous_card || Boolean(stadester_config?.enabled) || Boolean(info_panel_open)
        if (is_timelapse_exporting || !ui_visible || !has_any_legend)
          return null
        let card_width = is_mobile || is_center_pos || legend_position === 'bottom-right' ? '100%' : current_colourbar_width
        return (
        <div
          id="dataview-legend-card-container"
          style={container_style}
          className={`absolute z-30 pointer-events-none flex flex-col gap-2 min-h-0 overflow-hidden ${is_bottom ? 'justify-end' : 'justify-start'
            }`}
        >
          {/* Multi-Raster Stacked Legends (with independent per-raster Legend Opacity) */}
          {use_multi_legends && multi_entries.map((arg0_entry) => {
            let is_primary = arg0_entry.layerId === active_layer_id
            let is_cat = Boolean(
              arg0_entry.layer?.legend?.type === 'categorical' ||
              arg0_entry.layer?.legend?.type === 'land_surface_triphase'
            )
            let eff_op = Math.max(0, Math.min(1, arg0_entry.legendOpacity))
            if (is_cat && arg0_entry.layer?.legend?.categories) {
              return (
                <div
                  key={`legend-cat-${arg0_entry.layerId}`}
                  data-legend-layer-id={arg0_entry.layerId}
                  data-raster-legend={arg0_entry.layerId}
                  style={{ opacity: eff_op }}
                  className="pointer-events-auto w-full flex justify-center shrink-0"
                >
                  <CategoricalLegend
                    activeValue={is_primary ? (inspect_data?.value ?? null) : null}
                    categories={arg0_entry.layer.legend.categories}
                    excludedClassIds={arg0_entry.excludedCategoryIds}
                    groups={arg0_entry.layer.legend.groups}
                    isLandSurface={arg0_entry.layer.legend.type === 'land_surface_triphase'}
                    isolatedClassIds={arg0_entry.isolatedCategoryIds}
                    legendSubtitle={arg0_entry.legendSubtitle}
                    legendTitle={arg0_entry.legendTitle || arg0_entry.layer.name}
                    onToggleIsolateClass={is_primary ? on_isolate_category : undefined}
                    width={card_width}
                  />
                </div>
              )
            }
            return (
              <div
                key={`legend-bar-${arg0_entry.layerId}`}
                data-legend-layer-id={arg0_entry.layerId}
                data-raster-legend={arg0_entry.layerId}
                style={{ opacity: eff_op }}
                className="pointer-events-auto w-full flex justify-center shrink-0"
              >
                <ColorBarLegend
                  key={`colorbar-${arg0_entry.layerId}-${arg0_entry.rasterVersion}-${arg0_entry.legendTitle}-${arg0_entry.legendSubtitle}-${arg0_entry.colorPalette}`}
                  palette={arg0_entry.colorPalette}
                  invertPalette={arg0_entry.invertPalette}
                  isMobile={is_mobile}
                  minVal={is_primary ? legend_min : arg0_entry.minVal}
                  maxVal={is_primary ? legend_max : arg0_entry.maxVal}
                  midpoint={arg0_entry.midpoint}
                  legendTitle={arg0_entry.legendTitle}
                  legendSubtitle={arg0_entry.legendSubtitle}
                  scaleType={arg0_entry.scaleType}
                  logSigma={arg0_entry.logSigma}
                  currentVal={is_primary ? (inspect_data?.value ?? null) : null}
                  breaks={is_primary ? legend_breaks : arg0_entry.breaks}
                  countryName={is_primary ? legend_country_name : undefined}
                  onUpdateBreaks={is_primary ? on_update_breaks : undefined}
                  width={card_width}
                  onResizeWidth={is_mobile || is_center_pos || legend_position === 'bottom-right' ? undefined : on_resize_colourbar_width}
                />
              </div>
            )
          })}

          {/* Categorical / Tri-phase Legend (Single / Manual Fallback) */}
          {show_categorical_card && active_layer?.legend?.categories && (
            <div style={{ opacity: legend_opacity }} className="pointer-events-auto w-full flex justify-center shrink-0">
              <CategoricalLegend
                activeValue={inspect_data?.value ?? null}
                categories={active_layer.legend.categories}
                excludedClassIds={excluded_category_ids}
                groups={active_layer.legend.groups}
                isLandSurface={active_layer.legend.type === 'land_surface_triphase'}
                isolatedClassIds={isolated_category_ids}
                legendSubtitle={legend_subtitle}
                legendTitle={legend_title || active_layer.name}
                onToggleIsolateClass={on_isolate_category}
                width={card_width}
              />
            </div>
          )}

          {/* Main Raster ColourBar Legend (Single / Manual / rSNA Fallback) */}
          {show_continuous_card && (
            <div style={{ opacity: legend_opacity }} className="pointer-events-auto w-full flex justify-center shrink-0">
              <ColorBarLegend
                key={`colorbar-${active_layer_id ?? 'layer'}-${raster_version}-${legend_title}-${legend_subtitle}-${color_palette}`}
                palette={color_palette}
                invertPalette={invert_palette}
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
                onUpdateBreaks={on_update_breaks}
                width={card_width}
                onResizeWidth={is_mobile || is_center_pos || legend_position === 'bottom-right' ? undefined : on_resize_colourbar_width}
              />
            </div>
          )}

          {/* Stadestér Settlements Legend Card */}
          {stadester_config?.enabled && (
            <div className="pointer-events-auto w-full flex justify-center shrink-0">
              <StadesterLegendCard
                config={stadester_config}
                hoveredCity={hovered_city}
                isMobile={is_mobile}
                onToggleRegion={props.onToggleStadesterRegion}
                settlementCount={stadester_city_count !== undefined ? stadester_city_count : (stadester_cities?.length ?? 0)}
                width={is_mobile || is_center_pos || legend_position === 'bottom-right' ? '100%' : current_colourbar_width}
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

      {/* Map Control Tools Toolbar (Top Right) — hidden during playback when Hide UI is active */}
      {!is_timelapse_exporting && !(is_playing && !ui_visible) && (
        <TooltipProvider delayDuration={150}>
          <div
            id="dataview-top-right-toolbar"
            style={{
              right: `${UI_LAYOUT.margin}px`,
              top: is_mobile
                ? (is_top_right_occupied ? `${Math.max(54, top_right_clearance)}px` : '54px')
                : `${top_right_clearance}px`,
            }}
            className="absolute z-30 flex flex-col gap-2"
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

          {/* Popped-out Draggable, Resizable Adjust Position Window */}
          <AdjustPositionWindow
            anchorPos={{
              x: Math.max(16, window_w - 316 - Math.max(top_right_taken, 44) - UI_LAYOUT.gap),
              y: Math.max(52, is_mobile ? Math.max(54, top_right_clearance) : top_right_clearance),
            }}
            isMobile={is_mobile}
            isOpen={adjust_position_open && ui_visible && !is_timelapse_exporting && !is_og_capture}
            onClose={() => set_adjust_position_open(false)}
            onResetView={on_double_click}
            projection={projection}
          />

          {/* Map Display Settings Flyout Panel */}
          {flyout_open && ui_visible && (
            <>
              <div
                id="dataview-settings-drawer"
                style={is_mobile ? {
                  bottom: '0px',
                  left: '0px',
                  maxHeight: 'calc(var(--app-height, 100dvh) - 54px)',
                  right: '0px',
                } : {
                  maxHeight: `calc(100dvh - ${top_right_clearance + (legend_position === 'bottom-center' ? 140 : 76)}px)`,
                  right: `${UI_LAYOUT.settingsDrawerRight}px`,
                  top: `${top_right_clearance}px`,
                  width: `${UI_LAYOUT.settingsDrawerWidth}px`,
                }}
                className={is_mobile
                  ? 'fixed z-50 bg-card border-t border-border rounded-t-lg p-[var(--padding)] pb-3 shadow-2xl text-[var(--body-font-size)] text-card-foreground font-sans space-y-[var(--padding)] overflow-y-auto custom-scrollbar'
                  : 'absolute z-35 bg-card border border-border rounded-none p-[var(--padding)] shadow-2xl text-[var(--body-font-size)] text-card-foreground font-sans space-y-[var(--padding)] overflow-y-auto custom-scrollbar'
                }
              >
                <div className="flex items-center justify-between pb-1.5 border-b border-border">
                  <span className="text-[var(--body-font-size)] font-bold text-foreground flex items-center gap-1.5">
                    <Icon name="settings" />
                    <span>{t.settings.title}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => set_flyout_open(false)}
                    className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer flex items-center justify-center"
                    title={t.settings.close}
                    aria-label={t.settings.close}
                  >
                    <Icon name="close" size="1.2rem" />
                  </button>
                </div>

                {/* Basemap Layer */}
                <div className="space-y-1.5">
                  <span className="text-[var(--body-font-size)] font-bold text-foreground flex items-center gap-1.5">
                    <span>{t.settings.basemapLayer}</span>
                  </span>
                  <Select value={basemap} onValueChange={(arg0_val) => set_basemap(arg0_val)}>
                    <SelectTrigger className="w-full rounded-none h-8 text-[var(--body-font-size)] bg-background/80 border border-border">
                      <SelectValue placeholder={t.settings.basemapLayer} />
                    </SelectTrigger>
                    <SelectContent className="rounded-none border border-border bg-card">
                      {MAP_CONFIG.basemapLayers.map((arg0_item: { id: string; label: string }) => {
                        let basemap_label = (t.settings.basemaps as Record<string, string> | undefined)?.[arg0_item.id] || arg0_item.label
                        return (
                          <SelectItem key={arg0_item.id} value={arg0_item.id}>
                            {basemap_label}
                          </SelectItem>
                        )
                      })}
                    </SelectContent>
                  </Select>
                </div>

                {/* Language Selector (Endonymic Select) */}
                <div className="space-y-1.5">
                  <span className="text-[var(--body-font-size)] font-bold text-foreground flex items-center gap-1.5">
                    <span>{t.settings.language}</span>
                  </span>
                  <Select value={locale} onValueChange={(arg0_val) => setLocale(arg0_val as SupportedLocale)}>
                    <SelectTrigger className="w-full rounded-none h-8 text-[var(--body-font-size)] bg-background/80 border border-border">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="rounded-none border border-border bg-card">
                      <SelectItem value="en-GB">English (EN-GB)</SelectItem>
                      <SelectItem value="fr">Français</SelectItem>
                      <SelectItem value="de">Deutsch</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {/* Legend / Colourbar Position */}
                <div className="space-y-1.5">
                  <span className="text-[var(--body-font-size)] font-bold text-foreground">{t.settings.colourbarPosition}</span>
                  <div className="grid grid-cols-3 gap-1 bg-background/60 p-[var(--cell-padding)] rounded-none border border-border">
                    {[
                      { id: 'top-left', label: t.settings.positions.topLeft },
                      { id: 'top-center', label: t.settings.positions.topCenter },
                      { id: 'top-right', label: t.settings.positions.topRight },
                      { id: 'bottom-left', label: t.settings.positions.bottomLeft },
                      { id: 'bottom-center', label: t.settings.positions.bottomCenter },
                      { id: 'bottom-right', label: t.settings.positions.bottomRight },
                    ].map((pos) => (
                      <button
                        key={pos.id}
                        type="button"
                        onClick={() => on_change_legend_position && on_change_legend_position(pos.id as any)}
                        className={`px-1.5 py-1 rounded-none text-[10px] font-medium transition-colors cursor-pointer text-center ${legend_position === pos.id
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground'
                          }`}
                      >
                        {pos.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Projection Mode */}
                <div className="space-y-1.5">
                  <span className="text-[var(--body-font-size)] font-bold text-foreground flex items-center gap-1.5">
                    <span>{t.settings.projectionMode}</span>
                  </span>
                  <Select value={projection} onValueChange={(arg0_val) => set_projection(arg0_val as ProjectionType)}>
                    <SelectTrigger className="w-full rounded-none h-8 text-[var(--body-font-size)] bg-background/80 border border-border">
                      <SelectValue placeholder={t.settings.projectionMode} />
                    </SelectTrigger>
                    <SelectContent className="rounded-none border border-border bg-card">
                      <SelectItem value="Mercator">{t.settings.projections.mercator}</SelectItem>
                      <SelectItem value="Equirectangular">{t.settings.projections.equirectangular}</SelectItem>
                      <SelectItem value="Globe">{t.settings.projections.globe}</SelectItem>
                      <SelectItem value="EqualEarth">{t.settings.projections.equalEarth}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {/* Theme */}
                {(on_set_light_mode || on_toggle_light_mode) && (
                  <div className="space-y-1.5">
                    <span className="text-[var(--body-font-size)] font-bold text-foreground flex items-center gap-1.5">
                      <span>{t.settings.theme || 'Theme'}</span>
                    </span>
                    <Select
                      value={light_mode ? 'light' : 'dark'}
                      onValueChange={(arg0_val) => {
                        let wants_light = arg0_val === 'light'
                        if (on_set_light_mode)
                          on_set_light_mode(wants_light)
                        else if (wants_light !== light_mode && on_toggle_light_mode)
                          on_toggle_light_mode()
                      }}
                    >
                      <SelectTrigger
                        id="dataview-theme-select"
                        className="w-full rounded-none h-8 text-[var(--body-font-size)] bg-background/80 border border-border"
                      >
                        <SelectValue placeholder={t.settings.theme || 'Theme'} />
                      </SelectTrigger>
                      <SelectContent className="rounded-none border border-border bg-card">
                        <SelectItem value="dark">{t.settings.themes?.dark || 'Dark Mode'}</SelectItem>
                        <SelectItem value="light">{t.settings.themes?.light || 'Light Mode'}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {/* Graticule Grid Lines */}
                <div className="space-y-1.5 pt-1 border-t border-border">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--body-font-size)] font-bold text-foreground flex items-center gap-1.5">
                      <span>{t.settings.graticules || t.hud.graticule}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => set_show_graticule(!show_graticule)}
                      className={`px-2 py-0.5 rounded-none text-[10px] font-bold cursor-pointer transition-colors ${show_graticule
                        ? 'bg-[var(--toggled-on-colour)] text-white hover:brightness-110 shadow-xs'
                        : 'bg-muted text-muted-foreground hover:text-foreground'
                        }`}
                    >
                      {show_graticule ? t.settings.enabled : t.settings.disabled}
                    </button>
                  </div>
                  <span className="text-[10px] text-muted-foreground block leading-normal">
                    {t.settings.graticulesDesc || t.hud.graticule}
                  </span>
                </div>

                {/* On-Map Inspection Tooltips */}
                <div className="space-y-1.5 pt-1 border-t border-border">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--body-font-size)] font-bold text-foreground flex items-center gap-1.5">
                      <span>{t.settings.tooltips || t.hud.tooltips}</span>
                    </span>
                    <button
                      type="button"
                      onClick={on_toggle_tooltips}
                      className={`px-2 py-0.5 rounded-none text-[10px] font-bold cursor-pointer transition-colors ${show_tooltips
                        ? 'bg-[var(--toggled-on-colour)] text-white hover:brightness-110 shadow-xs'
                        : 'bg-muted text-muted-foreground hover:text-foreground'
                        }`}
                    >
                      {show_tooltips ? t.settings.enabled : t.settings.disabled}
                    </button>
                  </div>
                  <span className="text-[10px] text-muted-foreground block leading-normal">
                    {t.settings.tooltipsDesc || (t.hud.hideTooltips || 'Disable Tooltips')}
                  </span>
                </div>

                {/* Import/Export Settings & Reset Default */}
                {(on_import_settings || on_export_settings || on_reset_defaults) && (
                  <div className="pt-2 border-t border-border space-y-1.5">
                    {(on_import_settings || on_export_settings) && (
                      <MapSettingsIoRow
                        onExportSettings={on_export_settings}
                        onImportSettings={on_import_settings}
                      />
                    )}
                    {on_reset_defaults && (
                      <Button
                        id="dataview-reset-defaults-btn"
                        type="button"
                        variant="outline"
                        onClick={on_reset_defaults}
                        className="w-full h-8 rounded-none border-border bg-background/80 hover:bg-muted text-[var(--body-font-size)] text-foreground gap-1.5"
                      >
                        <Icon name="restart_alt" />
                        <span>{t.settings.resetDefault || 'Reset Default'}</span>
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </TooltipProvider>
      )}
    </>
  )
}, areMapViewerHudPropsEqual)
