import {
  packColumnarStrings,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'
import type { WorkerCityInput } from './stadester_worker_columnar.ts'

let merge_hash_gen = 1
let merge_hash_slot_gen = new Uint32Array(0)
let merge_hash_slot_idx = new Int32Array(0)


/**
 * Adapts an array of `WorkerCityInput` JS objects into a `StadesterColumnarSlice`.
 *
 * @param {WorkerCityInput[]} arg0_cities
 *
 * @returns {StadesterColumnarSlice}
 */
export function convertWorkerCitiesToColumnar (arg0_cities: WorkerCityInput[]): StadesterColumnarSlice {
  let cities = arg0_cities
  let n = cities.length
  if (n === 0)
    return createEmptyColumnarSlice()

  let cap_color_by_idx = new Map<number, string>()
  let cap_name_by_idx = new Map<number, string>()
  let capitals = new Uint8Array(n)
  let coords = new Float32Array(n*2)
  let country_dict: string[] = []
  let country_ids = new Uint16Array(n)
  let country_map = new Map<string, number>()
  let growth = new Float32Array(n)
  let keys: string[] = new Array(n)
  let names: string[] = new Array(n)
  let other_by_idx = new Map<number, string[]>()
  let pops = new Float32Array(n)
  let region_dict: string[] = []
  let region_ids = new Uint16Array(n)
  let region_map = new Map<string, number>()
  let state_ids = new Int32Array(n)

  for (let i = 0; i < n; i++) {
    let c = cities[i]
    keys[i] = c.key || String(c.id || i)
    names[i] = c.name || ''
    coords[i*2] = c.coords ? c.coords[0] : 0
    coords[i*2 + 1] = c.coords ? c.coords[1] : 0
    pops[i] = c.population || 0
    growth[i] = c.growthRate || 0

    let is_cap = Boolean(c.isCapital || c.is_capital)
    capitals[i] = is_cap ? 1 : 0
    let raw_sid = Number(c.capitalStateId ?? c.capital_state_id)
    state_ids[i] = Number.isFinite(raw_sid) ? raw_sid : -1

    let raw_col = c.capitalColor || c.capital_color
    if (typeof raw_col === 'string' && raw_col)
      cap_color_by_idx.set(i, raw_col)
    else if (Array.isArray(raw_col) && raw_col.length >= 3)
      cap_color_by_idx.set(i, `#${Math.round(raw_col[0]).toString(16).padStart(2, '0')}${Math.round(raw_col[1]).toString(16).padStart(2, '0')}${Math.round(raw_col[2]).toString(16).padStart(2, '0')}`)

    let cap_of = c.capitalOf || c.capital_state_name
    if (cap_of)
      cap_name_by_idx.set(i, cap_of)

    if (c.country) {
      let cid = country_map.get(c.country)
      if (cid === undefined) {
        cid = country_dict.length < 65535 ? country_dict.length : 65535
        if (cid < 65535) {
          country_dict.push(c.country)
          country_map.set(c.country, cid)
        }
      }
      country_ids[i] = cid
    } else {
      country_ids[i] = 65535
    }

    if (c.region) {
      let rid = region_map.get(c.region)
      if (rid === undefined) {
        rid = region_dict.length < 65535 ? region_dict.length : 65535
        if (rid < 65535) {
          region_dict.push(c.region)
          region_map.set(c.region, rid)
        }
      }
      region_ids[i] = rid
    } else {
      region_ids[i] = 65535
    }

    if (Array.isArray(c.other_names) && c.other_names.length > 0)
      other_by_idx.set(i, c.other_names)
    else if (typeof c.other_names === 'string' && c.other_names)
      other_by_idx.set(i, [c.other_names])
  }

  let pk = packColumnarStrings(keys)
  let pn = packColumnarStrings(names)

  //Return statement
  return {
    cap_color_by_idx,
    cap_name_by_idx,
    capitals,
    coords,
    count: n,
    country_dict,
    country_ids,
    growth,
    key_buf: pk.buf,
    key_offsets: pk.offsets,
    name_buf: pn.buf,
    name_offsets: pn.offsets,
    other_by_idx,
    pops,
    region_dict,
    region_ids,
    state_ids,
  }
}


/**
 * Builds an empty `StadesterColumnarSlice` with zero rows.
 *
 * @returns {StadesterColumnarSlice}
 */
export function createEmptyColumnarSlice (): StadesterColumnarSlice {
  //Return statement
  return {
    cap_color_by_idx: new Map(),
    cap_name_by_idx: new Map(),
    capitals: new Uint8Array(0),
    coords: new Float32Array(0),
    count: 0,
    country_dict: [],
    country_ids: new Uint16Array(0),
    growth: new Float32Array(0),
    key_buf: new Uint8Array(0),
    key_offsets: new Uint32Array(1),
    name_buf: new Uint8Array(0),
    name_offsets: new Uint32Array(1),
    other_by_idx: new Map(),
    pops: new Float32Array(0),
    region_dict: [],
    region_ids: new Uint16Array(0),
    state_ids: new Int32Array(0),
  }
}


/**
 * Checks byte-for-byte equality between two UTF-8 byte ranges with zero string allocation.
 *
 * @param {Uint8Array} arg0_a
 * @param {number} arg1_a0
 * @param {number} arg2_a1
 * @param {Uint8Array} arg3_b
 * @param {number} arg4_b0
 * @param {number} arg5_b1
 *
 * @returns {boolean}
 */
function equalUtf8Range (
  arg0_a: Uint8Array,
  arg1_a0: number,
  arg2_a1: number,
  arg3_b: Uint8Array,
  arg4_b0: number,
  arg5_b1: number
): boolean {
  let len = arg2_a1 - arg1_a0
  if (len !== (arg5_b1 - arg4_b0))
    return false
  for (let i = 0; i < len; i++) {
    if (arg0_a[arg1_a0 + i] !== arg3_b[arg4_b0 + i])
      return false
  }

  //Return statement
  return true
}


/**
 * Computes a fast 32-bit FNV-1a hash directly over a raw UTF-8 byte slice without allocating JS strings.
 *
 * @param {Uint8Array} arg0_buf
 * @param {number} arg1_start
 * @param {number} arg2_end
 *
 * @returns {number}
 */
function hashUtf8Range (arg0_buf: Uint8Array, arg1_start: number, arg2_end: number): number {
  let h = 2166136261
  for (let i = arg1_start; i < arg2_end; i++) {
    h ^= arg0_buf[i]
    h = Math.imul(h, 16777619)
  }

  //Return statement
  return h >>> 0
}


/**
 * Merges a viewport-queried `StadesterColumnarSlice` with the global base slice, deduplicating by key
 * directly over raw UTF-8 bytes without decoding JS strings.
 *
 * @param {StadesterColumnarSlice} arg0_viewport
 * @param {StadesterColumnarSlice | null} arg1_base
 * @param {number} arg2_requested_max
 * @param {boolean} arg3_is_world_fetch
 * @param {boolean} [arg4_vp_is_complete=false]
 *
 * @returns {StadesterColumnarSlice}
 */
export function mergeColumnarActiveWithBase (
  arg0_viewport: StadesterColumnarSlice,
  arg1_base: StadesterColumnarSlice | null,
  arg2_requested_max: number,
  arg3_is_world_fetch: boolean,
  arg4_vp_is_complete: boolean = false
): StadesterColumnarSlice {
  let base = arg1_base
  let is_world = arg3_is_world_fetch
  let req_max = arg2_requested_max
  let vp = arg0_viewport

  if (!base || base.count === 0)
    return vp
  if (is_world && req_max > 0 && vp.count >= req_max)
    return vp
  if (is_world && req_max <= 0 && arg4_vp_is_complete && vp.count > 0)
    return vp
  if (vp.count === 0)
    return base

  let merge_cap: number
  if (req_max <= 0)
    merge_cap = 0
  else if (is_world)
    merge_cap = req_max
  else
    merge_cap = Math.max(req_max, vp.count) + Math.min(2000, base.count)

  //Bulk-preserve vp rows [0..vp_take) directly via TypedArray.set() and deduplicate base rows using a
  //zero-string-allocation raw UTF-8 FNV-1a open-addressing hash table.
  let vp_take = (merge_cap > 0 && vp.count > merge_cap) ? merge_cap : vp.count
  let vp_kbuf = vp.key_buf
  let vp_koffs = vp.key_offsets
  let base_kbuf = base.key_buf
  let base_koffs = base.key_offsets

  let tbl_sz = 1024
  let min_tbl = Math.max(1024, vp_take*2 + 64)
  for (; tbl_sz < min_tbl;)
    tbl_sz <<= 1
  if (merge_hash_slot_gen.length < tbl_sz) {
    merge_hash_slot_gen = new Uint32Array(tbl_sz)
    merge_hash_slot_idx = new Int32Array(tbl_sz)
    merge_hash_gen = 1
  } else {
    merge_hash_gen++
    if (merge_hash_gen >= 0xFFFFFFFE) {
      merge_hash_slot_gen.fill(0)
      merge_hash_gen = 1
    }
  }
  let h_gen = merge_hash_gen
  let h_mask = tbl_sz - 1
  let h_sgen = merge_hash_slot_gen
  let h_sidx = merge_hash_slot_idx

  for (let i = 0; i < vp_take; i++) {
    let ks = vp_koffs[i]
    let ke = vp_koffs[i + 1]
    let slot = hashUtf8Range(vp_kbuf, ks, ke) & h_mask
    for (; h_sgen[slot] === h_gen;)
      slot = (slot + 1) & h_mask
    h_sgen[slot] = h_gen
    h_sidx[slot] = i
  }

  let base_picked: number[] = []
  let base_extra_kb = 0
  let base_extra_nb = 0
  let base_noffs = base.name_offsets
  let max_base_extra = merge_cap > 0 ? Math.max(0, merge_cap - vp_take) : base.count

  if (max_base_extra > 0) {
    for (let i = 0; i < base.count; i++) {
      let bks = base_koffs[i]
      let bke = base_koffs[i + 1]
      let slot = hashUtf8Range(base_kbuf, bks, bke) & h_mask
      let dup = false
      for (; h_sgen[slot] === h_gen;) {
        let vi = h_sidx[slot]
        if (equalUtf8Range(base_kbuf, bks, bke, vp_kbuf, vp_koffs[vi], vp_koffs[vi + 1])) {
          dup = true
          break
        }
        slot = (slot + 1) & h_mask
      }
      if (!dup) {
        base_picked.push(i)
        base_extra_kb += bke - bks
        base_extra_nb += base_noffs[i + 1] - base_noffs[i]
        if (base_picked.length >= max_base_extra)
          break
      }
    }
  }

  let base_n = base_picked.length
  if (base_n === 0 && vp_take === vp.count)
    return vp

  let out_n = vp_take + base_n
  let vp_kb_len = vp_koffs[vp_take]
  let vp_nb_len = vp.name_offsets[vp_take]
  let tot_kb = vp_kb_len + base_extra_kb
  let tot_nb = vp_nb_len + base_extra_nb

  let capitals = new Uint8Array(out_n)
  let coords = new Float32Array(out_n*2)
  let country_dict: string[] = [...vp.country_dict]
  let country_ids = new Uint16Array(out_n)
  let country_map = new Map<string, number>()
  for (let i = 0; i < country_dict.length; i++)
    country_map.set(country_dict[i], i)
  let growth = new Float32Array(out_n)
  let key_buf = new Uint8Array(tot_kb)
  let key_offsets = new Uint32Array(out_n + 1)
  let name_buf = new Uint8Array(tot_nb)
  let name_offsets = new Uint32Array(out_n + 1)
  let pops = new Float32Array(out_n)
  let region_dict: string[] = [...vp.region_dict]
  let region_ids = new Uint16Array(out_n)
  let region_map = new Map<string, number>()
  for (let i = 0; i < region_dict.length; i++)
    region_map.set(region_dict[i], i)
  let state_ids = new Int32Array(out_n)
  let cap_color_by_idx = new Map<number, string>()
  let cap_name_by_idx = new Map<number, string>()
  let other_by_idx = new Map<number, string[]>()

  //1. Bulk memcpy vp prefix [0..vp_take) with native TypedArray.set()
  coords.set(vp.coords.subarray(0, vp_take*2), 0)
  pops.set(vp.pops.subarray(0, vp_take), 0)
  growth.set(vp.growth.subarray(0, vp_take), 0)
  capitals.set(vp.capitals.subarray(0, vp_take), 0)
  key_offsets.set(vp_koffs.subarray(0, vp_take), 0)
  name_offsets.set(vp.name_offsets.subarray(0, vp_take), 0)
  key_buf.set(vp_kbuf.subarray(0, vp_kb_len), 0)
  name_buf.set(vp.name_buf.subarray(0, vp_nb_len), 0)

  if (vp.cap_state_id_by_idx) {
    state_ids.fill(-1, 0, vp_take)
    for (let [k, v] of vp.cap_state_id_by_idx) {
      if (k < vp_take)
        state_ids[k] = v
    }
  } else if (vp.state_ids.length >= vp_take) {
    state_ids.set(vp.state_ids.subarray(0, vp_take), 0)
  } else {
    state_ids.fill(-1, 0, vp_take)
  }

  let vp_cids = vp.country_ids
  let vp_cdict_len = vp.country_dict.length
  let vp_c_u8 = vp_cids instanceof Uint8Array
  if (!vp_c_u8) {
    country_ids.set(vp_cids.subarray(0, vp_take), 0)
  } else {
    for (let i = 0; i < vp_take; i++) {
      let c = vp_cids[i]
      country_ids[i] = c < vp_cdict_len ? c : 65535
    }
  }

  let vp_rids = vp.region_ids
  let vp_rdict_len = vp.region_dict.length
  let vp_r_u8 = vp_rids instanceof Uint8Array
  if (!vp_r_u8) {
    region_ids.set(vp_rids.subarray(0, vp_take), 0)
  } else {
    for (let i = 0; i < vp_take; i++) {
      let r = vp_rids[i]
      region_ids[i] = r < vp_rdict_len ? r : 65535
    }
  }

  for (let [k, v] of vp.cap_color_by_idx) {
    if (k < vp_take)
      cap_color_by_idx.set(k, v)
  }
  for (let [k, v] of vp.cap_name_by_idx) {
    if (k < vp_take)
      cap_name_by_idx.set(k, v)
  }
  if (vp.other_by_idx.size > 0) {
    for (let [k, v] of vp.other_by_idx) {
      if (k < vp_take)
        other_by_idx.set(k, v)
    }
  }

  //2. Precompute dictionary remaps for base once (O(dict_size) instead of O(rows))
  let base_c_remap = new Uint16Array(base.country_dict.length)
  for (let i = 0; i < base.country_dict.length; i++) {
    let cs = base.country_dict[i]
    let mapped = country_map.get(cs)
    if (mapped === undefined) {
      mapped = country_dict.length < 65535 ? country_dict.length : 65535
      if (mapped < 65535) {
        country_dict.push(cs)
        country_map.set(cs, mapped)
      }
    }
    base_c_remap[i] = mapped
  }
  let base_r_remap = new Uint16Array(base.region_dict.length)
  for (let i = 0; i < base.region_dict.length; i++) {
    let rs = base.region_dict[i]
    let mapped = region_map.get(rs)
    if (mapped === undefined) {
      mapped = region_dict.length < 65535 ? region_dict.length : 65535
      if (mapped < 65535) {
        region_dict.push(rs)
        region_map.set(rs, mapped)
      }
    }
    base_r_remap[i] = mapped
  }

  //3. Append deduplicated base rows
  let base_nbuf = base.name_buf
  let base_cids = base.country_ids
  let base_rids = base.region_ids
  let base_coords = base.coords
  let base_pops = base.pops
  let base_growth = base.growth
  let base_caps = base.capitals
  let base_sid_map = base.cap_state_id_by_idx
  let base_sids = base.state_ids
  let base_cap_cols = base.cap_color_by_idx
  let base_cap_nms = base.cap_name_by_idx
  let base_has_other = base.other_by_idx.size > 0
  let base_other = base_has_other ? base.other_by_idx : null
  let k_cur = vp_kb_len
  let n_cur = vp_nb_len

  for (let x = 0; x < base_n; x++) {
    let i = vp_take + x
    let s_idx = base_picked[x]

    coords[i*2] = base_coords[s_idx*2]
    coords[i*2 + 1] = base_coords[s_idx*2 + 1]
    pops[i] = base_pops[s_idx]
    growth[i] = base_growth[s_idx]
    let is_c = base_caps[s_idx]
    capitals[i] = is_c
    state_ids[i] = is_c === 1
      ? (base_sid_map ? (base_sid_map.get(s_idx) ?? -1) : (s_idx < base_sids.length ? base_sids[s_idx] : -1))
      : -1

    let scid = base_cids[s_idx]
    country_ids[i] = scid < base_c_remap.length ? base_c_remap[scid] : 65535
    let srid = base_rids[s_idx]
    region_ids[i] = srid < base_r_remap.length ? base_r_remap[srid] : 65535

    if (is_c === 1) {
      let col = base_cap_cols.get(s_idx)
      if (col)
        cap_color_by_idx.set(i, col)
      let cname = base_cap_nms.get(s_idx)
      if (cname)
        cap_name_by_idx.set(i, cname)
    }
    if (base_other) {
      let on = base_other.get(s_idx)
      if (on)
        other_by_idx.set(i, on)
    }

    key_offsets[i] = k_cur
    let ks = base_koffs[s_idx]
    let ke = base_koffs[s_idx + 1]
    for (let b = ks; b < ke; b++)
      key_buf[k_cur++] = base_kbuf[b]

    name_offsets[i] = n_cur
    let ns = base_noffs[s_idx]
    let ne = base_noffs[s_idx + 1]
    for (let b = ns; b < ne; b++)
      name_buf[n_cur++] = base_nbuf[b]
  }
  key_offsets[out_n] = k_cur
  name_offsets[out_n] = n_cur

  //Return statement
  return {
    cap_color_by_idx,
    cap_name_by_idx,
    capitals,
    coords,
    count: out_n,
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


/**
 * Merges ordered columnar slices (e.g. from progressive `STADWIR3` stream chunks) into one contiguous slice
 * without decoding per-city JS strings or allocating per-city objects.
 *
 * @param {StadesterColumnarSlice[]} arg0_slices
 *
 * @returns {StadesterColumnarSlice}
 */
export function mergeOrderedColumnarSlices (arg0_slices: StadesterColumnarSlice[]): StadesterColumnarSlice {
  let slices = arg0_slices
  if (slices.length === 0)
    return createEmptyColumnarSlice()
  if (slices.length === 1)
    return slices[0]

  let total = 0
  let total_key_bytes = 0
  let total_name_bytes = 0
  let country_dict: string[] = []
  let country_map = new Map<string, number>()
  let region_dict: string[] = []
  let region_map = new Map<string, number>()

  for (let s = 0; s < slices.length; s++) {
    let sl = slices[s]
    total += sl.count
    total_key_bytes += sl.key_buf.byteLength
    total_name_bytes += sl.name_buf.byteLength
  }

  let capitals = new Uint8Array(total)
  let coords = new Float32Array(total*2)
  let country_ids = new Uint16Array(total)
  let growth = new Float32Array(total)
  let key_buf = new Uint8Array(total_key_bytes)
  let key_offsets = new Uint32Array(total + 1)
  let name_buf = new Uint8Array(total_name_bytes)
  let name_offsets = new Uint32Array(total + 1)
  let pops = new Float32Array(total)
  let region_ids = new Uint16Array(total)
  let state_ids = new Int32Array(total)
  let cap_color_by_idx = new Map<number, string>()
  let cap_name_by_idx = new Map<number, string>()
  let other_by_idx = new Map<number, string[]>()

  let cur_idx = 0
  let cur_kb = 0
  let cur_nb = 0

  for (let s = 0; s < slices.length; s++) {
    let sl = slices[s]
    let cnt = sl.count
    if (cnt === 0)
      continue

    let c_remap = new Uint16Array(sl.country_dict.length)
    for (let i = 0; i < sl.country_dict.length; i++) {
      let cs = sl.country_dict[i]
      let mapped = country_map.get(cs)
      if (mapped === undefined) {
        mapped = country_dict.length < 65535 ? country_dict.length : 65535
        if (mapped < 65535) {
          country_dict.push(cs)
          country_map.set(cs, mapped)
        }
      }
      c_remap[i] = mapped
    }

    let r_remap = new Uint16Array(sl.region_dict.length)
    for (let i = 0; i < sl.region_dict.length; i++) {
      let rs = sl.region_dict[i]
      let mapped = region_map.get(rs)
      if (mapped === undefined) {
        mapped = region_dict.length < 65535 ? region_dict.length : 65535
        if (mapped < 65535) {
          region_dict.push(rs)
          region_map.set(rs, mapped)
        }
      }
      r_remap[i] = mapped
    }

    coords.set(sl.coords, cur_idx*2)
    pops.set(sl.pops, cur_idx)
    growth.set(sl.growth, cur_idx)
    if (sl.cap_state_id_by_idx) {
      state_ids.fill(-1, cur_idx, cur_idx + cnt)
      for (let [k, v] of sl.cap_state_id_by_idx)
        state_ids[cur_idx + k] = v
    } else if (sl.state_ids.length >= cnt) {
      state_ids.set(sl.state_ids, cur_idx)
    } else {
      state_ids.fill(-1, cur_idx, cur_idx + cnt)
    }
    capitals.set(sl.capitals, cur_idx)
    key_buf.set(sl.key_buf, cur_kb)
    name_buf.set(sl.name_buf, cur_nb)

    for (let i = 0; i < cnt; i++) {
      key_offsets[cur_idx + i] = cur_kb + sl.key_offsets[i]
      name_offsets[cur_idx + i] = cur_nb + sl.name_offsets[i]
      let cid = sl.country_ids[i]
      country_ids[cur_idx + i] = cid < c_remap.length ? c_remap[cid] : 65535
      let rid = sl.region_ids[i]
      region_ids[cur_idx + i] = rid < r_remap.length ? r_remap[rid] : 65535
    }

    for (let [k, v] of sl.cap_color_by_idx)
      cap_color_by_idx.set(cur_idx + k, v)
    for (let [k, v] of sl.cap_name_by_idx)
      cap_name_by_idx.set(cur_idx + k, v)
    for (let [k, v] of sl.other_by_idx)
      other_by_idx.set(cur_idx + k, v)

    cur_idx += cnt
    cur_kb += sl.key_buf.byteLength
    cur_nb += sl.name_buf.byteLength
  }

  key_offsets[cur_idx] = cur_kb
  name_offsets[cur_idx] = cur_nb

  //Return statement
  return {
    cap_color_by_idx,
    cap_name_by_idx,
    capitals,
    coords,
    count: cur_idx,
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
