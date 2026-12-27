import React, { Suspense, lazy, useState, useMemo, useCallback, useEffect, useRef } from 'react'
import {
  CircleOverlayConfig,
  CityFullRecord,
  CityPoint,
  DecodedRaster,
  HeightmapConfig,
  HistoricalBordersConfig,
  isAtlasOverlaysEnabled,
  isAtlasOverlaysLayerId,
  isBorderStrokesAboveSettlementsActive,
  isNativeNamesActive,
  MapModeId,
  MapModeItem,
  OverlayGraphConfig,
  RasterLayerVisualState,
  StadesterConfig,
} from '@framework/geopng/types.ts'
import { reconcileLayerZOrder } from '@ui/map/deck_layer_z_order.ts'
import { resolveLayerById } from '@framework/raster/use_multi_raster_pipeline.ts'
import { CountryFeature, CountryStats } from '@framework/geopng/polygon_binning.ts'
import { Icon } from '@ui/components/icon'
import { TooltipProvider } from '@ui/components/tooltip'
import { UserRole, isPublicBuild } from '@common'
import {
  readLocalStorageItem,
  writeLocalStorageItem,
} from '@framework/utils/user_settings_storage.ts'
import { useLocalisation } from '@localisation'
import { CountryModeSettings } from './mapmodes/country_mode_settings'
import {
  SpikeMapSettings,
  SPIKE_RESOLUTION_OPTIONS,
  formatSpikeResolution,
  strengthToSliderPos,
  sliderPosToStrength,
} from './mapmodes/spike_map_settings'
import { CircleOverlaySettings } from './mapmodes/circle_overlay_settings'
import { DatasetFolderNode } from './mapmodes/dataset_folder_node'
import { LayerZOrderList, type LayerZOrderDisplayEntry } from './mapmodes/layer_z_order_list'
import { MapmodeTooltip } from './mapmodes/mapmode_tooltip'
import { OverlayGraphSettings } from './mapmodes/overlay_graph_settings'
import type { FloatingInfoPanelItem } from '@ui/map/use_floating_info_panels'
import type { FetchFullCityHints } from '@ui/map/use_stadester_cities'
import type { RsnaConfig } from '@ui/map/use_rsna_layer'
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
  allCountries: CountryFeature[]
  analyticsOpen?: boolean
  basemap?: string
  bordersData?: { features?: any[] } | null
  bottomClearance?: number
  cameraTilt?: number
  circleOverlayConfig: CircleOverlayConfig
  countriesMode: boolean
  countryStats?: CountryStats | null
  customVectorActive?: boolean
  enabledRasterIds?: string[]
  expandedNodes?: Record<string, boolean>
  fetchFullCityRecord?: (arg0_key: string, arg1_hints?: FetchFullCityHints) => Promise<CityFullRecord | null>
  focusedPanelId?: string | null
  heightmapConfig: HeightmapConfig
  historicalBordersConfig?: HistoricalBordersConfig
  isCalculatingStats?: boolean
  isCollapsed?: boolean
  isLoadingLayers?: boolean
  isMobile?: boolean
  isSubadminBordersActive?: boolean
  landOpacityByLayer?: Record<string, number>
  landSurfaceMode?: 'raster' | 'vector'
  layerZOrder?: string[]
  layers?: Record<string, ParsedDataLayer>
  legendPosition?: string
  mapModes: MapModeItem[]
  nonLandOpacityByLayer?: Record<string, number>
  onChangeLandOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeLandSurfaceMode?: (arg0_mode: 'raster' | 'vector') => void
  onChangeNonLandOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeExpandedNodes?: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  onChangeRasterOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeRsnaConfig?: React.Dispatch<React.SetStateAction<RsnaConfig>>
  onChangeVariableSelector?: (arg0_key: string, arg1_option: string | string[]) => void
  onToggleCollapsed?: React.Dispatch<React.SetStateAction<boolean>>
  onToggleRasterLayer?: (arg0_layer_id: string) => void
  onToggleSyncMonth?: (arg0_sync: boolean) => void
  onClearCountries: () => void
  onClearPolygon?: () => void
  onCloseAllPanels?: () => void
  onClosePanel?: (arg0_id: string) => void
  onEditPolygon?: (arg0_feature: CountryFeature) => void
  onFocusPanel?: (arg0_id: string) => void
  onJumpToYear?: (arg0_year: number) => void
  onMapRsnaIndicator?: (arg0_bucket: string, arg1_indicator: string, arg2_source?: RsnaConfig['source']) => void
  onOpenAnalytics?: () => void
  onOpenGlobalRsnaExplorer?: (arg0_opts?: { bucket?: string; indicator?: string; tab?: 'catalog' | 'territories'; territoryId?: string }) => void
  onOpenRsnaPanel?: (arg0_id: string, arg1_screen?: { x: number; y: number } | null, arg2_label?: string, arg3_source_label?: string, arg4_focus?: { bucket?: string; indicator?: string }) => void
  onReorderLayerZOrder?: (arg0_next_order: string[]) => void
  onReorderMapModes: (newModes: MapModeItem[]) => void
  onSelectCity?: (city: CityPoint) => void
  onSelectCountry?: (arg0_state_id?: number | string, arg0_country_name?: string) => void
  onSelectLayer?: (arg0_layer_id: string) => void
  onSetCameraTilt?: (tilt: number) => void
  onToggleCountriesMode?: (enabled: boolean) => void
  onToggleCountry: (country: CountryFeature) => void
  onToggleMapMode: (id: MapModeId) => void
  onToggleRsnaBrowser?: () => void
  openPanels?: FloatingInfoPanelItem[]
  raster?: DecodedRaster | null
  rasterStates?: Record<string, RasterLayerVisualState>
  resetNonce?: number
  rsnaBrowserOpen?: boolean
  rsnaCatalog?: any | null
  rsnaConfig?: RsnaConfig
  rsnaGeometries?: { features?: any[] } | null
  rsnaSliceCount?: number
  rsnaSliceUnit?: string
  selectedCountries: CountryFeature[]
  onOpenOverlayGraphAppearance?: () => void
  overlayGraphConfig?: OverlayGraphConfig
  setCircleOverlayConfig: React.Dispatch<React.SetStateAction<CircleOverlayConfig>>
  setHeightmapConfig: React.Dispatch<React.SetStateAction<HeightmapConfig>>
  setHistoricalBordersConfig?: React.Dispatch<React.SetStateAction<HistoricalBordersConfig>>
  setOverlayGraphConfig?: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
  setStadesterConfig?: React.Dispatch<React.SetStateAction<StadesterConfig>>
  settingsOpen?: boolean
  stadesterCities?: CityPoint[]
  stadesterCityCount?: number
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
    if (key === 'onOpenAnalytics' || key === 'onOpenOverlayGraphAppearance' || key === 'onOpenRsnaPanel' || key === 'onJumpToYear')
      continue
    if (!Object.is(prev_props[key], next_props[key]))
      return false
  }

  //Return statement
  return true
}


/**
 * MapmodesTray interactive UI tray structured as a nested tree of mapmodes and overlays with a searchbar.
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
    allCountries: all_countries,
    analyticsOpen: analytics_open = false,
    basemap,
    bordersData: borders_data = null,
    bottomClearance: bottom_clearance,
    cameraTilt: camera_tilt,
    circleOverlayConfig: circle_overlay_config,
    countriesMode: countries_mode,
    countryStats: country_stats,
    customVectorActive: custom_vector_active = false,
    enabledRasterIds: enabled_raster_ids = [],
    expandedNodes: expanded_nodes_prop,
    fetchFullCityRecord: fetch_full_city_record,
    focusedPanelId: focused_panel_id = null,
    heightmapConfig: heightmap_config,
    historicalBordersConfig: historical_borders_config,
    isCalculatingStats: is_calculating_stats,
    isCollapsed: is_collapsed_prop,
    isLoadingLayers: is_loading_layers = false,
    isMobile: is_mobile = false,
    isSubadminBordersActive: is_subadmin_borders_active = false,
    landOpacityByLayer: land_opacity_by_layer,
    landSurfaceMode: land_surface_mode = 'raster',
    layerZOrder: layer_z_order = [],
    layers = {},
    legendPosition: legend_position,
    mapModes: map_modes,
    nonLandOpacityByLayer: non_land_opacity_by_layer,
    onChangeExpandedNodes: on_change_expanded_nodes,
    onChangeLandOpacity: on_change_land_opacity,
    onChangeLandSurfaceMode: on_change_land_surface_mode,
    onChangeNonLandOpacity: on_change_non_land_opacity,
    onChangeRasterOpacity: on_change_raster_opacity,
    onChangeRsnaConfig: on_change_rsna_config,
    onChangeVariableSelector: on_change_variable_selector,
    onToggleCollapsed: on_toggle_collapsed,
    onToggleRasterLayer: on_toggle_raster_layer,
    onToggleSyncMonth: on_toggle_sync_month,
    onClearCountries: on_clear_countries,
    onClearPolygon: on_clear_polygon,
    onCloseAllPanels: on_close_all_panels,
    onClosePanel: on_close_panel,
    onEditPolygon: on_edit_polygon,
    onFocusPanel: on_focus_panel,
    onJumpToYear: on_jump_to_year,
    onMapRsnaIndicator: on_map_rsna_indicator,
    onOpenAnalytics: on_open_analytics,
    onOpenGlobalRsnaExplorer: on_open_global_rsna_explorer,
    onOpenOverlayGraphAppearance: on_open_overlay_graph_appearance,
    onOpenRsnaPanel: on_open_rsna_panel,
    onReorderLayerZOrder: on_reorder_layer_z_order,
    onReorderMapModes: on_reorder_map_modes,
    onSelectCity: on_select_city,
    onSelectCountry: on_select_country,
    onSelectLayer: on_select_layer,
    onSetCameraTilt: on_set_camera_tilt,
    onToggleCountriesMode: on_toggle_countries_mode,
    onToggleCountry: on_toggle_country,
    onToggleMapMode: on_toggle_map_mode,
    onToggleRsnaBrowser: on_toggle_rsna_browser,
    openPanels: open_panels = [],
    overlayGraphConfig: overlay_graph_config,
    raster: raster = null,
    rasterStates: raster_states = {},
    resetNonce: reset_nonce = 0,
    rsnaBrowserOpen: rsna_browser_open = false,
    rsnaCatalog: rsna_catalog = null,
    rsnaConfig: rsna_config,
    rsnaGeometries: rsna_geometries = null,
    rsnaSliceCount: rsna_slice_count = 0,
    rsnaSliceUnit: rsna_slice_unit,
    selectedCountries: selected_countries,
    setCircleOverlayConfig: set_circle_overlay_config,
    setHeightmapConfig: set_heightmap_config,
    setHistoricalBordersConfig: set_historical_borders_config,
    setOverlayGraphConfig: set_overlay_graph_config,
    setStadesterConfig: set_stadester_config,
    settingsOpen: settings_open = false,
    stadesterCities: stadester_cities,
    stadesterCityCount: stadester_city_count = 0,
    stadesterConfig: stadester_config,
    storageSyncNonce: storage_sync_nonce = 0,
    syncMonthWithTimeline: sync_month_with_timeline = true,
    timelineYear: timeline_year = new Date().getUTCFullYear(),
    userRole: user_role = 'default',
  } = props

  //Declare local instance variables
  let active_badge_class = 'inline-flex items-center text-[10px] leading-tight px-1.5 py-0.5 bg-primary/20 text-primary border border-primary/40 font-mono font-medium rounded-none shrink-0'
  let active_layers_count: number
  let all_layer_entries: ParsedDataLayer[]
  let dataset_folders: Record<string, ParsedDataLayer[]>
  let default_layer: ParsedDataLayer | undefined
  let expanded_nodes: Record<string, boolean>
  let filtered_layers: ParsedDataLayer[]
  let filtered_overlays: MapModeItem[]
  let format_string: (template: string, ...args: any[]) => string
  let handle_resize_left: (e: React.MouseEvent) => void
  let handle_resize_top: (e: React.MouseEvent) => void
  let handle_resize_top_left: (e: React.MouseEvent) => void
  let is_layer_accessible: (arg0_layer: ParsedDataLayer) => boolean
  let is_mobile_details_active: boolean
  let is_tray_collapsed: boolean
  let last_panel_trigger_ref: React.MutableRefObject<number>
  let latest_panel_trigger: number
  let localisation: ReturnType<typeof useLocalisation>
  let max_height_style: string
  let mobile_view_mode: 'details' | 'mapmodes'
  let open_tabs_badge_class = 'inline-flex items-center text-[10px] leading-tight px-1.5 py-0.5 bg-primary/20 text-primary border border-primary/40 hover:bg-primary/30 hover:border-primary/60 active:bg-primary/35 font-mono font-medium rounded-none cursor-pointer shrink-0 transition-colors touch-manipulation'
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
    open_tabs_label = format_string((t.mapPanels as any)?.window?.openTabsCount || '£1£ Open', open_panels.length)
    last_panel_trigger_ref = useRef<number>(0)
    ;[mobile_view_mode, set_mobile_view_mode] = useState<'details' | 'mapmodes'>('mapmodes')
    let [internal_is_tray_collapsed, set_internal_is_tray_collapsed] = useState<boolean>(false)
    is_tray_collapsed = (is_collapsed_prop !== undefined) ? is_collapsed_prop : internal_is_tray_collapsed
    set_is_tray_collapsed = on_toggle_collapsed || set_internal_is_tray_collapsed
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

  handle_resize_left = function (e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    let start_w = tray_width
    let start_x = e.clientX

    let on_mouse_move = function (move_e: MouseEvent) {
      let delta_x = start_x - move_e.clientX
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

  handle_resize_top = function (e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    let start_h = tray_height
    let start_y = e.clientY

    let on_mouse_move = function (move_e: MouseEvent) {
      let delta_y = start_y - move_e.clientY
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

  handle_resize_top_left = function (e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    let start_h = tray_height
    let start_w = tray_width
    let start_x = e.clientX
    let start_y = e.clientY

    let on_mouse_move = function (move_e: MouseEvent) {
      let delta_x = start_x - move_e.clientX
      let delta_y = start_y - move_e.clientY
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
      if (user_role === 'developer' && !isPublicBuild())
        return true
      if (user_role === 'privileged' && !isPublicBuild())
        return !layer.permissions?.includes('developer')
      return layer.permissions?.includes('default') || !layer.permissions || layer.permissions.length === 0
    },
    [user_role]
  )

  all_layer_entries = useMemo(() => {
    return Object.values(layers)
  }, [layers])

  max_height_style = useMemo(() => {
    if (analytics_open)
      return 'calc(100dvh - 376px - 24px)'
    if (settings_open)
      return 'calc(100dvh - 300px - 24px)'
    return 'calc(100dvh - 200px - 24px)'
  }, [analytics_open, settings_open])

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

  //Filter overlays by search (historical_borders is already integrated into Atlas Historical Borders folder)
  filtered_overlays = useMemo(() => {
    let q = search_query.toLowerCase().trim()
    let list = map_modes.filter((arg0_m) => arg0_m.id !== 'default' && arg0_m.id !== 'historical_borders')
    if (!q)
      return list
    return list.filter((arg0_m) => arg0_m.label.toLowerCase().includes(q))
  }, [map_modes, search_query])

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
      if (mode.id !== 'default' && mode.id !== 'historical_borders' && mode.active)
        count++
    }

    return count
  }, [active_layer_id, historical_borders_config?.enabled, historical_borders_config?.overlaysEnabled, map_modes, stadester_config?.enabled])

  //Return statement
  if (is_tray_collapsed) {
    return (
      <TooltipProvider delayDuration={150}>
        <div
          id="dataview-mapmodes-tray"
          style={{
            bottom: (bottom_clearance !== undefined)
              ? `${bottom_clearance}px`
              : '12px',
            maxWidth: is_mobile ? 'calc(100vw - 24px)' : 'calc(100vw - 40px)',
            right: '12px',
            width: is_mobile ? 'min(340px, calc(100vw - 24px))' : `${tray_width}px`,
          }}
          className={is_mobile ? 'fixed z-30' : 'absolute z-30'}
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
        style={{
          bottom: (bottom_clearance !== undefined)
            ? `${bottom_clearance}px`
            : '12px',
          height: is_mobile ? 'auto' : `${tray_height}px`,
          maxHeight: is_mobile
            ? (is_mobile_details_active ? 'calc(var(--app-height, 100dvh) * 0.65)' : 'calc(var(--app-height, 100dvh) * 0.5)')
            : (legend_position === 'bottom-right'
              ? `calc(100dvh - ${(bottom_clearance !== undefined ? bottom_clearance : 12) + 240 + 24}px)`
              : `calc(100dvh - ${(bottom_clearance !== undefined ? bottom_clearance : 12) + (legend_position?.startsWith('top') ? 72 : 12) + 24}px)`),
          maxWidth: is_mobile ? 'calc(100vw - 24px)' : 'calc(100vw - 40px)',
          right: '12px',
          width: is_mobile
            ? (is_mobile_details_active ? 'min(360px, calc(100vw - 24px))' : 'min(340px, calc(100vw - 24px))')
            : `${tray_width}px`,
        }}
        className={`${
          is_mobile ? 'fixed z-30' : 'absolute z-30'
        } flex flex-col bg-card/95 backdrop-blur-md border border-border shadow-2xl p-2.5 space-y-2 text-[var(--body-font-size)] select-none font-sans overflow-hidden transition-colors duration-150 ease-out`}
      >
        {/* Resize Handles (Active when tray is not collapsed and not mobile) */}
        {!is_mobile && (
          <>
            {/* Left Border Drag Handle */}
            <div
              onMouseDown={handle_resize_left}
              className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-primary/40 active:bg-primary z-30 transition-colors"
              title="Drag left edge to resize width"
            />
            {/* Top Border Drag Handle */}
            <div
              onMouseDown={handle_resize_top}
              className="absolute top-0 left-0 right-0 h-2 cursor-ns-resize hover:bg-primary/40 active:bg-primary z-30 transition-colors"
              title="Drag top edge to resize height"
            />
            {/* Top-Left Corner Drag Handle */}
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
              fetchFullCityRecord={fetch_full_city_record}
              focusedPanelId={focused_panel_id}
              historicalBordersConfig={historical_borders_config}
              isCalculatingStats={is_calculating_stats}
              isSubadminBordersActive={is_subadmin_borders_active}
              layers={layers}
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

              {/* Standalone Default Mapmode (Top of Pile, un-nested) */}
              {default_layer && (
                <div className="border border-border/80 bg-card/40 mb-1.5">
                  <MapmodeTooltip name={default_layer.name} unit={default_layer.unit}>
                    <button
                      type="button"
                      disabled={!is_layer_accessible(default_layer)}
                      onClick={() => on_select_layer && on_select_layer(default_layer!.id)}
                      className={`w-full flex items-center justify-between px-2 py-1.5 text-left cursor-pointer border transition-colors ${active_layer_id === default_layer.id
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
                      <span className="text-[10px] text-muted-foreground uppercase font-mono">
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
                  isLayerAccessible={is_layer_accessible}
                  historicalBordersConfig={historical_borders_config}
                  landOpacityByLayer={land_opacity_by_layer}
                  landSurfaceMode={land_surface_mode}
                  nonLandOpacityByLayer={non_land_opacity_by_layer}
                  onChangeLandOpacity={on_change_land_opacity}
                  onChangeLandSurfaceMode={on_change_land_surface_mode}
                  onChangeNonLandOpacity={on_change_non_land_opacity}
                  onChangeRsnaConfig={on_change_rsna_config}
                  onChangeVariableSelector={on_change_variable_selector}
                  onSelectLayer={on_select_layer}
                  onToggleRasterLayer={on_toggle_raster_layer}
                  onToggleRsnaBrowser={on_toggle_rsna_browser}
                  onToggleSyncMonth={on_toggle_sync_month}
                  rsnaBrowserOpen={rsna_browser_open}
                  rsnaCatalog={rsna_catalog}
                  rsnaConfig={rsna_config}
                  rsnaSliceCount={rsna_slice_count}
                  rsnaSliceUnit={rsna_slice_unit}
                  searchQuery={search_query}
                  setHistoricalBordersConfig={set_historical_borders_config}
                  setStadesterConfig={set_stadester_config}
                  stadesterCityCount={stadester_city_count}
                  stadesterConfig={stadester_config}
                  syncMonthWithTimeline={sync_month_with_timeline}
                  toggleNode={toggle_node}
                />
              ))}

              {/* Analytical Tools (Squished directly into the main list without historical borders redundancy) */}
              {filtered_overlays.length > 0 && (
                <div className="border border-border/80 bg-card/40">
                  <div
                    onClick={() => toggle_node('overlays')}
                    className="flex items-center justify-between p-1.5 bg-muted/40 hover:bg-muted/70 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-1.5">
                      <Icon name="build" className="text-primary text-xs" />
                      <span className="font-bold text-xs text-foreground uppercase tracking-wide">
                        {t.mapmodes.analyticalTools}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] text-muted-foreground font-mono">
                        {filtered_overlays.length}
                      </span>
                      <Icon
                        name={expanded_nodes.overlays ? 'expand_less' : 'expand_more'}
                        className="text-xs text-muted-foreground"
                      />
                    </div>
                  </div>

                  {expanded_nodes.overlays && (
                    <div className="p-1 space-y-1.5">
                      {/* Draggable Z-Index Layer Order Dropdown */}
                      {on_reorder_layer_z_order && (() => {
                        let split_border_strokes = isBorderStrokesAboveSettlementsActive(historical_borders_config)
                        let active_overlay_ids: string[] = []
                        if (split_border_strokes)
                          active_overlay_ids.push('historical_borders_strokes')
                        if (stadester_config?.enabled)
                          active_overlay_ids.push('stadester')
                        if (historical_borders_config?.enabled)
                          active_overlay_ids.push('historical_borders')
                        if (isNativeNamesActive(historical_borders_config))
                          active_overlay_ids.push('native_names')
                        if (heightmap_config?.enabled)
                          active_overlay_ids.push('spike_map')
                        if (circle_overlay_config?.enabled)
                          active_overlay_ids.push('circle_sizing')
                        if (custom_vector_active)
                          active_overlay_ids.push('custom_vector')
                        if (active_layer_id && layers?.[active_layer_id]?.type === 'vector.rsna')
                          active_overlay_ids.push('rsna')

                        let reconciled = reconcileLayerZOrder(layer_z_order, enabled_raster_ids, active_overlay_ids)
                        let lo_t = (t.mapmodes as any)?.layerOrder || {}
                        let overlay_labels: Record<string, string> = {
                          circle_sizing: map_modes.find((arg0_m) => arg0_m.id === 'circle_sizing')?.label || 'Equal-Area Circles',
                          custom_vector: (t.sidebar as any)?.manualUpload?.vectorTab || 'Custom Vector',
                          historical_borders: split_border_strokes
                            ? (lo_t.borderFills || 'Atlas (Border Fills)')
                            : ((t.mapPanels as any)?.historicalBorders?.title || 'Atlas (Borders)'),
                          historical_borders_strokes: lo_t.borderStrokes || 'Atlas (Border Strokes)',
                          native_names: lo_t.nativeNames || (t.mapPanels as any)?.historicalBorders?.nativeNames || 'Native Names',
                          rsna: 'rSNA Explorer',
                          spike_map: map_modes.find((arg0_m) => arg0_m.id === 'spike_map')?.label || '3D Elevation Spikes',
                          stadester: layers?.stadester?.short_name || layers?.stadester?.name || 'Stadestér (Cities)',
                        }
                        let lo_entries: LayerZOrderDisplayEntry[] = reconciled.map((arg0_key) => {
                          if (arg0_key.startsWith('raster:')) {
                            let rid = arg0_key.slice('raster:'.length)
                            let rlayer = resolveLayerById(layers, rid)
                            let rstate = raster_states[rid]
                            return {
                              id: arg0_key,
                              kind: 'raster',
                              label: rlayer?.short_name || rlayer?.name || rid,
                              maxOpacityPct: 100,
                              opacityPct: Math.round(((rstate?.opacity !== undefined ? rstate.opacity : 0.85))*100),
                            }
                          }
                          let ov_opacity_pct: number | undefined
                          let ov_max_pct = 100
                          if (arg0_key === 'stadester' && stadester_config) {
                            ov_opacity_pct = Math.round((stadester_config.opacity ?? 0.7)*100)
                          } else if (arg0_key === 'historical_borders' && historical_borders_config) {
                            let max_fill = historical_borders_config.fillOpacityRange?.[1] ?? 0.5
                            ov_max_pct = Math.max(10, Math.round(max_fill*100))
                            ov_opacity_pct = Math.round((historical_borders_config.fillOpacity ?? 0.25)*100)
                          } else if (arg0_key === 'spike_map' && heightmap_config) {
                            ov_opacity_pct = Math.round((heightmap_config.opacity ?? 0.9)*100)
                          }
                          return {
                            id: arg0_key,
                            kind: 'overlay',
                            label: overlay_labels[arg0_key] || arg0_key,
                            maxOpacityPct: ov_max_pct,
                            opacityPct: ov_opacity_pct,
                          }
                        })
                        let handle_layer_order_opacity = (arg0_entry_id: string, arg1_opacity: number) => {
                          let clamped = Math.max(0, Math.min(1, arg1_opacity))
                          if (arg0_entry_id.startsWith('raster:')) {
                            let rid = arg0_entry_id.slice('raster:'.length)
                            if (on_change_raster_opacity)
                              on_change_raster_opacity(rid, clamped)
                          } else if (arg0_entry_id === 'stadester' && set_stadester_config) {
                            set_stadester_config((arg0_prev) => ({ ...arg0_prev, opacity: clamped }))
                          } else if (arg0_entry_id === 'historical_borders' && set_historical_borders_config) {
                            set_historical_borders_config((arg0_prev) => ({ ...arg0_prev, fillOpacity: clamped }))
                          } else if (arg0_entry_id === 'spike_map' && set_heightmap_config) {
                            set_heightmap_config((arg0_prev) => ({ ...arg0_prev, opacity: clamped }))
                          }
                        }
                        let lo_open = Boolean(expanded_nodes.layer_order)
                        return (
                          <LayerZOrderList
                            entries={lo_entries}
                            isOpen={lo_open}
                            onChangeLayerOpacity={handle_layer_order_opacity}
                            onReorder={on_reorder_layer_z_order}
                            onToggleOpen={() => toggle_node('layer_order', lo_open)}
                          />
                        )
                      })()}

                      {filtered_overlays.map((arg0_mode) => {
                        let is_active = arg0_mode.active
                        let display_label = (arg0_mode.id === 'overlay_graph' && t.overlayGraph?.title)
                          ? t.overlayGraph.title
                          : arg0_mode.label

                        return (
                          <div key={arg0_mode.id} className="space-y-1">
                            <MapmodeTooltip name={display_label}>
                              <button
                                type="button"
                                onClick={() => on_toggle_map_mode(arg0_mode.id)}
                                className={`w-full flex items-center justify-between px-2 py-1 text-left cursor-pointer border transition-colors ${is_active
                                    ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                                    : 'hover:bg-muted/40 text-foreground border-transparent'
                                  }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className={`w-3.5 h-3.5 rounded-none border flex items-center justify-center shrink-0 ${is_active ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/60'
                                    }`}>
                                    {is_active && <Icon name="check" className="text-[10px]" />}
                                  </span>
                                  <span className="text-xs truncate">{display_label}</span>
                                </div>
                                <span className="text-[10px] text-muted-foreground uppercase">
                                  {is_active ? t.mapmodes.on : t.mapmodes.off}
                                </span>
                              </button>
                            </MapmodeTooltip>

                            {/* Nested Overlay Settings */}
                            {is_active && arg0_mode.id === 'country_analysis' && (
                              <div className="mt-0.5 p-1 border-t border-border/60 bg-card/40 space-y-1 text-xs">
                                <CountryModeSettings
                                  allCountries={all_countries}
                                  countriesMode={countries_mode}
                                  countryStats={country_stats}
                                  isCalculatingStats={is_calculating_stats}
                                  onClearCountries={on_clear_countries}
                                  onToggleCountriesMode={on_toggle_countries_mode}
                                  onToggleCountry={on_toggle_country}
                                  selectedCountries={selected_countries}
                                />
                              </div>
                            )}

                            {is_active && arg0_mode.id === 'spike_map' && (
                              <div className="mt-0.5 p-1 border-t border-border/60 bg-card/40 space-y-1 text-xs">
                                <SpikeMapSettings
                                  cameraTilt={camera_tilt}
                                  heightmapConfig={heightmap_config}
                                  onSetCameraTilt={on_set_camera_tilt}
                                  setHeightmapConfig={set_heightmap_config}
                                />
                              </div>
                            )}

                            {is_active && arg0_mode.id === 'circle_sizing' && (
                              <div className="mt-0.5 p-1 border-t border-border/60 bg-card/40 space-y-1 text-xs">
                                <CircleOverlaySettings
                                  circleOverlayConfig={circle_overlay_config}
                                  setCircleOverlayConfig={set_circle_overlay_config}
                                />
                              </div>
                            )}

                            {is_active && arg0_mode.id === 'overlay_graph' && overlay_graph_config && set_overlay_graph_config && (
                              <div className="mt-0.5 p-1 border-t border-border/60 bg-card/40 space-y-1 text-xs">
                                <OverlayGraphSettings
                                  onOpenAppearance={() => {
                                    if (on_open_overlay_graph_appearance)
                                      on_open_overlay_graph_appearance()
                                  }}
                                  overlayGraphConfig={overlay_graph_config}
                                  setOverlayGraphConfig={set_overlay_graph_config}
                                />
                              </div>
                            )}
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
