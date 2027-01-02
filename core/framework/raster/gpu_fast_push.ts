import { getPixelOffset } from '@config'
import type { BoundsMode, ColorPalette, DataFormat, DecodedRaster, ProjectionType, ScaleType } from '@framework/geopng/types.ts'
import { applyLayerLegend, getActiveLayerMidpoint } from '@framework/raster/legend_utils.ts'
import {
  fetchLandMaskAsync,
  getCachedLandMaskSync,
  resolveLandMaskLayerId,
  shouldApplyContinuousLandMask,
  type LandMaskData,
} from '@framework/raster/land_mask_client.ts'
import { resolveMonthlyExactKeyframeYear } from '@framework/raster/monthly_keyframe_utils.ts'
import { cullRasterCache, fetchRasterKeyframe } from '@framework/raster/raster_fetch_utils.ts'
import { UfDate } from '@framework/utils/uf_date.ts'
import type { ParsedDataLayer } from '@server/layer_parser.ts'

export interface FastGpuLayerOverride {
  bounds: [number, number, number, number]
  breaks: number[]
  categories: any
  colorPalette: ColorPalette
  displayedYear: number
  invertPalette: boolean
  landMask: LandMaskData | null
  landOpacity: number
  layerId: string
  legendType: string
  logSigma: number
  maxVal: number
  midpoint: number | undefined
  minVal: number
  nonLandOpacity: number
  projection: ProjectionType
  raster: DecodedRaster
  scaleType: ScaleType
}

export interface FastSelectTarget {
  cacheKey: string
  canBeUninhabited: boolean
  effectiveFormat: DataFormat
  effectiveSelectors: Record<string, string | string[]>
  hasSelectors: boolean
  pixelOffset: any
  primaryYear: number
  threshold: number | undefined
}

export interface GpuFastPushOptions {
  absoluteBreaks: string
  boundsMode: BoundsMode
  displayedYear: number
  landOpacityOverride?: number
  layer: ParsedDataLayer
  nonLandOpacityOverride?: number
  percentileList: string
  projection: ProjectionType
  raster: DecodedRaster
  selectors: Record<string, string | string[]>
}

let active_fast_gpu_override: FastGpuLayerOverride | null = null

/**
 * Clears any pending fast-pushed GPU override without mutating the currently displayed Deck.gl layer,
 * ensuring timelapse playback or timeline scrubs immediately take full ownership of WebGL2 frames.
 *
 * @returns {void}
 */
export function clearActiveFastGpuOverride (): void {
  //Function body
  active_fast_gpu_override = null
}


/**
 * Clears the live GpuNumericRasterLayer directly on Deck.gl when switching to a basemap/vector layer.
 *
 * @returns {boolean}
 */
export function clearRasterDirectFromDeck (): boolean {
  //Function body
  active_fast_gpu_override = null

  //Guard clauses
  if (typeof window === 'undefined')
    return false

  //Declare local instance variables
  let deck_inst = (window as any).deck?.deck || (window as any).deck
  let layers = deck_inst?.props?.layers

  if (!deck_inst || !Array.isArray(layers))
    return false

  let idx = layers.findIndex((arg0_l: any) => arg0_l && typeof arg0_l.id === 'string' && arg0_l.id.startsWith('geopng-raster-'))
  if (idx === -1)
    return false

  let existing = layers[idx]
  if (existing?.constructor?.layerName !== 'GpuNumericRasterLayer' || typeof existing.clone !== 'function')
    return false

  ;(window as any).__lastFastPushedRaster = null
  let next_layers = layers.slice()
  next_layers[idx] = existing.clone({
    pickable: false,
    raster: null,
    rasterData: null,
    rasterHeight: 0,
    rasterWidth: 0,
    visible: true,
  })
  deck_inst.setProps({ layers: next_layers })
  if (typeof deck_inst.redraw === 'function')
    deck_inst.redraw('raster-fast-clear')

  //Return statement
  return true
}


/**
 * Returns the active fast-pushed GPU override if React has not yet committed the matching layer and raster,
 * preventing stale pre-transition React renders from reverting the canvas to a previous layer.
 *
 * @param {string | null | undefined} arg0_react_layer_id
 * @param {DecodedRaster | null | undefined} arg1_react_raster
 * @param {ProjectionType} arg2_projection
 * @param {boolean} [arg3_is_playing=false]
 *
 * @returns {FastGpuLayerOverride | null}
 */
export function getActiveFastGpuOverride (
  arg0_react_layer_id: string | null | undefined,
  arg1_react_raster: DecodedRaster | null | undefined,
  arg2_projection: ProjectionType,
  arg3_is_playing?: boolean
): FastGpuLayerOverride | null {
  //Convert from parameters
  let is_playing = Boolean(arg3_is_playing)
  let projection = arg2_projection
  let react_layer_id = arg0_react_layer_id
  let react_raster = arg1_react_raster

  //Guard clauses
  if (!active_fast_gpu_override)
    return null
  if (is_playing) {
    active_fast_gpu_override = null
    return null
  }
  if (active_fast_gpu_override.projection !== projection) {
    active_fast_gpu_override = null
    return null
  }
  if (react_layer_id === active_fast_gpu_override.layerId && react_raster === active_fast_gpu_override.raster) {
    active_fast_gpu_override = null
    return null
  }

  //Return statement
  return active_fast_gpu_override
}


/**
 * Computes exact colour bounds matching useAppRasterBounds for an immediate GPU shader push.
 *
 * @param {DecodedRaster} arg0_raster
 * @param {BoundsMode} arg1_bounds_mode
 * @param {string} arg2_percentile_list
 * @param {string} arg3_absolute_breaks
 * @param {number | undefined} arg4_midpoint
 *
 * @returns {{ breaks: number[]; maxVal: number; minVal: number }}
 */
function resolveFastBounds (
  arg0_raster: DecodedRaster,
  arg1_bounds_mode: BoundsMode,
  arg2_percentile_list: string,
  arg3_absolute_breaks: string,
  arg4_midpoint: number | undefined
): { breaks: number[]; maxVal: number; minVal: number } {
  //Convert from parameters
  let absolute_breaks = arg3_absolute_breaks
  let bounds_mode = arg1_bounds_mode
  let midpoint = arg4_midpoint
  let percentile_list = arg2_percentile_list
  let r = arg0_raster

  //Function body
  if (bounds_mode === 'Percentile' && r.percentiles101 && r.percentiles101.length >= 101) {
    let parts = percentile_list
      .split(',')
      .map((arg0_s) => parseFloat(arg0_s.trim()))
      .filter((arg0_n) => !Number.isNaN(arg0_n))
      .map((arg0_p) => arg0_p/100)

    if (parts.length > 0) {
      let p101 = r.percentiles101
      let q_breaks = parts.map((arg0_p) => {
        let clamped = Math.max(0, Math.min(100, arg0_p*100))
        let lo = Math.floor(clamped)
        let hi = Math.min(100, Math.ceil(clamped))
        let frac = clamped - lo
        return p101[lo] + frac*(p101[hi] - p101[lo])
      })
      let p_max = Math.max(...q_breaks)
      let p_min = Math.min(...q_breaks)
      if (midpoint === 0) {
        let abs_max = Math.max(Math.abs(p_min), Math.abs(p_max)) || 1
        return { breaks: q_breaks, maxVal: abs_max, minVal: -abs_max }
      }
      return { breaks: q_breaks, maxVal: p_max, minVal: p_min }
    }
  } else if (bounds_mode === 'Absolute') {
    let parts = absolute_breaks
      .split(',')
      .map((arg0_s) => parseFloat(arg0_s.trim()))
      .filter((arg0_n) => !Number.isNaN(arg0_n))
      .sort((arg0_a, arg1_b) => arg0_a - arg1_b)
    if (parts.length >= 2)
      return { breaks: parts, maxVal: parts[parts.length - 1], minVal: parts[0] }
  }

  let base_min = Number.isFinite(r.min) ? r.min : 0
  let base_max = Number.isFinite(r.max) ? r.max : 1
  if (midpoint === 0) {
    let abs_max = Math.max(Math.abs(base_min), Math.abs(base_max)) || 1
    return { breaks: [], maxVal: abs_max, minVal: -abs_max }
  }

  //Return statement
  return { breaks: [], maxVal: base_max, minVal: base_min }
}


/**
 * Resolves exact keyframe year, selectors, encoding, and cache key for a fast non-interpolated layer selection.
 *
 * @param {ParsedDataLayer} arg0_layer
 * @param {Record<string, string | string[]>} arg1_selectors
 * @param {number} arg2_timeline_year
 * @param {DataFormat} arg3_fallback_format
 * @param {boolean} arg4_snap_to_keyframes
 * @param {boolean} arg5_sync_month
 *
 * @returns {FastSelectTarget | null}
 */
export function resolveFastSelectTarget (
  arg0_layer: ParsedDataLayer,
  arg1_selectors: Record<string, string | string[]>,
  arg2_timeline_year: number,
  arg3_fallback_format: DataFormat,
  arg4_snap_to_keyframes: boolean,
  arg5_sync_month: boolean
): FastSelectTarget | null {
  //Convert from parameters
  let fallback_fmt = arg3_fallback_format
  let layer = arg0_layer
  let selectors = arg1_selectors
  let snap = arg4_snap_to_keyframes
  let sync_month = arg5_sync_month
  let ty = arg2_timeline_year

  //Declare local instance variables
  let years = layer.available_years || (layer as any).years

  //Guard clauses
  if (!years || years.length === 0)
    return null

  //Function body
  let eff_fmt: DataFormat = (layer.encoding as DataFormat) || (layer as any).format || fallback_fmt
  let eff_sels: Record<string, string | string[]> = {}
  let has_sels = Boolean(layer.variable_selectors && Object.keys(layer.variable_selectors).length > 0)

  if (has_sels && layer.variable_selectors) {
    let vk = Object.keys(layer.variable_selectors)
    for (let i = 0; i < vk.length; i++) {
      let sk = vk[i]
      let sd = layer.variable_selectors[sk]
      let ok = Object.keys(sd.options || {})
      let rv = selectors[sk]
      let cv = Array.isArray(rv) ? rv : [rv || ok[0] || '']
      let vv = cv.filter((arg0_v) => sd.options[arg0_v])
      if (vv.length === 0 && ok.length > 0)
        vv = [ok[0]]
      eff_sels[sk] = vv
    }
    if (sync_month && layer.sync_month_with_timeline && layer.variable_selectors.month) {
      let pd = UfDate.fromFractionalYear(ty)
      let ms = String(Math.max(1, Math.min(12, pd.month))).padStart(2, '0')
      if (layer.variable_selectors.month.options?.[ms])
        eff_sels.month = [ms]
    }
  }

  let exact_monthly_y = resolveMonthlyExactKeyframeYear(layer, eff_sels, ty, years)
  let prev_y = years[0]
  let next_y = years[years.length - 1]
  if (exact_monthly_y !== null) {
    prev_y = exact_monthly_y
    next_y = exact_monthly_y
  } else {
    for (let i = 0; i < years.length; i++) {
      if (years[i] <= ty)
        prev_y = years[i]
      if (years[i] >= ty) {
        next_y = years[i]
        break
      }
    }
  }
  let is_interp = exact_monthly_y === null && !snap && prev_y !== next_y && ty > prev_y && ty < next_y
  if (is_interp)
    return null

  let primary_y = prev_y
  if (exact_monthly_y !== null) {
    primary_y = exact_monthly_y
  } else if (snap) {
    primary_y = Math.abs(ty - prev_y) <= Math.abs(ty - next_y) ? prev_y : next_y
  }

  let po = layer.pixel_offset
  let po_k = typeof po === 'number'
    ? `po${po}`
    : (po && typeof po === 'object' && po.covariate ? `po${po.y || 0}_${po.covariate}` : 'po0')
  let sp = has_sels
    ? Object.keys(eff_sels).sort().map((arg0_k) => {
      let v = eff_sels[arg0_k]
      return `${arg0_k}=${Array.isArray(v) ? v.slice().sort().join(',') : v}`
    }).join(':')
    : ''
  let ck = has_sels && sp.length > 0
    ? `${layer.id}:${sp}:${primary_y}:${eff_fmt}:${po_k}`
    : `${layer.id}:${primary_y}:${eff_fmt}:${po_k}`

  //Return statement
  return {
    cacheKey: ck,
    canBeUninhabited: Boolean(layer.can_be_uninhabited),
    effectiveFormat: eff_fmt,
    effectiveSelectors: eff_sels,
    hasSelectors: has_sels,
    pixelOffset: po,
    primaryYear: primary_y,
    threshold: layer.threshold,
  }
}


/**
 * Pushes a decoded numeric raster directly onto the live Deck.gl GpuNumericRasterLayer and executes
 * an immediate WebGL2 redraw without waiting for React UI chrome reconciliation.
 *
 * @param {GpuFastPushOptions} arg0_options
 *
 * @returns {boolean}
 */
export function pushRasterDirectToDeck (arg0_options: GpuFastPushOptions): boolean {
  //Convert from parameters
  let options = arg0_options
  let layer = options.layer
  let raster = options.raster

  //Guard clauses
  if (typeof window === 'undefined' || !layer || !raster || raster.width <= 0 || raster.height <= 0)
    return false

  //Declare local instance variables
  let deck_inst = (window as any).deck?.deck || (window as any).deck
  let layers = deck_inst?.props?.layers

  if (!deck_inst || !Array.isArray(layers))
    return false

  let idx = layers.findIndex((arg0_l: any) => arg0_l && typeof arg0_l.id === 'string' && arg0_l.id.startsWith('geopng-raster-'))
  if (idx === -1)
    return false

  let existing = layers[idx]
  if (existing?.constructor?.layerName !== 'GpuNumericRasterLayer' || typeof existing.clone !== 'function')
    return false

  //Function body
  let color_palette: ColorPalette = 'Plasma'
  let invert_palette = false
  let log_sigma = 1.0
  let scale_type: ScaleType = 'pseudo-log'

  applyLayerLegend(
    layer,
    options.selectors,
    (arg0_p) => { color_palette = arg0_p },
    (arg0_inv) => { invert_palette = arg0_inv },
    (arg0_s) => { scale_type = arg0_s },
    () => {},
    () => {},
    (arg0_sig) => { log_sigma = arg0_sig }
  )

  let midpoint = getActiveLayerMidpoint(layer, options.selectors)
  let { breaks, maxVal, minVal } = resolveFastBounds(
    raster,
    options.boundsMode,
    options.percentileList,
    options.absoluteBreaks,
    midpoint
  )
  let full_h = raster.fullHeight || raster.height
  let pixel_offset = getPixelOffset(options.projection)
  let offset = pixel_offset*(180/full_h)
  let target_south = -90 + offset
  let target_north = 90 + offset
  let prev_bounds = existing.props?.bounds
  let bounds: [number, number, number, number] =
    Array.isArray(prev_bounds) &&
    prev_bounds.length === 4 &&
    prev_bounds[0] === -180 &&
    prev_bounds[1] === target_south &&
    prev_bounds[2] === 180 &&
    prev_bounds[3] === target_north
      ? (prev_bounds as [number, number, number, number])
      : [-180, target_south, 180, target_north]

  let effective_land_op = (options.landOpacityOverride !== undefined && Number.isFinite(options.landOpacityOverride))
    ? Math.max(0, Math.min(1, options.landOpacityOverride))
    : 1.0
  let effective_non_land_op = (options.nonLandOpacityOverride !== undefined && Number.isFinite(options.nonLandOpacityOverride))
    ? Math.max(0, Math.min(1, options.nonLandOpacityOverride))
    : (layer.non_land_opacity !== undefined ? layer.non_land_opacity : 1.0)
  let mask_layer_id = shouldApplyContinuousLandMask(layer, effective_non_land_op) ? resolveLandMaskLayerId(layer) : null
  let cached_land_mask = mask_layer_id ? getCachedLandMaskSync(mask_layer_id, options.displayedYear) : null

  active_fast_gpu_override = {
    bounds,
    breaks,
    categories: layer.legend?.categories,
    colorPalette: color_palette,
    displayedYear: options.displayedYear,
    invertPalette: invert_palette,
    landMask: cached_land_mask,
    landOpacity: effective_land_op,
    layerId: layer.id,
    legendType: layer.legend?.type || '',
    logSigma: log_sigma,
    maxVal,
    midpoint,
    minVal,
    nonLandOpacity: effective_non_land_op,
    projection: options.projection,
    raster,
    scaleType: scale_type,
  }

  ;(window as any).__lastFastPushedRaster = raster
  ;(window as any).__rasterDisplayedYear = options.displayedYear
  ;(window as any).__rasterFullResReady = Boolean(!raster.isLodPreview)
  ;(window as any).__rasterHeight = raster.height
  ;(window as any).__rasterLayerId = layer.id
  ;(window as any).__rasterLoadedLayerId = layer.id
  ;(window as any).__rasterLoading = false
  ;(window as any).__rasterWidth = raster.width

  let next_layers = layers.slice()
  next_layers[idx] = existing.clone({
    activeCountries: null,
    bounds,
    breaks,
    categories: layer.legend?.categories,
    colorPalette: color_palette,
    invertPalette: invert_palette,
    isolatedCategoryIds: [],
    landMask: cached_land_mask,
    landOpacity: effective_land_op,
    legendType: layer.legend?.type || '',
    logSigma: log_sigma,
    maxVal,
    midpoint,
    minVal,
    nonLandOpacity: effective_non_land_op,
    pickable: true,
    raster,
    rasterHeight: raster.height,
    rasterWidth: raster.width,
    scaleType: scale_type,
    visible: true,
  })

  deck_inst.setProps({ layers: next_layers })
  if (typeof deck_inst.redraw === 'function')
    deck_inst.redraw('raster-fast-push')

  //Return statement
  return true
}


export interface FastLayerSelectionContext {
  absoluteBreaks: string
  boundsMode: BoundsMode
  cache: Map<string, DecodedRaster>
  commitReact: () => void
  dataFormat: DataFormat
  isCurrentToken: () => boolean
  isPlaying: () => boolean
  landOpacityByLayer?: Record<string, number>
  layer: ParsedDataLayer
  nonLandOpacityByLayer?: Record<string, number>
  onCommitRaster: (arg0_raster: DecodedRaster, arg1_with_react: boolean) => void
  onFullHydrationDone: (arg0_key: string) => void
  onStartFastPush: (arg0_layer_id: string, arg1_key: string, arg2_year: number, arg3_is_lod: boolean) => void
  onStopPending: () => void
  percentileList: string
  projection: ProjectionType
  selectors: Record<string, string | string[]>
  snapToKeyframes: boolean
  syncMonthWithTimeline: boolean
  timelineYear: number
}

/**
 * Orchestrates the zero-stall direct-to-GPU raster switch: resolves target keyframe, fetches/reads
 * compact binary LOD0 without main-thread contention, pushes straight to WebGL2, then reconciles
 * React UI chrome and hydrates exact full-resolution 4K data on the following frame.
 *
 * @param {FastLayerSelectionContext} arg0_ctx
 *
 * @returns {boolean}
 */
export function executeFastLayerSelection (arg0_ctx: FastLayerSelectionContext): boolean {
  //Convert from parameters
  let ctx = arg0_ctx
  let target_layer = ctx.layer

  //Declare local instance variables
  let resolved = resolveFastSelectTarget(
    target_layer,
    ctx.selectors,
    ctx.timelineYear,
    ctx.dataFormat,
    ctx.snapToKeyframes,
    ctx.syncMonthWithTimeline
  )

  //Guard clauses
  if (!resolved)
    return false

  //Function body
  let {
    cacheKey: ck,
    canBeUninhabited: can_un,
    effectiveFormat: eff_fmt,
    effectiveSelectors: eff_sels,
    hasSelectors: has_sels,
    pixelOffset: po,
    primaryYear: primary_y,
    threshold: thr,
  } = resolved

  let land_op_override = (
    ctx.landOpacityByLayer &&
    ctx.landOpacityByLayer[target_layer.id] !== undefined
  )
    ? ctx.landOpacityByLayer[target_layer.id]
    : undefined
  let non_land_op_override = (
    typeof target_layer.non_land_opacity === 'number' &&
    Number.isFinite(target_layer.non_land_opacity) &&
    ctx.nonLandOpacityByLayer &&
    ctx.nonLandOpacityByLayer[target_layer.id] !== undefined
  )
    ? ctx.nonLandOpacityByLayer[target_layer.id]
    : undefined

  if (shouldApplyContinuousLandMask(target_layer, non_land_op_override)) {
    let mask_layer_id = resolveLandMaskLayerId(target_layer)
    if (mask_layer_id && !getCachedLandMaskSync(mask_layer_id, primary_y))
      void fetchLandMaskAsync(mask_layer_id, primary_y)
  }

  let applyFastAndReconcile = (arg0_r: DecodedRaster) => {
    if (!ctx.isCurrentToken())
      return
    ctx.onStartFastPush(target_layer.id, ck, primary_y, Boolean(arg0_r.isLodPreview))

    let pushed = pushRasterDirectToDeck({
      absoluteBreaks: ctx.absoluteBreaks,
      boundsMode: ctx.boundsMode,
      displayedYear: primary_y,
      landOpacityOverride: land_op_override,
      layer: target_layer,
      nonLandOpacityOverride: non_land_op_override,
      percentileList: ctx.percentileList,
      projection: ctx.projection,
      raster: arg0_r,
      selectors: eff_sels,
    })

    let reconcileReact = () => {
      if (!ctx.isCurrentToken())
        return
      ctx.onStopPending()
      ctx.onCommitRaster(arg0_r, true)

      //Stage 2: Seamlessly hydrate exact full-resolution 4320x2160 Float32 after LOD0 presents
      if (arg0_r.isLodPreview && !ctx.isPlaying()) {
        void fetchRasterKeyframe(
          target_layer.id, primary_y, eff_sels, eff_fmt, ctx.cache,
          has_sels, po, undefined, can_un, thr, 'full'
        ).then((arg0_full) => {
          ctx.onFullHydrationDone(ck)
          if (!arg0_full || !ctx.isCurrentToken() || ctx.isPlaying())
            return
          pushRasterDirectToDeck({
            absoluteBreaks: ctx.absoluteBreaks,
            boundsMode: ctx.boundsMode,
            displayedYear: primary_y,
            landOpacityOverride: land_op_override,
            layer: target_layer,
            nonLandOpacityOverride: non_land_op_override,
            percentileList: ctx.percentileList,
            projection: ctx.projection,
            raster: arg0_full,
            selectors: eff_sels,
          })
          ctx.onCommitRaster(arg0_full, false)
          cullRasterCache(ctx.cache, [ck], false)
        }).catch(() => {
          ctx.onFullHydrationDone(ck)
        })
      }
    }

    if (pushed)
      requestAnimationFrame(reconcileReact)
    else
      reconcileReact()
  }

  let cached_full = ctx.cache.get(ck)
  if (cached_full) {
    applyFastAndReconcile(cached_full)
    return true
  }

  let fell_back = false
  let fallback_timer = setTimeout(() => {
    if (!ctx.isCurrentToken() || fell_back)
      return
    fell_back = true
    ctx.onStopPending()
    ctx.commitReact()
  }, 600)

  void fetchRasterKeyframe(
    target_layer.id, primary_y, eff_sels, eff_fmt, ctx.cache,
    has_sels, po, undefined, can_un, thr, 'full', true
  ).then((arg0_full) => {
    clearTimeout(fallback_timer)
    if (!ctx.isCurrentToken())
      return
    if (!arg0_full) {
      if (!fell_back) {
        fell_back = true
        ctx.onStopPending()
        ctx.commitReact()
      }
      return
    }
    if (!fell_back) {
      fell_back = true
      applyFastAndReconcile(arg0_full)
    }
  }).catch(() => {
    clearTimeout(fallback_timer)
    if (ctx.isCurrentToken() && !fell_back) {
      fell_back = true
      ctx.onStopPending()
      ctx.commitReact()
    }
  })

  //Return statement
  return true
}
