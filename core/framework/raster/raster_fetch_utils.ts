/**
 * Resilient HTTP raster keyframe loader with subscriber-counted in-flight coalescing,
 * activity-aware stall watchdogs, bounded multi-select composite concurrency, and automatic
 * transient retry / fallback handling.
 *
 * @module core/framework/raster/raster_fetch_utils
 */

import {
  DataFormat,
  DecodedRaster,
} from '@/framework/geopng/types'
import {
  decodeRawGeoPngBufferAsync,
  buildDecodedRasterResult,
} from '@/framework/geopng/decoder'
import { decodeDvrsResponseStreamAsync } from '@/framework/geopng/dvrs_v2_stream_decoder'
import { interpolateRasters } from '@/framework/geopng/interpolate'
import {
  createStallWatchdogSignal,
  cullRasterCache,
  delayWithAbortAsync,
  getSelectorCombinations,
  hasRasterCacheHeadroom,
  putRasterCacheEntry,
  readResponseArrayBufferWithProgressAsync,
  resolveSyncPlaybackRaster,
  setGlobalMultiRasterPreserveKeys,
  shiftRasterNorth,
} from './raster_cache_utils'
import { fetchTimelapsePackFrameAsync, getTimelapsePackFrameSync } from './timelapse_pack_client'

export {
  createStallWatchdogSignal,
  cullRasterCache,
  getSelectorCombinations,
  hasRasterCacheHeadroom,
  putRasterCacheEntry,
  resolveSyncPlaybackRaster,
  setGlobalMultiRasterPreserveKeys,
  shiftRasterNorth,
}

interface InFlightRasterFetch {
  controller: AbortController
  lastActivityAt: number
  promise: Promise<DecodedRaster | null>
  subscribers: number
}

let IN_FLIGHT_STALE_MS = 60000
let MAX_COMPOSITE_CONCURRENCY = 4
let RASTER_HEADER_TIMEOUT_MS = 45000
let RASTER_MAX_TOTAL_TIMEOUT_MS = 180000
let RASTER_STALL_TIMEOUT_MS = 25000
let in_flight_fetches = new Map<string, InFlightRasterFetch>()

if (typeof window !== 'undefined') {
  let sweepStaleInFlight = (): void => {
    let now = Date.now()
    in_flight_fetches.forEach((arg0_entry, arg1_key) => {
      if (arg0_entry.controller.signal.aborted || (now - arg0_entry.lastActivityAt) > IN_FLIGHT_STALE_MS)
        in_flight_fetches.delete(arg1_key)
    })
  }
  window.addEventListener('online', sweepStaleInFlight)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden)
      sweepStaleInFlight()
  })
}
if ((import.meta as any)?.hot) {
  ;(import.meta as any).hot.dispose(() => {
    in_flight_fetches.forEach((arg0_entry) => {
      try {
        arg0_entry.controller.abort()
      } catch {}
    })
    in_flight_fetches.clear()
  })
}


/**
 * Attaches a caller (with its own optional AbortSignal) to a subscriber-counted shared in-flight
 * fetch entry. Aborting one caller resolves `null` only for that caller; the underlying network
 * request is aborted strictly when the last active subscriber detaches.
 *
 * @param {string} arg0_cache_key
 * @param {InFlightRasterFetch} arg1_entry
 * @param {AbortSignal | undefined} arg2_caller_signal
 *
 * @returns {Promise<DecodedRaster | null>}
 */
function attachInFlightSubscriber (
  arg0_cache_key: string,
  arg1_entry: InFlightRasterFetch,
  arg2_caller_signal: AbortSignal | undefined
): Promise<DecodedRaster | null> {
  //Convert from parameters
  let cache_key = arg0_cache_key
  let caller_signal = arg2_caller_signal
  let entry = arg1_entry

  //Guard clauses
  if (caller_signal?.aborted)
    return Promise.resolve(null)

  //Function body
  entry.subscribers++
  if (!caller_signal) {
    return entry.promise.finally(() => {
      entry.subscribers = Math.max(0, entry.subscribers - 1)
    })
  }

  //Return statement
  return new Promise<DecodedRaster | null>((arg0_resolve) => {
    let settled = false

    let detach = (arg0_should_abort_shared: boolean): void => {
      if (settled)
        return
      settled = true
      caller_signal.removeEventListener('abort', on_abort)
      entry.subscribers = Math.max(0, entry.subscribers - 1)
      if (arg0_should_abort_shared && entry.subscribers === 0) {
        if (in_flight_fetches.get(cache_key) === entry)
          in_flight_fetches.delete(cache_key)
        try {
          entry.controller.abort()
        } catch {}
      }
    }

    let on_abort = (): void => {
      detach(true)
      arg0_resolve(null)
    }

    caller_signal.addEventListener('abort', on_abort, { once: true })
    entry.promise.then(
      (arg0_val) => {
        if (settled)
          return
        detach(false)
        arg0_resolve(arg0_val)
      },
      () => {
        if (settled)
          return
        detach(false)
        arg0_resolve(null)
      }
    )
  })
}


/**
 * Checks whether an HTTP 503 response represents a Dataview queue gate hold (`QUEUE_REQUIRED`/`QUEUE_FULL`)
 * so callers stop retrying immediately until the Queue Gate Overlay emits an admission event.
 *
 * @param {Response} arg0_resp
 *
 * @returns {Promise<boolean>}
 */
async function isQueueGateResponseAsync (arg0_resp: Response): Promise<boolean> {
  //Convert from parameters
  let resp = arg0_resp

  //Guard clauses
  if (resp.status !== 503)
    return false
  let ct = resp.headers.get('content-type') || ''
  if (!ct.includes('application/json'))
    return false

  //Function body
  try {
    let parsed = await resp.clone().json()
    return Boolean(parsed && (parsed.code === 'QUEUE_REQUIRED' || parsed.code === 'QUEUE_FULL'))
  } catch {
    return false
  }
}


/**
 * Fetches and decodes a single GeoPNG raster from backend API.
 *
 * @param {string} arg0_layer_id
 * @param {number} arg1_year
 * @param {Record<string, string>} arg2_selectors
 * @param {DataFormat} arg3_format
 * @param {Map<string, DecodedRaster>} arg4_cache
 * @param {boolean} [arg5_has_selectors]
 * @param {number | { covariate?: string; x?: number; y?: number }} [arg6_pixel_offset]
 * @param {AbortSignal} [arg7_signal]
 * @param {boolean} [arg8_can_be_uninhabited]
 * @param {number} [arg9_threshold]
 * @param {'0' | 'full'} [arg10_lod]
 * @param {boolean} [arg11_enable_direct_gpu]
 * @param {'high' | 'low'} [arg12_priority]
 * @param {boolean} [arg13_allow_timelapse_network]
 *
 * @returns {Promise<DecodedRaster | null>}
 */
export async function fetchSingleDecodedRasterAsync (
  arg0_layer_id: string,
  arg1_year: number,
  arg2_selectors: Record<string, string>,
  arg3_format: DataFormat,
  arg4_cache: Map<string, DecodedRaster>,
  arg5_has_selectors?: boolean,
  arg6_pixel_offset?: number | { covariate?: string; x?: number; y?: number },
  arg7_signal?: AbortSignal,
  arg8_can_be_uninhabited?: boolean,
  arg9_threshold?: number,
  arg10_lod?: '0' | 'full',
  arg11_enable_direct_gpu?: boolean,
  arg12_priority?: 'high' | 'low',
  arg13_allow_timelapse_network?: boolean
): Promise<DecodedRaster | null> {
  //Convert from parameters
  let allow_timelapse_network = Boolean(arg13_allow_timelapse_network)
  let cache = arg4_cache
  let can_be_uninhabited = Boolean(arg8_can_be_uninhabited)
  let enable_direct_gpu = arg11_enable_direct_gpu !== false
  let format = arg3_format
  let has_selectors = Boolean(arg5_has_selectors)
  let layer_id = arg0_layer_id
  let lod: '0' | 'full' = 'full'
  let pixel_offset = arg6_pixel_offset
  let priority: 'high' | 'low' = arg12_priority === 'low' ? 'low' : 'high'
  let selectors = arg2_selectors
  let signal = arg7_signal
  let threshold = (arg9_threshold !== undefined) ? Number(arg9_threshold) : undefined
  let year = arg1_year
  void arg10_lod

  //Declare local instance variables
  let base_cache_key: string
  let cache_key: string
  let po_key = typeof pixel_offset === 'number'
    ? `po${pixel_offset}`
    : (pixel_offset && typeof pixel_offset === 'object' && pixel_offset.covariate
      ? `po${pixel_offset.y || 0}_${pixel_offset.covariate}`
      : 'po0')
  let sel_keys = has_selectors ? Object.keys(selectors).sort() : []
  let sel_part = sel_keys.map((arg0_k) => `${arg0_k}=${selectors[arg0_k]}`).join(':')

  //Construct cache_key (always full-resolution 4320x2160, zero intermediate downsampled rasters)
  base_cache_key = has_selectors && sel_part.length > 0
    ? `${layer_id}:${sel_part}:${year}:${format}:${po_key}`
    : `${layer_id}:${year}:${format}:${po_key}`
  cache_key = base_cache_key

  //Guard clauses
  if (cache.has(base_cache_key))
    return cache.get(base_cache_key)!

  if (!has_selectors && !pixel_offset) {
    let tp_sync = getTimelapsePackFrameSync(layer_id, year, { warmLookahead: allow_timelapse_network })
    if (tp_sync) {
      putRasterCacheEntry(cache, cache_key, tp_sync, cache_key, allow_timelapse_network)
      return tp_sync
    }
  }

  if (signal?.aborted)
    return null

  let existing_in_flight = in_flight_fetches.get(cache_key)
  if (existing_in_flight) {
    let is_stale = (Date.now() - existing_in_flight.lastActivityAt) > IN_FLIGHT_STALE_MS
    if (!existing_in_flight.controller.signal.aborted && !is_stale)
      return attachInFlightSubscriber(cache_key, existing_in_flight, signal)
    in_flight_fetches.delete(cache_key)
  }

  //Function body
  let shared_ctrl = new AbortController()
  let entry: InFlightRasterFetch = {
    controller: shared_ctrl,
    lastActivityAt: Date.now(),
    promise: null as any,
    subscribers: 0,
  }
  let touch_activity = (): void => {
    entry.lastActivityAt = Date.now()
  }

  let pending_promise = (async (): Promise<DecodedRaster | null> => {
    try {
      //Ultra-fast DVTP1 Timelapse Pack path (used locally from RAM when paused; streamed in batches during playback)
      if (!has_selectors && !pixel_offset && !(typeof window !== 'undefined' && (window as any).__rasterBypassRamCache)) {
        let tp_raster = await fetchTimelapsePackFrameAsync(layer_id, year, {
          allowNetworkLoad: allow_timelapse_network,
          signal: shared_ctrl.signal,
        })
        if (tp_raster) {
          putRasterCacheEntry(cache, cache_key, tp_raster, cache_key, allow_timelapse_network)
          return tp_raster
        }
        if (shared_ctrl.signal.aborted)
          return null
      }

      let query_params = new URLSearchParams({
        layer: layer_id,
        year: year.toString(),
      })
      if (has_selectors) {
        for (let i = 0; i < sel_keys.length; i++) {
          let sk = sel_keys[i]
          if (selectors[sk])
            query_params.set(sk, selectors[sk])
        }
      }

      //Fast path: stream pre-compressed 16-stripe 0-ULP DVRS v2 full-4K frame directly into parallel workers + WebGL2
      let bin_params = new URLSearchParams(query_params)
      bin_params.set('lod', lod)
      bin_params.set('v', '2')
      bin_params.set('format', format)
      bin_params.set('can_be_uninhabited', can_be_uninhabited ? '1' : '0')
      if (priority === 'low')
        bin_params.set('priority', 'low')
      if (threshold !== undefined && Number.isFinite(threshold))
        bin_params.set('threshold', String(threshold))
      if (typeof window !== 'undefined' && (window as any).__rasterBypassRamCache)
        bin_params.set('bypass_ram', '1')

      let bin_url = `/api/raster/bin?${bin_params.toString()}`
      let should_fallback_to_file = false

      for (let attempt = 0; attempt < 2; attempt++) {
        if (shared_ctrl.signal.aborted)
          return null

        let attempt_wd = createStallWatchdogSignal(shared_ctrl.signal, {
          headerTimeoutMs: RASTER_HEADER_TIMEOUT_MS,
          maxTotalMs: RASTER_MAX_TOTAL_TIMEOUT_MS,
          onActivity: touch_activity,
          stallTimeoutMs: RASTER_STALL_TIMEOUT_MS,
        })
        let retry_delay_ms = 650

        try {
          let bin_resp = await fetch(bin_url, { signal: attempt_wd.signal })
          attempt_wd.touch()

          if (bin_resp.ok) {
            let parsed = await decodeDvrsResponseStreamAsync(bin_resp, {
              enableDirectGpuUpload: enable_direct_gpu,
              gpuSlotId: layer_id,
              onProgress: () => attempt_wd.touch(),
              signal: attempt_wd.signal,
            })
            if (parsed && parsed.isServerProcessed) {
              putRasterCacheEntry(cache, cache_key, parsed.raster, cache_key, allow_timelapse_network)
              return parsed.raster
            }
            if (shared_ctrl.signal.aborted)
              return null
            //If watchdog stalled mid-stream, retry once; if server returned non-processed payload, fall back to /api/raster/file
            if (!attempt_wd.signal.aborted) {
              should_fallback_to_file = true
              break
            }
          } else if (bin_resp.status === 404 || bin_resp.status === 400) {
            should_fallback_to_file = true
            break
          } else if (await isQueueGateResponseAsync(bin_resp)) {
            return null
          } else if (bin_resp.status === 429 || bin_resp.status >= 500) {
            let retry_after = parseInt(bin_resp.headers.get('retry-after') || '', 10)
            if (Number.isFinite(retry_after) && retry_after > 0)
              retry_delay_ms = Math.min(3000, retry_after*1000)
          } else {
            return null
          }
        } catch (arg0_net_err: any) {
          if (shared_ctrl.signal.aborted)
            return null
          if (attempt === 1 && arg0_net_err?.name !== 'AbortError' && arg0_net_err?.name !== 'TimeoutError')
            console.warn(`[RasterFetch] Transient binary fetch error for ${layer_id}:${year}:`, arg0_net_err)
        } finally {
          attempt_wd.cleanup()
        }

        if (attempt === 0 && !shared_ctrl.signal.aborted) {
          let waited = await delayWithAbortAsync(retry_delay_ms, shared_ctrl.signal)
          if (!waited)
            return null
        }
      }

      if (!should_fallback_to_file || shared_ctrl.signal.aborted)
        return null

      //Legacy fallback: raw GeoPNG streaming + worker fast-png decode (with its own fresh stall-aware watchdog)
      let file_wd = createStallWatchdogSignal(shared_ctrl.signal, {
        headerTimeoutMs: RASTER_HEADER_TIMEOUT_MS,
        maxTotalMs: RASTER_MAX_TOTAL_TIMEOUT_MS,
        onActivity: touch_activity,
        stallTimeoutMs: RASTER_STALL_TIMEOUT_MS,
      })
      let buf: ArrayBuffer | null = null
      try {
        let resp = await fetch(`/api/raster/file?${query_params.toString()}`, { signal: file_wd.signal })
        file_wd.touch()
        if (!resp.ok)
          return null
        buf = await readResponseArrayBufferWithProgressAsync(resp, () => file_wd.touch(), file_wd.signal)
      } finally {
        file_wd.cleanup()
      }

      if (!buf || shared_ctrl.signal.aborted)
        return null

      let uint8 = new Uint8Array(buf)
      let is_pop_layer = (
        layer_id === 'population_total' ||
        layer_id.endsWith('.population_total') ||
        layer_id === 'population_rural' ||
        layer_id.endsWith('.population_rural') ||
        layer_id === 'population_urban' ||
        layer_id.endsWith('.population_urban') ||
        layer_id === 'population_density' ||
        layer_id.endsWith('.population_density') ||
        layer_id.includes('stadester')
      )
      let min_threshold = threshold !== undefined ? threshold : (is_pop_layer ? 0.01 : undefined)
      let decoded = await decodeRawGeoPngBufferAsync(uint8, format, min_threshold)
      if (shared_ctrl.signal.aborted)
        return null

      //Apply pixel offset if configured
      if (typeof pixel_offset === 'number' && pixel_offset !== 0) {
        decoded = shiftRasterNorth(decoded, pixel_offset)
      } else if (typeof pixel_offset === 'object' && pixel_offset !== null && pixel_offset.covariate) {
        let covariate_id = pixel_offset.covariate
        let raw_covariate: DecodedRaster | null = null
        let raw_key = `raw:${covariate_id}:${year}:${format}`
        let y_offset = pixel_offset.y ? Math.max(0, Math.round(pixel_offset.y)) : 0

        if (cache.has(raw_key)) {
          raw_covariate = cache.get(raw_key)!
        } else {
          let cov_wd = createStallWatchdogSignal(shared_ctrl.signal, {
            headerTimeoutMs: RASTER_HEADER_TIMEOUT_MS,
            maxTotalMs: RASTER_MAX_TOTAL_TIMEOUT_MS,
            onActivity: touch_activity,
            stallTimeoutMs: RASTER_STALL_TIMEOUT_MS,
          })
          try {
            let cov_resp = await fetch(`/api/raster/file?layer=${covariate_id}&year=${year.toString()}`, { signal: cov_wd.signal })
            cov_wd.touch()
            if (cov_resp.ok) {
              let cov_buf = await readResponseArrayBufferWithProgressAsync(cov_resp, () => cov_wd.touch(), cov_wd.signal)
              if (cov_buf) {
                let is_cov_stadester = covariate_id === 'population_total' ||
                  covariate_id === 'population_rural' ||
                  covariate_id === 'population_urban' ||
                  covariate_id === 'population_density' ||
                  covariate_id.includes('stadester')
                let cov_threshold = is_cov_stadester ? 0.01 : undefined
                raw_covariate = await decodeRawGeoPngBufferAsync(new Uint8Array(cov_buf), format, cov_threshold)
                putRasterCacheEntry(cache, raw_key, raw_covariate, [cache_key, raw_key])
              }
            }
          } catch (arg0_cov_err) {
            if (!shared_ctrl.signal.aborted)
              console.error(`Failed to fetch raw covariate ${covariate_id}:`, arg0_cov_err)
          } finally {
            cov_wd.cleanup()
          }
        }

        if (raw_covariate && raw_covariate.data.length === decoded.data.length && y_offset > 0) {
          let cov_data = raw_covariate.data
          let h = decoded.height
          let len = decoded.data.length
          let new_total = new Float32Array(len)
          let shifted_cov = shiftRasterNorth(raw_covariate, y_offset)
          let shifted_cov_data = shifted_cov.data
          let tot_data = decoded.data
          let w = decoded.width

          new_total.fill(NaN)

          for (let r = 0; r < h; r++) {
            let row_offset = r*w
            for (let c = 0; c < w; c++) {
              let i = row_offset + c
              let t_val = tot_data[i]
              let c_val = cov_data[i]
              let sc_val = shifted_cov_data[i]

              let rural = Math.max(0, (Number.isNaN(t_val) ? 0 : t_val) - (Number.isNaN(c_val) ? 0 : c_val))

              if ((rural < 0.01 || Number.isNaN(rural)) && !Number.isNaN(c_val) && c_val >= 0.01 && Number.isNaN(sc_val)) {
                let count = 0
                let sum = 0
                for (let dr = -2; dr <= 2; dr++) {
                  let nr = r + dr
                  if (nr >= 0 && nr < h) {
                    let n_row_offset = nr*w
                    for (let dc = -2; dc <= 2; dc++) {
                      let nc = c + dc
                      if (nc >= 0 && nc < w) {
                        let ni = n_row_offset + nc
                        let nu = cov_data[ni]
                        let nt = tot_data[ni]
                        if (Number.isNaN(nu) && !Number.isNaN(nt) && nt >= 0.01) {
                          sum += nt
                          count++
                        }
                      }
                    }
                  }
                }
                if (count > 0)
                  rural = Math.round(sum/count)
              }

              let tot = rural + (Number.isNaN(sc_val) ? 0 : sc_val)
              if (tot >= 0.01)
                new_total[i] = tot
            }
          }
          decoded = buildDecodedRasterResult(new_total, decoded.width, decoded.height)
        }
      }

      //Mask uninhabited cells (< threshold) in population rasters
      if (min_threshold !== undefined) {
        let d = decoded.data
        let len = d.length
        let has_under_threshold = false
        for (let i = 0; i < len; i++) {
          let p = d[i]
          if (!Number.isNaN(p) && p < min_threshold) {
            d[i] = NaN
            has_under_threshold = true
          }
        }
        if (has_under_threshold)
          decoded = buildDecodedRasterResult(d, decoded.width, decoded.height)
      }

      //Mask uninhabited cells as NaN if layer requires human habitation
      if (!can_be_uninhabited && !is_pop_layer) {
        let pop_raster = await fetchSingleDecodedRasterAsync(
          'population_total',
          year,
          {},
          'float32',
          cache,
          false,
          undefined,
          shared_ctrl.signal,
          true,
          threshold !== undefined ? threshold : 0.01
        )
        let pop_data = pop_raster?.data
        if (pop_data && pop_data.length === decoded.data.length) {
          let d = decoded.data
          let len = d.length
          let pop_threshold = threshold !== undefined ? threshold : 0.01
          for (let i = 0; i < len; i++) {
            let p = pop_data[i]
            if (p < pop_threshold || Number.isNaN(p))
              d[i] = NaN
          }
          decoded = buildDecodedRasterResult(d, decoded.width, decoded.height)
        }
      }

      putRasterCacheEntry(cache, cache_key, decoded, cache_key, allow_timelapse_network)
      return decoded
    } catch (arg0_e: any) {
      if (arg0_e?.name !== 'AbortError' && arg0_e?.name !== 'TimeoutError' && !shared_ctrl.signal.aborted)
        console.error(`Failed to fetch raster for ${layer_id} at year ${year}:`, arg0_e)
      return null
    } finally {
      if (in_flight_fetches.get(cache_key) === entry)
        in_flight_fetches.delete(cache_key)
    }
  })()

  entry.promise = pending_promise
  in_flight_fetches.set(cache_key, entry)

  //Return statement
  return attachInFlightSubscriber(cache_key, entry, signal)
}


/**
 * Fetches and decodes a GeoPNG raster (or composited multi-selector sum) from backend API.
 * Multi-select composites run with bounded concurrency and streaming accumulation so clicking
 * "All" on high-cardinality selectors (e.g. age_sex 36 combos) never exhausts browser sockets or RAM.
 *
 * @param {string} arg0_layer_id
 * @param {number} arg1_year
 * @param {Record<string, string | string[]>} arg2_selectors
 * @param {DataFormat} arg3_format
 * @param {Map<string, DecodedRaster>} arg4_cache
 * @param {boolean} [arg5_has_selectors]
 * @param {number | { covariate?: string; x?: number; y?: number }} [arg6_pixel_offset]
 * @param {AbortSignal} [arg7_signal]
 * @param {boolean} [arg8_can_be_uninhabited]
 * @param {number} [arg9_threshold]
 * @param {'0' | 'full'} [arg10_lod]
 * @param {boolean} [arg11_enable_direct_gpu]
 * @param {'high' | 'low'} [arg12_priority]
 * @param {boolean} [arg13_allow_timelapse_network]
 *
 * @returns {Promise<DecodedRaster | null>}
 */
export async function fetchRasterKeyframe (
  arg0_layer_id: string,
  arg1_year: number,
  arg2_selectors: Record<string, string | string[]>,
  arg3_format: DataFormat,
  arg4_cache: Map<string, DecodedRaster>,
  arg5_has_selectors?: boolean,
  arg6_pixel_offset?: number | { covariate?: string; x?: number; y?: number },
  arg7_signal?: AbortSignal,
  arg8_can_be_uninhabited?: boolean,
  arg9_threshold?: number,
  arg10_lod?: '0' | 'full',
  arg11_enable_direct_gpu?: boolean,
  arg12_priority?: 'high' | 'low',
  arg13_allow_timelapse_network?: boolean
): Promise<DecodedRaster | null> {
  //Convert from parameters
  let allow_timelapse_network = Boolean(arg13_allow_timelapse_network)
  let cache = arg4_cache
  let can_be_uninhabited = Boolean(arg8_can_be_uninhabited)
  let enable_direct_gpu = arg11_enable_direct_gpu !== false
  let format = arg3_format
  let has_selectors = Boolean(arg5_has_selectors)
  let layer_id = arg0_layer_id
  let lod: '0' | 'full' = 'full'
  let pixel_offset = arg6_pixel_offset
  let priority: 'high' | 'low' = arg12_priority === 'low' ? 'low' : 'high'
  let selectors = arg2_selectors
  let signal = arg7_signal
  let threshold = (arg9_threshold !== undefined) ? Number(arg9_threshold) : undefined
  let year = arg1_year
  void arg10_lod

  //Declare local instance variables
  let base_composite_key: string
  let combinations = has_selectors ? getSelectorCombinations(selectors) : [{}]
  let composite_cache_key: string
  let po_key = typeof pixel_offset === 'number'
    ? `po${pixel_offset}`
    : (pixel_offset && typeof pixel_offset === 'object' && pixel_offset.covariate
      ? `po${pixel_offset.y || 0}_${pixel_offset.covariate}`
      : 'po0')
  let sel_keys = has_selectors ? Object.keys(selectors).sort() : []
  let sel_part = sel_keys.map((arg0_k) => {
    let val = selectors[arg0_k]
    let str_val = Array.isArray(val) ? val.slice().sort().join(',') : val
    return `${arg0_k}=${str_val}`
  }).join(':')

  //Construct composite_cache_key (always full-resolution)
  base_composite_key = has_selectors && sel_part.length > 0
    ? `${layer_id}:${sel_part}:${year}:${format}:${po_key}`
    : `${layer_id}:${year}:${format}:${po_key}`
  composite_cache_key = base_composite_key

  //Guard clauses
  if (cache.has(base_composite_key))
    return cache.get(base_composite_key)!

  if (signal?.aborted)
    return null

  if (combinations.length <= 1) {
    let single_sel = combinations[0] || {}
    return fetchSingleDecodedRasterAsync(
      layer_id,
      year,
      single_sel,
      format,
      cache,
      has_selectors,
      pixel_offset,
      signal,
      can_be_uninhabited,
      threshold,
      lod,
      enable_direct_gpu,
      priority,
      allow_timelapse_network
    )
  }

  let existing_composite = in_flight_fetches.get(composite_cache_key)
  if (existing_composite) {
    let is_stale = (Date.now() - existing_composite.lastActivityAt) > IN_FLIGHT_STALE_MS
    if (!existing_composite.controller.signal.aborted && !is_stale)
      return attachInFlightSubscriber(composite_cache_key, existing_composite, signal)
    in_flight_fetches.delete(composite_cache_key)
  }

  //Function body: multi-select Cartesian composite with bounded concurrency & streaming RAM accumulation
  let shared_ctrl = new AbortController()
  let entry: InFlightRasterFetch = {
    controller: shared_ctrl,
    lastActivityAt: Date.now(),
    promise: null as any,
    subscribers: 0,
  }

  let composite_promise = (async (): Promise<DecodedRaster | null> => {
    try {
      let base_full_height = 0
      let base_full_width = 0
      let base_height = 0
      let base_is_lod = false
      let base_width = 0
      let first_raster: DecodedRaster | null = null
      let next_idx = 0
      let sum_data: Float32Array | null = null
      let use_scratch_cache = combinations.length > MAX_COMPOSITE_CONCURRENCY
      let valid_count = 0

      let accumulate_slice = (arg0_r: DecodedRaster): void => {
        entry.lastActivityAt = Date.now()
        valid_count++
        if (valid_count === 1) {
          first_raster = arg0_r
          base_width = arg0_r.width
          base_height = arg0_r.height
          base_full_width = arg0_r.fullWidth || 0
          base_full_height = arg0_r.fullHeight || 0
          base_is_lod = Boolean(arg0_r.isLodPreview)
          return
        }

        let len = base_width*base_height
        if (!sum_data && first_raster) {
          sum_data = new Float32Array(len)
          let first_data = first_raster.data
          for (let idx = 0; idx < len; idx++) {
            let fv = first_data[idx]
            sum_data[idx] = Number.isNaN(fv) ? NaN : fv
          }
          first_raster = null
        }

        if (!sum_data)
          return
        let r_data = arg0_r.data
        if (r_data.length !== len)
          return
        for (let idx = 0; idx < len; idx++) {
          let v = r_data[idx]
          if (Number.isNaN(v))
            sum_data[idx] = NaN
          else if (!Number.isNaN(sum_data[idx]))
            sum_data[idx] += v
        }
      }

      let worker_count = Math.min(MAX_COMPOSITE_CONCURRENCY, combinations.length)
      let workers: Promise<void>[] = []
      for (let w = 0; w < worker_count; w++) {
        workers.push((async () => {
          for (; ; ) {
            if (shared_ctrl.signal.aborted)
              return
            let idx = next_idx++
            if (idx >= combinations.length)
              return
            let comb = combinations[idx]
            //Reuse existing entry from global cache if present; otherwise isolate transient slices in a scratch map
            let comb_keys = Object.keys(comb).sort()
            let comb_sel_part = comb_keys.map((arg0_k) => `${arg0_k}=${comb[arg0_k]}`).join(':')
            let comb_key = comb_sel_part.length > 0
              ? `${layer_id}:${comb_sel_part}:${year}:${format}:${po_key}`
              : `${layer_id}:${year}:${format}:${po_key}`
            let existing_cached = cache.get(comb_key)
            if (existing_cached) {
              accumulate_slice(existing_cached)
              continue
            }
            let slice_cache = use_scratch_cache ? new Map<string, DecodedRaster>() : cache
            let slice_raster = await fetchSingleDecodedRasterAsync(
              layer_id,
              year,
              comb,
              format,
              slice_cache,
              has_selectors,
              pixel_offset,
              shared_ctrl.signal,
              can_be_uninhabited,
              threshold,
              lod,
              false,
              priority,
              false
            )
            if (slice_raster && !shared_ctrl.signal.aborted)
              accumulate_slice(slice_raster)
            if (use_scratch_cache)
              slice_cache.clear()
          }
        })())
      }

      await Promise.all(workers)
      if (shared_ctrl.signal.aborted || valid_count === 0)
        return null

      let composite: DecodedRaster
      if (valid_count === 1 && first_raster) {
        composite = first_raster
      } else if (sum_data) {
        composite = buildDecodedRasterResult(sum_data, base_width, base_height)
        if (base_full_width && base_full_height) {
          composite.fullWidth = base_full_width
          composite.fullHeight = base_full_height
          composite.isLodPreview = base_is_lod
        }
      } else {
        return null
      }

      putRasterCacheEntry(cache, composite_cache_key, composite, composite_cache_key, allow_timelapse_network)
      return composite
    } catch (arg0_err: any) {
      if (arg0_err?.name !== 'AbortError' && !shared_ctrl.signal.aborted)
        console.error(`Failed to composite multi-selector raster for ${layer_id}:`, arg0_err)
      return null
    } finally {
      if (in_flight_fetches.get(composite_cache_key) === entry)
        in_flight_fetches.delete(composite_cache_key)
    }
  })()

  entry.promise = composite_promise
  in_flight_fetches.set(composite_cache_key, entry)

  //Return statement
  return attachInFlightSubscriber(composite_cache_key, entry, signal)
}


/**
 * Fetches and interpolates rasters between bounding keyframe years for arbitrary timeline years.
 *
 * @param {string} arg0_layer_id
 * @param {number} arg1_timeline_year
 * @param {number[]} arg2_available_years
 * @param {Record<string, string | string[]>} arg3_selectors
 * @param {DataFormat} arg4_format
 * @param {Map<string, DecodedRaster>} arg5_cache
 * @param {boolean} [arg6_has_selectors]
 * @param {number | { covariate?: string; x?: number; y?: number }} [arg7_pixel_offset]
 * @param {boolean} [arg8_snap_to_keyframes]
 * @param {AbortSignal} [arg9_signal]
 * @param {boolean} [arg10_can_be_uninhabited]
 * @param {number} [arg11_threshold]
 *
 * @returns {Promise<DecodedRaster | null>}
 */
export async function fetchInterpolatedRasterAsync (
  arg0_layer_id: string,
  arg1_timeline_year: number,
  arg2_available_years: number[],
  arg3_selectors: Record<string, string | string[]>,
  arg4_format: DataFormat,
  arg5_cache: Map<string, DecodedRaster>,
  arg6_has_selectors?: boolean,
  arg7_pixel_offset?: number | { covariate?: string; x?: number; y?: number },
  arg8_snap_to_keyframes?: boolean,
  arg9_signal?: AbortSignal,
  arg10_can_be_uninhabited?: boolean,
  arg11_threshold?: number
): Promise<DecodedRaster | null> {
  //Convert from parameters
  let cache = arg5_cache
  let can_be_uninhabited = Boolean(arg10_can_be_uninhabited)
  let format = arg4_format
  let has_selectors = Boolean(arg6_has_selectors)
  let layer_id = arg0_layer_id
  let pixel_offset = arg7_pixel_offset
  let selectors = arg3_selectors
  let signal = arg9_signal
  let snap_to_keyframes = Boolean(arg8_snap_to_keyframes)
  let threshold = (arg11_threshold !== undefined) ? Number(arg11_threshold) : undefined
  let timeline_year = arg1_timeline_year
  let years = arg2_available_years

  //Guard clauses
  if (!years || years.length === 0)
    return fetchRasterKeyframe(layer_id, timeline_year, selectors, format, cache, has_selectors, pixel_offset, signal, can_be_uninhabited, threshold)

  //Declare local instance variables
  let next_year = years[years.length - 1]
  let prev_year = years[0]
  let primary_year: number

  //Function body
  for (let i = 0; i < years.length; i++) {
    if (years[i] <= timeline_year)
      prev_year = years[i]
    if (years[i] >= timeline_year) {
      next_year = years[i]
      break
    }
  }

  if (snap_to_keyframes || prev_year === next_year || timeline_year <= prev_year || timeline_year >= next_year) {
    primary_year = snap_to_keyframes
      ? (Math.abs(timeline_year - prev_year) <= Math.abs(timeline_year - next_year) ? prev_year : next_year)
      : prev_year
    return fetchRasterKeyframe(layer_id, primary_year, selectors, format, cache, has_selectors, pixel_offset, signal, can_be_uninhabited, threshold)
  }

  let [r_a, r_b] = await Promise.all([
    fetchRasterKeyframe(layer_id, prev_year, selectors, format, cache, has_selectors, pixel_offset, signal, can_be_uninhabited, threshold),
    fetchRasterKeyframe(layer_id, next_year, selectors, format, cache, has_selectors, pixel_offset, signal, can_be_uninhabited, threshold),
  ])

  if (r_a && r_b) {
    let t = (timeline_year - prev_year)/(next_year - prev_year)
    return interpolateRasters(r_a, r_b, t, !can_be_uninhabited)
  }

  //Return statement
  return r_a || r_b || null
}
