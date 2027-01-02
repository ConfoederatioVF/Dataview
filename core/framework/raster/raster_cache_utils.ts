/**
 * Raster cache management, selector resolution, spatial shift helpers, and activity-aware
 * fetch stall watchdogs shared across the raster loading pipelines.
 *
 * @module core/framework/raster/raster_cache_utils
 */

import type { DataFormat, DecodedRaster } from '@/framework/geopng/types'
import { buildDecodedRasterResult } from '@/framework/geopng/decoder'
import { estimateRasterMemoryBytes } from '@/framework/geopng/raster_pixel_utils'
import { UfDate } from '@framework/utils/uf_date'
import type { ParsedDataLayer } from '@server/layer_parser'

export interface StallWatchdogHandle {
  cleanup: () => void
  signal: AbortSignal
  touch: () => void
}

export interface StallWatchdogOptions {
  headerTimeoutMs?: number
  maxTotalMs?: number
  onActivity?: () => void
  stallTimeoutMs?: number
}

let DEFAULT_HEADER_TIMEOUT_MS = 45000
let DEFAULT_MAX_TOTAL_MS = 180000
let DEFAULT_STALL_TIMEOUT_MS = 25000
let global_active_raster_count = 1
let global_multi_raster_preserve_keys = new Set<string>()


/**
 * Combines an optional parent AbortSignal with an activity/stall-aware watchdog so slow remote
 * links never time out while actively receiving bytes, while wedged connections fail cleanly.
 *
 * @param {AbortSignal | undefined} arg0_parent_signal
 * @param {StallWatchdogOptions} [arg1_options]
 *
 * @returns {StallWatchdogHandle}
 */
export function createStallWatchdogSignal (
  arg0_parent_signal: AbortSignal | undefined,
  arg1_options?: StallWatchdogOptions
): StallWatchdogHandle {
  //Convert from parameters
  let options = arg1_options || {}
  let parent_signal = arg0_parent_signal

  //Declare local instance variables
  let ctrl = new AbortController()
  let header_timeout_ms = options.headerTimeoutMs ?? DEFAULT_HEADER_TIMEOUT_MS
  let max_timer: ReturnType<typeof setTimeout> | null = null
  let max_total_ms = options.maxTotalMs ?? DEFAULT_MAX_TOTAL_MS
  let on_activity = options.onActivity
  let stall_timer: ReturnType<typeof setTimeout> | null = null
  let stall_timeout_ms = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS

  let clear_timers = (): void => {
    if (stall_timer !== null) {
      clearTimeout(stall_timer)
      stall_timer = null
    }
    if (max_timer !== null) {
      clearTimeout(max_timer)
      max_timer = null
    }
  }

  let arm_stall_timer = (arg0_ms: number): void => {
    if (ctrl.signal.aborted)
      return
    if (stall_timer !== null)
      clearTimeout(stall_timer)
    stall_timer = setTimeout(() => {
      stall_timer = null
      try {
        ctrl.abort(new DOMException('Raster fetch stall timeout', 'TimeoutError'))
      } catch {}
    }, arg0_ms)
  }

  let on_parent_abort = (): void => {
    clear_timers()
    try {
      ctrl.abort(parent_signal?.reason)
    } catch {}
  }

  //Function body
  if (parent_signal) {
    if (parent_signal.aborted) {
      on_parent_abort()
    } else {
      parent_signal.addEventListener('abort', on_parent_abort, { once: true })
    }
  }

  if (!ctrl.signal.aborted) {
    arm_stall_timer(header_timeout_ms)
    max_timer = setTimeout(() => {
      max_timer = null
      try {
        ctrl.abort(new DOMException('Raster fetch max duration timeout', 'TimeoutError'))
      } catch {}
    }, max_total_ms)
  }

  //Return statement
  return {
    cleanup: () => {
      clear_timers()
      if (parent_signal)
        parent_signal.removeEventListener('abort', on_parent_abort)
    },
    signal: ctrl.signal,
    touch: () => {
      if (on_activity)
        on_activity()
      arm_stall_timer(stall_timeout_ms)
    },
  }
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


/**
 * Resolves valid variable selector values for a layer, applying default options and optional
 * timeline-month synchronisation consistently across primary, multi-raster, and fast-push pipelines.
 *
 * @param {ParsedDataLayer} arg0_layer
 * @param {Record<string, string | string[]>} arg1_selectors
 * @param {number} arg2_timeline_year
 * @param {boolean} arg3_sync_month
 *
 * @returns {{ effectiveSelectors: Record<string, string | string[]>; hasSelectors: boolean; selPart: string }}
 */
export function resolveEffectiveRasterSelectors (
  arg0_layer: ParsedDataLayer,
  arg1_selectors: Record<string, string | string[]>,
  arg2_timeline_year: number,
  arg3_sync_month: boolean
): { effectiveSelectors: Record<string, string | string[]>; hasSelectors: boolean; selPart: string } {
  //Convert from parameters
  let layer = arg0_layer
  let selectors = arg1_selectors || {}
  let sync_month = Boolean(arg3_sync_month)
  let timeline_year = arg2_timeline_year

  //Declare local instance variables
  let effective_selectors: Record<string, string | string[]> = {}
  let has_selectors = Boolean(layer.variable_selectors && Object.keys(layer.variable_selectors).length > 0)

  //Function body
  if (has_selectors && layer.variable_selectors) {
    let valid_keys = Object.keys(layer.variable_selectors)
    for (let i = 0; i < valid_keys.length; i++) {
      let sk = valid_keys[i]
      let sel_def = layer.variable_selectors[sk]
      let opt_keys = Object.keys(sel_def.options || {})
      let raw_val = selectors[sk]
      let chosen_vals = Array.isArray(raw_val) ? raw_val : [raw_val || opt_keys[0] || '']
      let valid_chosen_vals = chosen_vals.filter((arg0_val) => sel_def.options[arg0_val])
      if (valid_chosen_vals.length === 0 && opt_keys.length > 0)
        valid_chosen_vals = [opt_keys[0]]
      effective_selectors[sk] = valid_chosen_vals
    }
    if (sync_month && layer.sync_month_with_timeline && layer.variable_selectors.month) {
      let parsed_date = UfDate.fromFractionalYear(timeline_year)
      let month_str = String(Math.max(1, Math.min(12, parsed_date.month))).padStart(2, '0')
      if (layer.variable_selectors.month.options?.[month_str])
        effective_selectors.month = [month_str]
    }
  }

  let sel_part = has_selectors
    ? Object.keys(effective_selectors).sort().map((arg0_k) => {
      let val = effective_selectors[arg0_k]
      return `${arg0_k}=${Array.isArray(val) ? val.slice().sort().join(',') : val}`
    }).join(':')
    : ''

  //Return statement
  return {
    effectiveSelectors: effective_selectors,
    hasSelectors: has_selectors,
    selPart: sel_part,
  }
}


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
 * Waits for `arg0_ms` milliseconds while aborting immediately if `arg1_signal` fires.
 *
 * @param {number} arg0_ms
 * @param {AbortSignal} arg1_signal
 *
 * @returns {Promise<boolean>}
 */
export function delayWithAbortAsync (arg0_ms: number, arg1_signal: AbortSignal): Promise<boolean> {
  //Convert from parameters
  let ms = arg0_ms
  let signal = arg1_signal

  //Guard clauses
  if (signal.aborted)
    return Promise.resolve(false)

  //Return statement
  return new Promise<boolean>((arg0_resolve) => {
    let on_abort = (): void => {
      clearTimeout(timer)
      arg0_resolve(false)
    }
    let timer = setTimeout(() => {
      signal.removeEventListener('abort', on_abort)
      arg0_resolve(true)
    }, ms)
    signal.addEventListener('abort', on_abort, { once: true })
  })
}


/**
 * Reads an HTTP response body into an ArrayBuffer while touching the stall watchdog on every chunk.
 *
 * @param {Response} arg0_response
 * @param {() => void} arg1_on_activity
 * @param {AbortSignal} arg2_signal
 *
 * @returns {Promise<ArrayBuffer | null>}
 */
export async function readResponseArrayBufferWithProgressAsync (
  arg0_response: Response,
  arg1_on_activity: () => void,
  arg2_signal: AbortSignal
): Promise<ArrayBuffer | null> {
  //Convert from parameters
  let on_activity = arg1_on_activity
  let response = arg0_response
  let signal = arg2_signal

  //Guard clauses
  if (!response.body) {
    let ab = await response.arrayBuffer()
    on_activity()
    return ab
  }

  //Declare local instance variables
  let chunks: Uint8Array[] = []
  let reader = response.body.getReader()
  let total_bytes = 0

  //Function body
  try {
    for (; ; ) {
      if (signal.aborted) {
        await reader.cancel().catch(() => {})
        return null
      }
      let step = await reader.read()
      if (step.value && step.value.byteLength > 0) {
        on_activity()
        chunks.push(step.value)
        total_bytes += step.value.byteLength
      }
      if (step.done)
        break
    }
  } catch (arg0_err: any) {
    if (arg0_err?.name === 'AbortError' || signal.aborted)
      return null
    throw arg0_err
  }

  let out = new Uint8Array(total_bytes)
  let off = 0
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], off)
    off += chunks[i].byteLength
  }

  //Return statement
  return out.buffer
}


/**
 * Performs a synchronous render-pass cache lookup during live playback so cached keyframes swap
 * in < 0,05 ms without extra React effect churn or backward jumps on gap years.
 *
 * @param {object} arg0_opts
 *
 * @returns {{ layerSel: string; raster: DecodedRaster; year: number } | null}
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
