import { useState, useEffect, useRef, useCallback } from 'react'
import { onServerReconnect, onStadesterUpdate } from '@framework/config/config_hot_reload.ts'
import { CityPoint, CityFullRecord, StadesterConfig, StadesterDatasetId } from '@framework/geopng/types.ts'
import { getStadesterCacheVersion } from '@framework/stadester/stadester_cache_version.ts'
import { resolveDefaultStadesterDataset } from '@framework/stadester/stadester_versions.ts'
import { resolveStadesterDateQuery, computeUpcomingPlaybackYears, type StadesterDateQuery } from '@framework/stadester/stadester_utils.ts'
import { isStadesterTimelineWindowCovered } from '@framework/stadester/stadester_timeline_registry.ts'
import { decodeBinaryCitiesWire } from '@framework/stadester/stadester_wire_decoder.ts'
import { STADESTER_CONFIG } from '@common'

export { decodeBinaryCitiesWire }

export interface FetchFullCityHints {
  coords?: [number, number]
  country?: string
  name?: string
}

export interface StadesterWireMeta {
  borderDataset?: string
  dataset: string
  dateKey: string
  day?: number
  includeAliases: boolean
  maxCities: number
  minPop: number
  month?: number
  year: number
}

export interface UseStadesterCitiesParams {
  availableKeyframes?: number[]
  borderDataset?: string
  colorMode?: 'growth' | 'population' | 'continent'
  config?: StadesterConfig
  dataset?: StadesterDatasetId
  day?: number
  enabled?: boolean
  isPlaying?: boolean
  maxCities?: number
  minPop?: number
  month?: number
  playbackSpeed?: number
  selectedCityKey?: string | null
  snapToKeyframes?: boolean
  year: number
}

export interface UseStadesterCitiesResult {
  cities: CityPoint[]
  error: string | null
  fetchFullCityRecord: (arg0_key: string, arg1_hints?: FetchFullCityHints) => Promise<CityFullRecord | null>
  isLoading: boolean
  selectedCity: CityFullRecord | null
  selectedCityKey: string | null
  setSelectedCity: (arg0_city: CityFullRecord | null) => void
  setSelectedCityKey: (arg0_key: string | null) => void
  wireBuffer: ArrayBuffer | null
  wireMeta: StadesterWireMeta | null
}

interface InFlightWireEntry {
  controller: AbortController
  promise: Promise<ArrayBuffer | null>
  subscribers: number
}

let MAX_RAW_WIRE_CACHE_ENTRIES = 256
let in_flight_city_fetches = new Map<string, Promise<CityPoint[]>>()
let in_flight_wire_fetches = new Map<string, InFlightWireEntry>()
let raw_wire_cache = new Map<string, ArrayBuffer>()


/**
 * Clears all module-level Stadestér binary wire and in-flight query caches so live viewers
 * fetch fresh data immediately after a binary cache recompilation.
 *
 * @returns {void}
 */
export function clearStadesterClientCaches (): void {
  raw_wire_cache.clear()
  in_flight_city_fetches.clear()
  in_flight_wire_fetches.forEach((arg0_entry) => {
    try {
      arg0_entry.controller.abort()
    } catch {}
  })
  in_flight_wire_fetches.clear()
}


/**
 * Builds the canonical cache/single-flight key for a Stadestér query (independent of `colorMode`).
 *
 * @param {string} arg0_dataset
 * @param {number} arg1_year
 * @param {number} arg2_min_pop
 * @param {number} arg3_max_cities
 * @param {string} arg4_bbox_param
 * @param {boolean} arg5_include_aliases
 * @param {number} [arg6_month]
 * @param {number} [arg7_day]
 *
 * @returns {string}
 */
function buildWireCacheKey (
  arg0_dataset: string,
  arg1_year: number,
  arg2_min_pop: number,
  arg3_max_cities: number,
  arg4_bbox_param: string,
  arg5_include_aliases: boolean,
  arg6_month?: number,
  arg7_day?: number,
  arg8_border_dataset?: string
): string {
  let alias_suffix = arg5_include_aliases ? ':aliases' : ''
  let border_ds = arg8_border_dataset || 'defacto_borders'
  let date_suffix = (arg6_month !== undefined || arg7_day !== undefined)
    ? `:m${arg6_month ?? 1}:d${arg7_day ?? 1}`
    : ''
  return arg4_bbox_param
    ? `${arg0_dataset}:${border_ds}:${arg1_year}${date_suffix}:${arg2_min_pop}:${arg3_max_cities}:${arg4_bbox_param}${alias_suffix}`
    : `${arg0_dataset}:${border_ds}:${arg1_year}${date_suffix}:${arg2_min_pop}:${arg3_max_cities}${alias_suffix}`
}


/**
 * Stores a raw `STADWIR3` / `STADWIR2` wire buffer in the bounded module-level LRU cache.
 *
 * @param {string} arg0_key
 * @param {ArrayBuffer} arg1_buf
 *
 * @returns {void}
 */
function putRawWireCache (arg0_key: string, arg1_buf: ArrayBuffer): void {
  if (raw_wire_cache.has(arg0_key))
    raw_wire_cache.delete(arg0_key)
  for (; raw_wire_cache.size >= MAX_RAW_WIRE_CACHE_ENTRIES;) {
    let oldest = raw_wire_cache.keys().next().value
    if (oldest)
      raw_wire_cache.delete(oldest)
    else
      break
  }
  raw_wire_cache.set(arg0_key, arg1_buf)
}


/**
 * Fetches a raw binary wire `ArrayBuffer` for Stadestér cities with LRU caching and
 * subscriber-counted single-flight deduplication (aborting the network call only when all subscribers cancel).
 *
 * @param {string} arg0_dataset
 * @param {number} arg1_year
 * @param {number} [arg2_min_pop=0.01]
 * @param {number} [arg3_max_cities=4000]
 * @param {[number, number, number, number]} [arg4_bbox]
 * @param {boolean} [arg5_include_aliases=false]
 * @param {AbortSignal} [arg6_signal]
 *
 * @returns {Promise<ArrayBuffer | null>}
 */
export async function fetchStadesterWireBufferAsync (
  arg0_dataset: string,
  arg1_year: number,
  arg2_min_pop?: number,
  arg3_max_cities?: number,
  arg4_bbox?: [number, number, number, number],
  arg5_include_aliases?: boolean,
  arg6_signal?: AbortSignal,
  arg7_month?: number,
  arg8_day?: number,
  arg9_border_dataset?: string
): Promise<ArrayBuffer | null> {
  //Convert from parameters
  let bbox = arg4_bbox
  let border_dataset = arg9_border_dataset || 'defacto_borders'
  let dataset = arg0_dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
  let day = arg8_day
  let include_aliases = Boolean(arg5_include_aliases)
  let max_cities = (arg3_max_cities !== undefined) ? arg3_max_cities : 4000
  let min_pop = (arg2_min_pop !== undefined) ? Math.max(0.01, arg2_min_pop) : 0.01
  let month = arg7_month
  let signal = arg6_signal
  let year = arg1_year

  //Guard clauses
  if (signal?.aborted)
    return null

  //Declare local instance variables
  let bbox_param = bbox ? bbox.map((arg0_v) => Number(arg0_v.toFixed(2))).join(',') : ''
  let cache_key = buildWireCacheKey(dataset, year, min_pop, max_cities, bbox_param, include_aliases, month, day, border_dataset)
  let cached = raw_wire_cache.get(cache_key)

  if (cached) {
    raw_wire_cache.delete(cache_key)
    raw_wire_cache.set(cache_key, cached)
    return cached
  }

  let flight = in_flight_wire_fetches.get(cache_key)
  if (!flight) {
    let internal_controller = new AbortController()
    let flight_promise = (async () => {
      try {
        let url_params = new URLSearchParams({
          dataset,
          format: 'bin',
          maxCities: String(max_cities),
          minPop: String(min_pop),
          year: String(year),
        })
        if (border_dataset !== 'defacto_borders')
          url_params.set('borderDataset', border_dataset)
        if (month !== undefined)
          url_params.set('month', String(month))
        if (day !== undefined)
          url_params.set('day', String(day))
        if (bbox_param)
          url_params.set('bbox', bbox_param)
        if (include_aliases)
          url_params.set('includeAliases', '1')
        let cache_ver = getStadesterCacheVersion(dataset)
        if (cache_ver)
          url_params.set('v', cache_ver)

        let res = await fetch(`/api/stadester/cities.json?${url_params.toString()}`, {
          cache: 'no-cache',
          signal: internal_controller.signal,
        })
        if (!res.ok)
          return null
        let ab = await res.arrayBuffer()
        if (ab && ab.byteLength >= 16) {
          putRawWireCache(cache_key, ab)
          return ab
        }
        return null
      } catch (arg0_err: any) {
        if (arg0_err?.name === 'AbortError')
          return null
        console.error('[fetchStadesterWireBufferAsync] Error fetching cities wire:', arg0_err)
        return null
      } finally {
        in_flight_wire_fetches.delete(cache_key)
      }
    })()

    flight = {
      controller: internal_controller,
      promise: flight_promise,
      subscribers: 0,
    }
    in_flight_wire_fetches.set(cache_key, flight)
  }

  flight.subscribers++
  let active_flight = flight
  let released = false
  let releaseSubscriber = function (): void {
    if (released)
      return
    released = true
    active_flight.subscribers = Math.max(0, active_flight.subscribers - 1)
    if (active_flight.subscribers === 0 && in_flight_wire_fetches.get(cache_key) === active_flight)
      active_flight.controller.abort()
  }

  if (signal)
    signal.addEventListener('abort', releaseSubscriber, { once: true })

  try {
    return await active_flight.promise
  } finally {
    if (signal)
      signal.removeEventListener('abort', releaseSubscriber)
    if (!signal?.aborted) {
      active_flight.subscribers = Math.max(0, active_flight.subscribers - 1)
      released = true
    }
  }
}


/**
 * Fetches Stadester city points for a given dataset and year with in-flight deduplication and caching.
 *
 * @param {string} arg0_dataset
 * @param {number} arg1_year
 * @param {number} [arg2_min_pop=0.01]
 * @param {number} [arg3_max_cities=4000]
 * @param {string} [arg4_color_mode='growth']
 * @param {Map<string, CityPoint[]>} [arg5_cache]
 * @param {boolean} [arg6_is_playing]
 * @param {AbortSignal} [arg7_signal]
 * @param {(arg0_cities: CityPoint[], arg1_is_done: boolean) => void} [arg8_on_progress]
 * @param {[number, number, number, number]} [arg9_bbox]
 * @param {boolean} [arg10_include_aliases=false]
 *
 * @returns {Promise<CityPoint[]>}
 */
export async function fetchStadesterCitiesAsync (
  arg0_dataset: string,
  arg1_year: number,
  arg2_min_pop?: number,
  arg3_max_cities?: number,
  arg4_color_mode?: string,
  arg5_cache?: Map<string, CityPoint[]>,
  arg6_is_playing?: boolean,
  arg7_signal?: AbortSignal,
  arg8_on_progress?: (arg0_cities: CityPoint[], arg1_is_done: boolean) => void,
  arg9_bbox?: [number, number, number, number],
  arg10_include_aliases?: boolean
): Promise<CityPoint[]> {
  //Convert from parameters
  let bbox = arg9_bbox
  let cache = arg5_cache
  let dataset = arg0_dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
  let include_aliases = Boolean(arg10_include_aliases)
  let is_playing = Boolean(arg6_is_playing)
  let max_cities = (arg3_max_cities !== undefined) ? arg3_max_cities : 4000
  let min_pop = (arg2_min_pop !== undefined) ? Math.max(0.01, arg2_min_pop) : 0.01
  let on_progress = arg8_on_progress
  let signal = arg7_signal
  let year = arg1_year
  void arg4_color_mode

  //Declare local instance variables
  let bbox_param = bbox ? bbox.map((arg0_v) => Number(arg0_v.toFixed(2))).join(',') : ''
  let cache_key = buildWireCacheKey(dataset, year, min_pop, max_cities, bbox_param, include_aliases)

  //Guard clauses
  if (cache && cache.has(cache_key))
    return cache.get(cache_key)!

  if (!signal && !on_progress && in_flight_city_fetches.has(cache_key))
    return in_flight_city_fetches.get(cache_key)!

  let storeCityCache = function (arg0_list: CityPoint[]): void {
    if (cache && !signal?.aborted) {
      let max_cache_size = is_playing ? 5 : 15
      for (; cache.size >= max_cache_size;) {
        let first_key = cache.keys().next().value
        if (first_key)
          cache.delete(first_key)
        else
          break
      }
      cache.set(cache_key, arg0_list)
    }
  }

  //Fast shared binary buffer path when streaming progress callback is not required
  if (!on_progress) {
    let fast_promise = (async () => {
      try {
        let ab = await fetchStadesterWireBufferAsync(dataset, year, min_pop, max_cities, bbox, include_aliases, signal)
        if (!ab || signal?.aborted)
          return []
        let decoded = decodeBinaryCitiesWire(ab) || []
        storeCityCache(decoded)
        return decoded
      } finally {
        in_flight_city_fetches.delete(cache_key)
      }
    })()

    if (!signal)
      in_flight_city_fetches.set(cache_key, fast_promise)
    return fast_promise
  }

  //Progressive streaming path when on_progress callback is supplied
  let stream_promise = (async () => {
    try {
      let url_params = new URLSearchParams({
        dataset,
        format: 'bin',
        maxCities: String(max_cities),
        minPop: String(min_pop),
        stream: '1',
        year: String(year),
      })
      if (bbox_param)
        url_params.set('bbox', bbox_param)
      if (include_aliases)
        url_params.set('includeAliases', '1')
      let cache_ver = getStadesterCacheVersion(dataset)
      if (cache_ver)
        url_params.set('v', cache_ver)

      let res = await fetch(`/api/stadester/cities.json?${url_params.toString()}`, { cache: 'no-cache', signal })
      if (!res.ok)
        return []

      let content_type = res.headers.get('content-type') || ''
      let is_bin_stream = res.headers.get('x-stadwire-stream') === '1'
      let city_list: CityPoint[] = []

      if (content_type.includes('application/octet-stream') && is_bin_stream && res.body) {
        let reader = res.body.getReader()
        let buf = new Uint8Array(0)
        let pending_count = 0

        for (;;) {
          let read_res = await reader.read()
          let value = read_res.value
          if (value && value.byteLength > 0) {
            if (buf.byteLength === 0) {
              buf = value
            } else {
              let combined = new Uint8Array(buf.byteLength + value.byteLength)
              combined.set(buf, 0)
              combined.set(value, buf.byteLength)
              buf = combined
            }

            let cursor = 0
            let decoded_any = false
            for (;;) {
              if (cursor + 4 > buf.byteLength)
                break
              let frame_view = new DataView(buf.buffer, buf.byteOffset + cursor, 4)
              let frame_len = frame_view.getUint32(0, true)
              if (cursor + 4 + frame_len > buf.byteLength)
                break
              let frame_ab = buf.slice(cursor + 4, cursor + 4 + frame_len).buffer
              let chunk_cities = decodeBinaryCitiesWire(frame_ab)
              cursor += 4 + frame_len
              if (chunk_cities && chunk_cities.length > 0) {
                for (let k = 0; k < chunk_cities.length; k++)
                  city_list.push(chunk_cities[k])
                pending_count += chunk_cities.length
                decoded_any = true
              }
            }
            if (cursor > 0)
              buf = cursor < buf.byteLength ? buf.slice(cursor) : new Uint8Array(0)

            if (decoded_any && pending_count > 0 && !signal?.aborted) {
              on_progress(city_list.slice(), Boolean(read_res.done))
              pending_count = 0
            }
          }

          if (read_res.done)
            break
        }
      } else if (content_type.includes('application/octet-stream')) {
        let ab = await res.arrayBuffer()
        let decoded = decodeBinaryCitiesWire(ab)
        if (decoded)
          city_list = decoded
      }

      storeCityCache(city_list)
      return city_list
    } catch (arg0_err: any) {
      if (arg0_err?.name === 'AbortError')
        return []
      console.error('[fetchStadesterCitiesAsync] Error fetching cities:', arg0_err)
      return []
    } finally {
      in_flight_city_fetches.delete(cache_key)
    }
  })()

  return stream_promise
}


/**
 * Hook to stream and manage Stadestér historical cities data with client-side caching.
 * Publishes zero-copy raw wire buffers immediately for the Web Worker while lazily decoding `CityPoint[]`
 * for sidebar/search/inspector consumers without blocking render frames or cancelling on colour-mode toggles.
 *
 * @param {UseStadesterCitiesParams} arg0_options
 *
 * @returns {UseStadesterCitiesResult}
 */
export let useStadesterCities = function (arg0_options: UseStadesterCitiesParams): UseStadesterCitiesResult {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : ({} as UseStadesterCitiesParams)
  let available_keyframes = options.availableKeyframes
  let cfg = options.config
  let dataset = cfg?.dataset || options.dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
  let enabled = (cfg !== undefined) ? cfg.enabled : Boolean(options.enabled)
  let include_aliases = Boolean(cfg?.display_options?.prefer_least_diacritics)
  let raw_border_ds = options.borderDataset || 'defacto_borders'
  let border_dataset = (
    raw_border_ds === 'dejure_borders' ||
    raw_border_ds === 'simplified_borders' ||
    raw_border_ds === 'statistical_borders'
  ) ? 'dejure_borders' : 'defacto_borders'
  let is_playing = Boolean(options.isPlaying)
  let min_pop = (cfg?.minPop !== undefined) ? Math.max(0.01, cfg.minPop) : ((options.minPop !== undefined) ? Math.max(0.01, options.minPop) : 0.01)
  let playback_speed = options.playbackSpeed ?? 1
  let snap_to_keyframes = Boolean(options.snapToKeyframes)
  let year = (options.year !== undefined) ? options.year : 1950

  //Declare local instance variables
  let abort_controller_ref: React.MutableRefObject<AbortController | null>
  let active_config_key_ref = useRef<string>('')
  let active_fetch_key_ref = useRef<string>('')
  let available_keyframes_ref = useRef<number[] | undefined>(available_keyframes)
  let base_max_cities = 4000
  let cities: CityPoint[]
  let client_cache_ref: React.MutableRefObject<Map<string, CityPoint[]>>
  let date_query = resolveStadesterDateQuery(year, is_playing, playback_speed, options.month, options.day)
  let day_ref = useRef<number | undefined>(options.day)
  let error: string | null
  let fetch_full_city_record: (arg0_key: string, arg1_hints?: FetchFullCityHints) => Promise<CityFullRecord | null>
  let full_city_cache_ref: React.MutableRefObject<Map<string, CityFullRecord>>
  let in_flight_full_city_ref = useRef<Map<string, Promise<CityFullRecord | null>>>(new Map())
  let is_loading: boolean
  let is_mounted_ref = useRef<boolean>(true)
  let is_playing_ref = useRef<boolean>(is_playing)
  let latest_target_ref = useRef<{
    border_dataset: string
    cache_key: string
    config_key: string
    dataset: string
    date_query: StadesterDateQuery
    enabled: boolean
    frac_year: number
    include_aliases: boolean
    max_cities: number
    meta: StadesterWireMeta
    min_pop: number
  } | null>(null)
  let month_ref = useRef<number | undefined>(options.month)
  let playback_speed_ref = useRef<number>(playback_speed)
  let prefetch_in_flight_ref = useRef<Set<string>>(new Set())
  let request_epoch_ref = useRef<number>(0)
  let retry_timer_ref = useRef<ReturnType<typeof setTimeout> | null>(null)
  let wire_retry_count_ref = useRef<number>(0)
  let selected_city: CityFullRecord | null
  let selected_city_key: string | null
  let set_cities: React.Dispatch<React.SetStateAction<CityPoint[]>>
  let set_error: React.Dispatch<React.SetStateAction<string | null>>
  let set_is_loading: React.Dispatch<React.SetStateAction<boolean>>
  let set_selected_city: React.Dispatch<React.SetStateAction<CityFullRecord | null>>
  let set_selected_city_key: React.Dispatch<React.SetStateAction<string | null>>
  let set_stadester_revision: React.Dispatch<React.SetStateAction<number>>
  let set_wire_buffer: React.Dispatch<React.SetStateAction<ArrayBuffer | null>>
  let set_wire_meta: React.Dispatch<React.SetStateAction<StadesterWireMeta | null>>
  let snap_to_keyframes_ref = useRef<boolean>(snap_to_keyframes)
  let stadester_revision: number
  let wire_buffer: ArrayBuffer | null
  let wire_meta: StadesterWireMeta | null
  let year_ref = useRef<number>(year)

  //Function body
  ;[cities, set_cities] = useState<CityPoint[]>([])
  ;[wire_buffer, set_wire_buffer] = useState<ArrayBuffer | null>(null)
  ;[wire_meta, set_wire_meta] = useState<StadesterWireMeta | null>(null)
  ;[is_loading, set_is_loading] = useState<boolean>(false)
  let is_loading_ref = useRef<boolean>(false)
  let set_loading_safe = useCallback((arg0_next: boolean) => {
    if (is_loading_ref.current !== arg0_next) {
      is_loading_ref.current = arg0_next
      set_is_loading(arg0_next)
    }
  }, [])
  ;[error, set_error] = useState<string | null>(null)
  let has_error_ref = useRef<boolean>(false)
  let set_error_safe = useCallback((arg0_next: string | null) => {
    let next_has = arg0_next !== null
    if (next_has || has_error_ref.current) {
      has_error_ref.current = next_has
      set_error(arg0_next)
    }
  }, [])
  ;[selected_city, set_selected_city] = useState<CityFullRecord | null>(null)
  let has_selected_city_ref = useRef<boolean>(false)
  let set_selected_city_safe = useCallback((arg0_next: CityFullRecord | null) => {
    let next_has = arg0_next !== null
    if (next_has || has_selected_city_ref.current) {
      has_selected_city_ref.current = next_has
      set_selected_city(arg0_next)
    }
  }, [])
  ;[selected_city_key, set_selected_city_key] = useState<string | null>(null)
  ;[stadester_revision, set_stadester_revision] = useState<number>(0)

  abort_controller_ref = useRef<AbortController | null>(null)
  available_keyframes_ref.current = available_keyframes
  client_cache_ref = useRef<Map<string, CityPoint[]>>(new Map())
  day_ref.current = options.day
  full_city_cache_ref = useRef<Map<string, CityFullRecord>>(new Map())
  is_playing_ref.current = is_playing
  month_ref.current = options.month
  playback_speed_ref.current = playback_speed
  snap_to_keyframes_ref.current = snap_to_keyframes
  year_ref.current = year

  useEffect(() => {
    is_mounted_ref.current = true
    return () => {
      is_mounted_ref.current = false
      request_epoch_ref.current++
      if (retry_timer_ref.current) {
        clearTimeout(retry_timer_ref.current)
        retry_timer_ref.current = null
      }
      if (abort_controller_ref.current) {
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
      }
      active_fetch_key_ref.current = ''
    }
  }, [])

  //Invalidate client Stadestér caches on backend binary rebuild or server reconnect without wiping displayed cities
  useEffect(() => {
    let resetActiveFetches = (arg0_clear_decoded: boolean): void => {
      clearStadesterClientCaches()
      if (arg0_clear_decoded) {
        client_cache_ref.current.clear()
        full_city_cache_ref.current.clear()
        in_flight_full_city_ref.current.clear()
      }
      prefetch_in_flight_ref.current.clear()
      wire_retry_count_ref.current = 0
      if (retry_timer_ref.current) {
        clearTimeout(retry_timer_ref.current)
        retry_timer_ref.current = null
      }
      request_epoch_ref.current++
      if (abort_controller_ref.current) {
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
      }
      active_fetch_key_ref.current = ''
      set_stadester_revision((arg0_prev) => arg0_prev + 1)
    }
    let unsub_stadester = onStadesterUpdate(() => resetActiveFetches(true))
    let unsub_reconnect = onServerReconnect(() => resetActiveFetches(false))
    return () => {
      unsub_stadester()
      unsub_reconnect()
    }
  }, [])

  //Clear cached city points when dataset/filter configuration changes or layer is disabled
  useEffect(() => {
    client_cache_ref.current.clear()
    if (!enabled) {
      set_cities([])
      set_wire_buffer(null)
      set_wire_meta(null)
    }
  }, [dataset, border_dataset, min_pop, base_max_cities, include_aliases, enabled])

  useEffect(() => {
    if (options.selectedCityKey !== undefined)
      set_selected_city_key(options.selectedCityKey)
  }, [options.selectedCityKey])

  let triggerTrajectoryPrefetch = useCallback(function (
    arg0_dataset: string,
    arg1_year: number,
    arg2_frac_year: number,
    arg3_min_pop: number,
    arg4_max_cities: number,
    arg5_include_aliases: boolean,
    arg6_border_dataset: string = 'defacto_borders'
  ): void {
    if (!is_playing_ref.current)
      return
    if (playback_speed_ref.current > 0.1 && isStadesterTimelineWindowCovered(arg0_dataset, arg1_year, arg3_min_pop, arg4_max_cities, arg5_include_aliases, arg6_border_dataset))
      return

    let prefetch_years = computeUpcomingPlaybackYears(
      arg1_year,
      arg2_frac_year,
      playback_speed_ref.current,
      snap_to_keyframes_ref.current,
      available_keyframes_ref.current,
      4
    )

    for (let i = 0; i < prefetch_years.length; i++) {
      if (prefetch_in_flight_ref.current.size >= 2)
        break
      let py = prefetch_years[i]
      let pk = buildWireCacheKey(arg0_dataset, py, arg3_min_pop, arg4_max_cities, '', arg5_include_aliases, undefined, undefined, arg6_border_dataset)
      if (raw_wire_cache.has(pk) || prefetch_in_flight_ref.current.has(pk) || active_fetch_key_ref.current === pk)
        continue
      prefetch_in_flight_ref.current.add(pk)
      fetchStadesterWireBufferAsync(
        arg0_dataset,
        py,
        arg3_min_pop,
        arg4_max_cities,
        undefined,
        arg5_include_aliases,
        undefined,
        undefined,
        undefined,
        arg6_border_dataset
      )
        .catch(() => null)
        .finally(() => {
          prefetch_in_flight_ref.current.delete(pk)
        })
    }
  }, [])

  let pumpWireFetch = useCallback(function (): void {
    let target = latest_target_ref.current
    if (!is_mounted_ref.current || !target || !target.enabled)
      return

    if (
      is_playing_ref.current &&
      playback_speed_ref.current > 0.1 &&
      isStadesterTimelineWindowCovered(target.dataset, target.date_query.year, target.min_pop, target.max_cities, target.include_aliases, target.border_dataset)
    ) {
      set_loading_safe(false)
      return
    }

    let cached_now = raw_wire_cache.get(target.cache_key)
    if (cached_now) {
      raw_wire_cache.delete(target.cache_key)
      raw_wire_cache.set(target.cache_key, cached_now)
      //During live playback, render-pass lookup serves raw_wire_cache synchronously with zero passive-effect setState churn
      if (!is_playing_ref.current) {
        set_wire_meta(target.meta)
        set_wire_buffer(cached_now)
      }
      set_error_safe(null)
      set_loading_safe(false)
      triggerTrajectoryPrefetch(
        target.dataset, target.date_query.year, target.frac_year, target.min_pop, target.max_cities, target.include_aliases, target.border_dataset
      )
      return
    }

    if (active_fetch_key_ref.current) {
      if (active_fetch_key_ref.current === target.cache_key)
        return
      if (!is_playing_ref.current && abort_controller_ref.current) {
        request_epoch_ref.current++
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
        active_fetch_key_ref.current = ''
      } else {
        //Single-flight without abort starvation during playback: finish current fetch then pump latest year
        return
      }
    }

    let my_epoch = ++request_epoch_ref.current
    let controller = new AbortController()
    abort_controller_ref.current = controller
    active_config_key_ref.current = target.config_key
    active_fetch_key_ref.current = target.cache_key
    let fetch_target = target

    if (!is_playing_ref.current)
      set_loading_safe(true)
    set_error_safe(null)

    fetchStadesterWireBufferAsync(
      fetch_target.dataset, fetch_target.date_query.year, fetch_target.min_pop, fetch_target.max_cities,
      undefined, fetch_target.include_aliases, controller.signal, fetch_target.date_query.month, fetch_target.date_query.day, fetch_target.border_dataset
    )
      .then((arg0_ab) => {
        if (!is_mounted_ref.current || request_epoch_ref.current !== my_epoch)
          return
        active_fetch_key_ref.current = ''
        if (abort_controller_ref.current === controller)
          abort_controller_ref.current = null

        let latest = latest_target_ref.current
        let same_config = Boolean(latest && latest.enabled && latest.config_key === fetch_target.config_key)

        if (arg0_ab && same_config) {
          wire_retry_count_ref.current = 0
          let latest_cached = latest ? raw_wire_cache.get(latest.cache_key) : undefined
          if (latest && latest_cached) {
            raw_wire_cache.delete(latest.cache_key)
            raw_wire_cache.set(latest.cache_key, latest_cached)
            set_wire_meta(latest.meta)
            set_wire_buffer(latest_cached)
            set_loading_safe(false)
            triggerTrajectoryPrefetch(latest.dataset, latest.date_query.year, latest.frac_year, latest.min_pop, latest.max_cities, latest.include_aliases, latest.border_dataset)
            return
          }

          set_wire_meta(fetch_target.meta)
          set_wire_buffer(arg0_ab)
          if (!latest || latest.cache_key === fetch_target.cache_key) {
            set_loading_safe(false)
            triggerTrajectoryPrefetch(fetch_target.dataset, fetch_target.date_query.year, fetch_target.frac_year, fetch_target.min_pop, fetch_target.max_cities, fetch_target.include_aliases, fetch_target.border_dataset)
            return
          }
          pumpWireFetch()
          return
        }

        set_loading_safe(false)
        if (same_config && latest && latest.cache_key !== fetch_target.cache_key) {
          pumpWireFetch()
        } else if (!arg0_ab && same_config && wire_retry_count_ref.current < 3) {
          wire_retry_count_ref.current++
          let retry_delay_ms = wire_retry_count_ref.current*800
          if (retry_timer_ref.current)
            clearTimeout(retry_timer_ref.current)
          retry_timer_ref.current = setTimeout(() => {
            retry_timer_ref.current = null
            if (is_mounted_ref.current)
              pumpWireFetch()
          }, retry_delay_ms)
        }
      })
      .catch((arg0_err) => {
        if (!is_mounted_ref.current || request_epoch_ref.current !== my_epoch)
          return
        active_fetch_key_ref.current = ''
        if (abort_controller_ref.current === controller)
          abort_controller_ref.current = null
        set_error_safe(arg0_err?.message || 'Error loading cities')
        set_loading_safe(false)
      })
  }, [set_error_safe, set_loading_safe, triggerTrajectoryPrefetch])

  //Fetch raw wire buffer for active date/year without abort starvation during playback
  useEffect(() => {
    if (!enabled) {
      request_epoch_ref.current++
      if (abort_controller_ref.current) {
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
      }
      active_fetch_key_ref.current = ''
      active_config_key_ref.current = ''
      latest_target_ref.current = null
      set_cities([])
      set_wire_buffer(null)
      set_wire_meta(null)
      set_loading_safe(false)
      return
    }

    let cfg_key = `${dataset}:${border_dataset}:${min_pop}:${base_max_cities}:${include_aliases ? 1 : 0}`
    if (active_config_key_ref.current && active_config_key_ref.current !== cfg_key) {
      request_epoch_ref.current++
      if (abort_controller_ref.current) {
        abort_controller_ref.current.abort()
        abort_controller_ref.current = null
      }
      active_fetch_key_ref.current = ''
    }
    active_config_key_ref.current = cfg_key

    let cache_key = buildWireCacheKey(dataset, date_query.year, min_pop, base_max_cities, '', include_aliases, date_query.month, date_query.day, border_dataset)
    let next_meta: StadesterWireMeta = {
      borderDataset: border_dataset,
      dataset,
      dateKey: date_query.dateKey,
      day: date_query.day,
      includeAliases: include_aliases,
      maxCities: base_max_cities,
      minPop: min_pop,
      month: date_query.month,
      year: date_query.year,
    }

    latest_target_ref.current = {
      border_dataset,
      cache_key,
      config_key: cfg_key,
      dataset,
      date_query,
      enabled,
      frac_year: year,
      include_aliases,
      max_cities: base_max_cities,
      meta: next_meta,
      min_pop,
    }

    pumpWireFetch()
  }, [enabled, dataset, border_dataset, date_query.dateKey, min_pop, base_max_cities, include_aliases, pumpWireFetch, stadester_revision])

  //Lazily decode JS CityPoint[] fallback list only when paused/idle so playback stays 100% columnar
  useEffect(() => {
    if (!enabled || is_playing || !wire_buffer || !wire_meta)
      return

    let cache_key = buildWireCacheKey(wire_meta.dataset, wire_meta.year, wire_meta.minPop, wire_meta.maxCities, '', wire_meta.includeAliases, wire_meta.month, wire_meta.day, wire_meta.borderDataset)

    if (client_cache_ref.current.has(cache_key)) {
      let cached_list = client_cache_ref.current.get(cache_key)!
      set_cities((arg0_prev) => (arg0_prev === cached_list ? arg0_prev : cached_list))
      return
    }

    let is_cancelled = false
    let decode_timer = setTimeout(() => {
      if (is_cancelled || is_playing_ref.current)
        return
      let decoded = decodeBinaryCitiesWire(wire_buffer) || []
      if (is_cancelled || is_playing_ref.current)
        return
      if (client_cache_ref.current.size >= 15) {
        let first_k = client_cache_ref.current.keys().next().value
        if (first_k)
          client_cache_ref.current.delete(first_k)
      }
      client_cache_ref.current.set(cache_key, decoded)
      set_cities(decoded)
    }, 0)

    return () => {
      is_cancelled = true
      clearTimeout(decode_timer)
    }
  }, [enabled, is_playing, wire_buffer, wire_meta])

  let effective_city_key = (options.selectedCityKey !== undefined) ? options.selectedCityKey : selected_city_key

  //Fetch full city details when selected (stable across timeline ticks so playback never aborts hydration)
  fetch_full_city_record = useCallback(function (arg0_key: string, arg1_hints?: FetchFullCityHints): Promise<CityFullRecord | null> {
    if (!arg0_key)
      return Promise.resolve(null)

    let full_cache_key = `${dataset}:${arg0_key}`
    let cached = full_city_cache_ref.current.get(full_cache_key)
    if (cached)
      return Promise.resolve(cached)
    let pending = in_flight_full_city_ref.current.get(full_cache_key)
    if (pending)
      return pending

    let req_promise = (async () => {
      try {
        let params = new URLSearchParams({ dataset, key: arg0_key, year: String(year_ref.current) })
        if (month_ref.current !== undefined) params.set('month', String(month_ref.current))
        if (day_ref.current !== undefined) params.set('day', String(day_ref.current))
        if (arg1_hints?.name) params.set('name', arg1_hints.name)
        if (arg1_hints?.country) params.set('country', arg1_hints.country)
        if (arg1_hints?.coords && Number.isFinite(arg1_hints.coords[0]) && Number.isFinite(arg1_hints.coords[1])) {
          params.set('lat', String(arg1_hints.coords[0]))
          params.set('lon', String(arg1_hints.coords[1]))
        }
        let cache_ver = getStadesterCacheVersion(dataset)
        if (cache_ver)
          params.set('v', cache_ver)
        let resp = await fetch(`/api/stadester/city?${params.toString()}`, { cache: 'no-cache' })
        if (!resp.ok)
          return null
        let data: CityFullRecord = await resp.json()
        if (full_city_cache_ref.current.size >= 64) {
          let first_key = full_city_cache_ref.current.keys().next().value
          if (first_key) full_city_cache_ref.current.delete(first_key)
        }
        full_city_cache_ref.current.set(full_cache_key, data)
        return data
      } catch (arg0_e) {
        console.error('[useStadesterCities] Failed to fetch full city record:', arg0_e)
        return null
      } finally {
        in_flight_full_city_ref.current.delete(full_cache_key)
      }
    })()

    in_flight_full_city_ref.current.set(full_cache_key, req_promise)
    return req_promise
  }, [dataset, stadester_revision])

  useEffect(() => {
    if (!effective_city_key) {
      set_selected_city_safe(null)
      return
    }

    let is_cancelled = false
    set_selected_city((arg0_prev) => {
      let next_val = arg0_prev?.key === effective_city_key ? arg0_prev : null
      has_selected_city_ref.current = next_val !== null
      return next_val
    })
    fetch_full_city_record(effective_city_key).then((arg0_data) => {
      if (!is_cancelled && arg0_data)
        set_selected_city_safe(arg0_data)
    })

    return () => {
      is_cancelled = true
    }
  }, [effective_city_key, fetch_full_city_record, set_selected_city_safe])

  let render_cache_key = (enabled && is_playing)
    ? buildWireCacheKey(dataset, date_query.year, min_pop, base_max_cities, '', include_aliases, date_query.month, date_query.day, border_dataset)
    : ''
  let sync_cached_wire = render_cache_key ? raw_wire_cache.get(render_cache_key) : undefined
  let resolved_wire_buffer = sync_cached_wire || wire_buffer
  let resolved_wire_meta = sync_cached_wire
    ? {
        borderDataset: border_dataset,
        dataset,
        dateKey: date_query.dateKey,
        day: date_query.day,
        includeAliases: include_aliases,
        maxCities: base_max_cities,
        minPop: min_pop,
        month: date_query.month,
        year: date_query.year,
      }
    : wire_meta

  //Return statement
  return {
    cities,
    error,
    fetchFullCityRecord: fetch_full_city_record,
    isLoading: is_loading,
    selectedCity: selected_city,
    selectedCityKey: selected_city_key,
    setSelectedCity: set_selected_city_safe,
    setSelectedCityKey: set_selected_city_key,
    wireBuffer: resolved_wire_buffer,
    wireMeta: resolved_wire_meta,
  }
}
