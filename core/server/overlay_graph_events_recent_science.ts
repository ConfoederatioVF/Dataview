/**
 * Strategic weekly Science event extractor for modern Wikipedia `<YEAR>_in_science` pages
 * (2023–2025), enforcing at most one strategically selected milestone per calendar week
 * while honouring British English structural date rules and excluding dates of death.
 *
 * @module core/server/overlay_graph_events_recent_science
 */

import type { OverlayGraphEventCategory } from './overlay_graph_cache_types.ts'
import {
  buildEventSemanticTokens,
  convertMathTagsToPlainText,
  isDateOfDeathEvent,
  preprocessTimelineWikitext,
} from './overlay_graph_events_science_helpers.ts'

export interface RecentSciencePageSpec {
  title: string
  year: number
}

export interface RecentScienceConfig {
  highValueKeywords: string[]
  lowValueKeywords: string[]
  maxPerWeek: number
  pages: RecentSciencePageSpec[]
}

export interface RecentScienceCandidate {
  category: OverlayGraphEventCategory
  date_label: string
  day: number
  is_supplemental: boolean
  month_idx: number
  raw_links: string[]
  score: number
  text: string
  week_key: string
  year: number
}

interface IllustratedHighlight {
  day: number
  month_idx: number
  tokens: Set<string>
}

let MONTH_CANONICAL_NAMES: string[] = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
let MONTH_LOOKUP: Record<string, number> = {
  apr: 3, april: 3,
  aug: 7, august: 7,
  dec: 11, december: 11,
  feb: 1, february: 1,
  jan: 0, january: 0,
  jul: 6, july: 6,
  jun: 5, june: 5,
  mar: 2, march: 2,
  may: 4,
  nov: 10, november: 10,
  oct: 9, october: 9,
  sep: 8, sept: 8, september: 8,
}
let MONTH_REGEX_SRC = '(?:January|February|March|April|May|June|July|August|September|October|November|December)'


/**
 * Builds a canonical British English exact calendar date (`14 April 2023AD`) and fractional year.
 *
 * @param {number} arg0_year
 * @param {number} arg1_month_idx
 * @param {number} arg2_day
 *
 * @returns {{ date_label: string; fractional_year: number }}
 */
function buildExactYearDate (
  arg0_year: number,
  arg1_month_idx: number,
  arg2_day: number
): { date_label: string; fractional_year: number } {
  //Convert from parameters
  let day = Math.max(1, Math.min(31, Math.round(arg2_day)))
  let month_idx = Math.max(0, Math.min(11, Math.round(arg1_month_idx)))
  let year = Math.round(arg0_year)

  //Declare local instance variables
  let abs_yr = Math.abs(year)
  let era = year < 0 ? 'BC' : 'AD'
  let frac = (month_idx/12) + ((day - 1)/365.25)
  let fractional_year = Math.round((year + frac)*1000)/1000
  let month_name = MONTH_CANONICAL_NAMES[month_idx]

  //Return statement
  return {
    date_label: `${day} ${month_name} ${abs_yr}${era}`,
    fractional_year,
  }
}


/**
 * Cleans MediaWiki markup specific to 2023–2025 `YYYY_in_science` pages (including `{{vanchor}}`,
 * `{{tooltip}}`, `{{CO2}}`, `{{mp}}`/`{{mpl}}`, `{{convert}}`, and `{{okina}}`).
 *
 * @param {string} arg0_raw
 *
 * @returns {string}
 */
function cleanRecentScienceWikitext (arg0_raw: string): string {
  //Convert from parameters
  let s = String(arg0_raw || '')

  //Function body
  s = convertMathTagsToPlainText(s)
  s = s.replace(/<br\s*\/?>/gi, ' ')
  s = s.replace(/<\/?[a-z][^>]*>/gi, '')

  for (let pass = 0; pass < 4; pass++) {
    s = s.replace(/\{\{vanchor\|([^|}]+)(?:\|[^}]*)?\}\}/gi, '$1')
    s = s.replace(/\{\{tooltip\|([^|}]+)\|[^}]*\}\}/gi, '$1')
    s = s.replace(/\{\{co2\}\}/gi, 'CO₂')
    s = s.replace(/\{\{okina\}\}/gi, 'ʻ')
    s = s.replace(/\{\{(?:mp|mpl)\|([^|}]+)\|([^|}]+)(?:\|[^}]*)?\}\}/gi, '$1$2')
    s = s.replace(/\{\{pi\}\}/gi, 'π')
    s = s.replace(/\{\{frac\|([^|}]+)\|([^|}]+)\|([^|}]+)\}\}/gi, '$1 $2/$3')
    s = s.replace(/\{\{frac\|([^|}]+)\|([^|}]+)\}\}/gi, '$1/$2')
    s = s.replace(/\{\{(?:convert|cvt)\|([^|}]+)\|(?:to|-|–)\|([^|}]+)\|([^|}]+)(?:\|[^}]*)?\}\}/gi, (_arg0_m, arg1_a, arg2_b, arg3_unit) => {
      let unit = String(arg3_unit || '').trim()
      if (/^c(?:-change)?$/i.test(unit))
        unit = '°C'
      else if (/^f(?:-change)?$/i.test(unit))
        unit = '°F'
      return `${String(arg1_a || '').trim()}–${String(arg2_b || '').trim()} ${unit}`
    })
    s = s.replace(/\{\{(?:convert|cvt)\|([^|}]+)\|([^|}]+)(?:\|[^}]*)?\}\}/gi, (_arg0_m, arg1_val, arg2_unit) => {
      let unit = String(arg2_unit || '').trim()
      if (/^c(?:-change)?$/i.test(unit))
        unit = '°C'
      else if (/^f(?:-change)?$/i.test(unit))
        unit = '°F'
      return `${String(arg1_val || '').trim()} ${unit}`
    })
    s = s.replace(/\{\{(?:nowrap|small|lang(?:-[a-z-]+)?|ill|link-interwiki|sortname|nihongo|transl)\|([^|}]+)(?:\|([^|}]+))?[^}]*\}\}/gi, (arg0_m, arg1_a, arg2_b) => {
      let low = arg0_m.toLowerCase()
      if (low.startsWith('{{lang') || low.startsWith('{{transl'))
        return arg2_b || arg1_a || ''
      if (low.startsWith('{{sortname'))
        return `${arg1_a || ''} ${arg2_b || ''}`.trim()
      return arg1_a || ''
    })
    s = s.replace(/\{\{[^{}]*\}\}/g, '')
  }

  s = s.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
  s = s.replace(/\[\[([^\]]+)\]\]/g, '$1')
  s = s.replace(/\[https?:\/\/[^\s\]]+\s+([^\]]+)\]/gi, '$1')
  s = s.replace(/\[https?:\/\/[^\s\]]+\]/gi, '')
  s = s.replace(/'''?/g, '')
  s = s.replace(/&nbsp;|&#160;/g, ' ')
  s = s.replace(/&ndash;|&#8211;/g, '–')
  s = s.replace(/&mdash;|&#8212;/g, '—')
  s = s.replace(/&amp;/g, '&')
  s = s.replace(/&quot;/g, '"')
  s = s.replace(/&#39;|&apos;/g, '\'')
  s = s.replace(/&minus;/g, '-')
  s = s.replace(/\s+/g, ' ').trim()
  s = s.replace(/\(\s*(?:see\s+(?:above|below)|[0-3]?\d\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?)\s*\)/gi, '')
  s = s.replace(/\(\s*\)/g, '').replace(/\s+([,.;:])/g, '$1').trim()
  s = s.replace(/^[*:\s;–—-]+/, '').trim()

  //Return statement
  return s
}


/**
 * Computes the ISO 8601 week identifier (`YYYY-Www`, UTC) for a given calendar date.
 *
 * @param {number} arg0_year
 * @param {number} arg1_month_idx
 * @param {number} arg2_day
 *
 * @returns {string}
 */
export function computeIsoWeekKey (
  arg0_year: number,
  arg1_month_idx: number,
  arg2_day: number
): string {
  //Convert from parameters
  let day = Math.max(1, Math.min(31, Math.round(arg2_day)))
  let month_idx = Math.max(0, Math.min(11, Math.round(arg1_month_idx)))
  let year = Math.round(arg0_year)

  //Declare local instance variables
  let dt = new Date(Date.UTC(year, month_idx, day))
  let day_num = dt.getUTCDay() || 7

  //Function body
  dt.setUTCDate(dt.getUTCDate() + 4 - day_num)
  let iso_year = dt.getUTCFullYear()
  let year_start = new Date(Date.UTC(iso_year, 0, 1))
  let week_num = Math.ceil((((dt.getTime() - year_start.getTime())/86400000) + 1)/7)

  //Return statement
  return `${iso_year}-W${String(week_num).padStart(2, '0')}`
}


/**
 * Extracts editor-featured `[[File:...|thumb|D Month: ...]]` highlight captions from a
 * Wikipedia `YYYY_in_science` page so those flagship breakthroughs receive priority scoring.
 *
 * @param {string} arg0_wikitext
 *
 * @returns {IllustratedHighlight[]}
 */
function extractIllustratedHighlights (arg0_wikitext: string): IllustratedHighlight[] {
  //Convert from parameters
  let wt = String(arg0_wikitext || '')

  //Declare local instance variables
  let highlights: IllustratedHighlight[] = []
  let lines = wt.split(/\r?\n/)
  let re_dm = new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_REGEX_SRC})\\b`, 'i')
  let re_md = new RegExp(`\\b(${MONTH_REGEX_SRC})\\s+(\\d{1,2})\\b`, 'i')

  //Function body
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i].trim()
    if (!/^\[\[(?:File|Image):/i.test(l))
      continue
    if (/image version of this section|science summary for/i.test(l))
      continue
    let cleaned = cleanRecentScienceWikitext(l.replace(/^\[\[(?:File|Image):[^|]+\|/i, '').replace(/\]\]$/, ''))
    let day = -1
    let month_idx = -1
    let dm = cleaned.match(re_dm)
    if (dm) {
      day = parseInt(dm[1], 10)
      month_idx = MONTH_LOOKUP[dm[2].toLowerCase()] ?? -1
    } else {
      let md = cleaned.match(re_md)
      if (md) {
        month_idx = MONTH_LOOKUP[md[1].toLowerCase()] ?? -1
        day = parseInt(md[2], 10)
      }
    }
    if (month_idx >= 0 && day >= 1 && day <= 31) {
      highlights.push({
        day,
        month_idx,
        tokens: buildEventSemanticTokens(cleaned),
      })
    }
  }

  //Return statement
  return highlights
}


/**
 * Extracts occupied ISO week keys from existing Science events within the covered year range.
 *
 * @param {Array<{ category: OverlayGraphEventCategory; date_label?: string; year: number }>} arg0_existing
 * @param {Set<number>} arg1_target_years
 *
 * @returns {Set<string>}
 */
function getOccupiedWeeksFromExisting (
  arg0_existing: Array<{ category: OverlayGraphEventCategory; date_label?: string; year: number }>,
  arg1_target_years: Set<number>
): Set<string> {
  //Convert from parameters
  let existing = arg0_existing
  let target_years = arg1_target_years

  //Declare local instance variables
  let occupied = new Set<string>()
  let re_dm = new RegExp(`^(\\d{1,2})(?:–\\d{1,2})?\\s+(${MONTH_REGEX_SRC})\\s+(\\d{4})AD$`, 'i')

  //Function body
  for (let i = 0; i < existing.length; i++) {
    let ev = existing[i]
    if (ev.category !== 2)
      continue
    let int_yr = Math.trunc(ev.year)
    if (!target_years.has(int_yr) || !ev.date_label)
      continue
    let m = ev.date_label.trim().match(re_dm)
    if (!m)
      continue
    let day = parseInt(m[1], 10)
    let m_idx = MONTH_LOOKUP[m[2].toLowerCase()]
    let yr = parseInt(m[3], 10)
    if (m_idx !== undefined && day >= 1 && day <= 31)
      occupied.add(computeIsoWeekKey(yr, m_idx, day))
  }

  //Return statement
  return occupied
}


/**
 * Returns whether a keyword needle appears at a word-start boundary inside lowercase text.
 *
 * @param {string} arg0_text
 * @param {string} arg1_needle
 *
 * @returns {boolean}
 */
function hasWordStartHit (arg0_text: string, arg1_needle: string): boolean {
  //Convert from parameters
  let needle = arg1_needle
  let text = arg0_text

  //Declare local instance variables
  let pos = 0

  //Function body
  for (let guard = 0; guard < 24; guard++) {
    let idx = text.indexOf(needle, pos)
    if (idx === -1)
      return false
    if (idx === 0 || !/[a-z]/.test(text[idx - 1]))
      return true
    pos = idx + 1
  }

  //Return statement
  return false
}


/**
 * Parses a Wikipedia `YYYY_in_science` (or quarterly subpage) wikitext into scored, exact-dated
 * Science event candidates.
 *
 * @param {string} arg0_wikitext
 * @param {number} arg1_year
 * @param {RecentScienceConfig} arg2_cfg
 *
 * @returns {RecentScienceCandidate[]}
 */
export function parseRecentScienceYearCandidates (
  arg0_wikitext: string,
  arg1_year: number,
  arg2_cfg: RecentScienceConfig
): RecentScienceCandidate[] {
  //Convert from parameters
  let cfg = arg2_cfg
  let wt = preprocessTimelineWikitext(arg0_wikitext)
  let year = Math.round(arg1_year)

  //Declare local instance variables
  let active_day: number | null = null
  let active_month: number | null = null
  let candidates: RecentScienceCandidate[] = []
  let highlights = extractIllustratedHighlights(wt)
  let in_skipped = false
  let lines = wt.split(/\r?\n/)
  let re_dm = new RegExp(`^(\\d{1,2})(?:\\s*[–-]\\s*\\d{1,2})?\\s+(${MONTH_REGEX_SRC})(?:\\s*[–—:-]\\s*(.*)|$)`, 'i')
  let re_md = new RegExp(`^(${MONTH_REGEX_SRC})\\s+(\\d{1,2})(?:\\s*[–-]\\s*\\d{1,2})?(?:\\s*[–—:-]\\s*(.*)|$)`, 'i')

  let pushCandidate = (arg0_raw_bullet: string, arg1_text: string, arg2_month_idx: number, arg3_day: number): void => {
    let text = arg1_text.trim()
    if (text.length < 18 || isDateOfDeathEvent(text))
      return
    if (/^(?:press release|university press release|study|preprint|see also|main article)\s*:/i.test(text))
      return
    let links = extractLinksCount(arg0_raw_bullet)
    let date_info = buildExactYearDate(year, arg2_month_idx, arg3_day)
    let score = scoreRecentScienceEvent(text, links, arg2_month_idx, arg3_day, highlights, cfg)
    candidates.push({
      category: 2,
      date_label: date_info.date_label,
      day: arg3_day,
      is_supplemental: true,
      month_idx: arg2_month_idx,
      raw_links: [],
      score,
      text,
      week_key: computeIsoWeekKey(year, arg2_month_idx, arg3_day),
      year: date_info.fractional_year,
    })
  }

  //Function body
  for (let i = 0; i < lines.length; i++) {
    let raw = lines[i].trim()
    if (!raw)
      continue

    let hm = raw.match(/^(={2,4})\s*(.+?)\s*\1$/)
    if (hm) {
      let level = hm[1].length
      let h_clean = cleanRecentScienceWikitext(hm[2]).toLowerCase()
      if (level === 2) {
        in_skipped = /\b(?:predicted|scheduled|awards?|deaths?|births?|see also|references?|external links?|notes?|date unknown)\b/.test(h_clean)
        active_month = null
        active_day = null
      } else if (/\b(?:predicted|scheduled|awards?|deaths?|births?|date unknown|undated)\b/.test(h_clean)) {
        in_skipped = true
      } else if (MONTH_LOOKUP[h_clean] !== undefined) {
        in_skipped = false
        active_month = MONTH_LOOKUP[h_clean]
        active_day = null
      }
      continue
    }

    if (in_skipped)
      continue

    let bm = raw.match(/^(\*{1,3})\s*(.+)$/)
    if (!bm)
      continue

    let depth = bm[1].length
    let raw_body = bm[2]
    let cleaned = cleanRecentScienceWikitext(raw_body)
    if (!cleaned)
      continue

    if (depth === 1) {
      let dm = cleaned.match(re_dm)
      if (dm) {
        let day_val = parseInt(dm[1], 10)
        let m_idx = MONTH_LOOKUP[dm[2].toLowerCase()]
        let rest = (dm[3] || '').trim()
        if (m_idx !== undefined && day_val >= 1 && day_val <= 31) {
          active_month = m_idx
          active_day = day_val
          if (rest.length >= 18)
            pushCandidate(raw_body, rest, m_idx, day_val)
          continue
        }
      }
      let md = cleaned.match(re_md)
      if (md) {
        let m_idx = MONTH_LOOKUP[md[1].toLowerCase()]
        let day_val = parseInt(md[2], 10)
        let rest = (md[3] || '').trim()
        if (m_idx !== undefined && day_val >= 1 && day_val <= 31) {
          active_month = m_idx
          active_day = day_val
          if (rest.length >= 18)
            pushCandidate(raw_body, rest, m_idx, day_val)
          continue
        }
      }
      continue
    }

    //Level-2/3 `**` / `***` event inheriting parent `* D Month` date
    if (depth >= 2 && active_month !== null && active_day !== null)
      pushCandidate(raw_body, cleaned, active_month, active_day)
  }

  //Return statement
  return candidates
}


/**
 * Counts distinct non-date Wikipedia article links inside a raw bullet as a proxy for concrete subject density.
 *
 * @param {string} arg0_raw_bullet
 *
 * @returns {number}
 */
function extractLinksCount (arg0_raw_bullet: string): number {
  //Convert from parameters
  let raw = String(arg0_raw_bullet || '')

  //Declare local instance variables
  let m: RegExpExecArray | null
  let re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g
  let seen = new Set<string>()

  //Function body
  for (let guard = 0; guard < 30 && (m = re.exec(raw)) !== null; guard++) {
    let t = m[1].trim().toLowerCase()
    if (!t || t.includes(':'))
      continue
    seen.add(t)
  }

  //Return statement
  return seen.size
}


/**
 * Scores a candidate 2023–2025 scientific event for strategic historical significance.
 * Prioritises editor-illustrated highlights, landmark firsts, space/physics/AI/biomedical breakthroughs,
 * and concrete named milestones while penalising minor policy/survey/preprint noise.
 *
 * @param {string} arg0_text
 * @param {number} arg1_link_count
 * @param {number} arg2_month_idx
 * @param {number} arg3_day
 * @param {IllustratedHighlight[]} arg4_highlights
 * @param {RecentScienceConfig} arg5_cfg
 *
 * @returns {number}
 */
function scoreRecentScienceEvent (
  arg0_text: string,
  arg1_link_count: number,
  arg2_month_idx: number,
  arg3_day: number,
  arg4_highlights: IllustratedHighlight[],
  arg5_cfg: RecentScienceConfig
): number {
  //Convert from parameters
  let cfg = arg5_cfg
  let day = arg3_day
  let highlights = arg4_highlights
  let link_count = arg1_link_count
  let month_idx = arg2_month_idx
  let text = arg0_text

  //Declare local instance variables
  let low = text.toLowerCase()
  let score = Math.min(10, link_count*2)
  let tokens = buildEventSemanticTokens(text)

  //Function body
  //1. Check low-value / minor-study / policy / preprint penalties first
  let low_hits = 0
  for (let i = 0; i < cfg.lowValueKeywords.length; i++) {
    if (hasWordStartHit(low, cfg.lowValueKeywords[i])) {
      score -= 16
      low_hits++
    }
  }

  //2. Major boost when Wikipedia editors selected this exact date + topic as an illustrated highlight (unless penalised as low-value)
  if (low_hits === 0) {
    for (let i = 0; i < highlights.length; i++) {
      let hl = highlights[i]
      if (hl.month_idx !== month_idx || hl.day !== day)
        continue
      let shared = 0
      for (let tok of tokens) {
        if (hl.tokens.has(tok))
          shared++
      }
      if (shared >= 2 || (shared >= 1 && hl.tokens.size <= 3)) {
        score += 45
        break
      }
    }
  }

  //3. High-value scientific breakthrough signals
  for (let i = 0; i < cfg.highValueKeywords.length; i++) {
    if (hasWordStartHit(low, cfg.highValueKeywords[i]))
      score += 11
  }

  //4. Concrete landmark phrasing vs vague study hedging
  if (/\b(?:world's first|first ever|first-ever|first confirmed|first direct|first functional|first successful|first complete|most distant|oldest known|largest ever|highest resolution|soft landing|sample return)\b/.test(low))
    score += 18
  if (/^(?:a study|researchers|scientists)\s+(?:suggests?|finds?|reports?|indicates?|shows?)\b/.test(low))
    score -= 6

  //Return statement
  return score
}


/**
 * Strategically selects at most `arg2_max_per_week` (default `1`) highest-impact Science events
 * per ISO calendar week across 2023–2025, respecting weeks already occupied by existing Science events.
 *
 * @param {RecentScienceCandidate[]} arg0_candidates
 * @param {Array<{ category: OverlayGraphEventCategory; date_label?: string; year: number }>} arg1_existing
 * @param {number} [arg2_max_per_week=1]
 *
 * @returns {RecentScienceCandidate[]}
 */
export function selectStrategicWeeklyScienceEvents (
  arg0_candidates: RecentScienceCandidate[],
  arg1_existing: Array<{ category: OverlayGraphEventCategory; date_label?: string; year: number }>,
  arg2_max_per_week = 1
): RecentScienceCandidate[] {
  //Convert from parameters
  let candidates = arg0_candidates
  let existing = arg1_existing
  let max_per_week = Math.max(1, Math.round(arg2_max_per_week))

  //Declare local instance variables
  let by_week = new Map<string, RecentScienceCandidate[]>()
  let selected: RecentScienceCandidate[] = []
  let target_years = new Set<number>()

  //Function body
  for (let i = 0; i < candidates.length; i++) {
    let c = candidates[i]
    target_years.add(Math.trunc(c.year))
    let arr = by_week.get(c.week_key) || []
    arr.push(c)
    by_week.set(c.week_key, arr)
  }

  let occupied_weeks = getOccupiedWeeksFromExisting(existing, target_years)
  let week_keys = Array.from(by_week.keys()).sort()

  for (let i = 0; i < week_keys.length; i++) {
    let wk = week_keys[i]
    if (occupied_weeks.has(wk))
      continue
    let group = by_week.get(wk) || []
    group.sort((arg0_a, arg1_b) => {
      if (arg1_b.score !== arg0_a.score)
        return arg1_b.score - arg0_a.score
      return arg0_a.year - arg1_b.year
    })
    let limit = Math.min(max_per_week, group.length)
    for (let x = 0; x < limit; x++) {
      //Avoid selecting pure noise if a week only contains heavily penalised items
      if (group[x].score < -12)
        continue
      selected.push(group[x])
    }
  }

  //Return statement
  return selected
}
