/**
 * Wikipedia Historical Events scraper and prebake compiler for the Overlay Graph Event Box.
 *
 * Fetches raw wikitext via the official MediaWiki API from:
 * - `Timeline_of_ancient_history`
 * - `Timeline_of_post-classical_history`
 * - `Timelines_of_modern_history` ("General timelines" subpages only, strictly excluding
 *   "Timelines of the future" and any year > 2026)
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
import { writeGzipJsonAtomic } from './overlay_graph_compiler.ts'
import type {
  OverlayGraphEventCategory,
  OverlayGraphEventItem,
  OverlayGraphEventsCache,
} from './overlay_graph_cache_types.ts'

interface EventClassificationConfig {
  excludedTitleFragments: string[]
  keywords: {
    inventions: string[]
    politics: string[]
    society: string[]
  }
  maxEventLength: number
  maxYear: number
  minYear: number
  sectionHeadingHints: {
    inventions: string[]
    politics: string[]
    society: string[]
  }
}

interface ParsedEventCandidate {
  category: OverlayGraphEventCategory
  date_label?: string
  text: string
  year: number
}

interface WikiTargetSpec {
  only_sections?: string[]
  title: string
}

let MONTH_NAMES = '(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan\\.?|Feb\\.?|Mar\\.?|Apr\\.?|Jun\\.?|Jul\\.?|Aug\\.?|Sep\\.?|Sept\\.?|Oct\\.?|Nov\\.?|Dec\\.?)'
let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')
let WIKI_API_BASE = 'https://en.wikipedia.org/w/api.php'
let WIKI_USER_AGENT = 'ConfoederatioDataview/1.0 (https://confoederatio.org; historical atlas event timeline compiler)'


/**
 * Compiles `data/overlay_graph/overlay_graph_events.json.gz` from Wikipedia timeline wikitext.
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
  let out_path = getEventsCachePath()
  let raw_cache_dir = path.join(path.dirname(out_path), 'wiki_raw')
  let t0 = Date.now()

  //Function body
  if (!fs.existsSync(raw_cache_dir))
    fs.mkdirSync(raw_cache_dir, { recursive: true })

  let targets: WikiTargetSpec[] = [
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
      let parsed = parseTimelineWikitext(wt, spec.title, cfg, spec.only_sections)
      console.log(`[OverlayGraphEventsCompiler]   ${spec.title}: ${parsed.length} events`)
      for (let j = 0; j < parsed.length; j++)
        all_candidates.push(parsed[j])
      loaded_sources.push(spec.title)
    } catch (arg0_err) {
      console.error(`[OverlayGraphEventsCompiler] Failed fetching/parsing ${spec.title}:`, arg0_err)
    }
  }

  let deduped = deduplicateAndSortEvents(all_candidates, cfg)
  let cat_counts = [0, 0, 0]
  for (let i = 0; i < deduped.length; i++)
    cat_counts[deduped[i].c]++

  let payload: OverlayGraphEventsCache = {
    compiled_at: new Date().toISOString(),
    events: deduped,
    sources: loaded_sources,
    version: 1,
  }

  writeGzipJsonAtomic(out_path, payload)
  let bytes = fs.existsSync(out_path) ? fs.statSync(out_path).size : 0
  console.log(
    `[OverlayGraphEventsCompiler] Wrote ${path.basename(out_path)} ` +
    `(${deduped.length} events: politics=${cat_counts[0]}, society=${cat_counts[1]}, inventions=${cat_counts[2]}; ` +
    `${(bytes/1024).toFixed(1)} KB) in ${((Date.now() - t0)/1000).toFixed(1)}s.`
  )

  //Return statement
  return payload
}


/**
 * Resolves the on-disk gzip cache path for the Historical Events overlay cache.
 *
 * @returns {string}
 */
export function getEventsCachePath (): string {
  //Declare local instance variables
  let defines = FilepathDefines.get()
  let dir = defines.root_folders.l_overlay_graph || path.join(PROJECT_ROOT, 'data', 'overlay_graph')

  //Return statement
  return path.join(dir, 'overlay_graph_events.json.gz')
}


/**
 * Classifies an event's text + section heading context into `0` (politics), `1` (society), or `2` (inventions).
 *
 * @param {string} arg0_text
 * @param {string} arg1_heading
 * @param {EventClassificationConfig} arg2_cfg
 *
 * @returns {OverlayGraphEventCategory}
 */
function classifyEventCategory (
  arg0_text: string,
  arg1_heading: string,
  arg2_cfg: EventClassificationConfig
): OverlayGraphEventCategory {
  //Convert from parameters
  let cfg = arg2_cfg
  let heading = String(arg1_heading || '').toLowerCase()
  let text = String(arg0_text || '').toLowerCase()

  //Declare local instance variables
  let score_inv = 0
  let score_pol = 0
  let score_soc = 0

  //Function body
  for (let i = 0; i < cfg.sectionHeadingHints.inventions.length; i++) {
    if (heading.includes(cfg.sectionHeadingHints.inventions[i]))
      score_inv += 3.5
  }
  for (let i = 0; i < cfg.sectionHeadingHints.society.length; i++) {
    if (heading.includes(cfg.sectionHeadingHints.society[i]))
      score_soc += 2.5
  }
  for (let i = 0; i < cfg.sectionHeadingHints.politics.length; i++) {
    if (heading.includes(cfg.sectionHeadingHints.politics[i]))
      score_pol += 2.5
  }

  for (let i = 0; i < cfg.keywords.inventions.length; i++) {
    if (text.includes(cfg.keywords.inventions[i]))
      score_inv += 2.2
  }
  for (let i = 0; i < cfg.keywords.society.length; i++) {
    if (text.includes(cfg.keywords.society[i]))
      score_soc += 1.8
  }
  for (let i = 0; i < cfg.keywords.politics.length; i++) {
    if (text.includes(cfg.keywords.politics[i]))
      score_pol += 1.6
  }

  //Return statement
  if (score_inv >= score_pol && score_inv >= score_soc && score_inv > 0)
    return 2
  if (score_soc > score_pol && score_soc > 0)
    return 1
  return 0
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
  //Remove HTML comments, <timeline> blocks, and <ref> blocks
  s = s.replace(/<!--[\s\S]*?-->/g, '')
  s = s.replace(/<ref\b[^>]*\/>/gi, '')
  s = s.replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, '')
  s = s.replace(/<br\s*\/?>/gi, ' ')
  s = s.replace(/<\/?[a-z][^>]*>/gi, '')

  //Strip [[File:...]] / [[Image:...]] / [[Category:...]] with nested brackets safely
  s = stripMediaWikiFileBlocks(s)

  //Unwrap common MediaWiki templates before stripping remaining braces
  for (let pass = 0; pass < 4; pass++) {
    s = s.replace(/\{\{(?:circa|c\.|fl\.?)\|([^|}]+)(?:\|([^|}]+))?(?:\|[^}]*)?\}\}/gi, (_arg0_m, arg1_a, arg2_b) => {
      if (arg2_b && /^\d/.test(arg2_b.trim()))
        return `c. ${arg1_a.trim()}–${arg2_b.trim()}`
      return `c. ${arg1_a.trim()}`
    })
    s = s.replace(/\{\{(?:circa|c\.)\}\}/gi, 'c.')
    s = s.replace(/\{\{(?:BCE|BC)\}\}/gi, 'BC')
    s = s.replace(/\{\{(?:CE|AD)\}\}/gi, 'AD')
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

  //Clean leading colons/dashes and empty parens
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
  let seen = new Set<string>()

  //Function body
  for (let i = 0; i < items.length; i++) {
    let it = items[i]
    if (!Number.isFinite(it.year) || it.year < cfg.minYear || it.year > cfg.maxYear)
      continue
    let yr = Math.round(it.year)
    if (yr === 0)
      yr = 1

    let txt = it.text.trim()
    if (txt.length < 12)
      continue
    if (txt.length > cfg.maxEventLength) {
      let cut = txt.slice(0, cfg.maxEventLength)
      let sp = cut.lastIndexOf(' ')
      txt = `${(sp > 80 ? cut.slice(0, sp) : cut).replace(/[,;:\s-]+$/, '')}…`
    }

    let sig = `${yr}|${txt.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 48)}`
    if (seen.has(sig))
      continue
    seen.add(sig)

    let rec: OverlayGraphEventItem = {
      c: it.category,
      t: txt,
      y: yr,
    }
    if (it.date_label)
      rec.d = it.date_label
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
 * Fetches a Wikipedia page's raw wikitext via MediaWiki API with disk caching under `wiki_raw/`.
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
    excludedTitleFragments: ['future', 'far_future', '3rd_millennium'],
    keywords: {
      inventions: ['invent', 'discover', 'science', 'printing', 'steam engine', 'vaccine', 'space', 'internet'],
      politics: ['war', 'battle', 'treaty', 'empire', 'kingdom', 'republic', 'dynasty', 'independence', 'revolution'],
      society: ['religion', 'church', 'university', 'culture', 'plague', 'famine', 'art', 'philosophy', 'slavery'],
    },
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
      excludedTitleFragments: parsed.excludedTitleFragments || fallback.excludedTitleFragments,
      keywords: parsed.keywords || fallback.keywords,
      maxEventLength: parsed.maxEventLength || fallback.maxEventLength,
      maxYear: parsed.maxYear ?? fallback.maxYear,
      minYear: parsed.minYear ?? fallback.minYear,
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
  //Handle "Late 4th millennium BC: ..." or "Late 24th century BC: ..."
  let mil_m = text.match(/^(?:(early|mid|late)\s+)?(\d+)(?:st|nd|rd|th)\s+(millennium|century)\s+(BC|BCE|AD|CE)?\s*[:–—-]\s*(.+)$/i)
  if (mil_m) {
    let mod = (mil_m[1] || 'mid').toLowerCase()
    let ord = parseInt(mil_m[2], 10)
    let unit = mil_m[3].toLowerCase()
    let era = (mil_m[4] || (default_bc ? 'BC' : 'AD')).toUpperCase()
    let is_bc = era === 'BC' || era === 'BCE'
    let span = unit === 'millennium' ? 1000 : 100
    let offset = mod === 'early' ? 0.15 : (mod === 'late' ? 0.85 : 0.5)
    let yr = is_bc
      ? -(ord*span - Math.round(span*offset))
      : ((ord - 1)*span + Math.round(span*offset))
    return {
      date_label: `c. ${Math.abs(yr)}${is_bc ? ' BC' : ''}`,
      rest: mil_m[5].trim(),
      year: yr,
    }
  }

  //Handle "May 8, 1945 – ..." or "14 July 1789: ..."
  let month_first = text.match(
    new RegExp(`^(?:${MONTH_NAMES}\\s+(?:\\d{1,2},?\\s+)?|\\d{1,2}\\s+${MONTH_NAMES},?\\s+)(\\d{3,4})\\s*(BC|BCE|AD|CE)?(?:\\s*[:–—-]\\s*(.*)|$)`, 'i')
  )
  if (month_first) {
    let raw_yr = parseInt(month_first[1], 10)
    let era = (month_first[2] || '').toUpperCase()
    let is_bc = era === 'BC' || era === 'BCE'
    return {
      rest: (month_first[3] || '').trim(),
      year: is_bc ? -raw_yr : raw_yr,
    }
  }

  //Handle "c. 3200 BC: ...", "3000 – 2500 BC: ...", "470~469 BC: ...", "200s: ...", "1914"
  let yr_re = /^(?:(c\.?|circa|ca\.?|about)\s+)?(\d{1,5})s?(?:\s*[–~-]\s*(?:c\.?\s*)?(\d{1,5})\s*(?:BC|BCE|AD|CE)?)?\s*(BC|BCE|AD|CE)?(?:\s*\([^)]*\))?(?:\s*[:–—-]\s*(.*)|$)/i
  let m = text.match(yr_re)
  if (!m)
    return null

  let circa = Boolean(m[1])
  let num1 = parseInt(m[2], 10)
  let era_tok = (m[4] || '').toUpperCase()
  let rest = (m[5] || '').trim()

  if (!Number.isFinite(num1) || num1 === 0 || num1 > 10000)
    return null

  //Check whether the match had an explicit range/era/BC-AD or colon separator when prose follows
  if (!era_tok && rest.length > 0 && num1 < 100 && !page_title.includes('ancient') && !page_title.includes('post-classical'))
    return null

  let is_bc = false
  if (era_tok === 'BC' || era_tok === 'BCE')
    is_bc = true
  else if (era_tok === 'AD' || era_tok === 'CE')
    is_bc = false
  else if (page_title.includes('ancient'))
    is_bc = default_bc
  else if (num1 > 2026)
    is_bc = true

  let signed_yr = is_bc ? -num1 : num1
  let date_label: string | undefined
  if (circa)
    date_label = is_bc ? `c. ${num1} BC` : `c. ${num1}`

  //Return statement
  return {
    date_label,
    rest,
    year: signed_yr,
  }
}


/**
 * Strips leading calendar month/day prefix from bullets inside a year-heading section (e.g. `January 1: ...`).
 *
 * @param {string} arg0_text
 *
 * @returns {string}
 */
function stripLeadingMonthDayPrefix (arg0_text: string): string {
  //Convert from parameters
  let txt = arg0_text.trim()

  //Declare local instance variables
  let month_day_re = new RegExp(
    `^(?:early\\s+|mid[- ]|late\\s+)?${MONTH_NAMES}(?:\\s+\\d{1,2}(?:\\s*\\([^)]*\\))?)?(?:\\s*[–-]\\s*(?:${MONTH_NAMES}\\s+)?\\d{1,2})?(?:\\s*\\([^)]*\\))?\\s*[:–—-]\\s*`,
    'i'
  )

  //Function body
  let stripped = txt.replace(month_day_re, '').trim()

  //Return statement
  return stripped.length >= 12 ? stripped : txt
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
    if (current_cells.length >= 3) {
      let c1 = cleanWikitext(current_cells[1] || '')
      let c2 = cleanWikitext(current_cells[2] || '')
      event_cell = c2.length >= 12 ? c2 : (c1.length >= 12 ? c1 : '')
    } else {
      event_cell = cleanWikitext(current_cells[1] || '')
    }

    if (event_cell.length >= 12) {
      out.push({
        category: classifyEventCategory(event_cell, heading, cfg),
        date_label: parsed_yr.date_label,
        text: event_cell,
        year: parsed_yr.year,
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
  arg3_only_sections?: string[]
): ParsedEventCandidate[] {
  //Convert from parameters
  let cfg = arg2_cfg
  let only_sections = arg3_only_sections
  let page_title = arg1_page_title
  let wt = arg0_wikitext

  //Declare local instance variables
  let active_year: number | null = null
  let active_year_from_heading = false
  let active_year_label: string | undefined
  let current_era_bc = page_title.toLowerCase().includes('ancient')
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
    let cleaned = cleanWikitext(bullet_match[2])
    if (!cleaned)
      continue

    let parsed_date = parseLeadingYearExpression(cleaned, current_era_bc, page_title)
    if (parsed_date && (!active_year_from_heading || parsed_date.rest.length >= 12)) {
      if (depth === 1 && parsed_date.rest.length < 8) {
        active_year = parsed_date.year
        active_year_label = parsed_date.date_label
        active_year_from_heading = false
        continue
      }

      if (depth === 1 && !active_year_from_heading) {
        active_year = parsed_date.year
        active_year_label = parsed_date.date_label
      }

      if (parsed_date.rest.length >= 12) {
        results.push({
          category: classifyEventCategory(parsed_date.rest, `${current_top_section} ${current_heading}`, cfg),
          date_label: parsed_date.date_label,
          text: parsed_date.rest,
          year: parsed_date.year,
        })
      }
      continue
    }

    //Bullet inside a year heading (=== 1901 ===) or sub-bullet inheriting parent year
    if (active_year !== null && (active_year_from_heading || depth === 2)) {
      let stripped = stripLeadingMonthDayPrefix(cleaned)
      //Skip pure date-only parent bullets like "* October 30:" whose children carry the events
      if (stripped.length < 12)
        continue
      results.push({
        category: classifyEventCategory(stripped, `${current_top_section} ${current_heading}`, cfg),
        date_label: active_year_label,
        text: stripped,
        year: active_year,
      })
    }
  }

  //Return statement
  return results
}
