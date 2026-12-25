import React, { useEffect, useMemo, useRef, useState } from 'react'
import ReactECharts from 'echarts-for-react'
import { CityFullRecord, CityPoint } from '@framework/geopng/types.ts'
import type { FetchFullCityHints } from './use_stadester_cities'
import { ECHARTS_MINIMAP_SHADOW_SERIES_NAME, buildUniformMinimapShadowSeries } from '@ui/components/echarts_minimap'
import { buildDataviewTooltipHtml, createDataviewEChartsTooltip, getDataviewEChartsTheme, useDataviewIsLightMode } from '@ui/components/echarts_tooltip'
import { DraggableInfoPopup } from '@ui/components/draggable_info_popup'
import { Icon } from '@ui/components/icon'
import { SourcesSection } from '@ui/components/sources_section'
import { UfDate } from '@framework/utils/uf_date'
import { getMaxTemporalInterpolationGap, isCityCapitalAtYear, resolveHistoricalCityName } from '@framework/stadester/city_metadata_framework.ts'
import { extractCompactBorderFeaturesFromBinary, shouldReplaceSharedCapital } from '@framework/stadester/stadester_border_context.ts'
import { resolveRegionDisplayName } from '@framework/stadester/stadester_colours.ts'
import { useLocalisation } from '@localisation'

export interface CityDetailsPanelProps {
  anchorPos?: { x: number; y: number } | null
  bordersData?: { binary?: any; features?: any[] } | null
  cascadeIndex?: number
  city: CityFullRecord | CityPoint | null
  cityKey?: string
  currentYear: number
  embedded?: boolean
  fetchFullCityRecord?: (arg0_key: string, arg1_hints?: FetchFullCityHints) => Promise<CityFullRecord | null>
  focusPulse?: number
  onBack?: () => void
  onCenterCity?: () => void
  onClose: () => void
  onFocus?: () => void
  onSelectCountry?: (arg0_state_id?: number | string, arg0_country_name?: string) => void
  panelId?: string
  sidebarWidth?: number
  zIndex?: number
}

/**
 * Truncates city name to at most 3 city names with '...', or 40 characters maximum limit,
 * whichever is shorter.
 *
 * @param {string} arg0_name
 * @returns {string}
 */
function formatPanelCityName (arg0_name: string): string {
  //Convert from parameters
  let name = arg0_name || ''

  //Guard clauses
  if (!name)
    return 'Settlement'

  //Function body
  let parts = name.split(';').map((s) => s.trim()).filter(Boolean)
  let joined: string

  if (parts.length > 3) {
    joined = parts.slice(0, 3).join('; ') + '...'
  } else {
    joined = parts.join('; ')
  }

  if (joined.length > 40)
    joined = joined.substring(0, 37).trim() + '...'

  //Return statement
  return joined || name
}

/**
 * Interactive statistics and historical properties panel for a selected city.
 * Anchored to the map settlement location with strictly compliant theme:
 * Non-interactive text is pure white, interactive elements are red.
 *
 * @param {CityDetailsPanelProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let CityDetailsPanel: React.FC<CityDetailsPanelProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let anchor_pos = props.anchorPos
  let borders_data_param = props.bordersData
  let cascade_index = props.cascadeIndex ?? 0
  let prop_city = props.city
  let prop_city_key = props.cityKey
  let current_year = props.currentYear
  let embedded = Boolean(props.embedded)
  let fetch_full_city_record = props.fetchFullCityRecord
  let focus_pulse = props.focusPulse ?? 0
  let on_back = props.onBack
  let on_center_city = props.onCenterCity
  let on_close = props.onClose
  let on_focus = props.onFocus
  let on_select_country = props.onSelectCountry
  let panel_id = props.panelId || 'dataview-city-details-panel'
  let sidebar_width = props.sidebarWidth
  let z_index = props.zIndex

  //Declare local instance variables
  let active_metric_label: string
  let active_metric_tab: 'population' | 'area' | 'density'
  let area_at_year: number | undefined
  let borders_data: { binary?: any; features?: any[] } | null | undefined
  let chart_option: any
  let city: CityFullRecord | CityPoint | null
  let completed_fetch: { fetcher: CityDetailsPanelProps['fetchFullCityRecord']; key: string } | null
  let density_at_year: number | undefined
  let display_city_name: string
  let explicit_is_cap: boolean | undefined
  let format: ReturnType<typeof useLocalisation>['format']
  let formatted_current_year: string
  let full_record: CityFullRecord | null
  let has_prop_series: boolean
  let hydrated_state: { data: CityFullRecord; requested_key: string } | null
  let is_capital: boolean
  let is_current_fetch_done: boolean
  let is_loading_city: boolean
  let is_loading_series: boolean
  let localisation: ReturnType<typeof useLocalisation>
  let needs_fetch: boolean
  let other_names_list: string[]
  let polity_name: string | undefined
  let pop_at_year: number
  let prop_hints_ref = useRef<FetchFullCityHints | undefined>(undefined)
  let resolved_city_key: string | null
  let resolved_sources: string[]
  let set_active_metric_tab: React.Dispatch<React.SetStateAction<'population' | 'area' | 'density'>>
  let set_completed_fetch: React.Dispatch<React.SetStateAction<{ fetcher: CityDetailsPanelProps['fetchFullCityRecord']; key: string } | null>>
  let set_hydrated_state: React.Dispatch<React.SetStateAction<{ data: CityFullRecord; requested_key: string } | null>>
  let set_is_loading_city: React.Dispatch<React.SetStateAction<boolean>>
  let shadow_series_data: Array<[number, number]>
  let t: ReturnType<typeof useLocalisation>['t']
  let timeseries_data: Array<[number, number]>
  let x_max: number | undefined
  let x_min: number | undefined

  //Function body
  localisation = useLocalisation()
  borders_data = borders_data_param
  format = localisation.format
  t = localisation.t

  ;[active_metric_tab, set_active_metric_tab] = useState<'population' | 'area' | 'density'>('population')
  ;[completed_fetch, set_completed_fetch] = useState<{ fetcher: CityDetailsPanelProps['fetchFullCityRecord']; key: string } | null>(null)
  ;[hydrated_state, set_hydrated_state] = useState<{ data: CityFullRecord; requested_key: string } | null>(null)
  ;[is_loading_city, set_is_loading_city] = useState<boolean>(false)

  resolved_city_key = prop_city_key || (prop_city ? String(prop_city.key || prop_city.id || '') : null)

  let prop_raw_coords = (prop_city as any)?.rawCoords
  let prop_coords = (prop_city as any)?.coords
  let resolved_hint_coords: [number, number] | undefined
  if (prop_raw_coords && Number.isFinite(prop_raw_coords[0]) && Number.isFinite(prop_raw_coords[1])) {
    resolved_hint_coords = [prop_raw_coords[1], prop_raw_coords[0]]
  } else if (prop_coords && Number.isFinite(prop_coords[0]) && Number.isFinite(prop_coords[1])) {
    resolved_hint_coords = (Math.abs(prop_coords[0]) > 90 && Math.abs(prop_coords[1]) <= 90)
      ? [prop_coords[1], prop_coords[0]]
      : [prop_coords[0], prop_coords[1]]
  }
  prop_hints_ref.current = prop_city
    ? {
        coords: resolved_hint_coords,
        country: prop_city.country || undefined,
        name: prop_city.name || undefined,
      }
    : undefined

  let prop_pop = (prop_city as any)?.population
  has_prop_series = Boolean(
    prop_city &&
    prop_pop &&
    typeof prop_pop === 'object' &&
    Object.keys(prop_pop).length > 0 &&
    ((prop_city as any).resolved_sources !== undefined || (prop_city as any).source === undefined)
  )
  needs_fetch = Boolean(resolved_city_key && fetch_full_city_record && !has_prop_series)
  is_current_fetch_done = Boolean(
    completed_fetch &&
    completed_fetch.key === resolved_city_key &&
    completed_fetch.fetcher === fetch_full_city_record
  )
  is_loading_series = Boolean(needs_fetch && (is_loading_city || !is_current_fetch_done))

  useEffect(() => {
    if (!resolved_city_key || !fetch_full_city_record || has_prop_series) {
      set_is_loading_city(false)
      return
    }
    let active = true
    set_is_loading_city(true)
    fetch_full_city_record(resolved_city_key, prop_hints_ref.current)
      .then((arg0_rec) => {
        if (!active)
          return
        if (arg0_rec)
          set_hydrated_state({ data: arg0_rec, requested_key: resolved_city_key! })
        set_completed_fetch({ fetcher: fetch_full_city_record, key: resolved_city_key! })
        set_is_loading_city(false)
      })
      .catch(() => {
        if (!active)
          return
        set_completed_fetch({ fetcher: fetch_full_city_record, key: resolved_city_key! })
        set_is_loading_city(false)
      })
    return () => {
      active = false
    }
  }, [resolved_city_key, fetch_full_city_record, has_prop_series])

  city = useMemo(() => {
    let valid_hydrated = hydrated_state && (
      !resolved_city_key ||
      hydrated_state.requested_key === resolved_city_key ||
      hydrated_state.data.key === resolved_city_key ||
      String(hydrated_state.data.id) === resolved_city_key
    )
      ? hydrated_state.data
      : null
    if (valid_hydrated && prop_city) {
      return {
        ...prop_city,
        ...valid_hydrated,
        coords: valid_hydrated.coords || prop_city.coords,
        name: prop_city.name || valid_hydrated.name,
        population: (typeof valid_hydrated.population === 'object' && valid_hydrated.population) ? valid_hydrated.population : prop_city.population,
      } as CityFullRecord
    }
    return valid_hydrated || prop_city
  }, [hydrated_state, prop_city, resolved_city_key])

  let is_light_mode = useDataviewIsLightMode()
  full_record = city ? (city as CityFullRecord) : null
  resolved_sources = Array.isArray(full_record?.resolved_sources) ? full_record.resolved_sources : []
  formatted_current_year = UfDate.formatYear(current_year, localisation.locale)
  display_city_name = city
    ? formatPanelCityName(
        city.historical_names && city.historical_names.length > 0
          ? resolveHistoricalCityName(city as any, current_year)
          : ((city as any).reconciled_name || (city as any).ghsl_name || city.name)
      )
    : ''

  explicit_is_cap = (city as any)?.isCapital !== undefined
    ? Boolean((city as any).isCapital)
    : ((city as any)?.is_capital !== undefined ? Boolean((city as any).is_capital) : undefined)

  is_capital = explicit_is_cap !== undefined
    ? explicit_is_cap
    : Boolean(
        ((city as any)?.capital_records && isCityCapitalAtYear(city as any, current_year)) ||
        ((city as any)?.capital && isCityCapitalAtYear(city as any, current_year))
      )

  polity_name =
    (city as any)?.capitalOf ||
    (city as any)?.capital_state_name ||
    (city as any)?.capitalStateName

  let resolved_border_features = (borders_data?.features && borders_data.features.length > 0)
    ? borders_data.features
    : (borders_data?.binary ? extractCompactBorderFeaturesFromBinary(borders_data.binary) : null)

  if (resolved_border_features && resolved_border_features.length > 0) {
    let sid = (city as any)?.capital_state_id || (city as any)?.capitalStateId
    let matched_feat = sid !== undefined
      ? resolved_border_features.find((arg0_f: any) => {
          let p = arg0_f?.properties || arg0_f
          return p?.state_id === sid || p?.state_id === Number(sid)
        })
      : null
    let matched_props = matched_feat ? (matched_feat.properties || matched_feat) : null

    if (matched_props?.is_acapital) {
      is_capital = false
      polity_name = undefined
    } else if (sid !== undefined && !polity_name && matched_props?.name) {
      polity_name = matched_props.name
      is_capital = true
    }

    if (!is_capital || !polity_name) {
      let c_lat = (city as any)?.rawCoords ? (city as any).rawCoords[1] : ((city as any)?.lat !== undefined ? (city as any).lat : (city?.coords ? city.coords[0] : undefined))
      let c_lon = (city as any)?.rawCoords ? (city as any).rawCoords[0] : ((city as any)?.lon !== undefined ? (city as any).lon : (city?.coords ? city.coords[1] : undefined))
      if (c_lat !== undefined && c_lon !== undefined) {
        let best_cand: { area: number; polity_name: string; state_id?: number | string } | null = null
        let city_country = (city?.country || (city as any)?.country || '').toLowerCase().trim()

        for (let feat of resolved_border_features) {
          let props = feat?.properties || feat
          if (!props || props.is_acapital)
            continue
          let cap_coords = (props.cap_coords && Array.isArray(props.cap_coords) && props.cap_coords.length >= 2)
            ? props.cap_coords
            : (props.caplong !== undefined && props.caplat !== undefined ? [Number(props.caplong), Number(props.caplat)] : null)
          if (cap_coords) {
            let dist = Math.hypot(c_lon - cap_coords[0], c_lat - cap_coords[1])
            if (dist <= 0.20) {
              if (props.capkey && (city as any)?.key && props.capkey !== (city as any).key && props.capkey !== (city as any).id)
                continue

              let f_bbox = feat?.bbox || props.bbox
              let f_area = (props.area !== undefined && Number.isFinite(Number(props.area)) && Number(props.area) > 0) ? Number(props.area) : 0
              if (f_area <= 0 && f_bbox && Array.isArray(f_bbox) && f_bbox.length >= 4)
                f_area = Math.max(0, (f_bbox[2] - f_bbox[0])*(f_bbox[3] - f_bbox[1]))

              let cand = {
                area: f_area,
                polity_name: props.name || '',
                state_id: props.state_id,
              }
              if (!best_cand || shouldReplaceSharedCapital(best_cand, cand, city_country))
                best_cand = cand
            }
          }
        }

        if (best_cand) {
          is_capital = true
          if (!polity_name && best_cand.polity_name)
            polity_name = best_cand.polity_name
          if ((city as any) && !(city as any).capital_state_id && best_cand.state_id !== undefined) {
            (city as any).capital_state_id = best_cand.state_id
          }
        }
      }
    }
  }

  if (!is_capital) {
    polity_name = undefined
  }

  //Extract population for current year via log-linear interpolation matching the server binary engine
  pop_at_year = 0
  if (full_record?.population && typeof full_record.population === 'object') {
    let yr_str = String(current_year)
    if (full_record.population[yr_str] !== undefined) {
      pop_at_year = full_record.population[yr_str]
    } else {
      let yrs = Object.keys(full_record.population).map(Number).filter(Number.isFinite).sort((arg0_a, arg0_b) => arg0_a - arg0_b)
      if (yrs.length > 0) {
        if (current_year <= yrs[0]) {
          pop_at_year = full_record.population[String(yrs[0])] || 0
        } else if (current_year >= yrs[yrs.length - 1]) {
          pop_at_year = full_record.population[String(yrs[yrs.length - 1])] || 0
        } else {
          let hi = yrs.length
          let lo = 0
          for (let z = 0; z < 32 && lo < hi; z++) {
            let mid = (lo + hi) >> 1
            if (yrs[mid] < current_year)
              lo = mid + 1
            else
              hi = mid
          }
          let idx = Math.max(1, Math.min(yrs.length - 1, lo))
          let y0 = yrs[idx - 1]
          let y1 = yrs[idx]
          let p0 = full_record.population[String(y0)] || 0
          let p1 = full_record.population[String(y1)] || 0
          let dt = y1 - y0
          let max_gap = getMaxTemporalInterpolationGap(y0, y1)

          if (dt > max_gap && current_year > y0 && current_year < y1) {
            pop_at_year = 0
          } else if (p0 >= 0.01 && p1 >= 0.01 && dt > 0) {
            let calc_pop = p0*Math.pow(p1/p0, (current_year - y0)/dt)
            pop_at_year = calc_pop >= 1 ? Math.round(calc_pop) : Math.round(calc_pop*1000)/1000
          } else if (p0 < 0.01) {
            pop_at_year = 0
          } else if (p1 < 0.01 && dt > 0) {
            let decay_pop = p0*(1 - (current_year - y0)/dt)
            pop_at_year = decay_pop >= 1 ? Math.round(decay_pop) : (decay_pop >= 0.01 ? Math.round(decay_pop*1000)/1000 : 0)
          }
        }
      }
    }
  } else if (typeof (city as any).population === 'number') {
    pop_at_year = (city as any).population
  }

  //Extract area for current year (safely handle primitive vs dictionary)
  area_at_year = undefined
  if (full_record?.area && typeof full_record.area === 'object') {
    let yr_str = String(current_year)
    if (full_record.area[yr_str] !== undefined && !Number.isNaN(full_record.area[yr_str])) {
      area_at_year = full_record.area[yr_str]
    } else {
      let a_yrs = Object.keys(full_record.area).map(Number).sort((arg0_a, arg0_b) => arg0_a - arg0_b)
      let best_a_yr: number | null = null
      for (let i = 0; i < a_yrs.length; i++) {
        if (a_yrs[i] <= current_year)
          best_a_yr = a_yrs[i]
      }
      if (best_a_yr === null && a_yrs.length > 0)
        best_a_yr = a_yrs[a_yrs.length - 1]
      if (best_a_yr !== null) {
        let a_val = full_record.area[String(best_a_yr)]
        if (typeof a_val === 'number' && !Number.isNaN(a_val))
          area_at_year = a_val
      }
    }
  } else if (typeof (city as any).area === 'number' && !Number.isNaN((city as any).area)) {
    area_at_year = (city as any).area
  }

  //Extract density for current year (safely handle primitive vs dictionary)
  density_at_year = undefined
  if (full_record?.density && typeof full_record.density === 'object') {
    let yr_str = String(current_year)
    if (full_record.density[yr_str] !== undefined && !Number.isNaN(full_record.density[yr_str])) {
      density_at_year = full_record.density[yr_str]
    } else {
      let d_yrs = Object.keys(full_record.density).map(Number).sort((arg0_a, arg0_b) => arg0_a - arg0_b)
      let best_d_yr: number | null = null
      for (let i = 0; i < d_yrs.length; i++) {
        if (d_yrs[i] <= current_year)
          best_d_yr = d_yrs[i]
      }
      if (best_d_yr === null && d_yrs.length > 0)
        best_d_yr = d_yrs[d_yrs.length - 1]
      if (best_d_yr !== null) {
        let d_val = full_record.density[String(best_d_yr)]
        if (typeof d_val === 'number' && !Number.isNaN(d_val))
          density_at_year = d_val
      }
    }
  } else if (typeof (city as any).density === 'number' && !Number.isNaN((city as any).density)) {
    density_at_year = (city as any).density
  }

  //Fallback: Calculate density from population and area if density is missing
  if ((density_at_year === undefined || Number.isNaN(density_at_year)) && pop_at_year >= 0.01 && area_at_year && area_at_year > 0) {
    density_at_year = pop_at_year / area_at_year
  }

  //Extract other recorded names
  other_names_list = []
  if (full_record?.other_names) {
    if (Array.isArray(full_record.other_names)) {
      other_names_list.push(...full_record.other_names)
    } else if (typeof full_record.other_names === 'string') {
      other_names_list.push(full_record.other_names)
    }
  }
  if (full_record?.original_names) {
    if (Array.isArray(full_record.original_names)) {
      other_names_list.push(...full_record.original_names)
    } else if (typeof full_record.original_names === 'string') {
      other_names_list.push(full_record.original_names)
    }
  }
  if (city)
    other_names_list = Array.from(new Set(other_names_list)).filter((arg0_n) => arg0_n !== city.name)

  //Assemble timeseries for selected tab
  timeseries_data = useMemo(() => {
    if (!full_record)
      return []

    let target_obj: Record<string, number> | undefined
    if (active_metric_tab === 'population' && typeof full_record.population === 'object')
      target_obj = full_record.population
    else if (active_metric_tab === 'area' && typeof full_record.area === 'object')
      target_obj = full_record.area
    else if (active_metric_tab === 'density' && typeof full_record.density === 'object')
      target_obj = full_record.density

    if (!target_obj)
      return []

    let entries = Object.entries(target_obj)
    let points: Array<[number, number]> = []

    for (let i = 0; i < entries.length; i++) {
      let yr = Number(entries[i][0])
      let raw_val = entries[i][1]
      let val = typeof raw_val === 'number' ? raw_val : Number(raw_val)
      if (Number.isFinite(yr) && Number.isFinite(val))
        points.push([yr, val])
    }
    points.sort((arg0_a, arg0_b) => arg0_a[0] - arg0_b[0])

    return points
  }, [full_record, active_metric_tab])

  shadow_series_data = useMemo(() => buildUniformMinimapShadowSeries(timeseries_data, 240), [timeseries_data])
  x_min = timeseries_data.length > 0 ? timeseries_data[0][0] : undefined
  x_max = timeseries_data.length > 0 ? timeseries_data[timeseries_data.length - 1][0] : undefined

  //Construct ECharts configuration - styled with red active theme and crisp typography
  chart_option = useMemo(() => {
    if (!city)
      return {}

    let theme = getDataviewEChartsTheme(is_light_mode)
    let line_color = '#ef4444'
    let metric_label = active_metric_tab === 'population'
      ? t.mapPanels.cityDetails.population
      : active_metric_tab === 'area'
        ? t.mapPanels.cityDetails.areaKm2
        : t.mapPanels.cityDetails.densityPeopleKm2

    let is_current_in_domain = x_min !== undefined && x_max !== undefined && current_year >= x_min && current_year <= x_max

    return {
      animation: false,
      dataZoom: [
        {
          filterMode: 'filter',
          type: 'inside',
          xAxisIndex: [1, 0],
        },
        {
          backgroundColor: is_light_mode ? 'rgba(0, 0, 0, 0.05)' : 'rgba(15, 23, 42, 0.6)',
          borderColor: theme.axisLineColor,
          bottom: 2,
          brushSelect: false,
          fillerColor: 'rgba(239, 68, 68, 0.3)',
          filterMode: 'filter',
          handleStyle: {
            borderColor: '#ef4444',
            color: '#ef4444',
          },
          height: 14,
          labelFormatter: (arg0_v: number) => UfDate.formatYear(Math.round(arg0_v), localisation.locale),
          moveHandleStyle: {
            color: '#ef4444',
          },
          showDataShadow: true,
          textStyle: {
            color: theme.textMuted,
            fontSize: 9,
          },
          type: 'slider',
          xAxisIndex: [1, 0],
        },
      ],
      grid: {
        bottom: 34,
        left: 55,
        right: 20,
        top: 20,
      },
      series: [
        {
          areaStyle: {
            color: {
              colorStops: [
                { color: 'rgba(239, 68, 68, 0.35)', offset: 0 },
                { color: 'rgba(239, 68, 68, 0.02)', offset: 1 },
              ],
              type: 'linear',
              x: 0,
              x2: 0,
              y: 0,
              y2: 1,
            },
          },
          data: timeseries_data,
          itemStyle: {
            color: line_color,
          },
          lineStyle: {
            color: line_color,
            width: 2,
          },
          markLine: {
            data: is_current_in_domain ? [
              {
                label: {
                  color: theme.textPrimary,
                  fontSize: 10,
                  formatter: `${UfDate.formatYear(current_year, localisation.locale)}`,
                  position: 'insideEndTop',
                },
                lineStyle: {
                  color: '#ef4444',
                  type: 'dashed',
                  width: 1.5,
                },
                name: t.mapPanels.cityDetails.currentYear,
                xAxis: current_year,
              },
            ] : [],
            silent: true,
            symbol: 'none',
          },
          name: metric_label,
          showSymbol: timeseries_data.length < 30,
          smooth: true,
          symbolSize: 4,
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
        },
        {
          animation: false,
          data: shadow_series_data,
          emphasis: { disabled: true },
          lineStyle: { opacity: 0, width: 0 },
          name: ECHARTS_MINIMAP_SHADOW_SERIES_NAME,
          showSymbol: false,
          silent: true,
          tooltip: { show: false },
          type: 'line',
          xAxisIndex: 1,
          yAxisIndex: 1,
        },
      ],
      tooltip: createDataviewEChartsTooltip({
        formatter: function (arg0_params: any) {
          let p = Array.isArray(arg0_params)
            ? (arg0_params.find((arg0_item: any) => arg0_item?.seriesName !== ECHARTS_MINIMAP_SHADOW_SERIES_NAME) || arg0_params[0])
            : arg0_params
          if (!p?.data)
            return ''
          let yr = p.data[0]
          let v = p.data[1]
          let yr_str = UfDate.formatYear(yr, localisation.locale)
          let v_str = Math.round(v).toLocaleString('de-DE')
          return buildDataviewTooltipHtml({
            rows: [{ label: metric_label, value: v_str }],
            title: `${t.mapPanels.cityDetails.year} ${yr_str}`,
          })
        },
        trigger: 'axis',
      }),
      xAxis: [
        {
          axisLabel: {
            color: theme.textMuted,
            fontSize: 10,
            formatter: (arg0_v: number) => UfDate.formatYear(arg0_v, localisation.locale),
          },
          axisLine: { lineStyle: { color: theme.axisLineColor } },
          max: x_max,
          min: x_min,
          splitLine: { show: false },
          type: 'value',
        },
        {
          axisPointer: { show: false },
          max: x_max,
          min: x_min,
          show: false,
          silent: true,
          type: 'value',
        },
      ],
      yAxis: [
        {
          axisLabel: {
            color: theme.textMuted,
            fontSize: 10,
            formatter: (arg0_v: number) => {
              if (arg0_v >= 1000000)
                return `${(arg0_v / 1000000).toFixed(1)}M`
              if (arg0_v >= 1000)
                return `${Math.round(arg0_v / 1000)}k`
              return String(arg0_v)
            },
          },
          axisLine: { lineStyle: { color: theme.axisLineColor } },
          splitLine: { lineStyle: { color: theme.axisSplitLineColor } },
          type: 'value',
        },
        {
          axisPointer: { show: false },
          show: false,
          silent: true,
          type: 'value',
        },
      ],
    }
  }, [timeseries_data, shadow_series_data, x_min, x_max, active_metric_tab, current_year, city, is_light_mode, localisation.locale, t])

  //Guard clauses
  if (!city)
    return null

  let header_el = !embedded ? (
    <div className="flex items-start justify-between py-2.5 px-3 border-b border-border/60">
      <div className="flex items-center gap-2 min-w-0 pr-2">
        {on_back && (
          <button
            type="button"
            onClick={on_back}
            className="w-7 h-7 rounded-none bg-muted/40 border border-border hover:bg-muted/80 hover:border-primary/60 flex items-center justify-center shrink-0 text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
            title={t.mapPanels.cityDetails.back || 'Back'}
          >
            <Icon name="arrow_back" className="text-sm" />
          </button>
        )}
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <Icon name="location_city" className="text-primary text-base shrink-0" />
            <span className="font-bold text-sm truncate text-foreground" title={city.name}>
              {display_city_name}
            </span>
            {is_capital && (
              <span className="text-xs font-normal text-muted-foreground">
                ({t.mapPanels.cityDetails.capitalBadge || 'Capital'})
              </span>
            )}
          </div>
          <div className="text-[11px] text-muted-foreground truncate mt-0.5">
            {[city.country, resolveRegionDisplayName(city.region)].filter(Boolean).join(' • ') || t.mapPanels.cityDetails.urbanSettlement}
            {city.coords && ` [${city.coords[0].toFixed(2)}°, ${city.coords[1].toFixed(2)}°]`}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {on_center_city && (
          <button
            type="button"
            onClick={on_center_city}
            className="p-1 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
            title={(t.mapPanels.cityDetails as any).centerOnMap || 'Center on map'}
          >
            <Icon name="my_location" className="text-sm" />
          </button>
        )}
        <button
          type="button"
          onClick={on_close}
          className="p-1 text-muted-foreground hover:text-primary transition-colors cursor-pointer"
          title={t.mapPanels.cityDetails.closeCityDetails}
        >
          <Icon name="close" className="text-sm" />
        </button>
      </div>
    </div>
  ) : null

  active_metric_label = active_metric_tab === 'population'
    ? t.mapPanels.cityDetails.population
    : active_metric_tab === 'area'
      ? t.mapPanels.cityDetails.area
      : t.mapPanels.cityDetails.density

  //Return statement
  return (
    <DraggableInfoPopup
      id={panel_id}
      anchorPos={anchor_pos}
      cascadeIndex={cascade_index}
      defaultWidth={384}
      embedded={embedded}
      embeddedClassName="w-full text-foreground select-none font-sans space-y-2"
      focusPulse={focus_pulse}
      header={header_el}
      maxHeight={500}
      minHeight={260}
      minWidth={320}
      onFocus={on_focus}
      sidebarWidth={sidebar_width}
      zIndex={z_index}
    >
      <div className={embedded ? 'w-full space-y-2' : 'flex-1 min-h-0 bg-card overflow-y-auto overflow-x-hidden custom-scrollbar p-3 pt-2'}>

      {embedded && (
        <div className="pb-1 text-[11px] text-muted-foreground border-b border-border/60 flex items-center justify-between">
          <div className="flex items-center gap-1.5 min-w-0">
            {on_back && (
              <button
                type="button"
                onClick={on_back}
                className="p-0.5 text-muted-foreground hover:text-foreground cursor-pointer shrink-0 transition-colors"
                title={t.mapPanels.cityDetails.back || 'Back'}
              >
                <Icon name="arrow_back" className="text-xs" />
              </button>
            )}
            <div className="truncate">
              {[city.country, resolveRegionDisplayName(city.region)].filter(Boolean).join(' • ') || t.mapPanels.cityDetails.urbanSettlement}
              {city.coords && ` [${city.coords[0].toFixed(2)}°, ${city.coords[1].toFixed(2)}°]`}
            </div>
          </div>
          {is_capital && (
            <span className="text-xs font-normal text-muted-foreground">
              ({t.mapPanels.cityDetails.capitalBadge || 'Capital'})
            </span>
          )}
        </div>
      )}

      {/* Capital of Polity */}
      {is_capital && polity_name && (
        <div className="py-1 text-[11px] text-muted-foreground/90 border-b border-border/30 flex items-baseline gap-1.5">
          <span className="text-muted-foreground font-semibold shrink-0">{t.mapPanels.cityDetails.capitalOf || 'Capital of:'}</span>
          {on_select_country ? (
            <button
              type="button"
              data-ui-micro="true"
              onClick={(arg0_e) => {
                arg0_e.stopPropagation()
                on_select_country((city as any)?.capital_state_id || (city as any)?.capitalStateId, polity_name)
              }}
              className="p-0 m-0 text-[11px] leading-normal text-foreground font-medium underline hover:text-primary cursor-pointer transition-colors text-left"
              title={`View ${polity_name} details`}
            >
              {polity_name}
            </button>
          ) : (
            <span className="text-foreground font-medium">{polity_name}</span>
          )}
        </div>
      )}

      {/* Historical & Also Recorded Names */}
      {((city && (city as any).historical_names && (city as any).historical_names.length > 0) || other_names_list.length > 0) && (
        <div className="py-1 text-[10px] text-muted-foreground/90 border-b border-border/30 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          {city && (city as any).historical_names && (city as any).historical_names.length > 0 && (
            <div>
              <span className="text-muted-foreground font-semibold">{t.mapPanels.cityDetails.historicalNames} </span>
              <span className="text-foreground/90">
                {((city as any).historical_names as Array<{ date: string; name: string }>).map((arg0_h) => `${arg0_h.name} (${arg0_h.date})`).join(' • ')}
              </span>
            </div>
          )}
          {other_names_list.length > 0 && (
            <div>
              <span className="text-muted-foreground font-semibold">{t.mapPanels.cityDetails.alsoRecordedAs} </span>
              <span>{other_names_list.slice(0, 4).join(', ')}</span>
              {other_names_list.length > 4 && <span> (+{other_names_list.length - 4} more)</span>}
            </div>
          )}
        </div>
      )}

      {/* Current Timeline Year Statistics Cards - Pure White Values (Strict Theme) */}
      <div className="grid grid-cols-3 gap-1.5 my-2">
        <div className="bg-muted/30 border border-border/50 p-1.5 text-center">
          <div className="text-[9px] text-muted-foreground uppercase tracking-wider">{t.mapPanels.cityDetails.population}</div>
          <div className="text-xs font-bold font-mono text-foreground truncate mt-0.5">
            {pop_at_year >= 0.01 ? Math.round(pop_at_year).toLocaleString('de-DE') : '–'}
          </div>
          <div className="text-[9px] text-muted-foreground/70 mt-0.2">{formatted_current_year}</div>
        </div>

        <div className="bg-muted/30 border border-border/50 p-1.5 text-center">
          <div className="text-[9px] text-muted-foreground uppercase tracking-wider">{t.mapPanels.cityDetails.areaKm2}</div>
          <div className="text-xs font-bold font-mono text-foreground truncate mt-0.5">
            {area_at_year !== undefined && !Number.isNaN(area_at_year) && area_at_year > 0
              ? `${Math.round(area_at_year).toLocaleString('de-DE')} km²`
              : '–'}
          </div>
          <div className="text-[9px] text-muted-foreground/70 mt-0.2">{t.mapPanels.cityDetails.estimated}</div>
        </div>

        <div className="bg-muted/30 border border-border/50 p-1.5 text-center">
          <div className="text-[9px] text-muted-foreground uppercase tracking-wider">{t.mapPanels.cityDetails.density}</div>
          <div className="text-xs font-bold font-mono text-foreground truncate mt-0.5">
            {density_at_year !== undefined && !Number.isNaN(density_at_year) && density_at_year > 0
              ? `${Math.round(density_at_year).toLocaleString('de-DE')}/km²`
              : '–'}
          </div>
          <div className="text-[9px] text-muted-foreground/70 mt-0.2">{t.mapPanels.cityDetails.peoplePerKm2}</div>
        </div>
      </div>

      {/* Metric Selector Tabs for ECharts Curve - Red Interactive Theme */}
      <div className="flex items-center justify-between border-b border-border/60 pb-1 mt-1">
        <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{t.mapPanels.cityDetails.historicalTrajectory}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => set_active_metric_tab('population')}
            className={`h-5 px-1.5 inline-flex items-center justify-center text-[10px] leading-none font-medium rounded-none border transition-colors cursor-pointer ${
              active_metric_tab === 'population'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
            }`}
          >
            {t.mapPanels.cityDetails.population}
          </button>
          {full_record?.area && (
            <button
              type="button"
              onClick={() => set_active_metric_tab('area')}
              className={`h-5 px-1.5 inline-flex items-center justify-center text-[10px] leading-none font-medium rounded-none border transition-colors cursor-pointer ${
                active_metric_tab === 'area'
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
              }`}
            >
              {t.mapPanels.cityDetails.area}
            </button>
          )}
          {full_record?.density && (
            <button
              type="button"
              onClick={() => set_active_metric_tab('density')}
              className={`h-5 px-1.5 inline-flex items-center justify-center text-[10px] leading-none font-medium rounded-none border transition-colors cursor-pointer ${
                active_metric_tab === 'density'
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
              }`}
            >
              {t.mapPanels.cityDetails.density}
            </button>
          )}
        </div>
      </div>

      {/* Historical Timeseries Chart */}
      <div className="h-40 w-full mt-1">
        {timeseries_data.length > 0 ? (
          <ReactECharts
            key={`${resolved_city_key || 'city'}-${active_metric_tab}-${x_min ?? 'none'}-${x_max ?? 'none'}`}
            notMerge={false}
            option={chart_option}
            style={{ height: '100%', width: '100%' }}
          />
        ) : is_loading_series ? (
          <div className="h-full flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <Icon name="sync" className="animate-spin text-sm text-primary" />
            <span>{format(t.mapPanels.cityDetails.loadingRecords || 'Loading historical £1£ records...', active_metric_label)}</span>
          </div>
        ) : (
          <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
            {format(t.mapPanels.cityDetails.noHistoricalRecords, active_metric_label)}
          </div>
        )}
      </div>

      {/* Isomorphic Collapsible MLA-9 Provenance Citations */}
      {resolved_sources.length > 0 && (
        <SourcesSection
          className="mt-2 space-y-2"
          label={t.mapPanels.cityDetails.sources || 'Sources'}
          maxHeightClass="max-h-40"
          sourceIds={String(full_record?.source ?? '')}
          sources={resolved_sources}
        />
      )}
      </div>
    </DraggableInfoPopup>
  )
}
