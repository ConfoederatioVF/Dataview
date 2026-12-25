/**
 * Three-tier deterministic calendar-date enricher for undated Wikipedia historical events.
 *
 * Enriches year-only timeline bullets (e.g. `1787: Russo-Turkish War.`) with verified
 * British English calendar dates (`24 August 1787`, `17 September 1787`, `14 February 1779`):
 * - Tier 1: Explicit in-text calendar date extraction (zero network calls).
 * - Tier 2: Batched Wikidata `wbgetentities` API (50 Wikipedia titles/request) matching exact year
 *           and semantically appropriate time properties (`P585`, `P580`, `P571`, `P575`, `P577`, `P582`,
 *           plus `P570`/`P569` strictly for death/birth events).
 * - Tier 3: Batched English Wikipedia lead-paragraph extracts (`prop=extracts&exintro=1`, 20 titles/request)
 *           matching explicit `<Day> <Month> <Year>` / `<Month> <Day>, <Year>` / `<Month> <Year>` in the
 *           exact event year, with strict parenthetical-lifespan filtering.
 *
 * All fetched Wikidata claims and Wikipedia leads are cached on disk under
 * `data/overlay_graph/wiki_raw/date_enrichment_cache.json` so subsequent compiles run offline.
 *
 * @module core/server/overlay_graph_events_date_enricher
 */

import fs from 'fs'
import path from 'path'
import {
  fetchMissingScienceYearsBatchesAsync,
  matchEventInScienceYearBullets,
  type ScienceYearDatedBullet,
} from './overlay_graph_events_science_helpers.ts'

export interface EnrichableEventCandidate {
  category?: 0 | 1 | 2
  date_label?: string
  raw_links?: string[]
  text: string
  year: number
}

interface CachedWikidataClaim {
  day: number | null
  month: number
  precision: number
  prop: string
  year: number
}

interface DateEnrichmentDiskCache {
  science_years?: Record<string, ScienceYearDatedBullet[]>
  version: number
  wiki_leads: Record<string, string>
  wikidata: Record<string, CachedWikidataClaim[]>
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
let WIKI_API_BASE = 'https://en.wikipedia.org/w/api.php'
let WIKIDATA_API_BASE = 'https://www.wikidata.org/w/api.php'
let WIKI_USER_AGENT = 'ConfoederatioDataview/1.0 (https://confoederatio.org; historical atlas event timeline compiler)'

//Broad geographic/polity/generic articles whose own Wikidata inception dates rarely belong to a specific event
let GENERIC_LINK_PENALTY_SET = new Set<string>([
  'africa', 'america', 'asia', 'austria', 'bavaria', 'belgium', 'bengal', 'bohemia', 'brazil',
  'britain', 'british empire', 'byzantine empire', 'canada', 'china', 'denmark', 'egypt',
  'england', 'europe', 'france', 'germany', 'great britain', 'greece', 'hawaii', 'holy roman empire',
  'hungary', 'iceland', 'india', 'iran', 'ireland', 'italy', 'japan', 'kingdom of france',
  'kingdom of great britain', 'kingdom of prussia', 'korea', 'london', 'mexico', 'moscow',
  'netherlands', 'new york', 'north america', 'norway', 'ottoman empire', 'paris', 'persia',
  'peru', 'philadelphia', 'poland', 'portugal', 'prussia', 'qing dynasty', 'rome', 'russia',
  'russian empire', 'scotland', 'sierra leone', 'slavery', 'south america', 'soviet union',
  'spain', 'sweden', 'switzerland', 'syria', 'turkey', 'united kingdom', 'united states',
  'venice', 'vienna', 'wales', 'washington, d.c.',
])

let WIKIDATA_TIME_PROPS = ['P585', 'P580', 'P571', 'P575', 'P577', 'P582', 'P570', 'P569']


/**
 * Builds a British English calendar label (`14 July 1789`, `15–17 September 1771`, `October 1962`) and fractional year.
 *
 * @param {number} arg0_signed_year
 * @param {number} arg1_month_idx
 * @param {number | null} arg2_day
 * @param {number | null} [arg3_end_day]
 *
 * @returns {{ date_label: string; fractional_year: number }}
 */
function buildCalendarDate (
  arg0_signed_year: number,
  arg1_month_idx: number,
  arg2_day: number | null,
  arg3_end_day?: number | null
): { date_label: string; fractional_year: number } {
  let yr = Math.round(arg0_signed_year)
  let abs_yr = Math.abs(yr)
  let era_suffix = yr < 0 ? 'BC' : 'AD'
  let month_idx = Math.max(0, Math.min(11, arg1_month_idx))
  let month_name = MONTH_CANONICAL_NAMES[month_idx]
  let day = (arg2_day !== null && Number.isFinite(arg2_day) && arg2_day >= 1 && arg2_day <= 31)
    ? Math.round(arg2_day)
    : null
  let end_day = (
    day !== null &&
    arg3_end_day !== null &&
    arg3_end_day !== undefined &&
    Number.isFinite(arg3_end_day) &&
    arg3_end_day > day &&
    arg3_end_day <= 31
  )
    ? Math.round(arg3_end_day)
    : null
  let day_frac = day !== null ? (day - 1)/365.25 : 0
  let frac = (month_idx/12) + day_frac
  let fractional_year = Math.round((yr + frac)*1000)/1000
  let date_label: string
  if (day !== null) {
    date_label = end_day !== null
      ? `${day}–${end_day} ${month_name} ${abs_yr}${era_suffix}`
      : `${day} ${month_name} ${abs_yr}${era_suffix}`
  } else {
    date_label = `${month_name} ${abs_yr}${era_suffix}`
  }
  return { date_label, fractional_year }
}


/**
 * Extracts clean, non-date Wikipedia article titles from raw MediaWiki bullet/cell text.
 *
 * @param {string} arg0_raw_wikitext
 *
 * @returns {string[]}
 */
export function extractWikitextArticleLinks (arg0_raw_wikitext: string): string[] {
  //Convert from parameters
  let raw = String(arg0_raw_wikitext || '')

  //Declare local instance variables
  let out: string[] = []
  let re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g
  let seen = new Set<string>()
  let m: RegExpExecArray | null

  //Function body
  for (let guard = 0; guard < 40 && (m = re.exec(raw)) !== null; guard++) {
    let target = m[1].trim().replace(/_/g, ' ').replace(/\s+/g, ' ')
    if (!target || target.includes(':'))
      continue
    //Skip bare year, decade, century, or standalone calendar day articles (`1787`, `18th century`, `July 4`, `1780s`)
    if (/^\d{1,4}s?(?:\s*(?:BC|BCE|AD|CE))?$/i.test(target))
      continue
    if (/^\d+(?:st|nd|rd|th)\s+(?:century|millennium)/i.test(target))
      continue
    if (/^(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}$/i.test(target))
      continue
    let key = target.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(target)
    }
  }

  //Return statement
  return out
}


/**
 * Returns whether an event already has a calendar month/day label attached.
 * Approximate single years (`~1583AD`) return `false` for modern years (`>= 1000`) so exact
 * calendar dates can supersede approximate years when verified via Wikidata or Wikipedia leads.
 *
 * @param {EnrichableEventCandidate} arg0_ev
 *
 * @returns {boolean}
 */
function hasDetailedDate (arg0_ev: EnrichableEventCandidate): boolean {
  let d = String(arg0_ev.date_label || '').trim()
  if (!d)
    return false
  //Calendar month/day date already attached
  if (/(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/i.test(d))
    return true
  //For deep prehistoric dates (`year < -1000`), keep approximate marker as detailed
  if (arg0_ev.year < -1000 && /(?:c\.|~)/i.test(d))
    return true
  return false
}


/**
 * Ranks linked Wikipedia titles so specific events/wars/treaties/discoveries/works precede broad countries.
 *
 * @param {string[]} arg0_links
 * @param {number} arg1_year
 * @param {0 | 1 | 2} [arg2_category]
 *
 * @returns {string[]}
 */
function rankEventLinks (
  arg0_links: string[],
  arg1_year: number,
  arg2_category?: 0 | 1 | 2
): string[] {
  let category = arg2_category
  let yr_str = String(Math.abs(Math.round(arg1_year)))
  let scored = arg0_links.map((arg0_title, arg1_idx) => {
    let low = arg0_title.toLowerCase()
    let score = 50 - arg1_idx*3
    if (arg0_title.includes(yr_str))
      score += 45
    if (/(?:war|battle|treaty|riot|rebellion|revolution|revolt|massacre|fire|earthquake|eruption|expedition|voyage|constitution|act|edict|reform|peace|congress|conference|council|siege|coup|uprising|famine|plague|balloon|invention|discovery|declaration|charter|founding|coronation|assassination|execution)/i.test(low))
      score += 32
    if (category === 2) {
      if (/(?:law|theorem|equation|effect|principle|experiment|theory|boson|quark|neutrino|pulsar|planet|uranus|neptune|pluto|genome|vaccine|penicillin|dna|x-ray|transistor|telescope|microscope|barometer|battery|dolly|gw\d+|ligo|cern|principia|sidereus|origin of species|systema naturae|philosophical transactions|periodic table|relativity|superconductivity|condensate|graphene|cell|virus|electron|neutron|radioactivity|calculus|logarithm|barometer|insul|hadron|metamaterial|black hole)/i.test(low))
        score += 36
      //Slightly deprioritise first-position biographical links on discovery lines so the work/phenomenon article is checked first
      if (arg1_idx === 0 && arg0_links.length >= 2 && /^[A-Z][a-z]+(?:\s+[A-Z]\.?)?\s+[A-Z][a-z-]+$/.test(arg0_title))
        score -= 10
    }
    if (GENERIC_LINK_PENALTY_SET.has(low))
      score -= 40
    return { score, title: arg0_title }
  })
  scored.sort((arg0_a, arg1_b) => arg1_b.score - arg0_a.score)
  return scored.map((arg0_s) => arg0_s.title)
}


/**
 * Tier 1: Extracts an explicit calendar date embedded directly inside the event's prose text.
 *
 * @param {string} arg0_text
 * @param {number} arg1_year
 *
 * @returns {{ date_label: string; fractional_year: number } | null}
 */
function extractInTextCalendarDate (
  arg0_text: string,
  arg1_year: number
): { date_label: string; fractional_year: number } | null {
  let int_yr = Math.round(arg1_year)
  let text = String(arg0_text || '')
  let is_bio = /\b(?:dies|died|death|killed|assassinated|executed|born|birth)\b/i.test(text)
  let scan_text = is_bio ? text : text.replace(/\([^)]*\)/g, ' ')

  //Pattern A: `14 July 1789` or `on 14 July`
  let dm_re = new RegExp(`\\b(?:on\\s+)?(\\d{1,2})\\s+(${MONTH_REGEX_SRC})(?:\\s*,?\\s*(\\d{3,4}))?\\b`, 'gi')
  let m: RegExpExecArray | null
  while ((m = dm_re.exec(scan_text)) !== null) {
    let day = parseInt(m[1], 10)
    let m_idx = MONTH_LOOKUP[m[2].toLowerCase()]
    let explicit_yr = m[3] ? parseInt(m[3], 10) : null
    if (m_idx === undefined || day < 1 || day > 31)
      continue
    if (explicit_yr !== null && explicit_yr !== Math.abs(int_yr))
      continue
    if (explicit_yr === null && !/\bon\b/i.test(m[0]))
      continue
    return buildCalendarDate(int_yr, m_idx, day)
  }

  //Pattern B: `July 14, 1789` or `on April 30`
  let md_re = new RegExp(`\\b(?:on\\s+)?(${MONTH_REGEX_SRC})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,\\s*(\\d{3,4}))?\\b`, 'gi')
  while ((m = md_re.exec(scan_text)) !== null) {
    let m_idx = MONTH_LOOKUP[m[1].toLowerCase()]
    let day = parseInt(m[2], 10)
    let explicit_yr = m[3] ? parseInt(m[3], 10) : null
    if (m_idx === undefined || day < 1 || day > 31)
      continue
    if (explicit_yr !== null && explicit_yr !== Math.abs(int_yr))
      continue
    if (explicit_yr === null && !/\bon\b/i.test(m[0]))
      continue
    return buildCalendarDate(int_yr, m_idx, day)
  }

  //Pattern C: `in August 1787` or `in December` (only with explicit preposition `in` or exact matching year)
  let my_re = new RegExp(`\\bin\\s+(${MONTH_REGEX_SRC})(?:\\s+(\\d{3,4}))?\\b`, 'gi')
  while ((m = my_re.exec(scan_text)) !== null) {
    let m_idx = MONTH_LOOKUP[m[1].toLowerCase()]
    let explicit_yr = m[2] ? parseInt(m[2], 10) : null
    if (m_idx === undefined)
      continue
    if (explicit_yr !== null && explicit_yr !== Math.abs(int_yr))
      continue
    return buildCalendarDate(int_yr, m_idx, null)
  }

  return null
}


/**
 * Parses a Wikidata ISO-like time string (`+1787-08-24T00:00:00Z`) into `{ year, month, day }`.
 *
 * @param {string} arg0_time_str
 * @param {number} arg1_precision
 *
 * @returns {{ day: number | null; month: number; year: number } | null}
 */
function parseWikidataTime (
  arg0_time_str: string,
  arg1_precision: number
): { day: number | null; month: number; year: number } | null {
  if (!Number.isFinite(arg1_precision) || arg1_precision < 10)
    return null
  let m = String(arg0_time_str || '').match(/^([+-])(\d{1,6})-(\d{2})-(\d{2})T/)
  if (!m)
    return null
  let sign = m[1] === '-' ? -1 : 1
  let yr = sign*parseInt(m[2], 10)
  let mon = parseInt(m[3], 10)
  let day = parseInt(m[4], 10)
  if (!Number.isFinite(yr) || mon < 1 || mon > 12)
    return null
  return {
    day: arg1_precision >= 11 && day >= 1 && day <= 31 ? day : null,
    month: mon - 1,
    year: yr,
  }
}


/**
 * Selects the best semantically valid Wikidata date claim whose year equals `arg2_year`.
 *
 * @param {CachedWikidataClaim[]} arg0_claims
 * @param {string} arg1_event_text
 * @param {number} arg2_year
 *
 * @returns {{ date_label: string; fractional_year: number } | null}
 */
function pickMatchingWikidataClaim (
  arg0_claims: CachedWikidataClaim[],
  arg1_event_text: string,
  arg2_year: number,
  arg3_category?: 0 | 1 | 2
): { date_label: string; fractional_year: number } | null {
  if (!arg0_claims || arg0_claims.length === 0)
    return null

  let category = arg3_category
  let int_yr = Math.round(arg2_year)
  let low = arg1_event_text.toLowerCase()
  let is_accession = category !== 2 && /\b(?:becomes king|becomes queen|becomes emperor|becomes tsar|becomes sultan|becomes president|becomes chancellor|crowned|inaugurated|succeeds|ascends|reign)\b/.test(low)
  let is_death = category !== 2 && /\b(?:dies|died|death|killed|assassinated|executed|murdered|slain)\b/.test(low)
  let is_birth = category !== 2 && /\b(?:born|birth)\b/.test(low)
  let is_end = /\b(?:ends|ended|concludes|signed|treaty|surrenders|falls|armistice|peace)\b/.test(low)
  let is_pub = /\b(?:publish|publishes|published|written|writes|wrote|printed|prints|submitted|ratified)\b/.test(low)

  let priority: string[]
  if (category === 2)
    priority = is_pub ? ['P577', 'P575', 'P585', 'P571', 'P580', 'P582'] : ['P575', 'P577', 'P585', 'P571', 'P580', 'P582']
  else if (is_death)
    priority = ['P570', 'P585']
  else if (is_birth)
    priority = ['P569', 'P585']
  else if (is_accession)
    priority = ['P39_start', 'P585', 'P580', 'P571']
  else if (is_end)
    priority = ['P585', 'P582', 'P580', 'P571']
  else if (is_pub)
    priority = ['P577', 'P585', 'P571', 'P580']
  else
    priority = ['P585', 'P580', 'P571', 'P575', 'P577', 'P582']

  //First pass: day-level precision (`11`) in priority order; second pass: month-level precision (`10`)
  for (let min_prec = 11; min_prec >= 10; min_prec--) {
    for (let p = 0; p < priority.length; p++) {
      let prop = priority[p]
      for (let i = 0; i < arg0_claims.length; i++) {
        let cl = arg0_claims[i]
        if (cl.prop === prop && cl.year === int_yr && cl.precision >= min_prec)
          return buildCalendarDate(int_yr, cl.month, min_prec >= 11 ? cl.day : null)
      }
    }
  }

  return null
}


/**
 * Extracts a verified calendar date matching `arg2_year` from a Wikipedia article's lead extract.
 *
 * @param {string} arg0_lead_text
 * @param {string} arg1_event_text
 * @param {number} arg2_year
 *
 * @returns {{ date_label: string; fractional_year: number } | null}
 */
function extractDateFromWikiLead (
  arg0_lead_text: string,
  arg1_event_text: string,
  arg2_year: number,
  arg3_category?: 0 | 1 | 2
): { date_label: string; fractional_year: number } | null {
  let lead = String(arg0_lead_text || '').trim()
  if (!lead)
    return null

  let category = arg3_category
  let int_yr = Math.round(arg2_year)
  let is_bc_yr = int_yr < 0
  let abs_yr = Math.abs(int_yr)
  let abs_yr_str = String(abs_yr)
  let whole_yr_re = new RegExp(`\\b${abs_yr_str}\\b`)
  if (!whole_yr_re.test(lead))
    return null

  let ev_low = arg1_event_text.toLowerCase()
  let is_bio = category !== 2 && /\b(?:dies|died|death|killed|assassinated|executed|murdered|slain|born|birth)\b/.test(ev_low)
  let is_accession = category !== 2 && /\b(?:becomes king|becomes queen|becomes emperor|becomes tsar|crowned|inaugurated|succeeds|ascends|reign)\b/.test(ev_low)

  //Strip parenthetical lifespans like `(29 January 1749 – 13 March 1808)` for non-birth/death events
  let cleaned_lead = is_bio ? lead : lead.replace(/\([^)]{4,240}\)/g, ' ')
  let is_person_bio_lead = /\b(?:was|is)\s+an?\s+(?:[A-Z][a-z-]+\s+){0,3}(?:physicist|chemist|mathematician|astronomer|biologist|scientist|inventor|engineer|physician|philosopher|naturalist|geologist|botanist|zoologist|microbiologist|geneticist|polymath)\b/.test(cleaned_lead.slice(0, 320))

  let sentences = cleaned_lead.split(/(?<=[.!?])\s+/)
  let best: { date_label: string; fractional_year: number; score: number } | null = null

  //Enforce BC/BCE suffix for negative years and forbid BC/BCE suffix for positive years
  let yr_era_re_part = is_bc_yr
    ? `${abs_yr_str}\\s*(?:BC|BCE)\\b`
    : (abs_yr < 100 ? `(?:(?:AD|CE)\\s+${abs_yr_str}\\b|${abs_yr_str}\\s*(?:AD|CE)\\b)` : `${abs_yr_str}(?!\\s*(?:BC|BCE)\\b)\\b`)
  let dm_re = new RegExp(`\\b(\\d{1,2})(?:\\s*[–-]\\s*(\\d{1,2}))?\\s+(${MONTH_REGEX_SRC})\\s*,?\\s*${yr_era_re_part}`, 'gi')
  let md_re = new RegExp(`\\b(${MONTH_REGEX_SRC})\\s+(\\d{1,2})(?:\\s*[–-]\\s*(\\d{1,2}))?(?:st|nd|rd|th)?\\s*,?\\s*${yr_era_re_part}`, 'gi')
  let sent_range_dm_re = new RegExp(`(?<!(?:AD|CE|BC|BCE)\\s)\\b(?:between\\s+)?(\\d{1,2})\\s*(?:and|to|[–-])\\s*(\\d{1,2})\\s+(${MONTH_REGEX_SRC})(?!\\s*,?\\s*(?:(?:AD|CE|BC|BCE)\\s*)?\\d{1,4})\\b`, 'gi')
  let sent_dm_re = new RegExp(`\\bon\\s+(\\d{1,2})\\s+(${MONTH_REGEX_SRC})(?!\\s*,?\\s*(?:(?:AD|CE|BC|BCE)\\s*)?\\d{1,4})\\b`, 'gi')
  let sent_md_re = new RegExp(`\\bon\\s+(${MONTH_REGEX_SRC})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\s*,?\\s*(?:(?:AD|CE|BC|BCE)\\s*)?\\d{1,4})\\b`, 'gi')
  let my_re = new RegExp(`\\b(${MONTH_REGEX_SRC})\\s+${yr_era_re_part}`, 'gi')
  let sent_yr_check_re = new RegExp(`\\b${yr_era_re_part}`, 'i')

  //Extract informative content words from the event text to prefer topically matching sentences
  let ev_words = ev_low
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((arg0_w) => arg0_w.length >= 4 && !/^(?:with|from|that|this|into|over|after|before|between|during|under|their|where|which|about|becomes|starts|present)$/.test(arg0_w))

  for (let s_idx = 0; s_idx < sentences.length; s_idx++) {
    let sent = sentences[s_idx]
    if (!sent_yr_check_re.test(sent))
      continue
    let sent_low = sent.toLowerCase()

    //Avoid matching birth/death dates when the event is NOT a birth/death
    if (!is_bio && /\b(?:born|died|lifespan|passed away|funeral)\b/.test(sent_low) && !is_accession)
      continue
    //For scientific discoveries, skip personal-life biography sentences (fleeing, marriage, emigration, imprisonment)
    if (category === 2 && /\b(?:fled|escaped|married|divorced|emigrated|moved to|arrested|imprisoned|exiled|citizenship|nobel prize)\b/.test(sent_low))
      continue

    let word_hits = 0
    for (let w = 0; w < ev_words.length; w++) {
      if (sent_low.includes(ev_words[w]))
        word_hits++
    }
    //For scientific discoveries, require topical word overlap (especially inside biography leads)
    if (category === 2 && word_hits === 0 && (is_person_bio_lead || s_idx > 0))
      continue
    let base_score = Math.max(0, 20 - s_idx*3) + word_hits*9
    if (is_accession && /\b(?:king|queen|emperor|throne|reign|crowned|ruled|accession|inaugurated|office|from)\b/.test(sent_low))
      base_score += 25
    if (is_bio && /\b(?:died|death|killed|assassinated|executed|murdered|born)\b/.test(sent_low))
      base_score += 25

    //Check Day(–Day) Month Year (`14 January 1766`, `15–17 September 1771`, `24 August 1787`)
    dm_re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = dm_re.exec(sent)) !== null) {
      let day = parseInt(m[1], 10)
      let end_day = m[2] ? parseInt(m[2], 10) : null
      let m_idx = MONTH_LOOKUP[m[3].toLowerCase()]
      if (m_idx !== undefined && day >= 1 && day <= 31) {
        let sc = base_score + 42
        if (!best || sc > best.score)
          best = { ...buildCalendarDate(int_yr, m_idx, day, end_day), score: sc }
      }
    }

    //Check Month Day(–Day), Year (`September 17, 1787`, `November 21, 1783`)
    md_re.lastIndex = 0
    while ((m = md_re.exec(sent)) !== null) {
      let m_idx = MONTH_LOOKUP[m[1].toLowerCase()]
      let day = parseInt(m[2], 10)
      let end_day = m[3] ? parseInt(m[3], 10) : null
      if (m_idx !== undefined && day >= 1 && day <= 31) {
        let sc = base_score + 42
        if (!best || sc > best.score)
          best = { ...buildCalendarDate(int_yr, m_idx, day, end_day), score: sc }
      }
    }

    //Check same-sentence `in 1771 between 15 and 17 September` or `on 15 September`
    sent_range_dm_re.lastIndex = 0
    while ((m = sent_range_dm_re.exec(sent)) !== null) {
      let day = parseInt(m[1], 10)
      let end_day = parseInt(m[2], 10)
      let m_idx = MONTH_LOOKUP[m[3].toLowerCase()]
      if (m_idx !== undefined && day >= 1 && day <= 31) {
        let sc = base_score + 38
        if (!best || sc > best.score)
          best = { ...buildCalendarDate(int_yr, m_idx, day, end_day), score: sc }
      }
    }

    sent_dm_re.lastIndex = 0
    while ((m = sent_dm_re.exec(sent)) !== null) {
      let day = parseInt(m[1], 10)
      let m_idx = MONTH_LOOKUP[m[2].toLowerCase()]
      if (m_idx !== undefined && day >= 1 && day <= 31) {
        let sc = base_score + 34
        if (!best || sc > best.score)
          best = { ...buildCalendarDate(int_yr, m_idx, day), score: sc }
      }
    }

    sent_md_re.lastIndex = 0
    while ((m = sent_md_re.exec(sent)) !== null) {
      let m_idx = MONTH_LOOKUP[m[1].toLowerCase()]
      let day = parseInt(m[2], 10)
      if (m_idx !== undefined && day >= 1 && day <= 31) {
        let sc = base_score + 34
        if (!best || sc > best.score)
          best = { ...buildCalendarDate(int_yr, m_idx, day), score: sc }
      }
    }

    //Check Month Year (`June 1783`, `July 1787`) as lower-priority fallback (require at least 1 topical word hit)
    if (word_hits >= 1 || s_idx === 0) {
      my_re.lastIndex = 0
      while ((m = my_re.exec(sent)) !== null) {
        let m_idx = MONTH_LOOKUP[m[1].toLowerCase()]
        if (m_idx !== undefined) {
          let sc = base_score + 10
          if (!best || sc > best.score)
            best = { ...buildCalendarDate(int_yr, m_idx, null), score: sc }
        }
      }
    }
  }

  return best ? { date_label: best.date_label, fractional_year: best.fractional_year } : null
}


/**
 * Runs batched Wikidata `wbgetentities` fetches (50 Wikipedia titles/request) for uncached titles.
 *
 * @param {string[]} arg0_titles
 * @param {DateEnrichmentDiskCache} arg1_cache
 *
 * @returns {Promise<number>}
 */
async function fetchMissingWikidataBatchesAsync (
  arg0_titles: string[],
  arg1_cache: DateEnrichmentDiskCache
): Promise<number> {
  let missing = arg0_titles.filter((arg0_t) => arg1_cache.wikidata[arg0_t] === undefined)
  if (missing.length === 0)
    return 0

  let batch_size = 50
  let batches: string[][] = []
  for (let i = 0; i < missing.length; i += batch_size)
    batches.push(missing.slice(i, i + batch_size))

  let fetched_count = 0
  let cursor = 0
  let worker = async (): Promise<void> => {
    while (cursor < batches.length) {
      let batch = batches[cursor++]
      //Pre-populate empty arrays so missing/non-existent titles aren't re-fetched endlessly
      for (let i = 0; i < batch.length; i++)
        arg1_cache.wikidata[batch[i]] = []

      let url = `${WIKIDATA_API_BASE}?action=wbgetentities&sites=enwiki&titles=${encodeURIComponent(batch.join('|'))}&props=claims|sitelinks&sitefilter=enwiki&redirects=yes&format=json`
      try {
        let res = await fetch(url, {
          headers: { 'Accept': 'application/json', 'User-Agent': WIKI_USER_AGENT },
        })
        if (!res.ok)
          continue
        let json: any = await res.json()
        let alias_to_targets = new Map<string, string[]>()
        let registerAlias = (arg0_to: string, arg1_from: string): void => {
          let arr = alias_to_targets.get(arg0_to) || []
          arr.push(arg1_from)
          alias_to_targets.set(arg0_to, arr)
        }
        if (Array.isArray(json?.normalized)) {
          for (let n = 0; n < json.normalized.length; n++)
            registerAlias(json.normalized[n].to, json.normalized[n].from)
        }
        if (Array.isArray(json?.redirects)) {
          for (let r = 0; r < json.redirects.length; r++) {
            let from = json.redirects[r].from
            let to = json.redirects[r].to
            registerAlias(to, from)
            let chained = alias_to_targets.get(from) || []
            for (let c = 0; c < chained.length; c++)
              registerAlias(to, chained[c])
          }
        }
        //Also register lowercase batch inputs against capitalised enwiki titles
        let lower_to_orig = new Map<string, string[]>()
        for (let i = 0; i < batch.length; i++) {
          let low = batch[i].toLowerCase()
          let arr = lower_to_orig.get(low) || []
          arr.push(batch[i])
          lower_to_orig.set(low, arr)
        }
        let entities = json?.entities || {}
        let ekeys = Object.keys(entities)
        for (let k = 0; k < ekeys.length; k++) {
          let ent = entities[ekeys[k]]
          if (!ent || ent.missing !== undefined)
            continue
          let en_title = ent.sitelinks?.enwiki?.title
          if (!en_title)
            continue
          let extracted: CachedWikidataClaim[] = []
          let claims = ent.claims || {}
          for (let p = 0; p < WIKIDATA_TIME_PROPS.length; p++) {
            let prop = WIKIDATA_TIME_PROPS[p]
            let stmts = claims[prop]
            if (!Array.isArray(stmts))
              continue
            for (let s = 0; s < stmts.length; s++) {
              let dv = stmts[s]?.mainsnak?.datavalue?.value
              if (!dv || typeof dv.time !== 'string')
                continue
              let parsed = parseWikidataTime(dv.time, Number(dv.precision || 0))
              if (parsed) {
                extracted.push({
                  day: parsed.day,
                  month: parsed.month,
                  precision: Number(dv.precision || 10),
                  prop,
                  year: parsed.year,
                })
              }
            }
          }
          //Also extract `P39` (position held) qualifier `P580` (start time) for monarch/leader accessions
          let p39_stmts = claims['P39']
          if (Array.isArray(p39_stmts)) {
            for (let s = 0; s < p39_stmts.length; s++) {
              let q_starts = p39_stmts[s]?.qualifiers?.P580
              if (!Array.isArray(q_starts))
                continue
              for (let q = 0; q < q_starts.length; q++) {
                let dv = q_starts[q]?.datavalue?.value
                if (!dv || typeof dv.time !== 'string')
                  continue
                let parsed = parseWikidataTime(dv.time, Number(dv.precision || 0))
                if (parsed) {
                  extracted.push({
                    day: parsed.day,
                    month: parsed.month,
                    precision: Number(dv.precision || 10),
                    prop: 'P39_start',
                    year: parsed.year,
                  })
                }
              }
            }
          }
          arg1_cache.wikidata[en_title] = extracted
          let aliases = alias_to_targets.get(en_title) || []
          for (let a = 0; a < aliases.length; a++)
            arg1_cache.wikidata[aliases[a]] = extracted
          let low_matches = lower_to_orig.get(en_title.toLowerCase()) || []
          for (let l = 0; l < low_matches.length; l++)
            arg1_cache.wikidata[low_matches[l]] = extracted
          fetched_count++
        }
      } catch (arg0_err) {
        console.error('[EventsDateEnricher] Wikidata batch fetch failed:', arg0_err)
      }
    }
  }

  let workers: Promise<void>[] = []
  let concurrency = Math.min(3, batches.length)
  for (let w = 0; w < concurrency; w++)
    workers.push(worker())
  await Promise.all(workers)
  return fetched_count
}


/**
 * Runs batched English Wikipedia lead-paragraph fetches (20 titles/request) for uncached titles.
 *
 * @param {string[]} arg0_titles
 * @param {DateEnrichmentDiskCache} arg1_cache
 *
 * @returns {Promise<number>}
 */
async function fetchMissingWikiLeadsBatchesAsync (
  arg0_titles: string[],
  arg1_cache: DateEnrichmentDiskCache
): Promise<number> {
  let missing = arg0_titles.filter((arg0_t) => arg1_cache.wiki_leads[arg0_t] === undefined)
  if (missing.length === 0)
    return 0

  let batch_size = 20
  let batches: string[][] = []
  for (let i = 0; i < missing.length; i += batch_size)
    batches.push(missing.slice(i, i + batch_size))

  let fetched_count = 0
  let cursor = 0
  let worker = async (): Promise<void> => {
    while (cursor < batches.length) {
      let batch = batches[cursor++]
      for (let i = 0; i < batch.length; i++)
        arg1_cache.wiki_leads[batch[i]] = ''

      let url = `${WIKI_API_BASE}?action=query&prop=extracts&exintro=1&explaintext=1&exlimit=max&redirects=1&titles=${encodeURIComponent(batch.join('|'))}&format=json&formatversion=2`
      try {
        let res = await fetch(url, {
          headers: { 'Accept': 'application/json', 'User-Agent': WIKI_USER_AGENT },
        })
        if (!res.ok)
          continue
        let json: any = await res.json()
        let alias_to_targets = new Map<string, string[]>()
        let registerAlias = (arg0_to: string, arg1_from: string): void => {
          let arr = alias_to_targets.get(arg0_to) || []
          arr.push(arg1_from)
          alias_to_targets.set(arg0_to, arr)
        }
        let norm_arr = json?.query?.normalized || []
        for (let i = 0; i < norm_arr.length; i++)
          registerAlias(norm_arr[i].to, norm_arr[i].from)
        let redir_arr = json?.query?.redirects || []
        for (let i = 0; i < redir_arr.length; i++) {
          let from = redir_arr[i].from
          let to = redir_arr[i].to
          registerAlias(to, from)
          let chained = alias_to_targets.get(from) || []
          for (let c = 0; c < chained.length; c++)
            registerAlias(to, chained[c])
        }

        let pages = json?.query?.pages || []
        for (let p = 0; p < pages.length; p++) {
          let pg = pages[p]
          if (!pg || pg.missing || typeof pg.extract !== 'string')
            continue
          let extract = pg.extract.replace(/\s+/g, ' ').trim()
          arg1_cache.wiki_leads[pg.title] = extract
          let aliases = alias_to_targets.get(pg.title) || []
          for (let a = 0; a < aliases.length; a++)
            arg1_cache.wiki_leads[aliases[a]] = extract
          fetched_count++
        }
      } catch (arg0_err) {
        console.error('[EventsDateEnricher] Wikipedia lead batch fetch failed:', arg0_err)
      }
    }
  }

  let workers: Promise<void>[] = []
  let concurrency = Math.min(4, batches.length)
  for (let w = 0; w < concurrency; w++)
    workers.push(worker())
  await Promise.all(workers)
  return fetched_count
}


/**
 * Enriches undated historical event candidates with verified calendar dates in-place.
 *
 * @param {EnrichableEventCandidate[]} arg0_candidates
 * @param {string} arg1_cache_dir
 * @param {boolean} [arg2_force_refetch]
 *
 * @returns {Promise<{ tier1: number; tier2: number; tier3: number; tier4: number }>}
 */
export async function enrichUndatedEventsAsync (
  arg0_candidates: EnrichableEventCandidate[],
  arg1_cache_dir: string,
  arg2_force_refetch = false
): Promise<{ tier1: number; tier2: number; tier3: number; tier4: number }> {
  //Convert from parameters
  let cache_dir = arg1_cache_dir
  let candidates = arg0_candidates
  let force_refetch = Boolean(arg2_force_refetch)

  //Declare local instance variables
  let cache_file = path.join(cache_dir, 'date_enrichment_cache.json')
  let cache: DateEnrichmentDiskCache = { science_years: {}, version: 4, wiki_leads: {}, wikidata: {} }
  let tier1 = 0
  let tier2 = 0
  let tier3 = 0
  let tier4 = 0

  //Function body
  if (!force_refetch && fs.existsSync(cache_file)) {
    try {
      let parsed = JSON.parse(fs.readFileSync(cache_file, 'utf-8'))
      if (parsed && typeof parsed === 'object' && parsed.version === 4) {
        cache.wikidata = parsed.wikidata || {}
        cache.wiki_leads = parsed.wiki_leads || {}
        cache.science_years = parsed.science_years || {}
      } else if (parsed && typeof parsed === 'object' && (parsed.version === 2 || parsed.version === 3)) {
        //Upgrade v2/v3 cache: retain Wikidata & leads, re-parse science_years cleanly without Births/Deaths
        cache.wikidata = parsed.wikidata || {}
        cache.wiki_leads = parsed.wiki_leads || {}
        cache.science_years = {}
      } else if (parsed && typeof parsed === 'object') {
        //Upgrade v1 cache: keep full Wikidata claims except re-fetch truncated leads (`...` at end) & accession targets
        cache.wikidata = parsed.wikidata || {}
        let old_leads = parsed.wiki_leads || {}
        let lkeys = Object.keys(old_leads)
        for (let i = 0; i < lkeys.length; i++) {
          let lk = lkeys[i]
          let lv = old_leads[lk]
          if (typeof lv === 'string' && !lv.endsWith('...'))
            cache.wiki_leads[lk] = lv
        }
      }
    } catch {}
  }

  //Tier 1: Explicit in-text calendar dates (skip prehistoric BC years where calendar months do not exist)
  for (let i = 0; i < candidates.length; i++) {
    let ev = candidates[i]
    if (hasDetailedDate(ev) || !Number.isFinite(ev.year) || ev.year < -1000)
      continue
    let found = extractInTextCalendarDate(ev.text, ev.year)
    if (found) {
      ev.date_label = found.date_label
      ev.year = found.fractional_year
      tier1++
    }
  }

  //Collect ranked Wikipedia article links for all remaining undated events (`year >= -1000`)
  let wd_titles_set = new Set<string>()
  let ranked_by_idx = new Map<number, string[]>()
  for (let i = 0; i < candidates.length; i++) {
    let ev = candidates[i]
    if (hasDetailedDate(ev) || !Number.isFinite(ev.year) || ev.year < -1000 || /\bexact date unknown\b/i.test(ev.text))
      continue
    if (!ev.raw_links || ev.raw_links.length === 0)
      continue
    let max_links = ev.category === 2 ? 5 : 3
    let fetch_links = ev.category === 2 ? 5 : 2
    let ranked = rankEventLinks(ev.raw_links, ev.year, ev.category).slice(0, max_links)
    ranked_by_idx.set(i, ranked)
    for (let k = 0; k < Math.min(fetch_links, ranked.length); k++)
      wd_titles_set.add(ranked[k])
  }

  //Re-fetch Wikidata for accession events if their cached entry came from v1 (missing `P39_start`)
  for (let [idx, ranked] of ranked_by_idx.entries()) {
    let ev = candidates[idx]
    if (/\b(?:becomes king|becomes queen|becomes emperor|becomes tsar|becomes sultan|becomes president|crowned|inaugurated|succeeds|ascends|reign)\b/i.test(ev.text)) {
      for (let k = 0; k < Math.min(2, ranked.length); k++) {
        let existing = cache.wikidata[ranked[k]]
        if (existing && !existing.some((arg0_c) => arg0_c.prop === 'P39_start'))
          delete cache.wikidata[ranked[k]]
      }
    }
  }

  //Tier 2: Batched Wikidata claims
  let wd_titles = Array.from(wd_titles_set)
  let wd_fetched = await fetchMissingWikidataBatchesAsync(wd_titles, cache)
  for (let [idx, ranked] of ranked_by_idx.entries()) {
    let ev = candidates[idx]
    if (hasDetailedDate(ev))
      continue
    for (let k = 0; k < ranked.length; k++) {
      let claims = cache.wikidata[ranked[k]]
      if (!claims || claims.length === 0)
        continue
      let matched = pickMatchingWikidataClaim(claims, ev.text, ev.year, ev.category)
      if (matched) {
        ev.date_label = matched.date_label
        ev.year = matched.fractional_year
        tier2++
        break
      }
    }
  }

  //Tier 3: Batched Wikipedia lead extracts for events STILL undated or only month-level (`year >= -1000`)
  let hasDayPrecision = (arg0_ev: EnrichableEventCandidate): boolean =>
    Boolean(arg0_ev.date_label && /^\d{1,2}(?:–\d{1,2})?\s+[A-Z]/.test(arg0_ev.date_label))

  let lead_titles_set = new Set<string>()
  for (let [idx, ranked] of ranked_by_idx.entries()) {
    let ev = candidates[idx]
    if (hasDayPrecision(ev) || ev.year < -1000)
      continue
    let lead_limit = ev.category === 2 ? 4 : 2
    for (let k = 0; k < Math.min(lead_limit, ranked.length); k++)
      lead_titles_set.add(ranked[k])
  }
  let lead_titles = Array.from(lead_titles_set)
  let leads_fetched = await fetchMissingWikiLeadsBatchesAsync(lead_titles, cache)
  for (let [idx, ranked] of ranked_by_idx.entries()) {
    let ev = candidates[idx]
    if (hasDayPrecision(ev) || ev.year < -1000)
      continue
    let already_has_month = hasDetailedDate(ev)
    let lead_limit = ev.category === 2 ? 4 : 2
    for (let k = 0; k < Math.min(lead_limit, ranked.length); k++) {
      let lead = cache.wiki_leads[ranked[k]]
      if (!lead)
        continue
      let matched = extractDateFromWikiLead(lead, ev.text, ev.year, ev.category)
      if (matched) {
        //If Tier 2 already provided a month-level date, only upgrade when Tier 3 finds exact day precision
        let is_day = /^\d{1,2}(?:–\d{1,2})?\s+[A-Z]/.test(matched.date_label)
        if (already_has_month && !is_day)
          continue
        ev.date_label = matched.date_label
        ev.year = matched.fractional_year
        tier3++
        break
      }
    }
  }

  //Tier 4: Wikipedia `<YEAR>_in_science` exact-date lookup for Science events (`category === 2`, `year >= 1500`)
  let sci_years_set = new Set<number>()
  for (let i = 0; i < candidates.length; i++) {
    let ev = candidates[i]
    if (ev.category !== 2 || hasDayPrecision(ev) || !Number.isFinite(ev.year))
      continue
    let int_yr = Math.trunc(ev.year)
    if (int_yr >= 1500 && int_yr <= 2026)
      sci_years_set.add(int_yr)
  }
  if (!cache.science_years)
    cache.science_years = {}
  let sci_years_fetched = await fetchMissingScienceYearsBatchesAsync(Array.from(sci_years_set), cache.science_years)
  for (let i = 0; i < candidates.length; i++) {
    let ev = candidates[i]
    if (ev.category !== 2 || hasDayPrecision(ev) || !Number.isFinite(ev.year))
      continue
    let int_yr = Math.trunc(ev.year)
    if (int_yr < 1500 || int_yr > 2026)
      continue
    let bullets = cache.science_years?.[String(int_yr)]
    if (!bullets || bullets.length === 0)
      continue
    let already_has_month = hasDetailedDate(ev)
    let matched = matchEventInScienceYearBullets(ev.text, bullets, already_has_month)
    if (matched) {
      let cal = buildCalendarDate(int_yr, matched.month, matched.day, matched.end_day)
      ev.date_label = cal.date_label
      ev.year = cal.fractional_year
      tier4++
    }
  }

  if (wd_fetched > 0 || leads_fetched > 0 || sci_years_fetched > 0 || !fs.existsSync(cache_file)) {
    try {
      fs.writeFileSync(cache_file, JSON.stringify(cache), 'utf-8')
    } catch (arg0_err) {
      console.error('[EventsDateEnricher] Failed writing date enrichment cache:', arg0_err)
    }
  }

  console.log(
    `[EventsDateEnricher] Enriched ${tier1 + tier2 + tier3 + tier4} undated events ` +
    `(tier1_intext=${tier1}, tier2_wikidata=${tier2}, tier3_wikileads=${tier3}, tier4_science_years=${tier4}; ` +
    `fetched wd=${wd_fetched}, leads=${leads_fetched}, sci_years=${sci_years_fetched})`
  )

  //Return statement
  return { tier1, tier2, tier3, tier4 }
}
