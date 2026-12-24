/**
 * Client-side continental fallback indexer, smooth sub-year interpolator, and visibility-rule
 * evaluator for Overlay Graph periods without extant polities (strictly excluding Antarctica).
 *
 * @module core/framework/overlay_graph/overlay_graph_continents
 */

import type { OverlayGraphWorldIndicatorMode } from '../geopng/types.ts'
import type { OverlayGraphWorldTotalsCache } from '../../server/overlay_graph_cache_types.ts'

export interface IndexedContinentSeries {
  color: string
  continent_idx: number
  gdp: Float64Array
  gini: Float32Array
  id: string
  name: string
  pop: Float64Array
}

export interface ActiveContinentSnapshot {
  color: string
  continent_idx: number
  gdp: number
  gini: number
  id: string
  name: string
  pop: number
}

export interface ContinentLinePoint {
  v: number
  y: number
}


/**
 * Builds typed-array continent series from prebaked world totals, strictly excluding Antarctica.
 *
 * @param {OverlayGraphWorldTotalsCache | undefined} arg0_totals
 *
 * @returns {{ series: IndexedContinentSeries[]; years: number[] }}
 */
export function buildIndexedContinentSeries (
  arg0_totals: OverlayGraphWorldTotalsCache | undefined
): { series: IndexedContinentSeries[]; years: number[] } {
  //Convert from parameters
  let totals = arg0_totals

  //Guard clauses
  if (!totals || !Array.isArray(totals.years) || totals.years.length === 0 || !Array.isArray(totals.continents))
    return { series: [], years: [] }

  //Declare local instance variables
  let n_years = totals.years.length
  let series: IndexedContinentSeries[] = []

  //Function body
  for (let i = 0; i < totals.continents.length; i++) {
    let raw = totals.continents[i]
    let id = String(raw?.id || '').toLowerCase().trim()
    let name = String(raw?.n || id).trim()
    if (!id || id === 'antarctica' || name.toLowerCase() === 'antarctica')
      continue

    let gdp_arr = new Float64Array(n_years)
    let gini_arr = new Float32Array(n_years)
    let pop_arr = new Float64Array(n_years)
    for (let x = 0; x < n_years; x++) {
      gdp_arr[x] = Number(raw.g?.[x] || 0)
      pop_arr[x] = Number(raw.p?.[x] || 0)
      gini_arr[x] = raw.i?.[x] !== undefined ? Number(raw.i[x]) : -1
    }

    series.push({
      color: String(raw.c || '#c82828'),
      continent_idx: series.length,
      gdp: gdp_arr,
      gini: gini_arr,
      id,
      name,
      pop: pop_arr,
    })
  }

  //Return statement
  return {
    series,
    years: totals.years,
  }
}


/**
 * Extracts a continent's historical curve points within `[window_start, current_year]` plus its interpolated tip.
 *
 * @param {IndexedContinentSeries} arg0_series
 * @param {number[]} arg1_years
 * @param {number} arg2_window_start
 * @param {number} arg3_current_year
 * @param {number} arg4_current_val
 * @param {'gdp' | 'pop'} arg5_metric
 *
 * @returns {ContinentLinePoint[]}
 */
export function extractContinentLinePoints (
  arg0_series: IndexedContinentSeries,
  arg1_years: number[],
  arg2_window_start: number,
  arg3_current_year: number,
  arg4_current_val: number,
  arg5_metric: 'gdp' | 'pop'
): ContinentLinePoint[] {
  //Convert from parameters
  let current_val = arg4_current_val
  let current_year = arg3_current_year
  let metric = arg5_metric
  let series = arg0_series
  let window_start = arg2_window_start
  let years = arg1_years

  //Declare local instance variables
  let n = years.length
  let pts: ContinentLinePoint[] = []
  let values = metric === 'gdp' ? series.gdp : series.pop

  //Guard clauses
  if (n === 0)
    return [{ v: current_val, y: current_year }]

  //Function body
  let lo = 0
  let hi = n
  for (let i = 0; i < 32 && lo < hi; i++) {
    let mid = (lo + hi) >> 1
    if (years[mid] < window_start)
      lo = mid + 1
    else
      hi = mid
  }
  let start_idx = Math.max(0, lo - 1)

  for (let i = start_idx; i < n; i++) {
    let yr = years[i]
    if (yr >= current_year)
      break
    let v = values[i]
    if (v > 0) {
      if (yr < window_start && i + 1 < n) {
        let next_yr = years[i + 1]
        let next_v = values[i + 1]
        if (next_yr > window_start && next_v > 0) {
          let frac = (window_start - yr)/(next_yr - yr)
          pts.push({ v: v + (next_v - v)*frac, y: window_start })
        }
      } else if (yr >= window_start) {
        pts.push({ v, y: yr })
      }
    }
  }

  if (pts.length === 0 || pts[pts.length - 1].y < current_year - 1e-4)
    pts.push({ v: current_val, y: current_year })
  else
    pts[pts.length - 1] = { v: current_val, y: current_year }

  //Return statement
  return pts
}


/**
 * Determines whether continental distribution fallback is permitted when no extant polities exist,
 * respecting temporal visibility overrides (`Once Polities Exist`, `Display After Date`, and `Hidden`).
 *
 * @param {OverlayGraphWorldIndicatorMode | undefined} arg0_mode
 * @param {number | null | undefined} arg1_after_year
 * @param {number} arg2_current_year
 * @param {OverlayGraphWorldIndicatorMode} arg3_default_mode
 *
 * @returns {boolean}
 */
export function isContinentFallbackAllowed (
  arg0_mode: OverlayGraphWorldIndicatorMode | undefined,
  arg1_after_year: number | null | undefined,
  arg2_current_year: number,
  arg3_default_mode: OverlayGraphWorldIndicatorMode
): boolean {
  //Convert from parameters
  let after_year = arg1_after_year
  let current_year = arg2_current_year
  let mode = arg0_mode || arg3_default_mode

  //Function body
  if (mode === 'first_polities' || mode === 'off')
    return false
  if (mode === 'after_year')
    return after_year === null || after_year === undefined || current_year >= after_year

  //Return statement
  return true
}


/**
 * Samples and smoothly interpolates all inhabited continents at fractional year `arg2_year`.
 *
 * @param {IndexedContinentSeries[]} arg0_series
 * @param {number[]} arg1_years
 * @param {number} arg2_year
 * @param {Record<string, string>} [arg3_localized_names]
 *
 * @returns {ActiveContinentSnapshot[]}
 */
export function sampleContinentsAtYear (
  arg0_series: IndexedContinentSeries[],
  arg1_years: number[],
  arg2_year: number,
  arg3_localized_names?: Record<string, string>
): ActiveContinentSnapshot[] {
  //Convert from parameters
  let localized_names = arg3_localized_names
  let series = arg0_series
  let year = arg2_year
  let years = arg1_years

  //Guard clauses
  if (series.length === 0 || years.length === 0)
    return []

  //Declare local instance variables
  let bracket = bracketContinentYearIndex(years, year)
  let out: ActiveContinentSnapshot[] = []

  //Guard clauses
  if (bracket.i0 < 0)
    return out

  //Function body
  let i0 = bracket.i0
  let i1 = bracket.i1
  let t = bracket.t
  let inv_t = 1 - t

  for (let i = 0; i < series.length; i++) {
    let ser = series[i]
    let g0 = ser.gdp[i0] || 0
    let g1 = ser.gdp[i1] || 0
    let p0 = ser.pop[i0] || 0
    let p1 = ser.pop[i1] || 0
    let gi0 = ser.gini[i0]
    let gi1 = ser.gini[i1]
    let gini_val = (gi0 >= 0 && gi1 >= 0)
      ? (gi0*inv_t + gi1*t)
      : (gi0 >= 0 ? gi0 : gi1)

    out.push({
      color: ser.color,
      continent_idx: ser.continent_idx,
      gdp: g0*inv_t + g1*t,
      gini: gini_val,
      id: ser.id,
      name: (localized_names && localized_names[ser.id]) ? localized_names[ser.id] : ser.name,
      pop: p0*inv_t + p1*t,
    })
  }

  //Return statement
  return out
}


/**
 * Binary-searches sorted ascending continent keyframe years for bracketing indices and blend ratio.
 *
 * @param {number[]} arg0_years
 * @param {number} arg1_target_year
 *
 * @returns {{ i0: number; i1: number; t: number }}
 */
function bracketContinentYearIndex (
  arg0_years: number[],
  arg1_target_year: number
): { i0: number; i1: number; t: number } {
  //Convert from parameters
  let target = arg1_target_year
  let years = arg0_years

  //Declare local instance variables
  let n = years.length

  //Guard clauses
  if (n === 0)
    return { i0: -1, i1: -1, t: 0 }
  if (n === 1 || target <= years[0])
    return { i0: 0, i1: 0, t: 0 }
  if (target >= years[n - 1])
    return { i0: n - 1, i1: n - 1, t: 0 }

  //Function body
  let lo = 0
  let hi = n - 1
  for (let i = 0; i < 32 && lo + 1 < hi; i++) {
    let mid = (lo + hi) >> 1
    if (years[mid] <= target)
      lo = mid
    else
      hi = mid
  }

  let y0 = years[lo]
  let y1 = years[hi]
  let t = y1 > y0 ? (target - y0)/(y1 - y0) : 0

  //Return statement
  return { i0: lo, i1: hi, t }
}
