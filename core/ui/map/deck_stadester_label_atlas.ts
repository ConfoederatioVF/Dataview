/**
 * Unified whole-string HiDPI Canvas 2D sprite atlas for Deck.gl IconLayer rendering of
 * Stadestér settlement labels and Atlas national labels with 2px external halos.
 *
 * Matches the native-names sprite atlas architecture (`deck_native_names_atlas.ts`) while
 * preserving per-label coloured text (e.g. polity/constant capital colours) and optional
 * capital underlines:
 * 1. Measures and shapes each complete label string once via native browser Karla typography.
 * 2. Renders an opaque whole-string 2,0 px external stroke + fill silhouette (and underline halo
 *    where enabled) onto a scratch canvas, then composites it ONCE at the target halo opacity so
 *    adjacent glyphs and underlines never double-darken.
 * 3. Draws crisp antialiased coloured fill text (and coloured underline) strictly on top with
 *    zero internal glyph thinning.
 *
 * @module core/ui/map/deck_stadester_label_atlas
 */

export interface StadesterLabelSpriteRequest {
  fontSizePx: number
  haloAlpha: number
  haloRgb: [number, number, number]
  text: string
  textAlpha: number
  textRgb: [number, number, number]
  underline?: boolean
  underlineAlpha?: number
  underlineRgb?: [number, number, number]
}

export interface StadesterLabelSpriteEntry {
  anchorX: number
  anchorY: number
  cssHeight: number
  cssWidth: number
  height: number
  key: string
  mask: boolean
  padXCss: number
  textHalfHeightCss: number
  width: number
  x: number
  y: number
}

export interface StadesterLabelAtlasSnapshot {
  canvas: HTMLCanvasElement
  mapping: Record<string, StadesterLabelSpriteEntry>
  version: number
}

interface LabelAtlasState {
  atlas_canvas_a: HTMLCanvasElement | null
  atlas_canvas_b: HTMLCanvasElement | null
  atlas_ctx_master: CanvasRenderingContext2D | null
  atlas_mapping: Record<string, StadesterLabelSpriteEntry>
  atlas_master_canvas: HTMLCanvasElement | null
  atlas_publish_slot: number
  atlas_reset_count: number
  atlas_row_h: number
  atlas_version: number
  atlas_x: number
  atlas_y: number
  last_published_canvas: HTMLCanvasElement | null
  last_published_mapping: Record<string, StadesterLabelSpriteEntry>
  last_published_version: number
  scratch_canvas: HTMLCanvasElement | null
  scratch_ctx: CanvasRenderingContext2D | null
  sprite_count: number
}

let ATLAS_DPR = 2
let ATLAS_INITIAL_H = 1024
let ATLAS_MAX_H = 4096
let ATLAS_PAD_PX = 4
let ATLAS_WIDTH = 2048
let HALO_OUTER_PX = 2.0
let MAX_SPRITE_ENTRIES = 3000

export let STADESTER_HALO_OUTER_PX = HALO_OUTER_PX

let atlas_states_by_ns = new Map<string, LabelAtlasState>()
let pending_label_font_loads: Set<string> = new Set()


/**
 * Verifies via `document.fonts.check` that the requested Karla face covering `arg1_text` is
 * genuinely loaded before caching the sprite under the final `'1'` key.
 *
 * @param {string} arg0_font_css
 * @param {string} arg1_text
 * @param {boolean} arg2_font_ready
 *
 * @returns {boolean}
 */
function isRegularLabelFontLoaded (arg0_font_css: string, arg1_text: string, arg2_font_ready: boolean): boolean {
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
      if (!pending_label_font_loads.has(load_sig)) {
        if (pending_label_font_loads.size >= 512)
          pending_label_font_loads.clear()
        pending_label_font_loads.add(load_sig)
        document.fonts.load(font_css, text).catch(() => {})
      }
    }
    return false
  } catch {
    return font_ready
  }
}


/**
 * Returns or initialises an isolated sprite atlas state for a given layer namespace
 * (e.g. `'stadester'` vs `'national'`) so sibling Deck.gl IconLayers never contend over canvas slots.
 *
 * @param {string} [arg0_namespace='stadester']
 *
 * @returns {LabelAtlasState}
 */
function getAtlasState (arg0_namespace?: string): LabelAtlasState {
  //Convert from parameters
  let ns = arg0_namespace || 'stadester'

  //Declare local instance variables
  let existing = atlas_states_by_ns.get(ns)

  //Guard clauses
  if (existing)
    return existing

  //Function body
  let next: LabelAtlasState = {
    atlas_canvas_a: null,
    atlas_canvas_b: null,
    atlas_ctx_master: null,
    atlas_mapping: {},
    atlas_master_canvas: null,
    atlas_publish_slot: 0,
    atlas_reset_count: 0,
    atlas_row_h: 0,
    atlas_version: 0,
    atlas_x: ATLAS_PAD_PX,
    atlas_y: ATLAS_PAD_PX,
    last_published_canvas: null,
    last_published_mapping: {},
    last_published_version: -1,
    scratch_canvas: null,
    scratch_ctx: null,
    sprite_count: 0,
  }
  atlas_states_by_ns.set(ns, next)

  //Return statement
  return next
}


/**
 * Ensures the master and scratch offscreen canvases exist and are sized cleanly for `arg0_state`.
 *
 * @param {LabelAtlasState} arg0_state
 *
 * @returns {boolean}
 */
function ensureAtlasCanvases (arg0_state: LabelAtlasState): boolean {
  //Convert from parameters
  let st = arg0_state

  //Guard clauses
  if (typeof document === 'undefined')
    return false

  //Function body
  if (!st.atlas_master_canvas) {
    st.atlas_master_canvas = document.createElement('canvas')
    st.atlas_master_canvas.width = ATLAS_WIDTH
    st.atlas_master_canvas.height = ATLAS_INITIAL_H
    st.atlas_ctx_master = st.atlas_master_canvas.getContext('2d')
    if (st.atlas_ctx_master)
      st.atlas_ctx_master.clearRect(0, 0, ATLAS_WIDTH, ATLAS_INITIAL_H)
  }

  if (!st.scratch_canvas) {
    st.scratch_canvas = document.createElement('canvas')
    st.scratch_canvas.width = 512
    st.scratch_canvas.height = 96
    st.scratch_ctx = st.scratch_canvas.getContext('2d')
  }

  //Return statement
  return Boolean(st.atlas_master_canvas && st.atlas_ctx_master && st.scratch_canvas && st.scratch_ctx)
}


/**
 * Grows the master atlas canvas height vertically whilst preserving all existing packed sprites.
 *
 * @param {LabelAtlasState} arg0_state
 * @param {number} arg1_min_height
 *
 * @returns {boolean}
 */
function growAtlasHeight (arg0_state: LabelAtlasState, arg1_min_height: number): boolean {
  //Convert from parameters
  let min_height = arg1_min_height
  let st = arg0_state

  //Guard clauses
  if (!st.atlas_master_canvas || !st.atlas_ctx_master)
    return false

  //Declare local instance variables
  let next_h = st.atlas_master_canvas.height

  //Function body
  for (; next_h < min_height && next_h < ATLAS_MAX_H; )
    next_h *= 2

  if (next_h < min_height || next_h > ATLAS_MAX_H)
    return false

  let copy_canvas = document.createElement('canvas')
  copy_canvas.width = ATLAS_WIDTH
  copy_canvas.height = st.atlas_master_canvas.height
  let copy_ctx = copy_canvas.getContext('2d')
  if (!copy_ctx)
    return false

  copy_ctx.drawImage(st.atlas_master_canvas, 0, 0)
  st.atlas_master_canvas.height = next_h
  st.atlas_ctx_master.clearRect(0, 0, ATLAS_WIDTH, next_h)
  st.atlas_ctx_master.drawImage(copy_canvas, 0, 0)
  copy_canvas.width = 0
  copy_canvas.height = 0

  //Return statement
  return true
}


/**
 * Packs a single whole-string settlement/national label with a unified 2,0 px external halo
 * and preserved RGB text/underline colour into `arg0_state`'s HiDPI sprite atlas.
 *
 * @param {LabelAtlasState} arg0_state
 * @param {StadesterLabelSpriteRequest} arg1_req
 * @param {boolean} arg2_font_ready
 *
 * @returns {StadesterLabelSpriteEntry | null}
 */
function packStadesterLabelSprite (
  arg0_state: LabelAtlasState,
  arg1_req: StadesterLabelSpriteRequest,
  arg2_font_ready: boolean
): StadesterLabelSpriteEntry | null {
  //Convert from parameters
  let font_ready = arg2_font_ready
  let req = arg1_req
  let st = arg0_state

  //Guard clauses
  if (!ensureAtlasCanvases(st) || !st.atlas_master_canvas || !st.atlas_ctx_master || !st.scratch_canvas || !st.scratch_ctx)
    return null
  if (!req.text)
    return null

  //Declare local instance variables
  let atlas_ctx_master = st.atlas_ctx_master
  let atlas_master_canvas = st.atlas_master_canvas
  let dpr = ATLAS_DPR
  let font_size_px = Math.max(5, Math.round(req.fontSizePx*2)/2)
  let halo_a = Math.max(0, Math.min(1, req.haloAlpha))
  let halo_b = Math.max(0, Math.min(255, Math.round(req.haloRgb[2])))
  let halo_g = Math.max(0, Math.min(255, Math.round(req.haloRgb[1])))
  let halo_r = Math.max(0, Math.min(255, Math.round(req.haloRgb[0])))
  let scaled_font_px = font_size_px*dpr
  let scratch_canvas = st.scratch_canvas
  let scratch_ctx = st.scratch_ctx
  let text = req.text
  let text_a = Math.max(0, Math.min(1, req.textAlpha))
  let text_b = Math.max(0, Math.min(255, Math.round(req.textRgb[2])))
  let text_g = Math.max(0, Math.min(255, Math.round(req.textRgb[1])))
  let text_r = Math.max(0, Math.min(255, Math.round(req.textRgb[0])))
  let ul_a = req.underline ? Math.max(0, Math.min(1, req.underlineAlpha ?? text_a)) : 0
  let ul_b = req.underline ? Math.max(0, Math.min(255, Math.round((req.underlineRgb ?? req.textRgb)[2]))) : 0
  let ul_g = req.underline ? Math.max(0, Math.min(255, Math.round((req.underlineRgb ?? req.textRgb)[1]))) : 0
  let ul_r = req.underline ? Math.max(0, Math.min(255, Math.round((req.underlineRgb ?? req.textRgb)[0]))) : 0
  let underline = Boolean(req.underline && ul_a > 0.004)
  let check_font_css = `600 ${scaled_font_px}px "Karla"`
  let effective_font_ready = isRegularLabelFontLoaded(check_font_css, text, font_ready)
  let font_family = effective_font_ready ? '"Karla", sans-serif' : '"Karla", Arial, sans-serif'

  let key = (
    `${effective_font_ready ? '1' : '0'}|${font_size_px.toFixed(1)}|` +
    `${halo_r},${halo_g},${halo_b},${Math.round(halo_a*100)}|` +
    `${text_r},${text_g},${text_b},${Math.round(text_a*100)}|` +
    `${underline ? `${ul_r},${ul_g},${ul_b},${Math.round(ul_a*100)}` : '0'}|${text}`
  )
  let existing = st.atlas_mapping[key]

  if (existing)
    return existing

  //Function body
  let font_css = `600 ${scaled_font_px}px ${font_family}`
  scratch_ctx.font = font_css
  let metrics = scratch_ctx.measureText(text)
  let cap_metrics = scratch_ctx.measureText('H')
  let cap_height = Number.isFinite(cap_metrics.actualBoundingBoxAscent) && cap_metrics.actualBoundingBoxAscent > 0
    ? cap_metrics.actualBoundingBoxAscent
    : scaled_font_px*0.66

  let halo_px_scaled = HALO_OUTER_PX*dpr
  let pad_x = Math.ceil(halo_px_scaled + 3*dpr)
  let pad_y = Math.ceil(halo_px_scaled + 2*dpr)
  let ul_offset_y = Math.max(1.5*dpr, scaled_font_px*0.14)
  let ul_thickness = Math.max(1*dpr, Math.round(1.15*dpr))

  let left_ext = Number.isFinite(metrics.actualBoundingBoxLeft) ? Math.max(0, metrics.actualBoundingBoxLeft) : 0
  let right_ext = Number.isFinite(metrics.actualBoundingBoxRight) ? Math.max(metrics.width, metrics.actualBoundingBoxRight) : metrics.width
  let ascent = Number.isFinite(metrics.actualBoundingBoxAscent) && metrics.actualBoundingBoxAscent > 0
    ? metrics.actualBoundingBoxAscent
    : scaled_font_px*0.80
  let descent = Number.isFinite(metrics.actualBoundingBoxDescent) && metrics.actualBoundingBoxDescent > 0
    ? metrics.actualBoundingBoxDescent
    : scaled_font_px*0.26

  let text_box_h = ascent + descent
  let bottom_ext = underline ? Math.max(descent, ul_offset_y + ul_thickness) : descent
  let raw_sprite_w = Math.min(ATLAS_WIDTH - ATLAS_PAD_PX*2, Math.max(16, Math.ceil(left_ext + right_ext + pad_x*2)))
  let raw_sprite_h = Math.max(16, Math.ceil(ascent + bottom_ext + pad_y*2))
  let sprite_w = Math.min(ATLAS_WIDTH - ATLAS_PAD_PX*2, Math.ceil(raw_sprite_w/dpr)*dpr)
  let sprite_h = Math.ceil(raw_sprite_h/dpr)*dpr

  if (st.sprite_count >= MAX_SPRITE_ENTRIES)
    resetAtlas(st)

  if (st.atlas_x + sprite_w + ATLAS_PAD_PX > ATLAS_WIDTH) {
    st.atlas_x = ATLAS_PAD_PX
    st.atlas_y += st.atlas_row_h + ATLAS_PAD_PX
    st.atlas_row_h = 0
  }

  if (st.atlas_y + sprite_h + ATLAS_PAD_PX > atlas_master_canvas.height) {
    if (!growAtlasHeight(st, st.atlas_y + sprite_h + ATLAS_PAD_PX))
      resetAtlas(st)
  }

  if (scratch_canvas.width < sprite_w)
    scratch_canvas.width = Math.max(sprite_w, scratch_canvas.width*2)
  if (scratch_canvas.height < sprite_h)
    scratch_canvas.height = Math.max(sprite_h, scratch_canvas.height*2)

  let draw_x = Math.round(pad_x + left_ext)
  let draw_y = Math.round(pad_y + ascent)
  let dest_x = st.atlas_x
  let dest_y = st.atlas_y
  let ul_x = Math.round(pad_x)
  let ul_y = Math.round(draw_y + ul_offset_y)
  let ul_w = Math.max(2, Math.round(left_ext + right_ext))

  atlas_ctx_master.save()
  atlas_ctx_master.clearRect(dest_x, dest_y, sprite_w, sprite_h)

  //Pass 1: Unified opaque 2,0 px external halo silhouette onto scratch canvas, composited ONCE at halo_a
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

    if (underline) {
      scratch_ctx.beginPath()
      scratch_ctx.moveTo(ul_x, ul_y + ul_thickness*0.5)
      scratch_ctx.lineTo(ul_x + ul_w, ul_y + ul_thickness*0.5)
      scratch_ctx.lineWidth = ul_thickness + HALO_OUTER_PX*2*dpr
      scratch_ctx.stroke()
    }

    atlas_ctx_master.globalAlpha = halo_a
    atlas_ctx_master.drawImage(scratch_canvas, 0, 0, sprite_w, sprite_h, dest_x, dest_y, sprite_w, sprite_h)
  }

  //Pass 2: Crisp antialiased coloured fill text strictly on top at full stroke clarity
  atlas_ctx_master.globalAlpha = 1.0
  atlas_ctx_master.font = font_css
  atlas_ctx_master.textAlign = 'left'
  atlas_ctx_master.textBaseline = 'alphabetic'
  atlas_ctx_master.fillStyle = `rgba(${text_r}, ${text_g}, ${text_b}, ${text_a.toFixed(3)})`
  atlas_ctx_master.fillText(text, dest_x + draw_x, dest_y + draw_y)

  if (underline) {
    atlas_ctx_master.fillStyle = `rgba(${ul_r}, ${ul_g}, ${ul_b}, ${ul_a.toFixed(3)})`
    atlas_ctx_master.fillRect(dest_x + ul_x, dest_y + ul_y, ul_w, ul_thickness)
  }

  atlas_ctx_master.restore()

  //Anchor vertically on canonical cap-height midline (`draw_y - cap_height*0.5`) so every label
  //sits dead-centre (`vertical-align: middle`) with its marker regardless of descenders, diacritics, or underlines
  let entry: StadesterLabelSpriteEntry = {
    anchorX: sprite_w*0.5,
    anchorY: draw_y - cap_height*0.5,
    cssHeight: sprite_h/dpr,
    cssWidth: sprite_w/dpr,
    height: sprite_h,
    key,
    mask: false,
    padXCss: pad_x/dpr,
    textHalfHeightCss: (text_box_h*0.5)/dpr,
    width: sprite_w,
    x: dest_x,
    y: dest_y,
  }

  st.atlas_mapping[key] = entry
  st.atlas_x += sprite_w + ATLAS_PAD_PX
  if (sprite_h > st.atlas_row_h)
    st.atlas_row_h = sprite_h
  st.sprite_count++
  st.atlas_version++

  //Return statement
  return entry
}


/**
 * Resets a namespaced sprite atlas when full.
 *
 * @param {LabelAtlasState} arg0_state
 *
 * @returns {void}
 */
function resetAtlas (arg0_state: LabelAtlasState): void {
  //Convert from parameters
  let st = arg0_state

  //Function body
  st.atlas_mapping = {}
  st.atlas_reset_count++
  st.atlas_row_h = 0
  st.atlas_x = ATLAS_PAD_PX
  st.atlas_y = ATLAS_PAD_PX
  st.sprite_count = 0
  if (st.atlas_master_canvas && st.atlas_ctx_master) {
    st.atlas_master_canvas.height = ATLAS_INITIAL_H
    st.atlas_ctx_master.clearRect(0, 0, ATLAS_WIDTH, ATLAS_INITIAL_H)
  }
}


/**
 * Computes the `IconLayer` pixel offset for a sprite so `textAnchor` (`start`/`middle`/`end`)
 * and `alignmentBaseline` (`top`/`center`/`bottom`) align identically with Deck.gl `TextLayer`.
 *
 * @param {[number, number]} arg0_base_offset
 * @param {StadesterLabelSpriteEntry} arg1_sprite
 * @param {string} [arg2_text_anchor='start']
 * @param {string} [arg3_alignment_baseline='center']
 *
 * @returns {[number, number]}
 */
export function computeHaloSpritePixelOffset (
  arg0_base_offset: [number, number],
  arg1_sprite: StadesterLabelSpriteEntry,
  arg2_text_anchor?: string,
  arg3_alignment_baseline?: string
): [number, number] {
  //Convert from parameters
  let alignment_baseline = arg3_alignment_baseline || 'center'
  let base_offset = arg0_base_offset
  let sprite = arg1_sprite
  let text_anchor = arg2_text_anchor || 'start'

  //Declare local instance variables
  let ox = base_offset[0]
  let oy = base_offset[1]

  //Function body
  if (text_anchor === 'start')
    ox += sprite.cssWidth*0.5 - sprite.padXCss
  else if (text_anchor === 'end')
    ox -= sprite.cssWidth*0.5 - sprite.padXCss

  if (alignment_baseline === 'top')
    oy += sprite.textHalfHeightCss
  else if (alignment_baseline === 'bottom')
    oy -= sprite.textHalfHeightCss

  //Return statement
  return [Math.round(ox*2)/2, Math.round(oy*2)/2]
}


/**
 * Ensures every settlement/national label for the current frame exists in the isolated HiDPI
 * 2px halo sprite atlas for `arg2_namespace` and returns a stable Deck.gl `IconLayer` snapshot
 * whose canvas reference flips strictly when new sprites were added.
 *
 * @param {StadesterLabelSpriteRequest[]} arg0_items
 * @param {boolean} arg1_font_ready
 * @param {string} [arg2_namespace='stadester']
 *
 * @returns {{ entries: (StadesterLabelSpriteEntry | null)[]; snapshot: StadesterLabelAtlasSnapshot } | null}
 */
export function ensureStadesterLabelAtlasForItems (
  arg0_items: StadesterLabelSpriteRequest[],
  arg1_font_ready: boolean,
  arg2_namespace?: string
): { entries: (StadesterLabelSpriteEntry | null)[]; snapshot: StadesterLabelAtlasSnapshot } | null {
  //Convert from parameters
  let font_ready = arg1_font_ready
  let items = arg0_items
  let st = getAtlasState(arg2_namespace)

  //Guard clauses
  if (!ensureAtlasCanvases(st) || !st.atlas_master_canvas)
    return null

  //Declare local instance variables
  let entries: (StadesterLabelSpriteEntry | null)[] = new Array(items.length)
  let reset_before = st.atlas_reset_count

  //Function body
  for (let i = 0; i < items.length; i++) {
    entries[i] = packStadesterLabelSprite(st, items[i], font_ready)
    if (st.atlas_reset_count !== reset_before) {
      //Atlas reset mid-frame: repack all current-frame items cleanly into the fresh atlas
      reset_before = st.atlas_reset_count
      for (let x = 0; x < items.length; x++)
        entries[x] = packStadesterLabelSprite(st, items[x], font_ready)
      break
    }
  }

  if (st.last_published_version !== st.atlas_version || !st.last_published_canvas) {
    if (!st.atlas_canvas_a)
      st.atlas_canvas_a = document.createElement('canvas')
    if (!st.atlas_canvas_b)
      st.atlas_canvas_b = document.createElement('canvas')

    st.atlas_publish_slot = 1 - st.atlas_publish_slot
    let pub = st.atlas_publish_slot === 0 ? st.atlas_canvas_a : st.atlas_canvas_b
    pub.width = st.atlas_master_canvas.width
    pub.height = st.atlas_master_canvas.height
    let pub_ctx = pub.getContext('2d')
    if (pub_ctx) {
      pub_ctx.clearRect(0, 0, pub.width, pub.height)
      pub_ctx.drawImage(st.atlas_master_canvas, 0, 0)
    }
    st.last_published_canvas = pub
    st.last_published_mapping = { ...st.atlas_mapping }
    st.last_published_version = st.atlas_version
  }

  //Return statement
  return {
    entries,
    snapshot: {
      canvas: st.last_published_canvas,
      mapping: st.last_published_mapping,
      version: st.atlas_version,
    },
  }
}
