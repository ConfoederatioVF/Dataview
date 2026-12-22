export interface DemographicBreakdownPayload {
  country: string
  dependencyRatio: number
  female: Record<string, number>
  lastModified?: number
  male: Record<string, number>
  oldAgeDependencyRatio?: number
  sexRatio: number
  totalFemale: number
  totalMale: number
  year?: number
}

export interface SectorBreakdownPayload {
  by_country: Record<string, Record<string, number>>
  global: Record<string, number>
  lastModified?: number
  sectors?: Record<string, number>
  year?: number
}

interface InflightEntry<T> {
  controller: AbortController
  promise: Promise<T | null>
  subscribers: number
}

let MAX_CLIENT_LRU_ENTRIES = 250
let pyramid_client_lru = new Map<string, DemographicBreakdownPayload>()
let pyramid_inflight = new Map<string, InflightEntry<DemographicBreakdownPayload>>()
let sector_country_client_lru = new Map<string, Record<string, number>>()
let sector_global_client_lru = new Map<string, Record<string, number>>()
let sector_inflight = new Map<string, InflightEntry<SectorBreakdownPayload>>()
let server_known_geom_hashes = new Set<string>()

/**
 * Clears all client-side demographic pyramid and sectoral breakdown LRU caches.
 *
 * @returns {void}
 */
export function clearBreakdownClientCache (): void {
  //Function body
  pyramid_client_lru.clear()
  sector_country_client_lru.clear()
  sector_global_client_lru.clear()
  server_known_geom_hashes.clear()
}

/**
 * Computes a fast deterministic geometry fingerprint so drawn custom polygons or border
 * dataset switches at the same year never collide in the client LRU cache.
 *
 * @param {any} arg0_geometry
 *
 * @returns {string}
 */
export function fingerprintGeometry (arg0_geometry: any): string {
  //Convert from parameters
  let geometry = arg0_geometry

  //Guard clauses
  if (!geometry || !geometry.coordinates)
    return 'nogeom'

  //Declare local instance variables
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  let polygons: number[][][][] = geometry.type === 'Polygon'
    ? [geometry.coordinates]
    : geometry.coordinates

  //Function body
  h1 = ((h1 ^ polygons.length)*0x01000193) >>> 0
  for (let p = 0; p < polygons.length; p++) {
    let rings = polygons[p]
    if (!rings)
      continue
    h1 = ((h1 ^ rings.length)*0x01000193) >>> 0
    for (let r = 0; r < rings.length; r++) {
      let ring = rings[r]
      let len = ring.length
      h2 = ((h2 ^ len)*0x01000193) >>> 0
      let step = len > 64 ? Math.max(1, Math.floor(len/32)) : 1
      for (let i = 0; i < len; i += step) {
        let pt = ring[i]
        h1 = ((h1 ^ Math.round(pt[0]*10000))*0x01000193) >>> 0
        h2 = ((h2 ^ Math.round(pt[1]*10000))*0x01000193) >>> 0
      }
      if (len > 0) {
        let last = ring[len - 1]
        h1 = ((h1 ^ Math.round(last[0]*10000))*0x01000193) >>> 0
        h2 = ((h2 ^ Math.round(last[1]*10000))*0x01000193) >>> 0
      }
    }
  }

  //Return statement
  return `${h1.toString(16)}_${h2.toString(16)}`
}

/**
 * Fetches a demographic population pyramid with client LRU caching, keyframe snapping,
 * refcounted in-flight deduplication, and strict AbortSignal cancellation.
 *
 * @param {object} arg0_options
 * @param {number[]} [arg0_options.availableKeyframes]
 * @param {string} [arg0_options.country='Global']
 * @param {boolean} [arg0_options.forceRefresh=false]
 * @param {any} [arg0_options.geometry]
 * @param {string} [arg0_options.geometryKey]
 * @param {AbortSignal} [arg0_options.signal]
 * @param {number} arg0_options.year
 *
 * @returns {Promise<DemographicBreakdownPayload | null>}
 */
export async function fetchDemographicPyramidAsync (arg0_options: {
  availableKeyframes?: number[]
  country?: string
  forceRefresh?: boolean
  geometry?: any
  geometryKey?: string
  signal?: AbortSignal
  year: number
}): Promise<DemographicBreakdownPayload | null> {
  //Convert from parameters
  let options = arg0_options
  let country_name = (options.country || 'Global').trim()
  let force_refresh = Boolean(options.forceRefresh)
  let geometry = options.geometry
  let kf_year = snapToClosestKeyframe(options.year, options.availableKeyframes)
  let signal = options.signal

  //Guard clauses
  if (signal?.aborted)
    return null

  //Declare local instance variables
  let entity_key = options.geometryKey || country_name.toLowerCase()
  let geom_fp = geometry ? `:${fingerprintGeometry(geometry)}` : ''
  let cache_key = `age_sex:${kf_year}:${entity_key}${geom_fp}`

  //Function body
  if (!force_refresh) {
    let cached = touchLruGet(pyramid_client_lru, cache_key)
    if (cached)
      return cached
  }

  let run_fetch = async (arg0_internal_signal: AbortSignal): Promise<DemographicBreakdownPayload | null> => {
    let resp: Response | undefined = undefined
    let geom_hash = geometry ? fingerprintGeometry(geometry) : ''
    let can_use_hash_get = Boolean(geom_hash && server_known_geom_hashes.has(geom_hash))

    if (can_use_hash_get) {
      let url = `/api/raster/breakdown?layer=age_sex&year=${kf_year}&geomHash=${encodeURIComponent(geom_hash)}`
      if (country_name && country_name.toLowerCase() !== 'global')
        url += `&country=${encodeURIComponent(country_name)}`
      if (force_refresh)
        url += '&forceRefresh=1'
      resp = await fetch(url, { signal: arg0_internal_signal })
      if (resp.status === 412) {
        server_known_geom_hashes.delete(geom_hash)
        can_use_hash_get = false
      }
    }

    if (!can_use_hash_get) {
      if (geometry) {
        let trimmed_geom = trimGeometryPrecision(geometry, 4)
        resp = await fetch('/api/raster/breakdown', {
          body: JSON.stringify({
            country: country_name,
            forceRefresh: force_refresh,
            geomHash: geom_hash,
            geometry: trimmed_geom,
            layer: 'age_sex',
            year: kf_year,
          }),
          headers: { 'Content-Type': 'application/json' },
          method: 'POST',
          signal: arg0_internal_signal,
        })
        if (resp.ok && geom_hash) {
          if (server_known_geom_hashes.size >= 500)
            server_known_geom_hashes.clear()
          server_known_geom_hashes.add(geom_hash)
        }
      } else {
        let url = `/api/raster/breakdown?layer=age_sex&year=${kf_year}`
        if (country_name && country_name.toLowerCase() !== 'global')
          url += `&country=${encodeURIComponent(country_name)}`
        if (force_refresh)
          url += '&forceRefresh=1'
        resp = await fetch(url, { signal: arg0_internal_signal })
      }
    }

    if (!resp || !resp.ok)
      return null

    let json = await resp.json()
    if (json && json.male && json.female) {
      touchLruSet(pyramid_client_lru, cache_key, json, MAX_CLIENT_LRU_ENTRIES)
      return json as DemographicBreakdownPayload
    }
    return null
  }

  //Return statement
  return runRefcountedInflight(pyramid_inflight, cache_key, force_refresh, signal, run_fetch)
}

/**
 * Fetches sectoral breakdowns with incremental per-country caching so already-cached countries
 * are never re-requested when switching pages or adding countries.
 *
 * @param {object} arg0_options
 * @param {number[]} [arg0_options.availableKeyframes]
 * @param {string[]} [arg0_options.countries=[]]
 * @param {boolean} [arg0_options.forceRefresh=false]
 * @param {Array<{ geometry: any; name: string }>} [arg0_options.geometries=[]]
 * @param {string} [arg0_options.layerId='professions_percentage']
 * @param {string[]} [arg0_options.priorityNames=[]]
 * @param {AbortSignal} [arg0_options.signal]
 * @param {number} arg0_options.year
 *
 * @returns {Promise<SectorBreakdownPayload | null>}
 */
export async function fetchSectorBreakdownAsync (arg0_options: {
  availableKeyframes?: number[]
  countries?: string[]
  forceRefresh?: boolean
  geometries?: Array<{ geometry: any; name: string }>
  layerId?: string
  priorityNames?: string[]
  signal?: AbortSignal
  year: number
}): Promise<SectorBreakdownPayload | null> {
  //Convert from parameters
  let options = arg0_options
  let countries = options.countries || []
  let force_refresh = Boolean(options.forceRefresh)
  let geometries = options.geometries || []
  let kf_year = snapToClosestKeyframe(options.year, options.availableKeyframes)
  let layer_id = options.layerId || 'professions_percentage'
  let priority_set = new Set((options.priorityNames || []).map((arg0_n) => arg0_n.toLowerCase().trim()))
  let signal = options.signal

  //Guard clauses
  if (signal?.aborted)
    return null

  //Declare local instance variables
  let cached_by_country: Record<string, Record<string, number>> = {}
  let cached_global = force_refresh ? undefined : touchLruGet(sector_global_client_lru, `${layer_id}:${kf_year}`)
  let missing_countries: string[] = []
  let missing_geometries: Array<{ geometry: any; name: string }> = []

  //Function body
  let geom_by_name = new Map<string, any>()
  for (let i = 0; i < geometries.length; i++) {
    let g = geometries[i]
    if (g.name && g.geometry)
      geom_by_name.set(g.name.toLowerCase().trim(), g.geometry)
  }

  for (let i = 0; i < countries.length; i++) {
    let name = countries[i].trim()
    if (!name || name.toLowerCase() === 'global')
      continue
    let g_obj = geom_by_name.get(name.toLowerCase())
    let geom_fp = g_obj ? `:${fingerprintGeometry(g_obj)}` : ''
    let c_key = `${layer_id}:${kf_year}:${name.toLowerCase()}${geom_fp}`
    let hit = force_refresh ? undefined : touchLruGet(sector_country_client_lru, c_key)
    if (hit) {
      cached_by_country[name] = hit
    } else {
      missing_countries.push(name)
    }
  }

  for (let i = 0; i < geometries.length; i++) {
    let g = geometries[i]
    let g_name = g.name?.trim()
    if (!g_name)
      continue
    let geom_fp = g.geometry ? `:${fingerprintGeometry(g.geometry)}` : ''
    let c_key = `${layer_id}:${kf_year}:${g_name.toLowerCase()}${geom_fp}`
    let hit = force_refresh ? undefined : touchLruGet(sector_country_client_lru, c_key)
    if (hit) {
      cached_by_country[g_name] = hit
    } else if (!missing_geometries.some((arg0_m) => arg0_m.name === g_name)) {
      missing_geometries.push(g)
      if (!missing_countries.includes(g_name))
        missing_countries.push(g_name)
    }
  }

  if (cached_global && missing_countries.length === 0) {
    return {
      by_country: cached_by_country,
      global: cached_global,
      sectors: cached_global,
      year: kf_year,
    }
  }

  //Prioritise currently visible paged countries first
  missing_countries.sort((arg0_a, arg1_b) => {
    let pa = priority_set.has(arg0_a.toLowerCase()) ? 0 : 1
    let pb = priority_set.has(arg1_b.toLowerCase()) ? 0 : 1
    if (pa !== pb)
      return pa - pb
    return arg0_a.localeCompare(arg1_b)
  })
  missing_geometries.sort((arg0_a, arg1_b) => {
    let pa = priority_set.has(arg0_a.name.toLowerCase()) ? 0 : 1
    let pb = priority_set.has(arg1_b.name.toLowerCase()) ? 0 : 1
    if (pa !== pb)
      return pa - pb
    return arg0_a.name.localeCompare(arg1_b.name)
  })

  let missing_hashes = missing_geometries.map((arg0_g) => fingerprintGeometry(arg0_g.geometry))
  let req_key = `${layer_id}:${kf_year}:${missing_countries.map((arg0_n) => arg0_n.toLowerCase()).join('|')}:${missing_hashes.join('|')}`

  let run_fetch = async (arg0_internal_signal: AbortSignal): Promise<SectorBreakdownPayload | null> => {
    let resp: Response | undefined = undefined
    let has_comma_in_geom_name = missing_geometries.some((arg0_g) => arg0_g.name.includes(','))
    let all_known = !has_comma_in_geom_name &&
      missing_geometries.length > 0 &&
      missing_geometries.length === missing_countries.length &&
      missing_hashes.every((arg0_h) => server_known_geom_hashes.has(arg0_h))

    if (all_known) {
      let names_param = missing_geometries.map((arg0_g) => arg0_g.name).join(',')
      let url = `/api/raster/breakdown?layer=${encodeURIComponent(layer_id)}&year=${kf_year}&countries=${encodeURIComponent(names_param)}&geomHashes=${encodeURIComponent(missing_hashes.join(','))}`
      if (force_refresh)
        url += '&forceRefresh=1'
      resp = await fetch(url, { signal: arg0_internal_signal })
      if (resp.status === 412) {
        for (let i = 0; i < missing_hashes.length; i++)
          server_known_geom_hashes.delete(missing_hashes[i])
        all_known = false
      }
    }

    if (!all_known) {
      if (missing_geometries.length > 0) {
        let trimmed_geoms = missing_geometries.map((arg0_g) => ({
          geometry: trimGeometryPrecision(arg0_g.geometry, 4),
          name: arg0_g.name,
        }))
        resp = await fetch('/api/raster/breakdown', {
          body: JSON.stringify({
            countries: missing_countries,
            forceRefresh: force_refresh,
            geomHashes: missing_hashes,
            geometries: trimmed_geoms,
            layer: layer_id,
            year: kf_year,
          }),
          headers: { 'Content-Type': 'application/json' },
          method: 'POST',
          signal: arg0_internal_signal,
        })
        if (resp.ok) {
          if (server_known_geom_hashes.size >= 500)
            server_known_geom_hashes.clear()
          for (let i = 0; i < missing_hashes.length; i++)
            server_known_geom_hashes.add(missing_hashes[i])
        }
      } else if (missing_countries.some((arg0_c) => arg0_c.includes(','))) {
        resp = await fetch('/api/raster/breakdown', {
          body: JSON.stringify({
            countries: missing_countries,
            forceRefresh: force_refresh,
            layer: layer_id,
            year: kf_year,
          }),
          headers: { 'Content-Type': 'application/json' },
          method: 'POST',
          signal: arg0_internal_signal,
        })
      } else {
        let url = `/api/raster/breakdown?layer=${encodeURIComponent(layer_id)}&year=${kf_year}`
        if (missing_countries.length > 0)
          url += `&countries=${encodeURIComponent(missing_countries.join(','))}`
        if (force_refresh)
          url += '&forceRefresh=1'
        resp = await fetch(url, { signal: arg0_internal_signal })
      }
    }

    if (!resp || !resp.ok)
      return null

    let json = await resp.json()
    if (!json)
      return null

    let global_map = json.global || json.sectors
    if (global_map)
      touchLruSet(sector_global_client_lru, `${layer_id}:${kf_year}`, global_map, MAX_CLIENT_LRU_ENTRIES)

    let merged_by_country: Record<string, Record<string, number>> = { ...cached_by_country }
    if (json.by_country) {
      let keys = Object.keys(json.by_country)
      for (let i = 0; i < keys.length; i++) {
        let k = keys[i]
        let val = json.by_country[k]
        let g_obj = geom_by_name.get(k.toLowerCase().trim())
        let geom_fp = g_obj ? `:${fingerprintGeometry(g_obj)}` : ''
        merged_by_country[k] = val
        touchLruSet(sector_country_client_lru, `${layer_id}:${kf_year}:${k.toLowerCase().trim()}${geom_fp}`, val, MAX_CLIENT_LRU_ENTRIES)
      }
    }

    //Return statement
    return {
      by_country: merged_by_country,
      global: global_map || cached_global || {},
      lastModified: json.lastModified,
      sectors: global_map || cached_global || {},
      year: kf_year,
    }
  }

  //Return statement
  return runRefcountedInflight(sector_inflight, req_key, force_refresh, signal, run_fetch)
}

/**
 * Synchronously checks whether a demographic pyramid payload is already warm in the client LRU.
 *
 * @param {number} arg0_year
 * @param {number[] | undefined} arg1_keyframes
 * @param {string} [arg2_entity_key='global']
 *
 * @returns {DemographicBreakdownPayload | undefined}
 */
export function getCachedDemographicPyramid (
  arg0_year: number,
  arg1_keyframes?: number[],
  arg2_entity_key?: string,
  arg3_geometry?: any
): DemographicBreakdownPayload | undefined {
  //Convert from parameters
  let entity_key = (arg2_entity_key || 'global').toLowerCase().trim()
  let geom_fp = arg3_geometry ? `:${fingerprintGeometry(arg3_geometry)}` : ''
  let kf_year = snapToClosestKeyframe(arg0_year, arg1_keyframes)

  //Return statement
  return touchLruGet(pyramid_client_lru, `age_sex:${kf_year}:${entity_key}${geom_fp}`)
}

/**
 * Synchronously checks whether a global + requested countries sector breakdown is warm in client LRU.
 *
 * @param {string} arg0_layer_id
 * @param {number} arg1_year
 * @param {number[] | undefined} arg2_keyframes
 * @param {string[]} [arg3_countries=[]]
 * @param {Array<{ geometry: any; name: string }>} [arg4_geometries=[]]
 *
 * @returns {SectorBreakdownPayload | undefined}
 */
export function getCachedSectorBreakdown (
  arg0_layer_id: string,
  arg1_year: number,
  arg2_keyframes?: number[],
  arg3_countries?: string[],
  arg4_geometries?: Array<{ geometry: any; name: string }>
): SectorBreakdownPayload | undefined {
  //Convert from parameters
  let countries = arg3_countries || []
  let geometries = arg4_geometries || []
  let kf_year = snapToClosestKeyframe(arg1_year, arg2_keyframes)
  let layer_id = arg0_layer_id || 'professions_percentage'

  //Declare local instance variables
  let geom_by_name = new Map<string, any>()
  let global_hit = touchLruGet(sector_global_client_lru, `${layer_id}:${kf_year}`)

  //Guard clauses
  if (!global_hit)
    return undefined

  //Function body
  for (let i = 0; i < geometries.length; i++) {
    let g = geometries[i]
    if (g.name && g.geometry)
      geom_by_name.set(g.name.toLowerCase().trim(), g.geometry)
  }

  let by_country: Record<string, Record<string, number>> = {}
  for (let i = 0; i < countries.length; i++) {
    let name = countries[i].trim()
    if (!name || name.toLowerCase() === 'global')
      continue
    let g_obj = geom_by_name.get(name.toLowerCase())
    let geom_fp = g_obj ? `:${fingerprintGeometry(g_obj)}` : ''
    let c_hit = touchLruGet(sector_country_client_lru, `${layer_id}:${kf_year}:${name.toLowerCase()}${geom_fp}`)
    if (!c_hit)
      return undefined
    by_country[name] = c_hit
  }

  //Return statement
  return {
    by_country,
    global: global_hit,
    sectors: global_hit,
    year: kf_year,
  }
}

/**
 * Snaps a timeline year to its closest available keyframe year so interpolated ticks
 * never trigger redundant server requests.
 *
 * @param {number} arg0_year
 * @param {number[]} [arg1_keyframes]
 *
 * @returns {number}
 */
export function snapToClosestKeyframe (
  arg0_year: number,
  arg1_keyframes?: number[]
): number {
  //Convert from parameters
  let keyframes = arg1_keyframes
  let raw_year = arg0_year === 0 ? 1 : arg0_year

  //Guard clauses
  if (!keyframes || keyframes.length === 0)
    return raw_year

  //Declare local instance variables
  let closest = keyframes[0]
  let min_diff = Math.abs(raw_year - closest)

  //Function body
  for (let i = 1; i < keyframes.length; i++) {
    let diff = Math.abs(raw_year - keyframes[i])
    if (diff < min_diff) {
      min_diff = diff
      closest = keyframes[i]
    }
  }

  //Return statement
  return closest === 0 ? 1 : closest
}

/**
 * Trims GeoJSON Polygon / MultiPolygon coordinates to fixed decimal places (~11 m at 4 decimals)
 * to shrink POST payload size without altering raster grid assignment.
 *
 * @param {any} arg0_geometry
 * @param {number} [arg1_decimals=4]
 *
 * @returns {any}
 */
export function trimGeometryPrecision (arg0_geometry: any, arg1_decimals?: number): any {
  //Convert from parameters
  let decimals = arg1_decimals !== undefined ? arg1_decimals : 4
  let geometry = arg0_geometry

  //Guard clauses
  if (!geometry || !geometry.coordinates)
    return geometry

  //Declare local instance variables
  let factor = Math.pow(10, decimals)
  let trim_ring = (arg0_ring: number[][]): number[][] => {
    let out: number[][] = new Array(arg0_ring.length)
    for (let i = 0; i < arg0_ring.length; i++) {
      let pt = arg0_ring[i]
      out[i] = [Math.round(pt[0]*factor)/factor, Math.round(pt[1]*factor)/factor]
    }
    return out
  }

  //Function body
  if (geometry.type === 'Polygon') {
    return {
      coordinates: (geometry.coordinates as number[][][]).map(trim_ring),
      type: 'Polygon',
    }
  }
  if (geometry.type === 'MultiPolygon') {
    return {
      coordinates: (geometry.coordinates as number[][][][]).map((arg0_poly) => arg0_poly.map(trim_ring)),
      type: 'MultiPolygon',
    }
  }

  //Return statement
  return geometry
}

/**
 * Deduplicates concurrent identical fetches while aborting the underlying HTTP request
 * only when all subscribed callers have aborted.
 */
function runRefcountedInflight<T> (
  arg0_map: Map<string, InflightEntry<T>>,
  arg1_key: string,
  arg2_force_refresh: boolean,
  arg3_signal: AbortSignal | undefined,
  arg4_runner: (arg0_sig: AbortSignal) => Promise<T | null>
): Promise<T | null> {
  //Convert from parameters
  let force_refresh = arg2_force_refresh
  let inflight_map = arg0_map
  let key = arg1_key
  let runner = arg4_runner
  let signal = arg3_signal

  //Guard clauses
  if (signal?.aborted)
    return Promise.resolve(null)

  //Function body
  let entry = !force_refresh ? inflight_map.get(key) : undefined
  if (!entry) {
    let controller = new AbortController()
    let promise = runner(controller.signal)
      .catch((arg0_err: any) => {
        if (arg0_err?.name === 'AbortError')
          return null
        throw arg0_err
      })
      .finally(() => {
        if (inflight_map.get(key) === entry)
          inflight_map.delete(key)
      })
    entry = { controller, promise, subscribers: 0 }
    inflight_map.set(key, entry)
  }

  entry.subscribers++
  let active_entry = entry

  if (!signal) {
    return active_entry.promise.finally(() => {
      active_entry.subscribers = Math.max(0, active_entry.subscribers - 1)
    })
  }

  //Return statement
  return new Promise<T | null>((resolve, reject) => {
    let settled = false
    let on_abort = () => {
      if (settled)
        return
      settled = true
      active_entry.subscribers = Math.max(0, active_entry.subscribers - 1)
      if (active_entry.subscribers === 0)
        active_entry.controller.abort()
      resolve(null)
    }

    signal.addEventListener('abort', on_abort, { once: true })
    active_entry.promise.then(
      (arg0_val) => {
        if (settled)
          return
        settled = true
        signal.removeEventListener('abort', on_abort)
        active_entry.subscribers = Math.max(0, active_entry.subscribers - 1)
        resolve(arg0_val)
      },
      (arg0_err) => {
        if (settled)
          return
        settled = true
        signal.removeEventListener('abort', on_abort)
        active_entry.subscribers = Math.max(0, active_entry.subscribers - 1)
        reject(arg0_err)
      }
    )
  })
}

/**
 * Reads an entry from an LRU Map and promotes it to most-recently-used.
 */
function touchLruGet<T> (arg0_map: Map<string, T>, arg1_key: string): T | undefined {
  //Convert from parameters
  let key = arg1_key
  let map = arg0_map

  //Guard clauses
  if (!map.has(key))
    return undefined

  //Function body
  let val = map.get(key)!
  map.delete(key)
  map.set(key, val)

  //Return statement
  return val
}

/**
 * Writes an entry into an LRU Map, evicting oldest entries if capacity is exceeded.
 */
function touchLruSet<T> (
  arg0_map: Map<string, T>,
  arg1_key: string,
  arg2_val: T,
  arg3_max: number
): void {
  //Convert from parameters
  let key = arg1_key
  let map = arg0_map
  let max_entries = arg3_max
  let val = arg2_val

  //Function body
  if (map.has(key))
    map.delete(key)
  while (map.size >= max_entries) {
    let oldest = map.keys().next().value
    if (oldest !== undefined)
      map.delete(oldest)
    else
      break
  }
  map.set(key, val)
}
