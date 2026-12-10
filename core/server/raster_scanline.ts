import { getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import { getDemographicsScalingConfig } from './raster_cube_service.ts'

export interface ScanlineSpan {
  c_end: number
  c_start: number
  row: number
}

export let RASTER_HEIGHT = 1080
export let RASTER_WIDTH = 1920

let scratch_active_cap = 512
let scratch_active_edges = new Int32Array(scratch_active_cap)
let scratch_edge_cap = 4096
let scratch_edge_next = new Int32Array(scratch_edge_cap)
let scratch_edge_r1 = new Int32Array(scratch_edge_cap)
let scratch_edge_slope = new Float64Array(scratch_edge_cap)
let scratch_edge_x1 = new Float64Array(scratch_edge_cap)
let scratch_edge_y1 = new Float64Array(scratch_edge_cap)
let scratch_out_cap = 4096
let scratch_out = new Int32Array(scratch_out_cap*3)
let scratch_row_head = new Int32Array(2160)
let scratch_xs = new Float64Array(512)
let span_lru_cache = new Map<string, Int32Array>()

/**
 * Clears cached precomputed scanline spans from RAM.
 *
 * @returns {void}
 */
export function clearScanlineSpanCache (): void {
  //Function body
  span_lru_cache.clear()
}

/**
 * Computes packed scanline bounding spans [row, c_start, c_end, ...] for a GeoJSON Polygon or MultiPolygon.
 * Uses a row-bucketed active-edge table, exact pixel-centre inclusion, per-row span merging,
 * and a centroid fallback for sub-pixel micro-polygons.
 *
 * @param {any} arg0_geometry
 * @param {number} [arg1_w]
 * @param {number} [arg2_h]
 *
 * @returns {Int32Array}
 */
export function computePackedScanlineSpans (
  arg0_geometry: any,
  arg1_w?: number,
  arg2_h?: number
): Int32Array {
  //Convert from parameters
  let geometry = arg0_geometry
  let opt_info = getOptimisationConfig()
  let h = arg2_h !== undefined ? arg2_h : opt_info.height
  let w = arg1_w !== undefined ? arg1_w : opt_info.width

  //Guard clauses
  if (!geometry || !geometry.coordinates)
    return new Int32Array(0)

  //Declare local instance variables
  let centroid_lat = 0
  let centroid_lng = 0
  let has_centroid = false
  let inv_180_h = h/180
  let inv_360_w = w/360
  let out_len = 0
  let polygons: number[][][][] =
    geometry.type === 'Polygon'
      ? [geometry.coordinates as number[][][]]
      : (geometry.coordinates as number[][][][])

  //Function body
  if (scratch_row_head.length !== h)
    scratch_row_head = new Int32Array(h)

  for (let p_idx = 0; p_idx < polygons.length; p_idx++) {
    let poly_rings = polygons[p_idx]
    if (!poly_rings || poly_rings.length === 0)
      continue

    let total_poly_verts = 0
    for (let ri = 0; ri < poly_rings.length; ri++)
      total_poly_verts += poly_rings[ri].length
    if (total_poly_verts < 3)
      continue

    if (!has_centroid && poly_rings[0].length >= 3) {
      let ext = poly_rings[0]
      let sx = 0
      let sy = 0
      for (let pt_idx = 0; pt_idx < ext.length; pt_idx++) {
        sx += ext[pt_idx][0]
        sy += ext[pt_idx][1]
      }
      centroid_lng = sx/ext.length
      centroid_lat = sy/ext.length
      has_centroid = true
    }

    ensureEdgeScratchCapacity(total_poly_verts)
    scratch_row_head.fill(-1)

    let edge_count = 0
    let max_row_all = -1
    let min_row_all = h

    for (let ring_idx = 0; ring_idx < poly_rings.length; ring_idx++) {
      let ring = poly_rings[ring_idx]
      for (let x = 0, y_idx = ring.length - 1; x < ring.length; y_idx = x++) {
        let p1 = ring[x]
        let p2 = ring[y_idx]
        let y1 = p1[1]
        let y2 = p2[1]
        if (y1 === y2)
          continue

        let y_hi = y1 > y2 ? y1 : y2
        let y_lo = y1 < y2 ? y1 : y2
        let r0 = Math.max(0, Math.ceil((90 - y_hi)*inv_180_h - 0.5))
        let r1 = Math.min(h - 1, Math.floor((90 - y_lo)*inv_180_h - 0.5))
        if (r0 > r1)
          continue

        let lat_r0 = 90 - ((r0 + 0.5)/h)*180
        if (!((y1 <= lat_r0 && y2 > lat_r0) || (y2 <= lat_r0 && y1 > lat_r0)))
          r0++
        let lat_r1 = 90 - ((r1 + 0.5)/h)*180
        if (r0 <= r1 && !((y1 <= lat_r1 && y2 > lat_r1) || (y2 <= lat_r1 && y1 > lat_r1)))
          r1--
        if (r0 > r1)
          continue

        if (r0 < min_row_all)
          min_row_all = r0
        if (r1 > max_row_all)
          max_row_all = r1

        let eid = edge_count++
        scratch_edge_x1[eid] = p1[0]
        scratch_edge_y1[eid] = y1
        scratch_edge_slope[eid] = (p2[0] - p1[0])/(y2 - y1)
        scratch_edge_r1[eid] = r1
        scratch_edge_next[eid] = scratch_row_head[r0]
        scratch_row_head[r0] = eid
      }
    }

    if (edge_count === 0)
      continue

    let active_len = 0
    for (let r = min_row_all; r <= max_row_all; r++) {
      let write_idx = 0
      for (let a = 0; a < active_len; a++) {
        let eid = scratch_active_edges[a]
        if (scratch_edge_r1[eid] >= r)
          scratch_active_edges[write_idx++] = eid
      }
      active_len = write_idx

      let cur = scratch_row_head[r]
      while (cur !== -1) {
        if (active_len >= scratch_active_cap) {
          scratch_active_cap *= 2
          let next_act = new Int32Array(scratch_active_cap)
          next_act.set(scratch_active_edges)
          scratch_active_edges = next_act
        }
        scratch_active_edges[active_len++] = cur
        cur = scratch_edge_next[cur]
      }

      if (active_len < 2)
        continue
      if (active_len > scratch_xs.length)
        scratch_xs = new Float64Array(active_len*2)

      let lat = 90 - ((r + 0.5)/h)*180
      for (let a = 0; a < active_len; a++) {
        let eid = scratch_active_edges[a]
        scratch_xs[a] = scratch_edge_x1[eid] + (lat - scratch_edge_y1[eid])*scratch_edge_slope[eid]
      }

      //Insertion sort on active intersections
      for (let a = 1; a < active_len; a++) {
        let key = scratch_xs[a]
        let b = a - 1
        while (b >= 0 && scratch_xs[b] > key) {
          scratch_xs[b + 1] = scratch_xs[b]
          b--
        }
        scratch_xs[b + 1] = key
      }

      for (let k = 0; k < active_len - 1; k += 2) {
        let c_start = Math.max(0, Math.ceil((scratch_xs[k] + 180)*inv_360_w - 0.5))
        let c_end = Math.min(w - 1, Math.floor((scratch_xs[k + 1] + 180)*inv_360_w - 0.5))
        if (c_start <= c_end) {
          if (out_len >= scratch_out_cap) {
            scratch_out_cap *= 2
            let next_out = new Int32Array(scratch_out_cap*3)
            next_out.set(scratch_out)
            scratch_out = next_out
          }
          let base = out_len*3
          scratch_out[base] = r
          scratch_out[base + 1] = c_start
          scratch_out[base + 2] = c_end
          out_len++
        }
      }
    }
  }

  //Sub-pixel micro-polygon fallback: sample the single cell containing the interior centroid
  if (out_len === 0 && has_centroid) {
    let r = Math.min(h - 1, Math.max(0, Math.floor(((90 - centroid_lat)/180)*h)))
    let c = Math.min(w - 1, Math.max(0, Math.floor(((centroid_lng + 180)/360)*w)))

    //Return statement
    return new Int32Array([r, c, c])
  }

  let packed: Int32Array = scratch_out.slice(0, out_len*3)

  //Merge overlapping/adjacent spans across MultiPolygon parts so boundary cells are never double-counted
  if (polygons.length > 1 && out_len > 1)
    packed = mergePackedMultiPolygonSpans(packed)

  //Return statement
  return packed
}

/**
 * Computes scanline bounding spans for a GeoJSON Polygon or MultiPolygon.
 *
 * @param {any} arg0_geometry
 * @param {number} [arg1_w]
 * @param {number} [arg2_h]
 *
 * @returns {ScanlineSpan[]}
 */
export function computeScanlineSpans (
  arg0_geometry: any,
  arg1_w?: number,
  arg2_h?: number
): ScanlineSpan[] {
  //Convert from parameters
  let geometry = arg0_geometry
  let h = arg2_h
  let w = arg1_w

  //Declare local instance variables
  let packed = computePackedScanlineSpans(geometry, w, h)
  let spans: ScanlineSpan[] = new Array(packed.length/3)

  //Function body
  for (let i = 0, s = 0; i < packed.length; i += 3, s++)
    spans[s] = { c_end: packed[i + 2], c_start: packed[i + 1], row: packed[i] }

  //Return statement
  return spans
}

/**
 * Grows module-level edge scratch typed arrays when processing large polygons.
 */
function ensureEdgeScratchCapacity (arg0_cap: number): void {
  //Convert from parameters
  let required = arg0_cap

  //Guard clauses
  if (required <= scratch_edge_cap)
    return

  //Function body
  while (scratch_edge_cap < required)
    scratch_edge_cap *= 2
  scratch_edge_x1 = new Float64Array(scratch_edge_cap)
  scratch_edge_y1 = new Float64Array(scratch_edge_cap)
  scratch_edge_slope = new Float64Array(scratch_edge_cap)
  scratch_edge_r1 = new Int32Array(scratch_edge_cap)
  scratch_edge_next = new Int32Array(scratch_edge_cap)
}

/**
 * Returns packed scanline spans from bounded LRU cache or computes and caches them.
 *
 * @param {any} arg0_geometry
 * @param {string} arg1_geom_hash
 * @param {number} [arg2_w]
 * @param {number} [arg3_h]
 *
 * @returns {Int32Array}
 */
export function getCachedPackedScanlineSpans (
  arg0_geometry: any,
  arg1_geom_hash: string,
  arg2_w?: number,
  arg3_h?: number
): Int32Array {
  //Convert from parameters
  let geom_hash = arg1_geom_hash
  let geometry = arg0_geometry
  let opt_info = getOptimisationConfig()
  let h = arg3_h !== undefined ? arg3_h : opt_info.height
  let w = arg2_w !== undefined ? arg2_w : opt_info.width

  //Declare local instance variables
  let cache_key = `${geom_hash}:${w}x${h}`
  let max_entries = getDemographicsScalingConfig().max_span_cache_entries

  //Function body
  if (span_lru_cache.has(cache_key)) {
    let hit = span_lru_cache.get(cache_key)!
    span_lru_cache.delete(cache_key)
    span_lru_cache.set(cache_key, hit)
    return hit
  }

  let computed = computePackedScanlineSpans(geometry, w, h)
  while (span_lru_cache.size >= max_entries) {
    let oldest = span_lru_cache.keys().next().value
    if (oldest !== undefined)
      span_lru_cache.delete(oldest)
    else
      break
  }
  span_lru_cache.set(cache_key, computed)

  //Return statement
  return computed
}

/**
 * Checks whether precomputed scanline spans for a geometry hash and resolution are already cached.
 *
 * @param {string} arg0_geom_hash
 * @param {number} [arg1_w]
 * @param {number} [arg2_h]
 *
 * @returns {boolean}
 */
export function hasCachedScanlineSpans (
  arg0_geom_hash: string,
  arg1_w?: number,
  arg2_h?: number
): boolean {
  //Convert from parameters
  let geom_hash = arg0_geom_hash
  let opt_info = getOptimisationConfig()
  let h = arg2_h !== undefined ? arg2_h : opt_info.height
  let w = arg1_w !== undefined ? arg1_w : opt_info.width

  //Return statement
  return span_lru_cache.has(`${geom_hash}:${w}x${h}`)
}

/**
 * Computes a fast deterministic FNV-1a 64-bit hex hash across an array of { geometry, name } entries.
 *
 * @param {Array<{ geometry: any; name: string }>} arg0_geometries
 *
 * @returns {string}
 */
export function hashGeometries (
  arg0_geometries: Array<{ geometry: any; name: string }>
): string {
  //Convert from parameters
  let geometries = arg0_geometries

  //Guard clauses
  if (!geometries || geometries.length === 0)
    return 'none'

  //Declare local instance variables
  let parts: string[] = []

  //Function body
  for (let i = 0; i < geometries.length; i++) {
    let g = geometries[i]
    parts.push(`${g.name || ''}:${hashGeometry(g.geometry)}`)
  }
  parts.sort()

  //Return statement
  return fnv1a64String(parts.join('|'))
}

/**
 * Computes a fast deterministic FNV-1a 64-bit hex hash over a GeoJSON Polygon or MultiPolygon geometry.
 *
 * @param {any} arg0_geometry
 *
 * @returns {string}
 */
export function hashGeometry (arg0_geometry: any): string {
  //Convert from parameters
  let geometry = arg0_geometry

  //Guard clauses
  if (!geometry || !geometry.coordinates)
    return 'none'

  //Declare local instance variables
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  let polygons: number[][][][] =
    geometry.type === 'Polygon'
      ? [geometry.coordinates as number[][][]]
      : (geometry.coordinates as number[][][][])

  //Function body
  h1 = ((h1 ^ polygons.length)*0x01000193) >>> 0
  for (let p = 0; p < polygons.length; p++) {
    let rings = polygons[p]
    if (!rings)
      continue
    h1 = ((h1 ^ rings.length)*0x01000193) >>> 0
    for (let r = 0; r < rings.length; r++) {
      let ring = rings[r]
      let len = ring.length
      h2 = ((h2 ^ len)*0x01000193) >>> 0
      //Sample dense coordinates with fixed stride on huge rings, full sampling on normal rings
      let step = len > 256 ? Math.max(1, Math.floor(len/128)) : 1
      for (let i = 0; i < len; i += step) {
        let pt = ring[i]
        let qx = Math.round(pt[0]*10000)
        let qy = Math.round(pt[1]*10000)
        h1 = ((h1 ^ qx)*0x01000193) >>> 0
        h2 = ((h2 ^ qy)*0x01000193) >>> 0
      }
      if (len > 0) {
        let last = ring[len - 1]
        h1 = ((h1 ^ Math.round(last[0]*10000))*0x01000193) >>> 0
        h2 = ((h2 ^ Math.round(last[1]*10000))*0x01000193) >>> 0
      }
    }
  }

  //Return statement
  return `${h1.toString(16)}_${h2.toString(16)}`
}

/**
 * Sums all valid positive cell values over the entire raster grid.
 *
 * @param {Float32Array} arg0_data
 *
 * @returns {number}
 */
export function sumGlobalRaster (arg0_data: Float32Array): number {
  //Convert from parameters
  let data = arg0_data

  //Declare local instance variables
  let sum = 0

  //Function body
  for (let i = 0; i < data.length; i++) {
    let v = data[i]
    if (v > 0 && v < 1e12)
      sum += v
  }

  //Return statement
  return sum
}

/**
 * Sums all valid positive cell values across precomputed scanline spans.
 *
 * @param {ScanlineSpan[]} arg0_spans
 * @param {Float32Array} arg1_data
 * @param {number} [arg2_w=RASTER_WIDTH]
 *
 * @returns {number}
 */
export function sumRasterSpans (
  arg0_spans: ScanlineSpan[],
  arg1_data: Float32Array,
  arg2_w?: number
): number {
  //Convert from parameters
  let data = arg1_data
  let opt_info = getOptimisationConfig()
  let spans = arg0_spans
  let w = arg2_w !== undefined ? arg2_w : opt_info.width

  //Declare local instance variables
  let sum = 0

  //Function body
  for (let i = 0; i < spans.length; i++) {
    let span = spans[i]
    let row_offset = span.row*w
    for (let c = span.c_start; c <= span.c_end; c++) {
      let v = data[row_offset + c]
      if (v > 0 && v < 1e12)
        sum += v
    }
  }

  //Return statement
  return sum
}

/**
 * Hashes an arbitrary ASCII/UTF-8 string to a 64-bit FNV-1a hex pair.
 */
function fnv1a64String (arg0_str: string): string {
  //Convert from parameters
  let str = arg0_str

  //Declare local instance variables
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9

  //Function body
  for (let i = 0; i < str.length; i++) {
    let ch = str.charCodeAt(i)
    h1 = ((h1 ^ ch)*0x01000193) >>> 0
    h2 = ((h2 ^ (ch + i))*0x01000193) >>> 0
  }

  //Return statement
  return `${h1.toString(16)}_${h2.toString(16)}`
}

/**
 * Sorts packed spans by (row, c_start) and merges overlapping intervals within each row.
 */
function mergePackedMultiPolygonSpans (arg0_packed: Int32Array): Int32Array {
  //Convert from parameters
  let packed = arg0_packed

  //Declare local instance variables
  let count = packed.length/3
  let indices = new Int32Array(count)
  let out = new Int32Array(packed.length)
  let out_len = 0

  //Function body
  for (let i = 0; i < count; i++)
    indices[i] = i

  indices.sort((arg0_a, arg1_b) => {
    let ra = packed[arg0_a*3]
    let rb = packed[arg1_b*3]
    if (ra !== rb)
      return ra - rb
    return packed[arg0_a*3 + 1] - packed[arg1_b*3 + 1]
  })

  for (let i = 0; i < count; i++) {
    let idx = indices[i]*3
    let r = packed[idx]
    let c0 = packed[idx + 1]
    let c1 = packed[idx + 2]

    if (out_len > 0) {
      let prev_base = (out_len - 1)*3
      if (out[prev_base] === r && c0 <= out[prev_base + 2] + 1) {
        if (c1 > out[prev_base + 2])
          out[prev_base + 2] = c1
        continue
      }
    }

    let base = out_len*3
    out[base] = r
    out[base + 1] = c0
    out[base + 2] = c1
    out_len++
  }

  //Return statement
  return out.slice(0, out_len*3)
}
