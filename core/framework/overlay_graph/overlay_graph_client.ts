/**
 * Client-side prebaked cache loader, trajectory indexer, smooth sub-year interpolator,
 * and European-formatted metric helpers for the Overlay Graph cinematic playback panel.
 *
 * @module core/framework/overlay_graph/overlay_graph_client
 */

import {
  normaliseOverlayGraphRegionPreset,
  type OverlayGraphBorderMode,
  type OverlayGraphConfig,
  type OverlayGraphRegionPresetId,
  type OverlayGraphTimeWindow,
} from '../geopng/types.ts'
import type {
  OverlayGraphCityCache,
  OverlayGraphCombinedPayload,
  OverlayGraphPolityCache,
  OverlayGraphWorldTotalsCache,
} from '../../server/overlay_graph_cache_types.ts'
import { getOverlayGraphCacheVersion } from '../stadester/stadester_cache_version.ts'
import { resolveRegionColorRgb } from '../stadester/stadester_colours.ts'
import {
  buildIndexedContinentSeries,
  extractContinentLinePoints,
  isContinentFallbackAllowed,
  sampleContinentsAtYear,
  type IndexedContinentSeries,
} from './overlay_graph_continents.ts'
import {
  buildEvictedLineSeries,
  buildEvictedTopIndex,
  type EvictedTopIndex,
  type LivePolityMetricEntry,
} from './overlay_graph_evicted.ts'
import { shortenPolityName } from '../atlas/polity_short_names.ts'
import { clearOverlayGraphExtraCaches } from './overlay_graph_extra_client.ts'

export { shortenPolityName }

export interface IndexedPolitySeries {
  area: Float64Array
  color_overrides: Map<number, string> | null
  default_color: string
  default_name: string
  entity_idx: number
  frame_indices: Int32Array
  gdp: Float64Array
  gini: Float32Array
  id: string
  name_overrides: Map<number, string> | null
  pop: Float64Array
}

export interface IndexedOverlayGraphStore {
  border_mode: OverlayGraphBorderMode
  cities: OverlayGraphCityCache
  continent_series: IndexedContinentSeries[]
  continent_years: number[]
  evicted_index: EvictedTopIndex
  first_gdp_polity_year: number | null
  first_pop_polity_year: number | null
  max_world_gdp: number
  max_world_pop: number
  polities: OverlayGraphPolityCache
  region_preset: OverlayGraphRegionPresetId
  series_by_entity: IndexedPolitySeries[]
  stadester_dataset: string
  world_totals?: OverlayGraphWorldTotalsCache
}

export interface OverlayLinePoint {
  v: number
  y: number
}

export interface OverlayLineSeries {
  color: string
  current_value: number
  entity_idx: number
  evicted?: boolean
  full_name: string
  points: OverlayLinePoint[]
  rank: number
  short_name: string
}

export interface OverlayGiniBarItem {
  color: string
  entity_idx: number
  full_name: string
  gdp: number
  gdp_rank: number
  gini: number
  pop: number
  short_name: string
}

export interface OverlayCityBarItem {
  color: string
  key: string
  name: string
  population: number
  rank: number
  region: string
}

export interface EvaluatedOverlayGraphFrame {
  area_series: OverlayLineSeries[]
  area_window_start: number
  cities_se: OverlayCityBarItem[]
  current_year: number
  evicted_area_series: OverlayLineSeries[]
  evicted_gdp_nw: OverlayLineSeries[]
  evicted_pop_ne: OverlayLineSeries[]
  first_gdp_polity_year: number | null
  first_pop_polity_year: number | null
  gdp_is_continent: boolean
  gdp_nw: OverlayLineSeries[]
  gdp_window_start: number
  gini_is_continent: boolean
  gini_sw: OverlayGiniBarItem[]
  max_world_gdp: number
  max_world_pop: number
  pop_is_continent: boolean
  pop_ne: OverlayLineSeries[]
  pop_window_start: number
  window_end: number
  window_start: number
  world_gdp: number
  world_pop: number
}

interface ActivePolitySnapshot {
  area: number
  color: string
  entity_idx: number
  gdp: number
  gini: number
  name: string
  pop: number
}

let in_flight_fetches = new Map<string, Promise<IndexedOverlayGraphStore>>()
let loaded_stores = new Map<string, IndexedOverlayGraphStore>()


/**
 * Builds an indexed client playback store from a raw server prebaked payload in `< 5 ms`.
 *
 * @param {OverlayGraphCombinedPayload} arg0_payload
 *
 * @returns {IndexedOverlayGraphStore}
 */
export function buildIndexedOverlayGraphStore (
  arg0_payload: OverlayGraphCombinedPayload
): IndexedOverlayGraphStore {
  //Convert from parameters
  let payload = arg0_payload

  //Declare local instance variables
  let entities = payload.polities.entities
  let entity_count = entities.length
  let frames = payload.polities.frames
  let counts = new Int32Array(entity_count)
  let strings = payload.polities.strings || []

  //Function body
  //Pass 1: count occurrences per entity to allocate exact contiguous typed arrays
  for (let f = 0; f < frames.length; f++) {
    let fe = frames[f].e
    for (let j = 0; j < fe.length; j++)
      counts[fe[j]]++
  }

  let cursors = new Int32Array(entity_count)
  let series_by_entity: IndexedPolitySeries[] = new Array(entity_count)
  for (let i = 0; i < entity_count; i++) {
    let ent = entities[i]
    let len = counts[i]
    series_by_entity[i] = {
      area: new Float64Array(len),
      color_overrides: null,
      default_color: ent.c || '#c82828',
      default_name: ent.n || ent.id,
      entity_idx: i,
      frame_indices: new Int32Array(len),
      gdp: new Float64Array(len),
      gini: new Float32Array(len),
      id: ent.id,
      name_overrides: null,
      pop: new Float64Array(len),
    }
  }

  //Pass 2: populate per-entity trajectories in chronological order
  let first_gdp_polity_year: number | null = null
  let first_pop_polity_year: number | null = null
  let pol_years = payload.polities.years

  for (let f = 0; f < frames.length; f++) {
    let fr = frames[f]
    let fa = fr.a
    let fe = fr.e
    let fg = fr.g
    let fi = fr.i
    let fp = fr.p
    let fn = fr.n
    let fc = fr.c

    for (let j = 0; j < fe.length; j++) {
      let eidx = fe[j]
      let ser = series_by_entity[eidx]
      let pos = cursors[eidx]++
      ser.frame_indices[pos] = f
      ser.area[pos] = fa ? (fa[j] || 0) : 0
      ser.gdp[pos] = fg[j]
      ser.pop[pos] = fp[j]
      ser.gini[pos] = fi[j]

      if (first_gdp_polity_year === null && fg[j] > 0 && pol_years[f] !== undefined)
        first_gdp_polity_year = pol_years[f]
      if (first_pop_polity_year === null && fp[j] > 0 && pol_years[f] !== undefined)
        first_pop_polity_year = pol_years[f]

      if (fn) {
        let s_idx = fn[String(j)]
        if (s_idx !== undefined && strings[s_idx]) {
          if (!ser.name_overrides)
            ser.name_overrides = new Map()
          ser.name_overrides.set(f, strings[s_idx])
        }
      }
      if (fc) {
        let c_idx = fc[String(j)]
        if (c_idx !== undefined && strings[c_idx]) {
          if (!ser.color_overrides)
            ser.color_overrides = new Map()
          ser.color_overrides.set(f, strings[c_idx])
        }
      }
    }
  }

  let indexed_continents = buildIndexedContinentSeries(payload.world_totals)
  let max_world_gdp = 0
  let max_world_pop = 0

  if (payload.world_totals && payload.world_totals.years.length > 0) {
    let wt_gdp = payload.world_totals.gdp
    let wt_pop = payload.world_totals.pop
    for (let i = 0; i < wt_gdp.length; i++) {
      if (wt_gdp[i] > max_world_gdp)
        max_world_gdp = wt_gdp[i]
    }
    for (let i = 0; i < wt_pop.length; i++) {
      if (wt_pop[i] > max_world_pop)
        max_world_pop = wt_pop[i]
    }
  } else {
    for (let f = 0; f < frames.length; f++) {
      let fg = frames[f].g
      let fp = frames[f].p
      let f_gdp = 0
      let f_pop = 0
      for (let j = 0; j < fg.length; j++) {
        if (fg[j] > 0)
          f_gdp += fg[j]
      }
      for (let j = 0; j < fp.length; j++) {
        if (fp[j] > 0)
          f_pop += fp[j]
      }
      if (f_gdp > max_world_gdp)
        max_world_gdp = f_gdp
      if (f_pop > max_world_pop)
        max_world_pop = f_pop
    }
  }

  let evicted_index = buildEvictedTopIndex(frames)

  //Return statement
  return {
    border_mode: payload.border_mode,
    cities: payload.cities,
    continent_series: indexed_continents.series,
    continent_years: indexed_continents.years,
    evicted_index,
    first_gdp_polity_year,
    first_pop_polity_year,
    max_world_gdp,
    max_world_pop,
    polities: payload.polities,
    region_preset: normaliseOverlayGraphRegionPreset(payload.region_preset),
    series_by_entity,
    stadester_dataset: payload.stadester_dataset,
    world_totals: payload.world_totals,
  }
}


/**
 * Evaluates all four Overlay Graph quadrants at fractional year `arg1_current_year`
 * with smooth sub-year interpolation, continental fallback when no extant polities exist
 * (excluding Antarctica and respecting `Once Polities Exist` / `Display After Date` rules),
 * and zero network I/O.
 *
 * @param {IndexedOverlayGraphStore} arg0_store
 * @param {number} arg1_current_year
 * @param {OverlayGraphConfig} arg2_config
 * @param {Record<string, string>} [arg3_continent_names]
 *
 * @returns {EvaluatedOverlayGraphFrame}
 */
let last_eval_frame_cache: {
  config: OverlayGraphConfig
  result: EvaluatedOverlayGraphFrame
  store: IndexedOverlayGraphStore
  year: number
} | null = null

export function evaluateOverlayGraphFrame (
  arg0_store: IndexedOverlayGraphStore,
  arg1_current_year: number,
  arg2_config: OverlayGraphConfig,
  arg3_continent_names?: Record<string, string>
): EvaluatedOverlayGraphFrame {
  //Convert from parameters
  let config = arg2_config
  let continent_names = arg3_continent_names
  let current_year = Number.isFinite(arg1_current_year) ? arg1_current_year : 1950
  let store = arg0_store

  //Guard clauses: share identical multi-window evaluation on the same frame
  if (
    last_eval_frame_cache &&
    last_eval_frame_cache.store === store &&
    last_eval_frame_cache.year === current_year &&
    last_eval_frame_cache.config === config
  ) {
    return last_eval_frame_cache.result
  }

  //Declare local instance variables
  let pol_years = store.polities.years
  let polity_window_start = resolveWindowStart(current_year, config.appearance.timeWindow, pol_years)
  let window_end = current_year

  //Function body
  let active_polities = samplePolitiesAtYear(store, current_year)
  let world_totals = sampleWorldTotalsAtYear(store.world_totals, current_year)
  let world_gdp = world_totals.gdp
  let world_pop = world_totals.pop
  if (!store.world_totals || store.world_totals.years.length === 0) {
    for (let i = 0; i < active_polities.length; i++) {
      if (active_polities[i].gdp > 0)
        world_gdp += active_polities[i].gdp
      if (active_polities[i].pop > 0)
        world_pop += active_polities[i].pop
    }
  }

  let by_gdp = active_polities
    .filter((arg0_p) => arg0_p.gdp > 0)
    .sort((arg0_a, arg1_b) => arg1_b.gdp - arg0_a.gdp)
  let by_pop = active_polities
    .filter((arg0_p) => arg0_p.pop > 0)
    .sort((arg0_a, arg1_b) => arg1_b.pop - arg0_a.pop)

  let allow_gdp_continents =
    by_gdp.length === 0 &&
    store.continent_series.length > 0 &&
    isContinentFallbackAllowed(
      config.appearance.worldGdpMode,
      config.appearance.worldGdpAfterYear,
      current_year,
      'first_polities'
    )
  let allow_pop_continents =
    by_pop.length === 0 &&
    store.continent_series.length > 0 &&
    isContinentFallbackAllowed(
      config.appearance.worldPopMode,
      config.appearance.worldPopAfterYear,
      current_year,
      'always'
    )

  let sampled_continents = (allow_gdp_continents || allow_pop_continents)
    ? sampleContinentsAtYear(store.continent_series, store.continent_years, current_year, continent_names)
    : []
  let continent_window_start = (allow_gdp_continents || allow_pop_continents)
    ? resolveWindowStart(current_year, config.appearance.timeWindow, store.continent_years)
    : polity_window_start

  //1. NW: Top N Economy (GDP PPP), line graph
  let nw_limit = Math.max(1, Math.min(50, Math.round(config.counts.nw)))
  let sw_limit = Math.max(1, Math.min(50, Math.round(config.counts.sw)))
  let evicted_gdp_nw: OverlayLineSeries[] = []
  let gdp_is_continent = false
  let gdp_nw: OverlayLineSeries[] = []
  let gdp_window_start = polity_window_start
  let gini_is_continent = false
  let gini_sw: OverlayGiniBarItem[] = []

  if (by_gdp.length > 0) {
    let active_gdp_top = new Set<number>()
    let live_gdp_map = new Map<number, LivePolityMetricEntry>()
    for (let i = 0; i < by_gdp.length; i++) {
      let p = by_gdp[i]
      live_gdp_map.set(p.entity_idx, { color: p.color, name: p.name, val: p.gdp })
    }
    for (let i = 0; i < Math.min(nw_limit, by_gdp.length); i++) {
      let p = by_gdp[i]
      active_gdp_top.add(p.entity_idx)
      let pts = extractPolityLinePoints(
        store.series_by_entity[p.entity_idx],
        pol_years,
        gdp_window_start,
        current_year,
        p.gdp,
        'gdp'
      )
      gdp_nw.push({
        color: p.color,
        current_value: p.gdp,
        entity_idx: p.entity_idx,
        full_name: p.name,
        points: pts,
        rank: i + 1,
        short_name: shortenPolityName(p.name),
      })
    }

    evicted_gdp_nw = buildEvictedLineSeries(
      store.series_by_entity,
      pol_years,
      store.evicted_index,
      active_gdp_top,
      live_gdp_map,
      gdp_window_start,
      current_year,
      nw_limit,
      'gdp'
    )

    //2. SW: Gini of Top N by total GDP PPP, bar chart
    for (let i = 0; i < Math.min(sw_limit, by_gdp.length); i++) {
      let p = by_gdp[i]
      gini_sw.push({
        color: p.color,
        entity_idx: p.entity_idx,
        full_name: p.name,
        gdp: p.gdp,
        gdp_rank: i + 1,
        gini: p.gini >= 0 ? p.gini : 0,
        pop: p.pop,
        short_name: shortenPolityName(p.name),
      })
    }
  } else if (allow_gdp_continents) {
    let cont_by_gdp = sampled_continents
      .filter((arg0_c) => arg0_c.gdp > 0)
      .sort((arg0_a, arg1_b) => arg1_b.gdp - arg0_a.gdp)
    gdp_window_start = continent_window_start
    gdp_is_continent = cont_by_gdp.length > 0
    gini_is_continent = cont_by_gdp.length > 0

    for (let i = 0; i < Math.min(nw_limit, cont_by_gdp.length); i++) {
      let c = cont_by_gdp[i]
      let pts = extractContinentLinePoints(
        store.continent_series[c.continent_idx],
        store.continent_years,
        gdp_window_start,
        current_year,
        c.gdp,
        'gdp'
      )
      gdp_nw.push({
        color: c.color,
        current_value: c.gdp,
        entity_idx: -(c.continent_idx + 1),
        full_name: c.name,
        points: pts,
        rank: i + 1,
        short_name: c.name,
      })
    }

    for (let i = 0; i < Math.min(sw_limit, cont_by_gdp.length); i++) {
      let c = cont_by_gdp[i]
      gini_sw.push({
        color: c.color,
        entity_idx: -(c.continent_idx + 1),
        full_name: c.name,
        gdp: c.gdp,
        gdp_rank: i + 1,
        gini: c.gini >= 0 ? c.gini : 0,
        pop: c.pop,
        short_name: c.name,
      })
    }
  }

  if (config.appearance.giniSortMode === 'gini_desc')
    gini_sw.sort((arg0_a, arg1_b) => arg1_b.gini - arg0_a.gini)

  //3. NE: Top N Population, line graph
  let evicted_pop_ne: OverlayLineSeries[] = []
  let ne_limit = Math.max(1, Math.min(50, Math.round(config.counts.ne)))
  let pop_is_continent = false
  let pop_ne: OverlayLineSeries[] = []
  let pop_window_start = polity_window_start

  if (by_pop.length > 0) {
    let active_pop_top = new Set<number>()
    let live_pop_map = new Map<number, LivePolityMetricEntry>()
    for (let i = 0; i < by_pop.length; i++) {
      let p = by_pop[i]
      live_pop_map.set(p.entity_idx, { color: p.color, name: p.name, val: p.pop })
    }
    for (let i = 0; i < Math.min(ne_limit, by_pop.length); i++) {
      let p = by_pop[i]
      active_pop_top.add(p.entity_idx)
      let pts = extractPolityLinePoints(
        store.series_by_entity[p.entity_idx],
        pol_years,
        pop_window_start,
        current_year,
        p.pop,
        'pop'
      )
      pop_ne.push({
        color: p.color,
        current_value: p.pop,
        entity_idx: p.entity_idx,
        full_name: p.name,
        points: pts,
        rank: i + 1,
        short_name: shortenPolityName(p.name),
      })
    }

    evicted_pop_ne = buildEvictedLineSeries(
      store.series_by_entity,
      pol_years,
      store.evicted_index,
      active_pop_top,
      live_pop_map,
      pop_window_start,
      current_year,
      ne_limit,
      'pop'
    )
  } else if (allow_pop_continents) {
    let cont_by_pop = sampled_continents
      .filter((arg0_c) => arg0_c.pop > 0)
      .sort((arg0_a, arg1_b) => arg1_b.pop - arg0_a.pop)
    pop_window_start = continent_window_start
    pop_is_continent = cont_by_pop.length > 0

    for (let i = 0; i < Math.min(ne_limit, cont_by_pop.length); i++) {
      let c = cont_by_pop[i]
      let pts = extractContinentLinePoints(
        store.continent_series[c.continent_idx],
        store.continent_years,
        pop_window_start,
        current_year,
        c.pop,
        'pop'
      )
      pop_ne.push({
        color: c.color,
        current_value: c.pop,
        entity_idx: -(c.continent_idx + 1),
        full_name: c.name,
        points: pts,
        rank: i + 1,
        short_name: c.name,
      })
    }
  }

  //4. SE: Top N Largest Cities by population, bar chart
  let se_limit = Math.max(1, Math.min(50, Math.round(config.counts.se)))
  let cities_se = sampleCitiesAtYear(store.cities, current_year, se_limit)

  //5. Area: Top N Polities by geodesic area (km²), step-wise (zero-order hold) time-series chart
  let area_limit = Math.max(1, Math.min(50, Math.round(config.counts.area ?? 20)))
  let by_area = samplePolityAreasStepwise(store, current_year)
    .filter((arg0_p) => arg0_p.area > 0)
    .sort((arg0_a, arg1_b) => arg1_b.area - arg0_a.area)
  let area_series: OverlayLineSeries[] = []
  let area_window_start = polity_window_start
  let active_area_top = new Set<number>()
  let live_area_map = new Map<number, LivePolityMetricEntry>()

  for (let i = 0; i < by_area.length; i++) {
    let p = by_area[i]
    live_area_map.set(p.entity_idx, { color: p.color, name: p.name, val: p.area })
  }

  for (let i = 0; i < Math.min(area_limit, by_area.length); i++) {
    let p = by_area[i]
    active_area_top.add(p.entity_idx)
    let pts = extractPolityLinePoints(
      store.series_by_entity[p.entity_idx],
      pol_years,
      area_window_start,
      current_year,
      p.area,
      'area'
    )
    area_series.push({
      color: p.color,
      current_value: p.area,
      entity_idx: p.entity_idx,
      full_name: p.name,
      points: pts,
      rank: i + 1,
      short_name: shortenPolityName(p.name),
    })
  }

  let evicted_area_series = buildEvictedLineSeries(
    store.series_by_entity,
    pol_years,
    store.evicted_index,
    active_area_top,
    live_area_map,
    area_window_start,
    current_year,
    area_limit,
    'area'
  )

  //Also retain evicted past-data curves when a non-continental line chart temporarily has 0 active polities
  if (by_gdp.length === 0 && !allow_gdp_continents) {
    evicted_gdp_nw = buildEvictedLineSeries(
      store.series_by_entity,
      pol_years,
      store.evicted_index,
      new Set<number>(),
      new Map<number, LivePolityMetricEntry>(),
      gdp_window_start,
      current_year,
      nw_limit,
      'gdp'
    )
  }
  if (by_pop.length === 0 && !allow_pop_continents) {
    evicted_pop_ne = buildEvictedLineSeries(
      store.series_by_entity,
      pol_years,
      store.evicted_index,
      new Set<number>(),
      new Map<number, LivePolityMetricEntry>(),
      pop_window_start,
      current_year,
      ne_limit,
      'pop'
    )
  }

  let result: EvaluatedOverlayGraphFrame = {
    area_series,
    area_window_start,
    cities_se,
    current_year,
    evicted_area_series,
    evicted_gdp_nw,
    evicted_pop_ne,
    first_gdp_polity_year: store.first_gdp_polity_year,
    first_pop_polity_year: store.first_pop_polity_year,
    gdp_is_continent,
    gdp_nw,
    gdp_window_start,
    gini_is_continent,
    gini_sw,
    max_world_gdp: store.max_world_gdp,
    max_world_pop: store.max_world_pop,
    pop_is_continent,
    pop_ne,
    pop_window_start,
    window_end,
    window_start: (pop_is_continent || gdp_is_continent) ? continent_window_start : polity_window_start,
    world_gdp,
    world_pop,
  }
  last_eval_frame_cache = { config, result, store, year: current_year }

  //Return statement
  return result
}


/**
 * Clears cached client Overlay Graph stores so refreshed server prebaked caches are re-fetched cleanly.
 *
 * @returns {void}
 */
export function clearOverlayGraphClientCache (): void {
  //Function body
  last_eval_frame_cache = null
  loaded_stores.clear()
  in_flight_fetches.clear()
  clearOverlayGraphExtraCaches()
}


/**
 * Fetches and caches the prebaked Overlay Graph store for a border mode, Stadestér dataset, and regional preset.
 *
 * @param {OverlayGraphBorderMode} arg0_border_mode
 * @param {string} [arg1_stadester_dataset='stadester_2.0']
 * @param {OverlayGraphRegionPresetId} [arg2_region_preset='world']
 *
 * @returns {Promise<IndexedOverlayGraphStore>}
 */
export function fetchOverlayGraphStore (
  arg0_border_mode: OverlayGraphBorderMode,
  arg1_stadester_dataset: string = 'stadester_2.0',
  arg2_region_preset: OverlayGraphRegionPresetId = 'world'
): Promise<IndexedOverlayGraphStore> {
  //Convert from parameters
  let border_mode: OverlayGraphBorderMode = arg0_border_mode === 'dejure' ? 'dejure' : 'defacto'
  let region_preset = normaliseOverlayGraphRegionPreset(arg2_region_preset)
  let stadester_dataset = (arg1_stadester_dataset || 'stadester_2.0').trim()

  //Declare local instance variables
  let key = `${region_preset}|${border_mode}|${stadester_dataset}`
  let cached = loaded_stores.get(key)

  //Guard clauses
  if (cached)
    return Promise.resolve(cached)

  let existing = in_flight_fetches.get(key)
  if (existing)
    return existing

  //Function body
  let og_ver = getOverlayGraphCacheVersion(border_mode, stadester_dataset, region_preset)
  let region_suffix = region_preset !== 'world' ? `&region=${encodeURIComponent(region_preset)}` : ''
  let ver_suffix = og_ver ? `&v=${encodeURIComponent(og_ver)}` : ''
  let url = `/api/overlay-graph/data?borders=${encodeURIComponent(border_mode)}&stadester=${encodeURIComponent(stadester_dataset)}${region_suffix}${ver_suffix}`
  let promise = fetch(url, { cache: 'no-cache' })
    .then((arg0_res) => {
      if (!arg0_res.ok)
        throw new Error(`HTTP ${arg0_res.status}`)
      return arg0_res.json() as Promise<OverlayGraphCombinedPayload>
    })
    .then((arg0_payload) => {
      let indexed = buildIndexedOverlayGraphStore({
        ...arg0_payload,
        region_preset: arg0_payload.region_preset || region_preset,
      })
      loaded_stores.set(key, indexed)
      return indexed
    })
    .finally(() => {
      in_flight_fetches.delete(key)
    })

  in_flight_fetches.set(key, promise)

  //Return statement
  return promise
}


/**
 * Formats a numeric value using European decimals (`58,88`) and semantic abbreviations (`k`, `M`, `B`, `T`).
 *
 * @param {number} arg0_val
 * @param {number} [arg1_decimals=1]
 *
 * @returns {string}
 */
export function formatEuropeanAbbrev (arg0_val: number, arg1_decimals: number = 1): string {
  //Convert from parameters
  let decimals = Math.max(0, Math.min(3, Math.trunc(arg1_decimals)))
  let val = arg0_val

  //Guard clauses
  if (!Number.isFinite(val))
    return '0'

  //Declare local instance variables
  let abs_v = Math.abs(val)
  let sign = val < 0 ? '-' : ''
  let scaled = abs_v
  let suffix = ''

  //Function body
  if (abs_v >= 1e12) {
    scaled = abs_v/1e12
    suffix = 'T'
  } else if (abs_v >= 1e9) {
    scaled = abs_v/1e9
    suffix = 'B'
  } else if (abs_v >= 1e6) {
    scaled = abs_v/1e6
    suffix = 'M'
  } else if (abs_v >= 1e3) {
    scaled = abs_v/1e3
    suffix = 'k'
  } else {
    return `${sign}${Math.round(abs_v)}`
  }

  let effective_dec = scaled >= 100 ? 0 : (scaled >= 10 ? Math.min(decimals, 1) : decimals)
  let formatted = scaled.toFixed(effective_dec).replace(/\.0+$/, '').replace(/(\.\d*?[1-9])0+$/, '$1').replace('.', ',')

  //Return statement
  return `${sign}${formatted}${suffix}`
}


/**
 * Formats a Gini percentage using European decimal comma (e.g. `42,5%`).
 *
 * @param {number} arg0_gini_pct
 * @param {number} [arg1_decimals=1]
 *
 * @returns {string}
 */
export function formatEuropeanPercent (arg0_gini_pct: number, arg1_decimals: number = 1): string {
  //Convert from parameters
  let decimals = Math.max(0, Math.min(2, Math.trunc(arg1_decimals)))
  let gini_pct = arg0_gini_pct

  //Guard clauses
  if (!Number.isFinite(gini_pct) || gini_pct < 0)
    return '-'

  //Return statement
  return `${gini_pct.toFixed(decimals).replace('.', ',')}%`
}


/**
 * Formats a timeline year compactly for chart axes (`500BC`, `1950AD`, `2020AD`).
 *
 * @param {number} arg0_year
 *
 * @returns {string}
 */
export function formatCompactOverlayYear (arg0_year: number): string {
  //Convert from parameters
  let yr = Math.round(arg0_year)

  //Function body
  if (yr === 0)
    yr = 1

  //Return statement
  return yr < 0 ? `${Math.abs(yr)}BC` : `${yr}AD`
}


/**
 * Synchronously returns an already-loaded client store if present in RAM.
 *
 * @param {OverlayGraphBorderMode} arg0_border_mode
 * @param {string} [arg1_stadester_dataset='stadester_2.0']
 * @param {OverlayGraphRegionPresetId} [arg2_region_preset='world']
 *
 * @returns {IndexedOverlayGraphStore | null}
 */
export function getCachedOverlayGraphStore (
  arg0_border_mode: OverlayGraphBorderMode,
  arg1_stadester_dataset: string = 'stadester_2.0',
  arg2_region_preset: OverlayGraphRegionPresetId = 'world'
): IndexedOverlayGraphStore | null {
  //Convert from parameters
  let border_mode: OverlayGraphBorderMode = arg0_border_mode === 'dejure' ? 'dejure' : 'defacto'
  let region_preset = normaliseOverlayGraphRegionPreset(arg2_region_preset)
  let stadester_dataset = (arg1_stadester_dataset || 'stadester_2.0').trim()

  //Return statement
  return loaded_stores.get(`${region_preset}|${border_mode}|${stadester_dataset}`) || null
}


/**
 * Binary-searches a sorted ascending number array for bracketing indices `(i0, i1)` and blend ratio `t`.
 *
 * @param {number[]} arg0_years
 * @param {number} arg1_target_year
 *
 * @returns {{ i0: number; i1: number; t: number }}
 */
function bracketYearIndex (
  arg0_years: number[],
  arg1_target_year: number
): { i0: number; i1: number; t: number } {
  //Convert from parameters
  let target = arg1_target_year
  let years = arg0_years

  //Declare local instance variables
  let n = years.length

  //Guard clauses
  if (n === 0)
    return { i0: -1, i1: -1, t: 0 }
  if (n === 1 || target <= years[0])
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

  let y0 = years[lo]
  let y1 = years[hi]
  let t = y1 > y0 ? (target - y0)/(y1 - y0) : 0

  //Return statement
  return { i0: lo, i1: hi, t }
}


/**
 * Extracts a polity's historical curve points within `[window_start, current_year]` plus its interpolated tip.
 *
 * @param {IndexedPolitySeries} arg0_series
 * @param {number[]} arg1_all_years
 * @param {number} arg2_window_start
 * @param {number} arg3_current_year
 * @param {number} arg4_current_val
 * @param {'area' | 'gdp' | 'pop'} arg5_metric
 *
 * @returns {OverlayLinePoint[]}
 */
function extractPolityLinePoints (
  arg0_series: IndexedPolitySeries,
  arg1_all_years: number[],
  arg2_window_start: number,
  arg3_current_year: number,
  arg4_current_val: number,
  arg5_metric: 'area' | 'gdp' | 'pop'
): OverlayLinePoint[] {
  //Convert from parameters
  let all_years = arg1_all_years
  let current_val = arg4_current_val
  let current_year = arg3_current_year
  let metric = arg5_metric
  let series = arg0_series
  let window_start = arg2_window_start

  //Declare local instance variables
  let f_indices = series.frame_indices
  let n = f_indices.length
  let pts: OverlayLinePoint[] = []
  let values = metric === 'gdp' ? series.gdp : (metric === 'area' ? series.area : series.pop)

  //Guard clauses
  if (n === 0)
    return [{ v: current_val, y: current_year }]

  //Function body
  //Find first index >= window_start (keeping 1 point before window_start for clean left-edge clipping)
  let lo = 0
  let hi = n
  for (let iter = 0; iter < 32 && lo < hi; iter++) {
    let mid = (lo + hi) >> 1
    if (all_years[f_indices[mid]] < window_start)
      lo = mid + 1
    else
      hi = mid
  }
  let start_idx = Math.max(0, lo - 1)

  for (let k = start_idx; k < n; k++) {
    let yr = all_years[f_indices[k]]
    if (yr >= current_year)
      break
    let v = values[k]
    if (v > 0) {
      if (yr < window_start) {
        if (metric === 'area') {
          let next_global_yr = (f_indices[k] + 1 < all_years.length) ? all_years[f_indices[k] + 1] : Infinity
          if (next_global_yr > window_start)
            pts.push({ v, y: window_start })
        } else if (k + 1 < n) {
          let next_yr = all_years[f_indices[k + 1]]
          let next_v = values[k + 1]
          if (next_yr > window_start && next_v > 0) {
            let frac = (window_start - yr)/(next_yr - yr)
            pts.push({ v: v + (next_v - v)*frac, y: window_start })
          }
        }
      } else if (yr >= window_start) {
        pts.push({ v, y: yr })
      }
    }
  }

  //Append exact interpolated live tip at current_year
  if (pts.length === 0 || pts[pts.length - 1].y < current_year - 1e-4)
    pts.push({ v: current_val, y: current_year })
  else
    pts[pts.length - 1] = { v: current_val, y: current_year }

  //Return statement
  return pts
}


/**
 * Resolves the left boundary year of the line chart history window.
 *
 * @param {number} arg0_current_year
 * @param {OverlayGraphTimeWindow} arg1_mode
 * @param {number[]} arg2_polity_years
 *
 * @returns {number}
 */
function resolveWindowStart (
  arg0_current_year: number,
  arg1_mode: OverlayGraphTimeWindow,
  arg2_polity_years: number[]
): number {
  //Convert from parameters
  let current_year = arg0_current_year
  let mode = arg1_mode
  let polity_years = arg2_polity_years

  //Declare local instance variables
  let min_yr = polity_years.length > 0 ? polity_years[0] : -3500
  let span = 100

  //Function body
  if (mode === 'all')
    return Math.min(min_yr, current_year)
  if (mode === '50') span = 50
  else if (mode === '100') span = 100
  else if (mode === '250') span = 250
  else if (mode === '500') span = 500
  else {
    //Auto era-adaptive window
    if (current_year >= 1950) span = 100
    else if (current_year >= 1750) span = 150
    else if (current_year >= 1000) span = 300
    else span = 500
  }

  //Return statement
  return Math.min(current_year, Math.max(min_yr, current_year - span))
}


/**
 * Samples and smoothly interpolates the Top N largest cities at fractional year `arg1_year`.
 *
 * @param {OverlayGraphCityCache} arg0_cities
 * @param {number} arg1_year
 * @param {number} arg2_limit
 *
 * @returns {OverlayCityBarItem[]}
 */
function sampleCitiesAtYear (
  arg0_cities: OverlayGraphCityCache,
  arg1_year: number,
  arg2_limit: number
): OverlayCityBarItem[] {
  //Convert from parameters
  let cities = arg0_cities
  let limit = arg2_limit
  let year = arg1_year

  //Declare local instance variables
  let bracket = bracketYearIndex(cities.years, year)

  //Guard clauses
  if (bracket.i0 < 0)
    return []

  //Function body
  let f0 = cities.frames[bracket.i0]
  let f1 = cities.frames[bracket.i1]
  let t = bracket.t
  let keys_tbl = cities.keys
  let names_tbl = cities.names
  let regions_tbl = cities.regions

  let toRegionHex = (arg0_reg: string): string => {
    let rgb = resolveRegionColorRgb(arg0_reg || undefined)
    let r = rgb[0].toString(16).padStart(2, '0')
    let g = rgb[1].toString(16).padStart(2, '0')
    let b = rgb[2].toString(16).padStart(2, '0')
    return `#${r}${g}${b}`
  }

  if (bracket.i0 === bracket.i1 || t <= 0.001) {
    let out: OverlayCityBarItem[] = []
    let count = Math.min(limit, f0.k.length)
    for (let i = 0; i < count; i++) {
      let reg = f0.r[i] >= 0 ? regions_tbl[f0.r[i]] : ''
      out.push({
        color: toRegionHex(reg),
        key: keys_tbl[f0.k[i]] || '',
        name: names_tbl[f0.n[i]] || keys_tbl[f0.k[i]] || '',
        population: f0.p[i],
        rank: i + 1,
        region: reg,
      })
    }
    //Return statement
    return out
  }

  let floor0 = f0.p.length > 0 ? f0.p[f0.p.length - 1]*0.92 : 0
  let floor1 = f1.p.length > 0 ? f1.p[f1.p.length - 1]*0.92 : 0
  let map1 = new Map<number, { n: number; p: number; r: number }>()
  for (let i = 0; i < f1.k.length; i++)
    map1.set(f1.k[i], { n: f1.n[i], p: f1.p[i], r: f1.r[i] })

  let blended: Array<{ key_idx: number; name: string; pop: number; region: string }> = []
  let seen = new Set<number>()
  let inv_t = 1 - t

  for (let i = 0; i < f0.k.length; i++) {
    let k_idx = f0.k[i]
    seen.add(k_idx)
    let m1 = map1.get(k_idx)
    let p_val = m1 ? (f0.p[i]*inv_t + m1.p*t) : (f0.p[i]*inv_t + floor1*t)
    let n_idx = (m1 && t >= 0.5) ? m1.n : f0.n[i]
    let r_idx = (m1 && f0.r[i] < 0) ? m1.r : f0.r[i]
    blended.push({
      key_idx: k_idx,
      name: names_tbl[n_idx] || keys_tbl[k_idx] || '',
      pop: p_val,
      region: r_idx >= 0 ? regions_tbl[r_idx] : '',
    })
  }

  for (let i = 0; i < f1.k.length; i++) {
    let k_idx = f1.k[i]
    if (seen.has(k_idx))
      continue
    let p_val = floor0*inv_t + f1.p[i]*t
    blended.push({
      key_idx: k_idx,
      name: names_tbl[f1.n[i]] || keys_tbl[k_idx] || '',
      pop: p_val,
      region: f1.r[i] >= 0 ? regions_tbl[f1.r[i]] : '',
    })
  }

  blended.sort((arg0_a, arg1_b) => arg1_b.pop - arg0_a.pop)
  let out: OverlayCityBarItem[] = []
  for (let i = 0; i < Math.min(limit, blended.length); i++) {
    let item = blended[i]
    out.push({
      color: toRegionHex(item.region),
      key: keys_tbl[item.key_idx] || '',
      name: item.name,
      population: item.pop,
      rank: i + 1,
      region: item.region,
    })
  }

  //Return statement
  return out
}


/**
 * Samples active polity geodesic areas step-wise (zero-order hold) at `arg1_year`
 * without linear interpolation or premature midpoint polity swaps.
 *
 * @param {IndexedOverlayGraphStore} arg0_store
 * @param {number} arg1_year
 *
 * @returns {Array<{ area: number; color: string; entity_idx: number; name: string }>}
 */
function samplePolityAreasStepwise (
  arg0_store: IndexedOverlayGraphStore,
  arg1_year: number
): Array<{ area: number; color: string; entity_idx: number; name: string }> {
  //Convert from parameters
  let store = arg0_store
  let year = arg1_year

  //Declare local instance variables
  let pol = store.polities
  let bracket = bracketYearIndex(pol.years, year)

  //Guard clauses
  if (bracket.i0 < 0)
    return []

  //Function body
  let entities = pol.entities
  let frame_idx = (bracket.i0 === bracket.i1 || bracket.t < 0.999999) ? bracket.i0 : bracket.i1
  let frame = pol.frames[frame_idx]
  let strings = pol.strings || []
  let out: Array<{ area: number; color: string; entity_idx: number; name: string }> = new Array(frame.e.length)

  for (let j = 0; j < frame.e.length; j++) {
    let eidx = frame.e[j]
    let name_val = entities[eidx]?.n || ''
    if (frame.n) {
      let ns_idx = frame.n[String(j)]
      if (ns_idx !== undefined && strings[ns_idx])
        name_val = strings[ns_idx]
    }
    let color_val = entities[eidx]?.c || '#c82828'
    if (frame.c) {
      let cs_idx = frame.c[String(j)]
      if (cs_idx !== undefined && strings[cs_idx])
        color_val = strings[cs_idx]
    }
    out[j] = {
      area: frame.a ? (frame.a[j] || 0) : 0,
      color: color_val,
      entity_idx: eidx,
      name: name_val,
    }
  }

  //Return statement
  return out
}


/**
 * Samples and interpolates active polities at fractional year `arg1_year` from the prebaked store.
 *
 * @param {IndexedOverlayGraphStore} arg0_store
 * @param {number} arg1_year
 *
 * @returns {ActivePolitySnapshot[]}
 */
function samplePolitiesAtYear (
  arg0_store: IndexedOverlayGraphStore,
  arg1_year: number
): ActivePolitySnapshot[] {
  //Convert from parameters
  let store = arg0_store
  let year = arg1_year

  //Declare local instance variables
  let pol = store.polities
  let bracket = bracketYearIndex(pol.years, year)

  //Guard clauses
  if (bracket.i0 < 0)
    return []

  //Function body
  let entities = pol.entities
  let strings = pol.strings || []
  let f0 = pol.frames[bracket.i0]
  let f1 = pol.frames[bracket.i1]
  let t = bracket.t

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

  if (bracket.i0 === bracket.i1 || t <= 0.001) {
    let out: ActivePolitySnapshot[] = new Array(f0.e.length)
    for (let j = 0; j < f0.e.length; j++) {
      let eidx = f0.e[j]
      out[j] = {
        area: f0.a ? (f0.a[j] || 0) : 0,
        color: resolveColor(f0, j, eidx),
        entity_idx: eidx,
        gdp: f0.g[j],
        gini: f0.i[j],
        name: resolveName(f0, j, eidx),
        pop: f0.p[j],
      }
    }
    //Return statement
    return out
  }

  if (t >= 0.999) {
    let out: ActivePolitySnapshot[] = new Array(f1.e.length)
    for (let j = 0; j < f1.e.length; j++) {
      let eidx = f1.e[j]
      out[j] = {
        area: f1.a ? (f1.a[j] || 0) : 0,
        color: resolveColor(f1, j, eidx),
        entity_idx: eidx,
        gdp: f1.g[j],
        gini: f1.i[j],
        name: resolveName(f1, j, eidx),
        pop: f1.p[j],
      }
    }
    //Return statement
    return out
  }

  let map1 = new Map<number, number>()
  for (let j = 0; j < f1.e.length; j++)
    map1.set(f1.e[j], j)

  let inv_t = 1 - t
  let out: ActivePolitySnapshot[] = []
  let seen = new Set<number>()

  for (let j = 0; j < f0.e.length; j++) {
    let eidx = f0.e[j]
    let row1 = map1.get(eidx)
    let a0 = f0.a ? (f0.a[j] || 0) : 0
    if (row1 !== undefined) {
      seen.add(eidx)
      let a1 = f1.a ? (f1.a[row1] || 0) : 0
      let g0 = f0.i[j]
      let g1 = f1.i[row1]
      let gini_val = (g0 >= 0 && g1 >= 0) ? (g0*inv_t + g1*t) : (g0 >= 0 ? g0 : g1)
      out.push({
        area: a0*inv_t + a1*t,
        color: t < 0.5 ? resolveColor(f0, j, eidx) : resolveColor(f1, row1, eidx),
        entity_idx: eidx,
        gdp: f0.g[j]*inv_t + f1.g[row1]*t,
        gini: gini_val,
        name: t < 0.5 ? resolveName(f0, j, eidx) : resolveName(f1, row1, eidx),
        pop: f0.p[j]*inv_t + f1.p[row1]*t,
      })
    } else if (t < 0.5) {
      out.push({
        area: a0,
        color: resolveColor(f0, j, eidx),
        entity_idx: eidx,
        gdp: f0.g[j],
        gini: f0.i[j],
        name: resolveName(f0, j, eidx),
        pop: f0.p[j],
      })
    }
  }

  if (t >= 0.5) {
    for (let j = 0; j < f1.e.length; j++) {
      let eidx = f1.e[j]
      if (seen.has(eidx))
        continue
      out.push({
        area: f1.a ? (f1.a[j] || 0) : 0,
        color: resolveColor(f1, j, eidx),
        entity_idx: eidx,
        gdp: f1.g[j],
        gini: f1.i[j],
        name: resolveName(f1, j, eidx),
        pop: f1.p[j],
      })
    }
  }

  //Return statement
  return out
}


/**
 * Samples and smoothly interpolates global raster GDP and population totals at `arg1_year`.
 *
 * @param {OverlayGraphWorldTotalsCache | undefined} arg0_totals
 * @param {number} arg1_year
 *
 * @returns {{ gdp: number; pop: number }}
 */
function sampleWorldTotalsAtYear (
  arg0_totals: OverlayGraphWorldTotalsCache | undefined,
  arg1_year: number
): { gdp: number; pop: number } {
  //Convert from parameters
  let totals = arg0_totals
  let year = arg1_year

  //Guard clauses
  if (!totals || !Array.isArray(totals.years) || totals.years.length === 0)
    return { gdp: 0, pop: 0 }

  //Declare local instance variables
  let bracket = bracketYearIndex(totals.years, year)

  //Guard clauses
  if (bracket.i0 < 0)
    return { gdp: 0, pop: 0 }

  //Function body
  let inv_t = 1 - bracket.t
  let g0 = totals.gdp[bracket.i0] || 0
  let g1 = totals.gdp[bracket.i1] || 0
  let p0 = totals.pop[bracket.i0] || 0
  let p1 = totals.pop[bracket.i1] || 0

  //Return statement
  return {
    gdp: g0*inv_t + g1*bracket.t,
    pop: p0*inv_t + p1*bracket.t,
  }
}
