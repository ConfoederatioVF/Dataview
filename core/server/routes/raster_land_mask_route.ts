import fs from 'fs'
import zlib from 'zlib'
import { promisify } from 'util'
import { decode as decodeFastPng } from 'fast-png'
import type { IncomingMessage, ServerResponse } from 'http'
import type { ParsedUrlQuery } from 'querystring'
import type { LayerRegistryCache, ParsedDataLayer } from '../layer_parser.ts'

export interface RasterLandMaskRouteContext {
  query: ParsedUrlQuery
  registry: LayerRegistryCache
  req: IncomingMessage
  res: ServerResponse
}

interface CachedLandMaskEntry {
  gz: Buffer
  height: number
  mtime_ms: number
  snap_year: number
  width: number
}

let MAX_LAND_MASK_CACHE = 48
let gzipAsync = promisify(zlib.gzip)
let in_flight_masks = new Map<string, Promise<CachedLandMaskEntry | null>>()
let inflateAsync = promisify(zlib.inflate)
let land_mask_cache = new Map<string, CachedLandMaskEntry>()


/**
 * Builds a compact 1-bit-per-pixel land mask from a raw GeoPNG file where non-zero finite values mark land.
 *
 * @param {string} arg0_file_path
 * @param {string} arg1_encoding
 *
 * @returns {Promise<{ bits: Uint8Array; height: number; width: number } | null>}
 */
async function decodePngToBitPackedLandMaskAsync (
  arg0_file_path: string,
  arg1_encoding: string
): Promise<{ bits: Uint8Array; height: number; width: number } | null> {
  //Convert from parameters
  let encoding = arg1_encoding
  let file_path = arg0_file_path

  //Guard clauses
  if (!file_path)
    return null

  //Declare local instance variables
  let buf = await fs.promises.readFile(file_path)
  let is_float = encoding === 'float32' || encoding === 'float32_preserve_zero'

  //Function body
  //Fast native-zlib path for standard non-interlaced 8-bit RGBA GeoPNGs
  if (buf.length >= 33 && buf.readUInt32BE(0) === 0x89504e47) {
    let bit_depth = buf[24]
    let color_type = buf[25]
    let height = buf.readUInt32BE(20)
    let interlace = buf[28]
    let width = buf.readUInt32BE(16)

    if (bit_depth === 8 && color_type === 6 && interlace === 0 && width > 0 && height > 0) {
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
      let raw = await inflateAsync(compressed)
      let stride = width*4 + 1

      if (raw.length >= stride*height) {
        unfilterRgbaScanlinesInPlace(raw, width, height)
        let bits = new Uint8Array((width*height + 7) >>> 3)
        let pixel_idx = 0

        for (let y = 0; y < height; y++) {
          let row_off = y*stride + 1
          for (let x = 0; x < width; x++) {
            let off = row_off + x*4
            let raw_u32 = ((raw[off] << 24) | (raw[off + 1] << 16) | (raw[off + 2] << 8) | raw[off + 3]) >>> 0
            let is_land = is_float
              ? (raw_u32 !== 0 && raw_u32 !== 0x80000000 && ((raw_u32 & 0x7f800000) !== 0x7f800000))
              : (raw_u32 !== 0)
            if (is_land)
              bits[pixel_idx >>> 3] |= 1 << (pixel_idx & 7)
            pixel_idx++
          }
        }

        //Return statement
        return { bits, height, width }
      }
    }
  }

  //Fallback via fast-png for interlaced or non-RGBA GeoPNGs
  let img = decodeFastPng(buf)
  let channels = img.channels || 4
  let height = img.height
  let pixel_bytes = img.data
  let total_pixels = img.width*height
  let width = img.width
  let bits = new Uint8Array((total_pixels + 7) >>> 3)

  for (let i = 0; i < total_pixels; i++) {
    let off = i*channels
    let is_land = false
    if (channels >= 4) {
      let raw_u32 = ((pixel_bytes[off] << 24) | (pixel_bytes[off + 1] << 16) | (pixel_bytes[off + 2] << 8) | pixel_bytes[off + 3]) >>> 0
      is_land = is_float
        ? (raw_u32 !== 0 && raw_u32 !== 0x80000000 && ((raw_u32 & 0x7f800000) !== 0x7f800000))
        : (raw_u32 !== 0)
    } else if (channels === 3) {
      let raw_u32 = ((pixel_bytes[off] << 24) | (pixel_bytes[off + 1] << 16) | (pixel_bytes[off + 2] << 8)) >>> 0
      is_land = is_float
        ? (raw_u32 !== 0 && raw_u32 !== 0x80000000 && ((raw_u32 & 0x7f800000) !== 0x7f800000))
        : (raw_u32 !== 0)
    } else {
      is_land = pixel_bytes[off] !== 0
    }
    if (is_land)
      bits[i >>> 3] |= 1 << (i & 7)
  }

  //Return statement
  return { bits, height, width }
}


/**
 * Finds the nearest available integer year in a sorted array of keyframe years.
 *
 * @param {number[]} arg0_years
 * @param {number} arg1_target
 *
 * @returns {number | null}
 */
function findNearestYear (arg0_years: number[], arg1_target: number): number | null {
  //Convert from parameters
  let target = arg1_target
  let years = arg0_years

  //Guard clauses
  if (!years || years.length === 0)
    return null

  //Declare local instance variables
  let best = years[0]
  let best_diff = Math.abs(target - best)

  //Function body
  for (let i = 1; i < years.length; i++) {
    let diff = Math.abs(target - years[i])
    if (diff < best_diff) {
      best_diff = diff
      best = years[i]
    }
  }

  //Return statement
  return best
}


/**
 * Serves a gzipped 1-bit-per-pixel land mask binary derived from the configured mask layer (default `land_surface`)
 * snapped to the nearest available keyframe year so continuous layers can dim non-land pixels on the GPU and CPU.
 *
 * @param {RasterLandMaskRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleRasterLandMask (arg0_context: RasterLandMaskRouteContext): void {
  //Convert from parameters
  let query = arg0_context.query
  let registry = arg0_context.registry
  let req = arg0_context.req
  let res = arg0_context.res

  //Declare local instance variables
  let mask_layer_id = (typeof query.layer === 'string' && query.layer.trim().length > 0)
    ? query.layer.trim()
    : 'land_surface'
  let raw_year = parseFloat(String(query.year ?? '1950'))
  let requested_year = Number.isFinite(raw_year) ? Math.round(raw_year) : 1950
  let target_layer: ParsedDataLayer | undefined = registry.layers[mask_layer_id]

  //Guard clauses
  if (requested_year === 0)
    requested_year = 1

  if (!target_layer && mask_layer_id.includes('.')) {
    let parent_id = mask_layer_id.split('.')[0]
    let parent = registry.layers[parent_id]
    if (parent && parent.sub_layers)
      target_layer = parent.sub_layers.find((arg0_sub) => arg0_sub.id === mask_layer_id)
  }

  if (!target_layer || !target_layer.available_years || target_layer.available_years.length === 0) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: `Land mask layer not found: ${mask_layer_id}` }))
    return
  }

  let snap_year = findNearestYear(target_layer.available_years, requested_year)
  if (snap_year === null) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: `No keyframes available for land mask layer: ${mask_layer_id}` }))
    return
  }

  let file_path =
    registry.file_cache.get(`${mask_layer_id}:${snap_year}`) ||
    (snap_year === 1 ? registry.file_cache.get(`${mask_layer_id}:0`) : undefined) ||
    (snap_year === 0 ? registry.file_cache.get(`${mask_layer_id}:1`) : undefined)

  if (!file_path || !fs.existsSync(file_path)) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: `Land mask file not found for ${mask_layer_id} at year ${snap_year}` }))
    return
  }

  //Function body
  let cache_key = `${mask_layer_id}:${snap_year}`
  let encoding = target_layer.encoding || 'float32_preserve_zero'
  let resolved_path = file_path

  let loadEntryAsync = async (): Promise<CachedLandMaskEntry | null> => {
    let st = await fs.promises.stat(resolved_path)
    let mtime_ms = st.mtimeMs
    let cached = land_mask_cache.get(cache_key)
    if (cached && cached.mtime_ms === mtime_ms) {
      land_mask_cache.delete(cache_key)
      land_mask_cache.set(cache_key, cached)
      return cached
    }

    let existing = in_flight_masks.get(cache_key)
    if (existing)
      return existing

    let work = (async (): Promise<CachedLandMaskEntry | null> => {
      let decoded = await decodePngToBitPackedLandMaskAsync(resolved_path, encoding)
      if (!decoded)
        return null
      let gz = await gzipAsync(decoded.bits, { level: 6 })
      let next_entry: CachedLandMaskEntry = {
        gz,
        height: decoded.height,
        mtime_ms,
        snap_year: snap_year!,
        width: decoded.width,
      }
      land_mask_cache.delete(cache_key)
      for (; land_mask_cache.size >= MAX_LAND_MASK_CACHE;) {
        let oldest = land_mask_cache.keys().next().value
        if (oldest !== undefined)
          land_mask_cache.delete(oldest)
        else
          break
      }
      land_mask_cache.set(cache_key, next_entry)
      return next_entry
    })().finally(() => {
      if (in_flight_masks.get(cache_key) === work)
        in_flight_masks.delete(cache_key)
    })

    in_flight_masks.set(cache_key, work)
    return work
  }

  void loadEntryAsync()
    .then((arg0_entry) => {
      if (res.writableEnded || res.destroyed)
        return
      if (!arg0_entry) {
        res.statusCode = 500
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: `Failed to decode land mask for ${mask_layer_id}:${snap_year}` }))
        return
      }

      let accept_encoding = String(req.headers['accept-encoding'] || '')
      res.statusCode = 200
      res.setHeader('Cache-Control', 'public, max-age=3600')
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('X-Mask-Bit-Packed', '1')
      res.setHeader('X-Mask-Height', String(arg0_entry.height))
      res.setHeader('X-Mask-Snap-Year', String(arg0_entry.snap_year))
      res.setHeader('X-Mask-Width', String(arg0_entry.width))

      if (accept_encoding.includes('gzip')) {
        res.setHeader('Content-Encoding', 'gzip')
        res.setHeader('Vary', 'Accept-Encoding')
        res.end(arg0_entry.gz)
      } else {
        res.end(zlib.gunzipSync(arg0_entry.gz))
      }
    })
    .catch((arg0_err) => {
      if (res.writableEnded || res.destroyed)
        return
      console.error(`[RasterLandMask] Failed serving ${cache_key}:`, arg0_err)
      res.statusCode = 500
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Internal error generating land mask.' }))
    })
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
