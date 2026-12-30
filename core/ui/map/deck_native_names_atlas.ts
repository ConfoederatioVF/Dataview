/**
 * Unified whole-string HiDPI Canvas 2D sprite atlas for Deck.gl IconLayer native-name rendering.
 *
 * Eliminates Deck.gl TinySDF per-glyph halo overlap rings and broken italic kerning:
 * 1. Measures and shapes each complete label string once via native browser typography.
 * 2. Renders an opaque whole-string external stroke + fill silhouette onto a scratch canvas,
 *    then composites it ONCE at the target halo opacity so adjacent letters never double-darken.
 * 3. Draws crisp antialiased italic fill text strictly on top with zero internal glyph thinning.
 * 4. Publishes a fresh immutable `HTMLCanvasElement` snapshot whenever `atlas_version` advances
 *    so Deck.gl's async prop diffing never skips GPU texture uploads across multi-render bursts.
 *
 * @module core/ui/map/deck_native_names_atlas
 */

export interface NativeLabelSpriteRequest {
  fontSizePx: number
  haloAlpha: number
  haloRgb: [number, number, number]
  shortName: string
  textAlpha?: number
  textRgb: [number, number, number]
}

export interface NativeLabelSpriteEntry {
  anchorX: number
  anchorY: number
  cssHeight: number
  cssWidth: number
  height: number
  key: string
  mask: boolean
  width: number
  x: number
  y: number
}

export interface NativeLabelAtlasSnapshot {
  canvas: HTMLCanvasElement
  mapping: Record<string, NativeLabelSpriteEntry>
  version: number
}

let ATLAS_DPR = 2
let ATLAS_INITIAL_H = 1024
let ATLAS_INITIAL_W = 2048
let ATLAS_MAX_H = 4096
let ATLAS_MAX_W = 4096
let ATLAS_PAD_PX = 4
let HALO_OUTER_PX = 2.0
let MAX_SPRITE_ENTRIES = 3000

let atlas_ctx_master: CanvasRenderingContext2D | null = null
let atlas_mapping: Record<string, NativeLabelSpriteEntry> = {}
let atlas_master_canvas: HTMLCanvasElement | null = null
let atlas_row_h = 0
let atlas_version = 0
let atlas_width = ATLAS_INITIAL_W
let atlas_x = ATLAS_PAD_PX
let atlas_y = ATLAS_PAD_PX
let last_published_canvas: HTMLCanvasElement | null = null
let last_published_mapping: Record<string, NativeLabelSpriteEntry> = {}
let last_published_version = -1
let pending_font_loads: Set<string> = new Set()
let scratch_canvas: HTMLCanvasElement | null = null
let scratch_ctx: CanvasRenderingContext2D | null = null
let sprite_count = 0


/**
 * Ensures the master and scratch offscreen canvases exist and are sized cleanly.
 *
 * @returns {boolean}
 */
function ensureAtlasCanvases (): boolean {
  //Guard clauses
  if (typeof document === 'undefined')
    return false

  //Function body
  if (!atlas_master_canvas) {
    atlas_width = ATLAS_INITIAL_W
    atlas_master_canvas = document.createElement('canvas')
    atlas_master_canvas.width = atlas_width
    atlas_master_canvas.height = ATLAS_INITIAL_H
    atlas_ctx_master = atlas_master_canvas.getContext('2d')
    if (atlas_ctx_master)
      atlas_ctx_master.clearRect(0, 0, atlas_width, ATLAS_INITIAL_H)
  }

  if (!scratch_canvas) {
    scratch_canvas = document.createElement('canvas')
    scratch_canvas.width = 512
    scratch_canvas.height = 96
    scratch_ctx = scratch_canvas.getContext('2d')
  }

  //Return statement
  return Boolean(atlas_master_canvas && atlas_ctx_master && scratch_canvas && scratch_ctx)
}


/**
 * Ensures all labels for the current frame exist in the unified HiDPI sprite atlas and returns
 * an immutable Deck.gl `IconLayer` snapshot whose `canvas` reference is freshly allocated strictly
 * when `atlas_version` advances (zero GPU re-upload on steady pan/zoom frames, and zero stale-texture
 * ABA collisions across rapid multi-render bursts).
 *
 * @param {NativeLabelSpriteRequest[]} arg0_items
 * @param {boolean} arg1_font_ready
 *
 * @returns {{ entries: (NativeLabelSpriteEntry | null)[]; snapshot: NativeLabelAtlasSnapshot } | null}
 */
export function ensureNativeLabelAtlasForItems (
  arg0_items: NativeLabelSpriteRequest[],
  arg1_font_ready: boolean
): { entries: (NativeLabelSpriteEntry | null)[]; snapshot: NativeLabelAtlasSnapshot } | null {
  //Convert from parameters
  let font_ready = arg1_font_ready
  let items = arg0_items

  //Guard clauses
  if (!ensureAtlasCanvases() || !atlas_master_canvas)
    return null

  //Declare local instance variables
  let entries: (NativeLabelSpriteEntry | null)[] = new Array(items.length).fill(null)
  let overflowed = false

  //Function body
  for (let i = 0; i < items.length; i++) {
    let req = items[i]
    if (!req || !req.shortName)
      continue
    let packed = packLabelSprite(req, font_ready)
    if (!packed) {
      overflowed = true
      break
    }
    entries[i] = packed
  }

  if (overflowed) {
    let repackFrame = function (arg0_target_width: number): boolean {
      let had_overflow = false
      resetAtlas(arg0_target_width)
      entries.fill(null)
      for (let i = 0; i < items.length; i++) {
        let req = items[i]
        if (!req || !req.shortName)
          continue
        let packed = packLabelSprite(req, font_ready)
        if (!packed)
          had_overflow = true
        else
          entries[i] = packed
      }

      //Return statement
      return had_overflow
    }

    let still_overflowed = repackFrame(ATLAS_INITIAL_W)
    if (still_overflowed && ATLAS_MAX_W > ATLAS_INITIAL_W)
      repackFrame(ATLAS_MAX_W)
  }

  if (last_published_version !== atlas_version || !last_published_canvas) {
    let pub = document.createElement('canvas')
    pub.width = atlas_master_canvas.width
    pub.height = atlas_master_canvas.height
    let pub_ctx = pub.getContext('2d')
    if (pub_ctx) {
      pub_ctx.clearRect(0, 0, pub.width, pub.height)
      pub_ctx.drawImage(atlas_master_canvas, 0, 0)
    }
    last_published_canvas = pub
    last_published_mapping = { ...atlas_mapping }
    last_published_version = atlas_version
  }

  //Return statement
  return {
    entries,
    snapshot: {
      canvas: last_published_canvas,
      mapping: last_published_mapping,
      version: last_published_version,
    },
  }
}


/**
 * Grows the master atlas canvas height vertically whilst preserving all existing packed sprites.
 *
 * @param {number} arg0_min_height
 *
 * @returns {boolean}
 */
function growAtlasHeight (arg0_min_height: number): boolean {
  //Convert from parameters
  let min_height = arg0_min_height

  //Guard clauses
  if (!atlas_master_canvas || !atlas_ctx_master)
    return false

  //Declare local instance variables
  let cur_w = atlas_master_canvas.width
  let next_h = atlas_master_canvas.height

  //Function body
  for (; next_h < min_height && next_h < ATLAS_MAX_H; )
    next_h *= 2

  if (next_h < min_height || next_h > ATLAS_MAX_H)
    return false

  let copy_canvas = document.createElement('canvas')
  copy_canvas.width = cur_w
  copy_canvas.height = atlas_master_canvas.height
  let copy_ctx = copy_canvas.getContext('2d')
  if (!copy_ctx)
    return false

  copy_ctx.drawImage(atlas_master_canvas, 0, 0)
  atlas_master_canvas.height = next_h
  atlas_ctx_master.clearRect(0, 0, cur_w, next_h)
  atlas_ctx_master.drawImage(copy_canvas, 0, 0)
  copy_canvas.width = 0
  copy_canvas.height = 0

  //Return statement
  return true
}


/**
 * Verifies via `document.fonts.check` that the requested Karla italic face covering `arg1_text`
 * is genuinely loaded before allowing the sprite to be cached under the final `'1'` key.
 * Prevents Chrome from permanently caching Arial Bold Italic fallback sprites while
 * `karla_italic_latin.woff2` or `karla_italic_latin_ext.woff2` is still loading.
 *
 * @param {string} arg0_font_css
 * @param {string} arg1_text
 * @param {boolean} arg2_font_ready
 *
 * @returns {boolean}
 */
function isItalicLabelFontLoaded (arg0_font_css: string, arg1_text: string, arg2_font_ready: boolean): boolean {
  //Convert from parameters
  let font_css = arg0_font_css
  let font_ready = arg2_font_ready
  let text = arg1_text

  //Guard clauses
  if (!font_ready)
    return false
  if (typeof document === 'undefined' || !document.fonts || typeof document.fonts.check !== 'function')
    return true

  //Function body
  try {
    if (document.fonts.check(font_css, text))
      return true
    if (typeof document.fonts.load === 'function') {
      let has_non_latin1 = /[^\u0000-\u00FF]/.test(text)
      let load_sig = `${font_css}|${has_non_latin1 ? text : 'latin'}`
      if (!pending_font_loads.has(load_sig)) {
        if (pending_font_loads.size >= 512)
          pending_font_loads.clear()
        pending_font_loads.add(load_sig)
        document.fonts.load(font_css, text).catch(() => {})
      }
    }
    return false
  } catch {
    return font_ready
  }
}


/**
 * Packs a single whole-string italic label with a unified 2,0 px external halo into the HiDPI sprite atlas.
 * Returns `null` without mutating packing state if the atlas is full so the caller can perform
 * a single clean reset and repack pass.
 *
 * @param {NativeLabelSpriteRequest} arg0_req
 * @param {boolean} arg1_font_ready
 *
 * @returns {NativeLabelSpriteEntry | null}
 */
function packLabelSprite (
  arg0_req: NativeLabelSpriteRequest,
  arg1_font_ready: boolean
): NativeLabelSpriteEntry | null {
  //Convert from parameters
  let font_ready = arg1_font_ready
  let req = arg0_req

  //Guard clauses
  if (!ensureAtlasCanvases() || !atlas_master_canvas || !atlas_ctx_master || !scratch_canvas || !scratch_ctx)
    return null
  if (!req.shortName)
    return null

  //Declare local instance variables
  let atlas_w = atlas_master_canvas.width
  let dpr = ATLAS_DPR
  let font_size_px = Math.max(5, Math.round(req.fontSizePx*2)/2)
  let halo_a = Math.max(0, Math.min(1, req.haloAlpha))
  let halo_b = Math.max(0, Math.min(255, Math.round(req.haloRgb[2])))
  let halo_g = Math.max(0, Math.min(255, Math.round(req.haloRgb[1])))
  let halo_r = Math.max(0, Math.min(255, Math.round(req.haloRgb[0])))
  let scaled_font_px = font_size_px*dpr
  let text = req.shortName
  let text_a = Math.max(0, Math.min(1, req.textAlpha !== undefined ? req.textAlpha : 0.97))
  let text_b = Math.max(0, Math.min(255, Math.round(req.textRgb[2])))
  let text_g = Math.max(0, Math.min(255, Math.round(req.textRgb[1])))
  let text_r = Math.max(0, Math.min(255, Math.round(req.textRgb[0])))
  let check_font_css = `italic 600 ${scaled_font_px}px "Karla"`
  let effective_font_ready = isItalicLabelFontLoaded(check_font_css, text, font_ready)
  let font_family = effective_font_ready ? '"Karla", sans-serif' : '"Karla", Arial, sans-serif'
  let key = (
    `${effective_font_ready ? '1' : '0'}|${font_size_px.toFixed(1)}|` +
    `${halo_r},${halo_g},${halo_b},${Math.round(halo_a*100)}|` +
    `${text_r},${text_g},${text_b},${Math.round(text_a*100)}|${text}`
  )
  let existing = atlas_mapping[key]

  if (existing)
    return existing
  if (sprite_count >= MAX_SPRITE_ENTRIES)
    return null

  //Function body
  let font_css = `italic 600 ${scaled_font_px}px ${font_family}`
  scratch_ctx.font = font_css
  let metrics = scratch_ctx.measureText(text)

  let halo_px_scaled = HALO_OUTER_PX*dpr
  //Extra horizontal pad accounts for italic overhang on leading/trailing glyphs (e.g. `T`, `f`, `y`, `c`)
  let pad_x = Math.ceil(halo_px_scaled + 4*dpr)
  let pad_y = Math.ceil(halo_px_scaled + 3*dpr)

  let left_ext = Number.isFinite(metrics.actualBoundingBoxLeft) ? Math.max(0, metrics.actualBoundingBoxLeft) : 0
  let right_ext = Number.isFinite(metrics.actualBoundingBoxRight) ? Math.max(metrics.width, metrics.actualBoundingBoxRight) : metrics.width
  let ascent = Number.isFinite(metrics.actualBoundingBoxAscent) && metrics.actualBoundingBoxAscent > 0
    ? metrics.actualBoundingBoxAscent
    : scaled_font_px*0.82
  let descent = Number.isFinite(metrics.actualBoundingBoxDescent) && metrics.actualBoundingBoxDescent > 0
    ? metrics.actualBoundingBoxDescent
    : scaled_font_px*0.28

  let raw_sprite_w = Math.min(atlas_w - ATLAS_PAD_PX*2, Math.max(16, Math.ceil(left_ext + right_ext + pad_x*2)))
  let raw_sprite_h = Math.max(16, Math.ceil(ascent + descent + pad_y*2))
  let sprite_w = Math.min(atlas_w - ATLAS_PAD_PX*2, Math.ceil(raw_sprite_w/dpr)*dpr)
  let sprite_h = Math.ceil(raw_sprite_h/dpr)*dpr

  let dest_x = atlas_x
  let dest_y = atlas_y
  let next_row_h = atlas_row_h

  if (dest_x + sprite_w + ATLAS_PAD_PX > atlas_w) {
    dest_x = ATLAS_PAD_PX
    dest_y += next_row_h + ATLAS_PAD_PX
    next_row_h = 0
  }

  if (dest_y + sprite_h + ATLAS_PAD_PX > atlas_master_canvas.height) {
    if (!growAtlasHeight(dest_y + sprite_h + ATLAS_PAD_PX))
      return null
  }

  //Ensure scratch canvas fits this sprite cleanly
  if (scratch_canvas.width < sprite_w)
    scratch_canvas.width = Math.max(sprite_w, scratch_canvas.width*2)
  if (scratch_canvas.height < sprite_h)
    scratch_canvas.height = Math.max(sprite_h, scratch_canvas.height*2)

  let draw_x = Math.round(pad_x + left_ext)
  let draw_y = Math.round(pad_y + ascent)

  atlas_ctx_master.save()
  atlas_ctx_master.beginPath()
  atlas_ctx_master.rect(dest_x, dest_y, sprite_w, sprite_h)
  atlas_ctx_master.clip()
  atlas_ctx_master.clearRect(dest_x, dest_y, sprite_w, sprite_h)

  //Pass 1: Render ONE unified opaque silhouette onto scratch canvas (stroke + fill at alpha=1.0),
  //then composite ONCE onto the atlas at halo opacity -> ZERO inter-glyph dark overlap rings
  if (halo_a > 0.004) {
    let halo_solid_css = `rgb(${halo_r}, ${halo_g}, ${halo_b})`
    scratch_ctx.clearRect(0, 0, sprite_w, sprite_h)
    scratch_ctx.font = font_css
    scratch_ctx.textAlign = 'left'
    scratch_ctx.textBaseline = 'alphabetic'
    scratch_ctx.lineJoin = 'round'
    scratch_ctx.lineCap = 'round'
    scratch_ctx.miterLimit = 2
    scratch_ctx.lineWidth = HALO_OUTER_PX*2*dpr
    scratch_ctx.strokeStyle = halo_solid_css
    scratch_ctx.fillStyle = halo_solid_css
    scratch_ctx.strokeText(text, draw_x, draw_y)
    scratch_ctx.fillText(text, draw_x, draw_y)

    atlas_ctx_master.globalAlpha = halo_a
    atlas_ctx_master.drawImage(scratch_canvas, 0, 0, sprite_w, sprite_h, dest_x, dest_y, sprite_w, sprite_h)
  }

  //Pass 2: Crisp antialiased italic fill strictly on top at full opacity (untainted glyph interiors)
  atlas_ctx_master.globalAlpha = 1.0
  atlas_ctx_master.font = font_css
  atlas_ctx_master.textAlign = 'left'
  atlas_ctx_master.textBaseline = 'alphabetic'
  atlas_ctx_master.fillStyle = `rgba(${text_r}, ${text_g}, ${text_b}, ${text_a.toFixed(3)})`
  atlas_ctx_master.fillText(text, dest_x + draw_x, dest_y + draw_y)
  atlas_ctx_master.restore()

  let entry: NativeLabelSpriteEntry = {
    anchorX: sprite_w*0.5,
    anchorY: sprite_h*0.5,
    cssHeight: sprite_h/dpr,
    cssWidth: sprite_w/dpr,
    height: sprite_h,
    key,
    mask: false,
    width: sprite_w,
    x: dest_x,
    y: dest_y,
  }

  atlas_mapping[key] = entry
  atlas_x = dest_x + sprite_w + ATLAS_PAD_PX
  atlas_y = dest_y
  atlas_row_h = Math.max(next_row_h, sprite_h)
  sprite_count++
  atlas_version++

  //Return statement
  return entry
}


/**
 * Resets the sprite atlas cleanly to the requested width and initial height,
 * advancing `atlas_version` so a fresh immutable canvas snapshot is always published.
 *
 * @param {number} [arg0_width]
 *
 * @returns {void}
 */
function resetAtlas (arg0_width?: number): void {
  //Convert from parameters
  let target_w = arg0_width || ATLAS_INITIAL_W

  //Function body
  atlas_mapping = {}
  atlas_row_h = 0
  atlas_version++
  atlas_width = target_w
  atlas_x = ATLAS_PAD_PX
  atlas_y = ATLAS_PAD_PX
  sprite_count = 0
  if (atlas_master_canvas && atlas_ctx_master) {
    atlas_master_canvas.width = target_w
    atlas_master_canvas.height = ATLAS_INITIAL_H
    atlas_ctx_master.clearRect(0, 0, target_w, ATLAS_INITIAL_H)
  }
}
