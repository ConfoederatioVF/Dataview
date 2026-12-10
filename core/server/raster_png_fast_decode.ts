import fs from 'fs'
import zlib from 'zlib'
import { decode as decodeFastPng } from 'fast-png'

export interface DecodedGeoPngResult {
  data: Float32Array
  global_sum: number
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
      //Sub
      for (let x = bpp; x < row_bytes; x++)
        raw[pix_off + x] = (raw[pix_off + x] + raw[pix_off + x - bpp]) & 0xff
    } else if (filter_type === 2) {
      //Up
      if (y > 0) {
        for (let x = 0; x < row_bytes; x++)
          raw[pix_off + x] = (raw[pix_off + x] + raw[prev_off + x]) & 0xff
      }
    } else if (filter_type === 3) {
      //Average
      for (let x = 0; x < row_bytes; x++) {
        let a = x >= bpp ? raw[pix_off + x - bpp] : 0
        let b = y > 0 ? raw[prev_off + x] : 0
        raw[pix_off + x] = (raw[pix_off + x] + ((a + b) >>> 1)) & 0xff
      }
    } else if (filter_type === 4) {
      //Paeth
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
 * Decodes and downsamples a big-endian float32 GeoPNG buffer in a single pass using native C zlib.
 * Accumulates exact Float64 full-resolution global sum and conservative downsampled Float32Array.
 *
 * @param {Buffer | Uint8Array} arg0_buf
 * @param {number} arg1_dst_w
 * @param {number} arg2_dst_h
 * @param {'average' | 'sum'} [arg3_method='sum']
 *
 * @returns {DecodedGeoPngResult}
 */
export function decodeAndDownsamplePngBuffer (
  arg0_buf: Buffer | Uint8Array,
  arg1_dst_w: number,
  arg2_dst_h: number,
  arg3_method?: 'average' | 'sum'
): DecodedGeoPngResult {
  //Convert from parameters
  let buf = Buffer.isBuffer(arg0_buf)
    ? arg0_buf
    : Buffer.from(arg0_buf.buffer, arg0_buf.byteOffset, arg0_buf.byteLength)
  let dst_h = arg2_dst_h
  let dst_w = arg1_dst_w
  let method = arg3_method || 'sum'

  //Guard clauses
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47)
    throw new Error('Invalid PNG header')

  //Declare local instance variables
  let bit_depth = buf[24]
  let color_type = buf[25]
  let counts: Uint32Array | null = method === 'average' ? new Uint32Array(dst_w*dst_h) : null
  let dst = new Float32Array(dst_w*dst_h)
  let global_sum = 0
  let idat_chunks: Buffer[] = []
  let interlace = buf[28]
  let pos = 8
  let src_h = buf.readUInt32BE(20)
  let src_w = buf.readUInt32BE(16)

  //Function body
  //Fast native-zlib path for standard non-interlaced 8-bit RGBA float32-packed GeoPNGs
  if (bit_depth === 8 && color_type === 6 && interlace === 0) {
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
      let dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
      let is_exact_4x4 = src_w === 4320 && src_h === 2160 && dst_w === 1080 && dst_h === 540

      if (is_exact_4x4 && method === 'sum') {
        for (let sy = 0; sy < src_h; sy++) {
          let dst_row = (sy >>> 2)*dst_w
          let row_off = sy*stride + 1
          for (let sx = 0; sx < src_w; sx++) {
            let v = dv.getFloat32(row_off + sx*4, false)
            if (v > 0 && v < 1e12) {
              dst[dst_row + (sx >>> 2)] += v
              global_sum += v
            }
          }
        }
      } else {
        let x_scale = dst_w/src_w
        let y_scale = dst_h/src_h
        for (let sy = 0; sy < src_h; sy++) {
          let dy = Math.min(dst_h - 1, Math.floor(sy*y_scale))
          let dst_row = dy*dst_w
          let row_off = sy*stride + 1
          for (let sx = 0; sx < src_w; sx++) {
            let v = dv.getFloat32(row_off + sx*4, false)
            if (v > 0 && v < 1e12) {
              let dx = Math.min(dst_w - 1, Math.floor(sx*x_scale))
              let dst_idx = dst_row + dx
              dst[dst_idx] += v
              global_sum += v
              if (counts)
                counts[dst_idx]++
            }
          }
        }
        if (counts) {
          for (let i = 0; i < dst.length; i++) {
            if (counts[i] > 1)
              dst[i] /= counts[i]
          }
        }
      }

      //Return statement
      return { data: dst, global_sum }
    }
  }

  //Fallback via fast-png for interlaced or non-RGBA formats
  let img = decodeFastPng(buf)
  let dv = new DataView(img.data.buffer, img.data.byteOffset, img.data.byteLength)
  let x_scale = dst_w/img.width
  let y_scale = dst_h/img.height

  for (let sy = 0; sy < img.height; sy++) {
    let dy = Math.min(dst_h - 1, Math.floor(sy*y_scale))
    let dst_row = dy*dst_w
    let src_row = sy*img.width
    for (let sx = 0; sx < img.width; sx++) {
      let v = dv.getFloat32((src_row + sx)*4, false)
      if (v > 0 && v < 1e12) {
        let dx = Math.min(dst_w - 1, Math.floor(sx*x_scale))
        let dst_idx = dst_row + dx
        dst[dst_idx] += v
        global_sum += v
        if (counts)
          counts[dst_idx]++
      }
    }
  }
  if (counts) {
    for (let i = 0; i < dst.length; i++) {
      if (counts[i] > 1)
        dst[i] /= counts[i]
    }
  }

  //Return statement
  return { data: dst, global_sum }
}

/**
 * Asynchronously reads a GeoPNG from disk and decodes + downsamples it via native zlib.
 *
 * @param {string} arg0_filepath
 * @param {number} arg1_dst_w
 * @param {number} arg2_dst_h
 * @param {'average' | 'sum'} [arg3_method='sum']
 *
 * @returns {Promise<DecodedGeoPngResult | null>}
 */
export async function decodeAndDownsampleGeoPngAsync (
  arg0_filepath: string,
  arg1_dst_w: number,
  arg2_dst_h: number,
  arg3_method?: 'average' | 'sum'
): Promise<DecodedGeoPngResult | null> {
  //Convert from parameters
  let dst_h = arg2_dst_h
  let dst_w = arg1_dst_w
  let filepath = arg0_filepath
  let method = arg3_method || 'sum'

  //Guard clauses
  if (!filepath)
    return null

  //Function body
  try {
    let buf = await fs.promises.readFile(filepath)
    //Return statement
    return decodeAndDownsamplePngBuffer(buf, dst_w, dst_h, method)
  } catch (arg0_err) {
    console.error(`[RasterPngFastDecode] Failed decoding ${filepath}:`, arg0_err)
    //Return statement
    return null
  }
}
