//Shared Stadestér settlement label slot geometry: strictly vertical-align: middle horizontal slots,
//tight middle-aligned nudges, line-height-bounded feasible-envelope wedges, and playback sticky
//slot reconstruction. Every placed label stays strictly within one line height (`hh*2`) of its
//city marker in both X and Y dimensions.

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

export let CAPITAL_LINE_H_FRACS = [0.20, 0.40, 0.65, 0.85, 1.0]
export let LABEL_PLACEMENT_VERSION = 15
export let LABEL_SLOT_COUNT = 2
export let STANDARD_LINE_H_FRAC = 0.28
export let TOP10_LINE_H_FRACS = [0.12, 0.25, 0.45, 0.62, 0.82, 1.0]


/**
 * Computes the horizontal collision padding delta for Top-50 and Major Capital tight-wedge checks.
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
 * Computes the vertical collision padding delta for Top-50 and Major Capital tight-wedge checks.
 * Because `calcLabelHalfHeightPx` already includes `+3*scale` of legacy pill padding beyond
 * full ascender+descender height (`0,96*fs`), removing `1,8*scale` keeps `0,96*fs + 1,2*scale`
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
 * Computes a feasible-envelope label slot at vertical offset `arg1_dy` with horizontal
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
      let x_was_clamped = Math.abs(clamped_x1 - box_x1) > 1e-4
      box_x1 = clamped_x1
      box_x2 = clamped_x1 + tw
      box_y1 = clamped_y1
      box_y2 = clamped_y1 + hh*2
      if (x_was_clamped) {
        text_anchor = 'middle'
        offset_x = (box_x1 + tw*0.5) - sx
      }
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
 * `arg1_nudge_px` (`slot 0 = Right`, `slot 1 = Left`), keeping the label strictly within one line
 * height horizontally of its marker dot.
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
 * Reconstructs the screen-space collision box for a playback-sticky custom envelope placement
 * `(anchor, offset_x, offset_y)`, returning `false` if it clips past the padded viewport edge
 * or exceeds the 1-line-height horizontal/vertical envelope (`hh*2`) around `(arg1_sx, arg2_sy)`.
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
 * @param {number} [arg9_rad=3.25]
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
  arg8_out: MiddleAlignedLabelBox,
  arg9_rad?: number
): boolean {
  //Convert from parameters
  let hh = arg4_hh
  let out = arg8_out
  let ox = arg0_sticky.offset_x
  let oy = arg0_sticky.offset_y
  let pad_x = arg5_pad_x
  let rad = (arg9_rad !== undefined && Number.isFinite(arg9_rad)) ? arg9_rad : 3.25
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
  return isBoxWithinLineHeightEnvelope(out, sx, sy, rad, hh)
}


/**
 * Tests whether a candidate label box stays strictly within one line height (`hh*2`) of its city
 * marker `(arg1_sx, arg2_sy)` in both X (near horizontal box edge) and Y (vertical box centre).
 *
 * @param {MiddleAlignedLabelBox} arg0_box
 * @param {number} arg1_sx
 * @param {number} arg2_sy
 * @param {number} arg3_rad
 * @param {number} arg4_hh
 *
 * @returns {boolean}
 */
export function isBoxWithinLineHeightEnvelope (
  arg0_box: MiddleAlignedLabelBox,
  arg1_sx: number,
  arg2_sy: number,
  arg3_rad: number,
  arg4_hh: number
): boolean {
  //Convert from parameters
  let box = arg0_box
  let hh = arg4_hh
  let rad = arg3_rad
  let sx = arg1_sx
  let sy = arg2_sy

  //Declare local instance variables
  let cy = (box.box_y1 + box.box_y2)*0.5
  let dx_edge = Math.max(box.box_x1 - sx, 0, sx - box.box_x2)
  let line_h = hh*2
  let max_x = Math.max(calcLabelMarkerGapPx(rad), line_h)

  //Return statement
  return dx_edge <= max_x + 0.25 && Math.abs(cy - sy) <= line_h + 0.25
}
