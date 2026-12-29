/**
 * Historical Top-N eviction tracker and trajectory extractor for Overlay Graph line charts
 * (`economy`, `population`, and step-wise `area`).
 *
 * Precomputes compact per-frame Top-50 entity rankings once on cache load so any polity
 * that held a Top-N position inside the currently visible `[window_start, current_year]`
 * window and was subsequently evicted (either dissolved or overtaken) is retained as a
 * label-free dotted past-data curve in O(1) amortised time per frame.
 *
 * @module core/framework/overlay_graph/overlay_graph_evicted
 */

import type { OverlayGraphPolityFrame } from '../../server/overlay_graph_cache_types.ts'
import type {
  IndexedPolitySeries,
  OverlayLinePoint,
  OverlayLineSeries,
} from './overlay_graph_client.ts'

export type OverlayLineMetric = 'area' | 'gdp' | 'pop'

export interface EvictedTopIndex {
  top_area: Int32Array[]
  top_gdp: Int32Array[]
  top_pop: Int32Array[]
  window_cache: Map<string, Int32Array>
}

export interface LivePolityMetricEntry {
  color: string
  name: string
  val: number
}

let MAX_TRACKED_TOP = 50
let MAX_WINDOW_CACHE_ENTRIES = 24


/**
 * Precomputes compact per-frame Top-50 descending entity-index rankings for GDP, Population,
 * and Area across all prebaked polity frames so evicted-polity lookups execute in sub-millisecond time.
 *
 * @param {OverlayGraphPolityFrame[]} arg0_frames
 *
 * @returns {EvictedTopIndex}
 */
export function buildEvictedTopIndex (
  arg0_frames: OverlayGraphPolityFrame[]
): EvictedTopIndex {
  //Convert from parameters
  let frames = arg0_frames

  //Declare local instance variables
  let n_frames = frames.length
  let top_area: Int32Array[] = new Array(n_frames)
  let top_gdp: Int32Array[] = new Array(n_frames)
  let top_pop: Int32Array[] = new Array(n_frames)

  //Function body
  for (let f = 0; f < n_frames; f++) {
    let fr = frames[f]
    top_gdp[f] = extractFrameTopEntities(fr.e, fr.g, MAX_TRACKED_TOP)
    top_pop[f] = extractFrameTopEntities(fr.e, fr.p, MAX_TRACKED_TOP)
    top_area[f] = fr.a ? extractFrameTopEntities(fr.e, fr.a, MAX_TRACKED_TOP) : new Int32Array(0)
  }

  //Return statement
  return {
    top_area,
    top_gdp,
    top_pop,
    window_cache: new Map(),
  }
}


/**
 * Builds label-free dotted line series for all polities that occupied a Top-`limit` slot
 * inside `[window_start, current_year]` but are no longer in the current Top-`limit`.
 *
 * @param {IndexedPolitySeries[]} arg0_series_by_entity
 * @param {number[]} arg1_pol_years
 * @param {EvictedTopIndex} arg2_evicted_index
 * @param {Set<number>} arg3_active_top_set
 * @param {Map<number, LivePolityMetricEntry>} arg4_live_metric_map
 * @param {number} arg5_window_start
 * @param {number} arg6_current_year
 * @param {number} arg7_limit
 * @param {OverlayLineMetric} arg8_metric
 *
 * @returns {OverlayLineSeries[]}
 */
export function buildEvictedLineSeries (
  arg0_series_by_entity: IndexedPolitySeries[],
  arg1_pol_years: number[],
  arg2_evicted_index: EvictedTopIndex,
  arg3_active_top_set: Set<number>,
  arg4_live_metric_map: Map<number, LivePolityMetricEntry>,
  arg5_window_start: number,
  arg6_current_year: number,
  arg7_limit: number,
  arg8_metric: OverlayLineMetric
): OverlayLineSeries[] {
  //Convert from parameters
  let active_top_set = arg3_active_top_set
  let current_year = arg6_current_year
  let evicted_index = arg2_evicted_index
  let limit = Math.max(1, Math.min(MAX_TRACKED_TOP, Math.round(arg7_limit)))
  let live_metric_map = arg4_live_metric_map
  let metric = arg8_metric
  let pol_years = arg1_pol_years
  let series_by_entity = arg0_series_by_entity
  let window_start = arg5_window_start

  //Guard clauses
  if (pol_years.length === 0 || current_year <= pol_years[0])
    return []

  //Declare local instance variables
  let hist_entities = collectHistoricalTopEntities(
    evicted_index,
    pol_years,
    window_start,
    current_year,
    limit,
    metric
  )
  let out: OverlayLineSeries[] = []

  //Function body
  for (let i = 0; i < hist_entities.length; i++) {
    let eidx = hist_entities[i]
    if (active_top_set.has(eidx))
      continue

    let ser = series_by_entity[eidx]
    if (!ser || ser.frame_indices.length === 0)
      continue

    let live = live_metric_map.get(eidx)
    let is_live = Boolean(live && live.val > 0)
    let extracted = extractEvictedPolityPoints(
      ser,
      pol_years,
      window_start,
      current_year,
      is_live ? live!.val : null,
      metric
    )
    if (!extracted || extracted.points.length < 2)
      continue

    let colour = is_live
      ? live!.color
      : (ser.color_overrides?.get(extracted.last_frame_idx) || ser.default_color)
    let end_val = extracted.points[extracted.points.length - 1].v

    out.push({
      color: colour,
      current_value: end_val,
      entity_idx: eidx,
      evicted: true,
      full_name: ser.default_name,
      points: extracted.points,
      rank: 0,
      short_name: '',
    })
  }

  //Return statement
  return out
}


/**
 * Collects the deduplicated set of entity indices that held a Top-`limit` rank at any frame
 * overlapping `[window_start, current_year]`, cached by `(metric, limit, f_start, f_end)`.
 *
 * @param {EvictedTopIndex} arg0_index
 * @param {number[]} arg1_pol_years
 * @param {number} arg2_window_start
 * @param {number} arg3_current_year
 * @param {number} arg4_limit
 * @param {OverlayLineMetric} arg5_metric
 *
 * @returns {Int32Array}
 */
function collectHistoricalTopEntities (
  arg0_index: EvictedTopIndex,
  arg1_pol_years: number[],
  arg2_window_start: number,
  arg3_current_year: number,
  arg4_limit: number,
  arg5_metric: OverlayLineMetric
): Int32Array {
  //Convert from parameters
  let current_year = arg3_current_year
  let index = arg0_index
  let limit = arg4_limit
  let metric = arg5_metric
  let pol_years = arg1_pol_years
  let window_start = arg2_window_start

  //Declare local instance variables
  let n = pol_years.length

  //Guard clauses
  if (n === 0)
    return new Int32Array(0)

  //Function body
  //Lower bound: first frame index with pol_years[idx] >= window_start
  let lo = 0
  let hi = n
  for (let iter = 0; iter < 32 && lo < hi; iter++) {
    let mid = (lo + hi) >> 1
    if (pol_years[mid] < window_start)
      lo = mid + 1
    else
      hi = mid
  }
  let f_start = lo > 0 ? lo - 1 : 0

  //Upper bound - 1: last frame index with pol_years[idx] <= current_year
  let u_lo = 0
  let u_hi = n
  for (let iter = 0; iter < 32 && u_lo < u_hi; iter++) {
    let mid = (u_lo + u_hi) >> 1
    if (pol_years[mid] <= current_year)
      u_lo = mid + 1
    else
      u_hi = mid
  }
  let f_end = u_lo - 1

  if (f_end < f_start)
    return new Int32Array(0)

  let cache_key = `${metric}|${limit}|${f_start}|${f_end}`
  let cached = index.window_cache.get(cache_key)
  if (cached)
    return cached

  let table = metric === 'gdp'
    ? index.top_gdp
    : (metric === 'area' ? index.top_area : index.top_pop)
  let seen = new Set<number>()

  for (let f = f_start; f <= f_end; f++) {
    let top_arr = table[f]
    let take = Math.min(limit, top_arr.length)
    for (let j = 0; j < take; j++)
      seen.add(top_arr[j])
  }

  let res = Int32Array.from(seen)
  if (index.window_cache.size >= MAX_WINDOW_CACHE_ENTRIES) {
    let oldest = index.window_cache.keys().next().value
    if (oldest !== undefined)
      index.window_cache.delete(oldest)
  }
  index.window_cache.set(cache_key, res)

  //Return statement
  return res
}


/**
 * Extracts visible historical curve points inside `[window_start, current_year]` for an evicted
 * polity, extending cleanly to `current_year` when still extant or to its seamless dissolution boundary
 * when dissolved so the solid-to-dotted eviction transition never snaps backward.
 *
 * @param {IndexedPolitySeries} arg0_series
 * @param {number[]} arg1_all_years
 * @param {number} arg2_window_start
 * @param {number} arg3_current_year
 * @param {number | null} arg4_live_val
 * @param {OverlayLineMetric} arg5_metric
 *
 * @returns {{ last_frame_idx: number; points: OverlayLinePoint[] } | null}
 */
function extractEvictedPolityPoints (
  arg0_series: IndexedPolitySeries,
  arg1_all_years: number[],
  arg2_window_start: number,
  arg3_current_year: number,
  arg4_live_val: number | null,
  arg5_metric: OverlayLineMetric
): { last_frame_idx: number; points: OverlayLinePoint[] } | null {
  //Convert from parameters
  let all_years = arg1_all_years
  let current_year = arg3_current_year
  let live_val = arg4_live_val
  let metric = arg5_metric
  let series = arg0_series
  let window_start = arg2_window_start

  //Declare local instance variables
  let f_indices = series.frame_indices
  let last_frame_idx = -1
  let last_pos_k = -1
  let n = f_indices.length
  let pts: OverlayLinePoint[] = []
  let values = metric === 'gdp' ? series.gdp : (metric === 'area' ? series.area : series.pop)

  //Guard clauses
  if (n === 0)
    return null

  //Function body
  let lo = 0
  let hi = n
  for (let iter = 0; iter < 32 && lo < hi; iter++) {
    let mid = (lo + hi) >> 1
    if (all_years[f_indices[mid]] < window_start)
      lo = mid + 1
    else
      hi = mid
  }
  let start_idx = Math.max(0, lo - 1)

  for (let k = start_idx; k < n; k++) {
    let f_idx = f_indices[k]
    let yr = all_years[f_idx]
    if (yr >= current_year)
      break
    let v = values[k]
    if (v <= 0)
      continue

    last_frame_idx = f_idx
    last_pos_k = k

    if (yr < window_start) {
      if (metric === 'area') {
        let next_global_yr = (f_idx + 1 < all_years.length) ? all_years[f_idx + 1] : Infinity
        if (next_global_yr > window_start)
          pts.push({ v, y: window_start })
      } else if (k + 1 < n) {
        let next_yr = all_years[f_indices[k + 1]]
        let next_v = values[k + 1]
        if (next_yr > window_start && next_v > 0) {
          let frac = (window_start - yr)/(next_yr - yr)
          pts.push({ v: v + (next_v - v)*frac, y: window_start })
        }
      } else if (live_val !== null && live_val > 0 && current_year > window_start) {
        let frac = (window_start - yr)/(current_year - yr)
        pts.push({ v: v + (live_val - v)*frac, y: window_start })
      }
    } else {
      pts.push({ v, y: yr })
    }
  }

  if (live_val !== null && live_val > 0) {
    if (pts.length === 0 || pts[pts.length - 1].y < current_year - 1e-4)
      pts.push({ v: live_val, y: current_year })
    else
      pts[pts.length - 1] = { v: live_val, y: current_year }
  } else if (last_pos_k >= 0 && last_frame_idx >= 0) {
    //Extend dissolved polity cleanly to the exact step/midpoint eviction boundary so it never snaps back
    let last_yr = all_years[last_frame_idx]
    let last_v = values[last_pos_k]
    let next_global_yr = (last_frame_idx + 1 < all_years.length) ? all_years[last_frame_idx + 1] : last_yr
    let end_yr = metric === 'area'
      ? Math.min(current_year, next_global_yr)
      : Math.min(current_year, last_yr + 0.5*(next_global_yr - last_yr))

    if (end_yr > window_start && (pts.length === 0 || end_yr > pts[pts.length - 1].y + 1e-4)) {
      if (pts.length === 0 && last_yr < window_start)
        pts.push({ v: last_v, y: window_start })
      pts.push({ v: last_v, y: end_yr })
    }
  }

  if (pts.length < 2 || last_frame_idx < 0)
    return null

  //Return statement
  return { last_frame_idx, points: pts }
}


/**
 * Extracts the Top-`arg2_limit` entity indices sorted descending by positive values in `arg1_vals`.
 *
 * @param {number[]} arg0_entities
 * @param {number[]} arg1_vals
 * @param {number} arg2_limit
 *
 * @returns {Int32Array}
 */
function extractFrameTopEntities (
  arg0_entities: number[],
  arg1_vals: number[],
  arg2_limit: number
): Int32Array {
  //Convert from parameters
  let entities = arg0_entities
  let limit = arg2_limit
  let vals = arg1_vals

  //Declare local instance variables
  let pairs: Array<{ e: number; v: number }> = []

  //Function body
  for (let i = 0; i < entities.length; i++) {
    let v = vals[i] || 0
    if (v > 0)
      pairs.push({ e: entities[i], v })
  }
  if (pairs.length === 0)
    return new Int32Array(0)

  pairs.sort((arg0_a, arg1_b) => arg1_b.v - arg0_a.v)
  let take = Math.min(limit, pairs.length)
  let out = new Int32Array(take)
  for (let i = 0; i < take; i++)
    out[i] = pairs[i].e

  //Return statement
  return out
}
