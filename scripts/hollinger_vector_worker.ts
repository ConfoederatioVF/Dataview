import crypto from 'crypto'
import fs from 'fs'
import { parentPort } from 'worker_threads'
import zlib from 'zlib'
import { encodeHollingerTileBlob } from '../core/framework/hollinger/dvhv_format.ts'
import {
  clipSimplePolygonToGrid,
  prepareCleanFeatureGroups,
  quantizeCoord,
  simplifyPolygonTopologyPreserving,
  triangulateSimplePieceStrict,
} from '../core/framework/hollinger/hollinger_topology_ops.ts'
import { computeRingBBox } from '../core/framework/geopng/polygon_sanitizer.ts'

let TPVW_AREA_FACTOR = 1.5

export let HOLLINGER_VECTOR_ALGO_SIG = 'tpvw_exactclip_v2'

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
  stats: Array<{
    fallbacks: number
    fill_tris: number
    fill_verts: number
    max_area_err: number
    stroke_segs: number
    tiles: number
  }>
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
 * Compiles a single GeoJSON feature collection (one Hollinger year) into spatially tiled,
 * topologically exact, pre-triangulated binary blobs across all configured LOD tiers.
 *
 * @param {any} arg0_geojson
 * @param {HollingerLodSpec[]} arg1_lods
 *
 * @returns {{ lod_tiles: CompiledTileOutput[][]; stats: HollingerWorkerYearResult['stats'] }}
 */
export function compileHollingerGeoJsonToLods (
  arg0_geojson: any,
  arg1_lods: HollingerLodSpec[]
): {
  lod_tiles: CompiledTileOutput[][]
  stats: HollingerWorkerYearResult['stats']
} {
  //Convert from parameters
  let features = Array.isArray(arg0_geojson?.features) ? arg0_geojson.features : []
  let lods = arg1_lods

  //Declare local instance variables
  let clean_groups = prepareCleanFeatureGroups(features)
  let lod_tiles: CompiledTileOutput[][] = new Array(lods.length)
  let stats: HollingerWorkerYearResult['stats'] = new Array(lods.length)

  //Function body
  for (let l = 0; l < lods.length; l++) {
    let spec = lods[l]
    let area_tol = spec.tol_deg > 0 ? spec.tol_deg*spec.tol_deg*TPVW_AREA_FACTOR : 0
    let cols = Math.round(360/spec.tile_deg)
    let inv_tile = 1/spec.tile_deg
    let rows = Math.round(180/spec.tile_deg)
    let stat_fallbacks = 0
    let stat_max_area_err = 0

    let fill_maps: [Map<number, TileFillAccum>, Map<number, TileFillAccum>] = [new Map(), new Map()]
    let stroke_maps: [Map<number, TileStrokeAccum>, Map<number, TileStrokeAccum>] = [new Map(), new Map()]

    for (let gi = 0; gi < clean_groups.length; gi++) {
      let group = clean_groups[gi]
      let fill_map = fill_maps[group.phase]
      let stroke_map = stroke_maps[group.phase]

      for (let p = 0; p < group.polys.length; p++) {
        let poly = group.polys[p]
        let outer = poly[0]
        if (!outer || outer.length < 4)
          continue

        if (spec.skerry_deg > 0) {
          let bb = computeRingBBox(outer)
          if (Math.max(bb[2] - bb[0], bb[3] - bb[1]) < spec.skerry_deg)
            continue
        }

        let kept_rings: number[][][] = [outer]
        for (let r = 1; r < poly.length; r++) {
          let hole = poly[r]
          if (!hole || hole.length < 4)
            continue
          if (spec.hole_deg > 0) {
            let hbb = computeRingBBox(hole)
            if (Math.max(hbb[2] - hbb[0], hbb[3] - hbb[1]) < spec.hole_deg)
              continue
          }
          kept_rings.push(hole)
        }

        let simp_poly = area_tol > 0
          ? simplifyPolygonTopologyPreserving(kept_rings, area_tol)
          : kept_rings
        if (simp_poly.length === 0 || simp_poly[0].length < 4)
          continue

        for (let r = 0; r < simp_poly.length; r++)
          appendClippedRingStrokes(simp_poly[r], spec.tile_deg, cols, rows, stroke_map)

        let pieces = clipSimplePolygonToGrid(simp_poly, spec.tile_deg)

        for (let k = 0; k < pieces.length; k++) {
          let pc = pieces[k]
          let ext_bb = computeRingBBox(pc[0])
          let tx = Math.max(0, Math.min(cols - 1, Math.floor(((ext_bb[0] + ext_bb[2])*0.5 + 180)*inv_tile)))
          let ty = Math.max(0, Math.min(rows - 1, Math.floor(((ext_bb[1] + ext_bb[3])*0.5 + 90)*inv_tile)))
          let tile_key = ty*cols + tx

          let tri_res = triangulateSimplePieceStrict(pc)
          if (tri_res.used_fallback)
            stat_fallbacks++
          if (tri_res.area_err > stat_max_area_err)
            stat_max_area_err = tri_res.area_err
          if (tri_res.chunks.length === 0)
            continue

          let acc = fill_map.get(tile_key)
          if (!acc) {
            acc = { indices: [], verts: [] }
            fill_map.set(tile_key, acc)
          }

          for (let c = 0; c < tri_res.chunks.length; c++) {
            let chunk = tri_res.chunks[c]
            let c_pos = chunk.pos
            let c_tris = chunk.tris
            let q_pos = new Float32Array(c_pos.length)
            for (let i = 0; i < c_pos.length; i++)
              q_pos[i] = quantizeCoord(c_pos[i])

            let v_base = acc.verts.length >>> 1
            let kept_tri_count = 0

            for (let t = 0; t < c_tris.length; t += 3) {
              let i0 = c_tris[t]
              let i1 = c_tris[t + 1]
              let i2 = c_tris[t + 2]
              let o_ax = c_pos[i0*2]
              let o_ay = c_pos[i0*2 + 1]
              let o_bx = c_pos[i1*2]
              let o_by = c_pos[i1*2 + 1]
              let o_cx = c_pos[i2*2]
              let o_cy = c_pos[i2*2 + 1]
              let o_cross = (o_bx - o_ax)*(o_cy - o_ay) - (o_cx - o_ax)*(o_by - o_ay)

              let ax = q_pos[i0*2]
              let ay = q_pos[i0*2 + 1]
              let bx = q_pos[i1*2]
              let by = q_pos[i1*2 + 1]
              let cx = q_pos[i2*2]
              let cy = q_pos[i2*2 + 1]
              let q_cross = (bx - ax)*(cy - ay) - (cx - ax)*(by - ay)

              if (Math.abs(q_cross) < 1e-13)
                continue
              if ((o_cross > 1e-12 && q_cross < 0) || (o_cross < -1e-12 && q_cross > 0))
                continue

              if (q_cross < 0)
                acc.indices.push(v_base + i0, v_base + i2, v_base + i1)
              else
                acc.indices.push(v_base + i0, v_base + i1, v_base + i2)
              kept_tri_count++
            }
            if (kept_tri_count > 0) {
              for (let i = 0; i < q_pos.length; i++)
                acc.verts.push(q_pos[i])
            }
          }
        }
      }
    }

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
      fallbacks: stat_fallbacks,
      fill_tris: stat_fill_tris,
      fill_verts: stat_fill_verts,
      max_area_err: Number(stat_max_area_err.toFixed(7)),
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
