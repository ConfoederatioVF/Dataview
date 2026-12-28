import { snapYearToAlignedWindow } from '@framework/stadester/stadester_timeline_registry.ts'
import type { HistoricalBorderFeature, HistoricalBordersResponse } from '@server/AtlasBordersService'
import type { SubadminBinarySlice } from '@framework/atlas/dvsb_format.ts'
import { isBinaryBorderDatasetId, isSubadminBorderDatasetId } from '@framework/geopng/types.ts'
import { parseCssColourToRgbaBytes } from '@framework/utils/colour_utils.ts'
import { UfDate } from '@framework/utils/uf_date.ts'
import { isBorderBboxCovering, resolveBorderTimestamp } from './historical_borders_frame_gate.ts'

/**
 * Parses a hex or RGBA colour string into a 4-tuple RGBA array for worker vertex colouring.
 *
 * @param {string} [arg0_colour='#d4af37']
 *
 * @returns {[number, number, number, number]}
 */
export function parseStrokeHexRgba (arg0_colour?: string): [number, number, number, number] {
  //Convert from parameters
  let colour = arg0_colour || '#d4af37'

  //Return statement
  return parseCssColourToRgbaBytes(colour, 255, [212, 175, 55, 255])
}

/**
 * Wraps a decoded `SubadminBinarySlice` in a standard `HistoricalBordersCollection` shell.
 *
 * @param {SubadminBinarySlice} arg0_slice
 * @param {string} arg1_cache_key
 *
 * @returns {HistoricalBordersCollection}
 */
export function wrapBinarySliceAsBordersCollection (
  arg0_slice: SubadminBinarySlice,
  arg1_cache_key: string
): HistoricalBordersCollection {
  let formatted_date = UfDate.formatDate({ day: arg0_slice.day, month: arg0_slice.month, year: arg0_slice.year })
  let coll = {
    binary: arg0_slice,
    count: arg0_slice.feature_count,
    date: formatted_date,
    features: [] as HistoricalBorderFeature[],
    source: 'naissance' as const,
    tag: arg1_cache_key,
    type: 'FeatureCollection' as const,
    year: arg0_slice.year,
  }
  return {
    binary: arg0_slice,
    collection: coll,
    count: arg0_slice.feature_count,
    date: formatted_date,
    domain: arg0_slice.domain,
    features: [],
    source: 'naissance',
    timestamp: arg0_slice.timestamp,
    year: arg0_slice.year,
  }
}

export type HistoricalBordersCollection = HistoricalBordersResponse & {
  binary?: SubadminBinarySlice
  collection?: {
    binary?: SubadminBinarySlice
    count?: number
    date?: string
    features: HistoricalBorderFeature[]
    source?: 'naissance' | null
    tag?: string
    type: 'FeatureCollection'
    year?: number
    [key: string]: any
  }
}

export interface SubadminLoadedState {
  dataset: string
  loaded_bbox: [number, number, number, number]
  slice_key: string
  valid_from_ts: number
  valid_until_ts: number
  zoom_tag: string
}

export interface ClientInFlightEntry {
  controller: AbortController
  promise: Promise<HistoricalBordersCollection>
  subscribers: number
}

export let client_borders_cache = new Map<string, HistoricalBordersCollection>()
export let client_borders_cache_meta = new Map<string, SubadminLoadedState>()
export let client_in_flight_fetches = new Map<string, ClientInFlightEntry>()

let client_borders_cache_bytes = 0
let gpu_pool_ref_counts = new Map<object, { bytes: number; count: number }>()


/**
 * Estimates total CPU `ArrayBuffer` memory held by a shared `DvtlGpuTimelinePool` in bytes.
 *
 * @param {any} arg0_pool
 *
 * @returns {number}
 */
function estimateGpuTimelinePoolBytes (arg0_pool: any): number {
  //Convert from parameters
  let pool = arg0_pool

  //Guard clauses
  if (!pool || typeof pool !== 'object')
    return 0

  //Declare local instance variables
  let bytes = 0

  //Function body
  if (pool.stroke_positions) bytes += pool.stroke_positions.byteLength
  if (pool.stroke_start_indices) bytes += pool.stroke_start_indices.byteLength
  if (pool.stroke_frame_masks) bytes += pool.stroke_frame_masks.byteLength
  if (pool.fill_positions) bytes += pool.fill_positions.byteLength
  if (pool.fill_rgba_u8) bytes += pool.fill_rgba_u8.byteLength
  if (pool.fill_poly_vert_starts) bytes += pool.fill_poly_vert_starts.byteLength
  if (pool.fill_tri_indices) bytes += pool.fill_tri_indices.byteLength
  if (pool.fill_frame_masks) bytes += pool.fill_frame_masks.byteLength
  if (pool.equal_earth_stroke_positions) bytes += pool.equal_earth_stroke_positions.byteLength
  if (pool.equal_earth_fill_positions) bytes += pool.equal_earth_fill_positions.byteLength
  if (Array.isArray(pool.tier_stroke_pools)) {
    for (let t = 1; t < pool.tier_stroke_pools.length; t++) {
      let tp = pool.tier_stroke_pools[t]
      if (!tp)
        continue
      if (tp.stroke_positions) bytes += tp.stroke_positions.byteLength
      if (tp.stroke_start_indices) bytes += tp.stroke_start_indices.byteLength
      if (tp.stroke_frame_masks) bytes += tp.stroke_frame_masks.byteLength
      if (tp.equal_earth_stroke_positions) bytes += tp.equal_earth_stroke_positions.byteLength
    }
  }

  //Return statement
  return bytes
}

/**
 * Clears the client-side historical borders cache and aborts any stale in-flight fetches.
 *
 * @returns {void}
 */
export let clearClientBordersCache = function (): void {
  //Function body
  client_borders_cache.clear()
  client_borders_cache_meta.clear()
  client_borders_cache_bytes = 0
  gpu_pool_ref_counts.clear()
  client_in_flight_fetches.forEach((arg0_entry) => {
    try {
      arg0_entry.controller.abort()
    } catch {}
  })
  client_in_flight_fetches.clear()
}

/**
 * Computes overscan-padded snapped bounding box for binary border panning containment.
 *
 * @param {[number, number, number, number] | undefined} arg0_bbox
 * @param {string} arg1_dataset
 * @param {number} arg2_zoom
 *
 * @returns {[number, number, number, number] | undefined}
 */
export function computeOverscanBBox (
  arg0_bbox: [number, number, number, number] | undefined,
  arg1_dataset: string,
  arg2_zoom: number
): [number, number, number, number] | undefined {
  //Convert from parameters
  let bbox = arg0_bbox
  let dataset = arg1_dataset
  let zoom = arg2_zoom

  //Guard clauses
  if (!isBinaryBorderDatasetId(dataset))
    return bbox
  if (!bbox || bbox[2] <= bbox[0] || bbox[3] <= bbox[1])
    return [-180, -90, 180, 90]

  //Declare local instance variables
  let grid: number
  let h = bbox[3] - bbox[1]
  let pad_factor: number
  let pad_x: number
  let pad_y: number
  let px0: number
  let px1: number
  let py0: number
  let py1: number
  let s0: number
  let s1: number
  let s2: number
  let s3: number
  let w = bbox[2] - bbox[0]

  //Function body
  if (
    zoom < 2.8 ||
    (w >= 180 && (
      dataset === 'defacto_borders' ||
      dataset === 'dejure_borders' ||
      dataset === 'adm1_borders' ||
      dataset === 'adm_unified_borders' ||
      dataset === 'subadmin_borders'
    ))
  ) {
    return [-180, -90, 180, 90]
  }

  if (zoom >= 8.5) {
    grid = 2
    pad_factor = 0.25
  } else if (zoom >= 6.0) {
    grid = 4
    pad_factor = 0.3
  } else if (zoom >= 4.5) {
    grid = 8
    pad_factor = 0.35
  } else {
    grid = 20
    pad_factor = 0.45
  }
  pad_x = Math.max(w*pad_factor, grid*0.5)
  pad_y = Math.max(h*pad_factor, grid*0.5)
  px0 = Math.max(-180, bbox[0] - pad_x)
  py0 = Math.max(-90, bbox[1] - pad_y)
  px1 = Math.min(180, bbox[2] + pad_x)
  py1 = Math.min(90, bbox[3] + pad_y)

  s0 = Math.max(-180, Math.floor(px0/grid)*grid)
  s1 = Math.max(-90, Math.floor(py0/grid)*grid)
  s2 = Math.min(180, Math.ceil(px1/grid)*grid)
  s3 = Math.min(90, Math.ceil(py1/grid)*grid)
  if (s2 <= s0 || s3 <= s1)
    return [-180, -90, 180, 90]

  //Return statement
  return [s0, s1, s2, s3]
}

/**
 * Deletes an entry from the client borders LRU cache while maintaining tracked byte totals.
 *
 * @param {string} arg0_key
 *
 * @returns {void}
 */
export function deleteClientBordersCacheEntry (arg0_key: string): void {
  //Convert from parameters
  let key = arg0_key

  //Declare local instance variables
  let existing = client_borders_cache.get(key)

  //Guard clauses
  if (!existing)
    return

  //Function body
  client_borders_cache_bytes = Math.max(0, client_borders_cache_bytes - estimateBordersCollectionBytes(existing))
  let existing_pool = existing.binary?.gpu_timeline_pool
  if (existing_pool) {
    let ref = gpu_pool_ref_counts.get(existing_pool)
    if (ref) {
      ref.count--
      if (ref.count <= 0) {
        gpu_pool_ref_counts.delete(existing_pool)
        client_borders_cache_bytes = Math.max(0, client_borders_cache_bytes - ref.bytes)
      }
    }
  }
  client_borders_cache.delete(key)
  client_borders_cache_meta.delete(key)
}

/**
 * Estimates total client memory footprint of a decoded border collection in bytes.
 *
 * @param {HistoricalBordersCollection} arg0_coll
 *
 * @returns {number}
 */
export function estimateBordersCollectionBytes (arg0_coll: HistoricalBordersCollection): number {
  //Convert from parameters
  let coll = arg0_coll

  //Declare local instance variables
  let bin = coll?.binary
  let total_bytes = 65536

  //Guard clauses
  if (!bin)
    return Math.max(65536, (coll?.features?.length || 0)*512)

  //Function body
  total_bytes = Math.max(bin.byte_length || 0, bin.positions?.byteLength || 0)
  if (bin.equal_earth_fill_positions)
    total_bytes += bin.equal_earth_fill_positions.byteLength
  if (bin.equal_earth_positions)
    total_bytes += bin.equal_earth_positions.byteLength
  //Account for non-shared per-slice parsed `adm0_meta` JS object graphs on single `/api/atlas/borders.bin` slices
  if (!bin.lazy_adm0_meta && Array.isArray(bin.adm0_meta) && bin.adm0_meta.length > 0)
    total_bytes += bin.adm0_meta.length*4096
  if (Array.isArray(bin.tiers)) {
    for (let i = 0; i < bin.tiers.length; i++) {
      let tier = bin.tiers[i]
      if (!tier)
        continue
      if (tier.stroke_positions)
        total_bytes += tier.stroke_positions.byteLength
      if (tier.stroke_start_indices)
        total_bytes += tier.stroke_start_indices.byteLength
      if (tier.fill_positions)
        total_bytes += tier.fill_positions.byteLength
      if (tier.fill_rgba_u8)
        total_bytes += tier.fill_rgba_u8.byteLength
    }
  }

  //Return statement
  return total_bytes
}

/**
 * Finds any cached binary border slice whose overscan bbox and temporal validity interval fully cover the requested viewport and date,
 * preferring the freshest exact timestamp and optionally preferring GPU-resident timeline pool slices.
 *
 * @param {string} arg0_dataset
 * @param {string} arg1_zoom_tag
 * @param {[number, number, number, number] | undefined} arg2_viewport_bbox
 * @param {number} arg3_target_ts
 * @param {boolean} [arg4_prefer_gpu_pool=false]
 *
 * @returns {{ coll: HistoricalBordersCollection; meta: SubadminLoadedState } | null}
 */
export function findCoveringClientBordersEntry (
  arg0_dataset: string,
  arg1_zoom_tag: string,
  arg2_viewport_bbox: [number, number, number, number] | undefined,
  arg3_target_ts: number,
  arg4_prefer_gpu_pool: boolean = false
): { coll: HistoricalBordersCollection; meta: SubadminLoadedState } | null {
  //Convert from parameters
  let dataset = arg0_dataset
  let prefer_gpu_pool = Boolean(arg4_prefer_gpu_pool)
  let target_ts = arg3_target_ts
  let viewport_bbox = arg2_viewport_bbox
  let zoom_tag = arg1_zoom_tag

  //Declare local instance variables
  let best_has_pool = false
  let best_hit: { coll: HistoricalBordersCollection; key: string; meta: SubadminLoadedState } | null = null
  let best_ts = -Infinity

  //Function body
  for (let [key, meta] of client_borders_cache_meta.entries()) {
    if (meta.dataset !== dataset || meta.zoom_tag !== zoom_tag)
      continue
    if (target_ts < meta.valid_from_ts || target_ts >= meta.valid_until_ts)
      continue
    if (!isBorderBboxCovering(meta.loaded_bbox, viewport_bbox))
      continue
    let hit = client_borders_cache.get(key)
    if (hit && hit.binary) {
      let ts = resolveBorderTimestamp(hit, -Infinity)
      let has_pool = Boolean(hit.binary.gpu_timeline_pool && hit.binary.gpu_timeline_frame_idx !== undefined && hit.binary.gpu_timeline_frame_idx >= 0)
      let is_better = (
        ts > best_ts ||
        (ts === best_ts && prefer_gpu_pool && has_pool && !best_has_pool)
      )
      if (is_better) {
        best_has_pool = has_pool
        best_ts = ts
        best_hit = { coll: hit, key, meta }
      }
    }
  }
  if (best_hit) {
    client_borders_cache.delete(best_hit.key)
    client_borders_cache.set(best_hit.key, best_hit.coll)
    return { coll: best_hit.coll, meta: best_hit.meta }
  }

  //Return statement
  return null
}

/**
 * Checks whether a dataset identifier supports compiled DVSB binary streaming.
 *
 * @param {string} [arg0_dataset]
 *
 * @returns {boolean}
 */
export let isBinaryBorderDataset = function (arg0_dataset?: string): boolean {
  //Return statement
  return isBinaryBorderDatasetId(arg0_dataset)
}

/**
 * Detects memory-constrained mobile devices so client-side binary slice caching stays within safe tab limits.
 *
 * @returns {boolean}
 */
export function isConstrainedClientDevice (): boolean {
  //Guard clauses
  if (typeof window === 'undefined')
    return false

  //Declare local instance variables
  let dev_mem = Number((navigator as any)?.deviceMemory)

  //Return statement
  return Boolean(window.innerWidth < 768 || (Number.isFinite(dev_mem) && dev_mem > 0 && dev_mem <= 4))
}

/**
 * Checks whether a dataset identifier belongs to Subadmin layers.
 *
 * @param {string} [arg0_dataset]
 *
 * @returns {boolean}
 */
export let isSubadminBorderDataset = function (arg0_dataset?: string): boolean {
  //Return statement
  return isSubadminBorderDatasetId(arg0_dataset)
}

/**
 * Computes canonical query zoom matching LOD boundaries AND active Unified tier minZoom breakpoints.
 *
 * @param {string} arg0_dataset
 * @param {number} arg1_zoom
 * @param {number} [arg2_min_z0]
 * @param {number} [arg3_min_z1]
 * @param {number} [arg4_min_z2]
 * @param {number} [arg5_min_z3]
 *
 * @returns {number}
 */
export function resolveCanonicalSubadminQueryZoom (
  arg0_dataset: string,
  arg1_zoom: number,
  arg2_min_z0?: number,
  arg3_min_z1?: number,
  arg4_min_z2?: number,
  arg5_min_z3?: number
): number {
  //Convert from parameters
  let dataset = arg0_dataset
  let min_z0 = arg2_min_z0
  let min_z1 = arg3_min_z1
  let min_z2 = arg4_min_z2
  let min_z3 = arg5_min_z3
  let z = arg1_zoom

  //Declare local instance variables
  let floor_z = z >= 7.0 ? 7.0 : (z >= 4.5 ? 4.5 : (z >= 2.8 ? 2.8 : 0))

  //Function body
  if (dataset === 'adm_unified_borders' || dataset === 'subadmin_borders') {
    let thresholds = [min_z0 ?? 0, min_z1 ?? 0, min_z2 ?? 3.5, min_z3 ?? 6.0]
    for (let i = 0; i < thresholds.length; i++) {
      let thr = thresholds[i]
      if (Number.isFinite(thr) && thr < 100 && z >= thr && thr > floor_z)
        floor_z = thr
    }
  }

  //Return statement
  return floor_z
}

/**
 * Computes canonical zoom/tier cache tag so zoom steps within the same LOD and tier mask share one slice.
 *
 * @param {string} arg0_dataset
 * @param {number} [arg1_zoom]
 * @param {number} [arg2_min_z0]
 * @param {number} [arg3_min_z1]
 * @param {number} [arg4_min_z2]
 * @param {number} [arg5_min_z3]
 *
 * @returns {string}
 */
export function resolveSubadminZoomTag (
  arg0_dataset: string,
  arg1_zoom?: number,
  arg2_min_z0?: number,
  arg3_min_z1?: number,
  arg4_min_z2?: number,
  arg5_min_z3?: number
): string {
  //Convert from parameters
  let dataset = arg0_dataset
  let min_z0 = arg2_min_z0
  let min_z1 = arg3_min_z1
  let min_z2 = arg4_min_z2
  let min_z3 = arg5_min_z3
  let zoom = arg1_zoom

  //Guard clauses
  if (!isBinaryBorderDatasetId(dataset))
    return zoom !== undefined ? `z${zoom}` : ''

  //Declare local instance variables
  let z = zoom ?? 2
  let lod = z >= 7.0 ? 3 : (z >= 4.5 ? 2 : (z >= 2.8 ? 1 : 0))

  //Function body
  if (dataset === 'adm_unified_borders' || dataset === 'subadmin_borders') {
    let m0 = z >= (min_z0 ?? 0) ? 1 : 0
    let m1 = z >= (min_z1 ?? 0) ? 2 : 0
    let m2 = z >= (min_z2 ?? 3.5) ? 4 : 0
    let m3 = z >= (min_z3 ?? 6.0) ? 8 : 0
    return `l${lod}_m${m0 | m1 | m2 | m3}`
  }

  //Return statement
  return `l${lod}`
}

/**
 * Inserts an entry into the byte-and-count bounded client borders LRU cache.
 *
 * @param {string} arg0_key
 * @param {HistoricalBordersCollection} arg1_value
 * @param {SubadminLoadedState} [arg2_meta]
 *
 * @returns {void}
 */
export function setClientBordersCacheEntry (
  arg0_key: string,
  arg1_value: HistoricalBordersCollection,
  arg2_meta?: SubadminLoadedState
): void {
  //Convert from parameters
  let key = arg0_key
  let meta = arg2_meta
  let value = arg1_value

  //Declare local instance variables
  let constrained = isConstrainedClientDevice()
  let entry_bytes = estimateBordersCollectionBytes(value)
  let incoming_pool = value.binary?.gpu_timeline_pool
  let incoming_pool_bytes = (incoming_pool && !gpu_pool_ref_counts.has(incoming_pool))
    ? estimateGpuTimelinePoolBytes(incoming_pool)
    : 0
  let is_render_driver_win = typeof window !== 'undefined' && Boolean((window as any).__dataviewRenderDriver)
  let max_binary_entries = constrained ? 16 : (is_render_driver_win ? 640 : 200)
  let max_bytes = constrained ? 48*1024*1024 : (is_render_driver_win ? 1536*1024*1024 : 220*1024*1024)
  let max_single_binary_entries = constrained ? 8 : (is_render_driver_win ? 128 : 24)
  let max_total_entries = constrained ? 64 : (is_render_driver_win ? 720 : 280)
  let is_incoming_single_binary = Boolean(value.binary && !incoming_pool && value.binary.feature_count > 0)

  //Function body
  //Never allow a non-GPU-pool single slice to clobber an already-cached GPU-pool slice for the exact same key
  let existing_entry = client_borders_cache.get(key)
  if (
    existing_entry?.binary?.gpu_timeline_pool &&
    existing_entry.binary.gpu_timeline_frame_idx !== undefined &&
    existing_entry.binary.gpu_timeline_frame_idx >= 0 &&
    !(value.binary?.gpu_timeline_pool && value.binary.gpu_timeline_frame_idx !== undefined && value.binary.gpu_timeline_frame_idx >= 0)
  ) {
    return
  }

  deleteClientBordersCacheEntry(key)

  let countBinaryEntries = () => {
    let bin_cnt = 0
    client_borders_cache.forEach((arg0_item) => {
      if (arg0_item?.binary)
        bin_cnt++
    })
    return bin_cnt
  }

  let countSingleBinaryEntries = () => {
    let single_cnt = 0
    client_borders_cache.forEach((arg0_item) => {
      if (arg0_item?.binary && !arg0_item.binary.gpu_timeline_pool && arg0_item.binary.feature_count > 0)
        single_cnt++
    })
    return single_cnt
  }

  //Evict oldest heavy single-slice binary entries first when daily playback crosses the single-slice cap
  for (; is_incoming_single_binary && countSingleBinaryEntries() >= max_single_binary_entries;) {
    let oldest_single_k: string | undefined
    for (let [k_item, v_item] of client_borders_cache.entries()) {
      if (v_item?.binary && !v_item.binary.gpu_timeline_pool && v_item.binary.feature_count > 0) {
        oldest_single_k = k_item
        break
      }
    }
    if (oldest_single_k !== undefined)
      deleteClientBordersCacheEntry(oldest_single_k)
    else
      break
  }

  for (;
    client_borders_cache.size >= max_total_entries ||
    (client_borders_cache.size > 0 && (client_borders_cache_bytes + entry_bytes + incoming_pool_bytes > max_bytes)) ||
    (value.binary && countBinaryEntries() >= max_binary_entries);
  ) {
    let oldest_k = client_borders_cache.keys().next().value
    if (oldest_k !== undefined)
      deleteClientBordersCacheEntry(oldest_k)
    else
      break
  }

  client_borders_cache.set(key, value)
  if (meta)
    client_borders_cache_meta.set(key, meta)
  client_borders_cache_bytes += entry_bytes
  if (incoming_pool) {
    let existing_ref = gpu_pool_ref_counts.get(incoming_pool)
    if (existing_ref) {
      existing_ref.count++
    } else {
      let pool_bytes = estimateGpuTimelinePoolBytes(incoming_pool)
      gpu_pool_ref_counts.set(incoming_pool, { bytes: pool_bytes, count: 1 })
      client_borders_cache_bytes += pool_bytes
    }
  }
}

/**
 * Finds the freshest cached binary border slice for `(dataset, zoom_tag)` covering `viewport_bbox`
 * (or matching `overscan_bbox_key`) whose exact Confoederatio timestamp satisfies
 * `min_ts <= timestamp <= target_ts` (strict monotonic forward lookup preventing intra-year snapbacks).
 *
 * @param {string} arg0_dataset
 * @param {string} arg1_zoom_tag
 * @param {string} arg2_overscan_bbox_key
 * @param {number} arg3_target_ts
 * @param {number} arg4_min_ts
 * @param {[number, number, number, number]} [arg5_viewport_bbox]
 * @param {boolean} [arg6_prefer_gpu_pool=false]
 *
 * @returns {{ coll: HistoricalBordersCollection; key: string; meta?: SubadminLoadedState; timestamp: number } | null}
 */
export function findBestMonotonicCachedBorder (
  arg0_dataset: string,
  arg1_zoom_tag: string,
  arg2_overscan_bbox_key: string,
  arg3_target_ts: number,
  arg4_min_ts: number,
  arg5_viewport_bbox?: [number, number, number, number],
  arg6_prefer_gpu_pool: boolean = false
): { coll: HistoricalBordersCollection; key: string; meta?: SubadminLoadedState; timestamp: number } | null {
  //Convert from parameters
  let bbox_key = arg2_overscan_bbox_key
  let dataset = arg0_dataset
  let min_ts = arg4_min_ts
  let prefer_gpu_pool = Boolean(arg6_prefer_gpu_pool)
  let target_ts = arg3_target_ts
  let viewport_bbox = arg5_viewport_bbox
  let zoom_tag = arg1_zoom_tag

  //Declare local instance variables
  let best_entry: HistoricalBordersCollection | null = null
  let best_has_pool = false
  let best_key = ''
  let best_meta: SubadminLoadedState | undefined = undefined
  let best_ts = -Infinity
  let prefix = `${dataset}:`
  let suffix = `:${zoom_tag}:${bbox_key}`

  //Function body
  for (let [k, entry] of client_borders_cache.entries()) {
    if (!entry?.binary || !k.startsWith(prefix))
      continue
    let meta = client_borders_cache_meta.get(k)
    let matches_spatial = k.endsWith(suffix)
    if (!matches_spatial && meta && meta.dataset === dataset && meta.zoom_tag === zoom_tag)
      matches_spatial = isBorderBboxCovering(meta.loaded_bbox, viewport_bbox)
    if (!matches_spatial)
      continue

    let ts = resolveBorderTimestamp(entry, -Infinity)
    if (ts > target_ts || ts < min_ts)
      continue
    let has_pool = Boolean(entry.binary.gpu_timeline_pool && entry.binary.gpu_timeline_frame_idx !== undefined && entry.binary.gpu_timeline_frame_idx >= 0)
    let is_better = (
      ts > best_ts ||
      (ts === best_ts && prefer_gpu_pool && has_pool && !best_has_pool)
    )
    if (is_better) {
      best_entry = entry
      best_has_pool = has_pool
      best_key = k
      best_meta = meta
      best_ts = ts
    }
  }

  //Return statement
  return best_entry ? { coll: best_entry, key: best_key, meta: best_meta, timestamp: best_ts } : null
}


/**
 * Builds the `/api/atlas/borders_timeline.bin` request URL for a deduplicated DVTL1 playback window.
 *
 * @param {object} arg0_opts
 *
 * @returns {string}
 */
export function buildAtlasTimelineUrl (arg0_opts: {
  dataset: string
  end_y: number
  is_subadmin: boolean
  max_frames?: number
  min_z0?: number
  min_z1?: number
  min_z2?: number
  min_z3?: number
  overscan_bbox_key: string
  quant_zoom?: number
  start_ts?: number
  start_y: number
  step: number
  subannual?: boolean
}): string {
  //Convert from parameters
  let o = arg0_opts

  //Function body
  let url = `/api/atlas/borders_timeline.bin?dataset=${o.dataset}&startYear=${o.start_y}&endYear=${o.end_y}&step=${o.step}`
  if (o.subannual) {
    url += '&subannual=1'
    if (o.start_ts !== undefined && Number.isFinite(o.start_ts))
      url += `&start_ts=${Math.round(o.start_ts)}`
    if (o.max_frames !== undefined && o.max_frames > 0)
      url += `&max_frames=${Math.round(o.max_frames)}`
  }
  if (o.quant_zoom !== undefined)
    url += `&zoom=${o.quant_zoom}`
  if (o.overscan_bbox_key)
    url += `&bbox=${o.overscan_bbox_key}`
  if (o.is_subadmin) {
    if (o.min_z0 !== undefined) url += `&min_zoom_adm0=${o.min_z0}`
    if (o.min_z1 !== undefined) url += `&min_zoom_adm1=${o.min_z1}`
    if (o.min_z2 !== undefined) url += `&min_zoom_adm2=${o.min_z2}`
    if (o.min_z3 !== undefined) url += `&min_zoom_adm3=${o.min_z3}`
  }

  //Return statement
  return url
}


/**
 * Checks whether a DVTL1 playback window is already covered in `client_borders_cache` from the
 * active playhead forward so LRU eviction of already-passed years never triggers re-fetch loops.
 *
 * @param {object} arg0_opts
 *
 * @returns {boolean}
 */
export function isAtlasTimelineWindowCached (arg0_opts: {
  completed_keys: Set<string>
  current_year: number
  dataset: string
  end_y: number
  overscan_bbox_key: string
  start_y: number
  step: number
  tl_key: string
  zoom_tag: string
}): boolean {
  //Convert from parameters
  let o = arg0_opts

  //Declare local instance variables
  let win_check = { endYear: o.end_y, startYear: o.start_y, step: o.step, windowLen: 80 }
  let check_cur = snapYearToAlignedWindow(Math.max(o.start_y, Math.min(o.end_y, o.current_year)), win_check)
  let check_end = snapYearToAlignedWindow(o.end_y, win_check)
  let check_mid = snapYearToAlignedWindow(o.start_y + Math.floor((o.end_y - o.start_y)/2), win_check)
  let check_start = snapYearToAlignedWindow(o.start_y, win_check)
  let k_cur = `${o.dataset}:${check_cur}-1-1:${o.zoom_tag}:${o.overscan_bbox_key}`
  let k_end = `${o.dataset}:${check_end}-1-1:${o.zoom_tag}:${o.overscan_bbox_key}`
  let k_mid = `${o.dataset}:${check_mid}-1-1:${o.zoom_tag}:${o.overscan_bbox_key}`
  let k_start = `${o.dataset}:${check_start}-1-1:${o.zoom_tag}:${o.overscan_bbox_key}`

  //Return statement
  return Boolean(
    (o.completed_keys.has(o.tl_key) && client_borders_cache.has(k_cur) && client_borders_cache.has(k_end)) ||
    (client_borders_cache.has(k_start) && client_borders_cache.has(k_mid) && client_borders_cache.has(k_end))
  )
}


/**
 * Builds the `/api/atlas/borders.bin` or `/api/atlas/borders.json` query URL for one historical date slice.
 *
 * @param {object} arg0_opts
 *
 * @returns {string}
 */
export function buildAtlasSingleBorderUrl (arg0_opts: {
  bbox?: [number, number, number, number]
  dataset: string
  day: number
  is_bin: boolean
  is_sub: boolean
  minZoomAdm0?: number
  minZoomAdm1?: number
  minZoomAdm2?: number
  minZoomAdm3?: number
  month: number
  year: number
  zoom?: number
}): string {
  //Convert from parameters
  let o = arg0_opts

  //Function body
  let endpoint = o.is_bin ? '/api/atlas/borders.bin' : '/api/atlas/borders.json'
  let url = `${endpoint}?year=${o.year}&dataset=${o.dataset}&day=${o.day}&month=${o.month}`
  if (o.is_bin) {
    if (o.zoom !== undefined) url += `&zoom=${o.zoom}`
    if (o.bbox) url += `&bbox=${o.bbox.join(',')}`
    if (o.is_sub) {
      if (o.minZoomAdm0 !== undefined) url += `&min_zoom_adm0=${o.minZoomAdm0}`
      if (o.minZoomAdm1 !== undefined) url += `&min_zoom_adm1=${o.minZoomAdm1}`
      if (o.minZoomAdm2 !== undefined) url += `&min_zoom_adm2=${o.minZoomAdm2}`
      if (o.minZoomAdm3 !== undefined) url += `&min_zoom_adm3=${o.minZoomAdm3}`
    }
  }

  //Return statement
  return url
}


/**
 * Checks whether an already-loaded binary border state covers the requested dataset, zoom tier, viewport bbox, and timestamp.
 *
 * @param {SubadminLoadedState | null} arg0_loaded
 * @param {string} arg1_dataset
 * @param {string} arg2_zoom_tag
 * @param {[number, number, number, number] | undefined} arg3_viewport_bbox
 * @param {number} arg4_target_ts
 *
 * @returns {boolean}
 */
export function isLoadedBorderStateCovering (
  arg0_loaded: SubadminLoadedState | null,
  arg1_dataset: string,
  arg2_zoom_tag: string,
  arg3_viewport_bbox: [number, number, number, number] | undefined,
  arg4_target_ts: number
): boolean {
  //Convert from parameters
  let loaded = arg0_loaded
  let vp = arg3_viewport_bbox

  //Guard clauses
  if (!loaded)
    return false

  //Function body
  let lb = loaded.loaded_bbox
  let bbox_covered = !vp || (vp[0] >= lb[0] && vp[1] >= lb[1] && vp[2] <= lb[2] && vp[3] <= lb[3])

  //Return statement
  return Boolean(
    loaded.dataset === arg1_dataset &&
    loaded.zoom_tag === arg2_zoom_tag &&
    bbox_covered &&
    arg4_target_ts >= loaded.valid_from_ts &&
    arg4_target_ts < loaded.valid_until_ts &&
    client_borders_cache.has(loaded.slice_key)
  )
}
