/**
 * Client loader and Deck.gl IconLayer builder for Nelson (worldhistorymaps.com) indigenous/non-settled
 * people-group labels ("Native Names").
 *
 * Renders in compact italic Karla strictly above all raster layers and strictly beneath all
 * vector/border/settlement/label overlays, with:
 * - Uniform map-consistent label text and halo styling matching settlement/national labels (default white
 *   text with black halo, with no luminance-based flip-flopping).
 * - Landward orientation & subtle coastal nudging where space permits so coastal labels sit inland.
 * - Hard screenspace exclusion around every active Overlay Graph panel so native labels never occlude graphs.
 *
 * @module core/ui/map/deck_native_names_layer
 */

import { useEffect, useState } from 'react'
import { COORDINATE_SYSTEM, OrbitViewport, WebMercatorViewport } from '@deck.gl/core'
import { IconLayer } from '@deck.gl/layers'
import { resolveNativeNameForYear } from '@framework/atlas/polity_short_names.ts'
import { projectEqualEarth } from '@framework/geopng/equal_earth.ts'
import type { ActiveRasterRenderEntry, ProjectionType } from '@framework/geopng/types.ts'
import { SmoothGlobeViewport } from '@framework/stadester/SmoothGlobeViewport.ts'
import {
  estimateStringLabelWidthPx,
  LABEL_COLLISION_PAD_X,
  LABEL_COLLISION_PAD_Y,
} from '@framework/stadester/stadester_label_metrics.ts'
import { calcMercatorYFast } from '@framework/stadester/stadester_subquad.ts'
import { computeCssColourLuminance, parseCssColour } from '@framework/utils/colour_utils.ts'
import {
  ensureNativeLabelAtlasForItems,
  type NativeLabelSpriteRequest,
} from './deck_native_names_atlas.ts'
import { GlobeAntipodeCullExtension } from './layers/GlobeAntipodeCullExtension'
import type { ScreenspaceOccupiedBox } from './stadester_label_screenspace_filter.ts'

export interface NelsonNativeNamesPayload {
  attribution: string
  format: string
  intervals: Array<[number, number, number, number, number, number]> // [nameIdx, startYear, endYear, lon*100, lat*100, fontScale*100]
  max_year: number
  min_year: number
  names: string[]
}

export interface NativeNameLabelDatum {
  fontScale: number
  fontSizePx: number
  key: string
  pixelOffset: [number, number]
  position: [number, number, number]
  rawCoords: [number, number]
  shortName: string
  spriteCssHeight?: number
  spriteKey?: string
  textAnchor: 'end' | 'middle' | 'start'
}

interface PreparedRasterSampler {
  entry: ActiveRasterRenderEntry
  isCategorical: boolean
  isTriphase: boolean
}

let DEG_TO_RAD = Math.PI/180
let EMPTY_EXTENSIONS: any[] = []
let FLAT_TEXT_PARAMS: any = {
  cullMode: 'none',
  depthCompare: 'always',
  depthMask: false,
  depthTest: false,
  depthWriteEnabled: false,
}
let GLOBE_ANTIPODE_EXTENSIONS: any[] = [new GlobeAntipodeCullExtension({ cullThreshold: -0.005 })]
let LAND_GRID_H = 360
let LAND_GRID_W = 720
let NATIVE_NAME_LABEL_EXCLUSION_PAD_X = 6
let NATIVE_NAME_LABEL_EXCLUSION_PAD_Y = 5
let NATIVE_NAME_MIN_SIZE_PX = 9
let OVERLAY_EXCLUSION_PAD_PX = 6

let cached_native_names: NelsonNativeNamesPayload | null = null
let in_flight_promise: Promise<NelsonNativeNamesPayload | null> | null = null
let land_grid_cache = new WeakMap<object, Uint8Array>()


/**
 * Lazily rasterises `landGeoJson` into a cached 720x360 (0,5°) binary land-presence lookup grid
 * for O(1) coastal landward orientation queries.
 *
 * @param {any} arg0_land_geojson
 *
 * @returns {Uint8Array | null}
 */
function getOrBuildLandGrid (arg0_land_geojson: any): Uint8Array | null {
  //Convert from parameters
  let geo = arg0_land_geojson

  //Guard clauses
  if (!geo || typeof geo !== 'object' || typeof document === 'undefined')
    return null

  let cached = land_grid_cache.get(geo)
  if (cached)
    return cached

  //Function body
  let features: any[] = Array.isArray(geo.features)
    ? geo.features
    : (geo.type === 'Feature' ? [geo] : [])
  if (features.length === 0)
    return null

  let canvas = document.createElement('canvas')
  canvas.width = LAND_GRID_W
  canvas.height = LAND_GRID_H
  let ctx = canvas.getContext('2d')
  if (!ctx)
    return null

  ctx.clearRect(0, 0, LAND_GRID_W, LAND_GRID_H)
  ctx.beginPath()
  for (let i = 0; i < features.length; i++) {
    let geom = features[i]?.geometry
    if (!geom)
      continue
    let polys: number[][][][] = geom.type === 'Polygon'
      ? [geom.coordinates]
      : (geom.type === 'MultiPolygon' ? geom.coordinates : [])
    for (let p = 0; p < polys.length; p++) {
      let poly = polys[p]
      for (let r = 0; r < poly.length; r++) {
        let ring = poly[r]
        for (let v = 0; v < ring.length; v++) {
          let px = ((ring[v][0] + 180)/360)*LAND_GRID_W
          let py = ((90 - ring[v][1])/180)*LAND_GRID_H
          if (v === 0)
            ctx.moveTo(px, py)
          else
            ctx.lineTo(px, py)
        }
        ctx.closePath()
      }
    }
  }
  ctx.fillStyle = '#ffffff'
  ctx.fill('evenodd')

  let img = ctx.getImageData(0, 0, LAND_GRID_W, LAND_GRID_H).data
  let grid = new Uint8Array(LAND_GRID_W*LAND_GRID_H)
  for (let i = 0; i < grid.length; i++)
    grid[i] = img[i*4 + 3] > 127 ? 1 : 0

  canvas.width = 0
  canvas.height = 0
  land_grid_cache.set(geo, grid)

  //Return statement
  return grid
}


/**
 * Builds ordered bottom-to-top raster samplers matching Deck.gl's active raster z-order.
 *
 * @param {ActiveRasterRenderEntry[]} arg0_entries
 * @param {string[]} arg1_z_order
 *
 * @returns {PreparedRasterSampler[]}
 */
function prepareOrderedRasterSamplers (
  arg0_entries: ActiveRasterRenderEntry[],
  arg1_z_order: string[]
): PreparedRasterSampler[] {
  //Convert from parameters
  let entries = arg0_entries || []
  let z_order = arg1_z_order || []

  //Guard clauses
  if (entries.length === 0)
    return []

  //Declare local instance variables
  let by_id = new Map<string, ActiveRasterRenderEntry>()
  let ordered: ActiveRasterRenderEntry[] = []
  let samplers: PreparedRasterSampler[] = []

  //Function body
  for (let i = 0; i < entries.length; i++) {
    let e = entries[i]
    if (e && e.raster && e.opacity > 0.004)
      by_id.set(e.layerId, e)
  }

  //z_order is top-to-bottom; iterate in reverse to composite bottom-to-top
  for (let i = z_order.length - 1; i >= 0; i--) {
    let k = z_order[i]
    if (k.startsWith('raster:')) {
      let rid = k.slice('raster:'.length)
      let ent = by_id.get(rid)
      if (ent) {
        ordered.push(ent)
        by_id.delete(rid)
      }
    }
  }
  by_id.forEach((arg0_e) => ordered.push(arg0_e))

  for (let i = 0; i < ordered.length; i++) {
    let e = ordered[i]
    let legend_type = e.layer?.legend?.type || ''
    let is_cat = legend_type === 'categorical' && Array.isArray(e.layer?.legend?.categories) && e.layer.legend.categories.length > 0
    let is_tri = legend_type === 'land_surface_triphase'
    samplers.push({
      entry: e,
      isCategorical: is_cat,
      isTriphase: is_tri,
    })
  }

  //Return statement
  return samplers
}


/**
 * Reads a numeric pixel value from a decoded raster at `(arg1_lon, arg2_lat)` without triggering lazy expansion.
 *
 * @param {ActiveRasterRenderEntry} arg0_entry
 * @param {number} arg1_lon
 * @param {number} arg2_lat
 *
 * @returns {number}
 */
function sampleRasterPixelDirect (arg0_raster: any, arg1_px: number, arg2_py: number): number {
  let r = arg0_raster
  if (!r || r.width <= 0 || r.height <= 0)
    return NaN
  let px = arg1_px
  let py = arg2_py
  let w = r.width

  //Zero-allocation GPU-delta raster read (base + RG8 Int16 delta)
  if (r.deltaBaseRaster) {
    let base_val = sampleRasterPixelDirect(r.deltaBaseRaster, px, py)
    if (!Number.isFinite(base_val))
      return NaN
    if (r.deltaIsIdentity)
      return base_val
    if (r.deltaRg8Data) {
      let di = (py*w + px)*2
      let hi = r.deltaRg8Data[di]
      let lo = r.deltaRg8Data[di + 1]
      let u16 = (hi << 8) | lo
      let s16 = u16 >= 32768 ? (u16 - 65536) : u16
      return base_val + s16
    }
    return base_val
  }

  //Zero-allocation O(1) stripe lookup so native name luminance sampling NEVER triggers lazy 37 MB .data stitching
  let stripes = r.stripeViews
  if (Array.isArray(stripes) && stripes.length > 0) {
    for (let s = 0; s < stripes.length; s++) {
      let sv = stripes[s]
      if (!sv || py < sv.y0 || py >= sv.y0 + sv.rows)
        continue
      let local_idx = (py - sv.y0)*w + px
      if (sv.u8 && local_idx < sv.u8.length)
        return sv.u8[local_idx]
      if (sv.f32 && local_idx < sv.f32.length)
        return sv.f32[local_idx]
      return NaN
    }
  }

  //Fallback ONLY when rawUint8Data / data is already materialized as an own data property (not a lazy getter!)
  let idx = py*w + px
  let u8_desc = Object.getOwnPropertyDescriptor(r, 'rawUint8Data')
  if (u8_desc && 'value' in u8_desc && u8_desc.value && r.gpuTextureFormat === 'r8unorm')
    return u8_desc.value[idx]
  let f32_desc = Object.getOwnPropertyDescriptor(r, 'data')
  if (f32_desc && 'value' in f32_desc && f32_desc.value && idx < f32_desc.value.length)
    return f32_desc.value[idx]
  return NaN
}

function sampleRasterValueAt (arg0_entry: ActiveRasterRenderEntry, arg1_lon: number, arg2_lat: number): number {
  let r = arg0_entry.raster
  if (!r || r.width <= 0 || r.height <= 0)
    return NaN

  let u = (((arg1_lon + 180)%360) + 360)%360
  let v = Math.max(0, Math.min(180, 90 - arg2_lat))
  let px = Math.min(r.width - 1, Math.max(0, Math.floor((u/360)*r.width)))
  let py = Math.min(r.height - 1, Math.max(0, Math.floor((v/180)*r.height)))

  return sampleRasterPixelDirect(r, px, py)
}


/**
 * Evaluates whether `(arg0_lon, arg1_lat)` lies on land using active Holocene raster masks first
 * (Holdridge/Land Surface/Elevation) with Natural Earth `land_grid` fallback.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {PreparedRasterSampler[]} arg2_samplers
 * @param {Uint8Array | null} arg3_land_grid
 *
 * @returns {boolean}
 */
function isLandAtCoord (
  arg0_lon: number,
  arg1_lat: number,
  arg2_samplers: PreparedRasterSampler[],
  arg3_land_grid: Uint8Array | null
): boolean {
  let lat = Math.max(-89.9, Math.min(89.9, arg1_lat))
  let lon = arg0_lon

  //Prefer active raster land masks / categorical water class 0 / elevation > 0 when loaded (captures Holocene coastlines)
  for (let i = 0; i < arg2_samplers.length; i++) {
    let s = arg2_samplers[i]
    let e = s.entry
    if (e.landMask && e.landMask.data && e.landMask.width > 0 && e.landMask.height > 0) {
      let u = (((lon + 180)%360) + 360)%360
      let v = Math.max(0, Math.min(180, 90 - lat))
      let mx = Math.min(e.landMask.width - 1, Math.max(0, Math.floor((u/360)*e.landMask.width)))
      let my = Math.min(e.landMask.height - 1, Math.max(0, Math.floor((v/180)*e.landMask.height)))
      return e.landMask.data[my*e.landMask.width + mx] > 127
    }
    if (s.isCategorical) {
      let val = sampleRasterValueAt(e, lon, lat)
      if (Number.isFinite(val))
        return Math.round(val) > 0
    } else if (s.isTriphase) {
      let val = sampleRasterValueAt(e, lon, lat)
      if (Number.isFinite(val))
        return Math.abs(val) > 0.001
    } else if (e.layerId === 'elevation') {
      let val = sampleRasterValueAt(e, lon, lat)
      if (Number.isFinite(val))
        return val > 0
    }
  }

  if (arg3_land_grid) {
    let u = (((lon + 180)%360) + 360)%360
    let v = Math.max(0, Math.min(180, 90 - lat))
    let gx = Math.min(LAND_GRID_W - 1, Math.max(0, Math.floor((u/360)*LAND_GRID_W)))
    let gy = Math.min(LAND_GRID_H - 1, Math.max(0, Math.floor((v/180)*LAND_GRID_H)))
    return arg3_land_grid[gy*LAND_GRID_W + gx] === 1
  }

  return true
}


/**
 * Projects a single `(lon, lat)` coordinate into screen pixels `(sx, sy)` matching the live Deck.gl camera.
 *
 * @returns {[number, number] | null}
 */
function projectNativeCoordToScreen (
  arg0_lon: number,
  arg1_lat: number,
  arg2_projection: ProjectionType,
  arg3_view_state: any,
  arg4_vw: number,
  arg5_vh: number,
  arg6_vp_cache: { globe?: any; merc?: any; orbit?: any }
): [number, number] | null {
  let lat = arg1_lat
  let lon = arg0_lon
  let projection = arg2_projection
  let vh = arg5_vh
  let view_state = arg3_view_state
  let vp_cache = arg6_vp_cache
  let vw = arg4_vw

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
 * Lazily fetches and caches the prebaked Nelson Native Names archive when toggled on.
 *
 * @param {boolean} arg0_enabled
 *
 * @returns {NelsonNativeNamesPayload | null}
 */
export function useNelsonNativeNamesData (arg0_enabled: boolean): NelsonNativeNamesPayload | null {
  //Convert from parameters
  let enabled = Boolean(arg0_enabled)

  //Declare local instance variables
  let [payload, set_payload] = useState<NelsonNativeNamesPayload | null>(cached_native_names)

  //Function body
  useEffect(() => {
    if (!enabled)
      return
    if (cached_native_names) {
      if (payload !== cached_native_names)
        set_payload(cached_native_names)
      return
    }
    let cancelled = false
    if (!in_flight_promise) {
      in_flight_promise = fetch('/api/atlas/native-names')
        .then((arg0_resp) => (arg0_resp.ok ? arg0_resp.json() : null))
        .then((arg0_json) => {
          if (arg0_json && Array.isArray(arg0_json.names) && Array.isArray(arg0_json.intervals)) {
            cached_native_names = arg0_json as NelsonNativeNamesPayload
            return cached_native_names
          }
          return null
        })
        .catch((arg0_err) => {
          console.error('[NativeNames] Failed to fetch Nelson native names:', arg0_err)
          return null
        })
        .finally(() => {
          in_flight_promise = null
        })
    }
    void in_flight_promise.then((arg0_res) => {
      if (!cancelled && arg0_res)
        set_payload(arg0_res)
    })
    return () => {
      cancelled = true
    }
  }, [enabled, payload])

  //Return statement
  return enabled ? payload : null
}


export interface BuildNativeNamesLayerOptions {
  activeRasterEntries?: ActiveRasterRenderEntry[]
  excludedScreenBoxes?: ScreenspaceOccupiedBox[]
  fontReady?: boolean
  labelExcludedBoxes?: ScreenspaceOccupiedBox[]
  labelHaloColor?: string
  landGeoJson?: any
  layerZOrder?: string[]
  payload: NelsonNativeNamesPayload | null
  projection: ProjectionType
  timelineYear: number
  viewState?: any
  viewport?: { height: number; width: number } | null
}


/**
 * Builds landward-oriented italic Karla Deck.gl `IconLayer` sprites for active non-settled indigenous
 * people groups at `timelineYear`, matching the map's configured label halo colour (default white text
 * with black halo, never flip-flopping on surface luminance), strictly above rasters and beneath overlays.
 *
 * @param {BuildNativeNamesLayerOptions} arg0_options
 *
 * @returns {any[]}
 */
export function buildNativeNamesLayers (arg0_options: BuildNativeNamesLayerOptions): any[] {
  //Convert from parameters
  let active_raster_entries = arg0_options.activeRasterEntries || []
  let excluded_boxes = arg0_options.excludedScreenBoxes || []
  let font_ready = Boolean(arg0_options.fontReady)
  let label_excluded_boxes = arg0_options.labelExcludedBoxes || []
  let label_halo_color = arg0_options.labelHaloColor || '#000000'
  let land_geojson = arg0_options.landGeoJson
  let layer_z_order = arg0_options.layerZOrder || []
  let payload = arg0_options.payload
  let projection = arg0_options.projection
  let timeline_year = arg0_options.timelineYear
  let view_state = arg0_options.viewState
  let viewport = arg0_options.viewport

  //Guard clauses
  if (!payload || !payload.intervals || payload.intervals.length === 0)
    return []
  if (!view_state || !viewport || viewport.width <= 0 || viewport.height <= 0)
    return []

  let yr = Math.round(timeline_year)
  if (yr < payload.min_year || yr > payload.max_year)
    return []

  //Declare local instance variables
  let intervals = payload.intervals
  let is_cartesian = projection === 'EqualEarth' || projection === 'Equirectangular'
  let land_grid = getOrBuildLandGrid(land_geojson)
  let names = payload.names
  let samplers = prepareOrderedRasterSamplers(active_raster_entries, layer_z_order)
  let vh = viewport.height
  let vw = viewport.width
  let vp_cache: { globe?: any; merc?: any; orbit?: any } = {}

  let raw_candidates: Array<{
    fontScale: number
    fontSizePx: number
    key: string
    lat: number
    lon: number
    shortName: string
  }> = []

  //Function body
  for (let i = 0; i < intervals.length; i++) {
    let tup = intervals[i]
    let start_y = tup[1]
    if (start_y > yr)
      break
    let end_y = tup[2]
    if (yr > end_y)
      continue

    let raw_name = names[tup[0]]
    if (!raw_name)
      continue
    let name = resolveNativeNameForYear(raw_name, yr)
    if (!name)
      continue
    let lon = tup[3]/100
    let lat = tup[4]/100
    let font_scale = Math.max(0.75, Math.min(1.4, tup[5]/100))
    //Legible cartographic sizing matching settlement label minimum (`9–12,5 px`)
    let font_size_px = Math.max(NATIVE_NAME_MIN_SIZE_PX, Math.min(12.5, Math.round(font_scale*9.8*2)/2))

    raw_candidates.push({
      fontScale: font_scale,
      fontSizePx: font_size_px,
      key: `nelson_${tup[0]}_${start_y}_${i}`,
      lat,
      lon,
      shortName: name,
    })
  }

  if (raw_candidates.length === 0)
    return []

  //Place larger regional peoples first in collision order
  raw_candidates.sort((arg0_a, arg1_b) => arg1_b.fontScale - arg0_a.fontScale)

  let occupied: ScreenspaceOccupiedBox[] = []
  let collidesAny = (arg0_x1: number, arg1_y1: number, arg2_x2: number, arg3_y2: number): boolean => {
    //1. Hard reject any overlap with enabled Overlay Graph windows
    for (let k = 0; k < excluded_boxes.length; k++) {
      let ex = excluded_boxes[k]
      if (
        arg2_x2 > ex.x1 - OVERLAY_EXCLUSION_PAD_PX &&
        arg0_x1 < ex.x2 + OVERLAY_EXCLUSION_PAD_PX &&
        arg3_y2 > ex.y1 - OVERLAY_EXCLUSION_PAD_PX &&
        arg1_y1 < ex.y2 + OVERLAY_EXCLUSION_PAD_PX
      )
        return true
    }
    //1b. Hard reject any overlap with active settlement or national label pills so native names never appear under/behind city labels
    for (let k = 0; k < label_excluded_boxes.length; k++) {
      let lb = label_excluded_boxes[k]
      if (
        arg2_x2 > lb.x1 - NATIVE_NAME_LABEL_EXCLUSION_PAD_X &&
        arg0_x1 < lb.x2 + NATIVE_NAME_LABEL_EXCLUSION_PAD_X &&
        arg3_y2 > lb.y1 - NATIVE_NAME_LABEL_EXCLUSION_PAD_Y &&
        arg1_y1 < lb.y2 + NATIVE_NAME_LABEL_EXCLUSION_PAD_Y
      )
        return true
    }
    //2. Reject overlap with already-placed native labels
    for (let k = 0; k < occupied.length; k++) {
      let b = occupied[k]
      if (arg1_y1 >= b.y2 + LABEL_COLLISION_PAD_Y || arg3_y2 <= b.y1 - LABEL_COLLISION_PAD_Y)
        continue
      if (arg0_x1 < b.x2 + LABEL_COLLISION_PAD_X && arg2_x2 > b.x1 - LABEL_COLLISION_PAD_X)
        return true
    }
    return false
  }

  let placement_variants: Array<{
    anchor: 'end' | 'middle' | 'start'
    ox: number
    oy: number
    penalty: number
  }> = [
    { anchor: 'middle', ox: 0, oy: 0, penalty: 0 },
    { anchor: 'start', ox: 3, oy: 0, penalty: 4 },
    { anchor: 'end', ox: -3, oy: 0, penalty: 4 },
    { anchor: 'start', ox: 12, oy: 0, penalty: 9 },
    { anchor: 'end', ox: -12, oy: 0, penalty: 9 },
    { anchor: 'middle', ox: 0, oy: -10, penalty: 8 },
    { anchor: 'middle', ox: 0, oy: 10, penalty: 8 },
    { anchor: 'start', ox: 8, oy: -8, penalty: 12 },
    { anchor: 'end', ox: -8, oy: -8, penalty: 12 },
    { anchor: 'start', ox: 8, oy: 8, penalty: 12 },
    { anchor: 'end', ox: -8, oy: 8, penalty: 12 },
  ]

  let placed_items: NativeNameLabelDatum[] = []

  for (let i = 0; i < raw_candidates.length; i++) {
    let cand = raw_candidates[i]
    let screen_pt = projectNativeCoordToScreen(cand.lon, cand.lat, projection, view_state, vw, vh, vp_cache)
    if (!screen_pt)
      continue
    let sx = screen_pt[0]
    let sy = screen_pt[1]
    if (sx < -40 || sx > vw + 40 || sy < -20 || sy > vh + 20)
      continue

    let tw = estimateStringLabelWidthPx(cand.shortName, cand.fontSizePx, 1.04) + 8
    let hh = cand.fontSizePx*0.65 + 4

    //Estimate local pixel-to-degree scale so landward probes inspect exact geographic text footprint
    let ref_east = projectNativeCoordToScreen(
      cand.lon + (cand.lon > 175 ? -2 : 2),
      cand.lat,
      projection,
      view_state,
      vw,
      vh,
      vp_cache
    )
    let ref_north = projectNativeCoordToScreen(
      cand.lon,
      cand.lat + (cand.lat > 80 ? -2 : 2),
      projection,
      view_state,
      vw,
      vh,
      vp_cache
    )
    let px_per_lon = ref_east ? Math.max(0.5, Math.abs(ref_east[0] - sx)*0.5) : 4
    let px_per_lat = ref_north ? Math.max(0.5, Math.abs(ref_north[1] - sy)*0.5) : 4
    let deg_per_px_x = 1/px_per_lon
    let deg_per_px_y = 1/px_per_lat

    //Check whether this group is strictly oceanic (e.g. Polynesian/Micronesian/Melanesian) vs continental/coastal
    let has_nearby_land = false
    for (let dy = -1; dy <= 1 && !has_nearby_land; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (isLandAtCoord(cand.lon + dx*3.0, cand.lat + dy*3.0, samplers, land_grid)) {
          has_nearby_land = true
          break
        }
      }
    }

    let best_variant: {
      anchor: 'end' | 'middle' | 'start'
      box: ScreenspaceOccupiedBox
      centerLat: number
      centerLon: number
      ox: number
      oy: number
      score: number
      spanLon: number
    } | null = null

    let variants_to_try = has_nearby_land ? placement_variants : [placement_variants[0]]

    for (let v = 0; v < variants_to_try.length; v++) {
      let pv = variants_to_try[v]
      let x1: number
      let x2: number
      let center_x_px: number
      if (pv.anchor === 'start') {
        x1 = sx + pv.ox
        x2 = x1 + tw
        center_x_px = x1 + tw*0.5
      } else if (pv.anchor === 'end') {
        x2 = sx + pv.ox
        x1 = x2 - tw
        center_x_px = x2 - tw*0.5
      } else {
        center_x_px = sx + pv.ox
        x1 = center_x_px - tw*0.5
        x2 = center_x_px + tw*0.5
      }
      let center_y_px = sy + pv.oy
      let y1 = center_y_px - hh
      let y2 = center_y_px + hh

      if (x1 < 4 || x2 > vw - 4 || y1 < 4 || y2 > vh - 4)
        continue
      if (collidesAny(x1, y1, x2, y2))
        continue

      let c_lon = cand.lon + (center_x_px - sx)*deg_per_px_x
      let c_lat = Math.max(-85, Math.min(85, cand.lat - (center_y_px - sy)*deg_per_px_y))
      let span_lon = Math.min(28, tw*deg_per_px_x)

      let land_score = 0
      if (has_nearby_land) {
        let land_hits = 0
        for (let s_idx = 0; s_idx < 5; s_idx++) {
          let frac = -0.45 + (s_idx/4)*0.9
          if (isLandAtCoord(c_lon + frac*span_lon, c_lat, samplers, land_grid))
            land_hits++
        }
        land_score = (land_hits/5)*100
      }

      let total_score = land_score - pv.penalty
      if (!best_variant || total_score > best_variant.score) {
        best_variant = {
          anchor: pv.anchor,
          box: { x1, x2, y1, y2 },
          centerLat: c_lat,
          centerLon: c_lon,
          ox: pv.ox,
          oy: pv.oy,
          score: total_score,
          spanLon: span_lon,
        }
        //Short-circuit immediately if centred placement is already 100% over land
        if (v === 0 && (!has_nearby_land || land_score >= 99.5))
          break
      }
    }

    if (!best_variant)
      continue

    occupied.push(best_variant.box)

    let px = cand.lon
    let py = cand.lat
    if (projection === 'EqualEarth') {
      let projected = projectEqualEarth(cand.lon, cand.lat)
      px = projected[0]
      py = projected[1]
    }

    placed_items.push({
      fontScale: cand.fontScale,
      fontSizePx: cand.fontSizePx,
      key: cand.key,
      pixelOffset: [best_variant.ox, best_variant.oy],
      position: [px, py, 0],
      rawCoords: [cand.lon, cand.lat],
      shortName: cand.shortName,
      textAnchor: best_variant.anchor,
    })
  }

  if (placed_items.length === 0)
    return []

  //Match map label halo styling identically across all basemaps and rasters (default: white text + black halo)
  let parsed_bg = parseCssColour(label_halo_color) || { a: 1, b: 0, g: 0, has_explicit_alpha: false, r: 0 }
  let use_default_black = parsed_bg.a < 0.05
  let halo_base_a = use_default_black ? 1 : parsed_bg.a
  let halo_rgb: [number, number, number] = use_default_black ? [0, 0, 0] : [parsed_bg.r, parsed_bg.g, parsed_bg.b]
  let label_bg_lum = use_default_black ? 0 : computeCssColourLuminance(label_halo_color, 0)
  let is_light_halo = !use_default_black && parsed_bg.a >= 0.35 && label_bg_lum >= 140
  let halo_alpha = halo_base_a*(is_light_halo ? 0.88 : 0.84)
  let text_rgb: [number, number, number] = is_light_halo ? [15, 15, 15] : [255, 255, 255]

  let sprite_requests: NativeLabelSpriteRequest[] = new Array(placed_items.length)
  for (let i = 0; i < placed_items.length; i++) {
    sprite_requests[i] = {
      fontSizePx: placed_items[i].fontSizePx,
      haloAlpha: halo_alpha,
      haloRgb: halo_rgb,
      shortName: placed_items[i].shortName,
      textAlpha: 0.97,
      textRgb: text_rgb,
    }
  }

  //Render via unified whole-string HiDPI Canvas 2D sprite atlas (`IconLayer`):
  //eliminates Deck.gl TinySDF per-glyph halo overlap rings and broken italic kerning completely.
  let atlas_result = ensureNativeLabelAtlasForItems(sprite_requests, font_ready)
  if (!atlas_result)
    return []

  let render_items: NativeNameLabelDatum[] = []
  for (let i = 0; i < placed_items.length; i++) {
    let it = placed_items[i]
    let sprite = atlas_result.entries[i]
    if (!sprite)
      continue
    let ox = it.pixelOffset[0]
    let oy = it.pixelOffset[1]
    if (it.textAnchor === 'start')
      ox = Math.round(ox + sprite.cssWidth*0.5 - 5)
    else if (it.textAnchor === 'end')
      ox = Math.round(ox - sprite.cssWidth*0.5 + 5)

    render_items.push({
      ...it,
      pixelOffset: [ox, oy],
      spriteCssHeight: sprite.cssHeight,
      spriteKey: sprite.key,
    })
  }

  if (render_items.length === 0)
    return []

  //Return statement
  return [
    new IconLayer({
      alphaCutoff: 0.01,
      billboard: true,
      coordinateSystem: is_cartesian ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
      data: render_items,
      extensions: projection === 'Globe' ? GLOBE_ANTIPODE_EXTENSIONS : EMPTY_EXTENSIONS,
      getIcon: (arg0_d: NativeNameLabelDatum) => arg0_d.spriteKey || '',
      getPixelOffset: (arg0_d: NativeNameLabelDatum) => arg0_d.pixelOffset,
      getPosition: (arg0_d: NativeNameLabelDatum) => arg0_d.position,
      getSize: (arg0_d: NativeNameLabelDatum) => arg0_d.spriteCssHeight || 18,
      iconAtlas: atlas_result.snapshot.canvas as any,
      iconMapping: atlas_result.snapshot.mapping,
      id: `atlas-nelson-native-names-fill-${projection}`,
      parameters: FLAT_TEXT_PARAMS,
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
