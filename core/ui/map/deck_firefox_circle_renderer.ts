/**
 * Analytical Signed Distance Field (SDF) circle and ring font renderer for Deck.gl `TextLayer`
 * on Firefox (`stadester-cities-ff-*` and `stadester-selected-ring-ff-*`).
 *
 * Eliminates the cross-browser city circle sizing mismatch caused by rasterising Unicode `'●'`/`'○'`
 * glyphs via system fonts (e.g. `Segoe UI Symbol` on Windows renders `'●'` at only ~72,5% of its
 * em-square and shifts the glyph off-centre by ~6,3% of diameter, while macOS/Linux fallback fonts
 * have different glyph-to-em ratios altogether).
 *
 * Generates mathematically exact SDF bitmaps whose 50% iso-contour (`191,25/255 = 0,75`, matching
 * Deck.gl `MultiIconLayer` `DEFAULT_BUFFER = 192/256`) sits at radius `fontSize/2` with symmetric
 * ascent, descent, advance, and padding around `(0, 0)`. Filled circles render at an exact 1:1
 * diameter ratio and 0,0 px centroid offset relative to Chrome's `ScatterplotLayer`, and 7 discrete
 * ring stroke tiers keep outline/halo and selection-ring stroke widths consistent across all city
 * populations from small towns to 130 px megacities inside a single `1024x512` atlas texture.
 *
 * @module core/ui/map/deck_firefox_circle_renderer
 */

import type { TextLayerProps } from '@deck.gl/layers'

type DeckFontRenderer = ReturnType<DeckFontRendererFactory>
type DeckFontRendererFactory = NonNullable<TextLayerProps['_getFontRenderer']>
type DeckFontSettings = NonNullable<TextLayerProps['fontSettings']>

interface FirefoxRingTier {
  glyph: string
  half_stroke_ratio: number
}

let DEFAULT_BUFFER_PX = 24
let DEFAULT_CUTOFF = 0.25
let DEFAULT_FONT_SIZE = 192
let DEFAULT_SDF_RADIUS = 8
let DEFAULT_SMOOTHING = 0.1

//Seven stroke-ratio tiers (step ~1,48x) packing with '●' into a single 4x2 (1024x512) SDF atlas
let FIREFOX_RING_TIERS: FirefoxRingTier[] = [
  { glyph: '○', half_stroke_ratio: 18.0/192 },
  { glyph: '◌', half_stroke_ratio: 12.2/192 },
  { glyph: '◎', half_stroke_ratio: 8.2/192 },
  { glyph: '◯', half_stroke_ratio: 5.6/192 },
  { glyph: '❍', half_stroke_ratio: 3.8/192 },
  { glyph: '◉', half_stroke_ratio: 2.6/192 },
  { glyph: '⊙', half_stroke_ratio: 1.7/192 },
]

let FIREFOX_RING_RATIO_BY_GLYPH = new Map<string, number>()
for (let i = 0; i < FIREFOX_RING_TIERS.length; i++)
  FIREFOX_RING_RATIO_BY_GLYPH.set(FIREFOX_RING_TIERS[i].glyph, FIREFOX_RING_TIERS[i].half_stroke_ratio)

export let FIREFOX_CIRCLE_CHARSET: string[] = [
  '●',
  ...FIREFOX_RING_TIERS.map((arg0_tier) => arg0_tier.glyph),
]
export let FIREFOX_CIRCLE_FONT_FAMILY = 'dataview-sdf-circle-v3'
export let FIREFOX_CIRCLE_FONT_SETTINGS: DeckFontSettings = {
  buffer: DEFAULT_BUFFER_PX,
  cutoff: DEFAULT_CUTOFF,
  fontSize: DEFAULT_FONT_SIZE,
  radius: DEFAULT_SDF_RADIUS,
  sdf: true,
  smoothing: DEFAULT_SMOOTHING,
}


/**
 * Builds an analytical SDF `ImageData` bitmap of dimensions `(font_size + 2*buffer)` square
 * for either a filled circle (`'●'`) or one of the calibrated centred stroked rings.
 *
 * @param {string} arg0_char
 * @param {number} arg1_font_size
 * @param {number} arg2_buffer
 * @param {number} arg3_sdf_radius
 * @param {number} arg4_cutoff
 *
 * @returns {ImageData}
 */
function buildAnalyticalCircleSdfImage (
  arg0_char: string,
  arg1_font_size: number,
  arg2_buffer: number,
  arg3_sdf_radius: number,
  arg4_cutoff: number
): ImageData {
  //Convert from parameters
  let char = arg0_char
  let font_size = arg1_font_size
  let buffer = arg2_buffer
  let sdf_radius = arg3_sdf_radius
  let cutoff = arg4_cutoff

  //Declare local instance variables
  let base_alpha = 255*(1 - cutoff)
  let circle_r = font_size*0.5
  let ring_ratio = FIREFOX_RING_RATIO_BY_GLYPH.get(char)
  let half_stroke = ring_ratio !== undefined ? Math.max(1.5, font_size*ring_ratio) : 0
  let is_ring = ring_ratio !== undefined
  let scale = 255/sdf_radius
  let tex_size = font_size + buffer*2

  let centre = tex_size*0.5
  let image_data = new ImageData(tex_size, tex_size)
  let pixels = image_data.data

  //Function body
  for (let y = 0; y < tex_size; y++) {
    let dy = (y + 0.5) - centre
    let row_off = y*tex_size*4

    for (let x = 0; x < tex_size; x++) {
      let dx = (x + 0.5) - centre
      let dist = Math.hypot(dx, dy)
      let signed_dist = is_ring
        ? Math.abs(dist - circle_r) - half_stroke
        : dist - circle_r
      let encoded = Math.max(0, Math.min(255, Math.round(base_alpha - scale*signed_dist)))

      pixels[row_off + x*4 + 3] = encoded
    }
  }

  //Return statement
  return image_data
}


/**
 * Deck.gl `TextLayer` `_getFontRenderer` factory producing mathematically exact 1:1 analytical
 * SDF circles (`'●'`) and calibrated stroked rings for Firefox settlement markers and selection rings.
 *
 * @param {Parameters<DeckFontRendererFactory>[0]} arg0_settings
 *
 * @returns {DeckFontRenderer}
 */
export function getFirefoxCircleFontRenderer (
  arg0_settings: Parameters<DeckFontRendererFactory>[0]
): DeckFontRenderer {
  //Convert from parameters
  let settings = (arg0_settings) ? arg0_settings : ({} as Parameters<DeckFontRendererFactory>[0])

  //Declare local instance variables
  let buffer = (Number.isFinite(settings.buffer) && settings.buffer > 0)
    ? Math.max(4, Math.round(settings.buffer))
    : DEFAULT_BUFFER_PX
  let cutoff = (Number.isFinite(settings.cutoff) && settings.cutoff > 0 && settings.cutoff < 1)
    ? settings.cutoff
    : DEFAULT_CUTOFF
  let font_size = (Number.isFinite(settings.fontSize) && settings.fontSize > 0)
    ? Math.round(settings.fontSize)
    : DEFAULT_FONT_SIZE
  let half_size = font_size*0.5
  let renderer: DeckFontRenderer
  let sdf_radius = (Number.isFinite(settings.radius) && settings.radius > 0)
    ? settings.radius
    : DEFAULT_SDF_RADIUS

  //Function body
  renderer = {
    draw: function (arg0_char: string) {
      let data = buildAnalyticalCircleSdfImage(arg0_char, font_size, buffer, sdf_radius, cutoff)

      //Return statement
      return {
        data,
        left: buffer,
        top: buffer,
      }
    },
    measure: function (arg0_char?: string) {
      if (arg0_char === undefined) {
        return {
          advance: 0,
          ascent: half_size,
          descent: half_size,
          width: 0,
        }
      }

      //Return statement
      return {
        advance: font_size,
        ascent: half_size,
        descent: half_size,
        width: font_size,
      }
    },
  }

  //Return statement
  return renderer
}


/**
 * Selects the Firefox SDF ring glyph whose stroke-to-diameter ratio best matches Chrome's
 * fixed-pixel `ScatterplotLayer` stroke width (`arg1_line_width_px`) for a circle of radius `arg0_radius_px`,
 * biased slightly upward so thin 1,5 px outlines remain continuous on 1x displays.
 *
 * @param {number} arg0_radius_px
 * @param {number} [arg1_line_width_px=1.5]
 *
 * @returns {string}
 */
export function selectFirefoxRingGlyph (
  arg0_radius_px: number,
  arg1_line_width_px: number = 1.5
): string {
  //Convert from parameters
  let radius_px = (Number.isFinite(arg0_radius_px) && arg0_radius_px > 0) ? arg0_radius_px : 3.25
  let line_width_px = (Number.isFinite(arg1_line_width_px) && arg1_line_width_px > 0) ? arg1_line_width_px : 1.5

  //Declare local instance variables
  let best_glyph = FIREFOX_RING_TIERS[FIREFOX_RING_TIERS.length - 1].glyph
  let min_ratio = (line_width_px*0.95)/(4*radius_px)

  //Function body
  for (let i = FIREFOX_RING_TIERS.length - 1; i >= 0; i--) {
    let tier = FIREFOX_RING_TIERS[i]
    if (tier.half_stroke_ratio >= min_ratio) {
      best_glyph = tier.glyph
      break
    }
  }

  //Return statement
  return best_glyph
}
