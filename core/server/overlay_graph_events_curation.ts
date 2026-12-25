/**
 * Config-driven exact-date overrides, explicit manual curation (`move`, `remove`, `reword`),
 * and plain-text verification timeline export for the Overlay Graph Historical Events compiler.
 *
 * @module core/server/overlay_graph_events_curation
 */

import fs from 'fs'
import path from 'path'
import type {
  OverlayGraphEventCategory,
  OverlayGraphEventItem,
} from './overlay_graph_cache_types.ts'

export interface ExactDateOverrideRule {
  day?: number
  match: string
  maxYear: number
  minYear: number
  month?: number
  year: number
}

export interface ManualAddedEventSpec {
  approx?: boolean
  category: OverlayGraphEventCategory
  day?: number
  endDay?: number
  month?: number
  text: string
  year: number
}

export interface ManualEventCurationRule {
  action: 'move' | 'remove' | 'reword'
  category?: OverlayGraphEventCategory
  day?: number
  match: string
  maxYear?: number
  minYear?: number
  month?: number
  text?: string
  year?: number
}

let MONTH_CANONICAL_NAMES: string[] = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]


/**
 * Applies config-driven verified exact calendar date overrides from `common/overlay_graph/event_overrides.json5`,
 * superseding approximate or year-only labels while preserving British English structural date rules.
 *
 * @param {Array<{ date_label?: string; text: string; year: number }>} arg0_candidates
 * @param {ExactDateOverrideRule[]} arg1_overrides
 *
 * @returns {number}
 */
export function applyExactDateOverrides (
  arg0_candidates: Array<{ date_label?: string; text: string; year: number }>,
  arg1_overrides: ExactDateOverrideRule[]
): number {
  //Convert from parameters
  let candidates = arg0_candidates
  let overrides = arg1_overrides

  //Guard clauses
  if (!overrides || overrides.length === 0)
    return 0

  //Declare local instance variables
  let applied = 0

  //Function body
  for (let i = 0; i < candidates.length; i++) {
    let ev = candidates[i]
    let int_yr = Math.trunc(ev.year)
    let low = String(ev.text || '').toLowerCase()
    for (let x = 0; x < overrides.length; x++) {
      let rule = overrides[x]
      if (int_yr < rule.minYear || int_yr > rule.maxYear)
        continue
      if (!low.includes(rule.match.toLowerCase()))
        continue

      let target_yr = Math.round(rule.year)
      let abs_yr = Math.abs(target_yr)
      let era = target_yr < 0 ? 'BC' : 'AD'
      if (rule.month !== undefined && rule.month >= 1 && rule.month <= 12) {
        let m_idx = rule.month - 1
        let m_name = MONTH_CANONICAL_NAMES[m_idx]
        let day_val = (rule.day !== undefined && rule.day >= 1 && rule.day <= 31) ? Math.round(rule.day) : null
        let day_frac = day_val !== null ? (day_val - 1)/365.25 : 0
        ev.year = Math.round((target_yr + (m_idx/12) + day_frac)*1000)/1000
        ev.date_label = day_val !== null
          ? `${day_val} ${m_name} ${abs_yr}${era}`
          : `${m_name} ${abs_yr}${era}`
      } else {
        ev.year = target_yr
        ev.date_label = undefined
      }
      applied++
      break
    }
  }

  //Return statement
  return applied
}


/**
 * Applies explicit manual curation rules (`remove`, `move` to another column, or `reword`) from
 * `common/overlay_graph/event_overrides.json5` with zero heuristics.
 *
 * @param {OverlayGraphEventItem[]} arg0_events
 * @param {ManualEventCurationRule[]} arg1_rules
 *
 * @returns {{ events: OverlayGraphEventItem[]; moved: number; removed: number; reworded: number }}
 */
export function applyManualEventCuration (
  arg0_events: OverlayGraphEventItem[],
  arg1_rules: ManualEventCurationRule[]
): { events: OverlayGraphEventItem[]; moved: number; removed: number; reworded: number } {
  //Convert from parameters
  let events = arg0_events
  let rules = arg1_rules

  //Guard clauses
  if (!rules || rules.length === 0)
    return { events, moved: 0, removed: 0, reworded: 0 }

  //Declare local instance variables
  let moved = 0
  let out: OverlayGraphEventItem[] = []
  let removed = 0
  let reworded = 0

  //Function body
  for (let i = 0; i < events.length; i++) {
    let ev = events[i]
    let drop = false
    let int_yr = Math.trunc(ev.y)
    let low = ev.t.toLowerCase()

    for (let x = 0; x < rules.length; x++) {
      let rule = rules[x]
      if (rule.minYear !== undefined && int_yr < rule.minYear)
        continue
      if (rule.maxYear !== undefined && int_yr > rule.maxYear)
        continue
      if (!low.includes(rule.match.toLowerCase()))
        continue

      if (rule.action === 'remove') {
        drop = true
        removed++
        break
      }
      if (rule.action === 'move' && rule.category !== undefined) {
        if (ev.c !== rule.category) {
          ev.c = rule.category
          moved++
        }
      }
      if (rule.action === 'reword' && rule.text) {
        ev.t = rule.text
        if (rule.year !== undefined) {
          let target_yr = Math.round(rule.year)
          let abs_yr = Math.abs(target_yr)
          let era = target_yr < 0 ? 'BC' : 'AD'
          if (rule.month !== undefined && rule.month >= 1 && rule.month <= 12) {
            let m_idx = rule.month - 1
            let m_name = MONTH_CANONICAL_NAMES[m_idx]
            let day_val = (rule.day !== undefined && rule.day >= 1 && rule.day <= 31) ? Math.round(rule.day) : null
            let day_frac = day_val !== null ? (day_val - 1)/365.25 : 0
            ev.y = Math.round((target_yr + (m_idx/12) + day_frac)*1000)/1000
            ev.d = day_val !== null ? `${day_val} ${m_name} ${abs_yr}${era}` : `${m_name} ${abs_yr}${era}`
          } else {
            ev.y = target_yr
            delete ev.d
          }
        }
        reworded++
      }
      break
    }

    if (!drop)
      out.push(ev)
  }

  out.sort((arg0_a, arg1_b) => {
    if (arg0_a.y !== arg1_b.y)
      return arg0_a.y - arg1_b.y
    return arg0_a.t.localeCompare(arg1_b.t)
  })

  //Return statement
  return { events: out, moved, removed, reworded }
}


/**
 * Converts config-driven `manualAddedEvents` entries from `common/overlay_graph/event_overrides.json5`
 * into canonical `OverlayGraphEventItem` records following structural British English date rules.
 *
 * @param {ManualAddedEventSpec[]} arg0_specs
 *
 * @returns {OverlayGraphEventItem[]}
 */
export function buildManualAddedEventItems (
  arg0_specs: ManualAddedEventSpec[]
): OverlayGraphEventItem[] {
  //Convert from parameters
  let specs = arg0_specs

  //Guard clauses
  if (!specs || specs.length === 0)
    return []

  //Declare local instance variables
  let out: OverlayGraphEventItem[] = []

  //Function body
  for (let i = 0; i < specs.length; i++) {
    let sp = specs[i]
    let text = String(sp.text || '').trim()
    if (!text || !Number.isFinite(sp.year))
      continue

    let yr = Math.round(sp.year)
    if (yr === 0)
      yr = 1
    let abs_yr = Math.abs(yr)
    let era = yr < 0 ? 'BC' : 'AD'

    let rec: OverlayGraphEventItem = {
      c: sp.category,
      t: text,
      y: yr,
    }
    if (sp.month !== undefined && sp.month >= 1 && sp.month <= 12) {
      let m_idx = sp.month - 1
      let m_name = MONTH_CANONICAL_NAMES[m_idx]
      let day_val = (sp.day !== undefined && sp.day >= 1 && sp.day <= 31) ? Math.round(sp.day) : null
      let end_val = (
        day_val !== null &&
        sp.endDay !== undefined &&
        sp.endDay > day_val &&
        sp.endDay <= 31
      )
        ? Math.round(sp.endDay)
        : null
      let day_frac = day_val !== null ? (day_val - 1)/365.25 : 0
      rec.y = Math.round((yr + (m_idx/12) + day_frac)*1000)/1000
      if (day_val !== null) {
        rec.d = end_val !== null
          ? `${day_val}–${end_val} ${m_name} ${abs_yr}${era}`
          : `${day_val} ${m_name} ${abs_yr}${era}`
      } else {
        rec.d = `${m_name} ${abs_yr}${era}`
      }
    } else if (sp.approx) {
      rec.d = `~${abs_yr}${era}`
    }
    out.push(rec)
  }

  //Return statement
  return out
}


/**
 * Formats an `OverlayGraphEventItem` date using canonical structural rules (`~524AD`, `500BC`, `1787AD`, `14 July 1789AD`).
 *
 * @param {OverlayGraphEventItem} arg0_ev
 *
 * @returns {string}
 */
export function formatCanonicalEventDateLabel (arg0_ev: OverlayGraphEventItem): string {
  //Convert from parameters
  let ev = arg0_ev

  //Declare local instance variables
  let int_y = Math.trunc(ev.y)

  //Function body
  if (int_y === 0)
    int_y = 1
  if (ev.d) {
    let cleaned = ev.d
      .trim()
      .replace(/^(?:c\.|circa|ca\.?)\s*/i, '~')
      .replace(/^~\s+/, '~')
      .replace(/\s+(BC|AD)\b/gi, (_arg0_m, arg1_era) => arg1_era.toUpperCase())
    if (/(?:BC|AD)$/i.test(cleaned))
      return cleaned
    if (/\d$/.test(cleaned))
      return `${cleaned}${int_y < 0 ? 'BC' : 'AD'}`
    return cleaned
  }

  //Return statement
  return int_y < 0 ? `${Math.abs(int_y)}BC` : `${int_y}AD`
}


/**
 * Writes per-timeline plain-text verification files (`overlay_graph_events_politics.txt`,
 * `overlay_graph_events_society.txt`, `overlay_graph_events_science.txt`) alongside the gzipped cache.
 *
 * @param {OverlayGraphEventItem[]} arg0_events
 * @param {string} arg1_out_dir
 * @param {string} arg2_compiled_at
 *
 * @returns {string[]}
 */
export function writeOverlayEventsPlainTextFiles (
  arg0_events: OverlayGraphEventItem[],
  arg1_out_dir: string,
  arg2_compiled_at: string
): string[] {
  //Convert from parameters
  let compiled_at = arg2_compiled_at
  let events = arg0_events
  let out_dir = arg1_out_dir

  //Declare local instance variables
  let buckets: Array<{ cat: OverlayGraphEventCategory; filename: string; items: OverlayGraphEventItem[]; label: string }> = [
    { cat: 0, filename: 'overlay_graph_events_politics.txt', items: [], label: 'Politics' },
    { cat: 1, filename: 'overlay_graph_events_society.txt', items: [], label: 'Society' },
    { cat: 2, filename: 'overlay_graph_events_science.txt', items: [], label: 'Science' },
  ]
  let written_paths: string[] = []

  //Function body
  for (let i = 0; i < events.length; i++) {
    let ev = events[i]
    let bucket_idx = ev.c === 2 ? 2 : (ev.c === 1 ? 1 : 0)
    buckets[bucket_idx].items.push(ev)
  }

  for (let i = 0; i < buckets.length; i++) {
    let b = buckets[i]
    let lines: string[] = [
      `# Overlay Graph Historical Events - ${b.label} (${b.items.length} events)`,
      `# Compiled: ${compiled_at}`,
      '',
    ]
    for (let x = 0; x < b.items.length; x++) {
      let ev = b.items[x]
      lines.push(`${formatCanonicalEventDateLabel(ev)}: ${ev.t}`)
    }
    let out_fp = path.join(out_dir, b.filename)
    let tmp_fp = `${out_fp}.tmp`
    fs.writeFileSync(tmp_fp, `${lines.join('\n')}\n`, 'utf-8')
    fs.renameSync(tmp_fp, out_fp)
    written_paths.push(out_fp)
  }

  //Return statement
  return written_paths
}
