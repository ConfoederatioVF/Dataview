/**
 * City-state name normalisation, canonical endonym/exonym equivalence tables, and
 * fuzzy settlement comparison helpers used to deduplicate capital-prefixed and
 * standalone Atlas National Labels (e.g. `(Pate)`, `(Venice)`, `(Dublin)`, `(Sijilmassa)`).
 *
 * Primary displayed settlement names allow length-scaled Levenshtein matching to catch
 * transliteration variants (`Baraawe`/`Barawa`, `Sijilmasa`/`Sijilmassa`), whereas secondary
 * `other_names`/`historical_names` aliases use strict exact and canonical-group matching to
 * prevent false positives on twin-town/district aliases (such as `El-Ghaba` vs `Ghana`).
 *
 * @module core/framework/atlas/polity_city_state_match
 */

//Canonical endonym/exonym city-state pairs so e.g. `(Venice) Venezia` deduplicates cleanly to `(Venice)`
let CITY_STATE_EQUIVALENT_GROUPS: string[][] = [
  ['venice', 'venezia'],
  ['genoa', 'genova'],
  ['florence', 'firenze'],
  ['milan', 'milano'],
  ['naples', 'napoli'],
  ['rome', 'roma'],
  ['athens', 'athina'],
  ['cologne', 'koln'],
  ['nuremberg', 'nurnberg'],
  ['munich', 'munchen'],
  ['vienna', 'wien'],
  ['prague', 'praha'],
  ['warsaw', 'warszawa'],
  ['krakow', 'cracow'],
  ['danzig', 'gdansk'],
  ['lisbon', 'lisboa'],
  ['seville', 'sevilla'],
  ['cordoba', 'qurtubah'],
  ['mainz', 'mayence'],
  ['geneva', 'geneve'],
  ['basel', 'basle'],
  ['ragusa', 'dubrovnik'],
  ['syracuse', 'siracusa'],
  ['carthage', 'qart hadasht'],
  ['tyre', 'sur'],
  ['pagan', 'bagan'],
  ['bago', 'pegu'],
  ['malacca', 'melaka'],
  ['singapore', 'singapura'],
  ['fez', 'fas'],
  ['ghana', 'ghanah'],
  ['kilwa', 'kilwa kisiwani'],
  ['cuzco', 'qusqu', 'cusco'],
  ['maynila', 'manila'],
  ['mantua', 'mantova'],
  ['padua', 'padova'],
  ['turin', 'torino'],
  ['brussels', 'bruxelles'],
  ['antwerp', 'antwerpen'],
  ['ghent', 'gent'],
  ['bruges', 'brugge'],
  ['copenhagen', 'kobenhavn'],
]

let CITY_STATE_CANONICAL_MAP: Map<string, string> = (() => {
  let m = new Map<string, string>()
  for (let i = 0; i < CITY_STATE_EQUIVALENT_GROUPS.length; i++) {
    let grp = CITY_STATE_EQUIVALENT_GROUPS[i]
    let canon = grp[0]
    for (let x = 0; x < grp.length; x++)
      m.set(grp[x], canon)
  }
  return m
})()


/**
 * Extracts individual clean diacriticless candidate names from primary, historic, or alternative settlement name fields.
 *
 * @param {unknown[]} arg0_sources
 *
 * @returns {string[]}
 */
export function collectSettlementNameVariants (arg0_sources: unknown[]): string[] {
  //Convert from parameters
  let sources = arg0_sources

  //Declare local instance variables
  let out: string[] = []
  let seen = new Set<string>()

  let addRaw = (arg0_val: unknown) => {
    if (!arg0_val)
      return
    if (Array.isArray(arg0_val)) {
      for (let i = 0; i < arg0_val.length; i++)
        addRaw(arg0_val[i])
      return
    }
    if (typeof arg0_val === 'object' && typeof (arg0_val as any).name === 'string') {
      addRaw((arg0_val as any).name)
      return
    }
    if (typeof arg0_val !== 'string')
      return

    let parts = arg0_val.split(/[;,/|]/g)
    for (let i = 0; i < parts.length; i++) {
      let piece = parts[i].trim()
      if (!piece)
        continue
      //Also test both outer name and parenthetical alias if formatted like `Dyflin (Dublin)`
      let paren_match = piece.match(/^([^(]+)\(([^)]+)\)/)
      if (paren_match) {
        let outer_n = normaliseForComparison(paren_match[1])
        let inner_n = normaliseForComparison(paren_match[2])
        if (outer_n && !seen.has(outer_n)) {
          seen.add(outer_n)
          out.push(outer_n)
        }
        if (inner_n && !seen.has(inner_n)) {
          seen.add(inner_n)
          out.push(inner_n)
        }
      } else {
        let n = normaliseForComparison(piece)
        if (n && !seen.has(n)) {
          seen.add(n)
          out.push(n)
        }
      }
    }
  }

  //Function body
  for (let i = 0; i < sources.length; i++)
    addRaw(sources[i])

  //Return statement
  return out
}


/**
 * Checks whether two diacriticless, lowercased names match exactly (with optional leading
 * definite article stripped) or map to the same canonical endonym/exonym city-state pair.
 * Used for secondary alias lists (`other_names`, `historical_names`) to avoid edit-distance false positives.
 *
 * @param {string} arg0_norm_nation
 * @param {string} arg1_norm_city
 *
 * @returns {boolean}
 */
export function isExactOrCanonicalSettlementMatch (arg0_norm_nation: string, arg1_norm_city: string): boolean {
  //Convert from parameters
  let raw_a = arg0_norm_nation
  let raw_b = arg1_norm_city

  //Guard clauses
  if (!raw_a || !raw_b)
    return false
  if (raw_a === raw_b)
    return true

  //Declare local instance variables
  let a = stripLeadingArticle(raw_a)
  let b = stripLeadingArticle(raw_b)

  //Function body
  if (!a || !b)
    return false
  if (a === b)
    return true

  let canon_a = CITY_STATE_CANONICAL_MAP.get(a) || a
  let canon_b = CITY_STATE_CANONICAL_MAP.get(b) || b

  //Return statement
  return canon_a === canon_b
}


/**
 * Checks whether two diacriticless, lowercased names represent the same settlement/city-state
 * via exact match, canonical endonym/exonym map, or length-scaled Levenshtein edit distance.
 *
 * @param {string} arg0_norm_nation
 * @param {string} arg1_norm_city
 *
 * @returns {boolean}
 */
export function isFuzzySameSettlementName (arg0_norm_nation: string, arg1_norm_city: string): boolean {
  //Convert from parameters
  let raw_a = arg0_norm_nation
  let raw_b = arg1_norm_city

  //Guard clauses
  if (isExactOrCanonicalSettlementMatch(raw_a, raw_b))
    return true

  //Declare local instance variables
  let a = stripLeadingArticle(raw_a)
  let b = stripLeadingArticle(raw_b)

  //Function body
  if (!a || !b)
    return false

  //Length-scaled Levenshtein check (catches spelling/transliteration variants like Sijilmassa/Sijilmasa,
  //Dublin/Dyflin, Malacca/Melaka, Ghana/Ghanah, Genoa/Genova without false positives on short distinct words)
  let max_len = Math.max(a.length, b.length)
  let min_len = Math.min(a.length, b.length)
  if (min_len < 4 || max_len - min_len > 2)
    return false

  let max_dist = max_len <= 5
    ? 1
    : (max_len <= 9 ? 2 : Math.min(3, Math.floor(max_len*0.25)))
  let dist = levenshteinDistance(a, b)
  if (dist <= max_dist) {
    //For 5–6 character names with edit distance 2 (e.g. Dublin/Dyflin), require matching first & last consonants
    if (max_len <= 6 && dist === 2 && (a[0] !== b[0] || a[a.length - 1] !== b[b.length - 1]))
      return false
    return true
  }

  //Return statement
  return false
}


/**
 * Computes Levenshtein edit distance between two normalised strings in O(m*n) time and O(n) space.
 *
 * @param {string} arg0_a
 * @param {string} arg1_b
 *
 * @returns {number}
 */
function levenshteinDistance (arg0_a: string, arg1_b: string): number {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b

  //Guard clauses
  if (a === b)
    return 0
  if (a.length === 0)
    return b.length
  if (b.length === 0)
    return a.length

  //Declare local instance variables
  let curr = new Int32Array(b.length + 1)
  let m = a.length
  let n = b.length
  let prev = new Int32Array(b.length + 1)

  //Function body
  for (let x = 0; x <= n; x++)
    prev[x] = x

  for (let i = 1; i <= m; i++) {
    curr[0] = i
    let ai = a.charCodeAt(i - 1)
    for (let x = 1; x <= n; x++) {
      let cost = ai === b.charCodeAt(x - 1) ? 0 : 1
      let del = prev[x] + 1
      let ins = curr[x - 1] + 1
      let sub = prev[x - 1] + cost
      curr[x] = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub)
    }
    let tmp = prev
    prev = curr
    curr = tmp
  }

  //Return statement
  return prev[n]
}


/**
 * Normalises a name for accent- and case-insensitive city-state equality checks.
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
export function normaliseForComparison (arg0_name: string): string {
  //Convert from parameters
  let raw = String(arg0_name || '')

  //Return statement
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}


/**
 * Strips leading Arabic/Romance definite articles (`al `, `el `) for city-state comparison.
 *
 * @param {string} arg0_norm
 *
 * @returns {string}
 */
function stripLeadingArticle (arg0_norm: string): string {
  //Convert from parameters
  let norm = arg0_norm

  //Return statement
  return norm.replace(/^(al|el|la|le|les|los|las)\s+/i, '').trim()
}
