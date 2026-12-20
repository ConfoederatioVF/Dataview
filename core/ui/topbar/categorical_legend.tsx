import React, { useMemo, useState } from 'react'
import { CategoricalLegendEntry, CategoricalLegendGroup } from '@server/layer_parser'
import { Icon } from '@ui/components/icon'
import { formatLocalisedString, useLocalisation } from '@localisation'

export interface CategoricalLegendProps {
  activeValue?: number | null
  categories: CategoricalLegendEntry[]
  groups?: CategoricalLegendGroup[]
  isLandSurface?: boolean
  isolatedClassIds?: number[]
  legendTitle: string
  onToggleIsolateClass?: (arg0_id: number | null) => void
  onResizeWidth?: (arg0_width: number) => void
  width?: number | string
}

/**
 * Grouped categorical legend card supporting Hollinger climate/anthrome classes and Land Surface tri-phase swatches.
 * Matches Stadestér legend card chrome and supports multi-class toggle filtering without hover layout shift.
 *
 * @param {CategoricalLegendProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let CategoricalLegend: React.FC<CategoricalLegendProps> = React.memo(function (arg0_props) {
  //Convert from parameters
  let active_val = arg0_props.activeValue
  let categories = arg0_props.categories || []
  let groups = arg0_props.groups || []
  let is_land_surface = Boolean(arg0_props.isLandSurface)
  let isolated_class_ids = arg0_props.isolatedClassIds || []
  let legend_title = arg0_props.legendTitle
  let on_toggle_isolate_class = arg0_props.onToggleIsolateClass
  let width = arg0_props.width ?? 336

  //Declare local instance variables
  let [collapsed, set_collapsed] = useState<boolean>(false)
  let [collapsed_groups, set_collapsed_groups] = useState<Record<string, boolean>>({})
  let active_class_id: number | null
  let grouped_sections: Array<{ id: string; items: CategoricalLegendEntry[]; name: string }>
  let has_isolation = isolated_class_ids.length > 0
  let isolated_set = useMemo(() => new Set<number>(isolated_class_ids), [isolated_class_ids])
  let { t } = useLocalisation()

  //Function body
  if (active_val !== null && active_val !== undefined && Number.isFinite(active_val)) {
    if (is_land_surface) {
      active_class_id = active_val > 0 ? 1 : (active_val < 0 ? -1 : 0)
    } else {
      active_class_id = Math.round(active_val)
    }
  } else {
    active_class_id = null
  }

  grouped_sections = useMemo(() => {
    let by_group = new Map<string, CategoricalLegendEntry[]>()
    for (let i = 0; i < categories.length; i++) {
      let cat = categories[i]
      let g_id = cat.group || 'all'
      let list = by_group.get(g_id)
      if (!list) {
        list = []
        by_group.set(g_id, list)
      }
      list.push(cat)
    }

    let sections: Array<{ id: string; items: CategoricalLegendEntry[]; name: string }> = []
    let seen = new Set<string>()
    for (let i = 0; i < groups.length; i++) {
      let g = groups[i]
      let items = by_group.get(g.id)
      if (items && items.length > 0) {
        sections.push({ id: g.id, items, name: g.name })
        seen.add(g.id)
      }
    }

    for (let [g_id, items] of by_group.entries()) {
      if (!seen.has(g_id) && items.length > 0)
        sections.push({ id: g_id, items, name: g_id })
    }
    return sections
  }, [categories, groups])

  //Return statement
  return (
    <div
      id="dataview-categorical-legend"
      style={{ width: (typeof width === 'number') ? `${width}px` : width }}
      className={`relative rounded-none border border-border bg-card/95 backdrop-blur-md px-[var(--padding)] ${collapsed ? 'py-1.5' : 'pt-[var(--padding)] pb-2.5'} shadow-lg text-[var(--body-font-size)] text-card-foreground select-none font-sans`}
    >
      {/* Header: Title, Class Count, Show All, and Chevron Toggle (matching Stadestér legend styling) */}
      <div
        className={`flex items-center justify-between gap-2 ${collapsed ? 'cursor-pointer' : 'pb-1.5 mb-1.5 border-b border-border/50'}`}
        onClick={collapsed ? () => set_collapsed(false) : undefined}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon name="view_list" className="text-primary text-xs shrink-0" />
          <span className="font-bold text-foreground text-xs truncate">{legend_title}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {has_isolation && on_toggle_isolate_class && (
            <button
              type="button"
              style={{ fontSize: '10px' }}
              onClick={(arg0_e) => {
                arg0_e.stopPropagation()
                on_toggle_isolate_class(null)
              }}
              className="px-1.5 py-0.5 text-[10px] leading-tight bg-primary/20 text-primary border border-primary/50 hover:bg-primary/30 rounded-none cursor-pointer font-medium transition-colors"
              title={t.hollinger?.showAllClasses || 'Show All'}
            >
              {t.hollinger?.showAllClasses || 'Show All'}
            </button>
          )}
          <span className="text-foreground text-[11px] font-mono shrink-0">
            {formatLocalisedString(t.hollinger?.categoryCount || '£1£ classes', categories.length)}
          </span>
          <button
            type="button"
            onClick={(arg0_e) => {
              arg0_e.stopPropagation()
              set_collapsed((arg0_prev) => !arg0_prev)
            }}
            className="flex items-center justify-center p-0.5 text-muted-foreground hover:text-foreground hover:bg-muted/60 rounded-none transition-colors cursor-pointer"
            title={collapsed ? (t.hollinger?.expandLegend || 'Expand legend') : (t.hollinger?.collapseLegend || 'Minimise legend')}
            aria-expanded={!collapsed}
            aria-label={collapsed ? (t.hollinger?.expandLegend || 'Expand legend') : (t.hollinger?.collapseLegend || 'Minimise legend')}
          >
            <Icon name={collapsed ? 'expand_more' : 'expand_less'} className="text-base leading-none text-current" />
          </button>
        </div>
      </div>

      {/* Grouped Swatches */}
      {!collapsed && (
        <div className="max-h-56 overflow-y-auto space-y-1.5 pr-0.5 custom-scrollbar">
          {grouped_sections.map((arg0_sec) => {
            let is_group_collapsed = Boolean(collapsed_groups[arg0_sec.id])
            let show_group_header = grouped_sections.length > 1

            return (
              <div key={arg0_sec.id} className="space-y-1">
                {show_group_header && (
                  <button
                    type="button"
                    style={{ fontSize: '10px' }}
                    onClick={() => set_collapsed_groups((arg0_prev) => ({
                      ...arg0_prev,
                      [arg0_sec.id]: !arg0_prev[arg0_sec.id],
                    }))}
                    className="w-full flex items-center justify-between text-[10px] uppercase tracking-wider font-semibold text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
                  >
                    <span>{arg0_sec.name}</span>
                    <Icon name={is_group_collapsed ? 'chevron_right' : 'expand_more'} className="text-xs text-current" />
                  </button>
                )}

                {!is_group_collapsed && (
                  <div className="flex flex-wrap gap-1 pt-0.5 text-[11px]">
                    {arg0_sec.items.map((arg0_cat) => {
                      let is_hovered = active_class_id === arg0_cat.id
                      let is_isolated = isolated_set.has(arg0_cat.id)
                      let is_dimmed = has_isolation && !is_isolated
                      let swatch_rgb = `rgb(${arg0_cat.rgb[0]}, ${arg0_cat.rgb[1]}, ${arg0_cat.rgb[2]})`
                      let display_label = is_land_surface || arg0_cat.code === String(arg0_cat.id) || arg0_cat.code === 'Water'
                        ? arg0_cat.name
                        : `${arg0_cat.code} · ${arg0_cat.name}`

                      let chip_state_class = is_isolated
                        ? 'border-primary bg-primary/20 text-foreground ring-1 ring-inset ring-primary/60'
                        : is_hovered
                          ? 'border-foreground/80 bg-muted/80 text-foreground ring-1 ring-inset ring-foreground/40'
                          : 'border-border bg-background text-foreground hover:bg-muted/70'

                      return (
                        <button
                          key={`${arg0_sec.id}_${arg0_cat.id}`}
                          type="button"
                          aria-pressed={is_isolated}
                          onClick={() => {
                            if (on_toggle_isolate_class)
                              on_toggle_isolate_class(arg0_cat.id)
                          }}
                          title={`${display_label} - ${t.hollinger?.filterClass || 'Click to toggle classification'}`}
                          className={`flex items-center gap-1.5 px-1.5 py-0.5 text-[11px] leading-tight font-medium border rounded-none cursor-pointer transition-colors ${chip_state_class} ${is_dimmed ? 'opacity-45 hover:opacity-85' : ''}`}
                        >
                          <span
                            className="w-2 h-2 rounded-none shrink-0 border border-foreground/20"
                            style={{ backgroundColor: swatch_rgb }}
                          />
                          <span className="truncate max-w-[165px]">{display_label}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
})

export default CategoricalLegend
