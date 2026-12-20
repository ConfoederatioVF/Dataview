import { _GlobeViewport as GlobeViewport, WebMercatorViewport } from '@deck.gl/core'
import {
  calcLabelFontSizePx,
  calcLabelHalfHeightPx,
  compareLabelsByPriorityAsc,
  estimateStringLabelWidthPx,
  LABEL_COLLISION_PAD_X,
  LABEL_COLLISION_PAD_Y,
} from '@framework/stadester/stadester_label_metrics.ts'
import { calcMercatorYFast } from '@framework/stadester/stadester_subquad.ts'

export interface ScreenspaceLabelFilterOptions {
  enableCollision?: boolean
  labelFontSize?: number
  previousOutput?: any[] | null
}

let DEG_TO_RAD = Math.PI/180

//Reusable zero-GC scratch arrays for synchronous per-frame collision filtering
let acc_x1 = new Float32Array(512)
let acc_x2 = new Float32Array(512)
let acc_y1 = new Float32Array(512)
let acc_y2 = new Float32Array(512)
let keep_mask = new Uint8Array(512)

//Cached Deck.gl viewport instances to avoid allocation churn across identical camera frames
let cached_globe_key = ''
let cached_globe_vp: any = null
let cached_merc_key = ''
let cached_merc_vp: any = null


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
    keep_mask = new Uint8Array(next_cap)
  }
}


/**
 * Returns a cached Deck.gl `GlobeViewport` for the given live camera state and viewport size.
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
  let lat = Number.isFinite(view_state?.latitude) ? view_state.latitude : 20
  let lon = Number.isFinite(view_state?.longitude) ? view_state.longitude : 0
  let zoom = Number.isFinite(view_state?.zoom) ? view_state.zoom : 1.2
  let key = `${width}:${height}:${lon}:${lat}:${zoom}`

  //Function body
  if (cached_globe_vp && cached_globe_key === key)
    return cached_globe_vp

  cached_globe_key = key
  cached_globe_vp = new GlobeViewport({
    height,
    latitude: lat,
    longitude: lon,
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
 * Synchronously filters already-placed Stadestér labels against the live camera `viewState`
 * so rapid zoom-out, pinch inertia, streaming chunks, and Globe rotation can never render
 * colliding labels or back-hemisphere bleed-through on any frame.
 *
 * Preserves ascending painter's order (`non-capitals asc, capitals asc`) and returns the
 * original array reference (or `previousOutput`) whenever the surviving label set is unchanged,
 * avoiding unnecessary Deck.gl GPU buffer re-uploads during panning and zoom-in.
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
  let half_h = viewport_h*0.5
  let half_w = viewport_w*0.5
  let is_cartesian = projection === 'EqualEarth' || projection === 'Equirectangular'
  let is_globe = projection === 'Globe'
  let label_font_scale = (options.labelFontSize !== undefined && Number.isFinite(options.labelFontSize))
    ? Math.max(0.5, Math.min(2.0, options.labelFontSize))
    : 1.0
  let n = labels.length
  let prev_out = options.previousOutput

  //Guard clauses
  if (!enable_collision && !is_globe)
    return labels
  if (n === 1 && !is_globe)
    return labels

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
  let wrap_world_check = false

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
    cart_scale = Math.pow(2, Number.isFinite(raw_zoom) ? raw_zoom : 1)
    cart_tx = Number.isFinite(view_state.target?.[0]) ? view_state.target[0] : 0
    cart_ty = Number.isFinite(view_state.target?.[1]) ? view_state.target[1] : 0
  } else {
    let pitch = Math.max(0, Math.min(85, Number.isFinite(view_state.pitch) ? view_state.pitch : 0))
    let bearing = Number.isFinite(view_state.bearing) ? view_state.bearing : 0
    let zoom = Number.isFinite(view_state.zoom) ? view_state.zoom : 1.2
    m_world_size = 512*Math.pow(2, zoom)
    m_ws_over_360 = m_world_size/360
    m_c_lng = Number.isFinite(view_state.longitude) ? view_state.longitude : 0
    m_c_merc_y = calcMercatorYFast(Number.isFinite(view_state.latitude) ? view_state.latitude : 20)
    merc_is_flat = (pitch === 0 && bearing === 0)
    wrap_world_check = merc_is_flat && m_world_size < (viewport_w + 300)
    if (!merc_is_flat)
      merc_vp = getCachedMercatorViewport(view_state, viewport_w, viewport_h)
  }

  ensureFilterScratchCapacity(n)
  let acc_count = 0
  let kept_count = 0

  //Evaluate descending by priority (highest-priority capitals & largest cities first)
  for (let i = n - 1; i >= 0; i--) {
    let lbl = ordered_labels[i]
    keep_mask[i] = 0
    if (!lbl || !lbl.position)
      continue

    let px = lbl.position[0]
    let py = lbl.position[1]
    if (!Number.isFinite(px) || !Number.isFinite(py))
      continue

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
      if (cam_len > 0.001 && (ux*cam_nx + uy*cam_ny + uz*cam_nz - horizon_dot) < -0.005)
        continue
      if (has_globe_mat) {
        let w_clip = g_p3*ux + g_p7*uy + g_p11*uz + g_p15
        if (w_clip <= 0)
          continue
        let inv_w = 1/w_clip
        sx = (g_p0*ux + g_p4*uy + g_p8*uz + g_p12)*inv_w
        sy = (g_p1*ux + g_p5*uy + g_p9*uz + g_p13)*inv_w
      } else if (globe_vp) {
        let gp = globe_vp.project([c_lon, c_lat])
        sx = gp[0]
        sy = gp[1]
      } else {
        continue
      }
    } else if (is_cartesian) {
      sx = half_w + (px - cart_tx)*cart_scale
      sy = half_h - (py - cart_ty)*cart_scale
    } else if (merc_is_flat) {
      let d_lon = px - m_c_lng
      if (d_lon > 180)
        d_lon -= 360
      else if (d_lon < -180)
        d_lon += 360
      sx = half_w + d_lon*m_ws_over_360
      sy = half_h + (calcMercatorYFast(py) - m_c_merc_y)*m_world_size
    } else if (merc_vp) {
      let mp = merc_vp.project([px, py, 0])
      if (!mp || mp.length < 2 || (mp.length >= 3 && mp[2] >= 1.0))
        continue
      sx = mp[0]
      sy = mp[1]
    }

    if (!Number.isFinite(sx) || !Number.isFinite(sy))
      continue

    if (enable_collision) {
      let rad = Number.isFinite(lbl.pixelRadius) ? lbl.pixelRadius : 3.25
      let fs = calcLabelFontSizePx(lbl.population, label_font_scale)
      let hh = calcLabelHalfHeightPx(fs, label_font_scale)
      let tw = estimateStringLabelWidthPx(lbl.shortName || '', fs, label_font_scale)
      if (tw <= 0)
        continue

      let box_x1 = sx + rad + 4
      let box_x2 = box_x1 + tw
      let box_y1 = sy - hh
      let box_y2 = sy + hh

      let collides = false
      for (let a = 0; a < acc_count; a++) {
        if (box_y1 >= acc_y2[a] + LABEL_COLLISION_PAD_Y || box_y2 <= acc_y1[a] - LABEL_COLLISION_PAD_Y)
          continue
        if (box_x1 < acc_x2[a] + LABEL_COLLISION_PAD_X && box_x2 > acc_x1[a] - LABEL_COLLISION_PAD_X) {
          collides = true
          break
        }
        if (wrap_world_check) {
          if (
            (box_x1 + m_world_size < acc_x2[a] + LABEL_COLLISION_PAD_X && box_x2 + m_world_size > acc_x1[a] - LABEL_COLLISION_PAD_X) ||
            (box_x1 - m_world_size < acc_x2[a] + LABEL_COLLISION_PAD_X && box_x2 - m_world_size > acc_x1[a] - LABEL_COLLISION_PAD_X)
          ) {
            collides = true
            break
          }
        }
      }
      if (collides)
        continue

      acc_x1[acc_count] = box_x1
      acc_x2[acc_count] = box_x2
      acc_y1[acc_count] = box_y1
      acc_y2[acc_count] = box_y2
      acc_count++
    }

    keep_mask[i] = 1
    kept_count++
  }

  //Preserve reference identity when all labels survive unchanged
  if (kept_count === n && is_sorted_asc)
    return labels

  let out: any[] = new Array(kept_count)
  let write_idx = 0
  for (let i = 0; i < n; i++) {
    if (keep_mask[i] === 1)
      out[write_idx++] = ordered_labels[i]
  }

  //Preserve reference identity against previous frame when exact surviving subset is identical
  if (prev_out && prev_out.length === kept_count) {
    let same = true
    for (let i = 0; i < kept_count; i++) {
      if (prev_out[i] !== out[i]) {
        same = false
        break
      }
    }
    if (same)
      return prev_out
  }

  //Return statement
  return out
}
