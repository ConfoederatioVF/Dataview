/**
 * Chronological two-cube sliding window and per-`(cube, geometry)` span-sum cache
 * shared by global and regional Population Pyramids and Sectoral Breakdown compilers.
 *
 * Enables annual (`step: 1`) polity evaluation across `-3500..2026` while decoding each
 * `.dvcube` file at most once and linearly blending cached channel sums in O(channels).
 *
 * @module core/server/overlay_graph_cube_window
 */

import fs from 'fs'
import {
  decodeRasterCubeBuffer,
  queryRasterCubeSpans,
  type DecodedRasterCube,
  type RasterCubeKind,
} from './raster_cube_format.ts'
import { getCubeFilePath, getOrBuildRasterCubeAsync } from './raster_cube_service.ts'

export interface CachedCubeSlot {
  cube: DecodedRasterCube
  span_sums_cache: Map<string, Float64Array>
  year: number
}

export interface SlidingCubeBracket {
  blend_t: number
  slot_a: CachedCubeSlot | null
  slot_b: CachedCubeSlot | null
}

export interface SlidingCubeWindow {
  bracketYearAsync: (arg0_year: number) => Promise<SlidingCubeBracket>
}


/**
 * Blends two channel arrays linearly (`a*(1 - t) + b*t`), returning a `Float64Array` of length `arg3_len`.
 *
 * @param {ArrayLike<number>} arg0_a
 * @param {ArrayLike<number> | null} arg1_b
 * @param {number} arg2_blend_t
 * @param {number} arg3_len
 *
 * @returns {Float64Array}
 */
export function blendChannelArrays (
  arg0_a: ArrayLike<number>,
  arg1_b: ArrayLike<number> | null,
  arg2_blend_t: number,
  arg3_len: number
): Float64Array {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b
  let blend_t = arg2_blend_t
  let len = arg3_len

  //Declare local instance variables
  let out = new Float64Array(len)

  //Function body
  if (!b || blend_t <= 0) {
    for (let k = 0; k < len; k++)
      out[k] = Number(a[k]) || 0
    return out
  }

  let inv_t = 1 - blend_t
  for (let k = 0; k < len; k++)
    out[k] = (Number(a[k]) || 0)*inv_t + (Number(b[k]) || 0)*blend_t

  //Return statement
  return out
}


/**
 * Builds the sorted deduplicated union of available `.dvcube` keyframe years and annual polity years.
 *
 * @param {number[]} arg0_cube_years
 * @param {number[]} arg1_polity_years
 *
 * @returns {number[]}
 */
export function buildCubeAnnualEvalYears (
  arg0_cube_years: number[],
  arg1_polity_years: number[]
): number[] {
  //Convert from parameters
  let cube_years = arg0_cube_years
  let polity_years = arg1_polity_years

  //Declare local instance variables
  let year_set = new Set<number>()

  //Function body
  for (let i = 0; i < cube_years.length; i++) {
    let yr = cube_years[i] === 0 ? 1 : cube_years[i]
    year_set.add(yr)
  }
  for (let i = 0; i < polity_years.length; i++) {
    let yr = polity_years[i] === 0 ? 1 : polity_years[i]
    year_set.add(yr)
  }

  //Return statement
  return Array.from(year_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
}


/**
 * Creates a chronological two-cube sliding window so every `.dvcube` file is decoded at most once
 * while intermediate annual years reuse per-cube span sums.
 *
 * @param {RasterCubeKind} arg0_kind
 * @param {number[]} arg1_cube_years
 * @param {number} arg2_min_channels
 *
 * @returns {SlidingCubeWindow}
 */
export function createSlidingCubeWindow (
  arg0_kind: RasterCubeKind,
  arg1_cube_years: number[],
  arg2_min_channels: number
): SlidingCubeWindow {
  //Convert from parameters
  let cube_years = [...arg1_cube_years].sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  let kind = arg0_kind
  let min_channels = arg2_min_channels

  //Declare local instance variables
  let cursor = 0
  let next_slot: CachedCubeSlot | null = null
  let prev_slot: CachedCubeSlot | null = null

  let loadSlotAsync = async (arg0_year: number): Promise<CachedCubeSlot | null> => {
    if (prev_slot && prev_slot.year === arg0_year)
      return prev_slot
    if (next_slot && next_slot.year === arg0_year)
      return next_slot

    let cube = await loadExistingOrBuildCubeDirectAsync(kind, arg0_year, min_channels)
    if (!cube)
      return null
    return {
      cube,
      span_sums_cache: new Map(),
      year: arg0_year,
    }
  }

  let bracketYearAsync = async (arg0_year: number): Promise<SlidingCubeBracket> => {
    if (cube_years.length === 0)
      return { blend_t: 0, slot_a: null, slot_b: null }

    for (; cursor + 1 < cube_years.length && cube_years[cursor + 1] <= arg0_year;)
      cursor++

    let y0 = cube_years[cursor]
    let y1 = (cursor + 1 < cube_years.length) ? cube_years[cursor + 1] : y0

    if (arg0_year <= y0 || y0 === y1) {
      let slot_a = await loadSlotAsync(y0)
      prev_slot = slot_a
      return { blend_t: 0, slot_a, slot_b: null }
    }
    if (arg0_year >= y1) {
      let slot_a = await loadSlotAsync(y1)
      prev_slot = slot_a
      return { blend_t: 0, slot_a, slot_b: null }
    }

    let slot_a = await loadSlotAsync(y0)
    prev_slot = slot_a
    let slot_b = await loadSlotAsync(y1)
    next_slot = slot_b
    let blend_t = (arg0_year - y0)/(y1 - y0)

    if (!slot_a && slot_b)
      return { blend_t: 0, slot_a: slot_b, slot_b: null }
    if (slot_a && !slot_b)
      return { blend_t: 0, slot_a, slot_b: null }

    return { blend_t, slot_a, slot_b }
  }

  //Return statement
  return { bracketYearAsync }
}


/**
 * Evaluates and caches per-cube span sums for a geometry key and blends linearly between two bracketing cubes.
 *
 * @param {string} arg0_cache_key
 * @param {Int32Array} arg1_spans_a
 * @param {Int32Array | null} arg2_spans_b
 * @param {CachedCubeSlot} arg3_slot_a
 * @param {CachedCubeSlot | null} arg4_slot_b
 * @param {number} arg5_blend_t
 *
 * @returns {Float64Array}
 */
export function querySlidingCubeSpansCached (
  arg0_cache_key: string,
  arg1_spans_a: Int32Array,
  arg2_spans_b: Int32Array | null,
  arg3_slot_a: CachedCubeSlot,
  arg4_slot_b: CachedCubeSlot | null,
  arg5_blend_t: number
): Float64Array {
  //Convert from parameters
  let blend_t = arg5_blend_t
  let cache_key = arg0_cache_key
  let slot_a = arg3_slot_a
  let slot_b = arg4_slot_b
  let spans_a = arg1_spans_a
  let spans_b = arg2_spans_b

  //Function body
  let sums_a = slot_a.span_sums_cache.get(cache_key)
  if (!sums_a) {
    sums_a = spans_a.length > 0
      ? queryRasterCubeSpans(slot_a.cube, spans_a)
      : new Float64Array(slot_a.cube.channels)
    slot_a.span_sums_cache.set(cache_key, sums_a)
  }

  if (!slot_b || blend_t <= 0)
    return sums_a

  let sums_b = slot_b.span_sums_cache.get(cache_key)
  if (!sums_b) {
    let eff_spans_b = spans_b || spans_a
    sums_b = eff_spans_b.length > 0
      ? queryRasterCubeSpans(slot_b.cube, eff_spans_b)
      : new Float64Array(slot_b.cube.channels)
    slot_b.span_sums_cache.set(cache_key, sums_b)
  }

  let ch = Math.min(sums_a.length, sums_b.length)

  //Return statement
  return blendChannelArrays(sums_a, sums_b, blend_t, ch)
}


/**
 * Reads an existing `.dvcube` directly from disk, falling back to worker compilation only if missing or corrupt.
 *
 * @param {RasterCubeKind} arg0_kind
 * @param {number} arg1_year
 * @param {number} arg2_min_channels
 *
 * @returns {Promise<DecodedRasterCube | null>}
 */
async function loadExistingOrBuildCubeDirectAsync (
  arg0_kind: RasterCubeKind,
  arg1_year: number,
  arg2_min_channels: number
): Promise<DecodedRasterCube | null> {
  //Convert from parameters
  let kind = arg0_kind
  let min_channels = arg2_min_channels
  let year = arg1_year

  //Declare local instance variables
  let cube_path = getCubeFilePath(kind, year)

  //Function body
  if (fs.existsSync(cube_path)) {
    try {
      let decoded = decodeRasterCubeBuffer(fs.readFileSync(cube_path))
      if (decoded && decoded.channels >= min_channels)
        return decoded
    } catch {}
  }

  //Return statement
  return getOrBuildRasterCubeAsync({ kind, priority: 'low', year })
}
