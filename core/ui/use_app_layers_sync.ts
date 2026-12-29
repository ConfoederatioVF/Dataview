import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ParsedDataLayer } from '@server/layer_parser.ts'
import {
  isAtlasOverlaysEnabled,
  isAtlasOverlaysLayerId,
  isBorderDatasetMatch,
  isSubadminBorderDatasetId,
  HistoricalBordersConfig,
  normaliseBorderDatasetId,
  resolveHistoricalBordersAppearance,
  resolveStadesterBubbleSizeBounds,
  resolveStadesterLabelGuaranteedTopNBounds,
  StadesterConfig,
} from '@framework/geopng/types.ts'
import { areCssColoursEqual } from '@framework/utils/colour_utils.ts'
import { applyLayerLegend, isCategoricalLegendType, sortVariableSelectorOptionKeys } from '@framework/raster/legend_utils.ts'
import {
  applyServerDataVersions,
  applyServerDataVersionsDetailed,
} from '@framework/stadester/stadester_cache_version.ts'
import { resolveDefaultStadesterDataset } from '@framework/stadester/stadester_versions.ts'
import {
  notifyOverlayGraphUpdate,
  notifyStadesterUpdate,
  notifyStatisticalRegionsUpdate,
  onConfigUpdate,
  onLayersUpdate,
  onServerReconnect,
} from '@framework/config/config_hot_reload'
import { STADESTER_CONFIG, resolveEffectiveBorderStrokeColour } from '@common'
import type { ColorPalette, DataFormat, MapModeItem, ScaleType } from '@framework/geopng/types.ts'
import type { ParsedUrlState } from '@framework/utils/url_state.ts'

/**
 * Shallow-compares two flat config records (treating nested plain objects by JSON equality)
 * so `/api/layers` hydration never replaces state references with identical copies during boot.
 *
 * @param {Record<string, any>} arg0_prev
 * @param {Record<string, any>} arg1_next
 *
 * @returns {boolean}
 */
function areHydratedConfigsEqual (arg0_prev: Record<string, any>, arg1_next: Record<string, any>): boolean {
  //Convert from parameters
  let next_cfg = arg1_next
  let prev_cfg = arg0_prev

  //Guard clauses
  if (prev_cfg === next_cfg)
    return true

  //Declare local instance variables
  let next_keys = Object.keys(next_cfg)
  let prev_keys = Object.keys(prev_cfg)

  //Guard clauses
  if (prev_keys.length !== next_keys.length)
    return false

  //Function body
  for (let i = 0; i < prev_keys.length; i++) {
    let k = prev_keys[i]
    let pv = prev_cfg[k]
    let nv = next_cfg[k]
    if (Object.is(pv, nv))
      continue
    if (pv && nv && typeof pv === 'object' && typeof nv === 'object') {
      try {
        if (JSON.stringify(pv) === JSON.stringify(nv))
          continue
      } catch {}
    }
    return false
  }

  //Return statement
  return true
}


/**
 * Resolves the default variable selectors for a given data layer, preserving valid existing options.
 *
 * @param {ParsedDataLayer | null} arg0_layer
 * @param {Record<string, string | string[]>} [arg1_existing_selectors={}]
 *
 * @returns {Record<string, string[]>}
 */
export function getDefaultSelectorsForLayer (
  arg0_layer: ParsedDataLayer | null,
  arg1_existing_selectors?: Record<string, string | string[]>
): Record<string, string[]> {
  //Convert from parameters
  let existing_selectors = (arg1_existing_selectors) ? arg1_existing_selectors : {}
  let layer = arg0_layer

  //Declare local instance variables
  let all_selector_keys: string[]
  let default_selectors: Record<string, string[]> = {}

  //Guard clauses
  if (!layer || !layer.variable_selectors)
    return default_selectors

  //Function body
  all_selector_keys = Object.keys(layer.variable_selectors)
  for (let i = 0; i < all_selector_keys.length; i++) {
    let local_curr: string | string[]
    let local_def = layer.variable_selectors[all_selector_keys[i]]
    let local_key = all_selector_keys[i]
    let local_valid_options = (local_def && local_def.options) ? sortVariableSelectorOptionKeys(Object.keys(local_def.options)) : []

    local_curr = existing_selectors[local_key]
    if (local_curr) {
      let local_values = Array.isArray(local_curr) ? local_curr : [local_curr]
      let local_valid_values = local_values.filter((arg0_val) => local_valid_options.includes(arg0_val))

      if (local_valid_values.length > 0) {
        default_selectors[local_key] = local_valid_values
        continue
      }
    }

    if (local_valid_options.length > 0)
      default_selectors[local_key] = [local_valid_options[0]]
  }

  //Return statement
  return default_selectors
}


export interface UseAppLayersSyncOptions {
  basemap?: string
  default_categorical_subtitle?: string
  default_data_layers: string[]
  default_stadester_enabled: boolean
  initial_url_state?: ParsedUrlState
  is_mobile: boolean
  is_playing?: boolean
  raster_pipeline_ref?: React.MutableRefObject<any>
  set_color_palette: React.Dispatch<React.SetStateAction<ColorPalette>>
  set_data_format?: React.Dispatch<React.SetStateAction<DataFormat>>
  set_historical_borders_config: React.Dispatch<React.SetStateAction<HistoricalBordersConfig>>
  set_invert_palette: React.Dispatch<React.SetStateAction<boolean>>
  set_legend_subtitle: React.Dispatch<React.SetStateAction<string>>
  set_legend_title: React.Dispatch<React.SetStateAction<string>>
  set_log_sigma: React.Dispatch<React.SetStateAction<number>>
  set_map_modes: React.Dispatch<React.SetStateAction<MapModeItem[]>>
  set_max_val_override: React.Dispatch<React.SetStateAction<string>>
  set_min_val_override: React.Dispatch<React.SetStateAction<string>>
  set_scale_type: React.Dispatch<React.SetStateAction<ScaleType>>
  set_stadester_config: React.Dispatch<React.SetStateAction<StadesterConfig>>
}

/**
 * Hook to manage data layers, HMR hot reloads, variable selectors, and active layer coordination.
 *
 * @param {UseAppLayersSyncOptions} arg0_options
 *
 * @returns {object}
 */
export function useAppLayersSync (arg0_options: UseAppLayersSyncOptions) {
  //Convert from parameters
  let basemap = arg0_options.basemap
  let default_categorical_subtitle = arg0_options.default_categorical_subtitle || 'classes'
  let default_data_layers = arg0_options.default_data_layers
  let default_stadester_enabled = arg0_options.default_stadester_enabled
  let initial_url_state = arg0_options.initial_url_state
  let is_mobile = arg0_options.is_mobile
  let is_playing = Boolean(arg0_options.is_playing)
  let raster_pipeline_ref = arg0_options.raster_pipeline_ref
  let set_color_palette = arg0_options.set_color_palette
  let set_historical_borders_config = arg0_options.set_historical_borders_config
  let set_invert_palette = arg0_options.set_invert_palette
  let set_legend_subtitle = arg0_options.set_legend_subtitle
  let set_legend_title = arg0_options.set_legend_title
  let set_log_sigma = arg0_options.set_log_sigma
  let set_map_modes = arg0_options.set_map_modes
  let set_max_val_override = arg0_options.set_max_val_override
  let set_min_val_override = arg0_options.set_min_val_override
  let set_scale_type = arg0_options.set_scale_type
  let set_stadester_config = arg0_options.set_stadester_config

  //Declare local instance variables
  let preloaded_layers: Record<string, ParsedDataLayer> | null = (
    typeof window !== 'undefined' &&
    (window as any).__DATAVIEW_INITIAL_LAYERS__ &&
    typeof (window as any).__DATAVIEW_INITIAL_LAYERS__ === 'object' &&
    Object.keys((window as any).__DATAVIEW_INITIAL_LAYERS__).length > 0
  )
    ? ((window as any).__DATAVIEW_INITIAL_LAYERS__ as Record<string, ParsedDataLayer>)
    : null

  let [layers, set_layers] = useState<Record<string, ParsedDataLayer>>(() => preloaded_layers || {})
  let [active_layer_id, set_active_layer_id] = useState<string | null>(
    initial_url_state?.activeLayerId || 'default_basemap'
  )
  let [active_variable_selectors, set_active_variable_selectors] = useState<Record<string, string | string[]>>(() => ({
    gender: ['t'],
    profession: ['agriculture'],
    ...(initial_url_state?.activeVariableSelectors || {}),
  }))
  let basemap_ref = useRef<string | undefined>(basemap)
  basemap_ref.current = basemap
  let default_categorical_subtitle_ref = useRef<string>(default_categorical_subtitle)
  default_categorical_subtitle_ref.current = default_categorical_subtitle
  let [is_layers_hydrated, set_is_layers_hydrated] = useState<boolean>(Boolean(preloaded_layers))
  let [is_loading_layers, set_is_loading_layers] = useState<boolean>(false)
  let is_layers_revalidating_ref = useRef<boolean>(false)
  let is_playing_ref = useRef<boolean>(is_playing)
  is_playing_ref.current = is_playing
  let last_applied_legend_key_ref = useRef<string>('')
  let latest_layers_sig_ref = useRef<string>(
    typeof window !== 'undefined' && typeof (window as any).__DATAVIEW_INITIAL_LAYERS_SIG__ === 'string'
      ? (window as any).__DATAVIEW_INITIAL_LAYERS_SIG__
      : ''
  )
  let pending_vis_url_overrides_ref = useRef<{
    key?: string
    overrides: {
      colorPalette?: ColorPalette
      invertPalette?: boolean
      legendSubtitle?: string
      legendTitle?: string
      logSigma?: number
      scaleType?: ScaleType
    }
  } | null>(
    initial_url_state?.visualisation
      ? { overrides: { ...initial_url_state.visualisation } }
      : null
  )
  let prev_default_categorical_subtitle_ref = useRef<string>(default_categorical_subtitle)
  let stadester_defaults_applied_ref = useRef<boolean>(false)

  //Function body
  let active_layer = useMemo<ParsedDataLayer | null>(() => {
    if (!active_layer_id)
      return null
    if (layers[active_layer_id])
      return layers[active_layer_id]
    if (active_layer_id.includes('.')) {
      let parent_id = active_layer_id.split('.')[0]
      let parent = layers[parent_id]
      if (parent && parent.sub_layers) {
        let sub = parent.sub_layers.find((arg0_s) => arg0_s.id === active_layer_id)
        if (sub)
          return sub
      }
    }
    return null
  }, [active_layer_id, layers])

  let available_keyframes = useMemo<number[]>(() => {
    if (!active_layer || !active_layer.available_years)
      return []
    return active_layer.available_years
  }, [active_layer])

  let handle_change_variable_selector = useCallback((arg0_key: string, arg1_option: string | string[]) => {
    let key = arg0_key
    let option = arg1_option

    set_active_variable_selectors((arg0_prev) => ({
      ...arg0_prev,
      [key]: option,
    }))
    set_max_val_override('')
    set_min_val_override('')
    if (raster_pipeline_ref?.current?.setRasterVersion)
      raster_pipeline_ref.current.setRasterVersion((arg0_v: number) => arg0_v + 1)
  }, [set_max_val_override, set_min_val_override, raster_pipeline_ref])

  let handle_select_layer = useCallback((arg0_layer_id: string) => {
    let layer_id = arg0_layer_id

    if (layer_id === 'lfpr')
      layer_id = 'lfpr.lfpr_female'
    if (isAtlasOverlaysLayerId(layer_id)) {
      set_historical_borders_config((arg0_prev) => ({
        ...arg0_prev,
        overlaysEnabled: !isAtlasOverlaysEnabled(arg0_prev),
      }))
      return
    }
    if (
      layer_id === 'dejure_borders' ||
      layer_id === 'defacto_borders' ||
      layer_id === 'statistical_borders' ||
      layer_id === 'simplified_borders' ||
      layer_id === 'detailed_borders' ||
      isSubadminBorderDatasetId(layer_id)
    ) {
      let norm_id = normaliseBorderDatasetId(layer_id)
      let is_sub = isSubadminBorderDatasetId(layer_id)
      let border_layer = is_sub
        ? layers.subadmin_borders
        : (norm_id === 'dejure_borders'
          ? (layers.dejure_borders || layers.simplified_borders || layers.statistical_borders)
          : (layers.defacto_borders || layers.detailed_borders))

      set_historical_borders_config((arg0_prev) => {
        let is_currently_active = arg0_prev.enabled && isBorderDatasetMatch(arg0_prev.dataset, layer_id)
        if (is_currently_active) {
          return {
            ...arg0_prev,
            enabled: false,
          }
        }
        let resolved_appearance: Partial<HistoricalBordersConfig> = border_layer ? resolveHistoricalBordersAppearance(border_layer, arg0_prev) : {}
        let has_prev_stroke = typeof arg0_prev.strokeColor === 'string' && arg0_prev.strokeColor.trim().length > 0
        let next_stroke = has_prev_stroke
          ? arg0_prev.strokeColor
          : resolveEffectiveBorderStrokeColour(
              basemap_ref.current,
              resolved_appearance.strokeColor,
              arg0_prev.strokeColor,
              arg0_prev.hasCustomStrokeColor
            )
        let next_dataset = (layer_id === 'subadmin_borders' && isSubadminBorderDatasetId(arg0_prev.dataset))
          ? normaliseBorderDatasetId(arg0_prev.dataset)
          : norm_id
        return {
          ...resolved_appearance,
          ...arg0_prev,
          dataset: next_dataset,
          display_options: border_layer?.display_options || arg0_prev.display_options,
          enabled: true,
          fillOpacityRange: resolved_appearance.fillOpacityRange ?? arg0_prev.fillOpacityRange,
          fillOpacityStep: resolved_appearance.fillOpacityStep ?? arg0_prev.fillOpacityStep,
          strokeColor: next_stroke,
          strokeWidthRange: resolved_appearance.strokeWidthRange ?? arg0_prev.strokeWidthRange,
          strokeWidthStep: resolved_appearance.strokeWidthStep ?? arg0_prev.strokeWidthStep,
        }
      })
      return
    }

    let target_layer = layers[layer_id]
    if (layer_id.includes('.') && (!target_layer || !target_layer.variable_selectors)) {
      let parent_id = layer_id.split('.')[0]
      let parent = layers[parent_id]
      if (parent && parent.sub_layers) {
        let sub = parent.sub_layers.find((arg0_s) => arg0_s.id === layer_id)
        if (sub)
          target_layer = sub
      }
    }

    let next_selectors = getDefaultSelectorsForLayer(target_layer, active_variable_selectors)

    let commitLayerSelection = (arg0_skip_clear_raster?: boolean) => {
      set_active_layer_id(layer_id)
      set_active_variable_selectors(next_selectors)

      if (target_layer) {
        applyLayerLegend(
          target_layer,
          next_selectors,
          set_color_palette,
          set_invert_palette,
          set_scale_type,
          set_legend_title,
          set_legend_subtitle,
          set_log_sigma,
          undefined,
          default_categorical_subtitle_ref.current
        )
      }

      if (raster_pipeline_ref?.current) {
        if (!arg0_skip_clear_raster && (target_layer?.type === 'vector.basemap' || layer_id === 'default_basemap' || layer_id === 'basemap_only')) {
          raster_pipeline_ref.current.setRasterA(null)
          if (raster_pipeline_ref.current.setRasterB)
            raster_pipeline_ref.current.setRasterB(null)
        }
        if (raster_pipeline_ref.current.clearManualRasters) {
          raster_pipeline_ref.current.clearManualRasters()
        } else {
          raster_pipeline_ref.current.setActiveFileName('')
          raster_pipeline_ref.current.setDiffNameA('')
          raster_pipeline_ref.current.setDiffNameB('')
        }
        raster_pipeline_ref.current.setRasterVersion((arg0_v: number) => arg0_v + 1)
      }

      set_max_val_override('')
      set_min_val_override('')
    }

    if (raster_pipeline_ref?.current?.selectLayerFast) {
      let handled_fast = raster_pipeline_ref.current.selectLayerFast(target_layer || null, next_selectors, () => commitLayerSelection(true))
      if (handled_fast)
        return
    }

    commitLayerSelection(false)
  }, [
    active_variable_selectors,
    layers,
    raster_pipeline_ref,
    set_color_palette,
    set_historical_borders_config,
    set_invert_palette,
    set_legend_subtitle,
    set_legend_title,
    set_log_sigma,
    set_max_val_override,
    set_min_val_override,
    set_scale_type,
  ])

  useEffect(() => {
    let p = raster_pipeline_ref?.current
    if (p && (p.isManualRasterActive || p.activeFileName || p.diffNameA || p.diffNameB))
      return
    if (active_layer) {
      let legend_sync_key = `${active_layer_id || ''}::${JSON.stringify(active_variable_selectors || {})}`
      //Skip re-applying JSON5 defaults when `/api/layers` refreshes the same active_layer_id + selectors
      if (last_applied_legend_key_ref.current === legend_sync_key)
        return
      last_applied_legend_key_ref.current = legend_sync_key

      applyLayerLegend(
        active_layer,
        active_variable_selectors,
        set_color_palette,
        set_invert_palette,
        set_scale_type,
        set_legend_title,
        set_legend_subtitle,
        set_log_sigma,
        undefined,
        default_categorical_subtitle_ref.current
      )

      //Re-apply explicit URL or LocalStorage visualisation overrides once on initial layer hydration or import so layer defaults do not clobber preserved styling
      let pending_entry = pending_vis_url_overrides_ref.current
      if (pending_entry) {
        pending_vis_url_overrides_ref.current = null
        if (!pending_entry.key || pending_entry.key === legend_sync_key) {
          let pending_vis = pending_entry.overrides
          if (pending_vis.colorPalette)
            set_color_palette(pending_vis.colorPalette)
          if (pending_vis.invertPalette !== undefined)
            set_invert_palette(pending_vis.invertPalette)
          if (pending_vis.scaleType)
            set_scale_type(pending_vis.scaleType)
          if (pending_vis.logSigma !== undefined)
            set_log_sigma(pending_vis.logSigma)
          if (pending_vis.legendTitle !== undefined)
            set_legend_title(pending_vis.legendTitle)
          if (pending_vis.legendSubtitle !== undefined)
            set_legend_subtitle(pending_vis.legendSubtitle)
        }
      }
      if (typeof window !== 'undefined')
        (window as any).__legendSyncedLayerId = active_layer_id
    }
  }, [
    active_layer,
    active_layer_id,
    active_variable_selectors,
    raster_pipeline_ref,
    set_color_palette,
    set_invert_palette,
    set_legend_subtitle,
    set_legend_title,
    set_log_sigma,
    set_scale_type,
  ])

  useEffect(() => {
    let prev_default = prev_default_categorical_subtitle_ref.current
    prev_default_categorical_subtitle_ref.current = default_categorical_subtitle
    if (prev_default === default_categorical_subtitle)
      return
    if (!active_layer || !isCategoricalLegendType(active_layer.legend?.type))
      return

    set_legend_subtitle((arg0_curr) => {
      return (arg0_curr === prev_default) ? default_categorical_subtitle : arg0_curr
    })
  }, [active_layer, default_categorical_subtitle, set_legend_subtitle])

  useEffect(() => {
    if (active_layer && active_layer.variable_selectors) {
      let sel_keys = Object.keys(active_layer.variable_selectors)
      set_active_variable_selectors((arg0_prev) => {
        let changed = false
        let updated = { ...arg0_prev }
        for (let i = 0; i < sel_keys.length; i++) {
          let sk = sel_keys[i]
          let curr = updated[sk]
          let is_empty = curr === undefined || curr === null || (Array.isArray(curr) && curr.length === 0) || curr === ''
          let opt_keys = Object.keys(active_layer!.variable_selectors![sk].options)
          let is_valid = false
          if (!is_empty) {
            let curr_arr = Array.isArray(curr) ? curr : [curr]
            is_valid = curr_arr.some((arg0_val) => opt_keys.includes(arg0_val))
          }
          if (is_empty || !is_valid) {
            if (opt_keys.length > 0) {
              updated[sk] = [opt_keys[0]]
              changed = true
            }
          }
        }
        return changed ? updated : arg0_prev
      })
    }
  }, [active_layer])

  useEffect(() => {
    let cancelled = false
    let hydrateFromLayersMap = (arg0_layers_map: Record<string, ParsedDataLayer>) => {
      let layers_map = arg0_layers_map
      set_layers((arg0_prev) => (arg0_prev === layers_map ? arg0_prev : layers_map))
      ;(window as any).__layersLoaded = true
      let layer_keys = Object.keys(layers_map)

      set_historical_borders_config((arg0_prev) => {
        let url_b = initial_url_state?.borders
        let norm_ds = normaliseBorderDatasetId(url_b?.dataset || arg0_prev.dataset, 'defacto_borders')
        let border_layer = isSubadminBorderDatasetId(norm_ds)
          ? layers_map.subadmin_borders
          : (norm_ds === 'dejure_borders'
            ? (layers_map.dejure_borders || layers_map.simplified_borders || layers_map.statistical_borders)
            : (layers_map.defacto_borders || layers_map.detailed_borders))
        let resolved_appearance = border_layer ? resolveHistoricalBordersAppearance(border_layer, arg0_prev) : undefined
        let default_stroke = resolveEffectiveBorderStrokeColour(
          basemap_ref.current,
          resolved_appearance?.strokeColor,
          arg0_prev.strokeColor,
          arg0_prev.hasCustomStrokeColor
        )
        let has_prev_stroke = typeof arg0_prev.strokeColor === 'string' && arg0_prev.strokeColor.trim().length > 0
        let preserved_stroke = has_prev_stroke ? arg0_prev.strokeColor : default_stroke
        let base_next = (!border_layer)
          ? { ...arg0_prev, dataset: norm_ds, strokeColor: preserved_stroke }
          : {
              ...resolved_appearance,
              ...arg0_prev,
              dataset: norm_ds,
              display_options: border_layer.display_options || arg0_prev.display_options,
              fillOpacityRange: resolved_appearance?.fillOpacityRange ?? arg0_prev.fillOpacityRange,
              fillOpacityStep: resolved_appearance?.fillOpacityStep ?? arg0_prev.fillOpacityStep,
              strokeColor: preserved_stroke,
              strokeWidthRange: resolved_appearance?.strokeWidthRange ?? arg0_prev.strokeWidthRange,
              strokeWidthStep: resolved_appearance?.strokeWidthStep ?? arg0_prev.strokeWidthStep,
            }
        if (!url_b)
          return areHydratedConfigsEqual(arg0_prev, base_next) ? arg0_prev : base_next
        let resolved_url_stroke = (url_b.strokeColor !== undefined) ? url_b.strokeColor : base_next.strokeColor
        let merged_b = {
          ...base_next,
          borderStrokesAboveSettlements: (url_b.borderStrokesAboveSettlements !== undefined)
            ? Boolean(url_b.borderStrokesAboveSettlements)
            : base_next.borderStrokesAboveSettlements,
          enabled: (url_b.enabled !== undefined) ? url_b.enabled : base_next.enabled,
          fillOpacity: (url_b.fillOpacity !== undefined) ? url_b.fillOpacity : base_next.fillOpacity,
          hasCustomStrokeColor: Boolean(url_b.hasCustomStrokeColor) ||
            Boolean(url_b.strokeColor !== undefined && !areCssColoursEqual(url_b.strokeColor, default_stroke)) ||
            Boolean(base_next.hasCustomStrokeColor),
          lineStyle: (url_b.lineStyle !== undefined) ? url_b.lineStyle : base_next.lineStyle,
          overlaysEnabled: (url_b.overlaysEnabled !== undefined) ? Boolean(url_b.overlaysEnabled) : base_next.overlaysEnabled,
          prefixedNationalLabels: (url_b.prefixedNationalLabels !== undefined) ? Boolean(url_b.prefixedNationalLabels) : base_next.prefixedNationalLabels,
          showNationalLabels: (url_b.showNationalLabels !== undefined) ? Boolean(url_b.showNationalLabels) : base_next.showNationalLabels,
          showNativeNames: (url_b.showNativeNames !== undefined) ? Boolean(url_b.showNativeNames) : base_next.showNativeNames,
          strokeColor: resolved_url_stroke,
          strokeWidth: (url_b.strokeWidth !== undefined) ? url_b.strokeWidth : base_next.strokeWidth,
          unifiedTiers: (url_b.unifiedTiers !== undefined) ? url_b.unifiedTiers : base_next.unifiedTiers,
        }
        return areHydratedConfigsEqual(arg0_prev, merged_b) ? arg0_prev : merged_b
      })

      let stadester_layer = layers_map.stadester || (Object.values(layers_map) as ParsedDataLayer[]).find((arg0_l) => arg0_l.id.includes('stadester'))
      if (stadester_layer)
        STADESTER_CONFIG.stadester = stadester_layer
      if (stadester_layer && stadester_layer.display_options) {
        let opts = stadester_layer.display_options
        let bubble_bounds = resolveStadesterBubbleSizeBounds(stadester_layer)
        let top_n_bounds = resolveStadesterLabelGuaranteedTopNBounds(stadester_layer)
        let apply_initial_defaults = !stadester_defaults_applied_ref.current
        let url_s = initial_url_state?.stadester
        stadester_defaults_applied_ref.current = true
        set_stadester_config((arg0_prev) => {
          let raw_merged_bs = apply_initial_defaults ? (opts.bubble_size ?? opts.bubbleSize ?? arg0_prev.bubbleSize) : arg0_prev.bubbleSize
          let clamped_merged_bs = (typeof raw_merged_bs === 'number' && Number.isFinite(raw_merged_bs))
            ? Math.min(bubble_bounds.max, Math.max(bubble_bounds.min, raw_merged_bs))
            : raw_merged_bs
          let raw_merged_top_n = apply_initial_defaults
            ? (opts.label_guaranteed_top_n ?? opts.labelGuaranteedTopN ?? arg0_prev.labelGuaranteedTopN ?? top_n_bounds.defaultCount)
            : arg0_prev.labelGuaranteedTopN
          let clamped_merged_top_n = (typeof raw_merged_top_n === 'number' && Number.isFinite(raw_merged_top_n))
            ? Math.min(top_n_bounds.max, Math.max(top_n_bounds.min, Math.round(raw_merged_top_n)))
            : top_n_bounds.defaultCount
          let merged_stad: StadesterConfig = {
            ...arg0_prev,
            bubbleSize: clamped_merged_bs,
            capitalColorMode: apply_initial_defaults ? (opts.capital_color_mode ?? opts.capitalColorMode ?? arg0_prev.capitalColorMode) : arg0_prev.capitalColorMode,
            capitalConstantColor: apply_initial_defaults ? (opts.capital_constant_color ?? opts.capitalConstantColor ?? arg0_prev.capitalConstantColor) : arg0_prev.capitalConstantColor,
            colorMode: apply_initial_defaults ? (opts.color_mode ?? opts.colorMode ?? arg0_prev.colorMode) : arg0_prev.colorMode,
            dataset: apply_initial_defaults ? resolveDefaultStadesterDataset(stadester_layer, url_s?.dataset || arg0_prev.dataset) : arg0_prev.dataset,
            display_options: opts,
            enabled: (url_s?.enabled !== undefined) ? url_s.enabled : (arg0_prev.enabled ?? default_stadester_enabled),
            filled: apply_initial_defaults ? (opts.filled ?? arg0_prev.filled) : arg0_prev.filled,
            growthPalette: apply_initial_defaults ? (opts.growth_palette ?? opts.growthPalette ?? arg0_prev.growthPalette) : arg0_prev.growthPalette,
            halo: apply_initial_defaults ? (opts.halo ?? arg0_prev.halo) : arg0_prev.halo,
            heuristicCulling: apply_initial_defaults
              ? (is_mobile
                ? (opts.mobile_heuristic_culling ?? opts.mobileHeuristicCulling ?? opts.heuristic_culling ?? opts.heuristicCulling ?? true)
                : (opts.heuristic_culling ?? opts.heuristicCulling ?? arg0_prev.heuristicCulling ?? true))
              : arg0_prev.heuristicCulling,
            labelBackgroundColor: apply_initial_defaults ? (opts.label_background_color ?? opts.labelBackgroundColor ?? arg0_prev.labelBackgroundColor ?? '#000000') : arg0_prev.labelBackgroundColor,
            labelCollision: apply_initial_defaults ? (opts.label_collision ?? opts.labelCollision ?? arg0_prev.labelCollision) : arg0_prev.labelCollision,
            labelFontSize: apply_initial_defaults ? (opts.label_font_size ?? opts.labelFontSize ?? arg0_prev.labelFontSize ?? 1.0) : arg0_prev.labelFontSize,
            labelGuaranteedTopN: clamped_merged_top_n,
            labelHalo: apply_initial_defaults ? (opts.label_halo ?? opts.labelHalo ?? arg0_prev.labelHalo ?? false) : arg0_prev.labelHalo,
            labelOpacity: apply_initial_defaults ? (opts.label_opacity ?? opts.labelOpacity ?? arg0_prev.labelOpacity ?? 1.0) : arg0_prev.labelOpacity,
            labelPadding: apply_initial_defaults ? (opts.label_padding ?? opts.labelPadding ?? arg0_prev.labelPadding ?? true) : arg0_prev.labelPadding,
            largeCityContrast: apply_initial_defaults ? (opts.large_city_contrast ?? opts.largeCityContrast ?? arg0_prev.largeCityContrast) : arg0_prev.largeCityContrast,
            maxCities: apply_initial_defaults ? (opts.max_cities ?? opts.maxCities ?? arg0_prev.maxCities) : arg0_prev.maxCities,
            minPop: apply_initial_defaults ? (opts.min_pop ?? opts.minPop ?? arg0_prev.minPop) : arg0_prev.minPop,
            opacity: apply_initial_defaults ? (opts.opacity ?? arg0_prev.opacity) : arg0_prev.opacity,
            populationPalette: apply_initial_defaults ? (opts.population_palette ?? opts.populationPalette ?? arg0_prev.populationPalette) : arg0_prev.populationPalette,
            regionPalette: apply_initial_defaults ? (opts.region_palette ?? opts.regionPalette ?? arg0_prev.regionPalette) : arg0_prev.regionPalette,
            showCapitals: apply_initial_defaults ? (opts.show_capitals ?? opts.showCapitals ?? arg0_prev.showCapitals) : arg0_prev.showCapitals,
            showCapitalUnderlines: apply_initial_defaults ? (opts.show_capital_underlines ?? opts.showCapitalUnderlines ?? arg0_prev.showCapitalUnderlines) : arg0_prev.showCapitalUnderlines,
            showLabels: apply_initial_defaults ? (opts.show_labels ?? opts.showLabels ?? arg0_prev.showLabels) : arg0_prev.showLabels,
          }
          if (!apply_initial_defaults || !url_s)
            return areHydratedConfigsEqual(arg0_prev, merged_stad) ? arg0_prev : merged_stad
          let raw_final_bs = url_s.bubbleSize ?? merged_stad.bubbleSize
          let raw_final_top_n = url_s.labelGuaranteedTopN ?? merged_stad.labelGuaranteedTopN
          let clamped_final_top_n = (typeof raw_final_top_n === 'number' && Number.isFinite(raw_final_top_n))
            ? Math.min(top_n_bounds.max, Math.max(top_n_bounds.min, Math.round(raw_final_top_n)))
            : raw_final_top_n
          let final_stad = {
            ...merged_stad,
            bubbleSize: (typeof raw_final_bs === 'number' && Number.isFinite(raw_final_bs))
              ? Math.min(bubble_bounds.max, Math.max(bubble_bounds.min, raw_final_bs))
              : raw_final_bs,
            capitalColorMode: url_s.capitalColorMode ?? merged_stad.capitalColorMode,
            capitalConstantColor: url_s.capitalConstantColor ?? merged_stad.capitalConstantColor,
            colorMode: url_s.colorMode ?? merged_stad.colorMode,
            dataset: url_s.dataset ? resolveDefaultStadesterDataset(stadester_layer, url_s.dataset) : merged_stad.dataset,
            enabled: url_s.enabled ?? merged_stad.enabled,
            excludedRegions: url_s.excludedRegions ?? merged_stad.excludedRegions,
            filled: url_s.filled ?? merged_stad.filled,
            growthPalette: url_s.growthPalette ?? merged_stad.growthPalette,
            halo: url_s.halo ?? merged_stad.halo,
            heuristicCulling: url_s.heuristicCulling ?? merged_stad.heuristicCulling,
            labelBackgroundColor: url_s.labelBackgroundColor ?? merged_stad.labelBackgroundColor,
            labelCollision: url_s.labelCollision ?? merged_stad.labelCollision,
            labelFontSize: url_s.labelFontSize ?? merged_stad.labelFontSize,
            labelGuaranteedTopN: clamped_final_top_n,
            labelHalo: url_s.labelHalo ?? merged_stad.labelHalo,
            labelOpacity: url_s.labelOpacity ?? merged_stad.labelOpacity,
            labelPadding: url_s.labelPadding ?? merged_stad.labelPadding,
            largeCityContrast: url_s.largeCityContrast ?? merged_stad.largeCityContrast,
            maxCities: url_s.maxCities ?? merged_stad.maxCities,
            minPop: url_s.minPop ?? merged_stad.minPop,
            opacity: url_s.opacity ?? merged_stad.opacity,
            populationPalette: url_s.populationPalette ?? merged_stad.populationPalette,
            regionPalette: url_s.regionPalette ?? merged_stad.regionPalette,
            selectedRegions: url_s.selectedRegions ?? merged_stad.selectedRegions,
            showCapitals: url_s.showCapitals ?? merged_stad.showCapitals,
            showCapitalUnderlines: url_s.showCapitalUnderlines ?? merged_stad.showCapitalUnderlines,
            showLabels: url_s.showLabels ?? merged_stad.showLabels,
          }
          return areHydratedConfigsEqual(arg0_prev, final_stad) ? arg0_prev : final_stad
        })
      }
      if (layer_keys.length > 0) {
        let configured_default_raster = default_data_layers.find((arg0_k) =>
          layer_keys.includes(arg0_k) && !arg0_k.includes('border') && !arg0_k.includes('stadester') && !isAtlasOverlaysLayerId(arg0_k)
        )
        let default_key = configured_default_raster || (layer_keys.includes('GDP_nominal_pc') ? 'GDP_nominal_pc' : layer_keys[0])
        let isLayerValid = (arg0_id: string | null): boolean => {
          if (!arg0_id)
            return false
          if (layers_map[arg0_id])
            return true
          if (arg0_id.includes('.')) {
            let parent = layers_map[arg0_id.split('.')[0]]
            return Boolean(parent?.sub_layers?.some((arg0_s: any) => arg0_s.id === arg0_id))
          }
          return false
        }
        set_active_layer_id((arg0_prev) => (isLayerValid(arg0_prev) ? arg0_prev : default_key))
      }
      set_is_layers_hydrated(true)
    }

    let win_any = typeof window !== 'undefined' ? (window as any) : null
    if (win_any?.__DATAVIEW_DATA_VERSIONS__)
      applyServerDataVersions(win_any.__DATAVIEW_DATA_VERSIONS__)
    if (win_any?.__DATAVIEW_INITIAL_LAYERS__ && Object.keys(win_any.__DATAVIEW_INITIAL_LAYERS__).length > 0) {
      if (typeof win_any.__DATAVIEW_INITIAL_LAYERS_SIG__ === 'string' && win_any.__DATAVIEW_INITIAL_LAYERS_SIG__)
        latest_layers_sig_ref.current = win_any.__DATAVIEW_INITIAL_LAYERS_SIG__
      hydrateFromLayersMap(win_any.__DATAVIEW_INITIAL_LAYERS__)
      return () => {
        cancelled = true
      }
    }

    let fetchLayers = async function () {
      set_is_loading_layers(true)
      try {
        let resolved_layers: Record<string, ParsedDataLayer> | null = null
        if (win_any?.__DATAVIEW_LAYERS_PROMISE__) {
          try {
            let pre_res = await win_any.__DATAVIEW_LAYERS_PROMISE__
            if (pre_res && typeof pre_res === 'object' && Object.keys(pre_res).length > 0)
              resolved_layers = pre_res
          } catch {}
        }
        if (!resolved_layers) {
          let resp = await fetch('/api/layers', { cache: 'no-store' })
          if (resp.ok) {
            let data = await resp.json()
            if (data && data.layers) {
              resolved_layers = data.layers
              if (data.data_versions)
                applyServerDataVersions(data.data_versions)
              if (typeof data.sig === 'string') {
                latest_layers_sig_ref.current = data.sig
                if (win_any)
                  win_any.__DATAVIEW_INITIAL_LAYERS_SIG__ = data.sig
              }
              if (win_any)
                win_any.__DATAVIEW_INITIAL_LAYERS__ = data.layers
            }
          }
        } else {
          if (win_any?.__DATAVIEW_DATA_VERSIONS__)
            applyServerDataVersions(win_any.__DATAVIEW_DATA_VERSIONS__)
          if (win_any && typeof win_any.__DATAVIEW_INITIAL_LAYERS_SIG__ === 'string' && win_any.__DATAVIEW_INITIAL_LAYERS_SIG__)
            latest_layers_sig_ref.current = win_any.__DATAVIEW_INITIAL_LAYERS_SIG__
        }
        if (!cancelled && resolved_layers)
          hydrateFromLayersMap(resolved_layers)
      } catch (arg0_err) {
        console.error('Failed to fetch data layers:', arg0_err)
      } finally {
        if (!cancelled)
          set_is_loading_layers(false)
      }
    }
    fetchLayers()
    return () => {
      cancelled = true
    }
  }, [default_data_layers, default_stadester_enabled, is_mobile, set_historical_borders_config, set_stadester_config])

  let apply_live_layers_update = useCallback((arg0_next_layers: Record<string, ParsedDataLayer>, arg1_sig?: string) => {
    let next_layers = arg0_next_layers
    let next_sig = arg1_sig

    if (!next_layers || typeof next_layers !== 'object')
      return

    if (typeof window !== 'undefined') {
      ;(window as any).__DATAVIEW_INITIAL_LAYERS__ = next_layers
      if (typeof next_sig === 'string' && next_sig)
        (window as any).__DATAVIEW_INITIAL_LAYERS_SIG__ = next_sig
    }
    if (typeof next_sig === 'string' && next_sig)
      latest_layers_sig_ref.current = next_sig

    console.log(`[useAppLayersSync] Live layers update applied: ${Object.keys(next_layers).length} layers.`)
    set_layers(next_layers)

    set_historical_borders_config((arg0_prev) => {
      let norm_ds = normaliseBorderDatasetId(arg0_prev.dataset, 'defacto_borders')
      let border_layer = isSubadminBorderDatasetId(norm_ds)
        ? next_layers.subadmin_borders
        : (norm_ds === 'dejure_borders'
          ? (next_layers.dejure_borders || next_layers.simplified_borders || next_layers.statistical_borders)
          : (next_layers.defacto_borders || next_layers.detailed_borders))
      if (!border_layer)
        return arg0_prev.dataset === norm_ds ? arg0_prev : { ...arg0_prev, dataset: norm_ds }
      let resolved_appearance = resolveHistoricalBordersAppearance(border_layer, arg0_prev)
      //Preserve all active user options (especially strokeColor, strokeWidth, fillOpacity) across HMR and live reloads
      let next_border_cfg = {
        ...arg0_prev,
        dataset: norm_ds,
        display_options: border_layer.display_options || arg0_prev.display_options,
        fillOpacityRange: resolved_appearance.fillOpacityRange ?? arg0_prev.fillOpacityRange,
        fillOpacityStep: resolved_appearance.fillOpacityStep ?? arg0_prev.fillOpacityStep,
        strokeWidthRange: resolved_appearance.strokeWidthRange ?? arg0_prev.strokeWidthRange,
        strokeWidthStep: resolved_appearance.strokeWidthStep ?? arg0_prev.strokeWidthStep,
      }
      return areHydratedConfigsEqual(arg0_prev, next_border_cfg) ? arg0_prev : next_border_cfg
    })

    let stadester_layer = next_layers.stadester || (Object.values(next_layers) as ParsedDataLayer[]).find((arg0_l) => arg0_l.id.includes('stadester'))
    if (stadester_layer)
      STADESTER_CONFIG.stadester = stadester_layer
    if (stadester_layer && stadester_layer.display_options) {
      let opts = stadester_layer.display_options
      let bubble_bounds = resolveStadesterBubbleSizeBounds(stadester_layer)
      let top_n_bounds = resolveStadesterLabelGuaranteedTopNBounds(stadester_layer)
      set_stadester_config((arg0_prev) => {
        let raw_bs = arg0_prev.bubbleSize ?? opts.bubble_size ?? opts.bubbleSize
        let next_bs = (typeof raw_bs === 'number' && Number.isFinite(raw_bs))
          ? Math.min(bubble_bounds.max, Math.max(bubble_bounds.min, raw_bs))
          : raw_bs
        let raw_top_n = arg0_prev.labelGuaranteedTopN ?? opts.label_guaranteed_top_n ?? opts.labelGuaranteedTopN ?? top_n_bounds.defaultCount
        let next_top_n = (typeof raw_top_n === 'number' && Number.isFinite(raw_top_n))
          ? Math.min(top_n_bounds.max, Math.max(top_n_bounds.min, Math.round(raw_top_n)))
          : top_n_bounds.defaultCount
        let next_stad_cfg: StadesterConfig = {
          ...arg0_prev,
          bubbleSize: next_bs,
          capitalColorMode: arg0_prev.capitalColorMode ?? opts.capital_color_mode ?? opts.capitalColorMode,
          capitalConstantColor: arg0_prev.capitalConstantColor ?? opts.capital_constant_color ?? opts.capitalConstantColor,
          colorMode: arg0_prev.colorMode ?? opts.color_mode ?? opts.colorMode,
          dataset: arg0_prev.dataset ?? resolveDefaultStadesterDataset(stadester_layer, opts.dataset),
          display_options: opts,
          filled: arg0_prev.filled ?? opts.filled,
          growthPalette: arg0_prev.growthPalette ?? opts.growth_palette ?? opts.growthPalette,
          halo: arg0_prev.halo ?? opts.halo,
          heuristicCulling: arg0_prev.heuristicCulling ?? (
            is_mobile
              ? (opts.mobile_heuristic_culling ?? opts.mobileHeuristicCulling ?? opts.heuristic_culling ?? opts.heuristicCulling ?? true)
              : (opts.heuristic_culling ?? opts.heuristicCulling ?? true)
          ),
          labelBackgroundColor: arg0_prev.labelBackgroundColor ?? opts.label_background_color ?? opts.labelBackgroundColor,
          labelCollision: arg0_prev.labelCollision ?? opts.label_collision ?? opts.labelCollision,
          labelFontSize: arg0_prev.labelFontSize ?? opts.label_font_size ?? opts.labelFontSize,
          labelGuaranteedTopN: next_top_n,
          labelHalo: arg0_prev.labelHalo ?? opts.label_halo ?? opts.labelHalo,
          labelOpacity: arg0_prev.labelOpacity ?? opts.label_opacity ?? opts.labelOpacity,
          labelPadding: arg0_prev.labelPadding ?? opts.label_padding ?? opts.labelPadding,
          largeCityContrast: arg0_prev.largeCityContrast ?? opts.large_city_contrast ?? opts.largeCityContrast,
          maxCities: arg0_prev.maxCities ?? opts.max_cities ?? opts.maxCities,
          minPop: arg0_prev.minPop ?? opts.min_pop ?? opts.minPop,
          opacity: arg0_prev.opacity ?? opts.opacity,
          populationPalette: arg0_prev.populationPalette ?? opts.population_palette ?? opts.populationPalette,
          regionPalette: arg0_prev.regionPalette ?? opts.region_palette ?? opts.regionPalette,
          showCapitals: arg0_prev.showCapitals ?? opts.show_capitals ?? opts.showCapitals,
          showCapitalUnderlines: arg0_prev.showCapitalUnderlines ?? opts.show_capital_underlines ?? opts.showCapitalUnderlines,
          showLabels: arg0_prev.showLabels ?? opts.show_labels ?? opts.showLabels,
        }
        return areHydratedConfigsEqual(arg0_prev, next_stad_cfg) ? arg0_prev : next_stad_cfg
      })
    }
  }, [is_mobile, set_historical_borders_config, set_stadester_config])

  let revalidate_layers_from_server = useCallback(async (arg0_force?: boolean) => {
    if (typeof window === 'undefined' || is_layers_revalidating_ref.current)
      return
    let force = Boolean(arg0_force)
    let cur_sig = latest_layers_sig_ref.current
    let query_url = force
      ? '/api/layers?refresh=1'
      : (cur_sig ? `/api/layers?sig=${encodeURIComponent(cur_sig)}` : '/api/layers')

    is_layers_revalidating_ref.current = true
    try {
      let resp = await fetch(query_url, { cache: 'no-store' })
      if (resp.status === 304)
        return
      if (!resp.ok)
        return
      let data = await resp.json()
      if (!data || !data.layers || typeof data.layers !== 'object')
        return
      let version_report = data.data_versions
        ? applyServerDataVersionsDetailed(data.data_versions)
        : { changed: false, overlay_graph_changed: false, stadester_changed: false, statistical_regions_changed: false }
      let server_sig = typeof data.sig === 'string' ? data.sig : (resp.headers.get('X-Dataview-Layers-Sig') || '')
      if (!force && !version_report.changed && server_sig && cur_sig && server_sig === cur_sig)
        return
      apply_live_layers_update(data.layers, server_sig)
      if (version_report.stadester_changed)
        notifyStadesterUpdate({ reason: 'data-version-change', timestamp: Date.now() })
      if (version_report.overlay_graph_changed)
        notifyOverlayGraphUpdate({ reason: 'data-version-change', timestamp: Date.now() })
      if (version_report.statistical_regions_changed)
        notifyStatisticalRegionsUpdate({ reason: 'data-version-change', timestamp: Date.now() })
    } catch {
      //Ignore transient network failures during background revalidation
    } finally {
      is_layers_revalidating_ref.current = false
    }
  }, [apply_live_layers_update])

  useEffect(() => {
    let unsubscribe_layers = onLayersUpdate((arg0_next_layers, arg1_sig) => {
      apply_live_layers_update(arg0_next_layers, arg1_sig)
    })
    let unsubscribe_reconnect = onServerReconnect(() => {
      void revalidate_layers_from_server(true)
    })

    //Keep descriptions and layer metadata fresh in preview/production builds and whenever returning to the tab
    let handle_visibility_or_focus = function () {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden')
        return
      void revalidate_layers_from_server(false)
    }
    let poll_interval_ms = import.meta.hot ? 5000 : 3000
    let poll_handle = setInterval(() => {
      if (is_playing_ref.current)
        return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden')
        return
      void revalidate_layers_from_server(false)
    }, poll_interval_ms)

    if (typeof window !== 'undefined')
      window.addEventListener('focus', handle_visibility_or_focus)
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', handle_visibility_or_focus)

    return () => {
      unsubscribe_layers()
      unsubscribe_reconnect()
      clearInterval(poll_handle)
      if (typeof window !== 'undefined')
        window.removeEventListener('focus', handle_visibility_or_focus)
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', handle_visibility_or_focus)
    }
  }, [apply_live_layers_update, revalidate_layers_from_server])

  useEffect(() => {
    let unsubscribe = onConfigUpdate('mapmodes', (arg0_next_mapmodes) => {
      if (arg0_next_mapmodes && Array.isArray(arg0_next_mapmodes.modes)) {
        set_map_modes((arg0_prev) => {
          return arg0_next_mapmodes.modes.map((arg0_m: any) => {
            let existing = arg0_prev.find((arg0_p) => arg0_p.id === arg0_m.id)
            return {
              active: existing ? existing.active : (arg0_m.active ?? false),
              description: arg0_m.description,
              id: arg0_m.id,
              label: arg0_m.label,
            }
          })
        })
      }
    })

    return () => {
      unsubscribe()
    }
  }, [set_map_modes])

  let queue_visualisation_overrides = useCallback(
    (
      arg0_layer_id: string | null,
      arg1_selectors: Record<string, string | string[]>,
      arg2_overrides: {
        colorPalette?: ColorPalette
        invertPalette?: boolean
        legendSubtitle?: string
        legendTitle?: string
        logSigma?: number
        scaleType?: ScaleType
      }
    ) => {
      let target_key = `${arg0_layer_id || ''}::${JSON.stringify(arg1_selectors || {})}`
      if (last_applied_legend_key_ref.current === target_key) {
        pending_vis_url_overrides_ref.current = null
        return
      }
      pending_vis_url_overrides_ref.current = {
        key: target_key,
        overrides: { ...arg2_overrides },
      }
    },
    []
  )

  //Return statement
  return {
    active_layer,
    active_layer_id,
    active_variable_selectors,
    available_keyframes,
    handle_change_variable_selector,
    handle_select_layer,
    is_layers_hydrated,
    is_loading_layers,
    layers,
    queue_visualisation_overrides,
    set_active_layer_id,
    set_active_variable_selectors,
    set_is_loading_layers,
    set_layers,
  }
}
