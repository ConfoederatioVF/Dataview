/**
 * Canvas 2D renderer for the Overlay Graph "Top 10 Economies by Sectoral Breakdown" chart.
 *
 * Renders a 100% horizontal stacked bar chart with **World pinned at the top**, followed by
 * the Top N economies by GDP (PPP). Automatically switches the Top N rows beneath World into a
 * clean two-column overflow layout whenever items exceed single-column legibility height.
 *
 * @module core/ui/map/overlay_graph_sectors_renderer
 */

import { OVERLAY_GRAPH_CONFIG } from '@common'
import type { OverlayGraphConfig } from '@framework/geopng/types.ts'
import { formatEuropeanAbbrev, formatEuropeanPercent } from '@framework/overlay_graph/overlay_graph_client.ts'
import type { EvaluatedSectorBarItem, EvaluatedSectorsFrame } from '@framework/overlay_graph/overlay_graph_extra_client.ts'
import {
  drawCrispText,
  type OverlayGraphResolvedPalette,
} from './overlay_graph_draw_utils.ts'
import {
  truncateOverlayText,
  type OverlayGraphQuadrantBox,
} from './overlay_graph_layout.ts'
import type { OverlayGraphHitTarget } from './overlay_graph_renderer.ts'

export interface SectorLegendLabels {
  agriculture: string
  informal: string
  manufacturing: string
  services: string
}

export interface SectorsRenderOptions {
  alignedPlotW: number
  axisPadLeft: number
  config: OverlayGraphConfig
  hitTargets: OverlayGraphHitTarget[]
  isLightMode: boolean
  noDataLabel: string
  palette: OverlayGraphResolvedPalette
  quadrant: string
  scale: number
  sectorLabels: SectorLegendLabels
  title: string
  topReserveHeight?: number
}

let FONT_FAMILY = 'Karla, -apple-system, BlinkMacSystemFont, sans-serif'


/**
 * Renders the 100% horizontal stacked Sectoral Breakdown chart (World pinned at top) onto Canvas 2D.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {OverlayGraphQuadrantBox} arg1_box
 * @param {EvaluatedSectorsFrame | null} arg2_frame
 * @param {SectorsRenderOptions} arg3_opts
 *
 * @returns {void}
 */
export function renderSectorsBarQuadrant (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_box: OverlayGraphQuadrantBox,
  arg2_frame: EvaluatedSectorsFrame | null,
  arg3_opts: SectorsRenderOptions
): void {
  //Convert from parameters
  let box = arg1_box
  let ctx = arg0_ctx
  let frame = arg2_frame
  let opts = arg3_opts

  //Declare local instance variables
  let app = opts.config.appearance
  let halo = app.showTextHalo
  let palette = opts.palette
  let reserve_y = opts.topReserveHeight || 0
  let scale = opts.scale
  let sec_colours = OVERLAY_GRAPH_CONFIG.sectorColours || {
    agriculture: '#8c510a',
    informal_labour: '#457b9d',
    manufacturing: '#2a9d8f',
    services: '#e76f51',
  }
  let tick_sz = Math.round(8.5*scale)
  let title_sz = Math.round(11*scale)

  let bar_x0 = box.x + opts.axisPadLeft
  let polities = frame?.polities || []
  let world_row = frame?.world || null
  let total_rows = (world_row ? 1 : 0) + polities.length

  //Guard clauses
  if (total_rows === 0) {
    ctx.textBaseline = 'top'
    ctx.textAlign = 'left'
    ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
    drawCrispText(ctx, opts.title, bar_x0, box.y + reserve_y + 1, palette.font_css, palette, halo)
    ctx.font = `500 ${tick_sz}px ${FONT_FAMILY}`
    drawCrispText(ctx, opts.noDataLabel, bar_x0, box.y + reserve_y + title_sz + 14, palette.muted_font_css, palette, halo)
    return
  }

  //Function body
  //Title (left-aligned across full box so long titles & 4-item legend never truncate)
  let hdr_x = box.x + 4
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
  drawCrispText(ctx, opts.title, hdr_x, box.y + reserve_y + 1, palette.font_css, palette, halo)

  //Resolve exact row-label font size underneath using configured target slot count so bars & legend stay consistent from 10000BC onward
  let leg_y = box.y + reserve_y + title_sz + 5
  let pad_bottom = Math.round(15*scale)
  let has_world = Boolean(world_row)
  let divider_gap = has_world ? 6 : 0
  let target_polity_slots = Math.max(polities.length, Math.max(1, opts.config.counts.sectors ?? 10))
  let target_total_slots = (has_world ? 1 : 0) + target_polity_slots
  let est_leg_h = Math.round(9.4*scale) + 8
  let est_plot_h = Math.max(28, box.y + box.h - (leg_y + est_leg_h) - pad_bottom)
  let est_row_h = Math.max(1, (est_plot_h - divider_gap)/target_total_slots)
  let label_font_sz = Math.max(7.5, Math.min(Math.round(9.4*scale), est_row_h*0.84))

  //Inline 4-sector square-swatch legend matching label text size underneath (wraps cleanly to 2x2 if narrow so Services is never clipped)
  let leg_font = Math.round(label_font_sz*10)/10
  let swatch_sz = Math.max(7, Math.round(label_font_sz))
  let leg_items = [
    { color: sec_colours.agriculture, label: opts.sectorLabels.agriculture },
    { color: sec_colours.informal_labour, label: opts.sectorLabels.informal },
    { color: sec_colours.manufacturing, label: opts.sectorLabels.manufacturing },
    { color: sec_colours.services, label: opts.sectorLabels.services },
  ]
  let max_leg_x = box.x + box.w - 4
  ctx.font = `600 ${leg_font}px ${FONT_FAMILY}`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  let lx = hdr_x
  let ly_row = leg_y
  let leg_row_h = Math.max(swatch_sz + 3, Math.round(leg_font + 4))
  let leg_rows = 1
  for (let i = 0; i < leg_items.length; i++) {
    let li = leg_items[i]
    let item_w = swatch_sz + 4 + ctx.measureText(li.label).width
    if (lx + item_w > max_leg_x && lx > hdr_x) {
      lx = hdr_x
      ly_row += leg_row_h
      leg_rows++
    }
    let cy = ly_row + leg_row_h*0.5
    ctx.fillStyle = li.color
    ctx.fillRect(lx, Math.round(cy - swatch_sz*0.5), swatch_sz, swatch_sz)
    drawCrispText(ctx, li.label, lx + swatch_sz + 4, cy, palette.muted_font_css, palette, halo)
    lx += item_w + 7
  }

  let top_y = leg_y + leg_rows*leg_row_h + 4
  let plot_h = Math.max(28, box.y + box.h - top_y - pad_bottom)
  let label_col_w = Math.max(44, opts.axisPadLeft - 4)
  let max_fit_w = Math.max(36, box.x + box.w - bar_x0 - 6)
  let bar_max_w = Math.max(36, Math.min(max_fit_w, opts.alignedPlotW))
  let bar_alpha = Math.max(0.25, Math.min(1, app.barOpacity))

  let drawStackedRow = (
    arg0_row: EvaluatedSectorBarItem,
    arg1_label_right_x: number,
    arg2_label_max_w: number,
    arg3_bar_x: number,
    arg4_bar_w: number,
    arg5_ry: number,
    arg6_row_h: number,
    arg7_fit_font: number,
    arg8_hit_x: number,
    arg9_hit_w: number
  ): void => {
    let bar_h = Math.max(3, Math.min(arg6_row_h*0.72, arg6_row_h - 1.5))
    let cy = arg5_ry + arg6_row_h*0.5
    let by = arg5_ry + (arg6_row_h - bar_h)*0.5
    let segs = [
      { color: sec_colours.agriculture, pct: arg0_row.agriculture },
      { color: sec_colours.informal_labour, pct: arg0_row.informal_labour },
      { color: sec_colours.manufacturing, pct: arg0_row.manufacturing },
      { color: sec_colours.services, pct: arg0_row.services },
    ]
    let cur_x = arg3_bar_x + 1
    let inner_bar_w = Math.max(1, arg4_bar_w - 1)
    ctx.save()
    ctx.globalAlpha = bar_alpha
    for (let s = 0; s < segs.length; s++) {
      let seg = segs[s]
      if (seg.pct <= 0)
        continue
      let sw = (seg.pct/100)*inner_bar_w
      ctx.fillStyle = seg.color
      ctx.fillRect(cur_x, by, sw, bar_h)
      cur_x += sw
    }
    ctx.restore()

    if (arg0_row.is_world) {
      ctx.strokeStyle = palette.font_css
      ctx.globalAlpha = 0.65
      ctx.lineWidth = 0.9
      ctx.strokeRect(arg3_bar_x + 1, by, inner_bar_w, bar_h)
      ctx.globalAlpha = 1
    }

    ctx.font = `${arg0_row.is_world ? '700' : '600'} ${arg7_fit_font}px ${FONT_FAMILY}`
    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    let trimmed_name = truncateOverlayText(ctx, arg0_row.short_name, Math.max(16, arg2_label_max_w - 4))
    drawCrispText(ctx, trimmed_name, arg1_label_right_x - 4, cy, palette.font_css, palette, halo)

    opts.hitTargets.push({
      color: arg0_row.is_world ? '#ffffff' : arg0_row.color,
      detailLines: [
        ...(arg0_row.is_world ? [] : [`GDP #${arg0_row.rank}: ${formatEuropeanAbbrev(arg0_row.gdp, 2)} FY$2000`]),
        `${opts.sectorLabels.agriculture}: ${formatEuropeanPercent(arg0_row.agriculture, 1)} · ${opts.sectorLabels.informal}: ${formatEuropeanPercent(arg0_row.informal_labour, 1)}`,
        `${opts.sectorLabels.manufacturing}: ${formatEuropeanPercent(arg0_row.manufacturing, 1)} · ${opts.sectorLabels.services}: ${formatEuropeanPercent(arg0_row.services, 1)}`,
      ],
      quadrant: opts.quadrant as any,
      rect: { h: Math.max(6, arg6_row_h), w: arg9_hit_w, x: arg8_hit_x, y: arg5_ry },
      title: arg0_row.full_name,
    })
  }

  let single_col_row_h = Math.max(1, (plot_h - divider_gap)/target_total_slots)
  let use_two_cols = single_col_row_h < 11*scale && polities.length >= 6 && box.w >= 240

  if (use_two_cols) {
    //Pinned full-width World row at top + 2-column overflow grid for Top N economies beneath
    let world_h = has_world ? Math.max(12, Math.min(18*scale, plot_h*0.18)) : 0
    let body_top = top_y + (has_world ? world_h + divider_gap : 0)
    let body_h = Math.max(20, top_y + plot_h - body_top)

    if (world_row) {
      let w_font = Math.max(7.8, Math.min(Math.round(9.4*scale), world_h*0.82))
      drawStackedRow(world_row, bar_x0, label_col_w, bar_x0, bar_max_w, top_y, world_h, w_font, box.x, box.w)
      let sep_y = Math.round(top_y + world_h + divider_gap*0.5) + 0.5
      ctx.strokeStyle = palette.axis_css
      ctx.globalAlpha = 0.55
      ctx.lineWidth = 0.8
      ctx.beginPath()
      ctx.moveTo(box.x + 4, sep_y)
      ctx.lineTo(bar_x0 + bar_max_w, sep_y)
      ctx.stroke()
      ctx.globalAlpha = 1
    }

    let col_gap = 10
    let total_span_x = box.x + 2
    let total_span_w = Math.max(120, (bar_x0 + bar_max_w) - total_span_x)
    let half_col_w = Math.floor((total_span_w - col_gap)/2)
    let sub_lbl_w = Math.max(42, Math.min(Math.floor(half_col_w*0.44), Math.round(72*scale)))
    let sub_bar_w = Math.max(28, half_col_w - sub_lbl_w)
    let per_col = Math.ceil(target_polity_slots/2)
    let row_h = body_h/Math.max(1, per_col)
    let fit_font = Math.max(7.4, Math.min(Math.round(9.0*scale), row_h*0.84))

    for (let col_i = 0; col_i < 2; col_i++) {
      let cx = total_span_x + col_i*(half_col_w + col_gap)
      let bx = cx + sub_lbl_w

      //Column vertical baseline + 0% / 50% / 100% ticks
      ctx.strokeStyle = palette.axis_css
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(Math.round(bx) + 0.5, body_top)
      ctx.lineTo(Math.round(bx) + 0.5, body_top + body_h)
      ctx.stroke()

      let sub_ticks = [0, 50, 100]
      ctx.font = `500 ${Math.max(7, Math.round(7.8*scale))}px ${FONT_FAMILY}`
      ctx.textBaseline = 'top'
      for (let ti = 0; ti < sub_ticks.length; ti++) {
        let tv = sub_ticks[ti]
        let gx = bx + (tv/100)*sub_bar_w
        if (app.showGridlines && tv === 50) {
          let gx_snap = Math.floor(gx + 1e-6) + 0.5
          ctx.strokeStyle = palette.grid_css
          ctx.lineWidth = 0.75
          ctx.beginPath()
          ctx.moveTo(gx_snap, body_top)
          ctx.lineTo(gx_snap, body_top + body_h)
          ctx.stroke()
        }
        ctx.textAlign = ti === 0 ? 'left' : (ti === 2 ? 'right' : 'center')
        drawCrispText(ctx, `${tv}%`, gx, body_top + body_h + 3, palette.muted_font_css, palette, halo)
      }

      let start_r = col_i*per_col
      let end_r = Math.min(polities.length, start_r + per_col)
      for (let idx = start_r; idx < end_r; idx++) {
        let ry = body_top + (idx - start_r)*row_h
        drawStackedRow(polities[idx], bx, sub_lbl_w, bx, sub_bar_w, ry, row_h, fit_font, cx, half_col_w)
      }
    }
    return
  }

  //Standard single-column layout when all rows fit comfortably
  let pct_ticks = [0, 25, 50, 75, 100]
  ctx.font = `500 ${tick_sz}px ${FONT_FAMILY}`
  ctx.textBaseline = 'top'
  for (let i = 0; i < pct_ticks.length; i++) {
    let tv = pct_ticks[i]
    let gx = bar_x0 + (tv/100)*bar_max_w
    if (app.showGridlines && tv > 0 && tv < 100) {
      ctx.strokeStyle = palette.grid_css
      ctx.lineWidth = 0.75
      ctx.beginPath()
      ctx.moveTo(Math.round(gx) + 0.5, top_y)
      ctx.lineTo(Math.round(gx) + 0.5, top_y + plot_h)
      ctx.stroke()
    }
    ctx.textAlign = i === 0 ? 'left' : (i === pct_ticks.length - 1 ? 'right' : 'center')
    drawCrispText(ctx, `${tv}%`, gx, top_y + plot_h + 3, palette.muted_font_css, palette, halo)
  }

  //Left vertical baseline
  ctx.strokeStyle = palette.axis_css
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(Math.round(bar_x0) + 0.5, top_y)
  ctx.lineTo(Math.round(bar_x0) + 0.5, top_y + plot_h)
  ctx.stroke()

  let rows: EvaluatedSectorBarItem[] = world_row ? [world_row, ...polities] : polities
  let n = rows.length
  let usable_h = Math.max(20, plot_h - divider_gap)
  let row_h = usable_h/Math.max(1, target_total_slots)
  let fit_font = Math.max(7.5, Math.min(Math.round(9.4*scale), row_h*0.84))

  for (let i = 0; i < n; i++) {
    let row = rows[i]
    let extra_y = (has_world && i > 0) ? divider_gap : 0
    let ry = top_y + i*row_h + extra_y

    if (has_world && i === 0) {
      let sep_y = Math.round(ry + row_h + divider_gap*0.5) + 0.5
      ctx.strokeStyle = palette.axis_css
      ctx.globalAlpha = 0.55
      ctx.lineWidth = 0.8
      ctx.beginPath()
      ctx.moveTo(box.x + 4, sep_y)
      ctx.lineTo(bar_x0 + bar_max_w, sep_y)
      ctx.stroke()
      ctx.globalAlpha = 1
    }

    drawStackedRow(row, bar_x0, label_col_w, bar_x0, bar_max_w, ry, row_h, fit_font, box.x, box.w)
  }
}
