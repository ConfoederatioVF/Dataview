/**
 * Unified whole-string HiDPI Canvas 2D sprite atlas for Deck.gl IconLayer rendering of
 * Stadestér settlement labels (single-line and stacked two-line capital/country labels)
 * and Atlas national labels with either 2px external halos or unified background pills.
 *
 * Architectural invariants preventing GPU UV slicing / wrong-city artefacting:
 * 1. Isolated per-channel atlas state (`'stadester-halo'`, `'stadester-stacked-bg'`, `'national-halo'`)
 *    so one Deck.gl layer can never grow or reset another layer's texture mid-frame.
 * 2. Strictly immutable published snapshots: whenever `atlas_version` advances (new sprite,
 *    height growth, or atlas reset), a brand-new `HTMLCanvasElement` and a brand-new shallow-copied
 *    `mapping` object are published. Steady pan/zoom frames reuse the cached snapshot with zero
 *    allocations and zero GPU re-uploads.
 *
 * @module core/ui/map/deck_stadester_label_atlas
 */

export type StadesterLabelAtlasChannel = 'national-halo' | 'stadester-halo' | 'stadester-stacked-bg'

export interface StadesterLabelSpriteRequest {
  backgroundBorderRadius?: number
  backgroundPadX?: number
  backgroundPadY?: number
  backgroundRgba?: [number, number, number, number]
  fontSizePx: number
  haloAlpha: number
  haloRgb: [number, number, number]
  sublabelFontSizePx?: number
  sublabelPlacement?: 'above' | 'below'
  sublabelText?: string
  text: string
  textAlpha: number
  textRgb: [number, number, number]
  underline?: boolean
  underlineAlpha?: number
  underlineRgb?: number[]
}

export interface StadesterLabelSpriteEntry {
  anchorX: number
  anchorY: number
  bottomHalfHeightCss: number
  cssHeight: number
  cssWidth: number
  height: number
  key: string
  mask: boolean
  padXCss: number
  textHalfHeightCss: number
  topHalfHeightCss: number
  width: number
  x: number
  y: number
}

export interface StadesterLabelAtlasSnapshot {
  canvas: HTMLCanvasElement
  mapping: Record<string, StadesterLabelSpriteEntry>
  version: number
}

interface ChannelAtlasState {
  atlas_ctx_master: CanvasRenderingContext2D | null
  atlas_mapping: Record<string, StadesterLabelSpriteEntry>
  atlas_master_canvas: HTMLCanvasElement | null
  atlas_reset_count: number
  atlas_row_h: number
  atlas_version: number
  atlas_x: number
  atlas_y: number
  last_published_snapshot: StadesterLabelAtlasSnapshot | null
  last_published_version: number
  publish_seq: number
  scratch_canvas: HTMLCanvasElement | null
  scratch_ctx: CanvasRenderingContext2D | null
  sprite_count: number
}

let ATLAS_DPR = 2
let ATLAS_INITIAL_H = 1024
let ATLAS_MAX_H = 4096
let ATLAS_PAD_PX = 2
let ATLAS_WIDTH = 2048
let HALO_OUTER_PX = 2.0
let MAX_SPRITE_ENTRIES = 4000

let channel_states = new Map<StadesterLabelAtlasChannel, ChannelAtlasState>()


/**
 * Returns (or creates) the isolated atlas state for `arg0_channel`.
 *
 * @param {StadesterLabelAtlasChannel} arg0_channel
 *
 * @returns {ChannelAtlasState}
 */
function getChannelState (arg0_channel: StadesterLabelAtlasChannel): ChannelAtlasState {
  //Convert from parameters
  let channel = arg0_channel

  //Declare local instance variables
  let existing = channel_states.get(channel)

  //Guard clauses
  if (existing)
    return existing

  //Function body
  let created: ChannelAtlasState = {
    atlas_ctx_master: null,
    atlas_mapping: {},
    atlas_master_canvas: null,
    atlas_reset_count: 0,
    atlas_row_h: 0,
    atlas_version: 0,
    atlas_x: ATLAS_PAD_PX,
    atlas_y: ATLAS_PAD_PX,
    last_published_snapshot: null,
    last_published_version: -1,
    publish_seq: 0,
    scratch_canvas: null,
    scratch_ctx: null,
    sprite_count: 0,
  }
  channel_states.set(channel, created)

  //Return statement
  return created
}


/**
 * Ensures the master and scratch offscreen canvases exist for `arg0_state`.
 *
 * @param {ChannelAtlasState} arg0_state
 *
 * @returns {boolean}
 */
function ensureAtlasCanvases (arg0_state: ChannelAtlasState): boolean {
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
    st.scratch_canvas.height = 128
    st.scratch_ctx = st.scratch_canvas.getContext('2d')
  }

  //Return statement
  return Boolean(st.atlas_master_canvas && st.atlas_ctx_master && st.scratch_canvas && st.scratch_ctx)
}


/**
 * Draws a rounded rectangle path onto `arg0_ctx`.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {number} arg1_x
 * @param {number} arg2_y
 * @param {number} arg3_w
 * @param {number} arg4_h
 * @param {number} arg5_r
 *
 * @returns {void}
 */
function traceRoundedRect (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_x: number,
  arg2_y: number,
  arg3_w: number,
  arg4_h: number,
  arg5_r: number
): void {
  //Convert from parameters
  let ctx = arg0_ctx
  let h = arg4_h
  let r = Math.max(0, Math.min(arg5_r, arg3_w*0.5, arg4_h*0.5))
  let w = arg3_w
  let x = arg1_x
  let y = arg2_y

  //Function body
  ctx.beginPath()
  if (r <= 0.01) {
    ctx.rect(x, y, w, h)
    return
  }
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}


/**
 * Grows the master atlas canvas height vertically whilst preserving all existing packed sprites.
 *
 * @param {ChannelAtlasState} arg0_state
 * @param {number} arg1_min_height
 *
 * @returns {boolean}
 */
function growAtlasHeight (arg0_state: ChannelAtlasState, arg1_min_height: number): boolean {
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
  st.atlas_version++

  //Return statement
  return true
}


/**
 * Resets a channel's sprite atlas when full.
 *
 * @param {ChannelAtlasState} arg0_state
 *
 * @returns {void}
 */
function resetAtlas (arg0_state: ChannelAtlasState): void {
  //Convert from parameters
  let st = arg0_state

  //Function body
  st.atlas_mapping = {}
  st.atlas_reset_count++
  st.atlas_row_h = 0
  st.atlas_version++
  st.atlas_x = ATLAS_PAD_PX
  st.atlas_y = ATLAS_PAD_PX
  st.sprite_count = 0
  if (st.atlas_master_canvas && st.atlas_ctx_master) {
    st.atlas_master_canvas.height = ATLAS_INITIAL_H
    st.atlas_ctx_master.clearRect(0, 0, ATLAS_WIDTH, ATLAS_INITIAL_H)
  }
}


/**
 * Packs a single-line or two-line stacked settlement/national label with either a unified 2,0 px
 * external halo or a unified rounded background pill into the channel's HiDPI sprite atlas.
 *
 * @param {ChannelAtlasState} arg0_state
 * @param {StadesterLabelSpriteRequest} arg1_req
 * @param {boolean} arg2_font_ready
 *
 * @returns {StadesterLabelSpriteEntry | null}
 */
function packStadesterLabelSprite (
  arg0_state: ChannelAtlasState,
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
  let dpr = ATLAS_DPR
  let font_family = font_ready ? 'Karla, sans-serif' : 'Karla, Arial, sans-serif'
  let font_size_px = Math.max(5, Math.round(req.fontSizePx*2)/2)
  let has_bg = Boolean(req.backgroundRgba && req.backgroundRgba.length >= 4)
  let bg_a = has_bg ? Math.max(0, Math.min(255, Math.round(req.backgroundRgba![3]))) : 0
  let bg_b = has_bg ? Math.max(0, Math.min(255, Math.round(req.backgroundRgba![2]))) : 0
  let bg_g = has_bg ? Math.max(0, Math.min(255, Math.round(req.backgroundRgba![1]))) : 0
  let bg_pad_x_css = has_bg ? Math.max(0, req.backgroundPadX ?? 4) : 0
  let bg_pad_y_css = has_bg ? Math.max(0, req.backgroundPadY ?? 2) : 0
  let bg_r = has_bg ? Math.max(0, Math.min(255, Math.round(req.backgroundRgba![0]))) : 0
  let bg_rad_css = has_bg ? Math.max(0, req.backgroundBorderRadius ?? 2) : 0
  let halo_a = has_bg ? 0 : Math.max(0, Math.min(1, req.haloAlpha))
  let halo_b = Math.max(0, Math.min(255, Math.round(req.haloRgb[2])))
  let halo_g = Math.max(0, Math.min(255, Math.round(req.haloRgb[1])))
  let halo_r = Math.max(0, Math.min(255, Math.round(req.haloRgb[0])))
  let sub_text = req.sublabelText ? String(req.sublabelText) : ''
  let sub_font_px = sub_text
    ? Math.max(5, Math.round((req.sublabelFontSizePx ?? font_size_px*0.75)*2)/2)
    : 0
  let sub_place: 'above' | 'below' = req.sublabelPlacement === 'above' ? 'above' : 'below'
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

  let style_key = has_bg
    ? `B:${bg_r},${bg_g},${bg_b},${bg_a},${Math.round(bg_pad_x_css*2)},${Math.round(bg_pad_y_css*2)},${Math.round(bg_rad_css*2)}`
    : `H:${halo_r},${halo_g},${halo_b},${Math.round(halo_a*100)}`
  let sub_key = sub_text ? `|S:${sub_place === 'above' ? 'A' : 'B'}:${sub_font_px.toFixed(1)}:${sub_text}` : ''
  let key = (
    `${font_ready ? '1' : '0'}|${font_size_px.toFixed(1)}|${style_key}|` +
    `${text_r},${text_g},${text_b},${Math.round(text_a*100)}|` +
    `${underline ? `${ul_r},${ul_g},${ul_b},${Math.round(ul_a*100)}` : '0'}|${text}${sub_key}`
  )
  let existing = st.atlas_mapping[key]

  if (existing)
    return existing

  //Function body
  let ctx_s = st.scratch_ctx
  let scaled_font_px = font_size_px*dpr
  let font_css = `600 ${scaled_font_px}px ${font_family}`
  ctx_s.font = font_css
  let m1 = ctx_s.measureText(text)

  let left_ext1 = Number.isFinite(m1.actualBoundingBoxLeft) ? Math.max(0, m1.actualBoundingBoxLeft) : 0
  let right_ext1 = Number.isFinite(m1.actualBoundingBoxRight) ? Math.max(m1.width, m1.actualBoundingBoxRight) : m1.width
  let w1 = left_ext1 + right_ext1
  let asc1 = Number.isFinite(m1.actualBoundingBoxAscent) && m1.actualBoundingBoxAscent > 0
    ? m1.actualBoundingBoxAscent
    : scaled_font_px*0.80
  let desc1 = Number.isFinite(m1.actualBoundingBoxDescent) && m1.actualBoundingBoxDescent > 0
    ? m1.actualBoundingBoxDescent
    : scaled_font_px*0.26
  let ul_offset_y = Math.max(1.5*dpr, scaled_font_px*0.14)
  let ul_thickness = Math.max(1*dpr, Math.round(1.15*dpr))
  let bottom_ext1 = underline ? Math.max(desc1, ul_offset_y + ul_thickness) : desc1
  let h1_text = asc1 + desc1
  let h1_total = asc1 + bottom_ext1

  let asc2 = 0
  let desc2 = 0
  let h2_total = 0
  let left_ext2 = 0
  let line_gap = 0
  let sub_font_css = ''
  let w2 = 0

  if (sub_text) {
    let scaled_sub_px = sub_font_px*dpr
    sub_font_css = `600 ${scaled_sub_px}px ${font_family}`
    ctx_s.font = sub_font_css
    let m2 = ctx_s.measureText(sub_text)
    left_ext2 = Number.isFinite(m2.actualBoundingBoxLeft) ? Math.max(0, m2.actualBoundingBoxLeft) : 0
    let right_ext2 = Number.isFinite(m2.actualBoundingBoxRight) ? Math.max(m2.width, m2.actualBoundingBoxRight) : m2.width
    w2 = left_ext2 + right_ext2
    asc2 = Number.isFinite(m2.actualBoundingBoxAscent) && m2.actualBoundingBoxAscent > 0
      ? m2.actualBoundingBoxAscent
      : scaled_sub_px*0.80
    desc2 = Number.isFinite(m2.actualBoundingBoxDescent) && m2.actualBoundingBoxDescent > 0
      ? m2.actualBoundingBoxDescent
      : scaled_sub_px*0.26
    h2_total = asc2 + desc2
    line_gap = Math.max(2*dpr, Math.round(scaled_font_px*0.16))
  }

  let halo_px_scaled = HALO_OUTER_PX*dpr
  let pad_x = has_bg
    ? Math.ceil(bg_pad_x_css*dpr + 1*dpr)
    : Math.ceil(halo_px_scaled + 3*dpr)
  let pad_y = has_bg
    ? Math.ceil(bg_pad_y_css*dpr + 1*dpr)
    : Math.ceil(halo_px_scaled + 2*dpr)

  let content_w = Math.max(w1, w2)
  let content_h = sub_text ? (h1_total + line_gap + h2_total) : h1_total
  let sprite_w = Math.min(ATLAS_WIDTH - ATLAS_PAD_PX*2, Math.max(16, Math.ceil(content_w + pad_x*2)))
  let sprite_h = Math.max(16, Math.ceil(content_h + pad_y*2))

  if (st.sprite_count >= MAX_SPRITE_ENTRIES)
    resetAtlas(st)

  if (st.atlas_x + sprite_w + ATLAS_PAD_PX > ATLAS_WIDTH) {
    st.atlas_x = ATLAS_PAD_PX
    st.atlas_y += st.atlas_row_h + ATLAS_PAD_PX
    st.atlas_row_h = 0
  }

  if (st.atlas_y + sprite_h + ATLAS_PAD_PX > st.atlas_master_canvas.height) {
    if (!growAtlasHeight(st, st.atlas_y + sprite_h + ATLAS_PAD_PX))
      resetAtlas(st)
  }

  if (st.scratch_canvas.width < sprite_w)
    st.scratch_canvas.width = Math.max(sprite_w, st.scratch_canvas.width*2)
  if (st.scratch_canvas.height < sprite_h)
    st.scratch_canvas.height = Math.max(sprite_h, st.scratch_canvas.height*2)

  //Horizontally centre both lines inside `content_w`
  let draw_x1 = Math.round(pad_x + (content_w - w1)*0.5 + left_ext1)
  let draw_x2 = sub_text ? Math.round(pad_x + (content_w - w2)*0.5 + left_ext2) : 0
  let line1_top_y = (sub_text && sub_place === 'above') ? (pad_y + h2_total + line_gap) : pad_y
  let line2_top_y = (sub_text && sub_place === 'above') ? pad_y : (pad_y + h1_total + line_gap)
  let draw_y1 = Math.round(line1_top_y + asc1)
  let draw_y2 = sub_text ? Math.round(line2_top_y + asc2) : 0
  let ul_x = Math.round(pad_x + (content_w - w1)*0.5)
  let ul_y = Math.round(draw_y1 + ul_offset_y)
  let ul_w = Math.max(2, Math.round(w1))
  let dest_x = st.atlas_x
  let dest_y = st.atlas_y
  let ctx_m = st.atlas_ctx_master

  ctx_m.save()
  ctx_m.clearRect(dest_x, dest_y, sprite_w, sprite_h)

  if (has_bg) {
    //Unified rounded pill background behind both centred lines
    if (bg_a > 0) {
      let inset = 1*dpr
      ctx_m.fillStyle = `rgba(${bg_r}, ${bg_g}, ${bg_b}, ${(bg_a/255).toFixed(3)})`
      traceRoundedRect(ctx_m, dest_x + inset, dest_y + inset, Math.max(2, sprite_w - inset*2), Math.max(2, sprite_h - inset*2), bg_rad_css*dpr)
      ctx_m.fill()
    }
  } else if (halo_a > 0.004) {
    //Pass 1: Unified opaque 2,0 px external halo silhouette onto scratch canvas, composited ONCE at halo_a
    let halo_solid_css = `rgb(${halo_r}, ${halo_g}, ${halo_b})`
    ctx_s.clearRect(0, 0, sprite_w, sprite_h)
    ctx_s.textAlign = 'left'
    ctx_s.textBaseline = 'alphabetic'
    ctx_s.lineJoin = 'round'
    ctx_s.lineCap = 'round'
    ctx_s.miterLimit = 2
    ctx_s.lineWidth = HALO_OUTER_PX*2*dpr
    ctx_s.strokeStyle = halo_solid_css
    ctx_s.fillStyle = halo_solid_css
    ctx_s.font = font_css
    ctx_s.strokeText(text, draw_x1, draw_y1)
    ctx_s.fillText(text, draw_x1, draw_y1)

    if (underline) {
      ctx_s.beginPath()
      ctx_s.moveTo(ul_x, ul_y + ul_thickness*0.5)
      ctx_s.lineTo(ul_x + ul_w, ul_y + ul_thickness*0.5)
      ctx_s.lineWidth = ul_thickness + HALO_OUTER_PX*2*dpr
      ctx_s.stroke()
    }

    if (sub_text) {
      ctx_s.lineWidth = HALO_OUTER_PX*2*dpr
      ctx_s.font = sub_font_css
      ctx_s.strokeText(sub_text, draw_x2, draw_y2)
      ctx_s.fillText(sub_text, draw_x2, draw_y2)
    }

    ctx_m.globalAlpha = halo_a
    ctx_m.drawImage(st.scratch_canvas, 0, 0, sprite_w, sprite_h, dest_x, dest_y, sprite_w, sprite_h)
  }

  //Pass 2: Crisp antialiased coloured fill text strictly on top at full stroke clarity
  ctx_m.globalAlpha = 1.0
  ctx_m.textAlign = 'left'
  ctx_m.textBaseline = 'alphabetic'
  ctx_m.fillStyle = `rgba(${text_r}, ${text_g}, ${text_b}, ${text_a.toFixed(3)})`
  ctx_m.font = font_css
  ctx_m.fillText(text, dest_x + draw_x1, dest_y + draw_y1)

  if (underline) {
    ctx_m.fillStyle = `rgba(${ul_r}, ${ul_g}, ${ul_b}, ${ul_a.toFixed(3)})`
    ctx_m.fillRect(dest_x + ul_x, dest_y + ul_y, ul_w, ul_thickness)
  }

  if (sub_text) {
    ctx_m.fillStyle = `rgba(${text_r}, ${text_g}, ${text_b}, ${text_a.toFixed(3)})`
    ctx_m.font = sub_font_css
    ctx_m.fillText(sub_text, dest_x + draw_x2, dest_y + draw_y2)
  }

  ctx_m.restore()

  //Anchor vertically on the primary city-line centre so flipping country above/below never shifts the city off its marker
  let primary_anchor_y = line1_top_y + h1_text*0.5
  let top_half_h_css = Math.max(0, primary_anchor_y - pad_y)/dpr
  let bottom_half_h_css = Math.max(0, (sprite_h - pad_y) - primary_anchor_y)/dpr

  let entry: StadesterLabelSpriteEntry = {
    anchorX: sprite_w*0.5,
    anchorY: primary_anchor_y,
    bottomHalfHeightCss: bottom_half_h_css,
    cssHeight: sprite_h/dpr,
    cssWidth: sprite_w/dpr,
    height: sprite_h,
    key,
    mask: false,
    padXCss: pad_x/dpr,
    textHalfHeightCss: (h1_text*0.5)/dpr,
    topHalfHeightCss: top_half_h_css,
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
    oy += sprite.topHalfHeightCss
  else if (alignment_baseline === 'bottom')
    oy -= sprite.bottomHalfHeightCss

  //Return statement
  return [Math.round(ox*2)/2, Math.round(oy*2)/2]
}


/**
 * Ensures every settlement/national label for the current frame exists in the specified isolated
 * HiDPI sprite atlas channel and returns an immutable Deck.gl `IconLayer` snapshot (`canvas` +
 * cloned `mapping` + monotonic `version`) that only reallocates when new sprites were packed.
 *
 * @param {StadesterLabelSpriteRequest[]} arg0_items
 * @param {boolean} arg1_font_ready
 * @param {StadesterLabelAtlasChannel} [arg2_channel='stadester-halo']
 *
 * @returns {{ entries: (StadesterLabelSpriteEntry | null)[]; snapshot: StadesterLabelAtlasSnapshot } | null}
 */
export function ensureStadesterLabelAtlasForItems (
  arg0_items: StadesterLabelSpriteRequest[],
  arg1_font_ready: boolean,
  arg2_channel: StadesterLabelAtlasChannel = 'stadester-halo'
): { entries: (StadesterLabelSpriteEntry | null)[]; snapshot: StadesterLabelAtlasSnapshot } | null {
  //Convert from parameters
  let channel = arg2_channel
  let font_ready = arg1_font_ready
  let items = arg0_items

  //Declare local instance variables
  let st = getChannelState(channel)

  //Guard clauses
  if (!ensureAtlasCanvases(st) || !st.atlas_master_canvas)
    return null

  //Function body
  let entries: (StadesterLabelSpriteEntry | null)[] = new Array(items.length)
  let reset_before = st.atlas_reset_count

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

  if (st.last_published_version !== st.atlas_version || !st.last_published_snapshot) {
    let pub = document.createElement('canvas')
    pub.width = st.atlas_master_canvas.width
    pub.height = st.atlas_master_canvas.height
    let pub_ctx = pub.getContext('2d')
    if (pub_ctx) {
      pub_ctx.clearRect(0, 0, pub.width, pub.height)
      pub_ctx.drawImage(st.atlas_master_canvas, 0, 0)
    }
    st.publish_seq++
    st.last_published_snapshot = {
      canvas: pub,
      mapping: { ...st.atlas_mapping },
      version: st.publish_seq,
    }
    st.last_published_version = st.atlas_version
  }

  //Return statement
  return {
    entries,
    snapshot: st.last_published_snapshot,
  }
}
