/**
 * Pure scale, colour contrast, palette resolution, and crisp halo text drawing utilities
 * for the Overlay Graph Canvas 2D renderer.
 *
 * @module core/ui/map/overlay_graph_draw_utils
 */

import type { OverlayGraphConfig } from '@framework/geopng/types.ts'
import { formatRgbaColour, parseCssColour } from '@framework/utils/colour_utils.ts'
import { ensureContrastAgainstDark } from './deck_layer_palette_utils.ts'

export interface OverlayGraphResolvedPalette {
  axis_css: string
  bg_css: string | null
  font_css: string
  grid_css: string
  halo_css: string
  is_light_font: boolean
  muted_font_css: string
}


/**
 * Computes nice linear axis tick values for `[0, max_val]`.
 *
 * @param {number} arg0_max_val
 * @param {number} arg1_target_ticks
 *
 * @returns {{ max: number; ticks: number[] }}
 */
export function computeLinearTicks (
  arg0_max_val: number,
  arg1_target_ticks: number
): { max: number; ticks: number[] } {
  //Convert from parameters
  let max_val = arg0_max_val
  let target_ticks = Math.max(2, arg1_target_ticks)

  //Guard clauses
  if (!Number.isFinite(max_val) || max_val <= 0)
    return { max: 1, ticks: [0, 1] }

  //Function body
  let rough_step = max_val/target_ticks
  let mag = Math.pow(10, Math.floor(Math.log10(rough_step)))
  let norm = rough_step/mag
  let step = mag
  if (norm <= 1.2) step = 1*mag
  else if (norm <= 2.4) step = 2*mag
  else if (norm <= 5.5) step = 5*mag
  else step = 10*mag

  let nice_max = Math.ceil(max_val/step)*step
  let ticks: number[] = []
  for (let v = 0; v <= nice_max + step*0.001; v += step)
    ticks.push(v)

  //Return statement
  return { max: nice_max, ticks }
}


/**
 * Computes nice logarithmic decade tick values for `[min_pos, max_val]`.
 *
 * @param {number} arg0_min_pos
 * @param {number} arg1_max_val
 *
 * @returns {{ maxLog: number; minLog: number; ticks: number[] }}
 */
export function computeLogTicks (
  arg0_min_pos: number,
  arg1_max_val: number
): { maxLog: number; minLog: number; ticks: number[] } {
  //Convert from parameters
  let max_val = Math.max(10, arg1_max_val)
  let min_pos = Math.max(1, Math.min(arg0_min_pos, max_val/10))

  //Function body
  let min_exp = Math.floor(Math.log10(min_pos))
  let max_exp = Math.ceil(Math.log10(max_val))
  if (max_exp <= min_exp)
    max_exp = min_exp + 1

  let step = (max_exp - min_exp) > 5 ? 2 : 1
  let ticks: number[] = []
  for (let e = min_exp; e <= max_exp; e += step)
    ticks.push(Math.pow(10, e))

  //Return statement
  return { maxLog: max_exp, minLog: min_exp, ticks }
}


interface CrispTextSprite {
  ascent: number
  canvas: HTMLCanvasElement
  cssH: number
  cssW: number
  descent: number
  pad: number
  textW: number
}

let CRISP_TEXT_SEEN_ONCE = new Set<string>()
let CRISP_TEXT_SPRITE_CACHE = new Map<string, CrispTextSprite>()
let MAX_CRISP_TEXT_SEEN = 4096
let MAX_CRISP_TEXT_SPRITES = 2048
let crisp_measure_ctx: CanvasRenderingContext2D | null = null


/**
 * Returns or rasterises a lossless DPR-exact halo text sprite so repeated Canvas 2D labels
 * bypass expensive per-frame `strokeText()` Bézier path tessellation.
 * Uses a 2-hit admission filter so continuously changing single-use numbers (e.g. World GDP/Pop)
 * never allocate throwaway offscreen canvases or evict static labels from the sprite cache.
 *
 * @param {string} arg0_text
 * @param {string} arg1_font
 * @param {string} arg2_fill
 * @param {string} arg3_halo_css
 * @param {boolean} arg4_halo
 * @param {number} arg5_dpr
 *
 * @returns {CrispTextSprite | null}
 */
function getOrCreateCrispTextSprite (
  arg0_text: string,
  arg1_font: string,
  arg2_fill: string,
  arg3_halo_css: string,
  arg4_halo: boolean,
  arg5_dpr: number
): CrispTextSprite | null {
  //Guard clauses
  if (typeof document === 'undefined' || !arg0_text)
    return null

  //Declare local instance variables
  let dpr = Math.max(1, arg5_dpr || 1)
  let key = `${dpr}|${arg4_halo ? '1' : '0'}|${arg1_font}|${arg2_fill}|${arg4_halo ? arg3_halo_css : ''}|${arg0_text}`
  let hit = CRISP_TEXT_SPRITE_CACHE.get(key)
  if (hit)
    return hit

  //2-hit admission filter: only rasterise a sprite on the second occurrence of a label
  if (!CRISP_TEXT_SEEN_ONCE.has(key)) {
    if (CRISP_TEXT_SEEN_ONCE.size >= MAX_CRISP_TEXT_SEEN)
      CRISP_TEXT_SEEN_ONCE.clear()
    CRISP_TEXT_SEEN_ONCE.add(key)
    return null
  }
  CRISP_TEXT_SEEN_ONCE.delete(key)

  //Function body
  if (!crisp_measure_ctx) {
    let mc = document.createElement('canvas')
    mc.width = 4
    mc.height = 4
    crisp_measure_ctx = mc.getContext('2d')
  }
  if (!crisp_measure_ctx)
    return null

  crisp_measure_ctx.font = arg1_font
  let m = crisp_measure_ctx.measureText(arg0_text)
  let text_w = m.width
  let font_sz_match = arg1_font.match(/(\d+(?:\.\d+)?)px/)
  let font_sz = font_sz_match ? Number(font_sz_match[1]) : 11
  let ascent = m.fontBoundingBoxAscent || font_sz*0.85
  let descent = m.fontBoundingBoxDescent || font_sz*0.25
  let pad = arg4_halo ? 3 : 1
  let css_w = Math.ceil(text_w) + pad*2
  let css_h = Math.ceil(ascent + descent) + pad*2
  let pw = Math.max(2, Math.ceil(css_w*dpr))
  let ph = Math.max(2, Math.ceil(css_h*dpr))

  let sc = document.createElement('canvas')
  sc.width = pw
  sc.height = ph
  let sctx = sc.getContext('2d')
  if (!sctx)
    return null

  sctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  sctx.font = arg1_font
  sctx.textAlign = 'left'
  sctx.textBaseline = 'alphabetic'
  let draw_x = pad
  let draw_y = pad + ascent

  if (arg4_halo) {
    sctx.lineJoin = 'round'
    sctx.miterLimit = 2
    sctx.lineWidth = 2.6
    sctx.strokeStyle = arg3_halo_css
    sctx.strokeText(arg0_text, draw_x, draw_y)
  }
  sctx.fillStyle = arg2_fill
  sctx.fillText(arg0_text, draw_x, draw_y)

  let sprite: CrispTextSprite = {
    ascent,
    canvas: sc,
    cssH: pw > 0 ? ph/dpr : css_h,
    cssW: pw > 0 ? pw/dpr : css_w,
    descent,
    pad,
    textW: text_w,
  }
  if (CRISP_TEXT_SPRITE_CACHE.size >= MAX_CRISP_TEXT_SPRITES) {
    let oldest = CRISP_TEXT_SPRITE_CACHE.keys().next().value
    if (oldest !== undefined)
      CRISP_TEXT_SPRITE_CACHE.delete(oldest)
  }
  CRISP_TEXT_SPRITE_CACHE.set(key, sprite)

  //Return statement
  return sprite
}


/**
 * Draws text with an optional high-contrast halo for crisp readability over transparent maps.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {string} arg1_text
 * @param {number} arg2_x
 * @param {number} arg3_y
 * @param {string} arg4_fill
 * @param {OverlayGraphResolvedPalette} arg5_palette
 * @param {boolean} arg6_halo
 *
 * @returns {void}
 */
export function drawCrispText (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_text: string,
  arg2_x: number,
  arg3_y: number,
  arg4_fill: string,
  arg5_palette: OverlayGraphResolvedPalette,
  arg6_halo: boolean
): void {
  //Convert from parameters
  let ctx = arg0_ctx
  let fill = arg4_fill
  let halo = arg6_halo
  let palette = arg5_palette
  let text = arg1_text
  let x = arg2_x
  let y = arg3_y

  //Guard clauses
  if (!text)
    return

  //Function body: use DPR-exact cached halo sprite on non-rotated transforms to avoid per-frame strokeText overhead
  let tf = ctx.getTransform()
  let is_axis_aligned = Math.abs(tf.b) < 1e-4 && Math.abs(tf.c) < 1e-4 && tf.a > 0 && Math.abs(tf.a - tf.d) < 1e-4
  if (halo && is_axis_aligned && text.length <= 80) {
    let sprite = getOrCreateCrispTextSprite(text, ctx.font, fill, palette.halo_css, halo, tf.a)
    if (sprite) {
      let draw_x = x - sprite.pad
      let align = ctx.textAlign
      if (align === 'center')
        draw_x = x - sprite.textW*0.5 - sprite.pad
      else if (align === 'right' || align === 'end')
        draw_x = x - sprite.textW - sprite.pad

      let draw_y = y - sprite.ascent - sprite.pad
      let base = ctx.textBaseline
      if (base === 'top' || base === 'hanging')
        draw_y = y - sprite.pad
      else if (base === 'middle')
        draw_y = y - (sprite.ascent + sprite.descent)*0.5 - sprite.pad
      else if (base === 'bottom' || base === 'ideographic')
        draw_y = y - (sprite.ascent + sprite.descent) - sprite.pad

      ctx.drawImage(sprite.canvas, draw_x, draw_y, sprite.cssW, sprite.cssH)
      return
    }
  }

  if (halo) {
    ctx.lineJoin = 'round'
    ctx.miterLimit = 2
    ctx.lineWidth = 2.6
    ctx.strokeStyle = palette.halo_css
    ctx.strokeText(text, x, y)
  }
  ctx.fillStyle = fill
  ctx.fillText(text, x, y)
}


/**
 * Adjusts polity hex colours using the exact Rec. 709 luminance contrast logic shared with
 * capital city parent-state colours (`ensureContrastAgainstDark`, threshold 155 in Dark Mode;
 * symmetric dark-contrast shading in Light Mode).
 *
 * @param {string} arg0_hex
 * @param {boolean} arg1_is_light_mode
 *
 * @returns {string}
 */
export function ensureLegibleStrokeColour (arg0_colour: string, arg1_is_light_mode: boolean): string {
  //Convert from parameters
  let colour = String(arg0_colour || '#c82828').trim()
  let is_light_mode = arg1_is_light_mode

  //Declare local instance variables
  let parsed = parseCssColour(colour)

  //Guard clauses
  if (!parsed)
    return colour

  let rgb: [number, number, number] = [parsed.r, parsed.g, parsed.b]

  //Function body
  if (!is_light_mode) {
    let lifted = ensureContrastAgainstDark(rgb, 155)
    return formatRgbaColour({ a: parsed.a, b: lifted[2], g: lifted[1], r: lifted[0] })
  }

  let lum = 0.2126*rgb[0] + 0.7152*rgb[1] + 0.0722*rgb[2]
  if (lum > 115) {
    let t = Math.max(0, Math.min(1, (lum - 115)/Math.max(1, lum)))
    let r = Math.round(rgb[0]*(1 - t))
    let g = Math.round(rgb[1]*(1 - t))
    let b = Math.round(rgb[2]*(1 - t))
    return formatRgbaColour({ a: parsed.a, b, g, r })
  }

  //Return statement
  return formatRgbaColour({ a: parsed.a, b: rgb[2], g: rgb[1], r: rgb[0] })
}


/**
 * Parses a hex or RGB/RGBA colour string into `[r, g, b]`, returning `[255, 255, 255]` on fallback.
 *
 * @param {string} arg0_colour
 *
 * @returns {[number, number, number]}
 */
export function parseHexRgb (arg0_colour: string): [number, number, number] {
  //Convert from parameters
  let parsed = parseCssColour(arg0_colour)

  //Guard clauses
  if (!parsed)
    return [255, 255, 255]

  //Return statement
  return [parsed.r, parsed.g, parsed.b]
}


/**
 * Resolves effective CSS colours for text, halo, axes, gridlines, and backdrop from Appearance config + theme.
 *
 * @param {OverlayGraphConfig['appearance']} arg0_appearance
 * @param {boolean} arg1_is_light_mode
 * @param {number} [arg2_background_opacity]
 *
 * @returns {OverlayGraphResolvedPalette}
 */
export function resolveOverlayPalette (
  arg0_appearance: OverlayGraphConfig['appearance'],
  arg1_is_light_mode: boolean,
  arg2_background_opacity?: number
): OverlayGraphResolvedPalette {
  //Convert from parameters
  let app = arg0_appearance
  let bg_opacity_override = arg2_background_opacity
  let is_light_mode = arg1_is_light_mode

  //Declare local instance variables
  let font_raw = app.fontColour === 'auto'
    ? (is_light_mode ? '#0f0f0f' : '#ffffff')
    : app.fontColour
  let parsed_font = parseCssColour(font_raw) || { a: 1, b: 255, g: 255, has_explicit_alpha: false, r: 255 }
  let lum = (0.299*parsed_font.r + 0.587*parsed_font.g + 0.114*parsed_font.b)/255
  let is_light_font = lum >= 0.45

  let axis_css = app.axisColour === 'auto'
    ? (is_light_mode ? 'rgba(15, 15, 15, 0.38)' : 'rgba(255, 255, 255, 0.35)')
    : app.axisColour

  let parsed_grid = app.gridColour === 'auto' ? null : parseCssColour(app.gridColour)
  let grid_alpha = parsed_grid
    ? (parsed_grid.has_explicit_alpha && parsed_grid.a < 0.995 ? parsed_grid.a : 0.32)
    : 0.14
  let grid_css = app.gridColour === 'auto'
    ? (is_light_mode ? 'rgba(15, 15, 15, 0.14)' : 'rgba(255, 255, 255, 0.14)')
    : (parsed_grid ? formatRgbaColour({ a: grid_alpha, b: parsed_grid.b, g: parsed_grid.g, r: parsed_grid.r }) : app.gridColour)

  let raw_bg_op = bg_opacity_override !== undefined ? bg_opacity_override : app.backgroundOpacity
  let bg_op = Math.max(0, Math.min(0.95, raw_bg_op || 0))
  let bg_css = bg_op > 0.004
    ? (is_light_mode ? `rgba(248, 248, 250, ${bg_op})` : `rgba(12, 12, 14, ${bg_op})`)
    : null

  //Return statement
  return {
    axis_css,
    bg_css,
    font_css: font_raw,
    grid_css,
    halo_css: is_light_font ? 'rgba(0, 0, 0, 0.80)' : 'rgba(255, 255, 255, 0.86)',
    is_light_font,
    muted_font_css: formatRgbaColour({ a: parsed_font.a*0.78, b: parsed_font.b, g: parsed_font.g, r: parsed_font.r }),
  }
}
