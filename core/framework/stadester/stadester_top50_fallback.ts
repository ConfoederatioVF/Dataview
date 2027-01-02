//Shared line-height-bounded feasible-envelope label slot solvers used identically by the Web Worker
//placer and the main-thread screenspace filter across Tier 4 (Top-50), Tier 3 (Major Capitals),
//and Tier 2 (Major Non-Capitals). Every returned position stays strictly within one line height
//(`line_h = hh*2`) of its marker dot in both X and Y dimensions.

import {
  calcLabelMarkerGapPx,
  type MiddleAlignedLabelBox,
} from './stadester_label_metrics.ts'
import {
  getPreferredHorizontalSlotForRule,
  isBoxAllowedByLabelRule,
  type LabelPlacementRule,
} from './stadester_label_rules.ts'
import {
  CAPITAL_LINE_H_FRACS,
  computeMicroWedgeLabelSlot,
  computeMiddleAlignedLabelSlot,
  computeMiddleAlignedNudgedSlot,
  isBoxWithinLineHeightEnvelope,
  STANDARD_LINE_H_FRAC,
  TOP10_LINE_H_FRACS,
} from './stadester_label_slots.ts'

let BOTH_SLOTS_BY_PREF: [number[], number[]] = [
  [0, 1],
  [1, 0],
]
let CENTER_FIRST_ALIGNS_BY_PREF: [number[], number[]] = [
  [2, 3, 4, 0, 1],
  [2, 4, 3, 1, 0],
]
let ENVELOPE_ALIGNS_BY_PREF: [number[], number[]] = [
  [0, 1, 2, 3, 4],
  [1, 0, 2, 4, 3],
]
let STRICT_EAST_SLOTS = [0]
let STRICT_WEST_SLOTS = [1]

interface EnvelopeRuleConstraints {
  aligns: number[]
  allow_center_shift: boolean
  allow_dy_neg: boolean
  allow_dy_pos: boolean
  allow_dy_zero: boolean
  center_aligns: number[]
  h_slots: number[]
}


/**
 * Builds pre-allocated alignment and vertical-sign constraints for the feasible-envelope
 * solvers from an optional directional `LabelPlacementRule`.
 *
 * @param {number} arg0_first_slot
 * @param {LabelPlacementRule | null | undefined} arg1_rule
 *
 * @returns {EnvelopeRuleConstraints}
 */
function resolveEnvelopeConstraints (
  arg0_first_slot: number,
  arg1_rule: LabelPlacementRule | null | undefined
): EnvelopeRuleConstraints {
  //Convert from parameters
  let first_slot = getPreferredHorizontalSlotForRule(arg1_rule, arg0_first_slot)
  let rule = arg1_rule

  //Function body
  if (rule && rule.strict) {
    if (rule.side === 'west') {
      return {
        aligns: STRICT_WEST_SLOTS,
        allow_center_shift: false,
        allow_dy_neg: true,
        allow_dy_pos: true,
        allow_dy_zero: true,
        center_aligns: STRICT_WEST_SLOTS,
        h_slots: STRICT_WEST_SLOTS,
      }
    }
    if (rule.side === 'east') {
      return {
        aligns: STRICT_EAST_SLOTS,
        allow_center_shift: false,
        allow_dy_neg: true,
        allow_dy_pos: true,
        allow_dy_zero: true,
        center_aligns: STRICT_EAST_SLOTS,
        h_slots: STRICT_EAST_SLOTS,
      }
    }
    if (rule.side === 'north') {
      return {
        aligns: CENTER_FIRST_ALIGNS_BY_PREF[first_slot],
        allow_center_shift: true,
        allow_dy_neg: true,
        allow_dy_pos: false,
        allow_dy_zero: false,
        center_aligns: CENTER_FIRST_ALIGNS_BY_PREF[first_slot],
        h_slots: BOTH_SLOTS_BY_PREF[first_slot],
      }
    }
    if (rule.side === 'south') {
      return {
        aligns: CENTER_FIRST_ALIGNS_BY_PREF[first_slot],
        allow_center_shift: true,
        allow_dy_neg: false,
        allow_dy_pos: true,
        allow_dy_zero: false,
        center_aligns: CENTER_FIRST_ALIGNS_BY_PREF[first_slot],
        h_slots: BOTH_SLOTS_BY_PREF[first_slot],
      }
    }
  }

  //Return statement
  return {
    aligns: ENVELOPE_ALIGNS_BY_PREF[first_slot],
    allow_center_shift: true,
    allow_dy_neg: true,
    allow_dy_pos: true,
    allow_dy_zero: true,
    center_aligns: CENTER_FIRST_ALIGNS_BY_PREF[first_slot],
    h_slots: BOTH_SLOTS_BY_PREF[first_slot],
  }
}


/**
 * Resolves a feasible-envelope slot for a Tier-3 Major Capital strictly within one line height
 * (`line_h = hh*2`) of `(arg0_sx, arg1_sy)` in both X and Y dimensions.
 *
 * Exhausts `dy = 0` (`Right`, `Left`, `Centre`, `Quarter-Right`, `Quarter-Left`, tight nudges up to
 * `line_h - gap`) and micro-vertical wedges `±[0,20..1,00] * line_h` with strict box+marker clearance
 * first, then tight zero-overlap text clearance inside `0,85 * line_h`.
 *
 * @param {number} arg0_sx
 * @param {number} arg1_sy
 * @param {number} arg2_rad
 * @param {number} arg3_tw
 * @param {number} arg4_hh
 * @param {number} arg5_pad_x
 * @param {number} arg6_viewport_w
 * @param {number} arg7_viewport_h
 * @param {number} arg8_first_slot
 * @param {(arg0_box: MiddleAlignedLabelBox) => boolean} arg9_is_strict_clear
 * @param {(arg0_box: MiddleAlignedLabelBox) => boolean} arg10_is_tight_text_clear
 * @param {MiddleAlignedLabelBox} arg11_out
 * @param {LabelPlacementRule | null} [arg12_rule]
 *
 * @returns {number}
 */
export function resolveCapitalEnvelopeSlot (
  arg0_sx: number,
  arg1_sy: number,
  arg2_rad: number,
  arg3_tw: number,
  arg4_hh: number,
  arg5_pad_x: number,
  arg6_viewport_w: number,
  arg7_viewport_h: number,
  arg8_first_slot: number,
  arg9_is_strict_clear: (arg0_box: MiddleAlignedLabelBox) => boolean,
  arg10_is_tight_text_clear: (arg0_box: MiddleAlignedLabelBox) => boolean,
  arg11_out: MiddleAlignedLabelBox,
  arg12_rule?: LabelPlacementRule | null
): number {
  //Convert from parameters
  let first_slot = arg8_first_slot === 1 ? 1 : 0
  let hh = arg4_hh
  let isStrictClear = arg9_is_strict_clear
  let isTightTextClear = arg10_is_tight_text_clear
  let out = arg11_out
  let pad_x = arg5_pad_x
  let rad = arg2_rad
  let rule = arg12_rule
  let sx = arg0_sx
  let sy = arg1_sy
  let tw = arg3_tw
  let vh = arg7_viewport_h
  let vw = arg6_viewport_w

  //Declare local instance variables
  let c = resolveEnvelopeConstraints(first_slot, rule)
  let aligns = c.aligns
  let center_aligns = c.center_aligns
  let gap = calcLabelMarkerGapPx(rad)
  let h_slots = c.h_slots
  let line_h = hh*2
  let max_nudge_x = Math.max(0, line_h - gap)
  let mid_nudge_x = Math.min(3.5, max_nudge_x*0.6)

  //Function body
  for (let pass = 0; pass < 2; pass++) {
    let checkClear = pass === 0 ? isStrictClear : isTightTextClear
    let frac_lim = pass === 0 ? CAPITAL_LINE_H_FRACS.length : Math.min(4, CAPITAL_LINE_H_FRACS.length)

    //1. Strictly `vertical-align: middle` (`dy = 0`): allowed horizontal / attached slots
    if (c.allow_dy_zero) {
      for (let si = 0; si < h_slots.length; si++) {
        let slot = h_slots[si]
        if (!computeMiddleAlignedLabelSlot(slot, sx, sy, rad, tw, hh, pad_x, vw, vh, out))
          continue
        if (checkClear(out))
          return slot
      }

      for (let ai = 2; ai < aligns.length; ai++) {
        let align = aligns[ai]
        if (!computeMicroWedgeLabelSlot(align, 0, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
          continue
        if (checkClear(out))
          return 20 + align
      }

      //2. Strictly `dy = 0` outward horizontal nudges bounded strictly within `dx_edge <= line_h`
      if (max_nudge_x > 0.5) {
        for (let ni = 0; ni < 2; ni++) {
          let nudge = ni === 0 ? mid_nudge_x : max_nudge_x
          if (ni === 0 && nudge < 0.75)
            continue
          for (let si = 0; si < h_slots.length; si++) {
            let slot = h_slots[si]
            if (!computeMiddleAlignedNudgedSlot(slot, nudge, sx, sy, rad, tw, hh, pad_x, vw, vh, out))
              continue
            if (checkClear(out))
              return 30 + ni*2 + slot
          }
        }
      }
    }

    //3. Line-height-bounded micro-vertical wedges (`|dy| <= line_h`, `dx_edge <= line_h`)
    for (let wi = 0; wi < frac_lim; wi++) {
      let dy_mag = Math.round(line_h*CAPITAL_LINE_H_FRACS[wi]*2)*0.5
      let active_aligns = wi < 3 ? aligns : center_aligns
      for (let sgn = 0; sgn < 2; sgn++) {
        if (sgn === 0 && !c.allow_dy_neg)
          continue
        if (sgn === 1 && !c.allow_dy_pos)
          continue
        let dy = sgn === 0 ? -dy_mag : dy_mag
        for (let ai = 0; ai < active_aligns.length; ai++) {
          let align = active_aligns[ai]
          if (!computeMicroWedgeLabelSlot(align, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
            continue
          if (checkClear(out))
            return 40 + wi*10 + sgn*5 + align
        }
        if (wi < 3 && max_nudge_x > 0.5) {
          for (let si = 0; si < h_slots.length; si++) {
            let slot = h_slots[si]
            if (!computeMicroWedgeLabelSlot(slot, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out, max_nudge_x))
              continue
            if (checkClear(out))
              return 90 + wi*4 + sgn*2 + slot
          }
        }
      }
    }
  }

  //Return statement
  return -1
}


/**
 * Resolves a compact feasible-envelope slot for a Tier-2 Major Non-Capital strictly within
 * `|dy| <= 0,28 * line_h` and zero outward horizontal drift (`dx_edge <= gap <= line_h`).
 *
 * @param {number} arg0_sx
 * @param {number} arg1_sy
 * @param {number} arg2_rad
 * @param {number} arg3_tw
 * @param {number} arg4_hh
 * @param {number} arg5_pad_x
 * @param {number} arg6_viewport_w
 * @param {number} arg7_viewport_h
 * @param {number} arg8_first_slot
 * @param {(arg0_box: MiddleAlignedLabelBox) => boolean} arg9_is_strict_clear
 * @param {MiddleAlignedLabelBox} arg10_out
 * @param {LabelPlacementRule | null} [arg11_rule]
 *
 * @returns {number}
 */
export function resolveStandardEnvelopeSlot (
  arg0_sx: number,
  arg1_sy: number,
  arg2_rad: number,
  arg3_tw: number,
  arg4_hh: number,
  arg5_pad_x: number,
  arg6_viewport_w: number,
  arg7_viewport_h: number,
  arg8_first_slot: number,
  arg9_is_strict_clear: (arg0_box: MiddleAlignedLabelBox) => boolean,
  arg10_out: MiddleAlignedLabelBox,
  arg11_rule?: LabelPlacementRule | null
): number {
  //Convert from parameters
  let first_slot = arg8_first_slot === 1 ? 1 : 0
  let hh = arg4_hh
  let isStrictClear = arg9_is_strict_clear
  let out = arg10_out
  let pad_x = arg5_pad_x
  let rad = arg2_rad
  let rule = arg11_rule
  let sx = arg0_sx
  let sy = arg1_sy
  let tw = arg3_tw
  let vh = arg7_viewport_h
  let vw = arg6_viewport_w

  //Declare local instance variables
  let c = resolveEnvelopeConstraints(first_slot, rule)
  let aligns = c.aligns
  let dy_mag = Math.round(hh*2*STANDARD_LINE_H_FRAC*2)*0.5
  let h_slots = c.h_slots

  //Function body
  //1. Strictly `vertical-align: middle` (`dy = 0`): allowed horizontal / attached slots
  if (c.allow_dy_zero) {
    for (let si = 0; si < h_slots.length; si++) {
      let slot = h_slots[si]
      if (!computeMiddleAlignedLabelSlot(slot, sx, sy, rad, tw, hh, pad_x, vw, vh, out))
        continue
      if (isStrictClear(out))
        return slot
    }

    for (let ai = 2; ai < aligns.length; ai++) {
      let align = aligns[ai]
      if (!computeMicroWedgeLabelSlot(align, 0, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
        continue
      if (isStrictClear(out))
        return 20 + align
    }
  }

  //2. Compact micro-vertical envelope (`±0,28 * line_h`) across allowed alignments
  if (dy_mag >= 1) {
    let max_align_cnt = Math.min(3, aligns.length)
    for (let sgn = 0; sgn < 2; sgn++) {
      if (sgn === 0 && !c.allow_dy_neg)
        continue
      if (sgn === 1 && !c.allow_dy_pos)
        continue
      let dy = sgn === 0 ? -dy_mag : dy_mag
      for (let ai = 0; ai < max_align_cnt; ai++) {
        let align = aligns[ai]
        if (!computeMicroWedgeLabelSlot(align, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
          continue
        if (isStrictClear(out))
          return 40 + sgn*3 + align
      }
    }
  }

  //Return statement
  return -1
}


/**
 * Shared Top-50 feasible-envelope solver used identically by the Web Worker placer and main-thread
 * screenspace filter.
 *
 * Strictly bounded within one line height (`line_h = hh*2`) of `(arg0_sx, arg1_sy)` in both X and Y
 * dimensions - never teleporting across distant seas or neighbouring countries. Exhausts:
 * 1. `vertical-align: middle` (`dy = 0`: Right, Left, Centre, Quarter-Right, Quarter-Left, bounded nudge `<= line_h`)
 * 2. Line-height-bounded micro-vertical wedges (`±[0,15..1,00] * line_h` across all 5 horizontal alignments,
 *    small centred horizontal shifts `±min(5, tw*0,25)`, and bounded outward slides `<= line_h`)
 *    - protecting all Top-50 marker dots first, then relaxing dot grazing while staying strictly zero-occlusion
 * 3. Viewport-clamped `dy = 0` Right/Left ONLY when the clamped box still fits within the 1-line-height envelope
 *
 * Returns a non-negative slot code when a valid zero-occlusion slot fits within 1 line height, or `-1`
 * rather than detaching far from the city marker.
 *
 * @param {number} arg0_sx
 * @param {number} arg1_sy
 * @param {number} arg2_rad
 * @param {number} arg3_tw
 * @param {number} arg4_hh
 * @param {number} arg5_pad_x
 * @param {number} arg6_viewport_w
 * @param {number} arg7_viewport_h
 * @param {number} arg8_first_slot
 * @param {(arg0_box: MiddleAlignedLabelBox) => boolean} arg9_is_box_clear
 * @param {(arg0_box: MiddleAlignedLabelBox) => boolean} arg10_is_markers_clear
 * @param {MiddleAlignedLabelBox} arg11_out
 * @param {LabelPlacementRule | null} [arg12_rule]
 *
 * @returns {number}
 */
export function resolveTop50FallbackSlot (
  arg0_sx: number,
  arg1_sy: number,
  arg2_rad: number,
  arg3_tw: number,
  arg4_hh: number,
  arg5_pad_x: number,
  arg6_viewport_w: number,
  arg7_viewport_h: number,
  arg8_first_slot: number,
  arg9_is_box_clear: (arg0_box: MiddleAlignedLabelBox) => boolean,
  arg10_is_markers_clear: (arg0_box: MiddleAlignedLabelBox) => boolean,
  arg11_out: MiddleAlignedLabelBox,
  arg12_rule?: LabelPlacementRule | null
): number {
  //Convert from parameters
  let first_slot = arg8_first_slot === 1 ? 1 : 0
  let hh = arg4_hh
  let isBoxClear = arg9_is_box_clear
  let isMarkersClear = arg10_is_markers_clear
  let out = arg11_out
  let pad_x = arg5_pad_x
  let rad = arg2_rad
  let rule = arg12_rule
  let sx = arg0_sx
  let sy = arg1_sy
  let tw = arg3_tw
  let vh = arg7_viewport_h
  let vw = arg6_viewport_w

  //Declare local instance variables
  let c = resolveEnvelopeConstraints(first_slot, rule)
  let aligns = c.aligns
  let c_shift_max = Math.min(5, tw*0.25)
  let center_aligns = c.center_aligns
  let gap = calcLabelMarkerGapPx(rad)
  let h_slots = c.h_slots
  let line_h = hh*2
  let max_nudge_x = Math.max(0, line_h - gap)
  let mid_nudge_x = Math.min(3.5, max_nudge_x*0.6)

  //Function body
  //Pass 0 (`guard_dots = true`): exhaust `dy = 0` and `|dy| <= line_h` without covering any Top-50 dot.
  //Pass 1 (`guard_dots = false`): allow grazing another Top-50 dot if Pass 0 had no clean slot (still `<= line_h`).
  for (let pass = 0; pass < 2; pass++) {
    let guard_dots = pass === 0

    if (c.allow_dy_zero) {
      //1a. Standard `dy = 0` allowed horizontal slots
      for (let si = 0; si < h_slots.length; si++) {
        let slot = h_slots[si]
        if (!computeMiddleAlignedLabelSlot(slot, sx, sy, rad, tw, hh, pad_x, vw, vh, out))
          continue
        if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
          return slot
      }

      //1b. Attached `dy = 0` Centre / Quarter-Right / Quarter-Left (`dx_edge = 0 px`)
      for (let ai = 2; ai < aligns.length; ai++) {
        let align = aligns[ai]
        if (!computeMicroWedgeLabelSlot(align, 0, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
          continue
        if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
          return 40 + align
      }

      //1c. Tight `dy = 0` outward nudge (`<= 0,6 * (line_h - gap)`) before vertical wedges
      if (mid_nudge_x >= 0.75) {
        for (let si = 0; si < h_slots.length; si++) {
          let slot = h_slots[si]
          if (!computeMiddleAlignedNudgedSlot(slot, mid_nudge_x, sx, sy, rad, tw, hh, pad_x, vw, vh, out))
            continue
          if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
            return 50 + slot
        }
      }
    }

    //2. Line-height-bounded vertical alignment envelope (`±[0,15..1,00] * line_h`, `dx_edge <= line_h`)
    for (let wi = 0; wi < TOP10_LINE_H_FRACS.length; wi++) {
      let dy_mag = Math.round(line_h*TOP10_LINE_H_FRACS[wi]*2)*0.5
      let active_aligns = wi < 4 ? aligns : center_aligns
      for (let sgn = 0; sgn < 2; sgn++) {
        if (sgn === 0 && !c.allow_dy_neg)
          continue
        if (sgn === 1 && !c.allow_dy_pos)
          continue
        let dy = sgn === 0 ? -dy_mag : dy_mag
        for (let ai = 0; ai < active_aligns.length; ai++) {
          let align = active_aligns[ai]
          if (!computeMicroWedgeLabelSlot(align, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
            continue
          if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
            return 60 + wi*10 + sgn*5 + align
        }
        //Small centred horizontal shifts (`|shift| <= min(5, tw*0,25)` -> `dx_edge = 0 px`)
        if (c.allow_center_shift && c_shift_max >= 1.5) {
          for (let cdir = 0; cdir < 2; cdir++) {
            let c_shift = cdir === 0 ? c_shift_max : -c_shift_max
            if (!computeMicroWedgeLabelSlot(2, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out, c_shift))
              continue
            if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
              return 130 + wi*4 + sgn*2 + cdir
          }
        }
        //Bounded outward side slide (`dx_edge <= line_h`)
        if (max_nudge_x >= 0.75) {
          for (let si = 0; si < h_slots.length; si++) {
            let slot = h_slots[si]
            if (!computeMicroWedgeLabelSlot(slot, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out, max_nudge_x))
              continue
            if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
              return 160 + wi*4 + sgn*2 + slot
          }
        }
      }

      //After exhausting `±0,30 * line_h`, also test full `line_h` horizontal nudge at `dy = 0`
      if (c.allow_dy_zero && wi === 1 && max_nudge_x > mid_nudge_x + 0.5) {
        for (let si = 0; si < h_slots.length; si++) {
          let slot = h_slots[si]
          if (!computeMiddleAlignedNudgedSlot(slot, max_nudge_x, sx, sy, rad, tw, hh, pad_x, vw, vh, out))
            continue
          if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
            return 52 + slot
        }
      }
    }
  }

  //3. Viewport-clamped `dy = 0` allowed horizontal slots ONLY if the clamped box stays within 1 line height and obeys strict rules
  if (c.allow_dy_zero) {
    for (let si = 0; si < h_slots.length; si++) {
      let slot = h_slots[si]
      if (!computeMicroWedgeLabelSlot(slot, 0, sx, sy, rad, tw, hh, pad_x, vw, vh, true, out))
        continue
      if (!isBoxAllowedByLabelRule(out, sx, sy, rule))
        continue
      if (isBoxWithinLineHeightEnvelope(out, sx, sy, rad, hh) && isBoxClear(out))
        return 190 + slot
    }
  }

  //Return statement
  return -1
}
