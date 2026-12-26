//Shared feasible-envelope settlement label slot solvers used identically by the Web Worker
//placer and the main-thread screenspace filter across Tier-0 (Top-50), Tier-1 (Capitals),
//and Tier-2 (Standard Non-Capitals).

import {
  type MiddleAlignedLabelBox,
} from './stadester_label_metrics.ts'
import {
  calcBoxEdgeDistToDot,
  CAPITAL_NUDGES_PX,
  CAPITAL_TIGHT_WEDGE_Y_PX,
  CAPITAL_WIDER_WEDGE_Y_PX,
  computeMicroWedgeLabelSlot,
  computeMiddleAlignedLabelSlot,
  computeMiddleAlignedNudgedSlot,
  computeTop10FallbackLabelSlot,
  computeTop10RadialLabelSlot,
  LABEL_SLOT_COUNT,
  STANDARD_WEDGE_Y_PX,
  TOP10_FALLBACK_SLOT_COUNT,
  TOP10_MAX_RING,
  TOP10_MIDDLE_NUDGES_PX,
  TOP10_RADIAL_DIR_COUNT,
  TOP10_ULTRA_WEDGE_Y_PX,
  TOP10_WIDER_WEDGE_Y_PX,
} from './stadester_label_slots.ts'

let ENVELOPE_ALIGNS_BY_PREF: [number[], number[]] = [
  [0, 1, 2, 3, 4],
  [1, 0, 2, 4, 3],
]
let CENTER_FIRST_ALIGNS_BY_PREF: [number[], number[]] = [
  [2, 3, 4, 0, 1],
  [2, 4, 3, 1, 0],
]
let tmp_best_box: MiddleAlignedLabelBox = {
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
 * Copies all fields of `arg0_src` into `arg1_dst` without object allocation.
 *
 * @param {MiddleAlignedLabelBox} arg0_src
 * @param {MiddleAlignedLabelBox} arg1_dst
 *
 * @returns {void}
 */
function copyLabelBox (arg0_src: MiddleAlignedLabelBox, arg1_dst: MiddleAlignedLabelBox): void {
  //Function body
  arg1_dst.alignment_baseline = arg0_src.alignment_baseline
  arg1_dst.box_x1 = arg0_src.box_x1
  arg1_dst.box_x2 = arg0_src.box_x2
  arg1_dst.box_y1 = arg0_src.box_y1
  arg1_dst.box_y2 = arg0_src.box_y2
  arg1_dst.is_aligned = arg0_src.is_aligned
  arg1_dst.offset_x = arg0_src.offset_x
  arg1_dst.offset_y = arg0_src.offset_y
  arg1_dst.text_anchor = arg0_src.text_anchor
}


/**
 * Resolves a feasible-envelope slot for a Tier-1 national capital strictly within `|dy| <= 12 px`
 * and `nudge <= 8 px`. Exhausts `dy = 0` (`Right`, `Left`, `Centre`, `Quarter-Right`, `Quarter-Left`,
 * tight outward nudges `[4, 8] px`) and tight micro-vertical wedges (`±2, ±4, ±6, ±8, ±10, ±12 px`)
 * with strict marker+box clearance first, then tight zero-overlap text clearance inside `|dy| <= 10 px`.
 *
 * Guarantees important capitals (e.g. Washington D.C. beside Baltimore, Bern over Switzerland,
 * Bruxelles over Belgium) find open room in strict descending population order without teleporting.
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
  arg11_out: MiddleAlignedLabelBox
): number {
  //Convert from parameters
  let first_slot = arg8_first_slot === 1 ? 1 : 0
  let hh = arg4_hh
  let isStrictClear = arg9_is_strict_clear
  let isTightTextClear = arg10_is_tight_text_clear
  let out = arg11_out
  let pad_x = arg5_pad_x
  let rad = arg2_rad
  let second_slot = 1 - first_slot
  let sx = arg0_sx
  let sy = arg1_sy
  let tw = arg3_tw
  let vh = arg7_viewport_h
  let vw = arg6_viewport_w

  //Declare local instance variables
  let aligns = ENVELOPE_ALIGNS_BY_PREF[first_slot]
  let center_aligns = CENTER_FIRST_ALIGNS_BY_PREF[first_slot]

  //Function body
  //Pass 0: Strict box+marker clearance across the full capital feasible envelope (`|dy| <= 12 px`, `nudge <= 8 px`).
  //Pass 1: Tight zero-overlap text clearance inside `|dy| <= 10 px` when Pass 0 was grazed by a neighbour's marker/pill pad.
  for (let pass = 0; pass < 2; pass++) {
    let checkClear = pass === 0 ? isStrictClear : isTightTextClear

    //1. Strictly vertical-align: middle (`dy = 0`): Right, Left, Centre, Quarter-Right, Quarter-Left
    for (let si = 0; si < LABEL_SLOT_COUNT; si++) {
      let slot = si === 0 ? first_slot : second_slot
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

    //2. Strictly vertical-align: middle (`dy = 0`) with tight horizontal nudges `[4, 8] px` (e.g. Washington beside Baltimore)
    for (let ni = 0; ni < CAPITAL_NUDGES_PX.length; ni++) {
      let nudge = CAPITAL_NUDGES_PX[ni]
      for (let si = 0; si < LABEL_SLOT_COUNT; si++) {
        let slot = si === 0 ? first_slot : second_slot
        if (!computeMiddleAlignedNudgedSlot(slot, nudge, sx, sy, rad, tw, hh, pad_x, vw, vh, out))
          continue
        if (checkClear(out))
          return 30 + ni*2 + slot
      }
    }

    //3. Tight vertical alignment envelope (`±2, ±4, ±6 px`) across all 5 horizontal alignments + 5 px side slide
    for (let wi = 0; wi < CAPITAL_TIGHT_WEDGE_Y_PX.length; wi++) {
      let dy_mag = CAPITAL_TIGHT_WEDGE_Y_PX[wi]
      for (let sgn = 0; sgn < 2; sgn++) {
        let dy = sgn === 0 ? -dy_mag : dy_mag
        for (let ai = 0; ai < aligns.length; ai++) {
          let align = aligns[ai]
          if (!computeMicroWedgeLabelSlot(align, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
            continue
          if (checkClear(out))
            return 40 + wi*10 + sgn*5 + align
        }
        for (let si = 0; si < LABEL_SLOT_COUNT; si++) {
          let slot = si === 0 ? first_slot : second_slot
          if (!computeMicroWedgeLabelSlot(slot, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out, 5))
            continue
          if (checkClear(out))
            return 70 + wi*4 + sgn*2 + slot
        }
      }
    }

    //4. Outer capital vertical envelope (`±8, ±10` on both passes; `±12 px` on strict pass only)
    let outer_lim = pass === 0 ? CAPITAL_WIDER_WEDGE_Y_PX.length : Math.min(2, CAPITAL_WIDER_WEDGE_Y_PX.length)
    for (let wi = 0; wi < outer_lim; wi++) {
      let dy_mag = CAPITAL_WIDER_WEDGE_Y_PX[wi]
      for (let sgn = 0; sgn < 2; sgn++) {
        let dy = sgn === 0 ? -dy_mag : dy_mag
        for (let ai = 0; ai < center_aligns.length; ai++) {
          let align = center_aligns[ai]
          if (!computeMicroWedgeLabelSlot(align, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
            continue
          if (checkClear(out))
            return 85 + wi*10 + sgn*5 + align
        }
      }
    }
  }

  //Return statement
  return -1
}


/**
 * Resolves a compact feasible-envelope slot for a Tier-2 non-capital settlement strictly within
 * `|dy| <= 4 px` and zero outward horizontal drift, honouring strict box+marker clearance.
 * Ensures larger same-rank settlements (e.g. Buffalo 310k) claim open nearby room before smaller
 * neighbours (e.g. Troy 61k) without ever detaching from their markers.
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
  arg10_out: MiddleAlignedLabelBox
): number {
  //Convert from parameters
  let first_slot = arg8_first_slot === 1 ? 1 : 0
  let hh = arg4_hh
  let isStrictClear = arg9_is_strict_clear
  let out = arg10_out
  let pad_x = arg5_pad_x
  let rad = arg2_rad
  let second_slot = 1 - first_slot
  let sx = arg0_sx
  let sy = arg1_sy
  let tw = arg3_tw
  let vh = arg7_viewport_h
  let vw = arg6_viewport_w

  //Declare local instance variables
  let aligns = ENVELOPE_ALIGNS_BY_PREF[first_slot]

  //Function body
  //1. Strictly vertical-align: middle (`dy = 0`): Right, Left, Centre, Quarter-Right, Quarter-Left
  for (let si = 0; si < LABEL_SLOT_COUNT; si++) {
    let slot = si === 0 ? first_slot : second_slot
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

  //2. Compact micro-vertical envelope (`±3 px`) across Right, Left, Centre (fast 11-probe total envelope)
  for (let wi = 0; wi < STANDARD_WEDGE_Y_PX.length; wi++) {
    let dy_mag = STANDARD_WEDGE_Y_PX[wi]
    for (let sgn = 0; sgn < 2; sgn++) {
      let dy = sgn === 0 ? -dy_mag : dy_mag
      for (let ai = 0; ai < 3; ai++) {
        let align = aligns[ai]
        if (!computeMicroWedgeLabelSlot(align, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
          continue
        if (isStrictClear(out))
          return 40 + wi*6 + sgn*3 + align
      }
    }
  }

  //Return statement
  return -1
}


/**
 * Shared Top-50 guaranteed settlement feasible-envelope fallback cascade used identically by the
 * Web Worker placer and main-thread screenspace filter.
 *
 * Strictly exhausts:
 * 1. `vertical-align: middle` (`dy = 0`: Right, Left, Centre, Quarter-Right, Quarter-Left, tight nudges `[4, 7] px`)
 * 2. Tight vertical alignment envelope (`|dy| <= 10 px`: `±2, ±4, ±6, ±8, ±10 px` across all 5 horizontal alignments + 5 px slide)
 *    — protecting all 50 Top-50 marker dots first, then relaxing dot grazing while staying strictly zero-occlusion inside `|dy| <= 10 px`
 * 3. Viewport-clamped `dy = 0` + outer vertical envelope (`±12, ±14, ±16 px` across all 5 alignments + `[6, 10] px` slides)
 * 4. Ring 1 (`slot 2..7`) and minimum-dislocation-scored concentric rings `2..TOP10_MAX_RING`
 *
 * Returns a non-negative slot code when a valid zero-occlusion slot is written to `arg11_out`,
 * or `-1` when no slot fits.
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
  arg11_out: MiddleAlignedLabelBox
): number {
  //Convert from parameters
  let first_slot = arg8_first_slot === 1 ? 1 : 0
  let hh = arg4_hh
  let isBoxClear = arg9_is_box_clear
  let isMarkersClear = arg10_is_markers_clear
  let out = arg11_out
  let pad_x = arg5_pad_x
  let rad = arg2_rad
  let second_slot = 1 - first_slot
  let sx = arg0_sx
  let sy = arg1_sy
  let tw = arg3_tw
  let vh = arg7_viewport_h
  let vw = arg6_viewport_w

  //Declare local instance variables
  let aligns = ENVELOPE_ALIGNS_BY_PREF[first_slot]
  let center_aligns = CENTER_FIRST_ALIGNS_BY_PREF[first_slot]

  //Function body
  //Pass 0 (`guard_dots = true`): exhaust `dy = 0` and tight vertical envelope `|dy| <= 10 px` without covering any Top-50 dot.
  //Pass 1 (`guard_dots = false`): allow grazing another Top-50 dot if Pass 0 had no clean slot (still inside `|dy| <= 10 px`).
  for (let pass = 0; pass < 2; pass++) {
    let guard_dots = pass === 0

    //1a. Standard `dy = 0` Right / Left
    for (let si = 0; si < LABEL_SLOT_COUNT; si++) {
      let slot = si === 0 ? first_slot : second_slot
      if (!computeMiddleAlignedLabelSlot(slot, sx, sy, rad, tw, hh, pad_x, vw, vh, out))
        continue
      if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
        return slot
    }

    //1b. Attached `dy = 0` Centre / Quarter-Right / Quarter-Left (`edge = 0 px`)
    for (let ai = 2; ai < aligns.length; ai++) {
      let align = aligns[ai]
      if (!computeMicroWedgeLabelSlot(align, 0, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
        continue
      if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
        return 40 + align
    }

    //1c. Tight `dy = 0` 4 px nudge first (keeps labels tightly anchored before trying wider nudges)
    if (TOP10_MIDDLE_NUDGES_PX.length > 0) {
      let nudge0 = TOP10_MIDDLE_NUDGES_PX[0]
      for (let si = 0; si < LABEL_SLOT_COUNT; si++) {
        let slot = si === 0 ? first_slot : second_slot
        if (!computeMiddleAlignedNudgedSlot(slot, nudge0, sx, sy, rad, tw, hh, pad_x, vw, vh, out))
          continue
        if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
          return 50 + slot
      }
    }

    //2. Tight vertical alignment envelope (`±2, ±4, ±6, ±8, ±10 px`) across all 5 alignments + tight slides
    for (let wi = 0; wi < TOP10_ULTRA_WEDGE_Y_PX.length; wi++) {
      let dy_mag = TOP10_ULTRA_WEDGE_Y_PX[wi]
      for (let sgn = 0; sgn < 2; sgn++) {
        let dy = sgn === 0 ? -dy_mag : dy_mag
        for (let ai = 0; ai < aligns.length; ai++) {
          let align = aligns[ai]
          if (!computeMicroWedgeLabelSlot(align, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
            continue
          if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
            return 60 + wi*10 + sgn*5 + align
        }
        //Test small centred horizontal shifts (`±5 px`) so labels like Chongqing stay directly over their dot
        for (let cdir = 0; cdir < 2; cdir++) {
          let c_shift = cdir === 0 ? 5 : -5
          if (!computeMicroWedgeLabelSlot(2, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out, c_shift))
            continue
          if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
            return 112 + wi*4 + sgn*2 + cdir
        }
        for (let si = 0; si < LABEL_SLOT_COUNT; si++) {
          let slot = si === 0 ? first_slot : second_slot
          if (!computeMicroWedgeLabelSlot(slot, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out, 5))
            continue
          if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
            return 132 + wi*4 + sgn*2 + slot
        }
      }
      //After exhausting ultra-tight `±2, ±4 px` vertical wedges, try the wider `7 px` `dy = 0` horizontal nudge
      if (wi === 1 && TOP10_MIDDLE_NUDGES_PX.length > 1) {
        let nudge1 = TOP10_MIDDLE_NUDGES_PX[1]
        for (let si = 0; si < LABEL_SLOT_COUNT; si++) {
          let slot = si === 0 ? first_slot : second_slot
          if (!computeMiddleAlignedNudgedSlot(slot, nudge1, sx, sy, rad, tw, hh, pad_x, vw, vh, out))
            continue
          if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
            return 52 + slot
        }
      }
    }
  }

  //3. Viewport-clamped `vertical-align: middle` Right/Left
  for (let si = 0; si < LABEL_SLOT_COUNT; si++) {
    let slot = si === 0 ? first_slot : second_slot
    if (!computeTop10FallbackLabelSlot(slot, sx, sy, rad, tw, hh, pad_x, vw, vh, true, out))
      continue
    if (isBoxClear(out))
      return slot
  }

  //4. Outer vertical alignment envelope (`±12, ±14, ±16 px`), testing Centre/Quarter first then slides `[6, 10] px`
  for (let pass = 0; pass < 2; pass++) {
    let guard_dots = pass === 0
    for (let wi = 0; wi < TOP10_WIDER_WEDGE_Y_PX.length; wi++) {
      let dy_mag = TOP10_WIDER_WEDGE_Y_PX[wi]
      for (let sgn = 0; sgn < 2; sgn++) {
        let dy = sgn === 0 ? -dy_mag : dy_mag
        for (let ai = 0; ai < center_aligns.length; ai++) {
          let align = center_aligns[ai]
          if (!computeMicroWedgeLabelSlot(align, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out))
            continue
          if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
            return 150 + wi*10 + sgn*5 + align
        }
        for (let ni = 0; ni < 2; ni++) {
          let slide = ni === 0 ? 6 : 10
          for (let si = 0; si < LABEL_SLOT_COUNT; si++) {
            let slot = si === 0 ? first_slot : second_slot
            if (!computeMicroWedgeLabelSlot(slot, dy, sx, sy, rad, tw, hh, pad_x, vw, vh, false, out, slide))
              continue
            if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
              return 190 + wi*8 + sgn*4 + ni*2 + slot
          }
        }
      }
    }
  }

  //5. Ring 1 vertical & diagonal slots (`slot 2..7`), protecting all Top-50 dots first
  for (let pass = 0; pass < 2; pass++) {
    let guard_dots = pass === 0
    for (let cp = 0; cp < 2; cp++) {
      let allow_clamp = cp === 1
      if (guard_dots && allow_clamp)
        continue
      for (let slot = LABEL_SLOT_COUNT; slot < TOP10_FALLBACK_SLOT_COUNT; slot++) {
        if (!computeTop10FallbackLabelSlot(slot, sx, sy, rad, tw, hh, pad_x, vw, vh, allow_clamp, out))
          continue
        if (isBoxClear(out) && (!guard_dots || isMarkersClear(out)))
          return slot
      }
    }
  }

  //6. Emergency concentric radial rings `2..TOP10_MAX_RING`: evaluate all directions in each ring and
  //select the geometrically closest valid slot (minimising edge distance + vertical drift) instead of
  //blindly picking the first arbitrary direction.
  for (let ring = 2; ring <= TOP10_MAX_RING; ring++) {
    for (let pass = 0; pass < 2; pass++) {
      let guard_dots = pass === 0
      let best_code = -1
      let best_score = Infinity
      for (let d = 0; d < TOP10_RADIAL_DIR_COUNT; d++) {
        if (!computeTop10RadialLabelSlot(ring, d, sx, sy, rad, tw, hh, pad_x, vw, vh, !guard_dots, out))
          continue
        if (!isBoxClear(out) || (guard_dots && !isMarkersClear(out)))
          continue
        let score = calcBoxEdgeDistToDot(out, sx, sy)
        if (score < best_score) {
          best_score = score
          best_code = 250 + ring*16 + d
          copyLabelBox(out, tmp_best_box)
        }
      }
      if (best_code !== -1) {
        copyLabelBox(tmp_best_box, out)
        return best_code
      }
    }
  }

  //Return statement
  return -1
}
