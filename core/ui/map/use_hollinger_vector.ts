import { useEffect, useState } from 'react'

export interface UseHollingerVectorOptions {
  enabled: boolean
  timelineYear: number
}

export interface UseHollingerVectorResult {
  geojson: any | null
  isLoading: boolean
  snapYear: number | null
}

let MAX_HOLLINGER_VECTOR_CACHE = 64
let hollinger_vector_cache = new Map<number, { geojson: any; snap_year: number }>()
let hollinger_vector_in_flight = new Map<number, Promise<{ geojson: any; snap_year: number } | null>>()

/**
 * Inserts a decoded Hollinger vector snapshot into the bounded LRU cache.
 *
 * @param {number} arg0_year
 * @param {{ geojson: any; snap_year: number }} arg1_entry
 *
 * @returns {void}
 */
function setHollingerVectorCacheEntry (
  arg0_year: number,
  arg1_entry: { geojson: any; snap_year: number }
): void {
  //Convert from parameters
  let entry = arg1_entry
  let year = arg0_year

  //Function body
  if (hollinger_vector_cache.has(year))
    hollinger_vector_cache.delete(year)
  for (; hollinger_vector_cache.size >= MAX_HOLLINGER_VECTOR_CACHE;) {
    let oldest = hollinger_vector_cache.keys().next().value
    if (oldest !== undefined)
      hollinger_vector_cache.delete(oldest)
    else
      break
  }
  hollinger_vector_cache.set(year, entry)
}

/**
 * Fetches pre-vectorised Land Surface polygon keyframes for the vector toggle mode,
 * keyed by integer year with bounded LRU caching so 60 Hz playback never abort-starves.
 *
 * @param {UseHollingerVectorOptions} arg0_options
 *
 * @returns {UseHollingerVectorResult}
 */
export function useHollingerVector (arg0_options: UseHollingerVectorOptions): UseHollingerVectorResult {
  //Convert from parameters
  let options = arg0_options
  let enabled = options.enabled
  let rounded_year = Math.round(options.timelineYear)

  //Declare local instance variables
  let [geojson, set_geojson] = useState<any | null>(null)
  let [is_loading, set_is_loading] = useState<boolean>(false)
  let [snap_year, set_snap_year] = useState<number | null>(null)

  //Function body
  useEffect(() => {
    if (!enabled)
      return

    let cached = hollinger_vector_cache.get(rounded_year)
    if (cached) {
      set_geojson(cached.geojson)
      set_snap_year(cached.snap_year)
      set_is_loading(false)
      return
    }

    let active = true
    set_is_loading(true)

    let promise = hollinger_vector_in_flight.get(rounded_year)
    if (!promise) {
      promise = fetch(`/api/hollinger/land_surface_vector?year=${encodeURIComponent(String(rounded_year))}`)
        .then(async (arg0_resp) => {
          if (!arg0_resp.ok)
            throw new Error(`HTTP ${arg0_resp.status}`)
          let header_snap = arg0_resp.headers.get('X-Hollinger-Snap-Year')
          let data = await arg0_resp.json()
          let entry = {
            geojson: data,
            snap_year: header_snap ? parseInt(header_snap, 10) : rounded_year,
          }
          setHollingerVectorCacheEntry(rounded_year, entry)
          return entry
        })
        .catch((arg0_err) => {
          if (arg0_err?.name !== 'AbortError')
            console.warn('[HollingerVector] Failed to load land_surface vector GeoJSON:', arg0_err)
          return null
        })
        .finally(() => {
          hollinger_vector_in_flight.delete(rounded_year)
        })
      hollinger_vector_in_flight.set(rounded_year, promise)
    }

    promise.then((arg0_entry) => {
      if (!active)
        return
      if (arg0_entry) {
        set_geojson(arg0_entry.geojson)
        set_snap_year(arg0_entry.snap_year)
      }
      set_is_loading(false)
    })

    return () => {
      active = false
    }
  }, [enabled, rounded_year])

  //Return statement
  return {
    geojson: enabled ? geojson : null,
    isLoading: enabled && is_loading,
    snapYear: snap_year,
  }
}
