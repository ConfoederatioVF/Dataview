/**
 * Client-side URL synchronisation, history hydration, and share-link hook for root App.
 *
 * Keeps the browser URL bar synchronised in Google Maps format (`/@lat,lng,zoomz?...`)
 * with active camera, date (or `now`), projection, mapmodes, and display settings,
 * while pre-warming the server OG screenshot cache when users copy a shareable link.
 *
 * @module core/ui/use_app_url_sync
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { MAP_CONFIG, STADESTER_CONFIG, getDefaultBorderColourForBasemap } from '@common'
import {
  DEFAULT_HISTORICAL_BORDERS_CONFIG,
  normaliseBorderDatasetId,
  resolveBorderLayerFromDataset,
  resolveHistoricalBordersAppearance,
  type BinningConfig,
  type BoundsMode,
  type CircleOverlayConfig,
  type ColorPalette,
  type HeightmapConfig,
  type HistoricalBordersConfig,
  type MapModeItem,
  type ProjectionType,
  type ScaleType,
  type StadesterConfig,
} from '@framework/geopng/types.ts'
import type { CountryFeature } from '@framework/geopng/polygon_binning.ts'
import { mapColourschemeToPalette, sortVariableSelectorOptionKeys } from '@framework/raster/legend_utils.ts'
import { UfDate } from '@framework/utils/uf_date.ts'
import {
  buildShareUrl,
  isDateLockedToNow,
  parseUrlState,
  type LegendPosition,
  type ParsedUrlState,
  type ShareUrlDefaultsContext,
  type ShareUrlSnapshot,
  type UrlCameraState,
} from '@framework/utils/url_state.ts'
import type { ParsedDataLayer } from '@server/layer_parser.ts'
import type { RsnaConfig } from '@ui/map/use_rsna_layer'

export interface UseAppUrlSyncOptions {
  absolute_breaks: string
  active_layer: ParsedDataLayer | null
  active_layer_id: string | null
  active_variable_selectors: Record<string, string | string[]>
  basemap: string
  binning_config: BinningConfig
  bounds_mode: BoundsMode
  camera_state_ref: React.MutableRefObject<UrlCameraState>
  circle_overlay_config: CircleOverlayConfig
  clip_max: boolean
  color_palette: ColorPalette
  countries_mode: boolean
  excluded_category_ids: number[]
  heightmap_config: HeightmapConfig
  historical_borders_config: HistoricalBordersConfig
  invert_palette: boolean
  is_headless_export: boolean
  is_layers_hydrated: boolean
  is_locked_to_now: boolean
  is_og_capture: boolean
  is_playing: boolean
  isolated_category_ids: number[]
  land_surface_mode: 'raster' | 'vector'
  layers: Record<string, ParsedDataLayer>
  legend_position: LegendPosition
  light_mode: boolean
  log_sigma: number
  max_val_override: string
  min_val_override: string
  opacity: number
  percentile_list: string
  projection: ProjectionType
  rsna_config: RsnaConfig
  scale_type: ScaleType
  selected_countries: CountryFeature[]
  set_absolute_breaks: React.Dispatch<React.SetStateAction<string>>
  set_active_layer_id: React.Dispatch<React.SetStateAction<string | null>>
  set_active_variable_selectors: React.Dispatch<React.SetStateAction<Record<string, string | string[]>>>
  set_basemap: React.Dispatch<React.SetStateAction<string>>
  set_binning_config: React.Dispatch<React.SetStateAction<BinningConfig>>
  set_bounds_mode: React.Dispatch<React.SetStateAction<BoundsMode>>
  set_circle_overlay_config: React.Dispatch<React.SetStateAction<CircleOverlayConfig>>
  set_clip_max: React.Dispatch<React.SetStateAction<boolean>>
  set_color_palette: React.Dispatch<React.SetStateAction<ColorPalette>>
  set_excluded_category_ids: React.Dispatch<React.SetStateAction<number[]>>
  set_heightmap_config: React.Dispatch<React.SetStateAction<HeightmapConfig>>
  set_historical_borders_config: React.Dispatch<React.SetStateAction<HistoricalBordersConfig>>
  set_invert_palette: React.Dispatch<React.SetStateAction<boolean>>
  set_is_locked_to_now: React.Dispatch<React.SetStateAction<boolean>>
  set_isolated_category_ids: React.Dispatch<React.SetStateAction<number[]>>
  set_land_surface_mode: React.Dispatch<React.SetStateAction<'raster' | 'vector'>>
  set_legend_position: React.Dispatch<React.SetStateAction<LegendPosition>>
  set_light_mode: React.Dispatch<React.SetStateAction<boolean>>
  set_log_sigma: React.Dispatch<React.SetStateAction<number>>
  set_map_modes: React.Dispatch<React.SetStateAction<MapModeItem[]>>
  set_max_val_override: React.Dispatch<React.SetStateAction<string>>
  set_min_val_override: React.Dispatch<React.SetStateAction<string>>
  set_opacity: React.Dispatch<React.SetStateAction<number>>
  set_percentile_list: React.Dispatch<React.SetStateAction<string>>
  set_projection: React.Dispatch<React.SetStateAction<ProjectionType>>
  set_rsna_config: React.Dispatch<React.SetStateAction<RsnaConfig>>
  set_scale_type: React.Dispatch<React.SetStateAction<ScaleType>>
  set_show_graticule: React.Dispatch<React.SetStateAction<boolean>>
  set_show_tooltips: React.Dispatch<React.SetStateAction<boolean>>
  set_snap_to_keyframes: React.Dispatch<React.SetStateAction<boolean>>
  set_stadester_config: React.Dispatch<React.SetStateAction<StadesterConfig>>
  set_sync_month_with_timeline: React.Dispatch<React.SetStateAction<boolean>>
  set_timeline_year: React.Dispatch<React.SetStateAction<number>>
  set_ui_visible: React.Dispatch<React.SetStateAction<boolean>>
  show_graticule: boolean
  show_tooltips: boolean
  snap_to_keyframes: boolean
  stadester_config: StadesterConfig
  sync_month_with_timeline: boolean
  timeline_year: number
  toggle_countries_mode: (arg0_enabled: boolean) => void
  ui_visible: boolean
}

export interface UseAppUrlSyncResult {
  handleCameraCommit: (arg0_camera: UrlCameraState) => void
  handleShareLink: () => Promise<boolean>
  registerCameraSetter: (arg0_fn: ((arg0_proj: ProjectionType, arg1_cam: Partial<UrlCameraState>) => void) | null) => void
  resetUrlToDefault: () => void
  shareCopied: boolean
}


/**
 * Builds defaults context for compact diff-based URL encoding from the active layer, borders, and Stadestér configs.
 *
 * @param {ParsedDataLayer | null} arg0_active_layer
 * @param {Record<string, string | string[]>} arg1_selectors
 * @param {Record<string, ParsedDataLayer>} arg2_layers
 * @param {HistoricalBordersConfig} arg3_borders_config
 * @param {string} [arg4_basemap]
 *
 * @returns {ShareUrlDefaultsContext}
 */
function buildDefaultsContext (
  arg0_active_layer: ParsedDataLayer | null,
  arg1_selectors: Record<string, string | string[]>,
  arg2_layers: Record<string, ParsedDataLayer>,
  arg3_borders_config: HistoricalBordersConfig,
  arg4_basemap?: string
): ShareUrlDefaultsContext {
  //Convert from parameters
  let active_layer = arg0_active_layer
  let basemap = arg4_basemap
  let borders_config = arg3_borders_config
  let layers = arg2_layers
  let selectors = arg1_selectors

  //Declare local instance variables
  let border_dataset = normaliseBorderDatasetId(borders_config.dataset, 'defacto_borders')
  let border_layer = resolveBorderLayerFromDataset(layers, border_dataset)
  let candidate_legend: any = undefined
  let resolved_border = resolveHistoricalBordersAppearance(border_layer || borders_config.display_options, DEFAULT_HISTORICAL_BORDERS_CONFIG)
  let stad_layer = layers.stadester || STADESTER_CONFIG?.stadester
  let stad_opts = stad_layer?.display_options || {}

  //Function body
  if (active_layer?.variable_selectors) {
    let sel_keys = Object.keys(active_layer.variable_selectors)
    for (let i = 0; i < sel_keys.length; i++) {
      let sk = sel_keys[i]
      let opt_keys = sortVariableSelectorOptionKeys(Object.keys(active_layer.variable_selectors[sk]?.options || {}))
      let raw_v = selectors[sk]
      let chosen = Array.isArray(raw_v) ? raw_v : (raw_v ? [raw_v] : [])
      let valid = chosen.filter((arg0_v) => active_layer.variable_selectors![sk]?.options[arg0_v])
      let primary = valid[0] || opt_keys[0] || ''
      if (primary && active_layer.variable_selectors[sk]?.options[primary]?.legend)
        candidate_legend = active_layer.variable_selectors[sk].options[primary].legend
    }
  }
  if (!candidate_legend)
    candidate_legend = active_layer?.legend

  let default_palette: ColorPalette = (candidate_legend?.colourscheme && mapColourschemeToPalette(candidate_legend.colourscheme)) || 'Plasma'
  let default_invert = candidate_legend?.inverted !== undefined ? Boolean(candidate_legend.inverted) : false
  let default_scale: ScaleType = (candidate_legend?.type && String(candidate_legend.type).toLowerCase() === 'linear') ? 'linear' : 'pseudo-log'
  let default_sigma = (typeof candidate_legend?.steepness === 'number' && !Number.isNaN(candidate_legend.steepness)) ? candidate_legend.steepness : 1.0

  //Return statement
  return {
    borderDefaults: {
      fillOpacity: resolved_border.fillOpacity,
      lineStyle: 'solid',
      strokeColor: getDefaultBorderColourForBasemap(basemap, resolved_border.strokeColor),
      strokeWidth: resolved_border.strokeWidth,
    },
    defaultPercentileBreaks: MAP_CONFIG.defaultPercentileBreaks,
    layerDefaults: {
      defaultRenderMode: active_layer?.default_render_mode || 'raster',
      hasSyncMonth: Boolean(active_layer?.sync_month_with_timeline),
      hasVariableSelectors: Boolean(active_layer?.variable_selectors && Object.keys(active_layer.variable_selectors).length > 0),
      invertPalette: default_invert,
      isRsna: active_layer?.type === 'vector.rsna',
      logSigma: default_sigma,
      palette: default_palette,
      rsnaBucket: active_layer?.bucket,
      rsnaIndicator: active_layer?.default_indicator,
      rsnaSource: active_layer?.default_source,
      scaleType: default_scale,
    },
    stadesterDefaults: {
      bubbleSize: stad_opts.bubble_size ?? stad_opts.bubbleSize ?? 0.4,
      capitalColorMode: stad_opts.capital_color_mode ?? stad_opts.capitalColorMode ?? 'state',
      capitalConstantColor: stad_opts.capital_constant_color ?? stad_opts.capitalConstantColor ?? '#FFDC00',
      colorMode: stad_opts.color_mode ?? stad_opts.colorMode ?? 'growth',
      filled: stad_opts.filled ?? true,
      growthPalette: stad_opts.growth_palette ?? stad_opts.growthPalette ?? 'Rainbow',
      halo: stad_opts.halo ?? false,
      heuristicCulling: stad_opts.heuristic_culling ?? stad_opts.heuristicCulling ?? true,
      labelCollision: stad_opts.label_collision ?? stad_opts.labelCollision ?? true,
      labelFontSize: stad_opts.label_font_size ?? stad_opts.labelFontSize ?? 1.0,
      labelOpacity: stad_opts.label_opacity ?? stad_opts.labelOpacity ?? 1.0,
      largeCityContrast: stad_opts.large_city_contrast ?? stad_opts.largeCityContrast ?? 1.0,
      maxCities: stad_opts.max_cities ?? stad_opts.maxCities ?? 4000,
      minPop: stad_opts.min_pop ?? stad_opts.minPop ?? 1000,
      opacity: stad_opts.opacity ?? 0.7,
      populationPalette: stad_opts.population_palette ?? stad_opts.populationPalette ?? 'Plasma',
      regionPalette: stad_opts.region_palette ?? stad_opts.regionPalette ?? 'Default',
      showCapitalUnderlines: stad_opts.show_capital_underlines ?? stad_opts.showCapitalUnderlines ?? false,
      showCapitals: stad_opts.show_capitals ?? stad_opts.showCapitals ?? true,
      showLabels: stad_opts.show_labels ?? stad_opts.showLabels ?? true,
    },
  }
}


/**
 * Extracts compact country identifiers/names for URL persistence when Country Statistics mode is active.
 *
 * @param {CountryFeature[]} arg0_countries
 *
 * @returns {string[]}
 */
function extractSelectedCountryKeys (arg0_countries: CountryFeature[]): string[] {
  //Convert from parameters
  let countries = arg0_countries

  //Declare local instance variables
  let keys: string[] = []

  //Function body
  for (let i = 0; i < countries.length; i++) {
    let c = countries[i]
    let iso = c.properties?.iso_a3
    let name = c.properties?.name
    let id = (c.id !== undefined && c.id !== null) ? String(c.id).replace(/^naissance_/, '') : ''
    let token = (iso && iso !== '-99') ? iso : (name || id)
    if (token && !keys.includes(token))
      keys.push(token)
  }

  //Return statement
  return keys
}


/**
 * Hook managing live URL bar synchronisation, `popstate` rehydration, `Now` day rollover,
 * document title updates, and one-click share link copying with OG preview pre-warming.
 *
 * @param {UseAppUrlSyncOptions} arg0_options
 *
 * @returns {UseAppUrlSyncResult}
 */
export function useAppUrlSync (arg0_options: UseAppUrlSyncOptions): UseAppUrlSyncResult {
  //Convert from parameters
  let opts = arg0_options

  //Declare local instance variables
  let camera_setter_ref = useRef<((arg0_proj: ProjectionType, arg1_cam: Partial<UrlCameraState>) => void) | null>(null)
  let copied_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let last_written_url_ref = useRef<string>('')
  let opts_ref = useRef(opts)
  let [share_copied, set_share_copied] = useState<boolean>(false)
  let sync_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)

  //Function body
  opts_ref.current = opts

  let computeCurrentShareUrl = useCallback((): string => {
    let cur = opts_ref.current
    let snapshot: ShareUrlSnapshot = {
      absoluteBreaks: cur.absolute_breaks,
      activeLayerId: cur.active_layer_id,
      activeVariableSelectors: cur.active_variable_selectors,
      basemap: cur.basemap,
      binningConfig: cur.binning_config,
      boundsMode: cur.bounds_mode,
      camera: cur.camera_state_ref.current,
      circleOverlayConfig: cur.circle_overlay_config,
      clipMax: cur.clip_max,
      colorPalette: cur.color_palette,
      countriesMode: cur.countries_mode,
      excludedCategoryIds: cur.excluded_category_ids,
      heightmapConfig: cur.heightmap_config,
      historicalBordersConfig: cur.historical_borders_config,
      invertPalette: cur.invert_palette,
      isNow: cur.is_locked_to_now || isDateLockedToNow(cur.timeline_year),
      isolatedCategoryIds: cur.isolated_category_ids,
      landSurfaceMode: cur.land_surface_mode,
      legendPosition: cur.legend_position,
      lightMode: cur.light_mode,
      logSigma: cur.log_sigma,
      maxValOverride: cur.max_val_override,
      minValOverride: cur.min_val_override,
      opacity: cur.opacity,
      percentileList: cur.percentile_list,
      projection: cur.projection,
      rsnaConfig: cur.rsna_config,
      scaleType: cur.scale_type,
      selectedCountryKeys: extractSelectedCountryKeys(cur.selected_countries),
      showGraticule: cur.show_graticule,
      showTooltips: cur.show_tooltips,
      snapToKeyframes: cur.snap_to_keyframes,
      stadesterConfig: cur.stadester_config,
      syncMonthWithTimeline: cur.sync_month_with_timeline,
      timelineYear: cur.timeline_year,
      uiVisible: cur.ui_visible,
    }
    let defaults = buildDefaultsContext(
      cur.active_layer,
      cur.active_variable_selectors,
      cur.layers,
      cur.historical_borders_config,
      cur.basemap
    )
    return buildShareUrl(snapshot, defaults)
  }, [])

  let flushUrlNow = useCallback((): string => {
    let cur = opts_ref.current
    let share_url = computeCurrentShareUrl()
    if (typeof window === 'undefined' || cur.is_headless_export || cur.is_og_capture || !cur.is_layers_hydrated)
      return share_url

    if (share_url !== last_written_url_ref.current) {
      let current_loc = `${window.location.pathname}${window.location.search}`
      last_written_url_ref.current = share_url
      if (current_loc !== share_url) {
        try {
          window.history.replaceState(null, '', share_url)
        } catch {}
      }
    }

    //Keep browser tab title static
    if (typeof document !== 'undefined' && document.title !== 'Confoederatio Dataview')
      document.title = 'Confoederatio Dataview'

    return share_url
  }, [computeCurrentShareUrl])

  let scheduleUrlSync = useCallback((arg0_delay_ms?: number) => {
    let cur = opts_ref.current
    if (typeof window === 'undefined' || cur.is_headless_export || cur.is_og_capture || !cur.is_layers_hydrated)
      return

    let delay = arg0_delay_ms !== undefined ? arg0_delay_ms : (cur.is_playing ? 1000 : 250)
    if (sync_timer_ref.current) {
      if (cur.is_playing)
        return
      clearTimeout(sync_timer_ref.current)
    }
    sync_timer_ref.current = setTimeout(() => {
      sync_timer_ref.current = null
      flushUrlNow()
    }, delay)
  }, [flushUrlNow])

  //Sync URL whenever reactive application state changes (after layers finish hydrating)
  useEffect(() => {
    if (!opts.is_layers_hydrated || opts.is_headless_export || opts.is_og_capture)
      return
    scheduleUrlSync()
  }, [
    opts.absolute_breaks,
    opts.active_layer_id,
    opts.active_variable_selectors,
    opts.basemap,
    opts.binning_config,
    opts.bounds_mode,
    opts.circle_overlay_config,
    opts.clip_max,
    opts.color_palette,
    opts.countries_mode,
    opts.excluded_category_ids,
    opts.heightmap_config,
    opts.historical_borders_config,
    opts.invert_palette,
    opts.is_headless_export,
    opts.is_layers_hydrated,
    opts.is_locked_to_now,
    opts.is_og_capture,
    opts.is_playing,
    opts.isolated_category_ids,
    opts.land_surface_mode,
    opts.legend_position,
    opts.light_mode,
    opts.log_sigma,
    opts.max_val_override,
    opts.min_val_override,
    opts.opacity,
    opts.percentile_list,
    opts.projection,
    opts.rsna_config,
    opts.scale_type,
    opts.selected_countries,
    opts.show_graticule,
    opts.show_tooltips,
    opts.snap_to_keyframes,
    opts.stadester_config,
    opts.sync_month_with_timeline,
    opts.timeline_year,
    opts.ui_visible,
    scheduleUrlSync,
  ])

  //Keep locked-to-Now timeline synchronised across UTC midnight rollovers
  useEffect(() => {
    if (!opts.is_locked_to_now || opts.is_playing)
      return
    let now = new Date()
    let next_midnight_ms = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
    let delay = Math.max(2000, next_midnight_ms - now.getTime() + 1500)
    let timer = setTimeout(() => {
      opts_ref.current.set_timeline_year(UfDate.getCurrentGmtFractionalYear())
    }, delay)
    return () => clearTimeout(timer)
  }, [opts.is_locked_to_now, opts.is_playing, opts.timeline_year])

  //Support browser back/forward navigation (`popstate`) cleanly without page reload
  useEffect(() => {
    if (typeof window === 'undefined' || opts.is_headless_export || opts.is_og_capture)
      return

    let handlePopState = () => {
      let cur = opts_ref.current
      let parsed: ParsedUrlState = parseUrlState(window.location.pathname, window.location.search)
      if (!parsed.hasAnyState)
        return

      if (parsed.projection)
        cur.set_projection(parsed.projection)
      if (parsed.camera && camera_setter_ref.current)
        camera_setter_ref.current(parsed.projection || cur.projection, parsed.camera)
      if (parsed.isNow !== undefined)
        cur.set_is_locked_to_now(parsed.isNow)
      if (parsed.timelineYear !== undefined)
        cur.set_timeline_year(parsed.timelineYear)
      if (parsed.activeLayerId)
        cur.set_active_layer_id(parsed.activeLayerId)
      if (parsed.activeVariableSelectors)
        cur.set_active_variable_selectors(parsed.activeVariableSelectors)
      if (parsed.syncMonthWithTimeline !== undefined)
        cur.set_sync_month_with_timeline(parsed.syncMonthWithTimeline)
      if (parsed.landSurfaceMode)
        cur.set_land_surface_mode(parsed.landSurfaceMode)
      if (parsed.isolatedCategoryIds !== undefined)
        cur.set_isolated_category_ids(parsed.isolatedCategoryIds)
      if (parsed.excludedCategoryIds !== undefined)
        cur.set_excluded_category_ids(parsed.excludedCategoryIds)
      if (parsed.rsna)
        cur.set_rsna_config((arg0_prev) => ({ ...arg0_prev, ...parsed.rsna }))
      if (parsed.stadester)
        cur.set_stadester_config((arg0_prev) => ({ ...arg0_prev, ...parsed.stadester }))
      if (parsed.display) {
        let d = parsed.display
        if (d.basemap) cur.set_basemap(d.basemap)
        if (d.showGraticule !== undefined) cur.set_show_graticule(d.showGraticule)
        if (d.legendPosition) cur.set_legend_position(d.legendPosition)
        cur.set_light_mode(Boolean(d.lightMode))
        if (d.showTooltips !== undefined) cur.set_show_tooltips(d.showTooltips)
        if (d.uiVisible !== undefined) cur.set_ui_visible(d.uiVisible)
      } else {
        cur.set_light_mode(false)
      }
      if (parsed.borders) {
        let next_basemap = parsed.display?.basemap || cur.basemap
        let bm_default = getDefaultBorderColourForBasemap(next_basemap)
        cur.set_historical_borders_config((arg0_prev) => {
          let has_explicit_sc = Boolean(parsed.borders!.strokeColor)
          let next_sc = has_explicit_sc ? parsed.borders!.strokeColor! : bm_default
          return {
            ...arg0_prev,
            ...parsed.borders,
            hasCustomStrokeColor: has_explicit_sc && next_sc.toLowerCase() !== bm_default.toLowerCase(),
            strokeColor: next_sc,
          }
        })
      }
      if (parsed.heightmap) {
        cur.set_heightmap_config((arg0_prev) => ({ ...arg0_prev, ...parsed.heightmap }))
        if (parsed.heightmap.enabled !== undefined) {
          cur.set_map_modes((arg0_prev) =>
            arg0_prev.map((arg0_m) => arg0_m.id === 'spike_map' ? { ...arg0_m, active: Boolean(parsed.heightmap!.enabled) } : arg0_m)
          )
        }
      }
      if (parsed.circleOverlay) {
        cur.set_circle_overlay_config((arg0_prev) => ({ ...arg0_prev, ...parsed.circleOverlay }))
        if (parsed.circleOverlay.enabled !== undefined) {
          cur.set_map_modes((arg0_prev) =>
            arg0_prev.map((arg0_m) => arg0_m.id === 'circle_sizing' ? { ...arg0_m, active: Boolean(parsed.circleOverlay!.enabled) } : arg0_m)
          )
        }
      }
      if (parsed.countriesMode !== undefined) {
        cur.toggle_countries_mode(parsed.countriesMode)
        cur.set_map_modes((arg0_prev) =>
          arg0_prev.map((arg0_m) => arg0_m.id === 'country_analysis' ? { ...arg0_m, active: Boolean(parsed.countriesMode) } : arg0_m)
        )
      }
      if (parsed.visualisation) {
        let v = parsed.visualisation
        if (v.opacity !== undefined) cur.set_opacity(v.opacity)
        if (v.colorPalette) cur.set_color_palette(v.colorPalette)
        if (v.invertPalette !== undefined) cur.set_invert_palette(v.invertPalette)
        if (v.clipMax !== undefined) cur.set_clip_max(v.clipMax)
        if (v.scaleType) cur.set_scale_type(v.scaleType)
        if (v.logSigma !== undefined) cur.set_log_sigma(v.logSigma)
        if (v.boundsMode) cur.set_bounds_mode(v.boundsMode)
        if (v.minValOverride !== undefined) cur.set_min_val_override(v.minValOverride)
        if (v.maxValOverride !== undefined) cur.set_max_val_override(v.maxValOverride)
        if (v.percentileList) cur.set_percentile_list(v.percentileList)
        if (v.absoluteBreaks) cur.set_absolute_breaks(v.absoluteBreaks)
        if (v.snapToKeyframes !== undefined) cur.set_snap_to_keyframes(v.snapToKeyframes)
      }
      if (parsed.binning)
        cur.set_binning_config((arg0_prev) => ({ ...arg0_prev, ...parsed.binning }))
    }

    window.addEventListener('popstate', handlePopState)
    return () => {
      window.removeEventListener('popstate', handlePopState)
    }
  }, [opts.is_headless_export, opts.is_og_capture])

  useEffect(() => {
    return () => {
      if (sync_timer_ref.current)
        clearTimeout(sync_timer_ref.current)
      if (copied_timer_ref.current)
        clearTimeout(copied_timer_ref.current)
    }
  }, [])

  let handle_camera_commit = useCallback((arg0_camera: UrlCameraState) => {
    opts_ref.current.camera_state_ref.current = arg0_camera
    scheduleUrlSync(280)
  }, [scheduleUrlSync])

  let register_camera_setter = useCallback(
    (arg0_fn: ((arg0_proj: ProjectionType, arg1_cam: Partial<UrlCameraState>) => void) | null) => {
      camera_setter_ref.current = arg0_fn
    },
    []
  )

  let handle_share_link = useCallback(async (): Promise<boolean> => {
    let share_path = flushUrlNow()
    let full_url = (typeof window !== 'undefined')
      ? `${window.location.origin}${share_path}`
      : share_path
    let copied = false

    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(full_url)
        copied = true
      }
    } catch {}

    if (!copied && typeof document !== 'undefined') {
      try {
        let textarea = document.createElement('textarea')
        textarea.value = full_url
        textarea.style.position = 'fixed'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        textarea.select()
        copied = document.execCommand('copy')
        document.body.removeChild(textarea)
      } catch {}
    }

    //Pre-warm server OG preview JPEG in the background so Discord / social bots receive a cached image immediately
    try {
      void fetch(`/api/og/prewarm?target=${encodeURIComponent(share_path)}`, {
        keepalive: true,
        method: 'GET',
      }).catch(() => {})
    } catch {}

    if (copied) {
      set_share_copied(true)
      if (copied_timer_ref.current)
        clearTimeout(copied_timer_ref.current)
      copied_timer_ref.current = setTimeout(() => {
        set_share_copied(false)
      }, 2200)
    }

    //Return statement
    return copied
  }, [flushUrlNow])

  let reset_url_to_default = useCallback(() => {
    if (sync_timer_ref.current) {
      clearTimeout(sync_timer_ref.current)
      sync_timer_ref.current = null
    }
    last_written_url_ref.current = ''
    if (typeof window !== 'undefined' && !opts_ref.current.is_headless_export && !opts_ref.current.is_og_capture) {
      try {
        window.history.replaceState(null, '', '/')
      } catch {}
    }
  }, [])

  //Return statement
  return {
    handleCameraCommit: handle_camera_commit,
    handleShareLink: handle_share_link,
    registerCameraSetter: register_camera_setter,
    resetUrlToDefault: reset_url_to_default,
    shareCopied: share_copied,
  }
}
