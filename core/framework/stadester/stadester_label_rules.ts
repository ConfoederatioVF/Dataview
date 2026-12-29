/**
 * Shared special label-placement rule loader and geometric constraint helpers
 * backed by `common/layers/stadester_label_rules.json5`.
 *
 * Ensures configured settlements (such as `West Berlin` strictly west and
 * `East Berlin` strictly east) preserve their directional anchor across the
 * Web Worker placer, main-thread screenspace filter, playback hysteresis,
 * national-badge clearance, single-swap resolution, and fallback envelopes.
 *
 * @module core/framework/stadester/stadester_label_rules
 */

import JSON5 from 'json5'
import rawLabelRulesConfig from '../../../common/layers/stadester_label_rules.json5?raw'
import type { MiddleAlignedLabelBox } from './stadester_label_metrics.ts'

export type ForcedLabelSide = 'east' | 'north' | 'south' | 'west'

export interface LabelPlacementRule {
  side: ForcedLabelSide
  strict: boolean
  year_max?: number
  year_min?: number
}

export interface CompiledLabelPlacementRules {
  by_key: Map<string, LabelPlacementRule>
  by_name: Map<string, LabelPlacementRule>
}

let DIACRITICS_RE = /[\u0300-\u036f]/g
let NON_ASCII_RE = /[^\u0020-\u007E]/
let PREFIXED_NATIONAL_BADGE_RE = /^\([^)]+\)\s+/


/**
 * Returns the preferred horizontal slot index (`0 = east/'start'`, `1 = west/'end'`)
 * for a label placement rule, falling back to `arg1_fallback_slot` when unconstrained.
 *
 * @param {LabelPlacementRule | null | undefined} arg0_rule
 * @param {number} arg1_fallback_slot
 *
 * @returns {number}
 */
export function getPreferredHorizontalSlotForRule (
  arg0_rule: LabelPlacementRule | null | undefined,
  arg1_fallback_slot: number
): number {
  //Convert from parameters
  let rule = arg0_rule
  let fallback_slot = arg1_fallback_slot === 1 ? 1 : 0

  //Return statement
  if (rule?.side === 'west')
    return 1
  if (rule?.side === 'east')
    return 0
  return fallback_slot
}


/**
 * Checks whether a candidate screen-space label box satisfies a strict directional
 * label-placement rule relative to its marker centre `(arg1_sx, arg2_sy)`.
 *
 * @param {MiddleAlignedLabelBox} arg0_box
 * @param {number} arg1_sx
 * @param {number} arg2_sy
 * @param {LabelPlacementRule | null | undefined} arg3_rule
 *
 * @returns {boolean}
 */
export function isBoxAllowedByLabelRule (
  arg0_box: MiddleAlignedLabelBox,
  arg1_sx: number,
  arg2_sy: number,
  arg3_rule: LabelPlacementRule | null | undefined
): boolean {
  //Convert from parameters
  let box = arg0_box
  let sx = arg1_sx
  let sy = arg2_sy
  let rule = arg3_rule

  //Guard clauses
  if (!rule || !rule.strict)
    return true

  //Declare local instance variables
  let cy = (box.box_y1 + box.box_y2)*0.5

  //Return statement
  if (rule.side === 'west')
    return box.text_anchor === 'end' && box.box_x2 <= sx - 0.5 && box.offset_x < 0
  if (rule.side === 'east')
    return box.text_anchor === 'start' && box.box_x1 >= sx + 0.5 && box.offset_x > 0
  if (rule.side === 'north')
    return box.offset_y < -0.5 && cy < sy - 0.5
  if (rule.side === 'south')
    return box.offset_y > 0.5 && cy > sy + 0.5
  return true
}


/**
 * Tests whether a label-placement rule applies in the supplied historical year.
 *
 * @param {LabelPlacementRule} arg0_rule
 * @param {number | undefined} arg1_year
 *
 * @returns {boolean}
 */
function isRuleActiveForYear (
  arg0_rule: LabelPlacementRule,
  arg1_year: number | undefined
): boolean {
  //Convert from parameters
  let rule = arg0_rule
  let year = arg1_year

  //Guard clauses
  if (year === undefined || !Number.isFinite(year))
    return true

  //Return statement
  if (rule.year_min !== undefined && year < rule.year_min)
    return false
  if (rule.year_max !== undefined && year > rule.year_max)
    return false
  return true
}


/**
 * Returns `true` when `arg0_rule` locks a label strictly onto its configured side
 * (preventing single-swap flips or opposite-side fallback).
 *
 * @param {LabelPlacementRule | null | undefined} arg0_rule
 *
 * @returns {boolean}
 */
export function isStrictSideLockedRule (
  arg0_rule: LabelPlacementRule | null | undefined
): boolean {
  //Convert from parameters
  let rule = arg0_rule

  //Return statement
  return Boolean(rule && rule.strict)
}


/**
 * Normalises a cardinal side token (`west`, `east`, `north`, `south`, or shorthand `w`/`e`/`n`/`s`).
 *
 * @param {unknown} arg0_raw_side
 *
 * @returns {ForcedLabelSide | null}
 */
function normaliseForcedSide (arg0_raw_side: unknown): ForcedLabelSide | null {
  //Convert from parameters
  let raw_side = typeof arg0_raw_side === 'string' ? arg0_raw_side.trim().toLowerCase() : ''

  //Return statement
  if (raw_side === 'west' || raw_side === 'left' || raw_side === 'w')
    return 'west'
  if (raw_side === 'east' || raw_side === 'right' || raw_side === 'e')
    return 'east'
  if (raw_side === 'north' || raw_side === 'top' || raw_side === 'above' || raw_side === 'n')
    return 'north'
  if (raw_side === 'south' || raw_side === 'bottom' || raw_side === 'below' || raw_side === 's')
    return 'south'
  return null
}


/**
 * Normalises a city display name for rule lookup: strips any leading prefixed national badge
 * (e.g. `(GDR) East Berlin` -> `East Berlin`), trims whitespace, lowercases, and folds diacritics.
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
export function normaliseRuleLookupName (arg0_name: string): string {
  //Convert from parameters
  let raw = arg0_name

  //Guard clauses
  if (!raw)
    return ''

  //Declare local instance variables
  let stripped = raw.trim()

  //Function body
  if (stripped.charCodeAt(0) === 40)
    stripped = stripped.replace(PREFIXED_NATIONAL_BADGE_RE, '').trim()
  let lower = stripped.toLowerCase()

  //Return statement
  return NON_ASCII_RE.test(lower)
    ? lower.normalize('NFD').replace(DIACRITICS_RE, '')
    : lower
}


/**
 * Parses a single raw rule definition entry from `stadester_label_rules.json5`.
 *
 * @param {unknown} arg0_raw_entry
 *
 * @returns {LabelPlacementRule | null}
 */
function parseRuleEntry (arg0_raw_entry: unknown): LabelPlacementRule | null {
  //Convert from parameters
  let raw_entry = arg0_raw_entry

  //Guard clauses
  if (typeof raw_entry === 'string') {
    let quick_side = normaliseForcedSide(raw_entry)
    return quick_side ? { side: quick_side, strict: true } : null
  }
  if (!raw_entry || typeof raw_entry !== 'object')
    return null

  //Declare local instance variables
  let obj = raw_entry as Record<string, unknown>
  let side = normaliseForcedSide(obj.side)

  //Guard clauses
  if (!side)
    return null

  let rule: LabelPlacementRule = {
    side,
    strict: obj.strict !== false,
  }
  if (typeof obj.year_min === 'number' && Number.isFinite(obj.year_min))
    rule.year_min = obj.year_min
  if (typeof obj.year_max === 'number' && Number.isFinite(obj.year_max))
    rule.year_max = obj.year_max

  //Return statement
  return rule
}


/**
 * Parses raw JSON5 text conforming to `common/layers/stadester_label_rules.json5`
 * into O(1) lookup tables by normalised display name and canonical settlement key.
 *
 * @param {string} arg0_raw_json5
 *
 * @returns {CompiledLabelPlacementRules}
 */
export function parseStadesterLabelRulesConfig (arg0_raw_json5: string): CompiledLabelPlacementRules {
  //Convert from parameters
  let raw_json5 = arg0_raw_json5

  //Declare local instance variables
  let by_key = new Map<string, LabelPlacementRule>()
  let by_name = new Map<string, LabelPlacementRule>()

  //Guard clauses
  if (!raw_json5 || typeof raw_json5 !== 'string')
    return { by_key, by_name }

  //Function body
  try {
    let parsed = JSON5.parse(raw_json5)
    let raw_by_name = parsed?.rules_by_name
    if (raw_by_name && typeof raw_by_name === 'object') {
      let name_keys = Object.keys(raw_by_name)
      for (let i = 0; i < name_keys.length; i++) {
        let raw_k = name_keys[i]
        let rule = parseRuleEntry(raw_by_name[raw_k])
        if (!rule)
          continue
        let exact_lower = raw_k.trim().toLowerCase()
        let norm_lower = normaliseRuleLookupName(raw_k)
        if (exact_lower)
          by_name.set(exact_lower, rule)
        if (norm_lower && norm_lower !== exact_lower)
          by_name.set(norm_lower, rule)
      }
    }

    let raw_by_key = parsed?.rules_by_key
    if (raw_by_key && typeof raw_by_key === 'object') {
      let city_keys = Object.keys(raw_by_key)
      for (let i = 0; i < city_keys.length; i++) {
        let raw_k = city_keys[i]
        let rule = parseRuleEntry(raw_by_key[raw_k])
        if (!rule)
          continue
        let norm_key = raw_k.trim().toLowerCase()
        if (norm_key)
          by_key.set(norm_key, rule)
      }
    }
  } catch (arg0_err) {
    console.error('[StadesterLabelRules] Failed to parse stadester_label_rules.json5:', arg0_err)
  }

  //Return statement
  return { by_key, by_name }
}


let COMPILED_LABEL_RULES: CompiledLabelPlacementRules = parseStadesterLabelRulesConfig(rawLabelRulesConfig)


/**
 * Resolves any special label-placement rule matching a settlement's rendered display name
 * (`arg0_short_name`) or canonical key (`arg1_key`), optionally scoped by historical year (`arg2_year`).
 *
 * Precedence: rendered display name (`rules_by_name`, supporting prefixed national labels such as
 * `(GDR) East Berlin`) takes priority over canonical key (`rules_by_key`).
 *
 * @param {string | undefined} arg0_short_name
 * @param {string | undefined} [arg1_key]
 * @param {number | undefined} [arg2_year]
 * @param {CompiledLabelPlacementRules} [arg3_rules]
 *
 * @returns {LabelPlacementRule | null}
 */
export function resolveLabelPlacementRule (
  arg0_short_name: string | undefined,
  arg1_key?: string | undefined,
  arg2_year?: number | undefined,
  arg3_rules?: CompiledLabelPlacementRules
): LabelPlacementRule | null {
  //Convert from parameters
  let short_name = arg0_short_name
  let city_key = arg1_key
  let year = arg2_year
  let rules = arg3_rules ? arg3_rules : COMPILED_LABEL_RULES

  //Guard clauses
  if (rules.by_name.size === 0 && rules.by_key.size === 0)
    return null

  //Function body
  if (short_name && rules.by_name.size > 0) {
    let trimmed_lower = short_name.trim().toLowerCase()
    let direct_rule = rules.by_name.get(trimmed_lower)
    if (direct_rule && isRuleActiveForYear(direct_rule, year))
      return direct_rule

    if (trimmed_lower.charCodeAt(0) === 40 || NON_ASCII_RE.test(trimmed_lower)) {
      let norm_name = normaliseRuleLookupName(short_name)
      if (norm_name && norm_name !== trimmed_lower) {
        let norm_rule = rules.by_name.get(norm_name)
        if (norm_rule && isRuleActiveForYear(norm_rule, year))
          return norm_rule
      }
    }
  }

  if (city_key && rules.by_key.size > 0) {
    let key_rule = rules.by_key.get(city_key.trim().toLowerCase())
    if (key_rule && isRuleActiveForYear(key_rule, year))
      return key_rule
  }

  //Return statement
  return null
}
