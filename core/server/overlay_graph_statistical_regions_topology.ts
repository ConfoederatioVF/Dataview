/**
 * Planar watertight topological arc extraction, smoothing, Ramer-Douglas-Peucker simplification,
 * and GeoJSON Polygon / MultiPolygon stitching for Graph Overlay statistical regions.
 *
 * @module core/server/overlay_graph_statistical_regions_topology
 */

import type { OverlayGraphRegionPresetId } from '../framework/geopng/types.ts'
import {
  computeRingBBox,
  computeRingSignedArea,
  isPointInPolygonRing,
} from '../framework/geopng/polygon_sanitizer.ts'
import type { BBoxGridBounds, SubregionMeta } from './overlay_graph_statistical_regions_grid.ts'

export interface ExtractedArc {
  end_vid: number
  first_dir: number
  is_loop: boolean
  last_dir: number
  left_label: number
  points: [number, number][]
  right_label: number
  start_vid: number
}

export interface StatisticalBorderArc {
  kind: 'internal' | 'outer'
  leftColour: string
  leftId: string
  path: [number, number][]
  rightColour: string | null
  rightId: string | null
}

export interface StatisticalRegionFeatureProperties {
  colour: string
  id: string
  labelPoint: [number, number]
  name: string
  regionId: OverlayGraphRegionPresetId
  subregionIndex: number
}

export interface StatisticalRegionGeoJsonFeature {
  geometry: {
    coordinates: any
    type: 'MultiPolygon' | 'Polygon'
  }
  properties: StatisticalRegionFeatureProperties
  type: 'Feature'
}

interface DirectedSubregionArc {
  arc: ExtractedArc
  end_vid: number
  first_dir: number
  forward: boolean
  last_dir: number
  start_vid: number
}

let DIR_DC = [1, 0, -1, 0]
let DIR_DR = [0, -1, 0, 1]
let POPCOUNT4 = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4]


/**
 * Stitches planar directed arcs into valid GeoJSON Polygon / MultiPolygon features per statistical subregion.
 *
 * @param {ExtractedArc[]} arg0_arcs
 * @param {SubregionMeta[]} arg1_subregions
 * @param {Array<[number, number]>} arg2_label_points
 * @param {OverlayGraphRegionPresetId} arg3_region_id
 *
 * @returns {StatisticalRegionGeoJsonFeature[]}
 */
export function assembleSubregionFeatures (
  arg0_arcs: ExtractedArc[],
  arg1_subregions: SubregionMeta[],
  arg2_label_points: Array<[number, number]>,
  arg3_region_id: OverlayGraphRegionPresetId
): StatisticalRegionGeoJsonFeature[] {
  //Convert from parameters
  let arcs = arg0_arcs
  let label_points = arg2_label_points
  let region_id = arg3_region_id
  let subregions = arg1_subregions

  //Declare local instance variables
  let features: StatisticalRegionGeoJsonFeature[] = []
  let open_by_sub: Array<DirectedSubregionArc[]> = new Array(subregions.length)
  let pure_loops_by_sub: Array<Array<[number, number][]>> = new Array(subregions.length)

  //Function body
  for (let i = 0; i < subregions.length; i++) {
    open_by_sub[i] = []
    pure_loops_by_sub[i] = []
  }

  for (let i = 0; i < arcs.length; i++) {
    let arc = arcs[i]
    if (arc.points.length < 2)
      continue

    if (arc.is_loop) {
      if (arc.left_label >= 0 && arc.left_label < subregions.length && arc.points.length >= 4)
        pure_loops_by_sub[arc.left_label].push(arc.points)
      if (arc.right_label >= 0 && arc.right_label < subregions.length && arc.points.length >= 4)
        pure_loops_by_sub[arc.right_label].push(arc.points.slice().reverse())
      continue
    }

    if (arc.left_label >= 0 && arc.left_label < subregions.length) {
      open_by_sub[arc.left_label].push({
        arc,
        end_vid: arc.end_vid,
        first_dir: arc.first_dir,
        forward: true,
        last_dir: arc.last_dir,
        start_vid: arc.start_vid,
      })
    }
    if (arc.right_label >= 0 && arc.right_label < subregions.length) {
      open_by_sub[arc.right_label].push({
        arc,
        end_vid: arc.start_vid,
        first_dir: (arc.last_dir + 2)%4,
        forward: false,
        last_dir: (arc.first_dir + 2)%4,
        start_vid: arc.end_vid,
      })
    }
  }

  for (let s = 0; s < subregions.length; s++) {
    let all_rings: Array<[number, number][]> = pure_loops_by_sub[s].slice()
    let stitched = stitchOpenArcsIntoRings(open_by_sub[s])
    for (let i = 0; i < stitched.length; i++)
      all_rings.push(stitched[i])

    let exteriors: Array<{ area: number; bbox: [number, number, number, number]; holes: Array<[number, number][]>; ring: [number, number][] }> = []
    let holes: Array<{ area: number; bbox: [number, number, number, number]; ring: [number, number][] }> = []

    for (let i = 0; i < all_rings.length; i++) {
      let ring = all_rings[i]
      if (ring.length < 4)
        continue
      let sa = computeRingSignedArea(ring)
      if (Math.abs(sa) < 1e-9)
        continue
      let bb = computeRingBBox(ring)
      if (sa > 0) {
        exteriors.push({ area: sa, bbox: bb, holes: [], ring })
      } else {
        holes.push({ area: Math.abs(sa), bbox: bb, ring })
      }
    }

    if (exteriors.length === 0)
      continue

    //Sort exteriors ascending by area so each hole attaches to its tightest enclosing exterior ring
    exteriors.sort((arg0_a, arg1_b) => arg0_a.area - arg1_b.area)

    for (let i = 0; i < holes.length; i++) {
      let h = holes[i]
      let sample_pt = h.ring[0]
      for (let x = 0; x < exteriors.length; x++) {
        let ext = exteriors[x]
        if (
          sample_pt[0] < ext.bbox[0] - 1e-6 ||
          sample_pt[0] > ext.bbox[2] + 1e-6 ||
          sample_pt[1] < ext.bbox[1] - 1e-6 ||
          sample_pt[1] > ext.bbox[3] + 1e-6
        ) {
          continue
        }
        if (isPointInPolygonRing(sample_pt, ext.ring)) {
          ext.holes.push(h.ring)
          break
        }
      }
    }

    //Order largest exteriors first for cleaner GeoJSON inspection
    exteriors.sort((arg0_a, arg1_b) => arg1_b.area - arg0_a.area)

    let polygons: Array<Array<[number, number][]>> = exteriors.map((arg0_ext) => [arg0_ext.ring, ...arg0_ext.holes])
    let meta = subregions[s]
    features.push({
      geometry: polygons.length === 1
        ? { coordinates: polygons[0], type: 'Polygon' }
        : { coordinates: polygons, type: 'MultiPolygon' },
      properties: {
        colour: meta.colour,
        id: meta.id,
        labelPoint: label_points[s] || [0, 0],
        name: meta.name,
        regionId: region_id,
        subregionIndex: s,
      },
      type: 'Feature',
    })
  }

  //Return statement
  return features
}


/**
 * Builds deduplicated outer and internal statistical border polylines from extracted planar arcs.
 *
 * @param {ExtractedArc[]} arg0_arcs
 * @param {SubregionMeta[]} arg1_subregions
 *
 * @returns {StatisticalBorderArc[]}
 */
export function buildDeduplicatedBorderArcs (
  arg0_arcs: ExtractedArc[],
  arg1_subregions: SubregionMeta[]
): StatisticalBorderArc[] {
  //Convert from parameters
  let arcs = arg0_arcs
  let subregions = arg1_subregions

  //Declare local instance variables
  let out: StatisticalBorderArc[] = []

  //Function body
  for (let i = 0; i < arcs.length; i++) {
    let arc = arcs[i]
    if (arc.points.length < 2)
      continue

    let has_left = arc.left_label >= 0 && arc.left_label < subregions.length
    let has_right = arc.right_label >= 0 && arc.right_label < subregions.length
    if (!has_left && !has_right)
      continue

    if (has_left && has_right) {
      let l_meta = subregions[arc.left_label]
      let r_meta = subregions[arc.right_label]
      out.push({
        kind: 'internal',
        leftColour: l_meta.colour,
        leftId: l_meta.id,
        path: arc.points,
        rightColour: r_meta.colour,
        rightId: r_meta.id,
      })
    } else if (has_left) {
      let l_meta = subregions[arc.left_label]
      out.push({
        kind: 'outer',
        leftColour: l_meta.colour,
        leftId: l_meta.id,
        path: arc.points,
        rightColour: null,
        rightId: null,
      })
    } else {
      let r_meta = subregions[arc.right_label]
      out.push({
        kind: 'outer',
        leftColour: r_meta.colour,
        leftId: r_meta.id,
        path: arc.points,
        rightColour: null,
        rightId: null,
      })
    }
  }

  //Return statement
  return out
}


/**
 * Extracts watertight planar topological arcs between grid label regions, smoothing and RDP-simplifying
 * each shared boundary arc exactly once with fixed junction endpoints.
 *
 * @param {Int8Array} arg0_norm_grid
 * @param {BBoxGridBounds} arg1_bounds
 *
 * @returns {ExtractedArc[]}
 */
export function extractPlanarTopologyArcs (
  arg0_norm_grid: Int8Array,
  arg1_bounds: BBoxGridBounds
): ExtractedArc[] {
  //Convert from parameters
  let bounds = arg1_bounds
  let grid = arg0_norm_grid

  //Declare local instance variables
  let h = bounds.height
  let span_lat = bounds.max_lat - bounds.min_lat
  let span_lng = bounds.max_lng - bounds.min_lng
  let vh = h + 1
  let vw = bounds.width + 1
  let w = bounds.width
  let adj_mask = new Uint8Array(vh*vw)
  let arcs: ExtractedArc[] = []
  let visited = new Uint8Array(vh*vw)

  let getCell = (arg0_r: number, arg1_c: number): number => {
    if (arg0_r < 0 || arg0_r >= h || arg1_c < 0 || arg1_c >= w)
      return -1
    return grid[arg0_r*w + arg1_c]
  }

  let getEdgeLabels = (arg0_vr: number, arg1_vc: number, arg2_dir: number): [number, number] => {
    if (arg2_dir === 0)
      return [getCell(arg0_vr - 1, arg1_vc), getCell(arg0_vr, arg1_vc)]
    if (arg2_dir === 1)
      return [getCell(arg0_vr - 1, arg1_vc - 1), getCell(arg0_vr - 1, arg1_vc)]
    if (arg2_dir === 2)
      return [getCell(arg0_vr, arg1_vc - 1), getCell(arg0_vr - 1, arg1_vc - 1)]
    return [getCell(arg0_vr, arg1_vc), getCell(arg0_vr, arg1_vc - 1)]
  }

  let isEdgeVisited = (arg0_vr: number, arg1_vc: number, arg2_dir: number): boolean => {
    if (arg2_dir === 0)
      return (visited[arg0_vr*vw + arg1_vc] & 1) !== 0
    if (arg2_dir === 1)
      return (visited[(arg0_vr - 1)*vw + arg1_vc] & 2) !== 0
    if (arg2_dir === 2)
      return (visited[arg0_vr*vw + (arg1_vc - 1)] & 1) !== 0
    return (visited[arg0_vr*vw + arg1_vc] & 2) !== 0
  }

  let markEdgeVisited = (arg0_vr: number, arg1_vc: number, arg2_dir: number): void => {
    if (arg2_dir === 0)
      visited[arg0_vr*vw + arg1_vc] |= 1
    else if (arg2_dir === 1)
      visited[(arg0_vr - 1)*vw + arg1_vc] |= 2
    else if (arg2_dir === 2)
      visited[arg0_vr*vw + (arg1_vc - 1)] |= 1
    else
      visited[arg0_vr*vw + arg1_vc] |= 2
  }

  let toLngLat = (arg0_vr: number, arg1_vc: number): [number, number] => {
    let lng = Math.max(-179.999, Math.min(179.999, bounds.min_lng + (arg1_vc/w)*span_lng))
    let lat = Math.max(-85, Math.min(85, bounds.max_lat - (arg0_vr/h)*span_lat))
    return [lng, lat]
  }

  //Function body
  //1. Populate 4-bit undirected adjacency mask for all boundary edges between distinct labels
  for (let r = 0; r <= h; r++) {
    let v_row = r*vw
    for (let c = 0; c < w; c++) {
      let a = r > 0 ? grid[(r - 1)*w + c] : -1
      let b = r < h ? grid[r*w + c] : -1
      if (a !== b && (a >= 0 || b >= 0)) {
        adj_mask[v_row + c] |= 1
        adj_mask[v_row + c + 1] |= 4
      }
    }
  }
  for (let r = 0; r < h; r++) {
    let v_row = r*vw
    let v_next = (r + 1)*vw
    for (let c = 0; c <= w; c++) {
      let a = c > 0 ? grid[r*w + (c - 1)] : -1
      let b = c < w ? grid[r*w + c] : -1
      if (a !== b && (a >= 0 || b >= 0)) {
        adj_mask[v_row + c] |= 8
        adj_mask[v_next + c] |= 2
      }
    }
  }

  let simp_tol = bounds.deg_per_px*0.42

  let traceArcFrom = (arg0_vr: number, arg1_vc: number, arg2_first_dir: number, arg3_is_loop: boolean) => {
    let start_vid = arg0_vr*vw + arg1_vc
    let [left_lbl, right_lbl] = getEdgeLabels(arg0_vr, arg1_vc, arg2_first_dir)
    let raw_pts: [number, number][] = [toLngLat(arg0_vr, arg1_vc)]
    let cur_vr = arg0_vr
    let cur_vc = arg1_vc
    let cur_dir = arg2_first_dir

    for (;;) {
      markEdgeVisited(cur_vr, cur_vc, cur_dir)
      let next_vr = cur_vr + DIR_DR[cur_dir]
      let next_vc = cur_vc + DIR_DC[cur_dir]
      raw_pts.push(toLngLat(next_vr, next_vc))
      let next_vid = next_vr*vw + next_vc

      if (arg3_is_loop) {
        if (next_vid === start_vid)
          break
      } else if (POPCOUNT4[adj_mask[next_vid]] !== 2) {
        break
      }

      let back_dir = (cur_dir + 2)%4
      let mask = adj_mask[next_vid] & ~(1 << back_dir)
      let next_dir = -1
      if ((mask & 1) !== 0) next_dir = 0
      else if ((mask & 2) !== 0) next_dir = 1
      else if ((mask & 4) !== 0) next_dir = 2
      else if ((mask & 8) !== 0) next_dir = 3

      if (next_dir === -1)
        break
      cur_vr = next_vr
      cur_vc = next_vc
      cur_dir = next_dir
    }

    let end_vid = (cur_vr + DIR_DR[cur_dir])*vw + (cur_vc + DIR_DC[cur_dir])
    let smoothed = smoothAndSimplifyPolyline(raw_pts, arg3_is_loop, simp_tol)
    arcs.push({
      end_vid,
      first_dir: arg2_first_dir,
      is_loop: arg3_is_loop,
      last_dir: cur_dir,
      left_label: left_lbl,
      points: smoothed,
      right_label: right_lbl,
      start_vid,
    })
  }

  //2. Trace all open arcs anchored at junction vertices (degree >= 3)
  for (let vr = 0; vr < vh; vr++) {
    let v_row = vr*vw
    for (let vc = 0; vc < vw; vc++) {
      let mask = adj_mask[v_row + vc]
      if (POPCOUNT4[mask] < 3)
        continue
      for (let d = 0; d < 4; d++) {
        if ((mask & (1 << d)) !== 0 && !isEdgeVisited(vr, vc, d))
          traceArcFrom(vr, vc, d, false)
      }
    }
  }

  //3. Trace remaining unvisited boundary edges (pure closed loops with zero junctions)
  for (let vr = 0; vr < vh; vr++) {
    let v_row = vr*vw
    for (let vc = 0; vc < vw; vc++) {
      let mask = adj_mask[v_row + vc]
      if (mask === 0)
        continue
      for (let d = 0; d < 4; d++) {
        if ((mask & (1 << d)) !== 0 && !isEdgeVisited(vr, vc, d))
          traceArcFrom(vr, vc, d, true)
      }
    }
  }

  //Return statement
  return arcs
}


/**
 * Rounds `[lng, lat]` coordinates to 4 decimal places (~11 m) to keep wire payloads compact.
 *
 * @param {[number, number][]} arg0_pts
 *
 * @returns {[number, number][]}
 */
function roundCoords (arg0_pts: [number, number][]): [number, number][] {
  //Convert from parameters
  let pts = arg0_pts

  //Declare local instance variables
  let out: [number, number][] = new Array(pts.length)

  //Function body
  for (let i = 0; i < pts.length; i++) {
    out[i] = [
      Math.round(pts[i][0]*10000)/10000,
      Math.round(pts[i][1]*10000)/10000,
    ]
  }

  //Return statement
  return out
}


/**
 * Simplifies a closed coordinate ring using split-at-farthest-vertex Ramer-Douglas-Peucker.
 *
 * @param {[number, number][]} arg0_ring
 * @param {number} arg1_tol
 *
 * @returns {[number, number][]}
 */
function simplifyClosedLoopRdp (arg0_ring: [number, number][], arg1_tol: number): [number, number][] {
  //Convert from parameters
  let ring = arg0_ring
  let tol = arg1_tol

  //Guard clauses
  if (ring.length <= 5 || tol <= 0)
    return ring

  //Declare local instance variables
  let far_idx = 1
  let last = ring.length - 1
  let max_d = -1
  let p0 = ring[0]

  //Function body
  for (let i = 1; i < last; i++) {
    let dx = ring[i][0] - p0[0]
    let dy = ring[i][1] - p0[1]
    let d = dx*dx + dy*dy
    if (d > max_d) {
      max_d = d
      far_idx = i
    }
  }

  let left = simplifyOpenPolylineRdp(ring.slice(0, far_idx + 1), tol)
  let right = simplifyOpenPolylineRdp(ring.slice(far_idx), tol)
  let merged = left.slice(0, -1).concat(right)

  //Return statement
  return merged.length >= 4 ? merged : ring
}


/**
 * Simplifies an open polyline with fixed endpoints via iterative Ramer-Douglas-Peucker.
 *
 * @param {[number, number][]} arg0_pts
 * @param {number} arg1_tol
 *
 * @returns {[number, number][]}
 */
function simplifyOpenPolylineRdp (arg0_pts: [number, number][], arg1_tol: number): [number, number][] {
  //Convert from parameters
  let pts = arg0_pts
  let tol = arg1_tol

  //Guard clauses
  if (pts.length <= 2 || tol <= 0)
    return pts

  //Declare local instance variables
  let keep = new Uint8Array(pts.length)
  let sq_tol = tol*tol
  let stack: number[] = [0, pts.length - 1]

  //Function body
  keep[0] = 1
  keep[pts.length - 1] = 1

  for (; stack.length > 0;) {
    let last = stack.pop()!
    let first = stack.pop()!
    if (last - first <= 1)
      continue

    let p1x = pts[first][0]
    let p1y = pts[first][1]
    let dx = pts[last][0] - p1x
    let dy = pts[last][1] - p1y
    let len_sq = dx*dx + dy*dy
    let max_sq = sq_tol
    let split_idx = -1

    for (let i = first + 1; i < last; i++) {
      let px = pts[i][0]
      let py = pts[i][1]
      let proj_x = p1x
      let proj_y = p1y
      if (len_sq > 0) {
        let t = Math.max(0, Math.min(1, ((px - p1x)*dx + (py - p1y)*dy)/len_sq))
        proj_x = p1x + t*dx
        proj_y = p1y + t*dy
      }
      let sq_d = (px - proj_x)*(px - proj_x) + (py - proj_y)*(py - proj_y)
      if (sq_d > max_sq) {
        max_sq = sq_d
        split_idx = i
      }
    }

    if (split_idx !== -1) {
      keep[split_idx] = 1
      stack.push(first, split_idx, split_idx, last)
    }
  }

  let out: [number, number][] = []
  for (let i = 0; i < pts.length; i++) {
    if (keep[i] === 1)
      out.push(pts[i])
  }

  //Return statement
  return out
}


/**
 * Applies two-pass corner-preserving Laplacian smoothing to eliminate grid staircase edges,
 * followed by endpoint-preserving Ramer-Douglas-Peucker simplification.
 *
 * @param {[number, number][]} arg0_pts
 * @param {boolean} arg1_is_loop
 * @param {number} arg2_tol
 *
 * @returns {[number, number][]}
 */
function smoothAndSimplifyPolyline (
  arg0_pts: [number, number][],
  arg1_is_loop: boolean,
  arg2_tol: number
): [number, number][] {
  //Convert from parameters
  let is_loop = arg1_is_loop
  let pts = arg0_pts
  let tol = arg2_tol

  //Guard clauses
  if (pts.length <= 2)
    return pts

  //Function body
  let cur = pts
  if (is_loop) {
    let n = cur.length - 1
    if (n >= 8) {
      for (let pass = 0; pass < 2; pass++) {
        let next: [number, number][] = new Array(n + 1)
        for (let i = 0; i < n; i++) {
          let prev = cur[(i - 1 + n)%n]
          let mid = cur[i]
          let nxt = cur[(i + 1)%n]
          next[i] = [
            0.25*prev[0] + 0.5*mid[0] + 0.25*nxt[0],
            0.25*prev[1] + 0.5*mid[1] + 0.25*nxt[1],
          ]
        }
        next[n] = next[0]
        cur = next
      }
    }
    let simp = simplifyClosedLoopRdp(cur, tol)
    return roundCoords(simp)
  }

  if (cur.length >= 4) {
    for (let pass = 0; pass < 2; pass++) {
      let next: [number, number][] = new Array(cur.length)
      next[0] = cur[0]
      next[cur.length - 1] = cur[cur.length - 1]
      for (let i = 1; i < cur.length - 1; i++) {
        let prev = cur[i - 1]
        let mid = cur[i]
        let nxt = cur[i + 1]
        next[i] = [
          0.25*prev[0] + 0.5*mid[0] + 0.25*nxt[0],
          0.25*prev[1] + 0.5*mid[1] + 0.25*nxt[1],
        ]
      }
      cur = next
    }
  }

  let simplified = simplifyOpenPolylineRdp(cur, tol)

  //Return statement
  return roundCoords(simplified)
}


/**
 * Stitches open directed subregion arcs into simple closed rings using left-turn priority at junctions.
 *
 * @param {DirectedSubregionArc[]} arg0_directed_arcs
 *
 * @returns {Array<[number, number][]>}
 */
function stitchOpenArcsIntoRings (
  arg0_directed_arcs: DirectedSubregionArc[]
): Array<[number, number][]> {
  //Convert from parameters
  let directed_arcs = arg0_directed_arcs

  //Guard clauses
  if (directed_arcs.length === 0)
    return []

  //Declare local instance variables
  let by_start = new Map<number, number[]>()
  let rings: Array<[number, number][]> = []
  let used = new Uint8Array(directed_arcs.length)

  //Function body
  for (let i = 0; i < directed_arcs.length; i++) {
    let sv = directed_arcs[i].start_vid
    let list = by_start.get(sv)
    if (!list) {
      list = []
      by_start.set(sv, list)
    }
    list.push(i)
  }

  for (let i = 0; i < directed_arcs.length; i++) {
    if (used[i] === 1)
      continue

    let ring_pts: [number, number][] = []
    let cur_idx = i
    let start_vid = directed_arcs[i].start_vid

    for (let guard = 0; guard <= directed_arcs.length; guard++) {
      if (used[cur_idx] === 1)
        break
      used[cur_idx] = 1
      let d_arc = directed_arcs[cur_idx]
      let seg_pts = d_arc.forward ? d_arc.arc.points : d_arc.arc.points.slice().reverse()
      let copy_from = ring_pts.length > 0 ? 1 : 0
      for (let x = copy_from; x < seg_pts.length; x++)
        ring_pts.push(seg_pts[x])

      if (d_arc.end_vid === start_vid)
        break

      let candidates = by_start.get(d_arc.end_vid)
      if (!candidates || candidates.length === 0)
        break

      //Left-turn priority at saddle/junction vertices: (in_dir + 1)%4 -> in_dir -> (in_dir + 3)%4
      let in_dir = d_arc.last_dir
      let pref = [(in_dir + 1)%4, in_dir, (in_dir + 3)%4, (in_dir + 2)%4]
      let next_idx = -1
      for (let p = 0; p < pref.length && next_idx === -1; p++) {
        let want_dir = pref[p]
        for (let x = 0; x < candidates.length; x++) {
          let cand_i = candidates[x]
          if (used[cand_i] === 0 && directed_arcs[cand_i].first_dir === want_dir) {
            next_idx = cand_i
            break
          }
        }
      }

      if (next_idx === -1)
        break
      cur_idx = next_idx
    }

    if (ring_pts.length >= 4) {
      let first_pt = ring_pts[0]
      let last_pt = ring_pts[ring_pts.length - 1]
      if (first_pt[0] !== last_pt[0] || first_pt[1] !== last_pt[1])
        ring_pts.push([first_pt[0], first_pt[1]])
      rings.push(ring_pts)
    }
  }

  //Return statement
  return rings
}
