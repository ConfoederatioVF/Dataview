import type { StadesterDisplayOptions } from '../geopng/types.ts'
import { UfDate } from '../utils/uf_date.ts'
import { getPrimaryCityName, isCorruptedCityName, stripBracketedPostfixes } from './city_name_framework.ts'

export interface StadesterDateQuery {
  dateKey: string
  day?: number
  month?: number
  year: number
}

/**
 * Resolves a fractional timeline year into the canonical calendar `{ year, month, day, dateKey }`
 * matching `UfDate.fromFractionalYear` and `useHistoricalBorders` alignment.
 *
 * @param {number} arg0_year
 * @param {boolean} [arg1_is_playing=false]
 * @param {number} [arg2_playback_speed=1]
 * @param {number} [arg3_explicit_month]
 * @param {number} [arg4_explicit_day]
 *
 * @returns {StadesterDateQuery}
 */
export let resolveStadesterDateQuery = function (
  arg0_year: number,
  arg1_is_playing: boolean = false,
  arg2_playback_speed: number = 1,
  arg3_explicit_month?: number,
  arg4_explicit_day?: number
): StadesterDateQuery {
  //Convert from parameters
  let explicit_day = arg4_explicit_day
  let explicit_month = arg3_explicit_month
  let is_playing = Boolean(arg1_is_playing)
  let playback_speed = (arg2_playback_speed !== undefined && Number.isFinite(arg2_playback_speed))
    ? arg2_playback_speed
    : 1
  let raw_year = (arg0_year !== undefined && Number.isFinite(arg0_year)) ? arg0_year : 1950

  //Declare local instance variables
  let date_obj = UfDate.fromFractionalYear(raw_year)
  let day: number | undefined
  let month: number | undefined
  let year = date_obj.year === 0 ? 1 : date_obj.year

  //Function body
  //During active playback, settlement populations remain strictly annual while capital status reconciles
  //live from daily border frames, avoiding 15-60x/s daily HTTP storms and abort starvation on slow speeds.
  if (explicit_month !== undefined || explicit_day !== undefined) {
    month = explicit_month
    day = explicit_day
  } else if (!is_playing) {
    if (date_obj.month > 1 || date_obj.day > 1) {
      month = date_obj.month
      day = date_obj.day
    }
  }

  let date_key = day !== undefined
    ? `${year}-${month ?? 1}-${day}`
    : (month !== undefined ? `${year}-${month}` : String(year))

  //Return statement
  return {
    dateKey: date_key,
    day,
    month,
    year,
  }
}


/**
 * Computes the next distinct calendar years along the active timelapse trajectory
 * (respecting playback speed and optional keyframe snapping) while skipping year 0.
 *
 * @param {number} arg0_year
 * @param {number} arg1_frac_year
 * @param {number} arg2_playback_speed
 * @param {boolean} arg3_snap_to_keyframes
 * @param {number[]} [arg4_keyframes]
 * @param {number} [arg5_count=4]
 *
 * @returns {number[]}
 */
export let computeUpcomingPlaybackYears = function (
  arg0_year: number,
  arg1_frac_year: number,
  arg2_playback_speed: number,
  arg3_snap_to_keyframes: boolean,
  arg4_keyframes?: number[],
  arg5_count: number = 4
): number[] {
  //Convert from parameters
  let count = Math.max(1, arg5_count)
  let frac_year = arg1_frac_year
  let keyframes = arg4_keyframes
  let playback_speed = (arg2_playback_speed !== undefined && Number.isFinite(arg2_playback_speed)) ? arg2_playback_speed : 1
  let snap_to_keyframes = Boolean(arg3_snap_to_keyframes)
  let year = arg0_year

  //Declare local instance variables
  let seen_yrs = new Set<number>([year])
  let upcoming: number[] = []

  //Function body
  if (snap_to_keyframes && keyframes && keyframes.length > 0) {
    for (let i = 0; i < keyframes.length && upcoming.length < count; i++) {
      let kf_yr = resolveStadesterDateQuery(keyframes[i], true, playback_speed).year
      if (kf_yr > year && !seen_yrs.has(kf_yr)) {
        seen_yrs.add(kf_yr)
        upcoming.push(kf_yr)
      }
    }
    return upcoming
  }

  let spd = Math.max(0.1, playback_speed)
  let curr_pos = UfDate.yearToTimelinePosition(frac_year)
  let step_pos = Math.max(0.0005, (1/25)*spd*0.05)

  for (let k = 1; k <= count + 2 && upcoming.length < count; k++) {
    let next_pos = Math.min(1, curr_pos + k*step_pos)
    let cand_frac = UfDate.timelinePositionToYear(next_pos)
    let cand_yr = resolveStadesterDateQuery(cand_frac, true, spd).year
    if (!seen_yrs.has(cand_yr)) {
      seen_yrs.add(cand_yr)
      upcoming.push(cand_yr)
    }
  }
  let max_prefetch_yr = UfDate.getCurrentGmtDate().year
  for (let step = 1; upcoming.length < count; step++) {
    let cand_yr = (year + step) === 0 ? 1 : (year + step)
    if (cand_yr > max_prefetch_yr)
      break
    if (!seen_yrs.has(cand_yr)) {
      seen_yrs.add(cand_yr)
      upcoming.push(cand_yr)
    }
  }

  //Return statement
  return upcoming
}

/**
 * Counts the number of diacritical or non-ASCII characters in a given string.
 *
 * @param {string} arg0_str
 *
 * @returns {number}
 */
export let countDiacritics = function (arg0_str: string): number {
  //Convert from parameters
  let str = arg0_str

  //Guard clauses
  if (!str)
    return 0

  //Function body
  let matches = str.match(/[^\u0000-\u007F]/g)

  //Return statement
  return matches ? matches.length : 0
}

/**
 * Normalises a city name for phonetic and root comparison, stripping articles, stroke letters, and combining accents.
 *
 * @param {string} arg0_str
 *
 * @returns {string}
 */
export let normalizeForComparison = function (arg0_str: string): string {
  //Convert from parameters
  let str = arg0_str

  //Guard clauses
  if (!str)
    return ''

  //Function body
  let res = str.toLowerCase()
  res = res.replace(/ł/g, 'l').replace(/đ/g, 'd').replace(/ø/g, 'o').replace(/ß/g, 'ss')
  res = res.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  res = res.replace(/['’‘`´^]/g, '')
  res = res.replace(/[-_,.]/g, ' ')
  res = res.trim()
  res = res.replace(/^(al|el|ad|ar|as|at|az|an|ash|esh|ed|en|ez)\s+/i, '')
  res = res.replace(/iyah$/, 'iya').replace(/iyyah$/, 'iya').replace(/ah$/, 'a')
  res = res.replace(/\s+/g, ' ').trim()

  //Return statement
  return res
}

/**
 * Picks the optimal candidate city display name based on dataset display options.
 * Disqualifies unknown unicode characters (\uFFFD), removes parenthetical () and square-bracketed [] postfixes,
 * and prioritises authentic native diacritics unless prefer_least_diacritics is true.
 *
 * @param {string} arg0_name
 * @param {string | string[]} [arg1_other_names]
 * @param {StadesterDisplayOptions} [arg2_options]
 *
 * @returns {string}
 */
export let pickBestCityDisplayName = function (
  arg0_name: string,
  arg1_other_names?: string | string[],
  arg2_options?: StadesterDisplayOptions
): string {
  //Convert from parameters
  let name = arg0_name
  let options = (arg2_options) ? arg2_options : {}
  let other_names = arg1_other_names

  //Guard clauses (check cheap fast path before allocating candidate tracking collections)
  if (!name)
    return ''

  let prefer_least_diacritics = options.prefer_least_diacritics === true
  let strip_parentheses = options.strip_parentheses !== false
  let skip_unknown_unicode = options.skip_unknown_unicode !== false
  let clean_direct_name = strip_parentheses ? stripBracketedPostfixes(name) : name.trim()
  let has_other_names = (Array.isArray(other_names) && other_names.length > 0) || (typeof other_names === 'string' && other_names.trim().length > 0)

  if (!name.includes(';') && (!has_other_names || !prefer_least_diacritics) && clean_direct_name && !isCorruptedCityName(clean_direct_name))
    return clean_direct_name

  //Zero-allocation fast path when prefer_least_diacritics is off: returns first valid semicolon primary segment
  if (!prefer_least_diacritics) {
    let segs = name.split(';')
    for (let i = 0; i < segs.length; i++) {
      let cand = segs[i].trim()
      if (!cand)
        continue
      if (strip_parentheses)
        cand = stripBracketedPostfixes(cand)
      if (!cand)
        continue
      if (skip_unknown_unicode && isCorruptedCityName(cand))
        continue
      if (!isCorruptedCityName(cand))
        return cand
    }
  }

  //Declare local instance variables
  let alt_candidates: string[] = []
  let candidate_index = new Map<string, number>()
  let candidates: string[] = []
  let primary_candidates: string[] = []
  let primary_norms = new Set<string>()
  let raw_alts: string[] = []
  let raw_primary: string[] = []
  let seen_lower = new Set<string>()

  //Function body
  //1. Extract all semicolon-delimited names from primary name string
  raw_primary = name.split(';')
  for (let i = 0; i < raw_primary.length; i++) {
    let candidate = raw_primary[i].trim()
    if (!candidate)
      continue
    if (strip_parentheses)
      candidate = stripBracketedPostfixes(candidate)
    if (!candidate)
      continue
    if (skip_unknown_unicode && isCorruptedCityName(candidate))
      continue
    let low = candidate.toLowerCase()
    if (!seen_lower.has(low)) {
      seen_lower.add(low)
      primary_candidates.push(candidate)
      let norm_p = normalizeForComparison(candidate)
      if (norm_p)
        primary_norms.add(norm_p)
    }
  }

  //2. Extract alternative names (only accept matching phonetic forms unless primary was entirely corrupted)
  if (Array.isArray(other_names)) {
    for (let i = 0; i < other_names.length; i++) {
      if (other_names[i])
        raw_alts.push(...String(other_names[i]).split(';'))
    }
  } else if (typeof other_names === 'string' && other_names.trim()) {
    raw_alts.push(...other_names.split(';'))
  }

  for (let i = 0; i < raw_alts.length; i++) {
    let candidate = raw_alts[i].trim()
    if (!candidate)
      continue
    if (strip_parentheses)
      candidate = stripBracketedPostfixes(candidate)
    if (!candidate)
      continue
    if (skip_unknown_unicode && isCorruptedCityName(candidate))
      continue
    alt_candidates.push(candidate)
  }

  candidates = [...primary_candidates]
  if (primary_candidates.length > 0) {
    for (let i = 0; i < alt_candidates.length; i++) {
      let alt = alt_candidates[i]
      let low = alt.toLowerCase()
      if (seen_lower.has(low))
        continue
      let norm_alt = normalizeForComparison(alt)
      if (norm_alt && primary_norms.has(norm_alt)) {
        seen_lower.add(low)
        candidates.push(alt)
      }
    }
  } else {
    for (let i = 0; i < alt_candidates.length; i++) {
      let alt = alt_candidates[i]
      let low = alt.toLowerCase()
      if (!seen_lower.has(low)) {
        seen_lower.add(low)
        candidates.push(alt)
      }
    }
  }

  if (candidates.length === 0)
    return strip_parentheses ? stripBracketedPostfixes(name) : name

  //3. Select candidate: if prefer_least_diacritics is explicitly enabled, sort by fewest diacritics
  // while preserving original order on ties; otherwise keep the authoritative first candidate.
  if (candidates.length > 1) {
    for (let i = 0; i < candidates.length; i++) {
      if (!candidate_index.has(candidates[i]))
        candidate_index.set(candidates[i], i)
    }

    if (prefer_least_diacritics) {
      candidates.sort((arg0_a, arg0_b) => {
        let count_a = countDiacritics(arg0_a)
        let count_b = countDiacritics(arg0_b)
        if (count_a !== count_b)
          return count_a - count_b
        return (candidate_index.get(arg0_a) ?? 0) - (candidate_index.get(arg0_b) ?? 0)
      })
    }
  }

  //Return statement
  let chosen = candidates[0]
  if (chosen && !isCorruptedCityName(chosen))
    return chosen

  let fallback = getPrimaryCityName(name)
  return strip_parentheses ? stripBracketedPostfixes(fallback) : fallback
}
