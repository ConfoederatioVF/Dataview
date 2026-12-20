import fs from 'fs'
import path from 'path'

interface BraceRange {
  end: number
  start: number
}

interface VerificationFailure {
  file: string
  message: string
}


/**
 * Finds the brace-delimited character ranges of every `@layer <arg1_name> { ... }` block in CSS source.
 *
 * @param {string} arg0_css
 * @param {string} arg1_layer_name
 *
 * @returns {BraceRange[]}
 */
function findAtBlockRanges (arg0_css: string, arg1_header_regex: RegExp): BraceRange[] {
  //Convert from parameters
  let css = arg0_css
  let header_regex = new RegExp(arg1_header_regex.source, 'g')

  //Declare local instance variables
  let match: RegExpExecArray | null
  let ranges: BraceRange[] = []

  //Function body
  match = header_regex.exec(css)
  for (; match !== null; match = header_regex.exec(css)) {
    let open_idx = css.indexOf('{', match.index)
    if (open_idx < 0)
      continue
    let depth = 0
    let close_idx = -1
    for (let i = open_idx; i < css.length; i++) {
      let ch = css[i]
      if (ch === '{') {
        depth += 1
      } else if (ch === '}') {
        depth -= 1
        if (depth === 0) {
          close_idx = i
          break
        }
      }
    }
    if (close_idx > open_idx)
      ranges.push({ end: close_idx, start: open_idx })
  }

  //Return statement
  return ranges
}


/**
 * Checks whether a substring occurs at least once outside all supplied brace ranges.
 *
 * @param {string} arg0_css
 * @param {string} arg1_needle
 * @param {BraceRange[]} arg2_ranges
 *
 * @returns {boolean}
 */
function hasUnlayeredOccurrence (arg0_css: string, arg1_needle: string, arg2_ranges: BraceRange[]): boolean {
  //Convert from parameters
  let css = arg0_css
  let needle = arg1_needle
  let ranges = arg2_ranges

  //Declare local instance variables
  let search_from = 0

  //Function body
  for (; search_from >= 0;) {
    let idx = css.indexOf(needle, search_from)
    if (idx < 0)
      break
    if (!isIndexInsideRanges(idx, ranges))
      return true
    search_from = idx + needle.length
  }

  //Return statement
  return false
}


/**
 * Checks whether a character index falls inside any of the supplied brace ranges.
 *
 * @param {number} arg0_index
 * @param {BraceRange[]} arg1_ranges
 *
 * @returns {boolean}
 */
function isIndexInsideRanges (arg0_index: number, arg1_ranges: BraceRange[]): boolean {
  //Convert from parameters
  let index = arg0_index
  let ranges = arg1_ranges

  //Function body
  for (let i = 0; i < ranges.length; i++) {
    if (index > ranges[i].start && index < ranges[i].end)
      return true
  }

  //Return statement
  return false
}


/**
 * Extracts a numeric `rem` value for a CSS custom property from CSS source, or `null` if absent.
 *
 * @param {string} arg0_css
 * @param {string} arg1_var_name
 *
 * @returns {number | null}
 */
function parseRemToken (arg0_css: string, arg1_var_name: string): number | null {
  //Convert from parameters
  let css = arg0_css
  let var_name = arg1_var_name

  //Declare local instance variables
  let escaped = var_name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let match = css.match(new RegExp(`${escaped}\\s*:\\s*([0-9.]+)rem\\b`))

  //Guard clauses
  if (!match)
    return null

  //Return statement
  return parseFloat(match[1])
}


/**
 * Verifies compiled production CSS in `dist/assets/index-*.css` preserves the unlayered invariants.
 *
 * @param {string} arg0_root_dir
 * @param {VerificationFailure[]} arg1_failures
 *
 * @returns {void}
 */
function verifyCompiledDistCss (arg0_root_dir: string, arg1_failures: VerificationFailure[]): void {
  //Convert from parameters
  let failures = arg1_failures
  let root_dir = arg0_root_dir

  //Declare local instance variables
  let assets_dir = path.join(root_dir, 'dist', 'assets')

  //Guard clauses
  if (!fs.existsSync(assets_dir))
    return

  let css_files = fs.readdirSync(assets_dir).filter((arg0_f) => /^index-.*\.css$/i.test(arg0_f))
  if (css_files.length === 0)
    return

  //Function body
  let latest_css = css_files
    .map((arg0_f) => ({
      file: path.join(assets_dir, arg0_f),
      mtime: fs.statSync(path.join(assets_dir, arg0_f)).mtimeMs,
    }))
    .sort((arg0_a, arg1_b) => arg1_b.mtime - arg0_a.mtime)[0].file

  let compiled_css = fs.readFileSync(latest_css, 'utf-8')
  let layer_ranges = findAtBlockRanges(compiled_css, /@layer\s+[a-z-]+\s*\{/)
  let rel_file = path.relative(root_dir, latest_css).replace(/\\/g, '/')

  if (!hasUnlayeredOccurrence(compiled_css, 'font-size:var(--body-font-size)', layer_ranges)) {
    failures.push({
      file: rel_file,
      message: 'Compiled interactive-control font-size: var(--body-font-size) floor rule must exist outside @layer blocks.',
    })
  }

  if (!hasUnlayeredOccurrence(compiled_css, 'font-size:var(--ui-text-sm)', layer_ranges)) {
    failures.push({
      file: rel_file,
      message: 'Compiled interactive-control .text-sm override (`font-size: var(--ui-text-sm)`) must exist outside @layer blocks.',
    })
  }

  if (!hasUnlayeredOccurrence(compiled_css, 'height:var(--ui-control-height-sm)', layer_ranges)) {
    failures.push({
      file: rel_file,
      message: 'Compiled .h-5 text-control height floor rule must exist outside @layer blocks.',
    })
  }
}


/**
 * Verifies source CSS invariants in `core/index.css` so Tailwind v4 cascade layers cannot regress UI sizing.
 *
 * @param {string} arg0_root_dir
 * @param {VerificationFailure[]} arg1_failures
 *
 * @returns {void}
 */
function verifyCoreIndexCss (arg0_root_dir: string, arg1_failures: VerificationFailure[]): void {
  //Convert from parameters
  let failures = arg1_failures
  let root_dir = arg0_root_dir

  //Declare local instance variables
  let css_path = path.join(root_dir, 'core', 'index.css')
  let rel_file = 'core/index.css'

  //Guard clauses
  if (!fs.existsSync(css_path)) {
    failures.push({ file: rel_file, message: 'Missing core/index.css.' })
    return
  }

  //Function body
  let css = fs.readFileSync(css_path, 'utf-8')
  let body_rem = parseRemToken(css, '--body-font-size')
  let ctrl_h_rem = parseRemToken(css, '--ui-control-height')
  let ctrl_sm_rem = parseRemToken(css, '--ui-control-height-sm')
  let header_rem = parseRemToken(css, '--header-font-size')
  let layer_base_ranges = findAtBlockRanges(css, /@layer\s+base\s*\{/)
  let theme_ranges = findAtBlockRanges(css, /@theme\s+inline\s*\{/)
  let ui_text_sm_rem = parseRemToken(css, '--ui-text-sm')

  if (body_rem === null || body_rem < 0.85 || body_rem > 1.0) {
    failures.push({
      file: rel_file,
      message: `--body-font-size must remain within 0.85–1rem per .agents/rules/ui.md (found ${body_rem ?? 'missing'}).`,
    })
  }

  if (header_rem === null || header_rem < 0.85 || header_rem > 1.0) {
    failures.push({
      file: rel_file,
      message: `--header-font-size must remain within 0.85–1rem per .agents/rules/ui.md (found ${header_rem ?? 'missing'}).`,
    })
  }

  if (ctrl_h_rem === null || ctrl_h_rem < 1.75) {
    failures.push({
      file: rel_file,
      message: `--ui-control-height must be >= 1.75rem (28px) (found ${ctrl_h_rem ?? 'missing'}).`,
    })
  }

  if (ctrl_sm_rem === null || ctrl_sm_rem < 1.5) {
    failures.push({
      file: rel_file,
      message: `--ui-control-height-sm must be >= 1.5rem (24px) to prevent midget controls (found ${ctrl_sm_rem ?? 'missing'}).`,
    })
  }

  if (ui_text_sm_rem === null || ui_text_sm_rem < 0.85 || ui_text_sm_rem > 1.0) {
    failures.push({
      file: rel_file,
      message: `--ui-text-sm must remain within 0.85–1rem per .agents/rules/ui.md (found ${ui_text_sm_rem ?? 'missing'}).`,
    })
  }

  let text_xs_match = css.match(/--text-xs\s*:\s*var\(--body-font-size\)/)
  if (!text_xs_match || text_xs_match.index === undefined || !isIndexInsideRanges(text_xs_match.index, theme_ranges)) {
    failures.push({
      file: rel_file,
      message: '@theme inline must map `--text-xs: var(--body-font-size)` so Tailwind text-xs never drops below 0.85rem.',
    })
  }

  let text_sm_match = css.match(/--text-sm\s*:\s*var\(--ui-text-sm\)/)
  if (!text_sm_match || text_sm_match.index === undefined || !isIndexInsideRanges(text_sm_match.index, theme_ranges)) {
    failures.push({
      file: rel_file,
      message: '@theme inline must map `--text-sm: var(--ui-text-sm)` so `.text-sm` and unlayered control overrides share one token.',
    })
  }

  let border_reset_match = css.match(/border-color\s*:\s*var\(--border\)/)
  if (!border_reset_match || border_reset_match.index === undefined || !isIndexInsideRanges(border_reset_match.index, layer_base_ranges)) {
    failures.push({
      file: rel_file,
      message: 'Universal `border-color: var(--border)` reset must stay inside `@layer base` so Tailwind border colour utilities work.',
    })
  }

  if (!/background-clip\s*:\s*padding-box/.test(css)) {
    failures.push({
      file: rel_file,
      message: 'Controls must declare `background-clip: padding-box` so dark backgrounds do not swallow semi-transparent borders.',
    })
  }

  let unlayered_btn_rule = css.match(/button:where\(:not\(\.ve-icon\):not\(\.material-icons\):not\(\[data-ui-micro="true"\]\)\)/)
  if (!unlayered_btn_rule || unlayered_btn_rule.index === undefined) {
    failures.push({
      file: rel_file,
      message: 'Missing low-specificity unlayered interactive-control font-size floor rule (`button:where(:not(.ve-icon)...)`).',
    })
  } else if (isIndexInsideRanges(unlayered_btn_rule.index, layer_base_ranges)) {
    failures.push({
      file: rel_file,
      message: 'Interactive-control font-size floor rule MUST NOT be wrapped in `@layer base` (otherwise Tailwind utilities shrink buttons/inputs).',
    })
  }

  let unlayered_h5_rule = css.match(/button\.h-5:where\(:not\(\.w-5\):not\(\[role="switch"\]\):not\(\[data-ui-micro="true"\]\)\)/)
  if (!unlayered_h5_rule || unlayered_h5_rule.index === undefined) {
    failures.push({
      file: rel_file,
      message: 'Missing unlayered `.h-5` text-control height floor rule (`button.h-5:where(:not(.w-5)...)`).',
    })
  } else if (isIndexInsideRanges(unlayered_h5_rule.index, layer_base_ranges)) {
    failures.push({
      file: rel_file,
      message: 'The `.h-5` text-control height floor rule MUST NOT be wrapped in `@layer base`.',
    })
  }

  let mono_rule = css.match(/\.font-mono:not\(code\)/)
  if (!mono_rule || mono_rule.index === undefined || isIndexInsideRanges(mono_rule.index, layer_base_ranges)) {
    failures.push({
      file: rel_file,
      message: 'The `.font-mono:not(code)` enforcement rule must remain unlayered.',
    })
  }
}


/**
 * Verifies shared UI primitives and key timeline/scheduler components use canonical sizing tokens and no raw number inputs.
 *
 * @param {string} arg0_root_dir
 * @param {VerificationFailure[]} arg1_failures
 *
 * @returns {void}
 */
function verifyUiPrimitivesAndPanels (arg0_root_dir: string, arg1_failures: VerificationFailure[]): void {
  //Convert from parameters
  let failures = arg1_failures
  let root_dir = arg0_root_dir

  //Declare local instance variables
  let primitive_files = [
    'core/ui/components/button.tsx',
    'core/ui/components/input.tsx',
    'core/ui/components/number_input.tsx',
    'core/ui/components/select.tsx',
  ]

  //Function body
  for (let i = 0; i < primitive_files.length; i++) {
    let rel = primitive_files[i]
    let full = path.join(root_dir, rel)
    if (!fs.existsSync(full)) {
      failures.push({ file: rel, message: `Missing UI primitive ${rel}.` })
      continue
    }
    let src = fs.readFileSync(full, 'utf-8')
    if (!src.includes('--ui-control-height')) {
      failures.push({
        file: rel,
        message: 'UI primitive must reference the canonical `--ui-control-height` CSS token.',
      })
    }
  }

  let number_input_src = fs.readFileSync(path.join(root_dir, 'core/ui/components/number_input.tsx'), 'utf-8')
  if (/(?<![a-z-])h-5(?![a-z-])/.test(number_input_src)) {
    failures.push({
      file: 'core/ui/components/number_input.tsx',
      message: 'NumberInput must not default to `h-5` (20px); use `var(--ui-control-height)`.',
    })
  }

  let scheduler_src = fs.readFileSync(path.join(root_dir, 'core/ui/bottombar/playback_scheduler_window.tsx'), 'utf-8')
  if (/type=["']number["']/.test(scheduler_src)) {
    failures.push({
      file: 'core/ui/bottombar/playback_scheduler_window.tsx',
      message: 'PlaybackSchedulerWindow must use shared `<NumberInput>` rather than raw `<input type="number">`.',
    })
  }

  let timeline_settings_src = fs.readFileSync(path.join(root_dir, 'core/ui/bottombar/timeline_settings_popover.tsx'), 'utf-8')
  if (!timeline_settings_src.includes('h-[var(--ui-control-height)]')) {
    failures.push({
      file: 'core/ui/bottombar/timeline_settings_popover.tsx',
      message: 'TimelineSettingsPopover buttons must use canonical `h-[var(--ui-control-height)]`.',
    })
  }
}


/**
 * Entry point running all UI sizing, typography, and cascade architectural invariant checks.
 *
 * @returns {void}
 */
function main (): void {
  //Declare local instance variables
  let check_dist = process.argv.includes('--check-dist')
  let failures: VerificationFailure[] = []
  let root_dir = path.resolve(import.meta.dirname, '..')

  //Function body
  verifyCoreIndexCss(root_dir, failures)
  verifyUiPrimitivesAndPanels(root_dir, failures)
  if (check_dist)
    verifyCompiledDistCss(root_dir, failures)

  if (failures.length > 0) {
    console.error(`[UI Invariants] FAILED (${failures.length} violation${failures.length === 1 ? '' : 's'}):`)
    for (let i = 0; i < failures.length; i++)
      console.error(`  - ${failures[i].file}: ${failures[i].message}`)
    process.exit(1)
  }

  console.log(`[UI Invariants] OK (${check_dist ? 'source + compiled dist CSS' : 'source'} verified).`)
}

main()
