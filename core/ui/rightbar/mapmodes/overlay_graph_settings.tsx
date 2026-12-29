/**
 * Inline settings subpanel rendered inside `MapmodesTray` under Analysis -> Graph Overlay.
 *
 * Allows toggling the Statistical Regions map border overlay, toggling all 8 Graph Overlay chart
 * types (`economy`, `population`, `gini`, `cities`, `pyramids`, `area`, `sectors`, `events`),
 * rearranging charts inside each compositor window, detaching charts into separate windows,
 * merging split windows back together, and adjusting the Historical Events box width.
 *
 * @module core/ui/rightbar/mapmodes/overlay_graph_settings
 */

import React, { useState } from 'react'
import { useOverlayGraphRegionalPresets } from '@common'
import {
  DEFAULT_OVERLAY_GRAPH_APPEARANCE,
  DEFAULT_OVERLAY_GRAPH_CHART_ORDER,
  DEFAULT_OVERLAY_GRAPH_CONFIG,
  normaliseOverlayGraphRegionPreset,
  type OverlayCompositorWindow,
  type OverlayGraphChartId,
  type OverlayGraphConfig,
} from '@framework/geopng/types.ts'
import { Icon } from '@ui/components/icon'
import { OnOffToggle } from '@ui/components/on_off_toggle'
import { Slider } from '@ui/components/slider'
import {
  ALL_OVERLAY_GRAPH_CHART_IDS,
  normaliseOverlayCompositorWindows,
} from '@ui/map/overlay_graph_layout.ts'
import { useLocalisation } from '@localisation'

export interface OverlayGraphSettingsProps {
  onOpenAppearance: () => void
  overlayGraphConfig: OverlayGraphConfig
  setOverlayGraphConfig: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
}


/**
 * Inline MapmodesTray Analysis settings for toggling charts and arranging Overlay Compositor windows.
 *
 * @param {OverlayGraphSettingsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export function OverlayGraphSettings (arg0_props: OverlayGraphSettingsProps): React.ReactElement {
  //Convert from parameters
  let config = arg0_props.overlayGraphConfig
  let on_open_appearance = arg0_props.onOpenAppearance
  let set_config = arg0_props.setOverlayGraphConfig

  //Declare local instance variables
  let [drag_src, set_drag_src] = useState<{ idx: number; win_id: string } | null>(null)
  let [focused_win_id, set_focused_win_id] = useState<string>('main')
  let [over_dst, set_over_dst] = useState<{ idx: number; win_id: string } | null>(null)
  let [selected_slot, set_selected_slot] = useState<{ idx: number; win_id: string } | null>(null)
  let { t } = useLocalisation()
  let og_t = t.overlayGraph!

  let windows = normaliseOverlayCompositorWindows(config)
  let focused_win = windows.find((arg0_w) => arg0_w.id === focused_win_id) || windows[0] || null
  let focused_chart_set = new Set<OverlayGraphChartId>(focused_win ? focused_win.charts : [])
  let active_chart_set = new Set<OverlayGraphChartId>()
  for (let i = 0; i < windows.length; i++) {
    for (let c = 0; c < windows[i].charts.length; c++)
      active_chart_set.add(windows[i].charts[c])
  }

  let has_events = active_chart_set.has('events')
  let regional_presets = useOverlayGraphRegionalPresets()
  let active_region_preset = normaliseOverlayGraphRegionPreset(config.regionPreset)
  let active_region_meta = regional_presets.find((arg0_p) => arg0_p.id === active_region_preset)
  let active_region_label = active_region_meta
    ? ((og_t as Record<string, string | undefined>)[active_region_meta.labelKey] || active_region_meta.name)
    : (og_t.regionWorld || 'World')
  let show_statistical_regions = Boolean(config.showStatisticalRegions)
  let event_box_width = Math.max(240, Math.min(1200, Math.round(config.eventBoxWidthPx ?? 540)))
  let event_box_bg_opacity = Math.max(0, Math.min(0.95, config.appearance.eventBoxBgOpacity ?? 0.55))
  let is_default_layout =
    windows.length === 1 &&
    windows[0].charts.length === DEFAULT_OVERLAY_GRAPH_CHART_ORDER.length &&
    windows[0].charts.every((arg0_id, arg1_i) => arg0_id === DEFAULT_OVERLAY_GRAPH_CHART_ORDER[arg1_i])

  let chart_meta: Record<OverlayGraphChartId, { icon: string; label: string }> = {
    area: { icon: 'public', label: og_t.chartTileArea || 'Area (Polities)' },
    cities: { icon: 'location_city', label: og_t.chartTileCities || 'Settlements' },
    economy: { icon: 'trending_up', label: og_t.chartTileEconomy || 'Economies' },
    events: { icon: 'history_edu', label: og_t.chartTileEvents || 'Event Box' },
    gini: { icon: 'bar_chart', label: og_t.chartTileGini || 'Gini' },
    population: { icon: 'groups', label: og_t.chartTilePopulation || 'Population' },
    pyramids: { icon: 'stacked_bar_chart', label: og_t.chartTilePyramids || 'Pyramids + World' },
    sectors: { icon: 'donut_small', label: og_t.chartTileSectors || 'Sectors' },
  }

  //Function body
  let commitWindows = (arg0_updater: (arg0_wins: OverlayCompositorWindow[]) => OverlayCompositorWindow[]) => {
    set_config((arg0_prev) => {
      let cur_wins = normaliseOverlayCompositorWindows(arg0_prev)
      let next_wins = arg0_updater(cur_wins).filter((arg0_w) => arg0_w.charts.length > 0)
      if (next_wins.length === 0) {
        return {
          ...arg0_prev,
          chartOrder: [],
          windows: [],
        }
      }
      let first = next_wins[0]
      return {
        ...arg0_prev,
        chartOrder: next_wins.length === 1 ? [...first.charts] : arg0_prev.chartOrder,
        position: next_wins.length === 1 ? first.position : arg0_prev.position,
        size: next_wins.length === 1 ? first.size : arg0_prev.size,
        windows: next_wins,
      }
    })
  }

  let toggleChart = (arg0_chart_id: OverlayGraphChartId) => {
    let cid = arg0_chart_id
    if (!focused_win) {
      let created_id = `win_${cid}_${Date.now().toString(36)}`
      let is_ev = cid === 'events'
      commitWindows(() => [{
        backgroundOpacity: config.appearance.backgroundOpacity ?? DEFAULT_OVERLAY_GRAPH_APPEARANCE.backgroundOpacity,
        charts: [cid],
        columns: 1,
        eventBoxWidthPx: is_ev ? event_box_width : undefined,
        id: created_id,
        locked: false,
        position: null,
        size: { height: is_ev ? 320 : 250, width: is_ev ? event_box_width : 380 },
      }])
      set_focused_win_id(created_id)
      return
    }
    let target_id = focused_win.id
    commitWindows((arg0_wins) => {
      let target = arg0_wins.find((arg0_w) => arg0_w.id === target_id) || arg0_wins[0]
      if (!target)
        return arg0_wins

      if (target.charts.includes(cid)) {
        if (target.charts.length <= 1)
          return arg0_wins.filter((arg0_w) => arg0_w.id !== target!.id)
        return arg0_wins.map((arg0_w) =>
          arg0_w.id === target!.id
            ? { ...arg0_w, charts: arg0_w.charts.filter((arg0_c) => arg0_c !== cid) }
            : arg0_w
        )
      }

      //Add strictly to the selected target window without modifying sibling windows' compression or size
      return arg0_wins.map((arg0_w) =>
        arg0_w.id === target!.id
          ? { ...arg0_w, charts: [...arg0_w.charts, cid] }
          : arg0_w
      )
    })
  }

  let createNewWindow = () => {
    let created_id = `win_new_${Date.now().toString(36)}`
    commitWindows((arg0_wins) => {
      let used = new Set<OverlayGraphChartId>()
      for (let i = 0; i < arg0_wins.length; i++) {
        for (let c = 0; c < arg0_wins[i].charts.length; c++)
          used.add(arg0_wins[i].charts[c])
      }
      let next_chart = ALL_OVERLAY_GRAPH_CHART_IDS.find((arg0_c) => !used.has(arg0_c)) || 'pyramids'
      let is_ev = next_chart === 'events'
      let last_w = arg0_wins[arg0_wins.length - 1]
      let next_char_wins = arg0_wins.map((arg0_w) => ({
        ...arg0_w,
        backgroundOpacity: arg0_w.backgroundOpacity ?? config.appearance.backgroundOpacity ?? DEFAULT_OVERLAY_GRAPH_APPEARANCE.backgroundOpacity,
      }))
      return [
        ...next_char_wins,
        {
          backgroundOpacity: DEFAULT_OVERLAY_GRAPH_APPEARANCE.backgroundOpacity,
          charts: [next_chart],
          columns: 1,
          eventBoxWidthPx: is_ev ? 540 : undefined,
          id: created_id,
          locked: false,
          position: {
            bottom: (last_w?.position?.bottom ?? 112) + 32,
            left: (last_w?.position?.left ?? 24) + 36,
          },
          size: { height: is_ev ? 320 : 250, width: is_ev ? 540 : 380 },
        },
      ]
    })
    set_focused_win_id(created_id)
  }

  let detachChartFromWindow = (arg0_win_id: string, arg1_chart_id: OverlayGraphChartId) => {
    commitWindows((arg0_wins) => {
      let src = arg0_wins.find((arg0_w) => arg0_w.id === arg0_win_id)
      if (!src || src.charts.length <= 1)
        return arg0_wins
      let is_events = arg1_chart_id === 'events'
      let new_w = is_events ? Math.max(260, Math.min(1200, event_box_width)) : 380
      let new_h = is_events ? 320 : 250
      let base_left = (src.position?.left ?? 16) + 32
      let base_bottom = (src.position?.bottom ?? 112) + 32
      let src_bg_op = Math.max(0, Math.min(0.95, src.backgroundOpacity ?? config.appearance.backgroundOpacity ?? DEFAULT_OVERLAY_GRAPH_APPEARANCE.backgroundOpacity))
      let next_wins: OverlayCompositorWindow[] = arg0_wins.map((arg0_w) =>
        arg0_w.id === arg0_win_id
          ? { ...arg0_w, backgroundOpacity: src_bg_op, charts: arg0_w.charts.filter((arg0_c) => arg0_c !== arg1_chart_id) }
          : {
              ...arg0_w,
              backgroundOpacity: arg0_w.backgroundOpacity ?? config.appearance.backgroundOpacity ?? DEFAULT_OVERLAY_GRAPH_APPEARANCE.backgroundOpacity,
            }
      )
      next_wins.push({
        backgroundOpacity: src_bg_op,
        charts: [arg1_chart_id],
        columns: 1,
        eventBoxWidthPx: is_events ? new_w : undefined,
        id: `win_${arg1_chart_id}_${Date.now().toString(36)}`,
        position: { bottom: base_bottom, left: base_left },
        size: { height: new_h, width: new_w },
      })
      return next_wins
    })
  }

  let mergeAllWindows = () => {
    commitWindows((arg0_wins) => {
      let all: OverlayGraphChartId[] = []
      for (let i = 0; i < arg0_wins.length; i++) {
        for (let c = 0; c < arg0_wins[i].charts.length; c++) {
          let cid = arg0_wins[i].charts[c]
          if (!all.includes(cid))
            all.push(cid)
        }
      }
      let first = arg0_wins[0]
      return [{
        charts: all,
        id: 'main',
        position: first.position,
        size: {
          height: Math.max(first.size.height, all.length >= 3 ? 400 : 260),
          width: Math.max(first.size.width, all.length >= 5 ? 980 : (all.length >= 3 ? 740 : 420)),
        },
      }]
    })
  }

  let swapOrMoveSlots = (
    arg0_from: { idx: number; win_id: string },
    arg1_to: { idx: number; win_id: string }
  ) => {
    if (arg0_from.win_id === arg1_to.win_id && arg0_from.idx === arg1_to.idx)
      return
    commitWindows((arg0_wins) => {
      let src_w = arg0_wins.find((arg0_w) => arg0_w.id === arg0_from.win_id)
      let dst_w = arg0_wins.find((arg0_w) => arg0_w.id === arg1_to.win_id)
      if (!src_w || !dst_w)
        return arg0_wins
      if (src_w.id === dst_w.id) {
        let copy = [...src_w.charts]
        let tmp = copy[arg0_from.idx]
        copy[arg0_from.idx] = copy[arg1_to.idx]
        copy[arg1_to.idx] = tmp
        return arg0_wins.map((arg0_w) => arg0_w.id === src_w!.id ? { ...arg0_w, charts: copy } : arg0_w)
      }
      //Cross-window swap
      let src_copy = [...src_w.charts]
      let dst_copy = [...dst_w.charts]
      let moved = src_copy[arg0_from.idx]
      let target = dst_copy[arg1_to.idx]
      src_copy[arg0_from.idx] = target
      dst_copy[arg1_to.idx] = moved
      return arg0_wins.map((arg0_w) => {
        if (arg0_w.id === src_w!.id) return { ...arg0_w, charts: src_copy }
        if (arg0_w.id === dst_w!.id) return { ...arg0_w, charts: dst_copy }
        return arg0_w
      })
    })
  }

  let handleTileClick = (arg0_win_id: string, arg1_idx: number) => {
    if (!selected_slot) {
      set_selected_slot({ idx: arg1_idx, win_id: arg0_win_id })
      return
    }
    if (selected_slot.win_id === arg0_win_id && selected_slot.idx === arg1_idx) {
      set_selected_slot(null)
      return
    }
    swapOrMoveSlots(selected_slot, { idx: arg1_idx, win_id: arg0_win_id })
    set_selected_slot(null)
  }

  //Return statement
  return (
    <div className="w-full space-y-2.5 animate-in fade-in-0 duration-100 font-sans">
      {/* 0. View Statistical Regions Toggle (overlays active region preset statistical borders on map) */}
      <div
        className="flex items-center justify-between gap-2 px-1.5 py-1 border border-border/70 bg-background/40"
        title={`${og_t.viewStatisticalRegions || 'View Statistical Regions'} (${active_region_label})`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon name="border_outer" size={13} className="text-primary shrink-0" />
          <span className="text-xs font-medium text-foreground truncate">
            {og_t.viewStatisticalRegions || 'View Statistical Regions'}
          </span>
        </div>
        <OnOffToggle
          ariaLabel={og_t.viewStatisticalRegions || 'View Statistical Regions'}
          checked={show_statistical_regions}
          dataTestAttr="data-overlay-view-statistical-regions"
          offLabel={t.mapmodes.off}
          onLabel={t.mapmodes.on}
          onToggle={(arg0_next) =>
            set_config((arg0_prev) => ({
              ...arg0_prev,
              showStatisticalRegions: arg0_next,
            }))
          }
        />
      </div>

      {/* 1. Active Charts Toggle Grid (scoped strictly to the selected target window) */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-1 text-xs">
          <span className="text-muted-foreground font-medium truncate">
            {windows.length > 1 && focused_win
              ? `${og_t.activeCharts || 'Active Charts'} (${og_t.windowLabel ? og_t.windowLabel.replace('£1£', String(windows.indexOf(focused_win) + 1)) : `Window ${windows.indexOf(focused_win) + 1}`})`
              : (og_t.activeCharts || 'Active Charts')}
          </span>
          <button
            type="button"
            onClick={createNewWindow}
            className="h-[var(--ui-control-height-sm)] px-1.5 inline-flex items-center gap-1 text-xs text-foreground border border-border bg-background hover:bg-muted rounded-none cursor-pointer transition-colors shrink-0"
            title={og_t.newWindow || 'New Window'}
          >
            <Icon name="add_box" size={12} className="text-primary" />
            <span>{og_t.newWindow || 'New Window'}</span>
          </button>
        </div>
        <div className="grid grid-cols-2 gap-1" data-overlay-chart-toggles="true">
          {ALL_OVERLAY_GRAPH_CHART_IDS.map((arg0_cid) => {
            let meta = chart_meta[arg0_cid]
            let is_on = focused_chart_set.has(arg0_cid)
            return (
              <button
                key={arg0_cid}
                type="button"
                data-overlay-toggle-chart={arg0_cid}
                data-flat-control={is_on ? undefined : 'true'}
                onClick={() => toggleChart(arg0_cid)}
                className={`h-[var(--ui-control-height-sm)] px-1.5 inline-flex items-center gap-1 text-xs border rounded-none cursor-pointer transition-colors min-w-0 ${
                  is_on
                    ? 'bg-primary text-primary-foreground border-primary font-bold'
                    : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
                }`}
              >
                <Icon name={meta.icon} size={13} className="shrink-0" />
                <span className="truncate">{meta.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* 2. Event Box Width & Underlay Opacity Sliders (when Event Box is active) */}
      {has_events && (
        <div className="space-y-2 pt-1 border-t border-border/50">
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">{og_t.eventBoxWidth || 'Event Box Width'}</span>
              <span className="font-bold tabular-nums">{event_box_width} px</span>
            </div>
            <Slider
              value={[event_box_width]}
              min={240}
              max={1200}
              step={10}
              onValueChange={(arg0_v: number[]) => {
                let next_w = arg0_v[0]
                set_config((arg0_prev) => {
                  let cur_wins = normaliseOverlayCompositorWindows(arg0_prev)
                  let max_vp_w = typeof window !== 'undefined' ? Math.max(480, window.innerWidth - 24) : 1600
                  let next_wins = cur_wins.map((arg0_w) => {
                    if (arg0_w.charts.length === 1 && arg0_w.charts[0] === 'events')
                      return { ...arg0_w, eventBoxWidthPx: next_w, size: { ...arg0_w.size, width: next_w } }
                    if (arg0_w.charts.includes('events')) {
                      let prev_ev = arg0_w.eventBoxWidthPx ?? arg0_prev.eventBoxWidthPx ?? 540
                      let eff_cols = arg0_w.columns || (arg0_w.charts.length <= 4 ? 2 : (arg0_w.charts.length <= 6 ? 3 : 4))
                      let min_needed = eff_cols > 1 ? (next_w + (eff_cols - 1)*220 + 24) : (next_w + 16)
                      let grown_w = Math.max(min_needed, Math.round(arg0_w.size.width + (next_w - prev_ev)))
                      return {
                        ...arg0_w,
                        eventBoxWidthPx: next_w,
                        size: { ...arg0_w.size, width: Math.max(360, Math.min(max_vp_w, grown_w)) },
                      }
                    }
                    return arg0_w
                  })
                  let first = next_wins[0]
                  return {
                    ...arg0_prev,
                    eventBoxWidthPx: next_w,
                    size: next_wins.length === 1 ? first.size : arg0_prev.size,
                    windows: next_wins,
                  }
                })
              }}
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">{og_t.eventBoxBgOpacity || 'Event Box Underlay Opacity'}</span>
              <span className="font-bold tabular-nums">{Math.round(event_box_bg_opacity*100)}%</span>
            </div>
            <Slider
              value={[Math.round(event_box_bg_opacity*100)]}
              min={0}
              max={95}
              step={1}
              onValueChange={(arg0_v: number[]) => {
                let next_op = arg0_v[0]/100
                set_config((arg0_prev) => {
                  let cur_wins = normaliseOverlayCompositorWindows(arg0_prev)
                  let next_wins = cur_wins.map((arg0_w) =>
                    arg0_w.charts.includes('events') ? { ...arg0_w, eventBoxBgOpacity: next_op } : arg0_w
                  )
                  return {
                    ...arg0_prev,
                    appearance: { ...arg0_prev.appearance, eventBoxBgOpacity: next_op },
                    windows: next_wins,
                  }
                })
              }}
            />
          </div>
        </div>
      )}

      {/* 3. Compositor Windows & Draggable Order Grid */}
      <div className="space-y-1.5 pt-1 border-t border-border/50">
        <div className="flex items-center justify-between gap-1 text-xs">
          <span className="text-muted-foreground font-medium truncate">
            {og_t.compositorWindows || 'Overlay Windows'} ({windows.length})
          </span>
          <div className="flex items-center gap-1 shrink-0">
            {windows.length > 1 && (
              <button
                type="button"
                data-overlay-merge-all="true"
                onClick={mergeAllWindows}
                className="h-[var(--ui-control-height-sm)] px-1.5 inline-flex items-center gap-1 text-xs text-foreground border border-primary/70 bg-primary/15 hover:bg-primary/25 rounded-none cursor-pointer transition-colors"
                title={og_t.mergeAllWindows || 'Merge All Windows'}
              >
                <Icon name="merge" size={12} />
                <span>{og_t.mergeAllShort || 'Merge All'}</span>
              </button>
            )}
            {!is_default_layout && (
              <button
                type="button"
                onClick={() => {
                  set_selected_slot(null)
                  set_config((arg0_prev) => ({
                    ...arg0_prev,
                    chartOrder: [...DEFAULT_OVERLAY_GRAPH_CHART_ORDER],
                    position: null,
                    size: { ...DEFAULT_OVERLAY_GRAPH_CONFIG.size },
                    windows: undefined,
                  }))
                }}
                className="h-[var(--ui-control-height-sm)] px-1.5 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground border border-border bg-background hover:bg-muted rounded-none cursor-pointer transition-colors"
              >
                <Icon name="restart_alt" size={12} />
                <span>{og_t.resetLayout || 'Reset'}</span>
              </button>
            )}
          </div>
        </div>

        <div className="space-y-1.5" data-overlay-graph-order-grid="true">
          {windows.map((arg0_win, arg1_widx) => {
            let is_win_focused = focused_win !== null && arg0_win.id === focused_win.id
            return (
            <div
              key={arg0_win.id}
              onClick={() => set_focused_win_id(arg0_win.id)}
              className={`border p-1.5 space-y-1 transition-colors ${
                is_win_focused && windows.length > 1
                  ? 'border-primary/80 bg-primary/5'
                  : 'border-border/70 bg-background/40'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] text-muted-foreground gap-1">
                <span className={`font-bold ${is_win_focused && windows.length > 1 ? 'text-primary' : 'text-foreground'}`}>
                  {og_t.windowLabel ? og_t.windowLabel.replace('£1£', String(arg1_widx + 1)) : `Window ${arg1_widx + 1}`}
                </span>
                <div className="flex items-center gap-1">
                  <span className="tabular-nums opacity-75">
                    {Math.round(arg0_win.size.width)}×{Math.round(arg0_win.size.height)}
                  </span>
                  <button
                    type="button"
                    data-overlay-settings-close-window={arg0_win.id}
                    onClick={(arg0_e) => {
                      arg0_e.stopPropagation()
                      commitWindows((arg0_ws) => arg0_ws.filter((arg0_x) => arg0_x.id !== arg0_win.id))
                    }}
                    title={og_t.closeWindow || 'Close Window'}
                    aria-label={og_t.closeWindow || 'Close Window'}
                    className="w-5 h-5 inline-flex items-center justify-center text-muted-foreground hover:text-red-400 cursor-pointer"
                  >
                    <Icon name="close" size={12} />
                  </button>
                </div>
              </div>

              <div className={`grid gap-1 ${arg0_win.charts.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
                {arg0_win.charts.map((arg0_chart_id, arg1_idx) => {
                  let meta = chart_meta[arg0_chart_id]
                  let is_dragging_this = drag_src?.win_id === arg0_win.id && drag_src?.idx === arg1_idx
                  let is_drop_target =
                    over_dst?.win_id === arg0_win.id &&
                    over_dst?.idx === arg1_idx &&
                    drag_src !== null &&
                    !(drag_src.win_id === arg0_win.id && drag_src.idx === arg1_idx)
                  let is_selected = selected_slot?.win_id === arg0_win.id && selected_slot?.idx === arg1_idx

                  return (
                    <div
                      key={`${arg0_win.id}_${arg0_chart_id}`}
                      data-overlay-grid-chart={arg0_chart_id}
                      draggable={true}
                      onClick={() => handleTileClick(arg0_win.id, arg1_idx)}
                      onDragStart={(arg0_e) => {
                        set_drag_src({ idx: arg1_idx, win_id: arg0_win.id })
                        set_selected_slot(null)
                        arg0_e.dataTransfer.effectAllowed = 'move'
                        arg0_e.dataTransfer.setData('text/plain', `${arg0_win.id}:${arg1_idx}`)
                      }}
                      onDragOver={(arg0_e) => {
                        arg0_e.preventDefault()
                        arg0_e.dataTransfer.dropEffect = 'move'
                        if (!over_dst || over_dst.win_id !== arg0_win.id || over_dst.idx !== arg1_idx)
                          set_over_dst({ idx: arg1_idx, win_id: arg0_win.id })
                      }}
                      onDragLeave={() => {
                        if (over_dst?.win_id === arg0_win.id && over_dst?.idx === arg1_idx)
                          set_over_dst(null)
                      }}
                      onDrop={(arg0_e) => {
                        arg0_e.preventDefault()
                        if (drag_src)
                          swapOrMoveSlots(drag_src, { idx: arg1_idx, win_id: arg0_win.id })
                        set_drag_src(null)
                        set_over_dst(null)
                      }}
                      onDragEnd={() => {
                        set_drag_src(null)
                        set_over_dst(null)
                      }}
                      className={`p-1.5 border rounded-none select-none cursor-grab active:cursor-grabbing transition-colors flex items-center justify-between gap-1 ${
                        is_drop_target || is_selected
                          ? 'border-primary bg-primary/15 text-foreground'
                          : is_dragging_this
                            ? 'border-primary/60 bg-background/40 opacity-60'
                            : 'border-border bg-background/60 hover:bg-muted/60 text-foreground'
                      }`}
                    >
                      <div className="flex items-center gap-1 min-w-0">
                        <Icon name={meta.icon} size={13} className="text-primary shrink-0" />
                        <span className="text-xs font-medium truncate">{meta.label}</span>
                      </div>
                      {arg0_win.charts.length > 1 && (
                        <button
                          type="button"
                          onClick={(arg0_e) => {
                            arg0_e.stopPropagation()
                            detachChartFromWindow(arg0_win.id, arg0_chart_id)
                          }}
                          title={og_t.detachChart || 'Detach into window'}
                          aria-label={`${og_t.detachChart || 'Detach into window'}: ${meta.label}`}
                          className="w-[var(--ui-control-height-sm)] h-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-primary hover:bg-muted cursor-pointer shrink-0"
                        >
                          <Icon name="open_in_new" size={13} />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
            )
          })}
        </div>
      </div>

      {/* Quick Open Appearance Button + Right-Click Hint */}
      <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/50">
        <span className="text-[11px] text-muted-foreground/80 leading-tight truncate">
          {og_t.rightClickHint}
        </span>
        <button
          type="button"
          onClick={on_open_appearance}
          className="h-[var(--ui-control-height-sm)] px-2 inline-flex items-center gap-1 text-xs font-bold bg-primary text-primary-foreground border border-primary hover:brightness-110 rounded-none cursor-pointer transition-all shrink-0"
        >
          <Icon name="tune" size={13} />
          <span>{og_t.openAppearance}</span>
        </button>
      </div>
    </div>
  )
}

export default OverlayGraphSettings
