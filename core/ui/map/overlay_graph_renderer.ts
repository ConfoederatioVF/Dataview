/**
 * High-DPI HTML5 Canvas 2D renderer for the transparent 2x2 cinematic Overlay Graph.
 *
 * Renders all four quadrants in `< 1,5 ms` per frame for 60 FPS Timelapse playbacks:
 * - NW: Top N Economy (GDP PPP) line graph
 * - SW: Gini (%) of Top N by total GDP PPP vertical bar chart
 * - NE: Top N Population line graph
 * - SE: Top N Largest Cities horizontal ranked bar chart
 *
 * @module core/ui/map/overlay_graph_renderer
 */

import type { OverlayGraphConfig } from '@framework/geopng/types.ts'
import {
  formatCompactOverlayYear,
  formatEuropeanAbbrev,
  formatEuropeanPercent,
  type EvaluatedOverlayGraphFrame,
  type OverlayCityBarItem,
  type OverlayGiniBarItem,
  type OverlayLineSeries,
} from '@framework/overlay_graph/overlay_graph_client.ts'

export interface OverlayGraphChartTitles {
  ne: string
  noData: string
  nw: string
  se: string
  sw: string
}

export interface OverlayGraphHitTarget {
  color: string
  detailLines: string[]
  quadrant: 'ne' | 'nw' | 'se' | 'sw'
  rect: { h: number; w: number; x: number; y: number }
  title: string
}

export interface OverlayGraphRenderOptions {
  config: OverlayGraphConfig
  dpr: number
  frame: EvaluatedOverlayGraphFrame
  height: number
  isLightMode: boolean
  titles: OverlayGraphChartTitles
  width: number
}

interface QuadrantBox {
  h: number
  w: number
  x: number
  y: number
}

interface ResolvedPalette {
  axis_css: string
  bg_css: string | null
  font_css: string
  grid_css: string
  halo_css: string
  is_light_font: boolean
  muted_font_css: string
}

let FONT_FAMILY = 'Karla, -apple-system, BlinkMacSystemFont, sans-serif'


/**
 * Renders the complete 2x2 Overlay Graph onto a Canvas 2D context and returns interactive hit targets.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {OverlayGraphRenderOptions} arg1_options
 *
 * @returns {OverlayGraphHitTarget[]}
 */
export function renderOverlayGraphCanvas (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_options: OverlayGraphRenderOptions
): OverlayGraphHitTarget[] {
  //Convert from parameters
  let ctx = arg0_ctx
  let opts = arg1_options

  //Declare local instance variables
  let app = opts.config.appearance
  let dpr = Math.max(1, opts.dpr || 1)
  let frame = opts.frame
  let h = Math.max(1, Math.floor(opts.height))
  let hit_targets: OverlayGraphHitTarget[] = []
  let palette = resolveOverlayPalette(app, opts.isLightMode)
  let scale = Math.max(0.7, Math.min(1.6, app.fontScale || 1.0))
  let w = Math.max(1, Math.floor(opts.width))

  //Function body
  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  if (palette.bg_css) {
    ctx.fillStyle = palette.bg_css
    ctx.fillRect(0, 0, w, h)
  }

  let pad_outer = 6
  let gap_x = 12
  let gap_y = 10
  let half_w = Math.max(80, Math.floor((w - pad_outer*2 - gap_x)/2))
  let half_h = Math.max(70, Math.floor((h - pad_outer*2 - gap_y)/2))

  let nw_box: QuadrantBox = { h: half_h, w: half_w, x: pad_outer, y: pad_outer }
  let ne_box: QuadrantBox = { h: half_h, w: w - pad_outer*2 - gap_x - half_w, x: pad_outer + half_w + gap_x, y: pad_outer }
  let sw_box: QuadrantBox = { h: h - pad_outer*2 - gap_y - half_h, w: half_w, x: pad_outer, y: pad_outer + half_h + gap_y }
  let se_box: QuadrantBox = { h: h - pad_outer*2 - gap_y - half_h, w: w - pad_outer*2 - gap_x - half_w, x: pad_outer + half_w + gap_x, y: pad_outer + half_h + gap_y }

  //Shared column axis alignments so NW/SW and NE/SE align pixel-for-pixel vertically
  let left_axis_pad = Math.round(38*scale)
  let right_axis_pad = Math.min(Math.floor(ne_box.w*0.26), Math.max(70, Math.round(88*scale)))
  let graph_width_ratio = Math.max(0.45, Math.min(0.85, (app.graphWidthPct ?? 66)/100))
  let nw_avail_w = Math.max(60, nw_box.w - left_axis_pad - 6)
  let nw_plot_w = Math.max(40, Math.round(nw_avail_w*graph_width_ratio))
  let ne_avail_w = Math.max(60, ne_box.w - right_axis_pad - 6)
  let ne_plot_w = Math.max(40, Math.round(ne_avail_w*graph_width_ratio))

  //1. NW: Top N Economy (GDP PPP) line graph
  renderLineQuadrant(ctx, nw_box, frame.gdp_nw, {
    axisPadLeft: left_axis_pad,
    config: opts.config,
    graphWidthRatio: graph_width_ratio,
    hitTargets: hit_targets,
    isLightMode: opts.isLightMode,
    noDataLabel: opts.titles.noData,
    palette,
    quadrant: 'nw',
    scale,
    title: opts.titles.nw,
    unitSuffix: ' FY$2000',
    windowEnd: frame.window_end,
    windowStart: frame.window_start,
  })

  //2. NE: Top N Population line graph
  renderLineQuadrant(ctx, ne_box, frame.pop_ne, {
    axisPadLeft: right_axis_pad,
    config: opts.config,
    graphWidthRatio: graph_width_ratio,
    hitTargets: hit_targets,
    isLightMode: opts.isLightMode,
    noDataLabel: opts.titles.noData,
    palette,
    quadrant: 'ne',
    scale,
    title: opts.titles.ne,
    unitSuffix: '',
    windowEnd: frame.window_end,
    windowStart: frame.window_start,
  })

  //3. SW: Gini of Top N by total GDP PPP bar chart (aligned to NW Economy axis & plot width)
  renderGiniBarQuadrant(ctx, sw_box, frame.gini_sw, {
    alignedPlotW: nw_plot_w,
    axisPadLeft: left_axis_pad,
    config: opts.config,
    hitTargets: hit_targets,
    isLightMode: opts.isLightMode,
    noDataLabel: opts.titles.noData,
    palette,
    scale,
    title: opts.titles.sw,
  })

  //4. SE: Top N Largest Cities horizontal ranked bar chart (aligned to NE Population axis & plot width)
  renderCitiesBarQuadrant(ctx, se_box, frame.cities_se, {
    alignedBarMaxW: ne_plot_w,
    axisPadLeft: right_axis_pad,
    config: opts.config,
    hitTargets: hit_targets,
    isLightMode: opts.isLightMode,
    noDataLabel: opts.titles.noData,
    palette,
    scale,
    title: opts.titles.se,
  })

  ctx.restore()

  //Return statement
  return hit_targets
}


/**
 * Computes nice linear axis tick values for `[0, max_val]`.
 *
 * @param {number} arg0_max_val
 * @param {number} arg1_target_ticks
 *
 * @returns {{ max: number; ticks: number[] }}
 */
function computeLinearTicks (
  arg0_max_val: number,
  arg1_target_ticks: number
): { max: number; ticks: number[] } {
  //Convert from parameters
  let max_val = arg0_max_val
  let target_ticks = Math.max(2, arg1_target_ticks)

  //Guard clauses
  if (!Number.isFinite(max_val) || max_val <= 0)
    return { max: 1, ticks: [0, 1] }

  //Function body
  let rough_step = max_val/target_ticks
  let mag = Math.pow(10, Math.floor(Math.log10(rough_step)))
  let norm = rough_step/mag
  let step = mag
  if (norm <= 1.2) step = 1*mag
  else if (norm <= 2.4) step = 2*mag
  else if (norm <= 5.5) step = 5*mag
  else step = 10*mag

  let nice_max = Math.ceil(max_val/step)*step
  let ticks: number[] = []
  for (let v = 0; v <= nice_max + step*0.001; v += step)
    ticks.push(v)

  //Return statement
  return { max: nice_max, ticks }
}


/**
 * Computes nice logarithmic decade tick values for `[min_pos, max_val]`.
 *
 * @param {number} arg0_min_pos
 * @param {number} arg1_max_val
 *
 * @returns {{ maxLog: number; minLog: number; ticks: number[] }}
 */
function computeLogTicks (
  arg0_min_pos: number,
  arg1_max_val: number
): { maxLog: number; minLog: number; ticks: number[] } {
  //Convert from parameters
  let max_val = Math.max(10, arg1_max_val)
  let min_pos = Math.max(1, Math.min(arg0_min_pos, max_val/10))

  //Function body
  let min_exp = Math.floor(Math.log10(min_pos))
  let max_exp = Math.ceil(Math.log10(max_val))
  if (max_exp <= min_exp)
    max_exp = min_exp + 1

  let step = (max_exp - min_exp) > 5 ? 2 : 1
  let ticks: number[] = []
  for (let e = min_exp; e <= max_exp; e += step)
    ticks.push(Math.pow(10, e))

  //Return statement
  return { maxLog: max_exp, minLog: min_exp, ticks }
}


/**
 * Draws text with an optional high-contrast halo for crisp readability over transparent maps.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {string} arg1_text
 * @param {number} arg2_x
 * @param {number} arg3_y
 * @param {string} arg4_fill
 * @param {ResolvedPalette} arg5_palette
 * @param {boolean} arg6_halo
 *
 * @returns {void}
 */
function drawCrispText (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_text: string,
  arg2_x: number,
  arg3_y: number,
  arg4_fill: string,
  arg5_palette: ResolvedPalette,
  arg6_halo: boolean
): void {
  //Convert from parameters
  let ctx = arg0_ctx
  let fill = arg4_fill
  let halo = arg6_halo
  let palette = arg5_palette
  let text = arg1_text
  let x = arg2_x
  let y = arg3_y

  //Function body
  if (halo) {
    ctx.lineJoin = 'round'
    ctx.miterLimit = 2
    ctx.lineWidth = 2.6
    ctx.strokeStyle = palette.halo_css
    ctx.strokeText(text, x, y)
  }
  ctx.fillStyle = fill
  ctx.fillText(text, x, y)
}


/**
 * Adjusts dark or overly bright polity hex colours so lines and bars remain legible on dark or light basemaps.
 *
 * @param {string} arg0_hex
 * @param {boolean} arg1_is_light_mode
 *
 * @returns {string}
 */
function ensureLegibleStrokeColour (arg0_hex: string, arg1_is_light_mode: boolean): string {
  //Convert from parameters
  let hex = String(arg0_hex || '#c82828').trim()
  let is_light_mode = arg1_is_light_mode

  //Guard clauses
  if (!/^#[0-9a-fA-F]{6}$/.test(hex))
    return hex

  //Declare local instance variables
  let b = parseInt(hex.slice(5, 7), 16)
  let g = parseInt(hex.slice(3, 5), 16)
  let r = parseInt(hex.slice(1, 3), 16)
  let lum = (0.299*r + 0.587*g + 0.114*b)/255

  //Function body
  if (!is_light_mode && lum < 0.36) {
    let lift = (0.42 - lum)/(1 - lum + 0.001)
    r = Math.min(255, Math.round(r + (255 - r)*lift))
    g = Math.min(255, Math.round(g + (255 - g)*lift))
    b = Math.min(255, Math.round(b + (255 - b)*lift))
    return `rgb(${r}, ${g}, ${b})`
  }
  if (is_light_mode && lum > 0.72) {
    let scale = 0.62/(lum + 0.001)
    r = Math.max(0, Math.round(r*scale))
    g = Math.max(0, Math.round(g*scale))
    b = Math.max(0, Math.round(b*scale))
    return `rgb(${r}, ${g}, ${b})`
  }

  //Return statement
  return hex
}


/**
 * Parses a hex colour string into `[r, g, b]`, returning `[255, 255, 255]` on fallback.
 *
 * @param {string} arg0_hex
 *
 * @returns {[number, number, number]}
 */
function parseHexRgb (arg0_hex: string): [number, number, number] {
  //Convert from parameters
  let raw = String(arg0_hex || '').trim().replace(/^#/, '')

  //Guard clauses
  if (!/^[0-9a-fA-F]{6}$/.test(raw))
    return [255, 255, 255]

  //Return statement
  return [
    parseInt(raw.slice(0, 2), 16),
    parseInt(raw.slice(2, 4), 16),
    parseInt(raw.slice(4, 6), 16),
  ]
}


/**
 * Renders the SE quadrant: Top N Largest Cities horizontal ranked bar chart.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {QuadrantBox} arg1_box
 * @param {OverlayCityBarItem[]} arg2_cities
 * @param {any} arg3_opts
 *
 * @returns {void}
 */
function renderCitiesBarQuadrant (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_box: QuadrantBox,
  arg2_cities: OverlayCityBarItem[],
  arg3_opts: {
    alignedBarMaxW: number
    axisPadLeft: number
    config: OverlayGraphConfig
    hitTargets: OverlayGraphHitTarget[]
    isLightMode: boolean
    noDataLabel: string
    palette: ResolvedPalette
    scale: number
    title: string
  }
): void {
  //Convert from parameters
  let box = arg1_box
  let cities = arg2_cities
  let ctx = arg0_ctx
  let opts = arg3_opts

  //Declare local instance variables
  let app = opts.config.appearance
  let halo = app.showTextHalo
  let palette = opts.palette
  let scale = opts.scale
  let title_sz = Math.round(11*scale)
  let label_sz = Math.round(9.5*scale)
  let top_y = box.y + title_sz + 11
  let bar_x0 = box.x + opts.axisPadLeft

  //Function body
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
  drawCrispText(ctx, opts.title, bar_x0, box.y + 1, palette.font_css, palette, halo)

  if (cities.length === 0) {
    ctx.font = `500 ${label_sz}px ${FONT_FAMILY}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    drawCrispText(ctx, opts.noDataLabel, box.x + box.w/2, box.y + box.h/2, palette.muted_font_css, palette, halo)
    return
  }

  let plot_h = Math.max(24, box.y + box.h - top_y - 4)
  let max_pop = cities[0].population || 1
  let n = cities.length
  let row_h = plot_h/n
  let bar_h = Math.max(2, Math.min(row_h*0.72, row_h - 1.5))
  let fit_font = Math.max(7.5, Math.min(label_sz, row_h*0.86))

  let label_col_w = Math.max(40, opts.axisPadLeft - 4)
  let val_col_w = Math.max(34, Math.round(42*scale))
  let max_fit_w = Math.max(20, box.x + box.w - bar_x0 - val_col_w - 6)
  let bar_max_w = Math.max(20, Math.min(max_fit_w, opts.alignedBarMaxW))

  //Subtle vertical gridlines behind bars
  if (app.showGridlines && bar_max_w >= 40) {
    ctx.strokeStyle = palette.grid_css
    ctx.lineWidth = 0.75
    for (let g = 1; g <= 3; g++) {
      let gx = Math.round(bar_x0 + (bar_max_w*g)/3) + 0.5
      ctx.beginPath()
      ctx.moveTo(gx, top_y)
      ctx.lineTo(gx, top_y + plot_h)
      ctx.stroke()
    }
  }

  //Left vertical baseline
  ctx.strokeStyle = palette.axis_css
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(Math.round(bar_x0) + 0.5, top_y)
  ctx.lineTo(Math.round(bar_x0) + 0.5, top_y + plot_h)
  ctx.stroke()

  ctx.font = `600 ${fit_font}px ${FONT_FAMILY}`
  ctx.textBaseline = 'middle'
  let label_stride = row_h < 8.5 ? Math.ceil(9/Math.max(1, row_h)) : 1

  for (let i = 0; i < n; i++) {
    let city = cities[i]
    let ry = top_y + i*row_h
    let cy = ry + row_h/2
    let bw = Math.max(2, (city.population/max_pop)*bar_max_w)
    let raw_colour = app.strokeColourMode === 'custom'
      ? app.customStrokeColour
      : ensureLegibleStrokeColour(city.color, opts.isLightMode)

    ctx.save()
    ctx.globalAlpha = Math.max(0.15, Math.min(1, app.barOpacity))
    ctx.fillStyle = raw_colour
    ctx.fillRect(bar_x0 + 1, ry + (row_h - bar_h)/2, bw, bar_h)
    ctx.restore()

    if (i%label_stride === 0) {
      //City name on left (trimmed to fit column)
      ctx.textAlign = 'right'
      let trimmed_name = truncateTextToWidth(ctx, city.name, label_col_w - 4)
      drawCrispText(ctx, trimmed_name, bar_x0 - 4, cy, palette.font_css, palette, halo)

      //Population value at bar tip
      ctx.textAlign = 'left'
      let val_str = formatEuropeanAbbrev(city.population, 1)
      drawCrispText(ctx, val_str, bar_x0 + bw + 4, cy, palette.muted_font_css, palette, halo)
    }

    opts.hitTargets.push({
      color: raw_colour,
      detailLines: [
        `#${city.rank} · ${formatEuropeanAbbrev(city.population, 2)}`,
        ...(city.region ? [city.region] : []),
      ],
      quadrant: 'se',
      rect: { h: Math.max(6, row_h), w: box.w, x: box.x, y: ry },
      title: city.name,
    })
  }
}


/**
 * Renders the SW quadrant: vertical bar chart of Gini (%) for Top N polities by total GDP (PPP).
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {QuadrantBox} arg1_box
 * @param {OverlayGiniBarItem[]} arg2_items
 * @param {any} arg3_opts
 *
 * @returns {void}
 */
function renderGiniBarQuadrant (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_box: QuadrantBox,
  arg2_items: OverlayGiniBarItem[],
  arg3_opts: {
    alignedPlotW: number
    axisPadLeft: number
    config: OverlayGraphConfig
    hitTargets: OverlayGraphHitTarget[]
    isLightMode: boolean
    noDataLabel: string
    palette: ResolvedPalette
    scale: number
    title: string
  }
): void {
  //Convert from parameters
  let box = arg1_box
  let ctx = arg0_ctx
  let items = arg2_items
  let opts = arg3_opts

  //Declare local instance variables
  let app = opts.config.appearance
  let halo = app.showTextHalo
  let pad_left = opts.axisPadLeft
  let palette = opts.palette
  let scale = opts.scale
  let title_sz = Math.round(11*scale)
  let tick_sz = Math.round(9*scale)

  //Function body
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
  drawCrispText(ctx, opts.title, box.x + pad_left, box.y + 1, palette.font_css, palette, halo)

  if (items.length === 0) {
    ctx.font = `500 ${tick_sz}px ${FONT_FAMILY}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    drawCrispText(ctx, opts.noDataLabel, box.x + box.w/2, box.y + box.h/2, palette.muted_font_css, palette, halo)
    return
  }

  let pad_right = 6
  let pad_top = title_sz + 11
  let plot_x = box.x + pad_left
  let plot_y = box.y + pad_top
  let max_fit_w = Math.max(40, box.w - pad_left - pad_right)
  let plot_w = Math.max(40, Math.min(max_fit_w, opts.alignedPlotW))
  let n = items.length
  let slot_w = plot_w/n
  let bar_font = Math.max(6.4, Math.min(Math.round(8.5*scale), slot_w*0.85))

  //Measure longest slanted polity label so NO ellipsis truncation is needed
  ctx.font = `600 ${bar_font}px ${FONT_FAMILY}`
  let max_lbl_px = 0
  for (let i = 0; i < n; i++) {
    let mw = ctx.measureText(items[i].short_name).width
    if (mw > max_lbl_px)
      max_lbl_px = mw
  }
  let max_allowed_bottom = Math.max(36, Math.round((box.h - pad_top)*0.44))
  let needed_bottom = Math.ceil(max_lbl_px*0.707) + Math.round(10*scale)
  if (needed_bottom > max_allowed_bottom && max_lbl_px > 0) {
    let shrink = (max_allowed_bottom - Math.round(10*scale))/(max_lbl_px*0.707)
    bar_font = Math.max(6.2, bar_font*Math.min(1, Math.max(0.65, shrink)))
    needed_bottom = max_allowed_bottom
  }
  let pad_bottom = Math.max(Math.round(38*scale), Math.min(max_allowed_bottom, needed_bottom))
  let plot_h = Math.max(30, box.h - pad_top - pad_bottom)

  let max_gini = 0
  for (let i = 0; i < items.length; i++) {
    if (items[i].gini > max_gini)
      max_gini = items[i].gini
  }
  let y_max = Math.max(50, Math.min(100, Math.ceil(max_gini/10)*10 + 10))
  let y_ticks = y_max >= 80 ? [0, 20, 40, 60, 80] : [0, 20, 40, 60]
  if (y_max === 100 && !y_ticks.includes(100))
    y_ticks.push(100)

  //Horizontal gridlines + Y ticks
  ctx.font = `500 ${tick_sz}px ${FONT_FAMILY}`
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  for (let i = 0; i < y_ticks.length; i++) {
    let tv = y_ticks[i]
    if (tv > y_max)
      continue
    let py = plot_y + plot_h - (tv/y_max)*plot_h
    if (app.showGridlines && tv > 0) {
      ctx.strokeStyle = palette.grid_css
      ctx.lineWidth = 0.75
      ctx.beginPath()
      ctx.moveTo(plot_x, Math.round(py) + 0.5)
      ctx.lineTo(plot_x + plot_w, Math.round(py) + 0.5)
      ctx.stroke()
    }
    drawCrispText(ctx, `${tv}%`, plot_x - 4, py, palette.muted_font_css, palette, halo)
  }

  //Axes
  ctx.strokeStyle = palette.axis_css
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(Math.round(plot_x) + 0.5, plot_y)
  ctx.lineTo(Math.round(plot_x) + 0.5, plot_y + plot_h)
  ctx.lineTo(plot_x + plot_w, Math.round(plot_y + plot_h) + 0.5)
  ctx.stroke()

  let bar_w = Math.max(2, Math.min(26, slot_w*0.74))
  let label_stride = slot_w < 7.5 ? Math.ceil(7.5/Math.max(1, slot_w)) : 1

  for (let i = 0; i < n; i++) {
    let it = items[i]
    let bx = plot_x + i*slot_w + (slot_w - bar_w)/2
    let clamped_g = Math.max(0, Math.min(y_max, it.gini))
    let bh = (clamped_g/y_max)*plot_h
    let by = plot_y + plot_h - bh
    let bar_colour = app.strokeColourMode === 'custom'
      ? app.customStrokeColour
      : ensureLegibleStrokeColour(it.color, opts.isLightMode)

    if (bh > 0.5) {
      ctx.save()
      ctx.globalAlpha = Math.max(0.15, Math.min(1, app.barOpacity))
      ctx.fillStyle = bar_colour
      ctx.fillRect(bx, by, bar_w, bh)
      ctx.restore()
    }

    //Compact value above bar when slot is wide enough
    if (slot_w >= 15 && it.gini > 0) {
      let val_font = Math.max(7, Math.min(Math.round(8*scale), slot_w*0.52))
      ctx.font = `600 ${val_font}px ${FONT_FAMILY}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'bottom'
      drawCrispText(ctx, `${Math.round(it.gini)}`, bx + bar_w/2, by - 1, palette.muted_font_css, palette, halo)
    }

    //Angled X-axis polity label (full untruncated name — zero ellipses)
    if (i%label_stride === 0) {
      ctx.save()
      ctx.translate(bx + bar_w/2, plot_y + plot_h + 4)
      ctx.rotate(-Math.PI/4)
      ctx.font = `600 ${bar_font}px ${FONT_FAMILY}`
      ctx.textAlign = 'right'
      ctx.textBaseline = 'top'
      drawCrispText(ctx, it.short_name, 0, 0, palette.font_css, palette, halo)
      ctx.restore()
    }

    opts.hitTargets.push({
      color: bar_colour,
      detailLines: [
        `Gini: ${formatEuropeanPercent(it.gini, 1)}`,
        `GDP #${it.gdp_rank}: ${formatEuropeanAbbrev(it.gdp, 2)} FY$2000`,
        `Pop: ${formatEuropeanAbbrev(it.pop, 2)}`,
      ],
      quadrant: 'sw',
      rect: { h: plot_h + pad_bottom, w: Math.max(6, slot_w), x: plot_x + i*slot_w, y: plot_y },
      title: it.full_name,
    })
  }
}


/**
 * Renders either the NW (Economy GDP PPP) or NE (Population) historical line chart quadrant.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {QuadrantBox} arg1_box
 * @param {OverlayLineSeries[]} arg2_series
 * @param {any} arg3_opts
 *
 * @returns {void}
 */
function renderLineQuadrant (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_box: QuadrantBox,
  arg2_series: OverlayLineSeries[],
  arg3_opts: {
    axisPadLeft: number
    config: OverlayGraphConfig
    graphWidthRatio: number
    hitTargets: OverlayGraphHitTarget[]
    isLightMode: boolean
    noDataLabel: string
    palette: ResolvedPalette
    quadrant: 'ne' | 'nw'
    scale: number
    title: string
    unitSuffix: string
    windowEnd: number
    windowStart: number
  }
): void {
  //Convert from parameters
  let box = arg1_box
  let ctx = arg0_ctx
  let opts = arg3_opts
  let series = arg2_series

  //Declare local instance variables
  let app = opts.config.appearance
  let halo = app.showTextHalo
  let is_log = app.yScale === 'log'
  let pad_left = opts.axisPadLeft
  let palette = opts.palette
  let scale = opts.scale
  let title_sz = Math.round(11*scale)
  let tick_sz = Math.round(9*scale)

  //Function body
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
  drawCrispText(ctx, opts.title, box.x + pad_left, box.y + 1, palette.font_css, palette, halo)

  if (series.length === 0) {
    ctx.font = `500 ${tick_sz}px ${FONT_FAMILY}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    drawCrispText(ctx, opts.noDataLabel, box.x + box.w/2, box.y + box.h/2, palette.muted_font_css, palette, halo)
    return
  }

  let avail_w = Math.max(60, box.w - pad_left - 6)
  let plot_w = Math.max(40, Math.round(avail_w*opts.graphWidthRatio))
  let pad_right = Math.max(24, avail_w - plot_w)
  let pad_top = title_sz + 11
  let pad_bottom = Math.round(16*scale)
  let plot_x = box.x + pad_left
  let plot_y = box.y + pad_top
  let plot_h = Math.max(30, box.h - pad_top - pad_bottom)

  let max_val = 0
  let min_pos = Infinity
  for (let s = 0; s < series.length; s++) {
    let pts = series[s].points
    for (let p = 0; p < pts.length; p++) {
      let v = pts[p].v
      if (v > max_val) max_val = v
      if (v > 0 && v < min_pos) min_pos = v
    }
  }
  if (max_val <= 0) max_val = 1
  if (!Number.isFinite(min_pos)) min_pos = 1

  let lin_scale = !is_log ? computeLinearTicks(max_val, 4) : null
  let log_scale = is_log ? computeLogTicks(min_pos, max_val) : null

  let mapY = (arg0_v: number): number => {
    if (is_log && log_scale) {
      let lv = Math.log10(Math.max(1, arg0_v))
      let frac = (lv - log_scale.minLog)/Math.max(0.001, log_scale.maxLog - log_scale.minLog)
      return plot_y + plot_h - Math.max(0, Math.min(1, frac))*plot_h
    }
    let frac = arg0_v/Math.max(1e-9, lin_scale!.max)
    return plot_y + plot_h - Math.max(0, Math.min(1, frac))*plot_h
  }

  let span_x = Math.max(1, opts.windowEnd - opts.windowStart)
  let mapX = (arg0_yr: number): number => {
    let frac = (arg0_yr - opts.windowStart)/span_x
    return plot_x + Math.max(0, Math.min(1, frac))*plot_w
  }

  //Horizontal gridlines + Y ticks
  let y_ticks = is_log ? log_scale!.ticks : lin_scale!.ticks
  ctx.font = `500 ${tick_sz}px ${FONT_FAMILY}`
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  for (let i = 0; i < y_ticks.length; i++) {
    let tv = y_ticks[i]
    let py = mapY(tv)
    if (app.showGridlines && i > 0) {
      ctx.strokeStyle = palette.grid_css
      ctx.lineWidth = 0.75
      ctx.beginPath()
      ctx.moveTo(plot_x, Math.round(py) + 0.5)
      ctx.lineTo(plot_x + plot_w, Math.round(py) + 0.5)
      ctx.stroke()
    }
    drawCrispText(ctx, formatEuropeanAbbrev(tv, 1), plot_x - 4, py, palette.muted_font_css, palette, halo)
  }

  //X ticks (start, mid, end)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  let mid_yr = opts.windowStart + span_x*0.5
  let x_ticks = [opts.windowStart, mid_yr, opts.windowEnd]
  for (let i = 0; i < x_ticks.length; i++) {
    let tx = mapX(x_ticks[i])
    if (app.showGridlines && i === 1) {
      ctx.strokeStyle = palette.grid_css
      ctx.lineWidth = 0.75
      ctx.beginPath()
      ctx.moveTo(Math.round(tx) + 0.5, plot_y)
      ctx.lineTo(Math.round(tx) + 0.5, plot_y + plot_h)
      ctx.stroke()
    }
    ctx.textAlign = i === 0 ? 'left' : (i === 2 ? 'right' : 'center')
    drawCrispText(ctx, formatCompactOverlayYear(x_ticks[i]), tx, plot_y + plot_h + 3, palette.muted_font_css, palette, halo)
  }

  //Axes
  ctx.strokeStyle = palette.axis_css
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(Math.round(plot_x) + 0.5, plot_y)
  ctx.lineTo(Math.round(plot_x) + 0.5, plot_y + plot_h)
  ctx.lineTo(plot_x + plot_w, Math.round(plot_y + plot_h) + 0.5)
  ctx.stroke()

  //Draw lines back-to-front (lowest rank first so #1 leader paints crisply on top)
  let base_lw = Math.max(0.5, Math.min(5, app.lineWidth || 1.6))
  let label_candidates: Array<{
    color: string
    name_text: string
    raw_y: number
    rank: number
    val_text: string
    y: number
  }> = []

  ctx.save()
  ctx.beginPath()
  ctx.rect(plot_x - 1, plot_y - 2, plot_w + 4, plot_h + 4)
  ctx.clip()

  for (let s = series.length - 1; s >= 0; s--) {
    let ser = series[s]
    let pts = ser.points
    if (pts.length === 0)
      continue

    let stroke_colour = app.strokeColourMode === 'custom'
      ? app.customStrokeColour
      : ensureLegibleStrokeColour(ser.color, opts.isLightMode)

    let rank_alpha = ser.rank <= 3 ? 0.98 : (ser.rank <= 10 ? 0.86 : 0.72)
    let rank_lw = ser.rank <= 3 ? base_lw*1.2 : (ser.rank <= 10 ? base_lw : Math.max(0.7, base_lw*0.85))

    ctx.save()
    ctx.globalAlpha = rank_alpha
    ctx.strokeStyle = stroke_colour
    ctx.lineWidth = rank_lw
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'

    if (pts.length >= 2) {
      ctx.beginPath()
      ctx.moveTo(mapX(pts[0].y), mapY(pts[0].v))
      for (let p = 1; p < pts.length; p++)
        ctx.lineTo(mapX(pts[p].y), mapY(pts[p].v))
      ctx.stroke()
    }

    let tip = pts[pts.length - 1]
    let tx = mapX(tip.y)
    let ty = mapY(tip.v)

    ctx.fillStyle = stroke_colour
    ctx.beginPath()
    ctx.arc(tx, ty, Math.max(1.8, rank_lw + 0.7), 0, Math.PI*2)
    ctx.fill()
    ctx.restore()

    label_candidates.push({
      color: stroke_colour,
      name_text: ser.short_name,
      raw_y: ty,
      rank: ser.rank,
      val_text: formatEuropeanAbbrev(ser.current_value, 1),
      y: ty,
    })

    opts.hitTargets.push({
      color: stroke_colour,
      detailLines: [
        `#${ser.rank} · ${formatEuropeanAbbrev(ser.current_value, 2)}${opts.unitSuffix}`,
      ],
      quadrant: opts.quadrant,
      rect: { h: 12, w: pad_right + 16, x: plot_x + plot_w - 8, y: ty - 6 },
      title: ser.full_name,
    })
  }
  ctx.restore()

  //Collision-resolved direct right-side labels (top-ranked prioritised to fit available height)
  let lbl_font = Math.max(7.5, Math.round(8.8*scale))
  let min_gap = lbl_font + 3.2
  let max_labels = Math.max(1, Math.floor((plot_h + 6)/min_gap))
  let kept = label_candidates
    .sort((arg0_a, arg1_b) => arg0_a.rank - arg1_b.rank)
    .slice(0, max_labels)
    .sort((arg0_a, arg1_b) => arg0_a.raw_y - arg1_b.raw_y)

  //Iterative relaxation to resolve overlaps while staying inside [plot_y, plot_y + plot_h]
  for (let pass = 0; pass < 6; pass++) {
    for (let i = 1; i < kept.length; i++) {
      let diff = kept[i].y - kept[i - 1].y
      if (diff < min_gap) {
        let push = (min_gap - diff)*0.5
        kept[i - 1].y -= push
        kept[i].y += push
      }
    }
    if (kept.length > 0 && kept[0].y < plot_y)
      kept[0].y = plot_y
    if (kept.length > 0 && kept[kept.length - 1].y > plot_y + plot_h)
      kept[kept.length - 1].y = plot_y + plot_h
    for (let i = kept.length - 2; i >= 0; i--) {
      if (kept[i + 1].y - kept[i].y < min_gap)
        kept[i].y = kept[i + 1].y - min_gap
    }
    if (kept.length > 0 && kept[0].y < plot_y) {
      kept[0].y = plot_y
      for (let i = 1; i < kept.length; i++) {
        if (kept[i].y - kept[i - 1].y < min_gap)
          kept[i].y = kept[i - 1].y + min_gap
      }
    }
  }

  ctx.font = `600 ${lbl_font}px ${FONT_FAMILY}`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  let label_x = plot_x + plot_w + 5
  let max_lbl_w = Math.max(20, box.x + box.w - label_x - 2)
  let use_constant_text = app.fontColourMode === 'constant' || app.fontColour !== 'auto'

  for (let i = 0; i < kept.length; i++) {
    let lb = kept[i]
    //Subtle leader tick connecting tip to label
    ctx.strokeStyle = lb.color
    ctx.globalAlpha = 0.55
    ctx.lineWidth = 0.8
    ctx.beginPath()
    ctx.moveTo(plot_x + plot_w + 1, lb.raw_y)
    ctx.lineTo(label_x - 2, lb.y)
    ctx.stroke()
    ctx.globalAlpha = 1

    let lbl_colour = use_constant_text ? palette.font_css : lb.color
    //Number on the left, followed by polity name so truncation never drops the data value
    let val_prefix = `${lb.val_text} `
    let val_w = ctx.measureText(val_prefix).width
    let remaining_w = max_lbl_w - val_w
    let final_txt = remaining_w > 12
      ? `${val_prefix}${truncateTextToWidth(ctx, lb.name_text, remaining_w)}`
      : lb.val_text
    drawCrispText(ctx, final_txt, label_x, lb.y, lbl_colour, palette, halo)
  }
}


/**
 * Resolves effective CSS colours for text, halo, axes, gridlines, and backdrop from Appearance config + theme.
 *
 * @param {OverlayGraphConfig['appearance']} arg0_appearance
 * @param {boolean} arg1_is_light_mode
 *
 * @returns {ResolvedPalette}
 */
function resolveOverlayPalette (
  arg0_appearance: OverlayGraphConfig['appearance'],
  arg1_is_light_mode: boolean
): ResolvedPalette {
  //Convert from parameters
  let app = arg0_appearance
  let is_light_mode = arg1_is_light_mode

  //Declare local instance variables
  let font_hex = app.fontColour === 'auto'
    ? (is_light_mode ? '#0f0f0f' : '#ffffff')
    : app.fontColour
  let rgb = parseHexRgb(font_hex)
  let lum = (0.299*rgb[0] + 0.587*rgb[1] + 0.114*rgb[2])/255
  let is_light_font = lum >= 0.45

  let axis_css = app.axisColour === 'auto'
    ? (is_light_mode ? 'rgba(15, 15, 15, 0.38)' : 'rgba(255, 255, 255, 0.35)')
    : app.axisColour

  let grid_css = app.gridColour === 'auto'
    ? (is_light_mode ? 'rgba(15, 15, 15, 0.14)' : 'rgba(255, 255, 255, 0.14)')
    : `rgba(${parseHexRgb(app.gridColour).join(', ')}, 0.32)`

  let bg_op = Math.max(0, Math.min(0.95, app.backgroundOpacity || 0))
  let bg_css = bg_op > 0.004
    ? (is_light_mode ? `rgba(248, 248, 250, ${bg_op})` : `rgba(12, 12, 14, ${bg_op})`)
    : null

  //Return statement
  return {
    axis_css,
    bg_css,
    font_css: font_hex,
    grid_css,
    halo_css: is_light_font ? 'rgba(0, 0, 0, 0.80)' : 'rgba(255, 255, 255, 0.86)',
    is_light_font,
    muted_font_css: `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.78)`,
  }
}


/**
 * Truncates text with an ellipsis so its measured width does not exceed `arg2_max_w`.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {string} arg1_text
 * @param {number} arg2_max_w
 *
 * @returns {string}
 */
function truncateTextToWidth (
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

  //Function body
  let lo = 1
  let hi = text.length
  for (let iter = 0; iter < 12 && lo < hi; iter++) {
    let mid = (lo + hi + 1) >> 1
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= max_w)
      lo = mid
    else
      hi = mid - 1
  }

  //Return statement
  return `${text.slice(0, lo)}…`
}
