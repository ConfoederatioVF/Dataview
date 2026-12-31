import { useEffect } from 'react'
import {
  ColorPalette,
  DataFormat,
  DecodedRaster,
  HistoricalBordersConfig,
  ScaleType,
  StadesterConfig,
} from '@/framework/geopng/types'
import { UfDate } from '@/framework/utils/uf_date'
import { ParsedDataLayer } from '@server/layer_parser'
import { applyLayerLegend } from '@/framework/raster/legend_utils'
import { fetchRasterKeyframe, fetchInterpolatedRasterAsync } from '@/framework/raster/raster_fetch_utils'
import { resolveStadesterDateQuery } from '@/framework/stadester/stadester_utils'
import { fetchStadesterWireBufferAsync } from '@/ui/map/use_stadester_cities'
import { isVideoRenderAllowedInBrowser } from '@/framework/video_render/video_render_port_guard.ts'

export interface UseHeadlessExportParams {
  activeLayer: ParsedDataLayer | null
  dataFormat: DataFormat
  historicalBordersConfig?: HistoricalBordersConfig
  isHeadlessExport: boolean
  layers: Record<string, ParsedDataLayer>
  overlayGraphEnabled?: boolean
  rasterCacheRef: React.MutableRefObject<Map<string, DecodedRaster>>
  setActiveLayerId: (arg0_layer_id: string) => void
  setActiveVariableSelectors: React.Dispatch<React.SetStateAction<Record<string, string | string[]>>>
  setColorPalette: (arg0_palette: ColorPalette) => void
  setInvertPalette: (arg0_invert: boolean) => void
  setLegendSubtitle: (arg0_sub: string) => void
  setLegendTitle: (arg0_title: string) => void
  setLogSigma: (arg0_sigma: number) => void
  setRasterA: (arg0_raster: DecodedRaster | null) => void
  setRasterB: (arg0_raster: DecodedRaster | null) => void
  setRasterVersion: React.Dispatch<React.SetStateAction<number>>
  setScaleType: (arg0_scale: ScaleType) => void
  setTimelineYear: (arg0_year: number) => void
  snapToKeyframes: boolean
  stadesterConfig: StadesterConfig
}

/**
 * Registers window.__renderKeyframe for headless video export orchestrators.
 *
 * @param {UseHeadlessExportParams} arg0_params
 *
 * @returns {void}
 */
export function useHeadlessExport (arg0_params: UseHeadlessExportParams): void {
  //Convert from parameters
  let active_layer = arg0_params.activeLayer
  let data_format = arg0_params.dataFormat
  let historical_borders_config = arg0_params.historicalBordersConfig
  let is_headless_export = arg0_params.isHeadlessExport
  let layers = arg0_params.layers
  let overlay_graph_enabled = Boolean(arg0_params.overlayGraphEnabled)
  let raster_cache_ref = arg0_params.rasterCacheRef
  let set_active_layer_id = arg0_params.setActiveLayerId
  let set_active_variable_selectors = arg0_params.setActiveVariableSelectors
  let set_color_palette = arg0_params.setColorPalette
  let set_invert_palette = arg0_params.setInvertPalette
  let set_legend_subtitle = arg0_params.setLegendSubtitle
  let set_legend_title = arg0_params.setLegendTitle
  let set_log_sigma = arg0_params.setLogSigma
  let set_raster_a = arg0_params.setRasterA
  let set_raster_b = arg0_params.setRasterB
  let set_raster_version = arg0_params.setRasterVersion
  let set_scale_type = arg0_params.setScaleType
  let set_timeline_year = arg0_params.setTimelineYear
  let snap_to_keyframes = arg0_params.snapToKeyframes
  let stadester_config = arg0_params.stadesterConfig

  //Function body
  useEffect(() => {
    if (typeof window === 'undefined')
      return
    if (!is_headless_export || !isVideoRenderAllowedInBrowser()) {
      if ((window as any).__renderKeyframe)
        delete (window as any).__renderKeyframe
      return
    }

    let render_keyframe = async (
      arg0_layer_id: string,
      arg0_year: number,
      arg0_selectors?: Record<string, string | string[]>
    ) => {
      let layer_id = arg0_layer_id
      let yr = arg0_year
      let selectors = arg0_selectors || {}

      if (typeof window !== 'undefined') {
        ; (window as any).__deckRendered = false
        ; (window as any).__deckRenderedBorderYear = null
        ; (window as any).__deckRenderedStadesterDateKey = null
        ; (window as any).__deckRenderedStadesterYear = null
      }

      set_active_layer_id(layer_id)
      set_timeline_year(yr)
      set_active_variable_selectors(selectors)

      let target_layer: ParsedDataLayer | null = layers[layer_id] || (active_layer?.id === layer_id ? active_layer : null)
      if (!target_layer && layer_id.includes('.')) {
        let parent_id = layer_id.split('.')[0]
        let parent = layers[parent_id]
        if (parent && parent.sub_layers)
          target_layer = parent.sub_layers.find((arg0_s) => arg0_s.id === layer_id) || null
      }

      if (target_layer) {
        applyLayerLegend(
          target_layer,
          selectors,
          set_color_palette,
          set_invert_palette,
          set_scale_type,
          set_legend_title,
          set_legend_subtitle,
          set_log_sigma
        )
      }

      let can_be_uninhabited = Boolean(target_layer?.can_be_uninhabited)
      let has_selectors = Boolean(target_layer?.variable_selectors && Object.keys(target_layer.variable_selectors).length > 0)
      let layer_pixel_offset = target_layer?.pixel_offset
      let layer_threshold = target_layer?.threshold

      if (is_headless_export && raster_cache_ref.current.size > 1)
        raster_cache_ref.current.clear()

      let available_years = target_layer?.available_years || (target_layer as any)?.years || []
      let effective_format: DataFormat = (target_layer?.encoding as DataFormat) || (target_layer as any)?.format || data_format
      let decoded: DecodedRaster | null = null

      if (available_years.length > 0) {
        decoded = await fetchInterpolatedRasterAsync(
          layer_id,
          yr,
          available_years,
          selectors,
          effective_format,
          raster_cache_ref.current,
          has_selectors,
          layer_pixel_offset,
          snap_to_keyframes,
          undefined,
          can_be_uninhabited,
          layer_threshold
        )
      } else {
        decoded = await fetchRasterKeyframe(
          layer_id,
          yr,
          selectors,
          effective_format,
          raster_cache_ref.current,
          has_selectors,
          layer_pixel_offset,
          undefined,
          can_be_uninhabited,
          layer_threshold
        )
      }

      if (decoded) {
        set_raster_a(decoded)
        set_raster_b(null)
        set_raster_version((arg0_v) => arg0_v + 1)
      }

      let stadester_target_date_key: string | null = null
      let stadester_target_year: number | null = null
      if (stadester_config.enabled) {
        let stadester_date = resolveStadesterDateQuery(yr, false, 1)
        let include_aliases = Boolean(stadester_config.display_options?.prefer_least_diacritics)
        stadester_target_date_key = stadester_date.dateKey
        stadester_target_year = stadester_date.year
        await fetchStadesterWireBufferAsync(
          stadester_config.dataset,
          stadester_date.year,
          stadester_config.minPop,
          4000,
          undefined,
          include_aliases,
          undefined,
          stadester_date.month,
          stadester_date.day
        ).catch(() => null)
      }

      let borders_enabled = Boolean(historical_borders_config?.enabled)
      let expected_border_year = UfDate.fromFractionalYear(yr).year

      await new Promise((arg0_res) => {
        let check_count = 0
        let expected_max_cities = (stadester_config.maxCities !== undefined) ? stadester_config.maxCities : 4000
        let check_timer = setInterval(() => {
          check_count++
          let win_any = window as any
          let borders_ready = !borders_enabled || (
            Boolean(win_any.__ogCaptureStatus?.bordersReady) &&
            (
              expected_border_year < -3500 ||
              (
                win_any.__borderRenderedYear === expected_border_year &&
                win_any.__deckRenderedBorderYear === expected_border_year
              )
            )
          )
          let stadester_ready = !stadester_config.enabled || (
            !win_any.__stadesterCalculating &&
            win_any.__stadesterRenderedYear === stadester_target_year &&
            win_any.__stadesterRenderedDateKey === stadester_target_date_key &&
            (win_any.__stadesterRenderedMaxCities === null || win_any.__stadesterRenderedMaxCities === expected_max_cities) &&
            win_any.__deckRenderedStadesterYear === stadester_target_year &&
            win_any.__deckRenderedStadesterDateKey === stadester_target_date_key
          )
          let overlay_graph_ready = !overlay_graph_enabled || (
            win_any.__overlayGraphReady === true &&
            Math.abs((win_any.__overlayGraphYear ?? NaN) - yr) < 1e-4
          )
          if ((win_any.__deckRendered && borders_ready && stadester_ready && overlay_graph_ready) || check_count >= 600) {
            clearInterval(check_timer)
            requestAnimationFrame(() => requestAnimationFrame(arg0_res))
          }
        }, 16)
      })
      await new Promise((arg0_res) => setTimeout(arg0_res, 40))
      return true
    }

    ;(window as any).__renderKeyframe = render_keyframe
    return () => {
      if ((window as any).__renderKeyframe === render_keyframe)
        delete (window as any).__renderKeyframe
    }
  }, [active_layer, data_format, historical_borders_config, is_headless_export, layers, overlay_graph_enabled, raster_cache_ref, set_active_layer_id, set_active_variable_selectors, set_color_palette, set_invert_palette, set_legend_subtitle, set_legend_title, set_log_sigma, set_raster_a, set_raster_b, set_raster_version, set_scale_type, set_timeline_year, snap_to_keyframes, stadester_config])
}
