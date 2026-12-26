//Shared Stadestér label typography metrics, tight middle-aligned horizontal placement, and priority comparators
export type LabelHorizontalAnchor = 'start' | 'end' | 'middle'
export type LabelVerticalBaseline = 'center'

export interface MiddleAlignedLabelBox {
  alignment_baseline: LabelVerticalBaseline
  box_x1: number
  box_x2: number
  box_y1: number
  box_y2: number
  is_aligned: boolean
  offset_x: number
  offset_y: number
  text_anchor: LabelHorizontalAnchor
}

export type ViewportAlignedLabelBox = MiddleAlignedLabelBox

export let LABEL_COLLISION_PAD_X = 3
export let LABEL_COLLISION_PAD_Y = 1.5
export let LABEL_DOT_GAP_PX = 3
export let LABEL_DUPLICATE_NAME_RADIUS_PX = 44
export let LABEL_FONT_MAX_PX = 15
export let LABEL_FONT_MIN_PX = 10
export let LABEL_HEIGHT_PAD_PX = 3
export let LABEL_HEIGHT_SCALE = 0.96
export let LABEL_MAX_MARKER_RAD_PX = 7
export let LABEL_MIN_MARKER_DIST_PX = 12
export let LABEL_MIN_WIDTH_PX = 16
export let LABEL_PILL_PAD_X = 8
export let LABEL_SLOT_COUNT = 2
export let LABEL_VIEWPORT_EDGE_PAD_PX = 4
export let TOP10_FALLBACK_SLOT_COUNT = 8
export let TOP10_MAX_RING = 3
export let TOP10_RADIAL_DIR_COUNT = 16

//Per-ASCII-byte advance width table in em units calibrated directly against rendered Karla semibold (600)
let ASCII_CHAR_EM = new Float32Array(128)
for (let i = 0; i < 128; i++)
  ASCII_CHAR_EM[i] = 0.56

//Space and ultra-narrow glyphs
ASCII_CHAR_EM[32] = 0.26
let NARROW_ULTRA_CODES = [33, 39, 44, 46, 58, 59, 73, 105, 106, 108, 124]
for (let i = 0; i < NARROW_ULTRA_CODES.length; i++)
  ASCII_CHAR_EM[NARROW_ULTRA_CODES[i]] = 0.28

//Moderately narrow glyphs
let NARROW_CODES = [40, 41, 45, 47, 49, 74, 91, 93, 102, 114, 116]
for (let i = 0; i < NARROW_CODES.length; i++)
  ASCII_CHAR_EM[NARROW_CODES[i]] = 0.40

//Digits
for (let i = 48; i <= 57; i++) {
  if (i !== 49)
    ASCII_CHAR_EM[i] = 0.56
}

//Uppercase Latin
for (let i = 65; i <= 90; i++) {
  if (i !== 73 && i !== 74)
    ASCII_CHAR_EM[i] = 0.66
}

//Wide uppercase & lowercase glyphs
let WIDE_UPPER_CODES = [68, 71, 72, 78, 79, 81, 85]
for (let i = 0; i < WIDE_UPPER_CODES.length; i++)
  ASCII_CHAR_EM[WIDE_UPPER_CODES[i]] = 0.74

ASCII_CHAR_EM[77] = 0.86
ASCII_CHAR_EM[87] = 0.88
ASCII_CHAR_EM[109] = 0.84
ASCII_CHAR_EM[119] = 0.78

let DIACRITICS_RE = /[\u0300-\u036f]/g
let NON_ASCII_RE = /[^\u0020-\u007E]/


/**
 * Recovers the label font size from a cached half-height produced by `calcLabelHalfHeightPx()`.
 *
 * @param {number} arg0_half_height
 *
 * @returns {number}
 */
export function calcLabelFontSizeFromHalfHeight (arg0_half_height: number): number {
  //Convert from parameters
  let half_height = arg0_half_height

  //Declare local instance variables
  let raw_size = (half_height*2 - LABEL_HEIGHT_PAD_PX)/LABEL_HEIGHT_SCALE

  //Return statement
  return Math.max(LABEL_FONT_MIN_PX, Math.min(LABEL_FONT_MAX_PX, raw_size))
}


/**
 * Computes the rendered label font size in CSS pixels from settlement population and optional font scale,
 * matching `UnderlinedTextLayer` and the halo sprite atlas bit-for-bit.
 *
 * @param {number} arg0_population
 * @param {number} [arg1_font_scale=1.0]
 *
 * @returns {number}
 */
export function calcLabelFontSizePx (arg0_population: number, arg1_font_scale?: number): number {
  //Convert from parameters
  let font_scale = (arg1_font_scale !== undefined && Number.isFinite(arg1_font_scale) && arg1_font_scale > 0)
    ? Math.max(0.5, Math.min(2.0, arg1_font_scale))
    : 1.0
  let population = (Number.isFinite(arg0_population) && arg0_population > 0) ? arg0_population : 0

  //Declare local instance variables
  let base_size = Math.max(LABEL_FONT_MIN_PX, Math.min(LABEL_FONT_MAX_PX, 9 + Math.log10(Math.max(1000, population))*0.9))

  //Return statement
  return base_size*font_scale
}


/**
 * Computes the visual label half-height in CSS pixels matching Karla semibold line height and pill/halo clearance.
 *
 * @param {number} arg0_font_size
 * @param {number} [arg1_font_scale=1.0]
 *
 * @returns {number}
 */
export function calcLabelHalfHeightPx (arg0_font_size: number, arg1_font_scale?: number): number {
  //Convert from parameters
  let font_scale = (arg1_font_scale !== undefined && Number.isFinite(arg1_font_scale) && arg1_font_scale > 0)
    ? Math.max(0.5, Math.min(2.0, arg1_font_scale))
    : 1.0
  let font_size = (Number.isFinite(arg0_font_size) && arg0_font_size > 0) ? arg0_font_size : LABEL_FONT_MIN_PX

  //Return statement
  return (font_size*LABEL_HEIGHT_SCALE + LABEL_HEIGHT_PAD_PX*font_scale)*0.5
}


/**
 * Computes the tight, bounded horizontal gap in CSS pixels from a city marker centre `(sx, sy)`
 * to the near edge of its attached label. Caps giant mega-city bubbles at `LABEL_MAX_MARKER_RAD_PX`
 * so labels remain tightly anchored beside their city instead of drifting across states or oceans.
 *
 * @param {number} arg0_pixel_radius
 *
 * @returns {number}
 */
export function calcLabelMarkerGapPx (arg0_pixel_radius: number): number {
  //Convert from parameters
  let raw_rad = Number.isFinite(arg0_pixel_radius) ? arg0_pixel_radius : 3.25

  //Declare local instance variables
  let clamped_rad = Math.max(3.25, Math.min(LABEL_MAX_MARKER_RAD_PX, raw_rad))

  //Return statement
  return clamped_rad + LABEL_DOT_GAP_PX
}


/**
 * Computes the horizontal label pill width in CSS pixels from a pre-measured em width, font size,
 * and proportional font scale.
 *
 * @param {number} arg0_em_width
 * @param {number} arg1_font_size
 * @param {number} [arg2_font_scale=1.0]
 *
 * @returns {number}
 */
export function calcLabelWidthPxFromEm (
  arg0_em_width: number,
  arg1_font_size: number,
  arg2_font_scale?: number
): number {
  //Convert from parameters
  let em_width = arg0_em_width
  let font_scale = (arg2_font_scale !== undefined && Number.isFinite(arg2_font_scale) && arg2_font_scale > 0)
    ? Math.max(0.5, Math.min(2.0, arg2_font_scale))
    : 1.0
  let font_size = arg1_font_size

  //Guard clauses
  if (!(em_width > 0))
    return 0

  //Declare local instance variables
  let min_width = font_size < LABEL_FONT_MIN_PX
    ? Math.max(8, Math.round(LABEL_MIN_WIDTH_PX*(font_size/LABEL_FONT_MIN_PX)))
    : LABEL_MIN_WIDTH_PX
  let width_px = em_width*font_size*1.04 + LABEL_PILL_PAD_X*font_scale

  //Return statement
  return Math.max(min_width, width_px)
}


/**
 * Compares two label objects in ascending painter's order so lower-priority non-capitals render
 * first and capitals / larger cities render on top.
 *
 * @param {any} arg0_a
 * @param {any} arg1_b
 *
 * @returns {number}
 */
export function compareLabelsByPriorityAsc (arg0_a: any, arg1_b: any): number {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b

  //Declare local instance variables
  let a_cap = a?.isCapital ? 1 : 0
  let a_pop = (a?.population !== undefined && !isNaN(a.population)) ? a.population : 0
  let a_top = a?.isTop10 ? 1 : 0
  let b_cap = b?.isCapital ? 1 : 0
  let b_pop = (b?.population !== undefined && !isNaN(b.population)) ? b.population : 0
  let b_top = b?.isTop10 ? 1 : 0

  //Function body
  if (a_top !== b_top)
    return a_top - b_top
  if (a_top === 0 && a_cap !== b_cap)
    return a_cap - b_cap
  if (a_pop !== b_pop)
    return a_pop - b_pop

  let a_key = typeof a?.key === 'string' ? a.key : ''
  let b_key = typeof b?.key === 'string' ? b.key : ''
  if (a_key !== b_key)
    return a_key > b_key ? -1 : 1

  //Return statement
  return 0
}


/**
 * Compares two label objects in descending placement priority order (capitals first by population,
 * then non-capitals by population).
 *
 * @param {any} arg0_a
 * @param {any} arg1_b
 *
 * @returns {number}
 */
export function compareLabelsByPriorityDesc (arg0_a: any, arg1_b: any): number {
  //Return statement
  return compareLabelsByPriorityAsc(arg1_b, arg0_a)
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
 * Computes screen-space bounds and Deck.gl anchor/offsets for a Top-10 guaranteed settlement label
 * across 8 slots around the marker at `(arg1_sx, arg2_sy)`:
 * - `0`: Right (`start`), `1`: Left (`end`) — delegates to `computeMiddleAlignedLabelSlot` when unclamped
 * - `2`: Below centre (`middle`), `3`: Above centre (`middle`)
 * - `4`: Below-Right (`start`), `5`: Above-Right (`start`)
 * - `6`: Below-Left (`end`), `7`: Above-Left (`end`)
 *
 * When `arg9_allow_clamp` is true, viewport-clipping slots are clamped cleanly inside the padded
 * viewport bounds so an on-screen Top-10 settlement always has a valid drawable slot.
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
  let v_step = gap + hh + 3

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
    box_y1 = sy + gap + 3
    box_y2 = box_y1 + hh*2
    offset_x = 0
    offset_y = v_step
  } else if (slot_idx === 3) {
    text_anchor = 'middle'
    box_x1 = sx - tw*0.5
    box_x2 = sx + tw*0.5
    box_y2 = sy - gap - 3
    box_y1 = box_y2 - hh*2
    offset_x = 0
    offset_y = -v_step
  } else if (slot_idx === 4) {
    text_anchor = 'start'
    box_x1 = sx + gap*0.65
    box_x2 = box_x1 + tw
    box_y1 = sy + gap + 3
    box_y2 = box_y1 + hh*2
    offset_x = gap*0.65 + pad_x
    offset_y = v_step
  } else if (slot_idx === 5) {
    text_anchor = 'start'
    box_x1 = sx + gap*0.65
    box_x2 = box_x1 + tw
    box_y2 = sy - gap - 3
    box_y1 = box_y2 - hh*2
    offset_x = gap*0.65 + pad_x
    offset_y = -v_step
  } else if (slot_idx === 6) {
    text_anchor = 'end'
    box_x2 = sx - gap*0.65
    box_x1 = box_x2 - tw
    box_y1 = sy + gap + 3
    box_y2 = box_y1 + hh*2
    offset_x = -(gap*0.65 + pad_x)
    offset_y = v_step
  } else {
    text_anchor = 'end'
    box_x2 = sx - gap*0.65
    box_x1 = box_x2 - tw
    box_y2 = sy - gap - 3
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
 * for dense Top-50 settlement clusters (e.g. Bronze Age Sumer, Pearl River Delta, Yangtze, India, Europe)
 * prioritising tight vertical stacks immediately beside the marker before modest outward offsets so
 * every Top-50 settlement receives a clean, zero-occlusion position without drifting far from its dot.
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
  let row_step = hh*2 + LABEL_COLLISION_PAD_Y + 3
  let rx_wide = gap + k*16
  let rx_mid = gap + k*11
  let rx_diag = gap*0.65 + k*9
  let ry_stack = Math.round(k*row_step)
  let ry_full = (gap + hh + 3) + k*row_step
  let ry_mid = Math.round(row_step*(k - 0.5))
  let text_anchor: LabelHorizontalAnchor

  //Function body
  if (dir_idx === 0) {
    //Below centre
    text_anchor = 'middle'
    offset_x = 0
    offset_y = ry_full
    box_x1 = sx - tw*0.5
    box_x2 = sx + tw*0.5
    box_y1 = sy + ry_full - hh
    box_y2 = sy + ry_full + hh
  } else if (dir_idx === 1) {
    //Above centre
    text_anchor = 'middle'
    offset_x = 0
    offset_y = -ry_full
    box_x1 = sx - tw*0.5
    box_x2 = sx + tw*0.5
    box_y1 = sy - ry_full - hh
    box_y2 = sy - ry_full + hh
  } else if (dir_idx === 2) {
    //Tight Right-Below vertical stack (zero horizontal drift)
    text_anchor = 'start'
    box_x1 = sx + gap
    box_x2 = box_x1 + tw
    box_y1 = sy + ry_stack - hh
    box_y2 = sy + ry_stack + hh
    offset_x = gap + pad_x
    offset_y = ry_stack
  } else if (dir_idx === 3) {
    //Tight Right-Above vertical stack (zero horizontal drift)
    text_anchor = 'start'
    box_x1 = sx + gap
    box_x2 = box_x1 + tw
    box_y1 = sy - ry_stack - hh
    box_y2 = sy - ry_stack + hh
    offset_x = gap + pad_x
    offset_y = -ry_stack
  } else if (dir_idx === 4) {
    //Tight Left-Below vertical stack (zero horizontal drift)
    text_anchor = 'end'
    box_x2 = sx - gap
    box_x1 = box_x2 - tw
    box_y1 = sy + ry_stack - hh
    box_y2 = sy + ry_stack + hh
    offset_x = -(gap + pad_x)
    offset_y = ry_stack
  } else if (dir_idx === 5) {
    //Tight Left-Above vertical stack (zero horizontal drift)
    text_anchor = 'end'
    box_x2 = sx - gap
    box_x1 = box_x2 - tw
    box_y1 = sy - ry_stack - hh
    box_y2 = sy - ry_stack + hh
    offset_x = -(gap + pad_x)
    offset_y = -ry_stack
  } else if (dir_idx === 6) {
    //Right outward
    text_anchor = 'start'
    box_x1 = sx + rx_wide
    box_x2 = box_x1 + tw
    box_y1 = sy - hh
    box_y2 = sy + hh
    offset_x = rx_wide + pad_x
    offset_y = 0
  } else if (dir_idx === 7) {
    //Left outward
    text_anchor = 'end'
    box_x2 = sx - rx_wide
    box_x1 = box_x2 - tw
    box_y1 = sy - hh
    box_y2 = sy + hh
    offset_x = -(rx_wide + pad_x)
    offset_y = 0
  } else if (dir_idx === 8) {
    //Right-Below shallow
    text_anchor = 'start'
    box_x1 = sx + rx_mid
    box_x2 = box_x1 + tw
    box_y1 = sy + ry_mid - hh
    box_y2 = sy + ry_mid + hh
    offset_x = rx_mid + pad_x
    offset_y = ry_mid
  } else if (dir_idx === 9) {
    //Right-Above shallow
    text_anchor = 'start'
    box_x1 = sx + rx_mid
    box_x2 = box_x1 + tw
    box_y1 = sy - ry_mid - hh
    box_y2 = sy - ry_mid + hh
    offset_x = rx_mid + pad_x
    offset_y = -ry_mid
  } else if (dir_idx === 10) {
    //Left-Below shallow
    text_anchor = 'end'
    box_x2 = sx - rx_mid
    box_x1 = box_x2 - tw
    box_y1 = sy + ry_mid - hh
    box_y2 = sy + ry_mid + hh
    offset_x = -(rx_mid + pad_x)
    offset_y = ry_mid
  } else if (dir_idx === 11) {
    //Left-Above shallow
    text_anchor = 'end'
    box_x2 = sx - rx_mid
    box_x1 = box_x2 - tw
    box_y1 = sy - ry_mid - hh
    box_y2 = sy - ry_mid + hh
    offset_x = -(rx_mid + pad_x)
    offset_y = -ry_mid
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


/**
 * Estimates advance width in em units for a JS UTF-16 string in Karla semibold.
 *
 * @param {string} arg0_text
 *
 * @returns {number}
 */
export function estimateStringLabelEm (arg0_text: string): number {
  //Convert from parameters
  let text = arg0_text

  //Guard clauses
  if (!text || text.length === 0)
    return 0

  //Declare local instance variables
  let em_sum = 0
  let n = text.length

  //Function body
  for (let i = 0; i < n; i++) {
    let code = text.charCodeAt(i)
    if (code < 128) {
      em_sum += ASCII_CHAR_EM[code]
    } else if (code >= 0xD800 && code <= 0xDBFF) {
      em_sum += 0.96
      if (i + 1 < n) {
        let next_code = text.charCodeAt(i + 1)
        if (next_code >= 0xDC00 && next_code <= 0xDFFF)
          i++
      }
    } else if (code >= 0x2E80) {
      em_sum += 0.96
    } else {
      em_sum += 0.58
    }
  }

  //Return statement
  return em_sum
}


/**
 * Estimates rendered horizontal label pill width in CSS pixels for a JS string, font size, and optional font scale.
 *
 * @param {string} arg0_text
 * @param {number} arg1_font_size
 * @param {number} [arg2_font_scale=1.0]
 *
 * @returns {number}
 */
export function estimateStringLabelWidthPx (
  arg0_text: string,
  arg1_font_size: number,
  arg2_font_scale?: number
): number {
  //Convert from parameters
  let font_scale = arg2_font_scale
  let font_size = arg1_font_size
  let text = arg0_text

  //Declare local instance variables
  let em_sum = estimateStringLabelEm(text)

  //Return statement
  return calcLabelWidthPxFromEm(em_sum, font_size, font_scale)
}


/**
 * Estimates advance width in em units directly from a raw UTF-8 byte slice without string allocation.
 *
 * @param {Uint8Array} arg0_buf
 * @param {number} arg1_start
 * @param {number} arg2_end
 *
 * @returns {number}
 */
export function estimateUtf8LabelEm (
  arg0_buf: Uint8Array,
  arg1_start: number,
  arg2_end: number
): number {
  //Convert from parameters
  let buf = arg0_buf
  let end = arg2_end
  let start = arg1_start

  //Guard clauses
  if (end <= start)
    return 0

  //Declare local instance variables
  let em_sum = 0

  //Function body
  for (let i = start; i < end; i++) {
    let ch = buf[i]
    if (ch < 0x80) {
      em_sum += ASCII_CHAR_EM[ch]
    } else if ((ch & 0xC0) !== 0x80) {
      if (ch < 0xE0)
        em_sum += 0.58
      else if (ch === 0xE0 || ch === 0xE1 || (ch === 0xE2 && (i + 1 >= end || buf[i + 1] < 0xBA)))
        em_sum += 0.58
      else
        em_sum += 0.96
    }
  }

  //Return statement
  return em_sum
}


/**
 * Tests whether a city marker circle `(arg0_sx, arg1_sy, arg2_rad)` intersects the visible viewport
 * `[0, arg3_viewport_w] x [0, arg4_viewport_h]`, preventing off-screen cities from spawning detached labels.
 *
 * @param {number} arg0_sx
 * @param {number} arg1_sy
 * @param {number} arg2_rad
 * @param {number} arg3_viewport_w
 * @param {number} arg4_viewport_h
 *
 * @returns {boolean}
 */
export function isCityMarkerInViewport (
  arg0_sx: number,
  arg1_sy: number,
  arg2_rad: number,
  arg3_viewport_w: number,
  arg4_viewport_h: number
): boolean {
  //Convert from parameters
  let rad = arg2_rad
  let sx = arg0_sx
  let sy = arg1_sy
  let viewport_h = arg4_viewport_h
  let viewport_w = arg3_viewport_w

  //Return statement
  return (
    sx + rad >= 0 &&
    sx - rad <= viewport_w &&
    sy + rad >= 0 &&
    sy - rad <= viewport_h
  )
}


/**
 * Normalises a display label name for nearby duplicate-entry deduplication (diacritic- and case-insensitive).
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
export function normaliseLabelNameForDedup (arg0_name: string): string {
  //Convert from parameters
  let name = arg0_name

  //Guard clauses
  if (!name)
    return ''

  //Declare local instance variables
  let trimmed = name.trim().toLowerCase()

  //Return statement
  return NON_ASCII_RE.test(trimmed)
    ? trimmed.normalize('NFD').replace(DIACRITICS_RE, '')
    : trimmed
}
