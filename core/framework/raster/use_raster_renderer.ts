import React, { useMemo, useRef, useEffect } from 'react'
import {
  ColorPalette,
  DecodedRaster,
  ProjectionType,
  ScaleType,
} from '@framework/geopng/types'
import {
  renderCategoricalRasterToCanvas,
  renderLandSurfaceToCanvas,
  renderRasterToCanvas,
} from '@framework/geopng/palettes'
import { CountryFeature } from '@framework/geopng/polygon_binning'
import { getPixelOffset } from '@config'
import type { LandMaskData } from './land_mask_client'
import type { ParsedDataLayer } from '@server/layer_parser'

export interface UseRasterRendererParams {
  activeCountries: CountryFeature[]
  activeLayer?: ParsedDataLayer | null
  activeLayerId?: string | null
  activeRaster: DecodedRaster | null
  breaks?: number[]
  clipMax?: boolean
  colorPalette: ColorPalette
  countriesMode: boolean
  countryStats?: { max: number; min: number; validCount: number } | null
  excludedCategoryIds?: number[]
  invertPalette: boolean
  isolatedCategoryIds?: number[]
  landMask?: LandMaskData | null
  landOpacity?: number
  logSigma: number
  maxVal: number
  midpoint?: number
  minVal: number
  nonLandOpacity?: number
  projection: ProjectionType
  rasterVersion?: number
  scaleType: ScaleType
  skipCpuCanvas?: boolean
}

export interface UseRasterRendererResult {
  rasterBounds: [number, number, number, number]
  renderedCanvas: HTMLCanvasElement | null
}

/**
 * Custom hook to render decoded raster matrices to GPU-backed Canvas elements with explicit texture release.
 *
 * @param {UseRasterRendererParams} arg0_params
 *
 * @returns {UseRasterRendererResult}
 */
export function useRasterRenderer (arg0_params: UseRasterRendererParams): UseRasterRendererResult {
  //Convert from parameters
  let active_countries = arg0_params.activeCountries
  let active_layer = arg0_params.activeLayer
  let active_layer_id = arg0_params.activeLayerId
  let active_raster = arg0_params.activeRaster
  let breaks = arg0_params.breaks
  let clip_max = Boolean(arg0_params.clipMax)
  let color_palette = arg0_params.colorPalette
  let countries_mode = arg0_params.countriesMode
  let country_stats = arg0_params.countryStats
  let excluded_category_ids = arg0_params.excludedCategoryIds || []
  let invert_palette = arg0_params.invertPalette
  let isolated_category_ids = arg0_params.isolatedCategoryIds || []
  let land_mask = arg0_params.landMask || null
  let land_opacity_override = arg0_params.landOpacity
  let log_sigma = arg0_params.logSigma
  let max_val = arg0_params.maxVal
  let midpoint = arg0_params.midpoint
  let min_val = arg0_params.minVal
  let non_land_opacity_override = arg0_params.nonLandOpacity
  let projection = arg0_params.projection
  let raster_version = arg0_params.rasterVersion
  let scale_type = arg0_params.scaleType
  let skip_cpu_canvas = Boolean(arg0_params.skipCpuCanvas)

  //Declare local instance variables
  let active_canvas_ref = useRef<HTMLCanvasElement | null>(null)
  let canvas_cache_ref = useRef<Map<string, HTMLCanvasElement>>(new Map())
  let effective_active_countries = countries_mode ? active_countries : null
  let effective_country_stats = countries_mode ? country_stats : null
  let prev_bounds_ref = useRef<[number, number, number, number] | null>(null)
  let raster_id_map_ref = useRef<WeakMap<DecodedRaster, number>>(new WeakMap())
  let next_raster_id_ref = useRef<number>(1)

  //Function body
  let result = useMemo(() => {
    //Declare local instance variables
    let canvas: HTMLCanvasElement
    let effective_max: number
    let effective_min: number
    let final_bounds: [number, number, number, number]
    let is_country_isolated: boolean
    let offset: number
    let pixel_height: number
    let pixel_offset: number
    let prev_bounds: [number, number, number, number] | null
    let r = active_raster
    let target_north: number
    let target_south: number

    //Compute exact geographic pixel-offset bounds even before first raster loads so boot GPU mesh matches 4K rasters
    let full_h = r ? (r.fullHeight || r.height) : 2160
    pixel_height = 180/full_h
    pixel_offset = getPixelOffset(projection)
    offset = pixel_offset*pixel_height
    target_south = -90 + offset
    target_north = 90 + offset
    prev_bounds = prev_bounds_ref.current

    if (
      prev_bounds &&
      prev_bounds[0] === -180 &&
      prev_bounds[1] === target_south &&
      prev_bounds[2] === 180 &&
      prev_bounds[3] === target_north
    ) {
      final_bounds = prev_bounds
    } else {
      final_bounds = [-180, target_south, 180, target_north]
      prev_bounds_ref.current = final_bounds
    }

    //Guard clauses
    if (!r) {
      return {
        rasterBounds: final_bounds,
        renderedCanvas: null,
      }
    }

    //Fast path: GPU WebGL2 fragment shader handles colourmapping directly without 4K CPU canvas loops
    let exceeds_gpu_breaks = Boolean(breaks && breaks.length > 32)
    if (skip_cpu_canvas && !exceeds_gpu_breaks) {
      return { rasterBounds: final_bounds, renderedCanvas: null }
    }

    //Function body
    is_country_isolated = Boolean(
      countries_mode &&
        effective_active_countries &&
        effective_active_countries.length > 0 &&
        effective_country_stats &&
        effective_country_stats.validCount > 0 &&
        Number.isFinite(effective_country_stats.min) &&
        Number.isFinite(effective_country_stats.max)
    )

    if (is_country_isolated) {
      effective_max = effective_country_stats!.max
      effective_min = effective_country_stats!.min
      if (midpoint === 0) {
        let abs_max = Math.max(Math.abs(effective_min), Math.abs(effective_max))
        if (abs_max === 0)
          abs_max = 1
        effective_min = -abs_max
        effective_max = abs_max
      }
    } else {
      effective_max = max_val
      effective_min = min_val
    }

    //Cache exact keyframe canvases (skipping reused in-place interpolation buffers) for < 0,05 ms playback replays
    let r_id = raster_id_map_ref.current.get(r)
    if (r_id === undefined) {
      r_id = next_raster_id_ref.current++
      raster_id_map_ref.current.set(r, r_id)
    }
    let breaks_sig = breaks && breaks.length > 0 ? breaks.join(',') : ''
    let exc_sig = excluded_category_ids.length > 0 ? excluded_category_ids.join(',') : ''
    let iso_sig = isolated_category_ids.length > 0 ? isolated_category_ids.join(',') : ''
    let land_mask_sig = land_mask ? land_mask.key : ''
    let land_op = (land_opacity_override !== undefined && Number.isFinite(land_opacity_override))
      ? Math.max(0, Math.min(1, land_opacity_override))
      : 1.0
    let non_land_op = (non_land_opacity_override !== undefined && Number.isFinite(non_land_opacity_override))
      ? Math.max(0, Math.min(1, non_land_opacity_override))
      : (active_layer?.non_land_opacity !== undefined ? active_layer.non_land_opacity : 1.0)
    let can_cache_canvas = !is_country_isolated && !(r as any).isInterpolated
    let canvas_cache_key = can_cache_canvas
      ? `${r_id}:${active_layer_id || ''}:${color_palette}:${invert_palette ? 1 : 0}:${scale_type}:${log_sigma}:${effective_min}:${effective_max}:${midpoint ?? ''}:${clip_max ? 1 : 0}:${iso_sig}:${exc_sig}:${non_land_op}:${land_op}:${land_mask_sig}:${projection}:${breaks_sig}`
      : ''

    let cached_canvas = canvas_cache_key ? canvas_cache_ref.current.get(canvas_cache_key) : undefined
    if (cached_canvas && cached_canvas.width > 0 && cached_canvas.height > 0) {
      canvas_cache_ref.current.delete(canvas_cache_key)
      canvas_cache_ref.current.set(canvas_cache_key, cached_canvas)
      canvas = cached_canvas
    } else {
      let legend_type = active_layer?.legend?.type
      let render_res: { bounds: [number, number, number, number]; canvas: HTMLCanvasElement }

      if (legend_type === 'categorical' && active_layer?.legend?.categories) {
        render_res = renderCategoricalRasterToCanvas(
          r.data,
          r.width,
          r.height,
          active_layer.legend.categories,
          isolated_category_ids,
          undefined,
          non_land_op,
          excluded_category_ids
        )
      } else if (legend_type === 'land_surface_triphase') {
        render_res = renderLandSurfaceToCanvas(
          r.data,
          r.width,
          r.height,
          isolated_category_ids,
          undefined,
          non_land_op,
          excluded_category_ids,
          land_op
        )
      } else {
        render_res = renderRasterToCanvas(
          r.data,
          r.width,
          r.height,
          {
            activeCountries: is_country_isolated ? effective_active_countries : null,
            breaks,
            clipMax: clip_max,
            invertPalette: invert_palette,
            landMask: land_mask,
            logSigma: log_sigma,
            maxVal: effective_max,
            midpoint,
            minVal: effective_min,
            nonLandOpacity: non_land_op,
            palette: color_palette,
            projection,
            scaleType: scale_type,
          }
        )
      }
      canvas = render_res.canvas
      if (canvas_cache_key) {
        ;(canvas as any).__dataviewCachedCanvas = true
        let c_map = canvas_cache_ref.current
        for (; c_map.size >= 20;) {
          let oldest_k = c_map.keys().next().value
          if (oldest_k === undefined)
            break
          let evicted = c_map.get(oldest_k)
          c_map.delete(oldest_k)
          if (evicted && evicted !== active_canvas_ref.current) {
            ;(evicted as any).__dataviewCachedCanvas = false
            evicted.width = 0
            evicted.height = 0
          }
        }
        c_map.set(canvas_cache_key, canvas)
      }
    }

    return { rasterBounds: final_bounds, renderedCanvas: canvas }
  }, [
    active_layer,
    active_layer_id,
    active_raster,
    breaks,
    clip_max,
    color_palette,
    countries_mode,
    effective_active_countries,
    effective_country_stats,
    excluded_category_ids,
    invert_palette,
    isolated_category_ids,
    land_mask,
    land_opacity_override,
    log_sigma,
    max_val,
    midpoint,
    min_val,
    non_land_opacity_override,
    projection,
    raster_version,
    scale_type,
    skip_cpu_canvas,
  ])

  //Release superseded canvas backing buffers after Deck.gl finishes uploading the new texture
  useEffect(() => {
    let prev_canvas = active_canvas_ref.current
    active_canvas_ref.current = result.renderedCanvas

    if (prev_canvas && prev_canvas !== result.renderedCanvas && !(prev_canvas as any).__dataviewCachedCanvas) {
      let raf_a = 0
      let raf_b = 0
      raf_a = requestAnimationFrame(() => {
        raf_b = requestAnimationFrame(() => {
          if (!(prev_canvas as any).__dataviewCachedCanvas) {
            prev_canvas.width = 0
            prev_canvas.height = 0
          }
        })
      })
      return () => {
        cancelAnimationFrame(raf_a)
        cancelAnimationFrame(raf_b)
        if (!(prev_canvas as any).__dataviewCachedCanvas) {
          prev_canvas.width = 0
          prev_canvas.height = 0
        }
      }
    }
  }, [result.renderedCanvas])

  //Clean up active and cached canvases when component unmounts
  useEffect(() => {
    let cache_map = canvas_cache_ref.current
    return () => {
      cache_map.forEach((arg0_c) => {
        ;(arg0_c as any).__dataviewCachedCanvas = false
        arg0_c.width = 0
        arg0_c.height = 0
      })
      cache_map.clear()
      if (active_canvas_ref.current) {
        active_canvas_ref.current.width = 0
        active_canvas_ref.current.height = 0
        active_canvas_ref.current = null
      }
    }
  }, [])

  //Return statement
  return result
}
