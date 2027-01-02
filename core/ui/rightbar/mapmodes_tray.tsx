import React, { Suspense, lazy, useState, useMemo, useCallback, useEffect, useRef } from 'react'
import {
  CityFullRecord,
  CityPoint,
  DecodedRaster,
  HistoricalBordersConfig,
  isAtlasOverlaysEnabled,
  isAtlasOverlaysLayerId,
  MapModeId,
  MapModeItem,
  StadesterConfig,
} from '@framework/geopng/types.ts'
import { CountryFeature, CountryStats } from '@framework/geopng/polygon_binning.ts'
import { isMobileDesktopMode } from '@framework/utils/mobile_viewport.ts'
import { useUiSurfaceZ } from '@framework/utils/ui_surface_z.ts'
import { useAuth } from '@framework/auth/use_auth'
import { Icon } from '@ui/components/icon'
import { TooltipProvider } from '@ui/components/tooltip'
import { isLayerAllowedByList, isPublicBuild, UserRole } from '@common'
import {
  readLocalStorageItem,
  writeLocalStorageItem,
} from '@framework/utils/user_settings_storage.ts'
import { useLocalisation } from '@localisation'
import {
  SPIKE_RESOLUTION_OPTIONS,
  formatSpikeResolution,
  strengthToSliderPos,
  sliderPosToStrength,
} from './mapmodes/spike_map_settings'
import { DatasetFolderNode } from './mapmodes/dataset_folder_node'
import type {
  MapmodeSettingsContextProps,
  MapmodeSettingsKey,
} from './mapmodes/mapmode_settings_popout'
import type { MapDisplaySettingsContentProps } from '@ui/topbar/map_display_settings_drawer'
import { MapmodeTooltip } from './mapmodes/mapmode_tooltip'
import type { FloatingInfoPanelItem } from '@ui/map/use_floating_info_panels'
import type { FetchFullCityHints } from '@ui/map/use_stadester_cities'
import type { MapRsnaIndicatorOptions, RsnaConfig } from '@ui/map/use_rsna_layer'
import { ParsedDataLayer } from '@server/layer_parser'

export {
  SPIKE_RESOLUTION_OPTIONS,
  formatSpikeResolution,
  strengthToSliderPos,
  sliderPosToStrength,
}

let MobileDetailsTabsTray = lazy(() =>
  import('./mobile_details_tabs_tray').then((arg0_m) => ({ default: arg0_m.MobileDetailsTabsTray }))
)

export interface MapmodesTrayProps {
  activeLayerId?: string | null
  activeVariableSelectors?: Record<string, string | string[]>
  analyticsOpen?: boolean
  basemap?: string
  bordersData?: { features?: any[] } | null
  bottomClearance?: number
  countryStats?: CountryStats | null
  displaySettingsCtx?: MapDisplaySettingsContentProps
  enabledRasterIds?: string[]
  expandedNodes?: Record<string, boolean>
  fetchFullCityRecord?: (arg0_key: string, arg1_hints?: FetchFullCityHints) => Promise<CityFullRecord | null>
  focusedPanelId?: string | null
  historicalBordersConfig?: HistoricalBordersConfig
  isCalculatingStats?: boolean
  isCollapsed?: boolean
  isLoadingLayers?: boolean
  isMobile?: boolean
  isSubadminBordersActive?: boolean
  layers?: Record<string, ParsedDataLayer>
  legendPosition?: string
  mapModes: MapModeItem[]
  mapmodeSettingsCtx?: MapmodeSettingsContextProps
  onChangeExpandedNodes?: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  onChangeVariableSelector?: (arg0_key: string, arg1_option: string | string[]) => void
  onClearPolygon?: () => void
  onCloseAllPanels?: () => void
  onClosePanel?: (arg0_id: string) => void
  onEditPolygon?: (arg0_feature: CountryFeature) => void
  onFocusPanel?: (arg0_id: string) => void
  onJumpToYear?: (arg0_year: number) => void
  onMapRsnaIndicator?: (
    arg0_bucket: string,
    arg1_indicator: string,
    arg2_source?: RsnaConfig['source'],
    arg3_options?: MapRsnaIndicatorOptions
  ) => void
  onMobileDisplaySettingsActiveChange?: (arg0_active: boolean) => void
  onOpenAnalytics?: () => void
  onOpenGlobalRsnaExplorer?: (arg0_opts?: { bucket?: string; indicator?: string; tab?: 'catalog' | 'territories'; territoryId?: string }) => void
  onOpenMapmodeSettings?: (
    arg0_key: MapmodeSettingsKey,
    arg1_title: string,
    arg2_icon: string,
    arg3_screen?: { x: number; y: number } | null
  ) => void
  onOpenRsnaPanel?: (arg0_id: string, arg1_screen?: { x: number; y: number } | null, arg2_label?: string, arg3_source_label?: string, arg4_focus?: { bucket?: string; indicator?: string }) => void
  onSelectCity?: (arg0_city: CityPoint) => void
  onSelectCountry?: (arg0_state_id?: number | string, arg1_country_name?: string) => void
  onSelectLayer?: (arg0_layer_id: string) => void
  onToggleCollapsed?: React.Dispatch<React.SetStateAction<boolean>>
  onToggleMapMode: (arg0_id: MapModeId) => void
  onToggleRasterLayer?: (arg0_layer_id: string) => void
  onToggleSyncMonth?: (arg0_sync: boolean) => void
  openMapmodeSettingsKeys?: Set<string>
  openPanels?: FloatingInfoPanelItem[]
  raster?: DecodedRaster | null
  resetNonce?: number
  rsnaConfig?: RsnaConfig
  rsnaGeometries?: { features?: any[] } | null
  rsnaSliceUnit?: string
  setHistoricalBordersConfig?: React.Dispatch<React.SetStateAction<HistoricalBordersConfig>>
  setStadesterConfig?: React.Dispatch<React.SetStateAction<StadesterConfig>>
  settingsOpen?: boolean
  stadesterCities?: CityPoint[]
  stadesterConfig?: StadesterConfig
  storageSyncNonce?: number
  syncMonthWithTimeline?: boolean
  timelineYear?: number
  userRole?: UserRole
}

/**
 * Shallow-compares MapmodesTray props while ignoring inline callback wrappers whose underlying state
 * (`analyticsOpen`, `rsnaConfig`, `timelineYear`) is already compared by value, preventing pan/zoom re-renders.
 *
 * @param {MapmodesTrayProps} arg0_prev
 * @param {MapmodesTrayProps} arg1_next
 *
 * @returns {boolean}
 */
function areMapmodesTrayPropsEqual (arg0_prev: MapmodesTrayProps, arg1_next: MapmodesTrayProps): boolean {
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
    if (key === 'onOpenAnalytics' || key === 'onOpenRsnaPanel' || key === 'onJumpToYear')
      continue
    if (!Object.is(prev_props[key], next_props[key]))
      return false
  }

  //Return statement
  return true
}


/**
 * Resolves the Material Icon name for a given analytical overlay mode ID.
 *
 * @param {MapModeId} arg0_id
 *
 * @returns {string}
 */
function iconForOverlayMode (arg0_id: MapModeId): string {
  if (arg0_id === 'country_analysis')
    return 'public'
  if (arg0_id === 'spike_map')
    return 'landscape'
  if (arg0_id === 'circle_sizing')
    return 'bubble_chart'
  if (arg0_id === 'overlay_graph')
    return 'show_chart'
  return 'tune'
}


/**
 * MapmodesTray interactive UI tray structured as a nested tree of mapmodes and overlays with a searchbar.
 * Individual mapmode appearance settings open in popout windows (desktop) or browser-like tabs (mobile).
 *
 * @param {MapmodesTrayProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let MapmodesTray: React.FC<MapmodesTrayProps> = React.memo(function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let {
    activeLayerId: active_layer_id = null,
    activeVariableSelectors: active_variable_selectors = {},
    analyticsOpen: analytics_open = false,
    basemap,
    bordersData: borders_data = null,
    bottomClearance: bottom_clearance,
    countryStats: country_stats,
    displaySettingsCtx: display_settings_ctx,
    enabledRasterIds: enabled_raster_ids = [],
    expandedNodes: expanded_nodes_prop,
    fetchFullCityRecord: fetch_full_city_record,
    focusedPanelId: focused_panel_id = null,
    historicalBordersConfig: historical_borders_config,
    isCalculatingStats: is_calculating_stats,
    isCollapsed: is_collapsed_prop,
    isLoadingLayers: is_loading_layers = false,
    isMobile: is_mobile = false,
    isSubadminBordersActive: is_subadmin_borders_active = false,
    layers = {},
    legendPosition: legend_position,
    mapModes: map_modes,
    mapmodeSettingsCtx: mapmode_settings_ctx,
    onChangeExpandedNodes: on_change_expanded_nodes,
    onChangeVariableSelector: on_change_variable_selector,
    onClearPolygon: on_clear_polygon,
    onCloseAllPanels: on_close_all_panels,
    onClosePanel: on_close_panel,
    onEditPolygon: on_edit_polygon,
    onFocusPanel: on_focus_panel,
    onJumpToYear: on_jump_to_year,
    onMapRsnaIndicator: on_map_rsna_indicator,
    onMobileDisplaySettingsActiveChange: on_mobile_display_settings_active_change,
    onOpenAnalytics: on_open_analytics,
    onOpenGlobalRsnaExplorer: on_open_global_rsna_explorer,
    onOpenMapmodeSettings: on_open_mapmode_settings,
    onOpenRsnaPanel: on_open_rsna_panel,
    onSelectCity: on_select_city,
    onSelectCountry: on_select_country,
    onSelectLayer: on_select_layer,
    onToggleCollapsed: on_toggle_collapsed,
    onToggleMapMode: on_toggle_map_mode,
    onToggleRasterLayer: on_toggle_raster_layer,
    onToggleSyncMonth: on_toggle_sync_month,
    openMapmodeSettingsKeys: open_mapmode_settings_keys,
    openPanels: open_panels = [],
    raster: raster = null,
    resetNonce: reset_nonce = 0,
    rsnaConfig: rsna_config,
    rsnaGeometries: rsna_geometries = null,
    rsnaSliceUnit: rsna_slice_unit,
    setHistoricalBordersConfig: set_historical_borders_config,
    setStadesterConfig: set_stadester_config,
    stadesterCities: stadester_cities,
    stadesterConfig: stadester_config,
    storageSyncNonce: storage_sync_nonce = 0,
    syncMonthWithTimeline: sync_month_with_timeline = true,
    timelineYear: timeline_year = new Date().getUTCFullYear(),
    userRole: user_role = 'default',
  } = props

  //Declare local instance variables
  let { effectiveAllowedLayers: effective_allowed_layers, guestAllowedLayers: guest_allowed_layers, user: auth_user } = useAuth()
  let active_badge_class = 'inline-flex items-center text-[10px] leading-tight px-1.5 py-0.5 bg-primary/20 text-primary border border-primary/40 font-medium tabular-nums rounded-none shrink-0'
  let active_layers_count: number
  let all_layer_entries: ParsedDataLayer[]
  let dataset_folders: Record<string, ParsedDataLayer[]>
  let default_layer: ParsedDataLayer | undefined
  let expanded_nodes: Record<string, boolean>
  let filtered_layers: ParsedDataLayer[]
  let filtered_overlays: MapModeItem[]
  let format_string: (arg0_template: string, ...arg1_args: any[]) => string
  let handle_resize_left: (arg0_e: React.MouseEvent) => void
  let handle_resize_top: (arg0_e: React.MouseEvent) => void
  let handle_resize_top_left: (arg0_e: React.MouseEvent) => void
  let is_layer_accessible: (arg0_layer: ParsedDataLayer) => boolean
  let is_mobile_details_active: boolean
  let is_tray_collapsed: boolean
  let last_panel_trigger_ref: React.MutableRefObject<number>
  let latest_panel_trigger: number
  let localisation: ReturnType<typeof useLocalisation>
  let mapmodes_surface: ReturnType<typeof useUiSurfaceZ>
  let mobile_view_mode: 'details' | 'mapmodes'
  let open_settings_label: string
  let open_tabs_badge_class = 'inline-flex items-center text-[10px] leading-tight px-1.5 py-0.5 bg-primary/20 text-primary border border-primary/40 hover:bg-primary/30 hover:border-primary/60 active:bg-primary/35 font-medium tabular-nums rounded-none cursor-pointer shrink-0 transition-colors touch-manipulation'
  let open_tabs_label: string
  let search_query: string
  let set_expanded_nodes: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  let set_is_tray_collapsed: React.Dispatch<React.SetStateAction<boolean>>
  let set_mobile_view_mode: React.Dispatch<React.SetStateAction<'details' | 'mapmodes'>>
  let set_search_query: React.Dispatch<React.SetStateAction<string>>
  let set_tray_height: React.Dispatch<React.SetStateAction<number>>
  let set_tray_width: React.Dispatch<React.SetStateAction<number>>
  let t: ReturnType<typeof useLocalisation>['t']
  let toggle_node: (arg0_id: string, arg1_current_open?: boolean) => void
  let tray_height: number
  let tray_width: number

  localisation = useLocalisation()
  format_string = localisation.formatString
  t = localisation.t
  open_settings_label = (t.mapmodes as any)?.openSettings || 'Appearance Settings'
  open_tabs_label = format_string((t.mapPanels as any)?.window?.openTabsCount || '£1£ Open', open_panels.length)
  last_panel_trigger_ref = useRef<number>(0)
  ;[mobile_view_mode, set_mobile_view_mode] = useState<'details' | 'mapmodes'>('mapmodes')
  let [internal_is_tray_collapsed, set_internal_is_tray_collapsed] = useState<boolean>(false)
  is_tray_collapsed = (is_collapsed_prop !== undefined) ? is_collapsed_prop : internal_is_tray_collapsed
  set_is_tray_collapsed = on_toggle_collapsed || set_internal_is_tray_collapsed
  mapmodes_surface = useUiSurfaceZ('mapmodes', 30, { isOpen: !is_tray_collapsed && !is_mobile })
  latest_panel_trigger = 0
  for (let i = 0; i < open_panels.length; i++) {
    let trig = open_panels[i].lastTriggeredAt || 0
    if (trig > latest_panel_trigger)
      latest_panel_trigger = trig
  }
  useEffect(() => {
    if (!is_mobile || open_panels.length === 0) {
      last_panel_trigger_ref.current = 0
      set_mobile_view_mode('mapmodes')
      return
    }
    if (latest_panel_trigger > last_panel_trigger_ref.current) {
      last_panel_trigger_ref.current = latest_panel_trigger
      set_mobile_view_mode('details')
      set_is_tray_collapsed(false)
    }
  }, [is_mobile, open_panels.length, latest_panel_trigger, set_is_tray_collapsed])
  is_mobile_details_active = Boolean(is_mobile && open_panels.length > 0 && mobile_view_mode === 'details')
  let active_mobile_panel_id: string | null = null
  if (open_panels.length > 0) {
    let focused_match = open_panels.find((arg0_p) => arg0_p.id === focused_panel_id)
    active_mobile_panel_id = focused_match ? focused_match.id : open_panels[open_panels.length - 1].id
  }
  let is_mobile_display_settings_foreground = Boolean(
    is_mobile &&
    !analytics_open &&
    !is_tray_collapsed &&
    is_mobile_details_active &&
    active_mobile_panel_id === 'display_settings'
  )
  let prev_display_settings_foreground_ref = useRef<boolean>(false)
  useEffect(() => {
    if (prev_display_settings_foreground_ref.current !== is_mobile_display_settings_foreground) {
      prev_display_settings_foreground_ref.current = is_mobile_display_settings_foreground
      if (on_mobile_display_settings_active_change)
        on_mobile_display_settings_active_change(is_mobile_display_settings_foreground)
    }
  }, [is_mobile_display_settings_foreground, on_mobile_display_settings_active_change])
  ;[search_query, set_search_query] = useState<string>('')
  let [internal_expanded_nodes, set_internal_expanded_nodes] = useState<Record<string, boolean>>({
    overlays: true,
  })
  expanded_nodes = (expanded_nodes_prop !== undefined) ? expanded_nodes_prop : internal_expanded_nodes
  set_expanded_nodes = on_change_expanded_nodes || set_internal_expanded_nodes
  ;[tray_width, set_tray_width] = useState<number>(() => {
    let saved = readLocalStorageItem('dataview_mapmodes_width')
    let parsed = saved ? parseInt(saved, 10) : NaN
    return Number.isFinite(parsed) ? Math.max(280, Math.min(800, parsed)) : 340
  })
  ;[tray_height, set_tray_height] = useState<number>(() => {
    let saved = readLocalStorageItem('dataview_mapmodes_height')
    let parsed = saved ? parseInt(saved, 10) : NaN
    return Number.isFinite(parsed) ? Math.max(260, Math.min(900, parsed)) : 520
  })
  let last_reset_nonce_ref = useRef<number>(reset_nonce)
  useEffect(() => {
    if (reset_nonce !== last_reset_nonce_ref.current) {
      last_reset_nonce_ref.current = reset_nonce
      set_tray_width(340)
      set_tray_height(520)
      set_search_query('')
      if (is_collapsed_prop === undefined)
        set_internal_is_tray_collapsed(false)
      if (expanded_nodes_prop === undefined)
        set_internal_expanded_nodes({ overlays: true })
    }
  }, [expanded_nodes_prop, is_collapsed_prop, reset_nonce])
  let last_storage_sync_nonce_ref = useRef<number>(storage_sync_nonce)
  useEffect(() => {
    if (storage_sync_nonce !== last_storage_sync_nonce_ref.current) {
      last_storage_sync_nonce_ref.current = storage_sync_nonce
      let saved_w = readLocalStorageItem('dataview_mapmodes_width')
      let parsed_w = saved_w ? parseInt(saved_w, 10) : NaN
      set_tray_width(Number.isFinite(parsed_w) ? Math.max(280, Math.min(800, parsed_w)) : 340)
      let saved_h = readLocalStorageItem('dataview_mapmodes_height')
      let parsed_h = saved_h ? parseInt(saved_h, 10) : NaN
      set_tray_height(Number.isFinite(parsed_h) ? Math.max(260, Math.min(900, parsed_h)) : 520)
    }
  }, [storage_sync_nonce])

  handle_resize_left = function (arg0_e: React.MouseEvent) {
    arg0_e.preventDefault()
    arg0_e.stopPropagation()
    let start_w = tray_width
    let start_x = arg0_e.clientX

    let on_mouse_move = function (arg0_move_e: MouseEvent) {
      let delta_x = start_x - arg0_move_e.clientX
      let max_w = Math.min(800, window.innerWidth - 40)
      let next_w = Math.max(280, Math.min(max_w, start_w + delta_x))
      set_tray_width(next_w)
      writeLocalStorageItem('dataview_mapmodes_width', String(next_w))
    }

    let on_mouse_up = function () {
      window.removeEventListener('mousemove', on_mouse_move)
      window.removeEventListener('mouseup', on_mouse_up)
    }

    window.addEventListener('mousemove', on_mouse_move)
    window.addEventListener('mouseup', on_mouse_up)
  }

  handle_resize_top = function (arg0_e: React.MouseEvent) {
    arg0_e.preventDefault()
    arg0_e.stopPropagation()
    let start_h = tray_height
    let start_y = arg0_e.clientY

    let on_mouse_move = function (arg0_move_e: MouseEvent) {
      let delta_y = start_y - arg0_move_e.clientY
      let max_h = Math.min(900, window.innerHeight - 60)
      let next_h = Math.max(260, Math.min(max_h, start_h + delta_y))
      set_tray_height(next_h)
      writeLocalStorageItem('dataview_mapmodes_height', String(next_h))
    }

    let on_mouse_up = function () {
      window.removeEventListener('mousemove', on_mouse_move)
      window.removeEventListener('mouseup', on_mouse_up)
    }

    window.addEventListener('mousemove', on_mouse_move)
    window.addEventListener('mouseup', on_mouse_up)
  }

  handle_resize_top_left = function (arg0_e: React.MouseEvent) {
    arg0_e.preventDefault()
    arg0_e.stopPropagation()
    let start_h = tray_height
    let start_w = tray_width
    let start_x = arg0_e.clientX
    let start_y = arg0_e.clientY

    let on_mouse_move = function (arg0_move_e: MouseEvent) {
      let delta_x = start_x - arg0_move_e.clientX
      let delta_y = start_y - arg0_move_e.clientY
      let max_h = Math.min(900, window.innerHeight - 60)
      let max_w = Math.min(800, window.innerWidth - 40)
      let next_h = Math.max(260, Math.min(max_h, start_h + delta_y))
      let next_w = Math.max(280, Math.min(max_w, start_w + delta_x))
      set_tray_width(next_w)
      set_tray_height(next_h)
      writeLocalStorageItem('dataview_mapmodes_width', String(next_w))
      writeLocalStorageItem('dataview_mapmodes_height', String(next_h))
    }

    let on_mouse_up = function () {
      window.removeEventListener('mousemove', on_mouse_move)
      window.removeEventListener('mouseup', on_mouse_up)
    }

    window.addEventListener('mousemove', on_mouse_move)
    window.addEventListener('mouseup', on_mouse_up)
  }

  toggle_node = function (arg0_id: string, arg1_current_open?: boolean) {
    let current_open = arg1_current_open
    let id = arg0_id
    set_expanded_nodes((arg0_prev) => {
      let is_open_now = (arg0_prev[id] !== undefined)
        ? arg0_prev[id]
        : (current_open ?? false)
      return {
        ...arg0_prev,
        [id]: !is_open_now,
      }
    })
  }

  is_layer_accessible = useCallback(
    function (arg0_layer: ParsedDataLayer) {
      let layer = arg0_layer
      if (user_role === 'owner')
        return true
      let resolved_allowed = isPublicBuild()
        ? effective_allowed_layers
        : (user_role === 'default'
          ? guest_allowed_layers
          : (auth_user && auth_user.role === user_role ? effective_allowed_layers : ['*']))
      return isLayerAllowedByList(layer, resolved_allowed)
    },
    [auth_user, effective_allowed_layers, guest_allowed_layers, user_role]
  )

  all_layer_entries = useMemo(() => {
    return Object.values(layers)
  }, [layers])

  //Filter layers by search
  filtered_layers = useMemo(() => {
    let q = search_query.toLowerCase().trim()
    if (!q)
      return all_layer_entries

    return all_layer_entries.filter((arg0_layer) => {
      let matches_category = arg0_layer.category?.toLowerCase().includes(q)
      let matches_id = arg0_layer.id.toLowerCase().includes(q)
      let matches_name = arg0_layer.name.toLowerCase().includes(q) || Boolean(arg0_layer.short_name?.toLowerCase().includes(q))
      let matches_sub = arg0_layer.sub_layers?.some(
        (arg0_sub: any) => arg0_sub.name.toLowerCase().includes(q) || Boolean(arg0_sub.short_name?.toLowerCase().includes(q)) || arg0_sub.id.toLowerCase().includes(q)
      )
      let matches_selectors = false
      if (arg0_layer.variable_selectors) {
        let sel_keys = Object.keys(arg0_layer.variable_selectors)
        for (let i = 0; i < sel_keys.length; i++) {
          let sel = arg0_layer.variable_selectors[sel_keys[i]]
          if (sel.name?.toLowerCase().includes(q) || sel_keys[i].toLowerCase().includes(q)) {
            matches_selectors = true
            break
          }
          let opt_keys = Object.keys(sel.options)
          for (let x = 0; x < opt_keys.length; x++) {
            let opt = sel.options[opt_keys[x]]
            if (opt.name?.toLowerCase().includes(q) || opt_keys[x].toLowerCase().includes(q)) {
              matches_selectors = true
              break
            }
          }
          if (matches_selectors)
            break
        }
      }
      let matches_atlas_overlays = false
      if (isAtlasOverlaysLayerId(arg0_layer.id)) {
        let borders_t = t.mapmodes.borders || {}
        let overlay_terms = [
          borders_t.strokesAboveSettlements || 'Border Strokes Above Settlements',
          borders_t.nationalLabels || 'National Labels',
          borders_t.prefixedNationalLabels || 'Prefixed National Labels',
          borders_t.nativeNames || 'Native Names',
          borders_t.overlays || 'Overlays',
        ]
        matches_atlas_overlays = overlay_terms.some((arg0_term) => arg0_term.toLowerCase().includes(q))
      }
      return matches_name || matches_id || matches_sub || matches_category || matches_selectors || matches_atlas_overlays
    })
  }, [all_layer_entries, search_query, t.mapmodes.borders])

  default_layer = useMemo(() => {
    return filtered_layers.find((arg0_l) => arg0_l.id === 'default_basemap')
  }, [filtered_layers])

  //Group filtered layers by dataset folder name (excluding default_basemap) in alphabetical order
  dataset_folders = useMemo(() => {
    let folders: Record<string, ParsedDataLayer[]> = {}
    let sorted_folders: Record<string, ParsedDataLayer[]> = {}
    for (let i = 0; i < filtered_layers.length; i++) {
      let layer = filtered_layers[i]
      if (layer.id === 'default_basemap')
        continue
      let group_name = layer.category || 'Other Layers'
      if (!folders[group_name])
        folders[group_name] = []
      folders[group_name].push(layer)
    }
    let sorted_folder_names = Object.keys(folders).sort((arg0_a, arg0_b) => arg0_a.localeCompare(arg0_b))
    for (let i = 0; i < sorted_folder_names.length; i++) {
      let folder_name = sorted_folder_names[i]
      sorted_folders[folder_name] = [...folders[folder_name]].sort((arg0_a, arg0_b) =>
        arg0_a.name.localeCompare(arg0_b.name)
      )
    }
    return sorted_folders
  }, [filtered_layers])

  let resolve_tool_label = useCallback((arg0_mode: MapModeItem): string => {
    if (arg0_mode.id === 'overlay_graph')
      return t.overlayGraph?.title || arg0_mode.label
    if (arg0_mode.id === 'spike_map')
      return t.mapmodes.tools?.spikeMap || arg0_mode.label
    if (arg0_mode.id === 'country_analysis')
      return t.mapmodes.tools?.countryAnalysis || arg0_mode.label
    if (arg0_mode.id === 'circle_sizing')
      return t.mapmodes.tools?.circleSizing || arg0_mode.label
    return arg0_mode.label
  }, [t.mapmodes.tools, t.overlayGraph?.title])

  let is_overlay_graph_disabled = Boolean(is_mobile || isMobileDesktopMode())

  //Filter overlays by search (historical_borders is already integrated into Atlas Historical Borders folder; overlay_graph is disabled on mobile)
  filtered_overlays = useMemo(() => {
    let q = search_query.toLowerCase().trim()
    let list = map_modes.filter((arg0_m) => (
      arg0_m.id !== 'default' &&
      arg0_m.id !== 'historical_borders' &&
      !(is_overlay_graph_disabled && arg0_m.id === 'overlay_graph')
    ))
    if (!q)
      return list
    return list.filter((arg0_m) => {
      if (resolve_tool_label(arg0_m).toLowerCase().includes(q) || arg0_m.label.toLowerCase().includes(q))
        return true
      if (arg0_m.id === 'overlay_graph') {
        let stat_reg = (t.overlayGraph?.viewStatisticalRegions || 'View Statistical Regions').toLowerCase()
        if (stat_reg.includes(q))
          return true
      }
      return false
    })
  }, [is_overlay_graph_disabled, map_modes, resolve_tool_label, search_query, t.overlayGraph?.viewStatisticalRegions])

  //Compute active layers and overlays count
  active_layers_count = useMemo(() => {
    let count = 0

    if (active_layer_id)
      count++

    if (historical_borders_config?.enabled)
      count++

    if (isAtlasOverlaysEnabled(historical_borders_config))
      count++

    if (stadester_config?.enabled)
      count++

    for (let i = 0; i < map_modes.length; i++) {
      let mode = map_modes[i]
      if (
        mode.id !== 'default' &&
        mode.id !== 'historical_borders' &&
        !(is_overlay_graph_disabled && mode.id === 'overlay_graph') &&
        mode.active
      )
        count++
    }

    return count
  }, [active_layer_id, historical_borders_config?.enabled, historical_borders_config?.overlaysEnabled, is_overlay_graph_disabled, map_modes, stadester_config?.enabled])

  //Return statement
  if (is_mobile && analytics_open)
    return null

  if (is_tray_collapsed) {
    return (
      <TooltipProvider delayDuration={150}>
        <div
          id="dataview-mapmodes-tray"
          onMouseDownCapture={is_mobile ? undefined : mapmodes_surface.bringToFront}
          onPointerDownCapture={is_mobile ? undefined : mapmodes_surface.bringToFront}
          style={{
            bottom: (bottom_clearance !== undefined)
              ? `${bottom_clearance}px`
              : '12px',
            maxWidth: is_mobile ? 'calc(100vw - 24px)' : 'calc(100vw - 40px)',
            right: '12px',
            width: is_mobile ? 'min(340px, calc(100vw - 24px))' : `${tray_width}px`,
            zIndex: is_mobile ? 30 : mapmodes_surface.zIndex,
          }}
          className={is_mobile ? 'fixed' : 'absolute'}
        >
          <div className="w-full flex items-center justify-between gap-1.5 px-2.5 py-1.5 bg-card/95 border border-border hover:border-primary text-card-foreground shadow-2xl rounded-none select-none font-sans group">
            <button
              type="button"
              onClick={() => set_is_tray_collapsed(false)}
              className="flex-1 flex items-center gap-2 cursor-pointer transition-colors min-w-0 text-left"
              title={t.mapmodes.expand}
            >
              <Icon name="layers" className="text-primary text-sm group-hover:scale-105 transition-transform shrink-0" />
              <span className="font-bold text-foreground text-xs uppercase tracking-wider truncate">
                {t.mapmodes.title}
              </span>
            </button>
            <div className="flex items-center gap-1.5 shrink-0">
              {is_mobile && open_panels.length > 0 && (
                <button
                  type="button"
                  id="dataview-mobile-restore-tabs-btn"
                  style={{ fontSize: '10px' }}
                  onClick={() => {
                    set_mobile_view_mode('details')
                    set_is_tray_collapsed(false)
                  }}
                  className={open_tabs_badge_class}
                >
                  {open_tabs_label}
                </button>
              )}
              <button
                type="button"
                onClick={() => set_is_tray_collapsed(false)}
                className="flex items-center gap-1.5 cursor-pointer transition-colors"
                title={t.mapmodes.expand}
              >
                <span className={active_badge_class}>
                  {format_string(t.mapmodes.activeCount, active_layers_count)}
                </span>
                <Icon name="expand_less" className="text-sm text-muted-foreground group-hover:text-foreground transition-colors ml-0.5" />
              </button>
            </div>
          </div>
        </div>
      </TooltipProvider>
    )
  }

  return (
    <TooltipProvider delayDuration={150}>
      <div
        id="dataview-mapmodes-tray"
        onMouseDownCapture={is_mobile ? undefined : mapmodes_surface.bringToFront}
        onPointerDownCapture={is_mobile ? undefined : mapmodes_surface.bringToFront}
        style={{
          bottom: (bottom_clearance !== undefined)
            ? `${bottom_clearance}px`
            : '12px',
          height: is_mobile ? 'auto' : `${tray_height}px`,
          maxHeight: is_mobile
            ? (is_mobile_details_active
              ? `min(calc(var(--app-height, 100dvh) * 0.65), calc(var(--app-height, 100dvh) - ${(bottom_clearance ?? 12) + 60}px))`
              : `min(calc(var(--app-height, 100dvh) * 0.5), calc(var(--app-height, 100dvh) - ${(bottom_clearance ?? 12) + 60}px))`)
            : (legend_position === 'bottom-right'
              ? `calc(100dvh - ${(bottom_clearance !== undefined ? bottom_clearance : 12) + 240 + 24}px)`
              : `calc(100dvh - ${(bottom_clearance !== undefined ? bottom_clearance : 12) + (legend_position?.startsWith('top') ? 72 : 12) + 24}px)`),
          maxWidth: is_mobile ? 'calc(100vw - 24px)' : 'calc(100vw - 40px)',
          right: '12px',
          width: is_mobile
            ? (is_mobile_details_active ? 'min(360px, calc(100vw - 24px))' : 'min(340px, calc(100vw - 24px))')
            : `${tray_width}px`,
          zIndex: is_mobile ? 30 : mapmodes_surface.zIndex,
        }}
        className={`${
          is_mobile ? 'fixed' : 'absolute'
        } flex flex-col bg-card/95 backdrop-blur-md border border-border shadow-2xl p-2.5 space-y-2 text-[var(--body-font-size)] select-none font-sans overflow-hidden transition-colors duration-150 ease-out`}
      >
        {/* Resize Handles (Active when tray is not collapsed and not mobile) */}
        {!is_mobile && (
          <>
            <div
              onMouseDown={handle_resize_left}
              className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-primary/40 active:bg-primary z-30 transition-colors"
              title="Drag left edge to resize width"
            />
            <div
              onMouseDown={handle_resize_top}
              className="absolute top-0 left-0 right-0 h-2 cursor-ns-resize hover:bg-primary/40 active:bg-primary z-30 transition-colors"
              title="Drag top edge to resize height"
            />
            <div
              onMouseDown={handle_resize_top_left}
              className="absolute top-0 left-0 w-3.5 h-3.5 cursor-nwse-resize hover:bg-primary active:bg-primary z-40 transition-colors flex items-center justify-center group"
              title="Drag corner to resize width and height"
            >
              <div className="w-1.5 h-1.5 border-t-2 border-l-2 border-muted-foreground group-hover:border-primary-foreground" />
            </div>
          </>
        )}

        {/* Tray Header & Body */}
        {is_mobile_details_active ? (
          <Suspense fallback={null}>
            <MobileDetailsTabsTray
              bordersData={borders_data}
              countryStats={country_stats}
              displaySettingsCtx={display_settings_ctx}
              fetchFullCityRecord={fetch_full_city_record}
              focusedPanelId={focused_panel_id}
              historicalBordersConfig={historical_borders_config}
              isCalculatingStats={is_calculating_stats}
              isSubadminBordersActive={is_subadmin_borders_active}
              layers={layers}
              mapmodeSettingsCtx={mapmode_settings_ctx}
              onBackToMapmodes={() => set_mobile_view_mode('mapmodes')}
              onClearPolygon={on_clear_polygon}
              onCloseAllPanels={on_close_all_panels || (() => {})}
              onClosePanel={on_close_panel || (() => {})}
              onCollapseTray={() => set_is_tray_collapsed(true)}
              onEditPolygon={on_edit_polygon}
              onFocusPanel={on_focus_panel || (() => {})}
              onJumpToYear={on_jump_to_year}
              onMapRsnaIndicator={on_map_rsna_indicator}
              onOpenAnalytics={on_open_analytics}
              onOpenGlobalRsnaExplorer={on_open_global_rsna_explorer}
              onOpenRsnaPanel={on_open_rsna_panel}
              onSelectCity={on_select_city}
              onSelectCountry={on_select_country}
              openPanels={open_panels}
              raster={raster}
              rsnaConfig={rsna_config}
              rsnaGeometries={rsna_geometries}
              stadesterCities={stadester_cities}
              timelineYear={timeline_year}
            />
          </Suspense>
        ) : (
          <div className="flex items-center justify-between gap-1.5 border-b border-border pb-1.5 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Icon name="layers" className="text-primary text-sm shrink-0" />
              <span className="font-bold text-foreground text-xs uppercase tracking-wider truncate">
                {t.mapmodes.title}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {is_mobile && open_panels.length > 0 && (
                <button
                  type="button"
                  id="dataview-mobile-view-tabs-btn"
                  style={{ fontSize: '10px' }}
                  onClick={() => set_mobile_view_mode('details')}
                  className={open_tabs_badge_class}
                >
                  {open_tabs_label}
                </button>
              )}
              <span className={active_badge_class}>
                {format_string(t.mapmodes.activeCount, active_layers_count)}
              </span>
              <button
                type="button"
                onClick={() => set_is_tray_collapsed(true)}
                className="p-1 text-muted-foreground hover:text-foreground cursor-pointer"
                title={t.mapmodes.collapse}
              >
                <Icon name={is_mobile ? 'close' : 'expand_more'} className="text-sm" />
              </button>
            </div>
          </div>
        )}

        {!is_mobile_details_active && !is_tray_collapsed && (
          <div className="flex-1 flex flex-col min-h-0 space-y-2">
            {/* Unified Searchbar */}
            <div className="relative shrink-0">
              <Icon
                name="search"
                className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none"
              />
              <input
                type="text"
                data-mapmodes-search="true"
                placeholder={t.mapmodes.searchPlaceholder}
                value={search_query}
                onChange={(arg0_e) => set_search_query(arg0_e.target.value)}
                className="w-full h-7 pl-7 pr-6 bg-background border border-input rounded-none text-[var(--body-font-size)] text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
              {search_query && (
                <button
                  type="button"
                  onClick={() => set_search_query('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <Icon name="close" className="text-xs" />
                </button>
              )}
            </div>

            {/* Unified Flat Tree List */}
            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
              {is_loading_layers && (
                <div className="p-2 text-center text-xs text-muted-foreground animate-pulse">
                  {t.mapmodes.loadingRaster}
                </div>
              )}
              {Object.keys(dataset_folders).length === 0 && !default_layer && !is_loading_layers && filtered_overlays.length === 0 && (
                <div className="p-2 text-center text-xs text-muted-foreground">
                  {t.mapmodes.noResults}
                </div>
              )}

              {/* Standalone Default Mapmode */}
              {default_layer && (
                <div className="border border-border/80 bg-card/40 mb-1.5">
                  <MapmodeTooltip name={default_layer.name} unit={default_layer.unit}>
                    <button
                      type="button"
                      disabled={!is_layer_accessible(default_layer)}
                      onClick={() => on_select_layer && on_select_layer(default_layer!.id)}
                      className={`w-full h-[var(--ui-control-height)] flex items-center justify-between px-2 text-left cursor-pointer border transition-colors ${active_layer_id === default_layer.id
                          ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                          : 'hover:bg-muted/40 text-foreground border-transparent'
                        } ${!is_layer_accessible(default_layer) ? 'opacity-40 cursor-not-allowed' : ''}`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0 transition-colors ${active_layer_id === default_layer.id
                              ? 'border-primary bg-primary'
                              : 'border-muted-foreground/60'
                            }`}
                        >
                          {active_layer_id === default_layer.id && (
                            <span className="w-1.5 h-1.5 rounded-full bg-primary-foreground" />
                          )}
                        </span>
                        <Icon name="map" className="text-primary text-xs shrink-0" />
                        <span className="text-xs font-bold truncate">{default_layer.name}</span>
                      </div>
                      <span className="text-[10px] font-normal text-muted-foreground uppercase">
                        {active_layer_id === default_layer.id ? t.mapmodes.on : t.mapmodes.off}
                      </span>
                    </button>
                  </MapmodeTooltip>
                </div>
              )}

              {/* Data Layer Dataset Folders (including Atlas Historical Borders) */}
              {Object.entries(dataset_folders).map(([arg0_folder_name, arg0_folder_layers]) => (
                <DatasetFolderNode
                  key={`dataset_${arg0_folder_name}`}
                  activeLayerId={active_layer_id}
                  activeVariableSelectors={active_variable_selectors}
                  basemap={basemap}
                  enabledRasterIds={enabled_raster_ids}
                  expandedNodes={expanded_nodes}
                  folderLayers={arg0_folder_layers}
                  folderName={arg0_folder_name}
                  historicalBordersConfig={historical_borders_config}
                  isLayerAccessible={is_layer_accessible}
                  onChangeVariableSelector={on_change_variable_selector}
                  onOpenMapmodeSettings={on_open_mapmode_settings}
                  onSelectLayer={on_select_layer}
                  onToggleRasterLayer={on_toggle_raster_layer}
                  onToggleSyncMonth={on_toggle_sync_month}
                  openMapmodeSettingsKeys={open_mapmode_settings_keys}
                  rsnaSliceUnit={rsna_slice_unit}
                  searchQuery={search_query}
                  setHistoricalBordersConfig={set_historical_borders_config}
                  setStadesterConfig={set_stadester_config}
                  stadesterConfig={stadester_config}
                  syncMonthWithTimeline={sync_month_with_timeline}
                  toggleNode={toggle_node}
                />
              ))}

              {/* Analytical Tools (appearance settings pop out into windows / mobile tabs) */}
              {filtered_overlays.length > 0 && (
                <div className="border border-border/80 bg-card/40">
                  <div
                    onClick={() => toggle_node('overlays')}
                    className="h-[var(--ui-control-height)] flex items-center justify-between px-2.5 bg-muted/40 hover:bg-muted/70 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2">
                      <Icon name="build" size="0.9375rem" className="text-primary shrink-0" />
                      <span className="font-bold text-xs text-foreground uppercase tracking-wide">
                        {t.mapmodes.analyticalTools}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-muted-foreground tabular-nums">
                        {filtered_overlays.length}
                      </span>
                      <Icon
                        name={expanded_nodes.overlays ? 'expand_less' : 'expand_more'}
                        size="0.9375rem"
                        className="text-muted-foreground shrink-0"
                      />
                    </div>
                  </div>

                  {expanded_nodes.overlays && (
                    <div className="p-1 space-y-0.5">
                      {filtered_overlays.map((arg0_mode) => {
                        let is_active = arg0_mode.active
                        let display_label = resolve_tool_label(arg0_mode)
                        let settings_key = arg0_mode.id as MapmodeSettingsKey
                        let has_popout = (
                          arg0_mode.id === 'country_analysis' ||
                          arg0_mode.id === 'spike_map' ||
                          arg0_mode.id === 'circle_sizing' ||
                          arg0_mode.id === 'overlay_graph'
                        )
                        let is_settings_open = Boolean(open_mapmode_settings_keys?.has(settings_key))

                        return (
                          <div key={arg0_mode.id}>
                            <MapmodeTooltip name={display_label}>
                              <div
                                className={`w-full h-[var(--ui-control-height)] flex items-center justify-between gap-1.5 px-2 border transition-colors ${is_active
                                    ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                                    : 'hover:bg-muted/40 text-foreground border-transparent'
                                  }`}
                              >
                                <button
                                  type="button"
                                  data-overlay-mode-toggle={arg0_mode.id}
                                  onClick={() => on_toggle_map_mode(arg0_mode.id)}
                                  className="flex-1 h-full flex items-center gap-2 min-w-0 text-left cursor-pointer"
                                >
                                  <span className={`w-3.5 h-3.5 rounded-none border flex items-center justify-center shrink-0 ${is_active ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/60'
                                    }`}>
                                    {is_active && <Icon name="check" className="text-[10px]" />}
                                  </span>
                                  <span className="text-xs truncate">{display_label}</span>
                                </button>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="text-[10px] font-normal text-muted-foreground uppercase">
                                    {is_active ? t.mapmodes.on : t.mapmodes.off}
                                  </span>
                                  {is_active && has_popout && on_open_mapmode_settings && (
                                    <button
                                      type="button"
                                      data-flat-control={is_settings_open ? undefined : 'true'}
                                      data-mapmode-settings-btn={settings_key}
                                      onClick={(arg0_e) => {
                                        arg0_e.stopPropagation()
                                        on_open_mapmode_settings(
                                          settings_key,
                                          display_label,
                                          iconForOverlayMode(arg0_mode.id),
                                          null
                                        )
                                      }}
                                      title={open_settings_label}
                                      aria-label={`${display_label} - ${open_settings_label}`}
                                      aria-pressed={is_settings_open}
                                      className={`h-5 w-5 inline-flex items-center justify-center rounded-none border shrink-0 cursor-pointer transition-colors ${
                                        is_settings_open
                                          ? 'bg-primary text-primary-foreground border-primary'
                                          : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
                                      }`}
                                    >
                                      <Icon name="settings" size="0.875rem" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            </MapmodeTooltip>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </TooltipProvider>
  )
}, areMapmodesTrayPropsEqual)

export default MapmodesTray
