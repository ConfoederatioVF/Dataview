/**
 * Loads curated archaeological pottery cultures from
 * `common/layers/pottery_culture_native_names.json5` and clips every track
 * chronologically against Atlas `defacto_borders` (ADM0) unified-polity polygons
 * so pottery cultures appear strictly where they flourished without forming a
 * unified polity.
 *
 * @module scripts/pottery_culture_native_names_compiler
 */

import fs from 'node:fs'
import JSON5 from 'json5'
import { getSubadminBordersAtYearAsync } from '../core/server/AtlasSubadminService.ts'

export interface CompiledPotteryTrack {
  end_year: number
  lat: number
  lon: number
  name: string
  norm_scale: number
  start_year: number
}

interface IndexedPolygon {
  maxLat: number
  maxLon: number
  minLat: number
  minLon: number
  name: string
  rings: number[][][]
}

let ATLAS_MIN_POLITY_YEAR = -3200
let ATLAS_MAX_POLITY_YEAR = 1600
let SAMPLE_STEP_YEARS = 25


/**
 * Builds indexed bounding-box polygons from GeoJSON ADM0 features for fast
 * point-in-polygon unified-polity exclusion queries.
 *
 * @param {any[]} arg0_features
 *
 * @returns {IndexedPolygon[]}
 */
function buildIndexedPolygons (arg0_features: any[]): IndexedPolygon[] {
  //Convert from parameters
  let features = Array.isArray(arg0_features) ? arg0_features : []

  //Declare local instance variables
  let out: IndexedPolygon[] = []

  //Function body
  for (let i = 0; i < features.length; i++) {
    let feat = features[i]
    let geom = feat?.geometry
    if (!geom)
      continue
    let name = String(feat?.properties?.name || feat?.properties?.NAME || '')
    let poly_list: number[][][][] = geom.type === 'Polygon'
      ? [geom.coordinates]
      : (geom.type === 'MultiPolygon' ? geom.coordinates : [])

    for (let x = 0; x < poly_list.length; x++) {
      let rings = poly_list[x]
      if (!Array.isArray(rings) || rings.length === 0 || !Array.isArray(rings[0]))
        continue
      let max_lat = -Infinity
      let max_lon = -Infinity
      let min_lat = Infinity
      let min_lon = Infinity
      let outer = rings[0]
      for (let y = 0; y < outer.length; y++) {
        let pt = outer[y]
        if (!Array.isArray(pt) || pt.length < 2)
          continue
        if (pt[0] < min_lon) min_lon = pt[0]
        if (pt[0] > max_lon) max_lon = pt[0]
        if (pt[1] < min_lat) min_lat = pt[1]
        if (pt[1] > max_lat) max_lat = pt[1]
      }
      if (min_lon < Infinity) {
        out.push({
          maxLat: max_lat,
          maxLon: max_lon,
          minLat: min_lat,
          minLon: min_lon,
          name,
          rings,
        })
      }
    }
  }

  //Return statement
  return out
}


/**
 * Tests whether `(lon, lat)` falls inside a single GeoJSON linear ring via ray casting.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {number[][]} arg2_ring
 *
 * @returns {boolean}
 */
function pointInRing (arg0_lon: number, arg1_lat: number, arg2_ring: number[][]): boolean {
  //Convert from parameters
  let lat = arg1_lat
  let lon = arg0_lon
  let ring = arg2_ring

  //Declare local instance variables
  let inside = false
  let len = ring.length

  //Function body
  for (let i = 0, x = len - 1; i < len; x = i++) {
    let xi = ring[i][0]
    let yi = ring[i][1]
    let xj = ring[x][0]
    let yj = ring[x][1]
    let intersects = ((yi > lat) !== (yj > lat))
      && (lon < ((xj - xi)*(lat - yi))/(yj - yi) + xi)
    if (intersects)
      inside = !inside
  }

  //Return statement
  return inside
}


/**
 * Tests whether `(lon, lat)` lies inside any indexed ADM0 unified-polity polygon
 * (respecting polygon holes).
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {IndexedPolygon[]} arg2_polygons
 *
 * @returns {string | null}
 */
function findCoveringPolityName (
  arg0_lon: number,
  arg1_lat: number,
  arg2_polygons: IndexedPolygon[]
): string | null {
  //Convert from parameters
  let lat = arg1_lat
  let lon = arg0_lon
  let polygons = arg2_polygons

  //Function body
  for (let i = 0; i < polygons.length; i++) {
    let poly = polygons[i]
    if (lon < poly.minLon || lon > poly.maxLon || lat < poly.minLat || lat > poly.maxLat)
      continue
    if (!pointInRing(lon, lat, poly.rings[0]))
      continue
    let in_hole = false
    for (let x = 1; x < poly.rings.length; x++) {
      if (pointInRing(lon, lat, poly.rings[x])) {
        in_hole = true
        break
      }
    }
    if (!in_hole)
      return poly.name || 'Unified Polity'
  }

  //Return statement
  return null
}


/**
 * Loads `pottery_culture_native_names.json5` and compiles all pottery culture tracks,
 * clipping/splitting every interval against Atlas `defacto_borders` (ADM0) so no pottery
 * culture label is emitted where a unified polity exists.
 *
 * @param {string} arg0_config_path
 *
 * @returns {Promise<{ clippedCount: number; droppedCount: number; tracks: CompiledPotteryTrack[] }>}
 */
export async function compilePotteryCultureTracksAsync (
  arg0_config_path: string
): Promise<{ clippedCount: number; droppedCount: number; tracks: CompiledPotteryTrack[] }> {
  //Convert from parameters
  let config_path = arg0_config_path

  //Guard clauses
  if (!fs.existsSync(config_path))
    return { clippedCount: 0, droppedCount: 0, tracks: [] }

  //Declare local instance variables
  let clipped_count = 0
  let dropped_count = 0
  let parsed = JSON5.parse(fs.readFileSync(config_path, 'utf8'))
  let raw_entries: any[] = Array.isArray(parsed?.potteryCultures) ? parsed.potteryCultures : []
  let sample_years = new Set<number>()
  let tracks: CompiledPotteryTrack[] = []
  let year_polygons = new Map<number, IndexedPolygon[]>()

  //Function body
  //1. Collect all years requiring ADM0 unified-polity checks
  for (let i = 0; i < raw_entries.length; i++) {
    let entry = raw_entries[i]
    if (!entry || !Array.isArray(entry.slices))
      continue
    for (let x = 0; x < entry.slices.length; x++) {
      let row = entry.slices[x]
      if (!Array.isArray(row) || row.length < 3)
        continue
      let s_min = Number(row[0])
      let s_max = Number(row[1])
      if (s_max < ATLAS_MIN_POLITY_YEAR || s_min > ATLAS_MAX_POLITY_YEAR)
        continue
      let lo = Math.max(ATLAS_MIN_POLITY_YEAR, s_min)
      let hi = Math.min(ATLAS_MAX_POLITY_YEAR, s_max)
      let aligned = Math.floor(lo/SAMPLE_STEP_YEARS)*SAMPLE_STEP_YEARS
      for (let yr = aligned; yr <= hi; yr += SAMPLE_STEP_YEARS) {
        if (yr >= lo && yr <= hi)
          sample_years.add(yr)
      }
      sample_years.add(lo)
      sample_years.add(hi)
    }
  }

  let sorted_years = [...sample_years].sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  for (let i = 0; i < sorted_years.length; i++) {
    let yr = sorted_years[i]
    let res = await getSubadminBordersAtYearAsync(yr, { dataset: 'defacto_borders', zoom: 1 })
    year_polygons.set(yr, buildIndexedPolygons(res?.features || []))
  }

  //2. Clip each pottery culture slice against unified-polity ADM0 polygons
  for (let i = 0; i < raw_entries.length; i++) {
    let entry = raw_entries[i]
    if (!entry || typeof entry.lon !== 'number' || typeof entry.lat !== 'number' || !Array.isArray(entry.slices))
      continue
    let font_scale = typeof entry.font_scale === 'number'
      ? Math.max(0.75, Math.min(1.45, entry.font_scale))
      : 0.94
    let lat = entry.lat
    let lon = entry.lon

    for (let x = 0; x < entry.slices.length; x++) {
      let row = entry.slices[x]
      if (!Array.isArray(row) || row.length < 3 || !row[2])
        continue
      let label = String(row[2]).trim()
      let s_min = Number(row[0])
      let s_max = Number(row[1])
      if (!label || !Number.isFinite(s_min) || !Number.isFinite(s_max) || s_min > s_max)
        continue

      //Strictly prehistoric before Atlas earliest unified polities -> emit intact
      if (s_max < ATLAS_MIN_POLITY_YEAR) {
        tracks.push({
          end_year: s_max,
          lat,
          lon,
          name: label,
          norm_scale: font_scale,
          start_year: s_min,
        })
        continue
      }

      //Build probe points covering [s_min, s_max]
      let probes: number[] = [s_min]
      let lo = Math.max(ATLAS_MIN_POLITY_YEAR, s_min)
      let hi = Math.min(ATLAS_MAX_POLITY_YEAR, s_max)
      let aligned = Math.ceil(lo/SAMPLE_STEP_YEARS)*SAMPLE_STEP_YEARS
      for (let yr = aligned; yr <= hi; yr += SAMPLE_STEP_YEARS) {
        if (yr > s_min && yr < s_max)
          probes.push(yr)
      }
      if (hi > s_min && hi < s_max && probes[probes.length - 1] !== hi)
        probes.push(hi)
      if (s_max > s_min)
        probes.push(s_max)

      let free_flags: boolean[] = []
      let had_polity = false
      for (let y = 0; y < probes.length; y++) {
        let yr = probes[y]
        if (yr < ATLAS_MIN_POLITY_YEAR || yr > ATLAS_MAX_POLITY_YEAR) {
          free_flags.push(true)
          continue
        }
        let polys = year_polygons.get(yr) || []
        let cov = findCoveringPolityName(lon, lat, polys)
        if (cov) {
          had_polity = true
          free_flags.push(false)
        } else {
          free_flags.push(true)
        }
      }

      if (!had_polity) {
        tracks.push({
          end_year: s_max,
          lat,
          lon,
          name: label,
          norm_scale: font_scale,
          start_year: s_min,
        })
        continue
      }

      //Split into contiguous non-polity sub-intervals
      let emitted_any = false
      let seg_start: number | null = null
      for (let y = 0; y < probes.length; y++) {
        if (free_flags[y]) {
          if (seg_start === null)
            seg_start = probes[y]
        } else if (seg_start !== null) {
          let seg_end = probes[y - 1]
          if (seg_end - seg_start >= 50) {
            tracks.push({
              end_year: seg_end,
              lat,
              lon,
              name: label,
              norm_scale: font_scale,
              start_year: seg_start,
            })
            emitted_any = true
          }
          seg_start = null
        }
      }
      if (seg_start !== null) {
        let seg_end = probes[probes.length - 1]
        if (seg_end - seg_start >= 50) {
          tracks.push({
            end_year: seg_end,
            lat,
            lon,
            name: label,
            norm_scale: font_scale,
            start_year: seg_start,
          })
          emitted_any = true
        }
      }

      if (emitted_any)
        clipped_count++
      else
        dropped_count++
    }
  }

  //Return statement
  return {
    clippedCount: clipped_count,
    droppedCount: dropped_count,
    tracks,
  }
}
