import type { TimelineMilestone } from '@framework/utils/uf_date.ts'

export interface CustomSpeedIncrement {
  days: number
  months: number
  years: number
}

export type PlaybackSpeedMode = 'preset' | 'custom'

export let DEFAULT_CUSTOM_SPEED_INCREMENT: CustomSpeedIncrement = {
  days: 0,
  months: 0,
  years: 0,
}

export let MAX_PLAYBACK_SPEED = 100
export let MIN_PLAYBACK_SPEED = 0.001

export let SPEED_PRESET_OPTIONS: number[] = [0.5, 1, 2, 5, 10]


/**
 * Builds the ascending sorted list of playback speed buttons, merging the active custom numeric
 * multiplier (when distinct from built-in presets) alongside `SPEED_PRESET_OPTIONS`.
 *
 * @param {number} arg0_active_speed
 *
 * @returns {number[]}
 */
export function buildSortedPlaybackSpeedOptions (arg0_active_speed: number): number[] {
  //Convert from parameters
  let active_speed = arg0_active_speed

  //Declare local instance variables
  let normalised = normaliseCustomPlaybackSpeed(active_speed)
  let options = SPEED_PRESET_OPTIONS.slice()

  //Function body
  if (normalised !== null) {
    let already_present = options.some((arg0_spd) => Math.abs(arg0_spd - normalised) < 1e-6)
    if (!already_present)
      options.push(normalised)
  }
  options.sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  //Return statement
  return options
}


/**
 * Computes linear calendar years advanced per real second for a custom Day / Month / Year increment.
 *
 * @param {CustomSpeedIncrement} arg0_inc
 *
 * @returns {number}
 */
export function computeCustomIncrementYearsPerSec (arg0_inc: CustomSpeedIncrement): number {
  //Convert from parameters
  let inc = arg0_inc

  //Declare local instance variables
  let days = (Number.isFinite(inc.days) && inc.days > 0) ? inc.days : 0
  let months = (Number.isFinite(inc.months) && inc.months > 0) ? inc.months : 0
  let years = (Number.isFinite(inc.years) && inc.years > 0) ? inc.years : 0

  //Return statement
  return years + months/12 + days/365.2425
}


/**
 * Computes an equivalent multiplier speed for downstream data hooks so sub-annual custom speeds
 * preserve day/month precision (`<= 0.1`) while multi-year custom speeds unlock annual fast-path playback.
 *
 * @param {PlaybackSpeedMode} arg0_mode
 * @param {number} arg1_preset_speed
 * @param {CustomSpeedIncrement} arg2_custom_inc
 *
 * @returns {number}
 */
export function computeEffectivePlaybackSpeed (
  arg0_mode: PlaybackSpeedMode,
  arg1_preset_speed: number,
  arg2_custom_inc: CustomSpeedIncrement
): number {
  //Convert from parameters
  let custom_inc = arg2_custom_inc
  let mode = arg0_mode
  let preset_speed = arg1_preset_speed

  //Guard clauses
  if (mode !== 'custom')
    return preset_speed

  //Declare local instance variables
  let custom_yps = computeCustomIncrementYearsPerSec(custom_inc)

  //Guard clauses
  if (custom_yps <= 0)
    return preset_speed

  //Return statement
  if (custom_yps < 1)
    return Math.min(0.1, Math.max(0.01, custom_yps*0.1))
  return Math.max(0.25, Math.min(100, custom_yps/14))
}


/**
 * Computes the instantaneous calendar years advanced per second for a preset speed multiplier
 * on the active logarithmic milestone segment containing `arg0_year`.
 *
 * @param {number} arg0_year
 * @param {number} arg1_speed
 * @param {TimelineMilestone[]} arg2_milestones
 *
 * @returns {number}
 */
export function computeSegmentYearsPerSec (
  arg0_year: number,
  arg1_speed: number,
  arg2_milestones: TimelineMilestone[]
): number {
  //Convert from parameters
  let milestones = arg2_milestones
  let speed = arg1_speed
  let year = arg0_year === 0 ? 1 : arg0_year

  //Guard clauses
  if (!milestones || milestones.length < 2)
    return 0

  //Declare local instance variables
  let seg_idx = milestones.length - 2

  //Function body
  for (let i = 0; i < milestones.length - 1; i++) {
    let m_curr = milestones[i]
    let m_next = milestones[i + 1]
    if (year < m_next.year || i === milestones.length - 2) {
      if (year >= m_curr.year || i === 0) {
        seg_idx = i
        break
      }
    }
  }

  let m0 = milestones[seg_idx]
  let m1 = milestones[seg_idx + 1]
  let pos_span = m1.pos - m0.pos
  if (pos_span <= 0)
    return 0

  let years_span = m1.year - m0.year

  //Return statement
  return (years_span/pos_span)*(1/25)*speed
}


/**
 * Formats a positive numeric value using European comma decimals with trimmed trailing zeros.
 *
 * @param {number} arg0_val
 * @param {number} [arg1_decimals=1]
 *
 * @returns {string}
 */
export function formatEuropeanRateNumber (arg0_val: number, arg1_decimals: number = 1): string {
  //Convert from parameters
  let decimals = Math.max(0, arg1_decimals)
  let val = arg0_val

  //Declare local instance variables
  let fixed = val.toFixed(decimals)
  let trimmed = fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed

  //Return statement
  return trimmed.replace('.', ',')
}


/**
 * Formats a compact badge label summarising a custom Day / Month / Year increment per second.
 *
 * @param {CustomSpeedIncrement} arg0_inc
 * @param {{ shortDay?: string; shortMonth?: string; shortYear?: string; perSecShort?: string }} [arg1_units]
 *
 * @returns {string}
 */
export function formatCustomSpeedBadge (
  arg0_inc: CustomSpeedIncrement,
  arg1_units?: { perSecShort?: string; shortDay?: string; shortMonth?: string; shortYear?: string }
): string {
  //Convert from parameters
  let inc = arg0_inc
  let units = (arg1_units) ? arg1_units : {}

  //Declare local instance variables
  let parts: string[] = []
  let per_s = units.perSecShort || '/s'
  let u_day = units.shortDay || 'd'
  let u_month = units.shortMonth || 'm'
  let u_year = units.shortYear || 'y'

  //Function body
  if (inc.years > 0)
    parts.push(`${inc.years}${u_year}`)
  if (inc.months > 0)
    parts.push(`${inc.months}${u_month}`)
  if (inc.days > 0)
    parts.push(`${inc.days}${u_day}`)

  //Return statement
  return parts.length > 0 ? `+${parts.join(' ')} ${per_s}` : `0 ${per_s}`
}


/**
 * Formats a playback speed multiplier using European decimal notation with a trailing `×`.
 *
 * @param {number} arg0_speed
 *
 * @returns {string}
 */
export function formatPlaybackSpeedLabel (arg0_speed: number): string {
  //Convert from parameters
  let speed = arg0_speed

  //Return statement
  return `${formatEuropeanRateNumber(speed, 3)}×`
}


/**
 * Formats an instantaneous years-per-second rate into a human-readable increment string.
 *
 * @param {number} arg0_years_per_sec
 * @param {(arg0_template: string, ...arg1_args: any[]) => string} arg1_format_string
 * @param {Record<string, any>} arg2_timeline_t
 *
 * @returns {string}
 */
export function formatYearsPerSecIncrement (
  arg0_years_per_sec: number,
  arg1_format_string: (arg0_template: string, ...arg1_args: any[]) => string,
  arg2_timeline_t: Record<string, any>
): string {
  //Convert from parameters
  let format_string = arg1_format_string
  let timeline_t = arg2_timeline_t
  let yps = arg0_years_per_sec

  //Function body
  if (yps >= 1000) {
    let k_str = `${formatEuropeanRateNumber(yps/1000, 2)}k`
    return format_string(timeline_t.rateYearsPerSec || '+£1£ years/sec', k_str)
  }
  if (yps >= 10) {
    let y_str = formatEuropeanRateNumber(yps, 0)
    return format_string(timeline_t.rateYearsPerSec || '+£1£ years/sec', y_str)
  }
  if (yps >= 1) {
    let y_str = formatEuropeanRateNumber(yps, 1)
    return format_string(timeline_t.rateYearsPerSec || '+£1£ years/sec', y_str)
  }
  if (yps >= 1/12) {
    let m_str = formatEuropeanRateNumber(yps*12, 1)
    return format_string(timeline_t.rateMonthsPerSec || '+£1£ months/sec', m_str)
  }

  let d_str = formatEuropeanRateNumber(yps*365.2425, 1)

  //Return statement
  return format_string(timeline_t.rateDaysPerSec || '+£1£ days/sec', d_str)
}


/**
 * Converts a continuous astronomical year back to a historical `UfDate` fractional year (skipping year 0).
 *
 * @param {number} arg0_cont_year
 *
 * @returns {number}
 */
export function fromContinuousTimelineYear (arg0_cont_year: number): number {
  //Convert from parameters
  let cont = arg0_cont_year

  //Return statement
  if (cont < 1) {
    let bc = cont - 1
    return Math.abs(bc) < 1e-6 ? -1e-6 : bc
  }
  return cont
}


/**
 * Parses, validates, and clamps a custom numeric playback speed multiplier.
 * Returns `null` when the input is empty, non-finite, or non-positive.
 *
 * @param {number | string} arg0_raw
 *
 * @returns {number | null}
 */
export function normaliseCustomPlaybackSpeed (arg0_raw: number | string): number | null {
  //Convert from parameters
  let raw = arg0_raw

  //Declare local instance variables
  let clamped: number
  let parsed: number
  let rounded: number

  //Function body
  if (typeof raw === 'string') {
    let trimmed = raw.trim().replace(/,/g, '.')
    if (trimmed === '')
      return null
    parsed = Number(trimmed)
  } else {
    parsed = raw
  }

  if (!Number.isFinite(parsed) || parsed <= 0)
    return null

  clamped = Math.max(MIN_PLAYBACK_SPEED, Math.min(MAX_PLAYBACK_SPEED, parsed))
  rounded = Math.max(MIN_PLAYBACK_SPEED, Math.round(clamped*1000)/1000)

  for (let i = 0; i < SPEED_PRESET_OPTIONS.length; i++) {
    if (Math.abs(rounded - SPEED_PRESET_OPTIONS[i]) < 1e-6)
      return SPEED_PRESET_OPTIONS[i]
  }

  //Return statement
  return rounded
}


/**
 * Converts a historical `UfDate` fractional year (where year 0 is omitted: -1..0 is 1BC, 1..2 is 1AD)
 * into a continuous astronomical year for stutter-free linear calendar stepping across BC/AD.
 *
 * @param {number} arg0_year
 *
 * @returns {number}
 */
export function toContinuousTimelineYear (arg0_year: number): number {
  //Convert from parameters
  let year = arg0_year

  //Return statement
  if (year < 0)
    return year + 1
  if (year < 1)
    return 1
  return year
}
