import React, { useMemo } from 'react'
import { ColorPalette, StadesterConfig } from '@framework/geopng/types.ts'
import { getPaletteCssGradient } from '@framework/geopng/palettes.ts'
import { RAINBOW_GROWTH_GRADIENT, REGION_DEFINITIONS, resolveRegionChipColours, resolveRegionIndex } from '@framework/stadester/stadester_colours.ts'
import { useLocalisation } from '@localisation'

export interface StadesterLegendCardProps {
  collapseControl?: React.ReactNode
  config: StadesterConfig
  embedded?: boolean
  hoveredCity?: any | null
  isMinimised?: boolean
  isMobile?: boolean
  onToggleMinimised?: () => void
  onToggleRegion?: (arg0_region_key: string | null, arg1_mode?: 'cycle' | 'exclude') => void
  settlementCount?: number
  width?: number | string
}

/**
 * Information card displayed whenever Stadestér Historical Settlements is toggled on.
 * Informs the user of what metric is displaying, active colour scheme, gradient scale stops,
 * and supports multi-region tri-state toggle filtering.
 *
 * @param {StadesterLegendCardProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let StadesterLegendCard: React.FC<StadesterLegendCardProps> = React.memo(function (arg0_props) {
  //Convert from parameters
  let props = (arg0_props) ? arg0_props : ({} as StadesterLegendCardProps)
  let collapse_control = props.collapseControl
  let config = props.config
  let embedded = Boolean(props.embedded)
  let hovered_city = props.hoveredCity
  let is_minimised = Boolean(props.isMinimised)
  let on_toggle_minimised = props.onToggleMinimised
  let on_toggle_region = props.onToggleRegion
  let settlement_count = props.settlementCount
  let width = props.width ?? 336

  //Declare local instance variables
  let colour_mode = config.colorMode || 'growth'
  let format: ReturnType<typeof useLocalisation>['format']
  let gradient_style: string
  let growth_palette = config.growthPalette || 'Rainbow'
  let indicator_pct: number | null = null
  let is_halo = config.halo !== false && !config.filled
  let is_region_mode = colour_mode === 'region' || colour_mode === 'continent'
  let localisation: ReturnType<typeof useLocalisation>
  let metric_title: string
  let population_palette = config.populationPalette || 'Plasma'
  let excluded_regions = Array.isArray(config.excludedRegions) ? config.excludedRegions : []
  let excluded_region_set = useMemo(() => new Set<string>(excluded_regions), [excluded_regions])
  let region_chips: Array<{ colour: string; key: string; name: string }>
  let region_palette = config.regionPalette || 'Default'
  let selected_regions = Array.isArray(config.selectedRegions) ? config.selectedRegions : []
  let selected_region_set = useMemo(() => new Set<string>(selected_regions), [selected_regions])
  let has_include_filter = is_region_mode && selected_regions.length > 0
  let has_region_filter = is_region_mode && (selected_regions.length > 0 || excluded_regions.length > 0)
  let t: ReturnType<typeof useLocalisation>['t']

  //Function body
  localisation = useLocalisation()
  format = localisation.format
  region_chips = resolveRegionChipColours(region_palette)
  t = localisation.t

  if (colour_mode === 'growth') {
    metric_title = t.mapPanels.stadesterLegend.metricGrowth
    gradient_style = (growth_palette === 'Rainbow')
      ? RAINBOW_GROWTH_GRADIENT
      : getPaletteCssGradient(growth_palette as ColorPalette)
  } else if (colour_mode === 'population') {
    metric_title = t.mapPanels.stadesterLegend.metricPopulation
    gradient_style = getPaletteCssGradient(population_palette as ColorPalette)
  } else {
    metric_title = t.mapPanels.stadesterLegend.metricRegion
    gradient_style = ''
  }

  if (hovered_city) {
    let g = (hovered_city.growthRate !== undefined)
      ? hovered_city.growthRate
      : (hovered_city.growth_rate !== undefined)
        ? hovered_city.growth_rate
        : (typeof hovered_city.growth === 'number')
          ? hovered_city.growth
          : undefined

    if (colour_mode === 'growth' && g !== undefined) {
      indicator_pct = Math.max(0, Math.min(100, ((g - (-0.05))/(0.08 - (-0.05)))*100))
    } else if (colour_mode === 'population' && hovered_city.population !== undefined) {
      let p = Math.max(5000, hovered_city.population)
      indicator_pct = Math.max(0, Math.min(100, ((Math.log10(p) - Math.log10(5000))/(Math.log10(10000000) - Math.log10(5000)))*100))
    }
  }

  //Return statement
  return (
    <div
      id="dataview-stadester-legend-card"
      style={embedded ? { width: '100%' } : { width: (typeof width === 'number') ? `${width}px` : width }}
      className={embedded
        ? `relative w-full px-[var(--padding)] ${is_minimised ? 'py-[var(--padding)]' : 'pt-[var(--padding)] pb-2.5'} text-[var(--body-font-size)] text-card-foreground select-none font-sans`
        : `relative rounded-none border border-border bg-card/95 backdrop-blur-md px-[var(--padding)] ${is_minimised ? 'py-[var(--padding)]' : 'pt-[var(--padding)] pb-2.5'} shadow-lg text-[var(--body-font-size)] text-card-foreground select-none font-sans`
      }
    >
      {/* Header: Title, Show All, Rendered Count, and optional single-legend Collapse Chevron */}
      <div
        onClick={is_minimised && on_toggle_minimised ? () => on_toggle_minimised() : undefined}
        className={`flex items-center justify-between gap-2 ${is_minimised ? 'cursor-pointer' : 'pb-1.5 mb-1.5 border-b border-border/50'}`}
      >
        <div className="flex items-center min-w-0">
          <span className="font-bold text-foreground text-xs leading-snug truncate">{t.mapPanels.stadesterLegend.settlements}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!is_minimised && has_region_filter && on_toggle_region && (
            <button
              type="button"
              data-ui-micro="true"
              onClick={(arg0_e) => {
                arg0_e.stopPropagation()
                on_toggle_region(null)
              }}
              className="inline-flex items-center justify-center h-[18px] px-1.5 text-[11px] leading-none bg-primary/20 text-primary border border-primary/50 hover:bg-primary/30 rounded-none cursor-pointer font-medium transition-colors shrink-0"
              title={t.mapPanels.stadesterLegend.showAllRegions || 'Show All'}
            >
              {t.mapPanels.stadesterLegend.showAllRegions || 'Show All'}
            </button>
          )}
          {settlement_count !== undefined && (
            <span className="inline-flex items-center h-[18px] text-foreground text-[11px] leading-none font-mono font-normal shrink-0">
              {format(t.mapPanels.stadesterLegend.settlementsCount, settlement_count.toLocaleString('de-DE'))}
            </span>
          )}
          {collapse_control}
        </div>
      </div>

      {/* Metric Display Information */}
      {!is_minimised && (
        <>
          <div className="flex items-center justify-between gap-2 mb-2 text-[11px] leading-4">
            <div className="flex items-center gap-1.5 min-w-0 shrink-0">
              <span className="text-muted-foreground">{t.mapPanels.stadesterLegend.displaying}</span>
              <span className="text-[10px] text-foreground/90 font-mono">
                {is_halo ? t.mapPanels.stadesterLegend.outline : t.mapPanels.stadesterLegend.fill} &bull; {config.showLabels ? t.mapPanels.stadesterLegend.labelsActive : t.mapPanels.stadesterLegend.noLabels}
              </span>
            </div>
            <span className="font-semibold text-foreground truncate text-right">{metric_title}</span>
          </div>

          {/* Colour Scheme Information & Gradient Bar */}
          <div className="space-y-1">
            {is_region_mode ? (
              <div className="flex flex-wrap gap-1 pt-0.5 text-[11px]">
                {(() => {
                  let hovered_coords: [number, number] | undefined = Array.isArray(hovered_city?.coords) && hovered_city.coords.length >= 2
                    ? [hovered_city.coords[0], hovered_city.coords[1]]
                    : (typeof hovered_city?.lat === 'number' && typeof hovered_city?.lon === 'number' ? [hovered_city.lat, hovered_city.lon] : undefined)
                  let active_region_key = (hovered_city && (hovered_city.region || hovered_coords))
                    ? REGION_DEFINITIONS[resolveRegionIndex(hovered_city.region, hovered_coords)]?.key
                    : null
                  let filter_hint = t.mapPanels.stadesterLegend.filterRegionTriState || t.mapPanels.stadesterLegend.filterRegion || 'Toggle status. Green: Filter for. Red: Filter against'
                  return region_chips.map((arg0_chip) => {
                    let is_excluded = excluded_region_set.has(arg0_chip.key)
                    let is_hovered = Boolean(active_region_key && arg0_chip.key === active_region_key)
                    let is_selected = !is_excluded && selected_region_set.has(arg0_chip.key)
                    let is_dimmed = has_include_filter && !is_selected && !is_excluded
                    let filter_state = is_selected ? 'include' : (is_excluded ? 'exclude' : 'neutral')
                    let chip_state_class = is_selected
                      ? 'border-toggled bg-toggled/20 text-foreground shadow-xs'
                      : is_excluded
                        ? 'border-primary bg-primary/20 text-foreground shadow-xs'
                        : is_hovered
                          ? 'border-foreground/75 bg-muted/60 text-foreground'
                          : 'border-border/60 bg-muted/20 hover:bg-muted/60 text-muted-foreground hover:text-foreground'

                    return (
                      <button
                        key={arg0_chip.key}
                        type="button"
                        aria-label={`${arg0_chip.name}: ${filter_hint}`}
                        aria-pressed={is_selected || is_excluded}
                        data-filter-state={filter_state}
                        onClick={() => {
                          if (on_toggle_region)
                            on_toggle_region(arg0_chip.key, 'cycle')
                        }}
                        onContextMenu={(arg0_e) => {
                          arg0_e.preventDefault()
                          if (on_toggle_region)
                            on_toggle_region(arg0_chip.key, 'exclude')
                        }}
                        title={filter_hint}
                        className={`flex items-center gap-1.5 text-[11px] leading-tight font-medium px-1.5 py-0.5 border rounded-none cursor-pointer transition-colors ${chip_state_class} ${is_dimmed ? 'opacity-50 hover:opacity-90' : ''}`}
                      >
                        <span className="w-2 h-2 rounded-none shrink-0 border border-border" style={{ backgroundColor: arg0_chip.colour }} />
                        <span>{arg0_chip.name}</span>
                      </button>
                    )
                  })
                })()}
              </div>
            ) : (
              <div className="space-y-1">
                <div className="relative">
                  <div
                    className="h-3 w-full border border-border/80 shadow-inner"
                    style={{ background: gradient_style }}
                  />
                  {indicator_pct !== null && (
                    <div
                      data-legend-slider-indicator="true"
                      className="absolute inset-y-0 -translate-x-1/2 pointer-events-none transition-all duration-75 ease-out z-20 border-y border-transparent"
                      style={{ left: `${indicator_pct}%` }}
                    >
                      <div className="relative h-full w-[9px] flex items-center justify-center">
                        <div className="absolute bottom-full left-0 w-[9px] h-[5px] bg-border drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]" />
                        <div className="w-[2.5px] h-full bg-white rounded-none shadow-[0_0_6px_rgba(0,0,0,0.9)] border border-border" />
                        <div className="absolute top-full left-0 w-[9px] h-[5px] bg-border drop-shadow-[0_-1px_2px_rgba(0,0,0,0.9)]" />
                      </div>
                    </div>
                  )}
                </div>
                {colour_mode === 'growth' ? (
                  <div className="flex justify-between items-center text-[9px] text-muted-foreground font-mono">
                    <span>&le; -5%/yr ({t.mapPanels.stadesterLegend.loss})</span>
                    <span className="text-foreground font-bold">0%/yr ({t.mapPanels.stadesterLegend.stable})</span>
                    <span>&ge; +8%/yr ({t.mapPanels.stadesterLegend.surge})</span>
                  </div>
                ) : (
                  <div className="flex justify-between items-center text-[9px] text-muted-foreground font-mono">
                    <span>5.000 ({t.mapPanels.stadesterLegend.small})</span>
                    <span className="text-foreground font-bold">500.000</span>
                    <span>10.000.000+ ({t.mapPanels.stadesterLegend.megacity})</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
})

export default StadesterLegendCard
