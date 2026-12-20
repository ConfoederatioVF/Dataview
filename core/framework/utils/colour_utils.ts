/**
 * Shared CSS colour parsing, RGBA formatting, equality comparison, and compact URL token encoding.
 * Supports `rgba(r, g, b, a)`, `rgb(r, g, b)`, `#rgb`, `#rgba`, `#rrggbb`, and `#rrggbbaa`.
 *
 * @module core/framework/utils/colour_utils
 */

export interface RgbaColour {
  a: number
  b: number
  g: number
  r: number
}

export interface ParsedCssColour extends RgbaColour {
  has_explicit_alpha: boolean
}


/**
 * Compares two CSS colour strings semantically by parsed RGBA channels.
 *
 * @param {string | undefined} arg0_a
 * @param {string | undefined} arg1_b
 *
 * @returns {boolean}
 */
export function areCssColoursEqual (arg0_a?: string, arg1_b?: string): boolean {
  //Convert from parameters
  let raw_a = arg0_a
  let raw_b = arg1_b

  //Declare local instance variables
  let parsed_a = parseCssColour(raw_a)
  let parsed_b = parseCssColour(raw_b)

  //Guard clauses
  if (!parsed_a || !parsed_b)
    return String(raw_a || '').trim().toLowerCase() === String(raw_b || '').trim().toLowerCase()

  //Return statement
  return (
    parsed_a.r === parsed_b.r &&
    parsed_a.g === parsed_b.g &&
    parsed_a.b === parsed_b.b &&
    Math.abs(parsed_a.a - parsed_b.a) <= 0.005
  )
}


/**
 * Computes perceived luminance (0..255) for any hex or RGB/RGBA CSS colour string.
 *
 * @param {string | undefined} arg0_raw
 * @param {number} [arg1_fallback=255]
 *
 * @returns {number}
 */
export function computeCssColourLuminance (arg0_raw?: string, arg1_fallback: number = 255): number {
  //Convert from parameters
  let fallback = arg1_fallback
  let raw = arg0_raw

  //Declare local instance variables
  let parsed = parseCssColour(raw)

  //Guard clauses
  if (!parsed)
    return fallback

  //Return statement
  return 0.2126*parsed.r + 0.7152*parsed.g + 0.0722*parsed.b
}


/**
 * Encodes a CSS colour into a compact URL-safe lowercase hex token (`rrggbb` when opaque, `rrggbbaa` when translucent).
 *
 * @param {string | undefined} arg0_raw
 *
 * @returns {string | null}
 */
export function encodeColourUrlToken (arg0_raw?: string): string | null {
  //Convert from parameters
  let raw = arg0_raw

  //Declare local instance variables
  let parsed = parseCssColour(raw)

  //Guard clauses
  if (!parsed)
    return null

  //Function body
  let a_byte = Math.max(0, Math.min(255, Math.round(parsed.a*255)))
  let toHex = (arg0_n: number) => Math.max(0, Math.min(255, Math.round(arg0_n))).toString(16).padStart(2, '0')
  let rgb_hex = `${toHex(parsed.r)}${toHex(parsed.g)}${toHex(parsed.b)}`

  //Return statement
  return a_byte < 255 ? `${rgb_hex}${toHex(a_byte)}` : rgb_hex
}


/**
 * Formats any supported hex, `rgb(...)`, or `rgba(...)` colour string into uppercase hex (`#RRGGBB`, or `#RRGGBBAA` when translucent).
 *
 * @param {string | undefined} arg0_raw
 * @param {string} [arg1_fallback='#ffffff']
 *
 * @returns {string}
 */
export function formatHexColour (arg0_raw?: string, arg1_fallback: string = '#ffffff'): string {
  //Convert from parameters
  let fallback = arg1_fallback
  let raw = arg0_raw

  //Declare local instance variables
  let parsed = parseCssColour(raw) || parseCssColour(fallback) || { a: 1, b: 255, g: 255, r: 255 }
  let a_byte = Math.max(0, Math.min(255, Math.round(parsed.a*255)))
  let toHex = (arg0_n: number) => Math.max(0, Math.min(255, Math.round(arg0_n))).toString(16).padStart(2, '0').toUpperCase()
  let rgb_hex = `#${toHex(parsed.r)}${toHex(parsed.g)}${toHex(parsed.b)}`

  //Return statement
  return a_byte < 255 ? `${rgb_hex}${toHex(a_byte)}` : rgb_hex
}


/**
 * Formats an RGBA colour object into canonical CSS `rgba(r, g, b, a)` notation.
 *
 * @param {RgbaColour} arg0_rgba
 *
 * @returns {string}
 */
export function formatRgbaColour (arg0_rgba: RgbaColour): string {
  //Convert from parameters
  let rgba = arg0_rgba

  //Declare local instance variables
  let a_rounded = Math.max(0, Math.min(1, Math.round(rgba.a*100)/100))
  let b_clamped = Math.max(0, Math.min(255, Math.round(rgba.b)))
  let g_clamped = Math.max(0, Math.min(255, Math.round(rgba.g)))
  let r_clamped = Math.max(0, Math.min(255, Math.round(rgba.r)))

  //Return statement
  return `rgba(${r_clamped}, ${g_clamped}, ${b_clamped}, ${a_rounded})`
}


/**
 * Normalises any supported hex, `rgb(...)`, or `rgba(...)` string into canonical `rgba(r, g, b, a)` notation.
 *
 * @param {string | undefined} arg0_raw
 * @param {string} [arg1_fallback='#ffffff']
 *
 * @returns {string}
 */
export function normaliseCssColourToRgba (arg0_raw?: string, arg1_fallback: string = '#ffffff'): string {
  //Convert from parameters
  let fallback = arg1_fallback
  let raw = arg0_raw

  //Declare local instance variables
  let parsed = parseCssColour(raw) || parseCssColour(fallback) || { a: 1, b: 255, g: 255, r: 255 }

  //Return statement
  return formatRgbaColour(parsed)
}


/**
 * Parses a hex (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, or bare 6/8-digit hex), `rgb(...)`, or `rgba(...)` colour string.
 *
 * @param {string | undefined} arg0_raw
 *
 * @returns {ParsedCssColour | null}
 */
export function parseCssColour (arg0_raw?: string): ParsedCssColour | null {
  //Convert from parameters
  let raw = String(arg0_raw || '').trim()

  //Guard clauses
  if (!raw)
    return null

  //Function body
  let rgba_match = raw.match(
    /^rgba?\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)(?:\s*,\s*([+-]?\d*(?:\.\d+)?%?))?\s*\)$/i
  )
  if (rgba_match) {
    let r = Math.max(0, Math.min(255, Math.round(parseFloat(rgba_match[1]))))
    let g = Math.max(0, Math.min(255, Math.round(parseFloat(rgba_match[2]))))
    let b = Math.max(0, Math.min(255, Math.round(parseFloat(rgba_match[3]))))
    let has_alpha = rgba_match[4] !== undefined && rgba_match[4] !== ''
    let a = 1
    if (has_alpha) {
      let raw_a = rgba_match[4]
      let parsed_a = raw_a.endsWith('%')
        ? parseFloat(raw_a.slice(0, -1))/100
        : parseFloat(raw_a)
      if (!Number.isFinite(parsed_a))
        return null
      a = Math.max(0, Math.min(1, Math.round(parsed_a*100)/100))
    }
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b))
      return null

    return { a, b, g, has_explicit_alpha: has_alpha, r }
  }

  let hex = raw.replace(/^#/, '')
  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    return {
      a: 1,
      b: parseInt(`${hex[2]}${hex[2]}`, 16),
      g: parseInt(`${hex[1]}${hex[1]}`, 16),
      has_explicit_alpha: false,
      r: parseInt(`${hex[0]}${hex[0]}`, 16),
    }
  }
  if (/^[0-9a-fA-F]{4}$/.test(hex)) {
    let a_val = parseInt(`${hex[3]}${hex[3]}`, 16)/255
    return {
      a: Math.max(0, Math.min(1, Math.round(a_val*100)/100)),
      b: parseInt(`${hex[2]}${hex[2]}`, 16),
      g: parseInt(`${hex[1]}${hex[1]}`, 16),
      has_explicit_alpha: true,
      r: parseInt(`${hex[0]}${hex[0]}`, 16),
    }
  }
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    return {
      a: 1,
      b: parseInt(hex.slice(4, 6), 16),
      g: parseInt(hex.slice(2, 4), 16),
      has_explicit_alpha: false,
      r: parseInt(hex.slice(0, 2), 16),
    }
  }
  if (/^[0-9a-fA-F]{8}$/.test(hex)) {
    let a_val = parseInt(hex.slice(6, 8), 16)/255
    return {
      a: Math.max(0, Math.min(1, Math.round(a_val*100)/100)),
      b: parseInt(hex.slice(4, 6), 16),
      g: parseInt(hex.slice(2, 4), 16),
      has_explicit_alpha: true,
      r: parseInt(hex.slice(0, 2), 16),
    }
  }

  //Return statement
  return null
}


/**
 * Parses a CSS colour string into a 4-byte `[r, g, b, a]` tuple, scaling `arg1_default_alpha` by explicit alpha when present.
 *
 * @param {string | undefined} arg0_raw
 * @param {number} [arg1_default_alpha=255]
 * @param {[number, number, number, number]} [arg2_fallback=[255, 255, 255, 255]]
 *
 * @returns {[number, number, number, number]}
 */
export function parseCssColourToRgbaBytes (
  arg0_raw?: string,
  arg1_default_alpha: number = 255,
  arg2_fallback: [number, number, number, number] = [255, 255, 255, 255]
): [number, number, number, number] {
  //Convert from parameters
  let default_alpha = arg1_default_alpha
  let fallback = arg2_fallback
  let raw = arg0_raw

  //Declare local instance variables
  let parsed = parseCssColour(raw)

  //Guard clauses
  if (!parsed)
    return [fallback[0], fallback[1], fallback[2], fallback[3]]

  //Function body
  let effective_alpha = Math.max(0, Math.min(255, Math.round(default_alpha*parsed.a)))

  //Return statement
  return [parsed.r, parsed.g, parsed.b, effective_alpha]
}

