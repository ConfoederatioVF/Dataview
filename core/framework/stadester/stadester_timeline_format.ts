import type { StadesterColumnarSlice } from './stadester_wire_decoder.ts'

export let STADTL_MAGIC = 'STADTL01'
export let STADTL_VERSION = 2
export let STADTL_HEADER_BYTES = 64

let log_pop_decode_lut: Float32Array | null = null

/**
 * Returns a lazy 65536-entry `Float32Array` lookup table mapping `STADTL v2` quantised log2-population
 * codes (`0,034%` relative precision across `1` to `4 B` people) back to population in thousands.
 *
 * @returns {Float32Array}
 */
function getLogPopDecodeLut (): Float32Array {
  if (!log_pop_decode_lut) {
    let lut = new Float32Array(65536)
    lut[0] = 0
    for (let q = 1; q < 65536; q++)
      lut[q] = Math.pow(2, q/2048)/1000
    log_pop_decode_lut = lut
  }

  //Return statement
  return log_pop_decode_lut
}

export interface ParsedStadesterTimeline {
  cap_color_dict: string[]
  cap_color_id: Uint16Array
  cap_local_idx: Uint16Array
  cap_name_dict: string[]
  cap_name_id: Uint16Array
  cap_state_id: Int32Array
  country_dict: string[]
  end_year: number
  entry_growth: Float32Array
  entry_pool_idx: Uint16Array | Uint32Array
  entry_pop: Float32Array
  frame_cap_starts: Uint32Array
  frame_entry_starts: Uint32Array
  frame_name_ovr_starts: Uint32Array
  frame_years: Int32Array
  name_ovr_local_idx: Uint16Array
  name_ovr_str_bytes: Uint8Array
  name_ovr_str_offsets: Uint32Array
  num_frames: number
  num_pool_cities: number
  pool_coords: Float32Array
  pool_country_ids: Uint16Array
  pool_key_bytes: Uint8Array
  pool_key_offsets: Uint32Array
  pool_name_bytes: Uint8Array
  pool_name_offsets: Uint32Array
  pool_region_ids: Uint16Array
  region_dict: string[]
  start_year: number
  step: number
}

let shared_text_decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null


/**
 * Decodes a UTF-8 byte slice safely in browser, Web Worker, and Node.js runtimes.
 *
 * @param {Uint8Array} arg0_bytes
 *
 * @returns {string}
 */
function decodeUtf8Bytes (arg0_bytes: Uint8Array): string {
  if (arg0_bytes.byteLength === 0)
    return ''
  if (shared_text_decoder)
    return shared_text_decoder.decode(arg0_bytes)
  return Buffer.from(arg0_bytes.buffer, arg0_bytes.byteOffset, arg0_bytes.byteLength).toString('utf8')
}


/**
 * Reads a length-prefixed NUL-delimited UTF-8 string dictionary from an `ArrayBuffer`.
 *
 * @param {ArrayBuffer} arg0_ab
 * @param {DataView} arg1_dv
 * @param {number} arg2_off
 *
 * @returns {{ dict: string[]; next_off: number }}
 */
function readStringDict (
  arg0_ab: ArrayBuffer,
  arg1_dv: DataView,
  arg2_off: number
): { dict: string[]; next_off: number } {
  let byte_len = arg1_dv.getUint32(arg2_off, true)
  let off = arg2_off + 4
  if (byte_len === 0)
    return { dict: [], next_off: off }
  let raw = decodeUtf8Bytes(new Uint8Array(arg0_ab, off, byte_len))
  let next_off = off + ((byte_len + 3) & ~3)
  return { dict: raw.split('\0'), next_off }
}


/**
 * Parses a deduplicated `STADTL01` multi-year Stadestér binary timeline pack into TypedArray views.
 *
 * @param {ArrayBuffer} arg0_ab
 *
 * @returns {ParsedStadesterTimeline}
 */
export function parseStadesterTimelinePacket (arg0_ab: ArrayBuffer): ParsedStadesterTimeline {
  //Convert from parameters
  let ab = arg0_ab
  let dv = new DataView(ab)

  //Guard clauses
  if (ab.byteLength < STADTL_HEADER_BYTES)
    throw new Error(`Invalid STADTL01 packet: byteLength=${ab.byteLength}`)
  let magic = String.fromCharCode(
    dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3),
    dv.getUint8(4), dv.getUint8(5), dv.getUint8(6), dv.getUint8(7)
  )
  if (magic !== STADTL_MAGIC)
    throw new Error(`Invalid STADTL magic: ${magic}`)
  let version = dv.getUint32(8, true)
  if (version !== 1 && version !== STADTL_VERSION)
    throw new Error(`Unsupported STADTL version: ${version}`)

  //Declare local instance variables
  let end_year = dv.getInt32(16, true)
  let key_bytes_len = dv.getUint32(40, true)
  let name_bytes_len = dv.getUint32(44, true)
  let num_frames = dv.getUint32(24, true)
  let num_pool_cities = dv.getUint32(28, true)
  let off = STADTL_HEADER_BYTES
  let ovr_bytes_len = dv.getUint32(60, true)
  let start_year = dv.getInt32(12, true)
  let step = dv.getInt32(20, true)
  let total_cap_entries = dv.getUint32(52, true)
  let total_frame_entries = dv.getUint32(48, true)
  let total_name_overrides = dv.getUint32(56, true)

  //Function body
  //Section 1: Shared city pool
  let pool_coords = new Float32Array(ab, off, num_pool_cities*2); off += num_pool_cities*8
  let pool_country_ids = new Uint16Array(ab, off, num_pool_cities); off += (num_pool_cities*2 + 3) & ~3
  let pool_region_ids = new Uint16Array(ab, off, num_pool_cities); off += (num_pool_cities*2 + 3) & ~3
  let pool_key_offsets = new Uint32Array(ab, off, num_pool_cities + 1); off += (num_pool_cities + 1)*4
  let pool_key_bytes = new Uint8Array(ab, off, key_bytes_len); off += (key_bytes_len + 3) & ~3
  let pool_name_offsets = new Uint32Array(ab, off, num_pool_cities + 1); off += (num_pool_cities + 1)*4
  let pool_name_bytes = new Uint8Array(ab, off, name_bytes_len); off += (name_bytes_len + 3) & ~3

  let c_dict_res = readStringDict(ab, dv, off)
  let country_dict = c_dict_res.dict
  off = c_dict_res.next_off

  let r_dict_res = readStringDict(ab, dv, off)
  let region_dict = r_dict_res.dict
  off = r_dict_res.next_off

  //Section 2: Per-frame compact entries
  let frame_years = new Int32Array(ab, off, num_frames); off += num_frames*4
  let frame_entry_starts = new Uint32Array(ab, off, num_frames + 1); off += (num_frames + 1)*4

  let entry_pool_idx: Uint16Array | Uint32Array
  if (num_pool_cities <= 65535) {
    entry_pool_idx = new Uint16Array(ab, off, total_frame_entries)
    off += (total_frame_entries*2 + 3) & ~3
  } else {
    entry_pool_idx = new Uint32Array(ab, off, total_frame_entries)
    off += total_frame_entries*4
  }
  let entry_pop: Float32Array
  let entry_growth: Float32Array
  if (version === 2) {
    let pop_deltas = new Uint16Array(ab, off, total_frame_entries)
    off += (total_frame_entries*2 + 3) & ~3
    let growth_i16 = new Int16Array(ab, off, total_frame_entries)
    off += (total_frame_entries*2 + 3) & ~3

    let lut = getLogPopDecodeLut()
    entry_pop = new Float32Array(total_frame_entries)
    entry_growth = new Float32Array(total_frame_entries)
    for (let fi = 0; fi < num_frames; fi++) {
      let e0 = frame_entry_starts[fi]
      let e1 = frame_entry_starts[fi + 1]
      let prev_q = 0
      for (let i = e0; i < e1; i++) {
        let q = (i === e0) ? pop_deltas[i] : ((prev_q - pop_deltas[i]) & 0xFFFF)
        prev_q = q
        entry_pop[i] = lut[q]
        entry_growth[i] = growth_i16[i]*0.05
      }
    }
  } else {
    entry_pop = new Float32Array(ab, off, total_frame_entries); off += total_frame_entries*4
    entry_growth = new Float32Array(ab, off, total_frame_entries); off += total_frame_entries*4
  }

  //Section 3: Sparse capitals
  let cap_col_res = readStringDict(ab, dv, off)
  let cap_color_dict = cap_col_res.dict
  off = cap_col_res.next_off

  let cap_nm_res = readStringDict(ab, dv, off)
  let cap_name_dict = cap_nm_res.dict
  off = cap_nm_res.next_off

  let frame_cap_starts = new Uint32Array(ab, off, num_frames + 1); off += (num_frames + 1)*4
  let cap_local_idx = new Uint16Array(ab, off, total_cap_entries); off += (total_cap_entries*2 + 3) & ~3
  let cap_state_id = new Int32Array(ab, off, total_cap_entries); off += total_cap_entries*4
  let cap_color_id = new Uint16Array(ab, off, total_cap_entries); off += (total_cap_entries*2 + 3) & ~3
  let cap_name_id = new Uint16Array(ab, off, total_cap_entries); off += (total_cap_entries*2 + 3) & ~3

  //Section 4: Sparse historical name overrides
  let frame_name_ovr_starts = new Uint32Array(ab, off, num_frames + 1); off += (num_frames + 1)*4
  let name_ovr_local_idx = new Uint16Array(ab, off, total_name_overrides); off += (total_name_overrides*2 + 3) & ~3
  let name_ovr_str_offsets = new Uint32Array(ab, off, total_name_overrides + 1); off += (total_name_overrides + 1)*4
  let name_ovr_str_bytes = new Uint8Array(ab, off, ovr_bytes_len)

  //Return statement
  return {
    cap_color_dict,
    cap_color_id,
    cap_local_idx,
    cap_name_dict,
    cap_name_id,
    cap_state_id,
    country_dict,
    end_year,
    entry_growth,
    entry_pool_idx,
    entry_pop,
    frame_cap_starts,
    frame_entry_starts,
    frame_name_ovr_starts,
    frame_years,
    name_ovr_local_idx,
    name_ovr_str_bytes,
    name_ovr_str_offsets,
    num_frames,
    num_pool_cities,
    pool_coords,
    pool_country_ids,
    pool_key_bytes,
    pool_key_offsets,
    pool_name_bytes,
    pool_name_offsets,
    pool_region_ids,
    region_dict,
    start_year,
    step,
  }
}


/**
 * Materialises one year's `StadesterColumnarSlice` from a decoded `ParsedStadesterTimeline` in `< 0,1 ms`.
 *
 * @param {ParsedStadesterTimeline} arg0_tl
 * @param {number} arg1_frame_idx
 *
 * @returns {StadesterColumnarSlice}
 */
export function materializeStadesterTimelineFrame (
  arg0_tl: ParsedStadesterTimeline,
  arg1_frame_idx: number
): StadesterColumnarSlice {
  //Convert from parameters
  let fi = arg1_frame_idx
  let tl = arg0_tl

  //Declare local instance variables
  let e0 = tl.frame_entry_starts[fi]
  let e1 = tl.frame_entry_starts[fi + 1]
  let n = e1 - e0
  let c0 = tl.frame_cap_starts[fi]
  let c1 = tl.frame_cap_starts[fi + 1]
  let o0 = tl.frame_name_ovr_starts[fi]
  let o1 = tl.frame_name_ovr_starts[fi + 1]

  let capitals = new Uint8Array(n)
  let coords = new Float32Array(n*2)
  let country_ids = new Uint16Array(n)
  let growth = tl.entry_growth.subarray(e0, e1)
  let pops = tl.entry_pop.subarray(e0, e1)
  let region_ids = new Uint16Array(n)
  let state_ids = new Int32Array(n)
  let key_offsets = new Uint32Array(n + 1)
  let name_offsets = new Uint32Array(n + 1)

  let cap_color_by_idx = new Map<number, string>()
  let cap_name_by_idx = new Map<number, string>()
  let cap_state_id_by_idx = new Map<number, number>()

  let pool_idx = tl.entry_pool_idx
  let p_coords = tl.pool_coords
  let p_cids = tl.pool_country_ids
  let p_rids = tl.pool_region_ids
  let p_koffs = tl.pool_key_offsets
  let p_kbytes = tl.pool_key_bytes
  let p_noffs = tl.pool_name_offsets
  let p_nbytes = tl.pool_name_bytes

  //Function body
  state_ids.fill(-1)

  //Map sparse historical name overrides for this frame (typically 0..40 entries)
  let ovr_map: Map<number, number> | null = null
  if (o1 > o0) {
    ovr_map = new Map()
    for (let oi = o0; oi < o1; oi++)
      ovr_map.set(tl.name_ovr_local_idx[oi], oi)
  }

  let total_k_bytes = 0
  let total_n_bytes = 0
  for (let i = 0; i < n; i++) {
    let pid = pool_idx[e0 + i]
    coords[i*2] = p_coords[pid*2]
    coords[i*2 + 1] = p_coords[pid*2 + 1]
    country_ids[i] = p_cids[pid]
    region_ids[i] = p_rids[pid]
    total_k_bytes += (p_koffs[pid + 1] - p_koffs[pid])
    let ovr_idx = ovr_map ? ovr_map.get(i) : undefined
    if (ovr_idx !== undefined)
      total_n_bytes += (tl.name_ovr_str_offsets[ovr_idx + 1] - tl.name_ovr_str_offsets[ovr_idx])
    else
      total_n_bytes += (p_noffs[pid + 1] - p_noffs[pid])
  }

  let key_buf = new Uint8Array(total_k_bytes)
  let name_buf = new Uint8Array(total_n_bytes)
  let k_cur = 0
  let n_cur = 0
  for (let i = 0; i < n; i++) {
    let pid = pool_idx[e0 + i]
    key_offsets[i] = k_cur
    let ks = p_koffs[pid]
    let ke = p_koffs[pid + 1]
    if (ke > ks) {
      key_buf.set(p_kbytes.subarray(ks, ke), k_cur)
      k_cur += (ke - ks)
    }

    name_offsets[i] = n_cur
    let ovr_idx = ovr_map ? ovr_map.get(i) : undefined
    if (ovr_idx !== undefined) {
      let os = tl.name_ovr_str_offsets[ovr_idx]
      let oe = tl.name_ovr_str_offsets[ovr_idx + 1]
      if (oe > os) {
        name_buf.set(tl.name_ovr_str_bytes.subarray(os, oe), n_cur)
        n_cur += (oe - os)
      }
    } else {
      let ns = p_noffs[pid]
      let ne = p_noffs[pid + 1]
      if (ne > ns) {
        name_buf.set(p_nbytes.subarray(ns, ne), n_cur)
        n_cur += (ne - ns)
      }
    }
  }
  key_offsets[n] = k_cur
  name_offsets[n] = n_cur

  //Apply sparse capitals
  for (let ci = c0; ci < c1; ci++) {
    let loc_i = tl.cap_local_idx[ci]
    if (loc_i >= n)
      continue
    capitals[loc_i] = 1
    let sid = tl.cap_state_id[ci]
    state_ids[loc_i] = sid
    if (sid >= 0)
      cap_state_id_by_idx.set(loc_i, sid)
    let col_id = tl.cap_color_id[ci]
    if (col_id !== 65535 && col_id < tl.cap_color_dict.length)
      cap_color_by_idx.set(loc_i, tl.cap_color_dict[col_id])
    let nm_id = tl.cap_name_id[ci]
    if (nm_id !== 65535 && nm_id < tl.cap_name_dict.length)
      cap_name_by_idx.set(loc_i, tl.cap_name_dict[nm_id])
  }

  //Return statement
  return {
    cap_color_by_idx,
    cap_name_by_idx,
    cap_state_id_by_idx,
    capitals,
    coords,
    count: n,
    country_dict: tl.country_dict,
    country_ids,
    growth,
    key_buf,
    key_offsets,
    name_buf,
    name_offsets,
    other_by_idx: new Map(),
    pops,
    region_dict: tl.region_dict,
    region_ids,
    state_ids,
  }
}
