import {
  LABEL_COLLISION_PAD_X,
  LABEL_COLLISION_PAD_Y,
  LABEL_DUPLICATE_NAME_RADIUS_PX,
  LABEL_MIN_MARKER_DIST_PX,
} from './stadester_label_metrics.ts'

export interface LabelGridConflictSummary {
  blocker_count: number
  last_blocker_idx: number
  overlap_area: number
}

//Reusable flat screenspace collision grid and placed-marker store (zero per-frame heap churn)
let CELL_H = 32
let CELL_W = 72
let INV_CELL_H = 1/CELL_H
let INV_CELL_W = 1/CELL_W
let ORIGIN_X = 144
let ORIGIN_Y = 64

let active_ink_trim_x = 2.5
let active_ink_trim_y = 0.75
let active_pad_x = LABEL_COLLISION_PAD_X
let active_pad_y = LABEL_COLLISION_PAD_Y
let coll_cell_gen = new Uint32Array(4096)
let coll_cell_head = new Int32Array(4096)
let coll_cols = 32
let coll_cur_gen = 1
let coll_node_box = new Int32Array(4096)
let coll_node_next = new Int32Array(4096)
let coll_node_used = 0
let coll_rows = 32
let marker_cell_gen = new Uint32Array(4096)
let marker_cell_head = new Int32Array(4096)
let marker_cur_gen = 1
let marker_node_next = new Int32Array(512)
let placed_count = 0
let placed_marker_lat = new Float32Array(512)
let placed_marker_lon = new Float32Array(512)
let placed_marker_r = new Float32Array(512)
let placed_marker_x = new Float32Array(512)
let placed_marker_y = new Float32Array(512)
let placed_names: string[] = []
let placed_x1 = new Float32Array(512)
let placed_x2 = new Float32Array(512)
let placed_y1 = new Float32Array(512)
let placed_y2 = new Float32Array(512)


/**
 * Ensures internal placed-box and placed-marker typed arrays hold at least `arg0_capacity` entries.
 *
 * @param {number} arg0_capacity
 *
 * @returns {void}
 */
function ensurePlacedCapacity (arg0_capacity: number): void {
  //Convert from parameters
  let capacity = arg0_capacity

  //Guard clauses
  if (placed_x1.length >= capacity)
    return

  //Declare local instance variables
  let next_sz = Math.max(512, capacity, placed_x1.length*2)
  let next_mlat = new Float32Array(next_sz)
  let next_mlon = new Float32Array(next_sz)
  let next_mnext = new Int32Array(next_sz)
  let next_mr = new Float32Array(next_sz)
  let next_mx = new Float32Array(next_sz)
  let next_my = new Float32Array(next_sz)
  let next_x1 = new Float32Array(next_sz)
  let next_x2 = new Float32Array(next_sz)
  let next_y1 = new Float32Array(next_sz)
  let next_y2 = new Float32Array(next_sz)

  //Function body
  next_mlat.set(placed_marker_lat)
  next_mlon.set(placed_marker_lon)
  next_mnext.set(marker_node_next)
  next_mr.set(placed_marker_r)
  next_mx.set(placed_marker_x)
  next_my.set(placed_marker_y)
  next_x1.set(placed_x1)
  next_x2.set(placed_x2)
  next_y1.set(placed_y1)
  next_y2.set(placed_y2)
  marker_node_next = next_mnext
  placed_marker_lat = next_mlat
  placed_marker_lon = next_mlon
  placed_marker_r = next_mr
  placed_marker_x = next_mx
  placed_marker_y = next_my
  placed_x1 = next_x1
  placed_x2 = next_x2
  placed_y1 = next_y1
  placed_y2 = next_y2
}


/**
 * Tests whether a candidate label box `(arg0_x1, arg1_y1, arg2_x2, arg3_y2)` overlaps any placed
 * label box (with `LABEL_COLLISION_PAD_X`/`LABEL_COLLISION_PAD_Y`) or any placed city marker dot
 * (using glyph-ink-calibrated trim so legacy pill padding never falsely grazes distant markers).
 *
 * @param {number} arg0_x1
 * @param {number} arg1_y1
 * @param {number} arg2_x2
 * @param {number} arg3_y2
 * @param {number} [arg4_font_scale=1.0]
 *
 * @returns {boolean}
 */
export function collidesInLabelGrid (
  arg0_x1: number,
  arg1_y1: number,
  arg2_x2: number,
  arg3_y2: number,
  arg4_font_scale?: number
): boolean {
  //Convert from parameters
  let font_scale = (arg4_font_scale !== undefined && Number.isFinite(arg4_font_scale) && arg4_font_scale > 0)
    ? arg4_font_scale
    : 1.0
  let x1 = arg0_x1
  let x2 = arg2_x2
  let y1 = arg1_y1
  let y2 = arg3_y2

  //Guard clauses
  if (placed_count === 0)
    return false

  //Declare local instance variables
  let c_gen = coll_cell_gen
  let c_head = coll_cell_head
  let gen = coll_cur_gen
  let gx1 = Math.max(0, Math.floor((x1 - active_pad_x + ORIGIN_X)*INV_CELL_W))
  let gx2 = Math.min(coll_cols - 1, Math.floor((x2 + active_pad_x + ORIGIN_X)*INV_CELL_W))
  let gy1 = Math.max(0, Math.floor((y1 - active_pad_y + ORIGIN_Y)*INV_CELL_H))
  let gy2 = Math.min(coll_rows - 1, Math.floor((y2 + active_pad_y + ORIGIN_Y)*INV_CELL_H))
  let ink_trim_x = active_ink_trim_x
  let ink_trim_y = active_ink_trim_y
  let ink_x1 = x1 + ink_trim_x
  let ink_x2 = x2 - ink_trim_x
  let ink_y1 = y1 + ink_trim_y
  let ink_y2 = y2 - ink_trim_y
  let n_box = coll_node_box
  let n_next = coll_node_next
  let px1 = placed_x1
  let px2 = placed_x2
  let py1 = placed_y1
  let py2 = placed_y2
  void font_scale

  //Function body
  //1. Label-vs-label exact AABB overlap via spatial hash cells
  for (let y = gy1; y <= gy2; y++) {
    let row_off = y*coll_cols
    for (let x = gx1; x <= gx2; x++) {
      let cell = row_off + x
      if (c_gen[cell] !== gen)
        continue
      for (let i = c_head[cell]; i !== -1; i = n_next[i]) {
        let bi = n_box[i]
        if (
          x1 < px2[bi] + active_pad_x &&
          x2 > px1[bi] - active_pad_x &&
          y1 < py2[bi] + active_pad_y &&
          y2 > py1[bi] - active_pad_y
        )
          return true
      }
    }
  }

  //2. Label-vs-placed-marker protection (`O(1)` via marker spatial hash): never draw glyph ink on another labelled city's dot
  if (ink_x2 > ink_x1 && ink_y2 > ink_y1) {
    let m_gen = marker_cell_gen
    let m_head = marker_cell_head
    let m_next = marker_node_next
    let mgen = marker_cur_gen
    let mgx1 = Math.max(0, Math.floor((ink_x1 - 7.5 + ORIGIN_X)*INV_CELL_W))
    let mgx2 = Math.min(coll_cols - 1, Math.floor((ink_x2 + 7.5 + ORIGIN_X)*INV_CELL_W))
    let mgy1 = Math.max(0, Math.floor((ink_y1 - 7.5 + ORIGIN_Y)*INV_CELL_H))
    let mgy2 = Math.min(coll_rows - 1, Math.floor((ink_y2 + 7.5 + ORIGIN_Y)*INV_CELL_H))
    let mr = placed_marker_r
    let mx = placed_marker_x
    let my = placed_marker_y
    for (let y = mgy1; y <= mgy2; y++) {
      let row_off = y*coll_cols
      for (let x = mgx1; x <= mgx2; x++) {
        let cell = row_off + x
        if (m_gen[cell] !== mgen)
          continue
        for (let i = m_head[cell]; i !== -1; i = m_next[i]) {
          let pad = mr[i] + 1.0
          if (
            ink_x1 < mx[i] + pad &&
            ink_x2 > mx[i] - pad &&
            ink_y1 < my[i] + pad &&
            ink_y2 > my[i] - pad
          )
            return true
        }
      }
    }
  }

  //Return statement
  return false
}


/**
 * Tests whether a candidate label box `(arg0_x1, arg1_y1, arg2_x2, arg3_y2)` overlaps any placed
 * label box (ignoring city marker dots), used for dense Top-50 cluster fallback so labels never
 * occlude one another's text.
 *
 * @param {number} arg0_x1
 * @param {number} arg1_y1
 * @param {number} arg2_x2
 * @param {number} arg3_y2
 * @param {number} [arg4_extra_pad_y=0]
 * @param {number} [arg5_extra_pad_x=0]
 *
 * @returns {boolean}
 */
export function collidesLabelBoxesInGrid (
  arg0_x1: number,
  arg1_y1: number,
  arg2_x2: number,
  arg3_y2: number,
  arg4_extra_pad_y?: number,
  arg5_extra_pad_x?: number
): boolean {
  //Convert from parameters
  let extra_pad_x = arg5_extra_pad_x ?? 0
  let extra_pad_y = arg4_extra_pad_y ?? 0
  let x1 = arg0_x1
  let x2 = arg2_x2
  let y1 = arg1_y1
  let y2 = arg3_y2

  //Guard clauses
  if (placed_count === 0)
    return false

  //Declare local instance variables
  let c_gen = coll_cell_gen
  let c_head = coll_cell_head
  let gen = coll_cur_gen
  let pad_x = active_pad_x + extra_pad_x
  let pad_y = active_pad_y + extra_pad_y
  let search_px = Math.max(0, pad_x)
  let search_py = Math.max(0, pad_y)
  let gx1 = Math.max(0, Math.floor((x1 - search_px + ORIGIN_X)*INV_CELL_W))
  let gx2 = Math.min(coll_cols - 1, Math.floor((x2 + search_px + ORIGIN_X)*INV_CELL_W))
  let gy1 = Math.max(0, Math.floor((y1 - search_py + ORIGIN_Y)*INV_CELL_H))
  let gy2 = Math.min(coll_rows - 1, Math.floor((y2 + search_py + ORIGIN_Y)*INV_CELL_H))
  let n_box = coll_node_box
  let n_next = coll_node_next
  let px1 = placed_x1
  let px2 = placed_x2
  let py1 = placed_y1
  let py2 = placed_y2

  //Function body
  for (let y = gy1; y <= gy2; y++) {
    let row_off = y*coll_cols
    for (let x = gx1; x <= gx2; x++) {
      let cell = row_off + x
      if (c_gen[cell] !== gen)
        continue
      for (let i = c_head[cell]; i !== -1; i = n_next[i]) {
        let bi = n_box[i]
        if (
          x1 < px2[bi] + pad_x &&
          x2 > px1[bi] - pad_x &&
          y1 < py2[bi] + pad_y &&
          y2 > py1[bi] - pad_y
        )
          return true
      }
    }
  }

  //Return statement
  return false
}


/**
 * Inspects exact conflicts for a candidate box `(arg0_x1, arg1_y1, arg2_x2, arg3_y2)` across placed
 * boxes (optionally skipping `arg4_skip_idx`), returning blocker count, last blocker index, and
 * overlap area. Used exclusively during Tier-0 Top-10 single-swap and fallback resolution (`n <= 10`).
 *
 * @param {number} arg0_x1
 * @param {number} arg1_y1
 * @param {number} arg2_x2
 * @param {number} arg3_y2
 * @param {number} [arg4_skip_idx=-1]
 *
 * @returns {LabelGridConflictSummary}
 */
export function findConflictsInLabelGrid (
  arg0_x1: number,
  arg1_y1: number,
  arg2_x2: number,
  arg3_y2: number,
  arg4_skip_idx: number = -1
): LabelGridConflictSummary {
  //Convert from parameters
  let skip_idx = arg4_skip_idx
  let x1 = arg0_x1
  let x2 = arg2_x2
  let y1 = arg1_y1
  let y2 = arg3_y2

  //Declare local instance variables
  let blocker_count = 0
  let last_blocker_idx = -1
  let mr = placed_marker_r
  let mx = placed_marker_x
  let my = placed_marker_y
  let overlap_area = 0
  let px1 = placed_x1
  let px2 = placed_x2
  let py1 = placed_y1
  let py2 = placed_y2

  //Function body
  for (let i = 0; i < placed_count; i++) {
    if (i === skip_idx)
      continue
    let hit = false
    if (
      x1 < px2[i] + active_pad_x &&
      x2 > px1[i] - active_pad_x &&
      y1 < py2[i] + active_pad_y &&
      y2 > py1[i] - active_pad_y
    ) {
      hit = true
      let ox = Math.max(0, Math.min(x2, px2[i]) - Math.max(x1, px1[i]))
      let oy = Math.max(0, Math.min(y2, py2[i]) - Math.max(y1, py1[i]))
      overlap_area += ox*oy + 1
    }
    let m_pad = mr[i] + 1.5
    if (
      x1 < mx[i] + m_pad &&
      x2 > mx[i] - m_pad &&
      y1 < my[i] + m_pad &&
      y2 > my[i] - m_pad
    ) {
      hit = true
      overlap_area += 25
    }
    if (hit) {
      blocker_count++
      last_blocker_idx = i
    }
  }

  //Return statement
  return {
    blocker_count,
    last_blocker_idx,
    overlap_area,
  }
}


/**
 * Tests whether a candidate city duplicates an already-placed normalised display name within
 * `LABEL_DUPLICATE_NAME_RADIUS_PX` (used by Tier-0 Top-10 so distinct megacities are never dropped).
 *
 * @param {number} arg0_sx
 * @param {number} arg1_sy
 * @param {string} [arg2_norm_name='']
 *
 * @returns {boolean}
 */
export function hasNearbyDuplicateLabelName (
  arg0_sx: number,
  arg1_sy: number,
  arg2_norm_name: string = ''
): boolean {
  //Convert from parameters
  let norm_name = arg2_norm_name
  let sx = arg0_sx
  let sy = arg1_sy

  //Guard clauses
  if (placed_count === 0 || !norm_name)
    return false

  //Declare local instance variables
  let dup_r2 = LABEL_DUPLICATE_NAME_RADIUS_PX*LABEL_DUPLICATE_NAME_RADIUS_PX
  let m_gen = marker_cell_gen
  let m_head = marker_cell_head
  let m_next = marker_node_next
  let mgen = marker_cur_gen
  let mgx1 = Math.max(0, Math.floor((sx - LABEL_DUPLICATE_NAME_RADIUS_PX + ORIGIN_X)*INV_CELL_W))
  let mgx2 = Math.min(coll_cols - 1, Math.floor((sx + LABEL_DUPLICATE_NAME_RADIUS_PX + ORIGIN_X)*INV_CELL_W))
  let mgy1 = Math.max(0, Math.floor((sy - LABEL_DUPLICATE_NAME_RADIUS_PX + ORIGIN_Y)*INV_CELL_H))
  let mgy2 = Math.min(coll_rows - 1, Math.floor((sy + LABEL_DUPLICATE_NAME_RADIUS_PX + ORIGIN_Y)*INV_CELL_H))
  let mx = placed_marker_x
  let my = placed_marker_y

  //Function body
  for (let y = mgy1; y <= mgy2; y++) {
    let row_off = y*coll_cols
    for (let x = mgx1; x <= mgx2; x++) {
      let cell = row_off + x
      if (m_gen[cell] !== mgen)
        continue
      for (let i = m_head[cell]; i !== -1; i = m_next[i]) {
        let dx = sx - mx[i]
        let dy = sy - my[i]
        if (dx*dx + dy*dy < dup_r2 && placed_names[i] === norm_name)
          return true
      }
    }
  }

  //Return statement
  return false
}


/**
 * Tests whether a Top-10 candidate city is an intra-metro suburb (`< 12 px` AND `< 0,45°` / ~50 km)
 * of an already-placed larger city, or duplicates an already-placed normalised display name within
 * `LABEL_DUPLICATE_NAME_RADIUS_PX`. Distinct megacities separated by `>= 0,45°` (e.g. Dhaka/Kolkata,
 * Chongqing/Chengdu, New York/Philadelphia) remain eligible on opposite horizontal sides.
 *
 * @param {number} arg0_sx
 * @param {number} arg1_sy
 * @param {number} arg2_lat
 * @param {number} arg3_lon
 * @param {string} [arg4_norm_name='']
 *
 * @returns {boolean}
 */
export function hasNearbySuburbOrDuplicate (
  arg0_sx: number,
  arg1_sy: number,
  arg2_lat: number,
  arg3_lon: number,
  arg4_norm_name: string = ''
): boolean {
  //Convert from parameters
  let lat = arg2_lat
  let lon = arg3_lon
  let norm_name = arg4_norm_name
  let sx = arg0_sx
  let sy = arg1_sy

  //Guard clauses
  if (placed_count === 0)
    return false

  //Declare local instance variables
  let dup_r2 = LABEL_DUPLICATE_NAME_RADIUS_PX*LABEL_DUPLICATE_NAME_RADIUS_PX
  let min_d2 = LABEL_MIN_MARKER_DIST_PX*LABEL_MIN_MARKER_DIST_PX
  let mlat = placed_marker_lat
  let mlon = placed_marker_lon
  let mx = placed_marker_x
  let my = placed_marker_y

  //Function body
  for (let i = 0; i < placed_count; i++) {
    let dx = sx - mx[i]
    let dy = sy - my[i]
    let d2 = dx*dx + dy*dy
    if (norm_name && d2 < dup_r2 && placed_names[i] === norm_name)
      return true
    if (d2 < min_d2) {
      let dlat = lat - mlat[i]
      let dlon = lon - mlon[i]
      if (dlat*dlat + dlon*dlon < 0.2025)
        return true
    }
  }

  //Return statement
  return false
}


/**
 * Tests whether a candidate city marker `(arg0_sx, arg1_sy)` is too close to an already-labelled
 * higher-priority city marker (preventing suburbs/twins jamming back-to-back on opposite sides of one dot)
 * or duplicates an already-placed identical normalised city name nearby.
 *
 * @param {number} arg0_sx
 * @param {number} arg1_sy
 * @param {string} [arg2_norm_name='']
 *
 * @returns {boolean}
 */
export function hasNearbyPlacedMarkerOrDuplicate (
  arg0_sx: number,
  arg1_sy: number,
  arg2_norm_name: string = ''
): boolean {
  //Convert from parameters
  let norm_name = arg2_norm_name
  let sx = arg0_sx
  let sy = arg1_sy

  //Guard clauses
  if (placed_count === 0)
    return false

  //Declare local instance variables
  let dup_r2 = LABEL_DUPLICATE_NAME_RADIUS_PX*LABEL_DUPLICATE_NAME_RADIUS_PX
  let m_gen = marker_cell_gen
  let m_head = marker_cell_head
  let m_next = marker_node_next
  let mgen = marker_cur_gen
  let min_d2 = LABEL_MIN_MARKER_DIST_PX*LABEL_MIN_MARKER_DIST_PX
  let search_r = norm_name ? LABEL_DUPLICATE_NAME_RADIUS_PX : LABEL_MIN_MARKER_DIST_PX
  let mgx1 = Math.max(0, Math.floor((sx - search_r + ORIGIN_X)*INV_CELL_W))
  let mgx2 = Math.min(coll_cols - 1, Math.floor((sx + search_r + ORIGIN_X)*INV_CELL_W))
  let mgy1 = Math.max(0, Math.floor((sy - search_r + ORIGIN_Y)*INV_CELL_H))
  let mgy2 = Math.min(coll_rows - 1, Math.floor((sy + search_r + ORIGIN_Y)*INV_CELL_H))
  let mx = placed_marker_x
  let my = placed_marker_y

  //Function body
  for (let y = mgy1; y <= mgy2; y++) {
    let row_off = y*coll_cols
    for (let x = mgx1; x <= mgx2; x++) {
      let cell = row_off + x
      if (m_gen[cell] !== mgen)
        continue
      for (let i = m_head[cell]; i !== -1; i = m_next[i]) {
        let dx = sx - mx[i]
        let dy = sy - my[i]
        let d2 = dx*dx + dy*dy
        if (d2 < min_d2)
          return true
        if (norm_name && d2 < dup_r2 && placed_names[i] === norm_name)
          return true
      }
    }
  }

  //Return statement
  return false
}


/**
 * Inserts a committed label box and its attached marker centre into the flat spatial collision grid.
 *
 * @param {number} arg0_x1
 * @param {number} arg1_y1
 * @param {number} arg2_x2
 * @param {number} arg3_y2
 * @param {number} arg4_marker_x
 * @param {number} arg5_marker_y
 * @param {number} arg6_marker_rad
 * @param {string} [arg7_norm_name='']
 *
 * @returns {void}
 */
export function insertLabelIntoGrid (
  arg0_x1: number,
  arg1_y1: number,
  arg2_x2: number,
  arg3_y2: number,
  arg4_marker_x: number,
  arg5_marker_y: number,
  arg6_marker_rad: number,
  arg7_norm_name: string = '',
  arg8_marker_lat: number = 0,
  arg9_marker_lon: number = 0
): void {
  //Convert from parameters
  let marker_lat = arg8_marker_lat
  let marker_lon = arg9_marker_lon
  let marker_rad = Math.max(3.25, Math.min(6, arg6_marker_rad))
  let marker_x = arg4_marker_x
  let marker_y = arg5_marker_y
  let norm_name = arg7_norm_name
  let x1 = arg0_x1
  let x2 = arg2_x2
  let y1 = arg1_y1
  let y2 = arg3_y2

  //Declare local instance variables
  let box_idx = placed_count
  let gx1 = Math.max(0, Math.floor((x1 - active_pad_x + ORIGIN_X)*INV_CELL_W))
  let gx2 = Math.min(coll_cols - 1, Math.floor((x2 + active_pad_x + ORIGIN_X)*INV_CELL_W))
  let gy1 = Math.max(0, Math.floor((y1 - active_pad_y + ORIGIN_Y)*INV_CELL_H))
  let gy2 = Math.min(coll_rows - 1, Math.floor((y2 + active_pad_y + ORIGIN_Y)*INV_CELL_H))
  let needed_nodes = coll_node_used + (gx2 - gx1 + 1)*(gy2 - gy1 + 1)

  //Function body
  ensurePlacedCapacity(box_idx + 1)
  placed_x1[box_idx] = x1
  placed_y1[box_idx] = y1
  placed_x2[box_idx] = x2
  placed_y2[box_idx] = y2
  placed_marker_lat[box_idx] = marker_lat
  placed_marker_lon[box_idx] = marker_lon
  placed_marker_x[box_idx] = marker_x
  placed_marker_y[box_idx] = marker_y
  placed_marker_r[box_idx] = marker_rad
  placed_names[box_idx] = norm_name
  placed_count = box_idx + 1

  //Hash marker dot into single spatial cell (`O(1)` lookup for marker protection & duplicate-name queries)
  let mcx = Math.max(0, Math.min(coll_cols - 1, Math.floor((marker_x + ORIGIN_X)*INV_CELL_W)))
  let mcy = Math.max(0, Math.min(coll_rows - 1, Math.floor((marker_y + ORIGIN_Y)*INV_CELL_H)))
  let mcell = mcy*coll_cols + mcx
  marker_node_next[box_idx] = marker_cell_gen[mcell] === marker_cur_gen ? marker_cell_head[mcell] : -1
  marker_cell_head[mcell] = box_idx
  marker_cell_gen[mcell] = marker_cur_gen

  if (needed_nodes > coll_node_box.length) {
    let next_sz = Math.max(needed_nodes, coll_node_box.length*2)
    let nb = new Int32Array(next_sz)
    let nn = new Int32Array(next_sz)
    nb.set(coll_node_box)
    nn.set(coll_node_next)
    coll_node_box = nb
    coll_node_next = nn
  }

  let c_gen = coll_cell_gen
  let c_head = coll_cell_head
  let gen = coll_cur_gen
  let n_box = coll_node_box
  let n_next = coll_node_next
  let used = coll_node_used

  for (let y = gy1; y <= gy2; y++) {
    let row_off = y*coll_cols
    for (let x = gx1; x <= gx2; x++) {
      let cell = row_off + x
      let prev_head = c_gen[cell] === gen ? c_head[cell] : -1
      n_box[used] = box_idx
      n_next[used] = prev_head
      c_head[cell] = used
      c_gen[cell] = gen
      used++
    }
  }
  coll_node_used = used
}


/**
 * Resets the flat spatial collision grid for a fresh viewport placement pass (`O(1)` via generation stamp).
 *
 * @param {number} arg0_window_w
 * @param {number} arg1_window_h
 * @param {number} [arg2_expected_max=512]
 *
 * @returns {void}
 */
export function resetLabelCollisionGrid (
  arg0_window_w: number,
  arg1_window_h: number,
  arg2_expected_max: number = 512,
  arg3_pad_x: number = LABEL_COLLISION_PAD_X,
  arg4_pad_y: number = LABEL_COLLISION_PAD_Y,
  arg5_ink_trim_x: number = 2.5,
  arg6_ink_trim_y: number = 0.75
): void {
  //Convert from parameters
  let expected_max = arg2_expected_max
  let ink_trim_x = Number.isFinite(arg5_ink_trim_x) ? Math.max(0, arg5_ink_trim_x) : 2.5
  let ink_trim_y = Number.isFinite(arg6_ink_trim_y) ? Math.max(0, arg6_ink_trim_y) : 0.75
  let pad_x = Number.isFinite(arg3_pad_x) ? Math.max(0, arg3_pad_x) : LABEL_COLLISION_PAD_X
  let pad_y = Number.isFinite(arg4_pad_y) ? Math.max(0, arg4_pad_y) : LABEL_COLLISION_PAD_Y
  let window_h = arg1_window_h
  let window_w = arg0_window_w

  //Declare local instance variables
  let next_cols = Math.max(8, Math.ceil((window_w + ORIGIN_X*3)*INV_CELL_W) + 1)
  let next_rows = Math.max(8, Math.ceil((window_h + ORIGIN_Y*3)*INV_CELL_H) + 1)
  let total = next_cols*next_rows

  //Function body
  active_ink_trim_x = ink_trim_x
  active_ink_trim_y = ink_trim_y
  active_pad_x = pad_x
  active_pad_y = pad_y
  coll_cols = next_cols
  coll_rows = next_rows
  if (coll_cell_gen.length < total) {
    coll_cell_gen = new Uint32Array(total)
    coll_cell_head = new Int32Array(total)
    coll_cur_gen = 1
    marker_cell_gen = new Uint32Array(total)
    marker_cell_head = new Int32Array(total)
    marker_cur_gen = 1
  } else {
    coll_cur_gen++
    if (coll_cur_gen >= 0xFFFFFFFE) {
      coll_cell_gen.fill(0)
      coll_cur_gen = 1
    }
    marker_cur_gen++
    if (marker_cur_gen >= 0xFFFFFFFE) {
      marker_cell_gen.fill(0)
      marker_cur_gen = 1
    }
  }
  coll_node_used = 0
  placed_count = 0
  placed_names.length = 0
  ensurePlacedCapacity(expected_max)
}


/**
 * Updates an already-committed label box in-place and refreshes spatial hash cells (used only during
 * Tier-0 Top-10 single-swap resolution when `placed_count <= 10`).
 *
 * @param {number} arg0_box_idx
 * @param {number} arg1_x1
 * @param {number} arg2_y1
 * @param {number} arg3_x2
 * @param {number} arg4_y2
 *
 * @returns {void}
 */
export function updateLabelBoxInGrid (
  arg0_box_idx: number,
  arg1_x1: number,
  arg2_y1: number,
  arg3_x2: number,
  arg4_y2: number
): void {
  //Convert from parameters
  let box_idx = arg0_box_idx
  let x1 = arg1_x1
  let x2 = arg3_x2
  let y1 = arg2_y1
  let y2 = arg4_y2

  //Guard clauses
  if (box_idx < 0 || box_idx >= placed_count)
    return

  //Function body
  placed_x1[box_idx] = x1
  placed_y1[box_idx] = y1
  placed_x2[box_idx] = x2
  placed_y2[box_idx] = y2

  //O(1) generation bump + re-insert the <= 10 active boxes
  coll_cur_gen++
  if (coll_cur_gen >= 0xFFFFFFFE) {
    coll_cell_gen.fill(0)
    coll_cur_gen = 1
  }
  coll_node_used = 0

  let c_gen = coll_cell_gen
  let c_head = coll_cell_head
  let gen = coll_cur_gen
  let n_box = coll_node_box
  let n_next = coll_node_next
  let used = 0

  for (let b = 0; b < placed_count; b++) {
    let gx1 = Math.max(0, Math.floor((placed_x1[b] - active_pad_x + ORIGIN_X)*INV_CELL_W))
    let gx2 = Math.min(coll_cols - 1, Math.floor((placed_x2[b] + active_pad_x + ORIGIN_X)*INV_CELL_W))
    let gy1 = Math.max(0, Math.floor((placed_y1[b] - active_pad_y + ORIGIN_Y)*INV_CELL_H))
    let gy2 = Math.min(coll_rows - 1, Math.floor((placed_y2[b] + active_pad_y + ORIGIN_Y)*INV_CELL_H))
    let needed = used + (gx2 - gx1 + 1)*(gy2 - gy1 + 1)
    if (needed > coll_node_box.length) {
      let next_sz = Math.max(needed, coll_node_box.length*2)
      let nb = new Int32Array(next_sz)
      let nn = new Int32Array(next_sz)
      nb.set(coll_node_box)
      nn.set(coll_node_next)
      coll_node_box = nb
      coll_node_next = nn
      n_box = nb
      n_next = nn
    }
    for (let y = gy1; y <= gy2; y++) {
      let row_off = y*coll_cols
      for (let x = gx1; x <= gx2; x++) {
        let cell = row_off + x
        let prev_head = c_gen[cell] === gen ? c_head[cell] : -1
        n_box[used] = b
        n_next[used] = prev_head
        c_head[cell] = used
        c_gen[cell] = gen
        used++
      }
    }
  }
  coll_node_used = used
}
