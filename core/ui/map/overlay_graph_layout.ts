/**
 * Pure deterministic multi-window grid layout solver, compositor window normalisation,
 * and compact full-stop text truncation helper for the Overlay Graph renderer.
 *
 * Supports 1 to 8 charts per compositor window:
 * - Preserves pixel-exact interlocking column layout for classic 2x2 grids.
 * - Generalises cleanly to arbitrary `cols x rows` compositions (1x1 detached charts,
 *   side-by-side splits, 3x2 / 4x2 panoramas) and respects custom Event Box widths.
 *
 * @module core/ui/map/overlay_graph_layout
 */

import {
  DEFAULT_OVERLAY_GRAPH_CHART_ORDER,
  DEFAULT_OVERLAY_GRAPH_CONFIG,
  type OverlayCompositorWindow,
  type OverlayGraphChartId,
  type OverlayGraphChartOrder,
  type OverlayGraphConfig,
} from '@framework/geopng/types.ts'

export let ALL_OVERLAY_GRAPH_CHART_IDS: OverlayGraphChartId[] = [
  'economy',
  'population',
  'gini',
  'cities',
  'pyramids',
  'area',
  'sectors',
  'events',
]

export interface OverlayGraphComputedLayout {
  col1_axis_x: number
  col2_axis_x: number
  col_gap: number
  cols: number
  plot_w: number
  rows: number
  slots: OverlayGraphSlotLayout[]
}

export interface OverlayGraphLayoutInput {
  chartOrder: OverlayGraphChartOrder
  columns?: number
  eventBoxWidthPx?: number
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
  col_idx: number
  is_left_col: boolean
  is_top_row: boolean
  left_clip_x: number
  plot_w: number
  quadrant: string
  row_idx: number
}


/**
 * Solves a deterministic, jitter-free layout for 1..8 charts in an Overlay Compositor window.
 *
 * @param {OverlayGraphLayoutInput} arg0_input
 *
 * @returns {OverlayGraphComputedLayout}
 */
export function computeOverlayGraphLayout (
  arg0_input: OverlayGraphLayoutInput
): OverlayGraphComputedLayout {
  //Convert from parameters
  let chart_order = (Array.isArray(arg0_input.chartOrder) && arg0_input.chartOrder.length > 0)
    ? arg0_input.chartOrder
    : DEFAULT_OVERLAY_GRAPH_CHART_ORDER
  let event_box_width_px = arg0_input.eventBoxWidthPx
  let graph_width_pct = arg0_input.graphWidthPct
  let h = Math.max(1, Math.floor(arg0_input.height))
  let req_cols = arg0_input.columns
  let scale = Math.max(0.7, Math.min(1.6, arg0_input.scale || 1.0))
  let w = Math.max(1, Math.floor(arg0_input.width))

  //Function body
  //Fast path: classic 2x2 interlocking solver when 4 non-event charts are arranged in 2 columns
  if (chart_order.length === 4 && !chart_order.includes('events') && (!req_cols || req_cols === 2))
    return computeClassic2x2Layout(chart_order, graph_width_pct, w, h, scale)

  let n = chart_order.length
  let cols = 1
  if (req_cols && req_cols >= 1) {
    cols = Math.max(1, Math.min(Math.min(4, n), Math.round(req_cols)))
  } else if (n === 1) {
    cols = 1
  } else if (n === 2) {
    cols = w >= h*1.05 ? 2 : 1
  } else if (n <= 4) {
    cols = 2
  } else if (n <= 6) {
    cols = 3
  } else {
    cols = 4
  }
  let rows = Math.max(1, Math.ceil(n/cols))
  let pad_outer = 6
  let col_gap = Math.round(8*Math.min(1.25, scale))
  let row_gap = 8
  let avail_w = Math.max(80, w - pad_outer*2 - col_gap*(cols - 1))
  let avail_h = Math.max(60, h - pad_outer*2 - row_gap*(rows - 1))

  //Determine natural horizontal weight per column so compact charts (pyramids/sectors) never produce deadspace
  let col_weights: number[] = new Array(cols).fill(0)
  let chartHorizontalWeight = (arg0_id: OverlayGraphChartId): number => {
    if (arg0_id === 'pyramids')
      return 0.94
    if (arg0_id === 'sectors' || arg0_id === 'cities' || arg0_id === 'gini')
      return 0.96
    if (isOverlayLineChart(arg0_id))
      return 1.16
    return 1.0
  }
  let event_cols = new Set<number>()
  for (let i = 0; i < n; i++) {
    let c_idx = i%cols
    let cid = chart_order[i]
    if (cid === 'events')
      event_cols.add(c_idx)
    let wt = chartHorizontalWeight(cid)
    if (wt > col_weights[c_idx])
      col_weights[c_idx] = wt
  }

  //Determine per-column pixel widths (honouring adjustable Event Box width + proportional non-event chart widths)
  let col_widths: number[] = new Array(cols).fill(0)
  if (cols > 1 && event_cols.size > 0 && event_cols.size < cols && event_box_width_px && event_box_width_px > 0) {
    let min_other_col = Math.max(120, Math.floor(avail_w*0.18))
    let max_event_w = Math.max(200, avail_w - (cols - event_cols.size)*min_other_col)
    let clamped_ev_w = Math.max(180, Math.min(Math.floor(max_event_w/event_cols.size), Math.round(event_box_width_px)))
    let rem_w = Math.max(80, avail_w - clamped_ev_w*event_cols.size)
    let sum_other_wt = 0
    for (let c = 0; c < cols; c++) {
      if (!event_cols.has(c))
        sum_other_wt += col_weights[c] || 1
    }
    let assigned_other = 0
    let last_other_col = -1
    for (let c = 0; c < cols; c++) {
      if (event_cols.has(c)) {
        col_widths[c] = clamped_ev_w
      } else {
        last_other_col = c
        let cw = Math.floor(rem_w*((col_weights[c] || 1)/Math.max(0.01, sum_other_wt)))
        col_widths[c] = cw
        assigned_other += cw
      }
    }
    if (last_other_col >= 0)
      col_widths[last_other_col] += rem_w - assigned_other
  } else {
    let sum_wt = 0
    for (let c = 0; c < cols; c++)
      sum_wt += col_weights[c] || 1
    let assigned = 0
    for (let c = 0; c < cols; c++) {
      if (c === cols - 1) {
        col_widths[c] = Math.max(40, avail_w - assigned)
      } else {
        let cw = Math.floor(avail_w*((col_weights[c] || 1)/Math.max(0.01, sum_wt)))
        col_widths[c] = cw
        assigned += cw
      }
    }
  }

  let col_x_starts: number[] = new Array(cols).fill(pad_outer)
  for (let c = 1; c < cols; c++)
    col_x_starts[c] = col_x_starts[c - 1] + col_widths[c - 1] + col_gap

  let base_row_h = Math.floor(avail_h/rows)
  let graph_width_ratio = Math.max(0.45, Math.min(0.85, (graph_width_pct ?? 66)/100))
  let max_line_label_w = Math.round((86 + (1 - graph_width_ratio)*48)*scale)
  let tick_pad = Math.round(30*scale)
  let val_pad = Math.max(30, Math.round(36*scale))

  let slots: OverlayGraphSlotLayout[] = []
  let first_plot_w = 0

  for (let i = 0; i < n; i++) {
    let chart_id = chart_order[i]
    let col_idx = i%cols
    let row_idx = Math.floor(i/cols)
    let col_w = col_widths[col_idx]
    let box_x = col_x_starts[col_idx]
    let box_y = pad_outer + row_idx*(base_row_h + row_gap)
    let box_h = row_idx === rows - 1 ? Math.max(50, h - pad_outer - box_y) : base_row_h

    //If the last row has fewer charts than `cols`, expand single trailing chart cleanly unless multi-column
    let items_in_row = row_idx === rows - 1 ? (n - row_idx*cols) : cols
    let box_w = col_w
    if (chart_id === 'events' && event_box_width_px && event_box_width_px > 0) {
      if (cols === 1) {
        box_w = n === 1
          ? avail_w
          : Math.max(180, Math.min(avail_w, Math.round(event_box_width_px)))
      } else if (items_in_row === 1) {
        box_w = Math.max(180, Math.min(w - pad_outer*2, Math.round(event_box_width_px)))
      }
    } else if (items_in_row === 1 && cols > 1 && chart_id !== 'events') {
      box_w = Math.max(col_w, w - pad_outer*2)
    }

    let city_pad = Math.min(Math.floor(box_w*0.26), Math.max(50, Math.round(68*scale)))
    let sector_pad = Math.min(Math.floor(box_w*0.24), Math.max(46, Math.round(60*scale)))
    let axis_pad_left = chart_id === 'events'
      ? 4
      : (chart_id === 'sectors' ? sector_pad : (chart_id === 'cities' ? city_pad : tick_pad))

    let avail_inner = Math.max(40, box_w - axis_pad_left - 4)
    let plot_w = avail_inner
    if (isOverlayLineChart(chart_id)) {
      let min_plot_from_cap = Math.max(40, avail_inner - max_line_label_w)
      plot_w = Math.max(min_plot_from_cap, Math.floor(avail_inner*graph_width_ratio))
    } else if (chart_id === 'pyramids') {
      let legend_w = Math.max(52, Math.min(Math.floor(avail_inner*0.30), Math.round(68*scale)))
      plot_w = Math.max(54, avail_inner - legend_w)
    } else if (chart_id === 'cities') {
      plot_w = Math.max(36, avail_inner - val_pad)
    } else if (chart_id === 'sectors') {
      plot_w = Math.max(40, avail_inner - 4)
    } else if (chart_id === 'events') {
      plot_w = Math.max(60, box_w - 8)
    }

    if (i === 0)
      first_plot_w = plot_w

    slots.push({
      axis_pad_left,
      axis_x: box_x + axis_pad_left,
      box: { h: box_h, w: box_w, x: box_x, y: box_y },
      chart_id,
      col_idx,
      is_left_col: col_idx === 0,
      is_top_row: row_idx === 0,
      left_clip_x: Math.max(2, box_x),
      plot_w,
      quadrant: `s${i}_${chart_id}`,
      row_idx,
    })
  }

  //Return statement
  return {
    col1_axis_x: slots[0]?.axis_x || pad_outer + tick_pad,
    col2_axis_x: slots[1]?.axis_x || pad_outer + tick_pad,
    col_gap,
    cols,
    plot_w: first_plot_w || 120,
    rows,
    slots,
  }
}


/**
 * Returns whether the given Overlay Graph chart ID is a historical time-series line chart with right-side labels.
 *
 * @param {OverlayGraphChartId} arg0_chart_id
 *
 * @returns {boolean}
 */
export function isOverlayLineChart (arg0_chart_id: OverlayGraphChartId): boolean {
  //Convert from parameters
  let chart_id = arg0_chart_id

  //Return statement
  return chart_id === 'economy' || chart_id === 'population' || chart_id === 'area'
}


/**
 * Normalises an `OverlayGraphConfig` into an array of compositor windows (allowing explicit empty `[]`
 * when the user has closed all windows), migrating legacy single-panel `chartOrder`/`position`/`size`
 * state only when `config.windows` is `undefined`.
 *
 * @param {OverlayGraphConfig} arg0_config
 *
 * @returns {OverlayCompositorWindow[]}
 */
export function normaliseOverlayCompositorWindows (
  arg0_config: OverlayGraphConfig
): OverlayCompositorWindow[] {
  //Convert from parameters
  let config = arg0_config

  //Guard clauses
  if (Array.isArray(config.windows)) {
    let valid_windows = config.windows
      .filter((arg0_w) => arg0_w && Array.isArray(arg0_w.charts) && arg0_w.charts.length > 0)
      .map((arg0_w, arg1_idx) => ({
        ...arg0_w,
        charts: arg0_w.charts.filter((arg0_c) => ALL_OVERLAY_GRAPH_CHART_IDS.includes(arg0_c)),
        id: arg0_w.id || `win_${arg1_idx + 1}`,
        size: {
          height: arg0_w.size?.height || DEFAULT_OVERLAY_GRAPH_CONFIG.size.height,
          width: arg0_w.size?.width || DEFAULT_OVERLAY_GRAPH_CONFIG.size.width,
        },
      }))
      .filter((arg0_w) => arg0_w.charts.length > 0)

    //Return statement
    return valid_windows
  }

  //Legacy single-panel config migration: explicit empty chartOrder yields zero windows
  if (Array.isArray(config.chartOrder) && config.chartOrder.length === 0)
    return []

  //Declare local instance variables
  let charts = Array.isArray(config.chartOrder)
    ? config.chartOrder.filter((arg0_c) => ALL_OVERLAY_GRAPH_CHART_IDS.includes(arg0_c))
    : [...DEFAULT_OVERLAY_GRAPH_CHART_ORDER]

  //Guard clauses
  if (charts.length === 0)
    return []

  //Return statement
  return [
    {
      backgroundOpacity: config.appearance?.backgroundOpacity,
      charts,
      eventBoxWidthPx: config.eventBoxWidthPx,
      id: 'main',
      locked: config.locked,
      position: config.position ? { ...config.position } : null,
      size: {
        height: config.size?.height || DEFAULT_OVERLAY_GRAPH_CONFIG.size.height,
        width: config.size?.width || DEFAULT_OVERLAY_GRAPH_CONFIG.size.width,
      },
    },
  ]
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


/**
 * Classic 2x2 interlocking column layout solver preserving pixel-identical vertical alignment
 * for 4-chart grids without double-counting cross-row margins.
 *
 * @param {OverlayGraphChartOrder} arg0_chart_order
 * @param {number} arg1_graph_width_pct
 * @param {number} arg2_w
 * @param {number} arg3_h
 * @param {number} arg4_scale
 *
 * @returns {OverlayGraphComputedLayout}
 */
function computeClassic2x2Layout (
  arg0_chart_order: OverlayGraphChartOrder,
  arg1_graph_width_pct: number,
  arg2_w: number,
  arg3_h: number,
  arg4_scale: number
): OverlayGraphComputedLayout {
  //Convert from parameters
  let chart_order = arg0_chart_order
  let graph_width_pct = arg1_graph_width_pct
  let h = arg3_h
  let scale = arg4_scale
  let w = arg2_w

  //Declare local instance variables
  let avail_total_w = Math.max(160, w - 12)
  let bl = chart_order[2]
  let br = chart_order[3]
  let city_pad = Math.min(Math.floor(avail_total_w*0.14), Math.max(52, Math.round(68*scale)))
  let col_gap = Math.round(6*Math.min(1.25, scale))
  let gap_y = 8
  let graph_width_ratio = Math.max(0.45, Math.min(0.85, (graph_width_pct ?? 66)/100))
  let half_h = Math.max(70, Math.floor((h - 12 - gap_y)/2))
  let label_ratio = (1 - graph_width_ratio)/graph_width_ratio
  let max_label_w = Math.round((86 + (1 - graph_width_ratio)*48)*scale)
  let min_label_w = 24
  let pad_outer = 6
  let slot_keys = ['nw', 'ne', 'sw', 'se']
  let tick_pad = Math.round(30*scale)
  let tl = chart_order[0]
  let tr = chart_order[1]
  let val_pad = Math.max(30, Math.round(36*scale))

  //Function body
  let bot_h = Math.max(70, h - pad_outer*2 - gap_y - half_h)

  let leftNeed = (arg0_id: OverlayGraphChartId): number =>
    (arg0_id === 'cities' || arg0_id === 'sectors') ? city_pad : tick_pad

  let labelWidthForPlot = (arg0_plot_w: number): number =>
    Math.max(min_label_w, Math.min(max_label_w, arg0_plot_w*label_ratio))

  let rightNeed = (arg0_id: OverlayGraphChartId, arg1_label_w: number): number => {
    if (isOverlayLineChart(arg0_id) || arg0_id === 'pyramids')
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
    let peer_chart = is_left_col ? chart_order[i + 1] : chart_order[i - 1]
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
      : ((isOverlayLineChart(peer_chart) || peer_chart === 'pyramids')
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
      col_idx: is_left_col ? 0 : 1,
      is_left_col,
      is_top_row,
      left_clip_x,
      plot_w,
      quadrant: slot_keys[i],
      row_idx: is_top_row ? 0 : 1,
    })
  }

  //Return statement
  return {
    col1_axis_x,
    col2_axis_x,
    col_gap,
    cols: 2,
    plot_w,
    rows: 2,
    slots,
  }
}
