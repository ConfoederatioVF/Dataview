//Module-scoped reusable k-way spatial cell max-heap for label placement
let lheap_cap = new Uint8Array(16384)
let lheap_fid = new Int32Array(16384)
let lheap_pop = new Float32Array(16384)
let lheap_pos = new Int32Array(16384)
let lheap_sidx = new Int32Array(16384)

//Module-scoped reusable 1-pass MSB bucket + 3-pass fallback radix sort buffers
let CIURA_GAPS = [701, 301, 132, 57, 23, 10, 4, 1]
let bleed_b_cnt = new Uint32Array(2048)
let msb_cnt = new Uint32Array(8192)
let msb_keys = new Uint32Array(0)
let msb_off = new Uint32Array(8192)
let r10_c0 = new Uint32Array(1024)
let r10_c1 = new Uint32Array(1024)
let r10_tmp = new Uint32Array(0)
let radix_c0 = new Uint32Array(2048)
let radix_c1 = new Uint32Array(2048)
let radix_c2 = new Uint32Array(1024)
let radix_keys = new Uint32Array(0)
let radix_keys2 = new Uint32Array(0)
let radix_tmp = new Uint32Array(0)
let sidx_b_cnt = new Uint32Array(2048)
let sidx_b_off = new Uint32Array(2048)
let sub_c0 = new Uint32Array(256)
let sub_c1 = new Uint32Array(256)
let sub_ti = new Uint32Array(0)
let sub_tk = new Uint32Array(0)

//Module-scoped reusable generation-stamped slice->selection index map (replaces O(N) fill(-1) per frame)
let sel_pos_cur_gen = 1
let sel_pos_gen = new Uint32Array(0)
let sel_pos_val = new Int32Array(0)


/**
 * Ensures reusable k-way label heap scratch arrays hold at least `arg0_cap` entries.
 *
 * @param {number} arg0_cap
 *
 * @returns {{ cap: Uint8Array; fid: Int32Array; pop: Float32Array; pos: Int32Array; sidx: Int32Array }}
 */
export function acquireLabelHeapBuffers (arg0_cap: number): {
  cap: Uint8Array
  fid: Int32Array
  pop: Float32Array
  pos: Int32Array
  sidx: Int32Array
} {
  //Convert from parameters
  let cap = arg0_cap

  //Function body
  if (lheap_fid.length < cap) {
    let next_sz = Math.max(cap, lheap_fid.length*2)
    let n_cap = new Uint8Array(next_sz)
    let n_fid = new Int32Array(next_sz)
    let n_pop = new Float32Array(next_sz)
    let n_pos = new Int32Array(next_sz)
    let n_sidx = new Int32Array(next_sz)
    n_cap.set(lheap_cap)
    n_fid.set(lheap_fid)
    n_pop.set(lheap_pop)
    n_pos.set(lheap_pos)
    n_sidx.set(lheap_sidx)
    lheap_cap = n_cap
    lheap_fid = n_fid
    lheap_pop = n_pop
    lheap_pos = n_pos
    lheap_sidx = n_sidx
  }

  //Return statement
  return {
    cap: lheap_cap,
    fid: lheap_fid,
    pop: lheap_pop,
    pos: lheap_pos,
    sidx: lheap_sidx,
  }
}


/**
 * Acquires an O(1) generation-stamped `slice_idx -> selected_pos` table without per-frame `.fill(-1)`.
 *
 * @param {number} arg0_slice_count
 *
 * @returns {{ gen: number; gen_arr: Uint32Array; val_arr: Int32Array }}
 */
export function acquireSelPosStamp (
  arg0_slice_count: number
): { gen: number; gen_arr: Uint32Array; val_arr: Int32Array } {
  //Convert from parameters
  let n = arg0_slice_count

  //Function body
  if (sel_pos_gen.length < n) {
    sel_pos_gen = new Uint32Array(n)
    sel_pos_val = new Int32Array(n)
    sel_pos_cur_gen = 1
  } else {
    sel_pos_cur_gen++
    if (sel_pos_cur_gen >= 0xFFFFFFFE) {
      sel_pos_gen.fill(0)
      sel_pos_cur_gen = 1
    }
  }

  //Return statement
  return {
    gen: sel_pos_cur_gen,
    gen_arr: sel_pos_gen,
    val_arr: sel_pos_val,
  }
}


/**
 * Merges a small ascending-population array `arg1_small` (e.g. 5–60 capitals) into a large ascending-population
 * array `arg0_large` (~4000 non-capitals) using binary search per small item + contiguous `.set()` copies,
 * doing O(|small| log |large|) `pops` reads instead of O(|large|) random DRAM misses.
 *
 * @param {Uint32Array} arg0_large
 * @param {Uint32Array} arg1_small
 * @param {Float32Array} arg2_pops
 *
 * @returns {Uint32Array}
 */
export function mergeSmallAscIntoLargeAsc (
  arg0_large: Uint32Array,
  arg1_small: Uint32Array,
  arg2_pops: Float32Array
): Uint32Array {
  //Convert from parameters
  let large = arg0_large
  let pops = arg2_pops
  let small = arg1_small

  //Declare local instance variables
  let ll = large.length
  let ls = small.length

  //Guard clauses
  if (ls === 0)
    return new Uint32Array(large)
  if (ll === 0)
    return new Uint32Array(small)
  if (ls*16 >= ll)
    return mergeTwoAscPopArrays(large, small, pops)

  //Function body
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
      for (let x = prev; x < lo; x++)
        out[w++] = large[x]
    }
    out[w++] = sv
    prev = lo
  }
  if (prev < ll) {
    let rem = ll - prev
    if (rem > 16) {
      out.set(large.subarray(prev, ll), w)
    } else {
      for (let x = prev; x < ll; x++)
        out[w++] = large[x]
    }
  }

  //Return statement
  return out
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
export function mergeTwoAscPopArrays (
  arg0_a: Uint32Array,
  arg1_b: Uint32Array,
  arg2_pops: Float32Array
): Uint32Array {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b
  let pops = arg2_pops

  //Declare local instance variables
  let la = a.length
  let lb = b.length

  //Guard clauses
  if (la === 0)
    return new Uint32Array(b)
  if (lb === 0)
    return new Uint32Array(a)

  //Function body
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

  //Return statement
  return out
}


/**
 * Sorts slice indices ascending by positive Float32 population in O(N) using single-pass MSB bucketing
 * (with 3-pass LSD fallback). Reads `arg1_pops` once and returns an owned ascending `Uint32Array`.
 *
 * @param {Uint32Array} arg0_indices
 * @param {Float32Array} arg1_pops
 *
 * @returns {Uint32Array}
 */
export function radixSortIndicesByPopAsc (
  arg0_indices: Uint32Array,
  arg1_pops: Float32Array
): Uint32Array {
  //Convert from parameters
  let indices = arg0_indices
  let pops = arg1_pops

  //Declare local instance variables
  let n = indices.length

  //Guard clauses
  if (n <= 1) {
    let out = new Uint32Array(n)
    if (n === 1)
      out[0] = indices[0]
    return out
  }

  //Function body
  let pop_u32 = new Uint32Array(pops.buffer, pops.byteOffset, pops.length)
  if (radix_keys.length < n)
    radix_keys = new Uint32Array(Math.max(n, radix_keys.length*2, 4096))
  let keys = radix_keys
  for (let i = 0; i < n; i++) {
    let raw = pop_u32[indices[i]]
    keys[i] = (raw & 0x80000000) !== 0 ? 0 : raw
  }

  //Return statement
  return sortIndicesByU32KeyAsc(indices, keys, n, 0)
}


/**
 * Sorts a dense bucket `[arg2_lo..arg3_hi)` ascending by low 16 bits of `arg1_keys` via 2-pass 8-bit LSD radix.
 *
 * @param {Uint32Array} arg0_idxs
 * @param {Uint32Array} arg1_keys
 * @param {number} arg2_lo
 * @param {number} arg3_hi
 *
 * @returns {void}
 */
function radixSortSubBucketLow16 (
  arg0_idxs: Uint32Array,
  arg1_keys: Uint32Array,
  arg2_lo: number,
  arg3_hi: number
): void {
  let len = arg3_hi - arg2_lo
  if (sub_ti.length < len) {
    let sz = Math.max(len, sub_ti.length*2, 256)
    sub_ti = new Uint32Array(sz)
    sub_tk = new Uint32Array(sz)
  }
  sub_c0.fill(0)
  sub_c1.fill(0)
  let xor_d = 0
  let k0 = arg1_keys[arg2_lo]
  for (let i = arg2_lo; i < arg3_hi; i++) {
    let k = arg1_keys[i]
    xor_d |= (k ^ k0)
    sub_c0[k & 0xFF]++
    sub_c1[(k >>> 8) & 0xFF]++
  }
  if ((xor_d & 0xFFFF) === 0)
    return
  let p0 = (xor_d & 0xFF) !== 0
  let p1 = ((xor_d >>> 8) & 0xFF) !== 0
  if (p0 && p1) {
    let s0 = 0
    let s1 = 0
    for (let i = 0; i < 256; i++) {
      let c0 = sub_c0[i]
      sub_c0[i] = s0
      s0 += c0
      let c1 = sub_c1[i]
      sub_c1[i] = s1
      s1 += c1
    }
    for (let i = arg2_lo; i < arg3_hi; i++) {
      let k = arg1_keys[i]
      let d = sub_c0[k & 0xFF]++
      sub_ti[d] = arg0_idxs[i]
      sub_tk[d] = k
    }
    for (let i = 0; i < len; i++) {
      let k = sub_tk[i]
      let d = arg2_lo + sub_c1[(k >>> 8) & 0xFF]++
      arg0_idxs[d] = sub_ti[i]
      arg1_keys[d] = k
    }
  } else if (p0) {
    let s0 = 0
    for (let i = 0; i < 256; i++) {
      let c0 = sub_c0[i]
      sub_c0[i] = s0
      s0 += c0
    }
    for (let i = arg2_lo; i < arg3_hi; i++) {
      let k = arg1_keys[i]
      let d = sub_c0[k & 0xFF]++
      sub_ti[d] = arg0_idxs[i]
      sub_tk[d] = k
    }
    arg0_idxs.set(sub_ti.subarray(0, len), arg2_lo)
    arg1_keys.set(sub_tk.subarray(0, len), arg2_lo)
  } else {
    let s1 = 0
    for (let i = 0; i < 256; i++) {
      let c1 = sub_c1[i]
      sub_c1[i] = s1
      s1 += c1
    }
    for (let i = arg2_lo; i < arg3_hi; i++) {
      let k = arg1_keys[i]
      let d = sub_c1[(k >>> 8) & 0xFF]++
      sub_ti[d] = arg0_idxs[i]
      sub_tk[d] = k
    }
    arg0_idxs.set(sub_ti.subarray(0, len), arg2_lo)
    arg1_keys.set(sub_tk.subarray(0, len), arg2_lo)
  }
}


/**
 * In-place ascending Ciura-gap Shell sort for a small/medium `Uint32Array` range `[arg1_lo..arg2_hi)`.
 *
 * @param {Uint32Array} arg0_arr
 * @param {number} arg1_lo
 * @param {number} arg2_hi
 *
 * @returns {void}
 */
function shellSortU32Asc (arg0_arr: Uint32Array, arg1_lo: number, arg2_hi: number): void {
  let len = arg2_hi - arg1_lo
  if (len <= 1)
    return
  if (len <= 16) {
    for (let i = arg1_lo + 1; i < arg2_hi; i++) {
      let v = arg0_arr[i]
      let x = i - 1
      for (; x >= arg1_lo && arg0_arr[x] > v; x--)
        arg0_arr[x + 1] = arg0_arr[x]
      arg0_arr[x + 1] = v
    }
    return
  }
  for (let i = 0; i < CIURA_GAPS.length; i++) {
    let gap = CIURA_GAPS[i]
    if (gap >= len)
      continue
    for (let x = arg1_lo + gap; x < arg2_hi; x++) {
      let v = arg0_arr[x]
      let y = x
      for (; y >= arg1_lo + gap && arg0_arr[y - gap] > v; y -= gap)
        arg0_arr[y] = arg0_arr[y - gap]
      arg0_arr[y] = v
    }
  }
}


/**
 * In-place descending Ciura-gap Shell sort for a small/medium `Uint32Array` range `[arg1_lo..arg2_hi)`.
 *
 * @param {Uint32Array} arg0_arr
 * @param {number} arg1_lo
 * @param {number} arg2_hi
 *
 * @returns {void}
 */
function shellSortU32Desc (arg0_arr: Uint32Array, arg1_lo: number, arg2_hi: number): void {
  let len = arg2_hi - arg1_lo
  if (len <= 1)
    return
  if (len <= 16) {
    for (let i = arg1_lo + 1; i < arg2_hi; i++) {
      let v = arg0_arr[i]
      let x = i - 1
      for (; x >= arg1_lo && arg0_arr[x] < v; x--)
        arg0_arr[x + 1] = arg0_arr[x]
      arg0_arr[x + 1] = v
    }
    return
  }
  for (let i = 0; i < CIURA_GAPS.length; i++) {
    let gap = CIURA_GAPS[i]
    if (gap >= len)
      continue
    for (let x = arg1_lo + gap; x < arg2_hi; x++) {
      let v = arg0_arr[x]
      let y = x
      for (; y >= arg1_lo + gap && arg0_arr[y - gap] < v; y -= gap)
        arg0_arr[y] = arg0_arr[y - gap]
      arg0_arr[y] = v
    }
  }
}


/**
 * Single-pass MSB 16-bit bucket + L1 insertion sort for pre-collected `(indices, u32_keys)` with optional
 * exact `top_k` cutoff skipping (skips scattering/sorting buckets strictly below the top `arg3_top_k` elements).
 * Performs ZERO random reads into `slice.pops` and returns an owned ascending `Uint32Array`.
 *
 * @param {Uint32Array} arg0_indices
 * @param {Uint32Array} arg1_keys
 * @param {number} arg2_len
 * @param {number} [arg3_top_k=0]
 *
 * @returns {Uint32Array}
 */
export function sortIndicesByU32KeyAsc (
  arg0_indices: Uint32Array,
  arg1_keys: Uint32Array,
  arg2_len: number,
  arg3_top_k: number = 0
): Uint32Array {
  let idxs = arg0_indices
  let keys = arg1_keys
  let n = arg2_len
  let top_k = arg3_top_k

  if (n <= 1) {
    let single = new Uint32Array(n)
    if (n === 1)
      single[0] = idxs[0]
    return single
  }

  let b_min = 0xFFFF
  let b_max = 0
  for (let i = 0; i < n; i++) {
    let b = keys[i] >>> 16
    if (b < b_min)
      b_min = b
    if (b > b_max)
      b_max = b
  }

  let b_span = b_max - b_min + 1
  if (b_span <= 8192) {
    msb_cnt.fill(0, 0, b_span)
    for (let i = 0; i < n; i++)
      msb_cnt[(keys[i] >>> 16) - b_min]++

    let b_start = 0
    let keep_n = n
    if (top_k > 0 && n > top_k) {
      let acc = 0
      for (let b = b_span - 1; b >= 0; b--) {
        acc += msb_cnt[b]
        if (acc >= top_k) {
          b_start = b
          keep_n = acc
          break
        }
      }
    }

    let sum = 0
    for (let b = b_start; b < b_span; b++) {
      msb_off[b] = sum
      sum += msb_cnt[b]
    }

    if (msb_keys.length < keep_n)
      msb_keys = new Uint32Array(Math.max(keep_n, msb_keys.length*2, 4096))
    let out = new Uint32Array(keep_n)
    let ok = msb_keys

    if (b_start === 0) {
      for (let i = 0; i < n; i++) {
        let k = keys[i]
        let p = msb_off[(k >>> 16) - b_min]++
        out[p] = idxs[i]
        ok[p] = k
      }
    } else {
      let b_cut_abs = b_min + b_start
      for (let i = 0; i < n; i++) {
        let k = keys[i]
        let b_abs = k >>> 16
        if (b_abs < b_cut_abs)
          continue
        let p = msb_off[b_abs - b_min]++
        out[p] = idxs[i]
        ok[p] = k
      }
    }

    let cur = 0
    for (let b = b_start; b < b_span; b++) {
      let cnt = msb_cnt[b]
      if (cnt > 1) {
        let end = cur + cnt
        if (cnt <= 16) {
          for (let i = cur + 1; i < end; i++) {
            let kv = ok[i]
            let iv = out[i]
            let x = i - 1
            for (; x >= cur && ok[x] > kv; x--) {
              ok[x + 1] = ok[x]
              out[x + 1] = out[x]
            }
            ok[x + 1] = kv
            out[x + 1] = iv
          }
        } else if (cnt <= 192) {
          for (let gap = 13; gap > 0; gap = gap === 13 ? 4 : (gap === 4 ? 1 : 0)) {
            for (let i = cur + gap; i < end; i++) {
              let kv = ok[i]
              let iv = out[i]
              let x = i
              for (; x >= cur + gap && ok[x - gap] > kv; x -= gap) {
                ok[x] = ok[x - gap]
                out[x] = out[x - gap]
              }
              ok[x] = kv
              out[x] = iv
            }
          }
        } else {
          radixSortSubBucketLow16(out, ok, cur, end)
        }
      }
      cur += cnt
    }

    if (top_k > 0 && keep_n > top_k)
      return out.subarray(keep_n - top_k, keep_n)
    return out
  }

  //Fallback: 3-pass (11+11+10-bit) LSD radix sort for unusually wide key spans
  let out = new Uint32Array(n)
  if (radix_tmp.length < n) {
    let next_sz = Math.max(n, radix_tmp.length*2)
    radix_tmp = new Uint32Array(next_sz)
    radix_keys2 = new Uint32Array(next_sz)
  }
  let tmp = radix_tmp
  let tk = radix_keys2
  radix_c0.fill(0)
  radix_c1.fill(0)
  radix_c2.fill(0)
  for (let i = 0; i < n; i++) {
    let k = keys[i]
    radix_c0[k & 0x7FF]++
    radix_c1[(k >>> 11) & 0x7FF]++
    radix_c2[(k >>> 22) & 0x3FF]++
  }
  let s0 = 0
  for (let i = 0; i < 2048; i++) {
    let c = radix_c0[i]
    radix_c0[i] = s0
    s0 += c
  }
  let s1 = 0
  for (let i = 0; i < 2048; i++) {
    let c = radix_c1[i]
    radix_c1[i] = s1
    s1 += c
  }
  let s2 = 0
  for (let i = 0; i < 1024; i++) {
    let c = radix_c2[i]
    radix_c2[i] = s2
    s2 += c
  }
  for (let i = 0; i < n; i++) {
    let k = keys[i]
    let p = radix_c0[k & 0x7FF]++
    out[p] = idxs[i]
    tk[p] = k
  }
  for (let i = 0; i < n; i++) {
    let k = tk[i]
    let p = radix_c1[(k >>> 11) & 0x7FF]++
    tmp[p] = out[i]
    keys[p] = k
  }
  for (let i = 0; i < n; i++)
    out[radix_c2[(keys[i] >>> 22) & 0x3FF]++] = tmp[i]

  //Return statement
  return (top_k > 0 && n > top_k) ? out.subarray(n - top_k, n) : out
}


/**
 * Sorts an entire selection array descending by `s_idx` (equivalent to exact ascending population painter's order
 * when `grid.is_all_pop_desc` holds) in a 2-pass `10+10`-bit L1-resident LSD radix sort (ZERO `pops` reads,
 * ZERO comparisons).
 *
 * @param {Uint32Array} arg0_indices
 * @param {number} arg1_slice_n
 *
 * @returns {Uint32Array}
 */
export function sortIndicesDescBySidx (
  arg0_indices: Uint32Array,
  arg1_slice_n: number
): Uint32Array {
  let idxs = arg0_indices
  let n = idxs.length
  if (n <= 1)
    return new Uint32Array(idxs)

  if (arg1_slice_n <= 1048576) {
    let hi_buckets = ((arg1_slice_n + 1023) >>> 10)
    if (hi_buckets > 1024)
      hi_buckets = 1024
    let max_hi = hi_buckets - 1
    if (r10_tmp.length < n)
      r10_tmp = new Uint32Array(Math.max(n, r10_tmp.length*2, 4096))
    let tmp = r10_tmp
    let out = new Uint32Array(n)
    r10_c0.fill(0)
    r10_c1.fill(0, 0, hi_buckets)

    for (let i = 0; i < n; i++) {
      let v = idxs[i]
      r10_c0[1023 - (v & 0x3FF)]++
      r10_c1[max_hi - (v >>> 10)]++
    }
    let s0 = 0
    for (let i = 0; i < 1024; i++) {
      let c = r10_c0[i]
      r10_c0[i] = s0
      s0 += c
    }
    let s1 = 0
    for (let i = 0; i < hi_buckets; i++) {
      let c = r10_c1[i]
      r10_c1[i] = s1
      s1 += c
    }
    for (let i = 0; i < n; i++) {
      let v = idxs[i]
      tmp[r10_c0[1023 - (v & 0x3FF)]++] = v
    }
    for (let i = 0; i < n; i++) {
      let v = tmp[i]
      out[r10_c1[max_hi - (v >>> 10)]++] = v
    }
    return out
  }

  let out = new Uint32Array(idxs)
  out.sort((arg0_a, arg1_b) => arg1_b - arg0_a)

  //Return statement
  return out
}


/**
 * Single-pass exact Top-K + bleed + descending-`s_idx` (`pop asc, idx desc`) bucket sort for slices
 * where non-capitals are globally ordered by `(pop desc, s_idx asc)`.
 * Uses a `2,4 KB` L1-resident `s_idx >>> 9` histogram with ZERO `pops` reads and ZERO auxiliary key arrays.
 *
 * @param {Uint32Array} arg0_on_buf
 * @param {number} arg1_on_len
 * @param {number} arg2_rem_on
 * @param {Uint32Array} arg3_bleed_buf
 * @param {number} arg4_bleed_len
 * @param {number} arg5_rem_bleed
 * @param {number} arg6_slice_n
 *
 * @returns {{ on_kept: number; sorted_desc: Uint32Array }}
 */
export function sortNonCapTopKBySidxDesc (
  arg0_on_buf: Uint32Array,
  arg1_on_len: number,
  arg2_rem_on: number,
  arg3_bleed_buf: Uint32Array,
  arg4_bleed_len: number,
  arg5_rem_bleed: number,
  arg6_slice_n: number
): { on_kept: number; sorted_desc: Uint32Array } {
  let bleed_buf = arg3_bleed_buf
  let bleed_len = arg4_bleed_len
  let on_buf = arg0_on_buf
  let on_len = arg1_on_len
  let rem_bleed = arg5_rem_bleed
  let rem_on = arg2_rem_on

  if (on_len === 0 && (rem_bleed <= 0 || bleed_len === 0))
    return { on_kept: 0, sorted_desc: new Uint32Array(0) }

  let num_buckets = ((arg6_slice_n + 511) >>> 9) + 1
  if (sidx_b_cnt.length < num_buckets) {
    let next_b = Math.max(num_buckets, sidx_b_cnt.length*2)
    sidx_b_cnt = new Uint32Array(next_b)
    sidx_b_off = new Uint32Array(next_b)
    bleed_b_cnt = new Uint32Array(next_b)
  }

  //1. Histogram on-screen indices by (s_idx >>> 9) -> ascending bucket = descending pop!
  let b_min = num_buckets - 1
  let b_max = 0
  for (let i = 0; i < on_len; i++) {
    let b = on_buf[i] >>> 9
    if (b < b_min)
      b_min = b
    if (b > b_max)
      b_max = b
  }
  if (on_len === 0) {
    b_min = 0
    b_max = 0
  }
  sidx_b_cnt.fill(0, b_min, b_max + 1)
  for (let i = 0; i < on_len; i++)
    sidx_b_cnt[on_buf[i] >>> 9]++

  //2. Exact cutoff bucket b_cut for top rem_on smallest s_idx (largest pop)
  let b_cut = b_max
  let on_kept = on_len
  let cutoff_sidx = 0x7FFFFFFF
  let cut_bucket_need = 0
  if (on_len > rem_on) {
    let acc = 0
    for (let b = b_min; b <= b_max; b++) {
      let c = sidx_b_cnt[b]
      if (acc + c >= rem_on) {
        b_cut = b
        cut_bucket_need = rem_on - acc
        on_kept = rem_on
        break
      }
      acc += c
    }
    let cb_len = sidx_b_cnt[b_cut]
    if (cb_len > 0) {
      if (radix_tmp.length < cb_len)
        radix_tmp = new Uint32Array(Math.max(cb_len, radix_tmp.length*2, 512))
      let cb_arr = radix_tmp
      let w = 0
      for (let i = 0; i < on_len; i++) {
        let v = on_buf[i]
        if ((v >>> 9) === b_cut)
          cb_arr[w++] = v
      }
      shellSortU32Asc(cb_arr, 0, cb_len)
      cutoff_sidx = cb_arr[cut_bucket_need - 1]
    }
    sidx_b_cnt[b_cut] = cut_bucket_need
  }

  //3. Filter bleed <= cutoff_sidx (and cap at rem_bleed smallest s_idx via O(B) bucket cut)
  let bleed_kept = 0
  let bleed_max_sidx = cutoff_sidx
  let bleed_min_b = b_min
  let bleed_max_b = b_cut
  if (rem_bleed > 0 && bleed_len > 0) {
    let f_len = 0
    let fb_min = num_buckets - 1
    let fb_max = 0
    for (let i = 0; i < bleed_len; i++) {
      let v = bleed_buf[i]
      if (v <= cutoff_sidx) {
        bleed_buf[f_len++] = v
        let b = v >>> 9
        if (b < fb_min)
          fb_min = b
        if (b > fb_max)
          fb_max = b
      }
    }
    if (f_len > rem_bleed) {
      bleed_b_cnt.fill(0, fb_min, fb_max + 1)
      for (let i = 0; i < f_len; i++)
        bleed_b_cnt[bleed_buf[i] >>> 9]++
      let acc = 0
      let bb_cut = fb_max
      let bb_need = 0
      for (let b = fb_min; b <= fb_max; b++) {
        let c = bleed_b_cnt[b]
        if (acc + c >= rem_bleed) {
          bb_cut = b
          bb_need = rem_bleed - acc
          break
        }
        acc += c
      }
      let bcb_len = bleed_b_cnt[bb_cut]
      if (radix_tmp.length < bcb_len)
        radix_tmp = new Uint32Array(Math.max(bcb_len, radix_tmp.length*2, 512))
      let bcb_arr = radix_tmp
      let bw = 0
      for (let i = 0; i < f_len; i++) {
        let v = bleed_buf[i]
        if ((v >>> 9) === bb_cut)
          bcb_arr[bw++] = v
      }
      shellSortU32Asc(bcb_arr, 0, bcb_len)
      bleed_max_sidx = bcb_arr[bb_need - 1]
      let k_len = 0
      for (let i = 0; i < f_len; i++) {
        let v = bleed_buf[i]
        if (v <= bleed_max_sidx)
          bleed_buf[k_len++] = v
      }
      f_len = k_len
    }
    bleed_kept = f_len
    for (let i = 0; i < f_len; i++) {
      let b = bleed_buf[i] >>> 9
      if (b < bleed_min_b) {
        sidx_b_cnt.fill(0, b, bleed_min_b)
        bleed_min_b = b
      }
      if (b > bleed_max_b) {
        sidx_b_cnt.fill(0, bleed_max_b + 1, b + 1)
        bleed_max_b = b
      }
      sidx_b_cnt[b]++
    }
  }

  let total_out = on_kept + bleed_kept
  if (total_out === 0)
    return { on_kept: 0, sorted_desc: new Uint32Array(0) }

  //4. Reverse prefix sum: highest bucket (smallest pop) -> lowest bucket (largest pop) = exact s_idx DESC!
  let sum = 0
  for (let b = bleed_max_b; b >= bleed_min_b; b--) {
    sidx_b_off[b] = sum
    sum += sidx_b_cnt[b]
  }

  let out = new Uint32Array(total_out)
  if (on_len > rem_on) {
    for (let i = 0; i < on_len; i++) {
      let v = on_buf[i]
      if (v <= cutoff_sidx)
        out[sidx_b_off[v >>> 9]++] = v
    }
  } else {
    for (let i = 0; i < on_len; i++) {
      let v = on_buf[i]
      out[sidx_b_off[v >>> 9]++] = v
    }
  }
  for (let i = 0; i < bleed_kept; i++) {
    let v = bleed_buf[i]
    if (v <= bleed_max_sidx)
      out[sidx_b_off[v >>> 9]++] = v
  }

  //5. Sort each tiny bucket descending by s_idx in L1 cache!
  let cur = 0
  for (let b = bleed_max_b; b >= bleed_min_b; b--) {
    let cnt = sidx_b_cnt[b]
    if (cnt > 1)
      shellSortU32Desc(out, cur, cur + cnt)
    cur += cnt
  }

  //Return statement
  return { on_kept, sorted_desc: out }
}
