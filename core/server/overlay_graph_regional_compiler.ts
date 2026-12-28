/**
 * Shared-I/O regional prebake compiler for Overlay Graph regional presets
 * (`europe`, `ancient_near_east_and_india`, `africa`, `india`,
 * `spring_and_autumn_period`, `pre_columbian_mesoamerica`).
 *
 * Strictly protects `'world'` caches from modification and computes exact polygon-masked
 * polity timelines (`defacto` and `dejure`), regional Stadestér Top-N settlements,
 * and regional + subregional raster totals in single chronological I/O passes across all target regions.
 * Extended pyramid & sector compilers live in `overlay_graph_regional_extra_compiler.ts`.
 *
 * @module core/server/overlay_graph_regional_compiler
 */

import fs from 'fs'
import path from 'path'
import {
  OVERLAY_GRAPH_REGION_PRESET_IDS,
  normaliseOverlayGraphRegionPreset,
  type OverlayGraphRegionPresetId,
} from '../framework/geopng/types.ts'
import { getPrimaryCityName } from '../framework/stadester/city_name_framework.ts'
import { UfDate } from '../framework/utils/uf_date.ts'
import { loadAndParseLayers } from './layer_parser.ts'
import {
  buildYearFileMap,
  decodeSubadminGeometry,
  decodeTripleRaster4kTo2k,
  getCitiesCachePath,
  getPolityCachePath,
  initPolityAccumulator,
  internString,
  isMilitaryOccupation,
  loadOverlayGraphPrebakeSettings,
  resolvePolityHexColour,
  sumSpansTripleCached,
  writeGzipJsonAtomic,
  type CompiledRasterFrame,
  type OverlayGraphPrebakeSettings,
  type PolityAccumulatorState,
} from './overlay_graph_compiler.ts'
import { compileFastBinaryCitiesRegional } from './overlay_graph_cities_fast.ts'
import type {
  OverlayGraphCacheBorderMode,
  OverlayGraphCityCache,
  OverlayGraphCityFrame,
  OverlayGraphContinentSeries,
  OverlayGraphPolityCache,
  OverlayGraphPolityEntity,
  OverlayGraphPolityFrame,
  OverlayGraphWorldTotalsCache,
} from './overlay_graph_cache_types.ts'
import {
  buildRegionalRasterMask,
  clipSpansToRegionMask,
  getRegionalPresetDefinition,
  isCoordInRegionMask,
  type CompiledRegionalRasterMask,
  type RegionalPresetServerDefinition,
} from './overlay_graph_region_mask.ts'
import {
  compileRegionalOverlayPyramidsAsync,
  compileRegionalOverlaySectorsAsync,
} from './overlay_graph_regional_extra_compiler.ts'
import { getWorldTotalsCachePath } from './overlay_graph_world_totals_compiler.ts'
import { computePackedScanlineSpans } from './raster_scanline.ts'
import { StadesterService } from './stadester_service.ts'

export {
  compileRegionalOverlayPyramidsAsync,
  compileRegionalOverlaySectorsAsync,
}

export interface CompileRegionalOverlayOptions {
  borders?: OverlayGraphCacheBorderMode[]
  cities_only?: boolean
  config_dir?: string
  polities_only?: boolean
  pyramids_only?: boolean
  regions?: OverlayGraphRegionPresetId[]
  sectors_only?: boolean
  stadester_dataset?: string
  totals_only?: boolean
}

interface CachedClippedSpans {
  clipped_spans: Int32Array
  inside_area_km2: number
  inside_pixels: number
  total_pixels: number
}

interface RegionalPolityWriterState {
  border_mode: OverlayGraphCacheBorderMode
  clipped_by_gid: Map<number, CachedClippedSpans>
  entities: OverlayGraphPolityEntity[]
  entity_idx_by_atlas_eidx: Map<number, number>
  frames: OverlayGraphPolityFrame[]
  mask: CompiledRegionalRasterMask
  polity_years_set: Set<number>
  region_id: OverlayGraphRegionPresetId
  string_idx_map: Map<string, number>
  strings: string[]
  years: number[]
}

interface RegionalTotalsWriterState {
  gdp: number[]
  mask: CompiledRegionalRasterMask
  pop: number[]
  region_id: OverlayGraphRegionPresetId
  subregions: OverlayGraphContinentSeries[]
  years: number[]
}

let GRID_H = 1080
let GRID_W = 2160
let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')


/**
 * Compiles all requested statistical caches (polities, cities, regional totals, pyramids, sectors)
 * for one or more non-world regional presets, strictly refusing to modify `'world'`.
 *
 * @param {CompileRegionalOverlayOptions} [arg0_options]
 *
 * @returns {Promise<void>}
 */
export async function compileRegionalOverlayGraphAllAsync (
  arg0_options?: CompileRegionalOverlayOptions
): Promise<void> {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : {}
  let borders: OverlayGraphCacheBorderMode[] = (options.borders && options.borders.length > 0)
    ? options.borders
    : ['defacto', 'dejure']
  let config_dir = options.config_dir || path.join(PROJECT_ROOT, 'common')
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let stadester_dataset = (options.stadester_dataset || settings.defaultStadesterDataset || 'stadester_2.0').trim()
  let target_regions = resolveTargetRegionIds(options.regions)

  //Guard clauses
  if (target_regions.length === 0) {
    console.error('[OverlayGraphRegionalCompiler] No non-world regional presets selected.')
    return
  }

  //Declare local instance variables
  let t0 = Date.now()

  //Function body
  console.log(`[OverlayGraphRegionalCompiler] Compiling regional presets: [${target_regions.join(', ')}]`)

  if (options.cities_only) {
    compileRegionalOverlayCities(target_regions, stadester_dataset, config_dir)
  } else if (options.pyramids_only) {
    await compileRegionalOverlayPyramidsAsync(target_regions, borders, config_dir)
  } else if (options.sectors_only) {
    await compileRegionalOverlaySectorsAsync(target_regions, borders, config_dir)
  } else if (options.polities_only || options.totals_only) {
    compileRegionalPolitiesAndTotals(target_regions, borders, config_dir, {
      compile_polities: !options.totals_only,
      compile_totals: true,
    })
  } else {
    compileRegionalPolitiesAndTotals(target_regions, borders, config_dir, {
      compile_polities: true,
      compile_totals: true,
    })
    compileRegionalOverlayCities(target_regions, stadester_dataset, config_dir)
    await compileRegionalOverlayPyramidsAsync(target_regions, borders, config_dir)
    await compileRegionalOverlaySectorsAsync(target_regions, borders, config_dir)
  }

  console.log(`[OverlayGraphRegionalCompiler] Completed [${target_regions.join(', ')}] in ${((Date.now() - t0)/1000).toFixed(1)}s.`)
}


/**
 * Compiles Top-N regional Stadestér city timelines for one or more non-world presets in a single pass.
 *
 * @param {OverlayGraphRegionPresetId[]} arg0_regions
 * @param {string} [arg1_dataset='stadester_2.0']
 * @param {string} [arg2_config_dir]
 *
 * @returns {void}
 */
export function compileRegionalOverlayCities (
  arg0_regions: OverlayGraphRegionPresetId[],
  arg1_dataset?: string,
  arg2_config_dir?: string
): void {
  //Convert from parameters
  let config_dir = arg2_config_dir || path.join(PROJECT_ROOT, 'common')
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let dataset = (arg1_dataset || settings.defaultStadesterDataset || 'stadester_2.0').trim()
  let target_regions = resolveTargetRegionIds(arg0_regions)

  //Guard clauses
  if (target_regions.length === 0)
    return

  //Declare local instance variables
  let max_cities = Math.max(20, Math.min(100, Math.round(settings.maxCitiesPerYear || 60)))
  let start_ms = Date.now()
  let union_years_set = new Set<number>()
  let writers: Array<{
    frames: OverlayGraphCityFrame[]
    key_idx_map: Map<string, number>
    keys: string[]
    mask: CompiledRegionalRasterMask
    name_idx_map: Map<string, number>
    names: string[]
    region_id: OverlayGraphRegionPresetId
    region_idx_map: Map<string, number>
    regions: string[]
    year_set: Set<number>
    years: number[]
  }> = []

  //Function body
  for (let i = 0; i < target_regions.length; i++) {
    let rid = target_regions[i]
    let def = getRegionalPresetDefinition(rid, config_dir)
    let mask = buildRegionalRasterMask(rid, GRID_W, GRID_H, config_dir)
    if (!def || !mask)
      continue
    let grid = buildRegionalTimelineYearGrids(settings, def, [], null)
    let yr_set = new Set<number>(grid.city_years)
    for (let y = 0; y < grid.city_years.length; y++)
      union_years_set.add(grid.city_years[y])
    writers.push({
      frames: [],
      key_idx_map: new Map(),
      keys: [],
      mask,
      name_idx_map: new Map(),
      names: [],
      region_id: rid,
      region_idx_map: new Map(),
      regions: [],
      year_set: yr_set,
      years: [],
    })
  }

  let union_years = Array.from(union_years_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  console.log(`[OverlayGraphRegionalCompiler] Compiling regional cities (${dataset}) for ${writers.length} preset(s) across ${union_years.length} years...`)

  let used_fast_binary = compileFastBinaryCitiesRegional(dataset, union_years, max_cities, writers)
  if (!used_fast_binary) {
    for (let i = 0; i < union_years.length; i++) {
      let yr = union_years[i]
      let all_cities = StadesterService.getCitiesAtYear(dataset, yr, {
        max_cities: 250000,
        min_pop: 0.01,
        preserve_capitals: false,
      })

      for (let w_idx = 0; w_idx < writers.length; w_idx++) {
        let writer = writers[w_idx]
        if (!writer.year_set.has(yr))
          continue

        let fk: number[] = []
        let fn: number[] = []
        let fp: number[] = []
        let fr: number[] = []
        let count = 0

        for (let x = 0; x < all_cities.length && count < max_cities; x++) {
          let c = all_cities[x]
          if (!c.coords || c.coords.length < 2)
            continue
          if (!isCoordInRegionMask(c.coords[0], c.coords[1], writer.mask))
            continue
          let pop_num = Math.round(Number(c.population || 0))
          if (pop_num <= 0)
            continue

          let key_str = String(c.key || c.id || c.name || '').trim()
          let primary_name = getPrimaryCityName(String(c.name || key_str).trim(), pop_num)
          let name_str = String(primary_name || key_str).trim()
          let region_str = String(c.region || '').trim()

          let k_idx = internString(writer.key_idx_map, writer.keys, key_str)
          let n_idx = internString(writer.name_idx_map, writer.names, name_str)
          let r_idx = region_str ? internString(writer.region_idx_map, writer.regions, region_str) : -1

          fk.push(k_idx)
          fn.push(n_idx)
          fp.push(pop_num)
          fr.push(r_idx)
          count++
        }

        writer.years.push(yr)
        writer.frames.push({ k: fk, n: fn, p: fp, r: fr })
      }

      StadesterService.clearStadesterQueryCaches(dataset)

      if ((i + 1)%500 === 0 || i === union_years.length - 1)
        console.log(`[OverlayGraphRegionalCompiler] Cities ${i + 1}/${union_years.length} (yr=${yr}) (${((Date.now() - start_ms)/1000).toFixed(1)}s)`)
    }
  }

  for (let w_idx = 0; w_idx < writers.length; w_idx++) {
    let writer = writers[w_idx]
    let payload: OverlayGraphCityCache = {
      compiled_at: new Date().toISOString(),
      dataset,
      frames: writer.frames,
      keys: writer.keys,
      max_cities_per_year: max_cities,
      names: writer.names,
      region_preset: writer.region_id,
      regions: writer.regions,
      version: 1,
      years: writer.years,
    }
    let out_path = getCitiesCachePath(dataset, writer.region_id)
    writeGzipJsonAtomic(out_path, payload)
    console.log(
      `[OverlayGraphRegionalCompiler] Wrote ${writer.region_id}/${path.basename(out_path)} ` +
      `(${(fs.statSync(out_path).size/1024).toFixed(1)} KiB, ${writer.keys.length} cities, ${writer.years.length} years).`
    )
  }
}


/**
 * Compiles regional polity caches (`defacto`/`dejure`) and regional + subregional raster totals
 * (`overlay_graph_world_totals.json.gz`) in ONE shared chronological 4K GeoPNG pass.
 *
 * @param {OverlayGraphRegionPresetId[]} arg0_regions
 * @param {OverlayGraphCacheBorderMode[]} arg1_border_modes
 * @param {string} [arg2_config_dir]
 * @param {{ compile_polities?: boolean; compile_totals?: boolean }} [arg3_flags]
 *
 * @returns {void}
 */
export function compileRegionalPolitiesAndTotals (
  arg0_regions: OverlayGraphRegionPresetId[],
  arg1_border_modes: OverlayGraphCacheBorderMode[],
  arg2_config_dir?: string,
  arg3_flags?: { compile_polities?: boolean; compile_totals?: boolean }
): void {
  //Convert from parameters
  let border_modes: OverlayGraphCacheBorderMode[] = (arg1_border_modes && arg1_border_modes.length > 0)
    ? arg1_border_modes
    : ['defacto', 'dejure']
  let compile_polities = arg3_flags?.compile_polities !== false
  let compile_totals = arg3_flags?.compile_totals !== false
  let config_dir = arg2_config_dir || path.join(PROJECT_ROOT, 'common')
  let target_regions = resolveTargetRegionIds(arg0_regions)

  //Guard clauses
  if (target_regions.length === 0)
    return

  //Declare local instance variables
  let registry = loadAndParseLayers(config_dir)
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let start_ms = Date.now()

  let gdp_layer = registry.layers[settings.rasterLayers.gdp]
  let gini_layer = registry.layers[settings.rasterLayers.gini]
  let pop_layer = registry.layers[settings.rasterLayers.population]

  if (!gdp_layer || !pop_layer || !gini_layer) {
    console.error('[OverlayGraphRegionalCompiler] Required raster layers (GDP_PPP, population_total, gini) missing.')
    return
  }

  let gdp_map = buildYearFileMap(gdp_layer, registry.file_cache)
  let gini_map = buildYearFileMap(gini_layer, registry.file_cache)
  let pop_map = buildYearFileMap(pop_layer, registry.file_cache)

  let all_raster_years_set = new Set<number>()
  gdp_map.forEach((_arg0_fp, arg1_yr) => all_raster_years_set.add(arg1_yr))
  pop_map.forEach((_arg0_fp, arg1_yr) => all_raster_years_set.add(arg1_yr))
  let all_raster_years = Array.from(all_raster_years_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  let polity_raster_years = Array.from(gdp_map.keys())
    .filter((arg0_y) => pop_map.has(arg0_y))
    .sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  if (polity_raster_years.length === 0) {
    console.error('[OverlayGraphRegionalCompiler] No overlapping GDP_PPP and population_total raster keyframes.')
    return
  }

  //Function body
  let shared_accs: PolityAccumulatorState[] = []
  if (compile_polities) {
    for (let i = 0; i < border_modes.length; i++) {
      let acc = initPolityAccumulator(border_modes[i], settings.lodLevel)
      if (acc)
        shared_accs.push(acc)
    }
  }

  let masks_by_region = new Map<OverlayGraphRegionPresetId, CompiledRegionalRasterMask>()
  let polity_writers: RegionalPolityWriterState[] = []
  let totals_writers: RegionalTotalsWriterState[] = []
  let union_eval_years_set = new Set<number>()

  if (compile_totals) {
    for (let i = 0; i < all_raster_years.length; i++)
      union_eval_years_set.add(all_raster_years[i])
  }

  for (let i = 0; i < target_regions.length; i++) {
    let rid = target_regions[i]
    let def = getRegionalPresetDefinition(rid, config_dir)
    let mask = buildRegionalRasterMask(rid, GRID_W, GRID_H, config_dir)
    if (!def || !mask)
      continue
    masks_by_region.set(rid, mask)

    if (compile_totals) {
      totals_writers.push({
        gdp: [],
        mask,
        pop: [],
        region_id: rid,
        subregions: mask.subregions.map((arg0_s) => ({
          c: arg0_s.colour,
          g: [],
          i: [],
          id: arg0_s.id,
          n: arg0_s.name,
          p: [],
        })),
        years: [],
      })
    }

    if (compile_polities) {
      let atlas_ref = shared_accs.find((arg0_a) => arg0_a.border_mode === 'defacto') || shared_accs[0] || null
      let grid = buildRegionalTimelineYearGrids(settings, def, polity_raster_years, atlas_ref)
      let py_set = new Set<number>(grid.polity_years)
      for (let y = 0; y < grid.polity_years.length; y++)
        union_eval_years_set.add(grid.polity_years[y])

      for (let a = 0; a < shared_accs.length; a++) {
        polity_writers.push({
          border_mode: shared_accs[a].border_mode,
          clipped_by_gid: new Map(),
          entities: [],
          entity_idx_by_atlas_eidx: new Map(),
          frames: [],
          mask,
          polity_years_set: py_set,
          region_id: rid,
          string_idx_map: new Map(),
          strings: [],
          years: [],
        })
      }
    }
  }

  let union_eval_years = Array.from(union_eval_years_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  console.log(
    `[OverlayGraphRegionalCompiler] Sweeping ${union_eval_years.length} timeline years across ` +
    `${masks_by_region.size} region(s) and ${shared_accs.length} border mode(s) at ${GRID_W}x${GRID_H}...`
  )

  let prev_frame: CompiledRasterFrame | null = null
  let next_frame: CompiledRasterFrame | null = null
  let rk_cursor = 0

  let loadRasterKeyframe = (arg0_year: number): CompiledRasterFrame => {
    if (prev_frame && prev_frame.year === arg0_year)
      return prev_frame
    if (next_frame && next_frame.year === arg0_year)
      return next_frame
    return decodeTripleRaster4kTo2k(
      arg0_year,
      gdp_map.get(arg0_year) || null,
      pop_map.get(arg0_year) || null,
      gini_map.get(arg0_year) || null
    )
  }

  let writers_by_bm = new Map<OverlayGraphCacheBorderMode, RegionalPolityWriterState[]>()
  for (let i = 0; i < polity_writers.length; i++) {
    let w = polity_writers[i]
    let arr = writers_by_bm.get(w.border_mode)
    if (!arr) {
      arr = []
      writers_by_bm.set(w.border_mode, arr)
    }
    arr.push(w)
  }

  for (let y_idx = 0; y_idx < union_eval_years.length; y_idx++) {
    let yr = union_eval_years[y_idx]

    //1. Regional & subregional totals on exact raster keyframes
    if (compile_totals && all_raster_years_set.has(yr)) {
      let exact_frame = loadRasterKeyframe(yr)
      prev_frame = exact_frame
      for (let t_idx = 0; t_idx < totals_writers.length; t_idx++)
        accumulateRegionalTotalsFrame(totals_writers[t_idx], yr, exact_frame)
    }

    //2. Regional polities for any region that requires year `yr`
    if (compile_polities && polity_writers.some((arg0_w) => arg0_w.polity_years_set.has(yr))) {
      for (; rk_cursor + 1 < polity_raster_years.length && polity_raster_years[rk_cursor + 1] <= yr;)
        rk_cursor++

      let y0 = polity_raster_years[rk_cursor]
      let y1 = (rk_cursor + 1 < polity_raster_years.length) ? polity_raster_years[rk_cursor + 1] : y0

      let frame_a: CompiledRasterFrame
      let frame_b: CompiledRasterFrame | null = null
      let blend_t = 0

      if (yr <= y0 || y0 === y1) {
        frame_a = loadRasterKeyframe(y0)
        prev_frame = frame_a
      } else if (yr >= y1) {
        frame_a = loadRasterKeyframe(y1)
        prev_frame = frame_a
      } else {
        frame_a = loadRasterKeyframe(y0)
        prev_frame = frame_a
        frame_b = loadRasterKeyframe(y1)
        next_frame = frame_b
        blend_t = (yr - y0)/(y1 - y0)
      }

      let ts = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year: yr })
      for (let a = 0; a < shared_accs.length; a++) {
        let acc = shared_accs[a]
        let bm_writers = (writers_by_bm.get(acc.border_mode) || []).filter((arg0_w) => arg0_w.polity_years_set.has(yr))
        if (bm_writers.length === 0)
          continue
        evaluateRegionalPolitiesAtYear(acc, bm_writers, yr, ts, frame_a, frame_b, blend_t, settings)
      }
    }

    if ((y_idx + 1)%250 === 0 || y_idx === union_eval_years.length - 1) {
      console.log(
        `[OverlayGraphRegionalCompiler] Polities & Totals ${y_idx + 1}/${union_eval_years.length} ` +
        `(yr=${yr}) (${((Date.now() - start_ms)/1000).toFixed(1)}s)`
      )
    }
  }

  //Write all regional totals caches
  for (let i = 0; i < totals_writers.length; i++) {
    let tw = totals_writers[i]
    let payload: OverlayGraphWorldTotalsCache = {
      compiled_at: new Date().toISOString(),
      continents: tw.subregions,
      gdp: tw.gdp,
      pop: tw.pop,
      region_preset: tw.region_id,
      version: 2,
      years: tw.years,
    }
    let out_path = getWorldTotalsCachePath(tw.region_id)
    writeGzipJsonAtomic(out_path, payload)
    console.log(
      `[OverlayGraphRegionalCompiler] Wrote ${tw.region_id}/${path.basename(out_path)} ` +
      `(${(fs.statSync(out_path).size/1024).toFixed(1)} KiB, ${tw.years.length} years).`
    )
  }

  //Write all regional polity caches
  for (let i = 0; i < polity_writers.length; i++) {
    let pw = polity_writers[i]
    let payload: OverlayGraphPolityCache = {
      border_mode: pw.border_mode,
      compiled_at: new Date().toISOString(),
      entities: pw.entities,
      frames: pw.frames,
      military_occupations_excluded: true,
      raster_grid: [GRID_W, GRID_H],
      region_preset: pw.region_id,
      strings: pw.strings,
      version: 1,
      years: pw.years,
    }
    let out_path = getPolityCachePath(pw.border_mode, pw.region_id)
    writeGzipJsonAtomic(out_path, payload)
    console.log(
      `[OverlayGraphRegionalCompiler] Wrote ${pw.region_id}/${path.basename(out_path)} ` +
      `(${(fs.statSync(out_path).size/1024).toFixed(1)} KiB, ${pw.entities.length} entities, ${pw.years.length} years).`
    )
  }
}


/**
 * Identifies negligible cross-border LOD polygon jitter slivers while preserving genuine exclaves
 * and small sovereign city-states located inside the region.
 *
 * @param {number} arg0_inside_pixels
 * @param {number} arg1_total_pixels
 * @param {number} arg2_inside_area_km2
 * @param {number} arg3_inside_pop
 *
 * @returns {boolean}
 */
export function isBorderJitterSliver (
  arg0_inside_pixels: number,
  arg1_total_pixels: number,
  arg2_inside_area_km2: number,
  arg3_inside_pop: number
): boolean {
  //Convert from parameters
  let inside_area = arg2_inside_area_km2
  let inside_pix = arg0_inside_pixels
  let inside_pop = arg3_inside_pop
  let total_pix = arg1_total_pixels

  //Guard clauses
  if (total_pix <= 0 || inside_pix <= 0)
    return true

  //Declare local instance variables
  let frac = inside_pix/total_pix

  //Return statement
  return frac < 0.008 && inside_area < 2500 && inside_pop < 5000
}


/**
 * Resolves a validated deduplicated list of non-world regional preset IDs.
 *
 * @param {OverlayGraphRegionPresetId[] | undefined} arg0_regions
 *
 * @returns {OverlayGraphRegionPresetId[]}
 */
export function resolveTargetRegionIds (
  arg0_regions?: OverlayGraphRegionPresetId[]
): OverlayGraphRegionPresetId[] {
  //Convert from parameters
  let raw_list = (Array.isArray(arg0_regions) && arg0_regions.length > 0)
    ? arg0_regions
    : OVERLAY_GRAPH_REGION_PRESET_IDS.filter((arg0_id) => arg0_id !== 'world')

  //Declare local instance variables
  let out: OverlayGraphRegionPresetId[] = []
  let seen = new Set<string>()

  //Function body
  for (let i = 0; i < raw_list.length; i++) {
    let norm = normaliseOverlayGraphRegionPreset(raw_list[i])
    if (norm === 'world' || seen.has(norm))
      continue
    seen.add(norm)
    out.push(norm)
  }

  //Return statement
  return out
}


/**
 * Accumulates regional totals and subregion GDP, population, and 4K pop-weighted Gini from a 2K conservative frame.
 *
 * @param {RegionalTotalsWriterState} arg0_writer
 * @param {number} arg1_year
 * @param {CompiledRasterFrame} arg2_frame
 *
 * @returns {void}
 */
function accumulateRegionalTotalsFrame (
  arg0_writer: RegionalTotalsWriterState,
  arg1_year: number,
  arg2_frame: CompiledRasterFrame
): void {
  //Convert from parameters
  let frame = arg2_frame
  let writer = arg0_writer
  let year = arg1_year

  //Declare local instance variables
  let gdp = frame.gdp
  let gini_pop = frame.gini_pop
  let grid = writer.mask.grid
  let pop = frame.pop
  let pop_wg = frame.pop_w_gini
  let spans = writer.mask.packed_spans
  let sub_count = writer.subregions.length
  let sub_gdp = new Float64Array(sub_count)
  let sub_gp = new Float64Array(sub_count)
  let sub_pop = new Float64Array(sub_count)
  let sub_pwg = new Float64Array(sub_count)
  let total_gdp = 0
  let total_pop = 0
  let w = writer.mask.width

  //Function body
  for (let i = 0; i < spans.length; i += 3) {
    let row_off = spans[i]*w
    let c0 = spans[i + 1]
    let c1 = spans[i + 2]
    for (let c = c0; c <= c1; c++) {
      let idx = row_off + c
      let sid = grid[idx]
      if (sid < 0 || sid >= sub_count)
        continue
      let gv = gdp[idx]
      let pv = pop[idx]
      if (gv > 0) {
        total_gdp += gv
        sub_gdp[sid] += gv
      }
      if (pv > 0) {
        total_pop += pv
        sub_pop[sid] += pv
        let pwg = pop_wg[idx]
        if (pwg > 0) {
          sub_gp[sid] += gini_pop[idx]
          sub_pwg[sid] += pwg
        }
      }
    }
  }

  writer.years.push(year)
  writer.gdp.push(Math.round(total_gdp))
  writer.pop.push(Math.round(total_pop))

  for (let s = 0; s < sub_count; s++) {
    let ser = writer.subregions[s]
    ser.g.push(Math.round(sub_gdp[s]))
    ser.p.push(Math.round(sub_pop[s]))
    let gini_pct = sub_pwg[s] > 0
      ? Math.round((sub_gp[s]/sub_pwg[s])*10000)/100
      : -1
    ser.i.push(gini_pct)
  }
}


/**
 * Builds sorted deduplicated city and polity timeline grids for a regional preset,
 * merging standard global segments, regional extra density segments, and optional Atlas keyframes.
 *
 * @param {OverlayGraphPrebakeSettings} arg0_settings
 * @param {RegionalPresetServerDefinition} arg1_def
 * @param {number[]} arg2_raster_years
 * @param {PolityAccumulatorState | null} arg3_atlas_acc
 *
 * @returns {{ city_years: number[]; polity_years: number[] }}
 */
function buildRegionalTimelineYearGrids (
  arg0_settings: OverlayGraphPrebakeSettings,
  arg1_def: RegionalPresetServerDefinition,
  arg2_raster_years: number[],
  arg3_atlas_acc: PolityAccumulatorState | null
): { city_years: number[]; polity_years: number[] } {
  //Convert from parameters
  let atlas_acc = arg3_atlas_acc
  let def = arg1_def
  let raster_years = arg2_raster_years
  let settings = arg0_settings

  //Declare local instance variables
  let city_set = new Set<number>()
  let polity_set = new Set<number>()
  let segments = [
    ...settings.timelineSegments,
    ...(Array.isArray(def.extraTimelineSegments) ? def.extraTimelineSegments : []),
  ]

  //Function body
  for (let i = 0; i < segments.length; i++) {
    let seg = segments[i]
    let step = Math.max(1, Math.round(seg.step))
    for (let y = seg.start; y <= seg.end; y += step) {
      let yr = y === 0 ? 1 : y
      city_set.add(yr)
      if (!seg.citiesOnly)
        polity_set.add(yr)
    }
    let end_yr = seg.end === 0 ? 1 : seg.end
    city_set.add(end_yr)
    if (!seg.citiesOnly)
      polity_set.add(end_yr)
  }

  let min_polity_yr = Math.min(...Array.from(polity_set))
  let max_polity_yr = Math.max(...Array.from(polity_set))
  for (let i = 0; i < raster_years.length; i++) {
    let ry = raster_years[i]
    if (ry >= min_polity_yr && ry <= max_polity_yr) {
      polity_set.add(ry)
      city_set.add(ry)
    }
  }

  if (atlas_acc && Array.isArray(def.includeAtlasKeyframesRange) && def.includeAtlasKeyframesRange.length === 2) {
    let [r_start, r_end] = def.includeAtlasKeyframesRange
    let lvl = atlas_acc.lvl
    let ts_start = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year: r_start })
    let ts_end = UfDate.getTimestamp({ day: 31, hour: 23, minute: 59, month: 12, year: r_end })
    for (let k = 0; k < lvl.kf_start_ts.length; k++) {
      let kts = lvl.kf_start_ts[k]
      if (kts < ts_start || kts > ts_end)
        continue
      let d = UfDate.convertTimestampToDate(kts)
      if (d && Number.isFinite(d.year) && d.year !== 0 && d.year >= r_start && d.year <= r_end) {
        polity_set.add(d.year)
        city_set.add(d.year)
      }
    }
  }

  //Return statement
  return {
    city_years: Array.from(city_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b),
    polity_years: Array.from(polity_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b),
  }
}


/**
 * Evaluates all active non-military-occupation polities once at `arg3_ts` and writes
 * region-clipped statistics into every target regional writer for this border mode.
 *
 * @param {PolityAccumulatorState} arg0_acc
 * @param {RegionalPolityWriterState[]} arg1_writers
 * @param {number} arg2_year
 * @param {number} arg3_ts
 * @param {CompiledRasterFrame} arg4_frame_a
 * @param {CompiledRasterFrame | null} arg5_frame_b
 * @param {number} arg6_blend_t
 * @param {OverlayGraphPrebakeSettings} arg7_settings
 *
 * @returns {void}
 */
function evaluateRegionalPolitiesAtYear (
  arg0_acc: PolityAccumulatorState,
  arg1_writers: RegionalPolityWriterState[],
  arg2_year: number,
  arg3_ts: number,
  arg4_frame_a: CompiledRasterFrame,
  arg5_frame_b: CompiledRasterFrame | null,
  arg6_blend_t: number,
  arg7_settings: OverlayGraphPrebakeSettings
): void {
  //Convert from parameters
  let acc = arg0_acc
  let blend_t = arg6_blend_t
  let frame_a = arg4_frame_a
  let frame_b = arg5_frame_b
  let settings = arg7_settings
  let ts = arg3_ts
  let writers = arg1_writers
  let year = arg2_year

  //Declare local instance variables
  let lvl = acc.lvl
  let n_ent = lvl.ent_count
  let str_bytes = lvl.str_bytes
  let str_offs = lvl.str_offsets

  let per_writer = writers.map(() => ({
    a_arr: [] as number[],
    c_overrides: {} as Record<string, number>,
    e_arr: [] as number[],
    g_arr: [] as number[],
    has_c: false,
    has_n: false,
    i_arr: [] as number[],
    n_overrides: {} as Record<string, number>,
    p_arr: [] as number[],
  }))

  //Function body
  for (let eidx = 0; eidx < n_ent; eidx++) {
    if (ts < lvl.ent_start_ts[eidx] || ts >= lvl.ent_end_ts[eidx])
      continue

    let kf0 = lvl.ent_kf_start[eidx]
    let kf1 = lvl.ent_kf_start[eidx + 1]
    let active_k = -1
    for (let k = kf1 - 1; k >= kf0; k--) {
      if (lvl.kf_start_ts[k] <= ts) {
        active_k = k
        break
      }
    }
    if (active_k === -1)
      continue

    let gid = lvl.kf_geom_idx[active_k]
    if (gid < 0)
      continue

    let n_si = lvl.kf_name_str_idx[active_k]
    let name = str_bytes.toString('utf8', str_offs[n_si], str_offs[n_si + 1]).trim()
    let sym_si = lvl.kf_sym_str_idx[active_k]
    let raw_sym = str_bytes.toString('utf8', str_offs[sym_si], str_offs[sym_si + 1])

    let control_type = ''
    let prop_fill = ''
    if (raw_sym) {
      let lower_raw = raw_sym.toLowerCase()
      if (lower_raw.includes('military occupation')) {
        try {
          let parsed_m = JSON.parse(raw_sym)
          control_type = String(parsed_m?.properties?.control_type || '')
          prop_fill = String(parsed_m?.properties?.polygonFill || parsed_m?.properties?.color || '')
        } catch {
          control_type = 'Military Occupation'
        }
      } else if (lvl.kf_fill_rgba[active_k] === 0 && lower_raw.includes('polygonfill')) {
        try {
          let parsed_m = JSON.parse(raw_sym)
          prop_fill = String(parsed_m?.properties?.polygonFill || parsed_m?.properties?.color || '')
        } catch {}
      }
    }

    if (isMilitaryOccupation(control_type, name))
      continue

    let spans = acc.spans_by_gid.get(gid)
    if (!spans) {
      let geom = decodeSubadminGeometry(acc, gid)
      spans = geom ? computePackedScanlineSpans(geom, GRID_W, GRID_H) : new Int32Array(0)
      acc.spans_by_gid.set(gid, spans)
    }
    if (spans.length === 0)
      continue

    let id_si = lvl.ent_id_str_idx[eidx]
    let eid_str = str_bytes.toString('utf8', str_offs[id_si], str_offs[id_si + 1])
    let display_name = name || eid_str
    let fill_hex = resolvePolityHexColour(lvl.kf_fill_rgba[active_k], prop_fill, display_name)

    for (let w_idx = 0; w_idx < writers.length; w_idx++) {
      let writer = writers[w_idx]
      let clipped = writer.clipped_by_gid.get(gid)
      if (!clipped) {
        clipped = clipSpansToRegionMask(spans, writer.mask)
        writer.clipped_by_gid.set(gid, clipped)
      }
      if (clipped.inside_pixels === 0)
        continue

      let sums = sumSpansTripleCached(`${writer.region_id}:${acc.border_mode}:${gid}`, clipped.clipped_spans, frame_a, frame_b, blend_t)
      if (isBorderJitterSliver(clipped.inside_pixels, clipped.total_pixels, clipped.inside_area_km2, sums.pop))
        continue

      let is_entirely_inside = clipped.inside_pixels === clipped.total_pixels
      if (
        sums.gdp <= settings.minPolityGdp &&
        sums.pop < settings.minPolityPop &&
        clipped.inside_area_km2 < 500 &&
        !is_entirely_inside
      )
        continue

      let buf = per_writer[w_idx]
      let ent_idx = writer.entity_idx_by_atlas_eidx.get(eidx)
      if (ent_idx === undefined) {
        ent_idx = writer.entities.length
        writer.entities.push({ c: fill_hex, id: eid_str, n: display_name })
        writer.entity_idx_by_atlas_eidx.set(eidx, ent_idx)
      } else {
        let ent_rec = writer.entities[ent_idx]
        let row_idx = buf.e_arr.length
        if (display_name && display_name !== ent_rec.n) {
          buf.n_overrides[String(row_idx)] = internString(writer.string_idx_map, writer.strings, display_name)
          buf.has_n = true
        }
        if (fill_hex && fill_hex !== ent_rec.c) {
          buf.c_overrides[String(row_idx)] = internString(writer.string_idx_map, writer.strings, fill_hex)
          buf.has_c = true
        }
      }

      let gini_pct = sums.pop_w_gini > 0
        ? Math.round((sums.gini_pop/sums.pop_w_gini)*10000)/100
        : -1

      buf.a_arr.push(clipped.inside_area_km2)
      buf.e_arr.push(ent_idx)
      buf.g_arr.push(Math.round(sums.gdp))
      buf.i_arr.push(gini_pct)
      buf.p_arr.push(Math.round(sums.pop))
    }
  }

  for (let w_idx = 0; w_idx < writers.length; w_idx++) {
    let writer = writers[w_idx]
    let buf = per_writer[w_idx]
    let frame: OverlayGraphPolityFrame = {
      a: buf.a_arr,
      e: buf.e_arr,
      g: buf.g_arr,
      i: buf.i_arr,
      p: buf.p_arr,
    }
    if (buf.has_n) frame.n = buf.n_overrides
    if (buf.has_c) frame.c = buf.c_overrides
    writer.years.push(year)
    writer.frames.push(frame)
  }
}
