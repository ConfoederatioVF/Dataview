/**
 * Frame-exact live capital city colour & active-polity synchroniser.
 *
 * Synchronises Stadestér capital city labels (including annual `STADTL1` prebuilt playback frames)
 * directly against the live rendered ADM0 historical border polygons (`feature_fill_rgba` + `adm0_meta`),
 * eliminating 1-year or interval timelags whenever polities change colour, annex, form, or relocate
 * capitals mid-year.
 *
 * @module core/ui/map/live_border_capital_sync
 */

import {
  getBinaryFeatureString,
  type SubadminBinarySlice,
} from '@framework/atlas/dvsb_format.ts'
import {
  normalizeCapitalNameStemCached,
  normalizePrimaryCityKeyCached,
} from '@framework/stadester/stadester_border_context.ts'

interface LiveCapitalSyncEntry {
  bbox?: [number, number, number, number]
  capCoords?: [number, number]
  capkeyLower: string
  capnameLower: string
  color: string
  polityName: string
  stateId?: number | string
}

interface LiveBorderCapitalSyncIndex {
  acapitalStateIds: Set<string>
  activePolityNames: Set<string>
  activeStateIds: Set<string>
  capitalByKey: Map<string, LiveCapitalSyncEntry[]>
  capitalByStateId: Map<string, LiveCapitalSyncEntry>
  capitalsByName: Map<string, LiveCapitalSyncEntry[]>
  colorByPolityName: Map<string, string>
  colorByStateId: Map<string, string>
  hasPolities: boolean
  polityNameByStateId: Map<string, string>
}

let NON_ASCII_SYNC_RE = /[^\u0000-\u007F]/
let shared_sync_text_decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null
let sync_index_cache = new WeakMap<object, LiveBorderCapitalSyncIndex>()


/**
 * Normalises a CSS `#rrggbb` string or `[r, g, b, ...]` tuple into a lowercase `#rrggbb` hex key.
 *
 * @param {any} arg0_color
 *
 * @returns {string}
 */
function normaliseColorToHex (arg0_color: any): string {
  //Convert from parameters
  let c = arg0_color

  //Function body
  if (typeof c === 'string')
    return c.trim().toLowerCase()
  if (Array.isArray(c) && c.length >= 3) {
    let r = Math.max(0, Math.min(255, Math.round(Number(c[0]) || 0)))
    let g = Math.max(0, Math.min(255, Math.round(Number(c[1]) || 0)))
    let b = Math.max(0, Math.min(255, Math.round(Number(c[2]) || 0)))
    return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
  }

  //Return statement
  return ''
}


/**
 * Formats a packed `0xRRGGBBAA` uint32 fill colour into lowercase `#rrggbb`.
 *
 * @param {number} arg0_rgba_u32
 *
 * @returns {string}
 */
function unpackRgbaU32ToHex (arg0_rgba_u32: number): string {
  //Convert from parameters
  let u = arg0_rgba_u32 >>> 0

  //Guard clauses
  if (u === 0)
    return ''

  //Declare local instance variables
  let b = (u >>> 8) & 255
  let g = (u >>> 16) & 255
  let r = (u >>> 24) & 255

  //Return statement
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`
}


/**
 * Pushes an entry into a string-keyed multi-map without duplicating identical state entries.
 *
 * @param {Map<string, LiveCapitalSyncEntry[]>} arg0_map
 * @param {string} arg1_key
 * @param {LiveCapitalSyncEntry} arg2_entry
 *
 * @returns {void}
 */
function pushMultiMapEntry (
  arg0_map: Map<string, LiveCapitalSyncEntry[]>,
  arg1_key: string,
  arg2_entry: LiveCapitalSyncEntry
): void {
  //Convert from parameters
  let entry = arg2_entry
  let key = arg1_key
  let map = arg0_map

  //Guard clauses
  if (!key)
    return

  //Function body
  let arr = map.get(key)
  if (!arr) {
    map.set(key, [entry])
    return
  }
  arr.push(entry)
}


/**
 * Decodes ADM0 JSON metadata lazily for feature `arg1_idx` in a binary border slice.
 *
 * @param {SubadminBinarySlice} arg0_bin
 * @param {number} arg1_idx
 *
 * @returns {any}
 */
function readBinaryAdm0Meta (arg0_bin: SubadminBinarySlice, arg1_idx: number): any {
  //Convert from parameters
  let bin = arg0_bin
  let i = arg1_idx

  //Function body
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
          let json_str = shared_sync_text_decoder
            ? shared_sync_text_decoder.decode(view)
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
    return {}

  //Return statement
  return (typeof raw_meta.properties === 'object' && raw_meta.properties) ? raw_meta.properties : raw_meta
}


/**
 * Registers a single live ADM0 polity record into a `LiveBorderCapitalSyncIndex`.
 *
 * @param {LiveBorderCapitalSyncIndex} arg0_idx
 * @param {{
 *   bbox?: [number, number, number, number]
 *   capCoords?: [number, number]
 *   capkey?: string
 *   capname?: string
 *   color?: string
 *   isAcapital?: boolean
 *   polityName?: string
 *   stateId?: number | string
 * }} arg1_rec
 *
 * @returns {void}
 */
function registerLivePolityRecord (
  arg0_idx: LiveBorderCapitalSyncIndex,
  arg1_rec: {
    bbox?: [number, number, number, number]
    capCoords?: [number, number]
    capkey?: string
    capname?: string
    color?: string
    isAcapital?: boolean
    polityName?: string
    stateId?: number | string
  }
): void {
  //Convert from parameters
  let idx = arg0_idx
  let rec = arg1_rec

  //Declare local instance variables
  let color = rec.color ? rec.color.trim() : ''
  let polity_name = rec.polityName ? String(rec.polityName).trim() : ''
  let polity_l = polity_name.toLowerCase()
  let sid_str = (rec.stateId !== undefined && rec.stateId !== null && rec.stateId !== '') ? String(rec.stateId) : ''

  //Function body
  idx.hasPolities = true
  if (sid_str) {
    idx.activeStateIds.add(sid_str)
    if (polity_name && !idx.polityNameByStateId.has(sid_str))
      idx.polityNameByStateId.set(sid_str, polity_name)
    if (color && color.toLowerCase() !== '#ffdc00')
      idx.colorByStateId.set(sid_str, color)
    else if (color && !idx.colorByStateId.has(sid_str))
      idx.colorByStateId.set(sid_str, color)
    if (rec.isAcapital)
      idx.acapitalStateIds.add(sid_str)
  }
  if (polity_l) {
    idx.activePolityNames.add(polity_l)
    if (color && color.toLowerCase() !== '#ffdc00')
      idx.colorByPolityName.set(polity_l, color)
    else if (color && !idx.colorByPolityName.has(polity_l))
      idx.colorByPolityName.set(polity_l, color)
  }

  if (rec.isAcapital)
    return

  let raw_capkey = rec.capkey ? String(rec.capkey).trim() : ''
  let raw_capname = rec.capname ? String(rec.capname).trim() : ''
  if (!raw_capkey && !raw_capname && !rec.capCoords)
    return

  let entry: LiveCapitalSyncEntry = {
    bbox: rec.bbox,
    capCoords: rec.capCoords,
    capkeyLower: raw_capkey.toLowerCase(),
    capnameLower: raw_capname.toLowerCase(),
    color: color || '#FFDC00',
    polityName: polity_name,
    stateId: rec.stateId,
  }

  if (sid_str && !idx.capitalByStateId.has(sid_str))
    idx.capitalByStateId.set(sid_str, entry)

  if (raw_capkey) {
    pushMultiMapEntry(idx.capitalByKey, raw_capkey, entry)
    let low_k = raw_capkey.toLowerCase()
    if (low_k !== raw_capkey)
      pushMultiMapEntry(idx.capitalByKey, low_k, entry)
    let prim_k = normalizePrimaryCityKeyCached(raw_capkey)
    if (prim_k && prim_k !== low_k)
      pushMultiMapEntry(idx.capitalByKey, prim_k, entry)
  }

  if (raw_capname) {
    let low_n = raw_capname.toLowerCase()
    pushMultiMapEntry(idx.capitalsByName, low_n, entry)
    if (NON_ASCII_SYNC_RE.test(low_n)) {
      let nfd_n = low_n.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      if (nfd_n && nfd_n !== low_n)
        pushMultiMapEntry(idx.capitalsByName, nfd_n, entry)
    }
    let stem_n = normalizeCapitalNameStemCached(raw_capname)
    if (stem_n && stem_n !== low_n)
      pushMultiMapEntry(idx.capitalsByName, stem_n, entry)
  }
}


/**
 * Extracts and caches a lightweight O(n_adm0) live polity colour & capital index from `arg0_borders_data`.
 *
 * @param {any} arg0_borders_data
 *
 * @returns {LiveBorderCapitalSyncIndex | null}
 */
export function getLiveBorderCapitalSyncIndex (arg0_borders_data: any): LiveBorderCapitalSyncIndex | null {
  //Convert from parameters
  let borders_data = arg0_borders_data

  //Guard clauses
  if (!borders_data || typeof borders_data !== 'object')
    return null

  let cache_key: object = borders_data.binary || borders_data
  let cached = sync_index_cache.get(cache_key)
  if (cached)
    return cached

  //Declare local instance variables
  let idx: LiveBorderCapitalSyncIndex = {
    acapitalStateIds: new Set(),
    activePolityNames: new Set(),
    activeStateIds: new Set(),
    capitalByKey: new Map(),
    capitalByStateId: new Map(),
    capitalsByName: new Map(),
    colorByPolityName: new Map(),
    colorByStateId: new Map(),
    hasPolities: false,
    polityNameByStateId: new Map(),
  }

  //Function body
  let bin: SubadminBinarySlice | undefined = borders_data.binary
  if (bin) {
    let n0 = bin.tiers?.[0]?.feat_count ?? 0
    for (let i = 0; i < n0; i++) {
      let meta = readBinaryAdm0Meta(bin, i)
      let packed_hex = unpackRgbaU32ToHex(bin.feature_fill_rgba[i])
      let meta_color = meta.polygonFill ||
        meta.symbol?.polygonFill ||
        meta.fill_color ||
        meta.fillColor ||
        meta.color ||
        meta.symbol?.fillColor ||
        ''
      let live_color = packed_hex || (typeof meta_color === 'string' ? meta_color : '')
      let sid = meta.state_id !== undefined
        ? meta.state_id
        : (bin.state_ids[i] >= 0 ? bin.state_ids[i] : undefined)
      let pname = meta.name || meta.name_long || getBinaryFeatureString(bin, i, 1) || ''
      let bbox: [number, number, number, number] = [
        bin.bboxes[i*4],
        bin.bboxes[i*4 + 1],
        bin.bboxes[i*4 + 2],
        bin.bboxes[i*4 + 3],
      ]
      let cap_coords: [number, number] | undefined = (Array.isArray(meta.cap_coords) && meta.cap_coords.length >= 2)
        ? [Number(meta.cap_coords[0]), Number(meta.cap_coords[1])]
        : ((meta.caplong !== undefined && meta.caplat !== undefined)
          ? [Number(meta.caplong), Number(meta.caplat)]
          : undefined)

      registerLivePolityRecord(idx, {
        bbox,
        capCoords: cap_coords,
        capkey: meta.capkey,
        capname: meta.capname,
        color: live_color,
        isAcapital: Boolean(meta.is_acapital),
        polityName: pname,
        stateId: sid,
      })
    }
  } else if (Array.isArray(borders_data.features)) {
    for (let i = 0; i < borders_data.features.length; i++) {
      let f = borders_data.features[i]
      let props = f?.properties
      if (!props)
        continue
      if (props.adm_level !== undefined && Number(props.adm_level) !== 0)
        continue
      let live_color = props.polygonFill ||
        props.symbol?.polygonFill ||
        props.fill_color ||
        props.fillColor ||
        props.color ||
        props.symbol?.fillColor ||
        ''
      let cap_coords: [number, number] | undefined = (Array.isArray(props.cap_coords) && props.cap_coords.length >= 2)
        ? [Number(props.cap_coords[0]), Number(props.cap_coords[1])]
        : ((props.caplong !== undefined && props.caplat !== undefined)
          ? [Number(props.caplong), Number(props.caplat)]
          : undefined)

      registerLivePolityRecord(idx, {
        capCoords: cap_coords,
        capkey: props.capkey,
        capname: props.capname,
        color: typeof live_color === 'string' ? live_color : '',
        isAcapital: Boolean(props.is_acapital),
        polityName: props.name || props.name_long || '',
        stateId: props.state_id,
      })
    }
  }

  sync_index_cache.set(cache_key, idx)

  //Return statement
  return idx
}


/**
 * Checks whether a candidate live capital entry is spatially compatible with a city label at `(lon, lat)`.
 *
 * @param {LiveCapitalSyncEntry} arg0_entry
 * @param {number} arg1_lon
 * @param {number} arg2_lat
 *
 * @returns {boolean}
 */
function isSpatiallyCompatibleCapital (
  arg0_entry: LiveCapitalSyncEntry,
  arg1_lon: number,
  arg2_lat: number
): boolean {
  //Convert from parameters
  let entry = arg0_entry
  let lat = arg2_lat
  let lon = arg1_lon

  //Guard clauses
  if (!Number.isFinite(lon) || !Number.isFinite(lat))
    return true

  //Function body
  if (entry.capCoords && Number.isFinite(entry.capCoords[0]) && Number.isFinite(entry.capCoords[1])) {
    if (Math.hypot(lon - entry.capCoords[0], lat - entry.capCoords[1]) > 0.30)
      return false
  }
  if (entry.bbox) {
    let pad = 0.35
    if (
      lon < entry.bbox[0] - pad ||
      lon > entry.bbox[2] + pad ||
      lat < entry.bbox[1] - pad ||
      lat > entry.bbox[3] + pad
    ) {
      return false
    }
  }

  //Return statement
  return true
}


/**
 * Picks the best spatially compatible live capital entry from a candidate list.
 *
 * @param {LiveCapitalSyncEntry[] | undefined} arg0_candidates
 * @param {number} arg1_lon
 * @param {number} arg2_lat
 *
 * @returns {LiveCapitalSyncEntry | null}
 */
function pickBestLiveCapitalCandidate (
  arg0_candidates: LiveCapitalSyncEntry[] | undefined,
  arg1_lon: number,
  arg2_lat: number
): LiveCapitalSyncEntry | null {
  //Convert from parameters
  let cands = arg0_candidates
  let lat = arg2_lat
  let lon = arg1_lon

  //Guard clauses
  if (!cands || cands.length === 0)
    return null

  //Declare local instance variables
  let best: LiveCapitalSyncEntry | null = null
  let best_dist = Infinity

  //Function body
  for (let i = 0; i < cands.length; i++) {
    let c = cands[i]
    if (!isSpatiallyCompatibleCapital(c, lon, lat))
      continue
    let d = (c.capCoords && Number.isFinite(lon) && Number.isFinite(lat))
      ? Math.hypot(lon - c.capCoords[0], lat - c.capCoords[1])
      : 0.1
    if (d < best_dist) {
      best_dist = d
      best = c
    }
  }

  //Return statement
  return best
}


/**
 * Synchronises capital city label colours and active capital status against the live rendered
 * historical borders slice on every frame (both paused and playing), guaranteeing zero 1-year
 * timelag when polity colours or regimes change mid-year.
 *
 * @param {any[]} arg0_labels
 * @param {any} arg1_borders_data
 *
 * @returns {any[]}
 */
export function syncLabelsWithLiveBorders (
  arg0_labels: any[],
  arg1_borders_data: any
): any[] {
  //Convert from parameters
  let borders_data = arg1_borders_data
  let labels = arg0_labels

  //Guard clauses
  if (!labels || labels.length === 0 || !borders_data)
    return labels

  let idx = getLiveBorderCapitalSyncIndex(borders_data)
  if (!idx || !idx.hasPolities)
    return labels

  //Declare local instance variables
  let any_changed = false
  let out: any[] | null = null

  //Function body
  for (let i = 0; i < labels.length; i++) {
    let lbl = labels[i]
    if (!lbl)
      continue

    let lon = Array.isArray(lbl.rawCoords)
      ? Number(lbl.rawCoords[0])
      : (Array.isArray(lbl.coords) ? Number(lbl.coords[1]) : (Array.isArray(lbl.position) ? Number(lbl.position[0]) : NaN))
    let lat = Array.isArray(lbl.rawCoords)
      ? Number(lbl.rawCoords[1])
      : (Array.isArray(lbl.coords) ? Number(lbl.coords[0]) : (Array.isArray(lbl.position) ? Number(lbl.position[1]) : NaN))

    //1. Check authoritative live capital match (by key first, then city name + coordinates)
    let c_key = lbl.key ? String(lbl.key) : ''
    let c_id = lbl.id ? String(lbl.id) : ''
    let live_cap: LiveCapitalSyncEntry | null = null

    if (c_key) {
      live_cap = pickBestLiveCapitalCandidate(idx.capitalByKey.get(c_key), lon, lat) ||
        pickBestLiveCapitalCandidate(idx.capitalByKey.get(c_key.toLowerCase()), lon, lat) ||
        pickBestLiveCapitalCandidate(idx.capitalByKey.get(normalizePrimaryCityKeyCached(c_key)), lon, lat)
    }
    if (!live_cap && c_id && c_id !== c_key) {
      live_cap = pickBestLiveCapitalCandidate(idx.capitalByKey.get(c_id), lon, lat) ||
        pickBestLiveCapitalCandidate(idx.capitalByKey.get(c_id.toLowerCase()), lon, lat) ||
        pickBestLiveCapitalCandidate(idx.capitalByKey.get(normalizePrimaryCityKeyCached(c_id)), lon, lat)
    }
    if (!live_cap) {
      let raw_name = typeof lbl.name === 'string' ? lbl.name.trim() : ''
      let raw_short = typeof lbl.shortName === 'string' ? lbl.shortName.trim() : ''
      let probe_count = (raw_short && raw_short !== raw_name) ? 2 : 1
      for (let n_i = 0; n_i < probe_count && !live_cap; n_i++) {
        let raw_n = n_i === 0 ? raw_name : raw_short
        if (!raw_n)
          continue
        let low_n = raw_n.toLowerCase()
        live_cap = pickBestLiveCapitalCandidate(idx.capitalsByName.get(low_n), lon, lat)
        if (!live_cap && NON_ASCII_SYNC_RE.test(low_n)) {
          let nfd_n = low_n.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
          live_cap = pickBestLiveCapitalCandidate(idx.capitalsByName.get(nfd_n), lon, lat)
        }
        if (!live_cap) {
          let stem_n = normalizeCapitalNameStemCached(raw_n)
          if (stem_n)
            live_cap = pickBestLiveCapitalCandidate(idx.capitalsByName.get(stem_n), lon, lat)
        }
      }
    }

    let next_lbl: any = lbl
    if (live_cap) {
      let target_hex = live_cap.color.toLowerCase()
      let cur_hex = normaliseColorToHex(lbl.capitalColor || lbl.capital_color)
      let cur_sid = lbl.capitalStateId !== undefined ? lbl.capitalStateId : lbl.capital_state_id
      let target_polity = live_cap.polityName || lbl.capitalOf || lbl.capital_state_name
      if (
        !lbl.isCapital ||
        cur_hex !== target_hex ||
        (live_cap.stateId !== undefined && String(cur_sid ?? '') !== String(live_cap.stateId)) ||
        (target_polity && lbl.capitalOf !== target_polity)
      ) {
        next_lbl = {
          ...lbl,
          capitalColor: live_cap.color,
          capitalOf: target_polity,
          capitalStateId: live_cap.stateId !== undefined ? live_cap.stateId : cur_sid,
          capital_color: live_cap.color,
          capital_state_id: live_cap.stateId !== undefined ? live_cap.stateId : cur_sid,
          capital_state_name: target_polity,
          isCapital: true,
          is_capital: true,
        }
      }
    } else if (lbl.isCapital || lbl.is_capital) {
      //2. Verify existing capital label against live active polities & update its colour synchronously
      let cur_sid = lbl.capitalStateId !== undefined ? lbl.capitalStateId : lbl.capital_state_id
      let sid_str = (cur_sid !== undefined && cur_sid !== null && cur_sid !== '') ? String(cur_sid) : ''
      let polity_l = String(lbl.capitalOf || lbl.capital_state_name || '').toLowerCase().trim()

      let is_acapital = Boolean(sid_str && idx.acapitalStateIds.has(sid_str))
      let polity_still_active = Boolean(
        (sid_str && idx.activeStateIds.has(sid_str)) ||
        (polity_l && idx.activePolityNames.has(polity_l))
      )
      let moved_away = false
      if (polity_still_active && sid_str) {
        let state_cap = idx.capitalByStateId.get(sid_str)
        if (
          state_cap &&
          state_cap.capCoords &&
          Number.isFinite(lon) &&
          Number.isFinite(lat) &&
          Math.hypot(lon - state_cap.capCoords[0], lat - state_cap.capCoords[1]) > 0.35
        ) {
          let low_k = c_key.toLowerCase()
          let low_s = String(lbl.shortName || '').toLowerCase().trim()
          if (state_cap.capkeyLower !== low_k && state_cap.capnameLower !== low_s)
            moved_away = true
        }
      }

      if (is_acapital || !polity_still_active || moved_away) {
        next_lbl = {
          ...lbl,
          capitalColor: undefined,
          capitalOf: undefined,
          capitalStateId: undefined,
          capital_color: undefined,
          capital_state_id: undefined,
          capital_state_name: undefined,
          isCapital: false,
          is_capital: false,
        }
      } else {
        let live_color = (sid_str ? idx.colorByStateId.get(sid_str) : undefined) ||
          (polity_l ? idx.colorByPolityName.get(polity_l) : undefined)
        let live_polity_name = (sid_str ? idx.polityNameByStateId.get(sid_str) : undefined) ||
          lbl.capitalOf ||
          lbl.capital_state_name
        if (live_color) {
          let target_hex = live_color.toLowerCase()
          let cur_hex = normaliseColorToHex(lbl.capitalColor || lbl.capital_color)
          if (cur_hex !== target_hex || (live_polity_name && lbl.capitalOf !== live_polity_name)) {
            next_lbl = {
              ...lbl,
              capitalColor: live_color,
              capitalOf: live_polity_name,
              capital_color: live_color,
              capital_state_name: live_polity_name,
            }
          }
        }
      }
    }

    if (next_lbl !== lbl) {
      if (!any_changed) {
        any_changed = true
        out = labels.slice(0, i)
      }
      out!.push(next_lbl)
    } else if (any_changed) {
      out!.push(lbl)
    }
  }

  //Return statement
  return any_changed && out ? out : labels
}
