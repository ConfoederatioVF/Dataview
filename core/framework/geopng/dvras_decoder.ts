import type { DecodedRaster } from './types.ts'

let DVRS_CODEC_DENSE_F32 = 0
let DVRS_CODEC_SPARSE_F32 = 1
let DVRS_CODEC_UINT8 = 2
let DVRS_FLAG_IS_LOD0 = 1
let DVRS_FLAG_SERVER_PROCESSED = 2
let DVRS_HEADER_BYTES = 1024
let DVRS_HIST_BIN_COUNT = 60
let DVRS_MAGIC = 0x53525644 //'DVRS'
let DVRS_PERCENTILE_COUNT = 101
let DVRS_VERSION = 1

export interface ParsedDvrsResult {
  isLod0: boolean
  isServerProcessed: boolean
  raster: DecodedRaster
}

/**
 * Aligns a byte count upward to the nearest multiple of 4.
 *
 * @param {number} arg0_bytes
 *
 * @returns {number}
 */
function align4 (arg0_bytes: number): number {
  //Convert from parameters
  let bytes = arg0_bytes

  //Return statement
  return (bytes + 3) & ~3
}


/**
 * Parses a binary DVRS wire frame into a DecodedRaster with exact full-resolution statistics.
 * Uses zero-copy Float32Array views for dense frames and bit-scan unpacking for sparse frames.
 *
 * @param {ArrayBuffer} arg0_buffer
 *
 * @returns {ParsedDvrsResult | null}
 */
export function parseDvrsBuffer (arg0_buffer: ArrayBuffer): ParsedDvrsResult | null {
  //Convert from parameters
  let buffer = arg0_buffer

  //Guard clauses
  if (!buffer || buffer.byteLength < DVRS_HEADER_BYTES)
    return null

  //Declare local instance variables
  let dv = new DataView(buffer)
  let magic = dv.getUint32(0, true)
  let version = dv.getUint32(4, true)

  if (magic !== DVRS_MAGIC || version !== DVRS_VERSION)
    return null

  let bin_count: number
  let bin_edges: number[]
  let bin_width: number
  let cell_count: number
  let codec: number
  let data: Float32Array
  let flags: number
  let full_height: number
  let full_max: number
  let full_mean: number
  let full_min: number
  let full_std_dev: number
  let full_total: number
  let full_total_cells: number
  let full_valid_count: number
  let full_width: number
  let height: number
  let hist_counts: number[]
  let hist_max: number
  let hist_min: number
  let payload_bytes: number
  let payload_valid_count: number
  let percentiles101: Float32Array
  let quantiles: Record<number, number>
  let width: number

  //Function body
  flags = dv.getUint32(8, true)
  codec = dv.getUint32(12, true)
  width = dv.getUint32(16, true)
  height = dv.getUint32(20, true)
  full_width = dv.getUint32(24, true)
  full_height = dv.getUint32(28, true)
  payload_bytes = dv.getUint32(36, true)
  payload_valid_count = dv.getUint32(40, true)
  full_valid_count = dv.getUint32(44, true)
  full_total_cells = dv.getUint32(48, true)
  bin_count = dv.getUint32(52, true) || DVRS_HIST_BIN_COUNT

  if (buffer.byteLength < DVRS_HEADER_BYTES + payload_bytes)
    return null

  full_min = dv.getFloat64(56, true)
  full_max = dv.getFloat64(64, true)
  full_mean = dv.getFloat64(72, true)
  full_std_dev = dv.getFloat64(80, true)
  full_total = dv.getFloat64(88, true)
  hist_min = dv.getFloat64(96, true)
  hist_max = dv.getFloat64(104, true)

  hist_counts = new Array(bin_count)
  for (let i = 0; i < bin_count; i++)
    hist_counts[i] = dv.getUint32(128 + i*4, true)

  bin_edges = new Array(bin_count + 1)
  bin_width = (hist_max - hist_min)/bin_count || 1
  for (let i = 0; i <= bin_count; i++)
    bin_edges[i] = hist_min + i*bin_width

  percentiles101 = new Float32Array(DVRS_PERCENTILE_COUNT)
  for (let i = 0; i < DVRS_PERCENTILE_COUNT; i++)
    percentiles101[i] = dv.getFloat32(368 + i*4, true)

  quantiles = {}
  if (full_valid_count > 0) {
    let p_keys = [0, 5, 10, 25, 50, 75, 90, 95, 100]
    for (let i = 0; i < p_keys.length; i++) {
      let p = p_keys[i]
      quantiles[p] = percentiles101[p]
    }
  }

  cell_count = width*height

  if (codec === DVRS_CODEC_DENSE_F32) {
    //Zero-copy view directly over the 1024-byte-aligned ArrayBuffer
    data = new Float32Array(buffer, DVRS_HEADER_BYTES, cell_count)
  } else if (codec === DVRS_CODEC_UINT8) {
    let u8 = new Uint8Array(buffer, DVRS_HEADER_BYTES, cell_count)
    data = new Float32Array(cell_count)
    for (let i = 0; i < cell_count; i++)
      data[i] = u8[i]
  } else if (codec === DVRS_CODEC_SPARSE_F32) {
    let mask_bytes = align4(Math.ceil(cell_count/8))
    let mask_u32 = new Uint32Array(buffer, DVRS_HEADER_BYTES, mask_bytes >>> 2)
    let vals_f32 = new Float32Array(buffer, DVRS_HEADER_BYTES + mask_bytes, payload_valid_count)
    let out = new Float32Array(cell_count)
    let read_idx = 0

    out.fill(Number.NaN)
    for (let w_i = 0; w_i < mask_u32.length; w_i++) {
      let bits = mask_u32[w_i]
      if (bits === 0)
        continue
      let base = w_i << 5
      for (; bits !== 0; ) {
        let lsb = bits & -bits
        let bit_pos = 31 - Math.clz32(lsb)
        let cell_idx = base + bit_pos
        if (cell_idx < cell_count)
          out[cell_idx] = vals_f32[read_idx++]
        bits ^= lsb
      }
    }
    data = out
  } else {
    return null
  }

  let is_lod0 = (flags & DVRS_FLAG_IS_LOD0) !== 0
  let is_server_processed = (flags & DVRS_FLAG_SERVER_PROCESSED) !== 0

  let raster: DecodedRaster = {
    bounds: [-180, -90, 180, 90],
    data,
    fullHeight: full_height,
    fullWidth: full_width,
    height,
    histogram: {
      bins: bin_edges,
      counts: hist_counts,
      max: hist_max,
      min: hist_min,
    },
    isLodPreview: is_lod0,
    max: full_max,
    mean: full_mean,
    min: full_min,
    percentiles101,
    quantiles,
    stdDev: full_std_dev,
    total: full_total,
    totalCells: full_total_cells,
    validCount: full_valid_count,
    width,
  }

  //Return statement
  return {
    isLod0: is_lod0,
    isServerProcessed: is_server_processed,
    raster,
  }
}
