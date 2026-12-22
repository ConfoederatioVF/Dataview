import React from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'

export interface LatexMathProps {
  displayMode?: boolean
  tex: string
}

let MAX_KATEX_CACHE_SIZE = 512
let katex_html_cache = new Map<string, string>()

/**
 * Attempts to consume a single-line or multi-line display LaTeX block (`$$...$$` or `\[...\]`)
 * starting at `arg1_start_index` in `arg0_lines`.
 *
 * @param {string[]} arg0_lines
 * @param {number} arg1_start_index
 *
 * @returns {{ end_index: number; tex: string } | null}
 */
export let consumeDisplayMathBlock = function (
  arg0_lines: string[],
  arg1_start_index: number
): { end_index: number; tex: string } | null {
  //Convert from parameters
  let lines = arg0_lines
  let start_index = arg1_start_index

  //Declare local instance variables
  let close_delim: string
  let first_trimmed: string
  let math_lines: string[] = []
  let open_delim: string

  //Guard clauses
  if (!lines || start_index < 0 || start_index >= lines.length)
    return null

  first_trimmed = lines[start_index].trim()
  if (first_trimmed.startsWith('$$')) {
    open_delim = '$$'
    close_delim = '$$'
  } else if (first_trimmed.startsWith('\\[')) {
    open_delim = '\\['
    close_delim = '\\]'
  } else {
    return null
  }

  //Function body
  //Single-line display block: $$...$$ or \[...\]
  if (first_trimmed.length > open_delim.length + close_delim.length && first_trimmed.endsWith(close_delim)) {
    let single_tex = first_trimmed.slice(open_delim.length, -close_delim.length).trim()
    if (single_tex.length > 0 && !single_tex.includes(close_delim)) {
      //Return statement
      return {
        end_index: start_index,
        tex: single_tex,
      }
    }
  }

  //Multi-line display block
  let opening_remainder = first_trimmed.slice(open_delim.length).trim()
  if (opening_remainder.length > 0)
    math_lines.push(opening_remainder)

  for (let i = start_index + 1; i < lines.length; i++) {
    let local_trimmed = lines[i].trim()
    if (local_trimmed.endsWith(close_delim)) {
      let closing_prefix = local_trimmed.slice(0, -close_delim.length).trim()
      if (closing_prefix.length > 0)
        math_lines.push(closing_prefix)

      //Return statement
      return {
        end_index: i,
        tex: math_lines.join('\n').trim(),
      }
    }
    math_lines.push(lines[i])
  }

  //Return statement
  return null
}


/**
 * React component rendering inline or display LaTeX math expressions via KaTeX.
 *
 * @param {LatexMathProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let LatexMath: React.FC<LatexMathProps> = function (arg0_props: LatexMathProps) {
  //Convert from parameters
  let props = (arg0_props) ? arg0_props : ({ tex: '' } as LatexMathProps)

  //Declare local instance variables
  let display_mode = Boolean(props.displayMode)
  let html = renderLatexToHtml(props.tex, display_mode)

  //Guard clauses
  if (!html)
    return null

  //Return statement
  if (display_mode) {
    return (
      <div
        className="dataview-katex-display my-2 overflow-x-auto overflow-y-hidden text-foreground select-text"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    )
  } else {
    return (
      <span
        className="dataview-katex-inline text-foreground select-text"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    )
  }
}


/**
 * Renders a LaTeX expression to HTML via KaTeX with a bounded cache and safe fallback.
 *
 * @param {string} arg0_tex
 * @param {boolean} [arg1_display_mode=false]
 *
 * @returns {string}
 */
export let renderLatexToHtml = function (arg0_tex: string, arg1_display_mode?: boolean): string {
  //Convert from parameters
  let tex = (arg0_tex) ? String(arg0_tex).trim() : ''
  let display_mode = Boolean(arg1_display_mode)

  //Declare local instance variables
  let cache_key: string
  let cached: string | undefined
  let html: string

  //Guard clauses
  if (!tex)
    return ''

  //Function body
  cache_key = `${display_mode ? 'D' : 'I'}:${tex}`
  cached = katex_html_cache.get(cache_key)
  if (cached !== undefined)
    return cached

  try {
    html = katex.renderToString(tex, {
      displayMode: display_mode,
      errorColor: '#c82828',
      output: 'htmlAndMathml',
      strict: 'ignore',
      throwOnError: false,
      trust: false,
    })
  } catch {
    html = tex
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  }

  if (katex_html_cache.size >= MAX_KATEX_CACHE_SIZE)
    katex_html_cache.clear()
  katex_html_cache.set(cache_key, html)

  //Return statement
  return html
}
