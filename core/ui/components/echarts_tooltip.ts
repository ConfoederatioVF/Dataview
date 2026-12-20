import { useEffect, useState } from 'react'

export interface DataviewTooltipRow {
  color?: string
  dividerTop?: boolean
  label: string
  swatchColor?: string
  value: string
}

export interface DataviewTooltipContentOptions {
  footer?: string
  maxWidth?: number
  notes?: string[]
  rows?: DataviewTooltipRow[]
  subtitle?: string
  swatchColor?: string
  title?: string
  titleMeta?: string
}

export interface DataviewEChartsTheme {
  axisLabelColor: string
  axisLineColor: string
  axisSplitLineColor: string
  background: string
  border: string
  borderSubtle: string
  fontSans: string
  pointerLine: string
  pointerShadow: string
  shadowCss: string
  swatchBorder: string
  textHint: string
  textMuted: string
  textPrimary: string
}

export let DATAVIEW_ECHARTS_TOOLTIP_TOKENS = {
  background: 'rgba(35, 35, 35, 0.95)',
  border: 'rgba(255, 255, 255, 0.15)',
  border_subtle: 'rgba(255, 255, 255, 0.1)',
  font_sans: '"Karla", sans-serif',
  text_hint: 'rgba(255, 255, 255, 0.45)',
  text_muted: 'rgba(255, 255, 255, 0.65)',
  text_primary: '#ffffff',
}

let DARK_ECHARTS_THEME: DataviewEChartsTheme = {
  axisLabelColor: '#cbd5e1',
  axisLineColor: 'rgba(255, 255, 255, 0.15)',
  axisSplitLineColor: 'rgba(255, 255, 255, 0.08)',
  background: 'rgba(35, 35, 35, 0.95)',
  border: 'rgba(255, 255, 255, 0.15)',
  borderSubtle: 'rgba(255, 255, 255, 0.1)',
  fontSans: '"Karla", sans-serif',
  pointerLine: 'rgba(255, 255, 255, 0.28)',
  pointerShadow: 'rgba(255, 255, 255, 0.06)',
  shadowCss: '0 4px 12px rgba(0, 0, 0, 0.55)',
  swatchBorder: 'rgba(255, 255, 255, 0.25)',
  textHint: 'rgba(255, 255, 255, 0.45)',
  textMuted: 'rgba(255, 255, 255, 0.65)',
  textPrimary: '#ffffff',
}

let LIGHT_ECHARTS_THEME: DataviewEChartsTheme = {
  axisLabelColor: '#334155',
  axisLineColor: 'rgba(0, 0, 0, 0.18)',
  axisSplitLineColor: 'rgba(0, 0, 0, 0.08)',
  background: 'rgba(252, 252, 252, 0.97)',
  border: 'rgba(0, 0, 0, 0.18)',
  borderSubtle: 'rgba(0, 0, 0, 0.1)',
  fontSans: '"Karla", sans-serif',
  pointerLine: 'rgba(0, 0, 0, 0.28)',
  pointerShadow: 'rgba(0, 0, 0, 0.05)',
  shadowCss: '0 4px 12px rgba(0, 0, 0, 0.16)',
  swatchBorder: 'rgba(0, 0, 0, 0.22)',
  textHint: 'rgba(20, 20, 20, 0.5)',
  textMuted: 'rgba(20, 20, 20, 0.68)',
  textPrimary: '#141414',
}

/**
 * Checks whether Light Mode is currently active on the document root.
 *
 * @returns {boolean}
 */
export function isDataviewLightMode (): boolean {
  //Guard clauses
  if (typeof document === 'undefined')
    return false

  //Return statement
  return document.documentElement.getAttribute('data-theme') === 'light'
}

/**
 * Returns the active light or dark ECharts theme palette.
 *
 * @param {boolean} [arg0_is_light]
 *
 * @returns {DataviewEChartsTheme}
 */
export function getDataviewEChartsTheme (arg0_is_light?: boolean): DataviewEChartsTheme {
  //Convert from parameters
  let is_light = arg0_is_light !== undefined ? Boolean(arg0_is_light) : isDataviewLightMode()

  //Return statement
  return is_light ? LIGHT_ECHARTS_THEME : DARK_ECHARTS_THEME
}

/**
 * React hook subscribing to `data-theme` changes on `document.documentElement` so charts re-theme live.
 *
 * @returns {boolean}
 */
export function useDataviewIsLightMode (): boolean {
  //Declare local instance variables
  let [is_light, set_is_light] = useState<boolean>(() => isDataviewLightMode())

  //Function body
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined')
      return
    let syncTheme = () => {
      set_is_light(isDataviewLightMode())
    }
    syncTheme()
    let observer = new MutationObserver(syncTheme)
    observer.observe(document.documentElement, {
      attributeFilter: ['data-theme'],
      attributes: true,
    })
    return () => {
      observer.disconnect()
    }
  }, [])

  //Return statement
  return is_light
}

/**
 * Builds compact, Dataview-styled HTML markup for an ECharts tooltip without large line-height gaps.
 *
 * @param {DataviewTooltipContentOptions} arg0_options
 *
 * @returns {string}
 */
export function buildDataviewTooltipHtml (arg0_options: DataviewTooltipContentOptions): string {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : {}

  //Declare local instance variables
  let has_body_content: boolean
  let max_width_css: string
  let notes = Array.isArray(options.notes) ? options.notes : []
  let parts: string[] = []
  let rows = Array.isArray(options.rows) ? options.rows : []
  let theme = getDataviewEChartsTheme()

  //Function body
  has_body_content = rows.length > 0 || notes.length > 0 || Boolean(options.footer)
  max_width_css = options.maxWidth ? `max-width:${options.maxWidth}px;` : ''

  parts.push(`<div style="font-family:&quot;Karla&quot;, sans-serif;font-size:12px;line-height:1.35;color:${theme.textPrimary};${max_width_css}">`)

  if (options.title || options.subtitle) {
    let header_border_css = has_body_content
      ? `border-bottom:1px solid ${theme.borderSubtle};padding-bottom:4px;margin-bottom:4px;`
      : ''

    parts.push(`<div style="${header_border_css}">`)
    if (options.title) {
      let swatch_html = options.swatchColor
        ? `<span style="display:inline-block;width:7px;height:7px;background-color:${escapeTooltipHtml(options.swatchColor)};border:1px solid ${theme.swatchBorder};flex-shrink:0;"></span>`
        : ''
      let meta_html = options.titleMeta
        ? `<span style="font-weight:400;color:${theme.textMuted};">${escapeTooltipHtml(options.titleMeta)}</span>`
        : ''

      parts.push(
        `<div style="display:flex;align-items:center;gap:6px;font-weight:700;color:${theme.textPrimary};line-height:1.25;">` +
        `${swatch_html}<span>${escapeTooltipHtml(options.title)}</span>${meta_html}</div>`
      )
    }
    if (options.subtitle) {
      parts.push(
        `<div style="color:${theme.textMuted};font-size:10.5px;line-height:1.25;margin-top:2px;">` +
        `${escapeTooltipHtml(options.subtitle)}</div>`
      )
    }
    parts.push('</div>')
  }

  if (rows.length > 0) {
    parts.push('<div style="display:flex;flex-direction:column;gap:2px;">')
    for (let i = 0; i < rows.length; i++) {
      let row = rows[i]
      let divider_css = row.dividerTop
        ? `margin-top:2px;padding-top:3px;border-top:1px solid ${theme.borderSubtle};`
        : ''
      let label_color = row.color || theme.textMuted
      let row_swatch = row.swatchColor
        ? `<span style="display:inline-block;width:6px;height:6px;background-color:${escapeTooltipHtml(row.swatchColor)};flex-shrink:0;align-self:center;"></span>`
        : ''
      let value_color = row.color || theme.textPrimary

      parts.push(
        `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:14px;font-size:11.5px;line-height:1.3;${divider_css}">` +
        `<span style="display:inline-flex;align-items:center;gap:5px;color:${escapeTooltipHtml(label_color)};">${row_swatch}<span>${escapeTooltipHtml(row.label)}</span></span>` +
        `<strong style="color:${escapeTooltipHtml(value_color)};font-weight:700;">${escapeTooltipHtml(row.value)}</strong>` +
        '</div>'
      )
    }
    parts.push('</div>')
  }

  for (let i = 0; i < notes.length; i++) {
    if (!notes[i])
      continue
    parts.push(
      `<div style="font-size:10px;line-height:1.3;color:${theme.textMuted};margin-top:4px;white-space:normal;">` +
      `${escapeTooltipHtml(notes[i])}</div>`
    )
  }

  if (options.footer) {
    parts.push(
      `<div style="font-size:10px;line-height:1.25;color:${theme.textHint};margin-top:4px;padding-top:3px;border-top:1px solid ${theme.borderSubtle};">` +
      `${escapeTooltipHtml(options.footer)}</div>`
    )
  }

  parts.push('</div>')

  //Return statement
  return parts.join('')
}

/**
 * Creates a normalised ECharts tooltip configuration matching Dataview's active glassmorphic theme.
 *
 * @param {Record<string, any>} [arg0_overrides]
 *
 * @returns {Record<string, any>}
 */
export function createDataviewEChartsTooltip (arg0_overrides?: Record<string, any>): Record<string, any> {
  //Convert from parameters
  let overrides = (arg0_overrides) ? arg0_overrides : {}

  //Declare local instance variables
  let base_axis_pointer: Record<string, any> | undefined
  let theme = getDataviewEChartsTheme()
  let base_extra_css = `z-index: 99999999; pointer-events: none; border-radius: 0px; box-shadow: ${theme.shadowCss}; backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); line-height: 1.35;`
  let merged_axis_pointer: Record<string, any> | undefined
  let merged_class_name: string
  let merged_extra_css: string
  let merged_text_style: Record<string, any>

  //Function body
  merged_class_name = overrides.className
    ? `dataview-echarts-tooltip ${overrides.className}`
    : 'dataview-echarts-tooltip'
  merged_extra_css = overrides.extraCssText
    ? `${base_extra_css} ${overrides.extraCssText}`
    : base_extra_css
  merged_text_style = {
    color: theme.textPrimary,
    fontFamily: theme.fontSans,
    fontSize: 12,
    fontWeight: 300,
    ...(overrides.textStyle || {}),
  }

  if (overrides.axisPointer || overrides.trigger === 'axis') {
    base_axis_pointer = {
      lineStyle: { color: theme.pointerLine, type: 'dashed', width: 1 },
      shadowStyle: { color: theme.pointerShadow },
    }
    merged_axis_pointer = {
      ...base_axis_pointer,
      ...(overrides.axisPointer || {}),
    }
  }

  //Return statement
  return {
    appendToBody: true,
    backgroundColor: theme.background,
    borderColor: theme.border,
    borderRadius: 0,
    borderWidth: 1,
    padding: [6, 10],
    shadowBlur: 0,
    shadowColor: 'transparent',
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    transitionDuration: 0.12,
    ...overrides,
    ...(merged_axis_pointer ? { axisPointer: merged_axis_pointer } : {}),
    className: merged_class_name,
    extraCssText: merged_extra_css,
    textStyle: merged_text_style,
  }
}

/**
 * Escapes HTML special characters for safe interpolation inside tooltip markup.
 *
 * @param {unknown} arg0_value
 *
 * @returns {string}
 */
export function escapeTooltipHtml (arg0_value: unknown): string {
  //Convert from parameters
  let raw = arg0_value === null || arg0_value === undefined ? '' : String(arg0_value)

  //Return statement
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Formats multi-series axis hover parameters into compact Dataview tooltip HTML.
 *
 * @param {any} arg0_params
 * @param {{ formatTitle?: (arg0_axis_val: any) => string; formatValue?: (arg0_val: any, arg1_item: any) => string }} [arg1_options]
 *
 * @returns {string}
 */
export function formatDataviewAxisSeriesTooltip (
  arg0_params: any,
  arg1_options?: {
    formatTitle?: (arg0_axis_val: any) => string
    formatValue?: (arg0_val: any, arg1_item: any) => string
  }
): string {
  //Convert from parameters
  let options = (arg1_options) ? arg1_options : {}
  let params = Array.isArray(arg0_params) ? arg0_params : (arg0_params ? [arg0_params] : [])

  //Declare local instance variables
  let axis_raw: any
  let rows: DataviewTooltipRow[] = []
  let title: string

  //Guard clauses
  if (params.length === 0)
    return ''

  //Function body
  axis_raw = params[0]?.axisValue ?? (Array.isArray(params[0]?.value) ? params[0].value[0] : params[0]?.name)
  title = options.formatTitle
    ? options.formatTitle(axis_raw)
    : (axis_raw !== undefined && axis_raw !== null ? String(axis_raw) : '')

  for (let i = 0; i < params.length; i++) {
    let item = params[i]
    let raw_val = Array.isArray(item?.value) ? item.value[1] : (Array.isArray(item?.data) ? item.data[1] : item?.value)
    if (raw_val === null || raw_val === undefined || Number.isNaN(Number(raw_val)))
      continue
    let val_str = options.formatValue
      ? options.formatValue(raw_val, item)
      : String(raw_val)
    rows.push({
      label: item.seriesName || '',
      swatchColor: typeof item.color === 'string' ? item.color : undefined,
      value: val_str,
    })
  }

  //Return statement
  return buildDataviewTooltipHtml({
    rows,
    title,
  })
}
