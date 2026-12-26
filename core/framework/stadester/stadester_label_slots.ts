//Shared Stadestér settlement label slot geometry: strictly vertical-align: middle horizontal slots,
//tight middle-aligned nudges, micro-vertical wedges, Ring 1 fallbacks, compact concentric radial rings,
//and playback sticky custom slot reconstruction.

import {
  calcLabelMarkerGapPx,
  LABEL_COLLISION_PAD_X,
  LABEL_COLLISION_PAD_Y,
  LABEL_HEIGHT_PAD_PX,
  LABEL_VIEWPORT_EDGE_PAD_PX,
  type LabelHorizontalAnchor,
  type MiddleAlignedLabelBox,
} from './stadester_label_metrics.ts'
import type { StickyLabelPlacement } from './stadester_label_temporal.ts'

export let CAPITAL_NUDGES_PX = [4, 7]
export let CAPITAL_TIGHT_WEDGE_Y_PX = [2, 4, 6]
export let CAPITAL_WIDER_WEDGE_Y_PX = [8, 10]
export let LABEL_PLACEMENT_VERSION = 11
export let LABEL_SLOT_COUNT = 2
export let STANDARD_WEDGE_Y_PX = [3]
export let TOP10_FALLBACK_SLOT_COUNT = 8
export let TOP10_MAX_RING = 6
export let TOP10_MICRO_WEDGE_Y_PX = [1.5, 3, 5, 7, 10, 12, 14, 16]
export let TOP10_MIDDLE_NUDGES_PX = [4, 7]
export let TOP10_RADIAL_DIR_COUNT = 16
export let TOP10_ULTRA_WEDGE_Y_PX = [1.5, 3, 5, 7, 10]
export let TOP10_WIDER_WEDGE_Y_PX = [12, 14, 16]


/**
 * Computes a weighted visual dislocation score from a candidate label box to its city marker
 * `(arg1_sx, arg2_sy)`, combining nearest box-edge distance with a vertical drift weight so
 * radial fallbacks stay tightly anchored on their true latitude instead of jumping across cities.
 *
 * @param {MiddleAlignedLabelBox} arg0_box
 * @param {number} arg1_sx
 * @param {number} arg2_sy
 *
 * @returns {number}
 */
export function calcBoxEdgeDistToDot (
  arg0_box: MiddleAlignedLabelBox,
  arg1_sx: number,
  arg2_sy: number
): number {
  //Convert from parameters
  let box = arg0_box
  let sx = arg1_sx
  let sy = arg2_sy

  //Declare local instance variables
  let cy = (box.box_y1 + box.box_y2)*0.5
  let dx = Math.max(box.box_x1 - sx, 0, sx - box.box_x2)
  let dy = Math.max(box.box_y1 - sy, 0, sy - box.box_y2)

  //Return statement
  return Math.hypot(dx, dy) + Math.abs(cy - sy)*0.35
}


/**
 * Computes the horizontal collision padding delta for Top-50 tight-wedge fallback checks.
 * Because `tw` already includes `+8*scale` of legacy pill padding beyond rendered glyph width,
 * removing `1,5*scale` still preserves `~6,5*scale` (`4,9–6,5 px`) of clear horizontal air between glyphs.
 *
 * @param {number} arg0_font_scale
 *
 * @returns {number}
 */
export function calcTop50TightPadX (arg0_font_scale: number): number {
  //Convert from parameters
  let font_scale = (Number.isFinite(arg0_font_scale) && arg0_font_scale > 0) ? arg0_font_scale : 1.0

  //Return statement
  return -(LABEL_COLLISION_PAD_X + 1.5*font_scale)
}


/**
 * Computes the vertical collision padding delta for Top-50 and Capital tight-wedge fallback checks.
 * Because `calcLabelHalfHeightPx` already includes `+3*scale` of legacy pill padding beyond
 * full ascender+descender height (`0,96*fs`), removing `2,16*scale` keeps `0,96*fs + 0,84*scale`
 * centre-to-centre separation (`>= 1,02*fs` worst-case descender-over-cap, zero visual text overlap).
 *
 * @param {number} arg0_font_scale
 *
 * @returns {number}
 */
export function calcTop50TightPadY (arg0_font_scale: number): number {
  //Convert from parameters
  let font_scale = (Number.isFinite(arg0_font_scale) && arg0_font_scale > 0) ? arg0_font_scale : 1.0

  //Return statement
  return -(LABEL_COLLISION_PAD_Y + LABEL_HEIGHT_PAD_PX*0.60*font_scale)
}


/**
 * Computes a tight feasible-envelope label slot at vertical offset `arg1_dy` with horizontal
 * alignment `arg0_align`:
 * - `0`: Right (`start`, shifted outward by optional `arg12_dx_nudge`)
 * - `1`: Left (`end`, shifted outward by optional `arg12_dx_nudge`)
 * - `2`: Centre (`middle`, centered on `sx + arg12_dx_nudge`)
 * - `3`: Quarter-Right (`middle`, `cx = sx + tw*0,25`, dot sits inside left quarter -> `0 px` edge gap)
 * - `4`: Quarter-Left (`middle`, `cx = sx - tw*0,25`, dot sits inside right quarter -> `0 px` edge gap)
 *
 * @param {number} arg0_align
 * @param {number} arg1_dy
 * @param {number} arg2_sx
 * @param {number} arg3_sy
 * @param {number} arg4_rad
 * @param {number} arg5_tw
 * @param {number} arg6_hh
 * @param {number} arg7_pad_x
 * @param {number} arg8_viewport_w
 * @param {number} arg9_viewport_h
 * @param {boolean} arg10_allow_clamp
 * @param {MiddleAlignedLabelBox} arg11_out
 * @param {number} [arg12_dx_nudge=0]
 *
 * @returns {boolean}
 */
export function computeMicroWedgeLabelSlot (
  arg0_align: number,
  arg1_dy: number,
  arg2_sx: number,
  arg3_sy: number,
  arg4_rad: number,
  arg5_tw: number,
  arg6_hh: number,
  arg7_pad_x: number,
  arg8_viewport_w: number,
  arg9_viewport_h: number,
  arg10_allow_clamp: boolean,
  arg11_out: MiddleAlignedLabelBox,
  arg12_dx_nudge?: number
): boolean {
  //Convert from parameters
  let align = arg0_align
  let allow_clamp = arg10_allow_clamp
  let dx_nudge = (arg12_dx_nudge !== undefined && Number.isFinite(arg12_dx_nudge)) ? arg12_dx_nudge : 0
  let dy = arg1_dy
  let hh = arg6_hh
  let out = arg11_out
  let pad_x = arg7_pad_x
  let rad = arg4_rad
  let sx = arg2_sx
  let sy = arg3_sy
  let tw = arg5_tw
  let viewport_h = arg9_viewport_h
  let viewport_w = arg8_viewport_w

  //Declare local instance variables
  let box_x1: number
  let box_x2: number
  let box_y1 = sy + dy - hh
  let box_y2 = sy + dy + hh
  let gap = calcLabelMarkerGapPx(rad)
  let offset_x: number
  let offset_y = dy
  let text_anchor: LabelHorizontalAnchor

  //Function body
  if (align === 1) {
    let eff_gap = gap + Math.max(0, dx_nudge)
    text_anchor = 'end'
    box_x2 = sx - eff_gap
    box_x1 = box_x2 - tw
    offset_x = -(eff_gap + pad_x)
  } else if (align === 2) {
    text_anchor = 'middle'
    box_x1 = sx + dx_nudge - tw*0.5
    box_x2 = sx + dx_nudge + tw*0.5
    offset_x = dx_nudge
  } else if (align === 3) {
    let q_shift = tw*0.25 + dx_nudge
    text_anchor = 'middle'
    box_x1 = sx + q_shift - tw*0.5
    box_x2 = sx + q_shift + tw*0.5
    offset_x = q_shift
  } else if (align === 4) {
    let q_shift = -(tw*0.25 + dx_nudge)
    text_anchor = 'middle'
    box_x1 = sx + q_shift - tw*0.5
    box_x2 = sx + q_shift + tw*0.5
    offset_x = q_shift
  } else {
    let eff_gap = gap + Math.max(0, dx_nudge)
    text_anchor = 'start'
    box_x1 = sx + eff_gap
    box_x2 = box_x1 + tw
    offset_x = eff_gap + pad_x
  }

  if (viewport_w > 0 && viewport_h > 0) {
    let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, viewport_w*0.1, viewport_h*0.1)
    let out_of_bounds = (
      box_x1 < edge_pad ||
      box_x2 > viewport_w - edge_pad ||
      box_y1 < edge_pad ||
      box_y2 > viewport_h - edge_pad
    )
    if (out_of_bounds) {
      if (!allow_clamp)
        return false
      let clamped_x1 = Math.max(edge_pad, Math.min(viewport_w - edge_pad - tw, box_x1))
      let clamped_y1 = Math.max(edge_pad, Math.min(viewport_h - edge_pad - hh*2, box_y1))
      box_x1 = clamped_x1
      box_x2 = clamped_x1 + tw
      box_y1 = clamped_y1
      box_y2 = clamped_y1 + hh*2
      text_anchor = 'middle'
      offset_x = (box_x1 + tw*0.5) - sx
      offset_y = (box_y1 + hh) - sy
    }
  }

  out.alignment_baseline = 'center'
  out.box_x1 = box_x1
  out.box_x2 = box_x2
  out.box_y1 = box_y1
  out.box_y2 = box_y2
  out.is_aligned = true
  out.offset_x = offset_x
  out.offset_y = offset_y
  out.text_anchor = text_anchor

  //Return statement
  return true
}


/**
 * Computes screen-space bounds and Deck.gl horizontal anchor/offsets for a strictly
 * `vertical-align: middle` (`alignment_baseline = 'center'`, `offset_y = 0`) settlement label
 * attached tightly beside its marker at `(arg1_sx, arg2_sy)`:
 * - `slot_idx = 0`: Right of marker (`text_anchor = 'start'`)
 * - `slot_idx = 1`: Left of marker (`text_anchor = 'end'`)
 *
 * Returns `false` when the slot would clip past the padded viewport boundary.
 *
 * @param {number} arg0_slot_idx
 * @param {number} arg1_sx
 * @param {number} arg2_sy
 * @param {number} arg3_rad
 * @param {number} arg4_tw
 * @param {number} arg5_hh
 * @param {number} arg6_pad_x
 * @param {number} arg7_viewport_w
 * @param {number} arg8_viewport_h
 * @param {MiddleAlignedLabelBox} arg9_out
 *
 * @returns {boolean}
 */
export function computeMiddleAlignedLabelSlot (
  arg0_slot_idx: number,
  arg1_sx: number,
  arg2_sy: number,
  arg3_rad: number,
  arg4_tw: number,
  arg5_hh: number,
  arg6_pad_x: number,
  arg7_viewport_w: number,
  arg8_viewport_h: number,
  arg9_out: MiddleAlignedLabelBox
): boolean {
  //Convert from parameters
  let hh = arg5_hh
  let out = arg9_out
  let pad_x = arg6_pad_x
  let rad = arg3_rad
  let slot_idx = arg0_slot_idx
  let sx = arg1_sx
  let sy = arg2_sy
  let tw = arg4_tw
  let viewport_h = arg8_viewport_h
  let viewport_w = arg7_viewport_w

  //Declare local instance variables
  let box_x1: number
  let box_x2: number
  let box_y1 = sy - hh
  let box_y2 = sy + hh
  let gap = calcLabelMarkerGapPx(rad)
  let is_left = slot_idx === 1
  let offset_x: number
  let text_anchor: LabelHorizontalAnchor

  //Function body
  if (is_left) {
    text_anchor = 'end'
    box_x2 = sx - gap
    box_x1 = box_x2 - tw
    offset_x = -(gap + pad_x)
  } else {
    text_anchor = 'start'
    box_x1 = sx + gap
    box_x2 = box_x1 + tw
    offset_x = gap + pad_x
  }

  if (viewport_w > 0 && viewport_h > 0) {
    let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, viewport_w*0.1, viewport_h*0.1)
    if (box_x1 < edge_pad || box_x2 > viewport_w - edge_pad || box_y1 < edge_pad || box_y2 > viewport_h - edge_pad)
      return false
  }

  out.alignment_baseline = 'center'
  out.box_x1 = box_x1
  out.box_x2 = box_x2
  out.box_y1 = box_y1
  out.box_y2 = box_y2
  out.is_aligned = is_left
  out.offset_x = offset_x
  out.offset_y = 0
  out.text_anchor = text_anchor

  //Return statement
  return true
}


/**
 * Computes a nudged `vertical-align: middle` (`offset_y = 0`) horizontal slot shifted outward by
 * `arg1_nudge_px` (`slot 0 = Right`, `slot 1 = Left`) so Top-50 labels stay strictly aligned on
 * their marker latitude and wedge cleanly beside neighbours before leaving `offset_y = 0`.
 *
 * @param {number} arg0_slot_idx
 * @param {number} arg1_nudge_px
 * @param {number} arg2_sx
 * @param {number} arg3_sy
 * @param {number} arg4_rad
 * @param {number} arg5_tw
 * @param {number} arg6_hh
 * @param {number} arg7_pad_x
 * @param {number} arg8_viewport_w
 * @param {number} arg9_viewport_h
 * @param {MiddleAlignedLabelBox} arg10_out
 *
 * @returns {boolean}
 */
export function computeMiddleAlignedNudgedSlot (
  arg0_slot_idx: number,
  arg1_nudge_px: number,
  arg2_sx: number,
  arg3_sy: number,
  arg4_rad: number,
  arg5_tw: number,
  arg6_hh: number,
  arg7_pad_x: number,
  arg8_viewport_w: number,
  arg9_viewport_h: number,
  arg10_out: MiddleAlignedLabelBox
): boolean {
  //Convert from parameters
  let hh = arg6_hh
  let nudge_px = Math.max(0, arg1_nudge_px)
  let out = arg10_out
  let pad_x = arg7_pad_x
  let rad = arg4_rad
  let slot_idx = arg0_slot_idx
  let sx = arg2_sx
  let sy = arg3_sy
  let tw = arg5_tw
  let viewport_h = arg9_viewport_h
  let viewport_w = arg8_viewport_w

  //Declare local instance variables
  let box_x1: number
  let box_x2: number
  let box_y1 = sy - hh
  let box_y2 = sy + hh
  let gap = calcLabelMarkerGapPx(rad) + nudge_px
  let is_left = slot_idx === 1
  let offset_x: number
  let text_anchor: LabelHorizontalAnchor

  //Function body
  if (is_left) {
    text_anchor = 'end'
    box_x2 = sx - gap
    box_x1 = box_x2 - tw
    offset_x = -(gap + pad_x)
  } else {
    text_anchor = 'start'
    box_x1 = sx + gap
    box_x2 = box_x1 + tw
    offset_x = gap + pad_x
  }

  if (viewport_w > 0 && viewport_h > 0) {
    let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, viewport_w*0.1, viewport_h*0.1)
    if (box_x1 < edge_pad || box_x2 > viewport_w - edge_pad || box_y1 < edge_pad || box_y2 > viewport_h - edge_pad)
      return false
  }

  out.alignment_baseline = 'center'
  out.box_x1 = box_x1
  out.box_x2 = box_x2
  out.box_y1 = box_y1
  out.box_y2 = box_y2
  out.is_aligned = true
  out.offset_x = offset_x
  out.offset_y = 0
  out.text_anchor = text_anchor

  //Return statement
  return true
}


/**
 * Reconstructs the screen-space collision box for a playback-sticky custom Top-50 placement
 * `(anchor, offset_x, offset_y)`, returning `false` when it clips past the padded viewport edge.
 *
 * @param {StickyLabelPlacement} arg0_sticky
 * @param {number} arg1_sx
 * @param {number} arg2_sy
 * @param {number} arg3_tw
 * @param {number} arg4_hh
 * @param {number} arg5_pad_x
 * @param {number} arg6_viewport_w
 * @param {number} arg7_viewport_h
 * @param {MiddleAlignedLabelBox} arg8_out
 *
 * @returns {boolean}
 */
export function computeStickyLabelSlotBox (
  arg0_sticky: StickyLabelPlacement,
  arg1_sx: number,
  arg2_sy: number,
  arg3_tw: number,
  arg4_hh: number,
  arg5_pad_x: number,
  arg6_viewport_w: number,
  arg7_viewport_h: number,
  arg8_out: MiddleAlignedLabelBox
): boolean {
  //Convert from parameters
  let hh = arg4_hh
  let out = arg8_out
  let ox = arg0_sticky.offset_x
  let oy = arg0_sticky.offset_y
  let pad_x = arg5_pad_x
  let sticky_anchor = arg0_sticky.anchor
  let sx = arg1_sx
  let sy = arg2_sy
  let tw = arg3_tw
  let vh = arg7_viewport_h
  let vw = arg6_viewport_w

  //Declare local instance variables
  let box_x1: number
  let box_x2: number
  let box_y1 = sy + oy - hh
  let box_y2 = sy + oy + hh

  //Function body
  if (sticky_anchor === 'middle') {
    box_x1 = sx + ox - tw*0.5
    box_x2 = sx + ox + tw*0.5
  } else if (sticky_anchor === 'end') {
    box_x2 = sx + ox + pad_x
    box_x1 = box_x2 - tw
  } else {
    box_x1 = sx + ox - pad_x
    box_x2 = box_x1 + tw
  }

  if (vw > 0 && vh > 0) {
    let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, vw*0.1, vh*0.1)
    if (box_x1 < edge_pad || box_x2 > vw - edge_pad || box_y1 < edge_pad || box_y2 > vh - edge_pad)
      return false
  }

  out.alignment_baseline = 'center'
  out.box_x1 = box_x1
  out.box_x2 = box_x2
  out.box_y1 = box_y1
  out.box_y2 = box_y2
  out.is_aligned = true
  out.offset_x = ox
  out.offset_y = oy
  out.text_anchor = sticky_anchor

  //Return statement
  return true
}


/**
 * Computes screen-space bounds and Deck.gl anchor/offsets for a Top-50 guaranteed settlement label
 * across 8 Ring-1 slots around the marker at `(arg1_sx, arg2_sy)`:
 * - `0`: Right (`start`), `1`: Left (`end`) — delegates to `computeMiddleAlignedLabelSlot` when unclamped
 * - `2`: Below centre (`middle`), `3`: Above centre (`middle`)
 * - `4`: Below-Right (`start`), `5`: Above-Right (`start`)
 * - `6`: Below-Left (`end`), `7`: Above-Left (`end`)
 *
 * @param {number} arg0_slot_idx
 * @param {number} arg1_sx
 * @param {number} arg2_sy
 * @param {number} arg3_rad
 * @param {number} arg4_tw
 * @param {number} arg5_hh
 * @param {number} arg6_pad_x
 * @param {number} arg7_viewport_w
 * @param {number} arg8_viewport_h
 * @param {boolean} arg9_allow_clamp
 * @param {MiddleAlignedLabelBox} arg10_out
 *
 * @returns {boolean}
 */
export function computeTop10FallbackLabelSlot (
  arg0_slot_idx: number,
  arg1_sx: number,
  arg2_sy: number,
  arg3_rad: number,
  arg4_tw: number,
  arg5_hh: number,
  arg6_pad_x: number,
  arg7_viewport_w: number,
  arg8_viewport_h: number,
  arg9_allow_clamp: boolean,
  arg10_out: MiddleAlignedLabelBox
): boolean {
  //Convert from parameters
  let allow_clamp = arg9_allow_clamp
  let hh = arg5_hh
  let out = arg10_out
  let pad_x = arg6_pad_x
  let rad = arg3_rad
  let slot_idx = arg0_slot_idx
  let sx = arg1_sx
  let sy = arg2_sy
  let tw = arg4_tw
  let viewport_h = arg8_viewport_h
  let viewport_w = arg7_viewport_w

  //Guard clauses
  if (!allow_clamp && (slot_idx === 0 || slot_idx === 1))
    return computeMiddleAlignedLabelSlot(slot_idx, sx, sy, rad, tw, hh, pad_x, viewport_w, viewport_h, out)

  //Declare local instance variables
  let box_x1: number
  let box_x2: number
  let box_y1: number
  let box_y2: number
  let gap = calcLabelMarkerGapPx(rad)
  let offset_x: number
  let offset_y: number
  let text_anchor: LabelHorizontalAnchor
  let v_step = gap + hh + 1

  //Function body
  if (slot_idx === 0) {
    text_anchor = 'start'
    box_x1 = sx + gap
    box_x2 = box_x1 + tw
    box_y1 = sy - hh
    box_y2 = sy + hh
    offset_x = gap + pad_x
    offset_y = 0
  } else if (slot_idx === 1) {
    text_anchor = 'end'
    box_x2 = sx - gap
    box_x1 = box_x2 - tw
    box_y1 = sy - hh
    box_y2 = sy + hh
    offset_x = -(gap + pad_x)
    offset_y = 0
  } else if (slot_idx === 2) {
    text_anchor = 'middle'
    box_x1 = sx - tw*0.5
    box_x2 = sx + tw*0.5
    box_y1 = sy + gap + 1
    box_y2 = box_y1 + hh*2
    offset_x = 0
    offset_y = v_step
  } else if (slot_idx === 3) {
    text_anchor = 'middle'
    box_x1 = sx - tw*0.5
    box_x2 = sx + tw*0.5
    box_y2 = sy - gap - 1
    box_y1 = box_y2 - hh*2
    offset_x = 0
    offset_y = -v_step
  } else if (slot_idx === 4) {
    text_anchor = 'start'
    box_x1 = sx + gap*0.65
    box_x2 = box_x1 + tw
    box_y1 = sy + gap + 1
    box_y2 = box_y1 + hh*2
    offset_x = gap*0.65 + pad_x
    offset_y = v_step
  } else if (slot_idx === 5) {
    text_anchor = 'start'
    box_x1 = sx + gap*0.65
    box_x2 = box_x1 + tw
    box_y2 = sy - gap - 1
    box_y1 = box_y2 - hh*2
    offset_x = gap*0.65 + pad_x
    offset_y = -v_step
  } else if (slot_idx === 6) {
    text_anchor = 'end'
    box_x2 = sx - gap*0.65
    box_x1 = box_x2 - tw
    box_y1 = sy + gap + 1
    box_y2 = box_y1 + hh*2
    offset_x = -(gap*0.65 + pad_x)
    offset_y = v_step
  } else {
    text_anchor = 'end'
    box_x2 = sx - gap*0.65
    box_x1 = box_x2 - tw
    box_y2 = sy - gap - 1
    box_y1 = box_y2 - hh*2
    offset_x = -(gap*0.65 + pad_x)
    offset_y = -v_step
  }

  if (viewport_w > 0 && viewport_h > 0) {
    let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, viewport_w*0.1, viewport_h*0.1)
    let out_of_bounds = (
      box_x1 < edge_pad ||
      box_x2 > viewport_w - edge_pad ||
      box_y1 < edge_pad ||
      box_y2 > viewport_h - edge_pad
    )
    if (out_of_bounds) {
      if (!allow_clamp)
        return false
      let clamped_x1 = Math.max(edge_pad, Math.min(viewport_w - edge_pad - tw, box_x1))
      let clamped_y1 = Math.max(edge_pad, Math.min(viewport_h - edge_pad - hh*2, box_y1))
      box_x1 = clamped_x1
      box_x2 = clamped_x1 + tw
      box_y1 = clamped_y1
      box_y2 = clamped_y1 + hh*2
      text_anchor = 'middle'
      offset_x = (box_x1 + tw*0.5) - sx
      offset_y = (box_y1 + hh) - sy
    }
  }

  out.alignment_baseline = 'center'
  out.box_x1 = box_x1
  out.box_x2 = box_x2
  out.box_y1 = box_y1
  out.box_y2 = box_y2
  out.is_aligned = (slot_idx !== 0 || offset_y !== 0 || text_anchor !== 'start')
  out.offset_x = offset_x
  out.offset_y = offset_y
  out.text_anchor = text_anchor

  //Return statement
  return true
}


/**
 * Computes an expanding concentric radial ring slot (`arg0_ring >= 2`, `arg1_dir_idx` in `0..15`)
 * ordered strictly from closest to furthest displacement from the marker:
 * - `0..3`: Shallow Right/Left diagonals (`±ry_mid`, modest horizontal nudge)
 * - `4..7`: Tight vertical stacks (`±ry_stack`, zero horizontal drift)
 * - `8..9`: Horizontal outward (`offset_y = 0`, `±rx_wide`)
 * - `10..11`: Above/Below centre (`±ry_full`)
 * - `12..15`: Steep diagonals (`±ry_full`, `±rx_diag`)
 *
 * @param {number} arg0_ring
 * @param {number} arg1_dir_idx
 * @param {number} arg2_sx
 * @param {number} arg3_sy
 * @param {number} arg4_rad
 * @param {number} arg5_tw
 * @param {number} arg6_hh
 * @param {number} arg7_pad_x
 * @param {number} arg8_viewport_w
 * @param {number} arg9_viewport_h
 * @param {boolean} arg10_allow_clamp
 * @param {MiddleAlignedLabelBox} arg11_out
 *
 * @returns {boolean}
 */
export function computeTop10RadialLabelSlot (
  arg0_ring: number,
  arg1_dir_idx: number,
  arg2_sx: number,
  arg3_sy: number,
  arg4_rad: number,
  arg5_tw: number,
  arg6_hh: number,
  arg7_pad_x: number,
  arg8_viewport_w: number,
  arg9_viewport_h: number,
  arg10_allow_clamp: boolean,
  arg11_out: MiddleAlignedLabelBox
): boolean {
  //Convert from parameters
  let allow_clamp = arg10_allow_clamp
  let dir_idx = arg1_dir_idx
  let hh = arg6_hh
  let out = arg11_out
  let pad_x = arg7_pad_x
  let rad = arg4_rad
  let ring = Math.max(2, arg0_ring)
  let sx = arg2_sx
  let sy = arg3_sy
  let tw = arg5_tw
  let viewport_h = arg9_viewport_h
  let viewport_w = arg8_viewport_w

  //Declare local instance variables
  let box_x1: number
  let box_x2: number
  let box_y1: number
  let box_y2: number
  let gap = calcLabelMarkerGapPx(rad)
  let k = ring - 1
  let offset_x: number
  let offset_y: number
  let row_step = Math.ceil(hh*1.55)
  let rx_diag = gap*0.65 + k*8
  let rx_mid = gap + k*10
  let rx_wide = gap + k*14
  let ry_full = (gap + hh*0.80) + k*row_step
  let ry_mid = Math.round(row_step*(k - 0.35))
  let ry_stack = Math.round(k*row_step)
  let text_anchor: LabelHorizontalAnchor

  //Function body
  if (dir_idx === 0) {
    //Right-Below shallow
    text_anchor = 'start'
    box_x1 = sx + rx_mid
    box_x2 = box_x1 + tw
    box_y1 = sy + ry_mid - hh
    box_y2 = sy + ry_mid + hh
    offset_x = rx_mid + pad_x
    offset_y = ry_mid
  } else if (dir_idx === 1) {
    //Right-Above shallow
    text_anchor = 'start'
    box_x1 = sx + rx_mid
    box_x2 = box_x1 + tw
    box_y1 = sy - ry_mid - hh
    box_y2 = sy - ry_mid + hh
    offset_x = rx_mid + pad_x
    offset_y = -ry_mid
  } else if (dir_idx === 2) {
    //Left-Below shallow
    text_anchor = 'end'
    box_x2 = sx - rx_mid
    box_x1 = box_x2 - tw
    box_y1 = sy + ry_mid - hh
    box_y2 = sy + ry_mid + hh
    offset_x = -(rx_mid + pad_x)
    offset_y = ry_mid
  } else if (dir_idx === 3) {
    //Left-Above shallow
    text_anchor = 'end'
    box_x2 = sx - rx_mid
    box_x1 = box_x2 - tw
    box_y1 = sy - ry_mid - hh
    box_y2 = sy - ry_mid + hh
    offset_x = -(rx_mid + pad_x)
    offset_y = -ry_mid
  } else if (dir_idx === 4) {
    //Tight Right-Below vertical stack
    text_anchor = 'start'
    box_x1 = sx + gap
    box_x2 = box_x1 + tw
    box_y1 = sy + ry_stack - hh
    box_y2 = sy + ry_stack + hh
    offset_x = gap + pad_x
    offset_y = ry_stack
  } else if (dir_idx === 5) {
    //Tight Right-Above vertical stack
    text_anchor = 'start'
    box_x1 = sx + gap
    box_x2 = box_x1 + tw
    box_y1 = sy - ry_stack - hh
    box_y2 = sy - ry_stack + hh
    offset_x = gap + pad_x
    offset_y = -ry_stack
  } else if (dir_idx === 6) {
    //Tight Left-Below vertical stack
    text_anchor = 'end'
    box_x2 = sx - gap
    box_x1 = box_x2 - tw
    box_y1 = sy + ry_stack - hh
    box_y2 = sy + ry_stack + hh
    offset_x = -(gap + pad_x)
    offset_y = ry_stack
  } else if (dir_idx === 7) {
    //Tight Left-Above vertical stack
    text_anchor = 'end'
    box_x2 = sx - gap
    box_x1 = box_x2 - tw
    box_y1 = sy - ry_stack - hh
    box_y2 = sy - ry_stack + hh
    offset_x = -(gap + pad_x)
    offset_y = -ry_stack
  } else if (dir_idx === 8) {
    //Right outward (`offset_y = 0`)
    text_anchor = 'start'
    box_x1 = sx + rx_wide
    box_x2 = box_x1 + tw
    box_y1 = sy - hh
    box_y2 = sy + hh
    offset_x = rx_wide + pad_x
    offset_y = 0
  } else if (dir_idx === 9) {
    //Left outward (`offset_y = 0`)
    text_anchor = 'end'
    box_x2 = sx - rx_wide
    box_x1 = box_x2 - tw
    box_y1 = sy - hh
    box_y2 = sy + hh
    offset_x = -(rx_wide + pad_x)
    offset_y = 0
  } else if (dir_idx === 10) {
    //Below centre
    text_anchor = 'middle'
    offset_x = 0
    offset_y = ry_full
    box_x1 = sx - tw*0.5
    box_x2 = sx + tw*0.5
    box_y1 = sy + ry_full - hh
    box_y2 = sy + ry_full + hh
  } else if (dir_idx === 11) {
    //Above centre
    text_anchor = 'middle'
    offset_x = 0
    offset_y = -ry_full
    box_x1 = sx - tw*0.5
    box_x2 = sx + tw*0.5
    box_y1 = sy - ry_full - hh
    box_y2 = sy - ry_full + hh
  } else if (dir_idx === 12) {
    //Below-Right steep
    text_anchor = 'start'
    box_x1 = sx + rx_diag
    box_x2 = box_x1 + tw
    box_y1 = sy + ry_full - hh
    box_y2 = sy + ry_full + hh
    offset_x = rx_diag + pad_x
    offset_y = ry_full
  } else if (dir_idx === 13) {
    //Above-Right steep
    text_anchor = 'start'
    box_x1 = sx + rx_diag
    box_x2 = box_x1 + tw
    box_y1 = sy - ry_full - hh
    box_y2 = sy - ry_full + hh
    offset_x = rx_diag + pad_x
    offset_y = -ry_full
  } else if (dir_idx === 14) {
    //Below-Left steep
    text_anchor = 'end'
    box_x2 = sx - rx_diag
    box_x1 = box_x2 - tw
    box_y1 = sy + ry_full - hh
    box_y2 = sy + ry_full + hh
    offset_x = -(rx_diag + pad_x)
    offset_y = ry_full
  } else {
    //Above-Left steep
    text_anchor = 'end'
    box_x2 = sx - rx_diag
    box_x1 = box_x2 - tw
    box_y1 = sy - ry_full - hh
    box_y2 = sy - ry_full + hh
    offset_x = -(rx_diag + pad_x)
    offset_y = -ry_full
  }

  if (viewport_w > 0 && viewport_h > 0) {
    let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, viewport_w*0.1, viewport_h*0.1)
    let out_of_bounds = (
      box_x1 < edge_pad ||
      box_x2 > viewport_w - edge_pad ||
      box_y1 < edge_pad ||
      box_y2 > viewport_h - edge_pad
    )
    if (out_of_bounds) {
      if (!allow_clamp)
        return false
      let clamped_x1 = Math.max(edge_pad, Math.min(viewport_w - edge_pad - tw, box_x1))
      let clamped_y1 = Math.max(edge_pad, Math.min(viewport_h - edge_pad - hh*2, box_y1))
      box_x1 = clamped_x1
      box_x2 = clamped_x1 + tw
      box_y1 = clamped_y1
      box_y2 = clamped_y1 + hh*2
      text_anchor = 'middle'
      offset_x = (box_x1 + tw*0.5) - sx
      offset_y = (box_y1 + hh) - sy
    }
  }

  out.alignment_baseline = 'center'
  out.box_x1 = box_x1
  out.box_x2 = box_x2
  out.box_y1 = box_y1
  out.box_y2 = box_y2
  out.is_aligned = true
  out.offset_x = offset_x
  out.offset_y = offset_y
  out.text_anchor = text_anchor

  //Return statement
  return true
}
