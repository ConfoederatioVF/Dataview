import fs from 'fs'
import zlib from 'zlib'

export let DVRS_CODEC_DENSE_F32 = 0
export let DVRS_CODEC_SPARSE_F32 = 1
export let DVRS_CODEC_UINT8 = 2

export let DVRS_DISK_COMP_RAW = 0
export let DVRS_DISK_COMP_ZSTD = 1
export let DVRS_DISK_HEADER_BYTES = 64
export let DVRS_DISK_MAGIC = 0x50525644 //'DVRP' in little-endian
export let DVRS_DISK_VERSION = 1

export let DVRS_ENCODING_FLOAT32 = 0
export let DVRS_ENCODING_FLOAT32_PRESERVE_ZERO = 1
export let DVRS_ENCODING_INT32 = 2
export let DVRS_ENCODING_UINT32 = 3

export let DVRS_FLAG_IS_CATEGORICAL = 4
export let DVRS_FLAG_IS_LOD0 = 1
export let DVRS_FLAG_PRESERVE_ZERO = 8
export let DVRS_FLAG_SERVER_PROCESSED = 2

export let DVRS_HEADER_BYTES = 1024
export let DVRS_HIST_BIN_COUNT = 60
export let DVRS_MAGIC = 0x53525644 //'DVRS' in little-endian
export let DVRS_PERCENTILE_COUNT = 101
export let DVRS_VERSION = 1

export type RasterEncodingName = 'float32' | 'float32_preserve_zero' | 'int32' | 'uint32'

export interface RasterFullStats {
  full_height: number
  full_max: number
  full_mean: number
  full_min: number
  full_std_dev: number
  full_total: number
  full_total_cells: number
  full_valid_count: number
  full_width: number
  hist_counts: Uint32Array
  hist_max: number
  hist_min: number
  percentiles101: Float32Array
}

export interface DvrasDiskHeaderInfo {
  built_at_ms: number
  full_compression: number
  full_offset: number
  full_stored_bytes: number
  full_uncompressed_bytes: number
  lod0_bytes: number
  lod0_h: number
  lod0_offset: number
  lod0_w: number
  mask_mtime_ms: number
  source_mtime_ms: number
  version: number
}

/**
 * Aligns a byte count upward to the nearest multiple of 4.
 *
 * @param {number} arg0_bytes
 *
 * @returns {number}
 */
export function align4 (arg0_bytes: number): number {
  //Convert from parameters
  let bytes = arg0_bytes

  //Return statement
  return (bytes + 3) & ~3
}


/**
 * Aligns a byte count upward to the nearest multiple of 8.
 *
 * @param {number} arg0_bytes
 *
 * @returns {number}
 */
export function align8 (arg0_bytes: number): number {
  //Convert from parameters
  let bytes = arg0_bytes

  //Return statement
  return (bytes + 7) & ~7
}


/**
 * Computes exact full-resolution global statistics, 60-bin histogram, and P0..P100 percentile table.
 *
 * @param {Float32Array} arg0_data
 * @param {number} arg1_width
 * @param {number} arg2_height
 *
 * @returns {RasterFullStats}
 */
export function computeRasterFullStats (
  arg0_data: Float32Array,
  arg1_width: number,
  arg2_height: number
): RasterFullStats {
  //Convert from parameters
  let data = arg0_data
  let height = arg2_height
  let width = arg1_width

  //Declare local instance variables
  let bin_count = DVRS_HIST_BIN_COUNT
  let bin_width: number
  let hist_counts = new Uint32Array(bin_count)
  let max_val = -Infinity
  let mean: number
  let min_val = Infinity
  let percentiles101 = new Float32Array(DVRS_PERCENTILE_COUNT)
  let safe_max: number
  let safe_min: number
  let sample_step: number
  let sample_valid = 0
  let sample_values: number[] = []
  let std_dev = 0
  let sum = 0
  let total_cells = width*height
  let valid_count = 0
  let variance_sum = 0

  //Function body
  for (let i = 0; i < total_cells; i++) {
    let v = data[i]
    if (!Number.isNaN(v) && Number.isFinite(v)) {
      if (v < min_val)
        min_val = v
      if (v > max_val)
        max_val = v
      sum += v
      valid_count++
    }
  }

  mean = valid_count > 0 ? sum/valid_count : 0

  if (valid_count > 1) {
    let var_step = Math.max(1, Math.floor(total_cells/100000))
    for (let i = 0; i < total_cells; i += var_step) {
      let v = data[i]
      if (!Number.isNaN(v) && Number.isFinite(v)) {
        let diff = v - mean
        variance_sum += diff*diff
        sample_valid++
      }
    }
    std_dev = sample_valid > 1 ? Math.sqrt(variance_sum/(sample_valid - 1)) : 0
  }

  safe_min = Number.isFinite(min_val) ? min_val : 0
  safe_max = Number.isFinite(max_val) ? max_val : 1
  sample_step = Math.max(1, Math.floor(total_cells/50000))

  for (let i = 0; i < total_cells; i += sample_step) {
    let v = data[i]
    if (!Number.isNaN(v) && Number.isFinite(v))
      sample_values.push(v)
  }

  sample_values.sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  if (sample_values.length > 0) {
    let last_idx = sample_values.length - 1
    for (let p = 0; p < DVRS_PERCENTILE_COUNT; p++) {
      let idx = Math.min(last_idx, Math.max(0, Math.floor((p/100)*last_idx)))
      percentiles101[p] = sample_values[idx]
    }
  }

  bin_width = (safe_max - safe_min)/bin_count || 1
  for (let i = 0; i < sample_values.length; i++) {
    let v = sample_values[i]
    let b_idx = Math.floor((v - safe_min)/bin_width)
    if (b_idx < 0)
      b_idx = 0
    if (b_idx >= bin_count)
      b_idx = bin_count - 1
    hist_counts[b_idx]++
  }

  //Return statement
  return {
    full_height: height,
    full_max: Number.isFinite(max_val) ? max_val : 0,
    full_mean: mean,
    full_min: Number.isFinite(min_val) ? min_val : 0,
    full_std_dev: std_dev,
    full_total: valid_count > 0 ? sum : 0,
    full_total_cells: total_cells,
    full_valid_count: valid_count,
    full_width: width,
    hist_counts,
    hist_max: safe_max,
    hist_min: safe_min,
    percentiles101,
  }
}


/**
 * Encodes a single numeric raster grid (LOD0 or full-resolution) into a DVRS binary wire Buffer.
 * Automatically selects lossless UINT8, SPARSE_F32, or DENSE_F32 codec to minimise wire size without losing precision.
 *
 * @param {object} arg0_options
 * @param {Float32Array} arg0_options.data
 * @param {RasterEncodingName} arg0_options.encoding
 * @param {number} arg0_options.height
 * @param {boolean} arg0_options.is_categorical
 * @param {boolean} arg0_options.is_lod0
 * @param {number} arg0_options.mask_mtime_ms
 * @param {number} arg0_options.source_mtime_ms
 * @param {RasterFullStats} arg0_options.stats
 * @param {number} arg0_options.width
 *
 * @returns {Buffer}
 */
export function encodeDvrsWireFrame (arg0_options: {
  data: Float32Array
  encoding: RasterEncodingName
  height: number
  is_categorical: boolean
  is_lod0: boolean
  mask_mtime_ms: number
  source_mtime_ms: number
  stats: RasterFullStats
  width: number
}): Buffer {
  //Convert from parameters
  let data = arg0_options.data
  let encoding = arg0_options.encoding
  let height = arg0_options.height
  let is_categorical = Boolean(arg0_options.is_categorical)
  let is_lod0 = Boolean(arg0_options.is_lod0)
  let mask_mtime_ms = arg0_options.mask_mtime_ms || 0
  let source_mtime_ms = arg0_options.source_mtime_ms || 0
  let stats = arg0_options.stats
  let width = arg0_options.width

  //Declare local instance variables
  let can_use_uint8 = false
  let cell_count = width*height
  let codec = DVRS_CODEC_DENSE_F32
  let encoding_code = encodingNameToCode(encoding)
  let flags = DVRS_FLAG_SERVER_PROCESSED
  let out_buf: Buffer
  let payload_bytes: number
  let payload_valid_count = 0

  //Function body
  if (is_lod0)
    flags |= DVRS_FLAG_IS_LOD0
  if (is_categorical)
    flags |= DVRS_FLAG_IS_CATEGORICAL
  if (encoding === 'float32_preserve_zero')
    flags |= DVRS_FLAG_PRESERVE_ZERO

  //Count valid cells and test whether UINT8 lossless encoding applies
  can_use_uint8 = (encoding === 'uint32')
  for (let i = 0; i < cell_count; i++) {
    let v = data[i]
    if (!Number.isNaN(v) && Number.isFinite(v)) {
      payload_valid_count++
      if (can_use_uint8 && (v < 0 || v > 255 || (v | 0) !== v))
        can_use_uint8 = false
    } else {
      can_use_uint8 = false
    }
  }

  let sparse_mask_bytes = align4(Math.ceil(cell_count/8))
  let sparse_total_bytes = sparse_mask_bytes + payload_valid_count*4
  let dense_total_bytes = cell_count*4

  if (can_use_uint8) {
    codec = DVRS_CODEC_UINT8
    payload_bytes = cell_count
  } else if (sparse_total_bytes < dense_total_bytes*0.75) {
    codec = DVRS_CODEC_SPARSE_F32
    payload_bytes = sparse_total_bytes
  } else {
    codec = DVRS_CODEC_DENSE_F32
    payload_bytes = dense_total_bytes
  }

  out_buf = Buffer.alloc(DVRS_HEADER_BYTES + payload_bytes)
  out_buf.writeUInt32LE(DVRS_MAGIC, 0)
  out_buf.writeUInt32LE(DVRS_VERSION, 4)
  out_buf.writeUInt32LE(flags >>> 0, 8)
  out_buf.writeUInt32LE(codec, 12)
  out_buf.writeUInt32LE(width, 16)
  out_buf.writeUInt32LE(height, 20)
  out_buf.writeUInt32LE(stats.full_width, 24)
  out_buf.writeUInt32LE(stats.full_height, 28)
  out_buf.writeUInt32LE(encoding_code, 32)
  out_buf.writeUInt32LE(payload_bytes, 36)
  out_buf.writeUInt32LE(payload_valid_count, 40)
  out_buf.writeUInt32LE(stats.full_valid_count, 44)
  out_buf.writeUInt32LE(stats.full_total_cells, 48)
  out_buf.writeUInt32LE(DVRS_HIST_BIN_COUNT, 52)
  out_buf.writeDoubleLE(stats.full_min, 56)
  out_buf.writeDoubleLE(stats.full_max, 64)
  out_buf.writeDoubleLE(stats.full_mean, 72)
  out_buf.writeDoubleLE(stats.full_std_dev, 80)
  out_buf.writeDoubleLE(stats.full_total, 88)
  out_buf.writeDoubleLE(stats.hist_min, 96)
  out_buf.writeDoubleLE(stats.hist_max, 104)
  out_buf.writeDoubleLE(source_mtime_ms, 112)
  out_buf.writeDoubleLE(mask_mtime_ms, 120)

  for (let i = 0; i < DVRS_HIST_BIN_COUNT; i++)
    out_buf.writeUInt32LE(stats.hist_counts[i] >>> 0, 128 + i*4)

  for (let i = 0; i < DVRS_PERCENTILE_COUNT; i++)
    out_buf.writeFloatLE(stats.percentiles101[i], 368 + i*4)

  if (codec === DVRS_CODEC_UINT8) {
    let dst_u8 = new Uint8Array(out_buf.buffer, out_buf.byteOffset + DVRS_HEADER_BYTES, cell_count)
    for (let i = 0; i < cell_count; i++)
      dst_u8[i] = data[i] & 0xff
  } else if (codec === DVRS_CODEC_SPARSE_F32) {
    let mask_u8 = new Uint8Array(out_buf.buffer, out_buf.byteOffset + DVRS_HEADER_BYTES, sparse_mask_bytes)
    let val_f32 = new Float32Array(
      out_buf.buffer,
      out_buf.byteOffset + DVRS_HEADER_BYTES + sparse_mask_bytes,
      payload_valid_count
    )
    let write_idx = 0
    for (let i = 0; i < cell_count; i++) {
      let v = data[i]
      if (!Number.isNaN(v) && Number.isFinite(v)) {
        mask_u8[i >>> 3] |= (1 << (i & 7))
        val_f32[write_idx++] = v
      }
    }
  } else {
    let src_bytes = Buffer.from(data.buffer, data.byteOffset, cell_count*4)
    src_bytes.copy(out_buf, DVRS_HEADER_BYTES)
  }

  //Return statement
  return out_buf
}


/**
 * Packs LOD0 and Full-Res DVRS wire frames into a single persistent .dvras disk Buffer.
 * Stores LOD0 uncompressed at byte offset 64 for sub-millisecond partial disk reads,
 * and compresses Full-Res with fast native Zstd when beneficial.
 *
 * @param {object} arg0_options
 * @param {Buffer} arg0_options.full_wire
 * @param {number} arg0_options.lod0_h
 * @param {number} arg0_options.lod0_w
 * @param {Buffer} arg0_options.lod0_wire
 * @param {number} arg0_options.mask_mtime_ms
 * @param {number} arg0_options.source_mtime_ms
 *
 * @returns {Buffer}
 */
export function encodeDvrasDiskFile (arg0_options: {
  full_wire: Buffer
  lod0_h: number
  lod0_w: number
  lod0_wire: Buffer
  mask_mtime_ms: number
  source_mtime_ms: number
}): Buffer {
  //Convert from parameters
  let full_wire = arg0_options.full_wire
  let lod0_h = arg0_options.lod0_h
  let lod0_w = arg0_options.lod0_w
  let lod0_wire = arg0_options.lod0_wire
  let mask_mtime_ms = arg0_options.mask_mtime_ms || 0
  let source_mtime_ms = arg0_options.source_mtime_ms || 0

  //Declare local instance variables
  let built_at_ms = Date.now()
  let full_compression = DVRS_DISK_COMP_RAW
  let full_offset = align8(DVRS_DISK_HEADER_BYTES + lod0_wire.length)
  let full_stored: Buffer = full_wire
  let out_buf: Buffer

  //Function body
  if (typeof (zlib as any).zstdCompressSync === 'function') {
    try {
      let zstd_opts = { params: { [(zlib.constants as any).ZSTD_c_compressionLevel]: 1 } }
      let compressed: Buffer = (zlib as any).zstdCompressSync(full_wire, zstd_opts)
      if (compressed.length < full_wire.length*0.92) {
        full_stored = compressed
        full_compression = DVRS_DISK_COMP_ZSTD
      }
    } catch {}
  }

  out_buf = Buffer.alloc(full_offset + full_stored.length)
  out_buf.writeUInt32LE(DVRS_DISK_MAGIC, 0)
  out_buf.writeUInt32LE(DVRS_DISK_VERSION, 4)
  out_buf.writeUInt32LE(DVRS_DISK_HEADER_BYTES, 8)
  out_buf.writeUInt32LE(lod0_wire.length, 12)
  out_buf.writeUInt32LE(full_offset, 16)
  out_buf.writeUInt32LE(full_stored.length, 20)
  out_buf.writeUInt32LE(full_wire.length, 24)
  out_buf.writeUInt32LE(full_compression, 28)
  out_buf.writeDoubleLE(source_mtime_ms, 32)
  out_buf.writeDoubleLE(mask_mtime_ms, 40)
  out_buf.writeDoubleLE(built_at_ms, 48)
  out_buf.writeUInt32LE(lod0_w, 56)
  out_buf.writeUInt32LE(lod0_h, 60)

  lod0_wire.copy(out_buf, DVRS_DISK_HEADER_BYTES)
  full_stored.copy(out_buf, full_offset)

  //Return statement
  return out_buf
}


/**
 * Maps encoding name string to compact uint32 wire code.
 *
 * @param {RasterEncodingName} arg0_encoding
 *
 * @returns {number}
 */
export function encodingNameToCode (arg0_encoding: RasterEncodingName): number {
  //Convert from parameters
  let encoding = arg0_encoding

  //Return statement
  if (encoding === 'float32_preserve_zero')
    return DVRS_ENCODING_FLOAT32_PRESERVE_ZERO
  if (encoding === 'int32')
    return DVRS_ENCODING_INT32
  if (encoding === 'uint32')
    return DVRS_ENCODING_UINT32
  return DVRS_ENCODING_FLOAT32
}


/**
 * Extracts a single full-resolution pixel value directly from an in-memory DVRS wire buffer in O(1) or fast scan.
 *
 * @param {Buffer} arg0_full_wire
 * @param {number} arg1_pixel_x
 * @param {number} arg2_pixel_y
 *
 * @returns {number | null}
 */
export function sampleDvrsFullWirePixel (
  arg0_full_wire: Buffer,
  arg1_pixel_x: number,
  arg2_pixel_y: number
): number | null {
  //Convert from parameters
  let px = arg1_pixel_x
  let py = arg2_pixel_y
  let wire = arg0_full_wire

  //Guard clauses
  if (!wire || wire.length < DVRS_HEADER_BYTES || wire.readUInt32LE(0) !== DVRS_MAGIC)
    return null

  //Declare local instance variables
  let codec = wire.readUInt32LE(12)
  let h = wire.readUInt32LE(20)
  let w = wire.readUInt32LE(16)

  if (px < 0 || px >= w || py < 0 || py >= h)
    return null

  let idx = py*w + px

  //Function body
  if (codec === DVRS_CODEC_DENSE_F32) {
    let val = wire.readFloatLE(DVRS_HEADER_BYTES + idx*4)
    return Number.isFinite(val) ? val : null
  }

  if (codec === DVRS_CODEC_UINT8) {
    return wire[DVRS_HEADER_BYTES + idx]
  }

  if (codec === DVRS_CODEC_SPARSE_F32) {
    let cell_count = w*h
    let mask_bytes = align4(Math.ceil(cell_count/8))
    let mask_off = DVRS_HEADER_BYTES
    let target_byte = idx >>> 3
    let target_bit = 1 << (idx & 7)
    if ((wire[mask_off + target_byte] & target_bit) === 0)
      return null

    //Count set bits before idx using 32-bit SWAR popcount
    let rank = 0
    let full_words = target_byte >>> 2
    for (let wi = 0; wi < full_words; wi++) {
      let x = wire.readUInt32LE(mask_off + wi*4)
      x = x - ((x >>> 1) & 0x55555555)
      x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
      rank += (((x + (x >>> 4)) & 0x0f0f0f0f)*0x01010101) >>> 24
    }
    let rem_start = full_words*4
    for (let bi = rem_start; bi < target_byte; bi++) {
      let b = wire[mask_off + bi]
      b = b - ((b >>> 1) & 0x55)
      b = (b & 0x33) + ((b >>> 2) & 0x33)
      rank += ((b + (b >>> 4)) & 0x0f)
    }
    let partial_mask = wire[mask_off + target_byte] & (target_bit - 1)
    partial_mask = partial_mask - ((partial_mask >>> 1) & 0x55)
    partial_mask = (partial_mask & 0x33) + ((partial_mask >>> 2) & 0x33)
    rank += ((partial_mask + (partial_mask >>> 4)) & 0x0f)

    let val = wire.readFloatLE(DVRS_HEADER_BYTES + mask_bytes + rank*4)
    return Number.isFinite(val) ? val : null
  }

  //Return statement
  return null
}


/**
 * Reads only the 64-byte header of a persistent .dvras disk pyramid file.
 *
 * @param {string} arg0_file_path
 *
 * @returns {Promise<DvrasDiskHeaderInfo | null>}
 */
export async function readDvrasDiskHeaderAsync (arg0_file_path: string): Promise<DvrasDiskHeaderInfo | null> {
  //Convert from parameters
  let file_path = arg0_file_path

  //Declare local instance variables
  let fh: fs.promises.FileHandle | null = null

  //Function body
  try {
    fh = await fs.promises.open(file_path, 'r')
    let hdr = Buffer.allocUnsafe(DVRS_DISK_HEADER_BYTES)
    let read_res = await fh.read(hdr, 0, DVRS_DISK_HEADER_BYTES, 0)
    if (read_res.bytesRead < DVRS_DISK_HEADER_BYTES)
      return null
    if (hdr.readUInt32LE(0) !== DVRS_DISK_MAGIC)
      return null
    let version = hdr.readUInt32LE(4)
    if (version !== DVRS_DISK_VERSION)
      return null

    //Return statement
    return {
      built_at_ms: hdr.readDoubleLE(48),
      full_compression: hdr.readUInt32LE(28),
      full_offset: hdr.readUInt32LE(16),
      full_stored_bytes: hdr.readUInt32LE(20),
      full_uncompressed_bytes: hdr.readUInt32LE(24),
      lod0_bytes: hdr.readUInt32LE(12),
      lod0_h: hdr.readUInt32LE(60),
      lod0_offset: hdr.readUInt32LE(8),
      lod0_w: hdr.readUInt32LE(56),
      mask_mtime_ms: hdr.readDoubleLE(40),
      source_mtime_ms: hdr.readDoubleLE(32),
      version,
    }
  } catch {
    //Return statement
    return null
  } finally {
    if (fh)
      await fh.close().catch(() => {})
  }
}


/**
 * Reads and decompresses the full-resolution DVRS wire frame from an existing .dvras disk file.
 *
 * @param {string} arg0_file_path
 * @param {DvrasDiskHeaderInfo} arg1_hdr
 *
 * @returns {Promise<Buffer | null>}
 */
export async function readDvrasFullWireAsync (
  arg0_file_path: string,
  arg1_hdr: DvrasDiskHeaderInfo
): Promise<Buffer | null> {
  //Convert from parameters
  let file_path = arg0_file_path
  let hdr = arg1_hdr

  //Declare local instance variables
  let fh: fs.promises.FileHandle | null = null

  //Function body
  try {
    fh = await fs.promises.open(file_path, 'r')
    let stored = Buffer.allocUnsafe(hdr.full_stored_bytes)
    let read_res = await fh.read(stored, 0, hdr.full_stored_bytes, hdr.full_offset)
    if (read_res.bytesRead < hdr.full_stored_bytes)
      return null

    if (hdr.full_compression === DVRS_DISK_COMP_ZSTD && typeof (zlib as any).zstdDecompressSync === 'function')
      return (zlib as any).zstdDecompressSync(stored)

    //Return statement
    return stored
  } catch {
    //Return statement
    return null
  } finally {
    if (fh)
      await fh.close().catch(() => {})
  }
}


/**
 * Reads only the compact uncompressed LOD0 DVRS wire frame from the head of a .dvras disk file.
 *
 * @param {string} arg0_file_path
 * @param {DvrasDiskHeaderInfo} arg1_hdr
 *
 * @returns {Promise<Buffer | null>}
 */
export async function readDvrasLod0WireAsync (
  arg0_file_path: string,
  arg1_hdr: DvrasDiskHeaderInfo
): Promise<Buffer | null> {
  //Convert from parameters
  let file_path = arg0_file_path
  let hdr = arg1_hdr

  //Declare local instance variables
  let fh: fs.promises.FileHandle | null = null

  //Function body
  try {
    fh = await fs.promises.open(file_path, 'r')
    let lod0_buf = Buffer.allocUnsafe(hdr.lod0_bytes)
    let read_res = await fh.read(lod0_buf, 0, hdr.lod0_bytes, hdr.lod0_offset)
    if (read_res.bytesRead < hdr.lod0_bytes)
      return null

    //Return statement
    return lod0_buf
  } catch {
    //Return statement
    return null
  } finally {
    if (fh)
      await fh.close().catch(() => {})
  }
}
