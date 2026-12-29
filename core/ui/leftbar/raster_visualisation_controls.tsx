/**
 * Reusable per-raster visualisation settings controls (geometry mode, landward/seaborne
 * opacity, scale transformation, steepness, colourscheme, bounds, legend opacity, raster
 * opacity, and legend title/subtitle). Shared between Visualisation Settings in the sidebar
 * and per-raster popout appearance windows.
 *
 * @module core/ui/leftbar/raster_visualisation_controls
 */

import React from 'react'
import type { BoundsMode, ColorPalette, ScaleType } from '@framework/geopng/types.ts'
import { hasConfigurableLandOpacity, hasConfigurableNonLandOpacity } from '@framework/raster/land_mask_client.ts'
import type { ParsedDataLayer } from '@server/layer_parser'
import { Input } from '@ui/components/input'
import { Label } from '@ui/components/label'
import { NumberInput } from '@ui/components/number_input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui/components/select'
import { Slider } from '@ui/components/slider'
import { D3ColorPaletteSelector } from './d3_color_palette_selector'

export interface RasterVisualisationControlsProps {
  absoluteBreaks: string
  boundsMode: BoundsMode
  clipMax: boolean
  colorPalette: ColorPalette
  invertPalette: boolean
  isCategorical?: boolean
  landOpacity?: number
  landSurfaceMode?: 'raster' | 'vector'
  layer?: ParsedDataLayer | null
  legendOpacity: number
  legendSubtitle?: string
  legendTitle: string
  logSigma: number
  maxValOverride: string
  minValOverride: string
  nonLandOpacity?: number
  onChangeLandOpacity?: (arg0_opacity: number) => void
  onChangeLandSurfaceMode?: (arg0_mode: 'raster' | 'vector') => void
  onChangeNonLandOpacity?: (arg0_opacity: number) => void
  opacity: number
  percentileList: string
  scaleType: ScaleType
  setAbsoluteBreaks: (arg0_p: string) => void
  setBoundsMode: (arg0_b: BoundsMode) => void
  setClipMax: (arg0_clip: boolean) => void
  setColorPalette: (arg0_p: ColorPalette) => void
  setInvertPalette: (arg0_inv: boolean) => void
  setLegendOpacity?: (arg0_o: number) => void
  setLegendSubtitle?: (arg0_s: string) => void
  setLegendTitle: (arg0_t: string) => void
  setLogSigma: (arg0_s: number) => void
  setMaxValOverride: (arg0_v: string) => void
  setMinValOverride: (arg0_v: string) => void
  setOpacity: (arg0_o: number) => void
  setPercentileList: (arg0_p: string) => void
  setScaleType: (arg0_st: ScaleType) => void
  t: any
}


/**
 * Renders visualisation controls for a single raster layer.
 *
 * @param {RasterVisualisationControlsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let RasterVisualisationControls: React.FC<RasterVisualisationControlsProps> = function (
  arg0_props: RasterVisualisationControlsProps
): React.ReactElement {
  //Convert from parameters
  let absolute_breaks = arg0_props.absoluteBreaks
  let bounds_mode = arg0_props.boundsMode
  let clip_max = arg0_props.clipMax
  let color_palette = arg0_props.colorPalette
  let invert_palette = arg0_props.invertPalette
  let is_categorical = Boolean(arg0_props.isCategorical)
  let land_opacity = arg0_props.landOpacity ?? 1.0
  let land_surface_mode = arg0_props.landSurfaceMode || 'raster'
  let layer = arg0_props.layer || null
  let legend_opacity = arg0_props.legendOpacity !== undefined ? arg0_props.legendOpacity : 1.0
  let legend_subtitle = arg0_props.legendSubtitle || ''
  let legend_title = arg0_props.legendTitle
  let log_sigma = arg0_props.logSigma
  let max_val_override = arg0_props.maxValOverride
  let min_val_override = arg0_props.minValOverride
  let non_land_opacity = arg0_props.nonLandOpacity ?? (layer?.non_land_opacity ?? 1.0)
  let on_change_land_opacity = arg0_props.onChangeLandOpacity
  let on_change_land_surface_mode = arg0_props.onChangeLandSurfaceMode
  let on_change_non_land_opacity = arg0_props.onChangeNonLandOpacity
  let opacity = arg0_props.opacity !== undefined ? arg0_props.opacity : 0.85
  let percentile_list = arg0_props.percentileList
  let scale_type = arg0_props.scaleType
  let set_absolute_breaks = arg0_props.setAbsoluteBreaks
  let set_bounds_mode = arg0_props.setBoundsMode
  let set_clip_max = arg0_props.setClipMax
  let set_color_palette = arg0_props.setColorPalette
  let set_invert_palette = arg0_props.setInvertPalette
  let set_legend_opacity = arg0_props.setLegendOpacity
  let set_legend_subtitle = arg0_props.setLegendSubtitle
  let set_legend_title = arg0_props.setLegendTitle
  let set_log_sigma = arg0_props.setLogSigma
  let set_max_val_override = arg0_props.setMaxValOverride
  let set_min_val_override = arg0_props.setMinValOverride
  let set_opacity = arg0_props.setOpacity
  let set_percentile_list = arg0_props.setPercentileList
  let set_scale_type = arg0_props.setScaleType
  let t = arg0_props.t

  //Declare local instance variables
  let show_landward_opacity = Boolean(layer && hasConfigurableLandOpacity(layer) && on_change_land_opacity)
  let show_seaborne_opacity = Boolean(layer && hasConfigurableNonLandOpacity(layer) && on_change_non_land_opacity)
  let show_vector_toggle = Boolean(layer?.render_modes?.includes('vector') && on_change_land_surface_mode)
  let sigma_presets = [
    { label: '0.1', value: 0.1 },
    { label: '1', value: 1 },
    { label: '10', value: 10 },
    { label: '100', value: 100 },
    { label: '1k', value: 1000 },
    { label: '10k', value: 10000 },
    { label: '100k', value: 100000 },
    { label: '1M', value: 1000000 },
  ]

  //Return statement
  return (
    <div className="space-y-[var(--padding)] text-[var(--body-font-size)]">
      {/* Geometry Mode (Raster vs Vector for Land Surface) */}
      {show_vector_toggle && (
        <div className="space-y-1">
          <Label className="text-[var(--body-font-size)] text-muted-foreground font-normal">
            {t.hollinger?.landSurfaceMode || 'Geometry Mode'}
          </Label>
          <div className="grid grid-cols-2 border border-border bg-background/60 p-0.5">
            <button
              type="button"
              onClick={() => on_change_land_surface_mode!('raster')}
              className={`h-[var(--ui-control-height-sm)] px-2 font-medium cursor-pointer transition-colors ${land_surface_mode === 'raster'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground'
                }`}
            >
              {t.hollinger?.raster || 'Raster'}
            </button>
            <button
              type="button"
              onClick={() => on_change_land_surface_mode!('vector')}
              className={`h-[var(--ui-control-height-sm)] px-2 font-medium cursor-pointer transition-colors ${land_surface_mode === 'vector'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground'
                }`}
            >
              {t.hollinger?.vector || 'Vector'}
            </button>
          </div>
        </div>
      )}

      {/* Landward / Seaborne Opacity Controls */}
      {show_landward_opacity && (
        <div className="space-y-1.5" data-landward-opacity-control={layer!.id}>
          <div className="flex justify-between items-center gap-2 text-[var(--body-font-size)]">
            <Label className="text-[var(--body-font-size)] text-muted-foreground font-normal">
              {t.mapmodes.landwardOpacity || 'Landward Opacity'}
            </Label>
            <span className="text-foreground font-bold tabular-nums shrink-0">
              {Math.round(Math.max(0, Math.min(1, land_opacity))*100)}%
            </span>
          </div>
          <Slider
            aria-label={t.mapmodes.landwardOpacity || 'Landward Opacity'}
            value={[Math.max(0, Math.min(1, land_opacity))]}
            min={0}
            max={1}
            step={0.01}
            onValueChange={([arg0_val]) => on_change_land_opacity!(arg0_val)}
            className="cursor-pointer"
          />
        </div>
      )}

      {show_seaborne_opacity && (
        <div className="space-y-1.5" data-seaborne-opacity-control={layer!.id}>
          <div className="flex justify-between items-center gap-2 text-[var(--body-font-size)]">
            <Label className="text-[var(--body-font-size)] text-muted-foreground font-normal">
              {t.mapmodes.seaborneOpacity || 'Seaborne Opacity'}
            </Label>
            <span className="text-foreground font-bold tabular-nums shrink-0">
              {Math.round(Math.max(0, Math.min(1, non_land_opacity))*100)}%
            </span>
          </div>
          <Slider
            aria-label={t.mapmodes.seaborneOpacity || 'Seaborne Opacity'}
            value={[Math.max(0, Math.min(1, non_land_opacity))]}
            min={0}
            max={1}
            step={0.01}
            onValueChange={([arg0_val]) => on_change_non_land_opacity!(arg0_val)}
            className="cursor-pointer"
          />
        </div>
      )}

      {/* Continuous scale, sigma, palette, and manual bounds are hidden for categorical/tri-phase layers */}
      {!is_categorical && (
        <>
          {/* Scale Transformation */}
          <div className="space-y-1">
            <Label className="text-[var(--body-font-size)] text-muted-foreground font-normal">
              {t.sidebar.visualisation.scaleTransformation}
            </Label>
            <Select value={scale_type} onValueChange={(arg0_v) => set_scale_type(arg0_v as ScaleType)}>
              <SelectTrigger className="rounded-none h-7 text-[var(--body-font-size)]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="rounded-none">
                <SelectItem value="pseudo-log" className="rounded-none text-[var(--body-font-size)]">
                  {t.sidebar.visualisation.pseudoLog}
                </SelectItem>
                <SelectItem value="linear" className="rounded-none text-[var(--body-font-size)]">
                  {t.sidebar.visualisation.linear}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Steepness (Sigma) */}
          {scale_type === 'pseudo-log' && (
            <div className="space-y-2 rounded-none border border-border p-[var(--padding)] bg-muted/20">
              <div className="flex justify-between items-center text-[var(--body-font-size)]">
                <Label className="text-muted-foreground text-[var(--body-font-size)] font-normal">
                  {t.sidebar.visualisation.logSigma}
                </Label>
                <NumberInput
                  value={log_sigma}
                  min={0.0001}
                  step={log_sigma >= 100 ? 5 : log_sigma >= 10 ? 1 : log_sigma >= 1 ? 0.1 : 0.01}
                  onChange={(arg0_val: any) => {
                    let parsed = parseFloat(arg0_val)
                    if (!Number.isNaN(parsed) && parsed > 0)
                      set_log_sigma(parsed)
                  }}
                  containerClassName="h-7 w-20 rounded-none text-[var(--body-font-size)]"
                />
              </div>

              <Slider
                value={[log_sigma]}
                min={0.01}
                max={Math.max(1000000, Math.ceil(log_sigma*1.5))}
                step={log_sigma >= 10000 ? 500 : log_sigma >= 100 ? 5 : log_sigma >= 10 ? 1 : log_sigma >= 1 ? 0.1 : 0.01}
                onValueChange={(arg0_vals: number[]) => set_log_sigma(arg0_vals[0])}
              />

              {/* Preset buttons */}
              <div className="flex items-center justify-between gap-1 pt-0.5 flex-wrap">
                {sigma_presets.map((arg0_preset) => (
                  <button
                    key={arg0_preset.label}
                    type="button"
                    onClick={() => set_log_sigma(arg0_preset.value)}
                    className={`h-[var(--ui-control-height-sm)] px-1.5 inline-flex items-center justify-center text-xs leading-none font-medium tabular-nums rounded-none border transition-colors cursor-pointer ${Math.abs(log_sigma - arg0_preset.value) < 0.001
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background hover:bg-muted text-muted-foreground border-border'
                      }`}
                  >
                    {arg0_preset.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Colourscheme */}
          <D3ColorPaletteSelector
            value={color_palette}
            onChange={set_color_palette}
            clipMax={clip_max}
            onClipMaxChange={set_clip_max}
            showClipMax={true}
            invert={invert_palette}
            onInvertChange={set_invert_palette}
            showInvert={true}
          />

          {/* Visual Bounds Mode */}
          <div className="space-y-2">
            <Label className="text-[var(--body-font-size)] font-bold text-foreground">
              {t.sidebar.visualisation.manualRange}
            </Label>
            <Select value={bounds_mode} onValueChange={(arg0_v) => set_bounds_mode(arg0_v as BoundsMode)}>
              <SelectTrigger className="rounded-none h-7 text-[var(--body-font-size)]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="rounded-none">
                <SelectItem value="Manual" className="rounded-none text-[var(--body-font-size)]">
                  {t.sidebar.visualisation.manualMinMax}
                </SelectItem>
                <SelectItem value="Percentile" className="rounded-none text-[var(--body-font-size)]">
                  {t.sidebar.visualisation.percentileBreaks}
                </SelectItem>
                <SelectItem value="Absolute" className="rounded-none text-[var(--body-font-size)]">
                  {t.sidebar.visualisation.absoluteBreaks}
                </SelectItem>
              </SelectContent>
            </Select>

            {bounds_mode === 'Manual' && (
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div className="space-y-1">
                  <span className="text-[var(--body-font-size)] text-muted-foreground">
                    {t.sidebar.visualisation.min}
                  </span>
                  <NumberInput
                    placeholder={t.sidebar.visualisation.auto}
                    value={min_val_override}
                    step="any"
                    onChange={(arg0_val: any) => set_min_val_override(arg0_val)}
                    containerClassName="rounded-none h-7 text-[var(--body-font-size)]"
                  />
                </div>
                <div className="space-y-1">
                  <span className="text-[var(--body-font-size)] text-muted-foreground">
                    {t.sidebar.visualisation.max}
                  </span>
                  <NumberInput
                    placeholder={t.sidebar.visualisation.auto}
                    value={max_val_override}
                    step="any"
                    onChange={(arg0_val: any) => set_max_val_override(arg0_val)}
                    containerClassName="rounded-none h-7 text-[var(--body-font-size)]"
                  />
                </div>
              </div>
            )}

            {bounds_mode === 'Percentile' && (
              <div className="space-y-1 pt-1">
                <span className="text-[var(--body-font-size)] text-muted-foreground">
                  {t.sidebar.visualisation.percentileBreaks}
                </span>
                <Input
                  type="text"
                  value={percentile_list}
                  onChange={(arg0_e) => set_percentile_list(arg0_e.target.value)}
                  className="rounded-none h-7 text-[var(--body-font-size)]"
                />
              </div>
            )}

            {bounds_mode === 'Absolute' && (
              <div className="space-y-1 pt-1">
                <div className="flex justify-between items-center">
                  <span className="text-[var(--body-font-size)] text-muted-foreground">
                    {t.sidebar.visualisation.absoluteBreaks}
                  </span>
                  <button
                    type="button"
                    onClick={() => set_absolute_breaks('0, 10, 50, 100, 500, 1000')}
                    className="text-[var(--body-font-size)] text-primary hover:underline cursor-pointer"
                  >
                    {t.sidebar.visualisation.resetDefaults}
                  </button>
                </div>
                <Input
                  type="text"
                  placeholder="e.g. 0, 10, 50, 100, 500, 1000"
                  value={absolute_breaks}
                  onChange={(arg0_e) => set_absolute_breaks(arg0_e.target.value)}
                  className="rounded-none h-7 text-[var(--body-font-size)]"
                />
                <span className="text-[var(--body-font-size)] text-muted-foreground leading-tight block">
                  {t.sidebar.visualisation.absoluteBreaksDesc}
                </span>
              </div>
            )}
          </div>
        </>
      )}

      {/* Legend Opacity */}
      {set_legend_opacity && (
        <div className="space-y-1.5" data-visualisation-legend-opacity="true">
          <div className="flex justify-between items-center text-[var(--body-font-size)]">
            <Label className="text-[var(--body-font-size)] text-muted-foreground font-normal">
              {t.sidebar.visualisation.legendOpacity || 'Legend Opacity'}
            </Label>
            <span className="text-foreground font-bold tabular-nums text-[var(--body-font-size)]">
              {Math.round(legend_opacity*100)}%
            </span>
          </div>
          <Slider
            aria-label={t.sidebar.visualisation.legendOpacity || 'Legend Opacity'}
            value={[Math.round(legend_opacity*100)]}
            min={0}
            max={100}
            step={1}
            onValueChange={(arg0_vals: number[]) => set_legend_opacity(arg0_vals[0]/100)}
          />
        </div>
      )}

      {/* Raster Opacity */}
      <div className="space-y-1.5" data-visualisation-raster-opacity="true">
        <div className="flex justify-between items-center text-[var(--body-font-size)]">
          <Label className="text-[var(--body-font-size)] text-muted-foreground font-normal">
            {t.sidebar.visualisation.rasterOpacity || 'Raster Opacity'}
          </Label>
          <span className="text-foreground font-bold tabular-nums text-[var(--body-font-size)]">
            {Math.round(opacity*100)}%
          </span>
        </div>
        <Slider
          aria-label={t.sidebar.visualisation.rasterOpacity || 'Raster Opacity'}
          value={[Math.round(opacity*100)]}
          min={0}
          max={100}
          step={1}
          onValueChange={(arg0_vals: number[]) => set_opacity(arg0_vals[0]/100)}
        />
      </div>

      {/* Legend Title */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <Label className="text-[var(--body-font-size)] text-muted-foreground font-normal">
            {t.sidebar.visualisation.legendTitle}
          </Label>
          <span className="text-[10px] text-muted-foreground/70 font-light">
            {t.sidebar.visualisation.supportsEnter}
          </span>
        </div>
        <textarea
          value={legend_title}
          onChange={(arg0_e) => set_legend_title(arg0_e.target.value)}
          rows={2}
          placeholder="e.g. Population Density&#10;(people per km²)"
          className="w-full rounded-none border border-input bg-transparent px-2.5 py-1 text-[var(--body-font-size)] text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring resize-y font-sans leading-tight"
        />
      </div>

      {/* Legend Subtitle */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <Label className="text-[var(--body-font-size)] text-muted-foreground font-normal">
            {t.sidebar.visualisation.legendSubtitle}
          </Label>
          <span className="text-[10px] text-muted-foreground/70 font-light">
            {t.sidebar.visualisation.optional}
          </span>
        </div>
        <textarea
          value={legend_subtitle}
          onChange={(arg0_e) => {
            if (set_legend_subtitle)
              set_legend_subtitle(arg0_e.target.value)
          }}
          rows={1}
          placeholder={t.sidebar.visualisation.subtitlePlaceholder}
          className="w-full rounded-none border border-input bg-transparent px-2.5 py-1 text-[var(--body-font-size)] text-foreground shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring resize-y font-sans leading-tight"
        />
      </div>
    </div>
  )
}

export default RasterVisualisationControls
