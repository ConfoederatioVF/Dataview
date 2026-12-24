/**
 * Canvas 2D renderer for the Overlay Graph "Top 10 Economies by Sectoral Breakdown" chart.
 *
 * Renders a 100% horizontal stacked bar chart with **World pinned at the top**, followed by
 * the Top N economies by GDP (PPP). Active-workforce segments follow Dataview's canonical
 * sector palette: Agriculture (`#8c510a`), Informal Labour (`#457b9d`),
 * Manufacturing (`#2a9d8f`), and Services (`#e76f51`).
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
  let rows: EvaluatedSectorBarItem[] = []
  if (frame?.world)
    rows.push(frame.world)
  if (frame?.polities) {
    for (let i = 0; i < frame.polities.length; i++)
      rows.push(frame.polities[i])
  }

  //Guard clauses
  if (rows.length === 0) {
    ctx.textBaseline = 'top'
    ctx.textAlign = 'left'
    ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
    drawCrispText(ctx, opts.title, bar_x0, box.y + reserve_y + 1, palette.font_css, palette, halo)
    ctx.font = `500 ${tick_sz}px ${FONT_FAMILY}`
    drawCrispText(ctx, opts.noDataLabel, bar_x0, box.y + reserve_y + title_sz + 14, palette.muted_font_css, palette, halo)
    return
  }

  //Function body
  //Title
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
  drawCrispText(ctx, opts.title, bar_x0, box.y + reserve_y + 1, palette.font_css, palette, halo)

  //Compact inline 4-sector legend row directly beneath the title
  let leg_y = box.y + reserve_y + title_sz + 5
  let leg_font = Math.max(7.2, Math.round(8.2*scale))
  let leg_items = [
    { color: sec_colours.agriculture, label: opts.sectorLabels.agriculture },
    { color: sec_colours.informal_labour, label: opts.sectorLabels.informal },
    { color: sec_colours.manufacturing, label: opts.sectorLabels.manufacturing },
    { color: sec_colours.services, label: opts.sectorLabels.services },
  ]
  ctx.font = `600 ${leg_font}px ${FONT_FAMILY}`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  let lx = bar_x0
  let max_leg_x = box.x + box.w - 4
  for (let i = 0; i < leg_items.length; i++) {
    let li = leg_items[i]
    let txt_w = ctx.measureText(li.label).width
    if (lx + 10 + txt_w > max_leg_x && i > 0)
      break
    ctx.fillStyle = li.color
    ctx.fillRect(lx, leg_y + 1, 7, 7)
    drawCrispText(ctx, li.label, lx + 10, leg_y + 4.5, palette.muted_font_css, palette, halo)
    lx += 10 + txt_w + 8
  }

  let top_y = leg_y + leg_font + 6
  let pad_bottom = Math.round(15*scale)
  let plot_h = Math.max(28, box.y + box.h - top_y - pad_bottom)
  let label_col_w = Math.max(44, opts.axisPadLeft - 4)
  let max_fit_w = Math.max(36, box.x + box.w - bar_x0 - 6)
  let bar_max_w = Math.max(36, Math.min(max_fit_w, opts.alignedPlotW))

  //Vertical % gridlines + bottom ticks (0%, 25%, 50%, 75%, 100%)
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

  let has_world = Boolean(frame?.world)
  let divider_gap = has_world && rows.length > 1 ? 5 : 0
  let usable_h = Math.max(20, plot_h - divider_gap)
  let n = rows.length
  let row_h = usable_h/n
  let bar_h = Math.max(3, Math.min(row_h*0.72, row_h - 1.5))
  let fit_font = Math.max(7.5, Math.min(Math.round(9.4*scale), row_h*0.84))
  let bar_alpha = Math.max(0.25, Math.min(1, app.barOpacity))

  ctx.textBaseline = 'middle'

  for (let i = 0; i < n; i++) {
    let row = rows[i]
    let extra_y = (has_world && i > 0) ? divider_gap : 0
    let ry = top_y + i*row_h + extra_y
    let cy = ry + row_h*0.5
    let by = ry + (row_h - bar_h)*0.5

    //Draw subtle separator beneath World (row 0)
    if (has_world && i === 0 && n > 1) {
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

    //Stacked 100% segments: Agriculture, Informal, Manufacturing, Services
    let segs = [
      { color: sec_colours.agriculture, pct: row.agriculture },
      { color: sec_colours.informal_labour, pct: row.informal_labour },
      { color: sec_colours.manufacturing, pct: row.manufacturing },
      { color: sec_colours.services, pct: row.services },
    ]
    let cur_x = bar_x0 + 1
    ctx.save()
    ctx.globalAlpha = bar_alpha
    for (let s = 0; s < segs.length; s++) {
      let seg = segs[s]
      if (seg.pct <= 0)
        continue
      let sw = (seg.pct/100)*Math.max(1, bar_max_w - 1)
      ctx.fillStyle = seg.color
      ctx.fillRect(cur_x, by, sw, bar_h)
      cur_x += sw
    }
    ctx.restore()

    //Crisp subtle white outline around World's stacked bar to distinguish row 0
    if (row.is_world) {
      ctx.strokeStyle = palette.font_css
      ctx.globalAlpha = 0.65
      ctx.lineWidth = 0.9
      ctx.strokeRect(bar_x0 + 1, by, Math.max(1, bar_max_w - 1), bar_h)
      ctx.globalAlpha = 1
    }

    //Entity short name on left
    ctx.font = `${row.is_world ? '700' : '600'} ${fit_font}px ${FONT_FAMILY}`
    ctx.textAlign = 'right'
    let trimmed_name = truncateOverlayText(ctx, row.short_name, label_col_w - 4)
    drawCrispText(ctx, trimmed_name, bar_x0 - 4, cy, palette.font_css, palette, halo)

    opts.hitTargets.push({
      color: row.is_world ? '#ffffff' : row.color,
      detailLines: [
        ...(row.is_world ? [] : [`GDP #${row.rank}: ${formatEuropeanAbbrev(row.gdp, 2)} FY$2000`]),
        `${opts.sectorLabels.agriculture}: ${formatEuropeanPercent(row.agriculture, 1)} · ${opts.sectorLabels.informal}: ${formatEuropeanPercent(row.informal_labour, 1)}`,
        `${opts.sectorLabels.manufacturing}: ${formatEuropeanPercent(row.manufacturing, 1)} · ${opts.sectorLabels.services}: ${formatEuropeanPercent(row.services, 1)}`,
      ],
      quadrant: opts.quadrant as any,
      rect: { h: Math.max(6, row_h), w: box.w, x: box.x, y: ry },
      title: row.full_name,
    })
  }
}
