import crypto from 'crypto'
import fs from 'fs'
import zlib from 'zlib'
import { parentPort } from 'worker_threads'
import { decode as decodeFastPng } from 'fast-png'
import {
  computeRasterFullStats,
  encodeDvrasDiskFile,
  encodeDvrsWireFrame,
  type RasterEncodingName,
} from './raster_pyramid_format.ts'
import { encodeDvrsV2WireFrame } from './raster_v2_codec.ts'

export interface PyramidCompileTask {
  can_be_uninhabited: boolean
  covariate_path?: string
  covariate_y_offset?: number
  disk_path: string
  encoding: RasterEncodingName
  file_path: string
  is_categorical: boolean
  is_land_surface: boolean
  is_pop_layer: boolean
  lod0_h: number
  lod0_w: number
  mask_path?: string
  mask_threshold?: number
  min_threshold?: number
  pixel_offset_y?: number
  stripe_count?: number
  v2_only?: boolean
}

export interface PyramidCompileResult {
  codec?: number
  error?: string
  full_v2_wire?: Uint8Array
  full_wire?: Uint8Array
  lod0_wire?: Uint8Array
  mask_mtime_ms: number
  mask_sha1?: string
  mask_size?: number
  ok: boolean
  source_mtime_ms: number
  source_sha1?: string
  source_size?: number
}

//Per-worker cache for decoded population mask bitset so compiling dozens of Eoscala/Velkscala layers for the same year avoids re-decoding population_total
let cached_mask_key = ''
let cached_mask_mtime = 0
let cached_mask_sha1 = ''
let cached_mask_size = 0
let cached_mask_data: Float32Array | null = null

/**
 * Reconstructs RFC 2083 PNG scanline filters in-place for 4-byte RGBA buffers.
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
 * Decodes a GeoPNG buffer into an exact Float32Array matching client decoder.ts bit-for-bit,
 * using native C zlib inflate on standard 8-bit RGBA PNGs.
 *
 * @param {Buffer} arg0_buf
 * @param {RasterEncodingName} arg1_encoding
 * @param {number} [arg2_min_threshold]
 *
 * @returns {{ data: Float32Array; height: number; width: number }}
 */
function decodeGeoPngExact (
  arg0_buf: Buffer,
  arg1_encoding: RasterEncodingName,
  arg2_min_threshold?: number
): { data: Float32Array; height: number; width: number } {
  //Convert from parameters
  let buf = arg0_buf
  let encoding = arg1_encoding
  let min_threshold = arg2_min_threshold

  //Guard clauses
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47)
    throw new Error('Invalid PNG header')

  //Declare local instance variables
  let bit_depth = buf[24]
  let color_type = buf[25]
  let height = buf.readUInt32BE(20)
  let interlace = buf[28]
  let preserve_zero = encoding === 'float32_preserve_zero'
  let total_cells = buf.readUInt32BE(16)*height
  let width = buf.readUInt32BE(16)

  //Function body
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
    let stride = width*4 + 1

    if (raw.length >= stride*height) {
      unfilterRgbaScanlinesInPlace(raw, width, height)
      let output = new Float32Array(total_cells)
      let output_u32 = new Uint32Array(output.buffer)

      if (encoding === 'float32' || encoding === 'float32_preserve_zero') {
        for (let y = 0; y < height; y++) {
          let src_off = y*stride + 1
          let dst_row = y*width
          for (let x = 0; x < width; x++) {
            let b0 = raw[src_off]
            let b1 = raw[src_off + 1]
            let b2 = raw[src_off + 2]
            let b3 = raw[src_off + 3]
            src_off += 4

            if ((b0 | b1 | b2 | b3) === 0) {
              output[dst_row + x] = preserve_zero ? 0 : Number.NaN
              continue
            }

            let idx = dst_row + x
            output_u32[idx] = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0
            let val = output[idx]
            if (
              Number.isNaN(val) ||
              !Number.isFinite(val) ||
              (!preserve_zero && val === 0) ||
              (min_threshold !== undefined && val < min_threshold)
            ) {
              output[idx] = Number.NaN
            }
          }
        }
      } else if (encoding === 'uint32') {
        for (let y = 0; y < height; y++) {
          let src_off = y*stride + 1
          let dst_row = y*width
          for (let x = 0; x < width; x++) {
            let b0 = raw[src_off]
            let b1 = raw[src_off + 1]
            let b2 = raw[src_off + 2]
            let b3 = raw[src_off + 3]
            src_off += 4
            output[dst_row + x] = (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)
          }
        }
      } else {
        for (let y = 0; y < height; y++) {
          let src_off = y*stride + 1
          let dst_row = y*width
          for (let x = 0; x < width; x++) {
            let b0 = raw[src_off]
            let b1 = raw[src_off + 1]
            let b2 = raw[src_off + 2]
            let b3 = raw[src_off + 3]
            src_off += 4
            if ((b0 | b1 | b2 | b3) === 0) {
              output[dst_row + x] = Number.NaN
              continue
            }
            let val = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) | 0
            output[dst_row + x] = val === 0 ? Number.NaN : val
          }
        }
      }

      //Return statement
      return { data: output, height, width }
    }
  }

  //Fallback via fast-png for non-RGBA / interlaced PNGs
  let png: any = decodeFastPng(buf)
  let pw = png.width
  let ph = png.height
  let channels = png.channels || 4
  let pbytes: Uint8Array = png.data
  let dv = new DataView(pbytes.buffer, pbytes.byteOffset, pbytes.byteLength)
  let out = new Float32Array(pw*ph)
  let shared = new ArrayBuffer(4)
  let sv = new DataView(shared)

  for (let i = 0; i < pw*ph; i++) {
    let bo = i*channels
    let val: number
    if (channels >= 4) {
      if (encoding === 'float32' || encoding === 'float32_preserve_zero') {
        val = dv.getFloat32(bo, false)
        if (Number.isNaN(val) || !Number.isFinite(val) || (!preserve_zero && val === 0) || (min_threshold !== undefined && val < min_threshold))
          val = Number.NaN
      } else if (encoding === 'uint32') {
        val = ((pbytes[bo] << 24) | (pbytes[bo + 1] << 16) | (pbytes[bo + 2] << 8) | pbytes[bo + 3]) >>> 0
      } else {
        val = ((pbytes[bo] << 24) | (pbytes[bo + 1] << 16) | (pbytes[bo + 2] << 8) | pbytes[bo + 3]) | 0
        if (val === 0)
          val = Number.NaN
      }
    } else if (channels === 3) {
      if (encoding === 'float32' || encoding === 'float32_preserve_zero') {
        sv.setUint8(0, pbytes[bo])
        sv.setUint8(1, pbytes[bo + 1])
        sv.setUint8(2, pbytes[bo + 2])
        sv.setUint8(3, 0)
        val = sv.getFloat32(0, false)
        if (Number.isNaN(val) || !Number.isFinite(val) || (!preserve_zero && val === 0) || (min_threshold !== undefined && val < min_threshold))
          val = Number.NaN
      } else {
        val = ((pbytes[bo] << 16) | (pbytes[bo + 1] << 8) | pbytes[bo + 2]) >>> 0
        if (encoding !== 'uint32' && val === 0)
          val = Number.NaN
      }
    } else {
      val = pbytes[bo]
      if (encoding !== 'uint32' && val === 0)
        val = Number.NaN
    }
    out[i] = val
  }

  //Return statement
  return { data: out, height: ph, width: pw }
}


/**
 * Shifts a Float32Array raster north by arg3_pixels rows, filling south rows with NaN.
 *
 * @param {Float32Array} arg0_src
 * @param {number} arg1_w
 * @param {number} arg2_h
 * @param {number} arg3_pixels
 *
 * @returns {Float32Array}
 */
function shiftFloat32North (
  arg0_src: Float32Array,
  arg1_w: number,
  arg2_h: number,
  arg3_pixels: number
): Float32Array {
  //Convert from parameters
  let h = arg2_h
  let pixels = Math.max(0, Math.round(arg3_pixels))
  let src = arg0_src
  let w = arg1_w

  //Guard clauses
  if (pixels === 0)
    return src

  //Declare local instance variables
  let dst = new Float32Array(w*h)

  //Function body
  dst.fill(Number.NaN)
  for (let r = 0; r < h; r++) {
    let src_r = r + pixels
    if (src_r < h) {
      let dst_off = r*w
      let src_off = src_r*w
      dst.set(src.subarray(src_off, src_off + w), dst_off)
    }
  }

  //Return statement
  return dst
}


/**
 * Builds a numerically valid LOD0 preview grid from a full-resolution Float32Array.
 * Preserves discrete integer class IDs for categoricals, triphase sign for land surface,
 * and valid-cell averages for continuous scientific indicators.
 *
 * @param {Float32Array} arg0_src
 * @param {number} arg1_src_w
 * @param {number} arg2_src_h
 * @param {number} arg3_dst_w
 * @param {number} arg4_dst_h
 * @param {boolean} arg5_is_categorical
 * @param {boolean} arg6_is_land_surface
 *
 * @returns {Float32Array}
 */
function buildLod0NumericGrid (
  arg0_src: Float32Array,
  arg1_src_w: number,
  arg2_src_h: number,
  arg3_dst_w: number,
  arg4_dst_h: number,
  arg5_is_categorical: boolean,
  arg6_is_land_surface: boolean
): Float32Array {
  //Convert from parameters
  let dst_h = arg4_dst_h
  let dst_w = arg3_dst_w
  let is_categorical = arg5_is_categorical
  let is_land_surface = arg6_is_land_surface
  let src = arg0_src
  let src_h = arg2_src_h
  let src_w = arg1_src_w

  //Guard clauses
  if (dst_w >= src_w && dst_h >= src_h)
    return new Float32Array(src)

  //Declare local instance variables
  let dst = new Float32Array(dst_w*dst_h)
  let x_ratio = src_w/dst_w
  let y_ratio = src_h/dst_h

  //Function body
  if (is_categorical) {
    //Sample center pixel (or first non-zero valid class in 2x2 neighborhood if center is ocean and neighbors have thin islands/cities)
    for (let dy = 0; dy < dst_h; dy++) {
      let sy = Math.min(src_h - 1, Math.floor((dy + 0.5)*y_ratio))
      let s_row = sy*src_w
      let d_row = dy*dst_w
      for (let dx = 0; dx < dst_w; dx++) {
        let sx = Math.min(src_w - 1, Math.floor((dx + 0.5)*x_ratio))
        dst[d_row + dx] = src[s_row + sx]
      }
    }
    return dst
  }

  if (is_land_surface) {
    //Preserve signed land (>0), glacier (<0), and water (0) phase magnitude via center/dominant phase mean
    for (let dy = 0; dy < dst_h; dy++) {
      let sy0 = Math.floor(dy*y_ratio)
      let sy1 = Math.min(src_h - 1, Math.max(sy0, Math.floor((dy + 1)*y_ratio - 1e-6)))
      let d_row = dy*dst_w
      for (let dx = 0; dx < dst_w; dx++) {
        let sx0 = Math.floor(dx*x_ratio)
        let sx1 = Math.min(src_w - 1, Math.max(sx0, Math.floor((dx + 1)*x_ratio - 1e-6)))
        let land_cnt = 0
        let land_sum = 0
        let ice_cnt = 0
        let ice_sum = 0
        let tot_cnt = 0

        for (let y = sy0; y <= sy1; y++) {
          let r_off = y*src_w
          for (let x = sx0; x <= sx1; x++) {
            let v = src[r_off + x]
            if (!Number.isFinite(v))
              continue
            tot_cnt++
            if (v > 0) {
              land_sum += v
              land_cnt++
            } else if (v < 0) {
              ice_sum += v
              ice_cnt++
            }
          }
        }

        if (tot_cnt === 0) {
          dst[d_row + dx] = Number.NaN
        } else if (land_cnt === 0 && ice_cnt === 0) {
          dst[d_row + dx] = 0
        } else if (land_cnt >= ice_cnt) {
          dst[d_row + dx] = land_sum/tot_cnt
        } else {
          dst[d_row + dx] = ice_sum/tot_cnt
        }
      }
    }
    return dst
  }

  //Continuous scientific indicators: mean of finite valid cells inside each block
  for (let dy = 0; dy < dst_h; dy++) {
    let sy0 = Math.floor(dy*y_ratio)
    let sy1 = Math.min(src_h - 1, Math.max(sy0, Math.floor((dy + 1)*y_ratio - 1e-6)))
    let d_row = dy*dst_w
    for (let dx = 0; dx < dst_w; dx++) {
      let sx0 = Math.floor(dx*x_ratio)
      let sx1 = Math.min(src_w - 1, Math.max(sx0, Math.floor((dx + 1)*x_ratio - 1e-6)))
      let sum = 0
      let cnt = 0
      for (let y = sy0; y <= sy1; y++) {
        let r_off = y*src_w
        for (let x = sx0; x <= sx1; x++) {
          let v = src[r_off + x]
          if (!Number.isNaN(v) && Number.isFinite(v)) {
            sum += v
            cnt++
          }
        }
      }
      dst[d_row + dx] = cnt > 0 ? (sum/cnt) : Number.NaN
    }
  }

  //Return statement
  return dst
}


/**
 * Loads and caches the population mask Float32Array inside this worker thread.
 *
 * @param {string} arg0_mask_path
 * @param {number} arg1_threshold
 *
 * @returns {{ data: Float32Array; mtime_ms: number; sha1: string; size: number } | null}
 */
function loadPopulationMaskCached (
  arg0_mask_path: string,
  arg1_threshold: number
): { data: Float32Array; mtime_ms: number; sha1: string; size: number } | null {
  //Convert from parameters
  let mask_path = arg0_mask_path
  let threshold = arg1_threshold

  //Function body
  try {
    let st = fs.statSync(mask_path)
    let mtime_ms = st.mtimeMs
    let key = `${mask_path}:${threshold}`
    if (cached_mask_data && cached_mask_key === key && cached_mask_mtime === mtime_ms)
      return { data: cached_mask_data, mtime_ms, sha1: cached_mask_sha1, size: cached_mask_size }

    let buf = fs.readFileSync(mask_path)
    let sha1 = crypto.createHash('sha1').update(buf).digest('hex')
    let decoded = decodeGeoPngExact(buf, 'float32', threshold)
    cached_mask_key = key
    cached_mask_mtime = mtime_ms
    cached_mask_sha1 = sha1
    cached_mask_size = st.size
    cached_mask_data = decoded.data

    //Return statement
    return { data: decoded.data, mtime_ms, sha1, size: st.size }
  } catch {
    //Return statement
    return null
  }
}


if (parentPort) {
  parentPort.on('message', (arg0_task: PyramidCompileTask) => {
    //Convert from parameters
    let task = arg0_task

    //Function body
    try {
      let st = fs.statSync(task.file_path)
      let source_mtime_ms = st.mtimeMs
      let source_size = st.size
      let mask_mtime_ms = 0
      let mask_sha1 = ''
      let mask_size = 0
      let src_buf = fs.readFileSync(task.file_path)
      let source_sha1 = crypto.createHash('sha1').update(src_buf).digest('hex')

      let decoded = decodeGeoPngExact(src_buf, task.encoding, task.min_threshold)
      let full_data = decoded.data
      let full_w = decoded.width
      let full_h = decoded.height

      //Apply pixel_offset if configured
      if (task.pixel_offset_y && task.pixel_offset_y > 0) {
        full_data = shiftFloat32North(full_data, full_w, full_h, task.pixel_offset_y)
      } else if (task.covariate_path && task.covariate_y_offset && task.covariate_y_offset > 0 && fs.existsSync(task.covariate_path)) {
        let cov_buf = fs.readFileSync(task.covariate_path)
        let cov_dec = decodeGeoPngExact(cov_buf, task.encoding, task.min_threshold)
        if (cov_dec.data.length === full_data.length) {
          let cov_data = cov_dec.data
          let shifted_cov = shiftFloat32North(cov_data, full_w, full_h, task.covariate_y_offset)
          let new_total = new Float32Array(full_data.length)
          new_total.fill(Number.NaN)

          for (let r = 0; r < full_h; r++) {
            let row_offset = r*full_w
            for (let c = 0; c < full_w; c++) {
              let i = row_offset + c
              let t_val = full_data[i]
              let c_val = cov_data[i]
              let sc_val = shifted_cov[i]
              let rural = Math.max(0, (Number.isNaN(t_val) ? 0 : t_val) - (Number.isNaN(c_val) ? 0 : c_val))
              if ((rural < 0.01 || Number.isNaN(rural)) && !Number.isNaN(c_val) && c_val >= 0.01 && Number.isNaN(sc_val)) {
                let count = 0
                let sum = 0
                for (let dr = -2; dr <= 2; dr++) {
                  let nr = r + dr
                  if (nr >= 0 && nr < full_h) {
                    let n_row_off = nr*full_w
                    for (let dc = -2; dc <= 2; dc++) {
                      let nc = c + dc
                      if (nc >= 0 && nc < full_w) {
                        let ni = n_row_off + nc
                        let nu = cov_data[ni]
                        let nt = full_data[ni]
                        if (Number.isNaN(nu) && !Number.isNaN(nt) && nt >= 0.01) {
                          sum += nt
                          count++
                        }
                      }
                    }
                  }
                }
                if (count > 0)
                  rural = Math.round(sum/count)
              }
              let tot = rural + (Number.isNaN(sc_val) ? 0 : sc_val)
              if (tot >= 0.01)
                new_total[i] = tot
            }
          }
          full_data = new_total
        }
      }

      //Apply uninhabited masking if !can_be_uninhabited && !is_pop_layer
      if (!task.can_be_uninhabited && !task.is_pop_layer && task.mask_path) {
        let pop_thr = task.mask_threshold !== undefined ? task.mask_threshold : 0.01
        let mask_res = loadPopulationMaskCached(task.mask_path, pop_thr)
        if (mask_res && mask_res.data.length === full_data.length) {
          mask_mtime_ms = mask_res.mtime_ms
          mask_sha1 = mask_res.sha1 || ''
          mask_size = mask_res.size || 0
          let pop_d = mask_res.data
          let len = full_data.length
          for (let i = 0; i < len; i++) {
            let p = pop_d[i]
            if (p < pop_thr || Number.isNaN(p))
              full_data[i] = Number.NaN
          }
        }
      }

      //Compute exact full-resolution global statistics (min, max, mean, stdDev, total, histogram, P0..P100)
      let full_stats = computeRasterFullStats(full_data, full_w, full_h)

      //Fast v2-only full-4K striped lossless compilation (zero LOD0 downsampling, zero scattered .dvras file)
      if (task.v2_only) {
        let v2_wire = encodeDvrsV2WireFrame({
          data: full_data,
          encoding: task.encoding,
          height: full_h,
          is_categorical: task.is_categorical,
          mask_mtime_ms,
          source_mtime_ms,
          stats: full_stats,
          stripe_count: task.stripe_count || 16,
          width: full_w,
        })
        let v2_copy = new Uint8Array(v2_wire.length)
        v2_copy.set(v2_wire)
        let msg: PyramidCompileResult = {
          codec: v2_wire.readUInt32LE(12),
          full_v2_wire: v2_copy,
          mask_mtime_ms,
          mask_sha1: mask_sha1 || undefined,
          mask_size: mask_size || undefined,
          ok: true,
          source_mtime_ms,
          source_sha1,
          source_size,
        }
        parentPort!.postMessage(msg, [v2_copy.buffer as ArrayBuffer])
        return
      }

      //Build compact numeric LOD0 grid
      let lod0_w = Math.min(full_w, Math.max(64, task.lod0_w))
      let lod0_h = Math.min(full_h, Math.max(32, task.lod0_h))
      let lod0_data = buildLod0NumericGrid(
        full_data,
        full_w,
        full_h,
        lod0_w,
        lod0_h,
        task.is_categorical,
        task.is_land_surface
      )

      let lod0_wire = encodeDvrsWireFrame({
        data: lod0_data,
        encoding: task.encoding,
        height: lod0_h,
        is_categorical: task.is_categorical,
        is_lod0: true,
        mask_mtime_ms,
        source_mtime_ms,
        stats: full_stats,
        width: lod0_w,
      })

      let full_wire = encodeDvrsWireFrame({
        data: full_data,
        encoding: task.encoding,
        height: full_h,
        is_categorical: task.is_categorical,
        is_lod0: false,
        mask_mtime_ms,
        source_mtime_ms,
        stats: full_stats,
        width: full_w,
      })

      //Persist .dvras pyramid file atomically to disk cache
      if (task.disk_path) {
        try {
          let disk_buf = encodeDvrasDiskFile({
            full_wire,
            lod0_h,
            lod0_w,
            lod0_wire,
            mask_mtime_ms,
            source_mtime_ms,
          })
          let tmp_path = `${task.disk_path}.${process.pid}.${Date.now()}.tmp`
          fs.writeFileSync(tmp_path, disk_buf)
          fs.renameSync(tmp_path, task.disk_path)
        } catch (arg0_disk_err) {
          console.warn('[RasterPyramidWorker] Disk cache write skipped:', arg0_disk_err)
        }
      }

      //Copy into standalone ArrayBuffers for clean zero-copy transfer to main server thread
      let lod0_copy = new Uint8Array(lod0_wire.length)
      lod0_copy.set(lod0_wire)
      let full_copy = new Uint8Array(full_wire.length)
      full_copy.set(full_wire)

      let msg: PyramidCompileResult = {
        full_wire: full_copy,
        lod0_wire: lod0_copy,
        mask_mtime_ms,
        mask_sha1: mask_sha1 || undefined,
        mask_size: mask_size || undefined,
        ok: true,
        source_mtime_ms,
        source_sha1,
        source_size,
      }
      parentPort!.postMessage(msg, [lod0_copy.buffer as ArrayBuffer, full_copy.buffer as ArrayBuffer])
    } catch (arg0_err) {
      let msg: PyramidCompileResult = {
        error: arg0_err instanceof Error ? arg0_err.message : String(arg0_err),
        mask_mtime_ms: 0,
        ok: false,
        source_mtime_ms: 0,
      }
      parentPort!.postMessage(msg)
    }
  })
}
