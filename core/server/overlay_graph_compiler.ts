/**
 * Prebaked cache compiler for the Overlay Graph cinematic 2x2 playback overlay.
 *
 * Compiles:
 * - Polity timelines (`defacto` and `dejure`) from Atlas DVSB v3 ADM0 archives paired with
 *   exact 4K-to-2K conservative accumulation of `GDP_PPP`, `population_total`, and
 *   4K population-weighted `gini` GeoPNGs, strictly excluding military occupations.
 * - Stadestér Top-N city timelines across the full historical range.
 *
 * @module core/server/overlay_graph_compiler
 */

import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import JSON5 from 'json5'
import { decode as decodeFastPng } from 'fast-png'
import { decodeDeltaInt16ToFloat32 } from '../framework/atlas/dvsb_format.ts'
import { calculateGeodesicArea } from '../framework/geopng/polygon_area.ts'
import { UfDate } from '../framework/utils/uf_date.ts'
import {
  loadSubadminLevel,
  wrapLoadedPage,
  type GeomLodArchive,
  type LoadedGeomPage,
  type LoadedSubadminLevel,
} from './atlas_subadmin_store.ts'
import { loadAndParseLayers, type LayerRegistryCache, type ParsedDataLayer } from './layer_parser.ts'
import type {
  OverlayGraphCacheBorderMode,
  OverlayGraphCityCache,
  OverlayGraphCityFrame,
  OverlayGraphPolityCache,
  OverlayGraphPolityEntity,
  OverlayGraphPolityFrame,
} from './overlay_graph_cache_types.ts'
import { computePackedScanlineSpans } from './raster_scanline.ts'
import { compileFastBinaryCitiesGlobal } from './overlay_graph_cities_fast.ts'
import { getOverlayGraphCacheDir } from './overlay_graph_region_mask.ts'
import { StadesterService } from './stadester_service.ts'

export interface TripleSpanSum {
  gdp: number
  gini_pop: number
  pop: number
  pop_w_gini: number
}

export interface CompiledRasterFrame {
  gdp: Float32Array
  gini_pop: Float32Array
  pop: Float32Array
  pop_w_gini: Float32Array
  span_sum_cache?: Map<string | number, TripleSpanSum>
  year: number
}

export interface OverlayGraphPrebakeSettings {
  defaultStadesterDataset: string
  lodLevel: number
  maxCitiesPerYear: number
  minPolityGdp: number
  minPolityPop: number
  rasterLayers: {
    gdp: string
    gini: string
    population: string
  }
  timelineSegments: Array<{
    citiesOnly?: boolean
    end: number
    start: number
    step: number
  }>
}

export interface PolityAccumulatorState {
  arch: GeomLodArchive
  area_by_gid: Map<number, number>
  border_mode: OverlayGraphCacheBorderMode
  entities: OverlayGraphPolityEntity[]
  entity_idx_by_atlas_eidx: Map<number, number>
  frames: OverlayGraphPolityFrame[]
  lvl: LoadedSubadminLevel
  resident_pages: LoadedGeomPage[]
  spans_by_gid: Map<number, Int32Array>
  string_idx_map: Map<string, number>
  strings: string[]
  years: number[]
}

export interface CompileOverlayGraphOptions {
  borders?: OverlayGraphCacheBorderMode[]
  cities_only?: boolean
  config_dir?: string
  force?: boolean
  polities_only?: boolean
  stadester_dataset?: string
}

let GRID_H = 1080
let GRID_W = 2160
let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')


/**
 * Builds sorted deduplicated polity and city timeline year grids from config segments and raster keyframes.
 *
 * @param {OverlayGraphPrebakeSettings} arg0_settings
 * @param {number[]} arg1_raster_years
 *
 * @returns {{ city_years: number[]; polity_years: number[] }}
 */
export function buildTimelineYearGrids (
  arg0_settings: OverlayGraphPrebakeSettings,
  arg1_raster_years: number[]
): { city_years: number[]; polity_years: number[] } {
  //Convert from parameters
  let raster_years = arg1_raster_years
  let settings = arg0_settings

  //Declare local instance variables
  let city_set = new Set<number>()
  let polity_set = new Set<number>()

  //Function body
  for (let i = 0; i < settings.timelineSegments.length; i++) {
    let seg = settings.timelineSegments[i]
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

  let city_years = Array.from(city_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  let polity_years = Array.from(polity_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  //Return statement
  return { city_years, polity_years }
}


/**
 * Compiles Stadestér Top-N city trajectories across all timeline years and writes the gzipped cache file.
 *
 * @param {string} [arg0_dataset='stadester_2.0']
 * @param {string} [arg1_config_dir]
 *
 * @returns {OverlayGraphCityCache}
 */
export function compileOverlayGraphCities (
  arg0_dataset?: string,
  arg1_config_dir?: string
): OverlayGraphCityCache {
  //Convert from parameters
  let config_dir = arg1_config_dir || path.join(PROJECT_ROOT, 'common')
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let dataset = (arg0_dataset || settings.defaultStadesterDataset || 'stadester_2.0').trim()

  //Declare local instance variables
  let frames: OverlayGraphCityFrame[] = []
  let key_idx_map = new Map<string, number>()
  let keys: string[] = []
  let max_cities = Math.max(20, Math.min(100, Math.round(settings.maxCitiesPerYear || 60)))
  let name_idx_map = new Map<string, number>()
  let names: string[] = []
  let region_idx_map = new Map<string, number>()
  let regions: string[] = []
  let start_ms = Date.now()
  let timeline = buildTimelineYearGrids(settings, [])
  let years = timeline.city_years

  //Function body
  console.log(`[OverlayGraphCompiler] Compiling Stadestér cities (${dataset}) across ${years.length} years (top ${max_cities}/yr)...`)

  let fast_res = compileFastBinaryCitiesGlobal(dataset, years, max_cities)
  if (fast_res) {
    frames = fast_res.frames
    keys = fast_res.keys
    names = fast_res.names
    regions = fast_res.regions
  } else {
    for (let i = 0; i < years.length; i++) {
      let yr = years[i]
      let top_cities = StadesterService.getLargestCitiesAtYear(dataset, yr, max_cities)
      let fk: number[] = []
      let fn: number[] = []
      let fp: number[] = []
      let fr: number[] = []

      for (let x = 0; x < top_cities.length; x++) {
        let c = top_cities[x]
        let pop_num = Math.round(Number(c.population || 0))
        if (pop_num <= 0)
          continue

        let key_str = String(c.key || c.id || c.name || '').trim()
        let name_str = String(c.name || key_str).trim()
        let region_str = String(c.region || '').trim()

        let k_idx = internString(key_idx_map, keys, key_str)
        let n_idx = internString(name_idx_map, names, name_str)
        let r_idx = region_str ? internString(region_idx_map, regions, region_str) : -1

        fk.push(k_idx)
        fn.push(n_idx)
        fp.push(pop_num)
        fr.push(r_idx)
      }

      frames.push({ k: fk, n: fn, p: fp, r: fr })
      if ((i + 1)%500 === 0 || i === years.length - 1)
        console.log(`[OverlayGraphCompiler] Cities ${dataset}: ${i + 1}/${years.length} years (${((Date.now() - start_ms)/1000).toFixed(1)}s)`)
    }
  }

  let payload: OverlayGraphCityCache = {
    compiled_at: new Date().toISOString(),
    dataset,
    frames,
    keys,
    max_cities_per_year: max_cities,
    names,
    regions,
    version: 1,
    years,
  }

  let out_path = getCitiesCachePath(dataset)
  writeGzipJsonAtomic(out_path, payload)
  console.log(`[OverlayGraphCompiler] Wrote ${out_path} (${(fs.statSync(out_path).size/1024).toFixed(1)} KiB) in ${((Date.now() - start_ms)/1000).toFixed(1)}s.`)

  //Return statement
  return payload
}


/**
 * Compiles one or both polity border datasets (`defacto`, `dejure`) in a single chronological raster pass,
 * strictly excluding military occupations and preserving exact 4K population-weighted Gini.
 *
 * @param {OverlayGraphCacheBorderMode[]} arg0_border_modes
 * @param {string} [arg1_config_dir]
 *
 * @returns {Record<string, OverlayGraphPolityCache>}
 */
export function compileOverlayGraphPolities (
  arg0_border_modes: OverlayGraphCacheBorderMode[],
  arg1_config_dir?: string
): Record<string, OverlayGraphPolityCache> {
  //Convert from parameters
  let border_modes: OverlayGraphCacheBorderMode[] = (arg0_border_modes && arg0_border_modes.length > 0) ? arg0_border_modes : ['defacto', 'dejure']
  let config_dir = arg1_config_dir || path.join(PROJECT_ROOT, 'common')

  //Declare local instance variables
  let accumulators: PolityAccumulatorState[] = []
  let out_map: Record<string, OverlayGraphPolityCache> = {}
  let registry: LayerRegistryCache
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let start_ms = Date.now()

  //Function body
  registry = loadAndParseLayers(config_dir)
  let gdp_layer = registry.layers[settings.rasterLayers.gdp]
  let pop_layer = registry.layers[settings.rasterLayers.population]
  let gini_layer = registry.layers[settings.rasterLayers.gini]

  if (!gdp_layer || !pop_layer || !gini_layer) {
    console.error('[OverlayGraphCompiler] Required raster layers (GDP_PPP, population_total, gini) were not found in layer registry.')
    return out_map
  }

  let gdp_map = buildYearFileMap(gdp_layer, registry.file_cache)
  let pop_map = buildYearFileMap(pop_layer, registry.file_cache)
  let gini_map = buildYearFileMap(gini_layer, registry.file_cache)

  let raster_years = Array.from(gdp_map.keys())
    .filter((arg0_y) => pop_map.has(arg0_y))
    .sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  if (raster_years.length === 0) {
    console.error('[OverlayGraphCompiler] No overlapping GDP_PPP and population_total raster keyframes found.')
    return out_map
  }

  let timeline = buildTimelineYearGrids(settings, raster_years)
  let polity_years = timeline.polity_years

  for (let i = 0; i < border_modes.length; i++) {
    let bm = border_modes[i]
    let acc = initPolityAccumulator(bm, settings.lodLevel)
    if (acc)
      accumulators.push(acc)
  }

  if (accumulators.length === 0) {
    console.error('[OverlayGraphCompiler] No Atlas subadmin_v3 ADM0 archives available to compile.')
    return out_map
  }

  console.log(
    `[OverlayGraphCompiler] Compiling [${accumulators.map((arg0_a) => arg0_a.border_mode).join(', ')}] ` +
    `across ${polity_years.length} years using ${raster_years.length} raster keyframes at ${GRID_W}x${GRID_H} (4K conservative)...`
  )

  //Chronological two-frame sliding raster window so each 4K PNG is decoded at most once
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

  for (let y_idx = 0; y_idx < polity_years.length; y_idx++) {
    let yr = polity_years[y_idx]
    while (rk_cursor + 1 < raster_years.length && raster_years[rk_cursor + 1] <= yr)
      rk_cursor++

    let y0 = raster_years[rk_cursor]
    let y1 = (rk_cursor + 1 < raster_years.length) ? raster_years[rk_cursor + 1] : y0

    let frame_a: CompiledRasterFrame
    let frame_b: CompiledRasterFrame | null = null
    let blend_t = 0

    if (yr <= y0 || y0 === y1) {
      frame_a = loadRasterKeyframe(y0)
      prev_frame = frame_a
      blend_t = 0
    } else if (yr >= y1) {
      frame_a = loadRasterKeyframe(y1)
      prev_frame = frame_a
      blend_t = 0
    } else {
      frame_a = loadRasterKeyframe(y0)
      prev_frame = frame_a
      frame_b = loadRasterKeyframe(y1)
      next_frame = frame_b
      blend_t = (yr - y0)/(y1 - y0)
    }

    let ts = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year: yr })
    for (let a = 0; a < accumulators.length; a++) {
      let acc = accumulators[a]
      let frame = evaluatePolitiesAtYear(acc, ts, frame_a, frame_b, blend_t, settings)
      acc.years.push(yr)
      acc.frames.push(frame)
    }

    if ((y_idx + 1)%250 === 0 || y_idx === polity_years.length - 1) {
      let elapsed = ((Date.now() - start_ms)/1000).toFixed(1)
      let span_counts = accumulators.map((arg0_a) => `${arg0_a.border_mode}:${arg0_a.spans_by_gid.size}`).join(', ')
      console.log(`[OverlayGraphCompiler] Polities ${y_idx + 1}/${polity_years.length} (yr=${yr}) [${span_counts} cached geoms] (${elapsed}s)`)
    }
  }

  for (let a = 0; a < accumulators.length; a++) {
    let acc = accumulators[a]
    let payload: OverlayGraphPolityCache = {
      border_mode: acc.border_mode,
      compiled_at: new Date().toISOString(),
      entities: acc.entities,
      frames: acc.frames,
      military_occupations_excluded: true,
      raster_grid: [GRID_W, GRID_H],
      strings: acc.strings,
      version: 1,
      years: acc.years,
    }
    let out_path = getPolityCachePath(acc.border_mode)
    writeGzipJsonAtomic(out_path, payload)
    out_map[acc.border_mode] = payload
    console.log(
      `[OverlayGraphCompiler] Wrote ${out_path} (${(fs.statSync(out_path).size/1024).toFixed(1)} KiB, ` +
      `${acc.entities.length} entities, ${acc.years.length} years).`
    )
  }

  //Return statement
  return out_map
}


/**
 * Runs the full Overlay Graph cache compilation (polities + cities).
 *
 * @param {CompileOverlayGraphOptions} [arg0_options]
 *
 * @returns {{ cities?: OverlayGraphCityCache; polities: Record<string, OverlayGraphPolityCache> }}
 */
export function compileOverlayGraphAll (
  arg0_options?: CompileOverlayGraphOptions
): { cities?: OverlayGraphCityCache; polities: Record<string, OverlayGraphPolityCache> } {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : {}

  //Declare local instance variables
  let borders = options.borders || ['defacto', 'dejure']
  let cities_out: OverlayGraphCityCache | undefined = undefined
  let config_dir = options.config_dir || path.join(PROJECT_ROOT, 'common')
  let polities_out: Record<string, OverlayGraphPolityCache> = {}

  //Function body
  if (!options.cities_only)
    polities_out = compileOverlayGraphPolities(borders, config_dir)

  if (!options.polities_only)
    cities_out = compileOverlayGraphCities(options.stadester_dataset, config_dir)

  //Return statement
  return { cities: cities_out, polities: polities_out }
}


/**
 * Builds a `year -> filepath` map from a parsed raster data layer and the layer registry file cache.
 *
 * @param {ParsedDataLayer} arg0_layer
 * @param {Map<string, string>} arg1_file_cache
 *
 * @returns {Map<number, string>}
 */
export function buildYearFileMap (
  arg0_layer: ParsedDataLayer,
  arg1_file_cache: Map<string, string>
): Map<number, string> {
  //Convert from parameters
  let file_cache = arg1_file_cache
  let layer = arg0_layer

  //Declare local instance variables
  let map = new Map<number, string>()

  //Function body
  if (!layer || !Array.isArray(layer.available_years))
    return map
  for (let i = 0; i < layer.available_years.length; i++) {
    let yr = Math.trunc(layer.available_years[i])
    let fp = file_cache.get(`${layer.id}:${yr}`)
    if (Number.isFinite(yr) && fp)
      map.set(yr, fp)
  }

  //Return statement
  return map
}


/**
 * Decodes a single 4K float32 RGBA GeoPNG into a raw unfiltered buffer and returns its DataView + stride metadata.
 *
 * @param {string | null} arg0_filepath
 *
 * @returns {{ dv: DataView; height: number; stride: number; width: number } | null}
 */
function decodeRawFloat32GeoPng (
  arg0_filepath: string | null
): { dv: DataView; height: number; stride: number; width: number } | null {
  //Convert from parameters
  let filepath = arg0_filepath

  //Guard clauses
  if (!filepath || !fs.existsSync(filepath))
    return null

  //Declare local instance variables
  let buf: Buffer

  //Function body
  try {
    buf = fs.readFileSync(filepath)
    if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47)
      return null

    let src_w = buf.readUInt32BE(16)
    let src_h = buf.readUInt32BE(20)
    let bit_depth = buf[24]
    let color_type = buf[25]
    let interlace = buf[28]

    if (bit_depth === 8 && color_type === 6 && interlace === 0) {
      let idat_chunks: Buffer[] = []
      let pos = 8
      while (pos + 12 <= buf.length) {
        let chunk_len = buf.readUInt32BE(pos)
        let chunk_type = buf.readUInt32BE(pos + 4)
        if (chunk_type === 0x49444154)
          idat_chunks.push(buf.subarray(pos + 8, pos + 8 + chunk_len))
        else if (chunk_type === 0x49454e44)
          break
        pos += 12 + chunk_len
      }
      let compressed = idat_chunks.length === 1 ? idat_chunks[0] : Buffer.concat(idat_chunks)
      let raw = zlib.inflateSync(compressed)
      let stride = src_w*4 + 1
      if (raw.length >= stride*src_h) {
        unfilterRgbaScanlinesInPlace(raw, src_w, src_h)
        //Return statement
        return {
          dv: new DataView(raw.buffer, raw.byteOffset, raw.byteLength),
          height: src_h,
          stride,
          width: src_w,
        }
      }
    }

    let img = decodeFastPng(buf)
    //Return statement
    return {
      dv: new DataView(img.data.buffer, img.data.byteOffset, img.data.byteLength),
      height: img.height,
      stride: img.width*4,
      width: img.width,
    }
  } catch (arg0_err) {
    console.error(`[OverlayGraphCompiler] Failed decoding GeoPNG ${filepath}:`, arg0_err)
    //Return statement
    return null
  }
}


/**
 * Decodes `GDP_PPP`, `population_total`, and `gini` at full 4K (`4320x2160`) simultaneously
 * and conservatively accumulates 2x2 blocks into `2160x1080` float grids so 4K population-weighted
 * Gini is preserved with zero urban-rural averaging distortion.
 *
 * @param {number} arg0_year
 * @param {string | null} arg1_gdp_fp
 * @param {string | null} arg2_pop_fp
 * @param {string | null} arg3_gini_fp
 *
 * @returns {CompiledRasterFrame}
 */
export function decodeTripleRaster4kTo2k (
  arg0_year: number,
  arg1_gdp_fp: string | null,
  arg2_pop_fp: string | null,
  arg3_gini_fp: string | null
): CompiledRasterFrame {
  //Convert from parameters
  let gdp_fp = arg1_gdp_fp
  let gini_fp = arg3_gini_fp
  let pop_fp = arg2_pop_fp
  let year = arg0_year

  //Declare local instance variables
  let gdp_arr = new Float32Array(GRID_W*GRID_H)
  let gdp_png = decodeRawFloat32GeoPng(gdp_fp)
  let gini_png = decodeRawFloat32GeoPng(gini_fp)
  let gini_pop_arr = new Float32Array(GRID_W*GRID_H)
  let pop_arr = new Float32Array(GRID_W*GRID_H)
  let pop_png = decodeRawFloat32GeoPng(pop_fp)
  let pop_w_gini_arr = new Float32Array(GRID_W*GRID_H)

  //Function body
  if (gdp_png) {
    let has_filter_byte = gdp_png.stride === gdp_png.width*4 + 1
    let off_shift = has_filter_byte ? 1 : 0
    let is_4k = gdp_png.width === 4320 && gdp_png.height === 2160
    let x_scale = GRID_W/gdp_png.width
    let y_scale = GRID_H/gdp_png.height
    for (let sy = 0; sy < gdp_png.height; sy++) {
      let dy = is_4k ? (sy >>> 1) : Math.min(GRID_H - 1, Math.floor(sy*y_scale))
      let dst_row = dy*GRID_W
      let row_off = sy*gdp_png.stride + off_shift
      for (let sx = 0; sx < gdp_png.width; sx++) {
        let v = gdp_png.dv.getFloat32(row_off + sx*4, false)
        if (v > 0 && v < 1e12) {
          let dx = is_4k ? (sx >>> 1) : Math.min(GRID_W - 1, Math.floor(sx*x_scale))
          gdp_arr[dst_row + dx] += v
        }
      }
    }
  }

  if (pop_png) {
    let pop_has_fb = pop_png.stride === pop_png.width*4 + 1
    let pop_shift = pop_has_fb ? 1 : 0
    let gini_compatible = Boolean(gini_png && gini_png.width === pop_png.width && gini_png.height === pop_png.height)
    let gini_shift = (gini_png && gini_png.stride === gini_png.width*4 + 1) ? 1 : 0
    let is_4k = pop_png.width === 4320 && pop_png.height === 2160
    let x_scale = GRID_W/pop_png.width
    let y_scale = GRID_H/pop_png.height

    for (let sy = 0; sy < pop_png.height; sy++) {
      let dy = is_4k ? (sy >>> 1) : Math.min(GRID_H - 1, Math.floor(sy*y_scale))
      let dst_row = dy*GRID_W
      let p_row_off = sy*pop_png.stride + pop_shift
      let g_row_off = gini_compatible ? (sy*gini_png!.stride + gini_shift) : 0

      for (let sx = 0; sx < pop_png.width; sx++) {
        let pv = pop_png.dv.getFloat32(p_row_off + sx*4, false)
        if (pv >= 0.01 && pv < 1e12) {
          let dx = is_4k ? (sx >>> 1) : Math.min(GRID_W - 1, Math.floor(sx*x_scale))
          let dst_idx = dst_row + dx
          pop_arr[dst_idx] += pv
          if (gini_compatible) {
            let gv = gini_png!.dv.getFloat32(g_row_off + sx*4, false)
            if (gv > 0 && gv <= 1.5) {
              gini_pop_arr[dst_idx] += gv*pv
              pop_w_gini_arr[dst_idx] += pv
            }
          }
        }
      }
    }
  }

  //Return statement
  return {
    gdp: gdp_arr,
    gini_pop: gini_pop_arr,
    pop: pop_arr,
    pop_w_gini: pop_w_gini_arr,
    year,
  }
}


/**
 * Decodes a single DVSB geometry ID into a GeoJSON Polygon/MultiPolygon from resident archive pages.
 *
 * @param {PolityAccumulatorState} arg0_acc
 * @param {number} arg1_gid
 *
 * @returns {{ coordinates: any; type: 'Polygon' | 'MultiPolygon' } | null}
 */
export function decodeSubadminGeometry (
  arg0_acc: PolityAccumulatorState,
  arg1_gid: number
): { coordinates: any; type: 'Polygon' | 'MultiPolygon' } | null {
  //Convert from parameters
  let acc = arg0_acc
  let gid = arg1_gid

  //Declare local instance variables
  let arch = acc.arch
  let pid = arch.geom_page_id[gid]
  let page = acc.resident_pages[pid]

  //Guard clauses
  if (!page)
    return null

  //Function body
  let word_off = arch.geom_page_off[gid] >>> 2
  let pc = arch.geom_poly_count[gid]
  let rc = arch.geom_ring_count[gid]
  let vc = arch.geom_vert_count[gid]
  let d_bytes = arch.geom_delta_bytes[gid]
  let r_word = word_off + pc
  let v_i16_start = (r_word + rc) << 1
  let delta_i16 = page.i16.subarray(v_i16_start, v_i16_start + (d_bytes >>> 1))
  let decoded_verts = decodeDeltaInt16ToFloat32(delta_i16, vc)
  let v_cursor = 0
  let polys: number[][][][] = new Array(pc)

  for (let p = 0; p < pc; p++) {
    let num_rings = page.u32[word_off + p]
    let rings: number[][][] = new Array(num_rings)
    for (let r = 0; r < num_rings; r++) {
      let nv = page.u32[r_word++]
      let ring: number[][] = new Array(nv)
      for (let v = 0; v < nv; v++)
        ring[v] = [decoded_verts[v_cursor++], decoded_verts[v_cursor++]]
      rings[r] = ring
    }
    polys[p] = rings
  }

  //Return statement
  return (pc === 1)
    ? { coordinates: polys[0] || [], type: 'Polygon' }
    : { coordinates: polys, type: 'MultiPolygon' }
}


/**
 * Evaluates all active non-military-occupation polities at timestamp `arg1_ts` across one or two bracketing raster frames.
 *
 * @param {PolityAccumulatorState} arg0_acc
 * @param {number} arg1_ts
 * @param {CompiledRasterFrame} arg2_frame_a
 * @param {CompiledRasterFrame | null} arg3_frame_b
 * @param {number} arg4_blend_t
 * @param {OverlayGraphPrebakeSettings} arg5_settings
 *
 * @returns {OverlayGraphPolityFrame}
 */
function evaluatePolitiesAtYear (
  arg0_acc: PolityAccumulatorState,
  arg1_ts: number,
  arg2_frame_a: CompiledRasterFrame,
  arg3_frame_b: CompiledRasterFrame | null,
  arg4_blend_t: number,
  arg5_settings: OverlayGraphPrebakeSettings
): OverlayGraphPolityFrame {
  //Convert from parameters
  let acc = arg0_acc
  let blend_t = arg4_blend_t
  let frame_a = arg2_frame_a
  let frame_b = arg3_frame_b
  let settings = arg5_settings
  let ts = arg1_ts

  //Declare local instance variables
  let a_arr: number[] = []
  let c_overrides: Record<string, number> = {}
  let e_arr: number[] = []
  let ent_end = acc.lvl.ent_end_ts
  let ent_kf_s = acc.lvl.ent_kf_start
  let ent_start = acc.lvl.ent_start_ts
  let g_arr: number[] = []
  let has_c_override = false
  let has_n_override = false
  let i_arr: number[] = []
  let kf_g_arr = acc.lvl.kf_geom_idx
  let kf_n_arr = acc.lvl.kf_name_str_idx
  let kf_rgb_arr = acc.lvl.kf_fill_rgba
  let kf_s_arr = acc.lvl.kf_start_ts
  let kf_sym_arr = acc.lvl.kf_sym_str_idx
  let n_ent = acc.lvl.ent_count
  let n_overrides: Record<string, number> = {}
  let p_arr: number[] = []
  let str_bytes = acc.lvl.str_bytes
  let str_offs = acc.lvl.str_offsets

  //Function body
  for (let eidx = 0; eidx < n_ent; eidx++) {
    if (ts < ent_start[eidx] || ts >= ent_end[eidx])
      continue

    let kf0 = ent_kf_s[eidx]
    let kf1 = ent_kf_s[eidx + 1]
    let active_k = -1
    for (let k = kf1 - 1; k >= kf0; k--) {
      if (kf_s_arr[k] <= ts) {
        active_k = k
        break
      }
    }
    if (active_k === -1)
      continue

    let gid = kf_g_arr[active_k]
    if (gid < 0)
      continue

    let n_si = kf_n_arr[active_k]
    let name = str_bytes.toString('utf8', str_offs[n_si], str_offs[n_si + 1]).trim()
    let sym_si = kf_sym_arr[active_k]
    let raw_sym = str_bytes.toString('utf8', str_offs[sym_si], str_offs[sym_si + 1])

    //Strictly exclude military occupations (both via control_type and coalition occupation names)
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
      } else if (kf_rgb_arr[active_k] === 0 && lower_raw.includes('polygonfill')) {
        try {
          let parsed_m = JSON.parse(raw_sym)
          prop_fill = String(parsed_m?.properties?.polygonFill || parsed_m?.properties?.color || '')
        } catch {}
      }
    }

    if (isMilitaryOccupation(control_type, name))
      continue

    let area_km2 = acc.area_by_gid.get(gid)
    let spans = acc.spans_by_gid.get(gid)
    if (!spans || area_km2 === undefined) {
      let geom = decodeSubadminGeometry(acc, gid)
      if (!spans) {
        spans = geom ? computePackedScanlineSpans(geom, GRID_W, GRID_H) : new Int32Array(0)
        acc.spans_by_gid.set(gid, spans)
      }
      if (area_km2 === undefined) {
        area_km2 = geom ? Math.round(calculateGeodesicArea(geom)) : 0
        acc.area_by_gid.set(gid, area_km2)
      }
    }
    if (spans.length === 0 && area_km2 <= 0)
      continue

    let sums = spans.length > 0
      ? sumSpansTripleCached(`${acc.border_mode}:${gid}`, spans, frame_a, frame_b, blend_t)
      : { gdp: 0, gini_pop: 0, pop: 0, pop_w_gini: 0 }
    if (sums.gdp <= settings.minPolityGdp && sums.pop < settings.minPolityPop && area_km2 < 500)
      continue

    let id_si = acc.lvl.ent_id_str_idx[eidx]
    let eid_str = str_bytes.toString('utf8', str_offs[id_si], str_offs[id_si + 1])
    let display_name = name || eid_str
    let fill_hex = resolvePolityHexColour(kf_rgb_arr[active_k], prop_fill, display_name)

    let ent_idx = acc.entity_idx_by_atlas_eidx.get(eidx)
    if (ent_idx === undefined) {
      ent_idx = acc.entities.length
      acc.entities.push({ c: fill_hex, id: eid_str, n: display_name })
      acc.entity_idx_by_atlas_eidx.set(eidx, ent_idx)
    } else {
      //Keep canonical entity name/colour synced to latest observed name, recording historical overrides
      let ent_rec = acc.entities[ent_idx]
      let row_idx = e_arr.length
      if (display_name && display_name !== ent_rec.n) {
        n_overrides[String(row_idx)] = internString(acc.string_idx_map, acc.strings, display_name)
        has_n_override = true
      }
      if (fill_hex && fill_hex !== ent_rec.c) {
        c_overrides[String(row_idx)] = internString(acc.string_idx_map, acc.strings, fill_hex)
        has_c_override = true
      }
    }

    let gini_pct = sums.pop_w_gini > 0 ? Math.round((sums.gini_pop/sums.pop_w_gini)*10000)/100 : -1

    a_arr.push(area_km2)
    e_arr.push(ent_idx)
    g_arr.push(Math.round(sums.gdp))
    i_arr.push(gini_pct)
    p_arr.push(Math.round(sums.pop))
  }

  let frame: OverlayGraphPolityFrame = {
    a: a_arr,
    e: e_arr,
    g: g_arr,
    i: i_arr,
    p: p_arr,
  }
  if (has_n_override)
    frame.n = n_overrides
  if (has_c_override)
    frame.c = c_overrides

  //Return statement
  return frame
}


/**
 * Resolves the on-disk cache path for a Stadestér cities overlay cache.
 *
 * @param {string} arg0_dataset
 * @param {string | null} [arg1_region_preset='world']
 *
 * @returns {string}
 */
export function getCitiesCachePath (
  arg0_dataset: string,
  arg1_region_preset?: string | null
): string {
  //Convert from parameters
  let dataset = String(arg0_dataset || 'stadester_2.0').trim()
  let region_preset = arg1_region_preset

  //Declare local instance variables
  let dir = getOverlayGraphCacheDir(region_preset)
  let safe_ds = dataset.replace(/[^A-Za-z0-9_-]+/g, '_')

  //Return statement
  return path.join(dir, `overlay_graph_cities_${safe_ds}.json.gz`)
}


/**
 * Resolves the on-disk cache path for a polity border dataset (`defacto` or `dejure`).
 *
 * @param {OverlayGraphCacheBorderMode} arg0_border_mode
 * @param {string | null} [arg1_region_preset='world']
 *
 * @returns {string}
 */
export function getPolityCachePath (
  arg0_border_mode: OverlayGraphCacheBorderMode,
  arg1_region_preset?: string | null
): string {
  //Convert from parameters
  let border_mode = arg0_border_mode
  let region_preset = arg1_region_preset

  //Declare local instance variables
  let dir = getOverlayGraphCacheDir(region_preset)

  //Return statement
  return path.join(dir, `overlay_graph_${border_mode}.json.gz`)
}


/**
 * Initialises an Atlas subadmin_v3 accumulator and preloads its selected LOD pages into RAM for fast scanlining.
 *
 * @param {OverlayGraphCacheBorderMode} arg0_border_mode
 * @param {number} arg1_lod_level
 *
 * @returns {PolityAccumulatorState | null}
 */
export function initPolityAccumulator (
  arg0_border_mode: OverlayGraphCacheBorderMode,
  arg1_lod_level: number
): PolityAccumulatorState | null {
  //Convert from parameters
  let border_mode = arg0_border_mode
  let lod_level = Math.max(0, Math.min(3, Math.trunc(arg1_lod_level || 1)))

  //Declare local instance variables
  let level_name: 'adm0_defacto' | 'adm0_dejure' = border_mode === 'dejure' ? 'adm0_dejure' : 'adm0_defacto'
  let lvl = loadSubadminLevel(level_name)

  //Guard clauses
  if (!lvl) {
    console.error(`[OverlayGraphCompiler] Failed to load subadmin_v3 level '${level_name}'.`)
    return null
  }

  //Function body
  let clamped_lod = Math.min(lod_level, lvl.geom_archives.length - 1)
  let arch = lvl.geom_archives[clamped_lod]
  let resident_pages: LoadedGeomPage[] = new Array(arch.page_count)

  if (arch.resident_pages && arch.resident_pages.length === arch.page_count) {
    resident_pages = arch.resident_pages
  } else if (arch.page_count > 0) {
    let data_start = arch.page_file_off[0]
    let last_end = arch.page_file_off[arch.page_count - 1] + arch.page_byte_len[arch.page_count - 1]
    let total_len = last_end - data_start
    let all_buf = Buffer.from(new ArrayBuffer(total_len))
    let fd = fs.openSync(arch.file_path, 'r')
    try {
      let read_pos = 0
      while (read_pos < total_len) {
        let n = fs.readSync(fd, all_buf, read_pos, total_len - read_pos, data_start + read_pos)
        if (n <= 0)
          break
        read_pos += n
      }
    } finally {
      fs.closeSync(fd)
    }
    for (let p = 0; p < arch.page_count; p++) {
      let rel = arch.page_file_off[p] - data_start
      let p_len = arch.page_byte_len[p]
      resident_pages[p] = wrapLoadedPage(all_buf.subarray(rel, rel + p_len))
    }
  }

  //Return statement
  return {
    arch,
    area_by_gid: new Map(),
    border_mode,
    entities: [],
    entity_idx_by_atlas_eidx: new Map(),
    frames: [],
    lvl,
    resident_pages,
    spans_by_gid: new Map(),
    string_idx_map: new Map(),
    strings: [],
    years: [],
  }
}


/**
 * Interns a string into a deduplicated string table and returns its integer index.
 *
 * @param {Map<string, number>} arg0_map
 * @param {string[]} arg1_table
 * @param {string} arg2_value
 *
 * @returns {number}
 */
export function internString (
  arg0_map: Map<string, number>,
  arg1_table: string[],
  arg2_value: string
): number {
  //Convert from parameters
  let map = arg0_map
  let table = arg1_table
  let value = arg2_value

  //Declare local instance variables
  let existing = map.get(value)

  //Guard clauses
  if (existing !== undefined)
    return existing

  //Function body
  let idx = table.length
  table.push(value)
  map.set(value, idx)

  //Return statement
  return idx
}


/**
 * Determines whether a polity keyframe represents a military occupation and must be excluded.
 *
 * @param {string} arg0_control_type
 * @param {string} arg1_name
 *
 * @returns {boolean}
 */
export function isMilitaryOccupation (arg0_control_type: string, arg1_name: string): boolean {
  //Convert from parameters
  let ct = String(arg0_control_type || '').toLowerCase().trim()
  let nm = String(arg1_name || '').toLowerCase().trim()

  //Return statement
  return ct === 'military occupation' || nm.includes('military occupation')
}


/**
 * Loads prebake timeline and raster settings from `common/overlay_graph/overlay_graph.json5`.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {OverlayGraphPrebakeSettings}
 */
export function loadOverlayGraphPrebakeSettings (arg0_config_dir?: string): OverlayGraphPrebakeSettings {
  //Convert from parameters
  let config_dir = arg0_config_dir || path.join(PROJECT_ROOT, 'common')

  //Declare local instance variables
  let cfg_path = path.join(config_dir, 'overlay_graph', 'overlay_graph.json5')
  let fallback: OverlayGraphPrebakeSettings = {
    defaultStadesterDataset: 'stadester_2.0',
    lodLevel: 1,
    maxCitiesPerYear: 60,
    minPolityGdp: 0,
    minPolityPop: 100,
    rasterLayers: {
      gdp: 'GDP_PPP',
      gini: 'gini',
      population: 'population_total',
    },
    timelineSegments: [
      { citiesOnly: true, end: -3501, start: -10000, step: 1 },
      { citiesOnly: false, end: 2026, start: -3500, step: 1 },
    ],
  }

  //Guard clauses
  if (!fs.existsSync(cfg_path))
    return fallback

  //Function body
  try {
    let parsed = JSON5.parse(fs.readFileSync(cfg_path, 'utf-8'))
    if (parsed?.prebake)
      return { ...fallback, ...parsed.prebake }
  } catch (arg0_err) {
    console.error('[OverlayGraphCompiler] Failed reading overlay_graph.json5:', arg0_err)
  }

  //Return statement
  return fallback
}


/**
 * Resolves a polity hex colour from DVSB packed RGBA, raw polygonFill string, or deterministic HSL hash fallback.
 *
 * @param {number} arg0_rgba
 * @param {string} arg1_prop_fill
 * @param {string} arg2_name
 *
 * @returns {string}
 */
export function resolvePolityHexColour (arg0_rgba: number, arg1_prop_fill: string, arg2_name: string): string {
  //Convert from parameters
  let name = String(arg2_name || '')
  let prop_fill = String(arg1_prop_fill || '').trim()
  let rgba = arg0_rgba

  //Function body
  if (rgba !== 0) {
    let r = ((rgba >>> 24) & 255).toString(16).padStart(2, '0')
    let g = ((rgba >>> 16) & 255).toString(16).padStart(2, '0')
    let b = ((rgba >>> 8) & 255).toString(16).padStart(2, '0')
    return `#${r}${g}${b}`
  }

  if (/^#[0-9a-fA-F]{6}$/.test(prop_fill))
    return prop_fill.toLowerCase()

  //Deterministic vivid fallback colour hashed from entity name
  let h = 2166136261
  for (let i = 0; i < name.length; i++)
    h = Math.imul(h ^ name.charCodeAt(i), 16777619) >>> 0
  let hue = h%360
  let sat = 0.62
  let light = 0.56
  let c = (1 - Math.abs(2*light - 1))*sat
  let x = c*(1 - Math.abs(((hue/60)%2) - 1))
  let m = light - c/2
  let r1 = 0
  let g1 = 0
  let b1 = 0
  if (hue < 60) { r1 = c; g1 = x; b1 = 0 }
  else if (hue < 120) { r1 = x; g1 = c; b1 = 0 }
  else if (hue < 180) { r1 = 0; g1 = c; b1 = x }
  else if (hue < 240) { r1 = 0; g1 = x; b1 = c }
  else if (hue < 300) { r1 = x; g1 = 0; b1 = c }
  else { r1 = c; g1 = 0; b1 = x }

  let hr = Math.round((r1 + m)*255).toString(16).padStart(2, '0')
  let hg = Math.round((g1 + m)*255).toString(16).padStart(2, '0')
  let hb = Math.round((b1 + m)*255).toString(16).padStart(2, '0')

  //Return statement
  return `#${hr}${hg}${hb}`
}


/**
 * Sums GDP, population, and 4K population-weighted Gini numerators/denominators across packed scanline spans,
 * blending linearly between bracketing raster keyframes when `arg2_frame_b` is supplied.
 *
 * @param {Int32Array} arg0_spans
 * @param {CompiledRasterFrame} arg1_frame_a
 * @param {CompiledRasterFrame | null} arg2_frame_b
 * @param {number} arg3_blend_t
 *
 * @returns {{ gdp: number; gini_pop: number; pop: number; pop_w_gini: number }}
 */
/**
 * Evaluates and caches per-`(frame, cache_key)` span sums on each `CompiledRasterFrame` so
 * annual intermediate years between consecutive raster keyframes blend in O(1) with bit-exact results.
 *
 * @param {string | number} arg0_cache_key
 * @param {Int32Array} arg1_spans
 * @param {CompiledRasterFrame} arg2_frame_a
 * @param {CompiledRasterFrame | null} arg3_frame_b
 * @param {number} arg4_blend_t
 *
 * @returns {TripleSpanSum}
 */
export function sumSpansTripleCached (
  arg0_cache_key: string | number,
  arg1_spans: Int32Array,
  arg2_frame_a: CompiledRasterFrame,
  arg3_frame_b: CompiledRasterFrame | null,
  arg4_blend_t: number
): TripleSpanSum {
  //Convert from parameters
  let blend_t = arg4_blend_t
  let cache_key = arg0_cache_key
  let frame_a = arg2_frame_a
  let frame_b = arg3_frame_b
  let spans = arg1_spans

  //Function body
  let getSingleFrameSum = (arg0_frame: CompiledRasterFrame): TripleSpanSum => {
    if (!arg0_frame.span_sum_cache)
      arg0_frame.span_sum_cache = new Map()
    let hit = arg0_frame.span_sum_cache.get(cache_key)
    if (hit)
      return hit
    let computed = sumSpansTriple(spans, arg0_frame, null, 0)
    arg0_frame.span_sum_cache.set(cache_key, computed)
    return computed
  }

  let sa = getSingleFrameSum(frame_a)
  if (!frame_b || blend_t <= 0)
    return sa

  let sb = getSingleFrameSum(frame_b)
  let inv_t = 1 - blend_t

  //Return statement
  return {
    gdp: sa.gdp*inv_t + sb.gdp*blend_t,
    gini_pop: sa.gini_pop*inv_t + sb.gini_pop*blend_t,
    pop: sa.pop*inv_t + sb.pop*blend_t,
    pop_w_gini: sa.pop_w_gini*inv_t + sb.pop_w_gini*blend_t,
  }
}


export function sumSpansTriple (
  arg0_spans: Int32Array,
  arg1_frame_a: CompiledRasterFrame,
  arg2_frame_b: CompiledRasterFrame | null,
  arg3_blend_t: number
): { gdp: number; gini_pop: number; pop: number; pop_w_gini: number } {
  //Convert from parameters
  let blend_t = arg3_blend_t
  let frame_a = arg1_frame_a
  let frame_b = arg2_frame_b
  let spans = arg0_spans

  //Declare local instance variables
  let gdp_a = frame_a.gdp
  let gini_pop_a = frame_a.gini_pop
  let pop_a = frame_a.pop
  let pop_wg_a = frame_a.pop_w_gini
  let sum_gdp_a = 0
  let sum_gp_a = 0
  let sum_pop_a = 0
  let sum_pwg_a = 0

  //Function body
  if (!frame_b || blend_t <= 0) {
    for (let i = 0; i < spans.length; i += 3) {
      let row_off = spans[i]*GRID_W
      let c0 = spans[i + 1]
      let c1 = spans[i + 2]
      for (let c = c0; c <= c1; c++) {
        let idx = row_off + c
        sum_gdp_a += gdp_a[idx]
        sum_pop_a += pop_a[idx]
        sum_gp_a += gini_pop_a[idx]
        sum_pwg_a += pop_wg_a[idx]
      }
    }
    //Return statement
    return { gdp: sum_gdp_a, gini_pop: sum_gp_a, pop: sum_pop_a, pop_w_gini: sum_pwg_a }
  }

  let gdp_b = frame_b.gdp
  let gini_pop_b = frame_b.gini_pop
  let pop_b = frame_b.pop
  let pop_wg_b = frame_b.pop_w_gini
  let sum_gdp_b = 0
  let sum_gp_b = 0
  let sum_pop_b = 0
  let sum_pwg_b = 0

  for (let i = 0; i < spans.length; i += 3) {
    let row_off = spans[i]*GRID_W
    let c0 = spans[i + 1]
    let c1 = spans[i + 2]
    for (let c = c0; c <= c1; c++) {
      let idx = row_off + c
      sum_gdp_a += gdp_a[idx]
      sum_pop_a += pop_a[idx]
      sum_gp_a += gini_pop_a[idx]
      sum_pwg_a += pop_wg_a[idx]

      sum_gdp_b += gdp_b[idx]
      sum_pop_b += pop_b[idx]
      sum_gp_b += gini_pop_b[idx]
      sum_pwg_b += pop_wg_b[idx]
    }
  }

  let inv_t = 1 - blend_t

  //Return statement
  return {
    gdp: sum_gdp_a*inv_t + sum_gdp_b*blend_t,
    gini_pop: sum_gp_a*inv_t + sum_gp_b*blend_t,
    pop: sum_pop_a*inv_t + sum_pop_b*blend_t,
    pop_w_gini: sum_pwg_a*inv_t + sum_pwg_b*blend_t,
  }
}


/**
 * Reconstructs RFC 2083 PNG scanline filters in-place for 4-byte-per-pixel RGBA buffers.
 *
 * @param {Buffer} arg0_raw
 * @param {number} arg1_width
 * @param {number} arg2_height
 *
 * @returns {void}
 */
function unfilterRgbaScanlinesInPlace (
  arg0_raw: Buffer,
  arg1_width: number,
  arg2_height: number
): void {
  //Convert from parameters
  let height = arg2_height
  let raw = arg0_raw
  let width = arg1_width

  //Declare local instance variables
  let bpp = 4
  let row_bytes = width*bpp
  let stride = row_bytes + 1

  //Function body
  for (let y = 0; y < height; y++) {
    let row_off = y*stride
    let filter_type = raw[row_off]
    if (filter_type === 0)
      continue

    let pix_off = row_off + 1
    let prev_off = pix_off - stride

    if (filter_type === 1) {
      for (let x = bpp; x < row_bytes; x++)
        raw[pix_off + x] = (raw[pix_off + x] + raw[pix_off + x - bpp]) & 0xff
    } else if (filter_type === 2) {
      if (y > 0) {
        for (let x = 0; x < row_bytes; x++)
          raw[pix_off + x] = (raw[pix_off + x] + raw[prev_off + x]) & 0xff
      }
    } else if (filter_type === 3) {
      for (let x = 0; x < row_bytes; x++) {
        let a = x >= bpp ? raw[pix_off + x - bpp] : 0
        let b = y > 0 ? raw[prev_off + x] : 0
        raw[pix_off + x] = (raw[pix_off + x] + ((a + b) >>> 1)) & 0xff
      }
    } else if (filter_type === 4) {
      for (let x = 0; x < row_bytes; x++) {
        let a = x >= bpp ? raw[pix_off + x - bpp] : 0
        let b = y > 0 ? raw[prev_off + x] : 0
        let c = (x >= bpp && y > 0) ? raw[prev_off + x - bpp] : 0
        let p = a + b - c
        let pa = Math.abs(p - a)
        let pb = Math.abs(p - b)
        let pc = Math.abs(p - c)
        let pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c)
        raw[pix_off + x] = (raw[pix_off + x] + pr) & 0xff
      }
    }
    raw[row_off] = 0
  }
}


/**
 * Atomically writes a JSON object as a level-6 gzipped file via a temporary sibling file.
 *
 * @param {string} arg0_out_path
 * @param {any} arg1_payload
 *
 * @returns {void}
 */
export function writeGzipJsonAtomic (arg0_out_path: string, arg1_payload: any): void {
  //Convert from parameters
  let out_path = arg0_out_path
  let payload = arg1_payload

  //Declare local instance variables
  let dir = path.dirname(out_path)
  let tmp_path = `${out_path}.tmp.${process.pid}.${Date.now()}`

  //Function body
  if (!fs.existsSync(dir))
    fs.mkdirSync(dir, { recursive: true })

  let json_buf = Buffer.from(JSON.stringify(payload), 'utf-8')
  let gz_buf = zlib.gzipSync(json_buf, { level: 6 })
  fs.writeFileSync(tmp_path, gz_buf)
  fs.renameSync(tmp_path, out_path)
}
