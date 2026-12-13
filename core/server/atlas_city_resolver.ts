import fs from 'fs'
import path from 'path'
import { FilepathDefines } from './filepath_defines.ts'
import { normalizeCapitalNameStem } from '../framework/stadester/city_metadata_framework.ts'

export interface CityCoordRecord {
  coords: [number, number]
  country?: string
  key: string
  name: string
  other_names?: string[]
}

export interface StateCapitalInfo {
  cap_coords?: [number, number]
  capkey?: string
  capname?: string
  fill_color?: string
  is_acapital: boolean
  state_id?: number
}

let capital_info_cache: Map<string, StateCapitalInfo> = new Map()
let city_coords_by_key: Map<string, CityCoordRecord> = new Map()
let city_coords_by_norm_name: Map<string, CityCoordRecord[]> = new Map()
let city_coords_loaded = false
let city_coords_spatial_grid: Map<string, CityCoordRecord[]> = new Map()
let city_name_coords_cache: Map<string, { coords?: [number, number]; key?: string } | null> = new Map()
let contemp_city_cache: Map<string, { coords?: [number, number]; key: string }> = new Map()
let state_capitals_data: Record<number, { acapital: boolean; fill?: string; timeline?: Array<{ city: string; coords?: [number, number]; key?: string; start: string; start_frac: number; stop: string; stop_frac: number }> }> | null = null
let state_capitals_last_check_ms = 0
let state_capitals_mtime = 0
let states_base_entries: Array<{ base_s: string; list: Array<{ start_year: number; state_id: number; stop_year: number }> }> = []
let states_by_clean_name: Map<string, Array<{ start_year: number; state_id: number; stop_year: number }>> = new Map()
let states_by_edge_word: Map<string, number[]> = new Map()
let states_name_map: Map<string, Array<{ start_year: number; state_id: number; stop_year: number }>> | null = null

let STATIC_CSHAPES_ALIAS_MAP: Record<string, string[]> = {
  argentina: ['argentine republic'],
  austria: ['republic of austria', 'first austrian republic'],
  benin: ['republic of benin', 'people\'s republic of benin', 'republic of dahomey', 'french dahomey'],
  'bosnia-herzegovina': ['bosnia and herzegovina'],
  burma: ['republic of the union of myanmar', 'union of myanmar', 'socialist republic of the union of burma'],
  'burkina faso': ['republic of upper volta', 'burkina faso'],
  'cape verde': ['republic of cabo verde'],
  ceylon: ['ceylon', 'colony of ceylon', 'republic of sri lanka', 'democratic socialist republic of sri lanka'],
  'congo, democratic republic of': ['democratic republic of the congo', 'belgian congo', 'congo free state'],
  'cote d\'ivoire': ['republic of cote d\'ivoire', 'republic of ivory coast', 'colony of ivory coast'],
  czechoslovakia: ['czechoslovak socialist republic', 'czechoslovak republic'],
  dahomey: ['republic of dahomey', 'french dahomey', 'people\'s republic of benin', 'republic of benin'],
  'east timor': ['democratic republic of timor-leste', 'timor-leste'],
  france: ['french republic', 'french third republic', 'french fourth republic'],
  'french guyana': ['french guiana'],
  gabon: ['gabonese republic'],
  'german federal republic': ['federal republic of germany'],
  germany: ['federal republic of germany', 'german empire', 'kingdom of prussia'],
  greece: ['hellenic republic', 'kingdom of greece'],
  hungary: ['hungarian people\'s republic', 'kingdom of hungary', 'hungary'],
  'italy/sardinia': ['italian republic', 'kingdom of italy', 'kingdom of sardinia'],
  'korea, people\'s republic of': ['democratic people\'s republic of korea'],
  'korea, republic of': ['republic of korea'],
  laos: ['lao people\'s democratic republic', 'kingdom of laos'],
  lebanon: ['lebanese republic'],
  libya: ['great socialist people\'s libyan arab jamahiriya', 'libyan arab republic', 'kingdom of libya', 'italian libya'],
  macedonia: ['republic of north macedonia', 'republic of macedonia'],
  mexico: ['united mexican states'],
  mongolia: ['mongolian people\'s republic', 'mongolia'],
  'new caledonia and dependencies': ['new caledonia', 'territory of new caledonia and dependencies'],
  poland: ['polish people\'s republic', 'republic of poland', 'second polish republic'],
  portugal: ['portuguese republic'],
  romania: ['romanian people\'s republic', 'socialist republic of romania', 'kingdom of romania', 'romania'],
  rumania: ['romanian people\'s republic', 'romania', 'socialist republic of romania', 'kingdom of romania'],
  slovakia: ['slovak republic'],
  somalia: ['somali democratic republic', 'trust territory of somaliland', 'italian somaliland'],
  'sri lanka': ['republic of sri lanka', 'democratic socialist republic of sri lanka', 'ceylon', 'colony of ceylon'],
  surinam: ['republic of suriname'],
  swaziland: ['kingdom of eswatini', 'kingdom of swaziland'],
  switzerland: ['swiss confederation'],
  syria: ['syrian arab republic'],
  taiwan: ['republic of china'],
  togo: ['togolese republic'],
  tunisia: ['republic of tunisia', 'kingdom of tunisia'],
  'upper volta': ['republic of upper volta'],
  'vietnam, democratic republic of': ['socialist republic of vietnam', 'democratic republic of vietnam'],
  'yemen, people\'s republic of': ['people\'s democratic republic of yemen'],
}

/**
 * Loads `state_capitals.json` with a 30 s stat TTL so hot API queries issue zero kernel stat calls.
 */
function ensureStateCapitalsLoaded (): void {
  let now = Date.now()
  if (state_capitals_data && (now - state_capitals_last_check_ms) < 30000)
    return
  state_capitals_last_check_ms = now

  let file_path = FilepathDefines.get().filepaths.stadester_capitals
  if (fs.existsSync(file_path)) {
    try {
      let stats = fs.statSync(file_path)
      if (!state_capitals_data || stats.mtimeMs > state_capitals_mtime) {
        state_capitals_mtime = stats.mtimeMs
        state_capitals_data = JSON.parse(fs.readFileSync(file_path, 'utf-8'))
        capital_info_cache.clear()
        city_name_coords_cache.clear()
      }
    } catch {
      state_capitals_data = {}
    }
  } else if (!state_capitals_data) {
    state_capitals_data = {}
  }
}

/**
 * Lazily indexes `states.json` name & clean-base lookup structures once.
 */
function ensureStatesNameMapLoaded (): void {
  if (states_name_map)
    return
  states_name_map = new Map()
  states_base_entries = []
  states_by_edge_word.clear()
  let states_path = FilepathDefines.get().filepaths.atlas_states
  if (!fs.existsSync(states_path))
    return
  try {
    let raw_states = JSON.parse(fs.readFileSync(states_path, 'utf-8'))
    let all_keys = Object.keys(raw_states)
    let base_map = new Map<string, Array<{ start_year: number; state_id: number; stop_year: number }>>()
    let addEdgeWord = (arg0_word: string, arg1_idx: number) => {
      if (!arg0_word)
        return
      let arr_w = states_by_edge_word.get(arg0_word)
      if (!arr_w) {
        states_by_edge_word.set(arg0_word, [arg1_idx])
      } else if (arr_w[arr_w.length - 1] !== arg1_idx) {
        arr_w.push(arg1_idx)
      }
    }
    for (let i = 0; i < all_keys.length; i++) {
      let s = raw_states[all_keys[i]]
      if (s && s.state_id !== undefined) {
        let entry = {
          start_year: s.start_year ?? -99999,
          state_id: Number(s.state_id),
          stop_year: s.stop_year ?? 99999,
        }
        let s_name = (s.name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
        let arr = states_name_map.get(s_name)
        if (!arr) {
          arr = []
          states_name_map.set(s_name, arr)
        }
        arr.push(entry)

        let base_s = s_name.replace(/\(.*?\)/g, '').trim()
        if (!states_by_clean_name.has(base_s))
          states_by_clean_name.set(base_s, [])
        states_by_clean_name.get(base_s)!.push(entry)

        if (!base_map.has(base_s)) {
          let base_arr: Array<{ start_year: number; state_id: number; stop_year: number }> = []
          base_map.set(base_s, base_arr)
          let idx = states_base_entries.length
          states_base_entries.push({ base_s, list: base_arr })
          let sp0 = base_s.indexOf(' ')
          if (sp0 < 0) {
            addEdgeWord(base_s, idx)
          } else {
            let sp1 = base_s.lastIndexOf(' ')
            addEdgeWord(base_s.slice(0, sp0), idx)
            addEdgeWord(base_s.slice(sp1 + 1), idx)
          }
        }
        base_map.get(base_s)!.push(entry)
      }
    }
  } catch {
    //Ignore parsing error
  }
}

/**
 * Prewarms city coordinate, state capital, and state name indices into memory for `< 5 ms` first-query response.
 */
export function prewarmCityResolver (): void {
  ensureCityCoordsLoaded()
  ensureStateCapitalsLoaded()
  ensureStatesNameMapLoaded()
}

/**
 * Loads and indexes all city coordinates from data/stadester/all_cities_coords.json.
 *
 * @returns {void}
 */
export let ensureCityCoordsLoaded = function (): void {
  //Guard clauses
  if (city_coords_loaded)
    return

  city_coords_loaded = true

  //Declare local instance variables
  let coords_path = FilepathDefines.get().filepaths.stadester_coords
  let list: any[]
  let raw: any

  //Guard clauses
  if (!fs.existsSync(coords_path))
    return

  //Function body
  try {
    raw = JSON.parse(fs.readFileSync(coords_path, 'utf-8'))
    list = Object.values(raw)

    for (let i = 0; i < list.length; i++) {
      let item = list[i]
      if (!item || !item.key || !Array.isArray(item.coords) || item.coords.length < 2)
        continue

      let rec: CityCoordRecord = {
        coords: [item.coords[0], item.coords[1]],
        country: item.country,
        key: item.key,
        name: item.name || '',
        other_names: item.other_names,
      }

      city_coords_by_key.set(item.key, rec)
      city_coords_by_key.set(item.key.toLowerCase().trim(), rec)

      let norm_key = item.key.replace(/^(stadester|ghsl|oxford)-/i, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')
      if (norm_key && !city_coords_by_key.has(norm_key))
        city_coords_by_key.set(norm_key, rec)

      let names_to_index: string[] = []
      if (item.name)
        names_to_index.push(item.name)
      if (Array.isArray(item.other_names)) {
        for (let x = 0; x < item.other_names.length; x++)
          names_to_index.push(item.other_names[x])
      }

      for (let x = 0; x < names_to_index.length; x++) {
        let n_str = names_to_index[x]
        let n_clean = n_str.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').trim().toLowerCase()
        let n_norm = n_clean.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '')
        let n_strip = n_norm.replace(/^(al|ar|ash|az|an|at|ad|el|er)/, '').replace(/h$/, '')

        let add_name = function (arg0_key: string) {
          if (!arg0_key)
            return
          let arr = city_coords_by_norm_name.get(arg0_key)
          if (!arr) {
            arr = []
            city_coords_by_norm_name.set(arg0_key, arr)
          }
          if (!arr.includes(rec))
            arr.push(rec)
        }

        add_name(n_clean)
        add_name(n_norm)
        add_name(n_strip)
      }

      let cell_x = Math.floor(rec.coords[0])
      let cell_y = Math.floor(rec.coords[1])
      let cell_key = `${cell_x}_${cell_y}`
      let cell_bucket = city_coords_spatial_grid.get(cell_key)
      if (!cell_bucket) {
        cell_bucket = []
        city_coords_spatial_grid.set(cell_key, cell_bucket)
      }
      cell_bucket.push(rec)
    }

    if (!city_coords_by_key.has('stadester-Macau-Macao')) {
      let macau_rec: CityCoordRecord = {
        coords: [113.5439, 22.1987],
        country: 'Macao',
        key: 'stadester-Macau-Macao',
        name: 'Macau',
        other_names: ['Macao', 'Aomen'],
      }
      city_coords_by_key.set('stadester-Macau-Macao', macau_rec)
      city_coords_by_key.set('stadester-macau-macao', macau_rec)
      city_coords_by_key.set('stadester-Macau-Macau', macau_rec)
      city_coords_by_key.set('macaumacao', macau_rec)

      let m_bucket = city_coords_spatial_grid.get('113_22')
      if (!m_bucket) {
        m_bucket = []
        city_coords_spatial_grid.set('113_22', m_bucket)
      }
      m_bucket.push(macau_rec)
    }

    if (!city_coords_by_key.has('stadester-Vaduz-Liechtenstein')) {
      let vaduz_rec: CityCoordRecord = {
        coords: [9.521, 47.141],
        country: 'Liechtenstein',
        key: 'stadester-Vaduz-Liechtenstein',
        name: 'Vaduz',
        other_names: ['Vaduz'],
      }
      city_coords_by_key.set('stadester-Vaduz-Liechtenstein', vaduz_rec)
      city_coords_by_key.set('stadester-vaduz-liechtenstein', vaduz_rec)
      city_coords_by_key.set('vaduzliechtenstein', vaduz_rec)

      let v_bucket = city_coords_spatial_grid.get('9_47')
      if (!v_bucket) {
        v_bucket = []
        city_coords_spatial_grid.set('9_47', v_bucket)
      }
      v_bucket.push(vaduz_rec)
    }

    if (!city_coords_by_key.has('stadester-Saint Helier-Jersey')) {
      let helier_rec: CityCoordRecord = {
        coords: [-2.11, 49.1858],
        country: 'Jersey',
        key: 'stadester-Saint Helier-Jersey',
        name: 'Saint Helier',
        other_names: ['Saint Helier', 'St. Helier', 'St Helier'],
      }
      city_coords_by_key.set('stadester-Saint Helier-Jersey', helier_rec)
      city_coords_by_key.set('stadester-saint helier-jersey', helier_rec)
      city_coords_by_key.set('sainthelierjersey', helier_rec)

      let h_bucket = city_coords_spatial_grid.get('-3_49')
      if (!h_bucket) {
        h_bucket = []
        city_coords_spatial_grid.set('-3_49', h_bucket)
      }
      h_bucket.push(helier_rec)
    }

    let capitals_meta_path = FilepathDefines.get().root_folders.l_stad
      ? path.join(FilepathDefines.get().root_folders.l_stad, 'stadester_2.0', 'city_metadata', '00_capitals.json')
      : ''
    let meta_path = FilepathDefines.get().filepaths.stadester_metadata
    let meta_sources = [capitals_meta_path, meta_path]

    for (let i = 0; i < meta_sources.length; i++) {
      let src_path = meta_sources[i]
      if (!src_path || !fs.existsSync(src_path))
        continue
      let raw_meta = JSON.parse(fs.readFileSync(src_path, 'utf-8'))
      let meta_arr = Array.isArray(raw_meta) ? raw_meta : Object.values(raw_meta)
      for (let x = 0; x < meta_arr.length; x++) {
        let m = meta_arr[x]
        if (!m || !m.name || !Array.isArray(m.coords) || m.coords.length < 2)
          continue
        let m_key = m.key ? String(m.key) : `meta-${x}`
        let m_rec: CityCoordRecord = {
          coords: [Number(m.coords[0]), Number(m.coords[1])],
          country: m.country ? String(m.country) : undefined,
          key: m_key,
          name: String(m.name),
          other_names: Array.isArray(m.other_names) ? m.other_names : undefined,
        }
        if (m.key) {
          city_coords_by_key.set(m_key, m_rec)
          city_coords_by_key.set(m_key.toLowerCase().trim(), m_rec)

          let norm_key = m_key.replace(/^(stadester|ghsl|oxford)-/i, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')
          if (norm_key && !city_coords_by_key.has(norm_key))
            city_coords_by_key.set(norm_key, m_rec)
        }
        let m_names: string[] = [m_rec.name, ...(m_rec.other_names || [])]
        if (Array.isArray(m.historical_names)) {
          for (let y = 0; y < m.historical_names.length; y++) {
            let h_entry = m.historical_names[y]
            let h_name = typeof h_entry === 'string' ? h_entry : h_entry?.name
            if (h_name)
              m_names.push(String(h_name))
          }
        }
        for (let z = 0; z < m_names.length; z++) {
          let n_clean = String(m_names[z] || '').replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').trim().toLowerCase()
          let n_norm = n_clean.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '')
          let n_stem = normalizeCapitalNameStem(m_names[z] || '')
          for (let k_cand of [n_clean, n_norm, n_stem]) {
            if (!k_cand)
              continue
            let arr = city_coords_by_norm_name.get(k_cand)
            if (!arr) {
              arr = []
              city_coords_by_norm_name.set(k_cand, arr)
            }
            if (!arr.includes(m_rec))
              arr.push(m_rec)
          }
        }
      }
    }
  } catch (arg0_err) {
    console.error('[AtlasBordersService] Error indexing all_cities_coords.json:', arg0_err)
  }

  //Return statement
  return
}


/**
 * Retrieves coordinates for a city key.
 *
 * @param {string} arg0_key
 *
 * @returns {[number, number] | null}
 */
export let getCityCoordsByKey = function (arg0_key: string): [number, number] | null {
  //Convert from parameters
  let key = arg0_key

  //Guard clauses
  if (!key)
    return null

  //Function body
  ensureCityCoordsLoaded()

  let rec = city_coords_by_key.get(key) || city_coords_by_key.get(key.toLowerCase().trim())

  //Return statement
  return rec ? rec.coords : null
}


/**
 * Resolves contemporaneous city key and coordinates for a given key and calendar year.
 *
 * @param {string} arg0_key
 * @param {number} arg1_year
 * @param {[number, number]} [arg2_coords]
 *
 * @returns {{ coords?: [number, number]; key: string }}
 */
export let getContemporaneousCityKey = function (
  arg0_key: string,
  arg1_year: number,
  arg2_coords?: [number, number]
): { coords?: [number, number]; key: string } {
  //Convert from parameters
  let coords = arg2_coords
  let key = arg0_key
  let year = arg1_year

  //Declare local instance variables
  let best: CityCoordRecord | null = null
  let cache_k: string
  let direct_coords: [number, number] | null = null
  let direct_rec: CityCoordRecord | undefined
  let final_result: { coords?: [number, number]; key: string }
  let is_ghsl = false
  let is_stadester = false
  let item: CityCoordRecord | undefined
  let lat = 0
  let lon = 0
  let max_cell_x: number
  let max_cell_y: number
  let min_cell_x: number
  let min_cell_y: number
  let min_d = 999
  let norm_target = ''
  let ref_coords: [number, number] | null = null

  //Guard clauses
  if (!key && !coords)
    return { key: '' }

  cache_k = `${key}_${year < 1975 ? 'hist' : 'mod'}_${coords ? coords.join(',') : ''}`
  if (contemp_city_cache.has(cache_k))
    return contemp_city_cache.get(cache_k)!

  //Function body
  ensureCityCoordsLoaded()

  is_ghsl = key.startsWith('ghsl-')
  is_stadester = key.startsWith('stadester-')
  direct_rec = city_coords_by_key.get(key) || city_coords_by_key.get(key.toLowerCase().trim())
  direct_coords = coords || (direct_rec ? direct_rec.coords : null)

  let is_legacy_prefixed = is_ghsl || is_stadester || key.startsWith('oxford-')

  if (direct_coords && (!is_legacy_prefixed || (is_ghsl && year >= 1975) || (is_stadester && year < 1975))) {
    final_result = { coords: direct_coords, key }
    contemp_city_cache.set(cache_k, final_result)
    return final_result
  }

  norm_target = key.replace(/^(stadester|ghsl|oxford)-/i, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')
  item = direct_rec || (norm_target ? city_coords_by_key.get(norm_target) : undefined)

  ref_coords = direct_coords || (item ? item.coords : null)
  if (!ref_coords) {
    final_result = { coords: direct_coords || undefined, key }
    contemp_city_cache.set(cache_k, final_result)
    return final_result
  }

  lon = ref_coords[0]
  lat = ref_coords[1]

  min_cell_x = Math.floor(lon - 0.25)
  max_cell_x = Math.floor(lon + 0.25)
  min_cell_y = Math.floor(lat - 0.25)
  max_cell_y = Math.floor(lat + 0.25)

  let target_name_clean = (item?.name || key.replace(/^(stadester|ghsl|oxford)-/i, '').split('-')[0] || '')
    .replace(/\(.*?\)/g, '')
    .split(';')[0]
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')

  for (let i = min_cell_x; i <= max_cell_x; i++) {
    for (let x = min_cell_y; x <= max_cell_y; x++) {
      let bucket = city_coords_spatial_grid.get(`${i}_${x}`)
      if (!bucket)
        continue
      for (let y = 0; y < bucket.length; y++) {
        let c = bucket[y]
        if (year < 1975 && !c.key.startsWith('stadester-'))
          continue
        if (year >= 1975 && !c.key.startsWith('ghsl-'))
          continue
        let d = Math.hypot(c.coords[0] - lon, c.coords[1] - lat)
        if (d >= 0.20)
          continue

        let cand_name_clean = (c.name || '')
          .replace(/\(.*?\)/g, '')
          .split(';')[0]
          .trim()
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
        let is_cand_name_match = Boolean(
          target_name_clean &&
          cand_name_clean &&
          (cand_name_clean === target_name_clean ||
           (Array.isArray(c.other_names) && c.other_names.some((arg0_on) =>
             arg0_on.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(';').map((s) => s.trim()).includes(target_name_clean)
           )))
        )

        if (!is_cand_name_match && d > 0.025)
          continue

        if (d < min_d) {
          min_d = d
          best = c
        }
      }
    }
  }

  final_result = best
    ? { coords: best.coords, key: best.key }
    : { coords: ref_coords, key: item ? item.key : key }

  contemp_city_cache.set(cache_k, final_result)

  //Return statement
  return final_result
}


/**
 * Determines whether city coordinates fall within bounding box.
 *
 * @param {[number, number]} arg0_coords
 * @param {[number, number, number, number]} arg1_bbox
 * @param {number} [arg2_pad=3.5]
 *
 * @returns {boolean}
 */
export let isCityCoordsInsideBbox = function (
  arg0_coords: [number, number],
  arg1_bbox: [number, number, number, number],
  arg2_pad: number = 3.5
): boolean {
  //Convert from parameters
  let bbox = arg1_bbox
  let coords = arg0_coords
  let pad = arg2_pad

  //Declare local instance variables
  let c_lat = coords[1]
  let c_lng = coords[0]
  let max_lat = bbox[3]
  let max_lng = bbox[2]
  let min_lat = bbox[1]
  let min_lng = bbox[0]
  let span = Math.max(Math.abs(max_lng - min_lng), Math.abs(max_lat - min_lat))
  let effective_pad = span < 1.5 ? Math.min(pad, Math.max(0.5, span*1.5)) : pad

  //Return statement
  return (
    c_lng >= min_lng - effective_pad &&
    c_lng <= max_lng + effective_pad &&
    c_lat >= min_lat - effective_pad &&
    c_lat <= max_lat + effective_pad
  )
}


/**
 * Resolves city coordinates and key from city name and optional country.
 *
 * @param {string} arg0_city_name
 * @param {string} [arg1_country]
 *
 * @returns {{ coords?: [number, number]; key?: string } | null}
 */
export let findCityCoordsByName = function (
  arg0_city_name: string,
  arg1_country?: string
): { coords?: [number, number]; key?: string } | null {
  //Convert from parameters
  let city_name = arg0_city_name
  let country = arg1_country

  //Declare local instance variables
  let best_match: CityCoordRecord | null = null
  let best_score = -1
  let c_clean: string
  let c_lower: string
  let c_norm: string
  let cache_k: string
  let candidate_set = new Set<CityCoordRecord>()
  let clean_matches: CityCoordRecord[] | undefined
  let country_lower: string
  let key_match: CityCoordRecord | undefined
  let lower_matches: CityCoordRecord[] | undefined
  let norm_matches: CityCoordRecord[] | undefined
  let result: { coords?: [number, number]; key?: string } | null = null

  //Guard clauses
  if (!city_name)
    return null

  cache_k = `${city_name}|${country || ''}`
  if (city_name_coords_cache.has(cache_k))
    return city_name_coords_cache.get(cache_k)!

  //Function body
  ensureCityCoordsLoaded()

  c_lower = city_name.replace(/\s*\([^)]*\)/g, '').replace(/\(s\)/gi, '').toLowerCase().trim()
  c_norm = c_lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '')
  c_clean = normalizeCapitalNameStem(city_name)
  country_lower = country ? country.toLowerCase().trim() : ''

  if (!c_norm) {
    city_name_coords_cache.set(cache_k, null)
    return null
  }

  key_match = city_coords_by_key.get(city_name) || city_coords_by_key.get(city_name.toLowerCase().trim()) || city_coords_by_key.get(c_lower)
  if (key_match)
    candidate_set.add(key_match)

  norm_matches = city_coords_by_norm_name.get(c_norm)
  if (norm_matches) {
    for (let i = 0; i < norm_matches.length; i++)
      candidate_set.add(norm_matches[i])
  }

  clean_matches = city_coords_by_norm_name.get(c_clean)
  if (clean_matches) {
    for (let i = 0; i < clean_matches.length; i++)
      candidate_set.add(clean_matches[i])
  }

  lower_matches = city_coords_by_norm_name.get(c_lower)
  if (lower_matches) {
    for (let i = 0; i < lower_matches.length; i++)
      candidate_set.add(lower_matches[i])
  }

  let all_candidates = Array.from(candidate_set)
  for (let i = 0; i < all_candidates.length; i++) {
    let item = all_candidates[i]
    let score = 0
    let i_name = (item.name || '').replace(/\s*\([^)]*\)/g, '').toLowerCase().trim()
    let i_norm = i_name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '')
    let clean_i = normalizeCapitalNameStem(item.name || '')
    let has_exact = (i_norm === c_norm || i_name === c_lower || (c_clean && c_clean === clean_i))

    if (has_exact) {
      score += 1000
    } else if (item.other_names && Array.isArray(item.other_names)) {
      if (item.other_names.some((arg0_on: string) => {
        let on_clean = arg0_on.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').trim().toLowerCase()
        let on_norm = on_clean.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '')
        let clean_on = normalizeCapitalNameStem(arg0_on)
        return on_clean === c_lower || on_norm === c_norm || (c_clean && c_clean === clean_on)
      })) {
        score += 850
      }
    }

    if (item.key && (item.key === city_name || item.key.toLowerCase().trim() === c_lower))
      score += 2000

    if (score === 0)
      continue

    if (country_lower && item.country) {
      let i_c = item.country.toLowerCase().trim()
      if (i_c === country_lower || country_lower.includes(i_c) || i_c.includes(country_lower))
        score += 200
    }

    if (item.key && item.key.startsWith('stadester-'))
      score += 50

    if (score > best_score) {
      best_score = score
      best_match = item
    }
  }

  result = best_match ? { coords: best_match.coords, key: best_match.key } : null
  city_name_coords_cache.set(cache_k, result)

  //Return statement
  return result
}


/**
 * Resolves the capital information for a state at a specific fractional year.
 *
 * @param {number} arg0_state_id
 * @param {number} arg1_year_frac
 * @param {string} [arg2_entity_name]
 * @param {(state_id: string | number) => any} [arg3_get_state_by_id]
 *
 * @returns {StateCapitalInfo}
 */
export let getStateCapitalInfo = function (
  arg0_state_id: number | undefined,
  arg1_year_frac: number,
  arg2_entity_name?: string,
  arg3_get_state_by_id?: (state_id: string | number) => any
): StateCapitalInfo {
  //Convert from parameters
  let entity_name = arg2_entity_name
  let get_state = arg3_get_state_by_id
  let state_id = arg0_state_id
  let year_frac = arg1_year_frac

  //Declare local instance variables
  let best_diff: number
  let best_iv: any
  let cache_k = `${state_id ?? 'none'}_${year_frac.toFixed(4)}_${entity_name || ''}`
  let candidates: Array<{ start_year: number; state_id: number; stop_year: number }>
  let clean_e: string
  let diff: number
  let effective_state_id: number | undefined
  let fill_color: string | undefined
  let info: { acapital: boolean; fill?: string; timeline?: Array<{ city: string; coords?: [number, number]; key?: string; start: string; start_frac: number; stop: string; stop_frac: number }> } | undefined
  let is_name_plausible: boolean = true
  let is_state_temporal_match: boolean = true
  let matched_state_id: number | undefined
  let res_info: StateCapitalInfo
  let state: any
  let state_bbox: [number, number, number, number] | undefined
  let valid_timeline: Array<{ city: string; coords?: [number, number]; key?: string; start: string; start_frac: number; stop: string; stop_frac: number }>

  ensureStateCapitalsLoaded()

  //Guard clauses
  if (capital_info_cache.has(cache_k))
    return capital_info_cache.get(cache_k)!

  state = (state_id !== undefined && get_state) ? get_state(state_id) : null
  if (state && (state.start_year !== undefined || state.stop_year !== undefined)) {
    if (year_frac < (state.start_year ?? -99999) - 5 || year_frac > (state.stop_year ?? 99999) + 5)
      is_state_temporal_match = false
  }
  if (state && entity_name) {
    let s_name = (state.name || '').toLowerCase().trim()
    let e_name = entity_name.toLowerCase().trim()
    let s_base = s_name.replace(/\(.*?\)/g, '').trim()
    let e_base = e_name.replace(/\(.*?\)/g, '').trim()
    if (
      !s_name.includes(e_name) &&
      !e_name.includes(s_name) &&
      (!s_base || !e_base || (!s_base.includes(e_base) && !e_base.includes(s_base)))
    ) {
      is_name_plausible = false
    }
  }

  if (state_id !== undefined && is_state_temporal_match && is_name_plausible) {
    info = state_capitals_data ? state_capitals_data[state_id] : undefined
  }

  //Fallback to match by entity name if state_id has no direct capital record or belongs to another polity
  let used_window_fallback = false
  if (!info && entity_name) {
    ensureStatesNameMapLoaded()

    let norm_e = entity_name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
    let search_terms: string[] = [norm_e]
    let stripped_e = norm_e.replace(/\s*\([^)]*\)/g, '').trim()
    if (stripped_e && !search_terms.includes(stripped_e))
      search_terms.push(stripped_e)
    for (let pm of norm_e.matchAll(/\(([^)]+)\)/g)) {
      let p_inner = pm[1].trim()
      if (p_inner) {
        let p_parts = p_inner.includes('/') ? p_inner.split('/') : [p_inner]
        for (let p_part of p_parts) {
          let p_clean = p_part.trim()
          if (p_clean && !search_terms.includes(p_clean))
            search_terms.push(p_clean)
        }
      }
    }
    let comma_match = stripped_e.match(/^([^,]+),\s*(.+)$/)
    if (comma_match) {
      let flipped = `${comma_match[2].trim()} ${comma_match[1].trim()}`
      if (!search_terms.includes(flipped))
        search_terms.push(flipped)
    }
    if (stripped_e.includes('/')) {
      for (let part of stripped_e.split('/')) {
        let p_clean = part.trim()
        if (p_clean && !search_terms.includes(p_clean))
          search_terms.push(p_clean)
      }
    }
    for (let term of [...search_terms]) {
      let mapped: string[] | undefined
      if (term === 'russia') {
        mapped = year_frac < 1991.95
          ? ['union of soviet socialist republics', 'russian soviet federative socialist republic', 'russian empire']
          : ['russian federation']
      } else if (term === 'turkey') {
        mapped = year_frac >= 2022
          ? ['republic of turkiye', 'republic of turkey']
          : ['republic of turkey', 'ottoman empire']
      } else {
        mapped = STATIC_CSHAPES_ALIAS_MAP[term]
      }
      if (mapped) {
        for (let m_term of mapped) {
          if (!search_terms.includes(m_term))
            search_terms.push(m_term)
        }
      }
    }

    clean_e = stripped_e
    candidates = []

    for (let t_i = 0; t_i < search_terms.length; t_i++) {
      let direct_matches = states_by_clean_name.get(search_terms[t_i])
      if (direct_matches) {
        for (let i = 0; i < direct_matches.length; i++) {
          if (year_frac >= direct_matches[i].start_year && year_frac <= direct_matches[i].stop_year && !candidates.includes(direct_matches[i]))
            candidates.push(direct_matches[i])
        }
      }
    }

    let has_capital_candidate = candidates.some((c) => {
      let info_c = state_capitals_data ? state_capitals_data[c.state_id] : undefined
      return info_c && !info_c.acapital && info_c.timeline && info_c.timeline.length > 0
    })

    if (!has_capital_candidate && clean_e.length >= 4) {
      let seen_edge = new Set<number>()
      let candidate_indices: number[] = []
      let collectWordIndices = (arg0_word: string) => {
        let hit_arr = states_by_edge_word.get(arg0_word)
        if (!hit_arr)
          return
        for (let h = 0; h < hit_arr.length; h++) {
          let idx = hit_arr[h]
          if (!seen_edge.has(idx)) {
            seen_edge.add(idx)
            candidate_indices.push(idx)
          }
        }
      }
      for (let t_i = 0; t_i < search_terms.length; t_i++) {
        let t_str = search_terms[t_i]
        if (t_str.length < 4)
          continue
        let sp0 = t_str.indexOf(' ')
        if (sp0 < 0) {
          collectWordIndices(t_str)
        } else {
          let sp1 = t_str.lastIndexOf(' ')
          collectWordIndices(t_str.slice(0, sp0))
          collectWordIndices(t_str.slice(sp1 + 1))
        }
      }
      for (let ci = 0; ci < candidate_indices.length; ci++) {
        let { base_s, list } = states_base_entries[candidate_indices[ci]]
        let is_match = search_terms.some((t_str) => t_str.length >= 4 && (base_s === t_str || base_s.endsWith(' ' + t_str) || base_s.startsWith(t_str + ' ')))
        if (is_match) {
          for (let x = 0; x < list.length; x++) {
            if (year_frac >= list[x].start_year && year_frac <= list[x].stop_year && !candidates.includes(list[x]))
              candidates.push(list[x])
          }
        }
      }
    }

    has_capital_candidate = candidates.some((c) => {
      let info_c = state_capitals_data ? state_capitals_data[c.state_id] : undefined
      return info_c && !info_c.acapital && info_c.timeline && info_c.timeline.length > 0
    })

    if (!has_capital_candidate) {
      for (let t_i = 0; t_i < search_terms.length; t_i++) {
        let direct_matches = states_by_clean_name.get(search_terms[t_i])
        if (direct_matches) {
          for (let i = 0; i < direct_matches.length; i++) {
            if (year_frac >= direct_matches[i].start_year - 10 && year_frac <= direct_matches[i].stop_year + 10 && !candidates.includes(direct_matches[i])) {
              candidates.push(direct_matches[i])
              used_window_fallback = true
            }
          }
        }
      }
    }

    if (candidates.length > 0 && state_capitals_data) {
      candidates.sort((arg0_a, arg0_b) => {
        let a_info = state_capitals_data![arg0_a.state_id]
        let a_has_tl = a_info && !a_info.acapital && a_info.timeline && a_info.timeline.length > 0 ? 1 : 0
        let b_info = state_capitals_data![arg0_b.state_id]
        let b_has_tl = b_info && !b_info.acapital && b_info.timeline && b_info.timeline.length > 0 ? 1 : 0
        if (b_has_tl !== a_has_tl)
          return b_has_tl - a_has_tl

        let a_state = get_state ? get_state(arg0_a.state_id) : null
        let b_state = get_state ? get_state(arg0_b.state_id) : null
        let a_name_l = (a_state?.name || '').toLowerCase()
        let b_name_l = (b_state?.name || '').toLowerCase()
        let isSubState = (s: string) => (
          s.includes('occupation') ||
          s.includes('autonomous') ||
          s.includes('administration') ||
          s.includes('interim') ||
          s.includes('transitional') ||
          s.includes('rebel') ||
          s.includes('military')
        ) ? 1 : 0
        let a_sub = isSubState(a_name_l)
        let b_sub = isSubState(b_name_l)
        if (a_sub !== b_sub)
          return a_sub - b_sub

        let a_exact = search_terms.includes(a_name_l.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)/g, '').trim()) ? 1 : 0
        let b_exact = search_terms.includes(b_name_l.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)/g, '').trim()) ? 1 : 0
        return b_exact - a_exact
      })

      for (let k = 0; k < candidates.length; k++) {
        let candidate_info = state_capitals_data[candidates[k].state_id]
        if (candidate_info && (!candidate_info.acapital || !info)) {
          info = candidate_info
          matched_state_id = candidates[k].state_id
          if (!candidate_info.acapital)
            break
        }
      }
    }
  }

  effective_state_id = matched_state_id || state_id
  state = (effective_state_id !== undefined && get_state) ? get_state(effective_state_id) : null
  fill_color = state?.fill_color || (info as any)?.fill

  if (!info) {
    res_info = { fill_color: state?.fill_color, is_acapital: false, state_id: effective_state_id }
    capital_info_cache.set(cache_k, res_info)
    return res_info
  }

  if (info.acapital) {
    res_info = { fill_color: fill_color, is_acapital: true, state_id: effective_state_id }
    capital_info_cache.set(cache_k, res_info)
    return res_info
  }

  if (info.timeline && info.timeline.length > 0) {
    state_bbox = state?.bbox

    valid_timeline = []
    for (let i = 0; i < info.timeline.length; i++) {
      let iv = info.timeline[i]
      if (state_bbox) {
        let c_coords: [number, number] | null | undefined = (Array.isArray(iv.coords) && iv.coords.length >= 2) ? iv.coords : (iv.key ? getCityCoordsByKey(iv.key) : undefined)
        if (!c_coords && iv.city) {
          let by_name = findCityCoordsByName(iv.city, state?.country || state?.name)
          if (by_name?.coords)
            c_coords = by_name.coords
        }
        if (c_coords && !isCityCoordsInsideBbox(c_coords, state_bbox, 3.5))
          continue
      }
      valid_timeline.push(iv)
    }

    if (valid_timeline.length === 0) {
      res_info = { fill_color: fill_color, is_acapital: false, state_id: effective_state_id }
      capital_info_cache.set(cache_k, res_info)
      return res_info
    }

    for (let i = 0; i < valid_timeline.length; i++) {
      let iv = valid_timeline[i]
      if (year_frac >= iv.start_frac && year_frac <= iv.stop_frac) {
        let contemp: { coords?: [number, number]; key?: string } = iv.key ? getContemporaneousCityKey(iv.key, year_frac, iv.coords) : { coords: iv.coords, key: iv.key }
        let c_coords = contemp.coords || iv.coords || (iv.key ? getCityCoordsByKey(iv.key) : undefined)
        if (!c_coords && iv.city) {
          let by_name = findCityCoordsByName(iv.city, state?.country || state?.name)
          if (by_name?.coords) {
            c_coords = by_name.coords
            if (!contemp.key)
              contemp.key = by_name.key
          }
        }
        res_info = { cap_coords: c_coords ? [c_coords[0], c_coords[1]] : undefined, capkey: contemp.key, capname: iv.city, fill_color: fill_color, is_acapital: false, state_id: effective_state_id }
        capital_info_cache.set(cache_k, res_info)
        return res_info
      }
    }

    best_iv = valid_timeline[0]
    best_diff = Math.abs(year_frac - (best_iv.start_frac + best_iv.stop_frac) / 2)
    for (let i = 1; i < valid_timeline.length; i++) {
      let iv = valid_timeline[i]
      diff = Math.abs(year_frac - (iv.start_frac + iv.stop_frac) / 2)
      if (diff < best_diff) {
        best_diff = diff
        best_iv = iv
      }
    }
    let tl_tol = used_window_fallback ? 10 : 0.02
    if (year_frac < best_iv.start_frac - tl_tol || year_frac > best_iv.stop_frac + tl_tol) {
      res_info = { fill_color: fill_color, is_acapital: true, state_id: effective_state_id }
      capital_info_cache.set(cache_k, res_info)
      return res_info
    }

    let contemp_best: { coords?: [number, number]; key?: string } = best_iv.key ? getContemporaneousCityKey(best_iv.key, year_frac, best_iv.coords) : { coords: best_iv.coords, key: best_iv.key }
    let best_coords = contemp_best.coords || best_iv.coords || (best_iv.key ? getCityCoordsByKey(best_iv.key) : undefined)
    if (!best_coords && best_iv.city) {
      let by_name = findCityCoordsByName(best_iv.city, state?.country || state?.name)
      if (by_name?.coords) {
        best_coords = by_name.coords
        if (!contemp_best.key)
          contemp_best.key = by_name.key
      }
    }
    res_info = { cap_coords: best_coords ? [best_coords[0], best_coords[1]] : undefined, capkey: contemp_best.key, capname: best_iv.city, fill_color: fill_color, is_acapital: false, state_id: effective_state_id }
    capital_info_cache.set(cache_k, res_info)
    return res_info
  }

  res_info = { fill_color: fill_color, is_acapital: false, state_id: effective_state_id }
  capital_info_cache.set(cache_k, res_info)

  //Return statement
  return res_info
}


/**
 * Clears in-memory city and capital resolver caches.
 *
 * @returns {void}
 */
export let clearCityResolverCache = function (): void {
  capital_info_cache.clear()
  city_name_coords_cache.clear()
  contemp_city_cache.clear()
}
