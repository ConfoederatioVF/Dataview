import {
  classifyPointInCull,
  type CullState,
} from './stadester_cull_classify.ts'
import type { ColumnarScreenspaceResult } from './stadester_columnar_cull.ts'
import {
  ensureCachedEqualEarthXY,
  ensureCachedGlobeXYZ,
} from './stadester_layout_accel.ts'
import {
  mergeSmallAscIntoLargeAsc,
  mergeTwoAscPopArrays,
  sortIndicesByU32KeyAsc,
  sortNonCapTopKBySidxDesc,
} from './stadester_radix_sort.ts'
import type { StadesterColumnarSlice } from './stadester_wire_decoder.ts'
import type { ColumnarSpatialGrid } from './stadester_worker_columnar.ts'

//Reusable module-scoped scratch buffers (zero per-frame heap allocations)
let cull_bleed_buf: Uint32Array = new Uint32Array(8192)
let cull_bleed_key: Uint32Array = new Uint32Array(8192)
let cull_cap_buf: Uint32Array = new Uint32Array(512)
let cull_on_buf: Uint32Array = new Uint32Array(32768)
let cull_on_key: Uint32Array = new Uint32Array(32768)
let cull_run_cls = new Uint8Array(32768)
let cull_run_end = new Int32Array(32768)
let cull_run_pos = new Int32Array(32768)
let cull_run_w = new Uint16Array(32768)
let tmp_f32_1 = new Float32Array(1)
let tmp_u32_1 = new Uint32Array(tmp_f32_1.buffer)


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

  //Return statement
  return cull_bleed_buf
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

  //Return statement
  return cull_on_buf
}


/**
 * Exact zero-heap Top-K selection across `arg6_cell_count` sorted cells (either `10°x10°` macro cells or
 * `2°x2°` fine cells) using canonical `s_idx` or IEEE-754 Float32 bit-pattern binary search, contiguous `memcpy`
 * on interior cells, L1-sequential boundary filtering, and single-pass bucket top-K sort returning ascending painter's order.
 *
 * @returns {ColumnarScreenspaceResult}
 */
export function selectTopKByPopThreshold (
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
  arg13_cell_has_cap: Uint8Array,
  arg14_cell_fid: Int32Array,
  arg15_cell_cls: Uint8Array,
  arg16_cell_w: Uint16Array
): ColumnarScreenspaceResult {
  //Convert from parameters
  let cell_cls = arg15_cell_cls
  let cell_count = arg6_cell_count
  let cell_fid = arg14_cell_fid
  let cell_w = arg16_cell_w
  let fine_has_cap = arg13_cell_has_cap
  let fine_lens = arg12_cell_lens
  let fine_offs = arg11_cell_offs
  let g_coords = arg9_g_coords
  let g_pops_u32 = arg10_g_pops_u32
  let gi = arg8_gi
  let grid = arg3_grid
  let is_cap = arg2_is_cap
  let max_bleed = arg5_max_bleed
  let max_cities = arg4_max_cities
  let preserve_capitals = arg7_preserve_capitals
  let slice = arg1_slice
  let st = arg0_st

  //Declare local instance variables
  let coords = slice.coords
  let pops = slice.pops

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
    let fid = cell_fid[c]
    let ccls = cell_cls[c]
    let cw = cell_w[c]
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
  //ZERO g_pops_u32 reads, ZERO key arrays, 1-pass 2.4KB L1 bucket sort, O(caps log K) merge!
  if (use_sidx_key) {
    let target_w_256 = Math.round(rem_on*1.12)*256
    let s_lo = s_min
    let s_hi = s_max
    for (let step = 0; step < 10 && s_lo < s_hi; step++) {
      let s_mid = (s_lo + s_hi) >>> 1
      let est_w256 = 0
      for (let r = 0; r < run_count; r++) {
        let w = cull_run_w[r]
        if (w === 0)
          continue
        let p0 = cull_run_pos[r]
        let p1 = cull_run_end[r]
        if (gi[p0] > s_mid)
          continue
        let cut = gi[p1 - 1] <= s_mid ? p1 : upperBoundSidxAsc(gi, p0, p1, s_mid)
        est_w256 += (cut - p0)*w
      }
      if (est_w256 >= target_w_256)
        s_hi = s_mid
      else
        s_lo = s_mid + 1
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
        if (p0 >= p1 || gi[p0] > s_thresh)
          continue
        let cut = gi[p1 - 1] <= s_thresh ? p1 : upperBoundSidxAsc(gi, p0, p1, s_thresh)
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

  //Return statement
  return {
    is_pop_asc: true,
    on_screen_count: cap_on_screen + top_on.length,
    selected_caps: cap_desc,
    selected_idxs: final_asc,
  }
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

  //Return statement
  return lo
}


/**
 * Binary-searches ascending `s_idx` array `arg0_gi[arg1_lo..arg2_hi)` for the first index `> arg3_s_thresh`.
 *
 * @param {Uint32Array} arg0_gi
 * @param {number} arg1_lo
 * @param {number} arg2_hi
 * @param {number} arg3_s_thresh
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

  //Return statement
  return lo
}
