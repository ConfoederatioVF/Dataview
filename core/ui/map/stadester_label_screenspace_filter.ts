import { OrbitViewport, WebMercatorViewport } from '@deck.gl/core'
import { SmoothGlobeViewport } from '@framework/stadester/SmoothGlobeViewport.ts'
import {
  calcLabelFontSizePx,
  calcLabelHalfHeightPx,
  calcSublabelExtraHeightPx,
  clampLabelCountryRatio,
  compareLabelsByPriorityAsc,
  computeCartographicLabelSlotLayout,
  computeCrowdedCullParams,
  computeViewportAlignedLabelLayout,
  estimateStringLabelWidthPx,
  getCartographicSlotOrder,
  isCityMarkerInViewport,
  LABEL_COLLISION_PAD_X,
  LABEL_COLLISION_PAD_Y,
  LABEL_VIEWPORT_EDGE_PAD_PX,
  resolveLabelCullStrength,
  type LabelHorizontalAnchor,
  type LabelVerticalBaseline,
  type StadesterLabelAlignment,
  type ViewportAlignedLabelBox,
} from '@framework/stadester/stadester_label_metrics.ts'
import { calcMercatorYFast } from '@framework/stadester/stadester_subquad.ts'

export interface ScreenspaceOccupiedBox {
  x1: number
  x2: number
  y1: number
  y2: number
}

export interface ScreenspaceLabelFilterOptions {
  enableCollision?: boolean
  excludedScreenBoxes?: ScreenspaceOccupiedBox[]
  fontReady?: boolean
  heuristicCulling?: boolean
  labelAlignment?: StadesterLabelAlignment
  labelBackgroundDisabled?: boolean
  labelCountryRatio?: number
  labelCullStrength?: number
  labelFontSize?: number
  labelForceMiddle?: boolean
  labelHalo?: boolean
  outOccupiedBoxes?: ScreenspaceOccupiedBox[]
  previousOutput?: any[] | null
}

let DEG_TO_RAD = Math.PI/180
let MEASURE_FONT_SIZE = 64

//Reusable zero-GC scratch arrays for synchronous per-frame collision filtering and viewport alignment
let acc_x1 = new Float32Array(512)
let acc_x2 = new Float32Array(512)
let acc_y1 = new Float32Array(512)
let acc_y2 = new Float32Array(512)
let align_anchor = new Uint8Array(512)
let align_baseline = new Uint8Array(512)
let align_flag = new Uint8Array(512)
let align_offset_x = new Float32Array(512)
let align_offset_y = new Float32Array(512)
let align_sublabel_place = new Uint8Array(512)
let keep_mask = new Uint8Array(512)

let tmp_aligned_box: ViewportAlignedLabelBox = {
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

//Cached Canvas2D glyph advance metrics matching Deck.gl FontAtlasManager (weight 600, 64px)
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
    acc_x1 = new Float32Array(next_cap)
    acc_x2 = new Float32Array(next_cap)
    acc_y1 = new Float32Array(next_cap)
    acc_y2 = new Float32Array(next_cap)
    align_anchor = new Uint8Array(next_cap)
    align_baseline = new Uint8Array(next_cap)
    align_flag = new Uint8Array(next_cap)
    align_offset_x = new Float32Array(next_cap)
    align_offset_y = new Float32Array(next_cap)
    align_sublabel_place = new Uint8Array(next_cap)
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
 * Checks whether a label object already carries the exact target viewport-alignment properties
 * (within 0,25 px tolerance for dynamic boundary offsets).
 *
 * @param {any} arg0_label
 * @param {boolean} arg1_is_aligned
 * @param {LabelHorizontalAnchor} arg2_anchor
 * @param {LabelVerticalBaseline} arg3_baseline
 * @param {number} arg4_offset_x
 * @param {number} arg5_offset_y
 *
 * @returns {boolean}
 */
function hasMatchingLabelAlignment (
  arg0_label: any,
  arg1_is_aligned: boolean,
  arg2_anchor: LabelHorizontalAnchor,
  arg3_baseline: LabelVerticalBaseline,
  arg4_offset_x: number,
  arg5_offset_y: number,
  arg6_sublabel_place?: 'above' | 'below'
): boolean {
  //Convert from parameters
  let anchor = arg2_anchor
  let baseline = arg3_baseline
  let is_aligned = arg1_is_aligned
  let label = arg0_label
  let offset_x = arg4_offset_x
  let offset_y = arg5_offset_y
  let sublabel_place = arg6_sublabel_place

  //Guard clauses
  if (label.nationalSublabelPlacement !== sublabel_place)
    return false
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
    label.labelBaseline === baseline &&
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
    a.nationalSublabel === b.nationalSublabel &&
    a.isCapital === b.isCapital &&
    a.population === b.population &&
    a.pixelRadius === b.pixelRadius &&
    a.position === b.position &&
    a.capitalColor === b.capitalColor
  )
}


/**
 * Measures the rendered Deck.gl `TextLayer` pill width in CSS pixels by summing cached Canvas 2D
 * per-glyph advance widths (matching `FontAtlasManager` at `600 64px`), plus horizontal pill padding.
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
  arg3_font_family: string,
  arg4_no_padding?: boolean
): number {
  //Convert from parameters
  let font_family = arg3_font_family
  let font_size = arg1_font_size
  let no_padding = Boolean(arg4_no_padding)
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
  //Omit all pill/extra padding when background is disabled (2px halo or transparent background)
  return no_padding
    ? em_sum*font_size
    : em_sum*font_size*1.12 + pad_x*2 + 6
}


/**
 * Synchronously aligns and filters already-placed Stadestér labels against the live camera `viewState`
 * and viewport dimensions so city labels never clip past any viewport edge, collide on rapid zoom/pan,
 * or bleed through from the back hemisphere of the Globe.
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
  let enable_collision = options.enableCollision !== false
  let font_family = options.fontReady ? 'Karla, sans-serif' : 'Karla, Arial, sans-serif'
  let half_h = viewport_h*0.5
  let half_w = viewport_w*0.5
  let is_cartesian = projection === 'EqualEarth' || projection === 'Equirectangular'
  let is_globe = projection === 'Globe'
  let raw_zoom_v = Array.isArray(view_state?.zoom) ? view_state.zoom[0] : view_state?.zoom
  let zoom_val = Number.isFinite(raw_zoom_v) ? Number(raw_zoom_v) : 2.0
  let norm_zoom = is_cartesian ? (zoom_val - 1.2) : (is_globe ? (zoom_val - 1.65) : zoom_val)
  let cull_strength = options.labelCullStrength !== undefined
    ? resolveLabelCullStrength(options.labelCullStrength, options.heuristicCulling)
    : (options.heuristicCulling === true ? 1.0 : 0)
  let crowd_params = computeCrowdedCullParams(norm_zoom, cull_strength)
  let hc_allow_noncap_multislot = crowd_params.allow_noncap_multislot
  let hc_noncap_pad_x = crowd_params.noncap_pad_x
  let hc_noncap_pad_y = crowd_params.noncap_pad_y
  let label_alignment: StadesterLabelAlignment = options.labelAlignment === 'center' || options.labelAlignment === 'right'
    ? options.labelAlignment
    : 'left'
  let label_country_ratio = clampLabelCountryRatio(options.labelCountryRatio)
  let label_font_scale = (options.labelFontSize !== undefined && Number.isFinite(options.labelFontSize))
    ? Math.max(0.5, Math.min(2.0, options.labelFontSize))
    : 1.0
  let label_force_middle = options.labelForceMiddle !== false
  let label_halo = Boolean(options.labelHalo)
  let no_bg_padding = label_halo || Boolean(options.labelBackgroundDisabled)
  let coll_pad_x = no_bg_padding ? 0 : LABEL_COLLISION_PAD_X
  let coll_pad_y = no_bg_padding ? 0 : LABEL_COLLISION_PAD_Y
  let n = labels.length
  let pad_x = no_bg_padding ? 0 : 4*label_font_scale
  let pad_y = no_bg_padding ? 0 : 2*label_font_scale
  let prev_out = options.previousOutput
  let slot_order = getCartographicSlotOrder(label_alignment, label_force_middle)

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
  let g_p3 = 0
  let g_p4 = 0
  let g_p5 = 0
  let g_p7 = 0
  let g_p8 = 0
  let g_p9 = 0
  let g_p11 = 0
  let g_p12 = 0
  let g_p13 = 0
  let g_p15 = 1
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
  let acc_count = 0
  let all_source_unchanged = is_sorted_asc
  let kept_count = 0
  let seen_keys = new Set<string>()

  //Evaluate descending by priority (highest-priority capitals & largest cities first)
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

    let is_cap_lbl = Boolean(lbl.isCapital)
    let eff_coll_pad_x = coll_pad_x + (is_cap_lbl ? 0 : hc_noncap_pad_x)
    let eff_coll_pad_y = coll_pad_y + (is_cap_lbl ? 0 : hc_noncap_pad_y)

    let label_text = typeof lbl.shortName === 'string' ? lbl.shortName : ''
    let sub_text = typeof lbl.nationalSublabel === 'string' && lbl.nationalSublabel.length > 0 ? lbl.nationalSublabel : ''
    let fs = calcLabelFontSizePx(lbl.population, label_font_scale)
    let hh = calcLabelHalfHeightPx(fs, label_font_scale, no_bg_padding)
    let est_tw = estimateStringLabelWidthPx(label_text, fs, label_font_scale, no_bg_padding)
    let meas_tw = measureRenderedLabelPillWidthPx(label_text, fs, pad_x, font_family, no_bg_padding)
    let tw = meas_tw > est_tw ? meas_tw : est_tw
    let sub_extra_h = 0
    if (sub_text) {
      let sub_fs = Math.max(5, fs*label_country_ratio)
      let sub_est_tw = estimateStringLabelWidthPx(sub_text, sub_fs, label_font_scale, no_bg_padding)
      let sub_meas_tw = measureRenderedLabelPillWidthPx(sub_text, sub_fs, pad_x, font_family, no_bg_padding)
      let sub_tw = sub_meas_tw > sub_est_tw ? sub_meas_tw : sub_est_tw
      if (sub_tw > tw)
        tw = sub_tw
      sub_extra_h = calcSublabelExtraHeightPx(fs, label_country_ratio)
    }
    if (tw <= 0) {
      all_source_unchanged = false
      continue
    }

    let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, viewport_w*0.1, viewport_h*0.1)
    let ex_boxes = options.excludedScreenBoxes
    let any_slot_fitted = false
    let chosen_sub_place = 0
    let placed_slot = false
    let box_x1 = 0
    let box_x2 = 0
    let box_y1 = 0
    let box_y2 = 0

    let testCandidateBox = (arg0_cx1: number, arg1_cx2: number, arg2_cy1: number, arg3_cy2: number): boolean => {
      if (ex_boxes && ex_boxes.length > 0) {
        for (let e = 0; e < ex_boxes.length; e++) {
          let ex = ex_boxes[e]
          if (arg1_cx2 > ex.x1 - 4 && arg0_cx1 < ex.x2 + 4 && arg3_cy2 > ex.y1 - 4 && arg2_cy1 < ex.y2 + 4)
            return false
        }
      }
      if (enable_collision) {
        for (let a = 0; a < acc_count; a++) {
          if (arg2_cy1 >= acc_y2[a] + eff_coll_pad_y || arg3_cy2 <= acc_y1[a] - eff_coll_pad_y)
            continue
          if (arg0_cx1 < acc_x2[a] + eff_coll_pad_x && arg1_cx2 > acc_x1[a] - eff_coll_pad_x)
            return false
        }
      }
      return true
    }

    let slot_limit = (is_cap_lbl || hc_allow_noncap_multislot) ? slot_order.length : 1
    for (let slot_rank = 0; slot_rank < slot_limit; slot_rank++) {
      let slot_idx = slot_order[slot_rank]
      if (!computeCartographicLabelSlotLayout(slot_idx, sx, sy, rad, tw, hh, pad_x, pad_y, viewport_w, viewport_h, tmp_aligned_box, no_bg_padding))
        continue
      any_slot_fitted = true
      let cx1 = tmp_aligned_box.box_x1
      let cx2 = tmp_aligned_box.box_x2
      let cy1 = tmp_aligned_box.box_y1
      let cy2 = tmp_aligned_box.box_y2

      if (sub_extra_h > 0) {
        //Prefer country name centred beneath capital; flip above if occluded or clipping bottom edge
        if (cy2 + sub_extra_h <= viewport_h - edge_pad && testCandidateBox(cx1, cx2, cy1, cy2 + sub_extra_h)) {
          box_x1 = cx1
          box_x2 = cx2
          box_y1 = cy1
          box_y2 = cy2 + sub_extra_h
          chosen_sub_place = 1
          placed_slot = true
          break
        }
        if (cy1 - sub_extra_h >= edge_pad && testCandidateBox(cx1, cx2, cy1 - sub_extra_h, cy2)) {
          box_x1 = cx1
          box_x2 = cx2
          box_y1 = cy1 - sub_extra_h
          box_y2 = cy2
          chosen_sub_place = 2
          placed_slot = true
          break
        }
        continue
      }

      if (!testCandidateBox(cx1, cx2, cy1, cy2))
        continue

      box_x1 = cx1
      box_x2 = cx2
      box_y1 = cy1
      box_y2 = cy2
      placed_slot = true
      break
    }

    //Fallback for wide labels near horizontal viewport edges
    if (!placed_slot && !any_slot_fitted) {
      computeViewportAlignedLabelLayout(sx, sy, rad, tw, hh, pad_x, pad_y, viewport_w, viewport_h, tmp_aligned_box, label_alignment, label_force_middle)
      let cx1 = tmp_aligned_box.box_x1
      let cx2 = tmp_aligned_box.box_x2
      let cy1 = tmp_aligned_box.box_y1
      let cy2 = tmp_aligned_box.box_y2
      if (sub_extra_h > 0) {
        if (cy2 + sub_extra_h <= viewport_h - edge_pad && testCandidateBox(cx1, cx2, cy1, cy2 + sub_extra_h)) {
          box_x1 = cx1
          box_x2 = cx2
          box_y1 = cy1
          box_y2 = cy2 + sub_extra_h
          chosen_sub_place = 1
          placed_slot = true
        } else if (cy1 - sub_extra_h >= edge_pad && testCandidateBox(cx1, cx2, cy1 - sub_extra_h, cy2)) {
          box_x1 = cx1
          box_x2 = cx2
          box_y1 = cy1 - sub_extra_h
          box_y2 = cy2
          chosen_sub_place = 2
          placed_slot = true
        }
      } else if (testCandidateBox(cx1, cx2, cy1, cy2)) {
        box_x1 = cx1
        box_x2 = cx2
        box_y1 = cy1
        box_y2 = cy2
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
    align_anchor[i] = tmp_aligned_box.text_anchor === 'end'
      ? 1
      : (tmp_aligned_box.text_anchor === 'middle' ? 2 : 0)
    align_baseline[i] = tmp_aligned_box.alignment_baseline === 'top'
      ? 1
      : (tmp_aligned_box.alignment_baseline === 'bottom' ? 2 : 0)
    align_offset_x[i] = tmp_aligned_box.offset_x
    align_offset_y[i] = tmp_aligned_box.offset_y
    align_sublabel_place[i] = chosen_sub_place

    let expected_sub_place: 'above' | 'below' | undefined = chosen_sub_place === 2
      ? 'above'
      : (chosen_sub_place === 1 ? 'below' : undefined)

    if (all_source_unchanged) {
      if (!hasMatchingLabelAlignment(
        lbl,
        tmp_aligned_box.is_aligned,
        tmp_aligned_box.text_anchor,
        tmp_aligned_box.alignment_baseline,
        tmp_aligned_box.offset_x,
        tmp_aligned_box.offset_y,
        expected_sub_place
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
      let next_anchor: LabelHorizontalAnchor = align_anchor[i] === 1
        ? 'end'
        : (align_anchor[i] === 2 ? 'middle' : 'start')
      let next_baseline: LabelVerticalBaseline = align_baseline[i] === 1
        ? 'top'
        : (align_baseline[i] === 2 ? 'bottom' : 'center')
      let next_sub_place: 'above' | 'below' | undefined = align_sublabel_place[i] === 2
        ? 'above'
        : (align_sublabel_place[i] === 1 ? 'below' : undefined)
      if (
        !isSameBaseLabelDatum(prev_lbl, src_lbl) ||
        !hasMatchingLabelAlignment(prev_lbl, next_is_aligned, next_anchor, next_baseline, align_offset_x[i], align_offset_y[i], next_sub_place)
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
    let next_anchor: LabelHorizontalAnchor = align_anchor[i] === 1
      ? 'end'
      : (align_anchor[i] === 2 ? 'middle' : 'start')
    let next_baseline: LabelVerticalBaseline = align_baseline[i] === 1
      ? 'top'
      : (align_baseline[i] === 2 ? 'bottom' : 'center')
    let next_ox = align_offset_x[i]
    let next_oy = align_offset_y[i]
    let next_sub_place: 'above' | 'below' | undefined = align_sublabel_place[i] === 2
      ? 'above'
      : (align_sublabel_place[i] === 1 ? 'below' : undefined)

    if (hasMatchingLabelAlignment(src_lbl, next_is_aligned, next_anchor, next_baseline, next_ox, next_oy, next_sub_place)) {
      out[write_idx++] = src_lbl
    } else if (!next_is_aligned) {
      let default_rad = Number.isFinite(src_lbl.pixelRadius) ? src_lbl.pixelRadius : 3.25
      let cleared = { ...src_lbl }
      delete cleared.labelAnchor
      delete cleared.labelBaseline
      delete cleared.labelOffsetX
      delete cleared.labelOffsetY
      if (next_sub_place)
        cleared.nationalSublabelPlacement = next_sub_place
      else
        delete cleared.nationalSublabelPlacement
      if (!Number.isFinite(cleared.pixelRadius))
        cleared.pixelRadius = default_rad
      out[write_idx++] = cleared
    } else {
      let updated: any = {
        ...src_lbl,
        labelAnchor: next_anchor,
        labelBaseline: next_baseline,
        labelOffsetX: next_ox,
        labelOffsetY: next_oy,
      }
      if (next_sub_place)
        updated.nationalSublabelPlacement = next_sub_place
      else
        delete updated.nationalSublabelPlacement
      out[write_idx++] = updated
    }
  }

  //Return statement
  return out
}
