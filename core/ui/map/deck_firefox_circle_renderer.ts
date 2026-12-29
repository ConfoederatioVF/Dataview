/**
 * Analytical Signed Distance Field (SDF) circle and ring font renderer for Deck.gl `TextLayer`
 * on Firefox (`stadester-cities-ff-*` and `stadester-selected-ring-ff-*`).
 *
 * Eliminates the cross-browser city circle sizing mismatch caused by rasterising Unicode `'●'`/`'○'`
 * glyphs via system fonts (e.g. `Segoe UI Symbol` on Windows renders `'●'` at only ~72,5% of its
 * em-square and shifts the glyph off-centre by ~6,3% of diameter, while macOS/Linux fallback fonts
 * have different glyph-to-em ratios altogether).
 *
 * By generating mathematically exact SDF bitmaps whose 50% iso-contour (`191,25/255 = 0,75`, matching
 * Deck.gl `MultiIconLayer` `DEFAULT_BUFFER = 192/256`) lies at radius `fontSize/2` and whose ascent,
 * descent, advance, and padding are symmetric around `(0, 0)`, Firefox renders city circles at an exact
 * 1:1 diameter ratio and 0,0 px centroid offset relative to Chrome's `ScatterplotLayer`.
 *
 * @module core/ui/map/deck_firefox_circle_renderer
 */

import type { TextLayerProps } from '@deck.gl/layers'

type DeckFontRenderer = ReturnType<DeckFontRendererFactory>
type DeckFontRendererFactory = NonNullable<TextLayerProps['_getFontRenderer']>
type DeckFontSettings = NonNullable<TextLayerProps['fontSettings']>

let DEFAULT_BUFFER_PX = 14
let DEFAULT_CUTOFF = 0.25
let DEFAULT_FONT_SIZE = 128
let DEFAULT_RING_HALF_STROKE_RATIO = 5.5/128
let DEFAULT_SDF_RADIUS = 8
let DEFAULT_SMOOTHING = 0.1

export let FIREFOX_CIRCLE_CHARSET: string[] = ['●', '○']
export let FIREFOX_CIRCLE_FONT_FAMILY = 'dataview-sdf-circle-v1'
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
 * for either a filled circle (`'●'`) or a centred stroked ring (`'○'`).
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
  let buffer = arg2_buffer
  let char = arg0_char
  let cutoff = arg4_cutoff
  let font_size = arg1_font_size
  let sdf_radius = arg3_sdf_radius

  //Declare local instance variables
  let base_alpha = 255*(1 - cutoff)
  let circle_r = font_size*0.5
  let half_stroke = Math.max(2.0, font_size*DEFAULT_RING_HALF_STROKE_RATIO)
  let is_ring = char === '○'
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
 * SDF circles (`'●'`) and rings (`'○'`) for Firefox settlement markers and selection rings.
 *
 * @param {Parameters<DeckFontRendererFactory>[0]} arg0_settings
 *
 * @returns {DeckFontRenderer}
 */
export function getFirefoxCircleFontRenderer (
  arg0_settings: Parameters<DeckFontRendererFactory>[0]
): DeckFontRenderer {
  //Convert from parameters
  let buffer = (Number.isFinite(arg0_settings?.buffer) && arg0_settings.buffer > 0)
    ? Math.max(4, Math.round(arg0_settings.buffer))
    : DEFAULT_BUFFER_PX
  let cutoff = (Number.isFinite(arg0_settings?.cutoff) && arg0_settings.cutoff > 0 && arg0_settings.cutoff < 1)
    ? arg0_settings.cutoff
    : DEFAULT_CUTOFF
  let font_size = (Number.isFinite(arg0_settings?.fontSize) && arg0_settings.fontSize > 0)
    ? Math.round(arg0_settings.fontSize)
    : DEFAULT_FONT_SIZE
  let sdf_radius = (Number.isFinite(arg0_settings?.radius) && arg0_settings.radius > 0)
    ? arg0_settings.radius
    : DEFAULT_SDF_RADIUS

  //Declare local instance variables
  let half_size = font_size*0.5
  let renderer: DeckFontRenderer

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
