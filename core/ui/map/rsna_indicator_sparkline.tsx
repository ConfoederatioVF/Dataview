import React, { useMemo } from 'react'
import ReactECharts from 'echarts-for-react'
import { createDataviewEChartsTooltip, formatDataviewAxisSeriesTooltip, getDataviewEChartsTheme, useDataviewIsLightMode } from '@ui/components/echarts_tooltip'
import { extractRsnaPointRawValue, formatRsnaNumber } from './use_rsna_layer'

export interface RsnaIndicatorSparklineProps {
  currentYear: number
  showRaw: boolean
  srcMap: Record<string, any[]>
}

/**
 * Renders a compact inline multi-source time-series chart for an expanded indicator row in RsnaTerritoryPanel.
 *
 * @param {RsnaIndicatorSparklineProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let RsnaIndicatorSparkline: React.FC<RsnaIndicatorSparklineProps> = function (arg0_props) {
  let props = arg0_props
  let current_year = props.currentYear
  let is_light_mode = useDataviewIsLightMode()
  let show_raw = props.showRaw
  let src_map = props.srcMap

  let option = useMemo(() => {
    let theme = getDataviewEChartsTheme(is_light_mode)
    let series: any[] = []
    let colours: Record<string, string> = {
      br_mitchell: '#f59e0b',
      global_collaboratory: '#a855f7',
      harmonised: '#3c963c',
      wid: '#3b82f6',
    }
    let labels: Record<string, string> = {
      br_mitchell: 'BR Mitchell',
      global_collaboratory: 'Global Collaboratory',
      harmonised: 'Harmonised',
      wid: 'WID',
    }
    let keys = show_raw
      ? ['br_mitchell', 'wid', 'global_collaboratory']
      : ['harmonised', 'br_mitchell', 'wid', 'global_collaboratory']

    for (let i = 0; i < keys.length; i++) {
      let sk = keys[i]
      let pts = src_map[sk]
      if (!Array.isArray(pts) || pts.length === 0)
        continue
      series.push({
        color: colours[sk] || '#ffffff',
        data: pts.map((arg0_p: any) => [
          arg0_p[0],
          show_raw ? extractRsnaPointRawValue(arg0_p) : Number(arg0_p[1]),
        ]),
        lineStyle: {
          type: sk === 'harmonised' ? 'solid' : 'dashed',
          width: sk === 'harmonised' ? 2 : 1.2,
        },
        name: labels[sk] || sk,
        showSymbol: pts.length <= 12,
        symbolSize: 4,
        type: 'line',
      })
    }

    return {
      backgroundColor: 'transparent',
      grid: { bottom: 20, left: 48, right: 10, top: 22 },
      legend: {
        itemHeight: 6,
        itemWidth: 10,
        textStyle: { color: theme.axisLabelColor, fontFamily: 'Karla, sans-serif', fontSize: 9 },
        top: 0,
      },
      tooltip: createDataviewEChartsTooltip({
        formatter: (arg0_params: any) => formatDataviewAxisSeriesTooltip(arg0_params, {
          formatTitle: (arg0_v: any) => String(Math.round(Number(arg0_v))),
          formatValue: (arg0_v: any) => formatRsnaNumber(Number(arg0_v)),
        }),
        trigger: 'axis',
      }),
      xAxis: {
        axisLabel: {
          color: theme.textMuted,
          fontFamily: 'Fira Code, monospace',
          fontSize: 9,
          formatter: (arg0_v: number) => String(Math.round(arg0_v)),
        },
        axisLine: { lineStyle: { color: theme.axisLineColor } },
        max: 'dataMax',
        min: 'dataMin',
        minInterval: 1,
        splitLine: { show: false },
        type: 'value',
      },
      yAxis: {
        axisLabel: {
          color: theme.textMuted,
          fontFamily: 'Fira Code, monospace',
          fontSize: 9,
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
              data: [{ xAxis: Math.round(current_year) }],
              label: { show: false },
              lineStyle: { color: '#c82828', type: 'dashed', width: 1.2 },
              symbol: 'none',
            },
          }
          : arg0_s
      )) : [],
    }
  }, [src_map, current_year, is_light_mode, show_raw])

  //Return statement
  return (
    <div className="h-[132px] w-full bg-background/50 border-t border-border/40 px-1 pt-1">
      <ReactECharts option={option} style={{ height: '100%', width: '100%' }} notMerge={true} />
    </div>
  )
}

export default RsnaIndicatorSparkline
