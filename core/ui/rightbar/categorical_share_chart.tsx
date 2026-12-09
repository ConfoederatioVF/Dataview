import React, { useMemo } from 'react'
import { DecodedRaster } from '@framework/geopng/types'
import { CountryStats } from '@framework/geopng/polygon_binning'
import { CategoricalLegendEntry } from '@server/layer_parser'
import { Icon } from '@ui/components/icon'

export interface CategoricalShareChartProps {
  activeLayerCategories?: CategoricalLegendEntry[]
  countryStats?: CountryStats | null
  currentYear?: number
  isLandSurface?: boolean
  isolatedCategoryId?: number | null
  legendTitle?: string
  onToggleIsolateCategory?: (arg0_id: number | null) => void
  raster: DecodedRaster | null
}

let EARTH_AREA_KM2 = 510072000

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
    return `${(val / 1e6).toFixed(2).replace('.', ',')}M km²`
  if (val >= 1e3)
    return `${(val / 1e3).toFixed(1).replace('.', ',')}k km²`
  //Return statement
  return `${Math.round(val)} km²`
}

/**
 * Renders an area-weighted categorical distribution chart for categorical and tri-phase layers.
 *
 * @param {CategoricalShareChartProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let CategoricalShareChart: React.FC<CategoricalShareChartProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let categories = props.activeLayerCategories || []
  let country_stats = props.countryStats
  let is_land_surface = Boolean(props.isLandSurface)
  let isolated_category_id = props.isolatedCategoryId ?? null
  let on_toggle_isolate = props.onToggleIsolateCategory
  let raster = props.raster

  //Declare local instance variables
  let rows = useMemo(() => {
    if (!raster || !raster.data)
      return []

    let cat_map = new Map<number, CategoricalLegendEntry>()
    for (let i = 0; i < categories.length; i++)
      cat_map.set(categories[i].id, categories[i])

    let weights_by_id = new Map<number, number>()
    let total_weight = 0
    let w = raster.width
    let h = raster.height
    let data = raster.data
    let row_cos = new Float64Array(h)

    for (let y = 0; y < h; y++) {
      let lat_rad = ((90 - ((y + 0.5) / h) * 180) * Math.PI) / 180
      row_cos[y] = Math.max(0, Math.cos(lat_rad))
    }

    let step = (w * h > 2500000) ? 2 : 1
    for (let y = 0; y < h; y += step) {
      let weight = row_cos[y]
      let row_offset = y * w
      for (let x = 0; x < w; x += step) {
        let raw = data[row_offset + x]
        if (!Number.isFinite(raw))
          continue
        let cid = (is_land_surface)
          ? Math.max(0, Math.min(2, Math.floor(raw + 0.0001)))
          : Math.round(raw)
        if (!is_land_surface && cid === 0)
          continue
        weights_by_id.set(cid, (weights_by_id.get(cid) || 0) + weight)
        total_weight += weight
      }
    }

    let result: {
      color: string
      id: number
      km2: number
      name: string
      pct: number
    }[] = []
    if (total_weight <= 0)
      return result

    weights_by_id.forEach((arg0_w, arg1_id) => {
      let entry = cat_map.get(arg1_id)
      let pct = (arg0_w / total_weight) * 100
      let color_arr = entry?.rgb || [140, 140, 140]
      result.push({
        color: `rgb(${color_arr[0]}, ${color_arr[1]}, ${color_arr[2]})`,
        id: arg1_id,
        km2: (arg0_w / total_weight) * EARTH_AREA_KM2,
        name: entry?.name || `Class ${arg1_id}`,
        pct,
      })
    })

    result.sort((arg0_a, arg1_b) => arg1_b.pct - arg0_a.pct)
    return result
  }, [raster, categories, is_land_surface])

  //Guard clauses
  if (!raster) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-muted-foreground text-xs p-4">
        <Icon name="category" className="text-white/60 mb-1" />
        <span>No categorical raster loaded.</span>
      </div>
    )
  }

  //Return statement
  return (
    <div className="h-full w-full p-[var(--padding)] flex flex-col gap-3 overflow-y-auto custom-scrollbar font-sans">
      <div className="flex items-center justify-between text-xs text-muted-foreground border-b border-border/60 pb-1.5">
        <span className="font-bold text-foreground">
          {props.legendTitle || 'Category Share'}
          {country_stats?.name ? ` (${country_stats.name})` : ''}
        </span>
        <span className="font-mono text-[11px]">{props.currentYear ?? 1950}</span>
      </div>

      {/* Area-weighted stacked composition bar */}
      {rows.length > 0 && (
        <div className="w-full h-4 flex overflow-hidden border border-border bg-black/30 shrink-0">
          {rows.map((arg0_r) => (
            <div
              key={arg0_r.id}
              title={`${arg0_r.name}: ${arg0_r.pct.toFixed(1).replace('.', ',')}%`}
              onClick={() => on_toggle_isolate && on_toggle_isolate(isolated_category_id === arg0_r.id ? null : arg0_r.id)}
              style={{
                backgroundColor: arg0_r.color,
                opacity: (isolated_category_id !== null && isolated_category_id !== arg0_r.id) ? 0.25 : 1,
                width: `${Math.max(0.4, arg0_r.pct)}%`,
              }}
              className="h-full cursor-pointer transition-opacity"
            />
          ))}
        </div>
      )}

      {/* Ranked category table */}
      <div className="space-y-1.5 overflow-y-auto pr-1">
        {rows.map((arg0_row) => {
          let is_isolated = isolated_category_id === arg0_row.id
          let is_dimmed = isolated_category_id !== null && !is_isolated
          return (
            <button
              key={arg0_row.id}
              type="button"
              onClick={() => on_toggle_isolate && on_toggle_isolate(is_isolated ? null : arg0_row.id)}
              className={`w-full flex items-center justify-between gap-2 px-2 py-1 text-left border transition-all cursor-pointer ${is_isolated
                ? 'border-primary bg-primary/15'
                : 'border-border/40 bg-muted/20 hover:bg-muted/40'
                } ${is_dimmed ? 'opacity-45' : ''}`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-3 h-3 shrink-0 border border-white/25"
                  style={{ backgroundColor: arg0_row.color }}
                />
                <span className="text-xs text-foreground truncate">{arg0_row.name}</span>
              </div>
              <div className="flex items-center gap-3 shrink-0 font-mono text-[11px]">
                <span className="text-muted-foreground">{formatKm2(arg0_row.km2)}</span>
                <span className="text-foreground font-bold w-14 text-right">
                  {arg0_row.pct.toFixed(2).replace('.', ',')}%
                </span>
              </div>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export default CategoricalShareChart
