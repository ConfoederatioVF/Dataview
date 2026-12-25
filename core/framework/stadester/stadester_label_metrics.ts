//Shared Stadestér label typography metrics, collision padding, viewport alignment, and priority comparators
export type LabelHorizontalAnchor = 'start' | 'middle' | 'end'
export type LabelVerticalBaseline = 'top' | 'center' | 'bottom'
export type StadesterLabelAlignment = 'left' | 'center' | 'right'

export let CARTOGRAPHIC_SLOT_COUNT = 7
export let CARTOGRAPHIC_SLOT_COUNT_FLEX = 13
//Slots 0..6 preserve strict vertical-middle alignment (`alignment_baseline = 'center'`, `offset_y = 0` in interior):
//0=Centre (0%), 1=Centre-Right (+15%w), 2=Centre-Left (-15%w), 3=Centre-Right (+30%w), 4=Centre-Left (-30%w),
//5=Left Align (right of marker, 'start'), 6=Right Align (left of marker, 'end')
//Slots 7..12 add vertical/diagonal fallbacks when `force_middle` is disabled:
//7=Above, 8=Below, 9=Above-Right, 10=Below-Right, 11=Above-Left, 12=Below-Left
let SLOT_ORDER_CENTER: readonly number[] = [0, 1, 2, 3, 4, 5, 6]
let SLOT_ORDER_CENTER_FLEX: readonly number[] = [0, 1, 2, 3, 4, 7, 8, 5, 6, 9, 10, 11, 12]
let SLOT_ORDER_LEFT: readonly number[] = [5, 3, 1, 0, 2, 4, 6]
let SLOT_ORDER_LEFT_FLEX: readonly number[] = [5, 9, 10, 3, 1, 0, 7, 8, 6, 11, 12]
let SLOT_ORDER_RIGHT: readonly number[] = [6, 4, 2, 0, 1, 3, 5]
let SLOT_ORDER_RIGHT_FLEX: readonly number[] = [6, 11, 12, 4, 2, 0, 7, 8, 5, 9, 10]


/**
 * Returns the ordered cartographic slot preference sequence for the requested horizontal alignment
 * preference (`left` -> `start`, `center` -> `middle`, `right` -> `end`).
 * When `arg1_force_middle` is `true` (default), only the 7 vertical-middle (`alignment_baseline = 'center'`)
 * slots are returned; when `false`, vertical Above/Below and diagonal fallback slots are included.
 *
 * @param {StadesterLabelAlignment} [arg0_alignment='left']
 * @param {boolean} [arg1_force_middle=true]
 *
 * @returns {readonly number[]}
 */
export function getCartographicSlotOrder (
  arg0_alignment?: StadesterLabelAlignment,
  arg1_force_middle: boolean = true
): readonly number[] {
  //Convert from parameters
  let alignment = arg0_alignment
  let force_middle = arg1_force_middle !== false

  //Return statement
  if (alignment === 'center')
    return force_middle ? SLOT_ORDER_CENTER : SLOT_ORDER_CENTER_FLEX
  if (alignment === 'right')
    return force_middle ? SLOT_ORDER_RIGHT : SLOT_ORDER_RIGHT_FLEX
  return force_middle ? SLOT_ORDER_LEFT : SLOT_ORDER_LEFT_FLEX
}

export interface ViewportAlignedLabelBox {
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

export let DEFAULT_LABEL_COUNTRY_RATIO = 0.75
export let DEFAULT_LABEL_CULL_STRENGTH = 1.0
export let LABEL_COLLISION_PAD_X = 5
export let LABEL_COLLISION_PAD_Y = 4
export let LABEL_COUNTRY_RATIO_MAX = 1.0
export let LABEL_COUNTRY_RATIO_MIN = 0.45
export let LABEL_CULL_STRENGTH_MAX = 2.0
export let LABEL_CULL_STRENGTH_MIN = 0.0
export let LABEL_DOT_GAP_PX = 4
export let LABEL_EDGE_REALIGN_X_GUARD_PX = 420
export let LABEL_EDGE_REALIGN_Y_GUARD_PX = 32
export let LABEL_FONT_MAX_PX = 15
export let LABEL_FONT_MIN_PX = 10
export let LABEL_HEIGHT_PAD_PX = 6
export let LABEL_HEIGHT_SCALE = 1.38
export let LABEL_MIN_CHAR_EM = 0.34
export let LABEL_MIN_HALF_HEIGHT_PX = (LABEL_FONT_MIN_PX*LABEL_HEIGHT_SCALE + LABEL_HEIGHT_PAD_PX)*0.5
export let LABEL_MIN_WIDTH_PX = 16
export let LABEL_MINKOWSKI_LEFT_PAD = LABEL_MIN_WIDTH_PX + LABEL_COLLISION_PAD_X - 0.01
export let LABEL_MINKOWSKI_RIGHT_PAD = LABEL_COLLISION_PAD_X - 0.01
export let LABEL_MINKOWSKI_Y_PAD = LABEL_MIN_HALF_HEIGHT_PX + LABEL_COLLISION_PAD_Y - 0.01
export let LABEL_PILL_PAD_X = 12
export let LABEL_VIEWPORT_EDGE_PAD_PX = 4

//Per-ASCII-byte advance width table in em units calibrated for Karla semibold (fontWeight: 600)
let ASCII_CHAR_EM = new Float32Array(128)
for (let i = 0; i < 128; i++)
  ASCII_CHAR_EM[i] = 0.62

//Space and ultra-narrow glyphs
ASCII_CHAR_EM[32] = 0.34
let NARROW_ULTRA_CODES = [33, 39, 44, 46, 58, 59, 73, 105, 106, 108, 124]
for (let i = 0; i < NARROW_ULTRA_CODES.length; i++)
  ASCII_CHAR_EM[NARROW_ULTRA_CODES[i]] = 0.38

//Moderately narrow glyphs
let NARROW_CODES = [40, 41, 45, 47, 49, 74, 91, 93, 102, 114, 116]
for (let i = 0; i < NARROW_CODES.length; i++)
  ASCII_CHAR_EM[NARROW_CODES[i]] = 0.48

//Digits
for (let i = 48; i <= 57; i++) {
  if (i !== 49)
    ASCII_CHAR_EM[i] = 0.66
}

//Uppercase Latin
for (let i = 65; i <= 90; i++) {
  if (i !== 73 && i !== 74)
    ASCII_CHAR_EM[i] = 0.74
}

//Wide uppercase & lowercase glyphs
let WIDE_UPPER_CODES = [68, 71, 72, 78, 79, 81, 85]
for (let i = 0; i < WIDE_UPPER_CODES.length; i++)
  ASCII_CHAR_EM[WIDE_UPPER_CODES[i]] = 0.86

ASCII_CHAR_EM[77] = 0.96
ASCII_CHAR_EM[87] = 0.98
ASCII_CHAR_EM[109] = 0.92
ASCII_CHAR_EM[119] = 0.92


/**
 * Computes the rendered label font size in CSS pixels from settlement population and optional font scale,
 * matching `UnderlinedTextLayer`'s `getSize` accessor bit-for-bit.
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
 * Resolves effective label zoom-culling aggressiveness in `[0, 2]` (`0` = Off, `1` = Default, `2` = Maximum),
 * preserving backwards compatibility with the legacy boolean `heuristicCulling` flag.
 *
 * @param {number | undefined} arg0_strength
 * @param {boolean | undefined} [arg1_heuristic_culling]
 *
 * @returns {number}
 */
export function resolveLabelCullStrength (
  arg0_strength?: number,
  arg1_heuristic_culling?: boolean
): number {
  //Convert from parameters
  let heuristic_culling = arg1_heuristic_culling
  let strength = arg0_strength

  //Function body
  if (strength !== undefined && Number.isFinite(strength))
    return Math.max(LABEL_CULL_STRENGTH_MIN, Math.min(LABEL_CULL_STRENGTH_MAX, strength))
  if (heuristic_culling === false)
    return 0

  //Return statement
  return DEFAULT_LABEL_CULL_STRENGTH
}


/**
 * Computes zoom-scaled crowded-space culling parameters (breathing clearance and non-capital multislot
 * cutoff) from normalised zoom and `cull_strength` in `[0, 2]`.
 *
 * @param {number} arg0_norm_zoom
 * @param {number} arg1_cull_strength
 *
 * @returns {{ allow_noncap_multislot: boolean; enabled: boolean; noncap_pad_x: number; noncap_pad_y: number }}
 */
export function computeCrowdedCullParams (
  arg0_norm_zoom: number,
  arg1_cull_strength: number
): { allow_noncap_multislot: boolean; enabled: boolean; noncap_pad_x: number; noncap_pad_y: number } {
  //Convert from parameters
  let norm_zoom = arg0_norm_zoom
  let strength = Math.max(LABEL_CULL_STRENGTH_MIN, Math.min(LABEL_CULL_STRENGTH_MAX, arg1_cull_strength))

  //Guard clauses
  if (strength <= 0.001) {
    return {
      allow_noncap_multislot: true,
      enabled: false,
      noncap_pad_x: 0,
      noncap_pad_y: 0,
    }
  }

  //Declare local instance variables
  let taper_end_zoom = 5.5 + 1.5*strength
  let crowd_t = Math.max(0, Math.min(1, (taper_end_zoom - norm_zoom)/3.5))
  let multislot_min_zoom = 4.0 + 2.0*strength

  //Return statement
  return {
    allow_noncap_multislot: norm_zoom >= multislot_min_zoom,
    enabled: true,
    noncap_pad_x: Math.round(42*strength*crowd_t),
    noncap_pad_y: Math.round(32*strength*crowd_t),
  }
}


/**
 * Clamps a user-configured country sublabel font ratio into `[0.45, 1.0]`, defaulting to `0.75`.
 *
 * @param {number | undefined} arg0_ratio
 *
 * @returns {number}
 */
export function clampLabelCountryRatio (arg0_ratio?: number): number {
  //Convert from parameters
  let ratio = arg0_ratio

  //Return statement
  return (ratio !== undefined && Number.isFinite(ratio))
    ? Math.max(LABEL_COUNTRY_RATIO_MIN, Math.min(LABEL_COUNTRY_RATIO_MAX, ratio))
    : DEFAULT_LABEL_COUNTRY_RATIO
}


/**
 * Computes the vertical gap in CSS pixels between a capital city name and its stacked country sublabel,
 * matching `packStadesterLabelSprite()` bit-for-bit.
 *
 * @param {number} arg0_font_size
 *
 * @returns {number}
 */
export function calcSublabelGapPx (arg0_font_size: number): number {
  //Convert from parameters
  let font_size = (Number.isFinite(arg0_font_size) && arg0_font_size > 0) ? arg0_font_size : LABEL_FONT_MIN_PX

  //Return statement
  return Math.max(2, Math.round(font_size*0.16))
}


/**
 * Computes the additional vertical height in CSS pixels added by a stacked country sublabel line
 * (glyph height + inter-line gap) so collision boxes match rendered two-line capital sprites accurately.
 *
 * @param {number} arg0_font_size
 * @param {number} [arg1_ratio=0.75]
 *
 * @returns {number}
 */
export function calcSublabelExtraHeightPx (arg0_font_size: number, arg1_ratio?: number): number {
  //Convert from parameters
  let font_size = (Number.isFinite(arg0_font_size) && arg0_font_size > 0) ? arg0_font_size : LABEL_FONT_MIN_PX
  let ratio = clampLabelCountryRatio(arg1_ratio)

  //Declare local instance variables
  let gap = calcSublabelGapPx(font_size)
  let sub_font_px = Math.max(5, font_size*ratio)

  //Return statement
  return gap + sub_font_px*1.08
}


/**
 * Computes the visual label half-height in CSS pixels (including Karla line height,
 * optional proportional vertical `backgroundPadding`, and capital underline clearance).
 * When `arg2_no_padding` is `true` (e.g. 2px halo mode without background rectangle),
 * pill padding is omitted and tight glyph + 2px halo clearance is returned.
 *
 * @param {number} arg0_font_size
 * @param {number} [arg1_font_scale=1.0]
 * @param {boolean} [arg2_no_padding=false]
 *
 * @returns {number}
 */
export function calcLabelHalfHeightPx (
  arg0_font_size: number,
  arg1_font_scale?: number,
  arg2_no_padding?: boolean
): number {
  //Convert from parameters
  let font_scale = (arg1_font_scale !== undefined && Number.isFinite(arg1_font_scale) && arg1_font_scale > 0)
    ? Math.max(0.5, Math.min(2.0, arg1_font_scale))
    : 1.0
  let font_size = (Number.isFinite(arg0_font_size) && arg0_font_size > 0) ? arg0_font_size : LABEL_FONT_MIN_PX
  let no_padding = Boolean(arg2_no_padding)

  //Return statement
  return no_padding
    ? font_size*0.5
    : (font_size*LABEL_HEIGHT_SCALE + LABEL_HEIGHT_PAD_PX*font_scale)*0.5
}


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
 * Computes the horizontal label width in CSS pixels from a pre-measured em width, font size,
 * and proportional font scale, clamped below by `LABEL_MIN_WIDTH_PX` to preserve Minkowski dead-zone invariants.
 * When `arg3_no_padding` is `true` (2px halo mode without background rectangle), pill padding is omitted.
 *
 * @param {number} arg0_em_width
 * @param {number} arg1_font_size
 * @param {number} [arg2_font_scale=1.0]
 * @param {boolean} [arg3_no_padding=false]
 *
 * @returns {number}
 */
export function calcLabelWidthPxFromEm (
  arg0_em_width: number,
  arg1_font_size: number,
  arg2_font_scale?: number,
  arg3_no_padding?: boolean
): number {
  //Convert from parameters
  let em_width = arg0_em_width
  let font_scale = (arg2_font_scale !== undefined && Number.isFinite(arg2_font_scale) && arg2_font_scale > 0)
    ? Math.max(0.5, Math.min(2.0, arg2_font_scale))
    : 1.0
  let font_size = arg1_font_size
  let no_padding = Boolean(arg3_no_padding)

  //Guard clauses
  if (!(em_width > 0))
    return 0

  //Declare local instance variables
  let min_width = font_size < LABEL_FONT_MIN_PX
    ? Math.max(8, Math.round(LABEL_MIN_WIDTH_PX*(font_size/LABEL_FONT_MIN_PX)))
    : (no_padding ? 0 : LABEL_MIN_WIDTH_PX)
  let width_px = no_padding
    ? em_width*font_size
    : em_width*font_size*1.08 + LABEL_PILL_PAD_X*font_scale + 4

  //Return statement
  return Math.max(min_width, width_px)
}


/**
 * Computes a mathematically conservative lower bound on label pill width in CSS pixels for any
 * trimmed string of length `>= arg0_min_len` (used by hierarchical Minkowski cell occlusion checks).
 *
 * @param {number} arg0_min_len
 *
 * @returns {number}
 */
export function calcMinLabelWidthPxForLen (arg0_min_len: number): number {
  //Convert from parameters
  let min_len = (arg0_min_len > 0) ? arg0_min_len : 1

  //Declare local instance variables
  let raw_width = min_len*(LABEL_FONT_MIN_PX*LABEL_MIN_CHAR_EM) + LABEL_PILL_PAD_X

  //Return statement
  return Math.max(LABEL_MIN_WIDTH_PX, raw_width)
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
  let b_cap = b?.isCapital ? 1 : 0
  let a_pop = (a?.population !== undefined && !isNaN(a.population)) ? a.population : 0
  let b_pop = (b?.population !== undefined && !isNaN(b.population)) ? b.population : 0

  //Function body
  if (a_cap !== b_cap)
    return a_cap - b_cap
  if (a_pop !== b_pop)
    return a_pop - b_pop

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
 * Computes viewport-aligned screen-space bounds, Deck.gl text anchor, and pixel offsets
 * for a settlement label so labels that would clip past any viewport edge are aligned cleanly back
 * inside `[edge_pad, viewport_w - edge_pad] x [edge_pad, viewport_h - edge_pad]`.
 *
 * Preserves the strict vertical-middle invariant (`alignment_baseline = 'center'`) at all times.
 * Writes directly into `arg9_out` to avoid per-candidate allocations in worker and 60fps main-thread loops.
 *
 * @param {number} arg0_sx
 * @param {number} arg1_sy
 * @param {number} arg2_rad
 * @param {number} arg3_tw
 * @param {number} arg4_hh
 * @param {number} arg5_pad_x
 * @param {number} arg6_pad_y
 * @param {number} arg7_viewport_w
 * @param {number} arg8_viewport_h
 * @param {ViewportAlignedLabelBox} arg9_out
 * @param {StadesterLabelAlignment} [arg10_alignment='left']
 * @param {boolean} [arg11_force_middle=true]
 *
 * @returns {ViewportAlignedLabelBox}
 */
export function computeViewportAlignedLabelLayout (
  arg0_sx: number,
  arg1_sy: number,
  arg2_rad: number,
  arg3_tw: number,
  arg4_hh: number,
  arg5_pad_x: number,
  arg6_pad_y: number,
  arg7_viewport_w: number,
  arg8_viewport_h: number,
  arg9_out: ViewportAlignedLabelBox,
  arg10_alignment?: StadesterLabelAlignment,
  arg11_force_middle: boolean = true
): ViewportAlignedLabelBox {
  //Convert from parameters
  let alignment = arg10_alignment || 'left'
  let force_middle = arg11_force_middle !== false
  let hh = arg4_hh
  let out = arg9_out
  let pad_x = arg5_pad_x
  let pad_y = arg6_pad_y
  let rad = arg2_rad
  let sx = arg0_sx
  let sy = arg1_sy
  let tw = arg3_tw
  let viewport_h = arg8_viewport_h
  let viewport_w = arg7_viewport_w

  //Declare local instance variables
  let aligned_x = alignment !== 'left'
  let aligned_y = false
  let alignment_baseline: LabelVerticalBaseline = 'center'
  let default_x1: number
  let default_x2: number
  let default_y1 = sy - hh
  let default_y2 = sy + hh
  let offset_x: number
  let offset_y = 0
  let text_anchor: LabelHorizontalAnchor

  if (alignment === 'center') {
    default_x1 = sx - tw*0.5
    default_x2 = sx + tw*0.5
    offset_x = 0
    text_anchor = 'middle'
  } else if (alignment === 'right') {
    default_x2 = sx - rad - LABEL_DOT_GAP_PX
    default_x1 = default_x2 - tw
    offset_x = (default_x2 - pad_x) - sx
    text_anchor = 'end'
  } else {
    default_x1 = sx + rad + LABEL_DOT_GAP_PX
    default_x2 = default_x1 + tw
    offset_x = rad + LABEL_DOT_GAP_PX + pad_x
    text_anchor = 'start'
  }

  let box_x1 = default_x1
  let box_x2 = default_x2
  let box_y1 = default_y1
  let box_y2 = default_y2

  //Guard clauses
  if (!(viewport_w > 0) || !(viewport_h > 0)) {
    out.alignment_baseline = alignment_baseline
    out.box_x1 = box_x1
    out.box_x2 = box_x2
    out.box_y1 = box_y1
    out.box_y2 = box_y2
    out.is_aligned = aligned_x
    out.offset_x = offset_x
    out.offset_y = offset_y
    out.text_anchor = text_anchor
    return out
  }

  //Function body
  let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, viewport_w*0.1, viewport_h*0.1)
  let max_x = viewport_w - edge_pad
  let max_y = viewport_h - edge_pad
  let min_x = edge_pad
  let min_y = edge_pad

  //1. Horizontal viewport alignment respecting preferred alignment direction
  if (alignment === 'center') {
    if (default_x1 < min_x || default_x2 > max_x) {
      aligned_x = true
      let clamped_x1 = Math.max(min_x, Math.min(max_x - tw, default_x1))
      box_x1 = clamped_x1
      box_x2 = clamped_x1 + tw
      text_anchor = 'middle'
      offset_x = (clamped_x1 + tw*0.5) - sx
    }
  } else if (alignment === 'right') {
    if (default_x1 < min_x) {
      aligned_x = true
      let flip_x1 = Math.max(sx + rad + LABEL_DOT_GAP_PX, min_x)
      let flip_x2 = flip_x1 + tw
      if (flip_x2 <= max_x) {
        text_anchor = 'start'
        box_x1 = flip_x1
        box_x2 = flip_x2
        offset_x = (flip_x1 + pad_x) - sx
      } else {
        text_anchor = 'start'
        box_x1 = min_x
        box_x2 = min_x + tw
        offset_x = (min_x + pad_x) - sx
      }
    } else if (default_x2 > max_x) {
      aligned_x = true
      text_anchor = 'end'
      box_x1 = max_x - tw
      box_x2 = max_x
      offset_x = (max_x - pad_x) - sx
    }
  } else if (default_x2 > max_x) {
    aligned_x = true
    let flip_x2 = Math.min(sx - rad - LABEL_DOT_GAP_PX, max_x)
    let flip_x1 = flip_x2 - tw
    if (flip_x1 >= min_x) {
      text_anchor = 'end'
      box_x1 = flip_x1
      box_x2 = flip_x2
      offset_x = (flip_x2 - pad_x) - sx
    } else if (max_x - tw >= min_x) {
      text_anchor = 'end'
      box_x1 = max_x - tw
      box_x2 = max_x
      offset_x = (max_x - pad_x) - sx
    } else {
      text_anchor = 'start'
      box_x1 = min_x
      box_x2 = min_x + tw
      offset_x = (min_x + pad_x) - sx
    }
  } else if (default_x1 < min_x) {
    aligned_x = true
    text_anchor = 'start'
    box_x1 = min_x
    box_x2 = min_x + tw
    offset_x = (min_x + pad_x) - sx
  }

  //2. Vertical viewport clamping (strict `'center'` baseline when `force_middle`, edge-anchored otherwise)
  if (default_y1 < min_y) {
    aligned_y = true
    box_y1 = min_y
    box_y2 = min_y + hh*2
    if (force_middle) {
      alignment_baseline = 'center'
      offset_y = (min_y + hh) - sy
    } else {
      alignment_baseline = 'top'
      offset_y = (min_y + pad_y) - sy
    }
  } else if (default_y2 > max_y) {
    aligned_y = true
    if (max_y - hh*2 >= min_y) {
      box_y1 = max_y - hh*2
      box_y2 = max_y
      if (force_middle) {
        alignment_baseline = 'center'
        offset_y = (max_y - hh) - sy
      } else {
        alignment_baseline = 'bottom'
        offset_y = (max_y - pad_y) - sy
      }
    } else {
      box_y1 = min_y
      box_y2 = min_y + hh*2
      if (force_middle) {
        alignment_baseline = 'center'
        offset_y = (min_y + hh) - sy
      } else {
        alignment_baseline = 'top'
        offset_y = (min_y + pad_y) - sy
      }
    }
  }

  out.alignment_baseline = force_middle ? 'center' : alignment_baseline
  out.box_x1 = box_x1
  out.box_x2 = box_x2
  out.box_y1 = box_y1
  out.box_y2 = box_y2
  out.is_aligned = aligned_x || aligned_y
  out.offset_x = offset_x
  out.offset_y = offset_y
  out.text_anchor = text_anchor

  //Return statement
  return out
}


/**
 * Computes screen-space bounds, Deck.gl text anchor, vertical baseline, and pixel offsets for one of
 * 13 cartographic placement slots around a settlement marker `(arg1_sx, arg2_sy, arg3_rad)`:
 * - Slots `0..6` (vertical-middle): `0=Centre (0%)`, `1=Centre-Right (+15%w)`, `2=Centre-Left (-15%w)`,
 *   `3=Centre-Right (+30%w)`, `4=Centre-Left (-30%w)`, `5=Left Align (right of marker)`, `6=Right Align (left of marker)`.
 * - Slots `7..12` (non-forced vertical/diagonal fallbacks): `7=Above`, `8=Below`, `9=Above-Right`,
 *   `10=Below-Right`, `11=Above-Left`, `12=Below-Left`.
 *
 * Returns `false` when the slot would clip past viewport bounds so the placer advances
 * cleanly through `getCartographicSlotOrder()`.
 *
 * @param {number} arg0_slot_idx
 * @param {number} arg1_sx
 * @param {number} arg2_sy
 * @param {number} arg3_rad
 * @param {number} arg4_tw
 * @param {number} arg5_hh
 * @param {number} arg6_pad_x
 * @param {number} arg7_pad_y
 * @param {number} arg8_viewport_w
 * @param {number} arg9_viewport_h
 * @param {ViewportAlignedLabelBox} arg10_out
 * @param {boolean} [arg11_no_padding=false]
 *
 * @returns {boolean}
 */
export function computeCartographicLabelSlotLayout (
  arg0_slot_idx: number,
  arg1_sx: number,
  arg2_sy: number,
  arg3_rad: number,
  arg4_tw: number,
  arg5_hh: number,
  arg6_pad_x: number,
  arg7_pad_y: number,
  arg8_viewport_w: number,
  arg9_viewport_h: number,
  arg10_out: ViewportAlignedLabelBox,
  arg11_no_padding?: boolean
): boolean {
  //Convert from parameters
  let hh = arg5_hh
  let no_padding = Boolean(arg11_no_padding)
  let out = arg10_out
  let pad_x = no_padding ? 0 : arg6_pad_x
  let pad_y = no_padding ? 0 : arg7_pad_y
  let rad = arg3_rad
  let slot_idx = arg0_slot_idx
  let sx = arg1_sx
  let sy = arg2_sy
  let tw = arg4_tw
  let viewport_h = arg9_viewport_h
  let viewport_w = arg8_viewport_w

  //Declare local instance variables
  let alignment_baseline: LabelVerticalBaseline = 'center'
  let box_x1 = 0
  let box_x2 = 0
  let box_y1 = sy - hh
  let box_y2 = sy + hh
  let diag = Math.max(LABEL_DOT_GAP_PX, Math.round(rad*0.72 + LABEL_DOT_GAP_PX*0.65))
  let gap = rad + LABEL_DOT_GAP_PX
  let is_default_left = false
  let is_vertical_slot = slot_idx >= 7
  let offset_x = 0
  let offset_y = 0
  let text_anchor: LabelHorizontalAnchor = 'middle'

  //Function body
  if (slot_idx === 0) {
    //Exact centre horizontally and vertically on settlement marker
    text_anchor = 'middle'
    box_x1 = sx - tw*0.5
    box_x2 = sx + tw*0.5
    offset_x = 0
  } else if (slot_idx === 1) {
    //Gentle centre-right nudge (+15% of label width, marker remains inside label body)
    let nudge = tw*0.15
    text_anchor = 'middle'
    box_x1 = sx + nudge - tw*0.5
    box_x2 = sx + nudge + tw*0.5
    offset_x = nudge
  } else if (slot_idx === 2) {
    //Gentle centre-left nudge (-15% of label width, marker remains inside label body)
    let nudge = -tw*0.15
    text_anchor = 'middle'
    box_x1 = sx + nudge - tw*0.5
    box_x2 = sx + nudge + tw*0.5
    offset_x = nudge
  } else if (slot_idx === 3) {
    //Medium centre-right nudge (+30% of label width, marker still overlaps left half of label)
    let nudge = tw*0.30
    text_anchor = 'middle'
    box_x1 = sx + nudge - tw*0.5
    box_x2 = sx + nudge + tw*0.5
    offset_x = nudge
  } else if (slot_idx === 4) {
    //Medium centre-left nudge (-30% of label width, marker still overlaps right half of label)
    let nudge = -tw*0.30
    text_anchor = 'middle'
    box_x1 = sx + nudge - tw*0.5
    box_x2 = sx + nudge + tw*0.5
    offset_x = nudge
  } else if (slot_idx === 5) {
    //Full Left Align (extending rightwards from marker)
    text_anchor = 'start'
    box_x1 = sx + gap
    box_x2 = box_x1 + tw
    offset_x = gap + pad_x
    is_default_left = !no_padding
  } else if (slot_idx === 6) {
    //Full Right Align (extending leftwards from marker)
    text_anchor = 'end'
    box_x2 = sx - gap
    box_x1 = box_x2 - tw
    offset_x = (box_x2 - pad_x) - sx
  } else if (slot_idx === 7) {
    //Above marker
    alignment_baseline = 'bottom'
    text_anchor = 'middle'
    box_x1 = sx - tw*0.5
    box_x2 = sx + tw*0.5
    box_y2 = sy - gap
    box_y1 = box_y2 - hh*2
    offset_x = 0
    offset_y = (box_y2 - pad_y) - sy
  } else if (slot_idx === 8) {
    //Below marker
    alignment_baseline = 'top'
    text_anchor = 'middle'
    box_x1 = sx - tw*0.5
    box_x2 = sx + tw*0.5
    box_y1 = sy + gap
    box_y2 = box_y1 + hh*2
    offset_x = 0
    offset_y = (box_y1 + pad_y) - sy
  } else if (slot_idx === 9) {
    //Above-Right diagonal
    alignment_baseline = 'bottom'
    text_anchor = 'start'
    box_x1 = sx + diag
    box_x2 = box_x1 + tw
    box_y2 = sy - diag
    box_y1 = box_y2 - hh*2
    offset_x = (box_x1 + pad_x) - sx
    offset_y = (box_y2 - pad_y) - sy
  } else if (slot_idx === 10) {
    //Below-Right diagonal
    alignment_baseline = 'top'
    text_anchor = 'start'
    box_x1 = sx + diag
    box_x2 = box_x1 + tw
    box_y1 = sy + diag
    box_y2 = box_y1 + hh*2
    offset_x = (box_x1 + pad_x) - sx
    offset_y = (box_y1 + pad_y) - sy
  } else if (slot_idx === 11) {
    //Above-Left diagonal
    alignment_baseline = 'bottom'
    text_anchor = 'end'
    box_x2 = sx - diag
    box_x1 = box_x2 - tw
    box_y2 = sy - diag
    box_y1 = box_y2 - hh*2
    offset_x = (box_x2 - pad_x) - sx
    offset_y = (box_y2 - pad_y) - sy
  } else {
    //Below-Left diagonal (slot 12)
    alignment_baseline = 'top'
    text_anchor = 'end'
    box_x2 = sx - diag
    box_x1 = box_x2 - tw
    box_y1 = sy + diag
    box_y2 = box_y1 + hh*2
    offset_x = (box_x2 - pad_x) - sx
    offset_y = (box_y1 + pad_y) - sy
  }

  let clamped_y = false
  if (viewport_w > 0 && viewport_h > 0) {
    let edge_pad = Math.min(LABEL_VIEWPORT_EDGE_PAD_PX, viewport_w*0.1, viewport_h*0.1)
    if (box_x1 < edge_pad || box_x2 > viewport_w - edge_pad)
      return false
    if (is_vertical_slot) {
      if (box_y1 < edge_pad || box_y2 > viewport_h - edge_pad)
        return false
    } else if (box_y1 < edge_pad) {
      clamped_y = true
      box_y1 = edge_pad
      box_y2 = edge_pad + hh*2
      offset_y = (edge_pad + hh) - sy
    } else if (box_y2 > viewport_h - edge_pad) {
      clamped_y = true
      let max_y = viewport_h - edge_pad
      if (max_y - hh*2 >= edge_pad) {
        box_y1 = max_y - hh*2
        box_y2 = max_y
        offset_y = (max_y - hh) - sy
      } else {
        box_y1 = edge_pad
        box_y2 = edge_pad + hh*2
        offset_y = (edge_pad + hh) - sy
      }
    }
  }

  out.alignment_baseline = alignment_baseline
  out.box_x1 = box_x1
  out.box_x2 = box_x2
  out.box_y1 = box_y1
  out.box_y2 = box_y2
  out.is_aligned = !is_default_left || clamped_y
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
      //High surrogate (supplementary plane glyph)
      em_sum += 1.04
      if (i + 1 < n) {
        let next_code = text.charCodeAt(i + 1)
        if (next_code >= 0xDC00 && next_code <= 0xDFFF)
          i++
      }
    } else if (code >= 0x2E80) {
      em_sum += 1.04
    } else {
      em_sum += 0.68
    }
  }

  //Return statement
  return em_sum
}


/**
 * Estimates rendered horizontal label width in CSS pixels for a JS string, font size, and optional font scale.
 *
 * @param {string} arg0_text
 * @param {number} arg1_font_size
 * @param {number} [arg2_font_scale=1.0]
 * @param {boolean} [arg3_no_padding=false]
 *
 * @returns {number}
 */
export function estimateStringLabelWidthPx (
  arg0_text: string,
  arg1_font_size: number,
  arg2_font_scale?: number,
  arg3_no_padding?: boolean
): number {
  //Convert from parameters
  let font_scale = arg2_font_scale
  let font_size = arg1_font_size
  let no_padding = arg3_no_padding
  let text = arg0_text

  //Declare local instance variables
  let em_sum = estimateStringLabelEm(text)

  //Return statement
  return calcLabelWidthPxFromEm(em_sum, font_size, font_scale, no_padding)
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
        em_sum += 0.68
      else if (ch === 0xE0 || ch === 0xE1 || (ch === 0xE2 && (i + 1 >= end || buf[i + 1] < 0xBA)))
        em_sum += 0.68
      else
        em_sum += 1.04
    }
  }

  //Return statement
  return em_sum
}


/**
 * Tests whether a city marker circle `(arg0_sx, arg1_sy, arg2_rad)` intersects the visible viewport
 * `[0, arg3_viewport_w] x [0, arg4_viewport_h]`, preventing off-screen cities from spawning clipped or detached edge labels.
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
