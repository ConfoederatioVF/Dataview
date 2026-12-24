/**
 * Canvas 2D renderer for the Overlay Graph "Top 10 Population Pyramids + World" chart.
 *
 * Plots 11 superimposed hollow pyramid outlines (Top 10 polities by total population + World)
 * on a symmetric proportional (%) horizontal axis (Male left, Female right, 17 uniform 5-year
 * age bands `0–4` to `80+`). World is always rendered crisply in white (`#ffffff`) on top,
 * and every outline carries a colour-coded country label on the right-hand legend lane.
 *
 * @module core/ui/map/overlay_graph_pyramid_renderer
 */

import type { OverlayGraphConfig } from '@framework/geopng/types.ts'
import { formatEuropeanAbbrev, formatEuropeanPercent } from '@framework/overlay_graph/overlay_graph_client.ts'
import type { EvaluatedPyramidEntity, EvaluatedPyramidsFrame } from '@framework/overlay_graph/overlay_graph_extra_client.ts'
import {
  drawCrispText,
  ensureLegibleStrokeColour,
  type OverlayGraphResolvedPalette,
} from './overlay_graph_draw_utils.ts'
import {
  truncateOverlayText,
  type OverlayGraphQuadrantBox,
} from './overlay_graph_layout.ts'
import type { OverlayGraphHitTarget } from './overlay_graph_renderer.ts'

export interface PyramidRenderOptions {
  alignedPlotW: number
  axisPadLeft: number
  config: OverlayGraphConfig
  femaleLabel: string
  hitTargets: OverlayGraphHitTarget[]
  isLightMode: boolean
  maleLabel: string
  noDataLabel: string
  palette: OverlayGraphResolvedPalette
  quadrant: string
  scale: number
  title: string
  topReserveHeight?: number
}

let AGE_AXIS_TICKS: Array<{ band_idx: number; label: string }> = [
  { band_idx: 0, label: '0' },
  { band_idx: 4, label: '20' },
  { band_idx: 8, label: '40' },
  { band_idx: 12, label: '60' },
  { band_idx: 16, label: '80+' },
]
let FONT_FAMILY = 'Karla, -apple-system, BlinkMacSystemFont, sans-serif'


/**
 * Renders the proportional hollow-outline Top 10 Population Pyramids + World chart onto Canvas 2D.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {OverlayGraphQuadrantBox} arg1_box
 * @param {EvaluatedPyramidsFrame | null} arg2_frame
 * @param {PyramidRenderOptions} arg3_opts
 *
 * @returns {void}
 */
export function renderPopulationPyramidsQuadrant (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_box: OverlayGraphQuadrantBox,
  arg2_frame: EvaluatedPyramidsFrame | null,
  arg3_opts: PyramidRenderOptions
): void {
  //Convert from parameters
  let box = arg1_box
  let ctx = arg0_ctx
  let frame = arg2_frame
  let opts = arg3_opts

  //Declare local instance variables
  let app = opts.config.appearance
  let halo = app.showTextHalo
  let pad_left = opts.axisPadLeft
  let palette = opts.palette
  let reserve_y = opts.topReserveHeight || 0
  let scale = opts.scale
  let tick_sz = Math.round(8.5*scale)
  let title_sz = Math.round(11*scale)

  //Guard clauses
  if (!frame || (!frame.world && frame.polities.length === 0)) {
    ctx.textBaseline = 'top'
    ctx.textAlign = 'left'
    ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
    drawCrispText(ctx, opts.title, box.x + pad_left, box.y + reserve_y + 1, palette.font_css, palette, halo)
    ctx.font = `500 ${tick_sz}px ${FONT_FAMILY}`
    drawCrispText(ctx, opts.noDataLabel, box.x + pad_left, box.y + reserve_y + title_sz + 14, palette.muted_font_css, palette, halo)
    return
  }

  //Function body
  //Title
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
  drawCrispText(ctx, opts.title, box.x + pad_left, box.y + reserve_y + 1, palette.font_css, palette, halo)

  let avail_w = Math.max(80, box.w - pad_left - 2)
  let plot_w = Math.max(60, Math.min(Math.max(60, avail_w - 48), opts.alignedPlotW))
  let pad_top = reserve_y + title_sz + 14
  let pad_bottom = Math.round(17*scale)
  let plot_x = box.x + pad_left
  let plot_y = box.y + pad_top
  let plot_h = Math.max(40, box.h - pad_top - pad_bottom)
  let center_x = plot_x + plot_w*0.5
  let half_w = plot_w*0.5

  //Compute clean proportional horizontal ceiling (e.g. 6%, 8%, 10%, 12%, 15%, 20%)
  let raw_peak = Math.max(5, frame.max_cohort_pct*1.08)
  let axis_max_pct = raw_peak <= 6 ? 6 : (raw_peak <= 8 ? 8 : (raw_peak <= 10 ? 10 : (raw_peak <= 12 ? 12 : (raw_peak <= 15 ? 15 : 20))))
  let half_tick_pct = axis_max_pct/2

  let band_count = 17
  let band_h = plot_h/band_count
  let bandCenterY = (arg0_idx: number): number =>
    plot_y + plot_h - (arg0_idx + 0.5)*band_h

  //Subtle Male / Female side headers above plot
  ctx.font = `600 ${Math.max(7.5, Math.round(8.2*scale))}px ${FONT_FAMILY}`
  ctx.textBaseline = 'bottom'
  ctx.textAlign = 'right'
  drawCrispText(ctx, opts.maleLabel, center_x - 6, plot_y - 2, palette.muted_font_css, palette, halo)
  ctx.textAlign = 'left'
  drawCrispText(ctx, opts.femaleLabel, center_x + 6, plot_y - 2, palette.muted_font_css, palette, halo)

  //Horizontal gridlines + Y age ticks (0, 20, 40, 60, 80+)
  ctx.font = `500 ${tick_sz}px ${FONT_FAMILY}`
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  for (let i = 0; i < AGE_AXIS_TICKS.length; i++) {
    let tk = AGE_AXIS_TICKS[i]
    let py = bandCenterY(tk.band_idx)
    if (app.showGridlines && tk.band_idx > 0) {
      ctx.strokeStyle = palette.grid_css
      ctx.lineWidth = 0.75
      ctx.beginPath()
      ctx.moveTo(plot_x, Math.round(py) + 0.5)
      ctx.lineTo(plot_x + plot_w, Math.round(py) + 0.5)
      ctx.stroke()
    }
    drawCrispText(ctx, tk.label, plot_x - 4, py, palette.muted_font_css, palette, halo)
  }

  //Vertical symmetry gridlines (half-max & full-max on both sides) + bottom % ticks
  let x_tick_vals = [-axis_max_pct, -half_tick_pct, 0, half_tick_pct, axis_max_pct]
  ctx.textBaseline = 'top'
  for (let i = 0; i < x_tick_vals.length; i++) {
    let v = x_tick_vals[i]
    let px = center_x + (v/axis_max_pct)*half_w
    if (app.showGridlines && v !== 0) {
      ctx.strokeStyle = palette.grid_css
      ctx.lineWidth = 0.75
      ctx.beginPath()
      ctx.moveTo(Math.round(px) + 0.5, plot_y)
      ctx.lineTo(Math.round(px) + 0.5, plot_y + plot_h)
      ctx.stroke()
    }
    ctx.textAlign = i === 0 ? 'left' : (i === x_tick_vals.length - 1 ? 'right' : 'center')
    let abs_v = Math.abs(v)
    let lbl = abs_v === 0 ? '0%' : `${String(abs_v).replace('.', ',')}%`
    drawCrispText(ctx, lbl, px, plot_y + plot_h + 3, palette.muted_font_css, palette, halo)
  }

  //Axes: bottom baseline + central vertical 0% spine
  ctx.strokeStyle = palette.axis_css
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(plot_x, Math.round(plot_y + plot_h) + 0.5)
  ctx.lineTo(plot_x + plot_w, Math.round(plot_y + plot_h) + 0.5)
  ctx.moveTo(Math.round(center_x) + 0.5, plot_y)
  ctx.lineTo(Math.round(center_x) + 0.5, plot_y + plot_h)
  ctx.stroke()

  let base_lw = Math.max(0.8, Math.min(4.2, app.lineWidth || 1.6))

  //Draw polities back-to-front (lowest rank first), then World LAST in crisp white on top
  let drawHollowPyramidOutline = (
    arg0_entity: EvaluatedPyramidEntity,
    arg1_stroke: string,
    arg2_lw: number,
    arg3_alpha: number,
    arg4_with_dark_understroke: boolean
  ): void => {
    let ent = arg0_entity
    let buildSidePath = (arg0_sign: -1 | 1, arg1_pcts: number[]): void => {
      ctx.beginPath()
      //Close cleanly against bottom spine -> stepped/smoothed silhouette -> top spine
      let y_bot = plot_y + plot_h
      let x0 = center_x + arg0_sign*Math.min(1, (arg1_pcts[0] || 0)/axis_max_pct)*half_w
      ctx.moveTo(center_x, y_bot)
      ctx.lineTo(x0, y_bot)
      for (let b = 0; b < band_count; b++) {
        let bx = center_x + arg0_sign*Math.min(1, (arg1_pcts[b] || 0)/axis_max_pct)*half_w
        let by = bandCenterY(b)
        ctx.lineTo(bx, by)
      }
      let y_top = plot_y
      let x_top = center_x + arg0_sign*Math.min(1, (arg1_pcts[band_count - 1] || 0)/axis_max_pct)*half_w
      ctx.lineTo(x_top, y_top)
      ctx.lineTo(center_x, y_top)
      ctx.stroke()
    }

    ctx.save()
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    if (arg4_with_dark_understroke) {
      ctx.globalAlpha = 0.72
      ctx.strokeStyle = 'rgba(0,0,0,0.85)'
      ctx.lineWidth = arg2_lw + 1.8
      buildSidePath(-1, ent.male_pct)
      buildSidePath(1, ent.female_pct)
    }
    ctx.globalAlpha = arg3_alpha
    ctx.strokeStyle = arg1_stroke
    ctx.lineWidth = arg2_lw
    buildSidePath(-1, ent.male_pct)
    buildSidePath(1, ent.female_pct)
    ctx.restore()
  }

  ctx.save()
  ctx.beginPath()
  ctx.rect(plot_x - 2, plot_y - 2, plot_w + 4, plot_h + 4)
  ctx.clip()

  //1. Underlying horizontal stacked bars showing each Top-N country's proportional share of every global age/sex cohort
  //For cohort b, country k's segment width = (C_{k,b} / W_b) * x_world_px, filling cleanly inside the World outline.
  if (frame.world && frame.world.total_pop > 0 && frame.polities.length > 0) {
    let world_total = frame.world.total_pop
    let bar_alpha = Math.max(0.24, Math.min(0.52, (app.barOpacity ?? 0.72)*0.58))
    let rest_fill = opts.isLightMode ? 'rgba(15,15,15,0.09)' : 'rgba(255,255,255,0.09)'
    let bar_h = Math.max(1.5, band_h - 1.0)
    let pol_colours = frame.polities.map((arg0_p) =>
      app.strokeColourMode === 'custom'
        ? app.customStrokeColour
        : ensureLegibleStrokeColour(arg0_p.color, opts.isLightMode)
    )

    for (let b = 0; b < band_count; b++) {
      let row_y = plot_y + plot_h - (b + 1)*band_h + (band_h - bar_h)*0.5
      let w_m_pct = frame.world.male_pct[b] || 0
      let w_f_pct = frame.world.female_pct[b] || 0
      let w_m_px = Math.min(1, w_m_pct/axis_max_pct)*half_w
      let w_f_px = Math.min(1, w_f_pct/axis_max_pct)*half_w

      //Male (left) & Female (right) stacked country shares
      let acc_m_px = 0
      let acc_f_px = 0
      ctx.globalAlpha = bar_alpha
      for (let i = 0; i < frame.polities.length; i++) {
        let pol = frame.polities[i]
        let pop_ratio = pol.total_pop/world_total
        let c_m_world_pct = (pol.male_pct[b] || 0)*pop_ratio
        let c_f_world_pct = (pol.female_pct[b] || 0)*pop_ratio
        let seg_m_px = Math.max(0, Math.min(w_m_px - acc_m_px, (c_m_world_pct/axis_max_pct)*half_w))
        let seg_f_px = Math.max(0, Math.min(w_f_px - acc_f_px, (c_f_world_pct/axis_max_pct)*half_w))

        ctx.fillStyle = pol_colours[i]
        if (seg_m_px >= 0.4) {
          ctx.fillRect(center_x - acc_m_px - seg_m_px, row_y, seg_m_px, bar_h)
          acc_m_px += seg_m_px
        }
        if (seg_f_px >= 0.4) {
          ctx.fillRect(center_x + acc_f_px, row_y, seg_f_px, bar_h)
          acc_f_px += seg_f_px
        }
      }

      //Subtle Rest-of-World remainder up to the white World pyramid outline
      ctx.globalAlpha = 1
      ctx.fillStyle = rest_fill
      if (w_m_px - acc_m_px >= 0.5)
        ctx.fillRect(center_x - w_m_px, row_y, w_m_px - acc_m_px, bar_h)
      if (w_f_px - acc_f_px >= 0.5)
        ctx.fillRect(center_x + acc_f_px, row_y, w_f_px - acc_f_px, bar_h)
    }
    ctx.globalAlpha = 1
  }

  let legend_entries: Array<{
    color: string
    entity: EvaluatedPyramidEntity
    is_world: boolean
  }> = []

  //2. Hollow outlines for Top N polities (back-to-front) + World on top in crisp white
  for (let i = frame.polities.length - 1; i >= 0; i--) {
    let pol = frame.polities[i]
    let stroke_colour = app.strokeColourMode === 'custom'
      ? app.customStrokeColour
      : ensureLegibleStrokeColour(pol.color, opts.isLightMode)
    let lw = pol.rank <= 3 ? base_lw*1.15 : base_lw*0.92
    let alpha = pol.rank <= 3 ? 0.96 : 0.84
    drawHollowPyramidOutline(pol, stroke_colour, lw, alpha, false)
  }

  if (frame.world) {
    //World MUST ALWAYS be white (#ffffff), with subtle dark under-stroke so it stays crisp over light themes & crowded lines
    drawHollowPyramidOutline(frame.world, '#ffffff', Math.max(1.8, base_lw*1.35), 1.0, halo || opts.isLightMode)
    legend_entries.push({ color: '#ffffff', entity: frame.world, is_world: true })
  }
  ctx.restore()

  for (let i = 0; i < frame.polities.length; i++) {
    let pol = frame.polities[i]
    let stroke_colour = app.strokeColourMode === 'custom'
      ? app.customStrokeColour
      : ensureLegibleStrokeColour(pol.color, opts.isLightMode)
    legend_entries.push({ color: stroke_colour, entity: pol, is_world: false })
  }

  //Distinguishable colour-coded country labels in right-hand legend lane (World pinned at top in white)
  let label_x = plot_x + plot_w + 6
  let max_lbl_w = Math.max(28, box.x + box.w - label_x - 2)
  let n_leg = legend_entries.length
  let row_h = Math.max(8.5, Math.min(Math.round(13.5*scale), (plot_h + 2)/Math.max(1, n_leg)))
  let lbl_font = Math.max(7.2, Math.min(Math.round(8.8*scale), row_h*0.82))
  let swatch_w = Math.max(7, Math.round(9*scale))

  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'

  for (let i = 0; i < n_leg; i++) {
    let item = legend_entries[i]
    let cy = plot_y + (i + 0.5)*row_h
    if (cy > plot_y + plot_h + 4)
      break

    //Hollow-outline swatch mark
    ctx.save()
    if (item.is_world && (halo || opts.isLightMode)) {
      ctx.strokeStyle = 'rgba(0,0,0,0.85)'
      ctx.lineWidth = 3.2
      ctx.beginPath()
      ctx.moveTo(label_x, cy)
      ctx.lineTo(label_x + swatch_w, cy)
      ctx.stroke()
    }
    ctx.strokeStyle = item.color
    ctx.lineWidth = item.is_world ? 2.2 : 1.7
    ctx.beginPath()
    ctx.moveTo(label_x, cy)
    ctx.lineTo(label_x + swatch_w, cy)
    ctx.stroke()
    ctx.restore()

    ctx.font = `${item.is_world ? '700' : '600'} ${lbl_font}px ${FONT_FAMILY}`
    let text_x = label_x + swatch_w + 4
    let trimmed = truncateOverlayText(ctx, item.entity.short_name, max_lbl_w - swatch_w - 4)
    let text_col = item.is_world
      ? '#ffffff'
      : ((app.fontColourMode === 'constant' || app.fontColour !== 'auto') ? palette.font_css : item.color)
    drawCrispText(ctx, trimmed, text_x, cy, text_col, palette, halo || item.is_world)

    let ent = item.entity
    let youth_pct = (ent.male_pct[0] + ent.female_pct[0]) + (ent.male_pct[1] + ent.female_pct[1]) + (ent.male_pct[2] + ent.female_pct[2])
    let senior_pct = (ent.male_pct[13] + ent.female_pct[13]) + (ent.male_pct[14] + ent.female_pct[14]) + (ent.male_pct[15] + ent.female_pct[15]) + (ent.male_pct[16] + ent.female_pct[16])
    let world_share_str = (!item.is_world && frame.world && frame.world.total_pop > 0)
      ? ` (${formatEuropeanPercent((ent.total_pop/frame.world.total_pop)*100, 1)})`
      : ''

    opts.hitTargets.push({
      color: item.color,
      detailLines: [
        `${item.is_world ? 'World' : `#${ent.rank}`} · Pop: ${formatEuropeanAbbrev(ent.total_pop, 2)}${world_share_str}`,
        `0–14: ${formatEuropeanPercent(youth_pct, 1)} · 65+: ${formatEuropeanPercent(senior_pct, 1)}`,
      ],
      quadrant: opts.quadrant as any,
      rect: { h: Math.max(8, row_h), w: max_lbl_w + 4, x: label_x - 2, y: cy - row_h*0.5 },
      title: ent.full_name,
    })
  }
}
