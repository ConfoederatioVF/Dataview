/**
 * Plaintext reader and parser for Overlay Graph Historical Events timelines
 * (`overlay_graph_events_politics.txt`, `overlay_graph_events_society.txt`,
 * `overlay_graph_events_science.txt`).
 *
 * Each timeline is stored and edited directly in UTF-8 plaintext with one event per line:
 *   `<DATE_LABEL>: <EVENT_TEXT>`
 * Lines starting with `#` and blank lines are ignored.
 *
 * @module core/server/overlay_graph_events_plaintext
 */

import fs from 'fs'
import path from 'path'
import { FilepathDefines } from './filepath_defines.ts'
import { normaliseOverlayGraphRegionPreset } from '../framework/geopng/types.ts'
import { getOverlayGraphCacheDir } from './overlay_graph_region_mask.ts'
import type {
  OverlayGraphCacheStatusEntry,
  OverlayGraphEventCategory,
  OverlayGraphEventItem,
  OverlayGraphEventsCache,
} from './overlay_graph_cache_types.ts'

export interface EventsPlaintextPaths {
  politics: string
  science: string
  society: string
}

export interface ParsedPlaintextDate {
  date_label?: string
  year: number
}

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


/**
 * Resolves the on-disk plaintext timeline filepaths for Politics, Society, and Science.
 *
 * @param {string | null} [arg0_region_preset='world']
 *
 * @returns {EventsPlaintextPaths}
 */
export function getEventsPlaintextPaths (arg0_region_preset?: string | null): EventsPlaintextPaths {
  //Convert from parameters
  let region_preset = normaliseOverlayGraphRegionPreset(arg0_region_preset)

  //Declare local instance variables
  let defines = FilepathDefines.get()
  let dir = getOverlayGraphCacheDir(region_preset)

  //Function body
  if (region_preset !== 'world') {
    return {
      politics: path.join(dir, 'overlay_graph_events_politics.txt'),
      science: path.join(dir, 'overlay_graph_events_science.txt'),
      society: path.join(dir, 'overlay_graph_events_society.txt'),
    }
  }

  //Return statement
  return {
    politics: defines.filepaths.overlay_graph_events_politics || path.join(dir, 'overlay_graph_events_politics.txt'),
    science: defines.filepaths.overlay_graph_events_science || path.join(dir, 'overlay_graph_events_science.txt'),
    society: defines.filepaths.overlay_graph_events_society || path.join(dir, 'overlay_graph_events_society.txt'),
  }
}


/**
 * Computes a combined mtime/size signature across all three plaintext timeline files for
 * automatic cache invalidation whenever any `.txt` file is edited on disk.
 *
 * @param {string | null} [arg0_region_preset='world']
 *
 * @returns {{ latest_mtime_ms: number; sig: string; total_bytes: number }}
 */
export function getEventsPlaintextSignature (
  arg0_region_preset?: string | null
): { latest_mtime_ms: number; sig: string; total_bytes: number } {
  //Convert from parameters
  let region_preset = normaliseOverlayGraphRegionPreset(arg0_region_preset)

  //Declare local instance variables
  let all_paths: string[]
  let latest_mtime_ms = 0
  let paths = getEventsPlaintextPaths(region_preset)
  let sig_parts: string[] = []
  let total_bytes = 0

  //Function body
  all_paths = [paths.politics, paths.society, paths.science]
  for (let i = 0; i < all_paths.length; i++) {
    let fp = all_paths[i]
    if (fs.existsSync(fp)) {
      let st = fs.statSync(fp)
      let mtime_ms = Math.round(st.mtimeMs)
      if (mtime_ms > latest_mtime_ms)
        latest_mtime_ms = mtime_ms
      total_bytes += st.size
      sig_parts.push(`${mtime_ms}:${st.size}`)
    } else {
      sig_parts.push('missing')
    }
  }

  //Return statement
  return {
    latest_mtime_ms,
    sig: sig_parts.join('|'),
    total_bytes,
  }
}


/**
 * Inspects the three plaintext timeline files and returns an aggregated status entry
 * compatible with `/api/overlay-graph/status`.
 *
 * @param {string | null} [arg0_region_preset='world']
 *
 * @returns {OverlayGraphCacheStatusEntry}
 */
export function inspectEventsPlaintextStatus (
  arg0_region_preset?: string | null
): OverlayGraphCacheStatusEntry {
  //Convert from parameters
  let region_preset = normaliseOverlayGraphRegionPreset(arg0_region_preset)

  //Declare local instance variables
  let all_exist = true
  let all_paths: string[]
  let latest_mtime_ms = 0
  let paths = getEventsPlaintextPaths(region_preset)
  let total_bytes = 0

  //Function body
  all_paths = [paths.politics, paths.society, paths.science]
  for (let i = 0; i < all_paths.length; i++) {
    let fp = all_paths[i]
    if (!fs.existsSync(fp)) {
      all_exist = false
      continue
    }
    let st = fs.statSync(fp)
    total_bytes += st.size
    if (st.mtimeMs > latest_mtime_ms)
      latest_mtime_ms = st.mtimeMs
  }

  //Return statement
  return {
    bytes: total_bytes,
    exists: all_exist,
    file_path: path.dirname(paths.politics),
    mtime_iso: latest_mtime_ms > 0 ? new Date(latest_mtime_ms).toISOString() : null,
  }
}


/**
 * Reads and merges all three plaintext timeline files (`Politics`, `Society`, `Science`)
 * into a sorted `OverlayGraphEventsCache` payload directly from disk.
 *
 * @param {string | null} [arg0_region_preset='world']
 *
 * @returns {OverlayGraphEventsCache}
 */
export function loadOverlayGraphEventsFromPlaintext (
  arg0_region_preset?: string | null
): OverlayGraphEventsCache {
  //Convert from parameters
  let region_preset = normaliseOverlayGraphRegionPreset(arg0_region_preset)

  //Declare local instance variables
  let all_events: OverlayGraphEventItem[] = []
  let latest_mtime_ms = 0
  let paths = getEventsPlaintextPaths(region_preset)
  let sources: string[] = []
  let specs: Array<{ category: OverlayGraphEventCategory; file_path: string }> = [
    { category: 0, file_path: paths.politics },
    { category: 1, file_path: paths.society },
    { category: 2, file_path: paths.science },
  ]

  //Function body
  for (let i = 0; i < specs.length; i++) {
    let spec = specs[i]
    if (!fs.existsSync(spec.file_path)) {
      console.error(`[OverlayGraphEventsPlaintext] Missing plaintext timeline file: ${spec.file_path}`)
      continue
    }
    let st = fs.statSync(spec.file_path)
    if (st.mtimeMs > latest_mtime_ms)
      latest_mtime_ms = st.mtimeMs
    sources.push(path.basename(spec.file_path))
    let parsed_items = parsePlaintextTimelineFile(spec.file_path, spec.category)
    for (let x = 0; x < parsed_items.length; x++)
      all_events.push(parsed_items[x])
  }

  all_events.sort((arg0_a, arg1_b) => {
    if (arg0_a.y !== arg1_b.y)
      return arg0_a.y - arg1_b.y
    if (arg0_a.c !== arg1_b.c)
      return arg0_a.c - arg1_b.c
    return arg0_a.t.localeCompare(arg1_b.t)
  })

  //Return statement
  return {
    compiled_at: latest_mtime_ms > 0 ? new Date(latest_mtime_ms).toISOString() : new Date().toISOString(),
    events: all_events,
    ...(region_preset !== 'world' ? { region_preset } : {}),
    sources,
    version: 1,
  }
}


/**
 * Parses a canonical plaintext date label (e.g. `~10000BC`, `776BC`, `15 March 44BC`,
 * `May 325AD`, `10–21 July 1925AD`, `November–December 1947AD`, `28 June–2 July 1969AD`)
 * into a signed fractional year and optional display label.
 *
 * @param {string} arg0_label
 *
 * @returns {ParsedPlaintextDate | null}
 */
export function parsePlaintextDateLabel (arg0_label: string): ParsedPlaintextDate | null {
  //Convert from parameters
  let raw_label = String(arg0_label || '').trim()

  //Guard clauses
  if (!raw_label)
    return null

  //Declare local instance variables
  let cleaned = raw_label
    .replace(/^(?:c\.|circa|ca\.?)\s*/i, '~')
    .replace(/^~\s+/, '~')
    .replace(/\s+(BC|AD)$/i, (_arg0_m, arg1_era) => arg1_era.toUpperCase())
  let cross_month_match: RegExpMatchArray | null
  let day_match: RegExpMatchArray | null
  let month_match: RegExpMatchArray | null
  let year_only_match: RegExpMatchArray | null

  //Function body
  //1. Approximate or exact year only: `~10000BC`, `~524AD`, `776BC`, `1863AD`
  year_only_match = cleaned.match(/^(~)?(\d{1,6})(BC|AD)$/i)
  if (year_only_match) {
    let is_approx = Boolean(year_only_match[1])
    let yr_num = parseInt(year_only_match[2], 10)
    let era = year_only_match[3].toUpperCase()
    if (!Number.isFinite(yr_num) || yr_num <= 0)
      return null
    let signed_year = era === 'BC' ? -yr_num : yr_num
    return {
      date_label: is_approx ? `~${yr_num}${era}` : undefined,
      year: signed_year,
    }
  }

  //2. Cross-month day range: `28 June–2 July 1969AD`
  cross_month_match = cleaned.match(/^(\d{1,2})\s+([A-Za-z]+)\s*[–-]\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{1,6})(BC|AD)$/i)
  if (cross_month_match) {
    let day_num = parseInt(cross_month_match[1], 10)
    let month_idx = MONTH_LOOKUP[cross_month_match[2].toLowerCase()]
    let yr_num = parseInt(cross_month_match[5], 10)
    let era = cross_month_match[6].toUpperCase()
    if (month_idx === undefined || !Number.isFinite(day_num) || day_num < 1 || day_num > 31 || yr_num <= 0)
      return null
    let signed_year = era === 'BC' ? -yr_num : yr_num
    let frac = (month_idx/12) + (day_num - 1)/365.25
    return {
      date_label: cleaned,
      year: Math.round((signed_year + frac)*1000)/1000,
    }
  }

  //3. Day or day range within a single month: `15 March 44BC`, `10–21 July 1925AD`
  day_match = cleaned.match(/^(\d{1,2})(?:\s*[–-]\s*(\d{1,2}))?\s+([A-Za-z]+)\s+(\d{1,6})(BC|AD)$/i)
  if (day_match) {
    let day_num = parseInt(day_match[1], 10)
    let month_idx = MONTH_LOOKUP[day_match[3].toLowerCase()]
    let yr_num = parseInt(day_match[4], 10)
    let era = day_match[5].toUpperCase()
    if (month_idx === undefined || !Number.isFinite(day_num) || day_num < 1 || day_num > 31 || yr_num <= 0)
      return null
    let signed_year = era === 'BC' ? -yr_num : yr_num
    let frac = (month_idx/12) + (day_num - 1)/365.25
    return {
      date_label: cleaned,
      year: Math.round((signed_year + frac)*1000)/1000,
    }
  }

  //4. Month or month range: `May 325AD`, `November–December 1947AD`
  month_match = cleaned.match(/^([A-Za-z]+)(?:\s*[–-]\s*([A-Za-z]+))?\s+(\d{1,6})(BC|AD)$/i)
  if (month_match) {
    let month_idx = MONTH_LOOKUP[month_match[1].toLowerCase()]
    let yr_num = parseInt(month_match[3], 10)
    let era = month_match[4].toUpperCase()
    if (month_idx === undefined || yr_num <= 0)
      return null
    let signed_year = era === 'BC' ? -yr_num : yr_num
    let frac = month_idx/12
    return {
      date_label: cleaned,
      year: Math.round((signed_year + frac)*1000)/1000,
    }
  }

  //Return statement
  return null
}


/**
 * Parses a single plaintext timeline file into `OverlayGraphEventItem[]`.
 *
 * @param {string} arg0_file_path
 * @param {OverlayGraphEventCategory} arg1_category
 *
 * @returns {OverlayGraphEventItem[]}
 */
export function parsePlaintextTimelineFile (
  arg0_file_path: string,
  arg1_category: OverlayGraphEventCategory
): OverlayGraphEventItem[] {
  //Convert from parameters
  let category = arg1_category
  let file_path = arg0_file_path

  //Guard clauses
  if (!fs.existsSync(file_path)) {
    console.error(`[OverlayGraphEventsPlaintext] Timeline file not found: ${file_path}`)
    return []
  }

  //Declare local instance variables
  let items: OverlayGraphEventItem[] = []
  let lines = fs.readFileSync(file_path, 'utf-8').split(/\r?\n/)

  //Function body
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim()
    if (!line || line.startsWith('#'))
      continue
    let sep_idx = line.indexOf(': ')
    if (sep_idx <= 0) {
      console.error(`[OverlayGraphEventsPlaintext] Skipping malformed line ${i + 1} in ${path.basename(file_path)}: ${line}`)
      continue
    }
    let date_part = line.slice(0, sep_idx).trim()
    let text_part = line.slice(sep_idx + 2).trim()
    if (!text_part)
      continue
    let parsed_date = parsePlaintextDateLabel(date_part)
    if (!parsed_date) {
      console.error(`[OverlayGraphEventsPlaintext] Skipping unparseable date "${date_part}" at line ${i + 1} in ${path.basename(file_path)}`)
      continue
    }
    let item: OverlayGraphEventItem = {
      c: category,
      t: text_part,
      y: parsed_date.year,
    }
    if (parsed_date.date_label)
      item.d = parsed_date.date_label
    items.push(item)
  }

  //Return statement
  return items
}
