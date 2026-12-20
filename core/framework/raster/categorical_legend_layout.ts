export interface LegendLayoutInputItem<T = unknown> {
  data: T
  label: string
}

export interface LegendLayoutOptions {
  chipChromeWidth?: number
  ellipsis?: string
  font?: string
  gap?: number
  measureText?: (arg0_text: string) => number
  minTruncatedShare?: number
  safetyBufferPx?: number
}

export interface LegendLayoutRow<T = unknown> {
  items: LegendLayoutRowItem<T>[]
}

export interface LegendLayoutRowItem<T = unknown> {
  allocated_width: number | null
  data: T
  display_label: string
  full_label: string
  is_truncated: boolean
  natural_width: number
}

export interface TruncatedLegendLabelResult {
  display_label: string
  is_truncated: boolean
  text_width: number
}

let DEFAULT_CHIP_CHROME_WIDTH = 28
let DEFAULT_ELLIPSIS = '...'
let DEFAULT_FONT = '500 11px "Karla", sans-serif'
let DEFAULT_GAP = 4
let DEFAULT_MIN_TEXT_PX = 24
let DEFAULT_MIN_TRUNCATED_SHARE = 0.3
let DEFAULT_SAFETY_BUFFER_PX = 1
let FALLBACK_CHAR_WIDTH_PX = 5.4
let shared_canvas_ctx: CanvasRenderingContext2D | null = null


/**
 * Computes top-to-bottom legend rows such that every non-ending row contains at least two labels.
 * When two consecutive items exceed the row width, the longer label is truncated with a '...' ellipsis
 * (falling back to a balanced split only when even the shorter label leaves insufficient room).
 *
 * @param {LegendLayoutInputItem<T>[]} arg0_items
 * @param {number} arg1_container_width
 * @param {LegendLayoutOptions} [arg2_options]
 *
 * @returns {LegendLayoutRow<T>[]}
 */
export let computeCategoricalLegendRows = function <T> (
  arg0_items: LegendLayoutInputItem<T>[],
  arg1_container_width: number,
  arg2_options?: LegendLayoutOptions
): LegendLayoutRow<T>[] {
  //Convert from parameters
  let container_width = Math.max(0, Math.floor(arg1_container_width))
  let items = Array.isArray(arg0_items) ? arg0_items : []
  let options = (arg2_options) ? arg2_options : {}

  //Initialise options
  let chip_chrome_width = (options.chipChromeWidth !== undefined) ? options.chipChromeWidth : DEFAULT_CHIP_CHROME_WIDTH
  let ellipsis = (options.ellipsis !== undefined) ? options.ellipsis : DEFAULT_ELLIPSIS
  let font = (options.font !== undefined) ? options.font : DEFAULT_FONT
  let gap = (options.gap !== undefined) ? options.gap : DEFAULT_GAP
  let measure_text = (options.measureText) ? options.measureText : createCanvasTextMeasurer(font)
  let min_truncated_share = (options.minTruncatedShare !== undefined) ? options.minTruncatedShare : DEFAULT_MIN_TRUNCATED_SHARE
  let safety_buffer_px = (options.safetyBufferPx !== undefined) ? options.safetyBufferPx : DEFAULT_SAFETY_BUFFER_PX

  //Guard clauses
  if (items.length === 0)
    return []

  //Declare local instance variables
  let ellipsis_width = Math.ceil(measure_text(ellipsis))
  let measured_items: Array<{ data: T; label: string; natural_width: number }> = []
  let rows: LegendLayoutRow<T>[] = []

  //Function body
  for (let i = 0; i < items.length; i++) {
    let local_item = items[i]
    let local_label = (local_item.label !== undefined && local_item.label !== null) ? String(local_item.label) : ''
    let local_text_width = Math.ceil(measure_text(local_label))

    measured_items.push({
      data: local_item.data,
      label: local_label,
      natural_width: local_text_width + chip_chrome_width + safety_buffer_px,
    })
  }

  if (container_width <= 0) {
    let fallback_row_items: LegendLayoutRowItem<T>[] = []

    for (let i = 0; i < measured_items.length; i++) {
      fallback_row_items.push({
        allocated_width: null,
        data: measured_items[i].data,
        display_label: measured_items[i].label,
        full_label: measured_items[i].label,
        is_truncated: false,
        natural_width: measured_items[i].natural_width,
      })
    }
    return [{ items: fallback_row_items }]
  }

  let buildFittedRowItem = function (
    arg0_entry: { data: T; label: string; natural_width: number },
    arg1_allocated_width: number | null
  ): LegendLayoutRowItem<T> {
    //Convert from parameters
    let allocated_width = arg1_allocated_width
    let entry = arg0_entry

    //Guard clauses
    if (allocated_width === null || entry.natural_width <= allocated_width) {
      return {
        allocated_width: null,
        data: entry.data,
        display_label: entry.label,
        full_label: entry.label,
        is_truncated: false,
        natural_width: entry.natural_width,
      }
    }

    //Declare local instance variables
    let max_text_width = Math.max(0, allocated_width - chip_chrome_width - safety_buffer_px)
    let truncated_obj = truncateLegendLabel(entry.label, max_text_width, measure_text, ellipsis)

    //Return statement
    return {
      allocated_width: allocated_width,
      data: entry.data,
      display_label: truncated_obj.display_label,
      full_label: entry.label,
      is_truncated: truncated_obj.is_truncated,
      natural_width: entry.natural_width,
    }
  }

  for (let i = 0; i < measured_items.length; ) {
    let local_remaining = measured_items.length - i

    if (local_remaining === 1) {
      let local_only = measured_items[i]
      let local_only_alloc = (local_only.natural_width > container_width) ? container_width : null

      rows.push({
        items: [buildFittedRowItem(local_only, local_only_alloc)],
      })
      i += 1
    } else {
      let local_fit_count = 1
      let local_used_width = measured_items[i].natural_width

      for (let x = i + 1; x < measured_items.length; x++) {
        let local_candidate_width = local_used_width + gap + measured_items[x].natural_width

        if (local_candidate_width <= container_width) {
          local_used_width = local_candidate_width
          local_fit_count += 1
        } else {
          break
        }
      }

      if (local_fit_count >= 2) {
        let local_row_items: LegendLayoutRowItem<T>[] = []

        for (let x = 0; x < local_fit_count; x++)
          local_row_items.push(buildFittedRowItem(measured_items[i + x], null))

        rows.push({ items: local_row_items })
        i += local_fit_count
      } else {
        let local_avail = Math.max(0, container_width - gap)
        let local_half = Math.floor(local_avail/2)
        let local_item_a = measured_items[i]
        let local_item_b = measured_items[i + 1]
        let local_a_is_longer = local_item_a.natural_width > local_item_b.natural_width
        let local_min_chip_width = Math.min(
          local_half,
          Math.max(chip_chrome_width + ellipsis_width + DEFAULT_MIN_TEXT_PX, Math.round(local_avail*min_truncated_share))
        )
        let local_shorter_width = (local_a_is_longer) ? local_item_b.natural_width : local_item_a.natural_width
        let local_rem_for_longer = local_avail - local_shorter_width

        if (local_rem_for_longer >= local_min_chip_width) {
          if (local_a_is_longer) {
            rows.push({
              items: [
                buildFittedRowItem(local_item_a, local_rem_for_longer),
                buildFittedRowItem(local_item_b, null),
              ],
            })
          } else {
            rows.push({
              items: [
                buildFittedRowItem(local_item_a, null),
                buildFittedRowItem(local_item_b, local_rem_for_longer),
              ],
            })
          }
        } else {
          let local_alloc_a = local_half
          let local_alloc_b = local_avail - local_half

          rows.push({
            items: [
              buildFittedRowItem(local_item_a, local_alloc_a),
              buildFittedRowItem(local_item_b, local_alloc_b),
            ],
          })
        }

        i += 2
      }
    }
  }

  //Return statement
  return rows
}


/**
 * Creates a text width measurement function backed by a shared offscreen Canvas 2D context,
 * falling back to a deterministic character-width estimate when Canvas is unavailable.
 *
 * @param {string} [arg0_font]
 *
 * @returns {(arg0_text: string) => number}
 */
export let createCanvasTextMeasurer = function (arg0_font?: string): (arg0_text: string) => number {
  //Convert from parameters
  let font = (arg0_font) ? arg0_font : DEFAULT_FONT

  //Declare local instance variables
  let ctx: CanvasRenderingContext2D | null = null

  //Function body
  if (typeof document !== 'undefined') {
    if (!shared_canvas_ctx) {
      let canvas = document.createElement('canvas')
      shared_canvas_ctx = canvas.getContext('2d')
    }
    ctx = shared_canvas_ctx
  }

  //Return statement
  return function (arg0_text: string): number {
    //Convert from parameters
    let text = arg0_text

    //Guard clauses
    if (!text)
      return 0

    //Function body
    if (ctx) {
      if (ctx.font !== font)
        ctx.font = font
      return ctx.measureText(text).width
    }

    //Return statement
    return text.length*FALLBACK_CHAR_WIDTH_PX
  }
}


/**
 * Extracts a prefix of length `arg1_len` and removes trailing whitespace or dangling punctuation separators.
 *
 * @param {string} arg0_label
 * @param {number} arg1_len
 *
 * @returns {string}
 */
export let formatTruncatedPrefix = function (arg0_label: string, arg1_len: number): string {
  //Convert from parameters
  let label = arg0_label
  let len = Math.max(0, Math.min(label.length, arg1_len))

  //Declare local instance variables
  let cleaned: string
  let raw_slice = label.slice(0, len)

  //Function body
  cleaned = raw_slice.replace(/[\s·,;:/([-]+$/, '')
  if (cleaned.length === 0)
    cleaned = raw_slice.trimEnd()

  //Return statement
  return cleaned
}


/**
 * Truncates a label string with an ellipsis suffix so its measured pixel width fits within `arg1_max_text_width`.
 *
 * @param {string} arg0_label
 * @param {number} arg1_max_text_width
 * @param {(arg0_text: string) => number} arg2_measure_text
 * @param {string} [arg3_ellipsis='...']
 *
 * @returns {TruncatedLegendLabelResult}
 */
export let truncateLegendLabel = function (
  arg0_label: string,
  arg1_max_text_width: number,
  arg2_measure_text: (arg0_text: string) => number,
  arg3_ellipsis?: string
): TruncatedLegendLabelResult {
  //Convert from parameters
  let ellipsis = (arg3_ellipsis !== undefined) ? arg3_ellipsis : DEFAULT_ELLIPSIS
  let label = arg0_label
  let max_text_width = Math.max(0, arg1_max_text_width)
  let measure_text = arg2_measure_text

  //Declare local instance variables
  let best_label: string
  let best_width: number
  let ellipsis_width: number
  let full_width = measure_text(label)
  let hi: number
  let lo: number

  //Guard clauses
  if (full_width <= max_text_width) {
    return {
      display_label: label,
      is_truncated: false,
      text_width: full_width,
    }
  }

  //Function body
  ellipsis_width = measure_text(ellipsis)
  if (max_text_width <= ellipsis_width || label.length <= 1) {
    return {
      display_label: ellipsis,
      is_truncated: true,
      text_width: ellipsis_width,
    }
  }

  best_label = ellipsis
  best_width = ellipsis_width
  hi = label.length - 1
  lo = 1

  for (let i = 0; lo <= hi; i++) {
    let local_mid = Math.floor((lo + hi)/2)
    let local_prefix = formatTruncatedPrefix(label, local_mid)
    let local_candidate = (local_prefix.length > 0) ? `${local_prefix}${ellipsis}` : ellipsis
    let local_width = measure_text(local_candidate)

    if (local_width <= max_text_width) {
      best_label = local_candidate
      best_width = local_width
      lo = local_mid + 1
    } else {
      hi = local_mid - 1
    }
  }

  //Return statement
  return {
    display_label: best_label,
    is_truncated: true,
    text_width: best_width,
  }
}
