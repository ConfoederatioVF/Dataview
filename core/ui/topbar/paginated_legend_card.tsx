/**
 * Unified paginated map legend container hosting continuous colourbars, categorical
 * legends, and Stadestér settlements legends. When multiple legends are active,
 * compact page numbers sit inline in the top "Legends" header beside the collapse
 * chevron (with no redundant bottom bar or left/right arrows). When only a single
 * legend is active, the top wrapper header is omitted and the collapse chevron
 * drops directly into that indicator's own header row.
 *
 * @module core/ui/topbar/paginated_legend_card
 */

import React, { useEffect, useState } from 'react'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'

export interface PaginatedLegendRenderContext {
  collapseControl: React.ReactNode | null
  isMinimised: boolean
  onToggleMinimised?: () => void
}

export interface PaginatedLegendItem {
  dataLayerId?: string
  id: string
  opacity: number
  render: (arg0_ctx: PaginatedLegendRenderContext) => React.ReactNode
  title: string
}

export interface PaginatedLegendSelection {
  dataLayerId?: string
  id: string
}

export interface PaginatedLegendCardProps {
  isMobile?: boolean
  items: PaginatedLegendItem[]
  onActiveItemChange?: (arg0_selection: PaginatedLegendSelection | null) => void
  onResizeWidth?: (arg0_width: number) => void
  width?: number | string
}


/**
 * Renders one or more active map legends inside a single collapsible frame,
 * embedding page number controls directly in the legend title bar when multiple
 * legends are active and dropping the collapse chevron into the indicator header
 * when only a single legend is present.
 *
 * @param {PaginatedLegendCardProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let PaginatedLegendCard: React.FC<PaginatedLegendCardProps> = React.memo(function (
  arg0_props: PaginatedLegendCardProps
): React.ReactElement | null {
  //Convert from parameters
  let is_mobile = Boolean(arg0_props.isMobile)
  let items = arg0_props.items || []
  let on_active_item_change = arg0_props.onActiveItemChange
  let on_resize_width = arg0_props.onResizeWidth
  let width = arg0_props.width ?? 336

  //Declare local instance variables
  let [active_id, set_active_id] = useState<string | null>(() => items[0]?.id ?? null)
  let [is_minimised, set_is_minimised] = useState<boolean>(false)
  let { t } = useLocalisation()

  //Function body
  useEffect(() => {
    if (items.length === 0) {
      set_active_id(null)
      return
    }
    if (!active_id || !items.some((arg0_it) => arg0_it.id === active_id))
      set_active_id(items[0].id)
  }, [active_id, items])

  let active_index = items.length > 0
    ? items.findIndex((arg0_it) => arg0_it.id === active_id)
    : -1
  if (items.length > 0 && active_index < 0)
    active_index = 0
  let active_item = (items.length > 0 && active_index >= 0) ? items[active_index] : null
  let resolved_item_id = active_item ? active_item.id : null
  let resolved_layer_id = active_item ? active_item.dataLayerId : undefined

  useEffect(() => {
    if (!on_active_item_change)
      return
    if (!resolved_item_id) {
      on_active_item_change(null)
      return
    }
    on_active_item_change({
      dataLayerId: resolved_layer_id,
      id: resolved_item_id,
    })
  }, [on_active_item_change, resolved_item_id, resolved_layer_id])

  //Guard clauses
  if (!active_item)
    return null

  let effective_opacity = Math.max(0, Math.min(1, Number.isFinite(active_item.opacity) ? active_item.opacity : 1))
  let has_multiple = items.length > 1
  let maximise_label = t.hud.maximiseLegend || 'Maximise legend'
  let minimise_label = t.hud.minimiseLegend || 'Minimise legend'

  let toggle_minimised = function () {
    set_is_minimised((arg0_prev) => !arg0_prev)
  }

  let collapse_button = (
    <button
      type="button"
      data-legend-minimise-toggle="true"
      data-ui-micro={is_mobile ? 'true' : undefined}
      onClick={(arg0_e) => {
        arg0_e.stopPropagation()
        toggle_minimised()
      }}
      className={`flex items-center justify-center ${
        is_mobile
          ? 'h-[18px] w-[18px]'
          : 'h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)]'
      } text-muted-foreground hover:text-foreground hover:bg-muted/60 rounded-none transition-colors cursor-pointer shrink-0`}
      title={is_minimised ? maximise_label : minimise_label}
      aria-expanded={!is_minimised}
      aria-label={is_minimised ? maximise_label : minimise_label}
    >
      <Icon
        name={is_minimised ? 'expand_more' : 'expand_less'}
        size={is_mobile ? '0.9rem' : undefined}
        className={is_mobile ? 'leading-none text-current' : 'text-base leading-none text-current'}
      />
    </button>
  )

  let handle_resize_mouse_down = function (arg0_e: React.MouseEvent) {
    arg0_e.preventDefault()
    arg0_e.stopPropagation()
    let start_w = (typeof width === 'number') ? width : 336
    let start_x = arg0_e.clientX

    let on_mouse_move = function (arg0_move_e: MouseEvent) {
      let delta = arg0_move_e.clientX - start_x
      let next_w = Math.max(260, Math.min(650, start_w + delta))
      if (on_resize_width)
        on_resize_width(next_w)
    }

    let on_mouse_up = function () {
      window.removeEventListener('mousemove', on_mouse_move)
      window.removeEventListener('mouseup', on_mouse_up)
    }

    window.addEventListener('mousemove', on_mouse_move)
    window.addEventListener('mouseup', on_mouse_up)
  }

  //Return statement
  return (
    <div
      id="dataview-paginated-legend-card"
      data-legend-minimised={is_minimised ? 'true' : 'false'}
      data-legend-count={items.length}
      data-legend-layer-id={active_item.dataLayerId}
      data-raster-legend={active_item.dataLayerId}
      style={{
        opacity: effective_opacity,
        width: (typeof width === 'number') ? `${width}px` : width,
      }}
      className="relative pointer-events-auto rounded-none border border-border bg-card/95 backdrop-blur-md shadow-lg text-[var(--body-font-size)] text-card-foreground select-none font-sans overflow-hidden shrink-0"
    >
      {/* Draggable Right Border Resize Handle (Desktop) */}
      {!is_mobile && on_resize_width && typeof width === 'number' && (
        <div
          onMouseDown={handle_resize_mouse_down}
          className="absolute top-0 right-0 bottom-0 w-1.5 cursor-col-resize hover:bg-primary/50 active:bg-primary transition-colors z-30 group"
          title={t.hud.resizeColourbar}
        >
          <div className="w-[2px] h-6 bg-border group-hover:bg-primary absolute top-1/2 -translate-y-1/2 right-0.5" />
        </div>
      )}

      {/* Multi-Legend Header Row with Inline Page Numbers & Collapse Chevron */}
      {has_multiple && (
        <div
          data-legend-multi-header="true"
          onClick={is_minimised ? () => set_is_minimised(false) : undefined}
          className={`flex items-center justify-between gap-2 ${is_mobile ? 'px-2 py-1' : 'p-[var(--padding)]'} bg-muted/40 ${
            is_minimised ? 'cursor-pointer hover:bg-muted/60 transition-colors' : 'border-b border-border/70'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {is_minimised && (
              <span className={`font-bold text-foreground ${is_mobile ? 'text-[11.8px] leading-none' : 'text-xs leading-snug'} truncate`}>
                {active_item.title}
              </span>
            )}
            <div
              data-legend-pagination-bar="true"
              className={`flex items-center ${is_mobile ? 'gap-1' : 'gap-1.5'} overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden min-w-0`}
            >
              {items.map((arg0_it, arg1_idx) => {
                let is_current = arg1_idx === active_index
                return (
                  <button
                    key={arg0_it.id}
                    type="button"
                    data-legend-page-btn={arg1_idx}
                    data-ui-micro={is_mobile ? 'true' : undefined}
                    aria-current={is_current ? 'page' : undefined}
                    onClick={(arg0_e) => {
                      arg0_e.stopPropagation()
                      set_active_id(arg0_it.id)
                      if (on_active_item_change) {
                        on_active_item_change({
                          dataLayerId: arg0_it.dataLayerId,
                          id: arg0_it.id,
                        })
                      }
                      if (is_minimised)
                        set_is_minimised(false)
                    }}
                    title={arg0_it.title}
                    aria-label={`${arg1_idx + 1}: ${arg0_it.title}`}
                    className={`${
                      is_mobile
                        ? 'h-[18px] min-w-[18px] px-1 text-[11.8px]'
                        : 'h-[var(--ui-control-height-sm)] min-w-[var(--ui-control-height-sm)] px-1.5 text-xs'
                    } inline-flex items-center justify-center border rounded-none leading-none tabular-nums cursor-pointer transition-colors shrink-0 ${
                      is_current
                        ? 'bg-primary text-primary-foreground border-border font-bold'
                        : 'bg-background/80 hover:bg-muted text-muted-foreground hover:text-foreground border-border font-medium'
                    }`}
                  >
                    {arg1_idx + 1}
                  </button>
                )
              })}
            </div>
          </div>

          {collapse_button}
        </div>
      )}

      {/* Active Legend Page Content */}
      {has_multiple ? (
        !is_minimised && (
          <div className="w-full min-w-0">
            {active_item.render({
              collapseControl: null,
              isMinimised: false,
            })}
          </div>
        )
      ) : (
        <div className="w-full min-w-0">
          {active_item.render({
            collapseControl: collapse_button,
            isMinimised: is_minimised,
            onToggleMinimised: toggle_minimised,
          })}
        </div>
      )}
    </div>
  )
})

export default PaginatedLegendCard
