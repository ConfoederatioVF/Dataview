import React, { useMemo, useState } from 'react'
import { hasRasterPixelData, readRasterPixelDirect } from '@framework/geopng/raster_pixel_utils'
import { DecodedRaster } from '@framework/geopng/types'
import { CountryStats } from '@framework/geopng/polygon_binning'
import { UfDate } from '@framework/utils/uf_date'
import { CategoricalLegendEntry } from '@server/layer_parser'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'

export type CategorySortDirection = 'asc' | 'desc'

export type CategorySortKey = 'km2' | 'name' | 'pct'

export interface CategoryShareRow {
  color: string
  id: number
  km2: number
  name: string
  pct: number
}

export interface CategorySortState {
  dir: CategorySortDirection
  key: CategorySortKey
}

export interface CategoricalShareChartProps {
  activeLayerCategories?: CategoricalLegendEntry[]
  countryStats?: CountryStats | null
  currentYear?: number
  excludedCategoryIds?: number[]
  isLandSurface?: boolean
  isolatedCategoryIds?: number[]
  legendTitle?: string
  onToggleIsolateCategory?: (arg0_id: number | null, arg1_mode?: 'cycle' | 'exclude') => void
  raster: DecodedRaster | null
}

let EARTH_AREA_KM2 = 510072000
let EMPTY_CATEGORIES: CategoricalLegendEntry[] = []
let EMPTY_NUMBER_ARRAY: number[] = []


/**
 * Formats numbers using European decimal commas and compact SI suffixes.
 *
 * @param {number} arg0_val
 *
 * @returns {string}
 */
let formatKm2 = function (arg0_val: number): string {
  //Convert from parameters
  let val = arg0_val

  //Function body
  if (val >= 1e6)
    return `${(val/1e6).toFixed(2).replace('.', ',')}M km²`
  if (val >= 1e3)
    return `${(val/1e3).toFixed(1).replace('.', ',')}k km²`
  if (val > 0 && val < 10)
    return `${val.toFixed(1).replace('.', ',')} km²`

  //Return statement
  return `${Math.round(val)} km²`
}


/**
 * Computes the next table sort state when a column header is clicked.
 *
 * @param {CategorySortState} arg0_prev
 * @param {CategorySortKey} arg1_key
 *
 * @returns {CategorySortState}
 */
let getNextCategorySortState = function (
  arg0_prev: CategorySortState,
  arg1_key: CategorySortKey
): CategorySortState {
  //Convert from parameters
  let key = arg1_key
  let prev = arg0_prev

  //Declare local instance variables
  let next_dir: CategorySortDirection

  //Function body
  if (prev.key === key) {
    next_dir = (prev.dir === 'asc') ? 'desc' : 'asc'
  } else {
    next_dir = (key === 'name') ? 'asc' : 'desc'
  }

  //Return statement
  return { dir: next_dir, key }
}


/**
 * Returns a sorted copy of category share rows according to the active column and direction.
 *
 * @param {CategoryShareRow[]} arg0_rows
 * @param {CategorySortState} arg1_sort
 * @param {string} [arg2_locale]
 *
 * @returns {CategoryShareRow[]}
 */
let sortCategoryShareRows = function (
  arg0_rows: CategoryShareRow[],
  arg1_sort: CategorySortState,
  arg2_locale?: string
): CategoryShareRow[] {
  //Convert from parameters
  let rows = arg0_rows
  let sort = arg1_sort
  let locale = arg2_locale

  //Declare local instance variables
  let dir_mult = (sort.dir === 'asc') ? 1 : -1
  let sorted_rows = [...rows]

  //Function body
  let compareNames = function (arg0_a: string, arg1_b: string): number {
    //Return statement
    return arg0_a.localeCompare(arg1_b, locale, { numeric: true, sensitivity: 'base' })
  }

  sorted_rows.sort((arg0_a, arg1_b) => {
    if (sort.key === 'name') {
      let name_cmp = compareNames(arg0_a.name, arg1_b.name)*dir_mult
      if (name_cmp !== 0)
        return name_cmp
      return (arg1_b.pct - arg0_a.pct) || (arg0_a.id - arg1_b.id)
    }

    if (sort.key === 'km2') {
      let area_cmp = (arg0_a.km2 - arg1_b.km2)*dir_mult
      if (area_cmp !== 0)
        return area_cmp
      return compareNames(arg0_a.name, arg1_b.name) || (arg0_a.id - arg1_b.id)
    }

    let pct_cmp = (arg0_a.pct - arg1_b.pct)*dir_mult
    if (pct_cmp !== 0)
      return pct_cmp
    return compareNames(arg0_a.name, arg1_b.name) || (arg0_a.id - arg1_b.id)
  })

  //Return statement
  return sorted_rows
}


/**
 * Renders an area-weighted categorical distribution chart and sortable category table for categorical and tri-phase layers.
 *
 * @param {CategoricalShareChartProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let CategoricalShareChart: React.FC<CategoricalShareChartProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let categories = props.activeLayerCategories || EMPTY_CATEGORIES
  let country_stats = props.countryStats
  let excluded_category_ids = props.excludedCategoryIds || EMPTY_NUMBER_ARRAY
  let is_land_surface = Boolean(props.isLandSurface)
  let isolated_category_ids = props.isolatedCategoryIds || EMPTY_NUMBER_ARRAY
  let on_toggle_isolate = props.onToggleIsolateCategory
  let raster = props.raster

  //Declare local instance variables
  let { locale, t } = useLocalisation()
  let [sort_state, set_sort_state] = useState<CategorySortState>({ dir: 'desc', key: 'pct' })
  let columns: Array<{ align: 'left' | 'right'; key: CategorySortKey; label: string }>
  let display_year = UfDate.fromFractionalYear(props.currentYear ?? 1950).year
  let excluded_set = useMemo(() => new Set<number>(excluded_category_ids), [excluded_category_ids])
  let formatted_year = UfDate.formatYear(display_year, locale)
  let handleToggleSort: (arg0_key: CategorySortKey) => void
  let has_filter = isolated_category_ids.length > 0 || excluded_category_ids.length > 0
  let has_isolation = isolated_category_ids.length > 0
  let isolated_set = useMemo(() => new Set<number>(isolated_category_ids), [isolated_category_ids])
  let rows = useMemo(() => {
    if (!raster || !hasRasterPixelData(raster))
      return []

    let cat_map = new Map<number, CategoricalLegendEntry>()
    for (let i = 0; i < categories.length; i++)
      cat_map.set(categories[i].id, categories[i])

    let result: CategoryShareRow[] = []

    //Selected area filter: build rows from area-weighted polygon stats instead of global raster
    if (country_stats) {
      let area_by_id = new Map<number, number>()
      let total_area_km2 = 0

      if (is_land_surface && country_stats.triphaseAreaKm2) {
        let tri = country_stats.triphaseAreaKm2
        if (tri.neg > 0) {
          area_by_id.set(-1, tri.neg)
          total_area_km2 += tri.neg
        }
        if (tri.zero > 0) {
          area_by_id.set(0, tri.zero)
          total_area_km2 += tri.zero
        }
        if (tri.pos > 0) {
          area_by_id.set(1, tri.pos)
          total_area_km2 += tri.pos
        }
      } else if (!is_land_surface && country_stats.categoryAreaKm2) {
        let cat_entries = Object.entries(country_stats.categoryAreaKm2)
        for (let i = 0; i < cat_entries.length; i++) {
          let cid = Number(cat_entries[i][0])
          let km2 = cat_entries[i][1]
          if (Number.isFinite(km2) && km2 > 0) {
            area_by_id.set(cid, km2)
            total_area_km2 += km2
          }
        }
      }

      if (total_area_km2 <= 0)
        return result

      area_by_id.forEach((arg0_km2, arg1_id) => {
        let entry = cat_map.get(arg1_id)
        let pct = (arg0_km2/total_area_km2)*100
        let color_arr = entry?.rgb || [140, 140, 140]
        result.push({
          color: `rgb(${color_arr[0]}, ${color_arr[1]}, ${color_arr[2]})`,
          id: arg1_id,
          km2: arg0_km2,
          name: entry?.name || `Class ${arg1_id}`,
          pct,
        })
      })

      result.sort((arg0_a, arg1_b) => arg1_b.pct - arg0_a.pct)
      return result
    }

    let weights_by_id = new Map<number, number>()
    let total_weight = 0
    let w = raster.width
    let h = raster.height
    let row_cos = new Float64Array(h)

    for (let y = 0; y < h; y++) {
      let lat_rad = ((90 - ((y + 0.5)/h)*180)*Math.PI)/180
      row_cos[y] = Math.max(0, Math.cos(lat_rad))
    }

    let step = (w*h > 2500000) ? 2 : 1
    for (let y = 0; y < h; y += step) {
      let weight = row_cos[y]
      for (let x = 0; x < w; x += step) {
        let raw = readRasterPixelDirect(raster, x, y)
        if (!Number.isFinite(raw))
          continue
        let cid: number
        if (is_land_surface) {
          if (raw > 0) {
            cid = 1
          } else if (raw < 0) {
            cid = -1
          } else {
            cid = 0
          }
        } else {
          cid = Math.round(raw)
        }
        if (!is_land_surface && cid === 0)
          continue
        weights_by_id.set(cid, (weights_by_id.get(cid) || 0) + weight)
        total_weight += weight
      }
    }

    if (total_weight <= 0)
      return result

    weights_by_id.forEach((arg0_w, arg1_id) => {
      let entry = cat_map.get(arg1_id)
      let pct = (arg0_w/total_weight)*100
      let color_arr = entry?.rgb || [140, 140, 140]
      result.push({
        color: `rgb(${color_arr[0]}, ${color_arr[1]}, ${color_arr[2]})`,
        id: arg1_id,
        km2: (arg0_w/total_weight)*EARTH_AREA_KM2,
        name: entry?.name || `Class ${arg1_id}`,
        pct,
      })
    })

    result.sort((arg0_a, arg1_b) => arg1_b.pct - arg0_a.pct)
    return result
  }, [raster, categories, country_stats, is_land_surface])
  let sorted_rows = useMemo(
    () => sortCategoryShareRows(rows, sort_state, locale),
    [rows, sort_state, locale]
  )

  //Guard clauses
  if (!raster) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-muted-foreground text-xs p-4">
        <Icon name="category" className="text-muted-foreground mb-1" />
        <span>{t.analytics.noCategoricalRaster || 'No categorical raster loaded.'}</span>
      </div>
    )
  }

  //Function body
  columns = [
    { align: 'left', key: 'name', label: t.analytics.name || 'Name' },
    { align: 'right', key: 'km2', label: t.analytics.area || 'Area' },
    { align: 'right', key: 'pct', label: t.analytics.share || 'Share' },
  ]

  handleToggleSort = function (arg0_key: CategorySortKey) {
    set_sort_state((arg0_prev) => getNextCategorySortState(arg0_prev, arg0_key))
  }

  //Return statement
  return (
    <div className="h-full w-full p-[var(--padding)] flex flex-col gap-2.5 overflow-hidden min-h-0 font-sans">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground border-b border-border/60 pb-1.5 shrink-0">
        <span className="font-bold text-foreground truncate">
          {props.legendTitle || t.analytics.categoryShare || 'Category Share'}
          {country_stats?.name ? ` (${country_stats.name})` : ''}
        </span>
        <div className="flex items-center gap-2 shrink-0">
          {has_filter && on_toggle_isolate && (
            <button
              type="button"
              data-ui-micro="true"
              onClick={() => on_toggle_isolate(null)}
              className="inline-flex items-center justify-center h-[18px] px-1.5 text-[11px] leading-none bg-primary/20 text-primary border border-primary/50 hover:bg-primary/30 cursor-pointer font-medium transition-colors"
              title={t.hollinger?.showAllClasses || 'Show All'}
            >
              {t.hollinger?.showAllClasses || 'Show All'}
            </button>
          )}
          <span className="inline-flex items-center h-[18px] leading-none font-mono font-normal text-[11px] shrink-0">{formatted_year}</span>
        </div>
      </div>

      {/* Area-weighted stacked composition bar */}
      {rows.length > 0 && (
        <div className="w-full h-4 flex overflow-hidden border border-border bg-muted/40 shrink-0">
          {rows.map((arg0_r) => {
            let is_excluded = excluded_set.has(arg0_r.id)
            let is_dimmed = is_excluded || (has_isolation && !isolated_set.has(arg0_r.id))
            let seg_opacity = 1
            if (is_excluded)
              seg_opacity = 0.15
            else if (is_dimmed)
              seg_opacity = 0.25
            return (
              <div
                key={arg0_r.id}
                title={`${arg0_r.name}: ${arg0_r.pct.toFixed(1).replace('.', ',')}%`}
                onClick={() => on_toggle_isolate && on_toggle_isolate(arg0_r.id, 'cycle')}
                onContextMenu={(arg0_e) => {
                  arg0_e.preventDefault()
                  if (on_toggle_isolate)
                    on_toggle_isolate(arg0_r.id, 'exclude')
                }}
                style={{
                  backgroundColor: arg0_r.color,
                  opacity: seg_opacity,
                  width: `${Math.max(0.4, arg0_r.pct)}%`,
                }}
                className="h-full cursor-pointer transition-opacity"
              />
            )
          })}
        </div>
      )}

      {/* Sortable category table */}
      <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar border border-border/50">
        <table
          data-category-share-table="true"
          className="w-full text-left border-collapse text-xs leading-tight"
        >
          <thead className="sticky top-0 z-10 bg-card border-b border-border text-muted-foreground whitespace-nowrap">
            <tr>
              {columns.map((arg0_col) => {
                let is_active = sort_state.key === arg0_col.key
                let is_right = arg0_col.align === 'right'
                let aria_sort: 'ascending' | 'descending' | 'none' = 'none'
                let sort_icon = ''

                if (is_active) {
                  aria_sort = (sort_state.dir === 'asc') ? 'ascending' : 'descending'
                  sort_icon = (sort_state.dir === 'asc') ? 'arrow_upward' : 'arrow_downward'
                }

                let arrow_slot = (
                  <span aria-hidden="true" className="inline-flex items-center justify-center w-3 h-3 shrink-0">
                    {sort_icon && <Icon name={sort_icon} size={12} />}
                  </span>
                )

                return (
                  <th
                    key={arg0_col.key}
                    aria-sort={aria_sort}
                    scope="col"
                    className={`p-0 ${is_right ? 'text-right whitespace-nowrap' : 'text-left w-full border-l-2 border-l-transparent'}`}
                  >
                    <button
                      type="button"
                      data-sort-key={arg0_col.key}
                      onClick={() => handleToggleSort(arg0_col.key)}
                      className={`w-full min-h-[var(--ui-control-height-sm)] flex items-center gap-1 py-1 px-2 uppercase tracking-wider font-bold cursor-pointer transition-colors ${is_right ? 'justify-end' : 'justify-start'} ${is_active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                    >
                      {is_right && arrow_slot}
                      <span className="leading-none">{arg0_col.label}</span>
                      {!is_right && arrow_slot}
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/35">
            {sorted_rows.length === 0 && country_stats && (
              <tr>
                <td colSpan={3} className="p-4 text-center text-xs text-muted-foreground">
                  {t.analytics.noCategoryDataInArea || 'No categorical data in selected area.'}
                </td>
              </tr>
            )}
            {sorted_rows.map((arg0_row) => {
              let is_excluded = excluded_set.has(arg0_row.id)
              let is_isolated = !is_excluded && isolated_set.has(arg0_row.id)
              let is_dimmed = has_isolation && !is_isolated && !is_excluded
              let first_cell_border = 'border-l-transparent'
              let row_cls = 'even:bg-muted/10 hover:bg-muted/35'

              if (is_isolated) {
                first_cell_border = 'border-l-toggled'
                row_cls = 'bg-toggled/20 hover:bg-toggled/25'
              } else if (is_excluded) {
                first_cell_border = 'border-l-primary'
                row_cls = 'bg-primary/20 hover:bg-primary/25'
              }

              return (
                <tr
                  key={arg0_row.id}
                  tabIndex={on_toggle_isolate ? 0 : undefined}
                  data-category-id={arg0_row.id}
                  onClick={() => on_toggle_isolate && on_toggle_isolate(arg0_row.id, 'cycle')}
                  onContextMenu={(arg0_e) => {
                    arg0_e.preventDefault()
                    if (on_toggle_isolate)
                      on_toggle_isolate(arg0_row.id, 'exclude')
                  }}
                  onKeyDown={(arg0_e) => {
                    if (!on_toggle_isolate)
                      return
                    if (arg0_e.key === 'Enter' || arg0_e.key === ' ') {
                      arg0_e.preventDefault()
                      on_toggle_isolate(arg0_row.id, 'cycle')
                    }
                  }}
                  className={`transition-colors ${on_toggle_isolate ? 'cursor-pointer' : ''} ${row_cls} ${is_dimmed ? 'opacity-50' : ''}`}
                >
                  <td className={`py-1.5 px-2 w-full max-w-0 border-l-2 ${first_cell_border}`}>
                    <div className="flex items-center gap-2 min-w-0" title={arg0_row.name}>
                      <span
                        className="w-3 h-3 shrink-0 border border-border"
                        style={{ backgroundColor: arg0_row.color }}
                      />
                      <span className="text-xs text-foreground truncate">{arg0_row.name}</span>
                    </div>
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono text-[11px] text-muted-foreground whitespace-nowrap">
                    {formatKm2(arg0_row.km2)}
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono text-[11px] text-foreground font-bold whitespace-nowrap">
                    {arg0_row.pct.toFixed(2).replace('.', ',')}%
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export default CategoricalShareChart
