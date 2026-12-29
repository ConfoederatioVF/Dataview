import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CategoricalLegendEntry, CategoricalLegendGroup } from '@server/layer_parser'
import {
  computeCategoricalLegendRows,
  createCanvasTextMeasurer,
  type LegendLayoutRow,
} from '@framework/raster/categorical_legend_layout'
import { Icon } from '@ui/components/icon'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@ui/components/tooltip'
import { formatLocalisedString, useLocalisation } from '@localisation'

export interface CategoricalLegendProps {
  activeValue?: number | null
  categories: CategoricalLegendEntry[]
  collapseControl?: React.ReactNode
  embedded?: boolean
  excludedClassIds?: number[]
  groups?: CategoricalLegendGroup[]
  isLandSurface?: boolean
  isMinimised?: boolean
  isolatedClassIds?: number[]
  legendSubtitle?: string
  legendTitle: string
  onToggleIsolateClass?: (arg0_id: number | null, arg1_mode?: 'cycle' | 'exclude') => void
  onToggleMinimised?: () => void
  onResizeWidth?: (arg0_width: number) => void
  width?: number | string
}

let DEFAULT_CHIP_CHROME_WIDTH = 28
let DEFAULT_FONT_FAMILY = '"Karla", sans-serif'
let DEFAULT_FONT_SIZE_PX = 13.6
let DEFAULT_FONT_WEIGHT = '500'
let DEFAULT_INNER_FALLBACK_WIDTH = 309
let DEFAULT_ROOT_FONT_SIZE = 16
let EMPTY_CATEGORIES: CategoricalLegendEntry[] = []
let EMPTY_GROUPS: CategoricalLegendGroup[] = []
let EMPTY_NUMBER_ARRAY: number[] = []


/**
 * Builds the canonical display label string for a categorical legend entry.
 *
 * @param {CategoricalLegendEntry} arg0_cat
 * @param {boolean} arg1_is_land_surface
 *
 * @returns {string}
 */
let buildCategoryDisplayLabel = function (
  arg0_cat: CategoricalLegendEntry,
  arg1_is_land_surface: boolean
): string {
  //Convert from parameters
  let cat = arg0_cat
  let is_land_surface = arg1_is_land_surface

  //Return statement
  return (is_land_surface || cat.code === String(cat.id) || cat.code === 'Water')
    ? cat.name
    : `${cat.code} · ${cat.name}`
}


/**
 * Grouped categorical legend card supporting Hollinger climate/anthrome classes and Land Surface tri-phase swatches.
 * Matches Stadestér legend card chrome, packs rows top-to-bottom so every non-ending row contains at least two labels
 * (truncating the longer label with '...' and exposing a tooltip for truncated entries), and supports tri-state toggle
 * filtering (green: show only, red: hide, grey: neutral) without hover layout shift.
 *
 * @param {CategoricalLegendProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let CategoricalLegend: React.FC<CategoricalLegendProps> = React.memo(function (arg0_props) {
  //Convert from parameters
  let active_val = arg0_props.activeValue
  let categories = arg0_props.categories || EMPTY_CATEGORIES
  let collapse_control = arg0_props.collapseControl
  let embedded = Boolean(arg0_props.embedded)
  let excluded_class_ids = arg0_props.excludedClassIds || EMPTY_NUMBER_ARRAY
  let groups = arg0_props.groups || EMPTY_GROUPS
  let is_land_surface = Boolean(arg0_props.isLandSurface)
  let is_minimised_prop = Boolean(arg0_props.isMinimised)
  let isolated_class_ids = arg0_props.isolatedClassIds || EMPTY_NUMBER_ARRAY
  let legend_subtitle = arg0_props.legendSubtitle
  let legend_title = arg0_props.legendTitle
  let on_toggle_isolate_class = arg0_props.onToggleIsolateClass
  let on_toggle_minimised = arg0_props.onToggleMinimised
  let width = arg0_props.width ?? 336

  //Declare local instance variables
  let [collapsed, set_collapsed] = useState<boolean>(false)
  let [collapsed_groups, set_collapsed_groups] = useState<Record<string, boolean>>({})
  let [font_revision, set_font_revision] = useState<number>(0)
  let [layout_metrics, set_layout_metrics] = useState<{
    chip_chrome_width: number
    container_width: number
    font: string
    gap: number
  }>(() => ({
    chip_chrome_width: DEFAULT_CHIP_CHROME_WIDTH,
    container_width: (typeof width === 'number' && Number.isFinite(width))
      ? Math.max(120, Math.floor(width) - 27)
      : DEFAULT_INNER_FALLBACK_WIDTH,
    font: `${DEFAULT_FONT_WEIGHT} ${DEFAULT_FONT_SIZE_PX}px ${DEFAULT_FONT_FAMILY}`,
    gap: 4,
  }))
  let active_class_id: number | null
  let content_ref = useRef<HTMLDivElement>(null)
  let excluded_set = useMemo(() => new Set<number>(excluded_class_ids), [excluded_class_ids])
  let grouped_sections = useMemo(() => {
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
  let has_exclusion = excluded_class_ids.length > 0
  let has_filter = isolated_class_ids.length > 0 || has_exclusion
  let has_isolation = isolated_class_ids.length > 0
  let isolated_set = useMemo(() => new Set<number>(isolated_class_ids), [isolated_class_ids])
  let resolved_count_label: string | null = null
  let section_rows_map = useMemo(() => {
    let measure_text = createCanvasTextMeasurer(layout_metrics.font)
    let rows_by_section = new Map<string, LegendLayoutRow<CategoricalLegendEntry>[]>()

    //Reference font_revision so layout recalculates once web fonts finish loading
    let _font_rev = font_revision
    void _font_rev

    for (let i = 0; i < grouped_sections.length; i++) {
      let local_sec = grouped_sections[i]
      let local_input_items = local_sec.items.map((arg0_cat) => ({
        data: arg0_cat,
        label: buildCategoryDisplayLabel(arg0_cat, is_land_surface),
      }))
      let local_rows = computeCategoricalLegendRows(
        local_input_items,
        layout_metrics.container_width,
        {
          chipChromeWidth: layout_metrics.chip_chrome_width,
          font: layout_metrics.font,
          gap: layout_metrics.gap,
          measureText: measure_text,
        }
      )

      rows_by_section.set(local_sec.id, local_rows)
    }

    return rows_by_section
  }, [font_revision, grouped_sections, is_land_surface, layout_metrics])
  let { t } = useLocalisation()

  //Function body
  if (legend_subtitle === undefined) {
    resolved_count_label = formatLocalisedString(t.hollinger?.categoryCount || '£1£ classes', categories.length)
  } else {
    let trimmed_subtitle = legend_subtitle.replace(/\s+/g, ' ').trim()
    if (trimmed_subtitle.length > 0)
      resolved_count_label = `${categories.length} ${trimmed_subtitle}`
  }

  if (active_val !== null && active_val !== undefined && Number.isFinite(active_val)) {
    if (is_land_surface) {
      active_class_id = active_val > 0 ? 1 : (active_val < 0 ? -1 : 0)
    } else {
      active_class_id = Math.round(active_val)
    }
  } else {
    active_class_id = null
  }

  useEffect(() => {
    if (typeof document === 'undefined' || !document.fonts)
      return

    let is_active = true
    let handle_fonts_loaded = function () {
      if (is_active)
        set_font_revision((arg0_prev) => arg0_prev + 1)
    }

    document.fonts.ready.then(handle_fonts_loaded).catch(() => {})
    if (typeof document.fonts.addEventListener === 'function')
      document.fonts.addEventListener('loadingdone', handle_fonts_loaded)

    return () => {
      is_active = false
      if (typeof document.fonts.removeEventListener === 'function')
        document.fonts.removeEventListener('loadingdone', handle_fonts_loaded)
    }
  }, [])

  let is_collapsed = embedded ? is_minimised_prop : collapsed

  useLayoutEffect(() => {
    if (is_collapsed)
      return

    let el = content_ref.current
    if (!el)
      return

    let measure_container = function () {
      let local_el = content_ref.current
      if (!local_el)
        return

      let local_width = Math.floor(local_el.clientWidth)
      if (local_width <= 0)
        return

      let local_chip_chrome = DEFAULT_CHIP_CHROME_WIDTH
      let local_font_family = DEFAULT_FONT_FAMILY
      let local_font_size = `${DEFAULT_FONT_SIZE_PX}px`
      let local_font_weight = DEFAULT_FONT_WEIGHT
      let local_gap = 4

      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        let local_body_style = window.getComputedStyle(document.body)
        let local_root_style = window.getComputedStyle(document.documentElement)
        let local_parsed_rem = parseFloat(local_root_style.fontSize)
        let local_root_rem = (Number.isFinite(local_parsed_rem) && local_parsed_rem > 0)
          ? local_parsed_rem
          : DEFAULT_ROOT_FONT_SIZE

        local_chip_chrome = Math.round(2 + 1.625*local_root_rem)
        local_gap = Math.round(0.25*local_root_rem)
        if (local_body_style.fontFamily)
          local_font_family = local_body_style.fontFamily
        if (local_body_style.fontSize)
          local_font_size = local_body_style.fontSize

        let local_sample_row = local_el.querySelector('[data-legend-row]')
        if (local_sample_row) {
          let local_row_style = window.getComputedStyle(local_sample_row)
          let local_row_gap = parseFloat(local_row_style.columnGap || local_row_style.gap)
          if (Number.isFinite(local_row_gap) && local_row_gap >= 0)
            local_gap = Math.round(local_row_gap)
        }

        let local_sample_chip = local_el.querySelector('button[data-legend-chip="true"]')
        if (local_sample_chip) {
          let local_chip_style = window.getComputedStyle(local_sample_chip)
          let local_border_l = parseFloat(local_chip_style.borderLeftWidth) || 0
          let local_border_r = parseFloat(local_chip_style.borderRightWidth) || 0
          let local_chip_gap = parseFloat(local_chip_style.columnGap || local_chip_style.gap) || 0
          let local_pad_l = parseFloat(local_chip_style.paddingLeft) || 0
          let local_pad_r = parseFloat(local_chip_style.paddingRight) || 0
          let local_swatch_el = local_sample_chip.querySelector('[data-legend-swatch="true"]')
          let local_swatch_w = (local_swatch_el)
            ? local_swatch_el.getBoundingClientRect().width
            : 0.5*local_root_rem

          if (local_chip_style.fontFamily)
            local_font_family = local_chip_style.fontFamily
          if (local_chip_style.fontSize)
            local_font_size = local_chip_style.fontSize
          if (local_chip_style.fontWeight)
            local_font_weight = local_chip_style.fontWeight

          let local_measured_chrome = Math.ceil(
            local_pad_l + local_pad_r + local_border_l + local_border_r + local_chip_gap + local_swatch_w
          )
          if (Number.isFinite(local_measured_chrome) && local_measured_chrome > 0)
            local_chip_chrome = local_measured_chrome
        }
      }

      let local_font = `${local_font_weight} ${local_font_size} ${local_font_family}`

      set_layout_metrics((arg0_prev) => {
        if (
          arg0_prev.container_width === local_width &&
          arg0_prev.chip_chrome_width === local_chip_chrome &&
          arg0_prev.gap === local_gap &&
          arg0_prev.font === local_font
        )
          return arg0_prev

        return {
          chip_chrome_width: local_chip_chrome,
          container_width: local_width,
          font: local_font,
          gap: local_gap,
        }
      })
    }

    measure_container()

    if (typeof ResizeObserver === 'undefined')
      return

    let observer = new ResizeObserver(measure_container)
    observer.observe(el)

    return () => {
      observer.disconnect()
    }
  }, [collapsed_groups, grouped_sections, is_collapsed, width])

  //Return statement
  return (
    <div
      id="dataview-categorical-legend"
      style={embedded ? { width: '100%' } : { width: (typeof width === 'number') ? `${width}px` : width }}
      className={embedded
        ? `relative w-full px-[var(--padding)] ${is_collapsed ? 'py-[var(--padding)]' : 'pt-[var(--padding)] pb-2.5'} text-[var(--body-font-size)] text-card-foreground select-none font-sans`
        : `relative rounded-none border border-border bg-card/95 backdrop-blur-md px-[var(--padding)] ${is_collapsed ? 'py-[var(--padding)]' : 'pt-[var(--padding)] pb-2.5'} shadow-lg text-[var(--body-font-size)] text-card-foreground select-none font-sans`
      }
    >
      {/* Header: Title, Class Count, Show All, and Collapse Chevron */}
      <div
        className={`flex items-center justify-between gap-2 ${is_collapsed ? 'cursor-pointer' : 'pb-1.5 mb-1.5 border-b border-border/50'}`}
        onClick={is_collapsed
          ? (embedded ? on_toggle_minimised : () => set_collapsed(false))
          : undefined}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon name="view_list" className="text-primary text-xs shrink-0" />
          <span className="font-bold text-foreground text-xs leading-snug truncate">{legend_title}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!is_collapsed && has_filter && on_toggle_isolate_class && (
            <button
              type="button"
              data-ui-micro="true"
              onClick={(arg0_e) => {
                arg0_e.stopPropagation()
                on_toggle_isolate_class(null)
              }}
              className="inline-flex items-center justify-center h-[18px] px-1.5 text-[11px] leading-none bg-primary/20 text-primary border border-primary/50 hover:bg-primary/30 rounded-none cursor-pointer font-medium transition-colors shrink-0"
              title={t.hollinger?.showAllClasses || 'Show All'}
            >
              {t.hollinger?.showAllClasses || 'Show All'}
            </button>
          )}
          {resolved_count_label && (
            <span
              className="inline-flex items-center h-[18px] max-w-[160px] text-foreground text-[11px] leading-none font-mono font-normal shrink-0"
              title={resolved_count_label}
            >
              <span className="truncate">{resolved_count_label}</span>
            </span>
          )}
          {embedded ? collapse_control : (
            <button
              type="button"
              onClick={(arg0_e) => {
                arg0_e.stopPropagation()
                set_collapsed((arg0_prev) => !arg0_prev)
              }}
              className="flex items-center justify-center h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] text-muted-foreground hover:text-foreground hover:bg-muted/60 rounded-none transition-colors cursor-pointer shrink-0"
              title={is_collapsed ? (t.hollinger?.expandLegend || 'Expand legend') : (t.hollinger?.collapseLegend || 'Minimise legend')}
              aria-expanded={!is_collapsed}
              aria-label={is_collapsed ? (t.hollinger?.expandLegend || 'Expand legend') : (t.hollinger?.collapseLegend || 'Minimise legend')}
            >
              <Icon name={is_collapsed ? 'expand_more' : 'expand_less'} className="text-base leading-none text-current" />
            </button>
          )}
        </div>
      </div>

      {/* Grouped Swatches */}
      {!is_collapsed && (
        <TooltipProvider delayDuration={150}>
          <div className="max-h-56 bg-card overflow-y-auto pr-0.5 custom-scrollbar">
            <div ref={content_ref} className="space-y-1.5 w-full">
              {grouped_sections.map((arg0_sec) => {
                let is_group_collapsed = Boolean(collapsed_groups[arg0_sec.id])
                let section_rows = section_rows_map.get(arg0_sec.id) || []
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
                      <div className="flex flex-col gap-1 pt-0.5 text-[11px]">
                        {section_rows.map((arg0_row, arg1_row_idx) => (
                          <div
                            key={`${arg0_sec.id}_row_${arg1_row_idx}`}
                            data-legend-row={arg1_row_idx}
                            className="flex flex-nowrap items-center gap-1 w-full min-w-0"
                          >
                            {arg0_row.items.map((arg0_row_item) => {
                              let cat = arg0_row_item.data
                              let filter_hint = t.hollinger?.filterClassTriState || t.hollinger?.filterClass || 'Toggle status. Green: Filter for. Red: Filter against'
                              let full_label = arg0_row_item.full_label
                              let is_excluded = excluded_set.has(cat.id)
                              let is_hovered = active_class_id === cat.id
                              let is_isolated = !is_excluded && isolated_set.has(cat.id)
                              let is_dimmed = has_isolation && !is_isolated && !is_excluded
                              let is_truncated = arg0_row_item.is_truncated
                              let filter_state = is_isolated ? 'include' : (is_excluded ? 'exclude' : 'neutral')
                              let rendered_label = arg0_row_item.display_label
                              let swatch_rgb = `rgb(${cat.rgb[0]}, ${cat.rgb[1]}, ${cat.rgb[2]})`

                              let chip_state_class = is_isolated
                                ? 'border-toggled bg-toggled/20 text-foreground shadow-xs'
                                : is_excluded
                                  ? 'border-primary bg-primary/20 text-foreground shadow-xs'
                                  : is_hovered
                                    ? 'border-foreground/75 bg-muted/60 text-foreground'
                                    : 'border-border/60 bg-muted/20 hover:bg-muted/60 text-muted-foreground hover:text-foreground'

                              let chip_button = (
                                <button
                                  key={is_truncated ? undefined : `${arg0_sec.id}_${cat.id}`}
                                  type="button"
                                  aria-label={`${full_label}: ${filter_hint}`}
                                  aria-pressed={is_isolated || is_excluded}
                                  data-filter-state={filter_state}
                                  data-legend-chip="true"
                                  data-truncated={is_truncated ? 'true' : 'false'}
                                  style={is_truncated && arg0_row_item.allocated_width !== null
                                    ? { maxWidth: `${arg0_row_item.allocated_width}px` }
                                    : undefined}
                                  onClick={() => {
                                    if (on_toggle_isolate_class)
                                      on_toggle_isolate_class(cat.id, 'cycle')
                                  }}
                                  onContextMenu={(arg0_e) => {
                                    arg0_e.preventDefault()
                                    if (on_toggle_isolate_class)
                                      on_toggle_isolate_class(cat.id, 'exclude')
                                  }}
                                  title={is_truncated ? undefined : filter_hint}
                                  className={`flex items-center gap-1.5 px-1.5 py-0.5 text-[11px] leading-tight font-medium border rounded-none cursor-pointer transition-colors whitespace-nowrap ${is_truncated ? 'min-w-0 shrink' : 'shrink-0'} ${chip_state_class} ${is_dimmed ? 'opacity-50 hover:opacity-90' : ''}`}
                                >
                                  <span
                                    data-legend-swatch="true"
                                    className="w-2 h-2 rounded-none shrink-0 border border-border"
                                    style={{ backgroundColor: swatch_rgb }}
                                  />
                                  <span className="whitespace-nowrap overflow-hidden">{rendered_label}</span>
                                </button>
                              )

                              if (is_truncated) {
                                return (
                                  <Tooltip key={`${arg0_sec.id}_${cat.id}`}>
                                    <TooltipTrigger asChild>
                                      {chip_button}
                                    </TooltipTrigger>
                                    <TooltipContent
                                      collisionPadding={8}
                                      side="top"
                                      sideOffset={6}
                                      className="z-[60] max-w-[calc(100vw-24px)] whitespace-normal sm:whitespace-nowrap"
                                    >
                                      <div className="flex flex-col gap-0.5">
                                        <div className="flex items-center gap-1.5">
                                          <span
                                            className="w-2 h-2 rounded-none shrink-0 border border-border"
                                            style={{ backgroundColor: swatch_rgb }}
                                          />
                                          <span className="font-medium text-popover-foreground">{full_label}</span>
                                        </div>
                                        <span className="text-muted-foreground">{filter_hint}</span>
                                      </div>
                                    </TooltipContent>
                                  </Tooltip>
                                )
                              }

                              return chip_button
                            })}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </TooltipProvider>
      )}
    </div>
  )
})

export default CategoricalLegend
