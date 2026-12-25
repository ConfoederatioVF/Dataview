import {
  LABEL_MIN_HALF_HEIGHT_PX,
  LABEL_MIN_WIDTH_PX,
  LABEL_MINKOWSKI_LEFT_PAD,
  LABEL_MINKOWSKI_RIGHT_PAD,
  LABEL_MINKOWSKI_Y_PAD,
} from './stadester_label_metrics.ts'

//Module-scoped reusable flat collision grid & L1 Minkowski dead-zone bitset (zero per-frame GC allocations)
let coll_cell_gen = new Uint32Array(4096)
let coll_cell_head = new Int32Array(4096)
let coll_cur_gen = 1
let coll_node_box = new Int32Array(4096)
let coll_node_next = new Int32Array(4096)
let coll_node_used = 0
let dead_bits = new Uint32Array(24576)
let dead_tile_rev = new Uint32Array(1024)
let dead4_bits = new Uint32Array(6144)
let dead4_cols = 0
let dead4_row_words = 0
let dead4_rows = 0

export interface FlatCollisionState {
  cell_gen: Uint32Array
  cell_head: Int32Array
  coll_cols: number
  coll_gen: number
  coll_rows: number
  dead_bits: Uint32Array
  dead_cols: number
  dead_row_words: number
  dead_rows: number
  dead_tile_rev: Uint32Array
  dead_tile_rows: number
  dead4_bits: Uint32Array
  dead4_cols: number
  dead4_row_words: number
  dead4_rows: number
  node_box: Int32Array
  node_next: Int32Array
}


/**
 * Marks `4x4 px` L1-resident Minkowski exclusion tiles strictly inside a placed label's exact collision box.
 * Any candidate anchor `(box_x1, sy)` whose `4x4 px` bit is `1` is guaranteed to collide with this label.
 *
 * @returns {void}
 */
export function markDead4Box (
  arg0_x1: number,
  arg1_y1: number,
  arg2_x2: number,
  arg3_y2: number
): void {
  let tx_start = Math.max(0, Math.floor((arg0_x1 - LABEL_MINKOWSKI_LEFT_PAD + 80)*0.25) + 1)
  let tx_end = Math.min(dead4_cols - 1, Math.ceil((arg2_x2 + LABEL_MINKOWSKI_RIGHT_PAD + 80)*0.25) - 2)
  let ty_start = Math.max(0, Math.floor((arg1_y1 - LABEL_MINKOWSKI_Y_PAD + 40)*0.25) + 1)
  let ty_end = Math.min(dead4_rows - 1, Math.ceil((arg3_y2 + LABEL_MINKOWSKI_Y_PAD + 40)*0.25) - 2)
  if (tx_start > tx_end || ty_start > ty_end)
    return

  let db = dead4_bits
  let rw = dead4_row_words
  let w0 = tx_start >>> 5
  let w1 = tx_end >>> 5
  let m0 = (0xFFFFFFFF << (tx_start & 31)) >>> 0
  let m1 = (0xFFFFFFFF >>> (31 - (tx_end & 31))) >>> 0
  if (w0 === w1) {
    let mask = (m0 & m1) >>> 0
    for (let y = ty_start; y <= ty_end; y++)
      db[y*rw + w0] |= mask
  } else {
    for (let y = ty_start; y <= ty_end; y++) {
      let r_off = y*rw
      db[r_off + w0] |= m0
      for (let x = w0 + 1; x < w1; x++)
        db[r_off + x] = 0xFFFFFFFF
      db[r_off + w1] |= m1
    }
  }
}


/**
 * Returns the live flat collision linked-list node arrays (which may grow during `insertPlacedBoxFlat`).
 *
 * @returns {{ node_box: Int32Array; node_next: Int32Array }}
 */
export function getFlatCollisionNodes (): { node_box: Int32Array; node_next: Int32Array } {
  return { node_box: coll_node_box, node_next: coll_node_next }
}


/**
 * Tests exact AABB overlap of `(arg0_x1, arg1_y1, arg2_x2, arg3_y2)` against the flat collision grid
 * with zero Map lookups.
 *
 * @param {number} arg0_x1
 * @param {number} arg1_y1
 * @param {number} arg2_x2
 * @param {number} arg3_y2
 * @param {Float32Array} arg4_px1
 * @param {Float32Array} arg5_py1
 * @param {Float32Array} arg6_px2
 * @param {Float32Array} arg7_py2
 * @param {number} arg8_coll_cols
 * @param {number} arg9_coll_rows
 * @param {number} arg10_coll_gen
 *
 * @returns {boolean}
 */
export function collidesInFlatGrid (
  arg0_x1: number,
  arg1_y1: number,
  arg2_x2: number,
  arg3_y2: number,
  arg4_px1: Float32Array,
  arg5_py1: Float32Array,
  arg6_px2: Float32Array,
  arg7_py2: Float32Array,
  arg8_coll_cols: number,
  arg9_coll_rows: number,
  arg10_coll_gen: number,
  arg11_pad_x: number = 4,
  arg12_pad_y: number = 2
): boolean {
  //Convert from parameters
  let coll_cols = arg8_coll_cols
  let coll_gen = arg10_coll_gen
  let coll_rows = arg9_coll_rows
  let pad_x = arg11_pad_x
  let pad_y = arg12_pad_y
  let px1 = arg4_px1
  let px2 = arg6_px2
  let py1 = arg5_py1
  let py2 = arg7_py2
  let x1 = arg0_x1
  let x2 = arg2_x2
  let y1 = arg1_y1
  let y2 = arg3_y2

  //Declare local instance variables
  let c_gen = coll_cell_gen
  let c_head = coll_cell_head
  let gx1 = Math.max(0, Math.floor((x1 - pad_x + 144)*(1/72)))
  let gx2 = Math.min(coll_cols - 1, Math.floor((x2 + pad_x + 144)*(1/72)))
  let gy1 = Math.max(0, Math.floor((y1 - pad_y + 64)*(1/32)))
  let gy2 = Math.min(coll_rows - 1, Math.floor((y2 + pad_y + 64)*(1/32)))
  let n_box = coll_node_box
  let n_next = coll_node_next

  //Function body
  for (let y = gy1; y <= gy2; y++) {
    let row_off = y*coll_cols
    for (let x = gx1; x <= gx2; x++) {
      let cell = row_off + x
      if (c_gen[cell] !== coll_gen)
        continue
      for (let i = c_head[cell]; i !== -1; i = n_next[i]) {
        let bi = n_box[i]
        if (x1 < px2[bi] + pad_x && x2 > px1[bi] - pad_x && y1 < py2[bi] + pad_y && y2 > py1[bi] - pad_y)
          return true
      }
    }
  }

  //Return statement
  return false
}


/**
 * Sums the `64x64 px` dirty-revision counters overlapping screen anchor box `[ax1, sy1, ax2, sy2]`,
 * returning `-1` if the box lies partially outside the tracked Minkowski dead-zone domain.
 *
 * @param {number} arg0_ax1
 * @param {number} arg1_sy1
 * @param {number} arg2_ax2
 * @param {number} arg3_sy2
 * @param {number} arg4_dead_cols
 * @param {number} arg5_dead_rows
 * @param {number} arg6_dead_row_words
 * @param {number} arg7_dead_tile_rows
 *
 * @returns {number}
 */
export function computeDeadTileRevSum (
  arg0_ax1: number,
  arg1_sy1: number,
  arg2_ax2: number,
  arg3_sy2: number,
  arg4_dead_cols: number,
  arg5_dead_rows: number,
  arg6_dead_row_words: number,
  arg7_dead_tile_rows: number
): number {
  //Convert from parameters
  let ax1 = arg0_ax1
  let ax2 = arg2_ax2
  let dead_cols = arg4_dead_cols
  let dead_row_words = arg6_dead_row_words
  let dead_rows = arg5_dead_rows
  let dead_tile_rows = arg7_dead_tile_rows
  let sy1 = arg1_sy1
  let sy2 = arg3_sy2

  //Declare local instance variables
  let tx0 = Math.floor((ax1 + 80)*0.5)
  let tx1 = Math.floor((ax2 + 80)*0.5)
  let ty0 = Math.floor((sy1 + 40)*0.5)
  let ty1 = Math.floor((sy2 + 40)*0.5)

  //Guard clauses
  if (tx0 < 0 || ty0 < 0 || tx1 >= dead_cols || ty1 >= dead_rows)
    return -1

  //Function body
  let dtr = dead_tile_rev
  let rsum = 0
  let rw0 = tx0 >>> 5
  let rw1 = tx1 >>> 5
  let ry0 = ty0 >>> 5
  let ry1 = Math.min(dead_tile_rows - 1, ty1 >>> 5)
  for (let y = ry0; y <= ry1; y++) {
    let ro = y*dead_row_words
    for (let x = rw0; x <= rw1; x++)
      rsum += dtr[ro + x]
  }

  //Return statement
  return rsum
}


/**
 * Inserts placed label `arg0_box_idx` into flat collision grid cells `[gx1..gx2] x [gy1..gy2]`
 * and, when `arg11_enable_dead_bits` is true, marks all `2x2 px` screen tiles strictly enclosed
 * inside its exact Minkowski exclusion zone via word bitmasks.
 *
 * @param {number} arg0_box_idx
 * @param {number} arg1_x1
 * @param {number} arg2_y1
 * @param {number} arg3_x2
 * @param {number} arg4_y2
 * @param {number} arg5_coll_cols
 * @param {number} arg6_coll_rows
 * @param {number} arg7_coll_gen
 * @param {number} arg8_dead_cols
 * @param {number} arg9_dead_rows
 * @param {number} arg10_dead_row_words
 * @param {boolean} arg11_enable_dead_bits
 *
 * @returns {void}
 */
export function insertPlacedBoxFlat (
  arg0_box_idx: number,
  arg1_x1: number,
  arg2_y1: number,
  arg3_x2: number,
  arg4_y2: number,
  arg5_coll_cols: number,
  arg6_coll_rows: number,
  arg7_coll_gen: number,
  arg8_dead_cols: number,
  arg9_dead_rows: number,
  arg10_dead_row_words: number,
  arg11_enable_dead_bits: boolean
): void {
  //Convert from parameters
  let box_idx = arg0_box_idx
  let coll_cols = arg5_coll_cols
  let coll_gen = arg7_coll_gen
  let coll_rows = arg6_coll_rows
  let dead_cols = arg8_dead_cols
  let dead_row_words = arg10_dead_row_words
  let dead_rows = arg9_dead_rows
  let enable_dead_bits = arg11_enable_dead_bits
  let x1 = arg1_x1
  let x2 = arg3_x2
  let y1 = arg2_y1
  let y2 = arg4_y2

  //Declare local instance variables
  let gx1 = Math.max(0, Math.floor((x1 - 4 + 144)*(1/72)))
  let gx2 = Math.min(coll_cols - 1, Math.floor((x2 + 4 + 144)*(1/72)))
  let gy1 = Math.max(0, Math.floor((y1 - 2 + 64)*(1/32)))
  let gy2 = Math.min(coll_rows - 1, Math.floor((y2 + 2 + 64)*(1/32)))
  let needed_nodes = coll_node_used + (gx2 - gx1 + 1)*(gy2 - gy1 + 1)

  //Function body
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
  let n_box = coll_node_box
  let n_next = coll_node_next
  let used = coll_node_used

  for (let y = gy1; y <= gy2; y++) {
    let row_off = y*coll_cols
    for (let x = gx1; x <= gx2; x++) {
      let cell = row_off + x
      let prev_head = c_gen[cell] === coll_gen ? c_head[cell] : -1
      n_box[used] = box_idx
      n_next[used] = prev_head
      c_head[cell] = used
      c_gen[cell] = coll_gen
      used++
    }
  }
  coll_node_used = used

  if (!enable_dead_bits)
    return

  //Mark 2x2 screen tiles strictly enclosed inside the exact Minkowski exclusion zone:
  //Any candidate anchor (ax = sx + rad + 4, sy) strictly inside (x1 - LEFT_PAD, x2 + RIGHT_PAD) x (y1 - Y_PAD, y2 + Y_PAD)
  //is guaranteed to collide with this placed label (since min text_w >= LABEL_MIN_WIDTH_PX and min hh >= LABEL_MIN_HALF_HEIGHT_PX).
  let tx_start = Math.max(0, Math.floor((x1 - LABEL_MINKOWSKI_LEFT_PAD + 80)*0.5) + 1)
  let tx_end = Math.min(dead_cols - 1, Math.ceil((x2 + LABEL_MINKOWSKI_RIGHT_PAD + 80)*0.5) - 2)
  let ty_start = Math.max(0, Math.floor((y1 - LABEL_MINKOWSKI_Y_PAD + 40)*0.5) + 1)
  let ty_end = Math.min(dead_rows - 1, Math.ceil((y2 + LABEL_MINKOWSKI_Y_PAD + 40)*0.5) - 2)

  if (tx_start <= tx_end && ty_start <= ty_end) {
    let db = dead_bits
    let dtr = dead_tile_rev
    let w0 = tx_start >>> 5
    let w1 = tx_end >>> 5
    let m0 = (0xFFFFFFFF << (tx_start & 31)) >>> 0
    let m1 = (0xFFFFFFFF >>> (31 - (tx_end & 31))) >>> 0
    if (w0 === w1) {
      let mask = (m0 & m1) >>> 0
      for (let y = ty_start; y <= ty_end; y++)
        db[y*dead_row_words + w0] |= mask
    } else {
      for (let y = ty_start; y <= ty_end; y++) {
        let r_off = y*dead_row_words
        db[r_off + w0] |= m0
        for (let x = w0 + 1; x < w1; x++)
          db[r_off + x] = 0xFFFFFFFF
        db[r_off + w1] |= m1
      }
    }
    let rty0 = ty_start >>> 5
    let rty1 = ty_end >>> 5
    for (let y = rty0; y <= rty1; y++) {
      let ro = y*dead_row_words
      for (let x = w0; x <= w1; x++)
        dtr[ro + x]++
    }
  }
}


/**
 * Exact, mathematically conservative cell-level occlusion test combining:
 * 1) Single-box complete containment in the flat collision grid using the cell's exact `min_text_w` (zero quantisation loss), and
 * 2) Multi-box union coverage in the `2x2 px` Minkowski bitset across both anchor `[ax1..ax2]` and width-shifted probes.
 *
 * @param {number} arg0_ax1
 * @param {number} arg1_sy1
 * @param {number} arg2_ax2
 * @param {number} arg3_sy2
 * @param {number} arg4_min_text_w
 * @param {Float32Array} arg5_px1
 * @param {Float32Array} arg6_py1
 * @param {Float32Array} arg7_px2
 * @param {Float32Array} arg8_py2
 * @param {number} arg9_coll_cols
 * @param {number} arg10_coll_rows
 * @param {number} arg11_coll_gen
 * @param {number} arg12_dead_cols
 * @param {number} arg13_dead_rows
 * @param {number} arg14_dead_row_words
 *
 * @returns {boolean}
 */
export function isCellBoxDeadEnhanced (
  arg0_ax1: number,
  arg1_sy1: number,
  arg2_ax2: number,
  arg3_sy2: number,
  arg4_min_text_w: number,
  arg5_px1: Float32Array,
  arg6_py1: Float32Array,
  arg7_px2: Float32Array,
  arg8_py2: Float32Array,
  arg9_coll_cols: number,
  arg10_coll_rows: number,
  arg11_coll_gen: number,
  arg12_dead_cols: number,
  arg13_dead_rows: number,
  arg14_dead_row_words: number
): boolean {
  //Convert from parameters
  let ax1 = arg0_ax1
  let ax2 = arg2_ax2
  let coll_cols = arg9_coll_cols
  let coll_gen = arg11_coll_gen
  let coll_rows = arg10_coll_rows
  let dead_cols = arg12_dead_cols
  let dead_row_words = arg14_dead_row_words
  let dead_rows = arg13_dead_rows
  let min_text_w = arg4_min_text_w
  let px1 = arg5_px1
  let px2 = arg7_px2
  let py1 = arg6_py1
  let py2 = arg8_py2
  let sy1 = arg1_sy1
  let sy2 = arg3_sy2

  //Function body
  //1. Single-box complete containment check (exact float bounds, zero 2px rounding loss)
  let x_hi_probe = ax1 + min_text_w
  let gy_mid = Math.floor(((sy1 + sy2)*0.5 + 64)*(1/32))
  if (gy_mid >= 0 && gy_mid < coll_rows) {
    let gx0: number
    let gx1: number
    if (ax2 <= x_hi_probe) {
      gx0 = Math.max(0, Math.floor((ax2 + 144)*(1/72)))
      gx1 = Math.min(coll_cols - 1, Math.floor((x_hi_probe + 144)*(1/72)))
    } else {
      gx0 = Math.max(0, Math.min(coll_cols - 1, Math.floor(((ax1 + ax2)*0.5 + 144)*(1/72))))
      gx1 = gx0
    }
    let c_gen = coll_cell_gen
    let c_head = coll_cell_head
    let n_box = coll_node_box
    let n_next = coll_node_next
    let row_off = gy_mid*coll_cols
    let sy2_m = sy2 - LABEL_MIN_HALF_HEIGHT_PX
    let sy1_p = sy1 + LABEL_MIN_HALF_HEIGHT_PX
    for (let x = gx0; x <= gx1; x++) {
      let cell = row_off + x
      if (c_gen[cell] !== coll_gen)
        continue
      for (let i = c_head[cell]; i !== -1; i = n_next[i]) {
        let bi = n_box[i]
        if (ax2 < px2[bi] + 4 && x_hi_probe > px1[bi] - 4 && sy2_m < py2[bi] + 2 && sy1_p > py1[bi] - 2)
          return true
      }
    }
  }

  //2. Multi-box union in 2x2px Minkowski bitset
  if (isScreenBoxDeadInMinkowski(ax1, sy1, ax2, sy2, dead_cols, dead_rows, dead_row_words))
    return true

  //3. Width-shifted multi-box union using exact cell min_text_w (>= LABEL_MIN_WIDTH_PX)
  let shift_tiles = Math.floor((min_text_w - LABEL_MIN_WIDTH_PX)*0.5)
  if (shift_tiles < 1)
    return false

  let tx0 = Math.floor((ax1 + 80)*0.5)
  let tx1 = Math.floor((ax2 + 80)*0.5)
  let ty0 = Math.floor((sy1 + 40)*0.5)
  let ty1 = Math.floor((sy2 + 40)*0.5)
  if (tx0 < 0 || ty0 < 0 || tx1 + shift_tiles >= dead_cols || ty1 >= dead_rows)
    return false
  if ((tx1 - tx0) > 64 || (ty1 - ty0) > 64)
    return false

  let db = dead_bits
  let half_shift = shift_tiles >= 10 ? (shift_tiles >>> 1) : 0
  for (let y = ty0; y <= ty1; y++) {
    let r_off = y*dead_row_words
    for (let x = tx0; x <= tx1; x++) {
      if ((db[r_off + (x >>> 5)] & (1 << (x & 31))) !== 0)
        continue
      let sx_r = x + shift_tiles
      if ((db[r_off + (sx_r >>> 5)] & (1 << (sx_r & 31))) !== 0)
        continue
      if (half_shift > 0) {
        let sx_m = x + half_shift
        if ((db[r_off + (sx_m >>> 5)] & (1 << (sx_m & 31))) !== 0)
          continue
      }
      return false
    }
  }

  //Return statement
  return true
}


/**
 * Returns whether every `2x2 px` tile covering screen anchor box `[ax1, ay1, ax2, ay2]` is strictly dead
 * in the word-aligned L1 Minkowski bitset.
 *
 * @param {number} arg0_ax1
 * @param {number} arg1_ay1
 * @param {number} arg2_ax2
 * @param {number} arg3_ay2
 * @param {number} arg4_dead_cols
 * @param {number} arg5_dead_rows
 * @param {number} arg6_dead_row_words
 *
 * @returns {boolean}
 */
export function isScreenBoxDeadInMinkowski (
  arg0_ax1: number,
  arg1_ay1: number,
  arg2_ax2: number,
  arg3_ay2: number,
  arg4_dead_cols: number,
  arg5_dead_rows: number,
  arg6_dead_row_words: number
): boolean {
  //Convert from parameters
  let ax1 = arg0_ax1
  let ax2 = arg2_ax2
  let ay1 = arg1_ay1
  let ay2 = arg3_ay2
  let dead_cols = arg4_dead_cols
  let dead_row_words = arg6_dead_row_words
  let dead_rows = arg5_dead_rows

  //Declare local instance variables
  let tx0 = Math.floor((ax1 + 80)*0.5)
  let tx1 = Math.floor((ax2 + 80)*0.5)
  let ty0 = Math.floor((ay1 + 40)*0.5)
  let ty1 = Math.floor((ay2 + 40)*0.5)

  //Guard clauses
  if (tx0 < 0 || ty0 < 0 || tx1 >= dead_cols || ty1 >= dead_rows)
    return false
  if ((tx1 - tx0) > 128 || (ty1 - ty0) > 128)
    return false

  //Function body
  let db = dead_bits
  let w0 = tx0 >>> 5
  let w1 = tx1 >>> 5
  let m0 = (0xFFFFFFFF << (tx0 & 31)) >>> 0
  let m1 = (0xFFFFFFFF >>> (31 - (tx1 & 31))) >>> 0

  if (w0 === w1) {
    let mask = (m0 & m1) >>> 0
    for (let y = ty0; y <= ty1; y++) {
      if (((db[y*dead_row_words + w0] & mask) >>> 0) !== mask)
        return false
    }
  } else {
    for (let y = ty0; y <= ty1; y++) {
      let r_off = y*dead_row_words
      if (((db[r_off + w0] & m0) >>> 0) !== m0)
        return false
      for (let x = w0 + 1; x < w1; x++) {
        if (db[r_off + x] !== 0xFFFFFFFF)
          return false
      }
      if (((db[r_off + w1] & m1) >>> 0) !== m1)
        return false
    }
  }

  //Return statement
  return true
}


/**
 * Resets and returns the reusable flat generation-stamped collision grid and, when `arg2_enable_dead_bits`
 * is true, clears the `2x2 px` L1 Minkowski dead-zone bitset + `64x64 px` dirty-revision counters.
 *
 * @param {number} arg0_window_w
 * @param {number} arg1_window_h
 * @param {boolean} [arg2_enable_dead_bits=true]
 *
 * @returns {FlatCollisionState}
 */
export function resetFlatCollisionState (
  arg0_window_w: number,
  arg1_window_h: number,
  arg2_enable_dead_bits: boolean = true
): FlatCollisionState {
  //Convert from parameters
  let enable_dead_bits = arg2_enable_dead_bits
  let window_h = arg1_window_h
  let window_w = arg0_window_w

  //Declare local instance variables
  let coll_cols = Math.max(8, Math.ceil((window_w + 432)/72) + 1)
  let coll_rows = Math.max(8, Math.ceil((window_h + 192)/32) + 1)
  let coll_total = coll_cols*coll_rows
  let dead_cols = Math.max(32, Math.ceil((window_w + 240)*0.5) + 1)
  let dead_row_words = (dead_cols + 31) >>> 5
  let dead_rows = Math.max(32, Math.ceil((window_h + 80)*0.5) + 1)
  let dead_words = dead_row_words*dead_rows
  let dead_tile_rows = (dead_rows + 31) >>> 5
  let dead_tile_total = dead_row_words*dead_tile_rows

  //Function body
  if (coll_cell_gen.length < coll_total) {
    coll_cell_gen = new Uint32Array(coll_total)
    coll_cell_head = new Int32Array(coll_total)
    coll_cur_gen = 1
  } else {
    coll_cur_gen++
    if (coll_cur_gen >= 0xFFFFFFFE) {
      coll_cell_gen.fill(0)
      coll_cur_gen = 1
    }
  }
  coll_node_used = 0

  if (enable_dead_bits) {
    if (dead_bits.length < dead_words)
      dead_bits = new Uint32Array(dead_words)
    dead_bits.fill(0, 0, dead_words)

    if (dead_tile_rev.length < dead_tile_total)
      dead_tile_rev = new Uint32Array(dead_tile_total)
    dead_tile_rev.fill(0, 0, dead_tile_total)
  }

  let dead4_c = Math.max(16, Math.ceil((window_w + 240)*0.25) + 1)
  let dead4_rw = (dead4_c + 31) >>> 5
  let dead4_r = Math.max(16, Math.ceil((window_h + 80)*0.25) + 1)
  let dead4_words = dead4_rw*dead4_r
  dead4_cols = dead4_c
  dead4_row_words = dead4_rw
  dead4_rows = dead4_r
  if (!enable_dead_bits) {
    if (dead4_bits.length < dead4_words)
      dead4_bits = new Uint32Array(dead4_words)
    dead4_bits.fill(0, 0, dead4_words)
  }

  //Return statement
  return {
    cell_gen: coll_cell_gen,
    cell_head: coll_cell_head,
    coll_cols,
    coll_gen: coll_cur_gen,
    coll_rows,
    dead_bits,
    dead_cols,
    dead_row_words,
    dead_rows,
    dead_tile_rev,
    dead_tile_rows,
    dead4_bits,
    dead4_cols: dead4_c,
    dead4_row_words: dead4_rw,
    dead4_rows: dead4_r,
    node_box: coll_node_box,
    node_next: coll_node_next,
  }
}
