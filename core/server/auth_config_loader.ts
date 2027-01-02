/**
 * Server-side loader for Dataview account & authentication configuration.
 *
 * Merges non-secret defaults from `common/defines/auth_defines.json5` with gitignored local
 * overrides (`auth.local`) and `DATAVIEW_*` environment variables, caching by file
 * mtime so config edits apply live without restarts.
 *
 * @module core/server/auth_config_loader
 */

import crypto from 'crypto'
import fs from 'fs'
import JSON5 from 'json5'
import path from 'path'
import type { AuthConfig, AuthEmailProvider } from '../framework/config/auth_types.ts'

export interface ServerAuthSecrets {
  auth_secret: string
  email_api_key: string
  email_webhook_secret: string
  google_client_secret: string
}

export interface ServerAuthConfig extends AuthConfig {
  secrets: ServerAuthSecrets
}

export interface PublicAuthCapabilities {
  avatar_max_bytes: number
  avatar_max_dimension: number
  email_delivery_mode: AuthEmailProvider
  google_enabled: boolean
  max_display_name_length: number
  max_password_length: number
  min_password_length: number
  verification_code_length: number
  verification_resend_cooldown_seconds: number
}

interface CachedAuthEntry {
  auth_mtime: number
  config: ServerAuthConfig
  secrets_mtime: number
}

let DEFAULT_AUTH_CONFIG: AuthConfig = {
  avatar_max_bytes: 524288,
  avatar_max_dimension: 512,
  db_filename: 'accounts.sqlite',
  email: {
    dev_expose_code_in_non_public: true,
    from_email: 'noreply@dataview.confoederatio.org',
    from_name: 'Confoederatio Dataview',
    mailgun_domain: '',
    mailgun_region: 'us',
    postmark_message_stream: 'outbound',
    provider: 'dev',
    reply_to: '',
    webhook_url: '',
  },
  google_oauth: {
    callback_path: '/api/auth/google/callback',
    client_id: '',
    enabled: true,
    scopes: ['openid', 'email', 'profile'],
  },
  max_display_name_length: 64,
  max_password_length: 128,
  min_password_length: 8,
  owner_emails: ['vf@confoederatio.org'],
  password_reset_ttl_minutes: 30,
  public_origin: 'https://dataview.confoederatio.org',
  rate_limit_auth_max_per_minute: 25,
  rate_limit_email_max_per_minute: 6,
  rate_limit_window_ms: 60000,
  secrets_file: 'auth.local',
  session_cookie_name: 'dataview_session',
  session_refresh_threshold_days: 7,
  session_ttl_days: 30,
  store_dir: 'data/0.socials/accounts',
  verification_code_length: 6,
  verification_code_ttl_minutes: 15,
  verification_max_attempts: 6,
  verification_resend_cooldown_seconds: 60,
}

let VALID_EMAIL_PROVIDERS = new Set<string>(['dev', 'mailgun', 'postmark', 'resend', 'webhook'])
let config_cache = new Map<string, CachedAuthEntry>()


/**
 * Clears all cached server authentication configurations.
 *
 * @returns {void}
 */
export function clearAuthConfigCache (): void {
  //Function body
  config_cache.clear()
}


/**
 * Ensures a persistent server HMAC pepper (`auth_secret`) exists in the gitignored
 * local secrets file (`auth.local`) when none was supplied via `auth.local` or
 * `DATAVIEW_AUTH_SECRET`. Preserves existing entries and comments when updating.
 *
 * @param {string} arg0_secrets_file
 *
 * @returns {{ mtime: number; secret: string }}
 */
function ensureAuthSecretInLocalFile (arg0_secrets_file: string): { mtime: number; secret: string } {
  //Convert from parameters
  let secrets_file = arg0_secrets_file

  //Declare local instance variables
  let generated = crypto.randomBytes(32).toString('hex')
  let next_content = ''

  //Function body
  try {
    if (fs.existsSync(secrets_file)) {
      let existing_raw = fs.readFileSync(secrets_file, 'utf-8')
      let existing_parsed: Record<string, any> = {}
      try {
        let parsed = JSON5.parse(existing_raw)
        if (parsed && typeof parsed === 'object')
          existing_parsed = parsed
      } catch {}

      let existing_secret = String(
        existing_parsed.auth_secret ||
        existing_parsed.secrets?.auth_secret ||
        ''
      ).trim()
      if (existing_secret.length >= 16) {
        let st_existing = fs.statSync(secrets_file)
        return { mtime: Math.round(st_existing.mtimeMs), secret: existing_secret }
      }

      let open_brace_idx = existing_raw.indexOf('{')
      if (open_brace_idx >= 0) {
        let eol = existing_raw.includes('\r\n') ? '\r\n' : '\n'
        let spliced = `${existing_raw.slice(0, open_brace_idx + 1)}${eol}  auth_secret: "${generated}",${existing_raw.slice(open_brace_idx + 1)}`
        try {
          let verify_parsed = JSON5.parse(spliced)
          if (verify_parsed && typeof verify_parsed === 'object' && verify_parsed.auth_secret === generated)
            next_content = spliced
        } catch {}
      }

      if (!next_content) {
        let merged_local = { auth_secret: generated, ...existing_parsed }
        next_content = `${JSON.stringify(merged_local, null, 2)}\n`
      }
    } else {
      fs.mkdirSync(path.dirname(secrets_file), { recursive: true })
      next_content = `{\n  auth_secret: "${generated}",\n}\n`
    }

    fs.writeFileSync(secrets_file, next_content, { encoding: 'utf-8', mode: 0o600 })
    let st = fs.statSync(secrets_file)
    return { mtime: Math.round(st.mtimeMs), secret: generated }
  } catch (arg0_err) {
    console.error(`[AuthConfig] Failed persisting auth_secret into ${secrets_file}:`, arg0_err)
    return { mtime: 0, secret: generated }
  }
}


/**
 * Computes safe client-facing capability flags from the loaded server auth config.
 *
 * @param {ServerAuthConfig} arg0_config
 *
 * @returns {PublicAuthCapabilities}
 */
export function getPublicAuthCapabilities (arg0_config: ServerAuthConfig): PublicAuthCapabilities {
  //Convert from parameters
  let config = arg0_config

  //Declare local instance variables
  let effective_email_mode: AuthEmailProvider = config.email.provider
  let google_enabled = Boolean(
    config.google_oauth.enabled &&
    config.google_oauth.client_id.trim().length > 0 &&
    config.secrets.google_client_secret.trim().length > 0
  )

  //Function body
  if (effective_email_mode !== 'dev') {
    let has_api_key = config.secrets.email_api_key.trim().length > 0
    let has_webhook = config.email.webhook_url.trim().length > 0
    if (effective_email_mode === 'webhook' && !has_webhook)
      effective_email_mode = 'dev'
    else if (effective_email_mode === 'mailgun' && (!has_api_key || !config.email.mailgun_domain.trim()))
      effective_email_mode = 'dev'
    else if ((effective_email_mode === 'resend' || effective_email_mode === 'postmark') && !has_api_key)
      effective_email_mode = 'dev'
  }

  //Return statement
  return {
    avatar_max_bytes: config.avatar_max_bytes,
    avatar_max_dimension: config.avatar_max_dimension,
    email_delivery_mode: effective_email_mode,
    google_enabled: google_enabled,
    max_display_name_length: config.max_display_name_length,
    max_password_length: config.max_password_length,
    min_password_length: config.min_password_length,
    verification_code_length: config.verification_code_length,
    verification_resend_cooldown_seconds: config.verification_resend_cooldown_seconds,
  }
}


/**
 * Reads an optional JSON5 file, returning an empty object when absent or invalid.
 *
 * @param {string} arg0_filepath
 *
 * @returns {{ mtime: number; parsed: Record<string, any> }}
 */
function readOptionalJson5File (arg0_filepath: string): { mtime: number; parsed: Record<string, any> } {
  //Convert from parameters
  let filepath = arg0_filepath

  //Guard clauses
  if (!fs.existsSync(filepath))
    return { mtime: 0, parsed: {} }

  //Function body
  try {
    let st = fs.statSync(filepath)
    let raw = fs.readFileSync(filepath, 'utf-8')
    let parsed = JSON5.parse(raw)
    if (parsed && typeof parsed === 'object')
      return { mtime: Math.round(st.mtimeMs), parsed: parsed }
  } catch (arg0_err) {
    console.error(`[AuthConfig] Failed reading ${filepath}:`, arg0_err)
  }

  //Return statement
  return { mtime: 0, parsed: {} }
}


/**
 * Loads and caches the merged server authentication configuration from `common/defines/auth_defines.json5`,
 * gitignored `auth.local`, and `DATAVIEW_*` environment variables.
 *
 * @param {string} arg0_config_dir
 * @param {string} arg1_root_dir
 *
 * @returns {ServerAuthConfig}
 */
export function loadServerAuthConfig (arg0_config_dir: string, arg1_root_dir: string): ServerAuthConfig {
  //Convert from parameters
  let config_dir = path.resolve(arg0_config_dir)
  let root_dir = path.resolve(arg1_root_dir)

  //Declare local instance variables
  let auth_file = path.join(config_dir, 'defines', 'auth_defines.json5')
  let cache_key = `${root_dir}::${config_dir}`
  let cached = config_cache.get(cache_key)
  let env = process.env

  //Function body
  let current_auth_mtime = 0
  try {
    if (fs.existsSync(auth_file))
      current_auth_mtime = Math.round(fs.statSync(auth_file).mtimeMs)
  } catch {}

  let probe_secrets_name = cached?.config.secrets_file || DEFAULT_AUTH_CONFIG.secrets_file
  let probe_secrets_file = path.resolve(root_dir, probe_secrets_name)
  let current_secrets_mtime = 0
  try {
    if (fs.existsSync(probe_secrets_file))
      current_secrets_mtime = Math.round(fs.statSync(probe_secrets_file).mtimeMs)
  } catch {}

  if (
    cached &&
    cached.auth_mtime === current_auth_mtime &&
    cached.secrets_mtime === current_secrets_mtime
  )
    return cached.config

  let base_read = readOptionalJson5File(auth_file)
  let base_obj = base_read.parsed
  let secrets_filename = typeof base_obj.secrets_file === 'string' && base_obj.secrets_file.trim()
    ? base_obj.secrets_file.trim()
    : DEFAULT_AUTH_CONFIG.secrets_file
  let secrets_file = path.resolve(root_dir, secrets_filename)
  let secrets_read = readOptionalJson5File(secrets_file)
  let local_obj = secrets_read.parsed

  let raw_email = {
    ...DEFAULT_AUTH_CONFIG.email,
    ...(base_obj.email && typeof base_obj.email === 'object' ? base_obj.email : {}),
    ...(local_obj.email && typeof local_obj.email === 'object' ? local_obj.email : {}),
  }
  let raw_google = {
    ...DEFAULT_AUTH_CONFIG.google_oauth,
    ...(base_obj.google_oauth && typeof base_obj.google_oauth === 'object' ? base_obj.google_oauth : {}),
    ...(local_obj.google_oauth && typeof local_obj.google_oauth === 'object' ? local_obj.google_oauth : {}),
  }

  let env_provider = String(env.DATAVIEW_EMAIL_PROVIDER || raw_email.provider || 'dev').trim().toLowerCase()
  let email_provider: AuthEmailProvider = VALID_EMAIL_PROVIDERS.has(env_provider)
    ? (env_provider as AuthEmailProvider)
    : 'dev'
  let mailgun_region_raw = String(env.DATAVIEW_MAILGUN_REGION || raw_email.mailgun_region || 'us').trim().toLowerCase()
  let mailgun_region: 'eu' | 'us' = (mailgun_region_raw === 'eu') ? 'eu' : 'us'

  let store_dir = String(
    env.DATAVIEW_AUTH_STORE_DIR ||
    local_obj.store_dir ||
    base_obj.store_dir ||
    DEFAULT_AUTH_CONFIG.store_dir
  ).trim()
  let raw_auth_secret = String(
    env.DATAVIEW_AUTH_SECRET ||
    local_obj.auth_secret ||
    local_obj.secrets?.auth_secret ||
    ''
  ).trim()
  let auth_secret = raw_auth_secret
  let secrets_mtime = secrets_read.mtime
  if (auth_secret.length < 16) {
    let persisted = ensureAuthSecretInLocalFile(secrets_file)
    auth_secret = persisted.secret
    if (persisted.mtime > 0)
      secrets_mtime = persisted.mtime
  }

  let email_api_key = String(
    env.DATAVIEW_EMAIL_API_KEY ||
    env.DATAVIEW_RESEND_API_KEY ||
    env.DATAVIEW_POSTMARK_TOKEN ||
    env.DATAVIEW_MAILGUN_API_KEY ||
    local_obj.email_api_key ||
    local_obj.email?.api_key ||
    local_obj.secrets?.email_api_key ||
    ''
  ).trim()
  let email_webhook_secret = String(
    env.DATAVIEW_EMAIL_WEBHOOK_SECRET ||
    local_obj.email_webhook_secret ||
    local_obj.email?.webhook_secret ||
    local_obj.secrets?.email_webhook_secret ||
    ''
  ).trim()
  let google_client_id = String(
    env.DATAVIEW_GOOGLE_CLIENT_ID ||
    local_obj.google_client_id ||
    raw_google.client_id ||
    ''
  ).trim()
  let google_client_secret = String(
    env.DATAVIEW_GOOGLE_CLIENT_SECRET ||
    local_obj.google_client_secret ||
    local_obj.google_oauth?.client_secret ||
    local_obj.secrets?.google_client_secret ||
    ''
  ).trim()

  let raw_owner_emails: string[] = []
  let addOwnerEmail = (arg0_raw: any) => {
    let cleaned = String(arg0_raw || '').trim().toLowerCase()
    if (cleaned && cleaned.includes('@') && !raw_owner_emails.includes(cleaned))
      raw_owner_emails.push(cleaned)
  }
  let base_owners = Array.isArray(base_obj.owner_emails) ? base_obj.owner_emails : DEFAULT_AUTH_CONFIG.owner_emails
  for (let i = 0; i < base_owners.length; i++)
    addOwnerEmail(base_owners[i])
  if (Array.isArray(local_obj.owner_emails)) {
    for (let i = 0; i < local_obj.owner_emails.length; i++)
      addOwnerEmail(local_obj.owner_emails[i])
  }
  if (typeof env.DATAVIEW_OWNER_EMAILS === 'string' && env.DATAVIEW_OWNER_EMAILS.trim()) {
    let env_parts = env.DATAVIEW_OWNER_EMAILS.split(',')
    for (let i = 0; i < env_parts.length; i++)
      addOwnerEmail(env_parts[i])
  }

  let merged: ServerAuthConfig = {
    avatar_max_bytes: Math.max(32768, Math.min(5242880, Math.trunc(Number(base_obj.avatar_max_bytes) || DEFAULT_AUTH_CONFIG.avatar_max_bytes))),
    avatar_max_dimension: Math.max(64, Math.min(2048, Math.trunc(Number(base_obj.avatar_max_dimension) || DEFAULT_AUTH_CONFIG.avatar_max_dimension))),
    db_filename: String(local_obj.db_filename || base_obj.db_filename || DEFAULT_AUTH_CONFIG.db_filename).trim(),
    email: {
      dev_expose_code_in_non_public: Boolean(
        raw_email.dev_expose_code_in_non_public !== undefined
          ? raw_email.dev_expose_code_in_non_public
          : DEFAULT_AUTH_CONFIG.email.dev_expose_code_in_non_public
      ),
      from_email: String(env.DATAVIEW_EMAIL_FROM || raw_email.from_email || DEFAULT_AUTH_CONFIG.email.from_email).trim(),
      from_name: String(env.DATAVIEW_EMAIL_FROM_NAME || raw_email.from_name || DEFAULT_AUTH_CONFIG.email.from_name).trim(),
      mailgun_domain: String(env.DATAVIEW_MAILGUN_DOMAIN || raw_email.mailgun_domain || '').trim(),
      mailgun_region: mailgun_region,
      postmark_message_stream: String(
        env.DATAVIEW_POSTMARK_STREAM ||
        raw_email.postmark_message_stream ||
        DEFAULT_AUTH_CONFIG.email.postmark_message_stream
      ).trim(),
      provider: email_provider,
      reply_to: String(env.DATAVIEW_EMAIL_REPLY_TO || raw_email.reply_to || '').trim(),
      webhook_url: String(env.DATAVIEW_EMAIL_WEBHOOK_URL || raw_email.webhook_url || '').trim(),
    },
    google_oauth: {
      callback_path: String(raw_google.callback_path || DEFAULT_AUTH_CONFIG.google_oauth.callback_path).trim(),
      client_id: google_client_id,
      enabled: raw_google.enabled !== false,
      scopes: Array.isArray(raw_google.scopes) && raw_google.scopes.length > 0
        ? raw_google.scopes.map((arg0_s: any) => String(arg0_s).trim()).filter(Boolean)
        : [...DEFAULT_AUTH_CONFIG.google_oauth.scopes],
    },
    max_display_name_length: Math.max(16, Math.min(120, Math.trunc(Number(base_obj.max_display_name_length) || DEFAULT_AUTH_CONFIG.max_display_name_length))),
    max_password_length: Math.max(32, Math.min(256, Math.trunc(Number(base_obj.max_password_length) || DEFAULT_AUTH_CONFIG.max_password_length))),
    min_password_length: Math.max(8, Math.min(64, Math.trunc(Number(base_obj.min_password_length) || DEFAULT_AUTH_CONFIG.min_password_length))),
    owner_emails: raw_owner_emails,
    password_reset_ttl_minutes: Math.max(5, Math.min(120, Math.trunc(Number(base_obj.password_reset_ttl_minutes) || DEFAULT_AUTH_CONFIG.password_reset_ttl_minutes))),
    public_origin: String(
      env.DATAVIEW_AUTH_PUBLIC_ORIGIN ||
      local_obj.public_origin ||
      base_obj.public_origin ||
      DEFAULT_AUTH_CONFIG.public_origin
    ).trim().replace(/\/+$/, ''),
    rate_limit_auth_max_per_minute: Math.max(5, Math.min(300, Math.trunc(Number(base_obj.rate_limit_auth_max_per_minute) || DEFAULT_AUTH_CONFIG.rate_limit_auth_max_per_minute))),
    rate_limit_email_max_per_minute: Math.max(2, Math.min(60, Math.trunc(Number(base_obj.rate_limit_email_max_per_minute) || DEFAULT_AUTH_CONFIG.rate_limit_email_max_per_minute))),
    rate_limit_window_ms: Math.max(10000, Math.min(3600000, Math.trunc(Number(base_obj.rate_limit_window_ms) || DEFAULT_AUTH_CONFIG.rate_limit_window_ms))),
    secrets: {
      auth_secret: auth_secret,
      email_api_key: email_api_key,
      email_webhook_secret: email_webhook_secret,
      google_client_secret: google_client_secret,
    },
    secrets_file: secrets_filename,
    session_cookie_name: String(base_obj.session_cookie_name || DEFAULT_AUTH_CONFIG.session_cookie_name).trim(),
    session_refresh_threshold_days: Math.max(1, Math.min(30, Math.trunc(Number(base_obj.session_refresh_threshold_days) || DEFAULT_AUTH_CONFIG.session_refresh_threshold_days))),
    session_ttl_days: Math.max(1, Math.min(365, Math.trunc(Number(base_obj.session_ttl_days) || DEFAULT_AUTH_CONFIG.session_ttl_days))),
    store_dir: store_dir,
    verification_code_length: Math.max(6, Math.min(8, Math.trunc(Number(base_obj.verification_code_length) || DEFAULT_AUTH_CONFIG.verification_code_length))),
    verification_code_ttl_minutes: Math.max(5, Math.min(120, Math.trunc(Number(base_obj.verification_code_ttl_minutes) || DEFAULT_AUTH_CONFIG.verification_code_ttl_minutes))),
    verification_max_attempts: Math.max(3, Math.min(20, Math.trunc(Number(base_obj.verification_max_attempts) || DEFAULT_AUTH_CONFIG.verification_max_attempts))),
    verification_resend_cooldown_seconds: Math.max(15, Math.min(600, Math.trunc(Number(base_obj.verification_resend_cooldown_seconds) || DEFAULT_AUTH_CONFIG.verification_resend_cooldown_seconds))),
  }

  config_cache.set(cache_key, {
    auth_mtime: base_read.mtime,
    config: merged,
    secrets_mtime: secrets_mtime,
  })

  //Return statement
  return merged
}
