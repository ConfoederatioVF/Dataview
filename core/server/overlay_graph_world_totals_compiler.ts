/**
 * Prebaked global raster total and continental distribution compiler for Overlay Graph
 * World Indicators and pre-polity continental fallbacks (`GDP_PPP`, `population_total`, and
 * 4K population-weighted `gini`) spanning the full raster timeline (10000 BC to Now),
 * strictly excluding Antarctica.
 *
 * @module core/server/overlay_graph_world_totals_compiler
 */

import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { decode as decodeFastPng } from 'fast-png'
import { loadAndParseLayers, type ParsedDataLayer } from './layer_parser.ts'
import { loadOverlayGraphPrebakeSettings } from './overlay_graph_compiler.ts'
import {
  buildContinentRasterMask,
  type CompiledContinentRasterMask,
} from './overlay_graph_continent_mask.ts'
import { getOverlayGraphCacheDir } from './overlay_graph_region_mask.ts'
import type {
  OverlayGraphContinentSeries,
  OverlayGraphWorldTotalsCache,
} from './overlay_graph_cache_types.ts'

interface DecodedFloat32Raster {
  dv: DataView
  height: number
  stride: number
  width: number
}

let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')


/**
 * Compiles global sums for `GDP_PPP` and `population_total` alongside per-continent
 * `GDP_PPP`, `population_total`, and 4K population-weighted `gini` (excluding Antarctica)
 * across all available raster keyframes and writes `overlay_graph_world_totals.json.gz` atomically.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {OverlayGraphWorldTotalsCache}
 */
export function compileOverlayGraphWorldTotals (
  arg0_config_dir?: string
): OverlayGraphWorldTotalsCache {
  //Convert from parameters
  let config_dir = arg0_config_dir || path.join(PROJECT_ROOT, 'common')

  //Declare local instance variables
  let continent_mask = buildContinentRasterMask(config_dir)
  let cont_count = continent_mask.continents.length
  let cont_series: OverlayGraphContinentSeries[] = []
  let gdp_totals: number[] = []
  let pop_totals: number[] = []
  let registry = loadAndParseLayers(config_dir)
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let start_ms = Date.now()
  let years_out: number[] = []

  //Function body
  for (let i = 0; i < cont_count; i++) {
    let def = continent_mask.continents[i]
    cont_series.push({
      c: def.colour,
      g: [],
      i: [],
      id: def.id,
      n: def.name,
      p: [],
    })
  }

  let gdp_layer = registry.layers[settings.rasterLayers.gdp]
  let gini_layer = registry.layers[settings.rasterLayers.gini]
  let pop_layer = registry.layers[settings.rasterLayers.population]
  let gdp_map = buildYearFileMap(gdp_layer, registry.file_cache)
  let gini_map = buildYearFileMap(gini_layer, registry.file_cache)
  let pop_map = buildYearFileMap(pop_layer, registry.file_cache)

  let year_set = new Set<number>()
  gdp_map.forEach((_arg0_fp, arg1_yr) => year_set.add(arg1_yr))
  pop_map.forEach((_arg0_fp, arg1_yr) => year_set.add(arg1_yr))
  let all_years = Array.from(year_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  console.log(
    `[OverlayGraphWorldTotals] Compiling global & ${cont_count}-continent (excl. Antarctica) ` +
    `GDP_PPP, population_total, and 4K pop-weighted Gini across ${all_years.length} raster keyframes...`
  )

  for (let i = 0; i < all_years.length; i++) {
    let yr = all_years[i]
    let sample = accumulateWorldAndContinentsAtYear(
      gdp_map.get(yr) || null,
      pop_map.get(yr) || null,
      gini_map.get(yr) || null,
      continent_mask
    )

    years_out.push(yr)
    gdp_totals.push(sample.world_gdp)
    pop_totals.push(sample.world_pop)

    for (let x = 0; x < cont_count; x++) {
      let ser = cont_series[x]
      ser.g.push(Math.round(sample.cont_gdp[x]))
      ser.p.push(Math.round(sample.cont_pop[x]))
      let gini_pct = sample.cont_pop_w_gini[x] > 0
        ? Math.round((sample.cont_gini_pop[x]/sample.cont_pop_w_gini[x])*10000)/100
        : -1
      ser.i.push(gini_pct)
    }

    if ((i + 1)%50 === 0 || i === all_years.length - 1) {
      console.log(
        `[OverlayGraphWorldTotals] ${i + 1}/${all_years.length} ` +
        `(yr=${yr}, gdp=${sample.world_gdp}, pop=${sample.world_pop}) ` +
        `(${((Date.now() - start_ms)/1000).toFixed(1)}s)`
      )
    }
  }

  let payload: OverlayGraphWorldTotalsCache = {
    compiled_at: new Date().toISOString(),
    continents: cont_series,
    gdp: gdp_totals,
    pop: pop_totals,
    version: 2,
    years: years_out,
  }

  let out_path = getWorldTotalsCachePath()
  let dir = path.dirname(out_path)
  if (!fs.existsSync(dir))
    fs.mkdirSync(dir, { recursive: true })
  let tmp_path = `${out_path}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmp_path, zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf-8'), { level: 6 }))
  fs.renameSync(tmp_path, out_path)

  console.log(
    `[OverlayGraphWorldTotals] Wrote ${out_path} (${(fs.statSync(out_path).size/1024).toFixed(1)} KiB) ` +
    `in ${((Date.now() - start_ms)/1000).toFixed(1)}s.`
  )

  //Return statement
  return payload
}


/**
 * Returns the canonical cache path for prebaked global or regional totals.
 *
 * @param {string | null} [arg0_region_preset='world']
 *
 * @returns {string}
 */
export function getWorldTotalsCachePath (arg0_region_preset?: string | null): string {
  //Convert from parameters
  let region_preset = arg0_region_preset

  //Declare local instance variables
  let dir = getOverlayGraphCacheDir(region_preset)

  //Return statement
  return path.join(dir, 'overlay_graph_world_totals.json.gz')
}


/**
 * Decodes `GDP_PPP`, `population_total`, and `gini` at full 4K resolution for a single keyframe
 * and accumulates global totals plus per-continent totals (excluding Antarctica).
 *
 * @param {string | null} arg0_gdp_fp
 * @param {string | null} arg1_pop_fp
 * @param {string | null} arg2_gini_fp
 * @param {CompiledContinentRasterMask} arg3_mask
 *
 * @returns {{ cont_gdp: Float64Array; cont_gini_pop: Float64Array; cont_pop: Float64Array; cont_pop_w_gini: Float64Array; world_gdp: number; world_pop: number }}
 */
function accumulateWorldAndContinentsAtYear (
  arg0_gdp_fp: string | null,
  arg1_pop_fp: string | null,
  arg2_gini_fp: string | null,
  arg3_mask: CompiledContinentRasterMask
): {
  cont_gdp: Float64Array
  cont_gini_pop: Float64Array
  cont_pop: Float64Array
  cont_pop_w_gini: Float64Array
  world_gdp: number
  world_pop: number
} {
  //Convert from parameters
  let gdp_fp = arg0_gdp_fp
  let gini_fp = arg2_gini_fp
  let mask = arg3_mask
  let pop_fp = arg1_pop_fp

  //Declare local instance variables
  let cont_count = mask.continents.length
  let cont_gdp = new Float64Array(cont_count)
  let cont_gini_pop = new Float64Array(cont_count)
  let cont_pop = new Float64Array(cont_count)
  let cont_pop_w_gini = new Float64Array(cont_count)
  let gdp_png = decodeRawFloat32GeoPng(gdp_fp)
  let gini_png = decodeRawFloat32GeoPng(gini_fp)
  let grid = mask.grid
  let mask_h = mask.height
  let mask_w = mask.width
  let pop_png = decodeRawFloat32GeoPng(pop_fp)
  let world_gdp_sum = 0
  let world_pop_sum = 0

  //Function body
  if (gdp_png) {
    let off_shift = gdp_png.stride === gdp_png.width*4 + 1 ? 1 : 0
    let is_2x = gdp_png.width === mask_w*2 && gdp_png.height === mask_h*2
    let x_scale = mask_w/gdp_png.width
    let y_scale = mask_h/gdp_png.height

    for (let sy = 0; sy < gdp_png.height; sy++) {
      let dy = is_2x ? (sy >>> 1) : Math.min(mask_h - 1, Math.floor(sy*y_scale))
      let mask_row = dy*mask_w
      let row_off = sy*gdp_png.stride + off_shift
      for (let sx = 0; sx < gdp_png.width; sx++) {
        let v = gdp_png.dv.getFloat32(row_off + sx*4, false)
        if (v > 0 && v < 1e12) {
          world_gdp_sum += v
          let dx = is_2x ? (sx >>> 1) : Math.min(mask_w - 1, Math.floor(sx*x_scale))
          let cid = grid[mask_row + dx]
          if (cid >= 0)
            cont_gdp[cid] += v
        }
      }
    }
  }

  if (pop_png) {
    let pop_shift = pop_png.stride === pop_png.width*4 + 1 ? 1 : 0
    let gini_compat = Boolean(gini_png && gini_png.width === pop_png.width && gini_png.height === pop_png.height)
    let gini_shift = (gini_png && gini_png.stride === gini_png.width*4 + 1) ? 1 : 0
    let is_2x = pop_png.width === mask_w*2 && pop_png.height === mask_h*2
    let x_scale = mask_w/pop_png.width
    let y_scale = mask_h/pop_png.height

    for (let sy = 0; sy < pop_png.height; sy++) {
      let dy = is_2x ? (sy >>> 1) : Math.min(mask_h - 1, Math.floor(sy*y_scale))
      let mask_row = dy*mask_w
      let p_row_off = sy*pop_png.stride + pop_shift
      let g_row_off = gini_compat ? (sy*gini_png!.stride + gini_shift) : 0

      for (let sx = 0; sx < pop_png.width; sx++) {
        let pv = pop_png.dv.getFloat32(p_row_off + sx*4, false)
        if (pv > 0 && pv < 1e12) {
          world_pop_sum += pv
          if (pv >= 0.01) {
            let dx = is_2x ? (sx >>> 1) : Math.min(mask_w - 1, Math.floor(sx*x_scale))
            let cid = grid[mask_row + dx]
            if (cid >= 0) {
              cont_pop[cid] += pv
              if (gini_compat) {
                let gv = gini_png!.dv.getFloat32(g_row_off + sx*4, false)
                if (gv > 0 && gv <= 1.5) {
                  cont_gini_pop[cid] += gv*pv
                  cont_pop_w_gini[cid] += pv
                }
              }
            }
          }
        }
      }
    }
  }

  //Return statement
  return {
    cont_gdp,
    cont_gini_pop,
    cont_pop,
    cont_pop_w_gini,
    world_gdp: Math.round(world_gdp_sum),
    world_pop: Math.round(world_pop_sum),
  }
}


/**
 * Builds a `year -> filepath` map from a parsed raster data layer and file cache.
 *
 * @param {ParsedDataLayer | undefined} arg0_layer
 * @param {Map<string, string>} arg1_file_cache
 *
 * @returns {Map<number, string>}
 */
function buildYearFileMap (
  arg0_layer: ParsedDataLayer | undefined,
  arg1_file_cache: Map<string, string>
): Map<number, string> {
  //Convert from parameters
  let file_cache = arg1_file_cache
  let layer = arg0_layer

  //Declare local instance variables
  let map = new Map<number, string>()

  //Guard clauses
  if (!layer || !Array.isArray(layer.available_years))
    return map

  //Function body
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
 * @returns {DecodedFloat32Raster | null}
 */
function decodeRawFloat32GeoPng (arg0_filepath: string | null): DecodedFloat32Raster | null {
  //Convert from parameters
  let filepath = arg0_filepath

  //Guard clauses
  if (!filepath || !fs.existsSync(filepath))
    return null

  //Function body
  try {
    let buf = fs.readFileSync(filepath)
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
      for (; pos + 12 <= buf.length;) {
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
    console.error(`[OverlayGraphWorldTotals] Failed decoding ${filepath}:`, arg0_err)
    //Return statement
    return null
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
