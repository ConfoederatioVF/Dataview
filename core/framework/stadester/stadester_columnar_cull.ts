import {
  buildCullState,
  classifyPointInCull,
  collectActiveFineCells,
  CULL_FINE_COLS,
  CULL_FINE_ROWS,
  CULL_MACRO_COLS,
  type CullState,
} from './stadester_cull_classify.ts'
import { computeViewportBoundingBox } from './stadester_heuristics.ts'
import {
  ensureCachedEqualEarthXY,
  ensureCachedGlobeXYZ,
  getRegisteredSliceSpatialGrid,
  sortIndicesByU32KeyAsc,
  sortNonCapTopKBySidxDesc,
} from './stadester_layout_accel.ts'
import {
  collectActiveMacroCells,
  ensureSliceMacroGrid,
} from './stadester_macro_grid.ts'
import {
  getBBoxLonSpan,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'
import type { ColumnarSpatialGrid } from './stadester_worker_columnar.ts'

export interface ColumnarScreenspaceOptions {
  bleedScale?: number
  globeViewport?: any
  maxCities: number
  projection: string
  showCapitals: boolean
  viewState: any
  windowH: number
  windowW: number
}

export interface ColumnarScreenspaceResult {
  cap_run_end?: number
  is_pop_asc?: boolean
  is_two_desc_runs?: boolean
  on_screen_count: number
  selected_caps?: Uint32Array
  selected_idxs: Uint32Array
}

//Reusable module-scoped scratch buffers (zero per-frame heap allocations)
let cull_bleed_buf: Uint32Array = new Uint32Array(8192)
let cull_bleed_key: Uint32Array = new Uint32Array(8192)
let cull_bs_cut = new Int32Array(32768)
let cull_bs_hi = new Int32Array(32768)
let cull_bs_lo = new Int32Array(32768)
let cull_cap_buf: Uint32Array = new Uint32Array(512)
let cull_cell_cls = new Uint8Array(16384)
let cull_cell_fid = new Int32Array(16384)
let cull_cell_w = new Uint16Array(16384)
let cull_on_buf: Uint32Array = new Uint32Array(32768)
let cull_on_key: Uint32Array = new Uint32Array(32768)
let cull_out_buf: Uint32Array = new Uint32Array(0)
let cull_run_cls = new Uint8Array(32768)
let cull_run_end = new Int32Array(32768)
let cull_run_pos = new Int32Array(32768)
let cull_run_w = new Uint16Array(32768)
let cull_sel_gen = 1
let cull_sel_stamp = new Uint32Array(0)
let tmp_f32_1 = new Float32Array(1)
let tmp_u32_1 = new Uint32Array(tmp_f32_1.buffer)


/**
 * Binary-searches ascending `s_idx` array `arg0_gi[arg1_lo..arg2_hi)` for the first index `> arg3_s_thresh`.
 *
 * @returns {number}
 */
function upperBoundSidxAsc (
  arg0_gi: Uint32Array,
  arg1_lo: number,
  arg2_hi: number,
  arg3_s_thresh: number
): number {
  let lo = arg1_lo
  let hi = arg2_hi
  for (; lo < hi;) {
    let mid = (lo + hi) >>> 1
    if (arg0_gi[mid] <= arg3_s_thresh)
      lo = mid + 1
    else
      hi = mid
  }
  return lo
}


/**
 * Merges a small ascending-population array `arg1_small` (e.g. ~5-60 capitals) into a large ascending-population
 * array `arg0_large` (~4000 non-capitals) using binary search per small item + contiguous `.set()` copies,
 * doing O(|small| log |large|) `pops` reads instead of O(|large|) random DRAM misses!
 *
 * @returns {Uint32Array}
 */
function mergeSmallAscIntoLargeAsc (
  arg0_large: Uint32Array,
  arg1_small: Uint32Array,
  arg2_pops: Float32Array
): Uint32Array {
  let large = arg0_large
  let small = arg1_small
  let ll = large.length
  let ls = small.length
  if (ls === 0)
    return new Uint32Array(large)
  if (ll === 0)
    return new Uint32Array(small)
  if (ls*16 >= ll)
    return mergeTwoAscPopArrays(large, small, arg2_pops)

  let pops = arg2_pops
  let out = new Uint32Array(ll + ls)
  let prev = 0
  let w = 0
  for (let i = 0; i < ls; i++) {
    let sv = small[i]
    let sp = pops[sv]
    let lo = prev
    let hi = ll
    for (; lo < hi;) {
      let mid = (lo + hi) >>> 1
      if (pops[large[mid]] <= sp)
        lo = mid + 1
      else
        hi = mid
    }
    let chunk = lo - prev
    if (chunk > 16) {
      out.set(large.subarray(prev, lo), w)
      w += chunk
    } else {
      for (let k = prev; k < lo; k++)
        out[w++] = large[k]
    }
    out[w++] = sv
    prev = lo
  }
  if (prev < ll) {
    let rem = ll - prev
    if (rem > 16)
      out.set(large.subarray(prev, ll), w)
    else {
      for (let k = prev; k < ll; k++)
        out[w++] = large[k]
    }
  }
  return out
}


/**
 * Returns a generation-stamped Uint32Array mask of at least `arg0_n` entries without per-call allocations.
 *
 * @param {number} arg0_n
 *
 * @returns {{ gen: number; stamp: Uint32Array }}
 */
function acquireCullSelStamp (arg0_n: number): { gen: number; stamp: Uint32Array } {
  //Convert from parameters
  let n = arg0_n

  //Function body
  if (cull_sel_stamp.length < n) {
    cull_sel_stamp = new Uint32Array(n)
    cull_sel_gen = 1
  } else {
    cull_sel_gen++
    if (cull_sel_gen >= 0xFFFFFFFE) {
      cull_sel_stamp.fill(0)
      cull_sel_gen = 1
    }
  }

  //Return statement
  return { gen: cull_sel_gen, stamp: cull_sel_stamp }
}


/**
 * Ensures reusable scratch `Uint32Array` buffer `cull_on_buf` holds at least `arg0_min_len` elements.
 *
 * @param {number} arg0_min_len
 *
 * @returns {Uint32Array}
 */
function ensureOnBuf (arg0_min_len: number): Uint32Array {
  if (cull_on_buf.length < arg0_min_len) {
    let sz = Math.max(arg0_min_len, cull_on_buf.length*2)
    let next = new Uint32Array(sz)
    let next_k = new Uint32Array(sz)
    next.set(cull_on_buf)
    next_k.set(cull_on_key)
    cull_on_buf = next
    cull_on_key = next_k
  }
  return cull_on_buf
}


/**
 * Ensures reusable scratch `Uint32Array` buffer `cull_bleed_buf` holds at least `arg0_min_len` elements.
 *
 * @param {number} arg0_min_len
 *
 * @returns {Uint32Array}
 */
function ensureBleedBuf (arg0_min_len: number): Uint32Array {
  if (cull_bleed_buf.length < arg0_min_len) {
    let sz = Math.max(arg0_min_len, cull_bleed_buf.length*2)
    let next = new Uint32Array(sz)
    let next_k = new Uint32Array(sz)
    next.set(cull_bleed_buf)
    next_k.set(cull_bleed_key)
    cull_bleed_buf = next
    cull_bleed_key = next_k
  }
  return cull_bleed_buf
}


/**
 * Binary-searches descending `Float32` bit-patterns `arg0_u32[arg1_lo..arg2_hi)` for the first index `< arg3_u_thresh`.
 *
 * @param {Uint32Array} arg0_u32
 * @param {number} arg1_lo
 * @param {number} arg2_hi
 * @param {number} arg3_u_thresh
 *
 * @returns {number}
 */
function upperBoundPopU32Desc (
  arg0_u32: Uint32Array,
  arg1_lo: number,
  arg2_hi: number,
  arg3_u_thresh: number
): number {
  let lo = arg1_lo
  let hi = arg2_hi
  for (; lo < hi;) {
    let mid = (lo + hi) >>> 1
    if (arg0_u32[mid] >= arg3_u_thresh)
      lo = mid + 1
    else
      hi = mid
  }
  return lo
}


/**
 * Merges two ascending-population index arrays into a newly allocated ascending `Uint32Array`.
 *
 * @param {Uint32Array} arg0_a
 * @param {Uint32Array} arg1_b
 * @param {Float32Array} arg2_pops
 *
 * @returns {Uint32Array}
 */
function mergeTwoAscPopArrays (
  arg0_a: Uint32Array,
  arg1_b: Uint32Array,
  arg2_pops: Float32Array
): Uint32Array {
  let a = arg0_a
  let b = arg1_b
  let la = a.length
  let lb = b.length
  if (la === 0)
    return new Uint32Array(b)
  if (lb === 0)
    return new Uint32Array(a)

  let pops = arg2_pops
  let out = new Uint32Array(la + lb)
  let ia = 0
  let ib = 0
  let iw = 0
  for (; ia < la && ib < lb;) {
    let va = a[ia]
    let vb = b[ib]
    if (pops[va] <= pops[vb]) {
      out[iw++] = va
      ia++
    } else {
      out[iw++] = vb
      ib++
    }
  }
  if (ia < la)
    out.set(a.subarray(ia), iw)
  else if (ib < lb)
    out.set(b.subarray(ib), iw)
  return out
}


/**
 * Zero-heap bulk copy for unbounded (`maxCities <= 0`) or trivially under-budget viewports.
 *
 * @returns {ColumnarScreenspaceResult}
 */
function selectUnboundedFromCells (
  arg0_st: CullState,
  arg1_grid: ColumnarSpatialGrid,
  arg2_n: number,
  arg3_cell_count: number
): ColumnarScreenspaceResult {
  let cell_count = arg3_cell_count
  let grid = arg1_grid
  let n = arg2_n
  let st = arg0_st

  if (cull_out_buf.length < n)
    cull_out_buf = new Uint32Array(Math.max(n, cull_out_buf.length*2))
  let out_buf = cull_out_buf
  let out_len = 0
  let on_screen_count = 0
  let gi = grid.grid_indices
  let g_coords = grid.grid_coords
  let fine_offs = grid.fine_offs
  let fine_lens = grid.fine_lens

  let b_wrap = st.b_wrap
  let be = st.be
  let bn = st.bn
  let bs = st.bs
  let bw = st.bw
  let e_wrap = st.e_wrap
  let ee = st.ee
  let en = st.en
  let es = st.es
  let ew = st.ew
  let is_flat_merc = st.is_flat_merc

  for (let c = 0; c < cell_count; c++) {
    let fid = cull_cell_fid[c]
    let cell_cls = cull_cell_cls[c]
    let fo = fine_offs[fid]
    let fl = fine_lens[fid]
    if (cell_cls === 2) {
      out_buf.set(gi.subarray(fo, fo + fl), out_len)
      out_len += fl
      on_screen_count += fl
      continue
    }
    if (is_flat_merc) {
      for (let k = fo, ke = fo + fl; k < ke; k++) {
        let clat = g_coords[k*2]
        let clon = g_coords[k*2 + 1]
        if (clat < bs || clat > bn)
          continue
        if (!b_wrap ? (clon < bw || clon > be) : (clon < bw && clon > be))
          continue
        out_buf[out_len++] = gi[k]
        if (clat >= es && clat <= en && (!e_wrap ? (clon >= ew && clon <= ee) : (clon >= ew || clon <= ee)))
          on_screen_count++
      }
    } else {
      for (let k = fo, ke = fo + fl; k < ke; k++) {
        let s_idx = gi[k]
        let cls = classifyPointInCull(st, s_idx, g_coords[k*2], g_coords[k*2 + 1])
        if (cls === 2) {
          out_buf[out_len++] = s_idx
          on_screen_count++
        } else if (cls === 1) {
          out_buf[out_len++] = s_idx
        }
      }
    }
  }

  return {
    is_two_desc_runs: false,
    on_screen_count,
    selected_idxs: new Uint32Array(out_buf.subarray(0, out_len)),
  }
}


/**
 * Exact zero-heap Top-K selection across `arg6_cell_count` sorted cells (either `10°x10°` macro cells or
 * `2°x2°` fine cells) using IEEE-754 Float32 bit-pattern binary search, contiguous `memcpy` on interior cells,
 * L1-sequential boundary filtering, and single-pass MSB bucket top-K sort returning ascending painter's order.
 *
 * @returns {ColumnarScreenspaceResult}
 */
function selectTopKByPopThreshold (
  arg0_st: CullState,
  arg1_slice: StadesterColumnarSlice,
  arg2_is_cap: Uint8Array,
  arg3_grid: ColumnarSpatialGrid,
  arg4_max_cities: number,
  arg5_max_bleed: number,
  arg6_cell_count: number,
  arg7_preserve_capitals: boolean,
  arg8_gi: Uint32Array,
  arg9_g_coords: Float32Array,
  arg10_g_pops_u32: Uint32Array,
  arg11_cell_offs: Uint32Array,
  arg12_cell_lens: Uint32Array,
  arg13_cell_has_cap: Uint8Array
): ColumnarScreenspaceResult {
  let cell_count = arg6_cell_count
  let grid = arg3_grid
  let is_cap = arg2_is_cap
  let max_bleed = arg5_max_bleed
  let max_cities = arg4_max_cities
  let preserve_capitals = arg7_preserve_capitals
  let slice = arg1_slice
  let st = arg0_st

  let coords = slice.coords
  let pops = slice.pops
  let gi = arg8_gi
  let g_coords = arg9_g_coords
  let g_pops_u32 = arg10_g_pops_u32
  let fine_offs = arg11_cell_offs
  let fine_lens = arg12_cell_lens
  let fine_has_cap = arg13_cell_has_cap

  //1. Capitals pass (already globally sorted pop desc)
  let cap_on_screen = 0
  let cap_bleed = 0
  let cap_len = 0
  if (preserve_capitals) {
    let caps = grid.cap_indices
    if (cull_cap_buf.length < caps.length)
      cull_cap_buf = new Uint32Array(Math.max(caps.length, cull_cap_buf.length*2))
    for (let i = 0; i < caps.length && cap_on_screen < max_cities; i++) {
      let ci = caps[i]
      let cls = classifyPointInCull(st, ci, coords[ci*2], coords[ci*2 + 1])
      if (cls === 2) {
        cull_cap_buf[cap_len++] = ci
        cap_on_screen++
      } else if (cls === 1 && cap_bleed < max_bleed) {
        cull_cap_buf[cap_len++] = ci
        cap_bleed++
      }
    }
  }

  let rem_on = max_cities - cap_on_screen
  let rem_bleed = max_bleed - cap_bleed
  if (rem_on <= 0) {
    let cap_desc = new Uint32Array(cull_cap_buf.subarray(0, cap_len))
    return {
      cap_run_end: cap_len,
      is_two_desc_runs: true,
      on_screen_count: cap_on_screen,
      selected_caps: cap_desc,
      selected_idxs: cap_desc,
    }
  }

  let use_sidx_key = Boolean(grid.is_non_cap_desc && preserve_capitals)

  //2. Build sorted runs from active cells & find exact threshold bounds
  let run_count = 0
  let s_min = 0x7FFFFFFF
  let s_max = 0
  let u_min_pop = 0xFFFFFFFF
  let u_max_pop = 0
  for (let c = 0; c < cell_count; c++) {
    let fid = cull_cell_fid[c]
    let ccls = cull_cell_cls[c]
    let cw = cull_cell_w[c]
    let fo = fine_offs[fid]
    let fe = fo + fine_lens[fid]
    let has_c = fine_has_cap[fid] === 1
    if (preserve_capitals && has_c) {
      for (; fo < fe && is_cap[gi[fo]] === 1;)
        fo++
      if (fo >= fe)
        continue
      cull_run_pos[run_count] = fo
      cull_run_end[run_count] = fe
      cull_run_cls[run_count] = ccls
      cull_run_w[run_count] = cw
      if (use_sidx_key) {
        let sl = gi[fo]
        let sh = gi[fe - 1]
        if (sl < s_min)
          s_min = sl
        if (sh > s_max)
          s_max = sh
      } else {
        let uh = g_pops_u32[fo]
        let ul = g_pops_u32[fe - 1]
        if (uh > u_max_pop)
          u_max_pop = uh
        if (ul < u_min_pop)
          u_min_pop = ul
      }
      run_count++
    } else if (!preserve_capitals && has_c) {
      let split = fo
      for (; split < fe && is_cap[gi[split]] === 1;)
        split++
      if (split > fo) {
        cull_run_pos[run_count] = fo
        cull_run_end[run_count] = split
        cull_run_cls[run_count] = ccls
        cull_run_w[run_count] = cw
        let uh = g_pops_u32[fo]
        let ul = g_pops_u32[split - 1]
        if (uh > u_max_pop)
          u_max_pop = uh
        if (ul < u_min_pop)
          u_min_pop = ul
        run_count++
      }
      if (split < fe) {
        cull_run_pos[run_count] = split
        cull_run_end[run_count] = fe
        cull_run_cls[run_count] = ccls
        cull_run_w[run_count] = cw
        let uh = g_pops_u32[split]
        let ul = g_pops_u32[fe - 1]
        if (uh > u_max_pop)
          u_max_pop = uh
        if (ul < u_min_pop)
          u_min_pop = ul
        run_count++
      }
    } else {
      cull_run_pos[run_count] = fo
      cull_run_end[run_count] = fe
      cull_run_cls[run_count] = ccls
      cull_run_w[run_count] = cw
      if (use_sidx_key) {
        let sl = gi[fo]
        let sh = gi[fe - 1]
        if (sl < s_min)
          s_min = sl
        if (sh > s_max)
          s_max = sh
      } else {
        let uh = g_pops_u32[fo]
        let ul = g_pops_u32[fe - 1]
        if (uh > u_max_pop)
          u_max_pop = uh
        if (ul < u_min_pop)
          u_min_pop = ul
      }
      run_count++
    }
  }

  if (run_count === 0) {
    let cap_desc = new Uint32Array(cull_cap_buf.subarray(0, cap_len))
    return {
      cap_run_end: cap_len,
      is_two_desc_runs: true,
      on_screen_count: cap_on_screen,
      selected_caps: cap_desc,
      selected_idxs: cap_desc,
    }
  }

  //FAST CANONICAL PATH (is_non_cap_desc && preserve_capitals):
  //Every non-capital run is strictly ascending by s_idx (== exact descending pop)!
  //Bracket-narrowing parallel binary search keeps every run's [lo, hi) shrinking each step & eliminates Pass-0 BS!
  if (use_sidx_key) {
    let target_w_256 = Math.round(rem_on*1.12)*256
    for (let r = 0; r < run_count; r++) {
      cull_bs_lo[r] = cull_run_pos[r]
      cull_bs_hi[r] = cull_run_end[r]
    }
    let s_lo = s_min
    let s_hi = s_max
    for (let step = 0; step < 10 && s_lo < s_hi; step++) {
      let s_mid = (s_lo + s_hi) >>> 1
      let est_w256 = 0
      for (let r = 0; r < run_count; r++) {
        let lo = cull_bs_lo[r]
        let hi = cull_bs_hi[r]
        let cut: number
        if (lo >= hi || gi[lo] > s_mid)
          cut = lo
        else if (gi[hi - 1] <= s_mid)
          cut = hi
        else
          cut = upperBoundSidxAsc(gi, lo, hi, s_mid)
        cull_bs_cut[r] = cut
        let w = cull_run_w[r]
        if (w !== 0)
          est_w256 += (cut - cull_run_pos[r])*w
      }
      if (est_w256 >= target_w_256) {
        s_hi = s_mid
        for (let r = 0; r < run_count; r++)
          cull_bs_hi[r] = cull_bs_cut[r]
      } else {
        s_lo = s_mid + 1
        for (let r = 0; r < run_count; r++)
          cull_bs_lo[r] = cull_bs_cut[r]
      }
    }

    let on_len = 0
    let bleed_len = 0
    let s_thresh = s_hi
    let b_wrap = st.b_wrap
    let be = st.be
    let bn = st.bn
    let bs = st.bs
    let bw = st.bw
    let e_wrap = st.e_wrap
    let ee = st.ee
    let en = st.en
    let es = st.es
    let ew = st.ew
    let is_flat_merc = st.is_flat_merc
    let is_globe_mat = Boolean(st.is_globe && st.has_globe_mat)
    let is_cartesian = st.is_cartesian

    for (let pass = 0; pass < 4; pass++) {
      let ob = cull_on_buf
      let bb = cull_bleed_buf
      for (let r = 0; r < run_count; r++) {
        let p0 = cull_run_pos[r]
        let p1 = cull_run_end[r]
        let cut: number
        if (pass === 0) {
          cut = cull_bs_hi[r]
        } else {
          if (p0 >= p1 || gi[p0] > s_thresh)
            continue
          cut = gi[p1 - 1] <= s_thresh ? p1 : upperBoundSidxAsc(gi, p0, p1, s_thresh)
        }
        let cnt = cut - p0
        if (cnt <= 0)
          continue
        if (cull_run_cls[r] === 2) {
          if (on_len + cnt > ob.length)
            ob = ensureOnBuf(on_len + cnt)
          if (cnt > 48) {
            ob.set(gi.subarray(p0, cut), on_len)
            on_len += cnt
          } else {
            for (let k = p0; k < cut; k++)
              ob[on_len++] = gi[k]
          }
        } else if (is_flat_merc) {
          if (on_len + cnt > ob.length)
            ob = ensureOnBuf(on_len + cnt)
          if (bleed_len + cnt > bb.length)
            bb = ensureBleedBuf(bleed_len + cnt)
          for (let k = p0; k < cut; k++) {
            let clat = g_coords[k*2]
            let clon = g_coords[k*2 + 1]
            if (clat < bs || clat > bn)
              continue
            if (!b_wrap ? (clon < bw || clon > be) : (clon < bw && clon > be))
              continue
            if (clat >= es && clat <= en && (!e_wrap ? (clon >= ew && clon <= ee) : (clon >= ew || clon <= ee)))
              ob[on_len++] = gi[k]
            else
              bb[bleed_len++] = gi[k]
          }
        } else if (is_globe_mat) {
          if (on_len + cnt > ob.length)
            ob = ensureOnBuf(on_len + cnt)
          if (bleed_len + cnt > bb.length)
            bb = ensureBleedBuf(bleed_len + cnt)
          let g_arr = st.render_cache.globe_xyz
          let skip_bb = st.skip_globe_bbox_precheck
          let cam_len = st.cam_len
          let cam_nx = st.cam_nx
          let cam_ny = st.cam_ny
          let cam_nz = st.cam_nz
          let h_dot = st.horizon_dot
          let gp0 = st.g_p0
          let gp1 = st.g_p1
          let gp3 = st.g_p3
          let gp4 = st.g_p4
          let gp5 = st.g_p5
          let gp7 = st.g_p7
          let gp8 = st.g_p8
          let gp9 = st.g_p9
          let gp11 = st.g_p11
          let gp12 = st.g_p12
          let gp13 = st.g_p13
          let gp15 = st.g_p15
          let win_w = st.window_w
          let win_h = st.window_h
          let bpx = st.bleed_px_x
          let bpy = st.bleed_px_y
          for (let k = p0; k < cut; k++) {
            if (!skip_bb) {
              let clat = g_coords[k*2]
              if (clat < bs || clat > bn)
                continue
              let clon = g_coords[k*2 + 1]
              if (!b_wrap ? (clon < bw || clon > be) : (clon < bw && clon > be))
                continue
            }
            let s_idx = gi[k]
            let o3 = s_idx*3
            let ux: number
            let uy: number
            let uz: number
            if (g_arr && g_arr[o3] === g_arr[o3]) {
              ux = g_arr[o3]
              uy = g_arr[o3 + 1]
              uz = g_arr[o3 + 2]
            } else {
              g_arr = ensureCachedGlobeXYZ(st.render_cache, coords, s_idx)
              ux = g_arr[o3]
              uy = g_arr[o3 + 1]
              uz = g_arr[o3 + 2]
            }
            let vdot = cam_len > 0.001 ? (ux*cam_nx + uy*cam_ny + uz*cam_nz - h_dot) : 1.0
            if (vdot < -0.03)
              continue
            let w_clip = gp3*ux + gp7*uy + gp11*uz + gp15
            if (w_clip === 0)
              continue
            let inv_w = 1/w_clip
            let sx = (gp0*ux + gp4*uy + gp8*uz + gp12)*inv_w
            let sy = (gp1*ux + gp5*uy + gp9*uz + gp13)*inv_w
            if (sx !== sx || sy !== sy || sx < -bpx || sx > win_w + bpx || sy < -bpy || sy > win_h + bpy)
              continue
            if (vdot >= -0.005 && sx >= 0 && sx <= win_w && sy >= 0 && sy <= win_h)
              ob[on_len++] = s_idx
            else
              bb[bleed_len++] = s_idx
          }
        } else if (is_cartesian) {
          if (on_len + cnt > ob.length)
            ob = ensureOnBuf(on_len + cnt)
          if (bleed_len + cnt > bb.length)
            bb = ensureBleedBuf(bleed_len + cnt)
          let is_ee = st.is_equal_earth
          let ee_arr = is_ee ? st.render_cache.ee_xy : null
          let hw = st.half_w
          let hh = st.half_h
          let tx = st.target_x
          let ty = st.target_y
          let sc = st.scale
          let win_w = st.window_w
          let win_h = st.window_h
          let bpx = st.bleed_px_x
          let bpy = st.bleed_px_y
          for (let k = p0; k < cut; k++) {
            let clat = g_coords[k*2]
            let clon = g_coords[k*2 + 1]
            if (clat < bs || clat > bn)
              continue
            if (!b_wrap ? (clon < bw || clon > be) : (clon < bw && clon > be))
              continue
            let s_idx = gi[k]
            let px = clon
            let py = clat
            if (is_ee) {
              let o2 = s_idx*2
              if (ee_arr && ee_arr[o2] === ee_arr[o2]) {
                px = ee_arr[o2]
                py = ee_arr[o2 + 1]
              } else {
                ee_arr = ensureCachedEqualEarthXY(st.render_cache, coords, s_idx)
                px = ee_arr[o2]
                py = ee_arr[o2 + 1]
              }
            }
            let sx = hw + (px - tx)*sc
            let sy = hh - (py - ty)*sc
            if (sx < -bpx || sx > win_w + bpx || sy < -bpy || sy > win_h + bpy)
              continue
            if (sx >= 0 && sx <= win_w && sy >= 0 && sy <= win_h)
              ob[on_len++] = s_idx
            else
              bb[bleed_len++] = s_idx
          }
        } else {
          if (on_len + cnt > ob.length)
            ob = ensureOnBuf(on_len + cnt)
          if (bleed_len + cnt > bb.length)
            bb = ensureBleedBuf(bleed_len + cnt)
          for (let k = p0; k < cut; k++) {
            let s_idx = gi[k]
            let cls = classifyPointInCull(st, s_idx, g_coords[k*2], g_coords[k*2 + 1])
            if (cls === 2)
              ob[on_len++] = s_idx
            else if (cls === 1)
              bb[bleed_len++] = s_idx
          }
        }
        cull_run_pos[r] = cut
      }

      if (on_len >= rem_on || s_thresh >= s_max)
        break

      let need = rem_on - on_len
      let bnd_shift = pass === 0 ? 4 : 6
      let rem_total_all = 0
      for (let r = 0; r < run_count; r++)
        rem_total_all += Math.max(0, cull_run_end[r] - cull_run_pos[r])
      if (pass === 2 || rem_total_all <= need*4) {
        s_thresh = s_max
      } else {
        let a_lo = s_thresh + 1
        let a_hi = s_max
        for (let step = 0; step < 10 && a_lo < a_hi; step++) {
          let a_mid = (a_lo + a_hi) >>> 1
          let ic = 0
          let bc = 0
          for (let r = 0; r < run_count; r++) {
            let p0 = cull_run_pos[r]
            let p1 = cull_run_end[r]
            if (p0 >= p1 || gi[p0] > a_mid)
              continue
            let cut = gi[p1 - 1] <= a_mid ? p1 : upperBoundSidxAsc(gi, p0, p1, a_mid)
            if (cull_run_cls[r] === 2)
              ic += (cut - p0)
            else
              bc += (cut - p0)
          }
          if ((ic + (bc >>> bnd_shift)) >= need)
            a_hi = a_mid
          else
            a_lo = a_mid + 1
        }
        s_thresh = a_hi
      }
    }

    let sorted_non_cap = sortNonCapTopKBySidxDesc(cull_on_buf, on_len, rem_on, cull_bleed_buf, bleed_len, rem_bleed, slice.count)
    let cap_desc: Uint32Array | undefined = undefined
    let final_asc = sorted_non_cap.sorted_desc
    if (cap_len > 0) {
      cap_desc = new Uint32Array(cull_cap_buf.subarray(0, cap_len))
      let cap_asc = new Uint32Array(cap_len)
      for (let i = 0; i < cap_len; i++)
        cap_asc[i] = cap_desc[cap_len - 1 - i]
      final_asc = mergeSmallAscIntoLargeAsc(final_asc, cap_asc, pops)
    }

    return {
      is_pop_asc: true,
      on_screen_count: cap_on_screen + sorted_non_cap.on_kept,
      selected_caps: cap_desc,
      selected_idxs: final_asc,
    }
  }

  //3. 12-step IEEE-754 integer binary search using exact area-weighted boundary overlap!
  let target_w_256 = Math.round(rem_on*1.06)*256
  let u_lo = u_min_pop
  let u_hi = u_max_pop
  for (let step = 0; step < 12 && u_lo < u_hi; step++) {
    let u_mid = ((u_lo + u_hi) >>> 1) + ((u_lo + u_hi) & 1)
    let est_w256 = 0
    for (let r = 0; r < run_count; r++) {
      let w = cull_run_w[r]
      if (w === 0)
        continue
      let p0 = cull_run_pos[r]
      let p1 = cull_run_end[r]
      if (g_pops_u32[p0] < u_mid)
        continue
      let cut = g_pops_u32[p1 - 1] >= u_mid ? p1 : upperBoundPopU32Desc(g_pops_u32, p0, p1, u_mid)
      est_w256 += (cut - p0)*w
    }
    if (est_w256 >= target_w_256)
      u_lo = u_mid
    else
      u_hi = u_mid - 1
  }

  //4. Collect all on-screen & bleed items >= u_thresh alongside L1-sequential u32 keys (zero random pops reads!)
  let on_len = 0
  let bleed_len = 0
  let u_thresh = u_lo
  let b_wrap = st.b_wrap
  let be = st.be
  let bn = st.bn
  let bs = st.bs
  let bw = st.bw
  let e_wrap = st.e_wrap
  let ee = st.ee
  let en = st.en
  let es = st.es
  let ew = st.ew
  let is_flat_merc = st.is_flat_merc
  let is_globe_mat = Boolean(st.is_globe && st.has_globe_mat)
  let is_cartesian = st.is_cartesian

  for (let pass = 0; pass < 4; pass++) {
    let ob = cull_on_buf
    let ok = cull_on_key
    let bb = cull_bleed_buf
    let bk = cull_bleed_key
    for (let r = 0; r < run_count; r++) {
      let p0 = cull_run_pos[r]
      let p1 = cull_run_end[r]
      if (p0 >= p1 || g_pops_u32[p0] < u_thresh)
        continue
      let cut = g_pops_u32[p1 - 1] >= u_thresh ? p1 : upperBoundPopU32Desc(g_pops_u32, p0, p1, u_thresh)
      let cnt = cut - p0
      if (cnt <= 0)
        continue
      if (cull_run_cls[r] === 2) {
        if (on_len + cnt > ob.length) {
          ob = ensureOnBuf(on_len + cnt)
          ok = cull_on_key
        }
        ob.set(gi.subarray(p0, cut), on_len)
        ok.set(g_pops_u32.subarray(p0, cut), on_len)
        on_len += cnt
      } else if (is_flat_merc) {
        if (on_len + cnt > ob.length) {
          ob = ensureOnBuf(on_len + cnt)
          ok = cull_on_key
        }
        if (bleed_len + cnt > bb.length) {
          bb = ensureBleedBuf(bleed_len + cnt)
          bk = cull_bleed_key
        }
        for (let k = p0; k < cut; k++) {
          let clat = g_coords[k*2]
          let clon = g_coords[k*2 + 1]
          if (clat < bs || clat > bn)
            continue
          if (!b_wrap ? (clon < bw || clon > be) : (clon < bw && clon > be))
            continue
          if (clat >= es && clat <= en && (!e_wrap ? (clon >= ew && clon <= ee) : (clon >= ew || clon <= ee))) {
            ob[on_len] = gi[k]
            ok[on_len++] = g_pops_u32[k]
          } else {
            bb[bleed_len] = gi[k]
            bk[bleed_len++] = g_pops_u32[k]
          }
        }
      } else if (is_globe_mat) {
        if (on_len + cnt > ob.length) {
          ob = ensureOnBuf(on_len + cnt)
          ok = cull_on_key
        }
        if (bleed_len + cnt > bb.length) {
          bb = ensureBleedBuf(bleed_len + cnt)
          bk = cull_bleed_key
        }
        let g_arr = st.render_cache.globe_xyz
        let skip_bb = st.skip_globe_bbox_precheck
        let cam_len = st.cam_len
        let cam_nx = st.cam_nx
        let cam_ny = st.cam_ny
        let cam_nz = st.cam_nz
        let h_dot = st.horizon_dot
        let gp0 = st.g_p0
        let gp1 = st.g_p1
        let gp3 = st.g_p3
        let gp4 = st.g_p4
        let gp5 = st.g_p5
        let gp7 = st.g_p7
        let gp8 = st.g_p8
        let gp9 = st.g_p9
        let gp11 = st.g_p11
        let gp12 = st.g_p12
        let gp13 = st.g_p13
        let gp15 = st.g_p15
        let win_w = st.window_w
        let win_h = st.window_h
        let bpx = st.bleed_px_x
        let bpy = st.bleed_px_y
        for (let k = p0; k < cut; k++) {
          if (!skip_bb) {
            let clat = g_coords[k*2]
            if (clat < bs || clat > bn)
              continue
            let clon = g_coords[k*2 + 1]
            if (!b_wrap ? (clon < bw || clon > be) : (clon < bw && clon > be))
              continue
          }
          let s_idx = gi[k]
          let o3 = s_idx*3
          let ux: number
          let uy: number
          let uz: number
          if (g_arr && g_arr[o3] === g_arr[o3]) {
            ux = g_arr[o3]
            uy = g_arr[o3 + 1]
            uz = g_arr[o3 + 2]
          } else {
            g_arr = ensureCachedGlobeXYZ(st.render_cache, coords, s_idx)
            ux = g_arr[o3]
            uy = g_arr[o3 + 1]
            uz = g_arr[o3 + 2]
          }
          let vdot = cam_len > 0.001 ? (ux*cam_nx + uy*cam_ny + uz*cam_nz - h_dot) : 1.0
          if (vdot < -0.03)
            continue
          let w_clip = gp3*ux + gp7*uy + gp11*uz + gp15
          if (w_clip === 0)
            continue
          let inv_w = 1/w_clip
          let sx = (gp0*ux + gp4*uy + gp8*uz + gp12)*inv_w
          let sy = (gp1*ux + gp5*uy + gp9*uz + gp13)*inv_w
          if (sx !== sx || sy !== sy || sx < -bpx || sx > win_w + bpx || sy < -bpy || sy > win_h + bpy)
            continue
          if (vdot >= -0.005 && sx >= 0 && sx <= win_w && sy >= 0 && sy <= win_h) {
            ob[on_len] = s_idx
            ok[on_len++] = g_pops_u32[k]
          } else {
            bb[bleed_len] = s_idx
            bk[bleed_len++] = g_pops_u32[k]
          }
        }
      } else if (is_cartesian) {
        if (on_len + cnt > ob.length) {
          ob = ensureOnBuf(on_len + cnt)
          ok = cull_on_key
        }
        if (bleed_len + cnt > bb.length) {
          bb = ensureBleedBuf(bleed_len + cnt)
          bk = cull_bleed_key
        }
        let is_ee = st.is_equal_earth
        let ee_arr = is_ee ? st.render_cache.ee_xy : null
        let hw = st.half_w
        let hh = st.half_h
        let tx = st.target_x
        let ty = st.target_y
        let sc = st.scale
        let win_w = st.window_w
        let win_h = st.window_h
        let bpx = st.bleed_px_x
        let bpy = st.bleed_px_y
        for (let k = p0; k < cut; k++) {
          let clat = g_coords[k*2]
          let clon = g_coords[k*2 + 1]
          if (clat < bs || clat > bn)
            continue
          if (!b_wrap ? (clon < bw || clon > be) : (clon < bw && clon > be))
            continue
          let s_idx = gi[k]
          let px = clon
          let py = clat
          if (is_ee) {
            let o2 = s_idx*2
            if (ee_arr && ee_arr[o2] === ee_arr[o2]) {
              px = ee_arr[o2]
              py = ee_arr[o2 + 1]
            } else {
              ee_arr = ensureCachedEqualEarthXY(st.render_cache, coords, s_idx)
              px = ee_arr[o2]
              py = ee_arr[o2 + 1]
            }
          }
          let sx = hw + (px - tx)*sc
          let sy = hh - (py - ty)*sc
          if (sx < -bpx || sx > win_w + bpx || sy < -bpy || sy > win_h + bpy)
            continue
          if (sx >= 0 && sx <= win_w && sy >= 0 && sy <= win_h) {
            ob[on_len] = s_idx
            ok[on_len++] = g_pops_u32[k]
          } else {
            bb[bleed_len] = s_idx
            bk[bleed_len++] = g_pops_u32[k]
          }
        }
      } else {
        if (on_len + cnt > ob.length) {
          ob = ensureOnBuf(on_len + cnt)
          ok = cull_on_key
        }
        if (bleed_len + cnt > bb.length) {
          bb = ensureBleedBuf(bleed_len + cnt)
          bk = cull_bleed_key
        }
        for (let k = p0; k < cut; k++) {
          let s_idx = gi[k]
          let cls = classifyPointInCull(st, s_idx, g_coords[k*2], g_coords[k*2 + 1])
          if (cls === 2) {
            ob[on_len] = s_idx
            ok[on_len++] = g_pops_u32[k]
          } else if (cls === 1) {
            bb[bleed_len] = s_idx
            bk[bleed_len++] = g_pops_u32[k]
          }
        }
      }
      cull_run_pos[r] = cut
    }

    if (on_len >= rem_on || u_thresh <= u_min_pop)
      break

    //Ocean-heavy boundary undershoot: narrow threshold cleanly without dumping entire viewport
    let need = rem_on - on_len
    let bnd_shift = pass === 0 ? 4 : 6
    let s_lo = u_min_pop
    let s_hi = u_thresh - 1
    let rem_total_all = 0
    for (let r = 0; r < run_count; r++)
      rem_total_all += Math.max(0, cull_run_end[r] - cull_run_pos[r])
    if (pass === 2 || rem_total_all <= need*4) {
      u_thresh = u_min_pop
    } else {
      for (let step = 0; step < 10 && s_lo < s_hi; step++) {
        let s_mid = ((s_lo + s_hi) >>> 1) + ((s_lo + s_hi) & 1)
        let ic = 0
        let bc = 0
        for (let r = 0; r < run_count; r++) {
          let p0 = cull_run_pos[r]
          let p1 = cull_run_end[r]
          if (p0 >= p1 || g_pops_u32[p0] < s_mid)
            continue
          let cut = g_pops_u32[p1 - 1] >= s_mid ? p1 : upperBoundPopU32Desc(g_pops_u32, p0, p1, s_mid)
          if (cull_run_cls[r] === 2)
            ic += (cut - p0)
          else
            bc += (cut - p0)
        }
        if ((ic + (bc >>> bnd_shift)) >= need)
          s_lo = s_mid
        else
          s_hi = s_mid - 1
      }
      u_thresh = s_lo
    }
  }

  //5. Single-pass MSB bucket top-K sort on pre-collected u32 keys (zero random pops reads!)
  let top_on = sortIndicesByU32KeyAsc(cull_on_buf, cull_on_key, on_len, rem_on)
  let cutoff_u32 = 0
  if (on_len >= rem_on && top_on.length > 0) {
    tmp_f32_1[0] = pops[top_on[0]]
    cutoff_u32 = (tmp_u32_1[0] & 0x80000000) !== 0 ? 0 : tmp_u32_1[0]
  }

  let filtered_bleed_len = 0
  if (rem_bleed > 0 && bleed_len > 0) {
    let bb = cull_bleed_buf
    let bk = cull_bleed_key
    for (let i = 0; i < bleed_len; i++) {
      let kv = bk[i]
      if (kv >= cutoff_u32) {
        bb[filtered_bleed_len] = bb[i]
        bk[filtered_bleed_len++] = kv
      }
    }
  }
  let top_bleed: Uint32Array
  if (filtered_bleed_len === 0) {
    top_bleed = new Uint32Array(0)
  } else if (filtered_bleed_len > 1) {
    top_bleed = sortIndicesByU32KeyAsc(cull_bleed_buf, cull_bleed_key, filtered_bleed_len, rem_bleed)
  } else {
    top_bleed = new Uint32Array(cull_bleed_buf.subarray(0, 1))
  }

  let cap_desc: Uint32Array | undefined = undefined
  let extra_asc = top_bleed
  if (cap_len > 0) {
    cap_desc = new Uint32Array(cull_cap_buf.subarray(0, cap_len))
    let cap_asc = new Uint32Array(cap_len)
    for (let i = 0; i < cap_len; i++)
      cap_asc[i] = cap_desc[cap_len - 1 - i]
    extra_asc = top_bleed.length > 0 ? mergeTwoAscPopArrays(cap_asc, top_bleed, pops) : cap_asc
  }
  let final_asc = extra_asc.length > 0 ? mergeTwoAscPopArrays(top_on, extra_asc, pops) : new Uint32Array(top_on)

  return {
    is_pop_asc: true,
    on_screen_count: cap_on_screen + top_on.length,
    selected_caps: cap_desc,
    selected_idxs: final_asc,
  }
}


/**
 * Selects visible screenspace indices directly from a `StadesterColumnarSlice` without creating JS objects
 * or nested closure contexts.
 *
 * @param {StadesterColumnarSlice} arg0_slice
 * @param {Uint8Array} arg1_is_cap
 * @param {ColumnarScreenspaceOptions} arg2_req
 * @param {ColumnarSpatialGrid} [arg3_grid]
 *
 * @returns {ColumnarScreenspaceResult}
 */
export function selectColumnarScreenspaceIndices (
  arg0_slice: StadesterColumnarSlice,
  arg1_is_cap: Uint8Array,
  arg2_req: ColumnarScreenspaceOptions,
  arg3_grid?: ColumnarSpatialGrid
): ColumnarScreenspaceResult {
  //Convert from parameters
  let is_cap = arg1_is_cap
  let req = arg2_req
  let slice = arg0_slice

  //Declare local instance variables
  let coords = slice.coords
  let grid = arg3_grid ?? getRegisteredSliceSpatialGrid(slice, is_cap)
  let max_cities = req.maxCities
  let n = slice.count
  let pops = slice.pops
  let preserve_capitals = req.showCapitals
  let projection = req.projection
  let view_state = req.viewState
  let window_h = req.windowH
  let window_w = req.windowW

  //Guard clauses
  if (n === 0)
    return { on_screen_count: 0, selected_idxs: new Uint32Array(0) }

  //Function body
  let exact_bbox = computeViewportBoundingBox(view_state, projection, window_w, window_h, 1.0)
  let is_globe = projection === 'Globe'
  let is_zoomed = Boolean(view_state && (getBBoxLonSpan(exact_bbox[0], exact_bbox[2]) < 300 || (exact_bbox[3] - exact_bbox[1]) < 130))
  let use_filter = Boolean(view_state && (is_zoomed || is_globe))
  let on_screen_count = 0

  if (!use_filter) {
    let cap_cap = max_cities > 0 ? Math.min(n, max_cities) : n
    let out_idxs = new Uint32Array(cap_cap)

    if (max_cities <= 0 && grid && grid.grid_indices.length === n) {
      for (let i = 0; i < n; i++)
        out_idxs[i] = i
      return { on_screen_count: n, selected_idxs: out_idxs }
    }

    let use_cap_stamp = Boolean(preserve_capitals && max_cities > 0)
    let stamp_ctx = use_cap_stamp ? acquireCullSelStamp(n) : null
    let sel_flags = stamp_ctx ? stamp_ctx.stamp : null
    let sel_gen = stamp_ctx ? stamp_ctx.gen : 0
    let cap_run_end = 0

    if (sel_flags) {
      if (grid && grid.cap_indices.length > 0) {
        let caps = grid.cap_indices
        for (let i = 0; i < caps.length && on_screen_count < cap_cap; i++) {
          let ci = caps[i]
          sel_flags[ci] = sel_gen
          out_idxs[on_screen_count++] = ci
        }
      } else {
        for (let i = 0; i < n; i++) {
          if (on_screen_count >= cap_cap)
            break
          if (is_cap[i] !== 1)
            continue
          let lat = coords[i*2]
          let lon = coords[i*2 + 1]
          let pop = pops[i]
          if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
            continue
          sel_flags[i] = sel_gen
          out_idxs[on_screen_count++] = i
        }
      }
      cap_run_end = on_screen_count
    }

    for (let i = 0; i < n; i++) {
      if (max_cities > 0 && on_screen_count >= max_cities)
        break
      if (sel_flags && sel_flags[i] === sel_gen)
        continue
      let lat = coords[i*2]
      let lon = coords[i*2 + 1]
      let pop = pops[i]
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
        continue
      out_idxs[on_screen_count++] = i
    }

    let guaranteed_runs = Boolean(grid && grid.is_non_cap_desc && use_cap_stamp)
    return {
      cap_run_end: guaranteed_runs ? cap_run_end : undefined,
      is_two_desc_runs: guaranteed_runs ? true : undefined,
      on_screen_count,
      selected_idxs: out_idxs.subarray(0, on_screen_count),
    }
  }

  let bleed_scale = (req.bleedScale && req.bleedScale > 1.0) ? req.bleedScale : 1.08
  let max_bleed = max_cities > 0 ? Math.max(80, Math.round(max_cities*0.25)) : 0
  let st = buildCullState(slice, grid, projection, view_state, window_w, window_h, req.globeViewport, exact_bbox, bleed_scale)

  //Spatial-grid accelerated screenspace selection
  if (grid && grid.grid_indices.length > 0 && n > 512) {
    let min_cy: number
    let max_cy: number
    let lon_r0_min: number
    let lon_r0_max: number
    let lon_r1_min = 1
    let lon_r1_max = 0
    if (st.is_globe && st.skip_globe_bbox_precheck) {
      min_cy = 0
      max_cy = CULL_FINE_ROWS - 1
      lon_r0_min = 0
      lon_r0_max = CULL_FINE_COLS - 1
    } else {
      min_cy = Math.max(0, Math.min(CULL_FINE_ROWS - 1, Math.floor((st.bs + 90)*0.5)))
      max_cy = Math.max(0, Math.min(CULL_FINE_ROWS - 1, Math.floor((st.bn + 90)*0.5)))
      let raw_cx0 = Math.max(0, Math.min(CULL_FINE_COLS - 1, Math.floor((st.bw + 180)*0.5)))
      let raw_cx1 = Math.max(0, Math.min(CULL_FINE_COLS - 1, Math.floor((st.be + 180)*0.5)))
      if (!st.b_wrap) {
        lon_r0_min = raw_cx0
        lon_r0_max = raw_cx1
      } else {
        lon_r0_min = raw_cx0
        lon_r0_max = CULL_FINE_COLS - 1
        lon_r1_min = 0
        lon_r1_max = raw_cx1
      }
    }

    //Macro 10°x10° tier (~10-30 runs instead of 150-800 fine cells!) for regional/continental views
    let fine_lon_cols = (lon_r0_max - lon_r0_min + 1) + (lon_r1_min <= lon_r1_max ? (lon_r1_max - lon_r1_min + 1) : 0)
    let fine_bbox_cells = (max_cy - min_cy + 1)*fine_lon_cols
    if (n >= 20000 && max_cities > 0 && fine_bbox_cells >= 85) {
      let min_my = (min_cy*0.2) | 0
      let max_my = (max_cy*0.2) | 0
      let mx0_min = (lon_r0_min*0.2) | 0
      let mx0_max = (lon_r0_max*0.2) | 0
      let mx1_min = lon_r1_min <= lon_r1_max ? ((lon_r1_min*0.2) | 0) : 1
      let mx1_max = lon_r1_min <= lon_r1_max ? ((lon_r1_max*0.2) | 0) : 0
      let macro_cand = 0
      let rc = mx1_min <= mx1_max ? 2 : 1
      let mc = grid.macro_counts
      for (let my = min_my; my <= max_my; my++) {
        let mo = my*CULL_MACRO_COLS
        for (let r = 0; r < rc; r++) {
          let m0 = r === 0 ? mx0_min : mx1_min
          let m1 = r === 0 ? mx0_max : mx1_max
          for (let mx = m0; mx <= m1; mx++)
            macro_cand += mc[mo + mx]
        }
      }
      if (macro_cand > max_cities*2) {
        let mg = ensureSliceMacroGrid(slice, st.render_cache, grid, is_cap)
        let m_col = collectActiveMacroCells(st, mg, cull_cell_fid, cull_cell_cls, cull_cell_w, min_my, max_my, mx0_min, mx0_max, mx1_min, mx1_max)
        let allow_macro = Boolean(m_col.total_cand_pts > max_cities && (m_col.interior_pts > 0 || st.is_flat_merc || (st.is_cartesian && !st.is_equal_earth)))
        if (allow_macro) {
          return selectTopKByPopThreshold(
            st, slice, is_cap, grid, max_cities, max_bleed, m_col.cell_count, preserve_capitals,
            mg.macro_indices, mg.macro_coords, mg.macro_pops_u32, mg.macro_offs, mg.macro_lens, mg.macro_has_cap
          )
        }
      }
    }

    let collected = collectActiveFineCells(st, grid, cull_cell_fid, cull_cell_cls, cull_cell_w, min_cy, max_cy, lon_r0_min, lon_r0_max, lon_r1_min, lon_r1_max)
    let fits_all = Boolean(max_cities <= 0 || (collected.total_cand_pts <= max_cities && (collected.total_cand_pts - collected.interior_pts) <= max_bleed))
    if (fits_all)
      return selectUnboundedFromCells(st, grid, n, collected.cell_count)

    let fine_pops_u32 = new Uint32Array(grid.grid_pops.buffer, grid.grid_pops.byteOffset, grid.grid_pops.length)
    return selectTopKByPopThreshold(
      st, slice, is_cap, grid, max_cities, max_bleed, collected.cell_count, preserve_capitals,
      grid.grid_indices, grid.grid_coords, fine_pops_u32, grid.fine_offs, grid.fine_lens, grid.fine_has_cap
    )
  }

  //Fallback linear path for small slices or slices without a spatial grid
  let selected_list: number[] = []
  let bleed_count = 0
  let use_cap_stamp = Boolean(preserve_capitals && max_cities > 0)
  let stamp_ctx = use_cap_stamp ? acquireCullSelStamp(n) : null
  let sel_flags = stamp_ctx ? stamp_ctx.stamp : null
  let sel_gen = stamp_ctx ? stamp_ctx.gen : 0

  if (sel_flags) {
    for (let i = 0; i < n; i++) {
      if (on_screen_count >= max_cities)
        break
      if (is_cap[i] !== 1)
        continue
      let lat = coords[i*2]
      let lon = coords[i*2 + 1]
      let pop = pops[i]
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
        continue
      let cls = classifyPointInCull(st, i, lat, lon)
      if (cls === 2) {
        sel_flags[i] = sel_gen
        selected_list.push(i)
        on_screen_count++
      } else if (cls === 1 && bleed_count < max_bleed) {
        sel_flags[i] = sel_gen
        selected_list.push(i)
        bleed_count++
      }
    }
  }

  for (let i = 0; i < n; i++) {
    if (max_cities > 0 && on_screen_count >= max_cities)
      break
    if (sel_flags && sel_flags[i] === sel_gen)
      continue
    let lat = coords[i*2]
    let lon = coords[i*2 + 1]
    let pop = pops[i]
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(pop) || pop < 0.01)
      continue
    let cls = classifyPointInCull(st, i, lat, lon)
    if (cls === 2) {
      selected_list.push(i)
      on_screen_count++
    } else if (cls === 1 && (max_cities <= 0 || bleed_count < max_bleed)) {
      selected_list.push(i)
      bleed_count++
    }
  }

  //Return statement
  return {
    on_screen_count,
    selected_idxs: new Uint32Array(selected_list),
  }
}
