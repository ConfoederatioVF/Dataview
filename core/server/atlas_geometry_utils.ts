import {
  computeRingBBox,
  computeRingSignedArea,
  doBBoxesOverlap,
  findRingPairIntersections,
  findRingSelfIntersections,
  isPointInPolygonRing,
  sanitizePolygonCoordinatesMulti,
  sanitizePolygonGeometry,
} from '../framework/geopng/polygon_sanitizer.ts'

let MAX_TOPOLOGY_REPAIR_PASSES = 12
let SEG_TOUCH_PAD = 1e-9


/**
 * Computes a 2D bounding box `[minLng, minLat, maxLng, maxLat]` for a GeoJSON geometry.
 *
 * @param {any} arg0_geometry
 *
 * @returns {[number, number, number, number]}
 */
export let computeGeometryBBox = function (arg0_geometry: any): [number, number, number, number] {
  //Convert from parameters
  let geometry = arg0_geometry

  //Declare local instance variables
  let max_x = -Infinity
  let max_y = -Infinity
  let min_x = Infinity
  let min_y = Infinity
  let scan_coords: (arg0_coords: any) => void

  //Function body
  scan_coords = function (arg0_coords: any) {
    let coords = arg0_coords
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      let x = coords[0]
      let y = coords[1]
      if (x < min_x)
        min_x = x
      if (x > max_x)
        max_x = x
      if (y < min_y)
        min_y = y
      if (y > max_y)
        max_y = y
      return
    }
    for (let i = 0; i < coords.length; i++)
      scan_coords(coords[i])
  }

  if (geometry && geometry.coordinates)
    scan_coords(geometry.coordinates)

  //Return statement
  return [
    min_x === Infinity ? -180 : min_x,
    min_y === Infinity ? -90 : min_y,
    max_x === -Infinity ? 180 : max_x,
    max_y === -Infinity ? 90 : max_y,
  ]
}


/**
 * Computes the bounding box of original ring vertices across inclusive index range `[arg1_start, arg2_end]`.
 *
 * @param {number[][]} arg0_ring
 * @param {number} arg1_start
 * @param {number} arg2_end
 *
 * @returns {[number, number, number, number]}
 */
function computeSubchainBBox (
  arg0_ring: number[][],
  arg1_start: number,
  arg2_end: number
): [number, number, number, number] {
  //Convert from parameters
  let end = arg2_end
  let ring = arg0_ring
  let start = arg1_start

  //Declare local instance variables
  let max_x = -Infinity
  let max_y = -Infinity
  let min_x = Infinity
  let min_y = Infinity

  //Function body
  for (let i = start; i <= end; i++) {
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
 * Culls redundant vertices in GeoJSON Polygon and MultiPolygon geometries using topology-preserving
 * Ramer-Douglas-Peucker simplification that prevents self-intersections, hole crossings, and inversions.
 *
 * @param {any} arg0_geometry
 * @param {number} [arg1_tolerance=0.01]
 * @param {boolean} [arg2_assume_clean=false]
 *
 * @returns {any}
 */
export let cullAndSimplifyGeometry = function (
  arg0_geometry: any,
  arg1_tolerance: number = 0.01,
  arg2_assume_clean: boolean = false
): any {
  //Convert from parameters
  let assume_clean = arg2_assume_clean
  let geometry = arg0_geometry
  let tol = arg1_tolerance

  //Declare local instance variables
  let out_polys: number[][][][] = []
  let simplified_list: number[][][][]
  let type: string

  //Guard clauses
  if (!geometry || !geometry.coordinates || !geometry.type)
    return geometry

  //Function body
  type = geometry.type

  if (type === 'Polygon') {
    simplified_list = simplifyPolygonTopologySafe(geometry.coordinates, tol, assume_clean)
    if (simplified_list.length === 0)
      return sanitizePolygonGeometry(geometry)
    if (simplified_list.length === 1) {
      //Return statement
      return {
        ...geometry,
        coordinates: simplified_list[0],
      }
    }

    //Return statement
    return {
      ...geometry,
      coordinates: simplified_list,
      type: 'MultiPolygon',
    }
  }

  if (type === 'MultiPolygon') {
    for (let i = 0; i < geometry.coordinates.length; i++) {
      simplified_list = simplifyPolygonTopologySafe(geometry.coordinates[i], tol, assume_clean)
      for (let x = 0; x < simplified_list.length; x++)
        out_polys.push(simplified_list[x])
    }

    if (out_polys.length === 0)
      return sanitizePolygonGeometry(geometry)

    //Return statement
    return {
      ...geometry,
      coordinates: out_polys,
    }
  }

  //Return statement
  return sanitizePolygonGeometry(geometry)
}


/**
 * Marks a segment index (or its immediate splittable neighbours when already atomic) in a split set.
 *
 * @param {number[]} arg0_indices
 * @param {number} arg1_seg_idx
 * @param {Set<number>} arg2_split_set
 *
 * @returns {boolean}
 */
function markSplittableSegment (
  arg0_indices: number[],
  arg1_seg_idx: number,
  arg2_split_set: Set<number>
): boolean {
  //Convert from parameters
  let indices = arg0_indices
  let seg_idx = arg1_seg_idx
  let split_set = arg2_split_set

  //Declare local instance variables
  let n_segs = indices.length - 1

  //Guard clauses
  if (seg_idx < 0 || seg_idx >= n_segs)
    return false

  //Function body
  if (indices[seg_idx + 1] - indices[seg_idx] > 1) {
    split_set.add(seg_idx)
    return true
  }

  //Return statement
  return false
}


/**
 * Selects the original vertex index strictly between `arg1_first` and `arg2_last` with the
 * largest squared perpendicular distance to segment `(arg0_points[first], arg0_points[last])`.
 *
 * @param {number[][]} arg0_points
 * @param {number} arg1_first
 * @param {number} arg2_last
 *
 * @returns {number}
 */
function pickFurthestVertexIndex (arg0_points: number[][], arg1_first: number, arg2_last: number): number {
  //Convert from parameters
  let first = arg1_first
  let last = arg2_last
  let points = arg0_points

  //Declare local instance variables
  let best_idx = (first + last) >> 1
  let dx = points[last][0] - points[first][0]
  let dy = points[last][1] - points[first][1]
  let len_sq = dx*dx + dy*dy
  let max_sq = -1
  let p1_x = points[first][0]
  let p1_y = points[first][1]

  //Function body
  for (let i = first + 1; i < last; i++) {
    let px = points[i][0]
    let py = points[i][1]
    let proj_x: number
    let proj_y: number
    if (len_sq > 0) {
      let t = Math.max(0, Math.min(1, ((px - p1_x)*dx + (py - p1_y)*dy)/len_sq))
      proj_x = p1_x + t*dx
      proj_y = p1_y + t*dy
    } else {
      proj_x = p1_x
      proj_y = p1_y
    }
    let sq_d = (px - proj_x)*(px - proj_x) + (py - proj_y)*(py - proj_y)
    if (sq_d > max_sq) {
      max_sq = sq_d
      best_idx = i
    }
  }

  //Return statement
  return best_idx
}


/**
 * Simplifies a single polygon `[exterior, ...holes]` while preserving planar topology:
 * iteratively subdivides any simplified chord that causes self-intersection, hole-exterior
 * crossing, hole-exterior escape, hole-hole overlap, or ring inversion.
 *
 * @param {number[][][]} arg0_poly
 * @param {number} arg1_tolerance
 *
 * @returns {number[][][][]}
 */
function simplifyPolygonTopologySafe (
  arg0_poly: number[][][],
  arg1_tolerance: number,
  arg2_assume_clean: boolean = false
): number[][][][] {
  //Convert from parameters
  let assume_clean = arg2_assume_clean
  let poly = arg0_poly
  let tol = arg1_tolerance

  //Declare local instance variables
  let clean_polys: number[][][][]
  let results: number[][][][] = []

  //Guard clauses
  if (!poly || !Array.isArray(poly) || poly.length === 0)
    return results

  //Function body
  clean_polys = assume_clean ? [poly] : sanitizePolygonCoordinatesMulti(poly)
  if (clean_polys.length === 0)
    return results

  for (let p = 0; p < clean_polys.length; p++) {
    let orig_rings = clean_polys[p]
    let ring_cnt = orig_rings.length
    let kept_indices: number[][] = new Array(ring_cnt)
    let pass_verified_clean = false

    let any_ring_changed = false
    for (let r = 0; r < ring_cnt; r++) {
      kept_indices[r] = simplifyRingToIndices(orig_rings[r], tol)
      if (kept_indices[r].length < orig_rings[r].length)
        any_ring_changed = true
    }

    //If caller already validated topology and RDP removed zero vertices, skip redundant verification
    if (assume_clean && !any_ring_changed) {
      results.push(orig_rings)
      continue
    }

    //Iteratively verify topology and locally refine only offending simplified chords
    for (let pass = 0; pass < MAX_TOPOLOGY_REPAIR_PASSES; pass++) {
      let cand_bboxes: Array<[number, number, number, number]> = new Array(ring_cnt)
      let cand_rings: number[][][] = new Array(ring_cnt)
      let had_defect = false
      let split_sets: Set<number>[] = new Array(ring_cnt)

      for (let r = 0; r < ring_cnt; r++) {
        let orig = orig_rings[r]
        let idx_arr = kept_indices[r]
        let built: number[][] = new Array(idx_arr.length)
        for (let i = 0; i < idx_arr.length; i++)
          built[i] = orig[idx_arr[i]]
        cand_rings[r] = built
        cand_bboxes[r] = computeRingBBox(built)
        split_sets[r] = new Set<number>()
      }

      //1. Verify ring area sign preservation and self-intersection freedom
      for (let r = 0; r < ring_cnt; r++) {
        let cand = cand_rings[r]
        let idx_arr = kept_indices[r]
        let sa = computeRingSignedArea(cand)
        let bad_winding = (r === 0 && sa <= 1e-12) || (r > 0 && sa >= -1e-12)
        if (bad_winding) {
          had_defect = true
          for (let s = 0; s < idx_arr.length - 1; s++)
            markSplittableSegment(idx_arr, s, split_sets[r])
          continue
        }

        let self_hits = findRingSelfIntersections(cand, 64)
        if (self_hits.length > 0)
          had_defect = true
        for (let i = 0; i < self_hits.length; i++) {
          let hit = self_hits[i]
          let m_i = markSplittableSegment(idx_arr, hit.i, split_sets[r])
          let m_j = markSplittableSegment(idx_arr, hit.j, split_sets[r])
          if (!m_i && !m_j) {
            let n_segs = idx_arr.length - 1
            markSplittableSegment(idx_arr, (hit.i - 1 + n_segs)%n_segs, split_sets[r])
            markSplittableSegment(idx_arr, (hit.i + 1)%n_segs, split_sets[r])
            markSplittableSegment(idx_arr, (hit.j - 1 + n_segs)%n_segs, split_sets[r])
            markSplittableSegment(idx_arr, (hit.j + 1)%n_segs, split_sets[r])
          }
        }
      }

      //2. Verify every hole stays strictly inside the simplified exterior without crossing
      let ext_ring = cand_rings[0]
      let ext_idx = kept_indices[0]
      for (let h = 1; h < ring_cnt; h++) {
        let hole_ring = cand_rings[h]
        let hole_idx = kept_indices[h]
        let pair_hits = findRingPairIntersections(hole_ring, ext_ring, 64, false)

        if (pair_hits.length > 0) {
          had_defect = true
          for (let i = 0; i < pair_hits.length; i++) {
            let hit = pair_hits[i]
            let m_h = markSplittableSegment(hole_idx, hit.i, split_sets[h])
            let m_e = markSplittableSegment(ext_idx, hit.j, split_sets[0])
            if (!m_h && !m_e) {
              let hn = hole_idx.length - 1
              let en = ext_idx.length - 1
              markSplittableSegment(hole_idx, (hit.i - 1 + hn)%hn, split_sets[h])
              markSplittableSegment(hole_idx, (hit.i + 1)%hn, split_sets[h])
              markSplittableSegment(ext_idx, (hit.j - 1 + en)%en, split_sets[0])
              markSplittableSegment(ext_idx, (hit.j + 1)%en, split_sets[0])
            }
          }
          continue
        }

        //Verify hole did not escape exterior via an exterior chord jumping completely past it
        let mid_pt: [number, number] = [
          (hole_ring[0][0] + hole_ring[1][0])*0.5,
          (hole_ring[0][1] + hole_ring[1][1])*0.5,
        ]
        if (!isPointInPolygonRing(mid_pt, ext_ring)) {
          had_defect = true
          let h_bb = cand_bboxes[h]
          for (let s = 0; s < ext_idx.length - 1; s++) {
            if (ext_idx[s + 1] - ext_idx[s] <= 1)
              continue
            let sub_bb = computeSubchainBBox(orig_rings[0], ext_idx[s], ext_idx[s + 1])
            if (doBBoxesOverlap(sub_bb, h_bb, SEG_TOUCH_PAD))
              split_sets[0].add(s)
          }
          for (let s = 0; s < hole_idx.length - 1; s++)
            markSplittableSegment(hole_idx, s, split_sets[h])
        }
      }

      //3. Verify holes remain pairwise disjoint and non-nested
      for (let h1 = 1; h1 < ring_cnt; h1++) {
        let r1 = cand_rings[h1]
        let bb1 = cand_bboxes[h1]
        let idx1 = kept_indices[h1]
        let mid1: [number, number] = [(r1[0][0] + r1[1][0])*0.5, (r1[0][1] + r1[1][1])*0.5]

        for (let h2 = h1 + 1; h2 < ring_cnt; h2++) {
          let bb2 = cand_bboxes[h2]
          if (!doBBoxesOverlap(bb1, bb2, SEG_TOUCH_PAD))
            continue
          let r2 = cand_rings[h2]
          let idx2 = kept_indices[h2]
          let hh_hits = findRingPairIntersections(r1, r2, 32, false)
          if (hh_hits.length > 0) {
            had_defect = true
            for (let i = 0; i < hh_hits.length; i++) {
              markSplittableSegment(idx1, hh_hits[i].i, split_sets[h1])
              markSplittableSegment(idx2, hh_hits[i].j, split_sets[h2])
            }
            continue
          }

          let mid2: [number, number] = [(r2[0][0] + r2[1][0])*0.5, (r2[0][1] + r2[1][1])*0.5]
          if (isPointInPolygonRing(mid1, r2) || isPointInPolygonRing(mid2, r1)) {
            had_defect = true
            for (let s = 0; s < idx1.length - 1; s++) {
              if (idx1[s + 1] - idx1[s] > 1 && doBBoxesOverlap(computeSubchainBBox(orig_rings[h1], idx1[s], idx1[s + 1]), bb2, SEG_TOUCH_PAD))
                split_sets[h1].add(s)
            }
            for (let s = 0; s < idx2.length - 1; s++) {
              if (idx2[s + 1] - idx2[s] > 1 && doBBoxesOverlap(computeSubchainBBox(orig_rings[h2], idx2[s], idx2[s + 1]), bb1, SEG_TOUCH_PAD))
                split_sets[h2].add(s)
            }
          }
        }
      }

      if (!had_defect) {
        pass_verified_clean = true
        results.push(cand_rings)
        break
      }

      //Subdivide all marked segments across rings
      let any_inserted = false
      for (let r = 0; r < ring_cnt; r++) {
        let segs = split_sets[r]
        if (segs.size === 0)
          continue
        let orig = orig_rings[r]
        let old_idx = kept_indices[r]
        let next_idx: number[] = [old_idx[0]]
        for (let s = 0; s < old_idx.length - 1; s++) {
          let a = old_idx[s]
          let b = old_idx[s + 1]
          if (segs.has(s) && b - a > 1) {
            let split_at = pickFurthestVertexIndex(orig, a, b)
            if (split_at > a && split_at < b) {
              next_idx.push(split_at)
              any_inserted = true
            }
          }
          next_idx.push(b)
        }
        kept_indices[r] = next_idx
      }

      if (!any_inserted)
        break
    }

    if (pass_verified_clean)
      continue

    //Fallback final sanitisation when pass cap or atomic crossing prevented full repair
    let final_raw: number[][][] = new Array(ring_cnt)
    for (let r = 0; r < ring_cnt; r++) {
      let orig = orig_rings[r]
      let idx_arr = kept_indices[r]
      let built: number[][] = new Array(idx_arr.length)
      for (let i = 0; i < idx_arr.length; i++)
        built[i] = orig[idx_arr[i]]
      final_raw[r] = built
    }

    let verified = sanitizePolygonCoordinatesMulti(final_raw)
    for (let i = 0; i < verified.length; i++)
      results.push(verified[i])
  }

  //Return statement
  return results
}


/**
 * Recursively collects kept vertex indices for Ramer-Douglas-Peucker simplification.
 *
 * @param {number[][]} arg0_points
 * @param {number} arg1_first
 * @param {number} arg2_last
 * @param {number} arg3_sq_tol
 * @param {number[]} arg4_out_indices
 *
 * @returns {void}
 */
function simplifyRDPIndicesStep (
  arg0_points: number[][],
  arg1_first: number,
  arg2_last: number,
  arg3_sq_tol: number,
  arg4_out_indices: number[]
): void {
  //Convert from parameters
  let first = arg1_first
  let last = arg2_last
  let out_indices = arg4_out_indices
  let points = arg0_points
  let sq_tol = arg3_sq_tol

  //Declare local instance variables
  let dx = points[last][0] - points[first][0]
  let dy = points[last][1] - points[first][1]
  let index = -1
  let len_sq = dx*dx + dy*dy
  let max_sq_dist = sq_tol
  let p1_x = points[first][0]
  let p1_y = points[first][1]

  //Function body
  for (let i = first + 1; i < last; i++) {
    let px = points[i][0]
    let py = points[i][1]
    let proj_x: number
    let proj_y: number
    if (len_sq > 0) {
      let t = Math.max(0, Math.min(1, ((px - p1_x)*dx + (py - p1_y)*dy)/len_sq))
      proj_x = p1_x + t*dx
      proj_y = p1_y + t*dy
    } else {
      proj_x = p1_x
      proj_y = p1_y
    }
    let sq_d = (px - proj_x)*(px - proj_x) + (py - proj_y)*(py - proj_y)
    if (sq_d > max_sq_dist) {
      index = i
      max_sq_dist = sq_d
    }
  }

  if (index !== -1) {
    if (index - first > 1)
      simplifyRDPIndicesStep(points, first, index, sq_tol, out_indices)
    out_indices.push(index)
    if (last - index > 1)
      simplifyRDPIndicesStep(points, index, last, sq_tol, out_indices)
  }
}


/**
 * Simplifies a closed coordinate ring using Ramer-Douglas-Peucker and returns the sorted indices
 * of kept vertices in `arg0_ring`.
 *
 * @param {number[][]} arg0_ring
 * @param {number} arg1_tolerance
 *
 * @returns {number[]}
 */
function simplifyRingToIndices (arg0_ring: number[][], arg1_tolerance: number): number[] {
  //Convert from parameters
  let ring = arg0_ring
  let tol = arg1_tolerance

  //Declare local instance variables
  let all_indices: number[]
  let far_idx = -1
  let last_idx: number
  let max_d = -1
  let out_indices: number[]
  let p0: number[]
  let sq_tol: number

  //Guard clauses
  if (!ring || ring.length <= 4 || tol <= 0) {
    all_indices = new Array(ring ? ring.length : 0)
    for (let i = 0; i < all_indices.length; i++)
      all_indices[i] = i
    return all_indices
  }

  //Function body
  last_idx = ring.length - 1
  p0 = ring[0]
  for (let i = 1; i < last_idx; i++) {
    let dx = ring[i][0] - p0[0]
    let dy = ring[i][1] - p0[1]
    let d = dx*dx + dy*dy
    if (d > max_d) {
      max_d = d
      far_idx = i
    }
  }

  if (far_idx <= 0 || far_idx >= last_idx) {
    all_indices = new Array(ring.length)
    for (let i = 0; i < ring.length; i++)
      all_indices[i] = i
    return all_indices
  }

  sq_tol = tol*tol
  out_indices = [0]
  if (far_idx > 1)
    simplifyRDPIndicesStep(ring, 0, far_idx, sq_tol, out_indices)
  out_indices.push(far_idx)
  if (last_idx - far_idx > 1)
    simplifyRDPIndicesStep(ring, far_idx, last_idx, sq_tol, out_indices)
  out_indices.push(last_idx)

  if (out_indices.length < 4) {
    all_indices = new Array(ring.length)
    for (let i = 0; i < ring.length; i++)
      all_indices[i] = i
    return all_indices
  }

  //Return statement
  return out_indices
}
