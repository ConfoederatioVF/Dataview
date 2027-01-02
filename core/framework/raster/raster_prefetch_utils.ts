import type { DataFormat, DecodedRaster } from '@/framework/geopng/types'
import { interpolateRasters } from '@/framework/geopng/interpolate'
import { buildCategoricalMorphPlanAsync, buildPhaseMorphPlanAsync, getCachedMorphPlan } from '@/framework/geopng/morph_client'
import { evaluateCategoricalMorphRaster, evaluateNearestCategoricalFallback, evaluatePhaseMorphRaster } from '@/framework/geopng/spatial_transition_morph'
import { fetchRasterKeyframe } from './raster_fetch_utils'

export interface MorphPlanBuildContext {
  activeLayerIdRef: React.MutableRefObject<string | null>
  cache: Map<string, DecodedRaster>
  interpMode: string
  layerPixelOffset: any
  morphPlanKey: string
  nextYear: number
  onMorphPlanReady: () => void
  prevYear: number
  requestedLayerId: string
  signal: AbortSignal
}

export interface UpcomingPrefetchContext {
  activeLayerIdRef: React.MutableRefObject<string | null>
  avgDecodeMsRef: React.MutableRefObject<number>
  cache: Map<string, DecodedRaster>
  canBeUninhabited: boolean
  displayedYearRef: React.MutableRefObject<number | null>
  effectiveFormat: DataFormat
  effectiveSelectors: Record<string, string | string[]>
  hasSelectors: boolean
  inFlightFetchesCountRef: React.MutableRefObject<number>
  interpMode: string
  isDensePlayback: boolean
  isHeadlessExport: boolean
  isPlaying: boolean
  latestIsPlayingRef: React.MutableRefObject<boolean>
  latestSelPartRef: React.MutableRefObject<string>
  latestTimelineYearRef: React.MutableRefObject<number>
  layerPixelOffset: any
  layerThreshold: number | undefined
  onApplyPrefetched: (arg0_fetched: DecodedRaster, arg1_year: number, arg2_key: string, arg3_layer_id: string) => void
  poKey: string
  prefetchInFlightRef: React.MutableRefObject<Set<string>>
  requestedLayerId: string
  selPart: string
  signal?: AbortSignal
  upcomingKeys: string[]
  upcomingYears: number[]
  years: number[]
}

export interface InterpolatedDisplayContext {
  activeLayer: any
  activeLayerId: string | null
  currentInterpYearsRef: React.MutableRefObject<{ next_year: number; prev_year: number } | null>
  displayedYearRef: React.MutableRefObject<number | null>
  interpBufferRef: React.MutableRefObject<Float32Array | null>
  isPlaying: boolean
  lastInterpPairRef: React.MutableRefObject<{ a: DecodedRaster | null; b: DecodedRaster | null; t: number } | null>
  lastInterpRasterRef: React.MutableRefObject<DecodedRaster | null>
  lastInterpTsRef: React.MutableRefObject<number>
  morphPlanVersion: number
  rasterA: DecodedRaster
  rasterB: DecodedRaster
  timelineYear: number
}

/**
 * Evaluates linear or SDF-morphed raster interpolation between bounding keyframes `rasterA` and `rasterB`,
 * caching intermediate Float32 buffers and respecting playback throttling.
 *
 * @param {InterpolatedDisplayContext} arg0_ctx
 *
 * @returns {{ displayRaster: DecodedRaster; isMorphPending: boolean }}
 */
export function evaluateInterpolatedDisplayRaster (
  arg0_ctx: InterpolatedDisplayContext
): { displayRaster: DecodedRaster; isMorphPending: boolean } {
  //Convert from parameters
  let ctx = arg0_ctx
  let active_layer = ctx.activeLayer
  let active_layer_id = ctx.activeLayerId
  let is_playing = ctx.isPlaying
  let morph_plan_version = ctx.morphPlanVersion
  let raster_a = ctx.rasterA
  let raster_b = ctx.rasterB
  let timeline_year = ctx.timelineYear

  //Declare local instance variables
  let is_morph_pending = false
  let years = active_layer?.available_years || (active_layer as any)?.years || []
  let p_yr = years[0]
  let n_yr = years[years.length - 1]

  //Function body
  for (let i = 0; i < years.length; i++) {
    if (years[i] <= timeline_year)
      p_yr = years[i]
    if (years[i] >= timeline_year) {
      n_yr = years[i]
      break
    }
  }

  if (
    p_yr === n_yr ||
    timeline_year <= p_yr ||
    timeline_year >= n_yr ||
    !ctx.currentInterpYearsRef.current ||
    ctx.currentInterpYearsRef.current.prev_year !== p_yr ||
    ctx.currentInterpYearsRef.current.next_year !== n_yr
  )
    return { displayRaster: raster_a, isMorphPending: false }

  let t = (timeline_year - p_yr)/(n_yr - p_yr)
  let interp_mode = active_layer?.interpolation || 'linear'
  let morph_plan_key = `${active_layer_id}:${interp_mode}:${p_yr}:${n_yr}:${raster_a.width}x${raster_a.height}`
  let cached_morph = (interp_mode === 'phase_sdf' || interp_mode === 'categorical_sdf')
    ? getCachedMorphPlan(morph_plan_key)
    : null
  if ((interp_mode === 'phase_sdf' || interp_mode === 'categorical_sdf') && !cached_morph)
    is_morph_pending = true

  let last_interp = ctx.lastInterpPairRef.current
  let same_dims = raster_a.width === raster_b.width && raster_a.height === raster_b.height
  let t_diff_threshold = is_playing ? 0.05 : 0.0001
  let now_interp_ms = performance.now()
  let within_play_throttle = Boolean(is_playing && (now_interp_ms - ctx.lastInterpTsRef.current) < 40)

  if (!same_dims)
    return { displayRaster: raster_a, isMorphPending: is_morph_pending }

  if (
    last_interp &&
    last_interp.a === raster_a &&
    last_interp.b === raster_b &&
    (last_interp as any).morphVersion === morph_plan_version &&
    (Math.abs(last_interp.t - t) < t_diff_threshold || within_play_throttle) &&
    ctx.lastInterpRasterRef.current
  ) {
    ctx.displayedYearRef.current = p_yr + last_interp.t*(n_yr - p_yr)
    return { displayRaster: ctx.lastInterpRasterRef.current, isMorphPending: is_morph_pending }
  }

  ctx.lastInterpTsRef.current = now_interp_ms
  let req_len = raster_a.width*raster_a.height
  if (!ctx.interpBufferRef.current || ctx.interpBufferRef.current.length !== req_len)
    ctx.interpBufferRef.current = new Float32Array(req_len)

  let display_raster: DecodedRaster
  if (interp_mode === 'phase_sdf' && cached_morph && cached_morph.kind === 'phase_sdf') {
    display_raster = evaluatePhaseMorphRaster(raster_a, raster_b, cached_morph, t, ctx.interpBufferRef.current)
    ;(display_raster as any).isInterpolated = true
  } else if (interp_mode === 'categorical_sdf') {
    if (cached_morph && cached_morph.kind === 'categorical_sdf') {
      display_raster = evaluateCategoricalMorphRaster(raster_a, raster_b, cached_morph, t, ctx.interpBufferRef.current)
      ;(display_raster as any).isInterpolated = true
    } else {
      display_raster = evaluateNearestCategoricalFallback(raster_a, raster_b, t)
    }
  } else {
    let filter_uninhabited = !active_layer?.can_be_uninhabited
    display_raster = interpolateRasters(raster_a, raster_b, t, filter_uninhabited, ctx.interpBufferRef.current)
    ;(display_raster as any).isInterpolated = true
  }

  if (raster_a.fullWidth && raster_a.fullHeight) {
    display_raster.fullWidth = raster_a.fullWidth
    display_raster.fullHeight = raster_a.fullHeight
    display_raster.isLodPreview = Boolean(raster_a.isLodPreview)
  }
  ctx.displayedYearRef.current = timeline_year
  ctx.lastInterpPairRef.current = { a: raster_a, b: raster_b, morphVersion: morph_plan_version, t } as any
  ctx.lastInterpRasterRef.current = display_raster

  //Return statement
  return { displayRaster: display_raster, isMorphPending: is_morph_pending }
}


/**
 * Triggers asynchronous phase_sdf or categorical_sdf morph plan construction for matching-dimension pairs.
 *
 * @param {DecodedRaster} arg0_a
 * @param {DecodedRaster} arg1_b
 * @param {MorphPlanBuildContext} arg2_ctx
 *
 * @returns {void}
 */
export function buildMorphPlanIfNeeded (
  arg0_a: DecodedRaster,
  arg1_b: DecodedRaster,
  arg2_ctx: MorphPlanBuildContext
): void {
  //Convert from parameters
  let ctx = arg2_ctx
  let r_a = arg0_a
  let r_b = arg1_b

  //Guard clauses
  if (r_a.width !== r_b.width || r_a.height !== r_b.height)
    return
  if (ctx.interpMode !== 'phase_sdf' && ctx.interpMode !== 'categorical_sdf')
    return

  //Declare local instance variables
  let sized_mp_key = `${ctx.morphPlanKey}:${r_a.width}x${r_a.height}`

  if (getCachedMorphPlan(sized_mp_key))
    return

  //Function body
  if (ctx.interpMode === 'phase_sdf') {
    buildPhaseMorphPlanAsync(sized_mp_key, r_a.data, r_b.data, r_a.width, r_a.height)
      .then(() => {
        if (!ctx.signal.aborted && ctx.activeLayerIdRef.current === ctx.requestedLayerId)
          ctx.onMorphPlanReady()
      })
      .catch(() => {})
  } else if (ctx.interpMode === 'categorical_sdf') {
    let land_lod: '0' | 'full' = r_a.isLodPreview ? '0' : 'full'
    Promise.all([
      fetchRasterKeyframe('land_surface', ctx.prevYear, {}, 'float32_preserve_zero', ctx.cache, false, ctx.layerPixelOffset, ctx.signal, true, undefined, land_lod),
      fetchRasterKeyframe('land_surface', ctx.nextYear, {}, 'float32_preserve_zero', ctx.cache, false, ctx.layerPixelOffset, ctx.signal, true, undefined, land_lod),
    ])
      .then(([arg0_land0, arg1_land1]) => {
        if (!arg0_land0 || !arg1_land1 || ctx.signal.aborted)
          return
        if (arg0_land0.width !== r_a.width || arg1_land1.width !== r_a.width)
          return
        return buildCategoricalMorphPlanAsync(
          sized_mp_key,
          r_a.data,
          r_b.data,
          arg0_land0.data,
          arg1_land1.data,
          r_a.width,
          r_a.height
        )
      })
      .then((arg0_plan) => {
        if (arg0_plan && !ctx.signal.aborted && ctx.activeLayerIdRef.current === ctx.requestedLayerId)
          ctx.onMorphPlanReady()
      })
      .catch(() => {})
  }
}


/**
 * Schedules idle-time lookahead prefetch of upcoming raster keyframes after the primary frame completes.
 *
 * @param {UpcomingPrefetchContext} arg0_ctx
 *
 * @returns {void}
 */
export function scheduleUpcomingPrefetch (arg0_ctx: UpcomingPrefetchContext): void {
  //Convert from parameters
  let ctx = arg0_ctx

  //Guard clauses
  if (ctx.isHeadlessExport || ctx.isPlaying || ctx.upcomingYears.length === 0)
    return
  if (ctx.activeLayerIdRef.current !== ctx.requestedLayerId || ctx.latestSelPartRef.current !== ctx.selPart)
    return

  //Function body
  for (let i = 0; i < ctx.upcomingYears.length; i++) {
    let future_year = ctx.upcomingYears[i]
    let future_key = ctx.upcomingKeys[i]
    let future_lod_key = `${future_key}:lod0`
    if (
      ctx.cache.has(future_key) ||
      ctx.cache.has(future_lod_key) ||
      ctx.prefetchInFlightRef.current.has(future_key)
    )
      continue
    if ((ctx.inFlightFetchesCountRef.current + ctx.prefetchInFlightRef.current.size) >= 2)
      break

    let runPrefetch = () => {
      if (
        ctx.activeLayerIdRef.current !== ctx.requestedLayerId ||
        ctx.latestSelPartRef.current !== ctx.selPart ||
        ctx.cache.has(future_key) ||
        ctx.cache.has(future_lod_key) ||
        ctx.prefetchInFlightRef.current.has(future_key)
      )
        return
      ctx.prefetchInFlightRef.current.add(future_key)
      let pf_t0 = performance.now()
      fetchRasterKeyframe(
        ctx.requestedLayerId, future_year, ctx.effectiveSelectors, ctx.effectiveFormat, ctx.cache,
        ctx.hasSelectors, ctx.layerPixelOffset, ctx.signal, ctx.canBeUninhabited, ctx.layerThreshold, 'full', false, 'low'
      )
        .then((arg0_fetched) => {
          let dt_ms = Math.max(5, performance.now() - pf_t0)
          ctx.avgDecodeMsRef.current = ctx.avgDecodeMsRef.current*0.7 + dt_ms*0.3
          if (!arg0_fetched || ctx.activeLayerIdRef.current !== ctx.requestedLayerId || ctx.latestSelPartRef.current !== ctx.selPart)
            return
          if (ctx.latestIsPlayingRef.current && future_year <= ctx.latestTimelineYearRef.current + 0.5) {
            let disp_yr = ctx.displayedYearRef.current ?? -Infinity
            if (future_year > disp_yr)
              ctx.onApplyPrefetched(arg0_fetched, future_year, future_key, ctx.requestedLayerId)
          }
          if (ctx.interpMode !== 'phase_sdf' || ctx.isDensePlayback)
            return
          let prev_pf_idx = ctx.years.indexOf(future_year) - 1
          if (prev_pf_idx >= 0) {
            let py = ctx.years[prev_pf_idx]
            let pk = ctx.hasSelectors && ctx.selPart.length > 0
              ? `${ctx.requestedLayerId}:${ctx.selPart}:${py}:${ctx.effectiveFormat}:${ctx.poKey}`
              : `${ctx.requestedLayerId}:${py}:${ctx.effectiveFormat}:${ctx.poKey}`
            let prev_r = ctx.cache.get(pk)
            let mp_key = `${ctx.requestedLayerId}:phase_sdf:${py}:${future_year}`
            if (prev_r && prev_r.width === arg0_fetched.width && prev_r.height === arg0_fetched.height && !getCachedMorphPlan(mp_key))
              buildPhaseMorphPlanAsync(mp_key, prev_r.data, arg0_fetched.data, prev_r.width, prev_r.height).catch(() => {})
          }
        })
        .catch(() => {})
        .finally(() => {
          ctx.prefetchInFlightRef.current.delete(future_key)
        })
    }

    if (ctx.isPlaying) {
      runPrefetch()
    } else {
      let schedule_idle = (window as any).requestIdleCallback
        ? (arg0_cb: () => void) => (window as any).requestIdleCallback(arg0_cb, { timeout: 600 })
        : (arg0_cb: () => void) => setTimeout(arg0_cb, 150)
      schedule_idle(runPrefetch)
    }
  }
}
