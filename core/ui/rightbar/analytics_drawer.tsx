import React, { useMemo, useState, useEffect, useRef } from 'react'
import { DecodedRaster, ScaleType, StadesterDatasetId } from '@framework/geopng/types.ts'
import { CountryFeature, CountryStats } from '@framework/geopng/polygon_binning.ts'
import { clearBreakdownClientCache } from '@framework/raster/breakdown_client.ts'
import {
  getAnalyticsPanelRightOffset,
  UI_LAYOUT,
  useTopRightFlyoutRail,
} from '@framework/utils/ui_layout'
import { useUiSurfaceZ } from '@framework/utils/ui_surface_z.ts'
import {
  readLocalStorageItem,
  writeLocalStorageItem,
} from '@framework/utils/user_settings_storage.ts'
import { HistogramChart } from './histogram_chart'
import { StatsSummary } from './stats_summary'
import { PopulationPyramidChart } from './population_pyramid_chart'
import { CategoryBreakdownChart } from './category_breakdown_chart'
import { CategoricalShareChart } from './categorical_share_chart'
import { LargestCitiesChart } from './largest_cities_chart'
import { RsnaExplorerPanel } from './rsna_explorer_panel'
import type { RsnaConfig } from '@ui/map/use_rsna_layer'
import { ParsedDataLayer } from '@server/layer_parser'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'
import { resolveDefaultStadesterDataset } from '@framework/stadester/stadester_versions.ts'
import { STADESTER_CONFIG } from '@common'

export interface AnalyticsDrawerProps {
  activeLayer?: ParsedDataLayer | null
  activeVariableSelectors?: Record<string, string | string[]>
  citiesMode?: boolean
  countryStats?: CountryStats | null
  currentYear?: number
  inspectData?: {
    countryName?: string
    lat: number
    lng: number
    pixelX: number
    pixelY: number
    value: number | null
  } | null
  isCalculatingStats?: boolean
  isMobile?: boolean
  isOpen: boolean
  isPlaying?: boolean
  isSettingsDrawerOpen?: boolean
  excludedCategoryIds?: number[]
  isolatedCategoryIds?: number[]
  logSigma: number
  maxOverride?: number
  minOverride?: number
  onClearCountries?: () => void
  onForceRefresh?: () => void
  onChangeYear?: (arg0_year: number) => void
  onIsolateCategory?: (arg0_id: number | null, arg1_mode?: 'cycle' | 'exclude') => void
  onSelectCity?: (arg0_key: string) => void
  onSelectCountry?: (country: CountryFeature | null) => void
  onToggleOpen: () => void
  raster: DecodedRaster | null
  rasterKey?: string | number
  resetNonce?: number
  rsnaConfig?: RsnaConfig
  scaleType: ScaleType
  selectedCountries?: CountryFeature[]
  selectedCountry?: CountryFeature | null
  stadesterDataset?: StadesterDatasetId
  stadesterRegionPalette?: string
  storageSyncNonce?: number
}

/**
 * AnalyticsDrawer slide-in container providing raster metrics, distribution histograms, and summary statistics.
 *
 * @param {AnalyticsDrawerProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
let EMPTY_ARRAY: CountryFeature[] = []

export let AnalyticsDrawer: React.FC<AnalyticsDrawerProps> = React.memo(function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let {
    activeLayer: active_layer = null,
    activeVariableSelectors: active_variable_selectors = {},
    citiesMode: cities_mode = false,
    countryStats: country_stats,
    currentYear: current_year = 1950,
    isCalculatingStats: is_calculating_stats = false,
    isMobile: is_mobile = false,
    isOpen: is_open,
    isPlaying: is_playing = false,
    isSettingsDrawerOpen: is_settings_drawer_open = false,
    excludedCategoryIds: excluded_category_ids = [],
    isolatedCategoryIds: isolated_category_ids = [],
    logSigma: log_sigma,
    maxOverride: max_override,
    minOverride: min_override,
    onClearCountries: on_clear_countries,
    onForceRefresh: on_force_refresh,
    onChangeYear: on_change_year,
    onIsolateCategory: on_isolate_category,
    onSelectCity: on_select_city,
    onSelectCountry: on_select_country,
    onToggleOpen: on_toggle_open,
    raster,
    rasterKey: raster_key,
    resetNonce: reset_nonce = 0,
    rsnaConfig: rsna_config,
    scaleType: scale_type,
    selectedCountries: selected_countries,
    selectedCountry: selected_country,
    stadesterDataset: stadester_dataset = resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester),
    stadesterRegionPalette: stadester_region_palette = 'Default',
    storageSyncNonce: storage_sync_nonce = 0,
  } = props

  //Declare local instance variables
  let active_tab: 'cities' | 'pyramid' | 'breakdown' | 'categories' | 'rsna' | 'histogram' | 'stats'
  let drawer_height: number
  let drawer_width: number
  let effective_countries: CountryFeature[]
  let format_string: (template: string, ...args: any[]) => string
  let handle_clear: () => void
  let handle_resize_bottom: (e: React.MouseEvent) => void
  let handle_resize_bottom_left: (e: React.MouseEvent) => void
  let handle_resize_left: (e: React.MouseEvent) => void
  let has_categorical_share = Boolean(
    active_layer?.legend?.type === 'categorical' ||
    active_layer?.legend?.type === 'land_surface_triphase'
  )
  let has_category_breakdown = Boolean(
    active_layer?.type === 'raster.category_profession' ||
    active_layer?.id?.includes('profession')
  )
  let has_cities_chart = Boolean(
    cities_mode ||
    active_layer?.id?.includes('stadester') ||
    active_layer?.type === 'vector.points'
  )
  let has_population_pyramid = Boolean(
    active_layer?.type === 'raster.age_sex' ||
    active_layer?.id === 'age_sex'
  )
  let has_rsna_explorer = Boolean(active_layer?.type === 'vector.rsna')
  let is_resizing: boolean
  let localisation: ReturnType<typeof useLocalisation>
  let rail = useTopRightFlyoutRail()
  let [viewport_w, set_viewport_w] = useState<number>(() => (typeof window !== 'undefined' ? window.innerWidth : 1280))
  let raw_right_offset = Math.max(rail.analyticsRight, getAnalyticsPanelRightOffset(is_settings_drawer_open))
  let max_safe_right = Math.max(UI_LAYOUT.settingsDrawerRight, viewport_w - 280 - UI_LAYOUT.margin)
  let right_offset = Math.min(raw_right_offset, max_safe_right)
  let refresh_nonce: number
  let set_active_tab: React.Dispatch<React.SetStateAction<'cities' | 'pyramid' | 'breakdown' | 'categories' | 'rsna' | 'histogram' | 'stats'>>
  let set_drawer_height: React.Dispatch<React.SetStateAction<number>>
  let set_drawer_width: React.Dispatch<React.SetStateAction<number>>
  let set_is_resizing: React.Dispatch<React.SetStateAction<boolean>>
  let set_refresh_nonce: React.Dispatch<React.SetStateAction<number>>
  let set_stats_progress_pct: React.Dispatch<React.SetStateAction<number>>
  let set_stats_time_remaining: React.Dispatch<React.SetStateAction<number>>
  let stats_duration_estimate_ref = useRef<number>(1.5)
  let stats_progress_pct: number
  let stats_start_time_ref = useRef<number>(0)
  let stats_time_remaining: number
  let t: ReturnType<typeof useLocalisation>['t']

  //Function body
  let analytics_surface = useUiSurfaceZ('analytics', 40, {
    bringToFrontOnMount: is_open && !is_mobile,
    isOpen: is_open && !is_mobile,
  })
  localisation = useLocalisation()
  format_string = localisation.formatString
  t = localisation.t
  let initial_tab: 'cities' | 'pyramid' | 'breakdown' | 'categories' | 'rsna' | 'histogram' | 'stats' = has_cities_chart
    ? 'cities'
    : has_population_pyramid
      ? 'pyramid'
      : has_rsna_explorer
        ? 'rsna'
        : has_categorical_share
          ? 'categories'
          : has_category_breakdown
            ? 'breakdown'
            : 'histogram'

    ;[active_tab, set_active_tab] = useState<'cities' | 'pyramid' | 'breakdown' | 'categories' | 'rsna' | 'histogram' | 'stats'>(initial_tab)
    ;[drawer_width, set_drawer_width] = useState<number>(() => {
      let saved = readLocalStorageItem('dataview_analytics_width')
      let parsed = saved ? parseInt(saved, 10) : NaN
      return Number.isFinite(parsed) ? Math.max(380, Math.min(1200, parsed)) : 640
    })
    ;[drawer_height, set_drawer_height] = useState<number>(() => {
      let saved = readLocalStorageItem('dataview_analytics_height')
      let parsed = saved ? parseInt(saved, 10) : NaN
      return Number.isFinite(parsed) ? Math.max(280, Math.min(1000, parsed)) : 380
    })
    let last_reset_nonce_ref = useRef<number>(reset_nonce)
    useEffect(() => {
      if (reset_nonce !== last_reset_nonce_ref.current) {
        last_reset_nonce_ref.current = reset_nonce
        set_drawer_width(640)
        set_drawer_height(380)
      }
    }, [reset_nonce])
    let last_storage_sync_nonce_ref = useRef<number>(storage_sync_nonce)
    useEffect(() => {
      if (storage_sync_nonce !== last_storage_sync_nonce_ref.current) {
        last_storage_sync_nonce_ref.current = storage_sync_nonce
        let saved_w = readLocalStorageItem('dataview_analytics_width')
        let parsed_w = saved_w ? parseInt(saved_w, 10) : NaN
        set_drawer_width(Number.isFinite(parsed_w) ? Math.max(380, Math.min(1200, parsed_w)) : 640)
        let saved_h = readLocalStorageItem('dataview_analytics_height')
        let parsed_h = saved_h ? parseInt(saved_h, 10) : NaN
        set_drawer_height(Number.isFinite(parsed_h) ? Math.max(280, Math.min(1000, parsed_h)) : 380)
      }
    }, [storage_sync_nonce])
    ;[is_resizing, set_is_resizing] = useState<boolean>(false)
    ;[refresh_nonce, set_refresh_nonce] = useState<number>(0)
    ;[stats_progress_pct, set_stats_progress_pct] = useState<number>(0)
    ;[stats_time_remaining, set_stats_time_remaining] = useState<number>(1.5)

  //Track stats calculation progress and time remaining
  useEffect(() => {
    let interval: NodeJS.Timeout | null = null

    if (is_calculating_stats) {
      stats_start_time_ref.current = performance.now()
      set_stats_progress_pct(15)
      set_stats_time_remaining(Math.max(0.2, Math.round(stats_duration_estimate_ref.current * 10) / 10))

      interval = setInterval(() => {
        let elapsed_sec = (performance.now() - stats_start_time_ref.current) / 1000
        let est = Math.max(0.6, stats_duration_estimate_ref.current)
        let pct = Math.min(96, Math.round((1 - Math.exp(-elapsed_sec / (est * 0.6))) * 100))
        let rem = Math.max(0.1, Math.round((est - elapsed_sec) * 10) / 10)

        set_stats_progress_pct(Math.max(15, pct))
        set_stats_time_remaining(rem)
      }, 80)
    } else if (stats_start_time_ref.current > 0) {
      let actual_sec = (performance.now() - stats_start_time_ref.current) / 1000
      if (actual_sec > 0.2)
        stats_duration_estimate_ref.current = Math.min(5.0, Math.max(0.5, stats_duration_estimate_ref.current * 0.7 + actual_sec * 0.3))

      set_stats_progress_pct(100)
      set_stats_time_remaining(0)
      stats_start_time_ref.current = 0
    }

    return () => {
      if (interval)
        clearInterval(interval)
    }
  }, [is_calculating_stats])

  //Update active tab automatically when layer type transitions
  useEffect(() => {
    if (cities_mode || active_layer?.id?.includes('stadester')) {
      set_active_tab('cities')
    } else if (has_population_pyramid) {
      set_active_tab('pyramid')
    } else if (has_rsna_explorer) {
      set_active_tab('rsna')
    } else if (has_categorical_share) {
      set_active_tab('categories')
    } else if (has_category_breakdown) {
      set_active_tab('breakdown')
    } else if (active_tab === 'pyramid' || active_tab === 'breakdown' || active_tab === 'cities' || active_tab === 'categories' || active_tab === 'rsna') {
      set_active_tab('histogram')
    }
  }, [active_layer?.id, active_layer?.type, cities_mode, has_cities_chart, has_population_pyramid, has_rsna_explorer, has_categorical_share, has_category_breakdown])

  //Track viewport width on desktop so Analytics clamps cleanly when displaced by sibling top-right flyouts
  useEffect(() => {
    if (!is_open || is_mobile || typeof window === 'undefined')
      return
    let handle_resize = () => set_viewport_w(window.innerWidth)
    handle_resize()
    window.addEventListener('resize', handle_resize)
    return () => window.removeEventListener('resize', handle_resize)
  }, [is_mobile, is_open])

  //Staggered resize events when opening panel or when raster changes to notify ECharts
  useEffect(() => {
    if (is_open) {
      let t1 = setTimeout(() => window.dispatchEvent(new Event('resize')), 50)
      let t2 = setTimeout(() => window.dispatchEvent(new Event('resize')), 200)
      return () => {
        clearTimeout(t1)
        clearTimeout(t2)
      }
    }
  }, [is_open, right_offset, raster, raster_key, active_tab])

  effective_countries = useMemo(() => {
    if (selected_countries && selected_countries.length > 0)
      return selected_countries
    if (selected_country)
      return [selected_country]
    return EMPTY_ARRAY
  }, [selected_countries, selected_country])

  //Guard clauses
  if (!is_open)
    return null

  handle_clear = function () {
    if (on_clear_countries) {
      on_clear_countries()
    } else if (on_select_country) {
      on_select_country(null)
    }
  }

  handle_resize_bottom = function (e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    set_is_resizing(true)
    let start_h = drawer_height
    let start_y = e.clientY

    let on_mouse_move = function (move_e: MouseEvent) {
      let delta_y = move_e.clientY - start_y
      let max_h = Math.min(1000, window.innerHeight - UI_LAYOUT.margin - 24)
      let next_h = Math.max(280, Math.min(max_h, start_h + delta_y))
      set_drawer_height(next_h)
      window.dispatchEvent(new Event('resize'))
      writeLocalStorageItem('dataview_analytics_height', String(next_h))
    }

    let on_mouse_up = function () {
      set_is_resizing(false)
      window.removeEventListener('mousemove', on_mouse_move)
      window.removeEventListener('mouseup', on_mouse_up)
      window.dispatchEvent(new Event('resize'))
    }

    window.addEventListener('mousemove', on_mouse_move)
    window.addEventListener('mouseup', on_mouse_up)
  }

  handle_resize_bottom_left = function (e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    set_is_resizing(true)
    let start_h = drawer_height
    let start_w = drawer_width
    let start_x = e.clientX
    let start_y = e.clientY

    let on_mouse_move = function (move_e: MouseEvent) {
      let delta_x = start_x - move_e.clientX
      let delta_y = move_e.clientY - start_y
      let max_w = Math.min(1200, window.innerWidth - right_offset - 20)
      let max_h = Math.min(1000, window.innerHeight - UI_LAYOUT.margin - 24)
      let next_w = Math.max(380, Math.min(max_w, start_w + delta_x))
      let next_h = Math.max(280, Math.min(max_h, start_h + delta_y))
      set_drawer_width(next_w)
      set_drawer_height(next_h)
      window.dispatchEvent(new Event('resize'))
      writeLocalStorageItem('dataview_analytics_width', String(next_w))
      writeLocalStorageItem('dataview_analytics_height', String(next_h))
    }

    let on_mouse_up = function () {
      set_is_resizing(false)
      window.removeEventListener('mousemove', on_mouse_move)
      window.removeEventListener('mouseup', on_mouse_up)
      window.dispatchEvent(new Event('resize'))
    }

    window.addEventListener('mousemove', on_mouse_move)
    window.addEventListener('mouseup', on_mouse_up)
  }

  handle_resize_left = function (e: React.MouseEvent) {
    e.preventDefault()
    e.stopPropagation()
    set_is_resizing(true)
    let start_w = drawer_width
    let start_x = e.clientX

    let on_mouse_move = function (move_e: MouseEvent) {
      let delta_x = start_x - move_e.clientX
      let max_w = Math.min(1200, window.innerWidth - right_offset - 20)
      let next_w = Math.max(380, Math.min(max_w, start_w + delta_x))
      set_drawer_width(next_w)
      window.dispatchEvent(new Event('resize'))
      writeLocalStorageItem('dataview_analytics_width', String(next_w))
    }

    let on_mouse_up = function () {
      set_is_resizing(false)
      window.removeEventListener('mousemove', on_mouse_move)
      window.removeEventListener('mouseup', on_mouse_up)
      window.dispatchEvent(new Event('resize'))
    }

    window.addEventListener('mousemove', on_mouse_move)
    window.addEventListener('mouseup', on_mouse_up)
  }

  //Return statement
  return (
    <>
      <div
        id="dataview-analytics-drawer"
        onMouseDownCapture={analytics_surface.bringToFront}
        onPointerDownCapture={analytics_surface.bringToFront}
        onTransitionEnd={(arg0_e) => {
          if (
            arg0_e.target === arg0_e.currentTarget &&
            (arg0_e.propertyName === 'width' || arg0_e.propertyName === 'height' || arg0_e.propertyName === 'right')
          ) {
            window.dispatchEvent(new Event('resize'))
          }
        }}
        style={is_mobile ? {
          bottom: '0px',
          left: '0px',
          right: '0px',
          zIndex: 50,
        } : {
          height: `${drawer_height}px`,
          maxHeight: 'calc(100dvh - 40px)',
          maxWidth: `min(${drawer_width}px, max(280px, calc(100vw - ${right_offset + UI_LAYOUT.margin}px)))`,
          right: `${right_offset}px`,
          top: `${UI_LAYOUT.margin}px`,
          width: `${drawer_width}px`,
          zIndex: analytics_surface.zIndex,
        }}
        className={is_mobile
          ? 'fixed w-full max-w-none h-[380px] max-h-[calc(var(--app-height,100dvh)-54px)] pb-3 bg-card border-t border-border rounded-t-lg text-card-foreground shadow-2xl flex flex-col font-sans transition-transform duration-200 ease-out'
          : `absolute bg-card/95 backdrop-blur-md border border-border rounded-none text-card-foreground shadow-2xl flex flex-col font-sans ${(is_resizing || rail.isResizing) ? '' : 'transition-[right] duration-150 ease-out'}`
        }
      >
        {/* Resize Handles (Active when not mobile) */}
        {!is_mobile && (
          <>
            {/* Left Border Drag Handle */}
            <div
              onMouseDown={handle_resize_left}
              className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-primary/40 active:bg-primary z-30 transition-colors"
              title="Drag left edge to resize width"
            />
            {/* Bottom Border Drag Handle */}
            <div
              onMouseDown={handle_resize_bottom}
              className="absolute bottom-0 left-0 right-0 h-2 cursor-ns-resize hover:bg-primary/40 active:bg-primary z-30 transition-colors"
              title="Drag bottom edge to resize height"
            />
            {/* Bottom-Left Corner Drag Handle */}
            <div
              onMouseDown={handle_resize_bottom_left}
              className="absolute bottom-0 left-0 w-3.5 h-3.5 cursor-nesw-resize hover:bg-primary active:bg-primary z-40 transition-colors flex items-center justify-center group"
              title="Drag corner to resize width and height"
            >
              <div className="w-1.5 h-1.5 border-b-2 border-l-2 border-muted-foreground group-hover:border-primary-foreground" />
            </div>
          </>
        )}
        {/* Panel Header */}
        <div className="px-[var(--padding)] py-1.5 flex flex-col border-b border-border select-none gap-1.5 bg-card/90 shrink-0">
          <div className="flex items-center justify-between w-full gap-2">
            <span className="text-[var(--header-font-size)] font-bold text-foreground flex items-center gap-1.5 shrink-0">
              <Icon name="bar_chart" />
              <span>{t.analytics.title}</span>
            </span>

            <div className="flex items-center gap-1 shrink-0">
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 rounded-none text-muted-foreground hover:text-foreground cursor-pointer"
                onClick={() => {
                  clearBreakdownClientCache()
                  set_refresh_nonce((arg0_v) => arg0_v + 1)
                  if (on_force_refresh)
                    on_force_refresh()
                  window.dispatchEvent(new Event('resize'))
                }}
                title={t.analytics.refresh}
                aria-label={t.analytics.refresh}
              >
                <Icon name="refresh" className="text-current text-xs" />
              </Button>

              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 p-0 rounded-none text-muted-foreground hover:text-foreground cursor-pointer"
                onClick={on_toggle_open}
                title={t.analytics.summary}
              >
                <Icon name="close" className="text-current" />
              </Button>
            </div>
          </div>

          {/* Tab Navigation Row: Wraps into multiple rows when needed */}
          <div className="flex flex-wrap items-center gap-1 bg-muted p-[var(--cell-padding)] rounded-none w-full">
            {/* Largest Cities Tab for Stadestér */}
            {has_cities_chart && (
              <button
                type="button"
                onClick={() => set_active_tab('cities')}
                className={`px-2 py-0.5 text-[var(--body-font-size)] font-medium rounded-none transition-colors flex items-center gap-1.5 cursor-pointer ${active_tab === 'cities'
                  ? 'bg-background text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
                  }`}
              >
                <Icon name="location_city" className="text-current text-xs" />
                {t.analytics.largestCities}
              </button>
            )}

            {/* Population Pyramid Tab for raster.age_sex */}
            {has_population_pyramid && (
              <button
                type="button"
                onClick={() => set_active_tab('pyramid')}
                className={`px-2 py-0.5 text-[var(--body-font-size)] font-medium rounded-none transition-colors flex items-center gap-1.5 cursor-pointer ${active_tab === 'pyramid'
                  ? 'bg-background text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
                  }`}
              >
                <Icon name="people" className="text-current text-xs" />
                {t.analytics.pyramid}
              </button>
            )}

            {/* rSNA Interactive Explorer Tab */}
            {has_rsna_explorer && (
              <button
                type="button"
                onClick={() => set_active_tab('rsna')}
                className={`px-2 py-0.5 text-[var(--body-font-size)] font-medium rounded-none transition-colors flex items-center gap-1.5 cursor-pointer ${active_tab === 'rsna'
                  ? 'bg-background text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
                  }`}
              >
                <Icon name="account_balance" className="text-current text-xs" />
                {t.rsna?.title || 'rSNA Accounts'}
              </button>
            )}

            {/* Categorical Area Share Tab */}
            {has_categorical_share && (
              <button
                type="button"
                onClick={() => set_active_tab('categories')}
                className={`px-2 py-0.5 text-[var(--body-font-size)] font-medium rounded-none transition-colors flex items-center gap-1.5 cursor-pointer ${active_tab === 'categories'
                  ? 'bg-background text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
                  }`}
              >
                <Icon name="category" className="text-current text-xs" />
                {t.analytics.categories || 'Categories'}
              </button>
            )}

            {/* Sector Breakdown Tab for raster.category_profession */}
            {has_category_breakdown && (
              <button
                type="button"
                onClick={() => set_active_tab('breakdown')}
                className={`px-2 py-0.5 text-[var(--body-font-size)] font-medium rounded-none transition-colors flex items-center gap-1.5 cursor-pointer ${active_tab === 'breakdown'
                  ? 'bg-background text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
                  }`}
              >
                <Icon name="work" className="text-current text-xs" />
                {t.analytics.breakdown}
              </button>
            )}

            <button
              type="button"
              onClick={() => set_active_tab('histogram')}
              className={`px-2 py-0.5 text-[var(--body-font-size)] font-medium rounded-none transition-colors flex items-center gap-1.5 cursor-pointer ${active_tab === 'histogram'
                ? 'bg-background text-foreground'
                : 'text-muted-foreground hover:text-foreground'
                }`}
            >
              <Icon name="bar_chart" className="text-current text-xs" />
              {t.analytics.histogram}
            </button>

            <button
              type="button"
              onClick={() => set_active_tab('stats')}
              className={`px-2 py-0.5 text-[var(--body-font-size)] font-medium rounded-none transition-colors flex items-center gap-1.5 cursor-pointer ${active_tab === 'stats'
                ? 'bg-background text-foreground'
                : 'text-muted-foreground hover:text-foreground'
                }`}
            >
              <Icon name="info" className="text-current text-xs" />
              {t.analytics.summary}
            </button>
          </div>
        </div>

        {/* Dedicated Second Row: Active country filter badge */}
        {effective_countries.length > 0 && (
          <div className="flex items-center justify-between px-[var(--padding)] py-1 bg-muted/20 border-b border-border text-xs shrink-0 select-none">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className={`w-1.5 h-1.5 rounded-none ${is_calculating_stats ? 'bg-amber-400 animate-pulse' : 'bg-primary'} shrink-0`} />
              <span className="text-muted-foreground font-light text-[var(--body-font-size)]">{t.analytics.filter}</span>
              <span className="font-medium text-foreground text-[var(--body-font-size)] truncate max-w-[320px]">
                {effective_countries.length === 1
                  ? effective_countries[0].properties.name
                  : `${effective_countries[0].properties.name} (+${effective_countries.length - 1} other${effective_countries.length > 2 ? 's' : ''})`}
              </span>
              {is_calculating_stats && (
                <span className="text-[10px] text-amber-400 font-mono ml-1.5 flex items-center gap-1.5 bg-amber-500/10 px-1.5 py-0.5 border border-amber-500/30">
                  <Icon name="sync" className="text-[10px] animate-spin" />
                  <span>{format_string(t.analytics.refiningCalculations, stats_progress_pct, stats_time_remaining.toFixed(1))}</span>
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={handle_clear}
              className="text-muted-foreground hover:text-foreground text-[10px] underline cursor-pointer shrink-0 ml-2"
              title={t.analytics.clearFilter}
            >
              {t.analytics.clearFilter}
            </button>
          </div>
        )}

        {/* Panel Body */}
        <div className="flex-1 p-[var(--padding)] overflow-hidden bg-background/50 flex flex-col min-h-0">
          {active_tab === 'cities' ? (
            <LargestCitiesChart
              key={`cities-${stadester_dataset}`}
              currentYear={current_year}
              dataset={stadester_dataset}
              isPlaying={is_playing}
              onSelectCity={on_select_city}
              refreshNonce={refresh_nonce}
              regionPalette={stadester_region_palette}
            />
          ) : active_tab === 'rsna' && rsna_config ? (
            <RsnaExplorerPanel
              key={`rsna-${rsna_config.bucket}-${rsna_config.indicator}`}
              config={rsna_config}
              currentYear={current_year}
            />
          ) : !raster ? (
            <div className="h-full flex flex-col items-center justify-center text-center text-muted-foreground text-[var(--body-font-size)] space-y-1 px-4">
              <Icon name="upload_file" className="text-muted-foreground mb-1" />
              <span className="font-medium text-foreground">{t.analytics.noRasterLoaded ?? 'No raster loaded.'}</span>
              <span className="text-[var(--body-font-size)] text-muted-foreground/70 text-center max-w-sm">
                {t.analytics.noRasterDesc ?? 'Select a mapmode or upload a GeoPNG file in the sidebar to inspect statistics & distributions.'}
              </span>
            </div>
          ) : is_calculating_stats && effective_countries.length > 0 && !country_stats && active_tab !== 'pyramid' && active_tab !== 'breakdown' ? (
            <div className="h-full flex flex-col items-center justify-center text-center text-muted-foreground text-[var(--body-font-size)] space-y-2 px-4">
              <div className="flex items-center gap-2 text-amber-400 font-medium font-mono text-xs">
                <Icon name="sync" className="text-amber-400 text-sm animate-spin" />
                <span>{format_string(t.analytics.refiningCalculations, stats_progress_pct, stats_time_remaining.toFixed(1))}</span>
              </div>
              <span className="text-[var(--body-font-size)] text-muted-foreground/70 text-center max-w-sm">
                {t.analytics.processingWorker}
              </span>
            </div>
          ) : (
            (() => {
              let country_id_str = effective_countries.length > 0
                ? effective_countries.map((arg0_c) => arg0_c.properties.name).join('_')
                : 'all'
              let derived_key = `${raster_key ?? ''}-${raster ? `${raster.width}x${raster.height}-${raster.min}-${raster.max}` : 'none'}-${country_id_str}-${active_layer?.id ?? 'default'}`
              let effective_country_stats = effective_countries.length > 0 ? country_stats : null
              return (
                <>
                  {active_tab === 'pyramid' && (
                    <PopulationPyramidChart
                      key="pyramid"
                      raster={raster}
                      countryStats={effective_country_stats}
                      selectedCountries={effective_countries}
                      selectedCountry={selected_country}
                      currentYear={current_year}
                      availableKeyframes={active_layer?.available_years}
                      activeVariableSelectors={active_variable_selectors}
                      isMobile={is_mobile}
                      isPlaying={is_playing}
                      refreshNonce={refresh_nonce}
                    />
                  )}

                  {active_tab === 'categories' && (
                    <CategoricalShareChart
                      key={`categories-${active_layer?.id ?? 'default'}`}
                      activeLayerCategories={active_layer?.legend?.categories}
                      countryStats={effective_country_stats}
                      currentYear={current_year}
                      excludedCategoryIds={excluded_category_ids}
                      isLandSurface={active_layer?.legend?.type === 'land_surface_triphase'}
                      isolatedCategoryIds={isolated_category_ids}
                      legendTitle={active_layer?.name}
                      onToggleIsolateCategory={on_isolate_category}
                      raster={raster}
                    />
                  )}

                  {active_tab === 'breakdown' && (
                    <CategoryBreakdownChart
                      key={`breakdown-${active_layer?.id ?? 'default'}`}
                      raster={raster}
                      countryStats={effective_country_stats}
                      selectedCountries={effective_countries}
                      selectedCountry={selected_country}
                      currentYear={current_year}
                      availableKeyframes={active_layer?.available_years}
                      isPlaying={is_playing}
                      layerId={active_layer?.id}
                      refreshNonce={refresh_nonce}
                      activeVariableSelectors={active_variable_selectors}
                    />
                  )}

                  {active_tab === 'histogram' && (
                    <HistogramChart
                      key={`hist-${derived_key}`}
                      raster={raster}
                      scaleType={scale_type}
                      logSigma={log_sigma}
                      minOverride={min_override}
                      maxOverride={max_override}
                      countryStats={effective_country_stats}
                    />
                  )}

                  {active_tab === 'stats' && (
                    <div className="h-full w-full p-[var(--padding)] bg-card overflow-y-auto">
                      <StatsSummary key={`stats-${derived_key}`} raster={raster} countryStats={effective_country_stats} />
                    </div>
                  )}
                </>
              )
            })()
          )}
        </div>
      </div>
    </>
  )
})

export default AnalyticsDrawer
