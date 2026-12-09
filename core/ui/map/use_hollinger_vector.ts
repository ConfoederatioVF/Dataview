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

/**
 * Fetches pre-vectorised Land Surface polygon keyframes for the vector toggle mode.
 *
 * @param {UseHollingerVectorOptions} arg0_options
 *
 * @returns {UseHollingerVectorResult}
 */
export function useHollingerVector (arg0_options: UseHollingerVectorOptions): UseHollingerVectorResult {
  //Convert from parameters
  let options = arg0_options
  let enabled = options.enabled
  let timeline_year = options.timelineYear

  //Declare local instance variables
  let [geojson, set_geojson] = useState<any | null>(null)
  let [is_loading, set_is_loading] = useState<boolean>(false)
  let [snap_year, set_snap_year] = useState<number | null>(null)

  //Function body
  useEffect(() => {
    if (!enabled)
      return

    let controller = new AbortController()
    let active = true
    set_is_loading(true)

    fetch(`/api/hollinger/land_surface_vector?year=${encodeURIComponent(String(Math.round(timeline_year)))}`, {
      signal: controller.signal,
    })
      .then(async (arg0_resp) => {
        if (!arg0_resp.ok)
          throw new Error(`HTTP ${arg0_resp.status}`)
        let header_snap = arg0_resp.headers.get('X-Hollinger-Snap-Year')
        let data = await arg0_resp.json()
        if (active) {
          set_geojson(data)
          set_snap_year(header_snap ? parseInt(header_snap, 10) : Math.round(timeline_year))
          set_is_loading(false)
        }
      })
      .catch((arg0_err) => {
        if (!active || arg0_err?.name === 'AbortError')
          return
        console.warn('[HollingerVector] Failed to load land_surface vector GeoJSON:', arg0_err)
        set_is_loading(false)
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [enabled, timeline_year])

  //Return statement
  return {
    geojson: enabled ? geojson : null,
    isLoading: enabled && is_loading,
    snapYear: snap_year,
  }
}
