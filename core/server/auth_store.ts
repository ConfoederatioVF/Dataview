/**
 * Persistent SQLite account, session, OAuth identity, and verification token store
 * backed by Node's built-in `node:sqlite` (`DatabaseSync`) under `data/0.socials/accounts/`.
 *
 * All session tokens, verification codes, link tokens, and OAuth states are stored
 * exclusively as keyed HMAC-SHA256 digests so database snapshots never expose live
 * credentials.
 *
 * @module core/server/auth_store
 */

import fs from 'fs'
import path from 'path'
import { DatabaseSync } from 'node:sqlite'
import type { ServerAuthConfig } from './auth_config_loader.ts'
import { generateRandomToken, hashSecretToken } from './auth_crypto.ts'
import {
  computeEffectiveAllowedLayers,
  computeEffectiveMaxConcurrentRasters,
  computeEffectivePermissions,
  evaluateQueueBypassEligibility,
  isValidRoleIdFormat,
  resolveEffectiveRoleName,
} from './auth_permissions_server.ts'

export type StoredAccountRole = 'member' | 'owner' | (string & {})
export type VerificationPurpose = 'change_email' | 'reset_password' | 'verify_email'

export interface StoredUserRecord {
  avatar_url: string | null
  created_at: number
  display_name: string
  email: string
  email_verified_at: number | null
  id: string
  is_suspended: boolean
  last_ip: string | null
  last_login_at: number | null
  password_hash: string | null
  pending_email: string | null
  permission_grants: string[]
  permission_revokes: string[]
  role: StoredAccountRole
  suspended_reason: string | null
  updated_at: number
}

export interface StoredOAuthIdentity {
  created_at: number
  id: string
  provider: 'google'
  provider_email: string | null
  provider_subject: string
  user_id: string
}

export interface StoredSessionRecord {
  created_at: number
  expires_at: number
  id: string
  ip_address: string | null
  last_seen_at: number
  token_hash: string
  user_agent: string | null
  user_id: string
}

export interface PublicUserAccount {
  allowed_layers: string[]
  avatar_url: string | null
  can_bypass_queue: boolean
  created_at: number
  display_name: string
  effective_permissions: string[]
  email: string
  email_verified: boolean
  google_email: string | null
  google_linked: boolean
  has_admin_access: boolean
  has_password: boolean
  id: string
  is_owner: boolean
  last_login_at: number | null
  max_concurrent_rasters: number | null
  pending_email: string | null
  role: StoredAccountRole
  role_name: string
}

export interface ConsumeVerificationResult {
  error?: 'expired' | 'invalid_code' | 'not_found' | 'too_many_attempts'
  ok: boolean
  purpose?: VerificationPurpose
  target_email?: string
  user_id?: string
}

export interface ConsumedOAuthState {
  code_verifier: string
  locale: string
  mode: 'link' | 'login'
  redirect_path: string
  user_id: string | null
}

let PRUNE_INTERVAL_MS = 300000
let db_instances = new Map<string, { db: DatabaseSync; last_prune_ms: number }>()


/**
 * Closes every open SQLite handle cleanly on server shutdown.
 *
 * @returns {void}
 */
export function closeAllAuthStores (): void {
  //Function body
  db_instances.forEach((arg0_entry) => {
    try {
      arg0_entry.db.close()
    } catch {}
  })
  db_instances.clear()
}


/**
 * Consumes a pending verification token by e-mail address and 6-digit code, tracking
 * brute-force attempt limits atomically.
 *
 * @param {DatabaseSync} arg0_db
 * @param {ServerAuthConfig} arg1_cfg
 * @param {string} arg2_email
 * @param {VerificationPurpose} arg3_purpose
 * @param {string} arg4_code
 * @param {number} [arg5_now_ms]
 *
 * @returns {ConsumeVerificationResult}
 */
export function consumeVerificationByCode (
  arg0_db: DatabaseSync,
  arg1_cfg: ServerAuthConfig,
  arg2_email: string,
  arg3_purpose: VerificationPurpose,
  arg4_code: string,
  arg5_now_ms?: number
): ConsumeVerificationResult {
  //Convert from parameters
  let cfg = arg1_cfg
  let code = String(arg4_code || '').replace(/\s+/g, '')
  let db = arg0_db
  let email = arg2_email
  let now_ms = (arg5_now_ms !== undefined) ? arg5_now_ms : Date.now()
  let purpose = arg3_purpose

  //Declare local instance variables
  let code_hash = hashSecretToken(`${purpose}:${email}:${code}`, cfg.secrets.auth_secret)
  let row = db.prepare(`
    SELECT id, user_id, target_email, code_hash, attempts, max_attempts, expires_at
    FROM verification_tokens
    WHERE target_email = ? AND purpose = ? AND consumed_at IS NULL
    ORDER BY created_at DESC
    LIMIT 1
  `).get(email, purpose) as any

  //Guard clauses
  if (!row)
    return { error: 'not_found', ok: false }
  if (Number(row.expires_at) <= now_ms)
    return { error: 'expired', ok: false }
  if (Number(row.attempts) >= Number(row.max_attempts))
    return { error: 'too_many_attempts', ok: false }

  //Function body
  if (String(row.code_hash) !== code_hash) {
    let next_attempts = Number(row.attempts) + 1
    db.prepare('UPDATE verification_tokens SET attempts = ? WHERE id = ?').run(next_attempts, row.id)
    if (next_attempts >= Number(row.max_attempts))
      return { error: 'too_many_attempts', ok: false }
    return { error: 'invalid_code', ok: false }
  }

  db.prepare('UPDATE verification_tokens SET consumed_at = ? WHERE id = ?').run(now_ms, row.id)

  //Return statement
  return {
    ok: true,
    purpose: purpose,
    target_email: String(row.target_email),
    user_id: String(row.user_id),
  }
}


/**
 * Consumes a pending verification token by its clickable URL link token.
 *
 * @param {DatabaseSync} arg0_db
 * @param {ServerAuthConfig} arg1_cfg
 * @param {string} arg2_raw_token
 * @param {VerificationPurpose[]} [arg3_allowed_purposes]
 * @param {number} [arg4_now_ms]
 *
 * @returns {ConsumeVerificationResult}
 */
export function consumeVerificationByLinkToken (
  arg0_db: DatabaseSync,
  arg1_cfg: ServerAuthConfig,
  arg2_raw_token: string,
  arg3_allowed_purposes?: VerificationPurpose[],
  arg4_now_ms?: number
): ConsumeVerificationResult {
  //Convert from parameters
  let allowed_purposes = arg3_allowed_purposes
  let cfg = arg1_cfg
  let db = arg0_db
  let now_ms = (arg4_now_ms !== undefined) ? arg4_now_ms : Date.now()
  let raw_token = String(arg2_raw_token || '').trim()

  //Guard clauses
  if (!raw_token)
    return { error: 'not_found', ok: false }

  //Declare local instance variables
  let link_token_hash = hashSecretToken(`link:${raw_token}`, cfg.secrets.auth_secret)
  let row = db.prepare(`
    SELECT id, user_id, purpose, target_email, expires_at, consumed_at
    FROM verification_tokens
    WHERE link_token_hash = ?
    LIMIT 1
  `).get(link_token_hash) as any

  if (!row || row.consumed_at !== null)
    return { error: 'not_found', ok: false }
  if (Number(row.expires_at) <= now_ms)
    return { error: 'expired', ok: false }
  if (allowed_purposes && !allowed_purposes.includes(row.purpose as VerificationPurpose))
    return { error: 'not_found', ok: false }

  //Function body
  db.prepare('UPDATE verification_tokens SET consumed_at = ? WHERE id = ?').run(now_ms, row.id)

  //Return statement
  return {
    ok: true,
    purpose: row.purpose as VerificationPurpose,
    target_email: String(row.target_email),
    user_id: String(row.user_id),
  }
}


/**
 * Stores a short-lived Google OAuth CSRF state and PKCE verifier record.
 *
 * @param {DatabaseSync} arg0_db
 * @param {ServerAuthConfig} arg1_cfg
 * @param {{ code_verifier: string; locale: string; mode: 'link' | 'login'; redirect_path: string; user_id?: string | null }} arg2_options
 *
 * @returns {string} Raw OAuth state parameter
 */
export function createOAuthState (
  arg0_db: DatabaseSync,
  arg1_cfg: ServerAuthConfig,
  arg2_options: {
    code_verifier: string
    locale: string
    mode: 'link' | 'login'
    redirect_path: string
    user_id?: string | null
  }
): string {
  //Convert from parameters
  let cfg = arg1_cfg
  let db = arg0_db
  let options = arg2_options

  //Declare local instance variables
  let now_ms = Date.now()
  let raw_state = generateRandomToken(24)
  let state_hash = hashSecretToken(`oauth_state:${raw_state}`, cfg.secrets.auth_secret)

  //Function body
  db.prepare(`
    INSERT INTO oauth_states (state_hash, mode, user_id, code_verifier, redirect_path, locale, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    state_hash,
    options.mode,
    options.user_id || null,
    options.code_verifier,
    options.redirect_path || '/',
    options.locale || 'en-GB',
    now_ms,
    now_ms + 600000
  )

  //Return statement
  return raw_state
}


/**
 * Consumes a single-use Google OAuth state record if valid and unexpired.
 *
 * @param {DatabaseSync} arg0_db
 * @param {ServerAuthConfig} arg1_cfg
 * @param {string} arg2_raw_state
 *
 * @returns {ConsumedOAuthState | null}
 */
export function consumeOAuthState (
  arg0_db: DatabaseSync,
  arg1_cfg: ServerAuthConfig,
  arg2_raw_state: string
): ConsumedOAuthState | null {
  //Convert from parameters
  let cfg = arg1_cfg
  let db = arg0_db
  let raw_state = String(arg2_raw_state || '').trim()

  //Guard clauses
  if (!raw_state)
    return null

  //Declare local instance variables
  let now_ms = Date.now()
  let state_hash = hashSecretToken(`oauth_state:${raw_state}`, cfg.secrets.auth_secret)
  let row = db.prepare(`
    SELECT mode, user_id, code_verifier, redirect_path, locale, expires_at
    FROM oauth_states
    WHERE state_hash = ?
    LIMIT 1
  `).get(state_hash) as any

  //Function body
  db.prepare('DELETE FROM oauth_states WHERE state_hash = ?').run(state_hash)
  if (!row || Number(row.expires_at) <= now_ms)
    return null

  //Return statement
  return {
    code_verifier: String(row.code_verifier),
    locale: String(row.locale || 'en-GB'),
    mode: row.mode === 'link' ? 'link' : 'login',
    redirect_path: String(row.redirect_path || '/'),
    user_id: row.user_id ? String(row.user_id) : null,
  }
}


/**
 * Creates a persistent authenticated session and returns its raw cookie token.
 *
 * @param {DatabaseSync} arg0_db
 * @param {ServerAuthConfig} arg1_cfg
 * @param {{ ip_address?: string | null; user_agent?: string | null; user_id: string }} arg2_options
 *
 * @returns {{ expires_at: number; session_id: string; session_token: string }}
 */
export function createSession (
  arg0_db: DatabaseSync,
  arg1_cfg: ServerAuthConfig,
  arg2_options: { ip_address?: string | null; user_agent?: string | null; user_id: string }
): { expires_at: number; session_id: string; session_token: string } {
  //Convert from parameters
  let cfg = arg1_cfg
  let db = arg0_db
  let options = arg2_options

  //Declare local instance variables
  let now_ms = Date.now()
  let expires_at = now_ms + cfg.session_ttl_days*86400000
  let session_id = generateRandomToken(16)
  let session_token = generateRandomToken(32)
  let token_hash = hashSecretToken(`session:${session_token}`, cfg.secrets.auth_secret)

  //Function body
  let clean_ip = options.ip_address ? String(options.ip_address).slice(0, 64) : null
  db.prepare(`
    INSERT INTO sessions (id, user_id, token_hash, user_agent, ip_address, created_at, last_seen_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    session_id,
    options.user_id,
    token_hash,
    options.user_agent ? String(options.user_agent).slice(0, 256) : null,
    clean_ip,
    now_ms,
    now_ms,
    expires_at
  )
  if (clean_ip) {
    db.prepare('UPDATE users SET last_login_at = ?, last_ip = ?, updated_at = ? WHERE id = ?').run(
      now_ms,
      clean_ip,
      now_ms,
      options.user_id
    )
  } else {
    db.prepare('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(
      now_ms,
      now_ms,
      options.user_id
    )
  }

  //Return statement
  return {
    expires_at: expires_at,
    session_id: session_id,
    session_token: session_token,
  }
}


/**
 * Inserts a new account record into SQLite and returns the stored user row.
 *
 * @param {DatabaseSync} arg0_db
 * @param {{ avatar_url?: string | null; display_name: string; email: string; email_verified_at?: number | null; password_hash?: string | null; role?: StoredAccountRole }} arg1_options
 *
 * @returns {StoredUserRecord}
 */
export function createUser (
  arg0_db: DatabaseSync,
  arg1_options: {
    avatar_url?: string | null
    display_name: string
    email: string
    email_verified_at?: number | null
    last_ip?: string | null
    password_hash?: string | null
    permission_grants?: string[]
    permission_revokes?: string[]
    role?: StoredAccountRole
  }
): StoredUserRecord {
  //Convert from parameters
  let db = arg0_db
  let options = arg1_options

  //Declare local instance variables
  let grants_json = JSON.stringify(Array.isArray(options.permission_grants) ? options.permission_grants : [])
  let id = generateRandomToken(16)
  let now_ms = Date.now()
  let revokes_json = JSON.stringify(Array.isArray(options.permission_revokes) ? options.permission_revokes : [])
  let role: StoredAccountRole = (options.role && isValidRoleIdFormat(options.role) && options.role !== 'default')
    ? options.role.trim().toLowerCase()
    : 'member'

  //Function body
  db.prepare(`
    INSERT INTO users (
      id, email, pending_email, display_name, avatar_url, role,
      password_hash, email_verified_at, created_at, updated_at, last_login_at,
      last_ip, is_suspended, suspended_reason, permission_grants, permission_revokes
    )
    VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, NULL, ?, ?)
  `).run(
    id,
    options.email,
    options.display_name,
    options.avatar_url || null,
    role,
    options.password_hash || null,
    options.email_verified_at ?? null,
    now_ms,
    now_ms,
    options.last_ip ? String(options.last_ip).slice(0, 64) : null,
    grants_json,
    revokes_json
  )

  //Return statement
  return findUserById(db, id)!
}


/**
 * Ensures any verified account whose e-mail matches `cfg.owner_emails` holds
 * `role = 'owner'` and cannot remain suspended.
 *
 * @param {DatabaseSync} arg0_db
 * @param {ServerAuthConfig} arg1_cfg
 * @param {StoredUserRecord} arg2_user
 *
 * @returns {StoredUserRecord}
 */
export function ensureConfiguredOwnerRole (
  arg0_db: DatabaseSync,
  arg1_cfg: ServerAuthConfig,
  arg2_user: StoredUserRecord
): StoredUserRecord {
  //Convert from parameters
  let cfg = arg1_cfg
  let db = arg0_db
  let user = arg2_user

  //Guard clauses
  if (user.email_verified_at === null)
    return user
  if (!cfg.owner_emails.includes(user.email.toLowerCase()))
    return user
  if (user.role === 'owner' && !user.is_suspended)
    return user

  //Function body
  let now_ms = Date.now()
  db.prepare(`
    UPDATE users
    SET role = 'owner', is_suspended = 0, suspended_reason = NULL, updated_at = ?
    WHERE id = ?
  `).run(now_ms, user.id)

  //Return statement
  return findUserById(db, user.id) || { ...user, is_suspended: false, role: 'owner', suspended_reason: null }
}


/**
 * Updates `users.last_ip` when a signed-in user connects from a new IP address.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 * @param {string} arg2_ip
 *
 * @returns {void}
 */
export function touchUserLastIp (
  arg0_db: DatabaseSync,
  arg1_user_id: string,
  arg2_ip: string
): void {
  //Convert from parameters
  let db = arg0_db
  let ip = String(arg2_ip || '').trim().slice(0, 64)
  let user_id = arg1_user_id

  //Guard clauses
  if (!ip || ip === 'unknown')
    return

  //Function body
  db.prepare('UPDATE users SET last_ip = ? WHERE id = ? AND COALESCE(last_ip, \'\') != ?').run(ip, user_id, ip)
}


/**
 * Invalidates prior unconsumed verification tokens for `(user_id, purpose)` and inserts
 * a fresh 6-digit code + clickable link token pair.
 *
 * @param {DatabaseSync} arg0_db
 * @param {ServerAuthConfig} arg1_cfg
 * @param {{ code: string; link_token: string; purpose: VerificationPurpose; target_email: string; ttl_minutes: number; user_id: string }} arg2_options
 *
 * @returns {{ expires_at: number; id: string }}
 */
export function createVerificationToken (
  arg0_db: DatabaseSync,
  arg1_cfg: ServerAuthConfig,
  arg2_options: {
    code: string
    link_token: string
    purpose: VerificationPurpose
    target_email: string
    ttl_minutes: number
    user_id: string
  }
): { expires_at: number; id: string } {
  //Convert from parameters
  let cfg = arg1_cfg
  let db = arg0_db
  let options = arg2_options

  //Declare local instance variables
  let code_hash = hashSecretToken(`${options.purpose}:${options.target_email}:${options.code}`, cfg.secrets.auth_secret)
  let id = generateRandomToken(16)
  let link_token_hash = hashSecretToken(`link:${options.link_token}`, cfg.secrets.auth_secret)
  let now_ms = Date.now()
  let expires_at = now_ms + options.ttl_minutes*60000

  //Function body
  db.prepare(`
    UPDATE verification_tokens
    SET consumed_at = ?
    WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL
  `).run(now_ms, options.user_id, options.purpose)

  db.prepare(`
    INSERT INTO verification_tokens (
      id, user_id, purpose, target_email, code_hash, link_token_hash,
      attempts, max_attempts, created_at, expires_at, consumed_at
    )
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL)
  `).run(
    id,
    options.user_id,
    options.purpose,
    options.target_email,
    code_hash,
    link_token_hash,
    cfg.verification_max_attempts,
    now_ms,
    expires_at
  )

  //Return statement
  return {
    expires_at: expires_at,
    id: id,
  }
}


/**
 * Deletes a single session by its raw session cookie token.
 *
 * @param {DatabaseSync} arg0_db
 * @param {ServerAuthConfig} arg1_cfg
 * @param {string} arg2_raw_token
 *
 * @returns {void}
 */
export function deleteSessionByRawToken (
  arg0_db: DatabaseSync,
  arg1_cfg: ServerAuthConfig,
  arg2_raw_token: string
): void {
  //Convert from parameters
  let cfg = arg1_cfg
  let db = arg0_db
  let raw_token = String(arg2_raw_token || '').trim()

  //Guard clauses
  if (!raw_token)
    return

  //Function body
  let token_hash = hashSecretToken(`session:${raw_token}`, cfg.secrets.auth_secret)
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(token_hash)
}


/**
 * Permanently deletes a user account and cascades sessions, OAuth links, and tokens.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 *
 * @returns {void}
 */
export function deleteUser (arg0_db: DatabaseSync, arg1_user_id: string): void {
  //Convert from parameters
  let db = arg0_db
  let user_id = arg1_user_id

  //Function body
  db.prepare('DELETE FROM users WHERE id = ?').run(user_id)
}


/**
 * Deletes all sessions belonging to a user, optionally keeping one active session ID.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 * @param {string} [arg2_except_session_id]
 *
 * @returns {void}
 */
export function deleteUserSessions (
  arg0_db: DatabaseSync,
  arg1_user_id: string,
  arg2_except_session_id?: string
): void {
  //Convert from parameters
  let db = arg0_db
  let except_session_id = arg2_except_session_id
  let user_id = arg1_user_id

  //Function body
  if (except_session_id) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(user_id, except_session_id)
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user_id)
  }
}


/**
 * Looks up an active, unexpired session and its associated user record from a raw cookie token.
 *
 * @param {DatabaseSync} arg0_db
 * @param {ServerAuthConfig} arg1_cfg
 * @param {string} arg2_raw_token
 *
 * @returns {{ session: StoredSessionRecord; user: StoredUserRecord } | null}
 */
export function findSessionAndUser (
  arg0_db: DatabaseSync,
  arg1_cfg: ServerAuthConfig,
  arg2_raw_token: string
): { session: StoredSessionRecord; user: StoredUserRecord } | null {
  //Convert from parameters
  let cfg = arg1_cfg
  let db = arg0_db
  let raw_token = String(arg2_raw_token || '').trim()

  //Guard clauses
  if (!raw_token)
    return null

  //Declare local instance variables
  let now_ms = Date.now()
  let token_hash = hashSecretToken(`session:${raw_token}`, cfg.secrets.auth_secret)
  let sess_row = db.prepare(`
    SELECT id, user_id, token_hash, user_agent, ip_address, created_at, last_seen_at, expires_at
    FROM sessions
    WHERE token_hash = ?
    LIMIT 1
  `).get(token_hash) as any

  if (!sess_row)
    return null
  if (Number(sess_row.expires_at) <= now_ms) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sess_row.id)
    return null
  }

  let user = findUserById(db, String(sess_row.user_id))
  if (!user) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sess_row.id)
    return null
  }

  //Return statement
  return {
    session: {
      created_at: Number(sess_row.created_at),
      expires_at: Number(sess_row.expires_at),
      id: String(sess_row.id),
      ip_address: sess_row.ip_address ? String(sess_row.ip_address) : null,
      last_seen_at: Number(sess_row.last_seen_at),
      token_hash: String(sess_row.token_hash),
      user_agent: sess_row.user_agent ? String(sess_row.user_agent) : null,
      user_id: String(sess_row.user_id),
    },
    user: user,
  }
}


/**
 * Finds a user record by canonical lowercased e-mail address.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_email
 *
 * @returns {StoredUserRecord | null}
 */
export function findUserByEmail (arg0_db: DatabaseSync, arg1_email: string): StoredUserRecord | null {
  //Convert from parameters
  let db = arg0_db
  let email = arg1_email

  //Declare local instance variables
  let row = db.prepare('SELECT * FROM users WHERE email = ? LIMIT 1').get(email) as any

  //Return statement
  return row ? mapUserRow(row) : null
}


/**
 * Finds a user record by primary ID.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 *
 * @returns {StoredUserRecord | null}
 */
export function findUserById (arg0_db: DatabaseSync, arg1_user_id: string): StoredUserRecord | null {
  //Convert from parameters
  let db = arg0_db
  let user_id = arg1_user_id

  //Declare local instance variables
  let row = db.prepare('SELECT * FROM users WHERE id = ? LIMIT 1').get(user_id) as any

  //Return statement
  return row ? mapUserRow(row) : null
}


/**
 * Finds a user linked to a specific OAuth provider subject.
 *
 * @param {DatabaseSync} arg0_db
 * @param {'google'} arg1_provider
 * @param {string} arg2_subject
 *
 * @returns {StoredUserRecord | null}
 */
export function findUserByOAuthSubject (
  arg0_db: DatabaseSync,
  arg1_provider: 'google',
  arg2_subject: string
): StoredUserRecord | null {
  //Convert from parameters
  let db = arg0_db
  let provider = arg1_provider
  let subject = arg2_subject

  //Declare local instance variables
  let row = db.prepare(`
    SELECT u.*
    FROM oauth_identities oi
    INNER JOIN users u ON u.id = oi.user_id
    WHERE oi.provider = ? AND oi.provider_subject = ?
    LIMIT 1
  `).get(provider, subject) as any

  //Return statement
  return row ? mapUserRow(row) : null
}


/**
 * Returns the creation timestamp of the latest verification token issued for an e-mail and purpose.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_email
 * @param {VerificationPurpose} arg2_purpose
 *
 * @returns {number | null}
 */
export function getLatestVerificationCreatedAt (
  arg0_db: DatabaseSync,
  arg1_email: string,
  arg2_purpose: VerificationPurpose
): number | null {
  //Convert from parameters
  let db = arg0_db
  let email = arg1_email
  let purpose = arg2_purpose

  //Declare local instance variables
  let row = db.prepare(`
    SELECT created_at
    FROM verification_tokens
    WHERE target_email = ? AND purpose = ?
    ORDER BY created_at DESC
    LIMIT 1
  `).get(email, purpose) as any

  //Return statement
  return row ? Number(row.created_at) : null
}


/**
 * Opens (or returns cached) SQLite `DatabaseSync` instance for the accounts store and
 * ensures schema tables and indexes exist.
 *
 * @param {string} arg0_root_dir
 * @param {ServerAuthConfig} arg1_cfg
 *
 * @returns {DatabaseSync}
 */
export function getOrInitAuthDatabase (
  arg0_root_dir: string,
  arg1_cfg: ServerAuthConfig
): DatabaseSync {
  //Convert from parameters
  let cfg = arg1_cfg
  let root_dir = path.resolve(arg0_root_dir)

  //Declare local instance variables
  let db_dir = path.resolve(root_dir, cfg.store_dir)
  let db_path = path.join(db_dir, cfg.db_filename)
  let existing = db_instances.get(db_path)
  let now_ms = Date.now()

  //Function body
  if (existing) {
    if ((now_ms - existing.last_prune_ms) >= PRUNE_INTERVAL_MS) {
      existing.last_prune_ms = now_ms
      pruneExpiredAuthRecords(existing.db, now_ms)
    }
    return existing.db
  }

  fs.mkdirSync(db_dir, { recursive: true })
  let db = new DatabaseSync(db_path)
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec('PRAGMA busy_timeout = 5000;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      pending_email TEXT,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      role TEXT NOT NULL DEFAULT 'member',
      password_hash TEXT,
      email_verified_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_login_at INTEGER,
      last_ip TEXT,
      is_suspended INTEGER NOT NULL DEFAULT 0,
      suspended_reason TEXT,
      permission_grants TEXT NOT NULL DEFAULT '[]',
      permission_revokes TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS ip_rules (
      id TEXT PRIMARY KEY,
      ip_pattern TEXT NOT NULL UNIQUE,
      rule_type TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_by_user_id TEXT,
      created_by_email TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      hit_count INTEGER NOT NULL DEFAULT 0,
      last_hit_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS moderation_audit_log (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT,
      actor_email TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS role_definitions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      features_json TEXT NOT NULL DEFAULT '[]',
      allowed_layers_json TEXT NOT NULL DEFAULT '["*"]',
      max_concurrent_rasters INTEGER DEFAULT NULL,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      updated_by_email TEXT
    );

    CREATE TABLE IF NOT EXISTS queue_settings (
      id TEXT PRIMARY KEY,
      config_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      updated_by_email TEXT
    );

    CREATE TABLE IF NOT EXISTS oauth_identities (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      provider_subject TEXT NOT NULL,
      provider_email TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE(provider, provider_subject),
      UNIQUE(user_id, provider)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      user_agent TEXT,
      ip_address TEXT,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS verification_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL,
      target_email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      link_token_hash TEXT NOT NULL UNIQUE,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 6,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      consumed_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS oauth_states (
      state_hash TEXT PRIMARY KEY,
      mode TEXT NOT NULL,
      user_id TEXT,
      code_verifier TEXT NOT NULL,
      redirect_path TEXT NOT NULL,
      locale TEXT NOT NULL DEFAULT 'en-GB',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_verification_lookup ON verification_tokens(target_email, purpose, created_at);
    CREATE INDEX IF NOT EXISTS idx_oauth_identities_user ON oauth_identities(user_id);
    CREATE INDEX IF NOT EXISTS idx_ip_rules_type_exp ON ip_rules(rule_type, expires_at);
    CREATE INDEX IF NOT EXISTS idx_audit_log_created ON moderation_audit_log(created_at DESC);
  `)

  //Idempotent column migrations for existing `accounts.sqlite` databases
  let existing_cols = new Set<string>(
    (db.prepare('PRAGMA table_info(users)').all() as any[]).map((arg0_c) => String(arg0_c.name || ''))
  )
  let migrations: Array<[string, string]> = [
    ['last_ip', 'ALTER TABLE users ADD COLUMN last_ip TEXT'],
    ['is_suspended', 'ALTER TABLE users ADD COLUMN is_suspended INTEGER NOT NULL DEFAULT 0'],
    ['suspended_reason', 'ALTER TABLE users ADD COLUMN suspended_reason TEXT'],
    ['permission_grants', "ALTER TABLE users ADD COLUMN permission_grants TEXT NOT NULL DEFAULT '[]'"],
    ['permission_revokes', "ALTER TABLE users ADD COLUMN permission_revokes TEXT NOT NULL DEFAULT '[]'"],
  ]
  for (let i = 0; i < migrations.length; i++) {
    if (!existing_cols.has(migrations[i][0]))
      db.exec(migrations[i][1])
  }

  let existing_role_cols = new Set<string>(
    (db.prepare('PRAGMA table_info(role_definitions)').all() as any[]).map((arg0_c) => String(arg0_c.name || ''))
  )
  if (!existing_role_cols.has('max_concurrent_rasters'))
    db.exec('ALTER TABLE role_definitions ADD COLUMN max_concurrent_rasters INTEGER DEFAULT NULL')

  pruneExpiredAuthRecords(db, now_ms)
  db_instances.set(db_path, { db: db, last_prune_ms: now_ms })

  //Return statement
  return db
}


/**
 * Builds the safe client-facing account DTO for a stored user record.
 *
 * @param {DatabaseSync} arg0_db
 * @param {StoredUserRecord} arg1_user
 * @param {string} [arg2_config_dir]
 *
 * @returns {PublicUserAccount}
 */
export function getPublicUserAccount (
  arg0_db: DatabaseSync,
  arg1_user: StoredUserRecord,
  arg2_config_dir?: string
): PublicUserAccount {
  //Convert from parameters
  let config_dir = arg2_config_dir || path.resolve(process.cwd(), 'common')
  let db = arg0_db
  let user = arg1_user

  //Declare local instance variables
  let allowed_layers = computeEffectiveAllowedLayers(
    config_dir,
    user.role,
    user.permission_grants,
    user.permission_revokes,
    db
  )
  let effective_permissions = computeEffectivePermissions(
    config_dir,
    user.role,
    user.permission_grants,
    user.permission_revokes,
    db
  )
  let google_row = db.prepare(`
    SELECT provider_email
    FROM oauth_identities
    WHERE user_id = ? AND provider = 'google'
    LIMIT 1
  `).get(user.id) as any
  let is_owner = user.role === 'owner'
  let has_admin_access = is_owner || effective_permissions.includes('admin_dashboard')
  let can_bypass_queue = evaluateQueueBypassEligibility(config_dir, user, db).allowed
  let max_concurrent_rasters = computeEffectiveMaxConcurrentRasters(config_dir, user.role, db)
  let role_name = resolveEffectiveRoleName(config_dir, user.role, db)

  //Return statement
  return {
    allowed_layers: allowed_layers,
    avatar_url: user.avatar_url,
    can_bypass_queue: can_bypass_queue,
    created_at: user.created_at,
    display_name: user.display_name,
    effective_permissions: effective_permissions,
    email: user.email,
    email_verified: user.email_verified_at !== null,
    google_email: google_row?.provider_email ? String(google_row.provider_email) : null,
    google_linked: Boolean(google_row),
    has_admin_access: has_admin_access,
    has_password: Boolean(user.password_hash),
    id: user.id,
    is_owner: is_owner,
    last_login_at: user.last_login_at,
    max_concurrent_rasters: max_concurrent_rasters,
    pending_email: user.pending_email,
    role: user.role,
    role_name: role_name,
  }
}


/**
 * Links a Google OAuth identity to an existing user account.
 *
 * @param {DatabaseSync} arg0_db
 * @param {{ provider: 'google'; provider_email?: string | null; provider_subject: string; user_id: string }} arg1_options
 *
 * @returns {void}
 */
export function linkOAuthIdentity (
  arg0_db: DatabaseSync,
  arg1_options: {
    provider: 'google'
    provider_email?: string | null
    provider_subject: string
    user_id: string
  }
): void {
  //Convert from parameters
  let db = arg0_db
  let options = arg1_options

  //Declare local instance variables
  let id = generateRandomToken(16)
  let now_ms = Date.now()

  //Function body
  db.prepare(`
    INSERT INTO oauth_identities (id, user_id, provider, provider_subject, provider_email, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, provider) DO UPDATE SET
      provider_subject = excluded.provider_subject,
      provider_email = excluded.provider_email
  `).run(
    id,
    options.user_id,
    options.provider,
    options.provider_subject,
    options.provider_email || null,
    now_ms
  )
}


/**
 * Maps a raw SQLite row from `users` to a typed `StoredUserRecord`.
 *
 * @param {Record<string, any>} arg0_row
 *
 * @returns {StoredUserRecord}
 */
function mapUserRow (arg0_row: Record<string, any>): StoredUserRecord {
  //Convert from parameters
  let row = arg0_row

  //Declare local instance variables
  let parsePerms = (arg0_raw: any): string[] => {
    if (typeof arg0_raw !== 'string' || !arg0_raw.trim())
      return []
    try {
      let arr = JSON.parse(arg0_raw)
      return Array.isArray(arr) ? arr.map((arg0_v) => String(arg0_v || '').trim()).filter(Boolean) : []
    } catch {
      return []
    }
  }
  let raw_role = String(row.role || 'member').trim().toLowerCase()
  let role: StoredAccountRole = (isValidRoleIdFormat(raw_role) && raw_role !== 'default')
    ? (raw_role as StoredAccountRole)
    : 'member'

  //Return statement
  return {
    avatar_url: row.avatar_url ? String(row.avatar_url) : null,
    created_at: Number(row.created_at),
    display_name: String(row.display_name || ''),
    email: String(row.email || ''),
    email_verified_at: (row.email_verified_at !== null && row.email_verified_at !== undefined)
      ? Number(row.email_verified_at)
      : null,
    id: String(row.id),
    is_suspended: Boolean(row.is_suspended),
    last_ip: row.last_ip ? String(row.last_ip) : null,
    last_login_at: (row.last_login_at !== null && row.last_login_at !== undefined)
      ? Number(row.last_login_at)
      : null,
    password_hash: row.password_hash ? String(row.password_hash) : null,
    pending_email: row.pending_email ? String(row.pending_email) : null,
    permission_grants: parsePerms(row.permission_grants),
    permission_revokes: parsePerms(row.permission_revokes),
    role: role,
    suspended_reason: row.suspended_reason ? String(row.suspended_reason) : null,
    updated_at: Number(row.updated_at),
  }
}


/**
 * Prunes expired sessions, verification tokens, and OAuth states from SQLite.
 *
 * @param {DatabaseSync} arg0_db
 * @param {number} [arg1_now_ms]
 *
 * @returns {void}
 */
export function pruneExpiredAuthRecords (arg0_db: DatabaseSync, arg1_now_ms?: number): void {
  //Convert from parameters
  let db = arg0_db
  let now_ms = (arg1_now_ms !== undefined) ? arg1_now_ms : Date.now()

  //Function body
  try {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now_ms)
    db.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').run(now_ms)
    db.prepare('DELETE FROM verification_tokens WHERE expires_at <= ? OR (consumed_at IS NOT NULL AND consumed_at <= ?)').run(
      now_ms,
      now_ms - 86400000
    )
  } catch (arg0_err) {
    console.error('[AuthStore] Failed pruning expired records:', arg0_err)
  }
}


/**
 * Extends session expiry on a sliding window when remaining lifetime falls below the
 * configured refresh threshold.
 *
 * @param {DatabaseSync} arg0_db
 * @param {ServerAuthConfig} arg1_cfg
 * @param {StoredSessionRecord} arg2_session
 *
 * @returns {{ extended: boolean; expires_at: number }}
 */
export function touchAndRefreshSession (
  arg0_db: DatabaseSync,
  arg1_cfg: ServerAuthConfig,
  arg2_session: StoredSessionRecord
): { extended: boolean; expires_at: number } {
  //Convert from parameters
  let cfg = arg1_cfg
  let db = arg0_db
  let session = arg2_session

  //Declare local instance variables
  let now_ms = Date.now()
  let refresh_threshold_ms = cfg.session_refresh_threshold_days*86400000
  let remaining_ms = session.expires_at - now_ms

  //Function body
  if (remaining_ms < refresh_threshold_ms) {
    let next_expires_at = now_ms + cfg.session_ttl_days*86400000
    db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(
      now_ms,
      next_expires_at,
      session.id
    )
    return { extended: true, expires_at: next_expires_at }
  }

  if ((now_ms - session.last_seen_at) >= 300000)
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now_ms, session.id)

  //Return statement
  return { extended: false, expires_at: session.expires_at }
}


/**
 * Unlinks an OAuth provider identity from a user account.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 * @param {'google'} arg2_provider
 *
 * @returns {boolean}
 */
export function unlinkOAuthIdentity (
  arg0_db: DatabaseSync,
  arg1_user_id: string,
  arg2_provider: 'google'
): boolean {
  //Convert from parameters
  let db = arg0_db
  let provider = arg2_provider
  let user_id = arg1_user_id

  //Function body
  let res = db.prepare('DELETE FROM oauth_identities WHERE user_id = ? AND provider = ?').run(
    user_id,
    provider
  )

  //Return statement
  return Number(res.changes || 0) > 0
}


/**
 * Updates a user's profile picture URL (`avatar_url`) or clears it when `null`.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 * @param {string | null} arg2_avatar_url
 *
 * @returns {StoredUserRecord | null}
 */
export function updateUserAvatarUrl (
  arg0_db: DatabaseSync,
  arg1_user_id: string,
  arg2_avatar_url: string | null
): StoredUserRecord | null {
  //Convert from parameters
  let avatar_url = arg2_avatar_url
  let db = arg0_db
  let user_id = arg1_user_id

  //Declare local instance variables
  let now_ms = Date.now()

  //Function body
  db.prepare('UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?').run(
    avatar_url,
    now_ms,
    user_id
  )

  //Return statement
  return findUserById(db, user_id)
}


/**
 * Updates a user's display name (and optional avatar URL).
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 * @param {string} arg2_display_name
 * @param {string | null} [arg3_avatar_url]
 *
 * @returns {StoredUserRecord | null}
 */
export function updateUserDisplayName (
  arg0_db: DatabaseSync,
  arg1_user_id: string,
  arg2_display_name: string,
  arg3_avatar_url?: string | null
): StoredUserRecord | null {
  //Convert from parameters
  let avatar_url = arg3_avatar_url
  let db = arg0_db
  let display_name = arg2_display_name
  let user_id = arg1_user_id

  //Declare local instance variables
  let now_ms = Date.now()

  //Function body
  if (avatar_url !== undefined) {
    db.prepare('UPDATE users SET display_name = ?, avatar_url = ?, updated_at = ? WHERE id = ?').run(
      display_name,
      avatar_url,
      now_ms,
      user_id
    )
  } else {
    db.prepare('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?').run(
      display_name,
      now_ms,
      user_id
    )
  }

  //Return statement
  return findUserById(db, user_id)
}


/**
 * Updates a user's verified e-mail address and clears any pending e-mail change.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 * @param {string} arg2_new_email
 *
 * @returns {StoredUserRecord | null}
 */
export function updateUserEmailVerified (
  arg0_db: DatabaseSync,
  arg1_user_id: string,
  arg2_new_email: string
): StoredUserRecord | null {
  //Convert from parameters
  let db = arg0_db
  let new_email = arg2_new_email
  let user_id = arg1_user_id

  //Declare local instance variables
  let now_ms = Date.now()

  //Function body
  db.prepare(`
    UPDATE users
    SET email = ?, pending_email = NULL, email_verified_at = ?, updated_at = ?
    WHERE id = ?
  `).run(new_email, now_ms, now_ms, user_id)

  //Return statement
  return findUserById(db, user_id)
}


/**
 * Updates a user's password hash (or clears it when null).
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 * @param {string | null} arg2_password_hash
 *
 * @returns {StoredUserRecord | null}
 */
export function updateUserPasswordHash (
  arg0_db: DatabaseSync,
  arg1_user_id: string,
  arg2_password_hash: string | null
): StoredUserRecord | null {
  //Convert from parameters
  let db = arg0_db
  let password_hash = arg2_password_hash
  let user_id = arg1_user_id

  //Declare local instance variables
  let now_ms = Date.now()

  //Function body
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
    password_hash,
    now_ms,
    user_id
  )

  //Return statement
  return findUserById(db, user_id)
}


/**
 * Sets or clears a user's `pending_email` awaiting verification.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 * @param {string | null} arg2_pending_email
 *
 * @returns {StoredUserRecord | null}
 */
export function updateUserPendingEmail (
  arg0_db: DatabaseSync,
  arg1_user_id: string,
  arg2_pending_email: string | null
): StoredUserRecord | null {
  //Convert from parameters
  let db = arg0_db
  let pending_email = arg2_pending_email
  let user_id = arg1_user_id

  //Declare local instance variables
  let now_ms = Date.now()

  //Function body
  db.prepare('UPDATE users SET pending_email = ?, updated_at = ? WHERE id = ?').run(
    pending_email,
    now_ms,
    user_id
  )

  //Return statement
  return findUserById(db, user_id)
}


/**
 * Updates an unverified account's display name and password hash when re-registering
 * before e-mail verification completes.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 * @param {string} arg2_display_name
 * @param {string} arg3_password_hash
 *
 * @returns {StoredUserRecord | null}
 */
export function updateUnverifiedRegistration (
  arg0_db: DatabaseSync,
  arg1_user_id: string,
  arg2_display_name: string,
  arg3_password_hash: string
): StoredUserRecord | null {
  //Convert from parameters
  let db = arg0_db
  let display_name = arg2_display_name
  let password_hash = arg3_password_hash
  let user_id = arg1_user_id

  //Declare local instance variables
  let now_ms = Date.now()

  //Function body
  db.prepare(`
    UPDATE users
    SET display_name = ?, password_hash = ?, updated_at = ?
    WHERE id = ? AND email_verified_at IS NULL
  `).run(display_name, password_hash, now_ms, user_id)

  //Return statement
  return findUserById(db, user_id)
}
