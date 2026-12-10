import fs from 'fs'

export type RasterCubeKind = 'demographics' | 'sectors'

export interface DecodedRasterCube {
  built_at_ms: number
  channels: number
  col_indices: Uint16Array
  col_to_slot: Uint32Array
  global_sums: Float64Array
  height: number
  kind: RasterCubeKind
  method: 'average' | 'sum'
  nz_count: number
  prefix_cells: Float64Array
  row_offsets: Uint32Array
  source_max_mtime_ms: number
  values: Float32Array
  width: number
}

export interface RasterCubeHeaderInfo {
  built_at_ms: number
  channels: number
  global_sums: Float64Array
  height: number
  kind: RasterCubeKind
  method: 'average' | 'sum'
  nz_count: number
  payload_bytes: number
  source_max_mtime_ms: number
  version: number
  width: number
}

let CUBE_HEADER_BYTES = 64
let CUBE_MAGIC = 0x42435644 //'DVCB' in little-endian
let CUBE_VERSION = 1

/**
 * Aligns a byte length upward to the nearest multiple of 4.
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
 * Decodes a .dvcube binary Buffer into zero-copy typed views and builds the in-RAM
 * O(1) column-to-slot LUT and row-reset Float64 prefix sums.
 *
 * @param {Buffer} arg0_buffer
 *
 * @returns {DecodedRasterCube | null}
 */
export function decodeRasterCubeBuffer (arg0_buffer: Buffer): DecodedRasterCube | null {
  //Convert from parameters
  let raw_buf = arg0_buffer

  //Guard clauses
  if (!raw_buf || raw_buf.length < CUBE_HEADER_BYTES)
    return null
  if (raw_buf.readUInt32LE(0) !== CUBE_MAGIC)
    return null
  if (raw_buf.readUInt32LE(4) !== CUBE_VERSION)
    return null

  //Declare local instance variables
  let aligned_buf: Buffer
  let built_at_ms: number
  let channels: number
  let col_bytes: number
  let col_indices: Uint16Array
  let col_to_slot: Uint32Array
  let cur_off: number
  let global_bytes: number
  let global_sums: Float64Array
  let height: number
  let kind_code: number
  let kind: RasterCubeKind
  let method_code: number
  let method: 'average' | 'sum'
  let nz_count: number
  let payload_bytes: number
  let prefix_cells: Float64Array
  let row_bytes: number
  let row_offsets: Uint32Array
  let source_max_mtime_ms: number
  let val_bytes: number
  let values: Float32Array
  let width: number

  //Function body
  //Ensure 8-byte alignment for Float64Array view
  if ((raw_buf.byteOffset & 7) !== 0) {
    aligned_buf = Buffer.allocUnsafe(raw_buf.length)
    raw_buf.copy(aligned_buf)
  } else {
    aligned_buf = raw_buf
  }

  kind_code = aligned_buf.readUInt32LE(8)
  kind = kind_code === 2 ? 'sectors' : 'demographics'
  width = aligned_buf.readUInt32LE(12)
  height = aligned_buf.readUInt32LE(16)
  channels = aligned_buf.readUInt32LE(20)
  nz_count = aligned_buf.readUInt32LE(24)
  method_code = aligned_buf.readUInt32LE(28)
  method = method_code === 2 ? 'average' : 'sum'
  source_max_mtime_ms = aligned_buf.readDoubleLE(32)
  built_at_ms = aligned_buf.readDoubleLE(40)
  payload_bytes = aligned_buf.readUInt32LE(48)

  global_bytes = channels*8
  row_bytes = (height + 1)*4
  col_bytes = align4(nz_count*2)
  val_bytes = nz_count*channels*4

  if (aligned_buf.length < CUBE_HEADER_BYTES + global_bytes + row_bytes + col_bytes + val_bytes)
    return null
  if (payload_bytes > 0 && aligned_buf.length < CUBE_HEADER_BYTES + payload_bytes)
    return null

  cur_off = CUBE_HEADER_BYTES
  global_sums = new Float64Array(aligned_buf.buffer, aligned_buf.byteOffset + cur_off, channels)
  cur_off += global_bytes
  row_offsets = new Uint32Array(aligned_buf.buffer, aligned_buf.byteOffset + cur_off, height + 1)
  cur_off += row_bytes
  col_indices = new Uint16Array(aligned_buf.buffer, aligned_buf.byteOffset + cur_off, nz_count)
  cur_off += col_bytes
  values = new Float32Array(aligned_buf.buffer, aligned_buf.byteOffset + cur_off, nz_count*channels)

  //Build O(1) column-to-slot LUT and row-reset Float64 prefix sums for sub-millisecond queries
  col_to_slot = new Uint32Array(height*(width + 1))
  prefix_cells = new Float64Array((nz_count + height)*channels)

  for (let r = 0; r < height; r++) {
    let cur_slot = row_offsets[r]
    let lut_base = r*(width + 1)
    let p_row_base = (cur_slot + r)*channels
    let r_end = row_offsets[r + 1]
    let r_start = cur_slot

    for (let c = 0; c <= width; c++) {
      while (cur_slot < r_end && col_indices[cur_slot] < c)
        cur_slot++
      col_to_slot[lut_base + c] = cur_slot - r_start
    }

    for (let s_idx = r_start; s_idx < r_end; s_idx++) {
      let prev_base = p_row_base + (s_idx - r_start)*channels
      let next_base = prev_base + channels
      let v_base = s_idx*channels
      for (let k = 0; k < channels; k++)
        prefix_cells[next_base + k] = prefix_cells[prev_base + k] + values[v_base + k]
    }
  }

  //Return statement
  return {
    built_at_ms,
    channels,
    col_indices,
    col_to_slot,
    global_sums,
    height,
    kind,
    method,
    nz_count,
    prefix_cells,
    row_offsets,
    source_max_mtime_ms,
    values,
    width,
  }
}

/**
 * Encodes multi-channel Float32Array planes into a compact sparse cell-major .dvcube binary Buffer.
 *
 * @param {object} arg0_options
 * @param {number} [arg0_options.built_at_ms]
 * @param {number} arg0_options.channels
 * @param {Float64Array | number[]} arg0_options.global_sums
 * @param {number} arg0_options.height
 * @param {RasterCubeKind} arg0_options.kind
 * @param {'average' | 'sum'} [arg0_options.method='sum']
 * @param {Float32Array[]} arg0_options.planes
 * @param {number} arg0_options.source_max_mtime_ms
 * @param {number} arg0_options.width
 *
 * @returns {Buffer}
 */
export function encodeRasterCubeBuffer (arg0_options: {
  built_at_ms?: number
  channels: number
  global_sums: Float64Array | number[]
  height: number
  kind: RasterCubeKind
  method?: 'average' | 'sum'
  planes: Float32Array[]
  source_max_mtime_ms: number
  width: number
}): Buffer {
  //Convert from parameters
  let options = arg0_options
  let built_at_ms = options.built_at_ms !== undefined ? options.built_at_ms : Date.now()
  let channels = options.channels
  let global_sums = options.global_sums
  let height = options.height
  let kind = options.kind
  let method = options.method || 'sum'
  let planes = options.planes
  let source_max_mtime_ms = options.source_max_mtime_ms
  let width = options.width

  //Declare local instance variables
  let active_mask = new Uint8Array(width*height)
  let col_bytes: number
  let col_indices: Uint16Array
  let cur_off: number
  let global_bytes = channels*8
  let global_view: Float64Array
  let kind_code = kind === 'sectors' ? 2 : 1
  let method_code = method === 'average' ? 2 : 1
  let nz_count = 0
  let out_buf: Buffer
  let payload_bytes: number
  let row_bytes = (height + 1)*4
  let row_offsets = new Uint32Array(height + 1)
  let slot = 0
  let total_cells = width*height
  let val_bytes: number
  let values: Float32Array

  //Function body
  for (let k = 0; k < channels; k++) {
    let plane = planes[k]
    if (!plane)
      continue
    for (let i = 0; i < total_cells; i++) {
      let v = plane[i]
      if (v > 0 && v < 1e12)
        active_mask[i] = 1
    }
  }

  for (let r = 0; r < height; r++) {
    row_offsets[r] = nz_count
    let row_base = r*width
    for (let c = 0; c < width; c++) {
      if (active_mask[row_base + c] !== 0)
        nz_count++
    }
  }
  row_offsets[height] = nz_count

  col_bytes = align4(nz_count*2)
  val_bytes = nz_count*channels*4
  payload_bytes = global_bytes + row_bytes + col_bytes + val_bytes
  out_buf = Buffer.alloc(CUBE_HEADER_BYTES + payload_bytes)

  //Write 64-byte header
  out_buf.writeUInt32LE(CUBE_MAGIC, 0)
  out_buf.writeUInt32LE(CUBE_VERSION, 4)
  out_buf.writeUInt32LE(kind_code, 8)
  out_buf.writeUInt32LE(width, 12)
  out_buf.writeUInt32LE(height, 16)
  out_buf.writeUInt32LE(channels, 20)
  out_buf.writeUInt32LE(nz_count, 24)
  out_buf.writeUInt32LE(method_code, 28)
  out_buf.writeDoubleLE(source_max_mtime_ms, 32)
  out_buf.writeDoubleLE(built_at_ms, 40)
  out_buf.writeUInt32LE(payload_bytes, 48)

  //Section 1: Float64 exact global sums
  cur_off = CUBE_HEADER_BYTES
  global_view = new Float64Array(out_buf.buffer, out_buf.byteOffset + cur_off, channels)
  for (let k = 0; k < channels; k++)
    global_view[k] = Number(global_sums[k] || 0)
  cur_off += global_bytes

  //Section 2: Uint32 row offsets
  Buffer.from(row_offsets.buffer, row_offsets.byteOffset, row_offsets.byteLength).copy(out_buf, cur_off)
  cur_off += row_bytes

  //Section 3 & 4: Uint16 column indices and Float32 cell-major channel values
  col_indices = new Uint16Array(out_buf.buffer, out_buf.byteOffset + cur_off, nz_count)
  values = new Float32Array(out_buf.buffer, out_buf.byteOffset + cur_off + col_bytes, nz_count*channels)

  for (let r = 0; r < height; r++) {
    let row_base = r*width
    for (let c = 0; c < width; c++) {
      let cell_idx = row_base + c
      if (active_mask[cell_idx] === 0)
        continue
      col_indices[slot] = c
      let v_base = slot*channels
      for (let k = 0; k < channels; k++) {
        let plane = planes[k]
        let v = plane ? plane[cell_idx] : 0
        values[v_base + k] = (v > 0 && v < 1e12) ? v : 0
      }
      slot++
    }
  }

  //Return statement
  return out_buf
}

/**
 * Evaluates all channels simultaneously across packed scanline spans [row, c_start, c_end, ...]
 * in O(num_spans * channels) using precomputed O(1) slot lookup and row-reset Float64 prefix sums.
 *
 * @param {DecodedRasterCube} arg0_cube
 * @param {Int32Array} arg1_packed_spans
 *
 * @returns {Float64Array}
 */
export function queryRasterCubeSpans (
  arg0_cube: DecodedRasterCube,
  arg1_packed_spans: Int32Array
): Float64Array {
  //Convert from parameters
  let cube = arg0_cube
  let spans = arg1_packed_spans

  //Declare local instance variables
  let channels = cube.channels
  let col_to_slot = cube.col_to_slot
  let h = cube.height
  let prefix_cells = cube.prefix_cells
  let row_offsets = cube.row_offsets
  let span_len = spans.length
  let sums = new Float64Array(channels)
  let w = cube.width
  let w_stride = w + 1

  //Function body
  for (let i = 0; i < span_len; i += 3) {
    let r = spans[i]
    if (r < 0 || r >= h)
      continue
    let c0 = spans[i + 1]
    let c1 = spans[i + 2]
    if (c0 < 0)
      c0 = 0
    if (c1 >= w)
      c1 = w - 1
    if (c0 > c1)
      continue

    let lut_base = r*w_stride
    let l0 = col_to_slot[lut_base + c0]
    let l1 = col_to_slot[lut_base + c1 + 1]
    if (l0 >= l1)
      continue

    let p_row_base = (row_offsets[r] + r)*channels
    let b0 = p_row_base + l0*channels
    let b1 = p_row_base + l1*channels
    for (let k = 0; k < channels; k++)
      sums[k] += prefix_cells[b1 + k] - prefix_cells[b0 + k]
  }

  //Return statement
  return sums
}

/**
 * Reads only the 64-byte header and exact global totals from a .dvcube file asynchronously.
 *
 * @param {string} arg0_filepath
 * @param {number} arg1_expected_channels
 *
 * @returns {Promise<RasterCubeHeaderInfo | null>}
 */
export async function readRasterCubeHeaderAsync (
  arg0_filepath: string,
  arg1_expected_channels: number
): Promise<RasterCubeHeaderInfo | null> {
  //Convert from parameters
  let expected_channels = arg1_expected_channels
  let filepath = arg0_filepath

  //Declare local instance variables
  let fd: fs.promises.FileHandle | null = null
  let read_len = CUBE_HEADER_BYTES + expected_channels*8

  //Function body
  try {
    fd = await fs.promises.open(filepath, 'r')
    let buf = Buffer.alloc(read_len)
    let read_res = await fd.read(buf, 0, read_len, 0)
    if (read_res.bytesRead < CUBE_HEADER_BYTES)
      return null
    if (buf.readUInt32LE(0) !== CUBE_MAGIC || buf.readUInt32LE(4) !== CUBE_VERSION)
      return null

    let channels = buf.readUInt32LE(20)
    if (read_res.bytesRead < CUBE_HEADER_BYTES + channels*8)
      return null

    let kind_code = buf.readUInt32LE(8)
    let method_code = buf.readUInt32LE(28)
    let global_sums = new Float64Array(channels)
    for (let k = 0; k < channels; k++)
      global_sums[k] = buf.readDoubleLE(CUBE_HEADER_BYTES + k*8)

    //Return statement
    return {
      built_at_ms: buf.readDoubleLE(40),
      channels,
      global_sums,
      height: buf.readUInt32LE(16),
      kind: kind_code === 2 ? 'sectors' : 'demographics',
      method: method_code === 2 ? 'average' : 'sum',
      nz_count: buf.readUInt32LE(24),
      payload_bytes: buf.readUInt32LE(48),
      source_max_mtime_ms: buf.readDoubleLE(32),
      version: buf.readUInt32LE(4),
      width: buf.readUInt32LE(12),
    }
  } catch {
    //Return statement
    return null
  } finally {
    if (fd)
      await fd.close().catch(() => {})
  }
}
