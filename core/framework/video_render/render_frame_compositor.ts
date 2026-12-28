/**
 * Hardware-accelerated 3840x2160 GPU Frame Compositor for deterministic Dataview renders.
 *
 * Composites the four live Dataview visual layers onto a single GPU-backed canvas:
 * 1. Cached Deck.gl WebGL2 map surface (`#deckgl-overlay` + container backdrop), refreshed
 *    only when Deck.gl renders a new map state (~90-98% VRAM cache hit rate).
 * 2. Overlay Graph Compositor canvases drawn synchronously via registered window handles
 *    without React reconciler churn.
 * 3. Popped-out Overlay Date panel rendered using exact live DOM-measured bounding boxes
 *    and slot positions from `[data-overlay-date-panel="true"]`, cached per date string.
 * 4. Playback Countdown circular ring during active Delay blocks.
 *
 * @module core/framework/video_render/render_frame_compositor
 */

import {
  DEFAULT_OVERLAY_DATE_CONFIG,
  type OverlayDateConfig,
  type OverlayDateFormat,
  type OverlayDateTextAlign,
} from '../geopng/types.ts'
import { computeCssColourLuminance } from '../utils/colour_utils.ts'
import { UfDate } from '../utils/uf_date.ts'
import { buildFormattedOverlayDate } from '../../ui/bottombar/overlay_date_utils.ts'
import type { OverlayWindowDrawHandle, RenderCountdownState } from './render_driver_types.ts'

export interface OverlayDateGeometrySnapshot {
  backgroundCss: string
  fontColour: string
  fontSize: number
  isLightText: boolean
  justifiedPadding: number
  lineBoxHeight: number
  lineBoxTopOffset: number
  panelBottom: number
  panelHeight: number
  panelLeft: number
  panelRight: number
  panelTop: number
  panelWidth: number
  showTextHalo: boolean
  slotRects: Array<{
    align: 'center' | 'left' | 'right'
    key: string
    leftOffset: number
    width: number
  }>
  textAlign: OverlayDateTextAlign
  textLeftOffsetX: number
}

export interface CompositeFrameTiming {
  compositeMs: number
  dateDrawMs: number
  overlayDrawMs: number
}

let FONT_STACK = '"Karla", sans-serif'
let RING_RADIUS = 56
let overlay_window_registry = new Map<string, OverlayWindowDrawHandle>()


/**
 * Attaches an offscreen `<canvas>` invisibly to `document.body` with `tabular-nums` so
 * Chromium's HarfBuzz shaper enables OpenType tabular figures (`tnum`) identically to DOM text.
 *
 * @param {HTMLCanvasElement} arg0_canvas
 *
 * @returns {void}
 */
function attachTabularNumsCanvas (arg0_canvas: HTMLCanvasElement): void {
  //Convert from parameters
  let canvas = arg0_canvas

  //Guard clauses
  if (typeof document === 'undefined' || !document.body)
    return

  //Function body
  canvas.style.cssText = 'position:fixed;left:-99999px;top:-99999px;width:1px;height:1px;visibility:hidden;pointer-events:none;font-variant-numeric:tabular-nums;'
  document.body.appendChild(canvas)
}


/**
 * Registers or unregisters a mounted `OverlayGraphPanel` synchronous redraw handle.
 *
 * @param {string} arg0_window_id
 * @param {OverlayWindowDrawHandle | null} arg1_handle
 *
 * @returns {void}
 */
export function registerOverlayWindowDrawHandle (
  arg0_window_id: string,
  arg1_handle: OverlayWindowDrawHandle | null
): void {
  //Convert from parameters
  let handle = arg1_handle
  let window_id = arg0_window_id

  //Function body
  if (handle)
    overlay_window_registry.set(window_id, handle)
  else
    overlay_window_registry.delete(window_id)
}


/**
 * Returns all currently registered `OverlayGraphPanel` draw handles in insertion order.
 *
 * @returns {OverlayWindowDrawHandle[]}
 */
export function getRegisteredOverlayWindowHandles (): OverlayWindowDrawHandle[] {
  //Return statement
  return Array.from(overlay_window_registry.values())
}


/**
 * Measures the exact Chromium-laid-out geometry of `[data-overlay-date-panel="true"]`
 * and its justified slots so Canvas 2D compositing matches native DOM rendering to the pixel.
 *
 * @param {OverlayDateConfig} arg0_config
 * @param {boolean} arg1_is_light_mode
 *
 * @returns {OverlayDateGeometrySnapshot | null}
 */
export function measureLiveOverlayDateGeometry (
  arg0_config: OverlayDateConfig,
  arg1_is_light_mode: boolean
): OverlayDateGeometrySnapshot | null {
  //Convert from parameters
  let config = arg0_config
  let is_light_mode = Boolean(arg1_is_light_mode)

  //Declare local instance variables
  let panel_el = typeof document !== 'undefined'
    ? (document.querySelector('[data-overlay-date-panel="true"]') as HTMLElement | null)
    : null

  //Guard clauses
  if (!panel_el)
    return null

  let panel_rect = panel_el.getBoundingClientRect()
  if (panel_rect.width <= 0 || panel_rect.height <= 0)
    return null

  let font_size = Math.max(14, Math.min(72, Math.round(config.fontSize || DEFAULT_OVERLAY_DATE_CONFIG.fontSize)))
  let justified_padding = Math.max(0, Math.min(48, Math.round(config.justifiedPadding ?? DEFAULT_OVERLAY_DATE_CONFIG.justifiedPadding)))
  let text_align: OverlayDateTextAlign = config.textAlign || DEFAULT_OVERLAY_DATE_CONFIG.textAlign
  let resolved_font_colour = config.fontColour === 'auto'
    ? (is_light_mode ? '#0f0f0f' : '#ffffff')
    : config.fontColour
  let is_light_text = computeCssColourLuminance(resolved_font_colour, 255) >= 115
  let bg_op = Math.max(0, Math.min(0.95, config.backgroundOpacity || 0))
  let bg_css = bg_op > 0.004
    ? (is_light_mode ? `rgba(248, 248, 250, ${bg_op})` : `rgba(12, 12, 14, ${bg_op})`)
    : 'transparent'

  //Measure actual DOM slot spans for justified alignment
  let part_els = Array.from(panel_el.querySelectorAll('[data-overlay-date-part]')) as HTMLElement[]
  let slot_rects: OverlayDateGeometrySnapshot['slotRects'] = []
  let slot_count = part_els.length

  for (let i = 0; i < slot_count; i++) {
    let el = part_els[i]
    let r = el.getBoundingClientRect()
    let align: 'center' | 'left' | 'right' = slot_count === 1
      ? 'center'
      : (i === 0 ? 'left' : (i === slot_count - 1 ? 'right' : 'center'))
    slot_rects.push({
      align,
      key: el.getAttribute('data-overlay-date-part') || String(i),
      leftOffset: r.left - panel_rect.left,
      width: r.width,
    })
  }

  //Measure exact vertical line-box of text element inside panel box
  let text_host = (part_els[0] || panel_el.firstElementChild) as HTMLElement | null
  let text_rect = text_host ? text_host.getBoundingClientRect() : panel_rect
  let line_box_top_offset = text_rect.top - panel_rect.top
  let line_box_height = text_rect.height
  let text_left_offset_x = text_rect.left - panel_rect.left

  //Return statement
  return {
    backgroundCss: bg_css,
    fontColour: resolved_font_colour,
    fontSize: font_size,
    isLightText: is_light_text,
    justifiedPadding: justified_padding,
    lineBoxHeight: line_box_height,
    lineBoxTopOffset: line_box_top_offset,
    panelBottom: panel_rect.bottom,
    panelHeight: panel_rect.height,
    panelLeft: panel_rect.left,
    panelRight: panel_rect.right,
    panelTop: panel_rect.top,
    panelWidth: panel_rect.width,
    showTextHalo: config.showTextHalo !== false,
    slotRects: slot_rects,
    textAlign: text_align,
    textLeftOffsetX: text_left_offset_x,
  }
}


/**
 * GPU-backed compositor assembling Deck.gl map, Overlay Graphs, Overlay Date, and Countdown
 * into a single output canvas at exact physical dimensions (e.g. 3840x2160 at DPR 1,5).
 */
export class RenderFrameCompositor {
  public readonly canvas: HTMLCanvasElement
  private readonly comp_ctx: CanvasRenderingContext2D
  private countdown_canvas: HTMLCanvasElement | null = null
  private countdown_ctx: CanvasRenderingContext2D | null = null
  private date_cache_canvas: HTMLCanvasElement
  private date_cache_ctx: CanvasRenderingContext2D
  private date_geom: OverlayDateGeometrySnapshot | null = null
  private readonly dpr: number
  private has_full_base_frame = false
  private readonly height: number
  private last_countdown_visible = false
  private last_date_text = ''
  private last_deck_render_count = -1
  private map_backdrop_css = '#0f0f0f'
  private map_cache_canvas: HTMLCanvasElement
  private map_cache_ctx: CanvasRenderingContext2D
  private readonly width: number
  private window_rect_cache = new Map<string, DOMRect>()

  constructor (arg0_width: number, arg1_height: number, arg2_dpr: number) {
    //Convert from parameters
    this.dpr = Math.max(0.5, arg2_dpr || 1.5)
    this.height = Math.max(2, Math.round(arg1_height))
    this.width = Math.max(2, Math.round(arg0_width))

    //Function body
    this.canvas = document.createElement('canvas')
    this.canvas.width = this.width
    this.canvas.height = this.height
    //NEVER set `desynchronized: true` here: low-latency frontbuffer bypasses Chromium's copy-on-write
    //fencing for `VideoFrame` / `ImageBitmap` and causes torn/duplicated/skipped frames in NVENC.
    let c_ctx = this.canvas.getContext('2d', { alpha: false })
    if (!c_ctx)
      throw new Error('[RenderFrameCompositor] Failed to allocate 2D composite canvas context.')
    this.comp_ctx = c_ctx

    this.map_cache_canvas = document.createElement('canvas')
    this.map_cache_canvas.width = this.width
    this.map_cache_canvas.height = this.height
    let m_ctx = this.map_cache_canvas.getContext('2d', { alpha: false })
    if (!m_ctx)
      throw new Error('[RenderFrameCompositor] Failed to allocate map cache canvas context.')
    this.map_cache_ctx = m_ctx

    this.date_cache_canvas = document.createElement('canvas')
    this.date_cache_canvas.width = 4
    this.date_cache_canvas.height = 4
    attachTabularNumsCanvas(this.date_cache_canvas)
    let d_ctx = this.date_cache_canvas.getContext('2d', { alpha: true })
    if (!d_ctx)
      throw new Error('[RenderFrameCompositor] Failed to allocate date cache canvas context.')
    this.date_cache_ctx = d_ctx
  }

  /**
   * Captures current live DOM backdrop colour, overlay window rectangles, and date geometry.
   *
   * @param {OverlayDateConfig} arg0_date_cfg
   * @param {boolean} arg1_is_light_mode
   *
   * @returns {void}
   */
  public syncLayoutFromDom (arg0_date_cfg: OverlayDateConfig, arg1_is_light_mode: boolean): void {
    //Convert from parameters
    let date_cfg = arg0_date_cfg
    let is_light_mode = Boolean(arg1_is_light_mode)

    //Function body
    let map_container = document.getElementById('dataview-map-container') || document.body
    if (map_container) {
      let cs = window.getComputedStyle(map_container)
      if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent')
        this.map_backdrop_css = cs.backgroundColor
      else
        this.map_backdrop_css = is_light_mode ? '#ffffff' : '#0f0f0f'
    }

    this.window_rect_cache.clear()
    let handles = getRegisteredOverlayWindowHandles()
    for (let i = 0; i < handles.length; i++) {
      let h = handles[i]
      let r = h.getContainerRect()
      if (r && r.width > 0 && r.height > 0)
        this.window_rect_cache.set(h.windowId, r)
    }

    this.date_geom = measureLiveOverlayDateGeometry(date_cfg, is_light_mode)
    this.has_full_base_frame = false
    this.last_countdown_visible = false
    this.last_date_text = ''
    this.last_deck_render_count = -1
  }

  /**
   * Copies the live Deck.gl WebGL2 canvas into the GPU-resident map snapshot cache.
   *
   * @param {boolean} [arg0_force=false]
   *
   * @returns {boolean}
   */
  public refreshMapSnapshot (arg0_force: boolean = false): boolean {
    //Convert from parameters
    let force = Boolean(arg0_force)

    //Declare local instance variables
    let deck_canvas = document.getElementById('deckgl-overlay') as HTMLCanvasElement | null
    let render_count = Number((window as any).__deckRenderCount || 0)

    //Guard clauses
    if (!deck_canvas || deck_canvas.width <= 0 || deck_canvas.height <= 0)
      return false
    if (!force && render_count === this.last_deck_render_count)
      return false

    //Function body
    this.map_cache_ctx.fillStyle = this.map_backdrop_css
    this.map_cache_ctx.fillRect(0, 0, this.width, this.height)
    this.map_cache_ctx.imageSmoothingEnabled = true
    this.map_cache_ctx.imageSmoothingQuality = 'high'
    this.map_cache_ctx.drawImage(deck_canvas, 0, 0, this.width, this.height)
    this.last_deck_render_count = render_count

    //Return statement
    return true
  }

  /**
   * Redraws the cached Overlay Date bitmap when the formatted calendar text changes.
   *
   * @param {number} arg0_year
   * @param {OverlayDateConfig} arg1_date_cfg
   * @param {boolean} arg2_is_light_mode
   *
   * @returns {boolean}
   */
  private updateDateCache (
    arg0_year: number,
    arg1_date_cfg: OverlayDateConfig,
    arg2_is_light_mode: boolean
  ): boolean {
    //Convert from parameters
    let date_cfg = arg1_date_cfg
    let is_light_mode = arg2_is_light_mode
    let year = arg0_year

    //Function body
    if (!this.date_geom)
      this.date_geom = measureLiveOverlayDateGeometry(date_cfg, is_light_mode)
    let geom = this.date_geom
    if (!geom)
      return false

    let fmt: OverlayDateFormat = date_cfg.dateFormat || DEFAULT_OVERLAY_DATE_CONFIG.dateFormat
    let d_obj = UfDate.fromFractionalYear(year)
    let formatted = buildFormattedOverlayDate(d_obj, fmt, geom.fontSize, 700)
    if (formatted.fullText === this.last_date_text)
      return false

    let px_left = Math.round(geom.panelLeft*this.dpr)
    let px_top = Math.round(geom.panelTop*this.dpr)
    let pw = Math.max(2, Math.round(geom.panelRight*this.dpr) - px_left)
    let ph = Math.max(2, Math.round(geom.panelBottom*this.dpr) - px_top)
    if (this.date_cache_canvas.width !== pw || this.date_cache_canvas.height !== ph) {
      this.date_cache_canvas.width = pw
      this.date_cache_canvas.height = ph
    }

    let ctx = this.date_cache_ctx
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, pw, ph)

    if (geom.backgroundCss !== 'transparent') {
      ctx.fillStyle = geom.backgroundCss
      ctx.fillRect(0, 0, pw, ph)
    }

    let sub_ox = geom.panelLeft*this.dpr - px_left
    let sub_oy = geom.panelTop*this.dpr - px_top
    ctx.setTransform(this.dpr, 0, 0, this.dpr, sub_ox, sub_oy)

    ctx.font = `700 ${geom.fontSize}px ${FONT_STACK}`
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = geom.fontColour

    let metrics = ctx.measureText('Ag')
    let font_ascent = metrics.fontBoundingBoxAscent || geom.fontSize*0.8
    let font_descent = metrics.fontBoundingBoxDescent || geom.fontSize*0.2
    let half_leading = (geom.lineBoxHeight - (font_ascent + font_descent))*0.5
    let baseline_y = geom.lineBoxTopOffset + half_leading + font_ascent

    let drawTextWithHalo = (arg0_text: string, arg1_x: number, arg2_y: number, arg3_align: CanvasTextAlign): void => {
      ctx.textAlign = arg3_align
      if (geom.showTextHalo) {
        let halo_a = geom.isLightText ? 'rgba(0,0,0,0.92)' : 'rgba(255,255,255,0.92)'
        let halo_b = geom.isLightText ? 'rgba(0,0,0,0.88)' : 'rgba(255,255,255,0.88)'
        ctx.save()
        ctx.shadowColor = halo_a
        ctx.shadowBlur = 3*this.dpr
        ctx.shadowOffsetX = 0
        ctx.shadowOffsetY = 0
        ctx.fillText(arg0_text, arg1_x, arg2_y)
        ctx.shadowColor = halo_b
        ctx.shadowBlur = 2*this.dpr
        ctx.shadowOffsetX = 1*this.dpr
        ctx.shadowOffsetY = 1*this.dpr
        ctx.fillText(arg0_text, arg1_x, arg2_y)
        ctx.shadowOffsetX = -1*this.dpr
        ctx.shadowOffsetY = -1*this.dpr
        ctx.fillText(arg0_text, arg1_x, arg2_y)
        ctx.restore()
      }
      ctx.fillText(arg0_text, arg1_x, arg2_y)
    }

    if (geom.textAlign === 'justified' && geom.slotRects.length === formatted.slots.length) {
      let is_space_sep = formatted.separator === ' '
      for (let i = 0; i < formatted.slots.length; i++) {
        let slot = formatted.slots[i]
        let s_rect = geom.slotRects[i]
        let tw = ctx.measureText(slot.text).width
        //Match CSS inline-block text-align overflow: when text exceeds slot box, CSS anchors left edge
        let draw_x = s_rect.leftOffset
        if (tw < s_rect.width) {
          if (s_rect.align === 'center')
            draw_x = s_rect.leftOffset + (s_rect.width - tw)*0.5
          else if (s_rect.align === 'right')
            draw_x = s_rect.leftOffset + (s_rect.width - tw)
        }
        drawTextWithHalo(slot.text, draw_x, baseline_y, 'left')

        if (i > 0 && !is_space_sep && formatted.separator) {
          let prev_r = geom.slotRects[i - 1]
          let sep_mid_x = (prev_r.leftOffset + prev_r.width + s_rect.leftOffset)*0.5
          drawTextWithHalo(formatted.separator, sep_mid_x, baseline_y, 'center')
        }
      }
    } else {
      let draw_x = geom.textLeftOffsetX
      let align: CanvasTextAlign = 'left'
      if (geom.textAlign === 'center') {
        draw_x = geom.panelWidth*0.5
        align = 'center'
      } else if (geom.textAlign === 'right') {
        draw_x = geom.panelWidth - geom.textLeftOffsetX
        align = 'right'
      }
      drawTextWithHalo(formatted.fullText, draw_x, baseline_y, align)
    }

    ctx.restore()
    this.last_date_text = formatted.fullText

    //Return statement
    return true
  }

  /**
   * Draws the centred Playback Scheduler Delay countdown overlay identically to `PlaybackCountdownOverlay`.
   *
   * @param {RenderCountdownState} arg0_countdown
   *
   * @returns {void}
   */
  private drawCountdownOverlay (arg0_countdown: RenderCountdownState): void {
    //Convert from parameters
    let remaining_sec = arg0_countdown.remainingSec
    let total_sec = Math.max(0.1, arg0_countdown.totalSec || 1)

    //Guard clauses
    if (remaining_sec === null || remaining_sec <= 0)
      return

    //Declare local instance variables
    let border_inset_css = 1/this.dpr
    let box_css = 240
    let box_px = Math.round(box_css*this.dpr)
    let css_h = this.height/this.dpr
    let css_w = this.width/this.dpr
    let cx = box_css*0.5
    let cy = box_css*0.5
    let display_digit = Math.max(1, Math.ceil(remaining_sec))
    let frac = Math.max(0, Math.min(1, remaining_sec/total_sec))
    let outer_r = 66
    let svg_cx = cx + border_inset_css
    let svg_cy = cy + border_inset_css

    //Function body
    if (!this.countdown_canvas || !this.countdown_ctx) {
      let c = document.createElement('canvas')
      c.width = box_px
      c.height = box_px
      attachTabularNumsCanvas(c)
      let c_ctx = c.getContext('2d', { alpha: true })
      if (!c_ctx)
        return
      this.countdown_canvas = c
      this.countdown_ctx = c_ctx
    }

    let ctx = this.countdown_ctx
    ctx.save()
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, box_css, box_css)

    //Shadowed dark disc (matching Tailwind shadow-2xl: 0 25px 50px -12px rgba(0,0,0,0.25))
    ctx.save()
    ctx.shadowColor = 'rgba(0, 0, 0, 0.25)'
    ctx.shadowBlur = 38*this.dpr
    ctx.shadowOffsetY = 25*this.dpr
    ctx.beginPath()
    ctx.arc(cx, cy, outer_r, 0, Math.PI*2)
    ctx.fillStyle = 'rgba(15, 15, 15, 0.80)'
    ctx.fill()
    ctx.restore()

    //1px subtle outer border
    ctx.beginPath()
    ctx.arc(cx, cy, outer_r - border_inset_css*0.5, 0, Math.PI*2)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)'
    ctx.lineWidth = border_inset_css
    ctx.stroke()

    //Track ring (inside 1px border-box padding edge matching `<svg class="absolute inset-0 -rotate-90">`)
    ctx.beginPath()
    ctx.arc(svg_cx, svg_cy, RING_RADIUS, 0, Math.PI*2)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)'
    ctx.lineWidth = 5
    ctx.stroke()

    //Active red countdown arc starting at 12 o'clock (-PI/2)
    if (frac > 0.001) {
      ctx.beginPath()
      ctx.arc(svg_cx, svg_cy, RING_RADIUS, -Math.PI*0.5, -Math.PI*0.5 + Math.PI*2*frac, false)
      ctx.strokeStyle = 'rgb(200, 40, 40)'
      ctx.lineWidth = 5
      ctx.lineCap = 'butt'
      ctx.stroke()
    }

    //Centred tabular-nums digit matching `<span class="font-bold text-white tabular-nums leading-none" style="font-size:54px">`
    ctx.save()
    ctx.font = `700 54px ${FONT_STACK}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = '#ffffff'
    ctx.shadowColor = 'rgba(0, 0, 0, 0.75)'
    ctx.shadowBlur = 10*this.dpr
    ctx.shadowOffsetY = 2*this.dpr
    let m = ctx.measureText('0')
    let ascent = m.fontBoundingBoxAscent || 43
    let descent = m.fontBoundingBoxDescent || 11
    let digit_baseline_y = (cy - 27) + (54 - (ascent + descent))*0.5 + ascent
    ctx.fillText(String(display_digit), cx, digit_baseline_y)
    ctx.restore()

    ctx.restore()

    let dst_x = Math.round((css_w*0.5 - box_css*0.5)*this.dpr)
    let dst_y = Math.round((css_h*0.5 - box_css*0.5)*this.dpr)
    this.comp_ctx.drawImage(this.countdown_canvas, dst_x, dst_y)
  }

  /**
   * Composites a complete 4K frame from the cached map, freshly redrawn Overlay Graph windows,
   * cached Overlay Date, and optional Playback Countdown overlay.
   *
   * @param {number} arg0_year
   * @param {OverlayDateConfig} arg1_date_cfg
   * @param {boolean} arg2_is_light_mode
   * @param {RenderCountdownState} arg3_countdown
   * @param {boolean} arg4_map_was_updated
   *
   * @returns {CompositeFrameTiming}
   */
  public composeFrame (
    arg0_year: number,
    arg1_date_cfg: OverlayDateConfig,
    arg2_is_light_mode: boolean,
    arg3_countdown: RenderCountdownState,
    arg4_map_was_updated: boolean
  ): CompositeFrameTiming {
    //Convert from parameters
    let countdown = arg3_countdown
    let date_cfg = arg1_date_cfg
    let is_light_mode = arg2_is_light_mode
    let map_was_updated = arg4_map_was_updated
    let year = arg0_year

    //Function body
    if (map_was_updated || this.last_deck_render_count < 0)
      this.refreshMapSnapshot(map_was_updated)

    //1. Redraw all mounted Overlay Graph canvases directly (bypassing React reconciler)
    let t_ov0 = performance.now()
    let handles = getRegisteredOverlayWindowHandles()
    let handle_changed: boolean[] = new Array(handles.length)
    for (let i = 0; i < handles.length; i++)
      handle_changed[i] = handles[i].redrawAtYear(year) !== false
    let overlay_draw_ms = performance.now() - t_ov0

    //2. Update cached Overlay Date bitmap only when formatted text changes
    let t_dt0 = performance.now()
    let date_changed = this.updateDateCache(year, date_cfg, is_light_mode)
    let date_draw_ms = performance.now() - t_dt0

    //3. Composite all layers onto output GPU canvas (using bit-exact dirty-rect partial updates when map is static)
    let t_c0 = performance.now()
    let show_countdown = countdown.remainingSec !== null && countdown.remainingSec > 0
    let need_full_map_blit = (
      !this.has_full_base_frame ||
      map_was_updated ||
      show_countdown ||
      this.last_countdown_visible
    )

    if (need_full_map_blit) {
      this.comp_ctx.drawImage(this.map_cache_canvas, 0, 0)
      this.has_full_base_frame = true
    }

    this.comp_ctx.imageSmoothingEnabled = true
    this.comp_ctx.imageSmoothingQuality = 'high'
    for (let i = 0; i < handles.length; i++) {
      if (!need_full_map_blit && !handle_changed[i])
        continue
      let h = handles[i]
      let rect = this.window_rect_cache.get(h.windowId) || h.getContainerRect()
      if (!rect || rect.width <= 0 || rect.height <= 0)
        continue
      this.window_rect_cache.set(h.windowId, rect)
      //Snap overlay window backing stores to exact integer physical pixels (1:1 native copy) matching
      //Chromium Blink's round-half-down layout pixel snapper so thin lines and text never blur or shift 1px.
      let px = Math.ceil(rect.left*this.dpr - 0.5)
      let py = Math.ceil(rect.top*this.dpr - 0.5)
      let pw = h.canvas.width
      let ph = h.canvas.height
      if (!need_full_map_blit) {
        let rx = Math.max(0, px)
        let ry = Math.max(0, py)
        let rw = Math.min(this.width - rx, pw)
        let rh = Math.min(this.height - ry, ph)
        if (rw > 0 && rh > 0)
          this.comp_ctx.drawImage(this.map_cache_canvas, rx, ry, rw, rh, rx, ry, rw, rh)
      }
      this.comp_ctx.drawImage(h.canvas, px, py)
    }

    if (this.date_geom && this.date_cache_canvas.width > 4 && (need_full_map_blit || date_changed)) {
      let dx = Math.round(this.date_geom.panelLeft*this.dpr)
      let dy = Math.round(this.date_geom.panelTop*this.dpr)
      let dw = this.date_cache_canvas.width
      let dh = this.date_cache_canvas.height
      if (!need_full_map_blit) {
        let rx = Math.max(0, dx)
        let ry = Math.max(0, dy)
        let rw = Math.min(this.width - rx, dw)
        let rh = Math.min(this.height - ry, dh)
        if (rw > 0 && rh > 0)
          this.comp_ctx.drawImage(this.map_cache_canvas, rx, ry, rw, rh, rx, ry, rw, rh)
      }
      this.comp_ctx.drawImage(this.date_cache_canvas, dx, dy)
    }

    if (show_countdown)
      this.drawCountdownOverlay(countdown)
    this.last_countdown_visible = show_countdown

    let composite_ms = performance.now() - t_c0

    //Return statement
    return {
      compositeMs: composite_ms,
      dateDrawMs: date_draw_ms,
      overlayDrawMs: overlay_draw_ms,
    }
  }

  /**
   * Releases offscreen canvas backing stores.
   *
   * @returns {void}
   */
  public dispose (): void {
    //Function body
    if (this.countdown_canvas) {
      if (this.countdown_canvas.parentNode)
        this.countdown_canvas.parentNode.removeChild(this.countdown_canvas)
      this.countdown_canvas.width = 0
      this.countdown_canvas.height = 0
      this.countdown_canvas = null
      this.countdown_ctx = null
    }
    if (this.date_cache_canvas.parentNode)
      this.date_cache_canvas.parentNode.removeChild(this.date_cache_canvas)
    this.canvas.width = 0
    this.canvas.height = 0
    this.map_cache_canvas.width = 0
    this.map_cache_canvas.height = 0
    this.date_cache_canvas.width = 0
    this.date_cache_canvas.height = 0
    this.window_rect_cache.clear()
  }
}

