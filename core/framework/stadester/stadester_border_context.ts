import type { SubadminBinarySlice } from '../atlas/dvsb_format.ts'
import {
  normalizeCapitalNameStem,
  normalizeCityKey,
  normalizePrimaryCityKey,
} from './city_metadata_framework.ts'

export interface CompactBorderFeature {
  area?: number
  bbox?: number[]
  cap_coords?: [number, number]
  capkey?: string
  caplat?: number
  caplong?: number
  capname?: string
  color?: string
  geometry?: any
  id?: number | string
  is_acapital?: boolean
  name?: string
  name_long?: string
  state_id?: number | string
}

export interface BorderCapitalEntry {
  area: number
  bbox?: number[]
  cap_coords?: [number, number]
  capkey?: string
  capkey_clean: string
  capkey_lower: string
  capkey_prim: string
  capname?: string
  capname_clean: string
  capname_clean_strip_h: string
  capname_lower: string
  capname_nfd: string
  capname_stem: string
  color?: string
  geometry?: any
  is_ghsl_capkey: boolean
  polity_name?: string
  polity_name_lower: string
  state_id?: number | string
}

export interface BorderLookup {
  acapital_state_ids: Set<string>
  active_capitals_by_key: Map<string, BorderCapitalEntry>
  active_capitals_by_name: Map<string, BorderCapitalEntry>
  active_capitals_list: BorderCapitalEntry[]
  active_polity_names: Set<string>
  active_state_capitals_by_sid: Map<string, { cap_coords?: [number, number]; capkey?: string; capname?: string }>
  active_state_ids: Set<string>
  polity_features: {
    by_name: Map<string, any>
    by_sid: Map<string, any>
  }
}

let MAX_NORM_CACHE_SIZE = 4096
let NON_ASCII_RE = /[^\u0020-\u007E]/
let binary_border_extract_cache = new WeakMap<SubadminBinarySlice, CompactBorderFeature[]>()
let border_lookup_cache = new WeakMap<any[], BorderLookup>()
let cache_city_key = new Map<string, string>()
let cache_name_stem = new Map<string, string>()
let cache_primary_key = new Map<string, string>()
let shared_border_text_decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null


/**
 * Deterministic, transitive precedence comparator for two active polities claiming the same capital city.
 * Returns `< 0` when `arg0_a` takes precedence over `arg1_b`, `> 0` when `arg1_b` takes precedence,
 * and `0` on an exact tie.
 *
 * Precedence order:
 * 1. Non-military-occupation over military occupation.
 * 2. Polity name matching the settlement's country (e.g. `Kingdom of Italy` over `Vatican City State` for Roma).
 * 3. Strictly larger polity territory area (geodesic/bbox area).
 * 4. Deterministic fallback by numeric state ID then polity name so array ordering never flips the winner.
 *
 * @param {{ area?: number; polity_name?: string; polity_name_lower?: string; state_id?: number | string }} arg0_a
 * @param {{ area?: number; polity_name?: string; polity_name_lower?: string; state_id?: number | string }} arg1_b
 * @param {string} [arg2_city_country_lower]
 *
 * @returns {number}
 */
export function compareSharedCapitalEntries (
  arg0_a: { area?: number; polity_name?: string; polity_name_lower?: string; state_id?: number | string },
  arg1_b: { area?: number; polity_name?: string; polity_name_lower?: string; state_id?: number | string },
  arg2_city_country_lower?: string
): number {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b
  let city_country_lower = arg2_city_country_lower ? arg2_city_country_lower.toLowerCase().trim() : ''

  //Declare local instance variables
  let a_area = (a?.area !== undefined && Number.isFinite(a.area) && a.area > 0) ? a.area : 0
  let a_pol = a?.polity_name_lower !== undefined ? a.polity_name_lower : (a?.polity_name || '').toLowerCase().trim()
  let b_area = (b?.area !== undefined && Number.isFinite(b.area) && b.area > 0) ? b.area : 0
  let b_pol = b?.polity_name_lower !== undefined ? b.polity_name_lower : (b?.polity_name || '').toLowerCase().trim()
  let a_is_occ = a_pol.includes('military occupation')
  let b_is_occ = b_pol.includes('military occupation')

  //Function body
  if (a_is_occ !== b_is_occ)
    return a_is_occ ? 1 : -1

  if (city_country_lower) {
    let a_matches = Boolean(a_pol && (a_pol.includes(city_country_lower) || city_country_lower.includes(a_pol)))
    let b_matches = Boolean(b_pol && (b_pol.includes(city_country_lower) || city_country_lower.includes(b_pol)))
    if (a_matches !== b_matches)
      return a_matches ? -1 : 1
  }

  if (a_area !== b_area)
    return b_area - a_area

  let a_sid = a?.state_id !== undefined ? Number(a.state_id) : Infinity
  let b_sid = b?.state_id !== undefined ? Number(b.state_id) : Infinity
  if (Number.isFinite(a_sid) && Number.isFinite(b_sid) && a_sid !== b_sid)
    return a_sid - b_sid

  //Return statement
  if (a_pol < b_pol)
    return -1
  if (a_pol > b_pol)
    return 1
  return 0
}


/**
 * Computes fallback bounding-box area in deg² directly from a border geometry when `area` and `bbox` are absent.
 *
 * @param {any} arg0_geometry
 *
 * @returns {number}
 */
function computeGeometryBBoxArea (arg0_geometry: any): number {
  //Convert from parameters
  let geom = arg0_geometry

  //Guard clauses
  if (!geom)
    return 0

  //Declare local instance variables
  let max_x = -Infinity
  let max_y = -Infinity
  let min_x = Infinity
  let min_y = Infinity

  //Function body
  if (geom.type === 'FlatMultiPolygon' && geom.poly_bboxes && geom.poly_bboxes.length >= 4) {
    let pbs = geom.poly_bboxes
    for (let i = 0; i < pbs.length; i += 4) {
      if (pbs[i] < min_x)
        min_x = pbs[i]
      if (pbs[i + 1] < min_y)
        min_y = pbs[i + 1]
      if (pbs[i + 2] > max_x)
        max_x = pbs[i + 2]
      if (pbs[i + 3] > max_y)
        max_y = pbs[i + 3]
    }
  } else if (geom.type === 'Polygon' && Array.isArray(geom.coordinates?.[0])) {
    let ring = geom.coordinates[0]
    for (let i = 0; i < ring.length; i++) {
      let px = ring[i][0]
      let py = ring[i][1]
      if (px < min_x)
        min_x = px
      if (px > max_x)
        max_x = px
      if (py < min_y)
        min_y = py
      if (py > max_y)
        max_y = py
    }
  } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
    for (let i = 0; i < geom.coordinates.length; i++) {
      let ring = geom.coordinates[i]?.[0]
      if (!Array.isArray(ring))
        continue
      for (let x = 0; x < ring.length; x++) {
        let px = ring[x][0]
        let py = ring[x][1]
        if (px < min_x)
          min_x = px
        if (px > max_x)
          max_x = px
        if (py < min_y)
          min_y = py
        if (py > max_y)
          max_y = py
      }
    }
  }

  //Return statement
  return (Number.isFinite(min_x) && Number.isFinite(max_x) && Number.isFinite(min_y) && Number.isFinite(max_y))
    ? Math.max(0, (max_x - min_x)*(max_y - min_y))
    : 0
}


/**
 * Returns `true` when an incoming polity capital entry takes precedence over an existing claimant
 * for the same settlement city.
 *
 * @param {{ area?: number; polity_name?: string; polity_name_lower?: string; state_id?: number | string } | undefined} arg0_existing
 * @param {{ area?: number; polity_name?: string; polity_name_lower?: string; state_id?: number | string } | undefined} arg1_incoming
 * @param {string} [arg2_city_country_lower]
 *
 * @returns {boolean}
 */
export function shouldReplaceSharedCapital (
  arg0_existing: { area?: number; polity_name?: string; polity_name_lower?: string; state_id?: number | string } | undefined,
  arg1_incoming: { area?: number; polity_name?: string; polity_name_lower?: string; state_id?: number | string } | undefined,
  arg2_city_country_lower?: string
): boolean {
  //Convert from parameters
  let city_country_lower = arg2_city_country_lower
  let existing = arg0_existing
  let incoming = arg1_incoming

  //Guard clauses
  if (!existing)
    return true
  if (!incoming || existing === incoming)
    return false

  //Return statement
  return compareSharedCapitalEntries(incoming, existing, city_country_lower) < 0
}


/**
 * Bounded cached wrapper around `normalizeCapitalNameStem`.
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
export function normalizeCapitalNameStemCached (arg0_name: string): string {
  if (!arg0_name)
    return ''
  let hit = cache_name_stem.get(arg0_name)
  if (hit !== undefined)
    return hit
  let val = normalizeCapitalNameStem(arg0_name)
  if (cache_name_stem.size >= MAX_NORM_CACHE_SIZE)
    cache_name_stem.clear()
  cache_name_stem.set(arg0_name, val)
  return val
}


/**
 * Bounded cached wrapper around `normalizeCityKey`.
 *
 * @param {string} arg0_key
 *
 * @returns {string}
 */
export function normalizeCityKeyCached (arg0_key: string): string {
  if (!arg0_key)
    return ''
  let hit = cache_city_key.get(arg0_key)
  if (hit !== undefined)
    return hit
  let val = normalizeCityKey(arg0_key)
  if (cache_city_key.size >= MAX_NORM_CACHE_SIZE)
    cache_city_key.clear()
  cache_city_key.set(arg0_key, val)
  return val
}


/**
 * Bounded cached wrapper around `normalizePrimaryCityKey`.
 *
 * @param {string} arg0_key
 *
 * @returns {string}
 */
export function normalizePrimaryCityKeyCached (arg0_key: string): string {
  if (!arg0_key)
    return ''
  let hit = cache_primary_key.get(arg0_key)
  if (hit !== undefined)
    return hit
  let val = normalizePrimaryCityKey(arg0_key)
  if (cache_primary_key.size >= MAX_NORM_CACHE_SIZE)
    cache_primary_key.clear()
  cache_primary_key.set(arg0_key, val)
  return val
}


/**
 * Builds indexed polity and capital lookup structures from either raw GeoJSON features
 * or pre-extracted `CompactBorderFeature` entries, pre-normalising capital keys/names once.
 *
 * @param {any[] | undefined} arg0_features
 *
 * @returns {BorderLookup}
 */
export function buildBorderLookup (arg0_features?: any[]): BorderLookup {
  //Convert from parameters
  let features = arg0_features
  if (features && features.length > 0 && border_lookup_cache.has(features))
    return border_lookup_cache.get(features)!

  //Declare local instance variables
  let acapital_state_ids = new Set<string>()
  let active_capitals_by_key = new Map<string, BorderCapitalEntry>()
  let active_capitals_by_name = new Map<string, BorderCapitalEntry>()
  let active_capitals_list: BorderCapitalEntry[] = []
  let active_polity_names = new Set<string>()
  let active_state_capitals_by_sid = new Map<string, { cap_coords?: [number, number]; capkey?: string; capname?: string }>()
  let active_state_ids = new Set<string>()
  let polity_features_by_name = new Map<string, any>()
  let polity_features_by_sid = new Map<string, any>()

  //Guard clauses
  if (!features || features.length === 0) {
    return {
      acapital_state_ids,
      active_capitals_by_key,
      active_capitals_by_name,
      active_capitals_list,
      active_polity_names,
      active_state_capitals_by_sid,
      active_state_ids,
      polity_features: {
        by_name: polity_features_by_name,
        by_sid: polity_features_by_sid,
      },
    }
  }

  //Function body
  for (let i = 0; i < features.length; i++) {
    let feat = features[i]
    if (!feat)
      continue
    let p = feat.properties || feat
    if (!p)
      continue

    let polity_color = p.color ||
      p.polygonFill ||
      p.fill_color ||
      p.fillColor ||
      p.symbol?.fillColor ||
      p.symbol?.strokeColor ||
      p.strokeColor
    let s_id = p.state_id !== undefined ? String(p.state_id) : (p.id !== undefined ? String(p.id) : undefined)
    let feat_bbox = feat.bbox || p.bbox
    let feat_area = (p.area !== undefined && Number.isFinite(Number(p.area)) && Number(p.area) > 0) ? Number(p.area) : 0
    if (feat_area <= 0 && feat_bbox && Array.isArray(feat_bbox) && feat_bbox.length >= 4)
      feat_area = Math.max(0, (feat_bbox[2] - feat_bbox[0])*(feat_bbox[3] - feat_bbox[1]))
    if (feat_area <= 0 && feat.geometry)
      feat_area = computeGeometryBBoxArea(feat.geometry)

    let feat_meta = {
      area: feat_area,
      bbox: feat_bbox,
      color: polity_color,
      geometry: feat.geometry,
      polity_name: p.name,
      state_id: p.state_id ?? p.id,
    }

    if (s_id) {
      active_state_ids.add(s_id)
      if (!polity_features_by_sid.has(s_id) || feat_area > (polity_features_by_sid.get(s_id)?.area || 0))
        polity_features_by_sid.set(s_id, feat_meta)
    }
    if (p.state_id !== undefined) {
      let raw_sid = String(p.state_id)
      active_state_ids.add(raw_sid)
      if (!polity_features_by_sid.has(raw_sid) || feat_area > (polity_features_by_sid.get(raw_sid)?.area || 0))
        polity_features_by_sid.set(raw_sid, feat_meta)
    }
    if (p.id !== undefined) {
      let raw_id = String(p.id)
      active_state_ids.add(raw_id)
      if (!polity_features_by_sid.has(raw_id) || feat_area > (polity_features_by_sid.get(raw_id)?.area || 0))
        polity_features_by_sid.set(raw_id, feat_meta)
    }
    if (p.name) {
      let nl = String(p.name).toLowerCase().trim()
      active_polity_names.add(nl)
      if (!polity_features_by_name.has(nl) || feat_area > (polity_features_by_name.get(nl)?.area || 0))
        polity_features_by_name.set(nl, feat_meta)
    }
    if (p.name_long) {
      let nll = String(p.name_long).toLowerCase().trim()
      active_polity_names.add(nll)
      if (!polity_features_by_name.has(nll) || feat_area > (polity_features_by_name.get(nll)?.area || 0))
        polity_features_by_name.set(nll, feat_meta)
    }

    if (p.is_acapital) {
      if (s_id)
        acapital_state_ids.add(s_id)
    } else if (p.capname || p.capkey || p.cap_coords || (p.caplong !== undefined && p.caplat !== undefined)) {
      let cap_lat: number | undefined
      let cap_lon: number | undefined
      if (p.cap_coords && Array.isArray(p.cap_coords) && p.cap_coords.length >= 2) {
        cap_lon = p.cap_coords[0]
        cap_lat = p.cap_coords[1]
      } else if (p.caplong !== undefined && p.caplat !== undefined) {
        cap_lon = Number(p.caplong)
        cap_lat = Number(p.caplat)
      }

      let raw_capkey = p.capkey ? String(p.capkey) : ''
      let raw_capname = p.capname ? String(p.capname) : ''
      let cap_lower = raw_capname.toLowerCase().trim()
      let cap_nfd = NON_ASCII_RE.test(cap_lower) ? cap_lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : cap_lower
      let cap_has_special = cap_nfd.includes('(') || cap_nfd.includes('[') || cap_nfd.includes(';') || cap_nfd.includes('.') || cap_nfd.includes('-') || cap_nfd.includes('saint')
      let cap_clean = cap_has_special
        ? cap_nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').split(';')[0].trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/\bsaint\b/g, 'st').replace(/\./g, '')
        : cap_nfd

      let cap_entry: BorderCapitalEntry = {
        area: feat_area,
        bbox: feat_bbox,
        cap_coords: (cap_lon !== undefined && cap_lat !== undefined) ? [cap_lon, cap_lat] : undefined,
        capkey: p.capkey,
        capkey_clean: raw_capkey ? normalizeCityKeyCached(raw_capkey) : '',
        capkey_lower: raw_capkey.toLowerCase().trim(),
        capkey_prim: raw_capkey ? normalizePrimaryCityKeyCached(raw_capkey) : '',
        capname: p.capname,
        capname_clean: cap_clean,
        capname_clean_strip_h: cap_clean.replace(/h$/, ''),
        capname_lower: cap_lower,
        capname_nfd: cap_nfd,
        capname_stem: raw_capname ? normalizeCapitalNameStemCached(raw_capname) : '',
        color: polity_color,
        geometry: feat.geometry,
        is_ghsl_capkey: raw_capkey.startsWith('ghsl-'),
        polity_name: p.name,
        polity_name_lower: p.name ? String(p.name).toLowerCase().trim() : '',
        state_id: p.state_id,
      }

      active_capitals_list.push(cap_entry)

      if (s_id) {
        active_state_capitals_by_sid.set(s_id, {
          cap_coords: cap_entry.cap_coords,
          capkey: p.capkey,
          capname: p.capname,
        })
      }

      if (p.capkey) {
        let existing_k = active_capitals_by_key.get(p.capkey)
        if (shouldReplaceSharedCapital(existing_k, cap_entry)) {
          active_capitals_by_key.set(p.capkey, cap_entry)
          active_capitals_by_key.set(cap_entry.capkey_lower, cap_entry)
          if (cap_entry.capkey_prim)
            active_capitals_by_key.set(cap_entry.capkey_prim, cap_entry)
        }
      }
      if (p.capname) {
        let names = String(p.capname).split(/[,/]/).map((arg0_s: string) => arg0_s.trim().toLowerCase()).filter(Boolean)
        for (let x = 0; x < names.length; x++) {
          let nm = names[x]
          let existing_n = active_capitals_by_name.get(nm)
          if (shouldReplaceSharedCapital(existing_n, cap_entry)) {
            active_capitals_by_name.set(nm, cap_entry)
            let n_nfd = NON_ASCII_RE.test(nm) ? nm.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : nm
            let n_has_special = n_nfd.includes('(') || n_nfd.includes('[') || n_nfd.includes('-') || n_nfd.endsWith('h')
            let n_clean = n_has_special
              ? n_nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/h$/, '')
              : n_nfd
            let n_stem = normalizeCapitalNameStemCached(nm)
            if (n_clean)
              active_capitals_by_name.set(n_clean, cap_entry)
            if (n_stem)
              active_capitals_by_name.set(n_stem, cap_entry)
          }
        }
      }
    }
  }

  //Return statement
  let lookup_result: BorderLookup = {
    acapital_state_ids,
    active_capitals_by_key,
    active_capitals_by_name,
    active_capitals_list,
    active_polity_names,
    active_state_capitals_by_sid,
    active_state_ids,
    polity_features: {
      by_name: polity_features_by_name,
      by_sid: polity_features_by_sid,
    },
  }
  if (features)
    border_lookup_cache.set(features, lookup_result)
  return lookup_result
}


/**
 * Computes a cheap stable signature for a borders payload to deduplicate `SET_BORDERS_CONTEXT` posts.
 *
 * @param {any} arg0_borders_data
 *
 * @returns {string}
 */
export function computeBordersContextSignature (arg0_borders_data: any): string {
  //Convert from parameters
  let bd = arg0_borders_data

  //Guard clauses
  if (!bd)
    return 'none'
  if (bd.binary) {
    let bin: SubadminBinarySlice = bd.binary
    return `bin:${bin.year}:${bin.month}:${bin.day}:${bin.tiers[0].feat_count}:${bin.adm0_meta.length}`
  }

  //Declare local instance variables
  let feats = Array.isArray(bd.features) ? bd.features : []
  let len = feats.length

  //Guard clauses
  if (len === 0)
    return `empty:${bd.year ?? ''}:${bd.date ?? ''}`

  //Function body
  let f0 = feats[0]
  let f1 = feats[len - 1]
  let p0 = f0?.properties || {}
  let p1 = f1?.properties || {}

  //Return statement
  return `${bd.year ?? ''}:${bd.date ?? ''}:${len}:${p0.state_id ?? f0?.id ?? ''}:${p0.capkey ?? ''}:${p1.state_id ?? f1?.id ?? ''}:${p1.capkey ?? ''}`
}


/**
 * Downsamples a GeoJSON ring into `<= max_pts` rounded vertices for fast point-in-polygon checks.
 *
 * @param {number[][]} arg0_ring
 * @param {number} [arg1_max_pts=32]
 *
 * @returns {number[][]}
 */
function simplifyBorderRing (arg0_ring: number[][], arg1_max_pts: number = 32): number[][] {
  let max_pts = arg1_max_pts
  let ring = arg0_ring
  if (!Array.isArray(ring) || ring.length === 0)
    return ring
  let out: number[][] = []
  let step = (ring.length > max_pts) ? Math.max(1, Math.ceil((ring.length - 1)/(max_pts - 1))) : 1
  for (let i = 0; i < ring.length - 1; i += step)
    out.push([Math.round(ring[i][0]*100)/100, Math.round(ring[i][1]*100)/100])
  let last = ring[ring.length - 1]
  out.push([Math.round(last[0]*100)/100, Math.round(last[1]*100)/100])
  return out
}


/**
 * Flattens a slice `[v0..v1)` of Float32 `[lon, lat]` pairs into `dst_coords` with `<= max_pts` vertices rounded to 0.01 deg.
 */
function appendSimplifiedBinaryRingFlat (
  arg0_pos: Float32Array,
  arg1_v0: number,
  arg2_v1: number,
  arg3_max_pts: number,
  arg4_dst_coords: number[]
): void {
  let dst = arg4_dst_coords
  let max_pts = arg3_max_pts
  let pos = arg0_pos
  let v0 = arg1_v0
  let v1 = arg2_v1
  let len = v1 - v0
  if (len <= 0)
    return
  let step = (len > max_pts) ? Math.max(1, Math.ceil((len - 1)/(max_pts - 1))) : 1
  for (let v = v0; v < v1 - 1; v += step)
    dst.push(Math.round(pos[v*2]*100)/100, Math.round(pos[v*2 + 1]*100)/100)
  let last_v = v1 - 1
  dst.push(Math.round(pos[last_v*2]*100)/100, Math.round(pos[last_v*2 + 1]*100)/100)
}


/**
 * Simplifies GeoJSON polygon/multipolygon border geometries prior to worker transfer.
 *
 * @param {any} arg0_geometry
 *
 * @returns {any}
 */
function simplifyBorderGeometry (arg0_geometry: any): any {
  let geom = arg0_geometry
  if (!geom || !geom.type || !Array.isArray(geom.coordinates))
    return undefined

  if (geom.type === 'Polygon') {
    let rings = geom.coordinates.map((arg0_ring: number[][]) => simplifyBorderRing(arg0_ring, 32))
    return { coordinates: rings, type: 'Polygon' }
  }
  if (geom.type === 'MultiPolygon') {
    let poly_bbox_list: number[] = []
    let polys: number[][][][] = []
    for (let i = 0; i < geom.coordinates.length; i++) {
      let poly = geom.coordinates[i]
      if (!Array.isArray(poly) || poly.length === 0)
        continue
      let outer = poly[0]
      if (Array.isArray(outer) && outer.length >= 3) {
        let min_x = outer[0][0]
        let max_x = outer[0][0]
        let min_y = outer[0][1]
        let max_y = outer[0][1]
        for (let k = 1; k < outer.length; k++) {
          let px = outer[k][0]
          let py = outer[k][1]
          if (px < min_x)
            min_x = px
          if (px > max_x)
            max_x = px
          if (py < min_y)
            min_y = py
          if (py > max_y)
            max_y = py
        }
        if ((max_x - min_x) < 0.15 && (max_y - min_y) < 0.15 && geom.coordinates.length > 4)
          continue
      }
      let simp_poly = poly.map((arg0_ring: number[][]) => simplifyBorderRing(arg0_ring, 24))
      let s_outer = simp_poly[0]
      let pb_min_x = Infinity
      let pb_min_y = Infinity
      let pb_max_x = -Infinity
      let pb_max_y = -Infinity
      if (Array.isArray(s_outer)) {
        for (let k = 0; k < s_outer.length; k++) {
          let px = s_outer[k][0]
          let py = s_outer[k][1]
          if (px < pb_min_x)
            pb_min_x = px
          if (px > pb_max_x)
            pb_max_x = px
          if (py < pb_min_y)
            pb_min_y = py
          if (py > pb_max_y)
            pb_max_y = py
        }
      }
      poly_bbox_list.push(pb_min_x, pb_min_y, pb_max_x, pb_max_y)
      polys.push(simp_poly)
    }
    return { coordinates: polys, poly_bboxes: new Float32Array(poly_bbox_list), type: 'MultiPolygon' }
  }

  return undefined
}


/**
 * Extracts minimal ADM0 border features directly from a `SubadminBinarySlice` without materialising full GeoJSON objects.
 *
 * @param {SubadminBinarySlice} arg0_bin
 *
 * @returns {CompactBorderFeature[]}
 */
export function extractCompactBorderFeaturesFromBinary (arg0_bin: SubadminBinarySlice): CompactBorderFeature[] {
  //Convert from parameters
  let bin = arg0_bin
  if (Array.isArray((bin as any).stadester_compact_features))
    return (bin as any).stadester_compact_features
  let cached = binary_border_extract_cache.get(bin)
  if (cached)
    return cached

  let n0 = bin.tiers?.[0]?.feat_count ?? 0

  //Guard clauses
  if (n0 === 0)
    return []

  //Declare local instance variables
  let out: CompactBorderFeature[] = new Array(n0)
  let pos = bin.positions

  //Function body
  for (let i = 0; i < n0; i++) {
    let raw_meta: any = (i < bin.adm0_meta.length && bin.adm0_meta[i]) ? bin.adm0_meta[i] : null
    if (!raw_meta && bin.lazy_adm0_meta && i < bin.lazy_adm0_meta.meta_ids.length) {
      let mid = bin.lazy_adm0_meta.meta_ids[i]
      let shared_cache = bin.lazy_adm0_meta.parsed_cache
      if (shared_cache && shared_cache[mid] !== undefined) {
        raw_meta = shared_cache[mid]
        bin.adm0_meta[i] = raw_meta
      } else {
        let j_start = bin.lazy_adm0_meta.json_offsets[mid]
        let j_end = bin.lazy_adm0_meta.json_offsets[mid + 1]
        if (j_end > j_start) {
          try {
            let view = bin.lazy_adm0_meta.json_bytes.subarray(j_start, j_end)
            let json_str = shared_border_text_decoder
              ? shared_border_text_decoder.decode(view)
              : Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('utf8')
            raw_meta = JSON.parse(json_str)
            if (shared_cache)
              shared_cache[mid] = raw_meta
            bin.adm0_meta[i] = raw_meta
          } catch {
            raw_meta = null
          }
        }
      }
    }
    if (!raw_meta)
      raw_meta = {}
    let meta = (raw_meta && typeof raw_meta.properties === 'object' && raw_meta.properties)
      ? raw_meta.properties
      : (raw_meta || {})
    let bbox: number[] = [
      bin.bboxes[i*4],
      bin.bboxes[i*4 + 1],
      bin.bboxes[i*4 + 2],
      bin.bboxes[i*4 + 3],
    ]
    let poly_start = bin.feature_poly_starts[i]
    let poly_end = bin.feature_poly_starts[i + 1]
    let geom: any = undefined

    if (poly_end > poly_start) {
      let poly_cnt = poly_end - poly_start
      let flat_coords: number[] = []
      let poly_bbox_list: number[] = []
      let poly_ring_ends: number[] = []
      let ring_ends: number[] = []
      let max_pts = poly_cnt === 1 ? 32 : 24

      for (let p = poly_start; p < poly_end; p++) {
        let r0 = bin.poly_ring_starts[p]
        let r1 = bin.poly_ring_starts[p + 1]
        if (r1 <= r0)
          continue
        let ov0 = bin.ring_vert_starts[r0]
        let ov1 = bin.ring_vert_starts[r0 + 1]
        if (poly_cnt > 4 && (ov1 - ov0) >= 3) {
          let min_x = pos[ov0*2]
          let max_x = min_x
          let min_y = pos[ov0*2 + 1]
          let max_y = min_y
          for (let v = ov0 + 1; v < ov1; v++) {
            let px = pos[v*2]
            let py = pos[v*2 + 1]
            if (px < min_x)
              min_x = px
            if (px > max_x)
              max_x = px
            if (py < min_y)
              min_y = py
            if (py > max_y)
              max_y = py
          }
          if ((max_x - min_x) < 0.15 && (max_y - min_y) < 0.15)
            continue
        }
        let outer_start_idx = flat_coords.length
        for (let r = r0; r < r1; r++) {
          appendSimplifiedBinaryRingFlat(pos, bin.ring_vert_starts[r], bin.ring_vert_starts[r + 1], max_pts, flat_coords)
          ring_ends.push(flat_coords.length >>> 1)
          if (r === r0) {
            let pb_min_x = Infinity
            let pb_min_y = Infinity
            let pb_max_x = -Infinity
            let pb_max_y = -Infinity
            for (let k = outer_start_idx; k < flat_coords.length; k += 2) {
              let px = flat_coords[k]
              let py = flat_coords[k + 1]
              if (px < pb_min_x)
                pb_min_x = px
              if (px > pb_max_x)
                pb_max_x = px
              if (py < pb_min_y)
                pb_min_y = py
              if (py > pb_max_y)
                pb_max_y = py
            }
            poly_bbox_list.push(pb_min_x, pb_min_y, pb_max_x, pb_max_y)
          }
        }
        poly_ring_ends.push(ring_ends.length)
      }
      geom = {
        coords: new Float32Array(flat_coords),
        poly_bboxes: new Float32Array(poly_bbox_list),
        poly_ring_ends: new Uint32Array(poly_ring_ends),
        ring_ends: new Uint32Array(ring_ends),
        type: 'FlatMultiPolygon',
      }
    }

    let rgba_u32 = bin.feature_fill_rgba[i]
    let packed_hex = rgba_u32 !== 0
      ? `#${((rgba_u32 >>> 24) & 255).toString(16).padStart(2, '0')}${((rgba_u32 >>> 16) & 255).toString(16).padStart(2, '0')}${((rgba_u32 >>> 8) & 255).toString(16).padStart(2, '0')}`
      : undefined
    let polity_color = meta.polygonFill ||
      meta.symbol?.polygonFill ||
      meta.fill_color ||
      meta.fillColor ||
      meta.color ||
      meta.symbol?.fillColor ||
      meta.symbol?.strokeColor ||
      meta.strokeColor ||
      packed_hex
    let resolved_state_id = meta.state_id !== undefined
      ? meta.state_id
      : (bin.state_ids[i] >= 0 ? bin.state_ids[i] : undefined)

    out[i] = {
      area: meta.area !== undefined ? Number(meta.area) : undefined,
      bbox,
      cap_coords: (Array.isArray(meta.cap_coords) && meta.cap_coords.length >= 2)
        ? [Number(meta.cap_coords[0]), Number(meta.cap_coords[1])]
        : undefined,
      capkey: meta.capkey,
      caplat: meta.caplat !== undefined ? Number(meta.caplat) : undefined,
      caplong: meta.caplong !== undefined ? Number(meta.caplong) : undefined,
      capname: meta.capname,
      color: polity_color,
      geometry: geom,
      id: raw_meta.raw_id !== undefined ? raw_meta.raw_id : (meta.id !== undefined ? meta.id : resolved_state_id),
      is_acapital: Boolean(meta.is_acapital),
      name: meta.name,
      name_long: meta.name_long,
      state_id: resolved_state_id,
    }
  }

  //Return statement
  binary_border_extract_cache.set(bin, out)
  return out
}


/**
 * Extracts minimal serialisable border feature payloads for postMessage transfer to the Stadestér Web Worker.
 *
 * @param {any} arg0_borders_data
 *
 * @returns {CompactBorderFeature[]}
 */
export function extractCompactBorderFeatures (arg0_borders_data: any): CompactBorderFeature[] {
  //Convert from parameters
  let borders_data = arg0_borders_data

  //Guard clauses
  if (!borders_data)
    return []
  if (borders_data.binary && borders_data.binary.tiers?.[0]?.feat_count > 0)
    return extractCompactBorderFeaturesFromBinary(borders_data.binary)
  if (!Array.isArray(borders_data.features) || borders_data.features.length === 0)
    return []

  //Declare local instance variables
  let features = borders_data.features
  let out: CompactBorderFeature[] = new Array(features.length)

  //Function body
  for (let i = 0; i < features.length; i++) {
    let feat = features[i]
    let p = feat?.properties || {}
    let polity_color = p.polygonFill ||
      p.symbol?.polygonFill ||
      p.fill_color ||
      p.fillColor ||
      p.color ||
      p.symbol?.fillColor ||
      p.symbol?.strokeColor ||
      p.strokeColor

    out[i] = {
      area: p.area !== undefined ? Number(p.area) : undefined,
      bbox: feat?.bbox || p.bbox,
      cap_coords: (Array.isArray(p.cap_coords) && p.cap_coords.length >= 2)
        ? [Number(p.cap_coords[0]), Number(p.cap_coords[1])]
        : undefined,
      capkey: p.capkey,
      caplat: p.caplat !== undefined ? Number(p.caplat) : undefined,
      caplong: p.caplong !== undefined ? Number(p.caplong) : undefined,
      capname: p.capname,
      color: polity_color,
      geometry: simplifyBorderGeometry(feat?.geometry),
      id: p.id,
      is_acapital: Boolean(p.is_acapital),
      name: p.name,
      name_long: p.name_long,
      state_id: p.state_id,
    }
  }

  //Return statement
  return out
}
