import fs from 'fs'
import fsp from 'fs/promises'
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

export let NON_ASCII_RE = /[^\u0020-\u007E]/
export let city_coords_by_key: Map<string, CityCoordRecord> = new Map()
export let city_coords_by_norm_name: Map<string, CityCoordRecord[]> = new Map()
export let city_coords_spatial_grid: Map<string, CityCoordRecord[]> = new Map()

let city_coords_async_promise: Promise<void> | null = null
let city_coords_loaded = false
let city_coords_meta_loaded = false

/**
 * Loads and indexes all city coordinates from `all_cities_coords.json` and `00_capitals.json`,
 * deferring the full `city_metadata.json` dictionary lazily until `arg0_include_full_metadata` is requested.
 *
 * @param {boolean} [arg0_include_full_metadata=false]
 *
 * @returns {void}
 */
export let ensureCityCoordsLoaded = function (arg0_include_full_metadata: boolean = false): void {
  //Convert from parameters
  let include_full_metadata = arg0_include_full_metadata

  //Guard clauses
  if (city_coords_loaded && (!include_full_metadata || city_coords_meta_loaded))
    return

  //Declare local instance variables
  let coords_path = FilepathDefines.get().filepaths.stadester_coords
  let list: any[]
  let raw: any

  //Function body
  try {
    if (!city_coords_loaded) {
      city_coords_loaded = true
      if (fs.existsSync(coords_path)) {
        raw = JSON.parse(fs.readFileSync(coords_path, 'utf-8'))
        list = Object.values(raw)
        for (let i = 0; i < list.length; i++)
          indexCityCoordItem(list[i])
        registerStaticMicrostateCapitals()
      }
      let capitals_meta_path = FilepathDefines.get().root_folders.l_stad
        ? path.join(FilepathDefines.get().root_folders.l_stad, 'stadester_2.0', 'city_metadata', '00_capitals.json')
        : ''
      if (capitals_meta_path && fs.existsSync(capitals_meta_path)) {
        let raw_cap_m = JSON.parse(fs.readFileSync(capitals_meta_path, 'utf-8'))
        let cap_arr = Array.isArray(raw_cap_m) ? raw_cap_m : Object.values(raw_cap_m)
        for (let x = 0; x < cap_arr.length; x++)
          indexCityMetaItem(cap_arr[x], x)
      }
    }

    if (include_full_metadata && !city_coords_meta_loaded) {
      city_coords_meta_loaded = true
      let meta_path = FilepathDefines.get().filepaths.stadester_metadata
      if (meta_path && fs.existsSync(meta_path)) {
        let raw_meta = JSON.parse(fs.readFileSync(meta_path, 'utf-8'))
        let meta_arr = Array.isArray(raw_meta) ? raw_meta : Object.values(raw_meta)
        for (let x = 0; x < meta_arr.length; x++)
          indexCityMetaItem(meta_arr[x], x)
      }
    }
  } catch (arg0_err) {
    console.error('[AtlasBordersService] Error indexing all_cities_coords.json:', arg0_err)
  }

  //Return statement
  return
}

/**
 * Indexes a single city coordinate entry into key, normalised name, and 1-degree spatial buckets.
 *
 * @param {any} arg0_item
 *
 * @returns {void}
 */
export function indexCityCoordItem (arg0_item: any): void {
  //Convert from parameters
  let item = arg0_item

  //Guard clauses
  if (!item || !item.key || !Array.isArray(item.coords) || item.coords.length < 2)
    return

  //Declare local instance variables
  let rec: CityCoordRecord = {
    coords: [item.coords[0], item.coords[1]],
    country: item.country,
    key: item.key,
    name: item.name || '',
    other_names: item.other_names,
  }

  //Function body
  city_coords_by_key.set(item.key, rec)
  city_coords_by_key.set(item.key.toLowerCase().trim(), rec)

  let raw_nk = item.key.replace(/^(stadester|ghsl|oxford)-/i, '')
  let norm_key = (NON_ASCII_RE.test(raw_nk) ? raw_nk.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : raw_nk).toLowerCase().replace(/[^a-z0-9]/g, '')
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
    let n_norm = (NON_ASCII_RE.test(n_clean) ? n_clean.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : n_clean).replace(/[^a-z0-9]/g, '')
    let n_strip = n_norm.replace(/^(al|ar|ash|az|an|at|ad|el|er)/, '').replace(/h$/, '')

    let add_name = function (arg0_key: string) {
      if (!arg0_key)
        return
      let arr = city_coords_by_norm_name.get(arg0_key)
      if (!arr) {
        arr = [rec]
        city_coords_by_norm_name.set(arg0_key, arr)
      } else if (arr[arr.length - 1] !== rec && !arr.includes(rec)) {
        arr.push(rec)
      }
    }

    add_name(n_clean)
    add_name(n_norm)
    add_name(n_strip)
  }

  let cell_key = `${Math.floor(rec.coords[0])}_${Math.floor(rec.coords[1])}`
  let cell_bucket = city_coords_spatial_grid.get(cell_key)
  if (!cell_bucket) {
    cell_bucket = [rec]
    city_coords_spatial_grid.set(cell_key, cell_bucket)
  } else {
    cell_bucket.push(rec)
  }
}

/**
 * Indexes a single city metadata entry (including historical names) into key and normalised name maps.
 *
 * @param {any} arg0_m
 * @param {number} arg1_idx
 *
 * @returns {void}
 */
export function indexCityMetaItem (arg0_m: any, arg1_idx: number): void {
  //Convert from parameters
  let idx = arg1_idx
  let m = arg0_m

  //Guard clauses
  if (!m || !m.name || !Array.isArray(m.coords) || m.coords.length < 2)
    return

  //Declare local instance variables
  let m_key = m.key ? String(m.key) : `meta-${idx}`
  let m_names: string[]
  let m_rec: CityCoordRecord = {
    coords: [Number(m.coords[0]), Number(m.coords[1])],
    country: m.country ? String(m.country) : undefined,
    key: m_key,
    name: String(m.name),
    other_names: Array.isArray(m.other_names) ? m.other_names : undefined,
  }

  //Function body
  if (m.key) {
    city_coords_by_key.set(m_key, m_rec)
    city_coords_by_key.set(m_key.toLowerCase().trim(), m_rec)

    let raw_mk = m_key.replace(/^(stadester|ghsl|oxford)-/i, '')
    let norm_key = (NON_ASCII_RE.test(raw_mk) ? raw_mk.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : raw_mk).toLowerCase().replace(/[^a-z0-9]/g, '')
    if (norm_key && !city_coords_by_key.has(norm_key))
      city_coords_by_key.set(norm_key, m_rec)
  }
  m_names = [m_rec.name, ...(m_rec.other_names || [])]
  if (Array.isArray(m.historical_names)) {
    for (let y = 0; y < m.historical_names.length; y++) {
      let h_entry = m.historical_names[y]
      let h_name = typeof h_entry === 'string' ? h_entry : h_entry?.name
      if (h_name)
        m_names.push(String(h_name))
    }
  }
  for (let z = 0; z < m_names.length; z++) {
    let raw_z = String(m_names[z] || '')
    let n_clean = raw_z.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').trim().toLowerCase()
    let n_norm = (NON_ASCII_RE.test(n_clean) ? n_clean.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : n_clean).replace(/[^a-z0-9]/g, '')
    let n_stem = normalizeCapitalNameStem(raw_z)
    for (let k_cand of [n_clean, n_norm, n_stem]) {
      if (!k_cand)
        continue
      let arr = city_coords_by_norm_name.get(k_cand)
      if (!arr) {
        arr = [m_rec]
        city_coords_by_norm_name.set(k_cand, arr)
      } else if (arr[arr.length - 1] !== m_rec && !arr.includes(m_rec)) {
        arr.push(m_rec)
      }
    }
  }
}

/**
 * Reports whether the full `city_metadata.json` dictionary has already been loaded.
 *
 * @returns {boolean}
 */
export function isCityCoordsMetaLoaded (): boolean {
  //Return statement
  return city_coords_meta_loaded
}

/**
 * Registers static fallback microstate capital coordinate entries.
 *
 * @returns {void}
 */
export function registerStaticMicrostateCapitals (): void {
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
    let m_bucket = city_coords_spatial_grid.get('113_22') || []
    m_bucket.push(macau_rec)
    city_coords_spatial_grid.set('113_22', m_bucket)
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
    let v_bucket = city_coords_spatial_grid.get('9_47') || []
    v_bucket.push(vaduz_rec)
    city_coords_spatial_grid.set('9_47', v_bucket)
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
    let h_bucket = city_coords_spatial_grid.get('-3_49') || []
    h_bucket.push(helier_rec)
    city_coords_spatial_grid.set('-3_49', h_bucket)
  }
}

/**
 * Starts non-blocking background chunked indexing of `all_cities_coords.json` and `00_capitals.json`
 * so server boot resolves immediately without event-loop stalls.
 *
 * @returns {void}
 */
export function startCityCoordsBackgroundLoad (): void {
  //Guard clauses
  if (city_coords_loaded || city_coords_async_promise)
    return

  //Declare local instance variables
  let defines = FilepathDefines.get()

  //Function body
  city_coords_async_promise = (async () => {
    try {
      let coords_path = defines.filepaths.stadester_coords
      let raw_coords_str = await fsp.readFile(coords_path, 'utf-8').catch(() => '')
      if (!raw_coords_str || city_coords_loaded)
        return
      let parsed = JSON.parse(raw_coords_str)
      let list = Object.values(parsed) as any[]
      for (let i = 0; i < list.length; i++) {
        indexCityCoordItem(list[i])
        if ((i & 2047) === 2047)
          await new Promise<void>((arg0_r) => setImmediate(arg0_r))
      }
      registerStaticMicrostateCapitals()
      city_coords_loaded = true

      let capitals_meta_path = defines.root_folders.l_stad
        ? path.join(defines.root_folders.l_stad, 'stadester_2.0', 'city_metadata', '00_capitals.json')
        : ''
      if (capitals_meta_path && !city_coords_meta_loaded) {
        let raw_m = await fsp.readFile(capitals_meta_path, 'utf-8').catch(() => '')
        if (raw_m) {
          let parsed_m = JSON.parse(raw_m)
          let meta_arr = Array.isArray(parsed_m) ? parsed_m : Object.values(parsed_m)
          for (let x = 0; x < meta_arr.length; x++) {
            indexCityMetaItem(meta_arr[x], x)
            if ((x & 2047) === 2047)
              await new Promise<void>((arg0_r) => setImmediate(arg0_r))
          }
        }
      }
    } catch {
      //Fallback to synchronous load on demand
    } finally {
      city_coords_async_promise = null
    }
  })()
}
