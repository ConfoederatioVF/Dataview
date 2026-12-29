import React from 'react'
import { BoundsMode, ColorPalette, ScaleType } from '@framework/geopng/types.ts'
import type { ParsedDataLayer } from '@server/layer_parser'
import { Icon } from '@ui/components/icon'
import { Label } from '@ui/components/label'
import { OnOffToggle } from '@ui/components/on_off_toggle'
import {
  LayerZOrderList,
  type LayerZOrderDisplayEntry,
} from '@ui/rightbar/mapmodes/layer_z_order_list'
import { RasterVisualisationControls } from './raster_visualisation_controls'

export interface ActiveRasterSidebarItem {
  isFocused: boolean
  layerId: string
  legendOpacity: number
  name: string
  opacity: number
}

export interface SidebarVisualisationSectionProps {
  absoluteBreaks: string
  activeLayer?: ParsedDataLayer | null
  activeRasterItems?: ActiveRasterSidebarItem[]
  boundsMode: BoundsMode
  clipMax: boolean
  colorPalette: ColorPalette
  invertPalette: boolean
  isCategorical?: boolean
  isOpen: boolean
  landOpacity?: number
  landSurfaceMode?: 'raster' | 'vector'
  layerZOrderEntries?: LayerZOrderDisplayEntry[]
  legendOpacity?: number
  legendSubtitle?: string
  legendTitle: string
  legendsVisible?: boolean
  logSigma: number
  maxValOverride: string
  minValOverride: string
  nonLandOpacity?: number
  onChangeLandOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeLandSurfaceMode?: (arg0_mode: 'raster' | 'vector') => void
  onChangeLayerOrderOpacity?: (arg0_entry_id: string, arg1_opacity: number) => void
  onChangeNonLandOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeRasterLegendOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeRasterOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onFocusRaster?: (arg0_layer_id: string) => void
  onOpenLayerSettings?: (arg0_entry: LayerZOrderDisplayEntry, arg1_anchor?: { x: number; y: number } | null) => void
  onRemoveLayerOrderEntry?: (arg0_entry_id: string) => void
  onReorderLayerZOrder?: (arg0_next_order: string[]) => void
  onToggle: () => void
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
  setLegendsVisible?: (arg0_visible: boolean) => void
  setLogSigma: (arg0_s: number) => void
  setMaxValOverride: (arg0_v: string) => void
  setMinValOverride: (arg0_v: string) => void
  setOpacity: (arg0_o: number) => void
  setPercentileList: (arg0_p: string) => void
  setScaleType: (arg0_st: ScaleType) => void
  t: any
}


/**
 * Visualisation settings section housing the Show Legends toggle, direct draggable
 * Layer Order (merged with Active Rasters selection and per-mapmode settings popouts),
 * and inline visualisation controls for the focused raster.
 *
 * @param {SidebarVisualisationSectionProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let SidebarVisualisationSection: React.FC<SidebarVisualisationSectionProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let absolute_breaks = props.absoluteBreaks
  let active_layer = props.activeLayer || null
  let active_raster_items = props.activeRasterItems || []
  let bounds_mode = props.boundsMode
  let clip_max = props.clipMax
  let color_palette = props.colorPalette
  let invert_palette = props.invertPalette
  let is_categorical = Boolean(props.isCategorical)
  let is_open = props.isOpen
  let land_opacity = props.landOpacity
  let land_surface_mode = props.landSurfaceMode
  let layer_z_order_entries = props.layerZOrderEntries || []
  let legend_opacity = props.legendOpacity !== undefined ? props.legendOpacity : 1.0
  let legend_subtitle = props.legendSubtitle
  let legend_title = props.legendTitle
  let legends_visible = props.legendsVisible !== undefined ? props.legendsVisible : true
  let log_sigma = props.logSigma
  let max_val_override = props.maxValOverride
  let min_val_override = props.minValOverride
  let non_land_opacity = props.nonLandOpacity
  let on_change_land_opacity = props.onChangeLandOpacity
  let on_change_land_surface_mode = props.onChangeLandSurfaceMode
  let on_change_layer_order_opacity = props.onChangeLayerOrderOpacity
  let on_change_non_land_opacity = props.onChangeNonLandOpacity
  let on_change_raster_legend_opacity = props.onChangeRasterLegendOpacity
  let on_change_raster_opacity = props.onChangeRasterOpacity
  let on_focus_raster = props.onFocusRaster
  let on_open_layer_settings = props.onOpenLayerSettings
  let on_remove_layer_order_entry = props.onRemoveLayerOrderEntry
  let on_reorder_layer_z_order = props.onReorderLayerZOrder
  let on_toggle = props.onToggle
  let opacity = props.opacity !== undefined ? props.opacity : 0.85
  let percentile_list = props.percentileList
  let scale_type = props.scaleType
  let set_absolute_breaks = props.setAbsoluteBreaks
  let set_bounds_mode = props.setBoundsMode
  let set_clip_max = props.setClipMax
  let set_color_palette = props.setColorPalette
  let set_invert_palette = props.setInvertPalette
  let set_legend_opacity = props.setLegendOpacity
  let set_legend_subtitle = props.setLegendSubtitle
  let set_legend_title = props.setLegendTitle
  let set_legends_visible = props.setLegendsVisible
  let set_log_sigma = props.setLogSigma
  let set_max_val_override = props.setMaxValOverride
  let set_min_val_override = props.setMinValOverride
  let set_opacity = props.setOpacity
  let set_percentile_list = props.setPercentileList
  let set_scale_type = props.setScaleType
  let t = props.t

  //Declare local instance variables
  let focused_raster = active_raster_items.find((arg0_item) => arg0_item.isFocused) || null
  let effective_legend_opacity = focused_raster ? focused_raster.legendOpacity : legend_opacity
  let effective_raster_opacity = focused_raster ? focused_raster.opacity : opacity
  let focused_layer_id = focused_raster ? focused_raster.layerId : active_layer?.id

  //Return statement
  return (
    <div className="border border-border bg-card/50">
      <button
        type="button"
        data-visualisation-section-toggle="true"
        onClick={on_toggle}
        className="w-full h-8 px-[var(--padding)] flex items-center justify-between text-[var(--body-font-size)] font-bold text-foreground bg-muted/40 hover:bg-muted/70 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <Icon name="palette" />
          <span>{t.sidebar.folders.visualisation}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Icon name={is_open ? 'expand_less' : 'expand_more'} />
        </div>
      </button>

      {is_open && (
        <div className="p-[var(--padding)] space-y-[var(--padding)] text-[var(--body-font-size)] border-t border-border">
          {/* Show Legends ON/OFF Toggle */}
          {set_legends_visible && (
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-border">
              <Label className="text-[var(--body-font-size)] font-bold text-foreground">
                {t.sidebar.visualisation.showLegends || 'Show Legends'}
              </Label>
              <OnOffToggle
                ariaLabel={t.sidebar.visualisation.showLegends || 'Show Legends'}
                checked={legends_visible}
                dataTestAttr="data-legends-visibility-toggle"
                onToggle={set_legends_visible}
              />
            </div>
          )}

          {/* Direct Draggable Layer Order merged with Active Rasters & Per-Mapmode Popouts */}
          {on_reorder_layer_z_order && (
            <div className="pb-2 border-b border-border" data-active-rasters-stack="true">
              <LayerZOrderList
                entries={layer_z_order_entries}
                onChangeLayerOpacity={on_change_layer_order_opacity}
                onFocusEntry={(arg0_entry_id) => {
                  if (arg0_entry_id.startsWith('raster:') && on_focus_raster)
                    on_focus_raster(arg0_entry_id.slice('raster:'.length))
                }}
                onOpenSettings={on_open_layer_settings}
                onRemoveEntry={on_remove_layer_order_entry}
                onReorder={on_reorder_layer_z_order}
              />
            </div>
          )}

          {/* Active Raster Focus Indicator when multiple rasters are stacked */}
          {focused_raster && active_raster_items.length > 1 && (
            <div className="flex items-center gap-1.5 px-2 py-1 bg-primary/10 border border-primary/40 text-xs">
              <Icon name="grid_on" className="text-primary text-xs shrink-0" />
              <span className="font-bold text-foreground truncate">{focused_raster.name}</span>
            </div>
          )}

          {/* Inline Raster Visualisation Controls for the focused raster */}
          <RasterVisualisationControls
            absoluteBreaks={absolute_breaks}
            boundsMode={bounds_mode}
            clipMax={clip_max}
            colorPalette={color_palette}
            invertPalette={invert_palette}
            isCategorical={is_categorical}
            landOpacity={land_opacity}
            landSurfaceMode={land_surface_mode}
            layer={active_layer}
            legendOpacity={effective_legend_opacity}
            legendSubtitle={legend_subtitle}
            legendTitle={legend_title}
            logSigma={log_sigma}
            maxValOverride={max_val_override}
            minValOverride={min_val_override}
            nonLandOpacity={non_land_opacity}
            onChangeLandOpacity={(focused_layer_id && on_change_land_opacity)
              ? (arg0_val) => on_change_land_opacity(focused_layer_id!, arg0_val)
              : undefined}
            onChangeLandSurfaceMode={on_change_land_surface_mode}
            onChangeNonLandOpacity={(focused_layer_id && on_change_non_land_opacity)
              ? (arg0_val) => on_change_non_land_opacity(focused_layer_id!, arg0_val)
              : undefined}
            opacity={effective_raster_opacity}
            percentileList={percentile_list}
            scaleType={scale_type}
            setAbsoluteBreaks={set_absolute_breaks}
            setBoundsMode={set_bounds_mode}
            setClipMax={set_clip_max}
            setColorPalette={set_color_palette}
            setInvertPalette={set_invert_palette}
            setLegendOpacity={(set_legend_opacity || (focused_raster && on_change_raster_legend_opacity))
              ? (arg0_val) => {
                  if (focused_raster && on_change_raster_legend_opacity)
                    on_change_raster_legend_opacity(focused_raster.layerId, arg0_val)
                  else if (set_legend_opacity)
                    set_legend_opacity(arg0_val)
                }
              : undefined}
            setLegendSubtitle={set_legend_subtitle}
            setLegendTitle={set_legend_title}
            setLogSigma={set_log_sigma}
            setMaxValOverride={set_max_val_override}
            setMinValOverride={set_min_val_override}
            setOpacity={(arg0_val) => {
              if (focused_raster && on_change_raster_opacity)
                on_change_raster_opacity(focused_raster.layerId, arg0_val)
              else
                set_opacity(arg0_val)
            }}
            setPercentileList={set_percentile_list}
            setScaleType={set_scale_type}
            t={t}
          />
        </div>
      )}
    </div>
  )
}
