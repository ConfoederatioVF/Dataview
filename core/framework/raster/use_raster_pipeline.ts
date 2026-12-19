import React, { useState, useEffect, useRef, useCallback } from 'react'
import {
  AppMode,
  DataFormat,
  DecodedRaster,
} from '@/framework/geopng/types'
import {
  computeRasterDifference,
} from '@/framework/geopng/decoder'
import { ParsedDataLayer } from '@server/layer_parser'
import {
  interpolateRasters,
} from '@/framework/geopng/interpolate'
import {
  evaluateCategoricalMorphRaster,
  evaluateNearestCategoricalFallback,
  evaluatePhaseMorphRaster,
} from '@/framework/geopng/spatial_transition_morph'
import {
  buildCategoricalMorphPlanAsync,
  buildPhaseMorphPlanAsync,
  clearMorphPlanCache,
  getCachedMorphPlan,
} from '@/framework/geopng/morph_client'
import {
  getSelectorCombinations,
  shiftRasterNorth,
  cullRasterCache,
  fetchRasterKeyframe,
  fetchInterpolatedRasterAsync,
} from './raster_fetch_utils'

// Re-export utilities for external consumers
export {
  getSelectorCombinations,
  shiftRasterNorth,
  cullRasterCache,
  fetchRasterKeyframe,
  fetchInterpolatedRasterAsync,
}

export interface UseRasterPipelineParams {
  activeLayer: ParsedDataLayer | null
  activeLayerId: string | null
  activeVariableSelectors: Record<string, string | string[]>
  appMode: AppMode
  dataFormat: DataFormat
  isHeadlessExport?: boolean
  isPlaying: boolean
  performantMode: boolean
  snapToKeyframes: boolean
  timelineYear: number
}

export interface UseRasterPipelineResult {
  activeFileName: string
  clearCache: () => void
  diffNameA: string
  diffNameB: string
  displayRaster: DecodedRaster | null
  isLoadingRaster: boolean
  rasterA: DecodedRaster | null
  rasterB: DecodedRaster | null
  rasterCacheRef: React.MutableRefObject<Map<string, DecodedRaster>>
  rasterVersion: number
  rawBytesA: Uint8Array | null
  rawBytesB: Uint8Array | null
  setActiveFileName: React.Dispatch<React.SetStateAction<string>>
  setDiffNameA: React.Dispatch<React.SetStateAction<string>>
  setDiffNameB: React.Dispatch<React.SetStateAction<string>>
  setRasterA: React.Dispatch<React.SetStateAction<DecodedRaster | null>>
  setRasterB: React.Dispatch<React.SetStateAction<DecodedRaster | null>>
  setRasterVersion: React.Dispatch<React.SetStateAction<number>>
  setRawBytesA: React.Dispatch<React.SetStateAction<Uint8Array | null>>
  setRawBytesB: React.Dispatch<React.SetStateAction<Uint8Array | null>>
}

/**
 * Custom hook to manage asynchronous raster keyframe loading, memory-capped caching, and interpolation.
 *
 * @param {UseRasterPipelineParams} arg0_params
 *
 * @returns {UseRasterPipelineResult}
 */


export function useRasterPipeline (arg0_params: UseRasterPipelineParams): UseRasterPipelineResult {
  //Convert from parameters
  let active_layer = arg0_params.activeLayer
  let active_layer_id = arg0_params.activeLayerId
  let active_variable_selectors = arg0_params.activeVariableSelectors
  let app_mode = arg0_params.appMode
  let data_format = arg0_params.dataFormat
  let is_headless_export = Boolean(arg0_params.isHeadlessExport)
  let is_playing = arg0_params.isPlaying
  let performant_mode = arg0_params.performantMode
  let snap_to_keyframes = arg0_params.snapToKeyframes
  let timeline_year = arg0_params.timelineYear

  //Declare local instance variables
  let abort_controller_ref = useRef<AbortController | null>(null)
  let active_file_name: string
  let active_layer_id_ref = useRef<string | null>(active_layer_id)
  let avg_decode_ms_ref = useRef<number>(320)
  let clear_cache: () => void
  let diff_name_a: string
  let current_interp_years_ref = useRef<{ next_year: number; prev_year: number } | null>(null)
  let diff_name_b: string
  let display_raster: DecodedRaster | null
  let displayed_year_ref = useRef<number | null>(null)
  let in_flight_fetches_count_ref = useRef<number>(0)
  let in_flight_pair_key_ref = useRef<string>('')
  let interp_buffer_ref = useRef<Float32Array | null>(null)
  let is_loading_raster: boolean
  let is_loading_raster_ref = useRef<boolean>(false)
  let last_applied_pair_key_ref = useRef<string>('')
  let last_interp_pair_ref = useRef<{ a: DecodedRaster | null; b: DecodedRaster | null; t: number } | null>(null)
  let last_interp_raster_ref = useRef<DecodedRaster | null>(null)
  let last_interp_ts_ref = useRef<number>(0)
  let last_vel_sample_ref = useRef<{ ts: number; yr: number } | null>(null)
  let latest_is_playing_ref = useRef<boolean>(is_playing)
  let latest_sel_part_ref = useRef<string>('')
  let latest_timeline_year_ref = useRef<number>(timeline_year)
  let load_req_id_ref = useRef<number>(0)
  let morph_plan_version: number
  let playback_pump_in_flight_ref = useRef<Set<string>>(new Set())
  let prefetch_in_flight_ref = useRef<Set<string>>(new Set())
  let yrs_per_sec_ref = useRef<number>(22)
  let raster_a: DecodedRaster | null
  let raster_b: DecodedRaster | null
  let raster_cache_ref = useRef<Map<string, DecodedRaster>>(new Map())
  let raster_version: number
  let raw_bytes_a: Uint8Array | null
  let raw_bytes_b: Uint8Array | null
  let set_active_file_name: React.Dispatch<React.SetStateAction<string>>
  let set_diff_name_a: React.Dispatch<React.SetStateAction<string>>
  let set_diff_name_b: React.Dispatch<React.SetStateAction<string>>
  let set_is_loading_raster: React.Dispatch<React.SetStateAction<boolean>>
  let set_morph_plan_version: React.Dispatch<React.SetStateAction<number>>
  let set_raster_a: React.Dispatch<React.SetStateAction<DecodedRaster | null>>
  let set_raster_b: React.Dispatch<React.SetStateAction<DecodedRaster | null>>
  let set_raster_version: React.Dispatch<React.SetStateAction<number>>
  let set_raw_bytes_a: React.Dispatch<React.SetStateAction<Uint8Array | null>>
  let set_raw_bytes_b: React.Dispatch<React.SetStateAction<Uint8Array | null>>

  //Function body
  ;[active_file_name, set_active_file_name] = useState<string>('')
  ;[diff_name_a, set_diff_name_a] = useState<string>('')
  ;[diff_name_b, set_diff_name_b] = useState<string>('')
  ;[is_loading_raster, set_is_loading_raster] = useState<boolean>(false)
  ;[morph_plan_version, set_morph_plan_version] = useState<number>(0)
  ;[raster_a, set_raster_a] = useState<DecodedRaster | null>(null)
  ;[raster_b, set_raster_b] = useState<DecodedRaster | null>(null)
  ;[raster_version, set_raster_version] = useState<number>(0)
  ;[raw_bytes_a, set_raw_bytes_a] = useState<Uint8Array | null>(null)
  ;[raw_bytes_b, set_raw_bytes_b] = useState<Uint8Array | null>(null)

  active_layer_id_ref.current = active_layer_id
  latest_is_playing_ref.current = is_playing
  latest_timeline_year_ref.current = timeline_year

  //Track live playback velocity (years/sec) so predictive raster loading stays lockstep ahead of the playhead
  if (is_playing) {
    let now_v = performance.now()
    let prev_v = last_vel_sample_ref.current
    if (prev_v && (now_v - prev_v.ts) >= 40) {
      let dt_s = (now_v - prev_v.ts)/1000
      let dy = timeline_year - prev_v.yr
      if (dy > 0.05 && dt_s > 0.01 && dt_s < 2.0) {
        let inst_rate = Math.max(1, Math.min(400, dy/dt_s))
        yrs_per_sec_ref.current = yrs_per_sec_ref.current*0.75 + inst_rate*0.25
      }
      last_vel_sample_ref.current = { ts: now_v, yr: timeline_year }
    } else if (!prev_v) {
      last_vel_sample_ref.current = { ts: now_v, yr: timeline_year }
    }
  } else {
    last_vel_sample_ref.current = null
  }

  let set_loading_raster_safe = useCallback((arg0_next: boolean) => {
    if (is_loading_raster_ref.current !== arg0_next) {
      is_loading_raster_ref.current = arg0_next
      set_is_loading_raster(arg0_next)
    }
  }, [])

  clear_cache = useCallback(() => {
    raster_cache_ref.current.clear()
    clearMorphPlanCache()
    current_interp_years_ref.current = null
    in_flight_pair_key_ref.current = ''
    last_applied_pair_key_ref.current = ''
    last_interp_pair_ref.current = null
    last_interp_raster_ref.current = null
  }, [])

  //Abort in-flight raster fetches on unmount or layer switch
  useEffect(() => {
    return () => {
      if (abort_controller_ref.current) {
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
      }
      in_flight_pair_key_ref.current = ''
      in_flight_fetches_count_ref.current = 0
    }
  }, [active_layer_id])

  //Clear cache when performant mode is toggled
  useEffect(() => {
    raster_cache_ref.current.clear()
    current_interp_years_ref.current = null
    in_flight_pair_key_ref.current = ''
    last_applied_pair_key_ref.current = ''
    last_interp_pair_ref.current = null
    last_interp_raster_ref.current = null
  }, [performant_mode])

  //Prune stale layer entries when active layer changes
  useEffect(() => {
    let current_layer = active_layer_id
    if (current_layer) {
      let cache = raster_cache_ref.current
      let all_keys = Array.from(cache.keys())
      for (let i = 0; i < all_keys.length; i++) {
        let k = all_keys[i]
        if (!k.startsWith(`${current_layer}:`))
          cache.delete(k)
      }
    }
    current_interp_years_ref.current = null
    displayed_year_ref.current = null
    last_interp_pair_ref.current = null
    last_interp_raster_ref.current = null
  }, [active_layer_id])

  //Fetch raster keyframes on year/layer/selector update
  useEffect(() => {
    if (!active_layer || String(active_layer.type || '').startsWith('vector.')) {
      if (abort_controller_ref.current) {
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
      }
      in_flight_pair_key_ref.current = ''
      in_flight_fetches_count_ref.current = 0
      set_loading_raster_safe(false)
      return
    }

    let requested_layer_id = active_layer_id
    if (!requested_layer_id)
      return

    let years = active_layer.available_years || (active_layer as any).years
    if (!years || years.length === 0)
      return

    let can_be_uninhabited = Boolean(active_layer.can_be_uninhabited)
    let layer_pixel_offset = active_layer.pixel_offset
    let layer_threshold = active_layer.threshold

    let prev_year = years[0]
    let next_year = years[years.length - 1]

    for (let i = 0; i < years.length; i++) {
      if (years[i] <= timeline_year)
        prev_year = years[i]
      if (years[i] >= timeline_year) {
        next_year = years[i]
        break
      }
    }

    let primary_year = snap_to_keyframes
      ? Math.abs(timeline_year - prev_year) <= Math.abs(timeline_year - next_year)
        ? prev_year
        : next_year
      : prev_year

    //During dense annual/biennial playback (kf gap <= 2 yrs), render exact keyframes directly:
    //avoids 2x decode load, eliminates 60 Hz SDF/canvas saturation, and hits the < 0,05 ms rendered-canvas LRU cache
    let is_dense_playback = Boolean(is_playing && !is_headless_export && (next_year - prev_year) <= 2)
    let is_interpolating = !snap_to_keyframes && !is_dense_playback && prev_year !== next_year && timeline_year > prev_year && timeline_year < next_year

    let effective_format: DataFormat = (active_layer.encoding as DataFormat) || (active_layer as any).format || data_format
    let effective_selectors: Record<string, string | string[]> = {}
    let has_selectors = Boolean(active_layer.variable_selectors && Object.keys(active_layer.variable_selectors).length > 0)

    if (has_selectors && active_layer.variable_selectors) {
      let valid_keys = Object.keys(active_layer.variable_selectors)
      for (let i = 0; i < valid_keys.length; i++) {
        let sk = valid_keys[i]
        let sel_def = active_layer.variable_selectors[sk]
        let opt_keys = Object.keys(sel_def.options || {})
        let raw_val = active_variable_selectors[sk]
        let chosen_vals = Array.isArray(raw_val) ? raw_val : [raw_val || opt_keys[0] || '']
        let valid_chosen_vals = chosen_vals.filter((arg0_val) => sel_def.options[arg0_val])
        if (valid_chosen_vals.length === 0 && opt_keys.length > 0)
          valid_chosen_vals = [opt_keys[0]]
        effective_selectors[sk] = valid_chosen_vals
      }
    }

    let po_key = typeof layer_pixel_offset === 'number'
      ? `po${layer_pixel_offset}`
      : (layer_pixel_offset && typeof layer_pixel_offset === 'object' && layer_pixel_offset.covariate
        ? `po${layer_pixel_offset.y || 0}_${layer_pixel_offset.covariate}`
        : 'po0')
    let sel_keys = has_selectors ? Object.keys(effective_selectors).sort() : []
    let sel_part = sel_keys.map((arg0_k) => {
      let val = effective_selectors[arg0_k]
      let str_val = Array.isArray(val) ? val.slice().sort().join(',') : val
      return `${arg0_k}=${str_val}`
    }).join(':')
    latest_sel_part_ref.current = sel_part

    let cache_key_a = has_selectors && sel_part.length > 0
      ? `${requested_layer_id}:${sel_part}:${is_interpolating ? prev_year : primary_year}:${effective_format}:${po_key}`
      : `${requested_layer_id}:${is_interpolating ? prev_year : primary_year}:${effective_format}:${po_key}`

    let cache_key_b = has_selectors && sel_part.length > 0
      ? `${requested_layer_id}:${sel_part}:${next_year}:${effective_format}:${po_key}`
      : `${requested_layer_id}:${next_year}:${effective_format}:${po_key}`

    let active_pair_key = is_interpolating ? `${cache_key_a}|${cache_key_b}` : cache_key_a
    let curr_next_idx = years.indexOf(next_year)

    //Predictive 2-slot playback pump: always fetch keyframes AT or AHEAD of where the playhead will be when decode completes,
    //and immediately launch a fresh target upon completion — zero stale PNG decode backlog behind the playhead!
    if (is_playing && !is_headless_export && !is_interpolating) {
      let buildKeyForYear = (arg0_yr: number): string => (
        has_selectors && sel_part.length > 0
          ? `${requested_layer_id}:${sel_part}:${arg0_yr}:${effective_format}:${po_key}`
          : `${requested_layer_id}:${arg0_yr}:${effective_format}:${po_key}`
      )
      let findNearestYear = (arg0_target: number): number => {
        let best_y = years[years.length - 1]
        let best_d = Math.abs(best_y - arg0_target)
        for (let i = 0; i < years.length; i++) {
          let d = Math.abs(years[i] - arg0_target)
          if (d < best_d) {
            best_d = d
            best_y = years[i]
          } else if (years[i] > arg0_target) {
            break
          }
        }
        return best_y
      }

      if (raster_cache_ref.current.has(cache_key_a)) {
        displayed_year_ref.current = primary_year
        last_applied_pair_key_ref.current = active_pair_key
        set_loading_raster_safe(false)
      }

      let pumpPredictivePlayback = () => {
        if (!latest_is_playing_ref.current || active_layer_id_ref.current !== requested_layer_id || latest_sel_part_ref.current !== sel_part)
          return
        let lead_yrs = Math.max(2, Math.min(20, Math.round((avg_decode_ms_ref.current/1000)*yrs_per_sec_ref.current)))
        let step_yrs = Math.max(1, Math.round(lead_yrs/2))
        let cur_ty = latest_timeline_year_ref.current
        let max_y = years[years.length - 1]
        let cand_years = [
          findNearestYear(Math.min(max_y, cur_ty + step_yrs)),
          findNearestYear(Math.min(max_y, cur_ty + lead_yrs)),
          findNearestYear(Math.min(max_y, cur_ty + lead_yrs + step_yrs)),
        ]
        for (let i = 0; i < cand_years.length; i++) {
          if (playback_pump_in_flight_ref.current.size >= 3)
            break
          let fy = cand_years[i]
          let fk = buildKeyForYear(fy)
          if (raster_cache_ref.current.has(fk) || playback_pump_in_flight_ref.current.has(fk))
            continue
          playback_pump_in_flight_ref.current.add(fk)
          let pf_t0 = performance.now()
          fetchRasterKeyframe(
            requested_layer_id,
            fy,
            effective_selectors,
            effective_format,
            raster_cache_ref.current,
            has_selectors,
            layer_pixel_offset,
            performant_mode,
            undefined,
            can_be_uninhabited,
            layer_threshold
          )
            .then((arg0_fetched) => {
              let dt_ms = Math.max(15, performance.now() - pf_t0)
              avg_decode_ms_ref.current = avg_decode_ms_ref.current*0.65 + dt_ms*0.35
              if (!arg0_fetched || active_layer_id_ref.current !== requested_layer_id || latest_sel_part_ref.current !== sel_part)
                return
              let live_ty = latest_timeline_year_ref.current
              let disp_yr = displayed_year_ref.current ?? -Infinity
              let lead_now = Math.max(3, Math.round((avg_decode_ms_ref.current/1000)*yrs_per_sec_ref.current))
              if (latest_is_playing_ref.current && fy > disp_yr && fy <= live_ty + lead_now) {
                displayed_year_ref.current = fy
                last_applied_pair_key_ref.current = fk
                set_raster_a(arg0_fetched)
                set_raster_b(null)
                set_active_file_name('')
                set_raster_version((arg0_v) => arg0_v + 1)
                let preserve_k = [fk, ...cand_years.map(buildKeyForYear)]
                cullRasterCache(raster_cache_ref.current, performant_mode, preserve_k, true)
              }
            })
            .catch(() => {})
            .finally(() => {
              playback_pump_in_flight_ref.current.delete(fk)
              if (latest_is_playing_ref.current && active_layer_id_ref.current === requested_layer_id)
                pumpPredictivePlayback()
            })
        }
      }

      pumpPredictivePlayback()
      return
    }

    let playback_stride = 1
    let lookahead_count = 1
    let upcoming_years: number[] = []
    let upcoming_keys: string[] = []
    if (!performant_mode && !is_headless_export && curr_next_idx !== -1) {
      for (let i = 1; i <= lookahead_count; i++) {
        let target_idx = curr_next_idx + i*playback_stride
        if (target_idx >= years.length)
          break
        let fy = years[target_idx]
        let fk = has_selectors && sel_part.length > 0
          ? `${requested_layer_id}:${sel_part}:${fy}:${effective_format}:${po_key}`
          : `${requested_layer_id}:${fy}:${effective_format}:${po_key}`
        upcoming_years.push(fy)
        upcoming_keys.push(fk)
      }
    }
    let preserve_keys_list = is_interpolating
      ? [cache_key_a, cache_key_b, ...upcoming_keys]
      : [cache_key_a, ...upcoming_keys]
    let pair_cached = is_interpolating
      ? (raster_cache_ref.current.has(cache_key_a) && raster_cache_ref.current.has(cache_key_b))
      : raster_cache_ref.current.has(cache_key_a)

    //Do NOT abort and restart an identical in-flight fetch on fractional 60 Hz playback ticks
    if (!pair_cached && in_flight_pair_key_ref.current === active_pair_key && abort_controller_ref.current)
      return

    let current_req_id = ++load_req_id_ref.current
    if (!pair_cached) {
      if (!is_playing && abort_controller_ref.current)
        abort_controller_ref.current.abort()
      if (!is_playing || !abort_controller_ref.current)
        abort_controller_ref.current = new AbortController()
      in_flight_pair_key_ref.current = active_pair_key
    } else if (!is_playing && in_flight_pair_key_ref.current !== '' && in_flight_pair_key_ref.current !== active_pair_key) {
      if (abort_controller_ref.current) {
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
      }
      in_flight_pair_key_ref.current = ''
    }
    let controller = abort_controller_ref.current || new AbortController()
    let fetch_signal = is_playing ? undefined : controller.signal

    if (is_interpolating) {
      let has_a = raster_cache_ref.current.has(cache_key_a)
      let has_b = raster_cache_ref.current.has(cache_key_b)
      let interp_mode = active_layer.interpolation || 'linear'
      let morph_plan_key = `${requested_layer_id}:${interp_mode}:${prev_year}:${next_year}`

      let triggerMorphPlanBuild = function (arg0_a: DecodedRaster, arg1_b: DecodedRaster) {
        if (interp_mode !== 'phase_sdf' && interp_mode !== 'categorical_sdf')
          return
        if (getCachedMorphPlan(morph_plan_key))
          return

        if (interp_mode === 'phase_sdf') {
          buildPhaseMorphPlanAsync(morph_plan_key, arg0_a.data, arg1_b.data, arg0_a.width, arg0_a.height)
            .then(() => {
              if (!controller.signal.aborted && active_layer_id_ref.current === requested_layer_id)
                set_morph_plan_version((arg0_v) => arg0_v + 1)
            })
            .catch(() => {})
        } else if (interp_mode === 'categorical_sdf') {
          Promise.all([
            fetchRasterKeyframe('land_surface', prev_year, {}, 'float32_preserve_zero', raster_cache_ref.current, false, layer_pixel_offset, performant_mode, controller.signal, true),
            fetchRasterKeyframe('land_surface', next_year, {}, 'float32_preserve_zero', raster_cache_ref.current, false, layer_pixel_offset, performant_mode, controller.signal, true),
          ])
            .then(([arg0_land0, arg1_land1]) => {
              if (!arg0_land0 || !arg1_land1 || controller.signal.aborted)
                return
              return buildCategoricalMorphPlanAsync(
                morph_plan_key,
                arg0_a.data,
                arg1_b.data,
                arg0_land0.data,
                arg1_land1.data,
                arg0_a.width,
                arg0_a.height
              )
            })
            .then((arg0_plan) => {
              if (arg0_plan && !controller.signal.aborted && active_layer_id_ref.current === requested_layer_id)
                set_morph_plan_version((arg0_v) => arg0_v + 1)
            })
            .catch(() => {})
        }
      }

      if (has_a && has_b) {
        let cached_a = raster_cache_ref.current.get(cache_key_a)!
        let cached_b = raster_cache_ref.current.get(cache_key_b)!
        current_interp_years_ref.current = { next_year, prev_year }
        displayed_year_ref.current = timeline_year
        if (last_applied_pair_key_ref.current !== active_pair_key) {
          last_applied_pair_key_ref.current = active_pair_key
          set_raster_a(cached_a)
          set_raster_b(cached_b)
          set_active_file_name('')
          set_raster_version((arg0_v) => arg0_v + 1)
          cullRasterCache(raster_cache_ref.current, performant_mode, preserve_keys_list, is_playing)
          triggerMorphPlanBuild(cached_a, cached_b)
        }
        set_loading_raster_safe(false)
      } else {
        set_loading_raster_safe(true)
        in_flight_fetches_count_ref.current++
        let fetch_t0 = performance.now()

        Promise.all([
          fetchRasterKeyframe(requested_layer_id, prev_year, effective_selectors, effective_format, raster_cache_ref.current, has_selectors, layer_pixel_offset, performant_mode, fetch_signal, can_be_uninhabited, layer_threshold),
          fetchRasterKeyframe(requested_layer_id, next_year, effective_selectors, effective_format, raster_cache_ref.current, has_selectors, layer_pixel_offset, performant_mode, fetch_signal, can_be_uninhabited, layer_threshold),
        ])
          .then(([arg0_primary, arg0_secondary]) => {
            let dt_ms = Math.max(5, performance.now() - fetch_t0)
            avg_decode_ms_ref.current = avg_decode_ms_ref.current*0.7 + dt_ms*0.3
            in_flight_fetches_count_ref.current = Math.max(0, in_flight_fetches_count_ref.current - 1)
            if (in_flight_pair_key_ref.current === active_pair_key)
              in_flight_pair_key_ref.current = ''
            if (in_flight_fetches_count_ref.current === 0)
              set_loading_raster_safe(false)

            if (active_layer_id_ref.current !== requested_layer_id || latest_sel_part_ref.current !== sel_part)
              return
            if (!latest_is_playing_ref.current && load_req_id_ref.current !== current_req_id)
              return

            if (arg0_primary) {
              if (latest_is_playing_ref.current) {
                let disp_yr = displayed_year_ref.current ?? -Infinity
                if (prev_year < disp_yr && latest_timeline_year_ref.current >= disp_yr)
                  return
              }
              current_interp_years_ref.current = { next_year, prev_year }
              displayed_year_ref.current = Math.min(latest_timeline_year_ref.current, next_year)
              last_applied_pair_key_ref.current = active_pair_key
              set_raster_a(arg0_primary)
              if (arg0_secondary) {
                set_raster_b(arg0_secondary)
                triggerMorphPlanBuild(arg0_primary, arg0_secondary)
              }
              set_active_file_name('')
              set_raster_version((arg0_v) => arg0_v + 1)
              cullRasterCache(raster_cache_ref.current, performant_mode, preserve_keys_list, is_playing)
            }
          })
          .catch((arg0_err) => {
            in_flight_fetches_count_ref.current = Math.max(0, in_flight_fetches_count_ref.current - 1)
            if (in_flight_pair_key_ref.current === active_pair_key)
              in_flight_pair_key_ref.current = ''
            if (in_flight_fetches_count_ref.current === 0)
              set_loading_raster_safe(false)
            if (arg0_err?.name !== 'AbortError')
              console.error('Failed to load raster keyframe pair:', arg0_err)
          })
      }
    } else {
      current_interp_years_ref.current = null
      if (raster_cache_ref.current.has(cache_key_a)) {
        let cached = raster_cache_ref.current.get(cache_key_a)!
        displayed_year_ref.current = primary_year
        if (!is_playing && last_applied_pair_key_ref.current !== active_pair_key) {
          last_applied_pair_key_ref.current = active_pair_key
          set_raster_a(cached)
          set_raster_b(null)
          set_active_file_name('')
          set_raster_version((arg0_v) => arg0_v + 1)
        } else if (is_playing) {
          last_applied_pair_key_ref.current = active_pair_key
        }
        set_loading_raster_safe(false)
      } else if (!is_playing || (in_flight_fetches_count_ref.current + prefetch_in_flight_ref.current.size) < 3) {
        if (!is_playing)
          set_loading_raster_safe(true)
        in_flight_fetches_count_ref.current++
        let fetch_t0 = performance.now()

        fetchRasterKeyframe(
          requested_layer_id,
          primary_year,
          effective_selectors,
          effective_format,
          raster_cache_ref.current,
          has_selectors,
          layer_pixel_offset,
          performant_mode,
          fetch_signal,
          can_be_uninhabited,
          layer_threshold
        )
          .then((arg0_primary) => {
            let dt_ms = Math.max(5, performance.now() - fetch_t0)
            avg_decode_ms_ref.current = avg_decode_ms_ref.current*0.7 + dt_ms*0.3
            in_flight_fetches_count_ref.current = Math.max(0, in_flight_fetches_count_ref.current - 1)
            if (in_flight_pair_key_ref.current === active_pair_key)
              in_flight_pair_key_ref.current = ''
            if (in_flight_fetches_count_ref.current === 0)
              set_loading_raster_safe(false)

            if (active_layer_id_ref.current !== requested_layer_id || latest_sel_part_ref.current !== sel_part)
              return
            if (!latest_is_playing_ref.current && load_req_id_ref.current !== current_req_id)
              return

            if (arg0_primary) {
              if (latest_is_playing_ref.current) {
                let disp_yr = displayed_year_ref.current ?? -Infinity
                if (primary_year <= disp_yr && latest_timeline_year_ref.current >= disp_yr)
                  return
              }
              displayed_year_ref.current = primary_year
              last_applied_pair_key_ref.current = active_pair_key
              set_raster_a(arg0_primary)
              set_raster_b(null)
              set_active_file_name('')
              set_raster_version((arg0_v) => arg0_v + 1)
              cullRasterCache(raster_cache_ref.current, performant_mode, preserve_keys_list, is_playing)
            }
          })
          .catch((arg0_err) => {
            in_flight_fetches_count_ref.current = Math.max(0, in_flight_fetches_count_ref.current - 1)
            if (in_flight_pair_key_ref.current === active_pair_key)
              in_flight_pair_key_ref.current = ''
            if (in_flight_fetches_count_ref.current === 0)
              set_loading_raster_safe(false)
            if (arg0_err?.name !== 'AbortError')
              console.error('Failed to load raster keyframe:', arg0_err)
          })
      }
    }

    //Prefetch upcoming keyframes cleanly with bounded concurrency during both idle and live playback when performant mode is OFF
    if (!performant_mode && !is_headless_export && upcoming_years.length > 0) {
      let interp_mode_pf = active_layer.interpolation || 'linear'
      for (let i = 0; i < upcoming_years.length; i++) {
        let future_year = upcoming_years[i]
        let future_key = upcoming_keys[i]
        if (raster_cache_ref.current.has(future_key) || prefetch_in_flight_ref.current.has(future_key))
          continue
        if ((in_flight_fetches_count_ref.current + prefetch_in_flight_ref.current.size) >= 3)
          break
        let runPrefetch = () => {
          if (active_layer_id_ref.current !== requested_layer_id || raster_cache_ref.current.has(future_key) || prefetch_in_flight_ref.current.has(future_key))
            return
          prefetch_in_flight_ref.current.add(future_key)
          let pf_t0 = performance.now()
          fetchRasterKeyframe(
            requested_layer_id,
            future_year,
            effective_selectors,
            effective_format,
            raster_cache_ref.current,
            has_selectors,
            layer_pixel_offset,
            performant_mode,
            undefined,
            can_be_uninhabited,
            layer_threshold
          )
            .then((arg0_fetched) => {
              let dt_ms = Math.max(5, performance.now() - pf_t0)
              avg_decode_ms_ref.current = avg_decode_ms_ref.current*0.7 + dt_ms*0.3
              if (!arg0_fetched || active_layer_id_ref.current !== requested_layer_id || latest_sel_part_ref.current !== sel_part)
                return
              //If the playhead already reached or passed this prefetched keyframe while it was decoding, promote it immediately!
              if (latest_is_playing_ref.current && future_year <= latest_timeline_year_ref.current + 0.5) {
                let disp_yr = displayed_year_ref.current ?? -Infinity
                if (future_year > disp_yr) {
                  displayed_year_ref.current = future_year
                  last_applied_pair_key_ref.current = future_key
                  set_raster_a(arg0_fetched)
                  set_raster_b(null)
                  set_active_file_name('')
                  set_raster_version((arg0_v) => arg0_v + 1)
                }
              }
              if (interp_mode_pf !== 'phase_sdf' || is_dense_playback)
                return
              let prev_pf_idx = years.indexOf(future_year) - 1
              if (prev_pf_idx >= 0) {
                let py = years[prev_pf_idx]
                let pk = has_selectors && sel_part.length > 0
                  ? `${requested_layer_id}:${sel_part}:${py}:${effective_format}:${po_key}`
                  : `${requested_layer_id}:${py}:${effective_format}:${po_key}`
                let prev_r = raster_cache_ref.current.get(pk)
                let mp_key = `${requested_layer_id}:phase_sdf:${py}:${future_year}`
                if (prev_r && !getCachedMorphPlan(mp_key))
                  buildPhaseMorphPlanAsync(mp_key, prev_r.data, arg0_fetched.data, prev_r.width, prev_r.height).catch(() => {})
              }
            })
            .catch(() => {})
            .finally(() => {
              prefetch_in_flight_ref.current.delete(future_key)
            })
        }
        if (is_playing) {
          runPrefetch()
        } else {
          let schedule_idle = (window as any).requestIdleCallback
            ? (arg0_cb: () => void) => (window as any).requestIdleCallback(arg0_cb, { timeout: 500 })
            : (arg0_cb: () => void) => setTimeout(arg0_cb, 120)
          schedule_idle(runPrefetch)
        }
      }
    }
  }, [
    active_layer,
    active_layer_id,
    active_variable_selectors,
    data_format,
    is_headless_export,
    is_playing,
    performant_mode,
    snap_to_keyframes,
    timeline_year,
  ])

  //Compute active display raster based on app mode (Single Image or Image Difference)
  //During live playback, also perform synchronous render-pass cache lookup so cached keyframes swap in < 0,05 ms with zero useEffect setState churn
  let sync_playback_raster: DecodedRaster | null = null
  if (app_mode !== 'Image Difference' && is_playing && active_layer && active_layer_id && !String(active_layer.type || '').startsWith('vector.')) {
    let s_years = active_layer.available_years || (active_layer as any).years || []
    if (s_years.length > 0) {
      let sp_yr = s_years[0]
      let sn_yr = s_years[s_years.length - 1]
      for (let i = 0; i < s_years.length; i++) {
        if (s_years[i] <= timeline_year)
          sp_yr = s_years[i]
        if (s_years[i] >= timeline_year) {
          sn_yr = s_years[i]
          break
        }
      }
      if (snap_to_keyframes || (sn_yr - sp_yr) <= 2) {
        let target_sync_yr = snap_to_keyframes
          ? (Math.abs(timeline_year - sp_yr) <= Math.abs(timeline_year - sn_yr) ? sp_yr : sn_yr)
          : sp_yr
        let s_fmt: DataFormat = (active_layer.encoding as DataFormat) || (active_layer as any).format || data_format
        let s_po = active_layer.pixel_offset
        let s_po_key = typeof s_po === 'number'
          ? `po${s_po}`
          : (s_po && typeof s_po === 'object' && s_po.covariate ? `po${s_po.y || 0}_${s_po.covariate}` : 'po0')
        let s_sel_part = latest_sel_part_ref.current
        let s_key = s_sel_part.length > 0
          ? `${active_layer_id}:${s_sel_part}:${target_sync_yr}:${s_fmt}:${s_po_key}`
          : `${active_layer_id}:${target_sync_yr}:${s_fmt}:${s_po_key}`
        let exact_hit = raster_cache_ref.current.get(s_key)
        if (exact_hit) {
          sync_playback_raster = exact_hit
          displayed_year_ref.current = target_sync_yr
        } else {
          //Check if a fresher monotonic cached keyframe <= target_sync_yr is resident
          let cur_disp = displayed_year_ref.current ?? -Infinity
          let prefix = s_sel_part.length > 0 ? `${active_layer_id}:${s_sel_part}:` : `${active_layer_id}:`
          let suffix = `:${s_fmt}:${s_po_key}`
          let best_y = cur_disp
          let best_r: DecodedRaster | null = null
          for (let [ck, cr] of raster_cache_ref.current.entries()) {
            if (!ck.startsWith(prefix) || !ck.endsWith(suffix))
              continue
            let yr_val = Number(ck.slice(prefix.length, ck.length - suffix.length))
            if (Number.isFinite(yr_val) && yr_val <= target_sync_yr && yr_val > best_y) {
              best_y = yr_val
              best_r = cr
            }
          }
          if (best_r) {
            sync_playback_raster = best_r
            displayed_year_ref.current = best_y
          }
        }
      }
    }
  }

  if (sync_playback_raster) {
    display_raster = sync_playback_raster
  } else if (app_mode === 'Image Difference') {
    if (raster_a && raster_b) {
      display_raster = computeRasterDifference(raster_a, raster_b)
      ;(display_raster as any).isInterpolated = true
    } else {
      display_raster = raster_a
    }
  } else {
    if (!snap_to_keyframes && raster_a && raster_b) {
      let years = active_layer?.available_years || (active_layer as any)?.years || []
      let p_yr = years[0]
      let n_yr = years[years.length - 1]
      for (let i = 0; i < years.length; i++) {
        if (years[i] <= timeline_year)
          p_yr = years[i]
        if (years[i] >= timeline_year) {
          n_yr = years[i]
          break
        }
      }
      if (
        p_yr !== n_yr &&
        timeline_year > p_yr &&
        timeline_year < n_yr &&
        current_interp_years_ref.current &&
        current_interp_years_ref.current.prev_year === p_yr &&
        current_interp_years_ref.current.next_year === n_yr
      ) {
        let t = (timeline_year - p_yr)/(n_yr - p_yr)
        let interp_mode = active_layer?.interpolation || 'linear'
        let morph_plan_key = `${active_layer_id}:${interp_mode}:${p_yr}:${n_yr}`
        let cached_morph = (interp_mode === 'phase_sdf' || interp_mode === 'categorical_sdf')
          ? getCachedMorphPlan(morph_plan_key)
          : null
        let last_interp = last_interp_pair_ref.current

        let t_diff_threshold = is_playing ? 0.05 : 0.0001
        let now_interp_ms = performance.now()
        let within_play_throttle = Boolean(is_playing && (now_interp_ms - last_interp_ts_ref.current) < 40)
        if (
          last_interp &&
          last_interp.a === raster_a &&
          last_interp.b === raster_b &&
          (last_interp as any).morphVersion === morph_plan_version &&
          (Math.abs(last_interp.t - t) < t_diff_threshold || within_play_throttle) &&
          last_interp_raster_ref.current
        ) {
          display_raster = last_interp_raster_ref.current
          displayed_year_ref.current = p_yr + last_interp.t*(n_yr - p_yr)
        } else {
          last_interp_ts_ref.current = now_interp_ms
          let req_len = raster_a.width*raster_a.height
          if (!interp_buffer_ref.current || interp_buffer_ref.current.length !== req_len)
            interp_buffer_ref.current = new Float32Array(req_len)

          if (interp_mode === 'phase_sdf' && cached_morph && cached_morph.kind === 'phase_sdf') {
            display_raster = evaluatePhaseMorphRaster(raster_a, raster_b, cached_morph, t, interp_buffer_ref.current)
            ;(display_raster as any).isInterpolated = true
          } else if (interp_mode === 'categorical_sdf') {
            if (cached_morph && cached_morph.kind === 'categorical_sdf') {
              display_raster = evaluateCategoricalMorphRaster(raster_a, raster_b, cached_morph, t, interp_buffer_ref.current)
              ;(display_raster as any).isInterpolated = true
            } else {
              display_raster = evaluateNearestCategoricalFallback(raster_a, raster_b, t)
            }
          } else {
            let filter_uninhabited = !active_layer?.can_be_uninhabited
            display_raster = interpolateRasters(raster_a, raster_b, t, filter_uninhabited, interp_buffer_ref.current)
            ;(display_raster as any).isInterpolated = true
          }
          displayed_year_ref.current = timeline_year
          last_interp_pair_ref.current = { a: raster_a, b: raster_b, morphVersion: morph_plan_version, t } as any
          last_interp_raster_ref.current = display_raster
        }
      } else {
        display_raster = raster_a
      }
    } else {
      display_raster = raster_a
    }
  }

  if (typeof window !== 'undefined') {
    ;(window as any).__rasterDisplayedYear = display_raster ? displayed_year_ref.current : null
    ;(window as any).__rasterLayerId = active_layer_id || null
    ;(window as any).__rasterLoading = is_loading_raster
  }

  //Return statement
  return {
    activeFileName: active_file_name,
    clearCache: clear_cache,
    diffNameA: diff_name_a,
    diffNameB: diff_name_b,
    displayRaster: display_raster,
    isLoadingRaster: is_loading_raster,
    rasterA: raster_a,
    rasterB: raster_b,
    rasterCacheRef: raster_cache_ref,
    rasterVersion: raster_version,
    rawBytesA: raw_bytes_a,
    rawBytesB: raw_bytes_b,
    setActiveFileName: set_active_file_name,
    setDiffNameA: set_diff_name_a,
    setDiffNameB: set_diff_name_b,
    setRasterA: set_raster_a,
    setRasterB: set_raster_b,
    setRasterVersion: set_raster_version,
    setRawBytesA: set_raw_bytes_a,
    setRawBytesB: set_raw_bytes_b,
  }
}
