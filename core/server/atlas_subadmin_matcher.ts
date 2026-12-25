import {
  getEntityEndYear,
  getEntityStartYear,
  type LoadedSubadminLevel,
  registerSubadminStoreClearer,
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

export interface MatchSummary {
  f_cnt: number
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
 *
 * @param {LoadedSubadminLevel[]} arg0_levels
 * @param {number} arg1_ts
 * @param {[number, number, number, number] | undefined} arg2_bbox
 * @param {number[]} arg3_max_per_level
 * @param {(arg0_sid: number) => any} [arg4_get_state_by_id]
 *
 * @returns {MatchSummary}
 */
export function matchSubadminEntitiesIntoScratch (
  arg0_levels: LoadedSubadminLevel[],
  arg1_ts: number,
  arg2_bbox: [number, number, number, number] | undefined,
  arg3_max_per_level: number[],
  arg4_get_state_by_id?: (arg0_sid: number) => any
): MatchSummary {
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
    let has_cap = Number.isFinite(max_f) && max_f > 0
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
    ensureScratchCapacity(f_cnt + (has_cap ? Math.min(max_f, 16384) : 16384) + 8)

    let recordMatch = function (arg0_eidx: number, arg1_active_k: number, arg2_gid: number) {
      if (f_cnt >= SCRATCH_CAP)
        ensureScratchCapacity(f_cnt + 1)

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
        if (active_k === -1) {
          if (kf0 < kf1 && kf_s_arr[kf0] > arg1_ts && kf_s_arr[kf0] < valid_until)
            valid_until = kf_s_arr[kf0]
          continue
        }
        let gid = kf_g_arr[active_k]
        if (gid < 0) {
          let ks_empty = kf_s_arr[active_k]
          let ke_empty = kf_e_arr[active_k]
          if (ks_empty > valid_from) valid_from = ks_empty
          if (ke_empty < valid_until) valid_until = ke_empty
          continue
        }
        recordMatch(eidx, active_k, gid)
        if (has_cap && count_this_lvl >= max_f) {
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
        if (active_k === -1) {
          if (kf0 < kf1 && kf_s_arr[kf0] > arg1_ts && kf_s_arr[kf0] < valid_until)
            valid_until = kf_s_arr[kf0]
          return false
        }
        let gid = kf_g_arr[active_k]
        if (gid < 0) {
          let ks_empty = kf_s_arr[active_k]
          let ke_empty = kf_e_arr[active_k]
          if (ks_empty > valid_from) valid_from = ks_empty
          if (ke_empty < valid_until) valid_until = ke_empty
          return false
        }

        recordMatch(arg0_eidx, active_k, gid)
        if (has_cap && count_this_lvl >= max_f) {
          any_capped = true
          return true
        }
        return false
      }

      for (let i = 0; i < lvl.large_ent_ids.length; i++) {
        if (visitEnt(lvl.large_ent_ids[i]))
          break
      }
      if (!has_cap || count_this_lvl < max_f) {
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

  return { f_cnt, tier_feat_cnts, total_str_bytes, valid_from_ts: valid_from, valid_until_ts: valid_until }
}

/**
 * Checks whether every page referenced by `scratch_*` for `[0, arg2_f_cnt)` is already in RAM.
 */
export function hasAllMatchedPagesLoaded (arg0_levels: LoadedSubadminLevel[], arg1_lod: 0 | 1 | 2 | 3, arg2_f_cnt: number): boolean {
  for (let i = 0; i < arg2_f_cnt; i++) {
    let arches = arg0_levels[scratch_lvl_idx[i]].geom_archives
    let arch = arches[arg1_lod] || arches[arches.length - 1]
    if (!arch.loaded_pages[arch.geom_page_id[scratch_geom_id[i]]])
      return false
  }
  return true
}

/**
 * Builds a zero-copy scratch view pointing at module scratch arrays after synchronous matching.
 */
export function wrapScratchView (arg0_summary: MatchSummary): MatchedSubadminSnapshot {
  return {
    adm: scratch_adm,
    end_y: scratch_end_y,
    ent_idx: scratch_ent_idx,
    f_cnt: arg0_summary.f_cnt,
    fill_rgba: scratch_fill_rgba,
    geom_id: scratch_geom_id,
    kf_idx: scratch_kf_idx,
    lvl_idx: scratch_lvl_idx,
    pstate_buf: scratch_pstate_buf,
    start_y: scratch_start_y,
    state_id: scratch_state_id,
    tier_feat_cnts: arg0_summary.tier_feat_cnts,
    total_str_bytes: arg0_summary.total_str_bytes,
    valid_from_ts: arg0_summary.valid_from_ts,
    valid_until_ts: arg0_summary.valid_until_ts,
  }
}

/**
 * Snapshots scratch match arrays before an async page-load boundary so concurrent queries stay isolated.
 */
export function snapshotScratchBatch (arg0_summary: MatchSummary): MatchedSubadminSnapshot {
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
