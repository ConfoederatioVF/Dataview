/**
 * Deterministic high-resolution statistical region border geometry builder and cached HTTP wire service
 * for Graph Overlay (`world` 6-continent breakdown and all regional presets in `regional_presets.json5`).
 *
 * Uses the exact same Natural Earth ADM0 polygons, Atlas subadmin_v3 ADM1 polygons, explicit ADM1 exclusions,
 * and transcontinental splits as `overlay_graph_continent_mask.ts` and `overlay_graph_region_mask.ts`,
 * sealing dataset-mismatch slivers via morphological opening and extracting planar watertight topological
 * arcs so adjacent statistical subregions share identical smoothed borders without internal country clutter.
 *
 * @module core/server/overlay_graph_statistical_regions
 */

import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import {
  normaliseOverlayGraphRegionPreset,
  type OverlayGraphRegionPresetId,
} from '../framework/geopng/types.ts'
import { getSubadminV3Root } from './atlas_subadmin_store.ts'
import { FilepathDefines } from './filepath_defines.ts'
import { getSharedPolygonSources } from './overlay_graph_region_mask.ts'
import type { ServedOverlayGraphPayload } from './overlay_graph_service.ts'
import {
  type BBoxGridBounds,
  buildRegionalLandSubregionGrid,
  buildWorldLandContinentGrid,
  computeSubregionLabelPoints,
  type SubregionMeta,
} from './overlay_graph_statistical_regions_grid.ts'
import {
  assembleSubregionFeatures,
  buildDeduplicatedBorderArcs,
  extractPlanarTopologyArcs,
  type StatisticalBorderArc,
  type StatisticalRegionFeatureProperties,
  type StatisticalRegionGeoJsonFeature,
} from './overlay_graph_statistical_regions_topology.ts'

export type {
  StatisticalBorderArc,
  StatisticalRegionFeatureProperties,
  StatisticalRegionGeoJsonFeature,
}

export interface StatisticalRegionsPayload {
  arcs: StatisticalBorderArc[]
  features: StatisticalRegionGeoJsonFeature[]
  regionId: OverlayGraphRegionPresetId
  regionName: string
  type: 'FeatureCollection'
}

let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')

let statistical_regions_wire_cache = new Map<string, { etag: string; gzip_buf: Buffer; raw_buf: Buffer; sig: string }>()


/**
 * Builds the exact GeoJSON FeatureCollection and deduplicated border arcs for the statistical regions
 * used by Graph Overlay for `arg0_region_preset`.
 *
 * @param {OverlayGraphRegionPresetId | string | null | undefined} arg0_region_preset
 * @param {string} [arg1_config_dir]
 *
 * @returns {StatisticalRegionsPayload}
 */
export function buildStatisticalRegionsPayload (
  arg0_region_preset?: string | null,
  arg1_config_dir?: string
): StatisticalRegionsPayload {
  //Convert from parameters
  let config_dir = arg1_config_dir || path.join(PROJECT_ROOT, 'common')
  let region_id = normaliseOverlayGraphRegionPreset(arg0_region_preset)

  //Declare local instance variables
  let bounds: BBoxGridBounds
  let grid: Int8Array
  let region_name: string
  let sources = getSharedPolygonSources()
  let subregions: SubregionMeta[]

  //Function body
  if (region_id === 'world') {
    let built_world = buildWorldLandContinentGrid(config_dir, sources)
    bounds = built_world.bounds
    grid = built_world.grid
    region_name = 'World'
    subregions = built_world.subregions
  } else {
    let built_reg = buildRegionalLandSubregionGrid(region_id, config_dir, sources)
    if (!built_reg) {
      return {
        arcs: [],
        features: [],
        regionId: region_id,
        regionName: region_id,
        type: 'FeatureCollection',
      }
    }
    bounds = built_reg.bounds
    grid = built_reg.grid
    region_name = built_reg.region_name
    subregions = built_reg.subregions
  }

  //Normalise all excluded / ocean cells into -1 for watertight contour extraction
  let norm_grid = new Int8Array(grid.length)
  for (let i = 0; i < grid.length; i++)
    norm_grid[i] = grid[i] >= 0 ? grid[i] : -1

  let label_points = computeSubregionLabelPoints(norm_grid, bounds, subregions.length)
  let raw_arcs = extractPlanarTopologyArcs(norm_grid, bounds)
  let features = assembleSubregionFeatures(raw_arcs, subregions, label_points, region_id)
  let border_arcs = buildDeduplicatedBorderArcs(raw_arcs, subregions)

  //Return statement
  return {
    arcs: border_arcs,
    features,
    regionId: region_id,
    regionName: region_name,
    type: 'FeatureCollection',
  }
}


/**
 * Clears cached statistical regions HTTP wire payloads from RAM.
 *
 * @returns {void}
 */
export function clearStatisticalRegionsServerCache (): void {
  //Function body
  statistical_regions_wire_cache.clear()
}


/**
 * Returns a live cache-busting version token reflecting `regional_presets.json5`,
 * `overlay_graph.json5`, Natural Earth countries, and Atlas ADM1 polygons.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {string}
 */
export function getStatisticalRegionsVersionToken (arg0_config_dir?: string): string {
  //Convert from parameters
  let config_dir = arg0_config_dir || path.join(PROJECT_ROOT, 'common')

  //Return statement
  return computeStatisticalRegionsConfigSignature(config_dir)
}


/**
 * Returns the cached, gzipped HTTP wire payload and ETag for the statistical region borders of `arg0_region_preset`.
 *
 * @param {string | null | undefined} arg0_region_preset
 * @param {string} [arg1_config_dir]
 *
 * @returns {Promise<ServedOverlayGraphPayload>}
 */
export async function getOverlayGraphStatisticalRegionsWireAsync (
  arg0_region_preset?: string | null,
  arg1_config_dir?: string
): Promise<ServedOverlayGraphPayload> {
  //Convert from parameters
  let config_dir = arg1_config_dir || path.join(PROJECT_ROOT, 'common')
  let region_preset = normaliseOverlayGraphRegionPreset(arg0_region_preset)

  //Declare local instance variables
  let cache_key = `${config_dir}::${region_preset}`
  let cfg_sig = computeStatisticalRegionsConfigSignature(config_dir)
  let existing = statistical_regions_wire_cache.get(cache_key)

  //Guard clauses
  if (existing && existing.sig === cfg_sig) {
    return {
      etag: existing.etag,
      gzip_buf: existing.gzip_buf,
      raw_buf: existing.raw_buf,
    }
  }

  //Function body
  let payload = buildStatisticalRegionsPayload(region_preset, config_dir)
  let raw_buf = Buffer.from(JSON.stringify(payload), 'utf-8')
  let gzip_buf = zlib.gzipSync(raw_buf, { level: 6 })
  let etag = `"og-statreg-${region_preset}-${cfg_sig}"`

  if (statistical_regions_wire_cache.size >= 16) {
    let oldest = statistical_regions_wire_cache.keys().next().value
    if (oldest !== undefined)
      statistical_regions_wire_cache.delete(oldest)
  }
  statistical_regions_wire_cache.set(cache_key, { etag, gzip_buf, raw_buf, sig: cfg_sig })

  //Return statement
  return { etag, gzip_buf, raw_buf }
}


/**
 * Computes a compact mtime+size signature over `overlay_graph.json5`, `regional_presets.json5`,
 * Natural Earth ADM0 countries, and Atlas ADM1 archives so statistical region polygons always
 * reflect live changes to the underlying region definitions and geometries.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {string}
 */
function computeStatisticalRegionsConfigSignature (arg0_config_dir: string): string {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let defines = FilepathDefines.get(config_dir)
  let ne_path = defines.filepaths.natural_earth || path.join(PROJECT_ROOT, 'public', 'data', 'ne_50m_admin_0_countries.geojson')
  let adm1_meta = path.join(getSubadminV3Root(), 'adm1', 'meta.dvsb')
  let files = [
    path.join(config_dir, 'overlay_graph', 'overlay_graph.json5'),
    path.join(config_dir, 'overlay_graph', 'regional_presets.json5'),
    ne_path,
    adm1_meta,
  ]
  let parts: string[] = ['v2']

  //Function body
  for (let i = 0; i < files.length; i++) {
    try {
      let st = fs.statSync(files[i])
      parts.push(`${st.size}_${Math.round(st.mtimeMs)}`)
    } catch {
      parts.push('0')
    }
  }

  //Return statement
  return parts.join('-')
}
