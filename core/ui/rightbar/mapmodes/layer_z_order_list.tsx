/**
 * Direct draggable, reorderable Layer Order list displayed inside Visualisation Settings
 * merged with Active Rasters selection, per-layer opacity sliders, and per-mapmode settings
 * popout buttons.
 *
 * @module core/ui/rightbar/mapmodes/layer_z_order_list
 */

import React, { useState } from 'react'
import { Icon } from '@ui/components/icon'
import { Slider } from '@ui/components/slider'
import { useLocalisation } from '@localisation'
import type { MapmodeSettingsKey } from './mapmode_settings_popout'

export interface LayerZOrderDisplayEntry {
  icon?: string
  id: string
  isFocused?: boolean
  isSettingsOpen?: boolean
  kind: 'overlay' | 'raster'
  label: string
  maxOpacityPct?: number
  opacityPct?: number
  removable?: boolean
  settingsKey?: MapmodeSettingsKey
}

export interface LayerZOrderListProps {
  entries: LayerZOrderDisplayEntry[]
  onChangeLayerOpacity?: (arg0_entry_id: string, arg1_opacity: number) => void
  onFocusEntry?: (arg0_entry_id: string) => void
  onOpenSettings?: (arg0_entry: LayerZOrderDisplayEntry, arg1_anchor?: { x: number; y: number } | null) => void
  onRemoveEntry?: (arg0_entry_id: string) => void
  onReorder: (arg0_next_order: string[]) => void
}


/**
 * Resolves the default Material Icon name for a Layer Order entry.
 *
 * @param {LayerZOrderDisplayEntry} arg0_entry
 *
 * @returns {string}
 */
function resolveEntryIcon (arg0_entry: LayerZOrderDisplayEntry): string {
  if (arg0_entry.icon)
    return arg0_entry.icon
  if (arg0_entry.kind === 'raster')
    return 'grid_on'
  if (arg0_entry.id === 'historical_borders')
    return 'flag'
  if (arg0_entry.id === 'historical_borders_strokes')
    return 'border_style'
  if (arg0_entry.id === 'native_names')
    return 'auto_stories'
  if (arg0_entry.id === 'stadester')
    return 'location_city'
  if (arg0_entry.id === 'spike_map')
    return 'landscape'
  if (arg0_entry.id === 'circle_sizing')
    return 'bubble_chart'
  if (arg0_entry.id === 'custom_vector')
    return 'polyline'
  if (arg0_entry.id === 'rsna')
    return 'texture'
  return 'layers'
}


/**
 * Direct draggable Layer Order list (not a collapsible dropdown) merged with active raster
 * focus selection, integrated per-layer opacity sliders, and per-mapmode settings popouts.
 *
 * @param {LayerZOrderListProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let LayerZOrderList: React.FC<LayerZOrderListProps> = function (arg0_props) {
  //Convert from parameters
  let entries = arg0_props.entries
  let on_change_layer_opacity = arg0_props.onChangeLayerOpacity
  let on_focus_entry = arg0_props.onFocusEntry
  let on_open_settings = arg0_props.onOpenSettings
  let on_remove_entry = arg0_props.onRemoveEntry
  let on_reorder = arg0_props.onReorder

  //Declare local instance variables
  let [drag_id, set_drag_id] = useState<string | null>(null)
  let [over_id, set_over_id] = useState<string | null>(null)
  let { t } = useLocalisation()
  let lo_t = (t.mapmodes as any)?.layerOrder || {}
  let opacity_label = t.sidebar?.visualisation?.opacity || 'Opacity'
  let open_settings_label = (t.mapmodes as any)?.openSettings || 'Appearance Settings'
  let remove_label = lo_t.removeLayer || t.sidebar?.visualisation?.removeRaster || 'Disable layer'

  //Function body
  let moveItem = function (arg0_from_idx: number, arg1_to_idx: number) {
    if (
      arg0_from_idx < 0 ||
      arg1_to_idx < 0 ||
      arg0_from_idx >= entries.length ||
      arg1_to_idx >= entries.length ||
      arg0_from_idx === arg1_to_idx
    )
      return
    let next = entries.map((arg0_e) => arg0_e.id)
    let [moved] = next.splice(arg0_from_idx, 1)
    next.splice(arg1_to_idx, 0, moved)
    on_reorder(next)
  }

  //Return statement
  return (
    <div className="space-y-1.5" data-layer-order-section="true">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[var(--body-font-size)] font-bold text-foreground">
          {lo_t.title || 'Layer Order'}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {entries.length}
        </span>
      </div>

      <div
        className="border border-border/70 bg-background/40 p-1.5 space-y-1.5"
        data-layer-order-list="true"
      >
        {entries.length === 0 ? (
          <div className="px-1.5 py-1 text-xs text-muted-foreground">
            {lo_t.empty || 'Enable at least one layer to adjust stacking order.'}
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between px-1 text-[11px] text-muted-foreground/80">
              <span>{lo_t.topHint || 'Top = drawn above'}</span>
              <span>{lo_t.dragHint || 'Drag to reorder'}</span>
            </div>
            {entries.map((arg0_entry, arg1_idx) => {
              let entry_icon = resolveEntryIcon(arg0_entry)
              let has_opacity_slider = Boolean(on_change_layer_opacity && arg0_entry.opacityPct !== undefined)
              let is_dragging = drag_id === arg0_entry.id
              let is_focused = Boolean(arg0_entry.isFocused)
              let is_over = over_id === arg0_entry.id && drag_id !== arg0_entry.id
              let is_raster = arg0_entry.kind === 'raster'
              let max_op_pct = arg0_entry.maxOpacityPct !== undefined ? arg0_entry.maxOpacityPct : 100
              let cur_op_pct = arg0_entry.opacityPct !== undefined
                ? Math.max(0, Math.min(max_op_pct, Math.round(arg0_entry.opacityPct)))
                : 100

              return (
                <div
                  key={arg0_entry.id}
                  draggable
                  data-layer-order-focused={is_focused ? 'true' : undefined}
                  data-layer-order-item={arg0_entry.id}
                  onClick={() => {
                    if (is_raster && on_focus_entry)
                      on_focus_entry(arg0_entry.id)
                  }}
                  onDragStart={(arg0_e) => {
                    let target_el = arg0_e.target as HTMLElement | null
                    if (
                      target_el &&
                      typeof target_el.closest === 'function' &&
                      (target_el.closest('[data-layer-opacity-row="true"]') || target_el.closest('button'))
                    ) {
                      arg0_e.preventDefault()
                      return
                    }
                    set_drag_id(arg0_entry.id)
                    arg0_e.dataTransfer.effectAllowed = 'move'
                    arg0_e.dataTransfer.setData('text/plain', arg0_entry.id)
                  }}
                  onDragOver={(arg0_e) => {
                    arg0_e.preventDefault()
                    arg0_e.dataTransfer.dropEffect = 'move'
                    if (over_id !== arg0_entry.id)
                      set_over_id(arg0_entry.id)
                  }}
                  onDragLeave={() => {
                    if (over_id === arg0_entry.id)
                      set_over_id(null)
                  }}
                  onDrop={(arg0_e) => {
                    arg0_e.preventDefault()
                    let src_id = drag_id || arg0_e.dataTransfer.getData('text/plain')
                    let from_idx = entries.findIndex((arg0_x) => arg0_x.id === src_id)
                    if (from_idx !== -1 && from_idx !== arg1_idx)
                      moveItem(from_idx, arg1_idx)
                    set_drag_id(null)
                    set_over_id(null)
                  }}
                  onDragEnd={() => {
                    set_drag_id(null)
                    set_over_id(null)
                  }}
                  className={`px-1.5 py-1.5 border text-xs select-none transition-colors space-y-1.5 ${
                    is_over
                      ? 'border-primary bg-primary/20'
                      : is_dragging
                        ? 'border-primary/60 bg-muted/60 opacity-60'
                        : is_focused
                          ? 'border-primary bg-primary/15'
                          : 'border-border/60 bg-card/70 hover:bg-muted/40'
                  } ${is_raster ? 'cursor-pointer' : ''}`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1 cursor-grab active:cursor-grabbing">
                      <Icon name="drag_indicator" className="text-xs text-muted-foreground shrink-0" />
                      <Icon name={entry_icon} className="text-xs text-primary shrink-0" />
                      <span
                        className={`truncate ${is_focused ? 'text-primary font-bold' : 'text-foreground font-medium'}`}
                        title={arg0_entry.label}
                      >
                        {arg0_entry.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        data-layer-order-move-up={arg0_entry.id}
                        disabled={arg1_idx === 0}
                        onClick={(arg0_e) => {
                          arg0_e.stopPropagation()
                          moveItem(arg1_idx, arg1_idx - 1)
                        }}
                        className="h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
                        title={lo_t.moveUp || 'Move up'}
                        aria-label={lo_t.moveUp || 'Move up'}
                      >
                        <Icon name="keyboard_arrow_up" className="text-xs" />
                      </button>
                      <button
                        type="button"
                        data-layer-order-move-down={arg0_entry.id}
                        disabled={arg1_idx === entries.length - 1}
                        onClick={(arg0_e) => {
                          arg0_e.stopPropagation()
                          moveItem(arg1_idx, arg1_idx + 1)
                        }}
                        className="h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
                        title={lo_t.moveDown || 'Move down'}
                        aria-label={lo_t.moveDown || 'Move down'}
                      >
                        <Icon name="keyboard_arrow_down" className="text-xs" />
                      </button>
                      {arg0_entry.settingsKey && on_open_settings && (
                        <button
                          type="button"
                          data-flat-control={arg0_entry.isSettingsOpen ? undefined : 'true'}
                          data-layer-order-settings-btn={arg0_entry.settingsKey}
                          onClick={(arg0_e) => {
                            arg0_e.stopPropagation()
                            let rect = arg0_e.currentTarget.getBoundingClientRect()
                            on_open_settings(arg0_entry, {
                              x: Math.round(rect.right + 12),
                              y: Math.round(rect.top),
                            })
                          }}
                          title={open_settings_label}
                          aria-label={`${arg0_entry.label} — ${open_settings_label}`}
                          aria-pressed={Boolean(arg0_entry.isSettingsOpen)}
                          className={`h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center rounded-none border cursor-pointer transition-colors ${
                            arg0_entry.isSettingsOpen
                              ? 'bg-primary text-primary-foreground border-primary'
                              : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
                          }`}
                        >
                          <Icon name="settings" className="text-xs" />
                        </button>
                      )}
                      {arg0_entry.removable && on_remove_entry && (
                        <button
                          type="button"
                          data-layer-order-remove-btn={arg0_entry.id}
                          onClick={(arg0_e) => {
                            arg0_e.stopPropagation()
                            on_remove_entry(arg0_entry.id)
                          }}
                          title={remove_label}
                          aria-label={`${arg0_entry.label} — ${remove_label}`}
                          className="h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-primary cursor-pointer transition-colors"
                        >
                          <Icon name="close" className="text-xs" />
                        </button>
                      )}
                    </div>
                  </div>

                  {has_opacity_slider && (
                    <div
                      data-layer-opacity-row="true"
                      data-layer-opacity-id={arg0_entry.id}
                      draggable={false}
                      onClick={(arg0_e) => arg0_e.stopPropagation()}
                      onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
                      onMouseDown={(arg0_e) => arg0_e.stopPropagation()}
                      className="flex items-center gap-2 pl-4 pr-0.5 cursor-default"
                    >
                      <span className="text-[11px] text-muted-foreground shrink-0">{opacity_label}</span>
                      <div className="flex-1 min-w-0">
                        <Slider
                          aria-label={`${arg0_entry.label} ${opacity_label}`}
                          value={[cur_op_pct]}
                          min={0}
                          max={max_op_pct}
                          step={1}
                          onValueChange={(arg0_vals: number[]) => {
                            if (on_change_layer_opacity)
                              on_change_layer_opacity(arg0_entry.id, arg0_vals[0]/100)
                          }}
                        />
                      </div>
                      <span className="text-[11px] text-foreground font-bold tabular-nums w-8 text-right shrink-0">
                        {cur_op_pct}%
                      </span>
                    </div>
                  )}
                </div>
              )
            })}
          </>
        )}
      </div>
    </div>
  )
}
