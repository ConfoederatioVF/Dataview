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

export let POLITY_EXACT_SHORT_NAMES: Record<string, string> = {
  'abbasid caliphate': 'Abbasids',
  'achaemenid empire': 'Achaemenids',
  'albanian people\'s republic': 'Albania',
  'argentine republic': 'Argentina',
  'australian commonwealth': 'Australia',
  'austrian empire': 'Austria',
  'austro-hungarian empire': 'Austria-Hungary',
  'austro-hungarian monarchy': 'Austria-Hungary',
  'ayyubid sultanate': 'Ayyubids',
  'aztec empire': 'Aztecs',
  'british empire': 'Britain',
  'british india': 'British India',
  'british raj': 'British Raj',
  'bulgarian people\'s republic': 'Bulgaria',
  'buyid confederation': 'Buyids',
  'buyid dynasty': 'Buyids',
  'buyid emirate': 'Buyids',
  'byzantine empire': 'Byzantium',
  'caliphate of cordoba': 'Córdoba',
  'caliphate of córdoba': 'Córdoba',
  'chinese people\'s republic': 'China',
  'commonwealth of australia': 'Australia',
  'dominion of canada': 'Canada',
  'dutch east indies': 'Dutch E. Indies',
  'dutch republic': 'Netherlands',
  'eastern roman empire': 'Byzantium',
  'empire of brazil': 'Brazil',
  'empire of great qing': 'Qing',
  'empire of japan': 'Japan',
  'empire of mali': 'Mali',
  'empire of the great ming': 'Ming',
  'ethiopian empire': 'Ethiopia',
  'fatimid caliphate': 'Fatimids',
  'federal republic of germany': 'Germany',
  'federative republic of brazil': 'Brazil',
  'first french empire': 'France',
  'first spanish republic': 'Spain',
  'french empire': 'France',
  'french fifth republic': 'France',
  'french fourth republic': 'France',
  'french republic': 'France',
  'french second empire': 'France',
  'french third republic': 'France',
  'german democratic republic': 'E. Germany',
  'german empire': 'Germany',
  'german federal republic': 'W. Germany',
  'german reich': 'Germany',
  'ghana empire': 'Ghana',
  'ghaznavid empire': 'Ghaznavids',
  'ghaznavid sultanate': 'Ghaznavids',
  'great britain': 'Britain',
  'great jin': 'Jin',
  'great joseon': 'Joseon',
  'great liao': 'Liao',
  'great ming': 'Ming',
  'great qing': 'Qing',
  'great seljuk empire': 'Seljuks',
  'great song': 'Song',
  'great yuan': 'Yuan',
  'holy roman empire': 'HRE',
  'hungarian people\'s republic': 'Hungary',
  'hyderabad state': 'Hyderabad',
  'inca empire': 'Inca',
  'islamic republic of iran': 'Iran',
  'islamic republic of pakistan': 'Pakistan',
  'italian republic': 'Italy',
  'italy/sardinia': 'Italy',
  'kanem-bornu empire': 'Kanem-Bornu',
  'khedivate of egypt': 'Egypt',
  'khmer empire': 'Khmer',
  'kingdom of belgium': 'Belgium',
  'kingdom of denmark': 'Denmark',
  'kingdom of england': 'England',
  'kingdom of france': 'France',
  'kingdom of great britain': 'Britain',
  'kingdom of greece': 'Greece',
  'kingdom of italy': 'Italy',
  'kingdom of joseon': 'Joseon',
  'kingdom of morocco': 'Morocco',
  'kingdom of norway': 'Norway',
  'kingdom of prussia': 'Prussia',
  'kingdom of saudi arabia': 'Saudi Arabia',
  'kingdom of spain': 'Spain',
  'kingdom of sweden': 'Sweden',
  'kingdom of thailand': 'Thailand',
  'kingdom of the netherlands': 'Netherlands',
  'majapahit empire': 'Majapahit',
  'mali empire': 'Mali',
  'mamluk sultanate': 'Mamluks',
  'ming dynasty': 'Ming',
  'minoan civilisation': 'Minoan Civilisation',
  'minoan civilization': 'Minoan Civilisation',
  'mongol empire': 'Mongols',
  'mongolian people\'s republic': 'Mongolia',
  'most serene republic of venice': 'Venice',
  'mughal empire': 'Mughals',
  'netherlands east indies': 'Dutch E. Indies',
  'northern song': 'N. Song',
  'northern yuan': 'N. Yuan',
  'ottoman empire': 'Ottomans',
  'parthian empire': 'Parthia',
  "people's republic of china": 'China',
  'persian empire': 'Persia',
  'poland and grand duchy of lithuania': 'Poland-Lith.',
  "polish people's republic": 'Poland',
  'polish-lithuanian commonwealth': 'Poland-Lith.',
  'portuguese empire': 'Portugal',
  'ptolemaic egypt': 'Ptolemies',
  'ptolemaic kingdom': 'Ptolemies',
  'qing dynasty': 'Qing',
  'rashidun caliphate': 'Rashidun',
  'republic of china': 'China (ROC)',
  'republic of france': 'France',
  'republic of india': 'India',
  'republic of indonesia': 'Indonesia',
  'republic of korea': 'S. Korea',
  'republic of poland': 'Poland',
  'republic of south africa': 'South Africa',
  'republic of the united states of brazil': 'Brazil',
  'republic of the united states of indonesia': 'Indonesia',
  'republic of turkey': 'Turkey',
  'republic of türkiye': 'Turkey',
  'republic of venice': 'Venice',
  'roman empire': 'Rome',
  'romanian people\'s republic': 'Romania',
  'russian empire': 'Russia',
  'russian federation': 'Russia',
  'russian soviet federative socialist republic': 'RSFSR',
  'safavid empire': 'Safavids',
  'safavid iran': 'Safavids',
  'samanid empire': 'Samanids',
  'sasanian empire': 'Sasanians',
  'sassanian empire': 'Sasanians',
  'sassanid empire': 'Sasanians',
  'second french empire': 'France',
  'seleucid empire': 'Seleucids',
  'seljuk empire': 'Seljuks',
  'socialist federal republic of yugoslavia': 'Yugoslavia',
  'song dynasty': 'Song',
  'songhai empire': 'Songhai',
  'southern song': 'S. Song',
  'soviet union': 'USSR',
  'spanish empire': 'Spain',
  'spanish republic': 'Spain',
  'spanish state': 'Spain',
  'srivijaya empire': 'Srivijaya',
  'state of japan': 'Japan',
  'sublime ottoman state': 'Ottomans',
  'tang dynasty': 'Tang',
  'timurid empire': 'Timurids',
  'toltec empire': 'Toltecs',
  'umayyad caliphate': 'Umayyads',
  'union of burma': 'Burma',
  'union of soviet socialist republics': 'USSR',
  'united arab republic': 'UAR',
  'united kingdom': 'UK',
  'united kingdom of great britain and ireland': 'UK',
  'united kingdom of great britain and northern ireland': 'UK',
  'united kingdom of sweden and norway': 'Sweden-Norway',
  'united kingdoms of sweden and norway': 'Sweden-Norway',
  'united mexican states': 'Mexico',
  'united states': 'USA',
  'united states of america': 'USA',
  'united states of brazil': 'Brazil',
  'united states of indonesia': 'Indonesia',
  'vijayanagara empire': 'Vijayanagara',
  'weimar republic': 'Germany',
  'west germany': 'W. Germany',
  'western roman empire': 'W. Rome',
}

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
  ['ghana', 'ghanah', 'kumbi saleh'],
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
 * Normalises a name for accent- and case-insensitive city-state equality checks.
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
function normaliseForComparison (arg0_name: string): string {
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

  //Declare local instance variables
  let cleaned = normaliseBritishSpelling(raw.replace(/\s*\([^)]*\)\s*$/, '').trim())
  let exact = POLITY_EXACT_SHORT_NAMES[cleaned.toLowerCase()]
  let s = cleaned

  //Function body
  if (exact)
    return exact

  //Strip formal leading titles (up to two passes for nested titles like `First French Republic of ...`)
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

  let post_prefix_exact = POLITY_EXACT_SHORT_NAMES[s.toLowerCase()]
  if (post_prefix_exact)
    return post_prefix_exact

  //Strip formal trailing titles (`Empire`, `Kingdom`, `Sultanate`, `Caliphate`, `State`, `Dynasty`, etc.)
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

  let post_suffix_exact = POLITY_EXACT_SHORT_NAMES[s.toLowerCase()]
  if (post_suffix_exact)
    return post_suffix_exact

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

  //Truncate with a space-saving full stop `.` (never ellipsis `…`) whilst preserving 19-char names like `Minoan Civilisation`
  if (s.length > 19) {
    let prefix = s.slice(0, 17).replace(/[\s.,;:-]+$/, '')
    s = prefix ? `${prefix}.` : s.slice(0, 18)
  }

  //Return statement
  return s || raw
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

  //Declare local instance variables
  let cleaned = normaliseBritishSpelling(raw.replace(/\s*\([^)]*\)\s*$/, '').trim())
  let lower_clean = cleaned.toLowerCase()
  let short_name = shortenPolityName(cleaned)
  let lower_short = short_name.toLowerCase()

  //Function body
  if (ABBREVIATION_MAP[lower_clean])
    return ABBREVIATION_MAP[lower_clean]
  if (ABBREVIATION_MAP[lower_short])
    return ABBREVIATION_MAP[lower_short]

  //If already <= 5 chars cleanly (e.g. UK, USA, Ming, Qing, Rome, Mali, Inca, Siam), use verbatim
  if (short_name.length <= 5 && !short_name.endsWith('.')) {
    if (short_name === 'USA')
      return 'US'
    return short_name
  }

  //Multi-word names: build uppercase acronym up to 4 chars if >= 2 meaningful words
  let words = short_name
    .replace(/[….,]/g, ' ')
    .split(/[\s-]+/)
    .filter((arg0_w) => arg0_w.length > 0 && !/^(of|the|and|de|la|el|al|du|des)$/i.test(arg0_w))

  if (words.length >= 2) {
    let initials = words.slice(0, 4).map((arg0_w) => arg0_w[0].toUpperCase()).join('')
    if (initials.length >= 2 && initials.length <= 5)
      return initials
  }

  //Single-word fallback: first 3 letters + trailing dot (strictly <= 5 chars)
  let base_word = (words[0] || short_name).replace(/[^A-Za-zÀ-ÖØ-öø-ÿ]/g, '')
  if (base_word.length <= 4)
    return `${base_word}.`

  //Return statement
  return `${base_word.slice(0, 3)}.`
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
  let m = a.length
  let n = b.length
  let prev = new Int32Array(n + 1)
  let curr = new Int32Array(n + 1)

  //Function body
  for (let j = 0; j <= n; j++)
    prev[j] = j

  for (let i = 1; i <= m; i++) {
    curr[0] = i
    let ai = a.charCodeAt(i - 1)
    for (let j = 1; j <= n; j++) {
      let cost = ai === b.charCodeAt(j - 1) ? 0 : 1
      let del = prev[j] + 1
      let ins = curr[j - 1] + 1
      let sub = prev[j - 1] + cost
      curr[j] = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub)
    }
    let tmp = prev
    prev = curr
    curr = tmp
  }

  //Return statement
  return prev[n]
}


/**
 * Strips leading Arabic/Romance definite articles (`al `, `el `) for city-state comparison.
 *
 * @param {string} arg0_norm
 *
 * @returns {string}
 */
function stripLeadingArticle (arg0_norm: string): string {
  return arg0_norm.replace(/^(al|el|la|le|les|los|las)\s+/i, '').trim()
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
function isFuzzySameSettlementName (arg0_norm_nation: string, arg1_norm_city: string): boolean {
  //Convert from parameters
  let raw_a = arg0_norm_nation
  let raw_b = arg1_norm_city

  //Guard clauses
  if (!raw_a || !raw_b)
    return false
  if (raw_a === raw_b)
    return true

  //Function body
  let a = stripLeadingArticle(raw_a)
  let b = stripLeadingArticle(raw_b)
  if (!a || !b)
    return false
  if (a === b)
    return true

  let canon_a = CITY_STATE_CANONICAL_MAP.get(a) || a
  let canon_b = CITY_STATE_CANONICAL_MAP.get(b) || b
  if (canon_a === canon_b)
    return true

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
 * Extracts individual clean diacriticless candidate names from primary, historic, and alternative settlement name fields.
 *
 * @param {string} arg0_city_short_name
 * @param {unknown[]} [arg1_alt_sources]
 *
 * @returns {string[]}
 */
function collectSettlementNameVariants (
  arg0_city_short_name: string,
  arg1_alt_sources?: unknown[]
): string[] {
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
  addRaw(arg0_city_short_name)
  if (arg1_alt_sources) {
    for (let i = 0; i < arg1_alt_sources.length; i++)
      addRaw(arg1_alt_sources[i])
  }

  //Return statement
  return out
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
  let norm_nation = normaliseForComparison(short_nation)

  //Function body
  if (!city_name)
    return `(${short_nation})`

  if (norm_nation.length > 0) {
    let variants = collectSettlementNameVariants(city_name, alt_names)
    for (let i = 0; i < variants.length; i++) {
      if (isFuzzySameSettlementName(norm_nation, variants[i]))
        return `(${short_nation})`
    }
  }

  //Return statement
  return `(${short_nation}) ${city_name}`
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
