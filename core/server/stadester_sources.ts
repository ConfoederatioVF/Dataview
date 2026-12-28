import fs from 'fs'
import path from 'path'
import { DEFAULT_STADESTER_SCALING_CONFIG, getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import { FilepathDefines } from './filepath_defines.ts'
import { getDefaultStadesterDatasetId } from './stadester_config_loader.ts'
import { resolveDatasetSourceFiles } from './stadester_loader.ts'

let LEGACY_CANONICAL_CITATIONS: Record<string, string> = {
  buringh: 'Buringh, Eltjo. "The Population of European Cities from 700 to 2000." *Research Data Journal for the Humanities and Social Sciences*, vol. 6, no. 1, 2021, pp. 1–18, [doi:10.1163/24523666-06010003](https://doi.org/10.1163/24523666-06010003).',
  chandler: 'Chandler, Tertius. *Four Thousand Years of Urban Growth: An Historical Census*. St. David\'s University Press, 1987, [archive.org/details/fourthousandyear0000chan](https://archive.org/details/fourthousandyear0000chan).',
  chandler_modelski: 'Chandler, Tertius. *Four Thousand Years of Urban Growth: An Historical Census*. St. David\'s University Press, 1987, [archive.org/details/fourthousandyear0000chan](https://archive.org/details/fourthousandyear0000chan); Modelski, George. *World Cities: –3000 to 2000*. Faros 2000, 2003, [lccn.loc.gov/2003094994](https://lccn.loc.gov/2003094994).',
  devries: 'de Vries, Jan. *European Urbanization, 1500–1800*. Methuen, 1984, [archive.org/details/europeanurbaniza0000devr](https://archive.org/details/europeanurbaniza0000devr).',
  geonames: 'GeoNames. *GeoNames Geographical Database*. GeoNames, 2025, [geonames.org/](https://www.geonames.org/).',
  ghs_pop: 'Schiavina, Marcello, et al. *GHS-POP R2023A – GHS Population Grid Multitemporal (1975–2030)*. European Commission, Joint Research Centre (JRC), 2023, [doi:10.2905/2FF68A52-5B5B-4A22-8F40-C41DA8332CFE](https://doi.org/10.2905/2FF68A52-5B5B-4A22-8F40-C41DA8332CFE).',
  ghsl: 'Marí Rivero, Inés, et al. *GHS-UCDB R2024A – GHS Urban Centre Database 2025*. European Commission, Joint Research Centre (JRC), 2024, [doi:10.2905/1a338be6-7eaf-480c-9664-3a8ade88cbcd](https://doi.org/10.2905/1a338be6-7eaf-480c-9664-3a8ade88cbcd).',
  hanson_2016: 'Hanson, J. W. *Cities Database, Version 1.0*. Oxford Roman Economy Project, University of Oxford, 2016, [doi:10.5287/bodleian:eqapevAn8](https://doi.org/10.5287/bodleian:eqapevAn8).',
  hyde: 'Klein Goldewijk, Kees, et al. "Anthropogenic Land Use Estimates for the Holocene – HYDE 3.2." *Earth System Science Data*, vol. 9, no. 2, 2017, pp. 927–953, [doi:10.5194/essd-9-927-2017](https://doi.org/10.5194/essd-9-927-2017).',
  icanh_atlas_arqueologico_colombia: 'Instituto Colombiano de Antropología e Historia (ICANH). *Sitios Arqueológicos de Colombia (Atlas Arqueológico de Colombia)*. Datos Abiertos Colombia, 2025, [datos.gov.co/d/3kq2-tnay](https://www.datos.gov.co/d/3kq2-tnay).',
  manual: 'Tacitus, Vis, and Aust Kätzchen. *Stadestér 1.0 – A Global Database of 41000+ Cities from 3000 BC to the Present*. Confoederatio Research Division, 2025, [doi:10.5281/zenodo.17180328](https://doi.org/10.5281/zenodo.17180328).',
  manual_overrides: 'Tacitus, Vis, and Aust Kätzchen. *Stadestér 1.0 – A Global Database of 41000+ Cities from 3000 BC to the Present*. Confoederatio Research Division, 2025, [doi:10.5281/zenodo.17180328](https://doi.org/10.5281/zenodo.17180328).',
  modelski: 'Modelski, George. *World Cities: –3000 to 2000*. Faros 2000, 2003, [lccn.loc.gov/2003094994](https://lccn.loc.gov/2003094994).',
  pleiades: 'Bagnall, Roger S., et al., eds. *Pleiades: A Gazetteer of Past Places*. Institute for the Study of the Ancient World, New York University, 2025, [pleiades.stoa.org/](https://pleiades.stoa.org/).',
  populstat: 'Lahmeyer, Jan. *Populstat: Population Statistics – Historical Demography of All Countries, Their Divisions and Towns*. Jan Lahmeyer, 2006, [web.archive.org/web/20200222192312/http://www.populstat.info/](https://web.archive.org/web/20200222192312/http://www.populstat.info/).',
  uud: 'Reba, Meredith, Femke Reitsma, and Karen C. Seto. "Spatializing 6,000 Years of Global Urbanization from 3700 BC to AD 2000." *Scientific Data*, vol. 3, 2016, art. 160034, [doi:10.1038/sdata.2016.34](https://doi.org/10.1038/sdata.2016.34).',
  wikidata: 'Wikidata Contributors. *Wikidata: A Free and Open Knowledge Base*. Wikimedia Foundation, 2025, [wikidata.org/](https://www.wikidata.org/).',
  worldcitypop: 'Biguzzi, Andrea. *WorldCityPop: Database of City Populations from around the World over Time*. WorldCityPop, 2011–2025, [worldcitypop.com/](https://www.worldcitypop.com/).',
}
let cached_sources_by_dataset = new Map<string, { checked_ms: number; map: Record<string, string>; mtime: number; path: string }>()

/**
 * Clears cached Stadestér citation dictionaries so updated `stadester_sources.json` files reload immediately.
 *
 * @returns {void}
 */
export function clearStadesterSourcesCache (): void {
  //Function body
  cached_sources_by_dataset.clear()
}


/**
 * Loads the semicolon-delimited citation dictionary (`stadester_sources.json`) for a Stadestér dataset
 * with TTL-gated mtime hot-reloading (avoiding repeated filesystem scans on every city query).
 *
 * @param {string} [arg0_dataset_name]
 *
 * @returns {Record<string, string>}
 */
export function getStadesterSourcesMap (arg0_dataset_name?: string): Record<string, string> {
  //Convert from parameters
  let dataset_name = (arg0_dataset_name) ? arg0_dataset_name : getDefaultStadesterDatasetId()

  //Declare local instance variables
  let cached = cached_sources_by_dataset.get(dataset_name)
  let now_ms = Date.now()
  let ttl_ms = getOptimisationConfig().config?.stadester_scaling?.source_mtime_ttl_ms ?? DEFAULT_STADESTER_SCALING_CONFIG.source_mtime_ttl_ms

  //Guard clauses
  if (cached && (now_ms - cached.checked_ms) < ttl_ms)
    return cached.map

  let sources_path = (cached && cached.path && fs.existsSync(cached.path)) ? cached.path : ''
  if (!sources_path) {
    let clean_stem = dataset_name.endsWith('.json') ? dataset_name.slice(0, -5) : dataset_name
    let direct_path = path.join(FilepathDefines.get().root_folders.l_stad, clean_stem, 'stadester_sources.json')
    if (fs.existsSync(direct_path)) {
      sources_path = direct_path
    } else {
      let resolved_files = resolveDatasetSourceFiles(dataset_name)
      sources_path = resolved_files.dir_path ? path.join(resolved_files.dir_path, 'stadester_sources.json') : ''
    }
  }

  if (!sources_path || !fs.existsSync(sources_path)) {
    cached_sources_by_dataset.set(dataset_name, { checked_ms: now_ms, map: {}, mtime: 0, path: '' })
    return {}
  }

  //Function body
  try {
    let mtime = fs.statSync(sources_path).mtimeMs
    if (cached && mtime === cached.mtime && sources_path === cached.path) {
      cached.checked_ms = now_ms
      return cached.map
    }
    let parsed = JSON.parse(fs.readFileSync(sources_path, 'utf8'))
    let map = (parsed && parsed.sources && typeof parsed.sources === 'object') ? parsed.sources : {}
    cached_sources_by_dataset.set(dataset_name, { checked_ms: now_ms, map, mtime, path: sources_path })
    //Return statement
    return map
  } catch (err) {
    console.error(`[StadesterSources] Failed reading ${sources_path}:`, err)
    cached_sources_by_dataset.set(dataset_name, { checked_ms: now_ms, map: {}, mtime: 0, path: sources_path })
    return {}
  }
}


/**
 * Merges semicolon-delimited `.source` ID strings across primary and era-counterpart settlement records,
 * returning deduplicated numeric IDs sorted ascending (or undefined when empty).
 *
 * @param {string | number} [arg0_primary_source]
 * @param {string | number} [arg1_counterpart_source]
 *
 * @returns {string | undefined}
 */
export function mergeStadesterRawSourceIds (
  arg0_primary_source?: string | number,
  arg1_counterpart_source?: string | number
): string | undefined {
  //Convert from parameters
  let primary_source = arg0_primary_source
  let counterpart_source = arg1_counterpart_source

  //Declare local instance variables
  let inputs = [primary_source, counterpart_source]
  let non_numeric: string[] = []
  let numeric_ids: number[] = []
  let seen = new Set<string>()

  //Function body
  for (let i = 0; i < inputs.length; i++) {
    let raw = inputs[i]
    if (raw === undefined || raw === null)
      continue
    let parts = String(raw).split(';')
    for (let x = 0; x < parts.length; x++) {
      let tok = parts[x].trim()
      if (!tok || seen.has(tok))
        continue
      seen.add(tok)
      if (/^\d+$/.test(tok)) {
        numeric_ids.push(Number(tok))
      } else {
        non_numeric.push(tok)
      }
    }
  }

  if (numeric_ids.length === 0 && non_numeric.length === 0)
    return undefined

  numeric_ids.sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  non_numeric.sort()

  //Return statement
  return [...numeric_ids.map(String), ...non_numeric].join(';')
}


let PSEUDO_SOURCE_RE = /^(?:(?:CENTAUR|POLARIS|PRETA|JADE|INDUS|CASTLE|MANDALA|SARAY|HANDBOOK|MAGNETIC|QUIPU|JAGUAR|AUSTRAL|NICETHI)(?:_[A-Za-z0-9]+)*|viscount(?:_[A-Za-z0-9]+)*|stadester(?:_[A-Za-z0-9.]+)*|undefined|null|unknown|none|n\/a|synthetic|placeholder|proxy|interpolated|\d+)$/i

/**
 * Tests whether a raw source token is an unlinked internal project codename, unresolved ID,
 * or non-citation pseudo-source that must be pruned rather than rendered as plain text.
 *
 * @param {string} arg0_token
 *
 * @returns {boolean}
 */
export function isPseudoStadesterSourceToken (arg0_token: string): boolean {
  //Convert from parameters
  let clean = String(arg0_token || '').trim()

  //Guard clauses
  if (!clean)
    return true
  if (PSEUDO_SOURCE_RE.test(clean))
    return true
  if (!/\s/.test(clean) && !/https?:\/\//i.test(clean) && !/\*[^*]+\*/.test(clean))
    return true

  //Return statement
  return false
}


/**
 * Resolves Stadestér semicolon-delimited `.source` IDs (or legacy dataset source tags)
 * into deduplicated MLA-9 Markdown citation strings.
 *
 * @param {string | number} [arg0_raw_source]
 * @param {string} [arg1_dataset_name]
 * @param {string[]} [arg2_legacy_sources]
 *
 * @returns {string[]}
 */
export function resolveStadesterSourceCitations (
  arg0_raw_source?: string | number,
  arg1_dataset_name?: string,
  arg2_legacy_sources?: string[]
): string[] {
  //Convert from parameters
  let raw_source = arg0_raw_source
  let dataset_name = (arg1_dataset_name) ? arg1_dataset_name : getDefaultStadesterDatasetId()
  let legacy_sources = Array.isArray(arg2_legacy_sources) ? arg2_legacy_sources : []

  //Declare local instance variables
  let dict = getStadesterSourcesMap(dataset_name)
  let out: string[] = []
  let seen = new Set<string>()

  //Function body
  let pushUnique = (arg0_citation: string): void => {
    let clean = arg0_citation.trim()
    if (!clean || isPseudoStadesterSourceToken(clean) || seen.has(clean))
      return
    seen.add(clean)
    out.push(clean)
  }

  if (raw_source !== undefined && raw_source !== null) {
    let ids = String(raw_source).split(';').map((arg0_s) => arg0_s.trim()).filter(Boolean)
    for (let i = 0; i < ids.length; i++) {
      let id_tok = ids[i]
      if (dict[id_tok]) {
        pushUnique(dict[id_tok])
      } else {
        let lower_tok = id_tok.toLowerCase()
        let canonical = LEGACY_CANONICAL_CITATIONS[lower_tok]
        if (canonical)
          pushUnique(canonical)
        else if (!isPseudoStadesterSourceToken(id_tok))
          pushUnique(id_tok)
      }
    }
  }

  if (out.length === 0 && legacy_sources.length > 0) {
    for (let i = 0; i < legacy_sources.length; i++) {
      let tok = String(legacy_sources[i] || '').trim()
      if (!tok)
        continue
      let norm = tok.toLowerCase().replace(/[\s-]+/g, '_')
      let resolved = dict[tok] || LEGACY_CANONICAL_CITATIONS[tok.toLowerCase()] || LEGACY_CANONICAL_CITATIONS[norm]
      if (resolved)
        pushUnique(resolved)
      else if (!isPseudoStadesterSourceToken(tok))
        pushUnique(tok)
    }
  }

  //Return statement
  return out
}

