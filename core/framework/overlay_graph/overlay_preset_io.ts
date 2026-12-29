/**
 * Unified JSON Preset Import/Export & strict schema validation for Overlay Graph
 * (including multi-window Compositor layouts) and Overlay Date appearance settings.
 *
 * Schema: `dataview_overlay_preset_v1`
 *
 * @module core/framework/overlay_graph/overlay_preset_io
 */

import {
  DEFAULT_OVERLAY_DATE_CONFIG,
  DEFAULT_OVERLAY_GRAPH_APPEARANCE,
  DEFAULT_OVERLAY_GRAPH_CHART_ORDER,
  DEFAULT_OVERLAY_GRAPH_CONFIG,
  normaliseOverlayGraphRegionPreset,
  type OverlayCompositorWindow,
  type OverlayDateConfig,
  type OverlayDateFormat,
  type OverlayDateTextAlign,
  type OverlayGraphAppearanceConfig,
  type OverlayGraphBorderMode,
  type OverlayGraphChartId,
  type OverlayGraphConfig,
  type OverlayGraphFontColourMode,
  type OverlayGraphGiniSortMode,
  type OverlayGraphScaleMode,
  type OverlayGraphStrokeColourMode,
  type OverlayGraphTimeWindow,
  type OverlayGraphWorldIndicatorMode,
} from '../geopng/types.ts'
import { ALL_OVERLAY_GRAPH_CHART_IDS } from '../../ui/map/overlay_graph_layout.ts'

export type OverlayPresetScope = 'both' | 'date' | 'graph'

export interface DataviewOverlayPresetV1 {
  exportedAt: string
  overlayDate?: OverlayDateConfig
  overlayGraph?: OverlayGraphConfig
  schema: 'dataview_overlay_preset_v1'
  version: 1
}

export interface OverlayPresetImportResult {
  error?: string
  hasDate: boolean
  hasGraph: boolean
  nextDate?: OverlayDateConfig
  nextGraph?: OverlayGraphConfig
}

let VALID_BORDER_MODES = new Set<OverlayGraphBorderMode>(['defacto', 'dejure'])
let VALID_CHART_IDS = new Set<string>(ALL_OVERLAY_GRAPH_CHART_IDS)
let VALID_DATE_FORMATS = new Set<OverlayDateFormat>([
  'd_mmmm_yyyy_era',
  'd_mmm_yyyy_era',
  'dd_dot_mm_dot_yyyy',
  'dd_sp_mm_sp_yyyy',
  'dd_slash_mm_yyyy',
  'yyyy_mm_dd',
  'mmmm_yyyy_era',
  'yyyy_era',
])
let VALID_FONT_COLOUR_MODES = new Set<OverlayGraphFontColourMode>(['polity', 'constant'])
let VALID_GINI_SORT_MODES = new Set<OverlayGraphGiniSortMode>(['gdp_rank', 'gini_desc'])
let VALID_SCALE_MODES = new Set<OverlayGraphScaleMode>(['linear', 'log'])
let VALID_STROKE_MODES = new Set<OverlayGraphStrokeColourMode>(['polity', 'custom'])
let VALID_TEXT_ALIGNS = new Set<OverlayDateTextAlign>(['center', 'justified', 'left', 'right'])
let VALID_TIME_WINDOWS = new Set<OverlayGraphTimeWindow>(['auto', '50', '100', '250', '500', 'all'])
let VALID_WORLD_MODES = new Set<OverlayGraphWorldIndicatorMode>(['always', 'first_polities', 'after_year', 'off'])


/**
 * Serialises Overlay Graph and/or Overlay Date settings into a formatted `dataview_overlay_preset_v1` JSON string.
 *
 * @param {OverlayGraphConfig | undefined} arg0_graph_config
 * @param {OverlayDateConfig | undefined} arg1_date_config
 * @param {OverlayPresetScope} [arg2_scope='both']
 *
 * @returns {string}
 */
export function buildOverlayPresetJson (
  arg0_graph_config?: OverlayGraphConfig,
  arg1_date_config?: OverlayDateConfig,
  arg2_scope: OverlayPresetScope = 'both'
): string {
  //Convert from parameters
  let date_cfg = arg1_date_config
  let graph_cfg = arg0_graph_config
  let scope = arg2_scope

  //Declare local instance variables
  let payload: DataviewOverlayPresetV1 = {
    exportedAt: new Date().toISOString(),
    schema: 'dataview_overlay_preset_v1',
    version: 1,
  }

  //Function body
  if ((scope === 'both' || scope === 'graph') && graph_cfg)
    payload.overlayGraph = graph_cfg
  if ((scope === 'both' || scope === 'date') && date_cfg)
    payload.overlayDate = date_cfg

  //Return statement
  return JSON.stringify(payload, null, 2)
}


/**
 * Copies a serialised JSON preset string to the user's clipboard.
 *
 * @param {string} arg0_json
 *
 * @returns {Promise<boolean>}
 */
export async function copyOverlayPresetToClipboard (arg0_json: string): Promise<boolean> {
  //Convert from parameters
  let json_str = arg0_json

  //Function body
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(json_str)
      return true
    }
  } catch (arg0_err) {
    console.error('[OverlayPresetIO] Clipboard write failed:', arg0_err)
  }

  //Return statement
  return false
}


/**
 * Triggers a browser download of a JSON preset file.
 *
 * @param {string} arg0_json
 * @param {string} [arg1_filename]
 *
 * @returns {void}
 */
export function downloadOverlayPresetJson (arg0_json: string, arg1_filename?: string): void {
  //Convert from parameters
  let filename = arg1_filename || `dataview_overlay_preset_${new Date().toISOString().slice(0, 10)}.json`
  let json_str = arg0_json

  //Guard clauses
  if (typeof document === 'undefined')
    return

  //Function body
  let blob = new Blob([json_str], { type: 'application/json;charset=utf-8' })
  let url = URL.createObjectURL(blob)
  let a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}


/**
 * Parses and strictly validates/clamps an imported JSON preset against `dataview_overlay_preset_v1`.
 *
 * @param {string} arg0_raw_json
 * @param {OverlayGraphConfig | undefined} arg1_current_graph
 * @param {OverlayDateConfig | undefined} arg2_current_date
 * @param {OverlayPresetScope} [arg3_scope='both']
 *
 * @returns {OverlayPresetImportResult}
 */
export function parseAndSanitiseOverlayPreset (
  arg0_raw_json: string,
  arg1_current_graph?: OverlayGraphConfig,
  arg2_current_date?: OverlayDateConfig,
  arg3_scope: OverlayPresetScope = 'both'
): OverlayPresetImportResult {
  //Convert from parameters
  let current_date = arg2_current_date || DEFAULT_OVERLAY_DATE_CONFIG
  let current_graph = arg1_current_graph || DEFAULT_OVERLAY_GRAPH_CONFIG
  let raw_json = String(arg0_raw_json || '').trim()
  let scope = arg3_scope

  //Guard clauses
  if (!raw_json)
    return { error: 'Empty JSON input.', hasDate: false, hasGraph: false }

  //Declare local instance variables
  let parsed: any

  //Function body
  try {
    parsed = JSON.parse(raw_json)
  } catch (arg0_err: any) {
    return {
      error: `Invalid JSON: ${arg0_err?.message || 'syntax error'}`,
      hasDate: false,
      hasGraph: false,
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return { error: 'Preset must be a JSON object.', hasDate: false, hasGraph: false }

  //Accept canonical envelope or bare single-section objects cleanly
  let raw_graph = parsed.overlayGraph && typeof parsed.overlayGraph === 'object'
    ? parsed.overlayGraph
    : ((parsed.appearance || parsed.chartOrder || parsed.windows) ? parsed : null)
  let raw_date = parsed.overlayDate && typeof parsed.overlayDate === 'object'
    ? parsed.overlayDate
    : ((parsed.dateFormat || parsed.textAlign || typeof parsed.fontSize === 'number') ? parsed : null)

  let next_graph: OverlayGraphConfig | undefined
  let next_date: OverlayDateConfig | undefined

  if ((scope === 'both' || scope === 'graph') && raw_graph)
    next_graph = sanitiseOverlayGraphConfig(raw_graph, current_graph)
  if ((scope === 'both' || scope === 'date') && raw_date)
    next_date = sanitiseOverlayDateConfig(raw_date, current_date)

  if (!next_graph && !next_date) {
    return {
      error: 'No valid Graph Overlay or Overlay Date settings found in JSON.',
      hasDate: false,
      hasGraph: false,
    }
  }

  //Return statement
  return {
    hasDate: Boolean(next_date),
    hasGraph: Boolean(next_graph),
    nextDate: next_date,
    nextGraph: next_graph,
  }
}


/**
 * Clamps a numeric candidate to `[arg1_min, arg2_max]`, returning `arg3_fallback` if invalid.
 *
 * @param {any} arg0_raw
 * @param {number} arg1_min
 * @param {number} arg2_max
 * @param {number} arg3_fallback
 *
 * @returns {number}
 */
function clampNum (arg0_raw: any, arg1_min: number, arg2_max: number, arg3_fallback: number): number {
  //Convert from parameters
  let fallback = arg3_fallback
  let max_v = arg2_max
  let min_v = arg1_min
  let raw = arg0_raw

  //Return statement
  return (typeof raw === 'number' && Number.isFinite(raw))
    ? Math.max(min_v, Math.min(max_v, raw))
    : fallback
}


/**
 * Sanitises an imported `OverlayDateConfig` object against allowed ranges and enums.
 *
 * @param {any} arg0_raw
 * @param {OverlayDateConfig} arg1_base
 *
 * @returns {OverlayDateConfig}
 */
export function sanitiseOverlayDateConfig (
  arg0_raw: any,
  arg1_base: OverlayDateConfig
): OverlayDateConfig {
  //Convert from parameters
  let base = arg1_base
  let raw = arg0_raw || {}

  //Declare local instance variables
  let next_pos = base.position

  //Function body
  if (raw.position === null) {
    next_pos = null
  } else if (raw.position && typeof raw.position === 'object') {
    let left = clampNum(raw.position.left, 0, 8192, base.position?.left ?? 16)
    let bottom = clampNum(raw.position.bottom, 0, 4320, base.position?.bottom ?? 16)
    let anchor_x: 'left' | 'right' | undefined = (raw.position.anchorX === 'right' || raw.position.anchorX === 'left')
      ? raw.position.anchorX
      : undefined
    let right = (typeof raw.position.right === 'number' && Number.isFinite(raw.position.right))
      ? Math.max(0, Math.min(8192, Math.round(raw.position.right)))
      : undefined
    next_pos = {
      ...(anchor_x ? { anchorX: anchor_x } : {}),
      bottom: Math.round(bottom),
      left: Math.round(left),
      ...(right !== undefined ? { right } : {}),
    }
  }

  //Return statement
  return {
    backgroundOpacity: clampNum(raw.backgroundOpacity, 0, 0.95, base.backgroundOpacity),
    dateFormat: VALID_DATE_FORMATS.has(raw.dateFormat) ? raw.dateFormat : base.dateFormat,
    fontColour: typeof raw.fontColour === 'string' && raw.fontColour.trim() ? raw.fontColour.trim() : base.fontColour,
    fontSize: Math.round(clampNum(raw.fontSize, 14, 72, base.fontSize)),
    justifiedPadding: Math.round(clampNum(raw.justifiedPadding, 0, 48, base.justifiedPadding)),
    locked: typeof raw.locked === 'boolean' ? raw.locked : base.locked,
    position: next_pos,
    showTextHalo: typeof raw.showTextHalo === 'boolean' ? raw.showTextHalo : base.showTextHalo,
    textAlign: VALID_TEXT_ALIGNS.has(raw.textAlign) ? raw.textAlign : base.textAlign,
  }
}


/**
 * Sanitises an imported `OverlayGraphConfig` object (including compositor windows, counts, and appearance).
 *
 * @param {any} arg0_raw
 * @param {OverlayGraphConfig} arg1_base
 *
 * @returns {OverlayGraphConfig}
 */
export function sanitiseOverlayGraphConfig (
  arg0_raw: any,
  arg1_base: OverlayGraphConfig
): OverlayGraphConfig {
  //Convert from parameters
  let base = arg1_base
  let raw = arg0_raw || {}

  //Declare local instance variables
  let raw_app = (raw.appearance && typeof raw.appearance === 'object') ? raw.appearance : {}
  let raw_counts = (raw.counts && typeof raw.counts === 'object') ? raw.counts : {}

  //Function body
  let next_app: OverlayGraphAppearanceConfig = {
    axisColour: typeof raw_app.axisColour === 'string' && raw_app.axisColour.trim() ? raw_app.axisColour.trim() : base.appearance.axisColour,
    backgroundOpacity: clampNum(raw_app.backgroundOpacity, 0, 0.95, base.appearance.backgroundOpacity),
    barOpacity: clampNum(raw_app.barOpacity, 0.15, 1, base.appearance.barOpacity),
    clipUnderlyingLabels: typeof raw_app.clipUnderlyingLabels === 'boolean' ? raw_app.clipUnderlyingLabels : Boolean(base.appearance.clipUnderlyingLabels),
    customStrokeColour: typeof raw_app.customStrokeColour === 'string' && raw_app.customStrokeColour.trim() ? raw_app.customStrokeColour.trim() : base.appearance.customStrokeColour,
    eventBoxBgOpacity: clampNum(raw_app.eventBoxBgOpacity, 0, 0.95, base.appearance.eventBoxBgOpacity ?? 0.55),
    fontColour: typeof raw_app.fontColour === 'string' && raw_app.fontColour.trim() ? raw_app.fontColour.trim() : base.appearance.fontColour,
    fontColourMode: VALID_FONT_COLOUR_MODES.has(raw_app.fontColourMode) ? raw_app.fontColourMode : base.appearance.fontColourMode,
    fontScale: clampNum(raw_app.fontScale, 0.7, 1.6, base.appearance.fontScale),
    giniSortMode: VALID_GINI_SORT_MODES.has(raw_app.giniSortMode) ? raw_app.giniSortMode : base.appearance.giniSortMode,
    graphWidthPct: Math.round(clampNum(raw_app.graphWidthPct, 45, 85, base.appearance.graphWidthPct)),
    gridColour: typeof raw_app.gridColour === 'string' && raw_app.gridColour.trim() ? raw_app.gridColour.trim() : base.appearance.gridColour,
    lineWidth: clampNum(raw_app.lineWidth, 0.5, 5, base.appearance.lineWidth),
    showGridlines: typeof raw_app.showGridlines === 'boolean' ? raw_app.showGridlines : base.appearance.showGridlines,
    showTextHalo: typeof raw_app.showTextHalo === 'boolean' ? raw_app.showTextHalo : base.appearance.showTextHalo,
    showWorldIndicators: typeof raw_app.showWorldIndicators === 'boolean' ? raw_app.showWorldIndicators : base.appearance.showWorldIndicators,
    strokeColourMode: VALID_STROKE_MODES.has(raw_app.strokeColourMode) ? raw_app.strokeColourMode : base.appearance.strokeColourMode,
    timeWindow: VALID_TIME_WINDOWS.has(raw_app.timeWindow) ? raw_app.timeWindow : base.appearance.timeWindow,
    worldGdpAfterYear: raw_app.worldGdpAfterYear === null
      ? null
      : (typeof raw_app.worldGdpAfterYear === 'number' && Number.isFinite(raw_app.worldGdpAfterYear)
          ? Math.round(clampNum(raw_app.worldGdpAfterYear, -10000, 9999, -3500))
          : base.appearance.worldGdpAfterYear),
    worldGdpMode: VALID_WORLD_MODES.has(raw_app.worldGdpMode) ? raw_app.worldGdpMode : base.appearance.worldGdpMode,
    worldIndicatorScale: clampNum(raw_app.worldIndicatorScale, 1.0, 2.4, base.appearance.worldIndicatorScale),
    worldPopAfterYear: raw_app.worldPopAfterYear === null
      ? null
      : (typeof raw_app.worldPopAfterYear === 'number' && Number.isFinite(raw_app.worldPopAfterYear)
          ? Math.round(clampNum(raw_app.worldPopAfterYear, -10000, 9999, -3500))
          : base.appearance.worldPopAfterYear),
    worldPopMode: VALID_WORLD_MODES.has(raw_app.worldPopMode) ? raw_app.worldPopMode : base.appearance.worldPopMode,
    yScale: VALID_SCALE_MODES.has(raw_app.yScale) ? raw_app.yScale : base.appearance.yScale,
  }

  let sanitiseCharts = (arg0_arr: any): OverlayGraphChartId[] => {
    if (!Array.isArray(arg0_arr))
      return []
    let out: OverlayGraphChartId[] = []
    for (let i = 0; i < arg0_arr.length; i++) {
      let c = String(arg0_arr[i])
      if (VALID_CHART_IDS.has(c) && !out.includes(c as OverlayGraphChartId))
        out.push(c as OverlayGraphChartId)
    }
    return out
  }

  let next_chart_order = Array.isArray(raw.chartOrder)
    ? sanitiseCharts(raw.chartOrder)
    : [...(base.chartOrder || DEFAULT_OVERLAY_GRAPH_CHART_ORDER)]

  let next_windows: OverlayCompositorWindow[] | undefined
  if (Array.isArray(raw.windows)) {
    let cleaned: OverlayCompositorWindow[] = []
    let used_charts = new Set<OverlayGraphChartId>()
    for (let i = 0; i < raw.windows.length && cleaned.length < 8; i++) {
      let w = raw.windows[i]
      if (!w || typeof w !== 'object')
        continue
      let charts = sanitiseCharts(w.charts).filter((arg0_c) => !used_charts.has(arg0_c))
      if (charts.length === 0)
        continue
      for (let c = 0; c < charts.length; c++)
        used_charts.add(charts[c])
      cleaned.push({
        ...(typeof w.backgroundOpacity === 'number' && Number.isFinite(w.backgroundOpacity)
          ? { backgroundOpacity: clampNum(w.backgroundOpacity, 0, 0.95, 0) }
          : {}),
        charts,
        ...(typeof w.columns === 'number' && Number.isFinite(w.columns)
          ? { columns: Math.max(1, Math.min(4, Math.round(w.columns))) }
          : {}),
        ...(typeof w.eventBoxBgOpacity === 'number' && Number.isFinite(w.eventBoxBgOpacity)
          ? { eventBoxBgOpacity: clampNum(w.eventBoxBgOpacity, 0, 0.95, 0.55) }
          : {}),
        ...(typeof w.eventBoxWidthPx === 'number' && Number.isFinite(w.eventBoxWidthPx)
          ? { eventBoxWidthPx: Math.round(clampNum(w.eventBoxWidthPx, 200, 1200, 540)) }
          : {}),
        ...(typeof w.fontScale === 'number' && Number.isFinite(w.fontScale)
          ? { fontScale: clampNum(w.fontScale, 0.7, 1.6, 1.0) }
          : {}),
        ...(typeof w.graphWidthPct === 'number' && Number.isFinite(w.graphWidthPct)
          ? { graphWidthPct: Math.round(clampNum(w.graphWidthPct, 45, 85, 66)) }
          : {}),
        id: typeof w.id === 'string' && w.id.trim() ? w.id.trim().slice(0, 32) : `win_${cleaned.length + 1}`,
        ...(typeof w.locked === 'boolean' ? { locked: w.locked } : {}),
        position: w.position && typeof w.position === 'object'
          ? {
              bottom: Math.round(clampNum(w.position.bottom, 0, 4320, 112)),
              left: Math.round(clampNum(w.position.left, 0, 8192, 16)),
            }
          : null,
        size: {
          height: Math.round(clampNum(w.size?.height, 140, 2000, DEFAULT_OVERLAY_GRAPH_CONFIG.size.height)),
          width: Math.round(clampNum(w.size?.width, 180, 3840, DEFAULT_OVERLAY_GRAPH_CONFIG.size.width)),
        },
      })
    }
    next_windows = cleaned
  }

  let next_pos = base.position
  if (raw.position === null) {
    next_pos = null
  } else if (raw.position && typeof raw.position === 'object') {
    next_pos = {
      bottom: Math.round(clampNum(raw.position.bottom, 0, 4320, base.position?.bottom ?? 112)),
      left: Math.round(clampNum(raw.position.left, 0, 8192, base.position?.left ?? 16)),
    }
  }

  let next_size = {
    height: Math.round(clampNum(raw.size?.height, 140, 2000, base.size.height)),
    width: Math.round(clampNum(raw.size?.width, 180, 3840, base.size.width)),
  }

  //Return statement
  return {
    appearance: {
      ...DEFAULT_OVERLAY_GRAPH_APPEARANCE,
      ...next_app,
    },
    borderMode: VALID_BORDER_MODES.has(raw.borderMode) ? raw.borderMode : base.borderMode,
    chartOrder: next_chart_order,
    counts: {
      area: Math.round(clampNum(raw_counts.area, 1, 50, base.counts.area ?? 20)),
      ne: Math.round(clampNum(raw_counts.ne, 1, 50, base.counts.ne)),
      nw: Math.round(clampNum(raw_counts.nw, 1, 50, base.counts.nw)),
      pyramids: Math.round(clampNum(raw_counts.pyramids, 1, 15, base.counts.pyramids ?? 10)),
      se: Math.round(clampNum(raw_counts.se, 1, 50, base.counts.se)),
      sectors: Math.round(clampNum(raw_counts.sectors, 1, 15, base.counts.sectors ?? 10)),
      sw: Math.round(clampNum(raw_counts.sw, 1, 50, base.counts.sw)),
    },
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    eventBoxWidthPx: Math.round(clampNum(raw.eventBoxWidthPx, 200, 1200, base.eventBoxWidthPx ?? 540)),
    locked: typeof raw.locked === 'boolean' ? raw.locked : base.locked,
    position: next_pos,
    regionPreset: normaliseOverlayGraphRegionPreset(raw.regionPreset ?? base.regionPreset),
    showStatisticalRegions: typeof raw.showStatisticalRegions === 'boolean'
      ? raw.showStatisticalRegions
      : Boolean(base.showStatisticalRegions),
    size: next_size,
    ...(next_windows ? { windows: next_windows } : {}),
  }
}
