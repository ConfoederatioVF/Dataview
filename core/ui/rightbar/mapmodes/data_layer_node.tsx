import React from 'react'
import { ParsedDataLayer } from '@server/layer_parser'
import {
  HistoricalBordersConfig,
  StadesterConfig,
  StadesterDatasetId,
  isAtlasOverlaysEnabled,
  isAtlasOverlaysLayerId,
  isBorderDatasetMatch,
  isSubadminBorderDatasetId,
  normaliseBorderDatasetId,
  resolveHistoricalBordersAppearance,
} from '@framework/geopng/types.ts'
import { resolveDefaultStadesterDataset } from '@framework/stadester/stadester_versions.ts'
import { hasConfigurableLandOpacity, hasConfigurableNonLandOpacity } from '@framework/raster/land_mask_client.ts'
import { sortVariableSelectorOptionKeys } from '@framework/raster/legend_utils.ts'
import { resolveEffectiveBorderStrokeColour } from '@common'
import { Icon } from '@ui/components/icon'
import { Slider } from '@ui/components/slider'
import { formatLocalisedString, useLocalisation } from '@localisation'
import { AtlasOverlaysSettings } from './atlas_overlays_settings'
import { HistoricalBordersSettings } from './historical_borders_settings'
import { MapmodeTooltip } from './mapmode_tooltip'
import { RsnaSettings } from './rsna_settings'
import type { RsnaConfig } from '@ui/map/use_rsna_layer'
import { StadesterSettings } from './stadester_settings'

export interface DataLayerNodeProps {
  activeLayerId: string | null
  activeVariableSelectors: Record<string, string | string[]>
  basemap?: string
  depth?: number
  enabledRasterIds?: string[]
  expandedNodes: Record<string, boolean>
  historicalBordersConfig?: HistoricalBordersConfig
  isLayerAccessible: (arg0_layer: ParsedDataLayer) => boolean
  landOpacityByLayer?: Record<string, number>
  landSurfaceMode?: 'raster' | 'vector'
  layer: ParsedDataLayer
  nonLandOpacityByLayer?: Record<string, number>
  onChangeLandOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeLandSurfaceMode?: (arg0_mode: 'raster' | 'vector') => void
  onChangeNonLandOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeRsnaConfig?: React.Dispatch<React.SetStateAction<RsnaConfig>>
  onChangeVariableSelector?: (arg0_key: string, arg1_option: string | string[]) => void
  onSelectLayer?: (arg0_layer_id: string) => void
  onToggleRasterLayer?: (arg0_layer_id: string) => void
  onToggleRsnaBrowser?: () => void
  onToggleSyncMonth?: (arg0_sync: boolean) => void
  rsnaBrowserOpen?: boolean
  rsnaCatalog?: any | null
  rsnaConfig?: RsnaConfig
  rsnaSliceCount?: number
  rsnaSliceUnit?: string
  searchQuery: string
  setHistoricalBordersConfig?: React.Dispatch<React.SetStateAction<HistoricalBordersConfig>>
  setStadesterConfig?: React.Dispatch<React.SetStateAction<StadesterConfig>>
  stadesterCityCount?: number
  stadesterConfig?: StadesterConfig
  syncMonthWithTimeline?: boolean
  toggleNode: (arg0_id: string) => void
}

/**
 * Recursive tree node rendering a single dataset layer, folder, or multi-variable cohort selector.
 *
 * @param {DataLayerNodeProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let DataLayerNode: React.FC<DataLayerNodeProps> = function (arg0_props) {
  //Convert from parameters
  let active_layer_id = arg0_props.activeLayerId
  let active_variable_selectors = arg0_props.activeVariableSelectors
  let basemap = arg0_props.basemap
  let depth = arg0_props.depth || 0
  let enabled_raster_ids = arg0_props.enabledRasterIds || []
  let expanded_nodes = arg0_props.expandedNodes
  let historical_borders_config = arg0_props.historicalBordersConfig
  let is_layer_accessible = arg0_props.isLayerAccessible
  let land_opacity_by_layer = arg0_props.landOpacityByLayer
  let land_surface_mode = arg0_props.landSurfaceMode || 'raster'
  let layer = arg0_props.layer
  let non_land_opacity_by_layer = arg0_props.nonLandOpacityByLayer
  let on_change_land_opacity = arg0_props.onChangeLandOpacity
  let on_change_land_surface_mode = arg0_props.onChangeLandSurfaceMode
  let on_change_non_land_opacity = arg0_props.onChangeNonLandOpacity
  let on_change_rsna_config = arg0_props.onChangeRsnaConfig
  let on_change_variable_selector = arg0_props.onChangeVariableSelector
  let on_select_layer = arg0_props.onSelectLayer
  let on_toggle_raster_layer = arg0_props.onToggleRasterLayer
  let on_toggle_rsna_browser = arg0_props.onToggleRsnaBrowser
  let on_toggle_sync_month = arg0_props.onToggleSyncMonth
  let rsna_browser_open = arg0_props.rsnaBrowserOpen
  let rsna_catalog = arg0_props.rsnaCatalog
  let rsna_config = arg0_props.rsnaConfig
  let rsna_slice_count = arg0_props.rsnaSliceCount
  let rsna_slice_unit = arg0_props.rsnaSliceUnit
  let search_query = arg0_props.searchQuery
  let set_historical_borders_config = arg0_props.setHistoricalBordersConfig
  let set_stadester_config = arg0_props.setStadesterConfig
  let stadester_city_count = arg0_props.stadesterCityCount ?? 0
  let stadester_config = arg0_props.stadesterConfig
  let sync_month_with_timeline = Boolean(arg0_props.syncMonthWithTimeline)
  let toggle_node = arg0_props.toggleNode

  //Declare local instance variables
  let has_landward_opacity_config = hasConfigurableLandOpacity(layer)
  let has_seaborne_opacity_config = hasConfigurableNonLandOpacity(layer)
  let has_sub_layers = Boolean(layer.sub_layers && layer.sub_layers.length > 0)
  let has_variable_selectors = Boolean(layer.variable_selectors && Object.keys(layer.variable_selectors).length > 0)
  let is_accessible = is_layer_accessible(layer)
  let is_atlas_overlays = isAtlasOverlaysLayerId(layer.id) || layer.type === 'vector.atlas_overlays'
  let is_borders = !is_atlas_overlays && (layer.id === 'dejure_borders' || layer.id === 'defacto_borders' || layer.id === 'statistical_borders' || layer.id === 'detailed_borders' || layer.id === 'simplified_borders' || layer.type === 'vector.polygon' || layer.id.includes('borders'))
  let is_stadester = layer.id.includes('stadester')
  let is_vector_overlay = layer.type === 'vector.points' || is_stadester || is_borders || is_atlas_overlays
  let is_toggleable_raster = Boolean(
    !is_vector_overlay &&
    !has_sub_layers &&
    layer.id !== 'default_basemap' &&
    layer.id !== 'basemap_only' &&
    !String(layer.type || '').startsWith('vector.')
  )
  let is_raster_enabled = is_toggleable_raster && enabled_raster_ids.includes(layer.id)
  let is_active = is_toggleable_raster ? is_raster_enabled : (active_layer_id === layer.id)
  let is_border_dataset_match: boolean
  let is_node_expanded = Boolean(search_query.trim()) || (expanded_nodes[layer.id] ?? true)
  let is_overlay_active: boolean
  let is_searching = Boolean(search_query.trim())
  let is_stadester_dataset_match: boolean
  let is_sub_active = Boolean(
    has_sub_layers &&
    layer.sub_layers?.some((arg0_s) => arg0_s.id === active_layer_id || enabled_raster_ids.includes(arg0_s.id))
  )
  let trigger_layer_toggle = function (arg0_target_id: string) {
    if (is_toggleable_raster && on_toggle_raster_layer)
      on_toggle_raster_layer(arg0_target_id)
    else if (on_select_layer)
      on_select_layer(arg0_target_id)
  }
  let { t } = useLocalisation()

  //Function body
  let default_stadester_dataset = resolveDefaultStadesterDataset(layer, stadester_config?.dataset)
  is_border_dataset_match = is_borders
    ? isBorderDatasetMatch(historical_borders_config?.dataset, layer.id)
    : false
  is_stadester_dataset_match = is_stadester
    ? (layer.id === 'stadester' || stadester_config?.dataset === layer.id || (!stadester_config?.dataset && layer.id === default_stadester_dataset))
    : false
  is_overlay_active = is_borders
    ? (Boolean(historical_borders_config?.enabled) && is_border_dataset_match)
    : is_atlas_overlays
      ? isAtlasOverlaysEnabled(historical_borders_config)
      : is_stadester
        ? (Boolean(stadester_config?.enabled) && is_stadester_dataset_match)
        : false

  let show_landward_opacity = Boolean(is_active && has_landward_opacity_config && on_change_land_opacity)
  let landward_opacity_value = has_landward_opacity_config
    ? Math.max(0, Math.min(1, land_opacity_by_layer?.[layer.id] ?? 1))
    : 1
  let show_seaborne_opacity = Boolean(is_active && has_seaborne_opacity_config && on_change_non_land_opacity)
  let seaborne_opacity_value = has_seaborne_opacity_config
    ? Math.max(0, Math.min(1, non_land_opacity_by_layer?.[layer.id] ?? layer.non_land_opacity ?? 1))
    : 1

  let render_landward_opacity_control = function () {
    let label = t.mapmodes.landwardOpacity || 'Landward Opacity'
    return (
      <div className="space-y-1.5" data-landward-opacity-control={layer.id}>
        <div className="flex justify-between items-center gap-2 text-[11px]">
          <span className="text-muted-foreground">{label}</span>
          <span className="text-foreground font-semibold tabular-nums shrink-0">
            {Math.round(landward_opacity_value*100)}%
          </span>
        </div>
        <Slider
          aria-label={label}
          value={[landward_opacity_value]}
          min={0}
          max={1}
          step={0.01}
          onValueChange={([arg0_val]) => on_change_land_opacity!(layer.id, arg0_val)}
          className="cursor-pointer"
        />
      </div>
    )
  }

  let render_seaborne_opacity_control = function () {
    let label = t.mapmodes.seaborneOpacity || 'Seaborne Opacity'
    return (
      <div className="space-y-1.5" data-seaborne-opacity-control={layer.id}>
        <div className="flex justify-between items-center gap-2 text-[11px]">
          <span className="text-muted-foreground">{label}</span>
          <span className="font-mono text-foreground font-semibold tabular-nums shrink-0">
            {Math.round(seaborne_opacity_value*100)}%
          </span>
        </div>
        <Slider
          aria-label={label}
          value={[seaborne_opacity_value]}
          min={0}
          max={1}
          step={0.01}
          onValueChange={([arg0_val]) => on_change_non_land_opacity!(layer.id, arg0_val)}
          className="cursor-pointer"
        />
      </div>
    )
  }

  //Return statement
  return (
    <div key={layer.id} className="space-y-1" style={{ paddingLeft: `${depth * 12}px` }}>
      {is_vector_overlay ? (
        <div className="border border-border/70 bg-card/40 mb-1">
          <MapmodeTooltip name={layer.name} unit={layer.unit}>
            <div
              data-atlas-layer={(is_borders || is_atlas_overlays) ? layer.id : undefined}
              onClick={() => {
                if (is_atlas_overlays) {
                  if (set_historical_borders_config) {
                    set_historical_borders_config((arg0_prev) => ({
                      ...arg0_prev,
                      overlaysEnabled: !isAtlasOverlaysEnabled(arg0_prev),
                    }))
                  } else if (on_select_layer) {
                    on_select_layer(layer.id)
                  }
                } else if (is_borders) {
                  if (set_historical_borders_config) {
                    set_historical_borders_config((arg0_prev) => {
                      let is_currently_active = arg0_prev.enabled && isBorderDatasetMatch(arg0_prev.dataset, layer.id)
                      if (is_currently_active) {
                        return {
                          ...arg0_prev,
                          enabled: false,
                        }
                      }
                      let resolved_appearance = resolveHistoricalBordersAppearance(layer, arg0_prev)
                      let has_prev_stroke = typeof arg0_prev.strokeColor === 'string' && arg0_prev.strokeColor.trim().length > 0
                      let next_stroke = has_prev_stroke
                        ? arg0_prev.strokeColor
                        : resolveEffectiveBorderStrokeColour(
                            basemap,
                            resolved_appearance.strokeColor,
                            arg0_prev.strokeColor,
                            arg0_prev.hasCustomStrokeColor
                          )
                      let next_dataset = (layer.id === 'subadmin_borders' && isSubadminBorderDatasetId(arg0_prev.dataset))
                        ? normaliseBorderDatasetId(arg0_prev.dataset)
                        : normaliseBorderDatasetId(layer.id)
                      return {
                        ...resolved_appearance,
                        ...arg0_prev,
                        dataset: next_dataset,
                        display_options: layer.display_options || arg0_prev.display_options,
                        enabled: true,
                        fillOpacityRange: resolved_appearance.fillOpacityRange ?? arg0_prev.fillOpacityRange,
                        fillOpacityStep: resolved_appearance.fillOpacityStep ?? arg0_prev.fillOpacityStep,
                        strokeColor: next_stroke,
                        strokeWidthRange: resolved_appearance.strokeWidthRange ?? arg0_prev.strokeWidthRange,
                        strokeWidthStep: resolved_appearance.strokeWidthStep ?? arg0_prev.strokeWidthStep,
                      }
                    })
                  } else if (on_select_layer) {
                    on_select_layer(layer.id)
                  }
                } else if (is_stadester && set_stadester_config) {
                  set_stadester_config((arg0_prev) => {
                    let is_currently_active = arg0_prev.enabled && (layer.id === 'stadester' || arg0_prev.dataset === layer.id || (!arg0_prev.dataset && layer.id === default_stadester_dataset))
                    if (is_currently_active) {
                      return {
                        ...arg0_prev,
                        enabled: false,
                      }
                    }
                    return {
                      ...arg0_prev,
                      dataset: (layer.id === 'stadester') ? resolveDefaultStadesterDataset(layer, arg0_prev.dataset) : (layer.id as StadesterDatasetId),
                      display_options: layer.display_options || arg0_prev.display_options,
                      enabled: true,
                    }
                  })
                }
              }}
              className={`flex items-center justify-between gap-2 px-2 py-1.5 text-left cursor-pointer border transition-colors ${is_overlay_active
                  ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                  : 'hover:bg-muted/40 text-foreground border-transparent'
                }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-3.5 h-3.5 ${is_borders ? 'rounded-full' : 'rounded-none'} border flex items-center justify-center shrink-0 transition-colors ${is_overlay_active ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/60'
                    }`}
                >
                  {is_overlay_active && (
                    is_borders ? (
                      <span className="w-1.5 h-1.5 rounded-full bg-primary-foreground" />
                    ) : (
                      <Icon name="check" className="text-[10px]" />
                    )
                  )}
                </span>
                <span className="text-xs truncate">{layer.name}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[10px] text-muted-foreground font-mono">
                  {is_overlay_active ? t.mapmodes.overlayOn : t.mapmodes.overlayOff}
                </span>
                {(is_stadester || is_borders || is_atlas_overlays) && (
                  <Icon
                    name={is_overlay_active ? 'expand_less' : 'expand_more'}
                    className="text-xs text-muted-foreground"
                  />
                )}
              </div>
            </div>
          </MapmodeTooltip>

          {is_atlas_overlays && is_overlay_active && historical_borders_config && set_historical_borders_config && (
            <div className="p-2 border-t border-border/60 bg-card/60 space-y-1 text-xs">
              <AtlasOverlaysSettings
                config={historical_borders_config}
                onChangeConfig={set_historical_borders_config}
              />
            </div>
          )}

          {is_borders && is_overlay_active && historical_borders_config && set_historical_borders_config && (
            <div className="p-2 border-t border-border/60 bg-card/60 space-y-1 text-xs">
              <HistoricalBordersSettings
                basemap={basemap}
                config={historical_borders_config}
                displayOptions={layer.display_options}
                onChangeConfig={set_historical_borders_config}
              />
            </div>
          )}

          {is_stadester && is_overlay_active && stadester_config && set_stadester_config && (
            <div className="p-2 border-t border-border/60 bg-card/60 space-y-1 text-xs">
              <StadesterSettings
                config={stadester_config}
                layer={layer}
                onChangeConfig={set_stadester_config}
                cityCount={stadester_city_count}
              />
            </div>
          )}
        </div>
      ) : has_sub_layers ? (
        <div>
          <div
            onClick={() => toggle_node(layer.id)}
            className={`flex items-center justify-between px-2 py-1 cursor-pointer border transition-colors ${is_sub_active
                ? 'border-primary/60 bg-primary/10'
                : 'border-border/60 bg-muted/30 hover:bg-muted/60'
              }`}
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <Icon name={is_node_expanded ? 'folder_open' : 'folder'} className="text-primary text-xs shrink-0" />
              <span className="text-xs font-bold text-foreground truncate">{layer.name}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0 p-0.5">
              {layer.unit && (
                <span className="text-[10px] text-muted-foreground font-mono truncate max-w-[110px] shrink ml-1">
                  {layer.unit}
                </span>
              )}
              <Icon
                name={is_node_expanded ? 'expand_less' : 'expand_more'}
                className="text-xs text-muted-foreground shrink-0"
              />
            </div>
          </div>

          {is_node_expanded && (
            <div className="mt-1 space-y-1 border-l-2 border-border/40 pl-1.5 ml-2">
              {layer.sub_layers!.map((arg0_sub: any) => (
                <DataLayerNode
                  key={arg0_sub.id}
                  activeLayerId={active_layer_id}
                  activeVariableSelectors={active_variable_selectors}
                  basemap={basemap}
                  depth={0}
                  enabledRasterIds={enabled_raster_ids}
                  expandedNodes={expanded_nodes}
                  historicalBordersConfig={historical_borders_config}
                  isLayerAccessible={is_layer_accessible}
                  landOpacityByLayer={land_opacity_by_layer}
                  landSurfaceMode={land_surface_mode}
                  layer={arg0_sub}
                  nonLandOpacityByLayer={non_land_opacity_by_layer}
                  onChangeLandOpacity={on_change_land_opacity}
                  onChangeLandSurfaceMode={on_change_land_surface_mode}
                  onChangeNonLandOpacity={on_change_non_land_opacity}
                  onChangeVariableSelector={on_change_variable_selector}
                  onSelectLayer={on_select_layer}
                  onToggleRasterLayer={on_toggle_raster_layer}
                  onToggleSyncMonth={on_toggle_sync_month}
                  searchQuery={search_query}
                  setHistoricalBordersConfig={set_historical_borders_config}
                  setStadesterConfig={set_stadester_config}
                  stadesterCityCount={stadester_city_count}
                  stadesterConfig={stadester_config}
                  syncMonthWithTimeline={sync_month_with_timeline}
                  toggleNode={toggle_node}
                />
              ))}
            </div>
          )}
        </div>
      ) : has_variable_selectors ? (
        <div>
          <MapmodeTooltip name={layer.name} unit={layer.unit}>
            <div
              className={`flex items-center justify-between px-2 py-1 cursor-pointer border transition-colors ${is_active
                  ? 'bg-primary/20 border-primary text-primary font-bold shadow-xs'
                  : 'bg-muted/30 hover:bg-muted/60 border-border/60 text-foreground'
                }`}
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={(arg0_e) => {
                    arg0_e.stopPropagation()
                    trigger_layer_toggle(layer.id)
                    if (!is_node_expanded)
                      toggle_node(layer.id)
                  }}
                  className={`w-3.5 h-3.5 ${is_toggleable_raster ? 'rounded-none' : 'rounded-full'} border flex items-center justify-center shrink-0 cursor-pointer transition-colors ${is_active ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/60 hover:border-primary'
                    }`}
                  title={formatLocalisedString(t.mapmodes.selectLayer, layer.name)}
                >
                  {is_active && (
                    is_toggleable_raster ? (
                      <Icon name="check" className="text-[10px]" />
                    ) : (
                      <span className="w-1.5 h-1.5 rounded-full bg-primary-foreground" />
                    )
                  )}
                </button>
                <div
                  onClick={() => {
                    trigger_layer_toggle(layer.id)
                    if (!is_node_expanded)
                      toggle_node(layer.id)
                  }}
                  className="flex items-center gap-1.5 min-w-0 flex-1"
                >
                  <Icon
                    name={is_node_expanded ? 'folder_open' : 'folder'}
                    className="text-primary text-xs shrink-0"
                  />
                  <span className="text-xs font-bold truncate">{layer.name}</span>
                </div>
              </div>
              <div
                onClick={(arg0_e) => {
                  arg0_e.stopPropagation()
                  toggle_node(layer.id)
                }}
                className="flex items-center gap-1 shrink-0 ml-1 cursor-pointer p-0.5"
              >
                {layer.unit && (
                  <span className="text-[10px] text-muted-foreground font-mono truncate max-w-[110px] shrink ml-1">
                    {layer.unit}
                  </span>
                )}
                <span className="text-[9px] px-1 py-0.2 bg-muted text-muted-foreground font-mono">
                  {formatLocalisedString(t.mapmodes.varsCount, Object.keys(layer.variable_selectors!).length)}
                </span>
                <Icon
                  name={is_node_expanded ? 'expand_less' : 'expand_more'}
                  className="text-xs text-muted-foreground shrink-0"
                />
              </div>
            </div>
          </MapmodeTooltip>

          {is_node_expanded && (
            <div className="mt-1 space-y-1.5 border-l-2 border-primary/40 pl-1.5 ml-2">
              {Object.entries(layer.variable_selectors!).map(([arg0_var_key, arg0_sel]) => {
                let is_discrete = arg0_sel.category_type === 'discrete' || arg0_sel.type === 'discrete'
                let ordered_keys = sortVariableSelectorOptionKeys(Object.keys(arg0_sel.options))
                let opts: [string, any][] = ordered_keys.map((arg0_k) => [arg0_k, arg0_sel.options[arg0_k]])
                let raw_val = active_variable_selectors[arg0_var_key]
                let selected_vals: string[] = []
                let var_node_id = `${layer.id}_var_${arg0_var_key}`
                let is_var_open = is_searching || (expanded_nodes[var_node_id] ?? true)

                let valid_keys = opts.map(([k]) => k)
                if (Array.isArray(raw_val)) {
                  selected_vals = raw_val.filter((arg0_v) => valid_keys.includes(arg0_v))
                } else if (typeof raw_val === 'string' && raw_val.length > 0) {
                  if (valid_keys.includes(raw_val))
                    selected_vals = [raw_val]
                }
                if (selected_vals.length === 0 && opts[0]?.[0]) {
                  selected_vals = [opts[0][0]]
                }

                return (
                  <div key={arg0_var_key} className="border border-border/70 bg-muted/20">
                    <div
                      onClick={() => toggle_node(var_node_id)}
                      className="flex items-center justify-between px-2 py-1 bg-muted/40 hover:bg-muted/60 cursor-pointer transition-colors"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Icon name="tune" className="text-primary text-[10px] shrink-0" />
                        <span className="text-[11px] font-bold uppercase tracking-wider text-foreground truncate">
                          {arg0_sel.name || arg0_var_key}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {!is_discrete && (
                          <>
                            <button
                              type="button"
                              onClick={(arg0_e) => {
                                arg0_e.stopPropagation()
                                if (!is_active && on_select_layer)
                                  on_select_layer(layer.id)
                                let all_keys = opts.map(([k]) => k)
                                if (on_change_variable_selector)
                                  on_change_variable_selector(arg0_var_key, all_keys)
                              }}
                              className="text-[9px] text-primary hover:underline font-mono cursor-pointer"
                            >
                              {t.mapmodes.all}
                            </button>
                            <span className="text-[9px] text-muted-foreground/40">•</span>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={(arg0_e) => {
                            arg0_e.stopPropagation()
                            if (!is_active && on_select_layer)
                              on_select_layer(layer.id)
                            if (arg0_var_key === 'month' && layer.sync_month_with_timeline && sync_month_with_timeline && on_toggle_sync_month)
                              on_toggle_sync_month(false)
                            if (on_change_variable_selector)
                              on_change_variable_selector(arg0_var_key, opts[0]?.[0] ? [opts[0][0]] : [])
                          }}
                          className="text-[9px] text-muted-foreground hover:underline font-mono cursor-pointer"
                        >
                          {t.mapmodes.reset}
                        </button>
                        <Icon
                          name={is_var_open ? 'expand_less' : 'expand_more'}
                          className="text-xs text-muted-foreground shrink-0 ml-1"
                        />
                      </div>
                    </div>

                    {is_var_open && (
                      <div className="p-1.5 max-h-52 overflow-y-auto space-y-0.5">
                        {opts.map(([arg0_opt_key, arg0_opt_val]) => {
                          let is_opt_selected = selected_vals.includes(arg0_opt_key)
                          return (
                            <div
                              key={arg0_opt_key}
                              onClick={(arg0_e) => {
                                arg0_e.stopPropagation()
                                if (!is_active && on_select_layer)
                                  on_select_layer(layer.id)
                                if (arg0_var_key === 'month' && layer.sync_month_with_timeline && sync_month_with_timeline && on_toggle_sync_month)
                                  on_toggle_sync_month(false)
                                if (on_change_variable_selector) {
                                  if (is_discrete) {
                                    on_change_variable_selector(arg0_var_key, [arg0_opt_key])
                                  } else {
                                    let is_shift = Boolean(arg0_e.shiftKey)
                                    let next: string[]
                                    if (is_shift && selected_vals.length > 0) {
                                      let all_keys = opts.map(([k]) => k)
                                      let last_selected_idx = all_keys.indexOf(selected_vals[selected_vals.length - 1])
                                      let target_idx = all_keys.indexOf(arg0_opt_key)
                                      if (last_selected_idx !== -1 && target_idx !== -1) {
                                        let min_idx = Math.min(last_selected_idx, target_idx)
                                        let max_idx = Math.max(last_selected_idx, target_idx)
                                        let range_keys = all_keys.slice(min_idx, max_idx + 1)
                                        next = Array.from(new Set([...selected_vals, ...range_keys]))
                                      } else {
                                        next = is_opt_selected
                                          ? selected_vals.filter((arg0_k) => arg0_k !== arg0_opt_key)
                                          : [...selected_vals, arg0_opt_key]
                                      }
                                    } else {
                                      next = is_opt_selected
                                        ? selected_vals.filter((arg0_k) => arg0_k !== arg0_opt_key)
                                        : [...selected_vals, arg0_opt_key]
                                    }
                                    if (next.length === 0)
                                      next = [arg0_opt_key]
                                    on_change_variable_selector(arg0_var_key, next)
                                  }
                                }
                              }}
                              className={`flex items-center justify-between px-2 py-0.5 cursor-pointer text-xs transition-colors rounded-none ${is_opt_selected
                                  ? 'bg-primary/20 text-primary font-bold'
                                  : 'hover:bg-muted/40 text-muted-foreground hover:text-foreground'
                                }`}
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`w-3 h-3 ${is_discrete ? 'rounded-full' : 'rounded-none'} border flex items-center justify-center shrink-0 transition-colors ${is_opt_selected
                                      ? 'border-primary bg-primary text-primary-foreground'
                                      : 'border-muted-foreground/60'
                                    }`}
                                >
                                  {is_opt_selected && (
                                    is_discrete ? (
                                      <span className="w-1 h-1 rounded-full bg-primary-foreground" />
                                    ) : (
                                      <Icon name="check" className="text-[9px]" />
                                    )
                                  )}
                                </span>
                                <span className="truncate">{arg0_opt_val.name || arg0_opt_key}</span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}

              {layer.sync_month_with_timeline && on_toggle_sync_month && (
                <button
                  type="button"
                  onClick={() => on_toggle_sync_month(!sync_month_with_timeline)}
                  className={`mt-1 w-full flex items-center justify-between px-2 py-1 text-[11px] border cursor-pointer transition-colors ${sync_month_with_timeline
                    ? 'border-primary bg-primary/15 text-primary font-medium'
                    : 'border-border/50 bg-muted/20 text-muted-foreground hover:text-foreground'
                    }`}
                >
                  <span className="flex items-center gap-1.5">
                    <Icon name={sync_month_with_timeline ? 'check_box' : 'check_box_outline_blank'} className="text-xs" />
                    <span>{t.hollinger?.syncMonthWithTimeline || 'Sync month with timeline'}</span>
                  </span>
                </button>
              )}

              {(show_landward_opacity || show_seaborne_opacity) && (
                <div className="p-2 border border-border/70 bg-card/60 space-y-2.5">
                  {show_landward_opacity && render_landward_opacity_control()}
                  {show_seaborne_opacity && render_seaborne_opacity_control()}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (() => {
        let show_vector_toggle = Boolean(is_active && layer.render_modes?.includes('vector') && on_change_land_surface_mode)
        let show_rsna_settings = Boolean(is_active && layer.type === 'vector.rsna' && rsna_config && on_change_rsna_config)
        let has_active_inset = show_vector_toggle || show_rsna_settings || show_landward_opacity || show_seaborne_opacity
        let display_unit = (is_active && layer.type === 'vector.rsna' && rsna_slice_unit) ? rsna_slice_unit : layer.unit

        return (
          <div className={has_active_inset ? 'border border-border/70 bg-card/40' : ''}>
            <MapmodeTooltip name={layer.name} unit={display_unit}>
              <button
                type="button"
                disabled={!is_accessible}
                data-raster-layer-toggle={layer.id}
                onClick={() => trigger_layer_toggle(layer.id)}
                className={`w-full flex items-center justify-between px-2 py-1 text-left cursor-pointer border transition-colors ${is_active
                    ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                    : 'hover:bg-muted/40 text-foreground border-transparent'
                  } ${!is_accessible ? 'opacity-40 cursor-not-allowed' : ''}`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-3.5 h-3.5 ${is_toggleable_raster ? 'rounded-none' : 'rounded-full'} border flex items-center justify-center shrink-0 transition-colors ${is_active ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/60'
                      }`}
                  >
                    {is_active && (
                      is_toggleable_raster ? (
                        <Icon name="check" className="text-[10px]" />
                      ) : (
                        <span className="w-1 h-1 rounded-full bg-primary-foreground" />
                      )
                    )}
                  </span>
                  <span className="text-xs truncate">{layer.name}</span>
                </div>
                {display_unit && (
                  <span className="text-[10px] text-muted-foreground font-mono truncate max-w-[110px] shrink ml-1">
                    {display_unit}
                  </span>
                )}
              </button>
            </MapmodeTooltip>

            {show_vector_toggle && (
              <div className="p-1.5 border-t border-border/60 bg-card/60">
                <div className="grid grid-cols-2 border border-border/60 bg-background/60 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => on_change_land_surface_mode!('raster')}
                    className={`px-2 py-0.5 font-medium cursor-pointer transition-colors ${land_surface_mode === 'raster'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                      }`}
                  >
                    {t.hollinger?.raster || 'Raster'}
                  </button>
                  <button
                    type="button"
                    onClick={() => on_change_land_surface_mode!('vector')}
                    className={`px-2 py-0.5 font-medium cursor-pointer transition-colors ${land_surface_mode === 'vector'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                      }`}
                  >
                    {t.hollinger?.vector || 'Vector'}
                  </button>
                </div>
              </div>
            )}

            {(show_landward_opacity || show_seaborne_opacity) && (
              <div className="p-2 border-t border-border/60 bg-card/60 space-y-2.5">
                {show_landward_opacity && render_landward_opacity_control()}
                {show_seaborne_opacity && render_seaborne_opacity_control()}
              </div>
            )}

            {show_rsna_settings && (
              <div className="p-2 border-t border-border/60 bg-card/60">
                <RsnaSettings
                  catalog={rsna_catalog}
                  config={rsna_config!}
                  isBrowserOpen={rsna_browser_open}
                  onChangeConfig={on_change_rsna_config!}
                  onToggleBrowser={on_toggle_rsna_browser}
                  sliceCount={rsna_slice_count}
                  sliceUnit={rsna_slice_unit}
                />
              </div>
            )}
          </div>
        )
      })()}
    </div>
  )
}

export let data_layer_node = DataLayerNode
