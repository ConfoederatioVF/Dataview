/**
 * HTTP route handlers for OpenGraph dynamic preview images (`/api/og/preview/*.jpg`) and pre-warming (`/api/og/prewarm`).
 *
 * @module core/server/routes/og_routes
 */

import type { IncomingMessage, ServerResponse } from 'http'
import type { ParsedUrlQuery } from 'querystring'
import { getOrCaptureOgPreviewAsync, prewarmOgPreview } from '../og_preview_service.ts'

export interface OgRouteContext {
  config_dir: string
  get_local_origin: () => string
  pathname: string
  query: ParsedUrlQuery
  req: IncomingMessage
  res: ServerResponse
  root_dir: string
}


/**
 * Extracts a single string value from a `ParsedUrlQuery` field.
 *
 * @param {string | string[] | undefined} arg0_val
 *
 * @returns {string}
 */
function firstQueryString (arg0_val: string | string[] | undefined): string {
  //Convert from parameters
  let val = arg0_val

  //Return statement
  if (Array.isArray(val))
    return val[0] || ''
  return typeof val === 'string' ? val : ''
}


/**
 * Handles `/api/og/preview.jpg`, `/api/og/preview/<hash>.jpg`, and `/api/og/prewarm`.
 *
 * @param {OgRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleOgRoute (arg0_context: OgRouteContext): void {
  //Convert from parameters
  let context = arg0_context

  //Declare local instance variables
  let config_dir = context.config_dir
  let local_origin = context.get_local_origin()
  let pathname = context.pathname
  let query = context.query
  let req = context.req
  let res = context.res
  let root_dir = context.root_dir
  let target_raw = firstQueryString(query.target)

  //Function body
  //Route 1: GET / POST /api/og/prewarm?target=...
  if (pathname === '/og/prewarm' || pathname === '/api/og/prewarm') {
    if (target_raw) {
      prewarmOgPreview({
        config_dir: config_dir,
        local_origin: local_origin,
        root_dir: root_dir,
        target_path: target_raw,
      })
    }
    res.statusCode = 202
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify({ queued: Boolean(target_raw) }))
    return
  }

  //Route 2: GET / HEAD /api/og/preview.jpg or /api/og/preview/<hash>.jpg
  if (
    pathname === '/og/preview.jpg' ||
    pathname === '/api/og/preview.jpg' ||
    /^\/(?:api\/)?og\/preview\/[a-f0-9]{8,32}\.jpg$/i.test(pathname)
  ) {
    let target_path = target_raw || '/'

    if (req.method === 'HEAD') {
      prewarmOgPreview({
        config_dir: config_dir,
        local_origin: local_origin,
        root_dir: root_dir,
        target_path: target_path,
      })
      res.statusCode = 200
      res.setHeader('Content-Type', 'image/jpeg')
      res.setHeader('Cache-Control', 'public, max-age=1800')
      res.end()
      return
    }

    void getOrCaptureOgPreviewAsync({
      config_dir: config_dir,
      local_origin: local_origin,
      root_dir: root_dir,
      target_path: target_path,
    })
      .then((arg0_result) => {
        if (res.writableEnded)
          return

        if (!arg0_result.buffer || arg0_result.buffer.length === 0) {
          res.statusCode = 503
          res.setHeader('Content-Type', 'text/plain')
          res.end('Preview image unavailable')
          return
        }

        let if_none_match = req.headers['if-none-match']
        if (!arg0_result.is_fallback && if_none_match && if_none_match === arg0_result.etag) {
          res.statusCode = 304
          res.setHeader('ETag', arg0_result.etag)
          res.end()
          return
        }

        let cache_header = arg0_result.is_fallback
          ? 'no-store'
          : (arg0_result.is_now ? 'public, max-age=1800' : 'public, max-age=86400')

        res.statusCode = 200
        res.setHeader('Content-Type', 'image/jpeg')
        res.setHeader('Content-Length', String(arg0_result.buffer.length))
        res.setHeader('Cache-Control', cache_header)
        res.setHeader('ETag', arg0_result.etag)
        res.setHeader('X-Dataview-OG-Cache', arg0_result.cache_hit ? 'HIT' : (arg0_result.is_fallback ? 'FALLBACK' : 'MISS'))
        res.end(arg0_result.buffer)
      })
      .catch((arg0_err) => {
        console.error('[OgRoutes] Unexpected error serving OG preview:', arg0_err)
        if (!res.writableEnded) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'text/plain')
          res.end('Internal preview error')
        }
      })
    return
  }

  res.statusCode = 404
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ error: 'Unknown OG route' }))
}
