/**
 * Pure deterministic 2x2 interlocking column layout solver and compact full-stop text
 * truncation helper for the Overlay Graph renderer.
 *
 * Eliminates asymmetric inter-column deadspace by letting row-disjoint left/right margins
 * (e.g. Cities' left label column beneath Economy's right label lane) interlock in X while
 * keeping stacked charts aligned pixel-for-pixel vertically on both their axis and plot edges.
 *
 * @module core/ui/map/overlay_graph_layout
 */

import type { OverlayGraphChartId, OverlayGraphChartOrder } from '@framework/geopng/types.ts'

export interface OverlayGraphComputedLayout {
  col1_axis_x: number
  col2_axis_x: number
  col_gap: number
  plot_w: number
  slots: OverlayGraphSlotLayout[]
}

export interface OverlayGraphLayoutInput {
  chartOrder: OverlayGraphChartOrder
  graphWidthPct: number
  height: number
  scale: number
  width: number
}

export interface OverlayGraphQuadrantBox {
  h: number
  w: number
  x: number
  y: number
}

export interface OverlayGraphSlotLayout {
  axis_pad_left: number
  axis_x: number
  box: OverlayGraphQuadrantBox
  chart_id: OverlayGraphChartId
  is_left_col: boolean
  is_top_row: boolean
  left_clip_x: number
  plot_w: number
  quadrant: 'ne' | 'nw' | 'se' | 'sw'
}


/**
 * Solves a deterministic, jitter-free 2x2 interlocking layout where stacked charts in each
 * column share identical vertical axis lines and equal plot widths without double-counting
 * cross-row margin padding between columns.
 *
 * @param {OverlayGraphLayoutInput} arg0_input
 *
 * @returns {OverlayGraphComputedLayout}
 */
export function computeOverlayGraphLayout (
  arg0_input: OverlayGraphLayoutInput
): OverlayGraphComputedLayout {
  //Convert from parameters
  let chart_order = arg0_input.chartOrder
  let graph_width_pct = arg0_input.graphWidthPct
  let h = Math.max(1, Math.floor(arg0_input.height))
  let scale = Math.max(0.7, Math.min(1.6, arg0_input.scale || 1.0))
  let w = Math.max(1, Math.floor(arg0_input.width))

  //Declare local instance variables
  let avail_total_w = Math.max(160, w - 12)
  let bl = chart_order[2]
  let br = chart_order[3]
  let city_pad = Math.min(Math.floor(avail_total_w*0.16), Math.max(64, Math.round(86*scale)))
  let col_gap = Math.round(10*Math.min(1.3, scale))
  let gap_y = 10
  let graph_width_ratio = Math.max(0.45, Math.min(0.85, (graph_width_pct ?? 66)/100))
  let half_h = Math.max(70, Math.floor((h - 12 - gap_y)/2))
  let label_ratio = (1 - graph_width_ratio)/graph_width_ratio
  let max_label_w = Math.round((132 + (1 - graph_width_ratio)*96)*scale)
  let min_label_w = 24
  let pad_outer = 6
  let slot_keys: Array<'ne' | 'nw' | 'se' | 'sw'> = ['nw', 'ne', 'sw', 'se']
  let tick_pad = Math.round(34*scale)
  let tl = chart_order[0]
  let tr = chart_order[1]
  let val_pad = Math.max(34, Math.round(40*scale))

  //Function body
  let bot_h = Math.max(70, h - pad_outer*2 - gap_y - half_h)

  let leftNeed = (arg0_id: OverlayGraphChartId): number =>
    arg0_id === 'cities' ? city_pad : tick_pad

  let labelWidthForPlot = (arg0_plot_w: number): number =>
    Math.max(min_label_w, Math.min(max_label_w, arg0_plot_w*label_ratio))

  let rightNeed = (arg0_id: OverlayGraphChartId, arg1_label_w: number): number => {
    if (isOverlayLineChart(arg0_id))
      return arg1_label_w
    if (arg0_id === 'cities')
      return val_pad
    return 0
  }

  let left_span = Math.max(leftNeed(tl), leftNeed(bl))

  let midNeed = (arg0_plot_w: number): number => {
    let lw = labelWidthForPlot(arg0_plot_w)
    let bot_mid = rightNeed(bl, lw) + leftNeed(br)
    let top_mid = rightNeed(tl, lw) + leftNeed(tr)
    return Math.max(top_mid, bot_mid) + col_gap
  }

  let rightOuterNeed = (arg0_plot_w: number): number => {
    let lw = labelWidthForPlot(arg0_plot_w)
    return Math.max(rightNeed(tr, lw), rightNeed(br, lw))
  }

  let totalRequiredWidth = (arg0_plot_w: number): number =>
    left_span + arg0_plot_w + midNeed(arg0_plot_w) + arg0_plot_w + rightOuterNeed(arg0_plot_w)

  let lo = 40
  let hi = Math.max(40, avail_total_w)
  if (totalRequiredWidth(lo) > avail_total_w) {
    hi = lo
  } else {
    for (let i = 0; i < 20; i++) {
      let mid = (lo + hi)*0.5
      if (totalRequiredWidth(mid) <= avail_total_w)
        lo = mid
      else
        hi = mid
    }
  }

  let plot_w = Math.max(40, Math.floor(lo))
  let final_lw = labelWidthForPlot(plot_w)
  let mid_span = Math.ceil(midNeed(plot_w))
  let col1_axis_x = pad_outer + left_span
  let col2_axis_x = col1_axis_x + plot_w + mid_span

  let slots: OverlayGraphSlotLayout[] = []
  for (let i = 0; i < 4; i++) {
    let chart_id = chart_order[i]
    let is_left_col = (i%2 === 0)
    let is_top_row = i < 2
    let peer_chart = is_left_col
      ? chart_order[i + 1]
      : chart_order[i - 1]
    let axis_pad_left = leftNeed(chart_id)
    let axis_x = is_left_col ? col1_axis_x : col2_axis_x
    let box_x = axis_x - axis_pad_left
    let box_right = is_left_col
      ? col2_axis_x - leftNeed(peer_chart) - col_gap
      : w - pad_outer
    let box_y = is_top_row ? pad_outer : pad_outer + half_h + gap_y
    let box_h = is_top_row ? half_h : bot_h
    let left_clip_x = is_left_col
      ? 2
      : (isOverlayLineChart(peer_chart)
          ? box_x
          : Math.min(box_x, col1_axis_x + plot_w + Math.ceil(rightNeed(peer_chart, final_lw)) + col_gap))

    slots.push({
      axis_pad_left,
      axis_x,
      box: {
        h: box_h,
        w: Math.max(40, box_right - box_x),
        x: box_x,
        y: box_y,
      },
      chart_id,
      is_left_col,
      is_top_row,
      left_clip_x,
      plot_w,
      quadrant: slot_keys[i],
    })
  }

  //Return statement
  return {
    col1_axis_x,
    col2_axis_x,
    col_gap,
    plot_w,
    slots,
  }
}


/**
 * Returns whether the given Overlay Graph chart ID is a historical line chart with right-side labels.
 *
 * @param {OverlayGraphChartId} arg0_chart_id
 *
 * @returns {boolean}
 */
export function isOverlayLineChart (arg0_chart_id: OverlayGraphChartId): boolean {
  //Convert from parameters
  let chart_id = arg0_chart_id

  //Return statement
  return chart_id === 'economy' || chart_id === 'population'
}


/**
 * Truncates text with a trailing full stop so its measured width does not exceed `arg2_max_w`.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {string} arg1_text
 * @param {number} arg2_max_w
 *
 * @returns {string}
 */
export function truncateOverlayText (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_text: string,
  arg2_max_w: number
): string {
  //Convert from parameters
  let ctx = arg0_ctx
  let max_w = arg2_max_w
  let text = arg1_text

  //Guard clauses
  if (!text || max_w <= 6)
    return ''
  if (ctx.measureText(text).width <= max_w)
    return text

  //Declare local instance variables
  let buildTruncated = (arg0_len: number): string => {
    let prefix = text.slice(0, arg0_len).replace(/[\s.,;:-]+$/, '')
    return prefix ? `${prefix}.` : '.'
  }
  let hi = text.length
  let lo = 1

  //Guard clauses
  if (ctx.measureText(buildTruncated(1)).width > max_w)
    return ''

  //Function body
  for (let i = 0; i < 12 && lo < hi; i++) {
    let mid = (lo + hi + 1) >> 1
    if (ctx.measureText(buildTruncated(mid)).width <= max_w)
      lo = mid
    else
      hi = mid - 1
  }

  //Return statement
  return buildTruncated(lo)
}
