/**
 * Client-side registry of live server-reported binary cache version tokens for Stadestér and Overlay Graph.
 *
 * Appending `&v=<token>` to binary/JSON API URLs guarantees that intermediate CDNs (e.g. Cloudflare Edge)
 * and browser HTTP caches treat any recompiled `hot_index.bin` or `overlay_graph_*.json.gz` as a fresh URL.
 *
 * @module core/framework/stadester/stadester_cache_version
 */

export interface ServerDataVersionsPayload {
  overlay_graph?: Record<string, string>
  sig?: string
  stadester?: Record<string, string>
  statistical_regions?: string
}

export interface ServerDataVersionsChangeReport {
  changed: boolean
  overlay_graph_changed: boolean
  stadester_changed: boolean
  statistical_regions_changed: boolean
}

let hydrated_from_window = false
let overlay_graph_versions: Record<string, string> = {}
let stadester_versions: Record<string, string> = {}
let statistical_regions_version = ''


/**
 * Normalises a Stadestér dataset identifier by stripping any trailing `.json` suffix.
 *
 * @param {string} arg0_dataset
 *
 * @returns {string}
 */
function normaliseDatasetStem (arg0_dataset: string): string {
  //Convert from parameters
  let raw = String(arg0_dataset || '').trim()

  //Return statement
  return raw.endsWith('.json') ? raw.slice(0, -5) : raw
}


/**
 * Lazily hydrates version tokens from `window.__DATAVIEW_DATA_VERSIONS__` injected synchronously at HTML boot.
 *
 * @returns {void}
 */
function ensureWindowHydrated (): void {
  //Guard clauses
  if (hydrated_from_window || typeof window === 'undefined')
    return

  //Function body
  hydrated_from_window = true
  let boot_versions = (window as any).__DATAVIEW_DATA_VERSIONS__ as ServerDataVersionsPayload | undefined
  if (boot_versions && typeof boot_versions === 'object')
    applyServerDataVersions(boot_versions)
}


/**
 * Updates stored Stadestér, Graph Overlay, and Statistical Regions version tokens from server
 * boot globals or `/api/layers` and returns granular change flags for each subsystem.
 *
 * @param {ServerDataVersionsPayload | null | undefined} arg0_payload
 *
 * @returns {ServerDataVersionsChangeReport}
 */
export function applyServerDataVersionsDetailed (
  arg0_payload: ServerDataVersionsPayload | null | undefined
): ServerDataVersionsChangeReport {
  //Convert from parameters
  let payload = arg0_payload

  //Guard clauses
  if (!payload || typeof payload !== 'object') {
    return {
      changed: false,
      overlay_graph_changed: false,
      stadester_changed: false,
      statistical_regions_changed: false,
    }
  }

  //Declare local instance variables
  let overlay_graph_changed = false
  let stadester_changed = false
  let statistical_regions_changed = false

  //Function body
  if (payload.stadester && typeof payload.stadester === 'object') {
    let all_keys = Object.keys(payload.stadester)
    for (let i = 0; i < all_keys.length; i++) {
      let k = normaliseDatasetStem(all_keys[i])
      let next_val = String(payload.stadester[all_keys[i]] || '').trim()
      if (!k || !next_val)
        continue
      let prev_val = stadester_versions[k]
      if (prev_val && prev_val !== next_val)
        stadester_changed = true
      stadester_versions[k] = next_val
    }
  }

  if (payload.overlay_graph && typeof payload.overlay_graph === 'object') {
    let all_keys = Object.keys(payload.overlay_graph)
    for (let i = 0; i < all_keys.length; i++) {
      let k = String(all_keys[i] || '').trim()
      let next_val = String(payload.overlay_graph[all_keys[i]] || '').trim()
      if (!k || !next_val)
        continue
      let prev_val = overlay_graph_versions[k]
      if (prev_val && prev_val !== next_val)
        overlay_graph_changed = true
      overlay_graph_versions[k] = next_val
    }
  }

  if (typeof payload.statistical_regions === 'string') {
    let next_sr = payload.statistical_regions.trim()
    if (next_sr) {
      if (statistical_regions_version && statistical_regions_version !== next_sr)
        statistical_regions_changed = true
      statistical_regions_version = next_sr
    }
  }

  if (typeof window !== 'undefined') {
    ;(window as any).__DATAVIEW_DATA_VERSIONS__ = {
      overlay_graph: { ...overlay_graph_versions },
      sig: payload.sig || '',
      stadester: { ...stadester_versions },
      statistical_regions: statistical_regions_version,
    }
  }

  //Return statement
  return {
    changed: stadester_changed || overlay_graph_changed || statistical_regions_changed,
    overlay_graph_changed,
    stadester_changed,
    statistical_regions_changed,
  }
}


/**
 * Updates stored Stadestér and Overlay Graph version tokens from server boot globals or `/api/layers`.
 * Returns `true` if any previously known token changed (signalling a live server cache rebuild).
 *
 * @param {ServerDataVersionsPayload | null | undefined} arg0_payload
 *
 * @returns {boolean}
 */
export function applyServerDataVersions (
  arg0_payload: ServerDataVersionsPayload | null | undefined
): boolean {
  //Return statement
  return applyServerDataVersionsDetailed(arg0_payload).changed
}


/**
 * Returns the active cache-busting version token for a Stadestér dataset, or `''` if unknown.
 *
 * @param {string} arg0_dataset
 *
 * @returns {string}
 */
export function getStadesterCacheVersion (arg0_dataset: string): string {
  //Convert from parameters
  let stem = normaliseDatasetStem(arg0_dataset)

  //Function body
  ensureWindowHydrated()

  //Return statement
  return stem ? (stadester_versions[stem] || '') : ''
}


/**
 * Returns the active cache-busting version token for an Overlay Graph `(border_mode, stadester_dataset, region_preset)` tuple.
 *
 * @param {string} arg0_border_mode
 * @param {string} arg1_stadester_dataset
 * @param {string} [arg2_region_preset='world']
 *
 * @returns {string}
 */
export function getOverlayGraphCacheVersion (
  arg0_border_mode: string,
  arg1_stadester_dataset: string,
  arg2_region_preset: string = 'world'
): string {
  //Convert from parameters
  let border_mode = String(arg0_border_mode || 'defacto').toLowerCase() === 'dejure' ? 'dejure' : 'defacto'
  let region_preset = String(arg2_region_preset || 'world').trim().toLowerCase() || 'world'
  let stem = normaliseDatasetStem(arg1_stadester_dataset || 'stadester_2.0')

  //Function body
  ensureWindowHydrated()

  let regional_key = `${region_preset}|${border_mode}|${stem}`
  if (overlay_graph_versions[regional_key])
    return overlay_graph_versions[regional_key]

  //Return statement
  return region_preset === 'world'
    ? (overlay_graph_versions[`${border_mode}|${stem}`] || stadester_versions[stem] || '')
    : (stadester_versions[stem] || '')
}


/**
 * Returns the active cache-busting version token for an extended Graph Overlay cache (`events`, `pyramids`, `sectors`).
 *
 * @param {'events' | 'pyramids' | 'sectors'} arg0_kind
 * @param {string} [arg1_border_mode='defacto']
 * @param {string} [arg2_region_preset='world']
 *
 * @returns {string}
 */
export function getOverlayGraphExtraCacheVersion (
  arg0_kind: 'events' | 'pyramids' | 'sectors',
  arg1_border_mode: string = 'defacto',
  arg2_region_preset: string = 'world'
): string {
  //Convert from parameters
  let border_mode = String(arg1_border_mode || 'defacto').toLowerCase() === 'dejure' ? 'dejure' : 'defacto'
  let kind = arg0_kind
  let region_preset = String(arg2_region_preset || 'world').trim().toLowerCase() || 'world'

  //Function body
  ensureWindowHydrated()

  if (kind === 'events')
    return overlay_graph_versions[`events|${region_preset}`] || ''

  //Return statement
  return overlay_graph_versions[`${kind}|${region_preset}|${border_mode}`] || ''
}


/**
 * Returns the live server version token for Graph Overlay Statistical Regions geometry.
 *
 * @returns {string}
 */
export function getStatisticalRegionsCacheVersion (): string {
  //Function body
  ensureWindowHydrated()

  //Return statement
  return statistical_regions_version
}
