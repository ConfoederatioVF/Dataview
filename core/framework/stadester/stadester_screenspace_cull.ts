export {
  selectColumnarScreenspaceIndices,
  type ColumnarScreenspaceOptions,
} from './stadester_columnar_cull.ts'
import { projectEqualEarth } from '../geopng/equal_earth.ts'
import {
  computeViewportBoundingBox,
  projectMercatorCoordinates,
} from './stadester_heuristics.ts'
import {
  getBBoxLonSpan,
  scaleGeoBBox,
  snapGeoBBoxToGrid,
} from './stadester_wire_decoder.ts'

export interface ScreenspaceCityCandidate {
  coords?: [number, number]
  isCapital?: boolean
  is_capital?: boolean
  population: number
}

export interface ScreenspaceFetchBudget {
  areaRatio: number
  exactArea: number
  exactBbox: [number, number, number, number]
  exactLatSpan: number
  exactLonSpan: number
  fetchBbox: [number, number, number, number]
  isZoomedViewport: boolean
  serverMax: number
}

export interface ScreenspaceSelectionOptions {
  globeViewport?: any
  maxCities: number
  preserveCapitals: boolean
  projection: string
  viewState: any
  windowH: number
  windowW: number
}

export interface ScreenspaceSelectionResult<T> {
  bleedCount: number
  exactBbox: [number, number, number, number]
  isScreenspaceFiltered: boolean
  isZoomedViewport: boolean
  onScreenCount: number
  selected: Array<{ city: T; cityIdx: number }>
}


/**
 * Computes the exact viewport bbox, cache-snapped padded fetch bbox, and area-compensated server limit
 * so enforcing `max_cities` in screenspace never under-fills the visible screen.
 *
 * @param {any} arg0_view_state
 * @param {string} arg1_projection
 * @param {number} arg2_window_w
 * @param {number} arg3_window_h
 * @param {number} arg4_max_cities
 *
 * @returns {ScreenspaceFetchBudget}
 */
export function computeViewportFetchBudget (
  arg0_view_state: any,
  arg1_projection: string,
  arg2_window_w: number,
  arg3_window_h: number,
  arg4_max_cities: number
): ScreenspaceFetchBudget {
  //Convert from parameters
  let view_state = arg0_view_state
  let projection = arg1_projection
  let window_w = arg2_window_w
  let window_h = arg3_window_h
  let max_cities = arg4_max_cities

  //Declare local instance variables
  let area_ratio: number
  let exact_area: number
  let exact_bbox = computeViewportBoundingBox(view_state, projection, window_w, window_h, 1.0)
  let exact_lat_span = Math.max(0, exact_bbox[3] - exact_bbox[1])
  let exact_lon_span = getBBoxLonSpan(exact_bbox[0], exact_bbox[2])
  let fetch_area: number
  let fetch_bbox: [number, number, number, number]
  let fetch_lat_span: number
  let fetch_lon_span: number
  let is_zoomed = Boolean(view_state && isZoomedViewportBBox(exact_bbox))
  let padded_bbox: [number, number, number, number]
  let server_max: number

  //Function body
  exact_area = Math.max(1e-4, exact_lon_span*Math.max(1e-4, exact_lat_span))
  padded_bbox = scaleGeoBBox(exact_bbox, 1.28)
  fetch_bbox = snapGeoBBoxToGrid(padded_bbox, exact_lon_span)
  fetch_lon_span = getBBoxLonSpan(fetch_bbox[0], fetch_bbox[2])
  fetch_lat_span = Math.max(1e-4, fetch_bbox[3] - fetch_bbox[1])
  fetch_area = Math.max(exact_area, fetch_lon_span*fetch_lat_span)
  area_ratio = Math.max(1.0, Math.min(2.0, fetch_area/exact_area))
  if (max_cities > 0) {
    let raw_max = Math.min(20000, Math.ceil(max_cities*area_ratio))
    server_max = (max_cities >= 1000) ? Math.min(20000, Math.ceil(raw_max/500)*500) : raw_max
  } else {
    server_max = 0
  }

  //Return statement
  return {
    areaRatio: area_ratio,
    exactArea: exact_area,
    exactBbox: exact_bbox,
    exactLatSpan: exact_lat_span,
    exactLonSpan: exact_lon_span,
    fetchBbox: fetch_bbox,
    isZoomedViewport: is_zoomed,
    serverMax: server_max,
  }
}


/**
 * Returns whether a `(lon, lat)` coordinate falls inside a `[west, south, east, north]` geographic bbox,
 * accounting for antimeridian wrapping (`west > east`).
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {[number, number, number, number]} arg2_bbox
 *
 * @returns {boolean}
 */
export function isCoordInGeoBBox (
  arg0_lon: number,
  arg1_lat: number,
  arg2_bbox: [number, number, number, number]
): boolean {
  //Convert from parameters
  let lon = arg0_lon
  let lat = arg1_lat
  let bbox = arg2_bbox

  //Guard clauses
  if (lat < bbox[1] || lat > bbox[3])
    return false

  //Return statement
  return (bbox[0] <= bbox[2])
    ? (lon >= bbox[0] && lon <= bbox[2])
    : (lon >= bbox[0] || lon <= bbox[2])
}


/**
 * Returns whether an exact viewport bounding box represents a zoomed-in view rather than full world view.
 *
 * @param {[number, number, number, number]} arg0_exact_bbox
 *
 * @returns {boolean}
 */
export function isZoomedViewportBBox (arg0_exact_bbox: [number, number, number, number]): boolean {
  //Convert from parameters
  let exact_bbox = arg0_exact_bbox

  //Declare local instance variables
  let lat_span = exact_bbox[3] - exact_bbox[1]
  let lon_span = getBBoxLonSpan(exact_bbox[0], exact_bbox[2])

  //Return statement
  return lon_span < 300 || lat_span < 130
}


/**
 * Selects up to `maxCities` settlements inside the exact visible viewport (preserving capitals first when enabled),
 * plus a bounded 8% off-screen pan-bleed ring so small drags never clip edges before the next frame.
 *
 * @param {T[]} arg0_cities - Cities sorted descending by population
 * @param {ScreenspaceSelectionOptions} arg1_options
 *
 * @returns {ScreenspaceSelectionResult<T>}
 */
export function selectScreenspaceCities<T extends ScreenspaceCityCandidate> (
  arg0_cities: T[],
  arg1_options: ScreenspaceSelectionOptions
): ScreenspaceSelectionResult<T> {
  //Convert from parameters
  let cities = arg0_cities
  let options = arg1_options

  //Declare local instance variables
  let bleed_count = 0
  let globe_viewport = options.globeViewport
  let is_cartesian = options.projection === 'EqualEarth' || options.projection === 'Equirectangular'
  let is_equal_earth = options.projection === 'EqualEarth'
  let is_globe = options.projection === 'Globe'
  let max_cities = options.maxCities
  let on_screen_count = 0
  let preserve_capitals = options.preserveCapitals
  let projection = options.projection
  let selected: Array<{ city: T; cityIdx: number }> = []
  let view_state = options.viewState
  let window_h = options.windowH
  let window_w = options.windowW

  let exact_bbox = computeViewportBoundingBox(view_state, projection, window_w, window_h, 1.0)
  let is_zoomed = Boolean(view_state && isZoomedViewportBBox(exact_bbox))
  let use_filter = Boolean(view_state && (is_zoomed || is_globe))

  //Guard clauses
  if (!cities || cities.length === 0) {
    return {
      bleedCount: 0,
      exactBbox: exact_bbox,
      isScreenspaceFiltered: use_filter,
      isZoomedViewport: is_zoomed,
      onScreenCount: 0,
      selected,
    }
  }

  //Function body
  if (!use_filter) {
    let selected_flags = (preserve_capitals && max_cities > 0) ? new Uint8Array(cities.length) : null

    if (selected_flags) {
      for (let i = 0; i < cities.length; i++) {
        if (on_screen_count >= max_cities)
          break
        let c = cities[i]
        if (!c || !c.coords || !Number.isFinite(c.coords[0]) || !Number.isFinite(c.coords[1]))
          continue
        if (c.population === undefined || c.population === null || isNaN(c.population) || c.population < 0.01)
          continue
        if (!c.isCapital && !c.is_capital)
          continue

        selected_flags[i] = 1
        selected.push({ city: c, cityIdx: i })
        on_screen_count++
      }
    }

    for (let i = 0; i < cities.length; i++) {
      if (max_cities > 0 && on_screen_count >= max_cities)
        break
      if (selected_flags && selected_flags[i] === 1)
        continue
      let c = cities[i]
      if (!c || !c.coords || !Number.isFinite(c.coords[0]) || !Number.isFinite(c.coords[1]))
        continue
      if (c.population === undefined || c.population === null || isNaN(c.population) || c.population < 0.01)
        continue

      selected.push({ city: c, cityIdx: i })
      on_screen_count++
    }

    //Return statement
    return {
      bleedCount: 0,
      exactBbox: exact_bbox,
      isScreenspaceFiltered: false,
      isZoomedViewport: false,
      onScreenCount: on_screen_count,
      selected,
    }
  }

  let bleed_bbox = computeViewportBoundingBox(view_state, projection, window_w, window_h, 1.08)
  let bleed_px_x = window_w*0.08
  let bleed_px_y = window_h*0.08
  let cam_len = 0
  let cam_nx = 0
  let cam_ny = 0
  let cam_nz = 0
  let deg_to_rad = Math.PI/180
  let horizon_dot = 0
  let max_bleed = (max_cities > 0) ? Math.max(80, Math.round(max_cities*0.25)) : 0
  let mercator_needs_project = Boolean(!is_cartesian && !is_globe && ((view_state.pitch ?? 0) > 0.5 || Math.abs(view_state.bearing ?? 0) > 0.5))
  let scale = Math.pow(2, view_state.zoom ?? 2.8)
  let skip_globe_bbox_precheck = Boolean(is_globe && (view_state.pitch ?? 0) > 15)
  let target = view_state.target || [0, 0, 0]

  if (is_globe && globe_viewport) {
    let cam_pos = globe_viewport.cameraPosition
    cam_len = Math.hypot(cam_pos[0], cam_pos[1], cam_pos[2])
    if (cam_len > 0.001) {
      cam_nx = cam_pos[0]/cam_len
      cam_ny = cam_pos[1]/cam_len
      cam_nz = cam_pos[2]/cam_len
      horizon_dot = 256/cam_len
    }
  }

  //Classify point: 0 = outside bleed, 1 = bleed strip, 2 = exact visible screen
  let classifyCity = function (arg0_lat: number, arg1_lon: number): number {
    let c_lat = arg0_lat
    let c_lon = arg1_lon

    if (is_globe) {
      if (!skip_globe_bbox_precheck && !isCoordInGeoBBox(c_lon, c_lat, bleed_bbox))
        return 0

      let v_globe_dot = 1.0
      if (cam_len > 0.001) {
        let lambda = c_lon*deg_to_rad
        let phi = c_lat*deg_to_rad
        let cos_phi = Math.cos(phi)
        let dot = Math.sin(lambda)*cos_phi*cam_nx - Math.cos(lambda)*cos_phi*cam_ny + Math.sin(phi)*cam_nz
        v_globe_dot = dot - horizon_dot
        if (v_globe_dot < -0.03)
          return 0
      }

      if (globe_viewport) {
        let proj = globe_viewport.project([c_lon, c_lat])
        let sx = proj[0]
        let sy = proj[1]
        if (!Number.isFinite(sx) || !Number.isFinite(sy))
          return 0
        if (sx < -bleed_px_x || sx > window_w + bleed_px_x || sy < -bleed_px_y || sy > window_h + bleed_px_y)
          return 0
        if (v_globe_dot >= -0.005 && sx >= 0 && sx <= window_w && sy >= 0 && sy <= window_h)
          return 2
        return 1
      }

      return (v_globe_dot >= -0.005) ? 2 : 1
    }

    if (!isCoordInGeoBBox(c_lon, c_lat, bleed_bbox))
      return 0

    if (is_cartesian) {
      let px = c_lon
      let py = c_lat
      if (is_equal_earth) {
        let projected = projectEqualEarth(c_lon, c_lat)
        px = projected[0]
        py = projected[1]
      }
      if (!Number.isFinite(px) || !Number.isFinite(py))
        return 0
      let sx = window_w/2 + (px - target[0])*scale
      let sy = window_h/2 - (py - target[1])*scale
      if (sx < -bleed_px_x || sx > window_w + bleed_px_x || sy < -bleed_px_y || sy > window_h + bleed_px_y)
        return 0
      return (sx >= 0 && sx <= window_w && sy >= 0 && sy <= window_h) ? 2 : 1
    }

    if (!mercator_needs_project)
      return isCoordInGeoBBox(c_lon, c_lat, exact_bbox) ? 2 : 1

    let proj = projectMercatorCoordinates(c_lon, c_lat, view_state, window_w, window_h)
    if (!proj.is_visible || proj.sx < -bleed_px_x || proj.sx > window_w + bleed_px_x || proj.sy < -bleed_px_y || proj.sy > window_h + bleed_px_y)
      return 0
    return (proj.sx >= 0 && proj.sx <= window_w && proj.sy >= 0 && proj.sy <= window_h) ? 2 : 1
  }

  let selected_flags = (preserve_capitals && max_cities > 0) ? new Uint8Array(cities.length) : null

  if (selected_flags) {
    for (let i = 0; i < cities.length; i++) {
      if (on_screen_count >= max_cities && bleed_count >= max_bleed)
        break
      let c = cities[i]
      if (!c || !c.coords || !Number.isFinite(c.coords[0]) || !Number.isFinite(c.coords[1]))
        continue
      if (c.population === undefined || c.population === null || isNaN(c.population) || c.population < 0.01)
        continue
      if (!c.isCapital && !c.is_capital)
        continue

      let cls = classifyCity(c.coords[0], c.coords[1])
      if (cls === 2 && on_screen_count < max_cities) {
        selected_flags[i] = 1
        selected.push({ city: c, cityIdx: i })
        on_screen_count++
      } else if (cls === 1 && bleed_count < max_bleed) {
        selected_flags[i] = 1
        selected.push({ city: c, cityIdx: i })
        bleed_count++
      }
    }
  }

  for (let i = 0; i < cities.length; i++) {
    if (max_cities > 0 && on_screen_count >= max_cities && bleed_count >= max_bleed)
      break
    if (selected_flags && selected_flags[i] === 1)
      continue
    let c = cities[i]
    if (!c || !c.coords || !Number.isFinite(c.coords[0]) || !Number.isFinite(c.coords[1]))
      continue
    if (c.population === undefined || c.population === null || isNaN(c.population) || c.population < 0.01)
      continue

    let cls = classifyCity(c.coords[0], c.coords[1])
    if (cls === 2) {
      if (max_cities > 0 && on_screen_count >= max_cities)
        continue
      selected.push({ city: c, cityIdx: i })
      on_screen_count++
    } else if (cls === 1) {
      if (max_cities > 0 && bleed_count >= max_bleed)
        continue
      selected.push({ city: c, cityIdx: i })
      bleed_count++
    }
  }

  //Return statement
  return {
    bleedCount: bleed_count,
    exactBbox: exact_bbox,
    isScreenspaceFiltered: true,
    isZoomedViewport: is_zoomed,
    onScreenCount: on_screen_count,
    selected,
  }
}
