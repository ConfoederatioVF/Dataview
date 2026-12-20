export let GLOBE_BORDER_GRID_STEP_DEG = 2

export interface GlobeSubdividedFillOptions {
  fill_rgba_u8: Uint8Array
  frame_masks?: Uint32Array
  indices: Uint32Array
  positions: Float32Array
  step_deg?: number
}

export interface GlobeSubdividedFillResult {
  fill_rgba_u8: Uint8Array
  frame_masks?: Uint32Array
  indices: Uint32Array
  length: number
  positions: Float32Array
  start_indices: Uint32Array
}

export interface GlobeSubdividedPathOptions {
  frame_masks?: Uint32Array
  length: number
  positions: Float32Array
  start_indices: Uint32Array
  step_deg?: number
}

export interface GlobeSubdividedPathResult {
  frame_masks?: Uint32Array
  length: number
  positions: Float32Array
  start_indices: Uint32Array
}

/**
 * Splits a convex 2D polygon `[x0, y0, x1, y1, ...]` by an axis-aligned meridian or parallel `coord[arg1_axis] = arg2_val`,
 * returning `[low_fragment, high_fragment]` (each `null` when empty or degenerate).
 *
 * @param {number[]} arg0_poly
 * @param {0 | 1} arg1_axis
 * @param {number} arg2_val
 *
 * @returns {[number[] | null, number[] | null]}
 */
function clipConvexPolyByAxisLine (
  arg0_poly: number[],
  arg1_axis: 0 | 1,
  arg2_val: number
): [number[] | null, number[] | null] {
  //Convert from parameters
  let axis = arg1_axis
  let poly = arg0_poly
  let val = arg2_val

  //Declare local instance variables
  let has_strict_high = false
  let has_strict_low = false
  let high: number[] = []
  let low: number[] = []
  let n = poly.length >>> 1
  let other = axis === 0 ? 1 : 0

  //Guard clauses
  if (n < 3)
    return [null, null]

  //Function body
  let prev_x = poly[(n - 1)*2]
  let prev_y = poly[(n - 1)*2 + 1]
  let prev_a = axis === 0 ? prev_x : prev_y
  let prev_o = other === 0 ? prev_x : prev_y
  let prev_d = prev_a - val

  for (let i = 0; i < n; i++) {
    let cur_x = poly[i*2]
    let cur_y = poly[i*2 + 1]
    let cur_a = axis === 0 ? cur_x : cur_y
    let cur_o = other === 0 ? cur_x : cur_y
    let cur_d = cur_a - val

    if ((prev_d < 0 && cur_d > 0) || (prev_d > 0 && cur_d < 0)) {
      let t = (val - prev_a)/(cur_a - prev_a)
      let inter_o = prev_o + t*(cur_o - prev_o)
      let ix = axis === 0 ? val : inter_o
      let iy = axis === 0 ? inter_o : val
      low.push(ix, iy)
      high.push(ix, iy)
    }

    if (cur_d <= 0) {
      low.push(cur_x, cur_y)
      if (cur_d < -1e-9)
        has_strict_low = true
    }
    if (cur_d >= 0) {
      high.push(cur_x, cur_y)
      if (cur_d > 1e-9)
        has_strict_high = true
    }

    prev_a = cur_a
    prev_o = cur_o
    prev_d = cur_d
  }

  //Return statement
  return [
    (has_strict_low && low.length >= 6) ? low : null,
    (has_strict_high && high.length >= 6) ? high : null,
  ]
}


/**
 * Subdivides binary open polylines along regular longitude/latitude grid lines so long border segments
 * hug the curved 3D Globe surface and align identically with grid-subdivided polygon fills.
 *
 * @param {GlobeSubdividedPathOptions} arg0_options
 *
 * @returns {GlobeSubdividedPathResult}
 */
export function subdivideBinaryPathsForGlobe (
  arg0_options: GlobeSubdividedPathOptions
): GlobeSubdividedPathResult {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : ({} as GlobeSubdividedPathOptions)
  let frame_masks = options.frame_masks
  let length = options.length
  let positions = options.positions
  let start_indices = options.start_indices
  let step_deg = (options.step_deg !== undefined && options.step_deg > 0)
    ? options.step_deg
    : GLOBE_BORDER_GRID_STEP_DEG

  //Guard clauses
  if (length <= 0 || positions.length < 4 || start_indices.length < length + 1) {
    return {
      frame_masks,
      length,
      positions,
      start_indices,
    }
  }

  //Declare local instance variables
  let cut_order: number[] = []
  let cut_t: number[] = []
  let cut_x: number[] = []
  let cut_y: number[] = []
  let has_masks = Boolean(frame_masks && frame_masks.length >= (positions.length >>> 1)*4)
  let inv_step = 1/step_deg
  let orig_vert_count = positions.length >>> 1
  let out_cap = Math.max(32, Math.ceil(orig_vert_count*1.25))
  let out_masks = has_masks ? new Uint32Array(out_cap*4) : undefined
  let out_pos = new Float32Array(out_cap*2)
  let out_starts = new Uint32Array(length + 1)
  let out_v_count = 0

  let pushVert = (arg0_x: number, arg1_y: number, arg2_mask_vert_idx: number) => {
    if (out_v_count >= out_cap) {
      let next_cap = out_cap*2
      let next_pos = new Float32Array(next_cap*2)
      next_pos.set(out_pos)
      out_pos = next_pos
      if (out_masks) {
        let next_masks = new Uint32Array(next_cap*4)
        next_masks.set(out_masks)
        out_masks = next_masks
      }
      out_cap = next_cap
    }
    let p_off = out_v_count*2
    out_pos[p_off] = arg0_x
    out_pos[p_off + 1] = arg1_y
    if (out_masks && frame_masks) {
      let m_dst = out_v_count*4
      let m_src = arg2_mask_vert_idx*4
      out_masks[m_dst] = frame_masks[m_src]
      out_masks[m_dst + 1] = frame_masks[m_src + 1]
      out_masks[m_dst + 2] = frame_masks[m_src + 2]
      out_masks[m_dst + 3] = frame_masks[m_src + 3]
    }
    out_v_count++
  }

  //Function body
  for (let i = 0; i < length; i++) {
    out_starts[i] = out_v_count
    let v_start = start_indices[i]
    let v_end = start_indices[i + 1]
    if (v_end <= v_start)
      continue

    let x0 = positions[v_start*2]
    let y0 = positions[v_start*2 + 1]
    let last_x = x0
    let last_y = y0
    pushVert(x0, y0, v_start)

    for (let x = v_start + 1; x < v_end; x++) {
      let x1 = positions[x*2]
      let y1 = positions[x*2 + 1]
      let dx = x1 - x0
      let dy = y1 - y0
      let adx = Math.abs(dx)
      let ady = Math.abs(dy)

      if (adx <= 180 && (adx > 1e-4 || ady > 1e-4)) {
        let min_x = x0 < x1 ? x0 : x1
        let max_x = x0 > x1 ? x0 : x1
        let min_y = y0 < y1 ? y0 : y1
        let max_y = y0 > y1 ? y0 : y1
        let gx_lo = Math.floor((min_x + 1e-7)*inv_step) + 1
        let gx_hi = Math.floor((max_x - 1e-7)*inv_step)
        let gy_lo = Math.floor((min_y + 1e-7)*inv_step) + 1
        let gy_hi = Math.floor((max_y - 1e-7)*inv_step)

        if (gx_lo <= gx_hi || gy_lo <= gy_hi) {
          let cut_cnt = 0

          if (adx > 1e-9 && gx_lo <= gx_hi) {
            for (let y = gx_lo; y <= gx_hi; y++) {
              let cx = y*step_deg
              let t = (cx - x0)/dx
              if (t > 1e-6 && t < 1 - 1e-6) {
                cut_t[cut_cnt] = t
                cut_x[cut_cnt] = cx
                cut_y[cut_cnt] = y0 + dy*t
                cut_order[cut_cnt] = cut_cnt
                cut_cnt++
              }
            }
          }

          if (ady > 1e-9 && gy_lo <= gy_hi) {
            for (let y = gy_lo; y <= gy_hi; y++) {
              let cy = y*step_deg
              let t = (cy - y0)/dy
              if (t > 1e-6 && t < 1 - 1e-6) {
                cut_t[cut_cnt] = t
                cut_x[cut_cnt] = x0 + dx*t
                cut_y[cut_cnt] = cy
                cut_order[cut_cnt] = cut_cnt
                cut_cnt++
              }
            }
          }

          //Insertion sort indices by ascending segment parameter t
          for (let y = 1; y < cut_cnt; y++) {
            let key_idx = cut_order[y]
            let key_t = cut_t[key_idx]
            let z = y - 1
            for (; z >= 0 && cut_t[cut_order[z]] > key_t; z--)
              cut_order[z + 1] = cut_order[z]
            cut_order[z + 1] = key_idx
          }

          let mask_src_idx = x - 1
          for (let y = 0; y < cut_cnt; y++) {
            let idx = cut_order[y]
            let nx = cut_x[idx]
            let ny = cut_y[idx]
            if (Math.abs(nx - last_x) <= 1e-5 && Math.abs(ny - last_y) <= 1e-5)
              continue
            if (Math.abs(nx - x1) <= 1e-5 && Math.abs(ny - y1) <= 1e-5)
              continue
            pushVert(nx, ny, mask_src_idx)
            last_x = nx
            last_y = ny
          }
        }
      }

      pushVert(x1, y1, x)
      x0 = x1
      y0 = y1
      last_x = x1
      last_y = y1
    }
  }
  out_starts[length] = out_v_count

  //Return statement
  if (out_v_count === orig_vert_count) {
    return {
      frame_masks,
      length,
      positions,
      start_indices,
    }
  }

  return {
    frame_masks: out_masks ? out_masks.subarray(0, out_v_count*4).slice() : undefined,
    length,
    positions: out_pos.subarray(0, out_v_count*2).slice(),
    start_indices: out_starts,
  }
}


/**
 * Refines a pre-triangulated binary fill mesh along regular longitude/latitude grid lines so Globe-mode
 * polygon fills match grid-subdivided border strokes without chord gaps or T-junction cracks.
 *
 * @param {GlobeSubdividedFillOptions} arg0_options
 *
 * @returns {GlobeSubdividedFillResult}
 */
export function subdivideBinaryTrianglesForGlobe (
  arg0_options: GlobeSubdividedFillOptions
): GlobeSubdividedFillResult {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : ({} as GlobeSubdividedFillOptions)
  let fill_rgba_u8 = options.fill_rgba_u8
  let frame_masks = options.frame_masks
  let indices = options.indices
  let positions = options.positions
  let step_deg = (options.step_deg !== undefined && options.step_deg > 0)
    ? options.step_deg
    : GLOBE_BORDER_GRID_STEP_DEG

  //Declare local instance variables
  let orig_vert_count = positions.length >>> 1

  //Guard clauses
  if (orig_vert_count === 0 || indices.length < 3) {
    return {
      fill_rgba_u8,
      frame_masks,
      indices,
      length: orig_vert_count > 0 ? 1 : 0,
      positions,
      start_indices: new Uint32Array([0, orig_vert_count]),
    }
  }

  let has_masks = Boolean(frame_masks && frame_masks.length >= orig_vert_count*4)
  let inv_step = 1/step_deg
  let out_tri_cap = Math.max(96, Math.ceil(indices.length*2))
  let out_tri_count = 0
  let out_tris = new Uint32Array(out_tri_cap)
  let out_vert_cap = Math.max(64, Math.ceil(orig_vert_count*2))
  let out_vert_count = orig_vert_count
  let out_masks = has_masks ? new Uint32Array(out_vert_cap*4) : undefined
  let out_pos = new Float32Array(out_vert_cap*2)
  let out_rgba = new Uint8Array(out_vert_cap*4)

  let ensureVertCapacity = (arg0_needed: number) => {
    if (arg0_needed <= out_vert_cap)
      return
    let next_cap = out_vert_cap
    for (; next_cap < arg0_needed;)
      next_cap *= 2
    let next_pos = new Float32Array(next_cap*2)
    next_pos.set(out_pos.subarray(0, out_vert_count*2))
    out_pos = next_pos
    let next_rgba = new Uint8Array(next_cap*4)
    next_rgba.set(out_rgba.subarray(0, out_vert_count*4))
    out_rgba = next_rgba
    if (out_masks) {
      let next_masks = new Uint32Array(next_cap*4)
      next_masks.set(out_masks.subarray(0, out_vert_count*4))
      out_masks = next_masks
    }
    out_vert_cap = next_cap
  }

  let ensureTriCapacity = (arg0_needed: number) => {
    if (arg0_needed <= out_tri_cap)
      return
    let next_cap = out_tri_cap
    for (; next_cap < arg0_needed;)
      next_cap *= 2
    let next_tris = new Uint32Array(next_cap)
    next_tris.set(out_tris.subarray(0, out_tri_count))
    out_tris = next_tris
    out_tri_cap = next_cap
  }

  //Function body
  out_pos.set(positions.subarray(0, orig_vert_count*2))
  out_rgba.set(fill_rgba_u8.subarray(0, orig_vert_count*4))
  if (out_masks && frame_masks)
    out_masks.set(frame_masks.subarray(0, orig_vert_count*4))

  for (let i = 0; i < indices.length; i += 3) {
    let i0 = indices[i]
    let i1 = indices[i + 1]
    let i2 = indices[i + 2]
    let ax = positions[i0*2]
    let ay = positions[i0*2 + 1]
    let bx = positions[i1*2]
    let by = positions[i1*2 + 1]
    let cx = positions[i2*2]
    let cy = positions[i2*2 + 1]

    let min_x = Math.min(ax, bx, cx)
    let max_x = Math.max(ax, bx, cx)
    let min_y = Math.min(ay, by, cy)
    let max_y = Math.max(ay, by, cy)
    let gx_lo = Math.floor((min_x + 1e-7)*inv_step) + 1
    let gx_hi = Math.floor((max_x - 1e-7)*inv_step)
    let gy_lo = Math.floor((min_y + 1e-7)*inv_step) + 1
    let gy_hi = Math.floor((max_y - 1e-7)*inv_step)

    if ((gx_lo > gx_hi && gy_lo > gy_hi) || (max_x - min_x) >= 180) {
      ensureTriCapacity(out_tri_count + 3)
      out_tris[out_tri_count++] = i0
      out_tris[out_tri_count++] = i1
      out_tris[out_tri_count++] = i2
      continue
    }

    let frags: number[][] = [[ax, ay, bx, by, cx, cy]]

    for (let x = gx_lo; x <= gx_hi && frags.length > 0; x++) {
      let cut_x = x*step_deg
      let next_frags: number[][] = []
      for (let y = 0; y < frags.length; y++) {
        let [lo, hi] = clipConvexPolyByAxisLine(frags[y], 0, cut_x)
        if (lo)
          next_frags.push(lo)
        if (hi)
          next_frags.push(hi)
      }
      frags = next_frags
    }

    for (let x = gy_lo; x <= gy_hi && frags.length > 0; x++) {
      let cut_y = x*step_deg
      let next_frags: number[][] = []
      for (let y = 0; y < frags.length; y++) {
        let [lo, hi] = clipConvexPolyByAxisLine(frags[y], 1, cut_y)
        if (lo)
          next_frags.push(lo)
        if (hi)
          next_frags.push(hi)
      }
      frags = next_frags
    }

    let c_off = i0*4
    let r = fill_rgba_u8[c_off]
    let g = fill_rgba_u8[c_off + 1]
    let b = fill_rgba_u8[c_off + 2]
    let a = fill_rgba_u8[c_off + 3]
    let m0 = (out_masks && frame_masks) ? frame_masks[c_off] : 0
    let m1 = (out_masks && frame_masks) ? frame_masks[c_off + 1] : 0
    let m2 = (out_masks && frame_masks) ? frame_masks[c_off + 2] : 0
    let m3 = (out_masks && frame_masks) ? frame_masks[c_off + 3] : 0

    for (let x = 0; x < frags.length; x++) {
      let frag = frags[x]
      let f_n = frag.length >>> 1
      if (f_n < 3)
        continue

      let base_v = out_vert_count
      ensureVertCapacity(base_v + f_n)
      for (let y = 0; y < f_n; y++) {
        let dst_p = (base_v + y)*2
        out_pos[dst_p] = frag[y*2]
        out_pos[dst_p + 1] = frag[y*2 + 1]
        let dst_c = (base_v + y)*4
        out_rgba[dst_c] = r
        out_rgba[dst_c + 1] = g
        out_rgba[dst_c + 2] = b
        out_rgba[dst_c + 3] = a
        if (out_masks) {
          out_masks[dst_c] = m0
          out_masks[dst_c + 1] = m1
          out_masks[dst_c + 2] = m2
          out_masks[dst_c + 3] = m3
        }
      }
      out_vert_count += f_n

      ensureTriCapacity(out_tri_count + (f_n - 2)*3)
      for (let y = 1; y < f_n - 1; y++) {
        out_tris[out_tri_count++] = base_v
        out_tris[out_tri_count++] = base_v + y
        out_tris[out_tri_count++] = base_v + y + 1
      }
    }
  }

  //Return statement
  if (out_vert_count === orig_vert_count && out_tri_count === indices.length) {
    return {
      fill_rgba_u8,
      frame_masks,
      indices,
      length: 1,
      positions,
      start_indices: new Uint32Array([0, orig_vert_count]),
    }
  }

  return {
    fill_rgba_u8: out_rgba.subarray(0, out_vert_count*4).slice(),
    frame_masks: out_masks ? out_masks.subarray(0, out_vert_count*4).slice() : undefined,
    indices: out_tris.subarray(0, out_tri_count).slice(),
    length: 1,
    positions: out_pos.subarray(0, out_vert_count*2).slice(),
    start_indices: new Uint32Array([0, out_vert_count]),
  }
}
