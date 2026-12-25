import {
  getBinaryMaxTemporalGap,
  type BinaryDatasetStore,
} from './stadester_binary_format.ts'

//Module-scoped reusable radix scratch buffers for O(N) cell sorting
let cell_radix_buf = new ArrayBuffer(4)
let cell_radix_counts = new Uint32Array(256)
let cell_radix_f32 = new Float32Array(cell_radix_buf)
let cell_radix_keys = new Uint32Array(0)
let cell_radix_tmp_keys = new Uint32Array(0)
let cell_radix_tmp_ord = new Uint32Array(0)
let cell_radix_u32 = new Uint32Array(cell_radix_buf)


/**
 * Computes continuous annual growth rate directly from flat TypedArrays with zero array/object allocations.
 * Uses inline 4-element sorting network for the local median splice filter, matching `computeBinaryGrowthRate` bit-for-bit.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_city_idx
 * @param {number} arg2_target_year
 *
 * @returns {number}
 */
export function fastComputeGrowthRate (
  arg0_store: BinaryDatasetStore,
  arg1_city_idx: number,
  arg2_target_year: number
): number {
  //Convert from parameters
  let store = arg0_store
  let city_idx = arg1_city_idx
  let target_year = arg2_target_year

  //Declare local instance variables
  let n = store.pop_len[city_idx]

  //Guard clauses
  if (n < 2)
    return 0

  //Function body
  let off = store.pop_offset[city_idx]
  let vals = store.pop_vals
  let years = store.pop_years
  let idx: number

  if (target_year <= years[off]) {
    idx = 1
  } else if (target_year >= years[off + n - 1]) {
    idx = n - 1
  } else if (n >= 2 && target_year === years[off + n - 2]) {
    idx = n - 2
  } else {
    let hi = n
    let lo = 0
    for (let i = 0; i < 32 && lo < hi; i++) {
      let mid = (lo + hi) >>> 1
      if (years[off + mid] < target_year)
        lo = mid + 1
      else
        hi = mid
    }
    idx = Math.max(1, Math.min(n - 1, lo))
  }

  let y0 = years[off + idx - 1]
  let y1 = years[off + idx]
  let p0 = vals[off + idx - 1] || 0
  let p1 = vals[off + idx] || 0
  let dt_main = y1 - y0

  if (p0 < 0.01 || p1 < 0.01 || dt_main <= 0)
    return 0

  if (dt_main > 200 && dt_main > getBinaryMaxTemporalGap(y0, y1))
    return 0

  let raw_rate: number
  if (dt_main === 1) {
    raw_rate = p1/p0 - 1
  } else if (dt_main === 2) {
    raw_rate = Math.sqrt(p1/p0) - 1
  } else {
    raw_rate = Math.exp(Math.log(p1/p0)/dt_main) - 1
  }

  if (dt_main <= 2) {
    let end_k = Math.min(idx + 1, n - 1)
    let start_k = Math.max(idx - 2, 1)
    let r0 = 0
    let r1 = 0
    let r2 = 0
    let r3 = 0
    let w_cnt = 0

    for (let i = start_k; i <= end_k; i++) {
      let wy0 = years[off + i - 1]
      let wy1 = years[off + i]
      let wdt = wy1 - wy0
      let wp0 = vals[off + i - 1] || 0
      let wp1 = vals[off + i] || 0
      if (wdt > 0 && wdt <= 2 && wp0 >= 0.01 && wp1 >= 0.01) {
        let rv = (wdt === 1)
          ? wp1/wp0 - 1
          : Math.sqrt(wp1/wp0) - 1
        if (w_cnt === 0) {
          r0 = rv
        } else if (w_cnt === 1) {
          r1 = rv
        } else if (w_cnt === 2) {
          r2 = rv
        } else {
          r3 = rv
        }
        w_cnt++
      }
    }

    if (w_cnt === 3) {
      if (r0 > r1) {
        let t = r0
        r0 = r1
        r1 = t
      }
      if (r1 > r2) {
        let t = r1
        r1 = r2
        r2 = t
      }
      if (r0 > r1) {
        let t = r0
        r0 = r1
        r1 = t
      }
      if (Math.abs(raw_rate - r1) > 0.015)
        return r1
    } else if (w_cnt >= 4) {
      if (r0 > r1) {
        let t = r0
        r0 = r1
        r1 = t
      }
      if (r2 > r3) {
        let t = r2
        r2 = r3
        r3 = t
      }
      if (r0 > r2) {
        let t = r0
        r0 = r2
        r2 = t
      }
      if (r1 > r3) {
        let t = r1
        r1 = r3
        r3 = t
      }
      if (r1 > r2) {
        let t = r1
        r1 = r2
        r2 = t
      }
      let median_rate = 0.5*(r1 + r2)
      if (Math.abs(raw_rate - median_rate) > 0.015)
        return median_rate
    } else if (idx === n - 1 && idx >= 2 && (y0 - years[off + idx - 2]) <= 2) {
      let p_prev2 = vals[off + idx - 2] || 0
      if (p_prev2 >= 0.01) {
        let pdt = y0 - years[off + idx - 2]
        let prev_rate = (pdt === 1)
          ? p0/p_prev2 - 1
          : Math.sqrt(p0/p_prev2) - 1
        if (Math.abs(raw_rate - prev_rate) > 0.015)
          return prev_rate
      }
    }
  }

  //Return statement
  return raw_rate
}


/**
 * Zero-allocation binary log-linear population interpolator producing bit-exact results to `interpolateBinaryPopulation`.
 *
 * @param {BinaryDatasetStore} arg0_store
 * @param {number} arg1_city_idx
 * @param {number} arg2_target_year
 *
 * @returns {number}
 */
export function fastInterpolatePopulation (
  arg0_store: BinaryDatasetStore,
  arg1_city_idx: number,
  arg2_target_year: number
): number {
  //Convert from parameters
  let store = arg0_store
  let city_idx = arg1_city_idx
  let target_year = arg2_target_year

  //Declare local instance variables
  let len = store.pop_len[city_idx]

  //Guard clauses
  if (len === 0)
    return 0

  //Function body
  let off = store.pop_offset[city_idx]
  let vals = store.pop_vals
  let years = store.pop_years

  if (target_year <= years[off])
    return vals[off] || 0
  if (target_year >= years[off + len - 1])
    return vals[off + len - 1] || 0
  if (len >= 2 && years[off + len - 2] === target_year)
    return vals[off + len - 2] || 0

  let hi = len
  let lo = 0
  for (let i = 0; i < 32 && lo < hi; i++) {
    let mid = (lo + hi) >>> 1
    if (years[off + mid] < target_year)
      lo = mid + 1
    else
      hi = mid
  }

  if (lo < len && years[off + lo] === target_year)
    return vals[off + lo] || 0

  let pop_idx = Math.max(1, Math.min(len - 1, lo))
  let y0 = years[off + pop_idx - 1]
  let y1 = years[off + pop_idx]
  let p0 = vals[off + pop_idx - 1] || 0
  let p1 = vals[off + pop_idx] || 0
  let dt = y1 - y0

  if (dt > 200 && dt > getBinaryMaxTemporalGap(y0, y1) && target_year > y0 && target_year < y1)
    return 0

  if (p0 >= 0.01 && p1 >= 0.01 && dt > 0) {
    let calc_pop = p0*Math.pow(p1/p0, (target_year - y0)/dt)

    //Return statement
    return (calc_pop >= 1)
      ? Math.round(calc_pop)
      : Math.round(calc_pop*1000)/1000
  }
  if (p0 < 0.01)
    return 0
  if (p1 < 0.01 && dt > 0) {
    let decay_pop = p0*(1 - (target_year - y0)/dt)
    if (decay_pop >= 1)
      return Math.round(decay_pop)
    if (decay_pop >= 0.01)
      return Math.round(decay_pop*1000)/1000
    return 0
  }

  //Return statement
  return 0
}


/**
 * Sorts index array `arg0_order` descending by positive finite `arg1_pops` in O(N) via 32-bit radix passes,
 * breaking exact population ties deterministically by ascending store city index (`arg2_city_idxs`).
 *
 * @param {Uint32Array} arg0_order
 * @param {Float64Array} arg1_pops
 * @param {Uint32Array} [arg2_city_idxs]
 * @param {number} [arg3_radix_threshold=256]
 *
 * @returns {void}
 */
export function sortCellOrderDescByPop (
  arg0_order: Uint32Array,
  arg1_pops: Float64Array,
  arg2_city_idxs?: Uint32Array,
  arg3_radix_threshold: number = 256
): void {
  //Convert from parameters
  let city_idxs = arg2_city_idxs
  let order = arg0_order
  let pops = arg1_pops
  let radix_threshold = arg3_radix_threshold

  //Declare local instance variables
  let n = order.length

  //Guard clauses
  if (n <= radix_threshold) {
    if (city_idxs) {
      order.sort((arg0_a, arg1_b) => {
        let diff = pops[arg1_b] - pops[arg0_a]
        return diff !== 0 ? diff : city_idxs[arg0_a] - city_idxs[arg1_b]
      })
    } else {
      order.sort((arg0_a, arg1_b) => pops[arg1_b] - pops[arg0_a])
    }
    return
  }

  //Function body
  if (cell_radix_keys.length < n) {
    cell_radix_keys = new Uint32Array(n)
    cell_radix_tmp_ord = new Uint32Array(n)
    cell_radix_tmp_keys = new Uint32Array(n)
  }

  let keys = cell_radix_keys.subarray(0, n)
  let f32 = cell_radix_f32
  let u32 = cell_radix_u32
  for (let i = 0; i < n; i++) {
    f32[0] = pops[order[i]]
    keys[i] = (u32[0] ^ 0xFFFFFFFF) >>> 0
  }

  let counts = cell_radix_counts
  let dst_keys: Uint32Array = cell_radix_tmp_keys.subarray(0, n)
  let dst_ord: Uint32Array = cell_radix_tmp_ord.subarray(0, n)
  let src_keys: Uint32Array = keys
  let src_ord: Uint32Array = order

  for (let i = 0; i < 32; i += 8) {
    counts.fill(0)
    for (let x = 0; x < n; x++)
      counts[(src_keys[x] >>> i) & 0xFF]++

    let sum = 0
    for (let x = 0; x < 256; x++) {
      let c = counts[x]
      counts[x] = sum
      sum += c
    }

    for (let x = 0; x < n; x++) {
      let k = src_keys[x]
      let pos = counts[(k >>> i) & 0xFF]++
      dst_ord[pos] = src_ord[x]
      dst_keys[pos] = k
    }

    let sw_o = src_ord
    src_ord = dst_ord
    dst_ord = sw_o
    let sw_k = src_keys
    src_keys = dst_keys
    dst_keys = sw_k
  }

  //Refine equal-Float32 ties using exact Float64 comparison, then canonical store city index asc
  for (let i = 1; i < n; i++) {
    if (src_keys[i] === src_keys[i - 1]) {
      let start = i - 1
      let kv = src_keys[start]
      for (; i < n && src_keys[i] === kv;)
        i++
      if (i - start > 1) {
        for (let x = start + 1; x < i; x++) {
          let co = order[x]
          let cp = pops[co]
          let c_ci = city_idxs ? city_idxs[co] : co
          let y = x - 1
          for (; y >= start;) {
            let yo = order[y]
            let yp = pops[yo]
            if (yp > cp)
              break
            if (yp === cp && (city_idxs ? city_idxs[yo] : yo) <= c_ci)
              break
            order[y + 1] = yo
            y--
          }
          order[y + 1] = co
        }
      }
    }
  }
}
