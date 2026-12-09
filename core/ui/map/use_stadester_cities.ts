import { useState, useEffect, useRef, useCallback } from 'react'
import { CityPoint, CityFullRecord, StadesterConfig, StadesterDatasetId } from '@framework/geopng/types.ts'
import { resolveDefaultStadesterDataset } from '@framework/stadester/stadester_versions.ts'
import { decodeBinaryCitiesWire } from '@framework/stadester/stadester_wire_decoder.ts'
import { STADESTER_CONFIG } from '@common'

export { decodeBinaryCitiesWire }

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
}

let in_flight_city_fetches = new Map<string, Promise<CityPoint[]>>()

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
  let dataset = arg0_dataset || resolveDefaultStadesterDataset(STADESTER_CONFIG?.stadester)
  let year = arg1_year
  let min_pop = (arg2_min_pop !== undefined) ? Math.max(0.01, arg2_min_pop) : 0.01
  let max_cities = (arg3_max_cities !== undefined) ? arg3_max_cities : 4000
  let color_mode = arg4_color_mode || 'growth'
  let cache = arg5_cache
  let is_playing = Boolean(arg6_is_playing)
  let performant_mode = Boolean(arg7_performant_mode)
  let signal = arg8_signal
  let on_progress = arg9_on_progress
  let bbox = arg10_bbox
  let include_aliases = Boolean(arg11_include_aliases)

  //Declare local instance variables
  let alias_suffix = include_aliases ? ':aliases' : ''
  let bbox_param = bbox ? bbox.map((arg0_v) => Number(arg0_v.toFixed(2))).join(',') : ''
  let cache_key = bbox_param
    ? `${dataset}:${year}:${min_pop}:${max_cities}:${color_mode}:${bbox_param}${alias_suffix}`
    : `${dataset}:${year}:${min_pop}:${max_cities}:${color_mode}${alias_suffix}`
  let pending_promise: Promise<CityPoint[]>

  //Guard clauses
  if (cache && cache.has(cache_key))
    return cache.get(cache_key)!

  if (!signal && !on_progress && in_flight_city_fetches.has(cache_key))
    return in_flight_city_fetches.get(cache_key)!

  //Function body
  pending_promise = (async () => {
    try {
      let url_params = new URLSearchParams({
        colorMode: color_mode,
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
      if (on_progress)
        url_params.set('stream', '1')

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

            if (decoded_any && on_progress && pending_count > 0 && !signal?.aborted) {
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
      } else {
        let data = await res.json()

        if (data.coords && data.keys) {
          let count = data.count || data.keys.length
          for (let i = 0; i < count; i++) {
            if (data.pops[i] < 0.01)
              continue
            let is_cap = data.capitals ? Boolean(data.capitals[i]) : false
            let cap_state_id = data.capital_state_ids ? (data.capital_state_ids[i] || undefined) : undefined
            city_list.push({
              capitalColor: data.capital_colors ? data.capital_colors[i] : undefined,
              capitalOf: data.capital_names ? (data.capital_names[i] || undefined) : undefined,
              capitalStateId: cap_state_id,
              capital_color: data.capital_colors ? data.capital_colors[i] : undefined,
              capital_state_id: cap_state_id,
              capital_state_name: data.capital_names ? (data.capital_names[i] || undefined) : undefined,
              coords: [data.coords[i*2], data.coords[i*2 + 1]],
              country: data.countries ? data.countries[i] : undefined,
              growthRate: data.growth ? data.growth[i] : 0,
              id: data.keys[i],
              isCapital: is_cap,
              is_capital: is_cap,
              key: data.keys[i],
              name: data.names[i],
              other_names: (data.other_names && data.other_names[i]) ? data.other_names[i] : undefined,
              population: data.pops[i],
              region: data.regions ? data.regions[i] : undefined,
            })
          }
        } else if (Array.isArray(data.cities)) {
          city_list = data.cities
            .filter((arg0_c: any) => arg0_c && arg0_c.population >= 0.01)
            .map((arg0_c: any) => ({
              ...arg0_c,
              capitalColor: arg0_c.capital_color || arg0_c.capitalColor || undefined,
              capitalOf: arg0_c.capitalOf || arg0_c.capital_state_name || undefined,
              capitalStateId: arg0_c.capital_state_id || arg0_c.capitalStateId || undefined,
              capital_color: arg0_c.capital_color || arg0_c.capitalColor || undefined,
              capital_state_id: arg0_c.capital_state_id || arg0_c.capitalStateId || undefined,
              capital_state_name: arg0_c.capital_state_name || arg0_c.capitalOf || undefined,
              isCapital: Boolean(arg0_c.is_capital || arg0_c.isCapital),
              is_capital: Boolean(arg0_c.is_capital || arg0_c.isCapital),
            }))
        }
      }

      if (cache && !signal?.aborted) {
        let max_cache_size = (performant_mode || is_playing) ? 5 : 15
        for (; cache.size >= max_cache_size;) {
          let first_key = cache.keys().next().value
          if (first_key)
            cache.delete(first_key)
          else
            break
        }
        cache.set(cache_key, city_list)
      }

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

  if (!signal && !on_progress)
    in_flight_city_fetches.set(cache_key, pending_promise)

  //Return statement
  return pending_promise
}

/**
 * Hook to stream and manage Stadestér historical cities data with client-side caching.
 * Base main-thread fetches are bounded to 4 000 settlements; zoomed viewports and higher/All limits stream off-thread in the Web Worker.
 *
 * @param {UseStadesterCitiesParams} arg0_options
 *
 * @returns {UseStadesterCitiesResult}
 */
export let useStadesterCities = function (arg0_options: UseStadesterCitiesParams): UseStadesterCitiesResult {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : ({} as UseStadesterCitiesParams)
  let cfg = options.config
  let color_mode = cfg?.colorMode || options.colorMode || 'growth'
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
  let selected_city: CityFullRecord | null
  let selected_city_key: string | null
  let set_cities: React.Dispatch<React.SetStateAction<CityPoint[]>>
  let set_error: React.Dispatch<React.SetStateAction<string | null>>
  let set_is_loading: React.Dispatch<React.SetStateAction<boolean>>
  let set_selected_city: React.Dispatch<React.SetStateAction<CityFullRecord | null>>
  let set_selected_city_key: React.Dispatch<React.SetStateAction<string | null>>

  //Function body
  ;[cities, set_cities] = useState<CityPoint[]>([])
  ;[is_loading, set_is_loading] = useState<boolean>(false)
  ;[error, set_error] = useState<string | null>(null)
  ;[selected_city, set_selected_city] = useState<CityFullRecord | null>(null)
  ;[selected_city_key, set_selected_city_key] = useState<string | null>(null)

  abort_controller_ref = useRef<AbortController | null>(null)
  client_cache_ref = useRef<Map<string, CityPoint[]>>(new Map())
  full_city_cache_ref = useRef<Map<string, CityFullRecord>>(new Map())

  //Clear cached city points when layer configuration changes or is disabled
  useEffect(() => {
    client_cache_ref.current.clear()
    if (!enabled)
      set_cities([])
  }, [dataset, min_pop, base_max_cities, color_mode, include_aliases, enabled])

  useEffect(() => {
    if (options.selectedCityKey !== undefined) {
      set_selected_city_key(options.selectedCityKey)
    }
  }, [options.selectedCityKey])

  //Fetch base global cities for active year
  useEffect(() => {
    if (!enabled) {
      set_cities([])
      set_is_loading(false)
      return
    }

    let is_cancelled = false
    let prefetch_timer: ReturnType<typeof setTimeout> | null = null
    let rounded_year = Math.round(year)
    let alias_suffix = include_aliases ? ':aliases' : ''
    let cache_key = `${dataset}:${rounded_year}:${min_pop}:${base_max_cities}:${color_mode}${alias_suffix}`

    let schedule_prefetch = function () {
      if (is_playing && !performant_mode) {
        if (prefetch_timer)
          clearTimeout(prefetch_timer)
        prefetch_timer = setTimeout(() => {
          if (!is_cancelled) {
            fetchStadesterCitiesAsync(dataset, rounded_year + 1, min_pop, base_max_cities, color_mode, client_cache_ref.current, is_playing, performant_mode, undefined, undefined, undefined, include_aliases).catch(() => {})
            fetchStadesterCitiesAsync(dataset, rounded_year + 2, min_pop, base_max_cities, color_mode, client_cache_ref.current, is_playing, performant_mode, undefined, undefined, undefined, include_aliases).catch(() => {})
          }
        }, 120)
      }
    }

    if (client_cache_ref.current.has(cache_key)) {
      set_cities(client_cache_ref.current.get(cache_key)!)
      set_error(null)
      set_is_loading(false)
      schedule_prefetch()
      return () => {
        is_cancelled = true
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

    fetchStadesterCitiesAsync(
      dataset,
      rounded_year,
      min_pop,
      base_max_cities,
      color_mode,
      client_cache_ref.current,
      is_playing,
      performant_mode,
      controller.signal,
      undefined,
      undefined,
      include_aliases
    )
      .then((arg0_list) => {
        if (!is_cancelled) {
          set_cities(arg0_list)
          set_is_loading(false)
          schedule_prefetch()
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
      if (prefetch_timer)
        clearTimeout(prefetch_timer)
    }
  }, [enabled, dataset, Math.round(year), min_pop, base_max_cities, color_mode, include_aliases, is_playing, performant_mode])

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
  }
}
