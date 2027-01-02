/**
 * React hook orchestrating lossless full-app Map Settings Export & Import
 * (combining `localStorage` state, URL state, and live runtime state) for root App.
 *
 * @module core/ui/use_app_settings_io
 */

import { useCallback, useLayoutEffect, useRef } from 'react'
import {
  ATLAS_CONFIG,
  MAP_CONFIG,
  STADESTER_CONFIG,
  getDefaultBorderColourForBasemap,
  isPublicBuild,
  isRoleAllowed,
  type UserRole,
} from '@common'
import type { CountryFeature } from '@framework/geopng/polygon_binning.ts'
import { createDrawnPolygonFeature } from '@framework/geopng/polygon_draw_tool.ts'
import {
  DEFAULT_HISTORICAL_BORDERS_CONFIG,
  DEFAULT_OVERLAY_DATE_CONFIG,
  isAtlasOverlaysLayerId,
  normaliseBorderDatasetId,
  resolveHistoricalBordersAppearance,
  resolveStadesterBubbleSizeBounds,
  resolveStadesterLabelGuaranteedTopNBounds,
  resolveStadesterLabelPadding,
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
import { resolveDefaultStadesterDataset } from '@framework/stadester/stadester_versions.ts'
import { areCssColoursEqual } from '@framework/utils/colour_utils.ts'
import {
  applyLegacyStorageSnapshot,
  buildMapSettingsExportJson,
  downloadMapSettingsJson,
  parseAndSanitiseMapSettingsImport,
} from '@framework/utils/map_settings_io.ts'
import { UfDate } from '@framework/utils/uf_date.ts'
import type { LegendPosition, ParsedUrlState, UrlCameraState } from '@framework/utils/url_state.ts'
import type { PersistedUserSettings } from '@framework/utils/user_settings_storage.ts'
import type { SupportedLocale } from '@localisation'
import type { ParsedDataLayer } from '@server/layer_parser.ts'
import { DEFAULT_PLAYBACK_SCHEDULER_CONFIG, type PlaybackSchedulerConfig } from '@ui/bottombar/playback_scheduler_utils'
import { DEFAULT_CUSTOM_SPEED_INCREMENT } from '@ui/bottombar/timeline_speed_utils'
import type { CustomSpeedIncrement, PlaybackSpeedMode } from '@ui/bottombar/timeline_bar'
import { syncSourcesCollapsedFromStorage } from '@ui/components/sources_section'
import { syncPolitySectionCollapsedFromStorage } from '@ui/map/historical_border_details_panel'
import type { RsnaConfig } from '@ui/map/use_rsna_layer'
import { buildInitialMapModes } from './use_app_settings_persistence'
import { extractSelectedCountryKeys, type ShareLinksBundle } from './use_app_url_sync'

export interface MapSettingsImportOutcome {
  error?: string
  ok: boolean
}

export interface UseAppSettingsIoOptions {
  active_layer_id_ref: React.MutableRefObject<string | null>
  all_cameras_ref: React.MutableRefObject<Partial<Record<ProjectionType, UrlCameraState>>>
  analytics_open: boolean
  apply_camera_state: (
    arg0_proj: ProjectionType,
    arg1_cam: Partial<UrlCameraState>,
    arg2_options?: { updateActiveRef?: boolean }
  ) => void
  apply_document_theme: (arg0_light: boolean) => void
  basemap_ref: React.MutableRefObject<string>
  build_overlay_graph_config: (arg0_override?: ParsedUrlState['overlayGraph']) => OverlayGraphConfig
  camera_state_ref: React.MutableRefObject<UrlCameraState>
  clear_manual_rasters: () => void
  commit_imported_url_path: (arg0_semantic_path: string, arg1_hash_override?: string) => ShareLinksBundle
  default_app_role: UserRole
  default_border_dataset: string
  default_borders_enabled: boolean
  default_data_layers: string[]
  default_stadester_enabled: boolean
  drawn_polygon_feature: CountryFeature | null
  enabled_raster_ids_ref: React.MutableRefObject<string[]>
  excluded_category_ids_ref: React.MutableRefObject<number[]>
  get_current_share_links: () => ShareLinksBundle
  get_persisted_settings_snapshot: () => PersistedUserSettings
  handle_cancel_draw: () => void
  handle_clear_countries: () => void
  handle_toggle_countries_mode: (arg0_enabled: boolean) => void
  info_panel_open: boolean
  is_locked_to_now: boolean
  is_mobile: boolean
  is_scheduler_open: boolean
  isolated_category_ids_ref: React.MutableRefObject<number[]>
  layers: Record<string, ParsedDataLayer>
  legend_opacity: number
  legend_subtitle: string
  legend_title: string
  locale: SupportedLocale
  max_concurrent_rasters_ref?: React.MutableRefObject<number | null>
  on_concurrent_raster_limit_exceeded?: (arg0_limit: number) => void
  pending_initial_layer_opts_ref: React.MutableRefObject<{
    excludedCategoryIds?: number[]
    isolatedCategoryIds?: number[]
    landSurfaceMode?: 'raster' | 'vector'
    rsna?: ParsedUrlState['rsna']
  } | null>
  prev_layer_opts_id_ref: React.MutableRefObject<string | null>
  queue_visualisation_overrides: (
    arg0_layer_id: string | null,
    arg1_selectors: Record<string, string | string[]>,
    arg2_overrides: {
      colorPalette?: ColorPalette
      invertPalette?: boolean
      legendSubtitle?: string
      legendTitle?: string
      logSigma?: number
      scaleType?: ScaleType
    }
  ) => void
  raster_states_ref: React.MutableRefObject<Record<string, RasterLayerVisualState>>
  reset_locale: () => void
  rsna_config: RsnaConfig
  selected_city_key: string | null
  selected_countries: CountryFeature[]
  set_absolute_breaks: React.Dispatch<React.SetStateAction<string>>
  set_active_layer_id: React.Dispatch<React.SetStateAction<string | null>>
  set_active_variable_selectors: React.Dispatch<React.SetStateAction<Record<string, string | string[]>>>
  set_analytics_open: React.Dispatch<React.SetStateAction<boolean>>
  set_app_mode: React.Dispatch<React.SetStateAction<AppMode>>
  set_basemap: React.Dispatch<React.SetStateAction<string>>
  set_binning_config: React.Dispatch<React.SetStateAction<BinningConfig>>
  set_bounds_mode: React.Dispatch<React.SetStateAction<BoundsMode>>
  set_circle_overlay_config: React.Dispatch<React.SetStateAction<CircleOverlayConfig>>
  set_clip_max: React.Dispatch<React.SetStateAction<boolean>>
  set_color_palette: React.Dispatch<React.SetStateAction<ColorPalette>>
  set_colourbar_width: React.Dispatch<React.SetStateAction<number>>
  set_custom_speed_increment: React.Dispatch<React.SetStateAction<CustomSpeedIncrement>>
  set_custom_vector_visible: React.Dispatch<React.SetStateAction<boolean>>
  set_data_format: React.Dispatch<React.SetStateAction<DataFormat>>
  set_drawn_polygon_feature: React.Dispatch<React.SetStateAction<CountryFeature | null>>
  set_enabled_raster_ids: React.Dispatch<React.SetStateAction<string[]>>
  set_excluded_category_ids: React.Dispatch<React.SetStateAction<number[]>>
  set_heightmap_config: React.Dispatch<React.SetStateAction<HeightmapConfig>>
  set_historical_borders_config: React.Dispatch<React.SetStateAction<HistoricalBordersConfig>>
  set_info_panel_open: React.Dispatch<React.SetStateAction<boolean>>
  set_invert_palette: React.Dispatch<React.SetStateAction<boolean>>
  set_is_locked_to_now: React.Dispatch<React.SetStateAction<boolean>>
  set_is_playing: React.Dispatch<React.SetStateAction<boolean>>
  set_is_scheduler_open: React.Dispatch<React.SetStateAction<boolean>>
  set_is_sidebar_collapsed: React.Dispatch<React.SetStateAction<boolean>>
  set_isolated_category_ids: React.Dispatch<React.SetStateAction<number[]>>
  set_land_opacity_by_layer: React.Dispatch<React.SetStateAction<Record<string, number>>>
  set_land_surface_mode: React.Dispatch<React.SetStateAction<'raster' | 'vector'>>
  set_layer_z_order: React.Dispatch<React.SetStateAction<string[]>>
  set_legend_opacity: React.Dispatch<React.SetStateAction<number>>
  set_legend_position: React.Dispatch<React.SetStateAction<LegendPosition>>
  set_legends_visible: React.Dispatch<React.SetStateAction<boolean>>
  set_legend_subtitle: React.Dispatch<React.SetStateAction<string>>
  set_legend_title: React.Dispatch<React.SetStateAction<string>>
  set_light_mode: React.Dispatch<React.SetStateAction<boolean>>
  set_locale: (arg0_locale: SupportedLocale) => void
  set_log_sigma: React.Dispatch<React.SetStateAction<number>>
  set_manual_upload_tab: React.Dispatch<React.SetStateAction<'raster' | 'vector'>>
  set_map_modes: React.Dispatch<React.SetStateAction<MapModeItem[]>>
  set_mapmodes_collapsed: React.Dispatch<React.SetStateAction<boolean>>
  set_mapmodes_expanded_nodes: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  set_max_val_override: React.Dispatch<React.SetStateAction<string>>
  set_min_val_override: React.Dispatch<React.SetStateAction<string>>
  set_non_land_opacity_by_layer: React.Dispatch<React.SetStateAction<Record<string, number>>>
  set_opacity: React.Dispatch<React.SetStateAction<number>>
  set_open_folders: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  set_overlay_date_config: React.Dispatch<React.SetStateAction<OverlayDateConfig>>
  set_overlay_graph_config: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
  set_pending_selected_country_keys: React.Dispatch<React.SetStateAction<string[] | undefined>>
  set_percentile_list: React.Dispatch<React.SetStateAction<string>>
  set_playback_scheduler: React.Dispatch<React.SetStateAction<PlaybackSchedulerConfig>>
  set_playback_speed: React.Dispatch<React.SetStateAction<number>>
  set_playback_speed_mode: React.Dispatch<React.SetStateAction<PlaybackSpeedMode>>
  set_projection: React.Dispatch<React.SetStateAction<ProjectionType>>
  set_raster_a: React.Dispatch<React.SetStateAction<any>>
  set_raster_b: React.Dispatch<React.SetStateAction<any>>
  set_raster_states: React.Dispatch<React.SetStateAction<Record<string, RasterLayerVisualState>>>
  set_raster_version: React.Dispatch<React.SetStateAction<number>>
  set_rsna_config: React.Dispatch<React.SetStateAction<RsnaConfig>>
  set_scale_type: React.Dispatch<React.SetStateAction<ScaleType>>
  set_selected_city_key: React.Dispatch<React.SetStateAction<string | null>>
  set_selected_city_point: React.Dispatch<React.SetStateAction<any>>
  set_selected_countries: React.Dispatch<React.SetStateAction<CountryFeature[]>>
  set_selected_country_keys_nonce: React.Dispatch<React.SetStateAction<number>>
  set_show_graticule: React.Dispatch<React.SetStateAction<boolean>>
  set_show_tooltips: React.Dispatch<React.SetStateAction<boolean>>
  set_sidebar_width: React.Dispatch<React.SetStateAction<number>>
  set_snap_to_keyframes: React.Dispatch<React.SetStateAction<boolean>>
  set_stadester_config: React.Dispatch<React.SetStateAction<StadesterConfig>>
  set_storage_sync_nonce: React.Dispatch<React.SetStateAction<number>>
  set_sync_month_with_timeline: React.Dispatch<React.SetStateAction<boolean>>
  set_timeline_collapsed: React.Dispatch<React.SetStateAction<boolean>>
  set_timeline_looping: React.Dispatch<React.SetStateAction<boolean>>
  set_timeline_year: React.Dispatch<React.SetStateAction<number>>
  set_ui_visible: React.Dispatch<React.SetStateAction<boolean>>
  set_user_role: React.Dispatch<React.SetStateAction<UserRole>>
  skip_focused_raster_sync_ref: React.MutableRefObject<boolean>
  sync_imported_user_settings: (arg0_settings: PersistedUserSettings | null) => void
  timeline_year: number
  ui_visible: boolean
}

export interface UseAppSettingsIoResult {
  handleExportSettings: () => boolean
  handleImportSettings: (arg0_raw_json: string) => MapSettingsImportOutcome
}


/**
 * Deep-clones a `rasterStates` map so React state updates never alias imported objects.
 *
 * @param {Record<string, RasterLayerVisualState>} arg0_states
 *
 * @returns {Record<string, RasterLayerVisualState>}
 */
function cloneRasterStatesMap (
  arg0_states: Record<string, RasterLayerVisualState>
): Record<string, RasterLayerVisualState> {
  //Convert from parameters
  let states = arg0_states || {}

  //Declare local instance variables
  let keys = Object.keys(states)
  let out: Record<string, RasterLayerVisualState> = {}

  //Function body
  for (let i = 0; i < keys.length; i++) {
    let k = keys[i]
    let st = states[k]
    if (!st)
      continue
    out[k] = {
      ...st,
      excludedCategoryIds: Array.isArray(st.excludedCategoryIds) ? [...st.excludedCategoryIds] : [],
      isolatedCategoryIds: Array.isArray(st.isolatedCategoryIds) ? [...st.isolatedCategoryIds] : [],
      variableSelectors: st.variableSelectors ? { ...st.variableSelectors } : {},
    }
  }

  //Return statement
  return out
}


/**
 * Extracts raw `[lng, lat]` vertex points from a drawn polygon feature (stripping the closing ring duplicate).
 *
 * @param {CountryFeature | null} arg0_feature
 *
 * @returns {[number, number][] | undefined}
 */
function extractDrawnPolygonPoints (arg0_feature: CountryFeature | null): [number, number][] | undefined {
  //Convert from parameters
  let feat = arg0_feature

  //Guard clauses
  if (!feat || !feat.geometry || feat.geometry.type !== 'Polygon')
    return undefined

  //Declare local instance variables
  let ring = Array.isArray((feat.geometry as any).coordinates?.[0])
    ? ((feat.geometry as any).coordinates[0] as [number, number][])
    : []

  //Guard clauses
  if (ring.length < 3)
    return undefined

  //Function body
  let pts = ring.slice()
  let first = pts[0]
  let last = pts[pts.length - 1]
  if (pts.length > 3 && first && last && first[0] === last[0] && first[1] === last[1])
    pts = pts.slice(0, -1)

  //Return statement
  return pts.length >= 3 ? pts : undefined
}


/**
 * Hook returning stable `handleExportSettings` and `handleImportSettings` callbacks that capture
 * and restore the entire Confoederatio Dataview application state losslessly.
 *
 * @param {UseAppSettingsIoOptions} arg0_options
 *
 * @returns {UseAppSettingsIoResult}
 */
export function useAppSettingsIo (arg0_options: UseAppSettingsIoOptions): UseAppSettingsIoResult {
  //Convert from parameters
  let opts_ref = useRef(arg0_options)

  //Function body
  useLayoutEffect(() => {
    opts_ref.current = arg0_options
  })
  let handle_export_settings = useCallback((): boolean => {
    let cur = opts_ref.current
    try {
      let user_settings = cur.get_persisted_settings_snapshot()
      let share_links = cur.get_current_share_links()
      let non_drawn_countries = cur.selected_countries.filter((arg0_f) => !arg0_f.properties?.is_drawn)
      let selected_country_keys = extractSelectedCountryKeys(non_drawn_countries)
      let drawn_pts = extractDrawnPolygonPoints(cur.drawn_polygon_feature)

      let json_str = buildMapSettingsExportJson({
        camera: cur.camera_state_ref.current,
        isNow: cur.is_locked_to_now,
        runtimeState: {
          analyticsOpen: cur.analytics_open,
          camerasByProjection: cur.all_cameras_ref.current,
          ...(drawn_pts ? { drawnPolygonPoints: drawn_pts } : {}),
          infoPanelOpen: cur.info_panel_open,
          isSchedulerOpen: cur.is_scheduler_open,
          legendOpacity: cur.legend_opacity,
          legendSubtitle: cur.legend_subtitle,
          legendTitle: cur.legend_title,
          locale: cur.locale,
          ...(cur.rsna_config.pinnedTerritoryIds && cur.rsna_config.pinnedTerritoryIds.length > 0
            ? { rsnaPinnedTerritoryIds: [...cur.rsna_config.pinnedTerritoryIds] }
            : {}),
          ...(cur.rsna_config.selectedTerritoryId
            ? { rsnaSelectedTerritoryId: cur.rsna_config.selectedTerritoryId }
            : {}),
          ...(cur.selected_city_key ? { selectedCityKey: cur.selected_city_key } : {}),
        },
        selectedCountryKeys: selected_country_keys,
        shareLinks: {
          hash: share_links.hash,
          hashPath: share_links.hashPath,
          semanticPath: share_links.semanticPath,
        },
        timelineYear: cur.timeline_year,
        uiVisible: cur.ui_visible,
        userSettings: user_settings,
      })

      return downloadMapSettingsJson(json_str)
    } catch (arg0_err) {
      console.error('[MapSettingsIO] Failed to export map settings:', arg0_err)
      return false
    }
  }, [])

  let handle_import_settings = useCallback((arg0_raw_json: string): MapSettingsImportOutcome => {
    let cur = opts_ref.current
    let parsed_res = parseAndSanitiseMapSettingsImport(arg0_raw_json)
    if (parsed_res.error || !parsed_res.data)
      return { error: parsed_res.error || 'Invalid map settings file.', ok: false }

    let imported = parsed_res.data
    let pu = imported.parsedUrlState
    let rt = imported.runtimeState
    let us = imported.userSettings

    //1. Stop active playback and clear transient upload/draw/selection artefacts
    cur.set_is_playing(false)
    cur.clear_manual_rasters()
    cur.handle_cancel_draw()
    cur.handle_clear_countries()

    //2. Display settings & theme
    let default_basemap = MAP_CONFIG.basemapLayers[0]?.id || 'dark'
    let next_basemap = us?.display?.basemap ?? pu.display?.basemap ?? default_basemap
    let next_projection: ProjectionType = us?.display?.projection ?? pu.projection ?? 'Mercator'
    let next_legend_pos: LegendPosition = us?.display?.legendPosition ?? pu.display?.legendPosition ?? 'top-left'
    let next_legends_visible = us?.display?.legendsVisible ?? pu.display?.legendsVisible ?? true
    let next_light_mode = us?.display?.lightMode ?? pu.display?.lightMode ?? false
    let next_show_graticule = us?.display?.showGraticule ?? pu.display?.showGraticule ?? true
    let next_show_tooltips = us?.display?.showTooltips ?? pu.display?.showTooltips ?? true
    let next_ui_visible = pu.display?.uiVisible !== undefined ? pu.display.uiVisible : true

    cur.basemap_ref.current = next_basemap
    cur.set_basemap(next_basemap)
    cur.set_projection(next_projection)
    cur.set_legend_position(next_legend_pos)
    cur.set_legends_visible(next_legends_visible)
    cur.apply_document_theme(next_light_mode)
    cur.set_light_mode(next_light_mode)
    cur.set_show_graticule(next_show_graticule)
    cur.set_show_tooltips(next_show_tooltips)
    cur.set_ui_visible(next_ui_visible)

    //3. All-projection & active-projection cameras
    //Non-active projections restore silently from `camerasByProjection` without clobbering `camera_state_ref`;
    //active projection merges full-precision `urlState.camera` > `camerasByProjection[next_projection]` > `semanticPath`.
    if (rt.camerasByProjection) {
      let proj_names: ProjectionType[] = ['EqualEarth', 'Equirectangular', 'Globe', 'Mercator']
      for (let i = 0; i < proj_names.length; i++) {
        let p_name = proj_names[i]
        let p_cam = rt.camerasByProjection[p_name]
        if (p_cam && p_name !== next_projection)
          cur.apply_camera_state(p_name, p_cam, { updateActiveRef: false })
      }
    }

    let explicit_cam = imported.explicitUrlCamera
    let rt_active_cam = rt.camerasByProjection?.[next_projection]
    let sem_cam = imported.semanticUrlCamera
    let has_active_cam = Boolean(
      (explicit_cam && Object.keys(explicit_cam).length > 0) ||
      rt_active_cam ||
      (sem_cam && Object.keys(sem_cam).length > 0)
    )
    if (has_active_cam) {
      let resolved_active_cam: Partial<UrlCameraState> = {
        bearing: explicit_cam?.bearing ?? rt_active_cam?.bearing ?? sem_cam?.bearing ?? 0,
        lat: explicit_cam?.lat ?? rt_active_cam?.lat ?? sem_cam?.lat,
        lng: explicit_cam?.lng ?? rt_active_cam?.lng ?? sem_cam?.lng,
        pitch: explicit_cam?.pitch ?? rt_active_cam?.pitch ?? sem_cam?.pitch ?? 0,
        zoom: explicit_cam?.zoom ?? rt_active_cam?.zoom ?? sem_cam?.zoom,
      }
      cur.apply_camera_state(next_projection, resolved_active_cam, { updateActiveRef: true })
    }

    //4. Temporal position & Now lock
    if (imported.hasUrlState) {
      let next_is_now = Boolean(pu.isNow)
      let next_year = next_is_now
        ? UfDate.getCurrentGmtFractionalYear()
        : (pu.timelineYear !== undefined ? pu.timelineYear : 1950)
      cur.set_is_locked_to_now(next_is_now)
      cur.set_timeline_year(next_year)
    }

    //5. Active layer, selectors, multi-raster stack, z-order, filters, RSNA
    let layer_keys = Object.keys(cur.layers)
    let configured_default_raster = cur.default_data_layers.find((arg0_k) =>
      layer_keys.includes(arg0_k) && !arg0_k.includes('border') && !arg0_k.includes('stadester') && !isAtlasOverlaysLayerId(arg0_k)
    )
    let default_layer_id = cur.layers.default_basemap
      ? 'default_basemap'
      : (configured_default_raster || (cur.layers.GDP_nominal_pc ? 'GDP_nominal_pc' : (layer_keys[0] || 'default_basemap')))

    let next_active_layer_id = (us?.activeLayerId !== undefined)
      ? us.activeLayerId
      : (pu.activeLayerId ?? default_layer_id)
    let next_selectors: Record<string, string | string[]> = us?.activeVariableSelectors
      ? { ...us.activeVariableSelectors }
      : (pu.activeVariableSelectors ? { ...pu.activeVariableSelectors } : { gender: ['t'], profession: ['agriculture'] })
    let next_sync_month = us?.syncMonthWithTimeline ?? pu.syncMonthWithTimeline ?? true
    let next_land_surface_mode: 'raster' | 'vector' = us?.landSurfaceMode ?? pu.landSurfaceMode ?? 'raster'
    let next_isolated = us?.isolatedCategoryIds
      ? [...us.isolatedCategoryIds]
      : (pu.isolatedCategoryIds ? [...pu.isolatedCategoryIds] : [])
    let next_excluded = us?.excludedCategoryIds
      ? [...us.excludedCategoryIds]
      : (pu.excludedCategoryIds ? [...pu.excludedCategoryIds] : [])
    let next_rsna_src = us?.rsna ?? pu.rsna
    let next_rsna: RsnaConfig = {
      bucket: next_rsna_src?.bucket || 'J_NATIONAL_ACCOUNTS',
      granularity: next_rsna_src?.granularity || 'active',
      indicator: next_rsna_src?.indicator || 'gdp_fy2000',
      pinnedTerritoryIds: rt.rsnaPinnedTerritoryIds ? [...rt.rsnaPinnedTerritoryIds] : [],
      selectedTerritoryId: rt.rsnaSelectedTerritoryId ?? null,
      source: next_rsna_src?.source || 'harmonised',
      windowYears: next_rsna_src?.windowYears || 5,
    }

    let next_raster_states = us?.rasterStates ? cloneRasterStatesMap(us.rasterStates) : {}
    let next_enabled_rasters: string[] = []
    if (Array.isArray(us?.enabledRasterIds)) {
      next_enabled_rasters = [...us.enabledRasterIds]
    } else if (
      next_active_layer_id &&
      next_active_layer_id !== 'default_basemap' &&
      next_active_layer_id !== 'basemap_only' &&
      !String(cur.layers[next_active_layer_id]?.type || '').startsWith('vector.')
    ) {
      next_enabled_rasters = [next_active_layer_id]
    }
    let max_raster_cap = cur.max_concurrent_rasters_ref ? cur.max_concurrent_rasters_ref.current : null
    if (max_raster_cap !== null && next_enabled_rasters.length > max_raster_cap) {
      if (max_raster_cap <= 0) {
        next_enabled_rasters = []
        if (
          next_active_layer_id &&
          next_active_layer_id !== 'default_basemap' &&
          next_active_layer_id !== 'basemap_only' &&
          !String(cur.layers[next_active_layer_id]?.type || '').startsWith('vector.')
        ) {
          next_active_layer_id = 'default_basemap'
        }
      } else {
        let kept_rasters = next_enabled_rasters.slice(0, max_raster_cap)
        if (next_active_layer_id && next_enabled_rasters.includes(next_active_layer_id) && !kept_rasters.includes(next_active_layer_id))
          kept_rasters[kept_rasters.length - 1] = next_active_layer_id
        next_enabled_rasters = kept_rasters
      }
      if (cur.on_concurrent_raster_limit_exceeded)
        cur.on_concurrent_raster_limit_exceeded(max_raster_cap)
    }
    let next_layer_z_order = Array.isArray(us?.layerZOrder) ? [...us.layerZOrder] : []
    let next_land_opacity = us?.landOpacityByLayer ? { ...us.landOpacityByLayer } : {}
    let next_non_land_opacity = us?.nonLandOpacityByLayer ? { ...us.nonLandOpacityByLayer } : {}

    let active_rs = (next_active_layer_id && next_raster_states[next_active_layer_id])
      ? next_raster_states[next_active_layer_id]
      : undefined
    let vis = us?.visualisation ?? pu.visualisation

    let next_opacity = vis?.opacity ?? active_rs?.opacity ?? 0.85
    let next_legend_opacity = rt.legendOpacity ?? active_rs?.legendOpacity ?? 1.0
    let next_color_palette: ColorPalette = vis?.colorPalette ?? active_rs?.colorPalette ?? 'Plasma'
    let next_invert_palette = vis?.invertPalette ?? active_rs?.invertPalette ?? false
    let next_clip_max = vis?.clipMax ?? active_rs?.clipMax ?? false
    let next_scale_type: ScaleType = vis?.scaleType ?? active_rs?.scaleType ?? 'pseudo-log'
    let next_log_sigma = vis?.logSigma ?? active_rs?.logSigma ?? 1.0
    let next_bounds_mode: BoundsMode = vis?.boundsMode ?? active_rs?.boundsMode ?? 'Manual'
    let next_min_override = vis?.minValOverride ?? active_rs?.minValOverride ?? ''
    let next_max_override = vis?.maxValOverride ?? active_rs?.maxValOverride ?? ''
    let next_percentile_list = vis?.percentileList ?? active_rs?.percentileList ?? (MAP_CONFIG.defaultPercentileBreaks || '0, 1, 5, 25, 50, 75, 95, 99, 100')
    let next_absolute_breaks = vis?.absoluteBreaks ?? active_rs?.absoluteBreaks ?? '0, 10, 50, 100, 500, 1000'
    let next_snap_to_keyframes = vis?.snapToKeyframes ?? false
    let next_legend_title = rt.legendTitle ?? active_rs?.legendTitle
    let next_legend_subtitle = rt.legendSubtitle ?? active_rs?.legendSubtitle

    //Guard refs against transition-render auto-reset / legend clobbering
    cur.skip_focused_raster_sync_ref.current = true
    cur.active_layer_id_ref.current = next_active_layer_id
    cur.enabled_raster_ids_ref.current = next_enabled_rasters
    cur.raster_states_ref.current = next_raster_states
    cur.isolated_category_ids_ref.current = next_isolated
    cur.excluded_category_ids_ref.current = next_excluded
    cur.pending_initial_layer_opts_ref.current = (cur.prev_layer_opts_id_ref.current !== next_active_layer_id)
      ? {
          excludedCategoryIds: next_excluded,
          isolatedCategoryIds: next_isolated,
          landSurfaceMode: next_land_surface_mode,
          rsna: next_rsna_src,
        }
      : null

    cur.queue_visualisation_overrides(next_active_layer_id, next_selectors, {
      colorPalette: next_color_palette,
      invertPalette: next_invert_palette,
      ...(next_legend_subtitle !== undefined ? { legendSubtitle: next_legend_subtitle } : {}),
      ...(next_legend_title !== undefined ? { legendTitle: next_legend_title } : {}),
      logSigma: next_log_sigma,
      scaleType: next_scale_type,
    })

    if (!next_active_layer_id || next_active_layer_id === 'default_basemap' || next_active_layer_id === 'basemap_only') {
      cur.set_raster_a(null)
      cur.set_raster_b(null)
    }

    cur.set_active_layer_id(next_active_layer_id)
    cur.set_active_variable_selectors(next_selectors)
    cur.set_sync_month_with_timeline(next_sync_month)
    cur.set_land_surface_mode(next_land_surface_mode)
    cur.set_isolated_category_ids(next_isolated)
    cur.set_excluded_category_ids(next_excluded)
    cur.set_rsna_config(next_rsna)
    cur.set_enabled_raster_ids(next_enabled_rasters)
    cur.set_layer_z_order(next_layer_z_order)
    cur.set_raster_states(next_raster_states)
    cur.set_land_opacity_by_layer(next_land_opacity)
    cur.set_non_land_opacity_by_layer(next_non_land_opacity)

    cur.set_opacity(next_opacity)
    cur.set_legend_opacity(next_legend_opacity)
    cur.set_color_palette(next_color_palette)
    cur.set_invert_palette(next_invert_palette)
    cur.set_clip_max(next_clip_max)
    cur.set_scale_type(next_scale_type)
    cur.set_log_sigma(next_log_sigma)
    cur.set_bounds_mode(next_bounds_mode)
    cur.set_min_val_override(next_min_override)
    cur.set_max_val_override(next_max_override)
    cur.set_percentile_list(next_percentile_list)
    cur.set_absolute_breaks(next_absolute_breaks)
    cur.set_snap_to_keyframes(next_snap_to_keyframes)
    if (next_legend_title !== undefined)
      cur.set_legend_title(next_legend_title)
    else if (!next_active_layer_id || next_active_layer_id === 'default_basemap')
      cur.set_legend_title('Value')
    if (next_legend_subtitle !== undefined)
      cur.set_legend_subtitle(next_legend_subtitle)
    else if (!next_active_layer_id || next_active_layer_id === 'default_basemap')
      cur.set_legend_subtitle('')

    //6. Resolution & binning
    let bn = us?.binning ?? pu.binning
    cur.set_binning_config({
      enabled: Boolean(bn?.enabled),
      height: bn?.height ?? 360,
      method: bn?.method ?? 'average',
      width: bn?.width ?? 720,
    })

    //7. Historical borders
    let b = us?.borders ?? pu.borders
    let next_border_ds = normaliseBorderDatasetId(b?.dataset, cur.default_border_dataset)
    let border_layer = (next_border_ds === 'dejure_borders')
      ? (cur.layers.dejure_borders || cur.layers.simplified_borders || ATLAS_CONFIG?.dejure_borders || ATLAS_CONFIG?.simplified_borders)
      : (next_border_ds.includes('adm') || next_border_ds === 'subadmin_borders')
        ? (cur.layers.subadmin_borders || ATLAS_CONFIG?.subadmin_borders)
        : (cur.layers.defacto_borders || cur.layers.detailed_borders || ATLAS_CONFIG?.defacto_borders || ATLAS_CONFIG?.detailed_borders)
    let resolved_border_appearance = resolveHistoricalBordersAppearance(border_layer, DEFAULT_HISTORICAL_BORDERS_CONFIG)
    let basemap_default_stroke = getDefaultBorderColourForBasemap(next_basemap, resolved_border_appearance.strokeColor)
    let has_explicit_stroke = Boolean(typeof b?.strokeColor === 'string' && b.strokeColor.trim().length > 0)
    let has_custom_stroke = Boolean(b?.hasCustomStrokeColor) ||
      Boolean(has_explicit_stroke && !areCssColoursEqual(b!.strokeColor, basemap_default_stroke))
    let next_stroke_color = has_explicit_stroke ? b!.strokeColor! : basemap_default_stroke
    let next_borders_enabled = b?.enabled !== undefined ? Boolean(b.enabled) : cur.default_borders_enabled

    cur.set_historical_borders_config({
      ...DEFAULT_HISTORICAL_BORDERS_CONFIG,
      ...resolved_border_appearance,
      borderStrokesAboveSettlements: b?.borderStrokesAboveSettlements !== undefined
        ? Boolean(b.borderStrokesAboveSettlements)
        : (DEFAULT_HISTORICAL_BORDERS_CONFIG.borderStrokesAboveSettlements !== false),
      dataset: next_border_ds,
      display_options: border_layer?.display_options,
      enabled: next_borders_enabled,
      fillOpacity: b?.fillOpacity ?? resolved_border_appearance.fillOpacity,
      hasCustomStrokeColor: has_custom_stroke,
      lineStyle: b?.lineStyle ?? DEFAULT_HISTORICAL_BORDERS_CONFIG.lineStyle,
      overlaysEnabled: b?.overlaysEnabled !== undefined
        ? Boolean(b.overlaysEnabled)
        : (DEFAULT_HISTORICAL_BORDERS_CONFIG.overlaysEnabled !== false),
      prefixedNationalLabels: Boolean(b?.prefixedNationalLabels),
      showNationalLabels: Boolean(b?.showNationalLabels),
      showNativeNames: Boolean(b?.showNativeNames),
      strokeColor: next_stroke_color,
      strokeWidth: b?.strokeWidth ?? resolved_border_appearance.strokeWidth,
      unifiedTiers: b?.unifiedTiers ? { ...b.unifiedTiers } : DEFAULT_HISTORICAL_BORDERS_CONFIG.unifiedTiers,
    })

    //8. Stadestér cities overlay
    let st = us?.stadester ?? pu.stadester
    let stadester_layer = cur.layers.stadester || STADESTER_CONFIG?.stadester
    let stad_opts = stadester_layer?.display_options || {}
    let stad_bubble_bounds = resolveStadesterBubbleSizeBounds(stadester_layer)
    let raw_import_bs = st?.bubbleSize ?? stad_opts.bubble_size ?? stad_opts.bubbleSize ?? 0.4
    let stad_top_n_bounds = resolveStadesterLabelGuaranteedTopNBounds(stadester_layer || STADESTER_CONFIG?.stadester)
    let raw_import_top_n = st?.labelGuaranteedTopN ?? stad_top_n_bounds.defaultCount
    let clamped_import_top_n = Math.min(stad_top_n_bounds.max, Math.max(stad_top_n_bounds.min, Math.round(raw_import_top_n)))
    cur.set_stadester_config({
      bubbleSize: Math.min(stad_bubble_bounds.max, Math.max(stad_bubble_bounds.min, raw_import_bs)),
      capitalColorMode: st?.capitalColorMode ?? stad_opts.capital_color_mode ?? stad_opts.capitalColorMode ?? 'state',
      capitalConstantColor: st?.capitalConstantColor ?? stad_opts.capital_constant_color ?? stad_opts.capitalConstantColor ?? '#FFDC00',
      colorMode: st?.colorMode ?? stad_opts.color_mode ?? stad_opts.colorMode ?? 'growth',
      dataset: st?.dataset || resolveDefaultStadesterDataset(stadester_layer),
      display_options: stad_opts,
      enabled: st?.enabled !== undefined ? Boolean(st.enabled) : cur.default_stadester_enabled,
      excludedRegions: Array.isArray(st?.excludedRegions) ? [...st.excludedRegions] : [],
      filled: st?.filled ?? stad_opts.filled ?? true,
      growthPalette: st?.growthPalette ?? stad_opts.growth_palette ?? stad_opts.growthPalette ?? 'Rainbow',
      halo: st?.halo ?? stad_opts.halo ?? false,
      heuristicCulling: st?.heuristicCulling !== undefined
        ? Boolean(st.heuristicCulling)
        : (cur.is_mobile
          ? (stad_opts.mobile_heuristic_culling ?? stad_opts.mobileHeuristicCulling ?? stad_opts.heuristic_culling ?? stad_opts.heuristicCulling ?? true)
          : (stad_opts.heuristic_culling ?? stad_opts.heuristicCulling ?? true)),
      labelBackgroundColor: st?.labelBackgroundColor ?? stad_opts.label_background_color ?? stad_opts.labelBackgroundColor ?? '#000000',
      labelCollision: st?.labelCollision ?? stad_opts.label_collision ?? stad_opts.labelCollision ?? true,
      labelFontSize: st?.labelFontSize ?? stad_opts.label_font_size ?? stad_opts.labelFontSize ?? 1.0,
      labelGuaranteedTopN: clamped_import_top_n,
      labelHalo: st?.labelHalo ?? stad_opts.label_halo ?? stad_opts.labelHalo ?? false,
      labelOpacity: st?.labelOpacity ?? stad_opts.label_opacity ?? stad_opts.labelOpacity ?? 1.0,
      labelPadding: st?.labelPadding ?? resolveStadesterLabelPadding(stadester_layer),
      largeCityContrast: st?.largeCityContrast ?? stad_opts.large_city_contrast ?? stad_opts.largeCityContrast,
      maxCities: st?.maxCities ?? stad_opts.max_cities ?? stad_opts.maxCities ?? 4000,
      minPop: st?.minPop ?? stad_opts.min_pop ?? stad_opts.minPop ?? 1000,
      opacity: st?.opacity ?? stad_opts.opacity ?? 0.7,
      populationPalette: st?.populationPalette ?? stad_opts.population_palette ?? stad_opts.populationPalette ?? 'Plasma',
      regionPalette: st?.regionPalette ?? stad_opts.region_palette ?? stad_opts.regionPalette ?? 'Default',
      selectedRegions: Array.isArray(st?.selectedRegions) ? [...st.selectedRegions] : [],
      showCapitalUnderlines: st?.showCapitalUnderlines ?? stad_opts.show_capital_underlines ?? stad_opts.showCapitalUnderlines ?? false,
      showCapitals: st?.showCapitals ?? stad_opts.show_capitals ?? stad_opts.showCapitals ?? true,
      showLabels: st?.showLabels ?? stad_opts.show_labels ?? stad_opts.showLabels ?? true,
    })

    //9. Analytical overlays (heightmap, circle overlay, countries, drawn polygon, overlay graph, map modes)
    let hm = us?.heightmap ?? pu.heightmap
    let next_heightmap: HeightmapConfig = {
      blendWeight: hm?.blendWeight ?? 0.5,
      elevationScale: hm?.elevationScale ?? 800000,
      enabled: Boolean(hm?.enabled),
      heightScaleMode: hm?.heightScaleMode ?? 'linear',
      opacity: hm?.opacity ?? 0.9,
      opacityByPercentile: Boolean(hm?.opacityByPercentile),
      opacityByPercentileStrength: hm?.opacityByPercentileStrength ?? 1.0,
      resolutionArcmin: hm?.resolutionArcmin ?? 60,
    }
    cur.set_heightmap_config(next_heightmap)

    let co = us?.circleOverlay ?? pu.circleOverlay
    let next_circle: CircleOverlayConfig = {
      baseRadius: co?.baseRadius ?? 1.0,
      enabled: Boolean(co?.enabled),
      haloWidth: co?.haloWidth ?? 1,
      percentileCutoff: co?.percentileCutoff ?? 99,
      strokeWidth: co?.strokeWidth ?? 2,
    }
    cur.set_circle_overlay_config(next_circle)

    let next_countries_mode = us?.countriesMode ?? pu.countriesMode ?? false
    cur.handle_toggle_countries_mode(next_countries_mode)

    let next_country_keys = (next_countries_mode && Array.isArray(pu.selectedCountryKeys))
      ? [...pu.selectedCountryKeys]
      : []
    cur.set_pending_selected_country_keys(next_country_keys)
    cur.set_selected_country_keys_nonce((arg0_n) => arg0_n + 1)

    if (Array.isArray(rt.drawnPolygonPoints) && rt.drawnPolygonPoints.length >= 3) {
      let drawn_feat = createDrawnPolygonFeature(rt.drawnPolygonPoints)
      cur.set_drawn_polygon_feature(drawn_feat)
      if (next_country_keys.length === 0)
        cur.set_selected_countries([drawn_feat])
    } else {
      cur.set_drawn_polygon_feature(null)
    }

    let og = us?.overlayGraph ?? pu.overlayGraph
    let next_overlay_graph = cur.build_overlay_graph_config(og)
    cur.set_overlay_graph_config(next_overlay_graph)

    let effective_modes_state: ParsedUrlState = {
      borders: { enabled: next_borders_enabled },
      circleOverlay: { enabled: next_circle.enabled },
      countriesMode: next_countries_mode,
      hasAnyState: true,
      heightmap: { enabled: next_heightmap.enabled },
      isDynamicUrl: false,
      isHeadlessExport: false,
      isOgCapture: false,
      overlayGraph: { enabled: next_overlay_graph.enabled },
    }
    cur.set_map_modes(buildInitialMapModes(effective_modes_state, us?.mapModes, cur.default_borders_enabled, false))

    //10. Timeline controls & playback scheduler & overlay date
    let tl = us?.timeline
    cur.set_custom_speed_increment(tl?.customSpeedIncrement ? { ...tl.customSpeedIncrement } : DEFAULT_CUSTOM_SPEED_INCREMENT)
    cur.set_playback_scheduler(tl?.playbackScheduler
      ? {
          enabled: Boolean(tl.playbackScheduler.enabled),
          items: tl.playbackScheduler.items.map((arg0_it) => ({
            delaySeconds: arg0_it.delaySeconds,
            endDate: { ...arg0_it.endDate },
            id: arg0_it.id,
            showCountdown: arg0_it.showCountdown,
            speed: { ...arg0_it.speed },
            startDate: { ...arg0_it.startDate },
            type: arg0_it.type || 'interval',
          })),
        }
      : DEFAULT_PLAYBACK_SCHEDULER_CONFIG)
    cur.set_playback_speed(tl?.playbackSpeed ?? 1)
    cur.set_playback_speed_mode(tl?.playbackSpeedMode === 'custom' ? 'custom' : 'preset')
    cur.set_timeline_looping(Boolean(tl?.isLooping))
    cur.set_timeline_collapsed(Boolean(tl?.isCollapsed))
    cur.set_overlay_date_config({
      ...DEFAULT_OVERLAY_DATE_CONFIG,
      ...(tl?.overlayDate || {}),
      position: tl?.overlayDate?.position ? { ...tl.overlayDate.position } : null,
    })

    //11. Manual upload & layout
    let mu = us?.manualUpload
    cur.set_manual_upload_tab(mu?.activeTab === 'vector' ? 'vector' : 'raster')
    cur.set_app_mode(mu?.appMode || 'Single Image')
    cur.set_data_format(mu?.dataFormat === 'int32' ? 'int32' : 'float32')
    cur.set_custom_vector_visible(mu?.customVectorVisible ?? true)

    let lay = us?.layout
    cur.set_sidebar_width(lay?.sidebarWidth ?? 336)
    cur.set_colourbar_width(lay?.colourbarWidth ?? 336)
    cur.set_is_sidebar_collapsed(Boolean(lay?.isSidebarCollapsed))
    cur.set_open_folders({
      binning: false,
      description: true,
      manual: false,
      visual: false,
      ...(lay?.openFolders || {}),
    })
    cur.set_mapmodes_collapsed(Boolean(lay?.mapmodesCollapsed))
    cur.set_mapmodes_expanded_nodes({
      overlays: true,
      ...(lay?.mapmodesExpandedNodes || {}),
    })
    if (!isPublicBuild()) {
      let next_role: UserRole = (lay?.userRole && isRoleAllowed(lay.userRole))
        ? lay.userRole
        : (isRoleAllowed(cur.default_app_role) ? cur.default_app_role : 'default')
      cur.set_user_role(next_role)
    }

    //12. Runtime UI panels & selected city
    cur.set_analytics_open(Boolean(rt.analyticsOpen))
    cur.set_info_panel_open(Boolean(rt.infoPanelOpen))
    cur.set_is_scheduler_open(Boolean(rt.isSchedulerOpen))
    cur.set_selected_city_point(null)
    cur.set_selected_city_key(rt.selectedCityKey ?? null)

    //13. Legacy localStorage keys, locale, and live drawer/tray dimensions
    if (imported.legacyKeysPresent || Object.keys(imported.legacyKeys).length > 0)
      applyLegacyStorageSnapshot(imported.legacyKeys, imported.legacyKeysPresent)

    let next_locale = rt.locale || (imported.legacyKeys.dataview_locale as SupportedLocale | undefined)
    if (next_locale === 'en-GB' || next_locale === 'fr' || next_locale === 'de')
      cur.set_locale(next_locale)
    else if (imported.legacyKeysPresent)
      cur.reset_locale()

    syncSourcesCollapsedFromStorage()
    syncPolitySectionCollapsedFromStorage()
    cur.set_storage_sync_nonce((arg0_n) => arg0_n + 1)

    //14. Immediately flush localStorage settings & browser URL hash so instant reloads are lossless
    cur.sync_imported_user_settings(us)
    let explicit_camera_diverges = Boolean(
      imported.explicitUrlCamera &&
      imported.semanticUrlCamera &&
      (
        (imported.explicitUrlCamera.lat !== undefined && imported.semanticUrlCamera.lat !== undefined && Math.abs(imported.explicitUrlCamera.lat - imported.semanticUrlCamera.lat) > 0.01) ||
        (imported.explicitUrlCamera.lng !== undefined && imported.semanticUrlCamera.lng !== undefined && Math.abs(imported.explicitUrlCamera.lng - imported.semanticUrlCamera.lng) > 0.01) ||
        (imported.explicitUrlCamera.zoom !== undefined && imported.semanticUrlCamera.zoom !== undefined && Math.abs(imported.explicitUrlCamera.zoom - imported.semanticUrlCamera.zoom) > 0.05) ||
        (imported.explicitUrlCamera.pitch !== undefined && Math.abs(imported.explicitUrlCamera.pitch - (imported.semanticUrlCamera.pitch ?? 0)) > 0.6) ||
        (imported.explicitUrlCamera.bearing !== undefined && Math.abs(imported.explicitUrlCamera.bearing - (imported.semanticUrlCamera.bearing ?? 0)) > 0.6)
      )
    )
    if (imported.semanticPath && !explicit_camera_diverges)
      cur.commit_imported_url_path(imported.semanticPath, imported.urlHash)

    cur.set_raster_version((arg0_v) => arg0_v + 1)

    return { ok: true }
  }, [])

  //Return statement
  return {
    handleExportSettings: handle_export_settings,
    handleImportSettings: handle_import_settings,
  }
}
