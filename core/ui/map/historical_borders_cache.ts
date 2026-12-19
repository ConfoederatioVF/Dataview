import type { HistoricalBorderFeature, HistoricalBordersResponse } from '@server/AtlasBordersService'
import type { SubadminBinarySlice } from '@framework/atlas/dvsb_format.ts'
import { isBinaryBorderDatasetId, isSubadminBorderDatasetId } from '@framework/geopng/types.ts'
import { UfDate } from '@framework/utils/uf_date.ts'

/**
 * Parses a hex colour string into a 4-tuple RGBA array for worker vertex colouring.
 *
 * @param {string} [arg0_hex='#d4af37']
 *
 * @returns {[number, number, number, number]}
 */
export function parseStrokeHexRgba (arg0_hex?: string): [number, number, number, number] {
  let hex = (arg0_hex || '#d4af37').replace('#', '')
  if (hex.length === 3)
    hex = hex.split('').map((arg0_c) => arg0_c + arg0_c).join('')
  let hex_num = parseInt(hex, 16)
  return Number.isNaN(hex_num)
    ? [212, 175, 55, 255]
    : [(hex_num >> 16) & 255, (hex_num >> 8) & 255, hex_num & 255, 255]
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
  let lod: number
  let pad_factor = 0.5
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

  lod = zoom >= 7 ? 2 : (zoom >= 4.5 ? 1 : 0)
  grid = lod === 2 ? 4 : (lod === 1 ? 10 : 30)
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
  total_bytes = (bin.byte_length || 0) + (bin.positions?.byteLength || 0)
  if (bin.equal_earth_fill_positions)
    total_bytes += bin.equal_earth_fill_positions.byteLength
  if (bin.equal_earth_positions)
    total_bytes += bin.equal_earth_positions.byteLength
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
 * Finds any cached binary border slice whose overscan bbox and temporal validity interval fully cover the requested viewport and date.
 *
 * @param {string} arg0_dataset
 * @param {string} arg1_zoom_tag
 * @param {[number, number, number, number] | undefined} arg2_viewport_bbox
 * @param {number} arg3_target_ts
 *
 * @returns {{ coll: HistoricalBordersCollection; meta: SubadminLoadedState } | null}
 */
export function findCoveringClientBordersEntry (
  arg0_dataset: string,
  arg1_zoom_tag: string,
  arg2_viewport_bbox: [number, number, number, number] | undefined,
  arg3_target_ts: number
): { coll: HistoricalBordersCollection; meta: SubadminLoadedState } | null {
  //Convert from parameters
  let dataset = arg0_dataset
  let target_ts = arg3_target_ts
  let viewport_bbox = arg2_viewport_bbox
  let zoom_tag = arg1_zoom_tag

  //Function body
  for (let [key, meta] of client_borders_cache_meta.entries()) {
    if (meta.dataset !== dataset || meta.zoom_tag !== zoom_tag)
      continue
    if (target_ts < meta.valid_from_ts || target_ts >= meta.valid_until_ts)
      continue
    let lb = meta.loaded_bbox
    if (viewport_bbox) {
      if (
        viewport_bbox[0] < lb[0] ||
        viewport_bbox[1] < lb[1] ||
        viewport_bbox[2] > lb[2] ||
        viewport_bbox[3] > lb[3]
      ) {
        continue
      }
    } else if (lb[0] > -179 || lb[2] < 179 || lb[1] > -89 || lb[3] < 89) {
      continue
    }
    let hit = client_borders_cache.get(key)
    if (hit && hit.binary) {
      client_borders_cache.delete(key)
      client_borders_cache.set(key, hit)
      return { coll: hit, meta }
    }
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
  let max_binary_entries = constrained ? 16 : 260
  let max_bytes = constrained ? 48*1024*1024 : 448*1024*1024
  let max_total_entries = constrained ? 64 : 600

  //Function body
  deleteClientBordersCacheEntry(key)

  let countBinaryEntries = () => {
    let bin_cnt = 0
    client_borders_cache.forEach((arg0_item) => {
      if (arg0_item?.binary)
        bin_cnt++
    })
    return bin_cnt
  }

  while (
    client_borders_cache.size >= max_total_entries ||
    (client_borders_cache.size > 0 && (client_borders_cache_bytes + entry_bytes > max_bytes)) ||
    (value.binary && countBinaryEntries() >= max_binary_entries)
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
}

/**
 * Finds the freshest cached binary border slice for `(dataset, zoom_tag, overscan_bbox_key)` whose year is
 * `<= arg3_target_year` and `>= arg4_min_year` (monotonic forward lookup preventing playback snapbacks).
 *
 * @param {string} arg0_dataset
 * @param {string} arg1_zoom_tag
 * @param {string} arg2_overscan_bbox_key
 * @param {number} arg3_target_year
 * @param {number} arg4_min_year
 *
 * @returns {HistoricalBordersCollection | null}
 */
export function findBestMonotonicCachedBorder (
  arg0_dataset: string,
  arg1_zoom_tag: string,
  arg2_overscan_bbox_key: string,
  arg3_target_year: number,
  arg4_min_year: number
): HistoricalBordersCollection | null {
  //Convert from parameters
  let bbox_key = arg2_overscan_bbox_key
  let dataset = arg0_dataset
  let min_year = arg4_min_year
  let target_year = arg3_target_year
  let zoom_tag = arg1_zoom_tag

  //Declare local instance variables
  let best_entry: HistoricalBordersCollection | null = null
  let best_year = -Infinity
  let prefix = `${dataset}:`
  let suffix = `:${zoom_tag}:${bbox_key}`

  //Function body
  for (let [k, entry] of client_borders_cache.entries()) {
    if (!entry?.binary || !k.startsWith(prefix) || !k.endsWith(suffix))
      continue
    let yr = entry.binary.year
    if (yr <= target_year && yr >= min_year && yr > best_year) {
      best_year = yr
      best_entry = entry
    }
  }

  //Return statement
  return best_entry
}
