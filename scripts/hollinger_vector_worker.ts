import crypto from 'crypto'
import fs from 'fs'
import { parentPort } from 'worker_threads'
import zlib from 'zlib'
import { cutPolygonByGrid, earcut as mathglEarcut } from '@math.gl/polygon'
import { DVSB_DELTA_SCALE } from '../core/framework/atlas/dvsb_format.ts'
import {
  DVHV_PHASE_GLACIER,
  DVHV_PHASE_LAND,
  encodeHollingerTileBlob,
} from '../core/framework/hollinger/dvhv_format.ts'
import {
  computeRingSignedArea,
  sanitizePolygonCoordinatesMulti,
} from '../core/framework/geopng/polygon_sanitizer.ts'

let INV_DELTA_SCALE = 1/DVSB_DELTA_SCALE

export interface HollingerLodSpec {
  hole_deg: number
  lod_idx: number
  skerry_deg: number
  tile_deg: number
  tol_deg: number
}

export interface CompiledTileOutput {
  blob: Uint8Array
  hash: string
  phase: number
  tx: number
  ty: number
}

export interface HollingerWorkerYearJob {
  file_path: string
  job_id: number
  lods: HollingerLodSpec[]
  year: number
}

export interface HollingerWorkerYearResult {
  job_id: number
  lod_tiles: CompiledTileOutput[][]
  stats: Array<{ fill_tris: number; fill_verts: number; stroke_segs: number; tiles: number }>
  year: number
}

interface TileFillAccum {
  indices: number[]
  verts: number[]
}

interface TileStrokeAccum {
  indices: number[]
  verts: number[]
}


/**
 * Clips a 2D line segment `(x0, y0) -> (x1, y1)` against an axis-aligned rectangle `[min_x, min_y, max_x, max_y]`
 * using exact Liang-Barsky parametric clipping, returning `[cx0, cy0, cx1, cy1]` or `null` if outside.
 *
 * @param {number} arg0_x0
 * @param {number} arg1_y0
 * @param {number} arg2_x1
 * @param {number} arg3_y1
 * @param {number} arg4_min_x
 * @param {number} arg5_min_y
 * @param {number} arg6_max_x
 * @param {number} arg7_max_y
 *
 * @returns {[number, number, number, number] | null}
 */
function clipSegmentToRect (
  arg0_x0: number,
  arg1_y0: number,
  arg2_x1: number,
  arg3_y1: number,
  arg4_min_x: number,
  arg5_min_y: number,
  arg6_max_x: number,
  arg7_max_y: number
): [number, number, number, number] | null {
  //Convert from parameters
  let max_x = arg6_max_x
  let max_y = arg7_max_y
  let min_x = arg4_min_x
  let min_y = arg5_min_y
  let x0 = arg0_x0
  let x1 = arg2_x1
  let y0 = arg1_y0
  let y1 = arg3_y1

  //Declare local instance variables
  let dx = x1 - x0
  let dy = y1 - y0
  let t0 = 0
  let t1 = 1

  //Function body
  let clipTest = (arg0_p: number, arg1_q: number): boolean => {
    if (arg0_p === 0)
      return arg1_q >= 0
    let r = arg1_q/arg0_p
    if (arg0_p < 0) {
      if (r > t1)
        return false
      if (r > t0)
        t0 = r
    } else {
      if (r < t0)
        return false
      if (r < t1)
        t1 = r
    }
    return true
  }

  if (
    !clipTest(-dx, x0 - min_x) ||
    !clipTest(dx, max_x - x0) ||
    !clipTest(-dy, y0 - min_y) ||
    !clipTest(dy, max_y - y0)
  )
    return null

  if (t1 - t0 < 1e-12)
    return null

  let cx0 = x0 + t0*dx
  let cy0 = y0 + t0*dy
  let cx1 = x0 + t1*dx
  let cy1 = y0 + t1*dy

  if (Math.abs(cx1 - cx0) < 1e-7 && Math.abs(cy1 - cy0) < 1e-7)
    return null

  //Return statement
  return [cx0, cy0, cx1, cy1]
}


/**
 * Computes signed area of a flat `[x0, y0, x1, y1, ...]` ring subarray `[arg1_start, arg2_end)`.
 *
 * @param {number[] | ArrayLike<number>} arg0_flat
 * @param {number} arg1_start
 * @param {number} arg2_end
 *
 * @returns {number}
 */
function computeFlatRingSignedArea (
  arg0_flat: number[] | ArrayLike<number>,
  arg1_start: number,
  arg2_end: number
): number {
  //Convert from parameters
  let end = arg2_end
  let flat = arg0_flat
  let start = arg1_start

  //Declare local instance variables
  let area2 = 0
  let n = (end - start) >>> 1

  //Guard clauses
  if (n < 3)
    return 0

  //Function body
  let px = flat[end - 2]
  let py = flat[end - 1]
  for (let i = start; i < end; i += 2) {
    let cx = flat[i]
    let cy = flat[i + 1]
    area2 += px*cy - cx*py
    px = cx
    py = cy
  }

  //Return statement
  return area2*0.5
}


/**
 * Evaluates triangulated signed and absolute area against expected polygon area to detect broken earcut bridges.
 *
 * @param {number[] | ArrayLike<number>} arg0_pos
 * @param {number[]} arg1_tris
 * @param {number} arg2_expected_abs_area
 *
 * @returns {boolean}
 */
function isTriangulationAreaValid (
  arg0_pos: number[] | ArrayLike<number>,
  arg1_tris: number[],
  arg2_expected_abs_area: number
): boolean {
  //Convert from parameters
  let expected = arg2_expected_abs_area
  let pos = arg0_pos
  let tris = arg1_tris

  //Guard clauses
  if (!tris || tris.length < 3 || expected <= 1e-12)
    return false

  //Declare local instance variables
  let abs_area = 0
  let signed_area = 0
  let tol = Math.max(1e-3, expected*0.015)

  //Function body
  for (let i = 0; i < tris.length; i += 3) {
    let i0 = tris[i]*2
    let i1 = tris[i + 1]*2
    let i2 = tris[i + 2]*2
    let a = 0.5*((pos[i1] - pos[i0])*(pos[i2 + 1] - pos[i0 + 1]) - (pos[i2] - pos[i0])*(pos[i1 + 1] - pos[i0 + 1]))
    signed_area += a
    abs_area += Math.abs(a)
  }

  //Return statement
  return (
    Math.abs(Math.abs(signed_area) - expected) <= tol &&
    Math.abs(abs_area - expected) <= tol
  )
}


/**
 * Quantises a coordinate onto the exact Float32 grid decoded from Int16 delta encoding.
 *
 * @param {number} arg0_val
 *
 * @returns {number}
 */
function quantizeCoord (arg0_val: number): number {
  //Return statement
  return Math.fround(Math.round(Math.fround(arg0_val)*DVSB_DELTA_SCALE)*INV_DELTA_SCALE)
}


/**
 * Simplifies a closed GeoJSON ring using deterministic lexicographical min/max-anchored iterative
 * Ramer-Douglas-Peucker so local edits in one region never shift simplified vertices in unchanged tiles.
 *
 * @param {number[][]} arg0_ring
 * @param {number} arg1_tol_deg
 *
 * @returns {number[][] | null}
 */
function simplifyClosedRingDP (arg0_ring: number[][], arg1_tol_deg: number): number[][] | null {
  //Convert from parameters
  let ring = arg0_ring
  let tol = arg1_tol_deg

  //Declare local instance variables
  let n = ring.length

  //Guard clauses
  if (n < 4)
    return null
  if (tol <= 0)
    return ring

  let is_closed = ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1]
  let m = is_closed ? n - 1 : n
  if (m < 3)
    return null

  //Anchor ring rotation on deterministic lexicographical min & max vertices so unrelated coastline edits keep identical DP splits
  let max_idx = 0
  let min_idx = 0
  let tol_sq = tol*tol

  //Function body
  for (let i = 1; i < m; i++) {
    let x = ring[i][0]
    let y = ring[i][1]
    if (x < ring[min_idx][0] || (x === ring[min_idx][0] && y < ring[min_idx][1]))
      min_idx = i
    if (x > ring[max_idx][0] || (x === ring[max_idx][0] && y > ring[max_idx][1]))
      max_idx = i
  }
  if (min_idx === max_idx)
    max_idx = (min_idx + (m >>> 1)) % m

  let rot: number[][] = new Array(m + 1)
  for (let i = 0; i < m; i++)
    rot[i] = ring[(min_idx + i) % m]
  rot[m] = rot[0]

  let split = (max_idx - min_idx + m) % m
  let keep = new Uint8Array(m + 1)
  keep[0] = 1
  keep[split] = 1
  keep[m] = 1
  let stack: number[] = [0, split, split, m]

  for (; stack.length > 0;) {
    let b = stack.pop()!
    let a = stack.pop()!
    if (b - a <= 1)
      continue
    let ax = rot[a][0]
    let ay = rot[a][1]
    let bx = rot[b][0]
    let by = rot[b][1]
    let dx = bx - ax
    let dy = by - ay
    let len_sq = dx*dx + dy*dy
    let best = -1
    let best_d = tol_sq

    for (let i = a + 1; i < b; i++) {
      let px = rot[i][0]
      let py = rot[i][1]
      let d: number
      if (len_sq === 0) {
        let ex = px - ax
        let ey = py - ay
        d = ex*ex + ey*ey
      } else {
        let t = ((px - ax)*dx + (py - ay)*dy)/len_sq
        if (t < 0) t = 0
        else if (t > 1) t = 1
        let cx = ax + t*dx
        let cy = ay + t*dy
        let ex = px - cx
        let ey = py - cy
        d = ex*ex + ey*ey
      }
      if (d > best_d) {
        best_d = d
        best = i
      }
    }

    if (best !== -1) {
      keep[best] = 1
      stack.push(a, best, best, b)
    }
  }

  let out: number[][] = []
  for (let i = 0; i < m; i++) {
    if (keep[i])
      out.push([quantizeCoord(rot[i][0]), quantizeCoord(rot[i][1])])
  }
  if (out.length < 3)
    return null
  out.push(out[0])

  //Return statement
  return out
}


/**
 * Extracts open nested rings `number[][][]` from a flat `cutPolygonByGrid` piece for sanitised fallback recovery.
 *
 * @param {number[] | ArrayLike<number>} arg0_pos
 * @param {number[] | null | undefined} arg1_hole_coord_offsets
 *
 * @returns {number[][][]}
 */
function unpackPieceToNestedRings (
  arg0_pos: number[] | ArrayLike<number>,
  arg1_hole_coord_offsets?: number[] | null
): number[][][] {
  //Convert from parameters
  let hole_offs = arg1_hole_coord_offsets || []
  let pos = arg0_pos

  //Declare local instance variables
  let bounds: number[] = [0, ...hole_offs, pos.length]
  let rings: number[][][] = []

  //Function body
  for (let i = 0; i < bounds.length - 1; i++) {
    let s = bounds[i]
    let e = bounds[i + 1]
    if (e - s < 6)
      continue
    let ring: number[][] = []
    for (let x = s; x < e; x += 2)
      ring.push([pos[x], pos[x + 1]])
    if (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])
      ring.push([ring[0][0], ring[0][1]])
    if (ring.length >= 4)
      rings.push(ring)
  }

  //Return statement
  return rings
}


/**
 * Triangulates a grid-clipped polygon piece with area validation and hole-filtering recovery when DP simplification
 * introduces a self-crossing hole bridge.
 *
 * @param {number[] | ArrayLike<number>} arg0_pos
 * @param {number[] | null | undefined} arg1_hole_coord_offsets
 *
 * @returns {Array<{ pos: number[] | ArrayLike<number>; tris: number[] }>}
 */
function triangulatePieceSafe (
  arg0_pos: number[] | ArrayLike<number>,
  arg1_hole_coord_offsets?: number[] | null
): Array<{ pos: number[] | ArrayLike<number>; tris: number[] }> {
  //Convert from parameters
  let hole_offs = arg1_hole_coord_offsets
  let pos = arg0_pos

  //Guard clauses
  if (!pos || pos.length < 6)
    return []

  //Declare local instance variables
  let has_holes = Boolean(hole_offs && hole_offs.length > 0)
  let hole_verts: number[] | undefined = has_holes ? hole_offs!.map((arg0_o) => arg0_o >>> 1) : undefined

  //Function body
  let ext_end = has_holes ? hole_offs![0] : pos.length
  let ext_area = Math.abs(computeFlatRingSignedArea(pos, 0, ext_end))
  let hole_area_sum = 0
  if (has_holes) {
    for (let i = 0; i < hole_offs!.length; i++) {
      let hs = hole_offs![i]
      let he = (i + 1 < hole_offs!.length) ? hole_offs![i + 1] : pos.length
      hole_area_sum += Math.abs(computeFlatRingSignedArea(pos, hs, he))
    }
  }
  let expected_abs = Math.max(0, ext_area - hole_area_sum)
  let tris = mathglEarcut(pos as any, hole_verts, 2)

  if (expected_abs <= 1e-10 || isTriangulationAreaValid(pos, tris, expected_abs)) {
    return tris && tris.length >= 3 ? [{ pos, tris }] : []
  }

  //Recovery path: sanitise rings & recover valid holes via divide-and-conquer
  let raw_rings = unpackPieceToNestedRings(pos, hole_offs)
  if (raw_rings.length === 0)
    return tris && tris.length >= 3 ? [{ pos, tris }] : []

  let clean_polys = sanitizePolygonCoordinatesMulti(raw_rings)
  let recovered: Array<{ pos: number[] | ArrayLike<number>; tris: number[] }> = []

  for (let i = 0; i < clean_polys.length; i++) {
    let cp = clean_polys[i]
    if (!cp || cp.length === 0)
      continue
    let flat: number[] = []
    let h_verts: number[] = []
    let p_ext_area = Math.abs(computeRingSignedArea(cp[0]))
    let p_hole_area = 0
    for (let r = 0; r < cp.length; r++) {
      let ring = cp[r]
      if (r > 0) {
        h_verts.push(flat.length >>> 1)
        p_hole_area += Math.abs(computeRingSignedArea(ring))
      }
      let vend = ring.length
      if (vend >= 2 && ring[0][0] === ring[vend - 1][0] && ring[0][1] === ring[vend - 1][1])
        vend--
      for (let v = 0; v < vend; v++)
        flat.push(ring[v][0], ring[v][1])
    }
    let c_tris = mathglEarcut(flat, h_verts.length > 0 ? h_verts : undefined, 2)
    let c_exp = Math.max(0, p_ext_area - p_hole_area)
    if (isTriangulationAreaValid(flat, c_tris, c_exp)) {
      recovered.push({ pos: flat, tris: c_tris })
      continue
    }

    //Exterior-only fallback + largest-hole recovery
    let ext_flat: number[] = []
    let ext_ring = cp[0]
    let e_end = ext_ring.length
    if (e_end >= 2 && ext_ring[0][0] === ext_ring[e_end - 1][0] && ext_ring[0][1] === ext_ring[e_end - 1][1])
      e_end--
    for (let v = 0; v < e_end; v++)
      ext_flat.push(ext_ring[v][0], ext_ring[v][1])
    let ext_tris = mathglEarcut(ext_flat, undefined, 2)
    if (ext_tris && ext_tris.length >= 3)
      recovered.push({ pos: ext_flat, tris: ext_tris })
  }

  //Return statement
  if (recovered.length > 0)
    return recovered
  return tris && tris.length >= 3 ? [{ pos, tris }] : []
}


/**
 * Clips a single ring's coastline segments onto every intersected tile box `[tx, ty]`
 * without emitting any artificial tile-boundary edges.
 *
 * @param {number[][]} arg0_ring
 * @param {number} arg1_tile_deg
 * @param {number} arg2_cols
 * @param {number} arg3_rows
 * @param {Map<number, TileStrokeAccum>} arg4_stroke_map
 *
 * @returns {void}
 */
function appendClippedRingStrokes (
  arg0_ring: number[][],
  arg1_tile_deg: number,
  arg2_cols: number,
  arg3_rows: number,
  arg4_stroke_map: Map<number, TileStrokeAccum>
): void {
  //Convert from parameters
  let cols = arg2_cols
  let inv_tile = 1/arg1_tile_deg
  let ring = arg0_ring
  let rows = arg3_rows
  let stroke_map = arg4_stroke_map
  let tile_deg = arg1_tile_deg

  //Guard clauses
  if (!ring || ring.length < 2)
    return

  //Function body
  let getTileStroke = (arg0_tx: number, arg1_ty: number): TileStrokeAccum => {
    let key = arg1_ty*cols + arg0_tx
    let hit = stroke_map.get(key)
    if (!hit) {
      hit = { indices: [], verts: [] }
      stroke_map.set(key, hit)
    }
    return hit
  }

  let pushSegToTile = (
    arg0_tx: number,
    arg1_ty: number,
    arg2_x0: number,
    arg3_y0: number,
    arg4_x1: number,
    arg5_y1: number
  ) => {
    let acc = getTileStroke(arg0_tx, arg1_ty)
    let v_arr = acc.verts
    let v_len = v_arr.length
    let i0: number
    //Reuse previous vertex when continuing an unbroken coastline chain inside the same tile
    if (v_len >= 2 && Math.abs(v_arr[v_len - 2] - arg2_x0) < 1e-6 && Math.abs(v_arr[v_len - 1] - arg3_y0) < 1e-6) {
      i0 = (v_len >>> 1) - 1
    } else {
      i0 = v_len >>> 1
      v_arr.push(arg2_x0, arg3_y0)
    }
    let i1 = v_arr.length >>> 1
    v_arr.push(arg4_x1, arg5_y1)
    acc.indices.push(i0, i1)
  }

  for (let i = 0; i < ring.length - 1; i++) {
    let x0 = ring[i][0]
    let y0 = ring[i][1]
    let x1 = ring[i + 1][0]
    let y1 = ring[i + 1][1]
    if (Math.abs(x1 - x0) < 1e-7 && Math.abs(y1 - y0) < 1e-7)
      continue
    //Skip antimeridian wrap jumps
    if (Math.abs(x1 - x0) > 180)
      continue

    let min_x = x0 < x1 ? x0 : x1
    let max_x = x0 > x1 ? x0 : x1
    let min_y = y0 < y1 ? y0 : y1
    let max_y = y0 > y1 ? y0 : y1

    let tx0 = Math.max(0, Math.min(cols - 1, Math.floor((min_x + 180)*inv_tile)))
    let tx1 = Math.max(0, Math.min(cols - 1, Math.floor((max_x + 180)*inv_tile)))
    let ty0 = Math.max(0, Math.min(rows - 1, Math.floor((min_y + 90)*inv_tile)))
    let ty1 = Math.max(0, Math.min(rows - 1, Math.floor((max_y + 90)*inv_tile)))

    if (tx0 === tx1 && ty0 === ty1) {
      pushSegToTile(tx0, ty0, x0, y0, x1, y1)
      continue
    }

    for (let ty = ty0; ty <= ty1; ty++) {
      let b_min_y = ty*tile_deg - 90
      let b_max_y = b_min_y + tile_deg
      for (let tx = tx0; tx <= tx1; tx++) {
        let b_min_x = tx*tile_deg - 180
        let b_max_x = b_min_x + tile_deg
        let clipped = clipSegmentToRect(x0, y0, x1, y1, b_min_x, b_min_y, b_max_x, b_max_y)
        if (clipped) {
          pushSegToTile(
            tx,
            ty,
            quantizeCoord(clipped[0]),
            quantizeCoord(clipped[1]),
            quantizeCoord(clipped[2]),
            quantizeCoord(clipped[3])
          )
        }
      }
    }
  }
}


/**
 * Compiles a single GeoJSON feature collection (one Hollinger year) into spatially tiled,
 * pre-triangulated binary blobs across all configured LOD tiers.
 *
 * @param {any} arg0_geojson
 * @param {HollingerLodSpec[]} arg1_lods
 *
 * @returns {{ lod_tiles: CompiledTileOutput[][]; stats: Array<{ fill_tris: number; fill_verts: number; stroke_segs: number; tiles: number }> }}
 */
export function compileHollingerGeoJsonToLods (
  arg0_geojson: any,
  arg1_lods: HollingerLodSpec[]
): {
  lod_tiles: CompiledTileOutput[][]
  stats: Array<{ fill_tris: number; fill_verts: number; stroke_segs: number; tiles: number }>
} {
  //Convert from parameters
  let features = Array.isArray(arg0_geojson?.features) ? arg0_geojson.features : []
  let lods = arg1_lods

  //Declare local instance variables
  let lod_tiles: CompiledTileOutput[][] = new Array(lods.length)
  let stats: Array<{ fill_tris: number; fill_verts: number; stroke_segs: number; tiles: number }> = new Array(lods.length)

  //Function body
  for (let l = 0; l < lods.length; l++) {
    let spec = lods[l]
    let cols = Math.round(360/spec.tile_deg)
    let inv_tile = 1/spec.tile_deg
    let rows = Math.round(180/spec.tile_deg)

    //Separate fill & stroke tile accumulators per phase (0 = land, 1 = glacier)
    let fill_maps: [Map<number, TileFillAccum>, Map<number, TileFillAccum>] = [new Map(), new Map()]
    let stroke_maps: [Map<number, TileStrokeAccum>, Map<number, TileStrokeAccum>] = [new Map(), new Map()]

    for (let fi = 0; fi < features.length; fi++) {
      let feat = features[fi]
      let geom = feat?.geometry
      if (!geom || !geom.coordinates)
        continue
      let phase = feat.properties?.phase === 'glacier' ? DVHV_PHASE_GLACIER : DVHV_PHASE_LAND
      let fill_map = fill_maps[phase]
      let stroke_map = stroke_maps[phase]
      let polys: any[] = geom.type === 'Polygon'
        ? [geom.coordinates]
        : (geom.type === 'MultiPolygon' ? geom.coordinates : [])

      for (let p = 0; p < polys.length; p++) {
        let poly = polys[p]
        let outer = poly?.[0]
        if (!Array.isArray(outer) || outer.length < 4)
          continue

        if (spec.skerry_deg > 0) {
          let mn_x = 180
          let mx_x = -180
          let mn_y = 90
          let mx_y = -90
          for (let v = 0; v < outer.length; v++) {
            let x = outer[v][0]
            let y = outer[v][1]
            if (x < mn_x) mn_x = x
            if (x > mx_x) mx_x = x
            if (y < mn_y) mn_y = y
            if (y > mx_y) mx_y = y
          }
          if (Math.max(mx_x - mn_x, mx_y - mn_y) < spec.skerry_deg)
            continue
        }

        let s_outer = spec.tol_deg > 0 ? simplifyClosedRingDP(outer, spec.tol_deg) : outer
        if (!s_outer || s_outer.length < 4)
          continue

        let flat: number[] = []
        let holes: number[] = []
        for (let v = 0; v < s_outer.length; v++)
          flat.push(quantizeCoord(s_outer[v][0]), quantizeCoord(s_outer[v][1]))

        appendClippedRingStrokes(s_outer, spec.tile_deg, cols, rows, stroke_map)

        for (let r = 1; r < poly.length; r++) {
          let hole = poly[r]
          if (!Array.isArray(hole) || hole.length < 4)
            continue
          if (spec.hole_deg > 0) {
            let h_mn_x = 180
            let h_mx_x = -180
            let h_mn_y = 90
            let h_mx_y = -90
            for (let v = 0; v < hole.length; v++) {
              let x = hole[v][0]
              let y = hole[v][1]
              if (x < h_mn_x) h_mn_x = x
              if (x > h_mx_x) h_mx_x = x
              if (y < h_mn_y) h_mn_y = y
              if (y > h_mx_y) h_mx_y = y
            }
            if (Math.max(h_mx_x - h_mn_x, h_mx_y - h_mn_y) < spec.hole_deg)
              continue
          }
          let s_hole = spec.tol_deg > 0 ? simplifyClosedRingDP(hole, spec.tol_deg) : hole
          if (!s_hole || s_hole.length < 4)
            continue
          holes.push(flat.length)
          for (let v = 0; v < s_hole.length; v++)
            flat.push(quantizeCoord(s_hole[v][0]), quantizeCoord(s_hole[v][1]))

          appendClippedRingStrokes(s_hole, spec.tile_deg, cols, rows, stroke_map)
        }

        let pieces = cutPolygonByGrid(flat, holes.length > 0 ? holes : null, {
          edgeTypes: false,
          gridResolution: spec.tile_deg,
          size: 2,
        })

        for (let k = 0; k < pieces.length; k++) {
          let pc = pieces[k]
          let pos = pc.positions
          if (!pos || pos.length < 6)
            continue

          let mn_x = 180
          let mx_x = -180
          let mn_y = 90
          let mx_y = -90
          for (let i = 0; i < pos.length; i += 2) {
            let x = pos[i]
            let y = pos[i + 1]
            if (x < mn_x) mn_x = x
            if (x > mx_x) mx_x = x
            if (y < mn_y) mn_y = y
            if (y > mx_y) mx_y = y
          }
          let tx = Math.max(0, Math.min(cols - 1, Math.floor(((mn_x + mx_x)*0.5 + 180)*inv_tile)))
          let ty = Math.max(0, Math.min(rows - 1, Math.floor(((mn_y + mx_y)*0.5 + 90)*inv_tile)))
          let tile_key = ty*cols + tx

          let tri_chunks = triangulatePieceSafe(pos, pc.holeIndices)
          if (tri_chunks.length === 0)
            continue

          let acc = fill_map.get(tile_key)
          if (!acc) {
            acc = { indices: [], verts: [] }
            fill_map.set(tile_key, acc)
          }

          for (let c = 0; c < tri_chunks.length; c++) {
            let chunk = tri_chunks[c]
            let c_pos = chunk.pos
            let c_tris = chunk.tris
            let v_base = acc.verts.length >>> 1
            let kept_tri_count = 0

            for (let t = 0; t < c_tris.length; t += 3) {
              let i0 = c_tris[t]
              let i1 = c_tris[t + 1]
              let i2 = c_tris[t + 2]
              let ax = c_pos[i0*2]
              let ay = c_pos[i0*2 + 1]
              let bx = c_pos[i1*2]
              let by = c_pos[i1*2 + 1]
              let cx = c_pos[i2*2]
              let cy = c_pos[i2*2 + 1]
              let cross = (bx - ax)*(cy - ay) - (cx - ax)*(by - ay)
              if (Math.abs(cross) < 1e-13)
                continue
              if (cross < 0)
                acc.indices.push(v_base + i0, v_base + i2, v_base + i1)
              else
                acc.indices.push(v_base + i0, v_base + i1, v_base + i2)
              kept_tri_count++
            }
            if (kept_tri_count > 0) {
              for (let i = 0; i < c_pos.length; i += 2)
                acc.verts.push(quantizeCoord(c_pos[i]), quantizeCoord(c_pos[i + 1]))
            }
          }
        }
      }
    }

    //Emit canonical sorted tile blobs (land phase 0 first, glacier phase 1 second, sorted by ty then tx)
    let out_tiles: CompiledTileOutput[] = []
    let stat_fill_tris = 0
    let stat_fill_verts = 0
    let stat_stroke_segs = 0

    for (let ph = 0; ph <= 1; ph++) {
      let f_map = fill_maps[ph]
      let s_map = stroke_maps[ph]
      let key_set = new Set<number>()
      for (let k of f_map.keys())
        key_set.add(k)
      for (let k of s_map.keys())
        key_set.add(k)

      let sorted_keys = Array.from(key_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
      for (let i = 0; i < sorted_keys.length; i++) {
        let tk = sorted_keys[i]
        let f_acc = f_map.get(tk)
        let s_acc = s_map.get(tk)
        let f_verts = f_acc ? new Float32Array(f_acc.verts) : new Float32Array(0)
        let f_idx = f_acc ? new Uint32Array(f_acc.indices) : new Uint32Array(0)
        let s_verts = s_acc ? new Float32Array(s_acc.verts) : new Float32Array(0)
        let s_idx = s_acc ? new Uint32Array(s_acc.indices) : new Uint32Array(0)
        if (f_idx.length === 0 && s_idx.length === 0)
          continue

        let blob = encodeHollingerTileBlob({
          fill_indices: f_idx,
          fill_positions: f_verts,
          stroke_indices: s_idx,
          stroke_positions: s_verts,
        })
        let hash = crypto.createHash('md5').update(blob).digest('hex').slice(0, 16)
        let ty = Math.floor(tk/cols)
        let tx = tk - ty*cols

        out_tiles.push({
          blob,
          hash,
          phase: ph,
          tx,
          ty,
        })
        stat_fill_verts += f_verts.length >>> 1
        stat_fill_tris += Math.floor(f_idx.length/3)
        stat_stroke_segs += s_idx.length >>> 1
      }
    }

    lod_tiles[l] = out_tiles
    stats[l] = {
      fill_tris: stat_fill_tris,
      fill_verts: stat_fill_verts,
      stroke_segs: stat_stroke_segs,
      tiles: out_tiles.length,
    }
  }

  //Return statement
  return { lod_tiles, stats }
}


if (parentPort) {
  parentPort.on('message', (arg0_job: HollingerWorkerYearJob) => {
    try {
      let gz = fs.readFileSync(arg0_job.file_path)
      let raw = zlib.gunzipSync(gz).toString('utf8')
      let geojson = JSON.parse(raw)
      let compiled = compileHollingerGeoJsonToLods(geojson, arg0_job.lods)
      let transferables: ArrayBuffer[] = []
      for (let l = 0; l < compiled.lod_tiles.length; l++) {
        let arr = compiled.lod_tiles[l]
        for (let i = 0; i < arr.length; i++)
          transferables.push(arr[i].blob.buffer as ArrayBuffer)
      }
      let res: HollingerWorkerYearResult = {
        job_id: arg0_job.job_id,
        lod_tiles: compiled.lod_tiles,
        stats: compiled.stats,
        year: arg0_job.year,
      }
      parentPort!.postMessage(res, transferables as any)
    } catch (arg0_err: any) {
      parentPort!.postMessage({
        error: arg0_err?.message || String(arg0_err),
        job_id: arg0_job.job_id,
        year: arg0_job.year,
      })
    }
  })
}
