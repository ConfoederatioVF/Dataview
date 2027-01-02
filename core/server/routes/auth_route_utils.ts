/**
 * Shared HTTP utilities, CSRF origin checks, cookie helpers, and per-IP sliding-window
 * rate limiters for Dataview `/api/auth/*` routes.
 *
 * @module core/server/routes/auth_route_utils
 */

import type { IncomingMessage, ServerResponse } from 'http'
import type { DatabaseSync } from 'node:sqlite'
import type { ServerAuthConfig } from '../auth_config_loader.ts'
import { buildSetCookieHeader, parseCookieHeader } from '../auth_crypto.ts'
import {
  deleteSessionByRawToken,
  ensureConfiguredOwnerRole,
  findSessionAndUser,
  touchAndRefreshSession,
  touchUserLastIp,
  type StoredSessionRecord,
  type StoredUserRecord,
} from '../auth_store.ts'

export interface AuthenticatedContext {
  raw_token: string
  session: StoredSessionRecord
  user: StoredUserRecord
}

export interface AuthRouteContext {
  config_dir: string
  is_public: boolean
  pathname: string
  query: Record<string, string | string[] | undefined>
  req: IncomingMessage
  res: ServerResponse
  root_dir: string
}

let MAX_AUTH_BODY_BYTES = 16384
let MAX_RATE_BUCKETS = 4096
let OAUTH_STATE_COOKIE_NAME = 'dataview_oauth_state'
let rate_buckets = new Map<string, number[]>()


/**
 * Appends a `Set-Cookie` header without clobbering previously appended cookies.
 *
 * @param {ServerResponse} arg0_res
 * @param {string} arg1_cookie_header
 *
 * @returns {void}
 */
export function appendSetCookie (arg0_res: ServerResponse, arg1_cookie_header: string): void {
  //Convert from parameters
  let cookie_header = arg1_cookie_header
  let res = arg0_res

  //Declare local instance variables
  let existing = res.getHeader('Set-Cookie')

  //Function body
  if (!existing) {
    res.setHeader('Set-Cookie', cookie_header)
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookie_header])
  } else {
    res.setHeader('Set-Cookie', [String(existing), cookie_header])
  }
}


/**
 * Resolves and validates the authenticated user session from the request's `Cookie` header,
 * refreshing the session expiry on a sliding window when nearing expiration.
 *
 * @param {IncomingMessage} arg0_req
 * @param {ServerResponse} arg1_res
 * @param {DatabaseSync} arg2_db
 * @param {ServerAuthConfig} arg3_cfg
 *
 * @returns {AuthenticatedContext | null}
 */
export function authenticateSessionFromReq (
  arg0_req: IncomingMessage,
  arg1_res: ServerResponse,
  arg2_db: DatabaseSync,
  arg3_cfg: ServerAuthConfig
): AuthenticatedContext | null {
  //Convert from parameters
  let cfg = arg3_cfg
  let db = arg2_db
  let req = arg0_req
  let res = arg1_res

  //Declare local instance variables
  let cookies = parseCookieHeader(req.headers.cookie)
  let raw_token = cookies[cfg.session_cookie_name]

  //Guard clauses
  if (!raw_token)
    return null

  //Function body
  let found = findSessionAndUser(db, cfg, raw_token)
  if (!found) {
    clearSessionCookie(req, res, cfg)
    return null
  }

  let effective_user = ensureConfiguredOwnerRole(db, cfg, found.user)
  if (effective_user.is_suspended) {
    deleteSessionByRawToken(db, cfg, raw_token)
    clearSessionCookie(req, res, cfg)
    return null
  }

  let client_ip = getClientIp(req)
  if (client_ip && client_ip !== effective_user.last_ip)
    touchUserLastIp(db, effective_user.id, client_ip)

  let refreshed = touchAndRefreshSession(db, cfg, found.session)
  if (refreshed.extended)
    setSessionCookie(req, res, cfg, raw_token)

  //Return statement
  return {
    raw_token: raw_token,
    session: {
      ...found.session,
      expires_at: refreshed.expires_at,
    },
    user: effective_user,
  }
}


/**
 * Checks and records a sliding-window per-IP request budget for a named auth action bucket.
 *
 * @param {IncomingMessage} arg0_req
 * @param {string} arg1_bucket_name
 * @param {number} arg2_max_requests
 * @param {number} arg3_window_ms
 *
 * @returns {boolean}
 */
export function checkAuthRateLimit (
  arg0_req: IncomingMessage,
  arg1_bucket_name: string,
  arg2_max_requests: number,
  arg3_window_ms: number
): boolean {
  //Convert from parameters
  let bucket_name = arg1_bucket_name
  let max_requests = Math.max(2, Math.trunc(arg2_max_requests))
  let req = arg0_req
  let window_ms = Math.max(5000, Math.trunc(arg3_window_ms))

  //Declare local instance variables
  let ip = getClientIp(req)
  let key = `${bucket_name}:${ip}`
  let now_ms = Date.now()
  let cutoff_ms = now_ms - window_ms
  let existing = rate_buckets.get(key) || []
  let active = existing.filter((arg0_ts) => arg0_ts > cutoff_ms)

  //Function body
  if (active.length >= max_requests) {
    rate_buckets.set(key, active)
    return false
  }

  active.push(now_ms)
  rate_buckets.delete(key)
  rate_buckets.set(key, active)

  if (rate_buckets.size > MAX_RATE_BUCKETS) {
    for (; rate_buckets.size > MAX_RATE_BUCKETS;) {
      let oldest = rate_buckets.keys().next().value
      if (oldest !== undefined)
        rate_buckets.delete(oldest)
      else
        break
    }
  }

  //Return statement
  return true
}


/**
 * Clears the short-lived Google OAuth CSRF state cookie.
 *
 * @param {IncomingMessage} arg0_req
 * @param {ServerResponse} arg1_res
 *
 * @returns {void}
 */
export function clearOAuthStateCookie (arg0_req: IncomingMessage, arg1_res: ServerResponse): void {
  //Convert from parameters
  let req = arg0_req
  let res = arg1_res

  //Function body
  appendSetCookie(
    res,
    buildSetCookieHeader(OAUTH_STATE_COOKIE_NAME, '', {
      http_only: true,
      max_age_sec: 0,
      path: '/',
      same_site: 'Lax',
      secure: isSecureRequest(req),
    })
  )
}


/**
 * Clears the persistent Dataview session cookie.
 *
 * @param {IncomingMessage} arg0_req
 * @param {ServerResponse} arg1_res
 * @param {ServerAuthConfig} arg2_cfg
 *
 * @returns {void}
 */
export function clearSessionCookie (
  arg0_req: IncomingMessage,
  arg1_res: ServerResponse,
  arg2_cfg: ServerAuthConfig
): void {
  //Convert from parameters
  let cfg = arg2_cfg
  let req = arg0_req
  let res = arg1_res

  //Function body
  appendSetCookie(
    res,
    buildSetCookieHeader(cfg.session_cookie_name, '', {
      http_only: true,
      max_age_sec: 0,
      path: '/',
      same_site: 'Lax',
      secure: isSecureRequest(req),
    })
  )
}


/**
 * Extracts the best-effort client IP address, respecting Cloudflare and reverse-proxy headers.
 *
 * @param {IncomingMessage} arg0_req
 *
 * @returns {string}
 */
export function getClientIp (arg0_req: IncomingMessage): string {
  //Convert from parameters
  let req = arg0_req

  //Declare local instance variables
  let cf_ip = req.headers['cf-connecting-ip']
  let fwd_ip = req.headers['x-forwarded-for']

  //Function body
  if (typeof cf_ip === 'string' && cf_ip.trim())
    return cf_ip.trim()
  if (typeof fwd_ip === 'string' && fwd_ip.trim())
    return fwd_ip.split(',')[0].trim()

  //Return statement
  return req.socket?.remoteAddress || 'unknown'
}


/**
 * Reads the short-lived Google OAuth CSRF state cookie value.
 *
 * @param {IncomingMessage} arg0_req
 *
 * @returns {string}
 */
export function getOAuthStateCookie (arg0_req: IncomingMessage): string {
  //Convert from parameters
  let req = arg0_req

  //Declare local instance variables
  let cookies = parseCookieHeader(req.headers.cookie)

  //Return statement
  return cookies[OAUTH_STATE_COOKIE_NAME] || ''
}


/**
 * Checks whether a request originated directly from the local loopback interface with
 * no reverse-proxy forwarding headers (used strictly to gate local dev verification previews).
 *
 * @param {IncomingMessage} arg0_req
 *
 * @returns {boolean}
 */
export function isDirectLoopbackRequest (arg0_req: IncomingMessage): boolean {
  //Convert from parameters
  let req = arg0_req

  //Guard clauses
  if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'])
    return false

  //Declare local instance variables
  let host = String(req.headers.host || '').split(':')[0].trim().toLowerCase()
  let remote = String(req.socket?.remoteAddress || '').trim()
  let is_loopback_ip = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
  let is_loopback_host = host === 'localhost' || host === '127.0.0.1' || host === '[::1]'

  //Return statement
  return is_loopback_ip && is_loopback_host
}


/**
 * Determines whether the incoming request arrived over HTTPS (directly or via reverse proxy).
 *
 * @param {IncomingMessage} arg0_req
 *
 * @returns {boolean}
 */
export function isSecureRequest (arg0_req: IncomingMessage): boolean {
  //Convert from parameters
  let req = arg0_req

  //Declare local instance variables
  let proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
  let tls_socket = Boolean((req.socket as any)?.encrypted)

  //Return statement
  return proto === 'https' || tls_socket
}


/**
 * Reads a bounded raw binary request body (strictly capped at `arg1_max_bytes`).
 *
 * @param {IncomingMessage} arg0_req
 * @param {number} arg1_max_bytes
 *
 * @returns {Promise<{ buffer?: Buffer; error?: string; ok: boolean; status?: number }>}
 */
export function readBinaryBodyAsync (
  arg0_req: IncomingMessage,
  arg1_max_bytes: number
): Promise<{ buffer?: Buffer; error?: string; ok: boolean; status?: number }> {
  //Convert from parameters
  let max_bytes = Math.max(1024, Math.trunc(arg1_max_bytes))
  let req = arg0_req

  //Guard clauses
  let declared_len = Number(req.headers['content-length'] || 0)
  if (Number.isFinite(declared_len) && declared_len > max_bytes) {
    return Promise.resolve({
      error: `Payload exceeds maximum size of ${Math.round(max_bytes/1024)} kB.`,
      ok: false,
      status: 413,
    })
  }

  //Return statement
  return new Promise((arg0_resolve) => {
    let chunks: Buffer[] = []
    let settled = false
    let total_bytes = 0

    let finish = (arg0_result: { buffer?: Buffer; error?: string; ok: boolean; status?: number }) => {
      if (settled)
        return
      settled = true
      arg0_resolve(arg0_result)
    }

    req.on('data', (arg0_chunk: Buffer) => {
      if (settled)
        return
      total_bytes += arg0_chunk.length
      if (total_bytes > max_bytes) {
        finish({
          error: `Payload exceeds maximum size of ${Math.round(max_bytes/1024)} kB.`,
          ok: false,
          status: 413,
        })
        return
      }
      chunks.push(arg0_chunk)
    })

    req.once('error', () => {
      finish({ error: 'Upload stream interrupted.', ok: false, status: 400 })
    })

    req.on('end', () => {
      if (settled)
        return
      finish({ buffer: Buffer.concat(chunks), ok: true })
    })
  })
}


/**
 * Reads and parses a bounded JSON request body (`<= 16 KiB`).
 *
 * @param {IncomingMessage} arg0_req
 *
 * @returns {Promise<{ error?: string; ok: boolean; payload?: Record<string, any>; status?: number }>}
 */
export function readJsonBodyAsync (
  arg0_req: IncomingMessage
): Promise<{ error?: string; ok: boolean; payload?: Record<string, any>; status?: number }> {
  //Convert from parameters
  let req = arg0_req

  //Return statement
  return new Promise((arg0_resolve) => {
    let chunks: Buffer[] = []
    let settled = false
    let total_bytes = 0

    let finish = (arg0_result: { error?: string; ok: boolean; payload?: Record<string, any>; status?: number }) => {
      if (settled)
        return
      settled = true
      arg0_resolve(arg0_result)
    }

    req.on('data', (arg0_chunk: Buffer) => {
      if (settled)
        return
      total_bytes += arg0_chunk.length
      if (total_bytes > MAX_AUTH_BODY_BYTES) {
        finish({ error: 'Request payload too large', ok: false, status: 413 })
        return
      }
      chunks.push(arg0_chunk)
    })

    req.once('error', () => {
      finish({ error: 'Request stream interrupted', ok: false, status: 400 })
    })

    req.on('end', () => {
      if (settled)
        return
      let raw = Buffer.concat(chunks).toString('utf-8').trim()
      if (!raw) {
        finish({ ok: true, payload: {} })
        return
      }
      try {
        let parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finish({ error: 'JSON object expected', ok: false, status: 400 })
          return
        }
        finish({ ok: true, payload: parsed })
      } catch {
        finish({ error: 'Malformed JSON payload', ok: false, status: 400 })
      }
    })
  })
}


/**
 * Resolves the external origin (`scheme://host`) for verification links and Google OAuth callbacks.
 *
 * @param {IncomingMessage} arg0_req
 * @param {string} arg1_fallback_origin
 *
 * @returns {string}
 */
export function resolveAuthRequestOrigin (arg0_req: IncomingMessage, arg1_fallback_origin: string): string {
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
 * Sends a non-cacheable JSON response for auth endpoints (explicitly bypassing Cloudflare CDN caching).
 *
 * @param {ServerResponse} arg0_res
 * @param {number} arg1_status
 * @param {Record<string, any>} arg2_payload
 *
 * @returns {void}
 */
export function sendAuthJson (
  arg0_res: ServerResponse,
  arg1_status: number,
  arg2_payload: Record<string, any>
): void {
  //Convert from parameters
  let payload = arg2_payload
  let res = arg0_res
  let status = arg1_status

  //Guard clauses
  if (res.writableEnded || res.destroyed)
    return

  //Declare local instance variables
  let body = JSON.stringify(payload)

  //Function body
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private')
  res.setHeader('CDN-Cache-Control', 'no-store')
  res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
  res.setHeader('Pragma', 'no-cache')
  res.setHeader('Content-Length', String(Buffer.byteLength(body, 'utf-8')))
  res.end(body)
}


/**
 * Sends a non-cacheable HTTP 302 redirect for OAuth flows.
 *
 * @param {ServerResponse} arg0_res
 * @param {string} arg1_location
 *
 * @returns {void}
 */
export function sendAuthRedirect (arg0_res: ServerResponse, arg1_location: string): void {
  //Convert from parameters
  let location = arg1_location
  let res = arg0_res

  //Guard clauses
  if (res.writableEnded || res.destroyed)
    return

  //Function body
  res.statusCode = 302
  res.setHeader('Cache-Control', 'no-store, private')
  res.setHeader('CDN-Cache-Control', 'no-store')
  res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
  res.setHeader('Location', location)
  res.end()
}


/**
 * Sets the short-lived Google OAuth CSRF state cookie (`10 min` TTL).
 *
 * @param {IncomingMessage} arg0_req
 * @param {ServerResponse} arg1_res
 * @param {string} arg2_state
 *
 * @returns {void}
 */
export function setOAuthStateCookie (
  arg0_req: IncomingMessage,
  arg1_res: ServerResponse,
  arg2_state: string
): void {
  //Convert from parameters
  let req = arg0_req
  let res = arg1_res
  let state = arg2_state

  //Function body
  appendSetCookie(
    res,
    buildSetCookieHeader(OAUTH_STATE_COOKIE_NAME, state, {
      http_only: true,
      max_age_sec: 600,
      path: '/',
      same_site: 'Lax',
      secure: isSecureRequest(req),
    })
  )
}


/**
 * Sets the persistent `HttpOnly` Dataview session cookie.
 *
 * @param {IncomingMessage} arg0_req
 * @param {ServerResponse} arg1_res
 * @param {ServerAuthConfig} arg2_cfg
 * @param {string} arg3_raw_token
 *
 * @returns {void}
 */
export function setSessionCookie (
  arg0_req: IncomingMessage,
  arg1_res: ServerResponse,
  arg2_cfg: ServerAuthConfig,
  arg3_raw_token: string
): void {
  //Convert from parameters
  let cfg = arg2_cfg
  let raw_token = arg3_raw_token
  let req = arg0_req
  let res = arg1_res

  //Function body
  appendSetCookie(
    res,
    buildSetCookieHeader(cfg.session_cookie_name, raw_token, {
      http_only: true,
      max_age_sec: cfg.session_ttl_days*86400,
      path: '/',
      same_site: 'Lax',
      secure: isSecureRequest(req),
    })
  )
}


/**
 * Verifies same-origin CSRF headers (`Origin` / `Referer`) on state-changing auth requests.
 *
 * @param {IncomingMessage} arg0_req
 * @param {ServerAuthConfig} arg1_cfg
 *
 * @returns {boolean}
 */
export function verifySameOriginCsrf (arg0_req: IncomingMessage, arg1_cfg: ServerAuthConfig): boolean {
  //Convert from parameters
  let cfg = arg1_cfg
  let req = arg0_req

  //Declare local instance variables
  let origin_header = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : ''
  let referer_header = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : ''

  //Guard clauses
  if (!origin_header && !referer_header)
    return true

  //Function body
  let expected_origin = resolveAuthRequestOrigin(req, cfg.public_origin)
  let expected_host = ''
  try {
    expected_host = new URL(expected_origin).host.toLowerCase()
  } catch {
    return false
  }

  let check_url = origin_header || referer_header
  try {
    let parsed_host = new URL(check_url).host.toLowerCase()
    return parsed_host === expected_host
  } catch {
    return false
  }
}
