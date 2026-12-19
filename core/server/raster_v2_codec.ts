import zlib from 'zlib'
import {
  align4,
  DVRS_FLAG_IS_CATEGORICAL,
  DVRS_FLAG_PRESERVE_ZERO,
  DVRS_FLAG_SERVER_PROCESSED,
  DVRS_HEADER_BYTES,
  DVRS_HIST_BIN_COUNT,
  DVRS_MAGIC,
  DVRS_PERCENTILE_COUNT,
  encodingNameToCode,
  type RasterEncodingName,
  type RasterFullStats,
} from './raster_pyramid_format.ts'

export let DVRS_CODEC_V2_DENSE_DELTA1_DEFLATE = 13
export let DVRS_CODEC_V2_DENSE_DELTA2_DEFLATE = 14
export let DVRS_CODEC_V2_RLE_CHANGED_DEFLATE = 12
export let DVRS_CODEC_V2_SPARSE_DELTA_DEFLATE = 11
export let DVRS_CODEC_V2_UINT8_DEFLATE = 10

export let DVRS_V2_MAX_STRIPES = 30
export let DVRS_V2_STRIPE_COUNT_OFFSET = 772
export let DVRS_V2_STRIPE_FLAGS_OFFSET = 776
export let DVRS_V2_STRIPE_TABLE_OFFSET = 780
export let DVRS_VERSION_V2 = 2

export interface DvrsV2EncodeOptions {
  data: Float32Array
  encoding: RasterEncodingName
  height: number
  is_categorical: boolean
  mask_mtime_ms: number
  source_mtime_ms: number
  stats: RasterFullStats
  stripe_count?: number
  width: number
}

export interface DvrsV2StripeEntry {
  comp_len: number
  offset: number
  rows: number
  y0: number
}

/**
 * Decodes a single compressed DVRS v2 stripe payload into exact Float32Array values (0-ULP lossless).
 *
 * @param {Buffer} arg0_comp_buf
 * @param {number} arg1_width
 * @param {number} arg2_rows
 * @param {number} arg3_codec
 *
 * @returns {Float32Array}
 */
export function decodeDvrsV2StripeToFloat32 (
  arg0_comp_buf: Buffer,
  arg1_width: number,
  arg2_rows: number,
  arg3_codec: number
): Float32Array {
  //Convert from parameters
  let codec = arg3_codec
  let comp_buf = arg0_comp_buf
  let rows = arg2_rows
  let width = arg1_width

  //Declare local instance variables
  let n = width*rows
  let out_f32 = new Float32Array(n)
  let out_u32 = new Uint32Array(out_f32.buffer)
  let raw = zlib.inflateRawSync(comp_buf)

  //Function body
  if (codec === DVRS_CODEC_V2_UINT8_DEFLATE) {
    for (let i = 0; i < n; i++)
      out_f32[i] = raw[i]
    return out_f32
  }

  if (codec === DVRS_CODEC_V2_SPARSE_DELTA_DEFLATE) {
    let mask_bytes = align4(Math.ceil(n/8))
    let mask_u32 = new Uint32Array(raw.buffer, raw.byteOffset + 4, mask_bytes >>> 2)
    let prev = 0
    let ri = 0
    let v_off = 4 + mask_bytes
    let vn = raw.readUInt32LE(0)
    let p1_off = v_off + vn
    let p2_off = v_off + vn*2
    let p3_off = v_off + vn*3

    out_f32.fill(Number.NaN)
    for (let wi = 0; wi < mask_u32.length; wi++) {
      let bits = mask_u32[wi]
      if (bits === 0)
        continue
      let base = wi << 5
      for (; bits !== 0; ) {
        let lsb = bits & -bits
        let idx = base + (31 - Math.clz32(lsb))
        let zz = ((raw[v_off + ri] << 24) | (raw[p1_off + ri] << 16) | (raw[p2_off + ri] << 8) | raw[p3_off + ri]) >>> 0
        ri++
        let d = (zz >>> 1) ^ -(zz & 1)
        let s = (prev + d) >>> 0
        prev = s
        if (idx < n)
          out_u32[idx] = (s & 0x80000000) ? ((s ^ 0x80000000) >>> 0) : (~s >>> 0)
        bits ^= lsb
      }
    }
    return out_f32
  }

  if (codec === DVRS_CODEC_V2_RLE_CHANGED_DEFLATE) {
    let cur = 0
    let mask_bytes = align4(Math.ceil(n/8))
    let mask_u32 = new Uint32Array(raw.buffer, raw.byteOffset + 4, mask_bytes >>> 2)
    let ri = 0
    let v_off = 4 + mask_bytes
    let vn = raw.readUInt32LE(0)
    let p1_off = v_off + vn
    let p2_off = v_off + vn*2
    let p3_off = v_off + vn*3

    for (let wi = 0; wi < mask_u32.length; wi++) {
      let bits = mask_u32[wi]
      let base = wi << 5
      let end = Math.min(n, base + 32)
      if (bits === 0) {
        for (let idx = base; idx < end; idx++)
          out_u32[idx] = cur
        continue
      }
      for (let idx = base, bit_mask = 1; idx < end; idx++, bit_mask <<= 1) {
        if ((bits & bit_mask) !== 0) {
          cur = ((raw[v_off + ri] << 24) | (raw[p1_off + ri] << 16) | (raw[p2_off + ri] << 8) | raw[p3_off + ri]) >>> 0
          ri++
        }
        out_u32[idx] = cur
      }
    }
    return out_f32
  }

  let n2 = n*2
  let n3 = n*3
  let p1 = 0
  let p2 = 0

  if (codec === DVRS_CODEC_V2_DENSE_DELTA2_DEFLATE) {
    for (let i = 0; i < n; i++) {
      let zz = ((raw[i] << 24) | (raw[n + i] << 16) | (raw[n2 + i] << 8) | raw[n3 + i]) >>> 0
      let d = (zz >>> 1) ^ -(zz & 1)
      let s = ((2*p1 - p2) + d) >>> 0
      p2 = p1
      p1 = s
      out_u32[i] = (s & 0x80000000) ? ((s ^ 0x80000000) >>> 0) : (~s >>> 0)
    }
  } else {
    for (let i = 0; i < n; i++) {
      let zz = ((raw[i] << 24) | (raw[n + i] << 16) | (raw[n2 + i] << 8) | raw[n3 + i]) >>> 0
      let d = (zz >>> 1) ^ -(zz & 1)
      let s = (p1 + d) >>> 0
      p1 = s
      out_u32[i] = (s & 0x80000000) ? ((s ^ 0x80000000) >>> 0) : (~s >>> 0)
    }
  }

  //Return statement
  return out_f32
}


/**
 * Compresses a single horizontal raster stripe using the selected 0-ULP lossless DVRS v2 codec.
 *
 * @param {Float32Array} arg0_f32
 * @param {Uint32Array} arg1_u32
 * @param {number} arg2_start_idx
 * @param {number} arg3_count
 * @param {number} arg4_codec
 *
 * @returns {Buffer}
 */
function encodeSingleStripeV2 (
  arg0_f32: Float32Array,
  arg1_u32: Uint32Array,
  arg2_start_idx: number,
  arg3_count: number,
  arg4_codec: number
): Buffer {
  //Convert from parameters
  let codec = arg4_codec
  let f32 = arg0_f32
  let n = arg3_count
  let start_idx = arg2_start_idx
  let u32 = arg1_u32

  //Function body
  if (codec === DVRS_CODEC_V2_UINT8_DEFLATE) {
    let raw_u8 = Buffer.allocUnsafe(n)
    for (let i = 0; i < n; i++)
      raw_u8[i] = f32[start_idx + i] & 0xff
    return zlib.deflateRawSync(raw_u8, { level: 9 })
  }

  if (codec === DVRS_CODEC_V2_SPARSE_DELTA_DEFLATE) {
    let mask_bytes = align4(Math.ceil(n/8))
    let mask = Buffer.alloc(mask_bytes)
    let prev = 0
    let vals: number[] = []

    for (let i = 0; i < n; i++) {
      let v = f32[start_idx + i]
      if (!Number.isNaN(v) && Number.isFinite(v)) {
        mask[i >>> 3] |= (1 << (i & 7))
        let bits = u32[start_idx + i]
        let st = (bits & 0x80000000) ? (~bits >>> 0) : ((bits ^ 0x80000000) >>> 0)
        let d = (st - prev) | 0
        prev = st
        vals.push(((d << 1) ^ (d >> 31)) >>> 0)
      }
    }

    let vn = vals.length
    let raw_sparse = Buffer.allocUnsafe(4 + mask_bytes + vn*4)
    raw_sparse.writeUInt32LE(vn, 0)
    mask.copy(raw_sparse, 4)
    let v_off = 4 + mask_bytes
    for (let i = 0; i < vn; i++) {
      let zz = vals[i]
      raw_sparse[v_off + i] = (zz >>> 24) & 0xff
      raw_sparse[v_off + vn + i] = (zz >>> 16) & 0xff
      raw_sparse[v_off + vn*2 + i] = (zz >>> 8) & 0xff
      raw_sparse[v_off + vn*3 + i] = zz & 0xff
    }
    return zlib.deflateRawSync(raw_sparse, { level: 9 })
  }

  if (codec === DVRS_CODEC_V2_RLE_CHANGED_DEFLATE) {
    let mask_bytes = align4(Math.ceil(n/8))
    let mask = Buffer.alloc(mask_bytes)
    let prev = 0
    let vals: number[] = []

    for (let i = 0; i < n; i++) {
      let cur = u32[start_idx + i]
      if (i === 0 || cur !== prev) {
        mask[i >>> 3] |= (1 << (i & 7))
        vals.push(cur)
        prev = cur
      }
    }

    let vn = vals.length
    let raw_rle = Buffer.allocUnsafe(4 + mask_bytes + vn*4)
    raw_rle.writeUInt32LE(vn, 0)
    mask.copy(raw_rle, 4)
    let v_off = 4 + mask_bytes
    for (let i = 0; i < vn; i++) {
      let b = vals[i]
      raw_rle[v_off + i] = (b >>> 24) & 0xff
      raw_rle[v_off + vn + i] = (b >>> 16) & 0xff
      raw_rle[v_off + vn*2 + i] = (b >>> 8) & 0xff
      raw_rle[v_off + vn*3 + i] = b & 0xff
    }
    return zlib.deflateRawSync(raw_rle, { level: 9 })
  }

  let is_order2 = codec === DVRS_CODEC_V2_DENSE_DELTA2_DEFLATE
  let n2 = n*2
  let n3 = n*3
  let p1 = 0
  let p2 = 0
  let raw_dense = Buffer.allocUnsafe(n*4)

  for (let i = 0; i < n; i++) {
    let bits = u32[start_idx + i]
    let st = (bits & 0x80000000) ? (~bits >>> 0) : ((bits ^ 0x80000000) >>> 0)
    let pred = is_order2 ? ((2*p1 - p2) >>> 0) : p1
    let d = (st - pred) | 0
    p2 = p1
    p1 = st
    let zz = ((d << 1) ^ (d >> 31)) >>> 0
    raw_dense[i] = (zz >>> 24) & 0xff
    raw_dense[n + i] = (zz >>> 16) & 0xff
    raw_dense[n2 + i] = (zz >>> 8) & 0xff
    raw_dense[n3 + i] = zz & 0xff
  }

  //Return statement
  return zlib.deflateRawSync(raw_dense, { level: 6 })
}


/**
 * Encodes a full-resolution numeric raster into a self-contained 16-stripe 0-ULP DVRS v2 wire frame.
 * The resulting bytes are stored verbatim on disk and streamed zero-copy over HTTP to parallel browser workers.
 *
 * @param {DvrsV2EncodeOptions} arg0_options
 *
 * @returns {Buffer}
 */
export function encodeDvrsV2WireFrame (arg0_options: DvrsV2EncodeOptions): Buffer {
  //Convert from parameters
  let data = arg0_options.data
  let encoding = arg0_options.encoding
  let height = arg0_options.height
  let is_categorical = Boolean(arg0_options.is_categorical)
  let mask_mtime_ms = arg0_options.mask_mtime_ms || 0
  let source_mtime_ms = arg0_options.source_mtime_ms || 0
  let stats = arg0_options.stats
  let stripe_count = Math.max(1, Math.min(DVRS_V2_MAX_STRIPES, Math.min(height, arg0_options.stripe_count || 16)))
  let width = arg0_options.width

  //Declare local instance variables
  let can_use_uint8 = encoding === 'uint32'
  let cell_count = width*height
  let codec = DVRS_CODEC_V2_DENSE_DELTA1_DEFLATE
  let encoding_code = encodingNameToCode(encoding)
  let eq_left = 0
  let flags = DVRS_FLAG_SERVER_PROCESSED
  let header = Buffer.alloc(DVRS_HEADER_BYTES)
  let payload_bytes = 0
  let stripe_bufs: Buffer[] = []
  let u32 = new Uint32Array(data.buffer, data.byteOffset, cell_count)
  let valid_count = 0

  //Function body
  if (is_categorical)
    flags |= DVRS_FLAG_IS_CATEGORICAL
  if (encoding === 'float32_preserve_zero')
    flags |= DVRS_FLAG_PRESERVE_ZERO

  for (let i = 0; i < cell_count; i++) {
    let v = data[i]
    if (!Number.isNaN(v) && Number.isFinite(v)) {
      valid_count++
      if (can_use_uint8 && (v < 0 || v > 255 || (v | 0) !== v))
        can_use_uint8 = false
    } else {
      can_use_uint8 = false
    }
    if (i > 0 && u32[i] === u32[i - 1])
      eq_left++
  }

  //Auto-select the smallest 0-ULP lossless codec for this raster
  if (can_use_uint8) {
    codec = DVRS_CODEC_V2_UINT8_DEFLATE
  } else if (valid_count < cell_count*0.45) {
    codec = DVRS_CODEC_V2_SPARSE_DELTA_DEFLATE
  } else if (eq_left > cell_count*0.75) {
    codec = DVRS_CODEC_V2_RLE_CHANGED_DEFLATE
  } else {
    let probe_rows = Math.max(1, Math.floor(height/stripe_count))
    let probe_y0 = Math.floor(stripe_count/2)*probe_rows
    let probe_n = Math.min(cell_count - probe_y0*width, probe_rows*width)
    let c1 = encodeSingleStripeV2(data, u32, probe_y0*width, probe_n, DVRS_CODEC_V2_DENSE_DELTA1_DEFLATE)
    let c2 = encodeSingleStripeV2(data, u32, probe_y0*width, probe_n, DVRS_CODEC_V2_DENSE_DELTA2_DEFLATE)
    codec = c2.length < c1.length*0.98 ? DVRS_CODEC_V2_DENSE_DELTA2_DEFLATE : DVRS_CODEC_V2_DENSE_DELTA1_DEFLATE
  }

  let base_rows = Math.floor(height/stripe_count)
  let y_cursor = 0
  for (let s = 0; s < stripe_count; s++) {
    let rows = (s === stripe_count - 1) ? (height - y_cursor) : base_rows
    let comp = encodeSingleStripeV2(data, u32, y_cursor*width, rows*width, codec)
    let entry_off = DVRS_V2_STRIPE_TABLE_OFFSET + s*8

    header.writeUInt32LE(comp.length, entry_off)
    header.writeUInt16LE(y_cursor, entry_off + 4)
    header.writeUInt16LE(rows, entry_off + 6)
    stripe_bufs.push(comp)
    payload_bytes += comp.length
    y_cursor += rows
  }

  header.writeUInt32LE(DVRS_MAGIC, 0)
  header.writeUInt32LE(DVRS_VERSION_V2, 4)
  header.writeUInt32LE(flags >>> 0, 8)
  header.writeUInt32LE(codec, 12)
  header.writeUInt32LE(width, 16)
  header.writeUInt32LE(height, 20)
  header.writeUInt32LE(stats.full_width, 24)
  header.writeUInt32LE(stats.full_height, 28)
  header.writeUInt32LE(encoding_code, 32)
  header.writeUInt32LE(payload_bytes, 36)
  header.writeUInt32LE(valid_count, 40)
  header.writeUInt32LE(stats.full_valid_count, 44)
  header.writeUInt32LE(stats.full_total_cells, 48)
  header.writeUInt32LE(DVRS_HIST_BIN_COUNT, 52)
  header.writeDoubleLE(stats.full_min, 56)
  header.writeDoubleLE(stats.full_max, 64)
  header.writeDoubleLE(stats.full_mean, 72)
  header.writeDoubleLE(stats.full_std_dev, 80)
  header.writeDoubleLE(stats.full_total, 88)
  header.writeDoubleLE(stats.hist_min, 96)
  header.writeDoubleLE(stats.hist_max, 104)
  header.writeDoubleLE(source_mtime_ms, 112)
  header.writeDoubleLE(mask_mtime_ms, 120)

  for (let i = 0; i < DVRS_HIST_BIN_COUNT; i++)
    header.writeUInt32LE(stats.hist_counts[i] >>> 0, 128 + i*4)

  for (let i = 0; i < DVRS_PERCENTILE_COUNT; i++)
    header.writeFloatLE(stats.percentiles101[i], 368 + i*4)

  header.writeUInt32LE(stripe_count, DVRS_V2_STRIPE_COUNT_OFFSET)
  header.writeUInt32LE(0, DVRS_V2_STRIPE_FLAGS_OFFSET)

  //Return statement
  return Buffer.concat([header, ...stripe_bufs], DVRS_HEADER_BYTES + payload_bytes)
}


/**
 * Parses the stripe offset table from a 1024-byte DVRS v2 header buffer.
 *
 * @param {Buffer} arg0_header
 *
 * @returns {{ codec: number; height: number; stripe_count: number; stripes: DvrsV2StripeEntry[]; width: number } | null}
 */
export function parseDvrsV2HeaderTable (arg0_header: Buffer): {
  codec: number
  height: number
  stripe_count: number
  stripes: DvrsV2StripeEntry[]
  width: number
} | null {
  //Convert from parameters
  let header = arg0_header

  //Guard clauses
  if (!header || header.length < DVRS_HEADER_BYTES)
    return null
  if (header.readUInt32LE(0) !== DVRS_MAGIC || header.readUInt32LE(4) !== DVRS_VERSION_V2)
    return null

  //Declare local instance variables
  let codec = header.readUInt32LE(12)
  let height = header.readUInt32LE(20)
  let offset_cursor = DVRS_HEADER_BYTES
  let stripe_count = header.readUInt32LE(DVRS_V2_STRIPE_COUNT_OFFSET)
  let stripes: DvrsV2StripeEntry[] = []
  let width = header.readUInt32LE(16)

  if (stripe_count < 1 || stripe_count > DVRS_V2_MAX_STRIPES)
    return null

  //Function body
  for (let s = 0; s < stripe_count; s++) {
    let entry_off = DVRS_V2_STRIPE_TABLE_OFFSET + s*8
    let comp_len = header.readUInt32LE(entry_off)
    let y0 = header.readUInt16LE(entry_off + 4)
    let rows = header.readUInt16LE(entry_off + 6)
    stripes.push({ comp_len, offset: offset_cursor, rows, y0 })
    offset_cursor += comp_len
  }

  //Return statement
  return { codec, height, stripe_count, stripes, width }
}


/**
 * Samples a single exact full-resolution pixel value from a DVRS v2 buffer by inflating only the matching stripe.
 *
 * @param {Buffer} arg0_v2_wire
 * @param {number} arg1_pixel_x
 * @param {number} arg2_pixel_y
 *
 * @returns {number | null}
 */
export function sampleDvrsV2WirePixel (
  arg0_v2_wire: Buffer,
  arg1_pixel_x: number,
  arg2_pixel_y: number
): number | null {
  //Convert from parameters
  let px = arg1_pixel_x
  let py = arg2_pixel_y
  let wire = arg0_v2_wire

  //Declare local instance variables
  let table = parseDvrsV2HeaderTable(wire)

  //Guard clauses
  if (!table || px < 0 || px >= table.width || py < 0 || py >= table.height)
    return null

  //Function body
  for (let s = 0; s < table.stripes.length; s++) {
    let st = table.stripes[s]
    if (py >= st.y0 && py < st.y0 + st.rows) {
      if (st.offset + st.comp_len > wire.length)
        return null
      let comp = wire.subarray(st.offset, st.offset + st.comp_len)
      let stripe_f32 = decodeDvrsV2StripeToFloat32(comp, table.width, st.rows, table.codec)
      let val = stripe_f32[(py - st.y0)*table.width + px]
      return Number.isFinite(val) ? val : null
    }
  }

  //Return statement
  return null
}
