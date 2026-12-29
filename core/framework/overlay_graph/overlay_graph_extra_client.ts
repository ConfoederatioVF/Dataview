/**
 * Client-side lazy prebaked cache loaders and 60 FPS year evaluators for the extended
 * Overlay Graph charts:
 * - Top N Population Pyramids + World (proportional % cohorts)
 * - Top N Economies by Sectoral Breakdown (World pinned at top)
 * - Historical Events Feed (Wikipedia, colour-coded by category)
 *
 * @module core/framework/overlay_graph/overlay_graph_extra_client
 */

import {
  normaliseOverlayGraphRegionPreset,
  type OverlayGraphBorderMode,
  type OverlayGraphRegionPresetId,
} from '../geopng/types.ts'
import type {
  OverlayGraphEventCategory,
  OverlayGraphEventItem,
  OverlayGraphEventsCache,
  OverlayGraphPyramidsCache,
  OverlayGraphSectorsCache,
} from '../../server/overlay_graph_cache_types.ts'
import { shortenPolityName } from '../atlas/polity_short_names.ts'
import { getOverlayGraphExtraCacheVersion } from '../stadester/stadester_cache_version.ts'

/** 17 uniform 5-year age bands formed by merging infant cohorts `00` (0-1) and `01` (1-4) into `0–4`. */
export let PYRAMID_FIVE_YEAR_LABELS: string[] = [
  '0–4', '5–9', '10–14', '15–19', '20–24', '25–29', '30–34', '35–39', '40–44',
  '45–49', '50–54', '55–59', '60–64', '65–69', '70–74', '75–79', '80+',
]

export interface EvaluatedPyramidEntity {
  color: string
  entity_idx: number
  /** 17 proportional percentage values (`0..100`) for Female bands `0–4` .. `80+`. */
  female_pct: number[]
  full_name: string
  is_world: boolean
  /** 17 proportional percentage values (`0..100`) for Male bands `0–4` .. `80+`. */
  male_pct: number[]
  rank: number
  short_name: string
  total_pop: number
}

export interface EvaluatedPyramidsFrame {
  max_cohort_pct: number
  polities: EvaluatedPyramidEntity[]
  world: EvaluatedPyramidEntity | null
}

export interface EvaluatedSectorBarItem {
  /** `[agriculture, informal_labour, manufacturing, services]` percentages summing to `100`. */
  agriculture: number
  color: string
  entity_idx: number
  full_name: string
  gdp: number
  informal_labour: number
  is_world: boolean
  manufacturing: number
  rank: number
  services: number
  short_name: string
}

export interface EvaluatedSectorsFrame {
  polities: EvaluatedSectorBarItem[]
  world: EvaluatedSectorBarItem | null
}

export interface EvaluatedEventEntry {
  category: OverlayGraphEventCategory
  date_label: string
  is_recent: boolean
  text: string
  year: number
}

let events_cache = new Map<string, OverlayGraphEventsCache>()
let events_in_flight = new Map<string, Promise<OverlayGraphEventsCache>>()
let pyramids_cache = new Map<string, OverlayGraphPyramidsCache>()
let pyramids_in_flight = new Map<string, Promise<OverlayGraphPyramidsCache>>()
let sectors_cache = new Map<string, OverlayGraphSectorsCache>()
let sectors_in_flight = new Map<string, Promise<OverlayGraphSectorsCache>>()


/**
 * Clears all RAM-cached extended Overlay Graph datasets (pyramids, sectors, events).
 *
 * @returns {void}
 */
export function clearOverlayGraphExtraCaches (): void {
  //Function body
  events_cache.clear()
  events_in_flight.clear()
  pyramids_cache.clear()
  pyramids_in_flight.clear()
  sectors_cache.clear()
  sectors_in_flight.clear()
}


export interface EvaluatedEventsByCategory {
  politics: EvaluatedEventEntry[]
  science: EvaluatedEventEntry[]
  society: EvaluatedEventEntry[]
}


/**
 * Normalises a historical event date label so approximate dates use `~` without space (`~524AD`),
 * BC/AD suffixes have zero preceding space, and positive years always display `AD`
 * (e.g. `~524AD`, `500BC`, `1787AD`, `24 August 1787AD`).
 *
 * @param {OverlayGraphEventItem} arg0_ev
 *
 * @returns {string}
 */
function formatEventDateLabel (arg0_ev: OverlayGraphEventItem): string {
  let int_y = Math.trunc(arg0_ev.y)
  if (int_y === 0)
    int_y = 1
  if (arg0_ev.d) {
    let cleaned = arg0_ev.d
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
  return int_y < 0 ? `${Math.abs(int_y)}BC` : `${int_y}AD`
}


/**
 * Evaluates recent historical events up to `arg1_current_year` in chronological order (newest last).
 *
 * @param {OverlayGraphEventsCache | null} arg0_cache
 * @param {number} arg1_current_year
 * @param {number} [arg2_max_items=32]
 *
 * @returns {EvaluatedEventEntry[]}
 */
export function evaluateOverlayEventsAtYear (
  arg0_cache: OverlayGraphEventsCache | null,
  arg1_current_year: number,
  arg2_max_items: number = 32
): EvaluatedEventEntry[] {
  //Convert from parameters
  let cache = arg0_cache
  let current_year = Number.isFinite(arg1_current_year) ? arg1_current_year : 1950
  let max_items = Math.max(4, Math.min(80, Math.round(arg2_max_items)))

  //Guard clauses
  if (!cache || !Array.isArray(cache.events) || cache.events.length === 0)
    return []

  //Declare local instance variables
  let cutoff_year = current_year
  let events = cache.events
  let hi = events.length
  let lo = 0

  //Function body
  //Binary search upper bound: first index with event.y > cutoff_year
  for (let iter = 0; iter < 32 && lo < hi; iter++) {
    let mid = (lo + hi) >> 1
    if (events[mid].y <= cutoff_year)
      lo = mid + 1
    else
      hi = mid
  }

  let end_idx = lo
  if (end_idx <= 0)
    return []

  let start_idx = Math.max(0, end_idx - max_items)
  let recent_span = current_year >= 1800 ? 3 : (current_year >= 1400 ? 15 : 80)
  let out: EvaluatedEventEntry[] = []

  for (let i = start_idx; i < end_idx; i++) {
    let ev: OverlayGraphEventItem = events[i]
    let date_label = formatEventDateLabel(ev)
    out.push({
      category: ev.c,
      date_label,
      is_recent: (cutoff_year - ev.y) <= recent_span,
      text: ev.t,
      year: ev.y,
    })
  }

  //Return statement
  return out
}


/**
 * Evaluates the latest historical events up to fractional `arg1_current_year` independently for
 * each of the 3 Event Box table columns (`Politics`, `Society`, `Science`), guaranteeing every column
 * remains richly populated even during years dominated by political events.
 *
 * @param {OverlayGraphEventsCache | null} arg0_cache
 * @param {number} arg1_current_year
 * @param {number} [arg2_max_per_category=18]
 *
 * @returns {EvaluatedEventsByCategory}
 */
export function evaluateOverlayEventsByCategoryAtYear (
  arg0_cache: OverlayGraphEventsCache | null,
  arg1_current_year: number,
  arg2_max_per_category: number = 18
): EvaluatedEventsByCategory {
  //Convert from parameters
  let cache = arg0_cache
  let current_year = Number.isFinite(arg1_current_year) ? arg1_current_year : 1950
  let max_per_cat = Math.max(4, Math.min(40, Math.round(arg2_max_per_category)))

  //Guard clauses
  if (!cache || !Array.isArray(cache.events) || cache.events.length === 0)
    return { politics: [], science: [], society: [] }

  //Declare local instance variables
  let cutoff_year = current_year
  let events = cache.events
  let hi = events.length
  let lo = 0
  let politics: EvaluatedEventEntry[] = []
  let science: EvaluatedEventEntry[] = []
  let society: EvaluatedEventEntry[] = []

  //Function body
  for (let iter = 0; iter < 32 && lo < hi; iter++) {
    let mid = (lo + hi) >> 1
    if (events[mid].y <= cutoff_year)
      lo = mid + 1
    else
      hi = mid
  }

  let end_idx = lo
  if (end_idx <= 0)
    return { politics, science, society }

  let recent_span = current_year >= 1800 ? 3 : (current_year >= 1400 ? 15 : 80)

  for (let i = end_idx - 1; i >= 0; i--) {
    if (politics.length >= max_per_cat && society.length >= max_per_cat && science.length >= max_per_cat)
      break
    let ev: OverlayGraphEventItem = events[i]
    let target = ev.c === 2 ? science : (ev.c === 1 ? society : politics)
    if (target.length >= max_per_cat)
      continue
    let date_label = formatEventDateLabel(ev)
    target.push({
      category: ev.c,
      date_label,
      is_recent: (cutoff_year - ev.y) <= recent_span,
      text: ev.t,
      year: ev.y,
    })
  }

  politics.reverse()
  society.reverse()
  science.reverse()

  //Return statement
  return { politics, science, society }
}


/**
 * Evaluates World + Top N polities proportional (%) population pyramids at fractional year `arg1_current_year`.
 * Combines infant cohorts `00` (0-1) and `01` (1-4) into a uniform 5-year `0–4` band.
 *
 * @param {OverlayGraphPyramidsCache | null} arg0_cache
 * @param {number} arg1_current_year
 * @param {number} [arg2_limit=10]
 * @param {string} [arg3_world_label='World']
 *
 * @returns {EvaluatedPyramidsFrame}
 */
export function evaluateOverlayPyramidsAtYear (
  arg0_cache: OverlayGraphPyramidsCache | null,
  arg1_current_year: number,
  arg2_limit: number = 10,
  arg3_world_label: string = 'World'
): EvaluatedPyramidsFrame {
  //Convert from parameters
  let cache = arg0_cache
  let current_year = Number.isFinite(arg1_current_year) ? arg1_current_year : 1950
  let limit = Math.max(1, Math.min(15, Math.round(arg2_limit)))
  let world_label = arg3_world_label || 'World'

  //Guard clauses
  if (!cache || !Array.isArray(cache.years) || cache.years.length === 0)
    return { max_cohort_pct: 10, polities: [], world: null }

  //Declare local instance variables
  let bracket = bracketSortedYears(cache.years, current_year)
  let entities = cache.entities
  let f0 = cache.frames[bracket.i0]
  let f1 = cache.frames[bracket.i1]
  let inv_t = 1 - bracket.t
  let strings = cache.strings || []
  let t = bracket.t

  //Function body
  let resolveName = (arg0_frame: typeof f0, arg1_row: number, arg2_eidx: number): string => {
    if (arg0_frame.n) {
      let s_idx = arg0_frame.n[String(arg1_row)]
      if (s_idx !== undefined && strings[s_idx])
        return strings[s_idx]
    }
    return entities[arg2_eidx]?.n || ''
  }

  let resolveColor = (arg0_frame: typeof f0, arg1_row: number, arg2_eidx: number): string => {
    if (arg0_frame.c) {
      let s_idx = arg0_frame.c[String(arg1_row)]
      if (s_idx !== undefined && strings[s_idx])
        return strings[s_idx]
    }
    return entities[arg2_eidx]?.c || '#c82828'
  }

  //1. World pyramid (always crisp white `#ffffff`)
  let world_36 = new Float64Array(36)
  for (let k = 0; k < 36; k++)
    world_36[k] = (f0.w[k] || 0)*inv_t + (f1.w[k] || 0)*t
  let world_pop = (f0.wp || 0)*inv_t + (f1.wp || 0)*t
  let world_bands = convert36BpsTo17Bands(world_36)
  let world: EvaluatedPyramidEntity | null = world_pop > 0
    ? {
        color: '#ffffff',
        entity_idx: -1,
        female_pct: world_bands.female_pct,
        full_name: world_label,
        is_world: true,
        male_pct: world_bands.male_pct,
        rank: 0,
        short_name: world_label,
        total_pop: world_pop,
      }
    : null

  //2. Top N polities with smooth interpolation across bracketing demographic keyframes
  let map1 = new Map<number, number>()
  for (let j = 0; j < f1.e.length; j++)
    map1.set(f1.e[j], j)

  let blended: Array<{
    color: string
    entity_idx: number
    full_name: string
    pop: number
    shares36: Float64Array
  }> = []
  let seen = new Set<number>()

  for (let j = 0; j < f0.e.length; j++) {
    let eidx = f0.e[j]
    let row1 = map1.get(eidx)
    let off0 = j*36
    if (row1 !== undefined) {
      seen.add(eidx)
      let off1 = row1*36
      let arr = new Float64Array(36)
      for (let k = 0; k < 36; k++)
        arr[k] = (f0.s[off0 + k] || 0)*inv_t + (f1.s[off1 + k] || 0)*t
      blended.push({
        color: t < 0.5 ? resolveColor(f0, j, eidx) : resolveColor(f1, row1, eidx),
        entity_idx: eidx,
        full_name: t < 0.5 ? resolveName(f0, j, eidx) : resolveName(f1, row1, eidx),
        pop: (f0.p[j] || 0)*inv_t + (f1.p[row1] || 0)*t,
        shares36: arr,
      })
    } else if (t < 0.5 || bracket.i0 === bracket.i1) {
      let arr = new Float64Array(36)
      for (let k = 0; k < 36; k++)
        arr[k] = f0.s[off0 + k] || 0
      blended.push({
        color: resolveColor(f0, j, eidx),
        entity_idx: eidx,
        full_name: resolveName(f0, j, eidx),
        pop: f0.p[j] || 0,
        shares36: arr,
      })
    }
  }

  if (t >= 0.5 && bracket.i0 !== bracket.i1) {
    for (let j = 0; j < f1.e.length; j++) {
      let eidx = f1.e[j]
      if (seen.has(eidx))
        continue
      let off1 = j*36
      let arr = new Float64Array(36)
      for (let k = 0; k < 36; k++)
        arr[k] = f1.s[off1 + k] || 0
      blended.push({
        color: resolveColor(f1, j, eidx),
        entity_idx: eidx,
        full_name: resolveName(f1, j, eidx),
        pop: f1.p[j] || 0,
        shares36: arr,
      })
    }
  }

  blended.sort((arg0_a, arg1_b) => arg1_b.pop - arg0_a.pop)
  let top = blended.slice(0, limit)
  let polities: EvaluatedPyramidEntity[] = []
  let max_pct = 0

  if (world) {
    for (let b = 0; b < 17; b++) {
      if (world.female_pct[b] > max_pct) max_pct = world.female_pct[b]
      if (world.male_pct[b] > max_pct) max_pct = world.male_pct[b]
    }
  }

  for (let i = 0; i < top.length; i++) {
    let it = top[i]
    let bands = convert36BpsTo17Bands(it.shares36)
    for (let b = 0; b < 17; b++) {
      if (bands.female_pct[b] > max_pct) max_pct = bands.female_pct[b]
      if (bands.male_pct[b] > max_pct) max_pct = bands.male_pct[b]
    }
    polities.push({
      color: it.color,
      entity_idx: it.entity_idx,
      female_pct: bands.female_pct,
      full_name: it.full_name,
      is_world: false,
      male_pct: bands.male_pct,
      rank: i + 1,
      short_name: shortenPolityName(it.full_name),
      total_pop: it.pop,
    })
  }

  //Return statement
  return {
    max_cohort_pct: Math.max(5, Math.min(25, max_pct)),
    polities,
    world,
  }
}


/**
 * Evaluates World (pinned at top) + Top N economies sectoral breakdown at fractional year `arg1_current_year`.
 *
 * @param {OverlayGraphSectorsCache | null} arg0_cache
 * @param {number} arg1_current_year
 * @param {number} [arg2_limit=10]
 * @param {string} [arg3_world_label='World']
 *
 * @returns {EvaluatedSectorsFrame}
 */
export function evaluateOverlaySectorsAtYear (
  arg0_cache: OverlayGraphSectorsCache | null,
  arg1_current_year: number,
  arg2_limit: number = 10,
  arg3_world_label: string = 'World'
): EvaluatedSectorsFrame {
  //Convert from parameters
  let cache = arg0_cache
  let current_year = Number.isFinite(arg1_current_year) ? arg1_current_year : 1950
  let limit = Math.max(1, Math.min(15, Math.round(arg2_limit)))
  let world_label = arg3_world_label || 'World'

  //Guard clauses
  if (!cache || !Array.isArray(cache.years) || cache.years.length === 0)
    return { polities: [], world: null }

  //Declare local instance variables
  let bracket = bracketSortedYears(cache.years, current_year)
  let entities = cache.entities
  let f0 = cache.frames[bracket.i0]
  let f1 = cache.frames[bracket.i1]
  let inv_t = 1 - bracket.t
  let strings = cache.strings || []
  let t = bracket.t

  //Function body
  let resolveName = (arg0_frame: typeof f0, arg1_row: number, arg2_eidx: number): string => {
    if (arg0_frame.n) {
      let s_idx = arg0_frame.n[String(arg1_row)]
      if (s_idx !== undefined && strings[s_idx])
        return strings[s_idx]
    }
    return entities[arg2_eidx]?.n || ''
  }

  let resolveColor = (arg0_frame: typeof f0, arg1_row: number, arg2_eidx: number): string => {
    if (arg0_frame.c) {
      let s_idx = arg0_frame.c[String(arg1_row)]
      if (s_idx !== undefined && strings[s_idx])
        return strings[s_idx]
    }
    return entities[arg2_eidx]?.c || '#c82828'
  }

  //1. World row
  let w_raw = [
    (f0.w[0] || 0)*inv_t + (f1.w[0] || 0)*t,
    (f0.w[1] || 0)*inv_t + (f1.w[1] || 0)*t,
    (f0.w[2] || 0)*inv_t + (f1.w[2] || 0)*t,
    (f0.w[3] || 0)*inv_t + (f1.w[3] || 0)*t,
  ]
  let w_sum = w_raw[0] + w_raw[1] + w_raw[2] + w_raw[3]
  let world: EvaluatedSectorBarItem | null = w_sum > 0
    ? {
        agriculture: (w_raw[0]/w_sum)*100,
        color: '#ffffff',
        entity_idx: -1,
        full_name: world_label,
        gdp: 0,
        informal_labour: (w_raw[1]/w_sum)*100,
        is_world: true,
        manufacturing: (w_raw[2]/w_sum)*100,
        rank: 0,
        services: (w_raw[3]/w_sum)*100,
        short_name: world_label,
      }
    : null

  //2. Top N economies ranked by GDP (PPP)
  let map1 = new Map<number, number>()
  for (let j = 0; j < f1.e.length; j++)
    map1.set(f1.e[j], j)

  let blended: Array<{
    ag: number
    color: string
    entity_idx: number
    full_name: string
    gdp: number
    inf: number
    mfg: number
    srv: number
  }> = []
  let seen = new Set<number>()

  for (let j = 0; j < f0.e.length; j++) {
    let eidx = f0.e[j]
    let row1 = map1.get(eidx)
    let o0 = j*4
    if (row1 !== undefined) {
      seen.add(eidx)
      let o1 = row1*4
      blended.push({
        ag: (f0.s[o0] || 0)*inv_t + (f1.s[o1] || 0)*t,
        color: t < 0.5 ? resolveColor(f0, j, eidx) : resolveColor(f1, row1, eidx),
        entity_idx: eidx,
        full_name: t < 0.5 ? resolveName(f0, j, eidx) : resolveName(f1, row1, eidx),
        gdp: (f0.g[j] || 0)*inv_t + (f1.g[row1] || 0)*t,
        inf: (f0.s[o0 + 1] || 0)*inv_t + (f1.s[o1 + 1] || 0)*t,
        mfg: (f0.s[o0 + 2] || 0)*inv_t + (f1.s[o1 + 2] || 0)*t,
        srv: (f0.s[o0 + 3] || 0)*inv_t + (f1.s[o1 + 3] || 0)*t,
      })
    } else if (t < 0.5 || bracket.i0 === bracket.i1) {
      blended.push({
        ag: f0.s[o0] || 0,
        color: resolveColor(f0, j, eidx),
        entity_idx: eidx,
        full_name: resolveName(f0, j, eidx),
        gdp: f0.g[j] || 0,
        inf: f0.s[o0 + 1] || 0,
        mfg: f0.s[o0 + 2] || 0,
        srv: f0.s[o0 + 3] || 0,
      })
    }
  }

  if (t >= 0.5 && bracket.i0 !== bracket.i1) {
    for (let j = 0; j < f1.e.length; j++) {
      let eidx = f1.e[j]
      if (seen.has(eidx))
        continue
      let o1 = j*4
      blended.push({
        ag: f1.s[o1] || 0,
        color: resolveColor(f1, j, eidx),
        entity_idx: eidx,
        full_name: resolveName(f1, j, eidx),
        gdp: f1.g[j] || 0,
        inf: f1.s[o1 + 1] || 0,
        mfg: f1.s[o1 + 2] || 0,
        srv: f1.s[o1 + 3] || 0,
      })
    }
  }

  blended.sort((arg0_a, arg1_b) => arg1_b.gdp - arg0_a.gdp)
  let top = blended.slice(0, limit)
  let polities: EvaluatedSectorBarItem[] = []

  for (let i = 0; i < top.length; i++) {
    let it = top[i]
    let sum = it.ag + it.inf + it.mfg + it.srv
    if (sum <= 0)
      continue
    polities.push({
      agriculture: (it.ag/sum)*100,
      color: it.color,
      entity_idx: it.entity_idx,
      full_name: it.full_name,
      gdp: it.gdp,
      informal_labour: (it.inf/sum)*100,
      is_world: false,
      manufacturing: (it.mfg/sum)*100,
      rank: i + 1,
      services: (it.srv/sum)*100,
      short_name: shortenPolityName(it.full_name),
    })
  }

  //Return statement
  return { polities, world }
}


/**
 * Fetches and caches the prebaked Historical Events dataset for a regional preset.
 *
 * @param {OverlayGraphRegionPresetId} [arg0_region_preset='world']
 *
 * @returns {Promise<OverlayGraphEventsCache>}
 */
export function fetchOverlayGraphEvents (
  arg0_region_preset: OverlayGraphRegionPresetId = 'world'
): Promise<OverlayGraphEventsCache> {
  //Convert from parameters
  let region_preset = normaliseOverlayGraphRegionPreset(arg0_region_preset)

  //Declare local instance variables
  let cached = events_cache.get(region_preset)

  //Guard clauses
  if (cached)
    return Promise.resolve(cached)
  let existing = events_in_flight.get(region_preset)
  if (existing)
    return existing

  //Function body
  let ver = getOverlayGraphExtraCacheVersion('events', 'defacto', region_preset)
  let qs: string[] = []
  if (region_preset !== 'world')
    qs.push(`region=${encodeURIComponent(region_preset)}`)
  if (ver)
    qs.push(`v=${encodeURIComponent(ver)}`)
  let url = qs.length > 0 ? `/api/overlay-graph/events?${qs.join('&')}` : '/api/overlay-graph/events'
  let promise = fetch(url, { cache: 'no-cache' })
    .then((arg0_res) => {
      if (!arg0_res.ok)
        throw new Error(`HTTP ${arg0_res.status}`)
      return arg0_res.json() as Promise<OverlayGraphEventsCache>
    })
    .then((arg0_data) => {
      let tagged: OverlayGraphEventsCache = {
        ...arg0_data,
        region_preset: arg0_data.region_preset || region_preset,
      }
      events_cache.set(region_preset, tagged)
      return tagged
    })
    .finally(() => {
      events_in_flight.delete(region_preset)
    })

  events_in_flight.set(region_preset, promise)

  //Return statement
  return promise
}


/**
 * Fetches and caches the prebaked Population Pyramids dataset for a border mode and regional preset.
 *
 * @param {OverlayGraphBorderMode} arg0_border_mode
 * @param {OverlayGraphRegionPresetId} [arg1_region_preset='world']
 *
 * @returns {Promise<OverlayGraphPyramidsCache>}
 */
export function fetchOverlayGraphPyramids (
  arg0_border_mode: OverlayGraphBorderMode,
  arg1_region_preset: OverlayGraphRegionPresetId = 'world'
): Promise<OverlayGraphPyramidsCache> {
  //Convert from parameters
  let border_mode: OverlayGraphBorderMode = arg0_border_mode === 'dejure' ? 'dejure' : 'defacto'
  let region_preset = normaliseOverlayGraphRegionPreset(arg1_region_preset)

  //Declare local instance variables
  let key = `${region_preset}|${border_mode}`
  let cached = pyramids_cache.get(key)

  //Guard clauses
  if (cached)
    return Promise.resolve(cached)
  let existing = pyramids_in_flight.get(key)
  if (existing)
    return existing

  //Function body
  let region_suffix = region_preset !== 'world' ? `&region=${encodeURIComponent(region_preset)}` : ''
  let ver = getOverlayGraphExtraCacheVersion('pyramids', border_mode, region_preset)
  let ver_suffix = ver ? `&v=${encodeURIComponent(ver)}` : ''
  let promise = fetch(`/api/overlay-graph/pyramids?borders=${encodeURIComponent(border_mode)}${region_suffix}${ver_suffix}`, { cache: 'no-cache' })
    .then((arg0_res) => {
      if (!arg0_res.ok)
        throw new Error(`HTTP ${arg0_res.status}`)
      return arg0_res.json() as Promise<OverlayGraphPyramidsCache>
    })
    .then((arg0_data) => {
      let tagged: OverlayGraphPyramidsCache = {
        ...arg0_data,
        region_preset: arg0_data.region_preset || region_preset,
      }
      pyramids_cache.set(key, tagged)
      return tagged
    })
    .finally(() => {
      pyramids_in_flight.delete(key)
    })

  pyramids_in_flight.set(key, promise)

  //Return statement
  return promise
}


/**
 * Fetches and caches the prebaked Sectoral Breakdown dataset for a border mode and regional preset.
 *
 * @param {OverlayGraphBorderMode} arg0_border_mode
 * @param {OverlayGraphRegionPresetId} [arg1_region_preset='world']
 *
 * @returns {Promise<OverlayGraphSectorsCache>}
 */
export function fetchOverlayGraphSectors (
  arg0_border_mode: OverlayGraphBorderMode,
  arg1_region_preset: OverlayGraphRegionPresetId = 'world'
): Promise<OverlayGraphSectorsCache> {
  //Convert from parameters
  let border_mode: OverlayGraphBorderMode = arg0_border_mode === 'dejure' ? 'dejure' : 'defacto'
  let region_preset = normaliseOverlayGraphRegionPreset(arg1_region_preset)

  //Declare local instance variables
  let key = `${region_preset}|${border_mode}`
  let cached = sectors_cache.get(key)

  //Guard clauses
  if (cached)
    return Promise.resolve(cached)
  let existing = sectors_in_flight.get(key)
  if (existing)
    return existing

  //Function body
  let region_suffix = region_preset !== 'world' ? `&region=${encodeURIComponent(region_preset)}` : ''
  let ver = getOverlayGraphExtraCacheVersion('sectors', border_mode, region_preset)
  let ver_suffix = ver ? `&v=${encodeURIComponent(ver)}` : ''
  let promise = fetch(`/api/overlay-graph/sectors?borders=${encodeURIComponent(border_mode)}${region_suffix}${ver_suffix}`, { cache: 'no-cache' })
    .then((arg0_res) => {
      if (!arg0_res.ok)
        throw new Error(`HTTP ${arg0_res.status}`)
      return arg0_res.json() as Promise<OverlayGraphSectorsCache>
    })
    .then((arg0_data) => {
      let tagged: OverlayGraphSectorsCache = {
        ...arg0_data,
        region_preset: arg0_data.region_preset || region_preset,
      }
      sectors_cache.set(key, tagged)
      return tagged
    })
    .finally(() => {
      sectors_in_flight.delete(key)
    })

  sectors_in_flight.set(key, promise)

  //Return statement
  return promise
}


/**
 * Synchronously returns the RAM-cached Historical Events dataset for a regional preset, if loaded.
 *
 * @param {OverlayGraphRegionPresetId} [arg0_region_preset='world']
 *
 * @returns {OverlayGraphEventsCache | null}
 */
export function getCachedOverlayGraphEvents (
  arg0_region_preset: OverlayGraphRegionPresetId = 'world'
): OverlayGraphEventsCache | null {
  //Convert from parameters
  let region_preset = normaliseOverlayGraphRegionPreset(arg0_region_preset)

  //Return statement
  return events_cache.get(region_preset) || null
}


/**
 * Synchronously returns the RAM-cached Population Pyramids dataset for a border mode and regional preset, if loaded.
 *
 * @param {OverlayGraphBorderMode} arg0_border_mode
 * @param {OverlayGraphRegionPresetId} [arg1_region_preset='world']
 *
 * @returns {OverlayGraphPyramidsCache | null}
 */
export function getCachedOverlayGraphPyramids (
  arg0_border_mode: OverlayGraphBorderMode,
  arg1_region_preset: OverlayGraphRegionPresetId = 'world'
): OverlayGraphPyramidsCache | null {
  //Convert from parameters
  let border_mode: OverlayGraphBorderMode = arg0_border_mode === 'dejure' ? 'dejure' : 'defacto'
  let region_preset = normaliseOverlayGraphRegionPreset(arg1_region_preset)

  //Return statement
  return pyramids_cache.get(`${region_preset}|${border_mode}`) || null
}


/**
 * Synchronously returns the RAM-cached Sectoral Breakdown dataset for a border mode and regional preset, if loaded.
 *
 * @param {OverlayGraphBorderMode} arg0_border_mode
 * @param {OverlayGraphRegionPresetId} [arg1_region_preset='world']
 *
 * @returns {OverlayGraphSectorsCache | null}
 */
export function getCachedOverlayGraphSectors (
  arg0_border_mode: OverlayGraphBorderMode,
  arg1_region_preset: OverlayGraphRegionPresetId = 'world'
): OverlayGraphSectorsCache | null {
  //Convert from parameters
  let border_mode: OverlayGraphBorderMode = arg0_border_mode === 'dejure' ? 'dejure' : 'defacto'
  let region_preset = normaliseOverlayGraphRegionPreset(arg1_region_preset)

  //Return statement
  return sectors_cache.get(`${region_preset}|${border_mode}`) || null
}


/**
 * Binary-searches a sorted ascending year array for bracketing indices `(i0, i1)` and linear blend ratio `t`.
 *
 * @param {number[]} arg0_years
 * @param {number} arg1_target
 *
 * @returns {{ i0: number; i1: number; t: number }}
 */
function bracketSortedYears (
  arg0_years: number[],
  arg1_target: number
): { i0: number; i1: number; t: number } {
  //Convert from parameters
  let target = arg1_target
  let years = arg0_years

  //Declare local instance variables
  let n = years.length

  //Guard clauses
  if (n <= 1 || target <= years[0])
    return { i0: 0, i1: 0, t: 0 }
  if (target >= years[n - 1])
    return { i0: n - 1, i1: n - 1, t: 0 }

  //Function body
  let lo = 0
  let hi = n - 1
  for (let iter = 0; iter < 32 && lo + 1 < hi; iter++) {
    let mid = (lo + hi) >> 1
    if (years[mid] <= target)
      lo = mid
    else
      hi = mid
  }
  let span = years[hi] - years[lo]
  let t = span > 0 ? (target - years[lo])/span : 0

  //Return statement
  return { i0: lo, i1: hi, t }
}


/**
 * Converts 36 cohort basis points (`0..17` female, `18..35` male) into 17 uniform 5-year percentage bands
 * by combining `00` (0-1) and `01` (1-4) into `0–4`.
 *
 * @param {ArrayLike<number>} arg0_bps36
 *
 * @returns {{ female_pct: number[]; male_pct: number[] }}
 */
function convert36BpsTo17Bands (
  arg0_bps36: ArrayLike<number>
): { female_pct: number[]; male_pct: number[] } {
  //Convert from parameters
  let bps = arg0_bps36

  //Declare local instance variables
  let female_pct = new Array<number>(17).fill(0)
  let male_pct = new Array<number>(17).fill(0)

  //Function body
  //Merge infant (00) + toddler (01) into uniform 0-4 five-year band
  female_pct[0] = ((Number(bps[0]) || 0) + (Number(bps[1]) || 0))/100
  male_pct[0] = ((Number(bps[18]) || 0) + (Number(bps[19]) || 0))/100

  for (let i = 2; i < 18; i++) {
    female_pct[i - 1] = (Number(bps[i]) || 0)/100
    male_pct[i - 1] = (Number(bps[18 + i]) || 0)/100
  }

  //Return statement
  return { female_pct, male_pct }
}
