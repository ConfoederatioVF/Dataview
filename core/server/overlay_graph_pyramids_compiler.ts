/**
 * Prebaked cache compiler for the Overlay Graph "Top 10 Population Pyramids + World" chart.
 *
 * Uses existing sparse `.dvcube` demographic caches (`demo_<year>.dvcube`, 36 age/sex channels)
 * together with Atlas DVSB v3 ADM0 polity geometries to compute per-polity and World
 * proportional (%) cohort shares in basis points (`0..10000`).
 *
 * @module core/server/overlay_graph_pyramids_compiler
 */

import fs from 'fs'
import path from 'path'
import { UfDate } from '../framework/utils/uf_date.ts'
import {
  buildTimelineYearGrids,
  decodeSubadminGeometry,
  initPolityAccumulator,
  internString,
  isMilitaryOccupation,
  loadOverlayGraphPrebakeSettings,
  resolvePolityHexColour,
  writeGzipJsonAtomic,
} from './overlay_graph_compiler.ts'
import type {
  OverlayGraphCacheBorderMode,
  OverlayGraphPolityEntity,
  OverlayGraphPyramidFrame,
  OverlayGraphPyramidsCache,
} from './overlay_graph_cache_types.ts'
import {
  blendChannelArrays,
  buildCubeAnnualEvalYears,
  createSlidingCubeWindow,
  querySlidingCubeSpansCached,
} from './overlay_graph_cube_window.ts'
import {
  AGE_COHORTS,
  BAKED_DEMOGRAPHICS_PATH,
  getAvailableDemographicYears,
} from './raster_cube_service.ts'
import { computePackedScanlineSpans } from './raster_scanline.ts'
import { getOverlayGraphCacheDir } from './overlay_graph_region_mask.ts'

let MAX_PYRAMID_POLITIES_PER_YEAR = 15


/**
 * Compiles proportional population pyramid caches (`overlay_graph_pyramids_<mode>.json.gz`)
 * for the requested Atlas border modes.
 *
 * @param {OverlayGraphCacheBorderMode[]} [arg0_border_modes]
 * @param {string} [arg1_config_dir]
 *
 * @returns {Promise<void>}
 */
export async function compileOverlayGraphPyramidsAsync (
  arg0_border_modes?: OverlayGraphCacheBorderMode[],
  arg1_config_dir?: string
): Promise<void> {
  //Convert from parameters
  let border_modes: OverlayGraphCacheBorderMode[] = (arg0_border_modes && arg0_border_modes.length > 0)
    ? arg0_border_modes
    : ['defacto', 'dejure']
  let config_dir = arg1_config_dir

  //Declare local instance variables
  let baked_global = loadBakedGlobalDemographics()
  let demo_years = getAvailableDemographicYears()
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let t0_all = Date.now()

  //Guard clauses
  if (demo_years.length === 0) {
    console.error('[OverlayGraphPyramidsCompiler] No demographic keyframe years found.')
    return
  }

  //Function body
  let accs = border_modes
    .map((arg0_bm) => ({
      acc: initPolityAccumulator(arg0_bm, settings.lodLevel),
      border_mode: arg0_bm,
      entities: [] as OverlayGraphPolityEntity[],
      entity_idx_by_atlas_eidx: new Map<number, number>(),
      frames: [] as OverlayGraphPyramidFrame[],
      spans_by_grid_and_gid: new Map<string, Int32Array>(),
      string_idx_map: new Map<string, number>(),
      strings: [] as string[],
      years: [] as number[],
    }))
    .filter((arg0_item) => arg0_item.acc !== null)

  if (accs.length === 0) {
    console.error('[OverlayGraphPyramidsCompiler] Failed to initialise any Atlas polity accumulators.')
    return
  }

  let timeline = buildTimelineYearGrids(settings, demo_years)
  let eval_years = buildCubeAnnualEvalYears(demo_years, timeline.polity_years)
  let cube_window = createSlidingCubeWindow('demographics', demo_years, 36)

  console.log(`[OverlayGraphPyramidsCompiler] Compiling ${eval_years.length} annual years (${demo_years.length} source cubes) across [${accs.map((arg0_a) => arg0_a.border_mode).join(', ')}]...`)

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

    let world_a = extractWorldDemographicSums(cube_a.global_sums, baked_global, slot_a.year)
    let world_b = slot_b ? extractWorldDemographicSums(slot_b.cube.global_sums, baked_global, slot_b.year) : null
    let world_sums = blendChannelArrays(world_a, world_b, blend_t, 36)
    let world_total = sumArray(world_sums)
    let world_bps = encodeCohortBasisPoints(world_sums, world_total)
    let ts = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year })
    let grid_prefix_a = `${cube_a.width}x${cube_a.height}:`
    let grid_prefix_b = cube_b ? `${cube_b.width}x${cube_b.height}:` : grid_prefix_a

    for (let m = 0; m < accs.length; m++) {
      let state = accs[m]
      let acc = state.acc!
      let lvl = acc.lvl
      let n_ent = lvl.ent_count
      let str_bytes = lvl.str_bytes
      let str_offs = lvl.str_offsets

      let candidates: Array<{
        bps: number[]
        eidx: number
        fill_hex: string
        name: string
        total_pop: number
      }> = []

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

        let span_key_a = `${grid_prefix_a}${gid}`
        let spans_a = state.spans_by_grid_and_gid.get(span_key_a)
        if (!spans_a) {
          let geom = decodeSubadminGeometry(acc, gid)
          spans_a = geom ? computePackedScanlineSpans(geom, cube_a.width, cube_a.height) : new Int32Array(0)
          state.spans_by_grid_and_gid.set(span_key_a, spans_a)
        }
        let spans_b = spans_a
        if (cube_b && !same_grid) {
          let span_key_b = `${grid_prefix_b}${gid}`
          let found_b = state.spans_by_grid_and_gid.get(span_key_b)
          if (!found_b) {
            let geom = decodeSubadminGeometry(acc, gid)
            found_b = geom ? computePackedScanlineSpans(geom, cube_b.width, cube_b.height) : new Int32Array(0)
            state.spans_by_grid_and_gid.set(span_key_b, found_b)
          }
          spans_b = found_b
        }
        if (spans_a.length === 0 && spans_b.length === 0)
          continue

        let sums = querySlidingCubeSpansCached(`${state.border_mode}:${gid}`, spans_a, spans_b, slot_a, slot_b, blend_t)
        let total_pop = sumArray(sums)
        if (total_pop < settings.minPolityPop)
          continue

        let id_si = lvl.ent_id_str_idx[eidx]
        let eid_str = str_bytes.toString('utf8', str_offs[id_si], str_offs[id_si + 1])
        let display_name = name || eid_str
        let fill_hex = resolvePolityHexColour(lvl.kf_fill_rgba[active_k], prop_fill, display_name)

        candidates.push({
          bps: encodeCohortBasisPoints(sums, total_pop),
          eidx,
          fill_hex,
          name: display_name,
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
        let ent_idx = state.entity_idx_by_atlas_eidx.get(item.eidx)
        if (ent_idx === undefined) {
          let id_si = lvl.ent_id_str_idx[item.eidx]
          let eid_str = str_bytes.toString('utf8', str_offs[id_si], str_offs[id_si + 1])
          ent_idx = state.entities.length
          state.entities.push({ c: item.fill_hex, id: eid_str, n: item.name })
          state.entity_idx_by_atlas_eidx.set(item.eidx, ent_idx)
        } else {
          let ent_rec = state.entities[ent_idx]
          if (item.name && item.name !== ent_rec.n) {
            n_overrides[String(i)] = internString(state.string_idx_map, state.strings, item.name)
            has_n = true
          }
          if (item.fill_hex && item.fill_hex !== ent_rec.c) {
            c_overrides[String(i)] = internString(state.string_idx_map, state.strings, item.fill_hex)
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
        w: world_bps,
        wp: Math.round(world_total),
      }
      if (has_n)
        frame.n = n_overrides
      if (has_c)
        frame.c = c_overrides

      state.years.push(year)
      state.frames.push(frame)
    }

    if ((y_idx + 1)%500 === 0 || y_idx === eval_years.length - 1) {
      console.log(
        `[OverlayGraphPyramidsCompiler] ${y_idx + 1}/${eval_years.length} (yr=${year}) ` +
        `in ${((Date.now() - t0_all)/1000).toFixed(1)}s`
      )
    }
  }

  for (let m = 0; m < accs.length; m++) {
    let state = accs[m]
    let out_path = getPyramidsCachePath(state.border_mode)
    let payload: OverlayGraphPyramidsCache = {
      border_mode: state.border_mode,
      cohorts: [...AGE_COHORTS],
      compiled_at: new Date().toISOString(),
      entities: state.entities,
      frames: state.frames,
      max_polities_per_year: MAX_PYRAMID_POLITIES_PER_YEAR,
      strings: state.strings,
      version: 1,
      years: state.years,
    }
    writeGzipJsonAtomic(out_path, payload)
    let bytes = fs.existsSync(out_path) ? fs.statSync(out_path).size : 0
    console.log(
      `[OverlayGraphPyramidsCompiler] Wrote ${path.basename(out_path)} ` +
      `(${state.years.length} years, ${state.entities.length} entities, ${(bytes/1024).toFixed(1)} KB).`
    )
  }

  console.log(`[OverlayGraphPyramidsCompiler] Finished in ${((Date.now() - t0_all)/1000).toFixed(1)}s.`)
}


/**
 * Resolves the on-disk gzip cache path for a border mode's Population Pyramids overlay cache.
 *
 * @param {OverlayGraphCacheBorderMode} arg0_border_mode
 * @param {string | null} [arg1_region_preset='world']
 *
 * @returns {string}
 */
export function getPyramidsCachePath (
  arg0_border_mode: OverlayGraphCacheBorderMode,
  arg1_region_preset?: string | null
): string {
  //Convert from parameters
  let border_mode = arg0_border_mode === 'dejure' ? 'dejure' : 'defacto'
  let region_preset = arg1_region_preset

  //Declare local instance variables
  let dir = getOverlayGraphCacheDir(region_preset)

  //Return statement
  return path.join(dir, `overlay_graph_pyramids_${border_mode}.json.gz`)
}


/**
 * Encodes 36 raw cohort headcounts into integer basis points (`0..10000`, where `10000 = 100,00%`).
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
 * Resolves 36-channel World demographic totals from a cube header, falling back to `baked_global_demographics.json`.
 *
 * @param {Float64Array} arg0_cube_global
 * @param {Record<string, any>} arg1_baked
 * @param {number} arg2_year
 *
 * @returns {Float64Array}
 */
function extractWorldDemographicSums (
  arg0_cube_global: Float64Array,
  arg1_baked: Record<string, any>,
  arg2_year: number
): Float64Array {
  //Convert from parameters
  let baked = arg1_baked
  let cube_global = arg0_cube_global
  let year = arg2_year

  //Declare local instance variables
  let out = new Float64Array(36)

  //Function body
  if (cube_global && cube_global.length >= 36 && sumArray(cube_global) > 0) {
    for (let k = 0; k < 36; k++)
      out[k] = Math.max(0, cube_global[k] || 0)
    return out
  }

  let rec = baked?.[String(year)]
  if (rec && rec.female && rec.male) {
    for (let i = 0; i < AGE_COHORTS.length; i++) {
      let cid = AGE_COHORTS[i]
      out[i] = Math.max(0, Number(rec.female[cid]) || 0)*1000
      out[18 + i] = Math.max(0, Number(rec.male[cid]) || 0)*1000
    }
  }

  //Return statement
  return out
}


/**
 * Loads `data/baked_global_demographics.json` if present as a fallback source for World totals.
 *
 * @returns {Record<string, any>}
 */
function loadBakedGlobalDemographics (): Record<string, any> {
  //Function body
  try {
    if (BAKED_DEMOGRAPHICS_PATH && fs.existsSync(BAKED_DEMOGRAPHICS_PATH))
      return JSON.parse(fs.readFileSync(BAKED_DEMOGRAPHICS_PATH, 'utf-8'))
  } catch (arg0_err) {
    console.error('[OverlayGraphPyramidsCompiler] Failed reading baked_global_demographics.json:', arg0_err)
  }

  //Return statement
  return {}
}


/**
 * Sums non-negative finite elements of a numeric array.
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
