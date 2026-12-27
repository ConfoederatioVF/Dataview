import {
  buildCandidateMeta,
  doesCandidateMatchCapital,
  doesCandidateMatchRawName,
  doesCityMatchCapitalName,
  getCandidateMatchTokens,
  getKeyClean,
  getKeyPrim,
  getNameClean,
  getNameNfd,
  getNameStem,
  getShortCityLabel,
  getShortLower,
  getShortNfd,
  getShortStem,
  isCityInsideBorderFeature,
  normalizeCityKeyCached,
  normalizePrimaryCityKeyCached,
  type CandidateCityMeta,
} from './stadester_capital_match.ts'
export {
  doesCityMatchCapitalName,
  getShortCityLabel,
  isCityInsideBorderFeature,
}
import {
  shouldReplaceSharedCapital,
} from './stadester_border_context.ts'
import {
  hasColumnarOtherNames,
  type BorderCapitalEntry,
  type BorderLookup,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'

export interface ColumnarCapitalReconciliationResult {
  cap_color_by_idx: Map<number, string>
  cap_name_by_idx: Map<number, string>
  cap_state_id_by_idx: Map<number, number>
  is_capital: Uint8Array
}

interface BorderReconcileIndex {
  cap_cell_bits: Uint32Array
  caps_by_cell: Map<number, number[]>
  coordless_caps: BorderCapitalEntry[]
  coordless_first_byte: Uint8Array | null
  match_memo_by_cap: Array<Map<CandidateCityMeta, number>>
  pass0_cell_bits: Uint32Array
  pass1_lookup_memo: Map<CandidateCityMeta, BorderCapitalEntry | null>
}

let REC_GRID_COLS = 1441
let REC_GRID_ROWS = 721
let REC_GRID_WORDS = ((REC_GRID_COLS*REC_GRID_ROWS) >>> 5) + 1
let border_reconcile_index_cache = new WeakMap<BorderLookup, BorderReconcileIndex>()
let country_dict_lower_cache = new WeakMap<StadesterColumnarSlice, string[]>()
let reconcile_result_cache = new WeakMap<StadesterColumnarSlice, WeakMap<BorderLookup, Map<string, ColumnarCapitalReconciliationResult>>>()
let slice_meta_cache = new WeakMap<StadesterColumnarSlice, Map<number, CandidateCityMeta>>()
let touched_cap_gen = 1
let touched_cap_stamp = new Uint32Array(512)


function getBorderReconcileIndex (arg0_bl: BorderLookup): BorderReconcileIndex {
  let bl = arg0_bl
  let hit = border_reconcile_index_cache.get(bl)
  if (hit)
    return hit

  let cap_cell_bits = new Uint32Array(REC_GRID_WORDS)
  let pass0_cell_bits = new Uint32Array(REC_GRID_WORDS)
  let caps_by_cell = new Map<number, number[]>()
  let coordless_caps: BorderCapitalEntry[] = []
  let proximity_radius = 0.35
  let cap_list = bl.active_capitals_list
  let match_memo_by_cap: Array<Map<CandidateCityMeta, number>> = new Array(cap_list.length)

  if (cap_list.length > 0) {
    for (let i = 0; i < cap_list.length; i++) {
      match_memo_by_cap[i] = new Map()
      let cap = cap_list[i]
      if (!cap)
        continue
      if (!cap.cap_coords) {
        coordless_caps.push(cap)
        continue
      }
      let min_gy = Math.max(0, Math.floor((cap.cap_coords[1] - proximity_radius)*4) + 360)
      let max_gy = Math.min(REC_GRID_ROWS - 1, Math.floor((cap.cap_coords[1] + proximity_radius)*4) + 360)
      let min_gx = Math.max(0, Math.floor((cap.cap_coords[0] - proximity_radius)*4) + 720)
      let max_gx = Math.min(REC_GRID_COLS - 1, Math.floor((cap.cap_coords[0] + proximity_radius)*4) + 720)
      for (let gy = min_gy; gy <= max_gy; gy++) {
        let row_k = gy*REC_GRID_COLS
        for (let gx = min_gx; gx <= max_gx; gx++) {
          let cell_id = row_k + gx
          cap_cell_bits[cell_id >>> 5] |= (1 << (cell_id & 31))
          let arr = caps_by_cell.get(cell_id)
          if (!arr) {
            arr = [i]
            caps_by_cell.set(cell_id, arr)
          } else {
            arr.push(i)
          }
        }
      }
      let p0_min_gy = Math.max(0, Math.floor((cap.cap_coords[1] - 0.25)*4) + 360)
      let p0_max_gy = Math.min(REC_GRID_ROWS - 1, Math.floor((cap.cap_coords[1] + 0.25)*4) + 360)
      let p0_min_gx = Math.max(0, Math.floor((cap.cap_coords[0] - 0.25)*4) + 720)
      let p0_max_gx = Math.min(REC_GRID_COLS - 1, Math.floor((cap.cap_coords[0] + 0.25)*4) + 720)
      for (let gy = p0_min_gy; gy <= p0_max_gy; gy++) {
        let row_k = gy*REC_GRID_COLS
        for (let gx = p0_min_gx; gx <= p0_max_gx; gx++) {
          let cell_id = row_k + gx
          pass0_cell_bits[cell_id >>> 5] |= (1 << (cell_id & 31))
        }
      }
    }
  } else if (bl.active_capitals_by_key.size > 0 || bl.active_capitals_by_name.size > 0) {
    for (let [, v] of bl.active_capitals_by_key)
      coordless_caps.push(v)
    for (let [, v] of bl.active_capitals_by_name)
      coordless_caps.push(v)
  }

  let coordless_first_byte = coordless_caps.length > 0 ? new Uint8Array(256) : null
  if (coordless_first_byte) {
    let markStringStart = function (arg0_s?: string): void {
      if (!arg0_s)
        return
      let lower = arg0_s.toLowerCase().trim()
      if (!lower)
        return
      let c0 = lower.charCodeAt(0)
      if (c0 < 128)
        coordless_first_byte![c0] = 1
      let stripped = lower.replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-|st\.?\s+|saint\s+)/, '')
      if (stripped) {
        let sc0 = stripped.charCodeAt(0)
        if (sc0 < 128)
          coordless_first_byte![sc0] = 1
      }
    }
    for (let i = 0; i < coordless_caps.length; i++) {
      let cc = coordless_caps[i]
      markStringStart(cc.capname)
      markStringStart(cc.capname_clean)
      markStringStart(cc.capname_stem)
      markStringStart(cc.capkey)
      markStringStart(cc.capkey_prim)
      if (cc.capname) {
        let parts = cc.capname.split(/[,/;]+/)
        for (let p = 0; p < parts.length; p++)
          markStringStart(parts[p])
      }
    }
  }

  let created: BorderReconcileIndex = {
    cap_cell_bits,
    caps_by_cell,
    coordless_caps,
    coordless_first_byte,
    match_memo_by_cap,
    pass0_cell_bits,
    pass1_lookup_memo: new Map(),
  }
  border_reconcile_index_cache.set(bl, created)
  return created
}


function getCapMetaMatchBits (
  arg0_idx_bl: BorderReconcileIndex,
  arg1_cap_i: number,
  arg2_cap: BorderCapitalEntry,
  arg3_m: CandidateCityMeta
): number {
  let cap_map = arg0_idx_bl.match_memo_by_cap[arg1_cap_i]
  let hit = cap_map.get(arg3_m)
  if (hit !== undefined)
    return hit
  let cap = arg2_cap
  let m = arg3_m
  let is_key_match = Boolean(
    cap.capkey && (
      m.key === cap.capkey ||
      (cap.capkey_clean && getKeyClean(m) === cap.capkey_clean) ||
      (cap.capkey_prim && getKeyPrim(m) === cap.capkey_prim)
    )
  )
  let is_name_match = cap.capname ? doesCandidateMatchCapital(m, cap) : false
  let bits = (is_key_match ? 1 : 0) | (is_name_match ? 2 : 0)
  if (cap_map.size < 4096)
    cap_map.set(m, bits)
  return bits
}


function lookupPass1CapitalCached (
  arg0_bl: BorderLookup,
  arg1_idx_bl: BorderReconcileIndex,
  arg2_m: CandidateCityMeta
): BorderCapitalEntry | undefined {
  let memo = arg1_idx_bl.pass1_lookup_memo
  let hit = memo.get(arg2_m)
  if (hit !== undefined)
    return hit || undefined

  let bl = arg0_bl
  let m = arg2_m
  let match: BorderCapitalEntry | undefined = undefined

  if (bl.active_capitals_by_key.size > 0) {
    match = bl.active_capitals_by_key.get(m.key) ||
      bl.active_capitals_by_key.get(m.key_lower) ||
      bl.active_capitals_by_key.get(getKeyPrim(m))
  }

  if (!match && m.name_lower && bl.active_capitals_by_name.size > 0) {
    match = bl.active_capitals_by_name.get(m.name_lower) ||
      bl.active_capitals_by_name.get(getShortLower(m)) ||
      bl.active_capitals_by_name.get(getNameNfd(m)) ||
      bl.active_capitals_by_name.get(getShortNfd(m)) ||
      bl.active_capitals_by_name.get(getNameStem(m)) ||
      bl.active_capitals_by_name.get(getShortStem(m)) ||
      bl.active_capitals_by_name.get(getNameClean(m))

    if (!match && m.other_names) {
      let tokens = getCandidateMatchTokens(m)
      for (let tok of tokens.lower) {
        match = bl.active_capitals_by_name.get(tok)
        if (match)
          break
      }
      if (!match) {
        for (let tok of tokens.nfd) {
          match = bl.active_capitals_by_name.get(tok)
          if (match)
            break
        }
      }
      if (!match) {
        for (let tok of tokens.stems) {
          match = bl.active_capitals_by_name.get(tok)
          if (match)
            break
        }
      }
      if (!match) {
        for (let tok of tokens.clean_h) {
          match = bl.active_capitals_by_name.get(tok)
          if (match)
            break
        }
      }
    }
  }

  if (memo.size < 16384)
    memo.set(m, match || null)
  return match
}


function getCountryDictLower (arg0_slice: StadesterColumnarSlice): string[] {
  let cached = country_dict_lower_cache.get(arg0_slice)
  if (cached)
    return cached
  let src = arg0_slice.country_dict
  let out: string[] = new Array(src.length)
  for (let i = 0; i < src.length; i++)
    out[i] = src[i] ? src[i].toLowerCase().trim() : ''
  country_dict_lower_cache.set(arg0_slice, out)
  return out
}


/**
 * Zero-copy columnar capital reconciliation against authoritative historical borders.
 * Only inspects capital-flagged indices and `0,25°` spatial cells adjacent to active border capitals,
 * eliminating full-array object allocation, sorting, and spatial rebuilds.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {BorderLookup} arg1_lookup
 * @param {number} [arg2_timeline_yr]
 *
 * @returns {ColumnarCapitalReconciliationResult}
 */
export function reconcileColumnarCapitals (
  arg0_slice: StadesterColumnarSlice,
  arg1_lookup: BorderLookup,
  arg2_timeline_yr?: number
): ColumnarCapitalReconciliationResult {
  //Convert from parameters
  let bl = arg1_lookup
  let slice = arg0_slice
  let timeline_yr = arg2_timeline_yr

  //Declare local instance variables
  let n = slice.count
  let has_borders = Boolean(
    bl && (
      bl.active_capitals_by_key.size > 0 ||
      bl.active_capitals_by_name.size > 0 ||
      bl.active_capitals_list.length > 0 ||
      bl.acapital_state_ids.size > 0 ||
      bl.active_state_ids.size > 0
    )
  )

  //Guard clauses
  if (n === 0 || !has_borders) {
    let base_sid_map = new Map<number, number>()
    if (slice.cap_state_id_by_idx) {
      for (let [ci, sid] of slice.cap_state_id_by_idx) {
        if (slice.capitals[ci] === 1 && sid !== -1)
          base_sid_map.set(ci, sid)
      }
    } else {
      for (let i = 0; i < n; i++) {
        if (slice.capitals[i] === 1 && i < slice.state_ids.length && slice.state_ids[i] !== -1)
          base_sid_map.set(i, slice.state_ids[i])
      }
    }
    return {
      cap_color_by_idx: new Map(slice.cap_color_by_idx),
      cap_name_by_idx: new Map(slice.cap_name_by_idx),
      cap_state_id_by_idx: base_sid_map,
      is_capital: new Uint8Array(slice.capitals),
    }
  }

  let yr_key = String(timeline_yr ?? '')
  let by_bl = reconcile_result_cache.get(slice)
  let by_yr = by_bl ? by_bl.get(bl) : undefined
  if (by_yr && by_yr.has(yr_key))
    return by_yr.get(yr_key)!

  //Function body
  let is_capital = new Uint8Array(slice.capitals)
  let cap_color_by_idx = new Map<number, string>(slice.cap_color_by_idx)
  let cap_name_by_idx = new Map<number, string>(slice.cap_name_by_idx)
  let cap_state_id_by_idx = new Map<number, number>()
  let coords = slice.coords
  let pops = slice.pops
  let country_dict_lower = getCountryDictLower(slice)

  let meta_cache = slice_meta_cache.get(slice)
  if (!meta_cache) {
    meta_cache = new Map()
    slice_meta_cache.set(slice, meta_cache)
  }
  let getMeta = function (arg0_idx: number): CandidateCityMeta {
    let m = meta_cache!.get(arg0_idx)
    if (m)
      return m
    m = buildCandidateMeta(slice, arg0_idx, country_dict_lower)
    meta_cache!.set(arg0_idx, m)
    return m
  }

  if (slice.cap_state_id_by_idx) {
    for (let [ci, sid] of slice.cap_state_id_by_idx) {
      if (is_capital[ci] === 1 && sid !== -1)
        cap_state_id_by_idx.set(ci, sid)
    }
  } else {
    for (let i = 0; i < n; i++) {
      if (is_capital[i] === 1 && i < slice.state_ids.length && slice.state_ids[i] !== -1)
        cap_state_id_by_idx.set(i, slice.state_ids[i])
    }
  }

  let clearCapitalAt = function (arg0_idx: number): void {
    is_capital[arg0_idx] = 0
    cap_color_by_idx.delete(arg0_idx)
    cap_name_by_idx.delete(arg0_idx)
    cap_state_id_by_idx.delete(arg0_idx)
  }

  let setCapitalAt = function (arg0_idx: number, arg1_color: string, arg2_polity: string | undefined, arg3_sid: any): void {
    is_capital[arg0_idx] = 1
    cap_color_by_idx.set(arg0_idx, arg1_color)
    if (arg2_polity)
      cap_name_by_idx.set(arg0_idx, arg2_polity)
    let raw_sid = Number(arg3_sid)
    if (arg3_sid !== undefined && arg3_sid !== null && Number.isFinite(raw_sid))
      cap_state_id_by_idx.set(arg0_idx, raw_sid)
  }

  let has_cap_definitions = (
    bl.active_capitals_list.length > 0 ||
    bl.active_capitals_by_key.size > 0 ||
    bl.active_capitals_by_name.size > 0 ||
    bl.active_state_capitals_by_sid.size > 0
  )

  let auth_cap_by_idx = new Map<number, BorderCapitalEntry>()
  let candidate_indices: number[] = []
  let idx_bl: BorderReconcileIndex | null = null
  let pts_grid = new Map<number, number[]>()
  let proximity_radius = 0.35
  let touched_caps: number[] = []

  if (!has_cap_definitions) {
    //Fast path when borders carry state polities/geometries without explicit capital lists (e.g. DVSB binary borders):
    //scan ONLY already-flagged capitals (~150-255 cities) with zero regex/stem evaluation.
    for (let i = 0; i < n; i++) {
      if (is_capital[i] !== 1)
        continue
      candidate_indices.push(i)
      let c_lat = coords[i*2]
      let c_lon = coords[i*2 + 1]
      let sid_num = cap_state_id_by_idx.get(i)
      let sid_str = sid_num !== undefined ? String(sid_num) : undefined
      let polity_name_l = (cap_name_by_idx.get(i) || '').toLowerCase().trim()

      if (bl.active_state_ids.size > 0) {
        let has_by_id = Boolean(sid_str && bl.active_state_ids.has(sid_str))
        let has_by_name = Boolean(polity_name_l && bl.active_polity_names.has(polity_name_l))
        if (!has_by_name) {
          let cid = slice.country_ids[i]
          let c_low = (cid !== 65535 && cid < country_dict_lower.length) ? country_dict_lower[cid] : ''
          if (c_low)
            has_by_name = bl.active_polity_names.has(c_low)
        }
        if (!has_by_id && !has_by_name) {
          clearCapitalAt(i)
          continue
        }
      }
      if (sid_str && bl.acapital_state_ids.has(sid_str)) {
        clearCapitalAt(i)
        continue
      }
      let live_feat = (sid_str ? bl.polity_features.by_sid.get(sid_str) : undefined) ||
        (polity_name_l ? bl.polity_features.by_name.get(polity_name_l) : undefined)
      if (live_feat) {
        if ((live_feat.bbox || live_feat.geometry) && !isCityInsideBorderFeature(c_lon, c_lat, live_feat.bbox, live_feat.geometry, 0.35)) {
          clearCapitalAt(i)
          continue
        }
        if (live_feat.color)
          cap_color_by_idx.set(i, live_feat.color)
      }
    }
  } else {
    idx_bl = getBorderReconcileIndex(bl)
    let cap_cell_bits = idx_bl.cap_cell_bits
    let pass0_cell_bits = idx_bl.pass0_cell_bits
    let caps_by_cell = idx_bl.caps_by_cell
    let coordless_first_byte = idx_bl.coordless_first_byte
    let has_coordless = idx_bl.coordless_caps.length > 0

    let cap_list_len = bl.active_capitals_list.length
    if (touched_cap_stamp.length < cap_list_len) {
      touched_cap_stamp = new Uint32Array(Math.max(cap_list_len, touched_cap_stamp.length*2))
      touched_cap_gen = 1
    } else {
      touched_cap_gen++
      if (touched_cap_gen >= 0xFFFFFFFE) {
        touched_cap_stamp.fill(0)
        touched_cap_gen = 1
      }
    }
    let t_gen = touched_cap_gen
    let t_stamp = touched_cap_stamp

    let n_buf = slice.name_buf
    let n_offs = slice.name_offsets
    let in_p0_mask = has_coordless ? null : new Uint8Array(n)

    for (let i = 0; i < n; i++) {
      let c_lat = coords[i*2]
      let c_lon = coords[i*2 + 1]
      let in_pass0_cell = false

      if (c_lat === c_lat && c_lon === c_lon) {
        let gy = Math.floor(c_lat*4) + 360
        let gx = Math.floor(c_lon*4) + 720
        if (gy >= 0 && gy < REC_GRID_ROWS && gx >= 0 && gx < REC_GRID_COLS) {
          let cell_id = gy*REC_GRID_COLS + gx
          let word = cell_id >>> 5
          let mask = 1 << (cell_id & 31)
          if ((cap_cell_bits[word] & mask) !== 0) {
            in_pass0_cell = (pass0_cell_bits[word] & mask) !== 0
            let bucket = pts_grid.get(cell_id)
            if (!bucket) {
              bucket = [i]
              pts_grid.set(cell_id, bucket)
              let cap_idxs = caps_by_cell.get(cell_id)
              if (cap_idxs) {
                for (let k = 0; k < cap_idxs.length; k++) {
                  let ci = cap_idxs[k]
                  if (t_stamp[ci] !== t_gen) {
                    t_stamp[ci] = t_gen
                    touched_caps.push(ci)
                  }
                }
              }
            } else {
              bucket.push(i)
            }
          }
        }
      }

      if (in_pass0_cell && in_p0_mask)
        in_p0_mask[i] = 1

      if (in_pass0_cell || is_capital[i] === 1) {
        candidate_indices.push(i)
      } else if (coordless_first_byte) {
        if (hasColumnarOtherNames(slice, i)) {
          candidate_indices.push(i)
        } else {
          let ns = n_offs[i]
          let ne = n_offs[i + 1]
          let b0 = ns < ne ? n_buf[ns] : 0
          if (b0 >= 65 && b0 <= 90)
            b0 += 32
          if (b0 >= 128 || coordless_first_byte[b0] === 1)
            candidate_indices.push(i)
        }
      }
    }

    //Preserve exact ascending capital-list order over only touched capitals
    if (touched_caps.length > 1)
      touched_caps.sort((arg0_a, arg1_b) => arg0_a - arg1_b)

    //Pass 0: Authoritative border capital matching on nearby 0.25-deg candidates
    for (let t = 0; t < touched_caps.length; t++) {
      let cap_i = touched_caps[t]
      let cap = bl.active_capitals_list[cap_i]
      if (!cap || !cap.cap_coords)
        continue
      let best_idx = -1
      let best_score = -1
      let min_cx = Math.max(0, Math.floor((cap.cap_coords[0] - 0.25)*4) + 720)
      let max_cx = Math.min(REC_GRID_COLS - 1, Math.floor((cap.cap_coords[0] + 0.25)*4) + 720)
      let min_cy = Math.max(0, Math.floor((cap.cap_coords[1] - 0.25)*4) + 360)
      let max_cy = Math.min(REC_GRID_ROWS - 1, Math.floor((cap.cap_coords[1] + 0.25)*4) + 360)

      for (let cy = min_cy; cy <= max_cy; cy++) {
        let row_k = cy*REC_GRID_COLS
        for (let cx = min_cx; cx <= max_cx; cx++) {
          let bucket = pts_grid.get(row_k + cx)
          if (!bucket)
            continue
          for (let b = 0; b < bucket.length; b++) {
            let idx = bucket[b]
            let c_lat = coords[idx*2]
            let c_lon = coords[idx*2 + 1]
            if (Math.abs(c_lon - cap.cap_coords[0]) > 0.25 || Math.abs(c_lat - cap.cap_coords[1]) > 0.25)
              continue
            if (pops[idx] <= 0)
              continue
            let dist = Math.hypot(c_lon - cap.cap_coords[0], c_lat - cap.cap_coords[1])
            if (dist > 0.25)
              continue

            let m = getMeta(idx)
            if (timeline_yr !== undefined && timeline_yr < 1975 && m.key.startsWith('ghsl-'))
              continue

            let match_bits = getCapMetaMatchBits(idx_bl, cap_i, cap, m)
            let is_key_match = (match_bits & 1) !== 0
            let is_name_match = (match_bits & 2) !== 0
            let c_sid = cap_state_id_by_idx.get(idx)
            let is_state_match = Boolean(cap.state_id !== undefined && c_sid !== undefined && String(c_sid) === String(cap.state_id) && dist <= 0.25)
            let is_ghsl_country_coord = Boolean(
              cap.is_ghsl_capkey &&
              dist <= 0.12 &&
              m.country_l &&
              cap.polity_name_lower &&
              (cap.polity_name_lower.includes(m.country_l) || m.country_l.includes(cap.polity_name_lower))
            )
            let is_exact_coord_match = dist <= 0.01 || is_ghsl_country_coord || is_state_match
            if (!is_key_match && !is_name_match && !is_exact_coord_match)
              continue

            if (!isCityInsideBorderFeature(c_lon, c_lat, cap.bbox, cap.geometry, 0.35))
              continue

            let score = 0
            if (is_key_match)
              score += (m.key === cap.capkey) ? 200000 : 120000
            if (is_name_match)
              score += 150000
            if (is_state_match)
              score += 40000
            if (is_capital[idx] === 1)
              score += 10000
            score += Math.max(0, Math.round((0.25 - dist)*50000))
            score += Math.min(1000, Math.round(m.pop/1000))

            if (score > best_score) {
              best_score = score
              best_idx = idx
            }
          }
        }
      }

      if (best_idx !== -1) {
        let existing = auth_cap_by_idx.get(best_idx)
        let m_best = getMeta(best_idx)
        if (shouldReplaceSharedCapital(existing, cap, m_best.country_l))
          auth_cap_by_idx.set(best_idx, cap)
      }
    }

    //Pass 1: Reconcile candidate indices
    for (let c_i = 0; c_i < candidate_indices.length; c_i++) {
      let idx = candidate_indices[c_i]
      let m = getMeta(idx)
      let c_lat = m.lat
      let c_lon = m.lon
      let from_auth_pass0 = auth_cap_by_idx.get(idx)
      let match: BorderCapitalEntry | undefined = from_auth_pass0
      let can_match_coordless = has_coordless || !in_p0_mask || in_p0_mask[idx] === 1

      if (!match && can_match_coordless)
        match = lookupPass1CapitalCached(bl, idx_bl, m)

      if (match && match !== from_auth_pass0) {
        if (match.cap_coords) {
          if (Math.hypot(c_lon - match.cap_coords[0], c_lat - match.cap_coords[1]) > 0.25)
            match = undefined
        }
        if (match && (match.bbox || match.geometry)) {
          if (!isCityInsideBorderFeature(c_lon, c_lat, match.bbox, match.geometry, 0.35))
            match = undefined
        }
      }
      if (match && m.country_l && match.polity_name_lower) {
        let is_direct = m.country_l === match.polity_name_lower || match.polity_name_lower.includes(m.country_l) || m.country_l.includes(match.polity_name_lower)
        let is_ck = Boolean(match.capkey_lower && match.capkey_lower.includes(m.country_l))
        if (!is_direct && !is_ck) {
          let cur_cap_of = (cap_name_by_idx.get(idx) || '').toLowerCase().trim()
          if (cur_cap_of && (cur_cap_of === m.country_l || cur_cap_of.includes(m.country_l) || m.country_l.includes(cur_cap_of))) {
            match = undefined
          } else {
            let cap_dist = match.cap_coords ? Math.hypot(c_lon - match.cap_coords[0], c_lat - match.cap_coords[1]) : 999
            if (cap_dist > 0.5)
              match = undefined
          }
        }
      }

      if (match) {
        let sid_num = cap_state_id_by_idx.get(idx)
        let m_sid_str = match.state_id !== undefined ? String(match.state_id) : (sid_num !== undefined ? String(sid_num) : undefined)
        let live_feat = (m_sid_str ? bl.polity_features.by_sid.get(m_sid_str) : undefined) ||
          (match.polity_name_lower ? bl.polity_features.by_name.get(match.polity_name_lower) : undefined)
        let resolved_color = (live_feat?.color && live_feat.color !== '#FFDC00')
          ? live_feat.color
          : ((match.color && match.color !== '#FFDC00') ? match.color : (live_feat?.color || cap_color_by_idx.get(idx) || '#FFDC00'))
        setCapitalAt(idx, resolved_color, match.polity_name || cap_name_by_idx.get(idx), match.state_id !== undefined ? match.state_id : sid_num)
        continue
      }

      if (is_capital[idx] === 1) {
        let sid_num = cap_state_id_by_idx.get(idx)
        let sid_str = sid_num !== undefined ? String(sid_num) : undefined
        let polity_name_l = (cap_name_by_idx.get(idx) || '').toLowerCase().trim()

        if (bl.active_state_ids.size > 0) {
          let has_by_id = Boolean(sid_str && bl.active_state_ids.has(sid_str))
          let has_by_name = Boolean(polity_name_l && bl.active_polity_names.has(polity_name_l))
          if (!has_by_name && m.country_l)
            has_by_name = bl.active_polity_names.has(m.country_l)
          if (!has_by_id && !has_by_name) {
            clearCapitalAt(idx)
            continue
          }
        }

        if (sid_str) {
          if (bl.acapital_state_ids.has(sid_str)) {
            clearCapitalAt(idx)
            continue
          }
          let active_cap = bl.active_state_capitals_by_sid.get(sid_str)
          if (active_cap && (active_cap.capkey || active_cap.capname || active_cap.cap_coords)) {
            let is_same_coord = active_cap.cap_coords
              ? Math.hypot(c_lon - active_cap.cap_coords[0], c_lat - active_cap.cap_coords[1]) <= 0.20
              : false
            let is_same_key = false
            if (active_cap.capkey) {
              if (m.key === active_cap.capkey) {
                is_same_key = true
              } else {
                let clean_ak = normalizeCityKeyCached(active_cap.capkey)
                let prim_ak = normalizePrimaryCityKeyCached(active_cap.capkey)
                is_same_key = Boolean(
                  (clean_ak && getKeyClean(m) === clean_ak) ||
                  (prim_ak && getKeyPrim(m) === prim_ak)
                )
              }
            }
            let is_same_name = (!is_same_key && !is_same_coord && active_cap.capname)
              ? doesCandidateMatchRawName(m, active_cap.capname)
              : false
            if (!is_same_key && !is_same_name && !is_same_coord) {
              clearCapitalAt(idx)
              continue
            }
          }
        }

        let live_feat = (sid_str ? bl.polity_features.by_sid.get(sid_str) : undefined) ||
          (polity_name_l ? bl.polity_features.by_name.get(polity_name_l) : undefined)
        if (live_feat) {
          if ((live_feat.bbox || live_feat.geometry) && !isCityInsideBorderFeature(c_lon, c_lat, live_feat.bbox, live_feat.geometry, 0.35)) {
            clearCapitalAt(idx)
            continue
          }
          if (live_feat.color)
            cap_color_by_idx.set(idx, live_feat.color)
        }
      }
    }
  }

  //Pass 2: Spatial winner per authoritative capital & suppress secondary nearby non-distinct cities
  let assigned_cap_idxs = new Set<number>()
  let pass2_cap_by_idx = new Map<number, BorderCapitalEntry>()
  let suppressed_cap_idxs = new Set<number>()

  if (idx_bl) {
    for (let t = 0; t < touched_caps.length; t++) {
      let cap_i = touched_caps[t]
      let cap = bl.active_capitals_list[cap_i]
      if (!cap || !cap.cap_coords)
        continue
      let cap_lon = cap.cap_coords[0]
      let cap_lat = cap.cap_coords[1]
      let min_gy = Math.max(0, Math.floor((cap_lat - proximity_radius)*4) + 360)
      let max_gy = Math.min(REC_GRID_ROWS - 1, Math.floor((cap_lat + proximity_radius)*4) + 360)
      let min_gx = Math.max(0, Math.floor((cap_lon - proximity_radius)*4) + 720)
      let max_gx = Math.min(REC_GRID_COLS - 1, Math.floor((cap_lon + proximity_radius)*4) + 720)
      let closest_score = -1
      let closest_idx = -1
      let nearby_idxs: number[] = []

      for (let gy = min_gy; gy <= max_gy; gy++) {
        let row_k = gy*REC_GRID_COLS
        for (let gx = min_gx; gx <= max_gx; gx++) {
          let bucket = pts_grid.get(row_k + gx)
          if (!bucket)
            continue
          for (let b = 0; b < bucket.length; b++) {
            let x = bucket[b]
            let dist = Math.hypot(coords[x*2 + 1] - cap_lon, coords[x*2] - cap_lat)
            if (dist > proximity_radius)
              continue
            nearby_idxs.push(x)
            let m = getMeta(x)
            let match_bits = getCapMetaMatchBits(idx_bl, cap_i, cap, m)
            let is_key_match = (match_bits & 1) !== 0
            let is_name_match = (match_bits & 2) !== 0
            let c_sid = cap_state_id_by_idx.get(x)
            let is_state_match = Boolean(cap.state_id !== undefined && c_sid !== undefined && String(c_sid) === String(cap.state_id) && dist <= 0.25)
            let is_ghsl_coord = Boolean(
              cap.is_ghsl_capkey &&
              dist <= 0.12 &&
              m.country_l &&
              cap.polity_name_lower &&
              (cap.polity_name_lower.includes(m.country_l) || m.country_l.includes(cap.polity_name_lower))
            )
            let is_exact_coord = dist <= 0.01 || is_ghsl_coord || is_state_match
            if (is_key_match || is_name_match || is_exact_coord) {
              let cand_score = (is_key_match ? 100000 : 0) + (is_name_match ? 80000 : 0) + (is_state_match ? 20000 : 0) - Math.round(dist*10000)
              if (cand_score > closest_score) {
                closest_score = cand_score
                closest_idx = x
              }
            }
          }
        }
      }

      if (closest_idx !== -1) {
        let existing_cap = pass2_cap_by_idx.get(closest_idx) || auth_cap_by_idx.get(closest_idx)
        let closest_country = getMeta(closest_idx).country_l
        let can_claim_closest = !existing_cap || existing_cap === cap || shouldReplaceSharedCapital(existing_cap, cap, closest_country)
        if (can_claim_closest) {
          let m_sid_str = cap.state_id !== undefined ? String(cap.state_id) : undefined
          let live_feat = (m_sid_str ? bl.polity_features.by_sid.get(m_sid_str) : undefined) ||
            (cap.polity_name_lower ? bl.polity_features.by_name.get(cap.polity_name_lower) : undefined)
          let resolved_color = (live_feat?.color && live_feat.color !== '#FFDC00')
            ? live_feat.color
            : ((cap.color && cap.color !== '#FFDC00') ? cap.color : (live_feat?.color || cap_color_by_idx.get(closest_idx) || '#FFDC00'))
          pass2_cap_by_idx.set(closest_idx, cap)
          setCapitalAt(closest_idx, resolved_color, cap.polity_name || cap_name_by_idx.get(closest_idx), cap.state_id)
        }
        assigned_cap_idxs.add(closest_idx)
        for (let y = 0; y < nearby_idxs.length; y++) {
          let nb_idx = nearby_idxs[y]
          if (nb_idx === closest_idx)
            continue
          let nb_sid = cap_state_id_by_idx.get(nb_idx)
          let same_polity = (cap.state_id !== undefined && nb_sid !== undefined && String(nb_sid) === String(cap.state_id)) ||
            (can_claim_closest && (cap.state_id === undefined || nb_sid === undefined))
          if (same_polity)
            suppressed_cap_idxs.add(nb_idx)
        }
      }
    }
  }

  //Pass 2b: Polity-level deduplication over surviving candidate capitals
  let by_polity_uid = new Map<string, number[]>()
  for (let i = 0; i < candidate_indices.length; i++) {
    let idx = candidate_indices[i]
    if (is_capital[idx] !== 1 || suppressed_cap_idxs.has(idx))
      continue
    let sid = cap_state_id_by_idx.get(idx)
    let polity = (cap_name_by_idx.get(idx) || '').toLowerCase().trim()
    let uid = sid !== undefined ? `sid:${sid}` : (polity ? `name:${polity}` : '')
    if (!uid)
      continue
    let grp = by_polity_uid.get(uid)
    if (!grp) {
      grp = []
      by_polity_uid.set(uid, grp)
    }
    grp.push(idx)
  }

  for (let [, grp] of by_polity_uid) {
    if (grp.length <= 1)
      continue
    let best_idx = grp[0]
    let best_sc = -Infinity
    for (let g = 0; g < grp.length; g++) {
      let idx = grp[g]
      let m = getMeta(idx)
      let sid = cap_state_id_by_idx.get(idx)
      let sid_str = sid !== undefined ? String(sid) : ''
      let p_name = (cap_name_by_idx.get(idx) || '').toLowerCase().trim()
      let live_feat = (sid_str ? bl.polity_features.by_sid.get(sid_str) : undefined) ||
        (p_name ? bl.polity_features.by_name.get(p_name) : undefined)
      let sc = 0
      if (assigned_cap_idxs.has(idx))
        sc += 1000000
      if (live_feat && isCityInsideBorderFeature(m.lon, m.lat, live_feat.bbox, live_feat.geometry, 0.35))
        sc += 500000
      if (m.country_l && p_name && (p_name.includes(m.country_l) || m.country_l.includes(p_name)))
        sc += 200000
      if (!m.key_lower.includes('(agglomeration)'))
        sc += 50000
      sc += Math.min(20000, Math.round(Math.log10(Math.max(1, m.pop))*3000))
      if (sc > best_sc) {
        best_sc = sc
        best_idx = idx
      }
    }
    for (let g = 0; g < grp.length; g++) {
      let idx = grp[g]
      if (idx !== best_idx) {
        assigned_cap_idxs.delete(idx)
        suppressed_cap_idxs.add(idx)
      }
    }
  }

  //Pass 3: Spatial clustering suppression over surviving capitals via 0.25-deg grid
  let active_cap_grid = new Map<number, number[]>()
  let active_cap_idxs: number[] = []
  for (let i = 0; i < candidate_indices.length; i++) {
    let idx = candidate_indices[i]
    if (is_capital[idx] !== 1 || suppressed_cap_idxs.has(idx))
      continue
    let c_lat = coords[idx*2]
    let c_lon = coords[idx*2 + 1]
    if (!Number.isFinite(c_lat) || !Number.isFinite(c_lon))
      continue
    active_cap_idxs.push(idx)
    let g_key = (Math.floor(c_lat*4) + 1024)*4096 + (Math.floor(c_lon*4) + 2048)
    let bucket = active_cap_grid.get(g_key)
    if (!bucket) {
      bucket = []
      active_cap_grid.set(g_key, bucket)
    }
    bucket.push(idx)
  }

  for (let a = 0; a < active_cap_idxs.length; a++) {
    let i = active_cap_idxs[a]
    if (suppressed_cap_idxs.has(i))
      continue
    let c1_lat = coords[i*2]
    let c1_lon = coords[i*2 + 1]
    let min_gy = Math.floor((c1_lat - proximity_radius)*4)
    let max_gy = Math.floor((c1_lat + proximity_radius)*4)
    let min_gx = Math.floor((c1_lon - proximity_radius)*4)
    let max_gx = Math.floor((c1_lon + proximity_radius)*4)

    for (let gy = min_gy; gy <= max_gy; gy++) {
      let row_k = (gy + 1024)*4096
      for (let gx = min_gx; gx <= max_gx; gx++) {
        let bucket = active_cap_grid.get(row_k + (gx + 2048))
        if (!bucket)
          continue
        for (let b = 0; b < bucket.length; b++) {
          let j = bucket[b]
          if (j <= i || suppressed_cap_idxs.has(j))
            continue
          let d = Math.hypot(c1_lon - coords[j*2 + 1], c1_lat - coords[j*2])
          if (d <= proximity_radius) {
            if (assigned_cap_idxs.has(i) && !assigned_cap_idxs.has(j)) {
              suppressed_cap_idxs.add(j)
            } else if (!assigned_cap_idxs.has(i) && assigned_cap_idxs.has(j)) {
              suppressed_cap_idxs.add(i)
              break
            } else if (pops[i] >= pops[j]) {
              suppressed_cap_idxs.add(j)
            } else {
              suppressed_cap_idxs.add(i)
              break
            }
          }
        }
        if (suppressed_cap_idxs.has(i))
          break
      }
      if (suppressed_cap_idxs.has(i))
        break
    }
  }

  //Pass 4: Strip suppressed capitals
  for (let idx of suppressed_cap_idxs) {
    if (!assigned_cap_idxs.has(idx))
      clearCapitalAt(idx)
  }

  //Return statement
  let out_result: ColumnarCapitalReconciliationResult = {
    cap_color_by_idx,
    cap_name_by_idx,
    cap_state_id_by_idx,
    is_capital,
  }
  if (!by_bl) {
    by_bl = new WeakMap()
    reconcile_result_cache.set(slice, by_bl)
  }
  if (!by_yr) {
    by_yr = new Map()
    by_bl.set(bl, by_yr)
  }
  by_yr.set(yr_key, out_result)
  return out_result
}
