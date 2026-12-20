import React, { useEffect, useMemo, useRef, useState } from 'react'
import ReactECharts from 'echarts-for-react'
import { RsnaConfig, formatRsnaNumber } from '@ui/map/use_rsna_layer'
import { createDataviewEChartsTooltip, formatDataviewAxisSeriesTooltip, getDataviewEChartsTheme, useDataviewIsLightMode } from '@ui/components/echarts_tooltip'
import { Icon } from '@ui/components/icon'
import { UfDate } from '@framework/utils/uf_date'
import { useLocalisation } from '@localisation'

export interface RsnaExplorerPanelProps {
  config: RsnaConfig
  currentYear: number
}

/**
 * Interactive multi-source rSNA comparison & time-series ECharts explorer embedded inside AnalyticsDrawer.
 *
 * @param {RsnaExplorerPanelProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let RsnaExplorerPanel: React.FC<RsnaExplorerPanelProps> = function (arg0_props) {
  let props = arg0_props
  let config = props.config
  let [bundles, set_bundles] = useState<Record<string, any>>({})
  let container_ref = useRef<HTMLDivElement>(null)
  let echart_ref = useRef<any>(null)
  let is_light_mode = useDataviewIsLightMode()
  let last_size_ref = useRef<{ h: number; w: number }>({ h: 0, w: 0 })
  let [show_raw, set_show_raw] = useState<boolean>(false)
  let { locale, t } = useLocalisation()

  let active_ids = useMemo(() => {
    let set = new Set<string>(config.pinnedTerritoryIds)
    if (config.selectedTerritoryId)
      set.add(config.selectedTerritoryId)
    return Array.from(set)
  }, [config.pinnedTerritoryIds, config.selectedTerritoryId])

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
  }, [active_ids.length])

  useEffect(() => {
    let active = true
    for (let i = 0; i < active_ids.length; i++) {
      let tid = active_ids[i]
      if (bundles[tid])
        continue
      fetch(`/api/rsna/territory?id=${encodeURIComponent(tid)}`)
        .then((arg0_r) => arg0_r.ok ? arg0_r.json() : null)
        .then((arg0_data) => {
          if (active && arg0_data)
            set_bundles((arg0_prev) => ({ ...arg0_prev, [tid]: arg0_data }))
        })
        .catch(() => {})
    }
    return () => { active = false }
  }, [active_ids])

  let chart_option = useMemo(() => {
    let theme = getDataviewEChartsTheme(is_light_mode)
    let series: any[] = []
    let palette = ['#10b981', '#3b82f6', '#f59e0b', '#ef4444', '#a855f7']
    let c_idx = 0

    for (let i = 0; i < active_ids.length; i++) {
      let tid = active_ids[i]
      let b = bundles[tid]
      if (!b?.buckets?.[config.bucket]?.[config.indicator])
        continue
      let src_map = b.buckets[config.bucket][config.indicator]
      let tname = b.meta?.name || tid
      let sources_to_plot = show_raw
        ? ['br_mitchell', 'wid', 'global_collaboratory']
        : ['harmonised', 'br_mitchell', 'wid', 'global_collaboratory']

      let src_labels: Record<string, string> = {
        br_mitchell: t.rsna?.brMitchell || 'BR Mitchell',
        global_collaboratory: t.rsna?.globalCollaboratory || 'Global Collaboratory',
        harmonised: t.rsna?.harmonised || 'Harmonised',
        wid: t.rsna?.wid || 'WID',
      }

      for (let s = 0; s < sources_to_plot.length; s++) {
        let sn = sources_to_plot[s]
        let pts = src_map[sn]
        if (!pts || pts.length === 0)
          continue
        let col = palette[c_idx % palette.length]
        c_idx++
        series.push({
          color: col,
          data: pts.map((arg0_p: any) => [arg0_p[0], show_raw ? Number(arg0_p[arg0_p.length - 2] ?? arg0_p[1]) : Number(arg0_p[1])]),
          lineStyle: { type: sn === 'harmonised' ? 'solid' : 'dashed', width: sn === 'harmonised' ? 2.4 : 1.4 },
          name: `${tname} (${src_labels[sn] || sn})`,
          showSymbol: pts.length < 15,
          type: 'line',
        })
      }
    }

    return {
      backgroundColor: 'transparent',
      grid: { bottom: 32, left: 62, right: 18, top: 38 },
      legend: {
        textStyle: { color: theme.axisLabelColor, fontFamily: 'Karla, sans-serif', fontSize: 11 },
        top: 2,
      },
      tooltip: createDataviewEChartsTooltip({
        formatter: (arg0_params: any) => formatDataviewAxisSeriesTooltip(arg0_params, {
          formatTitle: (arg0_v: any) => UfDate.formatYear(Math.round(Number(arg0_v)), locale),
          formatValue: (arg0_v: any) => formatRsnaNumber(Number(arg0_v)),
        }),
        trigger: 'axis',
      }),
      xAxis: {
        axisLabel: {
          color: theme.textMuted,
          fontFamily: 'Fira Code, monospace',
          fontSize: 10,
          formatter: (arg0_v: number) => UfDate.formatYear(Math.round(arg0_v), locale),
        },
        axisLine: { lineStyle: { color: theme.axisLineColor } },
        minInterval: 1,
        type: 'value',
      },
      yAxis: {
        axisLabel: {
          color: theme.textMuted,
          fontFamily: 'Fira Code, monospace',
          fontSize: 10,
          formatter: (arg0_v: number) => formatRsnaNumber(arg0_v),
        },
        axisLine: { lineStyle: { color: theme.axisLineColor } },
        splitLine: { lineStyle: { color: theme.axisSplitLineColor } },
        type: 'value',
      },
      series: series.length > 0 ? series.map((arg0_s, arg1_idx) => (
        arg1_idx === 0
          ? {
            ...arg0_s,
            markLine: {
              data: [{ xAxis: UfDate.fromFractionalYear(props.currentYear).year }],
              label: { show: false },
              lineStyle: { color: '#ef4444', type: 'dashed', width: 1.2 },
              symbol: 'none',
            },
          }
          : arg0_s
      )) : [],
    }
  }, [active_ids, bundles, config.bucket, config.indicator, is_light_mode, locale, props.currentYear, show_raw])

  if (active_ids.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center text-muted-foreground p-6 space-y-2">
        <Icon name="account_balance" className="text-muted-foreground text-2xl" />
        <span className="font-bold text-foreground text-xs">{t.rsna?.title || 'Click any territory on the rSNA map'}</span>
        <span className="text-xs max-w-sm">
          {t.rsna?.selectTerritoryPrompt || 'Inspect historical national accounts, harmonised FY$2000 USD splices, and source comparisons across BR Mitchell, WID, and Global Collaboratory.'}
        </span>
      </div>
    )
  }

  let first_bundle = active_ids.length > 0 ? bundles[active_ids[0]] : null
  let bucket_title = first_bundle?.bucket_meta?.[config.bucket]?.name || config.bucket
  let ind_title = first_bundle?.indicator_meta?.[config.bucket]?.[config.indicator]?.name || config.indicator

  return (
    <div className="h-full flex flex-col min-h-0 overflow-hidden p-[var(--padding)] gap-2 font-sans">
      <div className="flex items-center justify-between text-xs border-b border-border/50 pb-1.5 shrink-0">
        <span className="font-bold text-foreground truncate">
          {bucket_title} - {ind_title}
        </span>
        <button
          type="button"
          onClick={() => set_show_raw(!show_raw)}
          className="px-2 py-0.5 text-[11px] border border-border/60 bg-muted/30 hover:bg-muted/60 cursor-pointer shrink-0 transition-colors"
        >
          {show_raw ? (t.rsna?.rawSource || 'Raw series') : (t.rsna?.harmonised || 'Harmonised')}
        </button>
      </div>
      <div ref={container_ref} className="flex-1 min-h-0 relative w-full overflow-hidden">
        <ReactECharts
          ref={echart_ref}
          option={chart_option}
          style={{ bottom: 0, height: '100%', left: 0, position: 'absolute', right: 0, top: 0, width: '100%' }}
          notMerge={true}
        />
      </div>
    </div>
  )
}

export default RsnaExplorerPanel
