import type { CityPoint } from '../geopng/types.ts'
export {
  buildBorderLookup,
  computeBordersContextSignature,
  extractCompactBorderFeatures,
  extractCompactBorderFeaturesFromBinary,
  type BorderCapitalEntry,
  type BorderLookup,
  type CompactBorderFeature,
} from './stadester_border_context.ts'

export interface StadesterColumnarSlice {
  cap_color_by_idx: Map<number, string>
  cap_name_by_idx: Map<number, string>
  cap_state_id_by_idx?: Map<number, number>
  capitals: Uint8Array
  coords: Float32Array
  count: number
  country_dict: string[]
  country_ids: Uint16Array | Uint8Array
  growth: Float32Array
  key_buf: Uint8Array
  key_offsets: Uint32Array
  name_buf: Uint8Array
  name_offsets: Uint32Array
  other_by_idx: Map<number, string[]>
  pops: Float32Array
  region_dict: string[]
  region_ids: Uint16Array | Uint8Array
  state_ids: Int32Array
}

class LazyColumnarSlice implements StadesterColumnarSlice {
  _other_cache: Map<number, string[]> | null
  _other_raw_bytes: Uint8Array | null
  _other_raw_idxs: Uint32Array | null
  _other_raw_offsets: Uint32Array | null
  _other_single_cache: Map<number, string[] | undefined> | null
  cap_color_by_idx: Map<number, string>
  cap_name_by_idx: Map<number, string>
  cap_state_id_by_idx?: Map<number, number>
  capitals: Uint8Array
  coords: Float32Array
  count: number
  country_dict: string[]
  country_ids: Uint16Array | Uint8Array
  growth: Float32Array
  key_buf: Uint8Array
  key_offsets: Uint32Array
  name_buf: Uint8Array
  name_offsets: Uint32Array
  pops: Float32Array
  region_dict: string[]
  region_ids: Uint16Array | Uint8Array
  state_ids: Int32Array

  constructor (
    arg0_fields: Omit<StadesterColumnarSlice, 'other_by_idx'>,
    arg1_other_idxs: Uint32Array | null,
    arg2_other_bytes: Uint8Array | null
  ) {
    this._other_cache = null
    this._other_raw_bytes = arg2_other_bytes
    this._other_raw_idxs = arg1_other_idxs
    this._other_raw_offsets = null
    this._other_single_cache = null
    this.cap_color_by_idx = arg0_fields.cap_color_by_idx
    this.cap_name_by_idx = arg0_fields.cap_name_by_idx
    this.cap_state_id_by_idx = arg0_fields.cap_state_id_by_idx
    this.capitals = arg0_fields.capitals
    this.coords = arg0_fields.coords
    this.count = arg0_fields.count
    this.country_dict = arg0_fields.country_dict
    this.country_ids = arg0_fields.country_ids
    this.growth = arg0_fields.growth
    this.key_buf = arg0_fields.key_buf
    this.key_offsets = arg0_fields.key_offsets
    this.name_buf = arg0_fields.name_buf
    this.name_offsets = arg0_fields.name_offsets
    this.pops = arg0_fields.pops
    this.region_dict = arg0_fields.region_dict
    this.region_ids = arg0_fields.region_ids
    this.state_ids = arg0_fields.state_ids
  }

  get other_by_idx (): Map<number, string[]> {
    if (this._other_cache)
      return this._other_cache
    let m = new Map<number, string[]>()
    if (this._other_raw_idxs && this._other_raw_bytes && this._other_raw_bytes.byteLength > 0) {
      let parts = decodeUtf8Tail(this._other_raw_bytes).split('\0')
      let o_idxs = this._other_raw_idxs
      for (let i = 0; i < o_idxs.length && i < parts.length; i++) {
        if (parts[i])
          m.set(o_idxs[i], parts[i].split('\x1f'))
      }
    }
    this._other_cache = m
    return m
  }
}


/**
 * Looks up `other_names` for city index `arg1_idx` without decoding the UTF-8 alias tail
 * unless `arg1_idx` is present in the sorted sparse alias index table.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {number} arg1_idx
 *
 * @returns {string[] | undefined}
 */
export function getColumnarOtherNames (
  arg0_slice: StadesterColumnarSlice,
  arg1_idx: number
): string[] | undefined {
  //Convert from parameters
  let idx = arg1_idx
  let lazy = arg0_slice as LazyColumnarSlice

  //Guard clauses
  if (lazy._other_cache)
    return lazy._other_cache.get(idx)

  //Function body
  let raw_idxs = lazy._other_raw_idxs
  if (raw_idxs !== undefined) {
    if (!raw_idxs || raw_idxs.length === 0)
      return undefined
    if (lazy._other_single_cache && lazy._other_single_cache.has(idx))
      return lazy._other_single_cache.get(idx)

    let lo = 0
    let hi = raw_idxs.length - 1
    let found_pos = -1
    for (let z = 0; z < 32 && lo <= hi; z++) {
      let mid = (lo + hi) >>> 1
      let mv = raw_idxs[mid]
      if (mv === idx) {
        found_pos = mid
        break
      }
      if (mv < idx)
        lo = mid + 1
      else
        hi = mid - 1
    }
    if (found_pos < 0)
      return undefined

    let raw_bytes = lazy._other_raw_bytes
    if (!raw_bytes || raw_bytes.byteLength === 0)
      return undefined

    let offs = lazy._other_raw_offsets
    if (!offs) {
      let o_len = raw_idxs.length
      let b_len = raw_bytes.byteLength
      offs = new Uint32Array(o_len + 1)
      offs[0] = 0
      let rec = 0
      for (let b = 0; b < b_len && rec < o_len; b++) {
        if (raw_bytes[b] === 0) {
          rec++
          offs[rec] = b + 1
        }
      }
      for (let r = rec + 1; r <= o_len; r++)
        offs[r] = b_len
      lazy._other_raw_offsets = offs
    }

    let s = offs[found_pos]
    let e = offs[found_pos + 1]
    if (e > s && raw_bytes[e - 1] === 0)
      e--
    let res = e > s ? decodeUtf8ByteRange(raw_bytes, s, e).split('\x1f') : undefined
    if (!lazy._other_single_cache)
      lazy._other_single_cache = new Map()
    lazy._other_single_cache.set(idx, res)
    return res
  }

  //Return statement
  return arg0_slice.other_by_idx.get(idx)
}


/**
 * Returns whether a columnar slice has an alias record for `arg1_idx` without triggering lazy UTF-8 decode.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {number} arg1_idx
 *
 * @returns {boolean}
 */
export function hasColumnarOtherNames (arg0_slice: StadesterColumnarSlice, arg1_idx: number): boolean {
  let idx = arg1_idx
  let lazy = arg0_slice as LazyColumnarSlice
  if (lazy._other_cache)
    return lazy._other_cache.has(idx)
  let raw_idxs = lazy._other_raw_idxs
  if (raw_idxs !== undefined) {
    if (!raw_idxs || raw_idxs.length === 0)
      return false
    let lo = 0
    let hi = raw_idxs.length - 1
    for (let z = 0; z < 32 && lo <= hi; z++) {
      let mid = (lo + hi) >>> 1
      let mv = raw_idxs[mid]
      if (mv === idx)
        return true
      if (mv < idx)
        lo = mid + 1
      else
        hi = mid - 1
    }
    return false
  }
  return arg0_slice.other_by_idx.has(idx)
}

let NON_ASCII_RE = /[^\u0020-\u007E]/
let utf8_decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null
let utf8_encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null


/**
 * Fast ASCII-first UTF-8 decoder over a flat `Uint8Array` + `Uint32Array` offset table.
 *
 * @param {Uint8Array} arg0_buf
 * @param {Uint32Array} arg1_offsets
 * @param {number} arg2_index
 *
 * @returns {string}
 */
export function decodeColumnarUtf8String (
  arg0_buf: Uint8Array,
  arg1_offsets: Uint32Array,
  arg2_index: number
): string {
  //Convert from parameters
  let buf = arg0_buf
  let index = arg2_index
  let offsets = arg1_offsets

  //Return statement
  return decodeUtf8ByteRange(buf, offsets[index], offsets[index + 1])
}


/**
 * Decodes a UTF-8 byte slice `[arg1_start, arg2_end)` into a JS string using an inline pure-JS decoder
 * for short 1–3 byte UTF-8 strings (avoiding TextDecoder C++ bridge overhead).
 *
 * @param {Uint8Array} arg0_buf
 * @param {number} arg1_start
 * @param {number} arg2_end
 *
 * @returns {string}
 */
function decodeUtf8ByteRange (
  arg0_buf: Uint8Array,
  arg1_start: number,
  arg2_end: number
): string {
  //Convert from parameters
  let buf = arg0_buf
  let end = arg2_end
  let start = arg1_start

  //Guard clauses
  if (end <= start)
    return ''

  //Function body
  let len = end - start
  if (len <= 96) {
    let out = ''
    let ok = true
    for (let i = start; i < end;) {
      let b0 = buf[i]
      if (b0 < 0x80) {
        out += String.fromCharCode(b0)
        i++
      } else if ((b0 & 0xE0) === 0xC0 && i + 1 < end) {
        let b1 = buf[i + 1]
        if ((b1 & 0xC0) !== 0x80) {
          ok = false
          break
        }
        out += String.fromCharCode(((b0 & 0x1F) << 6) | (b1 & 0x3F))
        i += 2
      } else if ((b0 & 0xF0) === 0xE0 && i + 2 < end) {
        let b1 = buf[i + 1]
        let b2 = buf[i + 2]
        if ((b1 & 0xC0) !== 0x80 || (b2 & 0xC0) !== 0x80) {
          ok = false
          break
        }
        out += String.fromCharCode(((b0 & 0x0F) << 12) | ((b1 & 0x3F) << 6) | (b2 & 0x3F))
        i += 3
      } else {
        ok = false
        break
      }
    }
    if (ok)
      return out
  }

  let sub = buf.subarray(start, end)
  if (utf8_decoder)
    return utf8_decoder.decode(sub)

  //Return statement
  return Buffer.from(sub.buffer, sub.byteOffset, sub.byteLength).toString('utf8')
}


/**
 * Decodes raw UTF-8 byte buffer to string across browser and Node.js runtimes.
 *
 * @param {Uint8Array} arg0_bytes
 *
 * @returns {string}
 */
function decodeUtf8Tail (arg0_bytes: Uint8Array): string {
  //Convert from parameters
  let bytes = arg0_bytes

  //Guard clauses
  if (bytes.byteLength === 0)
    return ''

  //Fast Node Buffer UTF-8 path (avoids TextDecoder slice overhead)
  if (typeof Buffer !== 'undefined')
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')

  //Return statement
  return utf8_decoder
    ? utf8_decoder.decode(bytes)
    : ''
}


/**
 * Packs a JS `string[]` array into a contiguous UTF-8 `Uint8Array` and `Uint32Array` offset table.
 * Used as an adapter when legacy `STADWIRE` / `STADWIR2` or JS object arrays enter the columnar pipeline.
 *
 * @param {string[]} arg0_strings
 *
 * @returns {{ buf: Uint8Array; offsets: Uint32Array }}
 */
export function packColumnarStrings (arg0_strings: string[]): { buf: Uint8Array; offsets: Uint32Array } {
  //Convert from parameters
  let strings = arg0_strings

  //Declare local instance variables
  let len = strings.length
  let offsets = new Uint32Array(len + 1)

  //Guard clauses
  if (len === 0)
    return { buf: new Uint8Array(0), offsets }

  //Function body
  if (utf8_encoder) {
    let encoded_parts: Uint8Array[] = new Array(len)
    let total = 0
    for (let i = 0; i < len; i++) {
      offsets[i] = total
      let s = strings[i] || ''
      let e = utf8_encoder.encode(s)
      encoded_parts[i] = e
      total += e.byteLength
    }
    offsets[len] = total
    let buf = new Uint8Array(total)
    for (let i = 0; i < len; i++)
      buf.set(encoded_parts[i], offsets[i])
    return { buf, offsets }
  }

  let total = 0
  for (let i = 0; i < len; i++) {
    offsets[i] = total
    if (strings[i])
      total += Buffer.byteLength(strings[i], 'utf8')
  }
  offsets[len] = total
  let node_buf = Buffer.allocUnsafe(total)
  for (let i = 0; i < len; i++) {
    if (strings[i])
      node_buf.write(strings[i], offsets[i], 'utf8')
  }

  //Return statement
  return { buf: new Uint8Array(node_buf.buffer, node_buf.byteOffset, node_buf.byteLength), offsets }
}


/**
 * Parses a `STADWIR3`, `STADWIR2`, or `STADWIRE` ArrayBuffer directly into zero-copy `StadesterColumnarSlice` views
 * (`O(1)` view construction for `STADWIR3`, fallback adapter for legacy v1/v2).
 *
 * @param {ArrayBuffer} arg0_buffer
 *
 * @returns {StadesterColumnarSlice | null}
 */
export function parseBinaryCitiesWireColumnar (arg0_buffer: ArrayBuffer): StadesterColumnarSlice | null {
  //Convert from parameters
  let buffer = arg0_buffer

  //Guard clauses
  if (!buffer || buffer.byteLength < 16)
    return null

  //Declare local instance variables
  let view = new DataView(buffer)
  let magic = String.fromCharCode(
    view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3),
    view.getUint8(4), view.getUint8(5), view.getUint8(6), view.getUint8(7)
  )

  //Function body
  if (magic === 'STADWIR3' && buffer.byteLength >= 32) {
    let count = view.getUint32(8, true)
    let flags_bits = view.getUint32(12, true)
    let key_bytes = view.getUint32(16, true)
    let name_bytes = view.getUint32(20, true)
    let dict_bytes = view.getUint32(24, true)
    let use_binary_tail = (flags_bits & 4) !== 0
    let use_sparse_cap_cols = (flags_bits & 8) !== 0
    let use_u8_country = (flags_bits & 16) !== 0
    let use_u8_region = (flags_bits & 32) !== 0
    let pad4 = function (arg0_v: number): number {
      return (arg0_v + 3) & ~3
    }

    let off = 32
    let coords = new Float32Array(buffer, off, count*2)
    off += count*8
    let pops = new Float32Array(buffer, off, count)
    off += count*4
    let growth = new Float32Array(buffer, off, count)
    off += count*4

    let state_ids: Int32Array = use_sparse_cap_cols ? new Int32Array(0) : new Int32Array(buffer, off, count)
    if (!use_sparse_cap_cols)
      off += count*4

    let key_offsets = new Uint32Array(buffer, off, count + 1)
    off += (count + 1)*4
    let name_offsets = new Uint32Array(buffer, off, count + 1)
    off += (count + 1)*4

    let country_ids: Uint16Array | Uint8Array
    if (use_u8_country) {
      country_ids = new Uint8Array(buffer, off, count)
      off += pad4(count)
    } else {
      country_ids = new Uint16Array(buffer, off, count)
      off += pad4(count*2)
    }

    let region_ids: Uint16Array | Uint8Array
    if (use_u8_region) {
      region_ids = new Uint8Array(buffer, off, count)
      off += pad4(count)
    } else {
      region_ids = new Uint16Array(buffer, off, count)
      off += pad4(count*2)
    }

    let capitals: Uint8Array
    if (!use_sparse_cap_cols) {
      capitals = new Uint8Array(buffer, off, count)
      off += pad4(count)
    } else {
      capitals = new Uint8Array(count)
    }

    let key_buf = new Uint8Array(buffer, off, key_bytes)
    off += pad4(key_bytes)
    let name_buf = new Uint8Array(buffer, off, name_bytes)
    off += pad4(name_bytes)

    let cap_color_by_idx = new Map<number, string>()
    let cap_name_by_idx = new Map<number, string>()
    let cap_state_id_by_idx: Map<number, number> | undefined = use_sparse_cap_cols ? new Map<number, number>() : undefined
    let lazy_other_bytes: Uint8Array | null = null
    let lazy_other_idxs: Uint32Array | null = null
    let country_dict: string[] = []
    let region_dict: string[] = []

    if (use_binary_tail && dict_bytes >= 24) {
      let tail_view = new DataView(buffer, off, dict_bytes)
      let cd_len = tail_view.getUint16(0, true)
      let rd_len = tail_view.getUint16(2, true)
      let cap_len = tail_view.getUint32(4, true)
      let other_len = tail_view.getUint32(8, true)
      let dict_str_bytes = tail_view.getUint32(12, true)
      let other_str_bytes = tail_view.getUint32(16, true)

      let tp = off + 24
      let cap_idxs = cap_len > 0 ? new Uint32Array(buffer, tp, cap_len) : null
      tp += cap_len*4
      let cap_sids = cap_len > 0 ? new Int32Array(buffer, tp, cap_len) : null
      tp += cap_len*4
      let other_idxs = other_len > 0 ? new Uint32Array(buffer, tp, other_len) : null
      tp += other_len*4

      let total_dict_strs = cd_len + rd_len + cap_len*2
      let dict_parts = (total_dict_strs > 0 && dict_str_bytes > 0)
        ? decodeUtf8Tail(new Uint8Array(buffer, tp, dict_str_bytes)).split('\0')
        : []
      tp += dict_str_bytes

      country_dict = dict_parts.slice(0, cd_len)
      region_dict = dict_parts.slice(cd_len, cd_len + rd_len)
      let col_base = cd_len + rd_len
      let nm_base = col_base + cap_len

      if (cap_idxs && cap_sids) {
        for (let i = 0; i < cap_len; i++) {
          let ci = cap_idxs[i]
          if (ci < count) {
            if (use_sparse_cap_cols) {
              capitals[ci] = 1
              let sid = cap_sids[i]
              if (sid !== -1)
                cap_state_id_by_idx!.set(ci, sid)
            }
            let cc = dict_parts[col_base + i]
            if (cc)
              cap_color_by_idx.set(ci, cc)
            let cn = dict_parts[nm_base + i]
            if (cn)
              cap_name_by_idx.set(ci, cn)
          }
        }
      }

      if (other_idxs && other_str_bytes > 0) {
        lazy_other_idxs = other_idxs
        lazy_other_bytes = new Uint8Array(buffer, tp, other_str_bytes)
      }

      return new LazyColumnarSlice(
        {
          cap_color_by_idx,
          cap_name_by_idx,
          cap_state_id_by_idx,
          capitals,
          coords,
          count,
          country_dict,
          country_ids,
          growth,
          key_buf,
          key_offsets,
          name_buf,
          name_offsets,
          pops,
          region_dict,
          region_ids,
          state_ids,
        },
        lazy_other_idxs,
        lazy_other_bytes
      )
    } else {
      let other_by_idx = new Map<number, string[]>()
      let dict_str = decodeUtf8Tail(new Uint8Array(buffer, off, dict_bytes))
      let t = dict_str ? JSON.parse(dict_str) : {}
      country_dict = Array.isArray(t.cd) ? t.cd : []
      region_dict = Array.isArray(t.rd) ? t.rd : []

      if (Array.isArray(t.ci)) {
        for (let i = 0; i < t.ci.length; i++) {
          let ci = t.ci[i]
          if (t.cc && t.cc[i])
            cap_color_by_idx.set(ci, t.cc[i])
          if (t.cn && t.cn[i])
            cap_name_by_idx.set(ci, t.cn[i])
        }
      }
      if (Array.isArray(t.oi) && Array.isArray(t.on)) {
        for (let i = 0; i < t.oi.length; i++)
          other_by_idx.set(t.oi[i], t.on[i])
      }

      return {
        cap_color_by_idx,
        cap_name_by_idx,
        cap_state_id_by_idx,
        capitals,
        coords,
        count,
        country_dict,
        country_ids,
        growth,
        key_buf,
        key_offsets,
        name_buf,
        name_offsets,
        other_by_idx,
        pops,
        region_dict,
        region_ids,
        state_ids,
      }
    }
  }

  if (magic !== 'STADWIR2' && magic !== 'STADWIRE')
    return null

  let count = view.getUint32(8, true)
  let tail_len = view.getUint32(12, true)
  let offset = 16
  let coords = new Float32Array(buffer, offset, count*2)
  offset += count*8
  let pops = new Float32Array(buffer, offset, count)
  offset += count*4
  let growth = new Float32Array(buffer, offset, count)
  offset += count*4

  if (magic === 'STADWIR2') {
    let state_ids = new Int32Array(buffer, offset, count)
    offset += count*4
    let country_ids = new Uint16Array(buffer, offset, count)
    offset += count*2
    let legacy_region_ids = new Uint8Array(buffer, offset, count)
    offset += count
    let region_ids = new Uint16Array(count)
    for (let r = 0; r < count; r++) {
      let rv = legacy_region_ids[r]
      region_ids[r] = rv === 255 ? 65535 : rv
    }
    let capitals = new Uint8Array(buffer, offset, count)
    offset += count

    let t = JSON.parse(decodeUtf8Tail(new Uint8Array(buffer, offset, tail_len)))
    let cap_color_by_idx = new Map<number, string>()
    let cap_name_by_idx = new Map<number, string>()
    let other_by_idx = new Map<number, string[]>()

    if (Array.isArray(t.ci)) {
      for (let i = 0; i < t.ci.length; i++) {
        let ci = t.ci[i]
        if (t.cc && t.cc[i])
          cap_color_by_idx.set(ci, t.cc[i])
        if (t.cn && t.cn[i])
          cap_name_by_idx.set(ci, t.cn[i])
      }
    }
    if (Array.isArray(t.oi) && Array.isArray(t.on)) {
      for (let i = 0; i < t.oi.length; i++)
        other_by_idx.set(t.oi[i], t.on[i])
    }

    let packed_keys = packColumnarStrings(t.k || [])
    let packed_names = packColumnarStrings(t.n || [])
    return {
      cap_color_by_idx,
      cap_name_by_idx,
      capitals,
      coords,
      count,
      country_dict: t.cd || [],
      country_ids,
      growth,
      key_buf: packed_keys.buf,
      key_offsets: packed_keys.offsets,
      name_buf: packed_names.buf,
      name_offsets: packed_names.offsets,
      other_by_idx,
      pops,
      region_dict: t.rd || [],
      region_ids,
      state_ids,
    }
  }

  let capitals = new Uint8Array(buffer, offset, count)
  offset += count
  let state_ids = new Int32Array(count)
  for (let i = 0; i < count; i++) {
    state_ids[i] = view.getInt32(offset + i*4, true)
  }
  offset += count*4
  let s_obj = JSON.parse(decodeUtf8Tail(new Uint8Array(buffer, offset, tail_len)))
  let country_dict: string[] = []
  let country_map = new Map<string, number>()
  let country_ids = new Uint16Array(count)
  let region_dict: string[] = []
  let region_map = new Map<string, number>()
  let region_ids = new Uint16Array(count)
  let cap_color_by_idx = new Map<number, string>()
  let cap_name_by_idx = new Map<number, string>()
  let other_by_idx = new Map<number, string[]>()

  for (let i = 0; i < count; i++) {
    let cs = s_obj.countries?.[i]
    if (cs) {
      let cid = country_map.get(cs)
      if (cid === undefined) {
        cid = country_dict.length
        country_dict.push(cs)
        country_map.set(cs, cid)
      }
      country_ids[i] = cid
    } else {
      country_ids[i] = 65535
    }
    let rs = s_obj.regions?.[i]
    if (rs) {
      let rid = region_map.get(rs)
      if (rid === undefined) {
        rid = region_dict.length
        region_dict.push(rs)
        region_map.set(rs, rid)
      }
      region_ids[i] = rid
    } else {
      region_ids[i] = 65535
    }
    if (s_obj.capital_colors?.[i])
      cap_color_by_idx.set(i, s_obj.capital_colors[i])
    if (s_obj.capital_names?.[i])
      cap_name_by_idx.set(i, s_obj.capital_names[i])
    if (s_obj.other_names?.[i])
      other_by_idx.set(i, s_obj.other_names[i])
  }

  let packed_keys = packColumnarStrings(s_obj.keys || [])
  let packed_names = packColumnarStrings(s_obj.names || [])

  //Return statement
  return {
    cap_color_by_idx,
    cap_name_by_idx,
    capitals,
    coords,
    count,
    country_dict,
    country_ids,
    growth,
    key_buf: packed_keys.buf,
    key_offsets: packed_keys.offsets,
    name_buf: packed_names.buf,
    name_offsets: packed_names.offsets,
    other_by_idx,
    pops,
    region_dict,
    region_ids,
    state_ids,
  }
}


/**
 * Combines viewport-queried cities with the global base list up to `max_cities`, deduplicating by key.
 *
 * @param {CityPoint[]} arg0_viewport_cities
 * @param {CityPoint[]} arg1_base_cities
 * @param {number} arg2_max_cities
 *
 * @returns {CityPoint[]}
 */
export function buildCappedViewportCities<T extends { key: string }> (
  arg0_viewport_cities: T[],
  arg1_base_cities: T[],
  arg2_max_cities: number
): T[] {
  //Convert from parameters
  let base_cities = arg1_base_cities
  let max_cities = arg2_max_cities
  let viewport_cities = arg0_viewport_cities

  //Declare local instance variables
  let out: T[] = []
  let seen = new Set<string>()

  //Function body
  for (let i = 0; i < viewport_cities.length; i++) {
    let c = viewport_cities[i]
    if (c && !seen.has(c.key)) {
      seen.add(c.key)
      out.push(c)
      if (max_cities > 0 && out.length >= max_cities)
        break
    }
  }

  if (max_cities <= 0 || out.length < max_cities) {
    for (let i = 0; i < base_cities.length; i++) {
      let c = base_cities[i]
      if (c && !seen.has(c.key)) {
        seen.add(c.key)
        out.push(c)
        if (max_cities > 0 && out.length >= max_cities)
          break
      }
    }
  }

  //Return statement
  return out
}


/**
 * Unpacks a `STADWIR3`, `STADWIR2`, or legacy `STADWIRE` binary wire Buffer into `CityPoint[]`.
 *
 * @param {ArrayBuffer} arg0_buffer
 *
 * @returns {CityPoint[] | null}
 */
export function decodeBinaryCitiesWire (arg0_buffer: ArrayBuffer): CityPoint[] | null {
  //Convert from parameters
  let slice = parseBinaryCitiesWireColumnar(arg0_buffer)

  //Guard clauses
  if (!slice)
    return null

  //Declare local instance variables
  let cap_color_by_idx = slice.cap_color_by_idx
  let cap_name_by_idx = slice.cap_name_by_idx
  let capitals = slice.capitals
  let coords = slice.coords
  let count = slice.count
  let country_dict = slice.country_dict
  let country_ids = slice.country_ids
  let growth = slice.growth
  let key_buf = slice.key_buf
  let key_offsets = slice.key_offsets
  let name_buf = slice.name_buf
  let name_offsets = slice.name_offsets
  let other_by_idx = slice.other_by_idx
  let pops = slice.pops
  let region_dict = slice.region_dict
  let region_ids = slice.region_ids
  let state_ids = slice.state_ids
  let cap_sid_map = slice.cap_state_id_by_idx
  let city_list: CityPoint[] = []

  //Function body
  for (let i = 0; i < count; i++) {
    if (pops[i] < 0.01)
      continue
    let is_cap = Boolean(capitals[i])
    let raw_sid = cap_sid_map ? (cap_sid_map.get(i) ?? -1) : (i < state_ids.length ? state_ids[i] : -1)
    let cap_state_id = raw_sid !== -1 ? raw_sid : undefined
    let cap_color = cap_color_by_idx.get(i)
    let cap_name = cap_name_by_idx.get(i)
    let cid = country_ids[i]
    let rid = region_ids[i]
    let key_str = decodeColumnarUtf8String(key_buf, key_offsets, i)

    city_list.push({
      capitalColor: cap_color,
      capitalOf: cap_name,
      capitalStateId: cap_state_id,
      capital_color: cap_color,
      capital_state_id: cap_state_id,
      capital_state_name: cap_name,
      coords: [coords[i*2], coords[i*2 + 1]],
      country: (cid !== 65535 && cid < country_dict.length) ? country_dict[cid] : undefined,
      growthRate: growth[i],
      id: key_str,
      isCapital: is_cap,
      is_capital: is_cap,
      key: key_str,
      name: decodeColumnarUtf8String(name_buf, name_offsets, i),
      other_names: other_by_idx.get(i),
      population: pops[i],
      region: (rid !== 65535 && rid < region_dict.length) ? region_dict[rid] : undefined,
    })
  }

  //Return statement
  return city_list
}


/**
 * Snaps a geographic bounding box outward to a clean zoom-tier degree grid so HTTP and Cloudflare caches get high hit rates.
 */
export function snapGeoBBoxToGrid (
  arg0_bbox: [number, number, number, number],
  arg1_lon_span: number
): [number, number, number, number] {
  let bbox = arg0_bbox
  let lon_span = arg1_lon_span
  let step: number

  if (lon_span >= 80)
    step = 5
  else if (lon_span >= 30)
    step = 2
  else if (lon_span >= 10)
    step = 1
  else if (lon_span >= 3)
    step = 0.25
  else
    step = 0.1

  let west = Math.max(-180, Math.floor(bbox[0]/step)*step)
  let south = Math.max(-90, Math.floor(bbox[1]/step)*step)
  let east = Math.min(180, Math.ceil(bbox[2]/step)*step)
  let north = Math.min(90, Math.ceil(bbox[3]/step)*step)

  return [
    Math.round(west*100)/100,
    Math.round(south*100)/100,
    Math.round(east*100)/100,
    Math.round(north*100)/100,
  ]
}


/**
 * Computes longitudinal span in degrees for a bounding box, accounting for antimeridian wrap.
 */
export function getBBoxLonSpan (arg0_west: number, arg1_east: number): number {
  return (arg0_west <= arg1_east) ? (arg1_east - arg0_west) : ((180 - arg0_west) + (arg1_east + 180))
}


/**
 * Returns whether an inner geographic bounding box is completely contained inside an outer bounding box.
 */
export function isGeoBBoxContained (
  arg0_inner: [number, number, number, number],
  arg1_outer: [number, number, number, number]
): boolean {
  let inner = arg0_inner
  let outer = arg1_outer

  if (inner[1] < outer[1] - 1e-6 || inner[3] > outer[3] + 1e-6)
    return false
  if (outer[0] <= -179.999 && outer[2] >= 179.999)
    return true

  let outer_span = getBBoxLonSpan(outer[0], outer[2])
  let inner_span = getBBoxLonSpan(inner[0], inner[2])
  let rel_w = (((inner[0] - outer[0])%360) + 360)%360

  return rel_w + inner_span <= outer_span + 1e-6
}


/**
 * Scales a geographic bounding box `[west, south, east, north]` around its midpoint while handling antimeridian wrapping.
 */
export function scaleGeoBBox (
  arg0_bbox: [number, number, number, number],
  arg1_scale: number
): [number, number, number, number] {
  let bbox = arg0_bbox
  let scale = arg1_scale
  let east: number
  let lat_span = bbox[3] - bbox[1]
  let lon_span = getBBoxLonSpan(bbox[0], bbox[2])
  let mid_lat = (bbox[1] + bbox[3])/2
  let mid_lon = bbox[0] + lon_span/2
  let new_half_lat = (lat_span*scale)/2
  let new_half_lon = (lon_span*scale)/2
  let north = Math.min(90, mid_lat + new_half_lat)
  let south = Math.max(-90, mid_lat - new_half_lat)
  let west: number

  if (mid_lon > 180)
    mid_lon -= 360

  if (new_half_lon >= 180) {
    east = 180
    west = -180
  } else {
    west = mid_lon - new_half_lon
    east = mid_lon + new_half_lon
    if (west < -180)
      west += 360
    if (east > 180)
      east -= 360
  }

  return [west, south, east, north]
}
