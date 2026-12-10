import {
  decodeDeltaInt16ToFloat32,
  DVSB_HEADER_BYTES,
  DVSB_MAGIC,
  DVSB_VERSION,
} from '../framework/atlas/dvsb_format.ts'
import { UfDate, type UfDateObject } from '../framework/utils/uf_date.ts'
import {
  type Adm0PackedEntry,
  type Adm0PrepackedYear,
  getCachedAdm0Pack,
  getOrBuildAdm0PackAsync,
} from './atlas_adm0_pack.ts'
import type { HistoricalBorderFeature } from './atlas_naissance_loader.ts'
import {
  clearStateNameBufCache,
  hasAllMatchedPagesLoaded,
  type MatchedSubadminSnapshot,
  matchSubadminEntitiesIntoScratch,
  snapshotScratchBatch,
  wrapScratchView,
} from './atlas_subadmin_matcher.ts'
import {
  getLoadedSubadminLevel,
  type LoadedGeomPage,
  type LoadedSubadminLevel,
  loadSubadminLevelAsync,
  resolveNeededPagesAsync,
  resolveSubadminCitationsCached,
} from './atlas_subadmin_store.ts'

export { clearStateNameBufCache, type MatchedSubadminSnapshot }

interface Adm0QuerySlice {
  delta_bytes: number
  entries: Adm0PackedEntry[]
  meta_json_buf: Buffer
  polys: number
  rings: number
  str_bytes: number
  verts: number
}

export interface SubadminBinaryQueryInput {
  adm0Features?: HistoricalBorderFeature[]
  adm0Provider?: () => Promise<HistoricalBorderFeature[]> | HistoricalBorderFeature[]
  adm0SourceMtime?: number
  bbox?: [number, number, number, number]
  dataset: string
  dateObj: UfDateObject
  getStateById?: (arg0_sid: number) => any
  minZoomAdm0?: number
  minZoomAdm1?: number
  minZoomAdm2?: number
  minZoomAdm3?: number
  signal?: AbortSignal
  ts: number
  zoom: number
}

let EMPTY_BUF = Buffer.alloc(0)
let EMPTY_ADM0_SLICE: Adm0QuerySlice = {
  delta_bytes: 0,
  entries: [],
  meta_json_buf: EMPTY_BUF,
  polys: 0,
  rings: 0,
  str_bytes: 0,
  verts: 0,
}

/**
 * Resolves which subadmin level names and max feature limits apply to a query dataset + zoom.
 */
function resolveRequestedLevelSpec (arg0_opts: {
  bbox?: [number, number, number, number]
  dataset: string
  minZoomAdm0?: number
  minZoomAdm1?: number
  minZoomAdm2?: number
  minZoomAdm3?: number
  zoom?: number
}): {
  include_adm0: boolean
  level_names: Array<'adm1' | 'adm2' | 'adm3'>
  lod_idx: 0 | 1 | 2
  max_per_level: number[]
} {
  let ds = String(arg0_opts.dataset || '').toLowerCase()
  let zoom = arg0_opts.zoom ?? 2
  let lod_idx: 0 | 1 | 2 = zoom >= 7 ? 2 : (zoom >= 4 ? 1 : 0)
  let level_names: Array<'adm1' | 'adm2' | 'adm3'> = []
  let max_per_level: number[] = []
  let include_adm0 = false

  let pushLevel = (arg0_lvl_name: 'adm1' | 'adm2' | 'adm3') => {
    let max_f = (arg0_lvl_name === 'adm3' && !arg0_opts.bbox) ? 4500 : 12000
    level_names.push(arg0_lvl_name)
    max_per_level.push(max_f)
  }

  if (ds === 'adm1_borders') {
    pushLevel('adm1')
  } else if (ds === 'adm2_borders') {
    pushLevel('adm2')
  } else if (ds === 'adm3_borders') {
    pushLevel('adm3')
  } else if (ds === 'adm_unified_borders' || ds === 'subadmin_borders') {
    if (zoom >= (arg0_opts.minZoomAdm0 ?? 0)) include_adm0 = true
    if (zoom >= (arg0_opts.minZoomAdm1 ?? 0)) pushLevel('adm1')
    if (zoom >= (arg0_opts.minZoomAdm2 ?? 3.5)) pushLevel('adm2')
    if (zoom >= (arg0_opts.minZoomAdm3 ?? 6.0)) pushLevel('adm3')
  }

  return { include_adm0, level_names, lod_idx, max_per_level }
}

/**
 * Slices an already-packed `Adm0PrepackedYear` by viewport bbox for a target LOD.
 */
function buildAdm0QuerySlice (
  arg0_pack: Adm0PrepackedYear | undefined,
  arg1_lod: 0 | 1 | 2,
  arg2_bbox?: [number, number, number, number]
): Adm0QuerySlice {
  if (!arg0_pack || arg0_pack.entries.length === 0)
    return EMPTY_ADM0_SLICE

  let entries: Adm0PackedEntry[] = []
  let matched_meta_bufs: Buffer[] = []
  let all_matched = true
  let meta_bytes_total = 0
  let polys = 0
  let rings = 0
  let verts = 0
  let delta_bytes = 0
  let str_bytes = 0
  let bb = arg2_bbox

  for (let i = 0; i < arg0_pack.entries.length; i++) {
    let e = arg0_pack.entries[i]
    if (bb) {
      if (e.bbox[2] < bb[0] || e.bbox[0] > bb[2] || e.bbox[3] < bb[1] || e.bbox[1] > bb[3]) {
        all_matched = false
        continue
      }
    }
    let g = e.lods[arg1_lod]
    entries.push(e)
    matched_meta_bufs.push(e.meta_json_buf)
    meta_bytes_total += e.meta_json_buf.length
    polys += g.poly_ring_counts.length
    rings += g.ring_vert_counts.length
    verts += g.vert_count
    delta_bytes += g.delta_buf.length
    str_bytes += e.str_bufs[0].length + e.str_bufs[1].length
  }

  let meta_json_buf: Buffer = EMPTY_BUF
  if (entries.length > 0) {
    if (all_matched && arg0_pack.full_meta_json) {
      meta_json_buf = arg0_pack.full_meta_json
    } else {
      let sep = matched_meta_bufs.length - 1
      let buf = Buffer.allocUnsafe(2 + sep + meta_bytes_total)
      let c = 0
      buf[c++] = 91 //'['
      for (let i = 0; i < matched_meta_bufs.length; i++) {
        if (i > 0)
          buf[c++] = 44 //','
        matched_meta_bufs[i].copy(buf, c)
        c += matched_meta_bufs[i].length
      }
      buf[c++] = 93 //']'
      meta_json_buf = buf
    }
  }

  return { delta_bytes, entries, meta_json_buf, polys, rings, str_bytes, verts }
}

/**
 * Ensures requested subadmin levels are loaded asynchronously (instant synchronous hit when warm).
 */
async function ensureSubadminLevelsAsync (
  arg0_names: Array<'adm1' | 'adm2' | 'adm3'>,
  arg1_max_per_level: number[]
): Promise<{ levels: LoadedSubadminLevel[]; max_per_level: number[] }> {
  let cached: Array<LoadedSubadminLevel | undefined> = new Array(arg0_names.length)
  let missing_indices: number[] = []
  for (let i = 0; i < arg0_names.length; i++) {
    let hit = getLoadedSubadminLevel(arg0_names[i])
    if (hit)
      cached[i] = hit
    else
      missing_indices.push(i)
  }

  if (missing_indices.length > 0) {
    let loaded_arr = await Promise.all(missing_indices.map((arg0_idx) => loadSubadminLevelAsync(arg0_names[arg0_idx])))
    for (let i = 0; i < missing_indices.length; i++)
      cached[missing_indices[i]] = loaded_arr[i] ?? undefined
  }

  let levels: LoadedSubadminLevel[] = []
  let max_per_level: number[] = []
  for (let i = 0; i < cached.length; i++) {
    if (cached[i]) {
      levels.push(cached[i]!)
      max_per_level.push(arg1_max_per_level[i])
    }
  }
  return { levels, max_per_level }
}

/**
 * Packs a DVSB v2 binary wire Buffer directly from loaded pages and match arrays.
 */
function assembleDvsbV2Buffer (
  arg0_levels: LoadedSubadminLevel[],
  arg1_lod: 0 | 1 | 2,
  arg2_date_obj: UfDateObject,
  arg3_ts: number,
  arg4_include_adm0: boolean,
  arg5_adm0: Adm0QuerySlice,
  arg6_snap: MatchedSubadminSnapshot,
  arg7_page_maps?: Map<number, LoadedGeomPage>[]
): Buffer {
  let f_cnt = arg6_snap.f_cnt
  let lod_idx = arg1_lod
  let sub_polys = 0
  let sub_rings = 0
  let sub_verts = 0
  let sub_delta_bytes = 0
  let tier_poly_cnts: [number, number, number, number] = [arg5_adm0.polys, 0, 0, 0]
  let tier_ring_cnts: [number, number, number, number] = [arg5_adm0.rings, 0, 0, 0]
  let tier_vert_cnts: [number, number, number, number] = [arg5_adm0.verts, 0, 0, 0]

  for (let i = 0; i < f_cnt; i++) {
    let lvl = arg0_levels[arg6_snap.lvl_idx[i]]
    let gid = arg6_snap.geom_id[i]
    let arch = lvl.geom_archives[lod_idx]
    let pc = arch.geom_poly_count[gid]
    let rc = arch.geom_ring_count[gid]
    let vc = arch.geom_vert_count[gid]
    let adm = lvl.adm_num
    sub_polys += pc
    sub_rings += rc
    sub_verts += vc
    sub_delta_bytes += arch.geom_delta_bytes[gid]
    tier_poly_cnts[adm] += pc
    tier_ring_cnts[adm] += rc
    tier_vert_cnts[adm] += vc
  }

  let adm0_cnt = arg5_adm0.entries.length
  let total_feats = adm0_cnt + f_cnt
  let total_polys = arg5_adm0.polys + sub_polys
  let total_rings = arg5_adm0.rings + sub_rings
  let total_verts = arg5_adm0.verts + sub_verts
  let pos_delta_bytes = arg5_adm0.delta_bytes + sub_delta_bytes
  let aligned_delta_bytes = (pos_delta_bytes + 3) & ~3
  let total_str_bytes = arg5_adm0.str_bytes + arg6_snap.total_str_bytes
  let tier_feat_cnts: [number, number, number, number] = [
    adm0_cnt,
    arg6_snap.tier_feat_cnts[1],
    arg6_snap.tier_feat_cnts[2],
    arg6_snap.tier_feat_cnts[3],
  ]

  let poly_ring_bytes = (total_polys + 1) * 4
  let ring_vert_bytes = (total_rings + 1) * 4
  let feat_poly_bytes = (total_feats + 1) * 4
  let bbox_bytes = total_feats * 16
  let adm_bytes = (total_feats + 3) & ~3
  let state_bytes = total_feats * 4
  let start_y_bytes = (total_feats * 2 + 3) & ~3
  let end_y_bytes = (total_feats * 2 + 3) & ~3
  let rgba_bytes = total_feats * 4
  let str_off_bytes = (total_feats * 4 + 1) * 4
  let aligned_str_bytes = (total_str_bytes + 3) & ~3
  let adm0_meta_len = arg5_adm0.meta_json_buf.length
  let aligned_adm0_bytes = (adm0_meta_len + 3) & ~3

  let total_wire =
    DVSB_HEADER_BYTES + aligned_delta_bytes + poly_ring_bytes + ring_vert_bytes +
    feat_poly_bytes + bbox_bytes + adm_bytes + state_bytes + start_y_bytes +
    end_y_bytes + rgba_bytes + str_off_bytes + aligned_str_bytes + aligned_adm0_bytes

  let out = Buffer.allocUnsafeSlow(total_wire)
  out.writeUInt32LE(DVSB_MAGIC, 0)
  out.writeUInt32LE(DVSB_VERSION, 4)
  out.writeUInt32LE(lod_idx, 8)
  out.writeInt32LE(arg2_date_obj.year, 12)
  out.writeInt32LE(arg2_date_obj.month, 16)
  out.writeInt32LE(arg2_date_obj.day, 20)
  out.writeDoubleLE(arg3_ts, 24)
  out.writeDoubleLE(arg4_include_adm0 ? arg3_ts : arg6_snap.valid_from_ts, 32)
  out.writeDoubleLE(arg4_include_adm0 ? (arg3_ts + 1) : arg6_snap.valid_until_ts, 40)
  out.writeInt32LE(-3500, 48)
  out.writeInt32LE(2026, 52)
  out.writeUInt32LE(total_feats, 56)
  out.writeUInt32LE(total_polys, 60)
  out.writeUInt32LE(total_rings, 64)
  out.writeUInt32LE(total_verts, 68)
  for (let t = 0; t < 4; t++) {
    out.writeUInt32LE(tier_feat_cnts[t], 72 + t * 4)
    out.writeUInt32LE(tier_poly_cnts[t], 88 + t * 4)
    out.writeUInt32LE(tier_ring_cnts[t], 104 + t * 4)
    out.writeUInt32LE(tier_vert_cnts[t], 120 + t * 4)
  }
  out.writeUInt32LE(total_str_bytes, 136)
  out.writeUInt32LE(adm0_meta_len, 140)
  out.writeUInt32LE(pos_delta_bytes, 144)
  out.writeUInt32LE(0, 148)

  let off = DVSB_HEADER_BYTES
  let ab = out.buffer
  let bo = out.byteOffset
  let delta_byte_start = off
  if (aligned_delta_bytes > pos_delta_bytes)
    out.fill(0, delta_byte_start + pos_delta_bytes, delta_byte_start + aligned_delta_bytes)
  off += aligned_delta_bytes

  let poly_ring = new Uint32Array(ab, bo + off, total_polys + 1); off += poly_ring_bytes
  let ring_vert = new Uint32Array(ab, bo + off, total_rings + 1); off += ring_vert_bytes
  let feat_poly = new Uint32Array(ab, bo + off, total_feats + 1); off += feat_poly_bytes
  let bboxes = new Float32Array(ab, bo + off, total_feats * 4); off += bbox_bytes
  let adms = new Uint8Array(ab, bo + off, total_feats)
  if (adm_bytes > total_feats)
    out.fill(0, off + total_feats, off + adm_bytes)
  off += adm_bytes

  let states = new Int32Array(ab, bo + off, total_feats); off += state_bytes
  let start_ys = new Int16Array(ab, bo + off, total_feats)
  if (start_y_bytes > total_feats * 2)
    out.fill(0, off + total_feats * 2, off + start_y_bytes)
  off += start_y_bytes

  let end_ys = new Int16Array(ab, bo + off, total_feats)
  if (end_y_bytes > total_feats * 2)
    out.fill(0, off + total_feats * 2, off + end_y_bytes)
  off += end_y_bytes

  let rgbas = new Uint32Array(ab, bo + off, total_feats); off += rgba_bytes
  let str_offs = new Uint32Array(ab, bo + off, total_feats * 4 + 1); off += str_off_bytes
  let str_cursor = off
  if (aligned_str_bytes > total_str_bytes)
    out.fill(0, str_cursor + total_str_bytes, str_cursor + aligned_str_bytes)
  off += aligned_str_bytes

  if (adm0_meta_len > 0)
    arg5_adm0.meta_json_buf.copy(out, off)
  if (aligned_adm0_bytes > adm0_meta_len)
    out.fill(0, off + adm0_meta_len, off + aligned_adm0_bytes)

  let f_cursor = 0
  let p_cursor = 0
  let r_cursor = 0
  let v_cursor = 0
  let delta_byte_cursor = 0
  let so_cursor = 0
  let sb_rel = 0

  let copyBufFast = (arg0_src: Buffer, arg1_s: number, arg2_e: number) => {
    let len = arg2_e - arg1_s
    if (len <= 0)
      return
    if (len <= 64) {
      for (let k = arg1_s; k < arg2_e; k++)
        out[str_cursor + sb_rel++] = arg0_src[k]
    } else {
      arg0_src.copy(out, str_cursor + sb_rel, arg1_s, arg2_e)
      sb_rel += len
    }
  }

  for (let i = 0; i < adm0_cnt; i++) {
    let e = arg5_adm0.entries[i]
    let g = e.lods[lod_idx]
    let f_i = f_cursor++
    feat_poly[f_i] = p_cursor
    bboxes[f_i * 4 + 0] = e.bbox[0]
    bboxes[f_i * 4 + 1] = e.bbox[1]
    bboxes[f_i * 4 + 2] = e.bbox[2]
    bboxes[f_i * 4 + 3] = e.bbox[3]
    adms[f_i] = 0
    states[f_i] = -1
    start_ys[f_i] = Math.max(-32768, Math.min(32767, e.start_year))
    end_ys[f_i] = Math.max(-32768, Math.min(32767, e.end_year))
    rgbas[f_i] = e.rgba

    if (g.delta_buf.length > 0) {
      g.delta_buf.copy(out, delta_byte_start + delta_byte_cursor)
      delta_byte_cursor += g.delta_buf.length
    }

    for (let p = 0; p < g.poly_ring_counts.length; p++) {
      poly_ring[p_cursor++] = r_cursor
      r_cursor += g.poly_ring_counts[p]
    }
    let r_start = r_cursor - g.ring_vert_counts.length
    for (let r = 0; r < g.ring_vert_counts.length; r++) {
      ring_vert[r_start + r] = v_cursor
      v_cursor += g.ring_vert_counts[r]
    }

    for (let slot = 0; slot < 4; slot++) {
      str_offs[so_cursor++] = sb_rel
      copyBufFast(e.str_bufs[slot], 0, e.str_bufs[slot].length)
    }
  }

  let s_lvl_idx = arg6_snap.lvl_idx
  let s_ent_idx = arg6_snap.ent_idx
  let s_kf_idx = arg6_snap.kf_idx
  let s_geom_id = arg6_snap.geom_id
  let s_adm = arg6_snap.adm
  let s_state_id = arg6_snap.state_id
  let s_start_y = arg6_snap.start_y
  let s_end_y = arg6_snap.end_y
  let s_rgba = arg6_snap.fill_rgba
  let s_pstate = arg6_snap.pstate_buf

  for (let i = 0; i < f_cnt; i++) {
    let li = s_lvl_idx[i]
    let lvl = arg0_levels[li]
    let eidx = s_ent_idx[i]
    let kidx = s_kf_idx[i]
    let gid = s_geom_id[i]
    let arch = lvl.geom_archives[lod_idx]
    let pid = arch.geom_page_id[gid]
    let page = arg7_page_maps ? (arg7_page_maps[li].get(pid) || arch.loaded_pages[pid]!) : arch.loaded_pages[pid]!
    let word_off = arch.geom_page_off[gid] >>> 2
    let pc = arch.geom_poly_count[gid]
    let rc = arch.geom_ring_count[gid]
    let d_bytes = arch.geom_delta_bytes[gid]

    let f_i = f_cursor++
    feat_poly[f_i] = p_cursor
    let gb4 = gid * 4
    bboxes[f_i * 4 + 0] = arch.geom_bbox[gb4 + 0]
    bboxes[f_i * 4 + 1] = arch.geom_bbox[gb4 + 1]
    bboxes[f_i * 4 + 2] = arch.geom_bbox[gb4 + 2]
    bboxes[f_i * 4 + 3] = arch.geom_bbox[gb4 + 3]
    adms[f_i] = s_adm[i]
    states[f_i] = s_state_id[i]
    start_ys[f_i] = Math.max(-32768, Math.min(32767, s_start_y[i]))
    end_ys[f_i] = Math.max(-32768, Math.min(32767, s_end_y[i]))
    rgbas[f_i] = s_rgba[i]

    let page_u32 = page.u32
    if (pc === 1) {
      poly_ring[p_cursor++] = r_cursor
      r_cursor += page_u32[word_off]
    } else {
      for (let p = 0; p < pc; p++) {
        poly_ring[p_cursor++] = r_cursor
        r_cursor += page_u32[word_off + p]
      }
    }

    let r_arr_word = word_off + pc
    let r_start = r_cursor - rc
    if (rc === 1) {
      ring_vert[r_start] = v_cursor
      v_cursor += page_u32[r_arr_word]
    } else {
      for (let r = 0; r < rc; r++) {
        ring_vert[r_start + r] = v_cursor
        v_cursor += page_u32[r_arr_word + r]
      }
    }

    if (d_bytes > 0) {
      let src_byte_start = (r_arr_word + rc) << 2
      if (d_bytes <= 64) {
        let pb = page.buf
        for (let k = 0; k < d_bytes; k++)
          out[delta_byte_start + delta_byte_cursor + k] = pb[src_byte_start + k]
      } else {
        page.buf.copy(out, delta_byte_start + delta_byte_cursor, src_byte_start, src_byte_start + d_bytes)
      }
      delta_byte_cursor += d_bytes
    }

    let src_str_buf = lvl.str_bytes
    let src_str_offs = lvl.str_offsets
    let id_si = lvl.ent_id_str_idx[eidx]
    let n_si = lvl.kf_name_str_idx[kidx]
    let en_si = lvl.kf_endonym_str_idx[kidx]
    let pstate_buf = s_pstate[i]

    str_offs[so_cursor++] = sb_rel
    copyBufFast(src_str_buf, src_str_offs[id_si], src_str_offs[id_si + 1])

    str_offs[so_cursor++] = sb_rel
    copyBufFast(src_str_buf, src_str_offs[n_si], src_str_offs[n_si + 1])

    str_offs[so_cursor++] = sb_rel
    copyBufFast(src_str_buf, src_str_offs[en_si], src_str_offs[en_si + 1])

    str_offs[so_cursor++] = sb_rel
    copyBufFast(pstate_buf, 0, pstate_buf.length)
  }

  feat_poly[total_feats] = p_cursor
  poly_ring[total_polys] = r_cursor
  ring_vert[total_rings] = v_cursor
  str_offs[so_cursor] = sb_rel

  return out
}

/**
 * Synchronous warm fast path returning a packed DVSB v2 Buffer with zero Promises/awaits when all
 * requested levels, optional ADM0 pack, and geometry pages are already loaded in RAM; returns `null` otherwise.
 *
 * @param {SubadminBinaryQueryInput} arg0_opts
 *
 * @returns {Buffer | null}
 */
export function tryQuerySubadminBinaryV2Sync (arg0_opts: SubadminBinaryQueryInput): Buffer | null {
  let opts = arg0_opts
  let { include_adm0, level_names, lod_idx, max_per_level: raw_max } = resolveRequestedLevelSpec(opts)
  let levels: LoadedSubadminLevel[] = []
  let max_per_level: number[] = []
  for (let i = 0; i < level_names.length; i++) {
    let hit = getLoadedSubadminLevel(level_names[i])
    if (!hit)
      return null
    levels.push(hit)
    max_per_level.push(raw_max[i])
  }

  let adm0_slice = EMPTY_ADM0_SLICE
  if (include_adm0) {
    let adm0_key = `${opts.dateObj.year}-${opts.dateObj.month}-${opts.dateObj.day}`
    let adm0_pack = getCachedAdm0Pack(adm0_key)
    if (!adm0_pack)
      return null
    adm0_slice = buildAdm0QuerySlice(adm0_pack, lod_idx, opts.bbox)
  }

  let match_summary = matchSubadminEntitiesIntoScratch(levels, opts.ts, opts.bbox, max_per_level, opts.getStateById)
  if (!hasAllMatchedPagesLoaded(levels, lod_idx, match_summary.f_cnt))
    return null

  return assembleDvsbV2Buffer(
    levels,
    lod_idx,
    opts.dateObj,
    opts.ts,
    include_adm0,
    adm0_slice,
    wrapScratchView(match_summary)
  )
}

/**
 * Executes a zero-JSON DVSB v2 binary query across requested subadmin levels and optional ADM0 features.
 * Uses a zero-await synchronous fast path when all needed levels, ADM0 pack, and geometry pages are warm.
 *
 * @param {SubadminBinaryQueryInput} arg0_opts
 *
 * @returns {Promise<Buffer>}
 */
export async function querySubadminBinaryV2Async (arg0_opts: SubadminBinaryQueryInput): Promise<Buffer> {
  let opts = arg0_opts
  let ts = opts.ts
  let { include_adm0, level_names, lod_idx, max_per_level: raw_max } = resolveRequestedLevelSpec(opts)
  let { levels: levels_to_query, max_per_level } = await ensureSubadminLevelsAsync(level_names, raw_max)

  let adm0_slice = EMPTY_ADM0_SLICE
  if (include_adm0) {
    let adm0_key = `${opts.dateObj.year}-${opts.dateObj.month}-${opts.dateObj.day}`
    let adm0_pack = getCachedAdm0Pack(adm0_key)
    if (!adm0_pack) {
      let provider = opts.adm0Provider || (opts.adm0Features ? (() => opts.adm0Features!) : undefined)
      if (provider)
        adm0_pack = await getOrBuildAdm0PackAsync(adm0_key, opts.dateObj, provider, opts.adm0SourceMtime)
    }
    adm0_slice = buildAdm0QuerySlice(adm0_pack, lod_idx, opts.bbox)
  }

  let match_summary = matchSubadminEntitiesIntoScratch(levels_to_query, ts, opts.bbox, max_per_level, opts.getStateById)
  if (hasAllMatchedPagesLoaded(levels_to_query, lod_idx, match_summary.f_cnt)) {
    if (opts.signal?.aborted)
      throw new DOMException('Aborted', 'AbortError')
    return assembleDvsbV2Buffer(
      levels_to_query,
      lod_idx,
      opts.dateObj,
      ts,
      include_adm0,
      adm0_slice,
      wrapScratchView(match_summary)
    )
  }

  let snap = snapshotScratchBatch(match_summary)
  let page_maps = await resolveNeededPagesAsync(levels_to_query, lod_idx, snap.lvl_idx, snap.geom_id, snap.f_cnt, opts.signal)
  if (opts.signal?.aborted)
    throw new DOMException('Aborted', 'AbortError')

  return assembleDvsbV2Buffer(
    levels_to_query,
    lod_idx,
    opts.dateObj,
    ts,
    include_adm0,
    adm0_slice,
    snap,
    page_maps
  )
}

/**
 * Reconstructs GeoJSON features directly from `subadmin_v2` asynchronously (for `.json` route compatibility).
 *
 * @param {SubadminBinaryQueryInput} arg0_opts
 *
 * @returns {Promise<HistoricalBorderFeature[]>}
 */
export async function querySubadminGeoJsonV2Async (arg0_opts: SubadminBinaryQueryInput): Promise<HistoricalBorderFeature[]> {
  let opts = arg0_opts
  let { include_adm0, level_names, lod_idx, max_per_level: raw_max } = resolveRequestedLevelSpec(opts)
  let { levels: levels_to_query, max_per_level } = await ensureSubadminLevelsAsync(level_names, raw_max)
  let out: HistoricalBorderFeature[] = []

  if (include_adm0 && opts.adm0Features) {
    let bb = opts.bbox
    for (let i = 0; i < opts.adm0Features.length; i++) {
      let f = opts.adm0Features[i]
      if (bb && Array.isArray(f.bbox) && f.bbox.length >= 4) {
        if (f.bbox[2] < bb[0] || f.bbox[0] > bb[2] || f.bbox[3] < bb[1] || f.bbox[1] > bb[3])
          continue
      }
      out.push({
        ...f,
        properties: {
          ...f.properties,
          adm_level: 0,
          is_subadmin: false,
        },
      })
    }
  }

  let match_summary = matchSubadminEntitiesIntoScratch(levels_to_query, opts.ts, opts.bbox, max_per_level, opts.getStateById)
  if (match_summary.f_cnt === 0)
    return out

  let snap = snapshotScratchBatch(match_summary)
  let page_maps = await resolveNeededPagesAsync(levels_to_query, lod_idx, snap.lvl_idx, snap.geom_id, snap.f_cnt, opts.signal)
  for (let i = 0; i < snap.f_cnt; i++) {
    let li = snap.lvl_idx[i]
    let lvl = levels_to_query[li]
    let eidx = snap.ent_idx[i]
    let kidx = snap.kf_idx[i]
    let gid = snap.geom_id[i]
    let arch = lvl.geom_archives[lod_idx]
    let pid = arch.geom_page_id[gid]
    let page = page_maps[li].get(pid)!
    let word_off = arch.geom_page_off[gid] >>> 2
    let pc = arch.geom_poly_count[gid]
    let rc = arch.geom_ring_count[gid]
    let vc = arch.geom_vert_count[gid]
    let d_bytes = arch.geom_delta_bytes[gid]

    let r_word = word_off + pc
    let v_i16_start = (r_word + rc) << 1
    let delta_i16 = page.i16.subarray(v_i16_start, v_i16_start + (d_bytes >>> 1))
    let decoded_verts = decodeDeltaInt16ToFloat32(delta_i16, vc)
    let v_cursor = 0

    let polys: number[][][][] = new Array(pc)
    for (let p = 0; p < pc; p++) {
      let num_rings = page.u32[word_off + p]
      let rings: number[][][] = new Array(num_rings)
      for (let r = 0; r < num_rings; r++) {
        let nv = page.u32[r_word++]
        let ring: number[][] = new Array(nv)
        for (let v = 0; v < nv; v++) {
          ring[v] = [decoded_verts[v_cursor++], decoded_verts[v_cursor++]]
        }
        rings[r] = ring
      }
      polys[p] = rings
    }

    let geometry: { coordinates: any; type: 'Polygon' | 'MultiPolygon' } = (pc === 1)
      ? { coordinates: polys[0] || [], type: 'Polygon' }
      : { coordinates: polys, type: 'MultiPolygon' }

    let id_si = lvl.ent_id_str_idx[eidx]
    let eid = lvl.str_bytes.toString('utf8', lvl.str_offsets[id_si], lvl.str_offsets[id_si + 1])
    let s_name_idx = lvl.kf_name_str_idx[kidx]
    let s_endo_idx = lvl.kf_endonym_str_idx[kidx]
    let s_src_idx = lvl.kf_source_str_idx[kidx]
    let name = lvl.str_bytes.toString('utf8', lvl.str_offsets[s_name_idx], lvl.str_offsets[s_name_idx + 1]) || eid
    let endonym = lvl.str_bytes.toString('utf8', lvl.str_offsets[s_endo_idx], lvl.str_offsets[s_endo_idx + 1])
    let src_str = lvl.str_bytes.toString('utf8', lvl.str_offsets[s_src_idx], lvl.str_offsets[s_src_idx + 1])
    let st_id = lvl.kf_state_id[kidx] >= 0 ? lvl.kf_state_id[kidx] : undefined
    let parent_st = (st_id !== undefined && opts.getStateById) ? opts.getStateById(st_id) : null
    let start_d = UfDate.convertTimestampToDate(lvl.ent_start_ts[eidx])
    let end_ts = lvl.ent_end_ts[eidx]
    let end_d = end_ts < 999999999990 ? UfDate.convertTimestampToDate(end_ts) : null

    out.push({
      bbox: [
        arch.geom_bbox[gid * 4 + 0],
        arch.geom_bbox[gid * 4 + 1],
        arch.geom_bbox[gid * 4 + 2],
        arch.geom_bbox[gid * 4 + 3],
      ],
      geometry,
      id: eid,
      properties: {
        _sanitized: true,
        adm_level: lvl.adm_num,
        endDate: end_d ? UfDate.formatDate(end_d) : 'Present',
        endYear: end_d ? end_d.year : 2026,
        endonym: endonym || undefined,
        id: eid,
        is_subadmin: true,
        name,
        parent_state_name: parent_st?.name || undefined,
        resolved_sources: resolveSubadminCitationsCached(src_str),
        source: src_str || undefined,
        startDate: UfDate.formatDate(start_d),
        startYear: start_d.year,
        state_id: st_id,
      },
      type: 'Feature',
    })
  }
  return out
}
