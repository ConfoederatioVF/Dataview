/**
 * Deterministic polygon-based regional raster mask builder for Overlay Graph regional presets.
 *
 * Strictly constructs every regional mask from real Natural Earth country polygons
 * (`ne_50m_admin_0_countries.geojson`) and Atlas subadmin_v3 ADM1 province/state polygons
 * (`atlas_adm1`), with bounded coastal shelf dilation that never crosses foreign landmass
 * barriers. Zero bounding boxes, circles, or synthetic geometric cutoffs are used.
 *
 * @module core/server/overlay_graph_region_mask
 */

import fs from 'fs'
import path from 'path'
import JSON5 from 'json5'
import { decodeDeltaInt16ToFloat32 } from '../framework/atlas/dvsb_format.ts'
import {
  normaliseOverlayGraphRegionPreset,
  type OverlayGraphRegionPresetId,
} from '../framework/geopng/types.ts'
import { UfDate } from '../framework/utils/uf_date.ts'
import {
  loadSubadminLevel,
  getSubadminV3Root,
  wrapLoadedPage,
  type GeomLodArchive,
  type LoadedGeomPage,
  type LoadedSubadminLevel,
} from './atlas_subadmin_store.ts'
import { FilepathDefines } from './filepath_defines.ts'
import { computePackedScanlineSpans } from './raster_scanline.ts'

export interface RegionalSubregionDefinition {
  adm1Ids?: string[]
  colour: string
  excludeAdm1Ids?: string[]
  id: string
  name: string
  neCountries?: string[]
}

export interface RegionalPresetServerDefinition {
  extraTimelineSegments?: Array<{
    citiesOnly?: boolean
    end: number
    start: number
    step: number
  }>
  focalEra?: [number, number]
  id: OverlayGraphRegionPresetId
  includeAtlasKeyframesRange?: [number, number]
  isWorld?: boolean
  labelKey: string
  name: string
  shortLabelKey: string
  shortName: string
  subregions?: RegionalSubregionDefinition[]
}

export interface CompiledRegionalRasterMask {
  /** Subregion code per pixel (`0..subregions.length-1` inside region, `-1` ocean, `-2` excluded landmass). */
  grid: Int8Array
  height: number
  /** Packed `[row, c_start, c_end, ...]` spans covering all pixels inside the region (`grid >= 0`). */
  packed_spans: Int32Array
  region_id: OverlayGraphRegionPresetId
  /** Exact geodesic area in km² per pixel row `r` on this equirectangular grid. */
  row_pixel_area_km2: Float64Array
  subregions: Array<{ colour: string; id: string; name: string }>
  width: number
}

export interface SharedPolygonSources {
  adm1_by_id: Map<string, { coordinates: any; type: 'Polygon' | 'MultiPolygon' }>
  ne_by_iso: Map<string, any[]>
  ne_features: any[]
}

let EARTH_RADIUS_KM = 6371.0088
let EXCLUDED_LAND_CODE = -2
let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')
let UNASSIGNED_OCEAN_CODE = -1

interface CachedPolygonSourcesEntry {
  adm1_sig: string
  ne_sig: string
  sources: SharedPolygonSources
}

interface CachedRegionalPresetsEntry {
  mtime_ms: number
  presets: RegionalPresetServerDefinition[]
  size: number
}

let cached_polygon_sources_entry: CachedPolygonSourcesEntry | null = null
let cached_presets_by_dir = new Map<string, CachedRegionalPresetsEntry>()


/**
 * Clears cached Natural Earth / Atlas ADM1 polygon sources and parsed regional preset definitions
 * so subsequent statistical region masks and border overlays reflect live on-disk updates.
 *
 * @returns {void}
 */
export function clearRegionalMaskCaches (): void {
  //Function body
  cached_polygon_sources_entry = null
  cached_presets_by_dir.clear()
}


/**
 * Computes a compact `size:mtimeMs` signature for an on-disk file, or `'missing'`.
 *
 * @param {string} arg0_fp
 *
 * @returns {string}
 */
function statFileSig (arg0_fp: string): string {
  //Convert from parameters
  let fp = arg0_fp

  //Function body
  try {
    if (!fp || !fs.existsSync(fp))
      return 'missing'
    let st = fs.statSync(fp)
    return `${st.size}:${Math.round(st.mtimeMs)}`
  } catch {
    return 'missing'
  }
}


/**
 * Builds a deterministic equirectangular regional raster mask at `(arg1_width, arg2_height)`
 * strictly from Natural Earth country polygons and Atlas ADM1 province/state polygons.
 *
 * @param {OverlayGraphRegionPresetId} arg0_region_id
 * @param {number} [arg1_width=2160]
 * @param {number} [arg2_height=1080]
 * @param {string} [arg3_config_dir]
 *
 * @returns {CompiledRegionalRasterMask | null}
 */
export function buildRegionalRasterMask (
  arg0_region_id: OverlayGraphRegionPresetId,
  arg1_width: number = 2160,
  arg2_height: number = 1080,
  arg3_config_dir?: string
): CompiledRegionalRasterMask | null {
  //Convert from parameters
  let config_dir = arg3_config_dir || path.join(PROJECT_ROOT, 'common')
  let height = Math.max(60, Math.trunc(arg2_height))
  let region_id = normaliseOverlayGraphRegionPreset(arg0_region_id)
  let width = Math.max(120, Math.trunc(arg1_width))

  //Declare local instance variables
  let preset = getRegionalPresetDefinition(region_id, config_dir)

  //Guard clauses
  if (!preset || preset.isWorld || !Array.isArray(preset.subregions) || preset.subregions.length === 0)
    return null

  //Function body
  let sources = getSharedPolygonSources()
  let grid = new Int8Array(width*height)
  grid.fill(UNASSIGNED_OCEAN_CODE)

  //1. Paint all global land polygons (and polar Antarctic cap) as excluded barrier (`-2`) first
  for (let r = 0; r < height; r++) {
    let lat = 90 - ((r + 0.5)/height)*180
    if (lat < -60)
      grid.fill(EXCLUDED_LAND_CODE, r*width, (r + 1)*width)
  }
  for (let i = 0; i < sources.ne_features.length; i++) {
    let feat = sources.ne_features[i]
    let spans = computePackedScanlineSpans(feat?.geometry, width, height)
    if (spans.length > 0)
      paintSpansConstant(grid, width, spans, EXCLUDED_LAND_CODE)
  }

  //2. Paint each subregion's real Natural Earth country polygons and Atlas ADM1 polygons
  let subregions_meta: Array<{ colour: string; id: string; name: string }> = []
  let missing_adm1: string[] = []
  let missing_ne: string[] = []

  for (let s_idx = 0; s_idx < preset.subregions.length; s_idx++) {
    let sub = preset.subregions[s_idx]
    subregions_meta.push({
      colour: sub.colour,
      id: sub.id,
      name: sub.name,
    })

    if (Array.isArray(sub.neCountries)) {
      for (let i = 0; i < sub.neCountries.length; i++) {
        let code = String(sub.neCountries[i] || '').toUpperCase().trim()
        let geoms = sources.ne_by_iso.get(code)
        if (!geoms || geoms.length === 0) {
          missing_ne.push(code)
          continue
        }
        for (let g = 0; g < geoms.length; g++) {
          let spans = computePackedScanlineSpans(geoms[g], width, height)
          if (spans.length > 0)
            paintSpansConstant(grid, width, spans, s_idx)
        }
      }
    }

    if (Array.isArray(sub.adm1Ids)) {
      for (let i = 0; i < sub.adm1Ids.length; i++) {
        let aid = String(sub.adm1Ids[i] || '').trim()
        let geom = sources.adm1_by_id.get(aid)
        if (!geom) {
          missing_adm1.push(aid)
          continue
        }
        let spans = computePackedScanlineSpans(geom, width, height)
        if (spans.length > 0)
          paintSpansConstant(grid, width, spans, s_idx)
      }
    }
  }

  //3. Apply explicit ADM1 exclusions (e.g. Canary Islands from Spain in Europe; Sinai from Egypt in Africa)
  for (let s_idx = 0; s_idx < preset.subregions.length; s_idx++) {
    let sub = preset.subregions[s_idx]
    if (!Array.isArray(sub.excludeAdm1Ids))
      continue
    for (let i = 0; i < sub.excludeAdm1Ids.length; i++) {
      let ex_id = String(sub.excludeAdm1Ids[i] || '').trim()
      let geom = sources.adm1_by_id.get(ex_id)
      if (!geom)
        continue
      let spans = computePackedScanlineSpans(geom, width, height)
      if (spans.length > 0)
        paintSpansConstant(grid, width, spans, EXCLUDED_LAND_CODE)
    }
  }

  if (missing_ne.length > 0)
    console.error(`[OverlayGraphRegionMask] Missing NE50m ADM0_A3 codes for '${region_id}': ${missing_ne.join(', ')}`)
  if (missing_adm1.length > 0)
    console.error(`[OverlayGraphRegionMask] Missing Atlas ADM1 IDs for '${region_id}': ${missing_adm1.join(', ')}`)

  //4. Bounded coastal/shelf BFS dilation into unassigned ocean cells only (never crossing `-2` foreign land)
  let max_steps = Math.max(4, Math.round((width/2160)*6))
  dilateCoastalShelfBounded(grid, width, height, max_steps)

  let packed_spans = packMaskSpans(grid, width, height)
  let row_pixel_area_km2 = computeRowPixelAreasKm2(width, height)

  //Return statement
  return {
    grid,
    height,
    packed_spans,
    region_id,
    row_pixel_area_km2,
    subregions: subregions_meta,
    width,
  }
}


/**
 * Clips packed `[row, c_start, c_end, ...]` polity scanline spans strictly against a regional mask.
 *
 * @param {Int32Array} arg0_spans
 * @param {CompiledRegionalRasterMask} arg1_mask
 *
 * @returns {{ clipped_spans: Int32Array; inside_area_km2: number; inside_pixels: number; total_pixels: number }}
 */
export function clipSpansToRegionMask (
  arg0_spans: Int32Array,
  arg1_mask: CompiledRegionalRasterMask
): {
  clipped_spans: Int32Array
  inside_area_km2: number
  inside_pixels: number
  total_pixels: number
} {
  //Convert from parameters
  let mask = arg1_mask
  let spans = arg0_spans

  //Declare local instance variables
  let grid = mask.grid
  let h = mask.height
  let inside_area = 0
  let inside_pixels = 0
  let out: number[] = []
  let row_areas = mask.row_pixel_area_km2
  let total_pixels = 0
  let w = mask.width

  //Function body
  for (let i = 0; i < spans.length; i += 3) {
    let r = spans[i]
    if (r < 0 || r >= h)
      continue
    let c0 = Math.max(0, spans[i + 1])
    let c1 = Math.min(w - 1, spans[i + 2])
    if (c0 > c1)
      continue

    total_pixels += (c1 - c0 + 1)
    let row_off = r*w
    let row_pix_area = row_areas[r]
    let run_start = -1

    for (let c = c0; c <= c1; c++) {
      if (grid[row_off + c] >= 0) {
        if (run_start === -1)
          run_start = c
      } else if (run_start !== -1) {
        let run_len = c - run_start
        out.push(r, run_start, c - 1)
        inside_pixels += run_len
        inside_area += run_len*row_pix_area
        run_start = -1
      }
    }

    if (run_start !== -1) {
      let run_len = (c1 + 1) - run_start
      out.push(r, run_start, c1)
      inside_pixels += run_len
      inside_area += run_len*row_pix_area
    }
  }

  //Return statement
  return {
    clipped_spans: out.length > 0 ? Int32Array.from(out) : new Int32Array(0),
    inside_area_km2: Math.round(inside_area),
    inside_pixels,
    total_pixels,
  }
}


/**
 * Resolves the on-disk cache directory for an Overlay Graph regional preset.
 * World resolves to `data/0.socials/overlay_graph/`; regional presets resolve
 * to `data/0.socials/overlay_graph/presets/<region_preset>/`.
 *
 * @param {string | null | undefined} [arg0_region_preset='world']
 *
 * @returns {string}
 */
export function getOverlayGraphCacheDir (arg0_region_preset?: string | null): string {
  //Convert from parameters
  let preset = normaliseOverlayGraphRegionPreset(arg0_region_preset)

  //Declare local instance variables
  let defines = FilepathDefines.get()
  let base_dir = defines.root_folders.l_overlay_graph || path.join(PROJECT_ROOT, 'data', '0.socials', 'overlay_graph')

  //Return statement
  return preset === 'world' ? base_dir : path.join(base_dir, 'presets', preset)
}


/**
 * Returns a single regional preset server definition by ID, or `null` if unknown.
 *
 * @param {string | null | undefined} arg0_region_id
 * @param {string} [arg1_config_dir]
 *
 * @returns {RegionalPresetServerDefinition | null}
 */
export function getRegionalPresetDefinition (
  arg0_region_id?: string | null,
  arg1_config_dir?: string
): RegionalPresetServerDefinition | null {
  //Convert from parameters
  let config_dir = arg1_config_dir || path.join(PROJECT_ROOT, 'common')
  let region_id = normaliseOverlayGraphRegionPreset(arg0_region_id)

  //Declare local instance variables
  let all_presets = loadRegionalPresetDefinitions(config_dir)

  //Function body
  for (let i = 0; i < all_presets.length; i++) {
    if (all_presets[i].id === region_id)
      return all_presets[i]
  }

  //Return statement
  return null
}


/**
 * Tests whether a geographic `(lat, lon)` coordinate falls inside the compiled regional polygon mask.
 *
 * @param {number} arg0_lat
 * @param {number} arg1_lon
 * @param {CompiledRegionalRasterMask} arg2_mask
 *
 * @returns {boolean}
 */
export function isCoordInRegionMask (
  arg0_lat: number,
  arg1_lon: number,
  arg2_mask: CompiledRegionalRasterMask
): boolean {
  //Convert from parameters
  let lat = arg0_lat
  let lon = arg1_lon
  let mask = arg2_mask

  //Guard clauses
  if (!Number.isFinite(lat) || !Number.isFinite(lon))
    return false

  //Declare local instance variables
  let norm_lon = ((((lon + 180)%360) + 360)%360) - 180
  let col = Math.max(0, Math.min(mask.width - 1, Math.floor(((norm_lon + 180)/360)*mask.width)))
  let row = Math.max(0, Math.min(mask.height - 1, Math.floor(((90 - lat)/180)*mask.height)))

  //Return statement
  return mask.grid[row*mask.width + col] >= 0
}


/**
 * Loads all regional preset definitions from `common/overlay_graph/regional_presets.json5`.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {RegionalPresetServerDefinition[]}
 */
export function loadRegionalPresetDefinitions (
  arg0_config_dir?: string
): RegionalPresetServerDefinition[] {
  //Convert from parameters
  let config_dir = arg0_config_dir || path.join(PROJECT_ROOT, 'common')

  //Declare local instance variables
  let cached = cached_presets_by_dir.get(config_dir)
  let cfg_path = path.join(config_dir, 'overlay_graph', 'regional_presets.json5')
  let file_mtime = 0
  let file_size = 0

  //Function body
  if (fs.existsSync(cfg_path)) {
    try {
      let st = fs.statSync(cfg_path)
      file_mtime = Math.round(st.mtimeMs)
      file_size = st.size
    } catch {}
  }

  if (cached && cached.mtime_ms === file_mtime && cached.size === file_size)
    return cached.presets

  let out: RegionalPresetServerDefinition[] = []
  if (fs.existsSync(cfg_path)) {
    try {
      let parsed = JSON5.parse(fs.readFileSync(cfg_path, 'utf-8'))
      if (Array.isArray(parsed?.presets))
        out = parsed.presets as RegionalPresetServerDefinition[]
    } catch (arg0_err) {
      console.error('[OverlayGraphRegionMask] Failed parsing regional_presets.json5:', arg0_err)
    }
  }
  cached_presets_by_dir.set(config_dir, { mtime_ms: file_mtime, presets: out, size: file_size })

  //Return statement
  return out
}


/**
 * Precomputes exact spherical cell surface area (km²) for each latitude row `r` on a `W x H` equirectangular grid.
 *
 * @param {number} arg0_width
 * @param {number} arg1_height
 *
 * @returns {Float64Array}
 */
function computeRowPixelAreasKm2 (arg0_width: number, arg1_height: number): Float64Array {
  //Convert from parameters
  let height = arg1_height
  let width = arg0_width

  //Declare local instance variables
  let d_lon_rad = (2*Math.PI)/width
  let factor = EARTH_RADIUS_KM*EARTH_RADIUS_KM*d_lon_rad
  let out = new Float64Array(height)

  //Function body
  for (let r = 0; r < height; r++) {
    let lat_top = (90 - (r/height)*180)*(Math.PI/180)
    let lat_bot = (90 - ((r + 1)/height)*180)*(Math.PI/180)
    out[r] = Math.abs(factor*(Math.sin(lat_top) - Math.sin(lat_bot)))
  }

  //Return statement
  return out
}


/**
 * Decodes a single ADM1 geometry from resident DVSB pages into a GeoJSON Polygon or MultiPolygon.
 *
 * @param {GeomLodArchive} arg0_arch
 * @param {LoadedGeomPage[]} arg1_pages
 * @param {number} arg2_gid
 *
 * @returns {{ coordinates: any; type: 'Polygon' | 'MultiPolygon' } | null}
 */
function decodeAdm1Geometry (
  arg0_arch: GeomLodArchive,
  arg1_pages: LoadedGeomPage[],
  arg2_gid: number
): { coordinates: any; type: 'Polygon' | 'MultiPolygon' } | null {
  //Convert from parameters
  let arch = arg0_arch
  let gid = arg2_gid
  let pages = arg1_pages

  //Declare local instance variables
  let pid = arch.geom_page_id[gid]
  let page = pages[pid]

  //Guard clauses
  if (!page)
    return null

  //Function body
  let word_off = arch.geom_page_off[gid] >>> 2
  let pc = arch.geom_poly_count[gid]
  let rc = arch.geom_ring_count[gid]
  let vc = arch.geom_vert_count[gid]
  let d_bytes = arch.geom_delta_bytes[gid]
  let r_word = word_off + pc
  let v_i16_start = (r_word + rc) << 1
  let delta_i16 = page.i16.subarray(v_i16_start, v_i16_start + (d_bytes >>> 1))
  let decoded_verts = decodeDeltaInt16ToFloat32(delta_i16, vc)
  let v_cursor = 0
  let polys: number[][][][] = new Array(pc)

  for (let p = 0; p < pc; p++) {
    let num_rings = page.u32[word_off + p]
    let rings: number[][][] = new Array(num_rings)
    for (let r = 0; r < num_rings; r++) {
      let nv = page.u32[r_word++]
      let ring: number[][] = new Array(nv)
      for (let v = 0; v < nv; v++)
        ring[v] = [decoded_verts[v_cursor++], decoded_verts[v_cursor++]]
      rings[r] = ring
    }
    polys[p] = rings
  }

  //Return statement
  return (pc === 1)
    ? { coordinates: polys[0] || [], type: 'Polygon' }
    : { coordinates: polys, type: 'MultiPolygon' }
}


/**
 * Runs a bounded multi-source 4-connected BFS into ocean pixels (`-1`) only so coastal islands,
 * ports, and prehistoric shelves belong to their bordering region while never crossing excluded
 * foreign landmasses (`-2`).
 *
 * @param {Int8Array} arg0_grid
 * @param {number} arg1_width
 * @param {number} arg2_height
 * @param {number} arg3_max_steps
 *
 * @returns {void}
 */
function dilateCoastalShelfBounded (
  arg0_grid: Int8Array,
  arg1_width: number,
  arg2_height: number,
  arg3_max_steps: number
): void {
  //Convert from parameters
  let grid = arg0_grid
  let h = arg2_height
  let max_steps = Math.max(0, Math.trunc(arg3_max_steps))
  let w = arg1_width

  //Guard clauses
  if (max_steps <= 0)
    return

  //Declare local instance variables
  let dist = new Uint8Array(w*h)
  let queue = new Int32Array(w*h)
  let q_head = 0
  let q_tail = 0

  //Function body
  //Seed BOTH included region cells (`>= 0`) and excluded foreign landmass cells (`-2`) simultaneously
  //so narrow channels split cleanly at their maritime median line and foreign coastlines never get absorbed.
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] !== UNASSIGNED_OCEAN_CODE) {
      queue[q_tail++] = i
      dist[i] = 1
    }
  }

  for (; q_head < q_tail;) {
    let idx = queue[q_head++]
    let d = dist[idx]
    if (d > max_steps)
      continue
    let code = grid[idx]
    let next_d = d + 1
    let r = Math.floor(idx/w)
    let c = idx - r*w
    let row_off = r*w

    if (r > 0) {
      let up = idx - w
      if (grid[up] === UNASSIGNED_OCEAN_CODE) {
        grid[up] = code
        dist[up] = next_d
        queue[q_tail++] = up
      }
    }
    if (r < h - 1) {
      let dn = idx + w
      if (grid[dn] === UNASSIGNED_OCEAN_CODE) {
        grid[dn] = code
        dist[dn] = next_d
        queue[q_tail++] = dn
      }
    }

    let left = row_off + (c === 0 ? w - 1 : c - 1)
    if (grid[left] === UNASSIGNED_OCEAN_CODE) {
      grid[left] = code
      dist[left] = next_d
      queue[q_tail++] = left
    }

    let right = row_off + (c === w - 1 ? 0 : c + 1)
    if (grid[right] === UNASSIGNED_OCEAN_CODE) {
      grid[right] = code
      dist[right] = next_d
      queue[q_tail++] = right
    }
  }
}


/**
 * Lazily loads and caches Natural Earth country geometries and Atlas ADM1 2024 geometries.
 *
 * @returns {SharedPolygonSources}
 */
export function getSharedPolygonSources (): SharedPolygonSources {
  //Declare local instance variables
  let defines = FilepathDefines.get()
  let adm1_meta_path = path.join(getSubadminV3Root(), 'adm1', 'meta.dvsb')
  let ne_path = defines.filepaths.natural_earth || path.join(PROJECT_ROOT, 'public', 'data', 'ne_50m_admin_0_countries.geojson')
  let adm1_sig = statFileSig(adm1_meta_path)
  let ne_sig = statFileSig(ne_path)

  //Guard clauses
  if (
    cached_polygon_sources_entry &&
    cached_polygon_sources_entry.adm1_sig === adm1_sig &&
    cached_polygon_sources_entry.ne_sig === ne_sig
  )
    return cached_polygon_sources_entry.sources

  let adm1_by_id = new Map<string, { coordinates: any; type: 'Polygon' | 'MultiPolygon' }>()
  let ne_by_iso = new Map<string, any[]>()
  let ne_features: any[] = []

  //Function body
  if (fs.existsSync(ne_path)) {
    let geojson = JSON.parse(fs.readFileSync(ne_path, 'utf-8'))
    ne_features = Array.isArray(geojson?.features) ? geojson.features : []
    for (let i = 0; i < ne_features.length; i++) {
      let feat = ne_features[i]
      let code = String(feat?.properties?.ADM0_A3 || '').toUpperCase().trim()
      if (!code || !feat?.geometry)
        continue
      let list = ne_by_iso.get(code)
      if (!list) {
        list = []
        ne_by_iso.set(code, list)
      }
      list.push(feat.geometry)
    }
  }

  let adm1: LoadedSubadminLevel | null = loadSubadminLevel('adm1')
  if (adm1 && adm1.geom_archives.length > 0) {
    let lod = Math.min(1, adm1.geom_archives.length - 1)
    let arch = adm1.geom_archives[lod]
    let pages: LoadedGeomPage[] = new Array(arch.page_count)
    if (arch.resident_pages && arch.resident_pages.length === arch.page_count) {
      pages = arch.resident_pages
    } else if (arch.page_count > 0) {
      let data_start = arch.page_file_off[0]
      let last_end = arch.page_file_off[arch.page_count - 1] + arch.page_byte_len[arch.page_count - 1]
      let total_len = last_end - data_start
      let all_buf = Buffer.from(new ArrayBuffer(total_len))
      let fd = fs.openSync(arch.file_path, 'r')
      try {
        let read_pos = 0
        for (; read_pos < total_len;) {
          let n = fs.readSync(fd, all_buf, read_pos, total_len - read_pos, data_start + read_pos)
          if (n <= 0)
            break
          read_pos += n
        }
      } finally {
        fs.closeSync(fd)
      }
      for (let p = 0; p < arch.page_count; p++) {
        let rel = arch.page_file_off[p] - data_start
        pages[p] = wrapLoadedPage(all_buf.subarray(rel, rel + arch.page_byte_len[p]))
      }
    }

    let ts_2024 = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year: 2024 })
    for (let eidx = 0; eidx < adm1.ent_count; eidx++) {
      if (ts_2024 < adm1.ent_start_ts[eidx] || ts_2024 >= adm1.ent_end_ts[eidx])
        continue
      let kf0 = adm1.ent_kf_start[eidx]
      let kf1 = adm1.ent_kf_start[eidx + 1]
      let active_k = -1
      for (let k = kf1 - 1; k >= kf0; k--) {
        if (adm1.kf_start_ts[k] <= ts_2024) {
          active_k = k
          break
        }
      }
      if (active_k === -1)
        continue
      let gid = adm1.kf_geom_idx[active_k]
      if (gid < 0)
        continue
      let id_si = adm1.ent_id_str_idx[eidx]
      let eid_str = adm1.str_bytes.toString('utf8', adm1.str_offsets[id_si], adm1.str_offsets[id_si + 1]).trim()
      if (!eid_str)
        continue
      let geom = decodeAdm1Geometry(arch, pages, gid)
      if (geom)
        adm1_by_id.set(eid_str, geom)
    }
  }

  let built_sources: SharedPolygonSources = { adm1_by_id, ne_by_iso, ne_features }
  cached_polygon_sources_entry = {
    adm1_sig,
    ne_sig,
    sources: built_sources,
  }

  //Return statement
  return built_sources
}


/**
 * Packs all included pixels (`grid >= 0`) into `[row, c_start, c_end, ...]` scanline spans.
 *
 * @param {Int8Array} arg0_grid
 * @param {number} arg1_width
 * @param {number} arg2_height
 *
 * @returns {Int32Array}
 */
function packMaskSpans (
  arg0_grid: Int8Array,
  arg1_width: number,
  arg2_height: number
): Int32Array {
  //Convert from parameters
  let grid = arg0_grid
  let h = arg2_height
  let w = arg1_width

  //Declare local instance variables
  let out: number[] = []

  //Function body
  for (let r = 0; r < h; r++) {
    let row_off = r*w
    let run_start = -1
    for (let c = 0; c < w; c++) {
      if (grid[row_off + c] >= 0) {
        if (run_start === -1)
          run_start = c
      } else if (run_start !== -1) {
        out.push(r, run_start, c - 1)
        run_start = -1
      }
    }
    if (run_start !== -1)
      out.push(r, run_start, w - 1)
  }

  //Return statement
  return out.length > 0 ? Int32Array.from(out) : new Int32Array(0)
}


/**
 * Paints packed `[row, c_start, c_end]` scanline spans into a raster grid with a constant code.
 *
 * @param {Int8Array} arg0_grid
 * @param {number} arg1_width
 * @param {Int32Array} arg2_spans
 * @param {number} arg3_code
 *
 * @returns {void}
 */
function paintSpansConstant (
  arg0_grid: Int8Array,
  arg1_width: number,
  arg2_spans: Int32Array,
  arg3_code: number
): void {
  //Convert from parameters
  let code = arg3_code
  let grid = arg0_grid
  let spans = arg2_spans
  let w = arg1_width

  //Function body
  for (let i = 0; i < spans.length; i += 3) {
    let row_off = spans[i]*w
    let c0 = spans[i + 1]
    let c1 = spans[i + 2]
    for (let c = c0; c <= c1; c++)
      grid[row_off + c] = code
  }
}
