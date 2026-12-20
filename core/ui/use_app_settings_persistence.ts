/**
 * React hook synchronising Dataview user settings and active mapmodes to `localStorage`
 * with permission safety, short debounce for slider drags, immediate `pagehide`/`beforeunload`
 * flushing, shared-URL protection, and clean Reset Default suppression.
 *
 * @module core/ui/use_app_settings_persistence
 */

import { useCallback, useEffect, useMemo, useRef } from 'react'
import type {
  AppMode,
  BinningConfig,
  BoundsMode,
  CircleOverlayConfig,
  ColorPalette,
  DataFormat,
  HeightmapConfig,
  HistoricalBordersConfig,
  MapModeItem,
  ProjectionType,
  ScaleType,
  StadesterConfig,
} from '@framework/geopng/types.ts'
import type { LegendPosition } from '@framework/utils/url_state.ts'
import {
  clearAllPersistedSettings,
  saveUserSettings,
  type PersistedUserSettings,
} from '@framework/utils/user_settings_storage.ts'
import type { UserRole } from '@common'
import type { RsnaConfig } from '@ui/map/use_rsna_layer'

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
  custom_vector_visible: boolean
  data_format: DataFormat
  heightmap_config: HeightmapConfig
  historical_borders_config: HistoricalBordersConfig
  invert_palette: boolean
  is_full_share_url: boolean
  is_headless_export: boolean
  is_layers_hydrated: boolean
  is_og_capture: boolean
  is_sidebar_collapsed: boolean
  isolated_category_id: number | null
  land_surface_mode: 'raster' | 'vector'
  legend_position: LegendPosition
  log_sigma: number
  manual_upload_tab: 'raster' | 'vector'
  map_modes: MapModeItem[]
  mapmodes_collapsed: boolean
  mapmodes_expanded_nodes: Record<string, boolean>
  max_val_override: string
  min_val_override: string
  opacity: number
  open_folders: Record<string, boolean>
  percentile_list: string
  performant_mode: boolean
  playback_speed: number
  projection: ProjectionType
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
  markResetSuppression: () => void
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
      dataset: opts.historical_borders_config.dataset,
      enabled: opts.historical_borders_config.enabled,
      fillOpacity: opts.historical_borders_config.fillOpacity,
      lineStyle: opts.historical_borders_config.lineStyle,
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
      performantMode: opts.performant_mode,
      projection: opts.projection,
      showGraticule: opts.show_graticule,
      showTooltips: opts.show_tooltips,
    },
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
    isolatedCategoryId: opts.isolated_category_id,
    landSurfaceMode: opts.land_surface_mode,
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
      filled: opts.stadester_config.filled,
      growthPalette: opts.stadester_config.growthPalette,
      halo: opts.stadester_config.halo,
      heuristicCulling: opts.stadester_config.heuristicCulling,
      labelCollision: opts.stadester_config.labelCollision,
      largeCityContrast: opts.stadester_config.largeCityContrast,
      maxCities: opts.stadester_config.maxCities,
      minPop: opts.stadester_config.minPop,
      opacity: opts.stadester_config.opacity,
      populationPalette: opts.stadester_config.populationPalette,
      regionPalette: opts.stadester_config.regionPalette,
      showCapitalUnderlines: opts.stadester_config.showCapitalUnderlines,
      showCapitals: opts.stadester_config.showCapitals,
      showLabels: opts.stadester_config.showLabels,
    },
    syncMonthWithTimeline: opts.sync_month_with_timeline,
    timeline: {
      isCollapsed: opts.timeline_collapsed,
      isLooping: opts.timeline_looping,
      playbackSpeed: opts.playback_speed,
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
  let latest_payload_ref = useRef<PersistedUserSettings | null>(null)
  let reset_pending_capture_ref = useRef<boolean>(false)
  let save_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let suppressed_sig_ref = useRef<string | null>(null)

  //Function body
  let payload = useMemo<PersistedUserSettings>(
    () => buildPersistedSettingsPayload(opts),
    [
      opts.absolute_breaks,
      opts.active_layer_id,
      opts.active_variable_selectors,
      opts.app_mode,
      opts.basemap,
      opts.binning_config,
      opts.bounds_mode,
      opts.circle_overlay_config,
      opts.clip_max,
      opts.color_palette,
      opts.colourbar_width,
      opts.countries_mode,
      opts.custom_vector_visible,
      opts.data_format,
      opts.heightmap_config,
      opts.historical_borders_config,
      opts.invert_palette,
      opts.is_sidebar_collapsed,
      opts.isolated_category_id,
      opts.land_surface_mode,
      opts.legend_position,
      opts.log_sigma,
      opts.manual_upload_tab,
      opts.map_modes,
      opts.mapmodes_collapsed,
      opts.mapmodes_expanded_nodes,
      opts.max_val_override,
      opts.min_val_override,
      opts.opacity,
      opts.open_folders,
      opts.percentile_list,
      opts.performant_mode,
      opts.playback_speed,
      opts.projection,
      opts.rsna_config,
      opts.scale_type,
      opts.show_graticule,
      opts.show_tooltips,
      opts.sidebar_width,
      opts.snap_to_keyframes,
      opts.stadester_config,
      opts.sync_month_with_timeline,
      opts.timeline_collapsed,
      opts.timeline_looping,
      opts.user_role,
    ]
  )
  let serialised = useMemo<string>(() => JSON.stringify(payload), [payload])
  latest_payload_ref.current = payload

  let flush_user_settings_now = useCallback(() => {
    if (save_timer_ref.current) {
      clearTimeout(save_timer_ref.current)
      save_timer_ref.current = null
    }
    if (!has_pending_write_ref.current || !latest_payload_ref.current)
      return
    has_pending_write_ref.current = false
    saveUserSettings(latest_payload_ref.current)
  }, [])

  let mark_reset_suppression = useCallback(() => {
    if (save_timer_ref.current) {
      clearTimeout(save_timer_ref.current)
      save_timer_ref.current = null
    }
    has_pending_write_ref.current = false
    reset_pending_capture_ref.current = true
    suppressed_sig_ref.current = null
    clearAllPersistedSettings()
  }, [])

  useEffect(() => {
    if (is_disabled || !opts.is_layers_hydrated)
      return

    if (reset_pending_capture_ref.current || opts.reset_nonce !== last_reset_nonce_ref.current) {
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
      if (!has_pending_write_ref.current || !latest_payload_ref.current)
        return
      has_pending_write_ref.current = false
      saveUserSettings(latest_payload_ref.current)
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
      flush_user_settings_now()
    }
  }, [flush_user_settings_now, is_disabled])

  //Return statement
  return {
    flushUserSettingsNow: flush_user_settings_now,
    markResetSuppression: mark_reset_suppression,
  }
}
