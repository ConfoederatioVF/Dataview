/**
 * Shared pure TypeScript configuration interfaces for Dataview authentication
 * (safe for both Node server modules and browser Vite bundles).
 *
 * @module core/framework/config/auth_types
 */

export type AuthEmailProvider = 'dev' | 'mailgun' | 'postmark' | 'resend' | 'webhook'

export interface AuthEmailConfig {
  dev_expose_code_in_non_public: boolean
  from_email: string
  from_name: string
  mailgun_domain: string
  mailgun_region: 'eu' | 'us'
  postmark_message_stream: string
  provider: AuthEmailProvider
  reply_to: string
  webhook_url: string
}

export interface AuthGoogleOAuthConfig {
  callback_path: string
  client_id: string
  enabled: boolean
  scopes: string[]
}

export interface AuthConfig {
  avatar_max_bytes: number
  avatar_max_dimension: number
  db_filename: string
  email: AuthEmailConfig
  google_oauth: AuthGoogleOAuthConfig
  max_display_name_length: number
  max_password_length: number
  min_password_length: number
  owner_emails: string[]
  password_reset_ttl_minutes: number
  public_origin: string
  rate_limit_auth_max_per_minute: number
  rate_limit_email_max_per_minute: number
  rate_limit_window_ms: number
  secrets_file: string
  session_cookie_name: string
  session_refresh_threshold_days: number
  session_ttl_days: number
  store_dir: string
  verification_code_length: number
  verification_code_ttl_minutes: number
  verification_max_attempts: number
  verification_resend_cooldown_seconds: number
}
