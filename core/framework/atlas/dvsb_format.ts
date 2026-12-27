import { projectEqualEarth } from '../geopng/equal_earth.ts'
import { isPointInGeometry } from '../geopng/polygon_binning.ts'
import { UfDate } from '../utils/uf_date.ts'
import type { HistoricalBorderFeature } from '../../server/AtlasBordersService.ts'

export let DVSB_MAGIC = 0x42535644
export let DVSB_VERSION = 2
export let DVSB_VERSION_V3 = 3
export let DVSB_HEADER_BYTES = 152
export let DVSB_HEADER_BYTES_V3 = 184
export let DVSB_DELTA_SCALE = 50000
let DVSB_INV_DELTA_SCALE = 1 / DVSB_DELTA_SCALE

export interface DvsbTierSlice {
  adm_level: number
  feat_count: number
  feat_start: number
  fill_poly_count?: number
  fill_poly_to_feature?: Uint32Array
  fill_poly_vert_starts?: Uint32Array
  fill_positions?: Float32Array
  fill_rgba_u8?: Uint8Array
  path_start_indices: Uint32Array
  poly_count: number
  poly_start: number
  positions: Float32Array
  ring_count: number
  ring_start: number
  ring_to_feature: Uint32Array
  stroke_positions?: Float32Array
  stroke_ring_count?: number
  stroke_start_indices?: Uint32Array
  tri_indices?: Uint32Array
  vert_count: number
  vert_start: number
}

export interface SubadminBinarySlice {
  adm0_meta: any[]
  bboxes: Float32Array
  byte_length: number
  day: number
  domain: [number, number]
  end_years: Int16Array | Int32Array
  equal_earth_fill_positions?: Float32Array | null
  equal_earth_positions: Float32Array | null
  equal_earth_stroke_positions?: Array<Float32Array | null>
  equal_earth_tier_positions: Array<Float32Array | null>
  feature_adm_levels: Uint8Array
  feature_count: number
  feature_fill_rgba: Uint32Array
  feature_poly_starts: Uint32Array
  gpu_timeline_frame_idx?: number
  gpu_timeline_pool?: {
    equal_earth_fill_positions: Float32Array | null
    equal_earth_stroke_positions: Float32Array | null
    fill_frame_masks: Uint32Array
    fill_poly_count: number
    fill_poly_vert_starts: Uint32Array
    fill_positions: Float32Array
    fill_rgba_u8: Uint8Array
    fill_tri_indices: Uint32Array
    num_frames: number
    stroke_frame_masks: Uint32Array
    stroke_positions: Float32Array
    stroke_ring_count: number
    stroke_start_indices: Uint32Array
    tier_stroke_pools?: Array<{
      equal_earth_stroke_positions: Float32Array | null
      stroke_frame_masks: Uint32Array
      stroke_positions: Float32Array
      stroke_ring_count: number
      stroke_start_indices: Uint32Array
    } | null>
  } | null
  id_to_index_map: Map<string, number> | null
  lazy_adm0_meta?: {
    date_str: string
    json_bytes: Uint8Array
    json_offsets: Uint32Array
    meta_ids: Uint32Array
    parsed_cache?: Array<any>
  } | null
  materialized_cache: Map<number, HistoricalBorderFeature>
  month: number
  poly_count: number
  poly_ring_starts: Uint32Array
  poly_to_feature: Uint32Array
  positions: Float32Array
  ring_count: number
  ring_to_feature: Uint32Array
  ring_vert_starts: Uint32Array
  spatial_index?: any
  stadester_compact_features?: any[] | null
  start_years: Int16Array | Int32Array
  state_ids: Int32Array
  str_bytes: Uint8Array
  str_offsets: Uint32Array
  string_cache: Array<string | undefined>
  tiers: [DvsbTierSlice, DvsbTierSlice, DvsbTierSlice, DvsbTierSlice]
  timestamp: number
  valid_from_ts: number
  valid_until_ts: number
  vertex_count: number
  year: number
}

let shared_text_decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null

/**
 * Decodes a UTF-8 byte slice safely in both browser and Node.js runtimes.
 *
 * @param {Uint8Array} arg0_bytes
 * @param {number} arg1_start
 * @param {number} arg2_end
 *
 * @returns {string}
 */
function decodeUtf8Slice (arg0_bytes: Uint8Array, arg1_start: number, arg2_end: number): string {
  if (arg2_end <= arg1_start)
    return ''
  let view = arg0_bytes.subarray(arg1_start, arg2_end)
  if (shared_text_decoder)
    return shared_text_decoder.decode(view)
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('utf8')
}

/**
 * Encodes interleaved lon/lat Float32 vertices into variable-length Int16 delta stream.
 * Vertex 0 always emits absolute Int32 escapes so arbitrary geometry slices can be concatenated directly.
 *
 * @param {Float32Array} arg0_verts
 *
 * @returns {Int16Array}
 */
export function encodeFloat32ToDeltaInt16 (arg0_verts: Float32Array): Int16Array {
  let vc = arg0_verts.length >>> 1
  if (vc === 0)
    return new Int16Array(0)

  let tmp = new Int16Array(vc * 6)
  let out_i = 0
  let px = 0
  let py = 0

  for (let v = 0; v < vc; v++) {
    let qx = Math.round(arg0_verts[v * 2] * DVSB_DELTA_SCALE)
    let qy = Math.round(arg0_verts[v * 2 + 1] * DVSB_DELTA_SCALE)

    if (v === 0) {
      tmp[out_i++] = -32768
      tmp[out_i++] = qx & 0xFFFF
      tmp[out_i++] = (qx >> 16) & 0xFFFF
      tmp[out_i++] = -32768
      tmp[out_i++] = qy & 0xFFFF
      tmp[out_i++] = (qy >> 16) & 0xFFFF
      px = qx
      py = qy
      continue
    }

    let dx = qx - px
    if (dx >= -32767 && dx <= 32767) {
      tmp[out_i++] = dx
    } else {
      tmp[out_i++] = -32768
      tmp[out_i++] = qx & 0xFFFF
      tmp[out_i++] = (qx >> 16) & 0xFFFF
    }
    px = qx

    let dy = qy - py
    if (dy >= -32767 && dy <= 32767) {
      tmp[out_i++] = dy
    } else {
      tmp[out_i++] = -32768
      tmp[out_i++] = qy & 0xFFFF
      tmp[out_i++] = (qy >> 16) & 0xFFFF
    }
    py = qy
  }

  return tmp.slice(0, out_i)
}

/**
 * Decodes an Int16 delta coordinate stream into interleaved lon/lat Float32 coordinates.
 *
 * @param {Int16Array} arg0_delta
 * @param {number} arg1_vert_cnt
 * @param {Float32Array} [arg2_out]
 *
 * @returns {Float32Array}
 */
export function decodeDeltaInt16ToFloat32 (
  arg0_delta: Int16Array,
  arg1_vert_cnt: number,
  arg2_out?: Float32Array
): Float32Array {
  let out = arg2_out || new Float32Array(arg1_vert_cnt * 2)
  let delta = arg0_delta
  let ei = 0
  let o = 0
  let px = 0
  let py = 0

  for (let v = 0; v < arg1_vert_cnt; v++) {
    let dx = delta[ei++]
    if (dx === -32768)
      px = (delta[ei++] & 0xFFFF) | (delta[ei++] << 16)
    else
      px += dx

    let dy = delta[ei++]
    if (dy === -32768)
      py = (delta[ei++] & 0xFFFF) | (delta[ei++] << 16)
    else
      py += dy

    out[o++] = px * DVSB_INV_DELTA_SCALE
    out[o++] = py * DVSB_INV_DELTA_SCALE
  }

  return out
}

/**
 * Parses a DVSB binary payload into TypedArray views and pre-indexed tier descriptors.
 *
 * @param {ArrayBuffer} arg0_buffer
 *
 * @returns {SubadminBinarySlice}
 */
export function parseDvsbWirePacket (arg0_buffer: ArrayBuffer): SubadminBinarySlice {
  //Convert from parameters
  let ab = arg0_buffer
  let dv = new DataView(ab)

  //Guard clauses
  if (ab.byteLength < DVSB_HEADER_BYTES)
    throw new Error(`Invalid DVSB packet: byteLength=${ab.byteLength} < ${DVSB_HEADER_BYTES}`)
  let magic = dv.getUint32(0, true)
  if (magic !== DVSB_MAGIC)
    throw new Error(`Invalid DVSB magic: 0x${magic.toString(16)}`)
  let version = dv.getUint32(4, true)
  if (version !== DVSB_VERSION && version !== DVSB_VERSION_V3)
    throw new Error(`Unsupported DVSB version: ${version}`)
  let hdr_bytes = version === DVSB_VERSION_V3 ? DVSB_HEADER_BYTES_V3 : DVSB_HEADER_BYTES
  if (ab.byteLength < hdr_bytes)
    throw new Error(`Invalid DVSB v${version} packet: byteLength=${ab.byteLength} < ${hdr_bytes}`)

  //Declare local instance variables
  let adm0_meta: any[] = []
  let adm0_meta_json_len = dv.getUint32(140, true)
  let day = dv.getInt32(20, true)
  let domain_max = dv.getInt32(52, true)
  let domain_min = dv.getInt32(48, true)
  let feat_cnt = dv.getUint32(56, true)
  let fill_delta_bytes = version === DVSB_VERSION_V3 ? dv.getUint32(160, true) : 0
  let fill_poly_cnt = version === DVSB_VERSION_V3 ? dv.getUint32(156, true) : 0
  let fill_vert_cnt = version === DVSB_VERSION_V3 ? dv.getUint32(152, true) : 0
  let month = dv.getInt32(16, true)
  let off = hdr_bytes
  let poly_cnt = dv.getUint32(60, true)
  let pos_delta_bytes = dv.getUint32(144, true)
  let ring_cnt = dv.getUint32(64, true)
  let str_bytes_len = dv.getUint32(136, true)
  let timestamp = dv.getFloat64(24, true)
  let tri_index_cnt = version === DVSB_VERSION_V3 ? dv.getUint32(164, true) : 0
  let valid_from_ts = dv.getFloat64(32, true)
  let valid_until_ts = dv.getFloat64(40, true)
  let vert_cnt = dv.getUint32(68, true)
  let year = dv.getInt32(12, true)

  //Function body
  let pos_delta = new Int16Array(ab, off, pos_delta_bytes >>> 1)
  let positions = decodeDeltaInt16ToFloat32(pos_delta, vert_cnt)
  off += (pos_delta_bytes + 3) & ~3

  let poly_ring_starts = new Uint32Array(ab, off, poly_cnt + 1)
  off += (poly_cnt + 1) * 4

  let ring_vert_starts = new Uint32Array(ab, off, ring_cnt + 1)
  off += (ring_cnt + 1) * 4

  let feature_poly_starts = new Uint32Array(ab, off, feat_cnt + 1)
  off += (feat_cnt + 1) * 4

  let poly_to_feature = new Uint32Array(poly_cnt)
  let ring_to_feature = new Uint32Array(ring_cnt)
  for (let f = 0; f < feat_cnt; f++) {
    let fp0 = feature_poly_starts[f]
    let fp1 = feature_poly_starts[f + 1]
    for (let p = fp0; p < fp1; p++) {
      poly_to_feature[p] = f
      let pr0 = poly_ring_starts[p]
      let pr1 = poly_ring_starts[p + 1]
      for (let r = pr0; r < pr1; r++)
        ring_to_feature[r] = f
    }
  }

  let bboxes = new Float32Array(ab, off, feat_cnt * 4)
  off += feat_cnt * 16

  let feature_adm_levels = new Uint8Array(ab, off, feat_cnt)
  off += (feat_cnt + 3) & ~3

  let state_ids = new Int32Array(ab, off, feat_cnt)
  off += feat_cnt * 4

  let start_years = new Int16Array(ab, off, feat_cnt)
  off += (feat_cnt * 2 + 3) & ~3

  let end_years = new Int16Array(ab, off, feat_cnt)
  off += (feat_cnt * 2 + 3) & ~3

  let feature_fill_rgba = new Uint32Array(ab, off, feat_cnt)
  off += feat_cnt * 4

  let str_offsets = new Uint32Array(ab, off, feat_cnt * 4 + 1)
  off += (feat_cnt * 4 + 1) * 4

  let str_bytes = new Uint8Array(ab, off, str_bytes_len)
  off += (str_bytes_len + 3) & ~3

  if (adm0_meta_json_len > 0) {
    let meta_bytes = new Uint8Array(ab, off, adm0_meta_json_len)
    let meta_str = decodeUtf8Slice(meta_bytes, 0, adm0_meta_json_len)
    try {
      let parsed_meta = JSON.parse(meta_str)
      if (Array.isArray(parsed_meta))
        adm0_meta = parsed_meta
    } catch {
      adm0_meta = []
    }
  }
  off += (adm0_meta_json_len + 3) & ~3

  //Optional DVSB v3 pre-triangulated ADM0 fill geometry + triangle indices
  let fill_poly_to_feature: Uint32Array | undefined = undefined
  let fill_poly_vert_starts: Uint32Array | undefined = undefined
  let fill_positions: Float32Array | undefined = undefined
  let tri_indices: Uint32Array | undefined = undefined
  if (version === DVSB_VERSION_V3 && tri_index_cnt > 0 && fill_vert_cnt > 0 && fill_poly_cnt > 0) {
    if (fill_delta_bytes > 0) {
      let fill_delta = new Int16Array(ab, off, fill_delta_bytes >>> 1)
      fill_positions = decodeDeltaInt16ToFloat32(fill_delta, fill_vert_cnt)
      off += (fill_delta_bytes + 3) & ~3
    }
    fill_poly_vert_starts = new Uint32Array(ab, off, fill_poly_cnt + 1)
    off += (fill_poly_cnt + 1) * 4
    fill_poly_to_feature = new Uint32Array(ab, off, fill_poly_cnt)
    off += fill_poly_cnt * 4
    tri_indices = new Uint32Array(ab, off, tri_index_cnt)
    off += tri_index_cnt * 4
  }

  //Assemble tier-relative descriptors from header counts
  let tiers: DvsbTierSlice[] = []
  let f_cur = 0
  let p_cur = 0
  let r_cur = 0
  let v_cur = 0

  for (let t = 0; t < 4; t++) {
    let tc_f = dv.getUint32(72 + t * 4, true)
    let tc_p = dv.getUint32(88 + t * 4, true)
    let tc_r = dv.getUint32(104 + t * 4, true)
    let tc_v = dv.getUint32(120 + t * 4, true)

    let tier_pos = positions.subarray(v_cur * 2, (v_cur + tc_v) * 2)
    let path_starts: Uint32Array
    if (tc_r === 0) {
      path_starts = new Uint32Array(0)
    } else if (v_cur === 0) {
      path_starts = ring_vert_starts.subarray(0, tc_r + 1)
    } else {
      path_starts = new Uint32Array(tc_r + 1)
      for (let r = 0; r <= tc_r; r++)
        path_starts[r] = ring_vert_starts[r_cur + r] - v_cur
    }

    tiers.push({
      adm_level: t,
      feat_count: tc_f,
      feat_start: f_cur,
      ...(t === 0 && tri_indices ? {
        fill_poly_count: fill_poly_cnt,
        fill_poly_to_feature,
        fill_poly_vert_starts,
        fill_positions,
        tri_indices,
      } : {}),
      path_start_indices: path_starts,
      poly_count: tc_p,
      poly_start: p_cur,
      positions: tier_pos,
      ring_count: tc_r,
      ring_start: r_cur,
      ring_to_feature: ring_to_feature.subarray(r_cur, r_cur + tc_r),
      vert_count: tc_v,
      vert_start: v_cur,
    })

    f_cur += tc_f
    p_cur += tc_p
    r_cur += tc_r
    v_cur += tc_v
  }

  //Return statement
  return {
    adm0_meta,
    bboxes,
    byte_length: ab.byteLength,
    day,
    domain: [domain_min, domain_max],
    end_years,
    equal_earth_positions: null,
    equal_earth_tier_positions: [null, null, null, null],
    feature_adm_levels,
    feature_count: feat_cnt,
    feature_fill_rgba,
    feature_poly_starts,
    id_to_index_map: null,
    materialized_cache: new Map(),
    month,
    poly_count: poly_cnt,
    poly_ring_starts,
    poly_to_feature,
    positions,
    ring_count: ring_cnt,
    ring_to_feature,
    ring_vert_starts,
    start_years,
    state_ids,
    str_bytes,
    str_offsets,
    string_cache: new Array(feat_cnt * 4),
    tiers: tiers as [DvsbTierSlice, DvsbTierSlice, DvsbTierSlice, DvsbTierSlice],
    timestamp,
    valid_from_ts,
    valid_until_ts,
    vertex_count: vert_cnt,
    year,
  }
}

/**
 * Decodes and caches one UTF-8 string slot (0: id, 1: name, 2: endonym, 3: parent_state_name) for feature index `arg1_idx`.
 *
 * @param {SubadminBinarySlice} arg0_slice
 * @param {number} arg1_idx
 * @param {number} arg2_slot
 *
 * @returns {string}
 */
export function getBinaryFeatureString (
  arg0_slice: SubadminBinarySlice,
  arg1_idx: number,
  arg2_slot: 0 | 1 | 2 | 3
): string {
  let slot_idx = arg1_idx * 4 + arg2_slot
  let cached = arg0_slice.string_cache[slot_idx]
  if (cached !== undefined)
    return cached
  let s = decodeUtf8Slice(
    arg0_slice.str_bytes,
    arg0_slice.str_offsets[slot_idx],
    arg0_slice.str_offsets[slot_idx + 1]
  )
  arg0_slice.string_cache[slot_idx] = s
  return s
}

/**
 * Resolves and caches a Map<clean_id, feature_index> on the binary slice for O(1) hover/selection lookup.
 *
 * @param {SubadminBinarySlice} arg0_slice
 *
 * @returns {Map<string, number>}
 */
export function getBinaryIdMap (arg0_slice: SubadminBinarySlice): Map<string, number> {
  if (arg0_slice.id_to_index_map)
    return arg0_slice.id_to_index_map
  let map = new Map<string, number>()
  for (let i = 0; i < arg0_slice.feature_count; i++) {
    let raw_id = getBinaryFeatureString(arg0_slice, i, 0)
    if (!raw_id)
      continue
    map.set(raw_id, i)
    let clean = raw_id.replace(/^(naissance_|detailed_|defacto_|dejure_)/, '')
    if (clean !== raw_id && !map.has(clean))
      map.set(clean, i)
  }
  arg0_slice.id_to_index_map = map
  return map
}

/**
 * Reconstructs a full GeoJSON HistoricalBorderFeature for one feature index on demand (hover, click, selection).
 *
 * @param {SubadminBinarySlice} arg0_slice
 * @param {number} arg1_idx
 *
 * @returns {HistoricalBorderFeature | null}
 */
export function materializeBinaryFeature (
  arg0_slice: SubadminBinarySlice,
  arg1_idx: number
): HistoricalBorderFeature | null {
  //Convert from parameters
  let f_idx = arg1_idx
  let slice = arg0_slice

  //Guard clauses
  if (f_idx < 0 || f_idx >= slice.feature_count)
    return null
  let cached = slice.materialized_cache.get(f_idx)
  if (cached)
    return cached

  //Function body
  let p0 = slice.feature_poly_starts[f_idx]
  let p1 = slice.feature_poly_starts[f_idx + 1]
  let poly_count = p1 - p0
  let pos = slice.positions

  let polys: number[][][][] = new Array(poly_count)
  for (let p = 0; p < poly_count; p++) {
    let g_poly_idx = p0 + p
    let r0 = slice.poly_ring_starts[g_poly_idx]
    let r1 = slice.poly_ring_starts[g_poly_idx + 1]
    let rings: number[][][] = new Array(r1 - r0)
    for (let r = r0; r < r1; r++) {
      let v0 = slice.ring_vert_starts[r]
      let v1 = slice.ring_vert_starts[r + 1]
      let ring: number[][] = new Array(v1 - v0)
      let ri = 0
      for (let v = v0; v < v1; v++)
        ring[ri++] = [pos[v * 2], pos[v * 2 + 1]]
      rings[r - r0] = ring
    }
    polys[p] = rings
  }

  let geometry: { coordinates: any; type: 'Polygon' | 'MultiPolygon' } = (poly_count === 1)
    ? { coordinates: polys[0] || [], type: 'Polygon' }
    : { coordinates: polys, type: 'MultiPolygon' }

  let b4 = f_idx * 4
  let bbox: [number, number, number, number] = [
    slice.bboxes[b4 + 0],
    slice.bboxes[b4 + 1],
    slice.bboxes[b4 + 2],
    slice.bboxes[b4 + 3],
  ]
  let adm_lvl = slice.feature_adm_levels[f_idx]
  let feat_id = getBinaryFeatureString(slice, f_idx, 0)
  let feat_name = getBinaryFeatureString(slice, f_idx, 1) || feat_id
  let endonym = getBinaryFeatureString(slice, f_idx, 2)
  let parent_state_name = getBinaryFeatureString(slice, f_idx, 3)
  let st_id = slice.state_ids[f_idx]
  let start_y = slice.start_years[f_idx]
  let end_y = slice.end_years[f_idx]
  let rgba = slice.feature_fill_rgba[f_idx]
  let fill_hex: string | undefined = rgba !== 0
    ? `#${((rgba >>> 24) & 255).toString(16).padStart(2, '0')}${((rgba >>> 16) & 255).toString(16).padStart(2, '0')}${((rgba >>> 8) & 255).toString(16).padStart(2, '0')}`
    : undefined

  let adm0_extra: any = null
  if (adm_lvl === 0) {
    if (f_idx < slice.adm0_meta.length && slice.adm0_meta[f_idx] !== undefined) {
      adm0_extra = slice.adm0_meta[f_idx]
    } else if (slice.lazy_adm0_meta && f_idx < slice.lazy_adm0_meta.meta_ids.length) {
      let mid = slice.lazy_adm0_meta.meta_ids[f_idx]
      let shared_cache = slice.lazy_adm0_meta.parsed_cache
      if (shared_cache && shared_cache[mid] !== undefined) {
        adm0_extra = shared_cache[mid]
      } else {
        let j_start = slice.lazy_adm0_meta.json_offsets[mid]
        let j_end = slice.lazy_adm0_meta.json_offsets[mid + 1]
        if (j_end > j_start) {
          try {
            adm0_extra = JSON.parse(decodeUtf8Slice(slice.lazy_adm0_meta.json_bytes, j_start, j_end))
          } catch {
            adm0_extra = null
          }
        }
        if (shared_cache)
          shared_cache[mid] = adm0_extra
      }
      slice.adm0_meta[f_idx] = adm0_extra
    }
  }
  let base_props: Record<string, any> = adm0_extra?.properties ? { ...adm0_extra.properties } : {}
  if (!base_props.date && slice.lazy_adm0_meta?.date_str)
    base_props.date = slice.lazy_adm0_meta.date_str

  let start_year_val = adm0_extra?.properties?.startYear ?? (start_y > -30000 ? start_y : slice.year)
  let feat: HistoricalBorderFeature = {
    bbox,
    geometry,
    id: feat_id,
    properties: {
      ...base_props,
      _sanitized: true,
      adm_level: adm_lvl,
      color: base_props.color || fill_hex,
      date: base_props.date || UfDate.formatDate({ day: slice.day, month: slice.month, year: slice.year }),
      endDate: base_props.endDate || (end_y >= 9999 ? 'Present' : UfDate.formatYear(end_y)),
      endYear: base_props.endYear ?? (end_y >= 9999 ? 2026 : end_y),
      endonym: endonym || base_props.endonym,
      fillColor: base_props.fillColor || fill_hex,
      fill_color: base_props.fill_color || fill_hex,
      id: adm0_extra?.raw_id || feat_id,
      is_subadmin: adm_lvl >= 1,
      keyframes: base_props.keyframes || [],
      name: feat_name,
      parent_state_name: parent_state_name || base_props.parent_state_name,
      polygonFill: base_props.polygonFill || fill_hex,
      startDate: base_props.startDate || UfDate.formatYear(start_year_val),
      startYear: start_year_val,
      state_id: st_id >= 0 ? st_id : base_props.state_id,
    },
    type: 'Feature',
  }

  slice.materialized_cache.set(f_idx, feat)

  //Return statement
  return feat
}

/**
 * Tests point-in-polygon containment directly on a flat DVSB feature without GeoJSON materialisation,
 * accurately supporting MultiPolygons and interior holes via even-odd ray casting.
 *
 * @param {SubadminBinarySlice} arg0_slice
 * @param {number} arg1_idx
 * @param {number} arg2_lng
 * @param {number} arg3_lat
 *
 * @returns {boolean}
 */
export function isPointInBinaryFeature (
  arg0_slice: SubadminBinarySlice,
  arg1_idx: number,
  arg2_lng: number,
  arg3_lat: number
): boolean {
  let slice = arg0_slice
  let f_idx = arg1_idx
  let x = arg2_lng
  let y = arg3_lat

  if (f_idx < 0 || f_idx >= slice.feature_count)
    return false

  let b4 = f_idx * 4
  let min_x = slice.bboxes[b4 + 0]
  let min_y = slice.bboxes[b4 + 1]
  let max_x = slice.bboxes[b4 + 2]
  let max_y = slice.bboxes[b4 + 3]
  let x_out = min_x > max_x ? (x < min_x && x > max_x) : (x < min_x || x > max_x)
  if (x_out || y < min_y || y > max_y)
    return false

  let pos = slice.positions
  let p0 = slice.feature_poly_starts[f_idx]
  let p1 = slice.feature_poly_starts[f_idx + 1]

  for (let p = p0; p < p1; p++) {
    let r0 = slice.poly_ring_starts[p]
    let r1 = slice.poly_ring_starts[p + 1]
    if (r0 >= r1)
      continue

    //Test exterior ring
    if (!isPointInFlatRing(pos, slice.ring_vert_starts[r0], slice.ring_vert_starts[r0 + 1], x, y))
      continue

    //Check interior holes
    let in_hole = false
    for (let r = r0 + 1; r < r1; r++) {
      if (isPointInFlatRing(pos, slice.ring_vert_starts[r], slice.ring_vert_starts[r + 1], x, y)) {
        in_hole = true
        break
      }
    }
    if (!in_hole)
      return true
  }

  //Fallback if degenerate ring needs standard check
  if (slice.adm0_meta[f_idx]?.geometry)
    return isPointInGeometry(x, y, slice.adm0_meta[f_idx].geometry)

  return false
}

/**
 * Ray-casting containment test on a single flat ring vertex span [arg1_v0, arg2_v1).
 */
function isPointInFlatRing (
  arg0_pos: Float32Array,
  arg1_v0: number,
  arg2_v1: number,
  arg3_x: number,
  arg4_y: number
): boolean {
  let len = arg2_v1 - arg1_v0
  if (len < 3)
    return false
  let inside = false
  let j = arg2_v1 - 1
  for (let i = arg1_v0; i < arg2_v1; j = i++) {
    let xi = arg0_pos[i * 2]
    let yi = arg0_pos[i * 2 + 1]
    let xj = arg0_pos[j * 2]
    let yj = arg0_pos[j * 2 + 1]
    if (((yi > arg4_y) !== (yj > arg4_y)) && (arg3_x < (xj - xi) * (arg4_y - yi) / (yj - yi) + xi))
      inside = !inside
  }
  return inside
}

/**
 * Computes and caches Equal Earth projected Float32Array positions for a tier slice.
 *
 * @param {SubadminBinarySlice} arg0_slice
 * @param {number} arg1_tier_idx
 *
 * @returns {Float32Array}
 */
export function getTierEqualEarthPositions (
  arg0_slice: SubadminBinarySlice,
  arg1_tier_idx: number
): Float32Array {
  let cached = arg0_slice.equal_earth_tier_positions[arg1_tier_idx]
  if (cached)
    return cached

  let tier = arg0_slice.tiers[arg1_tier_idx]
  let src = tier.positions
  let out = new Float32Array(src.length)
  for (let i = 0; i < src.length; i += 2) {
    let projected = projectEqualEarth(src[i], src[i + 1])
    out[i] = projected[0]
    out[i + 1] = projected[1]
  }
  arg0_slice.equal_earth_tier_positions[arg1_tier_idx] = out
  return out
}

/**
 * Builds or caches flat SafeSolidPolygonLayer item descriptors for a single tier of a binary slice.
 *
 * @param {SubadminBinarySlice} arg0_slice
 * @param {number} arg1_tier_idx
 * @param {boolean} arg2_equal_earth
 *
 * @returns {Array<{ feature_idx: number; polygon: any }>}
 */
export function buildBinaryTierSolidPolygons (
  arg0_slice: SubadminBinarySlice,
  arg1_tier_idx: number,
  arg2_equal_earth: boolean
): Array<{ feature_idx: number; polygon: any }> {
  let slice = arg0_slice
  let tier = slice.tiers[arg1_tier_idx]
  let pos = arg2_equal_earth ? getTierEqualEarthPositions(slice, arg1_tier_idx) : slice.positions
  let v_offset = arg2_equal_earth ? tier.vert_start : 0
  let p0 = tier.poly_start
  let p1 = p0 + tier.poly_count
  let out: Array<{ feature_idx: number; polygon: any }> = new Array(tier.poly_count)

  for (let p = p0; p < p1; p++) {
    let r0 = slice.poly_ring_starts[p]
    let r1 = slice.poly_ring_starts[p + 1]
    let v_start = slice.ring_vert_starts[r0]
    let v_end = slice.ring_vert_starts[r1]
    let poly_pos = pos.subarray((v_start - v_offset) * 2, (v_end - v_offset) * 2)
    let f_idx = slice.poly_to_feature[p]

    if (r1 - r0 <= 1) {
      out[p - p0] = { feature_idx: f_idx, polygon: poly_pos }
    } else {
      let holes: number[] = new Array(r1 - r0 - 1)
      for (let r = r0 + 1; r < r1; r++)
        holes[r - r0 - 1] = (slice.ring_vert_starts[r] - v_start) * 2
      out[p - p0] = {
        feature_idx: f_idx,
        polygon: { holeIndices: holes, positions: poly_pos },
      }
    }
  }
  return out
}

/**
 * Resolves a Deck.gl `PickingInfo` hit from a binary `PathLayer` or `SafeSolidPolygonLayer`
 * into its full materialized `HistoricalBorderFeature` in O(1).
 *
 * @param {any} arg0_pick_info
 * @param {SubadminBinarySlice | undefined} arg1_slice
 *
 * @returns {HistoricalBorderFeature | null}
 */
export function resolvePickedBinaryBorderFeature (
  arg0_pick_info: any,
  arg1_slice?: SubadminBinarySlice
): HistoricalBorderFeature | null {
  if (!arg0_pick_info || !arg1_slice)
    return null
  let obj = arg0_pick_info.object
  if (obj && obj.feature_idx !== undefined)
    return materializeBinaryFeature(arg1_slice, obj.feature_idx)
  if (obj && (obj.raw_feature || obj.geometry))
    return obj.raw_feature || obj

  let idx = Number(arg0_pick_info.index)
  if (!Number.isInteger(idx) || idx < 0)
    return null

  let lid = String(arg0_pick_info.layer?.id || '')
  let fill_match = lid.match(/-adm([0-3])-fill$/)
  if (fill_match) {
    let t_idx = Number(fill_match[1])
    let p_global = arg1_slice.tiers[t_idx].poly_start + idx
    if (p_global >= 0 && p_global < arg1_slice.poly_to_feature.length)
      return materializeBinaryFeature(arg1_slice, arg1_slice.poly_to_feature[p_global])
    return null
  }

  let ring_match = lid.match(/-adm([0-3])(?:-stroke)?$/)
  let tier_slice = ring_match
    ? arg1_slice.tiers[Number(ring_match[1])]
    : arg1_slice.tiers.find((arg0_t) => arg0_t.ring_count > 0)
  if (!tier_slice || idx >= tier_slice.ring_to_feature.length)
    return null

  return materializeBinaryFeature(arg1_slice, tier_slice.ring_to_feature[idx])
}
