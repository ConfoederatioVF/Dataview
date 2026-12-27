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
import { estimateRasterMemoryBytes } from '@/framework/geopng/raster_pixel_utils'
import { fetchTimelapsePackFrameAsync, getTimelapsePackFrameSync } from './timelapse_pack_client'

/**
 * Computes Cartesian product of selector choices.
 *
 * @param {Record<string, string | string[]>} arg0_selectors
 *
 * @returns {Array<Record<string, string>>}
 */
export function getSelectorCombinations (
  arg0_selectors: Record<string, string | string[]>
): Array<Record<string, string>> {
  //Convert from parameters
  let selectors = arg0_selectors

  //Declare local instance variables
  let combinations: Array<Record<string, string>> = [{}]
  let keys = Object.keys(selectors)

  //Function body
  for (let i = 0; i < keys.length; i++) {
    let k = keys[i]
    let raw_val = selectors[k]
    let val_array = Array.isArray(raw_val) ? raw_val : [raw_val]
    if (val_array.length === 0)
      continue

    let next_combinations: Array<Record<string, string>> = []
    for (let x = 0; x < combinations.length; x++) {
      let current = combinations[x]
      for (let y = 0; y < val_array.length; y++) {
        let v = val_array[y]
        next_combinations.push({
          ...current,
          [k]: v,
        })
      }
    }
    combinations = next_combinations
  }

  //Return statement
  return combinations
}

/**
 * Shifts a decoded raster vertically north by the specified number of pixels.
 *
 * @param {DecodedRaster} arg0_raster
 * @param {number} arg1_pixels
 *
 * @returns {DecodedRaster}
 */
export function shiftRasterNorth (
  arg0_raster: DecodedRaster,
  arg1_pixels: number
): DecodedRaster {
  //Convert from parameters
  let pixels = Math.max(0, Math.round(arg1_pixels))
  let raster = arg0_raster

  //Guard clauses
  if (pixels === 0)
    return raster

  //Declare local instance variables
  let dst_data: Float32Array
  let h = raster.height
  let src_data = raster.data
  let w = raster.width

  //Function body
  dst_data = new Float32Array(w*h)
  dst_data.fill(NaN)

  for (let r = 0; r < h; r++) {
    let src_r = r + pixels
    if (src_r < h) {
      let dst_offset = r*w
      let src_offset = src_r*w
      for (let c = 0; c < w; c++)
        dst_data[dst_offset + c] = src_data[src_offset + c]
    }
  }

  //Return statement
  return buildDecodedRasterResult(
    dst_data,
    w,
    h,
    raster.min,
    raster.max,
    raster.mean,
    raster.stdDev,
    raster.validCount,
    raster.totalCells
  )
}

let global_active_raster_count = 1
let global_multi_raster_preserve_keys = new Set<string>()

/**
 * Registers the set of live/lookahead cache keys belonging to all simultaneously enabled rasters
 * so cache culling triggered by one raster never evicts another stacked raster's active frame.
 *
 * @param {string[]} arg0_keys
 * @param {number} [arg1_active_raster_count=1]
 *
 * @returns {void}
 */
export function setGlobalMultiRasterPreserveKeys (
  arg0_keys: string[],
  arg1_active_raster_count?: number
): void {
  //Convert from parameters
  let active_count = Math.max(1, Math.min(4, Math.round(arg1_active_raster_count ?? 1)))
  let keys = arg0_keys || []

  //Function body
  global_active_raster_count = active_count
  global_multi_raster_preserve_keys.clear()
  for (let i = 0; i < keys.length; i++)
    if (keys[i])
      global_multi_raster_preserve_keys.add(keys[i])
}

/**
 * Computes the dynamic in-memory raster cache entry and byte ceilings for the current heap
 * pressure and stacked raster count.
 *
 * @param {boolean} arg0_is_playing
 * @param {number} [arg1_active_layer_count]
 *
 * @returns {{ active_count: number; is_memory_pressured: boolean; max_full_bytes: number; max_full_entries: number; max_lod0_entries: number }}
 */
function getRasterCacheLimits (
  arg0_is_playing: boolean,
  arg1_active_layer_count?: number
): {
  active_count: number
  is_memory_pressured: boolean
  max_full_bytes: number
  max_full_entries: number
  max_lod0_entries: number
} {
  //Convert from parameters
  let active_count = Math.max(1, Math.min(4, Math.round(arg1_active_layer_count ?? global_active_raster_count)))
  let is_playing = Boolean(arg0_is_playing)

  //Declare local instance variables
  let base_full_entries: number
  let is_memory_pressured = false
  let max_full_bytes: number
  let max_full_entries: number
  let max_lod0_entries: number
  let memory_info = (performance as any)?.memory

  //Function body
  if (memory_info && memory_info.jsHeapSizeLimit > 0) {
    let heap_ratio = memory_info.usedJSHeapSize/memory_info.jsHeapSizeLimit
    if (heap_ratio > 0.6)
      is_memory_pressured = true
  }

  base_full_entries = is_playing ? (is_memory_pressured ? 3 : 5) : (is_memory_pressured ? 4 : 10)
  max_full_entries = base_full_entries*active_count
  max_full_bytes = (is_memory_pressured ? 96 : (is_playing ? 224 : 320))*1024*1024
  max_lod0_entries = is_memory_pressured ? 30 : 90

  //Return statement
  return {
    active_count,
    is_memory_pressured,
    max_full_bytes,
    max_full_entries,
    max_lod0_entries,
  }
}


/**
 * Returns whether `arg0_cache` has entry and byte headroom below its dynamic culling limits
 * to retain an additional speculative lookahead frame without evicting earlier lookahead entries.
 *
 * @param {Map<string, DecodedRaster>} arg0_cache
 * @param {boolean} [arg1_is_playing=false]
 * @param {number} [arg2_active_layer_count]
 *
 * @returns {boolean}
 */
export function hasRasterCacheHeadroom (
  arg0_cache: Map<string, DecodedRaster>,
  arg1_is_playing?: boolean,
  arg2_active_layer_count?: number
): boolean {
  //Convert from parameters
  let active_layer_count = arg2_active_layer_count
  let cache = arg0_cache
  let is_playing = Boolean(arg1_is_playing)

  //Declare local instance variables
  let full_count = 0
  let limits = getRasterCacheLimits(is_playing, active_layer_count)
  let speculative_margin_bytes = 16*1024*1024
  let total_full_bytes = 0

  //Function body
  for (let [k, raster] of cache.entries()) {
    if (k.startsWith('raw:') || k.endsWith(':lod0'))
      continue
    full_count++
    total_full_bytes += estimateRasterMemoryBytes(raster)
  }

  //Return statement
  return (full_count + 1) <= limits.max_full_entries && (total_full_bytes + speculative_margin_bytes) <= limits.max_full_bytes
}


/**
 * Culls the in-memory raster cache dynamically based on memory pressure and active stacked raster count.
 *
 * @param {Map<string, DecodedRaster>} arg0_cache
 * @param {string | string[]} [arg1_preserve_keys]
 * @param {boolean} [arg2_is_playing=false]
 * @param {number} [arg3_active_layer_count]
 *
 * @returns {void}
 */
export function cullRasterCache (
  arg0_cache: Map<string, DecodedRaster>,
  arg1_preserve_keys?: string | string[],
  arg2_is_playing?: boolean,
  arg3_active_layer_count?: number
): void {
  //Convert from parameters
  let active_layer_count = arg3_active_layer_count
  let cache = arg0_cache
  let is_playing = Boolean(arg2_is_playing)
  let preserve_keys_raw = arg1_preserve_keys

  //Declare local instance variables
  let limits = getRasterCacheLimits(is_playing, active_layer_count)
  let max_allowed_entries: number
  let max_full_bytes = limits.max_full_bytes
  let max_full_entries = limits.max_full_entries
  let max_lod0_entries = limits.max_lod0_entries
  let min_required: number
  let preserve_set = new Set<string>()

  //Function body
  if (typeof preserve_keys_raw === 'string') {
    preserve_set.add(preserve_keys_raw)
  } else if (Array.isArray(preserve_keys_raw)) {
    for (let i = 0; i < preserve_keys_raw.length; i++)
      preserve_set.add(preserve_keys_raw[i])
  }
  global_multi_raster_preserve_keys.forEach((arg0_k) => preserve_set.add(arg0_k))

  min_required = Math.max(1, preserve_set.size)
  max_allowed_entries = Math.max(max_full_entries, min_required)

  let full_keys: string[] = []
  let lod0_keys: string[] = []
  let raw_keys: string[] = []
  let total_full_bytes = 0
  for (let k of cache.keys()) {
    if (k.startsWith('raw:'))
      raw_keys.push(k)
    else if (k.endsWith(':lod0'))
      lod0_keys.push(k)
    else {
      full_keys.push(k)
      total_full_bytes += estimateRasterMemoryBytes(cache.get(k))
    }
  }

  //Evict raw covariates first if full cache is over budget
  if ((full_keys.length + raw_keys.length) > max_allowed_entries || total_full_bytes > max_full_bytes) {
    let excess_raw = (full_keys.length + raw_keys.length) - max_allowed_entries
    for (let i = 0; i < raw_keys.length && (excess_raw > 0 || total_full_bytes > max_full_bytes); i++) {
      let k = raw_keys[i]
      if (!preserve_set.has(k)) {
        cache.delete(k)
        excess_raw--
      }
    }
  }

  //Keep heavy 4K full-resolution entries strictly bounded by both entry count AND actual ArrayBuffer bytes
  if (full_keys.length > max_allowed_entries || total_full_bytes > max_full_bytes) {
    let rem_full = full_keys.length
    for (let i = 0; i < full_keys.length && (rem_full > max_allowed_entries || total_full_bytes > max_full_bytes); i++) {
      let k = full_keys[i]
      if (!preserve_set.has(k)) {
        let entry_bytes = estimateRasterMemoryBytes(cache.get(k))
        cache.delete(k)
        rem_full--
        total_full_bytes = Math.max(0, total_full_bytes - entry_bytes)
      }
    }
  }

  //Keep tiny 540x270 LOD0 playback frames resident up to max_lod0_entries (~45 MB for 80 frames)
  if (lod0_keys.length > max_lod0_entries) {
    let excess_lod0 = lod0_keys.length - max_lod0_entries
    for (let i = 0; i < lod0_keys.length && excess_lod0 > 0; i++) {
      let k = lod0_keys[i]
      if (!preserve_set.has(k)) {
        cache.delete(k)
        excess_lod0--
      }
    }
  }
}


/**
 * Inserts or refreshes an entry in `arg0_cache` and immediately enforces bounded entry and byte limits
 * so synchronous `DVTP1` timelapse pack hits can never grow `raster_cache_ref` unboundedly.
 *
 * @param {Map<string, DecodedRaster>} arg0_cache
 * @param {string} arg1_key
 * @param {DecodedRaster} arg2_raster
 * @param {string | string[]} [arg3_preserve_keys]
 * @param {boolean} [arg4_is_playing=false]
 * @param {number} [arg5_active_layer_count]
 *
 * @returns {void}
 */
export function putRasterCacheEntry (
  arg0_cache: Map<string, DecodedRaster>,
  arg1_key: string,
  arg2_raster: DecodedRaster,
  arg3_preserve_keys?: string | string[],
  arg4_is_playing?: boolean,
  arg5_active_layer_count?: number
): void {
  //Convert from parameters
  let active_count = arg5_active_layer_count
  let cache = arg0_cache
  let is_playing = Boolean(arg4_is_playing)
  let key = arg1_key
  let preserve_keys = arg3_preserve_keys
  let raster = arg2_raster

  //Function body
  if (cache.has(key))
    cache.delete(key)
  cache.set(key, raster)
  cullRasterCache(cache, preserve_keys ?? key, is_playing, active_count)
}

interface InFlightRasterFetch {
  promise: Promise<DecodedRaster | null>
  signal?: AbortSignal
  startedAt: number
}

let IN_FLIGHT_STALE_MS = 22000
let RASTER_FETCH_TIMEOUT_MS = 20000
let in_flight_fetches = new Map<string, InFlightRasterFetch>()

if (typeof window !== 'undefined') {
  let sweepStaleInFlight = (): void => {
    let now = Date.now()
    in_flight_fetches.forEach((arg0_entry, arg1_key) => {
      if (arg0_entry.signal?.aborted || (now - arg0_entry.startedAt) > IN_FLIGHT_STALE_MS)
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
    in_flight_fetches.clear()
  })
}


/**
 * Combines an optional caller AbortSignal with an automatic stall watchdog timeout so dropped
 * sockets, Vite HMR reloads, or proxy stalls can never wedge a raster fetch permanently.
 *
 * @param {AbortSignal | undefined} arg0_caller_signal
 * @param {number} arg1_timeout_ms
 *
 * @returns {{ cleanup: () => void; signal: AbortSignal }}
 */
function createWatchdogSignal (
  arg0_caller_signal: AbortSignal | undefined,
  arg1_timeout_ms: number
): { cleanup: () => void; signal: AbortSignal } {
  let ctrl = new AbortController()
  let timer = setTimeout(() => {
    try {
      ctrl.abort(new DOMException('Raster fetch watchdog timeout', 'TimeoutError'))
    } catch {}
  }, arg1_timeout_ms)
  let on_caller_abort = () => {
    clearTimeout(timer)
    try {
      ctrl.abort(arg0_caller_signal?.reason)
    } catch {}
  }
  if (arg0_caller_signal) {
    if (arg0_caller_signal.aborted)
      on_caller_abort()
    else
      arg0_caller_signal.addEventListener('abort', on_caller_abort, { once: true })
  }
  return {
    cleanup: () => {
      clearTimeout(timer)
      if (arg0_caller_signal)
        arg0_caller_signal.removeEventListener('abort', on_caller_abort)
    },
    signal: ctrl.signal,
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
  arg12_priority?: 'high' | 'low'
): Promise<DecodedRaster | null> {
  //Convert from parameters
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

  //Declare local instance variables
  let base_cache_key: string
  let cache_key: string
  let pending_promise: Promise<DecodedRaster | null> | null = null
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
    let tp_sync = getTimelapsePackFrameSync(layer_id, year)
    if (tp_sync) {
      putRasterCacheEntry(cache, cache_key, tp_sync, cache_key, true)
      return tp_sync
    }
  }

  if (signal?.aborted)
    return null

  let existing_in_flight = in_flight_fetches.get(cache_key)
  if (existing_in_flight) {
    let is_stale = (Date.now() - existing_in_flight.startedAt) > IN_FLIGHT_STALE_MS
    if (!existing_in_flight.signal?.aborted && !is_stale)
      return existing_in_flight.promise
    in_flight_fetches.delete(cache_key)
  }

  let watchdog = createWatchdogSignal(signal, RASTER_FETCH_TIMEOUT_MS)
  let eff_signal = watchdog.signal

  pending_promise = (async () => {
    try {
      //Ultra-fast DVTP1 Timelapse Pack path (32-frame batched sequential read + GPU base+delta for Elevation & Uint8 for Holdridge)
      if (!has_selectors && !pixel_offset && !(typeof window !== 'undefined' && (window as any).__rasterBypassRamCache)) {
        let tp_raster = await fetchTimelapsePackFrameAsync(layer_id, year)
        if (tp_raster) {
          cache.set(cache_key, tp_raster)
          cullRasterCache(cache, cache_key)
          return tp_raster
        }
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

      let bin_resp: Response | null = null
      try {
        bin_resp = await fetch(`/api/raster/bin?${bin_params.toString()}`, { signal: eff_signal })
      } catch (arg0_net_err: any) {
        //Single automatic retry on transient network/HMR hiccup when caller did NOT explicitly abort
        if (!signal?.aborted && arg0_net_err?.name !== 'AbortError') {
          let retry_wd = createWatchdogSignal(signal, RASTER_FETCH_TIMEOUT_MS)
          try {
            bin_resp = await fetch(`/api/raster/bin?${bin_params.toString()}`, { signal: retry_wd.signal })
          } catch {
            bin_resp = null
          } finally {
            retry_wd.cleanup()
          }
        } else {
          throw arg0_net_err
        }
      }
      if (bin_resp && bin_resp.ok) {
        let parsed = await decodeDvrsResponseStreamAsync(bin_resp, {
          enableDirectGpuUpload: enable_direct_gpu,
          gpuSlotId: layer_id,
          signal: eff_signal,
        })
        if (parsed && parsed.isServerProcessed) {
          cache.set(cache_key, parsed.raster)
          cullRasterCache(cache, cache_key)
          return parsed.raster
        }
      }

      //Legacy fallback: raw GeoPNG streaming + worker fast-png decode
      let resp = await fetch(`/api/raster/file?${query_params.toString()}`, { signal: eff_signal })
      if (!resp.ok)
        return null

      let buf = await resp.arrayBuffer()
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
          try {
            let cov_resp = await fetch(`/api/raster/file?layer=${covariate_id}&year=${year.toString()}`, { signal })
            if (cov_resp.ok) {
              let cov_buf = await cov_resp.arrayBuffer()
              let is_cov_stadester = covariate_id === 'population_total' ||
                covariate_id === 'population_rural' ||
                covariate_id === 'population_urban' ||
                covariate_id === 'population_density' ||
                covariate_id.includes('stadester')
              let cov_threshold = is_cov_stadester ? 0.01 : undefined
              raw_covariate = await decodeRawGeoPngBufferAsync(new Uint8Array(cov_buf), format, cov_threshold)
              putRasterCacheEntry(cache, raw_key, raw_covariate, [cache_key, raw_key])
            }
          } catch (arg0_cov_err) {
            console.error(`Failed to fetch raw covariate ${covariate_id}:`, arg0_cov_err)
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
          signal,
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

      cache.set(cache_key, decoded)
      cullRasterCache(cache, cache_key)
      return decoded
    } catch (arg0_e: any) {
      if (arg0_e?.name !== 'AbortError' && arg0_e?.name !== 'TimeoutError')
        console.error(`Failed to fetch raster for ${layer_id} at year ${year}:`, arg0_e)
      return null
    } finally {
      watchdog.cleanup()
      if (in_flight_fetches.get(cache_key)?.promise === pending_promise)
        in_flight_fetches.delete(cache_key)
    }
  })()

  in_flight_fetches.set(cache_key, { promise: pending_promise, signal: eff_signal, startedAt: Date.now() })
  if (signal) {
    signal.addEventListener('abort', () => {
      if (in_flight_fetches.get(cache_key)?.promise === pending_promise)
        in_flight_fetches.delete(cache_key)
    }, { once: true })
  }
  return pending_promise
}

/**
 * Fetches and decodes a GeoPNG raster (or composited multi-selector sum) from backend API.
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
  arg12_priority?: 'high' | 'low'
): Promise<DecodedRaster | null> {
  //Convert from parameters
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

  //Declare local instance variables
  let base_composite_key: string
  let combinations = has_selectors ? getSelectorCombinations(selectors) : [{}]
  let composite_cache_key: string
  let composite_promise: Promise<DecodedRaster | null> | null = null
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

  //Fast path: already in cache
  if (cache.has(base_composite_key))
    return cache.get(base_composite_key)!

  if (signal?.aborted)
    return null

  let existing_composite = in_flight_fetches.get(composite_cache_key)
  if (existing_composite && !existing_composite.signal?.aborted)
    return existing_composite.promise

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
      priority
    )
  }

  //Multi-select Cartesian composite
  composite_promise = (async () => {
    try {
      let raster_promises = combinations.map((arg0_comb) =>
        fetchSingleDecodedRasterAsync(
          layer_id,
          year,
          arg0_comb,
          format,
          cache,
          has_selectors,
          pixel_offset,
          signal,
          can_be_uninhabited,
          threshold,
          lod,
          false,
          priority
        )
      )
      let results = await Promise.all(raster_promises)
      let valid_rasters = results.filter((arg0_r): arg0_r is DecodedRaster => arg0_r !== null)

      if (valid_rasters.length === 0)
        return null

      let composite: DecodedRaster
      if (valid_rasters.length === 1) {
        composite = valid_rasters[0]
      } else {
        let base = valid_rasters[0]
        let len = base.width*base.height
        let sum_data = new Float32Array(len)

        for (let i = 0; i < valid_rasters.length; i++) {
          let r_data = valid_rasters[i].data
          if (r_data.length !== len)
            continue
          for (let idx = 0; idx < len; idx++) {
            let v = r_data[idx]
            if (Number.isNaN(v)) {
              sum_data[idx] = NaN
            } else if (!Number.isNaN(sum_data[idx])) {
              sum_data[idx] += v
            }
          }
        }

        composite = buildDecodedRasterResult(sum_data, base.width, base.height)
        if (base.fullWidth && base.fullHeight) {
          composite.fullWidth = base.fullWidth
          composite.fullHeight = base.fullHeight
          composite.isLodPreview = Boolean(base.isLodPreview)
        }
      }

      cache.set(composite_cache_key, composite)
      cullRasterCache(cache, composite_cache_key)
      return composite
    } catch (arg0_err: any) {
      if (arg0_err?.name !== 'AbortError')
        console.error(`Failed to composite multi-selector raster for ${layer_id}:`, arg0_err)
      return null
    } finally {
      if (in_flight_fetches.get(composite_cache_key)?.promise === composite_promise)
        in_flight_fetches.delete(composite_cache_key)
    }
  })()

  in_flight_fetches.set(composite_cache_key, { promise: composite_promise, signal, startedAt: Date.now() })
  if (signal) {
    signal.addEventListener('abort', () => {
      if (in_flight_fetches.get(composite_cache_key)?.promise === composite_promise)
        in_flight_fetches.delete(composite_cache_key)
    }, { once: true })
  }
  return composite_promise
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


/**
 * Performs a synchronous render-pass cache lookup during live playback so cached keyframes swap
 * in < 0,05 ms without extra React effect churn or backward jumps on gap years.
 *
 * @param {object} arg0_opts
 *
 * @returns {{ raster: DecodedRaster; year: number } | null}
 */
export function resolveSyncPlaybackRaster (arg0_opts: {
  activeLayer: any
  activeLayerId: string
  cache: Map<string, DecodedRaster>
  dataFormat: DataFormat
  lastSync: { layer_sel: string; raster: DecodedRaster; year: number } | null
  selPart: string
  snapToKeyframes: boolean
  timelineYear: number
}): { layerSel: string; raster: DecodedRaster; year: number } | null {
  //Convert from parameters
  let active_layer = arg0_opts.activeLayer
  let active_layer_id = arg0_opts.activeLayerId
  let cache = arg0_opts.cache
  let data_format = arg0_opts.dataFormat
  let last_sync = arg0_opts.lastSync
  let s_sel_part = arg0_opts.selPart
  let snap_to_keyframes = arg0_opts.snapToKeyframes
  let timeline_year = arg0_opts.timelineYear

  //Declare local instance variables
  let s_years = active_layer.available_years || active_layer.years || []

  //Guard clauses
  if (s_years.length === 0)
    return null

  //Function body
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

  let target_sync_yr = snap_to_keyframes
    ? (Math.abs(timeline_year - sp_yr) <= Math.abs(timeline_year - sn_yr) ? sp_yr : sn_yr)
    : sp_yr
  let s_fmt: DataFormat = (active_layer.encoding as DataFormat) || active_layer.format || data_format
  let s_po = active_layer.pixel_offset
  let s_po_key = typeof s_po === 'number'
    ? `po${s_po}`
    : (s_po && typeof s_po === 'object' && s_po.covariate ? `po${s_po.y || 0}_${s_po.covariate}` : 'po0')
  let s_key = s_sel_part.length > 0
    ? `${active_layer_id}:${s_sel_part}:${target_sync_yr}:${s_fmt}:${s_po_key}`
    : `${active_layer_id}:${target_sync_yr}:${s_fmt}:${s_po_key}`
  let cur_layer_sel = `${active_layer_id}:${s_sel_part}`
  let exact_hit = cache.get(s_key) || cache.get(`${s_key}:lod0`)
  if (exact_hit)
    return { layerSel: cur_layer_sel, raster: exact_hit, year: target_sync_yr }

  let held_sync = last_sync?.layer_sel === cur_layer_sel ? last_sync : null
  let cur_disp = held_sync && held_sync.year <= target_sync_yr ? held_sync.year : -Infinity
  let prefix = s_sel_part.length > 0 ? `${active_layer_id}:${s_sel_part}:` : `${active_layer_id}:`
  let suffix = `:${s_fmt}:${s_po_key}`
  let lod_suffix = `${suffix}:lod0`
  let best_y = cur_disp
  let best_r: DecodedRaster | null = held_sync && held_sync.year <= target_sync_yr ? held_sync.raster : null
  let best_is_lod = Boolean(best_r?.isLodPreview)

  for (let [ck, cr] of cache.entries()) {
    if (!ck.startsWith(prefix))
      continue
    let is_lod = ck.endsWith(lod_suffix)
    if (!is_lod && !ck.endsWith(suffix))
      continue
    let yr_val = Number(ck.slice(prefix.length, ck.length - (is_lod ? lod_suffix.length : suffix.length)))
    if (Number.isFinite(yr_val) && yr_val <= target_sync_yr && (yr_val > best_y || (yr_val === best_y && (!best_r || (best_is_lod && !is_lod))))) {
      best_y = yr_val
      best_r = cr
      best_is_lod = is_lod
    }
  }

  //Return statement
  return best_r ? { layerSel: cur_layer_sel, raster: best_r, year: best_y } : null
}

