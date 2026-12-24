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

interface WrappedEventBlock {
  entry: EvaluatedEventEntry
  lines: string[]
  total_h: number
}

let FONT_FAMILY = 'Karla, -apple-system, BlinkMacSystemFont, sans-serif'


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
  //Body cell event text is enlarged by 1,5x while the "Historical Events" panel title remains unchanged
  let text_font_sz = Math.max(11.4, Math.round(8.8*1.5*scale))
  let line_h = Math.round(text_font_sz*1.30)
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

    ctx.font = `500 ${text_font_sz}px ${FONT_FAMILY}`
    let visible_blocks: WrappedEventBlock[] = []
    let used_h = 0

    let max_wrap_lines = inner_h >= line_h*8 ? 5 : 4

    for (let i = col.items.length - 1; i >= 0; i--) {
      let ev = col.items[i]
      let clean_text = formatEventBodyText(ev.text)
      let full_line = `${ev.date_label}: ${clean_text}`
      let wrapped = wrapTextLines(ctx, full_line, inner_w, max_wrap_lines)
      let block_h = wrapped.length*line_h
      let needed = block_h + (visible_blocks.length > 0 ? item_gap : 0)

      if (used_h + needed > inner_h && visible_blocks.length > 0)
        break

      visible_blocks.push({
        entry: ev,
        lines: wrapped,
        total_h: block_h,
      })
      used_h += needed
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
        let line_str = blk.lines[l]
        let ly = cur_y + l*line_h
        if (l === 0) {
          let sep_idx = line_str.indexOf(': ')
          if (sep_idx > 0) {
            let date_part = line_str.slice(0, sep_idx + 1)
            let rest_part = line_str.slice(sep_idx + 1)
            ctx.font = `700 ${text_font_sz}px ${FONT_FAMILY}`
            drawCrispText(ctx, date_part, inner_x, ly, col.color, table_palette, use_halo)
            let date_w = ctx.measureText(date_part).width
            ctx.font = `500 ${text_font_sz}px ${FONT_FAMILY}`
            drawCrispText(ctx, rest_part, inner_x + date_w, ly, body_text_col, table_palette, use_halo)
          } else {
            ctx.font = `700 ${text_font_sz}px ${FONT_FAMILY}`
            drawCrispText(ctx, line_str, inner_x, ly, col.color, table_palette, use_halo)
          }
        } else {
          ctx.font = `500 ${text_font_sz}px ${FONT_FAMILY}`
          drawCrispText(ctx, line_str, inner_x, ly, body_text_col, table_palette, use_halo)
        }
      }
      ctx.restore()

      opts.hitTargets.push({
        color: col.color,
        detailLines: [
          col.label,
          formatEventBodyText(blk.entry.text),
        ],
        quadrant: opts.quadrant as any,
        rect: { h: blk.total_h + 2, w: inner_w, x: inner_x, y: cur_y },
        title: blk.entry.date_label,
      })

      cur_y += blk.total_h + item_gap
    }

    ctx.restore()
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
 * Word-wraps a string into at most `arg3_max_lines` lines fitting within `arg2_max_w` pixels,
 * truncating overflow cleanly with a trailing full stop `.`.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {string} arg1_text
 * @param {number} arg2_max_w
 * @param {number} arg3_max_lines
 *
 * @returns {string[]}
 */
function wrapTextLines (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_text: string,
  arg2_max_w: number,
  arg3_max_lines: number
): string[] {
  //Convert from parameters
  let ctx = arg0_ctx
  let max_lines = Math.max(1, arg3_max_lines)
  let max_w = Math.max(24, arg2_max_w)
  let text = arg1_text

  //Declare local instance variables
  let current = ''
  let lines: string[] = []
  let words = text.split(/\s+/)

  //Function body
  for (let i = 0; i < words.length; i++) {
    let w = words[i]
    let test = current ? `${current} ${w}` : w
    if (ctx.measureText(test).width <= max_w || !current) {
      current = test
    } else {
      lines.push(current)
      current = w
      if (lines.length === max_lines - 1) {
        let remaining = words.slice(i).join(' ')
        if (ctx.measureText(remaining).width > max_w) {
          let trimmed = remaining
          while (trimmed.length > 4 && ctx.measureText(`${trimmed}.`).width > max_w)
            trimmed = trimmed.slice(0, -1)
          current = `${trimmed.replace(/[\s.,;:-]+$/, '')}.`
        } else {
          current = remaining
        }
        break
      }
    }
  }
  if (current)
    lines.push(current)

  //Return statement
  return lines
}
