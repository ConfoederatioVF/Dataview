/**
 * Wikipedia Historical Events scraper and prebake compiler for the Overlay Graph Event Box.
 *
 * Fetches raw wikitext via the official MediaWiki API from:
 * - `Timeline_of_ancient_history`
 * - `Timeline_of_post-classical_history`
 * - `Timelines_of_modern_history` ("General timelines" subpages only, strictly excluding
 *   "Timelines of the future" and any year > 2026)
 * - `Timeline_of_scientific_discoveries` (dedicated Science timeline)
 *
 * Supports bullet lists (`*`, `**`), MediaWiki wikitables (`{| class="wikitable"`),
 * year-based subheadings (`===[[1901]]===`), and `{{section link|...}}` transclusions.
 *
 * Classifies events into:
 * - `0` = Politics & diplomacy (salmon)
 * - `1` = Society & culture (green)
 * - `2` = Inventions & discoveries (cyan)
 *
 * @module core/server/overlay_graph_events_compiler
 */

import fs from 'fs'
import path from 'path'
import JSON5 from 'json5'
import { FilepathDefines } from './filepath_defines.ts'
import {
  enrichUndatedEventsAsync,
  extractWikitextArticleLinks,
} from './overlay_graph_events_date_enricher.ts'
import {
  parseRecentScienceYearCandidates,
  selectStrategicWeeklyScienceEvents,
  type RecentScienceCandidate,
  type RecentScienceConfig,
} from './overlay_graph_events_recent_science.ts'
import {
  applyExactDateOverrides,
  applyManualEventCuration,
  buildManualAddedEventItems,
  writeOverlayEventsPlainTextFiles,
  type ExactDateOverrideRule,
  type ManualAddedEventSpec,
  type ManualEventCurationRule,
} from './overlay_graph_events_curation.ts'
import {
  convertMathTagsToPlainText,
  findSemanticDuplicateEventIndex,
  getDateLabelPrecision,
  isDateOfDeathEvent,
  preprocessTimelineWikitext,
} from './overlay_graph_events_science_helpers.ts'
import type {
  OverlayGraphEventCategory,
  OverlayGraphEventItem,
  OverlayGraphEventsCache,
} from './overlay_graph_cache_types.ts'

interface EventClassificationConfig {
  exactDateOverrides: ExactDateOverrideRule[]
  excludedTitleFragments: string[]
  keywords: {
    inventions: string[]
    politics: string[]
    society: string[]
  }
  manualAddedEvents: ManualAddedEventSpec[]
  manualEventCuration: ManualEventCurationRule[]
  maxEventLength: number
  maxYear: number
  minYear: number
  recentScience?: RecentScienceConfig
  sectionHeadingHints: {
    inventions: string[]
    politics: string[]
    society: string[]
  }
}

interface ParsedEventCandidate {
  category: OverlayGraphEventCategory
  date_label?: string
  is_supplemental?: boolean
  raw_links?: string[]
  text: string
  year: number
}

interface WikiTargetSpec {
  default_category?: OverlayGraphEventCategory
  force_category?: OverlayGraphEventCategory
  is_supplemental?: boolean
  max_year?: number
  min_year?: number
  only_sections?: string[]
  title: string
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
let MONTH_NAMES = '(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan\\.?|Feb\\.?|Mar\\.?|Apr\\.?|Jun\\.?|Jul\\.?|Aug\\.?|Sep\\.?|Sept\\.?|Oct\\.?|Nov\\.?|Dec\\.?)'


/**
 * Resolves a raw English month token (full or abbreviated) to its 0-based index (`0..11`), or `-1`.
 *
 * @param {string} arg0_token
 *
 * @returns {number}
 */
function parseMonthIndex (arg0_token: string): number {
  let key = String(arg0_token || '').toLowerCase().replace(/\./g, '').trim()
  let idx = MONTH_LOOKUP[key]
  return idx !== undefined ? idx : -1
}


/**
 * Formats an exact British English date label (`14 July 1789`, `October 1962`, `24 August 410`)
 * and fractional year from a signed integer year plus optional month index (`0..11`) and day (`1..31`).
 *
 * @param {number} arg0_signed_year
 * @param {number} arg1_month_idx
 * @param {number | null} arg2_day
 * @param {string | null} [arg3_day_range_end]
 *
 * @returns {{ date_label: string; fractional_year: number }}
 */
function buildFullDateInfo (
  arg0_signed_year: number,
  arg1_month_idx: number,
  arg2_day: number | null,
  arg3_day_range_end?: string | null
): { date_label: string; fractional_year: number } {
  let abs_yr = Math.abs(Math.round(arg0_signed_year))
  let era_suffix = arg0_signed_year < 0 ? 'BC' : 'AD'
  let yr_str = `${abs_yr}${era_suffix}`
  let month_idx = Math.max(0, Math.min(11, arg1_month_idx))
  let month_name = MONTH_CANONICAL_NAMES[month_idx]
  let day = (arg2_day !== null && Number.isFinite(arg2_day) && arg2_day >= 1 && arg2_day <= 31)
    ? Math.round(arg2_day)
    : null
  let day_frac = day !== null ? (day - 1)/365.25 : 0
  let frac = (month_idx/12) + day_frac
  let fractional_year = Math.round((Math.round(arg0_signed_year) + frac)*1000)/1000
  let date_label: string
  if (day !== null) {
    let end_day_num = arg3_day_range_end ? parseInt(arg3_day_range_end, 10) : NaN
    date_label = (Number.isFinite(end_day_num) && end_day_num > day && end_day_num <= 31)
      ? `${day}–${end_day_num} ${month_name} ${yr_str}`
      : `${day} ${month_name} ${yr_str}`
  } else {
    date_label = `${month_name} ${yr_str}`
  }
  return { date_label, fractional_year }
}
let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')
let WIKI_API_BASE = 'https://en.wikipedia.org/w/api.php'
let WIKI_USER_AGENT = 'ConfoederatioDataview/1.0 (https://confoederatio.org; historical atlas event timeline compiler)'


/**
 * Scrapes Wikipedia timeline wikitext and writes the plaintext Historical Events files
 * (`overlay_graph_events_politics.txt`, `overlay_graph_events_society.txt`,
 * `overlay_graph_events_science.txt`) into `data/0.socials/overlay_graph/`.
 *
 * @param {{ config_dir?: string; force_refetch?: boolean }} [arg0_options]
 *
 * @returns {Promise<OverlayGraphEventsCache>}
 */
export async function compileOverlayGraphEventsAsync (arg0_options?: {
  config_dir?: string
  force_refetch?: boolean
}): Promise<OverlayGraphEventsCache> {
  //Convert from parameters
  let options = arg0_options || {}
  let config_dir = options.config_dir || path.join(PROJECT_ROOT, 'common')
  let force_refetch = Boolean(options.force_refetch)

  //Declare local instance variables
  let cfg = loadEventClassificationConfig(config_dir)
  let out_dir = getEventsOutputDir()
  let raw_cache_dir = getWikiRawCacheDir()
  let t0 = Date.now()

  //Function body
  if (!fs.existsSync(raw_cache_dir))
    fs.mkdirSync(raw_cache_dir, { recursive: true })

  let targets: WikiTargetSpec[] = [
    { default_category: 1, max_year: -3201, min_year: -10000, title: 'Timeline_of_prehistory' },
    { default_category: 2, max_year: -3200, min_year: -10000, title: 'Timeline_of_historic_inventions' },
    { title: 'Timeline_of_ancient_history' },
    { title: 'Timeline_of_post-classical_history' },
  ]

  //Fetch Timelines_of_modern_history and extract ONLY its "General timelines" subpages (no future timelines)
  let modern_wikitext = await fetchWikiPageWikitextAsync('Timelines_of_modern_history', raw_cache_dir, force_refetch)
  let modern_targets = extractGeneralModernTimelinePages(modern_wikitext, cfg.excludedTitleFragments)
  for (let i = 0; i < modern_targets.length; i++) {
    let mt = modern_targets[i]
    if (!targets.some((arg0_t) => arg0_t.title === mt.title))
      targets.push(mt)
  }

  //Append dedicated Wikipedia Science discoveries timeline after general timelines
  targets.push({
    default_category: 2,
    force_category: 2,
    is_supplemental: true,
    title: 'Timeline_of_scientific_discoveries',
  })

  console.log(
    `[OverlayGraphEventsCompiler] Parsing ${targets.length} Wikipedia timeline pages: ` +
    `${targets.map((arg0_t) => arg0_t.title).join(', ')}`
  )

  let all_candidates: ParsedEventCandidate[] = []
  let loaded_sources: string[] = ['Timelines_of_modern_history']

  for (let i = 0; i < targets.length; i++) {
    let spec = targets[i]
    try {
      let wt = await fetchWikiPageWikitextAsync(spec.title, raw_cache_dir, force_refetch)
      if (!wt)
        continue
      let parsed = parseTimelineWikitext(
        wt,
        spec.title,
        cfg,
        spec.only_sections,
        spec.default_category,
        spec.force_category,
        Boolean(spec.is_supplemental)
      )
      if (spec.min_year !== undefined || spec.max_year !== undefined) {
        let min_y = spec.min_year ?? -Infinity
        let max_y = spec.max_year ?? Infinity
        parsed = parsed.filter((arg0_ev) => arg0_ev.year >= min_y && arg0_ev.year <= max_y)
      }
      console.log(`[OverlayGraphEventsCompiler]   ${spec.title}: ${parsed.length} events`)
      for (let j = 0; j < parsed.length; j++)
        all_candidates.push(parsed[j])
      loaded_sources.push(spec.title)
    } catch (arg0_err) {
      console.error(`[OverlayGraphEventsCompiler] Failed fetching/parsing ${spec.title}:`, arg0_err)
    }
  }

  //Enrich year-only events with verified British English calendar dates (in-text -> Wikidata -> Wikipedia leads -> Year-in-science)
  await enrichUndatedEventsAsync(all_candidates, raw_cache_dir, force_refetch)
  let overrides_applied = applyExactDateOverrides(all_candidates, cfg.exactDateOverrides)
  if (overrides_applied > 0)
    console.log(`[OverlayGraphEventsCompiler] Applied ${overrides_applied} verified exact-date overrides from event_overrides.json5.`)

  //Extract 2023–2025 Science milestones strategically capped at 1 event per ISO week
  if (cfg.recentScience && Array.isArray(cfg.recentScience.pages) && cfg.recentScience.pages.length > 0) {
    let recent_pool: RecentScienceCandidate[] = []
    for (let i = 0; i < cfg.recentScience.pages.length; i++) {
      let rp = cfg.recentScience.pages[i]
      try {
        let wt = await fetchWikiPageWikitextAsync(rp.title, raw_cache_dir, force_refetch)
        if (!wt)
          continue
        let parsed_recent = parseRecentScienceYearCandidates(wt, rp.year, cfg.recentScience)
        for (let j = 0; j < parsed_recent.length; j++)
          recent_pool.push(parsed_recent[j])
        if (!loaded_sources.includes(rp.title))
          loaded_sources.push(rp.title)
      } catch (arg0_err) {
        console.error(`[OverlayGraphEventsCompiler] Failed fetching/parsing recent science page ${rp.title}:`, arg0_err)
      }
    }
    let weekly_selected = selectStrategicWeeklyScienceEvents(
      recent_pool,
      all_candidates,
      cfg.recentScience.maxPerWeek || 1
    )
    console.log(
      `[OverlayGraphEventsCompiler] Selected ${weekly_selected.length} strategic weekly Science events ` +
      `(from ${recent_pool.length} candidates across 2023–2025, max ${cfg.recentScience.maxPerWeek || 1}/week).`
    )
    for (let i = 0; i < weekly_selected.length; i++)
      all_candidates.push(weekly_selected[i])
  }

  let deduped = deduplicateAndSortEvents(all_candidates, cfg)
  let curated = applyManualEventCuration(deduped, cfg.manualEventCuration)
  deduped = curated.events
  let manual_added = buildManualAddedEventItems(cfg.manualAddedEvents)
  if (manual_added.length > 0) {
    let added_count = 0
    for (let i = 0; i < manual_added.length; i++) {
      let ma = manual_added[i]
      let ma_sig = `${Math.trunc(ma.y)}|${ma.t.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 36)}`
      let dup = deduped.some((arg0_e) =>
        `${Math.trunc(arg0_e.y)}|${arg0_e.t.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 36)}` === ma_sig
      )
      if (!dup) {
        deduped.push(ma)
        added_count++
      }
    }
    if (added_count > 0) {
      deduped.sort((arg0_a, arg1_b) => {
        if (arg0_a.y !== arg1_b.y)
          return arg0_a.y - arg1_b.y
        return arg0_a.t.localeCompare(arg1_b.t)
      })
      console.log(`[OverlayGraphEventsCompiler] Added ${added_count} manually curated gap-fill events from event_overrides.json5.`)
    }
  }
  if (curated.removed > 0 || curated.moved > 0 || curated.reworded > 0) {
    console.log(
      `[OverlayGraphEventsCompiler] Applied manual curation ` +
      `(removed=${curated.removed}, moved=${curated.moved}, reworded=${curated.reworded}).`
    )
  }
  let cat_counts = [0, 0, 0]
  for (let i = 0; i < deduped.length; i++)
    cat_counts[deduped[i].c]++

  let payload: OverlayGraphEventsCache = {
    compiled_at: new Date().toISOString(),
    events: deduped,
    sources: loaded_sources,
    version: 1,
  }

  let txt_paths = writeOverlayEventsPlainTextFiles(deduped, out_dir, payload.compiled_at)
  console.log(
    `[OverlayGraphEventsCompiler] Wrote plaintext timelines ` +
    `(${deduped.length} events: politics=${cat_counts[0]}, society=${cat_counts[1]}, inventions=${cat_counts[2]}): ` +
    `${txt_paths.map((arg0_p) => path.basename(arg0_p)).join(', ')} ` +
    `in ${((Date.now() - t0)/1000).toFixed(1)}s.`
  )

  //Return statement
  return payload
}


/**
 * Resolves the on-disk output directory for the Historical Events plaintext timelines.
 *
 * @returns {string}
 */
export function getEventsOutputDir (): string {
  //Declare local instance variables
  let defines = FilepathDefines.get()

  //Return statement
  return defines.root_folders.l_overlay_graph || path.join(PROJECT_ROOT, 'data', '0.socials', 'overlay_graph')
}


/**
 * Resolves the on-disk cache directory for raw Wikipedia timeline JSON payloads and date enrichment caches.
 *
 * @returns {string}
 */
export function getWikiRawCacheDir (): string {
  //Declare local instance variables
  let defines = FilepathDefines.get()

  //Return statement
  return defines.root_folders.l_wiki_raw || path.join(PROJECT_ROOT, 'data', '0.cache', 'wiki_raw')
}


/**
 * Returns whether `arg1_needle` appears in `arg0_text` at a word-start boundary
 * (preventing false substring hits such as `cultur` in `agricultural` or `war` in `towards`).
 *
 * @param {string} arg0_text
 * @param {string} arg1_needle
 *
 * @returns {boolean}
 */
function hasWordStartMatch (arg0_text: string, arg1_needle: string): boolean {
  let needle = arg1_needle
  let pos = 0
  let text = arg0_text
  for (let guard = 0; guard < 24; guard++) {
    let idx = text.indexOf(needle, pos)
    if (idx === -1)
      return false
    if (idx === 0 || !/[a-z]/.test(text[idx - 1]))
      return true
    pos = idx + 1
  }
  return false
}


/**
 * Classifies an event's text + section heading context into `0` (politics), `1` (society), or `2` (inventions).
 *
 * @param {string} arg0_text
 * @param {string} arg1_heading
 * @param {EventClassificationConfig} arg2_cfg
 * @param {OverlayGraphEventCategory} [arg3_default_category]
 *
 * @returns {OverlayGraphEventCategory}
 */
function classifyEventCategory (
  arg0_text: string,
  arg1_heading: string,
  arg2_cfg: EventClassificationConfig,
  arg3_default_category?: OverlayGraphEventCategory
): OverlayGraphEventCategory {
  //Convert from parameters
  let cfg = arg2_cfg
  let default_cat = arg3_default_category
  let heading = String(arg1_heading || '').toLowerCase()
  let text = String(arg0_text || '').toLowerCase()

  //Declare local instance variables
  let score_inv = default_cat === 2 ? 3.5 : 0
  let score_pol = 0
  let score_soc = 0

  //Function body
  for (let i = 0; i < cfg.sectionHeadingHints.inventions.length; i++) {
    if (hasWordStartMatch(heading, cfg.sectionHeadingHints.inventions[i]))
      score_inv += 3.5
  }
  for (let i = 0; i < cfg.sectionHeadingHints.society.length; i++) {
    if (hasWordStartMatch(heading, cfg.sectionHeadingHints.society[i]))
      score_soc += 2.5
  }
  for (let i = 0; i < cfg.sectionHeadingHints.politics.length; i++) {
    if (hasWordStartMatch(heading, cfg.sectionHeadingHints.politics[i]))
      score_pol += 2.5
  }

  for (let i = 0; i < cfg.keywords.inventions.length; i++) {
    if (hasWordStartMatch(text, cfg.keywords.inventions[i]))
      score_inv += 2.2
  }
  for (let i = 0; i < cfg.keywords.society.length; i++) {
    if (hasWordStartMatch(text, cfg.keywords.society[i]))
      score_soc += 1.8
  }
  for (let i = 0; i < cfg.keywords.politics.length; i++) {
    if (hasWordStartMatch(text, cfg.keywords.politics[i]))
      score_pol += 1.6
  }

  //Return statement
  if (score_inv >= score_pol && score_inv >= score_soc && score_inv > 0)
    return 2
  if (score_soc > score_pol && score_soc > 0)
    return 1
  if (score_pol > 0)
    return 0
  return default_cat ?? 0
}


/**
 * Strips balanced `[[File:...]]`, `[[Image:...]]`, and `[[Category:...]]` blocks (even when captions contain nested `[[...]]` links).
 *
 * @param {string} arg0_input
 *
 * @returns {string}
 */
function stripMediaWikiFileBlocks (arg0_input: string): string {
  //Convert from parameters
  let s = arg0_input

  //Declare local instance variables
  let out = ''
  let pos = 0

  //Function body
  for (let guard = 0; guard < 200 && pos < s.length; guard++) {
    let idx = s.slice(pos).search(/\[\[(?:File|Image|Category):/i)
    if (idx === -1) {
      out += s.slice(pos)
      break
    }
    let abs_start = pos + idx
    out += s.slice(pos, abs_start)
    let depth = 0
    let cursor = abs_start
    for (; cursor < s.length - 1; cursor++) {
      if (s[cursor] === '[' && s[cursor + 1] === '[') {
        depth++
        cursor++
      } else if (s[cursor] === ']' && s[cursor + 1] === ']') {
        depth--
        cursor++
        if (depth <= 0) {
          cursor++
          break
        }
      }
    }
    pos = cursor
  }

  //Return statement
  return out
}


/**
 * Strips MediaWiki markup into concise human-readable plain text.
 *
 * @param {string} arg0_raw
 *
 * @returns {string}
 */
function cleanWikitext (arg0_raw: string): string {
  //Convert from parameters
  let s = String(arg0_raw || '')

  //Function body
  //Remove HTML comments, <timeline> blocks, and <ref> blocks; convert <math> into readable text
  s = s.replace(/<!--[\s\S]*?-->/g, '')
  s = s.replace(/<ref\b[^>]*\/>/gi, '')
  s = s.replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, '')
  s = convertMathTagsToPlainText(s)
  s = s.replace(/<br\s*\/?>/gi, ' ')
  s = s.replace(/<\/?[a-z][^>]*>/gi, '')

  //Strip [[File:...]] / [[Image:...]] / [[Category:...]] with nested brackets safely
  s = stripMediaWikiFileBlocks(s)

  //Unwrap common MediaWiki templates before stripping remaining braces
  for (let pass = 0; pass < 4; pass++) {
    s = s.replace(/\{\{(?:circa|c\.|fl\.?)\|([^|}]+)(?:\|([^|}]+))?(?:\|[^}]*)?\}\}/gi, (_arg0_m, arg1_a, arg2_b) => {
      if (arg2_b && /^\d/.test(arg2_b.trim()))
        return `~${arg1_a.trim()}–${arg2_b.trim()}`
      return `~${arg1_a.trim()}`
    })
    s = s.replace(/\{\{(?:circa|c\.)\}\}/gi, '~')
    s = s.replace(/\{\{(?:BCE|BC)\}\}/gi, 'BC')
    s = s.replace(/\{\{(?:CE|AD)\}\}/gi, 'AD')
    s = s.replace(/\{\{pi\}\}/gi, 'π')
    s = s.replace(/\{\{frac\|([^|}]+)\|([^|}]+)\|([^|}]+)\}\}/gi, '$1 $2/$3')
    s = s.replace(/\{\{frac\|([^|}]+)\|([^|}]+)\}\}/gi, '$1/$2')
    s = s.replace(/\{\{val\|([^|}]+)(?:\|[^}]*)?\}\}/gi, (_arg0_m, arg1_val) => String(arg1_val || '').trim())
    s = s.replace(/\{\{(?:convert|cvt)\|([^|}]+)\|([^|}]+)(?:\|[^}]*)?\}\}/gi, (_arg0_m, arg1_val, arg2_unit) => {
      return `${String(arg1_val || '').trim()} ${String(arg2_unit || '').trim()}`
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

  //Unwrap wikilinks [[Target|Label]] -> Label and [[Target]] -> Target
  s = s.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
  s = s.replace(/\[\[([^\]]+)\]\]/g, '$1')
  //External links [https://... Label] -> Label
  s = s.replace(/\[https?:\/\/[^\s\]]+\s+([^\]]+)\]/gi, '$1')
  s = s.replace(/\[https?:\/\/[^\s\]]+\]/gi, '')

  //Remove bold/italic quotes & decode entities
  s = s.replace(/'''?/g, '')
  s = s.replace(/&nbsp;|&#160;/g, ' ')
  s = s.replace(/&ndash;|&#8211;/g, '–')
  s = s.replace(/&mdash;|&#8212;/g, '—')
  s = s.replace(/&amp;/g, '&')
  s = s.replace(/&quot;/g, '"')
  s = s.replace(/&#39;|&apos;/g, '\'')
  s = s.replace(/&minus;/g, '-')
  s = s.replace(/\s+/g, ' ').trim()

  //Clean leading colons/dashes, editorial cross-references, and empty parens
  s = s.replace(/\(\s*see\s+(?:above|below)\s*\)/gi, '')
  s = s.replace(/\(\s*\)/g, '').replace(/\s+([,.;:])/g, '$1').trim()
  s = s.replace(/^[:;\-–—\s]+/, '').trim()

  //Return statement
  return s
}


/**
 * Deduplicates near-identical events within the same year and returns a chronologically sorted array.
 *
 * @param {ParsedEventCandidate[]} arg0_items
 * @param {EventClassificationConfig} arg1_cfg
 *
 * @returns {OverlayGraphEventItem[]}
 */
function deduplicateAndSortEvents (
  arg0_items: ParsedEventCandidate[],
  arg1_cfg: EventClassificationConfig
): OverlayGraphEventItem[] {
  //Convert from parameters
  let cfg = arg1_cfg
  let items = arg0_items

  //Declare local instance variables
  let out: OverlayGraphEventItem[] = []
  let seen = new Map<string, number>()

  //Function body
  for (let i = 0; i < items.length; i++) {
    let it = items[i]
    if (!Number.isFinite(it.year) || it.year < cfg.minYear || it.year > cfg.maxYear)
      continue
    let yr = Math.round(it.year*1000)/1000
    if (yr >= 0 && yr < 1)
      yr = 1 + (yr - Math.floor(yr))
    let int_yr = Math.floor(yr)

    let txt = it.text
      .replace(/\b(?:about\s+)?(?:c\.|circa|ca\.)\s*(\d[\d,]*)(?:\s*(BCE|BC|CE|AD)\b)?/gi, (_arg0_m, arg1_num, arg2_era) => {
        if (!arg2_era)
          return `~${arg1_num}`
        let up = String(arg2_era).toUpperCase()
        let era = up === 'BCE' ? 'BC' : (up === 'CE' ? 'AD' : up)
        return `~${arg1_num}${era}`
      })
      .replace(/\babout\s+~(\d)/gi, '~$1')
      .replace(/(\d%?)\s+[–—-]\s+(\d)/g, '$1–$2')
      .replace(/\.\s+[–—―‒-]\s+[A-Z][^.;:]{1,32}$/, '.')
      .replace(/\s*[—―‒]\s*/g, ': ')
      .replace(/\s+[–-]\s+/g, ': ')
      .replace(/:\s*:/g, ':')
      .trim()
    if (txt.length < 12)
      continue
    //Exclude biographical dates of death from the Science timeline
    if (it.category === 2 && isDateOfDeathEvent(txt))
      continue
    if (txt.length > cfg.maxEventLength) {
      let cut = txt.slice(0, cfg.maxEventLength)
      let sent_idx = -1
      let sent_re = /[.!?](?=\s|$)/g
      let sm: RegExpExecArray | null
      for (let guard = 0; guard < 12 && (sm = sent_re.exec(cut)) !== null; guard++) {
        //Ignore abbreviations like `c.` or single-letter initials
        let prev = cut.slice(Math.max(0, sm.index - 2), sm.index + 1)
        if (/(?:^|\s)[A-Za-z]\.$/.test(prev))
          continue
        if (sm.index >= 60)
          sent_idx = sm.index
      }
      if (sent_idx >= 60) {
        txt = cut.slice(0, sent_idx + 1).trim()
      } else {
        let sp = cut.lastIndexOf(' ')
        let trimmed = (sp > 80 ? cut.slice(0, sp) : cut).replace(/[,;:\s.-]+$/, '')
        //Trim dangling trailing conjunctions/prepositions/articles/participles so clauses never end mid-phrase
        for (let pass = 0; pass < 4; pass++) {
          let next_t = trimmed.replace(/\s+(?:a|about|aiming|an|and|are|as|at|becoming|but|by|for|from|in|including|into|is|it|its|leading|making|marking|of|offering|on|or|providing|revealing|showing|such|that|the|their|these|they|this|those|to|using|was|were|which|with)$/i, '')
          if (next_t === trimmed)
            break
          trimmed = next_t.replace(/[,;:\s.-]+$/, '')
        }
        txt = `${trimmed}.`
      }
    }

    let cleaned_date = it.date_label
      ? it.date_label.trim().replace(/^(?:c\.|circa|ca\.?)\s*/i, '~').replace(/^~\s+/, '~')
      : undefined
    let sig = `${int_yr}|${txt.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 48)}`
    let existing_idx = seen.get(sig)
    if (existing_idx === undefined) {
      let sem_idx = findSemanticDuplicateEventIndex(out, txt, yr, it.category, Boolean(it.is_supplemental), cleaned_date)
      if (sem_idx >= 0)
        existing_idx = sem_idx
    }
    if (existing_idx !== undefined) {
      let prev_rec = out[existing_idx]
      //Prefer exact calendar date over approximate or year-only date when merging duplicates
      if (getDateLabelPrecision(cleaned_date) > getDateLabelPrecision(prev_rec.d)) {
        prev_rec.y = yr
        if (cleaned_date)
          prev_rec.d = cleaned_date
        else
          delete prev_rec.d
      }
      //Ensure matched scientific discoveries remain in the Science column
      if (it.category === 2 && prev_rec.c !== 2)
        prev_rec.c = 2
      continue
    }

    let rec: OverlayGraphEventItem = {
      c: it.category,
      t: txt,
      y: yr,
    }
    if (cleaned_date)
      rec.d = cleaned_date
    seen.set(sig, out.length)
    out.push(rec)
  }

  out.sort((arg0_a, arg1_b) => {
    if (arg0_a.y !== arg1_b.y)
      return arg0_a.y - arg1_b.y
    return arg0_a.t.localeCompare(arg1_b.t)
  })

  //Return statement
  return out
}


/**
 * Extracts subpage targets strictly from the `== General timelines ==` section of
 * `Timelines_of_modern_history`, supporting both `[[...]]` and `{{section link|Page|Section}}`,
 * and stopping strictly before any `Future` subsection.
 *
 * @param {string} arg0_wikitext
 * @param {string[]} arg1_excluded_fragments
 *
 * @returns {WikiTargetSpec[]}
 */
function extractGeneralModernTimelinePages (
  arg0_wikitext: string,
  arg1_excluded_fragments: string[]
): WikiTargetSpec[] {
  //Convert from parameters
  let excluded = arg1_excluded_fragments
  let wt = String(arg0_wikitext || '')

  //Declare local instance variables
  let fallback: WikiTargetSpec[] = [
    { only_sections: ['events', 'inventions, discoveries, introductions'], title: '15th_century' },
    { only_sections: ['significant events', 'events', 'inventions, discoveries, introductions'], title: '16th_century' },
    { title: 'Timeline_of_the_17th_century' },
    { title: 'Timeline_of_the_18th_century' },
    { title: 'Timeline_of_the_19th_century' },
    { title: 'Timeline_of_the_20th_century' },
    { title: 'Timeline_of_the_21st_century' },
  ]
  let found: WikiTargetSpec[] = []
  let in_general = false
  let in_future_sub = false
  let lines = wt.split(/\r?\n/)

  let isExcludedTitle = (arg0_t: string): boolean => {
    let low = arg0_t.toLowerCase()
    for (let e = 0; e < excluded.length; e++) {
      if (low.includes(excluded[e]))
        return true
    }
    return false
  }

  let pushTarget = (arg0_raw_title: string, arg1_section?: string): void => {
    let title = arg0_raw_title.trim().replace(/\s+/g, '_')
    if (!title || title.includes(':') || isExcludedTitle(title))
      return
    let low = title.toLowerCase()
    let is_century = /^\d+(?:st|nd|rd|th)_century$/.test(low)
    let is_general_timeline = low.startsWith('timeline_of_the_') && (low.includes('century') || low.includes('cold_war'))
    if (!is_century && !is_general_timeline)
      return

    let existing = found.find((arg0_f) => arg0_f.title === title)
    if (existing)
      return

    if (is_century) {
      let sec_list = ['events', 'significant events', 'inventions, discoveries, introductions']
      if (arg1_section && !sec_list.includes(arg1_section.toLowerCase()))
        sec_list.push(arg1_section.toLowerCase())
      found.push({ only_sections: sec_list, title })
    } else {
      found.push({ title })
    }
  }

  //Function body
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim()
    let h2 = line.match(/^==\s*([^=][^=]*?)\s*==$/)
    if (h2) {
      let heading_low = h2[1].toLowerCase()
      if (heading_low.includes('general timeline')) {
        in_general = true
        in_future_sub = false
        continue
      }
      if (in_general)
        break
    }

    if (!in_general)
      continue

    let h3 = line.match(/^===\s*(.+?)\s*===$/)
    if (h3) {
      in_future_sub = /future/i.test(h3[1])
      continue
    }

    if (in_future_sub || /future/i.test(line))
      continue

    //1. {{section link|15th century|Events}}
    let sec_re = /\{\{section\s+link\|([^|}]+)(?:\|([^|}]+))?[^}]*\}\}/gi
    let sm: RegExpExecArray | null
    for (let iter = 0; iter < 20 && (sm = sec_re.exec(line)) !== null; iter++)
      pushTarget(sm[1], sm[2])

    //2. [[Timeline of the 17th century]]
    let link_re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g
    let lm: RegExpExecArray | null
    for (let iter = 0; iter < 20 && (lm = link_re.exec(line)) !== null; iter++)
      pushTarget(lm[1])
  }

  //Return statement
  return found.length > 0 ? found : fallback
}


/**
 * Fetches a Wikipedia page's raw wikitext via MediaWiki API with disk caching under `data/0.cache/wiki_raw/`.
 *
 * @param {string} arg0_page_title
 * @param {string} arg1_cache_dir
 * @param {boolean} arg2_force_refetch
 *
 * @returns {Promise<string>}
 */
async function fetchWikiPageWikitextAsync (
  arg0_page_title: string,
  arg1_cache_dir: string,
  arg2_force_refetch: boolean
): Promise<string> {
  //Convert from parameters
  let cache_dir = arg1_cache_dir
  let force_refetch = arg2_force_refetch
  let page_title = arg0_page_title

  //Declare local instance variables
  let safe_name = page_title.replace(/[^A-Za-z0-9_-]+/g, '_')
  let cache_file = path.join(cache_dir, `${safe_name}.json`)

  //Guard clauses
  if (!force_refetch && fs.existsSync(cache_file)) {
    try {
      let cached = JSON.parse(fs.readFileSync(cache_file, 'utf-8'))
      if (typeof cached?.wikitext === 'string' && cached.wikitext.length > 0)
        return cached.wikitext
    } catch {}
  }

  //Function body
  let url = `${WIKI_API_BASE}?action=parse&page=${encodeURIComponent(page_title)}&prop=wikitext&format=json&formatversion=2&redirects=1`
  let res = await fetch(url, {
    headers: {
      'Accept': 'application/json',
      'User-Agent': WIKI_USER_AGENT,
    },
  })
  if (!res.ok)
    throw new Error(`HTTP ${res.status} fetching ${page_title}`)

  let json: any = await res.json()
  let wikitext = String(json?.parse?.wikitext || '')
  if (!wikitext)
    throw new Error(`Empty wikitext returned for ${page_title}`)

  fs.writeFileSync(
    cache_file,
    JSON.stringify({ fetched_at: new Date().toISOString(), title: page_title, wikitext }),
    'utf-8'
  )

  //Return statement
  return wikitext
}


/**
 * Loads `common/overlay_graph/event_overrides.json5` with resilient defaults.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {EventClassificationConfig}
 */
function loadEventClassificationConfig (arg0_config_dir: string): EventClassificationConfig {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let cfg_path = path.join(config_dir, 'overlay_graph', 'event_overrides.json5')
  let fallback: EventClassificationConfig = {
    exactDateOverrides: [],
    excludedTitleFragments: ['future', 'far_future', '3rd_millennium'],
    keywords: {
      inventions: ['invent', 'discover', 'science', 'printing', 'steam engine', 'vaccine', 'space', 'internet'],
      politics: ['war', 'battle', 'treaty', 'empire', 'kingdom', 'republic', 'dynasty', 'independence', 'revolution'],
      society: ['religion', 'church', 'university', 'culture', 'plague', 'famine', 'art', 'philosophy', 'slavery'],
    },
    manualAddedEvents: [],
    manualEventCuration: [],
    maxEventLength: 190,
    maxYear: 2026,
    minYear: -10000,
    sectionHeadingHints: {
      inventions: ['invention', 'discover', 'science', 'technolog'],
      politics: ['politic', 'war', 'military', 'empire'],
      society: ['society', 'culture', 'religion', 'art', 'literature'],
    },
  }

  //Guard clauses
  if (!fs.existsSync(cfg_path))
    return fallback

  //Function body
  try {
    let parsed = JSON5.parse(fs.readFileSync(cfg_path, 'utf-8'))
    return {
      exactDateOverrides: Array.isArray(parsed.exactDateOverrides) ? parsed.exactDateOverrides : fallback.exactDateOverrides,
      excludedTitleFragments: parsed.excludedTitleFragments || fallback.excludedTitleFragments,
      keywords: parsed.keywords || fallback.keywords,
      manualAddedEvents: Array.isArray(parsed.manualAddedEvents) ? parsed.manualAddedEvents : fallback.manualAddedEvents,
      manualEventCuration: Array.isArray(parsed.manualEventCuration) ? parsed.manualEventCuration : fallback.manualEventCuration,
      maxEventLength: parsed.maxEventLength || fallback.maxEventLength,
      maxYear: parsed.maxYear ?? fallback.maxYear,
      minYear: parsed.minYear ?? fallback.minYear,
      recentScience: parsed.recentScience || undefined,
      sectionHeadingHints: parsed.sectionHeadingHints || fallback.sectionHeadingHints,
    }
  } catch (arg0_err) {
    console.error('[OverlayGraphEventsCompiler] Failed reading event_overrides.json5:', arg0_err)
    return fallback
  }
}


/**
 * Parses a leading historical year expression from a cleaned timeline bullet, table cell, or heading.
 *
 * @param {string} arg0_text
 * @param {boolean} arg1_default_bc
 * @param {string} arg2_page_title
 *
 * @returns {{ date_label?: string; rest: string; year: number } | null}
 */
function parseLeadingYearExpression (
  arg0_text: string,
  arg1_default_bc: boolean,
  arg2_page_title: string
): { date_label?: string; rest: string; year: number } | null {
  //Convert from parameters
  let default_bc = arg1_default_bc
  let page_title = arg2_page_title.toLowerCase()
  let text = arg0_text.trim()

  //Function body
  //Handle "12 kya: ..." or "12 kya – 10 kya: ..." (thousands of years ago -> approximate BC year <= 10000BC)
  let kya_m = text.match(/^(?:(?:c\.?|circa|ca\.?|about|at\s+least|~)\s*)?(\d+(?:\.\d+)?)\s*(?:kya|ka)(?:\s*[–~-]\s*(?:(?:c\.?|~)\s*)?\d+(?:\.\d+)?\s*(?:kya|ka)?)?\s*[:–—-]\s*(.+)$/i)
  if (kya_m) {
    let kya_val = parseFloat(kya_m[1])
    if (Number.isFinite(kya_val) && kya_val > 2 && kya_val <= 12.1) {
      let bc_yr = Math.round(kya_val*1000) - 2000
      if (bc_yr >= 1 && bc_yr <= 10000) {
        return {
          date_label: `~${bc_yr}BC`,
          rest: kya_m[2].trim(),
          year: -bc_yr,
        }
      }
    }
  }

  //Handle "Late 4th millennium BC: ...", "12th century: ...", "By the 4th century: ...", "4th – 3rd century BC: ...", "1st to 4th century: ..."
  let mil_m = text.match(/^(?:by\s+(?:the\s+)?)?(?:(early|mid|late)\s+)?(\d+)(?:st|nd|rd|th)(?:\s*(?:[–-]|to)\s*(\d+)(?:st|nd|rd|th))?\s+(millennium|centur(?:y|ies))(?:\s+(BC|BCE|AD|CE))?\s*[:–—-]+\s*(.+)$/i)
  if (mil_m) {
    let mod = (mil_m[1] || 'mid').toLowerCase()
    let ord = parseInt(mil_m[2], 10)
    let ord2 = mil_m[3] ? parseInt(mil_m[3], 10) : null
    let unit = mil_m[4].toLowerCase().startsWith('millennium') ? 'millennium' : 'century'
    let era = (mil_m[5] || (default_bc ? 'BC' : 'AD')).toUpperCase()
    let is_bc = era === 'BC' || era === 'BCE'
    let span = unit === 'millennium' ? 1000 : 100
    let yr: number
    if (ord2 !== null && Number.isFinite(ord2)) {
      let y1 = is_bc ? -(ord*span - Math.round(span*0.5)) : ((ord - 1)*span + Math.round(span*0.5))
      let y2 = is_bc ? -(ord2*span - Math.round(span*0.5)) : ((ord2 - 1)*span + Math.round(span*0.5))
      yr = Math.round((y1 + y2)/2)
    } else {
      let offset = mod === 'early' ? 0.15 : (mod === 'late' ? 0.85 : 0.5)
      yr = is_bc
        ? -(ord*span - Math.round(span*offset))
        : ((ord - 1)*span + Math.round(span*offset))
    }
    if (yr === 0)
      yr = is_bc ? -1 : 1
    return {
      date_label: `~${Math.abs(yr)}${is_bc ? 'BC' : 'AD'}`,
      rest: mil_m[6].trim(),
      year: yr,
    }
  }

  //Handle "May 8, 1945 – ..." or "May 1945: ..."
  let month_day_year = text.match(
    new RegExp(`^(${MONTH_NAMES})\\s+(?:(\\d{1,2})(?:\\s*[–-]\\s*(\\d{1,2}))?,?\\s+)?(\\d{3,4})\\s*(BC|BCE|AD|CE)?(?:\\s*[:–—,-]\\s*(.*)|$)`, 'i')
  )
  if (month_day_year) {
    let m_idx = parseMonthIndex(month_day_year[1])
    let day_val = month_day_year[2] ? parseInt(month_day_year[2], 10) : null
    let end_day = month_day_year[3] || null
    let raw_yr = parseInt(month_day_year[4], 10)
    let era = (month_day_year[5] || '').toUpperCase()
    let is_bc = era === 'BC' || era === 'BCE'
    let signed_yr = is_bc ? -raw_yr : raw_yr
    if (m_idx >= 0) {
      let info = buildFullDateInfo(signed_yr, m_idx, day_val, end_day)
      return {
        date_label: info.date_label,
        rest: (month_day_year[6] || '').trim(),
        year: info.fractional_year,
      }
    }
  }

  //Handle "14 July 1789: ..." or "16–28 October 1962 – ..."
  let day_month_year = text.match(
    new RegExp(`^(\\d{1,2})(?:\\s*[–-]\\s*(\\d{1,2}))?\\s+(${MONTH_NAMES}),?\\s+(\\d{3,4})\\s*(BC|BCE|AD|CE)?(?:\\s*[:–—,-]\\s*(.*)|$)`, 'i')
  )
  if (day_month_year) {
    let day_val = parseInt(day_month_year[1], 10)
    let end_day = day_month_year[2] || null
    let m_idx = parseMonthIndex(day_month_year[3])
    let raw_yr = parseInt(day_month_year[4], 10)
    let era = (day_month_year[5] || '').toUpperCase()
    let is_bc = era === 'BC' || era === 'BCE'
    let signed_yr = is_bc ? -raw_yr : raw_yr
    if (m_idx >= 0) {
      let info = buildFullDateInfo(signed_yr, m_idx, day_val, end_day)
      return {
        date_label: info.date_label,
        rest: (day_month_year[6] || '').trim(),
        year: info.fractional_year,
      }
    }
  }

  //Handle "~3200 BC: ...", "c. 3200 BC: ...", "By 499: ...", "10,000 BC – 9000 BC: ...", "9200 BC – 9000 BC: ...", "3000 – 2500 BC: ...", "470~469 BC: ...", "1220s: ...", "2002:– ...", "1914"
  let yr_re = /^(?:(c\.?|circa|ca\.?|about|by|~)\s*)?(\d{1,2},\d{3}|\d{1,5})(s)?(?:\s*(BC|BCE|AD|CE))?(?:\s*[–~-]\s*(?:(?:c\.?|~)\s*)?(\d{1,2},\d{3}|\d{1,5})\s*(BC|BCE|AD|CE)?)?\s*(BC|BCE|AD|CE)?(?:\s*\([^)]*\))?(?:\s*[:–—-]+\s*(.*)|$)/i
  let m = text.match(yr_re)
  if (!m)
    return null

  let circa = Boolean(m[1] || m[3])
  let num1 = parseInt(m[2].replace(/,/g, ''), 10)
  let era_tok = (m[4] || m[6] || m[7] || '').toUpperCase()
  let rest = (m[8] || '').trim()

  if (!Number.isFinite(num1) || num1 === 0 || num1 > 10000)
    return null

  //Check whether the match had an explicit range/era/BC-AD or colon separator when prose follows
  if (
    !era_tok &&
    rest.length > 0 &&
    num1 < 100 &&
    !page_title.includes('ancient') &&
    !page_title.includes('post-classical') &&
    !page_title.includes('scientific_discoveries')
  )
    return null

  let is_bc = false
  if (era_tok === 'BC' || era_tok === 'BCE')
    is_bc = true
  else if (era_tok === 'AD' || era_tok === 'CE')
    is_bc = false
  else if (
    page_title.includes('ancient') ||
    page_title.includes('prehistory') ||
    page_title.includes('inventions') ||
    page_title.includes('scientific_discoveries')
  )
    is_bc = default_bc
  else if (num1 > 2026)
    is_bc = true

  let signed_yr = is_bc ? -num1 : num1
  let date_label: string | undefined
  if (circa)
    date_label = is_bc ? `~${num1}BC` : `~${num1}AD`

  //If the trailing event text immediately begins with a calendar date (e.g. `1740: 9 October, ...` or `1940: June: ...`), extract full date
  if (!circa && rest.length > 0) {
    let inline_md = extractLeadingMonthDayPrefix(rest, signed_yr)
    if (inline_md && inline_md.rest.length >= 12) {
      return {
        date_label: inline_md.date_label,
        rest: inline_md.rest,
        year: inline_md.year,
      }
    }
  }

  //Return statement
  return {
    date_label,
    rest,
    year: signed_yr,
  }
}


/**
 * Extracts a leading calendar month/day expression from a bullet or cell relative to `arg1_year`
 * (e.g. `January 1: ...`, `9 October, ...`, `22 June – 31 July`, `April: ...`),
 * returning British English `date_label`, fractional `year`, and remaining event prose.
 *
 * @param {string} arg0_text
 * @param {number} arg1_year
 *
 * @returns {{ date_label: string; rest: string; year: number } | null}
 */
function extractLeadingMonthDayPrefix (
  arg0_text: string,
  arg1_year: number
): { date_label: string; rest: string; year: number } | null {
  //Convert from parameters
  let txt = arg0_text.trim()
  let year = Math.round(arg1_year)

  //Function body
  //Pattern 0: `Month1–Month2 (:|-|,)? rest` e.g. `April–May: The Katyn massacre...`, `May–June: ...`
  let p_mrange = txt.match(
    new RegExp(
      `^(?:(?:early|mid|late)[\\s-]+)?(${MONTH_NAMES})\\s*[–-]\\s*(${MONTH_NAMES})(?:\\s*\\([^)]*\\))?(?:\\s*[:–—,-]\\s*(.*)|$)`,
      'i'
    )
  )
  if (p_mrange) {
    let m1 = parseMonthIndex(p_mrange[1])
    let m2 = parseMonthIndex(p_mrange[2])
    let rest = (p_mrange[3] || '').trim()
    let has_sep_or_end = rest.length > 0 || p_mrange[0].length === txt.length
    if (m1 >= 0 && m2 >= 0 && has_sep_or_end) {
      let abs_yr = Math.abs(year)
      let era_suffix = year < 0 ? 'BC' : 'AD'
      let info = buildFullDateInfo(year, m1, null)
      let clean_rest = rest.length > 0 ? `${rest[0].toUpperCase()}${rest.slice(1)}` : rest
      return {
        date_label: `${MONTH_CANONICAL_NAMES[m1]}–${MONTH_CANONICAL_NAMES[m2]} ${abs_yr}${era_suffix}`,
        rest: clean_rest,
        year: info.fractional_year,
      }
    }
  }

  //Pattern 1: `Month Day(–Day)? (:|-|,)? rest` e.g. `January 1: ...`, `May 14: ...`, `June: ...`, `April – ...`
  let p_md = txt.match(
    new RegExp(
      `^(?:(?:early|mid|late)[\\s-]+)?(${MONTH_NAMES})(?:\\s+(\\d{1,2})(?:\\s*\\([^)]*\\))?)?(?:\\s*[–-]\\s*(?:(${MONTH_NAMES})\\s+)?(\\d{1,2}))?(?:\\s*\\([^)]*\\))?(?:\\s*[:–—,-]\\s*(.*)|$)`,
      'i'
    )
  )
  if (p_md) {
    let m_idx = parseMonthIndex(p_md[1])
    let day_val = p_md[2] ? parseInt(p_md[2], 10) : null
    let end_month = p_md[3] || null
    let end_day = (!end_month && p_md[4]) ? p_md[4] : null
    let rest = (p_md[5] || '').trim()
    //Require either explicit separator + rest OR standalone date-only token (e.g. `24 August` or `October 30:`)
    let has_sep_or_end = rest.length > 0 || p_md[0].length === txt.length
    if (m_idx >= 0 && has_sep_or_end && (day_val === null || (day_val >= 1 && day_val <= 31))) {
      let info = buildFullDateInfo(year, m_idx, day_val, end_day)
      let clean_rest = rest.length > 0 ? `${rest[0].toUpperCase()}${rest.slice(1)}` : rest
      return {
        date_label: info.date_label,
        rest: clean_rest,
        year: info.fractional_year,
      }
    }
  }

  //Pattern 2: `Day(–Day)? Month (:|-|,)? rest` e.g. `9 October, ...`, `24 August`, `22 June – 31 July`
  let p_dm = txt.match(
    new RegExp(
      `^(\\d{1,2})(?:\\s*[–-]\\s*(\\d{1,2}))?\\s+(${MONTH_NAMES})(?:\\s*[–-]\\s*\\d{1,2}\\s+${MONTH_NAMES})?(?:\\s*\\([^)]*\\))?(?:\\s*[:–—,-]\\s*(.*)|$)`,
      'i'
    )
  )
  if (p_dm) {
    let day_val = parseInt(p_dm[1], 10)
    let end_day = p_dm[2] || null
    let m_idx = parseMonthIndex(p_dm[3])
    let rest = (p_dm[4] || '').trim()
    let has_sep_or_end = rest.length > 0 || p_dm[0].length === txt.length
    if (m_idx >= 0 && has_sep_or_end && day_val >= 1 && day_val <= 31) {
      let info = buildFullDateInfo(year, m_idx, day_val, end_day)
      let clean_rest = rest.length > 0 ? `${rest[0].toUpperCase()}${rest.slice(1)}` : rest
      return {
        date_label: info.date_label,
        rest: clean_rest,
        year: info.fractional_year,
      }
    }
  }

  //Return statement
  return null
}


/**
 * Parses a MediaWiki wikitable (`{| ... |}`) containing Year | Date | Event | Significance columns
 * (used by `Timeline_of_post-classical_history`).
 *
 * @param {string[]} arg0_table_lines
 * @param {string} arg1_heading
 * @param {string} arg2_page_title
 * @param {boolean} arg3_default_bc
 * @param {EventClassificationConfig} arg4_cfg
 *
 * @returns {ParsedEventCandidate[]}
 */
function parseWikitableEvents (
  arg0_table_lines: string[],
  arg1_heading: string,
  arg2_page_title: string,
  arg3_default_bc: boolean,
  arg4_cfg: EventClassificationConfig
): ParsedEventCandidate[] {
  //Convert from parameters
  let cfg = arg4_cfg
  let default_bc = arg3_default_bc
  let heading = arg1_heading
  let page_title = arg2_page_title
  let table_lines = arg0_table_lines

  //Declare local instance variables
  let current_cells: string[] = []
  let out: ParsedEventCandidate[] = []

  let flushRow = (): void => {
    if (current_cells.length < 2) {
      current_cells = []
      return
    }
    let year_cell = cleanWikitext(current_cells[0] || '')
    let parsed_yr = parseLeadingYearExpression(year_cell, default_bc, page_title)
    if (!parsed_yr) {
      current_cells = []
      return
    }
    //Columns are usually [Year, Date, Event, Significance] or [Year, Event, Significance]
    let event_cell = ''
    let final_date_label = parsed_yr.date_label
    let final_year = parsed_yr.year
    let raw_event_cell = ''
    if (current_cells.length >= 3) {
      let c1 = cleanWikitext(current_cells[1] || '')
      let c2 = cleanWikitext(current_cells[2] || '')
      if (c2.length >= 12) {
        event_cell = c2
        raw_event_cell = current_cells[2] || ''
        if (c1 && c1.length <= 42) {
          let cell_md = extractLeadingMonthDayPrefix(c1, parsed_yr.year)
          if (cell_md) {
            final_date_label = cell_md.date_label
            final_year = cell_md.year
          }
        }
      } else if (c1.length >= 12) {
        event_cell = c1
        raw_event_cell = current_cells[1] || ''
      }
    } else {
      event_cell = cleanWikitext(current_cells[1] || '')
      raw_event_cell = current_cells[1] || ''
    }

    if (event_cell.length >= 12) {
      out.push({
        category: classifyEventCategory(event_cell, heading, cfg),
        date_label: final_date_label,
        raw_links: extractWikitextArticleLinks(raw_event_cell),
        text: event_cell,
        year: final_year,
      })
    }
    current_cells = []
  }

  //Function body
  for (let i = 0; i < table_lines.length; i++) {
    let line = table_lines[i].trim()
    if (!line || line.startsWith('{|') || line.startsWith('!') || line.startsWith('|+'))
      continue
    if (line.startsWith('|-')) {
      flushRow()
      continue
    }
    if (line.startsWith('|}')) {
      flushRow()
      break
    }
    if (line.startsWith('|')) {
      let body = line.slice(1)
      let parts = body.split(/\|\|/)
      for (let p = 0; p < parts.length; p++) {
        let cell = parts[p]
        //Strip optional cell attribute prefix like `style="..." | value`
        let attr_idx = cell.indexOf('|')
        if (attr_idx >= 0 && !cell.slice(0, attr_idx).includes('[[') && !cell.slice(0, attr_idx).includes('{{'))
          cell = cell.slice(attr_idx + 1)
        current_cells.push(cell.trim())
      }
    } else if (current_cells.length > 0) {
      current_cells[current_cells.length - 1] += ` ${line}`
    }
  }
  flushRow()

  //Return statement
  return out
}


/**
 * Parses a Wikipedia timeline page's wikitext into dated, categorised historical event candidates.
 *
 * @param {string} arg0_wikitext
 * @param {string} arg1_page_title
 * @param {EventClassificationConfig} arg2_cfg
 * @param {string[]} [arg3_only_sections]
 *
 * @returns {ParsedEventCandidate[]}
 */
function parseTimelineWikitext (
  arg0_wikitext: string,
  arg1_page_title: string,
  arg2_cfg: EventClassificationConfig,
  arg3_only_sections?: string[],
  arg4_default_category?: OverlayGraphEventCategory,
  arg5_force_category?: OverlayGraphEventCategory,
  arg6_is_supplemental?: boolean
): ParsedEventCandidate[] {
  //Convert from parameters
  let cfg = arg2_cfg
  let default_category = arg4_default_category
  let force_category = arg5_force_category
  let is_supplemental = Boolean(arg6_is_supplemental)
  let only_sections = arg3_only_sections
  let page_title = arg1_page_title
  let wt = preprocessTimelineWikitext(arg0_wikitext)

  //Declare local instance variables
  let active_subdate: { date_label: string; year: number } | null = null
  let active_year: number | null = null
  let active_year_from_heading = false
  let active_year_label: string | undefined
  let page_low = page_title.toLowerCase()
  let current_era_bc = (
    page_low.includes('ancient') ||
    page_low.includes('prehistory') ||
    page_low.includes('inventions') ||
    page_low.includes('scientific_discoveries')
  )
  let current_heading = ''
  let current_top_section = ''
  let in_skipped_section = Boolean(only_sections && only_sections.length > 0)
  let in_timeline_tag = false
  let lines = wt.split(/\r?\n/)
  let results: ParsedEventCandidate[] = []
  let skip_sections = new Set<string>([
    'births',
    'deaths',
    'external links',
    'further reading',
    'notes',
    'overview',
    'references',
    'see also',
    'significant people',
    'timeline of the future',
  ])

  //Function body
  for (let i = 0; i < lines.length; i++) {
    let raw_line = lines[i].trim()
    if (!raw_line)
      continue

    //Skip EasyTimeline <timeline>...</timeline> graphical chart blocks
    if (/<timeline\b/i.test(raw_line)) {
      in_timeline_tag = true
      continue
    }
    if (in_timeline_tag) {
      if (/<\/timeline>/i.test(raw_line))
        in_timeline_tag = false
      continue
    }

    //Track MediaWiki headings (== Heading ==, === Subheading ===, ==== Sub-subheading ====)
    let heading_match = raw_line.match(/^(={2,5})\s*(.+?)\s*\1$/)
    if (heading_match) {
      let level = heading_match[1].length
      let h_text = cleanWikitext(heading_match[2])
      let h_low = h_text.toLowerCase()

      if (level === 2) {
        current_top_section = h_low
        if (only_sections && only_sections.length > 0) {
          in_skipped_section = !only_sections.some((arg0_s) => h_low.includes(arg0_s))
        } else {
          in_skipped_section = skip_sections.has(h_low) || h_low.includes('future') || h_low.includes('people') || h_low.includes('births') || h_low.includes('deaths')
        }
      } else if (skip_sections.has(h_low) || h_low.includes('future') || h_low.includes('births') || h_low.includes('deaths')) {
        in_skipped_section = true
      } else if (!only_sections || only_sections.some((arg0_s) => current_top_section.includes(arg0_s))) {
        if (!skip_sections.has(current_top_section))
          in_skipped_section = false
      }

      current_heading = h_text
      if (/\b(?:bc|bce)\b/i.test(h_text))
        current_era_bc = true
      else if (/\b(?:common era|ad|ce)\b/i.test(h_text) || /\b(?:1[4-9]\d\d|20\d\d)\b/.test(h_text) || /\b(?:1[5-9]th|20th|21st)\b/i.test(h_text))
        current_era_bc = false

      //Check if heading itself is a single year (e.g. ===[[1901]]=== or === 2015 ===)
      let heading_yr = parseLeadingYearExpression(h_text, current_era_bc, page_title)
      active_subdate = null
      if (heading_yr && heading_yr.rest.length === 0) {
        active_year = heading_yr.year
        active_year_label = heading_yr.date_label
        active_year_from_heading = true
      } else {
        active_year = null
        active_year_label = undefined
        active_year_from_heading = false
      }
      continue
    }

    if (in_skipped_section)
      continue

    //Parse MediaWiki wikitables ({| ... |}) used in Timeline of post-classical history
    if (raw_line.startsWith('{|')) {
      let table_lines: string[] = [raw_line]
      let j = i + 1
      for (; j < lines.length; j++) {
        table_lines.push(lines[j])
        if (lines[j].trim().startsWith('|}'))
          break
      }
      let table_events = parseWikitableEvents(
        table_lines,
        `${current_top_section} ${current_heading}`,
        page_title,
        current_era_bc,
        cfg
      )
      for (let t = 0; t < table_events.length; t++)
        results.push(table_events[t])
      i = j
      continue
    }

    //Parse bullet list entries (* or ** with or without space after *)
    let bullet_match = raw_line.match(/^(\*{1,2})\s*(.+)$/)
    if (!bullet_match)
      continue

    let depth = bullet_match[1].length
    let raw_bullet = bullet_match[2]
    let bullet_links = extractWikitextArticleLinks(raw_bullet)
    let cleaned = cleanWikitext(raw_bullet)
    if (!cleaned)
      continue

    let parsed_date = parseLeadingYearExpression(cleaned, current_era_bc, page_title)
    if (parsed_date && (!active_year_from_heading || parsed_date.rest.length >= 12)) {
      if (depth === 1 && parsed_date.rest.length < 8) {
        active_year = parsed_date.year
        active_year_label = parsed_date.date_label
        active_year_from_heading = false
        active_subdate = null
        continue
      }

      if (depth === 1 && !active_year_from_heading) {
        active_year = parsed_date.year
        active_year_label = parsed_date.date_label
        active_subdate = null
      }

      if (parsed_date.rest.length >= 12) {
        let resolved_cat = force_category !== undefined
          ? force_category
          : classifyEventCategory(parsed_date.rest, `${current_top_section} ${current_heading}`, cfg, default_category)
        results.push({
          category: resolved_cat,
          date_label: parsed_date.date_label,
          is_supplemental,
          raw_links: bullet_links,
          text: parsed_date.rest,
          year: parsed_date.year,
        })
      }
      continue
    }

    //Bullet inside a year heading (=== 1901 ===) or sub-bullet inheriting parent year/subdate
    if (active_year !== null && (active_year_from_heading || depth === 2)) {
      let extracted = extractLeadingMonthDayPrefix(cleaned, active_year)
      if (extracted) {
        if (depth === 1 && extracted.rest.length < 12) {
          //Date-only parent bullet like `* October 30:` whose `**` children carry the events
          active_subdate = { date_label: extracted.date_label, year: extracted.year }
          continue
        }
        if (depth === 1)
          active_subdate = null
        if (extracted.rest.length >= 12) {
          let resolved_cat = force_category !== undefined
            ? force_category
            : classifyEventCategory(extracted.rest, `${current_top_section} ${current_heading}`, cfg, default_category)
          results.push({
            category: resolved_cat,
            date_label: extracted.date_label,
            is_supplemental,
            raw_links: bullet_links,
            text: extracted.rest,
            year: extracted.year,
          })
        }
        continue
      }
      if (depth === 1)
        active_subdate = null
      if (cleaned.length < 12)
        continue
      let use_label = (depth === 2 && active_subdate) ? active_subdate.date_label : active_year_label
      let use_year = (depth === 2 && active_subdate) ? active_subdate.year : active_year
      let resolved_cat = force_category !== undefined
        ? force_category
        : classifyEventCategory(cleaned, `${current_top_section} ${current_heading}`, cfg, default_category)
      results.push({
        category: resolved_cat,
        date_label: use_label,
        is_supplemental,
        raw_links: bullet_links,
        text: cleaned,
        year: use_year,
      })
    }
  }

  //Return statement
  return results
}
