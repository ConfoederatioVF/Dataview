import { parentPort } from 'worker_threads'
import { computeGeometryBBox, cullAndSimplifyGeometry } from '../core/server/atlas_geometry_utils.ts'
import { sanitizePolygonGeometry } from '../core/framework/geopng/polygon_sanitizer.ts'

export interface WorkerFlatLod {
  bbox: [number, number, number, number]
  hilbert: number
  poly_ring_counts: Uint32Array
  ring_vert_counts: Uint32Array
  verts: Float32Array
}

export interface GeomWorkerJob {
  geoms: any[]
  job_id: number
  skerry_lod0: number
  skerry_lod1: number
  tol_lod0: number
  tol_lod1: number
  tol_lod2: number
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
 * Flattens a sanitized Polygon/MultiPolygon into Float32 vertices + typed ring/polygon counts,
 * optionally culling sub-pixel secondary islands/holes while always preserving each entity's largest ring.
 */
export function flattenSimplifiedGeometry (
  arg0_geom: any,
  arg1_skerry_tol_deg: number,
  arg2_fallback_bbox?: [number, number, number, number]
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

  let final_bbox: [number, number, number, number] = (g_min_x <= g_max_x && g_min_y <= g_max_y)
    ? [g_min_x, g_min_y, g_max_x, g_max_y]
    : (arg2_fallback_bbox || [-180, -90, 180, 90])
  let cx = ((final_bbox[0] + final_bbox[2]) * 0.5 + 180) / 360
  let cy = ((final_bbox[1] + final_bbox[3]) * 0.5 + 90) / 180

  return {
    bbox: final_bbox,
    hilbert: hilbertIndex2D(cx, cy),
    poly_ring_counts: new Uint32Array(poly_ring_counts),
    ring_vert_counts: new Uint32Array(ring_vert_counts),
    verts,
  }
}

if (parentPort) {
  parentPort.on('message', (arg0_job: GeomWorkerJob) => {
    let job = arg0_job
    let out: Array<{ bbox: [number, number, number, number]; l0: WorkerFlatLod; l1: WorkerFlatLod; l2: WorkerFlatLod }> = new Array(job.geoms.length)
    let transfers: ArrayBuffer[] = []

    for (let i = 0; i < job.geoms.length; i++) {
      let raw = job.geoms[i]
      let san = sanitizePolygonGeometry(raw)
      let bb = computeGeometryBBox(san)
      let g2 = cullAndSimplifyGeometry(san, job.tol_lod2)
      let g1 = cullAndSimplifyGeometry(g2, job.tol_lod1)
      let g0 = cullAndSimplifyGeometry(g1, job.tol_lod0)

      let l0 = flattenSimplifiedGeometry(g0, job.skerry_lod0, bb)
      let l1 = flattenSimplifiedGeometry(g1, job.skerry_lod1, bb)
      let l2 = flattenSimplifiedGeometry(g2, 0, bb)
      out[i] = { bbox: bb, l0, l1, l2 }

      transfers.push(
        l0.poly_ring_counts.buffer, l0.ring_vert_counts.buffer, l0.verts.buffer,
        l1.poly_ring_counts.buffer, l1.ring_vert_counts.buffer, l1.verts.buffer,
        l2.poly_ring_counts.buffer, l2.ring_vert_counts.buffer, l2.verts.buffer
      )
    }

    parentPort!.postMessage({ job_id: job.job_id, results: out }, transfers)
  })
}
