/**
 * Direct Google OAuth 2.0 + OIDC PKCE integration using native `fetch` (zero external deps).
 *
 * @module core/server/auth_google_oauth
 */

import type { ServerAuthConfig } from './auth_config_loader.ts'
import { generatePkceChallenge, normaliseEmailAddress } from './auth_crypto.ts'

export interface GoogleUserProfile {
  avatar_url: string | null
  display_name: string
  email: string
  email_verified: boolean
  subject: string
}

let GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
let GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
let GOOGLE_USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo'
let OAUTH_FETCH_TIMEOUT_MS = 12000


/**
 * Builds the Google OAuth 2.0 authorization redirect URL with PKCE S256 and CSRF state.
 *
 * @param {{ code_verifier: string; config: ServerAuthConfig; redirect_uri: string; state: string }} arg0_options
 *
 * @returns {string}
 */
export function buildGoogleAuthorizationUrl (arg0_options: {
  code_verifier: string
  config: ServerAuthConfig
  redirect_uri: string
  state: string
}): string {
  //Convert from parameters
  let code_verifier = arg0_options.code_verifier
  let config = arg0_options.config
  let redirect_uri = arg0_options.redirect_uri
  let state = arg0_options.state

  //Declare local instance variables
  let params = new URLSearchParams({
    access_type: 'online',
    client_id: config.google_oauth.client_id,
    code_challenge: generatePkceChallenge(code_verifier),
    code_challenge_method: 'S256',
    prompt: 'select_account',
    redirect_uri: redirect_uri,
    response_type: 'code',
    scope: config.google_oauth.scopes.join(' '),
    state: state,
  })

  //Return statement
  return `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`
}


/**
 * Exchanges a Google OAuth authorization code for an access token and fetches the
 * verified Google OIDC user profile.
 *
 * @param {{ code: string; code_verifier: string; config: ServerAuthConfig; redirect_uri: string }} arg0_options
 *
 * @returns {Promise<{ error?: string; ok: boolean; profile?: GoogleUserProfile }>}
 */
export async function exchangeGoogleOAuthCodeAsync (arg0_options: {
  code: string
  code_verifier: string
  config: ServerAuthConfig
  redirect_uri: string
}): Promise<{ error?: string; ok: boolean; profile?: GoogleUserProfile }> {
  //Convert from parameters
  let code = arg0_options.code
  let code_verifier = arg0_options.code_verifier
  let config = arg0_options.config
  let redirect_uri = arg0_options.redirect_uri

  //Function body
  try {
    let token_form = new URLSearchParams({
      client_id: config.google_oauth.client_id,
      client_secret: config.secrets.google_client_secret,
      code: code,
      code_verifier: code_verifier,
      grant_type: 'authorization_code',
      redirect_uri: redirect_uri,
    })

    let token_res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      body: token_form.toString(),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      method: 'POST',
      signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
    })

    if (!token_res.ok) {
      let err_body = ''
      try {
        err_body = (await token_res.text()).slice(0, 240)
      } catch {}
      console.error(`[AuthGoogle] Token exchange failed (${token_res.status}): ${err_body}`)
      return { error: 'google_token_exchange_failed', ok: false }
    }

    let token_json = (await token_res.json()) as Record<string, any>
    let access_token = String(token_json?.access_token || '').trim()
    if (!access_token)
      return { error: 'google_token_missing', ok: false }

    let userinfo_res = await fetch(GOOGLE_USERINFO_ENDPOINT, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${access_token}`,
      },
      method: 'GET',
      signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
    })

    if (!userinfo_res.ok) {
      console.error(`[AuthGoogle] UserInfo fetch failed (${userinfo_res.status}).`)
      return { error: 'google_userinfo_failed', ok: false }
    }

    let info = (await userinfo_res.json()) as Record<string, any>
    let subject = String(info?.sub || '').trim()
    let email = normaliseEmailAddress(String(info?.email || ''))
    let email_verified = info?.email_verified === true || info?.email_verified === 'true'
    let display_name = String(info?.name || info?.given_name || '').trim()
    let avatar_url = (typeof info?.picture === 'string' && info.picture.startsWith('https://'))
      ? info.picture.slice(0, 512)
      : null

    if (!subject || !email)
      return { error: 'google_profile_incomplete', ok: false }
    if (!email_verified)
      return { error: 'google_email_unverified', ok: false }

    //Return statement
    return {
      ok: true,
      profile: {
        avatar_url: avatar_url,
        display_name: display_name,
        email: email,
        email_verified: true,
        subject: subject,
      },
    }
  } catch (arg0_err) {
    console.error('[AuthGoogle] Unexpected error during OAuth exchange:', arg0_err)
    return { error: 'google_network_error', ok: false }
  }
}
