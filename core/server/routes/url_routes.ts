/**
 * HTTP route handlers for Dataview's dual-routing URL hash architecture:
 * - `POST /api/url/register` (validates & registers a semantic path -> `/v/<hash>`)
 * - `GET /api/url/resolve/<hash>` (resolves a short hash -> canonical semantic path)
 *
 * @module core/server/routes/url_routes
 */

import type { IncomingMessage, ServerResponse } from 'http'
import {
  HASH_TOKEN_REGEX,
  parseUrlState,
  sanitiseSemanticPath,
} from '../../framework/utils/url_state.ts'
import { safeSendJsonError } from '../http_stream_utils.ts'
import { ensureServerUrlIdRegistryLoaded } from '../url_ids_server.ts'
import { registerShortUrlMapping, resolveShortUrlMapping } from '../url_hash_store.ts'
import { loadUrlRoutingConfig } from '../url_routing_server.ts'

export interface UrlRouteContext {
  config_dir: string
  pathname: string
  req: IncomingMessage
  res: ServerResponse
  root_dir: string
}

let MAX_RATE_BUCKETS = 4096
let MAX_REGISTER_BODY_BYTES = 8192
let RATE_LIMIT_PRUNE_INTERVAL_MS = 10000
let RATE_LIMIT_WINDOW_MS = 60000
let RESOLVE_ROUTE_REGEX = /^\/(?:api\/)?url\/resolve\/([A-Za-z0-9]{8,24})\/?$/

let ip_rate_buckets = new Map<string, number[]>()
let last_rate_prune_ms = 0


/**
 * Checks and records a sliding-window per-IP request budget for `POST /api/url/register`.
 *
 * @param {IncomingMessage} arg0_req
 * @param {number} arg1_max_per_minute
 *
 * @returns {boolean}
 */
function checkRegisterRateLimit (arg0_req: IncomingMessage, arg1_max_per_minute: number): boolean {
  //Convert from parameters
  let max_per_minute = Math.max(10, Math.trunc(arg1_max_per_minute))
  let req = arg0_req

  //Declare local instance variables
  let cf_ip = req.headers['cf-connecting-ip']
  let fwd_ip = req.headers['x-forwarded-for']
  let ip_raw = (typeof cf_ip === 'string' && cf_ip.trim())
    ? cf_ip.trim()
    : (typeof fwd_ip === 'string' && fwd_ip.trim())
      ? fwd_ip.split(',')[0].trim()
      : (req.socket?.remoteAddress || 'unknown')
  let now_ms = Date.now()
  let cutoff_ms = now_ms - RATE_LIMIT_WINDOW_MS

  //Function body
  let bucket = ip_rate_buckets.get(ip_raw) || []
  let active = bucket.filter((arg0_ts) => arg0_ts > cutoff_ms)
  if (active.length >= max_per_minute) {
    ip_rate_buckets.set(ip_raw, active)
    return false
  }

  active.push(now_ms)
  ip_rate_buckets.delete(ip_raw)
  ip_rate_buckets.set(ip_raw, active)

  if (ip_rate_buckets.size > MAX_RATE_BUCKETS) {
    if ((now_ms - last_rate_prune_ms) >= RATE_LIMIT_PRUNE_INTERVAL_MS) {
      last_rate_prune_ms = now_ms
      ip_rate_buckets.forEach((arg0_vals, arg1_key) => {
        let pruned = arg0_vals.filter((arg0_ts) => arg0_ts > cutoff_ms)
        if (pruned.length === 0)
          ip_rate_buckets.delete(arg1_key)
        else
          ip_rate_buckets.set(arg1_key, pruned)
      })
    }
    for (; ip_rate_buckets.size > MAX_RATE_BUCKETS; ) {
      let oldest_ip = ip_rate_buckets.keys().next().value
      if (oldest_ip !== undefined)
        ip_rate_buckets.delete(oldest_ip)
      else
        break
    }
  }

  //Return statement
  return true
}


/**
 * Resolves the public origin for returning full public hash URLs, honouring reverse-proxy headers.
 *
 * @param {IncomingMessage} arg0_req
 * @param {string} arg1_fallback_origin
 *
 * @returns {string}
 */
function resolveRequestOrigin (arg0_req: IncomingMessage, arg1_fallback_origin: string): string {
  //Convert from parameters
  let fallback = String(arg1_fallback_origin || 'https://dataview.confoederatio.org').replace(/\/+$/, '')
  let req = arg0_req

  //Declare local instance variables
  let host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim()
  let proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()

  //Guard clauses
  if (!host)
    return fallback

  //Function body
  let is_local = /^(localhost|127\.0\.0\.1|\[::1\]|192\.168\.|10\.)/i.test(host)
  let scheme = (proto === 'http' || proto === 'https') ? proto : (is_local ? 'http' : 'https')

  //Return statement
  return `${scheme}://${host}`
}


/**
 * Handles `/api/url/register` and `/api/url/resolve/<hash>`.
 *
 * @param {UrlRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleUrlRoute (arg0_context: UrlRouteContext): void {
  //Convert from parameters
  let context = arg0_context

  //Declare local instance variables
  let config_dir = context.config_dir
  let pathname = context.pathname
  let req = context.req
  let res = context.res
  let root_dir = context.root_dir
  let routing_cfg = loadUrlRoutingConfig(config_dir)

  //Function body
  //Route 1: GET /api/url/resolve/<hash>
  let resolve_match = pathname.match(RESOLVE_ROUTE_REGEX)
  if (resolve_match && (req.method === 'GET' || req.method === 'HEAD')) {
    let hash = resolve_match[1]
    if (!HASH_TOKEN_REGEX.test(hash)) {
      res.statusCode = 400
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.end(JSON.stringify({ error: 'Invalid URL hash format' }))
      return
    }

    let rec: ReturnType<typeof resolveShortUrlMapping> = null
    try {
      rec = resolveShortUrlMapping(root_dir, config_dir, hash, { promote_on_hit: true })
    } catch (arg0_err) {
      console.error('[UrlRoutes] Failed resolving short URL hash:', arg0_err)
      safeSendJsonError(res, 500, { error: 'Failed resolving URL hash' })
      return
    }
    if (!rec) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.end(JSON.stringify({ error: 'Unknown URL hash' }))
      return
    }

    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'public, max-age=300')
    if (req.method === 'HEAD') {
      res.end()
    } else {
      res.end(JSON.stringify({
        hash: hash,
        path: rec.semantic_path,
        pinned: rec.pinned,
      }))
    }
    return
  }

  //Route 2: POST /api/url/register
  if ((pathname === '/url/register' || pathname === '/api/url/register') && req.method === 'POST') {
    if (!checkRegisterRateLimit(req, routing_cfg.rate_limit_max_per_minute)) {
      res.statusCode = 429
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.end(JSON.stringify({ error: 'Rate limit exceeded for URL registration' }))
      return
    }

    let body_chunks: Buffer[] = []
    let body_bytes = 0
    let aborted_too_large = false

    req.on('data', (arg0_chunk: Buffer) => {
      if (aborted_too_large)
        return
      body_bytes += arg0_chunk.length
      if (body_bytes > MAX_REGISTER_BODY_BYTES) {
        aborted_too_large = true
        res.statusCode = 413
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(JSON.stringify({ error: 'Registration payload too large' }))
        return
      }
      body_chunks.push(arg0_chunk)
    })

    req.once('error', (arg0_err) => {
      aborted_too_large = true
      body_chunks = []
      console.warn('[UrlRoutes] Request stream error on /api/url/register:', arg0_err)
      safeSendJsonError(res, 400, { error: 'Request stream interrupted' })
    })

    req.on('end', () => {
      if (aborted_too_large || res.writableEnded)
        return

      try {
        let raw_body = Buffer.concat(body_chunks).toString('utf-8').trim()
        if (!raw_body) {
          res.statusCode = 400
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.setHeader('Cache-Control', 'no-store')
          res.end(JSON.stringify({ error: 'Empty registration body' }))
          return
        }

        let payload = JSON.parse(raw_body)
        let raw_path = typeof payload?.path === 'string' ? payload.path : ''
        let pin = Boolean(payload?.pin)
        let sanitised = sanitiseSemanticPath(raw_path, routing_cfg.max_semantic_path_length)

        if (!sanitised) {
          res.statusCode = 400
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.setHeader('Cache-Control', 'no-store')
          res.end(JSON.stringify({ error: 'Invalid or unsupported semantic URL path' }))
          return
        }

        ensureServerUrlIdRegistryLoaded(config_dir)
        let parsed_url = new URL(sanitised, 'http://localhost')
        let parsed_state = parseUrlState(parsed_url.pathname, parsed_url.search)
        if (!parsed_state.hasAnyState || parsed_state.isHeadlessExport || parsed_state.isOgCapture) {
          res.statusCode = 400
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.setHeader('Cache-Control', 'no-store')
          res.end(JSON.stringify({ error: 'Semantic URL path contains no valid map state' }))
          return
        }

        let reg = registerShortUrlMapping(root_dir, config_dir, sanitised, { pin: pin })
        let origin = resolveRequestOrigin(req, routing_cfg.public_origin)

        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(JSON.stringify({
          created: reg.created,
          hash: reg.hash,
          path: reg.semantic_path,
          pinned: reg.pinned,
          public_path: reg.public_path,
          public_url: `${origin}${reg.public_path}`,
        }))
      } catch (arg0_err) {
        console.error('[UrlRoutes] Failed processing /api/url/register:', arg0_err)
        if (!res.writableEnded) {
          res.statusCode = 400
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.setHeader('Cache-Control', 'no-store')
          res.end(JSON.stringify({ error: 'Malformed JSON payload' }))
        }
      }
    })
    return
  }

  res.statusCode = 404
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify({ error: 'Unknown URL route' }))
}

