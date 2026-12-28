/**
 * Canvas 2D renderer for the Overlay Graph adjustable-width Historical Events 3x1 Table.
 *
 * Renders a crisp 3-column table (`Politics` | `Society` | `Science`) over a translucent
 * black underlay (default 55% opacity, user-adjustable), with:
 * - Square colour swatches (`fillRect`) in each column header (matching other Overlay Graph legends).
 * - Full calendar dates where available (`14 July 1789:`, `8 May 1945:`, `24 August 410:`).
 * - Clean chronological rows with no sidebar accent lines and no em dashes.
 *
 * @module core/ui/map/overlay_graph_events_renderer
 */

import { OVERLAY_GRAPH_CONFIG } from '@common'
import type { OverlayGraphConfig } from '@framework/geopng/types.ts'
import type {
  EvaluatedEventEntry,
  EvaluatedEventsByCategory,
} from '@framework/overlay_graph/overlay_graph_extra_client.ts'
import {
  drawCrispText,
  type OverlayGraphResolvedPalette,
} from './overlay_graph_draw_utils.ts'
import {
  truncateOverlayText,
  type OverlayGraphQuadrantBox,
} from './overlay_graph_layout.ts'
import type { OverlayGraphHitTarget } from './overlay_graph_renderer.ts'

export interface EventLegendLabels {
  inventions: string
  politics: string
  society: string
}

export interface EventsRenderOptions {
  config: OverlayGraphConfig
  eventBoxBgOpacity?: number
  eventLabels: EventLegendLabels
  eventsByCategory?: EvaluatedEventsByCategory | null
  hitTargets: OverlayGraphHitTarget[]
  isLightMode: boolean
  noDataLabel: string
  palette: OverlayGraphResolvedPalette
  quadrant: string
  scale: number
  title: string
  topReserveHeight?: number
}

interface WrappedEventLine {
  body_text: string
  date_text: string
  date_w: number
}

interface WrappedEventBlock {
  clean_text: string
  entry: EvaluatedEventEntry
  font_sz: number
  line_h: number
  lines: WrappedEventLine[]
  total_h: number
}

interface CachedEventFit {
  font_sz: number
  line_h: number
  lines: WrappedEventLine[]
  total_h: number
}

let EVENT_FIT_CACHE = new Map<string, CachedEventFit>()
let FONT_FAMILY = 'Karla, -apple-system, BlinkMacSystemFont, sans-serif'
let MAX_EVENT_FIT_CACHE = 512
let events_bitmap_cache: {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  dpr: number
  hitTargets: OverlayGraphHitTarget[]
  ph: number
  pw: number
  px_x: number
  px_y: number
  sig: string
} | null = null


/**
 * Renders the 3x1 Historical Events table (`Politics | Society | Science`) onto Canvas 2D.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {OverlayGraphQuadrantBox} arg1_box
 * @param {EvaluatedEventEntry[]} arg2_events
 * @param {EventsRenderOptions} arg3_opts
 *
 * @returns {void}
 */
export function renderEventsBoxQuadrant (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_box: OverlayGraphQuadrantBox,
  arg2_events: EvaluatedEventEntry[],
  arg3_opts: EventsRenderOptions
): void {
  //Convert from parameters
  let box = arg1_box
  let ctx = arg0_ctx
  let events = arg2_events
  let opts = arg3_opts

  //Declare local instance variables
  let app = opts.config.appearance
  let cat_colours = OVERLAY_GRAPH_CONFIG.eventCategoryColours || {
    inventions: '#38bdf8',
    politics: '#fa8072',
    society: '#4ade80',
  }
  let event_bg_op = Math.max(
    0,
    Math.min(0.95, opts.eventBoxBgOpacity ?? app.eventBoxBgOpacity ?? 0.55)
  )
  let halo = app.showTextHalo
  let palette = opts.palette
  let reserve_y = opts.topReserveHeight || 0
  let scale = opts.scale
  let title_sz = Math.round(11*scale)

  //Resolve per-column event buckets (preferring dedicated per-category evaluation so all 3 cells stay filled)
  let col_buckets: EvaluatedEventsByCategory
  if (opts.eventsByCategory) {
    col_buckets = opts.eventsByCategory
  } else {
    let pol: EvaluatedEventEntry[] = []
    let soc: EvaluatedEventEntry[] = []
    let sci: EvaluatedEventEntry[] = []
    for (let i = 0; i < events.length; i++) {
      let ev = events[i]
      if (ev.category === 2)
        sci.push(ev)
      else if (ev.category === 1)
        soc.push(ev)
      else
        pol.push(ev)
    }
    col_buckets = { politics: pol, science: sci, society: soc }
  }

  let columns: Array<{
    color: string
    items: EvaluatedEventEntry[]
    label: string
  }> = [
    { color: cat_colours.politics, items: col_buckets.politics, label: opts.eventLabels.politics || 'Politics' },
    { color: cat_colours.society, items: col_buckets.society, label: opts.eventLabels.society || 'Society' },
    { color: cat_colours.inventions, items: col_buckets.science, label: opts.eventLabels.inventions || 'Science' },
  ]

  //Exact physical-pixel 1:1 lossless offscreen bitmap cache: Historical Events text changes infrequently (~98% hit rate)
  let cur_dpr = Math.max(1, ctx.getTransform().a || 1)
  let px_x = Math.floor(box.x*cur_dpr)
  let px_y = Math.floor(box.y*cur_dpr)
  let pw = Math.max(2, Math.ceil((box.x + box.w)*cur_dpr) - px_x)
  let ph = Math.max(2, Math.ceil((box.y + box.h)*cur_dpr) - px_y)
  let sig_parts: string[] = [
    `${cur_dpr}|${px_x},${px_y}|${pw}x${ph}|${reserve_y}|${event_bg_op.toFixed(3)}|${scale.toFixed(3)}|${halo ? 1 : 0}|${opts.isLightMode ? 1 : 0}|${opts.title}|${opts.noDataLabel}|${palette.font_css}|${palette.axis_css}`,
  ]
  for (let c = 0; c < columns.length; c++) {
    let items = columns[c].items
    let tail_start = Math.max(0, items.length - 8)
    sig_parts.push(`#${c}:${items.length}`)
    for (let k = tail_start; k < items.length; k++) {
      let it = items[k]
      sig_parts.push(`${it.date_label}|${it.is_recent ? 1 : 0}|${it.text}`)
    }
  }
  let cache_sig = sig_parts.join('\x01')

  if (
    events_bitmap_cache &&
    events_bitmap_cache.sig === cache_sig &&
    events_bitmap_cache.pw === pw &&
    events_bitmap_cache.ph === ph &&
    events_bitmap_cache.px_x === px_x &&
    events_bitmap_cache.px_y === px_y &&
    events_bitmap_cache.dpr === cur_dpr
  ) {
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(events_bitmap_cache.canvas, px_x, px_y)
    ctx.restore()
    for (let i = 0; i < events_bitmap_cache.hitTargets.length; i++)
      opts.hitTargets.push(events_bitmap_cache.hitTargets[i])
    return
  }

  let target_ctx = ctx
  let target_box = box
  let target_hit_targets = opts.hitTargets
  let using_cache_canvas = false
  if (typeof document !== 'undefined') {
    if (!events_bitmap_cache) {
      let off_c = document.createElement('canvas')
      off_c.width = pw
      off_c.height = ph
      let off_ctx = off_c.getContext('2d')
      if (off_ctx) {
        events_bitmap_cache = {
          canvas: off_c,
          ctx: off_ctx,
          dpr: cur_dpr,
          hitTargets: [],
          ph,
          pw,
          px_x,
          px_y,
          sig: '',
        }
      }
    }
    if (events_bitmap_cache) {
      if (events_bitmap_cache.canvas.width !== pw || events_bitmap_cache.canvas.height !== ph) {
        events_bitmap_cache.canvas.width = pw
        events_bitmap_cache.canvas.height = ph
      }
      events_bitmap_cache.ctx.save()
      events_bitmap_cache.ctx.setTransform(1, 0, 0, 1, 0, 0)
      events_bitmap_cache.ctx.clearRect(0, 0, pw, ph)
      events_bitmap_cache.ctx.setTransform(cur_dpr, 0, 0, cur_dpr, -px_x, -px_y)
      events_bitmap_cache.hitTargets = []
      target_ctx = events_bitmap_cache.ctx
      target_box = box
      target_hit_targets = events_bitmap_cache.hitTargets
      using_cache_canvas = true
    }
  }
  ctx = target_ctx
  box = target_box

  //Function body
  //Chart Title above the table
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
  drawCrispText(ctx, opts.title, box.x + 4, box.y + reserve_y + 1, palette.font_css, palette, halo)

  let table_x = Math.round(box.x + 2)
  let table_y = Math.round(box.y + reserve_y + title_sz + 5)
  let table_w = Math.max(90, Math.round(box.w - 4))
  let table_h = Math.max(44, Math.round(box.y + box.h - table_y - 2))
  let header_h = Math.max(16, Math.round(20*scale))
  let body_y = table_y + header_h
  let body_h = Math.max(20, table_h - header_h)
  let col_w = table_w/3

  //1. Translucent black table underlay (user-adjustable opacity, default 55%)
  if (event_bg_op > 0.004) {
    ctx.fillStyle = `rgba(0, 0, 0, ${event_bg_op.toFixed(3)})`
    ctx.fillRect(table_x, table_y, table_w, table_h)
    //Slightly denser header band so the 3x1 table header row reads clearly as a table header
    let hdr_op = Math.min(0.95, event_bg_op + 0.16)
    ctx.fillStyle = `rgba(0, 0, 0, ${hdr_op.toFixed(3)})`
    ctx.fillRect(table_x, table_y, table_w, header_h)
  }

  //2. Table grid rules: outer border, horizontal header rule, and 2 vertical column dividers
  let border_css = event_bg_op >= 0.12
    ? 'rgba(255, 255, 255, 0.28)'
    : palette.axis_css
  let inner_rule_css = event_bg_op >= 0.12
    ? 'rgba(255, 255, 255, 0.20)'
    : palette.axis_css

  ctx.save()
  ctx.strokeStyle = border_css
  ctx.lineWidth = 1
  ctx.strokeRect(table_x + 0.5, table_y + 0.5, table_w - 1, table_h - 1)

  ctx.strokeStyle = inner_rule_css
  ctx.beginPath()
  //Header separator
  ctx.moveTo(table_x, Math.round(body_y) + 0.5)
  ctx.lineTo(table_x + table_w, Math.round(body_y) + 0.5)
  //Two vertical cell separators dividing the table into 3 equal cells
  for (let c = 1; c < 3; c++) {
    let div_x = Math.round(table_x + c*col_w) + 0.5
    ctx.moveTo(div_x, table_y)
    ctx.lineTo(div_x, table_y + table_h)
  }
  ctx.stroke()
  ctx.restore()

  //Use crisp white halo/text palette whenever translucent black underlay is active so light-mode never draws black text on black underlay
  let table_palette: OverlayGraphResolvedPalette = event_bg_op >= 0.20
    ? {
        ...palette,
        font_css: '#ffffff',
        halo_css: 'rgba(0, 0, 0, 0.85)',
        is_light_font: true,
        muted_font_css: 'rgba(255, 255, 255, 0.72)',
      }
    : palette
  let use_halo = halo || event_bg_op < 0.25

  //3. Column headers with square colour swatches (`fillRect`, matching other Overlay Graph legends)
  let hdr_font = Math.max(8, Math.round(9.4*scale))
  let swatch_sz = Math.max(6, Math.round(7.2*scale))
  let cell_pad_x = Math.max(4, Math.round(6*scale))
  let cell_pad_y = Math.max(3, Math.round(4*scale))

  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'

  for (let c = 0; c < 3; c++) {
    let col = columns[c]
    let cx = table_x + c*col_w
    let hdr_cy = table_y + header_h*0.5
    let sx = Math.round(cx + cell_pad_x)
    let sy = Math.round(hdr_cy - swatch_sz*0.5)

    //Square swatch (consistent with Sectors legend)
    ctx.fillStyle = col.color
    ctx.fillRect(sx, sy, swatch_sz, swatch_sz)

    ctx.font = `700 ${hdr_font}px ${FONT_FAMILY}`
    let lbl_x = sx + swatch_sz + 5
    let max_hdr_w = Math.max(16, col_w - (lbl_x - cx) - cell_pad_x)
    let hdr_txt = truncateOverlayText(ctx, col.label, max_hdr_w)
    drawCrispText(ctx, hdr_txt, lbl_x, hdr_cy, col.color, table_palette, use_halo)
  }

  //4. Render chronological events cleanly inside each of the 3 cells (NO sidebar lines!)
  //Body cell event text is enlarged by 1,5x while the "Historical Events" panel title remains unchanged;
  //individual cells shrink their own font size to fit full text instead of truncating.
  let base_font_sz = Math.max(11.4, Math.round(8.8*1.5*scale))
  let base_line_h = calcEventLineHeight(base_font_sz)
  let min_font_sz = Math.max(5.5, Math.floor(base_font_sz*0.42*4)/4)
  let item_gap = Math.max(4, Math.round(4.5*1.5*scale))
  let row_sep_css = event_bg_op >= 0.12 ? 'rgba(255, 255, 255, 0.09)' : 'rgba(255, 255, 255, 0.07)'

  for (let c = 0; c < 3; c++) {
    let col = columns[c]
    let cx = table_x + c*col_w
    let inner_x = cx + cell_pad_x
    let inner_w = Math.max(24, col_w - cell_pad_x*2)
    let inner_top = body_y + cell_pad_y
    let inner_h = Math.max(14, body_h - cell_pad_y*2)

    ctx.save()
    ctx.beginPath()
    ctx.rect(cx + 1, body_y + 1, Math.max(1, col_w - 2), Math.max(1, body_h - 2))
    ctx.clip()

    if (!col.items || col.items.length === 0) {
      ctx.restore()
      continue
    }

    let visible_blocks: WrappedEventBlock[] = []
    let used_h = 0
    let max_wrap_lines = inner_h >= base_line_h*8 ? 5 : 4
    let base_cell_budget = Math.min(inner_h, max_wrap_lines*base_line_h)
    let min_flex_cell_h = Math.min(base_cell_budget, Math.round(base_line_h*3.2))

    for (let i = col.items.length - 1; i >= 0; i--) {
      let rem_h = visible_blocks.length > 0 ? (inner_h - used_h - item_gap) : inner_h
      if (visible_blocks.length > 0 && rem_h <= 0)
        break

      let ev = col.items[i]
      let clean_text = formatEventBodyText(ev.text)
      let cell_budget = (visible_blocks.length > 0 && rem_h < base_cell_budget && rem_h >= min_flex_cell_h)
        ? rem_h
        : base_cell_budget
      let block = fitEventCellToBudget(
        ctx,
        ev,
        clean_text,
        inner_w,
        cell_budget,
        base_font_sz,
        min_font_sz
      )
      let needed = block.total_h + (visible_blocks.length > 0 ? item_gap : 0)

      if (used_h + needed > inner_h && visible_blocks.length > 0)
        break

      visible_blocks.push(block)
      used_h += needed
    }

    //Opportunistically expand any individually shrunk cell into unused vertical slack in its column
    let slack = inner_h - used_h
    if (slack >= 4 && visible_blocks.length > 0) {
      let shrunk_indices: number[] = []
      for (let i = 0; i < visible_blocks.length; i++) {
        if (visible_blocks[i].font_sz < base_font_sz)
          shrunk_indices.push(i)
      }
      if (shrunk_indices.length > 0) {
        shrunk_indices.sort((arg0_a, arg1_b) => visible_blocks[arg0_a].font_sz - visible_blocks[arg1_b].font_sz)
        for (let s = 0; s < shrunk_indices.length && slack >= 4; s++) {
          let b_idx = shrunk_indices[s]
          let blk = visible_blocks[b_idx]
          let remaining_shrunk = shrunk_indices.length - s
          let share = Math.floor(slack/remaining_shrunk)
          if (share < 4)
            share = slack
          let target_h = Math.min(inner_h, blk.total_h + share)
          let expanded = fitEventCellToBudget(
            ctx,
            blk.entry,
            blk.clean_text,
            inner_w,
            target_h,
            base_font_sz,
            min_font_sz
          )
          let delta_h = expanded.total_h - blk.total_h
          if (expanded.font_sz > blk.font_sz && delta_h <= slack) {
            visible_blocks[b_idx] = expanded
            slack -= Math.max(0, delta_h)
          }
        }
      }
    }

    //Chronological top-to-bottom, strictly top-aligned directly beneath the table header
    visible_blocks.reverse()

    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    let cur_y = inner_top
    let total_visible = visible_blocks.length
    let body_text_col = event_bg_op >= 0.20 ? 'rgba(244, 246, 250, 0.94)' : table_palette.font_css

    for (let i = 0; i < total_visible; i++) {
      let blk = visible_blocks[i]
      let age_frac = total_visible > 1 ? i/(total_visible - 1) : 1
      let alpha = blk.entry.is_recent ? 1.0 : (0.68 + age_frac*0.32)

      if (i > 0) {
        let sep_y = Math.round(cur_y - item_gap*0.5) + 0.5
        ctx.strokeStyle = row_sep_css
        ctx.lineWidth = 0.75
        ctx.beginPath()
        ctx.moveTo(inner_x, sep_y)
        ctx.lineTo(inner_x + inner_w, sep_y)
        ctx.stroke()
      }

      ctx.save()
      ctx.globalAlpha = alpha
      for (let l = 0; l < blk.lines.length; l++) {
        let line = blk.lines[l]
        let ly = cur_y + l*blk.line_h
        if (line.date_text) {
          ctx.font = `700 ${blk.font_sz}px ${FONT_FAMILY}`
          drawCrispText(ctx, line.date_text, inner_x, ly, col.color, table_palette, use_halo)
        }
        if (line.body_text) {
          ctx.font = `500 ${blk.font_sz}px ${FONT_FAMILY}`
          let bx = line.date_text ? (inner_x + line.date_w) : inner_x
          drawCrispText(ctx, line.body_text, bx, ly, body_text_col, table_palette, use_halo)
        }
      }
      ctx.restore()

      target_hit_targets.push({
        color: col.color,
        detailLines: [
          col.label,
          blk.clean_text,
        ],
        quadrant: opts.quadrant as any,
        rect: { h: blk.total_h + 2, w: inner_w, x: inner_x, y: cur_y },
        title: blk.entry.date_label,
      })

      cur_y += blk.total_h + item_gap
    }

    ctx.restore()
  }

  if (using_cache_canvas && events_bitmap_cache) {
    events_bitmap_cache.ctx.restore()
    events_bitmap_cache.dpr = cur_dpr
    events_bitmap_cache.ph = ph
    events_bitmap_cache.pw = pw
    events_bitmap_cache.px_x = px_x
    events_bitmap_cache.px_y = px_y
    events_bitmap_cache.sig = cache_sig
    arg0_ctx.save()
    arg0_ctx.setTransform(1, 0, 0, 1, 0, 0)
    arg0_ctx.drawImage(events_bitmap_cache.canvas, px_x, px_y)
    arg0_ctx.restore()
    for (let i = 0; i < events_bitmap_cache.hitTargets.length; i++)
      opts.hitTargets.push(events_bitmap_cache.hitTargets[i])
  }
}


/**
 * Normalises punctuation and approximate date notation (`c. 524 AD` -> `~524AD`) in event body text.
 *
 * @param {string} arg0_text
 *
 * @returns {string}
 */
function formatEventBodyText (arg0_text: string): string {
  //Convert from parameters
  let text = String(arg0_text || '')

  //Return statement
  return text
    .replace(/\b(?:about\s+)?(?:c\.|circa|ca\.)\s*(\d[\d,]*)(?:\s*(BCE|BC|CE|AD)\b)?/gi, (_arg0_m, arg1_num, arg2_era) => {
      if (!arg2_era)
        return `~${arg1_num}`
      let up = String(arg2_era).toUpperCase()
      let era = up === 'BCE' ? 'BC' : (up === 'CE' ? 'AD' : up)
      return `~${arg1_num}${era}`
    })
    .replace(/(\d%?)\s+[–—-]\s+(\d)/g, '$1–$2')
    .replace(/\.\s+[–—―‒-]\s+[A-Z][^.;:]{1,32}$/, '.')
    .replace(/\s*[—―‒]\s*/g, ': ')
    .replace(/\s+[–-]\s+/g, ': ')
    .replace(/:\s*:/g, ':')
}


/**
 * Computes consistent line height in pixels for an event cell font size.
 *
 * @param {number} arg0_font_sz
 *
 * @returns {number}
 */
function calcEventLineHeight (arg0_font_sz: number): number {
  //Convert from parameters
  let font_sz = arg0_font_sz

  //Return statement
  return Math.max(6, Math.ceil(font_sz*1.30))
}


/**
 * Fits an individual event cell's font size (in `0,25px` steps up to `arg5_max_font_sz`) so its
 * entire unwrapped text fits within `(arg3_max_w, arg4_max_h)` without truncation.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {EvaluatedEventEntry} arg1_entry
 * @param {string} arg2_clean_text
 * @param {number} arg3_max_w
 * @param {number} arg4_max_h
 * @param {number} arg5_max_font_sz
 * @param {number} arg6_min_font_sz
 *
 * @returns {WrappedEventBlock}
 */
function fitEventCellToBudget (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_entry: EvaluatedEventEntry,
  arg2_clean_text: string,
  arg3_max_w: number,
  arg4_max_h: number,
  arg5_max_font_sz: number,
  arg6_min_font_sz: number
): WrappedEventBlock {
  //Convert from parameters
  let clean_text = arg2_clean_text
  let ctx = arg0_ctx
  let entry = arg1_entry
  let max_font_sz = Math.max(4, arg5_max_font_sz)
  let max_h = Math.max(8, arg4_max_h)
  let max_w = Math.max(24, arg3_max_w)
  let min_font_sz = Math.max(4, Math.min(max_font_sz, arg6_min_font_sz))

  //Declare local instance variables
  let fonts_ready = (typeof document !== 'undefined' && document.fonts?.status === 'loaded') ? 1 : 0
  let cache_key = `${fonts_ready}|${entry.date_label}|${clean_text}|${Math.round(max_w)}|${Math.round(max_h)}|${max_font_sz.toFixed(2)}|${min_font_sz.toFixed(2)}`
  let cached = EVENT_FIT_CACHE.get(cache_key)

  //Guard clauses
  if (cached) {
    return {
      clean_text,
      entry,
      font_sz: cached.font_sz,
      line_h: cached.line_h,
      lines: cached.lines,
      total_h: cached.total_h,
    }
  }

  //Function body
  let base_lh = calcEventLineHeight(max_font_sz)
  let base_wrap = wrapEventLinesNoTruncate(ctx, entry.date_label, clean_text, max_w, max_font_sz)
  let chosen_font_sz = max_font_sz
  let chosen_lh = base_lh
  let chosen_lines = base_wrap.lines

  if (base_wrap.overflow_x || base_wrap.lines.length*base_lh > max_h) {
    let abs_min_q = 16
    let hi_q = Math.max(abs_min_q, Math.round(max_font_sz*4))
    let lo_q = Math.max(abs_min_q, Math.round(min_font_sz*4))
    let searchRange = function (
      arg0_lo: number,
      arg1_hi: number
    ): { font_sz: number; line_h: number; lines: WrappedEventLine[] } | null {
      let best: { font_sz: number; line_h: number; lines: WrappedEventLine[] } | null = null
      let hi = arg1_hi
      let lo = arg0_lo
      for (let iter = 0; iter < 12 && lo <= hi; iter++) {
        let mid = (lo + hi) >> 1
        let test_sz = mid/4
        let test_lh = calcEventLineHeight(test_sz)
        let test_wrap = wrapEventLinesNoTruncate(ctx, entry.date_label, clean_text, max_w, test_sz)
        if (!test_wrap.overflow_x && test_wrap.lines.length*test_lh <= max_h) {
          best = { font_sz: test_sz, line_h: test_lh, lines: test_wrap.lines }
          lo = mid + 1
        } else {
          hi = mid - 1
        }
      }
      return best
    }

    let best_fit = searchRange(lo_q, hi_q - 1)
    if (!best_fit && lo_q > abs_min_q)
      best_fit = searchRange(abs_min_q, lo_q - 1)

    if (best_fit) {
      chosen_font_sz = best_fit.font_sz
      chosen_lh = best_fit.line_h
      chosen_lines = best_fit.lines
    } else {
      let floor_sz = abs_min_q/4
      let floor_wrap = wrapEventLinesNoTruncate(ctx, entry.date_label, clean_text, max_w, floor_sz)
      chosen_font_sz = floor_sz
      chosen_lh = calcEventLineHeight(floor_sz)
      chosen_lines = floor_wrap.lines
    }
  }

  let total_h = chosen_lines.length*chosen_lh
  if (EVENT_FIT_CACHE.size >= MAX_EVENT_FIT_CACHE)
    EVENT_FIT_CACHE.clear()
  EVENT_FIT_CACHE.set(cache_key, {
    font_sz: chosen_font_sz,
    line_h: chosen_lh,
    lines: chosen_lines,
    total_h,
  })

  //Return statement
  return {
    clean_text,
    entry,
    font_sz: chosen_font_sz,
    line_h: chosen_lh,
    lines: chosen_lines,
    total_h,
  }
}


/**
 * Word-wraps a full event (`date_label:` in bold `700` + `body_text` in medium `500`) across as
 * many lines as needed within `arg3_max_w` pixels with zero truncation.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {string} arg1_date_label
 * @param {string} arg2_body_text
 * @param {number} arg3_max_w
 * @param {number} arg4_font_sz
 *
 * @returns {{ lines: WrappedEventLine[]; overflow_x: boolean }}
 */
function wrapEventLinesNoTruncate (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_date_label: string,
  arg2_body_text: string,
  arg3_max_w: number,
  arg4_font_sz: number
): { lines: WrappedEventLine[]; overflow_x: boolean } {
  //Convert from parameters
  let body_text = String(arg2_body_text || '').trim()
  let ctx = arg0_ctx
  let date_label = String(arg1_date_label || '').trim()
  let font_sz = arg4_font_sz
  let max_w = Math.max(24, arg3_max_w)

  //Declare local instance variables
  let body_words = body_text ? body_text.split(/\s+/) : []
  let cur_body = ''
  let cur_date = ''
  let cur_date_w = 0
  let date_words = date_label ? `${date_label}:`.split(/\s+/) : []
  let lines: WrappedEventLine[] = []
  let overflow_x = false

  //Function body
  //1. Measure and wrap bold date prefix tokens
  if (date_words.length > 0) {
    ctx.font = `700 ${font_sz}px ${FONT_FAMILY}`
    for (let i = 0; i < date_words.length; i++) {
      let w = date_words[i]
      let test = cur_date ? `${cur_date} ${w}` : w
      let test_w = ctx.measureText(test).width
      if (test_w <= max_w || !cur_date) {
        if (!cur_date && test_w > max_w)
          overflow_x = true
        cur_date = test
        cur_date_w = test_w
      } else {
        lines.push({ body_text: '', date_text: cur_date, date_w: cur_date_w })
        cur_date = w
        cur_date_w = ctx.measureText(w).width
        if (cur_date_w > max_w)
          overflow_x = true
      }
    }
  }

  //2. Measure and wrap medium body text tokens (continuing inline after the bold date prefix)
  if (body_words.length > 0) {
    ctx.font = `500 ${font_sz}px ${FONT_FAMILY}`
    for (let i = 0; i < body_words.length; i++) {
      let w = body_words[i]
      if (cur_date) {
        let candidate = cur_body ? `${cur_body} ${w}` : ` ${w}`
        let candidate_w = cur_date_w + ctx.measureText(candidate).width
        if (candidate_w <= max_w) {
          cur_body = candidate
        } else {
          lines.push({ body_text: cur_body, date_text: cur_date, date_w: cur_date_w })
          cur_date = ''
          cur_date_w = 0
          cur_body = w
          if (ctx.measureText(w).width > max_w)
            overflow_x = true
        }
      } else {
        let test = cur_body ? `${cur_body} ${w}` : w
        let test_w = ctx.measureText(test).width
        if (test_w <= max_w || !cur_body) {
          if (!cur_body && test_w > max_w)
            overflow_x = true
          cur_body = test
        } else {
          lines.push({ body_text: cur_body, date_text: '', date_w: 0 })
          cur_body = w
          if (ctx.measureText(w).width > max_w)
            overflow_x = true
        }
      }
    }
  }

  if (cur_date || cur_body)
    lines.push({ body_text: cur_body, date_text: cur_date, date_w: cur_date_w })

  //Return statement
  return { lines, overflow_x }
}
