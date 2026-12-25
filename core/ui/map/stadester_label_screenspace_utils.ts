import { OrbitViewport, WebMercatorViewport } from '@deck.gl/core'
import { SmoothGlobeViewport } from '@framework/stadester/SmoothGlobeViewport.ts'
import type { LabelHorizontalAnchor } from '@framework/stadester/stadester_label_metrics.ts'

let MEASURE_FONT_SIZE = 64

//Cached Deck.gl viewport instances to avoid allocation churn across identical camera frames
let cached_globe_key = ''
let cached_globe_vp: any = null
let cached_merc_key = ''
let cached_merc_vp: any = null
let cached_orbit_key = ''
let cached_orbit_vp: any = null

//Cached Canvas2D glyph advance metrics matching Deck.gl Karla typography (weight 600, 64px)
let char_advance_em_cache = new Map<string, number>()
let char_advance_font_family = ''
let measure_ctx: CanvasRenderingContext2D | null = null
let measure_ctx_unavailable = false


/**
 * Returns a cached `SmoothGlobeViewport` for the given live camera state and viewport size,
 * matching Deck.gl's `SmoothGlobeView` latitude zoom adjustment and 3D bearing/pitch.
 *
 * @param {any} arg0_view_state
 * @param {number} arg1_width
 * @param {number} arg2_height
 *
 * @returns {any}
 */
export function getCachedGlobeViewport (arg0_view_state: any, arg1_width: number, arg2_height: number): any {
  //Convert from parameters
  let height = arg2_height
  let view_state = arg0_view_state
  let width = arg1_width

  //Declare local instance variables
  let altitude = Number.isFinite(view_state?.altitude) ? view_state.altitude : 1.5
  let bearing = Number.isFinite(view_state?.bearing) ? view_state.bearing : 0
  let lat = Number.isFinite(view_state?.latitude) ? view_state.latitude : 20
  let lon = Number.isFinite(view_state?.longitude) ? view_state.longitude : 0
  let pitch = Number.isFinite(view_state?.pitch) ? view_state.pitch : 0
  let zoom = Number.isFinite(view_state?.zoom) ? view_state.zoom : 1.2
  let key = `${width}:${height}:${lon}:${lat}:${zoom}:${pitch}:${bearing}:${altitude}`

  //Function body
  if (cached_globe_vp && cached_globe_key === key)
    return cached_globe_vp

  cached_globe_key = key
  cached_globe_vp = new SmoothGlobeViewport({
    altitude,
    bearing,
    height,
    latitude: lat,
    longitude: lon,
    pitch,
    position: view_state?.position,
    width,
    zoom,
  })

  //Return statement
  return cached_globe_vp
}


/**
 * Returns a cached Deck.gl `WebMercatorViewport` for pitched or rotated Mercator cameras.
 *
 * @param {any} arg0_view_state
 * @param {number} arg1_width
 * @param {number} arg2_height
 *
 * @returns {any}
 */
export function getCachedMercatorViewport (arg0_view_state: any, arg1_width: number, arg2_height: number): any {
  //Convert from parameters
  let height = arg2_height
  let view_state = arg0_view_state
  let width = arg1_width

  //Declare local instance variables
  let bearing = Number.isFinite(view_state?.bearing) ? view_state.bearing : 0
  let lat = Number.isFinite(view_state?.latitude) ? view_state.latitude : 20
  let lon = Number.isFinite(view_state?.longitude) ? view_state.longitude : 0
  let pitch = Number.isFinite(view_state?.pitch) ? view_state.pitch : 0
  let zoom = Number.isFinite(view_state?.zoom) ? view_state.zoom : 1.2
  let key = `${width}:${height}:${lon}:${lat}:${zoom}:${pitch}:${bearing}`

  //Function body
  if (cached_merc_vp && cached_merc_key === key)
    return cached_merc_vp

  cached_merc_key = key
  cached_merc_vp = new WebMercatorViewport({
    bearing,
    height,
    latitude: lat,
    longitude: lon,
    pitch,
    width,
    zoom,
  })

  //Return statement
  return cached_merc_vp
}


/**
 * Returns a cached Deck.gl `OrbitViewport` for tilted or rotated cartesian (`EqualEarth`/`Equirectangular`) cameras.
 *
 * @param {any} arg0_view_state
 * @param {number} arg1_width
 * @param {number} arg2_height
 *
 * @returns {any}
 */
export function getCachedOrbitViewport (arg0_view_state: any, arg1_width: number, arg2_height: number): any {
  //Convert from parameters
  let height = arg2_height
  let view_state = arg0_view_state
  let width = arg1_width

  //Declare local instance variables
  let raw_zoom = Array.isArray(view_state?.zoom) ? view_state.zoom[0] : view_state?.zoom
  let rot_orbit = Number.isFinite(view_state?.rotationOrbit) ? view_state.rotationOrbit : 0
  let rot_x = Number.isFinite(view_state?.rotationX) ? view_state.rotationX : 0
  let tx = Number.isFinite(view_state?.target?.[0]) ? view_state.target[0] : 0
  let ty = Number.isFinite(view_state?.target?.[1]) ? view_state.target[1] : 0
  let tz = Number.isFinite(view_state?.target?.[2]) ? view_state.target[2] : 0
  let zoom = Number.isFinite(raw_zoom) ? raw_zoom : 1
  let key = `${width}:${height}:${tx}:${ty}:${tz}:${zoom}:${rot_x}:${rot_orbit}`

  //Function body
  if (cached_orbit_vp && cached_orbit_key === key)
    return cached_orbit_vp

  cached_orbit_key = key
  cached_orbit_vp = new OrbitViewport({
    height,
    orbitAxis: 'Y',
    rotationOrbit: rot_orbit,
    rotationX: rot_x,
    target: [tx, ty, tz],
    width,
    zoom,
  })

  //Return statement
  return cached_orbit_vp
}


/**
 * Checks whether a label object already carries the exact target anchor and `(offset_x, offset_y)`
 * properties (within 0,25 px tolerance).
 *
 * @param {any} arg0_label
 * @param {boolean} arg1_is_aligned
 * @param {LabelHorizontalAnchor} arg2_anchor
 * @param {number} arg3_offset_x
 * @param {number} [arg4_offset_y=0]
 *
 * @returns {boolean}
 */
export function hasMatchingLabelAlignment (
  arg0_label: any,
  arg1_is_aligned: boolean,
  arg2_anchor: LabelHorizontalAnchor,
  arg3_offset_x: number,
  arg4_offset_y: number = 0
): boolean {
  //Convert from parameters
  let anchor = arg2_anchor
  let is_aligned = arg1_is_aligned
  let label = arg0_label
  let offset_x = arg3_offset_x
  let offset_y = arg4_offset_y

  //Guard clauses
  if (!is_aligned) {
    return (
      label.labelAnchor === undefined &&
      label.labelBaseline === undefined &&
      label.labelOffsetX === undefined &&
      label.labelOffsetY === undefined
    )
  }

  //Return statement
  return (
    label.labelAnchor === anchor &&
    label.labelBaseline === 'center' &&
    label.labelOffsetX !== undefined &&
    label.labelOffsetY !== undefined &&
    Math.abs(label.labelOffsetX - offset_x) < 0.25 &&
    Math.abs(label.labelOffsetY - offset_y) < 0.25
  )
}


/**
 * Checks whether two label entries represent the same underlying settlement datum (ignoring alignment fields).
 *
 * @param {any} arg0_a
 * @param {any} arg1_b
 *
 * @returns {boolean}
 */
export function isSameBaseLabelDatum (arg0_a: any, arg1_b: any): boolean {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b

  //Guard clauses
  if (a === b)
    return true
  if (!a || !b)
    return false

  //Return statement
  return (
    a.key === b.key &&
    a.shortName === b.shortName &&
    a.isCapital === b.isCapital &&
    a.isTop10 === b.isTop10 &&
    a.population === b.population &&
    a.pixelRadius === b.pixelRadius &&
    a.position === b.position &&
    a.capitalColor === b.capitalColor
  )
}


/**
 * Measures the rendered label pill width in CSS pixels by summing cached Canvas 2D per-glyph advance
 * widths (`600 64px` Karla), matching `calcLabelWidthPxFromEm` (`em_sum*font_size*1.04 + pad_x*2`).
 * Returns `0` in non-DOM environments so callers fall back cleanly to `estimateStringLabelWidthPx`.
 *
 * @param {string} arg0_text
 * @param {number} arg1_font_size
 * @param {number} arg2_pad_x
 * @param {string} arg3_font_family
 *
 * @returns {number}
 */
export function measureRenderedLabelPillWidthPx (
  arg0_text: string,
  arg1_font_size: number,
  arg2_pad_x: number,
  arg3_font_family: string
): number {
  //Convert from parameters
  let font_family = arg3_font_family
  let font_size = arg1_font_size
  let pad_x = arg2_pad_x
  let text = arg0_text

  //Guard clauses
  if (!text || text.length === 0 || measure_ctx_unavailable || typeof document === 'undefined')
    return 0

  //Function body
  if (!measure_ctx) {
    let canvas = document.createElement('canvas')
    let ctx = canvas.getContext('2d')
    if (!ctx) {
      measure_ctx_unavailable = true
      return 0
    }
    measure_ctx = ctx
  }

  if (char_advance_font_family !== font_family) {
    char_advance_font_family = font_family
    char_advance_em_cache.clear()
    measure_ctx.font = `600 ${MEASURE_FONT_SIZE}px ${font_family}`
  }

  let em_sum = 0
  let n = text.length
  for (let i = 0; i < n; i++) {
    let ch = text[i]
    let code = ch.charCodeAt(0)
    if (code >= 0xD800 && code <= 0xDBFF && i + 1 < n) {
      ch = text.slice(i, i + 2)
      i++
    }
    let adv = char_advance_em_cache.get(ch)
    if (adv === undefined) {
      adv = measure_ctx.measureText(ch).width/MEASURE_FONT_SIZE
      char_advance_em_cache.set(ch, adv)
    }
    em_sum += adv
  }

  //Return statement
  return em_sum*font_size*1.04 + pad_x*2
}
