/**
 * Shared-I/O regional prebake compiler for extended Overlay Graph charts:
 * Population Pyramids (`overlay_graph_pyramids_<mode>.json.gz`) and
 * Sectoral Breakdown (`overlay_graph_sectors_<mode>.json.gz`).
 *
 * Strictly protects `'world'` caches from modification and sweeps existing `.dvcube`
 * files once across all target non-world regional presets.
 *
 * @module core/server/overlay_graph_regional_extra_compiler
 */

import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { type OverlayGraphRegionPresetId } from '../framework/geopng/types.ts'
import { UfDate } from '../framework/utils/uf_date.ts'
import {
  buildTimelineYearGrids,
  decodeSubadminGeometry,
  getPolityCachePath,
  initPolityAccumulator,
  internString,
  isMilitaryOccupation,
  loadOverlayGraphPrebakeSettings,
  resolvePolityHexColour,
  writeGzipJsonAtomic,
  type PolityAccumulatorState,
} from './overlay_graph_compiler.ts'
import type {
  OverlayGraphCacheBorderMode,
  OverlayGraphPolityCache,
  OverlayGraphPolityEntity,
  OverlayGraphPyramidFrame,
  OverlayGraphPyramidsCache,
  OverlayGraphSectorFrame,
  OverlayGraphSectorsCache,
} from './overlay_graph_cache_types.ts'
import {
  buildCubeAnnualEvalYears,
  createSlidingCubeWindow,
  querySlidingCubeSpansCached,
} from './overlay_graph_cube_window.ts'
import { getPyramidsCachePath } from './overlay_graph_pyramids_compiler.ts'
import {
  buildRegionalRasterMask,
  clipSpansToRegionMask,
  type CompiledRegionalRasterMask,
} from './overlay_graph_region_mask.ts'
import {
  isBorderJitterSliver,
  resolveTargetRegionIds,
} from './overlay_graph_regional_compiler.ts'
import { getSectorsCachePath } from './overlay_graph_sectors_compiler.ts'
import {
  AGE_COHORTS,
  getAvailableDemographicYears,
  getAvailableSectorYears,
} from './raster_cube_service.ts'
import { computePackedScanlineSpans } from './raster_scanline.ts'

interface ClippedRegionalSpanEntry {
  clipped_spans: Int32Array
  inside_area_km2: number
  inside_pixels: number
  total_pixels: number
}

let MAX_PYRAMID_POLITIES_PER_YEAR = 15
let MAX_SECTOR_POLITIES_PER_YEAR = 15
let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')


/**
 * Compiles regional Population Pyramids caches (`overlay_graph_pyramids_<mode>.json.gz`) across
 * one or more non-world presets in a single pass through existing `.dvcube` files.
 *
 * @param {OverlayGraphRegionPresetId[]} arg0_regions
 * @param {OverlayGraphCacheBorderMode[]} [arg1_border_modes]
 * @param {string} [arg2_config_dir]
 *
 * @returns {Promise<void>}
 */
export async function compileRegionalOverlayPyramidsAsync (
  arg0_regions: OverlayGraphRegionPresetId[],
  arg1_border_modes?: OverlayGraphCacheBorderMode[],
  arg2_config_dir?: string
): Promise<void> {
  //Convert from parameters
  let border_modes: OverlayGraphCacheBorderMode[] = (arg1_border_modes && arg1_border_modes.length > 0)
    ? arg1_border_modes
    : ['defacto', 'dejure']
  let config_dir = arg2_config_dir || path.join(PROJECT_ROOT, 'common')
  let target_regions = resolveTargetRegionIds(arg0_regions)

  //Declare local instance variables
  let demo_years = getAvailableDemographicYears()
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let t0_all = Date.now()

  //Guard clauses
  if (target_regions.length === 0 || demo_years.length === 0)
    return

  //Function body
  let shared_accs: Array<{
    acc: PolityAccumulatorState
    border_mode: OverlayGraphCacheBorderMode
    spans_by_grid_and_gid: Map<string, Int32Array>
  }> = []
  for (let i = 0; i < border_modes.length; i++) {
    let acc = initPolityAccumulator(border_modes[i], settings.lodLevel)
    if (acc)
      shared_accs.push({ acc, border_mode: border_modes[i], spans_by_grid_and_gid: new Map() })
  }
  if (shared_accs.length === 0)
    return

  let mask_cache = new Map<string, CompiledRegionalRasterMask | null>()
  let getMaskForGrid = (arg0_rid: OverlayGraphRegionPresetId, arg1_w: number, arg2_h: number): CompiledRegionalRasterMask | null => {
    let key = `${arg0_rid}:${arg1_w}x${arg2_h}`
    if (!mask_cache.has(key))
      mask_cache.set(key, buildRegionalRasterMask(arg0_rid, arg1_w, arg2_h, config_dir))
    return mask_cache.get(key) || null
  }

  let writers: Array<{
    border_mode: OverlayGraphCacheBorderMode
    entities: OverlayGraphPolityEntity[]
    entity_idx_by_atlas_eidx: Map<number, number>
    frames: OverlayGraphPyramidFrame[]
    region_id: OverlayGraphRegionPresetId
    string_idx_map: Map<string, number>
    strings: string[]
    years: number[]
  }> = []

  for (let r = 0; r < target_regions.length; r++) {
    for (let m = 0; m < shared_accs.length; m++) {
      writers.push({
        border_mode: shared_accs[m].border_mode,
        entities: [],
        entity_idx_by_atlas_eidx: new Map(),
        frames: [],
        region_id: target_regions[r],
        string_idx_map: new Map(),
        strings: [],
        years: [],
      })
    }
  }

  let timeline = buildTimelineYearGrids(settings, demo_years)
  let eval_years = buildCubeAnnualEvalYears(demo_years, timeline.polity_years)
  let cube_window = createSlidingCubeWindow('demographics', demo_years, 36)
  let clip_cache = new Map<string, ClippedRegionalSpanEntry>()

  console.log(
    `[OverlayGraphRegionalCompiler] Compiling regional pyramids (${eval_years.length} annual years, ${demo_years.length} source cubes) ` +
    `for [${target_regions.join(', ')}] across [${shared_accs.map((arg0_a) => arg0_a.border_mode).join(', ')}]...`
  )

  for (let y_idx = 0; y_idx < eval_years.length; y_idx++) {
    let year = eval_years[y_idx]
    let bracket = await cube_window.bracketYearAsync(year)
    if (!bracket.slot_a)
      continue

    let slot_a = bracket.slot_a
    let slot_b = bracket.slot_b
    let blend_t = bracket.blend_t
    let cube_a = slot_a.cube
    let cube_b = slot_b ? slot_b.cube : null
    let same_grid = !cube_b || (cube_b.width === cube_a.width && cube_b.height === cube_a.height)
    let grid_prefix_a = `${cube_a.width}x${cube_a.height}:`
    let grid_prefix_b = cube_b ? `${cube_b.width}x${cube_b.height}:` : grid_prefix_a
    let ts = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year })

    let region_baseline = new Map<OverlayGraphRegionPresetId, { bps: number[]; mask_a: CompiledRegionalRasterMask; mask_b: CompiledRegionalRasterMask | null; total: number }>()
    for (let r = 0; r < target_regions.length; r++) {
      let rid = target_regions[r]
      let mask_a = getMaskForGrid(rid, cube_a.width, cube_a.height)
      if (!mask_a)
        continue
      let mask_b = (cube_b && !same_grid) ? getMaskForGrid(rid, cube_b.width, cube_b.height) : mask_a
      let sums = querySlidingCubeSpansCached(`__base:${rid}`, mask_a.packed_spans, mask_b ? mask_b.packed_spans : null, slot_a, slot_b, blend_t)
      let total = sumArray(sums)
      region_baseline.set(rid, {
        bps: encodeCohortBasisPoints(sums, total),
        mask_a,
        mask_b,
        total,
      })
    }

    for (let m = 0; m < shared_accs.length; m++) {
      let shared = shared_accs[m]
      let acc = shared.acc
      let active_pols = extractActivePolitiesForCube(acc, ts, cube_a.width, cube_a.height, grid_prefix_a, shared.spans_by_grid_and_gid)

      for (let w_idx = 0; w_idx < writers.length; w_idx++) {
        let writer = writers[w_idx]
        if (writer.border_mode !== shared.border_mode)
          continue
        let base = region_baseline.get(writer.region_id)
        if (!base)
          continue

        let candidates: Array<{
          bps: number[]
          eid_str: string
          eidx: number
          fill_hex: string
          name: string
          total_pop: number
        }> = []

        for (let p = 0; p < active_pols.length; p++) {
          let pol = active_pols[p]
          let clip_key_a = `${writer.region_id}:${shared.border_mode}:${grid_prefix_a}${pol.gid}`
          let clipped_a = clip_cache.get(clip_key_a)
          if (!clipped_a) {
            clipped_a = clipSpansToRegionMask(pol.spans, base.mask_a)
            clip_cache.set(clip_key_a, clipped_a)
          }
          if (clipped_a.inside_pixels === 0)
            continue

          let clipped_spans_b: Int32Array | null = clipped_a.clipped_spans
          if (cube_b && !same_grid && base.mask_b) {
            let clip_key_b = `${writer.region_id}:${shared.border_mode}:${grid_prefix_b}${pol.gid}`
            let clipped_b = clip_cache.get(clip_key_b)
            if (!clipped_b) {
              let sp_b_key = `${grid_prefix_b}${pol.gid}`
              let sp_b = shared.spans_by_grid_and_gid.get(sp_b_key)
              if (!sp_b) {
                let geom = decodeSubadminGeometry(acc, pol.gid)
                sp_b = geom ? computePackedScanlineSpans(geom, cube_b.width, cube_b.height) : new Int32Array(0)
                shared.spans_by_grid_and_gid.set(sp_b_key, sp_b)
              }
              clipped_b = clipSpansToRegionMask(sp_b, base.mask_b)
              clip_cache.set(clip_key_b, clipped_b)
            }
            clipped_spans_b = clipped_b.clipped_spans
          }

          let sums = querySlidingCubeSpansCached(`${writer.region_id}:${shared.border_mode}:${pol.gid}`, clipped_a.clipped_spans, clipped_spans_b, slot_a, slot_b, blend_t)
          let total_pop = sumArray(sums)
          if (isBorderJitterSliver(clipped_a.inside_pixels, clipped_a.total_pixels, clipped_a.inside_area_km2, total_pop))
            continue
          if (total_pop < settings.minPolityPop)
            continue

          candidates.push({
            bps: encodeCohortBasisPoints(sums, total_pop),
            eid_str: pol.eid_str,
            eidx: pol.eidx,
            fill_hex: pol.fill_hex,
            name: pol.name,
            total_pop,
          })
        }

        candidates.sort((arg0_a, arg1_b) => arg1_b.total_pop - arg0_a.total_pop)
        let top = candidates.slice(0, MAX_PYRAMID_POLITIES_PER_YEAR)

        let c_overrides: Record<string, number> = {}
        let e_arr: number[] = []
        let has_c = false
        let has_n = false
        let n_overrides: Record<string, number> = {}
        let p_arr: number[] = []
        let s_arr: number[] = []

        for (let i = 0; i < top.length; i++) {
          let item = top[i]
          let ent_idx = writer.entity_idx_by_atlas_eidx.get(item.eidx)
          if (ent_idx === undefined) {
            ent_idx = writer.entities.length
            writer.entities.push({ c: item.fill_hex, id: item.eid_str, n: item.name })
            writer.entity_idx_by_atlas_eidx.set(item.eidx, ent_idx)
          } else {
            let ent_rec = writer.entities[ent_idx]
            if (item.name && item.name !== ent_rec.n) {
              n_overrides[String(i)] = internString(writer.string_idx_map, writer.strings, item.name)
              has_n = true
            }
            if (item.fill_hex && item.fill_hex !== ent_rec.c) {
              c_overrides[String(i)] = internString(writer.string_idx_map, writer.strings, item.fill_hex)
              has_c = true
            }
          }

          e_arr.push(ent_idx)
          p_arr.push(Math.round(item.total_pop))
          for (let k = 0; k < 36; k++)
            s_arr.push(item.bps[k] || 0)
        }

        let frame: OverlayGraphPyramidFrame = {
          e: e_arr,
          p: p_arr,
          s: s_arr,
          w: base.bps,
          wp: Math.round(base.total),
        }
        if (has_n) frame.n = n_overrides
        if (has_c) frame.c = c_overrides

        writer.years.push(year)
        writer.frames.push(frame)
      }
    }

    if ((y_idx + 1)%500 === 0 || y_idx === eval_years.length - 1) {
      console.log(
        `[OverlayGraphRegionalCompiler] Pyramids ${y_idx + 1}/${eval_years.length} ` +
        `(yr=${year}) (${((Date.now() - t0_all)/1000).toFixed(1)}s)`
      )
    }
  }

  for (let i = 0; i < writers.length; i++) {
    let w = writers[i]
    let payload: OverlayGraphPyramidsCache = {
      border_mode: w.border_mode,
      cohorts: [...AGE_COHORTS],
      compiled_at: new Date().toISOString(),
      entities: w.entities,
      frames: w.frames,
      max_polities_per_year: MAX_PYRAMID_POLITIES_PER_YEAR,
      region_preset: w.region_id,
      strings: w.strings,
      version: 1,
      years: w.years,
    }
    let out_path = getPyramidsCachePath(w.border_mode, w.region_id)
    writeGzipJsonAtomic(out_path, payload)
    console.log(
      `[OverlayGraphRegionalCompiler] Wrote ${w.region_id}/${path.basename(out_path)} ` +
      `(${w.years.length} years, ${w.entities.length} entities, ${(fs.statSync(out_path).size/1024).toFixed(1)} KiB).`
    )
  }
}


/**
 * Compiles regional Sectoral Breakdown caches (`overlay_graph_sectors_<mode>.json.gz`) across
 * one or more non-world presets in a single pass through existing `.dvcube` files.
 *
 * @param {OverlayGraphRegionPresetId[]} arg0_regions
 * @param {OverlayGraphCacheBorderMode[]} [arg1_border_modes]
 * @param {string} [arg2_config_dir]
 *
 * @returns {Promise<void>}
 */
export async function compileRegionalOverlaySectorsAsync (
  arg0_regions: OverlayGraphRegionPresetId[],
  arg1_border_modes?: OverlayGraphCacheBorderMode[],
  arg2_config_dir?: string
): Promise<void> {
  //Convert from parameters
  let border_modes: OverlayGraphCacheBorderMode[] = (arg1_border_modes && arg1_border_modes.length > 0)
    ? arg1_border_modes
    : ['defacto', 'dejure']
  let config_dir = arg2_config_dir || path.join(PROJECT_ROOT, 'common')
  let target_regions = resolveTargetRegionIds(arg0_regions)

  //Declare local instance variables
  let sector_years = getAvailableSectorYears()
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let t0_all = Date.now()

  //Guard clauses
  if (target_regions.length === 0 || sector_years.length === 0)
    return

  //Function body
  let shared_accs: Array<{
    acc: PolityAccumulatorState
    border_mode: OverlayGraphCacheBorderMode
    spans_by_grid_and_gid: Map<string, Int32Array>
  }> = []
  for (let i = 0; i < border_modes.length; i++) {
    let acc = initPolityAccumulator(border_modes[i], settings.lodLevel)
    if (acc)
      shared_accs.push({ acc, border_mode: border_modes[i], spans_by_grid_and_gid: new Map() })
  }
  if (shared_accs.length === 0)
    return

  let mask_cache = new Map<string, CompiledRegionalRasterMask | null>()
  let getMaskForGrid = (arg0_rid: OverlayGraphRegionPresetId, arg1_w: number, arg2_h: number): CompiledRegionalRasterMask | null => {
    let key = `${arg0_rid}:${arg1_w}x${arg2_h}`
    if (!mask_cache.has(key))
      mask_cache.set(key, buildRegionalRasterMask(arg0_rid, arg1_w, arg2_h, config_dir))
    return mask_cache.get(key) || null
  }

  let writers: Array<{
    border_mode: OverlayGraphCacheBorderMode
    entities: OverlayGraphPolityEntity[]
    entity_idx_by_atlas_eidx: Map<number, number>
    frames: OverlayGraphSectorFrame[]
    gdp_cache: OverlayGraphPolityCache | null
    region_id: OverlayGraphRegionPresetId
    string_idx_map: Map<string, number>
    strings: string[]
    years: number[]
  }> = []

  for (let r = 0; r < target_regions.length; r++) {
    let rid = target_regions[r]
    for (let m = 0; m < shared_accs.length; m++) {
      let bm = shared_accs[m].border_mode
      writers.push({
        border_mode: bm,
        entities: [],
        entity_idx_by_atlas_eidx: new Map(),
        frames: [],
        gdp_cache: loadRegionalPolityGdpCache(bm, rid),
        region_id: rid,
        string_idx_map: new Map(),
        strings: [],
        years: [],
      })
    }
  }

  let timeline = buildTimelineYearGrids(settings, sector_years)
  let eval_years = buildCubeAnnualEvalYears(sector_years, timeline.polity_years)
  let cube_window = createSlidingCubeWindow('sectors', sector_years, 4)
  let clip_cache = new Map<string, ClippedRegionalSpanEntry>()

  console.log(
    `[OverlayGraphRegionalCompiler] Compiling regional sectors (${eval_years.length} annual years, ${sector_years.length} source cubes) ` +
    `for [${target_regions.join(', ')}] across [${shared_accs.map((arg0_a) => arg0_a.border_mode).join(', ')}]...`
  )

  for (let y_idx = 0; y_idx < eval_years.length; y_idx++) {
    let year = eval_years[y_idx]
    let bracket = await cube_window.bracketYearAsync(year)
    if (!bracket.slot_a)
      continue

    let slot_a = bracket.slot_a
    let slot_b = bracket.slot_b
    let blend_t = bracket.blend_t
    let cube_a = slot_a.cube
    let cube_b = slot_b ? slot_b.cube : null
    let same_grid = !cube_b || (cube_b.width === cube_a.width && cube_b.height === cube_a.height)
    let grid_prefix_a = `${cube_a.width}x${cube_a.height}:`
    let grid_prefix_b = cube_b ? `${cube_b.width}x${cube_b.height}:` : grid_prefix_a
    let ts = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year })

    let region_baseline = new Map<OverlayGraphRegionPresetId, { bps: [number, number, number, number]; mask_a: CompiledRegionalRasterMask; mask_b: CompiledRegionalRasterMask | null }>()
    for (let r = 0; r < target_regions.length; r++) {
      let rid = target_regions[r]
      let mask_a = getMaskForGrid(rid, cube_a.width, cube_a.height)
      if (!mask_a)
        continue
      let mask_b = (cube_b && !same_grid) ? getMaskForGrid(rid, cube_b.width, cube_b.height) : mask_a
      let sums = querySlidingCubeSpansCached(`__base:${rid}`, mask_a.packed_spans, mask_b ? mask_b.packed_spans : null, slot_a, slot_b, blend_t)
      region_baseline.set(rid, {
        bps: encodeFourSectorBasisPoints(sums[0] || 0, sums[1] || 0, sums[2] || 0, sums[3] || 0),
        mask_a,
        mask_b,
      })
    }

    for (let m = 0; m < shared_accs.length; m++) {
      let shared = shared_accs[m]
      let acc = shared.acc
      let active_pols = extractActivePolitiesForCube(acc, ts, cube_a.width, cube_a.height, grid_prefix_a, shared.spans_by_grid_and_gid)

      for (let w_idx = 0; w_idx < writers.length; w_idx++) {
        let writer = writers[w_idx]
        if (writer.border_mode !== shared.border_mode)
          continue
        let base = region_baseline.get(writer.region_id)
        if (!base)
          continue

        let gdp_by_id = sampleGdpMapAtYear(writer.gdp_cache, year)
        let candidates: Array<{
          active_workforce: number
          bps: [number, number, number, number]
          eid_str: string
          eidx: number
          fill_hex: string
          gdp: number
          name: string
        }> = []

        for (let p = 0; p < active_pols.length; p++) {
          let pol = active_pols[p]
          let clip_key_a = `${writer.region_id}:${shared.border_mode}:${grid_prefix_a}${pol.gid}`
          let clipped_a = clip_cache.get(clip_key_a)
          if (!clipped_a) {
            clipped_a = clipSpansToRegionMask(pol.spans, base.mask_a)
            clip_cache.set(clip_key_a, clipped_a)
          }
          if (clipped_a.inside_pixels === 0)
            continue

          let clipped_spans_b: Int32Array | null = clipped_a.clipped_spans
          if (cube_b && !same_grid && base.mask_b) {
            let clip_key_b = `${writer.region_id}:${shared.border_mode}:${grid_prefix_b}${pol.gid}`
            let clipped_b = clip_cache.get(clip_key_b)
            if (!clipped_b) {
              let sp_b_key = `${grid_prefix_b}${pol.gid}`
              let sp_b = shared.spans_by_grid_and_gid.get(sp_b_key)
              if (!sp_b) {
                let geom = decodeSubadminGeometry(acc, pol.gid)
                sp_b = geom ? computePackedScanlineSpans(geom, cube_b.width, cube_b.height) : new Int32Array(0)
                shared.spans_by_grid_and_gid.set(sp_b_key, sp_b)
              }
              clipped_b = clipSpansToRegionMask(sp_b, base.mask_b)
              clip_cache.set(clip_key_b, clipped_b)
            }
            clipped_spans_b = clipped_b.clipped_spans
          }

          let sums = querySlidingCubeSpansCached(`${writer.region_id}:${shared.border_mode}:${pol.gid}`, clipped_a.clipped_spans, clipped_spans_b, slot_a, slot_b, blend_t)
          let active_wf = (sums[0] || 0) + (sums[1] || 0) + (sums[2] || 0) + (sums[3] || 0)
          if (active_wf <= 0)
            continue
          if (isBorderJitterSliver(clipped_a.inside_pixels, clipped_a.total_pixels, clipped_a.inside_area_km2, active_wf))
            continue

          let gdp_val = gdp_by_id.get(pol.eid_str) ?? 0
          candidates.push({
            active_workforce: active_wf,
            bps: encodeFourSectorBasisPoints(sums[0] || 0, sums[1] || 0, sums[2] || 0, sums[3] || 0),
            eid_str: pol.eid_str,
            eidx: pol.eidx,
            fill_hex: pol.fill_hex,
            gdp: gdp_val,
            name: pol.name,
          })
        }

        candidates.sort((arg0_a, arg1_b) => {
          if (arg1_b.gdp !== arg0_a.gdp)
            return arg1_b.gdp - arg0_a.gdp
          return arg1_b.active_workforce - arg0_a.active_workforce
        })

        let top = candidates.slice(0, MAX_SECTOR_POLITIES_PER_YEAR)
        let c_overrides: Record<string, number> = {}
        let e_arr: number[] = []
        let g_arr: number[] = []
        let has_c = false
        let has_n = false
        let n_overrides: Record<string, number> = {}
        let s_arr: number[] = []

        for (let i = 0; i < top.length; i++) {
          let item = top[i]
          let ent_idx = writer.entity_idx_by_atlas_eidx.get(item.eidx)
          if (ent_idx === undefined) {
            ent_idx = writer.entities.length
            writer.entities.push({ c: item.fill_hex, id: item.eid_str, n: item.name })
            writer.entity_idx_by_atlas_eidx.set(item.eidx, ent_idx)
          } else {
            let ent_rec = writer.entities[ent_idx]
            if (item.name && item.name !== ent_rec.n) {
              n_overrides[String(i)] = internString(writer.string_idx_map, writer.strings, item.name)
              has_n = true
            }
            if (item.fill_hex && item.fill_hex !== ent_rec.c) {
              c_overrides[String(i)] = internString(writer.string_idx_map, writer.strings, item.fill_hex)
              has_c = true
            }
          }

          e_arr.push(ent_idx)
          g_arr.push(Math.round(item.gdp))
          s_arr.push(item.bps[0], item.bps[1], item.bps[2], item.bps[3])
        }

        let frame: OverlayGraphSectorFrame = {
          e: e_arr,
          g: g_arr,
          s: s_arr,
          w: base.bps,
        }
        if (has_n) frame.n = n_overrides
        if (has_c) frame.c = c_overrides

        writer.years.push(year)
        writer.frames.push(frame)
      }
    }

    if ((y_idx + 1)%500 === 0 || y_idx === eval_years.length - 1) {
      console.log(
        `[OverlayGraphRegionalCompiler] Sectors ${y_idx + 1}/${eval_years.length} ` +
        `(yr=${year}) (${((Date.now() - t0_all)/1000).toFixed(1)}s)`
      )
    }
  }

  for (let i = 0; i < writers.length; i++) {
    let w = writers[i]
    let payload: OverlayGraphSectorsCache = {
      border_mode: w.border_mode,
      compiled_at: new Date().toISOString(),
      entities: w.entities,
      frames: w.frames,
      max_polities_per_year: MAX_SECTOR_POLITIES_PER_YEAR,
      region_preset: w.region_id,
      sectors: ['agriculture', 'informal_labour', 'manufacturing', 'services'],
      strings: w.strings,
      version: 1,
      years: w.years,
    }
    let out_path = getSectorsCachePath(w.border_mode, w.region_id)
    writeGzipJsonAtomic(out_path, payload)
    console.log(
      `[OverlayGraphRegionalCompiler] Wrote ${w.region_id}/${path.basename(out_path)} ` +
      `(${w.years.length} years, ${w.entities.length} entities, ${(fs.statSync(out_path).size/1024).toFixed(1)} KiB).`
    )
  }
}


/**
 * Encodes 36 demographic cohort sums into integer basis points (`0..10000`).
 *
 * @param {ArrayLike<number>} arg0_sums
 * @param {number} arg1_total
 *
 * @returns {number[]}
 */
function encodeCohortBasisPoints (arg0_sums: ArrayLike<number>, arg1_total: number): number[] {
  //Convert from parameters
  let sums = arg0_sums
  let total = arg1_total

  //Declare local instance variables
  let out = new Array<number>(36).fill(0)

  //Guard clauses
  if (!Number.isFinite(total) || total <= 0)
    return out

  //Function body
  for (let k = 0; k < 36; k++) {
    let val = Math.max(0, Number(sums[k]) || 0)
    out[k] = Math.round((val/total)*10000)
  }

  //Return statement
  return out
}


/**
 * Encodes four active-workforce sector totals into integer basis points summing exactly to `10000`.
 *
 * @param {number} arg0_ag
 * @param {number} arg1_inf
 * @param {number} arg2_mfg
 * @param {number} arg3_srv
 *
 * @returns {[number, number, number, number]}
 */
function encodeFourSectorBasisPoints (
  arg0_ag: number,
  arg1_inf: number,
  arg2_mfg: number,
  arg3_srv: number
): [number, number, number, number] {
  //Convert from parameters
  let raw = [
    Math.max(0, Number(arg0_ag) || 0),
    Math.max(0, Number(arg1_inf) || 0),
    Math.max(0, Number(arg2_mfg) || 0),
    Math.max(0, Number(arg3_srv) || 0),
  ]

  //Declare local instance variables
  let sum = raw[0] + raw[1] + raw[2] + raw[3]

  //Guard clauses
  if (!Number.isFinite(sum) || sum <= 0)
    return [0, 0, 0, 0]

  //Function body
  let exact = raw.map((arg0_v) => (arg0_v/sum)*10000)
  let floors = exact.map((arg0_v) => Math.floor(arg0_v))
  let rem = 10000 - (floors[0] + floors[1] + floors[2] + floors[3])
  let order = [0, 1, 2, 3].sort((arg0_a, arg1_b) => (exact[arg1_b] - floors[arg1_b]) - (exact[arg0_a] - floors[arg0_a]))
  for (let i = 0; i < rem; i++)
    floors[order[i%4]]++

  //Return statement
  return [floors[0], floors[1], floors[2], floors[3]]
}


/**
 * Extracts active non-military-occupation polities and their cached scanline spans on a `.dvcube` grid.
 *
 * @param {PolityAccumulatorState} arg0_acc
 * @param {number} arg1_ts
 * @param {number} arg2_w
 * @param {number} arg3_h
 * @param {string} arg4_grid_prefix
 * @param {Map<string, Int32Array>} arg5_spans_cache
 *
 * @returns {Array<{ eid_str: string; eidx: number; fill_hex: string; name: string; spans: Int32Array }>}
 */
function extractActivePolitiesForCube (
  arg0_acc: PolityAccumulatorState,
  arg1_ts: number,
  arg2_w: number,
  arg3_h: number,
  arg4_grid_prefix: string,
  arg5_spans_cache: Map<string, Int32Array>
): Array<{ eid_str: string; eidx: number; fill_hex: string; gid: number; name: string; spans: Int32Array }> {
  //Convert from parameters
  let acc = arg0_acc
  let grid_prefix = arg4_grid_prefix
  let h = arg3_h
  let spans_cache = arg5_spans_cache
  let ts = arg1_ts
  let w = arg2_w

  //Declare local instance variables
  let lvl = acc.lvl
  let n_ent = lvl.ent_count
  let out: Array<{ eid_str: string; eidx: number; fill_hex: string; gid: number; name: string; spans: Int32Array }> = []
  let str_bytes = lvl.str_bytes
  let str_offs = lvl.str_offsets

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

    let span_key = `${grid_prefix}${gid}`
    let spans = spans_cache.get(span_key)
    if (!spans) {
      let geom = decodeSubadminGeometry(acc, gid)
      spans = geom ? computePackedScanlineSpans(geom, w, h) : new Int32Array(0)
      spans_cache.set(span_key, spans)
    }
    if (spans.length === 0)
      continue

    let id_si = lvl.ent_id_str_idx[eidx]
    let eid_str = str_bytes.toString('utf8', str_offs[id_si], str_offs[id_si + 1])
    let display_name = name || eid_str
    let fill_hex = resolvePolityHexColour(lvl.kf_fill_rgba[active_k], prop_fill, display_name)
    out.push({ eid_str, eidx, fill_hex, gid, name: display_name, spans })
  }

  //Return statement
  return out
}


/**
 * Loads an already-compiled regional polity cache for accurate GDP-ranked sectoral breakdowns.
 *
 * @param {OverlayGraphCacheBorderMode} arg0_border_mode
 * @param {OverlayGraphRegionPresetId} arg1_region_id
 *
 * @returns {OverlayGraphPolityCache | null}
 */
function loadRegionalPolityGdpCache (
  arg0_border_mode: OverlayGraphCacheBorderMode,
  arg1_region_id: OverlayGraphRegionPresetId
): OverlayGraphPolityCache | null {
  //Convert from parameters
  let border_mode = arg0_border_mode
  let region_id = arg1_region_id

  //Declare local instance variables
  let fp = getPolityCachePath(border_mode, region_id)

  //Guard clauses
  if (!fs.existsSync(fp))
    return null

  //Function body
  try {
    let raw = zlib.gunzipSync(fs.readFileSync(fp)).toString('utf-8')
    return JSON.parse(raw) as OverlayGraphPolityCache
  } catch (arg0_err) {
    console.error(`[OverlayGraphRegionalCompiler] Failed reading polity GDP cache ${fp}:`, arg0_err)
    return null
  }
}


/**
 * Samples GDP (PPP) by Atlas entity ID at `arg1_year` from a regional polity cache.
 *
 * @param {OverlayGraphPolityCache | null} arg0_cache
 * @param {number} arg1_year
 *
 * @returns {Map<string, number>}
 */
function sampleGdpMapAtYear (
  arg0_cache: OverlayGraphPolityCache | null,
  arg1_year: number
): Map<string, number> {
  //Convert from parameters
  let cache = arg0_cache
  let year = arg1_year

  //Declare local instance variables
  let out = new Map<string, number>()

  //Guard clauses
  if (!cache || !cache.years || cache.years.length === 0)
    return out

  //Function body
  let years = cache.years
  let n = years.length
  let i0 = 0
  let i1 = 0
  let t = 0

  if (year <= years[0]) {
    i0 = 0
    i1 = 0
  } else if (year >= years[n - 1]) {
    i0 = n - 1
    i1 = n - 1
  } else {
    let lo = 0
    let hi = n - 1
    for (let iter = 0; iter < 32 && lo + 1 < hi; iter++) {
      let mid = (lo + hi) >> 1
      if (years[mid] <= year)
        lo = mid
      else
        hi = mid
    }
    i0 = lo
    i1 = hi
    t = years[i1] > years[i0] ? (year - years[i0])/(years[i1] - years[i0]) : 0
  }

  let f0 = cache.frames[i0]
  let f1 = cache.frames[i1]
  let entities = cache.entities

  if (i0 === i1 || t <= 0.001) {
    for (let j = 0; j < f0.e.length; j++) {
      let ent = entities[f0.e[j]]
      if (ent)
        out.set(ent.id, f0.g[j] || 0)
    }
    return out
  }

  let map1 = new Map<string, number>()
  for (let j = 0; j < f1.e.length; j++) {
    let ent = entities[f1.e[j]]
    if (ent)
      map1.set(ent.id, f1.g[j] || 0)
  }

  let inv_t = 1 - t
  for (let j = 0; j < f0.e.length; j++) {
    let ent = entities[f0.e[j]]
    if (!ent)
      continue
    let g1 = map1.get(ent.id)
    if (g1 !== undefined)
      out.set(ent.id, (f0.g[j] || 0)*inv_t + g1*t)
    else if (t < 0.5)
      out.set(ent.id, f0.g[j] || 0)
  }
  if (t >= 0.5) {
    map1.forEach((arg0_g, arg1_id) => {
      if (!out.has(arg1_id))
        out.set(arg1_id, arg0_g)
    })
  }

  //Return statement
  return out
}


/**
 * Sums finite positive values in a numeric array.
 *
 * @param {ArrayLike<number>} arg0_arr
 *
 * @returns {number}
 */
function sumArray (arg0_arr: ArrayLike<number>): number {
  //Convert from parameters
  let arr = arg0_arr

  //Declare local instance variables
  let total = 0

  //Function body
  for (let i = 0; i < arr.length; i++) {
    let v = Number(arr[i])
    if (Number.isFinite(v) && v > 0)
      total += v
  }

  //Return statement
  return total
}
