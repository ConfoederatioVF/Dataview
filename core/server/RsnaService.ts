import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import { clearRsnaConfigCache, getRsnaDatasetPaths, type RsnaDatasetPaths } from './rsna_config_loader.ts'

let MAX_CHOROPLETH_CACHE = 36
let MAX_SLICE_CACHE = 24
let MAX_WID_REGION_SLICE_CACHE = 24
let cached_catalog: any | null = null
let cached_choropleth_gz = new Map<string, Buffer>()
let cached_cities_fc: any | null = null
let cached_defacto_state_links: any | null = null
let cached_geom_fc = new Map<string, any>()
let cached_registry: { by_id: Record<string, any>; raw: any } | null = null
let cached_slices = new Map<string, any>()
let cached_wid_region_manifest: any | null = null
let cached_wid_region_slices = new Map<string, any>()
let last_config_signature = ''

export interface RsnaGeometryQueryOptions {
  bucket?: string
  indicator?: string
  source?: string
  window?: number
  year?: number
}

/**
 * Resets in-memory rSNA data caches without clearing config loader state.
 *
 * @returns {void}
 */
function resetRsnaMemoryCaches (): void {
  cached_catalog = null
  cached_choropleth_gz.clear()
  cached_cities_fc = null
  cached_defacto_state_links = null
  cached_geom_fc.clear()
  cached_registry = null
  cached_slices.clear()
  cached_wid_region_manifest = null
  cached_wid_region_slices.clear()
}


/**
 * Resolves current rSNA dataset paths from `common/layers/eoscala_rsna.json5`
 * and invalidates in-memory data caches whenever the underlying config files change.
 *
 * @returns {RsnaDatasetPaths}
 */
function getFreshRsnaPaths (): RsnaDatasetPaths {
  let paths = getRsnaDatasetPaths()
  if (last_config_signature && last_config_signature !== paths.config_signature)
    resetRsnaMemoryCaches()
  last_config_signature = paths.config_signature

  //Return statement
  return paths
}


/**
 * Resolves the rSNA_Eoscala output directory from `common/layers/eoscala_rsna.json5`.
 *
 * @returns {string}
 */
export function getRsnaOutputRoot (): string {
  //Return statement
  return getFreshRsnaPaths().root_dir
}


/**
 * Clears in-memory rSNA config, catalog, registry, geometry, choropleth, and bucket slice caches.
 *
 * @returns {void}
 */
export function clearRsnaCache (): void {
  clearRsnaConfigCache()
  resetRsnaMemoryCaches()
  last_config_signature = ''
}


/**
 * Returns the parsed rSNA indicator catalog grouped alphabetically across BR Mitchell A-J, GC, and WID tables.
 *
 * @returns {any}
 */
export function getRsnaCatalog (): any {
  let catalog_path = getFreshRsnaPaths().catalog_path
  if (cached_catalog)
    return cached_catalog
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
  let reg_path = getFreshRsnaPaths().registry_path
  if (cached_registry)
    return cached_registry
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
  let paths = getFreshRsnaPaths()
  if (cached_geom_fc.has(lod))
    return cached_geom_fc.get(lod)
  let fp = lod === '0' ? paths.geometries_lod0_path : paths.geometries_lod1_path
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
  let fp = getFreshRsnaPaths().cities_path
  if (cached_cities_fc)
    return cached_cities_fc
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
 * @param {Record<string, any>} arg4_slice_vals
 * @param {Record<string, any>} arg5_reg_by_id
 * @param {Set<string>} arg6_ind_mask_ids
 *
 * @returns {any[]}
 */
function selectCorpusFeatures (
  arg0_all_feats: any[],
  arg1_corpus: 'brm' | 'wid' | 'gc',
  arg2_gran: string,
  arg3_query_year: number,
  arg4_slice_vals: Record<string, any>,
  arg5_reg_by_id: Record<string, any>,
  arg6_ind_mask_ids: Set<string>
): any[] {
  let corpus = arg1_corpus
  let gran = arg2_gran
  let is_subadmin_scope = gran === 'subadmin'
  let query_year = arg3_query_year
  let slice_vals = arg4_slice_vals
  let scored: Array<{
    data_id: string
    feat: any
    fid: string
    is_sub_layer: boolean
    priority_tier: number
    reg: any
    score: number
  }> = []

  for (let i = 0; i < arg0_all_feats.length; i++) {
    let f = arg0_all_feats[i]
    let fid = String(f.id || f.properties?.id || '')
    let reg = arg5_reg_by_id[fid]
    let feat_corpus = String(f.properties?.corpus || reg?.corpus || '')
    if (feat_corpus !== corpus)
      continue

    let data_id = String(reg?.data_territory_id || f.properties?.data_territory_id || fid)
    let feat_gran = String(f.properties?.granularity || reg?.granularity || 'country')
    let has_explicit_polity = reg?.is_polity_envelope !== undefined || f.properties?.is_polity_envelope !== undefined
    let is_polity = has_explicit_polity
      ? Boolean(reg?.is_polity_envelope ?? f.properties?.is_polity_envelope)
      : feat_gran === 'country'
    let has_reg_data = Boolean(reg?.has_data)
    let is_data_country_gc = corpus === 'gc' && feat_gran === 'country' && has_reg_data
    let effective_is_polity = is_polity || is_data_country_gc
    let active_rec = slice_vals[data_id] || slice_vals[fid]
    let in_indicator = arg6_ind_mask_ids.has(data_id) || arg6_ind_mask_ids.has(fid)
    let is_hist = Boolean(f.properties?.is_historical || reg?.is_historical)
    let has_env = Array.isArray(reg?.effective_envelope) && reg.effective_envelope.length > 0
    let own_domain = reg?.own_year_domain || reg?.data_year_domain
    let in_gc_span = false

    if (corpus === 'gc') {
      if (feat_gran === 'country' && !effective_is_polity)
        continue
      if (gran === 'country' && feat_gran !== 'country' && !effective_is_polity)
        continue
      if (is_subadmin_scope && feat_gran !== 'subadmin')
        continue
      if (feat_gran === 'subadmin' && !effective_is_polity && gran === 'active') {
        in_gc_span = has_env
          ? isYearInEnvelope(reg, query_year, 0)
          : Boolean(
              Array.isArray(own_domain) &&
              Number.isFinite(query_year) &&
              query_year >= Number(own_domain[0]) &&
              query_year <= Number(own_domain[1])
            )
        if (!active_rec && !in_gc_span)
          continue
      }
      if (has_env && !isYearInEnvelope(reg, query_year, 0))
        continue
    } else {
      if (is_subadmin_scope) {
        if (feat_gran !== 'subadmin')
          continue
      } else {
        if (!is_polity)
          continue
      }
      if (has_env && !isYearInEnvelope(reg, query_year, 0))
        continue
      if (corpus === 'brm' && is_hist && !has_env && !active_rec && !is_subadmin_scope) {
        let in_own = Boolean(
          Array.isArray(own_domain) &&
          Number.isFinite(query_year) &&
          query_year >= Number(own_domain[0]) &&
          query_year <= Number(own_domain[1])
        )
        if (!in_own)
          continue
      }
    }

    let is_sub_layer = is_subadmin_scope ? true : (feat_gran === 'subadmin' && !effective_is_polity)
    let score = 0

    if (is_subadmin_scope) {
      if (active_rec) {
        let dist_penalty = Math.min(1200, Math.abs(Number(active_rec.year_matched ?? query_year) - query_year)*2)
        score += (active_rec.is_fallback ? 3000 : 4500) - dist_penalty
      } else if (in_indicator) {
        score += 800
      }
      if (reg?.has_brm_data)
        score += 150
      if (has_reg_data)
        score += 200
      if (has_env && !active_rec && !has_reg_data)
        score += 50
      if (!is_hist && has_reg_data)
        score += 20
    } else {
      if (is_hist && has_env) {
        let env_base = (corpus === 'gc' && !active_rec && !has_reg_data) ? 300 : 3000
        score += env_base + Number(reg?.envelope_priority ?? 110)
      }
      if (active_rec) {
        let dist_penalty = Math.min(800, Math.abs(Number(active_rec.year_matched ?? query_year) - query_year)*2)
        let val_bonus = active_rec.is_fallback ? 900 : 1500
        score += val_bonus - dist_penalty
      } else if (in_indicator) {
        score += 300
      }
      if (is_polity)
        score += 50
      if (reg?.has_brm_data)
        score += 150
      if (has_reg_data)
        score += 40
      if (!is_hist)
        score += 20
    }

    let priority_tier = 0
    if (is_subadmin_scope) {
      priority_tier = 0
    } else if (corpus === 'gc' && gran === 'active') {
      let has_fresh_active_val = Boolean(
        active_rec && (
          !active_rec.is_carried_forward ||
          in_gc_span ||
          Math.abs(Number(active_rec.year_matched ?? query_year) - query_year) <= 75
        )
      )
      if (!is_sub_layer)
        priority_tier = (active_rec || has_reg_data) ? 0 : 2
      else
        priority_tier = has_fresh_active_val ? 1 : 3
    } else {
      priority_tier = is_sub_layer ? 1 : 0
    }

    scored.push({
      data_id: data_id,
      feat: f,
      fid: fid,
      is_sub_layer: is_sub_layer,
      priority_tier: priority_tier,
      reg: reg,
      score: score,
    })
  }

  scored.sort((arg0_a, arg1_b) => {
    if (arg0_a.priority_tier !== arg1_b.priority_tier)
      return arg0_a.priority_tier - arg1_b.priority_tier
    if (arg1_b.score !== arg0_a.score)
      return arg1_b.score - arg0_a.score
    let prefer_finer_sub = is_subadmin_scope || (arg0_a.is_sub_layer && arg1_b.is_sub_layer)
    let px_diff = prefer_finer_sub
      ? (Number(arg0_a.reg?.pixel_count ?? Number.MAX_SAFE_INTEGER) - Number(arg1_b.reg?.pixel_count ?? Number.MAX_SAFE_INTEGER))
      : (Number(arg1_b.reg?.pixel_count ?? 0) - Number(arg0_a.reg?.pixel_count ?? 0))
    if (px_diff !== 0)
      return px_diff
    return arg0_a.fid.localeCompare(arg1_b.fid)
  })

  let accepted_polity = new Set<string>()
  let accepted_polity_data = new Set<string>()
  let accepted_sub = new Set<string>()
  let blocked_ids = new Set<string>()
  let out: any[] = []

  for (let i = 0; i < scored.length; i++) {
    let cand = scored[i]
    let target_set = cand.is_sub_layer ? accepted_sub : accepted_polity
    if (!cand.is_sub_layer && accepted_polity_data.has(cand.data_id))
      continue
    if (blocked_ids.has(cand.fid))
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
    for (let k = 0; k < overlaps.length; k++) {
      let ov = overlaps[k]
      let cover_self = Number(ov.cover_self ?? ov.iou ?? 0)
      let cover_other = Number(ov.cover_other ?? ov.iou ?? 0)
      if (ov.id && (cover_self >= 0.08 || cover_other >= 0.08))
        blocked_ids.add(ov.id)
    }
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
  getFreshRsnaPaths()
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
    if (cached_choropleth_gz.size >= MAX_CHOROPLETH_CACHE) {
      let oldest_city_key = cached_choropleth_gz.keys().next().value
      if (oldest_city_key !== undefined)
        cached_choropleth_gz.delete(oldest_city_key)
    }
    cached_choropleth_gz.set(cache_key, gz_cities)
    return gz_cities
  }

  let fc = loadGeomFeatureCollection(lod)
  if (!fc)
    return null

  let all_feats: any[] = fc.features || []
  let query_year = Number.isFinite(options.year) ? Number(options.year) : NaN
  let slice = (options.bucket && options.indicator && Number.isFinite(query_year))
    ? getRsnaIndicatorSlice(options.bucket, options.indicator, query_year, mode)
    : null
  let slice_vals = slice?.values || {}
  let out_features: any[] = []

  if (mode === 'harmonised' || mode === 'br_mitchell') {
    out_features = selectCorpusFeatures(all_feats, 'brm', gran, query_year, slice_vals, reg_data.by_id, ind_mask_ids)
  } else if (mode === 'wid') {
    out_features = selectCorpusFeatures(all_feats, 'wid', gran, query_year, slice_vals, reg_data.by_id, ind_mask_ids)
  } else if (mode === 'global_collaboratory') {
    out_features = selectCorpusFeatures(all_feats, 'gc', gran, query_year, slice_vals, reg_data.by_id, ind_mask_ids)
  } else {
    //All mode: display all active time envelopes across BR Mitchell, WID, and Global Collaboratory simultaneously
    let wid_feats = selectCorpusFeatures(all_feats, 'wid', gran, query_year, slice_vals, reg_data.by_id, ind_mask_ids)
    let brm_feats = selectCorpusFeatures(all_feats, 'brm', gran, query_year, slice_vals, reg_data.by_id, ind_mask_ids)
    let gc_feats = selectCorpusFeatures(all_feats, 'gc', gran, query_year, slice_vals, reg_data.by_id, ind_mask_ids)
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
  let fp = path.join(getFreshRsnaPaths().tables_dir, `${bucket}.json`)
  if (cached_slices.has(bucket))
    return cached_slices.get(bucket)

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
 * Loads and caches the WID regional fallback manifest containing regional definitions, populations, and ordered country fallback chains.
 *
 * @returns {any|null}
 */
function loadWidRegionManifest (): any | null {
  let fp = getFreshRsnaPaths().wid_regions_manifest_path
  if (cached_wid_region_manifest !== null)
    return cached_wid_region_manifest || null

  if (!fs.existsSync(fp)) {
    cached_wid_region_manifest = false
    return null
  }
  cached_wid_region_manifest = JSON.parse(fs.readFileSync(fp, 'utf8'))

  //Return statement
  return cached_wid_region_manifest
}


/**
 * Loads and LRU-caches a WID regional fallback bucket slice JSON file.
 *
 * @param {string} arg0_bucket
 *
 * @returns {any|null}
 */
function loadWidRegionBucketSlice (arg0_bucket: string): any | null {
  let bucket = arg0_bucket.replace(/[^a-zA-Z0-9_-]/g, '')
  let fp = path.join(getFreshRsnaPaths().wid_regions_dir, `${bucket}.json`)
  if (cached_wid_region_slices.has(bucket))
    return cached_wid_region_slices.get(bucket) || null

  if (!fs.existsSync(fp)) {
    cached_wid_region_slices.set(bucket, false)
    return null
  }

  let data = JSON.parse(fs.readFileSync(fp, 'utf8'))
  if (cached_wid_region_slices.size >= MAX_WID_REGION_SLICE_CACHE) {
    let oldest = cached_wid_region_slices.keys().next().value
    if (oldest)
      cached_wid_region_slices.delete(oldest)
  }
  cached_wid_region_slices.set(bucket, data)

  //Return statement
  return data
}


export interface EvaluatedSeriesPoint {
  interp_from?: number
  interp_to?: number
  is_carried_forward: boolean
  is_interpolated: boolean
  raw_unit: string
  raw_value: number
  source: string
  value: number
  year_matched: number
}

/**
 * Evaluates a chronological series at `arg1_year` using linear interpolation between keyframes
 * and forward hold from the last keyframe, strictly returning `null` before the series' first observation.
 *
 * @param {any[]|undefined} arg0_arr
 * @param {number} arg1_year
 *
 * @returns {EvaluatedSeriesPoint|null}
 */
function evaluateSeriesAtYear (arg0_arr: any[] | undefined, arg1_year: number): EvaluatedSeriesPoint | null {
  //Convert from parameters
  let arr = arg0_arr
  let target_year = arg1_year

  //Guard clauses
  if (!arr || arr.length === 0 || !Number.isFinite(target_year))
    return null

  //Declare local instance variables
  let pts: Array<{ raw_unit: string; raw_value: number; source: string; value: number; year: number }> = []

  //Function body
  for (let i = 0; i < arr.length; i++) {
    let pt = arr[i]
    let y = Number(pt?.[0])
    let v = Number(pt?.[1])
    if (!Number.isFinite(y) || !Number.isFinite(v))
      continue
    let is_harm = pt.length >= 5 && typeof pt[2] === 'string'
    let src = is_harm ? String(pt[2]) : ''
    let raw_val = Number(is_harm ? (pt[3] ?? v) : (pt[2] ?? v))
    let raw_unit = String(is_harm ? (pt[4] ?? '') : (pt[3] ?? ''))
    pts.push({
      raw_unit: raw_unit,
      raw_value: Number.isFinite(raw_val) ? raw_val : v,
      source: src,
      value: v,
      year: y,
    })
  }

  if (pts.length === 0)
    return null

  let is_sorted = true
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].year < pts[i - 1].year) {
      is_sorted = false
      break
    }
  }
  if (!is_sorted)
    pts.sort((arg0_a, arg1_b) => arg0_a.year - arg1_b.year)

  if (target_year < pts[0].year)
    return null

  let prev = pts[0]
  let next: typeof prev | null = null
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].year === target_year) {
      //Return statement
      return {
        is_carried_forward: false,
        is_interpolated: false,
        raw_unit: pts[i].raw_unit,
        raw_value: pts[i].raw_value,
        source: pts[i].source,
        value: pts[i].value,
        year_matched: pts[i].year,
      }
    }
    if (pts[i].year < target_year) {
      prev = pts[i]
    } else {
      next = pts[i]
      break
    }
  }

  if (next) {
    let alpha = (target_year - prev.year) / (next.year - prev.year)
    let interp_val = prev.value + (next.value - prev.value)*alpha
    let interp_raw = (Number.isFinite(prev.raw_value) && Number.isFinite(next.raw_value) && prev.raw_unit === next.raw_unit)
      ? prev.raw_value + (next.raw_value - prev.raw_value)*alpha
      : prev.raw_value

    //Return statement
    return {
      interp_from: prev.year,
      interp_to: next.year,
      is_carried_forward: false,
      is_interpolated: true,
      raw_unit: prev.raw_unit,
      raw_value: interp_raw,
      source: prev.source,
      value: interp_val,
      year_matched: target_year,
    }
  }

  //Return statement
  return {
    is_carried_forward: true,
    is_interpolated: false,
    raw_unit: prev.raw_unit,
    raw_value: prev.raw_value,
    source: prev.source,
    value: prev.value,
    year_matched: prev.year,
  }
}


/**
 * Returns whether a WID indicator represents an aggregate extensive total that must be scaled by population share rather than copied raw.
 *
 * @param {string} arg0_bucket
 * @param {string} arg1_indicator
 *
 * @returns {boolean}
 */
function isExtensiveWidIndicator (arg0_bucket: string, arg1_indicator: string): boolean {
  //Convert from parameters
  let bucket = arg0_bucket
  let indicator = arg1_indicator

  //Function body
  if (bucket === 'A_MIDYEAR_POP')
    return indicator === 'population_total'
  if (bucket === 'E_TRADE_TOTALS')
    return indicator === 'net_foreign_assets'
  if (bucket === 'G_GOV_EXPENDITURE')
    return indicator === 'gov_expenditure' || indicator === 'gov_debt'
  if (bucket === 'G_GOV_REVENUE')
    return indicator === 'gov_revenue' || indicator === 'tax_revenue'
  if (bucket === 'J_BALANCE_OF_PAYMENTS')
    return indicator === 'fdi_net' || indicator === 'primary_income_paid' || indicator === 'primary_income_recv'
  if (bucket === 'J_NATIONAL_ACCOUNTS')
    return (
      indicator === 'comp_employees' ||
      indicator === 'gdp_fy2000' ||
      indicator === 'gni_fy2000' ||
      indicator === 'gross_savings' ||
      indicator === 'household_consumption' ||
      indicator === 'nni_fy2000'
    )
  if (bucket === 'J_SECTOR_ORIGIN')
    return indicator === 'gross_value_added'
  if (bucket === 'WID_CARBON')
    return indicator.startsWith('e') || indicator.startsWith('l')
  if (bucket === 'WID_INSTITUTIONAL')
    return indicator.startsWith('mcc') || indicator.startsWith('mcf')
  if (bucket === 'WID_WEALTH')
    return indicator.startsWith('m')

  //Return statement
  return false
}


/**
 * Populates missing active WID territories with the most specific available WID regional fallback observation.
 *
 * @param {string} arg0_bucket
 * @param {string} arg1_indicator
 * @param {number} arg2_year
 * @param {string} arg3_unit
 * @param {Record<string, any>} arg4_values
 * @param {Set<string>} arg5_mask_sources_used
 *
 * @returns {number}
 */
function applyWidRegionalFallbacks (
  arg0_bucket: string,
  arg1_indicator: string,
  arg2_year: number,
  arg3_unit: string,
  arg4_values: Record<string, any>,
  arg5_mask_sources_used: Set<string>
): number {
  //Convert from parameters
  let bucket = arg0_bucket
  let indicator = arg1_indicator
  let query_year = arg2_year
  let unit = arg3_unit
  let values = arg4_values
  let mask_sources_used = arg5_mask_sources_used

  //Declare local instance variables
  let fallback_count = 0
  let is_extensive = false
  let manifest: any | null = null
  let pop_by_tid: Record<string, any> = {}
  let reg_bucket: any | null = null
  let reg_data = loadTerritoryRegistry()
  let reg_ind_data: Record<string, any[]> | null = null
  let region_rate_cache = new Map<string, { eff_pc: number; eff_raw_pc: number; pop_r: number } | null>()
  let seen_data_ids = new Set<string>()
  let territories: any[] = reg_data.raw?.territories || []

  //Guard clauses
  if (bucket === 'A_MIDYEAR_POP' && indicator === 'population_total')
    return 0
  if (!Number.isFinite(query_year))
    return 0
  manifest = loadWidRegionManifest()
  reg_bucket = loadWidRegionBucketSlice(bucket)
  if (!manifest || !reg_bucket)
    return 0
  reg_ind_data = reg_bucket[indicator] || null
  if (!reg_ind_data)
    return 0

  //Function body
  is_extensive = isExtensiveWidIndicator(bucket, indicator)
  if (is_extensive)
    pop_by_tid = loadBucketSlice('A_MIDYEAR_POP')?.population_total || {}

  let resolveRegionRate = function (
    arg0_rc: string,
    arg1_matched_yr: number,
    arg2_reg_val: number,
    arg3_reg_raw: number
  ): { eff_pc: number; eff_raw_pc: number; pop_r: number } | null {
    let cache_key = `${arg0_rc}|${arg1_matched_yr}`
    if (region_rate_cache.has(cache_key))
      return region_rate_cache.get(cache_key) || null

    let pop_r_pt = evaluateSeriesAtYear(manifest.region_population_by_year?.[arg0_rc], arg1_matched_yr)
    if (!pop_r_pt || !(Number(pop_r_pt.value) > 0)) {
      region_rate_cache.set(cache_key, null)
      return null
    }

    let pop_r = Number(pop_r_pt.value)
    let base_pc = arg2_reg_val / pop_r
    let base_raw_pc = arg3_reg_raw / pop_r
    let eff_pc = base_pc
    let eff_raw_pc = base_raw_pc

    if (arg2_reg_val >= 0) {
      let known_pop = 0
      let known_val = 0
      let members: string[] = manifest.regions?.[arg0_rc]?.members || []
      for (let m = 0; m < members.length; m++) {
        let m_tid = `wid_${members[m].toLowerCase()}`
        let m_reg = reg_data.by_id[m_tid]
        if (m_reg && Array.isArray(m_reg.effective_envelope) && m_reg.effective_envelope.length > 0 && !isYearInEnvelope(m_reg, query_year, 0))
          continue
        let m_rec = values[m_tid]
        if (!m_rec || m_rec.is_fallback || !Number.isFinite(m_rec.value) || m_rec.value < 0)
          continue
        let m_pop_pt = evaluateSeriesAtYear(pop_by_tid[m_tid]?.wid, arg1_matched_yr)
        if (!m_pop_pt || !(Number(m_pop_pt.value) > 0))
          continue
        known_val += Number(m_rec.value)
        known_pop += Number(m_pop_pt.value)
      }

      if (known_val > 0 && (pop_r - known_pop) > pop_r*0.01 && (arg2_reg_val - known_val) > 0) {
        let res_pc = (arg2_reg_val - known_val) / (pop_r - known_pop)
        if (res_pc >= base_pc*0.15 && res_pc <= base_pc*3.0) {
          eff_pc = res_pc
          eff_raw_pc = base_pc > 0 ? base_raw_pc*(res_pc / base_pc) : base_raw_pc
        }
      }
    }

    let rate = { eff_pc: eff_pc, eff_raw_pc: eff_raw_pc, pop_r: pop_r }
    region_rate_cache.set(cache_key, rate)
    return rate
  }

  for (let i = 0; i < territories.length; i++) {
    let tr = territories[i]
    if (tr.corpus !== 'wid')
      continue
    let is_polity = tr.is_polity_envelope !== undefined
      ? Boolean(tr.is_polity_envelope)
      : (tr.granularity || 'country') === 'country'
    if (!is_polity)
      continue
    if (Array.isArray(tr.effective_envelope) && tr.effective_envelope.length > 0 && !isYearInEnvelope(tr, query_year, 0))
      continue

    let data_id = String(tr.data_territory_id || tr.id)
    if (seen_data_ids.has(data_id))
      continue
    seen_data_ids.add(data_id)

    if (values[data_id] !== undefined)
      continue

    let iso2 = String(tr.iso2 || data_id.replace(/^wid_/, '')).toUpperCase()
    let chain: string[] = manifest.country_fallback_chain?.[iso2] || ['WO']

    for (let x = 0; x < chain.length; x++) {
      let rc = chain[x]
      let pt = evaluateSeriesAtYear(reg_ind_data[rc], query_year)
      if (!pt)
        continue

      let matched_yr = Number(pt.year_matched)
      let reg_val = Number(pt.value)
      let reg_raw = Number(pt.raw_value ?? reg_val)
      let reg_unit = String(pt.raw_unit || unit)
      let reg_name = manifest.regions?.[rc]?.name || rc

      if (!is_extensive) {
        values[data_id] = {
          fallback_method: 'direct',
          fallback_region_code: rc,
          fallback_region_name: reg_name,
          interp_from: pt.interp_from,
          interp_to: pt.interp_to,
          is_carried_forward: pt.is_carried_forward,
          is_fallback: true,
          is_interpolated: pt.is_interpolated,
          raw_unit: reg_unit,
          raw_value: reg_raw,
          source: 'wid',
          value: reg_val,
          year_matched: matched_yr,
        }
        mask_sources_used.add('wid')
        fallback_count++
        break
      }

      let pop_c_pt = evaluateSeriesAtYear(pop_by_tid[data_id]?.wid, matched_yr)
      if (!pop_c_pt || !(Number(pop_c_pt.value) > 0))
        break

      let rate = resolveRegionRate(rc, matched_yr, reg_val, reg_raw)
      if (!rate)
        continue

      let eff_pop = Math.min(Number(pop_c_pt.value), rate.pop_r)
      values[data_id] = {
        fallback_method: 'pop_share',
        fallback_region_code: rc,
        fallback_region_name: reg_name,
        interp_from: pt.interp_from,
        interp_to: pt.interp_to,
        is_carried_forward: pt.is_carried_forward,
        is_fallback: true,
        is_interpolated: pt.is_interpolated,
        raw_unit: reg_unit,
        raw_value: rate.eff_raw_pc*eff_pop,
        source: 'wid',
        value: rate.eff_pc*eff_pop,
        year_matched: matched_yr,
      }
      mask_sources_used.add('wid')
      fallback_count++
      break
    }
  }

  //Return statement
  return fallback_count
}


/**
 * Computes a year-sliced choropleth map for a given bucket, indicator, year, and source using linear keyframe interpolation,
 * attributing every observation to the exact source areal mask ID that produced it.
 *
 * @param {string} arg0_bucket
 * @param {string} arg1_indicator
 * @param {number} arg2_year
 * @param {string} [arg3_source='harmonised']
 * @param {number} [_arg4_window=5]
 *
 * @returns {object}
 */
export function getRsnaIndicatorSlice (
  arg0_bucket: string,
  arg1_indicator: string,
  arg2_year: number,
  arg3_source: string = 'harmonised',
  _arg4_window: number = 5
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

  let values: Record<string, {
    fallback_method?: 'direct' | 'pop_share'
    fallback_region_code?: string
    fallback_region_name?: string
    interp_from?: number
    interp_to?: number
    is_carried_forward?: boolean
    is_fallback?: boolean
    is_interpolated?: boolean
    raw_unit: string
    raw_value: number
    source: string
    value: number
    year_matched: number
  }> = {}
  let best_dist_by_mask: Record<string, number> = {}
  let fallback_count = 0
  let mask_sources_used = new Set<string>()
  let min_v = Infinity
  let max_v = -Infinity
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

    let eval_pt = evaluateSeriesAtYear(arr, arg2_year)
    if (!eval_pt)
      continue

    let best_dist = eval_pt.is_interpolated ? 0 : Math.abs(arg2_year - eval_pt.year_matched)
    let mask_id = tid
    if (best_dist_by_mask[mask_id] !== undefined && best_dist_by_mask[mask_id] <= best_dist)
      continue
    best_dist_by_mask[mask_id] = best_dist

    let native_corpus_source = tid.startsWith('brm_')
      ? 'br_mitchell'
      : tid.startsWith('wid_')
        ? 'wid'
        : tid.startsWith('gc_')
          ? 'global_collaboratory'
          : 'harmonised'
    let src_code = arg3_source === 'harmonised'
      ? 'harmonised'
      : eval_pt.source
        ? eval_pt.source
        : (arg3_source === 'all' ? native_corpus_source : arg3_source)

    values[mask_id] = {
      interp_from: eval_pt.interp_from,
      interp_to: eval_pt.interp_to,
      is_carried_forward: eval_pt.is_carried_forward,
      is_interpolated: eval_pt.is_interpolated,
      raw_unit: eval_pt.raw_unit || unit,
      raw_value: eval_pt.raw_value,
      source: src_code,
      value: eval_pt.value,
      year_matched: eval_pt.year_matched,
    }
    mask_sources_used.add(src_code)
  }

  if (arg3_source === 'wid' || arg3_source === 'all') {
    fallback_count = applyWidRegionalFallbacks(
      resolved_bucket,
      resolved_ind_id,
      arg2_year,
      unit,
      values,
      mask_sources_used
    )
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
    fallback_count: fallback_count,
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
  let paths = getFreshRsnaPaths()
  let reg_data = loadTerritoryRegistry()
  let raw_reg = reg_data.by_id[clean_id]
  let data_id = raw_reg?.data_territory_id || clean_id
  let reg_entry = reg_data.by_id[data_id] || raw_reg
  let fp = path.join(paths.subadmin_tables_dir, `${data_id}.json`)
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
  let links_data = loadDefactoStateLinks()
  let local_bucket_meta: Record<string, any> = {}
  let local_ind_meta: Record<string, Record<string, any>> = {}

  for (let i = 0; i < bucket_keys.length; i++) {
    let bk = bucket_keys[i]
    if (cat_bucket_meta[bk])
      local_bucket_meta[bk] = cat_bucket_meta[bk]
    if (cat_ind_meta[bk])
      local_ind_meta[bk] = cat_ind_meta[bk]
  }

  let linked_state_ids: number[] = Array.isArray(bundle.meta?.linked_state_ids)
    ? bundle.meta.linked_state_ids
    : Array.isArray(reg_entry?.linked_state_ids)
      ? reg_entry.linked_state_ids
      : Array.isArray(links_data?.by_mask_id?.[data_id])
        ? links_data.by_mask_id[data_id]
        : Array.isArray(links_data?.by_mask_id?.[clean_id])
          ? links_data.by_mask_id[clean_id]
          : []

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

  for (let i = 0; i < linked_state_ids.length; i++) {
    let co_list: any[] = links_data?.by_state_id?.[String(linked_state_ids[i])] || []
    for (let k = 0; k < co_list.length; k++) {
      let co_mask = co_list[k]
      let rel_id = co_mask.data_territory_id || co_mask.id
      if (!rel_id || rel_id === data_id || !co_mask.has_data || related_map.has(rel_id))
        continue
      related_map.set(rel_id, {
        bucket_count: co_mask.bucket_count || 0,
        corpus: co_mask.corpus,
        data_year_domain: co_mask.data_year_domain || null,
        id: co_mask.id,
        is_historical: Boolean(co_mask.is_historical),
        iso2: co_mask.iso2 || null,
        mask_source_label: co_mask.mask_source_label || '',
        name: co_mask.name,
        overlap: 0.95,
      })
    }
  }

  let related_territories = Array.from(related_map.values())
    .sort((arg0_a, arg1_b) => arg1_b.overlap - arg0_a.overlap)

  //Return statement
  return {
    ...bundle,
    bucket_meta: local_bucket_meta,
    indicator_meta: local_ind_meta,
    meta: { ...(reg_entry || {}), ...(bundle.meta || {}), linked_state_ids: linked_state_ids },
    related_territories: related_territories,
  }
}


/**
 * Resolves a concise source badge label from an rSNA corpus code or mask source label.
 *
 * @param {string} arg0_corpus
 * @param {string} [arg1_mask_source_label]
 *
 * @returns {string}
 */
function resolveShortSourceLabel (arg0_corpus: string, arg1_mask_source_label?: string): string {
  //Convert from parameters
  let corpus = arg0_corpus
  let mask_source_label = arg1_mask_source_label

  //Function body
  if (corpus === 'brm')
    return 'BRM'
  if (corpus === 'wid')
    return 'WID'
  if (corpus === 'gc')
    return 'GC'
  if (typeof mask_source_label === 'string' && mask_source_label.trim())
    return mask_source_label.replace(/\s*Areal Mask$/i, '').trim()

  //Return statement
  return ''
}


/**
 * Compares two candidate rSNA mask summaries by default priority for a de facto state.
 *
 * @param {any} arg0_a
 * @param {any} arg1_b
 *
 * @returns {number}
 */
function compareStateMaskCandidate (arg0_a: any, arg1_b: any): number {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b

  //Declare local instance variables
  let corpus_rank: Record<string, number> = { brm: 3, gc: 1, wid: 2 }
  let data_diff = (b.has_data ? 1 : 0) - (a.has_data ? 1 : 0)
  let pol_a = (a.granularity === 'country' || a.is_polity_envelope) ? 1 : 0
  let pol_b = (b.granularity === 'country' || b.is_polity_envelope) ? 1 : 0
  let rank_a = corpus_rank[a.corpus] || 0
  let rank_b = corpus_rank[b.corpus] || 0

  //Function body
  if (data_diff !== 0)
    return data_diff
  if (pol_b !== pol_a)
    return pol_b - pol_a
  if (rank_b !== rank_a)
    return rank_b - rank_a
  if ((b.bucket_count || 0) !== (a.bucket_count || 0))
    return (b.bucket_count || 0) - (a.bucket_count || 0)

  //Return statement
  return String(a.id).localeCompare(String(b.id))
}


/**
 * Derives and caches the bidirectional rSNA-to-de facto state links index in memory
 * directly from `admin_rSNA/registry.json` (`linked_state_ids`).
 *
 * @returns {any|null}
 */
function loadDefactoStateLinks (): any | null {
  let reg_data = loadTerritoryRegistry()
  if (cached_defacto_state_links !== null)
    return cached_defacto_state_links || null

  let territories: any[] = reg_data.raw?.territories || []
  let by_mask_id: Record<string, number[]> = {}
  let by_state_id: Record<string, any[]> = {}
  let seen_state_mask_pair = new Set<string>()

  for (let i = 0; i < territories.length; i++) {
    let tr = territories[i]
    let tid = String(tr?.id || '')
    if (!tid || tid.includes('__clip_'))
      continue
    let raw_ids: any[] = Array.isArray(tr.linked_state_ids) ? tr.linked_state_ids : []
    if (raw_ids.length === 0)
      continue

    let clean_ids: number[] = []
    let seen_local = new Set<number>()
    for (let x = 0; x < raw_ids.length; x++) {
      let sid = Number(raw_ids[x])
      if (!Number.isFinite(sid) || seen_local.has(sid))
        continue
      seen_local.add(sid)
      clean_ids.push(sid)
    }
    clean_ids.sort((arg0_a, arg1_b) => arg0_a - arg1_b)
    if (clean_ids.length === 0)
      continue

    by_mask_id[tid] = clean_ids

    let summary = {
      bucket_count: tr.bucket_count || 0,
      corpus: tr.corpus || '',
      data_territory_id: tr.data_territory_id || tr.id,
      data_year_domain: tr.data_year_domain || null,
      effective_envelope: tr.effective_envelope || null,
      granularity: tr.granularity || 'country',
      has_brm_data: Boolean(tr.has_brm_data),
      has_data: Boolean(tr.has_data),
      id: tr.id,
      is_historical: Boolean(tr.is_historical),
      is_polity_envelope: Boolean(tr.is_polity_envelope),
      iso2: tr.iso2 || null,
      mask_source_label: tr.mask_source_label || '',
      name: tr.name || tr.id,
      short_source_label: resolveShortSourceLabel(tr.corpus || '', tr.mask_source_label),
    }

    for (let x = 0; x < clean_ids.length; x++) {
      let sid_key = String(clean_ids[x])
      let pair_key = `${sid_key}|${summary.id}`
      if (seen_state_mask_pair.has(pair_key))
        continue
      seen_state_mask_pair.add(pair_key)
      if (!by_state_id[sid_key])
        by_state_id[sid_key] = []
      by_state_id[sid_key].push(summary)
    }
  }

  let state_keys = Object.keys(by_state_id)
  for (let i = 0; i < state_keys.length; i++)
    by_state_id[state_keys[i]].sort(compareStateMaskCandidate)

  cached_defacto_state_links = {
    by_mask_id: by_mask_id,
    by_state_id: by_state_id,
  }

  //Return statement
  return cached_defacto_state_links
}


/**
 * Resolves ranked rSNA masks linked to a given Atlas de facto `.state_id`,
 * preferring data-backed, temporally active, country-level, and harmonised/BRM masks for the queried year.
 *
 * @param {number|string} arg0_state_id
 * @param {number} [arg1_year]
 *
 * @returns {{ masks: any[], primary_mask: any | null, state_id: number }}
 */
export function getRsnaMasksForState (arg0_state_id: number | string, arg1_year?: number): {
  masks: any[]
  primary_mask: any | null
  state_id: number
} {
  //Convert from parameters
  let state_id_num = Number(arg0_state_id)
  let year = arg1_year !== undefined && Number.isFinite(Number(arg1_year)) ? Number(arg1_year) : NaN

  //Declare local instance variables
  let corpus_scores: Record<string, number> = { brm: 1000, gc: 100, wid: 500 }
  let links = loadDefactoStateLinks()
  let raw_list: any[] = links?.by_state_id?.[String(arg0_state_id)] || []
  let scored: Array<{ mask: any; score: number }> = []

  //Guard clauses
  if (!raw_list || raw_list.length === 0)
    return { masks: [], primary_mask: null, state_id: state_id_num }

  //Function body
  for (let i = 0; i < raw_list.length; i++) {
    let m = raw_list[i]
    let score = 0
    let has_env = Array.isArray(m.effective_envelope) && m.effective_envelope.length > 0
    let dom = m.data_year_domain

    if (m.has_data)
      score += 10000
    if (Number.isFinite(year)) {
      let in_env = has_env && isYearInEnvelope(m, year, 0)
      let in_dom = Array.isArray(dom) && dom.length === 2 && year >= Number(dom[0]) && year <= Number(dom[1])
      if (in_env) {
        score += 3000
        if (m.is_historical)
          score += 250
      }
      if (in_dom)
        score += 1000
    }
    if (m.granularity === 'country' || m.is_polity_envelope)
      score += 600
    score += corpus_scores[String(m.corpus || '')] || 0
    score += Math.min(200, Number(m.bucket_count || 0))

    scored.push({ mask: m, score: score })
  }

  scored.sort((arg0_a, arg1_b) => {
    if (arg1_b.score !== arg0_a.score)
      return arg1_b.score - arg0_a.score
    return String(arg0_a.mask.id).localeCompare(String(arg1_b.mask.id))
  })

  let ranked = scored.map((arg0_s) => arg0_s.mask)
  let primary_mask = ranked.find((arg0_m) => Boolean(arg0_m.has_data)) || null

  //Return statement
  return {
    masks: ranked,
    primary_mask: primary_mask,
    state_id: state_id_num,
  }
}


/**
 * Returns the alphabetically sorted directory of all non-clip data-backed rSNA territories
 * for tabular navigation between the Global Accounts Explorer and National Accounts Explorers.
 *
 * @returns {{ territories: any[] }}
 */
export function getRsnaTerritoriesList (): { territories: any[] } {
  //Declare local instance variables
  let reg_data = loadTerritoryRegistry()
  let rows: any[] = []
  let seen = new Set<string>()
  let territories: any[] = reg_data.raw?.territories || []

  //Function body
  for (let i = 0; i < territories.length; i++) {
    let tr = territories[i]
    let tid = String(tr?.id || '')
    if (!tid || tid.includes('__clip_') || !tr.has_data)
      continue
    let data_id = String(tr.data_territory_id || tid)
    if (seen.has(tid))
      continue
    seen.add(tid)

    let corpus = String(tr.corpus || '')
    let short_src = corpus === 'brm'
      ? 'BRM'
      : (corpus === 'wid' ? 'WID' : (corpus === 'gc' ? 'GC' : ''))

    rows.push({
      bucket_count: Number(tr.bucket_count || 0),
      corpus: corpus,
      data_territory_id: data_id,
      data_year_domain: tr.data_year_domain || null,
      effective_envelope: tr.effective_envelope || null,
      granularity: tr.granularity || 'country',
      has_brm_data: Boolean(tr.has_brm_data),
      id: tid,
      is_historical: Boolean(tr.is_historical),
      is_polity_envelope: Boolean(tr.is_polity_envelope),
      iso2: tr.iso2 || null,
      linked_state_ids: Array.isArray(tr.linked_state_ids) ? tr.linked_state_ids : [],
      mask_source_label: tr.mask_source_label || '',
      name: tr.name || tid,
      short_source_label: short_src,
    })
  }

  rows.sort((arg0_a, arg1_b) => String(arg0_a.name).localeCompare(String(arg1_b.name)))

  //Return statement
  return { territories: rows }
}
