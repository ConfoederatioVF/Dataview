/**
 * Server-side prebaked cache loader, RAM LRU, ETag generator, and single-flight on-demand
 * fallback service for the Overlay Graph API.
 *
 * @module core/server/overlay_graph_service
 */

import fs from 'fs'
import zlib from 'zlib'
import {
  OVERLAY_GRAPH_REGION_PRESET_IDS,
  normaliseOverlayGraphRegionPreset,
  type OverlayGraphRegionPresetId,
} from '../framework/geopng/types.ts'
import {
  compileOverlayGraphCities,
  compileOverlayGraphPolities,
  getCitiesCachePath,
  getPolityCachePath,
  loadOverlayGraphPrebakeSettings,
} from './overlay_graph_compiler.ts'
import {
  getEventsPlaintextSignature,
  inspectEventsPlaintextStatus,
  loadOverlayGraphEventsFromPlaintext,
} from './overlay_graph_events_plaintext.ts'
import {
  compileOverlayGraphPyramidsAsync,
  getPyramidsCachePath,
} from './overlay_graph_pyramids_compiler.ts'
import {
  compileRegionalOverlayCities,
  compileRegionalOverlayPyramidsAsync,
  compileRegionalOverlaySectorsAsync,
  compileRegionalPolitiesAndTotals,
} from './overlay_graph_regional_compiler.ts'
import {
  compileOverlayGraphSectorsAsync,
  getSectorsCachePath,
} from './overlay_graph_sectors_compiler.ts'
import {
  compileOverlayGraphWorldTotals,
  getWorldTotalsCachePath,
} from './overlay_graph_world_totals_compiler.ts'
import {
  ensureOverlayGraphFreshness,
  getOverlayGraphRefreshStatus,
  registerOverlayGraphRuntimeReloader,
} from './overlay_graph_refresh.ts'
import { clearRegionalMaskCaches } from './overlay_graph_region_mask.ts'
import { clearStatisticalRegionsServerCache } from './overlay_graph_statistical_regions.ts'
import { registerBinaryStoreSwapListener } from './stadester_compiler.ts'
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
let extra_wire_cache = new Map<string, { etag: string; gzip_buf: Buffer; raw_buf: Buffer; sig: string }>()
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
  clearRegionalMaskCaches()
  clearStatisticalRegionsServerCache()
  cities_ram_cache.clear()
  combined_wire_cache.clear()
  extra_wire_cache.clear()
  polities_ram_cache.clear()
  world_totals_ram_cache.clear()
}

registerOverlayGraphRuntimeReloader(() => {
  clearOverlayGraphServerCache()
})

//When Stadestér swaps its binary store, keep serving existing Graph Overlay caches while
//recompiling fresh city caches in the background, swapping only once ready.
registerBinaryStoreSwapListener(() => {
  ensureOverlayGraphFreshness('stadester-binary-swap', { force: true })
})


/**
 * Returns the combined prebaked Overlay Graph payload (both raw JSON and gzipped Buffer + ETag),
 * compiling missing caches on-demand with single-flight deduplication.
 *
 * @param {OverlayGraphCacheBorderMode} arg0_border_mode
 * @param {string} [arg1_stadester_dataset]
 * @param {string | null} [arg2_region_preset='world']
 *
 * @returns {Promise<ServedOverlayGraphPayload>}
 */
export async function getOverlayGraphCombinedWireAsync (
  arg0_border_mode: OverlayGraphCacheBorderMode,
  arg1_stadester_dataset?: string,
  arg2_region_preset?: string | null
): Promise<ServedOverlayGraphPayload> {
  //Convert from parameters
  let border_mode: OverlayGraphCacheBorderMode = arg0_border_mode === 'dejure' ? 'dejure' : 'defacto'
  let region_preset: OverlayGraphRegionPresetId = normaliseOverlayGraphRegionPreset(arg2_region_preset)
  let settings = loadOverlayGraphPrebakeSettings()
  let stadester_dataset = (arg1_stadester_dataset || settings.defaultStadesterDataset || 'stadester_2.0').trim()

  //Declare local instance variables
  let cities_path = getCitiesCachePath(stadester_dataset, region_preset)
  let polities_path = getPolityCachePath(border_mode, region_preset)
  let wire_key = `${region_preset}|${border_mode}|${stadester_dataset}`
  let world_totals_path = getWorldTotalsCachePath(region_preset)

  //Function body
  if (!fs.existsSync(polities_path))
    await ensurePolitiesCompiledSingleFlight(border_mode, region_preset)

  if (!fs.existsSync(cities_path))
    await ensureCitiesCompiledSingleFlight(stadester_dataset, region_preset)

  if (!fs.existsSync(world_totals_path)) {
    await ensureWorldTotalsCompiledSingleFlight(region_preset)
  } else {
    let current_wt = readCachedGzipJson(world_totals_path, world_totals_ram_cache)
    if (!Array.isArray(current_wt?.continents) || current_wt.continents.length === 0) {
      world_totals_ram_cache.delete(world_totals_path)
      await ensureWorldTotalsCompiledSingleFlight(region_preset)
    }
  }

  //Non-blocking upstream freshness check: keeps serving existing caches immediately while
  //recompiling stale caches in the background if upstream data has refreshed.
  ensureOverlayGraphFreshness('api-data-request')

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
    ...(region_preset !== 'world' ? { region_preset } : {}),
    stadester_dataset,
    version: 1,
    world_totals,
  }

  let raw_buf = Buffer.from(JSON.stringify(payload), 'utf-8')
  let gzip_buf = zlib.gzipSync(raw_buf, { level: 6 })
  let etag = `"og-${region_preset}-${border_mode}-${Math.round(pol_stat.mtimeMs)}-${Math.round(cit_stat.mtimeMs)}-${wt_stat ? Math.round(wt_stat.mtimeMs) : 0}"`

  if (combined_wire_cache.size >= 24) {
    let oldest = combined_wire_cache.keys().next().value
    if (oldest !== undefined)
      combined_wire_cache.delete(oldest)
  }
  combined_wire_cache.set(wire_key, { etag, gzip_buf, raw_buf, sig })

  //Return statement
  return { etag, gzip_buf, raw_buf }
}


/**
 * Returns compact URL-safe cache version tokens (`<pol_mtime>_<cit_mtime>_<wt_mtime>`) for all
 * active Overlay Graph `(region_preset|border_mode|dataset)` pairs so clients can cache-bust CDN/proxy URLs automatically.
 *
 * @param {string[]} [arg0_stadester_datasets]
 *
 * @returns {Record<string, string>}
 */
export function getOverlayGraphVersionTokens (arg0_stadester_datasets?: string[]): Record<string, string> {
  //Convert from parameters
  let datasets = (arg0_stadester_datasets && arg0_stadester_datasets.length > 0)
    ? arg0_stadester_datasets
    : ['stadester_2.0', 'stadester_1.1', 'stadester_1.0']

  //Declare local instance variables
  let border_modes: OverlayGraphCacheBorderMode[] = ['defacto', 'dejure']
  let result: Record<string, string> = {}
  let statToken = (arg0_fp: string): string => {
    try {
      if (!fs.existsSync(arg0_fp))
        return '0'
      let st = fs.statSync(arg0_fp)
      return `${st.size}_${Math.round(st.mtimeMs)}`
    } catch {
      return '0'
    }
  }

  //Function body
  for (let r = 0; r < OVERLAY_GRAPH_REGION_PRESET_IDS.length; r++) {
    let region_preset = OVERLAY_GRAPH_REGION_PRESET_IDS[r]
    let wt_token = statToken(getWorldTotalsCachePath(region_preset))
    let ev_sig = getEventsPlaintextSignature(region_preset)
    let ev_tok = `${ev_sig.total_bytes}_${ev_sig.latest_mtime_ms}`
    result[`events|${region_preset}`] = ev_tok
    for (let i = 0; i < border_modes.length; i++) {
      let bm = border_modes[i]
      let pol_token = statToken(getPolityCachePath(bm, region_preset))
      let pyr_token = statToken(getPyramidsCachePath(bm, region_preset))
      let sec_token = statToken(getSectorsCachePath(bm, region_preset))
      result[`pyramids|${region_preset}|${bm}`] = pyr_token
      result[`sectors|${region_preset}|${bm}`] = sec_token
      for (let x = 0; x < datasets.length; x++) {
        let raw_ds = String(datasets[x] || '').trim()
        let stem = raw_ds.endsWith('.json') ? raw_ds.slice(0, -5) : raw_ds
        if (!stem)
          continue
        let cit_token = statToken(getCitiesCachePath(stem, region_preset))
        let tok = `${pol_token}-${cit_token}-${wt_token}`
        if (region_preset === 'world')
          result[`${bm}|${stem}`] = tok
        result[`${region_preset}|${bm}|${stem}`] = tok
      }
    }
  }

  //Return statement
  return result
}


/**
 * Returns on-disk status for all prebaked Overlay Graph cache files for a given regional preset.
 *
 * @param {string} [arg0_stadester_dataset]
 * @param {string | null} [arg1_region_preset='world']
 *
 * @returns {OverlayGraphCacheStatus}
 */
export function getOverlayGraphCacheStatus (
  arg0_stadester_dataset?: string,
  arg1_region_preset?: string | null
): OverlayGraphCacheStatus {
  //Convert from parameters
  let region_preset: OverlayGraphRegionPresetId = normaliseOverlayGraphRegionPreset(arg1_region_preset)
  let settings = loadOverlayGraphPrebakeSettings()
  let dataset = (arg0_stadester_dataset || settings.defaultStadesterDataset || 'stadester_2.0').trim()

  //Declare local instance variables
  let cities_map: Record<string, OverlayGraphCacheStatusEntry> = {}

  //Function body
  cities_map[dataset] = inspectCacheFile(getCitiesCachePath(dataset, region_preset))

  let refresh_status = getOverlayGraphRefreshStatus()

  //Return statement
  return {
    cities: cities_map,
    defacto: inspectCacheFile(getPolityCachePath('defacto', region_preset)),
    dejure: inspectCacheFile(getPolityCachePath('dejure', region_preset)),
    events: inspectEventsPlaintextStatus(region_preset),
    pyramids_defacto: inspectCacheFile(getPyramidsCachePath('defacto', region_preset)),
    pyramids_dejure: inspectCacheFile(getPyramidsCachePath('dejure', region_preset)),
    refresh: {
      active_step: refresh_status.active_step,
      checked_at: refresh_status.checked_at,
      compiling: refresh_status.compiling,
      is_fresh: refresh_status.is_fresh,
      last_completed_at: refresh_status.last_completed_at,
      last_error: refresh_status.last_error,
      missing_count: refresh_status.missing_targets.length,
      stale_count: refresh_status.stale_targets.length,
    },
    sectors_defacto: inspectCacheFile(getSectorsCachePath('defacto', region_preset)),
    sectors_dejure: inspectCacheFile(getSectorsCachePath('dejure', region_preset)),
  }
}


/**
 * Serves a standalone gzipped JSON cache file (`pyramids`, `sectors`, or `events`)
 * with mtime-validated wire caching and single-flight on-demand compilation.
 *
 * @param {'events' | 'pyramids' | 'sectors'} arg0_kind
 * @param {OverlayGraphCacheBorderMode} [arg1_border_mode='defacto']
 * @param {string | null} [arg2_region_preset='world']
 *
 * @returns {Promise<ServedOverlayGraphPayload>}
 */
export async function getOverlayGraphExtraWireAsync (
  arg0_kind: 'events' | 'pyramids' | 'sectors',
  arg1_border_mode?: OverlayGraphCacheBorderMode,
  arg2_region_preset?: string | null
): Promise<ServedOverlayGraphPayload> {
  //Convert from parameters
  let border_mode: OverlayGraphCacheBorderMode = arg1_border_mode === 'dejure' ? 'dejure' : 'defacto'
  let kind = arg0_kind
  let region_preset: OverlayGraphRegionPresetId = normaliseOverlayGraphRegionPreset(arg2_region_preset)

  //Declare local instance variables
  let file_path = kind === 'pyramids'
    ? getPyramidsCachePath(border_mode, region_preset)
    : getSectorsCachePath(border_mode, region_preset)
  let wire_key = kind === 'events' ? `events|${region_preset}` : `${kind}|${region_preset}|${border_mode}`

  //Function body
  if (kind === 'events') {
    let pt_sig = getEventsPlaintextSignature(region_preset)
    let existing_events = extra_wire_cache.get(wire_key)
    if (existing_events && existing_events.sig === pt_sig.sig) {
      return {
        etag: existing_events.etag,
        gzip_buf: existing_events.gzip_buf,
        raw_buf: existing_events.raw_buf,
      }
    }

    let events_payload = loadOverlayGraphEventsFromPlaintext(region_preset)
    let raw_buf = Buffer.from(JSON.stringify(events_payload), 'utf-8')
    let gzip_buf = zlib.gzipSync(raw_buf, { level: 6 })
    let etag = `"og-events-${region_preset}-${pt_sig.latest_mtime_ms}-${pt_sig.total_bytes}"`

    if (extra_wire_cache.size >= 48) {
      let oldest = extra_wire_cache.keys().next().value
      if (oldest !== undefined)
        extra_wire_cache.delete(oldest)
    }
    extra_wire_cache.set(wire_key, { etag, gzip_buf, raw_buf, sig: pt_sig.sig })

    //Return statement
    return { etag, gzip_buf, raw_buf }
  }

  if (!fs.existsSync(file_path)) {
    let compile_key = `extra:${wire_key}`
    let existing_job = in_flight_compiles.get(compile_key)
    if (existing_job) {
      await existing_job
    } else {
      let job = (async () => {
        if (region_preset === 'world') {
          if (kind === 'pyramids')
            await compileOverlayGraphPyramidsAsync([border_mode])
          else
            await compileOverlayGraphSectorsAsync([border_mode])
        } else {
          if (kind === 'pyramids')
            await compileRegionalOverlayPyramidsAsync([region_preset], [border_mode])
          else
            await compileRegionalOverlaySectorsAsync([region_preset], [border_mode])
        }
      })().finally(() => {
        in_flight_compiles.delete(compile_key)
      })
      in_flight_compiles.set(compile_key, job)
      await job
    }
  } else {
    //Non-blocking freshness check: keep serving old extra cache while recompiling in background
    ensureOverlayGraphFreshness(`api-${kind}-request`)
  }

  let st = fs.statSync(file_path)
  let sig = `${Math.round(st.mtimeMs)}:${st.size}`
  let existing = extra_wire_cache.get(wire_key)
  if (existing && existing.sig === sig) {
    return {
      etag: existing.etag,
      gzip_buf: existing.gzip_buf,
      raw_buf: existing.raw_buf,
    }
  }

  let gzip_buf = fs.readFileSync(file_path)
  let raw_buf = zlib.gunzipSync(gzip_buf)
  let etag = `"og-${kind}-${region_preset}-${border_mode}-${Math.round(st.mtimeMs)}"`

  if (extra_wire_cache.size >= 48) {
    let oldest = extra_wire_cache.keys().next().value
    if (oldest !== undefined)
      extra_wire_cache.delete(oldest)
  }
  extra_wire_cache.set(wire_key, { etag, gzip_buf, raw_buf, sig })

  //Return statement
  return { etag, gzip_buf, raw_buf }
}


/**
 * Single-flight wrapper ensuring concurrent requests do not compile the same city cache twice.
 *
 * @param {string} arg0_dataset
 * @param {OverlayGraphRegionPresetId} arg1_region_preset
 *
 * @returns {Promise<void>}
 */
function ensureCitiesCompiledSingleFlight (
  arg0_dataset: string,
  arg1_region_preset: OverlayGraphRegionPresetId
): Promise<void> {
  //Convert from parameters
  let dataset = arg0_dataset
  let region_preset = arg1_region_preset

  //Declare local instance variables
  let key = `cities:${region_preset}:${dataset}`
  let existing = in_flight_compiles.get(key)

  //Guard clauses
  if (existing)
    return existing

  //Function body
  let promise = Promise.resolve().then(() => {
    if (region_preset === 'world')
      compileOverlayGraphCities(dataset)
    else
      compileRegionalOverlayCities([region_preset], dataset)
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
 * @param {OverlayGraphRegionPresetId} arg1_region_preset
 *
 * @returns {Promise<void>}
 */
function ensurePolitiesCompiledSingleFlight (
  arg0_border_mode: OverlayGraphCacheBorderMode,
  arg1_region_preset: OverlayGraphRegionPresetId
): Promise<void> {
  //Convert from parameters
  let border_mode = arg0_border_mode
  let region_preset = arg1_region_preset

  //Declare local instance variables
  let key = `polities:${region_preset}:${border_mode}`
  let existing = in_flight_compiles.get(key)

  //Guard clauses
  if (existing)
    return existing

  //Function body
  let promise = Promise.resolve().then(() => {
    if (region_preset === 'world')
      compileOverlayGraphPolities([border_mode])
    else
      compileRegionalPolitiesAndTotals([region_preset], [border_mode], undefined, {
        compile_polities: true,
        compile_totals: true,
      })
  }).finally(() => {
    in_flight_compiles.delete(key)
  })
  in_flight_compiles.set(key, promise)

  //Return statement
  return promise
}


/**
 * Single-flight wrapper ensuring concurrent requests do not compile world/regional totals twice.
 *
 * @param {OverlayGraphRegionPresetId} arg0_region_preset
 *
 * @returns {Promise<void>}
 */
function ensureWorldTotalsCompiledSingleFlight (
  arg0_region_preset: OverlayGraphRegionPresetId
): Promise<void> {
  //Convert from parameters
  let region_preset = arg0_region_preset

  //Declare local instance variables
  let key = `world_totals:${region_preset}`
  let existing = in_flight_compiles.get(key)

  //Guard clauses
  if (existing)
    return existing

  //Function body
  let promise = Promise.resolve().then(() => {
    if (region_preset === 'world')
      compileOverlayGraphWorldTotals()
    else
      compileRegionalPolitiesAndTotals([region_preset], [], undefined, {
        compile_polities: false,
        compile_totals: true,
      })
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
  if (cache.size >= 24) {
    let oldest = cache.keys().next().value
    if (oldest !== undefined)
      cache.delete(oldest)
  }
  cache.set(file_path, { data: parsed, mtime_ms: st.mtimeMs })

  //Return statement
  return parsed
}
