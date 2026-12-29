/**
 * Atlas National Labels builder rendering colour-coded <=5-character round-bracketed shorthand
 * abbreviations (e.g. `(UK)`, `(US)`, `(Fr.)`, `(De.)`) without capital underlines in a dedicated
 * Deck.gl text/icon layer strictly separate from Stadestér city labels.
 *
 * Covers every ADM0 polity's primary territory plus significant/sea-facing detached exclaves,
 * sharing the Stadestér screenspace collision engine and Karla visual hierarchy whilst never
 * conjoining onto or displacing city labels.
 *
 * @module core/ui/map/deck_national_labels_layer
 */

import { COORDINATE_SYSTEM, OrbitViewport, WebMercatorViewport } from '@deck.gl/core'
import { IconLayer, TextLayer } from '@deck.gl/layers'
import { projectEqualEarth } from '@framework/geopng/equal_earth.ts'
import type { ProjectionType, StadesterConfig } from '@framework/geopng/types.ts'
import { SmoothGlobeViewport } from '@framework/stadester/SmoothGlobeViewport.ts'
import {
  calcLabelHalfHeightPx,
  estimateStringLabelWidthPx,
  LABEL_COLLISION_PAD_X,
  LABEL_COLLISION_PAD_Y,
} from '@framework/stadester/stadester_label_metrics.ts'
import { calcMercatorYFast } from '@framework/stadester/stadester_subquad.ts'
import { computeCssColourLuminance, parseCssColour } from '@framework/utils/colour_utils.ts'
import { getCapitalColorRgba } from './deck_layer_palette_utils.ts'
import {
  ensureStadesterLabelAtlasForItems,
  type StadesterLabelSpriteRequest,
} from './deck_stadester_label_atlas.ts'
import { DECK_TEXT_FONT_SETTINGS, getDeckSafeFontRenderer } from './deck_text_font_renderer.ts'
import { GlobeAntipodeCullExtension } from './layers/GlobeAntipodeCullExtension'
import {
  extractAdm0PolityGroups,
  getCachedNationalCandidates,
  isPointInAnyOtherPolity,
  type NationalLabelCandidate,
} from './national_labels_geometry.ts'
import type { ScreenspaceOccupiedBox } from './stadester_label_screenspace_filter.ts'

export { extractAdm0PolityGroups }
export type { NationalLabelCandidate }

export interface BuildNationalLabelsLayerOptions {
  bordersData: any
  excludedScreenBoxes?: ScreenspaceOccupiedBox[]
  fontReady?: boolean
  isLightMode?: boolean
  outOccupiedBoxes?: ScreenspaceOccupiedBox[]
  preSeededPolityAnchors?: Map<string, [number, number]>
  projection: ProjectionType
  skipPrimaryPolityNames?: Set<string>
  skipPrimaryStateIds?: Set<string>
  stadesterConfig?: StadesterConfig
  viewState?: any
  viewport?: { height: number; width: number } | null
}

let DEG_TO_RAD = Math.PI/180
let EMPTY_EXTENSIONS: any[] = []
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

  //Return statement
  return mp && Number.isFinite(mp[0]) && Number.isFinite(mp[1]) ? [mp[0], mp[1]] : null
}


/**
 * Builds the standalone Deck.gl `TextLayer` / `IconLayer` for Atlas National Labels, always rendering
 * colour-coded <=5-character round-bracketed shorthand abbreviations (e.g. `(UK)`, `(Fr.)`, `(De.)`)
 * completely independently of Stadestér city labels so toggling city names never shifts country names.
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
  let out_occupied_boxes = arg0_options.outOccupiedBoxes
  let pre_seeded_anchors = arg0_options.preSeededPolityAnchors
  let projection = arg0_options.projection
  let skip_primary_names = arg0_options.skipPrimaryPolityNames
  let skip_primary_sids = arg0_options.skipPrimaryStateIds
  let stadester_config = arg0_options.stadesterConfig
  let view_state = arg0_options.viewState
  let viewport = arg0_options.viewport

  //Guard clauses
  if (!borders_data || !view_state || !viewport || viewport.width <= 0 || viewport.height <= 0)
    return []

  //Declare local instance variables
  let cached_nat = getCachedNationalCandidates(borders_data)
  let candidates = cached_nat.candidates
  let groups = cached_nat.groups
  if (candidates.length === 0)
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
  let pad_x = 4*label_font_scale
  let pad_y = 2*label_font_scale
  let placed_by_polity = new Map<string, Array<[number, number]>>()
  let placed_exclave_counts = new Map<string, number>()
  let vh = viewport.height
  let vw = viewport.width
  let vp_cache: { globe?: any; merc?: any; orbit?: any } = {}

  //Function body
  //Standalone national-label occupancy grid: never collides with or reacts to Stadestér city labels
  let occupied: ScreenspaceOccupiedBox[] = []
  let accepted: Array<{
    boxHalfW: number
    capitalColor: string
    fontSizePx: number
    isCapital: boolean
    key: string
    pixelOffset: [number, number]
    polityName: string
    position: [number, number, number]
    screenX: number
    screenY: number
    shortName: string
    stateId: string
  }> = []

  if (pre_seeded_anchors && pre_seeded_anchors.size > 0) {
    pre_seeded_anchors.forEach((arg0_coords, arg1_polity_key) => {
      let sc = projectLonLatToScreen(arg0_coords[0], arg0_coords[1], projection, view_state, vw, vh, vp_cache)
      if (sc)
        placed_by_polity.set(arg1_polity_key, [sc])
    })
  }

  let collidesWithOccupied = (arg0_x1: number, arg1_y1: number, arg2_x2: number, arg3_y2: number): boolean => {
    for (let k = 0; k < excluded_boxes.length; k++) {
      let ex = excluded_boxes[k]
      if (arg2_x2 > ex.x1 - 4 && arg0_x1 < ex.x2 + 4 && arg3_y2 > ex.y1 - 4 && arg1_y1 < ex.y2 + 4)
        return true
    }
    for (let k = 0; k < occupied.length; k++) {
      let b = occupied[k]
      if (arg1_y1 >= b.y2 + LABEL_COLLISION_PAD_Y || arg3_y2 <= b.y1 - LABEL_COLLISION_PAD_Y)
        continue
      if (arg0_x1 < b.x2 + LABEL_COLLISION_PAD_X && arg2_x2 > b.x1 - LABEL_COLLISION_PAD_X)
        return true
    }
    return false
  }

  let fs = Math.round(10.5*label_font_scale)
  let hh = fs*0.62 + pad_y

  for (let i = 0; i < candidates.length; i++) {
    let cand = candidates[i]
    let polity_key = cand.polityName.toLowerCase()
    if (!cand.isExclave) {
      if ((skip_primary_sids && skip_primary_sids.has(cand.stateId)) || (skip_primary_names && skip_primary_names.has(polity_key)))
        continue
    }
    if (cand.isExclave && (placed_exclave_counts.get(polity_key) || 0) >= EXCLAVE_MAX_PER_POLITY)
      continue

    let tw = estimateStringLabelWidthPx(cand.shortName, fs, label_font_scale) + pad_x*2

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

    //Test primary interior centroid; for coastal/sea-facing exclaves also probe short outward offsets
    let chosen_off: [number, number] = [0, 0]
    let chosen_sx = screen_pt[0]
    let chosen_sy = screen_pt[1]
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
      chosen_sx = cx
      chosen_sy = cy
      chosen_off = [arg2_ox, arg3_oy]
      return true
    }

    placed = tryPlacement(screen_pt[0], screen_pt[1], 0, 0)
    if (!placed && (cand.isExclave || (cand.bbox[2] - cand.bbox[0]) >= 3 || (cand.bbox[3] - cand.bbox[1]) >= 2.5)) {
      let span_x = Math.max(0.5, (cand.bbox[2] - cand.bbox[0])*(cand.isExclave ? 0.7 : 0.35))
      let span_y = Math.max(0.5, (cand.bbox[3] - cand.bbox[1])*(cand.isExclave ? 0.7 : 0.35))
      let step_x = Math.round(tw*0.55 + 6)
      let step_y = Math.round(hh*2 + 4)
      let dir_probes: Array<{ dlat: number; dlon: number; ox: number; oy: number }> = [
        { dlat: 0, dlon: span_x, ox: step_x, oy: 0 },
        { dlat: 0, dlon: -span_x, ox: -step_x, oy: 0 },
        { dlat: span_y, dlon: 0, ox: 0, oy: -step_y },
        { dlat: -span_y, dlon: 0, ox: 0, oy: step_y },
        { dlat: span_y, dlon: span_x, ox: step_x, oy: -step_y },
        { dlat: span_y, dlon: -span_x, ox: -step_x, oy: -step_y },
        { dlat: -span_y, dlon: span_x, ox: step_x, oy: step_y },
        { dlat: -span_y, dlon: -span_x, ox: -step_x, oy: step_y },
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
      boxHalfW: tw*0.5,
      capitalColor: cand.capitalColor,
      fontSizePx: fs,
      isCapital: true,
      key: cand.key,
      pixelOffset: chosen_off,
      polityName: cand.polityName,
      position: [px, py, 0],
      screenX: chosen_sx,
      screenY: chosen_sy,
      shortName: cand.shortName,
      stateId: cand.stateId,
    })
  }

  if (accepted.length === 0)
    return []

  if (stadester_config?.labelHalo) {
    if (label_opacity <= 0)
      return []
    let halo_alpha = parsed_bg.a*(is_light_label_bg ? 0.88 : 0.84)
    let halo_rgb: [number, number, number] = [parsed_bg.r, parsed_bg.g, parsed_bg.b]
    let min_px = Math.max(6, Math.round(8.5*label_font_scale))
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

    let atlas_result = ensureStadesterLabelAtlasForItems(reqs, font_ready, 'national')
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
      let item = accepted[i]
      if (out_occupied_boxes) {
        let half_w = sprite.cssWidth*0.5
        let half_h = sprite.cssHeight*0.5
        out_occupied_boxes.push({
          cx: item.screenX,
          cy: item.screenY,
          polityName: item.polityName,
          stateId: item.stateId,
          x1: item.screenX - half_w,
          x2: item.screenX + half_w,
          y1: item.screenY - half_h,
          y2: item.screenY + half_h,
        })
      }
      halo_data.push({
        pixelOffset: item.pixelOffset,
        position: item.position,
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
          mipmapFilter: 'none',
        } as any,
        updateTriggers: {
          getIcon: [atlas_result.snapshot.version],
          getPixelOffset: [atlas_result.snapshot.version],
          getSize: [atlas_result.snapshot.version],
        },
      }),
    ]
  }

  if (out_occupied_boxes && label_opacity > 0) {
    let vis_hh = Math.max(hh, calcLabelHalfHeightPx(fs, label_font_scale))
    for (let i = 0; i < accepted.length; i++) {
      let item = accepted[i]
      out_occupied_boxes.push({
        cx: item.screenX,
        cy: item.screenY,
        polityName: item.polityName,
        stateId: item.stateId,
        x1: item.screenX - item.boxHalfW,
        x2: item.screenX + item.boxHalfW,
        y1: item.screenY - vis_hh,
        y2: item.screenY + vis_hh,
      })
    }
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
    fontSettings: DECK_TEXT_FONT_SETTINGS,
    fontWeight: 600,
    _getFontRenderer: getDeckSafeFontRenderer,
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
    sizeMinPixels: Math.max(6, Math.round(8.5*label_font_scale)),
    sizeUnits: 'pixels',
  })

  //Return statement
  return [layer]
}
