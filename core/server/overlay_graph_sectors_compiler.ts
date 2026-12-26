/**
 * Prebaked cache compiler for the Overlay Graph "Top 10 Economies by Sectoral Breakdown" chart.
 *
 * Uses existing sparse `.dvcube` sector caches (`sect_<year>.dvcube`, 5 channels) together
 * with Atlas DVSB v3 ADM0 polity geometries and prebaked GDP (PPP) polity rankings to compile
 * World (pinned at top) + Top 15 economies active-workforce shares (`agriculture`,
 * `informal_labour`, `manufacturing`, `services`) in integer basis points summing to `10000`.
 *
 * @module core/server/overlay_graph_sectors_compiler
 */

import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { UfDate } from '../framework/utils/uf_date.ts'
import {
  decodeSubadminGeometry,
  getPolityCachePath,
  initPolityAccumulator,
  internString,
  isMilitaryOccupation,
  loadOverlayGraphPrebakeSettings,
  resolvePolityHexColour,
  writeGzipJsonAtomic,
} from './overlay_graph_compiler.ts'
import type {
  OverlayGraphCacheBorderMode,
  OverlayGraphPolityCache,
  OverlayGraphPolityEntity,
  OverlayGraphSectorFrame,
  OverlayGraphSectorsCache,
} from './overlay_graph_cache_types.ts'
import { decodeRasterCubeBuffer, queryRasterCubeSpans, type DecodedRasterCube } from './raster_cube_format.ts'
import {
  BAKED_SECTORS_PATH,
  getAvailableSectorYears,
  getCubeFilePath,
  getOrBuildRasterCubeAsync,
} from './raster_cube_service.ts'
import { computePackedScanlineSpans } from './raster_scanline.ts'
import { getOverlayGraphCacheDir } from './overlay_graph_region_mask.ts'

let MAX_SECTOR_POLITIES_PER_YEAR = 15


/**
 * Compiles sectoral breakdown caches (`overlay_graph_sectors_<mode>.json.gz`)
 * for the requested Atlas border modes.
 *
 * @param {OverlayGraphCacheBorderMode[]} [arg0_border_modes]
 * @param {string} [arg1_config_dir]
 *
 * @returns {Promise<void>}
 */
export async function compileOverlayGraphSectorsAsync (
  arg0_border_modes?: OverlayGraphCacheBorderMode[],
  arg1_config_dir?: string
): Promise<void> {
  //Convert from parameters
  let border_modes: OverlayGraphCacheBorderMode[] = (arg0_border_modes && arg0_border_modes.length > 0)
    ? arg0_border_modes
    : ['defacto', 'dejure']
  let config_dir = arg1_config_dir

  //Declare local instance variables
  let baked_global = loadBakedGlobalSectors()
  let sector_years = getAvailableSectorYears()
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let t0_all = Date.now()

  //Guard clauses
  if (sector_years.length === 0) {
    console.error('[OverlayGraphSectorsCompiler] No sector keyframe years found.')
    return
  }

  //Function body
  let accs = border_modes
    .map((arg0_bm) => ({
      acc: initPolityAccumulator(arg0_bm, settings.lodLevel),
      border_mode: arg0_bm,
      entities: [] as OverlayGraphPolityEntity[],
      entity_idx_by_atlas_eidx: new Map<number, number>(),
      frames: [] as OverlayGraphSectorFrame[],
      gdp_cache: loadPolityGdpCache(arg0_bm),
      spans_by_grid_and_gid: new Map<string, Int32Array>(),
      string_idx_map: new Map<string, number>(),
      strings: [] as string[],
      years: [] as number[],
    }))
    .filter((arg0_item) => arg0_item.acc !== null)

  if (accs.length === 0) {
    console.error('[OverlayGraphSectorsCompiler] Failed to initialise any Atlas polity accumulators.')
    return
  }

  console.log(`[OverlayGraphSectorsCompiler] Compiling ${sector_years.length} sector years across [${accs.map((arg0_a) => arg0_a.border_mode).join(', ')}]...`)

  for (let y_idx = 0; y_idx < sector_years.length; y_idx++) {
    let year = sector_years[y_idx]
    let cube = await loadExistingOrBuildSectorCubeAsync(year)
    if (!cube)
      continue

    let world_bps = extractWorldSectorBasisPoints(cube.global_sums, baked_global, year)
    let ts = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year })
    let grid_prefix = `${cube.width}x${cube.height}:`

    for (let m = 0; m < accs.length; m++) {
      let state = accs[m]
      let acc = state.acc!
      let lvl = acc.lvl
      let n_ent = lvl.ent_count
      let str_bytes = lvl.str_bytes
      let str_offs = lvl.str_offsets
      let gdp_by_id = sampleGdpMapAtYear(state.gdp_cache, year)

      let candidates: Array<{
        active_workforce: number
        bps: [number, number, number, number]
        eidx: number
        fill_hex: string
        gdp: number
        name: string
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

        let span_key = `${grid_prefix}${gid}`
        let spans = state.spans_by_grid_and_gid.get(span_key)
        if (!spans) {
          let geom = decodeSubadminGeometry(acc, gid)
          spans = geom ? computePackedScanlineSpans(geom, cube.width, cube.height) : new Int32Array(0)
          state.spans_by_grid_and_gid.set(span_key, spans)
        }
        if (spans.length === 0)
          continue

        let sums = queryRasterCubeSpans(cube, spans)
        let active_wf = (sums[0] || 0) + (sums[1] || 0) + (sums[2] || 0) + (sums[3] || 0)
        if (active_wf <= 0)
          continue

        let id_si = lvl.ent_id_str_idx[eidx]
        let eid_str = str_bytes.toString('utf8', str_offs[id_si], str_offs[id_si + 1])
        let display_name = name || eid_str
        let fill_hex = resolvePolityHexColour(lvl.kf_fill_rgba[active_k], prop_fill, display_name)
        let gdp_val = gdp_by_id.get(eid_str) ?? 0

        candidates.push({
          active_workforce: active_wf,
          bps: encodeFourSectorBasisPoints(sums[0] || 0, sums[1] || 0, sums[2] || 0, sums[3] || 0),
          eidx,
          fill_hex,
          gdp: gdp_val,
          name: display_name,
        })
      }

      //Rank economies descending by GDP PPP (breaking ties / pre-GDP years by active workforce)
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
        g_arr.push(Math.round(item.gdp))
        s_arr.push(item.bps[0], item.bps[1], item.bps[2], item.bps[3])
      }

      let frame: OverlayGraphSectorFrame = {
        e: e_arr,
        g: g_arr,
        s: s_arr,
        w: world_bps,
      }
      if (has_n)
        frame.n = n_overrides
      if (has_c)
        frame.c = c_overrides

      state.years.push(year)
      state.frames.push(frame)
    }

    if ((y_idx + 1)%30 === 0 || y_idx === sector_years.length - 1) {
      console.log(
        `[OverlayGraphSectorsCompiler] ${y_idx + 1}/${sector_years.length} (yr=${year}) ` +
        `in ${((Date.now() - t0_all)/1000).toFixed(1)}s`
      )
    }
  }

  for (let m = 0; m < accs.length; m++) {
    let state = accs[m]
    let out_path = getSectorsCachePath(state.border_mode)
    let payload: OverlayGraphSectorsCache = {
      border_mode: state.border_mode,
      compiled_at: new Date().toISOString(),
      entities: state.entities,
      frames: state.frames,
      max_polities_per_year: MAX_SECTOR_POLITIES_PER_YEAR,
      sectors: ['agriculture', 'informal_labour', 'manufacturing', 'services'],
      strings: state.strings,
      version: 1,
      years: state.years,
    }
    writeGzipJsonAtomic(out_path, payload)
    let bytes = fs.existsSync(out_path) ? fs.statSync(out_path).size : 0
    console.log(
      `[OverlayGraphSectorsCompiler] Wrote ${path.basename(out_path)} ` +
      `(${state.years.length} years, ${state.entities.length} entities, ${(bytes/1024).toFixed(1)} KB).`
    )
  }

  console.log(`[OverlayGraphSectorsCompiler] Finished in ${((Date.now() - t0_all)/1000).toFixed(1)}s.`)
}


/**
 * Resolves the on-disk gzip cache path for a border mode's Sectoral Breakdown overlay cache.
 *
 * @param {OverlayGraphCacheBorderMode} arg0_border_mode
 * @param {string | null} [arg1_region_preset='world']
 *
 * @returns {string}
 */
export function getSectorsCachePath (
  arg0_border_mode: OverlayGraphCacheBorderMode,
  arg1_region_preset?: string | null
): string {
  //Convert from parameters
  let border_mode = arg0_border_mode === 'dejure' ? 'dejure' : 'defacto'
  let region_preset = arg1_region_preset

  //Declare local instance variables
  let dir = getOverlayGraphCacheDir(region_preset)

  //Return statement
  return path.join(dir, `overlay_graph_sectors_${border_mode}.json.gz`)
}


/**
 * Encodes four active-workforce sector totals into integer basis points summing exactly to `10000`
 * using the largest-remainder method.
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
 * Resolves World active-workforce shares in basis points from a cube header or `baked_global_sectors.json`.
 *
 * @param {Float64Array} arg0_cube_global
 * @param {Record<string, any>} arg1_baked
 * @param {number} arg2_year
 *
 * @returns {[number, number, number, number]}
 */
function extractWorldSectorBasisPoints (
  arg0_cube_global: Float64Array,
  arg1_baked: Record<string, any>,
  arg2_year: number
): [number, number, number, number] {
  //Convert from parameters
  let baked = arg1_baked
  let cube_global = arg0_cube_global
  let year = arg2_year

  //Function body
  if (cube_global && cube_global.length >= 4) {
    let wf = (cube_global[0] || 0) + (cube_global[1] || 0) + (cube_global[2] || 0) + (cube_global[3] || 0)
    if (wf > 0)
      return encodeFourSectorBasisPoints(cube_global[0], cube_global[1], cube_global[2], cube_global[3])
  }

  let rec = baked?.[String(year)]?.global || baked?.[String(year)]
  if (rec) {
    return encodeFourSectorBasisPoints(
      Number(rec.agriculture) || 0,
      Number(rec.informal_labour) || 0,
      Number(rec.manufacturing) || 0,
      Number(rec.services) || 0
    )
  }

  //Return statement
  return [0, 0, 0, 0]
}


/**
 * Reads an existing `.dvcube` directly from disk (avoiding unnecessary worker recompilation),
 * falling back to `getOrBuildRasterCubeAsync` only if the `.dvcube` file is missing or corrupt.
 *
 * @param {number} arg0_year
 *
 * @returns {Promise<DecodedRasterCube | null>}
 */
async function loadExistingOrBuildSectorCubeAsync (arg0_year: number): Promise<DecodedRasterCube | null> {
  //Convert from parameters
  let year = arg0_year

  //Declare local instance variables
  let cube_path = getCubeFilePath('sectors', year)

  //Function body
  if (fs.existsSync(cube_path)) {
    try {
      let decoded = decodeRasterCubeBuffer(fs.readFileSync(cube_path))
      if (decoded && decoded.channels >= 4)
        return decoded
    } catch {}
  }

  //Return statement
  return getOrBuildRasterCubeAsync({ kind: 'sectors', priority: 'low', year })
}


/**
 * Loads `data/baked_global_sectors.json` if present as a fallback source for World totals.
 *
 * @returns {Record<string, any>}
 */
function loadBakedGlobalSectors (): Record<string, any> {
  //Function body
  try {
    if (BAKED_SECTORS_PATH && fs.existsSync(BAKED_SECTORS_PATH))
      return JSON.parse(fs.readFileSync(BAKED_SECTORS_PATH, 'utf-8'))
  } catch (arg0_err) {
    console.error('[OverlayGraphSectorsCompiler] Failed reading baked_global_sectors.json:', arg0_err)
  }

  //Return statement
  return {}
}


/**
 * Loads an already-compiled polity overlay cache so Top economies can be ranked accurately by GDP PPP.
 *
 * @param {OverlayGraphCacheBorderMode} arg0_border_mode
 *
 * @returns {OverlayGraphPolityCache | null}
 */
function loadPolityGdpCache (arg0_border_mode: OverlayGraphCacheBorderMode): OverlayGraphPolityCache | null {
  //Convert from parameters
  let border_mode = arg0_border_mode

  //Declare local instance variables
  let fp = getPolityCachePath(border_mode)

  //Guard clauses
  if (!fs.existsSync(fp))
    return null

  //Function body
  try {
    let raw = zlib.gunzipSync(fs.readFileSync(fp)).toString('utf-8')
    return JSON.parse(raw) as OverlayGraphPolityCache
  } catch (arg0_err) {
    console.error(`[OverlayGraphSectorsCompiler] Failed reading polity GDP cache ${fp}:`, arg0_err)
    return null
  }
}


/**
 * Samples GDP (PPP) by Atlas entity ID at `arg1_year` from a loaded polity cache (interpolating linearly).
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
