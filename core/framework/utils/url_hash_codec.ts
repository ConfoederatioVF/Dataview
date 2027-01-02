/**
 * Isomorphic SHA-256 Base62 hash codec, display-URL budget guard, and semantic
 * path sanitiser for Confoederatio Dataview's dual-routing architecture.
 *
 * Contains zero DOM or Node.js `fs`/`crypto` dependencies so browsers (including
 * insecure LAN origins where `crypto.subtle` is absent) and Node.js middleware
 * compute bit-identical deterministic hashes synchronously.
 *
 * @module core/framework/utils/url_hash_codec
 */

import { CAMERA_PATH_REGEX } from './url_state_codec.ts'

export interface UrlRoutingConfig {
  hash_length: number
  hash_max_length: number
  hash_min_length: number
  hash_prefix: string
  hash_version: string
  max_display_url_length: number
  max_semantic_path_length: number
  public_origin: string
  rate_limit_max_per_minute: number
  register_debounce_ms: number
  store_dir: string
  store_disk_evict_target_ratio: number
  store_max_disk_bytes: number
  store_ram_ephemeral_max_entries: number
  store_ram_persistent_cache_max_entries: number
  store_shard_count: number
}

export let BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

export let DEFAULT_URL_ROUTING_CONFIG: UrlRoutingConfig = {
  hash_length: 12,
  hash_max_length: 16,
  hash_min_length: 8,
  hash_prefix: '/v/',
  hash_version: 'dv-url-v1',
  max_display_url_length: 64,
  max_semantic_path_length: 4096,
  public_origin: 'https://dataview.confoederatio.org',
  rate_limit_max_per_minute: 120,
  register_debounce_ms: 1200,
  store_dir: 'data/0.socials/url_hashes',
  store_disk_evict_target_ratio: 0.9,
  store_max_disk_bytes: 1073741824,
  store_ram_ephemeral_max_entries: 50000,
  store_ram_persistent_cache_max_entries: 50000,
  store_shard_count: 256,
}

export let HASH_TOKEN_REGEX = /^[A-Za-z0-9]{8,24}$/

let INTERNAL_QUERY_KEYS = new Set<string>(['export_mode', 'og_capture', 'render_driver'])

let SHA256_INIT: number[] = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]

let SHA256_K: number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

let utf8_encoder = new TextEncoder()


/**
 * Verifies that a full display URL (`origin + hash_path`) respects the configured character budget.
 *
 * @param {string} arg0_public_origin
 * @param {string} arg1_hash_path
 * @param {number} [arg2_max_length=64]
 *
 * @returns {boolean}
 */
export function assertDisplayUrlBudget (
  arg0_public_origin: string,
  arg1_hash_path: string,
  arg2_max_length: number = DEFAULT_URL_ROUTING_CONFIG.max_display_url_length
): boolean {
  //Convert from parameters
  let hash_path = String(arg1_hash_path || '')
  let max_length = Math.max(32, Math.trunc(arg2_max_length))
  let public_origin = String(arg0_public_origin || '').replace(/\/+$/, '')

  //Declare local instance variables
  let full_length = public_origin.length + hash_path.length

  //Return statement
  return full_length <= max_length
}


/**
 * Computes a deterministic, prefix-stable Base62 SHA-256 hash token for a canonical semantic path.
 *
 * @param {string} arg0_semantic_path
 * @param {number} [arg1_length=12]
 * @param {string} [arg2_version='dv-url-v1']
 *
 * @returns {string}
 */
export function computeShortUrlHash (
  arg0_semantic_path: string,
  arg1_length: number = DEFAULT_URL_ROUTING_CONFIG.hash_length,
  arg2_version: string = DEFAULT_URL_ROUTING_CONFIG.hash_version
): string {
  //Convert from parameters
  let length = Math.max(8, Math.min(24, Math.trunc(arg1_length)))
  let semantic_path = String(arg0_semantic_path || '')
  let version = String(arg2_version || DEFAULT_URL_ROUTING_CONFIG.hash_version)

  //Declare local instance variables
  let digest = sha256Bytes(utf8_encoder.encode(`${version}|${semantic_path}`))

  //Return statement
  return encodeBase62FromBytes(digest, length)
}


/**
 * Encodes a byte buffer into a fixed-length, prefix-stable alphanumeric Base62 string.
 * Extracts digits from the least-significant end of the 256-bit integer so every character is
 * uniform across all 62 symbols and shorter slices are exact prefixes of longer slices.
 *
 * @param {Uint8Array} arg0_bytes
 * @param {number} arg1_length
 *
 * @returns {string}
 */
export function encodeBase62FromBytes (arg0_bytes: Uint8Array, arg1_length: number): string {
  //Convert from parameters
  let bytes = arg0_bytes
  let length = Math.max(1, Math.min(43, Math.trunc(arg1_length)))

  //Declare local instance variables
  let base = 62n
  let chars: string[] = []
  let value = 0n

  //Function body
  for (let i = 0; i < bytes.length; i++)
    value = (value << 8n) | BigInt(bytes[i])

  for (let i = 0; i < length; i++) {
    let rem = Number(value % base)
    chars.push(BASE62_ALPHABET[rem])
    value = value / base
  }

  //Return statement
  return chars.join('')
}


/**
 * Extracts the Base62 hash token from a hash route pathname (e.g. `/v/7kP9mQx2Rz4A`), or `null` if unmatched.
 *
 * @param {string} arg0_pathname
 * @param {string} [arg1_prefix='/v/']
 *
 * @returns {string | null}
 */
export function extractHashFromPathname (
  arg0_pathname: string,
  arg1_prefix: string = DEFAULT_URL_ROUTING_CONFIG.hash_prefix
): string | null {
  //Convert from parameters
  let pathname = String(arg0_pathname || '')
  let prefix = normaliseHashPrefix(arg1_prefix)

  //Guard clauses
  if (!pathname.startsWith(prefix))
    return null

  //Declare local instance variables
  let remainder = pathname.slice(prefix.length)
  let token = remainder.endsWith('/') ? remainder.slice(0, -1) : remainder

  //Guard clauses
  if (!HASH_TOKEN_REGEX.test(token))
    return null

  //Return statement
  return token
}


/**
 * Formats a Base62 hash token into its canonical relative route pathname (e.g. `/v/7kP9mQx2Rz4A`).
 *
 * @param {string} arg0_hash
 * @param {string} [arg1_prefix='/v/']
 *
 * @returns {string}
 */
export function formatHashUrlPath (
  arg0_hash: string,
  arg1_prefix: string = DEFAULT_URL_ROUTING_CONFIG.hash_prefix
): string {
  //Convert from parameters
  let hash = String(arg0_hash || '').trim()
  let prefix = normaliseHashPrefix(arg1_prefix)

  //Return statement
  return `${prefix}${hash}`
}


/**
 * Returns whether a pathname matches the public short-hash route (`/v/<Base62>`).
 *
 * @param {string} arg0_pathname
 * @param {string} [arg1_prefix='/v/']
 *
 * @returns {boolean}
 */
export function isHashRoutePathname (
  arg0_pathname: string,
  arg1_prefix: string = DEFAULT_URL_ROUTING_CONFIG.hash_prefix
): boolean {
  //Convert from parameters
  let pathname = arg0_pathname
  let prefix = arg1_prefix

  //Return statement
  return extractHashFromPathname(pathname, prefix) !== null
}


/**
 * Normalises a hash route prefix to always begin and end with `/`.
 *
 * @param {string | undefined} arg0_prefix
 *
 * @returns {string}
 */
export function normaliseHashPrefix (arg0_prefix?: string): string {
  //Convert from parameters
  let raw = String(arg0_prefix || DEFAULT_URL_ROUTING_CONFIG.hash_prefix).trim()

  //Guard clauses
  if (!raw || raw === '/')
    return DEFAULT_URL_ROUTING_CONFIG.hash_prefix

  //Declare local instance variables
  let trimmed = raw.replace(/^\/+|\/+$/g, '')

  //Guard clauses
  if (!trimmed || !/^[A-Za-z0-9_-]+$/.test(trimmed))
    return DEFAULT_URL_ROUTING_CONFIG.hash_prefix

  //Return statement
  return `/${trimmed}/`
}


/**
 * Merges and clamps a partial `UrlRoutingConfig` against canonical defaults.
 *
 * @param {Partial<UrlRoutingConfig> | null | undefined} arg0_raw
 *
 * @returns {UrlRoutingConfig}
 */
export function normaliseUrlRoutingConfig (
  arg0_raw?: Partial<UrlRoutingConfig> | null
): UrlRoutingConfig {
  //Convert from parameters
  let raw = (arg0_raw && typeof arg0_raw === 'object') ? arg0_raw : {}

  //Declare local instance variables
  let hash_min = Math.max(8, Math.min(24, Math.trunc(Number(raw.hash_min_length) || DEFAULT_URL_ROUTING_CONFIG.hash_min_length)))
  let hash_max = Math.max(hash_min, Math.min(24, Math.trunc(Number(raw.hash_max_length) || DEFAULT_URL_ROUTING_CONFIG.hash_max_length)))
  let hash_len = Math.max(hash_min, Math.min(hash_max, Math.trunc(Number(raw.hash_length) || DEFAULT_URL_ROUTING_CONFIG.hash_length)))
  let hash_prefix = normaliseHashPrefix(raw.hash_prefix)
  let hash_version = (typeof raw.hash_version === 'string' && raw.hash_version.trim())
    ? raw.hash_version.trim()
    : DEFAULT_URL_ROUTING_CONFIG.hash_version
  let max_display = Math.max(40, Math.min(128, Math.trunc(Number(raw.max_display_url_length) || DEFAULT_URL_ROUTING_CONFIG.max_display_url_length)))
  let max_semantic = Math.max(256, Math.min(16384, Math.trunc(Number(raw.max_semantic_path_length) || DEFAULT_URL_ROUTING_CONFIG.max_semantic_path_length)))
  let public_origin = (typeof raw.public_origin === 'string' && /^https?:\/\//i.test(raw.public_origin.trim()))
    ? raw.public_origin.trim().replace(/\/+$/, '')
    : DEFAULT_URL_ROUTING_CONFIG.public_origin
  let rate_limit = Math.max(10, Math.min(6000, Math.trunc(Number(raw.rate_limit_max_per_minute) || DEFAULT_URL_ROUTING_CONFIG.rate_limit_max_per_minute)))
  let reg_debounce = Math.max(100, Math.min(10000, Math.trunc(Number(raw.register_debounce_ms) || DEFAULT_URL_ROUTING_CONFIG.register_debounce_ms)))
  let store_dir = (typeof raw.store_dir === 'string' && raw.store_dir.trim())
    ? raw.store_dir.trim()
    : DEFAULT_URL_ROUTING_CONFIG.store_dir
  let raw_evict_ratio = Number(raw.store_disk_evict_target_ratio)
  let store_evict_ratio = (Number.isFinite(raw_evict_ratio) && raw_evict_ratio > 0)
    ? Math.max(0.5, Math.min(0.98, raw_evict_ratio))
    : DEFAULT_URL_ROUTING_CONFIG.store_disk_evict_target_ratio
  let raw_max_disk = Number(raw.store_max_disk_bytes)
  let store_max_disk = (Number.isFinite(raw_max_disk) && raw_max_disk > 0)
    ? Math.max(1024, Math.min(1073741824, Math.trunc(raw_max_disk)))
    : DEFAULT_URL_ROUTING_CONFIG.store_max_disk_bytes
  let store_ram_eph = Math.max(500, Math.min(500000, Math.trunc(Number(raw.store_ram_ephemeral_max_entries) || DEFAULT_URL_ROUTING_CONFIG.store_ram_ephemeral_max_entries)))
  let store_ram_pers = Math.max(500, Math.min(500000, Math.trunc(Number(raw.store_ram_persistent_cache_max_entries) || DEFAULT_URL_ROUTING_CONFIG.store_ram_persistent_cache_max_entries)))
  let store_shards = Math.max(16, Math.min(1024, Math.trunc(Number(raw.store_shard_count) || DEFAULT_URL_ROUTING_CONFIG.store_shard_count)))

  //Return statement
  return {
    hash_length: hash_len,
    hash_max_length: hash_max,
    hash_min_length: hash_min,
    hash_prefix: hash_prefix,
    hash_version: hash_version,
    max_display_url_length: max_display,
    max_semantic_path_length: max_semantic,
    public_origin: public_origin,
    rate_limit_max_per_minute: rate_limit,
    register_debounce_ms: reg_debounce,
    store_dir: store_dir,
    store_disk_evict_target_ratio: store_evict_ratio,
    store_max_disk_bytes: store_max_disk,
    store_ram_ephemeral_max_entries: store_ram_eph,
    store_ram_persistent_cache_max_entries: store_ram_pers,
    store_shard_count: store_shards,
  }
}


/**
 * Performs a 32-bit unsigned bitwise right rotation.
 *
 * @param {number} arg0_value
 * @param {number} arg1_bits
 *
 * @returns {number}
 */
function rightRotate32 (arg0_value: number, arg1_bits: number): number {
  //Convert from parameters
  let bits = arg1_bits
  let value = arg0_value

  //Return statement
  return ((value >>> bits) | (value << (32 - bits))) >>> 0
}


/**
 * Validates and sanitises a relative semantic map path (`/@lat,lng,zoomz?...`) for hash storage.
 * Rejects absolute URLs, open redirects, control characters, oversized payloads, and strips
 * internal rendering flags (`export_mode`, `og_capture`, `render_driver`).
 *
 * @param {string} arg0_raw_path
 * @param {number} [arg1_max_length=4096]
 *
 * @returns {string | null}
 */
export function sanitiseSemanticPath (
  arg0_raw_path: string,
  arg1_max_length: number = DEFAULT_URL_ROUTING_CONFIG.max_semantic_path_length
): string | null {
  //Convert from parameters
  let max_length = Math.max(128, Math.trunc(arg1_max_length))
  let raw_path = String(arg0_raw_path || '').trim()

  //Guard clauses
  if (!raw_path || raw_path.length > max_length)
    return null
  if (!raw_path.startsWith('/') || raw_path.startsWith('//') || raw_path.startsWith('/\\'))
    return null
  if (/[\r\n\t\0]/.test(raw_path))
    return null

  //Declare local instance variables
  let hash_idx = raw_path.indexOf('#')
  let without_fragment = hash_idx >= 0 ? raw_path.slice(0, hash_idx) : raw_path
  let q_idx = without_fragment.indexOf('?')
  let pathname = q_idx >= 0 ? without_fragment.slice(0, q_idx) : without_fragment
  let raw_query = q_idx >= 0 ? without_fragment.slice(q_idx + 1) : ''

  //Guard clauses
  if (!CAMERA_PATH_REGEX.test(pathname))
    return null

  //Function body
  if (pathname.endsWith('/'))
    pathname = pathname.slice(0, -1)

  if (!raw_query)
    return pathname

  //Preserve raw query token encoding verbatim while stripping forbidden internal capture/export flags
  let segments = raw_query.split('&')
  let kept_segments: string[] = []
  for (let i = 0; i < segments.length; i++) {
    let seg = segments[i]
    if (!seg)
      continue
    let eq_idx = seg.indexOf('=')
    let key_raw = eq_idx >= 0 ? seg.slice(0, eq_idx) : seg
    let key_decoded = key_raw
    try {
      key_decoded = decodeURIComponent(key_raw)
    } catch {}
    if (INTERNAL_QUERY_KEYS.has(key_decoded.toLowerCase()))
      continue
    kept_segments.push(seg)
  }

  let sanitised = kept_segments.length > 0 ? `${pathname}?${kept_segments.join('&')}` : pathname

  //Return statement
  return sanitised.length <= max_length ? sanitised : null
}


/**
 * Pure TypeScript FIPS 180-4 SHA-256 implementation returning the 32-byte digest.
 *
 * @param {Uint8Array} arg0_input
 *
 * @returns {Uint8Array}
 */
export function sha256Bytes (arg0_input: Uint8Array): Uint8Array {
  //Convert from parameters
  let input = arg0_input

  //Declare local instance variables
  let bit_len = input.length*8
  let h0 = SHA256_INIT[0]
  let h1 = SHA256_INIT[1]
  let h2 = SHA256_INIT[2]
  let h3 = SHA256_INIT[3]
  let h4 = SHA256_INIT[4]
  let h5 = SHA256_INIT[5]
  let h6 = SHA256_INIT[6]
  let h7 = SHA256_INIT[7]
  let padded_len = Math.ceil((input.length + 9)/64)*64
  let padded = new Uint8Array(padded_len)
  let view = new DataView(padded.buffer)
  let w = new Uint32Array(64)

  //Function body
  padded.set(input)
  padded[input.length] = 0x80
  view.setUint32(padded_len - 8, Math.floor(bit_len/4294967296), false)
  view.setUint32(padded_len - 4, bit_len >>> 0, false)

  for (let offset = 0; offset < padded_len; offset += 64) {
    for (let i = 0; i < 16; i++)
      w[i] = view.getUint32(offset + i*4, false)

    for (let i = 16; i < 64; i++) {
      let s0 = rightRotate32(w[i - 15], 7) ^ rightRotate32(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      let s1 = rightRotate32(w[i - 2], 17) ^ rightRotate32(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i++) {
      let s1 = rightRotate32(e, 6) ^ rightRotate32(e, 11) ^ rightRotate32(e, 25)
      let ch = ((e & f) ^ ((~e) & g)) >>> 0
      let temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0
      let s0 = rightRotate32(a, 2) ^ rightRotate32(a, 13) ^ rightRotate32(a, 22)
      let maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0
      let temp2 = (s0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  let out = new Uint8Array(32)
  let out_view = new DataView(out.buffer)
  out_view.setUint32(0, h0, false)
  out_view.setUint32(4, h1, false)
  out_view.setUint32(8, h2, false)
  out_view.setUint32(12, h3, false)
  out_view.setUint32(16, h4, false)
  out_view.setUint32(20, h5, false)
  out_view.setUint32(24, h6, false)
  out_view.setUint32(28, h7, false)

  //Return statement
  return out
}

