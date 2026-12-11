import {
  getBBoxLonSpan,
  isGeoBBoxContained,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'

export interface WorkerViewportCacheEntry {
  bbox: [number, number, number, number] | null
  dataset: string
  exact_area: number
  exhausted: boolean
  meta_key: string
  min_pop: number
  requested_max: number
  slice: StadesterColumnarSlice
  viewport_max_cities: number
  year: number
}

export let DEFAULT_MAX_VIEWPORT_CACHE_ENTRIES = 128
export let DEFAULT_MAX_VIEWPORT_CACHE_ROWS = 1200000


/**
 * Appends `chunk` onto `acc`, returning a combined buffer.
 *
 * @param {Uint8Array} arg0_acc
 * @param {Uint8Array} arg1_chunk
 *
 * @returns {Uint8Array}
 */
export function appendStreamBytes (arg0_acc: Uint8Array, arg1_chunk: Uint8Array): Uint8Array {
  //Convert from parameters
  let acc = arg0_acc
  let chunk = arg1_chunk

  //Guard clauses
  if (acc.byteLength === 0)
    return chunk

  //Declare local instance variables
  let combined = new Uint8Array(acc.byteLength + chunk.byteLength)

  //Function body
  combined.set(acc, 0)
  combined.set(chunk, acc.byteLength)

  //Return statement
  return combined
}


/**
 * Checks whether a cached columnar viewport entry covers the requested meta key, bbox, and budget.
 * Never returns a non-exhausted capped entry when an uncapped (`0` / All) request is made,
 * and never serves a zoomed tile for a world request or a partial world slice for a zoomed bbox.
 *
 * @param {Map<string, WorkerViewportCacheEntry>} arg0_cache
 * @param {string} arg1_meta_key
 * @param {[number, number, number, number] | undefined} arg2_bbox
 * @param {number} arg3_requested_max
 * @param {number} arg4_viewport_max
 *
 * @returns {WorkerViewportCacheEntry | null}
 */
export function findMatchingViewportCacheEntry (
  arg0_cache: Map<string, WorkerViewportCacheEntry>,
  arg1_meta_key: string,
  arg2_bbox: [number, number, number, number] | undefined,
  arg3_requested_max: number,
  arg4_viewport_max: number
): WorkerViewportCacheEntry | null {
  //Convert from parameters
  let cache = arg0_cache
  let meta_key = arg1_meta_key
  let req_bbox = arg2_bbox
  let requested_max = arg3_requested_max
  let viewport_max = arg4_viewport_max

  //Declare local instance variables
  let best_entry: WorkerViewportCacheEntry | null = null
  let req_area = req_bbox ? (req_bbox[3] - req_bbox[1])*getBBoxLonSpan(req_bbox[0], req_bbox[2]) : (360*180)
  let req_is_all = (requested_max === 0)
  let needed_cap = req_is_all
    ? 0
    : ((viewport_max > 0) ? Math.min(requested_max, viewport_max) : requested_max)

  //Function body
  for (let [, entry] of cache) {
    if (entry.meta_key !== meta_key)
      continue
    if (!entry.exhausted && entry.requested_max !== 0 && (req_is_all || entry.requested_max < needed_cap))
      continue
    if (entry.bbox && !req_bbox)
      continue
    if (!entry.bbox && req_bbox && !entry.exhausted && entry.requested_max > 0)
      continue
    if (entry.bbox && req_bbox) {
      if (!isGeoBBoxContained(req_bbox, entry.bbox))
        continue
      let area_ratio = req_area > 0 ? (entry.exact_area/req_area) : 1
      if (area_ratio > 2.25 && !entry.exhausted && entry.requested_max > 0)
        continue
    }
    best_entry = entry
  }

  //Return statement
  return best_entry
}


/**
 * Resolves the effective viewport max-settlement limit while explicitly preserving `0` ("All").
 *
 * @param {number} [arg0_viewport_max]
 * @param {number} [arg1_max_cities]
 *
 * @returns {number}
 */
export function resolveViewportMaxCities (arg0_viewport_max?: number, arg1_max_cities?: number): number {
  //Convert from parameters
  let max_cities = arg1_max_cities
  let viewport_max = arg0_viewport_max

  //Guard clauses
  if (viewport_max !== undefined && Number.isFinite(viewport_max))
    return viewport_max
  if (max_cities !== undefined && Number.isFinite(max_cities))
    return max_cities

  //Return statement
  return 4000
}


/**
 * Stores a columnar viewport result into the worker LRU cache with both entry-count and row-budget eviction
 * so full "All" (`0`) slices cannot exhaust worker memory.
 *
 * @param {Map<string, WorkerViewportCacheEntry>} arg0_cache
 * @param {string} arg1_cache_key
 * @param {WorkerViewportCacheEntry} arg2_entry
 * @param {number} [arg3_max_entries=DEFAULT_MAX_VIEWPORT_CACHE_ENTRIES]
 * @param {number} [arg4_max_rows=DEFAULT_MAX_VIEWPORT_CACHE_ROWS]
 *
 * @returns {void}
 */
export function saveViewportCacheEntry (
  arg0_cache: Map<string, WorkerViewportCacheEntry>,
  arg1_cache_key: string,
  arg2_entry: WorkerViewportCacheEntry,
  arg3_max_entries: number = DEFAULT_MAX_VIEWPORT_CACHE_ENTRIES,
  arg4_max_rows: number = DEFAULT_MAX_VIEWPORT_CACHE_ROWS
): void {
  //Convert from parameters
  let cache = arg0_cache
  let cache_key = arg1_cache_key
  let entry = arg2_entry
  let max_entries = arg3_max_entries
  let max_rows = arg4_max_rows

  //Declare local instance variables
  let total_rows = entry.slice.count

  //Function body
  if (cache.has(cache_key))
    cache.delete(cache_key)

  for (let [, existing] of cache)
    total_rows += existing.slice.count

  for (; cache.size >= max_entries || (total_rows > max_rows && cache.size > 0);) {
    let oldest_key = cache.keys().next().value
    if (!oldest_key)
      break
    let oldest_entry = cache.get(oldest_key)
    if (oldest_entry)
      total_rows -= oldest_entry.slice.count
    cache.delete(oldest_key)
  }

  cache.set(cache_key, entry)
}
