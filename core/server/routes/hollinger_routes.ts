import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import type { IncomingMessage, ServerResponse } from 'http'
import { FilepathDefines } from '../filepath_defines.ts'
import type { ParsedDataLayer } from '../layer_parser.ts'

let MAX_VECTOR_CACHE = 12
let vector_gz_cache = new Map<string, { gz: Buffer; mtime_ms: number }>()

export interface HollingerRouteContext {
  layers: Record<string, ParsedDataLayer>
  pathname: string
  query: any
  req: IncomingMessage
  res: ServerResponse
}

/**
 * Extracts a single string parameter from either URLSearchParams or ParsedUrlQuery.
 *
 * @param {any} arg0_query
 * @param {string} arg1_key
 *
 * @returns {string}
 */
function readQueryParam (arg0_query: any, arg1_key: string): string {
  if (!arg0_query)
    return ''
  if (typeof arg0_query.get === 'function')
    return String(arg0_query.get(arg1_key) ?? '')
  let v = arg0_query[arg1_key]
  if (Array.isArray(v))
    return String(v[0] ?? '')
  return v !== undefined && v !== null ? String(v) : ''
}

/**
 * Resolves the filesystem directory containing Hollinger vector GeoJSON keyframes.
 *
 * @param {Record<string, ParsedDataLayer>} arg0_layers
 *
 * @returns {string | null}
 */
function resolveHollingerVectorDir (arg0_layers: Record<string, ParsedDataLayer>): string | null {
  let layers = arg0_layers || {}
  let defines = FilepathDefines.get()
  let land_layer = layers.land_surface
  let raw_dir = defines.root_folders.hollinger_vector

  if (raw_dir && fs.existsSync(raw_dir))
    return raw_dir

  if (land_layer && land_layer.vector_filepath_template) {
    let dir_name = path.dirname(land_layer.vector_filepath_template)
    if (fs.existsSync(dir_name))
      return dir_name
  }

  let raster_dir = defines.root_folders.hollinger_landarea
  if (raster_dir) {
    let sibling = path.resolve(raster_dir, '../4.vectors')
    if (fs.existsSync(sibling))
      return sibling
  }

  return null
}

/**
 * Finds the nearest available integer year in a sorted array of keyframe years.
 *
 * @param {number[]} arg0_years
 * @param {number} arg1_target
 *
 * @returns {number | null}
 */
function findNearestYear (arg0_years: number[], arg1_target: number): number | null {
  if (!arg0_years || arg0_years.length === 0)
    return null
  let best = arg0_years[0]
  let best_diff = Math.abs(arg1_target - best)
  for (let i = 1; i < arg0_years.length; i++) {
    let diff = Math.abs(arg1_target - arg0_years[i])
    if (diff < best_diff) {
      best_diff = diff
      best = arg0_years[i]
    }
  }
  return best
}

/**
 * Handles Hollinger API and vector asset endpoints.
 *
 * @param {HollingerRouteContext} arg0_ctx
 */
export function handleHollingerRoute (arg0_ctx: HollingerRouteContext): void {
  let { layers, pathname, query, req, res } = arg0_ctx
  let vector_dir = resolveHollingerVectorDir(layers)

  if (!vector_dir) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Hollinger vector directory not configured or missing.' }))
    return
  }

  if (pathname === '/api/hollinger/land_surface_vector') {
    let requested_year = parseInt(readQueryParam(query, 'year') || '1950', 10)
    if (!Number.isFinite(requested_year))
      requested_year = 1950

    let manifest_path = path.join(vector_dir, 'manifest.json')
    let available_years: number[] = []
    let snap_year = requested_year

    if (fs.existsSync(manifest_path)) {
      try {
        let manifest = JSON.parse(fs.readFileSync(manifest_path, 'utf8'))
        if (Array.isArray(manifest.years))
          available_years = manifest.years.map((arg0_y: any) => Number(arg0_y)).filter((arg0_y: number) => Number.isFinite(arg0_y))
      } catch (e) {
        console.warn('[Hollinger] Failed to read vector manifest.json:', e)
      }
    }

    if (available_years.length > 0) {
      let nearest = findNearestYear(available_years, requested_year)
      if (nearest !== null)
        snap_year = nearest
    }

    let file_path = path.join(vector_dir, `land_surface_${snap_year}.geojson.gz`)
    if (!fs.existsSync(file_path)) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: `Vector GeoJSON not found for year ${snap_year}.` }))
      return
    }

    let cache_key = `land_surface_${snap_year}`
    let mtime_ms = fs.statSync(file_path).mtimeMs
    let cached = vector_gz_cache.get(cache_key)

    if (!cached || cached.mtime_ms !== mtime_ms) {
      let gz_buf = fs.readFileSync(file_path)
      cached = { gz: gz_buf, mtime_ms }
      vector_gz_cache.delete(cache_key)
      if (vector_gz_cache.size >= MAX_VECTOR_CACHE) {
        let oldest = vector_gz_cache.keys().next().value
        if (oldest)
          vector_gz_cache.delete(oldest)
      }
      vector_gz_cache.set(cache_key, cached)
    } else {
      vector_gz_cache.delete(cache_key)
      vector_gz_cache.set(cache_key, cached)
    }

    let accept_encoding = String(req.headers['accept-encoding'] || '')
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('X-Hollinger-Snap-Year', String(snap_year))
    if (accept_encoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip')
      res.setHeader('Vary', 'Accept-Encoding')
      res.end(cached.gz)
    } else {
      res.end(zlib.gunzipSync(cached.gz))
    }
    return
  }

  res.statusCode = 404
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ error: 'Unknown Hollinger route.' }))
}
