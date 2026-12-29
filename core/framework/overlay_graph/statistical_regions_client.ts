/**
 * Client-side cached fetcher for Graph Overlay statistical region borders
 * (`/api/overlay-graph/statistical-regions?region=<region_preset>`).
 *
 * @module core/framework/overlay_graph/statistical_regions_client
 */

import {
  normaliseOverlayGraphRegionPreset,
  type OverlayGraphRegionPresetId,
} from '../geopng/types.ts'
import { getStatisticalRegionsCacheVersion } from '../stadester/stadester_cache_version.ts'

export interface StatisticalBorderArc {
  kind: 'internal' | 'outer'
  leftColour: string
  leftId: string
  path: [number, number][]
  rightColour: string | null
  rightId: string | null
}

export interface StatisticalRegionFeatureProperties {
  colour: string
  id: string
  labelPoint: [number, number]
  name: string
  regionId: OverlayGraphRegionPresetId
  subregionIndex: number
}

export interface StatisticalRegionGeoJsonFeature {
  geometry: {
    coordinates: any
    type: 'MultiPolygon' | 'Polygon'
  }
  properties: StatisticalRegionFeatureProperties
  type: 'Feature'
}

export interface StatisticalRegionsPayload {
  arcs: StatisticalBorderArc[]
  features: StatisticalRegionGeoJsonFeature[]
  regionId: OverlayGraphRegionPresetId
  regionName: string
  type: 'FeatureCollection'
}

let in_flight_map = new Map<OverlayGraphRegionPresetId, Promise<StatisticalRegionsPayload>>()
let payload_cache = new Map<OverlayGraphRegionPresetId, StatisticalRegionsPayload>()


/**
 * Clears all cached statistical region border payloads from browser memory.
 *
 * @returns {void}
 */
export function clearStatisticalRegionsClientCache (): void {
  //Function body
  in_flight_map.clear()
  payload_cache.clear()
}


/**
 * Fetches and caches the dissolved statistical region border payload for `arg0_region_preset`,
 * deduplicating concurrent in-flight requests and honouring live cache-busting version tokens.
 *
 * @param {OverlayGraphRegionPresetId | string | null | undefined} [arg0_region_preset='world']
 * @param {{ force?: boolean }} [arg1_options]
 *
 * @returns {Promise<StatisticalRegionsPayload>}
 */
export function fetchStatisticalRegionsAsync (
  arg0_region_preset?: OverlayGraphRegionPresetId | string | null,
  arg1_options?: { force?: boolean }
): Promise<StatisticalRegionsPayload> {
  //Convert from parameters
  let force = Boolean(arg1_options?.force)
  let region_preset = normaliseOverlayGraphRegionPreset(arg0_region_preset)

  //Declare local instance variables
  let cached = payload_cache.get(region_preset)
  let existing = in_flight_map.get(region_preset)

  //Guard clauses
  if (!force && cached)
    return Promise.resolve(cached)
  if (!force && existing)
    return existing

  //Function body
  let sr_ver = getStatisticalRegionsCacheVersion()
  let ver_suffix = sr_ver
    ? `&v=${encodeURIComponent(sr_ver)}`
    : (force ? `&v=${Date.now()}` : '')
  let url = `/api/overlay-graph/statistical-regions?region=${encodeURIComponent(region_preset)}${ver_suffix}`
  let promise = fetch(url, { cache: 'no-cache' })
    .then((arg0_res) => {
      if (!arg0_res.ok)
        throw new Error(`HTTP ${arg0_res.status} fetching statistical regions (${region_preset})`)
      return arg0_res.json() as Promise<StatisticalRegionsPayload>
    })
    .then((arg0_data) => {
      payload_cache.set(region_preset, arg0_data)
      if (in_flight_map.get(region_preset) === promise)
        in_flight_map.delete(region_preset)
      return arg0_data
    })
    .catch((arg0_err) => {
      if (in_flight_map.get(region_preset) === promise)
        in_flight_map.delete(region_preset)
      throw arg0_err
    })

  in_flight_map.set(region_preset, promise)

  //Return statement
  return promise
}


/**
 * Returns the already-cached statistical region border payload for `arg0_region_preset`, or `null`.
 *
 * @param {OverlayGraphRegionPresetId | string | null | undefined} [arg0_region_preset='world']
 *
 * @returns {StatisticalRegionsPayload | null}
 */
export function getCachedStatisticalRegions (
  arg0_region_preset?: OverlayGraphRegionPresetId | string | null
): StatisticalRegionsPayload | null {
  //Convert from parameters
  let region_preset = normaliseOverlayGraphRegionPreset(arg0_region_preset)

  //Return statement
  return payload_cache.get(region_preset) || null
}
