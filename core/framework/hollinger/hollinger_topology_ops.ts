import { earcut as mathglEarcut } from '@math.gl/polygon'
import { DVSB_DELTA_SCALE } from '../atlas/dvsb_format.ts'
import {
  computeRingBBox,
  computeRingSignedArea,
  doBBoxesOverlap,
  findRingPairIntersections,
  findRingSelfIntersections,
  findSegmentIntersection,
  isPointInPolygonRing,
  sanitizePolygonCoordinatesMulti,
} from '../geopng/polygon_sanitizer.ts'
import { DVHV_PHASE_GLACIER, DVHV_PHASE_LAND } from './dvhv_format.ts'

let AREA_EPS = 1e-12
let INV_DELTA_SCALE = 1/DVSB_DELTA_SCALE

export interface CleanFeatureGroup {
  phase: number
  polys: number[][][][]
}

export interface TriangulatedPieceResult {
  area_err: number
  chunks: Array<{ pos: number[]; tris: number[] }>
  used_fallback: boolean
}


/**
 * Recursively partitions a strictly simple polygon `[exterior, ...holes]` into exact
 * `arg1_tile_deg × arg1_tile_deg` spatial grid cells with zero collinear seams and zero touching holes.
 *
 * @param {number[][][]} arg0_poly
 * @param {number} arg1_tile_deg
 *
 * @returns {number[][][][]}
 */
export function clipSimplePolygonToGrid (arg0_poly: number[][][], arg1_tile_deg: number): number[][][][] {
  //Convert from parameters
  let poly = arg0_poly
  let tile_deg = arg1_tile_deg

  //Declare local instance variables
  let out: number[][][][] = []
  let stack: number[][][][] = [poly]

  //Function body
  for (; stack.length > 0;) {
    let cur = stack.pop()!
    let ext = cur[0]
    let bb = computeRingBBox(ext)
    let gx0 = Math.floor((bb[0] + 1e-9)/tile_deg)
    let gx1 = Math.floor((bb[2] - 1e-9)/tile_deg)
    if (gx1 > gx0) {
      let mid_gx = gx0 + ((gx1 - gx0 + 1) >>> 1)
      let [lo, hi] = splitSimplePolygonByAxis(cur, 0, mid_gx*tile_deg)
      for (let i = 0; i < lo.length; i++)
        stack.push(lo[i])
      for (let i = 0; i < hi.length; i++)
        stack.push(hi[i])
      continue
    }

    let gy0 = Math.floor((bb[1] + 1e-9)/tile_deg)
    let gy1 = Math.floor((bb[3] - 1e-9)/tile_deg)
    if (gy1 > gy0) {
      let mid_gy = gy0 + ((gy1 - gy0 + 1) >>> 1)
      let [lo, hi] = splitSimplePolygonByAxis(cur, 1, mid_gy*tile_deg)
      for (let i = 0; i < lo.length; i++)
        stack.push(lo[i])
      for (let i = 0; i < hi.length; i++)
        stack.push(hi[i])
      continue
    }

    out.push(cur)
  }

  //Return statement
  return out
}


/**
 * Tests whether any interior hole crosses or leaves the exterior ring or intersects another hole,
 * building a single O(V) spatial grid over the exterior ring for fast verification of massive continents.
 *
 * @param {number[][]} arg0_ext
 * @param {number[][][]} arg1_holes
 *
 * @returns {boolean}
 */
export function hasInvalidHoleTopologyFast (arg0_ext: number[][], arg1_holes: number[][][]): boolean {
  //Convert from parameters
  let ext = arg0_ext
  let holes = arg1_holes

  //Guard clauses
  if (holes.length === 0)
    return false

  //Declare local instance variables
  let ext_bb = computeRingBBox(ext)
  let h = Math.max(1e-9, ext_bb[3] - ext_bb[1])
  let hole_bbs: Array<[number, number, number, number]> = new Array(holes.length)
  let n = ext.length - 1
  let w = Math.max(1e-9, ext_bb[2] - ext_bb[0])

  //Function body
  let grid_n = Math.min(256, Math.max(8, Math.ceil(Math.sqrt(n))))
  let inv_w = grid_n/w
  let inv_h = grid_n/h
  let cells: Array<number[] | undefined> = new Array(grid_n*grid_n)

  for (let i = 0; i < n; i++) {
    let ax = ext[i][0]
    let ay = ext[i][1]
    let bx = ext[i + 1][0]
    let by = ext[i + 1][1]
    let cx0 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.min(ax, bx) - ext_bb[0])*inv_w)))
    let cx1 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.max(ax, bx) - ext_bb[0])*inv_w)))
    let cy0 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.min(ay, by) - ext_bb[1])*inv_h)))
    let cy1 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.max(ay, by) - ext_bb[1])*inv_h)))
    for (let y = cy0; y <= cy1; y++) {
      let row = y*grid_n
      for (let x = cx0; x <= cx1; x++) {
        let cid = row + x
        let bucket = cells[cid]
        if (!bucket) {
          bucket = []
          cells[cid] = bucket
        }
        bucket.push(i)
      }
    }
  }

  for (let hi = 0; hi < holes.length; hi++) {
    let hole = holes[hi]
    let hbb = computeRingBBox(hole)
    hole_bbs[hi] = hbb
    if (
      hbb[0] < ext_bb[0] - 1e-9 ||
      hbb[2] > ext_bb[2] + 1e-9 ||
      hbb[1] < ext_bb[1] - 1e-9 ||
      hbb[3] > ext_bb[3] + 1e-9
    )
      return true

    let hn = hole.length - 1
    for (let i = 0; i < hn; i++) {
      let cx = hole[i][0]
      let cy = hole[i][1]
      let dx = hole[i + 1][0]
      let dy = hole[i + 1][1]
      let x0 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.min(cx, dx) - ext_bb[0])*inv_w)))
      let x1 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.max(cx, dx) - ext_bb[0])*inv_w)))
      let y0 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.min(cy, dy) - ext_bb[1])*inv_h)))
      let y1 = Math.max(0, Math.min(grid_n - 1, Math.floor((Math.max(cy, dy) - ext_bb[1])*inv_h)))
      for (let y = y0; y <= y1; y++) {
        let row = y*grid_n
        for (let x = x0; x <= x1; x++) {
          let bucket = cells[row + x]
          if (!bucket)
            continue
          for (let k = 0; k < bucket.length; k++) {
            let ei = bucket[k]
            if (findSegmentIntersection(ext[ei][0], ext[ei][1], ext[ei + 1][0], ext[ei + 1][1], cx, cy, dx, dy, false))
              return true
          }
        }
      }
    }
  }

  //Check pairwise hole-to-hole bbox overlaps and crossings via sweep-line sorted by min_x
  if (holes.length > 1) {
    let order = holes.map((_, arg0_idx) => arg0_idx)
    order.sort((arg0_a, arg1_b) => hole_bbs[arg0_a][0] - hole_bbs[arg1_b][0])
    for (let i = 0; i < order.length; i++) {
      let a = order[i]
      let bb_a = hole_bbs[a]
      for (let x = i + 1; x < order.length; x++) {
        let b = order[x]
        let bb_b = hole_bbs[b]
        if (bb_b[0] > bb_a[2] + 1e-9)
          break
        if (!doBBoxesOverlap(bb_a, bb_b, 1e-9))
          continue
        if (findRingPairIntersections(holes[a], holes[b], 1, false).length > 0)
          return true
      }
    }
  }

  //Return statement
  return false
}


/**
 * Quantises, deduplicates, cleans spikes, enforces RFC 7946 winding, and sanitises all raw GeoJSON polygons
 * ONCE per year so every downstream LOD receives strictly simple, quantised-grid planar inputs.
 *
 * @param {any[]} arg0_features
 *
 * @returns {CleanFeatureGroup[]}
 */
export function prepareCleanFeatureGroups (arg0_features: any[]): CleanFeatureGroup[] {
  //Convert from parameters
  let features = arg0_features

  //Declare local instance variables
  let out: CleanFeatureGroup[] = []

  //Function body
  for (let fi = 0; fi < features.length; fi++) {
    let feat = features[fi]
    let geom = feat?.geometry
    if (!geom || !geom.coordinates)
      continue
    let phase = feat.properties?.phase === 'glacier' ? DVHV_PHASE_GLACIER : DVHV_PHASE_LAND
    let raw_polys: any[] = geom.type === 'Polygon'
      ? [geom.coordinates]
      : (geom.type === 'MultiPolygon' ? geom.coordinates : [])
    let clean_polys: number[][][][] = []

    for (let p = 0; p < raw_polys.length; p++) {
      let rp = raw_polys[p]
      if (!Array.isArray(rp) || rp.length === 0)
        continue
      let q_ext = quantizeAndCleanRing(rp[0])
      if (!q_ext)
        continue
      let ext_sa = computeRingSignedArea(q_ext)
      if (Math.abs(ext_sa) < AREA_EPS)
        continue
      if (ext_sa < 0)
        q_ext.reverse()

      let needs_sanitise = findRingSelfIntersections(q_ext, 1).length > 0
      let q_holes: number[][][] = []
      for (let r = 1; r < rp.length; r++) {
        let qh = quantizeAndCleanRing(rp[r])
        if (!qh)
          continue
        let hsa = computeRingSignedArea(qh)
        if (Math.abs(hsa) < AREA_EPS)
          continue
        if (hsa > 0)
          qh.reverse()
        if (!needs_sanitise && findRingSelfIntersections(qh, 1).length > 0)
          needs_sanitise = true
        q_holes.push(qh)
      }

      if (!needs_sanitise && q_holes.length > 0 && hasInvalidHoleTopologyFast(q_ext, q_holes))
        needs_sanitise = true

      if (!needs_sanitise) {
        clean_polys.push([q_ext, ...q_holes])
        continue
      }

      //Rare raw self-intersection or crossing hole (~0.3% of polygons): untangle cleanly
      let fixed_list = sanitizePolygonCoordinatesMulti([q_ext, ...q_holes])
      for (let i = 0; i < fixed_list.length; i++) {
        let fp = fixed_list[i]
        let re_q: number[][][] = []
        for (let r = 0; r < fp.length; r++) {
          let qr = quantizeAndCleanRing(fp[r])
          if (!qr)
            continue
          let sa = computeRingSignedArea(qr)
          if (Math.abs(sa) < AREA_EPS)
            continue
          if (r === 0 && sa < 0)
            qr.reverse()
          else if (r > 0 && sa > 0)
            qr.reverse()
          re_q.push(qr)
        }
        if (re_q.length === 0)
          continue
        if (findRingSelfIntersections(re_q[0], 1).length > 0) {
          let sub_fixed = sanitizePolygonCoordinatesMulti(re_q)
          for (let x = 0; x < sub_fixed.length; x++)
            clean_polys.push(sub_fixed[x])
        } else {
          clean_polys.push(re_q)
        }
      }
    }

    if (clean_polys.length > 0)
      out.push({ phase, polys: clean_polys })
  }

  //Return statement
  return out
}


/**
 * Quantises a closed ring onto the exact Int16 delta grid, strips consecutive duplicates and immediate
 * backtrack spikes (`A -> B -> A`), and ensures closed `[p0, ..., p0]` form.
 *
 * @param {number[][]} arg0_ring
 *
 * @returns {number[][] | null}
 */
export function quantizeAndCleanRing (arg0_ring: number[][]): number[][] | null {
  //Convert from parameters
  let ring = arg0_ring

  //Guard clauses
  if (!Array.isArray(ring) || ring.length < 4)
    return null

  //Declare local instance variables
  let n = ring.length
  let is_closed = ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1]
  let end = is_closed ? n - 1 : n
  let open_pts: number[][] = []

  //Function body
  for (let i = 0; i < end; i++) {
    let pt = ring[i]
    if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1]))
      continue
    let x = quantizeCoord(pt[0])
    let y = quantizeCoord(pt[1])
    if (open_pts.length > 0 && open_pts[open_pts.length - 1][0] === x && open_pts[open_pts.length - 1][1] === y)
      continue
    open_pts.push([x, y])
  }

  for (; open_pts.length >= 2 && open_pts[0][0] === open_pts[open_pts.length - 1][0] && open_pts[0][1] === open_pts[open_pts.length - 1][1];)
    open_pts.pop()

  if (open_pts.length < 3)
    return null

  for (let pass = 0; pass < 6; pass++) {
    let changed = false
    let next_pts: number[][] = []
    for (let i = 0; i < open_pts.length; i++) {
      let cur = open_pts[i]
      if (next_pts.length > 0 && next_pts[next_pts.length - 1][0] === cur[0] && next_pts[next_pts.length - 1][1] === cur[1]) {
        changed = true
        continue
      }
      if (next_pts.length >= 2 && next_pts[next_pts.length - 2][0] === cur[0] && next_pts[next_pts.length - 2][1] === cur[1]) {
        next_pts.pop()
        changed = true
        continue
      }
      next_pts.push(cur)
    }

    for (let seam = 0; seam < 4 && next_pts.length >= 3; seam++) {
      let l = next_pts.length
      if (next_pts[0][0] === next_pts[l - 1][0] && next_pts[0][1] === next_pts[l - 1][1]) {
        next_pts.pop()
        changed = true
        continue
      }
      if (next_pts[1][0] === next_pts[l - 1][0] && next_pts[1][1] === next_pts[l - 1][1]) {
        next_pts.shift()
        changed = true
        continue
      }
      if (next_pts[0][0] === next_pts[l - 2][0] && next_pts[0][1] === next_pts[l - 2][1]) {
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
 * Quantises a coordinate onto the exact Float32 grid decoded from Int16 delta encoding.
 *
 * @param {number} arg0_val
 *
 * @returns {number}
 */
export function quantizeCoord (arg0_val: number): number {
  //Return statement
  return Math.fround(Math.round(Math.fround(arg0_val)*DVSB_DELTA_SCALE)*INV_DELTA_SCALE)
}


/**
 * Simplifies a strictly simple polygon `[exterior, ...holes]` using deterministic Topology-Preserving
 * Visvalingam-Whyatt (effective-area min-heap with `(area, x, y)` tie-breaking).
 * Every candidate collapse `(A -> B -> C) => (A -> C)` checks via an intrusive spatial vertex grid that
 * NO other active vertex from ANY ring lies inside or on triangle `△(A, B, C)`, guaranteeing zero
 * self-intersections, zero hole-exterior/hole-hole crossings, and zero winding inversions.
 *
 * @param {number[][][]} arg0_rings
 * @param {number} arg1_area_tol
 *
 * @returns {number[][][]}
 */
export function simplifyPolygonTopologyPreserving (
  arg0_rings: number[][][],
  arg1_area_tol: number
): number[][][] {
  //Convert from parameters
  let area_tol = arg1_area_tol
  let rings = arg0_rings

  //Guard clauses
  if (area_tol <= 0 || rings.length === 0)
    return rings

  //Declare local instance variables
  let num_rings = rings.length
  let ring_counts = new Int32Array(num_rings)
  let total_v = 0

  //Function body
  for (let r = 0; r < num_rings; r++) {
    let m = rings[r].length - 1
    if (m < 3)
      return rings
    ring_counts[r] = m
    total_v += m
  }

  let alive = new Uint8Array(total_v)
  let locked = new Uint8Array(total_v)
  let next = new Int32Array(total_v)
  let prev = new Int32Array(total_v)
  let ring_head = new Int32Array(num_rings)
  let v_ring = new Int32Array(total_v)
  let vx = new Float64Array(total_v)
  let vy = new Float64Array(total_v)

  let max_x = -Infinity
  let max_y = -Infinity
  let min_x = Infinity
  let min_y = Infinity
  let idx = 0

  for (let r = 0; r < num_rings; r++) {
    let ring = rings[r]
    let m = ring_counts[r]
    ring_head[r] = idx
    for (let i = 0; i < m; i++) {
      let id = idx + i
      let x = ring[i][0]
      let y = ring[i][1]
      vx[id] = x
      vy[id] = y
      if (x < min_x) min_x = x
      if (x > max_x) max_x = x
      if (y < min_y) min_y = y
      if (y > max_y) max_y = y
      prev[id] = idx + ((i - 1 + m) % m)
      next[id] = idx + ((i + 1) % m)
      v_ring[id] = r
      alive[id] = 1
    }
    idx += m
  }

  let span_x = Math.max(1e-6, max_x - min_x)
  let span_y = Math.max(1e-6, max_y - min_y)
  let target_cells = Math.max(4, Math.min(256, Math.ceil(Math.sqrt(total_v*0.5))))
  let cell_sz = Math.max(span_x/target_cells, span_y/target_cells, 1e-4)
  let gx_n = Math.max(1, Math.min(512, Math.ceil(span_x/cell_sz) + 1))
  let gy_n = Math.max(1, Math.min(512, Math.ceil(span_y/cell_sz) + 1))
  let inv_cell_x = gx_n/(span_x + 1e-9)
  let inv_cell_y = gy_n/(span_y + 1e-9)

  let grid_head = new Int32Array(gx_n*gy_n).fill(-1)
  let grid_next = new Int32Array(total_v).fill(-1)
  let grid_prev = new Int32Array(total_v).fill(-1)
  let v_cell = new Int32Array(total_v)

  for (let id = 0; id < total_v; id++) {
    let cx = Math.max(0, Math.min(gx_n - 1, Math.floor((vx[id] - min_x)*inv_cell_x)))
    let cy = Math.max(0, Math.min(gy_n - 1, Math.floor((vy[id] - min_y)*inv_cell_y)))
    let cid = cy*gx_n + cx
    v_cell[id] = cid
    let h = grid_head[cid]
    grid_next[id] = h
    if (h !== -1)
      grid_prev[h] = id
    grid_head[cid] = id
  }

  let heap_id = new Int32Array(total_v)
  let heap_len = 0
  let heap_pos = new Int32Array(total_v).fill(-1)
  let v_area = new Float64Array(total_v)

  let calcArea = (arg0_id: number): number => {
    let a = prev[arg0_id]
    let c = next[arg0_id]
    return Math.abs((vx[arg0_id] - vx[a])*(vy[c] - vy[a]) - (vx[c] - vx[a])*(vy[arg0_id] - vy[a]))*0.5
  }

  let less = (arg0_a: number, arg1_b: number): boolean => {
    let da = v_area[arg0_a] - v_area[arg1_b]
    if (da < -1e-15)
      return true
    if (da > 1e-15)
      return false
    if (vx[arg0_a] !== vx[arg1_b])
      return vx[arg0_a] < vx[arg1_b]
    return vy[arg0_a] < vy[arg1_b]
  }

  let heapSwap = (arg0_i: number, arg1_j: number) => {
    let ia = heap_id[arg0_i]
    let ib = heap_id[arg1_j]
    heap_id[arg0_i] = ib
    heap_id[arg1_j] = ia
    heap_pos[ib] = arg0_i
    heap_pos[ia] = arg1_j
  }

  let siftUp = (arg0_i: number) => {
    let i = arg0_i
    for (; i > 0;) {
      let p = (i - 1) >>> 1
      if (less(heap_id[i], heap_id[p])) {
        heapSwap(i, p)
        i = p
      } else {
        break
      }
    }
  }

  let siftDown = (arg0_i: number) => {
    let i = arg0_i
    for (;;) {
      let l = i*2 + 1
      let r = l + 1
      let best = i
      if (l < heap_len && less(heap_id[l], heap_id[best]))
        best = l
      if (r < heap_len && less(heap_id[r], heap_id[best]))
        best = r
      if (best !== i) {
        heapSwap(i, best)
        i = best
      } else {
        break
      }
    }
  }

  let heapPush = (arg0_id: number) => {
    let pos = heap_len++
    heap_id[pos] = arg0_id
    heap_pos[arg0_id] = pos
    siftUp(pos)
  }

  let heapPop = (): number => {
    let top = heap_id[0]
    heap_pos[top] = -1
    heap_len--
    if (heap_len > 0) {
      let last = heap_id[heap_len]
      heap_id[0] = last
      heap_pos[last] = 0
      siftDown(0)
    }
    return top
  }

  let heapUpdate = (arg0_id: number) => {
    let pos = heap_pos[arg0_id]
    if (pos === -1) {
      heapPush(arg0_id)
    } else {
      siftUp(pos)
      siftDown(heap_pos[arg0_id])
    }
  }

  let hasVertexInTriangle = (arg0_a: number, arg1_b: number, arg2_c: number): boolean => {
    let ax = vx[arg0_a]
    let ay = vy[arg0_a]
    let bx = vx[arg1_b]
    let by = vy[arg1_b]
    let cx = vx[arg2_c]
    let cy = vy[arg2_c]
    let cross = (bx - ax)*(cy - ay) - (by - ay)*(cx - ax)

    if (Math.abs(cross) <= 1e-18) {
      let dot = (bx - ax)*(cx - bx) + (by - ay)*(cy - by)
      return !(dot >= 0 && (ax !== cx || ay !== cy))
    }

    let eps_bb = 1e-8
    let t_min_x = Math.min(ax, bx, cx)
    let t_max_x = Math.max(ax, bx, cx)
    let t_min_y = Math.min(ay, by, cy)
    let t_max_y = Math.max(ay, by, cy)

    let gx0 = Math.max(0, Math.min(gx_n - 1, Math.floor((t_min_x - eps_bb - min_x)*inv_cell_x)))
    let gx1 = Math.max(0, Math.min(gx_n - 1, Math.floor((t_max_x + eps_bb - min_x)*inv_cell_x)))
    let gy0 = Math.max(0, Math.min(gy_n - 1, Math.floor((t_min_y - eps_bb - min_y)*inv_cell_y)))
    let gy1 = Math.max(0, Math.min(gy_n - 1, Math.floor((t_max_y + eps_bb - min_y)*inv_cell_y)))

    let p1x = cross > 0 ? bx : cx
    let p1y = cross > 0 ? by : cy
    let p2x = cross > 0 ? cx : bx
    let p2y = cross > 0 ? cy : by

    let e0x = p1x - ax
    let e0y = p1y - ay
    let e1x = p2x - p1x
    let e1y = p2y - p1y
    let e2x = ax - p2x
    let e2y = ay - p2y
    let eps0 = -1e-10*(Math.abs(e0x) + Math.abs(e0y))
    let eps1 = -1e-10*(Math.abs(e1x) + Math.abs(e1y))
    let eps2 = -1e-10*(Math.abs(e2x) + Math.abs(e2y))

    for (let gy = gy0; gy <= gy1; gy++) {
      let row = gy*gx_n
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let p = grid_head[row + gx]; p !== -1; p = grid_next[p]) {
          if (p === arg0_a || p === arg1_b || p === arg2_c)
            continue
          let px = vx[p]
          let py = vy[p]
          if (px < t_min_x - eps_bb || px > t_max_x + eps_bb || py < t_min_y - eps_bb || py > t_max_y + eps_bb)
            continue
          if (
            e0x*(py - ay) - e0y*(px - ax) >= eps0 &&
            e1x*(py - p1y) - e1y*(px - p1x) >= eps1 &&
            e2x*(py - p2y) - e2y*(px - p2x) >= eps2
          )
            return true
        }
      }
    }
    return false
  }

  for (let id = 0; id < total_v; id++) {
    v_area[id] = calcArea(id)
    if (v_area[id] <= area_tol)
      heapPush(id)
  }

  let max_eff_area = 0
  for (; heap_len > 0;) {
    let b = heapPop()
    if (!alive[b] || locked[b])
      continue
    let area = v_area[b]
    if (area > area_tol)
      break

    let r = v_ring[b]
    if (ring_counts[r] <= 3) {
      locked[b] = 1
      continue
    }

    let a = prev[b]
    let c = next[b]
    if (hasVertexInTriangle(a, b, c)) {
      locked[b] = 1
      continue
    }

    if (area > max_eff_area)
      max_eff_area = area
    alive[b] = 0

    let cid = v_cell[b]
    let gp = grid_prev[b]
    let gn = grid_next[b]
    if (gp !== -1)
      grid_next[gp] = gn
    else
      grid_head[cid] = gn
    if (gn !== -1)
      grid_prev[gn] = gp
    grid_prev[b] = -1
    grid_next[b] = -1

    next[a] = c
    prev[c] = a
    ring_counts[r]--
    if (ring_head[r] === b)
      ring_head[r] = c

    let neighbours = [a, c]
    for (let i = 0; i < 2; i++) {
      let nb = neighbours[i]
      locked[nb] = 0
      let na = calcArea(nb)
      if (na < max_eff_area)
        na = max_eff_area
      v_area[nb] = na
      if (na <= area_tol || heap_pos[nb] !== -1)
        heapUpdate(nb)
    }
  }

  let out_rings: number[][][] = []
  for (let r = 0; r < num_rings; r++) {
    let cnt = ring_counts[r]
    let cur = ring_head[r]
    let ring: number[][] = []
    for (let i = 0; i < cnt; i++) {
      ring.push([vx[cur], vy[cur]])
      cur = next[cur]
    }
    if (ring.length >= 3) {
      ring.push([ring[0][0], ring[0][1]])
      out_rings.push(ring)
    }
  }

  //Return statement
  return out_rings
}


/**
 * Splits a strictly simple polygon with holes `[exterior, ...holes]` across an axis-aligned line
 * `coord[arg1_axis] = arg2_cut_val`, pairing transversal crossings by Jordan alternation so disconnected
 * lobes separate into clean independent simple rings and cut holes open cleanly into exterior coves.
 *
 * @param {number[][][]} arg0_poly
 * @param {0 | 1} arg1_axis
 * @param {number} arg2_cut_val
 *
 * @returns {[number[][][][], number[][][][]]}
 */
export function splitSimplePolygonByAxis (
  arg0_poly: number[][][],
  arg1_axis: 0 | 1,
  arg2_cut_val: number
): [number[][][][], number[][][][]] {
  //Convert from parameters
  let axis = arg1_axis
  let cut_val = arg2_cut_val
  let poly = arg0_poly

  //Declare local instance variables
  let cut_test = cut_val + 1e-10
  let high_exteriors: number[][][] = []
  let high_holes: number[][][] = []
  let low_exteriors: number[][][] = []
  let low_holes: number[][][] = []
  let other: 0 | 1 = axis === 0 ? 1 : 0

  interface HalfArc {
    end_cid: number
    pts: number[][]
    start_cid: number
  }
  interface Crossing {
    high_arc_out: number
    low_arc_out: number
    pt: [number, number]
    t_sort: number
  }

  let crossings: Crossing[] = []
  let high_arcs: HalfArc[] = []
  let low_arcs: HalfArc[] = []

  //Function body
  for (let r = 0; r < poly.length; r++) {
    let ring = poly[r]
    let n = ring.length - 1
    if (n < 3)
      continue

    let mn = Infinity
    let mx = -Infinity
    for (let i = 0; i < n; i++) {
      let c = ring[i][axis]
      if (c < mn) mn = c
      if (c > mx) mx = c
    }
    if (mx < cut_test) {
      if (r === 0)
        low_exteriors.push(ring)
      else
        low_holes.push(ring)
      continue
    }
    if (mn > cut_test) {
      if (r === 0)
        high_exteriors.push(ring)
      else
        high_holes.push(ring)
      continue
    }

    let first_cross = -1
    for (let i = 0; i < n; i++) {
      let a_lo = ring[i][axis] < cut_test
      let b_lo = ring[(i + 1) % n][axis] < cut_test
      if (a_lo !== b_lo) {
        first_cross = i
        break
      }
    }
    if (first_cross === -1)
      continue

    let cur_is_low = false
    let cur_pts: number[][] = []
    let ring_arcs: Array<{ is_low: boolean; pts: number[][] }> = []
    let ring_cids: number[] = []

    for (let step = 0; step < n; step++) {
      let i = (first_cross + step) % n
      let p0 = ring[i]
      let p1 = ring[(i + 1) % n]
      let lo0 = p0[axis] < cut_test
      let lo1 = p1[axis] < cut_test

      if (step > 0)
        cur_pts.push([p0[0], p0[1]])

      if (lo0 !== lo1) {
        let t_test = (cut_test - p0[axis])/(p1[axis] - p0[axis])
        let t_sort = p0[other] + t_test*(p1[other] - p0[other])
        let t_exact = Math.max(0, Math.min(1, (cut_val - p0[axis])/(p1[axis] - p0[axis])))
        let other_exact = p0[other] + t_exact*(p1[other] - p0[other])
        let ipt: [number, number] = axis === 0 ? [cut_val, other_exact] : [other_exact, cut_val]

        let cid = crossings.length
        crossings.push({
          high_arc_out: -1,
          low_arc_out: -1,
          pt: ipt,
          t_sort,
        })

        if (step > 0) {
          cur_pts.push(ipt)
          ring_arcs.push({ is_low: cur_is_low, pts: cur_pts })
        }
        ring_cids.push(cid)
        cur_is_low = lo1
        cur_pts = [ipt]
      }
    }

    let first_c = crossings[ring_cids[0]]
    cur_pts.push([ring[first_cross][0], ring[first_cross][1]])
    cur_pts.push(first_c.pt)
    ring_arcs.push({ is_low: cur_is_low, pts: cur_pts })

    for (let k = 0; k < ring_arcs.length; k++) {
      let scid = ring_cids[k]
      let ecid = ring_cids[(k + 1) % ring_cids.length]
      let arc = ring_arcs[k]
      if (arc.is_low) {
        let aid = low_arcs.length
        low_arcs.push({ end_cid: ecid, pts: arc.pts, start_cid: scid })
        crossings[scid].low_arc_out = aid
      } else {
        let aid = high_arcs.length
        high_arcs.push({ end_cid: ecid, pts: arc.pts, start_cid: scid })
        crossings[scid].high_arc_out = aid
      }
    }
  }

  if (crossings.length > 0) {
    let order = crossings.map((_, arg0_i) => arg0_i)
    order.sort((arg0_a, arg1_b) => crossings[arg0_a].t_sort - crossings[arg1_b].t_sort)

    let high_next_cid = new Int32Array(crossings.length).fill(-1)
    let low_next_cid = new Int32Array(crossings.length).fill(-1)

    for (let i = 0; i + 1 < order.length; i += 2) {
      let c0 = order[i]
      let c1 = order[i + 1]
      if (axis === 0) {
        low_next_cid[c0] = c1
        high_next_cid[c1] = c0
      } else {
        low_next_cid[c1] = c0
        high_next_cid[c0] = c1
      }
    }

    let traceLoops = (
      arg0_arcs: HalfArc[],
      arg1_next_cid: Int32Array,
      arg2_is_low: boolean,
      arg3_ext_out: number[][][],
      arg4_hole_out: number[][][]
    ) => {
      let used = new Uint8Array(arg0_arcs.length)
      for (let i = 0; i < arg0_arcs.length; i++) {
        if (used[i])
          continue
        let pts: number[][] = []
        let cur_aid = i
        for (let guard = 0; cur_aid !== -1 && !used[cur_aid] && guard <= arg0_arcs.length + 2; guard++) {
          used[cur_aid] = 1
          let a = arg0_arcs[cur_aid]
          for (let k = 0; k < a.pts.length; k++) {
            let pt = a.pts[k]
            if (pts.length === 0 || pts[pts.length - 1][0] !== pt[0] || pts[pts.length - 1][1] !== pt[1])
              pts.push(pt)
          }
          let dest_cid = arg1_next_cid[a.end_cid]
          if (dest_cid === -1)
            break
          cur_aid = arg2_is_low ? crossings[dest_cid].low_arc_out : crossings[dest_cid].high_arc_out
        }
        if (pts.length >= 2 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1])
          pts.pop()
        if (pts.length < 3)
          continue
        pts.push([pts[0][0], pts[0][1]])
        let sa = computeRingSignedArea(pts)
        if (sa > AREA_EPS)
          arg3_ext_out.push(pts)
        else if (sa < -AREA_EPS)
          arg4_hole_out.push(pts)
      }
    }

    traceLoops(low_arcs, low_next_cid, true, low_exteriors, low_holes)
    traceLoops(high_arcs, high_next_cid, false, high_exteriors, high_holes)
  }

  let assembleSide = (arg0_exts: number[][][], arg1_holes: number[][][]): number[][][][] => {
    if (arg0_exts.length === 0)
      return []
    if (arg0_exts.length === 1)
      return [[arg0_exts[0], ...arg1_holes]]

    let ext_meta = arg0_exts.map((arg0_e) => ({
      area: Math.abs(computeRingSignedArea(arg0_e)),
      bb: computeRingBBox(arg0_e),
      poly: [arg0_e] as number[][][],
    }))
    ext_meta.sort((arg0_a, arg1_b) => arg0_a.area - arg1_b.area)

    for (let i = 0; i < arg1_holes.length; i++) {
      let h = arg1_holes[i]
      let h_bb = computeRingBBox(h)
      let test_pt: [number, number] = [(h[0][0] + h[1][0])*0.5, (h[0][1] + h[1][1])*0.5]
      for (let x = 0; x < h.length - 1; x++) {
        let mx = (h[x][0] + h[x + 1][0])*0.5
        let my = (h[x][1] + h[x + 1][1])*0.5
        if (Math.abs((axis === 0 ? mx : my) - cut_val) > 1e-7) {
          test_pt = [mx, my]
          break
        }
      }

      for (let x = 0; x < ext_meta.length; x++) {
        let em = ext_meta[x]
        if (
          h_bb[0] < em.bb[0] - 1e-7 ||
          h_bb[2] > em.bb[2] + 1e-7 ||
          h_bb[1] < em.bb[1] - 1e-7 ||
          h_bb[3] > em.bb[3] + 1e-7
        )
          continue
        if (isPointInPolygonRing(test_pt, em.poly[0])) {
          em.poly.push(h)
          break
        }
      }
    }

    return ext_meta.map((arg0_em) => arg0_em.poly)
  }

  //Return statement
  return [
    assembleSide(low_exteriors, low_holes),
    assembleSide(high_exteriors, high_holes),
  ]
}


/**
 * Triangulates a single grid-clipped simple polygon `[exterior, ...holes]` with strict signed/absolute
 * area conservation and zero-inversion checks, recovering cleanly via per-hole validation if ever needed.
 *
 * @param {number[][][]} arg0_poly
 *
 * @returns {TriangulatedPieceResult}
 */
export function triangulateSimplePieceStrict (arg0_poly: number[][][]): TriangulatedPieceResult {
  //Convert from parameters
  let poly = arg0_poly

  //Guard clauses
  if (!poly || poly.length === 0 || poly[0].length < 4)
    return { area_err: 0, chunks: [], used_fallback: false }

  //Declare local instance variables
  let evalTri = (arg0_rings: number[][][]) => {
    let flat: number[] = []
    let h_verts: number[] = []
    let ext_area = Math.abs(computeRingSignedArea(arg0_rings[0]))
    let hole_area = 0
    for (let r = 0; r < arg0_rings.length; r++) {
      let ring = arg0_rings[r]
      if (r > 0) {
        h_verts.push(flat.length >>> 1)
        hole_area += Math.abs(computeRingSignedArea(ring))
      }
      let vend = ring.length
      if (vend >= 2 && ring[0][0] === ring[vend - 1][0] && ring[0][1] === ring[vend - 1][1])
        vend--
      for (let v = 0; v < vend; v++)
        flat.push(ring[v][0], ring[v][1])
    }
    let expected = Math.max(0, ext_area - hole_area)
    let tris = mathglEarcut(flat, h_verts.length > 0 ? h_verts : undefined, 2)
    let abs_area = 0
    let neg_count = 0
    let signed_area = 0
    for (let t = 0; t < tris.length; t += 3) {
      let i0 = tris[t]*2
      let i1 = tris[t + 1]*2
      let i2 = tris[t + 2]*2
      let a = 0.5*((flat[i1] - flat[i0])*(flat[i2 + 1] - flat[i0 + 1]) - (flat[i2] - flat[i0])*(flat[i1 + 1] - flat[i0 + 1]))
      signed_area += a
      abs_area += Math.abs(a)
      if (a < -1e-7)
        neg_count++
    }
    let err = Math.max(Math.abs(Math.abs(signed_area) - expected), Math.abs(abs_area - expected))
    let tol = Math.max(1e-5, expected*1e-4)
    let valid = Boolean(tris && tris.length >= 3 && neg_count === 0 && (expected <= 1e-10 || err <= tol))
    return { err, flat, tris, valid }
  }

  //Function body
  let primary = evalTri(poly)
  if (primary.valid) {
    return {
      area_err: primary.err,
      chunks: [{ pos: primary.flat, tris: primary.tris }],
      used_fallback: false,
    }
  }

  let clean_polys = sanitizePolygonCoordinatesMulti(poly)
  let max_err = 0
  let recovered: Array<{ pos: number[]; tris: number[] }> = []

  for (let i = 0; i < clean_polys.length; i++) {
    let cp = clean_polys[i]
    if (!cp || cp.length === 0)
      continue
    let attempt = evalTri(cp)
    if (attempt.valid) {
      if (attempt.err > max_err)
        max_err = attempt.err
      recovered.push({ pos: attempt.flat, tris: attempt.tris })
      continue
    }

    let acc_rings: number[][][] = [cp[0]]
    let best = evalTri(acc_rings)
    for (let r = 1; r < cp.length; r++) {
      let next_rings = [...acc_rings, cp[r]]
      let next_eval = evalTri(next_rings)
      if (next_eval.valid) {
        acc_rings = next_rings
        best = next_eval
      }
    }
    if (best.tris && best.tris.length >= 3) {
      if (best.err > max_err)
        max_err = best.err
      recovered.push({ pos: best.flat, tris: best.tris })
    }
  }

  //Return statement
  return {
    area_err: recovered.length > 0 ? max_err : primary.err,
    chunks: recovered,
    used_fallback: true,
  }
}
