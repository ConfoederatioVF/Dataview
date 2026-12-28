/**
 * Canvas 2D renderer for the Overlay Graph "Top 10 Population Pyramids + World" chart.
 *
 * Plots 11 superimposed step-based hollow pyramid outlines (Top 10 polities by total population
 * + World) on a symmetric proportional (%) horizontal axis (Male left, Female right, 17 uniform
 * 5-year age bands `0–4` to `80+`).
 * - Outer strokes use crisp bar-chart step outlines (never linear interpolation).
 * - Underlying horizontal stacked bars show each Top-N country's proportional share of each
 *   age/sex cohort normalised directly to the full pixel width of the World outline.
 * - World is always rendered crisply in white (`#ffffff`) on top, and legend overflows spill
 *   cleanly into a two-column layout matching Economies/Population.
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
 * Renders the proportional step-outline Top 10 Population Pyramids + World chart onto Canvas 2D.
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
  //Title (left-aligned across full column width and safely truncated so it never touches adjacent columns)
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
  let fitted_title = truncateOverlayText(ctx, opts.title, Math.max(40, box.w - 8))
  drawCrispText(ctx, fitted_title, box.x + 4, box.y + reserve_y + 1, palette.font_css, palette, halo)

  let avail_w = Math.max(80, box.w - pad_left - 2)
  let plot_w = Math.max(60, Math.min(Math.max(60, avail_w - 48), opts.alignedPlotW))
  let pad_top = reserve_y + title_sz + 14
  let pad_bottom = Math.round(17*scale)
  let plot_x = box.x + pad_left
  let plot_y = box.y + pad_top
  let plot_h = Math.max(40, box.h - pad_top - pad_bottom)
  let center_x = plot_x + plot_w*0.5
  let half_w = plot_w*0.5

  //Compute clean proportional horizontal ceiling (6%, 8%, 10%, 12%, 15%, 20%)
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
      let py_snap = Math.floor(py + 1e-6) + 0.5
      ctx.strokeStyle = palette.grid_css
      ctx.lineWidth = 0.75
      ctx.beginPath()
      ctx.moveTo(plot_x, py_snap)
      ctx.lineTo(plot_x + plot_w, py_snap)
      ctx.stroke()
    }
    drawCrispText(ctx, tk.label, plot_x - 4, py, palette.muted_font_css, palette, halo)
  }

  //Vertical symmetry gridlines (half-max & full-max on both sides) + bottom % ticks (skip half-ticks if narrow to avoid overlap)
  let show_half_ticks = plot_w >= Math.round(138*scale)
  let x_tick_vals = show_half_ticks
    ? [-axis_max_pct, -half_tick_pct, 0, half_tick_pct, axis_max_pct]
    : [-axis_max_pct, 0, axis_max_pct]
  ctx.textBaseline = 'top'
  for (let i = 0; i < x_tick_vals.length; i++) {
    let v = x_tick_vals[i]
    let px = center_x + (v/axis_max_pct)*half_w
    if (app.showGridlines && v !== 0) {
      let px_snap = Math.floor(px + 1e-6) + 0.5
      ctx.strokeStyle = palette.grid_css
      ctx.lineWidth = 0.75
      ctx.beginPath()
      ctx.moveTo(px_snap, plot_y)
      ctx.lineTo(px_snap, plot_y + plot_h)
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

  //Step-based bar-chart outer stroke outline (crisp horizontal/vertical steps per 5-year age band)
  let drawStepPyramidOutline = (
    arg0_entity: EvaluatedPyramidEntity,
    arg1_stroke: string,
    arg2_lw: number,
    arg3_alpha: number,
    arg4_with_dark_understroke: boolean
  ): void => {
    let ent = arg0_entity
    let buildStepSidePath = (arg0_sign: -1 | 1, arg1_pcts: number[]): void => {
      ctx.beginPath()
      ctx.moveTo(center_x, plot_y + plot_h)
      for (let b = 0; b < band_count; b++) {
        let bx = center_x + arg0_sign*Math.min(1, (arg1_pcts[b] || 0)/axis_max_pct)*half_w
        let y_bot = plot_y + plot_h - b*band_h
        let y_top = plot_y + plot_h - (b + 1)*band_h
        ctx.lineTo(bx, y_bot)
        ctx.lineTo(bx, y_top)
      }
      ctx.lineTo(center_x, plot_y)
      ctx.stroke()
    }

    ctx.save()
    ctx.lineJoin = 'miter'
    ctx.miterLimit = 2
    ctx.lineCap = 'square'
    if (arg4_with_dark_understroke) {
      ctx.globalAlpha = 0.78
      ctx.strokeStyle = 'rgba(0,0,0,0.88)'
      ctx.lineWidth = arg2_lw + 1.8
      buildStepSidePath(-1, ent.male_pct)
      buildStepSidePath(1, ent.female_pct)
    }
    ctx.globalAlpha = arg3_alpha
    ctx.strokeStyle = arg1_stroke
    ctx.lineWidth = arg2_lw
    buildStepSidePath(-1, ent.male_pct)
    buildStepSidePath(1, ent.female_pct)
    ctx.restore()
  }

  ctx.save()
  ctx.beginPath()
  ctx.rect(plot_x - 2, plot_y - 2, plot_w + 4, plot_h + 4)
  ctx.clip()

  //1. Underlying horizontal stacked bars normalised to the EXACT width of the outer outline per age/sex band
  //(so every Top-N country's relative share of that cohort spans the full outline width legibly)
  if (frame.polities.length > 0) {
    let bar_alpha = Math.max(0.38, Math.min(0.68, (app.barOpacity ?? 0.85)*0.68))
    let bar_h = Math.max(1.5, band_h - 0.8)
    let pol_colours = frame.polities.map((arg0_p) =>
      app.strokeColourMode === 'custom'
        ? app.customStrokeColour
        : ensureLegibleStrokeColour(arg0_p.color, opts.isLightMode)
    )

    for (let b = 0; b < band_count; b++) {
      let row_y = plot_y + plot_h - (b + 1)*band_h + (band_h - bar_h)*0.5

      //Outline width target for this band: white World outline (falling back to max polity outline if World missing)
      let outline_m_pct = frame.world ? (frame.world.male_pct[b] || 0) : 0
      let outline_f_pct = frame.world ? (frame.world.female_pct[b] || 0) : 0
      if (!frame.world) {
        for (let i = 0; i < frame.polities.length; i++) {
          let pm = frame.polities[i].male_pct[b] || 0
          let pf = frame.polities[i].female_pct[b] || 0
          if (pm > outline_m_pct) outline_m_pct = pm
          if (pf > outline_f_pct) outline_f_pct = pf
        }
      }
      let outline_m_px = Math.min(1, outline_m_pct/axis_max_pct)*half_w
      let outline_f_px = Math.min(1, outline_f_pct/axis_max_pct)*half_w

      //Sum Top-N cohort populations in band b so stacked bars normalise cleanly across 100% of outline_m_px / outline_f_px
      let sum_top_m = 0
      let sum_top_f = 0
      for (let i = 0; i < frame.polities.length; i++) {
        let pol = frame.polities[i]
        sum_top_m += pol.total_pop*(pol.male_pct[b] || 0)
        sum_top_f += pol.total_pop*(pol.female_pct[b] || 0)
      }

      let acc_m_px = 0
      let acc_f_px = 0
      ctx.globalAlpha = bar_alpha
      for (let i = 0; i < frame.polities.length; i++) {
        let pol = frame.polities[i]
        let share_m = sum_top_m > 0 ? (pol.total_pop*(pol.male_pct[b] || 0))/sum_top_m : 0
        let share_f = sum_top_f > 0 ? (pol.total_pop*(pol.female_pct[b] || 0))/sum_top_f : 0
        let seg_m_px = Math.max(0, Math.min(outline_m_px - acc_m_px, share_m*outline_m_px))
        let seg_f_px = Math.max(0, Math.min(outline_f_px - acc_f_px, share_f*outline_f_px))

        ctx.fillStyle = pol_colours[i]
        if (seg_m_px >= 0.35) {
          ctx.fillRect(center_x - acc_m_px - seg_m_px, row_y, seg_m_px, bar_h)
          acc_m_px += seg_m_px
        }
        if (seg_f_px >= 0.35) {
          ctx.fillRect(center_x + acc_f_px, row_y, seg_f_px, bar_h)
          acc_f_px += seg_f_px
        }
      }
    }
    ctx.globalAlpha = 1
  }

  let legend_entries: Array<{
    color: string
    entity: EvaluatedPyramidEntity
    is_world: boolean
  }> = []

  //2. Step-based hollow outlines for Top N polities (back-to-front) + World on top in crisp white
  for (let i = frame.polities.length - 1; i >= 0; i--) {
    let pol = frame.polities[i]
    let stroke_colour = app.strokeColourMode === 'custom'
      ? app.customStrokeColour
      : ensureLegibleStrokeColour(pol.color, opts.isLightMode)
    let lw = pol.rank <= 3 ? base_lw*1.12 : base_lw*0.9
    let alpha = pol.rank <= 3 ? 0.96 : 0.84
    drawStepPyramidOutline(pol, stroke_colour, lw, alpha, false)
  }

  if (frame.world) {
    //World MUST ALWAYS be white (#ffffff), with subtle dark under-stroke so it stays crisp over light themes & crowded outlines
    drawStepPyramidOutline(frame.world, '#ffffff', Math.max(1.8, base_lw*1.32), 1.0, halo || opts.isLightMode)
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

  //3. Colour-coded country legend with clean two-column overflow when items exceed single-column capacity
  let label_x = plot_x + plot_w + 6
  let max_lbl_w = Math.max(28, box.x + box.w - label_x - 2)
  let n_leg = legend_entries.length
  let min_leg_gap = Math.round(10.5*scale)
  let max_right_rows = Math.max(1, Math.floor((plot_h + 2)/min_leg_gap))
  let lbl_font = Math.max(7.4, Math.round(8.5*scale))
  let swatch_sz = Math.max(5.5, Math.round(6.5*scale))

  let drawLegendEntry = (
    arg0_item: { color: string; entity: EvaluatedPyramidEntity; is_world: boolean },
    arg1_x: number,
    arg2_cy: number,
    arg3_col_w: number,
    arg4_row_h: number
  ): void => {
    //Square swatch consistent with other Overlay Graph charts
    ctx.save()
    if (arg0_item.is_world && (halo || opts.isLightMode)) {
      ctx.fillStyle = 'rgba(0,0,0,0.82)'
      ctx.fillRect(arg1_x - 1, arg2_cy - swatch_sz*0.5 - 1, swatch_sz + 2, swatch_sz + 2)
    }
    ctx.fillStyle = arg0_item.color
    ctx.fillRect(arg1_x, arg2_cy - swatch_sz*0.5, swatch_sz, swatch_sz)
    ctx.restore()

    ctx.font = `${arg0_item.is_world ? '700' : '600'} ${lbl_font}px ${FONT_FAMILY}`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    let text_x = arg1_x + swatch_sz + 4
    let trimmed = truncateOverlayText(ctx, arg0_item.entity.short_name, Math.max(12, arg3_col_w - swatch_sz - 4))
    let text_col = arg0_item.is_world
      ? '#ffffff'
      : ((app.fontColourMode === 'constant' || app.fontColour !== 'auto') ? palette.font_css : arg0_item.color)
    drawCrispText(ctx, trimmed, text_x, arg2_cy, text_col, palette, halo || arg0_item.is_world)

    let ent = arg0_item.entity
    let youth_pct = (ent.male_pct[0] + ent.female_pct[0]) + (ent.male_pct[1] + ent.female_pct[1]) + (ent.male_pct[2] + ent.female_pct[2])
    let senior_pct = (ent.male_pct[13] + ent.female_pct[13]) + (ent.male_pct[14] + ent.female_pct[14]) + (ent.male_pct[15] + ent.female_pct[15]) + (ent.male_pct[16] + ent.female_pct[16])
    let world_share_str = (!arg0_item.is_world && frame.world && frame.world.total_pop > 0)
      ? ` (${formatEuropeanPercent((ent.total_pop/frame.world.total_pop)*100, 1)})`
      : ''

    opts.hitTargets.push({
      color: arg0_item.color,
      detailLines: [
        `${arg0_item.is_world ? ent.short_name : `#${ent.rank}`} · Pop: ${formatEuropeanAbbrev(ent.total_pop, 2)}${world_share_str}`,
        `0–14: ${formatEuropeanPercent(youth_pct, 1)} · 65+: ${formatEuropeanPercent(senior_pct, 1)}`,
      ],
      quadrant: opts.quadrant as any,
      rect: { h: Math.max(8, arg4_row_h), w: arg3_col_w + 2, x: arg1_x - 2, y: arg2_cy - arg4_row_h*0.5 },
      title: ent.full_name,
    })
  }

  if (n_leg <= max_right_rows) {
    let row_h = Math.min(Math.round(13.5*scale), (plot_h + 2)/Math.max(1, n_leg))
    for (let i = 0; i < n_leg; i++)
      drawLegendEntry(legend_entries[i], label_x, plot_y + (i + 0.5)*row_h, max_lbl_w, row_h)
  } else if (max_lbl_w >= Math.round(112*scale)) {
    //Two-column legend directly inside the right-hand lane
    let col_gap = 6
    let sub_col_w = Math.floor((max_lbl_w - col_gap)/2)
    let per_col = Math.ceil(n_leg/2)
    let row_h = Math.max(8.5, Math.min(Math.round(12.5*scale), (plot_h + 2)/Math.max(1, per_col)))
    for (let i = 0; i < n_leg; i++) {
      let c_idx = Math.floor(i/per_col)
      let r_idx = i%per_col
      drawLegendEntry(legend_entries[i], label_x + c_idx*(sub_col_w + col_gap), plot_y + (r_idx + 0.5)*row_h, sub_col_w, row_h)
    }
  } else {
    //Primary right-hand lane + clean overflow column tucked into upper-left open plot space (like Economies/Population)
    let row_h = (plot_h + 2)/max_right_rows
    for (let i = 0; i < max_right_rows && i < n_leg; i++)
      drawLegendEntry(legend_entries[i], label_x, plot_y + (i + 0.5)*row_h, max_lbl_w, row_h)

    let overflow = legend_entries.slice(max_right_rows)
    let ov_gap = Math.max(9.5, lbl_font + 2.5)
    let ov_col_w = Math.max(46, Math.min(max_lbl_w, Math.floor(half_w - 8)))
    for (let i = 0; i < overflow.length; i++) {
      let cy = plot_y + (i + 0.5)*ov_gap
      if (cy > plot_y + plot_h*0.58)
        break
      drawLegendEntry(overflow[i], plot_x + 4, cy, ov_col_w, ov_gap)
    }
  }
}
