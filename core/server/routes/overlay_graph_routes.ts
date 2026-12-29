/**
 * HTTP API route handler for prebaked Overlay Graph data and cache status endpoints.
 *
 * Routes:
 * - `GET /api/overlay-graph/data?borders=defacto|dejure&stadester=stadester_2.0`
 * - `GET /api/overlay-graph/pyramids?borders=defacto|dejure`
 * - `GET /api/overlay-graph/sectors?borders=defacto|dejure`
 * - `GET /api/overlay-graph/events`
 * - `GET /api/overlay-graph/statistical-regions?region=world|europe|...`
 * - `GET /api/overlay-graph/status`
 *
 * @module core/server/routes/overlay_graph_routes
 */

import type { IncomingMessage, ServerResponse } from 'http'
import type { ParsedUrlQuery } from 'querystring'
import { normaliseOverlayGraphRegionPreset } from '../../framework/geopng/types.ts'
import type { OverlayGraphCacheBorderMode } from '../overlay_graph_cache_types.ts'
import {
  getOverlayGraphCacheStatus,
  getOverlayGraphCombinedWireAsync,
  getOverlayGraphExtraWireAsync,
  type ServedOverlayGraphPayload,
} from '../overlay_graph_service.ts'
import { getOverlayGraphStatisticalRegionsWireAsync } from '../overlay_graph_statistical_regions.ts'

export interface OverlayGraphRouteContext {
  pathname: string
  query: ParsedUrlQuery
  req: IncomingMessage
  res: ServerResponse
}


/**
 * Handles `/overlay-graph/*` and `/api/overlay-graph/*` API requests.
 *
 * @param {OverlayGraphRouteContext} arg0_ctx
 *
 * @returns {void}
 */
export function handleOverlayGraphRoute (arg0_ctx: OverlayGraphRouteContext): void {
  //Convert from parameters
  let ctx = arg0_ctx
  let pathname = ctx.pathname
  let query = ctx.query
  let req = ctx.req
  let res = ctx.res

  let raw_region = Array.isArray(query.region) ? query.region[0] : query.region
  let region_preset = normaliseOverlayGraphRegionPreset(typeof raw_region === 'string' ? raw_region : 'world')

  //Function body
  if (pathname === '/overlay-graph/status' || pathname === '/api/overlay-graph/status') {
    let raw_stad = Array.isArray(query.stadester) ? query.stadester[0] : query.stadester
    let status = getOverlayGraphCacheStatus(typeof raw_stad === 'string' ? raw_stad : undefined, region_preset)
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'private, no-cache, must-revalidate')
    res.setHeader('CDN-Cache-Control', 'no-store')
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
    res.end(JSON.stringify(status))
    return
  }

  if (pathname === '/overlay-graph/data' || pathname === '/api/overlay-graph/data') {
    let raw_borders = Array.isArray(query.borders) ? query.borders[0] : query.borders
    let border_mode: OverlayGraphCacheBorderMode = String(raw_borders || '').toLowerCase() === 'dejure' ? 'dejure' : 'defacto'
    let raw_stad = Array.isArray(query.stadester) ? query.stadester[0] : query.stadester
    let stadester_ds = (typeof raw_stad === 'string' && /^[A-Za-z0-9_.-]+$/.test(raw_stad)) ? raw_stad : undefined

    void (async () => {
      try {
        let served = await getOverlayGraphCombinedWireAsync(border_mode, stadester_ds, region_preset)
        let if_none_match = req.headers['if-none-match']
        res.setHeader('Cache-Control', 'private, no-cache, must-revalidate')
        res.setHeader('CDN-Cache-Control', 'no-store')
        res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
        res.setHeader('ETag', served.etag)
        res.setHeader('Vary', 'Accept-Encoding')

        if (if_none_match && if_none_match === served.etag) {
          res.statusCode = 304
          res.end()
          return
        }

        let accept_enc = String(req.headers['accept-encoding'] || '')
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')

        if (accept_enc.includes('gzip')) {
          res.setHeader('Content-Encoding', 'gzip')
          res.setHeader('Content-Length', String(served.gzip_buf.length))
          res.end(served.gzip_buf)
        } else {
          res.setHeader('Content-Length', String(served.raw_buf.length))
          res.end(served.raw_buf)
        }
      } catch (arg0_err) {
        console.error('[OverlayGraphRoutes] Failed serving overlay graph data:', arg0_err)
        if (!res.writableEnded) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: 'Failed loading Overlay Graph prebaked cache.' }))
        }
      }
    })()
    return
  }

  if (
    pathname === '/overlay-graph/pyramids' ||
    pathname === '/api/overlay-graph/pyramids' ||
    pathname === '/overlay-graph/sectors' ||
    pathname === '/api/overlay-graph/sectors' ||
    pathname === '/overlay-graph/events' ||
    pathname === '/api/overlay-graph/events'
  ) {
    let kind: 'events' | 'pyramids' | 'sectors' = pathname.endsWith('/events')
      ? 'events'
      : (pathname.endsWith('/pyramids') ? 'pyramids' : 'sectors')
    let raw_borders = Array.isArray(query.borders) ? query.borders[0] : query.borders
    let border_mode: OverlayGraphCacheBorderMode = String(raw_borders || '').toLowerCase() === 'dejure' ? 'dejure' : 'defacto'

    void (async () => {
      try {
        let served = await getOverlayGraphExtraWireAsync(kind, border_mode, region_preset)
        sendServedWirePayload(req, res, served)
      } catch (arg0_err) {
        console.error(`[OverlayGraphRoutes] Failed serving overlay graph ${kind}:`, arg0_err)
        if (!res.writableEnded) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: `Failed loading Overlay Graph ${kind} cache.` }))
        }
      }
    })()
    return
  }

  if (pathname === '/overlay-graph/statistical-regions' || pathname === '/api/overlay-graph/statistical-regions') {
    void (async () => {
      try {
        let served = await getOverlayGraphStatisticalRegionsWireAsync(region_preset)
        sendServedWirePayload(req, res, served)
      } catch (arg0_err) {
        console.error('[OverlayGraphRoutes] Failed serving statistical regions:', arg0_err)
        if (!res.writableEnded) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: 'Failed building Graph Overlay statistical regions.' }))
        }
      }
    })()
    return
  }

  res.statusCode = 404
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify({ error: `Unknown Overlay Graph route: ${pathname}` }))
}


/**
 * Streams a pre-encoded wire payload with ETag/304 and gzip content negotiation.
 *
 * @param {IncomingMessage} arg0_req
 * @param {ServerResponse} arg1_res
 * @param {ServedOverlayGraphPayload} arg2_served
 *
 * @returns {void}
 */
function sendServedWirePayload (
  arg0_req: IncomingMessage,
  arg1_res: ServerResponse,
  arg2_served: ServedOverlayGraphPayload
): void {
  //Convert from parameters
  let req = arg0_req
  let res = arg1_res
  let served = arg2_served

  //Declare local instance variables
  let accept_enc = String(req.headers['accept-encoding'] || '')
  let if_none_match = req.headers['if-none-match']

  //Function body
  res.setHeader('Cache-Control', 'private, no-cache, must-revalidate')
  res.setHeader('CDN-Cache-Control', 'no-store')
  res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
  res.setHeader('ETag', served.etag)
  res.setHeader('Vary', 'Accept-Encoding')

  if (if_none_match && if_none_match === served.etag) {
    res.statusCode = 304
    res.end()
    return
  }

  res.statusCode = 200
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  if (accept_enc.includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip')
    res.setHeader('Content-Length', String(served.gzip_buf.length))
    res.end(served.gzip_buf)
  } else {
    res.setHeader('Content-Length', String(served.raw_buf.length))
    res.end(served.raw_buf)
  }
}
