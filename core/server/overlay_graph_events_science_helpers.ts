/**
 * Helper utilities for Science timeline parsing, death-entry filtering, date precision ranking,
 * semantic deduplication, and Tier 4 `<YEAR>_in_science` exact-date lookup in the Overlay Graph
 * Historical Events compiler.
 *
 * @module core/server/overlay_graph_events_science_helpers
 */

import type { OverlayGraphEventCategory } from './overlay_graph_cache_types.ts'

export interface DeduplicatableEventRecord {
  c: OverlayGraphEventCategory
  d?: string
  t: string
  y: number
}

export interface ScienceYearDatedBullet {
  d: number | null
  e?: number | null
  m: number
  m2?: number | null
  t: string
}

let DEDUP_STOP_WORDS = new Set<string>([
  'about', 'after', 'also', 'ancient', 'around', 'based', 'becomes', 'before', 'begins',
  'between', 'called', 'century', 'confirmed', 'creates', 'created', 'demonstrates',
  'demonstrated', 'describes', 'described', 'develop', 'developed', 'develops', 'discover',
  'discovered', 'discovers', 'discovery', 'during', 'early', 'earth', 'establish',
  'established', 'establishes', 'evidence', 'example', 'experiment', 'first', 'formulate',
  'formulated', 'formulates', 'found', 'from', 'general', 'history', 'human', 'identifies',
  'identified', 'into', 'invent', 'invented', 'invents', 'known', 'later', 'laws', 'leading',
  'made', 'major', 'makes', 'method', 'model', 'modern', 'named', 'observations', 'observe',
  'observed', 'observes', 'other', 'paper', 'people', 'period', 'physical', 'present',
  'presented', 'presents', 'propose', 'proposed', 'proposes', 'prove', 'proved', 'proves',
  'publish', 'published', 'publishes', 'recorded', 'research', 'scientific', 'shows',
  'since', 'special', 'states', 'studies', 'study', 'system', 'that', 'their', 'theory',
  'there', 'these', 'this', 'three', 'through', 'time', 'under', 'universe', 'using',
  'where', 'which', 'while', 'with', 'work', 'world', 'writes', 'written', 'wrote', 'years',
])

let NON_TOPIC_PERSON_OR_GENERIC = new Set<string>([
  'albert', 'aleksander', 'alessandro', 'alexander', 'alfred', 'amedeo', 'american', 'andre',
  'andrew', 'anselme', 'antoine', 'anton', 'antoni', 'antony', 'arno', 'arthur', 'astronomer',
  'baptiste', 'bart', 'benjamin', 'biologist', 'blaise', 'british', 'carl', 'cecilia',
  'charles', 'chemist', 'christiaan', 'christian', 'christopher', 'circumnavigation', 'claude',
  'clerk', 'clive', 'conrad', 'dale', 'danish', 'david', 'didier', 'dmitri', 'donald',
  'drake', 'drummond', 'dutch', 'edvard', 'edward', 'edwin', 'elisha', 'emmy', 'engineer', 'english',
  'enrico', 'eric', 'ernest', 'erwin', 'evangelista', 'evariste', 'expedition', 'ferdinand',
  'francesco', 'francis', 'francois', 'fred', 'frederick', 'french', 'friedrich', 'fritz',
  'galilei', 'galileo', 'georg', 'george', 'georges', 'german', 'gerolamo', 'gottfried',
  'gregor', 'grigori', 'hans', 'heike', 'henri', 'henrietta', 'henry', 'hiram', 'howard',
  'inventor', 'isaac', 'italian', 'jacobus', 'jacques', 'james', 'jocelyn', 'johannes', 'john',
  'jonas', 'joseph', 'josiah', 'karl', 'kary', 'klaus', 'konstantin', 'kurt', 'lawrence',
  'leonard', 'lise', 'lodovico', 'lord', 'louis', 'ludwig', 'marie', 'martin', 'martinus',
  'mathematician', 'matthias', 'michael', 'michel', 'mikhail', 'naturalist', 'navigator',
  'niccolo', 'nicholas', 'nicolaus', 'niels', 'nikolai', 'oswald', 'otto', 'paul', 'peter',
  'philosopher', 'physician', 'physicist', 'pierre', 'polish', 'portuguese', 'rasmus',
  'raymond', 'riccardo', 'richard', 'robert', 'roger', 'rudolf', 'russell', 'russian',
  'samuel', 'scientist', 'scipione', 'scottish', 'spanish', 'stanley', 'stephen',
  'subrahmanyan', 'svante', 'swedish', 'terence', 'thomas', 'tycho', 'vasco', 'vesto',
  'voyage', 'walther', 'werner', 'wilhelm', 'willard', 'willebrord', 'william', 'williamina',
  'willoughby', 'wolfgang',
])

let SEMANTIC_ALIASES: Record<string, string> = {
  atomic: 'atom',
  atoms: 'atom',
  bacteria: 'microbe',
  cells: 'cell',
  cloned: 'clone',
  cloning: 'clone',
  earth: 'world',
  electrons: 'electron',
  elements: 'element',
  equations: 'equation',
  exoplanet: 'extrasolar',
  exoplanets: 'extrasolar',
  genomes: 'genome',
  gravitational: 'gravitation',
  gravity: 'gravitation',
  heliocentrism: 'heliocentric',
  logarithms: 'logarithm',
  microbes: 'microbe',
  microorganisms: 'microbe',
  microscopes: 'microscope',
  neutrons: 'neutron',
  nuclei: 'nucleus',
  numbers: 'number',
  planets: 'planet',
  principia: 'gravitation',
  protons: 'proton',
  pulsars: 'pulsar',
  quarks: 'quark',
  radioactive: 'radioactivity',
  rays: 'ray',
  roentgen: 'rontgen',
  species: 'evolution',
  transistors: 'transistor',
  vaccination: 'vaccine',
  vaccines: 'vaccine',
  viruses: 'virus',
  waves: 'wave',
  xrays: 'xray',
}

let WIKI_API_BASE = 'https://en.wikipedia.org/w/api.php'
let WIKI_USER_AGENT = 'ConfoederatioDataview/1.0 (https://confoederatio.org; historical atlas event timeline compiler)'


/**
 * Extracts normalised semantic content tokens from an event text for cross-source deduplication.
 *
 * @param {string} arg0_text
 *
 * @returns {Set<string>}
 */
export function buildEventSemanticTokens (arg0_text: string): Set<string> {
  //Convert from parameters
  let text = String(arg0_text || '')

  //Declare local instance variables
  let normalized = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\bx-rays?\b/g, 'xray')
    .replace(/\bon the origin of species\b/g, 'evolution natural selection')
    .replace(/\bphilosophiae naturalis principia mathematica\b/g, 'principia gravitation motion')
    .replace(/\brevolve around the sun\b/g, 'heliocentric sun')
    .replace(/[^a-z0-9\s]/g, ' ')
  let parts = normalized.split(/\s+/)
  let tokens = new Set<string>()

  //Function body
  for (let i = 0; i < parts.length; i++) {
    let raw = parts[i]
    if (raw.length < 3 || /^\d+$/.test(raw))
      continue
    let mapped = SEMANTIC_ALIASES[raw] || raw
    if (mapped.length < 4 && mapped !== 'dna' && mapped !== 'sun' && mapped !== 'rna' && mapped !== 'gsm')
      continue
    if (DEDUP_STOP_WORDS.has(mapped))
      continue
    tokens.add(mapped)
  }

  //Return statement
  return tokens
}


/**
 * Converts simple `<math>...</math>` LaTeX snippets into readable plain Unicode text.
 *
 * @param {string} arg0_raw_wikitext
 *
 * @returns {string}
 */
export function convertMathTagsToPlainText (arg0_raw_wikitext: string): string {
  //Convert from parameters
  let raw = String(arg0_raw_wikitext || '')

  //Return statement
  return raw.replace(/<math\b[^>]*>([\s\S]*?)<\/math>/gi, (_arg0_m, arg1_expr) => {
    let expr = String(arg1_expr || '').trim()
    expr = expr
      .replace(/\\t?binom\{([^{}]+)\}\{([^{}]+)\}/g, 'C($1, $2)')
      .replace(/\\t?frac\{([^{}]+)\}\{([^{}]+)\}/g, '($1)/($2)')
      .replace(/\\pi\b/g, 'π')
      .replace(/\\times\b/g, '×')
      .replace(/\\cdot\b/g, '·')
      .replace(/\^2\b/g, '²')
      .replace(/\^3\b/g, '³')
      .replace(/\\(?:text|mathrm|mathbf)\{([^{}]+)\}/g, '$1')
      .replace(/[{}]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    return expr
  })
}


/**
 * Extracts numbered space/scientific programme identifiers (e.g. `apollo:8`, `mariner:4`) so
 * different missions in the same year are never conflated during date matching.
 *
 * @param {string} arg0_text
 *
 * @returns {Map<string, Set<string>>}
 */
function extractNumberedMissionTags (arg0_text: string): Map<string, Set<string>> {
  //Convert from parameters
  let text = String(arg0_text || '')

  //Declare local instance variables
  let m: RegExpExecArray | null
  let map = new Map<string, Set<string>>()
  let re = /\b(apollo|explorer|gemini|luna|mariner|mars|mercury|pioneer|salyut|shenzhou|soyuz|sputnik|venera|voyager)\s+(\d{1,4})\b/gi

  //Function body
  for (let guard = 0; guard < 16 && (m = re.exec(text)) !== null; guard++) {
    let prog = m[1].toLowerCase()
    let num = m[2]
    let set = map.get(prog) || new Set<string>()
    set.add(num)
    map.set(prog, set)
  }

  //Return statement
  return map
}


/**
 * Fetches and parses Wikipedia `<YEAR>_in_science` pages in batches (20 years/request) for Tier 4
 * exact-date enrichment of Science events.
 *
 * @param {number[]} arg0_years
 * @param {Record<string, ScienceYearDatedBullet[]>} arg1_science_years_cache
 *
 * @returns {Promise<number>}
 */
export async function fetchMissingScienceYearsBatchesAsync (
  arg0_years: number[],
  arg1_science_years_cache: Record<string, ScienceYearDatedBullet[]>
): Promise<number> {
  //Convert from parameters
  let science_years = arg1_science_years_cache
  let years = arg0_years

  //Declare local instance variables
  let batches: number[][] = []
  let batch_size = 20
  let cursor = 0
  let fetched_count = 0
  let missing = years.filter((arg0_y) => science_years[String(arg0_y)] === undefined)

  //Guard clauses
  if (missing.length === 0)
    return 0

  //Function body
  for (let i = 0; i < missing.length; i += batch_size)
    batches.push(missing.slice(i, i + batch_size))

  let worker = async (): Promise<void> => {
    for (; cursor < batches.length;) {
      let batch = batches[cursor++]
      for (let i = 0; i < batch.length; i++)
        science_years[String(batch[i])] = []

      let titles = batch.map((arg0_y) => `${arg0_y}_in_science`)
      let url = `${WIKI_API_BASE}?action=query&prop=revisions&rvprop=content&rvslots=main&redirects=1&titles=${encodeURIComponent(titles.join('|'))}&format=json&formatversion=2`
      try {
        let res = await fetch(url, {
          headers: { 'Accept': 'application/json', 'User-Agent': WIKI_USER_AGENT },
        })
        if (!res.ok)
          continue
        let json: any = await res.json()
        let pages = json?.query?.pages || []
        for (let p = 0; p < pages.length; p++) {
          let pg = pages[p]
          let title_str = String(pg?.title || '')
          let ym = title_str.match(/^(\d{4})\s+in\s+science$/i)
          if (!ym || pg?.missing)
            continue
          let wt = String(pg?.revisions?.[0]?.slots?.main?.content || '')
          if (!wt)
            continue
          science_years[ym[1]] = parseScienceYearWikitextBullets(wt)
          fetched_count++
        }
      } catch (arg0_err) {
        console.error('[EventsDateEnricher] Science-year batch fetch failed:', arg0_err)
      }
    }
  }

  let workers: Promise<void>[] = []
  let concurrency = Math.min(3, batches.length)
  for (let w = 0; w < concurrency; w++)
    workers.push(worker())
  await Promise.all(workers)

  //Return statement
  return fetched_count
}


/**
 * Finds the index of an existing event that semantically duplicates an incoming event, or `-1`.
 *
 * @param {DeduplicatableEventRecord[]} arg0_existing
 * @param {string} arg1_text
 * @param {number} arg2_year
 * @param {OverlayGraphEventCategory} arg3_category
 * @param {boolean} arg4_is_supplemental
 *
 * @returns {number}
 */
export function findSemanticDuplicateEventIndex (
  arg0_existing: DeduplicatableEventRecord[],
  arg1_text: string,
  arg2_year: number,
  arg3_category: OverlayGraphEventCategory,
  arg4_is_supplemental: boolean,
  arg5_date_label?: string
): number {
  //Convert from parameters
  let category = arg3_category
  let existing = arg0_existing
  let in_date_label = arg5_date_label
  let is_supplemental = arg4_is_supplemental
  let text = arg1_text
  let year = Math.trunc(arg2_year)

  //Guard clauses
  if (!is_supplemental && category !== 2)
    return -1

  //Declare local instance variables
  let in_has_exact_day = getDateLabelPrecision(in_date_label) === 3
  let in_tokens = buildEventSemanticTokens(text)

  //Guard clauses
  if (in_tokens.size === 0)
    return -1

  //Function body
  for (let i = 0; i < existing.length; i++) {
    let ex = existing[i]
    let dy = Math.abs(Math.trunc(ex.y) - year)
    if (dy > 2)
      continue
    if (dy > 0 && ex.c !== 2 && category !== 2)
      continue
    //Never merge two independently exact-dated events that occurred more than 14 days apart
    if (in_has_exact_day && getDateLabelPrecision(ex.d) === 3 && Math.abs(ex.y - arg2_year) > 0.04)
      continue

    let ex_tokens = buildEventSemanticTokens(ex.t)
    if (ex_tokens.size === 0)
      continue

    let shared = 0
    for (let tok of in_tokens) {
      if (ex_tokens.has(tok))
        shared++
    }
    if (shared === 0)
      continue

    let min_size = Math.min(in_tokens.size, ex_tokens.size)
    let containment = shared/min_size
    let union_size = in_tokens.size + ex_tokens.size - shared
    let jaccard = union_size > 0 ? shared/union_size : 0

    if (dy === 0) {
      if (shared >= 3)
        return i
      if (shared >= 2 && (containment >= 0.5 || jaccard >= 0.22))
        return i
      //Single-concept anchor match within the exact same year (e.g. `transistor`, `dna`, `x-ray`)
      if (
        shared === 1 &&
        ex.c === 2 &&
        (
          (in_tokens.has('transistor') && ex_tokens.has('transistor')) ||
          (in_tokens.has('dna') && ex_tokens.has('dna') && Math.abs(year) === 1953) ||
          (in_tokens.has('xray') && ex_tokens.has('xray'))
        )
      )
        return i
    } else if (dy <= 2) {
      //Strict cross-year match ONLY for well-known 1–2 year discovery/publication offsets
      if (
        shared >= 2 &&
        (
          (in_tokens.has('hooke') && ex_tokens.has('hooke') && in_tokens.has('cell') && ex_tokens.has('cell')) ||
          (in_tokens.has('leeuwenhoek') && ex_tokens.has('leeuwenhoek') && in_tokens.has('microbe') && ex_tokens.has('microbe')) ||
          (in_tokens.has('fleming') && ex_tokens.has('fleming') && in_tokens.has('penicillin') && ex_tokens.has('penicillin'))
        )
      )
        return i
    }
  }

  //Return statement
  return -1
}


/**
 * Returns a monotonic precision score for an event date label so exact dates always beat
 * approximate or year-only dates:
 * - `3` = day precision (`14 July 1789AD`, `9–15 March 2016AD`)
 * - `2` = month precision (`October 1962AD`, `November–December 1947AD`)
 * - `1` = exact year (`1687AD`, no `~`)
 * - `0` = approximate year (`~1583AD`, `~3000BC`)
 *
 * @param {string | undefined} arg0_date_label
 *
 * @returns {number}
 */
export function getDateLabelPrecision (arg0_date_label?: string): number {
  //Convert from parameters
  let d = String(arg0_date_label || '').trim()

  //Guard clauses
  if (!d)
    return 1
  if (d.startsWith('~') || /^(?:c\.|circa|ca\.?)\b/i.test(d))
    return 0

  //Function body
  if (/^\d{1,2}(?:–\d{1,2})?\s+[A-Z][a-z]+/.test(d))
    return 3
  if (/^(?:January|February|March|April|May|June|July|August|September|October|November|December)/i.test(d))
    return 2

  //Return statement
  return 1
}


/**
 * Returns whether an event text represents a biographical date-of-death entry
 * (e.g. `Death of Albert Einstein.`, `Galileo Galilei dies.`), which must be excluded
 * from the Science timeline.
 *
 * @param {string} arg0_text
 *
 * @returns {boolean}
 */
export function isDateOfDeathEvent (arg0_text: string): boolean {
  //Convert from parameters
  let text = String(arg0_text || '').trim()

  //Guard clauses
  if (!text)
    return false

  //Function body
  if (/^(?:the\s+)?death\s+of\s+/i.test(text))
    return true
  if (/\((?:born|b\.)\s+\d{3,4}[^)]*\)/i.test(text) && text.length < 100)
    return true
  if (/\b(?:dies|died|passes away|passed away|killed in a duel|fatally wounded)\b/i.test(text)) {
    //Preserve genuine scientific/spaceflight/medical events that mention deaths in context
    if (/\b(?:vaccine|vaccinat|smallpox|virus|disease|discover|invent|spacecraft|rocket|crash|fire|explosion|launch|expedition|experiment)\b/i.test(text))
      return false
    return true
  }

  //Return statement
  return false
}


/**
 * Matches an undated Science event against dated bullets extracted from Wikipedia's `<YEAR>_in_science` page.
 * Requires at least one shared non-person-name scientific/topic token (preventing person-name-only false matches)
 * and guards against numbered mission mismatches (e.g. `Apollo 8` vs `Apollo 7`).
 *
 * @param {string} arg0_event_text
 * @param {ScienceYearDatedBullet[]} arg1_year_bullets
 * @param {boolean} arg2_require_day
 *
 * @returns {{ day: number | null; end_day: number | null; month: number } | null}
 */
export function matchEventInScienceYearBullets (
  arg0_event_text: string,
  arg1_year_bullets: ScienceYearDatedBullet[],
  arg2_require_day: boolean
): { day: number | null; end_day: number | null; month: number } | null {
  //Convert from parameters
  let bullets = arg1_year_bullets
  let event_text = arg0_event_text
  let require_day = arg2_require_day

  //Guard clauses
  if (!bullets || bullets.length === 0)
    return null

  //Declare local instance variables
  let best: { day: number | null; end_day: number | null; month: number; score: number } | null = null
  let ev_low = event_text.toLowerCase()
  let ev_missions = extractNumberedMissionTags(event_text)
  let ev_tokens = buildEventSemanticTokens(event_text)
  let lead_name_tokens = new Set<string>()

  //Identify author/person surnames appearing immediately before `:` or at the beginning of the bullet
  let name_prefix_m = event_text.match(/^((?:(?:Sir|Lord|Dr\.?)\s+)?[A-Z][a-zA-ZÀ-ÿ'.-]+(?:\s+[A-Z][a-zA-ZÀ-ÿ'.-]+){1,3})(?:\s*[:(]|\s+(?:publishes|discovers|invents|develops|proposes|proves|states|describes|arrives|stops|passes|tests|creates|demonstrates|isolates|observes|sequences|constructs|announces))/)
  if (name_prefix_m) {
    for (let tok of buildEventSemanticTokens(name_prefix_m[1]))
      lead_name_tokens.add(tok)
  }

  //Guard clauses
  if (ev_tokens.size === 0)
    return null

  //Function body
  for (let i = 0; i < bullets.length; i++) {
    let b = bullets[i]
    if (require_day && b.d === null)
      continue
    if (isDateOfDeathEvent(b.t))
      continue

    //Reject mismatched numbered missions (e.g. Apollo 8 vs Apollo 7)
    if (ev_missions.size > 0) {
      let b_missions = extractNumberedMissionTags(b.t)
      let mission_conflict = false
      for (let [prog, nums] of ev_missions.entries()) {
        let b_nums = b_missions.get(prog)
        if (b_nums && b_nums.size > 0) {
          let any_overlap = false
          for (let n of nums) {
            if (b_nums.has(n))
              any_overlap = true
          }
          if (!any_overlap) {
            mission_conflict = true
            break
          }
        }
      }
      if (mission_conflict)
        continue
    }

    //Reject verb-action conflict for arrival vs conviction (e.g. Galileo arrives in Rome vs convicted of heresy)
    let b_low = b.t.toLowerCase()
    if (/\barrives\b/.test(ev_low) && /\b(?:convicted|sentenced|recant)\b/.test(b_low))
      continue

    let b_tokens = buildEventSemanticTokens(b.t)
    if (b_tokens.size === 0)
      continue

    let shared = 0
    let shared_topic = 0
    for (let tok of ev_tokens) {
      if (b_tokens.has(tok)) {
        shared++
        if (!NON_TOPIC_PERSON_OR_GENERIC.has(tok) && !lead_name_tokens.has(tok))
          shared_topic++
      }
    }
    if (shared < 2)
      continue
    //Require at least 1 shared non-person-name scientific/topic token
    if (shared_topic < 1)
      continue

    let containment = shared/Math.min(ev_tokens.size, b_tokens.size)
    if (shared === 2 && containment < 0.34)
      continue

    let score = shared*18 + shared_topic*14 + Math.round(containment*25) + (b.d !== null ? 12 : 0)
    //Prefer confirmed discovery announcements over preliminary/indirect hints (e.g. 4 July vs 2 July 2012 Higgs boson)
    if (/\b(?:indirect evidence|preliminary|speculat)\b/.test(b_low) && !/\b(?:indirect|preliminary|speculat)\b/.test(ev_low))
      score -= 22
    if (/\b(?:cern|5 sigma|announces? the discovery|confirmed)\b/.test(b_low))
      score += 14

    if (!best || score > best.score) {
      best = {
        day: b.d,
        end_day: b.e ?? null,
        month: b.m,
        score,
      }
    }
  }

  //Return statement
  return best ? { day: best.day, end_day: best.end_day, month: best.month } : null
}


/**
 * Extracts dated non-biographical science bullets from a Wikipedia `<YEAR>_in_science` page's wikitext,
 * strictly skipping `Births`, `Deaths`, `Awards`, `Prizes`, and `References` sections.
 *
 * @param {string} arg0_wikitext
 *
 * @returns {ScienceYearDatedBullet[]}
 */
export function parseScienceYearWikitextBullets (arg0_wikitext: string): ScienceYearDatedBullet[] {
  //Convert from parameters
  let wt = preprocessTimelineWikitext(arg0_wikitext)

  //Declare local instance variables
  let active_day: number | null = null
  let active_end_day: number | null = null
  let active_month: number | null = null
  let in_skipped = false
  let lines = wt.split(/\r?\n/)
  let month_lookup: Record<string, number> = {
    april: 3, august: 7, december: 11, february: 1, january: 0, july: 6,
    june: 5, march: 2, may: 4, november: 10, october: 9, september: 8,
  }
  let month_src = '(?:January|February|March|April|May|June|July|August|September|October|November|December)'
  let out: ScienceYearDatedBullet[] = []

  let stripLightMarkup = (arg0_raw: string): string => {
    return arg0_raw
      .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\{\{[^{}]*\}\}/g, '')
      .replace(/<\/?[a-z][^>]*>/gi, '')
      .replace(/'''?/g, '')
      .replace(/&nbsp;|&#160;/g, ' ')
      .replace(/&ndash;|&#8211;/g, '–')
      .replace(/&mdash;|&#8212;/g, '—')
      .replace(/\s+/g, ' ')
      .trim()
  }

  //Function body
  for (let i = 0; i < lines.length; i++) {
    let raw = lines[i].trim()
    if (!raw)
      continue

    let hm = raw.match(/^(={2,4})\s*(.+?)\s*\1$/)
    if (hm) {
      let level = hm[1].length
      let h_clean = stripLightMarkup(hm[2]).toLowerCase()
      if (level === 2) {
        in_skipped = /\b(?:births?|deaths?|awards?|prizes?|nobel|references?|see also|external links?|notes?|undated)\b/.test(h_clean)
        active_month = null
        active_day = null
        active_end_day = null
      } else if (/\b(?:births?|deaths?|awards?|prizes?|nobel|undated)\b/.test(h_clean)) {
        in_skipped = true
      } else if (month_lookup[h_clean] !== undefined) {
        active_month = month_lookup[h_clean]
        active_day = null
        active_end_day = null
      }
      continue
    }

    if (in_skipped)
      continue

    let bm = raw.match(/^(\*{1,2})\s*(.+)$/)
    if (!bm)
      continue

    let depth = bm[1].length
    let cleaned = stripLightMarkup(bm[2])
    if (!cleaned || isDateOfDeathEvent(cleaned))
      continue
    if (/\b(?:nobel prize|physiology or medicine|physics prize|chemistry prize)\b/i.test(cleaned))
      continue

    //Match cross-month ranges `* November 17 – December 23 – ...` or `* July–October – ...`
    let m_span = cleaned.match(
      new RegExp(`^(${month_src})(?:\\s+\\d{1,2})?\\s*[–-]\\s*(${month_src})(?:\\s+(\\d{1,2}))?\\s*[–—:-]\\s*(.+)$`, 'i')
    )
    if (depth === 1 && m_span) {
      let m1 = month_lookup[m_span[1].toLowerCase()]
      let m2 = month_lookup[m_span[2].toLowerCase()]
      let rest = m_span[4].trim()
      if (m1 !== undefined && m2 !== undefined && rest.length >= 12) {
        out.push({ d: null, e: null, m: m1, m2, t: rest.slice(0, 260) })
        continue
      }
    }

    //Match `* May 14 – ...` / `* May 14–16 – ...` / `* May – ...` / `* May 14`
    let m_md = cleaned.match(
      new RegExp(`^(${month_src})(?:\\s+(\\d{1,2})(?:\\s*[–-]\\s*(\\d{1,2}))?)?(?:\\s*[–—:-]\\s*(.*)|$)`, 'i')
    )
    if (depth === 1 && m_md) {
      let m_idx = month_lookup[m_md[1].toLowerCase()]
      let day_val = m_md[2] ? parseInt(m_md[2], 10) : null
      let end_val = m_md[3] ? parseInt(m_md[3], 10) : null
      let rest = (m_md[4] || '').trim()
      let valid_end = (day_val !== null && end_val !== null && end_val > day_val && end_val <= 31) ? end_val : null
      if (m_idx !== undefined && (day_val === null || (day_val >= 1 && day_val <= 31))) {
        active_month = m_idx
        active_day = day_val
        active_end_day = valid_end
        if (rest.length >= 12)
          out.push({ d: day_val, e: valid_end, m: m_idx, t: rest.slice(0, 260) })
        continue
      }
    }

    //Match `* 14 May – ...` / `* 14–16 May – ...` / `* 14 May`
    let m_dm = cleaned.match(
      new RegExp(`^(\\d{1,2})(?:\\s*[–-]\\s*(\\d{1,2}))?\\s+(${month_src})(?:\\s*[–—:-]\\s*(.*)|$)`, 'i')
    )
    if (depth === 1 && m_dm) {
      let day_val = parseInt(m_dm[1], 10)
      let end_val = m_dm[2] ? parseInt(m_dm[2], 10) : null
      let m_idx = month_lookup[m_dm[3].toLowerCase()]
      let rest = (m_dm[4] || '').trim()
      let valid_end = (end_val !== null && end_val > day_val && end_val <= 31) ? end_val : null
      if (m_idx !== undefined && day_val >= 1 && day_val <= 31) {
        active_month = m_idx
        active_day = day_val
        active_end_day = valid_end
        if (rest.length >= 12)
          out.push({ d: day_val, e: valid_end, m: m_idx, t: rest.slice(0, 260) })
        continue
      }
    }

    //Sub-bullet `** ...` inheriting parent date (`* 4 July`) or month heading (`===July===`)
    if (depth === 2 && active_month !== null && cleaned.length >= 12) {
      out.push({ d: active_day, e: active_end_day, m: active_month, t: cleaned.slice(0, 260) })
    }
  }

  //Return statement
  return out
}


/**
 * Pre-processes raw MediaWiki timeline text before line-by-line parsing:
 * strips HTML comments and multiline `<ref>...</ref>` tags, and splits inline merged bold-year bullets.
 *
 * @param {string} arg0_wikitext
 *
 * @returns {string}
 */
export function preprocessTimelineWikitext (arg0_wikitext: string): string {
  //Convert from parameters
  let wt = String(arg0_wikitext || '')

  //Function body
  wt = wt.replace(/<!--[\s\S]*?-->/g, '')
  wt = wt.replace(/<ref\b[^>]*\/>/gi, '')
  wt = wt.replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, '')
  //Split merged inline bold-year bullets such as `... for {{pi}}.'''1500:''' [[Scipione del Ferro]] ...`
  wt = wt.replace(/([.!?]\s*)('''\d{3,4}(?:\s*(?:BC|BCE|AD|CE))?:''')/g, '$1\n* $2')

  //Return statement
  return wt
}
