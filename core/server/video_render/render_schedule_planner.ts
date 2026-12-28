/**
 * Node-safe deterministic schedule compiler, 1-hour chunk partitioner, and GOP-aligned
 * parallel sub-segment planner for regional `dataview_map_settings_v1` JSON presets.
 *
 * Uses exact rational frame indexing (`frameIndex * fpsDen / fpsNum`) and identical
 * astronomical continuous-year maths to `playback_scheduler_utils.ts` so every chunk
 * and slice concatenates with zero timestamp drift.
 *
 * @module core/server/video_render/render_schedule_planner
 */

import fs from 'fs'
import path from 'path'
import { UfDate, type UfDateObject } from '../../framework/utils/uf_date.ts'

export interface RawScheduleSpeed {
  days: number
  months: number
  years: number
}

export interface RawScheduleItem {
  delaySeconds?: number
  endDate: UfDateObject
  id: string
  showCountdown?: boolean
  speed: RawScheduleSpeed
  startDate: UfDateObject
  type?: 'delay' | 'interval'
}

export interface PlannedScheduleSegment {
  durationSec: number
  endCont: number
  endYear: number
  id: string
  kind: 'delay' | 'interval'
  realEndSec: number
  realStartSec: number
  showCountdown: boolean
  speed: RawScheduleSpeed
  startCont: number
  startYear: number
  yps: number
}

export interface PlannedPrerollStep {
  playbackSpeed: number
  playbackYearsPerSec: number
  year: number
}

export interface PlannedRenderSlice {
  chunkIndex: number
  endFrameExclusive: number
  endSec: number
  frameCount: number
  prerollSteps: PlannedPrerollStep[]
  sliceId: string
  sliceIndexInChunk: number
  startFrame: number
  startSec: number
  startYear: number
}

export interface PlannedRenderChunk {
  chunkIndex: number
  durationSec: number
  endFrameExclusive: number
  endSec: number
  filename: string
  frameCount: number
  slices: PlannedRenderSlice[]
  startFrame: number
  startSec: number
}

export interface RenderPlan {
  chunks: PlannedRenderChunk[]
  compiledSegments: PlannedScheduleSegment[]
  fpsDen: number
  fpsNum: number
  presetName: string
  presetPath: string
  rawSettingsJson: string
  totalScheduleDurationSec: number
  totalWindowFrames: number
  windowDurationSec: number
  windowEndFrameExclusive: number
  windowStartFrame: number
}

export interface BuildRenderPlanOptions {
  chunkDurationSec: number
  durationSec?: number
  format: 'mkv' | 'mp4'
  fpsDen: number
  fpsNum: number
  gopFrames: number
  prerollMaxSteps: number
  prerollYears: number
  presetPath: string
  slicesPerChunk: number
  startSec?: number
}


/**
 * Converts a historical fractional year (skipping year 0) to a continuous astronomical year.
 *
 * @param {number} arg0_year
 *
 * @returns {number}
 */
export function toContinuousYear (arg0_year: number): number {
  //Convert from parameters
  let year = arg0_year

  //Return statement
  if (year < 0)
    return year + 1
  if (year < 1)
    return 1
  return year
}


/**
 * Converts a continuous astronomical year back to a historical fractional year (skipping year 0).
 *
 * @param {number} arg0_cont
 *
 * @returns {number}
 */
export function fromContinuousYear (arg0_cont: number): number {
  //Convert from parameters
  let cont = arg0_cont

  //Return statement
  if (cont < 1) {
    let bc = cont - 1
    return Math.abs(bc) < 1e-6 ? -1e-6 : bc
  }
  return cont
}


/**
 * Computes linear years per real second for a schedule custom speed increment.
 *
 * @param {RawScheduleSpeed} arg0_speed
 *
 * @returns {number}
 */
export function computeSpeedYearsPerSec (arg0_speed: RawScheduleSpeed): number {
  //Convert from parameters
  let spd = arg0_speed || { days: 0, months: 0, years: 0 }

  //Declare local instance variables
  let days = (Number.isFinite(spd.days) && spd.days > 0) ? spd.days : 0
  let months = (Number.isFinite(spd.months) && spd.months > 0) ? spd.months : 0
  let years = (Number.isFinite(spd.years) && spd.years > 0) ? spd.years : 0

  //Return statement
  return years + months/12 + days/365.2425
}


/**
 * Computes effective playback speed multiplier matching `timeline_speed_utils.ts`.
 *
 * @param {RawScheduleSpeed} arg0_speed
 *
 * @returns {number}
 */
export function computeEffectiveSpeedForSchedule (arg0_speed: RawScheduleSpeed): number {
  //Convert from parameters
  let yps = computeSpeedYearsPerSec(arg0_speed)

  //Guard clauses
  if (yps <= 0)
    return 1

  //Return statement
  if (yps < 1)
    return Math.min(0.1, Math.max(0.01, yps*0.1))
  return Math.max(0.25, Math.min(100, yps/14))
}


/**
 * Normalises a schedule date object identically to `playback_scheduler_utils.ts`.
 *
 * @param {UfDateObject} arg0_date
 *
 * @returns {UfDateObject}
 */
function normaliseDate (arg0_date: UfDateObject): UfDateObject {
  //Convert from parameters
  let date = arg0_date

  //Declare local instance variables
  let month = Math.max(1, Math.min(12, Math.trunc(Number(date?.month) || 1)))
  let raw_year = Math.trunc(Number(date?.year))
  let year = (!Number.isFinite(raw_year) || raw_year === 0) ? 1 : Math.max(-10000, Math.min(9999, raw_year))
  let max_day = UfDate.getDaysInMonth(year, month)
  let day = Math.max(1, Math.min(max_day, Math.trunc(Number(date?.day) || 1)))

  //Return statement
  return { day, hour: 0, minute: 0, month, year }
}


/**
 * Compiles raw schedule items into an ordered real-time execution plan matching `compilePlaybackSchedule`.
 *
 * @param {RawScheduleItem[]} arg0_items
 * @param {number} [arg1_fallback_year=1950]
 *
 * @returns {PlannedScheduleSegment[]}
 */
export function compileScheduleItems (
  arg0_items: RawScheduleItem[],
  arg1_fallback_year: number = 1950
): PlannedScheduleSegment[] {
  //Convert from parameters
  let fallback_year = Number.isFinite(arg1_fallback_year) ? arg1_fallback_year : 1950
  let items = Array.isArray(arg0_items) ? arg0_items : []

  //Declare local instance variables
  let compiled: PlannedScheduleSegment[] = []
  let first_interval_year = fallback_year
  let has_any_delay = false

  //Function body
  for (let i = 0; i < items.length; i++) {
    let it = items[i]
    if (it.type === 'delay') {
      has_any_delay = true
    } else {
      let s_yr = UfDate.toFractionalYear(normaliseDate(it.startDate))
      let e_yr = UfDate.toFractionalYear(normaliseDate(it.endDate))
      let yps = computeSpeedYearsPerSec(it.speed)
      if (toContinuousYear(e_yr) > toContinuousYear(s_yr) + 1e-7 && yps > 0 && first_interval_year === fallback_year)
        first_interval_year = s_yr
    }
  }

  let ordered_items = has_any_delay
    ? items
    : [...items].sort((arg0_a, arg1_b) => {
        let a_c = toContinuousYear(UfDate.toFractionalYear(normaliseDate(arg0_a.startDate)))
        let b_c = toContinuousYear(UfDate.toFractionalYear(normaliseDate(arg1_b.startDate)))
        return a_c - b_c
      })

  let cursor_year = first_interval_year
  let cursor_cont = toContinuousYear(cursor_year)
  let real_cursor = 0

  for (let i = 0; i < ordered_items.length; i++) {
    let item = ordered_items[i]
    let kind: 'delay' | 'interval' = item.type === 'delay' ? 'delay' : 'interval'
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

    let start_year = UfDate.toFractionalYear(normaliseDate(item.startDate))
    let end_year = UfDate.toFractionalYear(normaliseDate(item.endDate))
    let start_cont = toContinuousYear(start_year)
    let end_cont = toContinuousYear(end_year)
    let yps = computeSpeedYearsPerSec(item.speed)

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
 * Evaluates a compiled schedule at real elapsed seconds `arg0_elapsed_sec`.
 *
 * @param {number} arg0_elapsed_sec
 * @param {PlannedScheduleSegment[]} arg1_compiled
 *
 * @returns {{ activeSeg: PlannedScheduleSegment | null; contYear: number; year: number }}
 */
export function evaluatePlannedScheduleAtSec (
  arg0_elapsed_sec: number,
  arg1_compiled: PlannedScheduleSegment[]
): { activeSeg: PlannedScheduleSegment | null; contYear: number; year: number } {
  //Convert from parameters
  let compiled = arg1_compiled
  let elapsed = Math.max(0, arg0_elapsed_sec)

  //Guard clauses
  if (compiled.length === 0)
    return { activeSeg: null, contYear: 1950, year: 1950 }

  //Declare local instance variables
  let last_seg = compiled[compiled.length - 1]
  let total_dur = last_seg.realEndSec

  //Function body
  if (elapsed >= total_dur - 1e-7) {
    return {
      activeSeg: last_seg,
      contYear: last_seg.endCont,
      year: fromContinuousYear(last_seg.endCont),
    }
  }

  let seg = compiled[0]
  for (let i = 0; i < compiled.length; i++) {
    let cand = compiled[i]
    if (elapsed >= cand.realStartSec - 1e-7 && elapsed < cand.realEndSec - 1e-7) {
      seg = cand
      break
    }
  }

  if (seg.kind === 'delay') {
    return {
      activeSeg: seg,
      contYear: seg.startCont,
      year: fromContinuousYear(seg.startCont),
    }
  }

  let local_t = Math.max(0, Math.min(seg.durationSec, elapsed - seg.realStartSec))
  let cont_yr = Math.min(seg.endCont, seg.startCont + local_t*seg.yps)

  //Return statement
  return {
    activeSeg: seg,
    contYear: cont_yr,
    year: fromContinuousYear(cont_yr),
  }
}


/**
 * Computes exact elapsed playback seconds when a compiled schedule first reaches `arg0_target_year`.
 *
 * @param {number} arg0_target_year
 * @param {PlannedScheduleSegment[]} arg1_compiled
 *
 * @returns {number | null}
 */
export function findElapsedSecForYear (
  arg0_target_year: number,
  arg1_compiled: PlannedScheduleSegment[]
): number | null {
  //Convert from parameters
  let compiled = arg1_compiled
  let target_cont = toContinuousYear(arg0_target_year)

  //Function body
  for (let i = 0; i < compiled.length; i++) {
    let seg = compiled[i]
    if (seg.kind !== 'interval')
      continue
    if (target_cont >= seg.startCont - 1e-6 && target_cont <= seg.endCont + 1e-6)
      return seg.realStartSec + Math.max(0, (target_cont - seg.startCont)/seg.yps)
  }

  //Return statement
  return null
}


/**
 * Formats seconds as a compact filename-safe `00h00m00s` timestamp.
 *
 * @param {number} arg0_sec
 *
 * @returns {string}
 */
export function formatFilenameTimestamp (arg0_sec: number): string {
  //Convert from parameters
  let total = Math.max(0, Math.round(arg0_sec))

  //Declare local instance variables
  let hours = Math.floor(total/3600)
  let mins = Math.floor((total%3600)/60)
  let secs = total%60

  //Return statement
  return `${String(hours).padStart(2, '0')}h${String(mins).padStart(2, '0')}m${String(secs).padStart(2, '0')}s`
}


/**
 * Generates ascending chronological pre-roll steps leading up to `arg0_start_sec`
 * so Stadestér label temporal hysteresis settles cleanly before slice frame 0.
 *
 * @param {number} arg0_start_sec
 * @param {PlannedScheduleSegment[]} arg1_compiled
 * @param {number} arg2_preroll_years
 * @param {number} arg3_max_steps
 *
 * @returns {PlannedPrerollStep[]}
 */
export function buildPrerollStepsForTime (
  arg0_start_sec: number,
  arg1_compiled: PlannedScheduleSegment[],
  arg2_preroll_years: number,
  arg3_max_steps: number
): PlannedPrerollStep[] {
  //Convert from parameters
  let compiled = arg1_compiled
  let max_steps = Math.max(0, Math.round(arg3_max_steps))
  let preroll_years = Math.max(0, arg2_preroll_years)
  let start_sec = arg0_start_sec

  //Guard clauses
  if (start_sec <= 1 || compiled.length === 0 || max_steps === 0 || preroll_years <= 0)
    return []

  //Declare local instance variables
  let start_eval = evaluatePlannedScheduleAtSec(start_sec, compiled)
  let first_interval = compiled.find((arg0_s) => arg0_s.kind === 'interval')
  if (!first_interval)
    return []

  let min_cont = first_interval.startCont
  let target_cont = start_eval.contYear
  let span_avail = Math.max(0, target_cont - min_cont)
  if (span_avail < 1)
    return []

  let target_int_yr = Math.trunc(fromContinuousYear(target_cont)) || 1
  let target_int_cont = toContinuousYear(target_int_yr)
  let actual_span = Math.min(preroll_years, Math.max(0, target_int_cont - min_cont))
  if (actual_span < 1)
    return []

  let step_count = Math.min(max_steps, Math.max(1, Math.floor(actual_span)))
  let year_stride = Math.max(1, Math.round(actual_span/step_count))
  let steps: PlannedPrerollStep[] = []
  let seen_int_years = new Set<number>()

  //Walk strictly chronological integer years ending at `target_int_yr - year_stride`
  //(for 1-year stride, this ALWAYS ends at `target_int_yr - 1`, guaranteeing identical
  //Stadestér + national-label hysteresis across slice boundaries and Chromium reference captures).
  for (let i = step_count; i >= 1; i--) {
    let c_yr = target_int_cont - i*year_stride
    if (c_yr < min_cont)
      continue
    let hist_yr = fromContinuousYear(c_yr)
    let int_yr = Math.trunc(hist_yr) || 1
    if (int_yr >= target_int_yr || seen_int_years.has(int_yr))
      continue
    seen_int_years.add(int_yr)

    let seg = first_interval
    for (let x = 0; x < compiled.length; x++) {
      let cand = compiled[x]
      if (cand.kind === 'interval' && c_yr >= cand.startCont - 1e-6 && c_yr <= cand.endCont + 1e-6) {
        seg = cand
        break
      }
    }
    steps.push({
      playbackSpeed: computeEffectiveSpeedForSchedule(seg.speed),
      playbackYearsPerSec: seg.yps,
      year: int_yr,
    })
  }

  //Return statement
  return steps
}


/**
 * Builds the complete chunk + GOP-aligned parallel sub-segment render plan for a regional JSON preset.
 *
 * @param {BuildRenderPlanOptions} arg0_options
 *
 * @returns {RenderPlan}
 */
export function buildRenderPlan (arg0_options: BuildRenderPlanOptions): RenderPlan {
  //Convert from parameters
  let opts = arg0_options

  //Declare local instance variables
  let abs_path = path.resolve(opts.presetPath)
  let raw_json = fs.readFileSync(abs_path, 'utf8')
  let parsed = JSON.parse(raw_json)
  let preset_name = path.basename(abs_path, path.extname(abs_path))
  let items: RawScheduleItem[] = parsed?.localStorage?.userSettings?.timeline?.playbackScheduler?.items || []
  let compiled = compileScheduleItems(items)

  if (compiled.length === 0)
    throw new Error(`[RenderSchedulePlanner] Preset "${preset_name}" contains no valid playbackScheduler segments.`)

  let total_sched_sec = compiled[compiled.length - 1].realEndSec
  let total_sched_frames = Math.max(1, Math.round((total_sched_sec*opts.fpsNum)/opts.fpsDen))

  let win_start_sec = Math.max(0, Math.min(total_sched_sec, opts.startSec ?? 0))
  let win_end_sec = opts.durationSec !== undefined && opts.durationSec > 0
    ? Math.min(total_sched_sec, win_start_sec + opts.durationSec)
    : total_sched_sec

  let win_start_frame = Math.max(0, Math.min(total_sched_frames - 1, Math.round((win_start_sec*opts.fpsNum)/opts.fpsDen)))
  let win_end_frame = Math.max(win_start_frame + 1, Math.min(total_sched_frames, Math.round((win_end_sec*opts.fpsNum)/opts.fpsDen)))

  let chunk_frames_target = Math.max(1, Math.round((opts.chunkDurationSec*opts.fpsNum)/opts.fpsDen))
  let gop = Math.max(1, Math.round(opts.gopFrames || 48))
  let slices_per_chunk = Math.max(1, Math.round(opts.slicesPerChunk || 4))
  let chunks: PlannedRenderChunk[] = []
  let chunk_idx = 0

  //Function body
  for (let c_start = win_start_frame; c_start < win_end_frame; c_start += chunk_frames_target) {
    let c_end = Math.min(win_end_frame, c_start + chunk_frames_target)
    let c_frames = c_end - c_start
    let c_start_sec = (c_start*opts.fpsDen)/opts.fpsNum
    let c_end_sec = (c_end*opts.fpsDen)/opts.fpsNum

    let eff_slices = Math.min(slices_per_chunk, Math.max(1, Math.floor(c_frames/Math.max(gop, 24))))
    let raw_slice_frames = Math.ceil(c_frames/eff_slices)
    let aligned_slice_frames = Math.max(gop, Math.ceil(raw_slice_frames/gop)*gop)
    let slices: PlannedRenderSlice[] = []
    let s_idx = 0

    for (let s_start = c_start; s_start < c_end; s_start += aligned_slice_frames) {
      let s_end = Math.min(c_end, s_start + aligned_slice_frames)
      //Absorb tiny tail slices (< gop frames) into the previous slice when possible
      if ((c_end - s_end) > 0 && (c_end - s_end) < gop)
        s_end = c_end

      let s_start_sec = (s_start*opts.fpsDen)/opts.fpsNum
      let s_end_sec = (s_end*opts.fpsDen)/opts.fpsNum
      let s_eval = evaluatePlannedScheduleAtSec(s_start_sec, compiled)
      let preroll_steps = s_start > 0
        ? buildPrerollStepsForTime(s_start_sec, compiled, opts.prerollYears, opts.prerollMaxSteps)
        : []

      slices.push({
        chunkIndex: chunk_idx,
        endFrameExclusive: s_end,
        endSec: s_end_sec,
        frameCount: s_end - s_start,
        prerollSteps: preroll_steps,
        sliceId: `${preset_name}_c${String(chunk_idx + 1).padStart(2, '0')}_s${String(s_idx + 1).padStart(2, '0')}`,
        sliceIndexInChunk: s_idx,
        startFrame: s_start,
        startSec: s_start_sec,
        startYear: s_eval.year,
      })

      s_idx++
      if (s_end >= c_end)
        break
    }

    let ts_start = formatFilenameTimestamp(c_start_sec)
    let ts_end = formatFilenameTimestamp(c_end_sec)
    let filename = `${preset_name}_chunk_${String(chunk_idx + 1).padStart(2, '0')}_${ts_start}_${ts_end}.${opts.format}`

    chunks.push({
      chunkIndex: chunk_idx,
      durationSec: c_end_sec - c_start_sec,
      endFrameExclusive: c_end,
      endSec: c_end_sec,
      filename,
      frameCount: c_frames,
      slices,
      startFrame: c_start,
      startSec: c_start_sec,
    })
    chunk_idx++
  }

  //Return statement
  return {
    chunks,
    compiledSegments: compiled,
    fpsDen: opts.fpsDen,
    fpsNum: opts.fpsNum,
    presetName: preset_name,
    presetPath: abs_path,
    rawSettingsJson: raw_json,
    totalScheduleDurationSec: total_sched_sec,
    totalWindowFrames: win_end_frame - win_start_frame,
    windowDurationSec: ((win_end_frame - win_start_frame)*opts.fpsDen)/opts.fpsNum,
    windowEndFrameExclusive: win_end_frame,
    windowStartFrame: win_start_frame,
  }
}

