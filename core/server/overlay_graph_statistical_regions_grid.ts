/**
 * High-resolution land-only label grid rasterisation, dataset alignment sliver sealing,
 * and pole-of-inaccessibility label placement for Graph Overlay statistical regions.
 *
 * @module core/server/overlay_graph_statistical_regions_grid
 */

import type { OverlayGraphRegionPresetId } from '../framework/geopng/types.ts'
import { computeGeometryBBox } from './atlas_geometry_utils.ts'
import {
  isExcludedAntarcticFeature,
  loadContinentDefinitions,
  resolveBaseContinentId,
  resolveTranscontinentalPixel,
} from './overlay_graph_continent_mask.ts'
import {
  getRegionalPresetDefinition,
  type SharedPolygonSources,
} from './overlay_graph_region_mask.ts'

export interface BBoxGridBounds {
  deg_per_px: number
  height: number
  max_lat: number
  max_lng: number
  min_lat: number
  min_lng: number
  width: number
}

export interface SubregionMeta {
  colour: string
  id: string
  name: string
}

let EXCLUDED_LAND_CODE = -2
let EXPLICIT_EXCLUDED_CODE = -3
let UNASSIGNED_OCEAN_CODE = -1


/**
 * Builds a tight-bbox high-resolution land-only label grid for a non-world regional preset,
 * applying exact `neCountries`, `adm1Ids`, and `excludeAdm1Ids` rules and sealing NE50m/ADM1 slivers.
 *
 * @param {OverlayGraphRegionPresetId} arg0_region_id
 * @param {string} arg1_config_dir
 * @param {SharedPolygonSources} arg2_sources
 *
 * @returns {{ bounds: BBoxGridBounds; grid: Int8Array; region_name: string; subregions: SubregionMeta[] } | null}
 */
export function buildRegionalLandSubregionGrid (
  arg0_region_id: OverlayGraphRegionPresetId,
  arg1_config_dir: string,
  arg2_sources: SharedPolygonSources
): { bounds: BBoxGridBounds; grid: Int8Array; region_name: string; subregions: SubregionMeta[] } | null {
  //Convert from parameters
  let config_dir = arg1_config_dir
  let region_id = arg0_region_id
  let sources = arg2_sources

  //Declare local instance variables
  let preset = getRegionalPresetDefinition(region_id, config_dir)

  //Guard clauses
  if (!preset || preset.isWorld || !Array.isArray(preset.subregions) || preset.subregions.length === 0)
    return null

  //Function body
  let max_lat = -Infinity
  let max_lng = -Infinity
  let min_lat = Infinity
  let min_lng = Infinity
  let subregions: SubregionMeta[] = []
  let sub_geoms: Array<any[]> = new Array(preset.subregions.length)

  for (let s_idx = 0; s_idx < preset.subregions.length; s_idx++) {
    let sub = preset.subregions[s_idx]
    let geoms: any[] = []
    subregions.push({
      colour: sub.colour,
      id: sub.id,
      name: sub.name,
    })

    if (Array.isArray(sub.neCountries)) {
      for (let i = 0; i < sub.neCountries.length; i++) {
        let code = String(sub.neCountries[i] || '').toUpperCase().trim()
        let list = sources.ne_by_iso.get(code)
        if (!list)
          continue
        for (let x = 0; x < list.length; x++)
          geoms.push(list[x])
      }
    }

    if (Array.isArray(sub.adm1Ids)) {
      for (let i = 0; i < sub.adm1Ids.length; i++) {
        let aid = String(sub.adm1Ids[i] || '').trim()
        let geom = sources.adm1_by_id.get(aid)
        if (geom)
          geoms.push(geom)
      }
    }

    sub_geoms[s_idx] = geoms
    for (let i = 0; i < geoms.length; i++) {
      let bb = computeGeometryBBox(geoms[i])
      if (bb[0] < min_lng) min_lng = bb[0]
      if (bb[1] < min_lat) min_lat = bb[1]
      if (bb[2] > max_lng) max_lng = bb[2]
      if (bb[3] > max_lat) max_lat = bb[3]
    }
  }

  if (!Number.isFinite(min_lng) || !Number.isFinite(min_lat))
    return null

  let pad_deg = 2.0
  min_lng = Math.max(-180, Math.floor((min_lng - pad_deg)*2)/2)
  max_lng = Math.min(180, Math.ceil((max_lng + pad_deg)*2)/2)
  min_lat = Math.max(-85, Math.floor((min_lat - pad_deg)*2)/2)
  max_lat = Math.min(85, Math.ceil((max_lat + pad_deg)*2)/2)

  let span_lng = Math.max(1, max_lng - min_lng)
  let span_lat = Math.max(1, max_lat - min_lat)
  let deg_per_px = Math.max(0.014, Math.min(0.036, Math.max(span_lng, span_lat)/2200))
  let width = Math.max(120, Math.min(2600, Math.round(span_lng/deg_per_px)))
  let height = Math.max(120, Math.min(2600, Math.round(span_lat/deg_per_px)))
  let bounds: BBoxGridBounds = {
    deg_per_px: Math.max(span_lng/width, span_lat/height),
    height,
    max_lat,
    max_lng,
    min_lat,
    min_lng,
    width,
  }

  let grid = new Int8Array(width*height)
  grid.fill(UNASSIGNED_OCEAN_CODE)

  //1. Paint intersecting global Natural Earth land as excluded land barrier (-2)
  for (let i = 0; i < sources.ne_features.length; i++) {
    let geom = sources.ne_features[i]?.geometry
    if (!geom)
      continue
    let bb = computeGeometryBBox(geom)
    if (bb[2] < min_lng || bb[0] > max_lng || bb[3] < min_lat || bb[1] > max_lat)
      continue
    rasteriseGeometryToBBoxGrid(geom, bounds, grid, EXCLUDED_LAND_CODE)
  }

  //2. Paint each subregion's real polygons
  for (let s_idx = 0; s_idx < sub_geoms.length; s_idx++) {
    let geoms = sub_geoms[s_idx]
    for (let i = 0; i < geoms.length; i++)
      rasteriseGeometryToBBoxGrid(geoms[i], bounds, grid, s_idx)
  }

  //3. Apply explicit ADM1 exclusions with distinct sentinel (-3) so morphological sliver closing never seals them
  for (let s_idx = 0; s_idx < preset.subregions.length; s_idx++) {
    let sub = preset.subregions[s_idx]
    if (!Array.isArray(sub.excludeAdm1Ids))
      continue
    for (let i = 0; i < sub.excludeAdm1Ids.length; i++) {
      let ex_id = String(sub.excludeAdm1Ids[i] || '').trim()
      let geom = sources.adm1_by_id.get(ex_id)
      if (geom)
        rasteriseGeometryToBBoxGrid(geom, bounds, grid, EXPLICIT_EXCLUDED_CODE)
    }
  }

  //4. Seal microscopic NE50m/ADM1 alignment slivers sandwiched between included polygons without touching real foreign borders
  let close_radius = Math.max(2, Math.min(5, Math.round(0.09/bounds.deg_per_px)))
  sealDatasetAlignmentSlivers(grid, width, height, close_radius)

  //Return statement
  return {
    bounds,
    grid,
    region_name: preset.name,
    subregions,
  }
}


/**
 * Builds the land-only 6-continent label grid (`3600×1800`) matching `overlay_graph_continent_mask.ts`
 * (including exact transcontinental splits and Antarctica exclusion) without ocean BFS dilation.
 *
 * @param {string} arg0_config_dir
 * @param {SharedPolygonSources} arg1_sources
 *
 * @returns {{ bounds: BBoxGridBounds; grid: Int8Array; subregions: SubregionMeta[] }}
 */
export function buildWorldLandContinentGrid (
  arg0_config_dir: string,
  arg1_sources: SharedPolygonSources
): { bounds: BBoxGridBounds; grid: Int8Array; subregions: SubregionMeta[] } {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let sources = arg1_sources

  //Declare local instance variables
  let continents = loadContinentDefinitions(config_dir)
  let height = 1800
  let id_to_idx = new Map<string, number>()
  let width = 3600
  let bounds: BBoxGridBounds = {
    deg_per_px: 360/width,
    height,
    max_lat: 90,
    max_lng: 180,
    min_lat: -90,
    min_lng: -180,
    width,
  }
  let grid = new Int8Array(width*height)

  //Function body
  grid.fill(UNASSIGNED_OCEAN_CODE)
  for (let i = 0; i < continents.length; i++)
    id_to_idx.set(continents[i].id, i)

  for (let i = 0; i < sources.ne_features.length; i++) {
    let feat = sources.ne_features[i]
    let props = feat?.properties || {}
    let raw_cont = String(props.CONTINENT || '').trim()
    let feat_name = String(props.NAME || props.ADMIN || '').trim()
    let region_un = String(props.REGION_UN || '').trim()
    if (!feat?.geometry)
      continue
    if (isExcludedAntarcticFeature(raw_cont, feat_name))
      continue

    let base_id = resolveBaseContinentId(raw_cont, region_un)
    let base_cid = base_id ? id_to_idx.get(base_id) : undefined
    if (base_cid === undefined)
      continue

    let is_transcontinental = (
      feat_name === 'Russia' ||
      feat_name === 'France' ||
      feat_name === 'Netherlands' ||
      feat_name === 'Spain' ||
      feat_name === 'Turkey' ||
      feat_name === 'Egypt' ||
      feat_name === 'Indonesia' ||
      feat_name === 'United States of America' ||
      feat_name === 'South Africa'
    )

    if (!is_transcontinental) {
      rasteriseGeometryToBBoxGrid(feat.geometry, bounds, grid, base_cid, -60)
      continue
    }

    rasteriseGeometryToBBoxGridCustom(feat.geometry, bounds, (arg0_r, arg1_c, arg2_lat, arg3_lng) => {
      if (arg2_lat < -60)
        return
      let resolved = resolveTranscontinentalPixel(feat_name, arg2_lat, arg3_lng, base_cid!, id_to_idx)
      if (resolved >= 0)
        grid[arg0_r*width + arg1_c] = resolved
    })
  }

  //Return statement
  return {
    bounds,
    grid,
    subregions: continents.map((arg0_c) => ({
      colour: arg0_c.colour,
      id: arg0_c.id,
      name: arg0_c.name,
    })),
  }
}


/**
 * Computes the discrete pole-of-inaccessibility `[lng, lat]` inside the largest connected landmass
 * component of each statistical subregion so map labels always sit deep inside primary territory.
 *
 * @param {Int8Array} arg0_norm_grid
 * @param {BBoxGridBounds} arg1_bounds
 * @param {number} arg2_sub_count
 *
 * @returns {Array<[number, number]>}
 */
export function computeSubregionLabelPoints (
  arg0_norm_grid: Int8Array,
  arg1_bounds: BBoxGridBounds,
  arg2_sub_count: number
): Array<[number, number]> {
  //Convert from parameters
  let bounds = arg1_bounds
  let grid = arg0_norm_grid
  let sub_count = arg2_sub_count

  //Declare local instance variables
  let comp_id = new Int32Array(grid.length)
  let h = bounds.height
  let largest_comp_id = new Int32Array(sub_count)
  let largest_comp_size = new Int32Array(sub_count)
  let next_cid = 1
  let out: Array<[number, number]> = new Array(sub_count)
  let queue = new Int32Array(grid.length)
  let span_lat = bounds.max_lat - bounds.min_lat
  let span_lng = bounds.max_lng - bounds.min_lng
  let w = bounds.width

  //Function body
  largest_comp_id.fill(-1)

  //1. Find largest 4-connected landmass component per subregion
  for (let i = 0; i < grid.length; i++) {
    let s = grid[i]
    if (s < 0 || s >= sub_count || comp_id[i] !== 0)
      continue
    let cid = next_cid++
    let q_head = 0
    let q_tail = 0
    comp_id[i] = cid
    queue[q_tail++] = i

    for (; q_head < q_tail;) {
      let idx = queue[q_head++]
      let r = Math.floor(idx/w)
      let c = idx - r*w
      if (r > 0) {
        let up = idx - w
        if (grid[up] === s && comp_id[up] === 0) {
          comp_id[up] = cid
          queue[q_tail++] = up
        }
      }
      if (r < h - 1) {
        let dn = idx + w
        if (grid[dn] === s && comp_id[dn] === 0) {
          comp_id[dn] = cid
          queue[q_tail++] = dn
        }
      }
      if (c > 0) {
        let lf = idx - 1
        if (grid[lf] === s && comp_id[lf] === 0) {
          comp_id[lf] = cid
          queue[q_tail++] = lf
        }
      }
      if (c < w - 1) {
        let rt = idx + 1
        if (grid[rt] === s && comp_id[rt] === 0) {
          comp_id[rt] = cid
          queue[q_tail++] = rt
        }
      }
    }

    if (q_tail > largest_comp_size[s]) {
      largest_comp_size[s] = q_tail
      largest_comp_id[s] = cid
    }
  }

  //2. Multi-source distance transform from boundary cells of each subregion to find deepest interior cell
  let dist = new Int16Array(grid.length)
  dist.fill(-1)
  let q_head = 0
  let q_tail = 0

  for (let r = 0; r < h; r++) {
    let row_off = r*w
    for (let c = 0; c < w; c++) {
      let idx = row_off + c
      let s = grid[idx]
      if (s < 0 || s >= sub_count)
        continue
      if (comp_id[idx] !== largest_comp_id[s])
        continue
      let is_border = (
        r === 0 ||
        r === h - 1 ||
        c === 0 ||
        c === w - 1 ||
        grid[idx - w] !== s ||
        grid[idx + w] !== s ||
        grid[idx - 1] !== s ||
        grid[idx + 1] !== s
      )
      if (is_border) {
        dist[idx] = 0
        queue[q_tail++] = idx
      }
    }
  }

  let best_dist = new Int32Array(sub_count)
  let best_idx = new Int32Array(sub_count)
  best_dist.fill(-1)
  best_idx.fill(-1)

  for (; q_head < q_tail;) {
    let idx = queue[q_head++]
    let d = dist[idx]
    let s = grid[idx]
    if (d > best_dist[s]) {
      best_dist[s] = d
      best_idx[s] = idx
    }
    let next_d = d + 1
    let r = Math.floor(idx/w)
    let c = idx - r*w
    let cid = comp_id[idx]

    if (r > 0) {
      let up = idx - w
      if (comp_id[up] === cid && dist[up] === -1) {
        dist[up] = next_d
        queue[q_tail++] = up
      }
    }
    if (r < h - 1) {
      let dn = idx + w
      if (comp_id[dn] === cid && dist[dn] === -1) {
        dist[dn] = next_d
        queue[q_tail++] = dn
      }
    }
    if (c > 0) {
      let lf = idx - 1
      if (comp_id[lf] === cid && dist[lf] === -1) {
        dist[lf] = next_d
        queue[q_tail++] = lf
      }
    }
    if (c < w - 1) {
      let rt = idx + 1
      if (comp_id[rt] === cid && dist[rt] === -1) {
        dist[rt] = next_d
        queue[q_tail++] = rt
      }
    }
  }

  for (let s = 0; s < sub_count; s++) {
    let idx = best_idx[s]
    if (idx < 0) {
      out[s] = [0, 0]
      continue
    }
    let r = Math.floor(idx/w)
    let c = idx - r*w
    let lng = bounds.min_lng + ((c + 0.5)/w)*span_lng
    let lat = bounds.max_lat - ((r + 0.5)/h)*span_lat
    out[s] = [
      Math.round(Math.max(-179.999, Math.min(179.999, lng))*10000)/10000,
      Math.round(Math.max(-85, Math.min(85, lat))*10000)/10000,
    ]
  }

  //Return statement
  return out
}


/**
 * Rasterises a GeoJSON Polygon or MultiPolygon onto a bounded `[min_lng, max_lng] × [min_lat, max_lat]`
 * grid using an active-edge scanline table and paints every interior cell with `arg3_code`.
 *
 * @param {any} arg0_geometry
 * @param {BBoxGridBounds} arg1_bounds
 * @param {Int8Array} arg2_grid
 * @param {number} arg3_code
 * @param {number} [arg4_min_lat_clip]
 *
 * @returns {void}
 */
function rasteriseGeometryToBBoxGrid (
  arg0_geometry: any,
  arg1_bounds: BBoxGridBounds,
  arg2_grid: Int8Array,
  arg3_code: number,
  arg4_min_lat_clip?: number
): void {
  //Convert from parameters
  let bounds = arg1_bounds
  let code = arg3_code
  let grid = arg2_grid
  let min_lat_clip = arg4_min_lat_clip
  let w = bounds.width

  //Function body
  rasteriseGeometryToBBoxGridCustom(arg0_geometry, bounds, (arg0_r, arg1_c, arg2_lat) => {
    if (min_lat_clip !== undefined && arg2_lat < min_lat_clip)
      return
    grid[arg0_r*w + arg1_c] = code
  })
}


/**
 * Scanline-rasterises a GeoJSON Polygon or MultiPolygon onto a bounded equirectangular grid,
 * invoking `arg2_on_pixel(row, col, lat, lng)` for every covered cell centre.
 *
 * @param {any} arg0_geometry
 * @param {BBoxGridBounds} arg1_bounds
 * @param {(arg0_r: number, arg1_c: number, arg2_lat: number, arg3_lng: number) => void} arg2_on_pixel
 *
 * @returns {void}
 */
function rasteriseGeometryToBBoxGridCustom (
  arg0_geometry: any,
  arg1_bounds: BBoxGridBounds,
  arg2_on_pixel: (arg0_r: number, arg1_c: number, arg2_lat: number, arg3_lng: number) => void
): void {
  //Convert from parameters
  let bounds = arg1_bounds
  let geometry = arg0_geometry
  let on_pixel = arg2_on_pixel

  //Guard clauses
  if (!geometry || !geometry.coordinates)
    return

  //Declare local instance variables
  let h = bounds.height
  let max_lat = bounds.max_lat
  let min_lng = bounds.min_lng
  let polygons: number[][][][] = geometry.type === 'Polygon'
    ? [geometry.coordinates as number[][][]]
    : (geometry.coordinates as number[][][][])
  let span_lat = bounds.max_lat - bounds.min_lat
  let span_lng = bounds.max_lng - bounds.min_lng
  let inv_lat_h = h/span_lat
  let inv_lng_w = bounds.width/span_lng
  let w = bounds.width

  //Function body
  for (let p_idx = 0; p_idx < polygons.length; p_idx++) {
    let poly_rings = polygons[p_idx]
    if (!poly_rings || poly_rings.length === 0)
      continue

    let edge_r0: number[] = []
    let edge_r1: number[] = []
    let edge_slope: number[] = []
    let edge_x1: number[] = []
    let edge_y1: number[] = []
    let max_row = -1
    let min_row = h

    for (let ri = 0; ri < poly_rings.length; ri++) {
      let ring = poly_rings[ri]
      if (!ring || ring.length < 3)
        continue
      for (let i = 0, prev = ring.length - 1; i < ring.length; prev = i++) {
        let p1 = ring[i]
        let p2 = ring[prev]
        let y1 = p1[1]
        let y2 = p2[1]
        if (y1 === y2)
          continue
        let y_hi = y1 > y2 ? y1 : y2
        let y_lo = y1 < y2 ? y1 : y2
        let r0 = Math.max(0, Math.ceil((max_lat - y_hi)*inv_lat_h - 0.5))
        let r1 = Math.min(h - 1, Math.floor((max_lat - y_lo)*inv_lat_h - 0.5))
        if (r0 > r1)
          continue
        let lat_r0 = max_lat - ((r0 + 0.5)/h)*span_lat
        if (!((y1 <= lat_r0 && y2 > lat_r0) || (y2 <= lat_r0 && y1 > lat_r0)))
          r0++
        let lat_r1 = max_lat - ((r1 + 0.5)/h)*span_lat
        if (r0 <= r1 && !((y1 <= lat_r1 && y2 > lat_r1) || (y2 <= lat_r1 && y1 > lat_r1)))
          r1--
        if (r0 > r1)
          continue
        if (r0 < min_row) min_row = r0
        if (r1 > max_row) max_row = r1
        edge_r0.push(r0)
        edge_r1.push(r1)
        edge_x1.push(p1[0])
        edge_y1.push(y1)
        edge_slope.push((p2[0] - p1[0])/(y2 - y1))
      }
    }

    if (edge_r0.length === 0)
      continue

    let row_buckets = new Map<number, number[]>()
    for (let i = 0; i < edge_r0.length; i++) {
      let r0 = edge_r0[i]
      let bucket = row_buckets.get(r0)
      if (!bucket) {
        bucket = []
        row_buckets.set(r0, bucket)
      }
      bucket.push(i)
    }

    let active: number[] = []
    let xs: number[] = []

    for (let r = min_row; r <= max_row; r++) {
      let write_idx = 0
      for (let i = 0; i < active.length; i++) {
        let eid = active[i]
        if (edge_r1[eid] >= r)
          active[write_idx++] = eid
      }
      active.length = write_idx

      let added = row_buckets.get(r)
      if (added) {
        for (let i = 0; i < added.length; i++)
          active.push(added[i])
      }

      let active_len = active.length
      if (active_len < 2)
        continue

      let lat = max_lat - ((r + 0.5)/h)*span_lat
      xs.length = active_len
      for (let i = 0; i < active_len; i++) {
        let eid = active[i]
        xs[i] = edge_x1[eid] + (lat - edge_y1[eid])*edge_slope[eid]
      }
      for (let i = 1; i < active_len; i++) {
        let key = xs[i]
        let x = i - 1
        for (; x >= 0 && xs[x] > key; x--)
          xs[x + 1] = xs[x]
        xs[x + 1] = key
      }

      for (let i = 0; i < active_len - 1; i += 2) {
        let c0 = Math.max(0, Math.ceil((xs[i] - min_lng)*inv_lng_w - 0.5))
        let c1 = Math.min(w - 1, Math.floor((xs[i + 1] - min_lng)*inv_lng_w - 0.5))
        for (let c = c0; c <= c1; c++) {
          let lng = min_lng + ((c + 0.5)/w)*span_lng
          on_pixel(r, c, lat, lng)
        }
      }
    }
  }
}


/**
 * Performs morphological opening on excluded-land cells (`-2`) strictly against included region cells
 * (`>= 0`) so thin dataset-mismatch slivers between Natural Earth and Atlas ADM1 polygons are sealed
 * cleanly without eroding real foreign landmasses or explicit exclusions (`-3`).
 *
 * @param {Int8Array} arg0_grid
 * @param {number} arg1_w
 * @param {number} arg2_h
 * @param {number} arg3_radius
 *
 * @returns {void}
 */
function sealDatasetAlignmentSlivers (
  arg0_grid: Int8Array,
  arg1_w: number,
  arg2_h: number,
  arg3_radius: number
): void {
  //Convert from parameters
  let grid = arg0_grid
  let h = arg2_h
  let radius = Math.max(1, Math.trunc(arg3_radius))
  let w = arg1_w

  //Declare local instance variables
  let dist = new Uint8Array(w*h)
  let queue = new Int32Array(w*h)
  let q_head = 0
  let q_tail = 0

  //Function body
  //1. Compute distance within `-2` cells from any `>= 0` included region neighbour (capped at radius + 1)
  for (let r = 0; r < h; r++) {
    let row_off = r*w
    for (let c = 0; c < w; c++) {
      let idx = row_off + c
      if (grid[idx] !== EXCLUDED_LAND_CODE)
        continue
      let touches_included = (
        (r > 0 && grid[idx - w] >= 0) ||
        (r < h - 1 && grid[idx + w] >= 0) ||
        (c > 0 && grid[idx - 1] >= 0) ||
        (c < w - 1 && grid[idx + 1] >= 0)
      )
      if (touches_included) {
        dist[idx] = 1
        queue[q_tail++] = idx
      }
    }
  }

  for (; q_head < q_tail;) {
    let idx = queue[q_head++]
    let d = dist[idx]
    if (d >= radius)
      continue
    let next_d = d + 1
    let r = Math.floor(idx/w)
    let c = idx - r*w
    if (r > 0) {
      let up = idx - w
      if (grid[up] === EXCLUDED_LAND_CODE && dist[up] === 0) {
        dist[up] = next_d
        queue[q_tail++] = up
      }
    }
    if (r < h - 1) {
      let dn = idx + w
      if (grid[dn] === EXCLUDED_LAND_CODE && dist[dn] === 0) {
        dist[dn] = next_d
        queue[q_tail++] = dn
      }
    }
    if (c > 0) {
      let lf = idx - 1
      if (grid[lf] === EXCLUDED_LAND_CODE && dist[lf] === 0) {
        dist[lf] = next_d
        queue[q_tail++] = lf
      }
    }
    if (c < w - 1) {
      let rt = idx + 1
      if (grid[rt] === EXCLUDED_LAND_CODE && dist[rt] === 0) {
        dist[rt] = next_d
        queue[q_tail++] = rt
      }
    }
  }

  //2. Dilate surviving deep `-2` core cells (`dist === 0`) back across eroded `-2` pixels by `radius` steps
  let restored = new Uint8Array(w*h)
  q_head = 0
  q_tail = 0

  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === EXCLUDED_LAND_CODE && dist[i] === 0) {
      restored[i] = 1
      queue[q_tail++] = i
    }
  }

  for (; q_head < q_tail;) {
    let idx = queue[q_head++]
    let step = restored[idx]
    if (step > radius)
      continue
    let next_step = step + 1
    let r = Math.floor(idx/w)
    let c = idx - r*w
    if (r > 0) {
      let up = idx - w
      if (grid[up] === EXCLUDED_LAND_CODE && restored[up] === 0) {
        restored[up] = next_step
        queue[q_tail++] = up
      }
    }
    if (r < h - 1) {
      let dn = idx + w
      if (grid[dn] === EXCLUDED_LAND_CODE && restored[dn] === 0) {
        restored[dn] = next_step
        queue[q_tail++] = dn
      }
    }
    if (c > 0) {
      let lf = idx - 1
      if (grid[lf] === EXCLUDED_LAND_CODE && restored[lf] === 0) {
        restored[lf] = next_step
        queue[q_tail++] = lf
      }
    }
    if (c < w - 1) {
      let rt = idx + 1
      if (grid[rt] === EXCLUDED_LAND_CODE && restored[rt] === 0) {
        restored[rt] = next_step
        queue[q_tail++] = rt
      }
    }
  }

  //3. Assign non-restored thin `-2` sliver cells to their nearest included subregion via multi-source BFS
  let sliver_mask = new Uint8Array(w*h)
  let sliver_count = 0
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === EXCLUDED_LAND_CODE && restored[i] === 0) {
      sliver_mask[i] = 1
      sliver_count++
    }
  }
  if (sliver_count === 0)
    return

  q_head = 0
  q_tail = 0
  for (let r = 0; r < h; r++) {
    let row_off = r*w
    for (let c = 0; c < w; c++) {
      let idx = row_off + c
      if (grid[idx] < 0)
        continue
      let borders_sliver = (
        (r > 0 && sliver_mask[idx - w] === 1) ||
        (r < h - 1 && sliver_mask[idx + w] === 1) ||
        (c > 0 && sliver_mask[idx - 1] === 1) ||
        (c < w - 1 && sliver_mask[idx + 1] === 1)
      )
      if (borders_sliver)
        queue[q_tail++] = idx
    }
  }

  for (; q_head < q_tail;) {
    let idx = queue[q_head++]
    let code = grid[idx]
    let r = Math.floor(idx/w)
    let c = idx - r*w
    if (r > 0) {
      let up = idx - w
      if (sliver_mask[up] === 1) {
        sliver_mask[up] = 0
        grid[up] = code
        queue[q_tail++] = up
      }
    }
    if (r < h - 1) {
      let dn = idx + w
      if (sliver_mask[dn] === 1) {
        sliver_mask[dn] = 0
        grid[dn] = code
        queue[q_tail++] = dn
      }
    }
    if (c > 0) {
      let lf = idx - 1
      if (sliver_mask[lf] === 1) {
        sliver_mask[lf] = 0
        grid[lf] = code
        queue[q_tail++] = lf
      }
    }
    if (c < w - 1) {
      let rt = idx + 1
      if (sliver_mask[rt] === 1) {
        sliver_mask[rt] = 0
        grid[rt] = code
        queue[q_tail++] = rt
      }
    }
  }
}
