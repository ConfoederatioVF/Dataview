/**
 * Sub-pixel-accurate (`0,25 px`) per-slot offscreen bitmap cache for Overlay Graph charts.
 *
 * Eliminates redundant Skia 2D redraws and `strokeText` rasterisation during slow sub-annual
 * playback when individual chart geometries move by less than a quarter of a pixel between
 * consecutive 30/60 FPS frames, while keeping live World GDP/Population counters updating
 * smoothly every frame.
 *
 * @module core/ui/map/overlay_graph_slot_cache
 */

import type { OverlayCityBarItem, OverlayGiniBarItem, OverlayLineSeries } from '@framework/overlay_graph/overlay_graph_client.ts'
import type { EvaluatedPyramidsFrame, EvaluatedSectorsFrame } from '@framework/overlay_graph/overlay_graph_extra_client.ts'
import { formatEuropeanAbbrev } from '@framework/overlay_graph/overlay_graph_client.ts'
import type { OverlayGraphQuadrantBox } from './overlay_graph_layout.ts'

interface CachedSlotEntry {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  dpr: number
  ph: number
  pw: number
  px_x: number
  px_y: number
  sig: string
}

let MAX_SLOT_CACHE_ENTRIES = 32
let slot_cache_map = new Map<string, CachedSlotEntry>()


/**
 * Clears all cached Overlay Graph slot offscreen canvases.
 *
 * @returns {void}
 */
export function clearOverlayGraphSlotCache (): void {
  //Function body
  slot_cache_map.forEach((arg0_entry) => {
    arg0_entry.canvas.width = 0
    arg0_entry.canvas.height = 0
  })
  slot_cache_map.clear()
}


/**
 * Renders a chart slot through a physical-pixel-exact (`1:1`) cached offscreen canvas,
 * re-rasterising only when `arg1_opts.sig` changes and blitting with zero sub-pixel resampling otherwise.
 *
 * @param {CanvasRenderingContext2D} arg0_ctx
 * @param {{
 *   box: OverlayGraphQuadrantBox
 *   cacheKey: string
 *   dpr: number
 *   drawFn: (arg0_slot_ctx: CanvasRenderingContext2D, arg1_local_box: OverlayGraphQuadrantBox) => void
 *   offsetX?: number
 *   sig: string
 * }} arg1_opts
 *
 * @returns {boolean} True when the slot was freshly redrawn, false on cache hit.
 */
export function renderCachedChartSlot (
  arg0_ctx: CanvasRenderingContext2D,
  arg1_opts: {
    box: OverlayGraphQuadrantBox
    cacheKey: string
    dpr: number
    drawFn: (arg0_slot_ctx: CanvasRenderingContext2D, arg1_local_box: OverlayGraphQuadrantBox) => void
    offsetX?: number
    sig: string
  }
): boolean {
  //Convert from parameters
  let ctx = arg0_ctx
  let opts = arg1_opts

  //Declare local instance variables
  let dpr = Math.max(1, opts.dpr || 1)
  let halo_pad = 4
  let pad_left_extra = Math.max(0, Math.ceil(opts.offsetX || 0)) + halo_pad
  let px_x = Math.floor((opts.box.x - pad_left_extra)*dpr)
  let px_y = Math.floor((opts.box.y - halo_pad)*dpr)
  let px_right = Math.ceil((opts.box.x + opts.box.w + halo_pad)*dpr)
  let px_bottom = Math.ceil((opts.box.y + opts.box.h + halo_pad)*dpr)
  let pw = Math.max(2, px_right - px_x)
  let ph = Math.max(2, px_bottom - px_y)

  //Guard clauses
  if (typeof document === 'undefined') {
    opts.drawFn(ctx, opts.box)
    return true
  }

  let blitPhysical1to1 = (arg0_src: HTMLCanvasElement): void => {
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(arg0_src, px_x, px_y)
    ctx.restore()
  }

  //Function body
  let entry = slot_cache_map.get(opts.cacheKey)
  if (
    entry &&
    entry.sig === opts.sig &&
    entry.dpr === dpr &&
    entry.pw === pw &&
    entry.ph === ph &&
    entry.px_x === px_x &&
    entry.px_y === px_y
  ) {
    blitPhysical1to1(entry.canvas)
    return false
  }

  if (!entry) {
    if (slot_cache_map.size >= MAX_SLOT_CACHE_ENTRIES) {
      let oldest = slot_cache_map.keys().next().value
      if (oldest !== undefined) {
        let ev = slot_cache_map.get(oldest)
        if (ev) {
          ev.canvas.width = 0
          ev.canvas.height = 0
        }
        slot_cache_map.delete(oldest)
      }
    }
    let sc = document.createElement('canvas')
    sc.width = pw
    sc.height = ph
    let sctx = sc.getContext('2d')
    if (!sctx) {
      opts.drawFn(ctx, opts.box)
      return true
    }
    entry = { canvas: sc, ctx: sctx, dpr, ph, pw, px_x, px_y, sig: '' }
    slot_cache_map.set(opts.cacheKey, entry)
  }

  if (entry.canvas.width !== pw || entry.canvas.height !== ph) {
    entry.canvas.width = pw
    entry.canvas.height = ph
  }

  let sctx = entry.ctx
  sctx.save()
  sctx.setTransform(1, 0, 0, 1, 0, 0)
  sctx.clearRect(0, 0, pw, ph)
  sctx.setTransform(dpr, 0, 0, dpr, -px_x, -px_y)
  opts.drawFn(sctx, opts.box)
  sctx.restore()

  entry.pw = pw
  entry.ph = ph
  entry.px_x = px_x
  entry.px_y = px_y
  entry.dpr = dpr
  entry.sig = opts.sig
  blitPhysical1to1(entry.canvas)

  //Return statement
  return true
}


/**
 * Builds a `0,25 px`-accurate visual cache signature for a line chart plot body (excluding live World headline).
 *
 * @param {OverlayLineSeries[]} arg0_series
 * @param {string} arg1_static_sig
 * @param {number} arg2_plot_w
 * @param {number} arg3_plot_h
 * @param {number} arg4_win_start
 * @param {number} arg5_win_end
 * @param {boolean} arg6_is_log
 * @param {OverlayLineSeries[]} [arg7_evicted_series]
 *
 * @returns {string}
 */
export function buildLinePlotBodySignature (
  arg0_series: OverlayLineSeries[],
  arg1_static_sig: string,
  arg2_plot_w: number,
  arg3_plot_h: number,
  arg4_win_start: number,
  arg5_win_end: number,
  arg6_is_log: boolean,
  arg7_evicted_series?: OverlayLineSeries[]
): string {
  //Convert from parameters
  let evicted_series = arg7_evicted_series || []
  let is_log = arg6_is_log
  let plot_h = Math.max(1, arg3_plot_h)
  let plot_w = Math.max(1, arg2_plot_w)
  let series = arg0_series
  let win_end = arg5_win_end
  let win_start = arg4_win_start

  //Declare local instance variables
  let max_val = 0
  let min_pos = Infinity
  let raw_span = win_end - win_start
  let span = Math.max(1, raw_span)

  //Function body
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

  let q_ws = Math.round((win_start/span)*plot_w*4)
  let q_we = Math.round((win_end/span)*plot_w*4)
  let max_q = Math.round(Math.log10(max_val)*1000)
  let min_q = is_log ? Math.round(Math.log10(Math.max(1, min_pos))*1000) : 0
  let parts: string[] = [arg1_static_sig, `${q_ws}:${q_we}:${max_q}:${min_q}:${series.length}:${evicted_series.length}`]

  let log_min = Math.floor(Math.log10(Math.max(1, min_pos)))
  let log_max = Math.max(log_min + 1, Math.ceil(Math.log10(Math.max(10, max_val))))

  for (let s = 0; s < series.length; s++) {
    let ser = series[s]
    let pts = ser.points
    let tip_v = pts.length > 0 ? pts[pts.length - 1].v : ser.current_value
    let y_norm = is_log
      ? (Math.log10(Math.max(1, tip_v)) - log_min)/Math.max(0.001, log_max - log_min)
      : tip_v/Math.max(1e-9, max_val)
    let tip_y_q = Math.round(y_norm*plot_h*4)
    let val_lbl = formatEuropeanAbbrev(ser.current_value, 1)
    let prev_kf_yr = pts.length >= 2 ? Math.round(pts[pts.length - 2].y) : 0
    parts.push(`${ser.rank}|${ser.short_name}|${ser.color}|${val_lbl}|${tip_y_q}|${pts.length}|${prev_kf_yr}`)
  }

  if (evicted_series.length > 0) {
    let ev_hash = 2166136261
    for (let s = 0; s < evicted_series.length; s++) {
      let ser = evicted_series[s]
      let pts = ser.points
      let p_last = pts[pts.length - 1]
      let tip_y_q = p_last
        ? Math.round((is_log
          ? (Math.log10(Math.max(1, p_last.v)) - log_min)/Math.max(0.001, log_max - log_min)
          : p_last.v/Math.max(1e-9, max_val))*plot_h*4)
        : 0
      ev_hash = Math.imul(ev_hash ^ (ser.entity_idx + 1), 16777619) >>> 0
      ev_hash = Math.imul(ev_hash ^ pts.length, 16777619) >>> 0
      ev_hash = Math.imul(ev_hash ^ tip_y_q, 16777619) >>> 0
    }
    parts.push(`E:${evicted_series.length}:${ev_hash}`)
  }

  //Return statement
  return parts.join('\x01')
}


/**
 * Builds a `0,25 px`-accurate visual cache signature for the Gini vertical bar chart.
 *
 * @param {OverlayGiniBarItem[]} arg0_items
 * @param {string} arg1_static_sig
 * @param {number} arg2_plot_h
 *
 * @returns {string}
 */
export function buildGiniSlotSignature (
  arg0_items: OverlayGiniBarItem[],
  arg1_static_sig: string,
  arg2_plot_h: number
): string {
  //Convert from parameters
  let items = arg0_items
  let plot_h = Math.max(1, arg2_plot_h)

  //Function body
  let max_g = 0
  for (let i = 0; i < items.length; i++) {
    if (items[i].gini > max_g)
      max_g = items[i].gini
  }
  let y_max = Math.max(50, Math.min(100, Math.ceil(max_g/10)*10 + 10))
  let parts: string[] = [arg1_static_sig, `${y_max}:${items.length}`]
  for (let i = 0; i < items.length; i++) {
    let it = items[i]
    let bh_q = Math.round((Math.max(0, Math.min(y_max, it.gini))/y_max)*plot_h*4)
    parts.push(`${it.short_name}|${it.color}|${Math.round(it.gini)}|${bh_q}`)
  }

  //Return statement
  return parts.join('\x01')
}


/**
 * Builds a `0,25 px`-accurate visual cache signature for the Largest Cities bar chart.
 *
 * @param {OverlayCityBarItem[]} arg0_cities
 * @param {string} arg1_static_sig
 * @param {number} arg2_bar_max_w
 *
 * @returns {string}
 */
export function buildCitiesSlotSignature (
  arg0_cities: OverlayCityBarItem[],
  arg1_static_sig: string,
  arg2_bar_max_w: number
): string {
  //Convert from parameters
  let bar_max_w = Math.max(1, arg2_bar_max_w)
  let cities = arg0_cities

  //Function body
  let max_pop = cities.length > 0 ? (cities[0].population || 1) : 1
  let parts: string[] = [arg1_static_sig, String(cities.length)]
  for (let i = 0; i < cities.length; i++) {
    let c = cities[i]
    let bw_q = Math.round((c.population/max_pop)*bar_max_w*4)
    parts.push(`${c.name}|${c.color}|${formatEuropeanAbbrev(c.population, 1)}|${bw_q}`)
  }

  //Return statement
  return parts.join('\x01')
}


/**
 * Builds a `0,25 px`-accurate visual cache signature for the Population Pyramids chart.
 *
 * @param {EvaluatedPyramidsFrame | null} arg0_frame
 * @param {string} arg1_static_sig
 * @param {number} arg2_half_w
 *
 * @returns {string}
 */
export function buildPyramidsSlotSignature (
  arg0_frame: EvaluatedPyramidsFrame | null,
  arg1_static_sig: string,
  arg2_half_w: number
): string {
  //Convert from parameters
  let frame = arg0_frame
  let half_w = Math.max(1, arg2_half_w)

  //Guard clauses
  if (!frame || (!frame.world && frame.polities.length === 0))
    return `${arg1_static_sig}|empty`

  //Function body
  let raw_peak = Math.max(5, frame.max_cohort_pct*1.08)
  let axis_max_pct = raw_peak <= 6 ? 6 : (raw_peak <= 8 ? 8 : (raw_peak <= 10 ? 10 : (raw_peak <= 12 ? 12 : (raw_peak <= 15 ? 15 : 20))))
  let scale_q = (half_w*4)/axis_max_pct
  let parts: string[] = [arg1_static_sig, `${axis_max_pct}:${frame.polities.length}`]

  if (frame.world) {
    let wb: number[] = new Array(34)
    for (let b = 0; b < 17; b++) {
      wb[b] = Math.round((frame.world.male_pct[b] || 0)*scale_q)
      wb[b + 17] = Math.round((frame.world.female_pct[b] || 0)*scale_q)
    }
    parts.push(`W:${wb.join(',')}`)
  }

  for (let i = 0; i < frame.polities.length; i++) {
    let p = frame.polities[i]
    let pb: number[] = new Array(34)
    for (let b = 0; b < 17; b++) {
      pb[b] = Math.round((p.male_pct[b] || 0)*scale_q)
      pb[b + 17] = Math.round((p.female_pct[b] || 0)*scale_q)
    }
    let pop_q = Math.round(Math.log10(Math.max(1, p.total_pop))*500)
    parts.push(`${p.rank}|${p.short_name}|${p.color}|${pop_q}|${pb.join(',')}`)
  }

  //Return statement
  return parts.join('\x01')
}


/**
 * Builds a `0,25 px`-accurate visual cache signature for the Sectoral Breakdown stacked bar chart.
 *
 * @param {EvaluatedSectorsFrame | null} arg0_frame
 * @param {string} arg1_static_sig
 * @param {number} arg2_bar_max_w
 *
 * @returns {string}
 */
export function buildSectorsSlotSignature (
  arg0_frame: EvaluatedSectorsFrame | null,
  arg1_static_sig: string,
  arg2_bar_max_w: number
): string {
  //Convert from parameters
  let bar_max_w = Math.max(1, arg2_bar_max_w)
  let frame = arg0_frame

  //Guard clauses
  if (!frame || (!frame.world && frame.polities.length === 0))
    return `${arg1_static_sig}|empty`

  //Function body
  let k = (bar_max_w*4)/100
  let parts: string[] = [arg1_static_sig]
  let pushRow = (arg0_r: NonNullable<EvaluatedSectorsFrame['world']>): void => {
    parts.push(
      `${arg0_r.short_name}|${arg0_r.is_world ? 1 : 0}|` +
      `${Math.round(arg0_r.agriculture*k)},${Math.round(arg0_r.informal_labour*k)},` +
      `${Math.round(arg0_r.manufacturing*k)},${Math.round(arg0_r.services*k)}`
    )
  }
  if (frame.world)
    pushRow(frame.world)
  for (let i = 0; i < frame.polities.length; i++)
    pushRow(frame.polities[i])

  //Return statement
  return parts.join('\x01')
}
