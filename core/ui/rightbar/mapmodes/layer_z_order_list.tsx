/**
 * Draggable, reorderable Layer Order list displayed inside Analysis (MapmodesTray)
 * allowing users to adjust the z-index stacking order of every enabled raster and vector overlay.
 *
 * @module core/ui/rightbar/mapmodes/layer_z_order_list
 */

import React, { useState } from 'react'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'

export interface LayerZOrderDisplayEntry {
  id: string
  kind: 'overlay' | 'raster'
  label: string
  opacityPct?: number
}

export interface LayerZOrderListProps {
  entries: LayerZOrderDisplayEntry[]
  hasNativeNames?: boolean
  isOpen: boolean
  onReorder: (arg0_next_order: string[]) => void
  onToggleOpen: () => void
}


/**
 * Collapsible Analysis -> Layer Order dropdown with HTML5 drag-and-drop and accessible up/down nudges.
 *
 * @param {LayerZOrderListProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let LayerZOrderList: React.FC<LayerZOrderListProps> = function (arg0_props) {
  //Convert from parameters
  let entries = arg0_props.entries
  let has_native_names = Boolean(arg0_props.hasNativeNames)
  let is_open = arg0_props.isOpen
  let on_reorder = arg0_props.onReorder
  let on_toggle_open = arg0_props.onToggleOpen

  //Declare local instance variables
  let [drag_id, set_drag_id] = useState<string | null>(null)
  let [over_id, set_over_id] = useState<string | null>(null)
  let { t } = useLocalisation()
  let lo_t = (t.mapmodes as any)?.layerOrder || {}

  //Function body
  let moveItem = function (arg0_from_idx: number, arg1_to_idx: number) {
    if (arg0_from_idx < 0 || arg1_to_idx < 0 || arg0_from_idx >= entries.length || arg1_to_idx >= entries.length || arg0_from_idx === arg1_to_idx)
      return
    let next = entries.map((arg0_e) => arg0_e.id)
    let [moved] = next.splice(arg0_from_idx, 1)
    next.splice(arg1_to_idx, 0, moved)
    on_reorder(next)
  }

  let iconForEntry = function (arg0_entry: LayerZOrderDisplayEntry): string {
    if (arg0_entry.kind === 'raster')
      return 'grid_on'
    if (arg0_entry.id === 'historical_borders')
      return 'flag'
    if (arg0_entry.id === 'stadester')
      return 'location_city'
    if (arg0_entry.id === 'spike_map')
      return 'landscape'
    if (arg0_entry.id === 'circle_sizing')
      return 'bubble_chart'
    if (arg0_entry.id === 'custom_vector')
      return 'polyline'
    return 'layers'
  }

  //Return statement
  return (
    <div className="border border-border/70 bg-card/40">
      <button
        type="button"
        data-layer-order-toggle="true"
        onClick={on_toggle_open}
        className="w-full flex items-center justify-between px-2 py-1.5 bg-muted/35 hover:bg-muted/60 text-left cursor-pointer transition-colors"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon name="swap_vert" className="text-primary text-xs shrink-0" />
          <span className="text-xs font-bold text-foreground truncate">
            {lo_t.title || 'Layer Order'}
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[10px] text-muted-foreground font-mono">
            {entries.length}
          </span>
          <Icon
            name={is_open ? 'expand_less' : 'expand_more'}
            className="text-xs text-muted-foreground"
          />
        </div>
      </button>

      {is_open && (
        <div className="p-1.5 border-t border-border/60 space-y-1 bg-background/40" data-layer-order-list="true">
          {entries.length === 0 ? (
            <div className="px-1.5 py-1 text-[11px] text-muted-foreground">
              {lo_t.empty || 'Enable at least one layer to adjust stacking order.'}
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between px-1 text-[10px] text-muted-foreground/80">
                <span>{lo_t.topHint || 'Top = drawn above'}</span>
                <span>{lo_t.dragHint || 'Drag to reorder'}</span>
              </div>
              {entries.map((arg0_entry, arg1_idx) => {
                let is_dragging = drag_id === arg0_entry.id
                let is_over = over_id === arg0_entry.id && drag_id !== arg0_entry.id

                return (
                  <div
                    key={arg0_entry.id}
                    draggable
                    data-layer-order-item={arg0_entry.id}
                    onDragStart={(arg0_e) => {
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
                    className={`flex items-center justify-between gap-1.5 px-1.5 py-1 border text-xs select-none cursor-grab active:cursor-grabbing transition-colors ${
                      is_over
                        ? 'border-primary bg-primary/15'
                        : is_dragging
                          ? 'border-primary/60 bg-muted/60 opacity-60'
                          : 'border-border/60 bg-card/70 hover:bg-muted/40'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <Icon name="drag_indicator" className="text-xs text-muted-foreground shrink-0" />
                      <Icon name={iconForEntry(arg0_entry)} className="text-xs text-primary shrink-0" />
                      <span className="truncate text-foreground font-medium">{arg0_entry.label}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {arg0_entry.kind === 'raster' && arg0_entry.opacityPct !== undefined && (
                        <span className="text-[10px] text-muted-foreground tabular-nums">
                          {arg0_entry.opacityPct}%
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={arg1_idx === 0}
                        onClick={(arg0_e) => {
                          arg0_e.stopPropagation()
                          moveItem(arg1_idx, arg1_idx - 1)
                        }}
                        className="w-5 h-5 inline-flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
                        title={lo_t.moveUp || 'Move up'}
                        aria-label={lo_t.moveUp || 'Move up'}
                      >
                        <Icon name="keyboard_arrow_up" className="text-xs" />
                      </button>
                      <button
                        type="button"
                        disabled={arg1_idx === entries.length - 1}
                        onClick={(arg0_e) => {
                          arg0_e.stopPropagation()
                          moveItem(arg1_idx, arg1_idx + 1)
                        }}
                        className="w-5 h-5 inline-flex items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
                        title={lo_t.moveDown || 'Move down'}
                        aria-label={lo_t.moveDown || 'Move down'}
                      >
                        <Icon name="keyboard_arrow_down" className="text-xs" />
                      </button>
                    </div>
                  </div>
                )
              })}
              {has_native_names && (
                <div className="flex items-center gap-1.5 px-1.5 py-1 border border-dashed border-border/50 text-[10px] text-muted-foreground italic">
                  <Icon name="auto_stories" className="text-xs shrink-0" />
                  <span className="truncate">
                    {lo_t.nativeNamesPinned || 'Native Names (pinned above rasters, below overlays)'}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
