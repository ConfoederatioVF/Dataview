/**
 * Shared polity short-name and compact <=5-character abbreviation helpers reused across
 * Overlay Graphs, Atlas National Labels (capital-prefixed & city-state deduplication),
 * and secondary non-displacing acapital/exclave labels.
 *
 * Guarantees strict isomorphism between Overlay Graph labels and Atlas map labels:
 * - Non-Oxford British English spelling (`Civilisation`, `Organisation`, etc.).
 * - Formal governmental titles stripped (both prefixes like `County of`, `Duchy of`,
 *   `Archbishopric of`, `Caliphate of` and suffixes like `Empire`, `Kingdom`, `Sultanate`).
 * - Full stops (`.`) used instead of ellipses (`…`) whenever truncation is required.
 *
 * @module core/framework/atlas/polity_short_names
 */

import JSON5 from 'json5'
import rawAbbreviationsConfig from '../../../common/layers/polity_abbreviations.json5?raw'
import rawShortNamesConfig from '../../../common/layers/polity_short_names.json5?raw'
import {
  collectSettlementNameVariants,
  isExactOrCanonicalSettlementMatch,
  isFuzzySameSettlementName,
  normaliseForComparison,
} from './polity_city_state_match.ts'

let ABBREVIATION_MAP: Record<string, string> = (() => {
  try {
    let parsed = JSON5.parse(rawAbbreviationsConfig)
    let raw_map = parsed?.abbreviations || {}
    let out: Record<string, string> = {}
    let keys = Object.keys(raw_map)
    for (let i = 0; i < keys.length; i++) {
      let k = keys[i].toLowerCase().trim()
      let v = String(raw_map[keys[i]] || '').trim()
      if (k && v && v.length <= 5)
        out[k] = v
    }
    return out
  } catch (arg0_err) {
    console.error('[PolityShortNames] Failed to parse polity_abbreviations.json5:', arg0_err)
    return {}
  }
})()

export type NativeNameYearSlice = [number, number, string | null] | [number, number, string | null, number, number]
export type NativeNameOverrideValue = string | NativeNameYearSlice[]

let SHORT_NAMES_DATA: {
  connectorTokens: Set<string>
  dropTokens: Set<string>
  exactOverrides: Record<string, string>
  nativeNameOverrides: Record<string, NativeNameOverrideValue>
} = (() => {
  try {
    let parsed = JSON5.parse(rawShortNamesConfig)
    let connector_set = new Set<string>(
      Array.isArray(parsed?.connectorTokens)
        ? parsed.connectorTokens.map((arg0_t: any) => String(arg0_t).toLowerCase().trim()).filter(Boolean)
        : []
    )
    let drop_set = new Set<string>(
      Array.isArray(parsed?.dropTokens)
        ? parsed.dropTokens.map((arg0_t: any) => String(arg0_t).toLowerCase().trim()).filter(Boolean)
        : []
    )
    let exact_map: Record<string, string> = {}
    let raw_ov = parsed?.exactOverrides || {}
    let ov_keys = Object.keys(raw_ov)
    for (let i = 0; i < ov_keys.length; i++) {
      let k = ov_keys[i].toLowerCase().trim()
      let v = String(raw_ov[ov_keys[i]] || '').trim()
      if (k && v)
        exact_map[k] = v
    }
    let native_map: Record<string, NativeNameOverrideValue> = {}
    let raw_native = parsed?.nativeNameOverrides || {}
    let nat_keys = Object.keys(raw_native)
    for (let i = 0; i < nat_keys.length; i++) {
      let nk = nat_keys[i].toLowerCase().trim()
      let nv = raw_native[nat_keys[i]]
      if (!nk)
        continue
      if (typeof nv === 'string' && nv.trim()) {
        native_map[nk] = nv.trim()
      } else if (Array.isArray(nv)) {
        let clean_slices: NativeNameYearSlice[] = []
        for (let s = 0; s < nv.length; s++) {
          let row = nv[s]
          if (Array.isArray(row) && row.length >= 3 && typeof row[0] === 'number' && typeof row[1] === 'number') {
            let lbl = row[2] === null ? null : String(row[2] || '').trim()
            if (lbl === null || lbl.length > 0) {
              if (row.length >= 5 && typeof row[3] === 'number' && typeof row[4] === 'number')
                clean_slices.push([row[0], row[1], lbl, row[3], row[4]])
              else
                clean_slices.push([row[0], row[1], lbl])
            }
          }
        }
        if (clean_slices.length > 0)
          native_map[nk] = clean_slices
      }
    }
    return {
      connectorTokens: connector_set,
      dropTokens: drop_set,
      exactOverrides: exact_map,
      nativeNameOverrides: native_map,
    }
  } catch (arg0_err) {
    console.error('[PolityShortNames] Failed to parse polity_short_names.json5:', arg0_err)
    return {
      connectorTokens: new Set<string>(['and', 'de', 'el', 'for', 'in', 'la', 'of', 'the']),
      dropTokens: new Set<string>(),
      exactOverrides: {},
      nativeNameOverrides: {},
    }
  }
})()

export let NATIVE_NAME_OVERRIDES: Record<string, NativeNameOverrideValue> = SHORT_NAMES_DATA.nativeNameOverrides
export let POLITY_EXACT_SHORT_NAMES: Record<string, string> = SHORT_NAMES_DATA.exactOverrides

export let POLITY_PREFIX_PATTERNS: RegExp[] = [
  /^Colony and Protectorate of (the )?/i,
  /^Crown Colony of (the )?/i,
  /^Protectorate of (the )?/i,
  /^Colony of (the )?/i,
  /^Most Serene Republic of (the )?/i,
  /^Serene Republic of (the )?/i,
  /^Free Imperial City of (the )?/i,
  /^Imperial Free City of (the )?/i,
  /^Free City of (the )?/i,
  /^Imperial City of (the )?/i,
  /^Prince-Archbishopric of (the )?/i,
  /^Prince-Bishopric of (the )?/i,
  /^Archbishopric of (the )?/i,
  /^Bishopric of (the )?/i,
  /^Electorate of (the )?/i,
  /^County Palatine of (the )?/i,
  /^Palatinate of (the )?/i,
  /^Margraviate of (the )?/i,
  /^Landgraviate of (the )?/i,
  /^Grand Principality of (the )?/i,
  /^Grand Duchy of (the )?/i,
  /^Archduchy of (the )?/i,
  /^Principality of (the )?/i,
  /^Duchy of (the )?/i,
  /^County of (the )?/i,
  /^Viscounty of (the )?/i,
  /^Lordship of (the )?/i,
  /^Barony of (the )?/i,
  /^Seigneury of (the )?/i,
  /^Captaincy General of (the )?/i,
  /^Viceroyalty of (the )?/i,
  /^Democratic People's Republic of (the )?/i,
  /^People's Democratic Republic of (the )?/i,
  /^Socialist Federal Republic of (the )?/i,
  /^Bolivarian Republic of (the )?/i,
  /^Federal Democratic Republic of (the )?/i,
  /^Federative Republic of (the )?/i,
  /^Socialist Republic of (the )?/i,
  /^Democratic Republic of (the )?/i,
  /^Federal Republic of (the )?/i,
  /^Islamic Republic of (the )?/i,
  /^People's Republic of (the )?/i,
  /^Arab Republic of (the )?/i,
  /^Plurinational State of (the )?/i,
  /^Independent State of (the )?/i,
  /^Commonwealth of (the )?/i,
  /^Confederation of (the )?/i,
  /^Confederacy of (the )?/i,
  /^Federation of (the )?/i,
  /^United Republic of (the )?/i,
  /^United Kingdoms of (the )?/i,
  /^United Kingdom of (the )?/i,
  /^United States of (the )?/i,
  /^Republic of (the )?/i,
  /^Kingdom of (the )?/i,
  /^Empire of (the )?/i,
  /^Tsardom of (the )?/i,
  /^Sultanate of (the )?/i,
  /^Caliphate of (the )?/i,
  /^Emirate of (the )?/i,
  /^Khaganate of (the )?/i,
  /^Khanate of (the )?/i,
  /^Imamate of (the )?/i,
  /^Beylik of (the )?/i,
  /^Despotate of (the )?/i,
  /^Banate of (the )?/i,
  /^Voivodeship of (the )?/i,
  /^Pashalik of (the )?/i,
  /^Eyalet of (the )?/i,
  /^Vilayet of (the )?/i,
  /^Satrapy of (the )?/i,
  /^Exarchate of (the )?/i,
  /^Theme of (the )?/i,
  /^Regency of (the )?/i,
  /^Chiefdom of (the )?/i,
  /^Chieftaincy of (the )?/i,
  /^Confederated Tribes of (the )?/i,
  /^Tribe of (the )?/i,
  /^Tribes of (the )?/i,
  /^Crown of (the )?/i,
  /^Realm of (the )?/i,
  /^House of (the )?/i,
  /^Diocese of (the )?/i,
  /^Abbey of (the )?/i,
  /^Order of (the )?/i,
  /^Territory of (the )?/i,
  /^Province of (the )?/i,
  /^States of (the )?/i,
  /^State of (the )?/i,
  /^Dominion of (the )?/i,
  /^Union of (the )?/i,
  /^(First|Second|Third|Fourth|Fifth)\s+/i,
]

let POLITY_SUFFIX_PATTERNS: RegExp[] = [
  /\s+People's Democratic Republic$/i,
  /\s+Democratic People's Republic$/i,
  /\s+Socialist Federal Republic$/i,
  /\s+Federal Democratic Republic$/i,
  /\s+People's Republic$/i,
  /\s+Democratic Republic$/i,
  /\s+Federative Republic$/i,
  /\s+Federal Republic$/i,
  /\s+Socialist Republic$/i,
  /\s+Islamic Republic$/i,
  /\s+Arab Republic$/i,
  /\s+Republic$/i,
  /\s+Empire$/i,
  /\s+Kingdom$/i,
  /\s+Tsardom$/i,
  /\s+Sultanate$/i,
  /\s+Caliphate$/i,
  /\s+Emirate$/i,
  /\s+Khaganate$/i,
  /\s+Khanate$/i,
  /\s+Imamate$/i,
  /\s+Dynasty$/i,
  /\s+Grand Duchy$/i,
  /\s+Archduchy$/i,
  /\s+Principality$/i,
  /\s+Duchy$/i,
  /\s+County$/i,
  /\s+Archbishopric$/i,
  /\s+Bishopric$/i,
  /\s+Electorate$/i,
  /\s+Margraviate$/i,
  /\s+Landgraviate$/i,
  /\s+Lordship$/i,
  /\s+Confederation$/i,
  /\s+Confederacy$/i,
  /\s+Federation$/i,
  /\s+Commonwealth$/i,
  /\s+Protectorate$/i,
  /\s+Colony$/i,
  /\s+Dominion$/i,
  /\s+Viceroyalty$/i,
  /\s+Territory$/i,
  /\s+Paramountcy$/i,
  /\s+Shogunate$/i,
  /\s+Despotate$/i,
  /\s+Beylik$/i,
  /\s+Chiefdom$/i,
  /\s+Regency$/i,
  /\s+Realm$/i,
  /\s+State$/i,
]

let BARE_MODIFIER_TOKENS = new Set<string>([
  'central', 'east', 'eastern', 'far', 'first', 'fourth', 'free', 'great', 'greater',
  'high', 'imperial', 'inner', 'little', 'lower', 'middle', 'national', 'new', 'north',
  'northern', 'old', 'outer', 'royal', 'second', 'south', 'southern', 'third', 'united',
  'upper', 'west', 'western',
])

let GOVERNED_DROP_PREPOSITIONS = new Set<string>([
  'da', 'de', 'del', 'della', 'des', 'di', 'do', 'du', 'for', 'in', 'la', 'le', 'les', 'of', 'on', 'the', 'to',
])

let ABBREVIATE_POLITY_CACHE = new Map<string, string>()
let MAX_SHORT_NAME_CACHE = 8192
let PRE_TITLE_DETERMINERS = new Set<string>(['a', 'an', 'the'])
let SHORTEN_POLITY_CACHE = new Map<string, string>()

let TRAILING_TRUNCATION_STRIP_TOKENS = new Set<string>([
  '&', 'a', 'al', 'am', 'an', 'and', 'at', 'bei', 'bin', 'by', 'da', 'das', 'de', 'del',
  'della', 'den', 'der', 'des', 'di', 'do', 'dos', 'du', 'el', 'et', 'for', 'from', 'ibn',
  'im', 'in', 'la', 'las', 'le', 'les', 'los', 'of', 'on', 'son', 'sur', 'the', 'to',
  'und', 'van', 'von', 'with', 'zu',
])


/**
 * Converts common American spellings encountered in upstream border tables to non-Oxford British English.
 *
 * @param {string} arg0_text
 *
 * @returns {string}
 */
function normaliseBritishSpelling (arg0_text: string): string {
  //Convert from parameters
  let s = arg0_text

  //Function body
  s = s.replace(/\bCivilization(s?)\b/g, 'Civilisation$1')
  s = s.replace(/\bcivilization(s?)\b/g, 'civilisation$1')
  s = s.replace(/\bOrganization(s?)\b/g, 'Organisation$1')
  s = s.replace(/\borganization(s?)\b/g, 'organisation$1')
  s = s.replace(/\bDefense\b/g, 'Defence')
  s = s.replace(/\bCenter\b/g, 'Centre')
  s = s.replace(/\bHarbor\b/g, 'Harbour')
  s = s.replace(/\bColor\b/g, 'Colour')

  //Return statement
  return s
}


/**
 * Shortens verbose formal historical polity names identically across Overlay Graphs and Atlas National Labels.
 * Strips formal titles (`County of`, `Duchy of`, `Empire`, `Kingdom`, `Sultanate`, `Caliphate`, etc.),
 * enforces British English spelling (`Civilisation`), and truncates with a full stop (`.`) rather than an ellipsis.
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
export function shortenPolityName (arg0_name: string): string {
  //Convert from parameters
  let raw = String(arg0_name || '').trim()

  //Guard clauses
  if (!raw)
    return 'Unknown'
  let cached = SHORTEN_POLITY_CACHE.get(raw)
  if (cached !== undefined)
    return cached

  //Declare local instance variables
  let full_brit = normaliseBritishSpelling(raw)
  let exact_full = SHORT_NAMES_DATA.exactOverrides[full_brit.toLowerCase()]
  if (exact_full) {
    if (SHORTEN_POLITY_CACHE.size >= MAX_SHORT_NAME_CACHE)
      SHORTEN_POLITY_CACHE.clear()
    SHORTEN_POLITY_CACHE.set(raw, exact_full)
    return exact_full
  }

  let cleaned = full_brit.replace(/\s*\([^)]*\)\s*$/, '').trim()
  let exact = SHORT_NAMES_DATA.exactOverrides[cleaned.toLowerCase()]
  if (exact) {
    if (SHORTEN_POLITY_CACHE.size >= MAX_SHORT_NAME_CACHE)
      SHORTEN_POLITY_CACHE.clear()
    SHORTEN_POLITY_CACHE.set(raw, exact)
    return exact
  }

  //Function body
  //Drop classified formal governmental/feudal/administrative title tokens along with any
  //immediately preceding determiner (`the Grand Duchy`) and immediately governed preposition
  //chain (`Kingdom of the ...`, `Duchy of ...`, `Administration in ...`) whilst preserving proper nouns.
  let raw_tokens = cleaned.split(/\s+/).filter(Boolean)
  let kept: string[] = []
  let prev_was_dropped = false
  for (let i = 0; i < raw_tokens.length; i++) {
    let tok = raw_tokens[i]
    let norm = tok.toLowerCase().replace(/^['"\u2018\u2019.,;:/-]+|['"\u2018\u2019.,;:/-]+$/g, '')
    if (!norm) {
      if (tok === '/' && kept.length > 0) {
        kept.push(tok)
        prev_was_dropped = false
      }
      continue
    }
    if (SHORT_NAMES_DATA.dropTokens.has(norm)) {
      for (let b = 0; b < 3 && kept.length > 0; b++) {
        let prev_tok = kept[kept.length - 1]
        let prev_norm = prev_tok.toLowerCase().replace(/^['"\u2018\u2019.,;:/-]+|['"\u2018\u2019.,;:/-]+$/g, '')
        if (!prev_norm || PRE_TITLE_DETERMINERS.has(prev_norm))
          kept.pop()
        else
          break
      }
      prev_was_dropped = true
      continue
    }
    if (prev_was_dropped && GOVERNED_DROP_PREPOSITIONS.has(norm))
      continue
    prev_was_dropped = false
    kept.push(tok)
  }

  //Trim orphaned boundary connectors (`of`, `the`, `and`, `in`, `de`, `la`, etc.) and dangling punctuation
  for (let iter = 0; iter < 8 && kept.length > 1; iter++) {
    let first_norm = kept[0].toLowerCase().replace(/^['"\u2018\u2019.,;:/-]+|['"\u2018\u2019.,;:/-]+$/g, '')
    if (!first_norm || SHORT_NAMES_DATA.connectorTokens.has(first_norm))
      kept.shift()
    else
      break
  }
  for (let iter = 0; iter < 8 && kept.length > 1; iter++) {
    let last_norm = kept[kept.length - 1].toLowerCase().replace(/^['"\u2018\u2019.,;:/-]+|['"\u2018\u2019.,;:/-]+$/g, '')
    if (!last_norm || SHORT_NAMES_DATA.connectorTokens.has(last_norm))
      kept.pop()
    else
      break
  }

  //Guard against stripping away the head noun and leaving only bare modifiers, connectors, directions, or numbers
  let isBareModifierOnly = (arg0_tokens: string[]): boolean => {
    if (arg0_tokens.length === 0)
      return true
    for (let i = 0; i < arg0_tokens.length; i++) {
      let n = arg0_tokens[i].toLowerCase().replace(/[^a-z0-9]/g, '')
      if (!n)
        continue
      if (!BARE_MODIFIER_TOKENS.has(n) && !SHORT_NAMES_DATA.connectorTokens.has(n) && !/^\d+$/.test(n))
        return false
    }
    return true
  }

  let s = (kept.length > 0 && !isBareModifierOnly(kept))
    ? kept.join(' ').replace(/[,;:\s/-]+$/, '').replace(/\s+,/g, ',').trim()
    : cleaned

  //Fallback regex pass for any unseen compound title phrasing not in token table
  if (s === cleaned) {
    for (let pass = 0; pass < 2; pass++) {
      let changed = false
      for (let i = 0; i < POLITY_PREFIX_PATTERNS.length; i++) {
        let next = s.replace(POLITY_PREFIX_PATTERNS[i], '').trim()
        if (next.length >= 3 && next !== s) {
          s = next
          changed = true
          break
        }
      }
      if (!changed)
        break
    }
    for (let pass = 0; pass < 2; pass++) {
      let changed = false
      for (let i = 0; i < POLITY_SUFFIX_PATTERNS.length; i++) {
        let next = s.replace(POLITY_SUFFIX_PATTERNS[i], '').trim()
        if (next.length >= 3 && next !== s) {
          s = next
          changed = true
          break
        }
      }
      if (!changed)
        break
    }
  }

  let post_exact = SHORT_NAMES_DATA.exactOverrides[s.toLowerCase()]
  if (post_exact)
    return post_exact

  //Compact ` and ` -> ` & ` before truncation when name exceeds budget
  if (s.length > 19)
    s = s.replace(/\s+and\s+/gi, ' & ')

  //Compact directional adjectives when name is still long (`Western Chalukyas` -> `W. Chalukyas`)
  if (s.length > 13) {
    s = s
      .replace(/^Eastern\s+/i, 'E. ')
      .replace(/^Western\s+/i, 'W. ')
      .replace(/^Northern\s+/i, 'N. ')
      .replace(/^Southern\s+/i, 'S. ')
      .replace(/^Central\s+/i, 'C. ')
      .replace(/^Upper\s+/i, 'U. ')
      .replace(/^Lower\s+/i, 'L. ')
      .replace(/^Greater\s+/i, 'Gr. ')
  }

  //Truncate cleanly without ever leaving dangling prepositions, articles, conjunctions, or 1–2 char stubs
  if (s.length > 19) {
    let raw_cut = s.slice(0, 18)
    let sliced_mid_word = (
      s.length > 18 &&
      /[A-Za-z0-9À-ÖØ-öø-ÿ]/.test(s[18]) &&
      /[A-Za-z0-9À-ÖØ-öø-ÿ]/.test(raw_cut[raw_cut.length - 1] || '')
    )
    let cut = raw_cut.replace(/[\s.,;:/-]+$/, '')
    if (cut.length < raw_cut.length)
      sliced_mid_word = false

    let parts = cut.split(/\s+/).filter(Boolean)
    for (let iter = 0; iter < 6 && parts.length > 1; iter++) {
      let last = parts[parts.length - 1]
      let last_clean = last.replace(/^['"\u2018\u2019.,;:/-]+|['"\u2018\u2019.,;:/-]+$/g, '')
      let last_lower = last_clean.toLowerCase()
      let is_short_mid_stub = sliced_mid_word && last_clean.length <= 2
      if (!last_clean || TRAILING_TRUNCATION_STRIP_TOKENS.has(last_lower) || is_short_mid_stub) {
        parts.pop()
        sliced_mid_word = false
      } else {
        break
      }
    }

    let prefix = parts.join(' ').replace(/[\s,;:/-]+$/, '')
    if (prefix)
      s = (sliced_mid_word && !prefix.endsWith('.')) ? `${prefix}.` : prefix
    else
      s = s.slice(0, 17).replace(/[\s.,;:-]+$/, '') + '.'
  }

  let result = s || raw
  if (SHORTEN_POLITY_CACHE.size >= MAX_SHORT_NAME_CACHE)
    SHORTEN_POLITY_CACHE.clear()
  SHORTEN_POLITY_CACHE.set(raw, result)

  //Return statement
  return result
}


/**
 * Produces a compact abbreviation strictly <= 5 characters for secondary acapital/exclave map labels.
 * Uses genuine acronyms (`UK`, `US`, `USSR`, `HRE`) without trailing dots, and abbreviated names
 * (`Fr.`, `De.`, `Es.`) with a trailing dot.
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
export function abbreviatePolityName (arg0_name: string): string {
  //Convert from parameters
  let raw = String(arg0_name || '').trim()

  //Guard clauses
  if (!raw)
    return ''
  let cached = ABBREVIATE_POLITY_CACHE.get(raw)
  if (cached !== undefined)
    return cached

  //Declare local instance variables
  let cleaned = normaliseBritishSpelling(raw.replace(/\s*\([^)]*\)\s*$/, '').trim())
  let lower_clean = cleaned.toLowerCase()
  let short_name = shortenPolityName(cleaned)
  let lower_short = short_name.toLowerCase()
  let out = ''

  //Function body
  if (ABBREVIATION_MAP[lower_clean]) {
    out = ABBREVIATION_MAP[lower_clean]
  } else if (ABBREVIATION_MAP[lower_short]) {
    out = ABBREVIATION_MAP[lower_short]
  } else if (short_name.length <= 5 && !short_name.endsWith('.')) {
    //If already <= 5 chars cleanly (e.g. UK, USA, Ming, Qing, Rome, Mali, Inca, Siam), use verbatim
    out = short_name === 'USA' ? 'US' : short_name
  } else {
    //Multi-word names: build uppercase acronym up to 4 chars if >= 2 meaningful words
    let words = short_name
      .replace(/[….,]/g, ' ')
      .split(/[\s-]+/)
      .filter((arg0_w) => arg0_w.length > 0 && !/^(of|the|and|de|la|el|al|du|des)$/i.test(arg0_w))

    if (words.length >= 2) {
      let initials = words.slice(0, 4).map((arg0_w) => arg0_w[0].toUpperCase()).join('')
      if (initials.length >= 2 && initials.length <= 5)
        out = initials
    }
    if (!out) {
      //Single-word fallback: first 3 letters + trailing dot (strictly <= 5 chars)
      let base_word = (words[0] || short_name).replace(/[^A-Za-zÀ-ÖØ-öø-ÿ]/g, '')
      out = base_word.length <= 4 ? `${base_word}.` : `${base_word.slice(0, 3)}.`
    }
  }

  if (ABBREVIATE_POLITY_CACHE.size >= MAX_SHORT_NAME_CACHE)
    ABBREVIATE_POLITY_CACHE.clear()
  ABBREVIATE_POLITY_CACHE.set(raw, out)

  //Return statement
  return out
}


/**
 * Checks whether a historical polity's core name matches a settlement's primary, historic, or
 * alternative names (diacriticless, case-insensitive, including canonical endonym/exonym pairs
 * and Levenshtein spelling variants on the primary displayed name such as `Dublin`/`Dyflin`,
 * `Venice`/`Venezia`, `Pate`/`Pate`).
 *
 * @param {string} arg0_polity_name
 * @param {string} arg1_city_short_name
 * @param {unknown[]} [arg2_alt_names]
 *
 * @returns {boolean}
 */
export function isCityStateCapitalNameMatch (
  arg0_polity_name: string,
  arg1_city_short_name: string,
  arg2_alt_names?: unknown[]
): boolean {
  //Convert from parameters
  let alt_names = arg2_alt_names
  let city_name = String(arg1_city_short_name || '').trim()
  let polity_name = String(arg0_polity_name || '').trim()

  //Guard clauses
  if (!polity_name || !city_name)
    return false

  //Declare local instance variables
  let alt_variants = alt_names ? collectSettlementNameVariants(alt_names) : []
  let nation_candidates: string[] = []
  let primary_variants = collectSettlementNameVariants([city_name])
  let seen_nations = new Set<string>()
  let short_nation = shortenPolityName(polity_name)

  let pushNation = (arg0_raw: string) => {
    let norm = normaliseForComparison(arg0_raw)
    if (norm && !seen_nations.has(norm)) {
      seen_nations.add(norm)
      nation_candidates.push(norm)
    }
  }

  //Function body
  pushNation(short_nation)
  let abbrev = abbreviatePolityName(polity_name)
  if (abbrev && !abbrev.endsWith('.'))
    pushNation(abbrev)
  //When exactOverrides shortened a polity to an abbreviation like `Lux.`, also test the title-stripped noun
  if (short_nation.endsWith('.')) {
    let stripped = normaliseBritishSpelling(polity_name.replace(/\s*\([^)]*\)\s*$/, '').trim())
    for (let i = 0; i < POLITY_PREFIX_PATTERNS.length; i++) {
      let next = stripped.replace(POLITY_PREFIX_PATTERNS[i], '').trim()
      if (next.length >= 3 && next !== stripped) {
        stripped = next
        break
      }
    }
    for (let i = 0; i < POLITY_SUFFIX_PATTERNS.length; i++) {
      let next = stripped.replace(POLITY_SUFFIX_PATTERNS[i], '').trim()
      if (next.length >= 3 && next !== stripped) {
        stripped = next
        break
      }
    }
    pushNation(stripped)
  }

  for (let i = 0; i < nation_candidates.length; i++) {
    let norm_nation = nation_candidates[i]
    for (let x = 0; x < primary_variants.length; x++) {
      if (isFuzzySameSettlementName(norm_nation, primary_variants[x]))
        return true
    }
    for (let x = 0; x < alt_variants.length; x++) {
      if (isExactOrCanonicalSettlementMatch(norm_nation, alt_variants[x]))
        return true
    }
  }

  //Return statement
  return false
}


/**
 * Formats a capital city label when Atlas National Labels are enabled alongside Settlements.
 * - Standard capital: `(France) Paris`
 * - City-state where shortened nation name matches the settlement's current, historic, or alternative
 *   names (diacriticless, case-insensitive, including Levenshtein spelling variants such as
 *   `(Dublin) Dyflin` -> `(Dublin)` or `(Sijilmassa) Sijilmasa` -> `(Sijilmassa)`): `(Venice)`.
 *
 * @param {string} arg0_polity_name
 * @param {string} arg1_city_short_name
 * @param {unknown[]} [arg2_alt_names]
 *
 * @returns {string}
 */
export function formatCapitalNationalLabel (
  arg0_polity_name: string,
  arg1_city_short_name: string,
  arg2_alt_names?: unknown[]
): string {
  //Convert from parameters
  let alt_names = arg2_alt_names
  let city_name = String(arg1_city_short_name || '').trim()
  let polity_name = String(arg0_polity_name || '').trim()

  //Guard clauses
  if (!polity_name)
    return city_name

  //Declare local instance variables
  let short_nation = shortenPolityName(polity_name)

  //Function body
  if (!city_name)
    return `(${short_nation})`

  if (isCityStateCapitalNameMatch(polity_name, city_name, alt_names))
    return `(${short_nation})`

  //Return statement
  return `(${short_nation}) ${city_name}`
}


/**
 * Formats a capital city label when Prefixed National Labels are enabled, prefixing the capital
 * with its <=5-character abbreviated polity name (e.g. `(Ghana) Koumbi Saleh`, `(Pr.) Berlin`)
 * whilst deduplicating city-states cleanly (e.g. `(Pate)`, not `(Pate) Pate`).
 *
 * @param {string} arg0_polity_name
 * @param {string} arg1_city_short_name
 * @param {unknown[]} [arg2_alt_names]
 *
 * @returns {string}
 */
export function formatPrefixedCapitalNationalLabel (
  arg0_polity_name: string,
  arg1_city_short_name: string,
  arg2_alt_names?: unknown[]
): string {
  //Convert from parameters
  let alt_names = arg2_alt_names
  let city_name = String(arg1_city_short_name || '').trim()
  let polity_name = String(arg0_polity_name || '').trim()

  //Guard clauses
  if (!polity_name)
    return city_name

  //Declare local instance variables
  let abbrev = abbreviatePolityName(polity_name)
  let short_nation = shortenPolityName(polity_name)

  //Function body
  if (!city_name)
    return abbrev ? `(${abbrev})` : `(${short_nation})`

  if (isCityStateCapitalNameMatch(polity_name, city_name, alt_names)) {
    let dedup = short_nation.endsWith('.') ? city_name : short_nation
    return `(${dedup})`
  }

  let prefix = abbrev || short_nation

  //Return statement
  return `(${prefix}) ${city_name}`
}


/**
 * Resolves a year-appropriate indigenous/culture native name from `common/layers/polity_short_names.json5`
 * (`nativeNameOverrides`). Returns `null` if an override explicitly suppresses the label for `arg1_year`,
 * or the canonical replacement / original string otherwise.
 *
 * @param {string} arg0_name
 * @param {number} arg1_year
 *
 * @returns {string | null}
 */
export function resolveNativeNameForYear (arg0_name: string, arg1_year: number): string | null {
  //Convert from parameters
  let raw_name = String(arg0_name || '').trim()
  let yr = arg1_year

  //Guard clauses
  if (!raw_name)
    return null

  //Declare local instance variables
  let key = raw_name.toLowerCase()
  let entry = NATIVE_NAME_OVERRIDES[key]

  //Function body
  if (entry === undefined)
    return raw_name
  if (typeof entry === 'string')
    return entry

  for (let i = 0; i < entry.length; i++) {
    let slice = entry[i]
    if (yr >= slice[0] && yr <= slice[1])
      return slice[2]
  }

  //Clamp to nearest chronological slice when year sits immediately outside slice bounds
  if (entry.length > 0) {
    if (yr < entry[0][0])
      return entry[0][2]
    return entry[entry.length - 1][2]
  }

  //Return statement
  return raw_name
}


/**
 * Formats a secondary non-displacing national label (acapital polities & exclaves) wrapped in
 * round brackets, strictly <= 5 characters inside the brackets (e.g. `(UK)`, `(US)`, `(Fr.)`, `(De.)`).
 *
 * @param {string} arg0_polity_name
 *
 * @returns {string}
 */
export function formatSecondaryNationalLabel (arg0_polity_name: string): string {
  //Convert from parameters
  let abbrev = abbreviatePolityName(arg0_polity_name)

  //Guard clauses
  if (!abbrev)
    return ''

  //Return statement
  return `(${abbrev})`
}
