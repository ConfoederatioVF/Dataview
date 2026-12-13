import { parentPort } from 'worker_threads'
import earcutRaw from 'earcut'
import { cutPolygonByGrid } from '@math.gl/polygon'
import { computeGeometryBBox, cullAndSimplifyGeometry } from '../core/server/atlas_geometry_utils.ts'
import { sanitizePolygonGeometry } from '../core/framework/geopng/polygon_sanitizer.ts'

let runEarcut: (arg0_data: number[] | ArrayLike<number>, arg1_holes?: number[] | null, arg2_dim?: number) => number[] =
  (earcutRaw as any)?.default || (earcutRaw as any)

let EMPTY_U32 = new Uint32Array(0)
let EMPTY_F32 = new Float32Array(0)

export interface WorkerFlatLod {
  bbox: [number, number, number, number]
  fill_poly_vert_counts: Uint32Array
  fill_verts: Float32Array
  hilbert: number
  poly_ring_counts: Uint32Array
  ring_vert_counts: Uint32Array
  tri_indices: Uint32Array
  verts: Float32Array
}

export interface GeomWorkerJob {
  geoms: any[]
  globe_subdivision_deg?: number
  job_id: number
  pretriangulate?: boolean
  skerry_lods: [number, number, number, number]
  tol_lods: [number, number, number, number]
}

/**
 * Computes 16-bit Hilbert curve index for normalised [0, 1] x [0, 1] coordinates.
 */
function hilbertIndex2D (arg0_nx: number, arg1_ny: number): number {
  let n = 65536
  let x = Math.max(0, Math.min(n - 1, Math.floor(arg0_nx * n)))
  let y = Math.max(0, Math.min(n - 1, Math.floor(arg1_ny * n)))
  let rx = 0
  let ry = 0
  let d = 0
  let s = n >> 1
  while (s > 0) {
    rx = (x & s) > 0 ? 1 : 0
    ry = (y & s) > 0 ? 1 : 0
    d += s * s * ((3 * rx) ^ ry)
    if (ry === 0) {
      if (rx === 1) {
        x = n - 1 - x
        y = n - 1 - y
      }
      let tmp = x
      x = y
      y = tmp
    }
    s >>= 1
  }
  return d
}

/**
 * Pre-triangulates kept polygon rings (after optional `cutPolygonByGrid` subdivision for Globe/EqualEarth curvature)
 * using `earcut`, returning packed stride-2 vertices, per-subpolygon vertex counts, and global triangle indices.
 */
function pretriangulatePolygons (
  arg0_polys: number[][][][],
  arg1_globe_sub_deg: number
): {
  fill_poly_vert_counts: Uint32Array
  fill_verts: Float32Array
  tri_indices: Uint32Array
} {
  let fill_poly_counts: number[] = []
  let fill_coords: number[] = []
  let tri_out: number[] = []
  let v_base = 0
  let sub_deg = arg1_globe_sub_deg

  let pushSubPoly = function (arg0_pos: ArrayLike<number>, arg1_v_holes: number[] | null): boolean {
    if (arg0_pos.length < 6)
      return false
    let tris = runEarcut(arg0_pos, arg1_v_holes && arg1_v_holes.length > 0 ? arg1_v_holes : undefined, 2)
    if (!tris || tris.length < 3)
      return false
    let sub_vc = arg0_pos.length >>> 1
    fill_poly_counts.push(sub_vc)
    for (let i = 0; i < arg0_pos.length; i++)
      fill_coords.push(arg0_pos[i])
    for (let i = 0; i < tris.length; i++)
      tri_out.push(tris[i] + v_base)
    v_base += sub_vc
    return true
  }

  for (let p = 0; p < arg0_polys.length; p++) {
    let rings = arg0_polys[p]
    if (!rings || rings.length === 0)
      continue
    let poly_flat: number[] = []
    let hole_scalars: number[] = []
    let hole_verts: number[] = []
    let p_min_x = 180
    let p_max_x = -180
    let p_min_y = 90
    let p_max_y = -90

    for (let r = 0; r < rings.length; r++) {
      let ring = rings[r]
      if (r > 0) {
        hole_scalars.push(poly_flat.length)
        hole_verts.push(poly_flat.length >>> 1)
      }
      for (let v = 0; v < ring.length; v++) {
        let px = ring[v][0]
        let py = ring[v][1]
        poly_flat.push(px, py)
        if (r === 0) {
          if (px < p_min_x) p_min_x = px
          if (px > p_max_x) p_max_x = px
          if (py < p_min_y) p_min_y = py
          if (py > p_max_y) p_max_y = py
        }
      }
    }

    let span = Math.max(p_max_x - p_min_x, p_max_y - p_min_y)
    if (sub_deg > 0 && span > sub_deg && (p_max_x - p_min_x) < 355) {
      let parts = cutPolygonByGrid(
        poly_flat,
        hole_scalars.length > 0 ? hole_scalars : null,
        { gridResolution: sub_deg, size: 2 }
      )
      let any_emitted = false
      if (Array.isArray(parts)) {
        for (let k = 0; k < parts.length; k++) {
          let sub = parts[k]
          if (!sub || !sub.positions)
            continue
          let v_holes = Array.isArray(sub.holeIndices)
            ? sub.holeIndices.map((arg0_h: number) => arg0_h >>> 1)
            : null
          if (pushSubPoly(sub.positions, v_holes))
            any_emitted = true
        }
      }
      if (any_emitted)
        continue
    }

    pushSubPoly(poly_flat, hole_verts)
  }

  return {
    fill_poly_vert_counts: new Uint32Array(fill_poly_counts),
    fill_verts: new Float32Array(fill_coords),
    tri_indices: new Uint32Array(tri_out),
  }
}

/**
 * Flattens a sanitized Polygon/MultiPolygon into Float32 vertices + typed ring/polygon counts,
 * optionally culling sub-pixel secondary islands/holes while always preserving each entity's largest ring,
 * and optionally generating pre-triangulated fill buffers.
 */
export function flattenSimplifiedGeometry (
  arg0_geom: any,
  arg1_skerry_tol_deg: number,
  arg2_fallback_bbox?: [number, number, number, number],
  arg3_pretriangulate?: boolean,
  arg4_globe_sub_deg: number = 10
): WorkerFlatLod {
  let g = arg0_geom
  let tol = arg1_skerry_tol_deg
  let polys_raw: any[] = g?.type === 'Polygon' ? [g.coordinates] : (g?.type === 'MultiPolygon' ? g.coordinates : [])
  let g_min_x = 180
  let g_min_y = 90
  let g_max_x = -180
  let g_max_y = -90

  let poly_spans: number[] = new Array(polys_raw.length)
  let best_poly_idx = 0
  let best_span = -1

  for (let p = 0; p < polys_raw.length; p++) {
    let outer = polys_raw[p]?.[0]
    let p_min_x = 180
    let p_min_y = 90
    let p_max_x = -180
    let p_max_y = -90
    if (Array.isArray(outer)) {
      for (let v = 0; v < outer.length; v++) {
        let px = outer[v][0]
        let py = outer[v][1]
        if (px < p_min_x) p_min_x = px
        if (px > p_max_x) p_max_x = px
        if (py < p_min_y) p_min_y = py
        if (py > p_max_y) p_max_y = py
      }
    }
    let span = Math.max(p_max_x - p_min_x, p_max_y - p_min_y)
    poly_spans[p] = span
    if (span > best_span) {
      best_span = span
      best_poly_idx = p
    }
    if (p_min_x < g_min_x) g_min_x = p_min_x
    if (p_min_y < g_min_y) g_min_y = p_min_y
    if (p_max_x > g_max_x) g_max_x = p_max_x
    if (p_max_y > g_max_y) g_max_y = p_max_y
  }

  let kept_polys: any[] = []
  for (let p = 0; p < polys_raw.length; p++) {
    if (tol > 0 && p !== best_poly_idx && poly_spans[p] < tol)
      continue
    kept_polys.push(polys_raw[p])
  }
  if (kept_polys.length === 0 && polys_raw.length > 0)
    kept_polys.push(polys_raw[best_poly_idx])

  let poly_ring_counts: number[] = []
  let ring_vert_counts: number[] = []
  let kept_rings_nested: number[][][][] = []
  let total_verts = 0

  for (let p = 0; p < kept_polys.length; p++) {
    let poly = kept_polys[p]
    let poly_out_rings: number[][][] = []
    for (let r = 0; r < poly.length; r++) {
      let ring = poly[r]
      if (!Array.isArray(ring) || ring.length < 3)
        continue
      if (r > 0 && tol > 0) {
        let r_min_x = 180
        let r_min_y = 90
        let r_max_x = -180
        let r_max_y = -90
        for (let v = 0; v < ring.length; v++) {
          let px = ring[v][0]
          let py = ring[v][1]
          if (px < r_min_x) r_min_x = px
          if (px > r_max_x) r_max_x = px
          if (py < r_min_y) r_min_y = py
          if (py > r_max_y) r_max_y = py
        }
        if (Math.max(r_max_x - r_min_x, r_max_y - r_min_y) < tol)
          continue
      }
      poly_out_rings.push(ring)
      ring_vert_counts.push(ring.length)
      total_verts += ring.length
    }
    if (poly_out_rings.length > 0) {
      poly_ring_counts.push(poly_out_rings.length)
      kept_rings_nested.push(poly_out_rings)
    }
  }

  let verts = new Float32Array(total_verts * 2)
  let off = 0
  for (let p = 0; p < kept_rings_nested.length; p++) {
    let rings = kept_rings_nested[p]
    for (let r = 0; r < rings.length; r++) {
      let ring = rings[r]
      for (let v = 0; v < ring.length; v++) {
        verts[off++] = ring[v][0]
        verts[off++] = ring[v][1]
      }
    }
  }

  let pretri = arg3_pretriangulate
    ? pretriangulatePolygons(kept_rings_nested, arg4_globe_sub_deg)
    : { fill_poly_vert_counts: EMPTY_U32, fill_verts: EMPTY_F32, tri_indices: EMPTY_U32 }

  let final_bbox: [number, number, number, number] = (g_min_x <= g_max_x && g_min_y <= g_max_y)
    ? [g_min_x, g_min_y, g_max_x, g_max_y]
    : (arg2_fallback_bbox || [-180, -90, 180, 90])
  let cx = ((final_bbox[0] + final_bbox[2]) * 0.5 + 180) / 360
  let cy = ((final_bbox[1] + final_bbox[3]) * 0.5 + 90) / 180

  return {
    bbox: final_bbox,
    fill_poly_vert_counts: pretri.fill_poly_vert_counts,
    fill_verts: pretri.fill_verts,
    hilbert: hilbertIndex2D(cx, cy),
    poly_ring_counts: new Uint32Array(poly_ring_counts),
    ring_vert_counts: new Uint32Array(ring_vert_counts),
    tri_indices: pretri.tri_indices,
    verts,
  }
}

if (parentPort) {
  parentPort.on('message', (arg0_job: GeomWorkerJob) => {
    let job = arg0_job
    let pretri = Boolean(job.pretriangulate)
    let globe_sub_deg = job.globe_subdivision_deg ?? 10
    let [t0, t1, t2, t3] = job.tol_lods
    let [s0, s1, s2, s3] = job.skerry_lods
    let out: Array<{
      bbox: [number, number, number, number]
      l0: WorkerFlatLod
      l1: WorkerFlatLod
      l2: WorkerFlatLod
      l3: WorkerFlatLod
    }> = new Array(job.geoms.length)
    let transfer_set = new Set<ArrayBuffer>()
    let addPackTransfers = (arg0_p: WorkerFlatLod) => {
      transfer_set.add(arg0_p.poly_ring_counts.buffer)
      transfer_set.add(arg0_p.ring_vert_counts.buffer)
      transfer_set.add(arg0_p.verts.buffer)
      if (pretri) {
        transfer_set.add(arg0_p.fill_poly_vert_counts.buffer)
        transfer_set.add(arg0_p.fill_verts.buffer)
        transfer_set.add(arg0_p.tri_indices.buffer)
      }
    }

    for (let i = 0; i < job.geoms.length; i++) {
      let raw = job.geoms[i]
      let san = sanitizePolygonGeometry(raw)
      let bb = computeGeometryBBox(san)
      let g3 = cullAndSimplifyGeometry(san, t3)
      let g2 = cullAndSimplifyGeometry(g3, t2)
      let g1 = cullAndSimplifyGeometry(g2, t1)
      let g0 = cullAndSimplifyGeometry(g1, t0)

      let l0 = flattenSimplifiedGeometry(g0, s0, bb, pretri, globe_sub_deg)
      let l1 = flattenSimplifiedGeometry(g1, s1, bb, pretri, globe_sub_deg)
      let l2 = flattenSimplifiedGeometry(g2, s2, bb, pretri, globe_sub_deg)
      let l3 = flattenSimplifiedGeometry(g3, s3, bb, pretri, globe_sub_deg)
      out[i] = { bbox: bb, l0, l1, l2, l3 }

      addPackTransfers(l0)
      addPackTransfers(l1)
      addPackTransfers(l2)
      addPackTransfers(l3)
    }

    parentPort!.postMessage({ job_id: job.job_id, results: out }, Array.from(transfer_set))
  })
}
