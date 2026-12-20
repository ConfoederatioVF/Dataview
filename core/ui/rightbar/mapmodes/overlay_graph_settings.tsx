/**
 * Compact inline settings subpanel rendered inside `MapmodesTray` under Analysis -> Overlay Graph.
 * Controls the 2x2 quadrant placement order via a draggable grid (avoiding duplication with
 * Overlay Graph Appearance controls).
 *
 * @module core/ui/rightbar/mapmodes/overlay_graph_settings
 */

import React, { useState } from 'react'
import {
  DEFAULT_OVERLAY_GRAPH_CHART_ORDER,
  type OverlayGraphChartId,
  type OverlayGraphChartOrder,
  type OverlayGraphConfig,
} from '@framework/geopng/types.ts'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'

export interface OverlayGraphSettingsProps {
  onOpenAppearance: () => void
  overlayGraphConfig: OverlayGraphConfig
  setOverlayGraphConfig: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
}

let QUADRANT_SLOTS = ['NW', 'NE', 'SW', 'SE']


/**
 * Inline MapmodesTray Analysis settings for arranging the Overlay Graph 2x2 chart grid.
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
  let [drag_idx, set_drag_idx] = useState<number | null>(null)
  let [over_idx, set_over_idx] = useState<number | null>(null)
  let [selected_idx, set_selected_idx] = useState<number | null>(null)
  let { t } = useLocalisation()
  let og_t = t.overlayGraph!

  let chart_order: OverlayGraphChartOrder = (Array.isArray(config.chartOrder) && config.chartOrder.length === 4)
    ? config.chartOrder
    : DEFAULT_OVERLAY_GRAPH_CHART_ORDER

  let is_default_order = chart_order.every((arg0_id, arg1_i) => arg0_id === DEFAULT_OVERLAY_GRAPH_CHART_ORDER[arg1_i])

  let chart_meta: Record<OverlayGraphChartId, { icon: string; label: string }> = {
    cities: { icon: 'location_city', label: og_t.chartTileCities || 'Largest Settlements' },
    economy: { icon: 'trending_up', label: og_t.chartTileEconomy || 'Economies (GDP)' },
    gini: { icon: 'bar_chart', label: og_t.chartTileGini || 'Gini (GDP PPP)' },
    population: { icon: 'groups', label: og_t.chartTilePopulation || 'Population' },
  }

  //Function body
  let swapSlots = (arg0_from: number, arg1_to: number) => {
    if (arg0_from === arg1_to || arg0_from < 0 || arg1_to < 0 || arg0_from > 3 || arg1_to > 3)
      return
    set_config((arg0_prev) => {
      let base = (Array.isArray(arg0_prev.chartOrder) && arg0_prev.chartOrder.length === 4)
        ? [...arg0_prev.chartOrder] as OverlayGraphChartOrder
        : [...DEFAULT_OVERLAY_GRAPH_CHART_ORDER] as OverlayGraphChartOrder
      let tmp = base[arg0_from]
      base[arg0_from] = base[arg1_to]
      base[arg1_to] = tmp
      return {
        ...arg0_prev,
        chartOrder: base,
      }
    })
  }

  let handleTileClick = (arg0_idx: number) => {
    if (selected_idx === null) {
      set_selected_idx(arg0_idx)
      return
    }
    if (selected_idx === arg0_idx) {
      set_selected_idx(null)
      return
    }
    swapSlots(selected_idx, arg0_idx)
    set_selected_idx(null)
  }

  //Return statement
  return (
    <div className="w-full space-y-2 animate-in fade-in-0 duration-100 font-sans">
      {/* Draggable 2x2 Quadrant Order Grid */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground font-medium">{og_t.chartGridOrder || 'Graph Layout Order'}</span>
          {!is_default_order && (
            <button
              type="button"
              onClick={() => {
                set_selected_idx(null)
                set_config((arg0_prev) => ({
                  ...arg0_prev,
                  chartOrder: [...DEFAULT_OVERLAY_GRAPH_CHART_ORDER] as OverlayGraphChartOrder,
                }))
              }}
              className="h-6 px-1.5 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground border border-border bg-background hover:bg-muted rounded-none cursor-pointer transition-colors"
            >
              <Icon name="restart_alt" size={12} />
              <span>{og_t.resetLayout || 'Reset'}</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5" data-overlay-graph-order-grid="true">
          {chart_order.map((arg0_chart_id, arg1_idx) => {
            let meta = chart_meta[arg0_chart_id]
            let is_dragging_this = drag_idx === arg1_idx
            let is_drop_target = over_idx === arg1_idx && drag_idx !== null && drag_idx !== arg1_idx
            let is_selected = selected_idx === arg1_idx

            return (
              <div
                key={`${QUADRANT_SLOTS[arg1_idx]}_${arg0_chart_id}`}
                data-overlay-grid-slot={QUADRANT_SLOTS[arg1_idx]}
                data-overlay-grid-chart={arg0_chart_id}
                draggable={true}
                onClick={() => handleTileClick(arg1_idx)}
                onDragStart={(arg0_e) => {
                  set_drag_idx(arg1_idx)
                  set_selected_idx(null)
                  arg0_e.dataTransfer.effectAllowed = 'move'
                  arg0_e.dataTransfer.setData('text/plain', String(arg1_idx))
                }}
                onDragOver={(arg0_e) => {
                  arg0_e.preventDefault()
                  arg0_e.dataTransfer.dropEffect = 'move'
                  if (over_idx !== arg1_idx)
                    set_over_idx(arg1_idx)
                }}
                onDragLeave={() => {
                  if (over_idx === arg1_idx)
                    set_over_idx(null)
                }}
                onDrop={(arg0_e) => {
                  arg0_e.preventDefault()
                  let raw_from = arg0_e.dataTransfer.getData('text/plain')
                  let from_idx = drag_idx !== null ? drag_idx : parseInt(raw_from, 10)
                  if (Number.isFinite(from_idx))
                    swapSlots(from_idx, arg1_idx)
                  set_drag_idx(null)
                  set_over_idx(null)
                }}
                onDragEnd={() => {
                  set_drag_idx(null)
                  set_over_idx(null)
                }}
                className={`p-1.5 border rounded-none select-none cursor-grab active:cursor-grabbing transition-colors flex flex-col gap-1 ${
                  is_drop_target || is_selected
                    ? 'border-primary bg-primary/15 text-foreground'
                    : is_dragging_this
                      ? 'border-primary/60 bg-background/40 opacity-60'
                      : 'border-border bg-background/60 hover:bg-muted/60 text-foreground'
                }`}
                title={og_t.chartGridDragHint || 'Drag or click two charts to swap quadrants'}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    {QUADRANT_SLOTS[arg1_idx]}
                  </span>
                  <Icon name="drag_indicator" size={13} className="text-muted-foreground/80 shrink-0" />
                </div>
                <div className="flex items-center gap-1.5 min-w-0">
                  <Icon name={meta.icon} size={14} className="text-primary shrink-0" />
                  <span className="text-xs font-medium truncate">{meta.label}</span>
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
          className="h-6 px-2 inline-flex items-center gap-1 text-xs font-bold bg-primary text-primary-foreground border border-primary hover:brightness-110 rounded-none cursor-pointer transition-all shrink-0"
        >
          <Icon name="tune" size={13} />
          <span>{og_t.openAppearance}</span>
        </button>
      </div>
    </div>
  )
}

export default OverlayGraphSettings
