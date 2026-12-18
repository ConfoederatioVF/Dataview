/**
 * Polygon geometry sanitiser and 2D planar topology utilities for Deck.gl and GIS pipelines.
 * Enforces RFC 7946 winding order (CCW exterior rings, CW interior holes), removes degenerate rings
 * and backtrack spikes, untangles self-intersecting bowties, validates strict hole containment and
 * hole-to-hole disjointness, and prevents triangulation artefacts in Earcut.
 */

let AREA_EPS = 1e-12
let COORD_EQ_SQ_EPS = 1e-22
let GRID_DIRECT_EDGE_LIMIT = 48
let MAX_UNTANGLE_PASSES = 48
let PAIR_DIRECT_PRODUCT_LIMIT = 1024
let SEG_TOUCH_EPS = 1e-10


/**
 * Computes the 2D bounding box `[min_x, min_y, max_x, max_y]` of a coordinate ring.
 *
 * @param {number[][]} arg0_ring - Array of `[lng, lat]` coordinate pairs
 *
 * @returns {[number, number, number, number]}
 */
export function computeRingBBox (arg0_ring: number[][]): [number, number, number, number] {
  //Convert from parameters
  let ring = arg0_ring

  //Declare local instance variables
  let max_x = -Infinity
  let max_y = -Infinity
  let min_x = Infinity
  let min_y = Infinity

  //Guard clauses
  if (!ring || ring.length === 0)
    return [0, 0, 0, 0]

  //Function body
  for (let i = 0; i < ring.length; i++) {
    let x = ring[i][0]
    let y = ring[i][1]
    if (x < min_x)
      min_x = x
    if (x > max_x)
      max_x = x
    if (y < min_y)
      min_y = y
    if (y > max_y)
      max_y = y
  }

  //Return statement
  return [min_x, min_y, max_x, max_y]
}


/**
 * Computes the signed 2D planar area of a closed coordinate ring using the shoelace formula.
 * Returns a positive value for Counter-Clockwise (CCW) winding and negative for Clockwise (CW).
 *
 * @param {number[][]} arg0_ring - Array of `[lng, lat]` coordinate pairs
 *
 * @returns {number}
 */
export function computeRingSignedArea (arg0_ring: number[][]): number {
  //Convert from parameters
  let ring = arg0_ring

  //Declare local instance variables
  let area = 0
  let len: number

  //Guard clauses
  if (!ring || ring.length < 3)
    return 0

  //Function body
  len = ring.length
  for (let i = 0; i < len - 1; i++)
    area += ring[i][0]*ring[i + 1][1] - ring[i + 1][0]*ring[i][1]

  //Return statement
  return area/2
}


/**
 * Returns whether two 2D bounding boxes overlap within an optional padding tolerance.
 *
 * @param {[number, number, number, number]} arg0_a
 * @param {[number, number, number, number]} arg1_b
 * @param {number} [arg2_pad=0]
 *
 * @returns {boolean}
 */
export function doBBoxesOverlap (
  arg0_a: [number, number, number, number],
  arg1_b: [number, number, number, number],
  arg2_pad: number = 0
): boolean {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b
  let pad = arg2_pad

  //Return statement
  return !(
    a[2] + pad < b[0] ||
    b[2] + pad < a[0] ||
    a[3] + pad < b[1] ||
    b[3] + pad < a[1]
  )
}


/**
 * Finds edge intersections between two closed rings using bbox filtering and an O(N + M) uniform grid.
 *
 * @param {number[][]} arg0_ring_a
 * @param {number[][]} arg1_ring_b
 * @param {number} [arg2_max_hits=1]
 * @param {boolean} [arg3_include_touch=false]
 *
 * @returns {Array<{ i: number; j: number }>}
 */
export function findRingPairIntersections (
  arg0_ring_a: number[][],
  arg1_ring_b: number[][],
  arg2_max_hits: number = 1,
  arg3_include_touch: boolean = false
): Array<{ i: number; j: number }> {
  //Convert from parameters
  let include_touch = arg3_include_touch
  let max_hits = arg2_max_hits
  let ring_a = arg0_ring_a
  let ring_b = arg1_ring_b

  //Declare local instance variables
  let bb_a: [number, number, number, number]
  let bb_b: [number, number, number, number]
  let eps = include_touch ? SEG_TOUCH_EPS : 1e-11
  let filt_a: number[] = []
  let filt_b: number[] = []
  let hits: Array<{ i: number; j: number }> = []
  let ib_max_x: number
  let ib_max_y: number
  let ib_min_x: number
  let ib_min_y: number
  let na: number
  let nb: number

  //Guard clauses
  if (!ring_a || !ring_b || ring_a.length < 4 || ring_b.length < 4)
    return hits

  //Function body
  bb_a = computeRingBBox(ring_a)
  bb_b = computeRingBBox(ring_b)
  if (!doBBoxesOverlap(bb_a, bb_b, eps))
    return hits

  ib_min_x = Math.max(bb_a[0], bb_b[0]) - eps
  ib_min_y = Math.max(bb_a[1], bb_b[1]) - eps
  ib_max_x = Math.min(bb_a[2], bb_b[2]) + eps
  ib_max_y = Math.min(bb_a[3], bb_b[3]) + eps

  na = ring_a.length - 1
  nb = ring_b.length - 1
  for (let i = 0; i < na; i++) {
    let ax = ring_a[i][0]
    let ay = ring_a[i][1]
    let bx = ring_a[i + 1][0]
    let by = ring_a[i + 1][1]
    if (
      Math.max(ax, bx) >= ib_min_x &&
      Math.min(ax, bx) <= ib_max_x &&
      Math.max(ay, by) >= ib_min_y &&
      Math.min(ay, by) <= ib_max_y
    ) {
      filt_a.push(i)
    }
  }
  if (filt_a.length === 0)
    return hits

  for (let i = 0; i < nb; i++) {
    let cx = ring_b[i][0]
    let cy = ring_b[i][1]
    let dx = ring_b[i + 1][0]
    let dy = ring_b[i + 1][1]
    if (
      Math.max(cx, dx) >= ib_min_x &&
      Math.min(cx, dx) <= ib_max_x &&
      Math.max(cy, dy) >= ib_min_y &&
      Math.min(cy, dy) <= ib_max_y
    ) {
      filt_b.push(i)
    }
  }
  if (filt_b.length === 0)
    return hits

  if (filt_a.length*filt_b.length <= PAIR_DIRECT_PRODUCT_LIMIT || (ib_max_x - ib_min_x) < 1e-12 || (ib_max_y - ib_min_y) < 1e-12) {
    for (let i = 0; i < filt_a.length; i++) {
      let ea = filt_a[i]
      let ax = ring_a[ea][0]
      let ay = ring_a[ea][1]
      let bx = ring_a[ea + 1][0]
      let by = ring_a[ea + 1][1]
      for (let x = 0; x < filt_b.length; x++) {
        let eb = filt_b[x]
        if (findSegmentIntersection(ax, ay, bx, by, ring_b[eb][0], ring_b[eb][1], ring_b[eb + 1][0], ring_b[eb + 1][1], include_touch)) {
          hits.push({ i: ea, j: eb })
          if (hits.length >= max_hits)
            return hits
        }
      }
    }

    //Return statement
    return hits
  }

  let grid_n = Math.min(128, Math.max(8, Math.ceil(Math.sqrt(filt_a.length + filt_b.length))))
  let inv_w = grid_n/(ib_max_x - ib_min_x)
  let inv_h = grid_n/(ib_max_y - ib_min_y)
  let cells: Array<number[] | undefined> = new Array(grid_n*grid_n)
  let ax0_arr = new Int16Array(filt_a.length)
  let ay0_arr = new Int16Array(filt_a.length)

  for (let i = 0; i < filt_a.length; i++) {
    let ea = filt_a[i]
    let p0 = ring_a[ea]
    let p1 = ring_a[ea + 1]
    let cx0 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.min(p0[0], p1[0]) - ib_min_x)*inv_w)))
    let cx1 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.max(p0[0], p1[0]) - ib_min_x)*inv_w)))
    let cy0 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.min(p0[1], p1[1]) - ib_min_y)*inv_h)))
    let cy1 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.max(p0[1], p1[1]) - ib_min_y)*inv_h)))
    ax0_arr[i] = cx0
    ay0_arr[i] = cy0

    for (let y = cy0; y <= cy1; y++) {
      let row_off = y*grid_n
      for (let x = cx0; x <= cx1; x++) {
        let cid = row_off + x
        let bucket = cells[cid]
        if (!bucket) {
          bucket = []
          cells[cid] = bucket
        }
        bucket.push(i)
      }
    }
  }

  for (let i = 0; i < filt_b.length; i++) {
    let eb = filt_b[i]
    let q0 = ring_b[eb]
    let q1 = ring_b[eb + 1]
    let bx0 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.min(q0[0], q1[0]) - ib_min_x)*inv_w)))
    let bx1 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.max(q0[0], q1[0]) - ib_min_x)*inv_w)))
    let by0 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.min(q0[1], q1[1]) - ib_min_y)*inv_h)))
    let by1 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.max(q0[1], q1[1]) - ib_min_y)*inv_h)))

    for (let y = by0; y <= by1; y++) {
      let row_off = y*grid_n
      for (let x = bx0; x <= bx1; x++) {
        let bucket = cells[row_off + x]
        if (!bucket)
          continue
        for (let z = 0; z < bucket.length; z++) {
          let fa_idx = bucket[z]
          if (x !== Math.max(ax0_arr[fa_idx], bx0) || y !== Math.max(ay0_arr[fa_idx], by0))
            continue
          let ea = filt_a[fa_idx]
          if (findSegmentIntersection(ring_a[ea][0], ring_a[ea][1], ring_a[ea + 1][0], ring_a[ea + 1][1], q0[0], q0[1], q1[0], q1[1], include_touch)) {
            hits.push({ i: ea, j: eb })
            if (hits.length >= max_hits)
              return hits
          }
        }
      }
    }
  }

  //Return statement
  return hits
}


/**
 * Finds strict self-intersections (and collinear overlapping edges) within a single closed ring
 * using a fast O(N) uniform spatial grid for rings with more than 48 edges.
 *
 * @param {number[][]} arg0_ring - Closed array of `[x, y]` vertices (`ring[0] == ring[last]`)
 * @param {number} [arg1_max_hits=1]
 *
 * @returns {Array<{ i: number; j: number; point: [number, number] }>}
 */
export function findRingSelfIntersections (
  arg0_ring: number[][],
  arg1_max_hits: number = 1
): Array<{ i: number; j: number; point: [number, number] }> {
  //Convert from parameters
  let max_hits = arg1_max_hits
  let ring = arg0_ring

  //Declare local instance variables
  let bb: [number, number, number, number]
  let hits: Array<{ i: number; j: number; point: [number, number] }> = []
  let n: number

  //Guard clauses
  if (!ring || ring.length < 5)
    return hits

  //Function body
  n = ring.length - 1
  if (n <= GRID_DIRECT_EDGE_LIMIT) {
    for (let i = 0; i < n; i++) {
      let a = ring[i]
      let b = ring[i + 1]
      for (let x = i + 2; x < n; x++) {
        if (i === 0 && x === n - 1)
          continue
        let pt = findSegmentIntersection(a[0], a[1], b[0], b[1], ring[x][0], ring[x][1], ring[x + 1][0], ring[x + 1][1], false)
        if (pt) {
          hits.push({ i, j: x, point: pt })
          if (hits.length >= max_hits)
            return hits
        }
      }
    }

    //Return statement
    return hits
  }

  bb = computeRingBBox(ring)
  if ((bb[2] - bb[0]) < 1e-12 || (bb[3] - bb[1]) < 1e-12)
    return hits

  let grid_n = Math.min(128, Math.max(8, Math.ceil(Math.sqrt(n))))
  let inv_w = grid_n/(bb[2] - bb[0])
  let inv_h = grid_n/(bb[3] - bb[1])
  let cells: Array<number[] | undefined> = new Array(grid_n*grid_n)
  let ex0 = new Int16Array(n)
  let ey0 = new Int16Array(n)

  for (let i = 0; i < n; i++) {
    let a = ring[i]
    let b = ring[i + 1]
    let ax = a[0]
    let ay = a[1]
    let bx = b[0]
    let by = b[1]
    let min_x1 = ax < bx ? ax : bx
    let max_x1 = ax > bx ? ax : bx
    let min_y1 = ay < by ? ay : by
    let max_y1 = ay > by ? ay : by
    let cx0 = Math.max(0, Math.min(grid_n - 1, Math.floor((min_x1 - bb[0])*inv_w)))
    let cx1 = Math.max(0, Math.min(grid_n - 1, Math.floor((max_x1 - bb[0])*inv_w)))
    let cy0 = Math.max(0, Math.min(grid_n - 1, Math.floor((min_y1 - bb[1])*inv_h)))
    let cy1 = Math.max(0, Math.min(grid_n - 1, Math.floor((max_y1 - bb[1])*inv_h)))
    ex0[i] = cx0
    ey0[i] = cy0

    for (let y = cy0; y <= cy1; y++) {
      let row_off = y*grid_n
      for (let x = cx0; x <= cx1; x++) {
        let cid = row_off + x
        let bucket = cells[cid]
        if (bucket) {
          for (let z = 0; z < bucket.length; z++) {
            let j = bucket[z]
            if (i - j <= 1 || (j === 0 && i === n - 1))
              continue
            if (x !== (ex0[i] > ex0[j] ? ex0[i] : ex0[j]) || y !== (ey0[i] > ey0[j] ? ey0[i] : ey0[j]))
              continue
            let c = ring[j]
            let d = ring[j + 1]
            let cx = c[0]
            let cy = c[1]
            let dx = d[0]
            let dy = d[1]
            if (
              max_x1 < (cx < dx ? cx : dx) ||
              (cx > dx ? cx : dx) < min_x1 ||
              max_y1 < (cy < dy ? cy : dy) ||
              (cy > dy ? cy : dy) < min_y1
            ) {
              continue
            }
            let pt = findSegmentIntersection(cx, cy, dx, dy, ax, ay, bx, by, false)
            if (pt) {
              hits.push({ i: j, j: i, point: pt })
              if (hits.length >= max_hits)
                return hits
            }
          }
          bucket.push(i)
        } else {
          cells[cid] = [i]
        }
      }
    }
  }

  //Return statement
  return hits
}


/**
 * Computes the intersection point of two 2D line segments `AB` and `CD` when they strictly cross,
 * overlap collinearly, or (when `arg8_include_touch` is true) touch at an endpoint/boundary.
 *
 * @param {number} arg0_ax
 * @param {number} arg1_ay
 * @param {number} arg2_bx
 * @param {number} arg3_by
 * @param {number} arg4_cx
 * @param {number} arg5_cy
 * @param {number} arg6_dx
 * @param {number} arg7_dy
 * @param {boolean} [arg8_include_touch=false]
 *
 * @returns {[number, number] | null}
 */
export function findSegmentIntersection (
  arg0_ax: number,
  arg1_ay: number,
  arg2_bx: number,
  arg3_by: number,
  arg4_cx: number,
  arg5_cy: number,
  arg6_dx: number,
  arg7_dy: number,
  arg8_include_touch: boolean = false
): [number, number] | null {
  //Convert from parameters
  let ax = arg0_ax
  let ay = arg1_ay
  let bx = arg2_bx
  let by = arg3_by
  let cx = arg4_cx
  let cy = arg5_cy
  let dx = arg6_dx
  let dy = arg7_dy
  let include_touch = arg8_include_touch

  //Declare local instance variables
  let den: number
  let eps = include_touch ? SEG_TOUCH_EPS : 0
  let o1: number
  let o2: number
  let o3: number
  let o4: number
  let t: number

  //Guard clauses
  if (
    Math.max(ax, bx) < Math.min(cx, dx) - eps ||
    Math.max(cx, dx) < Math.min(ax, bx) - eps ||
    Math.max(ay, by) < Math.min(cy, dy) - eps ||
    Math.max(cy, dy) < Math.min(ay, by) - eps
  ) {
    return null
  }

  //Function body
  o1 = (dx - cx)*(ay - cy) - (dy - cy)*(ax - cx)
  o2 = (dx - cx)*(by - cy) - (dy - cy)*(bx - cx)
  o3 = (bx - ax)*(cy - ay) - (by - ay)*(cx - ax)
  o4 = (bx - ax)*(dy - ay) - (by - ay)*(dx - ax)

  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    den = (ax - bx)*(cy - dy) - (ay - by)*(cx - dx)
    if (Math.abs(den) < 1e-20)
      return [(ax + bx + cx + dx)*0.25, (ay + by + cy + dy)*0.25]
    t = ((ax - cx)*(cy - dy) - (ay - cy)*(cx - dx))/den
    t = Math.max(0, Math.min(1, t))

    //Return statement
    return [ax + t*(bx - ax), ay + t*(by - ay)]
  }

  //Check collinear strict overlap
  let scale_cd = Math.max(1e-12, Math.abs(dx - cx) + Math.abs(dy - cy))
  let scale_ab = Math.max(1e-12, Math.abs(bx - ax) + Math.abs(by - ay))
  let col_eps_cd = 1e-11*scale_cd
  let col_eps_ab = 1e-11*scale_ab

  if (
    Math.abs(o1) <= col_eps_cd &&
    Math.abs(o2) <= col_eps_cd &&
    Math.abs(o3) <= col_eps_ab &&
    Math.abs(o4) <= col_eps_ab
  ) {
    let use_x = Math.abs(bx - ax) >= Math.abs(by - ay)
    let min1 = use_x ? Math.min(ax, bx) : Math.min(ay, by)
    let max1 = use_x ? Math.max(ax, bx) : Math.max(ay, by)
    let min2 = use_x ? Math.min(cx, dx) : Math.min(cy, dy)
    let max2 = use_x ? Math.max(cx, dx) : Math.max(cy, dy)
    let ov_lo = Math.max(min1, min2)
    let ov_hi = Math.min(max1, max2)
    let ov_thresh = include_touch ? -SEG_TOUCH_EPS : 1e-10
    if (ov_hi - ov_lo > ov_thresh) {
      let mid = (ov_lo + ov_hi)*0.5
      if (use_x) {
        let frac = Math.abs(bx - ax) > 1e-15 ? (mid - ax)/(bx - ax) : 0.5
        return [mid, ay + frac*(by - ay)]
      }
      let frac = Math.abs(by - ay) > 1e-15 ? (mid - ay)/(by - ay) : 0.5
      return [ax + frac*(bx - ax), mid]
    }
  }

  if (include_touch) {
    let touch_eps_cd = SEG_TOUCH_EPS*scale_cd
    let touch_eps_ab = SEG_TOUCH_EPS*scale_ab
    if (Math.abs(o1) <= touch_eps_cd && pointInSegmentBox(ax, ay, cx, cy, dx, dy, SEG_TOUCH_EPS))
      return [ax, ay]
    if (Math.abs(o2) <= touch_eps_cd && pointInSegmentBox(bx, by, cx, cy, dx, dy, SEG_TOUCH_EPS))
      return [bx, by]
    if (Math.abs(o3) <= touch_eps_ab && pointInSegmentBox(cx, cy, ax, ay, bx, by, SEG_TOUCH_EPS))
      return [cx, cy]
    if (Math.abs(o4) <= touch_eps_ab && pointInSegmentBox(dx, dy, ax, ay, bx, by, SEG_TOUCH_EPS))
      return [dx, dy]
  }

  //Return statement
  return null
}


/**
 * Computes the 2D centroid of a coordinate ring by averaging its distinct vertices.
 *
 * @param {number[][]} arg0_ring - Array of `[lng, lat]` coordinate pairs
 *
 * @returns {[number, number]}
 */
export function getRingCentroid (arg0_ring: number[][]): [number, number] {
  //Convert from parameters
  let ring = arg0_ring

  //Declare local instance variables
  let cx = 0
  let cy = 0
  let num_pts: number

  //Guard clauses
  if (!ring || ring.length === 0)
    return [0, 0]
  if (ring.length <= 2)
    return [ring[0][0], ring[0][1]]

  //Function body
  num_pts = ring.length - 1
  for (let i = 0; i < num_pts; i++) {
    cx += ring[i][0]
    cy += ring[i][1]
  }

  //Return statement
  return [cx/num_pts, cy/num_pts]
}


/**
 * Evaluates whether an interior ring (hole) is strictly contained within an exterior ring
 * without crossing, touching the boundary degenerately, or spilling outside.
 *
 * @param {number[][]} arg0_hole - Hole coordinate ring
 * @param {number[][]} arg1_exterior - Exterior boundary ring
 *
 * @returns {boolean}
 */
export function isHoleInsideExterior (arg0_hole: number[][], arg1_exterior: number[][]): boolean {
  //Convert from parameters
  let exterior = arg1_exterior
  let hole = arg0_hole

  //Declare local instance variables
  let ext_area: number
  let ext_bb: [number, number, number, number]
  let hole_area: number
  let hole_bb: [number, number, number, number]
  let mid_x: number
  let mid_y: number
  let num_edges: number
  let touch_hits: Array<{ i: number; j: number }>

  //Guard clauses
  if (!hole || !exterior || hole.length < 4 || exterior.length < 4)
    return false

  //Function body
  ext_bb = computeRingBBox(exterior)
  hole_bb = computeRingBBox(hole)
  if (
    hole_bb[0] < ext_bb[0] - SEG_TOUCH_EPS ||
    hole_bb[2] > ext_bb[2] + SEG_TOUCH_EPS ||
    hole_bb[1] < ext_bb[1] - SEG_TOUCH_EPS ||
    hole_bb[3] > ext_bb[3] + SEG_TOUCH_EPS
  ) {
    return false
  }

  ext_area = Math.abs(computeRingSignedArea(exterior))
  hole_area = Math.abs(computeRingSignedArea(hole))
  if (hole_area < AREA_EPS || hole_area >= ext_area)
    return false

  //Single-pass boundary-touch + crossing check via spatial grid
  touch_hits = findRingPairIntersections(hole, exterior, 16, true)
  num_edges = hole.length - 1

  if (touch_hits.length === 0) {
    //Jordan Curve Theorem: disjoint simple curves => testing one edge midpoint suffices
    mid_x = (hole[0][0] + hole[1][0])*0.5
    mid_y = (hole[0][1] + hole[1][1])*0.5

    //Return statement
    return isPointInPolygonRing([mid_x, mid_y], exterior)
  }

  if (findRingPairIntersections(hole, exterior, 1, false).length > 0)
    return false

  //If hole touches exterior at shared vertices without crossing, verify incident and sampled midpoints lie strictly inside
  let edges_to_check = new Set<number>()
  for (let i = 0; i < touch_hits.length; i++) {
    let hi = touch_hits[i].i
    edges_to_check.add(hi)
    edges_to_check.add((hi - 1 + num_edges)%num_edges)
    edges_to_check.add((hi + 1)%num_edges)
  }
  let sample_step = Math.max(1, Math.floor(num_edges/16))
  for (let i = 0; i < num_edges; i += sample_step)
    edges_to_check.add(i)

  for (let edge_idx of edges_to_check) {
    mid_x = (hole[edge_idx][0] + hole[edge_idx + 1][0])*0.5
    mid_y = (hole[edge_idx][1] + hole[edge_idx + 1][1])*0.5
    if (isPointOnRingBoundary([mid_x, mid_y], exterior, 1e-8))
      return false
    if (!isPointInPolygonRing([mid_x, mid_y], exterior))
      return false
  }

  //Return statement
  return true
}


/**
 * Tests whether a point lies within a 2D planar polygon ring using ray casting.
 *
 * @param {number[]} arg0_point - `[x, y]` coordinates of query point
 * @param {number[][]} arg1_ring - Closed array of `[x, y]` ring vertices
 *
 * @returns {boolean}
 */
export function isPointInPolygonRing (arg0_point: number[], arg1_ring: number[][]): boolean {
  //Convert from parameters
  let pt = arg0_point
  let ring = arg1_ring

  //Declare local instance variables
  let inside = false
  let intersect: boolean
  let x = pt[0]
  let xi: number
  let xj: number
  let y = pt[1]
  let yi: number
  let yj: number

  //Guard clauses
  if (!ring || ring.length < 3)
    return false

  //Function body
  for (let i = 0, x_prev = ring.length - 1; i < ring.length; x_prev = i++) {
    xi = ring[i][0]
    yi = ring[i][1]
    xj = ring[x_prev][0]
    yj = ring[x_prev][1]

    intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi)*(y - yi)/(yj - yi) + xi)
    if (intersect)
      inside = !inside
  }

  //Return statement
  return inside
}


/**
 * Tests whether a 2D point lies within `arg2_eps` distance of any edge of a closed ring.
 *
 * @param {number[]} arg0_point
 * @param {number[][]} arg1_ring
 * @param {number} [arg2_eps=1e-9]
 *
 * @returns {boolean}
 */
export function isPointOnRingBoundary (
  arg0_point: number[],
  arg1_ring: number[][],
  arg2_eps: number = 1e-9
): boolean {
  //Convert from parameters
  let eps = arg2_eps
  let pt = arg0_point
  let ring = arg1_ring

  //Declare local instance variables
  let eps_sq = eps*eps
  let px = pt[0]
  let py = pt[1]

  //Guard clauses
  if (!ring || ring.length < 2)
    return false

  //Function body
  for (let i = 0; i < ring.length - 1; i++) {
    let ax = ring[i][0]
    let ay = ring[i][1]
    let bx = ring[i + 1][0]
    let by = ring[i + 1][1]
    if (
      px < Math.min(ax, bx) - eps ||
      px > Math.max(ax, bx) + eps ||
      py < Math.min(ay, by) - eps ||
      py > Math.max(ay, by) + eps
    ) {
      continue
    }
    let dx = bx - ax
    let dy = by - ay
    let len_sq = dx*dx + dy*dy
    let proj_x: number
    let proj_y: number
    if (len_sq > 1e-24) {
      let t = Math.max(0, Math.min(1, ((px - ax)*dx + (py - ay)*dy)/len_sq))
      proj_x = ax + t*dx
      proj_y = ay + t*dy
    } else {
      proj_x = ax
      proj_y = ay
    }
    let d_sq = (px - proj_x)*(px - proj_x) + (py - proj_y)*(py - proj_y)
    if (d_sq <= eps_sq)
      return true
  }

  //Return statement
  return false
}


/**
 * Tests whether a point lies inside the padded bounding box of segment `AB`.
 *
 * @param {number} arg0_px
 * @param {number} arg1_py
 * @param {number} arg2_ax
 * @param {number} arg3_ay
 * @param {number} arg4_bx
 * @param {number} arg5_by
 * @param {number} arg6_eps
 *
 * @returns {boolean}
 */
function pointInSegmentBox (
  arg0_px: number,
  arg1_py: number,
  arg2_ax: number,
  arg3_ay: number,
  arg4_bx: number,
  arg5_by: number,
  arg6_eps: number
): boolean {
  //Convert from parameters
  let ax = arg2_ax
  let ay = arg3_ay
  let bx = arg4_bx
  let by = arg5_by
  let eps = arg6_eps
  let px = arg0_px
  let py = arg1_py

  //Return statement
  return (
    px >= Math.min(ax, bx) - eps &&
    px <= Math.max(ax, bx) + eps &&
    py >= Math.min(ay, by) - eps &&
    py <= Math.max(ay, by) + eps
  )
}


/**
 * Removes consecutive duplicate points and immediate backtrack spikes (`A -> B -> A`) from a closed ring.
 *
 * @param {number[][]} arg0_ring
 *
 * @returns {number[][] | null}
 */
function cleanRingSpikesAndDuplicates (arg0_ring: number[][]): number[][] | null {
  //Convert from parameters
  let ring = arg0_ring

  //Declare local instance variables
  let open_pts: number[][] = []
  let p_first: number[]
  let p_last: number[]

  //Guard clauses
  if (!ring || ring.length < 3)
    return null

  //Function body
  for (let i = 0; i < ring.length; i++) {
    let pt = ring[i]
    if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1]))
      continue
    if (open_pts.length > 0) {
      let prev = open_pts[open_pts.length - 1]
      let dx = pt[0] - prev[0]
      let dy = pt[1] - prev[1]
      if (dx*dx + dy*dy <= COORD_EQ_SQ_EPS)
        continue
    }
    open_pts.push([pt[0], pt[1]])
  }

  if (open_pts.length >= 2) {
    p_first = open_pts[0]
    p_last = open_pts[open_pts.length - 1]
    let dx = p_first[0] - p_last[0]
    let dy = p_first[1] - p_last[1]
    if (dx*dx + dy*dy <= COORD_EQ_SQ_EPS)
      open_pts.pop()
  }

  if (open_pts.length < 3)
    return null

  //Collapse immediate backtrack spikes A -> B -> A cyclically
  for (let pass = 0; pass < 8; pass++) {
    let changed = false
    let next_pts: number[][] = []
    let n = open_pts.length
    if (n < 3)
      return null

    for (let i = 0; i < n; i++) {
      let cur = open_pts[i]
      if (next_pts.length > 0) {
        let prev = next_pts[next_pts.length - 1]
        let dx0 = cur[0] - prev[0]
        let dy0 = cur[1] - prev[1]
        if (dx0*dx0 + dy0*dy0 <= COORD_EQ_SQ_EPS) {
          changed = true
          continue
        }
      }
      if (next_pts.length >= 2) {
        let prev2 = next_pts[next_pts.length - 2]
        let dx1 = cur[0] - prev2[0]
        let dy1 = cur[1] - prev2[1]
        if (dx1*dx1 + dy1*dy1 <= COORD_EQ_SQ_EPS) {
          next_pts.pop()
          changed = true
          continue
        }
      }
      next_pts.push(cur)
    }

    //Check wrap-around duplicate or backtrack at seam
    for (let seam = 0; seam < 4 && next_pts.length >= 3; seam++) {
      let len = next_pts.length
      let dx_close = next_pts[0][0] - next_pts[len - 1][0]
      let dy_close = next_pts[0][1] - next_pts[len - 1][1]
      if (dx_close*dx_close + dy_close*dy_close <= COORD_EQ_SQ_EPS) {
        next_pts.pop()
        changed = true
        continue
      }
      let dx_back = next_pts[1][0] - next_pts[len - 1][0]
      let dy_back = next_pts[1][1] - next_pts[len - 1][1]
      if (dx_back*dx_back + dy_back*dy_back <= COORD_EQ_SQ_EPS) {
        next_pts.shift()
        changed = true
        continue
      }
      let dx_back2 = next_pts[0][0] - next_pts[len - 2][0]
      let dy_back2 = next_pts[0][1] - next_pts[len - 2][1]
      if (dx_back2*dx_back2 + dy_back2*dy_back2 <= COORD_EQ_SQ_EPS) {
        next_pts.pop()
        changed = true
        continue
      }
      break
    }

    open_pts = next_pts
    if (!changed)
      break
  }

  if (open_pts.length < 3)
    return null

  open_pts.push([open_pts[0][0], open_pts[0][1]])

  //Return statement
  return open_pts
}


/**
 * Sanitises an individual polygon coordinate structure `[exterior_ring, ...holes]`,
 * returning a single primary simple polygon (or `null` if degenerate).
 *
 * @param {number[][][]} arg0_polygon - Array of coordinate rings
 *
 * @returns {number[][][] | null} Sanitised polygon coordinates or `null` if invalid
 */
export function sanitizePolygonCoordinates (arg0_polygon: number[][][]): number[][][] | null {
  //Convert from parameters
  let polygon = arg0_polygon

  //Declare local instance variables
  let clean_list = sanitizePolygonCoordinatesMulti(polygon)

  //Guard clauses
  if (clean_list.length === 0)
    return null

  //Return statement
  return clean_list[0]
}


/**
 * Sanitises an individual polygon `[exterior_ring, ...holes]` into one or more strictly simple,
 * properly wound polygons with validated, pairwise-disjoint interior holes.
 *
 * @param {number[][][]} arg0_polygon
 *
 * @returns {number[][][][]}
 */
export function sanitizePolygonCoordinatesMulti (arg0_polygon: number[][][]): number[][][][] {
  //Convert from parameters
  let polygon = arg0_polygon

  //Declare local instance variables
  let clean_exteriors: number[][][]
  let raw_holes: Array<{ area: number; bbox: [number, number, number, number]; mid: [number, number]; ring: number[][] }> = []
  let result_polys: number[][][][] = []

  //Guard clauses
  if (!polygon || !Array.isArray(polygon) || polygon.length === 0)
    return result_polys

  //Function body
  clean_exteriors = untangleRingIntoSimpleLoops(polygon[0], false)
  if (clean_exteriors.length === 0)
    return result_polys

  //Sort exterior lobes largest-area first so sanitizePolygonCoordinates keeps the dominant polygon
  clean_exteriors.sort((arg0_a, arg1_b) => Math.abs(computeRingSignedArea(arg1_b)) - Math.abs(computeRingSignedArea(arg0_a)))

  for (let i = 1; i < polygon.length; i++) {
    let hole_loops = untangleRingIntoSimpleLoops(polygon[i], true)
    for (let x = 0; x < hole_loops.length; x++) {
      let h_ring = hole_loops[x]
      let h_area = Math.abs(computeRingSignedArea(h_ring))
      if (h_area < AREA_EPS)
        continue
      raw_holes.push({
        area: h_area,
        bbox: computeRingBBox(h_ring),
        mid: [(h_ring[0][0] + h_ring[1][0])*0.5, (h_ring[0][1] + h_ring[1][1])*0.5],
        ring: h_ring,
      })
    }
  }

  //Sort candidate holes largest-area first so genuine enclaves/lakes beat tiny overlapping slivers
  raw_holes.sort((arg0_a, arg1_b) => arg1_b.area - arg0_a.area)

  for (let i = 0; i < clean_exteriors.length; i++) {
    let ext = clean_exteriors[i]
    let accepted_holes: Array<{ bbox: [number, number, number, number]; ring: number[][] }> = []
    let out_poly: number[][][] = [ext]

    for (let x = 0; x < raw_holes.length; x++) {
      let cand = raw_holes[x]
      if (!isHoleInsideExterior(cand.ring, ext))
        continue

      let overlaps_accepted = false
      for (let y = 0; y < accepted_holes.length; y++) {
        let prev_h = accepted_holes[y]
        if (!doBBoxesOverlap(cand.bbox, prev_h.bbox, SEG_TOUCH_EPS))
          continue
        if (findRingPairIntersections(cand.ring, prev_h.ring, 1, true).length > 0) {
          overlaps_accepted = true
          break
        }
        if (isPointInPolygonRing(cand.mid, prev_h.ring)) {
          overlaps_accepted = true
          break
        }
      }

      if (overlaps_accepted)
        continue

      accepted_holes.push({ bbox: cand.bbox, ring: cand.ring })
      out_poly.push(cand.ring)
    }

    result_polys.push(out_poly)
  }

  //Return statement
  return result_polys
}


/**
 * Sanitises any GeoJSON Polygon or MultiPolygon geometry, untangling self-intersecting rings,
 * removing defective or overlapping interior holes, and normalising winding order.
 *
 * @param {any} arg0_geometry - GeoJSON geometry object
 *
 * @returns {any} Sanitised geometry or original if non-polygon
 */
export function sanitizePolygonGeometry (arg0_geometry: any): any {
  //Convert from parameters
  let geom = arg0_geometry

  //Declare local instance variables
  let clean_polys: number[][][][] = []
  let multi: number[][][][]
  let poly: number[][][]

  //Guard clauses
  if (!geom || !geom.coordinates || !geom.type)
    return geom

  //Function body
  if (geom.type === 'Polygon') {
    multi = sanitizePolygonCoordinatesMulti(geom.coordinates)
    if (multi.length === 0)
      return geom
    if (multi.length === 1) {
      //Return statement
      return {
        ...geom,
        coordinates: multi[0],
      }
    }

    //Return statement
    return {
      ...geom,
      coordinates: multi,
      type: 'MultiPolygon',
    }
  }

  if (geom.type === 'MultiPolygon') {
    for (let i = 0; i < geom.coordinates.length; i++) {
      poly = geom.coordinates[i]
      multi = sanitizePolygonCoordinatesMulti(poly)
      for (let x = 0; x < multi.length; x++)
        clean_polys.push(multi[x])
    }

    if (clean_polys.length === 0)
      return geom

    //Return statement
    return {
      ...geom,
      coordinates: clean_polys,
    }
  }

  //Return statement
  return geom
}


/**
 * Cleans, closes, deduplicates, strips backtrack spikes, and normalises winding order for a single ring.
 * Exterior rings are normalised to Counter-Clockwise (CCW); interior holes to Clockwise (CW).
 *
 * @param {number[][]} arg0_ring - Coordinate ring to sanitise
 * @param {boolean} [arg1_is_hole=false] - Whether the ring is an interior hole
 *
 * @returns {number[][] | null} Sanitised ring or `null` if degenerate
 */
export function sanitizeRing (arg0_ring: number[][], arg1_is_hole: boolean = false): number[][] | null {
  //Convert from parameters
  let is_hole = arg1_is_hole
  let ring = arg0_ring

  //Declare local instance variables
  let clean_ring: number[][] | null
  let signed_area: number

  //Guard clauses
  if (!ring || ring.length < 3)
    return null

  //Function body
  clean_ring = cleanRingSpikesAndDuplicates(ring)
  if (!clean_ring || clean_ring.length < 4)
    return null

  signed_area = computeRingSignedArea(clean_ring)
  if (Math.abs(signed_area) < AREA_EPS)
    return null

  if (!is_hole && signed_area < 0) {
    clean_ring.reverse()
  } else if (is_hole && signed_area > 0) {
    clean_ring.reverse()
  }

  //Return statement
  return clean_ring
}


/**
 * Returns whether two 2D line segments `AB` and `CD` strictly cross or overlap collinearly.
 *
 * @param {number} arg0_ax
 * @param {number} arg1_ay
 * @param {number} arg2_bx
 * @param {number} arg3_by
 * @param {number} arg4_cx
 * @param {number} arg5_cy
 * @param {number} arg6_dx
 * @param {number} arg7_dy
 *
 * @returns {boolean}
 */
export function segmentsStrictlyIntersect (
  arg0_ax: number,
  arg1_ay: number,
  arg2_bx: number,
  arg3_by: number,
  arg4_cx: number,
  arg5_cy: number,
  arg6_dx: number,
  arg7_dy: number
): boolean {
  //Return statement
  return findSegmentIntersection(arg0_ax, arg1_ay, arg2_bx, arg3_by, arg4_cx, arg5_cy, arg6_dx, arg7_dy, false) !== null
}


/**
 * Cleans a coordinate ring and untangles any self-intersecting bowtie crossings into one or more
 * simple, properly wound closed loops matching the requested exterior/hole orientation.
 *
 * @param {number[][]} arg0_ring
 * @param {boolean} [arg1_is_hole=false]
 *
 * @returns {number[][][]}
 */
export function untangleRingIntoSimpleLoops (arg0_ring: number[][], arg1_is_hole: boolean = false): number[][][] {
  //Convert from parameters
  let is_hole = arg1_is_hole
  let ring = arg0_ring

  //Declare local instance variables
  let base_clean = sanitizeRing(ring, is_hole)
  let out_loops: number[][][] = []
  let queue: number[][][] = []
  let target_sign = is_hole ? -1 : 1

  //Guard clauses
  if (!base_clean)
    return out_loops

  //Function body
  queue.push(base_clean)

  for (let iter = 0; iter < MAX_UNTANGLE_PASSES && queue.length > 0; iter++) {
    let cur = queue.pop()!
    let hits = findRingSelfIntersections(cur, 1)
    if (hits.length === 0) {
      let sa = computeRingSignedArea(cur)
      if (sa*target_sign > AREA_EPS)
        out_loops.push(cur)
      continue
    }

    let hit = hits[0]
    let idx_i = hit.i
    let idx_j = hit.j
    let cross_pt = hit.point
    let n = cur.length - 1

    let raw_loop1: number[][] = [cross_pt]
    for (let i = idx_i + 1; i <= idx_j; i++)
      raw_loop1.push(cur[i])
    raw_loop1.push(cross_pt)

    let raw_loop2: number[][] = [cross_pt]
    for (let i = idx_j + 1; i < n; i++)
      raw_loop2.push(cur[i])
    for (let i = 0; i <= idx_i; i++)
      raw_loop2.push(cur[i])
    raw_loop2.push(cross_pt)

    let c1 = cleanRingSpikesAndDuplicates(raw_loop1)
    let c2 = cleanRingSpikesAndDuplicates(raw_loop2)
    let a1 = c1 ? computeRingSignedArea(c1) : 0
    let a2 = c2 ? computeRingSignedArea(c2) : 0
    let keep1 = Boolean(c1 && a1*target_sign > AREA_EPS)
    let keep2 = Boolean(c2 && a2*target_sign > AREA_EPS)

    if (keep1 && keep2) {
      let max_a = Math.max(Math.abs(a1), Math.abs(a2))
      let min_a = Math.min(Math.abs(a1), Math.abs(a2))
      if (min_a >= 1e-6 && min_a >= max_a*1e-4) {
        queue.push(c1!, c2!)
      } else if (Math.abs(a1) >= Math.abs(a2)) {
        queue.push(c1!)
      } else {
        queue.push(c2!)
      }
    } else if (keep1) {
      queue.push(c1!)
    } else if (keep2) {
      queue.push(c2!)
    } else if (c1 && Math.abs(a1) >= Math.abs(a2) && Math.abs(a1) > AREA_EPS) {
      c1.reverse()
      queue.push(c1)
    } else if (c2 && Math.abs(a2) > AREA_EPS) {
      c2.reverse()
      queue.push(c2)
    }
  }

  //Flush any remaining loops if pass cap was reached on pathological geometry
  for (let i = 0; i < queue.length; i++) {
    let rem = sanitizeRing(queue[i], is_hole)
    if (rem)
      out_loops.push(rem)
  }

  if (out_loops.length === 0)
    out_loops.push(base_clean)

  //Return statement
  return out_loops
}
