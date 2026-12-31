/**
 * HTTP route handlers for OpenGraph dynamic preview images (`/og/<hash>.jpg`,
 * legacy `/api/og/preview/<hash>.jpg`), cache pre-warming (`/api/og/prewarm`),
 * and live embed diagnostics (`/api/og/inspect`).
 *
 * @module core/server/routes/og_routes
 */

import type { IncomingMessage, ServerResponse } from 'http'
import type { ParsedUrlQuery } from 'querystring'
import { extractHashFromPathname, formatHashUrlPath } from '../../framework/utils/url_state.ts'
import { safeSendJsonError } from '../http_stream_utils.ts'
import type { ParsedDataLayer } from '../layer_parser.ts'
import { buildOgMetaForUrl, loadOgConfig, renderBotOgHtml } from '../og_meta_service.ts'
import {
  getCachedOgPreviewHead,
  getOrCaptureOgPreviewAsync,
  prewarmOgPreview,
  registerOgPreviewTarget,
} from '../og_preview_service.ts'
import { resolveShortUrlMapping } from '../url_hash_store.ts'
import { loadUrlRoutingConfig } from '../url_routing_server.ts'

export interface OgRouteContext {
  config_dir: string
  get_local_origin: () => string
  is_public?: boolean
  layers?: Record<string, ParsedDataLayer>
  pathname: string
  query: ParsedUrlQuery
  req: IncomingMessage
  res: ServerResponse
  root_dir: string
}

let HASH_IMAGE_ROUTE_REGEX = /^\/(?:api\/)?og\/(?:preview\/)?([a-f0-9]{8,32})\.jpg$/i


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
 * Extracts a compact, safe User-Agent snippet for server `[OG]` telemetry logs.
 *
 * @param {IncomingMessage} arg0_req
 *
 * @returns {string}
 */
function shortUserAgent (arg0_req: IncomingMessage): string {
  //Convert from parameters
  let ua = String(arg0_req.headers['user-agent'] || 'unknown').replace(/[\r\n]+/g, ' ').trim()

  //Return statement
  return ua.length > 64 ? `${ua.slice(0, 61)}...` : ua
}


/**
 * Resolves a raw target URL (supporting both semantic `/@...` and short hash `/v/<hash>` paths)
 * into a semantic target path and optional public path override for OG metadata building.
 *
 * @param {string} arg0_raw_url
 * @param {string} arg1_root_dir
 * @param {string} arg2_config_dir
 *
 * @returns {{ publicPathOverride?: string; targetUrl: string }}
 */
function resolveOgInspectTarget (
  arg0_raw_url: string,
  arg1_root_dir: string,
  arg2_config_dir: string
): { publicPathOverride?: string; targetUrl: string } {
  //Convert from parameters
  let config_dir = arg2_config_dir
  let raw_url = String(arg0_raw_url || '/').trim() || '/'
  let root_dir = arg1_root_dir

  //Declare local instance variables
  let parsed: URL
  try {
    parsed = new URL(raw_url, 'http://localhost')
  } catch {
    return { targetUrl: '/' }
  }
  let routing_cfg = loadUrlRoutingConfig(config_dir)
  let hash_token = extractHashFromPathname(parsed.pathname, routing_cfg.hash_prefix)

  //Guard clauses
  if (!hash_token)
    return { targetUrl: raw_url }

  //Function body
  let rec = resolveShortUrlMapping(root_dir, config_dir, hash_token, { promote_on_hit: false })
  if (!rec)
    return { targetUrl: '/' }

  //Return statement
  return {
    publicPathOverride: formatHashUrlPath(hash_token, routing_cfg.hash_prefix),
    targetUrl: rec.semantic_path,
  }
}


/**
 * Handles `/og/<hash>.jpg`, `/api/og/preview/<hash>.jpg`, `/api/og/prewarm`, and `/api/og/inspect`.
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
  let layers = context.layers || {}
  let local_origin = context.get_local_origin()
  let og_cfg = loadOgConfig(config_dir)
  let pathname = context.pathname
  let query = context.query
  let req = context.req
  let res = context.res
  let root_dir = context.root_dir
  let start_ms = Date.now()
  let target_raw = firstQueryString(query.target)

  //Function body
  //Route 1: GET /api/og/inspect?url=... (live OG metadata & cache diagnostics)
  if (pathname === '/og/inspect' || pathname === '/api/og/inspect') {
    let inspect_url = firstQueryString(query.url) || target_raw || '/'
    let resolved_inspect = resolveOgInspectTarget(inspect_url, root_dir, config_dir)
    let og_result = buildOgMetaForUrl(
      resolved_inspect.targetUrl,
      layers,
      config_dir,
      req,
      undefined,
      resolved_inspect.publicPathOverride ? { publicPathOverride: resolved_inspect.publicPathOverride } : undefined
    )
    let bot_html = renderBotOgHtml(og_result.meta)
    let cached_head = og_result.meta.preview_hash
      ? getCachedOgPreviewHead(root_dir, config_dir, og_result.meta.preview_hash)
      : null

    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify({
      bot_html_bytes: Buffer.byteLength(bot_html, 'utf-8'),
      cache_hit: Boolean(cached_head),
      cached_bytes: cached_head ? cached_head.content_length : 0,
      canonical_path: og_result.meta.canonical_path,
      meta: og_result.meta,
      parsed: og_result.parsed,
    }, null, 2))
    return
  }

  //Route 2: GET / POST /api/og/prewarm?target=...
  if (pathname === '/og/prewarm' || pathname === '/api/og/prewarm') {
    let hash = ''
    let image_url = ''
    if (target_raw) {
      let resolved_prewarm = resolveOgInspectTarget(target_raw, root_dir, config_dir)
      let og_result = buildOgMetaForUrl(
        resolved_prewarm.targetUrl,
        layers,
        config_dir,
        req,
        undefined,
        resolved_prewarm.publicPathOverride ? { publicPathOverride: resolved_prewarm.publicPathOverride } : undefined
      )
      hash = og_result.meta.preview_hash
      image_url = og_result.meta.image_url
      if (hash && og_result.meta.is_dynamic) {
        registerOgPreviewTarget(
          root_dir,
          config_dir,
          hash,
          og_result.meta.canonical_path,
          Boolean(og_result.parsed.isNow)
        )
      }
      prewarmOgPreview({
        config_dir: config_dir,
        local_origin: local_origin,
        preview_hash: hash || undefined,
        root_dir: root_dir,
        target_path: og_result.meta.canonical_path || resolved_prewarm.targetUrl,
      })
    }
    res.statusCode = 202
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify({ hash, image_url, queued: Boolean(target_raw) }))
    return
  }

  //Route 3: GET / HEAD /og/<hash>.jpg, /api/og/preview/<hash>.jpg, or /api/og/preview.jpg
  let hash_match = pathname.match(HASH_IMAGE_ROUTE_REGEX)
  let is_legacy_flat = pathname === '/og/preview.jpg' || pathname === '/api/og/preview.jpg'
  if (hash_match || is_legacy_flat) {
    let requested_hash = hash_match ? hash_match[1].toLowerCase() : ''

    if (req.method === 'HEAD') {
      let head_info = requested_hash
        ? getCachedOgPreviewHead(root_dir, config_dir, requested_hash)
        : null

      if (head_info) {
        res.statusCode = 200
        res.setHeader('Content-Type', 'image/jpeg')
        res.setHeader('Content-Length', String(head_info.content_length))
        res.setHeader('ETag', head_info.etag)
        res.setHeader('Cache-Control', 'public, max-age=86400')
        res.setHeader('X-Dataview-OG-Cache', 'HIT')
        res.end()
        return
      }

      prewarmOgPreview({
        config_dir: config_dir,
        local_origin: local_origin,
        preview_hash: requested_hash || undefined,
        root_dir: root_dir,
        target_path: target_raw || undefined,
      })
      res.statusCode = 200
      res.setHeader('Content-Type', 'image/jpeg')
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Dataview-OG-Cache', 'MISS')
      res.end()
      return
    }

    let disable_budget = !context.is_public && firstQueryString(query.nobudget) === '1'
    let sync_budget = disable_budget ? 0 : Math.max(1000, og_cfg.capture_sync_budget_ms || 3200)

    void getOrCaptureOgPreviewAsync({
      config_dir: config_dir,
      local_origin: local_origin,
      preview_hash: requested_hash || undefined,
      root_dir: root_dir,
      sync_budget_ms: sync_budget,
      target_path: target_raw || undefined,
    })
      .then((arg0_result) => {
        if (res.writableEnded)
          return

        let elapsed_ms = Date.now() - start_ms
        let cache_label = arg0_result.cache_hit ? 'HIT' : (arg0_result.is_fallback ? 'FALLBACK' : 'MISS')

        if (!arg0_result.buffer || arg0_result.buffer.length === 0) {
          console.warn(`[OG] img hash=${arg0_result.hash || requested_hash} status=503 cache=EMPTY ms=${elapsed_ms} ua="${shortUserAgent(req)}"`)
          res.statusCode = 503
          res.setHeader('Content-Type', 'text/plain')
          res.end('Preview image unavailable')
          return
        }

        console.log(`[OG] img hash=${arg0_result.hash || requested_hash} status=200 cache=${cache_label} ms=${elapsed_ms} bytes=${arg0_result.buffer.length} ua="${shortUserAgent(req)}"`)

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
        res.setHeader('X-Dataview-OG-Cache', cache_label)
        res.end(arg0_result.buffer)
      })
      .catch((arg0_err) => {
        console.error('[OgRoutes] Unexpected error serving OG preview:', arg0_err)
        safeSendJsonError(res, 500, { error: 'Internal preview error' })
      })
    return
  }

  res.statusCode = 404
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ error: 'Unknown OG route' }))
}
