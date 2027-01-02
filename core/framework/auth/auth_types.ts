/**
 * Client-side TypeScript interfaces for Dataview user accounts and authentication flows.
 *
 * @module core/framework/auth/auth_types
 */

export type AuthAccountRole = 'member' | 'owner' | (string & {})
export type AuthEmailDeliveryMode = 'dev' | 'mailgun' | 'postmark' | 'resend' | 'webhook'

export interface AuthUser {
  allowed_layers?: string[]
  avatar_url: string | null
  can_bypass_queue?: boolean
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
  max_concurrent_rasters?: number | null
  pending_email: string | null
  role: AuthAccountRole
  role_name?: string
}

export interface AuthCapabilities {
  avatar_max_bytes: number
  avatar_max_dimension: number
  email_delivery_mode: AuthEmailDeliveryMode
  google_enabled: boolean
  max_display_name_length: number
  max_password_length: number
  min_password_length: number
  verification_code_length: number
  verification_resend_cooldown_seconds: number
}

export interface AuthDevPreview {
  code?: string
  link?: string
}

export interface AuthSessionResponse {
  authenticated: boolean
  config: AuthCapabilities
  guest_allowed_layers?: string[]
  guest_max_concurrent_rasters?: number | null
  guest_role_name?: string
  user: AuthUser | null
}

export interface AuthApiResult {
  code?: string
  dev_preview?: AuthDevPreview
  email?: string
  error?: string
  ok: boolean
  pending_email?: string
  purpose?: 'change_email' | 'verify_email'
  requires_signin?: boolean
  requires_verification?: boolean
  retry_after_seconds?: number
  user?: AuthUser | null
}

export interface AuthBannerState {
  code: string
  kind: 'error' | 'info' | 'success'
  message?: string
}

export interface AuthPendingUrlAction {
  resetToken?: string
  verifyToken?: string
}
