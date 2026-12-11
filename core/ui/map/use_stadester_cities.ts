import { useState, useEffect, useRef, useCallback } from 'react'
import { CityPoint, CityFullRecord, StadesterConfig, StadesterDatasetId } from '@framework/geopng/types.ts'
import { resolveDefaultStadesterDataset } from '@framework/stadester/stadester_versions.ts'
import { decodeBinaryCitiesWire } from '@framework/stadester/stadester_wire_decoder.ts'
import { STADESTER_CONFIG } from '@common'

export { decodeBinaryCitiesWire }

export interface StadesterWireMeta {
  dataset: string
  maxCities: number
  minPop: number
  year: number
}

export interface UseStadesterCitiesParams {
  colorMode?: 'growth' | 'population' | 'continent'
  config?: StadesterConfig
  dataset?: StadesterDatasetId
  day?: number
  enabled?: boolean
  isPlaying?: boolean
  maxCities?: number
  minPop?: number
  month?: number
  performantMode?: boolean
  selectedCityKey?: string | null
  year: number
}

export interface UseStadesterCitiesResult {
  cities: CityPoint[]
  error: string | null
  fetchFullCityRecord: (arg0_key: string) => Promise<CityFullRecord | null>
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

let MAX_RAW_WIRE_CACHE_ENTRIES = 60
let in_flight_city_fetches = new Map<string, Promise<CityPoint[]>>()
let in_flight_wire_fetches = new Map<string, InFlightWireEntry>()
let raw_wire_cache = new Map<string, ArrayBuffer>()


/**
 * Builds the canonical cache/single-flight key for a Stadestér query (independent of `colorMode`).
 *
 * @param {string} arg0_dataset
 * @param {number} arg1_year
 * @param {number} arg2_min_pop
 * @param {number} arg3_max_cities
 * @param {string} arg4_bbox_param
 * @param {boolean} arg5_include_aliases
 *
 * @returns {string}
 */
function buildWireCacheKey (
  arg0_dataset: string,
  arg1_year: number,
  arg2_min_pop: number,
  arg3_max_cities: number,
  arg4_bbox_param: string,
  arg5_include_aliases: boolean
): string {
  let alias_suffix = arg5_include_aliases ? ':aliases' : ''
  return arg4_bbox_param
    ? `${arg0_dataset}:${arg1_year}:${arg2_min_pop}:${arg3_max_cities}:${arg4_bbox_param}${alias_suffix}`
    : `${arg0_dataset}:${arg1_year}:${arg2_min_pop}:${arg3_max_cities}${alias_suffix}`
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
  arg6_signal?: AbortSignal
): Promise<ArrayBuffer | null> {
  //Convert from parameters
  let bbox = arg4_bbox
  let dataset = arg0_dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
  let include_aliases = Boolean(arg5_include_aliases)
  let max_cities = (arg3_max_cities !== undefined) ? arg3_max_cities : 4000
  let min_pop = (arg2_min_pop !== undefined) ? Math.max(0.01, arg2_min_pop) : 0.01
  let signal = arg6_signal
  let year = arg1_year

  //Guard clauses
  if (signal?.aborted)
    return null

  //Declare local instance variables
  let bbox_param = bbox ? bbox.map((arg0_v) => Number(arg0_v.toFixed(2))).join(',') : ''
  let cache_key = buildWireCacheKey(dataset, year, min_pop, max_cities, bbox_param, include_aliases)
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
        if (bbox_param)
          url_params.set('bbox', bbox_param)
        if (include_aliases)
          url_params.set('includeAliases', '1')

        let res = await fetch(`/api/stadester/cities.json?${url_params.toString()}`, {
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
 * @param {boolean} [arg7_performant_mode]
 * @param {AbortSignal} [arg8_signal]
 * @param {(arg0_cities: CityPoint[], arg1_is_done: boolean) => void} [arg9_on_progress]
 * @param {[number, number, number, number]} [arg10_bbox]
 * @param {boolean} [arg11_include_aliases=false]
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
  arg7_performant_mode?: boolean,
  arg8_signal?: AbortSignal,
  arg9_on_progress?: (arg0_cities: CityPoint[], arg1_is_done: boolean) => void,
  arg10_bbox?: [number, number, number, number],
  arg11_include_aliases?: boolean
): Promise<CityPoint[]> {
  //Convert from parameters
  let bbox = arg10_bbox
  let cache = arg5_cache
  let dataset = arg0_dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
  let include_aliases = Boolean(arg11_include_aliases)
  let is_playing = Boolean(arg6_is_playing)
  let max_cities = (arg3_max_cities !== undefined) ? arg3_max_cities : 4000
  let min_pop = (arg2_min_pop !== undefined) ? Math.max(0.01, arg2_min_pop) : 0.01
  let on_progress = arg9_on_progress
  let performant_mode = Boolean(arg7_performant_mode)
  let signal = arg8_signal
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
      let max_cache_size = (performant_mode || is_playing) ? 5 : 15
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
        let ab = await fetchStadesterWireBufferAsync(
          dataset,
          year,
          min_pop,
          max_cities,
          bbox,
          include_aliases,
          signal
        )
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

      let res = await fetch(`/api/stadester/cities.json?${url_params.toString()}`, { signal })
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
  let cfg = options.config
  let dataset = cfg?.dataset || options.dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
  let enabled = (cfg !== undefined) ? cfg.enabled : Boolean(options.enabled)
  let include_aliases = Boolean(cfg?.display_options?.prefer_least_diacritics)
  let is_playing = Boolean(options.isPlaying)
  let min_pop = (cfg?.minPop !== undefined) ? Math.max(0.01, cfg.minPop) : ((options.minPop !== undefined) ? Math.max(0.01, options.minPop) : 0.01)
  let performant_mode = Boolean(options.performantMode)
  let year = (options.year !== undefined) ? options.year : 1950

  //Declare local instance variables
  let abort_controller_ref: React.MutableRefObject<AbortController | null>
  let base_max_cities = 4000
  let cities: CityPoint[]
  let client_cache_ref: React.MutableRefObject<Map<string, CityPoint[]>>
  let error: string | null
  let fetch_full_city_record: (arg0_key: string) => Promise<CityFullRecord | null>
  let full_city_cache_ref: React.MutableRefObject<Map<string, CityFullRecord>>
  let is_loading: boolean
  let is_playing_ref = useRef<boolean>(is_playing)
  let performant_mode_ref = useRef<boolean>(performant_mode)
  let selected_city: CityFullRecord | null
  let selected_city_key: string | null
  let set_cities: React.Dispatch<React.SetStateAction<CityPoint[]>>
  let set_error: React.Dispatch<React.SetStateAction<string | null>>
  let set_is_loading: React.Dispatch<React.SetStateAction<boolean>>
  let set_selected_city: React.Dispatch<React.SetStateAction<CityFullRecord | null>>
  let set_selected_city_key: React.Dispatch<React.SetStateAction<string | null>>
  let set_wire_buffer: React.Dispatch<React.SetStateAction<ArrayBuffer | null>>
  let set_wire_meta: React.Dispatch<React.SetStateAction<StadesterWireMeta | null>>
  let wire_buffer: ArrayBuffer | null
  let wire_meta: StadesterWireMeta | null

  //Function body
  ;[cities, set_cities] = useState<CityPoint[]>([])
  ;[wire_buffer, set_wire_buffer] = useState<ArrayBuffer | null>(null)
  ;[wire_meta, set_wire_meta] = useState<StadesterWireMeta | null>(null)
  ;[is_loading, set_is_loading] = useState<boolean>(false)
  ;[error, set_error] = useState<string | null>(null)
  ;[selected_city, set_selected_city] = useState<CityFullRecord | null>(null)
  ;[selected_city_key, set_selected_city_key] = useState<string | null>(null)

  abort_controller_ref = useRef<AbortController | null>(null)
  client_cache_ref = useRef<Map<string, CityPoint[]>>(new Map())
  full_city_cache_ref = useRef<Map<string, CityFullRecord>>(new Map())
  is_playing_ref.current = is_playing
  performant_mode_ref.current = performant_mode

  //Clear cached city points when dataset/filter configuration changes or layer is disabled
  useEffect(() => {
    client_cache_ref.current.clear()
    if (!enabled) {
      set_cities([])
      set_wire_buffer(null)
      set_wire_meta(null)
    }
  }, [dataset, min_pop, base_max_cities, include_aliases, enabled])

  useEffect(() => {
    if (options.selectedCityKey !== undefined)
      set_selected_city_key(options.selectedCityKey)
  }, [options.selectedCityKey])

  //Fetch raw wire buffer for active year immediately, then decode JS fallback list asynchronously
  useEffect(() => {
    if (!enabled) {
      set_cities([])
      set_wire_buffer(null)
      set_wire_meta(null)
      set_is_loading(false)
      return
    }

    let decode_timer: ReturnType<typeof setTimeout> | null = null
    let is_cancelled = false
    let prefetch_timer: ReturnType<typeof setTimeout> | null = null
    let rounded_year = Math.round(year)
    let cache_key = buildWireCacheKey(dataset, rounded_year, min_pop, base_max_cities, '', include_aliases)
    let next_meta: StadesterWireMeta = {
      dataset,
      maxCities: base_max_cities,
      minPop: min_pop,
      year: rounded_year,
    }

    let schedulePrefetch = function (): void {
      if (is_playing_ref.current && !performant_mode_ref.current) {
        if (prefetch_timer)
          clearTimeout(prefetch_timer)
        prefetch_timer = setTimeout(() => {
          if (!is_cancelled) {
            fetchStadesterWireBufferAsync(dataset, rounded_year + 1, min_pop, base_max_cities, undefined, include_aliases).catch(() => {})
            fetchStadesterWireBufferAsync(dataset, rounded_year + 2, min_pop, base_max_cities, undefined, include_aliases).catch(() => {})
          }
        }, 120)
      }
    }

    let scheduleDeferredCityDecode = function (arg0_buf: ArrayBuffer): void {
      if (client_cache_ref.current.has(cache_key)) {
        set_cities(client_cache_ref.current.get(cache_key)!)
        return
      }
      if (decode_timer)
        clearTimeout(decode_timer)
      decode_timer = setTimeout(() => {
        if (is_cancelled)
          return
        let decoded = decodeBinaryCitiesWire(arg0_buf) || []
        if (is_cancelled)
          return
        if (client_cache_ref.current.size >= ((performant_mode_ref.current || is_playing_ref.current) ? 5 : 15)) {
          let first_k = client_cache_ref.current.keys().next().value
          if (first_k)
            client_cache_ref.current.delete(first_k)
        }
        client_cache_ref.current.set(cache_key, decoded)
        set_cities(decoded)
      }, 0)
    }

    let cached_raw = raw_wire_cache.get(cache_key)
    if (cached_raw) {
      raw_wire_cache.delete(cache_key)
      raw_wire_cache.set(cache_key, cached_raw)
      set_wire_meta(next_meta)
      set_wire_buffer(cached_raw)
      set_error(null)
      set_is_loading(false)
      scheduleDeferredCityDecode(cached_raw)
      schedulePrefetch()
      return () => {
        is_cancelled = true
        if (decode_timer)
          clearTimeout(decode_timer)
        if (prefetch_timer)
          clearTimeout(prefetch_timer)
      }
    }

    if (abort_controller_ref.current)
      abort_controller_ref.current.abort()
    let controller = new AbortController()
    abort_controller_ref.current = controller

    set_is_loading(true)
    set_error(null)

    fetchStadesterWireBufferAsync(
      dataset,
      rounded_year,
      min_pop,
      base_max_cities,
      undefined,
      include_aliases,
      controller.signal
    )
      .then((arg0_ab) => {
        if (is_cancelled)
          return
        if (arg0_ab) {
          set_wire_meta(next_meta)
          set_wire_buffer(arg0_ab)
          set_is_loading(false)
          scheduleDeferredCityDecode(arg0_ab)
          schedulePrefetch()
        } else {
          set_cities([])
          set_is_loading(false)
        }
      })
      .catch((arg0_err) => {
        if (!is_cancelled) {
          set_error(arg0_err?.message || 'Error loading cities')
          set_is_loading(false)
        }
      })

    return () => {
      is_cancelled = true
      controller.abort()
      if (decode_timer)
        clearTimeout(decode_timer)
      if (prefetch_timer)
        clearTimeout(prefetch_timer)
    }
  }, [enabled, dataset, Math.round(year), min_pop, base_max_cities, include_aliases])

  let effective_city_key = (options.selectedCityKey !== undefined) ? options.selectedCityKey : selected_city_key

  //Fetch full city details when selected
  fetch_full_city_record = useCallback(async function (arg0_key: string) {
    let key = arg0_key
    if (!key)
      return null

    let day = options.day
    let month = options.month
    let full_cache_key = `${dataset}:${key}:${year}:${month ?? ''}:${day ?? ''}`
    if (full_city_cache_ref.current.has(full_cache_key))
      return full_city_cache_ref.current.get(full_cache_key)!

    try {
      let url = `/api/stadester/city?dataset=${encodeURIComponent(dataset)}&key=${encodeURIComponent(key)}&year=${encodeURIComponent(String(year))}`
      if (month !== undefined)
        url += `&month=${encodeURIComponent(String(month))}`
      if (day !== undefined)
        url += `&day=${encodeURIComponent(String(day))}`
      let resp = await fetch(url)
      if (!resp.ok)
        return null
      let data: CityFullRecord = await resp.json()
      if (full_city_cache_ref.current.size >= 64) {
        let first_key = full_city_cache_ref.current.keys().next().value
        if (first_key)
          full_city_cache_ref.current.delete(first_key)
      }
      full_city_cache_ref.current.set(full_cache_key, data)
      return data
    } catch (arg0_e) {
      console.error('[useStadesterCities] Failed to fetch full city record:', arg0_e)
      return null
    }
  }, [dataset, year, options.month, options.day])

  useEffect(() => {
    if (!effective_city_key) {
      set_selected_city(null)
      return
    }

    let is_cancelled = false
    set_selected_city((arg0_prev) => (arg0_prev?.key === effective_city_key ? arg0_prev : null))
    fetch_full_city_record(effective_city_key).then((arg0_data) => {
      if (!is_cancelled && arg0_data)
        set_selected_city(arg0_data)
    })

    return () => {
      is_cancelled = true
    }
  }, [effective_city_key, fetch_full_city_record])

  //Return statement
  return {
    cities,
    error,
    fetchFullCityRecord: fetch_full_city_record,
    isLoading: is_loading,
    selectedCity: selected_city,
    selectedCityKey: selected_city_key,
    setSelectedCity: set_selected_city,
    setSelectedCityKey: set_selected_city_key,
    wireBuffer: wire_buffer,
    wireMeta: wire_meta,
  }
}
