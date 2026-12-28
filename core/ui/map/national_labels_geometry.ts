/**
 * Geometry extraction, exclave filtering, and interior sample point helpers for Atlas National Labels.
 *
 * Extracts ADM0 polity polygon components from binary DVSB slices or GeoJSON collections, computes
 * interior centroids and geodesic areas, filters out nearshore archipelago islets, and builds cached
 * round-bracketed shorthand candidates (`(UK)`, `(Fr.)`, `(De.)`, etc.).
 *
 * @module core/ui/map/national_labels_geometry
 */

import { formatSecondaryNationalLabel } from '@framework/atlas/polity_short_names.ts'
import {
  getBinaryFeatureString,
  type SubadminBinarySlice,
} from '@framework/atlas/dvsb_format.ts'
import { calculateGeodesicArea } from '@framework/geopng/polygon_area.ts'

export interface NationalLabelCandidate {
  areaKm2: number
  bbox: [number, number, number, number] // [minLon, minLat, maxLon, maxLat]
  capitalColor: string
  isExclave: boolean
  key: string
  lat: number
  lon: number
  polityName: string
  shortName: string
  stateId: string
}

export interface PolygonComponentInfo {
  areaKm2: number
  bbox: [number, number, number, number]
  centroidLat: number
  centroidLon: number
  ring: number[][]
  ringFlat?: Float32Array
}

export interface PolityPolygonGroup {
  color: string
  components: PolygonComponentInfo[]
  name: string
  stateId: string
  totalAreaKm2: number
}

interface PolitySpatialGridEntry {
  comp: PolygonComponentInfo
  stateId: string
}

let AUTHALIC_RADIUS_SQ = 40589753.1288
let DEG_TO_RAD = Math.PI/180
let EXCLAVE_COASTAL_BUFFER_KM = 220
let EXCLAVE_ISOLATED_MIN_DIST_KM = 450
let EXCLAVE_ISOLATED_MIN_KM2 = 1500
let EXCLAVE_MAJOR_MIN_KM2 = 25000
let GRID_COLS = 72
let GRID_ROWS = 36
let national_candidates_cache = new WeakMap<object, { candidates: NationalLabelCandidate[]; groups: PolityPolygonGroup[] }>()
let spatial_grid_cache = new WeakMap<PolityPolygonGroup[], Array<PolitySpatialGridEntry[] | null>>()


/**
 * Analyses a flat strided exterior ring directly from a binary DVSB `Float32Array` buffer,
 * rejecting sub-120 km² islets via a conservative bbox upper bound before allocating any arrays.
 *
 * @param {Float32Array} arg0_positions
 * @param {number} arg1_v_start
 * @param {number} arg2_v_end
 * @param {number} arg3_stride
 *
 * @returns {PolygonComponentInfo | null}
 */
function analyseFlatBinaryRing (
  arg0_positions: Float32Array,
  arg1_v_start: number,
  arg2_v_end: number,
  arg3_stride: number
): PolygonComponentInfo | null {
  //Convert from parameters
  let pos = arg0_positions
  let stride = arg3_stride
  let v_end = arg2_v_end
  let v_start = arg1_v_start

  //Declare local instance variables
  let area_sum = 0
  let cx_sum = 0
  let cy_sum = 0
  let max_lat = -Infinity
  let max_lon = -Infinity
  let min_lat = Infinity
  let min_lon = Infinity
  let n_pts = 0
  let prev_x = 0
  let prev_y = 0

  //Function body
  for (let v = v_start; v < v_end; v += stride) {
    let x0 = pos[v*2]
    let y0 = pos[v*2 + 1]
    if (x0 < min_lon) min_lon = x0
    if (x0 > max_lon) max_lon = x0
    if (y0 < min_lat) min_lat = y0
    if (y0 > max_lat) max_lat = y0
    if (n_pts > 0) {
      let cross = prev_x*y0 - x0*prev_y
      area_sum += cross
      cx_sum += (prev_x + x0)*cross
      cy_sum += (prev_y + y0)*cross
    }
    prev_x = x0
    prev_y = y0
    n_pts++
  }

  if (n_pts < 3)
    return null

  let span_lon = max_lon - min_lon
  let span_lat = max_lat - min_lat
  if (span_lon <= 0.001 || span_lat <= 0.001)
    return null

  //Conservative spherical bounding-box upper bound rejects ~70% of tiny islets with zero heap allocations
  if (span_lon <= 180) {
    let min_abs_lat = (min_lat <= 0 && max_lat >= 0) ? 0 : Math.min(Math.abs(min_lat), Math.abs(max_lat))
    let max_bbox_km2 = span_lon*111.4*Math.cos(min_abs_lat*DEG_TO_RAD)*span_lat*111.4
    if (max_bbox_km2 < 110)
      return null
  }

  //Exact WGS84 authalic spherical ring area directly from strided Float32Array (identical to calculateRingArea)
  let last_v = v_start + (n_pts - 1)*stride
  let is_closed = (
    n_pts > 3 &&
    pos[v_start*2] === pos[last_v*2] &&
    pos[v_start*2 + 1] === pos[last_v*2 + 1]
  )
  let eff_pts = is_closed ? (n_pts - 1) : n_pts
  if (eff_pts < 3)
    return null

  let solid_sum = 0
  let two_pi = 2*Math.PI
  for (let i = 0; i < eff_pts; i++) {
    let v1 = v_start + ((i === 0 ? eff_pts - 1 : i - 1)*stride)
    let v2 = v_start + i*stride
    let v3 = v_start + ((i === eff_pts - 1 ? 0 : i + 1)*stride)
    let d_lambda = (pos[v3*2] - pos[v1*2])*DEG_TO_RAD
    if (d_lambda > Math.PI)
      d_lambda -= two_pi*Math.ceil((d_lambda - Math.PI)/two_pi)
    else if (d_lambda < -Math.PI)
      d_lambda += two_pi*Math.ceil((-Math.PI - d_lambda)/two_pi)
    solid_sum += d_lambda*Math.sin(pos[v2*2 + 1]*DEG_TO_RAD)
  }

  let solid_angle = Math.abs(solid_sum)*0.5
  if (solid_angle > two_pi)
    solid_angle = 4*Math.PI - solid_angle
  let area_km2 = solid_angle*AUTHALIC_RADIUS_SQ
  if (!Number.isFinite(area_km2) || area_km2 < 120)
    return null

  let ring_flat = new Float32Array(n_pts*2)
  let dst = 0
  for (let v = v_start; v < v_end; v += stride) {
    ring_flat[dst++] = pos[v*2]
    ring_flat[dst++] = pos[v*2 + 1]
  }

  let c_lon = Math.abs(area_sum) > 1e-9 ? cx_sum/(3*area_sum) : (min_lon + max_lon)*0.5
  let c_lat = Math.abs(area_sum) > 1e-9 ? cy_sum/(3*area_sum) : (min_lat + max_lat)*0.5

  if (!Number.isFinite(c_lon) || !Number.isFinite(c_lat) || !isPointInRingFlat(c_lon, c_lat, ring_flat)) {
    let found = false
    for (let gy = 1; gy <= 3 && !found; gy++) {
      let ty = min_lat + (span_lat*gy)/4
      for (let gx = 1; gx <= 3; gx++) {
        let tx = min_lon + (span_lon*gx)/4
        if (isPointInRingFlat(tx, ty, ring_flat)) {
          c_lon = tx
          c_lat = ty
          found = true
          break
        }
      }
    }
    if (!found) {
      c_lon = (min_lon + max_lon)*0.5
      c_lat = (min_lat + max_lat)*0.5
    }
  }

  //Return statement
  return {
    areaKm2: area_km2,
    bbox: [min_lon, min_lat, max_lon, max_lat],
    centroidLat: c_lat,
    centroidLon: c_lon,
    ring: [],
    ringFlat: ring_flat,
  }
}


/**
 * Computes centroid and bounding box of an exterior polygon ring, nudging to an interior point
 * if the raw centroid falls outside a concave ring (e.g. crescent-shaped coast or archipelago).
 *
 * @param {number[][]} arg0_ring
 *
 * @returns {PolygonComponentInfo | null}
 */
function analyseExteriorRing (arg0_ring: number[][]): PolygonComponentInfo | null {
  //Convert from parameters
  let ring = arg0_ring

  //Guard clauses
  if (!ring || ring.length < 3)
    return null

  //Declare local instance variables
  let area_sum = 0
  let cx_sum = 0
  let cy_sum = 0
  let max_lat = -Infinity
  let max_lon = -Infinity
  let min_lat = Infinity
  let min_lon = Infinity

  //Function body
  for (let i = 0; i < ring.length; i++) {
    let x0 = ring[i][0]
    let y0 = ring[i][1]
    if (x0 < min_lon) min_lon = x0
    if (x0 > max_lon) max_lon = x0
    if (y0 < min_lat) min_lat = y0
    if (y0 > max_lat) max_lat = y0
    if (i + 1 < ring.length) {
      let x1 = ring[i + 1][0]
      let y1 = ring[i + 1][1]
      let cross = x0*y1 - x1*y0
      area_sum += cross
      cx_sum += (x0 + x1)*cross
      cy_sum += (y0 + y1)*cross
    }
  }

  let span_lon = max_lon - min_lon
  let span_lat = max_lat - min_lat
  if (span_lon <= 0.001 || span_lat <= 0.001)
    return null

  let c_lon = Math.abs(area_sum) > 1e-9 ? cx_sum/(3*area_sum) : (min_lon + max_lon)*0.5
  let c_lat = Math.abs(area_sum) > 1e-9 ? cy_sum/(3*area_sum) : (min_lat + max_lat)*0.5

  if (!Number.isFinite(c_lon) || !Number.isFinite(c_lat) || !isPointInRing(c_lon, c_lat, ring)) {
    //Sample 3x3 interior grid over bbox to pick a clean interior point inside concave rings
    let found = false
    for (let gy = 1; gy <= 3 && !found; gy++) {
      let ty = min_lat + (span_lat*gy)/4
      for (let gx = 1; gx <= 3; gx++) {
        let tx = min_lon + (span_lon*gx)/4
        if (isPointInRing(tx, ty, ring)) {
          c_lon = tx
          c_lat = ty
          found = true
          break
        }
      }
    }
    if (!found) {
      c_lon = (min_lon + max_lon)*0.5
      c_lat = (min_lat + max_lat)*0.5
    }
  }

  let area_km2 = calculateGeodesicArea({ coordinates: [ring], type: 'Polygon' })

  //Return statement
  return {
    areaKm2: Number.isFinite(area_km2) ? area_km2 : 0,
    bbox: [min_lon, min_lat, max_lon, max_lat],
    centroidLat: c_lat,
    centroidLon: c_lon,
    ring,
  }
}


/**
 * Fast spherical distance approximation in kilometres (handling antimeridian wrap).
 *
 * @param {number} arg0_lon1
 * @param {number} arg1_lat1
 * @param {number} arg2_lon2
 * @param {number} arg3_lat2
 *
 * @returns {number}
 */
function approxDistanceKm (arg0_lon1: number, arg1_lat1: number, arg2_lon2: number, arg3_lat2: number): number {
  let dlat = arg3_lat2 - arg1_lat1
  let dlon = Math.abs(arg2_lon2 - arg0_lon1)
  if (dlon > 180)
    dlon = 360 - dlon
  let mid_lat = (arg1_lat1 + arg3_lat2)*0.5
  let dx = dlon*111.32*Math.cos(mid_lat*DEG_TO_RAD)
  let dy = dlat*111.32

  //Return statement
  return Math.hypot(dx, dy)
}


/**
 * Extracts active ADM0 polity polygon groups from either binary DVSB slices or GeoJSON border features,
 * skipping military occupations and ADM1–ADM3 subdivisions.
 *
 * @param {any} arg0_borders_data
 *
 * @returns {PolityPolygonGroup[]}
 */
export function extractAdm0PolityGroups (arg0_borders_data: any): PolityPolygonGroup[] {
  //Convert from parameters
  let borders_data = arg0_borders_data

  //Guard clauses
  if (!borders_data)
    return []

  //Declare local instance variables
  let by_key = new Map<string, PolityPolygonGroup>()

  let addComponentForPolity = (
    arg0_key: string,
    arg1_state_id: string,
    arg2_name: string,
    arg3_color: string,
    arg4_comp: PolygonComponentInfo | null
  ) => {
    if (!arg4_comp || arg4_comp.areaKm2 < 120)
      return
    let grp = by_key.get(arg0_key)
    if (!grp) {
      grp = {
        color: arg3_color,
        components: [],
        name: arg2_name,
        stateId: arg1_state_id,
        totalAreaKm2: 0,
      }
      by_key.set(arg0_key, grp)
    }
    grp.components.push(arg4_comp)
    grp.totalAreaKm2 += arg4_comp.areaKm2
  }

  let addRingForPolity = (
    arg0_key: string,
    arg1_state_id: string,
    arg2_name: string,
    arg3_color: string,
    arg4_ring: number[][]
  ) => {
    addComponentForPolity(arg0_key, arg1_state_id, arg2_name, arg3_color, analyseExteriorRing(arg4_ring))
  }

  //Function body
  //Path A: Binary DVSB slice (high-performance ADM0 / unified borders)
  let bin: SubadminBinarySlice | undefined = borders_data.binary
  if (bin && bin.feature_count > 0 && bin.positions && bin.feature_poly_starts && bin.poly_ring_starts && bin.ring_vert_starts) {
    let tier0 = bin.tiers?.[0]
    let f_start = tier0 ? tier0.feat_start : 0
    let f_end = tier0 ? Math.min(bin.feature_count, tier0.feat_start + tier0.feat_count) : bin.feature_count
    for (let f = f_start; f < f_end; f++) {
      let adm_level = bin.feature_adm_levels ? bin.feature_adm_levels[f] : 0
      if (adm_level !== 0)
        continue
      let meta_props = bin.adm0_meta?.[f]?.properties
      let ctrl = String(meta_props?.control_type || '').toLowerCase()
      if (ctrl === 'occupation' || ctrl === 'military_occupation' || ctrl === 'occupied' || ctrl.includes('military occupation'))
        continue
      let feat_id = getBinaryFeatureString(bin, f, 0)
      let name = (getBinaryFeatureString(bin, f, 1) || String(meta_props?.name || '')).trim()
      if (!name || name.toLowerCase().includes('military occupation'))
        continue
      let st_id = bin.state_ids ? bin.state_ids[f] : -1
      let sid = st_id >= 0 ? String(st_id) : (feat_id || String(f))
      let rgba = bin.feature_fill_rgba ? bin.feature_fill_rgba[f] : 0
      let raw_color = meta_props?.color || meta_props?.polygonFill || ''
      let color_str = rgba !== 0
        ? `rgb(${(rgba >>> 24) & 255},${(rgba >>> 16) & 255},${(rgba >>> 8) & 255})`
        : (typeof raw_color === 'string' && raw_color.length > 0 ? raw_color : '#ffdc00')
      let key = `${sid}|${name.toLowerCase()}`

      let p0 = bin.feature_poly_starts[f]
      let p1 = bin.feature_poly_starts[f + 1]
      for (let p = p0; p < p1; p++) {
        //Ring 0 of each polygon is its exterior boundary
        let r0 = bin.poly_ring_starts[p]
        let r1 = bin.poly_ring_starts[p + 1]
        if (r0 >= r1)
          continue
        let v_start = bin.ring_vert_starts[r0]
        let v_end = bin.ring_vert_starts[r0 + 1]
        let v_count = v_end - v_start
        if (v_count < 3)
          continue
        //Subsample huge coastlines mildly (>400 vertices) for instant O(1) area/centroid checks
        let stride = v_count > 400 ? Math.max(1, Math.floor(v_count/240)) : 1
        let comp = analyseFlatBinaryRing(bin.positions, v_start, v_end, stride)
        if (comp)
          addComponentForPolity(key, sid, name, color_str, comp)
      }
    }
  } else if (Array.isArray(borders_data.features)) {
    //Path B: Standard GeoJSON features
    let feats = borders_data.features
    for (let f = 0; f < feats.length; f++) {
      let feat = feats[f]
      let props = feat?.properties || {}
      let adm_level = props.admin_level ?? 0
      if (adm_level !== 0)
        continue
      let ctrl = String(props.control_type || '').toLowerCase()
      if (ctrl === 'occupation' || ctrl === 'military_occupation' || ctrl === 'occupied')
        continue
      let name = String(props.name || props.NAME || '').trim()
      if (!name)
        continue
      let sid = String(props.state_id ?? feat.id ?? f)
      let color_str = String(props.color || props.colour || '#ffdc00')
      let key = `${sid}|${name.toLowerCase()}`
      let geom = feat.geometry
      if (!geom)
        continue
      let polys: number[][][][] = geom.type === 'Polygon'
        ? [geom.coordinates]
        : (geom.type === 'MultiPolygon' ? geom.coordinates : [])
      for (let p = 0; p < polys.length; p++) {
        if (polys[p] && polys[p][0])
          addRingForPolity(key, sid, name, color_str, polys[p][0])
      }
    }
  }

  let groups = Array.from(by_key.values())
  for (let i = 0; i < groups.length; i++)
    groups[i].components.sort((arg0_a, arg1_b) => arg1_b.areaKm2 - arg0_a.areaKm2)
  groups.sort((arg0_a, arg1_b) => arg1_b.totalAreaKm2 - arg0_a.totalAreaKm2)

  //Return statement
  return groups
}


/**
 * Builds and caches all ADM0 primary territory and detached exclave shorthand label candidates
 * for a given historical borders slice.
 *
 * @param {any} arg0_borders_data
 *
 * @returns {{ candidates: NationalLabelCandidate[]; groups: PolityPolygonGroup[] }}
 */
export function getCachedNationalCandidates (
  arg0_borders_data: any
): { candidates: NationalLabelCandidate[]; groups: PolityPolygonGroup[] } {
  //Convert from parameters
  let borders_data = arg0_borders_data

  //Guard clauses
  if (!borders_data || typeof borders_data !== 'object')
    return { candidates: [], groups: [] }

  let cache_key: object = (borders_data.binary && typeof borders_data.binary === 'object')
    ? borders_data.binary
    : borders_data
  let cached = national_candidates_cache.get(cache_key)
  if (cached)
    return cached

  //Declare local instance variables
  let candidates: NationalLabelCandidate[] = []
  let groups = extractAdm0PolityGroups(borders_data)

  //Function body
  for (let i = 0; i < groups.length; i++) {
    let grp = groups[i]
    if (grp.components.length === 0)
      continue
    let short_abbrev = formatSecondaryNationalLabel(grp.name)
    if (!short_abbrev)
      continue

    let primary_comp = grp.components[0]

    //1. Primary territory candidate (always shorthand round-bracketed abbreviation at polygon centroid)
    candidates.push({
      areaKm2: grp.totalAreaKm2,
      bbox: primary_comp.bbox,
      capitalColor: grp.color,
      isExclave: false,
      key: `nat_prim_${grp.stateId}_${i}`,
      lat: primary_comp.centroidLat,
      lon: primary_comp.centroidLon,
      polityName: grp.name,
      shortName: short_abbrev,
      stateId: grp.stateId,
    })

    //2. Detached exclaves (strictly filtering out nearshore coastal/fjord/Arctic islets)
    if (grp.components.length > 1) {
      let kept_exclave_comps: PolygonComponentInfo[] = []
      for (let c = 1; c < grp.components.length; c++) {
        let comp = grp.components[c]
        if (comp.areaKm2 < EXCLAVE_ISOLATED_MIN_KM2)
          continue

        let dist_to_primary_bbox_km = minDistanceToBBoxKm(comp.centroidLon, comp.centroidLat, primary_comp.bbox)
        let mid_lon = (comp.centroidLon + primary_comp.centroidLon)*0.5
        let mid_lat = (comp.centroidLat + primary_comp.centroidLat)*0.5
        let separated_by_other = isPointInAnyOtherPolity(mid_lon, mid_lat, grp.stateId, groups)

        //Reject nearshore archipelago/fjord islets hugging the primary coastline unless separated by another polity
        if (!separated_by_other && dist_to_primary_bbox_km < EXCLAVE_COASTAL_BUFFER_KM && comp.areaKm2 < 80000)
          continue

        //Reject duplicate islets clustered beside a larger already-selected exclave component of the same polity
        let near_kept = false
        for (let k = 0; k < kept_exclave_comps.length; k++) {
          if (minDistanceToBBoxKm(comp.centroidLon, comp.centroidLat, kept_exclave_comps[k].bbox) < 200) {
            near_kept = true
            break
          }
        }
        if (near_kept)
          continue

        let is_major = comp.areaKm2 >= EXCLAVE_MAJOR_MIN_KM2 && (separated_by_other || dist_to_primary_bbox_km >= EXCLAVE_COASTAL_BUFFER_KM)
        if (!is_major) {
          //Smaller overseas/colonial/island exclaves must be clearly detached and have sea/polity-free label space
          if (!separated_by_other && dist_to_primary_bbox_km < EXCLAVE_ISOLATED_MIN_DIST_KM)
            continue
          let span_x = Math.max(0.4, (comp.bbox[2] - comp.bbox[0])*0.65)
          let span_y = Math.max(0.4, (comp.bbox[3] - comp.bbox[1])*0.65)
          let probes: Array<[number, number]> = [
            [comp.centroidLon + span_x, comp.centroidLat],
            [comp.centroidLon - span_x, comp.centroidLat],
            [comp.centroidLon, comp.centroidLat + span_y],
            [comp.centroidLon, comp.centroidLat - span_y],
          ]
          let has_free_space = probes.some((arg0_p) => !isPointInAnyOtherPolity(arg0_p[0], arg0_p[1], grp.stateId, groups))
          if (!has_free_space)
            continue
        }

        kept_exclave_comps.push(comp)
        candidates.push({
          areaKm2: comp.areaKm2,
          bbox: comp.bbox,
          capitalColor: grp.color,
          isExclave: true,
          key: `nat_exc_${grp.stateId}_${c}`,
          lat: comp.centroidLat,
          lon: comp.centroidLon,
          polityName: grp.name,
          shortName: short_abbrev,
          stateId: grp.stateId,
        })
      }
    }
  }

  //Sort descending by territory area so larger polities take priority and each polity's primary precedes its exclaves
  candidates.sort((arg0_a, arg1_b) => arg1_b.areaKm2 - arg0_a.areaKm2)

  let entry = { candidates, groups }
  national_candidates_cache.set(cache_key, entry)

  //Return statement
  return entry
}


/**
 * Builds or retrieves a 5° × 5° spatial hash grid indexing every polity component bbox for O(1)
 * mathematically exact point-in-other-polity queries.
 *
 * @param {PolityPolygonGroup[]} arg0_groups
 *
 * @returns {Array<PolitySpatialGridEntry[] | null>}
 */
function getOrBuildSpatialGrid (arg0_groups: PolityPolygonGroup[]): Array<PolitySpatialGridEntry[] | null> {
  //Convert from parameters
  let groups = arg0_groups

  //Guard clauses
  let cached = spatial_grid_cache.get(groups)
  if (cached)
    return cached

  //Declare local instance variables
  let grid: Array<PolitySpatialGridEntry[] | null> = new Array(GRID_COLS*GRID_ROWS).fill(null)

  //Function body
  for (let i = 0; i < groups.length; i++) {
    let g = groups[i]
    let sid = g.stateId
    let comps = g.components
    for (let c = 0; c < comps.length; c++) {
      let comp = comps[c]
      let bb = comp.bbox
      let c_min_x = Math.max(0, Math.min(GRID_COLS - 1, Math.floor((bb[0] + 180)*0.2)))
      let c_max_x = Math.max(0, Math.min(GRID_COLS - 1, Math.floor((bb[2] + 180)*0.2)))
      let c_min_y = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor((bb[1] + 90)*0.2)))
      let c_max_y = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor((bb[3] + 90)*0.2)))
      let entry: PolitySpatialGridEntry = { comp, stateId: sid }
      for (let gy = c_min_y; gy <= c_max_y; gy++) {
        let row_off = gy*GRID_COLS
        for (let gx = c_min_x; gx <= c_max_x; gx++) {
          let cell_idx = row_off + gx
          let bucket = grid[cell_idx]
          if (!bucket)
            grid[cell_idx] = [entry]
          else
            bucket.push(entry)
        }
      }
    }
  }
  spatial_grid_cache.set(groups, grid)

  //Return statement
  return grid
}


/**
 * Checks whether a candidate lon/lat lies inside any OTHER polity's bounding box & exterior ring.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {string} arg2_own_state_id
 * @param {PolityPolygonGroup[]} arg3_all_groups
 *
 * @returns {boolean}
 */
export function isPointInAnyOtherPolity (
  arg0_lon: number,
  arg1_lat: number,
  arg2_own_state_id: string,
  arg3_all_groups: PolityPolygonGroup[]
): boolean {
  //Convert from parameters
  let groups = arg3_all_groups
  let lat = arg1_lat
  let lon = arg0_lon
  let own_sid = arg2_own_state_id

  //Guard clauses
  if (!groups || groups.length === 0)
    return false

  //Declare local instance variables
  let grid = getOrBuildSpatialGrid(groups)
  let qx = Math.max(0, Math.min(GRID_COLS - 1, Math.floor((lon + 180)*0.2)))
  let qy = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor((lat + 90)*0.2)))
  let bucket = grid[qy*GRID_COLS + qx]

  if (!bucket)
    return false

  //Function body
  for (let i = 0; i < bucket.length; i++) {
    let entry = bucket[i]
    if (entry.stateId === own_sid)
      continue
    let comp = entry.comp
    let bb = comp.bbox
    if (lon < bb[0] || lon > bb[2] || lat < bb[1] || lat > bb[3])
      continue
    if (comp.ringFlat ? isPointInRingFlat(lon, lat, comp.ringFlat) : isPointInRing(lon, lat, comp.ring))
      return true
  }

  //Return statement
  return false
}


/**
 * Point-in-ring ray-casting test over a flat `[lon0, lat0, lon1, lat1, ...]` Float32Array.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {Float32Array} arg2_ring_flat
 *
 * @returns {boolean}
 */
function isPointInRingFlat (arg0_lon: number, arg1_lat: number, arg2_ring_flat: Float32Array): boolean {
  //Convert from parameters
  let lat = arg1_lat
  let lon = arg0_lon
  let ring = arg2_ring_flat

  //Declare local instance variables
  let inside = false
  let n = ring.length >>> 1

  //Function body
  for (let i = 0, j = n - 1; i < n; j = i++) {
    let xi = ring[i*2]
    let yi = ring[i*2 + 1]
    let xj = ring[j*2]
    let yj = ring[j*2 + 1]
    let intersect = ((yi > lat) !== (yj > lat)) && (lon < ((xj - xi)*(lat - yi))/((yj - yi) || 1e-12) + xi)
    if (intersect)
      inside = !inside
  }

  //Return statement
  return inside
}


/**
 * Point-in-ring ray-casting test in lon/lat coordinates.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {number[][]} arg2_ring
 *
 * @returns {boolean}
 */
export function isPointInRing (arg0_lon: number, arg1_lat: number, arg2_ring: number[][]): boolean {
  //Convert from parameters
  let lat = arg1_lat
  let lon = arg0_lon
  let ring = arg2_ring

  //Declare local instance variables
  let inside = false
  let n = ring.length

  //Function body
  for (let i = 0, j = n - 1; i < n; j = i++) {
    let xi = ring[i][0]
    let yi = ring[i][1]
    let xj = ring[j][0]
    let yj = ring[j][1]
    let intersect = ((yi > lat) !== (yj > lat)) && (lon < ((xj - xi)*(lat - yi))/((yj - yi) || 1e-12) + xi)
    if (intersect)
      inside = !inside
  }

  //Return statement
  return inside
}


/**
 * Computes approximate minimum distance in kilometres from a point to a lon/lat bounding box.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {[number, number, number, number]} arg2_bbox
 *
 * @returns {number}
 */
function minDistanceToBBoxKm (
  arg0_lon: number,
  arg1_lat: number,
  arg2_bbox: [number, number, number, number]
): number {
  let cl_lon = Math.max(arg2_bbox[0], Math.min(arg2_bbox[2], arg0_lon))
  let cl_lat = Math.max(arg2_bbox[1], Math.min(arg2_bbox[3], arg1_lat))

  //Return statement
  return approxDistanceKm(arg0_lon, arg1_lat, cl_lon, cl_lat)
}
