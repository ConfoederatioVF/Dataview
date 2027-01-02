import { useEffect, useRef, useState } from 'react'
import { subscribeQueueAdmitted } from '@framework/queue/queue_client.ts'
import type { ParsedDataLayer } from '@server/layer_parser.ts'

export interface LandMaskData {
  bits: Uint8Array
  height: number
  key: string
  layerId: string
  snapYear: number
  width: number
}

export interface UseContinuousLandMaskOptions {
  activeLayer?: ParsedDataLayer | null
  isPlaying?: boolean
  nonLandOpacity?: number
  timelineYear: number
}

export interface UseContinuousLandMaskResult {
  isLoading: boolean
  landMask: LandMaskData | null
  needed: boolean
}

let LAND_MASK_FETCH_TIMEOUT_MS = 30000
let MAX_CLIENT_LAND_MASK_CACHE = 32
let land_mask_by_request_cache = new Map<string, LandMaskData>()
let land_mask_by_snap_cache = new Map<string, LandMaskData>()
let land_mask_in_flight = new Map<string, Promise<LandMaskData | null>>()


/**
 * Fetches or reuses a cached 1-bit land mask for a given mask layer and timeline year.
 *
 * @param {string} arg0_mask_layer_id
 * @param {number} arg1_year
 *
 * @returns {Promise<LandMaskData | null>}
 */
export function fetchLandMaskAsync (
  arg0_mask_layer_id: string,
  arg1_year: number
): Promise<LandMaskData | null> {
  //Convert from parameters
  let mask_layer_id = arg0_mask_layer_id || 'land_surface'
  let rounded_year = Math.round(Number.isFinite(arg1_year) ? arg1_year : 1950)

  //Guard clauses
  if (rounded_year === 0)
    rounded_year = 1

  //Declare local instance variables
  let req_key = `${mask_layer_id}:${rounded_year}`
  let cached = land_mask_by_request_cache.get(req_key)

  if (cached)
    return Promise.resolve(cached)

  let existing = land_mask_in_flight.get(req_key)
  if (existing)
    return existing

  //Function body
  let mask_url = `/api/raster/land_mask?layer=${encodeURIComponent(mask_layer_id)}&year=${encodeURIComponent(String(rounded_year))}`
  let promise = (async (): Promise<LandMaskData | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      let ctrl = new AbortController()
      let timer = setTimeout(() => {
        try {
          ctrl.abort(new DOMException('Land mask fetch timeout', 'TimeoutError'))
        } catch {}
      }, LAND_MASK_FETCH_TIMEOUT_MS)
      try {
        let resp = await fetch(mask_url, { signal: ctrl.signal })
        if (!resp.ok) {
          if (resp.status === 404 || resp.status === 400)
            return null
          throw new Error(`HTTP ${resp.status}`)
        }

        let width = parseInt(resp.headers.get('X-Mask-Width') || '0', 10)
        let height = parseInt(resp.headers.get('X-Mask-Height') || '0', 10)
        let snap_year_raw = parseInt(resp.headers.get('X-Mask-Snap-Year') || String(rounded_year), 10)
        let snap_year = Number.isFinite(snap_year_raw) ? snap_year_raw : rounded_year
        let buf = await resp.arrayBuffer()
        let bits = new Uint8Array(buf)

        if (width <= 0 || height <= 0 || bits.length < ((width*height + 7) >>> 3))
          return null

        let snap_key = `${mask_layer_id}:snap:${snap_year}`
        let shared = land_mask_by_snap_cache.get(snap_key)
        if (!shared) {
          shared = {
            bits,
            height,
            key: `${mask_layer_id}:${snap_year}:${width}x${height}`,
            layerId: mask_layer_id,
            snapYear: snap_year,
            width,
          }
          setBoundedMapEntry(land_mask_by_snap_cache, snap_key, shared, MAX_CLIENT_LAND_MASK_CACHE)
        }
        setBoundedMapEntry(land_mask_by_request_cache, req_key, shared, MAX_CLIENT_LAND_MASK_CACHE*4)

        return shared
      } catch (arg0_err: any) {
        if (attempt === 1 && arg0_err?.name !== 'AbortError')
          console.warn(`[LandMask] Failed to fetch land mask ${req_key}:`, arg0_err)
      } finally {
        clearTimeout(timer)
      }
      if (attempt === 0)
        await new Promise<void>((arg0_r) => setTimeout(arg0_r, 800))
    }
    return null
  })().finally(() => {
    if (land_mask_in_flight.get(req_key) === promise)
      land_mask_in_flight.delete(req_key)
  })

  land_mask_in_flight.set(req_key, promise)

  //Return statement
  return promise
}


/**
 * Performs a synchronous O(1) lookup for a cached land mask matching the given mask layer and year.
 *
 * @param {string} arg0_mask_layer_id
 * @param {number} arg1_year
 *
 * @returns {LandMaskData | null}
 */
export function getCachedLandMaskSync (
  arg0_mask_layer_id: string,
  arg1_year: number
): LandMaskData | null {
  //Convert from parameters
  let mask_layer_id = arg0_mask_layer_id || 'land_surface'
  let rounded_year = Math.round(Number.isFinite(arg1_year) ? arg1_year : 1950)

  //Guard clauses
  if (rounded_year === 0)
    rounded_year = 1

  //Declare local instance variables
  let req_key = `${mask_layer_id}:${rounded_year}`
  let snap_key = `${mask_layer_id}:snap:${rounded_year}`

  //Return statement
  return land_mask_by_request_cache.get(req_key) || land_mask_by_snap_cache.get(snap_key) || null
}


/**
 * Returns whether a layer supports configurable landward opacity (Land Surface tri-phase).
 *
 * @param {ParsedDataLayer | null | undefined} arg0_layer
 *
 * @returns {boolean}
 */
export function hasConfigurableLandOpacity (arg0_layer: ParsedDataLayer | null | undefined): boolean {
  //Convert from parameters
  let layer = arg0_layer

  //Return statement
  return Boolean(
    layer &&
    (layer.id === 'land_surface' || layer.legend?.type === 'land_surface_triphase')
  )
}


/**
 * Returns whether a layer has seaborne / non-land opacity enabled as a numeric config option.
 *
 * @param {ParsedDataLayer | null | undefined} arg0_layer
 *
 * @returns {boolean}
 */
export function hasConfigurableNonLandOpacity (arg0_layer: ParsedDataLayer | null | undefined): boolean {
  //Convert from parameters
  let layer = arg0_layer

  //Return statement
  return Boolean(
    layer &&
    typeof layer.non_land_opacity === 'number' &&
    Number.isFinite(layer.non_land_opacity)
  )
}


/**
 * Resolves the configured land mask layer identifier for a parsed data layer.
 *
 * @param {ParsedDataLayer | null | undefined} arg0_layer
 *
 * @returns {string | null}
 */
export function resolveLandMaskLayerId (arg0_layer: ParsedDataLayer | null | undefined): string | null {
  //Convert from parameters
  let layer = arg0_layer

  //Guard clauses
  if (!layer || layer.non_land_mask_layer === null)
    return null

  //Return statement
  return (typeof layer.non_land_mask_layer === 'string' && layer.non_land_mask_layer.trim().length > 0)
    ? layer.non_land_mask_layer.trim()
    : 'land_surface'
}


/**
 * Inserts a key/value pair into a bounded LRU Map, evicting the oldest entry if full.
 *
 * @param {Map<string, LandMaskData>} arg0_map
 * @param {string} arg1_key
 * @param {LandMaskData} arg2_val
 * @param {number} arg3_limit
 *
 * @returns {void}
 */
function setBoundedMapEntry (
  arg0_map: Map<string, LandMaskData>,
  arg1_key: string,
  arg2_val: LandMaskData,
  arg3_limit: number
): void {
  //Convert from parameters
  let key = arg1_key
  let limit = arg3_limit
  let map = arg0_map
  let val = arg2_val

  //Function body
  if (map.has(key))
    map.delete(key)
  for (; map.size >= limit;) {
    let oldest = map.keys().next().value
    if (oldest !== undefined)
      map.delete(oldest)
    else
      break
  }
  map.set(key, val)
}


/**
 * Returns whether a continuous raster layer requires an external land mask to dim non-land pixels.
 * Categorical and tri-phase layers encode water directly in their own pixel values and do not need an external mask.
 *
 * @param {ParsedDataLayer | null | undefined} arg0_layer
 * @param {number} [arg1_effective_non_land_opacity]
 *
 * @returns {boolean}
 */
export function shouldApplyContinuousLandMask (
  arg0_layer: ParsedDataLayer | null | undefined,
  arg1_effective_non_land_opacity?: number
): boolean {
  //Convert from parameters
  let effective_op_arg = arg1_effective_non_land_opacity
  let layer = arg0_layer

  //Guard clauses
  if (!layer)
    return false
  if (String(layer.type || '').startsWith('vector.'))
    return false

  //Declare local instance variables
  let legend_type = layer.legend?.type || ''
  let config_non_land_op = layer.non_land_opacity

  if (legend_type === 'categorical' || legend_type === 'land_surface_triphase')
    return false
  if (config_non_land_op === undefined || !Number.isFinite(config_non_land_op))
    return false
  if (layer.non_land_mask_layer === null)
    return false

  let effective_op = (effective_op_arg !== undefined && Number.isFinite(effective_op_arg))
    ? Math.max(0, Math.min(1, effective_op_arg))
    : config_non_land_op
  if (config_non_land_op >= 0.999 && effective_op >= 0.999)
    return false

  //Return statement
  return true
}


/**
 * Expands a 1-bit packed land mask into a contiguous R8UNORM Uint8Array (0 for non-land, 255 for land).
 *
 * @param {LandMaskData} arg0_mask
 * @param {Uint8Array} [arg1_target]
 *
 * @returns {Uint8Array}
 */
export function unpackLandMaskToU8 (
  arg0_mask: LandMaskData,
  arg1_target?: Uint8Array | null
): Uint8Array {
  //Convert from parameters
  let mask = arg0_mask
  let target = arg1_target

  //Declare local instance variables
  let bits = mask.bits
  let total_pixels = mask.width*mask.height
  let out = (target && target.length === total_pixels) ? target : new Uint8Array(total_pixels)
  let full_bytes = total_pixels >>> 3

  //Function body
  for (let b = 0; b < full_bytes; b++) {
    let byte_val = bits[b]
    let base = b << 3
    if (byte_val === 0) {
      out[base] = 0
      out[base + 1] = 0
      out[base + 2] = 0
      out[base + 3] = 0
      out[base + 4] = 0
      out[base + 5] = 0
      out[base + 6] = 0
      out[base + 7] = 0
    } else if (byte_val === 255) {
      out[base] = 255
      out[base + 1] = 255
      out[base + 2] = 255
      out[base + 3] = 255
      out[base + 4] = 255
      out[base + 5] = 255
      out[base + 6] = 255
      out[base + 7] = 255
    } else {
      out[base] = (byte_val & 1) ? 255 : 0
      out[base + 1] = (byte_val & 2) ? 255 : 0
      out[base + 2] = (byte_val & 4) ? 255 : 0
      out[base + 3] = (byte_val & 8) ? 255 : 0
      out[base + 4] = (byte_val & 16) ? 255 : 0
      out[base + 5] = (byte_val & 32) ? 255 : 0
      out[base + 6] = (byte_val & 64) ? 255 : 0
      out[base + 7] = (byte_val & 128) ? 255 : 0
    }
  }

  let tail_start = full_bytes << 3
  for (let i = tail_start; i < total_pixels; i++)
    out[i] = ((bits[i >>> 3] >>> (i & 7)) & 1) ? 255 : 0

  //Return statement
  return out
}


/**
 * React hook that loads and caches the matching year-synced land mask for continuous layers with configured `non_land_opacity < 1`.
 *
 * @param {UseContinuousLandMaskOptions} arg0_options
 *
 * @returns {UseContinuousLandMaskResult}
 */
export function useContinuousLandMask (arg0_options: UseContinuousLandMaskOptions): UseContinuousLandMaskResult {
  //Convert from parameters
  let active_layer = arg0_options.activeLayer
  let is_playing = Boolean(arg0_options.isPlaying)
  let non_land_opacity = arg0_options.nonLandOpacity
  let raw_year = Math.round(Number.isFinite(arg0_options.timelineYear) ? arg0_options.timelineYear : 1950)
  let rounded_year = (raw_year === 0) ? 1 : raw_year

  //Declare local instance variables
  let [is_loading, set_is_loading] = useState<boolean>(false)
  let [land_mask, set_land_mask] = useState<LandMaskData | null>(null)
  let last_mask_ref = useRef<LandMaskData | null>(null)
  let mask_layer_id = resolveLandMaskLayerId(active_layer)
  let needed = Boolean(shouldApplyContinuousLandMask(active_layer, non_land_opacity) && mask_layer_id)
  let [recovery_tick, set_recovery_tick] = useState<number>(0)

  //Function body
  useEffect(() => {
    if (!needed || typeof window === 'undefined')
      return
    let trigger = () => set_recovery_tick((arg0_v) => arg0_v + 1)
    let unsub_queue = subscribeQueueAdmitted(trigger)
    window.addEventListener('online', trigger)
    return () => {
      unsub_queue()
      window.removeEventListener('online', trigger)
    }
  }, [needed])
  useEffect(() => {
    if (!needed || !mask_layer_id) {
      set_is_loading(false)
      return
    }

    let active = true
    let cached = getCachedLandMaskSync(mask_layer_id, rounded_year)
    if (cached) {
      last_mask_ref.current = cached
      set_land_mask((arg0_prev) => (arg0_prev?.key === cached!.key ? arg0_prev : cached!))
      set_is_loading(false)
    } else {
      set_is_loading(true)
      fetchLandMaskAsync(mask_layer_id, rounded_year).then((arg0_res) => {
        if (!active)
          return
        if (arg0_res) {
          last_mask_ref.current = arg0_res
          set_land_mask((arg0_prev) => (arg0_prev?.key === arg0_res.key ? arg0_prev : arg0_res))
        }
        set_is_loading(false)
      })
    }

    if (is_playing) {
      let step_yr = rounded_year < 1790 ? 10 : 1
      for (let i = 1; i <= 3; i++) {
        let next_y = Math.min(2026, rounded_year + i*step_yr)
        let next_key = `${mask_layer_id}:${next_y}`
        if (!getCachedLandMaskSync(mask_layer_id, next_y) && !land_mask_in_flight.has(next_key) && land_mask_in_flight.size < 3)
          void fetchLandMaskAsync(mask_layer_id, next_y)
      }
    }

    return () => {
      active = false
    }
  }, [is_playing, mask_layer_id, needed, recovery_tick, rounded_year])

  let sync_cached = (needed && mask_layer_id) ? getCachedLandMaskSync(mask_layer_id, rounded_year) : null
  if (sync_cached)
    last_mask_ref.current = sync_cached
  let resolved_mask = needed
    ? (sync_cached || (last_mask_ref.current?.layerId === mask_layer_id ? last_mask_ref.current : null) || land_mask)
    : null

  //Return statement
  return {
    isLoading: needed && !sync_cached && is_loading,
    landMask: resolved_mask,
    needed,
  }
}
