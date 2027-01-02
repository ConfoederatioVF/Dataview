import React, { Suspense, lazy, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AppMode,
  BinningConfig,
  BoundsMode,
  CircleOverlayConfig,
  CityFullRecord,
  CityPoint,
  ColorPalette,
  DataFormat,
  DEFAULT_HISTORICAL_BORDERS_CONFIG,
  DEFAULT_OVERLAY_DATE_CONFIG,
  DEFAULT_OVERLAY_GRAPH_APPEARANCE,
  DEFAULT_OVERLAY_GRAPH_CHART_ORDER,
  DEFAULT_OVERLAY_GRAPH_CONFIG,
  DecodedRaster,
  HeightmapConfig,
  HistoricalBordersConfig,
  isAtlasOverlaysLayerId,
  isBorderStrokesAboveSettlementsActive,
  isNativeNamesActive,
  MapModeId,
  MapModeItem,
  normaliseBorderDatasetId,
  OverlayDateConfig,
  OverlayGraphConfig,
  ProjectionType,
  RasterLayerVisualState,
  resolveHistoricalBordersAppearance,
  resolveStadesterBubbleSizeBounds,
  resolveStadesterLabelGuaranteedTopNBounds,
  resolveStadesterLabelPadding,
  ScaleType,
  StadesterConfig,
} from '@framework/geopng/types.ts'
import { areCssColoursEqual } from '@framework/utils/colour_utils.ts'
import { useCountryStatsAsync } from '@framework/geopng/use_country_stats_async.ts'
import { normaliseStadesterVersions, resolveDefaultStadesterDataset } from '@framework/stadester/stadester_versions.ts'
import { onConfigUpdate } from '@framework/config/config_hot_reload'
import { ATLAS_CONFIG, MAP_CONFIG, OVERLAY_GRAPH_CONFIG, PERMISSIONS_CONFIG, STADESTER_CONFIG, UserRole, getDefaultBorderColourForBasemap, getDefaultMaxConcurrentRasters, isPublicBuild, isRoleAllowed } from '@common'
import { useAuth } from '@framework/auth/use_auth'
import { resolveRoleBareName } from '@ui/account/account_messages'
import { AccountModal } from '@ui/account/account_modal'
import { AdminDashboardModal } from '@ui/admin/admin_dashboard_modal'
import { QueueGateOverlay } from '@ui/queue/queue_gate_overlay'
import { SidebarControls } from '@ui/leftbar/sidebar_controls'
import { MapViewer } from '@ui/map/map_viewer'
import { TimelineBar, type CustomSpeedIncrement, type PlaybackSchedulerConfig, type PlaybackSpeedMode } from '@ui/bottombar/timeline_bar'
import {
  DEFAULT_PLAYBACK_SCHEDULER_CONFIG,
  compilePlaybackSchedule,
  resolveActiveScheduleSegment,
} from '@ui/bottombar/playback_scheduler_utils'
import {
  DEFAULT_CUSTOM_SPEED_INCREMENT,
  computeCustomIncrementYearsPerSec,
  computeEffectivePlaybackSpeed,
  computeSegmentYearsPerSec,
} from '@ui/bottombar/timeline_speed_utils'
import { MobileNavBar } from '@ui/bottombar/mobile_nav_bar'
import { Icon } from '@ui/components/icon'
import { resetSourcesCollapsedDefault } from '@ui/components/sources_section'
import { resetPolitySectionCollapsedDefaults } from '@ui/map/historical_border_details_panel'
import { setMapPositionLocked } from '@ui/map/use_map_view_state'
import { useStadesterCities } from '@ui/map/use_stadester_cities'
import { isStadesterTimelineWindowCovered } from '@framework/stadester/stadester_timeline_registry.ts'
import { resolveStadesterDateQuery } from '@framework/stadester/stadester_utils'
import { useContinuousLandMask } from '@framework/raster/land_mask_client.ts'
import {
  resolveActiveMonthlyKeyframeContext,
  type MonthlyKeyframeContext,
} from '@framework/raster/monthly_keyframe_utils.ts'
import {
  buildDefaultRasterVisualState,
  resolveLayerById,
  useMultiRasterPipeline,
} from '@framework/raster/use_multi_raster_pipeline.ts'
import { useRasterPipeline } from '@framework/raster/use_raster_pipeline.ts'
import { useRasterRenderer } from '@framework/raster/use_raster_renderer.ts'
import { reconcileLayerZOrder } from '@ui/map/deck_layer_z_order.ts'
import type { ActiveRasterSidebarItem } from '@ui/leftbar/sidebar_visualisation_section'
import type { LayerZOrderDisplayEntry } from '@ui/rightbar/mapmodes/layer_z_order_list'
import type { MapmodeSettingsKey } from '@ui/rightbar/mapmodes/mapmode_settings_popout'
import { useTimelapseExportOrchestrator } from '@ui/export/use_timelapse_export_orchestrator.ts'
import { useLocalisation } from '@localisation'
import { UfDate } from '@framework/utils/uf_date'
import '@framework/config/url_ids_client'
import '@framework/config/url_routing_client'
import { getAppViewportSize, installMobileDesktopViewportReset, isMobileDesktopMode } from '@framework/utils/mobile_viewport.ts'
import {
  resolveInitialClientUrl,
  resolveShortUrlAsync,
  splitRelativeUrl,
  type InitialClientUrlResolution,
} from '@framework/utils/url_hash_client.ts'
import {
  isDateLockedToNow,
  parseUrlState,
  type ParsedUrlState,
  type UrlCameraState,
} from '@framework/utils/url_state.ts'
import {
  loadUserSettings,
  mergeInitialStateWithSavedSettings,
  type PersistedUserSettings,
} from '@framework/utils/user_settings_storage.ts'
import type { RsnaConfig } from '@ui/map/use_rsna_layer'
import { useAppLayoutState } from './use_app_layout_state'
import { useHeadlessExport } from './export/use_headless_export'
import { useRenderDriver } from '@framework/video_render/use_render_driver.ts'
import type { RenderCountdownState } from '@framework/video_render/render_driver_types.ts'
import {
  isRenderDriverActiveInBrowser,
  isVideoRenderAllowedInBrowser,
} from '@framework/video_render/video_render_port_guard.ts'
import { getDefaultSelectorsForLayer, useAppLayersSync } from './use_app_layers_sync'
import { useAppDrawState } from './use_app_draw_state'
import { useAppFileUpload } from './use_app_file_upload'
import { useAppRasterBounds } from './use_app_raster_bounds'
import { buildInitialMapModes, useAppSettingsPersistence } from './use_app_settings_persistence'
import { useAppSettingsIo } from './use_app_settings_io'
import { useAppUrlSync } from './use_app_url_sync'

export { getDefaultSelectorsForLayer }

let AnalyticsDrawer = lazy(() =>
  import('@ui/rightbar/analytics_drawer').then((arg0_m) => ({ default: arg0_m.AnalyticsDrawer }))
)
let OverlayCompositorManager = lazy(() =>
  import('@ui/map/overlay_compositor_manager').then((arg0_m) => ({ default: arg0_m.OverlayCompositorManager }))
)
let VideoExportModal = lazy(() =>
  import('@ui/export/video_export_modal').then((arg0_m) => ({ default: arg0_m.VideoExportModal }))
)

/**
 * Synchronises the root `<html>` element's theme attribute, class list, and native colour-scheme hint.
 *
 * @param {boolean} arg0_light_mode
 *
 * @returns {void}
 */
function applyDocumentTheme (arg0_light_mode: boolean): void {
  //Convert from parameters
  let light_mode = Boolean(arg0_light_mode)

  //Guard clauses
  if (typeof document === 'undefined')
    return

  //Function body
  let root_el = document.documentElement
  root_el.setAttribute('data-theme', light_mode ? 'light' : 'dark')
  root_el.classList.toggle('dark', !light_mode)
  root_el.classList.toggle('light', light_mode)
  root_el.style.colorScheme = light_mode ? 'light' : 'dark'
}


/**
 * Builds a complete `OverlayGraphConfig` by merging static defaults with optional partial overrides.
 *
 * @param {ParsedUrlState['overlayGraph']} [arg0_override]
 *
 * @returns {OverlayGraphConfig}
 */
function buildOverlayGraphConfig (arg0_override?: ParsedUrlState['overlayGraph']): OverlayGraphConfig {
  //Convert from parameters
  let override = arg0_override

  //Declare local instance variables
  let default_appearance = OVERLAY_GRAPH_CONFIG?.defaultAppearance || DEFAULT_OVERLAY_GRAPH_APPEARANCE
  let default_border_mode = OVERLAY_GRAPH_CONFIG?.defaultBorderMode || DEFAULT_OVERLAY_GRAPH_CONFIG.borderMode
  let default_chart_order = OVERLAY_GRAPH_CONFIG?.defaultChartOrder || DEFAULT_OVERLAY_GRAPH_CHART_ORDER
  let default_counts = OVERLAY_GRAPH_CONFIG?.defaultCounts || DEFAULT_OVERLAY_GRAPH_CONFIG.counts
  let default_layout = OVERLAY_GRAPH_CONFIG?.defaultLayout || DEFAULT_OVERLAY_GRAPH_CONFIG.size
  let default_region_preset = OVERLAY_GRAPH_CONFIG?.defaultRegionPreset || DEFAULT_OVERLAY_GRAPH_CONFIG.regionPreset || 'world'
  let position: OverlayGraphConfig['position'] = null

  //Function body
  if (override?.position)
    position = { ...override.position }

  //Return statement
  return {
    appearance: {
      ...DEFAULT_OVERLAY_GRAPH_APPEARANCE,
      ...default_appearance,
      ...(override?.appearance || {}),
    },
    borderMode: override?.borderMode || default_border_mode,
    chartOrder: Array.isArray(override?.chartOrder)
      ? [...override.chartOrder]
      : [...default_chart_order],
    counts: {
      area: override?.counts?.area ?? default_counts.area ?? DEFAULT_OVERLAY_GRAPH_CONFIG.counts.area,
      ne: override?.counts?.ne ?? default_counts.ne ?? DEFAULT_OVERLAY_GRAPH_CONFIG.counts.ne,
      nw: override?.counts?.nw ?? default_counts.nw ?? DEFAULT_OVERLAY_GRAPH_CONFIG.counts.nw,
      pyramids: override?.counts?.pyramids ?? default_counts.pyramids ?? DEFAULT_OVERLAY_GRAPH_CONFIG.counts.pyramids,
      se: override?.counts?.se ?? default_counts.se ?? DEFAULT_OVERLAY_GRAPH_CONFIG.counts.se,
      sectors: override?.counts?.sectors ?? default_counts.sectors ?? DEFAULT_OVERLAY_GRAPH_CONFIG.counts.sectors,
      sw: override?.counts?.sw ?? default_counts.sw ?? DEFAULT_OVERLAY_GRAPH_CONFIG.counts.sw,
    },
    enabled: Boolean(override?.enabled),
    eventBoxWidthPx: override?.eventBoxWidthPx ?? DEFAULT_OVERLAY_GRAPH_CONFIG.eventBoxWidthPx,
    locked: Boolean(override?.locked),
    position: position,
    regionPreset: override?.regionPreset || default_region_preset,
    showStatisticalRegions: Boolean(override?.showStatisticalRegions),
    size: {
      height: override?.size?.height ?? default_layout.height ?? DEFAULT_OVERLAY_GRAPH_CONFIG.size.height,
      width: override?.size?.width ?? default_layout.width ?? DEFAULT_OVERLAY_GRAPH_CONFIG.size.width,
    },
    ...(Array.isArray(override?.windows) ? { windows: override.windows } : {}),
  }
}


/**
 * Main application root component managing raster datasets, map layers, and reactive view state.
 *
 * @returns {React.ReactElement}
 */
export let App: React.FC = function () {
  //Function body
  let {
    effective_initial_state,
    initial_url_resolution,
    is_full_share_url,
    saved_user_settings,
  } = useMemo<{
    effective_initial_state: ParsedUrlState
    initial_url_resolution: InitialClientUrlResolution
    is_full_share_url: boolean
    saved_user_settings: PersistedUserSettings | null
  }>(() => {
    let resolution = resolveInitialClientUrl()
    let url_state: ParsedUrlState = (typeof window !== 'undefined')
      ? parseUrlState(resolution.pathname, resolution.search)
      : {
          hasAnyState: false,
          isDynamicUrl: false,
          isHeadlessExport: false,
          isOgCapture: false,
        }
    let full_share = resolution.isFullShareUrl
    let is_render_drv = isRenderDriverActiveInBrowser()
    let saved = (url_state.isHeadlessExport || url_state.isOgCapture || is_render_drv) ? null : loadUserSettings()
    return {
      effective_initial_state: mergeInitialStateWithSavedSettings(url_state, saved, full_share),
      initial_url_resolution: resolution,
      is_full_share_url: full_share,
      saved_user_settings: saved,
    }
  }, [])

  let {
    accountModalOpen: account_modal_open,
    effectiveMaxConcurrentRasters: auth_max_concurrent_rasters,
    guestMaxConcurrentRasters: guest_max_concurrent_rasters,
    guestRoleName: guest_role_name,
    isLoadingSession: is_loading_session,
    toggleAccountModal: toggle_account_modal,
    user: auth_user,
  } = useAuth()
  let { formatString: format_string, locale, resetLocale: reset_locale, setLocale: set_locale, t } = useLocalisation()
  let layout_state = useAppLayoutState(effective_initial_state, {
    colourbarWidth: saved_user_settings?.layout?.colourbarWidth,
    sidebarWidth: saved_user_settings?.layout?.sidebarWidth,
  })
  let {
    activeMobileTab: active_mobile_tab,
    colourbarWidth: colourbar_width,
    isHeadlessExport: is_headless_export,
    isMobile: is_mobile,
    isOgCapture: is_og_capture,
    isRenderDriver: is_render_driver,
    legendPosition: legend_position,
    setActiveMobileTab: set_active_mobile_tab,
    setColourbarWidth: set_colourbar_width,
    setLegendPosition: set_legend_position,
    setSidebarWidth: set_sidebar_width,
    setUiVisible: set_ui_visible,
    sidebarBottomClearance: sidebar_bottom_clearance,
    sidebarTopClearance: sidebar_top_clearance,
    sidebarWidth: sidebar_width,
    uiVisible: ui_visible,
  } = layout_state
  let is_mobile_client = !is_headless_export && !is_render_driver && (is_mobile || isMobileDesktopMode())
  let is_date_overlay_disabled = is_mobile_client
  let is_overlay_graph_disabled = is_mobile_client

  let [absolute_breaks, set_absolute_breaks] = useState<string>(
    effective_initial_state.visualisation?.absoluteBreaks || '0, 10, 50, 100, 500, 1000'
  )
  let [analytics_open, set_analytics_open] = useState<boolean>(false)
  let [app_mode, set_app_mode] = useState<AppMode>(
    saved_user_settings?.manualUpload?.appMode || 'Single Image'
  )
  let [basemap, set_basemap] = useState<string>(
    effective_initial_state.display?.basemap || MAP_CONFIG.basemapLayers[0]?.id || 'dark'
  )
  let [binning_config, set_binning_config] = useState<BinningConfig>(() => ({
    enabled: Boolean(effective_initial_state.binning?.enabled),
    height: effective_initial_state.binning?.height ?? 360,
    method: effective_initial_state.binning?.method ?? 'average',
    width: effective_initial_state.binning?.width ?? 720,
  }))
  let [bounds_mode, set_bounds_mode] = useState<BoundsMode>(
    effective_initial_state.visualisation?.boundsMode || 'Manual'
  )
  let [circle_overlay_config, set_circle_overlay_config] = useState<CircleOverlayConfig>(() => ({
    baseRadius: effective_initial_state.circleOverlay?.baseRadius ?? 1.0,
    enabled: Boolean(effective_initial_state.circleOverlay?.enabled),
    haloWidth: effective_initial_state.circleOverlay?.haloWidth ?? 1,
    percentileCutoff: effective_initial_state.circleOverlay?.percentileCutoff ?? 99,
    strokeWidth: effective_initial_state.circleOverlay?.strokeWidth ?? 2,
  }))
  let [clip_max, set_clip_max] = useState<boolean>(Boolean(effective_initial_state.visualisation?.clipMax))
  let [color_palette, set_color_palette] = useState<ColorPalette>(
    effective_initial_state.visualisation?.colorPalette || 'Plasma'
  )
  let [data_format, set_data_format] = useState<DataFormat>(
    saved_user_settings?.manualUpload?.dataFormat === 'int32' ? 'int32' : 'float32'
  )
  let [floating_panels_count, set_floating_panels_count] = useState<number>(0)
  let [is_manual_raster_active, set_is_manual_raster_active] = useState<boolean>(false)
  let [is_sidebar_collapsed, set_is_sidebar_collapsed] = useState<boolean>(
    Boolean(saved_user_settings?.layout?.isSidebarCollapsed)
  )
  let [manual_upload_tab, set_manual_upload_tab] = useState<'raster' | 'vector'>(
    saved_user_settings?.manualUpload?.activeTab === 'vector' ? 'vector' : 'raster'
  )
  let [mapmodes_collapsed, set_mapmodes_collapsed] = useState<boolean>(
    Boolean(saved_user_settings?.layout?.mapmodesCollapsed)
  )
  let [mapmodes_expanded_nodes, set_mapmodes_expanded_nodes] = useState<Record<string, boolean>>(() => ({
    overlays: true,
    ...(saved_user_settings?.layout?.mapmodesExpandedNodes || {}),
  }))
  let [open_folders, set_open_folders] = useState<Record<string, boolean>>(() => ({
    binning: false,
    description: true,
    manual: false,
    visual: false,
    ...(saved_user_settings?.layout?.openFolders || {}),
  }))
  let [reset_nonce, set_reset_nonce] = useState<number>(0)
  let [storage_sync_nonce, set_storage_sync_nonce] = useState<number>(0)
  let [pending_selected_country_keys, set_pending_selected_country_keys] = useState<string[] | undefined>(
    effective_initial_state.selectedCountryKeys
  )
  let [selected_country_keys_nonce, set_selected_country_keys_nonce] = useState<number>(0)
  let close_all_floating_panels_ref = useRef<() => void>(() => {})
  let floating_panels_count_ref = useRef<number>(0)

  let handle_floating_panels_state_change = useCallback((arg0_count: number, arg1_close_all: () => void) => {
    if (floating_panels_count_ref.current !== arg0_count) {
      floating_panels_count_ref.current = arg0_count
      set_floating_panels_count(arg0_count)
    }
    close_all_floating_panels_ref.current = arg1_close_all
  }, [])

  let default_data_layers = useMemo(() => MAP_CONFIG.defaultDataLayers ?? ['atlas_overlays', 'defacto_borders', 'stadester'], [])
  let default_atlas_overlays_enabled = default_data_layers.includes('atlas_overlays')
  let default_borders_enabled =
    default_data_layers.includes('defacto_borders') ||
    default_data_layers.includes('dejure_borders') ||
    default_data_layers.includes('detailed_borders') ||
    default_data_layers.includes('simplified_borders') ||
    default_data_layers.includes('historical_borders') ||
    default_data_layers.includes('statistical_borders')
  let default_border_dataset = normaliseBorderDatasetId(
    default_data_layers.find((arg0_l) =>
      arg0_l === 'defacto_borders' ||
      arg0_l === 'dejure_borders' ||
      arg0_l === 'detailed_borders' ||
      arg0_l === 'simplified_borders' ||
      arg0_l === 'statistical_borders'
    ),
    'defacto_borders'
  )
  let configured_stadester_versions = normaliseStadesterVersions(STADESTER_CONFIG?.stadester?.versions)
  let default_stadester_dataset = resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
  let default_stadester_enabled =
    default_data_layers.includes('stadester') ||
    default_data_layers.includes('stadester_cities') ||
    configured_stadester_versions.some((arg0_v) => default_data_layers.includes(arg0_v.id))

  let [heightmap_config, set_heightmap_config] = useState<HeightmapConfig>(() => ({
    blendWeight: effective_initial_state.heightmap?.blendWeight ?? 0.5,
    elevationScale: effective_initial_state.heightmap?.elevationScale ?? 800000,
    enabled: Boolean(effective_initial_state.heightmap?.enabled),
    heightScaleMode: effective_initial_state.heightmap?.heightScaleMode ?? 'linear',
    opacity: effective_initial_state.heightmap?.opacity ?? 0.9,
    opacityByPercentile: Boolean(effective_initial_state.heightmap?.opacityByPercentile),
    opacityByPercentileStrength: effective_initial_state.heightmap?.opacityByPercentileStrength ?? 1.0,
    resolutionArcmin: effective_initial_state.heightmap?.resolutionArcmin ?? 60,
  }))
  let [historical_borders_config, set_historical_borders_config] = useState<HistoricalBordersConfig>(() => {
    let url_b = effective_initial_state.borders
    let init_ds = normaliseBorderDatasetId(url_b?.dataset, default_border_dataset)
    let atlas_layer = (init_ds === 'dejure_borders')
      ? (ATLAS_CONFIG?.dejure_borders || ATLAS_CONFIG?.simplified_borders)
      : (init_ds.includes('adm') || init_ds === 'subadmin_borders')
        ? ATLAS_CONFIG?.subadmin_borders
        : (ATLAS_CONFIG?.defacto_borders || ATLAS_CONFIG?.detailed_borders)
    let resolved_appearance = resolveHistoricalBordersAppearance(atlas_layer, DEFAULT_HISTORICAL_BORDERS_CONFIG)
    let basemap_default_stroke = getDefaultBorderColourForBasemap(basemap, resolved_appearance.strokeColor)
    let init_stroke_color = url_b?.strokeColor ?? basemap_default_stroke
    let stroke_differs_from_default = Boolean(
      url_b?.strokeColor && !areCssColoursEqual(url_b.strokeColor, basemap_default_stroke)
    )
    let has_custom_stroke = Boolean(url_b?.hasCustomStrokeColor) || stroke_differs_from_default
    return {
      ...DEFAULT_HISTORICAL_BORDERS_CONFIG,
      ...resolved_appearance,
      borderStrokesAboveSettlements: url_b?.borderStrokesAboveSettlements !== undefined
        ? Boolean(url_b.borderStrokesAboveSettlements)
        : (DEFAULT_HISTORICAL_BORDERS_CONFIG.borderStrokesAboveSettlements !== false),
      dataset: init_ds,
      display_options: atlas_layer?.display_options,
      enabled: url_b?.enabled !== undefined ? url_b.enabled : default_borders_enabled,
      fillOpacity: url_b?.fillOpacity ?? resolved_appearance.fillOpacity,
      hasCustomStrokeColor: has_custom_stroke,
      lineStyle: url_b?.lineStyle ?? DEFAULT_HISTORICAL_BORDERS_CONFIG.lineStyle,
      overlaysEnabled: url_b?.overlaysEnabled !== undefined
        ? Boolean(url_b.overlaysEnabled)
        : default_atlas_overlays_enabled,
      prefixedNationalLabels: Boolean(url_b?.prefixedNationalLabels),
      showNationalLabels: Boolean(url_b?.showNationalLabels),
      showNativeNames: Boolean(url_b?.showNativeNames),
      strokeColor: init_stroke_color,
      strokeWidth: url_b?.strokeWidth ?? resolved_appearance.strokeWidth,
      unifiedTiers: url_b?.unifiedTiers ?? DEFAULT_HISTORICAL_BORDERS_CONFIG.unifiedTiers,
    }
  })
  let [info_panel_open, set_info_panel_open] = useState<boolean>(false)
  let [inspect_data, set_inspect_data] = useState<any>(null)
  let [invert_palette, set_invert_palette] = useState<boolean>(Boolean(effective_initial_state.visualisation?.invertPalette))
  let [is_locked_to_now, set_is_locked_to_now] = useState<boolean>(Boolean(effective_initial_state.isNow))
  let [is_playing, set_is_playing] = useState<boolean>(false)
  let [render_countdown, set_render_countdown] = useState<RenderCountdownState>({ remainingSec: null, totalSec: 0 })
  let initial_active_raster_state = (
    effective_initial_state.activeLayerId &&
    saved_user_settings?.rasterStates?.[effective_initial_state.activeLayerId] &&
    !effective_initial_state.isHeadlessExport &&
    !effective_initial_state.isOgCapture
  )
    ? saved_user_settings.rasterStates[effective_initial_state.activeLayerId]
    : undefined
  let [legend_opacity, set_legend_opacity] = useState<number>(initial_active_raster_state?.legendOpacity ?? 1.0)
  let [legend_subtitle, set_legend_subtitle] = useState<string>('')
  let [legend_title, set_legend_title] = useState<string>('Value')
  let [enabled_raster_ids, set_enabled_raster_ids] = useState<string[]>(() => {
    let saved_ids = (saved_user_settings as any)?.enabledRasterIds
    let url_changed_layer = Boolean(
      effective_initial_state.activeLayerId &&
      saved_user_settings?.activeLayerId &&
      effective_initial_state.activeLayerId !== saved_user_settings.activeLayerId
    )
    if (Array.isArray(saved_ids) && saved_ids.length > 0 && !effective_initial_state.isHeadlessExport && !effective_initial_state.isOgCapture && !url_changed_layer)
      return saved_ids.filter((arg0_id: any) => typeof arg0_id === 'string' && arg0_id.length > 0)
    return []
  })
  let [layer_z_order, set_layer_z_order] = useState<string[]>(() => {
    let saved_order = (saved_user_settings as any)?.layerZOrder
    if (Array.isArray(saved_order) && saved_order.length > 0 && !effective_initial_state.isHeadlessExport && !effective_initial_state.isOgCapture)
      return saved_order.filter((arg0_k: any) => typeof arg0_k === 'string' && arg0_k.length > 0)
    return []
  })
  let [raster_states, set_raster_states] = useState<Record<string, RasterLayerVisualState>>(() => {
    let saved_states = (saved_user_settings as any)?.rasterStates
    if (saved_states && typeof saved_states === 'object' && !Array.isArray(saved_states) && !effective_initial_state.isHeadlessExport && !effective_initial_state.isOgCapture)
      return { ...saved_states }
    return {}
  })
  let focused_sync_layer_id_ref = useRef<string | null>(null)
  let multi_raster_init_synced_ref = useRef<boolean>(false)
  let prev_layer_opts_id_ref = useRef<string | null>(null)
  let skip_focused_raster_sync_ref = useRef<boolean>(false)
  let [legends_visible, set_legends_visible] = useState<boolean>(
    effective_initial_state.display?.legendsVisible !== undefined
      ? effective_initial_state.display.legendsVisible
      : true
  )
  let [open_mapmode_settings_keys, set_open_mapmode_settings_keys] = useState<string[]>([])
  let mapmode_settings_opener_ref = useRef<((
    arg0_key: MapmodeSettingsKey,
    arg1_title: string,
    arg2_icon: string,
    arg3_screen?: { x: number; y: number } | null,
    arg4_toggle_if_open?: boolean
  ) => void) | null>(null)
  let register_mapmode_settings_opener = useCallback((
    arg0_fn: ((
      arg0_key: MapmodeSettingsKey,
      arg1_title: string,
      arg2_icon: string,
      arg3_screen?: { x: number; y: number } | null,
      arg4_toggle_if_open?: boolean
    ) => void) | null
  ) => {
    mapmode_settings_opener_ref.current = arg0_fn
  }, [])
  let [light_mode, set_light_mode] = useState<boolean>(() => {
    let init_light = Boolean(effective_initial_state.display?.lightMode)
    applyDocumentTheme(init_light)
    return init_light
  })
  let [log_sigma, set_log_sigma] = useState<number>(effective_initial_state.visualisation?.logSigma ?? 1.0)
  let [map_modes, set_map_modes] = useState<MapModeItem[]>(() => {
    let initial_modes = buildInitialMapModes(
      effective_initial_state,
      saved_user_settings?.mapModes,
      default_borders_enabled,
      is_full_share_url
    )
    if (!is_overlay_graph_disabled)
      return initial_modes
    return initial_modes.map((arg0_m) => arg0_m.id === 'overlay_graph' ? { ...arg0_m, active: false } : arg0_m)
  })
  let [max_val_override, set_max_val_override] = useState<string>(effective_initial_state.visualisation?.maxValOverride || '')
  let [min_val_override, set_min_val_override] = useState<string>(effective_initial_state.visualisation?.minValOverride || '')
  let [opacity, set_opacity] = useState<number>(effective_initial_state.visualisation?.opacity ?? 0.85)
  let [overlay_date_config, set_overlay_date_config] = useState<OverlayDateConfig>(() => {
    let saved_od = saved_user_settings?.timeline?.overlayDate
    return {
      ...DEFAULT_OVERLAY_DATE_CONFIG,
      ...(saved_od || {}),
      position: saved_od?.position ? { ...saved_od.position } : null,
    }
  })
  let [overlay_graph_appearance_nonce, set_overlay_graph_appearance_nonce] = useState<number>(0)
  let [overlay_graph_rects, set_overlay_graph_rects] = useState<Array<{ x1: number; x2: number; y1: number; y2: number }>>([])
  let [overlay_graph_config, set_overlay_graph_config] = useState<OverlayGraphConfig>(() => {
    let initial_og = buildOverlayGraphConfig(effective_initial_state.overlayGraph)
    if (!is_overlay_graph_disabled)
      return initial_og
    return { ...initial_og, enabled: false, showStatisticalRegions: false }
  })
  let [percentile_list, set_percentile_list] = useState<string>(
    effective_initial_state.visualisation?.percentileList || MAP_CONFIG.defaultPercentileBreaks || '0, 1, 5, 25, 50, 75, 95, 99, 100'
  )
  let [custom_speed_increment, set_custom_speed_increment] = useState<CustomSpeedIncrement>(
    () => saved_user_settings?.timeline?.customSpeedIncrement || DEFAULT_CUSTOM_SPEED_INCREMENT
  )
  let [is_scheduler_open, set_is_scheduler_open] = useState<boolean>(false)
  let [playback_scheduler, set_playback_scheduler] = useState<PlaybackSchedulerConfig>(
    () => saved_user_settings?.timeline?.playbackScheduler || DEFAULT_PLAYBACK_SCHEDULER_CONFIG
  )
  let [playback_speed, set_playback_speed] = useState<number>(saved_user_settings?.timeline?.playbackSpeed ?? 1)
  let [playback_speed_mode, set_playback_speed_mode] = useState<PlaybackSpeedMode>(
    saved_user_settings?.timeline?.playbackSpeedMode === 'custom' ? 'custom' : 'preset'
  )
  let [projection, set_projection] = useState<ProjectionType>(effective_initial_state.projection || 'Mercator')
  let [scale_type, set_scale_type] = useState<ScaleType>(effective_initial_state.visualisation?.scaleType || 'pseudo-log')
  let [selected_city_key, set_selected_city_key] = useState<string | null>(null)
  let [selected_city_point, set_selected_city_point] = useState<CityPoint | null>(null)
  let [settings_drawer_open, set_settings_drawer_open] = useState<boolean>(false)
  let [settings_focus_nonce, set_settings_focus_nonce] = useState<number>(0)
  let [show_graticule, set_show_graticule] = useState<boolean>(
    effective_initial_state.display?.showGraticule !== undefined ? effective_initial_state.display.showGraticule : true
  )
  let [show_tooltips, set_show_tooltips] = useState<boolean>(
    effective_initial_state.display?.showTooltips !== undefined ? effective_initial_state.display.showTooltips : true
  )
  let [snap_to_keyframes, set_snap_to_keyframes] = useState<boolean>(Boolean(effective_initial_state.visualisation?.snapToKeyframes))
  let [stadester_config, set_stadester_config] = useState<StadesterConfig>(() => {
    let opts = STADESTER_CONFIG?.stadester?.display_options || {}
    let bubble_bounds = resolveStadesterBubbleSizeBounds(STADESTER_CONFIG?.stadester)
    let raw_bubble_size = effective_initial_state.stadester?.bubbleSize ?? opts.bubble_size ?? opts.bubbleSize ?? 0.4
    let clamped_bubble_size = Math.min(bubble_bounds.max, Math.max(bubble_bounds.min, raw_bubble_size))
    let top_n_bounds = resolveStadesterLabelGuaranteedTopNBounds(STADESTER_CONFIG?.stadester)
    let raw_top_n = effective_initial_state.stadester?.labelGuaranteedTopN ?? top_n_bounds.defaultCount
    let clamped_top_n = Math.min(top_n_bounds.max, Math.max(top_n_bounds.min, Math.round(raw_top_n)))
    return {
      bubbleSize: clamped_bubble_size,
      capitalColorMode: effective_initial_state.stadester?.capitalColorMode ?? opts.capital_color_mode ?? opts.capitalColorMode ?? 'state',
      capitalConstantColor: effective_initial_state.stadester?.capitalConstantColor ?? opts.capital_constant_color ?? opts.capitalConstantColor ?? '#FFDC00',
      colorMode: effective_initial_state.stadester?.colorMode ?? opts.color_mode ?? opts.colorMode ?? 'growth',
      dataset: effective_initial_state.stadester?.dataset || default_stadester_dataset,
      display_options: opts,
      enabled: effective_initial_state.stadester?.enabled !== undefined ? effective_initial_state.stadester.enabled : default_stadester_enabled,
      excludedRegions: Array.isArray(effective_initial_state.stadester?.excludedRegions) ? effective_initial_state.stadester!.excludedRegions : [],
      filled: effective_initial_state.stadester?.filled ?? opts.filled ?? true,
      growthPalette: effective_initial_state.stadester?.growthPalette ?? opts.growth_palette ?? opts.growthPalette ?? 'Rainbow',
      halo: effective_initial_state.stadester?.halo ?? opts.halo ?? false,
      heuristicCulling: effective_initial_state.stadester?.heuristicCulling ?? opts.heuristic_culling ?? opts.heuristicCulling ?? true,
      labelBackgroundColor: effective_initial_state.stadester?.labelBackgroundColor ?? opts.label_background_color ?? opts.labelBackgroundColor ?? '#000000',
      labelCollision: effective_initial_state.stadester?.labelCollision ?? opts.label_collision ?? opts.labelCollision ?? true,
      labelFontSize: effective_initial_state.stadester?.labelFontSize ?? opts.label_font_size ?? opts.labelFontSize ?? 1.0,
      labelGuaranteedTopN: clamped_top_n,
      labelHalo: effective_initial_state.stadester?.labelHalo ?? opts.label_halo ?? opts.labelHalo ?? false,
      labelOpacity: effective_initial_state.stadester?.labelOpacity ?? opts.label_opacity ?? opts.labelOpacity ?? 1.0,
      labelPadding: effective_initial_state.stadester?.labelPadding ?? resolveStadesterLabelPadding(STADESTER_CONFIG?.stadester),
      largeCityContrast: effective_initial_state.stadester?.largeCityContrast ?? opts.large_city_contrast ?? opts.largeCityContrast,
      maxCities: effective_initial_state.stadester?.maxCities ?? opts.max_cities ?? opts.maxCities ?? 4000,
      minPop: effective_initial_state.stadester?.minPop ?? opts.min_pop ?? opts.minPop ?? 1000,
      opacity: effective_initial_state.stadester?.opacity ?? opts.opacity ?? 0.7,
      populationPalette: effective_initial_state.stadester?.populationPalette ?? opts.population_palette ?? opts.populationPalette ?? 'Plasma',
      regionPalette: effective_initial_state.stadester?.regionPalette ?? opts.region_palette ?? opts.regionPalette ?? 'Default',
      selectedRegions: Array.isArray(effective_initial_state.stadester?.selectedRegions) ? effective_initial_state.stadester!.selectedRegions : [],
      showCapitals: effective_initial_state.stadester?.showCapitals ?? opts.show_capitals ?? opts.showCapitals ?? true,
      showCapitalUnderlines: effective_initial_state.stadester?.showCapitalUnderlines ?? opts.show_capital_underlines ?? opts.showCapitalUnderlines ?? false,
      showLabels: effective_initial_state.stadester?.showLabels ?? opts.show_labels ?? opts.showLabels ?? true,
    }
  })
  let [timeline_collapsed, set_timeline_collapsed] = useState<boolean>(
    !is_date_overlay_disabled && Boolean(saved_user_settings?.timeline?.isCollapsed)
  )
  let [timeline_looping, set_timeline_looping] = useState<boolean>(
    Boolean(saved_user_settings?.timeline?.isLooping)
  )
  let [timeline_year, set_timeline_year] = useState<number>(() => {
    if (effective_initial_state.timelineYear !== undefined)
      return effective_initial_state.timelineYear
    return 1950
  })
  let [excluded_category_ids, set_excluded_category_ids] = useState<number[]>(
    Array.isArray(effective_initial_state.excludedCategoryIds) ? effective_initial_state.excludedCategoryIds : []
  )
  let [isolated_category_ids, set_isolated_category_ids] = useState<number[]>(
    Array.isArray(effective_initial_state.isolatedCategoryIds) ? effective_initial_state.isolatedCategoryIds : []
  )
  let [land_surface_mode, set_land_surface_mode] = useState<'raster' | 'vector'>(
    effective_initial_state.landSurfaceMode || 'raster'
  )
  let [land_opacity_by_layer, set_land_opacity_by_layer] = useState<Record<string, number>>(() => {
    let saved_lo = saved_user_settings?.landOpacityByLayer
    if (saved_lo && typeof saved_lo === 'object' && !Array.isArray(saved_lo) && !is_full_share_url)
      return { ...saved_lo }
    return {}
  })
  let [non_land_opacity_by_layer, set_non_land_opacity_by_layer] = useState<Record<string, number>>(() => {
    let saved_nlo = (saved_user_settings as any)?.nonLandOpacityByLayer
    if (saved_nlo && typeof saved_nlo === 'object' && !Array.isArray(saved_nlo) && !is_full_share_url)
      return { ...saved_nlo }
    return {}
  })
  let [sync_month_with_timeline, set_sync_month_with_timeline] = useState<boolean>(
    effective_initial_state.syncMonthWithTimeline !== undefined ? effective_initial_state.syncMonthWithTimeline : true
  )
  let [rsna_config, set_rsna_config] = useState<RsnaConfig>(() => ({
    bucket: effective_initial_state.rsna?.bucket || 'J_NATIONAL_ACCOUNTS',
    granularity: effective_initial_state.rsna?.granularity || 'active',
    indicator: effective_initial_state.rsna?.indicator || 'gdp_fy2000',
    pinnedTerritoryIds: [],
    selectedTerritoryId: null,
    source: effective_initial_state.rsna?.source || 'harmonised',
    windowYears: effective_initial_state.rsna?.windowYears || 5,
  }))
  let all_cameras_ref = useRef<Partial<Record<ProjectionType, UrlCameraState>>>({})
  let camera_state_ref = useRef<UrlCameraState>({
    bearing: effective_initial_state.camera?.bearing ?? 0,
    lat: effective_initial_state.camera?.lat ?? (MAP_CONFIG.mapDefines?.initialMercator?.latitude ?? 20),
    lng: effective_initial_state.camera?.lng ?? (MAP_CONFIG.mapDefines?.initialMercator?.longitude ?? 0),
    pitch: effective_initial_state.camera?.pitch ?? 0,
    zoom: effective_initial_state.camera?.zoom ?? (MAP_CONFIG.mapDefines?.initialMercator?.zoom ?? 0.95),
  })
  let pending_initial_layer_opts_ref = useRef<{
    excludedCategoryIds?: number[]
    isolatedCategoryIds?: number[]
    landSurfaceMode?: 'raster' | 'vector'
    rsna?: ParsedUrlState['rsna']
  } | null>(
    (
      effective_initial_state.excludedCategoryIds !== undefined ||
      effective_initial_state.isolatedCategoryIds !== undefined ||
      effective_initial_state.landSurfaceMode ||
      effective_initial_state.rsna
    )
      ? {
          excludedCategoryIds: effective_initial_state.excludedCategoryIds,
          isolatedCategoryIds: effective_initial_state.isolatedCategoryIds,
          landSurfaceMode: effective_initial_state.landSurfaceMode,
          rsna: effective_initial_state.rsna,
        }
      : null
  )
  let default_app_role: UserRole = (PERMISSIONS_CONFIG.default_role as UserRole) || 'default'
  let [user_role, set_user_role] = useState<UserRole>(() => {
    if (isPublicBuild())
      return 'default'
    let saved_role = saved_user_settings?.layout?.userRole
    if (saved_role && isRoleAllowed(saved_role))
      return saved_role
    return isRoleAllowed(default_app_role) ? default_app_role : 'default'
  })
  let effective_user_role: UserRole = isPublicBuild()
    ? (auth_user ? auth_user.role : 'default')
    : user_role
  let effective_max_concurrent_rasters: number | null = useMemo(() => {
    if (is_headless_export || is_og_capture || is_render_driver)
      return null
    if (effective_user_role === 'owner')
      return null
    if (isPublicBuild())
      return auth_max_concurrent_rasters
    if (effective_user_role === 'default')
      return guest_max_concurrent_rasters
    if (auth_user && auth_user.role === effective_user_role)
      return auth_user.max_concurrent_rasters ?? null
    return getDefaultMaxConcurrentRasters(effective_user_role)
  }, [
    auth_max_concurrent_rasters,
    auth_user,
    effective_user_role,
    guest_max_concurrent_rasters,
    is_headless_export,
    is_og_capture,
    is_render_driver,
  ])
  let effective_max_concurrent_rasters_ref = useRef<number | null>(effective_max_concurrent_rasters)
  effective_max_concurrent_rasters_ref.current = effective_max_concurrent_rasters
  let effective_role_bare_name = useMemo(() => {
    let live_name: string | undefined = undefined
    if (effective_user_role === 'default')
      live_name = guest_role_name
    else if (auth_user && auth_user.role === effective_user_role)
      live_name = auth_user.role_name
    else
      live_name = PERMISSIONS_CONFIG.roles?.[effective_user_role]?.name
    return resolveRoleBareName(effective_user_role, t, live_name)
  }, [auth_user, effective_user_role, guest_role_name, t])
  let [concurrent_raster_limit_notice, set_concurrent_raster_limit_notice] = useState<string | null>(null)
  let concurrent_raster_notice_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let dismiss_concurrent_raster_limit_notice = useCallback(() => {
    if (concurrent_raster_notice_timer_ref.current !== null) {
      clearTimeout(concurrent_raster_notice_timer_ref.current)
      concurrent_raster_notice_timer_ref.current = null
    }
    set_concurrent_raster_limit_notice(null)
  }, [])
  let show_concurrent_raster_limit_notice = useCallback((arg0_limit: number) => {
    let template = t.mapmodes?.concurrentRasterLimitReached || 'As a £1£, you can only display up to £2£ concurrent rasters'
    set_concurrent_raster_limit_notice(format_string(template, effective_role_bare_name, arg0_limit))
    if (concurrent_raster_notice_timer_ref.current !== null)
      clearTimeout(concurrent_raster_notice_timer_ref.current)
    concurrent_raster_notice_timer_ref.current = setTimeout(() => {
      concurrent_raster_notice_timer_ref.current = null
      set_concurrent_raster_limit_notice(null)
    }, 5000)
  }, [effective_role_bare_name, format_string, t.mapmodes?.concurrentRasterLimitReached])
  useEffect(() => {
    return () => {
      if (concurrent_raster_notice_timer_ref.current !== null) {
        clearTimeout(concurrent_raster_notice_timer_ref.current)
        concurrent_raster_notice_timer_ref.current = null
      }
    }
  }, [])
  let [video_export_open, set_video_export_open] = useState<boolean>(false)

  let basemap_ref = useRef<string>(basemap)
  basemap_ref.current = basemap

  let handle_set_basemap = useCallback<React.Dispatch<React.SetStateAction<string>>>((arg0_next) => {
    let resolved_next = (typeof arg0_next === 'function')
      ? arg0_next(basemap_ref.current)
      : arg0_next
    basemap_ref.current = resolved_next
    set_basemap(resolved_next)
    set_historical_borders_config((arg0_prev) => {
      if (arg0_prev.hasCustomStrokeColor)
        return arg0_prev
      let next_stroke = getDefaultBorderColourForBasemap(resolved_next, arg0_prev.strokeColor)
      if (arg0_prev.strokeColor && arg0_prev.strokeColor.toLowerCase() === next_stroke.toLowerCase())
        return arg0_prev
      return {
        ...arg0_prev,
        strokeColor: next_stroke,
      }
    })
  }, [])

  useEffect(() => {
    let unsub = onConfigUpdate('map', (arg0_next_config) => {
      if (arg0_next_config && typeof arg0_next_config === 'object')
        Object.assign(MAP_CONFIG, arg0_next_config)
    })
    return () => {
      unsub()
    }
  }, [])

  let raster_pipeline_ref = useRef<any>(null)
  let stadester_frame_sync_ref = useRef<boolean>(false)

  let {
    active_layer,
    active_layer_id,
    active_variable_selectors,
    available_keyframes,
    handle_change_variable_selector,
    handle_select_layer,
    is_layers_hydrated,
    is_loading_layers,
    layers,
    queue_visualisation_overrides,
    set_active_layer_id,
    set_active_variable_selectors,
  } = useAppLayersSync({
    basemap,
    default_categorical_subtitle: t.hollinger?.categoryUnit || 'classes',
    default_data_layers,
    default_stadester_enabled,
    initial_url_state: effective_initial_state,
    is_mobile,
    is_playing,
    raster_pipeline_ref,
    set_color_palette,
    set_historical_borders_config,
    set_invert_palette,
    set_legend_subtitle,
    set_legend_title,
    set_log_sigma,
    set_max_val_override,
    set_min_val_override,
    set_scale_type,
    set_stadester_config,
  })

  let {
    active_countries,
    countries_mode,
    cursor_lng_lat,
    custom_vector_dataset,
    custom_vector_features,
    custom_vector_visible,
    draw_points,
    drawn_polygon_feature,
    handle_add_country,
    handle_add_draw_point,
    handle_cancel_draw,
    handle_clear_countries,
    handle_clear_drawn_polygon,
    handle_delete_draw_point,
    handle_delete_last_draw_point,
    handle_deselect_country,
    handle_edit_drawn_polygon,
    handle_finish_draw,
    handle_insert_draw_point,
    handle_move_draw_point,
    handle_remove_custom_vector,
    handle_select_country,
    handle_toggle_countries_mode,
    handle_toggle_country,
    handle_toggle_draw,
    handle_upload_custom_vector,
    hovered_country,
    is_drawing,
    is_editing_shape,
    selected_countries,
    set_cursor_lng_lat,
    set_custom_vector_visible,
    set_drawn_polygon_feature,
    set_hovered_country,
    set_selected_countries,
  } = useAppDrawState({
    initial_countries_mode: Boolean(effective_initial_state.countriesMode),
    initial_custom_vector_visible: saved_user_settings?.manualUpload?.customVectorVisible ?? true,
    set_inspect_data,
    set_map_modes,
    set_selected_city_key,
    timeline_year,
  })

  let deferred_selected_countries = useDeferredValue(selected_countries)
  let effective_raster_app_mode: AppMode = (is_manual_raster_active && app_mode === 'Image Difference')
    ? 'Image Difference'
    : 'Single Image'
  let server_layer_format: DataFormat = (active_layer?.encoding as DataFormat) || (active_layer as any)?.format || 'float32'

  let is_hollinger_vector_only = Boolean(
    active_layer_id === 'land_surface' &&
    land_surface_mode === 'vector' &&
    !analytics_open &&
    !countries_mode &&
    !binning_config.enabled &&
    !heightmap_config.enabled &&
    !circle_overlay_config.enabled
  )

  let {
    activeFileName: active_file_name,
    clearCache: clear_raster_cache,
    diffNameA: diff_name_a,
    diffNameB: diff_name_b,
    displayRaster: pipeline_display_raster,
    isLoadingRaster: is_loading_raster,
    loadedYear: primary_raster_loaded_year,
    rasterA: raster_a,
    rasterB: raster_b,
    rasterCacheRef: raster_cache_ref,
    rasterVersion: raster_version,
    selectLayerFast: select_layer_fast,
    setActiveFileName: set_active_file_name,
    setDiffNameA: set_diff_name_a,
    setDiffNameB: set_diff_name_b,
    setRasterA: set_raster_a,
    setRasterB: set_raster_b,
    setRasterVersion: set_raster_version,
    setRawBytesA: set_raw_bytes_a,
    setRawBytesB: set_raw_bytes_b,
  } = useRasterPipeline({
    absoluteBreaks: absolute_breaks,
    activeLayer: active_layer,
    activeLayerId: active_layer_id,
    activeVariableSelectors: active_variable_selectors,
    appMode: effective_raster_app_mode,
    boundsMode: bounds_mode,
    dataFormat: server_layer_format,
    disableFastGpuPush: Boolean(video_export_open || countries_mode || binning_config.enabled || land_surface_mode === 'vector' || enabled_raster_ids.length > 1),
    isHeadlessExport: is_headless_export,
    isOgCapture: is_og_capture,
    isPlaying: is_playing,
    landOpacityByLayer: land_opacity_by_layer,
    nonLandOpacityByLayer: non_land_opacity_by_layer,
    percentileList: percentile_list,
    projection: projection,
    shouldDisableFastGpuPush: () => enabled_raster_ids_ref.current.length > 1,
    snapToKeyframes: snap_to_keyframes,
    suppressFetch: is_hollinger_vector_only || effective_max_concurrent_rasters === 0,
    syncMonthWithTimeline: sync_month_with_timeline,
    timelineYear: timeline_year,
  })

  let {
    clear_manual_rasters,
    handle_file_upload,
  } = useAppFileUpload({
    active_file_name,
    active_layer_id,
    app_mode,
    data_format,
    diff_name_a,
    diff_name_b,
    is_manual_raster_active,
    set_active_file_name,
    set_active_layer_id,
    set_bounds_mode,
    set_diff_name_a,
    set_diff_name_b,
    set_is_manual_raster_active,
    set_legend_subtitle,
    set_legend_title,
    set_max_val_override,
    set_min_val_override,
    set_raster_a,
    set_raster_b,
    set_raster_version,
    set_raw_bytes_a,
    set_raw_bytes_b,
    t,
  })

  raster_pipeline_ref.current = {
    activeFileName: active_file_name,
    clearManualRasters: clear_manual_rasters,
    diffNameA: diff_name_a,
    diffNameB: diff_name_b,
    isManualRasterActive: is_manual_raster_active,
    selectLayerFast: select_layer_fast,
    setActiveFileName: set_active_file_name,
    setDiffNameA: set_diff_name_a,
    setDiffNameB: set_diff_name_b,
    setRasterA: set_raster_a,
    setRasterB: set_raster_b,
    setRasterVersion: set_raster_version,
  }

  let {
    active_midpoint,
    active_raster,
    breaks,
    display_raster,
    max_val,
    min_val,
  } = useAppRasterBounds({
    absolute_breaks,
    active_layer,
    active_variable_selectors,
    app_mode: effective_raster_app_mode,
    binning_config,
    bounds_mode,
    max_val_override,
    min_val_override,
    percentile_list,
    pipeline_display_raster,
    raster_a,
    raster_b,
  })

  useEffect(() => {
    if (!active_layer || !active_layer_id)
      return

    //Only reset/restore layer-scoped filters when active_layer_id genuinely changes -
    //never when `/api/layers` background revalidation replaces `active_layer` with a fresh object reference.
    if (prev_layer_opts_id_ref.current === active_layer_id)
      return
    prev_layer_opts_id_ref.current = active_layer_id

    let pending = pending_initial_layer_opts_ref.current
    if (pending) {
      pending_initial_layer_opts_ref.current = null
      if (Array.isArray(pending.isolatedCategoryIds))
        set_isolated_category_ids(pending.isolatedCategoryIds)
      else
        set_isolated_category_ids([])

      if (Array.isArray(pending.excludedCategoryIds))
        set_excluded_category_ids(pending.excludedCategoryIds)
      else
        set_excluded_category_ids([])

      if (pending.landSurfaceMode)
        set_land_surface_mode(pending.landSurfaceMode)

      if (active_layer.type === 'vector.rsna') {
        let a_any = active_layer as any
        set_rsna_config((arg0_prev) => ({
          ...arg0_prev,
          bucket: pending!.rsna?.bucket || a_any.bucket || arg0_prev.bucket,
          granularity: pending!.rsna?.granularity || arg0_prev.granularity || 'active',
          indicator: pending!.rsna?.indicator || a_any.default_indicator || arg0_prev.indicator,
          source: pending!.rsna?.source || a_any.default_source || arg0_prev.source,
          windowYears: pending!.rsna?.windowYears || arg0_prev.windowYears,
        }))
      }
      return
    }

    let saved_vis = raster_states_ref.current[active_layer_id]
    set_isolated_category_ids(saved_vis?.isolatedCategoryIds ? [...saved_vis.isolatedCategoryIds] : [])
    set_excluded_category_ids(saved_vis?.excludedCategoryIds ? [...saved_vis.excludedCategoryIds] : [])

    if (active_layer.type === 'vector.rsna') {
      let a_any = active_layer as any
      set_rsna_config((arg0_prev) => ({
        ...arg0_prev,
        bucket: a_any.bucket || arg0_prev.bucket,
        granularity: arg0_prev.granularity || 'active',
        indicator: a_any.default_indicator || arg0_prev.indicator,
        source: a_any.default_source || arg0_prev.source,
      }))
    }
  }, [active_layer_id, active_layer])

  useEffect(() => {
    if (!sync_month_with_timeline || !active_layer?.sync_month_with_timeline)
      return
    //During fast playback (> 0,25x), avoid mutating month selector 60x/s which abort-starves monthly rasters
    if (is_playing && playback_speed > 0.25)
      return
    let parsed_date = UfDate.fromFractionalYear(timeline_year)
    let month_str = String(Math.max(1, Math.min(12, parsed_date.month))).padStart(2, '0')
    let curr_month = active_variable_selectors?.month
    let curr_val = Array.isArray(curr_month) ? curr_month[0] : curr_month
    if (curr_val !== month_str)
      handle_change_variable_selector('month', month_str)
  }, [sync_month_with_timeline, active_layer?.sync_month_with_timeline, is_playing, playback_speed, timeline_year, active_variable_selectors?.month, handle_change_variable_selector])

  let {
    cancelTimelapseExport: handle_stop_timelapse_export,
    isTimelapseExporting: is_timelapse_exporting,
    startTimelapseExport: handle_start_timelapse_export,
    timelapseExportPct: timelapse_export_pct,
    timelapseExportResult: timelapse_export_result,
    timelapseExportStatus: timelapse_export_status,
  } = useTimelapseExportOrchestrator({
    activeLayer: active_layer,
    activeLayerId: active_layer_id,
    activeVariableSelectors: active_variable_selectors,
    historicalBordersConfig: historical_borders_config,
    layers: layers,
    legendPosition: legend_position,
    overlayGraphConfig: overlay_graph_config,
    projection: projection,
    setIsPlaying: set_is_playing,
    setVideoExportOpen: set_video_export_open,
  })

  let compiled_playback_schedule = useMemo(
    () => compilePlaybackSchedule(playback_scheduler.items),
    [playback_scheduler.items]
  )
  let active_scheduled_segment = playback_scheduler.enabled
    ? (resolveActiveScheduleSegment(timeline_year, compiled_playback_schedule) || compiled_playback_schedule[0] || null)
    : null
  let effective_playback_speed = active_scheduled_segment
    ? computeEffectivePlaybackSpeed('custom', playback_speed, active_scheduled_segment.speed)
    : computeEffectivePlaybackSpeed(
        playback_speed_mode,
        playback_speed,
        custom_speed_increment
      )
  let effective_playback_years_per_sec = active_scheduled_segment
    ? computeCustomIncrementYearsPerSec(active_scheduled_segment.speed)
    : (playback_speed_mode === 'custom'
      ? computeCustomIncrementYearsPerSec(custom_speed_increment)
      : computeSegmentYearsPerSec(timeline_year, playback_speed, UfDate.getTimelineMilestones()))

  let integer_playback_year = (is_playing && effective_playback_speed > 0.1)
    ? ((timeline_year < 0 ? Math.ceil(timeline_year) : Math.floor(timeline_year)) || 1)
    : timeline_year
  let is_vector_annual_layer = Boolean(
    active_layer?.type === 'vector.basemap' ||
    active_layer?.type === 'vector.rsna' ||
    (active_layer_id === 'land_surface' && land_surface_mode === 'vector' && enabled_raster_ids.length <= 1)
  )
  let map_timeline_year = (
    is_playing &&
    effective_playback_speed > 0.1 &&
    is_vector_annual_layer &&
    !(sync_month_with_timeline && active_layer?.sync_month_with_timeline)
  )
    ? integer_playback_year
    : timeline_year

  let stadester_border_dataset = (
    historical_borders_config.dataset === 'dejure_borders' ||
    historical_borders_config.dataset === 'simplified_borders' ||
    historical_borders_config.dataset === 'statistical_borders'
  ) ? 'dejure_borders' : 'defacto_borders'

  let stadester_result = useStadesterCities({
    availableKeyframes: available_keyframes,
    borderDataset: stadester_border_dataset,
    config: stadester_config,
    isPlaying: is_playing,
    playbackSpeed: effective_playback_speed,
    selectedCityKey: selected_city_key,
    snapToKeyframes: snap_to_keyframes,
    year: integer_playback_year,
  })
  let expected_stadester_date = resolveStadesterDateQuery(integer_playback_year, is_playing, effective_playback_speed)
  let stadester_tl_covered = Boolean(
    is_playing &&
    isStadesterTimelineWindowCovered(
      stadester_config.dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester),
      expected_stadester_date.year,
      Math.max(0.01, stadester_config.minPop ?? 0.01),
      stadester_config.maxCities !== undefined ? stadester_config.maxCities : 4000,
      Boolean(stadester_config.display_options?.prefer_least_diacritics),
      stadester_border_dataset
    )
  )
  if (stadester_tl_covered || !stadester_config.enabled) {
    stadester_frame_sync_ref.current = false
  } else {
    stadester_frame_sync_ref.current = Boolean(
      stadester_result.isLoading ||
      (stadester_result.wireMeta !== null && stadester_result.wireMeta.year !== expected_stadester_date.year)
    )
  }
  let stadester_cities: CityPoint[] = stadester_result.cities
  let selected_city_record: CityFullRecord | null = stadester_result.selectedCity
  let effective_selected_city = useMemo<CityFullRecord | null>(() => {
    if (selected_city_record && selected_city_point) {
      let is_match = selected_city_record.key === selected_city_point.key ||
        String(selected_city_record.id) === String(selected_city_point.id) ||
        (selected_city_record as any).counterpart_key === selected_city_point.key ||
        selected_city_point.key === (selected_city_record as any).counterpart_key

      if (!is_match && selected_city_point.coords && selected_city_record.coords) {
        let dist = Math.hypot(selected_city_point.coords[0] - selected_city_record.coords[0], selected_city_point.coords[1] - selected_city_record.coords[1])
        if (dist <= 0.35)
          is_match = true
      }

      if (is_match) {
        return {
          ...selected_city_point,
          ...selected_city_record,
          capitalColor: selected_city_record.capitalColor || (selected_city_record as any).capital_color || selected_city_point.capitalColor || (selected_city_point as any).capital_color,
          capitalOf: selected_city_record.capitalOf || (selected_city_record as any).capital_state_name || selected_city_point.capitalOf || (selected_city_point as any).capital_state_name,
          capitalStateId: (selected_city_record as any).capitalStateId || (selected_city_record as any).capital_state_id || (selected_city_point as any).capitalStateId || (selected_city_point as any).capital_state_id,
          capital_color: (selected_city_record as any).capital_color || selected_city_record.capitalColor || (selected_city_point as any).capital_color || selected_city_point.capitalColor,
          capital_state_id: (selected_city_record as any).capital_state_id || (selected_city_record as any).capital_state_id || (selected_city_point as any).capital_state_id || (selected_city_point as any).capitalStateId,
          capital_state_name: (selected_city_record as any).capital_state_name || selected_city_record.capitalOf || (selected_city_point as any).capital_state_name || selected_city_point.capitalOf,
          coords: selected_city_record.coords || selected_city_point.coords,
          isCapital: (selected_city_point.isCapital !== undefined) ? selected_city_point.isCapital : Boolean(selected_city_record.isCapital || (selected_city_record as any).is_capital),
          is_capital: (selected_city_point.isCapital !== undefined) ? selected_city_point.isCapital : Boolean((selected_city_record as any).is_capital || selected_city_record.isCapital),
          name: selected_city_point.name || selected_city_record.name,
          population: (typeof selected_city_record.population === 'object' && selected_city_record.population) ? selected_city_record.population : selected_city_point.population,
          rawCoords: (selected_city_record as any).rawCoords || (selected_city_point as any).rawCoords,
        } as unknown as CityFullRecord
      }
    }
    if (selected_city_record && typeof selected_city_record.population === 'object')
      return selected_city_record
    if (selected_city_point)
      return selected_city_point as unknown as CityFullRecord
    if (selected_city_record)
      return selected_city_record
    return null
  }, [selected_city_record, selected_city_point])

  useEffect(() => {
    ; (window as any).clearRasterCache = clear_raster_cache
      ; (window as any).setStadesterConfig = set_stadester_config
      ; (window as any).stadesterConfig = stadester_config
      ; (window as any).setSelectedCityKey = set_selected_city_key
      ; (window as any).selectedCityRecord = effective_selected_city
      ; (window as any).selectedCityKey = selected_city_key
      ; (window as any).setOverlayGraphConfig = set_overlay_graph_config
      ; (window as any).setOverlayDateConfig = set_overlay_date_config
      ; (window as any).setHistoricalBordersConfig = set_historical_borders_config
  }, [clear_raster_cache, set_stadester_config, stadester_config, set_selected_city_key, effective_selected_city, selected_city_key])

  let handle_close_city_details = useCallback(() => {
    set_selected_city_key(null)
    set_selected_city_point(null)
  }, [])

  let handle_select_city = useCallback((arg0_city: CityPoint | null) => {
    if (is_drawing)
      return
    let city = arg0_city
    if (!city) {
      set_selected_city_key(null)
      set_selected_city_point(null)
    } else {
      set_selected_city_key(city.key)
      set_selected_city_point(city)
    }
  }, [is_drawing])

  let handle_app_inspect = useCallback(
    (arg0_data: any) => {
      let insp_data = arg0_data
      if (!analytics_open)
        return
      set_inspect_data(insp_data)
    },
    [analytics_open]
  )

  useHeadlessExport({
    activeLayer: active_layer,
    dataFormat: server_layer_format,
    historicalBordersConfig: historical_borders_config,
    isHeadlessExport: is_headless_export,
    layers: layers,
    overlayGraphEnabled: overlay_graph_config.enabled,
    rasterCacheRef: raster_cache_ref,
    setActiveLayerId: set_active_layer_id,
    setActiveVariableSelectors: set_active_variable_selectors,
    setColorPalette: set_color_palette,
    setInvertPalette: set_invert_palette,
    setLegendSubtitle: set_legend_subtitle,
    setLegendTitle: set_legend_title,
    setLogSigma: set_log_sigma,
    setRasterA: set_raster_a,
    setRasterB: set_raster_b,
    setRasterVersion: set_raster_version,
    setScaleType: set_scale_type,
    setTimelineYear: set_timeline_year,
    snapToKeyframes: snap_to_keyframes,
    stadesterConfig: stadester_config,
  })

  let { countryStats: country_stats, isCalculatingStats: is_calculating_stats } = useCountryStatsAsync({
    activeCountries: active_countries,
    activeRaster: display_raster || active_raster,
    isHoverOnly: false,
  })

  let effective_land_opacity = (
    !is_manual_raster_active &&
    active_layer &&
    (active_layer.id === 'land_surface' || active_layer.legend?.type === 'land_surface_triphase')
  )
    ? Math.max(0, Math.min(1, land_opacity_by_layer[active_layer.id] ?? 1.0))
    : 1.0

  let effective_non_land_opacity = (
    !is_manual_raster_active &&
    active_layer &&
    typeof active_layer.non_land_opacity === 'number' &&
    Number.isFinite(active_layer.non_land_opacity)
  )
    ? Math.max(0, Math.min(1, non_land_opacity_by_layer[active_layer.id] ?? active_layer.non_land_opacity))
    : 1.0

  let continuous_land_mask = useContinuousLandMask({
    activeLayer: (is_manual_raster_active || is_hollinger_vector_only) ? null : active_layer,
    isPlaying: is_playing,
    nonLandOpacity: effective_non_land_opacity,
    timelineYear: map_timeline_year,
  })

  //Initialise enabled_raster_ids once on first hydration if a single raster layer came from URL/defaults
  useEffect(() => {
    if (multi_raster_init_synced_ref.current || !is_layers_hydrated)
      return
    multi_raster_init_synced_ref.current = true
    if (enabled_raster_ids.length > 0 || effective_max_concurrent_rasters === 0)
      return
    if (
      active_layer &&
      active_layer_id &&
      active_layer_id !== 'default_basemap' &&
      active_layer_id !== 'basemap_only' &&
      !String(active_layer.type || '').startsWith('vector.')
    ) {
      set_enabled_raster_ids([active_layer_id])
    }
  }, [active_layer, active_layer_id, effective_max_concurrent_rasters, enabled_raster_ids.length, is_layers_hydrated])

  //Keep focused raster's persisted visual state up to date whenever sidebar/filter controls change
  useEffect(() => {
    if (!active_layer_id || !enabled_raster_ids.includes(active_layer_id))
      return
    if (skip_focused_raster_sync_ref.current || focused_sync_layer_id_ref.current !== active_layer_id) {
      skip_focused_raster_sync_ref.current = false
      focused_sync_layer_id_ref.current = active_layer_id
      return
    }
    set_raster_states((arg0_prev) => {
      let cur = arg0_prev[active_layer_id]
      let next_state: RasterLayerVisualState = {
        absoluteBreaks: absolute_breaks,
        boundsMode: bounds_mode,
        clipMax: clip_max,
        colorPalette: color_palette,
        excludedCategoryIds: excluded_category_ids,
        invertPalette: invert_palette,
        isolatedCategoryIds: isolated_category_ids,
        landOpacity: land_opacity_by_layer[active_layer_id],
        legendOpacity: legend_opacity,
        legendSubtitle: legend_subtitle,
        legendTitle: legend_title,
        logSigma: log_sigma,
        maxValOverride: max_val_override,
        minValOverride: min_val_override,
        nonLandOpacity: non_land_opacity_by_layer[active_layer_id],
        opacity: opacity,
        percentileList: percentile_list,
        scaleType: scale_type,
        variableSelectors: active_variable_selectors,
      }
      let same_arr = (arg0_a?: number[], arg1_b?: number[]): boolean => {
        let a = arg0_a || []
        let b = arg1_b || []
        if (a.length !== b.length)
          return false
        for (let k = 0; k < a.length; k++) {
          if (a[k] !== b[k])
            return false
        }
        return true
      }
      if (
        cur &&
        cur.opacity === next_state.opacity &&
        cur.legendOpacity === next_state.legendOpacity &&
        cur.colorPalette === next_state.colorPalette &&
        cur.invertPalette === next_state.invertPalette &&
        cur.scaleType === next_state.scaleType &&
        cur.logSigma === next_state.logSigma &&
        cur.boundsMode === next_state.boundsMode &&
        cur.minValOverride === next_state.minValOverride &&
        cur.maxValOverride === next_state.maxValOverride &&
        cur.clipMax === next_state.clipMax &&
        cur.percentileList === next_state.percentileList &&
        cur.absoluteBreaks === next_state.absoluteBreaks &&
        cur.legendTitle === next_state.legendTitle &&
        cur.legendSubtitle === next_state.legendSubtitle &&
        cur.landOpacity === next_state.landOpacity &&
        cur.nonLandOpacity === next_state.nonLandOpacity &&
        same_arr(cur.isolatedCategoryIds, next_state.isolatedCategoryIds) &&
        same_arr(cur.excludedCategoryIds, next_state.excludedCategoryIds) &&
        JSON.stringify(cur.variableSelectors || {}) === JSON.stringify(next_state.variableSelectors || {})
      )
        return arg0_prev
      return {
        ...arg0_prev,
        [active_layer_id]: next_state,
      }
    })
  }, [
    absolute_breaks,
    active_layer_id,
    active_variable_selectors,
    bounds_mode,
    clip_max,
    color_palette,
    enabled_raster_ids,
    excluded_category_ids,
    invert_palette,
    isolated_category_ids,
    land_opacity_by_layer,
    legend_opacity,
    legend_subtitle,
    legend_title,
    log_sigma,
    max_val_override,
    min_val_override,
    non_land_opacity_by_layer,
    opacity,
    percentile_list,
    scale_type,
  ])

  let active_overlay_ids_for_z = useMemo(() => {
    let ovs: string[] = []
    if (isBorderStrokesAboveSettlementsActive(historical_borders_config))
      ovs.push('historical_borders_strokes')
    if (stadester_config.enabled)
      ovs.push('stadester')
    if (historical_borders_config.enabled)
      ovs.push('historical_borders')
    if (isNativeNamesActive(historical_borders_config))
      ovs.push('native_names')
    if (heightmap_config.enabled)
      ovs.push('spike_map')
    if (circle_overlay_config.enabled)
      ovs.push('circle_sizing')
    if (custom_vector_visible && custom_vector_features.length > 0)
      ovs.push('custom_vector')
    if (active_layer?.type === 'vector.rsna')
      ovs.push('rsna')
    return ovs
  }, [
    active_layer?.type,
    circle_overlay_config.enabled,
    custom_vector_features.length,
    custom_vector_visible,
    heightmap_config.enabled,
    historical_borders_config.borderStrokesAboveSettlements,
    historical_borders_config.enabled,
    historical_borders_config.overlaysEnabled,
    historical_borders_config.showNativeNames,
    stadester_config.enabled,
  ])

  let effective_layer_z_order = useMemo(
    () => reconcileLayerZOrder(layer_z_order, enabled_raster_ids, active_overlay_ids_for_z),
    [active_overlay_ids_for_z, enabled_raster_ids, layer_z_order]
  )

  let primary_active_raster_entry = useMemo(() => ({
    breaks: breaks,
    colorPalette: color_palette,
    excludedCategoryIds: excluded_category_ids,
    invertPalette: invert_palette,
    isolatedCategoryIds: isolated_category_ids,
    landMask: continuous_land_mask.landMask,
    landMaskMissing: Boolean(continuous_land_mask.needed && (continuous_land_mask.isLoading || !continuous_land_mask.landMask)),
    landOpacity: effective_land_opacity,
    legendOpacity: legend_opacity,
    legendSubtitle: legend_subtitle,
    legendTitle: legend_title,
    loadedYear: primary_raster_loaded_year,
    logSigma: log_sigma,
    maxVal: max_val,
    midpoint: active_midpoint ?? null,
    minVal: min_val,
    nonLandOpacity: effective_non_land_opacity,
    opacity: opacity,
    raster: display_raster || active_raster,
    rasterVersion: raster_version,
    scaleType: scale_type,
  }), [
    active_midpoint,
    active_raster,
    breaks,
    color_palette,
    continuous_land_mask.isLoading,
    continuous_land_mask.landMask,
    continuous_land_mask.needed,
    display_raster,
    effective_land_opacity,
    effective_non_land_opacity,
    excluded_category_ids,
    invert_palette,
    isolated_category_ids,
    legend_opacity,
    legend_subtitle,
    legend_title,
    log_sigma,
    max_val,
    min_val,
    opacity,
    primary_raster_loaded_year,
    raster_version,
    scale_type,
  ])

  let pipeline_enabled_raster_ids = useMemo<string[]>(() => {
    if (is_manual_raster_active)
      return []
    if (effective_max_concurrent_rasters !== null && enabled_raster_ids.length > effective_max_concurrent_rasters)
      return enabled_raster_ids.slice(0, effective_max_concurrent_rasters)
    return enabled_raster_ids
  }, [effective_max_concurrent_rasters, enabled_raster_ids, is_manual_raster_active])

  let multi_raster_result = useMultiRasterPipeline({
    activeLayerId: active_layer_id,
    activeRasterEntry: primary_active_raster_entry,
    dataFormat: server_layer_format,
    defaultCategoricalSubtitle: t.hollinger?.categoryUnit || 'classes',
    enabledRasterIds: pipeline_enabled_raster_ids,
    isHeadlessExport: is_headless_export,
    isOgCapture: is_og_capture,
    isPlaying: is_playing,
    landOpacityByLayer: land_opacity_by_layer,
    landSurfaceMode: land_surface_mode,
    layers,
    nonLandOpacityByLayer: non_land_opacity_by_layer,
    rasterCacheRef: raster_cache_ref,
    rasterStates: raster_states,
    snapToKeyframes: snap_to_keyframes,
    syncMonthWithTimeline: sync_month_with_timeline,
    timelineYear: timeline_year,
  })

  let effective_available_keyframes = useMemo(() => {
    if (multi_raster_result.unionKeyframes.length > 0)
      return multi_raster_result.unionKeyframes
    return available_keyframes
  }, [available_keyframes, multi_raster_result.unionKeyframes])

  let active_layer_id_ref = useRef<string | null>(active_layer_id)
  active_layer_id_ref.current = active_layer_id
  let enabled_raster_ids_ref = useRef<string[]>(enabled_raster_ids)
  enabled_raster_ids_ref.current = enabled_raster_ids
  let raster_states_ref = useRef<Record<string, RasterLayerVisualState>>(raster_states)
  raster_states_ref.current = raster_states

  let apply_saved_raster_visual_state = useCallback((arg0_layer_id: string, arg1_state?: RasterLayerVisualState) => {
    let st = arg1_state
    if (!st)
      return
    skip_focused_raster_sync_ref.current = true
    set_opacity(st.opacity)
    set_legend_opacity(st.legendOpacity)
    set_color_palette(st.colorPalette)
    set_invert_palette(st.invertPalette)
    set_scale_type(st.scaleType)
    set_log_sigma(st.logSigma)
    set_bounds_mode(st.boundsMode)
    set_min_val_override(st.minValOverride)
    set_max_val_override(st.maxValOverride)
    set_clip_max(st.clipMax)
    set_percentile_list(st.percentileList)
    set_absolute_breaks(st.absoluteBreaks)
    set_legend_title(st.legendTitle)
    set_legend_subtitle(st.legendSubtitle)
    set_isolated_category_ids(st.isolatedCategoryIds || [])
    set_excluded_category_ids(st.excludedCategoryIds || [])
    if (st.variableSelectors && Object.keys(st.variableSelectors).length > 0)
      set_active_variable_selectors(st.variableSelectors)
    void arg0_layer_id
  }, [set_active_variable_selectors])

  let handle_focus_raster = useCallback((arg0_layer_id: string) => {
    let target_id = arg0_layer_id
    if (!target_id || target_id === active_layer_id_ref.current)
      return
    let saved = raster_states_ref.current[target_id]
    skip_focused_raster_sync_ref.current = true
    active_layer_id_ref.current = target_id
    handle_select_layer(target_id)
    if (saved)
      apply_saved_raster_visual_state(target_id, saved)
  }, [apply_saved_raster_visual_state, handle_select_layer])

  let handle_toggle_raster_layer = useCallback((arg0_layer_id: string) => {
    let target_id = arg0_layer_id
    if (!target_id)
      return
    if (target_id === 'default_basemap' || target_id === 'basemap_only') {
      enabled_raster_ids_ref.current = []
      active_layer_id_ref.current = target_id
      set_enabled_raster_ids([])
      handle_select_layer(target_id)
      return
    }
    let layer_obj = resolveLayerById(layers, target_id)
    if (!layer_obj || String(layer_obj.type || '').startsWith('vector.')) {
      active_layer_id_ref.current = target_id
      handle_select_layer(target_id)
      return
    }

    let cur_ids = enabled_raster_ids_ref.current
    let is_currently_enabled = cur_ids.includes(target_id)
    if (is_currently_enabled) {
      dismiss_concurrent_raster_limit_notice()
      let next_ids = cur_ids.filter((arg0_id) => arg0_id !== target_id)
      enabled_raster_ids_ref.current = next_ids
      set_enabled_raster_ids(next_ids)
      set_layer_z_order((arg0_prev) => arg0_prev.filter((arg0_k) => arg0_k !== `raster:${target_id}`))
      if (active_layer_id_ref.current === target_id) {
        if (next_ids.length > 0) {
          let next_focus = next_ids[next_ids.length - 1]
          let saved_next = raster_states_ref.current[next_focus]
          skip_focused_raster_sync_ref.current = true
          active_layer_id_ref.current = next_focus
          handle_select_layer(next_focus)
          if (saved_next)
            apply_saved_raster_visual_state(next_focus, saved_next)
        } else {
          active_layer_id_ref.current = 'default_basemap'
          handle_select_layer('default_basemap')
        }
      }
      return
    }

    if (effective_max_concurrent_rasters !== null && cur_ids.length >= effective_max_concurrent_rasters) {
      show_concurrent_raster_limit_notice(effective_max_concurrent_rasters)
      return
    }
    dismiss_concurrent_raster_limit_notice()

    let next_ids = [...cur_ids, target_id]
    let existing_vis = raster_states_ref.current[target_id]
    let init_vis = existing_vis || buildDefaultRasterVisualState(layer_obj, t.hollinger?.categoryUnit || 'classes', 0.85)
    enabled_raster_ids_ref.current = next_ids
    active_layer_id_ref.current = target_id
    if (!existing_vis) {
      raster_states_ref.current = { ...raster_states_ref.current, [target_id]: init_vis }
      set_raster_states((arg0_prev) => (arg0_prev[target_id] ? arg0_prev : { ...arg0_prev, [target_id]: init_vis }))
    }
    skip_focused_raster_sync_ref.current = true
    set_enabled_raster_ids(next_ids)
    set_layer_z_order((arg0_prev) => reconcileLayerZOrder(arg0_prev, next_ids, active_overlay_ids_for_z))
    handle_select_layer(target_id)
    apply_saved_raster_visual_state(target_id, init_vis)
  }, [
    active_overlay_ids_for_z,
    apply_saved_raster_visual_state,
    dismiss_concurrent_raster_limit_notice,
    effective_max_concurrent_rasters,
    handle_select_layer,
    layers,
    show_concurrent_raster_limit_notice,
    t.hollinger?.categoryUnit,
  ])

  let handle_select_layer_wrapped = useCallback((arg0_layer_id: string) => {
    let target_id = arg0_layer_id
    if (target_id === 'lfpr')
      target_id = 'lfpr.lfpr_female'
    else if (target_id === 'labourforce')
      target_id = 'labourforce.labourforce_total'

    if (target_id === 'default_basemap' || target_id === 'basemap_only') {
      enabled_raster_ids_ref.current = []
      set_enabled_raster_ids([])
      active_layer_id_ref.current = target_id
      handle_select_layer(target_id)
      return
    }

    let layer_obj = resolveLayerById(layers, target_id)
    let is_selectable_raster = Boolean(
      layer_obj &&
      !String(layer_obj.type || '').startsWith('vector.') &&
      !(layer_obj.sub_layers && layer_obj.sub_layers.length > 0)
    )
    if (is_selectable_raster && layer_obj) {
      let cur_ids = enabled_raster_ids_ref.current
      if (!cur_ids.includes(target_id)) {
        if (effective_max_concurrent_rasters !== null && cur_ids.length >= effective_max_concurrent_rasters) {
          show_concurrent_raster_limit_notice(effective_max_concurrent_rasters)
          return
        }
        let next_ids = [...cur_ids, target_id]
        let existing_vis = raster_states_ref.current[target_id]
        let init_vis = existing_vis || buildDefaultRasterVisualState(layer_obj, t.hollinger?.categoryUnit || 'classes', 0.85)
        enabled_raster_ids_ref.current = next_ids
        if (!existing_vis) {
          raster_states_ref.current = { ...raster_states_ref.current, [target_id]: init_vis }
          set_raster_states((arg0_prev) => (arg0_prev[target_id] ? arg0_prev : { ...arg0_prev, [target_id]: init_vis }))
        }
        set_enabled_raster_ids(next_ids)
        set_layer_z_order((arg0_prev) => reconcileLayerZOrder(arg0_prev, next_ids, active_overlay_ids_for_z))
      }
    }

    active_layer_id_ref.current = target_id
    handle_select_layer(target_id)
  }, [
    active_overlay_ids_for_z,
    effective_max_concurrent_rasters,
    handle_select_layer,
    layers,
    show_concurrent_raster_limit_notice,
    t.hollinger?.categoryUnit,
  ])

  //Clamp active raster layers if the resolved role's concurrent raster cap is lower than persisted state
  useEffect(() => {
    if (is_loading_session || effective_max_concurrent_rasters === null)
      return
    let cur_ids = enabled_raster_ids_ref.current
    if (cur_ids.length <= effective_max_concurrent_rasters) {
      if (
        effective_max_concurrent_rasters === 0 &&
        active_layer_id &&
        active_layer_id !== 'default_basemap' &&
        active_layer_id !== 'basemap_only' &&
        active_layer &&
        !String(active_layer.type || '').startsWith('vector.')
      ) {
        active_layer_id_ref.current = 'default_basemap'
        handle_select_layer('default_basemap')
      }
      return
    }

    let next_ids: string[] = []
    if (effective_max_concurrent_rasters > 0) {
      next_ids = cur_ids.slice(0, effective_max_concurrent_rasters)
      if (active_layer_id && cur_ids.includes(active_layer_id) && !next_ids.includes(active_layer_id))
        next_ids[next_ids.length - 1] = active_layer_id
    }
    let next_set = new Set<string>(next_ids)
    enabled_raster_ids_ref.current = next_ids
    set_enabled_raster_ids(next_ids)
    set_layer_z_order((arg0_prev) => arg0_prev.filter((arg0_k) => !arg0_k.startsWith('raster:') || next_set.has(arg0_k.slice('raster:'.length))))
    if (active_layer_id && !next_set.has(active_layer_id)) {
      let next_focus = next_ids.length > 0 ? next_ids[next_ids.length - 1] : 'default_basemap'
      let saved_next = next_focus !== 'default_basemap' ? raster_states_ref.current[next_focus] : undefined
      skip_focused_raster_sync_ref.current = true
      active_layer_id_ref.current = next_focus
      handle_select_layer(next_focus)
      if (saved_next)
        apply_saved_raster_visual_state(next_focus, saved_next)
    }
  }, [
    active_layer,
    active_layer_id,
    apply_saved_raster_visual_state,
    effective_max_concurrent_rasters,
    enabled_raster_ids.length,
    handle_select_layer,
    is_loading_session,
  ])

  useEffect(() => {
    ;(window as any).setActiveLayerId = handle_select_layer_wrapped
  }, [handle_select_layer_wrapped])

  let handle_change_raster_opacity = useCallback((arg0_layer_id: string, arg1_opacity: number) => {
    let clamped = Math.max(0, Math.min(1, Number.isFinite(arg1_opacity) ? arg1_opacity : 0.85))
    let existing_ref = raster_states_ref.current[arg0_layer_id]
    let base_ref = existing_ref || (() => {
      let lobj = resolveLayerById(layers, arg0_layer_id)
      return lobj ? buildDefaultRasterVisualState(lobj, t.hollinger?.categoryUnit || 'classes', clamped) : null
    })()
    if (base_ref)
      raster_states_ref.current = { ...raster_states_ref.current, [arg0_layer_id]: { ...base_ref, opacity: clamped } }
    if (arg0_layer_id === active_layer_id_ref.current)
      set_opacity(clamped)
    set_raster_states((arg0_prev) => {
      let existing = arg0_prev[arg0_layer_id]
      let base = existing || base_ref
      if (!base)
        return arg0_prev
      return {
        ...arg0_prev,
        [arg0_layer_id]: {
          ...base,
          opacity: clamped,
        },
      }
    })
  }, [layers, t.hollinger?.categoryUnit])

  let handle_change_raster_legend_opacity = useCallback((arg0_layer_id: string, arg1_opacity: number) => {
    let clamped = Math.max(0, Math.min(1, Number.isFinite(arg1_opacity) ? arg1_opacity : 1.0))
    let existing_ref = raster_states_ref.current[arg0_layer_id]
    let base_ref = existing_ref || (() => {
      let lobj = resolveLayerById(layers, arg0_layer_id)
      return lobj ? buildDefaultRasterVisualState(lobj, t.hollinger?.categoryUnit || 'classes', 0.85) : null
    })()
    if (base_ref)
      raster_states_ref.current = { ...raster_states_ref.current, [arg0_layer_id]: { ...base_ref, legendOpacity: clamped } }
    if (arg0_layer_id === active_layer_id_ref.current)
      set_legend_opacity(clamped)
    set_raster_states((arg0_prev) => {
      let existing = arg0_prev[arg0_layer_id]
      let base = existing || base_ref
      if (!base)
        return arg0_prev
      return {
        ...arg0_prev,
        [arg0_layer_id]: {
          ...base,
          legendOpacity: clamped,
        },
      }
    })
  }, [layers, t.hollinger?.categoryUnit])

  let handle_update_raster_visual_state = useCallback((
    arg0_layer_id: string,
    arg1_patch: Partial<RasterLayerVisualState>
  ) => {
    let rid = arg0_layer_id
    let patch = arg1_patch
    if (!rid || !patch)
      return

    let is_focused = rid === active_layer_id_ref.current
    if (is_focused) {
      if (patch.opacity !== undefined) set_opacity(patch.opacity)
      if (patch.legendOpacity !== undefined) set_legend_opacity(patch.legendOpacity)
      if (patch.colorPalette !== undefined) set_color_palette(patch.colorPalette)
      if (patch.invertPalette !== undefined) set_invert_palette(patch.invertPalette)
      if (patch.scaleType !== undefined) set_scale_type(patch.scaleType)
      if (patch.logSigma !== undefined) set_log_sigma(patch.logSigma)
      if (patch.boundsMode !== undefined) set_bounds_mode(patch.boundsMode)
      if (patch.minValOverride !== undefined) set_min_val_override(patch.minValOverride)
      if (patch.maxValOverride !== undefined) set_max_val_override(patch.maxValOverride)
      if (patch.clipMax !== undefined) set_clip_max(patch.clipMax)
      if (patch.percentileList !== undefined) set_percentile_list(patch.percentileList)
      if (patch.absoluteBreaks !== undefined) set_absolute_breaks(patch.absoluteBreaks)
      if (patch.legendTitle !== undefined) set_legend_title(patch.legendTitle)
      if (patch.legendSubtitle !== undefined) set_legend_subtitle(patch.legendSubtitle)
      if (patch.isolatedCategoryIds !== undefined) set_isolated_category_ids(patch.isolatedCategoryIds)
      if (patch.excludedCategoryIds !== undefined) set_excluded_category_ids(patch.excludedCategoryIds)
    }

    let existing_ref = raster_states_ref.current[rid]
    let base_ref = existing_ref || (() => {
      let lobj = resolveLayerById(layers, rid)
      return lobj ? buildDefaultRasterVisualState(lobj, t.hollinger?.categoryUnit || 'classes', 0.85) : null
    })()
    if (base_ref) {
      let merged = { ...base_ref, ...patch }
      raster_states_ref.current = { ...raster_states_ref.current, [rid]: merged }
      set_raster_states((arg0_prev) => {
        let cur = arg0_prev[rid] || base_ref
        return {
          ...arg0_prev,
          [rid]: {
            ...cur,
            ...patch,
          },
        }
      })
    }
  }, [layers, t.hollinger?.categoryUnit])

  let primary_raster_visual_state = useMemo<RasterLayerVisualState>(() => ({
    absoluteBreaks: absolute_breaks,
    boundsMode: bounds_mode,
    clipMax: clip_max,
    colorPalette: color_palette,
    excludedCategoryIds: excluded_category_ids,
    invertPalette: invert_palette,
    isolatedCategoryIds: isolated_category_ids,
    landOpacity: active_layer_id ? land_opacity_by_layer[active_layer_id] : undefined,
    legendOpacity: legend_opacity,
    legendSubtitle: legend_subtitle,
    legendTitle: legend_title,
    logSigma: log_sigma,
    maxValOverride: max_val_override,
    minValOverride: min_val_override,
    nonLandOpacity: active_layer_id ? non_land_opacity_by_layer[active_layer_id] : undefined,
    opacity: opacity,
    percentileList: percentile_list,
    scaleType: scale_type,
    variableSelectors: active_variable_selectors,
  }), [
    absolute_breaks,
    active_layer_id,
    active_variable_selectors,
    bounds_mode,
    clip_max,
    color_palette,
    excluded_category_ids,
    invert_palette,
    isolated_category_ids,
    land_opacity_by_layer,
    legend_opacity,
    legend_subtitle,
    legend_title,
    log_sigma,
    max_val_override,
    min_val_override,
    non_land_opacity_by_layer,
    opacity,
    percentile_list,
    scale_type,
  ])

  let active_raster_sidebar_items = useMemo<ActiveRasterSidebarItem[]>(() => {
    if (is_manual_raster_active || enabled_raster_ids.length === 0)
      return []
    let ordered_ids: string[] = []
    let seen = new Set<string>()
    for (let i = 0; i < effective_layer_z_order.length; i++) {
      let k = effective_layer_z_order[i]
      if (k.startsWith('raster:')) {
        let rid = k.slice('raster:'.length)
        if (enabled_raster_ids.includes(rid) && !seen.has(rid)) {
          seen.add(rid)
          ordered_ids.push(rid)
        }
      }
    }
    for (let i = 0; i < enabled_raster_ids.length; i++) {
      let rid = enabled_raster_ids[i]
      if (!seen.has(rid))
        ordered_ids.push(rid)
    }
    return ordered_ids.map((arg0_rid) => {
      let lobj = resolveLayerById(layers, arg0_rid)
      let st = raster_states[arg0_rid]
      let is_focused = arg0_rid === active_layer_id
      return {
        isFocused: is_focused,
        layerId: arg0_rid,
        legendOpacity: is_focused ? legend_opacity : (st?.legendOpacity ?? 1.0),
        name: lobj?.short_name || lobj?.name || arg0_rid,
        opacity: is_focused ? opacity : (st?.opacity ?? 0.85),
      }
    })
  }, [active_layer_id, effective_layer_z_order, enabled_raster_ids, is_manual_raster_active, layers, legend_opacity, opacity, raster_states])

  useEffect(() => {
    ;(window as any).toggleRasterLayer = handle_toggle_raster_layer
    ;(window as any).setLayerZOrder = set_layer_z_order
    ;(window as any).setLandSurfaceMode = set_land_surface_mode
    ;(window as any).setRasterOpacity = handle_change_raster_opacity
    ;(window as any).setRasterLegendOpacity = handle_change_raster_legend_opacity
    ;(window as any).setTimelineYear = set_timeline_year
    ;(window as any).enabledRasterIds = enabled_raster_ids
    ;(window as any).landSurfaceMode = land_surface_mode
    ;(window as any).layerZOrder = effective_layer_z_order
  }, [effective_layer_z_order, enabled_raster_ids, handle_change_raster_legend_opacity, handle_change_raster_opacity, handle_toggle_raster_layer, land_surface_mode])

  let { rasterBounds: raster_bounds, renderedCanvas: rendered_canvas } = useRasterRenderer({
    activeCountries: active_countries,
    activeLayer: active_layer,
    activeLayerId: active_layer_id,
    activeRaster: display_raster || active_raster,
    breaks: breaks,
    clipMax: clip_max,
    colorPalette: color_palette,
    countriesMode: countries_mode,
    countryStats: country_stats,
    excludedCategoryIds: excluded_category_ids,
    invertPalette: invert_palette,
    isolatedCategoryIds: isolated_category_ids,
    landMask: continuous_land_mask.landMask,
    landOpacity: effective_land_opacity,
    logSigma: log_sigma,
    maxVal: max_val,
    midpoint: active_midpoint,
    minVal: min_val,
    nonLandOpacity: effective_non_land_opacity,
    projection: projection,
    rasterVersion: raster_version,
    scaleType: scale_type,
    skipCpuCanvas: !video_export_open,
  })

  useLayoutEffect(() => {
    applyDocumentTheme(light_mode)
  }, [light_mode])

  let handle_set_light_mode = useCallback((arg0_light: boolean) => {
    let next_light = Boolean(arg0_light)
    applyDocumentTheme(next_light)
    set_light_mode(next_light)
  }, [])

  let handle_toggle_light_mode = useCallback(() => {
    set_light_mode((arg0_prev) => {
      let next_light = !arg0_prev
      applyDocumentTheme(next_light)
      return next_light
    })
  }, [])

  let excluded_category_ids_ref = useRef<number[]>(excluded_category_ids)
  excluded_category_ids_ref.current = excluded_category_ids
  let isolated_category_ids_ref = useRef<number[]>(isolated_category_ids)
  isolated_category_ids_ref.current = isolated_category_ids

  let handle_toggle_isolate_category = useCallback((arg0_id: number | null, arg1_mode?: 'cycle' | 'exclude') => {
    if (arg0_id === null) {
      isolated_category_ids_ref.current = []
      excluded_category_ids_ref.current = []
      set_isolated_category_ids([])
      set_excluded_category_ids([])
      return
    }

    let cur_excluded = excluded_category_ids_ref.current
    let cur_isolated = isolated_category_ids_ref.current
    let is_excluded = cur_excluded.includes(arg0_id)
    let is_isolated = cur_isolated.includes(arg0_id)
    let next_excluded = cur_excluded
    let next_isolated = cur_isolated

    if (arg1_mode === 'exclude') {
      if (is_excluded) {
        next_excluded = cur_excluded.filter((arg0_item) => arg0_item !== arg0_id)
      } else {
        next_excluded = [...cur_excluded, arg0_id]
        next_isolated = cur_isolated.filter((arg0_item) => arg0_item !== arg0_id)
      }
    } else if (is_isolated) {
      next_isolated = cur_isolated.filter((arg0_item) => arg0_item !== arg0_id)
      next_excluded = is_excluded ? cur_excluded : [...cur_excluded, arg0_id]
    } else if (is_excluded) {
      next_excluded = cur_excluded.filter((arg0_item) => arg0_item !== arg0_id)
    } else {
      next_isolated = [...cur_isolated, arg0_id]
    }

    isolated_category_ids_ref.current = next_isolated
    excluded_category_ids_ref.current = next_excluded
    set_isolated_category_ids(next_isolated)
    set_excluded_category_ids(next_excluded)
  }, [])

  let handle_change_land_opacity = useCallback((arg0_layer_id: string, arg1_opacity: number) => {
    let clamped = Math.max(0, Math.min(1, Number.isFinite(arg1_opacity) ? arg1_opacity : 1))
    set_land_opacity_by_layer((arg0_prev) => {
      if (arg0_prev[arg0_layer_id] === clamped)
        return arg0_prev
      return {
        ...arg0_prev,
        [arg0_layer_id]: clamped,
      }
    })
    set_raster_states((arg0_prev) => {
      let existing = arg0_prev[arg0_layer_id]
      if (!existing || existing.landOpacity === clamped)
        return arg0_prev
      return {
        ...arg0_prev,
        [arg0_layer_id]: {
          ...existing,
          landOpacity: clamped,
        },
      }
    })
  }, [])

  let handle_change_non_land_opacity = useCallback((arg0_layer_id: string, arg1_opacity: number) => {
    let clamped = Math.max(0, Math.min(1, Number.isFinite(arg1_opacity) ? arg1_opacity : 1))
    set_non_land_opacity_by_layer((arg0_prev) => {
      if (arg0_prev[arg0_layer_id] === clamped)
        return arg0_prev
      return {
        ...arg0_prev,
        [arg0_layer_id]: clamped,
      }
    })
    set_raster_states((arg0_prev) => {
      let existing = arg0_prev[arg0_layer_id]
      if (!existing || existing.nonLandOpacity === clamped)
        return arg0_prev
      return {
        ...arg0_prev,
        [arg0_layer_id]: {
          ...existing,
          nonLandOpacity: clamped,
        },
      }
    })
  }, [])

  let handle_change_year = useCallback((arg0_year: number) => {
    let yr = arg0_year === 0 ? 1 : arg0_year
    set_timeline_year(yr)
    set_is_locked_to_now(isDateLockedToNow(yr))
  }, [])

  let handle_step_monthly_keyframe = useCallback((arg0_year: number, arg1_month_key: string) => {
    handle_change_year(arg0_year)
    handle_change_variable_selector('month', [arg1_month_key])
  }, [handle_change_variable_selector, handle_change_year])

  let monthly_keyframe_context = useMemo<MonthlyKeyframeContext | null>(() => {
    return resolveActiveMonthlyKeyframeContext({
      activeLayer: active_layer,
      activeVariableSelectors: active_variable_selectors,
      isManualRasterActive: is_manual_raster_active,
      syncMonthWithTimeline: sync_month_with_timeline,
      timelineYear: timeline_year,
    })
  }, [active_layer, active_variable_selectors, is_manual_raster_active, sync_month_with_timeline, timeline_year])

  let {
    applyCameraState: apply_camera_state,
    applyParsedUrlState: apply_parsed_url_state,
    commitImportedUrlPath: commit_imported_url_path,
    getCurrentShareLinks: get_current_share_links,
    handleCameraCommit: handle_camera_commit,
    registerCameraSetter: register_camera_setter,
    resetUrlToDefault: reset_url_to_default,
  } = useAppUrlSync({
    absolute_breaks,
    active_layer,
    active_layer_id,
    active_variable_selectors,
    basemap,
    binning_config,
    bounds_mode,
    camera_state_ref,
    circle_overlay_config,
    clip_max,
    color_palette,
    countries_mode,
    excluded_category_ids,
    heightmap_config,
    historical_borders_config,
    invert_palette,
    is_headless_export: is_headless_export || is_render_driver,
    is_layers_hydrated,
    is_locked_to_now,
    is_og_capture,
    is_playing,
    is_timelapse_exporting,
    isolated_category_ids,
    land_surface_mode,
    layers,
    legend_position,
    light_mode,
    log_sigma,
    max_val_override,
    min_val_override,
    opacity,
    overlay_graph_config,
    percentile_list,
    projection,
    rsna_config,
    scale_type,
    selected_countries,
    set_absolute_breaks,
    set_active_layer_id,
    set_active_variable_selectors,
    set_basemap: handle_set_basemap,
    set_binning_config,
    set_bounds_mode,
    set_circle_overlay_config,
    set_clip_max,
    set_color_palette,
    set_excluded_category_ids,
    set_heightmap_config,
    set_historical_borders_config,
    set_invert_palette,
    set_is_locked_to_now,
    set_isolated_category_ids,
    set_land_surface_mode,
    set_legend_position,
    set_light_mode,
    set_log_sigma,
    set_map_modes,
    set_max_val_override,
    set_min_val_override,
    set_opacity,
    set_overlay_graph_config,
    set_percentile_list,
    set_projection,
    set_rsna_config,
    set_scale_type,
    set_show_graticule,
    set_show_tooltips,
    set_snap_to_keyframes,
    set_stadester_config,
    set_sync_month_with_timeline,
    set_timeline_year,
    set_ui_visible,
    show_graticule,
    show_tooltips,
    snap_to_keyframes,
    stadester_config,
    sync_month_with_timeline,
    timeline_year,
    toggle_countries_mode: handle_toggle_countries_mode,
    ui_visible,
  })

  let handle_toggle_analytics = useCallback(() => {
    if (is_mobile) {
      let next_open = active_mobile_tab !== 'analytics'
      set_active_mobile_tab(next_open ? 'analytics' : null)
      set_analytics_open(next_open)
      if (next_open)
        set_settings_drawer_open(false)
    } else {
      set_analytics_open((arg0_prev) => !arg0_prev)
    }
  }, [active_mobile_tab, is_mobile, set_active_mobile_tab])

  let handle_close_analytics = useCallback(() => {
    set_analytics_open(false)
    if (is_mobile)
      set_active_mobile_tab(null)
  }, [is_mobile, set_active_mobile_tab])

  let handle_toggle_settings_drawer = useCallback((arg0_open: boolean) => {
    set_settings_drawer_open(arg0_open)
    if (is_mobile) {
      if (arg0_open) {
        set_active_mobile_tab('settings')
        set_analytics_open(false)
        set_settings_focus_nonce((arg0_n) => arg0_n + 1)
      } else {
        set_active_mobile_tab((arg0_prev) => (arg0_prev === 'settings' ? null : arg0_prev))
      }
    }
  }, [is_mobile, set_active_mobile_tab])

  let handle_mobile_display_settings_active_change = useCallback((arg0_active: boolean) => {
    if (!is_mobile)
      return
    if (arg0_active)
      set_active_mobile_tab((arg0_prev) => (arg0_prev === null ? 'settings' : arg0_prev))
    else
      set_active_mobile_tab((arg0_prev) => (arg0_prev === 'settings' ? null : arg0_prev))
  }, [is_mobile, set_active_mobile_tab])

  let handle_toggle_info_panel = useCallback(() => {
    set_info_panel_open((arg0_prev) => !arg0_prev)
  }, [])

  let handle_close_info_panel = useCallback(() => {
    set_info_panel_open(false)
  }, [])

  //Handle unknown or uninjected `/v/<hash>` routes gracefully on initial client boot
  useEffect(() => {
    if (typeof window === 'undefined' || is_headless_export || is_og_capture)
      return

    if (initial_url_resolution.hashNotFound) {
      try {
        window.history.replaceState(null, '', '/')
      } catch {}
      return
    }

    if (initial_url_resolution.needsAsyncResolve && initial_url_resolution.hash) {
      let target_hash = initial_url_resolution.hash
      void resolveShortUrlAsync(target_hash).then((arg0_semantic) => {
        if (!arg0_semantic) {
          try {
            window.history.replaceState(null, '', '/')
          } catch {}
          return
        }
        let split = splitRelativeUrl(arg0_semantic)
        apply_parsed_url_state(parseUrlState(split.pathname, split.search))
      })
    }
  }, [
    apply_parsed_url_state,
    initial_url_resolution.hash,
    initial_url_resolution.hashNotFound,
    initial_url_resolution.needsAsyncResolve,
    is_headless_export,
    is_og_capture,
  ])

  let handle_toggle_ui = useCallback(() => {
    set_ui_visible((arg0_prev) => !arg0_prev)
  }, [])

  let handle_close_mobile_tab = useCallback(() => {
    set_active_mobile_tab(null)
  }, [])

  let handle_close_all_floating = useCallback(() => {
    close_all_floating_panels_ref.current()
  }, [])

  let is_video_render_allowed = isVideoRenderAllowedInBrowser()
  let handle_open_video_export = useCallback(() => {
    let can_export_video = user_role === 'owner' || Boolean(auth_user?.effective_permissions?.includes('video_export'))
    if (!isPublicBuild() && can_export_video && isVideoRenderAllowedInBrowser())
      set_video_export_open(true)
  }, [auth_user, user_role])

  let handle_select_city_key = useCallback((arg0_key: string) => {
    set_selected_city_key(arg0_key)
  }, [])

  let is_analytics_visible = !is_headless_export && !is_og_capture && ui_visible && !is_timelapse_exporting && (is_mobile ? active_mobile_tab === 'analytics' : analytics_open)

  let handle_change_user_role = useCallback((arg0_role: UserRole) => {
    let role = arg0_role
    if (isRoleAllowed(role))
      set_user_role(role)
    else
      console.warn(`[Permissions] Role switch to '${role}' not permitted in current instance.`)
  }, [])

  useEffect(() => {
    let search_params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
    let url_proj = search_params?.get('projection') as ProjectionType | null
    if (url_proj && ['EqualEarth', 'Mercator', 'Globe', 'Equirectangular'].includes(url_proj))
      set_projection(url_proj)
  }, [])

  let prev_is_mobile_culling_ref = useRef(is_mobile)
  useEffect(() => {
    if (prev_is_mobile_culling_ref.current !== is_mobile) {
      prev_is_mobile_culling_ref.current = is_mobile
      if (is_mobile) {
        set_stadester_config((arg0_prev) => ({
          ...arg0_prev,
          heuristicCulling: true,
        }))
      }
    }
  }, [is_mobile])

  //Keep Graph Overlay and Date Overlay strictly disabled for mobile clients (including on viewport resize, share-URL hydration, or settings import)
  useEffect(() => {
    if (!is_mobile_client)
      return
    set_overlay_graph_rects((arg0_prev) => (arg0_prev.length > 0 ? [] : arg0_prev))
    if (overlay_graph_config.enabled || overlay_graph_config.showStatisticalRegions) {
      set_overlay_graph_config((arg0_prev) => ({
        ...arg0_prev,
        enabled: false,
        showStatisticalRegions: false,
      }))
    }
    if (timeline_collapsed)
      set_timeline_collapsed(false)
    set_map_modes((arg0_prev) => (
      arg0_prev.some((arg0_m) => arg0_m.id === 'overlay_graph' && arg0_m.active)
        ? arg0_prev.map((arg0_m) => arg0_m.id === 'overlay_graph' ? { ...arg0_m, active: false } : arg0_m)
        : arg0_prev
    ))
  }, [is_mobile_client, overlay_graph_config.enabled, overlay_graph_config.showStatisticalRegions, timeline_collapsed])

  useEffect(() => {
    let cleanup_viewport_reset = installMobileDesktopViewportReset()
    let updateAppHeight = () => {
      let vp_size = getAppViewportSize()
      if (typeof document !== 'undefined')
        document.documentElement.style.setProperty('--app-height', `${vp_size.height}px`)
    }

    updateAppHeight()
    window.addEventListener('resize', updateAppHeight)
    window.addEventListener('orientationchange', updateAppHeight)
    if (typeof window !== 'undefined' && window.visualViewport) {
      window.visualViewport.addEventListener('resize', updateAppHeight)
      window.visualViewport.addEventListener('scroll', updateAppHeight)
    }

    return () => {
      cleanup_viewport_reset()
      window.removeEventListener('resize', updateAppHeight)
      window.removeEventListener('orientationchange', updateAppHeight)
      if (typeof window !== 'undefined' && window.visualViewport) {
        window.visualViewport.removeEventListener('resize', updateAppHeight)
        window.visualViewport.removeEventListener('scroll', updateAppHeight)
      }
    }
  }, [])

  let {
    getPersistedSettingsSnapshot: get_persisted_settings_snapshot,
    markResetSuppression: mark_reset_suppression,
    syncImportedUserSettings: sync_imported_user_settings,
  } = useAppSettingsPersistence({
    absolute_breaks,
    active_layer_id,
    active_variable_selectors,
    app_mode,
    basemap,
    binning_config,
    bounds_mode,
    circle_overlay_config,
    clip_max,
    color_palette,
    colourbar_width,
    countries_mode,
    custom_speed_increment,
    custom_vector_visible,
    data_format,
    enabled_raster_ids,
    excluded_category_ids,
    heightmap_config,
    historical_borders_config,
    invert_palette,
    is_full_share_url,
    is_headless_export: is_headless_export || is_render_driver,
    is_layers_hydrated,
    is_og_capture,
    is_sidebar_collapsed,
    isolated_category_ids,
    land_opacity_by_layer,
    land_surface_mode,
    layer_z_order,
    legend_position,
    legends_visible,
    light_mode,
    log_sigma,
    manual_upload_tab,
    map_modes,
    mapmodes_collapsed,
    mapmodes_expanded_nodes,
    max_val_override,
    min_val_override,
    non_land_opacity_by_layer,
    opacity,
    open_folders,
    overlay_date_config,
    overlay_graph_config,
    percentile_list,
    playback_scheduler,
    playback_speed,
    playback_speed_mode,
    projection,
    raster_states,
    reset_nonce,
    rsna_config,
    scale_type,
    show_graticule,
    show_tooltips,
    sidebar_width,
    snap_to_keyframes,
    stadester_config,
    sync_month_with_timeline,
    timeline_collapsed,
    timeline_looping,
    user_role,
  })

  let {
    handleExportSettings: handle_export_settings,
    handleImportSettings: handle_import_settings,
  } = useAppSettingsIo({
    active_layer_id_ref,
    all_cameras_ref,
    analytics_open,
    apply_camera_state,
    apply_document_theme: applyDocumentTheme,
    basemap_ref,
    build_overlay_graph_config: buildOverlayGraphConfig,
    camera_state_ref,
    clear_manual_rasters,
    commit_imported_url_path,
    default_app_role,
    default_border_dataset,
    default_borders_enabled,
    default_data_layers,
    default_stadester_enabled,
    drawn_polygon_feature,
    enabled_raster_ids_ref,
    excluded_category_ids_ref,
    get_current_share_links,
    get_persisted_settings_snapshot,
    handle_cancel_draw,
    handle_clear_countries,
    handle_toggle_countries_mode,
    info_panel_open,
    is_locked_to_now,
    is_mobile,
    is_scheduler_open,
    isolated_category_ids_ref,
    layers,
    legend_opacity,
    legend_subtitle,
    legend_title,
    locale,
    max_concurrent_rasters_ref: effective_max_concurrent_rasters_ref,
    on_concurrent_raster_limit_exceeded: show_concurrent_raster_limit_notice,
    pending_initial_layer_opts_ref,
    prev_layer_opts_id_ref,
    queue_visualisation_overrides,
    raster_states_ref,
    reset_locale,
    rsna_config,
    selected_city_key,
    selected_countries,
    set_absolute_breaks,
    set_active_layer_id,
    set_active_variable_selectors,
    set_analytics_open,
    set_app_mode,
    set_basemap,
    set_binning_config,
    set_bounds_mode,
    set_circle_overlay_config,
    set_clip_max,
    set_color_palette,
    set_colourbar_width,
    set_custom_speed_increment,
    set_custom_vector_visible,
    set_data_format,
    set_drawn_polygon_feature,
    set_enabled_raster_ids,
    set_excluded_category_ids,
    set_heightmap_config,
    set_historical_borders_config,
    set_info_panel_open,
    set_invert_palette,
    set_is_locked_to_now,
    set_is_playing,
    set_is_scheduler_open,
    set_is_sidebar_collapsed,
    set_isolated_category_ids,
    set_land_opacity_by_layer,
    set_land_surface_mode,
    set_layer_z_order,
    set_legend_opacity,
    set_legend_position,
    set_legends_visible,
    set_legend_subtitle,
    set_legend_title,
    set_light_mode,
    set_locale,
    set_log_sigma,
    set_manual_upload_tab,
    set_map_modes,
    set_mapmodes_collapsed,
    set_mapmodes_expanded_nodes,
    set_max_val_override,
    set_min_val_override,
    set_non_land_opacity_by_layer,
    set_opacity,
    set_open_folders,
    set_overlay_date_config,
    set_overlay_graph_config,
    set_pending_selected_country_keys,
    set_percentile_list,
    set_playback_scheduler,
    set_playback_speed,
    set_playback_speed_mode,
    set_projection,
    set_raster_a,
    set_raster_b,
    set_raster_states,
    set_raster_version,
    set_rsna_config,
    set_scale_type,
    set_selected_city_key,
    set_selected_city_point,
    set_selected_countries,
    set_selected_country_keys_nonce,
    set_show_graticule,
    set_show_tooltips,
    set_sidebar_width,
    set_snap_to_keyframes,
    set_stadester_config,
    set_storage_sync_nonce,
    set_sync_month_with_timeline,
    set_timeline_collapsed,
    set_timeline_looping,
    set_timeline_year,
    set_ui_visible,
    set_user_role,
    skip_focused_raster_sync_ref,
    sync_imported_user_settings,
    timeline_year,
    ui_visible,
  })

  useRenderDriver({
    activeLayerId: active_layer_id,
    basemap,
    enabledRasterIds: enabled_raster_ids,
    handleImportSettings: handle_import_settings,
    historicalBordersConfig: historical_borders_config,
    isLightMode: light_mode,
    isLoadingRaster: is_loading_raster,
    isLoadingSecondaryRaster: multi_raster_result.isLoadingSecondary,
    isRenderDriver: is_render_driver,
    landSurfaceMode: land_surface_mode,
    layers,
    overlayDateConfig: overlay_date_config,
    overlayGraphConfig: overlay_graph_config,
    playbackScheduler: playback_scheduler,
    setIsPlaying: set_is_playing,
    setRenderCountdown: set_render_countdown,
    setTimelineCollapsed: set_timeline_collapsed,
    setTimelineYear: set_timeline_year,
    setUiVisible: set_ui_visible,
    snapToKeyframes: snap_to_keyframes,
    stadesterConfig: stadester_config,
    syncMonthWithTimeline: sync_month_with_timeline,
    timelineYear: timeline_year,
  })

  let handle_reset_defaults = useCallback(() => {
    mark_reset_suppression()
    reset_locale()
    resetSourcesCollapsedDefault()
    resetPolitySectionCollapsedDefaults()
    setMapPositionLocked(false)
    reset_url_to_default()
    pending_initial_layer_opts_ref.current = null

    clear_manual_rasters()
    clear_raster_cache()
    set_raster_a(null)
    set_raster_b(null)
    set_raster_version((arg0_v: number) => arg0_v + 1)

    let layer_keys = Object.keys(layers)
    let configured_default_raster = default_data_layers.find((arg0_k) =>
      layer_keys.includes(arg0_k) && !arg0_k.includes('border') && !arg0_k.includes('stadester') && !isAtlasOverlaysLayerId(arg0_k)
    )
    let default_layer_id = layers.default_basemap
      ? 'default_basemap'
      : (configured_default_raster || (layers.GDP_nominal_pc ? 'GDP_nominal_pc' : (layer_keys[0] || 'default_basemap')))

    let border_layer = (default_border_dataset === 'dejure_borders')
      ? (layers.dejure_borders || layers.simplified_borders || ATLAS_CONFIG?.dejure_borders || ATLAS_CONFIG?.simplified_borders)
      : (layers.defacto_borders || layers.detailed_borders || ATLAS_CONFIG?.defacto_borders || ATLAS_CONFIG?.detailed_borders)
    let resolved_border_appearance = resolveHistoricalBordersAppearance(border_layer, DEFAULT_HISTORICAL_BORDERS_CONFIG)

    let stadester_layer = layers.stadester || STADESTER_CONFIG?.stadester
    let stad_opts = stadester_layer?.display_options || {}

    set_active_layer_id(default_layer_id)
    set_active_variable_selectors({ gender: ['t'], profession: ['agriculture'] })
    set_sync_month_with_timeline(true)
    set_land_surface_mode('raster')
    set_isolated_category_ids([])
    set_excluded_category_ids([])
    set_rsna_config({
      bucket: 'J_NATIONAL_ACCOUNTS',
      granularity: 'active',
      indicator: 'gdp_fy2000',
      pinnedTerritoryIds: [],
      selectedTerritoryId: null,
      source: 'harmonised',
      windowYears: 5,
    })

    let default_basemap = MAP_CONFIG.basemapLayers[0]?.id || 'dark'
    let default_border_stroke = getDefaultBorderColourForBasemap(default_basemap, resolved_border_appearance.strokeColor)

    set_historical_borders_config({
      ...DEFAULT_HISTORICAL_BORDERS_CONFIG,
      ...resolved_border_appearance,
      dataset: default_border_dataset,
      display_options: border_layer?.display_options,
      enabled: default_borders_enabled,
      hasCustomStrokeColor: false,
      lineStyle: DEFAULT_HISTORICAL_BORDERS_CONFIG.lineStyle,
      overlaysEnabled: default_atlas_overlays_enabled,
      strokeColor: default_border_stroke,
      unifiedTiers: DEFAULT_HISTORICAL_BORDERS_CONFIG.unifiedTiers,
    })
    let stad_bubble_bounds = resolveStadesterBubbleSizeBounds(stadester_layer || STADESTER_CONFIG?.stadester)
    let stad_top_n_bounds = resolveStadesterLabelGuaranteedTopNBounds(stadester_layer || STADESTER_CONFIG?.stadester)
    let raw_reset_bubble_size = stad_opts.bubble_size ?? stad_opts.bubbleSize ?? 0.4
    set_stadester_config({
      bubbleSize: Math.min(stad_bubble_bounds.max, Math.max(stad_bubble_bounds.min, raw_reset_bubble_size)),
      capitalColorMode: stad_opts.capital_color_mode ?? stad_opts.capitalColorMode ?? 'state',
      capitalConstantColor: stad_opts.capital_constant_color ?? stad_opts.capitalConstantColor ?? '#FFDC00',
      colorMode: stad_opts.color_mode ?? stad_opts.colorMode ?? 'growth',
      dataset: resolveDefaultStadesterDataset(stadester_layer),
      display_options: stad_opts,
      enabled: default_stadester_enabled,
      excludedRegions: [],
      filled: stad_opts.filled ?? true,
      growthPalette: stad_opts.growth_palette ?? stad_opts.growthPalette ?? 'Rainbow',
      halo: stad_opts.halo ?? false,
      heuristicCulling: is_mobile
        ? (stad_opts.mobile_heuristic_culling ?? stad_opts.mobileHeuristicCulling ?? stad_opts.heuristic_culling ?? stad_opts.heuristicCulling ?? true)
        : (stad_opts.heuristic_culling ?? stad_opts.heuristicCulling ?? true),
      labelBackgroundColor: stad_opts.label_background_color ?? stad_opts.labelBackgroundColor ?? '#000000',
      labelCollision: stad_opts.label_collision ?? stad_opts.labelCollision ?? true,
      labelFontSize: stad_opts.label_font_size ?? stad_opts.labelFontSize ?? 1.0,
      labelGuaranteedTopN: stad_top_n_bounds.defaultCount,
      labelHalo: stad_opts.label_halo ?? stad_opts.labelHalo ?? false,
      labelOpacity: stad_opts.label_opacity ?? stad_opts.labelOpacity ?? 1.0,
      labelPadding: resolveStadesterLabelPadding(stadester_layer || STADESTER_CONFIG?.stadester),
      largeCityContrast: stad_opts.large_city_contrast ?? stad_opts.largeCityContrast,
      maxCities: stad_opts.max_cities ?? stad_opts.maxCities ?? 4000,
      minPop: stad_opts.min_pop ?? stad_opts.minPop ?? 1000,
      opacity: stad_opts.opacity ?? 0.7,
      populationPalette: stad_opts.population_palette ?? stad_opts.populationPalette ?? 'Plasma',
      regionPalette: stad_opts.region_palette ?? stad_opts.regionPalette ?? 'Default',
      selectedRegions: [],
      showCapitalUnderlines: stad_opts.show_capital_underlines ?? stad_opts.showCapitalUnderlines ?? false,
      showCapitals: stad_opts.show_capitals ?? stad_opts.showCapitals ?? true,
      showLabels: stad_opts.show_labels ?? stad_opts.showLabels ?? true,
    })
    set_heightmap_config({
      blendWeight: 0.5,
      elevationScale: 800000,
      enabled: false,
      heightScaleMode: 'linear',
      opacity: 0.9,
      opacityByPercentile: false,
      opacityByPercentileStrength: 1.0,
      resolutionArcmin: 60,
    })
    set_circle_overlay_config({
      baseRadius: 1.0,
      enabled: false,
      haloWidth: 1,
      percentileCutoff: 99,
      strokeWidth: 2,
    })
    set_overlay_graph_config(buildOverlayGraphConfig())
    handle_clear_countries()
    handle_toggle_countries_mode(false)
    set_map_modes(buildInitialMapModes(null, undefined, default_borders_enabled, false))

    basemap_ref.current = default_basemap
    set_basemap(default_basemap)
    set_projection('Mercator')
    set_legend_position('top-left')
    set_legends_visible(true)
    set_light_mode(false)
    set_show_graticule(true)
    set_show_tooltips(true)
    set_ui_visible(true)

    set_opacity(0.85)
    set_legend_opacity(1.0)
    set_enabled_raster_ids([])
    set_raster_states({})
    set_layer_z_order([])
    set_land_opacity_by_layer({})
    set_non_land_opacity_by_layer({})
    set_color_palette('Plasma')
    set_invert_palette(false)
    set_clip_max(false)
    set_scale_type('pseudo-log')
    set_log_sigma(1.0)
    set_bounds_mode('Manual')
    set_min_val_override('')
    set_max_val_override('')
    set_percentile_list(MAP_CONFIG.defaultPercentileBreaks || '0, 1, 5, 25, 50, 75, 95, 99, 100')
    set_absolute_breaks('0, 10, 50, 100, 500, 1000')
    set_snap_to_keyframes(false)
    set_legend_title('Value')
    set_legend_subtitle('')

    set_binning_config({
      enabled: false,
      height: 360,
      method: 'average',
      width: 720,
    })

    set_custom_speed_increment(DEFAULT_CUSTOM_SPEED_INCREMENT)
    set_is_scheduler_open(false)
    set_playback_scheduler(DEFAULT_PLAYBACK_SCHEDULER_CONFIG)
    set_playback_speed(1)
    set_playback_speed_mode('preset')
    set_timeline_looping(false)
    set_timeline_collapsed(false)
    set_overlay_date_config({ ...DEFAULT_OVERLAY_DATE_CONFIG })

    set_manual_upload_tab('raster')
    set_app_mode('Single Image')
    set_data_format('float32')
    set_custom_vector_visible(true)

    set_sidebar_width(336)
    set_colourbar_width(336)
    set_is_sidebar_collapsed(false)
    set_open_folders({ binning: false, description: true, manual: false, visual: false })
    set_mapmodes_collapsed(false)
    set_mapmodes_expanded_nodes({ overlays: true })

    if (!isPublicBuild())
      set_user_role(isRoleAllowed(default_app_role) ? default_app_role : 'default')

    set_reset_nonce((arg0_n) => arg0_n + 1)
  }, [
    clear_manual_rasters,
    clear_raster_cache,
    default_app_role,
    default_border_dataset,
    default_borders_enabled,
    default_data_layers,
    default_stadester_enabled,
    handle_clear_countries,
    handle_toggle_countries_mode,
    is_mobile,
    layers,
    mark_reset_suppression,
    reset_locale,
    reset_url_to_default,
    set_active_layer_id,
    set_active_variable_selectors,
    set_colourbar_width,
    set_custom_vector_visible,
    set_legend_position,
    set_raster_a,
    set_raster_b,
    set_raster_version,
    set_sidebar_width,
    set_ui_visible,
  ])

  let handle_toggle_snap_to_keyframes = useCallback(
    function (arg0_snap: boolean) {
      let snap = arg0_snap
      set_snap_to_keyframes(snap)
      if (snap && available_keyframes.length > 0) {
        let closest = available_keyframes[0]
        let min_dist = Math.abs(timeline_year - closest)
        for (let i = 1; i < available_keyframes.length; i++) {
          let dist = Math.abs(timeline_year - available_keyframes[i])
          if (dist < min_dist) {
            min_dist = dist
            closest = available_keyframes[i]
          }
        }
        set_timeline_year(closest)
      }
    },
    [available_keyframes, timeline_year]
  )

  let handle_force_refresh_analytics = useCallback(() => {
    set_raster_version((arg0_v: number) => arg0_v + 1)
  }, [set_raster_version])

  useEffect(() => {
    set_map_modes((arg0_prev) =>
      arg0_prev.map((arg0_m) =>
        arg0_m.id === 'historical_borders' ? { ...arg0_m, active: historical_borders_config.enabled } : arg0_m
      )
    )
  }, [historical_borders_config.enabled])

  let handle_open_overlay_graph_appearance = useCallback(() => {
    if (is_overlay_graph_disabled)
      return
    set_overlay_graph_appearance_nonce((arg0_n) => arg0_n + 1)
  }, [is_overlay_graph_disabled])

  let handle_toggle_map_mode = useCallback((arg0_id: MapModeId) => {
    let id = arg0_id
    if (id === 'overlay_graph' && is_overlay_graph_disabled)
      return
    if (id === 'historical_borders') {
      set_historical_borders_config((arg0_prev) => ({
        ...arg0_prev,
        enabled: !arg0_prev.enabled,
      }))
    }
    set_map_modes((arg0_prev) => {
      let circle_active: boolean
      let country_active: boolean
      let overlay_graph_active: boolean
      let spike_active: boolean
      let updated = arg0_prev.map((arg0_m) => (
        arg0_m.id === id
          ? { ...arg0_m, active: (arg0_m.id === 'overlay_graph' && is_overlay_graph_disabled) ? false : !arg0_m.active }
          : (arg0_m.id === 'overlay_graph' && is_overlay_graph_disabled ? { ...arg0_m, active: false } : arg0_m)
      ))

      country_active = updated.find((arg0_m) => arg0_m.id === 'country_analysis')?.active ?? false
      spike_active = updated.find((arg0_m) => arg0_m.id === 'spike_map')?.active ?? false
      circle_active = updated.find((arg0_m) => arg0_m.id === 'circle_sizing')?.active ?? false
      overlay_graph_active = is_overlay_graph_disabled
        ? false
        : (updated.find((arg0_m) => arg0_m.id === 'overlay_graph')?.active ?? false)

      handle_toggle_countries_mode(country_active)
      set_heightmap_config((arg0_h) => ({ ...arg0_h, enabled: spike_active }))
      set_circle_overlay_config((arg0_c) => ({ ...arg0_c, enabled: circle_active }))
      set_overlay_graph_config((arg0_og) => ({
        ...arg0_og,
        enabled: overlay_graph_active,
        showStatisticalRegions: is_overlay_graph_disabled ? false : arg0_og.showStatisticalRegions,
      }))
      return updated
    })
  }, [handle_toggle_countries_mode, is_overlay_graph_disabled])

  let handle_reorder_map_modes = useCallback((arg0_new_modes: MapModeItem[]) => {
    let new_modes = arg0_new_modes
    set_map_modes(new_modes)
  }, [set_map_modes])

  let open_mapmode_settings_keys_set = useMemo(
    () => new Set(open_mapmode_settings_keys),
    [open_mapmode_settings_keys]
  )

  let layer_z_order_entries = useMemo<LayerZOrderDisplayEntry[]>(() => {
    let split_border_strokes = isBorderStrokesAboveSettlementsActive(historical_borders_config)
    let lo_t = (t.mapmodes as any)?.layerOrder || {}
    let overlay_labels: Record<string, string> = {
      circle_sizing: t.mapmodes.tools?.circleSizing || map_modes.find((arg0_m) => arg0_m.id === 'circle_sizing')?.label || 'Outlier View',
      custom_vector: (t.sidebar as any)?.manualUpload?.vectorTab || 'Custom Vector',
      historical_borders: split_border_strokes
        ? (lo_t.borderFills || 'Atlas (Border Fills)')
        : ((t.mapPanels as any)?.historicalBorders?.title || 'Atlas (Borders)'),
      historical_borders_strokes: lo_t.borderStrokes || 'Atlas (Border Strokes)',
      native_names: lo_t.nativeNames || (t.mapPanels as any)?.historicalBorders?.nativeNames || 'Native Names',
      rsna: 'rSNA Explorer',
      spike_map: t.mapmodes.tools?.spikeMap || map_modes.find((arg0_m) => arg0_m.id === 'spike_map')?.label || '3D Elevation',
      stadester: layers?.stadester?.short_name || layers?.stadester?.name || 'Stadestér (Cities)',
    }

    return effective_layer_z_order.map((arg0_key) => {
      if (arg0_key.startsWith('raster:')) {
        let rid = arg0_key.slice('raster:'.length)
        let rlayer = resolveLayerById(layers, rid)
        let rstate = raster_states[rid]
        let is_focused = rid === active_layer_id
        let eff_opacity = is_focused ? opacity : (rstate?.opacity !== undefined ? rstate.opacity : 0.85)
        let s_key: MapmodeSettingsKey = `raster:${rid}`
        return {
          icon: 'grid_on',
          id: arg0_key,
          isFocused: is_focused,
          isSettingsOpen: open_mapmode_settings_keys_set.has(s_key),
          kind: 'raster',
          label: rlayer?.short_name || rlayer?.name || rid,
          maxOpacityPct: 100,
          opacityPct: Math.round(eff_opacity*100),
          removable: true,
          settingsKey: s_key,
        }
      }

      let ov_icon = 'layers'
      let ov_max_pct = 100
      let ov_opacity_pct: number | undefined
      let ov_removable = true
      let ov_settings_key: MapmodeSettingsKey | undefined

      if (arg0_key === 'stadester') {
        ov_icon = 'location_city'
        ov_opacity_pct = Math.round((stadester_config.opacity ?? 0.7)*100)
        ov_settings_key = 'stadester'
      } else if (arg0_key === 'historical_borders') {
        ov_icon = 'flag'
        let max_fill = historical_borders_config.fillOpacityRange?.[1] ?? 0.5
        ov_max_pct = Math.max(10, Math.round(max_fill*100))
        ov_opacity_pct = Math.round((historical_borders_config.fillOpacity ?? 0.25)*100)
        ov_settings_key = 'historical_borders'
      } else if (arg0_key === 'historical_borders_strokes') {
        ov_icon = 'border_style'
        ov_removable = false
        ov_settings_key = 'atlas_overlays'
      } else if (arg0_key === 'native_names') {
        ov_icon = 'auto_stories'
        ov_removable = false
        ov_settings_key = 'atlas_overlays'
      } else if (arg0_key === 'spike_map') {
        ov_icon = 'landscape'
        ov_opacity_pct = Math.round((heightmap_config.opacity ?? 0.9)*100)
        ov_settings_key = 'spike_map'
      } else if (arg0_key === 'circle_sizing') {
        ov_icon = 'bubble_chart'
        ov_settings_key = 'circle_sizing'
      } else if (arg0_key === 'rsna') {
        ov_icon = 'texture'
        ov_settings_key = 'rsna'
      } else if (arg0_key === 'custom_vector') {
        ov_icon = 'polyline'
      }

      return {
        icon: ov_icon,
        id: arg0_key,
        isSettingsOpen: Boolean(ov_settings_key && open_mapmode_settings_keys_set.has(ov_settings_key)),
        kind: 'overlay',
        label: overlay_labels[arg0_key] || arg0_key,
        maxOpacityPct: ov_max_pct,
        opacityPct: ov_opacity_pct,
        removable: ov_removable,
        settingsKey: ov_settings_key,
      }
    })
  }, [
    active_layer_id,
    effective_layer_z_order,
    heightmap_config.opacity,
    historical_borders_config,
    layers,
    map_modes,
    opacity,
    open_mapmode_settings_keys_set,
    raster_states,
    stadester_config.opacity,
    t.mapPanels,
    t.mapmodes,
    t.sidebar,
  ])

  let handle_layer_order_opacity = useCallback((arg0_entry_id: string, arg1_opacity: number) => {
    let clamped = Math.max(0, Math.min(1, arg1_opacity))
    if (arg0_entry_id.startsWith('raster:')) {
      handle_change_raster_opacity(arg0_entry_id.slice('raster:'.length), clamped)
    } else if (arg0_entry_id === 'stadester') {
      set_stadester_config((arg0_prev) => ({ ...arg0_prev, opacity: clamped }))
    } else if (arg0_entry_id === 'historical_borders') {
      set_historical_borders_config((arg0_prev) => ({ ...arg0_prev, fillOpacity: clamped }))
    } else if (arg0_entry_id === 'spike_map') {
      set_heightmap_config((arg0_prev) => ({ ...arg0_prev, opacity: clamped }))
    }
  }, [handle_change_raster_opacity])

  let handle_remove_layer_order_entry = useCallback((arg0_entry_id: string) => {
    if (arg0_entry_id.startsWith('raster:')) {
      handle_toggle_raster_layer(arg0_entry_id.slice('raster:'.length))
    } else if (arg0_entry_id === 'stadester') {
      set_stadester_config((arg0_prev) => ({ ...arg0_prev, enabled: false }))
    } else if (arg0_entry_id === 'historical_borders') {
      set_historical_borders_config((arg0_prev) => ({ ...arg0_prev, enabled: false }))
    } else if (arg0_entry_id === 'spike_map') {
      handle_toggle_map_mode('spike_map')
    } else if (arg0_entry_id === 'circle_sizing') {
      handle_toggle_map_mode('circle_sizing')
    } else if (arg0_entry_id === 'rsna') {
      handle_select_layer_wrapped('default_basemap')
    } else if (arg0_entry_id === 'custom_vector') {
      set_custom_vector_visible(false)
    }
  }, [handle_select_layer_wrapped, handle_toggle_map_mode, handle_toggle_raster_layer, set_custom_vector_visible])

  let handle_open_mapmode_settings_from_sidebar = useCallback((
    arg0_entry: LayerZOrderDisplayEntry,
    arg1_anchor?: { x: number; y: number } | null
  ) => {
    if (!arg0_entry.settingsKey || !mapmode_settings_opener_ref.current)
      return
    if (is_mobile) {
      set_active_mobile_tab(null)
      set_mapmodes_collapsed(false)
    }
    mapmode_settings_opener_ref.current(
      arg0_entry.settingsKey,
      arg0_entry.label,
      arg0_entry.icon || 'tune',
      arg1_anchor || null,
      !is_mobile
    )
  }, [is_mobile, set_active_mobile_tab])

  let handle_update_breaks = useCallback((arg0_new_breaks: number[]) => {
    let new_breaks = arg0_new_breaks
    set_bounds_mode('Absolute')
    set_absolute_breaks(
      new_breaks
        .map((arg0_n) => {
          let formatted = Math.abs(arg0_n) >= 1 ? Math.round(arg0_n * 1000) / 1000 : Number(arg0_n.toPrecision(5))
          return formatted.toString()
        })
        .join(', ')
    )
  }, [set_absolute_breaks, set_bounds_mode])

  //Return statement
  return (
    <div
      id="dataview-app-root"
      style={{
        height: 'var(--app-height, 100dvh)',
        maxHeight: 'var(--app-height, 100dvh)',
      }}
      className="relative w-screen w-[100dvw] overflow-hidden bg-background text-foreground font-sans"
    >
      {/* Live Timelapse Recording HUD */}
      {!is_headless_export && is_timelapse_exporting && (
        <div id="timelapse-recording-hud" className="fixed top-5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-3.5 px-5 py-2.5 rounded-full bg-card border border-red-500/50 shadow-2xl text-foreground select-none">
          <span className="relative flex h-3 w-3 shrink-0">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-3 w-3 bg-red-500" />
          </span>
          <div className="flex flex-col min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-red-400">Rendering Timelapse on Server</span>
              <span className="text-xs font-mono text-muted-foreground">({timelapse_export_pct}%)</span>
            </div>
            <span className="text-[11px] text-muted-foreground truncate max-w-sm">{timelapse_export_status}</span>
          </div>
          <div className="w-20 h-1.5 bg-muted rounded-full overflow-hidden shrink-0">
            <div className="h-full bg-primary transition-all duration-150" style={{ width: `${timelapse_export_pct}%` }} />
          </div>
          <button
            type="button"
            onClick={handle_stop_timelapse_export}
            className="ml-1 px-3 py-1 bg-destructive hover:bg-destructive/90 text-destructive-foreground font-bold text-xs flex items-center gap-1.5 rounded-full shadow-xs cursor-pointer transition-colors"
            title="Cancel timelapse render job on server"
          >
            <Icon name="stop" className="text-sm" />
            <span>Cancel</span>
          </button>
        </div>
      )}

      {/* Export Result Toast Banner */}
      {!is_headless_export && timelapse_export_result && (
        <div className="fixed top-5 right-5 z-50 flex items-center gap-3 px-4 py-3 rounded-lg bg-card border border-emerald-500/40 shadow-2xl text-foreground max-w-md">
          <Icon name="check_circle" className="text-emerald-400 text-xl flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="text-xs font-bold text-emerald-400">Timelapse Saved to Server!</div>
            <div className="text-[11px] text-muted-foreground truncate" title={timelapse_export_result.path}>
              File: <span className="font-mono text-foreground">{timelapse_export_result.filename}</span>
            </div>
            <div className="text-[10px] text-muted-foreground">
              Size: {(timelapse_export_result.sizeBytes / (1024 * 1024)).toFixed(2)} MB • Saved in exports/
            </div>
          </div>
          <button
            type="button"
            onClick={() => { }}
            className="p-1 hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <Icon name="close" className="text-sm" />
          </button>
        </div>
      )}

      {/* Main Map Viewer */}
      <div className="absolute inset-0 w-full h-full overflow-hidden">
        <MapViewer
          raster={display_raster || active_raster}
          renderedCanvas={rendered_canvas}
          rasterBounds={raster_bounds}
          basemap={basemap}
          setBasemap={handle_set_basemap}
          allCamerasRef={all_cameras_ref}
          cameraStateRef={camera_state_ref}
          initialCamera={effective_initial_state.camera}
          initialSelectedCountryKeys={pending_selected_country_keys}
          selectedCountryKeysNonce={selected_country_keys_nonce}
          isLoadingRaster={is_loading_raster}
          isOgCapture={is_og_capture}
          mapmodesCollapsed={mapmodes_collapsed}
          mapmodesExpandedNodes={mapmodes_expanded_nodes}
          onCameraCommit={handle_camera_commit}
          onChangeMapmodesExpandedNodes={set_mapmodes_expanded_nodes}
          onExportSettings={handle_export_settings}
          onImportSettings={handle_import_settings}
          onResetDefaults={handle_reset_defaults}
          onToggleMapmodesCollapsed={set_mapmodes_collapsed}
          registerCameraSetter={register_camera_setter}
          resetNonce={reset_nonce}
          storageSyncNonce={storage_sync_nonce}
          setShowGraticule={set_show_graticule}
          setShowTooltips={set_show_tooltips}
          showGraticule={show_graticule}
          showTooltips={show_tooltips}
          projection={projection}
          setProjection={set_projection}
          opacity={opacity}
          palette={color_palette}
          clipMax={clip_max}
          invertPalette={invert_palette}
          minVal={min_val}
          maxVal={max_val}
          midpoint={active_midpoint}
          legendTitle={legend_title}
          legendSubtitle={legend_subtitle}
          hideColourbar={Boolean(active_layer?.hide_colourbar && !active_file_name && !diff_name_a && !diff_name_b)}
          scaleType={scale_type}
          logSigma={log_sigma}
          breaks={breaks}
          onUpdateBreaks={handle_update_breaks}
          mapModes={map_modes}
          onToggleMapMode={handle_toggle_map_mode}
          onReorderMapModes={handle_reorder_map_modes}
          heightmapConfig={heightmap_config}
          setHeightmapConfig={set_heightmap_config}
          circleOverlayConfig={circle_overlay_config}
          setCircleOverlayConfig={set_circle_overlay_config}
          overlayGraphConfig={is_overlay_graph_disabled ? undefined : overlay_graph_config}
          overlayGraphRects={(!is_overlay_graph_disabled && overlay_graph_config.enabled && overlay_graph_config.appearance?.clipUnderlyingLabels !== false) ? overlay_graph_rects : undefined}
          setOverlayGraphConfig={is_overlay_graph_disabled ? undefined : set_overlay_graph_config}
          onOpenMapmodeSettingsKeysChange={set_open_mapmode_settings_keys}
          onOpenOverlayGraphAppearance={is_overlay_graph_disabled ? undefined : handle_open_overlay_graph_appearance}
          onUpdateRasterVisualState={handle_update_raster_visual_state}
          primaryRasterVisualState={primary_raster_visual_state}
          registerMapmodeSettingsOpener={register_mapmode_settings_opener}
          cursorLngLat={cursor_lng_lat}
          customVectorDatasetId={custom_vector_dataset?.datasetId}
          customVectorFeatures={custom_vector_features}
          customVectorVisible={custom_vector_visible}
          drawPoints={draw_points}
          drawnPolygonFeature={drawn_polygon_feature}
          historicalBordersConfig={historical_borders_config}
          setHistoricalBordersConfig={set_historical_borders_config}
          isDrawing={is_drawing}
          isEditingShape={is_editing_shape}
          isMobile={is_mobile}
          onAddDrawPoint={handle_add_draw_point}
          onCancelDraw={handle_cancel_draw}
          onClearDrawnPolygon={handle_clear_drawn_polygon}
          onDeleteDrawPoint={handle_delete_draw_point}
          onDeleteLastDrawPoint={handle_delete_last_draw_point}
          onEditPolygon={handle_edit_drawn_polygon}
          onFinishDraw={handle_finish_draw}
          onFloatingPanelsStateChange={handle_floating_panels_state_change}
          onInsertDrawPoint={handle_insert_draw_point}
          onMoveDrawPoint={handle_move_draw_point}
          onSetCursorLngLat={set_cursor_lng_lat}
          onToggleDraw={handle_toggle_draw}
          analyticsOpen={is_mobile ? active_mobile_tab === 'analytics' : analytics_open}
          onToggleAnalytics={handle_toggle_analytics}
          selectedCountry={selected_countries[0] || null}
          selectedCountries={selected_countries}
          deferredSelectedCountries={deferred_selected_countries}
          countryStats={country_stats}
          isCalculatingStats={is_calculating_stats}
          onSelectCountry={handle_select_country}
          onAddCountry={handle_add_country}
          onDeselectCountry={handle_deselect_country}
          onToggleCountry={handle_toggle_country}
          onClearCountries={handle_clear_countries}
          countriesMode={countries_mode}
          onToggleCountriesMode={handle_toggle_countries_mode}
          hoveredCountry={hovered_country}
          onHoverCountry={set_hovered_country}
          settingsDrawerOpen={is_mobile ? (active_mobile_tab === 'settings' || settings_drawer_open) : settings_drawer_open}
          settingsFocusNonce={settings_focus_nonce}
          onMobileDisplaySettingsActiveChange={handle_mobile_display_settings_active_change}
          onToggleSettingsDrawer={handle_toggle_settings_drawer}
          sidebarWidth={sidebar_width}
          colourbarWidth={colourbar_width}
          onResizeColourbarWidth={set_colourbar_width}
          infoPanelOpen={info_panel_open}
          onToggleInfoPanel={handle_toggle_info_panel}
          onCloseInfoPanel={handle_close_info_panel}
          activeLayerId={active_layer_id}
          activeRasterEntries={is_manual_raster_active ? undefined : multi_raster_result.activeRasterEntries}
          activeVariableSelectors={active_variable_selectors}
          dataLayers={layers}
          enabledRasterIds={enabled_raster_ids}
          excludedCategoryIds={excluded_category_ids}
          isLoadingLayers={is_loading_layers}
          isolatedCategoryIds={isolated_category_ids}
          landMask={continuous_land_mask.landMask}
          landMaskLoading={continuous_land_mask.isLoading}
          landMaskNeeded={continuous_land_mask.needed}
          landOpacity={effective_land_opacity}
          landOpacityByLayer={land_opacity_by_layer}
          landSurfaceMode={land_surface_mode}
          layerZOrder={effective_layer_z_order}
          legendOpacity={legend_opacity}
          nonLandOpacity={effective_non_land_opacity}
          nonLandOpacityByLayer={non_land_opacity_by_layer}
          onChangeLandOpacity={handle_change_land_opacity}
          onChangeLandSurfaceMode={set_land_surface_mode}
          onChangeNonLandOpacity={handle_change_non_land_opacity}
          onChangeRasterOpacity={handle_change_raster_opacity}
          onChangeRsnaConfig={set_rsna_config}
          onChangeVariableSelector={handle_change_variable_selector}
          onIsolateCategory={handle_toggle_isolate_category}
          onInspect={handle_app_inspect}
          onReorderLayerZOrder={set_layer_z_order}
          onSelectLayer={handle_select_layer_wrapped}
          onToggleRasterLayer={handle_toggle_raster_layer}
          onToggleSyncMonth={set_sync_month_with_timeline}
          rasterStates={raster_states}
          rasterVersion={raster_version}
          rsnaConfig={rsna_config}
          syncMonthWithTimeline={sync_month_with_timeline}
          onToggleUi={handle_toggle_ui}
          uiVisible={!is_headless_export && !is_og_capture && ui_visible && !is_timelapse_exporting}
          isTimelapseExporting={is_timelapse_exporting || is_headless_export}
          legendPosition={legend_position}
          legendsVisible={legends_visible}
          lightMode={light_mode}
          onChangeLegendPosition={set_legend_position}
          onSetLightMode={handle_set_light_mode}
          onToggleLightMode={handle_toggle_light_mode}
          onCloseCityDetails={handle_close_city_details}
          onSelectCity={handle_select_city}
          fetchFullCityRecord={stadester_result.fetchFullCityRecord}
          frameSyncPendingRef={stadester_frame_sync_ref}
          selectedCity={effective_selected_city}
          selectedCityKey={selected_city_key}
          setStadesterConfig={set_stadester_config}
          stadesterCities={stadester_cities}
          stadesterConfig={stadester_config}
          stadesterIsLoading={stadester_result.isLoading}
          stadesterWireBuffer={stadester_result.wireBuffer}
          stadesterWireMeta={stadester_result.wireMeta}
          isPlaying={is_playing}
          isRenderDriver={is_render_driver}
          playbackSpeed={effective_playback_speed}
          playbackYearsPerSec={effective_playback_years_per_sec}
          snapToKeyframes={snap_to_keyframes}
          timelineYear={map_timeline_year}
          userRole={effective_user_role}
          onChangeYear={handle_change_year}
        />

        {/* ECharts Analytical View Panel (Top Right) */}
        {is_analytics_visible && (
          <Suspense fallback={null}>
            <AnalyticsDrawer
              isOpen={is_analytics_visible}
              isMobile={is_mobile}
              onToggleOpen={handle_close_analytics}
              raster={display_raster || active_raster}
              scaleType={scale_type}
              logSigma={log_sigma}
              minOverride={min_val_override !== '' ? parseFloat(min_val_override) : undefined}
              maxOverride={max_val_override !== '' ? parseFloat(max_val_override) : undefined}
              selectedCountry={selected_countries[0] || null}
              selectedCountries={selected_countries}
              onSelectCountry={handle_select_country}
              onClearCountries={handle_clear_countries}
              countryStats={selected_countries.length > 0 ? country_stats : null}
              isCalculatingStats={selected_countries.length > 0 && is_calculating_stats}
              isSettingsDrawerOpen={settings_drawer_open}
              excludedCategoryIds={excluded_category_ids}
              isolatedCategoryIds={isolated_category_ids}
              rasterKey={raster_version}
              resetNonce={reset_nonce}
              storageSyncNonce={storage_sync_nonce}
              rsnaConfig={rsna_config}
              onForceRefresh={handle_force_refresh_analytics}
              onIsolateCategory={handle_toggle_isolate_category}
              activeLayer={active_layer}
              activeVariableSelectors={active_variable_selectors}
              citiesMode={stadester_config.enabled}
              currentYear={is_analytics_visible ? map_timeline_year : 1950}
              isPlaying={is_playing}
              onSelectCity={handle_select_city_key}
              onChangeYear={handle_change_year}
              stadesterDataset={stadester_config.dataset}
              stadesterRegionPalette={stadester_config.regionPalette}
            />
          </Suspense>
        )}
      </div>

      {/* Transparent Multi-Window Cinematic Overlay Compositor (Prioritised for Timelapse Playbacks & Hide UI; disabled on mobile) */}
      {!is_og_capture && !is_overlay_graph_disabled && overlay_graph_config.enabled && (
        <Suspense fallback={null}>
          <OverlayCompositorManager
            appearanceOpenNonce={overlay_graph_appearance_nonce}
            config={overlay_graph_config}
            currentYear={timeline_year}
            defaultLeftOffset={(ui_visible && !is_sidebar_collapsed && !is_headless_export && !is_timelapse_exporting && !is_mobile) ? (sidebar_width + 24) : undefined}
            isHeadlessExport={is_headless_export}
            isLightMode={light_mode}
            isPlaying={is_playing}
            isRenderDriver={is_render_driver}
            isTimelineBarVisible={(ui_visible || is_timelapse_exporting || is_headless_export) && !(is_date_overlay_disabled ? false : timeline_collapsed)}
            isTimelapseExporting={is_timelapse_exporting}
            onOverlayRectsChange={set_overlay_graph_rects}
            overlayDateConfig={overlay_date_config}
            setConfig={set_overlay_graph_config}
            setOverlayDateConfig={set_overlay_date_config}
            showTooltips={show_tooltips}
            stadesterDataset={stadester_config.dataset}
          />
        </Suspense>
      )}

      {/* Historical Timeline Scrubber Bar / Undocked Transparent Overlay Date (Date Overlay disabled for mobile clients) */}
      {!is_og_capture && (!is_mobile || active_mobile_tab === 'timeline' || (!is_date_overlay_disabled && timeline_collapsed) || is_timelapse_exporting || is_headless_export) && (
        <TimelineBar
          availableKeyframes={effective_available_keyframes}
          currentYear={timeline_year}
          customSpeedIncrement={custom_speed_increment}
          frameSyncPendingRef={(is_headless_export || is_timelapse_exporting) ? stadester_frame_sync_ref : undefined}
          isCollapsed={is_date_overlay_disabled ? false : timeline_collapsed}
          isHeadlessExport={is_headless_export}
          isLightMode={light_mode}
          isLoading={(is_headless_export || is_timelapse_exporting) ? (is_loading_raster || multi_raster_result.isLoadingSecondary || (stadester_config.enabled && stadester_result.isLoading)) : ((is_loading_raster || multi_raster_result.isLoadingSecondary) && !is_playing)}
          isLooping={timeline_looping}
          isMobile={is_mobile}
          isPlaying={is_playing}
          isRenderDriver={is_render_driver}
          isSchedulerOpen={is_scheduler_open}
          isTimelapseExporting={is_timelapse_exporting}
          maxYear={Math.max(
            UfDate.getCurrentGmtFractionalYear(),
            effective_available_keyframes.length > 0 ? effective_available_keyframes[effective_available_keyframes.length - 1] : UfDate.getCurrentGmtFractionalYear()
          )}
          minYear={effective_available_keyframes.length > 0 ? effective_available_keyframes[0] : -10000}
          monthlyKeyframeContext={monthly_keyframe_context}
          onChangeCustomSpeedIncrement={set_custom_speed_increment}
          onChangeOverlayDateConfig={set_overlay_date_config}
          onChangeOverlayGraphConfig={is_overlay_graph_disabled ? undefined : set_overlay_graph_config}
          onChangePlaybackScheduler={set_playback_scheduler}
          onChangePlaybackSpeed={set_playback_speed}
          onChangePlaybackSpeedMode={set_playback_speed_mode}
          onChangeYear={handle_change_year}
          onClose={() => set_active_mobile_tab(null)}
          onStepMonthlyKeyframe={handle_step_monthly_keyframe}
          onToggleCollapsed={is_date_overlay_disabled ? undefined : set_timeline_collapsed}
          onToggleLoop={set_timeline_looping}
          onTogglePlay={() => set_is_playing((arg0_prev) => !arg0_prev)}
          onToggleSchedulerOpen={set_is_scheduler_open}
          onToggleSnapToKeyframes={handle_toggle_snap_to_keyframes}
          overlayDateConfig={overlay_date_config}
          overlayGraphConfig={is_overlay_graph_disabled ? undefined : overlay_graph_config}
          playbackScheduler={playback_scheduler}
          playbackSpeed={playback_speed}
          playbackSpeedMode={playback_speed_mode}
          renderCountdownOverride={is_render_driver ? render_countdown : undefined}
          snapToKeyframes={snap_to_keyframes}
          uiVisible={ui_visible}
          style={is_mobile ? {
            left: '8px',
            right: '8px',
            width: 'calc(100vw - 16px)',
          } : {
            left: 0,
            marginLeft: 'auto',
            marginRight: 'auto',
            right: 0,
            width: 'min(1100px, calc(100vw - 64px))',
          }}
        />
      )}

      {/* Floating Sidebar Controls Dock */}
      {!is_headless_export && !is_og_capture && ui_visible && !is_timelapse_exporting && (!is_mobile || active_mobile_tab === 'sidebar') && (
        <SidebarControls
          accountModalOpen={account_modal_open}
          activeFileName={active_file_name}
          activeLayerId={active_layer_id}
          activeRasterItems={active_raster_sidebar_items}
          activeVariableSelectors={active_variable_selectors}
          appMode={app_mode}
          authUser={auth_user}
          binningConfig={binning_config}
          bottomClearance={sidebar_bottom_clearance}
          boundsMode={bounds_mode}
          topClearance={sidebar_top_clearance}
          circleOverlayConfig={circle_overlay_config}
          clipMax={clip_max}
          colorPalette={color_palette}
          customVectorDataset={custom_vector_dataset}
          customVectorVisible={custom_vector_visible}
          dataFormat={data_format}
          diffNameA={diff_name_a}
          diffNameB={diff_name_b}
          enabledRasterIds={enabled_raster_ids}
          floatingPanelsCount={floating_panels_count}
          heightmapConfig={heightmap_config}
          historicalBordersConfig={historical_borders_config}
          infoPanelOpen={info_panel_open}
          invertPalette={invert_palette}
          isMobile={is_mobile}
          isLoadingLayers={is_loading_layers}
          isSidebarCollapsed={is_sidebar_collapsed}
          landOpacity={effective_land_opacity}
          landSurfaceMode={land_surface_mode}
          layerZOrderEntries={layer_z_order_entries}
          layers={layers}
          legendOpacity={legend_opacity}
          legendsVisible={legends_visible}
          legendSubtitle={legend_subtitle}
          legendTitle={legend_title}
          logSigma={log_sigma}
          manualUploadTab={manual_upload_tab}
          mapModes={map_modes}
          maxValOverride={max_val_override}
          minValOverride={min_val_override}
          nonLandOpacity={effective_non_land_opacity}
          onChangeLandOpacity={handle_change_land_opacity}
          onChangeLandSurfaceMode={set_land_surface_mode}
          onChangeLayerOrderOpacity={handle_layer_order_opacity}
          onChangeManualUploadTab={set_manual_upload_tab}
          onChangeNonLandOpacity={handle_change_non_land_opacity}
          onChangeOpenFolders={set_open_folders}
          onChangeRasterLegendOpacity={handle_change_raster_legend_opacity}
          onChangeRasterOpacity={handle_change_raster_opacity}
          onChangeSidebarCollapsed={set_is_sidebar_collapsed}
          onChangeUserRole={handle_change_user_role}
          onChangeVariableSelector={handle_change_variable_selector}
          onClose={handle_close_mobile_tab}
          onCloseAllFloatingPanels={handle_close_all_floating}
          onFileUpload={handle_file_upload}
          onFocusRaster={handle_focus_raster}
          onOpenAccountModal={toggle_account_modal}
          onOpenLayerSettings={handle_open_mapmode_settings_from_sidebar}
          onOpenVideoExport={is_video_render_allowed ? handle_open_video_export : undefined}
          onRemoveCustomVector={handle_remove_custom_vector}
          onRemoveLayerOrderEntry={handle_remove_layer_order_entry}
          onRemoveRaster={handle_toggle_raster_layer}
          onReorderLayerZOrder={set_layer_z_order}
          onSelectLayer={handle_select_layer_wrapped}
          onToggleCustomVectorVisible={set_custom_vector_visible}
          onToggleInfoPanel={handle_toggle_info_panel}
          onToggleMapMode={handle_toggle_map_mode}
          onUploadCustomVector={handle_upload_custom_vector}
          onWidthChange={set_sidebar_width}
          opacity={opacity}
          openFolders={open_folders}
          percentileList={percentile_list}
          absoluteBreaks={absolute_breaks}
          scaleType={scale_type}
          selectedCountries={deferred_selected_countries}
          setAbsoluteBreaks={set_absolute_breaks}
          setAppMode={set_app_mode}
          setBinningConfig={set_binning_config}
          setBoundsMode={set_bounds_mode}
          setClipMax={set_clip_max}
          setColorPalette={set_color_palette}
          setDataFormat={set_data_format}
          setInvertPalette={set_invert_palette}
          setLegendOpacity={set_legend_opacity}
          setLegendsVisible={set_legends_visible}
          setLegendSubtitle={set_legend_subtitle}
          setLegendTitle={set_legend_title}
          setLogSigma={set_log_sigma}
          setMaxValOverride={set_max_val_override}
          setMinValOverride={set_min_val_override}
          setOpacity={set_opacity}
          setPercentileList={set_percentile_list}
          setScaleType={set_scale_type}
          stadesterConfig={stadester_config}
          userRole={effective_user_role}
          width={sidebar_width}
        />
      )}

      {/* Concurrent Raster Limit Notification Toast */}
      {concurrent_raster_limit_notice && !is_headless_export && !is_og_capture && !is_timelapse_exporting && (
        <div
          id="dataview-concurrent-raster-limit-notice"
          role="alert"
          aria-live="assertive"
          style={{ zIndex: 9100 }}
          className="fixed top-3 left-1/2 -translate-x-1/2 pointer-events-auto bg-card/95 backdrop-blur-md border border-[rgb(200,40,40)] shadow-2xl py-1.5 px-3 flex items-center gap-2.5 text-[var(--body-font-size)] font-sans select-none w-fit max-w-[calc(100vw-24px)]"
        >
          <Icon name="warning" className="text-primary shrink-0" />
          <span className="font-semibold text-foreground text-xs leading-snug">
            {concurrent_raster_limit_notice}
          </span>
          <button
            type="button"
            onClick={dismiss_concurrent_raster_limit_notice}
            className="h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 rounded-none cursor-pointer transition-colors shrink-0"
            aria-label={t.hud.cancel}
            title={t.hud.cancel}
          >
            <Icon name="close" className="text-current" />
          </button>
        </div>
      )}

      {/* Account Registration & Management Modal + Owner Admin Dashboard + Load Queue Gate */}
      {!is_headless_export && !is_og_capture && !is_timelapse_exporting && (
        <>
          {!is_render_driver && <QueueGateOverlay />}
          <AccountModal />
          <AdminDashboardModal />
        </>
      )}

      {/* Video Export Modal */}
      {!isPublicBuild() && (user_role === 'owner' || Boolean(auth_user?.effective_permissions?.includes('video_export'))) && is_video_render_allowed && video_export_open && (
        <Suspense fallback={null}>
          <VideoExportModal
            activeLayerId={active_layer_id}
            availableKeyframes={available_keyframes}
            availableLayers={layers}
            colorPalette={color_palette}
            currentProjection={projection}
            isOpen={video_export_open}
            legendSubtitle={legend_subtitle}
            legendTitle={legend_title}
            maxVal={max_val}
            maxYear={Math.max(
              UfDate.getCurrentGmtDate().year,
              available_keyframes.length > 0 ? available_keyframes[available_keyframes.length - 1] : UfDate.getCurrentGmtDate().year
            )}
            minVal={min_val}
            minYear={available_keyframes.length > 0 ? available_keyframes[0] : -10000}
            onClose={() => set_video_export_open(false)}
            onStartTimelapseExport={handle_start_timelapse_export}
            overlayGraphEnabled={!is_overlay_graph_disabled && overlay_graph_config.enabled}
            renderedCanvas={rendered_canvas}
            timelineYear={timeline_year}
          />
        </Suspense>
      )}

      {/* Mobile Bottom Navigation Bar */}
      {is_mobile && ui_visible && !is_headless_export && !is_og_capture && !is_timelapse_exporting && (
        <MobileNavBar
          activeTab={active_mobile_tab}
          onSelectTab={(arg0_tab) => {
            set_active_mobile_tab(arg0_tab)
            if (arg0_tab === 'sidebar')
              set_is_sidebar_collapsed(false)
            if (arg0_tab === 'analytics') {
              set_analytics_open(true)
              set_settings_drawer_open(false)
            } else if (arg0_tab === 'settings') {
              set_settings_drawer_open(true)
              set_analytics_open(false)
              set_settings_focus_nonce((arg0_n) => arg0_n + 1)
            } else {
              set_analytics_open(false)
              set_settings_drawer_open(false)
            }
          }}
        />
      )}
    </div>
  )
}

export default App
