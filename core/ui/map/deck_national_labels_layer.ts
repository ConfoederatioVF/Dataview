/**
 * Atlas National Labels builder supporting both:
 * 1. Settlements ENABLED: strictly lower-priority, non-displacing Pass 2 for acapital polities
 *    and significant/sea-facing exclaves rendered as colour-coded <=5-character round-bracketed
 *    abbreviations (e.g. `(UK)`, `(US)`, `(Fr.)`, `(De.)`) without capital underlines.
 * 2. Settlements DISABLED: standalone national labels (`shortenPolityName`) for primary territories
 *    plus <=5-character round-bracketed exclave abbreviations, sharing the exact Stadestér
 *    screenspace collision engine and Karla visual hierarchy.
 *
 * @module core/ui/map/deck_national_labels_layer
 */

import { COORDINATE_SYSTEM, OrbitViewport, WebMercatorViewport } from '@deck.gl/core'
import { IconLayer, TextLayer } from '@deck.gl/layers'
import { projectEqualEarth } from '@framework/geopng/equal_earth.ts'
import { calculateGeodesicArea } from '@framework/geopng/polygon_area.ts'
import { SmoothGlobeViewport } from '@framework/stadester/SmoothGlobeViewport.ts'
import { calcMercatorYFast } from '@framework/stadester/stadester_subquad.ts'
import {
  formatSecondaryNationalLabel,
  shortenPolityName,
} from '@framework/atlas/polity_short_names.ts'
import {
  getBinaryFeatureString,
  type SubadminBinarySlice,
} from '@framework/atlas/dvsb_format.ts'
import type { ProjectionType, StadesterConfig } from '@framework/geopng/types.ts'
import { computeCssColourLuminance, parseCssColour } from '@framework/utils/colour_utils.ts'
import {
  calcLabelFontSizePx,
  calcLabelHalfHeightPx,
  estimateStringLabelWidthPx,
  LABEL_COLLISION_PAD_X,
  LABEL_COLLISION_PAD_Y,
} from '@framework/stadester/stadester_label_metrics.ts'
import { GlobeAntipodeCullExtension } from './layers/GlobeAntipodeCullExtension'
import { getCapitalColorRgba } from './deck_layer_palette_utils.ts'
import {
  ensureStadesterLabelAtlasForItems,
  type StadesterLabelSpriteRequest,
} from './deck_stadester_label_atlas.ts'
import type { ScreenspaceOccupiedBox } from './stadester_label_screenspace_filter.ts'

export interface NationalLabelCandidate {
  areaKm2: number
  bbox: [number, number, number, number] // [minLon, minLat, maxLon, maxLat]
  capitalColor: string
  isExclave: boolean
  isPrimaryStandalone: boolean
  key: string
  lat: number
  lon: number
  polityName: string
  shortName: string
  stateId: string
}

interface PolygonComponentInfo {
  areaKm2: number
  bbox: [number, number, number, number]
  centroidLat: number
  centroidLon: number
  ring: number[][]
}

interface PolityPolygonGroup {
  color: string
  components: PolygonComponentInfo[]
  name: string
  stateId: string
  totalAreaKm2: number
}

let DEG_TO_RAD = Math.PI/180
let EMPTY_EXTENSIONS: any[] = []
let EXCLAVE_COASTAL_BUFFER_KM = 220
let EXCLAVE_ISOLATED_MIN_KM2 = 1500
let EXCLAVE_ISOLATED_MIN_DIST_KM = 450
let EXCLAVE_MAJOR_MIN_KM2 = 25000
let EXCLAVE_MAX_PER_POLITY = 5
let EXCLAVE_SAME_POLITY_MIN_SCREEN_PX = 190
let FLAT_LABEL_PARAMS: any = {
  cullMode: 'none',
  depthCompare: 'always',
  depthMask: false,
  depthTest: false,
  depthWriteEnabled: false,
}
let GLOBE_ANTIPODE_EXTENSIONS: any[] = [new GlobeAntipodeCullExtension({ cullThreshold: -0.005 })]
let persistent_nat_charset: string[] | null = null
let persistent_nat_charset_set: Set<string> | null = null


/**
 * Returns a persistent character set for the National Labels TextLayer.
 *
 * @param {any[]} arg0_items
 *
 * @returns {string[]}
 */
function getNationalLabelCharset (arg0_items: any[]): string[] {
  //Convert from parameters
  let items = arg0_items

  //Function body
  if (!persistent_nat_charset || !persistent_nat_charset_set) {
    let chars: string[] = []
    let cset = new Set<string>()
    for (let cp = 0x0020; cp <= 0x007E; cp++) {
      let ch = String.fromCharCode(cp)
      chars.push(ch)
      cset.add(ch)
    }
    for (let cp = 0x00A0; cp <= 0x024F; cp++) {
      let ch = String.fromCharCode(cp)
      chars.push(ch)
      cset.add(ch)
    }
    persistent_nat_charset = chars
    persistent_nat_charset_set = cset
  }
  let extra: string[] | null = null
  for (let i = 0; i < items.length; i++) {
    let s = items[i]?.shortName
    if (!s)
      continue
    for (let c = 0; c < s.length; c++) {
      let ch = s[c]
      if (!persistent_nat_charset_set.has(ch)) {
        persistent_nat_charset_set.add(ch)
        if (!extra)
          extra = []
        extra.push(ch)
      }
    }
  }
  if (extra)
    persistent_nat_charset = [...persistent_nat_charset, ...extra]

  //Return statement
  return persistent_nat_charset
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
function isPointInRing (arg0_lon: number, arg1_lat: number, arg2_ring: number[][]): boolean {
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

  let addRingForPolity = (
    arg0_key: string,
    arg1_state_id: string,
    arg2_name: string,
    arg3_color: string,
    arg4_ring: number[][]
  ) => {
    let comp = analyseExteriorRing(arg4_ring)
    if (!comp || comp.areaKm2 < 120)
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
    grp.components.push(comp)
    grp.totalAreaKm2 += comp.areaKm2
  }

  //Function body
  //Path A: Binary DVSB slice (high-performance ADM0 / unified borders)
  let bin: SubadminBinarySlice | undefined = borders_data.binary
  if (bin && bin.feature_count > 0 && bin.positions && bin.feature_poly_starts && bin.poly_ring_starts && bin.ring_vert_starts) {
    let f_count = bin.feature_count
    for (let f = 0; f < f_count; f++) {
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
        if (v_end - v_start < 3)
          continue
        let ring: number[][] = []
        //Subsample huge coastlines mildly (>400 vertices) for instant O(1) area/centroid checks
        let v_count = v_end - v_start
        let stride = v_count > 400 ? Math.max(1, Math.floor(v_count/240)) : 1
        for (let v = v_start; v < v_end; v += stride) {
          ring.push([bin.positions[v*2], bin.positions[v*2 + 1]])
        }
        if (ring.length >= 3)
          addRingForPolity(key, sid, name, color_str, ring)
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
 * Projects a single `(lon, lat)` coordinate into screen pixels `(sx, sy)` matching the live Deck.gl camera.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {ProjectionType} arg2_projection
 * @param {any} arg3_view_state
 * @param {number} arg4_vw
 * @param {number} arg5_vh
 * @param {any} arg6_vp_cache
 *
 * @returns {[number, number] | null}
 */
function projectLonLatToScreen (
  arg0_lon: number,
  arg1_lat: number,
  arg2_projection: ProjectionType,
  arg3_view_state: any,
  arg4_vw: number,
  arg5_vh: number,
  arg6_vp_cache: { globe?: any; merc?: any; orbit?: any }
): [number, number] | null {
  //Convert from parameters
  let lat = arg1_lat
  let lon = arg0_lon
  let projection = arg2_projection
  let vh = arg5_vh
  let view_state = arg3_view_state
  let vp_cache = arg6_vp_cache
  let vw = arg4_vw

  //Function body
  if (projection === 'Globe') {
    if (!vp_cache.globe) {
      vp_cache.globe = new SmoothGlobeViewport({
        altitude: Number.isFinite(view_state?.altitude) ? view_state.altitude : 1.5,
        bearing: Number.isFinite(view_state?.bearing) ? view_state.bearing : 0,
        height: vh,
        latitude: Number.isFinite(view_state?.latitude) ? view_state.latitude : 20,
        longitude: Number.isFinite(view_state?.longitude) ? view_state.longitude : 0,
        pitch: Number.isFinite(view_state?.pitch) ? view_state.pitch : 0,
        position: view_state?.position,
        width: vw,
        zoom: Number.isFinite(view_state?.zoom) ? view_state.zoom : 1.2,
      })
    }
    let cam = vp_cache.globe.cameraPosition
    if (cam) {
      let cam_len = Math.hypot(cam[0], cam[1], cam[2])
      if (cam_len > 0.001) {
        let lam = lon*DEG_TO_RAD
        let phi = lat*DEG_TO_RAD
        let cphi = Math.cos(phi)
        let dot = Math.sin(lam)*cphi*(cam[0]/cam_len) - Math.cos(lam)*cphi*(cam[1]/cam_len) + Math.sin(phi)*(cam[2]/cam_len)
        if (dot - 256/cam_len < -0.005)
          return null
      }
    }
    let gp = vp_cache.globe.project([lon, lat])
    return gp && Number.isFinite(gp[0]) && Number.isFinite(gp[1]) ? [gp[0], gp[1]] : null
  }

  if (projection === 'EqualEarth' || projection === 'Equirectangular') {
    let px = lon
    let py = lat
    if (projection === 'EqualEarth') {
      let eq = projectEqualEarth(lon, lat)
      px = eq[0]
      py = eq[1]
    }
    let raw_zoom = Array.isArray(view_state.zoom) ? view_state.zoom[0] : view_state.zoom
    let rot_x = Number.isFinite(view_state.rotationX) ? view_state.rotationX : 0
    let rot_o = Number.isFinite(view_state.rotationOrbit) ? view_state.rotationOrbit : 0
    if (Math.abs(rot_x) <= 1e-4 && Math.abs(rot_o) <= 1e-4) {
      let scale = Math.pow(2, Number.isFinite(raw_zoom) ? raw_zoom : 1)
      let tx = Number.isFinite(view_state.target?.[0]) ? view_state.target[0] : 0
      let ty = Number.isFinite(view_state.target?.[1]) ? view_state.target[1] : 0
      return [vw*0.5 + (px - tx)*scale, vh*0.5 - (py - ty)*scale]
    }
    if (!vp_cache.orbit) {
      vp_cache.orbit = new OrbitViewport({
        height: vh,
        orbitAxis: 'Y',
        rotationOrbit: rot_o,
        rotationX: rot_x,
        target: [view_state.target?.[0] || 0, view_state.target?.[1] || 0, view_state.target?.[2] || 0],
        width: vw,
        zoom: Number.isFinite(raw_zoom) ? raw_zoom : 1,
      })
    }
    let op = vp_cache.orbit.project([px, py, 0])
    return op && Number.isFinite(op[0]) && Number.isFinite(op[1]) ? [op[0], op[1]] : null
  }

  //Mercator
  let pitch = Math.max(0, Math.min(85, Number.isFinite(view_state.pitch) ? view_state.pitch : 0))
  let bearing = Number.isFinite(view_state.bearing) ? view_state.bearing : 0
  let zoom = Number.isFinite(view_state.zoom) ? view_state.zoom : 1.2
  if (pitch === 0 && bearing === 0) {
    let ws = 512*Math.pow(2, zoom)
    let c_lng = Number.isFinite(view_state.longitude) ? view_state.longitude : 0
    let c_my = calcMercatorYFast(Number.isFinite(view_state.latitude) ? view_state.latitude : 20)
    return [vw*0.5 + (lon - c_lng)*(ws/360), vh*0.5 + (calcMercatorYFast(lat) - c_my)*ws]
  }
  if (!vp_cache.merc) {
    vp_cache.merc = new WebMercatorViewport({
      bearing,
      height: vh,
      latitude: Number.isFinite(view_state.latitude) ? view_state.latitude : 20,
      longitude: Number.isFinite(view_state.longitude) ? view_state.longitude : 0,
      pitch,
      width: vw,
      zoom,
    })
  }
  let mp = vp_cache.merc.project([lon, lat, 0])
  return mp && Number.isFinite(mp[0]) && Number.isFinite(mp[1]) ? [mp[0], mp[1]] : null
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
function isPointInAnyOtherPolity (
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

  //Function body
  for (let i = 0; i < groups.length; i++) {
    let g = groups[i]
    if (g.stateId === own_sid)
      continue
    for (let c = 0; c < g.components.length; c++) {
      let comp = g.components[c]
      let [x0, y0, x1, y1] = comp.bbox
      if (lon < x0 || lon > x1 || lat < y0 || lat > y1)
        continue
      if (isPointInRing(lon, lat, comp.ring))
        return true
    }
  }

  //Return statement
  return false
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
  return Math.hypot(dx, dy)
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
  return approxDistanceKm(arg0_lon, arg1_lat, cl_lon, cl_lat)
}


export interface BuildNationalLabelsLayerOptions {
  bordersData: any
  excludedScreenBoxes?: ScreenspaceOccupiedBox[]
  fontReady?: boolean
  isLightMode?: boolean
  lockedCityBoxes: ScreenspaceOccupiedBox[]
  matchedCapitalByName?: Map<string, [number, number]>
  matchedCapitalByStateId: Map<string, [number, number]>
  matchedCapitalNames: Set<string>
  outOccupiedBoxes?: ScreenspaceOccupiedBox[]
  projection: ProjectionType
  settlementsEnabled: boolean
  stadesterConfig?: StadesterConfig
  viewState?: any
  viewport?: { height: number; width: number } | null
}


/**
 * Builds the Deck.gl `TextLayer` for Atlas National Labels:
 * - When Settlements are enabled: renders ONLY the lower-priority, strictly non-displacing pass
 *   for acapital polities and significant/sea-facing exclaves as colour-coded <=5-char `(Abbrev)` labels.
 * - When Settlements are disabled: renders standalone shortened national names for primary polities
 *   plus <=5-char `(Abbrev)` labels for detached exclaves.
 *
 * @param {BuildNationalLabelsLayerOptions} arg0_options
 *
 * @returns {any[]}
 */
export function buildNationalLabelsLayers (arg0_options: BuildNationalLabelsLayerOptions): any[] {
  //Convert from parameters
  let borders_data = arg0_options.bordersData
  let excluded_boxes = arg0_options.excludedScreenBoxes || []
  let font_ready = Boolean(arg0_options.fontReady)
  let locked_city_boxes = arg0_options.lockedCityBoxes || []
  let matched_cap_by_name = arg0_options.matchedCapitalByName
  let matched_cap_by_sid = arg0_options.matchedCapitalByStateId
  let matched_cap_names = arg0_options.matchedCapitalNames
  let out_occupied_boxes = arg0_options.outOccupiedBoxes
  let projection = arg0_options.projection
  let settlements_enabled = arg0_options.settlementsEnabled
  let stadester_config = arg0_options.stadesterConfig
  let view_state = arg0_options.viewState
  let viewport = arg0_options.viewport

  //Guard clauses
  if (!borders_data || !view_state || !viewport || viewport.width <= 0 || viewport.height <= 0)
    return []

  //Declare local instance variables
  let groups = extractAdm0PolityGroups(borders_data)
  if (groups.length === 0)
    return []

  let is_cartesian = projection === 'EqualEarth' || projection === 'Equirectangular'
  let label_bg_color = stadester_config?.labelBackgroundColor || '#000000'
  let label_bg_lum = computeCssColourLuminance(label_bg_color, 0)
  let label_font_scale = (stadester_config?.labelFontSize !== undefined && Number.isFinite(stadester_config.labelFontSize))
    ? Math.max(0.5, Math.min(2.0, stadester_config.labelFontSize))
    : 1.0
  let label_opacity = (stadester_config?.labelOpacity !== undefined && Number.isFinite(stadester_config.labelOpacity))
    ? Math.max(0, Math.min(1, stadester_config.labelOpacity))
    : 1.0
  let parsed_bg = parseCssColour(label_bg_color) || { a: 1, b: 0, g: 0, has_explicit_alpha: false, r: 0 }
  let is_light_label_bg = parsed_bg.a >= 0.35 && label_bg_lum >= 140
  let label_bg_alpha = Math.max(0, Math.min(255, Math.round(230*parsed_bg.a*label_opacity)))
  let label_bg_rgba: [number, number, number, number] = [parsed_bg.r, parsed_bg.g, parsed_bg.b, label_bg_alpha]
  let use_label_halo = Boolean(stadester_config?.labelHalo)
  let has_label_bg = !use_label_halo && label_bg_alpha > 0
  let coll_pad_x = has_label_bg ? LABEL_COLLISION_PAD_X : 0
  let coll_pad_y = has_label_bg ? LABEL_COLLISION_PAD_Y : 0
  let pad_x = has_label_bg ? 4*label_font_scale : 0
  let pad_y = has_label_bg ? 2*label_font_scale : 0
  let placed_by_polity = new Map<string, Array<[number, number]>>()
  let placed_exclave_counts = new Map<string, number>()
  let vh = viewport.height
  let vw = viewport.width
  let vp_cache: { globe?: any; merc?: any; orbit?: any } = {}

  //Function body
  let candidates: NationalLabelCandidate[] = []

  for (let i = 0; i < groups.length; i++) {
    let grp = groups[i]
    let lower_name = grp.name.toLowerCase()
    let cap_coords = matched_cap_by_sid.get(grp.stateId) || matched_cap_by_name?.get(lower_name) || null
    let has_matched_capital = Boolean(cap_coords || matched_cap_names.has(lower_name))

    //Pre-seed per-polity screenspace anchor with Pass 1 capital so exclaves never duplicate beside the capital
    if (settlements_enabled && cap_coords) {
      let cap_screen = projectLonLatToScreen(cap_coords[0], cap_coords[1], projection, view_state, vw, vh, vp_cache)
      if (cap_screen)
        placed_by_polity.set(lower_name, [cap_screen])
    }

    //Locate which polygon component contains the matched capital (if any); otherwise component 0 is primary
    let primary_comp_idx = 0
    if (cap_coords) {
      for (let c = 0; c < grp.components.length; c++) {
        if (isPointInRing(cap_coords[0], cap_coords[1], grp.components[c].ring)) {
          primary_comp_idx = c
          break
        }
      }
    }

    let primary_comp = grp.components[primary_comp_idx]
    let secondary_abbrev = formatSecondaryNationalLabel(grp.name)

    //1. Primary territory candidate
    if (!settlements_enabled) {
      let anchor_lon = primary_comp.centroidLon
      let anchor_lat = primary_comp.centroidLat
      if (cap_coords && isPointInRing(cap_coords[0], cap_coords[1], primary_comp.ring)) {
        anchor_lon = cap_coords[0]
        anchor_lat = cap_coords[1]
      }
      candidates.push({
        areaKm2: grp.totalAreaKm2,
        bbox: primary_comp.bbox,
        capitalColor: grp.color,
        isExclave: false,
        isPrimaryStandalone: true,
        key: `nat_prim_${grp.stateId}_${i}`,
        lat: anchor_lat,
        lon: anchor_lon,
        polityName: grp.name,
        shortName: shortenPolityName(grp.name),
        stateId: grp.stateId,
      })
    } else if (!has_matched_capital && secondary_abbrev) {
      //Acapital polity when Settlements are enabled -> <=5-char round-bracketed label in lower-priority pass
      candidates.push({
        areaKm2: grp.totalAreaKm2,
        bbox: primary_comp.bbox,
        capitalColor: grp.color,
        isExclave: false,
        isPrimaryStandalone: false,
        key: `nat_acap_${grp.stateId}_${i}`,
        lat: primary_comp.centroidLat,
        lon: primary_comp.centroidLon,
        polityName: grp.name,
        shortName: secondary_abbrev,
        stateId: grp.stateId,
      })
    }

    //2. Detached exclaves (strictly filtering out nearshore coastal/fjord/Arctic islets)
    if (secondary_abbrev && grp.components.length > 1) {
      let kept_exclave_comps: PolygonComponentInfo[] = []
      for (let c = 0; c < grp.components.length; c++) {
        if (c === primary_comp_idx)
          continue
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
          isPrimaryStandalone: false,
          key: `nat_exc_${grp.stateId}_${c}`,
          lat: comp.centroidLat,
          lon: comp.centroidLon,
          polityName: grp.name,
          shortName: secondary_abbrev,
          stateId: grp.stateId,
        })
      }
    }
  }

  //Sort descending by priority: primary standalone labels first, then larger territories/exclaves
  candidates.sort((arg0_a, arg1_b) => {
    if (arg0_a.isPrimaryStandalone !== arg1_b.isPrimaryStandalone)
      return arg0_a.isPrimaryStandalone ? -1 : 1
    return arg1_b.areaKm2 - arg0_a.areaKm2
  })

  //Pre-seed occupancy boxes with EVERY locked Pass 1 city/capital label box so Pass 2 NEVER displaces any city
  let occupied: ScreenspaceOccupiedBox[] = locked_city_boxes.slice()
  let accepted: Array<{
    capitalColor: string
    fontSizePx: number
    isCapital: boolean
    key: string
    pixelOffset: [number, number]
    position: [number, number, number]
    shortName: string
  }> = []

  let collidesWithOccupied = (arg0_x1: number, arg1_y1: number, arg2_x2: number, arg3_y2: number): boolean => {
    for (let k = 0; k < excluded_boxes.length; k++) {
      let ex = excluded_boxes[k]
      if (arg2_x2 > ex.x1 - 4 && arg0_x1 < ex.x2 + 4 && arg3_y2 > ex.y1 - 4 && arg1_y1 < ex.y2 + 4)
        return true
    }
    for (let k = 0; k < occupied.length; k++) {
      let b = occupied[k]
      if (arg1_y1 >= b.y2 + coll_pad_y || arg3_y2 <= b.y1 - coll_pad_y)
        continue
      if (arg0_x1 < b.x2 + coll_pad_x && arg2_x2 > b.x1 - coll_pad_x)
        return true
    }
    return false
  }

  for (let i = 0; i < candidates.length; i++) {
    let cand = candidates[i]
    let polity_key = cand.polityName.toLowerCase()
    if (cand.isExclave && (placed_exclave_counts.get(polity_key) || 0) >= EXCLAVE_MAX_PER_POLITY)
      continue

    let fs = cand.isPrimaryStandalone
      ? calcLabelFontSizePx(cand.areaKm2, label_font_scale)
      : calcLabelFontSizePx(0, label_font_scale)
    let tw = estimateStringLabelWidthPx(cand.shortName, fs, label_font_scale, !has_label_bg)
    let hh = calcLabelHalfHeightPx(fs, label_font_scale, !has_label_bg)

    let screen_pt = projectLonLatToScreen(cand.lon, cand.lat, projection, view_state, vw, vh, vp_cache)
    if (!screen_pt)
      continue

    //Enforce per-polity screenspace separation so archipelagos/nearshore exclaves never spam duplicate polity badges
    if (cand.isExclave) {
      let existing_pts = placed_by_polity.get(polity_key)
      if (existing_pts) {
        let too_close = false
        for (let k = 0; k < existing_pts.length; k++) {
          if (Math.hypot(screen_pt[0] - existing_pts[k][0], screen_pt[1] - existing_pts[k][1]) < EXCLAVE_SAME_POLITY_MIN_SCREEN_PX) {
            too_close = true
            break
          }
        }
        if (too_close)
          continue
      }
    }

    //Test primary interior anchor, then for coastal/sea-facing exclaves probe short outward pixel offsets
    let chosen_sx = screen_pt[0]
    let chosen_sy = screen_pt[1]
    let chosen_off: [number, number] = [0, 0]
    let placed = false

    let tryPlacement = (arg0_sx: number, arg1_sy: number, arg2_ox: number, arg3_oy: number): boolean => {
      let cx = arg0_sx + arg2_ox
      let cy = arg1_sy + arg3_oy
      let x1 = cx - tw*0.5
      let x2 = cx + tw*0.5
      let y1 = cy - hh
      let y2 = cy + hh
      if (x1 < 4 || x2 > vw - 4 || y1 < 4 || y2 > vh - 4)
        return false
      if (collidesWithOccupied(x1, y1, x2, y2))
        return false
      occupied.push({ x1, x2, y1, y2 })
      if (out_occupied_boxes)
        out_occupied_boxes.push({ x1, x2, y1, y2 })
      chosen_sx = cx
      chosen_sy = cy
      chosen_off = [arg2_ox, arg3_oy]
      return true
    }

    placed = tryPlacement(screen_pt[0], screen_pt[1], 0, 0)
    if (!placed && cand.isExclave) {
      let span_x = Math.max(0.5, (cand.bbox[2] - cand.bbox[0])*0.7)
      let span_y = Math.max(0.5, (cand.bbox[3] - cand.bbox[1])*0.7)
      let dir_probes: Array<{ dlat: number; dlon: number; ox: number; oy: number }> = [
        { dlat: 0, dlon: span_x, ox: Math.round(tw*0.55 + 6), oy: 0 },
        { dlat: 0, dlon: -span_x, ox: -Math.round(tw*0.55 + 6), oy: 0 },
        { dlat: span_y, dlon: 0, ox: 0, oy: -Math.round(hh*2 + 4) },
        { dlat: -span_y, dlon: 0, ox: 0, oy: Math.round(hh*2 + 4) },
      ]
      for (let p = 0; p < dir_probes.length; p++) {
        let dp = dir_probes[p]
        if (isPointInAnyOtherPolity(cand.lon + dp.dlon, cand.lat + dp.dlat, cand.stateId, groups))
          continue
        if (tryPlacement(screen_pt[0], screen_pt[1], dp.ox, dp.oy)) {
          placed = true
          break
        }
      }
    }

    if (!placed)
      continue

    let pts_list = placed_by_polity.get(polity_key)
    if (pts_list)
      pts_list.push([chosen_sx, chosen_sy])
    else
      placed_by_polity.set(polity_key, [[chosen_sx, chosen_sy]])
    if (cand.isExclave)
      placed_exclave_counts.set(polity_key, (placed_exclave_counts.get(polity_key) || 0) + 1)

    let px = cand.lon
    let py = cand.lat
    if (projection === 'EqualEarth') {
      let eq = projectEqualEarth(cand.lon, cand.lat)
      px = eq[0]
      py = eq[1]
    }

    accepted.push({
      capitalColor: cand.capitalColor,
      fontSizePx: fs,
      isCapital: true,
      key: cand.key,
      pixelOffset: chosen_off,
      position: [px, py, 0],
      shortName: cand.shortName,
    })
  }

  if (accepted.length === 0)
    return []

  if (Boolean(stadester_config?.labelHalo)) {
    if (label_opacity <= 0)
      return []
    let halo_alpha = parsed_bg.a*(is_light_label_bg ? 0.88 : 0.84)
    let halo_rgb: [number, number, number] = [parsed_bg.r, parsed_bg.g, parsed_bg.b]
    let min_px = Math.max(5, Math.round(9*label_font_scale))
    let reqs: StadesterLabelSpriteRequest[] = new Array(accepted.length)

    for (let i = 0; i < accepted.length; i++) {
      let item = accepted[i]
      let rgba = getCapitalColorRgba(item, stadester_config, undefined, is_light_label_bg)
      reqs[i] = {
        fontSizePx: Math.max(min_px, item.fontSizePx),
        haloAlpha: halo_alpha,
        haloRgb: halo_rgb,
        text: item.shortName,
        textAlpha: (rgba[3]/255)*0.99,
        textRgb: [rgba[0], rgba[1], rgba[2]],
        underline: false,
      }
    }

    let atlas_result = ensureStadesterLabelAtlasForItems(reqs, font_ready, 'national-halo')
    if (!atlas_result)
      return []

    let halo_data: Array<{
      pixelOffset: [number, number]
      position: [number, number, number]
      spriteHeight: number
      spriteKey: string
    }> = []
    for (let i = 0; i < accepted.length; i++) {
      let sprite = atlas_result.entries[i]
      if (!sprite)
        continue
      halo_data.push({
        pixelOffset: accepted[i].pixelOffset,
        position: accepted[i].position,
        spriteHeight: sprite.cssHeight,
        spriteKey: sprite.key,
      })
    }

    if (halo_data.length === 0)
      return []

    //Return statement
    return [
      new IconLayer({
        alphaCutoff: 0.01,
        billboard: true,
        coordinateSystem: is_cartesian ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
        data: halo_data,
        extensions: projection === 'Globe' ? GLOBE_ANTIPODE_EXTENSIONS : EMPTY_EXTENSIONS,
        getIcon: (arg0_d: any) => arg0_d.spriteKey,
        getPixelOffset: (arg0_d: any) => arg0_d.pixelOffset,
        getPosition: (arg0_d: any) => arg0_d.position,
        getSize: (arg0_d: any) => arg0_d.spriteHeight,
        iconAtlas: atlas_result.snapshot.canvas as any,
        iconMapping: atlas_result.snapshot.mapping,
        id: `atlas-national-labels-halo-${projection}`,
        opacity: label_opacity,
        parameters: FLAT_LABEL_PARAMS,
        pickable: false,
        sizeScale: 1,
        sizeUnits: 'pixels',
        textureParameters: {
          magFilter: 'linear',
          minFilter: 'linear',
        } as any,
        updateTriggers: {
          getIcon: [atlas_result.snapshot.version],
          getPixelOffset: [atlas_result.snapshot.version],
          getSize: [atlas_result.snapshot.version],
        },
      }),
    ]
  }

  let layer = new TextLayer({
    id: `atlas-national-labels-${projection}`,
    background: label_bg_alpha > 0,
    backgroundBorderRadius: 2*label_font_scale,
    backgroundPadding: [pad_x, pad_y],
    billboard: true,
    characterSet: getNationalLabelCharset(accepted),
    coordinateSystem: is_cartesian ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
    data: accepted,
    extensions: projection === 'Globe' ? GLOBE_ANTIPODE_EXTENSIONS : EMPTY_EXTENSIONS,
    fontFamily: font_ready ? 'Karla, sans-serif' : 'Karla, Arial, sans-serif',
    fontWeight: 600,
    getAlignmentBaseline: 'center',
    getBackgroundColor: label_bg_rgba,
    getColor: (arg0_d: any) => {
      if (label_opacity <= 0)
        return [0, 0, 0, 0]
      let rgba = getCapitalColorRgba(arg0_d, stadester_config, undefined, is_light_label_bg)
      return label_opacity >= 0.999 ? rgba : [rgba[0], rgba[1], rgba[2], Math.round(rgba[3]*label_opacity)]
    },
    getPixelOffset: (arg0_d: any) => arg0_d.pixelOffset,
    getPosition: (arg0_d: any) => arg0_d.position,
    getSize: (arg0_d: any) => arg0_d.fontSizePx,
    getText: (arg0_d: any) => arg0_d.shortName,
    getTextAnchor: 'middle',
    parameters: FLAT_LABEL_PARAMS,
    pickable: false,
    sizeMinPixels: Math.max(5, Math.round(9*label_font_scale)),
    sizeUnits: 'pixels',
  })

  //Return statement
  return [layer]
}
