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

export let LABEL_ANTI_CROWD_PAD_X = 18
export let LABEL_ANTI_CROWD_PAD_Y = 12
export let LABEL_ANTI_CROWD_TIGHT_PAD_X = 14
export let LABEL_ANTI_CROWD_TIGHT_PAD_Y = 9
export let LABEL_COLLISION_PAD_X = 3
export let LABEL_COLLISION_PAD_Y = 1.5
export let LABEL_DOT_GAP_PX = 3
export let LABEL_DUPLICATE_NAME_RADIUS_PX = 44
export let LABEL_FONT_MAX_PX = 15
export let LABEL_FONT_MIN_PX = 10
export let LABEL_HEIGHT_PAD_PX = 3
export let LABEL_HEIGHT_SCALE = 0.96
export let LABEL_MAX_MARKER_RAD_PX = 7
export let LABEL_MIN_MARKER_DIST_PX = 6
export let LABEL_MIN_WIDTH_PX = 16
export let LABEL_PILL_PAD_X = 8
export let LABEL_VIEWPORT_EDGE_PAD_PX = 4

export {
  getPreferredHorizontalSlotForRule,
  isBoxAllowedByLabelRule,
  isStrictSideLockedRule,
  normaliseRuleLookupName,
  parseStadesterLabelRulesConfig,
  resolveLabelPlacementRule,
  type CompiledLabelPlacementRules,
  type ForcedLabelSide,
  type LabelPlacementRule,
} from './stadester_label_rules.ts'
export {
  calcTop50TightPadX,
  calcTop50TightPadY,
  CAPITAL_LINE_H_FRACS,
  computeMicroWedgeLabelSlot,
  computeMiddleAlignedLabelSlot,
  computeMiddleAlignedNudgedSlot,
  computeStickyLabelSlotBox,
  isBoxWithinLineHeightEnvelope,
  LABEL_PLACEMENT_VERSION,
  LABEL_SLOT_COUNT,
  STANDARD_LINE_H_FRAC,
  TOP10_LINE_H_FRACS,
} from './stadester_label_slots.ts'
export {
  resolveCapitalEnvelopeSlot,
  resolveStandardEnvelopeSlot,
  resolveTop50FallbackSlot,
} from './stadester_top50_fallback.ts'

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
  let a_tier = Number.isFinite(a?.labelTier) ? a.labelTier : (a?.isTop10 ? 4 : (a_cap ? 3 : 2))
  let b_cap = b?.isCapital ? 1 : 0
  let b_pop = (b?.population !== undefined && !isNaN(b.population)) ? b.population : 0
  let b_tier = Number.isFinite(b?.labelTier) ? b.labelTier : (b?.isTop10 ? 4 : (b_cap ? 3 : 2))

  //Function body
  if (a_tier !== b_tier)
    return a_tier - b_tier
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


export interface ResolvedLabelCollisionPadding {
  ink_trim_x: number
  ink_trim_y: number
  nat_pad_x: number
  nat_pad_y: number
  pad_x: number
  pad_y: number
  tight_delta_x: number
  tight_delta_y: number
}


/**
 * Resolves effective horizontal/vertical collision padding, Top-N tight-wedge deltas,
 * marker ink trim, and national-badge clearance for Stadestér settlement labels.
 * When `arg0_label_padding` is enabled, expands inter-label breathing room to prevent crowding;
 * when disabled, preserves the legacy compact packing margins.
 *
 * @param {boolean} arg0_label_padding
 * @param {number} [arg1_font_scale=1.0]
 *
 * @returns {ResolvedLabelCollisionPadding}
 */
export function resolveLabelCollisionPadding (
  arg0_label_padding: boolean,
  arg1_font_scale?: number
): ResolvedLabelCollisionPadding {
  //Convert from parameters
  let font_scale = (arg1_font_scale !== undefined && Number.isFinite(arg1_font_scale) && arg1_font_scale > 0)
    ? Math.max(0.5, Math.min(2.0, arg1_font_scale))
    : 1.0
  let label_padding = Boolean(arg0_label_padding)

  //Function body
  if (!label_padding) {
    return {
      ink_trim_x: 2.5*font_scale,
      ink_trim_y: 0.75*font_scale,
      nat_pad_x: 3,
      nat_pad_y: 3,
      pad_x: LABEL_COLLISION_PAD_X,
      pad_y: LABEL_COLLISION_PAD_Y,
      tight_delta_x: -(LABEL_COLLISION_PAD_X + 1.5*font_scale),
      tight_delta_y: -(LABEL_COLLISION_PAD_Y + LABEL_HEIGHT_PAD_PX*0.60*font_scale),
    }
  }

  let eff_scale = Math.max(0.75, font_scale)
  let pad_x = Math.round(LABEL_ANTI_CROWD_PAD_X*eff_scale*2)*0.5
  let pad_y = Math.round(LABEL_ANTI_CROWD_PAD_Y*eff_scale*2)*0.5
  let tight_pad_x = Math.round(LABEL_ANTI_CROWD_TIGHT_PAD_X*eff_scale*2)*0.5
  let tight_pad_y = Math.round(LABEL_ANTI_CROWD_TIGHT_PAD_Y*eff_scale*2)*0.5

  //Return statement
  return {
    ink_trim_x: 0,
    ink_trim_y: 0,
    nat_pad_x: Math.max(3, Math.round(pad_x*0.75)),
    nat_pad_y: Math.max(3, Math.round(pad_y*0.75)),
    pad_x,
    pad_y,
    tight_delta_x: tight_pad_x - pad_x,
    tight_delta_y: tight_pad_y - pad_y,
  }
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
