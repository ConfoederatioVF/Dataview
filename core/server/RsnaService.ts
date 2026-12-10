import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { FilepathDefines } from './filepath_defines.ts'

let MAX_CHOROPLETH_CACHE = 36
let MAX_SLICE_CACHE = 24
let cached_catalog: any | null = null
let cached_choropleth_gz = new Map<string, Buffer>()
let cached_cities_fc: any | null = null
let cached_geom_fc = new Map<string, any>()
let cached_registry: { by_id: Record<string, any>; raw: any } | null = null
let cached_slices = new Map<string, any>()

export interface RsnaGeometryQueryOptions {
  bucket?: string
  indicator?: string
  source?: string
  window?: number
  year?: number
}

/**
 * Resolves the rSNA_Eoscala output directory from filepath defines.
 *
 * @returns {string}
 */
export function getRsnaOutputRoot (): string {
  let defines = FilepathDefines.get()
  let rsna_root = defines.root_folders.rsna || path.resolve(FilepathDefines.getProjectRoot(), '../Project 1509 - SVEA/histmap/3.data_transform/rSNA_Eoscala')

  //Return statement
  return path.join(rsna_root, 'output')
}


/**
 * Clears in-memory rSNA catalog, registry, geometry, choropleth, and bucket slice caches.
 *
 * @returns {void}
 */
export function clearRsnaCache (): void {
  cached_catalog = null
  cached_choropleth_gz.clear()
  cached_cities_fc = null
  cached_geom_fc.clear()
  cached_registry = null
  cached_slices.clear()
}


/**
 * Returns the parsed rSNA indicator catalog grouped alphabetically across BR Mitchell A-J, GC, and WID tables.
 *
 * @returns {any}
 */
export function getRsnaCatalog (): any {
  if (cached_catalog)
    return cached_catalog
  let catalog_path = path.join(getRsnaOutputRoot(), 'rsna_catalog.json')
  if (!fs.existsSync(catalog_path))
    return { bucket_meta: {}, groups: {}, indicator_meta: {}, sections: [], territory_count: 0, ready: false }
  cached_catalog = { ...JSON.parse(fs.readFileSync(catalog_path, 'utf8')), ready: true }

  //Return statement
  return cached_catalog
}


/**
 * Loads and caches the territory registry indexed by canonical mask ID.
 *
 * @returns {{ by_id: Record<string, any>; raw: any }}
 */
function loadTerritoryRegistry (): { by_id: Record<string, any>; raw: any } {
  if (cached_registry)
    return cached_registry
  let reg_path = path.join(getRsnaOutputRoot(), 'geometries', 'territory_registry.json')
  if (!fs.existsSync(reg_path)) {
    cached_registry = { by_id: {}, raw: { territories: [] } }
    return cached_registry
  }
  let raw = JSON.parse(fs.readFileSync(reg_path, 'utf8'))
  let by_id: Record<string, any> = {}
  let territories = raw.territories || []
  for (let i = 0; i < territories.length; i++)
    by_id[territories[i].id] = territories[i]
  cached_registry = { by_id: by_id, raw: raw }

  //Return statement
  return cached_registry
}


/**
 * Loads and caches a decompressed polygon or city FeatureCollection.
 *
 * @param {string} arg0_lod
 *
 * @returns {any|null}
 */
function loadGeomFeatureCollection (arg0_lod: string): any | null {
  let lod = arg0_lod === '0' ? '0' : '1'
  if (cached_geom_fc.has(lod))
    return cached_geom_fc.get(lod)
  let fp = path.join(getRsnaOutputRoot(), 'geometries', `rsna_territories_lod${lod}.geojson.gz`)
  if (!fs.existsSync(fp))
    return null
  let parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(fp)).toString('utf8'))
  cached_geom_fc.set(lod, parsed)

  //Return statement
  return parsed
}


/**
 * Loads and caches decompressed city point FeatureCollection.
 *
 * @returns {any|null}
 */
function loadCityFeatureCollection (): any | null {
  if (cached_cities_fc)
    return cached_cities_fc
  let fp = path.join(getRsnaOutputRoot(), 'geometries', 'rsna_cities.geojson.gz')
  if (!fs.existsSync(fp))
    return null
  cached_cities_fc = JSON.parse(zlib.gunzipSync(fs.readFileSync(fp)).toString('utf8'))

  //Return statement
  return cached_cities_fc
}


/**
 * Returns whether a candidate query year falls inside a mask's effective temporal envelope.
 *
 * @param {any} arg0_reg
 * @param {number} arg1_year
 * @param {number} [arg2_pad=0]
 *
 * @returns {boolean}
 */
function isYearInEnvelope (arg0_reg: any, arg1_year: number, arg2_pad: number = 0): boolean {
  if (!Number.isFinite(arg1_year))
    return true
  let env = arg0_reg?.effective_envelope
  if (Array.isArray(env) && env.length > 0) {
    if (Array.isArray(env[0])) {
      for (let i = 0; i < env.length; i++) {
        let seg = env[i]
        if (Array.isArray(seg) && seg.length === 2) {
          if (arg1_year >= Number(seg[0]) - arg2_pad && arg1_year <= Number(seg[1]) + arg2_pad)
            return true
        }
      }
      return false
    }
    if (env.length === 2)
      return arg1_year >= Number(env[0]) - arg2_pad && arg1_year <= Number(env[1]) + arg2_pad
  }
  return true
}


/**
 * Selects temporally enveloped, non-overlapping polygons for a single corpus (`brm`, `wid`, or `gc`).
 *
 * @param {any[]} arg0_all_feats
 * @param {'brm' | 'wid' | 'gc'} arg1_corpus
 * @param {string} arg2_gran
 * @param {number} arg3_query_year
 * @param {number} arg4_window
 * @param {Record<string, any>} arg5_slice_vals
 * @param {Record<string, any>} arg6_reg_by_id
 * @param {Set<string>} arg7_ind_mask_ids
 *
 * @returns {any[]}
 */
function selectCorpusFeatures (
  arg0_all_feats: any[],
  arg1_corpus: 'brm' | 'wid' | 'gc',
  arg2_gran: string,
  arg3_query_year: number,
  arg4_window: number,
  arg5_slice_vals: Record<string, any>,
  arg6_reg_by_id: Record<string, any>,
  arg7_ind_mask_ids: Set<string>
): any[] {
  let corpus = arg1_corpus
  let gran = arg2_gran
  let query_year = arg3_query_year
  let slice_vals = arg5_slice_vals
  let window_pad = Math.max(5, arg4_window)
  let scored: Array<{ data_id: string; feat: any; fid: string; is_sub_layer: boolean; reg: any; score: number }> = []

  for (let i = 0; i < arg0_all_feats.length; i++) {
    let f = arg0_all_feats[i]
    let fid = String(f.id || f.properties?.id || '')
    let reg = arg6_reg_by_id[fid]
    let feat_corpus = String(f.properties?.corpus || reg?.corpus || '')
    if (feat_corpus !== corpus)
      continue

    let data_id = String(reg?.data_territory_id || f.properties?.data_territory_id || fid)
    let feat_gran = String(f.properties?.granularity || reg?.granularity || 'country')
    let has_explicit_polity = reg?.is_polity_envelope !== undefined || f.properties?.is_polity_envelope !== undefined
    let is_polity = has_explicit_polity
      ? Boolean(reg?.is_polity_envelope ?? f.properties?.is_polity_envelope)
      : feat_gran === 'country'
    let active_rec = slice_vals[data_id] || slice_vals[fid]
    let in_indicator = arg7_ind_mask_ids.has(data_id) || arg7_ind_mask_ids.has(fid)
    let is_hist = Boolean(f.properties?.is_historical || reg?.is_historical)
    let has_env = Array.isArray(reg?.effective_envelope) && reg.effective_envelope.length > 0
    let own_domain = reg?.own_year_domain || reg?.data_year_domain

    if (corpus === 'gc') {
      if (feat_gran === 'country' && !is_polity)
        continue
      if (gran === 'country' && feat_gran !== 'country' && !is_polity)
        continue
      if (gran === 'subadmin' && feat_gran !== 'subadmin')
        continue
      if (feat_gran === 'subadmin' && !is_polity && gran === 'active') {
        let in_gc_span = has_env
          ? isYearInEnvelope(reg, query_year, 0)
          : Boolean(
              Array.isArray(own_domain) &&
              Number.isFinite(query_year) &&
              query_year >= Number(own_domain[0]) - Math.max(15, window_pad) &&
              query_year <= Number(own_domain[1]) + Math.max(15, window_pad)
            )
        if (!active_rec && !in_gc_span)
          continue
      }
      if (has_env && !isYearInEnvelope(reg, query_year, 0))
        continue
    } else {
      if (gran === 'subadmin') {
        if (feat_gran !== 'subadmin')
          continue
      } else {
        if (!is_polity)
          continue
      }
      if (has_env && !isYearInEnvelope(reg, query_year, 0))
        continue
      if (corpus === 'brm' && is_hist && !has_env && !active_rec && gran !== 'subadmin') {
        let in_own = Boolean(
          Array.isArray(own_domain) &&
          Number.isFinite(query_year) &&
          query_year >= Number(own_domain[0]) - window_pad &&
          query_year <= Number(own_domain[1]) + window_pad
        )
        if (!in_own)
          continue
      }
    }

    let score = 0
    if (is_hist && has_env)
      score += 3000 + Number(reg?.envelope_priority ?? 110)
    if (active_rec)
      score += 1500 - Math.abs(Number(active_rec.year_matched ?? query_year) - query_year) * 4
    else if (in_indicator)
      score += 300
    if (reg?.has_brm_data)
      score += 150
    if (reg?.has_data)
      score += 40
    if (!is_hist)
      score += 20

    scored.push({
      data_id: data_id,
      feat: f,
      fid: fid,
      is_sub_layer: feat_gran === 'subadmin' && !is_polity,
      reg: reg,
      score: score,
    })
  }

  scored.sort((arg0_a, arg1_b) => {
    let sub_diff = (arg0_a.is_sub_layer ? 1 : 0) - (arg1_b.is_sub_layer ? 1 : 0)
    if (sub_diff !== 0)
      return sub_diff
    if (arg1_b.score !== arg0_a.score)
      return arg1_b.score - arg0_a.score
    let px_diff = Number(arg1_b.reg?.pixel_count ?? 0) - Number(arg0_a.reg?.pixel_count ?? 0)
    if (px_diff !== 0)
      return px_diff
    return arg0_a.fid.localeCompare(arg1_b.fid)
  })

  let accepted_polity = new Set<string>()
  let accepted_polity_data = new Set<string>()
  let accepted_sub = new Set<string>()
  let out: any[] = []

  for (let i = 0; i < scored.length; i++) {
    let cand = scored[i]
    let target_set = cand.is_sub_layer ? accepted_sub : accepted_polity
    if (!cand.is_sub_layer && accepted_polity_data.has(cand.data_id))
      continue
    let overlaps: any[] = cand.reg?.overlaps || cand.feat.properties?.overlaps || []
    let has_conflict = false

    for (let k = 0; k < overlaps.length; k++) {
      let ov = overlaps[k]
      let in_target = target_set.has(ov.id) || (cand.is_sub_layer ? accepted_polity.has(ov.id) : accepted_sub.has(ov.id))
      if (!in_target)
        continue
      let cover_self = Number(ov.cover_self ?? ov.iou ?? 0)
      let cover_other = Number(ov.cover_other ?? ov.iou ?? 0)
      if (cover_self >= 0.08 || cover_other >= 0.08) {
        has_conflict = true
        break
      }
    }
    if (has_conflict)
      continue

    target_set.add(cand.fid)
    if (!cand.is_sub_layer)
      accepted_polity_data.add(cand.data_id)
    out.push({
      ...cand.feat,
      id: cand.data_id,
      properties: {
        ...cand.feat.properties,
        brm_year_span: cand.reg?.brm_year_span || null,
        data_territory_id: cand.data_id,
        data_year_domain: cand.reg?.data_year_domain || null,
        effective_envelope: cand.reg?.effective_envelope || null,
        has_active_value: Boolean(slice_vals[cand.data_id] || slice_vals[cand.fid]),
        has_brm_data: Boolean(cand.reg?.has_brm_data),
        has_data: Boolean(cand.reg?.has_data),
        id: cand.data_id,
        is_polity_envelope: Boolean(cand.reg?.is_polity_envelope),
        is_rsna: true,
        mask_variant_id: cand.fid,
        own_year_domain: cand.reg?.own_year_domain || null,
      },
    })
  }

  return out
}


/**
 * Returns gzipped GeoJSON buffer serving the exact areal masks matching the globally active rSNA dataset mode & year.
 *
 * @param {string} [arg0_lod='1']
 * @param {string} [arg1_granularity='active']
 * @param {RsnaGeometryQueryOptions} [arg2_options]
 *
 * @returns {Buffer|null}
 */
export function getRsnaGeometriesGzip (
  arg0_lod: string = '1',
  arg1_granularity: string = 'active',
  arg2_options?: RsnaGeometryQueryOptions
): Buffer | null {
  //Convert from parameters
  let gran = (arg1_granularity === 'all' || !arg1_granularity) ? 'active' : arg1_granularity
  let lod = arg0_lod === '0' ? '0' : '1'
  let options = arg2_options || {}
  let mode = options.source || 'harmonised'

  //Function body
  let cache_key = `${lod}|${gran}|${options.year ?? ''}|${options.bucket ?? ''}|${options.indicator ?? ''}|${mode}|${options.window ?? ''}`
  if (cached_choropleth_gz.has(cache_key))
    return cached_choropleth_gz.get(cache_key) || null

  let cat = getRsnaCatalog()
  let bucket_meta = options.bucket ? cat?.bucket_meta?.[options.bucket] : null
  let default_gran = bucket_meta?.default_granularity || 'country'

  let bucket_data = options.bucket ? loadBucketSlice(options.bucket) : null
  let ind_data = (bucket_data && options.indicator) ? bucket_data[options.indicator] : null
  if (!ind_data && bucket_data) {
    let first_ind = Object.keys(bucket_data)[0]
    ind_data = first_ind ? bucket_data[first_ind] : null
  }

  let ind_mask_ids = new Set<string>()
  let reg_data = loadTerritoryRegistry()
  if (ind_data) {
    let tids = Object.keys(ind_data)
    for (let i = 0; i < tids.length; i++)
      ind_mask_ids.add(tids[i])
  }

  //1. City mode
  if (gran === 'city' || (gran === 'active' && default_gran === 'city')) {
    let city_fc = loadCityFeatureCollection()
    if (!city_fc)
      return null
    let city_feats: any[] = city_fc.features || []
    let filtered_cities = city_feats.filter((arg0_f) => {
      let fc_corpus = String(arg0_f.properties?.corpus || '')
      if (mode === 'harmonised' || mode === 'br_mitchell')
        return fc_corpus === 'brm'
      if (mode === 'global_collaboratory')
        return fc_corpus === 'gc'
      if (mode === 'wid')
        return false
      return true
    })
    let ind_cities = filtered_cities.filter((arg0_f) => ind_mask_ids.has(String(arg0_f.id)))
    let out_cities = ind_cities.length > 0 ? ind_cities : filtered_cities
    let gz_cities = zlib.gzipSync(Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: out_cities })))
    cached_choropleth_gz.set(cache_key, gz_cities)
    return gz_cities
  }

  let fc = loadGeomFeatureCollection(lod)
  if (!fc)
    return null

  let all_feats: any[] = fc.features || []
  let query_year = Number.isFinite(options.year) ? Number(options.year) : NaN
  let win_yrs = Number.isFinite(options.window) ? Number(options.window) : 5
  let slice = (options.bucket && options.indicator && Number.isFinite(query_year))
    ? getRsnaIndicatorSlice(options.bucket, options.indicator, query_year, mode, win_yrs)
    : null
  let slice_vals = slice?.values || {}
  let out_features: any[] = []

  if (mode === 'harmonised' || mode === 'br_mitchell') {
    out_features = selectCorpusFeatures(all_feats, 'brm', gran, query_year, win_yrs, slice_vals, reg_data.by_id, ind_mask_ids)
  } else if (mode === 'wid') {
    out_features = selectCorpusFeatures(all_feats, 'wid', gran, query_year, win_yrs, slice_vals, reg_data.by_id, ind_mask_ids)
  } else if (mode === 'global_collaboratory') {
    out_features = selectCorpusFeatures(all_feats, 'gc', gran, query_year, win_yrs, slice_vals, reg_data.by_id, ind_mask_ids)
  } else {
    //All mode: display all active time envelopes across BR Mitchell, WID, and Global Collaboratory simultaneously
    let wid_feats = selectCorpusFeatures(all_feats, 'wid', gran, query_year, win_yrs, slice_vals, reg_data.by_id, ind_mask_ids)
    let brm_feats = selectCorpusFeatures(all_feats, 'brm', gran, query_year, win_yrs, slice_vals, reg_data.by_id, ind_mask_ids)
    let gc_feats = selectCorpusFeatures(all_feats, 'gc', gran, query_year, win_yrs, slice_vals, reg_data.by_id, ind_mask_ids)
    out_features = [...wid_feats, ...brm_feats, ...gc_feats]
  }

  //Draw larger entities first so smaller enclaves, islands, and subadmins pick cleanly on top
  out_features.sort((arg0_a, arg1_b) =>
    Number(arg1_b.properties?.pixel_count ?? 0) - Number(arg0_a.properties?.pixel_count ?? 0)
  )

  let gz = zlib.gzipSync(Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: out_features })))
  if (cached_choropleth_gz.size >= MAX_CHOROPLETH_CACHE) {
    let oldest = cached_choropleth_gz.keys().next().value
    if (oldest)
      cached_choropleth_gz.delete(oldest)
  }
  cached_choropleth_gz.set(cache_key, gz)

  //Return statement
  return gz
}


/**
 * Loads and LRU-caches a single bucket's slice JSON file.
 *
 * @param {string} arg0_bucket
 *
 * @returns {any|null}
 */
function loadBucketSlice (arg0_bucket: string): any | null {
  let bucket = arg0_bucket.replace(/[^a-zA-Z0-9_-]/g, '')
  if (cached_slices.has(bucket))
    return cached_slices.get(bucket)

  let fp = path.join(getRsnaOutputRoot(), 'slices', `${bucket}.json`)
  if (!fs.existsSync(fp))
    return null

  let data = JSON.parse(fs.readFileSync(fp, 'utf8'))
  if (cached_slices.size >= MAX_SLICE_CACHE) {
    let oldest = cached_slices.keys().next().value
    if (oldest)
      cached_slices.delete(oldest)
  }
  cached_slices.set(bucket, data)

  //Return statement
  return data
}


/**
 * Computes a year-sliced choropleth map for a given bucket, indicator, year, source, and temporal tolerance window,
 * attributing every observation to the exact source areal mask ID that produced it.
 *
 * @param {string} arg0_bucket
 * @param {string} arg1_indicator
 * @param {number} arg2_year
 * @param {string} [arg3_source='harmonised']
 * @param {number} [arg4_window=5]
 *
 * @returns {object}
 */
export function getRsnaIndicatorSlice (
  arg0_bucket: string,
  arg1_indicator: string,
  arg2_year: number,
  arg3_source: string = 'harmonised',
  arg4_window: number = 5
): any {
  let cat = getRsnaCatalog()
  let resolved_bucket = (arg0_bucket === 'J1' && !cat?.bucket_meta?.J1 && cat?.bucket_meta?.J_NATIONAL_ACCOUNTS)
    ? 'J_NATIONAL_ACCOUNTS'
    : arg0_bucket
  let bucket_meta = cat?.bucket_meta?.[resolved_bucket]
  let ind_meta = cat?.indicator_meta?.[resolved_bucket]?.[arg1_indicator]
  let bucket_data = loadBucketSlice(resolved_bucket)
  if (!bucket_data) {
    return {
      bucket: resolved_bucket,
      bucket_name: bucket_meta?.name || resolved_bucket,
      count: 0,
      default_granularity: bucket_meta?.default_granularity || 'country',
      indicator: arg1_indicator,
      indicator_name: ind_meta?.name || arg1_indicator,
      max: 1,
      min: 0,
      section_name: bucket_meta?.section_name || 'National Accounts',
      sources: bucket_meta?.sources || [],
      unit: ind_meta?.unit || 'Units',
      values: {},
    }
  }

  let resolved_ind_id = arg1_indicator
  let ind_data = bucket_data[resolved_ind_id]
  if (!ind_data) {
    let first_ind = Object.keys(bucket_data)[0]
    if (first_ind) {
      resolved_ind_id = first_ind
      ind_data = bucket_data[first_ind]
      ind_meta = cat?.indicator_meta?.[resolved_bucket]?.[resolved_ind_id]
    }
  }
  if (!ind_data) {
    return {
      bucket: resolved_bucket,
      bucket_name: bucket_meta?.name || resolved_bucket,
      count: 0,
      default_granularity: bucket_meta?.default_granularity || 'country',
      indicator: resolved_ind_id,
      indicator_name: ind_meta?.name || resolved_ind_id,
      max: 1,
      min: 0,
      section_name: bucket_meta?.section_name || 'National Accounts',
      sources: bucket_meta?.sources || [],
      unit: ind_meta?.unit || 'Units',
      values: {},
    }
  }

  let values: Record<string, { raw_unit: string; raw_value: number; source: string; value: number; year_matched: number }> = {}
  let best_dist_by_mask: Record<string, number> = {}
  let mask_sources_used = new Set<string>()
  let min_v = Infinity
  let max_v = -Infinity
  let count = 0
  let tids = Object.keys(ind_data)
  let unit = ind_meta?.unit || 'Units'

  for (let i = 0; i < tids.length; i++) {
    let tid = tids[i]
    let src_map = ind_data[tid]
    let arr: any[] | undefined

    if (arg3_source === 'harmonised') {
      if (!tid.startsWith('brm_'))
        continue
      arr = src_map.harmonised || src_map.br_mitchell
    } else if (arg3_source === 'br_mitchell') {
      if (!tid.startsWith('brm_'))
        continue
      arr = src_map.br_mitchell
    } else if (arg3_source === 'wid') {
      if (!tid.startsWith('wid_'))
        continue
      arr = src_map.wid
    } else if (arg3_source === 'global_collaboratory') {
      if (!tid.startsWith('gc_'))
        continue
      arr = src_map.global_collaboratory
    } else {
      //All mode: each mask displays its own native corpus observation (or harmonised fallback)
      if (tid.startsWith('brm_'))
        arr = src_map.br_mitchell || src_map.harmonised
      else if (tid.startsWith('wid_'))
        arr = src_map.wid || src_map.harmonised
      else if (tid.startsWith('gc_'))
        arr = src_map.global_collaboratory || src_map.harmonised
      else
        arr = src_map.harmonised || src_map.br_mitchell || src_map.wid || src_map.global_collaboratory
    }

    if (!arr || arr.length === 0)
      continue

    let best_pt: any = null
    let best_dist = arg4_window + 1
    for (let k = 0; k < arr.length; k++) {
      let d = Math.abs(arr[k][0] - arg2_year)
      if (d < best_dist && Number.isFinite(arr[k][1])) {
        best_dist = d
        best_pt = arr[k]
      }
    }

    if (!best_pt)
      continue

    let mask_id = tid
    if (best_dist_by_mask[mask_id] !== undefined && best_dist_by_mask[mask_id] <= best_dist)
      continue
    best_dist_by_mask[mask_id] = best_dist

    let is_harmonised_tuple = best_pt.length >= 5 && typeof best_pt[2] === 'string'
    let val = Number(best_pt[1])
    let native_corpus_source = tid.startsWith('brm_')
      ? 'br_mitchell'
      : tid.startsWith('wid_')
        ? 'wid'
        : tid.startsWith('gc_')
          ? 'global_collaboratory'
          : 'harmonised'
    let src_code = arg3_source === 'harmonised'
      ? 'harmonised'
      : is_harmonised_tuple
        ? best_pt[2]
        : (arg3_source === 'all' ? native_corpus_source : arg3_source)
    let raw_val = Number(is_harmonised_tuple ? (best_pt[3] ?? val) : (best_pt[2] ?? val))
    let raw_unit = String(is_harmonised_tuple ? (best_pt[4] ?? unit) : (best_pt[3] ?? unit))

    if (values[mask_id] === undefined)
      count++
    values[mask_id] = {
      raw_unit: raw_unit,
      raw_value: raw_val,
      source: src_code,
      value: val,
      year_matched: Number(best_pt[0]),
    }
    mask_sources_used.add(src_code)
  }

  let val_list = Object.values(values)
  for (let i = 0; i < val_list.length; i++) {
    if (val_list[i].value < min_v) min_v = val_list[i].value
    if (val_list[i].value > max_v) max_v = val_list[i].value
  }

  //Return statement
  return {
    bucket: resolved_bucket,
    bucket_name: bucket_meta?.name || resolved_bucket,
    count: val_list.length,
    default_granularity: bucket_meta?.default_granularity || 'country',
    indicator: resolved_ind_id,
    indicator_name: ind_meta?.name || resolved_ind_id,
    max: val_list.length > 0 ? max_v : 1,
    min: val_list.length > 0 ? min_v : 0,
    section_name: bucket_meta?.section_name || 'National Accounts',
    source_masks_used: Array.from(mask_sources_used).sort(),
    sources: bucket_meta?.sources || [],
    unit: unit,
    values: values,
    year: arg2_year,
  }
}


/**
 * Returns full multi-source national accounting ledger for a clicked canonical mask ID.
 * Never returns 404 for known masks in territory_registry.json; attaches human-readable metadata and related overlapping masks.
 *
 * @param {string} arg0_territory_id
 *
 * @returns {any|null}
 */
export function getRsnaTerritoryBundle (arg0_territory_id: string): any | null {
  let clean_id = arg0_territory_id.replace(/[^a-zA-Z0-9_-]/g, '')
  let reg_data = loadTerritoryRegistry()
  let raw_reg = reg_data.by_id[clean_id]
  let data_id = raw_reg?.data_territory_id || clean_id
  let reg_entry = reg_data.by_id[data_id] || raw_reg
  let fp = path.join(getRsnaOutputRoot(), 'territories', `${data_id}.json`)
  let exists_bundle = fs.existsSync(fp)

  if (!exists_bundle && !reg_entry)
    return null

  let bundle = exists_bundle
    ? JSON.parse(fs.readFileSync(fp, 'utf8'))
    : { buckets: {}, meta: { ...reg_entry, bucket_count: 0, has_data: false } }

  let cat = getRsnaCatalog()
  let cat_bucket_meta = cat?.bucket_meta || {}
  let cat_ind_meta = cat?.indicator_meta || {}
  let bucket_keys = Object.keys(bundle.buckets || {})
  let local_bucket_meta: Record<string, any> = {}
  let local_ind_meta: Record<string, Record<string, any>> = {}

  for (let i = 0; i < bucket_keys.length; i++) {
    let bk = bucket_keys[i]
    if (cat_bucket_meta[bk])
      local_bucket_meta[bk] = cat_bucket_meta[bk]
    if (cat_ind_meta[bk])
      local_ind_meta[bk] = cat_ind_meta[bk]
  }

  let related_map = new Map<string, any>()
  let raw_equivs: any[] = reg_entry?.spatial_equivalents || bundle.meta?.spatial_equivalents || []
  let raw_overlaps: any[] = reg_entry?.overlaps || bundle.meta?.overlaps || []
  let combined_refs = [...raw_equivs.map((arg0_e) => ({ ...arg0_e, cover_self: arg0_e.iou })), ...raw_overlaps]

  for (let i = 0; i < combined_refs.length; i++) {
    let ov = combined_refs[i]
    if (!ov.id || ov.id.includes('__clip_'))
      continue
    let raw_other = reg_data.by_id[ov.id]
    if (!raw_other)
      continue
    let rel_id = raw_other.data_territory_id || raw_other.id
    if (rel_id === data_id || related_map.has(rel_id))
      continue
    let cover = Math.max(Number(ov.cover_self ?? ov.iou ?? 0), Number(ov.cover_other ?? ov.iou ?? 0))
    if (cover < 0.2)
      continue
    let other_reg = reg_data.by_id[rel_id] || raw_other
    if (!other_reg || !other_reg.has_data)
      continue
    related_map.set(rel_id, {
      bucket_count: other_reg.bucket_count || 0,
      corpus: other_reg.corpus,
      data_year_domain: other_reg.data_year_domain || null,
      id: other_reg.id,
      is_historical: Boolean(other_reg.is_historical),
      iso2: other_reg.iso2 || null,
      mask_source_label: other_reg.mask_source_label || '',
      name: other_reg.name,
      overlap: Number(cover.toFixed(3)),
    })
  }
  let related_territories = Array.from(related_map.values())
    .sort((arg0_a, arg1_b) => arg1_b.overlap - arg0_a.overlap)

  //Return statement
  return {
    ...bundle,
    bucket_meta: local_bucket_meta,
    indicator_meta: local_ind_meta,
    meta: { ...(reg_entry || {}), ...(bundle.meta || {}) },
    related_territories: related_territories,
  }
}
