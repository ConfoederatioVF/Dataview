import { isCityStateCapitalNameMatch } from '@framework/atlas/polity_short_names.ts'
import {
  calcLabelFontSizePx,
  calcLabelHalfHeightPx,
  calcLabelMarkerGapPx,
  compareLabelsByPriorityAsc,
  computeMiddleAlignedLabelSlot,
  computeStickyLabelSlotBox,
  estimateStringLabelWidthPx,
  getPreferredHorizontalSlotForRule,
  isBoxAllowedByLabelRule,
  isCityMarkerInViewport,
  isStrictSideLockedRule,
  LABEL_DUPLICATE_NAME_RADIUS_PX,
  LABEL_MIN_MARKER_DIST_PX,
  LABEL_VIEWPORT_EDGE_PAD_PX,
  normaliseLabelNameForDedup,
  resolveCapitalEnvelopeSlot,
  resolveLabelCollisionPadding,
  resolveLabelPlacementRule,
  resolveStandardEnvelopeSlot,
  resolveTop50FallbackSlot,
  type LabelHorizontalAnchor,
  type MiddleAlignedLabelBox,
} from '@framework/stadester/stadester_label_metrics.ts'
import { buildScreenspacePlaybackOrder } from '@framework/stadester/stadester_label_temporal.ts'
import { calcMercatorYFast } from '@framework/stadester/stadester_subquad.ts'
import {
  getCachedGlobeViewport,
  getCachedMercatorViewport,
  getCachedOrbitViewport,
  hasMatchingLabelAlignment,
  isSameBaseLabelDatum,
  measureRenderedLabelPillWidthPx,
} from './stadester_label_screenspace_utils.ts'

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
  isPlaying?: boolean
  labelFontSize?: number
  labelPadding?: boolean
  nationalLabelBoxes?: ScreenspaceOccupiedBox[]
  outOccupiedBoxes?: ScreenspaceOccupiedBox[]
  previousOutput?: any[] | null
  year?: number
}

let DEG_TO_RAD = Math.PI/180
let NAT_LABEL_CLEARANCE_GAP_PX = 4

//Reusable zero-GC scratch arrays for synchronous per-frame collision filtering and alignment
let acc_mlat = new Float32Array(512)
let acc_mlon = new Float32Array(512)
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
let align_offset_y = new Float32Array(512)
let keep_mask = new Uint8Array(512)
let top50_m_idx = new Int32Array(512)
let top50_mr = new Float32Array(512)
let top50_mx = new Float32Array(512)
let top50_my = new Float32Array(512)
let tmp_proj_xy = { sx: 0, sy: 0 }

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


/**
 * Decodes a compact numeric anchor code (`0 = 'start'`, `1 = 'end'`, `2 = 'middle'`).
 *
 * @param {number} arg0_code
 *
 * @returns {LabelHorizontalAnchor}
 */
function decodeAnchorCode (arg0_code: number): LabelHorizontalAnchor {
  //Return statement
  if (arg0_code === 1)
    return 'end'
  if (arg0_code === 2)
    return 'middle'
  return 'start'
}


/**
 * Encodes a horizontal anchor string into a compact byte (`0 = 'start'`, `1 = 'end'`, `2 = 'middle'`).
 *
 * @param {LabelHorizontalAnchor} arg0_anchor
 *
 * @returns {number}
 */
function encodeAnchorCode (arg0_anchor: LabelHorizontalAnchor): number {
  //Return statement
  if (arg0_anchor === 'end')
    return 1
  if (arg0_anchor === 'middle')
    return 2
  return 0
}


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
    acc_mlat = new Float32Array(next_cap)
    acc_mlon = new Float32Array(next_cap)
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
    align_offset_y = new Float32Array(next_cap)
    keep_mask = new Uint8Array(next_cap)
    top50_m_idx = new Int32Array(next_cap)
    top50_mr = new Float32Array(next_cap)
    top50_mx = new Float32Array(next_cap)
    top50_my = new Float32Array(next_cap)
  }
}


/**
 * Synchronously aligns and filters already-placed Stadestér labels against the live camera `viewState`
 * and viewport dimensions using strictly `vertical-align: middle` horizontal slots (`Right` / `Left`)
 * for standard settlements, plus guaranteed 8-slot/clamped fallback placement for Top-10 settlements
 * so the 10 largest visible cities on screen are never silently dropped by collisions or national badges.
 *
 * Preserves ascending painter's order (`non-capitals asc -> capitals asc -> Top-10 asc`) and returns
 * the original array reference (or `previousOutput`) whenever surviving labels and alignments are unchanged.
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
  let is_playing = Boolean(options.isPlaying)
  let label_font_scale = (options.labelFontSize !== undefined && Number.isFinite(options.labelFontSize))
    ? Math.max(0.5, Math.min(2.0, options.labelFontSize))
    : 1.0
  let label_padding = options.labelPadding !== false
  let coll_pad = resolveLabelCollisionPadding(label_padding, label_font_scale)
  let min_d2 = LABEL_MIN_MARKER_DIST_PX*LABEL_MIN_MARKER_DIST_PX
  let n = labels.length
  let pad_x = 4*label_font_scale
  let prev_out = options.previousOutput

  //Function body
  //Ensure ascending priority order (non-capitals asc -> capitals asc -> Top-10 asc)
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

  //Playback-only hysteresis permutation, preferred horizontal side, and sticky Ring 1–4 placements (never applied on static/paused frames)
  let { eval_order, prev_anchor_by_key, prev_sticky_by_key } = buildScreenspacePlaybackOrder(ordered_labels, prev_out, is_playing)
  let tight_pad_x = coll_pad.tight_delta_x
  let tight_pad_y = coll_pad.tight_delta_y

  let projectLabelToScreen = (arg0_lbl: any): boolean => {
    let px = arg0_lbl.position[0]
    let py = arg0_lbl.position[1]
    if (!Number.isFinite(px) || !Number.isFinite(py))
      return false
    let sx = 0
    let sy = 0
    if (is_globe) {
      let c_lon = Array.isArray(arg0_lbl.rawCoords) && Number.isFinite(arg0_lbl.rawCoords[0]) ? arg0_lbl.rawCoords[0] : px
      let c_lat = Array.isArray(arg0_lbl.rawCoords) && Number.isFinite(arg0_lbl.rawCoords[1]) ? arg0_lbl.rawCoords[1] : py
      let lambda = c_lon*DEG_TO_RAD
      let phi = c_lat*DEG_TO_RAD
      let cos_phi = Math.cos(phi)
      let ux = Math.sin(lambda)*cos_phi
      let uy = -Math.cos(lambda)*cos_phi
      let uz = Math.sin(phi)
      if (cam_len > 0.001 && (ux*cam_nx + uy*cam_ny + uz*cam_nz - horizon_dot) < -0.005)
        return false
      if (has_globe_mat) {
        let w_clip = g_p3*ux + g_p7*uy + g_p11*uz + g_p15
        if (w_clip <= 0)
          return false
        let inv_w = 1/w_clip
        sx = (g_p0*ux + g_p4*uy + g_p8*uz + g_p12)*inv_w
        sy = (g_p1*ux + g_p5*uy + g_p9*uz + g_p13)*inv_w
      } else if (globe_vp) {
        let gp = globe_vp.project([c_lon, c_lat])
        sx = gp[0]
        sy = gp[1]
      } else {
        return false
      }
    } else if (is_cartesian) {
      if (cart_is_flat) {
        sx = half_w + (px - cart_tx)*cart_scale
        sy = half_h - (py - cart_ty)*cart_scale
      } else if (orbit_vp) {
        let op = orbit_vp.project([px, py, 0])
        if (!op || op.length < 2 || (op.length >= 3 && op[2] >= 1.0))
          return false
        sx = op[0]
        sy = op[1]
      } else {
        return false
      }
    } else if (merc_is_flat) {
      sx = half_w + (px - m_c_lng)*m_ws_over_360
      sy = half_h + (calcMercatorYFast(py) - m_c_merc_y)*m_world_size
    } else if (merc_vp) {
      let mp = merc_vp.project([px, py, 0])
      if (!mp || mp.length < 2 || (mp.length >= 3 && mp[2] >= 1.0))
        return false
      sx = mp[0]
      sy = mp[1]
    }
    if (!Number.isFinite(sx) || !Number.isFinite(sy))
      return false
    tmp_proj_xy.sx = sx
    tmp_proj_xy.sy = sy
    return true
  }

  //Pre-collect all visible Top-N marker coordinates so earlier Top-N labels do not land on another Top-N city's dot
  let top50_m_count = 0
  if (enable_collision) {
    for (let e_pos = n - 1; e_pos >= 0; e_pos--) {
      let idx = eval_order ? eval_order[e_pos] : e_pos
      let t_lbl = ordered_labels[idx]
      if (!t_lbl || !t_lbl.isTop10 || !t_lbl.position)
        continue
      if (!projectLabelToScreen(t_lbl))
        continue
      let t_rad = Number.isFinite(t_lbl.pixelRadius) ? t_lbl.pixelRadius : 3.25
      if (!isCityMarkerInViewport(tmp_proj_xy.sx, tmp_proj_xy.sy, t_rad, viewport_w, viewport_h))
        continue
      top50_m_idx[top50_m_count] = idx
      top50_mx[top50_m_count] = tmp_proj_xy.sx
      top50_my[top50_m_count] = tmp_proj_xy.sy
      top50_mr[top50_m_count] = Math.max(3.25, Math.min(6, t_rad)) + 1.5
      top50_m_count++
    }
  }

  //Evaluate descending by priority (Top-50 desc first, then capitals desc, then non-capitals desc)
  for (let e_pos = n - 1; e_pos >= 0; e_pos--) {
    let i = eval_order ? eval_order[e_pos] : e_pos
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

    if (!projectLabelToScreen(lbl)) {
      all_source_unchanged = false
      continue
    }
    let px = lbl.position[0]
    let py = lbl.position[1]
    let sx = tmp_proj_xy.sx
    let sy = tmp_proj_xy.sy

    let rad = Number.isFinite(lbl.pixelRadius) ? lbl.pixelRadius : 3.25
    if (!isCityMarkerInViewport(sx, sy, rad, viewport_w, viewport_h)) {
      all_source_unchanged = false
      continue
    }

    let is_capital = Boolean(lbl.isCapital)
    let is_top10 = Boolean(lbl.isTop10)
    let lbl_tier = Number.isFinite(lbl.labelTier) ? lbl.labelTier : (is_top10 ? 4 : (is_capital ? 3 : 2))
    let is_major_capital = is_capital && lbl_tier >= 3
    let label_text = typeof lbl.shortName === 'string' ? lbl.shortName : ''
    let lbl_lat = Array.isArray(lbl.rawCoords) && Number.isFinite(lbl.rawCoords[1]) ? lbl.rawCoords[1] : py
    let lbl_lon = Array.isArray(lbl.rawCoords) && Number.isFinite(lbl.rawCoords[0]) ? lbl.rawCoords[0] : px
    let norm_name = normaliseLabelNameForDedup(label_text)

    //Reject nearby duplicate display names; non-major settlements also skip markers jammed onto a higher-priority dot
    //(Top-50 settlements and Major Capitals are exempt from marker distance culling so e.g. Washington D.C. near Baltimore renders)
    if (enable_collision && acc_count > 0) {
      let blocked_by_marker = false
      for (let a = 0; a < acc_count; a++) {
        let dx = sx - acc_mx[a]
        let dy = sy - acc_my[a]
        let d2 = dx*dx + dy*dy
        if (norm_name && d2 < dup_r2 && acc_names[a] === norm_name) {
          blocked_by_marker = true
          break
        }
        if (!is_top10 && !is_major_capital && d2 < min_d2) {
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

    //Deduplicate genuine minor city-state settlement labels in standalone national-label mode ONLY when the
    //standalone `(Polity)` badge sits right beside the city dot (never suppress Top-50 settlements or Major Capitals
    //such as Tunis, Singapore, Ciudad de México, Luxembourg, or Rome).
    if (!is_top10 && !is_major_capital && nat_boxes && nat_boxes.length > 0 && label_text) {
      let dedup_max_dist = Math.max(22, rad + 18)
      let is_deduped = false
      for (let e = 0; e < nat_boxes.length; e++) {
        let nb = nat_boxes[e]
        if (!nb.polityName)
          continue
        let nb_cx = nb.cx !== undefined ? nb.cx : (nb.x1 + nb.x2)*0.5
        let nb_cy = nb.cy !== undefined ? nb.cy : (nb.y1 + nb.y2)*0.5
        if (Math.hypot(sx - nb_cx, sy - nb_cy) > dedup_max_dist)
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

    let isBoxClearOfExcluded = (
      arg0_cx1: number,
      arg1_cy1: number,
      arg2_cx2: number,
      arg3_cy2: number
    ): boolean => {
      if (ex_boxes && ex_boxes.length > 0) {
        for (let e = 0; e < ex_boxes.length; e++) {
          let ex = ex_boxes[e]
          if (arg2_cx2 > ex.x1 - 4 && arg0_cx1 < ex.x2 + 4 && arg3_cy2 > ex.y1 - 4 && arg1_cy1 < ex.y2 + 4)
            return false
        }
      }
      return true
    }

    let isBoxClearOfAccBoxesOnly = (
      arg0_cx1: number,
      arg1_cy1: number,
      arg2_cx2: number,
      arg3_cy2: number,
      arg4_extra_pad_y?: number,
      arg5_extra_pad_x?: number
    ): boolean => {
      if (enable_collision) {
        let pad_x = coll_pad.pad_x + (arg5_extra_pad_x ?? 0)
        let pad_y = coll_pad.pad_y + (arg4_extra_pad_y ?? 0)
        for (let a = 0; a < acc_count; a++) {
          if (
            arg0_cx1 < acc_x2[a] + pad_x &&
            arg2_cx2 > acc_x1[a] - pad_x &&
            arg1_cy1 < acc_y2[a] + pad_y &&
            arg3_cy2 > acc_y1[a] - pad_y
          )
            return false
        }
      }
      return true
    }

    let isBoxClearOfNat = (
      arg0_cx1: number,
      arg1_cy1: number,
      arg2_cx2: number,
      arg3_cy2: number,
      arg4_record_nat: boolean
    ): boolean => {
      if (nat_boxes && nat_boxes.length > 0) {
        for (let e = 0; e < nat_boxes.length; e++) {
          let nb = nat_boxes[e]
          if (arg2_cx2 > nb.x1 - coll_pad.nat_pad_x && arg0_cx1 < nb.x2 + coll_pad.nat_pad_x && arg3_cy2 > nb.y1 - coll_pad.nat_pad_y && arg1_cy1 < nb.y2 + coll_pad.nat_pad_y) {
            if (arg4_record_nat && !hit_nat_ref.box)
              hit_nat_ref.box = nb
            return false
          }
        }
      }
      return true
    }

    let isBoxClearOfAcc = (
      arg0_cx1: number,
      arg1_cy1: number,
      arg2_cx2: number,
      arg3_cy2: number
    ): boolean => {
      if (!isBoxClearOfAccBoxesOnly(arg0_cx1, arg1_cy1, arg2_cx2, arg3_cy2, 0))
        return false
      if (enable_collision) {
        let ink_trim_x = coll_pad.ink_trim_x
        let ink_trim_y = coll_pad.ink_trim_y
        let ink_x1 = arg0_cx1 + ink_trim_x
        let ink_x2 = arg2_cx2 - ink_trim_x
        let ink_y1 = arg1_cy1 + ink_trim_y
        let ink_y2 = arg3_cy2 - ink_trim_y
        if (ink_x2 > ink_x1 && ink_y2 > ink_y1) {
          for (let a = 0; a < acc_count; a++) {
            let my = acc_my[a]
            if (ink_y1 >= my + 7.5 || ink_y2 <= my - 7.5)
              continue
            let m_pad = acc_mr[a] + 1.0
            if (
              ink_x1 < acc_mx[a] + m_pad &&
              ink_x2 > acc_mx[a] - m_pad &&
              ink_y1 < my + m_pad &&
              ink_y2 > my - m_pad
            )
              return false
          }
        }
      }
      return true
    }

    let isBoxClearOfAll = (
      arg0_cx1: number,
      arg1_cy1: number,
      arg2_cx2: number,
      arg3_cy2: number,
      arg4_record_nat: boolean
    ): boolean => {
      if (!isBoxClearOfExcluded(arg0_cx1, arg1_cy1, arg2_cx2, arg3_cy2))
        return false
      if (!isBoxClearOfNat(arg0_cx1, arg1_cy1, arg2_cx2, arg3_cy2, arg4_record_nat))
        return false
      return isBoxClearOfAcc(arg0_cx1, arg1_cy1, arg2_cx2, arg3_cy2)
    }

    let isBoxClearOfAllTop50Markers = (
      arg0_cx1: number,
      arg1_cy1: number,
      arg2_cx2: number,
      arg3_cy2: number
    ): boolean => {
      if (enable_collision) {
        for (let t = 0; t < top50_m_count; t++) {
          if (top50_m_idx[t] === i)
            continue
          let my = top50_my[t]
          if (arg1_cy1 >= my + 7.5 || arg3_cy2 <= my - 7.5)
            continue
          let m_pad = top50_mr[t]
          if (arg0_cx1 < top50_mx[t] + m_pad && arg2_cx2 > top50_mx[t] - m_pad && arg1_cy1 < my + m_pad && arg3_cy2 > my - m_pad)
            return false
        }
      }
      return true
    }

    let isBoxClearOfAllText = (
      arg0_cx1: number,
      arg1_cy1: number,
      arg2_cx2: number,
      arg3_cy2: number
    ): boolean => (
      isBoxClearOfExcluded(arg0_cx1, arg1_cy1, arg2_cx2, arg3_cy2) &&
      isBoxClearOfNat(arg0_cx1, arg1_cy1, arg2_cx2, arg3_cy2, false) &&
      isBoxClearOfAccBoxesOnly(arg0_cx1, arg1_cy1, arg2_cx2, arg3_cy2, tight_pad_y, tight_pad_x)
    )

    let acceptTmpBox = (): void => {
      box_x1 = tmp_aligned_box.box_x1
      box_x2 = tmp_aligned_box.box_x2
      box_y1 = tmp_aligned_box.box_y1
      box_y2 = tmp_aligned_box.box_y2
      placed_slot = true
    }

    //0. Playback-only sticky custom slot: lock in exact previous envelope / wedge offset when still clear & within 1 line height
    let label_rule = resolveLabelPlacementRule(label_text, lbl_key, options.year)
    let is_side_locked = isStrictSideLockedRule(label_rule)
    let is_strict_vertical = Boolean(is_side_locked && (label_rule!.side === 'north' || label_rule!.side === 'south'))
    let prev_sticky = (prev_sticky_by_key && lbl_key) ? prev_sticky_by_key.get(lbl_key) : undefined
    if (prev_sticky && prev_sticky.has_custom_offset) {
      if (
        computeStickyLabelSlotBox(prev_sticky, sx, sy, tw, hh, pad_x, viewport_w, viewport_h, tmp_aligned_box, rad) &&
        isBoxAllowedByLabelRule(tmp_aligned_box, sx, sy, label_rule)
      ) {
        let sticky_ok = (is_top10 || is_major_capital)
          ? isBoxClearOfAllText(tmp_aligned_box.box_x1, tmp_aligned_box.box_y1, tmp_aligned_box.box_x2, tmp_aligned_box.box_y2)
          : isBoxClearOfAll(tmp_aligned_box.box_x1, tmp_aligned_box.box_y1, tmp_aligned_box.box_x2, tmp_aligned_box.box_y2, false)
        if (sticky_ok)
          acceptTmpBox()
      }
    }

    //1. Try preferred horizontal side first (protect all Top-50 marker dots on static/new Top-50 labels; preserve incumbent playback side)
    let pref_anchor = (prev_anchor_by_key && lbl_key) ? prev_anchor_by_key.get(lbl_key) : undefined
    let first_slot = getPreferredHorizontalSlotForRule(label_rule, (pref_anchor ?? lbl.labelAnchor) === 'end' ? 1 : 0)
    let second_slot = 1 - first_slot
    let h_slot_limit = is_side_locked ? 1 : 2
    if (!is_strict_vertical) {
      for (let m_pass = (is_top10 && !pref_anchor ? 0 : 1); m_pass < 2 && !placed_slot; m_pass++) {
        let guard_all_dots = m_pass === 0
        for (let s = 0; s < h_slot_limit && !placed_slot; s++) {
          let slot_idx = s === 0 ? first_slot : second_slot
          if (!computeMiddleAlignedLabelSlot(slot_idx, sx, sy, rad, tw, hh, pad_x, viewport_w, viewport_h, tmp_aligned_box))
            continue
          if (!isBoxClearOfAll(tmp_aligned_box.box_x1, tmp_aligned_box.box_y1, tmp_aligned_box.box_x2, tmp_aligned_box.box_y2, m_pass === 1))
            continue
          if (guard_all_dots && !isBoxClearOfAllTop50Markers(tmp_aligned_box.box_x1, tmp_aligned_box.box_y1, tmp_aligned_box.box_x2, tmp_aligned_box.box_y2))
            continue
          acceptTmpBox()
        }
      }
    }

    //2. Tight horizontal middle-aligned clearance immediately right/left of a colliding standalone national badge
    //strictly bounded within one line height (`hh*2`) of the city marker
    if (!placed_slot && hit_nat_ref.box !== null && !is_strict_vertical) {
      let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, viewport_w*0.1, viewport_h*0.1)
      let max_h_dist = Math.max(calcLabelMarkerGapPx(rad), hh*2)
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
        if (is_side_locked && label_rule!.side === 'west' && (cs.anchor !== 'end' || cs.cx2 > sx - 0.5))
          continue
        if (is_side_locked && label_rule!.side === 'east' && (cs.anchor !== 'start' || cs.cx1 < sx + 0.5))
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
        acceptTmpBox()
        break
      }
    }

    //3. Shared feasible-envelope resolution by priority tier:
    // - Tier 4 (Top-50): guaranteed zero-occlusion envelope + vertical bounds + min-distance radial fallback
    // - Tier 3 (Major Capitals): bounded `|dy| <= 10 px` / `nudge <= 7 px` feasible envelope (strict then tight text)
    // - Tier 2 / Tier 0 (Non-Capitals): compact `|dy| <= 6 px` attached feasible envelope (strict box+marker clearance)
    // - Tier 1 (Minor/Microstate Capitals): rigid Step 1 horizontal slots only (never squeeze over major cities)
    if (!placed_slot) {
      if (is_top10) {
        let marker_in_excluded = false
        if (ex_boxes && ex_boxes.length > 0) {
          for (let e = 0; e < ex_boxes.length; e++) {
            let ex = ex_boxes[e]
            if (sx >= ex.x1 && sx <= ex.x2 && sy >= ex.y1 && sy <= ex.y2) {
              marker_in_excluded = true
              break
            }
          }
        }

        if (!marker_in_excluded) {
          let fb_slot = resolveTop50FallbackSlot(
            sx,
            sy,
            rad,
            tw,
            hh,
            pad_x,
            viewport_w,
            viewport_h,
            first_slot,
            (arg0_box) => isBoxClearOfAllText(arg0_box.box_x1, arg0_box.box_y1, arg0_box.box_x2, arg0_box.box_y2),
            (arg0_box) => isBoxClearOfAllTop50Markers(arg0_box.box_x1, arg0_box.box_y1, arg0_box.box_x2, arg0_box.box_y2),
            tmp_aligned_box,
            label_rule
          )
          if (fb_slot !== -1)
            acceptTmpBox()
        }
      } else if (is_major_capital) {
        let cap_slot = resolveCapitalEnvelopeSlot(
          sx,
          sy,
          rad,
          tw,
          hh,
          pad_x,
          viewport_w,
          viewport_h,
          first_slot,
          (arg0_box) => isBoxClearOfAll(arg0_box.box_x1, arg0_box.box_y1, arg0_box.box_x2, arg0_box.box_y2, false),
          (arg0_box) => isBoxClearOfAllText(arg0_box.box_x1, arg0_box.box_y1, arg0_box.box_x2, arg0_box.box_y2),
          tmp_aligned_box,
          label_rule
        )
        if (cap_slot !== -1)
          acceptTmpBox()
      } else if ((!is_capital && lbl_tier >= 2) || is_strict_vertical) {
        let std_slot = resolveStandardEnvelopeSlot(
          sx,
          sy,
          rad,
          tw,
          hh,
          pad_x,
          viewport_w,
          viewport_h,
          first_slot,
          (arg0_box) => isBoxClearOfAll(arg0_box.box_x1, arg0_box.box_y1, arg0_box.box_x2, arg0_box.box_y2, false),
          tmp_aligned_box,
          label_rule
        )
        if (std_slot !== -1)
          acceptTmpBox()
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
      acc_mlat[acc_count] = lbl_lat
      acc_mlon[acc_count] = lbl_lon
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
    align_anchor[i] = encodeAnchorCode(tmp_aligned_box.text_anchor)
    align_offset_x[i] = tmp_aligned_box.offset_x
    align_offset_y[i] = tmp_aligned_box.offset_y

    if (all_source_unchanged) {
      if (!hasMatchingLabelAlignment(
        lbl,
        tmp_aligned_box.is_aligned,
        tmp_aligned_box.text_anchor,
        tmp_aligned_box.offset_x,
        tmp_aligned_box.offset_y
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
      let next_anchor = decodeAnchorCode(align_anchor[i])
      if (
        !isSameBaseLabelDatum(prev_lbl, src_lbl) ||
        !hasMatchingLabelAlignment(prev_lbl, next_is_aligned, next_anchor, align_offset_x[i], align_offset_y[i])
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
    let next_anchor = decodeAnchorCode(align_anchor[i])
    let next_ox = align_offset_x[i]
    let next_oy = align_offset_y[i]

    if (hasMatchingLabelAlignment(src_lbl, next_is_aligned, next_anchor, next_ox, next_oy)) {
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
        labelOffsetY: next_oy,
      }
    }
  }

  //Return statement
  return out
}
