import { isPointInBinaryFeature, type SubadminBinarySlice } from './dvsb_format.ts'

export interface BinarySliceSpatialIndex {
  cell_deg: number
  cell_features: Uint32Array
  cell_offsets: Uint32Array
  grid_h: number
  grid_w: number
  large_features: Uint32Array
}

export interface BinaryVisibleTiers {
  adm0?: boolean
  adm1?: boolean
  adm2?: boolean
  adm3?: boolean
}

let DEFAULT_CELL_DEG = 5
let DEFAULT_GRID_W = 72
let DEFAULT_GRID_H = 36
let MAX_CELL_SPAN_PER_FEATURE = 24
let spatial_index_cache = new WeakMap<SubadminBinarySlice, BinarySliceSpatialIndex>()

/**
 * Normalises a longitude coordinate in degrees into `[-180, 180]`.
 *
 * @param {number} arg0_lng
 *
 * @returns {number}
 */
function normaliseLongitude (arg0_lng: number): number {
  let lng = arg0_lng
  while (lng < -180)
    lng += 360
  while (lng > 180)
    lng -= 360
  return lng
}

/**
 * Checks whether a single bbox `[min_x, min_y, max_x, max_y]` contains `[lng, lat]`,
 * handling wide/antimeridian bboxes gracefully.
 */
function bboxContainsPoint (
  arg0_bboxes: Float32Array,
  arg1_f_idx: number,
  arg2_lng: number,
  arg3_lat: number
): boolean {
  let b4 = arg1_f_idx * 4
  let min_x = arg0_bboxes[b4 + 0]
  let min_y = arg0_bboxes[b4 + 1]
  let max_x = arg0_bboxes[b4 + 2]
  let max_y = arg0_bboxes[b4 + 3]

  if (arg3_lat < min_y || arg3_lat > max_y)
    return false
  if (min_x > max_x)
    return arg2_lng >= min_x || arg2_lng <= max_x
  return arg2_lng >= min_x && arg2_lng <= max_x
}

/**
 * Builds a uniform `5° x 5°` CSR spatial grid index over a decoded `SubadminBinarySlice`.
 * Can execute inside a Web Worker or lazily on the main thread in `< 0,5 ms`.
 *
 * @param {SubadminBinarySlice} arg0_slice
 *
 * @returns {BinarySliceSpatialIndex}
 */
export function buildBinarySliceSpatialIndex (arg0_slice: SubadminBinarySlice): BinarySliceSpatialIndex {
  //Convert from parameters
  let slice = arg0_slice

  //Guard clauses
  if ((slice as any).spatial_index)
    return (slice as any).spatial_index as BinarySliceSpatialIndex
  let cached = spatial_index_cache.get(slice)
  if (cached)
    return cached

  //Declare local instance variables
  let bboxes = slice.bboxes
  let cell_deg = DEFAULT_CELL_DEG
  let feat_cnt = slice.feature_count
  let grid_h = DEFAULT_GRID_H
  let grid_w = DEFAULT_GRID_W
  let num_cells = grid_w * grid_h
  let buckets: number[][] = Array.from({ length: num_cells }, () => [])
  let large_list: number[] = []

  //Function body
  for (let i = 0; i < feat_cnt; i++) {
    let b4 = i * 4
    let min_x = bboxes[b4 + 0]
    let min_y = bboxes[b4 + 1]
    let max_x = bboxes[b4 + 2]
    let max_y = bboxes[b4 + 3]

    if (!Number.isFinite(min_x) || !Number.isFinite(max_x) || !Number.isFinite(min_y) || !Number.isFinite(max_y))
      continue

    //Antimeridian-crossing or ultra-wide polities (Russia, Canada, Fiji, etc.) go into large_features
    if (min_x > max_x || (max_x - min_x) > 160) {
      large_list.push(i)
      continue
    }

    let cx0 = Math.max(0, Math.min(grid_w - 1, Math.floor((min_x + 180) / cell_deg)))
    let cx1 = Math.max(0, Math.min(grid_w - 1, Math.floor((max_x + 180) / cell_deg)))
    let cy0 = Math.max(0, Math.min(grid_h - 1, Math.floor((min_y + 90) / cell_deg)))
    let cy1 = Math.max(0, Math.min(grid_h - 1, Math.floor((max_y + 90) / cell_deg)))
    let span_cells = (cx1 - cx0 + 1) * (cy1 - cy0 + 1)

    if (span_cells > MAX_CELL_SPAN_PER_FEATURE) {
      large_list.push(i)
      continue
    }

    for (let cy = cy0; cy <= cy1; cy++) {
      let row_base = cy * grid_w
      for (let cx = cx0; cx <= cx1; cx++)
        buckets[row_base + cx].push(i)
    }
  }

  let total_refs = 0
  for (let c = 0; c < num_cells; c++)
    total_refs += buckets[c].length

  let cell_offsets = new Uint32Array(num_cells + 1)
  let cell_features = new Uint32Array(total_refs)
  let cursor = 0
  for (let c = 0; c < num_cells; c++) {
    cell_offsets[c] = cursor
    let list = buckets[c]
    for (let j = 0; j < list.length; j++)
      cell_features[cursor++] = list[j]
  }
  cell_offsets[num_cells] = cursor

  let built: BinarySliceSpatialIndex = {
    cell_deg,
    cell_features,
    cell_offsets,
    grid_h,
    grid_w,
    large_features: new Uint32Array(large_list),
  }

  //Return statement
  spatial_index_cache.set(slice, built)
  ;(slice as any).spatial_index = built
  return built
}

/**
 * Resolves cached or freshly built spatial hash grid for a binary slice.
 *
 * @param {SubadminBinarySlice} arg0_slice
 *
 * @returns {BinarySliceSpatialIndex}
 */
export function getBinarySliceSpatialIndex (arg0_slice: SubadminBinarySlice): BinarySliceSpatialIndex {
  return buildBinarySliceSpatialIndex(arg0_slice)
}

/**
 * Picks all visible ADM0-ADM3 binary features containing `(lng, lat)` in `< 0,03 ms` using
 * the `5°` spatial hash grid and exact multi-ring point-in-polygon testing (with holes).
 *
 * @param {SubadminBinarySlice} arg0_slice
 * @param {number} arg1_lng
 * @param {number} arg2_lat
 * @param {BinaryVisibleTiers} [arg3_visible_tiers]
 *
 * @returns {{ hits: number[]; primary: number }}
 */
export function pickBinarySliceAtLngLat (
  arg0_slice: SubadminBinarySlice,
  arg1_lng: number,
  arg2_lat: number,
  arg3_visible_tiers?: BinaryVisibleTiers
): { hits: number[]; primary: number } {
  //Convert from parameters
  let slice = arg0_slice
  let raw_lng = arg1_lng
  let lat = arg2_lat
  let visible = arg3_visible_tiers

  //Guard clauses
  if (!slice || slice.feature_count === 0)
    return { hits: [], primary: -1 }
  if (!Number.isFinite(raw_lng) || !Number.isFinite(lat) || lat < -90 || lat > 90)
    return { hits: [], primary: -1 }

  //Declare local instance variables
  let adm_levels = slice.feature_adm_levels
  let bboxes = slice.bboxes
  let hits: number[] = []
  let idx = getBinarySliceSpatialIndex(slice)
  let lng = normaliseLongitude(raw_lng)

  let isTierVisible = function (arg0_lvl: number): boolean {
    if (!visible)
      return true
    if (arg0_lvl === 0)
      return visible.adm0 !== false
    if (arg0_lvl === 1)
      return visible.adm1 !== false
    if (arg0_lvl === 2)
      return visible.adm2 !== false
    if (arg0_lvl === 3)
      return visible.adm3 !== false
    return true
  }

  let testCandidate = function (arg0_f_idx: number) {
    let lvl = adm_levels[arg0_f_idx]
    if (!isTierVisible(lvl))
      return
    if (!bboxContainsPoint(bboxes, arg0_f_idx, lng, lat))
      return
    if (isPointInBinaryFeature(slice, arg0_f_idx, lng, lat))
      hits.push(arg0_f_idx)
  }

  //Function body
  let cx = Math.max(0, Math.min(idx.grid_w - 1, Math.floor((lng + 180) / idx.cell_deg)))
  let cy = Math.max(0, Math.min(idx.grid_h - 1, Math.floor((lat + 90) / idx.cell_deg)))
  let cell_id = cy * idx.grid_w + cx
  let start = idx.cell_offsets[cell_id]
  let end = idx.cell_offsets[cell_id + 1]

  for (let k = start; k < end; k++)
    testCandidate(idx.cell_features[k])

  let large = idx.large_features
  for (let k = 0; k < large.length; k++)
    testCandidate(large[k])

  if (hits.length > 1)
    hits.sort((arg0_a, arg1_b) => adm_levels[arg1_b] - adm_levels[arg0_a])

  //Return statement
  return {
    hits,
    primary: hits.length > 0 ? hits[0] : -1,
  }
}
