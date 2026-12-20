/**
 * Server-side prebaked cache loader, RAM LRU, ETag generator, and single-flight on-demand
 * fallback service for the Overlay Graph API.
 *
 * @module core/server/overlay_graph_service
 */

import fs from 'fs'
import zlib from 'zlib'
import {
  compileOverlayGraphCities,
  compileOverlayGraphPolities,
  getCitiesCachePath,
  getPolityCachePath,
  loadOverlayGraphPrebakeSettings,
} from './overlay_graph_compiler.ts'
import {
  compileOverlayGraphWorldTotals,
  getWorldTotalsCachePath,
} from './overlay_graph_world_totals_compiler.ts'
import type {
  OverlayGraphCacheBorderMode,
  OverlayGraphCacheStatus,
  OverlayGraphCacheStatusEntry,
  OverlayGraphCityCache,
  OverlayGraphCombinedPayload,
  OverlayGraphPolityCache,
  OverlayGraphWorldTotalsCache,
} from './overlay_graph_cache_types.ts'

export interface ServedOverlayGraphPayload {
  etag: string
  gzip_buf: Buffer
  raw_buf: Buffer
}

interface CachedJsonEntry<T> {
  data: T
  mtime_ms: number
}

let cities_ram_cache = new Map<string, CachedJsonEntry<OverlayGraphCityCache>>()
let combined_wire_cache = new Map<string, { etag: string; gzip_buf: Buffer; raw_buf: Buffer; sig: string }>()
let in_flight_compiles = new Map<string, Promise<void>>()
let polities_ram_cache = new Map<string, CachedJsonEntry<OverlayGraphPolityCache>>()
let world_totals_ram_cache = new Map<string, CachedJsonEntry<OverlayGraphWorldTotalsCache>>()


/**
 * Clears all in-memory Overlay Graph payload caches.
 *
 * @returns {void}
 */
export function clearOverlayGraphServerCache (): void {
  //Function body
  cities_ram_cache.clear()
  combined_wire_cache.clear()
  polities_ram_cache.clear()
  world_totals_ram_cache.clear()
}


/**
 * Returns the combined prebaked Overlay Graph payload (both raw JSON and gzipped Buffer + ETag),
 * compiling missing caches on-demand with single-flight deduplication.
 *
 * @param {OverlayGraphCacheBorderMode} arg0_border_mode
 * @param {string} [arg1_stadester_dataset]
 *
 * @returns {Promise<ServedOverlayGraphPayload>}
 */
export async function getOverlayGraphCombinedWireAsync (
  arg0_border_mode: OverlayGraphCacheBorderMode,
  arg1_stadester_dataset?: string
): Promise<ServedOverlayGraphPayload> {
  //Convert from parameters
  let border_mode: OverlayGraphCacheBorderMode = arg0_border_mode === 'dejure' ? 'dejure' : 'defacto'
  let settings = loadOverlayGraphPrebakeSettings()
  let stadester_dataset = (arg1_stadester_dataset || settings.defaultStadesterDataset || 'stadester_2.0').trim()

  //Declare local instance variables
  let cities_path = getCitiesCachePath(stadester_dataset)
  let polities_path = getPolityCachePath(border_mode)
  let wire_key = `${border_mode}|${stadester_dataset}`
  let world_totals_path = getWorldTotalsCachePath()

  //Function body
  if (!fs.existsSync(polities_path))
    await ensurePolitiesCompiledSingleFlight(border_mode)

  if (!fs.existsSync(cities_path))
    await ensureCitiesCompiledSingleFlight(stadester_dataset)

  if (!fs.existsSync(world_totals_path))
    await ensureWorldTotalsCompiledSingleFlight()

  let pol_stat = fs.statSync(polities_path)
  let cit_stat = fs.statSync(cities_path)
  let wt_stat = fs.existsSync(world_totals_path) ? fs.statSync(world_totals_path) : null
  let wt_sig = wt_stat ? `${Math.round(wt_stat.mtimeMs)}:${wt_stat.size}` : 'none'
  let sig = `${Math.round(pol_stat.mtimeMs)}:${pol_stat.size}|${Math.round(cit_stat.mtimeMs)}:${cit_stat.size}|${wt_sig}`

  let existing_wire = combined_wire_cache.get(wire_key)
  if (existing_wire && existing_wire.sig === sig) {
    //Return statement
    return {
      etag: existing_wire.etag,
      gzip_buf: existing_wire.gzip_buf,
      raw_buf: existing_wire.raw_buf,
    }
  }

  let polities = readCachedGzipJson(polities_path, polities_ram_cache)
  let cities = readCachedGzipJson(cities_path, cities_ram_cache)
  let world_totals = wt_stat ? readCachedGzipJson(world_totals_path, world_totals_ram_cache) : undefined

  let payload: OverlayGraphCombinedPayload = {
    border_mode,
    cities,
    polities,
    stadester_dataset,
    version: 1,
    world_totals,
  }

  let raw_buf = Buffer.from(JSON.stringify(payload), 'utf-8')
  let gzip_buf = zlib.gzipSync(raw_buf, { level: 6 })
  let etag = `"og-${border_mode}-${Math.round(pol_stat.mtimeMs)}-${Math.round(cit_stat.mtimeMs)}-${wt_stat ? Math.round(wt_stat.mtimeMs) : 0}"`

  if (combined_wire_cache.size >= 8) {
    let oldest = combined_wire_cache.keys().next().value
    if (oldest !== undefined)
      combined_wire_cache.delete(oldest)
  }
  combined_wire_cache.set(wire_key, { etag, gzip_buf, raw_buf, sig })

  //Return statement
  return { etag, gzip_buf, raw_buf }
}


/**
 * Returns on-disk status for all prebaked Overlay Graph cache files.
 *
 * @param {string} [arg0_stadester_dataset]
 *
 * @returns {OverlayGraphCacheStatus}
 */
export function getOverlayGraphCacheStatus (arg0_stadester_dataset?: string): OverlayGraphCacheStatus {
  //Convert from parameters
  let settings = loadOverlayGraphPrebakeSettings()
  let dataset = (arg0_stadester_dataset || settings.defaultStadesterDataset || 'stadester_2.0').trim()

  //Declare local instance variables
  let cities_map: Record<string, OverlayGraphCacheStatusEntry> = {}

  //Function body
  cities_map[dataset] = inspectCacheFile(getCitiesCachePath(dataset))

  //Return statement
  return {
    cities: cities_map,
    defacto: inspectCacheFile(getPolityCachePath('defacto')),
    dejure: inspectCacheFile(getPolityCachePath('dejure')),
  }
}


/**
 * Single-flight wrapper ensuring concurrent requests do not compile the same city cache twice.
 *
 * @param {string} arg0_dataset
 *
 * @returns {Promise<void>}
 */
function ensureCitiesCompiledSingleFlight (arg0_dataset: string): Promise<void> {
  //Convert from parameters
  let dataset = arg0_dataset

  //Declare local instance variables
  let key = `cities:${dataset}`
  let existing = in_flight_compiles.get(key)

  //Guard clauses
  if (existing)
    return existing

  //Function body
  let promise = Promise.resolve().then(() => {
    compileOverlayGraphCities(dataset)
  }).finally(() => {
    in_flight_compiles.delete(key)
  })
  in_flight_compiles.set(key, promise)

  //Return statement
  return promise
}


/**
 * Single-flight wrapper ensuring concurrent requests do not compile the same polity cache twice.
 *
 * @param {OverlayGraphCacheBorderMode} arg0_border_mode
 *
 * @returns {Promise<void>}
 */
function ensurePolitiesCompiledSingleFlight (arg0_border_mode: OverlayGraphCacheBorderMode): Promise<void> {
  //Convert from parameters
  let border_mode = arg0_border_mode

  //Declare local instance variables
  let key = `polities:${border_mode}`
  let existing = in_flight_compiles.get(key)

  //Guard clauses
  if (existing)
    return existing

  //Function body
  let promise = Promise.resolve().then(() => {
    compileOverlayGraphPolities([border_mode])
  }).finally(() => {
    in_flight_compiles.delete(key)
  })
  in_flight_compiles.set(key, promise)

  //Return statement
  return promise
}


/**
 * Single-flight wrapper ensuring concurrent requests do not compile world totals twice.
 *
 * @returns {Promise<void>}
 */
function ensureWorldTotalsCompiledSingleFlight (): Promise<void> {
  //Declare local instance variables
  let key = 'world_totals'
  let existing = in_flight_compiles.get(key)

  //Guard clauses
  if (existing)
    return existing

  //Function body
  let promise = Promise.resolve().then(() => {
    compileOverlayGraphWorldTotals()
  }).finally(() => {
    in_flight_compiles.delete(key)
  })
  in_flight_compiles.set(key, promise)

  //Return statement
  return promise
}


/**
 * Stats a cache file on disk and returns a summary status entry.
 *
 * @param {string} arg0_file_path
 *
 * @returns {OverlayGraphCacheStatusEntry}
 */
function inspectCacheFile (arg0_file_path: string): OverlayGraphCacheStatusEntry {
  //Convert from parameters
  let file_path = arg0_file_path

  //Guard clauses
  if (!fs.existsSync(file_path)) {
    return {
      bytes: 0,
      exists: false,
      file_path,
      mtime_iso: null,
    }
  }

  //Function body
  let st = fs.statSync(file_path)

  //Return statement
  return {
    bytes: st.size,
    exists: true,
    file_path,
    mtime_iso: new Date(st.mtimeMs).toISOString(),
  }
}


/**
 * Reads and parses a gzipped JSON cache file using an mtime-validated RAM cache.
 *
 * @param {string} arg0_file_path
 * @param {Map<string, CachedJsonEntry<T>>} arg1_cache
 *
 * @returns {T}
 */
function readCachedGzipJson<T> (
  arg0_file_path: string,
  arg1_cache: Map<string, CachedJsonEntry<T>>
): T {
  //Convert from parameters
  let cache = arg1_cache
  let file_path = arg0_file_path

  //Declare local instance variables
  let st = fs.statSync(file_path)
  let cached = cache.get(file_path)

  //Guard clauses
  if (cached && cached.mtime_ms === st.mtimeMs)
    return cached.data

  //Function body
  let gz_buf = fs.readFileSync(file_path)
  let raw_str = zlib.gunzipSync(gz_buf).toString('utf-8')
  let parsed = JSON.parse(raw_str) as T
  cache.set(file_path, { data: parsed, mtime_ms: st.mtimeMs })

  //Return statement
  return parsed
}
