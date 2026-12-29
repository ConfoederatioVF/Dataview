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

import type { OverlayGraphChartId, OverlayGraphChartOrder, OverlayGraphConfig } from '@framework/geopng/types.ts'
import { DEFAULT_OVERLAY_GRAPH_CHART_ORDER } from '@framework/geopng/types.ts'
import {
  formatCompactOverlayYear,
  formatEuropeanAbbrev,
  formatEuropeanPercent,
  type EvaluatedOverlayGraphFrame,
  type OverlayCityBarItem,
  type OverlayGiniBarItem,
  type OverlayLineSeries,
} from '@framework/overlay_graph/overlay_graph_client.ts'
import type {
  EvaluatedEventEntry,
  EvaluatedEventsByCategory,
  EvaluatedPyramidsFrame,
  EvaluatedSectorsFrame,
} from '@framework/overlay_graph/overlay_graph_extra_client.ts'
import {
  computeLinearTicks,
  computeLogTicks,
  drawCrispText,
  ensureLegibleStrokeColour,
  resolveOverlayPalette,
  type OverlayGraphResolvedPalette,
} from './overlay_graph_draw_utils.ts'
import {
  computeOverlayGraphLayout,
  truncateOverlayText,
  type OverlayGraphQuadrantBox,
  type OverlayGraphSlotLayout,
} from './overlay_graph_layout.ts'
import { renderEventsBoxQuadrant, type EventLegendLabels } from './overlay_graph_events_renderer.ts'
import { renderPopulationPyramidsQuadrant } from './overlay_graph_pyramid_renderer.ts'
import { renderSectorsBarQuadrant, type SectorLegendLabels } from './overlay_graph_sectors_renderer.ts'
import {
  buildCitiesSlotSignature,
  buildGiniSlotSignature,
  buildLinePlotBodySignature,
  buildPyramidsSlotSignature,
  buildSectorsSlotSignature,
  renderCachedChartSlot,
} from './overlay_graph_slot_cache.ts'

export interface OverlayGraphChartTitles {
  area?: string
  eventLabels?: EventLegendLabels
  events?: string
  femaleLabel?: string
  maleLabel?: string
  ne: string
  neContinent?: string
  noData: string
  nw: string
  nwContinent?: string
  pyramids?: string
  se: string
  sectorLabels?: SectorLegendLabels
  sectors?: string
  sw: string
  swContinent?: string
  worldGdpTitle?: string
  worldPopTitle?: string
  worldPrefix?: string
}

export interface OverlayGraphHitTarget {
  color: string
  detailLines: string[]
  quadrant: string
  rect: { h: number; w: number; x: number; y: number }
  title: string
}

export interface OverlayGraphRenderOptions {
  backgroundOpacity?: number
  chartOrder?: OverlayGraphChartOrder
  columns?: number
  config: OverlayGraphConfig
  dpr: number
  enableSlotCache?: boolean
  eventBoxBgOpacity?: number
  eventBoxWidthPx?: number
  events?: EvaluatedEventEntry[]
  eventsByCategory?: EvaluatedEventsByCategory | null
  fontScale?: number
  frame: EvaluatedOverlayGraphFrame
  graphWidthPct?: number
  height: number
  isLightMode: boolean
  pyramids?: EvaluatedPyramidsFrame | null
  sectors?: EvaluatedSectorsFrame | null
  skipHitTargets?: boolean
  slotCachePrefix?: string
  titles: OverlayGraphChartTitles
  width: number
}

export interface OverlayGraphRenderResult {
  hit_targets: OverlayGraphHitTarget[]
  slots: OverlayGraphSlotLayout[]
}

let FONT_FAMILY = 'Karla, -apple-system, BlinkMacSystemFont, sans-serif'
let EUROPEAN_INT_FORMATTER = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 })
let WIDEST_DIGIT_CACHE = new Map<number, string>()


/**
 * Finds the widest decimal digit (`'0'..'9'`) in the overlay headline font at `arg1_font_size`
 * so worst-case reference width sizing never underestimates any frame's live digits.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {number} arg1_font_size
 *
 * @returns {string}
 */
function findWidestHeadlineDigit (arg0_ctx: CanvasRenderingContext2D, arg1_font_size: number): string {
  //Convert from parameters
  let ctx = arg0_ctx
  let font_size = arg1_font_size

  //Guard clauses
  let cached = WIDEST_DIGIT_CACHE.get(font_size)
  if (cached)
    return cached

  //Declare local instance variables
  let best_digit = '8'
  let best_w = -1

  //Function body
  ctx.font = `700 ${font_size}px ${FONT_FAMILY}`
  for (let i = 0; i <= 9; i++) {
    let ch = String(i)
    let w = ctx.measureText(ch).width
    if (w > best_w) {
      best_w = w
      best_digit = ch
    }
  }
  WIDEST_DIGIT_CACHE.set(font_size, best_digit)

  //Return statement
  return best_digit
}


/**
 * Formats a World headline integer using European full-stop thousands separators
 * (e.g. `4.256.880.990`), consistent with comma decimals across Dataview.
 *
 * @param {number} arg0_value
 *
 * @returns {string}
 */
function formatEuropeanInteger (arg0_value: number): string {
  //Convert from parameters
  let val = Number.isFinite(arg0_value) ? Math.round(arg0_value) : 0

  //Return statement
  return EUROPEAN_INT_FORMATTER.format(val)
}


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
  let palette = resolveOverlayPalette(app, opts.isLightMode, opts.backgroundOpacity)
  let scale = Math.max(0.7, Math.min(1.6, opts.fontScale ?? app.fontScale ?? 1.0))
  let w = Math.max(1, Math.floor(opts.width))

  //Function body
  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  if (palette.bg_css) {
    ctx.fillStyle = palette.bg_css
    ctx.fillRect(0, 0, w, h)
  }

  //Resolve chart list for this compositor window
  let raw_order = opts.chartOrder || opts.config.chartOrder
  let chart_order: OverlayGraphChartOrder = (Array.isArray(raw_order) && raw_order.length > 0)
    ? raw_order
    : DEFAULT_OVERLAY_GRAPH_CHART_ORDER
  let layout = computeOverlayGraphLayout({
    chartOrder: chart_order,
    columns: opts.columns,
    eventBoxWidthPx: opts.eventBoxWidthPx ?? opts.config.eventBoxWidthPx,
    graphWidthPct: opts.graphWidthPct ?? app.graphWidthPct ?? 66,
    height: h,
    scale,
    width: w,
  })

  //World headline indicator sizing & visibility modes (reserve kept steady per row so visible graphs retain position)
  let show_world = app.showWorldIndicators !== false
  let world_gdp_mode = app.worldGdpMode || 'first_polities'
  let world_pop_mode = app.worldPopMode || 'always'
  let world_scale = Math.max(1.0, Math.min(2.4, app.worldIndicatorScale ?? 1.45))
  let world_val_sz = Math.round(13.5*scale*world_scale)
  let hasWorldReserveOnChart = (arg0_id: OverlayGraphChartId): boolean =>
    show_world && ((arg0_id === 'economy' && world_gdp_mode !== 'off') || (arg0_id === 'population' && world_pop_mode !== 'off'))
  let shouldShowWorldOnChart = (arg0_id: OverlayGraphChartId): boolean => {
    if (!show_world)
      return false
    if (arg0_id === 'economy') {
      if (frame.world_gdp <= 0 || world_gdp_mode === 'off')
        return false
      if (world_gdp_mode === 'first_polities')
        return (frame.first_gdp_polity_year !== null && frame.current_year >= frame.first_gdp_polity_year) || (!frame.gdp_is_continent && frame.gdp_nw.length > 0)
      if (world_gdp_mode === 'after_year')
        return app.worldGdpAfterYear === null || app.worldGdpAfterYear === undefined || frame.current_year >= app.worldGdpAfterYear
      return true
    }
    if (arg0_id === 'population') {
      if (frame.world_pop <= 0 || world_pop_mode === 'off')
        return false
      if (world_pop_mode === 'first_polities')
        return (frame.first_pop_polity_year !== null && frame.current_year >= frame.first_pop_polity_year) || (!frame.pop_is_continent && frame.pop_ne.length > 0)
      if (world_pop_mode === 'after_year')
        return app.worldPopAfterYear === null || app.worldPopAfterYear === undefined || frame.current_year >= app.worldPopAfterYear
      return true
    }
    return false
  }

  let row_reserves: number[] = new Array(layout.rows).fill(0)
  let row_world_font_sz: number[] = new Array(layout.rows).fill(world_val_sz)
  let widest_digit = findWidestHeadlineDigit(ctx, world_val_sz)
  let world_prefix = opts.titles.worldPrefix || '(World)'

  //Compute a single time-invariant headline font size per row from worst-case dataset totals so titles never bounce as numbers change
  for (let i = 0; i < layout.slots.length; i++) {
    let sl = layout.slots[i]
    if (!hasWorldReserveOnChart(sl.chart_id))
      continue
    let ref_max = sl.chart_id === 'economy'
      ? (frame.max_world_gdp > 0 ? frame.max_world_gdp : frame.world_gdp)
      : (frame.max_world_pop > 0 ? frame.max_world_pop : frame.world_pop)
    let ref_digits = formatEuropeanInteger(Math.max(1, ref_max)).replace(/\d/g, widest_digit)
    let ref_text = `${world_prefix} ${ref_digits}`
    let max_headline_w = Math.max(60, sl.box.w - sl.axis_pad_left - 6)
    ctx.font = `700 ${world_val_sz}px ${FONT_FAMILY}`
    let measured_w = ctx.measureText(ref_text).width
    if (measured_w > max_headline_w && measured_w > 0) {
      let fit_sz = Math.max(10, Math.floor(world_val_sz*(max_headline_w/measured_w)))
      if (fit_sz < row_world_font_sz[sl.row_idx])
        row_world_font_sz[sl.row_idx] = fit_sz
    }
  }
  for (let i = 0; i < layout.slots.length; i++) {
    let sl = layout.slots[i]
    if (hasWorldReserveOnChart(sl.chart_id))
      row_reserves[sl.row_idx] = row_world_font_sz[sl.row_idx] + 5
  }

  let use_slot_cache = Boolean(opts.enableSlotCache)
  let slot_prefix = opts.slotCachePrefix || 'win'
  let base_style_sig = `${dpr}|${scale.toFixed(3)}|${opts.isLightMode ? 1 : 0}|${app.yScale}|${app.showGridlines ? 1 : 0}|${app.showTextHalo ? 1 : 0}|${app.strokeColourMode}|${app.customStrokeColour}|${app.fontColourMode}|${app.fontColour}|${app.barOpacity}|${app.lineWidth}`

  for (let i = 0; i < layout.slots.length; i++) {
    let slot = layout.slots[i]
    let box = slot.box
    let chart_id = slot.chart_id
    let col_axis_pad = slot.axis_pad_left
    let col_plot_w = slot.plot_w
    let quad_key = slot.quadrant
    let row_reserve = row_reserves[slot.row_idx] || 0
    let row_world_sz = row_world_font_sz[slot.row_idx] || world_val_sz
    let slot_cache_key = `${slot_prefix}|${quad_key}`

    if (chart_id === 'economy') {
      renderLineQuadrant(ctx, box, frame.gdp_nw, {
        alignedPlotW: col_plot_w,
        axisPadLeft: col_axis_pad,
        baseStyleSig: base_style_sig,
        config: opts.config,
        dpr,
        enableSlotCache: use_slot_cache,
        evictedSeries: frame.evicted_gdp_nw,
        hitTargets: hit_targets,
        isLightMode: opts.isLightMode,
        noDataLabel: opts.titles.noData,
        palette,
        quadrant: quad_key,
        scale,
        skipHitTargets: opts.skipHitTargets,
        slotCacheKey: slot_cache_key,
        title: frame.gdp_is_continent ? (opts.titles.nwContinent || opts.titles.nw) : opts.titles.nw,
        topReserveHeight: row_reserve,
        unitSuffix: ' FY$2000',
        windowEnd: frame.window_end,
        windowStart: frame.gdp_window_start,
        worldIndicator: shouldShowWorldOnChart('economy')
          ? {
              fallbackTitle: opts.titles.worldGdpTitle || 'GDP PPP, FY$2000',
              fontSize: row_world_sz,
              text: `${world_prefix} ${formatEuropeanInteger(frame.world_gdp)}`,
            }
          : undefined,
      })
    } else if (chart_id === 'population') {
      renderLineQuadrant(ctx, box, frame.pop_ne, {
        alignedPlotW: col_plot_w,
        axisPadLeft: col_axis_pad,
        baseStyleSig: base_style_sig,
        config: opts.config,
        dpr,
        enableSlotCache: use_slot_cache,
        evictedSeries: frame.evicted_pop_ne,
        hitTargets: hit_targets,
        isLightMode: opts.isLightMode,
        noDataLabel: opts.titles.noData,
        palette,
        quadrant: quad_key,
        scale,
        skipHitTargets: opts.skipHitTargets,
        slotCacheKey: slot_cache_key,
        title: frame.pop_is_continent ? (opts.titles.neContinent || opts.titles.ne) : opts.titles.ne,
        topReserveHeight: row_reserve,
        unitSuffix: '',
        windowEnd: frame.window_end,
        windowStart: frame.pop_window_start,
        worldIndicator: shouldShowWorldOnChart('population')
          ? {
              fallbackTitle: opts.titles.worldPopTitle || 'Population',
              fontSize: row_world_sz,
              text: `${world_prefix} ${formatEuropeanInteger(frame.world_pop)}`,
            }
          : undefined,
      })
    } else if (chart_id === 'area') {
      renderLineQuadrant(ctx, box, frame.area_series, {
        alignedPlotW: col_plot_w,
        axisPadLeft: col_axis_pad,
        baseStyleSig: base_style_sig,
        config: opts.config,
        dpr,
        enableSlotCache: use_slot_cache,
        evictedSeries: frame.evicted_area_series,
        hitTargets: hit_targets,
        isLightMode: opts.isLightMode,
        noDataLabel: opts.titles.noData,
        palette,
        quadrant: quad_key,
        scale,
        skipHitTargets: opts.skipHitTargets,
        slotCacheKey: slot_cache_key,
        stepWise: true,
        title: opts.titles.area || `Top ${opts.config.counts.area ?? 20} Area (km²)`,
        topReserveHeight: row_reserve,
        unitSuffix: ' km²',
        windowEnd: frame.window_end,
        windowStart: frame.area_window_start,
      })
    } else if (chart_id === 'gini') {
      let gini_title = frame.gini_is_continent ? (opts.titles.swContinent || opts.titles.sw) : opts.titles.sw
      let gini_draw = (arg0_c: CanvasRenderingContext2D, arg1_b: OverlayGraphQuadrantBox, arg2_left_clip: number) => {
        renderGiniBarQuadrant(arg0_c, arg1_b, frame.gini_sw, {
          alignedPlotW: col_plot_w,
          axisPadLeft: col_axis_pad,
          config: opts.config,
          hitTargets: hit_targets,
          isLightMode: opts.isLightMode,
          leftClipX: arg2_left_clip,
          noDataLabel: opts.titles.noData,
          palette,
          quadrant: quad_key,
          scale,
          skipHitTargets: opts.skipHitTargets,
          title: gini_title,
          topReserveHeight: row_reserve,
        })
      }
      if (use_slot_cache) {
        let extra_left = Math.max(0, box.x - slot.left_clip_x)
        let g_sig = buildGiniSlotSignature(frame.gini_sw, `${base_style_sig}|${gini_title}|${box.w}x${box.h}|${col_plot_w}|${row_reserve}|${extra_left}`, box.h)
        renderCachedChartSlot(ctx, {
          box,
          cacheKey: slot_cache_key,
          dpr,
          drawFn: (arg0_sc, arg1_lb) => gini_draw(arg0_sc, arg1_lb, arg1_lb.x - extra_left),
          offsetX: extra_left,
          sig: g_sig,
        })
      } else {
        gini_draw(ctx, box, slot.left_clip_x)
      }
    } else if (chart_id === 'cities') {
      let cities_draw = (arg0_c: CanvasRenderingContext2D, arg1_b: OverlayGraphQuadrantBox) => {
        renderCitiesBarQuadrant(arg0_c, arg1_b, frame.cities_se, {
          alignedBarMaxW: col_plot_w,
          axisPadLeft: col_axis_pad,
          config: opts.config,
          hitTargets: hit_targets,
          isLightMode: opts.isLightMode,
          noDataLabel: opts.titles.noData,
          palette,
          quadrant: quad_key,
          scale,
          skipHitTargets: opts.skipHitTargets,
          title: opts.titles.se,
          topReserveHeight: row_reserve,
        })
      }
      if (use_slot_cache) {
        let c_sig = buildCitiesSlotSignature(frame.cities_se, `${base_style_sig}|${opts.titles.se}|${box.w}x${box.h}|${col_plot_w}|${row_reserve}`, col_plot_w)
        renderCachedChartSlot(ctx, {
          box,
          cacheKey: slot_cache_key,
          dpr,
          drawFn: cities_draw,
          sig: c_sig,
        })
      } else {
        cities_draw(ctx, box)
      }
    } else if (chart_id === 'pyramids') {
      let pyr_title = opts.titles.pyramids || `Top ${opts.config.counts.pyramids ?? 10} Population Pyramids + World`
      let pyr_draw = (arg0_c: CanvasRenderingContext2D, arg1_b: OverlayGraphQuadrantBox) => {
        renderPopulationPyramidsQuadrant(arg0_c, arg1_b, opts.pyramids || null, {
          alignedPlotW: col_plot_w,
          axisPadLeft: col_axis_pad,
          config: opts.config,
          femaleLabel: opts.titles.femaleLabel || 'Female',
          hitTargets: hit_targets,
          isLightMode: opts.isLightMode,
          maleLabel: opts.titles.maleLabel || 'Male',
          noDataLabel: opts.titles.noData,
          palette,
          quadrant: quad_key,
          scale,
          title: pyr_title,
          topReserveHeight: row_reserve,
        })
      }
      if (use_slot_cache) {
        let p_sig = buildPyramidsSlotSignature(opts.pyramids || null, `${base_style_sig}|${pyr_title}|${box.w}x${box.h}|${col_plot_w}|${row_reserve}`, col_plot_w*0.5)
        renderCachedChartSlot(ctx, {
          box,
          cacheKey: slot_cache_key,
          dpr,
          drawFn: pyr_draw,
          sig: p_sig,
        })
      } else {
        pyr_draw(ctx, box)
      }
    } else if (chart_id === 'sectors') {
      let sec_title = opts.titles.sectors || `Top ${opts.config.counts.sectors ?? 10} Economies by Sector`
      let sec_draw = (arg0_c: CanvasRenderingContext2D, arg1_b: OverlayGraphQuadrantBox) => {
        renderSectorsBarQuadrant(arg0_c, arg1_b, opts.sectors || null, {
          alignedPlotW: col_plot_w,
          axisPadLeft: col_axis_pad,
          config: opts.config,
          hitTargets: hit_targets,
          isLightMode: opts.isLightMode,
          noDataLabel: opts.titles.noData,
          palette,
          quadrant: quad_key,
          scale,
          sectorLabels: opts.titles.sectorLabels || {
            agriculture: 'Agriculture',
            informal: 'Informal',
            manufacturing: 'Manufacturing',
            services: 'Services',
          },
          title: sec_title,
          topReserveHeight: row_reserve,
        })
      }
      if (use_slot_cache) {
        let s_sig = buildSectorsSlotSignature(opts.sectors || null, `${base_style_sig}|${sec_title}|${box.w}x${box.h}|${col_plot_w}|${row_reserve}`, col_plot_w)
        renderCachedChartSlot(ctx, {
          box,
          cacheKey: slot_cache_key,
          dpr,
          drawFn: sec_draw,
          sig: s_sig,
        })
      } else {
        sec_draw(ctx, box)
      }
    } else if (chart_id === 'events') {
      renderEventsBoxQuadrant(ctx, box, opts.events || [], {
        config: opts.config,
        eventBoxBgOpacity: opts.eventBoxBgOpacity,
        eventLabels: opts.titles.eventLabels || {
          inventions: 'Science',
          politics: 'Politics',
          society: 'Society',
        },
        eventsByCategory: opts.eventsByCategory,
        hitTargets: hit_targets,
        isLightMode: opts.isLightMode,
        noDataLabel: opts.titles.noData,
        palette,
        quadrant: quad_key,
        scale,
        title: opts.titles.events || 'Historical Events',
        topReserveHeight: row_reserve,
      })
    }
  }

  ctx.restore()

  //Return statement
  return hit_targets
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
  arg1_box: OverlayGraphQuadrantBox,
  arg2_cities: OverlayCityBarItem[],
  arg3_opts: {
    alignedBarMaxW: number
    axisPadLeft: number
    config: OverlayGraphConfig
    hitTargets: OverlayGraphHitTarget[]
    isLightMode: boolean
    noDataLabel: string
    palette: OverlayGraphResolvedPalette
    quadrant: string
    scale: number
    skipHitTargets?: boolean
    title: string
    topReserveHeight?: number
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
  let reserve_y = opts.topReserveHeight || 0
  let top_y = box.y + reserve_y + title_sz + 11
  let bar_x0 = box.x + opts.axisPadLeft

  //Guard clauses
  if (cities.length === 0)
    return

  //Function body
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
  drawCrispText(ctx, opts.title, bar_x0, box.y + reserve_y + 1, palette.font_css, palette, halo)

  let plot_h = Math.max(24, box.y + box.h - top_y - 4)
  let max_pop = cities[0].population || 1
  let n = cities.length
  let single_row_h = plot_h/n
  let use_two_cols = single_row_h < 11*scale && n >= 8 && box.w >= 220

  if (use_two_cols) {
    //Two-column overflow layout so all Top N settlements render cleanly with zero skipped labels
    let col_gap = 8
    let total_w = Math.max(120, box.w - 4)
    let half_col_w = Math.floor((total_w - col_gap)/2)
    let sub_lbl_w = Math.max(40, Math.min(Math.floor(half_col_w*0.42), Math.round(68*scale)))
    let sub_val_w = Math.max(24, Math.round(30*scale))
    let sub_bar_max_w = Math.max(22, half_col_w - sub_lbl_w - sub_val_w - 6)
    let per_col = Math.ceil(n/2)
    let row_h = plot_h/Math.max(1, per_col)
    let bar_h = Math.max(2, Math.min(row_h*0.72, row_h - 1.5))
    let fit_font = Math.max(7.4, Math.min(label_sz, row_h*0.86))

    ctx.font = `600 ${fit_font}px ${FONT_FAMILY}`
    ctx.textBaseline = 'middle'

    for (let col_i = 0; col_i < 2; col_i++) {
      let cx = box.x + 2 + col_i*(half_col_w + col_gap)
      let bx0 = cx + sub_lbl_w

      if (app.showGridlines && sub_bar_max_w >= 32) {
        ctx.strokeStyle = palette.grid_css
        ctx.lineWidth = 0.75
        for (let g = 1; g <= 2; g++) {
          let gx = Math.round(bx0 + (sub_bar_max_w*g)/2) + 0.5
          ctx.beginPath()
          ctx.moveTo(gx, top_y)
          ctx.lineTo(gx, top_y + plot_h)
          ctx.stroke()
        }
      }

      ctx.strokeStyle = palette.axis_css
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(Math.round(bx0) + 0.5, top_y)
      ctx.lineTo(Math.round(bx0) + 0.5, top_y + plot_h)
      ctx.stroke()

      let start_i = col_i*per_col
      let end_i = Math.min(n, start_i + per_col)
      for (let i = start_i; i < end_i; i++) {
        let city = cities[i]
        let ry = top_y + (i - start_i)*row_h
        let cy = ry + row_h/2
        let bw = Math.max(2, (city.population/max_pop)*sub_bar_max_w)
        let raw_colour = app.strokeColourMode === 'custom'
          ? app.customStrokeColour
          : ensureLegibleStrokeColour(city.color, opts.isLightMode)

        ctx.save()
        ctx.globalAlpha = Math.max(0.15, Math.min(1, app.barOpacity))
        ctx.fillStyle = raw_colour
        ctx.fillRect(bx0 + 1, ry + (row_h - bar_h)/2, bw, bar_h)
        ctx.restore()

        ctx.textAlign = 'right'
        let trimmed_name = truncateOverlayText(ctx, city.name, sub_lbl_w - 4)
        drawCrispText(ctx, trimmed_name, bx0 - 4, cy, palette.font_css, palette, halo)

        ctx.textAlign = 'left'
        let val_str = formatEuropeanAbbrev(city.population, 1)
        drawCrispText(ctx, val_str, bx0 + bw + 3, cy, palette.muted_font_css, palette, halo)

        if (!opts.skipHitTargets) {
          opts.hitTargets.push({
            color: raw_colour,
            detailLines: [
              `#${city.rank} · ${formatEuropeanAbbrev(city.population, 2)}`,
              ...(city.region ? [city.region] : []),
            ],
            quadrant: opts.quadrant,
            rect: { h: Math.max(6, row_h), w: half_col_w, x: cx, y: ry },
            title: city.name,
          })
        }
      }
    }
    return
  }

  let row_h = single_row_h
  let bar_h = Math.max(2, Math.min(row_h*0.72, row_h - 1.5))
  let fit_font = Math.max(7.5, Math.min(label_sz, row_h*0.86))

  let label_col_w = Math.max(40, opts.axisPadLeft - 4)
  let val_col_w = Math.max(28, Math.round(34*scale))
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
      //City name on left (trimmed to fit column with trailing full stop)
      ctx.textAlign = 'right'
      let trimmed_name = truncateOverlayText(ctx, city.name, label_col_w - 4)
      drawCrispText(ctx, trimmed_name, bar_x0 - 4, cy, palette.font_css, palette, halo)

      //Population value at bar tip
      ctx.textAlign = 'left'
      let val_str = formatEuropeanAbbrev(city.population, 1)
      drawCrispText(ctx, val_str, bar_x0 + bw + 4, cy, palette.muted_font_css, palette, halo)
    }

    if (!opts.skipHitTargets) {
      opts.hitTargets.push({
        color: raw_colour,
        detailLines: [
          `#${city.rank} · ${formatEuropeanAbbrev(city.population, 2)}`,
          ...(city.region ? [city.region] : []),
        ],
        quadrant: opts.quadrant,
        rect: { h: Math.max(6, row_h), w: box.w, x: box.x, y: ry },
        title: city.name,
      })
    }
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
  arg1_box: OverlayGraphQuadrantBox,
  arg2_items: OverlayGiniBarItem[],
  arg3_opts: {
    alignedPlotW: number
    axisPadLeft: number
    config: OverlayGraphConfig
    hitTargets: OverlayGraphHitTarget[]
    isLightMode: boolean
    leftClipX: number
    noDataLabel: string
    palette: OverlayGraphResolvedPalette
    quadrant: string
    scale: number
    skipHitTargets?: boolean
    title: string
    topReserveHeight?: number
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
  let reserve_y = opts.topReserveHeight || 0
  let scale = opts.scale
  let title_sz = Math.round(11*scale)
  let tick_sz = Math.round(9*scale)

  //Guard clauses
  let has_gini_data = false
  for (let i = 0; i < items.length; i++) {
    if (items[i].gini > 0) {
      has_gini_data = true
      break
    }
  }
  if (items.length === 0 || !has_gini_data)
    return

  //Function body
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
  drawCrispText(ctx, opts.title, box.x + pad_left, box.y + reserve_y + 1, palette.font_css, palette, halo)

  let pad_right = 2
  let pad_top = reserve_y + title_sz + 11
  let plot_x = box.x + pad_left
  let plot_y = box.y + pad_top
  let max_fit_w = Math.max(40, box.w - pad_left - pad_right)
  let plot_w = Math.max(40, Math.min(max_fit_w, opts.alignedPlotW))
  let n = items.length
  let slot_w = plot_w/n
  let theta = Math.PI*52/180
  let cos_t = Math.cos(theta)
  let sin_t = Math.sin(theta)
  let target_bar_font = Math.max(8, Math.round(9.5*scale))
  let min_legible_font = Math.max(7.5, Math.round(8.2*scale))
  let perp_capacity = slot_w*sin_t*1.08
  let label_stride = perp_capacity >= min_legible_font
    ? 1
    : Math.max(1, Math.ceil(min_legible_font/Math.max(1, perp_capacity)))
  let effective_slot = slot_w*label_stride
  let bar_font = Math.max(
    min_legible_font,
    Math.min(target_bar_font, Math.round(effective_slot*sin_t*1.08*2)/2)
  )

  //Keep full legible font size; overflow labels trim cleanly with a trailing full stop
  ctx.font = `600 ${bar_font}px ${FONT_FAMILY}`
  let max_lbl_px = 0
  for (let i = 0; i < n; i++) {
    if (i%label_stride !== 0)
      continue
    let mw = ctx.measureText(items[i].short_name).width
    if (mw > max_lbl_px)
      max_lbl_px = mw
  }
  let max_allowed_bottom = Math.max(42, Math.round((box.h - pad_top)*0.45))
  let needed_bottom = Math.ceil(max_lbl_px*sin_t + bar_font*cos_t) + 6
  let pad_bottom = Math.max(Math.round(36*scale), Math.min(max_allowed_bottom, needed_bottom))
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
      let py_snap = Math.floor(py + 1e-6) + 0.5
      ctx.strokeStyle = palette.grid_css
      ctx.lineWidth = 0.75
      ctx.beginPath()
      ctx.moveTo(plot_x, py_snap)
      ctx.lineTo(plot_x + plot_w, py_snap)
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
  let val_slot_min = Math.round(15*scale)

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
    if (slot_w >= val_slot_min && it.gini > 0) {
      let val_font = Math.max(7.5, Math.min(Math.round(8.8*scale), slot_w*0.58))
      ctx.font = `600 ${val_font}px ${FONT_FAMILY}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'bottom'
      drawCrispText(ctx, `${Math.round(it.gini)}`, bx + bar_w/2, by - 1, palette.muted_font_css, palette, halo)
    }

    //Angled X-axis polity label (full legible size; trims overflow with trailing full stop)
    if (i%label_stride === 0) {
      let ax = bx + bar_w/2
      let ay = plot_y + plot_h + 4 + bar_font*0.35
      let avail_drop = Math.max(12, (box.y + box.h - 2) - ay - bar_font*cos_t*0.5)
      let avail_left = Math.max(12, ax - opts.leftClipX - bar_font*sin_t*0.5)
      let max_lbl_len = Math.min(avail_drop/sin_t, avail_left/cos_t)

      ctx.save()
      ctx.translate(ax, ay)
      ctx.rotate(-theta)
      ctx.font = `600 ${bar_font}px ${FONT_FAMILY}`
      ctx.textAlign = 'right'
      ctx.textBaseline = 'middle'
      let lbl_txt = truncateOverlayText(ctx, it.short_name, max_lbl_len)
      drawCrispText(ctx, lbl_txt, 0, 0, palette.font_css, palette, halo)
      ctx.restore()
    }

    if (!opts.skipHitTargets) {
      opts.hitTargets.push({
        color: bar_colour,
        detailLines: [
          `Gini: ${formatEuropeanPercent(it.gini, 1)}`,
          `GDP #${it.gdp_rank}: ${formatEuropeanAbbrev(it.gdp, 2)} FY$2000`,
          `Pop: ${formatEuropeanAbbrev(it.pop, 2)}`,
        ],
        quadrant: opts.quadrant,
        rect: { h: plot_h + pad_bottom, w: Math.max(6, slot_w), x: plot_x + i*slot_w, y: plot_y },
        title: it.full_name,
      })
    }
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
  arg1_box: OverlayGraphQuadrantBox,
  arg2_series: OverlayLineSeries[],
  arg3_opts: {
    alignedPlotW: number
    axisPadLeft: number
    baseStyleSig?: string
    config: OverlayGraphConfig
    dpr?: number
    enableSlotCache?: boolean
    evictedSeries?: OverlayLineSeries[]
    hitTargets: OverlayGraphHitTarget[]
    isLightMode: boolean
    noDataLabel: string
    palette: OverlayGraphResolvedPalette
    quadrant: string
    scale: number
    skipHitTargets?: boolean
    slotCacheKey?: string
    stepWise?: boolean
    title: string
    topReserveHeight?: number
    unitSuffix: string
    windowEnd: number
    windowStart: number
    worldIndicator?: {
      fallbackTitle: string
      fontSize: number
      text: string
    }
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
  let reserve_y = opts.topReserveHeight || 0
  let scale = opts.scale
  let title_sz = Math.round(11*scale)
  let tick_sz = Math.round(9*scale)

  //Function body
  let evicted_series = opts.evictedSeries || []
  let is_empty_series = series.length === 0 && evicted_series.length === 0
  let world_block_top = box.y
  if (is_empty_series && opts.worldIndicator) {
    let block_h = opts.worldIndicator.fontSize + 5 + title_sz
    world_block_top = Math.max(box.y, box.y + box.h - block_h - 4)
  }

  //Always draw live World GDP / Population headline directly so counters tick smoothly at full frame rate
  if (opts.worldIndicator) {
    let wi = opts.worldIndicator
    ctx.font = `700 ${wi.fontSize}px ${FONT_FAMILY}`
    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'left'
    let baseline_y = world_block_top + wi.fontSize
    drawCrispText(ctx, wi.text, box.x + pad_left, baseline_y, palette.font_css, palette, halo)
  }

  if (is_empty_series) {
    if (opts.worldIndicator) {
      ctx.textBaseline = 'top'
      ctx.textAlign = 'left'
      ctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
      let subtitle_y = world_block_top + opts.worldIndicator.fontSize + 6
      drawCrispText(ctx, opts.worldIndicator.fallbackTitle, box.x + pad_left, subtitle_y, palette.font_css, palette, halo)
    }
    return
  }

  let drawPlotBody = (arg0_body_ctx: CanvasRenderingContext2D, arg1_body_box: OverlayGraphQuadrantBox): void => {
    let bctx = arg0_body_ctx
    let bbox = arg1_body_box
    bctx.textBaseline = 'top'
    bctx.textAlign = 'left'
    bctx.font = `700 ${title_sz}px ${FONT_FAMILY}`
    drawCrispText(bctx, opts.title, bbox.x + pad_left, bbox.y + 1, palette.font_css, palette, halo)

    let avail_w = Math.max(60, bbox.w - pad_left - 2)
    let plot_w = Math.max(40, Math.min(Math.max(40, avail_w - 20), opts.alignedPlotW))
    let pad_right = Math.max(20, avail_w - plot_w)
    let pad_top = title_sz + 11
    let pad_bottom = Math.round(16*scale)
    let plot_x = bbox.x + pad_left
    let plot_y = bbox.y + pad_top
    let plot_h = Math.max(30, bbox.h - pad_top - pad_bottom)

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
    for (let s = 0; s < evicted_series.length; s++) {
      let pts = evicted_series[s].points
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

    let raw_span_x = opts.windowEnd - opts.windowStart
    let span_x = Math.max(1, raw_span_x)
    let mapX = (arg0_yr: number): number => {
      if (raw_span_x < 1e-6)
        return plot_x + plot_w
      let frac = (arg0_yr - opts.windowStart)/span_x
      return plot_x + Math.max(0, Math.min(1, frac))*plot_w
    }

    //Horizontal gridlines + Y ticks (snap with epsilon-guarded floor so IEEE-754 drift never flips .5 boundaries)
    let y_ticks = is_log ? log_scale!.ticks : lin_scale!.ticks
    let y_tick_denom = Math.max(1, y_ticks.length - 1)
    bctx.font = `500 ${tick_sz}px ${FONT_FAMILY}`
    bctx.textAlign = 'right'
    bctx.textBaseline = 'middle'
    for (let i = 0; i < y_ticks.length; i++) {
      let tv = y_ticks[i]
      let py = is_log
        ? mapY(tv)
        : (plot_y + plot_h - (i/y_tick_denom)*plot_h)
      let py_snap = Math.floor(py + 1e-6) + 0.5
      if (app.showGridlines && i > 0) {
        bctx.strokeStyle = palette.grid_css
        bctx.lineWidth = 0.75
        bctx.beginPath()
        bctx.moveTo(plot_x, py_snap)
        bctx.lineTo(plot_x + plot_w, py_snap)
        bctx.stroke()
      }
      drawCrispText(bctx, formatEuropeanAbbrev(tv, 1), plot_x - 4, py, palette.muted_font_css, palette, halo)
    }

    //X ticks (start, mid, end; compute invariant screen X directly so float mantissa cancellation
    //in `(windowStart + span*0.5 - windowStart)/span` can never jitter the midpoint graticule by 1px)
    bctx.textBaseline = 'top'
    if (raw_span_x < 1e-6) {
      bctx.textAlign = 'right'
      drawCrispText(bctx, formatCompactOverlayYear(opts.windowEnd), plot_x + plot_w, plot_y + plot_h + 3, palette.muted_font_css, palette, halo)
    } else {
      let mid_yr = opts.windowStart + raw_span_x*0.5
      let mid_x_px = Math.floor(plot_x + plot_w*0.5 + 1e-6)
      let x_ticks: Array<{ align: CanvasTextAlign; drawGrid: boolean; tx: number; yr: number }> = [
        { align: 'left', drawGrid: false, tx: plot_x, yr: opts.windowStart },
        { align: 'center', drawGrid: true, tx: mid_x_px + 0.5, yr: mid_yr },
        { align: 'right', drawGrid: false, tx: plot_x + plot_w, yr: opts.windowEnd },
      ]
      for (let i = 0; i < x_ticks.length; i++) {
        let tk = x_ticks[i]
        if (app.showGridlines && tk.drawGrid) {
          bctx.strokeStyle = palette.grid_css
          bctx.lineWidth = 0.75
          bctx.beginPath()
          bctx.moveTo(tk.tx, plot_y)
          bctx.lineTo(tk.tx, plot_y + plot_h)
          bctx.stroke()
        }
        bctx.textAlign = tk.align
        drawCrispText(bctx, formatCompactOverlayYear(tk.yr), tk.tx, plot_y + plot_h + 3, palette.muted_font_css, palette, halo)
      }
    }

    //Axes
    bctx.strokeStyle = palette.axis_css
    bctx.lineWidth = 1
    bctx.beginPath()
    bctx.moveTo(Math.round(plot_x) + 0.5, plot_y)
    bctx.lineTo(Math.round(plot_x) + 0.5, plot_y + plot_h)
    bctx.lineTo(plot_x + plot_w, Math.round(plot_y + plot_h) + 0.5)
    bctx.stroke()

    //Draw lines back-to-front (lowest rank first so #1 leader paints crisply on top)
    let base_lw = Math.max(0.5, Math.min(5, app.lineWidth || 1.6))
    let label_candidates: Array<{
      color: string
      current_value: number
      full_name: string
      name_text: string
      raw_y: number
      rank: number
      val_text: string
      y: number
    }> = []

    bctx.save()
    bctx.beginPath()
    bctx.rect(plot_x - 1, plot_y - 2, plot_w + 4, plot_h + 4)
    bctx.clip()

    //1. Draw evicted historical Top-N polities first in the background as unlabelled dashed lines
    if (evicted_series.length > 0) {
      let dash_len = Math.max(5.0, base_lw*3.4)
      let evicted_lw = Math.max(0.85, base_lw*0.84)
      let gap_len = Math.max(3.2, base_lw*2.1)

      bctx.save()
      bctx.globalAlpha = 0.62
      bctx.lineWidth = evicted_lw
      bctx.lineJoin = opts.stepWise ? 'miter' : 'round'
      bctx.miterLimit = 2
      bctx.lineCap = 'butt'
      bctx.setLineDash([dash_len, gap_len])

      for (let s = 0; s < evicted_series.length; s++) {
        let ser = evicted_series[s]
        let pts = ser.points
        if (pts.length < 2)
          continue

        bctx.strokeStyle = app.strokeColourMode === 'custom'
          ? app.customStrokeColour
          : ensureLegibleStrokeColour(ser.color, opts.isLightMode)

        bctx.beginPath()
        let prev_x = mapX(pts[0].y)
        let prev_y = mapY(pts[0].v)
        bctx.moveTo(prev_x, prev_y)
        if (opts.stepWise) {
          for (let p = 1; p < pts.length; p++) {
            let ny = mapY(pts[p].v)
            if (Math.abs(ny - prev_y) > 1e-4) {
              let nx = mapX(pts[p].y)
              bctx.lineTo(nx, prev_y)
              bctx.lineTo(nx, ny)
              prev_y = ny
            }
          }
          bctx.lineTo(mapX(pts[pts.length - 1].y), prev_y)
        } else {
          for (let p = 1; p < pts.length; p++)
            bctx.lineTo(mapX(pts[p].y), mapY(pts[p].v))
        }
        bctx.stroke()
      }
      bctx.restore()
    }

    //2. Draw active current Top-N polities back-to-front on top as solid labelled lines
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

      bctx.save()
      bctx.globalAlpha = rank_alpha
      bctx.strokeStyle = stroke_colour
      bctx.lineWidth = rank_lw
      bctx.lineJoin = opts.stepWise ? 'miter' : 'round'
      bctx.miterLimit = 2
      bctx.lineCap = opts.stepWise ? 'butt' : 'round'

      if (pts.length >= 2) {
        bctx.beginPath()
        let prev_x = mapX(pts[0].y)
        let prev_y = mapY(pts[0].v)
        bctx.moveTo(prev_x, prev_y)
        if (opts.stepWise) {
          for (let p = 1; p < pts.length; p++) {
            let ny = mapY(pts[p].v)
            if (Math.abs(ny - prev_y) > 1e-4) {
              let nx = mapX(pts[p].y)
              bctx.lineTo(nx, prev_y)
              bctx.lineTo(nx, ny)
              prev_y = ny
            }
          }
          bctx.lineTo(mapX(pts[pts.length - 1].y), prev_y)
        } else {
          for (let p = 1; p < pts.length; p++)
            bctx.lineTo(mapX(pts[p].y), mapY(pts[p].v))
        }
        bctx.stroke()
      }

      let tip = pts[pts.length - 1]
      let tx = mapX(tip.y)
      let ty = mapY(tip.v)

      bctx.fillStyle = stroke_colour
      bctx.beginPath()
      bctx.arc(tx, ty, Math.max(1.8, rank_lw + 0.7), 0, Math.PI*2)
      bctx.fill()
      bctx.restore()

      label_candidates.push({
        color: stroke_colour,
        current_value: ser.current_value,
        full_name: ser.full_name,
        name_text: ser.short_name,
        raw_y: ty,
        rank: ser.rank,
        val_text: formatEuropeanAbbrev(ser.current_value, 1),
        y: ty,
      })

      if (!opts.skipHitTargets) {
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
    }
    bctx.restore()

    //Collision-resolved direct right-side labels (top-ranked prioritised; overflow moves inside left plot area)
    let lbl_font = Math.max(7.5, Math.round(8.8*scale))
    let min_gap = lbl_font + 3.2
    let max_labels = Math.max(1, Math.floor((plot_h + 6)/min_gap))
    let ranked = [...label_candidates].sort((arg0_a, arg1_b) => arg0_a.rank - arg1_b.rank)
    let kept = ranked
      .slice(0, max_labels)
      .sort((arg0_a, arg1_b) => arg0_a.raw_y - arg1_b.raw_y)
    let overflow = ranked.slice(max_labels)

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

    bctx.font = `600 ${lbl_font}px ${FONT_FAMILY}`
    bctx.textAlign = 'left'
    bctx.textBaseline = 'middle'
    let label_x = plot_x + plot_w + 5
    let max_lbl_w = Math.max(20, bbox.x + bbox.w - label_x - 2)
    let use_constant_text = app.fontColourMode === 'constant' || app.fontColour !== 'auto'

    for (let i = 0; i < kept.length; i++) {
      let lb = kept[i]
      bctx.strokeStyle = lb.color
      bctx.globalAlpha = 0.55
      bctx.lineWidth = 0.8
      bctx.beginPath()
      bctx.moveTo(plot_x + plot_w + 1, lb.raw_y)
      bctx.lineTo(label_x - 2, lb.y)
      bctx.stroke()
      bctx.globalAlpha = 1

      let lbl_colour = use_constant_text ? palette.font_css : lb.color
      let val_prefix = `${lb.val_text} `
      let val_w = bctx.measureText(val_prefix).width
      let remaining_w = max_lbl_w - val_w
      let final_txt = remaining_w > 12
        ? `${val_prefix}${truncateOverlayText(bctx, lb.name_text, remaining_w)}`
        : lb.val_text
      drawCrispText(bctx, final_txt, label_x, lb.y, lbl_colour, palette, halo)
    }

    if (overflow.length > 0 && plot_w >= 64) {
      let ov_gap = lbl_font + 2.8
      let col_rows = Math.max(1, Math.floor((plot_h - 6)/ov_gap))
      let inner_x0 = plot_x + 6
      let inner_w = Math.max(24, plot_w - 14)
      let col_gap_ov = 7
      let min_col_w = Math.max(40, Math.round(48*scale))
      let max_cols = Math.max(1, Math.floor((inner_w + col_gap_ov)/(min_col_w + col_gap_ov)))
      let eff_cols = Math.min(Math.max(1, Math.ceil(overflow.length/col_rows)), max_cols)
      let col_w = eff_cols === 1
        ? Math.max(28, Math.min(inner_w, Math.max(max_lbl_w, Math.round(inner_w*0.62))))
        : Math.max(28, (inner_w - col_gap_ov*(eff_cols - 1))/eff_cols)
      let max_ov = Math.min(overflow.length, eff_cols*col_rows)
      let start_y = plot_y + Math.max(5, lbl_font*0.6)

      for (let i = 0; i < max_ov; i++) {
        let lb = overflow[i]
        let col_idx = Math.floor(i/col_rows)
        let row_idx = i%col_rows
        let ox = inner_x0 + col_idx*(col_w + col_gap_ov)
        let oy = start_y + row_idx*ov_gap
        let lbl_colour = use_constant_text ? palette.font_css : lb.color
        let val_prefix = `${lb.val_text} `
        let val_w = bctx.measureText(val_prefix).width
        let remaining_w = col_w - val_w
        let final_txt = remaining_w > 12
          ? `${val_prefix}${truncateOverlayText(bctx, lb.name_text, remaining_w)}`
          : lb.val_text
        drawCrispText(bctx, final_txt, ox, oy, lbl_colour, palette, halo)

        if (!opts.skipHitTargets) {
          opts.hitTargets.push({
            color: lb.color,
            detailLines: [
              `#${lb.rank} · ${formatEuropeanAbbrev(lb.current_value, 2)}${opts.unitSuffix}`,
            ],
            quadrant: opts.quadrant,
            rect: { h: ov_gap, w: Math.min(col_w, bctx.measureText(final_txt).width + 4), x: ox, y: oy - ov_gap*0.5 },
            title: lb.full_name,
          })
        }
      }
    }
  }

  let body_box: OverlayGraphQuadrantBox = {
    h: Math.max(10, box.h - reserve_y),
    w: box.w,
    x: box.x,
    y: box.y + reserve_y,
  }
  if (opts.enableSlotCache && opts.slotCacheKey) {
    let body_plot_h = Math.max(30, body_box.h - (title_sz + 11) - Math.round(16*scale))
    let body_sig = buildLinePlotBodySignature(
      series,
      `${opts.baseStyleSig || ''}|${opts.stepWise ? 'step|' : ''}${opts.title}|${body_box.w}x${body_box.h}|${opts.alignedPlotW}`,
      opts.alignedPlotW,
      body_plot_h,
      opts.windowStart,
      opts.windowEnd,
      is_log,
      evicted_series
    )
    renderCachedChartSlot(ctx, {
      box: body_box,
      cacheKey: opts.slotCacheKey,
      dpr: opts.dpr || 1,
      drawFn: drawPlotBody,
      sig: body_sig,
    })
  } else {
    drawPlotBody(ctx, body_box)
  }
}
