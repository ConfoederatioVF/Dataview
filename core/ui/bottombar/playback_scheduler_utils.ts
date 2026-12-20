import { UfDate, type UfDateObject } from '@framework/utils/uf_date.ts'
import {
  computeCustomIncrementYearsPerSec,
  fromContinuousTimelineYear,
  toContinuousTimelineYear,
  type CustomSpeedIncrement,
} from './timeline_speed_utils'

export interface PlaybackScheduleItem {
  endDate: UfDateObject
  id: string
  speed: CustomSpeedIncrement
  startDate: UfDateObject
}

export interface PlaybackSchedulerConfig {
  enabled: boolean
  items: PlaybackScheduleItem[]
}

export interface CompiledScheduleSegment {
  endCont: number
  endYear: number
  id: string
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

export let DEFAULT_PLAYBACK_SCHEDULER_CONFIG: PlaybackSchedulerConfig = {
  enabled: false,
  items: [],
}


/**
 * Advances a continuous astronomical timeline year forward by `arg1_dt_sec` real seconds
 * along a sorted list of compiled playback schedule segments.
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
  let compiled = arg2_compiled
  let dt_sec = Math.max(0, Number.isFinite(arg1_dt_sec) ? arg1_dt_sec : 0)
  let is_looping = Boolean(arg3_is_looping)
  let start_cont = arg0_start_cont

  //Guard clauses
  if (!compiled || compiled.length === 0) {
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

  //Snap before-start position to the first segment's start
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
      //Check for next upcoming segment across a gap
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
 * Compiles raw schedule items into chronologically ordered, valid playback segments.
 *
 * @param {PlaybackScheduleItem[]} arg0_items
 *
 * @returns {CompiledScheduleSegment[]}
 */
export function compilePlaybackSchedule (arg0_items: PlaybackScheduleItem[]): CompiledScheduleSegment[] {
  //Convert from parameters
  let items = Array.isArray(arg0_items) ? arg0_items : []

  //Declare local instance variables
  let compiled: Array<CompiledScheduleSegment & { order: number }> = []

  //Function body
  for (let i = 0; i < items.length; i++) {
    let item = items[i]
    let start_norm = normaliseScheduleDate(item.startDate)
    let end_norm = normaliseScheduleDate(item.endDate)
    let start_year = UfDate.toFractionalYear(start_norm)
    let end_year = UfDate.toFractionalYear(end_norm)
    let start_cont = toContinuousTimelineYear(start_year)
    let end_cont = toContinuousTimelineYear(end_year)
    let yps = computeCustomIncrementYearsPerSec(item.speed)

    if (end_cont > start_cont + 1e-7 && yps > 0) {
      compiled.push({
        endCont: end_cont,
        endYear: end_year,
        id: item.id,
        order: i,
        speed: item.speed,
        startCont: start_cont,
        startYear: start_year,
        yps,
      })
    }
  }

  compiled.sort((arg0_a, arg1_b) => {
    if (Math.abs(arg0_a.startCont - arg1_b.startCont) > 1e-7)
      return arg0_a.startCont - arg1_b.startCont
    return arg0_a.order - arg1_b.order
  })

  //Return statement
  return compiled.map(({ order: _order, ...arg0_seg }) => arg0_seg)
}


/**
 * Computes the total real-time playback duration in seconds across all compiled schedule segments.
 *
 * @param {CompiledScheduleSegment[]} arg0_compiled
 *
 * @returns {number}
 */
export function computeScheduleDurationSec (arg0_compiled: CompiledScheduleSegment[]): number {
  //Convert from parameters
  let compiled = Array.isArray(arg0_compiled) ? arg0_compiled : []

  //Declare local instance variables
  let cursor_cont = -Infinity
  let total_sec = 0

  //Function body
  for (let i = 0; i < compiled.length; i++) {
    let seg = compiled[i]
    let eff_start = Math.max(seg.startCont, cursor_cont)
    if (seg.endCont > eff_start + 1e-7 && seg.yps > 0) {
      total_sec += (seg.endCont - eff_start)/seg.yps
      cursor_cont = seg.endCont
    }
  }

  //Return statement
  return total_sec
}


/**
 * Computes the real-time duration in seconds of a single playback schedule item, or `null` if invalid.
 *
 * @param {PlaybackScheduleItem} arg0_item
 *
 * @returns {number | null}
 */
export function computeSegmentDurationSec (arg0_item: PlaybackScheduleItem): number | null {
  //Convert from parameters
  let item = arg0_item

  //Declare local instance variables
  let end_cont = toContinuousTimelineYear(UfDate.toFractionalYear(normaliseScheduleDate(item.endDate)))
  let start_cont = toContinuousTimelineYear(UfDate.toFractionalYear(normaliseScheduleDate(item.startDate)))
  let yps = computeCustomIncrementYearsPerSec(item.speed)

  //Guard clauses
  if (end_cont <= start_cont + 1e-7 || yps <= 0)
    return null

  //Return statement
  return (end_cont - start_cont)/yps
}


/**
 * Creates a sensible default schedule item continuing from the last item or current timeline date.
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
  let max_date = UfDate.fromFractionalYear(max_year)
  let max_cont = toContinuousTimelineYear(max_year)
  let start_date: UfDateObject
  let uid = `sched_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`

  //Function body
  if (existing.length > 0) {
    let last_end = normaliseScheduleDate(existing[existing.length - 1].endDate)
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
 * Finds the compiled schedule segment active at `arg0_current_year`, or `null` if none covers it.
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
    if (cont >= seg.startCont - 1e-6 && cont <= seg.endCont + 1e-6)
      return seg
  }

  //Return statement
  return null
}


/**
 * Determines whether playback starting from `arg0_current_year` should jump before advancing:
 * - Before the first scheduled segment: jumps to the beginning of the Playback Scheduler.
 * - At or past the end of the Playback Scheduler: jumps back to the beginning to replay.
 * - Inside a gap between segments: jumps to the start of the next segment.
 * - Already within an active segment: returns `null` to continue smoothly from the current date.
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
  //Convert from parameters
  let compiled = arg1_compiled
  let current_year = arg0_current_year

  //Guard clauses
  if (!compiled || compiled.length === 0)
    return null

  //Declare local instance variables
  let cur_cont = toContinuousTimelineYear(current_year)
  let first_seg = compiled[0]
  let last_end = first_seg.endCont

  //Function body
  for (let i = 1; i < compiled.length; i++) {
    if (compiled[i].endCont > last_end)
      last_end = compiled[i].endCont
  }

  //Before schedule begins -> jump to beginning of Playback Scheduler
  if (cur_cont < first_seg.startCont - 1e-6)
    return first_seg.startYear

  //Already at or past the end -> restart from beginning of Playback Scheduler
  if (cur_cont >= last_end - 1e-6)
    return first_seg.startYear

  //Check if already inside an active segment
  for (let i = 0; i < compiled.length; i++) {
    let seg = compiled[i]
    if (cur_cont >= seg.startCont - 1e-6 && cur_cont < seg.endCont - 1e-6)
      return null
  }

  //Inside a gap -> jump to the next segment's start
  for (let i = 0; i < compiled.length; i++) {
    if (compiled[i].startCont > cur_cont - 1e-6)
      return compiled[i].startYear
  }

  //Return statement
  return first_seg.startYear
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

      clean_items.push({
        endDate: end_date,
        id: id_str,
        speed: {
          days: d_val,
          months: m_val,
          years: y_val,
        },
        startDate: start_date,
      })
    }
  }

  //Return statement
  return {
    enabled,
    items: clean_items,
  }
}
