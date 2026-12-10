import {
  decodeDeltaInt16ToFloat32,
  DVSB_HEADER_BYTES,
  DVSB_MAGIC,
  DVSB_VERSION,
} from '../framework/atlas/dvsb_format.ts'
import { UfDate, type UfDateObject } from '../framework/utils/uf_date.ts'
import {
  type Adm0PackedEntry,
  getCachedAdm0Pack,
  getOrBuildAdm0PackAsync,
} from './atlas_adm0_pack.ts'
import type { HistoricalBorderFeature } from './atlas_naissance_loader.ts'
import {
  getEntityEndYear,
  getEntityStartYear,
  getLoadedSubadminLevel,
  type LoadedGeomPage,
  type LoadedSubadminLevel,
  loadSubadminLevelAsync,
  registerSubadminStoreClearer,
  resolveNeededPagesAsync,
  resolveSubadminCitationsCached,
} from './atlas_subadmin_store.ts'

export interface MatchedSubadminSnapshot {
  adm: Uint8Array
  end_y: Int32Array
  ent_idx: Uint32Array
  f_cnt: number
  fill_rgba: Uint32Array
  geom_id: Uint32Array
  kf_idx: Uint32Array
  lvl_idx: Uint8Array
  pstate_buf: Buffer[]
  start_y: Int32Array
  state_id: Int32Array
  tier_feat_cnts: [number, number, number, number]
  total_str_bytes: number
  valid_from_ts: number
  valid_until_ts: number
}

let EMPTY_BUF = Buffer.alloc(0)
let FAST_STATE_CAP = 16384
let SCRATCH_CAP = 32768
let gen_counter = 1

let scratch_adm = new Uint8Array(SCRATCH_CAP)
let scratch_end_y = new Int32Array(SCRATCH_CAP)
let scratch_ent_idx = new Uint32Array(SCRATCH_CAP)
let scratch_fill_rgba = new Uint32Array(SCRATCH_CAP)
let scratch_geom_id = new Uint32Array(SCRATCH_CAP)
let scratch_kf_idx = new Uint32Array(SCRATCH_CAP)
let scratch_lvl_idx = new Uint8Array(SCRATCH_CAP)
let scratch_pstate_buf: Buffer[] = new Array(SCRATCH_CAP).fill(EMPTY_BUF)
let scratch_start_y = new Int32Array(SCRATCH_CAP)
let scratch_state_id = new Int32Array(SCRATCH_CAP)

let state_name_fast_arr: Array<Buffer | undefined> = new Array(FAST_STATE_CAP)
let state_name_overflow_map = new Map<number, Buffer>()

/**
 * Clears cached parent-state UTF-8 lookup buffers.
 *
 * @returns {void}
 */
export function clearStateNameBufCache (): void {
  state_name_fast_arr = new Array(FAST_STATE_CAP)
  state_name_overflow_map.clear()
}

registerSubadminStoreClearer(() => {
  clearStateNameBufCache()
})

/**
 * Ensures module scratch arrays can hold at least `arg0_needed` items before matching.
 */
function ensureScratchCapacity (arg0_needed: number): void {
  if (arg0_needed < SCRATCH_CAP)
    return
  let next_cap = SCRATCH_CAP
  while (next_cap <= arg0_needed)
    next_cap *= 2
  let growU8 = (arg0_src: Uint8Array) => { let dst = new Uint8Array(next_cap); dst.set(arg0_src); return dst }
  let growU32 = (arg0_src: Uint32Array) => { let dst = new Uint32Array(next_cap); dst.set(arg0_src); return dst }
  let growI32 = (arg0_src: Int32Array) => { let dst = new Int32Array(next_cap); dst.set(arg0_src); return dst }
  scratch_adm = growU8(scratch_adm)
  scratch_end_y = growI32(scratch_end_y)
  scratch_ent_idx = growU32(scratch_ent_idx)
  scratch_fill_rgba = growU32(scratch_fill_rgba)
  scratch_geom_id = growU32(scratch_geom_id)
  scratch_kf_idx = growU32(scratch_kf_idx)
  scratch_lvl_idx = growU8(scratch_lvl_idx)
  scratch_start_y = growI32(scratch_start_y)
  scratch_state_id = growI32(scratch_state_id)
  let next_pbufs: Buffer[] = new Array(next_cap).fill(EMPTY_BUF)
  for (let i = 0; i < SCRATCH_CAP; i++)
    next_pbufs[i] = scratch_pstate_buf[i]
  scratch_pstate_buf = next_pbufs
  SCRATCH_CAP = next_cap
}

/**
 * Resolves cached UTF-8 Buffer for a parent `state_id` name with O(1) array fast path.
 */
function getParentStateNameBuf (
  arg0_state_id: number,
  arg1_get_state_by_id?: (arg0_sid: number) => any
): Buffer {
  if (arg0_state_id < 0 || !arg1_get_state_by_id)
    return EMPTY_BUF
  if (arg0_state_id < FAST_STATE_CAP) {
    let hit = state_name_fast_arr[arg0_state_id]
    if (hit !== undefined)
      return hit
    let st = arg1_get_state_by_id(arg0_state_id)
    let buf = (st && st.name) ? Buffer.from(String(st.name), 'utf8') : EMPTY_BUF
    state_name_fast_arr[arg0_state_id] = buf
    return buf
  }
  let overflow = state_name_overflow_map.get(arg0_state_id)
  if (overflow !== undefined)
    return overflow
  let st = arg1_get_state_by_id(arg0_state_id)
  let buf = (st && st.name) ? Buffer.from(String(st.name), 'utf8') : EMPTY_BUF
  state_name_overflow_map.set(arg0_state_id, buf)
  return buf
}

/**
 * Runs spatial + temporal entity matching directly into module scratch arrays (zero allocation on warm path).
 * Callers must either finish synchronous consumption immediately or snapshot via `snapshotScratchBatch()`.
 */
function matchSubadminEntitiesIntoScratch (
  arg0_levels: LoadedSubadminLevel[],
  arg1_ts: number,
  arg2_bbox: [number, number, number, number] | undefined,
  arg3_max_per_level: number[],
  arg4_get_state_by_id?: (arg0_sid: number) => any
): {
  f_cnt: number
  tier_feat_cnts: [number, number, number, number]
  total_str_bytes: number
  valid_from_ts: number
  valid_until_ts: number
} {
  let bb = arg2_bbox || [-180, -90, 180, 90]
  let b_min_x = bb[0]
  let b_min_y = bb[1]
  let b_max_x = bb[2]
  let b_max_y = bb[3]
  let is_full_globe = (b_min_x <= -179 && b_max_x >= 179 && b_min_y <= -89 && b_max_y >= 89)

  let any_capped = false
  let f_cnt = 0
  let total_str_bytes = 0
  let valid_from = -1e15
  let valid_until = 1e15
  let tier_feat_cnts: [number, number, number, number] = [0, 0, 0, 0]

  for (let li = 0; li < arg0_levels.length; li++) {
    let lvl = arg0_levels[li]
    let max_f = arg3_max_per_level[li]
    let gen = ++gen_counter
    let count_this_lvl = 0
    let str_offs = lvl.str_offsets
    let ent_bbox = lvl.ent_bbox
    let ent_start = lvl.ent_start_ts
    let ent_end = lvl.ent_end_ts
    let ent_kf_s = lvl.ent_kf_start
    let kf_s_arr = lvl.kf_start_ts
    let kf_e_arr = lvl.kf_end_ts
    let kf_g_arr = lvl.kf_geom_idx
    let kf_n_arr = lvl.kf_name_str_idx
    let kf_en_arr = lvl.kf_endonym_str_idx
    let kf_st_arr = lvl.kf_state_id
    let kf_rgb_arr = lvl.kf_fill_rgba
    let seen = lvl.seen_gen
    ensureScratchCapacity(f_cnt + max_f + 8)

    let recordMatch = function (arg0_eidx: number, arg1_active_k: number, arg2_gid: number) {
      let state_id = kf_st_arr[arg1_active_k]
      let pstate_buf = getParentStateNameBuf(state_id, arg4_get_state_by_id)
      let n_idx = kf_n_arr[arg1_active_k]
      let e_idx = kf_en_arr[arg1_active_k]

      total_str_bytes +=
        (str_offs[lvl.ent_id_str_idx[arg0_eidx] + 1] - str_offs[lvl.ent_id_str_idx[arg0_eidx]]) +
        (str_offs[n_idx + 1] - str_offs[n_idx]) +
        (str_offs[e_idx + 1] - str_offs[e_idx]) +
        pstate_buf.length

      let ks = kf_s_arr[arg1_active_k]
      let ke = kf_e_arr[arg1_active_k]
      if (ks > valid_from) valid_from = ks
      if (ke < valid_until) valid_until = ke

      scratch_lvl_idx[f_cnt] = li
      scratch_ent_idx[f_cnt] = arg0_eidx
      scratch_kf_idx[f_cnt] = arg1_active_k
      scratch_geom_id[f_cnt] = arg2_gid
      scratch_adm[f_cnt] = lvl.adm_num
      scratch_state_id[f_cnt] = state_id
      scratch_fill_rgba[f_cnt] = kf_rgb_arr[arg1_active_k]
      scratch_start_y[f_cnt] = getEntityStartYear(lvl, arg0_eidx)
      scratch_end_y[f_cnt] = getEntityEndYear(lvl, arg0_eidx)
      scratch_pstate_buf[f_cnt] = pstate_buf
      f_cnt++
      count_this_lvl++
      tier_feat_cnts[lvl.adm_num]++
    }

    if (is_full_globe) {
      let n_ent = lvl.ent_count
      for (let eidx = 0; eidx < n_ent; eidx++) {
        let s_ts = ent_start[eidx]
        let e_ts = ent_end[eidx]
        if (arg1_ts < s_ts || arg1_ts >= e_ts) {
          if (s_ts > arg1_ts && s_ts < valid_until) valid_until = s_ts
          if (e_ts <= arg1_ts && e_ts > valid_from) valid_from = e_ts
          continue
        }
        if (s_ts > valid_from) valid_from = s_ts
        if (e_ts < valid_until) valid_until = e_ts

        let kf0 = ent_kf_s[eidx]
        let kf1 = ent_kf_s[eidx + 1]
        let active_k = -1
        for (let k = kf1 - 1; k >= kf0; k--) {
          if (kf_s_arr[k] <= arg1_ts) {
            active_k = k
            break
          }
        }
        if (active_k === -1)
          continue
        let gid = kf_g_arr[active_k]
        if (gid < 0)
          continue
        recordMatch(eidx, active_k, gid)
        if (count_this_lvl >= max_f) {
          any_capped = true
          break
        }
      }
    } else {
      let deg = lvl.cell_deg
      let cx0 = Math.max(0, Math.min(lvl.grid_w - 1, Math.floor((b_min_x + 180) / deg)))
      let cx1 = Math.max(0, Math.min(lvl.grid_w - 1, Math.floor((b_max_x + 180) / deg)))
      let cy0 = Math.max(0, Math.min(lvl.grid_h - 1, Math.floor((b_min_y + 90) / deg)))
      let cy1 = Math.max(0, Math.min(lvl.grid_h - 1, Math.floor((b_max_y + 90) / deg)))

      let visitEnt = function (arg0_eidx: number): boolean {
        if (seen[arg0_eidx] === gen)
          return false
        seen[arg0_eidx] = gen

        //Check bbox FIRST so out-of-viewport entities never falsely narrow temporal validity
        let b4 = arg0_eidx * 4
        if (
          ent_bbox[b4 + 2] < b_min_x ||
          ent_bbox[b4 + 0] > b_max_x ||
          ent_bbox[b4 + 3] < b_min_y ||
          ent_bbox[b4 + 1] > b_max_y
        ) {
          return false
        }

        let s_ts = ent_start[arg0_eidx]
        let e_ts = ent_end[arg0_eidx]
        if (arg1_ts < s_ts || arg1_ts >= e_ts) {
          if (s_ts > arg1_ts && s_ts < valid_until) valid_until = s_ts
          if (e_ts <= arg1_ts && e_ts > valid_from) valid_from = e_ts
          return false
        }
        if (s_ts > valid_from) valid_from = s_ts
        if (e_ts < valid_until) valid_until = e_ts

        let kf0 = ent_kf_s[arg0_eidx]
        let kf1 = ent_kf_s[arg0_eidx + 1]
        let active_k = -1
        for (let k = kf1 - 1; k >= kf0; k--) {
          if (kf_s_arr[k] <= arg1_ts) {
            active_k = k
            break
          }
        }
        if (active_k === -1)
          return false
        let gid = kf_g_arr[active_k]
        if (gid < 0)
          return false

        recordMatch(arg0_eidx, active_k, gid)
        if (count_this_lvl >= max_f) {
          any_capped = true
          return true
        }
        return false
      }

      for (let i = 0; i < lvl.large_ent_ids.length; i++) {
        if (visitEnt(lvl.large_ent_ids[i]))
          break
      }
      if (count_this_lvl < max_f) {
        let cell_offs = lvl.cell_offsets
        let cell_ids = lvl.cell_ent_ids
        let gw = lvl.grid_w
        let stopped = false
        for (let cy = cy0; cy <= cy1 && !stopped; cy++) {
          let row_off = cy * gw
          for (let cx = cx0; cx <= cx1; cx++) {
            let cell = row_off + cx
            let c0 = cell_offs[cell]
            let c1 = cell_offs[cell + 1]
            for (let j = c0; j < c1; j++) {
              if (visitEnt(cell_ids[j])) {
                stopped = true
                break
              }
            }
            if (stopped)
              break
          }
        }
      }
    }
  }

  if (any_capped) {
    valid_from = arg1_ts
    valid_until = arg1_ts + 1
  }

  return {
    f_cnt,
    tier_feat_cnts,
    total_str_bytes,
    valid_from_ts: valid_from,
    valid_until_ts: valid_until,
  }
}

/**
 * Snapshots scratch match arrays before an async page-load boundary so concurrent queries stay isolated.
 */
function snapshotScratchBatch (arg0_summary: {
  f_cnt: number
  tier_feat_cnts: [number, number, number, number]
  total_str_bytes: number
  valid_from_ts: number
  valid_until_ts: number
}): MatchedSubadminSnapshot {
  let n = arg0_summary.f_cnt
  return {
    adm: scratch_adm.slice(0, n),
    end_y: scratch_end_y.slice(0, n),
    ent_idx: scratch_ent_idx.slice(0, n),
    f_cnt: n,
    fill_rgba: scratch_fill_rgba.slice(0, n),
    geom_id: scratch_geom_id.slice(0, n),
    kf_idx: scratch_kf_idx.slice(0, n),
    lvl_idx: scratch_lvl_idx.slice(0, n),
    pstate_buf: scratch_pstate_buf.slice(0, n),
    start_y: scratch_start_y.slice(0, n),
    state_id: scratch_state_id.slice(0, n),
    tier_feat_cnts: arg0_summary.tier_feat_cnts,
    total_str_bytes: arg0_summary.total_str_bytes,
    valid_from_ts: arg0_summary.valid_from_ts,
    valid_until_ts: arg0_summary.valid_until_ts,
  }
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
    if (zoom >= (arg0_opts.minZoomAdm0 ?? 0))
      include_adm0 = true
    if (zoom >= (arg0_opts.minZoomAdm1 ?? 0)) pushLevel('adm1')
    if (zoom >= (arg0_opts.minZoomAdm2 ?? 3.5)) pushLevel('adm2')
    if (zoom >= (arg0_opts.minZoomAdm3 ?? 6.0)) pushLevel('adm3')
  }

  return { include_adm0, level_names, lod_idx, max_per_level }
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
  arg0_levels: LoadedSubadminLevel[], arg1_lod: 0 | 1 | 2, arg2_date_obj: UfDateObject, arg3_ts: number,
  arg4_valid_from_ts: number, arg5_valid_until_ts: number, arg6_include_adm0: boolean,
  arg7_adm0_entries: Adm0PackedEntry[], arg8_adm0_meta_json_buf: Buffer,
  arg9_adm0_polys: number, arg10_adm0_rings: number, arg11_adm0_verts: number,
  arg12_adm0_delta_bytes: number, arg13_adm0_str_bytes: number,
  arg14_snap: MatchedSubadminSnapshot, arg15_page_maps?: Map<number, LoadedGeomPage>[]
): Buffer {
  let f_cnt = arg14_snap.f_cnt
  let lod_idx = arg1_lod
  let sub_polys = 0
  let sub_rings = 0
  let sub_verts = 0
  let sub_delta_bytes = 0
  let tier_poly_cnts: [number, number, number, number] = [arg9_adm0_polys, 0, 0, 0]
  let tier_ring_cnts: [number, number, number, number] = [arg10_adm0_rings, 0, 0, 0]
  let tier_vert_cnts: [number, number, number, number] = [arg11_adm0_verts, 0, 0, 0]

  for (let i = 0; i < f_cnt; i++) {
    let lvl = arg0_levels[arg14_snap.lvl_idx[i]]
    let gid = arg14_snap.geom_id[i]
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

  let total_feats = arg7_adm0_entries.length + f_cnt
  let total_polys = arg9_adm0_polys + sub_polys
  let total_rings = arg10_adm0_rings + sub_rings
  let total_verts = arg11_adm0_verts + sub_verts
  let pos_delta_bytes = arg12_adm0_delta_bytes + sub_delta_bytes
  let aligned_delta_bytes = (pos_delta_bytes + 3) & ~3
  let total_str_bytes = arg13_adm0_str_bytes + arg14_snap.total_str_bytes
  let tier_feat_cnts: [number, number, number, number] = [
    arg7_adm0_entries.length,
    arg14_snap.tier_feat_cnts[1],
    arg14_snap.tier_feat_cnts[2],
    arg14_snap.tier_feat_cnts[3],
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
  let aligned_adm0_bytes = (arg8_adm0_meta_json_buf.length + 3) & ~3

  let total_wire =
    DVSB_HEADER_BYTES +
    aligned_delta_bytes +
    poly_ring_bytes +
    ring_vert_bytes +
    feat_poly_bytes +
    bbox_bytes +
    adm_bytes +
    state_bytes +
    start_y_bytes +
    end_y_bytes +
    rgba_bytes +
    str_off_bytes +
    aligned_str_bytes +
    aligned_adm0_bytes

  //Allocate unpooled Buffer (byteOffset === 0, zero full-buffer memset); explicitly zero alignment tail bytes below
  let out = Buffer.allocUnsafeSlow(total_wire)
  out.writeUInt32LE(DVSB_MAGIC, 0)
  out.writeUInt32LE(DVSB_VERSION, 4)
  out.writeUInt32LE(lod_idx, 8)
  out.writeInt32LE(arg2_date_obj.year, 12)
  out.writeInt32LE(arg2_date_obj.month, 16)
  out.writeInt32LE(arg2_date_obj.day, 20)
  out.writeDoubleLE(arg3_ts, 24)
  out.writeDoubleLE(arg6_include_adm0 ? arg3_ts : arg4_valid_from_ts, 32)
  out.writeDoubleLE(arg6_include_adm0 ? (arg3_ts + 1) : arg5_valid_until_ts, 40)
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
  out.writeUInt32LE(arg8_adm0_meta_json_buf.length, 140)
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

  if (arg8_adm0_meta_json_buf.length > 0)
    arg8_adm0_meta_json_buf.copy(out, off)
  if (aligned_adm0_bytes > arg8_adm0_meta_json_buf.length)
    out.fill(0, off + arg8_adm0_meta_json_buf.length, off + aligned_adm0_bytes)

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

  for (let i = 0; i < arg7_adm0_entries.length; i++) {
    let e = arg7_adm0_entries[i]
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

  let s_lvl_idx = arg14_snap.lvl_idx
  let s_ent_idx = arg14_snap.ent_idx
  let s_kf_idx = arg14_snap.kf_idx
  let s_geom_id = arg14_snap.geom_id
  let s_adm = arg14_snap.adm
  let s_state_id = arg14_snap.state_id
  let s_start_y = arg14_snap.start_y
  let s_end_y = arg14_snap.end_y
  let s_rgba = arg14_snap.fill_rgba
  let s_pstate = arg14_snap.pstate_buf

  for (let i = 0; i < f_cnt; i++) {
    let li = s_lvl_idx[i]
    let lvl = arg0_levels[li]
    let eidx = s_ent_idx[i]
    let kidx = s_kf_idx[i]
    let gid = s_geom_id[i]
    let arch = lvl.geom_archives[lod_idx]
    let pid = arch.geom_page_id[gid]
    let page = arg15_page_maps ? (arg15_page_maps[li].get(pid) || arch.loaded_pages[pid]!) : arch.loaded_pages[pid]!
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
 * Executes a zero-JSON DVSB v2 binary query across requested subadmin levels and optional ADM0 features.
 * Uses a zero-await synchronous fast path when all needed levels, ADM0 pack, and geometry pages are warm.
 *
 * @param {object} arg0_opts
 *
 * @returns {Promise<Buffer>}
 */
export async function querySubadminBinaryV2Async (arg0_opts: {
  adm0Features?: HistoricalBorderFeature[]
  adm0Provider?: () => Promise<HistoricalBorderFeature[]> | HistoricalBorderFeature[]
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
}): Promise<Buffer> {
  let opts = arg0_opts
  let ts = opts.ts
  let { include_adm0, level_names, lod_idx, max_per_level: raw_max } = resolveRequestedLevelSpec(opts)
  let { levels: levels_to_query, max_per_level } = await ensureSubadminLevelsAsync(level_names, raw_max)

  let adm0_entries: Adm0PackedEntry[] = []
  let adm0_meta_json_buf: Buffer = EMPTY_BUF
  let adm0_polys = 0
  let adm0_rings = 0
  let adm0_verts = 0
  let adm0_delta_bytes = 0
  let adm0_str_bytes = 0

  if (include_adm0) {
    let adm0_key = `${opts.dateObj.year}-${opts.dateObj.month}-${opts.dateObj.day}`
    let adm0_pack = getCachedAdm0Pack(adm0_key)
    if (!adm0_pack) {
      let provider = opts.adm0Provider || (opts.adm0Features ? (() => opts.adm0Features!) : undefined)
      if (provider)
        adm0_pack = await getOrBuildAdm0PackAsync(adm0_key, opts.dateObj, provider)
    }
    if (adm0_pack && adm0_pack.entries.length > 0) {
      let bb = opts.bbox
      let all_matched = true
      let matched_meta_bufs: Buffer[] = []
      let meta_bytes_total = 0

      for (let i = 0; i < adm0_pack.entries.length; i++) {
        let e = adm0_pack.entries[i]
        if (bb) {
          if (e.bbox[2] < bb[0] || e.bbox[0] > bb[2] || e.bbox[3] < bb[1] || e.bbox[1] > bb[3]) {
            all_matched = false
            continue
          }
        }
        let g = e.lods[lod_idx]
        adm0_entries.push(e)
        matched_meta_bufs.push(e.meta_json_buf)
        meta_bytes_total += e.meta_json_buf.length
        adm0_polys += g.poly_ring_counts.length
        adm0_rings += g.ring_vert_counts.length
        adm0_verts += g.vert_count
        adm0_delta_bytes += g.delta_buf.length
        adm0_str_bytes += e.str_bufs[0].length + e.str_bufs[1].length
      }

      if (adm0_entries.length > 0) {
        if (all_matched && adm0_pack.full_meta_json) {
          adm0_meta_json_buf = adm0_pack.full_meta_json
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
          adm0_meta_json_buf = buf
        }
      }
    }
  }

  let match_summary = matchSubadminEntitiesIntoScratch(levels_to_query, ts, opts.bbox, max_per_level, opts.getStateById)
  let f_cnt = match_summary.f_cnt

  let missing_any_page = false
  for (let i = 0; i < f_cnt; i++) {
    let arch = levels_to_query[scratch_lvl_idx[i]].geom_archives[lod_idx]
    let pid = arch.geom_page_id[scratch_geom_id[i]]
    if (!arch.loaded_pages[pid]) {
      missing_any_page = true
      break
    }
  }

  if (!missing_any_page) {
    if (opts.signal?.aborted)
      throw new DOMException('Aborted', 'AbortError')
    let scratch_view: MatchedSubadminSnapshot = {
      adm: scratch_adm,
      end_y: scratch_end_y,
      ent_idx: scratch_ent_idx,
      f_cnt,
      fill_rgba: scratch_fill_rgba,
      geom_id: scratch_geom_id,
      kf_idx: scratch_kf_idx,
      lvl_idx: scratch_lvl_idx,
      pstate_buf: scratch_pstate_buf,
      start_y: scratch_start_y,
      state_id: scratch_state_id,
      tier_feat_cnts: match_summary.tier_feat_cnts,
      total_str_bytes: match_summary.total_str_bytes,
      valid_from_ts: match_summary.valid_from_ts,
      valid_until_ts: match_summary.valid_until_ts,
    }
    return assembleDvsbV2Buffer(
      levels_to_query, lod_idx, opts.dateObj, ts,
      match_summary.valid_from_ts, match_summary.valid_until_ts,
      include_adm0, adm0_entries, adm0_meta_json_buf,
      adm0_polys, adm0_rings, adm0_verts, adm0_delta_bytes, adm0_str_bytes,
      scratch_view
    )
  }

  let snap = snapshotScratchBatch(match_summary)
  let page_maps = await resolveNeededPagesAsync(levels_to_query, lod_idx, snap.lvl_idx, snap.geom_id, snap.f_cnt, opts.signal)
  if (opts.signal?.aborted)
    throw new DOMException('Aborted', 'AbortError')

  return assembleDvsbV2Buffer(
    levels_to_query, lod_idx, opts.dateObj, ts,
    snap.valid_from_ts, snap.valid_until_ts,
    include_adm0, adm0_entries, adm0_meta_json_buf,
    adm0_polys, adm0_rings, adm0_verts, adm0_delta_bytes, adm0_str_bytes,
    snap, page_maps
  )
}

/**
 * Reconstructs GeoJSON features directly from `subadmin_v2` asynchronously (for `.json` route compatibility).
 *
 * @param {object} arg0_opts
 *
 * @returns {Promise<HistoricalBorderFeature[]>}
 */
export async function querySubadminGeoJsonV2Async (arg0_opts: {
  adm0Features?: HistoricalBorderFeature[]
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
}): Promise<HistoricalBorderFeature[]> {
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
