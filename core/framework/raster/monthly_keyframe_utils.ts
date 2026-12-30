import { UfDate } from '../utils/uf_date.ts'
import type { ParsedDataLayer } from '../../server/layer_parser.ts'

export interface MonthlyKeyframeContext {
  activeMonthKey: string
  monthKeys: string[]
}

export interface MonthlyKeyframeStepResult {
  monthKey: string
  year: number
}

interface MonthlyKeyEntry {
  key: string
  month: number
}

let NUMERIC_MONTH_KEY_RE = /^(0?[1-9]|1[0-2])$/


/**
 * Computes the next or previous monthly keyframe `(year, monthKey)` for a monthly-resolution raster.
 * Cycles through every available month within each keyframe year, wrapping across keyframe year
 * boundaries (e.g. December 1940 <-> January 1950, December 1950 <-> January 1951) and clamping to
 * the active timeline `[minYear, maxYear]` bounds.
 *
 * @param {object} arg0_options
 * @param {number[]} arg0_options.availableKeyframes
 * @param {number} arg0_options.currentYear
 * @param {1 | -1} arg0_options.direction
 * @param {number} arg0_options.maxYear
 * @param {number} arg0_options.minYear
 * @param {string[]} arg0_options.monthKeys
 * @param {string} arg0_options.selectedMonthKey
 *
 * @returns {MonthlyKeyframeStepResult | null}
 */
export function computeMonthlyKeyframeStep (arg0_options: {
  availableKeyframes: number[]
  currentYear: number
  direction: 1 | -1
  maxYear: number
  minYear: number
  monthKeys: string[]
  selectedMonthKey: string
}): MonthlyKeyframeStepResult | null {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : ({} as any)
  let available_keyframes = Array.isArray(options.availableKeyframes) ? options.availableKeyframes : []
  let current_year = options.currentYear
  let direction = options.direction
  let max_year = options.maxYear
  let min_year = options.minYear
  let month_keys = Array.isArray(options.monthKeys) ? options.monthKeys : []
  let selected_month_key = options.selectedMonthKey

  //Declare local instance variables
  let cur_cal_year: number
  let cur_month_num: number
  let kf_years: number[]
  let month_entries: MonthlyKeyEntry[] = []
  let parsed_date = UfDate.fromFractionalYear(current_year)

  //Function body
  for (let i = 0; i < month_keys.length; i++) {
    let raw_key = month_keys[i]
    if (!NUMERIC_MONTH_KEY_RE.test(raw_key))
      continue
    let m_num = parseInt(raw_key, 10)
    if (m_num >= 1 && m_num <= 12)
      month_entries.push({ key: raw_key, month: m_num })
  }
  month_entries.sort((arg0_a, arg1_b) => arg0_a.month - arg1_b.month)

  if (month_entries.length === 0)
    return null

  let makeStep = function (
    arg0_year: number,
    arg1_entry: MonthlyKeyEntry
  ): MonthlyKeyframeStepResult | null {
    let target_yr = arg0_year === 0 ? 1 : arg0_year
    let frac = UfDate.toFractionalYear({ day: 1, month: arg1_entry.month, year: target_yr })
    if (Math.abs(frac) < 0.001)
      frac = 1
    if (frac < min_year - 1e-6 || frac > max_year + 1e-6)
      return null

    let clamped = Math.max(min_year, Math.min(max_year, frac))
    if (Math.abs(clamped) < 0.001)
      clamped = 1

    //Return statement
    return { monthKey: arg1_entry.key, year: clamped }
  }

  let kf_year_set = new Set<number>()
  for (let i = 0; i < available_keyframes.length; i++) {
    let raw_yr = Math.trunc(available_keyframes[i])
    if (Number.isFinite(raw_yr))
      kf_year_set.add(raw_yr === 0 ? 1 : raw_yr)
  }
  kf_years = Array.from(kf_year_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  cur_cal_year = parsed_date.year === 0 ? 1 : parsed_date.year
  cur_month_num = NUMERIC_MONTH_KEY_RE.test(selected_month_key)
    ? parseInt(selected_month_key, 10)
    : parsed_date.month
  if (!Number.isFinite(cur_month_num) || cur_month_num < 1 || cur_month_num > 12)
    cur_month_num = Math.max(1, Math.min(12, parsed_date.month || 1))

  if (kf_years.length > 0) {
    let exact_idx = kf_years.indexOf(cur_cal_year)

    if (direction === 1) {
      if (exact_idx !== -1) {
        for (let i = 0; i < month_entries.length; i++) {
          if (month_entries[i].month > cur_month_num) {
            let step = makeStep(cur_cal_year, month_entries[i])
            if (step)
              return step
          }
        }
        for (let i = exact_idx + 1; i < kf_years.length; i++) {
          for (let x = 0; x < month_entries.length; x++) {
            let step = makeStep(kf_years[i], month_entries[x])
            if (step)
              return step
          }
        }
        return null
      }

      for (let i = 0; i < kf_years.length; i++) {
        if (kf_years[i] > cur_cal_year) {
          for (let x = 0; x < month_entries.length; x++) {
            let step = makeStep(kf_years[i], month_entries[x])
            if (step)
              return step
          }
        }
      }

      //Return statement
      return null
    }

    if (exact_idx !== -1) {
      for (let i = month_entries.length - 1; i >= 0; i--) {
        if (month_entries[i].month < cur_month_num) {
          let step = makeStep(cur_cal_year, month_entries[i])
          if (step)
            return step
        }
      }
      for (let i = exact_idx - 1; i >= 0; i--) {
        for (let x = month_entries.length - 1; x >= 0; x--) {
          let step = makeStep(kf_years[i], month_entries[x])
          if (step)
            return step
        }
      }
      return null
    }

    for (let i = kf_years.length - 1; i >= 0; i--) {
      if (kf_years[i] < cur_cal_year) {
        for (let x = month_entries.length - 1; x >= 0; x--) {
          let step = makeStep(kf_years[i], month_entries[x])
          if (step)
            return step
        }
      }
    }

    //Return statement
    return null
  }

  //Fallback when no keyframe year list is present: step calendar year-by-year skipping year 0
  if (direction === 1) {
    for (let i = 0; i < month_entries.length; i++) {
      if (month_entries[i].month > cur_month_num) {
        let step = makeStep(cur_cal_year, month_entries[i])
        if (step)
          return step
      }
    }
    let next_yr = cur_cal_year === -1 ? 1 : cur_cal_year + 1

    //Return statement
    return makeStep(next_yr, month_entries[0])
  }

  for (let i = month_entries.length - 1; i >= 0; i--) {
    if (month_entries[i].month < cur_month_num) {
      let step = makeStep(cur_cal_year, month_entries[i])
      if (step)
        return step
    }
  }
  let prev_yr = cur_cal_year === 1 ? -1 : cur_cal_year - 1

  //Return statement
  return makeStep(prev_yr, month_entries[month_entries.length - 1])
}


/**
 * Extracts chronologically sorted numeric month option keys (e.g. `01`..`12`) from a layer's
 * `variable_selectors.month` definition. Returns an empty array for non-monthly layers.
 *
 * @param {ParsedDataLayer | null | undefined} arg0_layer
 *
 * @returns {string[]}
 */
export function getNumericMonthOptionKeys (
  arg0_layer: ParsedDataLayer | null | undefined
): string[] {
  //Convert from parameters
  let layer = arg0_layer

  //Guard clauses
  if (!layer || !layer.variable_selectors || !layer.variable_selectors.month || !layer.variable_selectors.month.options)
    return []

  //Declare local instance variables
  let numeric_keys: string[] = []
  let raw_keys = Object.keys(layer.variable_selectors.month.options)

  //Function body
  for (let i = 0; i < raw_keys.length; i++) {
    if (NUMERIC_MONTH_KEY_RE.test(raw_keys[i]))
      numeric_keys.push(raw_keys[i])
  }
  if (numeric_keys.length < 2)
    return []

  numeric_keys.sort((arg0_a, arg1_b) => parseInt(arg0_a, 10) - parseInt(arg1_b, 10))

  //Return statement
  return numeric_keys
}


/**
 * Returns whether the resolved `effective_selectors` for a layer represent a single specific numeric
 * month (e.g. `01`..`12`) rather than `annual` or a multi-month selection.
 *
 * @param {ParsedDataLayer | null | undefined} arg0_layer
 * @param {Record<string, string | string[]>} arg1_effective_selectors
 *
 * @returns {boolean}
 */
export function isSpecificMonthSelectorActive (
  arg0_layer: ParsedDataLayer | null | undefined,
  arg1_effective_selectors: Record<string, string | string[]>
): boolean {
  //Convert from parameters
  let effective_selectors = (arg1_effective_selectors) ? arg1_effective_selectors : {}
  let layer = arg0_layer

  //Declare local instance variables
  let month_keys = getNumericMonthOptionKeys(layer)
  let raw_month = effective_selectors.month
  let single_key: string | null = null

  //Guard clauses
  if (month_keys.length < 2)
    return false

  //Function body
  if (Array.isArray(raw_month)) {
    if (raw_month.length === 1)
      single_key = raw_month[0]
  } else if (typeof raw_month === 'string' && raw_month.length > 0) {
    single_key = raw_month
  }

  //Return statement
  return Boolean(single_key && month_keys.includes(single_key))
}


/**
 * Resolves the active monthly keyframe context for `TimelineBar` keyframe stepping.
 * Returns a context when the active layer is a monthly-resolution raster and a specific month
 * (either via `sync_month_with_timeline` or explicit manual month selection) is active rather than
 * `annual`. Returns `null` when standard annual keyframe stepping should be used.
 *
 * @param {object} arg0_options
 * @param {ParsedDataLayer | null | undefined} arg0_options.activeLayer
 * @param {Record<string, string | string[]>} arg0_options.activeVariableSelectors
 * @param {boolean} [arg0_options.isManualRasterActive=false]
 * @param {boolean} arg0_options.syncMonthWithTimeline
 * @param {number} arg0_options.timelineYear
 *
 * @returns {MonthlyKeyframeContext | null}
 */
export function resolveActiveMonthlyKeyframeContext (arg0_options: {
  activeLayer: ParsedDataLayer | null | undefined
  activeVariableSelectors: Record<string, string | string[]>
  isManualRasterActive?: boolean
  syncMonthWithTimeline: boolean
  timelineYear: number
}): MonthlyKeyframeContext | null {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : ({} as any)
  let active_layer = options.activeLayer
  let active_selectors = (options.activeVariableSelectors) ? options.activeVariableSelectors : {}
  let is_manual_raster_active = Boolean(options.isManualRasterActive)
  let sync_month_with_timeline = Boolean(options.syncMonthWithTimeline)
  let timeline_year = options.timelineYear

  //Guard clauses
  if (is_manual_raster_active || !active_layer)
    return null

  //Declare local instance variables
  let month_keys = getNumericMonthOptionKeys(active_layer)

  //Guard clauses
  if (month_keys.length < 2)
    return null

  //Function body
  if (sync_month_with_timeline && active_layer.sync_month_with_timeline) {
    let parsed_date = UfDate.fromFractionalYear(timeline_year)
    let matched_key = month_keys.find((arg0_k) => parseInt(arg0_k, 10) === parsed_date.month)
    let fallback_key = String(Math.max(1, Math.min(12, parsed_date.month || 1))).padStart(2, '0')

    //Return statement
    return {
      activeMonthKey: matched_key || fallback_key,
      monthKeys: month_keys,
    }
  }

  let sel_opts = active_layer.variable_selectors?.month?.options || {}
  let raw_val = active_selectors.month
  let selected_vals: string[] = []

  if (Array.isArray(raw_val)) {
    selected_vals = raw_val.filter((arg0_v) => Boolean(sel_opts[arg0_v]))
  } else if (typeof raw_val === 'string' && sel_opts[raw_val]) {
    selected_vals = [raw_val]
  }
  if (selected_vals.length === 0) {
    if (sel_opts.annual)
      selected_vals = ['annual']
    else if (month_keys.length > 0)
      selected_vals = [month_keys[0]]
  }

  if (selected_vals.length !== 1 || !month_keys.includes(selected_vals[0]))
    return null

  //Return statement
  return {
    activeMonthKey: selected_vals[0],
    monthKeys: month_keys,
  }
}


/**
 * Returns the exact keyframe year when a monthly-resolution raster is displaying a specific month
 * (`01`..`12`) and the calendar year of `arg2_timeline_year` exists directly in `arg3_available_years`.
 * Prevents monthly dates (e.g. `1 December 1950AD`) from blending 91,5% toward `1951` or snapping to
 * `1951` when the exact `1950` monthly raster exists.
 *
 * @param {ParsedDataLayer | null | undefined} arg0_layer
 * @param {Record<string, string | string[]>} arg1_effective_selectors
 * @param {number} arg2_timeline_year
 * @param {number[]} arg3_available_years
 *
 * @returns {number | null}
 */
export function resolveMonthlyExactKeyframeYear (
  arg0_layer: ParsedDataLayer | null | undefined,
  arg1_effective_selectors: Record<string, string | string[]>,
  arg2_timeline_year: number,
  arg3_available_years: number[]
): number | null {
  //Convert from parameters
  let available_years = Array.isArray(arg3_available_years) ? arg3_available_years : []
  let effective_selectors = arg1_effective_selectors
  let layer = arg0_layer
  let timeline_year = arg2_timeline_year

  //Guard clauses
  if (available_years.length === 0 || !isSpecificMonthSelectorActive(layer, effective_selectors))
    return null

  //Declare local instance variables
  let parsed_date = UfDate.fromFractionalYear(timeline_year)
  let cal_year = parsed_date.year === 0 ? 1 : parsed_date.year

  //Function body
  for (let i = 0; i < available_years.length; i++) {
    let cur_yr = available_years[i] === 0 ? 1 : available_years[i]
    if (cur_yr === cal_year)
      return available_years[i]
    if (cur_yr > cal_year)
      break
  }

  //Return statement
  return null
}
