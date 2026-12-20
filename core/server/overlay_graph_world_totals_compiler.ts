/**
 * Prebaked global raster total compiler for Overlay Graph World Indicators (`GDP_PPP` and
 * `population_total`) spanning the full raster timeline (10000 BC to Now), independent of
 * when Atlas historical polity borders begin.
 *
 * @module core/server/overlay_graph_world_totals_compiler
 */

import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { decode as decodeFastPng } from 'fast-png'
import { FilepathDefines } from './filepath_defines.ts'
import { loadAndParseLayers, type ParsedDataLayer } from './layer_parser.ts'
import { loadOverlayGraphPrebakeSettings } from './overlay_graph_compiler.ts'
import type { OverlayGraphWorldTotalsCache } from './overlay_graph_cache_types.ts'

let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')


/**
 * Compiles global sums for `GDP_PPP` and `population_total` across all available raster
 * keyframes and writes `overlay_graph_world_totals.json.gz` atomically.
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
  let gdp_totals: number[] = []
  let pop_totals: number[] = []
  let registry = loadAndParseLayers(config_dir)
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let start_ms = Date.now()
  let years_out: number[] = []

  //Function body
  let gdp_layer = registry.layers[settings.rasterLayers.gdp]
  let pop_layer = registry.layers[settings.rasterLayers.population]
  let gdp_map = buildYearFileMap(gdp_layer, registry.file_cache)
  let pop_map = buildYearFileMap(pop_layer, registry.file_cache)

  let year_set = new Set<number>()
  gdp_map.forEach((_arg0_fp, arg1_yr) => year_set.add(arg1_yr))
  pop_map.forEach((_arg0_fp, arg1_yr) => year_set.add(arg1_yr))
  let all_years = Array.from(year_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  console.log(`[OverlayGraphWorldTotals] Compiling global GDP_PPP and population_total sums across ${all_years.length} raster keyframes...`)

  for (let i = 0; i < all_years.length; i++) {
    let yr = all_years[i]
    let g_sum = sumFloat32GeoPng(gdp_map.get(yr) || null)
    let p_sum = sumFloat32GeoPng(pop_map.get(yr) || null)
    years_out.push(yr)
    gdp_totals.push(g_sum)
    pop_totals.push(p_sum)

    if ((i + 1)%50 === 0 || i === all_years.length - 1)
      console.log(`[OverlayGraphWorldTotals] ${i + 1}/${all_years.length} (yr=${yr}, gdp=${g_sum}, pop=${p_sum}) (${((Date.now() - start_ms)/1000).toFixed(1)}s)`)
  }

  let payload: OverlayGraphWorldTotalsCache = {
    compiled_at: new Date().toISOString(),
    gdp: gdp_totals,
    pop: pop_totals,
    version: 1,
    years: years_out,
  }

  let out_path = getWorldTotalsCachePath()
  let dir = path.dirname(out_path)
  if (!fs.existsSync(dir))
    fs.mkdirSync(dir, { recursive: true })
  let tmp_path = `${out_path}.tmp.${process.pid}.${Date.now()}`
  fs.writeFileSync(tmp_path, zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf-8'), { level: 6 }))
  fs.renameSync(tmp_path, out_path)

  console.log(`[OverlayGraphWorldTotals] Wrote ${out_path} (${(fs.statSync(out_path).size/1024).toFixed(1)} KiB) in ${((Date.now() - start_ms)/1000).toFixed(1)}s.`)

  //Return statement
  return payload
}


/**
 * Returns the canonical cache path for prebaked global world totals.
 *
 * @returns {string}
 */
export function getWorldTotalsCachePath (): string {
  //Declare local instance variables
  let defines = FilepathDefines.get()
  let dir = defines.root_folders.l_overlay_graph || path.join(PROJECT_ROOT, 'data', 'overlay_graph')

  //Return statement
  return path.join(dir, 'overlay_graph_world_totals.json.gz')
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
 * Sums all valid positive float32 big-endian values in a 4K RGBA GeoPNG.
 *
 * @param {string | null} arg0_filepath
 *
 * @returns {number}
 */
function sumFloat32GeoPng (arg0_filepath: string | null): number {
  //Convert from parameters
  let filepath = arg0_filepath

  //Guard clauses
  if (!filepath || !fs.existsSync(filepath))
    return 0

  //Function body
  try {
    let buf = fs.readFileSync(filepath)
    if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47)
      return 0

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
        let dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
        let sum = 0
        for (let y = 0; y < src_h; y++) {
          let row_off = y*stride + 1
          for (let x = 0; x < src_w; x++) {
            let v = dv.getFloat32(row_off + x*4, false)
            if (v > 0 && v < 1e12)
              sum += v
          }
        }
        //Return statement
        return Math.round(sum)
      }
    }

    let img = decodeFastPng(buf)
    let dv = new DataView(img.data.buffer, img.data.byteOffset, img.data.byteLength)
    let sum = 0
    for (let i = 0; i < img.data.length; i += 4) {
      let v = dv.getFloat32(i, false)
      if (v > 0 && v < 1e12)
        sum += v
    }

    //Return statement
    return Math.round(sum)
  } catch (arg0_err) {
    console.error(`[OverlayGraphWorldTotals] Failed decoding ${filepath}:`, arg0_err)
    //Return statement
    return 0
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
