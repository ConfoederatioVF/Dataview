/**
 * Client-side short-hash cache, initial boot URL resolver, and `/api/url/*`
 * HTTP client for Confoederatio Dataview's dual-routing architecture.
 *
 * Strictly bypasses hash resolution whenever `export_mode=1` or `og_capture=1`
 * is present so server-side headless timelapses and OG screenshot captures boot
 * verbatim from their query parameters.
 *
 * @module core/framework/utils/url_hash_client
 */

import { URL_ROUTING_CONFIG } from '@framework/config/url_routing_client'
import {
  extractHashFromPathname,
  formatHashUrlPath,
  isShareableMapPathname,
} from './url_state.ts'
import {
  isHeadlessExportActiveInBrowser,
  isRenderDriverActiveInBrowser,
} from '../video_render/video_render_port_guard.ts'

export interface InitialClientUrlResolution {
  hash: string | null
  hashNotFound: boolean
  isFullShareUrl: boolean
  needsAsyncResolve: boolean
  pathname: string
  search: string
}

export interface RegisterShortUrlOptions {
  keepalive?: boolean
  pin?: boolean
  signal?: AbortSignal
}

export interface RegisterShortUrlResponse {
  created?: boolean
  hash: string
  ok: boolean
  path: string
  pinned: boolean
  public_path: string
  public_url: string
}

declare global {
  interface Window {
    __DATAVIEW_HASH_NOT_FOUND__?: boolean
    __DATAVIEW_RESOLVED_HASH__?: string
    __DATAVIEW_RESOLVED_URL__?: string
  }
}

let MAX_CLIENT_HASH_CACHE = 32
let SESSION_CACHE_KEY = 'dataview_url_hash_cache_v1'

let memory_hash_cache = new Map<string, string>()


/**
 * Stores a `hash -> semantic_path` mapping in both the in-memory LRU and `sessionStorage`
 * so rapid page reloads or Back/Forward navigation recover immediately.
 *
 * @param {string} arg0_hash
 * @param {string} arg1_semantic_path
 *
 * @returns {void}
 */
export function cacheClientHashMapping (arg0_hash: string, arg1_semantic_path: string): void {
  //Convert from parameters
  let hash = String(arg0_hash || '').trim()
  let semantic_path = String(arg1_semantic_path || '').trim()

  //Guard clauses
  if (!hash || !semantic_path || !semantic_path.startsWith('/'))
    return

  //Function body
  if (memory_hash_cache.has(hash))
    memory_hash_cache.delete(hash)
  for (; memory_hash_cache.size >= MAX_CLIENT_HASH_CACHE;) {
    let oldest = memory_hash_cache.keys().next().value
    if (oldest !== undefined)
      memory_hash_cache.delete(oldest)
    else
      break
  }
  memory_hash_cache.set(hash, semantic_path)

  if (typeof window === 'undefined')
    return

  try {
    let entries: Array<[string, string]> = []
    memory_hash_cache.forEach((arg0_p, arg1_h) => {
      entries.push([arg1_h, arg0_p])
    })
    let serialized = JSON.stringify(entries)
    if (window.sessionStorage)
      window.sessionStorage.setItem(SESSION_CACHE_KEY, serialized)
    if (window.localStorage)
      window.localStorage.setItem(SESSION_CACHE_KEY, serialized)
  } catch {}
}


/**
 * Looks up a cached semantic path by short hash from memory or `sessionStorage`.
 *
 * @param {string} arg0_hash
 *
 * @returns {string | null}
 */
export function lookupCachedSemanticPath (arg0_hash: string): string | null {
  //Convert from parameters
  let hash = String(arg0_hash || '').trim()

  //Guard clauses
  if (!hash)
    return null

  //Function body
  let mem_hit = memory_hash_cache.get(hash)
  if (mem_hit)
    return mem_hit

  if (typeof window === 'undefined')
    return null

  try {
    let storages: Array<Storage | undefined> = [window.sessionStorage, window.localStorage]
    for (let s_idx = 0; s_idx < storages.length; s_idx++) {
      let storage = storages[s_idx]
      if (!storage)
        continue
      let raw = storage.getItem(SESSION_CACHE_KEY)
      if (!raw)
        continue
      let parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        for (let i = 0; i < parsed.length; i++) {
          let pair = parsed[i]
          if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
            memory_hash_cache.set(pair[0], pair[1])
            if (pair[0] === hash)
              return pair[1]
          }
        }
      }
    }
  } catch {}

  //Return statement
  return null
}


/**
 * Fires a non-blocking OpenGraph preview pre-warm request for a shared URL path.
 *
 * @param {string} arg0_target_path
 *
 * @returns {void}
 */
export function prewarmOgForShareUrl (arg0_target_path: string): void {
  //Convert from parameters
  let target_path = String(arg0_target_path || '').trim()

  //Guard clauses
  if (typeof window === 'undefined' || !target_path)
    return

  //Function body
  try {
    void fetch(`/api/og/prewarm?target=${encodeURIComponent(target_path)}`, {
      keepalive: true,
      method: 'POST',
    }).catch(() => {})
  } catch {}
}


/**
 * Registers or pins a semantic path on the server via `POST /api/url/register`.
 *
 * @param {string} arg0_semantic_path
 * @param {RegisterShortUrlOptions} [arg1_options]
 *
 * @returns {Promise<RegisterShortUrlResponse | null>}
 */
export async function registerShortUrlAsync (
  arg0_semantic_path: string,
  arg1_options?: RegisterShortUrlOptions
): Promise<RegisterShortUrlResponse | null> {
  //Convert from parameters
  let options = (arg1_options) ? arg1_options : {}
  let semantic_path = String(arg0_semantic_path || '').trim()

  //Guard clauses
  if (typeof window === 'undefined' || !semantic_path)
    return null

  //Function body
  try {
    let resp = await fetch('/api/url/register', {
      body: JSON.stringify({
        path: semantic_path,
        pin: Boolean(options.pin),
      }),
      headers: { 'Content-Type': 'application/json' },
      keepalive: Boolean(options.keepalive),
      method: 'POST',
      signal: options.signal,
    })

    if (!resp.ok)
      return null

    let data = await resp.json()
    if (!data || typeof data.hash !== 'string' || typeof data.path !== 'string')
      return null

    cacheClientHashMapping(data.hash, data.path)

    //Return statement
    return {
      created: Boolean(data.created),
      hash: data.hash,
      ok: true,
      path: data.path,
      pinned: Boolean(data.pinned),
      public_path: typeof data.public_path === 'string'
        ? data.public_path
        : formatHashUrlPath(data.hash, URL_ROUTING_CONFIG.hash_prefix),
      public_url: typeof data.public_url === 'string'
        ? data.public_url
        : `${window.location.origin}${formatHashUrlPath(data.hash, URL_ROUTING_CONFIG.hash_prefix)}`,
    }
  } catch {
    return null
  }
}


/**
 * Resolves the initial browser URL synchronously at App mount:
 * 1. Always bypasses hash logic for headless timelapse exports (`export_mode=1`) and OG captures (`og_capture=1`).
 * 2. Consumes server-injected `window.__DATAVIEW_RESOLVED_URL__` for zero-flash `/v/<hash>` hydration.
 * 3. Falls back to `sessionStorage` cache for `/v/<hash>` reloads before flagging async server resolution.
 * 4. Passes through `/` and semantic `/@lat,lng,zoomz?...` URLs verbatim.
 *
 * @returns {InitialClientUrlResolution}
 */
export function resolveInitialClientUrl (): InitialClientUrlResolution {
  //Guard clauses
  if (typeof window === 'undefined') {
    return {
      hash: null,
      hashNotFound: false,
      isFullShareUrl: false,
      needsAsyncResolve: false,
      pathname: '/',
      search: '',
    }
  }

  //Declare local instance variables
  let raw_pathname = window.location.pathname || '/'
  let raw_search = window.location.search || ''
  let search_params = new URLSearchParams(raw_search)

  //Function body
  //1. Strict bypass for OG screenshot captures and port-gated headless video render pathways
  let is_video_render_bypass = isHeadlessExportActiveInBrowser(raw_search) || isRenderDriverActiveInBrowser(raw_search)
  if (is_video_render_bypass || search_params.get('og_capture') === '1') {
    return {
      hash: null,
      hashNotFound: false,
      isFullShareUrl: isShareableMapPathname(raw_pathname),
      needsAsyncResolve: false,
      pathname: raw_pathname,
      search: raw_search,
    }
  }

  //2. Server-injected resolved semantic URL for inbound `/v/<hash>` navigation
  let injected_url = (typeof window.__DATAVIEW_RESOLVED_URL__ === 'string' && window.__DATAVIEW_RESOLVED_URL__)
    ? window.__DATAVIEW_RESOLVED_URL__
    : ''
  let injected_hash = (typeof window.__DATAVIEW_RESOLVED_HASH__ === 'string' && window.__DATAVIEW_RESOLVED_HASH__)
    ? window.__DATAVIEW_RESOLVED_HASH__
    : extractHashFromPathname(raw_pathname, URL_ROUTING_CONFIG.hash_prefix)

  if (injected_url) {
    let split = splitRelativeUrl(injected_url)
    if (injected_hash)
      cacheClientHashMapping(injected_hash, injected_url)

    return {
      hash: injected_hash,
      hashNotFound: false,
      isFullShareUrl: true,
      needsAsyncResolve: false,
      pathname: split.pathname,
      search: split.search,
    }
  }

  //3. Hash pathname without server injection (e.g. instant reload race or missing hash)
  let route_hash = extractHashFromPathname(raw_pathname, URL_ROUTING_CONFIG.hash_prefix)
  if (route_hash) {
    let cached_semantic = lookupCachedSemanticPath(route_hash)
    if (cached_semantic) {
      let split = splitRelativeUrl(cached_semantic)
      return {
        hash: route_hash,
        hashNotFound: false,
        isFullShareUrl: true,
        needsAsyncResolve: false,
        pathname: split.pathname,
        search: split.search,
      }
    }

    if (window.__DATAVIEW_HASH_NOT_FOUND__) {
      return {
        hash: route_hash,
        hashNotFound: true,
        isFullShareUrl: false,
        needsAsyncResolve: false,
        pathname: '/',
        search: '',
      }
    }

    return {
      hash: route_hash,
      hashNotFound: false,
      isFullShareUrl: false,
      needsAsyncResolve: true,
      pathname: '/',
      search: '',
    }
  }

  //4. Direct root `/` or inbound semantic URL (`/@lat,lng,zoomz?...`)
  return {
    hash: null,
    hashNotFound: false,
    isFullShareUrl: isShareableMapPathname(raw_pathname),
    needsAsyncResolve: false,
    pathname: raw_pathname,
    search: raw_search,
  }
}


/**
 * Resolves a short Base62 hash asynchronously via `GET /api/url/resolve/<hash>`.
 *
 * @param {string} arg0_hash
 *
 * @returns {Promise<string | null>}
 */
export async function resolveShortUrlAsync (arg0_hash: string): Promise<string | null> {
  //Convert from parameters
  let hash = String(arg0_hash || '').trim()

  //Guard clauses
  if (typeof window === 'undefined' || !hash)
    return null

  //Function body
  try {
    let resp = await fetch(`/api/url/resolve/${encodeURIComponent(hash)}`, {
      method: 'GET',
    })
    if (!resp.ok)
      return null
    let data = await resp.json()
    if (data && typeof data.path === 'string' && data.path.startsWith('/')) {
      cacheClientHashMapping(hash, data.path)
      return data.path
    }
  } catch {}

  //Return statement
  return null
}


/**
 * Flushes a pending registration reliably during tab unload or hide via `navigator.sendBeacon`
 * (with `fetch(..., { keepalive: true })` fallback).
 *
 * @param {string} arg0_semantic_path
 * @param {boolean} [arg1_pin=false]
 *
 * @returns {void}
 */
export function sendBeaconRegisterShortUrl (
  arg0_semantic_path: string,
  arg1_pin: boolean = false
): void {
  //Convert from parameters
  let pin = Boolean(arg1_pin)
  let semantic_path = String(arg0_semantic_path || '').trim()

  //Guard clauses
  if (typeof window === 'undefined' || !semantic_path)
    return

  //Declare local instance variables
  let body_str = JSON.stringify({ path: semantic_path, pin: pin })

  //Function body
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      let blob = new Blob([body_str], { type: 'application/json' })
      if (navigator.sendBeacon('/api/url/register', blob))
        return
    }
  } catch {}

  try {
    void fetch('/api/url/register', {
      body: body_str,
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      method: 'POST',
    }).catch(() => {})
  } catch {}
}


/**
 * Splits a relative URL string into its `pathname` and `search` components.
 *
 * @param {string} arg0_relative_url
 *
 * @returns {{ pathname: string; search: string }}
 */
export function splitRelativeUrl (arg0_relative_url: string): { pathname: string; search: string } {
  //Convert from parameters
  let raw = String(arg0_relative_url || '/').trim() || '/'

  //Declare local instance variables
  let q_idx = raw.indexOf('?')

  //Return statement
  return {
    pathname: q_idx >= 0 ? (raw.slice(0, q_idx) || '/') : raw,
    search: q_idx >= 0 ? raw.slice(q_idx) : '',
  }
}

