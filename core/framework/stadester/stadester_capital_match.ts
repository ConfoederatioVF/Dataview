import {
  normalizeCapitalNameStemCached,
  normalizeCityKeyCached,
  normalizePrimaryCityKeyCached,
} from './stadester_border_context.ts'
export {
  normalizeCapitalNameStemCached,
  normalizeCityKeyCached,
  normalizePrimaryCityKeyCached,
}
import { stripBracketedPostfixes } from './city_name_framework.ts'
import {
  decodeColumnarUtf8String,
  getColumnarOtherNames,
  type BorderCapitalEntry,
  type StadesterColumnarSlice,
} from './stadester_wire_decoder.ts'

export interface CandidateMatchTokens {
  clean_h: Set<string>
  lower: Set<string>
  nfd: Set<string>
  stems: Set<string>
}

export interface CandidateCityMeta {
  country_l: string
  id?: string
  key: string
  key_base?: string
  key_clean?: string
  key_lower: string
  key_prim?: string
  lat: number
  lon: number
  match_tokens?: CandidateMatchTokens
  name: string
  name_clean?: string
  name_clean_raw?: string
  name_clean_strip_h?: string
  name_lower: string
  name_nfd?: string
  name_stem?: string
  other_names?: string[]
  pop: number
  short_lower?: string
  short_nfd?: string
  short_stem?: string
}

interface FlatGeoJsonCache {
  coords: Float32Array
  poly_bboxes: Float32Array
  poly_ring_ends: Uint32Array
  ring_ends: Uint32Array
}

let MAX_CANDIDATE_META_CACHE = 16384
let MAX_NORM_CACHE_SIZE = 4096
let MAX_PIP_CACHE_PER_GEOM = 4096
let NON_ASCII_RE = /[^\u0020-\u007E]/
let cache_short_label = new Map<string, string>()
let candidate_meta_global_cache = new Map<string, CandidateCityMeta>()
let geojson_flat_cache = new WeakMap<object, FlatGeoJsonCache>()
let pip_geom_cache = new WeakMap<object, Map<string, boolean>>()


/**
 * Bounded cached wrapper around `getShortCityLabel`.
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
export function getShortCityLabelCached (arg0_name: string): string {
  if (!arg0_name)
    return ''
  let hit = cache_short_label.get(arg0_name)
  if (hit !== undefined)
    return hit
  let val = getShortCityLabel(arg0_name)
  if (cache_short_label.size >= MAX_NORM_CACHE_SIZE)
    cache_short_label.clear()
  cache_short_label.set(arg0_name, val)
  return val
}


/**
 * Returns the short display label for a city by extracting the first word prior to semicolons or commas,
 * stripping bracketed postfixes first.
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
export function getShortCityLabel (arg0_name: string): string {
  //Convert from parameters
  let name = arg0_name

  //Guard clauses
  if (!name)
    return ''

  //Function body
  let semi_idx = name.indexOf(';')
  let head = (semi_idx !== -1 ? name.slice(0, semi_idx) : name).trim()
  let before_semi = (head.includes('(') || head.includes('[')) ? stripBracketedPostfixes(head) : head
  let first_word = before_semi.split(/[\s,]+/)[0].trim()

  //Return statement
  return first_word || before_semi
}


function isPointInFlatRing (
  arg0_lon: number,
  arg1_lat: number,
  arg2_coords: Float32Array,
  arg3_v0: number,
  arg4_v1: number
): boolean {
  let len = arg4_v1 - arg3_v0
  if (len < 3)
    return false
  let coords = arg2_coords
  let inside = false
  let lat = arg1_lat
  let lon = arg0_lon

  for (let i = arg3_v0, j = arg4_v1 - 1; i < arg4_v1; j = i++) {
    let xi = coords[i*2]
    let yi = coords[i*2 + 1]
    let xj = coords[j*2]
    let yj = coords[j*2 + 1]
    if (((yi > lat) !== (yj > lat)) && (lon < ((xj - xi)*(lat - yi))/((yj - yi) || 1e-12) + xi))
      inside = !inside
  }
  return inside
}


function isPointInFlatPolys (
  arg0_lon: number,
  arg1_lat: number,
  arg2_coords: Float32Array,
  arg3_ring_ends: Uint32Array,
  arg4_poly_ring_ends: Uint32Array,
  arg5_poly_bboxes?: Float32Array
): boolean {
  let coords = arg2_coords
  let lat = arg1_lat
  let lon = arg0_lon
  let poly_bboxes = arg5_poly_bboxes
  let poly_ring_ends = arg4_poly_ring_ends
  let ring_ends = arg3_ring_ends
  let r_start = 0

  for (let p = 0; p < poly_ring_ends.length; p++) {
    let r_end = poly_ring_ends[p]
    if (poly_bboxes && (p*4 + 3) < poly_bboxes.length) {
      if (
        lon < poly_bboxes[p*4] ||
        lon > poly_bboxes[p*4 + 2] ||
        lat < poly_bboxes[p*4 + 1] ||
        lat > poly_bboxes[p*4 + 3]
      ) {
        r_start = r_end
        continue
      }
    }
    if (r_end > r_start) {
      let ov0 = r_start === 0 ? 0 : ring_ends[r_start - 1]
      let ov1 = ring_ends[r_start]
      if (isPointInFlatRing(lon, lat, coords, ov0, ov1)) {
        let in_hole = false
        for (let r = r_start + 1; r < r_end; r++) {
          let hv0 = ring_ends[r - 1]
          let hv1 = ring_ends[r]
          if (isPointInFlatRing(lon, lat, coords, hv0, hv1)) {
            in_hole = true
            break
          }
        }
        if (!in_hole)
          return true
      }
    }
    r_start = r_end
  }
  return false
}


function getOrBuildFlatGeoJson (arg0_geometry: any): FlatGeoJsonCache | null {
  let hit = geojson_flat_cache.get(arg0_geometry)
  if (hit)
    return hit
  if (!arg0_geometry || !Array.isArray(arg0_geometry.coordinates))
    return null

  let polys: number[][][][] = arg0_geometry.type === 'Polygon'
    ? [arg0_geometry.coordinates]
    : (arg0_geometry.type === 'MultiPolygon' ? arg0_geometry.coordinates : [])
  if (polys.length === 0)
    return null

  let total_rings = 0
  let total_verts = 0
  for (let p = 0; p < polys.length; p++) {
    let rings = polys[p]
    if (!rings)
      continue
    total_rings += rings.length
    for (let r = 0; r < rings.length; r++)
      total_verts += rings[r] ? rings[r].length : 0
  }

  let coords = new Float32Array(total_verts*2)
  let poly_bboxes = new Float32Array(polys.length*4)
  let poly_ring_ends = new Uint32Array(polys.length)
  let ring_ends = new Uint32Array(total_rings)
  let r_cur = 0
  let v_cur = 0

  for (let p = 0; p < polys.length; p++) {
    let rings = polys[p]
    let min_x = Infinity
    let min_y = Infinity
    let max_x = -Infinity
    let max_y = -Infinity
    if (rings) {
      for (let r = 0; r < rings.length; r++) {
        let ring = rings[r]
        if (ring) {
          for (let k = 0; k < ring.length; k++) {
            let rx = ring[k][0]
            let ry = ring[k][1]
            coords[v_cur*2] = rx
            coords[v_cur*2 + 1] = ry
            v_cur++
            if (r === 0) {
              if (rx < min_x)
                min_x = rx
              if (rx > max_x)
                max_x = rx
              if (ry < min_y)
                min_y = ry
              if (ry > max_y)
                max_y = ry
            }
          }
        }
        ring_ends[r_cur++] = v_cur
      }
    }
    poly_bboxes[p*4] = min_x
    poly_bboxes[p*4 + 1] = min_y
    poly_bboxes[p*4 + 2] = max_x
    poly_bboxes[p*4 + 3] = max_y
    poly_ring_ends[p] = r_cur
  }

  let flat: FlatGeoJsonCache = { coords, poly_bboxes, poly_ring_ends, ring_ends }
  geojson_flat_cache.set(arg0_geometry, flat)
  return flat
}


function isPointInGeoJsonGeometry (arg0_lon: number, arg1_lat: number, arg2_geometry: any): boolean {
  let geometry = arg2_geometry
  let lat = arg1_lat
  let lon = arg0_lon

  if (!geometry || !geometry.type)
    return true

  if (geometry.type === 'FlatMultiPolygon' && geometry.coords && geometry.ring_ends && geometry.poly_ring_ends)
    return isPointInFlatPolys(lon, lat, geometry.coords, geometry.ring_ends, geometry.poly_ring_ends, geometry.poly_bboxes)

  if (!geometry.coordinates)
    return true

  if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') {
    let flat = getOrBuildFlatGeoJson(geometry)
    if (flat)
      return isPointInFlatPolys(lon, lat, flat.coords, flat.ring_ends, flat.poly_ring_ends, flat.poly_bboxes)
    return false
  }
  return true
}


/**
 * Checks whether a coordinate lies inside (or within coastal grace of) a border feature's GeoJSON polygon or FlatMultiPolygon & bbox.
 *
 * @param {number} arg0_lon
 * @param {number} arg1_lat
 * @param {number[]} [arg2_bbox]
 * @param {any} [arg3_geometry]
 * @param {number} [arg4_tol=0.35]
 *
 * @returns {boolean}
 */
export function isCityInsideBorderFeature (
  arg0_lon: number,
  arg1_lat: number,
  arg2_bbox?: number[],
  arg3_geometry?: any,
  arg4_tol: number = 0.35
): boolean {
  let bbox = arg2_bbox
  let geometry = arg3_geometry
  let lat = arg1_lat
  let lon = arg0_lon
  let tol = arg4_tol

  if (!Number.isFinite(lon) || !Number.isFinite(lat))
    return false

  if (bbox && Array.isArray(bbox) && bbox.length >= 4) {
    let span = Math.max(Math.abs(bbox[2] - bbox[0]), Math.abs(bbox[3] - bbox[1]))
    let effective_pad = span < 1.5 ? Math.min(tol, Math.max(0.2, span*0.5)) : tol
    if (lon < bbox[0] - effective_pad || lon > bbox[2] + effective_pad || lat < bbox[1] - effective_pad || lat > bbox[3] + effective_pad)
      return false
  }

  if (geometry && (geometry.coordinates || geometry.coords)) {
    let g_cache = pip_geom_cache.get(geometry)
    let coord_key = `${lon},${lat},${tol}`
    if (g_cache) {
      let memo = g_cache.get(coord_key)
      if (memo !== undefined)
        return memo
    } else {
      g_cache = new Map()
      pip_geom_cache.set(geometry, g_cache)
    }

    let pip_res = false
    if (isPointInGeoJsonGeometry(lon, lat, geometry)) {
      pip_res = true
    } else {
      let r = Math.min(0.14, tol)
      let offsets: Array<[number, number]> = [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [r, -r], [-r, r], [-r, -r]]
      for (let k = 0; k < offsets.length; k++) {
        if (isPointInGeoJsonGeometry(lon + offsets[k][0], lat + offsets[k][1], geometry)) {
          pip_res = true
          break
        }
      }
    }

    if (g_cache.size < MAX_PIP_CACHE_PER_GEOM)
      g_cache.set(coord_key, pip_res)
    return pip_res
  }

  return true
}


/**
 * Checks whether a city object (or columnar candidate metadata) matches an authoritative capital name.
 *
 * @param {any} arg0_city
 * @param {string} [arg1_cap_name]
 *
 * @returns {boolean}
 */
export function doesCityMatchCapitalName (arg0_city: any, arg1_cap_name?: string): boolean {
  let cap_name = arg1_cap_name
  let city = arg0_city

  if (!city || !cap_name)
    return false

  let cap_lower = cap_name.toLowerCase().trim()
  let cap_nfd = NON_ASCII_RE.test(cap_lower) ? cap_lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : cap_lower
  let cap_stem = normalizeCapitalNameStemCached(cap_name)
  let clean_cap = cap_nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').split(';')[0].trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/\bsaint\b/g, 'st').replace(/\./g, '')
  let clean_cap_strip_h = clean_cap.replace(/h$/, '')

  let candidate_names: string[] = []
  if (city.name)
    candidate_names.push(String(city.name))
  if (city.shortName)
    candidate_names.push(String(city.shortName))
  if (city.key) {
    let key_base = String(city.key).replace(/^(stadester|ghsl|oxford)-/i, '').split('-')[0].replace(/\(.*?\)/g, '').trim()
    if (key_base)
      candidate_names.push(key_base)
  }
  if (Array.isArray(city.other_names)) {
    for (let i = 0; i < city.other_names.length; i++)
      candidate_names.push(String(city.other_names[i]))
  } else if (typeof city.other_names === 'string') {
    candidate_names.push(city.other_names)
  }
  if (Array.isArray(city.historical_names)) {
    for (let i = 0; i < city.historical_names.length; i++) {
      if (city.historical_names[i]?.name)
        candidate_names.push(String(city.historical_names[i].name))
    }
  }

  for (let i = 0; i < candidate_names.length; i++) {
    let parts = candidate_names[i].split(';')
    for (let x = 0; x < parts.length; x++) {
      let c_lower = parts[x].toLowerCase().trim()
      if (!c_lower)
        continue
      let c_nfd = NON_ASCII_RE.test(c_lower) ? c_lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : c_lower
      let c_stem = normalizeCapitalNameStemCached(parts[x])
      let clean_c = c_nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/\bsaint\b/g, 'st').replace(/\./g, '')
      let clean_c_strip_h = clean_c.replace(/h$/, '')
      if (
        c_lower === cap_lower ||
        c_nfd === cap_nfd ||
        clean_c === clean_cap ||
        (cap_stem.length >= 3 && c_stem === cap_stem) ||
        (clean_c_strip_h.length >= 3 && clean_c_strip_h === clean_cap_strip_h)
      ) {
        return true
      }
    }
  }

  return false
}


export function getKeyClean (arg0_meta: CandidateCityMeta): string {
  if (arg0_meta.key_clean === undefined)
    arg0_meta.key_clean = normalizeCityKeyCached(arg0_meta.key)
  return arg0_meta.key_clean
}


export function getKeyPrim (arg0_meta: CandidateCityMeta): string {
  if (arg0_meta.key_prim === undefined)
    arg0_meta.key_prim = normalizePrimaryCityKeyCached(arg0_meta.key)
  return arg0_meta.key_prim
}


export function getNameNfd (arg0_meta: CandidateCityMeta): string {
  if (arg0_meta.name_nfd === undefined) {
    let nl = arg0_meta.name_lower
    arg0_meta.name_nfd = NON_ASCII_RE.test(nl) ? nl.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : nl
  }
  return arg0_meta.name_nfd
}


export function getNameClean (arg0_meta: CandidateCityMeta): string {
  if (arg0_meta.name_clean === undefined) {
    let nfd = getNameNfd(arg0_meta)
    let has_special = nfd.includes('(') || nfd.includes('[') || nfd.includes('-') || nfd.endsWith('h')
    arg0_meta.name_clean = has_special
      ? nfd
          .replace(/\(.*?\)/g, '')
          .replace(/\(s\)/gi, '')
          .trim()
          .replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '')
          .replace(/h$/, '')
      : nfd
  }
  return arg0_meta.name_clean
}


export function getNameCleanRaw (arg0_meta: CandidateCityMeta): string {
  if (arg0_meta.name_clean_raw === undefined) {
    let nfd = getNameNfd(arg0_meta)
    let has_special = nfd.includes('(') || nfd.includes('[') || nfd.includes('.') || nfd.includes('-') || nfd.includes('saint')
    let raw_c = has_special
      ? nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/\bsaint\b/g, 'st').replace(/\./g, '')
      : nfd
    arg0_meta.name_clean_raw = raw_c
    arg0_meta.name_clean_strip_h = raw_c.endsWith('h') ? raw_c.slice(0, -1) : raw_c
  }
  return arg0_meta.name_clean_raw
}


export function getNameStem (arg0_meta: CandidateCityMeta): string {
  if (arg0_meta.name_stem === undefined)
    arg0_meta.name_stem = normalizeCapitalNameStemCached(arg0_meta.name)
  return arg0_meta.name_stem
}


export function getShortLower (arg0_meta: CandidateCityMeta): string {
  if (arg0_meta.short_lower === undefined)
    arg0_meta.short_lower = getShortCityLabelCached(arg0_meta.name).toLowerCase().trim()
  return arg0_meta.short_lower
}


export function getShortNfd (arg0_meta: CandidateCityMeta): string {
  if (arg0_meta.short_nfd === undefined) {
    let sl = getShortLower(arg0_meta)
    arg0_meta.short_nfd = NON_ASCII_RE.test(sl) ? sl.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : sl
  }
  return arg0_meta.short_nfd
}


export function getShortStem (arg0_meta: CandidateCityMeta): string {
  if (arg0_meta.short_stem === undefined)
    arg0_meta.short_stem = normalizeCapitalNameStemCached(getShortCityLabelCached(arg0_meta.name))
  return arg0_meta.short_stem
}


function matchesRawStringInline (
  arg0_raw: string,
  arg1_cap_lower: string,
  arg2_cap_nfd: string,
  arg3_cap_clean: string,
  arg4_cap_strip_h: string,
  arg5_cap_stem: string
): boolean {
  let raw = arg0_raw
  if (!raw)
    return false
  let has_semi = raw.includes(';')
  let count = has_semi ? raw.split(';').length : 1
  let parts = has_semi ? raw.split(';') : null

  for (let i = 0; i < count; i++) {
    let seg = parts ? parts[i] : raw
    let c_lower = seg.toLowerCase().trim()
    if (!c_lower)
      continue
    if (c_lower === arg1_cap_lower)
      return true
    let c_nfd = NON_ASCII_RE.test(c_lower) ? c_lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : c_lower
    if (c_nfd === arg2_cap_nfd)
      return true
    let has_special = c_nfd.includes('(') || c_nfd.includes('[') || c_nfd.includes('.') || c_nfd.includes('-') || c_nfd.includes('saint')
    let clean_c = has_special
      ? c_nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/\bsaint\b/g, 'st').replace(/\./g, '')
      : c_nfd
    if (arg3_cap_clean && clean_c === arg3_cap_clean)
      return true
    if (arg4_cap_strip_h.length >= 3 && clean_c === arg4_cap_strip_h)
      return true
    let clean_c_strip_h = clean_c.endsWith('h') ? clean_c.slice(0, -1) : clean_c
    if (clean_c_strip_h.length >= 3 && ((arg3_cap_clean && clean_c_strip_h === arg3_cap_clean) || (arg4_cap_strip_h.length >= 3 && clean_c_strip_h === arg4_cap_strip_h)))
      return true
    if (arg5_cap_stem.length >= 3) {
      let c_stem = normalizeCapitalNameStemCached(seg)
      if (c_stem === arg5_cap_stem)
        return true
    }
  }
  return false
}


function matchesCandidateFieldsInline (
  arg0_meta: CandidateCityMeta,
  arg1_cap_lower: string,
  arg2_cap_nfd: string,
  arg3_cap_clean: string,
  arg4_cap_strip_h: string,
  arg5_cap_stem: string
): boolean {
  let m = arg0_meta
  if (m.name_lower === arg1_cap_lower)
    return true
  if (m.match_tokens) {
    let t = m.match_tokens
    return Boolean(
      t.lower.has(arg1_cap_lower) ||
      t.nfd.has(arg2_cap_nfd) ||
      (arg3_cap_clean && t.clean_h.has(arg3_cap_clean)) ||
      (arg4_cap_strip_h.length >= 3 && t.clean_h.has(arg4_cap_strip_h)) ||
      (arg5_cap_stem.length >= 3 && t.stems.has(arg5_cap_stem))
    )
  }

  if (m.name) {
    if (!m.name.includes(';')) {
      let c_nfd = getNameNfd(m)
      if (c_nfd === arg2_cap_nfd)
        return true
      let clean_c = getNameCleanRaw(m)
      if (arg3_cap_clean && clean_c === arg3_cap_clean)
        return true
      if (arg4_cap_strip_h.length >= 3 && clean_c === arg4_cap_strip_h)
        return true
      let clean_c_strip_h = m.name_clean_strip_h!
      if (clean_c_strip_h.length >= 3 && ((arg3_cap_clean && clean_c_strip_h === arg3_cap_clean) || (arg4_cap_strip_h.length >= 3 && clean_c_strip_h === arg4_cap_strip_h)))
        return true
      if (arg5_cap_stem.length >= 3 && getNameStem(m) === arg5_cap_stem)
        return true
    } else if (matchesRawStringInline(m.name, arg1_cap_lower, arg2_cap_nfd, arg3_cap_clean, arg4_cap_strip_h, arg5_cap_stem)) {
      return true
    }
  }
  let sl = getShortLower(m)
  if (sl && sl !== m.name_lower && matchesRawStringInline(sl, arg1_cap_lower, arg2_cap_nfd, arg3_cap_clean, arg4_cap_strip_h, arg5_cap_stem))
    return true

  if (m.key) {
    if (m.key_base === undefined)
      m.key_base = m.key.replace(/^(stadester|ghsl|oxford)-/i, '').split('-')[0].replace(/\(.*?\)/g, '').trim()
    if (m.key_base && m.key_base !== m.name && matchesRawStringInline(m.key_base, arg1_cap_lower, arg2_cap_nfd, arg3_cap_clean, arg4_cap_strip_h, arg5_cap_stem))
      return true
  }

  if (m.other_names) {
    for (let i = 0; i < m.other_names.length; i++) {
      if (matchesRawStringInline(m.other_names[i], arg1_cap_lower, arg2_cap_nfd, arg3_cap_clean, arg4_cap_strip_h, arg5_cap_stem))
        return true
    }
  }
  return false
}


export function getCandidateMatchTokens (arg0_meta: CandidateCityMeta): CandidateMatchTokens {
  let meta = arg0_meta
  if (meta.match_tokens)
    return meta.match_tokens

  let clean_h = new Set<string>()
  let lower = new Set<string>()
  let nfd = new Set<string>()
  let stems = new Set<string>()

  let addToken = function (arg0_raw?: string): void {
    if (!arg0_raw)
      return
    let parts = arg0_raw.split(';')
    for (let i = 0; i < parts.length; i++) {
      let c_lower = parts[i].toLowerCase().trim()
      if (!c_lower)
        continue
      let c_nfd = NON_ASCII_RE.test(c_lower) ? c_lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : c_lower
      let c_stem = normalizeCapitalNameStemCached(parts[i])
      let clean_c = c_nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/\bsaint\b/g, 'st').replace(/\./g, '')
      let clean_c_strip_h = clean_c.replace(/h$/, '')
      lower.add(c_lower)
      nfd.add(c_nfd)
      if (clean_c)
        clean_h.add(clean_c)
      if (clean_c_strip_h.length >= 3)
        clean_h.add(clean_c_strip_h)
      if (c_stem && c_stem.length >= 3)
        stems.add(c_stem)
    }
  }

  addToken(meta.name)
  addToken(getShortLower(meta))
  if (meta.key) {
    if (meta.key_base === undefined)
      meta.key_base = meta.key.replace(/^(stadester|ghsl|oxford)-/i, '').split('-')[0].replace(/\(.*?\)/g, '').trim()
    addToken(meta.key_base)
  }
  if (meta.other_names) {
    for (let i = 0; i < meta.other_names.length; i++)
      addToken(meta.other_names[i])
  }

  let tokens: CandidateMatchTokens = { clean_h, lower, nfd, stems }
  meta.match_tokens = tokens
  return tokens
}


export function doesCandidateMatchRawName (arg0_meta: CandidateCityMeta, arg1_cap_name?: string): boolean {
  let cap_name = arg1_cap_name
  if (!cap_name)
    return false
  let cap_lower = cap_name.toLowerCase().trim()
  if (!cap_lower)
    return false
  let cap_nfd = NON_ASCII_RE.test(cap_lower) ? cap_lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : cap_lower
  let cap_clean = cap_nfd.replace(/\(.*?\)/g, '').replace(/\(s\)/gi, '').split(';')[0].trim().replace(/^(al-|ar-|ash-|az-|an-|at-|ad-|el-|er-)/, '').replace(/\bsaint\b/g, 'st').replace(/\./g, '')
  let cap_strip_h = cap_clean.replace(/h$/, '')
  let cap_stem = normalizeCapitalNameStemCached(cap_name)
  return matchesCandidateFieldsInline(arg0_meta, cap_lower, cap_nfd, cap_clean, cap_strip_h, cap_stem)
}


export function doesCandidateMatchCapital (arg0_meta: CandidateCityMeta, arg1_cap: BorderCapitalEntry): boolean {
  let cap = arg1_cap
  if (!cap.capname_lower)
    return false
  return matchesCandidateFieldsInline(
    arg0_meta,
    cap.capname_lower,
    cap.capname_nfd,
    cap.capname_clean,
    cap.capname_clean_strip_h,
    cap.capname_stem
  )
}


export function buildCandidateMeta (
  arg0_slice: StadesterColumnarSlice,
  arg1_idx: number,
  arg2_country_dict_lower: string[]
): CandidateCityMeta {
  let idx = arg1_idx
  let slice = arg0_slice
  let key = decodeColumnarUtf8String(slice.key_buf, slice.key_offsets, idx)
  let name = decodeColumnarUtf8String(slice.name_buf, slice.name_offsets, idx)
  let cid = slice.country_ids[idx]
  let country_l = (cid !== 65535 && cid < arg2_country_dict_lower.length)
    ? arg2_country_dict_lower[cid]
    : ''
  let other_names = getColumnarOtherNames(slice, idx)
  let cache_key = other_names && other_names.length > 0
    ? `${key}\0${name}\0${country_l}\0${other_names.join('\x01')}`
    : `${key}\0${name}\0${country_l}`

  let hit = candidate_meta_global_cache.get(cache_key)
  if (hit) {
    hit.lat = slice.coords[idx*2]
    hit.lon = slice.coords[idx*2 + 1]
    hit.pop = slice.pops[idx]
    return hit
  }

  let created: CandidateCityMeta = {
    country_l,
    id: key,
    key,
    key_lower: key.toLowerCase().trim(),
    lat: slice.coords[idx*2],
    lon: slice.coords[idx*2 + 1],
    name,
    name_lower: name.toLowerCase().trim(),
    other_names,
    pop: slice.pops[idx],
  }
  if (candidate_meta_global_cache.size >= MAX_CANDIDATE_META_CACHE)
    candidate_meta_global_cache.clear()
  candidate_meta_global_cache.set(cache_key, created)
  return created
}
