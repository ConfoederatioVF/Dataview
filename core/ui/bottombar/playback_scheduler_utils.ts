import { UfDate, type UfDateObject } from '@framework/utils/uf_date.ts'
import {
  computeCustomIncrementYearsPerSec,
  fromContinuousTimelineYear,
  toContinuousTimelineYear,
  type CustomSpeedIncrement,
} from './timeline_speed_utils'

export type PlaybackScheduleItemType = 'delay' | 'interval'

export interface PlaybackScheduleItem {
  delaySeconds?: number
  endDate: UfDateObject
  id: string
  showCountdown?: boolean
  speed: CustomSpeedIncrement
  startDate: UfDateObject
  type?: PlaybackScheduleItemType
}

export interface PlaybackSchedulerConfig {
  enabled: boolean
  items: PlaybackScheduleItem[]
}

export type PlaybackScheduleJsonParseError = 'empty' | 'invalid_json' | 'invalid_schema'

export interface PlaybackScheduleJsonParseResult {
  config: PlaybackSchedulerConfig | null
  error: PlaybackScheduleJsonParseError | null
}

export interface CompiledScheduleSegment {
  durationSec: number
  endCont: number
  endYear: number
  id: string
  kind: PlaybackScheduleItemType
  realEndSec: number
  realStartSec: number
  showCountdown: boolean
  speed: CustomSpeedIncrement
  startCont: number
  startYear: number
  yps: number
}

export interface AdvanceScheduleResult {
  activeItemId: string | null
  activeYps: number
  finished: boolean
  looped: boolean
  nextCont: number
}

export interface EvaluatedScheduleTick {
  activeItemId: string | null
  activeKind: PlaybackScheduleItemType | null
  activeYps: number
  countdownRemainingSec: number | null
  countdownTotalSec: number
  finished: boolean
  looped: boolean
  nextCont: number
  wrappedElapsedSec: number
}

export let DEFAULT_PLAYBACK_SCHEDULER_CONFIG: PlaybackSchedulerConfig = {
  enabled: false,
  items: [],
}


/**
 * Advances a continuous astronomical timeline year forward by `arg1_dt_sec` real seconds
 * along a list of compiled interval segments (legacy compatibility helper for interval-only schedules).
 *
 * @param {number} arg0_start_cont
 * @param {number} arg1_dt_sec
 * @param {CompiledScheduleSegment[]} arg2_compiled
 * @param {boolean} arg3_is_looping
 *
 * @returns {AdvanceScheduleResult}
 */
export function advanceScheduledContinuousYear (
  arg0_start_cont: number,
  arg1_dt_sec: number,
  arg2_compiled: CompiledScheduleSegment[],
  arg3_is_looping: boolean
): AdvanceScheduleResult {
  //Convert from parameters
  let compiled = (arg2_compiled || []).filter((arg0_s) => arg0_s.kind === 'interval')
  let dt_sec = Math.max(0, Number.isFinite(arg1_dt_sec) ? arg1_dt_sec : 0)
  let is_looping = Boolean(arg3_is_looping)
  let start_cont = arg0_start_cont

  //Guard clauses
  if (compiled.length === 0) {
    return {
      activeItemId: null,
      activeYps: 0,
      finished: true,
      looped: false,
      nextCont: start_cont,
    }
  }

  //Declare local instance variables
  let active_id: string | null = compiled[0].id
  let active_yps = compiled[0].yps
  let cont = start_cont
  let first_start = compiled[0].startCont
  let last_end = compiled[0].endCont
  let last_id = compiled[0].id
  let last_yps = compiled[0].yps
  let looped = false
  let max_iterations = Math.max(16, compiled.length*6 + 8)
  let remaining_dt = dt_sec

  //Function body
  for (let i = 1; i < compiled.length; i++) {
    if (compiled[i].endCont > last_end) {
      last_end = compiled[i].endCont
      last_id = compiled[i].id
      last_yps = compiled[i].yps
    }
  }

  if (cont < first_start - 1e-7)
    cont = first_start

  for (let i = 0; i < max_iterations; i++) {
    let seg: CompiledScheduleSegment | null = null
    for (let x = 0; x < compiled.length; x++) {
      let cand = compiled[x]
      if (cont >= cand.startCont - 1e-7 && cont < cand.endCont - 1e-7) {
        seg = cand
        break
      }
    }

    if (!seg) {
      let next_seg: CompiledScheduleSegment | null = null
      for (let x = 0; x < compiled.length; x++) {
        if (compiled[x].startCont > cont - 1e-7 && compiled[x].endCont > cont + 1e-7) {
          next_seg = compiled[x]
          break
        }
      }

      if (next_seg) {
        cont = Math.max(cont, next_seg.startCont)
        seg = next_seg
      } else {
        if (is_looping) {
          let total_dur = computeScheduleDurationSec(compiled)
          if (total_dur > 1e-6 && remaining_dt >= total_dur)
            remaining_dt = remaining_dt%total_dur
          cont = first_start
          looped = true
          if (remaining_dt <= 1e-9) {
            return {
              activeItemId: compiled[0].id,
              activeYps: compiled[0].yps,
              finished: false,
              looped: true,
              nextCont: cont,
            }
          }
          continue
        }
        return {
          activeItemId: last_id,
          activeYps: last_yps,
          finished: true,
          looped,
          nextCont: last_end,
        }
      }
    }

    active_id = seg.id
    active_yps = seg.yps

    if (remaining_dt <= 1e-9) {
      return {
        activeItemId: active_id,
        activeYps: active_yps,
        finished: false,
        looped,
        nextCont: cont,
      }
    }

    let time_to_seg_end = (seg.endCont - cont)/seg.yps
    if (remaining_dt < time_to_seg_end - 1e-9) {
      cont += remaining_dt*seg.yps
      return {
        activeItemId: active_id,
        activeYps: active_yps,
        finished: false,
        looped,
        nextCont: cont,
      }
    }

    remaining_dt = Math.max(0, remaining_dt - Math.max(0, time_to_seg_end))
    cont = seg.endCont
  }

  //Return statement
  return {
    activeItemId: active_id,
    activeYps: active_yps,
    finished: !is_looping && cont >= last_end - 1e-7,
    looped,
    nextCont: Math.min(last_end, cont),
  }
}


/**
 * Builds a clean descriptive `.json` download filename for an exported playback schedule.
 *
 * @param {PlaybackSchedulerConfig} arg0_config
 *
 * @returns {string}
 */
export function buildPlaybackScheduleExportFilename (arg0_config: PlaybackSchedulerConfig): string {
  //Convert from parameters
  let items = Array.isArray(arg0_config?.items) ? arg0_config.items : []

  //Declare local instance variables
  let intervals = items.filter((arg0_it) => arg0_it.type !== 'delay')

  //Guard clauses
  if (intervals.length === 0)
    return 'playback_schedule.json'

  //Function body
  let formatTag = (arg0_year: number): string => {
    let yr = Math.trunc(arg0_year) || 1
    return yr < 0 ? `${Math.abs(yr)}bc` : `${yr}ad`
  }
  let first_start = normaliseScheduleDate(intervals[0].startDate).year
  let last_end = normaliseScheduleDate(intervals[intervals.length - 1].endDate).year

  //Return statement
  return `playback_schedule_${formatTag(first_start)}_${formatTag(last_end)}.json`
}


/**
 * Compiles raw schedule items (intervals and delay blocks) into an ordered real-time execution plan.
 *
 * @param {PlaybackScheduleItem[]} arg0_items
 * @param {number} [arg1_fallback_year=1950]
 *
 * @returns {CompiledScheduleSegment[]}
 */
export function compilePlaybackSchedule (
  arg0_items: PlaybackScheduleItem[],
  arg1_fallback_year: number = 1950
): CompiledScheduleSegment[] {
  //Convert from parameters
  let fallback_year = Number.isFinite(arg1_fallback_year) ? arg1_fallback_year : 1950
  let items = Array.isArray(arg0_items) ? arg0_items : []

  //Declare local instance variables
  let compiled: CompiledScheduleSegment[] = []
  let has_any_delay = false
  let first_interval_year = fallback_year

  //Function body
  for (let i = 0; i < items.length; i++) {
    let it = items[i]
    if (it.type === 'delay') {
      has_any_delay = true
    } else {
      let s_norm = normaliseScheduleDate(it.startDate)
      let e_norm = normaliseScheduleDate(it.endDate)
      let s_yr = UfDate.toFractionalYear(s_norm)
      let e_yr = UfDate.toFractionalYear(e_norm)
      let yps = computeCustomIncrementYearsPerSec(it.speed)
      if (toContinuousTimelineYear(e_yr) > toContinuousTimelineYear(s_yr) + 1e-7 && yps > 0) {
        if (first_interval_year === fallback_year)
          first_interval_year = s_yr
      }
    }
  }

  let cursor_year = first_interval_year
  let cursor_cont = toContinuousTimelineYear(cursor_year)
  let real_cursor = 0

  //When no delays are present, keep chronological interval sorting for legacy predictability;
  //when delays exist, preserve the user's explicit item order so delays execute exactly where placed.
  let ordered_items = items
  if (!has_any_delay) {
    ordered_items = [...items].sort((arg0_a, arg1_b) => {
      let a_cont = toContinuousTimelineYear(UfDate.toFractionalYear(normaliseScheduleDate(arg0_a.startDate)))
      let b_cont = toContinuousTimelineYear(UfDate.toFractionalYear(normaliseScheduleDate(arg1_b.startDate)))
      return a_cont - b_cont
    })
  }

  for (let i = 0; i < ordered_items.length; i++) {
    let item = ordered_items[i]
    let kind: PlaybackScheduleItemType = item.type === 'delay' ? 'delay' : 'interval'

    if (kind === 'delay') {
      let dur = Number.isFinite(Number(item.delaySeconds)) ? Math.max(0, Math.min(300, Number(item.delaySeconds))) : 0
      if (dur > 0) {
        compiled.push({
          durationSec: dur,
          endCont: cursor_cont,
          endYear: cursor_year,
          id: item.id,
          kind: 'delay',
          realEndSec: real_cursor + dur,
          realStartSec: real_cursor,
          showCountdown: item.showCountdown !== false,
          speed: { days: 0, months: 0, years: 0 },
          startCont: cursor_cont,
          startYear: cursor_year,
          yps: 0,
        })
        real_cursor += dur
      }
      continue
    }

    let start_norm = normaliseScheduleDate(item.startDate)
    let end_norm = normaliseScheduleDate(item.endDate)
    let start_year = UfDate.toFractionalYear(start_norm)
    let end_year = UfDate.toFractionalYear(end_norm)
    let start_cont = toContinuousTimelineYear(start_year)
    let end_cont = toContinuousTimelineYear(end_year)
    let yps = computeCustomIncrementYearsPerSec(item.speed)

    if (end_cont > start_cont + 1e-7 && yps > 0) {
      let dur = (end_cont - start_cont)/yps
      compiled.push({
        durationSec: dur,
        endCont: end_cont,
        endYear: end_year,
        id: item.id,
        kind: 'interval',
        realEndSec: real_cursor + dur,
        realStartSec: real_cursor,
        showCountdown: false,
        speed: item.speed,
        startCont: start_cont,
        startYear: start_year,
        yps,
      })
      real_cursor += dur
      cursor_cont = end_cont
      cursor_year = end_year
    }
  }

  //Return statement
  return compiled
}


/**
 * Computes the total real-time playback duration in seconds across all compiled schedule segments (intervals + delays).
 *
 * @param {CompiledScheduleSegment[]} arg0_compiled
 *
 * @returns {number}
 */
export function computeScheduleDurationSec (arg0_compiled: CompiledScheduleSegment[]): number {
  //Convert from parameters
  let compiled = Array.isArray(arg0_compiled) ? arg0_compiled : []

  //Guard clauses
  if (compiled.length === 0)
    return 0

  //Return statement
  return compiled[compiled.length - 1].realEndSec
}


/**
 * Creates a default Delay block item with a 3-second countdown enabled.
 *
 * @param {number} arg0_current_year
 *
 * @returns {PlaybackScheduleItem}
 */
export function createDefaultDelayItem (arg0_current_year: number): PlaybackScheduleItem {
  //Convert from parameters
  let cur_date = normaliseScheduleDate(UfDate.fromFractionalYear(arg0_current_year))

  //Declare local instance variables
  let uid = `delay_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`

  //Return statement
  return {
    delaySeconds: 3,
    endDate: { ...cur_date },
    id: uid,
    showCountdown: true,
    speed: { days: 0, months: 0, years: 0 },
    startDate: { ...cur_date },
    type: 'delay',
  }
}


/**
 * Creates a sensible default interval item continuing from the last interval item or current timeline date.
 *
 * @param {PlaybackScheduleItem[]} arg0_existing_items
 * @param {number} arg1_current_year
 * @param {number} arg2_max_year
 *
 * @returns {PlaybackScheduleItem}
 */
export function createDefaultScheduleItem (
  arg0_existing_items: PlaybackScheduleItem[],
  arg1_current_year: number,
  arg2_max_year: number
): PlaybackScheduleItem {
  //Convert from parameters
  let current_year = arg1_current_year
  let existing = Array.isArray(arg0_existing_items) ? arg0_existing_items : []
  let max_year = arg2_max_year

  //Declare local instance variables
  let existing_intervals = existing.filter((arg0_it) => arg0_it.type !== 'delay')
  let max_date = UfDate.fromFractionalYear(max_year)
  let max_cont = toContinuousTimelineYear(max_year)
  let start_date: UfDateObject
  let uid = `sched_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`

  //Function body
  if (existing_intervals.length > 0) {
    let last_end = normaliseScheduleDate(existing_intervals[existing_intervals.length - 1].endDate)
    let last_cont = toContinuousTimelineYear(UfDate.toFractionalYear(last_end))
    if (last_cont < max_cont - 1)
      start_date = { ...last_end }
    else
      start_date = normaliseScheduleDate(UfDate.fromFractionalYear(Math.min(current_year, max_year - 10)))
  } else {
    let cur_d = normaliseScheduleDate(UfDate.fromFractionalYear(current_year))
    let cur_cont = toContinuousTimelineYear(UfDate.toFractionalYear(cur_d))
    if (cur_cont >= max_cont - 1)
      start_date = { day: 1, hour: 0, minute: 0, month: 1, year: Math.max(-10000, max_date.year - 100) }
    else
      start_date = { day: cur_d.day, hour: 0, minute: 0, month: cur_d.month, year: cur_d.year }
  }

  let start_cont = toContinuousTimelineYear(UfDate.toFractionalYear(start_date))
  let target_end_cont = Math.min(max_cont, start_cont + 50)
  let end_date = normaliseScheduleDate(UfDate.fromFractionalYear(fromContinuousTimelineYear(target_end_cont)))

  if (toContinuousTimelineYear(UfDate.toFractionalYear(end_date)) <= start_cont + 1e-6) {
    end_date = normaliseScheduleDate({
      day: max_date.day,
      hour: 0,
      minute: 0,
      month: max_date.month,
      year: max_date.year,
    })
  }

  //Return statement
  return {
    endDate: end_date,
    id: uid,
    speed: {
      days: 0,
      months: 0,
      years: 10,
    },
    startDate: start_date,
    type: 'interval',
  }
}


/**
 * Evaluates a compiled schedule (with delays and intervals) at real elapsed playback time `arg0_elapsed_sec`.
 *
 * @param {number} arg0_elapsed_sec
 * @param {CompiledScheduleSegment[]} arg1_compiled
 * @param {boolean} arg2_is_looping
 *
 * @returns {EvaluatedScheduleTick}
 */
export function evaluateScheduleAtElapsedSec (
  arg0_elapsed_sec: number,
  arg1_compiled: CompiledScheduleSegment[],
  arg2_is_looping: boolean
): EvaluatedScheduleTick {
  //Convert from parameters
  let compiled = Array.isArray(arg1_compiled) ? arg1_compiled : []
  let elapsed = Math.max(0, Number.isFinite(arg0_elapsed_sec) ? arg0_elapsed_sec : 0)
  let is_looping = Boolean(arg2_is_looping)

  //Guard clauses
  if (compiled.length === 0) {
    return {
      activeItemId: null,
      activeKind: null,
      activeYps: 0,
      countdownRemainingSec: null,
      countdownTotalSec: 0,
      finished: true,
      looped: false,
      nextCont: 0,
      wrappedElapsedSec: 0,
    }
  }

  //Declare local instance variables
  let last_seg = compiled[compiled.length - 1]
  let looped = false
  let total_dur = Math.max(1e-6, last_seg.realEndSec)
  let t = elapsed

  //Function body
  if (t >= total_dur - 1e-7) {
    if (is_looping) {
      t = t%total_dur
      looped = true
    } else {
      return {
        activeItemId: last_seg.id,
        activeKind: last_seg.kind,
        activeYps: last_seg.yps,
        countdownRemainingSec: null,
        countdownTotalSec: 0,
        finished: true,
        looped: false,
        nextCont: last_seg.endCont,
        wrappedElapsedSec: total_dur,
      }
    }
  }

  let seg = compiled[0]
  for (let i = 0; i < compiled.length; i++) {
    let cand = compiled[i]
    if (t >= cand.realStartSec - 1e-7 && t < cand.realEndSec - 1e-7) {
      seg = cand
      break
    }
  }

  if (seg.kind === 'delay') {
    let rem = Math.max(0, seg.realEndSec - t)
    return {
      activeItemId: seg.id,
      activeKind: 'delay',
      activeYps: 0,
      countdownRemainingSec: seg.showCountdown ? rem : null,
      countdownTotalSec: seg.durationSec,
      finished: false,
      looped,
      nextCont: seg.startCont,
      wrappedElapsedSec: t,
    }
  }

  let local_t = Math.max(0, Math.min(seg.durationSec, t - seg.realStartSec))
  let next_cont = Math.min(seg.endCont, seg.startCont + local_t*seg.yps)

  //Return statement
  return {
    activeItemId: seg.id,
    activeKind: 'interval',
    activeYps: seg.yps,
    countdownRemainingSec: null,
    countdownTotalSec: 0,
    finished: false,
    looped,
    nextCont: next_cont,
    wrappedElapsedSec: t,
  }
}


/**
 * Formats a playback schedule duration in seconds with leading zeroes, omitting leading zero-value
 * higher units (e.g. `01h43m09s`, `52m27s`, `50s`, `09s`, `00s`).
 *
 * @param {number} arg0_duration_sec
 *
 * @returns {string}
 */
export function formatScheduleDuration (arg0_duration_sec: number): string {
  //Convert from parameters
  let duration_sec = Number.isFinite(arg0_duration_sec) ? arg0_duration_sec : 0

  //Declare local instance variables
  let total_sec = Math.max(0, Math.round(duration_sec))
  let hours = Math.floor(total_sec/3600)
  let minutes = Math.floor((total_sec%3600)/60)
  let seconds = total_sec%60
  let hh = String(hours).padStart(2, '0')
  let mm = String(minutes).padStart(2, '0')
  let ss = String(seconds).padStart(2, '0')

  //Return statement
  if (hours > 0) {
    return `${hh}h${mm}m${ss}s`
  } else if (minutes > 0) {
    return `${mm}m${ss}s`
  } else {
    return `${ss}s`
  }
}


/**
 * Normalises a schedule date object so year is non-zero, month is 1..12, and day fits the month.
 *
 * @param {UfDateObject} arg0_date
 *
 * @returns {UfDateObject}
 */
export function normaliseScheduleDate (arg0_date: UfDateObject): UfDateObject {
  //Convert from parameters
  let date = arg0_date

  //Declare local instance variables
  let month = Math.max(1, Math.min(12, Math.trunc(Number(date?.month) || 1)))
  let raw_year = Math.trunc(Number(date?.year))
  let year: number

  //Function body
  if (!Number.isFinite(raw_year) || raw_year === 0)
    year = 1
  else
    year = Math.max(-10000, Math.min(9999, raw_year))

  let max_day = UfDate.getDaysInMonth(year, month)
  let day = Math.max(1, Math.min(max_day, Math.trunc(Number(date?.day) || 1)))

  //Return statement
  return {
    day,
    hour: 0,
    minute: 0,
    month,
    year,
  }
}


/**
 * Parses and strictly validates a `.json` playback schedule document into a sanitised
 * `PlaybackSchedulerConfig`, accepting canonical export envelopes, plain configs, or item arrays.
 *
 * @param {string} arg0_raw_text
 * @param {boolean} [arg1_fallback_enabled=true]
 *
 * @returns {PlaybackScheduleJsonParseResult}
 */
export function parsePlaybackScheduleJson (
  arg0_raw_text: string,
  arg1_fallback_enabled: boolean = true
): PlaybackScheduleJsonParseResult {
  //Convert from parameters
  let fallback_enabled = Boolean(arg1_fallback_enabled)
  let raw_text = String(arg0_raw_text || '')

  //Declare local instance variables
  let parsed: any

  //Function body
  try {
    parsed = JSON.parse(raw_text)
  } catch {
    return { config: null, error: 'invalid_json' }
  }

  let raw_enabled = fallback_enabled
  let raw_items: any[] | null = null

  if (Array.isArray(parsed)) {
    raw_items = parsed
  } else if (parsed && typeof parsed === 'object') {
    let container = parsed
    if (!Array.isArray(container.items)) {
      if (container.playbackScheduler && typeof container.playbackScheduler === 'object' && Array.isArray(container.playbackScheduler.items))
        container = container.playbackScheduler
      else if (container.schedule && typeof container.schedule === 'object' && Array.isArray(container.schedule.items))
        container = container.schedule
    }
    if (Array.isArray(container.items)) {
      raw_items = container.items
      if (typeof container.enabled === 'boolean')
        raw_enabled = container.enabled
    }
  }

  if (!raw_items)
    return { config: null, error: 'invalid_schema' }

  if (raw_items.length === 0)
    return { config: null, error: 'empty' }

  let validated_items: any[] = []
  for (let i = 0; i < raw_items.length; i++) {
    let it = raw_items[i]
    if (!isValidRawScheduleItem(it))
      return { config: null, error: 'invalid_schema' }
    validated_items.push(it)
  }

  let sanitised = sanitisePlaybackSchedulerConfig({
    enabled: raw_enabled,
    items: validated_items,
  })
  if (!sanitised || sanitised.items.length === 0)
    return { config: null, error: 'invalid_schema' }

  //Return statement
  return { config: sanitised, error: null }
}


/**
 * Finds the compiled interval segment active at `arg0_current_year`, or `null` if none covers it.
 *
 * @param {number} arg0_current_year
 * @param {CompiledScheduleSegment[]} arg1_compiled
 *
 * @returns {CompiledScheduleSegment | null}
 */
export function resolveActiveScheduleSegment (
  arg0_current_year: number,
  arg1_compiled: CompiledScheduleSegment[]
): CompiledScheduleSegment | null {
  //Convert from parameters
  let compiled = arg1_compiled
  let current_year = arg0_current_year

  //Guard clauses
  if (!compiled || compiled.length === 0)
    return null

  //Declare local instance variables
  let cont = toContinuousTimelineYear(current_year)

  //Function body
  for (let i = 0; i < compiled.length; i++) {
    let seg = compiled[i]
    if (seg.kind === 'interval' && cont >= seg.startCont - 1e-6 && cont <= seg.endCont + 1e-6)
      return seg
  }

  //Return statement
  return null
}


/**
 * Resolves the starting elapsed offset (in real seconds) and optional initial jump year when
 * starting playback with a compiled schedule that may include leading or intermediate delays.
 *
 * @param {number} arg0_current_year
 * @param {CompiledScheduleSegment[]} arg1_compiled
 *
 * @returns {{ initialElapsedSec: number; jumpYear: number | null }}
 */
export function resolveScheduleInitialElapsedSec (
  arg0_current_year: number,
  arg1_compiled: CompiledScheduleSegment[]
): { initialElapsedSec: number; jumpYear: number | null } {
  //Convert from parameters
  let compiled = arg1_compiled
  let current_year = arg0_current_year

  //Guard clauses
  if (!compiled || compiled.length === 0)
    return { initialElapsedSec: 0, jumpYear: null }

  //Declare local instance variables
  let cur_cont = toContinuousTimelineYear(current_year)
  let first_seg = compiled[0]

  //Function body
  //If user is strictly inside an interval (not at the very start where a leading delay belongs), resume smoothly from there
  for (let i = 0; i < compiled.length; i++) {
    let seg = compiled[i]
    if (seg.kind !== 'interval')
      continue
    let strictly_inside = cur_cont > seg.startCont + 1e-5 && cur_cont < seg.endCont - 1e-5
    let at_start_without_leading_delay = Math.abs(cur_cont - seg.startCont) <= 1e-5 && (i === 0 || compiled[i - 1].kind !== 'delay')
    if (strictly_inside || at_start_without_leading_delay) {
      let local_elapsed = Math.max(0, (cur_cont - seg.startCont)/seg.yps)
      return {
        initialElapsedSec: seg.realStartSec + local_elapsed,
        jumpYear: null,
      }
    }
  }

  //Otherwise start from the beginning of the schedule (running any leading Delay first)
  let needs_jump = Math.abs(cur_cont - first_seg.startCont) > 1e-5

  //Return statement
  return {
    initialElapsedSec: 0,
    jumpYear: needs_jump ? first_seg.startYear : null,
  }
}


/**
 * Legacy helper returning the start jump year if playback should snap before advancing.
 *
 * @param {number} arg0_current_year
 * @param {CompiledScheduleSegment[]} arg1_compiled
 *
 * @returns {number | null}
 */
export function resolveSchedulerStartJumpYear (
  arg0_current_year: number,
  arg1_compiled: CompiledScheduleSegment[]
): number | null {
  //Return statement
  return resolveScheduleInitialElapsedSec(arg0_current_year, arg1_compiled).jumpYear
}


/**
 * Sanitises a raw parsed JSON value into a valid `PlaybackSchedulerConfig`, or `undefined` if malformed.
 *
 * @param {any} arg0_raw
 *
 * @returns {PlaybackSchedulerConfig | undefined}
 */
export function sanitisePlaybackSchedulerConfig (arg0_raw: any): PlaybackSchedulerConfig | undefined {
  //Convert from parameters
  let raw = arg0_raw

  //Guard clauses
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return undefined

  //Declare local instance variables
  let clean_items: PlaybackScheduleItem[] = []
  let enabled = typeof raw.enabled === 'boolean' ? raw.enabled : false
  let seen_ids = new Set<string>()

  //Function body
  if (Array.isArray(raw.items)) {
    for (let i = 0; i < raw.items.length && clean_items.length < 64; i++) {
      let it = raw.items[i]
      if (!it || typeof it !== 'object')
        continue
      let id_str = (typeof it.id === 'string' && it.id.trim().length > 0 && it.id.length <= 64)
        ? it.id.trim()
        : `sched_item_${i + 1}`
      if (seen_ids.has(id_str))
        id_str = `${id_str}_${i + 1}`
      seen_ids.add(id_str)

      let start_date = normaliseScheduleDate(it.startDate || { day: 1, month: 1, year: 1900 })
      let end_date = normaliseScheduleDate(it.endDate || { day: 1, month: 1, year: 1950 })
      let raw_spd = it.speed && typeof it.speed === 'object' ? it.speed : {}
      let d_val = typeof raw_spd.days === 'number' && Number.isFinite(raw_spd.days) ? Math.max(0, Math.min(36500, Math.round(raw_spd.days))) : 0
      let m_val = typeof raw_spd.months === 'number' && Number.isFinite(raw_spd.months) ? Math.max(0, Math.min(12000, Math.round(raw_spd.months))) : 0
      let y_val = typeof raw_spd.years === 'number' && Number.isFinite(raw_spd.years) ? Math.max(0, Math.min(10000, Math.round(raw_spd.years))) : 0
      let item_type: PlaybackScheduleItemType = it.type === 'delay' ? 'delay' : 'interval'
      let delay_sec = typeof it.delaySeconds === 'number' && Number.isFinite(it.delaySeconds)
        ? Math.max(1, Math.min(300, Math.round(it.delaySeconds)))
        : 3
      let show_cd = typeof it.showCountdown === 'boolean' ? it.showCountdown : true

      clean_items.push({
        delaySeconds: delay_sec,
        endDate: end_date,
        id: id_str,
        showCountdown: show_cd,
        speed: {
          days: d_val,
          months: m_val,
          years: y_val,
        },
        startDate: start_date,
        type: item_type,
      })
    }
  }

  //Return statement
  return {
    enabled,
    items: clean_items,
  }
}


/**
 * Serialises a `PlaybackSchedulerConfig` into a clean pretty-printed JSON export string.
 *
 * @param {PlaybackSchedulerConfig} arg0_config
 *
 * @returns {string}
 */
export function serialisePlaybackScheduleJson (arg0_config: PlaybackSchedulerConfig): string {
  //Convert from parameters
  let clean = sanitisePlaybackSchedulerConfig(arg0_config) || { enabled: false, items: [] }

  //Declare local instance variables
  let export_items: any[] = []

  //Function body
  for (let i = 0; i < clean.items.length; i++) {
    let it = clean.items[i]
    if (it.type === 'delay') {
      export_items.push({
        delaySeconds: it.delaySeconds ?? 3,
        id: it.id,
        showCountdown: it.showCountdown !== false,
        type: 'delay',
      })
    } else {
      export_items.push({
        endDate: {
          day: it.endDate.day,
          month: it.endDate.month,
          year: it.endDate.year,
        },
        id: it.id,
        speed: {
          days: it.speed.days,
          months: it.speed.months,
          years: it.speed.years,
        },
        startDate: {
          day: it.startDate.day,
          month: it.startDate.month,
          year: it.startDate.year,
        },
        type: 'interval',
      })
    }
  }

  let payload = {
    enabled: clean.enabled,
    exportedAt: new Date().toISOString(),
    format: 'dataview-playback-schedule',
    items: export_items,
    version: 1,
  }

  //Return statement
  return `${JSON.stringify(payload, null, 2)}\n`
}


/**
 * Validates that a parsed JSON entry conforms to either a `delay` or `interval` schedule item.
 *
 * @param {any} arg0_item
 *
 * @returns {boolean}
 */
function isValidRawScheduleItem (arg0_item: any): boolean {
  //Convert from parameters
  let it = arg0_item

  //Guard clauses
  if (!it || typeof it !== 'object' || Array.isArray(it))
    return false

  //Function body
  if (it.type === 'delay') {
    let sec = Number(it.delaySeconds)
    return Number.isFinite(sec) && sec > 0
  }

  if (it.type !== undefined && it.type !== 'interval')
    return false

  let has_start = Boolean(it.startDate && typeof it.startDate === 'object' && Number.isFinite(Number(it.startDate.year)))
  let has_end = Boolean(it.endDate && typeof it.endDate === 'object' && Number.isFinite(Number(it.endDate.year)))
  let spd = it.speed
  let has_speed = Boolean(
    spd &&
    typeof spd === 'object' &&
    (
      Number.isFinite(Number(spd.days)) ||
      Number.isFinite(Number(spd.months)) ||
      Number.isFinite(Number(spd.years))
    )
  )

  //Return statement
  return has_start && has_end && has_speed
}
