import type { IncomingMessage, ServerResponse } from 'http'
import zlib from 'zlib'
import { safeSendJsonError } from '../http_stream_utils.ts'
import {
  getRsnaCatalog,
  getRsnaGeometriesGzip,
  getRsnaIndicatorSlice,
  getRsnaMasksForState,
  getRsnaTerritoriesList,
  getRsnaTerritoryBundle,
} from '../RsnaService.ts'

export interface RsnaRouteContext {
  pathname: string
  query: any
  req: IncomingMessage
  res: ServerResponse
}

/**
 * Extracts a single query parameter from URLSearchParams or ParsedUrlQuery.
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
 * Handles HTTP endpoints for the rSNA (rSNA_Eoscala) explorer.
 *
 * @param {RsnaRouteContext} arg0_ctx
 */
export function handleRsnaRoute (arg0_ctx: RsnaRouteContext): void {
  let { pathname, query, req, res } = arg0_ctx

  try {
  if (pathname === '/api/rsna/by-state') {
    let state_id = readQueryParam(query, 'state_id')
    if (!state_id) {
      res.statusCode = 400
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Missing state_id parameter.' }))
      return
    }
    let year_raw = readQueryParam(query, 'year')
    let year = year_raw ? parseInt(year_raw, 10) : NaN
    let result = getRsnaMasksForState(state_id, Number.isFinite(year) ? year : undefined)
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(result))
    return
  }

  if (pathname === '/api/rsna/catalog') {
    let cat = getRsnaCatalog()
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(cat))
    return
  }

  if (pathname === '/api/rsna/geometries') {
    let lod = readQueryParam(query, 'lod') || '1'
    let granularity = readQueryParam(query, 'granularity') || 'active'
    let bucket = readQueryParam(query, 'section') || undefined
    let indicator = readQueryParam(query, 'indicator') || undefined
    let source = readQueryParam(query, 'source') || 'harmonised'
    let year_raw = readQueryParam(query, 'year')
    let win_raw = readQueryParam(query, 'window')
    let year = year_raw ? parseInt(year_raw, 10) : NaN
    let win = win_raw ? parseInt(win_raw, 10) : 5
    let gz = getRsnaGeometriesGzip(lod, granularity, {
      bucket: bucket,
      indicator: indicator,
      source: source,
      window: Number.isFinite(win) ? win : 5,
      year: Number.isFinite(year) ? year : undefined,
    })
    if (!gz) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'rSNA geometries not yet built.' }))
      return
    }
    let accept_encoding = String(req.headers['accept-encoding'] || '')
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Vary', 'Accept-Encoding')
    if (accept_encoding.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip')
      res.setHeader('Content-Length', gz.length)
      res.end(gz)
    } else {
      let raw = zlib.gunzipSync(gz)
      res.setHeader('Content-Length', raw.length)
      res.end(raw)
    }
    return
  }

  if (pathname === '/api/rsna/slice') {
    let section = readQueryParam(query, 'section') || 'J_NATIONAL_ACCOUNTS'
    let indicator = readQueryParam(query, 'indicator') || 'gdp_fy2000'
    let year = parseInt(readQueryParam(query, 'year') || '1950', 10)
    let source = readQueryParam(query, 'source') || 'harmonised'
    let win = parseInt(readQueryParam(query, 'window') || '5', 10)
    let slice = getRsnaIndicatorSlice(section, indicator, Number.isFinite(year) ? year : 1950, source, Number.isFinite(win) ? win : 5)
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(slice))
    return
  }

  if (pathname === '/api/rsna/territories') {
    let list = getRsnaTerritoriesList()
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(list))
    return
  }

  if (pathname === '/api/rsna/territory') {
    let id = readQueryParam(query, 'id')
    if (!id) {
      res.statusCode = 400
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Missing id parameter.' }))
      return
    }
    let bundle = getRsnaTerritoryBundle(id)
    if (!bundle) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: `Territory not found: ${id}` }))
      return
    }
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(bundle))
    return
  }

  res.statusCode = 404
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ error: 'Unknown rSNA endpoint.' }))
  } catch (arg0_err) {
    console.error(`[RsnaRoutes] Failed handling ${pathname}:`, arg0_err)
    safeSendJsonError(res, 500, { error: 'Internal server error handling rSNA route.' })
  }
}
