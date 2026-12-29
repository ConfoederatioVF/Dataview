/**
 * Builds a deterministic 2K equirectangular 6-continent raster mask from Natural Earth
 * country polygons, strictly excluding Antarctica and assigning exposed prehistoric shelves
 * (Sundaland, Sahul, Doggerland, Beringia) and coastal pixels via nearest-continent BFS.
 *
 * @module core/server/overlay_graph_continent_mask
 */

import fs from 'fs'
import path from 'path'
import JSON5 from 'json5'
import { FilepathDefines } from './filepath_defines.ts'
import { computePackedScanlineSpans } from './raster_scanline.ts'

export interface ContinentMaskEntry {
  colour: string
  id: string
  name: string
}

export interface CompiledContinentRasterMask {
  continents: ContinentMaskEntry[]
  grid: Int8Array
  height: number
  width: number
}

let CONTINENT_MASK_H = 1080
let CONTINENT_MASK_W = 2160
let EXCLUDED_ANTARCTICA_CODE = -2
let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')
let UNASSIGNED_CELL_CODE = -1

let DEFAULT_CONTINENTS: ContinentMaskEntry[] = [
  { colour: '#f59e0b', id: 'africa', name: 'Africa' },
  { colour: '#ef4444', id: 'asia', name: 'Asia' },
  { colour: '#6366f1', id: 'europe', name: 'Europe' },
  { colour: '#0ea5e9', id: 'north_america', name: 'North America' },
  { colour: '#a855f7', id: 'oceania', name: 'Oceania' },
  { colour: '#10b981', id: 'south_america', name: 'South America' },
]


/**
 * Builds the 6-continent (`2160x1080`) lookup grid for Overlay Graph continental distribution,
 * strictly excluding Antarctica and sub-Antarctic islands.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {CompiledContinentRasterMask}
 */
export function buildContinentRasterMask (
  arg0_config_dir?: string
): CompiledContinentRasterMask {
  //Convert from parameters
  let config_dir = arg0_config_dir || path.join(PROJECT_ROOT, 'common')

  //Declare local instance variables
  let continents = loadContinentDefinitions(config_dir)
  let defines = FilepathDefines.get()
  let grid = new Int8Array(CONTINENT_MASK_W*CONTINENT_MASK_H)
  let id_to_idx = new Map<string, number>()
  let ne_path = defines.filepaths.natural_earth || path.join(PROJECT_ROOT, 'public', 'data', 'ne_50m_admin_0_countries.geojson')

  //Function body
  grid.fill(UNASSIGNED_CELL_CODE)
  for (let i = 0; i < continents.length; i++)
    id_to_idx.set(continents[i].id, i)

  //Mark entire Antarctic latitude band (lat < -60) as excluded barrier before polygon rasterisation
  for (let r = 0; r < CONTINENT_MASK_H; r++) {
    let lat = 90 - ((r + 0.5)/CONTINENT_MASK_H)*180
    if (lat < -60)
      grid.fill(EXCLUDED_ANTARCTICA_CODE, r*CONTINENT_MASK_W, (r + 1)*CONTINENT_MASK_W)
  }

  if (!fs.existsSync(ne_path)) {
    console.error(`[OverlayGraphContinentMask] Natural Earth GeoJSON missing at ${ne_path}.`)
    return { continents, grid, height: CONTINENT_MASK_H, width: CONTINENT_MASK_W }
  }

  let geojson = JSON.parse(fs.readFileSync(ne_path, 'utf-8'))
  let features: any[] = Array.isArray(geojson?.features) ? geojson.features : []

  for (let i = 0; i < features.length; i++) {
    let feat = features[i]
    let props = feat?.properties || {}
    let raw_cont = String(props.CONTINENT || '').trim()
    let feat_name = String(props.NAME || props.ADMIN || '').trim()
    let region_un = String(props.REGION_UN || '').trim()
    let spans = computePackedScanlineSpans(feat?.geometry, CONTINENT_MASK_W, CONTINENT_MASK_H)
    if (spans.length === 0)
      continue

    if (isExcludedAntarcticFeature(raw_cont, feat_name)) {
      paintSpansConstant(grid, spans, EXCLUDED_ANTARCTICA_CODE)
      continue
    }

    let base_id = resolveBaseContinentId(raw_cont, region_un)
    let base_cid = base_id ? id_to_idx.get(base_id) : undefined
    if (base_cid === undefined)
      continue

    for (let x = 0; x < spans.length; x += 3) {
      let r = spans[x]
      let lat = 90 - ((r + 0.5)/CONTINENT_MASK_H)*180
      if (lat < -60)
        continue

      let row_off = r*CONTINENT_MASK_W
      let c0 = spans[x + 1]
      let c1 = spans[x + 2]
      for (let c = c0; c <= c1; c++) {
        let lon = -180 + ((c + 0.5)/CONTINENT_MASK_W)*360
        let resolved_cid = resolveTranscontinentalPixel(feat_name, lat, lon, base_cid, id_to_idx)
        grid[row_off + c] = resolved_cid
      }
    }
  }

  dilateContinentsNearestNeighbour(grid, CONTINENT_MASK_W, CONTINENT_MASK_H)

  //Return statement
  return {
    continents,
    grid,
    height: CONTINENT_MASK_H,
    width: CONTINENT_MASK_W,
  }
}


/**
 * Runs a 4-connected horizontally-wrapping multi-source BFS to assign exposed prehistoric
 * continental shelves and coastal raster cells to their nearest inhabited continent without
 * ever crossing into excluded Antarctic barrier cells (`-2`).
 *
 * @param {Int8Array} arg0_grid
 * @param {number} arg1_w
 * @param {number} arg2_h
 *
 * @returns {void}
 */
function dilateContinentsNearestNeighbour (
  arg0_grid: Int8Array,
  arg1_w: number,
  arg2_h: number
): void {
  //Convert from parameters
  let grid = arg0_grid
  let h = arg2_h
  let w = arg1_w

  //Declare local instance variables
  let queue = new Int32Array(w*h)
  let q_head = 0
  let q_tail = 0

  //Function body
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] >= 0)
      queue[q_tail++] = i
  }

  for (; q_head < q_tail;) {
    let idx = queue[q_head++]
    let cid = grid[idx]
    let r = Math.floor(idx/w)
    let c = idx - r*w
    let row_off = r*w

    if (r > 0) {
      let up = idx - w
      if (grid[up] === UNASSIGNED_CELL_CODE) {
        grid[up] = cid
        queue[q_tail++] = up
      }
    }
    if (r < h - 1) {
      let dn = idx + w
      if (grid[dn] === UNASSIGNED_CELL_CODE) {
        grid[dn] = cid
        queue[q_tail++] = dn
      }
    }

    let left = row_off + (c === 0 ? w - 1 : c - 1)
    if (grid[left] === UNASSIGNED_CELL_CODE) {
      grid[left] = cid
      queue[q_tail++] = left
    }

    let right = row_off + (c === w - 1 ? 0 : c + 1)
    if (grid[right] === UNASSIGNED_CELL_CODE) {
      grid[right] = cid
      queue[q_tail++] = right
    }
  }
}


/**
 * Returns whether a Natural Earth feature represents Antarctica or uninhabited sub-Antarctic islands.
 *
 * @param {string} arg0_continent
 * @param {string} arg1_name
 *
 * @returns {boolean}
 */
export function isExcludedAntarcticFeature (arg0_continent: string, arg1_name: string): boolean {
  //Convert from parameters
  let continent = arg0_continent.toLowerCase()
  let name = arg1_name.toLowerCase()

  //Return statement
  return (
    continent === 'antarctica' ||
    name.includes('antarctic') ||
    name.includes('heard i.') ||
    name.includes('s. geo.')
  )
}


/**
 * Loads the 6 inhabited continent definitions from `common/overlay_graph/overlay_graph.json5`,
 * strictly filtering out Antarctica.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {ContinentMaskEntry[]}
 */
export function loadContinentDefinitions (arg0_config_dir: string): ContinentMaskEntry[] {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let cfg_path = path.join(config_dir, 'overlay_graph', 'overlay_graph.json5')

  //Guard clauses
  if (!fs.existsSync(cfg_path))
    return DEFAULT_CONTINENTS.slice()

  //Function body
  try {
    let parsed = JSON5.parse(fs.readFileSync(cfg_path, 'utf-8'))
    if (Array.isArray(parsed?.continents) && parsed.continents.length > 0) {
      let out: ContinentMaskEntry[] = []
      for (let i = 0; i < parsed.continents.length; i++) {
        let item = parsed.continents[i]
        let id = String(item?.id || '').toLowerCase().trim()
        if (!id || id === 'antarctica')
          continue
        out.push({
          colour: String(item?.colour || '#c82828').trim(),
          id,
          name: String(item?.name || id).trim(),
        })
      }
      if (out.length > 0)
        return out
    }
  } catch (arg0_err) {
    console.error('[OverlayGraphContinentMask] Failed reading continents from overlay_graph.json5:', arg0_err)
  }

  //Return statement
  return DEFAULT_CONTINENTS.slice()
}


/**
 * Paints packed `[row, c_start, c_end]` scanline spans into the grid with a constant code.
 *
 * @param {Int8Array} arg0_grid
 * @param {Int32Array} arg1_spans
 * @param {number} arg2_code
 *
 * @returns {void}
 */
function paintSpansConstant (
  arg0_grid: Int8Array,
  arg1_spans: Int32Array,
  arg2_code: number
): void {
  //Convert from parameters
  let code = arg2_code
  let grid = arg0_grid
  let spans = arg1_spans

  //Function body
  for (let i = 0; i < spans.length; i += 3) {
    let row_off = spans[i]*CONTINENT_MASK_W
    let c0 = spans[i + 1]
    let c1 = spans[i + 2]
    for (let c = c0; c <= c1; c++)
      grid[row_off + c] = code
  }
}


/**
 * Maps Natural Earth `CONTINENT` / `REGION_UN` labels to one of the 6 inhabited continent IDs.
 *
 * @param {string} arg0_raw_continent
 * @param {string} arg1_region_un
 *
 * @returns {string | null}
 */
export function resolveBaseContinentId (arg0_raw_continent: string, arg1_region_un: string): string | null {
  //Convert from parameters
  let raw_cont = arg0_raw_continent.toLowerCase()
  let region_un = arg1_region_un.toLowerCase()

  //Function body
  if (raw_cont === 'africa') return 'africa'
  if (raw_cont === 'asia') return 'asia'
  if (raw_cont === 'europe') return 'europe'
  if (raw_cont === 'north america') return 'north_america'
  if (raw_cont === 'oceania') return 'oceania'
  if (raw_cont === 'south america') return 'south_america'

  if (raw_cont === 'seven seas (open ocean)') {
    if (region_un === 'asia') return 'asia'
    if (region_un === 'africa') return 'africa'
    if (region_un === 'oceania') return 'oceania'
  }

  //Return statement
  return null
}


/**
 * Resolves transcontinental modern states (e.g. Russia, France, Turkey, Egypt, Indonesia, Spain,
 * Netherlands, USA, South Africa's sub-Antarctic islands) to their true physical continent per pixel.
 *
 * @param {string} arg0_name
 * @param {number} arg1_lat
 * @param {number} arg2_lon
 * @param {number} arg3_base_cid
 * @param {Map<string, number>} arg4_id_to_idx
 *
 * @returns {number}
 */
export function resolveTranscontinentalPixel (
  arg0_name: string,
  arg1_lat: number,
  arg2_lon: number,
  arg3_base_cid: number,
  arg4_id_to_idx: Map<string, number>
): number {
  //Convert from parameters
  let base_cid = arg3_base_cid
  let id_to_idx = arg4_id_to_idx
  let lat = arg1_lat
  let lon = arg2_lon
  let name = arg0_name

  //Declare local instance variables
  let lookup = (arg0_id: string): number => {
    let idx = id_to_idx.get(arg0_id)
    return idx !== undefined ? idx : base_cid
  }

  //Function body
  if (name === 'Russia') {
    if (lon >= 60 || lon < -160)
      return lookup('asia')
  } else if (name === 'France') {
    if (lon < -50 && lat < 10)
      return lookup('south_america')
    if (lon < -50 && lat >= 10)
      return lookup('north_america')
    if (lat < 0 && lon > 30 && lon < 65)
      return lookup('africa')
    if (lon > 120 || lon < -120)
      return lookup('oceania')
  } else if (name === 'Netherlands') {
    if (lon < -50 && lat < 25)
      return lookup('north_america')
  } else if (name === 'Spain') {
    if (lat < 30 && lon < -10)
      return lookup('africa')
  } else if (name === 'Turkey') {
    if (lon < 29.15 && lat > 40.05 + (lon - 26)*0.33)
      return lookup('europe')
  } else if (name === 'Egypt') {
    if (lat >= 27.7 && lon > 32.3 + Math.max(0, 30 - lat)*0.8)
      return lookup('asia')
  } else if (name === 'Indonesia') {
    if (lon >= 131)
      return lookup('oceania')
  } else if (name === 'United States of America') {
    if (lat < 25 && lon < -150)
      return lookup('oceania')
  } else if (name === 'South Africa') {
    if (lat < -45)
      return EXCLUDED_ANTARCTICA_CODE
  }

  //Return statement
  return base_cid
}
