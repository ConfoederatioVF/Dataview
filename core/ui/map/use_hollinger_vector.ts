import { useEffect, useRef, useState } from 'react'

export interface UseHollingerVectorOptions {
  enabled: boolean
  isPlaying?: boolean
  timelineYear: number
}

export interface UseHollingerVectorResult {
  geojson: any | null
  isLoading: boolean
  snapYear: number | null
}

let MAX_HOLLINGER_VECTOR_CACHE = 96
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
 * Fetches or reuses a deduplicated in-flight promise for a Hollinger land-surface vector year.
 *
 * @param {number} arg0_year
 *
 * @returns {Promise<{ geojson: any; snap_year: number } | null>}
 */
function fetchHollingerVectorYear (arg0_year: number): Promise<{ geojson: any; snap_year: number } | null> {
  let cached = hollinger_vector_cache.get(arg0_year)
  if (cached)
    return Promise.resolve(cached)
  let existing = hollinger_vector_in_flight.get(arg0_year)
  if (existing)
    return existing

  let promise = fetch(`/api/hollinger/land_surface_vector?year=${encodeURIComponent(String(arg0_year))}`)
    .then(async (arg0_resp) => {
      if (!arg0_resp.ok)
        throw new Error(`HTTP ${arg0_resp.status}`)
      let header_snap = arg0_resp.headers.get('X-Hollinger-Snap-Year')
      let data = await arg0_resp.json()
      let entry = {
        geojson: data,
        snap_year: header_snap ? parseInt(header_snap, 10) : arg0_year,
      }
      setHollingerVectorCacheEntry(arg0_year, entry)
      return entry
    })
    .catch((arg0_err) => {
      if (arg0_err?.name !== 'AbortError')
        console.warn('[HollingerVector] Failed to load land_surface vector GeoJSON:', arg0_err)
      return null
    })
    .finally(() => {
      hollinger_vector_in_flight.delete(arg0_year)
    })
  hollinger_vector_in_flight.set(arg0_year, promise)
  return promise
}

/**
 * Fetches pre-vectorised Land Surface polygon keyframes for the vector toggle mode,
 * with synchronous render-pass cache hits, zero snapbacks, and lookahead playback prefetch.
 *
 * @param {UseHollingerVectorOptions} arg0_options
 *
 * @returns {UseHollingerVectorResult}
 */
export function useHollingerVector (arg0_options: UseHollingerVectorOptions): UseHollingerVectorResult {
  //Convert from parameters
  let options = arg0_options
  let enabled = options.enabled
  let is_playing = Boolean(options.isPlaying)
  let rounded_year = Math.round(options.timelineYear)

  //Declare local instance variables
  let [geojson, set_geojson] = useState<any | null>(null)
  let [is_loading, set_is_loading] = useState<boolean>(false)
  let last_entry_ref = useRef<{ geojson: any; snap_year: number } | null>(null)
  let [snap_year, set_snap_year] = useState<number | null>(null)

  //Function body
  useEffect(() => {
    if (!enabled)
      return

    let cached = hollinger_vector_cache.get(rounded_year)
    let active = true
    if (cached) {
      last_entry_ref.current = cached
      if (!is_playing) {
        set_geojson(cached.geojson)
        set_snap_year(cached.snap_year)
        set_is_loading(false)
      }
    } else {
      set_is_loading(true)
      fetchHollingerVectorYear(rounded_year).then((arg0_entry) => {
        if (!active)
          return
        if (arg0_entry) {
          last_entry_ref.current = arg0_entry
          set_geojson(arg0_entry.geojson)
          set_snap_year(arg0_entry.snap_year)
        }
        set_is_loading(false)
      })
    }

    //Lookahead prefetch upcoming years during playback so vector keyframes stay in lockstep sync
    if (is_playing) {
      let step_yr = rounded_year < 1790 ? 10 : 1
      for (let i = 1; i <= 4; i++) {
        let next_y = Math.min(2026, rounded_year + i*step_yr)
        if (!hollinger_vector_cache.has(next_y) && !hollinger_vector_in_flight.has(next_y) && hollinger_vector_in_flight.size < 3)
          void fetchHollingerVectorYear(next_y)
      }
    }

    return () => {
      active = false
    }
  }, [enabled, is_playing, rounded_year])

  let sync_cached = enabled ? hollinger_vector_cache.get(rounded_year) : undefined
  if (sync_cached)
    last_entry_ref.current = sync_cached
  let resolved_entry = sync_cached || last_entry_ref.current

  //Return statement
  return {
    geojson: enabled ? (resolved_entry?.geojson ?? geojson) : null,
    isLoading: enabled && !sync_cached && is_loading,
    snapYear: resolved_entry?.snap_year ?? snap_year,
  }
}
