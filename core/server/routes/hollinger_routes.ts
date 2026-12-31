import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import type { IncomingMessage, ServerResponse } from 'http'
import { FilepathDefines } from '../filepath_defines.ts'
import {
  getHollingerFrameBinaryPacket,
  getHollingerTimelineBinaryPacket,
} from '../hollinger_vector_store.ts'
import { safeSendJsonError } from '../http_stream_utils.ts'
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
 * Finds the nearest available integer year in a sorted array of keyframe years.
 *
 * @param {number[]} arg0_years
 * @param {number} arg1_target
 *
 * @returns {number | null}
 */
function findNearestYear (arg0_years: number[], arg1_target: number): number | null {
  //Convert from parameters
  let target = arg1_target
  let years = arg0_years

  //Guard clauses
  if (!years || years.length === 0)
    return null

  //Declare local instance variables
  let best = years[0]
  let best_diff = Math.abs(target - best)

  //Function body
  for (let i = 1; i < years.length; i++) {
    let diff = Math.abs(target - years[i])
    if (diff < best_diff) {
      best_diff = diff
      best = years[i]
    }
  }

  //Return statement
  return best
}


/**
 * Parses an optional `west,south,east,north` bounding box query string into a 4-tuple.
 *
 * @param {string} arg0_raw
 *
 * @returns {[number, number, number, number] | null}
 */
function parseBBoxParam (arg0_raw: string): [number, number, number, number] | null {
  //Convert from parameters
  let raw = (arg0_raw || '').trim()

  //Guard clauses
  if (!raw)
    return null

  //Declare local instance variables
  let parts = raw.split(',').map((arg0_s) => Number(arg0_s.trim()))

  //Guard clauses
  if (parts.length !== 4 || parts.some((arg0_n) => !Number.isFinite(arg0_n)))
    return null

  let west = Math.max(-180, Math.min(180, parts[0]))
  let south = Math.max(-90, Math.min(90, parts[1]))
  let east = Math.max(-180, Math.min(180, parts[2]))
  let north = Math.max(-90, Math.min(90, parts[3]))
  if (south >= north)
    return null

  //Return statement
  return [west, south, east, north]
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
  //Convert from parameters
  let key = arg1_key
  let query = arg0_query

  //Guard clauses
  if (!query)
    return ''

  //Function body
  if (typeof query.get === 'function')
    return String(query.get(key) ?? '')
  let v = query[key]
  if (Array.isArray(v))
    return String(v[0] ?? '')

  //Return statement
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
  //Convert from parameters
  let layers = arg0_layers || {}

  //Declare local instance variables
  let defines = FilepathDefines.get()
  let land_layer = layers.land_surface
  let raw_dir = defines.root_folders.hollinger_vector

  //Function body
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

  //Return statement
  return null
}


/**
 * Handles Hollinger API and vector asset endpoints (both binary DVHV/DVHT and legacy GeoJSON).
 *
 * @param {HollingerRouteContext} arg0_ctx
 *
 * @returns {void}
 */
export function handleHollingerRoute (arg0_ctx: HollingerRouteContext): void {
  //Convert from parameters
  let { layers, pathname, query, req, res } = arg0_ctx

  //Function body
  try {
  //Route 1: Zero-JSON pre-triangulated single-frame binary mesh (`DVHV1`)
  if (pathname === '/api/hollinger/land_surface_vector.bin') {
    let requested_year = parseInt(readQueryParam(query, 'year') || '1950', 10)
    if (!Number.isFinite(requested_year))
      requested_year = 1950
    let requested_lod = parseInt(readQueryParam(query, 'lod') || '0', 10)
    if (!Number.isFinite(requested_lod))
      requested_lod = 0
    let bbox = parseBBoxParam(readQueryParam(query, 'bbox'))
    let snap_mode: 'nearest' | 'floor' = readQueryParam(query, 'snap') === 'floor' ? 'floor' : 'nearest'

    let packet = getHollingerFrameBinaryPacket(requested_year, requested_lod, bbox, snap_mode)
    if (!packet) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Hollinger binary vector archive not compiled yet.' }))
      return
    }

    let accept_encoding = String(req.headers['accept-encoding'] || '')
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Cache-Control', 'public, max-age=300')
    res.setHeader('X-Hollinger-Format', 'dvhv-v1')
    res.setHeader('X-Hollinger-Lod', String(packet.lod_idx))
    res.setHeader('X-Hollinger-Snap-Year', String(packet.snap_year))
    if (accept_encoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip')
      res.setHeader('Content-Length', String(packet.gz.byteLength))
      res.setHeader('Vary', 'Accept-Encoding')
      res.end(packet.gz)
    } else {
      res.setHeader('Content-Length', String(packet.raw.byteLength))
      res.end(packet.raw)
    }
    return
  }

  //Route 2: Deduplicated multi-frame binary timeline pool (`DVHT1`) for zero-upload GPU playback
  if (pathname === '/api/hollinger/land_surface_timeline.bin') {
    let requested_year = parseInt(readQueryParam(query, 'year') || '1950', 10)
    if (!Number.isFinite(requested_year))
      requested_year = 1950
    let requested_lod = parseInt(readQueryParam(query, 'lod') || '0', 10)
    if (!Number.isFinite(requested_lod))
      requested_lod = 0
    let requested_window = parseInt(readQueryParam(query, 'window') || '80', 10)
    let bbox = parseBBoxParam(readQueryParam(query, 'bbox'))
    let snap_mode: 'nearest' | 'floor' = readQueryParam(query, 'snap') === 'floor' ? 'floor' : 'nearest'

    let packet = getHollingerTimelineBinaryPacket(
      requested_year,
      requested_lod,
      Number.isFinite(requested_window) ? requested_window : 80,
      bbox,
      snap_mode
    )
    if (!packet) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Hollinger binary timeline archive not compiled yet.' }))
      return
    }

    let accept_encoding = String(req.headers['accept-encoding'] || '')
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Cache-Control', 'public, max-age=300')
    res.setHeader('X-Hollinger-Format', 'dvht-v1')
    res.setHeader('X-Hollinger-Lod', String(packet.lod_idx))
    res.setHeader('X-Hollinger-Snap-Year', String(packet.snap_year))
    res.setHeader('X-Hollinger-Start-Year', String(packet.start_year ?? packet.snap_year))
    res.setHeader('X-Hollinger-End-Year', String(packet.end_year ?? packet.snap_year))
    res.setHeader('X-Hollinger-Frame-Count', String(packet.frame_count ?? 1))
    if (accept_encoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip')
      res.setHeader('Content-Length', String(packet.gz.byteLength))
      res.setHeader('Vary', 'Accept-Encoding')
      res.end(packet.gz)
    } else {
      res.setHeader('Content-Length', String(packet.raw.byteLength))
      res.end(packet.raw)
    }
    return
  }

  //Route 3: Legacy GeoJSON fallback endpoint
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
  } catch (arg0_err) {
    console.error(`[HollingerRoutes] Failed handling ${pathname}:`, arg0_err)
    safeSendJsonError(res, 500, { error: 'Internal server error handling Hollinger route.' })
  }
}
