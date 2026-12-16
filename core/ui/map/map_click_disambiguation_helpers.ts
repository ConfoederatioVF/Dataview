import {
  isPointInGeometry,
} from '@framework/geopng/polygon_binning.ts'
import { invertEqualEarth, projectEqualEarth } from '@framework/geopng/equal_earth.ts'
import type { ProjectionType } from '@framework/geopng/types.ts'
import { isGlobePointVisible } from '@framework/stadester/stadester_heuristics'
import type { WorkerBinaryAttributes, WorkerPickTable } from '@framework/stadester/stadester.worker.ts'
import { resolvePickedCity } from './deck_stadester_layers.ts'

export interface GeoSamplePoint {
  coord: [number, number]
  dist_px: number
}

/**
 * Builds geographic `[lng, lat]` probe points around `(screen_x, screen_y)` sorted from centre
 * outwards so touch taps can disambiguate adjacent subadmins, islands, and polities.
 *
 * @param {any} arg0_vp
 * @param {number | undefined} arg1_screen_x
 * @param {number | undefined} arg2_screen_y
 * @param {number} arg3_border_radius
 * @param {ProjectionType | undefined} arg4_projection
 * @param {[number, number] | null} arg5_center_coord
 *
 * @returns {GeoSamplePoint[]}
 */
export function buildTouchGeoSamples (
  arg0_vp: any,
  arg1_screen_x: number | undefined,
  arg2_screen_y: number | undefined,
  arg3_border_radius: number,
  arg4_projection: ProjectionType | undefined,
  arg5_center_coord: [number, number] | null
): GeoSamplePoint[] {
  //Convert from parameters
  let vp = arg0_vp
  let sx = arg1_screen_x
  let sy = arg2_screen_y
  let border_radius = arg3_border_radius
  let projection = arg4_projection
  let center_coord = arg5_center_coord

  //Declare local instance variables
  let inner_r: number
  let samples: GeoSamplePoint[] = []

  //Function body
  if (center_coord)
    samples.push({ coord: center_coord, dist_px: 0 })

  if (
    border_radius <= 0 ||
    !vp ||
    typeof vp.unproject !== 'function' ||
    sx === undefined ||
    sy === undefined ||
    !Number.isFinite(sx) ||
    !Number.isFinite(sy)
  ) {
    //Return statement
    return samples
  }

  let pushScreenProbe = function (arg0_dx: number, arg1_dy: number, arg2_dist_px: number) {
    try {
      let pt = vp.unproject([sx! + arg0_dx, sy! + arg1_dy], { targetZ: 0 })
      if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1]))
        return
      let lat = pt[1]
      let lng = pt[0]
      if (projection === 'EqualEarth') {
        let inv = invertEqualEarth(pt[0], pt[1])
        lat = inv[1]
        lng = inv[0]
      }
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng < -180 || lng > 180 || lat < -90 || lat > 90)
        return
      samples.push({ coord: [lng, lat], dist_px: arg2_dist_px })
    } catch {
      //Ignore off-globe unproject probe failures
    }
  }

  inner_r = Math.max(4, border_radius*0.5)
  for (let i = 0; i < 4; i++) {
    let angle = (i*Math.PI)/2
    pushScreenProbe(Math.cos(angle)*inner_r, Math.sin(angle)*inner_r, inner_r)
  }

  for (let i = 0; i < 8; i++) {
    let angle = (i*Math.PI)/4
    pushScreenProbe(Math.cos(angle)*border_radius, Math.sin(angle)*border_radius, border_radius)
  }

  //Return statement
  return samples
}


/**
 * Collects all rendered Stadestér cities within the circular screen-space touch radius around
 * `(screen_x, screen_y)` so closely spaced or occluded markers are reliably disambiguated.
 *
 * @param {object} arg0_options
 * @param {WorkerBinaryAttributes} [arg0_options.binary_attributes]
 * @param {number} arg0_options.disambiguation_radius
 * @param {WorkerPickTable} [arg0_options.pick_table]
 * @param {any[]} [arg0_options.points]
 * @param {ProjectionType} [arg0_options.projection]
 * @param {number} arg0_options.screen_x
 * @param {number} arg0_options.screen_y
 * @param {any} arg0_options.vp
 *
 * @returns {Array<{ city: any; coord: [number, number] | null; edge_dist: number }>}
 */
export function collectNearbyStadesterCities (arg0_options: {
  binary_attributes?: WorkerBinaryAttributes
  disambiguation_radius: number
  pick_table?: WorkerPickTable
  points?: any[]
  projection?: ProjectionType
  screen_x: number
  screen_y: number
  vp: any
}): Array<{ city: any; coord: [number, number] | null; edge_dist: number }> {
  //Convert from parameters
  let binary_attrs = arg0_options.binary_attributes
  let disambiguation_radius = arg0_options.disambiguation_radius
  let pick_table = arg0_options.pick_table
  let points = arg0_options.points || []
  let projection = arg0_options.projection
  let sx = arg0_options.screen_x
  let sy = arg0_options.screen_y
  let vp = arg0_options.vp

  //Guard clauses
  if (!vp || typeof vp.project !== 'function')
    return []

  //Declare local instance variables
  let has_world_bbox = false
  let hits: Array<{ city: any; coord: [number, number] | null; edge_dist: number }> = []
  let is_equal_earth = projection === 'EqualEarth'
  let is_globe = projection === 'Globe'
  let max_wx = -Infinity
  let max_wy = -Infinity
  let min_wx = Infinity
  let min_wy = Infinity

  //Function body
  if (!is_globe && typeof vp.unproject === 'function') {
    let pad = disambiguation_radius + 48
    let corners: [number, number][] = [
      [sx - pad, sy - pad],
      [sx + pad, sy - pad],
      [sx - pad, sy + pad],
      [sx + pad, sy + pad],
    ]
    let valid_corners = 0
    for (let i = 0; i < 4; i++) {
      try {
        let uw = vp.unproject(corners[i], { targetZ: 0 })
        if (uw && Number.isFinite(uw[0]) && Number.isFinite(uw[1])) {
          min_wx = Math.min(min_wx, uw[0])
          max_wx = Math.max(max_wx, uw[0])
          min_wy = Math.min(min_wy, uw[1])
          max_wy = Math.max(max_wy, uw[1])
          valid_corners++
        }
      } catch {
        //Ignore corner unproject errors
      }
    }
    if (valid_corners === 4 && (max_wx - min_wx) < 180)
      has_world_bbox = true
  }

  let evaluateWorldPoint = function (arg0_wx: number, arg1_wy: number, arg2_radius_px: number): number | null {
    if (!Number.isFinite(arg0_wx) || !Number.isFinite(arg1_wy))
      return null
    if (has_world_bbox && (arg0_wx < min_wx || arg0_wx > max_wx || arg1_wy < min_wy || arg1_wy > max_wy))
      return null
    if (is_globe && !isGlobePointVisible(arg0_wx, arg1_wy, vp, -0.005))
      return null
    try {
      let scr = vp.project(is_equal_earth ? [arg0_wx, arg1_wy, 0] : [arg0_wx, arg1_wy])
      if (!scr || !Number.isFinite(scr[0]) || !Number.isFinite(scr[1]))
        return null
      let center_dist = Math.hypot(scr[0] - sx, scr[1] - sy)
      let eff_r = Math.max(Number(arg2_radius_px) || 0, 2)
      let edge_dist = Math.max(0, center_dist - eff_r)
      if (edge_dist <= disambiguation_radius)
        return edge_dist
    } catch {
      //Ignore off-projection city coordinates
    }
    return null
  }

  if (binary_attrs && binary_attrs.length > 0 && binary_attrs.positions) {
    let len = binary_attrs.length
    let pos = binary_attrs.positions
    let radii = binary_attrs.radii
    for (let i = 0; i < len; i++) {
      let edge_dist = evaluateWorldPoint(pos[i*3], pos[i*3 + 1], radii ? radii[i] : 3)
      if (edge_dist === null)
        continue
      let city_obj = resolvePickedCity(i, points, pick_table)
      if (!city_obj)
        continue
      hits.push({ city: city_obj, coord: resolveCityCoord(city_obj), edge_dist })
    }
  } else if (points.length > 0) {
    for (let i = 0; i < points.length; i++) {
      let pt = points[i]
      if (!pt || !pt.position)
        continue
      let edge_dist = evaluateWorldPoint(pt.position[0], pt.position[1], pt.pixelRadius || 3)
      if (edge_dist === null)
        continue
      hits.push({ city: pt, coord: resolveCityCoord(pt), edge_dist })
    }
  }

  //Return statement
  return hits
}


/**
 * Computes an enclosing `[min_lng, min_lat, max_lng, max_lat]` bbox for geographic probe samples,
 * returning `null` if empty or spanning the antimeridian.
 *
 * @param {GeoSamplePoint[]} arg0_samples
 *
 * @returns {[number, number, number, number] | null}
 */
export function computeGeoSamplesBBox (
  arg0_samples: GeoSamplePoint[]
): [number, number, number, number] | null {
  //Convert from parameters
  let samples = arg0_samples

  //Guard clauses
  if (!samples || samples.length === 0)
    return null

  //Declare local instance variables
  let max_lat = -90
  let max_lng = -180
  let min_lat = 90
  let min_lng = 180

  //Function body
  for (let i = 0; i < samples.length; i++) {
    let [lng, lat] = samples[i].coord
    min_lng = Math.min(min_lng, lng)
    max_lng = Math.max(max_lng, lng)
    min_lat = Math.min(min_lat, lat)
    max_lat = Math.max(max_lat, lat)
  }

  if ((max_lng - min_lng) > 180)
    return null

  //Return statement
  return [min_lng, min_lat, max_lng, max_lat]
}


/**
 * Tests geographic `[lng, lat]` point containment with fast bounding-box precheck.
 *
 * @param {number} arg0_lng
 * @param {number} arg1_lat
 * @param {any} arg2_feat
 *
 * @returns {boolean}
 */
export function featureContainsLngLat (arg0_lng: number, arg1_lat: number, arg2_feat: any): boolean {
  //Convert from parameters
  let feat = arg2_feat
  let lat = arg1_lat
  let lng = arg0_lng

  //Guard clauses
  if (!feat || !feat.geometry)
    return false
  let g_type = feat.geometry.type
  if (g_type !== 'Polygon' && g_type !== 'MultiPolygon')
    return false
  if (Array.isArray(feat.bbox) && feat.bbox.length >= 4) {
    let [min_x, min_y, max_x, max_y] = feat.bbox
    if (lng < min_x || lng > max_x || lat < min_y || lat > max_y)
      return false
  }

  //Return statement
  return isPointInGeometry(lng, lat, feat.geometry)
}


/**
 * Fast O(1) bounding-box intersection precheck between a GeoJSON feature and a sample bbox.
 *
 * @param {any} arg0_feat
 * @param {[number, number, number, number] | null} arg1_bbox
 *
 * @returns {boolean}
 */
export function featureIntersectsGeoBBox (
  arg0_feat: any,
  arg1_bbox: [number, number, number, number] | null
): boolean {
  //Convert from parameters
  let bbox = arg1_bbox
  let feat = arg0_feat

  //Guard clauses
  if (!bbox || !feat || !Array.isArray(feat.bbox) || feat.bbox.length < 4)
    return true

  //Declare local instance variables
  let [f_min_x, f_min_y, f_max_x, f_max_y] = feat.bbox
  if (f_min_x > f_max_x || (f_max_x - f_min_x) > 180)
    return true

  //Return statement
  return !(f_max_x < bbox[0] || f_min_x > bbox[2] || f_max_y < bbox[1] || f_min_y > bbox[3])
}


/**
 * Returns the first probe sample in `arg1_samples` contained inside `arg0_feat`, using `arg2_bbox` to skip disjoint features.
 *
 * @param {any} arg0_feat
 * @param {GeoSamplePoint[]} arg1_samples
 * @param {[number, number, number, number] | null} arg2_bbox
 *
 * @returns {GeoSamplePoint | null}
 */
export function findFirstMatchingGeoSample (
  arg0_feat: any,
  arg1_samples: GeoSamplePoint[],
  arg2_bbox: [number, number, number, number] | null
): GeoSamplePoint | null {
  //Convert from parameters
  let bbox = arg2_bbox
  let feat = arg0_feat
  let samples = arg1_samples

  //Guard clauses
  if (!feat || samples.length === 0)
    return null
  if (!featureIntersectsGeoBBox(feat, bbox))
    return null

  //Function body
  for (let i = 0; i < samples.length; i++) {
    let sample = samples[i]
    if (featureContainsLngLat(sample.coord[0], sample.coord[1], feat))
      return sample
  }

  //Return statement
  return null
}


/**
 * Checks whether a polygon feature represents the default NaturalEarth ISO3 country mask rather than an Atlas polity/subadmin entity.
 *
 * @param {any} arg0_feat
 *
 * @returns {boolean}
 */
export function isIso3MaskFeature (arg0_feat: any): boolean {
  //Convert from parameters
  let feat = arg0_feat
  let raw = feat?.raw_feature || feat

  //Return statement
  return Boolean(feat?.properties?.is_iso3_mask || raw?.properties?.is_iso3_mask)
}


/**
 * Resolves category label, sort priority, and layer type tag for a country, historical polity,
 * ISO3 mask, custom vector, or subadmin polygon.
 *
 * @param {any} arg0_feat
 * @param {boolean} arg1_is_hist
 * @param {boolean} arg2_is_subadmin
 * @param {any} arg3_t
 *
 * @returns {{ categoryLabel: string; icon: string; sortOrder: number; typeTag: string }}
 */
export function resolveBorderCandidateMeta (
  arg0_feat: any,
  arg1_is_hist: boolean,
  arg2_is_subadmin: boolean,
  arg3_t: any
): { categoryLabel: string; icon: string; sortOrder: number; typeTag: string } {
  //Convert from parameters
  let feat = arg0_feat
  let is_hist = arg1_is_hist
  let is_subadmin = arg2_is_subadmin
  let t = arg3_t

  //Declare local instance variables
  let adm_lvl: number
  let is_hist_entity: boolean
  let props = feat?.properties || {}

  //Function body
  if (props.is_drawn) {
    return {
      categoryLabel: t?.mapPanels?.disambiguation?.drawnPolygon || 'Drawn Region',
      icon: 'flag',
      sortOrder: 7,
      typeTag: 'drawn',
    }
  }
  if (props.is_custom) {
    return {
      categoryLabel: t?.mapPanels?.disambiguation?.customLayer || 'Custom Layer',
      icon: 'flag',
      sortOrder: 6,
      typeTag: 'custom',
    }
  }
  if (props.is_iso3_mask) {
    return {
      categoryLabel: t?.mapPanels?.disambiguation?.mask || 'Mask',
      icon: 'flag',
      sortOrder: 5,
      typeTag: 'mask',
    }
  }

  adm_lvl = props.adm_level !== undefined ? Number(props.adm_level) : NaN
  if (adm_lvl === 3 || /^adm3_/.test(String(feat?.id || '')))
    return { categoryLabel: 'ADM3', icon: 'flag', sortOrder: 3, typeTag: 'adm' }
  if (adm_lvl === 2 || /^adm2_/.test(String(feat?.id || '')))
    return { categoryLabel: 'ADM2', icon: 'flag', sortOrder: 2, typeTag: 'adm' }
  if (adm_lvl === 1 || /^adm1_/.test(String(feat?.id || '')))
    return { categoryLabel: 'ADM1', icon: 'flag', sortOrder: 1, typeTag: 'adm' }
  if (adm_lvl === 0) {
    return {
      categoryLabel: t?.mapPanels?.disambiguation?.polity || 'Polity',
      icon: 'flag',
      sortOrder: 0,
      typeTag: 'border',
    }
  }

  is_hist_entity = Boolean(
    (is_hist && !is_subadmin) ||
    props.keyframes !== undefined ||
    props.gwcode !== undefined ||
    props.is_historical
  )
  if (is_hist_entity) {
    return {
      categoryLabel: t?.mapPanels?.disambiguation?.polity || 'Polity',
      icon: 'flag',
      sortOrder: 0,
      typeTag: 'border',
    }
  }

  //Return statement
  return {
    categoryLabel: t?.mapPanels?.disambiguation?.mask || 'Mask',
    icon: 'flag',
    sortOrder: 5,
    typeTag: 'mask',
  }
}


/**
 * Resolves city coordinates `[lon, lat]` when present on a CityPoint object.
 *
 * @param {any} arg0_city
 *
 * @returns {[number, number] | null}
 */
export function resolveCityCoord (arg0_city: any): [number, number] | null {
  //Convert from parameters
  let city = arg0_city

  //Guard clauses
  if (!city)
    return null

  //Declare local instance variables
  let coords = city.coords
  let raw = city.rawCoords

  //Function body
  if (raw && Number.isFinite(raw[0]) && Number.isFinite(raw[1]))
    return [raw[0], raw[1]]
  if (coords && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
    if (Math.abs(coords[0]) > 90 && Math.abs(coords[1]) <= 90)
      return [coords[0], coords[1]]
    return [coords[1], coords[0]]
  }

  //Return statement
  return null
}


/**
 * Computes screen-space edge distance in pixels from `(screen_x, screen_y)` to a city coordinate.
 *
 * @param {any} arg0_vp
 * @param {any} arg1_city
 * @param {number | undefined} arg2_screen_x
 * @param {number | undefined} arg3_screen_y
 * @param {ProjectionType | undefined} arg4_projection
 *
 * @returns {number | null}
 */
export function resolveCityScreenDistPx (
  arg0_vp: any,
  arg1_city: any,
  arg2_screen_x: number | undefined,
  arg3_screen_y: number | undefined,
  arg4_projection: ProjectionType | undefined
): number | null {
  //Convert from parameters
  let vp = arg0_vp
  let city = arg1_city
  let sx = arg2_screen_x
  let sy = arg3_screen_y
  let projection = arg4_projection

  //Guard clauses
  if (!vp || typeof vp.project !== 'function' || sx === undefined || sy === undefined || !Number.isFinite(sx) || !Number.isFinite(sy))
    return null
  let coord = resolveCityCoord(city)
  if (!coord)
    return null

  //Function body
  let px = coord[0]
  let py = coord[1]
  if (projection === 'Globe' && !isGlobePointVisible(px, py, vp, -0.005))
    return null
  if (projection === 'EqualEarth') {
    let proj = projectEqualEarth(px, py)
    px = proj[0]
    py = proj[1]
  }
  try {
    let scr = vp.project(projection === 'EqualEarth' ? [px, py, 0] : [px, py])
    if (!scr || !Number.isFinite(scr[0]) || !Number.isFinite(scr[1]))
      return null
    let center_dist = Math.hypot(scr[0] - sx, scr[1] - sy)
    let eff_r = Math.max(Number(city?.pixelRadius) || 0, 2)
    return Math.max(0, center_dist - eff_r)
  } catch {
    return null
  }
}


/**
 * Resolves human-readable category suffix for an rSNA areal mask corpus.
 *
 * @param {any} arg0_feat
 * @param {any} arg1_t
 *
 * @returns {string}
 */
export function resolveRsnaCategoryLabel (arg0_feat: any, arg1_t: any): string {
  //Convert from parameters
  let feat = arg0_feat
  let t = arg1_t

  //Declare local instance variables
  let corpus = feat?.properties?.corpus
  let raw_lbl: any

  //Function body
  if (corpus === 'gc')
    return t?.rsna?.globalCollaboratory || 'Global Collaboratory'
  if (corpus === 'brm')
    return t?.rsna?.brMitchell || 'BR Mitchell'
  if (corpus === 'wid')
    return t?.rsna?.wid || 'WID'
  raw_lbl = feat?.properties?.mask_source_label
  if (typeof raw_lbl === 'string' && raw_lbl.trim())
    return raw_lbl.replace(/\s*Areal Mask$/i, '').trim()

  //Return statement
  return 'rSNA'
}
