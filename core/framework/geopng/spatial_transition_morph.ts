import { DecodedRaster } from './types.ts'
import { buildDecodedRasterResult } from './decoder.ts'

export interface PhaseMorphPlan {
  active_half_w: Float32Array
  active_idx: Int32Array
  active_sharp: Uint8Array
  active_tau: Float32Array
  height: number
  kind: 'phase_sdf'
  same_diff_idx: Int32Array
  width: number
}

export interface CategoricalMorphPlan {
  active_group_key: Int32Array
  active_half_w: Float32Array
  active_idx: Int32Array
  active_tau: Float32Array
  height: number
  kind: 'categorical_sdf'
  width: number
}

export type MorphPlan = PhaseMorphPlan | CategoricalMorphPlan

export interface MorphScratchBuffers {
  grid_to_local?: Int32Array
}

/**
 * Maps a signed km2 cell value to its discrete physical phase: +1 land, -1 ice, 0 water.
 *
 * @param {number} arg0_val
 *
 * @returns {number}
 */
export function getPhysicalPhase (arg0_val: number): number {
  //Convert from parameters
  let val = arg0_val

  //Guard clauses
  if (Number.isNaN(val))
    return 0

  //Return statement
  if (val > 0.0)
    return 1
  if (val < 0.0)
    return -1
  return 0
}


/**
 * Computes O(M) 8-connected Chamfer distances within a compact subset of grid pixels using Dial's buckets.
 *
 * @param {Int32Array} arg0_group_pixels
 * @param {Int32Array} arg1_grid_to_local
 * @param {Int32Array} arg2_seed_dists
 * @param {number} arg3_w
 * @param {number} arg4_h
 *
 * @returns {Int32Array}
 */
export function computeGroupDialDistances (
  arg0_group_pixels: Int32Array,
  arg1_grid_to_local: Int32Array,
  arg2_seed_dists: Int32Array,
  arg3_w: number,
  arg4_h: number
): Int32Array {
  //Convert from parameters
  let grid_to_local = arg1_grid_to_local
  let group_pixels = arg0_group_pixels
  let h = arg4_h
  let seed_dists = arg2_seed_dists
  let w = arg3_w

  //Declare local instance variables
  let buckets: number[][] = []
  let cur_d: number
  let dist = new Int32Array(seed_dists)
  let dx_arr = [-1, 1, 0, 0, -1, 1, -1, 1]
  let dy_arr = [0, 0, -1, 1, -1, -1, 1, 1]
  let inf = 0x3fffffff
  let m = group_pixels.length
  let max_d = 0
  let min_d = inf
  let num_buckets = 16
  let step_cost = [10, 10, 10, 10, 14, 14, 14, 14]

  //Function body
  for (let b = 0; b < num_buckets; b++)
    buckets.push([])

  for (let li = 0; li < m; li++) {
    let d = dist[li]
    if (d < inf) {
      buckets[d & 15].push(li)
      if (d < min_d)
        min_d = d
      if (d > max_d)
        max_d = d
    }
  }

  //Guard clauses
  if (min_d === inf)
    return dist

  cur_d = min_d
  for (; cur_d <= max_d; ) {
    let b_idx = cur_d & 15
    let bucket = buckets[b_idx]

    if (bucket.length === 0) {
      cur_d++
      continue
    }

    let u = bucket.pop()!
    if (dist[u] < cur_d)
      continue

    let g_idx = group_pixels[u]
    let gy = (g_idx/w) | 0
    let gx = g_idx - gy*w

    for (let k = 0; k < 8; k++) {
      let ny = gy + dy_arr[k]
      if (ny < 0 || ny >= h)
        continue
      let nx = gx + dx_arr[k]
      if (nx < 0)
        nx += w
      else if (nx >= w)
        nx -= w

      let n_grid = ny*w + nx
      let v = grid_to_local[n_grid]
      if (v < 0)
        continue

      let nd = cur_d + step_cost[k]
      if (nd < dist[v]) {
        dist[v] = nd
        buckets[nd & 15].push(v)
        if (nd > max_d)
          max_d = nd
      }
    }
  }

  //Return statement
  return dist
}


/**
 * Builds a spatial front-advection morph plan between two land-surface Float32Array keyframes.
 *
 * @param {Float32Array} arg0_left
 * @param {Float32Array} arg1_right
 * @param {number} arg2_w
 * @param {number} arg3_h
 * @param {MorphScratchBuffers} [arg4_scratch]
 *
 * @returns {PhaseMorphPlan}
 */
export function buildPhaseMorphPlan (
  arg0_left: Float32Array,
  arg1_right: Float32Array,
  arg2_w: number,
  arg3_h: number,
  arg4_scratch?: MorphScratchBuffers
): PhaseMorphPlan {
  //Convert from parameters
  let h = arg3_h
  let left = arg0_left
  let right = arg1_right
  let scratch = arg4_scratch || {}
  let w = arg2_w

  //Declare local instance variables
  let dx_arr = [-1, 1, 0, 0, -1, 1, -1, 1]
  let dy_arr = [0, 0, -1, 1, -1, -1, 1, 1]
  let groups: number[][] = [[], [], [], []]
  let inf = 0x3fffffff
  let n = w*h
  let same_diff_list: number[] = []
  let step_cost = [10, 10, 10, 10, 14, 14, 14, 14]

  //Function body
  if (!scratch.grid_to_local || scratch.grid_to_local.length !== n) {
    scratch.grid_to_local = new Int32Array(n)
    scratch.grid_to_local.fill(-1)
  }
  let grid_to_local = scratch.grid_to_local

  for (let i = 0; i < n; i++) {
    let a = Number.isNaN(left[i]) ? 0 : left[i]
    let b = Number.isNaN(right[i]) ? 0 : right[i]
    if (a === b)
      continue

    let p0 = getPhysicalPhase(a)
    let p1 = getPhysicalPhase(b)

    if (p0 === p1) {
      same_diff_list.push(i)
    } else if (p0 === -1 && p1 !== -1) {
      groups[0].push(i)
    } else if (p0 !== -1 && p1 === -1) {
      groups[1].push(i)
    } else if (p0 === 1 && p1 === 0) {
      groups[2].push(i)
    } else if (p0 === 0 && p1 === 1) {
      groups[3].push(i)
    }
  }

  let total_active = groups[0].length + groups[1].length + groups[2].length + groups[3].length
  let active_half_w = new Float32Array(total_active)
  let active_idx = new Int32Array(total_active)
  let active_sharp = new Uint8Array(total_active)
  let active_tau = new Float32Array(total_active)
  let write_ptr = 0

  for (let g = 0; g < 4; g++) {
    let g_list = groups[g]
    let m = g_list.length
    if (m === 0)
      continue

    let group_pixels = new Int32Array(g_list)
    for (let li = 0; li < m; li++)
      grid_to_local[group_pixels[li]] = li

    let seed_start = new Int32Array(m)
    let seed_end = new Int32Array(m)
    seed_start.fill(inf)
    seed_end.fill(inf)

    for (let li = 0; li < m; li++) {
      let g_idx = group_pixels[li]
      let gy = (g_idx/w) | 0
      let gx = g_idx - gy*w
      let best_s = inf
      let best_e = inf

      for (let k = 0; k < 8; k++) {
        let ny = gy + dy_arr[k]
        if (ny < 0 || ny >= h)
          continue
        let nx = gx + dx_arr[k]
        if (nx < 0)
          nx += w
        else if (nx >= w)
          nx -= w

        let n_grid = ny*w + nx
        if (grid_to_local[n_grid] >= 0)
          continue

        let c = step_cost[k]
        let np0 = getPhysicalPhase(left[n_grid])
        let np1 = getPhysicalPhase(right[n_grid])
        let is_start = false
        let is_end = false

        if (g === 0) {
          is_start = (np0 !== -1)
          is_end = (np1 === -1)
        } else if (g === 1) {
          is_start = (np0 === -1)
          is_end = (np1 !== -1)
        } else if (g === 2) {
          is_start = (np0 === 0)
          is_end = (np1 === 1)
        } else {
          is_start = (np0 === 1)
          is_end = (np1 === 0)
        }

        if (is_start && c < best_s)
          best_s = c
        if (is_end && c < best_e)
          best_e = c
      }

      seed_start[li] = best_s
      seed_end[li] = best_e
    }

    let dist_start = computeGroupDialDistances(group_pixels, grid_to_local, seed_start, w, h)
    let dist_end = computeGroupDialDistances(group_pixels, grid_to_local, seed_end, w, h)

    let comp_id = new Int32Array(m)
    comp_id.fill(-1)
    let comp_max_s: number[] = []
    let comp_max_e: number[] = []

    for (let li = 0; li < m; li++) {
      if (comp_id[li] >= 0)
        continue
      if (dist_start[li] < inf && dist_end[li] < inf)
        continue

      let cid = comp_max_s.length
      let max_s = 0
      let max_e = 0
      let queue = [li]
      comp_id[li] = cid

      for (let qh = 0; qh < queue.length; qh++) {
        let u = queue[qh]
        if (dist_start[u] < inf && dist_start[u] > max_s)
          max_s = dist_start[u]
        if (dist_end[u] < inf && dist_end[u] > max_e)
          max_e = dist_end[u]

        let g_idx = group_pixels[u]
        let gy = (g_idx/w) | 0
        let gx = g_idx - gy*w

        for (let k = 0; k < 8; k++) {
          let ny = gy + dy_arr[k]
          if (ny < 0 || ny >= h)
            continue
          let nx = gx + dx_arr[k]
          if (nx < 0)
            nx += w
          else if (nx >= w)
            nx -= w

          let v = grid_to_local[ny*w + nx]
          if (v >= 0 && comp_id[v] < 0) {
            comp_id[v] = cid
            queue.push(v)
          }
        }
      }

      comp_max_s.push(max_s)
      comp_max_e.push(max_e)
    }

    for (let li = 0; li < m; li++) {
      let idx = group_pixels[li]
      let ds = dist_start[li]
      let de = dist_end[li]
      let hw = 0.5
      let sharp = 0
      let tau = 0.5

      if (ds < inf && de < inf) {
        let d_sum = ds + de
        tau = ds/d_sum
        hw = Math.min(0.5, 6.5/d_sum)
      } else if (ds < inf) {
        let denom = comp_max_s[comp_id[li]] + 10.0
        tau = ds/denom
        hw = Math.min(0.5, 6.5/denom)
      } else if (de < inf) {
        let denom = comp_max_e[comp_id[li]] + 10.0
        tau = 1.0 - de/denom
        hw = Math.min(0.5, 6.5/denom)
      }

      if (g === 0 && right[idx] > 0.0)
        sharp = 1
      else if (g === 1 && left[idx] > 0.0)
        sharp = 1

      active_idx[write_ptr] = idx
      active_tau[write_ptr] = tau
      active_half_w[write_ptr] = hw
      active_sharp[write_ptr] = sharp
      write_ptr++
    }

    for (let li = 0; li < m; li++)
      grid_to_local[group_pixels[li]] = -1
  }

  //Return statement
  return {
    active_half_w,
    active_idx,
    active_sharp,
    active_tau,
    height: h,
    kind: 'phase_sdf',
    same_diff_idx: new Int32Array(same_diff_list),
    width: w,
  }
}


/**
 * Builds a dual-layer geodesic expansion/contraction morph plan between two categorical keyframes.
 *
 * @param {Float32Array} arg0_class0
 * @param {Float32Array} arg1_class1
 * @param {Float32Array} arg2_land0
 * @param {Float32Array} arg3_land1
 * @param {number} arg4_w
 * @param {number} arg5_h
 * @param {MorphScratchBuffers} [arg6_scratch]
 *
 * @returns {CategoricalMorphPlan}
 */
export function buildCategoricalMorphPlan (
  arg0_class0: Float32Array,
  arg1_class1: Float32Array,
  arg2_land0: Float32Array,
  arg3_land1: Float32Array,
  arg4_w: number,
  arg5_h: number,
  arg6_scratch?: MorphScratchBuffers
): CategoricalMorphPlan {
  //Convert from parameters
  let class0 = arg0_class0
  let class1 = arg1_class1
  let h = arg5_h
  let land0 = arg2_land0
  let land1 = arg3_land1
  let scratch = arg6_scratch || {}
  let w = arg4_w

  //Declare local instance variables
  let dx_arr = [-1, 1, 0, 0, -1, 1, -1, 1]
  let dy_arr = [0, 0, -1, 1, -1, -1, 1, 1]
  let inf = 0x3fffffff
  let land_plan = buildPhaseMorphPlan(land0, land1, w, h, scratch)
  let n = w*h
  let same_class_coastal: number[] = []
  let step_cost = [10, 10, 10, 10, 14, 14, 14, 14]
  let target_groups = new Map<number, number[]>()
  let total_cat_active = 0

  //Function body
  if (!scratch.grid_to_local || scratch.grid_to_local.length !== n) {
    scratch.grid_to_local = new Int32Array(n)
    scratch.grid_to_local.fill(-1)
  }
  let grid_to_local = scratch.grid_to_local

  for (let i = 0; i < n; i++) {
    let p0 = getPhysicalPhase(land0[i])
    let p1 = getPhysicalPhase(land1[i])
    if (p0 !== p1)
      continue

    let c0 = Number.isNaN(class0[i]) ? 0 : (class0[i] | 0)
    let c1 = Number.isNaN(class1[i]) ? 0 : (class1[i] | 0)
    if (c0 !== c1) {
      let list = target_groups.get(c1)
      if (!list) {
        list = []
        target_groups.set(c1, list)
      }
      list.push(i)
      total_cat_active++
    } else if (land0[i] !== land1[i]) {
      same_class_coastal.push(i)
    }
  }

  let n_land = land_plan.active_idx.length
  let total_active = n_land + total_cat_active + same_class_coastal.length
  let active_group_key = new Int32Array(total_active)
  let active_half_w = new Float32Array(total_active)
  let active_idx = new Int32Array(total_active)
  let active_tau = new Float32Array(total_active)
  let write_ptr = 0

  for (let i = 0; i < n_land; i++) {
    let is_sharp = land_plan.active_sharp[i] === 1
    active_idx[write_ptr] = land_plan.active_idx[i]
    active_tau[write_ptr] = land_plan.active_tau[i]
    active_half_w[write_ptr] = is_sharp ? 0.0 : land_plan.active_half_w[i]
    active_group_key[write_ptr] = is_sharp ? -1 : -2
    write_ptr++
  }

  for (let [k, g_list] of target_groups.entries()) {
    let m = g_list.length
    if (m === 0)
      continue

    let group_pixels = new Int32Array(g_list)
    for (let li = 0; li < m; li++)
      grid_to_local[group_pixels[li]] = li

    let seed_start = new Int32Array(m)
    let seed_end = new Int32Array(m)
    seed_start.fill(inf)
    seed_end.fill(inf)

    for (let li = 0; li < m; li++) {
      let g_idx = group_pixels[li]
      let gy = (g_idx/w) | 0
      let gx = g_idx - gy*w
      let best_s = inf
      let best_e = inf

      for (let d = 0; d < 8; d++) {
        let ny = gy + dy_arr[d]
        if (ny < 0 || ny >= h)
          continue
        let nx = gx + dx_arr[d]
        if (nx < 0)
          nx += w
        else if (nx >= w)
          nx -= w

        let n_grid = ny*w + nx
        if (grid_to_local[n_grid] >= 0)
          continue

        let c = step_cost[d]
        let nc0 = Number.isNaN(class0[n_grid]) ? 0 : (class0[n_grid] | 0)
        let nc1 = Number.isNaN(class1[n_grid]) ? 0 : (class1[n_grid] | 0)

        if (nc0 === k && c < best_s)
          best_s = c
        if (!(nc0 === 0 && nc1 === 0) && nc1 !== k && c < best_e)
          best_e = c
      }

      seed_start[li] = best_s
      seed_end[li] = best_e
    }

    let dist_start = computeGroupDialDistances(group_pixels, grid_to_local, seed_start, w, h)
    let dist_end = computeGroupDialDistances(group_pixels, grid_to_local, seed_end, w, h)

    let comp_id = new Int32Array(m)
    comp_id.fill(-1)
    let comp_max_s: number[] = []
    let comp_max_e: number[] = []
    let has_isolated = false

    for (let li = 0; li < m; li++) {
      if (comp_id[li] >= 0)
        continue
      if (dist_start[li] < inf && dist_end[li] < inf)
        continue

      let cid = comp_max_s.length
      let max_s = 0
      let max_e = 0
      let queue = [li]
      comp_id[li] = cid

      for (let qh = 0; qh < queue.length; qh++) {
        let u = queue[qh]
        if (dist_start[u] < inf && dist_start[u] > max_s)
          max_s = dist_start[u]
        if (dist_end[u] < inf && dist_end[u] > max_e)
          max_e = dist_end[u]

        let g_idx = group_pixels[u]
        let gy = (g_idx/w) | 0
        let gx = g_idx - gy*w

        for (let d = 0; d < 8; d++) {
          let ny = gy + dy_arr[d]
          if (ny < 0 || ny >= h)
            continue
          let nx = gx + dx_arr[d]
          if (nx < 0)
            nx += w
          else if (nx >= w)
            nx -= w

          let v = grid_to_local[ny*w + nx]
          if (v >= 0 && comp_id[v] < 0) {
            comp_id[v] = cid
            queue.push(v)
          }
        }
      }

      if (max_s === 0 && max_e === 0)
        has_isolated = true
      comp_max_s.push(max_s)
      comp_max_e.push(max_e)
    }

    let comp_max_coast: Int32Array | null = null
    let dist_coast: Int32Array | null = null

    if (has_isolated) {
      let seed_coast = new Int32Array(m)
      seed_coast.fill(inf)

      for (let li = 0; li < m; li++) {
        if (dist_start[li] < inf || dist_end[li] < inf)
          continue
        let g_idx = group_pixels[li]
        let gy = (g_idx/w) | 0
        let gx = g_idx - gy*w
        let best_c = inf

        for (let d = 0; d < 8; d++) {
          let ny = gy + dy_arr[d]
          if (ny < 0 || ny >= h)
            continue
          let nx = gx + dx_arr[d]
          if (nx < 0)
            nx += w
          else if (nx >= w)
            nx -= w

          let n_grid = ny*w + nx
          let nc0 = Number.isNaN(class0[n_grid]) ? 0 : (class0[n_grid] | 0)
          let nc1 = Number.isNaN(class1[n_grid]) ? 0 : (class1[n_grid] | 0)
          if (nc0 === 0 && nc1 === 0 && step_cost[d] < best_c)
            best_c = step_cost[d]
        }
        seed_coast[li] = best_c
      }

      dist_coast = computeGroupDialDistances(group_pixels, grid_to_local, seed_coast, w, h)
      comp_max_coast = new Int32Array(comp_max_s.length)

      for (let li = 0; li < m; li++) {
        let cid = comp_id[li]
        if (cid >= 0 && dist_coast[li] < inf && dist_coast[li] > comp_max_coast[cid])
          comp_max_coast[cid] = dist_coast[li]
      }
    }

    for (let li = 0; li < m; li++) {
      let idx = group_pixels[li]
      let gy = (idx/w) | 0
      let gx = idx - gy*w
      let ds = dist_start[li]
      let de = dist_end[li]
      let band_width_px = 2.0
      let tau_geo = 0.5

      if (ds < inf && de < inf) {
        tau_geo = ds/(ds + de)
        band_width_px = (ds + de)/10.0
      } else if (ds < inf) {
        let denom = comp_max_s[comp_id[li]] + 10.0
        tau_geo = ds/denom
        band_width_px = denom/10.0
      } else if (de < inf) {
        let denom = comp_max_e[comp_id[li]] + 10.0
        tau_geo = 1.0 - de/denom
        band_width_px = denom/10.0
      } else if (dist_coast && comp_max_coast && dist_coast[li] < inf) {
        let denom = comp_max_coast[comp_id[li]] + 10.0
        tau_geo = 1.0 - dist_coast[li]/denom
        band_width_px = denom/10.0
      }

      let lon = (gx/w)*6.283185307179586
      let lat = (gy/h)*3.141592653589793
      let raw_w = 0.55*Math.sin(lon*43.0 + Math.cos(lat*37.0)*1.5) + 0.45*Math.cos(lon*97.0 - lat*89.0 + 0.8)
      let s_wave = Math.min(1.0, Math.max(-1.0, raw_w*1.45))
      let amp = Math.min(0.42, 0.84/Math.max(2.0, band_width_px))
      let tau = Math.min(0.98, Math.max(0.02, tau_geo + amp*s_wave))

      active_idx[write_ptr] = idx
      active_tau[write_ptr] = tau
      active_half_w[write_ptr] = 0.0
      active_group_key[write_ptr] = k
      write_ptr++
    }

    for (let li = 0; li < m; li++)
      grid_to_local[group_pixels[li]] = -1
  }

  for (let i = 0; i < same_class_coastal.length; i++) {
    active_idx[write_ptr] = same_class_coastal[i]
    active_tau[write_ptr] = 0.5
    active_half_w[write_ptr] = 0.5
    active_group_key[write_ptr] = -10
    write_ptr++
  }

  //Return statement
  return {
    active_group_key,
    active_half_w,
    active_idx,
    active_tau,
    height: h,
    kind: 'categorical_sdf',
    width: w,
  }
}


/**
 * Evaluates a precomputed PhaseMorphPlan on two signed land-surface rasters at fractional progress t.
 *
 * @param {DecodedRaster} arg0_left
 * @param {DecodedRaster} arg1_right
 * @param {PhaseMorphPlan} arg2_plan
 * @param {number} arg3_t
 * @param {Float32Array} [arg4_target_buffer]
 *
 * @returns {DecodedRaster}
 */
export function evaluatePhaseMorphRaster (
  arg0_left: DecodedRaster,
  arg1_right: DecodedRaster,
  arg2_plan: PhaseMorphPlan,
  arg3_t: number,
  arg4_target_buffer?: Float32Array
): DecodedRaster {
  //Convert from parameters
  let plan = arg2_plan
  let r_a = arg0_left
  let r_b = arg1_right
  let t = Math.max(0, Math.min(1, arg3_t))
  let target_buffer = arg4_target_buffer

  //Guard clauses
  if (t <= 0)
    return r_a
  if (t >= 1)
    return r_b

  //Declare local instance variables
  let active_hw = plan.active_half_w
  let active_idx = plan.active_idx
  let active_sharp = plan.active_sharp
  let active_tau = plan.active_tau
  let left = r_a.data
  let right = r_b.data
  let same_idx = plan.same_diff_idx
  let total_len = left.length
  let out = (target_buffer && target_buffer.length === total_len) ? target_buffer : new Float32Array(total_len)
  let w0 = 1.0 - t

  //Function body
  out.set(left)

  for (let i = 0; i < same_idx.length; i++) {
    let idx = same_idx[i]
    out[idx] = w0*left[idx] + t*right[idx]
  }

  for (let i = 0; i < active_idx.length; i++) {
    let idx = active_idx[i]
    let tau = active_tau[i]

    if (active_sharp[i] === 1) {
      out[idx] = (t < tau) ? left[idx] : right[idx]
      continue
    }

    let hw = active_hw[i]
    if (t <= tau - hw) {
      out[idx] = left[idx]
    } else if (t >= tau + hw) {
      out[idx] = right[idx]
    } else {
      let s = (t - (tau - hw))/(2.0*hw)
      out[idx] = (1.0 - s)*left[idx] + s*right[idx]
    }
  }

  //Return statement
  return buildDecodedRasterResult(out, r_a.width, r_a.height)
}


/**
 * Evaluates a precomputed CategoricalMorphPlan returning exact discrete class IDs (`t < tau ? c0 : c1`).
 *
 * @param {DecodedRaster} arg0_left
 * @param {DecodedRaster} arg1_right
 * @param {CategoricalMorphPlan} arg2_plan
 * @param {number} arg3_t
 * @param {Float32Array} [arg4_target_buffer]
 *
 * @returns {DecodedRaster}
 */
export function evaluateCategoricalMorphRaster (
  arg0_left: DecodedRaster,
  arg1_right: DecodedRaster,
  arg2_plan: CategoricalMorphPlan,
  arg3_t: number,
  arg4_target_buffer?: Float32Array
): DecodedRaster {
  //Convert from parameters
  let plan = arg2_plan
  let r_a = arg0_left
  let r_b = arg1_right
  let t = Math.max(0, Math.min(1, arg3_t))
  let target_buffer = arg4_target_buffer

  //Guard clauses
  if (t <= 0)
    return r_a
  if (t >= 1)
    return r_b

  //Declare local instance variables
  let active_idx = plan.active_idx
  let active_tau = plan.active_tau
  let left = r_a.data
  let right = r_b.data
  let total_len = left.length
  let out = (target_buffer && target_buffer.length === total_len) ? target_buffer : new Float32Array(total_len)

  //Function body
  out.set(left)
  for (let i = 0; i < active_idx.length; i++) {
    let idx = active_idx[i]
    out[idx] = (t < active_tau[i]) ? left[idx] : right[idx]
  }

  //Return statement
  return buildDecodedRasterResult(out, r_a.width, r_a.height)
}


/**
 * Immediate discrete nearest-class fallback while a background categorical SDF morph plan is computing.
 *
 * @param {DecodedRaster} arg0_left
 * @param {DecodedRaster} arg1_right
 * @param {number} arg2_t
 *
 * @returns {DecodedRaster}
 */
export function evaluateNearestCategoricalFallback (
  arg0_left: DecodedRaster,
  arg1_right: DecodedRaster,
  arg2_t: number
): DecodedRaster {
  //Convert from parameters
  let left = arg0_left
  let right = arg1_right
  let t = arg2_t

  //Return statement
  return (t < 0.5) ? left : right
}
