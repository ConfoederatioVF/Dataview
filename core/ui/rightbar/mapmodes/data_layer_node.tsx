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
import { sortVariableSelectorOptionKeys } from '@framework/raster/legend_utils.ts'
import { resolveEffectiveBorderStrokeColour } from '@common'
import { Icon } from '@ui/components/icon'
import { formatLocalisedString, useLocalisation } from '@localisation'
import type { MapmodeSettingsKey } from './mapmode_settings_popout'
import { MapmodeTooltip } from './mapmode_tooltip'

export interface DataLayerNodeProps {
  activeLayerId: string | null
  activeVariableSelectors: Record<string, string | string[]>
  basemap?: string
  depth?: number
  enabledRasterIds?: string[]
  expandedNodes: Record<string, boolean>
  historicalBordersConfig?: HistoricalBordersConfig
  isLayerAccessible: (arg0_layer: ParsedDataLayer) => boolean
  layer: ParsedDataLayer
  onChangeVariableSelector?: (arg0_key: string, arg1_option: string | string[]) => void
  onOpenMapmodeSettings?: (
    arg0_key: MapmodeSettingsKey,
    arg1_title: string,
    arg2_icon: string,
    arg3_screen?: { x: number; y: number } | null
  ) => void
  onSelectLayer?: (arg0_layer_id: string) => void
  onToggleRasterLayer?: (arg0_layer_id: string) => void
  onToggleSyncMonth?: (arg0_sync: boolean) => void
  openMapmodeSettingsKeys?: Set<string>
  rsnaSliceUnit?: string
  searchQuery: string
  setHistoricalBordersConfig?: React.Dispatch<React.SetStateAction<HistoricalBordersConfig>>
  setStadesterConfig?: React.Dispatch<React.SetStateAction<StadesterConfig>>
  stadesterConfig?: StadesterConfig
  syncMonthWithTimeline?: boolean
  toggleNode: (arg0_id: string) => void
}


/**
 * Recursive tree node rendering a single dataset layer, folder, or multi-variable cohort selector.
 * Individual mapmode appearance settings open in draggable/resizable popout windows (desktop)
 * or browser-like tabs (mobile) via the settings button on active mapmodes.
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
  let layer = arg0_props.layer
  let on_change_variable_selector = arg0_props.onChangeVariableSelector
  let on_open_mapmode_settings = arg0_props.onOpenMapmodeSettings
  let on_select_layer = arg0_props.onSelectLayer
  let on_toggle_raster_layer = arg0_props.onToggleRasterLayer
  let on_toggle_sync_month = arg0_props.onToggleSyncMonth
  let open_mapmode_settings_keys = arg0_props.openMapmodeSettingsKeys
  let rsna_slice_unit = arg0_props.rsnaSliceUnit
  let search_query = arg0_props.searchQuery
  let set_historical_borders_config = arg0_props.setHistoricalBordersConfig
  let set_stadester_config = arg0_props.setStadesterConfig
  let stadester_config = arg0_props.stadesterConfig
  let sync_month_with_timeline = Boolean(arg0_props.syncMonthWithTimeline)
  let toggle_node = arg0_props.toggleNode

  //Declare local instance variables
  let has_sub_layers = Boolean(layer.sub_layers && layer.sub_layers.length > 0)
  let has_variable_selectors = Boolean(layer.variable_selectors && Object.keys(layer.variable_selectors).length > 0)
  let is_accessible = is_layer_accessible(layer)
  let is_atlas_overlays = isAtlasOverlaysLayerId(layer.id) || layer.type === 'vector.atlas_overlays'
  let is_borders = !is_atlas_overlays && (
    layer.id === 'dejure_borders' ||
    layer.id === 'defacto_borders' ||
    layer.id === 'statistical_borders' ||
    layer.id === 'detailed_borders' ||
    layer.id === 'simplified_borders' ||
    layer.type === 'vector.polygon' ||
    layer.id.includes('borders')
  )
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
  let open_settings_label = (t.mapmodes as any)?.openSettings || 'Appearance Settings'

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

  let renderSettingsButton = function (
    arg0_key: MapmodeSettingsKey,
    arg1_title: string,
    arg2_icon: string
  ): React.ReactElement | null {
    if (!on_open_mapmode_settings)
      return null
    let is_open = Boolean(open_mapmode_settings_keys?.has(arg0_key))
    return (
      <button
        type="button"
        data-flat-control={is_open ? undefined : 'true'}
        data-mapmode-settings-btn={arg0_key}
        onClick={(arg0_e) => {
          arg0_e.stopPropagation()
          let rect = arg0_e.currentTarget.getBoundingClientRect()
          on_open_mapmode_settings!(arg0_key, arg1_title, arg2_icon, {
            x: Math.round(rect.left - 364),
            y: Math.round(rect.top),
          })
        }}
        title={open_settings_label}
        aria-label={`${arg1_title} — ${open_settings_label}`}
        aria-pressed={is_open}
        className={`h-5 w-5 inline-flex items-center justify-center rounded-none border shrink-0 cursor-pointer transition-colors ${
          is_open
            ? 'bg-primary text-primary-foreground border-primary'
            : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
        }`}
      >
        <Icon name="settings" size="0.875rem" />
      </button>
    )
  }

  let vector_settings_key: MapmodeSettingsKey | null = is_atlas_overlays
    ? 'atlas_overlays'
    : is_borders
      ? 'historical_borders'
      : is_stadester
        ? 'stadester'
        : null
  let vector_settings_icon = is_atlas_overlays
    ? 'layers'
    : is_borders
      ? 'flag'
      : 'location_city'

  //Return statement
  return (
    <div key={layer.id} className="space-y-1" style={{ paddingLeft: `${depth*12}px` }}>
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
              className={`h-[var(--ui-control-height)] flex items-center justify-between gap-1.5 px-2 text-left cursor-pointer border transition-colors ${is_overlay_active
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
              {is_overlay_active && vector_settings_key && (
                <div className="flex items-center gap-1.5 shrink-0">
                  {renderSettingsButton(
                    vector_settings_key,
                    layer.short_name || layer.name,
                    vector_settings_icon
                  )}
                </div>
              )}
            </div>
          </MapmodeTooltip>
        </div>
      ) : has_sub_layers ? (
        <div>
          <div
            onClick={() => toggle_node(layer.id)}
            className={`h-[var(--ui-control-height)] flex items-center justify-between gap-2 px-2 cursor-pointer border transition-colors ${is_sub_active
                ? 'border-primary/60 bg-primary/10'
                : 'border-border/60 bg-muted/30 hover:bg-muted/60'
              }`}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <Icon
                name={is_node_expanded ? 'folder_open' : 'folder'}
                size="0.9375rem"
                className="text-primary shrink-0"
              />
              <span className="text-xs font-bold text-foreground truncate">{layer.name}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {layer.unit && (
                <span className="text-[10px] font-normal text-muted-foreground truncate max-w-[110px] shrink">
                  {layer.unit}
                </span>
              )}
              <span className="text-[10px] font-normal text-muted-foreground tabular-nums shrink-0">
                {formatLocalisedString(layer.sub_layers!.length === 1 ? t.mapmodes.layerCount : t.mapmodes.layersCount, layer.sub_layers!.length)}
              </span>
              <Icon
                name={is_node_expanded ? 'expand_less' : 'expand_more'}
                size="0.9375rem"
                className="text-muted-foreground shrink-0"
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
                  layer={arg0_sub}
                  onChangeVariableSelector={on_change_variable_selector}
                  onOpenMapmodeSettings={on_open_mapmode_settings}
                  onSelectLayer={on_select_layer}
                  onToggleRasterLayer={on_toggle_raster_layer}
                  onToggleSyncMonth={on_toggle_sync_month}
                  openMapmodeSettingsKeys={open_mapmode_settings_keys}
                  rsnaSliceUnit={rsna_slice_unit}
                  searchQuery={search_query}
                  setHistoricalBordersConfig={set_historical_borders_config}
                  setStadesterConfig={set_stadester_config}
                  stadesterConfig={stadester_config}
                  syncMonthWithTimeline={sync_month_with_timeline}
                  toggleNode={toggle_node}
                />
              ))}
            </div>
          )}
        </div>
      ) : has_variable_selectors ? (() => {
        let var_count = Object.keys(layer.variable_selectors!).length
        return (
        <div>
          <MapmodeTooltip name={layer.name} unit={layer.unit}>
            <div
              className={`h-[var(--ui-control-height)] flex items-center justify-between gap-1.5 px-2 cursor-pointer border transition-colors ${is_active
                  ? 'bg-primary/20 border-primary text-primary font-bold shadow-xs'
                  : 'bg-muted/30 hover:bg-muted/60 border-border/60 text-foreground'
                }`}
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-1 h-full">
                <button
                  type="button"
                  data-ui-micro="true"
                  onClick={(arg0_e) => {
                    arg0_e.stopPropagation()
                    toggle_node(layer.id)
                  }}
                  className="inline-flex items-center justify-center w-4 h-4 shrink-0 cursor-pointer"
                  aria-label={layer.name}
                  aria-expanded={is_node_expanded}
                >
                  <Icon
                    name={is_node_expanded ? 'folder_open' : 'folder'}
                    size="0.9375rem"
                    className="text-primary shrink-0"
                  />
                </button>
                <button
                  type="button"
                  data-ui-micro="true"
                  data-raster-layer-toggle={layer.id}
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
                  className="flex items-center min-w-0 flex-1 h-full"
                >
                  <span className="text-xs font-bold truncate">{layer.name}</span>
                </div>
              </div>
              <div
                onClick={(arg0_e) => {
                  arg0_e.stopPropagation()
                  toggle_node(layer.id)
                }}
                className="flex items-center gap-1.5 shrink-0 cursor-pointer h-full"
              >
                {layer.unit && (
                  <span className="text-[10px] font-normal text-muted-foreground truncate max-w-[90px] shrink">
                    {layer.unit}
                  </span>
                )}
                <span className="text-[10px] font-normal text-muted-foreground tabular-nums shrink-0">
                  {formatLocalisedString(var_count === 1 ? t.mapmodes.layerCount : t.mapmodes.layersCount, var_count)}
                </span>
                {is_active && is_toggleable_raster && renderSettingsButton(
                  `raster:${layer.id}`,
                  layer.short_name || layer.name,
                  'grid_on'
                )}
                <Icon
                  name={is_node_expanded ? 'expand_less' : 'expand_more'}
                  size="0.9375rem"
                  className="text-muted-foreground shrink-0"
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
                              className="text-[10px] text-primary hover:underline cursor-pointer"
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
                          className="text-[10px] text-muted-foreground hover:underline cursor-pointer"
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
            </div>
          )}
        </div>
        )
      })() : (() => {
        let is_rsna_layer = layer.type === 'vector.rsna'
        let display_unit = (is_active && is_rsna_layer && rsna_slice_unit) ? rsna_slice_unit : layer.unit
        let leaf_settings_key: MapmodeSettingsKey | null = is_rsna_layer
          ? 'rsna'
          : is_toggleable_raster
            ? `raster:${layer.id}`
            : null
        let leaf_settings_icon = is_rsna_layer ? 'texture' : 'grid_on'

        return (
          <MapmodeTooltip name={layer.name} unit={display_unit}>
            <div
              className={`w-full h-[var(--ui-control-height)] flex items-center justify-between gap-1.5 px-2 border transition-colors ${is_active
                  ? 'bg-primary/20 text-primary border-primary font-bold shadow-xs'
                  : 'hover:bg-muted/40 text-foreground border-transparent'
                } ${!is_accessible ? 'opacity-40 cursor-not-allowed' : ''}`}
            >
              <button
                type="button"
                disabled={!is_accessible}
                data-raster-layer-toggle={layer.id}
                onClick={() => trigger_layer_toggle(layer.id)}
                className="flex-1 h-full flex items-center gap-2 min-w-0 text-left cursor-pointer disabled:cursor-not-allowed"
              >
                <span
                  className={`w-3.5 h-3.5 ${is_toggleable_raster ? 'rounded-none' : 'rounded-full'} border flex items-center justify-center shrink-0 transition-colors ${is_active ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/60'
                    }`}
                >
                  {is_active && (
                    is_toggleable_raster ? (
                      <Icon name="check" className="text-[10px]" />
                    ) : (
                      <span className="w-1.5 h-1.5 rounded-full bg-primary-foreground" />
                    )
                  )}
                </span>
                <span className="text-xs truncate">{layer.name}</span>
              </button>
              <div className="flex items-center gap-1.5 shrink-0">
                {display_unit && (
                  <span className="text-[10px] font-normal text-muted-foreground truncate max-w-[95px]">
                    {display_unit}
                  </span>
                )}
                {is_active && leaf_settings_key && renderSettingsButton(
                  leaf_settings_key,
                  layer.short_name || layer.name,
                  leaf_settings_icon
                )}
              </div>
            </div>
          </MapmodeTooltip>
        )
      })()}
    </div>
  )
}

export let data_layer_node = DataLayerNode
