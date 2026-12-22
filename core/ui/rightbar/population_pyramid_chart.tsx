import React, { useMemo, useState, useRef, useEffect } from 'react'
import ReactECharts from 'echarts-for-react'
import { DecodedRaster } from '@framework/geopng/types.ts'
import { CountryFeature, CountryStats, getFeatureEntityName } from '@framework/geopng/polygon_binning.ts'
import {
  fetchDemographicPyramidAsync,
  fingerprintGeometry,
  getCachedDemographicPyramid,
  snapToClosestKeyframe,
} from '@framework/raster/breakdown_client.ts'
import { buildDataviewTooltipHtml, createDataviewEChartsTooltip, getDataviewEChartsTheme, useDataviewIsLightMode } from '@ui/components/echarts_tooltip'
import { Icon } from '@ui/components/icon'
import { formatLegendValue } from '@ui/topbar/color_bar_legend'
import { UfDate } from '@framework/utils/uf_date'
import { useLocalisation } from '@localisation'

export interface PopulationPyramidChartProps {
  activeVariableSelectors?: Record<string, string | string[]>
  availableKeyframes?: number[]
  countryStats?: CountryStats | null
  currentYear?: number
  isMobile?: boolean
  isPlaying?: boolean
  raster: DecodedRaster | null
  refreshNonce?: number
  selectedCountries?: CountryFeature[]
  selectedCountry?: CountryFeature | null
}

export interface AgeCohortItem {
  compactLabel: string
  id: string
  label: string
}

let AGE_COHORTS: AgeCohortItem[] = [
  { compactLabel: '0-1', id: '00', label: '0-1yo, Infants' },
  { compactLabel: '1-5', id: '01', label: '1-5yo' },
  { compactLabel: '5-10', id: '05', label: '5-10yo' },
  { compactLabel: '10-15', id: '10', label: '10-15yo' },
  { compactLabel: '15-20', id: '15', label: '15-20yo' },
  { compactLabel: '20-25', id: '20', label: '20-25yo' },
  { compactLabel: '25-30', id: '25', label: '25-30yo' },
  { compactLabel: '30-35', id: '30', label: '30-35yo' },
  { compactLabel: '35-40', id: '35', label: '35-40yo' },
  { compactLabel: '40-45', id: '40', label: '40-45yo' },
  { compactLabel: '45-50', id: '45', label: '45-50yo' },
  { compactLabel: '50-55', id: '50', label: '50-55yo' },
  { compactLabel: '55-60', id: '55', label: '55-60yo' },
  { compactLabel: '60-65', id: '60', label: '60-65yo' },
  { compactLabel: '65-70', id: '65', label: '65-70yo' },
  { compactLabel: '70-75', id: '70', label: '70-75yo' },
  { compactLabel: '75-80', id: '75', label: '75-80yo' },
  { compactLabel: '80+', id: '80', label: '80+, Seniors' },
]


/**
 * Computes evenly spaced human-readable axis step and maximum (in thousands) across any population scale.
 *
 * @param {number} arg0_max_val_k - Peak cohort value in thousands
 * @param {number} arg1_tick_count - Number of non-zero tick intervals
 *
 * @returns {{ interval: number; max: number }}
 */
function computeNicePyramidAxis (
  arg0_max_val_k: number,
  arg1_tick_count: number
): { interval: number; max: number } {
  //Convert from parameters
  let max_val_k = arg0_max_val_k
  let tick_count = Math.max(1, arg1_tick_count)

  //Guard clauses
  if (!Number.isFinite(max_val_k) || max_val_k <= 0)
    return { interval: 1, max: tick_count }

  //Declare local instance variables
  let mag: number
  let nice_norm = 10
  let norm: number
  let raw_step: number
  let step_k: number
  let step_people: number
  let target_people = max_val_k*1000*1.1

  //Function body
  raw_step = target_people/tick_count
  mag = Math.pow(10, Math.floor(Math.log10(raw_step)))
  norm = raw_step/mag

  if (norm <= 1)
    nice_norm = 1
  else if (norm <= 1.5)
    nice_norm = 1.5
  else if (norm <= 2)
    nice_norm = 2
  else if (norm <= 2.5)
    nice_norm = 2.5
  else if (norm <= 3)
    nice_norm = 3
  else if (norm <= 5)
    nice_norm = 5
  else if (norm <= 7.5)
    nice_norm = 7.5

  step_people = nice_norm*mag
  step_k = step_people/1000

  //Return statement
  return {
    interval: step_k,
    max: step_k*tick_count,
  }
}


/**
 * Formats a compact decimal scalar using European comma decimals without trailing zeros.
 *
 * @param {number} arg0_val
 *
 * @returns {string}
 */
function formatCompactAxisDecimal (arg0_val: number): string {
  //Convert from parameters
  let val = arg0_val

  //Declare local instance variables
  let abs_val = Math.abs(val)
  let max_decimals = abs_val >= 10 ? 1 : 2
  let rounded = Number(val.toFixed(max_decimals))

  //Return statement
  return rounded.toLocaleString('de-DE', {
    maximumFractionDigits: max_decimals,
    minimumFractionDigits: 0,
  })
}


/**
 * Formats a pyramid x-axis tick value (stored in thousands) without rounding collisions.
 *
 * @param {number} arg0_val_k
 *
 * @returns {string}
 */
function formatPyramidAxisTick (arg0_val_k: number): string {
  //Convert from parameters
  let val_k = arg0_val_k

  //Declare local instance variables
  let people = Math.abs(val_k)*1000

  //Guard clauses
  if (!Number.isFinite(people) || people < 1e-6)
    return '0'

  //Function body
  if (people >= 1e9)
    return `${formatCompactAxisDecimal(people/1e9)}B`
  if (people >= 1e6)
    return `${formatCompactAxisDecimal(people/1e6)}M`
  if (people >= 1e3)
    return `${formatCompactAxisDecimal(people/1e3)}k`

  //Return statement
  return formatCompactAxisDecimal(people)
}


/**
 * Formats a cohort headcount (stored in thousands) for pyramid tooltips across small and large polities.
 *
 * @param {number} arg0_val_k
 *
 * @returns {string}
 */
function formatPyramidTooltipValue (arg0_val_k: number): string {
  //Convert from parameters
  let val_k = arg0_val_k

  //Declare local instance variables
  let people = Math.max(0, val_k*1000)

  //Guard clauses
  if (!Number.isFinite(people) || people <= 0)
    return '0'

  //Function body
  if (people >= 1000)
    return `${formatLegendValue(people)} (${Math.round(people).toLocaleString('de-DE')})`
  if (people >= 10)
    return Math.round(people).toLocaleString('de-DE')

  //Return statement
  return Number(people.toFixed(1)).toLocaleString('de-DE', {
    maximumFractionDigits: 1,
    minimumFractionDigits: 0,
  })
}

/**
 * PopulationPyramidChart renders bidirectional population pyramids with support for
 * individual country analysis and country switching.
 *
 * @param {PopulationPyramidChartProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let PopulationPyramidChart: React.FC<PopulationPyramidChartProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let {
    activeVariableSelectors: active_variable_selectors = {},
    availableKeyframes: available_keyframes,
    countryStats: country_stats,
    currentYear: current_year = 1950,
    isMobile: is_mobile_prop = false,
    isPlaying: is_playing = false,
    raster,
    refreshNonce: refresh_nonce = 0,
    selectedCountries: selected_countries = [],
    selectedCountry: selected_country = null,
  } = props

  //Declare local instance variables
  let active_country_name: string | null
  let container_height: number
  let container_ref = useRef<HTMLDivElement>(null)
  let container_width: number
  let countries_key: string
  let display_year: number
  let echart_ref = useRef<any>(null)
  let effective_countries: CountryFeature[]
  let female_values: number[]
  let format: ReturnType<typeof useLocalisation>['format']
  let formatted_year: string
  let is_loading: boolean
  let is_narrow: boolean
  let is_refining: boolean
  let is_light_mode = useDataviewIsLightMode()
  let last_size_ref = useRef<{ h: number; w: number }>({ h: 0, w: 0 })
  let last_refresh_nonce_ref = useRef<number>(refresh_nonce)
  let last_snapped_year_ref = useRef<number | null>(null)
  let localisation: ReturnType<typeof useLocalisation>
  let male_values: number[]
  let old_age_dependency_ratio: number
  let option: any
  let pyramid_data: { female: Record<string, number>; male: Record<string, number> } | null
  let raw_old_age_dependency_ratio: number
  let refine_duration_estimate_ref = useRef<number>(1.2)
  let refine_start_time_ref = useRef<number>(0)
  let refining_pct: number
  let refining_time_remaining: number
  let set_active_country_name: React.Dispatch<React.SetStateAction<string | null>>
  let set_container_height: React.Dispatch<React.SetStateAction<number>>
  let set_container_width: React.Dispatch<React.SetStateAction<number>>
  let set_is_loading: React.Dispatch<React.SetStateAction<boolean>>
  let set_is_refining: React.Dispatch<React.SetStateAction<boolean>>
  let set_pyramid_data: React.Dispatch<React.SetStateAction<{ female: Record<string, number>; male: Record<string, number> } | null>>
  let set_raw_old_age_dependency_ratio: React.Dispatch<React.SetStateAction<number>>
  let set_refining_pct: React.Dispatch<React.SetStateAction<number>>
  let set_refining_time_remaining: React.Dispatch<React.SetStateAction<number>>
  let set_sex_ratio: React.Dispatch<React.SetStateAction<number>>
  let set_show_refining_overlay: React.Dispatch<React.SetStateAction<boolean>>
  let set_total_female: React.Dispatch<React.SetStateAction<number>>
  let set_total_male: React.Dispatch<React.SetStateAction<number>>
  let sex_ratio: number
  let show_refining_overlay: boolean
  let snapped_year: number
  let t: ReturnType<typeof useLocalisation>['t']
  let total_female: number
  let total_male: number

  //Function body
  localisation = useLocalisation()
  format = localisation.format
  t = localisation.t
  display_year = UfDate.fromFractionalYear(current_year).year
  snapped_year = snapToClosestKeyframe(display_year, available_keyframes)
  formatted_year = UfDate.formatYear(display_year, localisation.locale)
  effective_countries = useMemo(() => {
    if (selected_countries && selected_countries.length > 0)
      return selected_countries
    if (selected_country)
      return [selected_country]
    return []
  }, [selected_countries, selected_country])
  countries_key = effective_countries
    .map((arg0_c) => `${getFeatureEntityName(arg0_c)}:${arg0_c.geometry ? fingerprintGeometry(arg0_c.geometry) : 'nogeom'}`)
    .filter(Boolean)
    .sort()
    .join('|')

    ;[active_country_name, set_active_country_name] = useState<string | null>(
      effective_countries.length > 0 ? getFeatureEntityName(effective_countries[effective_countries.length - 1]) : null
    )
    ;[container_height, set_container_height] = useState<number>(260)
    ;[container_width, set_container_width] = useState<number>(() => {
      if (typeof window !== 'undefined')
        return window.innerWidth < 768 ? window.innerWidth : 640
      return 640
    })
    ;[pyramid_data, set_pyramid_data] = useState<{ female: Record<string, number>; male: Record<string, number> } | null>(null)
    ;[is_loading, set_is_loading] = useState<boolean>(false)
    ;[is_refining, set_is_refining] = useState<boolean>(false)
    ;[show_refining_overlay, set_show_refining_overlay] = useState<boolean>(false)
    ;[refining_pct, set_refining_pct] = useState<number>(0)
    ;[refining_time_remaining, set_refining_time_remaining] = useState<number>(3.5)
    ;[total_male, set_total_male] = useState<number>(0)
    ;[total_female, set_total_female] = useState<number>(0)
    ;[sex_ratio, set_sex_ratio] = useState<number>(0)
    ;[raw_old_age_dependency_ratio, set_raw_old_age_dependency_ratio] = useState<number>(0)

  is_narrow = Boolean(is_mobile_prop || container_width < 500)

  //Auto-synchronize active country selection when user selects or clicks countries
  useEffect(() => {
    if (effective_countries.length > 0) {
      let names = effective_countries.map((arg0_c) => getFeatureEntityName(arg0_c)).filter(Boolean)
      if (!active_country_name || !names.includes(active_country_name)) {
        set_active_country_name(names[names.length - 1])
      }
    } else {
      set_active_country_name(null)
    }
  }, [countries_key])

  //Fetch individual country or global pyramid breakdown with client LRU cache, keyframe snapping & abort control
  useEffect(() => {
    let abort_controller = new AbortController()
    let cancelled = false
    let current_yr = snapped_year
    let debounce_timer: NodeJS.Timeout | null = null
    let interval: NodeJS.Timeout | null = null
    let is_force_refresh = refresh_nonce !== last_refresh_nonce_ref.current
    let overlay_timer: NodeJS.Timeout | null = null
    let target_country = active_country_name || 'Global'

    last_refresh_nonce_ref.current = refresh_nonce

    let apply_payload = function (arg0_payload: {
      dependencyRatio?: number
      female: Record<string, number>
      male: Record<string, number>
      oldAgeDependencyRatio?: number
      sexRatio?: number
      totalFemale?: number
      totalMale?: number
    }) {
      set_pyramid_data({ female: arg0_payload.female, male: arg0_payload.male })
      if (arg0_payload.totalMale !== undefined)
        set_total_male(arg0_payload.totalMale)
      if (arg0_payload.totalFemale !== undefined)
        set_total_female(arg0_payload.totalFemale)
      if (arg0_payload.sexRatio !== undefined)
        set_sex_ratio(arg0_payload.sexRatio)
      if (arg0_payload.oldAgeDependencyRatio !== undefined) {
        set_raw_old_age_dependency_ratio(arg0_payload.oldAgeDependencyRatio)
      } else if (arg0_payload.dependencyRatio !== undefined) {
        set_raw_old_age_dependency_ratio(arg0_payload.dependencyRatio)
      }
    }

    let active_feat = active_country_name
      ? (effective_countries.find((arg0_c) => getFeatureEntityName(arg0_c) === active_country_name) || null)
      : null

    //1. Instant client-LRU cache hit check (0 ms, zero spinner, zero network)
    if (!is_force_refresh) {
      let cached_hit = getCachedDemographicPyramid(current_yr, available_keyframes, target_country, active_feat?.geometry)
      if (cached_hit && cached_hit.male && cached_hit.female) {
        apply_payload(cached_hit)
        set_is_loading(false)
        set_is_refining(false)
        set_show_refining_overlay(false)
        last_snapped_year_ref.current = current_yr
        return () => {
          cancelled = true
        }
      }
    }

    let year_changed = last_snapped_year_ref.current !== null && last_snapped_year_ref.current !== current_yr
    last_snapped_year_ref.current = current_yr
    let debounce_ms = is_playing ? 250 : (year_changed ? 100 : 0)

    let execute_fetch = function () {
      if (cancelled)
        return

      set_is_loading(true)
      set_is_refining(true)
      refine_start_time_ref.current = performance.now()
      set_refining_pct(15)
      set_refining_time_remaining(Math.max(0.2, Math.round(refine_duration_estimate_ref.current*10)/10))

      //Delay showing the overlay by 180 ms so sub-180 ms responses render cleanly without spinner flicker
      overlay_timer = setTimeout(() => {
        if (!cancelled)
          set_show_refining_overlay(true)
      }, 180)

      interval = setInterval(() => {
        let elapsed_sec = (performance.now() - refine_start_time_ref.current)/1000
        let est_total = Math.max(0.5, refine_duration_estimate_ref.current)
        let pct = Math.min(96, Math.round((1 - Math.exp(-elapsed_sec/(est_total*0.65)))*100))
        let rem = Math.max(0.1, Math.round((est_total - elapsed_sec)*10)/10)

        set_refining_pct(Math.max(15, pct))
        set_refining_time_remaining(rem)
      }, 80)

      fetchDemographicPyramidAsync({
        availableKeyframes: available_keyframes,
        country: target_country,
        forceRefresh: is_force_refresh,
        geometry: active_feat?.geometry,
        geometryKey: target_country.toLowerCase(),
        signal: abort_controller.signal,
        year: current_yr,
      })
        .then((arg0_json) => {
          if (cancelled)
            return
          if (interval)
            clearInterval(interval)
          if (overlay_timer)
            clearTimeout(overlay_timer)

          let actual_sec = (performance.now() - refine_start_time_ref.current)/1000
          if (actual_sec > 0.15)
            refine_duration_estimate_ref.current = Math.min(10.0, Math.max(0.3, refine_duration_estimate_ref.current*0.6 + actual_sec*0.4))

          if (arg0_json && arg0_json.male && arg0_json.female)
            apply_payload(arg0_json)

          set_refining_pct(100)
          set_refining_time_remaining(0)
          set_is_refining(false)
          set_show_refining_overlay(false)
          set_is_loading(false)
        })
        .catch(() => {
          if (!cancelled) {
            if (interval)
              clearInterval(interval)
            if (overlay_timer)
              clearTimeout(overlay_timer)
            set_is_refining(false)
            set_show_refining_overlay(false)
            set_is_loading(false)
          }
        })
    }

    if (debounce_ms > 0)
      debounce_timer = setTimeout(execute_fetch, debounce_ms)
    else
      execute_fetch()

    return () => {
      cancelled = true
      abort_controller.abort()
      if (debounce_timer)
        clearTimeout(debounce_timer)
      if (overlay_timer)
        clearTimeout(overlay_timer)
      if (interval)
        clearInterval(interval)
    }
  }, [active_country_name, countries_key, snapped_year, is_playing, refresh_nonce])

  //Resize observer for responsive panel updates with integer delta threshold to eliminate 1-2px static jitter
  useEffect(() => {
    let container = container_ref.current
    if (!container)
      return

    let raf_id = 0
    let apply_size = function (arg0_w: number, arg1_h: number) {
      if (arg0_w <= 0 || arg1_h <= 0)
        return
      let prev = last_size_ref.current
      if (prev.w > 0 && Math.abs(arg0_w - prev.w) < 2 && Math.abs(arg1_h - prev.h) < 2)
        return
      last_size_ref.current = { h: arg1_h, w: arg0_w }
      set_container_width(arg0_w)
      set_container_height(arg1_h)
      if (raf_id)
        cancelAnimationFrame(raf_id)
      raf_id = requestAnimationFrame(() => {
        raf_id = 0
        let instance = echart_ref.current?.getEchartsInstance?.()
        if (instance && !instance.isDisposed?.())
          instance.resize({ height: arg1_h, width: arg0_w })
      })
    }

    let observer = new ResizeObserver((arg0_entries) => {
      for (let i = 0; i < arg0_entries.length; i++) {
        let entry = arg0_entries[i]
        apply_size(Math.floor(entry.contentRect.width), Math.floor(entry.contentRect.height))
      }
    })
    observer.observe(container)
    apply_size(Math.floor(container.clientWidth), Math.floor(container.clientHeight))

    let handle_window_resize = function () {
      if (container_ref.current)
        apply_size(Math.floor(container_ref.current.clientWidth), Math.floor(container_ref.current.clientHeight))
    }

    window.addEventListener('resize', handle_window_resize)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', handle_window_resize)
      if (raf_id)
        cancelAnimationFrame(raf_id)
    }
  }, [])

  male_values = useMemo(() => {
    if (!pyramid_data?.male)
      return AGE_COHORTS.map(() => 0)
    return AGE_COHORTS.map((arg0_c) => -(pyramid_data!.male[arg0_c.id] || 0))
  }, [pyramid_data])

  female_values = useMemo(() => {
    if (!pyramid_data?.female)
      return AGE_COHORTS.map(() => 0)
    return AGE_COHORTS.map((arg0_c) => (pyramid_data!.female[arg0_c.id] || 0))
  }, [pyramid_data])

  old_age_dependency_ratio = useMemo(() => {
    if (pyramid_data?.male && pyramid_data?.female) {
      let old_count = 0
      let working_count = 0

      for (let i = 0; i < AGE_COHORTS.length; i++) {
        let cid = AGE_COHORTS[i].id
        let cohort_total = (pyramid_data.male[cid] || 0) + (pyramid_data.female[cid] || 0)

        if (i >= 14) {
          old_count += cohort_total
        } else if (i >= 4) {
          working_count += cohort_total
        }
      }

      if (working_count > 0)
        return Math.round((old_count/working_count)*1000)/10
    }
    return raw_old_age_dependency_ratio
  }, [pyramid_data, raw_old_age_dependency_ratio])

  option = useMemo(() => {
    let theme = getDataviewEChartsTheme(is_light_mode)
    let active_gender = Array.isArray(active_variable_selectors.gender)
      ? active_variable_selectors.gender[0] || 't'
      : active_variable_selectors.gender || 't'
    let axis_interval: number
    let axis_limit: number
    let bar_max_width: number
    let chart_height = container_height > 0 ? container_height : 260
    let effective_width = container_width > 0 ? container_width : (typeof window !== 'undefined' ? (window.innerWidth < 768 ? window.innerWidth : 640) : 640)
    let grid_bottom = 16
    let grid_inset_x = is_narrow ? 10 : '3%'
    let label_font_size: number
    let label_line_height: number
    let label_margin = Math.max(14, Math.round(effective_width * 0.065))
    let max_abs_val = 0
    let min_step: number
    let non_terminal_span: number
    let num_steps: number
    let plot_height = Math.max(60, chart_height - (18 + grid_bottom))
    let required_pitch: number
    let slot_height = plot_height / AGE_COHORTS.length
    let tick_count = is_narrow ? 3 : 4
    let total_cohorts = AGE_COHORTS.length
    let visible_indices = new Set<number>()
    let y_labels = AGE_COHORTS.map((arg0_c) => arg0_c.label)

    //Scale bar width and font size dynamically to container slot height
    bar_max_width = Math.max(4, Math.min(16, Math.round(slot_height * 0.68)))
    label_font_size = Math.max(8, Math.min(10.5, Math.round(slot_height * 0.62)))
    label_line_height = Math.round(label_font_size * 1.25)
    required_pitch = label_line_height

    //Calculate line height and required vertical pitch to prevent label overlap
    min_step = Math.max(1, Math.ceil(required_pitch / slot_height))

    if (min_step <= 1) {
      //All cohort labels fit without physical overlap
      for (let i = 0; i < total_cohorts; i++)
        visible_indices.add(i)
    } else {
      //Terminal bands always display as normal
      visible_indices.add(0)
      visible_indices.add(1)
      visible_indices.add(total_cohorts - 1)

      //Dynamically allocate in-between bands across available vertical space without dead space
      non_terminal_span = (total_cohorts - 1) - 1
      num_steps = Math.floor(non_terminal_span / min_step)

      if (num_steps > 1) {
        for (let k = 1; k < num_steps; k++) {
          let allocated_idx = 1 + Math.round((k * non_terminal_span) / num_steps)
          visible_indices.add(allocated_idx)
        }
      }
    }

    for (let i = 0; i < AGE_COHORTS.length; i++) {
      let m = Math.abs(male_values[i] || 0)
      let f = female_values[i] || 0
      if (m > max_abs_val)
        max_abs_val = m
      if (f > max_abs_val)
        max_abs_val = f
    }
    let axis_spec = computeNicePyramidAxis(max_abs_val, tick_count)
    axis_interval = axis_spec.interval
    axis_limit = axis_spec.max

    return {
      animationDuration: 250,
      backgroundColor: 'transparent',
      grid: [
        {
          bottom: grid_bottom,
          containLabel: false,
          left: grid_inset_x,
          right: '56%',
          top: 18,
        },
        {
          bottom: grid_bottom,
          containLabel: false,
          left: '56%',
          right: grid_inset_x,
          top: 18,
        },
      ],
      legend: {
        data: [t.analytics.maleCohorts, t.analytics.femaleCohorts],
        itemGap: 10,
        itemHeight: 8,
        itemWidth: 10,
        right: '3%',
        textStyle: { color: theme.axisLabelColor, fontSize: 9.5 },
        top: '1px',
      },
      series: [
        {
          barCategoryGap: '16%',
          barMaxWidth: bar_max_width,
          data: male_values.map((arg0_v) => Math.abs(arg0_v)),
          emphasis: {
            itemStyle: {
              borderColor: '#ffffff',
              borderWidth: 1.5,
              shadowBlur: 6,
              shadowColor: 'rgba(59, 130, 246, 0.5)',
            },
          },
          itemStyle: {
            borderColor: active_gender === 'm' ? '#ffffff' : 'transparent',
            borderWidth: active_gender === 'm' ? 1.5 : 0,
            color: '#3b82f6',
          },
          name: t.analytics.maleCohorts,
          type: 'bar',
          xAxisIndex: 0,
          yAxisIndex: 0,
        },
        {
          barCategoryGap: '16%',
          barMaxWidth: bar_max_width,
          data: female_values,
          emphasis: {
            itemStyle: {
              borderColor: '#ffffff',
              borderWidth: 1.5,
              shadowBlur: 6,
              shadowColor: 'rgba(236, 72, 153, 0.5)',
            },
          },
          itemStyle: {
            borderColor: active_gender === 'f' ? '#ffffff' : 'transparent',
            borderWidth: active_gender === 'f' ? 1.5 : 0,
            color: '#ec4899',
          },
          name: t.analytics.femaleCohorts,
          type: 'bar',
          xAxisIndex: 1,
          yAxisIndex: 1,
        },
      ],
      tooltip: createDataviewEChartsTooltip({
        axisPointer: { type: 'shadow' },
        formatter: (arg0_params: any) => {
          let param = Array.isArray(arg0_params) ? arg0_params[0] : arg0_params
          let idx = param?.dataIndex
          let cohort = idx !== undefined ? AGE_COHORTS[idx] : undefined
          if (!cohort)
            return ''
          let f = female_values[idx] || 0
          let m = Math.abs(male_values[idx] || 0)
          let ratio = f > 0 ? (m / f).toFixed(2) : 'N/A'

          return buildDataviewTooltipHtml({
            rows: [
              {
                color: '#60a5fa',
                label: 'Male',
                swatchColor: '#3b82f6',
                value: formatPyramidTooltipValue(m),
              },
              {
                color: '#f472b6',
                label: 'Female',
                swatchColor: '#ec4899',
                value: formatPyramidTooltipValue(f),
              },
              {
                dividerTop: true,
                label: 'Cohort Total',
                value: formatPyramidTooltipValue(m + f),
              },
              {
                label: 'Sex Ratio (M/F)',
                value: ratio,
              },
            ],
            title: `Cohort: ${cohort.label}`,
            titleMeta: `(${active_country_name || 'Global'})`,
          })
        },
        trigger: 'axis',
      }),
      xAxis: [
        {
          axisLabel: {
            color: theme.textMuted,
            fontSize: is_narrow ? 7.5 : 8,
            formatter: formatPyramidAxisTick,
          },
          axisLine: { lineStyle: { color: theme.axisLineColor } },
          gridIndex: 0,
          interval: axis_interval,
          inverse: true, //Male points to the left
          max: axis_limit,
          min: 0,
          splitLine: { lineStyle: { color: theme.axisSplitLineColor } },
          splitNumber: tick_count,
          type: 'value',
        },
        {
          axisLabel: {
            color: theme.textMuted,
            fontSize: is_narrow ? 7.5 : 8,
            formatter: formatPyramidAxisTick,
          },
          axisLine: { lineStyle: { color: theme.axisLineColor } },
          gridIndex: 1,
          interval: axis_interval,
          max: axis_limit,
          min: 0,
          splitLine: { lineStyle: { color: theme.axisSplitLineColor } },
          splitNumber: tick_count,
          type: 'value',
        },
      ],
      yAxis: [
        {
          axisLabel: { show: false },
          axisLine: { lineStyle: { color: theme.axisLineColor } },
          axisTick: { show: false },
          data: y_labels,
          gridIndex: 0,
          position: 'right',
          type: 'category',
        },
        {
          axisLabel: {
            align: 'center',
            color: theme.textPrimary,
            fontFamily: 'sans-serif',
            fontSize: label_font_size,
            formatter: (arg0_val: string, arg1_idx: number) => {
              let idx = typeof arg1_idx === 'number' ? arg1_idx : y_labels.indexOf(arg0_val)
              let cohort = AGE_COHORTS[idx]
              let full_text = cohort ? (cohort.compactLabel || cohort.label) : arg0_val

              if (visible_indices.has(idx))
                return full_text
              return ''
            },
            interval: 0,
            lineHeight: label_line_height,
            margin: label_margin,
          },
          axisLine: { lineStyle: { color: theme.axisLineColor } },
          axisTick: { show: false },
          data: y_labels,
          gridIndex: 1,
          position: 'left',
          type: 'category',
        },
      ],
    }
  }, [
    active_country_name,
    active_variable_selectors.gender,
    container_height,
    container_width,
    effective_countries.length,
    female_values,
    is_light_mode,
    is_narrow,
    male_values,
    t,
  ])

  //Return statement
  return (
    <div className="h-full w-full flex flex-col min-h-0 overflow-hidden select-none">
      {/* Header bar with demographic summary metrics */}
      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between px-2 py-0.5 border-b border-border/40 text-[10px] bg-muted/20 gap-x-2 gap-y-0.5 shrink-0">
        <div className="flex items-center gap-2 truncate min-w-0">
          <span className="font-bold text-foreground flex items-center gap-1 shrink-0">
            <Icon name="people" className="text-primary text-xs" />
            <span className="truncate">{format(t.analytics.pyramidTitle, active_country_name || t.analytics.global)}</span>
          </span>
          <span className="text-muted-foreground font-mono shrink-0">
            ({formatted_year})
          </span>
        </div>

        <div className="flex items-center gap-2 text-[9.5px] font-mono text-muted-foreground shrink-0 flex-wrap">
          <span>
            {t.analytics.totalLabel} <b className="text-foreground">{pyramid_data ? formatLegendValue((total_male + total_female)*1000) : '—'}</b>
          </span>
          <span>
            {t.analytics.sexRatio} <b className="text-foreground">{(pyramid_data && (total_male + total_female) > 0) ? sex_ratio.toFixed(2) : '—'}</b>{(pyramid_data && (total_male + total_female) > 0) ? ' M/F' : ''}
          </span>
          <span title={t.analytics.oldAgeDependencyTooltip}>
            {t.analytics.oldAgeDependencyRatio} <b className="text-foreground">{(pyramid_data && (total_male + total_female) > 0) ? `${old_age_dependency_ratio.toFixed(1)}%` : '—'}</b>
          </span>
        </div>
      </div>

      {/* Country Selector Switcher Bar when countries are selected */}
      {effective_countries.length > 0 && (
        <div className="flex items-center gap-1 px-2 py-0.5 bg-muted/40 border-b border-border/40 overflow-x-auto select-none shrink-0 scrollbar-thin">
          <span className="text-[9.5px] text-muted-foreground uppercase tracking-wider font-semibold mr-1 shrink-0">
            {t.analytics.viewPyramid}
          </span>
          <button
            type="button"
            onClick={() => set_active_country_name(null)}
            className={`h-5 px-1.5 inline-flex items-center justify-center text-[10px] leading-none font-medium border rounded-none cursor-pointer transition-colors shrink-0 ${!active_country_name
              ? 'bg-primary text-primary-foreground border-primary'
              : 'bg-background/60 text-muted-foreground hover:text-foreground border-border'
              }`}
          >
            {t.analytics.global}
          </button>
          {effective_countries.map((arg0_c) => {
            let name = getFeatureEntityName(arg0_c)
            let is_active = active_country_name === name
            return (
              <button
                key={name}
                type="button"
                onClick={() => set_active_country_name(name)}
                className={`h-5 px-1.5 text-[10px] leading-none font-medium border rounded-none cursor-pointer transition-colors truncate max-w-[130px] inline-flex items-center gap-1 shrink-0 ${is_active
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-background/60 text-muted-foreground hover:text-foreground border-border'
                  }`}
                title={format(t.analytics.pyramidTitle, name)}
              >
                <Icon name={arg0_c.properties?.is_drawn ? 'polyline' : 'flag'} className="text-[10px]" />
                <span className="truncate">{name}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Chart Canvas */}
      <div ref={container_ref} className="flex-1 min-h-0 relative w-full overflow-hidden">
        <ReactECharts
          ref={echart_ref}
          option={option}
          style={{ bottom: 0, height: '100%', left: 0, position: 'absolute', right: 0, top: 0, width: '100%' }}
          opts={{ renderer: 'canvas' }}
          notMerge={true}
        />

        {/* Faint centered refining calculation indicator overlay */}
        {is_refining && show_refining_overlay && (
          <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none select-none">
            <div className="flex flex-col items-center gap-1.5 px-3 py-1.5 bg-background/55 backdrop-blur-[2px] border border-border/40 text-foreground/80 text-xs font-mono shadow-sm">
              <div className="flex items-center gap-2">
                <Icon name="sync" className="text-amber-400 text-xs animate-spin" />
                <span className="font-semibold text-amber-400/90">
                  {format(t.analytics.refiningCalculations, refining_pct, refining_time_remaining.toFixed(1).replace('.', ','))}
                </span>
              </div>
              <div className="w-32 h-1 bg-muted/60 border border-border/60 overflow-hidden">
                <div
                  className="h-full bg-amber-400/80 transition-all duration-100 ease-out"
                  style={{ width: `${refining_pct}%` }}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default PopulationPyramidChart
