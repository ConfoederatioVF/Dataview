import {
  buildBinaryTierSolidPolygons,
  getTierEqualEarthPositions,
  type SubadminBinarySlice,
} from '@framework/atlas/dvsb_format.ts'
import { projectEqualEarth } from '@framework/geopng/equal_earth.ts'
import type { ProjectionType } from '@framework/geopng/types.ts'
import {
  GLOBE_BORDER_GRID_STEP_DEG,
  subdivideBinaryPathsForGlobe,
  subdivideBinaryTrianglesForGlobe,
} from './globe_geometry_subdivision.ts'

let cached_binary_feat_path_map: WeakMap<SubadminBinarySlice, Map<string, any>> = new WeakMap()
let cached_binary_fill_map: WeakMap<SubadminBinarySlice, Map<string, any>> = new WeakMap()
let cached_binary_stroke_map: WeakMap<SubadminBinarySlice, Map<string, any>> = new WeakMap()

/**
 * Extracts and caches a tiny flat PathLayer data descriptor for a single binary feature (for zero-earcut hover/selection outlines).
 *
 * @param {SubadminBinarySlice} arg0_slice
 * @param {number} arg1_f_idx
 * @param {ProjectionType} arg2_projection
 *
 * @returns {{ attributes: { getPath: { size: 2; value: Float32Array } }; length: number; startIndices: Uint32Array } | null}
 */
export function getBinaryFeaturePathData (
  arg0_slice: SubadminBinarySlice,
  arg1_f_idx: number,
  arg2_projection: ProjectionType
): { attributes: { getPath: { size: 2; value: Float32Array } }; length: number; startIndices: Uint32Array } | null {
  //Convert from parameters
  let f_idx = arg1_f_idx
  let projection = arg2_projection
  let slice = arg0_slice

  //Declare local instance variables
  let cache_map = cached_binary_feat_path_map.get(slice)
  let is_equal_earth = projection === 'EqualEarth'
  let is_globe = projection === 'Globe'
  let proj_tag = is_equal_earth ? 'ee' : (is_globe ? 'gl' : 'll')

  //Function body
  if (!cache_map) {
    cache_map = new Map()
    cached_binary_feat_path_map.set(slice, cache_map)
  }
  let key = `${f_idx}:${proj_tag}`
  let hit = cache_map.get(key)
  if (hit)
    return hit

  let p0 = slice.feature_poly_starts[f_idx]
  let p1 = slice.feature_poly_starts[f_idx + 1]
  if (p1 <= p0)
    return null

  let ring_count = 0
  let total_verts = 0
  for (let i = p0; i < p1; i++) {
    let r0 = slice.poly_ring_starts[i]
    let r1 = slice.poly_ring_starts[i + 1]
    for (let x = r0; x < r1; x++) {
      let nv = slice.ring_vert_starts[x + 1] - slice.ring_vert_starts[x]
      if (nv >= 2) {
        ring_count++
        total_verts += nv
      }
    }
  }
  if (ring_count === 0 || total_verts === 0)
    return null

  let pos_out: Float32Array = new Float32Array(total_verts*2)
  let r_cur = 0
  let src = slice.positions
  let starts: Uint32Array = new Uint32Array(ring_count + 1)
  let v_cur = 0

  for (let i = p0; i < p1; i++) {
    let r0 = slice.poly_ring_starts[i]
    let r1 = slice.poly_ring_starts[i + 1]
    for (let x = r0; x < r1; x++) {
      let v0 = slice.ring_vert_starts[x]
      let v1 = slice.ring_vert_starts[x + 1]
      if (v1 - v0 < 2)
        continue
      starts[r_cur++] = v_cur
      if (is_equal_earth) {
        for (let y = v0; y < v1; y++) {
          let pr = projectEqualEarth(src[y*2], src[y*2 + 1])
          pos_out[v_cur*2] = pr[0]
          pos_out[v_cur*2 + 1] = pr[1]
          v_cur++
        }
      } else {
        let slice_len = (v1 - v0)*2
        pos_out.set(src.subarray(v0*2, v1*2), v_cur*2)
        v_cur += slice_len >>> 1
      }
    }
  }
  starts[r_cur] = v_cur

  if (is_globe) {
    let feat_tier_idx = Math.min(3, Math.max(0, slice.feature_adm_levels[f_idx] || 0))
    let has_pretri = Boolean((slice.tiers[feat_tier_idx] as any)?.tri_indices?.length > 0)
    let sub = subdivideBinaryPathsForGlobe({
      length: ring_count,
      positions: pos_out,
      start_indices: starts,
      step_deg: has_pretri ? GLOBE_BORDER_GRID_STEP_DEG : 1,
    })
    pos_out = sub.positions
    ring_count = sub.length
    starts = sub.start_indices
  }

  let built: {
    attributes: { getPath: { size: 2; value: Float32Array } }
    length: number
    startIndices: Uint32Array
  } = {
    attributes: {
      getPath: { size: 2, value: pos_out },
    },
    length: ring_count,
    startIndices: starts,
  }
  if (cache_map.size > 64)
    cache_map.clear()
  cache_map.set(key, built)

  //Return statement
  return built
}


/**
 * Resolves cached SafeSolidPolygonLayer fill descriptor (pre-triangulated zero-copy when `tri_indices` exist,
 * or stride-2 polygon descriptors otherwise) with immutable reference identity.
 *
 * @param {SubadminBinarySlice} arg0_slice
 * @param {number} arg1_tier_idx
 * @param {ProjectionType} arg2_projection
 *
 * @returns {{ data: any; is_pretriangulated: boolean }}
 */
export function getBinaryTierFillData (
  arg0_slice: SubadminBinarySlice,
  arg1_tier_idx: number,
  arg2_projection: ProjectionType
): { data: any; is_pretriangulated: boolean } {
  //Convert from parameters
  let projection = arg2_projection
  let slice = arg0_slice
  let tier_idx = arg1_tier_idx

  //Declare local instance variables
  let is_equal_earth = projection === 'EqualEarth'
  let is_globe = projection === 'Globe'
  let proj_map = cached_binary_fill_map.get(slice)
  let proj_tag = is_equal_earth ? 'ee' : (is_globe ? 'gl' : 'll')
  let tier = slice.tiers[tier_idx] as any

  //Function body
  if (!proj_map) {
    proj_map = new Map()
    cached_binary_fill_map.set(slice, proj_map)
  }
  if (
    tier.tri_indices &&
    tier.tri_indices.length > 0 &&
    !tier.fill_rgba_u8 &&
    tier.fill_positions &&
    tier.fill_poly_vert_starts &&
    tier.fill_poly_to_feature
  ) {
    let f_pos: Float32Array = tier.fill_positions
    let p_starts: Uint32Array = tier.fill_poly_vert_starts
    let p_to_feat: Uint32Array = tier.fill_poly_to_feature
    let pc = p_to_feat.length
    let vc = f_pos.length >>> 1
    let rgba_u8 = new Uint8Array(vc*4)
    for (let i = 0; i < pc; i++) {
      let rgba = slice.feature_fill_rgba[p_to_feat[i]]
      let r = rgba !== 0 ? ((rgba >>> 24) & 255) : 212
      let g = rgba !== 0 ? ((rgba >>> 16) & 255) : 175
      let b = rgba !== 0 ? ((rgba >>> 8) & 255) : 55
      let a = rgba !== 0 ? (rgba & 255) : 255
      let v0 = p_starts[i]
      let v1 = p_starts[i + 1]
      for (let x = v0; x < v1; x++) {
        let off = x*4
        rgba_u8[off] = r
        rgba_u8[off + 1] = g
        rgba_u8[off + 2] = b
        rgba_u8[off + 3] = a
      }
    }
    tier.fill_rgba_u8 = rgba_u8
  }

  let has_pretri = Boolean(tier.tri_indices && tier.tri_indices.length > 0 && tier.fill_rgba_u8)
  let key = `${tier_idx}:${proj_tag}:${has_pretri ? 'tri' : 'poly'}`
  let hit = proj_map.get(key)
  if (hit)
    return hit

  let built: { data: any; is_pretriangulated: boolean }
  if (has_pretri) {
    let base_fill_pos: Float32Array = tier.fill_positions || tier.positions
    let fill_colors: Uint8Array = tier.fill_rgba_u8
    let fill_indices: Uint32Array = tier.tri_indices
    let fill_pos: Float32Array
    let poly_len: number = tier.fill_poly_count || tier.poly_count
    let start_idx: Uint32Array = tier.fill_poly_vert_starts || tier.path_start_indices
    if (is_equal_earth) {
      if (!(slice as any).equal_earth_fill_positions) {
        let ee_out = new Float32Array(base_fill_pos.length)
        for (let i = 0; i < base_fill_pos.length; i += 2) {
          let pr = projectEqualEarth(base_fill_pos[i], base_fill_pos[i + 1])
          ee_out[i] = pr[0]
          ee_out[i + 1] = pr[1]
        }
        ;(slice as any).equal_earth_fill_positions = ee_out
      }
      fill_pos = (slice as any).equal_earth_fill_positions
    } else if (is_globe) {
      let sub = subdivideBinaryTrianglesForGlobe({
        fill_rgba_u8: tier.fill_rgba_u8,
        indices: tier.tri_indices,
        positions: base_fill_pos,
        step_deg: GLOBE_BORDER_GRID_STEP_DEG,
      })
      fill_colors = sub.fill_rgba_u8
      fill_indices = sub.indices
      fill_pos = sub.positions
      poly_len = sub.length
      start_idx = sub.start_indices
    } else {
      fill_pos = base_fill_pos
    }
    built = {
      data: {
        attributes: {
          fillColors: { normalized: true, size: 4, value: fill_colors },
          getPolygon: { size: 2, value: fill_pos },
          indices: { size: 1, value: fill_indices },
        },
        length: poly_len,
        startIndices: start_idx,
      },
      is_pretriangulated: true,
    }
  } else {
    built = {
      data: buildBinaryTierSolidPolygons(slice, tier_idx, is_equal_earth),
      is_pretriangulated: false,
    }
  }
  proj_map.set(key, built)

  //Return statement
  return built
}


/**
 * Resolves cached immutable binary PathLayer `data` object for a tier so Deck.gl never sees a fresh reference across renders.
 *
 * @param {SubadminBinarySlice} arg0_slice
 * @param {number} arg1_tier_idx
 * @param {ProjectionType} arg2_projection
 *
 * @returns {any}
 */
export function getBinaryTierStrokeData (
  arg0_slice: SubadminBinarySlice,
  arg1_tier_idx: number,
  arg2_projection: ProjectionType
): any {
  //Convert from parameters
  let projection = arg2_projection
  let slice = arg0_slice
  let tier_idx = arg1_tier_idx

  //Declare local instance variables
  let is_equal_earth = projection === 'EqualEarth'
  let is_globe = projection === 'Globe'
  let proj_map = cached_binary_stroke_map.get(slice)
  let proj_tag = is_equal_earth ? 'ee' : (is_globe ? 'gl' : 'll')
  let tier = slice.tiers[tier_idx] as any

  //Function body
  if (!proj_map) {
    proj_map = new Map()
    cached_binary_stroke_map.set(slice, proj_map)
  }
  let has_pretri = Boolean(tier.tri_indices && tier.tri_indices.length > 0)
  let use_dedup = Boolean(tier.stroke_positions && tier.stroke_start_indices && tier.stroke_ring_count > 0)
  let key = `${tier_idx}:${proj_tag}:${use_dedup ? 'd' : 'r'}:${has_pretri ? 'p' : 'n'}`
  let hit = proj_map.get(key)
  if (hit)
    return hit

  let length: number
  let pos: Float32Array
  let start_indices: Uint32Array
  if (use_dedup) {
    if (is_equal_earth) {
      let ee_strokes: Array<Float32Array | null> = (slice as any).equal_earth_stroke_positions || [null, null, null, null]
      if (!ee_strokes[tier_idx]) {
        let src = tier.stroke_positions as Float32Array
        let out = new Float32Array(src.length)
        for (let i = 0; i < src.length; i += 2) {
          let pr = projectEqualEarth(src[i], src[i + 1])
          out[i] = pr[0]
          out[i + 1] = pr[1]
        }
        ee_strokes[tier_idx] = out
        ;(slice as any).equal_earth_stroke_positions = ee_strokes
      }
      pos = ee_strokes[tier_idx]!
    } else {
      pos = tier.stroke_positions
    }
    length = tier.stroke_ring_count
    start_indices = tier.stroke_start_indices
  } else {
    pos = is_equal_earth ? getTierEqualEarthPositions(slice, tier_idx) : tier.positions
    length = tier.ring_count
    start_indices = tier.path_start_indices
  }

  if (is_globe) {
    let sub = subdivideBinaryPathsForGlobe({
      length,
      positions: pos,
      start_indices,
      step_deg: has_pretri ? GLOBE_BORDER_GRID_STEP_DEG : 1,
    })
    length = sub.length
    pos = sub.positions
    start_indices = sub.start_indices
  }

  let built = {
    attributes: {
      getPath: { size: 2, value: pos },
    },
    length,
    startIndices: start_indices,
  }
  proj_map.set(key, built)

  //Return statement
  return built
}
