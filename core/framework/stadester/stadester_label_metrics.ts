//Shared Stadestér label typography metrics, collision padding, and priority comparators
export let LABEL_COLLISION_PAD_X = 4
export let LABEL_COLLISION_PAD_Y = 2
export let LABEL_FONT_MAX_PX = 15
export let LABEL_FONT_MIN_PX = 10
export let LABEL_HEIGHT_PAD_PX = 5
export let LABEL_HEIGHT_SCALE = 1.24
export let LABEL_MIN_CHAR_EM = 0.34
export let LABEL_MIN_HALF_HEIGHT_PX = (LABEL_FONT_MIN_PX*LABEL_HEIGHT_SCALE + LABEL_HEIGHT_PAD_PX)*0.5
export let LABEL_MIN_WIDTH_PX = 16
export let LABEL_MINKOWSKI_LEFT_PAD = LABEL_MIN_WIDTH_PX + LABEL_COLLISION_PAD_X - 0.01
export let LABEL_MINKOWSKI_RIGHT_PAD = LABEL_COLLISION_PAD_X - 0.01
export let LABEL_MINKOWSKI_Y_PAD = LABEL_MIN_HALF_HEIGHT_PX + LABEL_COLLISION_PAD_Y - 0.01
export let LABEL_PILL_PAD_X = 12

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
 * Computes the visual label pill half-height in CSS pixels (including Karla line height,
 * proportional vertical `backgroundPadding`, and capital underline clearance).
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
 * Computes the horizontal label pill width in CSS pixels from a pre-measured em width, font size,
 * and proportional font scale, clamped below by `LABEL_MIN_WIDTH_PX` to preserve Minkowski dead-zone invariants.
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
  let width_px = em_width*font_size + LABEL_PILL_PAD_X*font_scale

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
