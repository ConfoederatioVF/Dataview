import React, { useMemo, useState, useEffect, useRef } from 'react'
import ReactECharts from 'echarts-for-react'
import { onServerReconnect, onStadesterUpdate } from '@framework/config/config_hot_reload.ts'
import { CityPoint, StadesterDatasetId } from '@framework/geopng/types.ts'
import { buildDataviewTooltipHtml, createDataviewEChartsTooltip, getDataviewEChartsTheme, useDataviewIsLightMode } from '@ui/components/echarts_tooltip'
import { Icon } from '@ui/components/icon'
import { UfDate } from '@framework/utils/uf_date'
import { getPrimaryCityName } from '@framework/stadester/city_name_framework'
import { REGION_DEFINITIONS, resolveRegionCssColour, resolveRegionIndex } from '@framework/stadester/stadester_colours.ts'
import { getStadesterCacheVersion } from '@framework/stadester/stadester_cache_version.ts'
import { resolveStadesterDateQuery } from '@framework/stadester/stadester_utils.ts'
import { resolveDefaultStadesterDataset } from '@framework/stadester/stadester_versions.ts'
import { STADESTER_CONFIG } from '@common'
import { useLocalisation } from '@localisation'

export interface LargestCitiesChartProps {
  currentYear: number
  dataset?: StadesterDatasetId
  isPlaying?: boolean
  onSelectCity?: (arg0_key: string) => void
  refreshNonce?: number
  regionPalette?: string
}

/**
 * Special analytical chart displaying the ranked largest cities at the current timeline year.
 *
 * @param {LargestCitiesChartProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let LargestCitiesChart: React.FC<LargestCitiesChartProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let current_year = props.currentYear
  let dataset = props.dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
  let is_playing = Boolean(props.isPlaying)
  let on_select_city = props.onSelectCity
  let refresh_nonce = props.refreshNonce ?? 0
  let region_palette = props.regionPalette || 'Default'

  //Declare local instance variables
  let cities_list: CityPoint[]
  let container_height: number
  let container_ref = useRef<HTMLDivElement>(null)
  let container_width: number
  let current_page: number
  let date_query = resolveStadesterDateQuery(current_year, is_playing)
  let echart_option: any
  let echart_ref = useRef<any>(null)
  let effective_cities: CityPoint[]
  let format: ReturnType<typeof useLocalisation>['format']
  let handle_next_page: () => void
  let handle_prev_page: () => void
  let is_loading: boolean
  let limit: number
  let live_rev: number
  let localisation: ReturnType<typeof useLocalisation>
  let page: number
  let page_size: number
  let paged_cities: CityPoint[]
  let set_cities_list: React.Dispatch<React.SetStateAction<CityPoint[]>>
  let set_container_height: React.Dispatch<React.SetStateAction<number>>
  let set_container_width: React.Dispatch<React.SetStateAction<number>>
  let set_is_loading: React.Dispatch<React.SetStateAction<boolean>>
  let set_limit: React.Dispatch<React.SetStateAction<number>>
  let set_live_rev: React.Dispatch<React.SetStateAction<number>>
  let set_page: React.Dispatch<React.SetStateAction<number>>
  let t: ReturnType<typeof useLocalisation>['t']
  let total_pages: number

  //Function body
  let is_light_mode = useDataviewIsLightMode()
  let last_size_ref = useRef<{ h: number; w: number }>({ h: 0, w: 0 })
  localisation = useLocalisation()
  format = localisation.format
  t = localisation.t
  let formatted_year = UfDate.formatYear(date_query.year, localisation.locale)

  ;[cities_list, set_cities_list] = useState<CityPoint[]>([])
  ;[container_height, set_container_height] = useState<number>(240)
  ;[container_width, set_container_width] = useState<number>(640)
  ;[is_loading, set_is_loading] = useState<boolean>(false)
  ;[limit, set_limit] = useState<number>(15)
  ;[live_rev, set_live_rev] = useState<number>(0)
  ;[page, set_page] = useState<number>(0)

  //Refresh automatically when the backend Stadestér store updates or reconnects
  useEffect(() => {
    let unsub_update = onStadesterUpdate(() => {
      set_live_rev((arg0_v) => arg0_v + 1)
    })
    let unsub_reconnect = onServerReconnect(() => {
      set_live_rev((arg0_v) => arg0_v + 1)
    })
    return () => {
      unsub_update()
      unsub_reconnect()
    }
  }, [])

  //Resize observer to dynamically adapt page size and bar dimensions with integer delta threshold (no 1-2px static jitter)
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

  effective_cities = cities_list.slice(0, limit)
  page_size = Math.max(3, Math.min(limit, Math.floor(Math.max(60, container_height - 30) / 21)))
  total_pages = Math.max(1, Math.ceil(effective_cities.length / page_size))
  current_page = Math.min(page, Math.max(0, total_pages - 1))
  paged_cities = effective_cities.slice(current_page * page_size, (current_page + 1) * page_size)

  handle_next_page = function () {
    if (page < total_pages - 1)
      set_page(page + 1)
  }

  handle_prev_page = function () {
    if (page > 0)
      set_page(page - 1)
  }

  //Fetch largest cities whenever canonical calendar date, dataset, limit, or refresh signal changes
  useEffect(() => {
    let controller = new AbortController()
    let is_active = true
    let url_params = new URLSearchParams({
      dataset,
      limit: String(limit),
      year: String(date_query.year),
    })

    if (date_query.month !== undefined)
      url_params.set('month', String(date_query.month))
    if (date_query.day !== undefined)
      url_params.set('day', String(date_query.day))
    let cache_ver = getStadesterCacheVersion(dataset)
    if (cache_ver)
      url_params.set('v', cache_ver)

    set_is_loading(true)
    set_page(0)
    fetch(`/api/stadester/largest?${url_params.toString()}`, {
      cache: 'no-cache',
      signal: controller.signal,
    })
      .then((arg0_res) => {
        if (!arg0_res.ok)
          throw new Error(`HTTP error: ${arg0_res.status}`)
        return arg0_res.json()
      })
      .then((arg0_data) => {
        if (!is_active)
          return
        set_cities_list(arg0_data.cities || [])
        set_is_loading(false)
      })
      .catch((arg0_err) => {
        if (is_active && arg0_err.name !== 'AbortError') {
          console.error('[LargestCitiesChart] Error fetching largest cities:', arg0_err)
          set_is_loading(false)
        }
      })

    return () => {
      is_active = false
      controller.abort()
    }
  }, [date_query.dateKey, date_query.day, date_query.month, date_query.year, dataset, limit, live_rev, refresh_nonce])

  //Build horizontal bar chart option for ECharts
  echart_option = useMemo(() => {
    let theme = getDataviewEChartsTheme(is_light_mode)
    let available_plot_height = Math.max(60, container_height - 30)
    let bar_max_width = Math.max(6, Math.min(18, Math.round((available_plot_height / Math.max(1, paged_cities.length)) * 0.55)))
    let label_font_size = Math.max(8.5, Math.min(11, Math.round((available_plot_height / Math.max(1, paged_cities.length)) * 0.45)))
    let series_data: any[] = []
    let y_names: string[] = []

    for (let i = 0; i < paged_cities.length; i++) {
      let c = paged_cities[i]
      let city_coords: [number, number] | undefined = Array.isArray(c.coords) && c.coords.length >= 2
        ? [c.coords[0], c.coords[1]]
        : (typeof c.lat === 'number' && typeof c.lon === 'number' ? [c.lat, c.lon] : undefined)
      let clean_name = getPrimaryCityName(c.name)
      let region_idx = resolveRegionIndex(c.region, city_coords)
      let region_def = REGION_DEFINITIONS[region_idx]
      let item_color = resolveRegionCssColour(c.region, city_coords, region_palette)

      y_names.push(clean_name)
      series_data.push({
        cityData: c,
        itemStyle: {
          borderRadius: 0,
          color: item_color,
        },
        regionColor: item_color,
        regionName: region_def?.name,
        value: c.population,
      })
    }

    return {
      animationDuration: 300,
      grid: {
        bottom: 22,
        containLabel: true,
        left: 8,
        right: 34,
        top: 6,
      },
      series: [
        {
          barCategoryGap: '22%',
          barMaxWidth: bar_max_width,
          data: series_data,
          emphasis: {
            itemStyle: {
              shadowBlur: 6,
              shadowColor: 'rgba(255, 255, 255, 0.4)',
            },
          },
          label: {
            color: theme.textPrimary,
            fontFamily: '"Karla", sans-serif',
            fontSize: Math.max(8.5, label_font_size - 0.5),
            formatter: (arg0_p: any) => {
              let val = arg0_p.value
              if (val >= 1000000)
                return `${(val / 1000000).toFixed(1)}M`
              if (val >= 1000)
                return `${Math.round(val / 1000)}k`
              return String(val)
            },
            position: 'right',
            show: true,
          },
          type: 'bar',
        },
      ],
      textStyle: {
        fontFamily: '"Karla", sans-serif',
      },
      tooltip: createDataviewEChartsTooltip({
        formatter: function (arg0_params: any) {
          let c: CityPoint = arg0_params.data?.cityData
          if (!c)
            return ''
          let clean_name = getPrimaryCityName(c.name)
          let notes: string[] = []
          let other_parts = c.name && c.name.includes(';') ? c.name.split(';').slice(1, 4).map((arg0_s) => arg0_s.trim()).join(', ') : ''
          let pop_formatted = Math.round(c.population).toLocaleString('de-DE')
          let rank = effective_cities.findIndex((arg0_item) => arg0_item.key === c.key) + 1
          let rows: Array<{ label: string; value: string }> = [
            { label: t.analytics.population, value: pop_formatted },
          ]

          if (c.area)
            rows.push({ label: t.analytics.area, value: `${Math.round(c.area).toLocaleString('de-DE')} km²` })
          if (c.density)
            rows.push({ label: t.analytics.density, value: `${Math.round(c.density).toLocaleString('de-DE')} /km²` })
          if (other_parts)
            notes.push(`${t.analytics.agglomerationIncludes}: ${other_parts}...`)

          return buildDataviewTooltipHtml({
            footer: t.analytics.clickToInspectCity,
            maxWidth: 260,
            notes,
            rows,
            subtitle: [c.country, arg0_params.data?.regionName].filter(Boolean).join(' • '),
            swatchColor: arg0_params.data?.regionColor,
            title: `#${rank} ${clean_name}`,
          })
        },
        trigger: 'item',
      }),
      xAxis: {
        axisLabel: {
          color: theme.textMuted,
          fontSize: 8.5,
          formatter: (arg0_v: number) => {
            if (arg0_v >= 1000000)
              return `${(arg0_v / 1000000).toFixed(0)}M`
            if (arg0_v >= 1000)
              return `${Math.round(arg0_v / 1000)}k`
            return String(arg0_v)
          },
        },
        axisLine: { lineStyle: { color: theme.axisLineColor } },
        splitLine: { lineStyle: { color: theme.axisSplitLineColor } },
        type: 'value',
      },
      yAxis: {
        axisLabel: {
          color: theme.textPrimary,
          ellipsis: '...',
          fontSize: label_font_size,
          interval: 0,
          overflow: 'truncate',
          width: Math.max(70, Math.min(140, Math.round(container_width * 0.22))),
        },
        axisLine: { lineStyle: { color: theme.axisLineColor } },
        axisTick: { show: false },
        data: y_names,
        inverse: true,
        type: 'category',
      },
    }
  }, [container_height, container_width, effective_cities, is_light_mode, paged_cities, region_palette, t])

  //Return statement
  return (
    <div className="h-full w-full flex flex-col justify-between min-h-0 select-none overflow-hidden gap-1.5">
      {/* Top Controls: Ranking limits & pagination */}
      <div className="flex items-center justify-between border-b border-border/60 pb-1 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon name="leaderboard" className="text-foreground text-xs shrink-0" />
          <span className="font-bold text-foreground text-xs uppercase tracking-wider truncate">
            {t.analytics.largestCitiesTitle}
          </span>
        </div>

        {/* Limit Chips & Page Switcher */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="flex items-center gap-1 shrink-0 flex-nowrap">
            {[10, 15, 25, 50].map((arg0_n) => (
              <button
                key={arg0_n}
                type="button"
                onClick={() => {
                  set_limit(arg0_n)
                  set_page(0)
                }}
                className={`h-5 px-1.5 inline-flex items-center justify-center text-[10px] leading-none font-medium whitespace-nowrap shrink-0 rounded-none border transition-colors cursor-pointer ${
                  limit === arg0_n
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-background hover:bg-muted text-muted-foreground border-border'
                }`}
              >
                {format(t.analytics.topN, arg0_n)}
              </button>
            ))}
          </div>

          {total_pages > 1 && (
            <div className="flex items-center gap-0.5 border-l border-border/60 pl-1.5">
              <button
                type="button"
                disabled={page <= 0}
                onClick={handle_prev_page}
                className="h-5 w-5 flex items-center justify-center border border-border bg-background hover:bg-muted text-muted-foreground hover:text-foreground disabled:opacity-25 disabled:pointer-events-none cursor-pointer transition-colors"
                title="Previous page"
              >
                <Icon name="chevron_left" className="text-xs" />
              </button>
              <span className="text-[10px] font-mono text-muted-foreground px-1 select-none">
                {page + 1}/{total_pages}
              </span>
              <button
                type="button"
                disabled={page >= total_pages - 1}
                onClick={handle_next_page}
                className="h-5 w-5 flex items-center justify-center border border-border bg-background hover:bg-muted text-muted-foreground hover:text-foreground disabled:opacity-25 disabled:pointer-events-none cursor-pointer transition-colors"
                title="Next page"
              >
                <Icon name="chevron_right" className="text-xs" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Ranked Bar Chart Container bounded to available space */}
      <div ref={container_ref} className="flex-1 min-h-0 relative w-full overflow-hidden">
        {is_loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/60 backdrop-blur-xs text-xs text-muted-foreground animate-pulse">
            {format(t.analytics.rankingUrbanSettlements, formatted_year)}
          </div>
        )}

        {paged_cities.length > 0 && (
          <ReactECharts
            ref={echart_ref}
            option={echart_option}
            style={{ bottom: 0, height: '100%', left: 0, position: 'absolute', right: 0, top: 0, width: '100%' }}
            notMerge={true}
            onEvents={{
              click: function (arg0_params: any) {
                let city_key = arg0_params?.data?.cityData?.key
                if (city_key && on_select_city)
                  on_select_city(city_key)
              },
            }}
          />
        )}

        {paged_cities.length === 0 && !is_loading && (
          <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
            {format(t.analytics.noSettlementsRecorded, formatted_year)}
          </div>
        )}
      </div>
    </div>
  )
}

export default LargestCitiesChart
