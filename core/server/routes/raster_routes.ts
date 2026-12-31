import fs from 'fs'
import type { IncomingMessage, ServerResponse } from 'http'
import type { ParsedUrlQuery } from 'querystring'
import { getOptimisationConfig } from '../../../common/optimisation/optimisation.ts'
import {
  readRequestBodyWithLimit,
  safePipeFileToResponse,
  safeSendJsonError,
} from '../http_stream_utils.ts'
import type { LayerRegistryCache, ParsedDataLayer } from '../layer_parser.ts'

let MAX_BREAKDOWN_BODY_BYTES = 16*1024*1024
let MAX_BREAKDOWN_CACHE_BYTES = 64*1024*1024
let breakdown_cache_bytes = 0
import {
  getDemographicsScalingConfig,
  prewarmCubeAsync,
} from '../raster_cube_service.ts'
import {
  buildLookupOptionsFromLayer,
  getRasterBinaryWireAsync,
  getRasterStreamingConfig,
  sampleRasterExactPixelAsync,
} from '../raster_pyramid_service.ts'
import {
  sampleRasterV2ExactPixelAsync,
  serveRasterV2ToHttpAsync,
} from '../raster_v2_service.ts'
import type { RasterEncodingName } from '../raster_pyramid_format.ts'
import {
  calculateDemographicPyramidAsync,
  calculateSectorBreakdownAsync,
  findClosestYear,
  getAvailableDemographicYears,
  getAvailableSectorYears,
  getLayerYearSourceMtimeAsync,
} from '../raster_demographics_service.ts'
import {
  hasCachedScanlineSpans,
  hashGeometry,
} from '../raster_scanline.ts'

export interface RasterRouteContext {
  breakdown_cache: Map<string, { etag?: string; mtime: number; payload: any; payload_json?: string }>
  query: ParsedUrlQuery
  registry: LayerRegistryCache
  req: IncomingMessage
  res: ServerResponse
}

/**
 * Handles the bounding query for a given raster layer and target year.
 *
 * @param {RasterRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleRasterBounding (arg0_context: RasterRouteContext): void {
  //Convert from parameters
  let context = arg0_context

  //Declare local instance variables
  let layer_id = context.query.layer as string
  let query = context.query
  let raw_year = parseFloat(query.year as string)
  let registry = context.registry
  let res = context.res

  //Guard clauses
  if (raw_year === 0)
    raw_year = 1

  if (!layer_id || Number.isNaN(raw_year)) {
    res.statusCode = 400
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Missing or invalid layer or year parameter' }))
    return
  }

  //Function body
  let target_layer: ParsedDataLayer | undefined = registry.layers[layer_id]
  if (!target_layer && layer_id.includes('.')) {
    let parent_id = layer_id.split('.')[0]
    let parent_layer = registry.layers[parent_id]
    if (parent_layer && parent_layer.sub_layers)
      target_layer = parent_layer.sub_layers.find((arg0_sub: ParsedDataLayer) => arg0_sub.id === layer_id)
  }

  if (!target_layer || !target_layer.available_years || target_layer.available_years.length === 0) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: `Layer ${layer_id} not found or has no available years` }))
    return
  }

  let years = target_layer.available_years
  let prev_year = years[0]
  let next_year = years[years.length - 1]
  let t = 0

  if (raw_year <= years[0]) {
    prev_year = years[0]
    next_year = years[0]
    t = 0
  } else if (raw_year >= years[years.length - 1]) {
    prev_year = years[years.length - 1]
    next_year = years[years.length - 1]
    t = 0
  } else {
    for (let i = 0; i < years.length - 1; i++) {
      if (raw_year >= years[i] && raw_year <= years[i + 1]) {
        prev_year = years[i]
        next_year = years[i + 1]
        if (next_year > prev_year)
          t = (raw_year - prev_year)/(next_year - prev_year)
        else
          t = 0
        break
      }
    }
  }

  res.setHeader('Content-Type', 'application/json')
  res.statusCode = 200
  res.end(
    JSON.stringify({
      layer: layer_id,
      next_year,
      prev_year,
      t,
      target_year: raw_year,
    })
  )

  //Return statement
  return
}

/**
 * Resolves the concrete GeoPNG file path and cleaned selector map for a raster query.
 *
 * @param {LayerRegistryCache} arg0_registry
 * @param {string} arg1_layer
 * @param {string} arg2_year
 * @param {ParsedUrlQuery} arg3_query
 *
 * @returns {{ file_path: string | undefined; selectors: Record<string, string>; target_layer: ParsedDataLayer | undefined }}
 */
function resolveRasterRequestTarget (
  arg0_registry: LayerRegistryCache,
  arg1_layer: string,
  arg2_year: string,
  arg3_query: ParsedUrlQuery
): {
  file_path: string | undefined
  selectors: Record<string, string>
  target_layer: ParsedDataLayer | undefined
} {
  //Convert from parameters
  let layer = arg1_layer
  let query = arg3_query
  let registry = arg0_registry
  let year = arg2_year

  //Declare local instance variables
  let file_path: string | undefined = undefined
  let reserved_keys = new Set([
    'bypass_ram',
    'can_be_uninhabited',
    'format',
    'lat',
    'layer',
    'lng',
    'lod',
    'priority',
    'threshold',
    'v',
    'year',
  ])
  let selectors: Record<string, string> = {}
  let target_layer: ParsedDataLayer | undefined = registry.layers[layer]

  //Function body
  if (!target_layer && layer.includes('.')) {
    let parent_id = layer.split('.')[0]
    let parent = registry.layers[parent_id]
    if (parent && parent.sub_layers)
      target_layer = parent.sub_layers.find((arg0_sub: any) => arg0_sub.id === layer)
  }

  let selector_param_keys = Object.keys(query).filter(
    (arg0_k) => !reserved_keys.has(arg0_k) && typeof query[arg0_k] === 'string'
  ).sort()

  if (target_layer?.variable_selectors) {
    let valid_keys = Object.keys(target_layer.variable_selectors)
    selector_param_keys = selector_param_keys.filter((arg0_k) => valid_keys.includes(arg0_k))
  }

  for (let i = 0; i < selector_param_keys.length; i++) {
    let k = selector_param_keys[i]
    selectors[k] = query[k] as string
  }

  //Strategy 1: Canonical sorted key
  if (selector_param_keys.length > 0) {
    let combo_str = selector_param_keys.map((arg0_k) => `${arg0_k}=${query[arg0_k]}`).join(':')
    file_path = registry.file_cache.get(`${layer}:${combo_str}:${year}`)
    if (!file_path && year === '1')
      file_path = registry.file_cache.get(`${layer}:${combo_str}:0`)
    if (!file_path && year === '0')
      file_path = registry.file_cache.get(`${layer}:${combo_str}:1`)
  }

  //Strategy 2: Values-only key
  if (!file_path && selector_param_keys.length > 0) {
    let vals_str = selector_param_keys.map((arg0_k) => query[arg0_k]).join(':')
    file_path = registry.file_cache.get(`${layer}:${vals_str}:${year}`)
    if (!file_path && year === '1')
      file_path = registry.file_cache.get(`${layer}:${vals_str}:0`)
    if (!file_path && year === '0')
      file_path = registry.file_cache.get(`${layer}:${vals_str}:1`)
  }

  //Strategy 3: Legacy positional
  if (!file_path && (query.profession || query.gender)) {
    let prof = (query.profession as string) || 'agriculture'
    let gen = (query.gender as string) || 't'
    file_path = registry.file_cache.get(`${layer}:${prof}:${gen}:${year}`)
    if (!file_path && year === '1')
      file_path = registry.file_cache.get(`${layer}:${prof}:${gen}:0`)
    if (!file_path && year === '0')
      file_path = registry.file_cache.get(`${layer}:${prof}:${gen}:1`)
  }

  //Strategy 4: Single parameter fallback
  if (!file_path && selector_param_keys.length === 1) {
    let val = query[selector_param_keys[0]] as string
    file_path = registry.file_cache.get(`${layer}:${val}:${year}`)
    if (!file_path && year === '1')
      file_path = registry.file_cache.get(`${layer}:${val}:0`)
    if (!file_path && year === '0')
      file_path = registry.file_cache.get(`${layer}:${val}:1`)
  }

  //Strategy 5: Default layer:year key
  if (!file_path) {
    file_path = registry.file_cache.get(`${layer}:${year}`)
    if (!file_path && year === '1')
      file_path = registry.file_cache.get(`${layer}:0`)
    if (!file_path && year === '0')
      file_path = registry.file_cache.get(`${layer}:1`)
  }

  //Strategy 6: Legacy default fallback
  if (!file_path) {
    file_path = registry.file_cache.get(`${layer}:agriculture:t:${year}`)
    if (!file_path && year === '1')
      file_path = registry.file_cache.get(`${layer}:agriculture:t:0`)
    if (!file_path && year === '0')
      file_path = registry.file_cache.get(`${layer}:agriculture:t:1`)
  }

  //Return statement
  return { file_path, selectors, target_layer }
}


/**
 * Handles streaming compact binary DVRS raster wire frames (LOD0 preview or full-resolution exact Float32).
 *
 * @param {RasterRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleRasterBin (arg0_context: RasterRouteContext): void {
  //Convert from parameters
  let context = arg0_context

  //Declare local instance variables
  let abort_controller = new AbortController()
  let cfg = getRasterStreamingConfig()
  let layer = context.query.layer as string
  let lod_param = String(context.query.lod || '0').toLowerCase()
  let lod: '0' | 'full' = lod_param === 'full' ? 'full' : '0'
  let query = context.query
  let registry = context.registry
  let req = context.req
  let res = context.res
  let year = context.query.year as string

  //Guard clauses
  if (!cfg.enabled || !cfg.enable_binary_wire) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Binary raster streaming disabled' }))
    return
  }

  if (!layer || !year) {
    res.statusCode = 400
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Missing layer or year parameter' }))
    return
  }

  //Function body
  req.on('aborted', () => {
    abort_controller.abort()
  })
  res.on('close', () => {
    if (!res.writableFinished)
      abort_controller.abort()
  })

  if (req.socket && typeof req.socket.setNoDelay === 'function')
    req.socket.setNoDelay(true)

  let { file_path, selectors } = resolveRasterRequestTarget(registry, layer, year, query)
  if (!file_path) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: `GeoPNG raster file not found for layer: ${layer}, year: ${year}`, query }))
    return
  }

  //Prewarm matching binary cube asynchronously when serving age_sex or professions layers
  if (getDemographicsScalingConfig().prewarm_on_raster_file) {
    let yr_num = parseInt(year, 10)
    if (!Number.isNaN(yr_num)) {
      if (layer === 'age_sex')
        void prewarmCubeAsync('demographics', yr_num).catch(() => {})
      else if (layer.includes('profession'))
        void prewarmCubeAsync('sectors', yr_num).catch(() => {})
    }
  }

  let lookup = buildLookupOptionsFromLayer(registry, layer, year, selectors, file_path)
  lookup.lod = cfg.enable_lod_progressive ? lod : 'full'
  lookup.priority = String(query.priority || '').toLowerCase() === 'low' ? 'low' : 'high'
  lookup.signal = abort_controller.signal

  if (typeof query.format === 'string') {
    let fmt = query.format as RasterEncodingName
    if (fmt === 'float32' || fmt === 'float32_preserve_zero' || fmt === 'int32' || fmt === 'uint32')
      lookup.encoding = fmt
  }
  if (typeof query.can_be_uninhabited === 'string')
    lookup.can_be_uninhabited = query.can_be_uninhabited === '1' || query.can_be_uninhabited === 'true'
  if (typeof query.threshold === 'string' && query.threshold.length > 0) {
    let parsed_thr = Number(query.threshold)
    if (Number.isFinite(parsed_thr)) {
      lookup.min_threshold = parsed_thr
      lookup.mask_threshold = parsed_thr
    }
  }

  let use_v2_striped = Boolean(
    cfg.enable_striped_wire_v2 &&
    lookup.lod === 'full' &&
    String(query.v || '2') !== '1'
  )

  if (use_v2_striped) {
    let bypass_ram = query.bypass_ram === '1' || query.bypass_ram === 'true'
    void serveRasterV2ToHttpAsync(lookup, req, res, bypass_ram)
      .then((arg0_served) => {
        if (!arg0_served && !abort_controller.signal.aborted && !res.writableEnded && !res.destroyed)
          safeSendJsonError(res, 404, { error: `Failed to build binary v2 raster for ${layer}:${year}` })
      })
      .catch((arg0_err) => {
        if (abort_controller.signal.aborted || res.writableEnded || res.destroyed)
          return
        console.error('[ApiMiddleware] Failed to serve binary v2 raster:', arg0_err)
        safeSendJsonError(res, 500, { error: 'Internal server error serving binary v2 raster' })
      })
    return
  }

  void getRasterBinaryWireAsync(lookup)
    .then((arg0_wire) => {
      if (abort_controller.signal.aborted || res.writableEnded || res.destroyed)
        return
      if (!arg0_wire) {
        safeSendJsonError(res, 404, { error: `Failed to build binary raster for ${layer}:${year}` })
        return
      }

      let is_stale = Boolean(arg0_wire.is_stale)
      if (!is_stale && req.headers['if-none-match'] === arg0_wire.etag) {
        res.statusCode = 304
        res.setHeader('ETag', arg0_wire.etag)
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate')
        res.end()
        return
      }

      res.statusCode = 200
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Length', arg0_wire.buffer.length)
      res.setHeader('ETag', arg0_wire.etag)
      res.setHeader('Cache-Control', is_stale ? 'no-store' : 'public, max-age=0, must-revalidate')
      if (is_stale)
        res.setHeader('X-Raster-Stale', '1')
      res.setHeader('X-Raster-Lod', lod)
      res.end(arg0_wire.buffer)
    })
    .catch((arg0_err) => {
      if (abort_controller.signal.aborted || res.writableEnded || res.destroyed)
        return
      console.error('[ApiMiddleware] Failed to serve binary raster:', arg0_err)
      safeSendJsonError(res, 500, { error: 'Internal server error serving binary raster' })
    })

  //Return statement
  return
}


/**
 * Handles exact full-resolution single-pixel sampling queries directly against cached full DVRS data.
 *
 * @param {RasterRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleRasterSample (arg0_context: RasterRouteContext): void {
  //Convert from parameters
  let context = arg0_context

  //Declare local instance variables
  let lat = parseFloat(context.query.lat as string)
  let layer = context.query.layer as string
  let lng = parseFloat(context.query.lng as string)
  let query = context.query
  let registry = context.registry
  let res = context.res
  let year = context.query.year as string

  //Guard clauses
  if (!layer || !year || !Number.isFinite(lng) || !Number.isFinite(lat)) {
    res.statusCode = 400
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Missing or invalid layer, year, lng, or lat parameter' }))
    return
  }

  //Function body
  let { file_path, selectors } = resolveRasterRequestTarget(registry, layer, year, query)
  if (!file_path) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: `Raster not found for ${layer}:${year}` }))
    return
  }

  let cfg = getRasterStreamingConfig()
  let lookup = buildLookupOptionsFromLayer(registry, layer, year, selectors, file_path)
  let sample_promise = cfg.enable_striped_wire_v2
    ? sampleRasterV2ExactPixelAsync(lookup, lng, lat)
    : sampleRasterExactPixelAsync(lookup, lng, lat)
  void sample_promise
    .then((arg0_res) => {
      if (res.writableEnded)
        return
      if (!arg0_res) {
        res.statusCode = 404
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: 'Pixel sample unavailable' }))
        return
      }
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(arg0_res))
    })
    .catch((arg0_err) => {
      if (res.writableEnded || res.destroyed)
        return
      console.error('[ApiMiddleware] Raster sample error:', arg0_err)
      safeSendJsonError(res, 500, { error: 'Internal server error sampling raster' })
    })

  //Return statement
  return
}


/**
 * Handles streaming static GeoPNG raster file assets and optionally prewarms matching .dvcube caches.
 *
 * @param {RasterRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleRasterFile (arg0_context: RasterRouteContext): void {
  //Convert from parameters
  let context = arg0_context

  //Declare local instance variables
  let layer = context.query.layer as string
  let query = context.query
  let registry = context.registry
  let res = context.res
  let req = context.req
  let year = context.query.year as string

  //Guard clauses
  if (!layer || !year) {
    res.statusCode = 400
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Missing layer or year parameter' }))
    return
  }

  //Function body
  let { file_path } = resolveRasterRequestTarget(registry, layer, year, query)

  if (!file_path || !fs.existsSync(file_path)) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        error: `GeoPNG raster file not found for layer: ${layer}, year: ${year}`,
        query,
      })
    )
    return
  }

  //Prewarm matching binary cube asynchronously when serving age_sex or professions layers
  if (getDemographicsScalingConfig().prewarm_on_raster_file) {
    let yr_num = parseInt(year, 10)
    if (!Number.isNaN(yr_num)) {
      if (layer === 'age_sex')
        void prewarmCubeAsync('demographics', yr_num).catch(() => {})
      else if (layer.includes('profession'))
        void prewarmCubeAsync('sectors', yr_num).catch(() => {})
    }
  }

  let etag = ''
  try {
    let stats = fs.statSync(file_path)
    etag = `"${layer}-${year}-${stats.mtimeMs}"`
  } catch {
    safeSendJsonError(res, 404, {
      error: `GeoPNG raster file not found for layer: ${layer}, year: ${year}`,
      query,
    })
    return
  }

  safePipeFileToResponse(file_path, req, res, {
    cache_control: 'public, max-age=0, must-revalidate',
    content_type: 'image/png',
    etag: etag,
  })
  return
}

/**
 * Handles asynchronous demographic and sector breakdown queries with request abort tracking and LRU caching.
 *
 * @param {RasterRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleRasterBreakdown (arg0_context: RasterRouteContext): void {
  //Convert from parameters
  let context = arg0_context

  //Declare local instance variables
  let abort_controller = new AbortController()
  let breakdown_cache = context.breakdown_cache
  let query = context.query
  let req = context.req
  let res = context.res

  //Function body
  req.on('aborted', () => {
    abort_controller.abort()
  })
  res.on('close', () => {
    if (!res.writableFinished)
      abort_controller.abort()
  })

  let process_breakdown = async function (arg0_params: {
    countries?: string | string[]
    country?: string
    forceRefresh?: boolean
    geomHash?: string
    geomHashes?: string[]
    geometries?: Array<{ geometry: any; name: string }>
    geometry?: any
    layer?: string
    x?: number
    y?: number
    year?: number
  }): Promise<void> {
    //Convert from parameters
    let params = arg0_params

    //Guard clauses
    if (abort_controller.signal.aborted || res.writableEnded)
      return

    //Declare local instance variables
    let countries_raw = Array.isArray(params.countries)
      ? params.countries.map((arg0_c) => String(arg0_c).trim()).filter(Boolean)
      : String(params.countries || '').split(',').map((arg0_c) => arg0_c.trim()).filter(Boolean)
    let countries_str = [...countries_raw].sort().join(',')
    let country = (params.country || '').trim()
    let force_refresh = Boolean(params.forceRefresh || query.forceRefresh === '1')
    let geometries = params.geometries
    let geometry = params.geometry
    let is_demo = (params.layer || 'age_sex') === 'age_sex'
    let is_prof = (params.layer || 'age_sex').includes('profession')
    let layer = params.layer || 'age_sex'
    let opt_info = getOptimisationConfig()
    let param_geom_hash = (params.geomHash || '').trim()
    let param_geom_hashes = params.geomHashes
    let raw_x = params.x
    let raw_y = params.y
    let raw_year = params.year === 0 ? 1 : (params.year || 1950)
    let scaling = getDemographicsScalingConfig()

    if (!is_demo && !is_prof) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: `Breakdown not supported for layer: ${layer}` }))
      return
    }

    //Resolve keyframe year before cache lookup so interpolated timeline years share one entry
    let keyframe_year = is_demo
      ? findClosestYear(raw_year, getAvailableDemographicYears())
      : findClosestYear(raw_year, getAvailableSectorYears())

    let per_entity_hashes: string[] | undefined = param_geom_hashes
    let geom_key = 'none'
    if (geometries && geometries.length > 0) {
      per_entity_hashes = new Array(geometries.length)
      let key_parts: string[] = []
      for (let i = 0; i < geometries.length; i++) {
        let gh = param_geom_hashes?.[i] || hashGeometry(geometries[i].geometry)
        per_entity_hashes[i] = gh
        key_parts.push(`${geometries[i].name || ''}:${gh}`)
      }
      key_parts.sort()
      geom_key = key_parts.join('|')
    } else if (param_geom_hashes && param_geom_hashes.length > 0) {
      let key_parts: string[] = []
      for (let i = 0; i < param_geom_hashes.length; i++) {
        let gh = param_geom_hashes[i]
        if (!hasCachedScanlineSpans(gh, opt_info.width, opt_info.height)) {
          res.statusCode = 412
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ code: 'UNKNOWN_GEOM_HASH', error: 'Unknown geomHash' }))
          return
        }
        key_parts.push(`${countries_raw[i] || ''}:${gh}`)
      }
      key_parts.sort()
      geom_key = key_parts.join('|')
    } else if (geometry) {
      geom_key = param_geom_hash || hashGeometry(geometry)
    } else if (param_geom_hash) {
      if (!hasCachedScanlineSpans(param_geom_hash, opt_info.width, opt_info.height)) {
        res.statusCode = 412
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ code: 'UNKNOWN_GEOM_HASH', error: 'Unknown geomHash' }))
        return
      }
      geom_key = param_geom_hash
    }
    let cache_key = `${layer}:${keyframe_year}:${country}:${countries_str}:${geom_key}:${raw_x ?? 'all'}:${raw_y ?? 'all'}:${opt_info.rasterConfigSig}`

    try {
      let current_source_mtime = await getLayerYearSourceMtimeAsync(layer, keyframe_year, force_refresh)
      if (abort_controller.signal.aborted || res.writableEnded)
        return

      if (!force_refresh && breakdown_cache.has(cache_key)) {
        let cached = breakdown_cache.get(cache_key)!
        if (current_source_mtime > 0 && current_source_mtime > cached.mtime) {
          breakdown_cache.delete(cache_key)
        } else {
          //Touch LRU
          breakdown_cache.delete(cache_key)
          breakdown_cache.set(cache_key, cached)

          let etag = cached.etag || `"${cache_key}-${cached.mtime}"`
          if (req.headers['if-none-match'] === etag) {
            res.statusCode = 304
            res.end()
            return
          }

          res.statusCode = 200
          res.setHeader('Content-Type', 'application/json')
          res.setHeader('ETag', etag)
          res.setHeader('Cache-Control', 'private, max-age=60')
          res.end(cached.payload_json || JSON.stringify(cached.payload))
          return
        }
      }

      let result: any
      if (is_demo) {
        let demo_res = await calculateDemographicPyramidAsync({
          country: country || 'Global',
          force_refresh,
          geom_hash: (geometry || param_geom_hash) ? geom_key : undefined,
          geometry,
          signal: abort_controller.signal,
          year: keyframe_year,
        })
        if (abort_controller.signal.aborted || res.writableEnded)
          return

        result = {
          country: demo_res.country,
          dependencyRatio: demo_res.dependencyRatio,
          female: demo_res.female,
          lastModified: demo_res.lastModified,
          layer,
          male: demo_res.male,
          oldAgeDependencyRatio: demo_res.oldAgeDependencyRatio !== undefined ? demo_res.oldAgeDependencyRatio : demo_res.dependencyRatio,
          sexRatio: demo_res.sexRatio,
          totalFemale: demo_res.totalFemale,
          totalMale: demo_res.totalMale,
          x: raw_x,
          y: raw_y,
          year: keyframe_year,
        }
      } else {
        let target_countries: string[] = []
        if (countries_raw.length > 0) {
          target_countries = countries_raw.filter((arg0_c) => arg0_c && arg0_c.toLowerCase() !== 'global')
        } else if (country && country.toLowerCase() !== 'global') {
          target_countries = [country]
        }

        let sector_res = await calculateSectorBreakdownAsync({
          countries: target_countries,
          force_refresh,
          geom_hashes: per_entity_hashes,
          geometries,
          signal: abort_controller.signal,
          year: keyframe_year,
        })
        if (abort_controller.signal.aborted || res.writableEnded)
          return

        result = {
          by_country: sector_res.byCountry,
          global: sector_res.global,
          lastModified: sector_res.lastModified,
          layer,
          sectors: sector_res.global,
          x: raw_x,
          y: raw_y,
          year: keyframe_year,
        }
      }

      let etag = `"${cache_key}-${current_source_mtime}"`
      let payload_json = JSON.stringify(result)
      let payload_bytes = Buffer.byteLength(payload_json, 'utf-8')
      let existing_bk = breakdown_cache.get(cache_key)
      if (existing_bk) {
        breakdown_cache_bytes = Math.max(0, breakdown_cache_bytes - Buffer.byteLength(existing_bk.payload_json || '', 'utf-8'))
        breakdown_cache.delete(cache_key)
      }
      for (; breakdown_cache.size >= scaling.max_response_cache_entries || (breakdown_cache_bytes + payload_bytes) > MAX_BREAKDOWN_CACHE_BYTES; ) {
        let oldest_bk = breakdown_cache.keys().next().value
        if (oldest_bk !== undefined) {
          let old_entry = breakdown_cache.get(oldest_bk)
          breakdown_cache_bytes = Math.max(0, breakdown_cache_bytes - Buffer.byteLength(old_entry?.payload_json || '', 'utf-8'))
          breakdown_cache.delete(oldest_bk)
        } else {
          break
        }
      }
      if (payload_bytes <= MAX_BREAKDOWN_CACHE_BYTES) {
        breakdown_cache.set(cache_key, { etag, mtime: current_source_mtime, payload: undefined, payload_json })
        breakdown_cache_bytes += payload_bytes
      }

      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('ETag', etag)
      res.setHeader('Cache-Control', 'private, max-age=60')
      res.end(payload_json)
    } catch (arg0_err: any) {
      if (abort_controller.signal.aborted || res.writableEnded || res.destroyed || arg0_err?.name === 'AbortError' || arg0_err?.message === 'AbortError')
        return
      console.error('[ApiMiddleware] Breakdown calculation failed:', arg0_err)
      safeSendJsonError(res, 500, { error: 'Internal server error calculating breakdown' })
    }
  }

  if (req.method === 'POST') {
    readRequestBodyWithLimit(req, res, MAX_BREAKDOWN_BODY_BYTES, (arg0_body_buf) => {
      let body_data: any = {}
      try {
        let body_str = arg0_body_buf.toString('utf-8').trim()
        if (body_str)
          body_data = JSON.parse(body_str)
      } catch (arg0_err) {
        console.warn('[ApiMiddleware] Failed to parse JSON body for breakdown:', arg0_err)
        safeSendJsonError(res, 400, { error: 'Malformed JSON body' })
        return
      }
      void process_breakdown(body_data)
    })
  } else {
    let raw_ghs = typeof query.geomHashes === 'string' && query.geomHashes.length > 0
      ? query.geomHashes.split(',').map((arg0_h) => arg0_h.trim()).filter(Boolean)
      : undefined
    let parsed_yr = parseInt(query.year as string, 10)
    void process_breakdown({
      countries: (query.countries as string) || '',
      country: (query.country as string) || '',
      forceRefresh: query.forceRefresh === '1',
      geomHash: (query.geomHash as string) || '',
      geomHashes: raw_ghs,
      layer: (query.layer as string) || 'age_sex',
      x: query.x !== undefined ? parseInt(query.x as string, 10) : undefined,
      y: query.y !== undefined ? parseInt(query.y as string, 10) : undefined,
      year: Number.isFinite(parsed_yr) ? parsed_yr : 1950,
    })
  }

  //Return statement
  return
}
