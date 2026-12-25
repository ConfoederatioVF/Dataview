import { OrbitViewport, WebMercatorViewport } from '@deck.gl/core'
import { isCityStateCapitalNameMatch } from '@framework/atlas/polity_short_names.ts'
import { SmoothGlobeViewport } from '@framework/stadester/SmoothGlobeViewport.ts'
import {
  calcLabelFontSizePx,
  calcLabelHalfHeightPx,
  calcLabelMarkerGapPx,
  compareLabelsByPriorityAsc,
  computeMiddleAlignedLabelSlot,
  estimateStringLabelWidthPx,
  isCityMarkerInViewport,
  LABEL_COLLISION_PAD_X,
  LABEL_COLLISION_PAD_Y,
  LABEL_DUPLICATE_NAME_RADIUS_PX,
  LABEL_MAX_MARKER_RAD_PX,
  LABEL_MIN_MARKER_DIST_PX,
  LABEL_VIEWPORT_EDGE_PAD_PX,
  normaliseLabelNameForDedup,
  type LabelHorizontalAnchor,
  type MiddleAlignedLabelBox,
} from '@framework/stadester/stadester_label_metrics.ts'
import { calcMercatorYFast } from '@framework/stadester/stadester_subquad.ts'

export interface ScreenspaceOccupiedBox {
  cx?: number
  cy?: number
  polityName?: string
  stateId?: string
  x1: number
  x2: number
  y1: number
  y2: number
}

export interface ScreenspaceLabelFilterOptions {
  enableCollision?: boolean
  excludedScreenBoxes?: ScreenspaceOccupiedBox[]
  fontReady?: boolean
  labelFontSize?: number
  nationalLabelBoxes?: ScreenspaceOccupiedBox[]
  outOccupiedBoxes?: ScreenspaceOccupiedBox[]
  previousOutput?: any[] | null
}

let DEG_TO_RAD = Math.PI/180
let MEASURE_FONT_SIZE = 64
let NAT_LABEL_CLEARANCE_GAP_PX = 4
let NAT_LABEL_PAD_X = 3
let NAT_LABEL_PAD_Y = 3

//Reusable zero-GC scratch arrays for synchronous per-frame collision filtering and middle-aligned placement
let acc_mr = new Float32Array(512)
let acc_mx = new Float32Array(512)
let acc_my = new Float32Array(512)
let acc_names: string[] = []
let acc_x1 = new Float32Array(512)
let acc_x2 = new Float32Array(512)
let acc_y1 = new Float32Array(512)
let acc_y2 = new Float32Array(512)
let align_anchor = new Uint8Array(512)
let align_flag = new Uint8Array(512)
let align_offset_x = new Float32Array(512)
let keep_mask = new Uint8Array(512)

let tmp_aligned_box: MiddleAlignedLabelBox = {
  alignment_baseline: 'center',
  box_x1: 0,
  box_x2: 0,
  box_y1: 0,
  box_y2: 0,
  is_aligned: false,
  offset_x: 0,
  offset_y: 0,
  text_anchor: 'start',
}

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
 * Ensures module-scoped scratch typed arrays can hold at least `arg0_needed` labels.
 *
 * @param {number} arg0_needed
 *
 * @returns {void}
 */
function ensureFilterScratchCapacity (arg0_needed: number): void {
  //Convert from parameters
  let needed = arg0_needed

  //Function body
  if (keep_mask.length < needed) {
    let next_cap = Math.max(512, needed)
    acc_mr = new Float32Array(next_cap)
    acc_mx = new Float32Array(next_cap)
    acc_my = new Float32Array(next_cap)
    acc_x1 = new Float32Array(next_cap)
    acc_x2 = new Float32Array(next_cap)
    acc_y1 = new Float32Array(next_cap)
    acc_y2 = new Float32Array(next_cap)
    align_anchor = new Uint8Array(next_cap)
    align_flag = new Uint8Array(next_cap)
    align_offset_x = new Float32Array(next_cap)
    keep_mask = new Uint8Array(next_cap)
  }
}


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
function getCachedGlobeViewport (arg0_view_state: any, arg1_width: number, arg2_height: number): any {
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
function getCachedMercatorViewport (arg0_view_state: any, arg1_width: number, arg2_height: number): any {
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
function getCachedOrbitViewport (arg0_view_state: any, arg1_width: number, arg2_height: number): any {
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
 * Checks whether a label object already carries the exact target middle-aligned horizontal properties
 * (within 0,25 px tolerance).
 *
 * @param {any} arg0_label
 * @param {boolean} arg1_is_aligned
 * @param {LabelHorizontalAnchor} arg2_anchor
 * @param {number} arg3_offset_x
 *
 * @returns {boolean}
 */
function hasMatchingLabelAlignment (
  arg0_label: any,
  arg1_is_aligned: boolean,
  arg2_anchor: LabelHorizontalAnchor,
  arg3_offset_x: number
): boolean {
  //Convert from parameters
  let anchor = arg2_anchor
  let is_aligned = arg1_is_aligned
  let label = arg0_label
  let offset_x = arg3_offset_x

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
    Math.abs(label.labelOffsetY) < 0.25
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
function isSameBaseLabelDatum (arg0_a: any, arg1_b: any): boolean {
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
function measureRenderedLabelPillWidthPx (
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


/**
 * Synchronously aligns and filters already-placed Stadestér labels against the live camera `viewState`
 * and viewport dimensions using strictly `vertical-align: middle` horizontal slots (`Right` / `Left`),
 * preventing edge clipping, rapid-zoom collisions, marker-dot occlusion, nearby duplicates, or Globe
 * back-hemisphere bleed-through.
 *
 * Preserves ascending painter's order (`non-capitals asc, capitals asc`) and returns the
 * original array reference (or `previousOutput`) whenever the surviving label set and alignments
 * are unchanged, avoiding unnecessary Deck.gl GPU buffer re-uploads during panning and zoom-in.
 *
 * @param {any[]} arg0_labels
 * @param {string} arg1_projection
 * @param {any} arg2_view_state
 * @param {number} arg3_viewport_w
 * @param {number} arg4_viewport_h
 * @param {ScreenspaceLabelFilterOptions} [arg5_options]
 *
 * @returns {any[]}
 */
export function filterStadesterLabelsInScreenspace (
  arg0_labels: any[],
  arg1_projection: string,
  arg2_view_state: any,
  arg3_viewport_w: number,
  arg4_viewport_h: number,
  arg5_options?: ScreenspaceLabelFilterOptions
): any[] {
  //Convert from parameters
  let labels = arg0_labels
  let options = (arg5_options) ? arg5_options : {}
  let projection = arg1_projection
  let view_state = arg2_view_state
  let viewport_h = arg4_viewport_h
  let viewport_w = arg3_viewport_w

  //Guard clauses
  if (!labels || labels.length === 0 || !view_state || viewport_w <= 0 || viewport_h <= 0)
    return labels

  //Declare local instance variables
  let dup_r2 = LABEL_DUPLICATE_NAME_RADIUS_PX*LABEL_DUPLICATE_NAME_RADIUS_PX
  let enable_collision = options.enableCollision !== false
  let font_family = options.fontReady ? 'Karla, sans-serif' : 'Karla, Arial, sans-serif'
  let half_h = viewport_h*0.5
  let half_w = viewport_w*0.5
  let is_cartesian = projection === 'EqualEarth' || projection === 'Equirectangular'
  let is_globe = projection === 'Globe'
  let label_font_scale = (options.labelFontSize !== undefined && Number.isFinite(options.labelFontSize))
    ? Math.max(0.5, Math.min(2.0, options.labelFontSize))
    : 1.0
  let min_d2 = LABEL_MIN_MARKER_DIST_PX*LABEL_MIN_MARKER_DIST_PX
  let n = labels.length
  let pad_x = 4*label_font_scale
  let prev_out = options.previousOutput

  //Function body
  //Ensure ascending priority order (non-capitals ascending first, then capitals ascending last)
  let is_sorted_asc = true
  for (let i = 1; i < n; i++) {
    if (compareLabelsByPriorityAsc(labels[i - 1], labels[i]) > 0) {
      is_sorted_asc = false
      break
    }
  }
  let ordered_labels = is_sorted_asc ? labels : [...labels].sort(compareLabelsByPriorityAsc)

  //Precompute projection parameters for live camera
  let cam_len = 0
  let cam_nx = 0
  let cam_ny = 0
  let cam_nz = 0
  let cart_is_flat = true
  let cart_scale = 1
  let cart_tx = 0
  let cart_ty = 0
  let g_p0 = 0
  let g_p1 = 0
  let g_p11 = 0
  let g_p12 = 0
  let g_p13 = 0
  let g_p15 = 1
  let g_p3 = 0
  let g_p4 = 0
  let g_p5 = 0
  let g_p7 = 0
  let g_p8 = 0
  let g_p9 = 0
  let globe_vp: any = null
  let has_globe_mat = false
  let horizon_dot = 0
  let m_c_lng = 0
  let m_c_merc_y = 0.5
  let m_world_size = 512
  let m_ws_over_360 = 512/360
  let merc_is_flat = false
  let merc_vp: any = null
  let orbit_vp: any = null

  if (is_globe) {
    globe_vp = getCachedGlobeViewport(view_state, viewport_w, viewport_h)
    let cam_pos = globe_vp?.cameraPosition
    if (cam_pos) {
      cam_len = Math.hypot(cam_pos[0], cam_pos[1], cam_pos[2])
      if (cam_len > 0.001) {
        cam_nx = cam_pos[0]/cam_len
        cam_ny = cam_pos[1]/cam_len
        cam_nz = cam_pos[2]/cam_len
        horizon_dot = 256/cam_len
      }
    }
    let mat = globe_vp?.pixelProjectionMatrix
    if (mat && mat.length >= 16) {
      has_globe_mat = true
      g_p0 = mat[0]*256
      g_p1 = mat[1]*256
      g_p3 = mat[3]*256
      g_p4 = mat[4]*256
      g_p5 = mat[5]*256
      g_p7 = mat[7]*256
      g_p8 = mat[8]*256
      g_p9 = mat[9]*256
      g_p11 = mat[11]*256
      g_p12 = mat[12]
      g_p13 = mat[13]
      g_p15 = mat[15]
    }
  } else if (is_cartesian) {
    let raw_zoom = Array.isArray(view_state.zoom) ? view_state.zoom[0] : view_state.zoom
    let rot_orbit = Number.isFinite(view_state.rotationOrbit) ? view_state.rotationOrbit : 0
    let rot_x = Number.isFinite(view_state.rotationX) ? view_state.rotationX : 0
    cart_is_flat = (Math.abs(rot_x) <= 1e-4 && Math.abs(rot_orbit) <= 1e-4)
    if (cart_is_flat) {
      cart_scale = Math.pow(2, Number.isFinite(raw_zoom) ? raw_zoom : 1)
      cart_tx = Number.isFinite(view_state.target?.[0]) ? view_state.target[0] : 0
      cart_ty = Number.isFinite(view_state.target?.[1]) ? view_state.target[1] : 0
    } else {
      orbit_vp = getCachedOrbitViewport(view_state, viewport_w, viewport_h)
    }
  } else {
    let pitch = Math.max(0, Math.min(85, Number.isFinite(view_state.pitch) ? view_state.pitch : 0))
    let bearing = Number.isFinite(view_state.bearing) ? view_state.bearing : 0
    let zoom = Number.isFinite(view_state.zoom) ? view_state.zoom : 1.2
    m_world_size = 512*Math.pow(2, zoom)
    m_ws_over_360 = m_world_size/360
    m_c_lng = Number.isFinite(view_state.longitude) ? view_state.longitude : 0
    m_c_merc_y = calcMercatorYFast(Number.isFinite(view_state.latitude) ? view_state.latitude : 20)
    merc_is_flat = (pitch === 0 && bearing === 0)
    if (!merc_is_flat)
      merc_vp = getCachedMercatorViewport(view_state, viewport_w, viewport_h)
  }

  ensureFilterScratchCapacity(n)
  acc_names.length = 0
  let acc_count = 0
  let all_source_unchanged = is_sorted_asc
  let kept_count = 0
  let seen_keys = new Set<string>()

  //Evaluate descending by priority (capitals descending first, then non-capitals descending)
  for (let i = n - 1; i >= 0; i--) {
    let lbl = ordered_labels[i]
    keep_mask[i] = 0
    if (!lbl || !lbl.position) {
      all_source_unchanged = false
      continue
    }
    let lbl_key = typeof lbl.key === 'string' ? lbl.key : ''
    if (lbl_key) {
      if (seen_keys.has(lbl_key)) {
        all_source_unchanged = false
        continue
      }
      seen_keys.add(lbl_key)
    }

    let px = lbl.position[0]
    let py = lbl.position[1]
    if (!Number.isFinite(px) || !Number.isFinite(py)) {
      all_source_unchanged = false
      continue
    }

    let sx = 0
    let sy = 0
    if (is_globe) {
      let c_lon = Array.isArray(lbl.rawCoords) && Number.isFinite(lbl.rawCoords[0]) ? lbl.rawCoords[0] : px
      let c_lat = Array.isArray(lbl.rawCoords) && Number.isFinite(lbl.rawCoords[1]) ? lbl.rawCoords[1] : py
      let lambda = c_lon*DEG_TO_RAD
      let phi = c_lat*DEG_TO_RAD
      let cos_phi = Math.cos(phi)
      let ux = Math.sin(lambda)*cos_phi
      let uy = -Math.cos(lambda)*cos_phi
      let uz = Math.sin(phi)
      if (cam_len > 0.001 && (ux*cam_nx + uy*cam_ny + uz*cam_nz - horizon_dot) < -0.005) {
        all_source_unchanged = false
        continue
      }
      if (has_globe_mat) {
        let w_clip = g_p3*ux + g_p7*uy + g_p11*uz + g_p15
        if (w_clip <= 0) {
          all_source_unchanged = false
          continue
        }
        let inv_w = 1/w_clip
        sx = (g_p0*ux + g_p4*uy + g_p8*uz + g_p12)*inv_w
        sy = (g_p1*ux + g_p5*uy + g_p9*uz + g_p13)*inv_w
      } else if (globe_vp) {
        let gp = globe_vp.project([c_lon, c_lat])
        sx = gp[0]
        sy = gp[1]
      } else {
        all_source_unchanged = false
        continue
      }
    } else if (is_cartesian) {
      if (cart_is_flat) {
        sx = half_w + (px - cart_tx)*cart_scale
        sy = half_h - (py - cart_ty)*cart_scale
      } else if (orbit_vp) {
        let op = orbit_vp.project([px, py, 0])
        if (!op || op.length < 2 || (op.length >= 3 && op[2] >= 1.0)) {
          all_source_unchanged = false
          continue
        }
        sx = op[0]
        sy = op[1]
      } else {
        all_source_unchanged = false
        continue
      }
    } else if (merc_is_flat) {
      sx = half_w + (px - m_c_lng)*m_ws_over_360
      sy = half_h + (calcMercatorYFast(py) - m_c_merc_y)*m_world_size
    } else if (merc_vp) {
      let mp = merc_vp.project([px, py, 0])
      if (!mp || mp.length < 2 || (mp.length >= 3 && mp[2] >= 1.0)) {
        all_source_unchanged = false
        continue
      }
      sx = mp[0]
      sy = mp[1]
    }

    if (!Number.isFinite(sx) || !Number.isFinite(sy)) {
      all_source_unchanged = false
      continue
    }

    let rad = Number.isFinite(lbl.pixelRadius) ? lbl.pixelRadius : 3.25
    if (!isCityMarkerInViewport(sx, sy, rad, viewport_w, viewport_h)) {
      all_source_unchanged = false
      continue
    }

    let is_top10 = Boolean(lbl.isTop10)
    let label_text = typeof lbl.shortName === 'string' ? lbl.shortName : ''
    let norm_name = normaliseLabelNameForDedup(label_text)

    //Reject co-located suburbs (non-Top-10) and nearby duplicate display names identically to the worker grid
    if (enable_collision && acc_count > 0) {
      let blocked_by_marker = false
      for (let a = 0; a < acc_count; a++) {
        let dx = sx - acc_mx[a]
        let dy = sy - acc_my[a]
        let d2 = dx*dx + dy*dy
        if ((!is_top10 && d2 < min_d2) || (norm_name && d2 < dup_r2 && acc_names[a] === norm_name)) {
          blocked_by_marker = true
          break
        }
      }
      if (blocked_by_marker) {
        all_source_unchanged = false
        continue
      }
    }

    let fs = calcLabelFontSizePx(lbl.population, label_font_scale)
    let hh = calcLabelHalfHeightPx(fs, label_font_scale)
    let meas_tw = measureRenderedLabelPillWidthPx(label_text, fs, pad_x, font_family)
    let tw = meas_tw > 0 ? meas_tw : estimateStringLabelWidthPx(label_text, fs, label_font_scale)
    if (tw <= 0) {
      all_source_unchanged = false
      continue
    }

    let ex_boxes = options.excludedScreenBoxes
    let nat_boxes = options.nationalLabelBoxes
    let hit_nat_ref: { box: ScreenspaceOccupiedBox | null } = { box: null }

    //Deduplicate city-state settlement labels in standalone national-label mode so e.g. `(Pate)` does
    //not render alongside an identical `Pate` city label (`(Pate) Pate`).
    if (nat_boxes && nat_boxes.length > 0 && label_text) {
      let dedup_max_dist = Math.max(120, rad + 100)
      let lbl_sid = lbl.capitalStateId ?? lbl.capital_state_id
      let lbl_sid_str = (lbl_sid !== undefined && lbl_sid !== null) ? String(lbl_sid) : ''
      let lbl_polity_lower = String(lbl.capital_state_name || lbl.capitalOf || '').trim().toLowerCase()
      let is_deduped = false
      for (let e = 0; e < nat_boxes.length; e++) {
        let nb = nat_boxes[e]
        if (!nb.polityName)
          continue
        let nb_cx = nb.cx !== undefined ? nb.cx : (nb.x1 + nb.x2)*0.5
        let nb_cy = nb.cy !== undefined ? nb.cy : (nb.y1 + nb.y2)*0.5
        let dist = Math.hypot(sx - nb_cx, sy - nb_cy)
        let is_same_cap_polity = Boolean(
          lbl.isCapital && (
            (lbl_sid_str && nb.stateId && lbl_sid_str === nb.stateId) ||
            (lbl_polity_lower && nb.polityName.toLowerCase() === lbl_polity_lower)
          )
        )
        if (dist > dedup_max_dist && !(is_same_cap_polity && dist <= Math.max(220, rad + 200)))
          continue
        if (isCityStateCapitalNameMatch(nb.polityName, label_text, [lbl.name, lbl.other_names, lbl.historical_names])) {
          is_deduped = true
          break
        }
      }
      if (is_deduped) {
        all_source_unchanged = false
        continue
      }
    }

    let placed_slot = false
    let box_x1 = 0
    let box_x2 = 0
    let box_y1 = 0
    let box_y2 = 0

    let isBoxClearOfAll = (
      arg0_cx1: number,
      arg1_cy1: number,
      arg2_cx2: number,
      arg3_cy2: number,
      arg4_record_nat: boolean
    ): boolean => {
      if (ex_boxes && ex_boxes.length > 0) {
        for (let e = 0; e < ex_boxes.length; e++) {
          let ex = ex_boxes[e]
          if (arg2_cx2 > ex.x1 - 4 && arg0_cx1 < ex.x2 + 4 && arg3_cy2 > ex.y1 - 4 && arg1_cy1 < ex.y2 + 4)
            return false
        }
      }
      if (nat_boxes && nat_boxes.length > 0) {
        for (let e = 0; e < nat_boxes.length; e++) {
          let nb = nat_boxes[e]
          if (arg2_cx2 > nb.x1 - NAT_LABEL_PAD_X && arg0_cx1 < nb.x2 + NAT_LABEL_PAD_X && arg3_cy2 > nb.y1 - NAT_LABEL_PAD_Y && arg1_cy1 < nb.y2 + NAT_LABEL_PAD_Y) {
            if (arg4_record_nat && !hit_nat_ref.box)
              hit_nat_ref.box = nb
            return false
          }
        }
      }
      if (enable_collision) {
        for (let a = 0; a < acc_count; a++) {
          if (
            arg0_cx1 < acc_x2[a] + LABEL_COLLISION_PAD_X &&
            arg2_cx2 > acc_x1[a] - LABEL_COLLISION_PAD_X &&
            arg1_cy1 < acc_y2[a] + LABEL_COLLISION_PAD_Y &&
            arg3_cy2 > acc_y1[a] - LABEL_COLLISION_PAD_Y
          )
            return false
          let m_pad = acc_mr[a] + 1.5
          if (
            arg0_cx1 < acc_mx[a] + m_pad &&
            arg2_cx2 > acc_mx[a] - m_pad &&
            arg1_cy1 < acc_my[a] + m_pad &&
            arg3_cy2 > acc_my[a] - m_pad
          )
            return false
        }
      }
      return true
    }

    //Try the worker's assigned horizontal side first to preserve visual stability during pan/zoom
    let first_slot = lbl.labelAnchor === 'end' ? 1 : 0
    let second_slot = 1 - first_slot
    for (let s = 0; s < 2; s++) {
      let slot_idx = s === 0 ? first_slot : second_slot
      if (!computeMiddleAlignedLabelSlot(slot_idx, sx, sy, rad, tw, hh, pad_x, viewport_w, viewport_h, tmp_aligned_box))
        continue
      let cx1 = tmp_aligned_box.box_x1
      let cx2 = tmp_aligned_box.box_x2
      let cy1 = tmp_aligned_box.box_y1
      let cy2 = tmp_aligned_box.box_y2

      if (!isBoxClearOfAll(cx1, cy1, cx2, cy2, true))
        continue

      box_x1 = cx1
      box_x2 = cx2
      box_y1 = cy1
      box_y2 = cy2
      placed_slot = true
      break
    }

    //When both standard horizontal slots are blocked by a standalone national badge right beside the marker,
    //try tight horizontal middle-aligned clearance slots immediately right/left of that badge.
    if (!placed_slot && hit_nat_ref.box !== null) {
      let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, viewport_w*0.1, viewport_h*0.1)
      let max_h_dist = calcLabelMarkerGapPx(rad) + 18*label_font_scale
      let nb = hit_nat_ref.box
      let clearance_slots: Array<{
        anchor: LabelHorizontalAnchor
        cx1: number
        cx2: number
        cy1: number
        cy2: number
        ox: number
        valid: boolean
      }> = [
        {
          anchor: 'start',
          cx1: nb.x2 + NAT_LABEL_CLEARANCE_GAP_PX,
          cx2: (nb.x2 + NAT_LABEL_CLEARANCE_GAP_PX) + tw,
          cy1: sy - hh,
          cy2: sy + hh,
          ox: (nb.x2 + NAT_LABEL_CLEARANCE_GAP_PX + pad_x) - sx,
          valid: (nb.x2 + NAT_LABEL_CLEARANCE_GAP_PX) > sx && ((nb.x2 + NAT_LABEL_CLEARANCE_GAP_PX) - sx) <= max_h_dist,
        },
        {
          anchor: 'end',
          cx1: (nb.x1 - NAT_LABEL_CLEARANCE_GAP_PX) - tw,
          cx2: nb.x1 - NAT_LABEL_CLEARANCE_GAP_PX,
          cy1: sy - hh,
          cy2: sy + hh,
          ox: (nb.x1 - NAT_LABEL_CLEARANCE_GAP_PX - pad_x) - sx,
          valid: (nb.x1 - NAT_LABEL_CLEARANCE_GAP_PX) < sx && (sx - (nb.x1 - NAT_LABEL_CLEARANCE_GAP_PX)) <= max_h_dist,
        },
      ]

      for (let c = 0; c < clearance_slots.length; c++) {
        let cs = clearance_slots[c]
        if (!cs.valid)
          continue
        if (cs.cx1 < edge_pad || cs.cx2 > viewport_w - edge_pad || cs.cy1 < edge_pad || cs.cy2 > viewport_h - edge_pad)
          continue
        if (!isBoxClearOfAll(cs.cx1, cs.cy1, cs.cx2, cs.cy2, false))
          continue
        tmp_aligned_box.alignment_baseline = 'center'
        tmp_aligned_box.box_x1 = cs.cx1
        tmp_aligned_box.box_x2 = cs.cx2
        tmp_aligned_box.box_y1 = cs.cy1
        tmp_aligned_box.box_y2 = cs.cy2
        tmp_aligned_box.is_aligned = true
        tmp_aligned_box.offset_x = cs.ox
        tmp_aligned_box.offset_y = 0
        tmp_aligned_box.text_anchor = cs.anchor
        box_x1 = cs.cx1
        box_x2 = cs.cx2
        box_y1 = cs.cy1
        box_y2 = cs.cy2
        placed_slot = true
        break
      }
    }

    //Guaranteed Top-10 fallback: keep the least-overlapping in-viewport horizontal slot clear of Overlay Graphs
    if (!placed_slot && is_top10) {
      let best_slot = -1
      let best_area = Infinity
      for (let s = 0; s < 2; s++) {
        let slot_idx = s === 0 ? first_slot : second_slot
        if (!computeMiddleAlignedLabelSlot(slot_idx, sx, sy, rad, tw, hh, pad_x, viewport_w, viewport_h, tmp_aligned_box))
          continue
        let cx1 = tmp_aligned_box.box_x1
        let cx2 = tmp_aligned_box.box_x2
        let cy1 = tmp_aligned_box.box_y1
        let cy2 = tmp_aligned_box.box_y2
        let hit_ex = false
        if (ex_boxes && ex_boxes.length > 0) {
          for (let e = 0; e < ex_boxes.length; e++) {
            let ex = ex_boxes[e]
            if (cx2 > ex.x1 - 4 && cx1 < ex.x2 + 4 && cy2 > ex.y1 - 4 && cy1 < ex.y2 + 4) {
              hit_ex = true
              break
            }
          }
        }
        if (hit_ex)
          continue
        let area = 0
        if (enable_collision) {
          for (let a = 0; a < acc_count; a++) {
            let ox = Math.max(0, Math.min(cx2, acc_x2[a]) - Math.max(cx1, acc_x1[a]))
            let oy = Math.max(0, Math.min(cy2, acc_y2[a]) - Math.max(cy1, acc_y1[a]))
            if (ox > 0 && oy > 0)
              area += ox*oy
          }
        }
        if (area < best_area) {
          best_area = area
          best_slot = slot_idx
        }
      }
      if (best_slot !== -1) {
        computeMiddleAlignedLabelSlot(best_slot, sx, sy, rad, tw, hh, pad_x, viewport_w, viewport_h, tmp_aligned_box)
        box_x1 = tmp_aligned_box.box_x1
        box_x2 = tmp_aligned_box.box_x2
        box_y1 = tmp_aligned_box.box_y1
        box_y2 = tmp_aligned_box.box_y2
        placed_slot = true
      }
    }

    if (!placed_slot) {
      all_source_unchanged = false
      continue
    }

    if (enable_collision) {
      acc_x1[acc_count] = box_x1
      acc_x2[acc_count] = box_x2
      acc_y1[acc_count] = box_y1
      acc_y2[acc_count] = box_y2
      acc_mx[acc_count] = sx
      acc_my[acc_count] = sy
      acc_mr[acc_count] = Math.max(3.25, Math.min(6, rad))
      acc_names[acc_count] = norm_name
      acc_count++
    }
    if (options.outOccupiedBoxes) {
      options.outOccupiedBoxes.push({
        x1: box_x1,
        x2: box_x2,
        y1: box_y1,
        y2: box_y2,
      })
    }

    keep_mask[i] = 1
    align_flag[i] = tmp_aligned_box.is_aligned ? 1 : 0
    align_anchor[i] = tmp_aligned_box.text_anchor === 'end' ? 1 : 0
    align_offset_x[i] = tmp_aligned_box.offset_x

    if (all_source_unchanged) {
      if (!hasMatchingLabelAlignment(
        lbl,
        tmp_aligned_box.is_aligned,
        tmp_aligned_box.text_anchor,
        tmp_aligned_box.offset_x
      ))
        all_source_unchanged = false
    }

    kept_count++
  }

  //Preserve reference identity when all labels survive with unchanged alignment
  if (all_source_unchanged && kept_count === n)
    return labels

  //Check if surviving set + alignments match previousOutput identically (avoids GPU re-upload during smooth pan)
  if (prev_out && prev_out.length === kept_count) {
    let matches_prev = true
    let p_idx = 0
    for (let i = 0; i < n; i++) {
      if (keep_mask[i] !== 1)
        continue
      let prev_lbl = prev_out[p_idx++]
      let src_lbl = ordered_labels[i]
      let next_is_aligned = align_flag[i] === 1
      let next_anchor: LabelHorizontalAnchor = align_anchor[i] === 1 ? 'end' : 'start'
      if (
        !isSameBaseLabelDatum(prev_lbl, src_lbl) ||
        !hasMatchingLabelAlignment(prev_lbl, next_is_aligned, next_anchor, align_offset_x[i])
      ) {
        matches_prev = false
        break
      }
    }
    if (matches_prev)
      return prev_out
  }

  let out: any[] = new Array(kept_count)
  let write_idx = 0
  for (let i = 0; i < n; i++) {
    if (keep_mask[i] !== 1)
      continue
    let src_lbl = ordered_labels[i]
    let next_is_aligned = align_flag[i] === 1
    let next_anchor: LabelHorizontalAnchor = align_anchor[i] === 1 ? 'end' : 'start'
    let next_ox = align_offset_x[i]

    if (hasMatchingLabelAlignment(src_lbl, next_is_aligned, next_anchor, next_ox)) {
      out[write_idx++] = src_lbl
    } else if (!next_is_aligned) {
      let default_rad = Number.isFinite(src_lbl.pixelRadius) ? src_lbl.pixelRadius : 3.25
      let cleared = { ...src_lbl }
      delete cleared.labelAnchor
      delete cleared.labelBaseline
      delete cleared.labelOffsetX
      delete cleared.labelOffsetY
      if (!Number.isFinite(cleared.pixelRadius))
        cleared.pixelRadius = default_rad
      out[write_idx++] = cleared
    } else {
      out[write_idx++] = {
        ...src_lbl,
        labelAnchor: next_anchor,
        labelBaseline: 'center',
        labelOffsetX: next_ox,
        labelOffsetY: 0,
      }
    }
  }

  //Return statement
  return out
}
