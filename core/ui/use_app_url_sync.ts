/**
 * Client-side dual-routing URL synchronisation, history hydration, and Share link
 * pinning hook for root App.
 *
 * Keeps the browser display URL bar strictly <= 64 characters using deterministic
 * short hash paths (`/v/<12-char Base62>`), while preserving the full semantic
 * schema (`/@lat,lng,zoomz?t=...`) for shared-only links, inbound deep links, and
 * OpenGraph embeds. Strictly bypasses URL mutation and registration during headless
 * video timelapse exports (`export_mode=1`) and OG captures (`og_capture=1`), and
 * suppresses background POSTs during interactive timeline playback.
 *
 * @module core/ui/use_app_url_sync
 */

import { useCallback, useEffect, useRef } from 'react'
import { MAP_CONFIG, STADESTER_CONFIG, getDefaultBorderColourForBasemap } from '@common'
import { URL_ROUTING_CONFIG } from '@framework/config/url_routing_client'
import {
  DEFAULT_HISTORICAL_BORDERS_CONFIG,
  normaliseBorderDatasetId,
  resolveBorderLayerFromDataset,
  resolveHistoricalBordersAppearance,
  resolveStadesterBubbleSizeBounds,
  resolveStadesterLabelGuaranteedTopNBounds,
  resolveStadesterLabelPadding,
  type BinningConfig,
  type BoundsMode,
  type CircleOverlayConfig,
  type ColorPalette,
  type HeightmapConfig,
  type HistoricalBordersConfig,
  type MapModeItem,
  type OverlayGraphConfig,
  type ProjectionType,
  type ScaleType,
  type StadesterConfig,
} from '@framework/geopng/types.ts'
import type { CountryFeature } from '@framework/geopng/polygon_binning.ts'
import { mapColourschemeToPalette, sortVariableSelectorOptionKeys } from '@framework/raster/legend_utils.ts'
import { areCssColoursEqual } from '@framework/utils/colour_utils.ts'
import { UfDate } from '@framework/utils/uf_date.ts'
import {
  cacheClientHashMapping,
  lookupCachedSemanticPath,
  prewarmOgForShareUrl,
  registerShortUrlAsync,
  resolveShortUrlAsync,
  sendBeaconRegisterShortUrl,
  splitRelativeUrl,
} from '@framework/utils/url_hash_client.ts'
import {
  buildShareUrl,
  computeShortUrlHash,
  extractHashFromPathname,
  formatHashUrlPath,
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

export interface ShareLinksBundle {
  hash: string
  hashPath: string
  hashUrl: string
  semanticPath: string
  semanticUrl: string
}

export interface PinShareUrlResult extends ShareLinksBundle {
  ok: boolean
}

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
  is_timelapse_exporting?: boolean
  isolated_category_ids: number[]
  land_surface_mode: 'raster' | 'vector'
  layers: Record<string, ParsedDataLayer>
  legend_position: LegendPosition
  light_mode: boolean
  log_sigma: number
  max_val_override: string
  min_val_override: string
  opacity: number
  overlay_graph_config: OverlayGraphConfig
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
  set_overlay_graph_config: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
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
  applyCameraState: (
    arg0_projection: ProjectionType,
    arg1_camera: Partial<UrlCameraState>,
    arg2_options?: { updateActiveRef?: boolean }
  ) => void
  applyParsedUrlState: (arg0_parsed: ParsedUrlState) => void
  commitImportedUrlPath: (arg0_semantic_path: string, arg1_hash_override?: string) => ShareLinksBundle
  getCurrentShareLinks: () => ShareLinksBundle
  handleCameraCommit: (arg0_camera: UrlCameraState) => void
  pinCurrentShareUrlAsync: () => Promise<PinShareUrlResult>
  registerCameraSetter: (
    arg0_fn: ((arg0_proj: ProjectionType, arg1_cam: Partial<UrlCameraState>, arg2_is_active?: boolean) => void) | null
  ) => void
  resetUrlToDefault: () => void
  subscribeShareLinksChange: (arg0_listener: () => void) => () => void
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
      bubbleSize: (() => {
        let bounds = resolveStadesterBubbleSizeBounds(stad_layer)
        let raw_bs = stad_opts.bubble_size ?? stad_opts.bubbleSize ?? 0.4
        return Math.min(bounds.max, Math.max(bounds.min, raw_bs))
      })(),
      capitalColorMode: stad_opts.capital_color_mode ?? stad_opts.capitalColorMode ?? 'state',
      capitalConstantColor: stad_opts.capital_constant_color ?? stad_opts.capitalConstantColor ?? '#FFDC00',
      colorMode: stad_opts.color_mode ?? stad_opts.colorMode ?? 'growth',
      filled: stad_opts.filled ?? true,
      growthPalette: stad_opts.growth_palette ?? stad_opts.growthPalette ?? 'Rainbow',
      halo: stad_opts.halo ?? false,
      heuristicCulling: stad_opts.heuristic_culling ?? stad_opts.heuristicCulling ?? true,
      labelBackgroundColor: stad_opts.label_background_color ?? stad_opts.labelBackgroundColor ?? '#000000',
      labelCollision: stad_opts.label_collision ?? stad_opts.labelCollision ?? true,
      labelFontSize: stad_opts.label_font_size ?? stad_opts.labelFontSize ?? 1.0,
      labelGuaranteedTopN: resolveStadesterLabelGuaranteedTopNBounds(stad_layer || STADESTER_CONFIG?.stadester).defaultCount,
      labelHalo: stad_opts.label_halo ?? stad_opts.labelHalo ?? false,
      labelOpacity: stad_opts.label_opacity ?? stad_opts.labelOpacity ?? 1.0,
      labelPadding: resolveStadesterLabelPadding(stad_layer || STADESTER_CONFIG?.stadester, { isVideoRender: false }),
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
export function extractSelectedCountryKeys (arg0_countries: CountryFeature[]): string[] {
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
 * Returns the active browser origin (or configured public origin outside browser contexts).
 *
 * @returns {string}
 */
function getActiveOrigin (): string {
  //Function body
  if (typeof window !== 'undefined' && window.location?.origin)
    return window.location.origin.replace(/\/+$/, '')

  //Return statement
  return URL_ROUTING_CONFIG.public_origin.replace(/\/+$/, '')
}


/**
 * Hook managing live ≤ 64-character hash URL bar synchronisation, background server registration,
 * Share link pinning, `popstate` rehydration, `Now` day rollover, and document title maintenance.
 *
 * @param {UseAppUrlSyncOptions} arg0_options
 *
 * @returns {UseAppUrlSyncResult}
 */
export function useAppUrlSync (arg0_options: UseAppUrlSyncOptions): UseAppUrlSyncResult {
  //Convert from parameters
  let opts = arg0_options

  //Declare local instance variables
  let camera_setter_ref = useRef<
    ((arg0_proj: ProjectionType, arg1_cam: Partial<UrlCameraState>, arg2_is_active?: boolean) => void) | null
  >(null)
  let confirmed_semantic_to_hash_ref = useRef<Map<string, string>>(new Map())
  let last_registered_semantic_ref = useRef<string>(
    (typeof window !== 'undefined' && typeof window.__DATAVIEW_RESOLVED_URL__ === 'string')
      ? window.__DATAVIEW_RESOLVED_URL__
      : ''
  )
  let last_written_display_url_ref = useRef<string>('')
  let opts_ref = useRef(opts)
  let pending_semantic_ref = useRef<string>('')
  let reg_abort_ref = useRef<AbortController | null>(null)
  let reg_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let share_listeners_ref = useRef<Set<() => void>>(new Set())
  let sync_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)

  //Function body
  opts_ref.current = opts

  let notify_share_listeners = useCallback(() => {
    share_listeners_ref.current.forEach((arg0_fn) => {
      try {
        arg0_fn()
      } catch {}
    })
  }, [])

  let compute_current_semantic_path = useCallback((): string => {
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
      overlayGraphConfig: cur.overlay_graph_config,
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

  let resolve_hash_for_semantic = useCallback((arg0_semantic_path: string): string => {
    let semantic_path = arg0_semantic_path
    let confirmed = confirmed_semantic_to_hash_ref.current.get(semantic_path)
    if (confirmed)
      return confirmed
    return computeShortUrlHash(
      semantic_path,
      URL_ROUTING_CONFIG.hash_length,
      URL_ROUTING_CONFIG.hash_version
    )
  }, [])

  let build_share_bundle_from_semantic = useCallback(
    (arg0_semantic_path: string, arg1_hash_override?: string): ShareLinksBundle => {
      let semantic_path = arg0_semantic_path
      let hash = arg1_hash_override || resolve_hash_for_semantic(semantic_path)
      let hash_path = formatHashUrlPath(hash, URL_ROUTING_CONFIG.hash_prefix)
      let origin = getActiveOrigin()
      return {
        hash: hash,
        hashPath: hash_path,
        hashUrl: `${origin}${hash_path}`,
        semanticPath: semantic_path,
        semanticUrl: `${origin}${semantic_path}`,
      }
    },
    [resolve_hash_for_semantic]
  )

  let reconcile_server_hash = useCallback((arg0_semantic_path: string, arg1_server_hash: string) => {
    let cur = opts_ref.current
    let semantic_path = arg0_semantic_path
    let server_hash = arg1_server_hash

    if (confirmed_semantic_to_hash_ref.current.size >= 64) {
      let oldest = confirmed_semantic_to_hash_ref.current.keys().next().value
      if (oldest !== undefined)
        confirmed_semantic_to_hash_ref.current.delete(oldest)
    }
    confirmed_semantic_to_hash_ref.current.set(semantic_path, server_hash)
    cacheClientHashMapping(server_hash, semantic_path)

    if (
      typeof window !== 'undefined' &&
      !cur.is_headless_export &&
      !cur.is_og_capture &&
      pending_semantic_ref.current === semantic_path
    ) {
      let next_display = formatHashUrlPath(server_hash, URL_ROUTING_CONFIG.hash_prefix)
      if (next_display !== last_written_display_url_ref.current) {
        last_written_display_url_ref.current = next_display
        try {
          window.history.replaceState({ hash: server_hash, semanticPath: semantic_path }, '', next_display)
        } catch {}
        notify_share_listeners()
      }
    }
  }, [notify_share_listeners])

  let schedule_server_registration = useCallback((arg0_semantic_path: string, arg1_delay_ms?: number) => {
    let cur = opts_ref.current
    let semantic_path = arg0_semantic_path

    if (typeof window === 'undefined' || cur.is_headless_export || cur.is_og_capture || !cur.is_layers_hydrated)
      return

    pending_semantic_ref.current = semantic_path

    //Defer background registration during active timeline playback or timelapse export
    if (cur.is_playing || cur.is_timelapse_exporting)
      return
    if (semantic_path === last_registered_semantic_ref.current)
      return

    if (reg_timer_ref.current) {
      clearTimeout(reg_timer_ref.current)
      reg_timer_ref.current = null
    }

    let delay = arg1_delay_ms !== undefined ? arg1_delay_ms : URL_ROUTING_CONFIG.register_debounce_ms
    reg_timer_ref.current = setTimeout(() => {
      reg_timer_ref.current = null
      let latest_cur = opts_ref.current
      let target_semantic = pending_semantic_ref.current
      if (
        !target_semantic ||
        latest_cur.is_headless_export ||
        latest_cur.is_og_capture ||
        latest_cur.is_playing ||
        latest_cur.is_timelapse_exporting ||
        target_semantic === last_registered_semantic_ref.current
      )
        return

      if (reg_abort_ref.current) {
        try {
          reg_abort_ref.current.abort()
        } catch {}
      }
      let controller = new AbortController()
      reg_abort_ref.current = controller

      void registerShortUrlAsync(target_semantic, {
        pin: false,
        signal: controller.signal,
      }).then((arg0_res) => {
        if (reg_abort_ref.current === controller)
          reg_abort_ref.current = null
        if (!arg0_res || !arg0_res.ok)
          return
        last_registered_semantic_ref.current = target_semantic
        reconcile_server_hash(target_semantic, arg0_res.hash)
      })
    }, delay)
  }, [reconcile_server_hash])

  let flush_url_now = useCallback((): ShareLinksBundle => {
    let cur = opts_ref.current
    let semantic_path = compute_current_semantic_path()
    let bundle = build_share_bundle_from_semantic(semantic_path)

    if (typeof window === 'undefined' || cur.is_headless_export || cur.is_og_capture || !cur.is_layers_hydrated)
      return bundle

    cacheClientHashMapping(bundle.hash, semantic_path)

    if (bundle.hashPath !== last_written_display_url_ref.current) {
      let current_loc = `${window.location.pathname}${window.location.search}`
      last_written_display_url_ref.current = bundle.hashPath
      if (current_loc !== bundle.hashPath) {
        try {
          window.history.replaceState({ hash: bundle.hash, semanticPath: semantic_path }, '', bundle.hashPath)
        } catch {}
      }
      notify_share_listeners()
    }

    schedule_server_registration(semantic_path)

    //Keep browser tab title static
    if (typeof document !== 'undefined' && document.title !== 'Confoederatio Dataview')
      document.title = 'Confoederatio Dataview'

    return bundle
  }, [build_share_bundle_from_semantic, compute_current_semantic_path, notify_share_listeners, schedule_server_registration])

  let schedule_url_sync = useCallback((arg0_delay_ms?: number) => {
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
      flush_url_now()
    }, delay)
  }, [flush_url_now])

  let apply_parsed_url_state = useCallback((arg0_parsed: ParsedUrlState) => {
    let cur = opts_ref.current
    let parsed = arg0_parsed
    if (!parsed || !parsed.hasAnyState)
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
    if (parsed.stadester) {
      let stad_bounds = resolveStadesterBubbleSizeBounds(cur.layers.stadester || STADESTER_CONFIG?.stadester)
      let stad_top_n_bounds = resolveStadesterLabelGuaranteedTopNBounds(cur.layers.stadester || STADESTER_CONFIG?.stadester)
      let clamped_parsed_stad: Partial<StadesterConfig> = { ...parsed.stadester }
      if (clamped_parsed_stad.bubbleSize !== undefined)
        clamped_parsed_stad.bubbleSize = Math.min(stad_bounds.max, Math.max(stad_bounds.min, clamped_parsed_stad.bubbleSize))
      if (clamped_parsed_stad.labelGuaranteedTopN !== undefined)
        clamped_parsed_stad.labelGuaranteedTopN = Math.min(stad_top_n_bounds.max, Math.max(stad_top_n_bounds.min, Math.round(clamped_parsed_stad.labelGuaranteedTopN)))
      cur.set_stadester_config((arg0_prev) => ({ ...arg0_prev, ...clamped_parsed_stad }))
    }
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
          hasCustomStrokeColor: has_explicit_sc && !areCssColoursEqual(next_sc, bm_default),
          overlaysEnabled: parsed.borders!.overlaysEnabled !== undefined
            ? Boolean(parsed.borders!.overlaysEnabled)
            : true,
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
    if (parsed.overlayGraph) {
      let og_parsed = parsed.overlayGraph
      cur.set_overlay_graph_config((arg0_prev) => ({
        ...arg0_prev,
        ...og_parsed,
        appearance: {
          ...arg0_prev.appearance,
          ...(og_parsed.appearance || {}),
        },
        counts: {
          ...arg0_prev.counts,
          ...(og_parsed.counts || {}),
        },
        size: {
          ...arg0_prev.size,
          ...(og_parsed.size || {}),
        },
      }))
      if (og_parsed.enabled !== undefined) {
        cur.set_map_modes((arg0_prev) =>
          arg0_prev.map((arg0_m) => arg0_m.id === 'overlay_graph' ? { ...arg0_m, active: Boolean(og_parsed.enabled) } : arg0_m)
        )
      }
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
  }, [])

  //Sync display hash URL whenever reactive application state changes (after layers finish hydrating)
  useEffect(() => {
    if (!opts.is_layers_hydrated || opts.is_headless_export || opts.is_og_capture)
      return
    schedule_url_sync()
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
    opts.is_timelapse_exporting,
    opts.isolated_category_ids,
    opts.land_surface_mode,
    opts.legend_position,
    opts.light_mode,
    opts.log_sigma,
    opts.max_val_override,
    opts.min_val_override,
    opts.opacity,
    opts.overlay_graph_config,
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
    schedule_url_sync,
  ])

  //Flush any deferred registration cleanly once timeline playback or timelapse export stops
  useEffect(() => {
    if (opts.is_headless_export || opts.is_og_capture || !opts.is_layers_hydrated)
      return
    if (!opts.is_playing && !opts.is_timelapse_exporting && pending_semantic_ref.current)
      schedule_server_registration(pending_semantic_ref.current, 300)
  }, [
    opts.is_headless_export,
    opts.is_layers_hydrated,
    opts.is_og_capture,
    opts.is_playing,
    opts.is_timelapse_exporting,
    schedule_server_registration,
  ])

  //Flush pending hash registration via sendBeacon/keepalive on tab hide or unload
  useEffect(() => {
    if (typeof window === 'undefined' || opts.is_headless_export || opts.is_og_capture)
      return

    let flushPendingBeacon = () => {
      let cur = opts_ref.current
      if (cur.is_headless_export || cur.is_og_capture || !cur.is_layers_hydrated)
        return
      let semantic = pending_semantic_ref.current || compute_current_semantic_path()
      if (!semantic || semantic === last_registered_semantic_ref.current)
        return
      last_registered_semantic_ref.current = semantic
      sendBeaconRegisterShortUrl(semantic, false)
    }

    let handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden')
        flushPendingBeacon()
    }

    window.addEventListener('beforeunload', flushPendingBeacon)
    window.addEventListener('pagehide', flushPendingBeacon)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      window.removeEventListener('beforeunload', flushPendingBeacon)
      window.removeEventListener('pagehide', flushPendingBeacon)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [compute_current_semantic_path, opts.is_headless_export, opts.is_og_capture])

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

  //Support browser back/forward navigation (`popstate`) cleanly for both hash and semantic routes
  useEffect(() => {
    if (typeof window === 'undefined' || opts.is_headless_export || opts.is_og_capture)
      return

    let handlePopState = (arg0_event: PopStateEvent) => {
      let pathname = window.location.pathname || '/'
      let route_hash = extractHashFromPathname(pathname, URL_ROUTING_CONFIG.hash_prefix)

      if (route_hash) {
        let state_semantic = (arg0_event.state && typeof arg0_event.state.semanticPath === 'string')
          ? arg0_event.state.semanticPath
          : ''
        let known_semantic = state_semantic || lookupCachedSemanticPath(route_hash) || ''

        if (known_semantic) {
          let split = splitRelativeUrl(known_semantic)
          apply_parsed_url_state(parseUrlState(split.pathname, split.search))
          return
        }

        void resolveShortUrlAsync(route_hash).then((arg0_resolved) => {
          if (!arg0_resolved)
            return
          let split = splitRelativeUrl(arg0_resolved)
          apply_parsed_url_state(parseUrlState(split.pathname, split.search))
        })
        return
      }

      let parsed: ParsedUrlState = parseUrlState(pathname, window.location.search)
      apply_parsed_url_state(parsed)
    }

    window.addEventListener('popstate', handlePopState)
    return () => {
      window.removeEventListener('popstate', handlePopState)
    }
  }, [apply_parsed_url_state, opts.is_headless_export, opts.is_og_capture])

  useEffect(() => {
    return () => {
      if (sync_timer_ref.current)
        clearTimeout(sync_timer_ref.current)
      if (reg_timer_ref.current)
        clearTimeout(reg_timer_ref.current)
      if (reg_abort_ref.current) {
        try {
          reg_abort_ref.current.abort()
        } catch {}
      }
    }
  }, [])

  let apply_camera_state = useCallback(
    (
      arg0_projection: ProjectionType,
      arg1_camera: Partial<UrlCameraState>,
      arg2_options?: { updateActiveRef?: boolean }
    ) => {
      let cam = arg1_camera
      let cur = opts_ref.current
      let update_active_ref = arg2_options?.updateActiveRef !== false

      if (!update_active_ref) {
        if (camera_setter_ref.current)
          camera_setter_ref.current(arg0_projection, cam, false)
        return
      }

      let next_cam: UrlCameraState = {
        bearing: cam.bearing !== undefined ? cam.bearing : (cur.camera_state_ref.current.bearing ?? 0),
        lat: cam.lat !== undefined ? cam.lat : cur.camera_state_ref.current.lat,
        lng: cam.lng !== undefined ? cam.lng : cur.camera_state_ref.current.lng,
        pitch: cam.pitch !== undefined ? cam.pitch : (cur.camera_state_ref.current.pitch ?? 0),
        zoom: cam.zoom !== undefined ? cam.zoom : cur.camera_state_ref.current.zoom,
      }
      cur.camera_state_ref.current = next_cam
      if (camera_setter_ref.current)
        camera_setter_ref.current(arg0_projection, next_cam, true)
    },
    []
  )

  let commit_imported_url_path = useCallback(
    (arg0_semantic_path: string, arg1_hash_override?: string): ShareLinksBundle => {
      let cur = opts_ref.current
      let semantic_path = String(arg0_semantic_path || '').trim() || '/'
      let bundle = build_share_bundle_from_semantic(semantic_path, arg1_hash_override)

      if (sync_timer_ref.current) {
        clearTimeout(sync_timer_ref.current)
        sync_timer_ref.current = null
      }

      if (typeof window === 'undefined' || cur.is_headless_export || cur.is_og_capture)
        return bundle

      cacheClientHashMapping(bundle.hash, semantic_path)
      last_written_display_url_ref.current = bundle.hashPath
      try {
        window.history.replaceState({ hash: bundle.hash, semanticPath: semantic_path }, '', bundle.hashPath)
      } catch {}
      notify_share_listeners()
      schedule_server_registration(semantic_path, 50)
      return bundle
    },
    [build_share_bundle_from_semantic, notify_share_listeners, schedule_server_registration]
  )

  let get_current_share_links = useCallback((): ShareLinksBundle => {
    let semantic_path = compute_current_semantic_path()
    return build_share_bundle_from_semantic(semantic_path)
  }, [build_share_bundle_from_semantic, compute_current_semantic_path])

  let pin_current_share_url_async = useCallback(async (): Promise<PinShareUrlResult> => {
    let bundle = flush_url_now()
    if (reg_timer_ref.current) {
      clearTimeout(reg_timer_ref.current)
      reg_timer_ref.current = null
    }
    if (reg_abort_ref.current) {
      try {
        reg_abort_ref.current.abort()
      } catch {}
      reg_abort_ref.current = null
    }

    let reg = await registerShortUrlAsync(bundle.semanticPath, { pin: true })
    if (reg && reg.ok) {
      last_registered_semantic_ref.current = bundle.semanticPath
      reconcile_server_hash(bundle.semanticPath, reg.hash)
      let final_bundle = build_share_bundle_from_semantic(bundle.semanticPath, reg.hash)
      prewarmOgForShareUrl(final_bundle.hashPath)
      return {
        ...final_bundle,
        ok: true,
      }
    }

    return {
      ...bundle,
      ok: false,
    }
  }, [build_share_bundle_from_semantic, flush_url_now, reconcile_server_hash])

  let handle_camera_commit = useCallback((arg0_camera: UrlCameraState) => {
    opts_ref.current.camera_state_ref.current = arg0_camera
    schedule_url_sync(280)
  }, [schedule_url_sync])

  let register_camera_setter = useCallback(
    (
      arg0_fn: ((arg0_proj: ProjectionType, arg1_cam: Partial<UrlCameraState>, arg2_is_active?: boolean) => void) | null
    ) => {
      camera_setter_ref.current = arg0_fn
    },
    []
  )

  let reset_url_to_default = useCallback(() => {
    if (sync_timer_ref.current) {
      clearTimeout(sync_timer_ref.current)
      sync_timer_ref.current = null
    }
    if (reg_timer_ref.current) {
      clearTimeout(reg_timer_ref.current)
      reg_timer_ref.current = null
    }
    last_written_display_url_ref.current = ''
    pending_semantic_ref.current = ''
    if (typeof window !== 'undefined' && !opts_ref.current.is_headless_export && !opts_ref.current.is_og_capture) {
      try {
        window.history.replaceState(null, '', '/')
      } catch {}
      notify_share_listeners()
    }
  }, [notify_share_listeners])

  let subscribe_share_links_change = useCallback((arg0_listener: () => void): (() => void) => {
    let listener = arg0_listener
    share_listeners_ref.current.add(listener)
    return () => {
      share_listeners_ref.current.delete(listener)
    }
  }, [])

  //Return statement
  return {
    applyCameraState: apply_camera_state,
    applyParsedUrlState: apply_parsed_url_state,
    commitImportedUrlPath: commit_imported_url_path,
    getCurrentShareLinks: get_current_share_links,
    handleCameraCommit: handle_camera_commit,
    pinCurrentShareUrlAsync: pin_current_share_url_async,
    registerCameraSetter: register_camera_setter,
    resetUrlToDefault: reset_url_to_default,
    subscribeShareLinksChange: subscribe_share_links_change,
  }
}
