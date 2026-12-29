/**
 * Formatting and exact Canvas 2D glyph-width measurement utilities for the undocked Overlay Date.
 * Computes exact maximum slot widths at the active font size so `Justified` alignment prevents
 * horizontal jitter across changing days, months, and years.
 *
 * @module core/ui/bottombar/overlay_date_utils
 */

import type { OverlayDateFormat } from '@framework/geopng/types.ts'
import { UfDate, type UfDateObject } from '@framework/utils/uf_date.ts'

export interface OverlayDateFormatOption {
  example: string
  id: OverlayDateFormat
  label: string
}

export interface OverlayDateSlot {
  key: 'day' | 'month' | 'year'
  maxGlyphWidth: number
  text: string
}

export interface FormattedOverlayDateLayout {
  fullText: string
  maxFullWidth: number
  separator: string
  separatorWidth: number
  slots: OverlayDateSlot[]
}

export interface OverlayDateScreenRect {
  bottom: number
  left: number
  right: number
  top: number
}

let current_overlay_date_rect: OverlayDateScreenRect | null = null
let overlay_date_rect_listeners = new Set<(arg0_rect: OverlayDateScreenRect | null) => void>()


/**
 * Returns the latest reported viewport bounding rect of the mounted Overlay Date panel, or `null`.
 *
 * @returns {OverlayDateScreenRect | null}
 */
export function getOverlayDateRect (): OverlayDateScreenRect | null {
  //Return statement
  return current_overlay_date_rect
}


/**
 * Publishes the current viewport bounding rect of `OverlayDatePanel` to HUD observers without causing
 * root App re-renders during 60 FPS dragging.
 *
 * @param {OverlayDateScreenRect | null} arg0_rect
 *
 * @returns {void}
 */
export function publishOverlayDateRect (arg0_rect: OverlayDateScreenRect | null): void {
  //Convert from parameters
  let next_rect = arg0_rect
    ? {
        bottom: Math.round(arg0_rect.bottom),
        left: Math.round(arg0_rect.left),
        right: Math.round(arg0_rect.right),
        top: Math.round(arg0_rect.top),
      }
    : null

  //Guard clauses
  if (
    (current_overlay_date_rect === null && next_rect === null) ||
    (
      current_overlay_date_rect !== null &&
      next_rect !== null &&
      current_overlay_date_rect.left === next_rect.left &&
      current_overlay_date_rect.right === next_rect.right &&
      current_overlay_date_rect.top === next_rect.top &&
      current_overlay_date_rect.bottom === next_rect.bottom
    )
  )
    return

  //Function body
  current_overlay_date_rect = next_rect
  overlay_date_rect_listeners.forEach((arg0_fn) => {
    try {
      arg0_fn(current_overlay_date_rect)
    } catch {}
  })
}


/**
 * Subscribes to live viewport bounding rect updates from `OverlayDatePanel`.
 *
 * @param {(arg0_rect: OverlayDateScreenRect | null) => void} arg0_listener
 *
 * @returns {() => void}
 */
export function subscribeOverlayDateRect (
  arg0_listener: (arg0_rect: OverlayDateScreenRect | null) => void
): () => void {
  //Convert from parameters
  let listener = arg0_listener

  //Function body
  overlay_date_rect_listeners.add(listener)

  //Return statement
  return () => {
    overlay_date_rect_listeners.delete(listener)
  }
}

export let OVERLAY_DATE_FORMAT_OPTIONS: OverlayDateFormatOption[] = [
  { example: '20 December 2026AD', id: 'd_mmmm_yyyy_era', label: '20 December 2026AD' },
  { example: '20 Dec 2026AD', id: 'd_mmm_yyyy_era', label: '20 Dec 2026AD' },
  { example: '20.12.2026', id: 'dd_dot_mm_dot_yyyy', label: '20.12.2026' },
  { example: '20 12 2026', id: 'dd_sp_mm_sp_yyyy', label: '20 12 2026' },
  { example: '20/12/2026', id: 'dd_slash_mm_yyyy', label: '20/12/2026' },
  { example: '2026-12-20', id: 'yyyy_mm_dd', label: '2026-12-20' },
  { example: 'December 2026AD', id: 'mmmm_yyyy_era', label: 'December 2026AD' },
  { example: '2026AD', id: 'yyyy_era', label: '2026AD' },
]

export let VALID_OVERLAY_DATE_FORMATS = new Set<string>(
  OVERLAY_DATE_FORMAT_OPTIONS.map((arg0_opt) => arg0_opt.id)
)

let ALL_DAYS_1_31: string[] = Array.from({ length: 31 }, (_arg0_v, arg1_i) => String(arg1_i + 1))
let ALL_DAYS_PADDED: string[] = Array.from({ length: 31 }, (_arg0_v, arg1_i) => String(arg1_i + 1).padStart(2, '0'))
let ALL_MONTHS_PADDED: string[] = Array.from({ length: 12 }, (_arg0_v, arg1_i) => String(arg1_i + 1).padStart(2, '0'))
let ALL_MONTHS_SHORT: string[] = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
let FONT_STACK = 'Karla, -apple-system, BlinkMacSystemFont, sans-serif'
let glyph_width_cache = new Map<string, number>()
let measure_ctx: CanvasRenderingContext2D | null = null


/**
 * Lazily returns a cached 2D canvas context for exact font glyph measurement.
 *
 * @returns {CanvasRenderingContext2D | null}
 */
function getMeasureContext (): CanvasRenderingContext2D | null {
  if (measure_ctx)
    return measure_ctx
  if (typeof document === 'undefined')
    return null
  let c = document.createElement('canvas')
  measure_ctx = c.getContext('2d')

  //Return statement
  return measure_ctx
}


/**
 * Measures the exact rendered pixel width of `arg0_text` at `arg1_font_size` in Karla.
 *
 * @param {string} arg0_text
 * @param {number} arg1_font_size
 * @param {number} [arg2_font_weight=700]
 *
 * @returns {number}
 */
export function measureGlyphWidth (
  arg0_text: string,
  arg1_font_size: number,
  arg2_font_weight: number = 700
): number {
  //Convert from parameters
  let font_size = Math.max(8, Math.round(arg1_font_size))
  let font_weight = arg2_font_weight
  let text = String(arg0_text || '')

  //Guard clauses
  if (!text)
    return 0

  //Declare local instance variables
  let font_loaded = typeof document !== 'undefined' && document.fonts ? document.fonts.status === 'loaded' : true
  let key = `${font_loaded ? '1' : '0'}|${font_weight}|${font_size}|${text}`
  let cached = glyph_width_cache.get(key)
  if (cached !== undefined)
    return cached

  let ctx = getMeasureContext()
  let width: number

  //Function body
  if (ctx) {
    ctx.font = `${font_weight} ${font_size}px ${FONT_STACK}`
    width = Math.ceil(ctx.measureText(text).width)
  } else {
    width = Math.ceil(text.length*font_size*0.58)
  }

  if (glyph_width_cache.size > 4000)
    glyph_width_cache.clear()
  glyph_width_cache.set(key, width)

  //Return statement
  return width
}


/**
 * Computes the maximum exact glyph width across a set of candidate strings for a date slot.
 *
 * @param {string[]} arg0_candidates
 * @param {number} arg1_font_size
 * @param {number} [arg2_font_weight=700]
 *
 * @returns {number}
 */
export function measureMaxSlotGlyphWidth (
  arg0_candidates: string[],
  arg1_font_size: number,
  arg2_font_weight: number = 700
): number {
  //Convert from parameters
  let candidates = arg0_candidates
  let font_size = arg1_font_size
  let font_weight = arg2_font_weight

  //Declare local instance variables
  let max_w = 0

  //Function body
  for (let i = 0; i < candidates.length; i++) {
    let w = measureGlyphWidth(candidates[i], font_size, font_weight)
    if (w > max_w)
      max_w = w
  }

  //Return statement
  return max_w
}


/**
 * Formats a `UfDateObject` into ordered date slots with exact max glyph widths at `arg2_font_size`.
 *
 * @param {UfDateObject} arg0_date
 * @param {OverlayDateFormat} arg1_format
 * @param {number} arg2_font_size
 * @param {number} [arg3_font_weight=700]
 *
 * @returns {FormattedOverlayDateLayout}
 */
export function buildFormattedOverlayDate (
  arg0_date: UfDateObject,
  arg1_format: OverlayDateFormat,
  arg2_font_size: number,
  arg3_font_weight: number = 700
): FormattedOverlayDateLayout {
  //Convert from parameters
  let date = arg0_date
  let fmt = arg1_format
  let font_size = arg2_font_size
  let font_weight = arg3_font_weight

  //Declare local instance variables
  let day_num = Math.max(1, Math.min(31, date.day || 1))
  let day_pad = String(day_num).padStart(2, '0')
  let day_raw = String(day_num)
  let month_idx = Math.max(0, Math.min(11, (date.month || 1) - 1))
  let month_full = UfDate.all_months[month_idx]
  let month_pad = String(month_idx + 1).padStart(2, '0')
  let month_short = ALL_MONTHS_SHORT[month_idx]
  let year_era = UfDate.formatYear(date.year)
  let year_numeric = date.year < 0 ? `${Math.abs(date.year)}BC` : String(date.year === 0 ? 1 : date.year)
  //Keep slot candidates timeline-invariant so glyph widths never jump mid-timelapse across 10000BC or 1AD
  let year_era_candidates = ['10000BC', '8888BC', '8888AD', year_era]
  let year_num_candidates = ['10000BC', '8888BC', '8888', year_numeric]

  let separator = ' '
  let raw_slots: Array<{ candidates: string[]; key: 'day' | 'month' | 'year'; text: string }> = []

  //Function body
  if (fmt === 'd_mmm_yyyy_era') {
    separator = ' '
    raw_slots = [
      { candidates: ALL_DAYS_1_31, key: 'day', text: day_raw },
      { candidates: ALL_MONTHS_SHORT, key: 'month', text: month_short },
      { candidates: year_era_candidates, key: 'year', text: year_era },
    ]
  } else if (fmt === 'dd_dot_mm_dot_yyyy') {
    separator = '.'
    raw_slots = [
      { candidates: ALL_DAYS_PADDED, key: 'day', text: day_pad },
      { candidates: ALL_MONTHS_PADDED, key: 'month', text: month_pad },
      { candidates: year_num_candidates, key: 'year', text: year_numeric },
    ]
  } else if (fmt === 'dd_sp_mm_sp_yyyy') {
    separator = ' '
    raw_slots = [
      { candidates: ALL_DAYS_PADDED, key: 'day', text: day_pad },
      { candidates: ALL_MONTHS_PADDED, key: 'month', text: month_pad },
      { candidates: year_num_candidates, key: 'year', text: year_numeric },
    ]
  } else if (fmt === 'dd_slash_mm_yyyy') {
    separator = '/'
    raw_slots = [
      { candidates: ALL_DAYS_PADDED, key: 'day', text: day_pad },
      { candidates: ALL_MONTHS_PADDED, key: 'month', text: month_pad },
      { candidates: year_num_candidates, key: 'year', text: year_numeric },
    ]
  } else if (fmt === 'yyyy_mm_dd') {
    separator = '-'
    raw_slots = [
      { candidates: year_num_candidates, key: 'year', text: year_numeric },
      { candidates: ALL_MONTHS_PADDED, key: 'month', text: month_pad },
      { candidates: ALL_DAYS_PADDED, key: 'day', text: day_pad },
    ]
  } else if (fmt === 'mmmm_yyyy_era') {
    separator = ' '
    raw_slots = [
      { candidates: UfDate.all_months, key: 'month', text: month_full },
      { candidates: year_era_candidates, key: 'year', text: year_era },
    ]
  } else if (fmt === 'yyyy_era') {
    separator = ''
    raw_slots = [
      { candidates: year_era_candidates, key: 'year', text: year_era },
    ]
  } else {
    separator = ' '
    raw_slots = [
      { candidates: ALL_DAYS_1_31, key: 'day', text: day_raw },
      { candidates: UfDate.all_months, key: 'month', text: month_full },
      { candidates: year_era_candidates, key: 'year', text: year_era },
    ]
  }

  let slots: OverlayDateSlot[] = raw_slots.map((arg0_s) => ({
    key: arg0_s.key,
    maxGlyphWidth: measureMaxSlotGlyphWidth(arg0_s.candidates, font_size, font_weight),
    text: arg0_s.text,
  }))
  let sep_w = separator ? measureGlyphWidth(separator, font_size, font_weight) : 0
  let max_full_w = 0
  for (let i = 0; i < slots.length; i++) {
    max_full_w += slots[i].maxGlyphWidth
    if (i > 0)
      max_full_w += sep_w
  }
  let full_text = slots.map((arg0_s) => arg0_s.text).join(separator)

  //Return statement
  return {
    fullText: full_text,
    maxFullWidth: max_full_w,
    separator,
    separatorWidth: sep_w,
    slots,
  }
}
