/**
 * Custom Deck.gl `TextLayer` font renderer fixing Chromium's left-overhang glyph clipping
 * (e.g. lowercase `j`, `ĵ`, `ǰ`, `y`) caused by Deck.gl's `FontAtlasManager` subtracting
 * `actualBoundingBoxLeft` from `actualBoundingBoxRight` instead of adding left overhang.
 *
 * Renders each character onto a reusable offscreen scratch canvas with explicit left/right/vertical
 * antialiasing margins and returns `{ data, left, top }` so Deck.gl preserves subpixel typographic
 * positioning without slicing overhanging stems, dots, or descender hooks.
 *
 * @module core/ui/map/deck_text_font_renderer
 */

import type { TextLayerProps } from '@deck.gl/layers'

type DeckFontSettings = NonNullable<TextLayerProps['fontSettings']>
type DeckFontRendererFactory = NonNullable<TextLayerProps['_getFontRenderer']>
type DeckFontRenderer = ReturnType<DeckFontRendererFactory>

interface CachedGlyphMetrics {
  advance: number
  ascent: number
  descent: number
  is_empty: boolean
  left_pad: number
  width: number
}

let AA_MARGIN_PX = 2
let DEFAULT_ASCENT_RATIO = 0.9
let DEFAULT_DESCENT_RATIO = 0.3

let scratch_canvas: HTMLCanvasElement | null = null
let scratch_ctx: CanvasRenderingContext2D | null = null

export let DECK_TEXT_FONT_SETTINGS: DeckFontSettings = {
  buffer: 16,
  fontSize: 64,
}


/**
 * Ensures the shared offscreen scratch canvas is allocated and large enough for `(arg0_min_w, arg1_min_h)`.
 *
 * @param {number} arg0_min_w
 * @param {number} arg1_min_h
 *
 * @returns {CanvasRenderingContext2D | null}
 */
function ensureScratchContext (arg0_min_w: number, arg1_min_h: number): CanvasRenderingContext2D | null {
  //Convert from parameters
  let min_h = Math.max(64, Math.ceil(arg1_min_h))
  let min_w = Math.max(64, Math.ceil(arg0_min_w))

  //Guard clauses
  if (typeof document === 'undefined')
    return null

  //Function body
  if (!scratch_canvas) {
    scratch_canvas = document.createElement('canvas')
    scratch_canvas.width = Math.max(128, min_w)
    scratch_canvas.height = Math.max(128, min_h)
    scratch_ctx = scratch_canvas.getContext('2d', { willReadFrequently: true })
  } else {
    if (scratch_canvas.width < min_w)
      scratch_canvas.width = Math.max(min_w, scratch_canvas.width*2)
    if (scratch_canvas.height < min_h)
      scratch_canvas.height = Math.max(min_h, scratch_canvas.height*2)
    if (!scratch_ctx)
      scratch_ctx = scratch_canvas.getContext('2d', { willReadFrequently: true })
  }

  //Return statement
  return scratch_ctx
}


/**
 * Applies canonical Deck.gl font rasterisation styling onto `arg0_ctx`.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {string} arg1_font_css
 *
 * @returns {void}
 */
function applyCanvasFontStyle (arg0_ctx: CanvasRenderingContext2D, arg1_font_css: string): void {
  //Convert from parameters
  let ctx = arg0_ctx
  let font_css = arg1_font_css

  //Function body
  ctx.fillStyle = '#000'
  ctx.font = font_css
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
}


/**
 * Deck.gl `TextLayer` `_getFontRenderer` factory preserving negative left side-bearings
 * (`actualBoundingBoxLeft > 0`) such as Karla lowercase `j`, `ĵ`, `ǰ`, and `y` in Chromium.
 *
 * @param {Required<DeckFontSettings>} arg0_settings
 *
 * @returns {DeckFontRenderer}
 */
export function getDeckSafeFontRenderer (arg0_settings: Parameters<DeckFontRendererFactory>[0]): DeckFontRenderer {
  //Convert from parameters
  let buffer = (Number.isFinite(arg0_settings?.buffer) && arg0_settings.buffer > 0)
    ? Math.max(4, Math.round(arg0_settings.buffer))
    : 16
  let font_family = arg0_settings?.fontFamily || 'Karla, sans-serif'
  let font_size = (Number.isFinite(arg0_settings?.fontSize) && arg0_settings.fontSize > 0)
    ? arg0_settings.fontSize
    : 64
  let font_weight = arg0_settings?.fontWeight ?? 600

  //Declare local instance variables
  let font_css = `${font_weight} ${font_size}px ${font_family}`
  let max_left_pad = Math.max(1, buffer - 1)
  let metrics_cache = new Map<string, CachedGlyphMetrics>()

  //Function body
  let measureGlyph = function (arg0_char: string): CachedGlyphMetrics {
    let cached = metrics_cache.get(arg0_char)
    if (cached)
      return cached

    let ctx = ensureScratchContext(font_size*2, font_size*2)
    if (!ctx) {
      let fallback: CachedGlyphMetrics = {
        advance: font_size*0.5,
        ascent: Math.ceil(font_size*DEFAULT_ASCENT_RATIO),
        descent: Math.ceil(font_size*DEFAULT_DESCENT_RATIO),
        is_empty: false,
        left_pad: 0,
        width: Math.max(1, Math.ceil(font_size*0.5)),
      }
      metrics_cache.set(arg0_char, fallback)
      return fallback
    }

    applyCanvasFontStyle(ctx, font_css)
    let m = ctx.measureText(arg0_char)
    let advance = Number.isFinite(m.width) ? m.width : 0
    let has_box = (
      typeof m.actualBoundingBoxRight === 'number' &&
      Number.isFinite(m.actualBoundingBoxRight) &&
      typeof m.actualBoundingBoxLeft === 'number' &&
      Number.isFinite(m.actualBoundingBoxLeft)
    )

    if (!has_box) {
      let legacy: CachedGlyphMetrics = {
        advance,
        ascent: Math.ceil(font_size*DEFAULT_ASCENT_RATIO),
        descent: Math.ceil(font_size*DEFAULT_DESCENT_RATIO),
        is_empty: advance <= 0,
        left_pad: 0,
        width: Math.max(1, Math.ceil(advance)),
      }
      metrics_cache.set(arg0_char, legacy)
      return legacy
    }

    let raw_ascent = Number.isFinite(m.actualBoundingBoxAscent) ? m.actualBoundingBoxAscent : font_size*DEFAULT_ASCENT_RATIO
    let raw_descent = Number.isFinite(m.actualBoundingBoxDescent) ? m.actualBoundingBoxDescent : font_size*DEFAULT_DESCENT_RATIO
    let raw_left = m.actualBoundingBoxLeft
    let raw_right = m.actualBoundingBoxRight
    let is_empty = (
      raw_left <= 0 &&
      raw_right <= 0 &&
      raw_ascent <= 0 &&
      raw_descent <= 0
    )

    if (is_empty) {
      let empty_entry: CachedGlyphMetrics = {
        advance,
        ascent: 1,
        descent: 0,
        is_empty: true,
        left_pad: 0,
        width: 1,
      }
      metrics_cache.set(arg0_char, empty_entry)
      return empty_entry
    }

    let left_pad = raw_left > -AA_MARGIN_PX
      ? Math.min(max_left_pad, Math.max(0, Math.ceil(raw_left) + AA_MARGIN_PX))
      : 0
    let measured_ascent = Math.max(1, Math.max(0, Math.ceil(raw_ascent)) + AA_MARGIN_PX)
    let measured_descent = Math.max(0, Math.max(0, Math.ceil(raw_descent)) + AA_MARGIN_PX)
    let measured_width = Math.max(1, Math.max(0, Math.ceil(raw_right)) + AA_MARGIN_PX)

    let entry: CachedGlyphMetrics = {
      advance,
      ascent: measured_ascent,
      descent: measured_descent,
      is_empty: false,
      left_pad,
      width: measured_width,
    }
    metrics_cache.set(arg0_char, entry)
    return entry
  }

  let renderer: DeckFontRenderer = {
    draw: function (arg0_char: string) {
      let gm = measureGlyph(arg0_char)
      if (gm.is_empty)
        return { data: new ImageData(1, 1), left: 0, top: 0 }

      let draw_h = Math.max(1, gm.ascent + gm.descent)
      let draw_w = Math.max(1, gm.left_pad + gm.width)
      let ctx = ensureScratchContext(draw_w, draw_h)
      if (!ctx)
        return { data: new ImageData(draw_w, draw_h), left: gm.left_pad, top: 0 }

      ctx.clearRect(0, 0, draw_w, draw_h)
      applyCanvasFontStyle(ctx, font_css)
      ctx.fillText(arg0_char, gm.left_pad, gm.ascent)
      let img_data = ctx.getImageData(0, 0, draw_w, draw_h)

      return {
        data: img_data,
        left: gm.left_pad,
        top: 0,
      }
    },
    measure: function (arg0_char?: string) {
      if (arg0_char === undefined) {
        let ctx = ensureScratchContext(font_size*2, font_size*2)
        if (ctx) {
          applyCanvasFontStyle(ctx, font_css)
          let fm = ctx.measureText('A')
          if (fm.fontBoundingBoxAscent) {
            return {
              advance: 0,
              ascent: Math.ceil(fm.fontBoundingBoxAscent),
              descent: Math.ceil(fm.fontBoundingBoxDescent),
              width: 0,
            }
          }
        }
        return {
          advance: 0,
          ascent: Math.ceil(font_size*DEFAULT_ASCENT_RATIO),
          descent: Math.ceil(font_size*DEFAULT_DESCENT_RATIO),
          width: 0,
        }
      }

      let gm = measureGlyph(arg0_char)
      return {
        advance: gm.advance,
        ascent: gm.ascent,
        descent: gm.descent,
        width: gm.width,
      }
    },
  }

  //Return statement
  return renderer
}
