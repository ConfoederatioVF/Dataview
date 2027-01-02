/**
 * Cryptographic, cookie, and input validation helpers for Dataview authentication.
 *
 * Uses built-in `node:crypto` primitives (`scrypt`, `timingSafeEqual`, HMAC-SHA256,
 * `randomBytes`, `randomInt`) with zero third-party dependencies.
 *
 * @module core/server/auth_crypto
 */

import crypto from 'crypto'

export interface SetCookieOptions {
  http_only?: boolean
  max_age_sec?: number
  path?: string
  same_site?: 'Lax' | 'None' | 'Strict'
  secure?: boolean
}

let EMAIL_REGEX = /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}$/
let SCRYPT_KEYLEN = 64
let SCRYPT_N = 16384
let SCRYPT_P = 1
let SCRYPT_R = 8


/**
 * Serialises an HTTP `Set-Cookie` header string with strict security attributes.
 *
 * @param {string} arg0_name
 * @param {string} arg1_value
 * @param {SetCookieOptions} [arg2_options]
 *
 * @returns {string}
 */
export function buildSetCookieHeader (
  arg0_name: string,
  arg1_value: string,
  arg2_options?: SetCookieOptions
): string {
  //Convert from parameters
  let name = arg0_name
  let options = (arg2_options) ? arg2_options : {}
  let value = arg1_value

  //Declare local instance variables
  let parts = [`${name}=${encodeURIComponent(value)}`]

  //Function body
  parts.push(`Path=${options.path || '/'}`)
  if (options.max_age_sec !== undefined) {
    let clamped_age = Math.max(0, Math.trunc(options.max_age_sec))
    parts.push(`Max-Age=${clamped_age}`)
    if (clamped_age === 0)
      parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT')
  }
  if (options.http_only !== false)
    parts.push('HttpOnly')
  parts.push(`SameSite=${options.same_site || 'Lax'}`)
  if (options.secure)
    parts.push('Secure')

  //Return statement
  return parts.join('; ')
}


/**
 * Generates a cryptographically uniform numeric verification code (default 6 digits).
 *
 * @param {number} [arg0_length]
 *
 * @returns {string}
 */
export function generateNumericCode (arg0_length?: number): string {
  //Convert from parameters
  let length = Math.max(4, Math.min(8, Math.trunc(arg0_length || 6)))

  //Declare local instance variables
  let upper_bound = Math.pow(10, length)
  let value = crypto.randomInt(0, upper_bound)

  //Return statement
  return String(value).padStart(length, '0')
}


/**
 * Computes an RFC 7636 PKCE `S256` code challenge from a `code_verifier`.
 *
 * @param {string} arg0_verifier
 *
 * @returns {string}
 */
export function generatePkceChallenge (arg0_verifier: string): string {
  //Convert from parameters
  let verifier = arg0_verifier

  //Return statement
  return crypto.createHash('sha256').update(verifier, 'utf-8').digest('base64url')
}


/**
 * Generates a URL-safe random token (`base64url`).
 *
 * @param {number} [arg0_byte_length]
 *
 * @returns {string}
 */
export function generateRandomToken (arg0_byte_length?: number): string {
  //Convert from parameters
  let byte_length = Math.max(16, Math.min(64, Math.trunc(arg0_byte_length || 32)))

  //Return statement
  return crypto.randomBytes(byte_length).toString('base64url')
}


/**
 * Hashes a user password with a fresh random 16-byte salt using `scrypt`.
 *
 * @param {string} arg0_password
 *
 * @returns {string}
 */
export function hashPassword (arg0_password: string): string {
  //Convert from parameters
  let password = String(arg0_password || '')

  //Declare local instance variables
  let salt = crypto.randomBytes(16)
  let derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    p: SCRYPT_P,
    r: SCRYPT_R,
  })

  //Return statement
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`
}


/**
 * Computes an HMAC-SHA256 hex digest of a secret token or verification code so plaintext
 * tokens never rest on disk.
 *
 * @param {string} arg0_token
 * @param {string} arg1_pepper
 *
 * @returns {string}
 */
export function hashSecretToken (arg0_token: string, arg1_pepper: string): string {
  //Convert from parameters
  let pepper = String(arg1_pepper || '')
  let token = String(arg0_token || '')

  //Return statement
  return crypto.createHmac('sha256', pepper).update(token, 'utf-8').digest('hex')
}


/**
 * Validates whether a normalised e-mail address satisfies basic syntax and length constraints.
 *
 * @param {string} arg0_email
 *
 * @returns {boolean}
 */
export function isValidEmailAddress (arg0_email: string): boolean {
  //Convert from parameters
  let email = normaliseEmailAddress(arg0_email)

  //Guard clauses
  if (!email || email.length < 5 || email.length > 254)
    return false
  if (email.includes('..'))
    return false

  //Return statement
  return EMAIL_REGEX.test(email)
}


/**
 * Strips ASCII control characters (`0x00–0x1F`, `0x7F`) from a string safely.
 *
 * @param {string} arg0_value
 * @param {string} arg1_replacement
 *
 * @returns {string}
 */
function stripControlChars (arg0_value: string, arg1_replacement: string): string {
  //Convert from parameters
  let replacement = arg1_replacement
  let value = arg0_value

  //Declare local instance variables
  let out = ''

  //Function body
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i)
    if (code < 32 || code === 127)
      out += replacement
    else
      out += value[i]
  }

  //Return statement
  return out
}


/**
 * Normalises and clamps a user display name, falling back to the local part of an e-mail address.
 *
 * @param {string} arg0_raw_name
 * @param {string} arg1_fallback_email
 * @param {number} [arg2_max_length]
 *
 * @returns {string}
 */
export function normaliseDisplayName (
  arg0_raw_name: string,
  arg1_fallback_email: string,
  arg2_max_length?: number
): string {
  //Convert from parameters
  let fallback_email = String(arg1_fallback_email || '')
  let max_length = Math.max(16, Math.min(120, Math.trunc(arg2_max_length || 64)))
  let raw_name = String(arg0_raw_name || '')

  //Declare local instance variables
  let cleaned = stripControlChars(raw_name, ' ').replace(/\s+/g, ' ').trim()

  //Function body
  if (!cleaned) {
    let at_idx = fallback_email.indexOf('@')
    let email_prefix = (at_idx > 0) ? fallback_email.slice(0, at_idx) : 'Member'
    cleaned = stripControlChars(email_prefix, '').trim() || 'Member'
  }

  //Return statement
  return cleaned.slice(0, max_length)
}


/**
 * Normalises an e-mail address by trimming whitespace and lowercasing.
 *
 * @param {string} arg0_raw_email
 *
 * @returns {string}
 */
export function normaliseEmailAddress (arg0_raw_email: string): string {
  //Convert from parameters
  let raw_email = String(arg0_raw_email || '')

  //Return statement
  return raw_email.trim().toLowerCase()
}


/**
 * Parses an HTTP `Cookie` request header into a key/value map.
 *
 * @param {string | undefined} arg0_header
 *
 * @returns {Record<string, string>}
 */
export function parseCookieHeader (arg0_header: string | undefined): Record<string, string> {
  //Convert from parameters
  let header = String(arg0_header || '')

  //Declare local instance variables
  let cookies: Record<string, string> = {}

  //Guard clauses
  if (!header)
    return cookies

  //Function body
  let pairs = header.split(';')
  for (let i = 0; i < pairs.length; i++) {
    let part = pairs[i]
    let eq_idx = part.indexOf('=')
    if (eq_idx <= 0)
      continue
    let key = part.slice(0, eq_idx).trim()
    let raw_val = part.slice(eq_idx + 1).trim()
    if (!key)
      continue
    try {
      cookies[key] = decodeURIComponent(raw_val)
    } catch {
      cookies[key] = raw_val
    }
  }

  //Return statement
  return cookies
}


/**
 * Performs a constant-time equality check between two hex or UTF-8 strings.
 *
 * @param {string} arg0_left
 * @param {string} arg1_right
 *
 * @returns {boolean}
 */
export function safeStringEqual (arg0_left: string, arg1_right: string): boolean {
  //Convert from parameters
  let left = Buffer.from(String(arg0_left || ''), 'utf-8')
  let right = Buffer.from(String(arg1_right || ''), 'utf-8')

  //Guard clauses
  if (left.length !== right.length || left.length === 0)
    return false

  //Return statement
  return crypto.timingSafeEqual(left, right)
}


/**
 * Verifies a plaintext password against a stored `scrypt$...` hash string in constant time.
 *
 * @param {string} arg0_password
 * @param {string | null | undefined} arg1_stored_hash
 *
 * @returns {boolean}
 */
export function verifyPassword (
  arg0_password: string,
  arg1_stored_hash: string | null | undefined
): boolean {
  //Convert from parameters
  let password = String(arg0_password || '')
  let stored_hash = String(arg1_stored_hash || '')

  //Guard clauses
  if (!password || !stored_hash.startsWith('scrypt$'))
    return false

  //Declare local instance variables
  let parts = stored_hash.split('$')
  if (parts.length !== 6)
    return false

  let n_val = parseInt(parts[1], 10)
  let r_val = parseInt(parts[2], 10)
  let p_val = parseInt(parts[3], 10)
  let salt_hex = parts[4]
  let expected_hex = parts[5]

  if (!Number.isFinite(n_val) || !Number.isFinite(r_val) || !Number.isFinite(p_val))
    return false

  //Function body
  try {
    let salt = Buffer.from(salt_hex, 'hex')
    let expected = Buffer.from(expected_hex, 'hex')
    if (salt.length === 0 || expected.length === 0)
      return false
    let actual = crypto.scryptSync(password, salt, expected.length, {
      N: n_val,
      p: p_val,
      r: r_val,
    })
    if (actual.length !== expected.length)
      return false

    //Return statement
    return crypto.timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}
