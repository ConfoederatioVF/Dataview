/**
 * Multi-raster playback & stacking pipeline coordinator.
 * Loads, caches, interpolates (when paused), and synchronises frame commits across all simultaneously
 * enabled raster layers (e.g. Holdridge Lifezones underlay + Elevation 50% overlay) using isolated
 * per-slot WebGL2 double-buffered textures (`gpuSlotId = layerId`) and a shared atomic barrier so
 * stacked historical rasters never drift by a frame or evict each other during timelapse playback.
 *
 * @module core/framework/raster/use_multi_raster_pipeline
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MAP_CONFIG } from '@common'
import type {
  ActiveRasterRenderEntry,
  BoundsMode,
  ColorPalette,
  DataFormat,
  DecodedRaster,
  RasterLayerVisualState,
  ScaleType,
} from '@framework/geopng/types.ts'
import { interpolateRasters } from '@framework/geopng/interpolate.ts'
import {
  evaluateCategoricalMorphRaster,
  evaluateNearestCategoricalFallback,
  evaluatePhaseMorphRaster,
} from '@framework/geopng/spatial_transition_morph.ts'
import { getCachedMorphPlan } from '@framework/geopng/morph_client.ts'
import {
  fetchLandMaskAsync,
  getCachedLandMaskSync,
  resolveLandMaskLayerId,
  shouldApplyContinuousLandMask,
  type LandMaskData,
} from '@framework/raster/land_mask_client.ts'
import { resolveMonthlyExactKeyframeYear } from '@framework/raster/monthly_keyframe_utils.ts'
import {
  applyLayerLegend,
  getActiveLayerMidpoint,
} from '@framework/raster/legend_utils.ts'
import { subscribeQueueAdmitted } from '@framework/queue/queue_client.ts'
import { resolveEffectiveRasterSelectors } from '@framework/raster/raster_cache_utils.ts'
import {
  cullRasterCache,
  fetchRasterKeyframe,
  putRasterCacheEntry,
  setGlobalMultiRasterPreserveKeys,
} from '@framework/raster/raster_fetch_utils.ts'
import {
  getTimelapsePackFrameSync,
  pruneInactiveTimelapseLayers,
  warmTimelapsePackLookahead,
} from '@framework/raster/timelapse_pack_client.ts'
import type { ParsedDataLayer } from '@server/layer_parser.ts'

export interface UseMultiRasterPipelineParams {
  activeLayerId: string | null
  activeRasterEntry: {
    breaks: number[]
    colorPalette: ColorPalette
    excludedCategoryIds: number[]
    invertPalette: boolean
    isolatedCategoryIds: number[]
    landMask: LandMaskData | null
    landMaskMissing?: boolean
    landOpacity: number
    legendOpacity: number
    legendSubtitle: string
    legendTitle: string
    loadedYear?: number | null
    logSigma: number
    maxVal: number
    midpoint: number | null
    minVal: number
    nonLandOpacity: number
    opacity: number
    raster: DecodedRaster | null
    rasterVersion: number
    scaleType: ScaleType
  }
  dataFormat: DataFormat
  defaultCategoricalSubtitle?: string
  enabledRasterIds: string[]
  isHeadlessExport?: boolean
  isOgCapture?: boolean
  isPlaying: boolean
  landOpacityByLayer?: Record<string, number>
  landSurfaceMode?: 'raster' | 'vector'
  layers: Record<string, ParsedDataLayer>
  nonLandOpacityByLayer?: Record<string, number>
  rasterCacheRef: React.MutableRefObject<Map<string, DecodedRaster>>
  rasterStates: Record<string, RasterLayerVisualState>
  snapToKeyframes: boolean
  syncMonthWithTimeline?: boolean
  timelineYear: number
}

export interface UseMultiRasterPipelineResult {
  activeRasterEntries: ActiveRasterRenderEntry[]
  isLoadingSecondary: boolean
  unionKeyframes: number[]
}

let EMPTY_SELECTORS: Record<string, string | string[]> = {}


/**
 * Builds the default `RasterLayerVisualState` for a parsed data layer using its JSON5 legend config.
 *
 * @param {ParsedDataLayer} arg0_layer
 * @param {string} [arg1_default_categorical_subtitle='classes']
 * @param {number} [arg2_default_opacity=0.85]
 *
 * @returns {RasterLayerVisualState}
 */
export function buildDefaultRasterVisualState (
  arg0_layer: ParsedDataLayer,
  arg1_default_categorical_subtitle?: string,
  arg2_default_opacity?: number
): RasterLayerVisualState {
  //Convert from parameters
  let default_cat_sub = arg1_default_categorical_subtitle || 'classes'
  let default_opacity = (arg2_default_opacity !== undefined && Number.isFinite(arg2_default_opacity))
    ? Math.max(0, Math.min(1, arg2_default_opacity))
    : 0.85
  let layer = arg0_layer

  //Declare local instance variables
  let color_palette: ColorPalette = 'Plasma'
  let invert_palette = false
  let legend_subtitle = ''
  let legend_title = layer.name || layer.id
  let log_sigma = 1.0
  let scale_type: ScaleType = 'pseudo-log'
  let variable_selectors: Record<string, string | string[]> = {}

  //Function body
  if (layer.variable_selectors) {
    let keys = Object.keys(layer.variable_selectors)
    for (let i = 0; i < keys.length; i++) {
      let sk = keys[i]
      let opt_keys = Object.keys(layer.variable_selectors[sk]?.options || {})
      if (opt_keys.length > 0)
        variable_selectors[sk] = [opt_keys[0]]
    }
  }

  applyLayerLegend(
    layer,
    variable_selectors,
    (arg0_p) => { color_palette = arg0_p },
    (arg0_inv) => { invert_palette = arg0_inv },
    (arg0_s) => { scale_type = arg0_s },
    (arg0_t) => { legend_title = arg0_t },
    (arg0_sub) => { legend_subtitle = arg0_sub },
    (arg0_sig) => { log_sigma = arg0_sig },
    undefined,
    default_cat_sub
  )

  //Return statement
  return {
    absoluteBreaks: '0, 10, 50, 100, 500, 1000',
    boundsMode: 'Manual',
    clipMax: false,
    colorPalette: color_palette,
    excludedCategoryIds: [],
    invertPalette: invert_palette,
    isolatedCategoryIds: [],
    legendOpacity: 1.0,
    legendSubtitle: legend_subtitle,
    legendTitle: legend_title,
    logSigma: log_sigma,
    maxValOverride: '',
    minValOverride: '',
    nonLandOpacity: typeof layer.non_land_opacity === 'number' ? layer.non_land_opacity : undefined,
    opacity: default_opacity,
    percentileList: MAP_CONFIG.defaultPercentileBreaks || '0, 1, 5, 25, 50, 75, 95, 99, 100',
    scaleType: scale_type,
    variableSelectors: variable_selectors,
  }
}


/**
 * Resolves a layer object by ID (supporting dotted sub-layers like `lfpr.lfpr_female`).
 *
 * @param {Record<string, ParsedDataLayer>} arg0_layers
 * @param {string} arg1_layer_id
 *
 * @returns {ParsedDataLayer | null}
 */
export function resolveLayerById (
  arg0_layers: Record<string, ParsedDataLayer>,
  arg1_layer_id: string
): ParsedDataLayer | null {
  //Convert from parameters
  let layer_id = arg1_layer_id
  let layers = arg0_layers

  //Guard clauses
  if (!layer_id || !layers)
    return null
  if (layers[layer_id])
    return layers[layer_id]

  //Function body
  if (layer_id.includes('.')) {
    let parent_id = layer_id.split('.')[0]
    let parent = layers[parent_id]
    if (parent && parent.sub_layers) {
      let sub = parent.sub_layers.find((arg0_s) => arg0_s.id === layer_id)
      if (sub)
        return sub
    }
  }

  //Return statement
  return null
}


/**
 * Computes numeric bounds and breaks for a secondary stacked raster matching `useAppRasterBounds`.
 *
 * @param {DecodedRaster | null} arg0_raster
 * @param {RasterLayerVisualState} arg1_state
 * @param {number | null} arg2_midpoint
 *
 * @returns {{ breaks: number[]; maxVal: number; minVal: number }}
 */
function computeVisualBoundsForRaster (
  arg0_raster: DecodedRaster | null,
  arg1_state: RasterLayerVisualState,
  arg2_midpoint: number | null
): { breaks: number[]; maxVal: number; minVal: number } {
  //Convert from parameters
  let midpoint = arg2_midpoint
  let raster = arg0_raster
  let state = arg1_state

  //Guard clauses
  if (!raster)
    return { breaks: [], maxVal: 1, minVal: 0 }

  //Declare local instance variables
  let bounds_mode: BoundsMode = state.boundsMode || 'Manual'

  //Function body
  if (bounds_mode === 'Percentile' && raster.percentiles101 && raster.percentiles101.length >= 101) {
    let parts = state.percentileList
      .split(',')
      .map((arg0_s) => parseFloat(arg0_s.trim()))
      .filter((arg0_n) => !Number.isNaN(arg0_n))
      .map((arg0_p) => arg0_p/100)
    if (parts.length > 0) {
      let p101 = raster.percentiles101
      let q_breaks = parts.map((arg0_p) => {
        let clamped = Math.max(0, Math.min(100, arg0_p*100))
        let lo = Math.floor(clamped)
        let hi = Math.min(100, Math.ceil(clamped))
        let frac = clamped - lo
        return p101[lo] + frac*(p101[hi] - p101[lo])
      })
      let p_min = Math.min(...q_breaks)
      let p_max = Math.max(...q_breaks)
      if (midpoint === 0) {
        let abs_m = Math.max(Math.abs(p_min), Math.abs(p_max)) || 1
        return { breaks: q_breaks, maxVal: abs_m, minVal: -abs_m }
      }
      return { breaks: q_breaks, maxVal: p_max, minVal: p_min }
    }
  } else if (bounds_mode === 'Absolute') {
    let parts = state.absoluteBreaks
      .split(',')
      .map((arg0_s) => parseFloat(arg0_s.trim()))
      .filter((arg0_n) => !Number.isNaN(arg0_n))
      .sort((arg0_a, arg1_b) => arg0_a - arg1_b)
    if (parts.length >= 2)
      return { breaks: parts, maxVal: parts[parts.length - 1], minVal: parts[0] }
  }

  let base_min = Number.isFinite(raster.min) ? raster.min : 0
  let base_max = Number.isFinite(raster.max) ? raster.max : 1
  if (state.minValOverride.trim() !== '') {
    let parsed_min = parseFloat(state.minValOverride)
    if (Number.isFinite(parsed_min))
      base_min = parsed_min
  }
  if (state.maxValOverride.trim() !== '') {
    let parsed_max = parseFloat(state.maxValOverride)
    if (Number.isFinite(parsed_max))
      base_max = parsed_max
  }

  if (midpoint === 0) {
    let abs_m = Math.max(Math.abs(base_min), Math.abs(base_max)) || 1
    return { breaks: [], maxVal: abs_m, minVal: -abs_m }
  }

  //Return statement
  return { breaks: [], maxVal: base_max, minVal: base_min }
}


interface LayerTargetResolution {
  cacheKeyA: string
  cacheKeyB: string
  canBeUninhabited: boolean
  effectiveFormat: DataFormat
  effectiveSelectors: Record<string, string | string[]>
  hasSelectors: boolean
  isInterpolating: boolean
  layer: ParsedDataLayer
  layerId: string
  lookaheadKey: string | null
  lookaheadYear: number | null
  nextYear: number
  pixelOffset: any
  prevYear: number
  primaryYear: number
  threshold: number | undefined
}


/**
 * Resolves exact keyframe years and cache keys for a single raster layer at `arg2_timeline_year`.
 *
 * @param {ParsedDataLayer} arg0_layer
 * @param {Record<string, string | string[]>} arg1_selectors
 * @param {number} arg2_timeline_year
 * @param {DataFormat} arg3_fallback_format
 * @param {boolean} arg4_snap_to_keyframes
 * @param {boolean} arg5_is_live_playback
 * @param {boolean} arg6_sync_month
 *
 * @returns {LayerTargetResolution | null}
 */
function resolveLayerTargetAtYear (
  arg0_layer: ParsedDataLayer,
  arg1_selectors: Record<string, string | string[]>,
  arg2_timeline_year: number,
  arg3_fallback_format: DataFormat,
  arg4_snap_to_keyframes: boolean,
  arg5_is_live_playback: boolean,
  arg6_sync_month: boolean
): LayerTargetResolution | null {
  //Convert from parameters
  let fallback_fmt = arg3_fallback_format
  let is_live_playback = arg5_is_live_playback
  let layer = arg0_layer
  let selectors = arg1_selectors || EMPTY_SELECTORS
  let snap = arg4_snap_to_keyframes
  let sync_month = arg6_sync_month
  let timeline_year = arg2_timeline_year

  //Declare local instance variables
  let years = layer.available_years || (layer as any).years || []

  //Guard clauses
  if (years.length === 0)
    return null

  //Function body
  let effective_format: DataFormat = (layer.encoding as DataFormat) || (layer as any).format || fallback_fmt
  let {
    effectiveSelectors: effective_selectors,
    hasSelectors: has_selectors,
    selPart: sel_part,
  } = resolveEffectiveRasterSelectors(layer, selectors, timeline_year, Boolean(!is_live_playback && sync_month))

  let exact_monthly_year = resolveMonthlyExactKeyframeYear(layer, effective_selectors, timeline_year, years)
  let prev_year = years[0]
  let next_year = years[years.length - 1]
  if (exact_monthly_year !== null) {
    prev_year = exact_monthly_year
    next_year = exact_monthly_year
  } else {
    for (let i = 0; i < years.length; i++) {
      if (years[i] <= timeline_year)
        prev_year = years[i]
      if (years[i] >= timeline_year) {
        next_year = years[i]
        break
      }
    }
  }

  let primary_year = prev_year
  if (exact_monthly_year !== null) {
    primary_year = exact_monthly_year
  } else if (snap) {
    primary_year = Math.abs(timeline_year - prev_year) <= Math.abs(timeline_year - next_year) ? prev_year : next_year
  }
  let is_interp = exact_monthly_year === null && !snap && !is_live_playback && prev_year !== next_year && timeline_year > prev_year && timeline_year < next_year

  let po = layer.pixel_offset
  let po_key = typeof po === 'number'
    ? `po${po}`
    : (po && typeof po === 'object' && po.covariate ? `po${po.y || 0}_${po.covariate}` : 'po0')

  let makeKey = (arg0_yr: number) => (has_selectors && sel_part.length > 0)
    ? `${layer.id}:${sel_part}:${arg0_yr}:${effective_format}:${po_key}`
    : `${layer.id}:${arg0_yr}:${effective_format}:${po_key}`

  let key_a = makeKey(is_interp ? prev_year : primary_year)
  let key_b = makeKey(next_year)
  let prim_idx = years.indexOf(primary_year)
  let la_year = (prim_idx >= 0 && prim_idx + 1 < years.length) ? years[prim_idx + 1] : null
  let la_key = la_year !== null ? makeKey(la_year) : null

  //Return statement
  return {
    cacheKeyA: key_a,
    cacheKeyB: key_b,
    canBeUninhabited: Boolean(layer.can_be_uninhabited),
    effectiveFormat: effective_format,
    effectiveSelectors: effective_selectors,
    hasSelectors: has_selectors,
    isInterpolating: is_interp,
    layer,
    layerId: layer.id,
    lookaheadKey: la_key,
    lookaheadYear: la_year,
    nextYear: next_year,
    pixelOffset: po,
    prevYear: prev_year,
    primaryYear: primary_year,
    threshold: layer.threshold,
  }
}


/**
 * Coordinates multi-raster fetching, caching, synchronised playback lookahead, and visual state resolution
 * across all enabled rasters. Single-raster sessions pass straight through with zero overhead.
 *
 * @param {UseMultiRasterPipelineParams} arg0_params
 *
 * @returns {UseMultiRasterPipelineResult}
 */
export function useMultiRasterPipeline (arg0_params: UseMultiRasterPipelineParams): UseMultiRasterPipelineResult {
  //Convert from parameters
  let active_layer_id = arg0_params.activeLayerId
  let active_raster_entry = arg0_params.activeRasterEntry
  let data_format = arg0_params.dataFormat
  let default_cat_sub = arg0_params.defaultCategoricalSubtitle || 'classes'
  let enabled_raster_ids = arg0_params.enabledRasterIds
  let is_headless_export = Boolean(arg0_params.isHeadlessExport)
  let is_og_capture = Boolean(arg0_params.isOgCapture)
  let is_playing = arg0_params.isPlaying
  let land_opacity_by_layer = arg0_params.landOpacityByLayer
  let land_surface_mode = arg0_params.landSurfaceMode || 'raster'
  let layers = arg0_params.layers
  let non_land_opacity_by_layer = arg0_params.nonLandOpacityByLayer
  let raster_cache_ref = arg0_params.rasterCacheRef
  let raster_states = arg0_params.rasterStates
  let snap_to_keyframes = arg0_params.snapToKeyframes
  let sync_month_with_timeline = Boolean(arg0_params.syncMonthWithTimeline)
  let timeline_year = arg0_params.timelineYear

  //Declare local instance variables
  let [commit_version, set_commit_version] = useState<number>(0)
  let committed_rasters_ref = useRef<Map<string, DecodedRaster>>(new Map())
  let controllers_by_layer_ref = useRef<Map<string, AbortController>>(new Map())
  let in_flight_by_layer_ref = useRef<Map<string, string>>(new Map())
  let interp_buf_by_layer_ref = useRef<Map<string, Float32Array>>(new Map())
  let [is_loading_secondary, set_is_loading_secondary] = useState<boolean>(false)
  let is_mounted_ref = useRef<boolean>(true)
  let [land_mask_tick, set_land_mask_tick] = useState<number>(0)
  let last_committed_year_ref = useRef<Map<string, number>>(new Map())
  let latest_target_key_by_layer_ref = useRef<Map<string, string>>(new Map())
  let lookahead_in_flight_ref = useRef<Set<string>>(new Set())
  let retry_counts_ref = useRef<Map<string, { count: number; key: string }>>(new Map())
  let [retry_tick, set_retry_tick] = useState<number>(0)
  let retry_timers_ref = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  useEffect(() => {
    is_mounted_ref.current = true
    let controllers_map = controllers_by_layer_ref.current
    let timers_map = retry_timers_ref.current
    let trigger_recovery = () => {
      retry_counts_ref.current.clear()
      timers_map.forEach((arg0_t) => clearTimeout(arg0_t))
      timers_map.clear()
      set_retry_tick((arg0_v) => arg0_v + 1)
    }
    let unsub_queue = subscribeQueueAdmitted(trigger_recovery)
    if (typeof window !== 'undefined')
      window.addEventListener('online', trigger_recovery)
    return () => {
      is_mounted_ref.current = false
      unsub_queue()
      if (typeof window !== 'undefined')
        window.removeEventListener('online', trigger_recovery)
      controllers_map.forEach((arg0_ctrl) => {
        try {
          arg0_ctrl.abort()
        } catch {}
      })
      controllers_map.clear()
      timers_map.forEach((arg0_t) => clearTimeout(arg0_t))
      timers_map.clear()
    }
  }, [])

  let is_live_playback = Boolean(is_playing && !is_headless_export)

  //Function body
  //Resolve secondary raster layer targets (all enabled rasters except the focused primary raster and Land Surface when rendered in vector mode)
  let secondary_ids = useMemo(() => {
    let out: string[] = []
    for (let i = 0; i < enabled_raster_ids.length; i++) {
      let id = enabled_raster_ids[i]
      if (!id || id === active_layer_id)
        continue
      if (id === 'land_surface' && land_surface_mode === 'vector')
        continue
      out.push(id)
    }
    return out
  }, [active_layer_id, enabled_raster_ids, land_surface_mode])

  let secondary_targets = useMemo(() => {
    let out: LayerTargetResolution[] = []
    for (let i = 0; i < secondary_ids.length; i++) {
      let id = secondary_ids[i]
      let layer = resolveLayerById(layers, id)
      if (!layer || String(layer.type || '').startsWith('vector.'))
        continue
      let vis = raster_states[id]
      let target = resolveLayerTargetAtYear(
        layer,
        vis?.variableSelectors || EMPTY_SELECTORS,
        timeline_year,
        data_format,
        snap_to_keyframes,
        is_live_playback,
        sync_month_with_timeline
      )
      if (target)
        out.push(target)
    }
    return out
  }, [data_format, is_live_playback, layers, raster_states, secondary_ids, snap_to_keyframes, sync_month_with_timeline, timeline_year])

  //Keep global multi-raster cache preserve keys updated so no enabled raster evicts another's active/lookahead frames
  useLayoutEffect(() => {
    let preserve: string[] = []
    let active_layer = active_layer_id ? resolveLayerById(layers, active_layer_id) : null
    if (active_layer && !String(active_layer.type || '').startsWith('vector.')) {
      let prim_t = resolveLayerTargetAtYear(
        active_layer,
        raster_states[active_layer_id!]?.variableSelectors || EMPTY_SELECTORS,
        timeline_year,
        data_format,
        snap_to_keyframes,
        is_live_playback,
        sync_month_with_timeline
      )
      if (prim_t) {
        preserve.push(prim_t.cacheKeyA)
        if (prim_t.isInterpolating)
          preserve.push(prim_t.cacheKeyB)
        if (prim_t.lookaheadKey)
          preserve.push(prim_t.lookaheadKey)
      }
    }
    for (let i = 0; i < secondary_targets.length; i++) {
      let st = secondary_targets[i]
      preserve.push(st.cacheKeyA)
      if (st.isInterpolating)
        preserve.push(st.cacheKeyB)
      if (st.lookaheadKey)
        preserve.push(st.lookaheadKey)
    }
    setGlobalMultiRasterPreserveKeys(preserve, Math.max(1, enabled_raster_ids.length))
    //Release committed raster references, interpolation buffers, and timelapse pack rings for disabled layers
    let active_id_set = new Set<string>(enabled_raster_ids)
    for (let k of Array.from(committed_rasters_ref.current.keys())) {
      if (!active_id_set.has(k)) {
        committed_rasters_ref.current.delete(k)
        last_committed_year_ref.current.delete(k)
      }
    }
    for (let k of Array.from(interp_buf_by_layer_ref.current.keys())) {
      if (is_live_playback || !active_id_set.has(k))
        interp_buf_by_layer_ref.current.delete(k)
    }
    pruneInactiveTimelapseLayers(enabled_raster_ids)
  }, [active_layer_id, data_format, enabled_raster_ids, is_live_playback, layers, raster_states, secondary_targets, snap_to_keyframes, sync_month_with_timeline, timeline_year])

  //Fetch missing keyframes and lookahead frames for all secondary stacked rasters
  useLayoutEffect(() => {
    let active_sec_ids = new Set<string>(secondary_targets.map((arg0_t) => arg0_t.layerId))
    for (let [lid, ctrl] of Array.from(controllers_by_layer_ref.current.entries())) {
      if (!active_sec_ids.has(lid)) {
        try {
          ctrl.abort()
        } catch {}
        controllers_by_layer_ref.current.delete(lid)
        in_flight_by_layer_ref.current.delete(lid)
        retry_counts_ref.current.delete(lid)
        let pending_t = retry_timers_ref.current.get(lid)
        if (pending_t) {
          clearTimeout(pending_t)
          retry_timers_ref.current.delete(lid)
        }
      }
    }

    if (secondary_targets.length === 0) {
      set_is_loading_secondary(false)
      return
    }

    let cancelled = false
    let cache = raster_cache_ref.current
    let missing_jobs: Promise<void>[] = []

    let schedule_secondary_retry = (arg0_layer_id: string, arg1_key: string): void => {
      let existing_t = retry_timers_ref.current.get(arg0_layer_id)
      if (existing_t)
        clearTimeout(existing_t)
      let prev = retry_counts_ref.current.get(arg0_layer_id)
      let count = (prev && prev.key === arg1_key) ? prev.count : 0
      if (count >= 3)
        return
      retry_counts_ref.current.set(arg0_layer_id, { count: count + 1, key: arg1_key })
      let delays_ms = [1000, 2500, 5000]
      let delay_ms = delays_ms[Math.min(count, delays_ms.length - 1)]
      let t_handle = setTimeout(() => {
        retry_timers_ref.current.delete(arg0_layer_id)
        if (is_mounted_ref.current)
          set_retry_tick((arg0_v) => arg0_v + 1)
      }, delay_ms)
      retry_timers_ref.current.set(arg0_layer_id, t_handle)
    }

    for (let i = 0; i < secondary_targets.length; i++)
      latest_target_key_by_layer_ref.current.set(secondary_targets[i].layerId, secondary_targets[i].cacheKeyA)

    for (let i = 0; i < secondary_targets.length; i++) {
      let st = secondary_targets[i]
      let vis = raster_states[st.layerId]
      let non_land_op = non_land_opacity_by_layer?.[st.layerId] ?? vis?.nonLandOpacity ?? (typeof st.layer.non_land_opacity === 'number' ? st.layer.non_land_opacity : 1.0)
      if (shouldApplyContinuousLandMask(st.layer, non_land_op)) {
        let mask_id = resolveLandMaskLayerId(st.layer)
        if (mask_id && !getCachedLandMaskSync(mask_id, st.primaryYear)) {
          void fetchLandMaskAsync(mask_id, st.primaryYear).then((arg0_m) => {
            if (!cancelled && arg0_m)
              set_land_mask_tick((arg0_v) => arg0_v + 1)
          })
        }
      }

      if (is_live_playback && !st.hasSelectors && !st.pixelOffset) {
        warmTimelapsePackLookahead(st.layerId, st.primaryYear)
        let tp_hit = getTimelapsePackFrameSync(st.layerId, st.primaryYear)
        if (tp_hit && !cache.has(st.cacheKeyA))
          putRasterCacheEntry(cache, st.cacheKeyA, tp_hit, st.cacheKeyA, true, Math.max(1, enabled_raster_ids.length))
      }

      let has_a = cache.has(st.cacheKeyA)
      let has_b = !st.isInterpolating || cache.has(st.cacheKeyB)

      if (has_a && has_b) {
        let r_a = cache.get(st.cacheKeyA)!
        if (!st.isInterpolating) {
          if (committed_rasters_ref.current.get(st.layerId) !== r_a) {
            committed_rasters_ref.current.set(st.layerId, r_a)
            last_committed_year_ref.current.set(st.layerId, st.primaryYear)
          }
        }
        //Warm next keyframe in background during playback or idle so stacked rasters advance in lockstep
        if (!is_headless_export && !is_og_capture && st.lookaheadKey && st.lookaheadYear !== null && !cache.has(st.lookaheadKey) && !lookahead_in_flight_ref.current.has(st.lookaheadKey)) {
          let la_k = st.lookaheadKey
          lookahead_in_flight_ref.current.add(la_k)
          void fetchRasterKeyframe(
            st.layerId,
            st.lookaheadYear,
            st.effectiveSelectors,
            st.effectiveFormat,
            cache,
            st.hasSelectors,
            st.pixelOffset,
            undefined,
            st.canBeUninhabited,
            st.threshold,
            'full',
            false,
            'low',
            is_live_playback
          ).finally(() => {
            lookahead_in_flight_ref.current.delete(la_k)
          })
        }
        continue
      }

      if (in_flight_by_layer_ref.current.get(st.layerId) === st.cacheKeyA)
        continue

      let prev_ctrl = controllers_by_layer_ref.current.get(st.layerId)
      if (prev_ctrl) {
        try {
          prev_ctrl.abort()
        } catch {}
      }
      let layer_ctrl = new AbortController()
      controllers_by_layer_ref.current.set(st.layerId, layer_ctrl)
      in_flight_by_layer_ref.current.set(st.layerId, st.cacheKeyA)
      let job = (async () => {
        try {
          if (st.isInterpolating) {
            let [ra, rb] = await Promise.all([
              fetchRasterKeyframe(st.layerId, st.prevYear, st.effectiveSelectors, st.effectiveFormat, cache, st.hasSelectors, st.pixelOffset, layer_ctrl.signal, st.canBeUninhabited, st.threshold, 'full', false, 'high', is_live_playback),
              fetchRasterKeyframe(st.layerId, st.nextYear, st.effectiveSelectors, st.effectiveFormat, cache, st.hasSelectors, st.pixelOffset, layer_ctrl.signal, st.canBeUninhabited, st.threshold, 'full', false, 'high', is_live_playback),
            ])
            if (is_mounted_ref.current && latest_target_key_by_layer_ref.current.get(st.layerId) === st.cacheKeyA) {
              if (ra) {
                committed_rasters_ref.current.set(st.layerId, ra)
                last_committed_year_ref.current.set(st.layerId, st.prevYear)
              }
              if (ra && rb) {
                retry_counts_ref.current.delete(st.layerId)
              } else if (!layer_ctrl.signal.aborted && !is_live_playback) {
                schedule_secondary_retry(st.layerId, st.cacheKeyA)
              }
            }
          } else {
            let r_primary = await fetchRasterKeyframe(
              st.layerId,
              st.primaryYear,
              st.effectiveSelectors,
              st.effectiveFormat,
              cache,
              st.hasSelectors,
              st.pixelOffset,
              layer_ctrl.signal,
              st.canBeUninhabited,
              st.threshold,
              'full',
              true,
              'high',
              is_live_playback
            )
            if (is_mounted_ref.current && latest_target_key_by_layer_ref.current.get(st.layerId) === st.cacheKeyA) {
              if (r_primary) {
                committed_rasters_ref.current.set(st.layerId, r_primary)
                last_committed_year_ref.current.set(st.layerId, st.primaryYear)
                retry_counts_ref.current.delete(st.layerId)
              } else if (!layer_ctrl.signal.aborted && !is_live_playback) {
                schedule_secondary_retry(st.layerId, st.cacheKeyA)
              }
            }
          }
        } finally {
          if (controllers_by_layer_ref.current.get(st.layerId) === layer_ctrl)
            controllers_by_layer_ref.current.delete(st.layerId)
          if (in_flight_by_layer_ref.current.get(st.layerId) === st.cacheKeyA)
            in_flight_by_layer_ref.current.delete(st.layerId)
        }
      })()
      missing_jobs.push(job)
    }

    if (missing_jobs.length > 0) {
      if (!is_live_playback)
        set_is_loading_secondary(true)
      void Promise.all(missing_jobs).then(() => {
        if (!is_mounted_ref.current)
          return
        if (in_flight_by_layer_ref.current.size === 0)
          set_is_loading_secondary(false)
        cullRasterCache(cache, [], is_playing, Math.max(1, enabled_raster_ids.length))
        //Commit all secondary rasters on the exact same React/WebGL2 frame so Holdridge & Elevation stay locked in sync
        set_commit_version((arg0_v) => arg0_v + 1)
      })
    } else if (in_flight_by_layer_ref.current.size === 0) {
      set_is_loading_secondary(false)
    }

    return () => {
      cancelled = true
    }
  }, [enabled_raster_ids.length, is_headless_export, is_live_playback, is_og_capture, is_playing, non_land_opacity_by_layer, raster_cache_ref, raster_states, retry_tick, secondary_targets])

  //Compute union of available keyframes across all enabled rasters
  let union_keyframes = useMemo<number[]>(() => {
    let yr_set = new Set<number>()
    for (let i = 0; i < enabled_raster_ids.length; i++) {
      let layer = resolveLayerById(layers, enabled_raster_ids[i])
      let ys = layer?.available_years || (layer as any)?.years
      if (Array.isArray(ys)) {
        for (let x = 0; x < ys.length; x++)
          yr_set.add(ys[x])
      }
    }
    return Array.from(yr_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  }, [enabled_raster_ids, layers])

  //Build resolved render entries for every enabled raster (synchronous <0.05 ms cache lookup during live playback)
  let active_raster_entries = useMemo<ActiveRasterRenderEntry[]>(() => {
    void commit_version
    void land_mask_tick

    let cache = raster_cache_ref.current
    let entries: ActiveRasterRenderEntry[] = []

    //Check whether ALL enabled rasters have their live target frame cached so playback flips atomically without frame drift
    let all_live_targets_ready = true
    if (is_live_playback && enabled_raster_ids.length >= 2) {
      for (let i = 0; i < secondary_targets.length; i++) {
        let st_i = secondary_targets[i]
        if (!cache.has(st_i.cacheKeyA)) {
          let tp_sync = (!st_i.hasSelectors && !st_i.pixelOffset)
            ? getTimelapsePackFrameSync(st_i.layerId, st_i.primaryYear)
            : null
          if (tp_sync) {
            putRasterCacheEntry(cache, st_i.cacheKeyA, tp_sync, st_i.cacheKeyA, true, Math.max(1, enabled_raster_ids.length))
          } else {
            all_live_targets_ready = false
            break
          }
        }
      }
    }

    for (let i = 0; i < enabled_raster_ids.length; i++) {
      let id = enabled_raster_ids[i]
      let layer = resolveLayerById(layers, id)
      if (!layer || String(layer.type || '').startsWith('vector.'))
        continue

      if (id === active_layer_id) {
        entries.push({
          breaks: active_raster_entry.breaks,
          colorPalette: active_raster_entry.colorPalette,
          excludedCategoryIds: active_raster_entry.excludedCategoryIds,
          invertPalette: active_raster_entry.invertPalette,
          isolatedCategoryIds: active_raster_entry.isolatedCategoryIds,
          landMask: active_raster_entry.landMask,
          landMaskMissing: Boolean(active_raster_entry.landMaskMissing),
          landOpacity: active_raster_entry.landOpacity,
          layer,
          layerId: id,
          legendOpacity: active_raster_entry.legendOpacity,
          legendSubtitle: active_raster_entry.legendSubtitle,
          legendTitle: active_raster_entry.legendTitle,
          loadedYear: active_raster_entry.loadedYear ?? null,
          logSigma: active_raster_entry.logSigma,
          maxVal: active_raster_entry.maxVal,
          midpoint: active_raster_entry.midpoint,
          minVal: active_raster_entry.minVal,
          nonLandOpacity: active_raster_entry.nonLandOpacity,
          opacity: active_raster_entry.opacity,
          raster: active_raster_entry.raster,
          rasterVersion: active_raster_entry.rasterVersion,
          scaleType: active_raster_entry.scaleType,
        })
        continue
      }

      let vis = raster_states[id] || buildDefaultRasterVisualState(layer, default_cat_sub)
      let is_vector_land_surface = id === 'land_surface' && land_surface_mode === 'vector'
      let st = is_vector_land_surface ? null : (secondary_targets.find((arg0_t) => arg0_t.layerId === id) || null)
      let resolved_raster: DecodedRaster | null = is_vector_land_surface ? null : (committed_rasters_ref.current.get(id) || null)

      if (st) {
        let cached_a = cache.get(st.cacheKeyA) || null
        let cached_b = st.isInterpolating ? (cache.get(st.cacheKeyB) || null) : null
        if (is_live_playback) {
          if (cached_a && (all_live_targets_ready || !resolved_raster)) {
            resolved_raster = cached_a
            committed_rasters_ref.current.set(id, cached_a)
            last_committed_year_ref.current.set(id, st.primaryYear)
          }
        } else if (st.isInterpolating && cached_a && cached_b && cached_a.width === cached_b.width && cached_a.height === cached_b.height) {
          let t = (timeline_year - st.prevYear)/(st.nextYear - st.prevYear)
          let interp_mode = layer.interpolation || 'linear'
          let req_len = cached_a.width*cached_a.height
          let buf = interp_buf_by_layer_ref.current.get(id)
          if (!buf || buf.length !== req_len) {
            buf = new Float32Array(req_len)
            interp_buf_by_layer_ref.current.set(id, buf)
          }
          if (interp_mode === 'phase_sdf' || interp_mode === 'categorical_sdf') {
            let morph_key = `${id}:${interp_mode}:${st.prevYear}:${st.nextYear}:${cached_a.width}x${cached_a.height}`
            let morph_plan = getCachedMorphPlan(morph_key)
            if (morph_plan) {
              resolved_raster = morph_plan.kind === 'phase_sdf'
                ? evaluatePhaseMorphRaster(cached_a, cached_b, morph_plan, t, buf)
                : evaluateCategoricalMorphRaster(cached_a, cached_b, morph_plan, t, buf)
            } else {
              resolved_raster = evaluateNearestCategoricalFallback(cached_a, cached_b, t)
            }
          } else {
            resolved_raster = interpolateRasters(cached_a, cached_b, t, !st.canBeUninhabited, buf)
          }
        } else if (cached_a) {
          resolved_raster = cached_a
          committed_rasters_ref.current.set(id, cached_a)
          last_committed_year_ref.current.set(id, st.primaryYear)
        }
      }

      let mid = getActiveLayerMidpoint(layer, vis.variableSelectors)
      let midpoint_val = mid !== undefined ? mid : null
      let { breaks, maxVal, minVal } = computeVisualBoundsForRaster(resolved_raster, vis, midpoint_val)
      let raw_land_op = land_opacity_by_layer?.[id] ?? vis.landOpacity
      let land_op = (raw_land_op !== undefined && Number.isFinite(raw_land_op))
        ? Math.max(0, Math.min(1, raw_land_op))
        : 1.0
      let non_land_op = non_land_opacity_by_layer?.[id] ?? vis.nonLandOpacity ?? (typeof layer.non_land_opacity === 'number' ? layer.non_land_opacity : 1.0)
      let mask_id = shouldApplyContinuousLandMask(layer, non_land_op) ? resolveLandMaskLayerId(layer) : null
      let land_mask = (mask_id && st) ? getCachedLandMaskSync(mask_id, st.primaryYear) : null
      let land_mask_missing = Boolean(mask_id && st && !land_mask)

      entries.push({
        breaks,
        colorPalette: vis.colorPalette,
        excludedCategoryIds: vis.excludedCategoryIds || [],
        invertPalette: vis.invertPalette,
        isolatedCategoryIds: vis.isolatedCategoryIds || [],
        landMask: land_mask,
        landMaskMissing: land_mask_missing,
        landOpacity: land_op,
        layer,
        layerId: id,
        legendOpacity: vis.legendOpacity,
        legendSubtitle: vis.legendSubtitle,
        legendTitle: vis.legendTitle,
        loadedYear: resolved_raster ? (last_committed_year_ref.current.get(id) ?? null) : null,
        logSigma: vis.logSigma,
        maxVal,
        midpoint: midpoint_val,
        minVal,
        nonLandOpacity: non_land_op,
        opacity: vis.opacity,
        raster: resolved_raster,
        rasterVersion: commit_version,
        scaleType: vis.scaleType,
      })
    }

    return entries
  }, [
    active_layer_id,
    active_raster_entry,
    commit_version,
    default_cat_sub,
    enabled_raster_ids,
    is_live_playback,
    land_mask_tick,
    land_opacity_by_layer,
    land_surface_mode,
    layers,
    non_land_opacity_by_layer,
    raster_cache_ref,
    raster_states,
    secondary_targets,
    timeline_year,
  ])

  //Return statement
  return {
    activeRasterEntries: active_raster_entries,
    isLoadingSecondary: is_loading_secondary,
    unionKeyframes: union_keyframes,
  }
}
