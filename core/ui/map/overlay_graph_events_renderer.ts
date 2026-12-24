/**
 * Canvas 2D renderer for the Overlay Graph adjustable-width Historical Events box.
 *
 * Displays Wikipedia timeline events synchronised with `currentYear`, dynamically
 * word-wrapped to the slot's adjustable pixel width and colour-coded by category:
 * - Salmon (`#fa8072`): Politics & diplomacy
 * - Green  (`#4ade80`): Society & culture
 * - Cyan   (`#38bdf8`): Inventions & discoveries
 *
 * @module core/ui/map/overlay_graph_events_renderer
 */

import { OVERLAY_GRAPH_CONFIG } from '@common'
import type { OverlayGraphConfig } from '@framework/geopng/types.ts'
import type { EvaluatedEventEntry } from '@framework/overlay_graph/overlay_graph_extra_client.ts'
import {
  drawCrispText,
  type OverlayGraphResolvedPalette,
} from './overlay_graph_draw_utils.ts'
import type { OverlayGraphQuadrantBox } from './overlay_graph_layout.ts'
import type { OverlayGraphHitTarget } from './overlay_graph_renderer.ts'

export interface EventLegendLabels {
  inventions: string
  politics: string
  society: string
}

export interface EventsRenderOptions {
  config: OverlayGraphConfig
  eventLabels: EventLegendLabels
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
  color: string
  entry: EvaluatedEventEntry
  lines: string[]
  total_h: number
}

let FONT_FAMILY = 'Karla, -apple-system, BlinkMacSystemFont, sans-serif'


/**
 * Renders the chronological, dynamically word-wrapped Wikipedia Historical Events box onto Canvas 2D.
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
  let halo = app.showTextHalo
  let pad_x = 6
  let palette = opts.palette
  let reserve_y = opts.topReserveHeight || 0
  let scale = opts.scale
  let title_sz = Math.round(11*scale)

  let resolveCategoryColour = (arg0_cat: 0 | 1 | 2): string => {
    if (arg0_cat === 2)
      return opts.isLightMode ? '#0284c7' : cat_colours.inventions
    if (arg0_cat === 1)
      return opts.isLightMode ? '#15803d' : cat_colours.society
    return opts.isLightMode ? '#dc2626' : cat_colours.politics
  }

  //Function body
  //Header title
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
  drawCrispText(ctx, opts.title, box.x + pad_x, box.y + reserve_y + 1, palette.font_css, palette, halo)

  //Compact category colour legend beneath header
  let leg_y = box.y + reserve_y + title_sz + 5
  let leg_font = Math.max(7.2, Math.round(8.2*scale))
  let leg_items: Array<{ color: string; label: string }> = [
    { color: resolveCategoryColour(0), label: opts.eventLabels.politics },
    { color: resolveCategoryColour(1), label: opts.eventLabels.society },
    { color: resolveCategoryColour(2), label: opts.eventLabels.inventions },
  ]
  ctx.font = `600 ${leg_font}px ${FONT_FAMILY}`
  ctx.textBaseline = 'middle'
  let lx = box.x + pad_x
  let max_lx = box.x + box.w - pad_x
  for (let i = 0; i < leg_items.length; i++) {
    let li = leg_items[i]
    let tw = ctx.measureText(li.label).width
    if (lx + 9 + tw > max_lx && i > 0)
      break
    ctx.fillStyle = li.color
    ctx.beginPath()
    ctx.arc(lx + 3.5, leg_y + 4, 3, 0, Math.PI*2)
    ctx.fill()
    drawCrispText(ctx, li.label, lx + 9, leg_y + 4, li.color, palette, halo)
    lx += 9 + tw + 9
  }

  let body_top = leg_y + leg_font + 6
  let body_h = Math.max(24, box.y + box.h - body_top - 4)
  let body_w = Math.max(60, box.w - pad_x*2)

  //Subtle divider rule below header
  ctx.strokeStyle = palette.axis_css
  ctx.globalAlpha = 0.5
  ctx.lineWidth = 0.8
  ctx.beginPath()
  ctx.moveTo(box.x + pad_x, Math.round(body_top - 3) + 0.5)
  ctx.lineTo(box.x + box.w - pad_x, Math.round(body_top - 3) + 0.5)
  ctx.stroke()
  ctx.globalAlpha = 1

  if (!events || events.length === 0) {
    ctx.font = `500 ${Math.round(9*scale)}px ${FONT_FAMILY}`
    ctx.textBaseline = 'top'
    drawCrispText(ctx, opts.noDataLabel, box.x + pad_x, body_top + 4, palette.muted_font_css, palette, halo)
    return
  }

  //Word-wrap newest events from bottom upward until box height is filled
  let text_font_sz = Math.max(8, Math.round(9.4*scale))
  let line_h = Math.round(text_font_sz*1.32)
  let item_gap = Math.round(4.5*scale)
  let indent_bar_w = 3
  let text_avail_w = Math.max(40, body_w - indent_bar_w - 6)

  ctx.font = `600 ${text_font_sz}px ${FONT_FAMILY}`

  let visible_blocks: WrappedEventBlock[] = []
  let used_h = 0

  for (let i = events.length - 1; i >= 0; i--) {
    let ev = events[i]
    let cat_col = resolveCategoryColour(ev.category)
    let clean_text = ev.text.replace(/\s*—\s*/g, ': ')
    let full_line = `${ev.date_label}: ${clean_text}`
    let wrapped = wrapTextLines(ctx, full_line, text_avail_w, 3)
    let block_h = wrapped.length*line_h
    let needed = block_h + (visible_blocks.length > 0 ? item_gap : 0)

    if (used_h + needed > body_h && visible_blocks.length > 0)
      break

    visible_blocks.push({
      color: cat_col,
      entry: ev,
      lines: wrapped,
      total_h: block_h,
    })
    used_h += needed
  }

  //Reverse so chronological order reads top-to-bottom (oldest at top, latest event at bottom)
  visible_blocks.reverse()

  ctx.save()
  ctx.beginPath()
  ctx.rect(box.x, body_top - 1, box.w, body_h + 2)
  ctx.clip()

  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  let cur_y = body_top + Math.max(0, body_h - used_h)
  let total_visible = visible_blocks.length

  for (let i = 0; i < total_visible; i++) {
    let blk = visible_blocks[i]
    let age_frac = total_visible > 1 ? i/(total_visible - 1) : 1
    let alpha = blk.entry.is_recent ? 1.0 : (0.64 + age_frac*0.36)
    let bx = box.x + pad_x

    ctx.save()
    ctx.globalAlpha = alpha

    //Left category accent bar
    ctx.fillStyle = blk.color
    ctx.fillRect(bx, cur_y + 1, indent_bar_w, Math.max(6, blk.total_h - 2))

    //Draw wrapped lines (first line renders bold date tag in category colour, body in category-tinted readable text)
    let tx = bx + indent_bar_w + 5
    for (let l = 0; l < blk.lines.length; l++) {
      let line_str = blk.lines[l]
      let ly = cur_y + l*line_h
      if (l === 0) {
        let sep_idx = line_str.indexOf(': ')
        if (sep_idx > 0) {
          let yr_part = line_str.slice(0, sep_idx + 1)
          let rest_part = line_str.slice(sep_idx + 1)
          ctx.font = `700 ${text_font_sz}px ${FONT_FAMILY}`
          drawCrispText(ctx, yr_part, tx, ly, blk.color, palette, halo)
          let yr_w = ctx.measureText(yr_part).width
          ctx.font = `500 ${text_font_sz}px ${FONT_FAMILY}`
          drawCrispText(ctx, rest_part, tx + yr_w, ly, blk.color, palette, halo)
        } else {
          ctx.font = `600 ${text_font_sz}px ${FONT_FAMILY}`
          drawCrispText(ctx, line_str, tx, ly, blk.color, palette, halo)
        }
      } else {
        ctx.font = `500 ${text_font_sz}px ${FONT_FAMILY}`
        drawCrispText(ctx, line_str, tx, ly, blk.color, palette, halo)
      }
    }
    ctx.restore()

    let cat_name = blk.entry.category === 2
      ? opts.eventLabels.inventions
      : (blk.entry.category === 1 ? opts.eventLabels.society : opts.eventLabels.politics)

    opts.hitTargets.push({
      color: blk.color,
      detailLines: [
        cat_name,
        blk.entry.text.replace(/\s*—\s*/g, ': '),
      ],
      quadrant: opts.quadrant as any,
      rect: { h: blk.total_h + 2, w: body_w, x: bx, y: cur_y },
      title: blk.entry.date_label,
    })

    cur_y += blk.total_h + item_gap
  }

  ctx.restore()
}


/**
 * Word-wraps a string into at most `arg3_max_lines` lines fitting within `arg2_max_w` pixels.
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
  let max_w = Math.max(30, arg2_max_w)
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
