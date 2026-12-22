import {
  decodeDeltaInt16ToFloat32,
  encodeFloat32ToDeltaInt16,
} from '../atlas/dvsb_format.ts'

export let DVHV_MAGIC = 0x31564844 // 'DHV1'
export let DVHT_MAGIC = 0x31544844 // 'DHT1'
export let DVHV_VERSION = 1
export let DVHV_HEADER_BYTES = 48
export let DVHT_HEADER_BYTES = 48
export let DVHV_TILE_HEADER_BYTES = 24
export let DVHV_PHASE_LAND = 0
export let DVHV_PHASE_GLACIER = 1

export type HollingerIndexArray = Uint16Array | Uint32Array

export interface HollingerVectorMesh {
  fill_index_count: number
  fill_indices: HollingerIndexArray
  fill_land_vert_count: number
  fill_phase_ids: Uint8Array
  fill_positions: Float32Array
  fill_vert_count: number
  lod_idx: number
  snap_year: number
  stroke_index_count: number
  stroke_indices: HollingerIndexArray
  stroke_land_vert_count: number
  stroke_phase_ids: Uint8Array
  stroke_positions: Float32Array
  stroke_vert_count: number
}

export interface HollingerVectorTimelinePool {
  fill_indices: HollingerIndexArray
  fill_phase_ids: Uint8Array
  fill_positions: Float32Array
  fill_vert_count: number
  frame_fill_counts: Int32Array[]
  frame_fill_offsets: Int32Array[]
  frame_stroke_counts: Int32Array[]
  frame_stroke_offsets: Int32Array[]
  frame_years: Int32Array
  lod_idx: number
  num_frames: number
  stroke_indices: HollingerIndexArray
  stroke_phase_ids: Uint8Array
  stroke_positions: Float32Array
  stroke_vert_count: number
}

export interface HollingerDecodedTileBlob {
  fill_delta_i16: Int16Array
  fill_tri_indices: Uint32Array
  fill_vert_count: number
  stroke_delta_i16: Int16Array
  stroke_line_indices: Uint32Array
  stroke_vert_count: number
}


/**
 * Encodes a single spatial tile's pre-triangulated fill mesh and clipped coastline line segments
 * into a compact 4-byte-aligned binary blob whose delta coordinate streams can be concatenated directly.
 *
 * @param {object} arg0_tile
 * @param {Uint32Array} arg0_tile.fill_indices
 * @param {Float32Array} arg0_tile.fill_positions
 * @param {Uint32Array} arg0_tile.stroke_indices
 * @param {Float32Array} arg0_tile.stroke_positions
 *
 * @returns {Uint8Array}
 */
export function encodeHollingerTileBlob (arg0_tile: {
  fill_indices: Uint32Array
  fill_positions: Float32Array
  stroke_indices: Uint32Array
  stroke_positions: Float32Array
}): Uint8Array {
  //Convert from parameters
  let fill_indices = arg0_tile.fill_indices
  let fill_positions = arg0_tile.fill_positions
  let stroke_indices = arg0_tile.stroke_indices
  let stroke_positions = arg0_tile.stroke_positions

  //Declare local instance variables
  let fill_delta = encodeFloat32ToDeltaInt16(fill_positions)
  let fill_delta_bytes = (fill_delta.length*2 + 3) & ~3
  let fill_idx_bytes = fill_indices.length*4
  let fill_vc = fill_positions.length >>> 1
  let stroke_delta = encodeFloat32ToDeltaInt16(stroke_positions)
  let stroke_delta_bytes = (stroke_delta.length*2 + 3) & ~3
  let stroke_idx_bytes = stroke_indices.length*4
  let stroke_vc = stroke_positions.length >>> 1
  let total_bytes = DVHV_TILE_HEADER_BYTES + fill_delta_bytes + fill_idx_bytes + stroke_delta_bytes + stroke_idx_bytes

  //Function body
  let out = new Uint8Array(total_bytes)
  let dv = new DataView(out.buffer, out.byteOffset, out.byteLength)
  dv.setUint32(0, fill_vc, true)
  dv.setUint32(4, fill_indices.length, true)
  dv.setUint32(8, fill_delta.length, true)
  dv.setUint32(12, stroke_vc, true)
  dv.setUint32(16, stroke_indices.length, true)
  dv.setUint32(20, stroke_delta.length, true)

  let off = DVHV_TILE_HEADER_BYTES
  if (fill_delta.length > 0)
    out.set(new Uint8Array(fill_delta.buffer, fill_delta.byteOffset, fill_delta.byteLength), off)
  off += fill_delta_bytes

  if (fill_indices.length > 0)
    out.set(new Uint8Array(fill_indices.buffer, fill_indices.byteOffset, fill_indices.byteLength), off)
  off += fill_idx_bytes

  if (stroke_delta.length > 0)
    out.set(new Uint8Array(stroke_delta.buffer, stroke_delta.byteOffset, stroke_delta.byteLength), off)
  off += stroke_delta_bytes

  if (stroke_indices.length > 0)
    out.set(new Uint8Array(stroke_indices.buffer, stroke_indices.byteOffset, stroke_indices.byteLength), off)

  //Return statement
  return out
}


/**
 * Compacts a `Uint32Array` index buffer into `Uint16Array` whenever `arg1_vert_count <= 65535`,
 * cutting GPU index upload volume and VRAM usage in half.
 *
 * @param {Uint32Array} arg0_indices
 * @param {number} arg1_vert_count
 *
 * @returns {HollingerIndexArray}
 */
export function compactIndexArray (
  arg0_indices: Uint32Array,
  arg1_vert_count: number
): HollingerIndexArray {
  //Convert from parameters
  let indices = arg0_indices
  let vert_count = arg1_vert_count

  //Guard clauses
  if (vert_count > 65535)
    return indices

  //Function body
  let out = new Uint16Array(indices.length)
  for (let i = 0; i < indices.length; i++)
    out[i] = indices[i]

  //Return statement
  return out
}


/**
 * Packs static-base and unique dynamic tiles into ONE unified GPU index buffer and emits
 * coalesced per-frame `(counts, byteOffsets)` multi-draw span tables for zero-upload playback.
 *
 * @param {object} arg0_options
 *
 * @returns {object}
 */
export function buildUnifiedTimelineSpans (arg0_options: {
  frame_ref_starts: Uint32Array
  frame_tile_refs: Uint32Array
  num_frames: number
  num_unique_tiles: number
  shifted_indices: Uint32Array
  tile_idx_starts: Uint32Array
  vert_count: number
}): {
  frame_counts: Int32Array[]
  frame_offsets: Int32Array[]
  pool_indices: HollingerIndexArray
} {
  //Convert from parameters
  let frame_ref_starts = arg0_options.frame_ref_starts
  let frame_tile_refs = arg0_options.frame_tile_refs
  let num_frames = arg0_options.num_frames
  let num_unique = arg0_options.num_unique_tiles
  let shifted = arg0_options.shifted_indices
  let tile_starts = arg0_options.tile_idx_starts
  let vert_count = arg0_options.vert_count

  //Declare local instance variables
  let is_static = new Uint8Array(num_unique)
  let tile_frame_counts = new Uint32Array(num_unique)
  let tile_new_len = new Uint32Array(num_unique)
  let tile_new_start = new Uint32Array(num_unique)
  let total_idx_len = shifted.length

  //Function body
  for (let i = 0; i < frame_tile_refs.length; i++)
    tile_frame_counts[frame_tile_refs[i]]++

  if (num_frames > 1) {
    for (let t = 0; t < num_unique; t++) {
      if (tile_frame_counts[t] === num_frames)
        is_static[t] = 1
    }
  }

  //Pack all static tiles contiguously at [0 .. static_len), followed once by all dynamic unique tiles
  let packed_u32 = new Uint32Array(total_idx_len)
  let cur = 0
  for (let t = 0; t < num_unique; t++) {
    if (!is_static[t])
      continue
    let a = tile_starts[t]
    let b = tile_starts[t + 1]
    let len = b - a
    if (len > 0) {
      packed_u32.set(shifted.subarray(a, b), cur)
      cur += len
    }
  }
  let static_len = cur

  for (let t = 0; t < num_unique; t++) {
    if (is_static[t])
      continue
    let a = tile_starts[t]
    let b = tile_starts[t + 1]
    let len = b - a
    tile_new_start[t] = cur
    tile_new_len[t] = len
    if (len > 0) {
      packed_u32.set(shifted.subarray(a, b), cur)
      cur += len
    }
  }

  let pool_indices = compactIndexArray(packed_u32, vert_count)
  let bytes_per_idx = pool_indices.BYTES_PER_ELEMENT
  let frame_counts: Int32Array[] = new Array(num_frames)
  let frame_offsets: Int32Array[] = new Array(num_frames)

  for (let fi = 0; fi < num_frames; fi++) {
    let r0 = frame_ref_starts[fi]
    let r1 = frame_ref_starts[fi + 1]
    let spans: Array<{ len: number; start: number }> = []
    if (static_len > 0)
      spans.push({ len: static_len, start: 0 })

    for (let x = r0; x < r1; x++) {
      let tid = frame_tile_refs[x]
      if (is_static[tid])
        continue
      let len = tile_new_len[tid]
      if (len > 0)
        spans.push({ len, start: tile_new_start[tid] })
    }

    if (spans.length > 1)
      spans.sort((arg0_a, arg1_b) => arg0_a.start - arg1_b.start)

    //Coalesce adjacent contiguous runs to minimise multi-draw span count
    let merged_cnt = 0
    let m_starts: number[] = []
    let m_lens: number[] = []
    for (let i = 0; i < spans.length; i++) {
      let s = spans[i]
      if (merged_cnt > 0 && (m_starts[merged_cnt - 1] + m_lens[merged_cnt - 1]) === s.start) {
        m_lens[merged_cnt - 1] += s.len
      } else {
        m_starts.push(s.start)
        m_lens.push(s.len)
        merged_cnt++
      }
    }

    let counts_arr = new Int32Array(merged_cnt)
    let offsets_arr = new Int32Array(merged_cnt)
    for (let i = 0; i < merged_cnt; i++) {
      counts_arr[i] = m_lens[i]
      offsets_arr[i] = m_starts[i]*bytes_per_idx
    }
    frame_counts[fi] = counts_arr
    frame_offsets[fi] = offsets_arr
  }

  //Return statement
  return {
    frame_counts,
    frame_offsets,
    pool_indices,
  }
}


/**
 * Parses a single `DVHV1` binary wire packet into flat TypedArrays ready for WebGL2 upload.
 *
 * @param {ArrayBuffer} arg0_buffer
 *
 * @returns {HollingerVectorMesh}
 */
export function parseDvhvPacket (arg0_buffer: ArrayBuffer): HollingerVectorMesh {
  //Convert from parameters
  let ab = arg0_buffer
  let dv = new DataView(ab)

  //Guard clauses
  if (ab.byteLength < DVHV_HEADER_BYTES)
    throw new Error(`Invalid DVHV packet: byteLength=${ab.byteLength} < ${DVHV_HEADER_BYTES}`)
  let magic = dv.getUint32(0, true)
  if (magic !== DVHV_MAGIC)
    throw new Error(`Invalid DVHV magic: 0x${magic.toString(16)}`)
  let version = dv.getUint32(4, true)
  if (version !== DVHV_VERSION)
    throw new Error(`Unsupported DVHV version: ${version}`)

  //Declare local instance variables
  let fill_delta_cnt = dv.getUint32(28, true)
  let fill_idx_cnt = dv.getUint32(24, true)
  let fill_land_vc = dv.getUint32(20, true)
  let fill_vc = dv.getUint32(16, true)
  let lod_idx = dv.getUint32(12, true)
  let off = DVHV_HEADER_BYTES
  let snap_year = dv.getInt32(8, true)
  let stroke_delta_cnt = dv.getUint32(44, true)
  let stroke_idx_cnt = dv.getUint32(40, true)
  let stroke_land_vc = dv.getUint32(36, true)
  let stroke_vc = dv.getUint32(32, true)

  //Function body
  let fill_delta = new Int16Array(ab, off, fill_delta_cnt)
  let fill_positions = fill_vc > 0 ? decodeDeltaInt16ToFloat32(fill_delta, fill_vc) : new Float32Array(0)
  off += (fill_delta_cnt*2 + 3) & ~3

  let fill_indices = fill_idx_cnt > 0
    ? new Uint32Array(ab, off, fill_idx_cnt).slice()
    : new Uint32Array(0)
  off += fill_idx_cnt*4

  let stroke_delta = new Int16Array(ab, off, stroke_delta_cnt)
  let stroke_positions = stroke_vc > 0 ? decodeDeltaInt16ToFloat32(stroke_delta, stroke_vc) : new Float32Array(0)
  off += (stroke_delta_cnt*2 + 3) & ~3

  let stroke_indices = stroke_idx_cnt > 0
    ? new Uint32Array(ab, off, stroke_idx_cnt).slice()
    : new Uint32Array(0)

  let fill_phase_ids = new Uint8Array(fill_vc)
  if (fill_land_vc < fill_vc)
    fill_phase_ids.fill(DVHV_PHASE_GLACIER, fill_land_vc)

  let stroke_phase_ids = new Uint8Array(stroke_vc)
  if (stroke_land_vc < stroke_vc)
    stroke_phase_ids.fill(DVHV_PHASE_GLACIER, stroke_land_vc)

  //Return statement
  return {
    fill_index_count: fill_idx_cnt,
    fill_indices,
    fill_land_vert_count: fill_land_vc,
    fill_phase_ids,
    fill_positions,
    fill_vert_count: fill_vc,
    lod_idx,
    snap_year,
    stroke_index_count: stroke_idx_cnt,
    stroke_indices,
    stroke_land_vert_count: stroke_land_vc,
    stroke_phase_ids,
    stroke_positions,
    stroke_vert_count: stroke_vc,
  }
}


/**
 * Parses a deduplicated multi-frame `DVHT1` timeline packet into a shared vertex pool and per-frame
 * pre-shifted `Uint32Array` fill and coastline index buffers for zero-upload GPU playback.
 *
 * @param {ArrayBuffer} arg0_buffer
 *
 * @returns {HollingerVectorTimelinePool}
 */
export function parseDvhtTimelinePacket (arg0_buffer: ArrayBuffer): HollingerVectorTimelinePool {
  //Convert from parameters
  let ab = arg0_buffer
  let dv = new DataView(ab)

  //Guard clauses
  if (ab.byteLength < DVHT_HEADER_BYTES)
    throw new Error(`Invalid DVHT packet: byteLength=${ab.byteLength} < ${DVHT_HEADER_BYTES}`)
  let magic = dv.getUint32(0, true)
  if (magic !== DVHT_MAGIC)
    throw new Error(`Invalid DVHT magic: 0x${magic.toString(16)}`)
  let version = dv.getUint32(4, true)
  if (version !== DVHV_VERSION)
    throw new Error(`Unsupported DVHT version: ${version}`)

  //Declare local instance variables
  let lod_idx = dv.getUint32(8, true)
  let num_frames = dv.getUint32(12, true)
  let num_unique_tiles = dv.getUint32(16, true)
  let off = DVHT_HEADER_BYTES
  let total_fill_delta_i16 = dv.getUint32(24, true)
  let total_fill_tri_indices = dv.getUint32(28, true)
  let total_fill_verts = dv.getUint32(20, true)
  let total_frame_tile_refs = dv.getUint32(44, true)
  let total_stroke_delta_i16 = dv.getUint32(36, true)
  let total_stroke_line_indices = dv.getUint32(40, true)
  let total_stroke_verts = dv.getUint32(32, true)

  //Function body
  //1. Unique tile metadata table
  let tile_phase = new Uint8Array(ab, off, num_unique_tiles)
  off += (num_unique_tiles + 3) & ~3
  let tile_fill_vert_starts = new Uint32Array(ab, off, num_unique_tiles + 1)
  off += (num_unique_tiles + 1)*4
  let tile_fill_tri_starts = new Uint32Array(ab, off, num_unique_tiles + 1)
  off += (num_unique_tiles + 1)*4
  let tile_stroke_vert_starts = new Uint32Array(ab, off, num_unique_tiles + 1)
  off += (num_unique_tiles + 1)*4
  let tile_stroke_line_starts = new Uint32Array(ab, off, num_unique_tiles + 1)
  off += (num_unique_tiles + 1)*4

  //2. Shared deduplicated geometry pool
  let fill_delta = new Int16Array(ab, off, total_fill_delta_i16)
  let fill_positions = total_fill_verts > 0
    ? decodeDeltaInt16ToFloat32(fill_delta, total_fill_verts)
    : new Float32Array(0)
  off += (total_fill_delta_i16*2 + 3) & ~3

  let pool_fill_tri_local = new Uint32Array(ab, off, total_fill_tri_indices)
  off += total_fill_tri_indices*4

  let stroke_delta = new Int16Array(ab, off, total_stroke_delta_i16)
  let stroke_positions = total_stroke_verts > 0
    ? decodeDeltaInt16ToFloat32(stroke_delta, total_stroke_verts)
    : new Float32Array(0)
  off += (total_stroke_delta_i16*2 + 3) & ~3

  let pool_stroke_line_local = new Uint32Array(ab, off, total_stroke_line_indices)
  off += total_stroke_line_indices*4

  //3. Per-frame manifest
  let frame_years = new Int32Array(ab, off, num_frames).slice()
  off += num_frames*4
  let frame_ref_starts = new Uint32Array(ab, off, num_frames + 1)
  off += (num_frames + 1)*4
  let frame_tile_refs = new Uint32Array(ab, off, total_frame_tile_refs)

  //4. Populate per-vertex phase flags and pre-shift unique tile index pools ONCE
  let fill_phase_ids = new Uint8Array(total_fill_verts)
  let shifted_fill_tris = new Uint32Array(total_fill_tri_indices)
  let shifted_stroke_lines = new Uint32Array(total_stroke_line_indices)
  let stroke_phase_ids = new Uint8Array(total_stroke_verts)

  for (let i = 0; i < num_unique_tiles; i++) {
    let ph = tile_phase[i]
    let fv0 = tile_fill_vert_starts[i]
    let fv1 = tile_fill_vert_starts[i + 1]
    if (ph !== 0 && fv1 > fv0)
      fill_phase_ids.fill(ph, fv0, fv1)
    let ft0 = tile_fill_tri_starts[i]
    let ft1 = tile_fill_tri_starts[i + 1]
    for (let x = ft0; x < ft1; x++)
      shifted_fill_tris[x] = pool_fill_tri_local[x] + fv0

    let sv0 = tile_stroke_vert_starts[i]
    let sv1 = tile_stroke_vert_starts[i + 1]
    if (ph !== 0 && sv1 > sv0)
      stroke_phase_ids.fill(ph, sv0, sv1)
    let sl0 = tile_stroke_line_starts[i]
    let sl1 = tile_stroke_line_starts[i + 1]
    for (let x = sl0; x < sl1; x++)
      shifted_stroke_lines[x] = pool_stroke_line_local[x] + sv0
  }

  //5. Pack static + dynamic unique tiles into ONE unified GPU index buffer with per-frame multi-draw spans
  let fill_spans = buildUnifiedTimelineSpans({
    frame_ref_starts,
    frame_tile_refs,
    num_frames,
    num_unique_tiles,
    shifted_indices: shifted_fill_tris,
    tile_idx_starts: tile_fill_tri_starts,
    vert_count: total_fill_verts,
  })
  let stroke_spans = buildUnifiedTimelineSpans({
    frame_ref_starts,
    frame_tile_refs,
    num_frames,
    num_unique_tiles,
    shifted_indices: shifted_stroke_lines,
    tile_idx_starts: tile_stroke_line_starts,
    vert_count: total_stroke_verts,
  })

  //Return statement
  return {
    fill_indices: fill_spans.pool_indices,
    fill_phase_ids,
    fill_positions,
    fill_vert_count: total_fill_verts,
    frame_fill_counts: fill_spans.frame_counts,
    frame_fill_offsets: fill_spans.frame_offsets,
    frame_stroke_counts: stroke_spans.frame_counts,
    frame_stroke_offsets: stroke_spans.frame_offsets,
    frame_years,
    lod_idx,
    num_frames,
    stroke_indices: stroke_spans.pool_indices,
    stroke_phase_ids,
    stroke_positions,
    stroke_vert_count: total_stroke_verts,
  }
}


/**
 * Reads header metadata and zero-copy typed views from a single encoded tile blob.
 *
 * @param {Uint8Array} arg0_blob
 *
 * @returns {HollingerDecodedTileBlob}
 */
export function viewHollingerTileBlob (arg0_blob: Uint8Array): HollingerDecodedTileBlob {
  //Convert from parameters
  let blob = arg0_blob
  let dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)

  //Declare local instance variables
  let fill_delta_cnt = dv.getUint32(8, true)
  let fill_idx_cnt = dv.getUint32(4, true)
  let fill_vc = dv.getUint32(0, true)
  let off = DVHV_TILE_HEADER_BYTES
  let stroke_delta_cnt = dv.getUint32(20, true)
  let stroke_idx_cnt = dv.getUint32(16, true)
  let stroke_vc = dv.getUint32(12, true)

  //Function body
  let fill_delta_i16 = new Int16Array(blob.buffer, blob.byteOffset + off, fill_delta_cnt)
  off += (fill_delta_cnt*2 + 3) & ~3
  let fill_tri_indices = new Uint32Array(blob.buffer, blob.byteOffset + off, fill_idx_cnt)
  off += fill_idx_cnt*4
  let stroke_delta_i16 = new Int16Array(blob.buffer, blob.byteOffset + off, stroke_delta_cnt)
  off += (stroke_delta_cnt*2 + 3) & ~3
  let stroke_line_indices = new Uint32Array(blob.buffer, blob.byteOffset + off, stroke_idx_cnt)

  //Return statement
  return {
    fill_delta_i16,
    fill_tri_indices,
    fill_vert_count: fill_vc,
    stroke_delta_i16,
    stroke_line_indices,
    stroke_vert_count: stroke_vc,
  }
}
