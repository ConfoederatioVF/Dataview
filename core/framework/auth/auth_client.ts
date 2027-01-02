/**
 * Typed HTTP client wrappers for Dataview `/api/auth/*` endpoints.
 *
 * @module core/framework/auth/auth_client
 */

import { getDefaultMaxConcurrentRasters } from '../config/permissions.ts'
import type {
  AuthApiResult,
  AuthCapabilities,
  AuthSessionResponse,
} from './auth_types.ts'

let DEFAULT_CAPABILITIES: AuthCapabilities = {
  avatar_max_bytes: 524288,
  avatar_max_dimension: 512,
  email_delivery_mode: 'dev',
  google_enabled: false,
  max_display_name_length: 64,
  max_password_length: 128,
  min_password_length: 8,
  verification_code_length: 6,
  verification_resend_cooldown_seconds: 60,
}


/**
 * Builds the Google OAuth start navigation URL for either sign-in or account linking.
 *
 * @param {'link' | 'login'} arg0_mode
 * @param {string} [arg1_locale]
 *
 * @returns {string}
 */
export function buildGoogleStartUrl (
  arg0_mode: 'link' | 'login',
  arg1_locale?: string
): string {
  //Convert from parameters
  let locale = arg1_locale || 'en-GB'
  let mode = arg0_mode

  //Declare local instance variables
  let params = new URLSearchParams({
    locale: locale,
    mode: mode,
  })

  //Return statement
  return `/api/auth/google/start?${params.toString()}`
}


/**
 * Cancels a pending e-mail address change on the signed-in account.
 *
 * @returns {Promise<AuthApiResult>}
 */
export function cancelPendingEmailChangeAsync (): Promise<AuthApiResult> {
  //Return statement
  return postAuthJsonAsync('/api/auth/account/email/cancel', {})
}


/**
 * Sets or changes the signed-in account's password.
 *
 * @param {{ current_password?: string; new_password: string }} arg0_payload
 *
 * @returns {Promise<AuthApiResult>}
 */
export function changeAccountPasswordAsync (arg0_payload: {
  current_password?: string
  new_password: string
}): Promise<AuthApiResult> {
  //Convert from parameters
  let payload = arg0_payload

  //Return statement
  return postAuthJsonAsync('/api/auth/account/password', payload)
}


/**
 * Removes the signed-in user's uploaded profile picture.
 *
 * @returns {Promise<AuthApiResult>}
 */
export async function deleteAccountAvatarAsync (): Promise<AuthApiResult> {
  //Function body
  try {
    let response = await fetch('/api/auth/account/avatar', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      method: 'DELETE',
    })
    let parsed: Record<string, any> = {}
    try {
      parsed = (await response.json()) as Record<string, any>
    } catch {}

    if (!response.ok) {
      return {
        code: typeof parsed.code === 'string' ? parsed.code : 'REQUEST_FAILED',
        error: typeof parsed.error === 'string' ? parsed.error : `Request failed (HTTP ${response.status}).`,
        ok: false,
      }
    }

    //Return statement
    return {
      ...(parsed as AuthApiResult),
      ok: true,
    }
  } catch {
    return {
      code: 'NETWORK_ERROR',
      error: 'Unable to reach the Dataview authentication server.',
      ok: false,
    }
  }
}


/**
 * Permanently deletes the signed-in user's account after password or e-mail confirmation.
 *
 * @param {{ confirm_email?: string; current_password?: string }} arg0_payload
 *
 * @returns {Promise<AuthApiResult>}
 */
export function deleteAccountAsync (arg0_payload: {
  confirm_email?: string
  current_password?: string
}): Promise<AuthApiResult> {
  //Convert from parameters
  let payload = arg0_payload

  //Return statement
  return postAuthJsonAsync('/api/auth/account/delete', payload)
}


/**
 * Fetches the current authentication session and server auth capabilities.
 *
 * @returns {Promise<AuthSessionResponse>}
 */
export async function fetchAuthSessionAsync (): Promise<AuthSessionResponse> {
  //Declare local instance variables
  let default_guest_max_rasters = getDefaultMaxConcurrentRasters('default')

  //Function body
  try {
    let response = await fetch('/api/auth/session', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      method: 'GET',
    })
    if (!response.ok) {
      return {
        authenticated: false,
        config: { ...DEFAULT_CAPABILITIES },
        guest_allowed_layers: ['*'],
        guest_max_concurrent_rasters: default_guest_max_rasters,
        guest_role_name: 'Guest',
        user: null,
      }
    }
    let data = (await response.json()) as Partial<AuthSessionResponse>
    let resolved_guest_max = (data.guest_max_concurrent_rasters === undefined)
      ? default_guest_max_rasters
      : ((data.guest_max_concurrent_rasters === null)
        ? null
        : (Number.isFinite(Number(data.guest_max_concurrent_rasters))
          ? Math.max(0, Math.trunc(Number(data.guest_max_concurrent_rasters)))
          : default_guest_max_rasters))
    return {
      authenticated: Boolean(data.authenticated && data.user),
      config: {
        ...DEFAULT_CAPABILITIES,
        ...(data.config || {}),
      },
      guest_allowed_layers: Array.isArray(data.guest_allowed_layers) ? data.guest_allowed_layers : ['*'],
      guest_max_concurrent_rasters: resolved_guest_max,
      guest_role_name: (typeof data.guest_role_name === 'string' && data.guest_role_name.trim()) ? data.guest_role_name.trim() : 'Guest',
      user: data.user || null,
    }
  } catch {
    return {
      authenticated: false,
      config: { ...DEFAULT_CAPABILITIES },
      guest_allowed_layers: ['*'],
      guest_max_concurrent_rasters: default_guest_max_rasters,
      guest_role_name: 'Guest',
      user: null,
    }
  }
}


/**
 * Requests a password reset code and link for an e-mail address.
 *
 * @param {{ email: string; locale?: string }} arg0_payload
 *
 * @returns {Promise<AuthApiResult>}
 */
export function forgotPasswordAsync (arg0_payload: {
  email: string
  locale?: string
}): Promise<AuthApiResult> {
  //Convert from parameters
  let payload = arg0_payload

  //Return statement
  return postAuthJsonAsync('/api/auth/forgot-password', payload)
}


/**
 * Signs into an existing verified account with e-mail and password.
 *
 * @param {{ email: string; password: string }} arg0_payload
 *
 * @returns {Promise<AuthApiResult>}
 */
export function loginWithEmailAsync (arg0_payload: {
  email: string
  password: string
}): Promise<AuthApiResult> {
  //Convert from parameters
  let payload = arg0_payload

  //Return statement
  return postAuthJsonAsync('/api/auth/login', payload)
}


/**
 * Signs out of the current session and clears the session cookie.
 *
 * @returns {Promise<AuthApiResult>}
 */
export function logoutAccountAsync (): Promise<AuthApiResult> {
  //Return statement
  return postAuthJsonAsync('/api/auth/logout', {})
}


/**
 * Shared JSON request helper for `/api/auth/*` endpoints.
 *
 * @param {string} arg0_url
 * @param {Record<string, any>} arg1_body
 * @param {'PATCH' | 'POST'} [arg2_method]
 *
 * @returns {Promise<AuthApiResult>}
 */
async function postAuthJsonAsync (
  arg0_url: string,
  arg1_body: Record<string, any>,
  arg2_method?: 'PATCH' | 'POST'
): Promise<AuthApiResult> {
  //Convert from parameters
  let body = arg1_body
  let method = arg2_method || 'POST'
  let url = arg0_url

  //Function body
  try {
    let response = await fetch(url, {
      body: JSON.stringify(body),
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      method: method,
    })

    let parsed: Record<string, any> = {}
    try {
      parsed = (await response.json()) as Record<string, any>
    } catch {}

    if (!response.ok) {
      return {
        code: typeof parsed.code === 'string' ? parsed.code : 'REQUEST_FAILED',
        email: typeof parsed.email === 'string' ? parsed.email : undefined,
        error: typeof parsed.error === 'string' ? parsed.error : `Request failed (HTTP ${response.status}).`,
        ok: false,
        retry_after_seconds: typeof parsed.retry_after_seconds === 'number' ? parsed.retry_after_seconds : undefined,
      }
    }

    //Return statement
    return {
      ...(parsed as AuthApiResult),
      ok: true,
    }
  } catch {
    return {
      code: 'NETWORK_ERROR',
      error: 'Unable to reach the Dataview authentication server.',
      ok: false,
    }
  }
}


/**
 * Registers a new account with e-mail and password and dispatches a verification e-mail.
 *
 * @param {{ display_name?: string; email: string; locale?: string; password: string }} arg0_payload
 *
 * @returns {Promise<AuthApiResult>}
 */
export function registerWithEmailAsync (arg0_payload: {
  display_name?: string
  email: string
  locale?: string
  password: string
}): Promise<AuthApiResult> {
  //Convert from parameters
  let payload = arg0_payload

  //Return statement
  return postAuthJsonAsync('/api/auth/register', payload)
}


/**
 * Requests a verified e-mail address change for the signed-in account.
 *
 * @param {{ current_password?: string; locale?: string; new_email: string }} arg0_payload
 *
 * @returns {Promise<AuthApiResult>}
 */
export function requestEmailChangeAsync (arg0_payload: {
  current_password?: string
  locale?: string
  new_email: string
}): Promise<AuthApiResult> {
  //Convert from parameters
  let payload = arg0_payload

  //Return statement
  return postAuthJsonAsync('/api/auth/account/email', payload)
}


/**
 * Resends a verification e-mail for registration or pending e-mail change.
 *
 * @param {{ email?: string; locale?: string; purpose?: 'change_email' | 'verify_email' }} arg0_payload
 *
 * @returns {Promise<AuthApiResult>}
 */
export function resendVerificationEmailAsync (arg0_payload: {
  email?: string
  locale?: string
  purpose?: 'change_email' | 'verify_email'
}): Promise<AuthApiResult> {
  //Convert from parameters
  let payload = arg0_payload

  //Return statement
  return postAuthJsonAsync('/api/auth/resend-verification', payload)
}


/**
 * Completes a password reset using either a 6-digit code or clickable link token.
 *
 * @param {{ code?: string; email?: string; new_password: string; token?: string }} arg0_payload
 *
 * @returns {Promise<AuthApiResult>}
 */
export function resetPasswordAsync (arg0_payload: {
  code?: string
  email?: string
  new_password: string
  token?: string
}): Promise<AuthApiResult> {
  //Convert from parameters
  let payload = arg0_payload

  //Return statement
  return postAuthJsonAsync('/api/auth/reset-password', payload)
}


/**
 * Unlinks the connected Google identity from the signed-in account.
 *
 * @returns {Promise<AuthApiResult>}
 */
export function unlinkGoogleAccountAsync (): Promise<AuthApiResult> {
  //Return statement
  return postAuthJsonAsync('/api/auth/account/google/unlink', {})
}


/**
 * Updates the signed-in user's display name.
 *
 * @param {{ display_name: string }} arg0_payload
 *
 * @returns {Promise<AuthApiResult>}
 */
export function updateAccountProfileAsync (arg0_payload: {
  display_name: string
}): Promise<AuthApiResult> {
  //Convert from parameters
  let payload = arg0_payload

  //Return statement
  return postAuthJsonAsync('/api/auth/account/profile', payload, 'PATCH')
}


/**
 * Uploads a validated profile picture binary (`<= 512 kB`, `<= 512x512 px`) for the signed-in user.
 *
 * @param {Blob} arg0_blob
 * @param {string} arg1_content_type
 *
 * @returns {Promise<AuthApiResult>}
 */
export async function uploadAccountAvatarAsync (
  arg0_blob: Blob,
  arg1_content_type: string
): Promise<AuthApiResult> {
  //Convert from parameters
  let blob = arg0_blob
  let content_type = arg1_content_type || blob.type || 'image/webp'

  //Function body
  try {
    let response = await fetch('/api/auth/account/avatar', {
      body: blob,
      cache: 'no-store',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': content_type,
      },
      method: 'POST',
    })
    let parsed: Record<string, any> = {}
    try {
      parsed = (await response.json()) as Record<string, any>
    } catch {}

    if (!response.ok) {
      return {
        code: typeof parsed.code === 'string' ? parsed.code : 'REQUEST_FAILED',
        error: typeof parsed.error === 'string' ? parsed.error : `Request failed (HTTP ${response.status}).`,
        ok: false,
      }
    }

    //Return statement
    return {
      ...(parsed as AuthApiResult),
      ok: true,
    }
  } catch {
    return {
      code: 'NETWORK_ERROR',
      error: 'Unable to reach the Dataview authentication server.',
      ok: false,
    }
  }
}


/**
 * Verifies an e-mail address via either a 6-digit code or a clickable verification link token.
 *
 * @param {{ code?: string; email?: string; purpose?: 'change_email' | 'verify_email'; token?: string }} arg0_payload
 *
 * @returns {Promise<AuthApiResult>}
 */
export function verifyEmailAsync (arg0_payload: {
  code?: string
  email?: string
  purpose?: 'change_email' | 'verify_email'
  token?: string
}): Promise<AuthApiResult> {
  //Convert from parameters
  let payload = arg0_payload

  //Return statement
  return postAuthJsonAsync('/api/auth/verify-email', payload)
}
