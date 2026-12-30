/**
 * React hook synchronising Dataview user settings and active mapmodes to `localStorage`
 * with permission safety, short debounce for slider drags, immediate `pagehide`/`beforeunload`
 * flushing, shared-URL protection, and clean Reset Default suppression.
 *
 * @module core/ui/use_app_settings_persistence
 */

import { useCallback, useEffect, useRef } from 'react'
import {
  DEFAULT_OVERLAY_DATE_CONFIG,
  DEFAULT_OVERLAY_GRAPH_APPEARANCE,
  DEFAULT_OVERLAY_GRAPH_CHART_ORDER,
  DEFAULT_OVERLAY_GRAPH_CONFIG,
  type AppMode,
  type BinningConfig,
  type BoundsMode,
  type CircleOverlayConfig,
  type ColorPalette,
  type DataFormat,
  type HeightmapConfig,
  type HistoricalBordersConfig,
  type MapModeItem,
  type OverlayDateConfig,
  type OverlayGraphConfig,
  type ProjectionType,
  type RasterLayerVisualState,
  type ScaleType,
  type StadesterConfig,
} from '@framework/geopng/types.ts'
import type { LegendPosition } from '@framework/utils/url_state.ts'
import {
  USER_SETTINGS_STORAGE_KEY,
  clearAllPersistedSettings,
  writeLocalStorageItem,
  type PersistedMapModeEntry,
  type PersistedPlaybackSchedulerConfig,
  type PersistedUserSettings,
} from '@framework/utils/user_settings_storage.ts'
import type { ParsedUrlState } from '@framework/utils/url_state.ts'
import type { UserRole } from '@common'
import type { RsnaConfig } from '@ui/map/use_rsna_layer'

let DEFAULT_MAP_MODES: MapModeItem[] = [
  { active: true, id: 'default', label: 'Default Raster' },
  { active: false, id: 'spike_map', label: '3D Elevation' },
  { active: false, id: 'country_analysis', label: 'Country Statistics' },
  { active: false, id: 'circle_sizing', label: 'Outlier View' },
  { active: false, id: 'overlay_graph', label: 'Graph Overlay' },
  { active: false, id: 'historical_borders', label: 'Historical Borders' },
]

export interface UseAppSettingsPersistenceOptions {
  absolute_breaks: string
  active_layer_id: string | null
  active_variable_selectors: Record<string, string | string[]>
  app_mode: AppMode
  basemap: string
  binning_config: BinningConfig
  bounds_mode: BoundsMode
  circle_overlay_config: CircleOverlayConfig
  clip_max: boolean
  color_palette: ColorPalette
  colourbar_width: number
  countries_mode: boolean
  custom_speed_increment: { days: number; months: number; years: number }
  custom_vector_visible: boolean
  data_format: DataFormat
  enabled_raster_ids?: string[]
  excluded_category_ids: number[]
  heightmap_config: HeightmapConfig
  historical_borders_config: HistoricalBordersConfig
  invert_palette: boolean
  is_full_share_url: boolean
  is_headless_export: boolean
  is_layers_hydrated: boolean
  is_og_capture: boolean
  is_sidebar_collapsed: boolean
  isolated_category_ids: number[]
  land_opacity_by_layer?: Record<string, number>
  land_surface_mode: 'raster' | 'vector'
  layer_z_order?: string[]
  legend_position: LegendPosition
  legends_visible: boolean
  light_mode: boolean
  log_sigma: number
  manual_upload_tab: 'raster' | 'vector'
  map_modes: MapModeItem[]
  mapmodes_collapsed: boolean
  mapmodes_expanded_nodes: Record<string, boolean>
  max_val_override: string
  min_val_override: string
  non_land_opacity_by_layer?: Record<string, number>
  opacity: number
  open_folders: Record<string, boolean>
  overlay_date_config: OverlayDateConfig
  overlay_graph_config: OverlayGraphConfig
  percentile_list: string
  playback_scheduler: PersistedPlaybackSchedulerConfig
  playback_speed: number
  playback_speed_mode: 'preset' | 'custom'
  projection: ProjectionType
  raster_states?: Record<string, RasterLayerVisualState>
  reset_nonce: number
  rsna_config: RsnaConfig
  scale_type: ScaleType
  show_graticule: boolean
  show_tooltips: boolean
  sidebar_width: number
  snap_to_keyframes: boolean
  stadester_config: StadesterConfig
  sync_month_with_timeline: boolean
  timeline_collapsed: boolean
  timeline_looping: boolean
  user_role: UserRole
}

export interface UseAppSettingsPersistenceResult {
  flushUserSettingsNow: () => void
  getPersistedSettingsSnapshot: () => PersistedUserSettings
  markResetSuppression: () => void
  syncImportedUserSettings: (arg0_settings: PersistedUserSettings | null) => void
}


/**
 * Builds the initial (or reset-default) mapmodes list, applying saved order when available
 * and synchronising active states with the effective initial state.
 *
 * @param {ParsedUrlState | null} arg0_effective_state
 * @param {PersistedMapModeEntry[] | undefined} arg1_saved_modes
 * @param {boolean} arg2_default_borders_enabled
 * @param {boolean} [arg3_is_full_share_url=false]
 *
 * @returns {MapModeItem[]}
 */
export function buildInitialMapModes (
  arg0_effective_state: ParsedUrlState | null,
  arg1_saved_modes: PersistedMapModeEntry[] | undefined,
  arg2_default_borders_enabled: boolean,
  arg3_is_full_share_url?: boolean
): MapModeItem[] {
  //Convert from parameters
  let default_borders_enabled = Boolean(arg2_default_borders_enabled)
  let effective_state = arg0_effective_state
  let is_full_share_url = Boolean(arg3_is_full_share_url)
  let saved_modes = arg1_saved_modes

  //Declare local instance variables
  let base_modes = DEFAULT_MAP_MODES.map((arg0_m) => ({
    active: arg0_m.active,
    id: arg0_m.id,
    label: arg0_m.label,
  }))
  let ordered_modes: MapModeItem[] = []
  let saved_map = new Map<string, PersistedMapModeEntry>()

  //Function body
  if (Array.isArray(saved_modes) && saved_modes.length > 0) {
    for (let i = 0; i < saved_modes.length; i++)
      saved_map.set(saved_modes[i].id, saved_modes[i])

    let added_ids = new Set<string>()
    for (let i = 0; i < saved_modes.length; i++) {
      let found = base_modes.find((arg0_m) => arg0_m.id === saved_modes[i].id)
      if (found && !added_ids.has(found.id)) {
        added_ids.add(found.id)
        ordered_modes.push(found)
      }
    }
    for (let i = 0; i < base_modes.length; i++) {
      if (!added_ids.has(base_modes[i].id))
        ordered_modes.push(base_modes[i])
    }
  } else {
    ordered_modes = base_modes
  }

  //Return statement
  return ordered_modes.map((arg0_m) => {
    let active_val = arg0_m.active
    let saved_entry = !is_full_share_url ? saved_map.get(arg0_m.id) : undefined

    if (arg0_m.id === 'spike_map') {
      active_val = effective_state?.heightmap?.enabled !== undefined
        ? Boolean(effective_state.heightmap.enabled)
        : (saved_entry ? saved_entry.active : active_val)
    } else if (arg0_m.id === 'circle_sizing') {
      active_val = effective_state?.circleOverlay?.enabled !== undefined
        ? Boolean(effective_state.circleOverlay.enabled)
        : (saved_entry ? saved_entry.active : active_val)
    } else if (arg0_m.id === 'country_analysis') {
      active_val = effective_state?.countriesMode !== undefined
        ? Boolean(effective_state.countriesMode)
        : (saved_entry ? saved_entry.active : active_val)
    } else if (arg0_m.id === 'overlay_graph') {
      active_val = effective_state?.overlayGraph?.enabled !== undefined
        ? Boolean(effective_state.overlayGraph.enabled)
        : (saved_entry ? saved_entry.active : active_val)
    } else if (arg0_m.id === 'historical_borders') {
      active_val = effective_state?.borders?.enabled !== undefined
        ? Boolean(effective_state.borders.enabled)
        : default_borders_enabled
    } else if (saved_entry) {
      active_val = saved_entry.active
    }

    return {
      active: active_val,
      id: arg0_m.id,
      label: arg0_m.label,
    }
  })
}


/**
 * Builds a clean, serialisable `PersistedUserSettings` snapshot from live App state,
 * stripping non-serialisable or ephemeral runtime fields (like `display_options` or pinned panels).
 *
 * @param {UseAppSettingsPersistenceOptions} arg0_opts
 *
 * @returns {PersistedUserSettings}
 */
function buildPersistedSettingsPayload (arg0_opts: UseAppSettingsPersistenceOptions): PersistedUserSettings {
  //Convert from parameters
  let opts = arg0_opts

  //Declare local instance variables
  let clean_selectors: Record<string, string[]> = {}
  let og_cfg = opts.overlay_graph_config || DEFAULT_OVERLAY_GRAPH_CONFIG
  let sel_keys = Object.keys(opts.active_variable_selectors || {})

  //Function body
  for (let i = 0; i < sel_keys.length; i++) {
    let sk = sel_keys[i]
    let raw_v = opts.active_variable_selectors[sk]
    let vals = Array.isArray(raw_v) ? raw_v : (raw_v ? [raw_v] : [])
    if (vals.length > 0)
      clean_selectors[sk] = vals
  }

  //Return statement
  return {
    activeLayerId: opts.active_layer_id,
    activeVariableSelectors: clean_selectors,
    binning: {
      enabled: opts.binning_config.enabled,
      height: opts.binning_config.height,
      method: opts.binning_config.method,
      width: opts.binning_config.width,
    },
    borders: {
      borderStrokesAboveSettlements: opts.historical_borders_config.borderStrokesAboveSettlements !== false,
      dataset: opts.historical_borders_config.dataset,
      enabled: opts.historical_borders_config.enabled,
      fillOpacity: opts.historical_borders_config.fillOpacity,
      hasCustomStrokeColor: Boolean(opts.historical_borders_config.hasCustomStrokeColor),
      lineStyle: opts.historical_borders_config.lineStyle,
      overlaysEnabled: opts.historical_borders_config.overlaysEnabled !== false,
      prefixedNationalLabels: Boolean(opts.historical_borders_config.prefixedNationalLabels),
      showNationalLabels: Boolean(opts.historical_borders_config.showNationalLabels),
      showNativeNames: Boolean(opts.historical_borders_config.showNativeNames),
      strokeColor: opts.historical_borders_config.strokeColor,
      strokeWidth: opts.historical_borders_config.strokeWidth,
      unifiedTiers: opts.historical_borders_config.unifiedTiers
        ? { ...opts.historical_borders_config.unifiedTiers }
        : undefined,
    },
    circleOverlay: {
      baseRadius: opts.circle_overlay_config.baseRadius,
      enabled: opts.circle_overlay_config.enabled,
      haloWidth: opts.circle_overlay_config.haloWidth,
      percentileCutoff: opts.circle_overlay_config.percentileCutoff,
      strokeWidth: opts.circle_overlay_config.strokeWidth,
    },
    countriesMode: opts.countries_mode,
    display: {
      basemap: opts.basemap,
      legendPosition: opts.legend_position,
      legendsVisible: opts.legends_visible,
      lightMode: opts.light_mode,
      projection: opts.projection,
      showGraticule: opts.show_graticule,
      showTooltips: opts.show_tooltips,
    },
    enabledRasterIds: opts.enabled_raster_ids ? [...opts.enabled_raster_ids] : undefined,
    excludedCategoryIds: opts.excluded_category_ids,
    heightmap: {
      blendWeight: opts.heightmap_config.blendWeight,
      elevationScale: opts.heightmap_config.elevationScale,
      enabled: opts.heightmap_config.enabled,
      heightScaleMode: opts.heightmap_config.heightScaleMode,
      opacity: opts.heightmap_config.opacity,
      opacityByPercentile: opts.heightmap_config.opacityByPercentile,
      opacityByPercentileStrength: opts.heightmap_config.opacityByPercentileStrength,
      resolutionArcmin: opts.heightmap_config.resolutionArcmin,
    },
    isolatedCategoryIds: opts.isolated_category_ids,
    landOpacityByLayer: opts.land_opacity_by_layer ? { ...opts.land_opacity_by_layer } : undefined,
    landSurfaceMode: opts.land_surface_mode,
    layerZOrder: opts.layer_z_order ? [...opts.layer_z_order] : undefined,
    layout: {
      colourbarWidth: opts.colourbar_width,
      isSidebarCollapsed: opts.is_sidebar_collapsed,
      mapmodesCollapsed: opts.mapmodes_collapsed,
      mapmodesExpandedNodes: { ...opts.mapmodes_expanded_nodes },
      openFolders: { ...opts.open_folders },
      sidebarWidth: opts.sidebar_width,
      userRole: opts.user_role,
    },
    manualUpload: {
      activeTab: opts.manual_upload_tab,
      appMode: opts.app_mode,
      customVectorVisible: opts.custom_vector_visible,
      dataFormat: (opts.data_format === 'int32' ? 'int32' : 'float32'),
    },
    mapModes: opts.map_modes.map((arg0_m) => ({
      active: Boolean(arg0_m.active),
      id: arg0_m.id,
    })),
    nonLandOpacityByLayer: opts.non_land_opacity_by_layer ? { ...opts.non_land_opacity_by_layer } : undefined,
    rasterStates: opts.raster_states ? { ...opts.raster_states } : undefined,
    overlayGraph: {
      appearance: {
        ...DEFAULT_OVERLAY_GRAPH_APPEARANCE,
        ...(og_cfg.appearance || {}),
      },
      borderMode: og_cfg.borderMode || DEFAULT_OVERLAY_GRAPH_CONFIG.borderMode,
      chartOrder: Array.isArray(og_cfg.chartOrder)
        ? [...og_cfg.chartOrder]
        : [...DEFAULT_OVERLAY_GRAPH_CHART_ORDER],
      counts: {
        ...DEFAULT_OVERLAY_GRAPH_CONFIG.counts,
        ...(og_cfg.counts || {}),
      },
      enabled: Boolean(og_cfg.enabled),
      eventBoxWidthPx: og_cfg.eventBoxWidthPx,
      locked: Boolean(og_cfg.locked),
      position: og_cfg.position ? { ...og_cfg.position } : null,
      regionPreset: og_cfg.regionPreset || DEFAULT_OVERLAY_GRAPH_CONFIG.regionPreset || 'world',
      showStatisticalRegions: Boolean(og_cfg.showStatisticalRegions),
      size: {
        ...DEFAULT_OVERLAY_GRAPH_CONFIG.size,
        ...(og_cfg.size || {}),
      },
      ...(Array.isArray(og_cfg.windows)
        ? {
            windows: og_cfg.windows.map((arg0_w) => ({
              ...arg0_w,
              charts: [...arg0_w.charts],
              position: arg0_w.position ? { ...arg0_w.position } : null,
              size: { ...arg0_w.size },
            })),
          }
        : {}),
    },
    rsna: {
      bucket: opts.rsna_config.bucket,
      granularity: opts.rsna_config.granularity,
      indicator: opts.rsna_config.indicator,
      source: opts.rsna_config.source,
      windowYears: opts.rsna_config.windowYears,
    },
    stadester: {
      bubbleSize: opts.stadester_config.bubbleSize,
      capitalColorMode: opts.stadester_config.capitalColorMode,
      capitalConstantColor: opts.stadester_config.capitalConstantColor,
      colorMode: opts.stadester_config.colorMode,
      dataset: opts.stadester_config.dataset,
      enabled: opts.stadester_config.enabled,
      excludedRegions: opts.stadester_config.excludedRegions,
      filled: opts.stadester_config.filled,
      growthPalette: opts.stadester_config.growthPalette,
      halo: opts.stadester_config.halo,
      heuristicCulling: opts.stadester_config.heuristicCulling,
      labelBackgroundColor: opts.stadester_config.labelBackgroundColor,
      labelCollision: opts.stadester_config.labelCollision,
      labelFontSize: opts.stadester_config.labelFontSize,
      labelGuaranteedTopN: opts.stadester_config.labelGuaranteedTopN,
      labelHalo: opts.stadester_config.labelHalo,
      labelOpacity: opts.stadester_config.labelOpacity,
      labelPadding: opts.stadester_config.labelPadding,
      largeCityContrast: opts.stadester_config.largeCityContrast,
      maxCities: opts.stadester_config.maxCities,
      minPop: opts.stadester_config.minPop,
      opacity: opts.stadester_config.opacity,
      populationPalette: opts.stadester_config.populationPalette,
      regionPalette: opts.stadester_config.regionPalette,
      selectedRegions: opts.stadester_config.selectedRegions,
      showCapitalUnderlines: opts.stadester_config.showCapitalUnderlines,
      showCapitals: opts.stadester_config.showCapitals,
      showLabels: opts.stadester_config.showLabels,
    },
    syncMonthWithTimeline: opts.sync_month_with_timeline,
    timeline: {
      customSpeedIncrement: {
        days: opts.custom_speed_increment.days,
        months: opts.custom_speed_increment.months,
        years: opts.custom_speed_increment.years,
      },
      isCollapsed: opts.timeline_collapsed,
      isLooping: opts.timeline_looping,
      overlayDate: {
        ...DEFAULT_OVERLAY_DATE_CONFIG,
        ...(opts.overlay_date_config || {}),
        position: opts.overlay_date_config?.position ? { ...opts.overlay_date_config.position } : null,
      },
      playbackScheduler: {
        enabled: Boolean(opts.playback_scheduler.enabled),
        items: opts.playback_scheduler.items.map((arg0_it) => ({
          delaySeconds: arg0_it.delaySeconds,
          endDate: { ...arg0_it.endDate },
          id: arg0_it.id,
          showCountdown: arg0_it.showCountdown,
          speed: { ...arg0_it.speed },
          startDate: { ...arg0_it.startDate },
          type: arg0_it.type || 'interval',
        })),
      },
      playbackSpeed: opts.playback_speed,
      playbackSpeedMode: opts.playback_speed_mode,
    },
    version: 1,
    visualisation: {
      absoluteBreaks: opts.absolute_breaks,
      boundsMode: opts.bounds_mode,
      clipMax: opts.clip_max,
      colorPalette: opts.color_palette,
      invertPalette: opts.invert_palette,
      logSigma: opts.log_sigma,
      maxValOverride: opts.max_val_override,
      minValOverride: opts.min_val_override,
      opacity: opts.opacity,
      percentileList: opts.percentile_list,
      scaleType: opts.scale_type,
      snapToKeyframes: opts.snap_to_keyframes,
    },
  }
}


/**
 * Hook that persists live user settings and active mapmodes to `localStorage` across browser sessions.
 *
 * @param {UseAppSettingsPersistenceOptions} arg0_options
 *
 * @returns {UseAppSettingsPersistenceResult}
 */
export function useAppSettingsPersistence (
  arg0_options: UseAppSettingsPersistenceOptions
): UseAppSettingsPersistenceResult {
  //Convert from parameters
  let opts = arg0_options

  //Declare local instance variables
  let full_share_baseline_captured_ref = useRef<boolean>(false)
  let has_pending_write_ref = useRef<boolean>(false)
  let is_disabled = opts.is_headless_export || opts.is_og_capture
  let last_reset_nonce_ref = useRef<number>(opts.reset_nonce)
  let latest_serialised_ref = useRef<string | null>(null)
  let opts_ref = useRef(opts)
  let reset_pending_capture_ref = useRef<boolean>(false)
  let reset_settling_ref = useRef<boolean>(false)
  let reset_settling_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let save_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let suppressed_sig_ref = useRef<string | null>(null)

  //Function body
  opts_ref.current = opts
  let serialised = is_disabled ? '' : JSON.stringify(buildPersistedSettingsPayload(opts))

  let flush_user_settings_now = useCallback(() => {
    if (save_timer_ref.current) {
      clearTimeout(save_timer_ref.current)
      save_timer_ref.current = null
    }
    if (!has_pending_write_ref.current || !latest_serialised_ref.current)
      return
    has_pending_write_ref.current = false
    writeLocalStorageItem(USER_SETTINGS_STORAGE_KEY, latest_serialised_ref.current)
  }, [])

  let get_persisted_settings_snapshot = useCallback((): PersistedUserSettings => {
    let payload = buildPersistedSettingsPayload(opts_ref.current)
    if (!opts_ref.current.is_headless_export && !opts_ref.current.is_og_capture) {
      let next_serialised = JSON.stringify(payload)
      latest_serialised_ref.current = next_serialised
      if (save_timer_ref.current) {
        clearTimeout(save_timer_ref.current)
        save_timer_ref.current = null
      }
      has_pending_write_ref.current = false
      writeLocalStorageItem(USER_SETTINGS_STORAGE_KEY, next_serialised)
    }
    return payload
  }, [])

  let sync_imported_user_settings = useCallback((arg0_settings: PersistedUserSettings | null) => {
    let settings = arg0_settings
    if (save_timer_ref.current) {
      clearTimeout(save_timer_ref.current)
      save_timer_ref.current = null
    }
    if (reset_settling_timer_ref.current) {
      clearTimeout(reset_settling_timer_ref.current)
      reset_settling_timer_ref.current = null
    }
    full_share_baseline_captured_ref.current = true
    reset_pending_capture_ref.current = false
    reset_settling_ref.current = false
    suppressed_sig_ref.current = null
    has_pending_write_ref.current = false
    if (settings && !opts_ref.current.is_headless_export && !opts_ref.current.is_og_capture) {
      let next_serialised = JSON.stringify(settings)
      latest_serialised_ref.current = next_serialised
      writeLocalStorageItem(USER_SETTINGS_STORAGE_KEY, next_serialised)
    }
  }, [])

  let mark_reset_suppression = useCallback(() => {
    if (save_timer_ref.current) {
      clearTimeout(save_timer_ref.current)
      save_timer_ref.current = null
    }
    if (reset_settling_timer_ref.current) {
      clearTimeout(reset_settling_timer_ref.current)
      reset_settling_timer_ref.current = null
    }
    has_pending_write_ref.current = false
    reset_pending_capture_ref.current = true
    reset_settling_ref.current = true
    suppressed_sig_ref.current = null
    clearAllPersistedSettings()
    reset_settling_timer_ref.current = setTimeout(() => {
      reset_settling_timer_ref.current = null
      reset_settling_ref.current = false
    }, 80)
  }, [])

  useEffect(() => {
    if (is_disabled || !opts.is_layers_hydrated || !serialised)
      return

    latest_serialised_ref.current = serialised

    if (reset_pending_capture_ref.current || reset_settling_ref.current || opts.reset_nonce !== last_reset_nonce_ref.current) {
      last_reset_nonce_ref.current = opts.reset_nonce
      reset_pending_capture_ref.current = false
      suppressed_sig_ref.current = serialised
      has_pending_write_ref.current = false
      if (save_timer_ref.current) {
        clearTimeout(save_timer_ref.current)
        save_timer_ref.current = null
      }
      return
    }

    if (opts.is_full_share_url && !full_share_baseline_captured_ref.current) {
      full_share_baseline_captured_ref.current = true
      suppressed_sig_ref.current = serialised
      return
    }

    if (suppressed_sig_ref.current !== null) {
      if (serialised === suppressed_sig_ref.current)
        return
      suppressed_sig_ref.current = null
    }

    has_pending_write_ref.current = true
    if (save_timer_ref.current)
      clearTimeout(save_timer_ref.current)
    save_timer_ref.current = setTimeout(() => {
      save_timer_ref.current = null
      if (!has_pending_write_ref.current || !latest_serialised_ref.current)
        return
      has_pending_write_ref.current = false
      writeLocalStorageItem(USER_SETTINGS_STORAGE_KEY, latest_serialised_ref.current)
    }, 120)
  }, [is_disabled, opts.is_full_share_url, opts.is_layers_hydrated, opts.reset_nonce, serialised])

  useEffect(() => {
    if (typeof window === 'undefined' || is_disabled)
      return

    let handleFlush = () => {
      flush_user_settings_now()
    }

    window.addEventListener('beforeunload', handleFlush)
    window.addEventListener('pagehide', handleFlush)

    return () => {
      window.removeEventListener('beforeunload', handleFlush)
      window.removeEventListener('pagehide', handleFlush)
      if (reset_settling_timer_ref.current) {
        clearTimeout(reset_settling_timer_ref.current)
        reset_settling_timer_ref.current = null
      }
      flush_user_settings_now()
    }
  }, [flush_user_settings_now, is_disabled])

  //Return statement
  return {
    flushUserSettingsNow: flush_user_settings_now,
    getPersistedSettingsSnapshot: get_persisted_settings_snapshot,
    markResetSuppression: mark_reset_suppression,
    syncImportedUserSettings: sync_imported_user_settings,
  }
}
