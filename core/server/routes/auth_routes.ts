/**
 * HTTP route handlers for Dataview account registration, e-mail verification,
 * Google OAuth 2.0 sign-in/linking, password reset, and session lifecycle.
 *
 * Endpoints under `/api/auth/*`:
 * - `GET  /api/auth/session`
 * - `POST /api/auth/register`
 * - `POST /api/auth/verify-email`
 * - `POST /api/auth/resend-verification`
 * - `POST /api/auth/login`
 * - `POST /api/auth/logout`
 * - `POST /api/auth/forgot-password`
 * - `POST /api/auth/reset-password`
 * - `GET  /api/auth/google/start`
 * - `GET  /api/auth/google/callback`
 * - `*    /api/auth/account/*` -> delegated to `auth_account_routes.ts`
 *
 * @module core/server/routes/auth_routes
 */

import fs from 'fs'
import { resolveAvatarDiskFile } from '../auth_avatar_service.ts'
import { getPublicAuthCapabilities, loadServerAuthConfig } from '../auth_config_loader.ts'
import {
  generateNumericCode,
  generateRandomToken,
  hashPassword,
  isValidEmailAddress,
  normaliseDisplayName,
  normaliseEmailAddress,
  safeStringEqual,
  verifyPassword,
} from '../auth_crypto.ts'
import { sendAuthEmailAsync } from '../auth_email_service.ts'
import { buildGoogleAuthorizationUrl, exchangeGoogleOAuthCodeAsync } from '../auth_google_oauth.ts'
import {
  computeEffectiveAllowedLayers,
  computeEffectiveMaxConcurrentRasters,
  resolveEffectiveRoleName,
} from '../auth_permissions_server.ts'
import {
  consumeOAuthState,
  consumeVerificationByCode,
  consumeVerificationByLinkToken,
  createOAuthState,
  createSession,
  createUser,
  createVerificationToken,
  deleteSessionByRawToken,
  deleteUser,
  deleteUserSessions,
  ensureConfiguredOwnerRole,
  findUserByEmail,
  findUserById,
  findUserByOAuthSubject,
  getLatestVerificationCreatedAt,
  getOrInitAuthDatabase,
  getPublicUserAccount,
  linkOAuthIdentity,
  updateUnverifiedRegistration,
  updateUserDisplayName,
  updateUserEmailVerified,
  updateUserPasswordHash,
} from '../auth_store.ts'
import { checkIpRuleMatch, recordIpRuleHit } from '../security_ip_guard.ts'
import { invalidateQueueAuthCache } from '../queue_manager.ts'
import { handleAuthAccountRouteAsync } from './auth_account_routes.ts'
import {
  authenticateSessionFromReq,
  checkAuthRateLimit,
  clearOAuthStateCookie,
  clearSessionCookie,
  getClientIp,
  getOAuthStateCookie,
  isDirectLoopbackRequest,
  readJsonBodyAsync,
  resolveAuthRequestOrigin,
  sendAuthJson,
  sendAuthRedirect,
  setOAuthStateCookie,
  setSessionCookie,
  verifySameOriginCsrf,
  type AuthRouteContext,
} from './auth_route_utils.ts'

export type { AuthRouteContext }


/**
 * Builds a clean redirect path back to the SPA root with a single `auth_notice` or `auth_error` token.
 *
 * @param {string} arg0_param_name
 * @param {string} arg1_param_value
 *
 * @returns {string}
 */
function buildSpaNoticeRedirect (arg0_param_name: 'auth_error' | 'auth_notice', arg1_param_value: string): string {
  //Convert from parameters
  let param_name = arg0_param_name
  let param_value = arg1_param_value

  //Return statement
  return `/?${param_name}=${encodeURIComponent(param_value)}`
}


/**
 * Handles all `/api/auth/*` HTTP requests.
 *
 * @param {AuthRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleAuthRoute (arg0_context: AuthRouteContext): void {
  //Convert from parameters
  let context = arg0_context

  //Function body
  void handleAuthRouteAsync(context).catch((arg0_err) => {
    console.error('[AuthRoutes] Unhandled async error:', arg0_err)
    sendAuthJson(context.res, 500, { code: 'INTERNAL_ERROR', error: 'Internal authentication error.' })
  })
}


/**
 * Asynchronous implementation of `/api/auth/*` route dispatch.
 *
 * @param {AuthRouteContext} arg0_context
 *
 * @returns {Promise<void>}
 */
async function handleAuthRouteAsync (arg0_context: AuthRouteContext): Promise<void> {
  //Convert from parameters
  let context = arg0_context
  let config_dir = context.config_dir
  let pathname = context.pathname
  let query = context.query
  let req = context.req
  let res = context.res
  let root_dir = context.root_dir

  //Declare local instance variables
  let cfg = loadServerAuthConfig(config_dir, root_dir)
  let capabilities = getPublicAuthCapabilities(cfg)
  let db = getOrInitAuthDatabase(root_dir, cfg)
  let norm_path = pathname.startsWith('/api/') ? pathname.slice(4) : pathname

  //Function body
  //Route 1: GET /api/auth/session
  if (norm_path === '/auth/session' && (req.method === 'GET' || req.method === 'HEAD')) {
    let auth = authenticateSessionFromReq(req, res, db, cfg)
    if (req.method === 'HEAD') {
      res.statusCode = 200
      res.setHeader('Cache-Control', 'no-store, private')
      res.end()
      return
    }
    sendAuthJson(res, 200, {
      authenticated: Boolean(auth),
      config: capabilities,
      guest_allowed_layers: computeEffectiveAllowedLayers(config_dir, 'default', [], [], db),
      guest_max_concurrent_rasters: computeEffectiveMaxConcurrentRasters(config_dir, 'default', db),
      guest_role_name: resolveEffectiveRoleName(config_dir, 'default', db),
      user: auth ? getPublicUserAccount(db, auth.user, config_dir) : null,
    })
    return
  }

  //Route 1b: GET / HEAD /api/auth/avatar/:filename (immutable uploaded profile pictures)
  if (norm_path.startsWith('/auth/avatar/') && (req.method === 'GET' || req.method === 'HEAD')) {
    let filename = norm_path.slice('/auth/avatar/'.length)
    let resolved = resolveAvatarDiskFile(root_dir, cfg, filename)
    if (!resolved) {
      res.statusCode = 404
      res.setHeader('Cache-Control', 'no-store')
      res.end('Not found')
      return
    }
    try {
      let data = fs.readFileSync(resolved.file_path)
      res.statusCode = 200
      res.setHeader('Content-Type', resolved.content_type)
      res.setHeader('Content-Length', String(data.length))
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
      if (req.method === 'HEAD')
        res.end()
      else
        res.end(data)
    } catch {
      res.statusCode = 404
      res.end('Not found')
    }
    return
  }

  //Route 2: Authenticated account management routes (`/api/auth/account/*`)
  if (norm_path.startsWith('/auth/account/')) {
    await handleAuthAccountRouteAsync(context, db, cfg)
    return
  }

  //Route 3: GET /api/auth/google/start
  if (norm_path === '/auth/google/start' && req.method === 'GET') {
    if (!capabilities.google_enabled) {
      sendAuthRedirect(res, buildSpaNoticeRedirect('auth_error', 'google_not_configured'))
      return
    }

    let raw_mode = Array.isArray(query.mode) ? query.mode[0] : query.mode
    let mode: 'link' | 'login' = (raw_mode === 'link') ? 'link' : 'login'
    let raw_locale = Array.isArray(query.locale) ? query.locale[0] : query.locale
    let locale = String(raw_locale || 'en-GB').slice(0, 16)
    let link_user_id: string | null = null

    if (mode === 'link') {
      let auth = authenticateSessionFromReq(req, res, db, cfg)
      if (!auth) {
        sendAuthRedirect(res, buildSpaNoticeRedirect('auth_error', 'auth_required'))
        return
      }
      link_user_id = auth.user.id
    }

    let code_verifier = generateRandomToken(32)
    let state = createOAuthState(db, cfg, {
      code_verifier: code_verifier,
      locale: locale,
      mode: mode,
      redirect_path: '/',
      user_id: link_user_id,
    })
    setOAuthStateCookie(req, res, state)

    let origin = resolveAuthRequestOrigin(req, cfg.public_origin)
    let redirect_uri = `${origin}${cfg.google_oauth.callback_path}`
    let auth_url = buildGoogleAuthorizationUrl({
      code_verifier: code_verifier,
      config: cfg,
      redirect_uri: redirect_uri,
      state: state,
    })
    sendAuthRedirect(res, auth_url)
    return
  }

  //Route 4: GET /api/auth/google/callback
  if (norm_path === '/auth/google/callback' && req.method === 'GET') {
    let raw_error = Array.isArray(query.error) ? query.error[0] : query.error
    let raw_code = Array.isArray(query.code) ? query.code[0] : query.code
    let raw_state = Array.isArray(query.state) ? query.state[0] : query.state
    let cookie_state = getOAuthStateCookie(req)

    clearOAuthStateCookie(req, res)

    if (raw_error) {
      sendAuthRedirect(res, buildSpaNoticeRedirect('auth_error', 'google_cancelled'))
      return
    }
    if (!raw_code || !raw_state || !cookie_state || !safeStringEqual(raw_state, cookie_state)) {
      sendAuthRedirect(res, buildSpaNoticeRedirect('auth_error', 'google_state_invalid'))
      return
    }

    let consumed_state = consumeOAuthState(db, cfg, raw_state)
    if (!consumed_state) {
      sendAuthRedirect(res, buildSpaNoticeRedirect('auth_error', 'google_state_expired'))
      return
    }

    let origin = resolveAuthRequestOrigin(req, cfg.public_origin)
    let redirect_uri = `${origin}${cfg.google_oauth.callback_path}`
    let exchanged = await exchangeGoogleOAuthCodeAsync({
      code: String(raw_code),
      code_verifier: consumed_state.code_verifier,
      config: cfg,
      redirect_uri: redirect_uri,
    })

    if (!exchanged.ok || !exchanged.profile) {
      sendAuthRedirect(res, buildSpaNoticeRedirect('auth_error', exchanged.error || 'google_failed'))
      return
    }

    let profile = exchanged.profile

    //Mode A: Link Google to currently logged-in account
    if (consumed_state.mode === 'link') {
      let auth = authenticateSessionFromReq(req, res, db, cfg)
      if (!auth || !consumed_state.user_id || auth.user.id !== consumed_state.user_id) {
        sendAuthRedirect(res, buildSpaNoticeRedirect('auth_error', 'auth_required'))
        return
      }
      let existing_google_owner = findUserByOAuthSubject(db, 'google', profile.subject)
      if (existing_google_owner && existing_google_owner.id !== auth.user.id) {
        sendAuthRedirect(res, buildSpaNoticeRedirect('auth_error', 'google_already_linked'))
        return
      }
      linkOAuthIdentity(db, {
        provider: 'google',
        provider_email: profile.email,
        provider_subject: profile.subject,
        user_id: auth.user.id,
      })
      if (!auth.user.avatar_url && profile.avatar_url)
        updateUserDisplayName(db, auth.user.id, auth.user.display_name, profile.avatar_url)
      sendAuthRedirect(res, buildSpaNoticeRedirect('auth_notice', 'google_linked'))
      return
    }

    //Mode B: Sign in or register via Google
    let target_user = findUserByOAuthSubject(db, 'google', profile.subject)
    let notice_code = 'google_signed_in'

    if (!target_user) {
      let email_user = findUserByEmail(db, profile.email)
      if (email_user) {
        //If an unverified e-mail account existed with the same Gmail address, strip its
        //unverified password to prevent pre-hijacking before verifying & linking Google.
        if (email_user.email_verified_at === null) {
          updateUserPasswordHash(db, email_user.id, null)
          updateUserEmailVerified(db, email_user.id, profile.email)
        }
        linkOAuthIdentity(db, {
          provider: 'google',
          provider_email: profile.email,
          provider_subject: profile.subject,
          user_id: email_user.id,
        })
        if (!email_user.avatar_url && profile.avatar_url)
          updateUserDisplayName(db, email_user.id, email_user.display_name, profile.avatar_url)
        target_user = findUserById(db, email_user.id)
      } else {
        let client_ip = getClientIp(req)
        let delist_hit = checkIpRuleMatch(root_dir, config_dir, client_ip, 'delist')
        if (delist_hit) {
          recordIpRuleHit(root_dir, config_dir, delist_hit.id)
          sendAuthRedirect(res, buildSpaNoticeRedirect('auth_error', 'ip_delisted'))
          return
        }

        let display_name = normaliseDisplayName(
          profile.display_name,
          profile.email,
          cfg.max_display_name_length
        )
        let is_configured_owner = cfg.owner_emails.includes(profile.email.toLowerCase())
        let created = createUser(db, {
          avatar_url: profile.avatar_url,
          display_name: display_name,
          email: profile.email,
          email_verified_at: Date.now(),
          last_ip: client_ip,
          password_hash: null,
          role: is_configured_owner ? 'owner' : 'member',
        })
        linkOAuthIdentity(db, {
          provider: 'google',
          provider_email: profile.email,
          provider_subject: profile.subject,
          user_id: created.id,
        })
        target_user = created
        notice_code = 'google_registered'
      }
    }

    if (!target_user) {
      sendAuthRedirect(res, buildSpaNoticeRedirect('auth_error', 'google_failed'))
      return
    }

    target_user = ensureConfiguredOwnerRole(db, cfg, target_user)
    if (target_user.is_suspended) {
      sendAuthRedirect(res, buildSpaNoticeRedirect('auth_error', 'account_suspended'))
      return
    }

    let created_session = createSession(db, cfg, {
      ip_address: getClientIp(req),
      user_agent: String(req.headers['user-agent'] || ''),
      user_id: target_user.id,
    })
    setSessionCookie(req, res, cfg, created_session.session_token)
    invalidateQueueAuthCache()
    sendAuthRedirect(res, buildSpaNoticeRedirect('auth_notice', notice_code))
    return
  }

  //CSRF guard for all state-changing POST endpoints below
  if (req.method === 'POST' && !verifySameOriginCsrf(req, cfg)) {
    sendAuthJson(res, 403, { code: 'CSRF_REJECTED', error: 'Cross-origin request rejected.' })
    return
  }

  //Route 5: POST /api/auth/logout
  if (norm_path === '/auth/logout' && req.method === 'POST') {
    let auth = authenticateSessionFromReq(req, res, db, cfg)
    if (auth)
      deleteSessionByRawToken(db, cfg, auth.raw_token)
    clearSessionCookie(req, res, cfg)
    invalidateQueueAuthCache()
    sendAuthJson(res, 200, { ok: true })
    return
  }

  //Route 6: POST /api/auth/register
  if (norm_path === '/auth/register' && req.method === 'POST') {
    let client_ip = getClientIp(req)
    let delist_hit = checkIpRuleMatch(root_dir, config_dir, client_ip, 'delist')
    if (delist_hit) {
      recordIpRuleHit(root_dir, config_dir, delist_hit.id)
      sendAuthJson(res, 403, {
        code: 'IP_DELISTED',
        error: 'Account registration is currently disabled from this network.',
      })
      return
    }

    if (
      !checkAuthRateLimit(req, 'auth_register', cfg.rate_limit_auth_max_per_minute, cfg.rate_limit_window_ms) ||
      !checkAuthRateLimit(req, 'auth_email', cfg.rate_limit_email_max_per_minute, cfg.rate_limit_window_ms)
    ) {
      sendAuthJson(res, 429, { code: 'RATE_LIMITED', error: 'Too many registration attempts. Please try again shortly.' })
      return
    }

    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let email = normaliseEmailAddress(String(body.payload.email || ''))
    let password = String(body.payload.password || '')
    let raw_display_name = String(body.payload.display_name || '')
    let locale = String(body.payload.locale || 'en-GB')

    if (!isValidEmailAddress(email)) {
      sendAuthJson(res, 400, { code: 'INVALID_EMAIL', error: 'Please enter a valid e-mail address.' })
      return
    }
    if (password.length < cfg.min_password_length || password.length > cfg.max_password_length) {
      sendAuthJson(res, 400, {
        code: 'INVALID_PASSWORD_LENGTH',
        error: `Password must be between ${cfg.min_password_length} and ${cfg.max_password_length} characters.`,
      })
      return
    }

    let display_name = normaliseDisplayName(raw_display_name, email, cfg.max_display_name_length)
    let existing = findUserByEmail(db, email)

    if (existing && existing.email_verified_at !== null) {
      sendAuthJson(res, 409, {
        code: 'EMAIL_TAKEN',
        error: 'An account with this e-mail address already exists. Please sign in instead.',
      })
      return
    }

    let last_sent = getLatestVerificationCreatedAt(db, email, 'verify_email')
    let cooldown_ms = cfg.verification_resend_cooldown_seconds*1000
    if (existing && last_sent && (Date.now() - last_sent) < cooldown_ms) {
      let wait_sec = Math.ceil((cooldown_ms - (Date.now() - last_sent))/1000)
      sendAuthJson(res, 429, {
        code: 'RESEND_COOLDOWN',
        error: `Verification e-mail was recently sent. Please wait ${wait_sec} seconds or enter your existing code.`,
        retry_after_seconds: wait_sec,
      })
      return
    }

    let password_hash = hashPassword(password)
    let is_configured_owner = cfg.owner_emails.includes(email)
    let user = existing
      ? updateUnverifiedRegistration(db, existing.id, display_name, password_hash)!
      : createUser(db, {
          display_name: display_name,
          email: email,
          email_verified_at: null,
          last_ip: client_ip,
          password_hash: password_hash,
          role: is_configured_owner ? 'owner' : 'member',
        })

    let code = generateNumericCode(cfg.verification_code_length)
    let link_token = generateRandomToken(32)
    createVerificationToken(db, cfg, {
      code: code,
      link_token: link_token,
      purpose: 'verify_email',
      target_email: email,
      ttl_minutes: cfg.verification_code_ttl_minutes,
      user_id: user.id,
    })

    let origin = resolveAuthRequestOrigin(req, cfg.public_origin)
    let verify_url = `${origin}/?auth_verify=${encodeURIComponent(link_token)}`
    let delivery = await sendAuthEmailAsync({
      code: code,
      config: cfg,
      display_name: display_name,
      expires_minutes: cfg.verification_code_ttl_minutes,
      locale: locale,
      purpose: 'verify_email',
      root_dir: root_dir,
      to_email: email,
      verify_url: verify_url,
    })

    if (!delivery.delivered) {
      sendAuthJson(res, 502, {
        code: 'EMAIL_DELIVERY_FAILED',
        error: delivery.error || 'Could not send verification e-mail.',
      })
      return
    }

    let expose_dev = Boolean(
      delivery.mode === 'dev' &&
      cfg.email.dev_expose_code_in_non_public &&
      isDirectLoopbackRequest(req)
    )
    sendAuthJson(res, 200, {
      ...(expose_dev ? { dev_preview: { code: delivery.dev_code, link: delivery.dev_link } } : {}),
      email: email,
      ok: true,
      requires_verification: true,
    })
    return
  }

  //Route 7: POST /api/auth/verify-email (supports 6-digit code OR clickable token)
  if (norm_path === '/auth/verify-email' && req.method === 'POST') {
    if (!checkAuthRateLimit(req, 'auth_verify', cfg.rate_limit_auth_max_per_minute, cfg.rate_limit_window_ms)) {
      sendAuthJson(res, 429, { code: 'RATE_LIMITED', error: 'Too many verification attempts. Please wait a moment.' })
      return
    }

    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let raw_token = typeof body.payload.token === 'string' ? body.payload.token.trim() : ''
    let raw_code = typeof body.payload.code === 'string' ? body.payload.code.trim() : ''
    let email = normaliseEmailAddress(String(body.payload.email || ''))
    let raw_purpose = String(body.payload.purpose || '')

    let consumed = raw_token
      ? consumeVerificationByLinkToken(db, cfg, raw_token, ['verify_email', 'change_email'])
      : (() => {
          if (!isValidEmailAddress(email) || !raw_code)
            return { error: 'invalid_code' as const, ok: false }
          let purpose = (raw_purpose === 'change_email') ? 'change_email' as const : 'verify_email' as const
          return consumeVerificationByCode(db, cfg, email, purpose, raw_code)
        })()

    if (!consumed.ok || !consumed.user_id || !consumed.target_email) {
      let err_code = 'INVALID_VERIFICATION_CODE'
      let err_msg = 'Verification code or link is invalid.'
      if (consumed.error === 'expired') {
        err_code = 'VERIFICATION_EXPIRED'
        err_msg = 'Verification code or link has expired. Please request a new one.'
      } else if (consumed.error === 'too_many_attempts') {
        err_code = 'TOO_MANY_ATTEMPTS'
        err_msg = 'Too many incorrect attempts. Please request a new verification code.'
      }
      sendAuthJson(res, 400, { code: err_code, error: err_msg })
      return
    }

    let user = findUserById(db, consumed.user_id)
    if (!user) {
      sendAuthJson(res, 404, { code: 'ACCOUNT_NOT_FOUND', error: 'Account no longer exists.' })
      return
    }

    if (consumed.purpose === 'change_email') {
      let collision = findUserByEmail(db, consumed.target_email)
      if (collision && collision.id !== user.id) {
        if (collision.email_verified_at !== null) {
          sendAuthJson(res, 409, { code: 'EMAIL_TAKEN', error: 'That e-mail address is already in use by another account.' })
          return
        }
        deleteUser(db, collision.id)
      }
      let updated_user = ensureConfiguredOwnerRole(db, cfg, updateUserEmailVerified(db, user.id, consumed.target_email) || user)
      let existing_auth = authenticateSessionFromReq(req, res, db, cfg)
      let same_user_signed_in = Boolean(existing_auth && existing_auth.user.id === updated_user.id)
      sendAuthJson(res, 200, {
        ok: true,
        purpose: 'change_email',
        requires_signin: !same_user_signed_in,
        user: same_user_signed_in ? getPublicUserAccount(db, updated_user, config_dir) : null,
      })
      return
    }

    //Initial registration e-mail verification -> activate account & issue session cookie
    let verified_user = ensureConfiguredOwnerRole(db, cfg, updateUserEmailVerified(db, user.id, consumed.target_email) || user)
    if (verified_user.is_suspended) {
      sendAuthJson(res, 403, { code: 'ACCOUNT_SUSPENDED', error: 'This account has been suspended.' })
      return
    }
    let created_session = createSession(db, cfg, {
      ip_address: getClientIp(req),
      user_agent: String(req.headers['user-agent'] || ''),
      user_id: verified_user.id,
    })
    setSessionCookie(req, res, cfg, created_session.session_token)
    invalidateQueueAuthCache()
    sendAuthJson(res, 200, {
      ok: true,
      purpose: 'verify_email',
      user: getPublicUserAccount(db, verified_user, config_dir),
    })
    return
  }

  //Route 8: POST /api/auth/resend-verification
  if (norm_path === '/auth/resend-verification' && req.method === 'POST') {
    if (!checkAuthRateLimit(req, 'auth_email', cfg.rate_limit_email_max_per_minute, cfg.rate_limit_window_ms)) {
      sendAuthJson(res, 429, { code: 'RATE_LIMITED', error: 'Too many e-mail requests. Please wait a moment.' })
      return
    }

    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let purpose = (body.payload.purpose === 'change_email') ? 'change_email' as const : 'verify_email' as const
    let locale = String(body.payload.locale || 'en-GB')
    let target_email = ''
    let target_user = null

    if (purpose === 'change_email') {
      let auth = authenticateSessionFromReq(req, res, db, cfg)
      if (!auth || !auth.user.pending_email) {
        sendAuthJson(res, 400, { code: 'NO_PENDING_EMAIL', error: 'No pending e-mail address change found.' })
        return
      }
      target_email = auth.user.pending_email
      target_user = auth.user
    } else {
      target_email = normaliseEmailAddress(String(body.payload.email || ''))
      if (!isValidEmailAddress(target_email)) {
        sendAuthJson(res, 400, { code: 'INVALID_EMAIL', error: 'Please enter a valid e-mail address.' })
        return
      }
      let existing = findUserByEmail(db, target_email)
      if (!existing || existing.email_verified_at !== null) {
        sendAuthJson(res, 200, { ok: true })
        return
      }
      target_user = existing
    }

    let last_sent = getLatestVerificationCreatedAt(db, target_email, purpose)
    let cooldown_ms = cfg.verification_resend_cooldown_seconds*1000
    if (last_sent && (Date.now() - last_sent) < cooldown_ms) {
      let wait_sec = Math.ceil((cooldown_ms - (Date.now() - last_sent))/1000)
      sendAuthJson(res, 429, {
        code: 'RESEND_COOLDOWN',
        error: `Please wait ${wait_sec} seconds before requesting another e-mail.`,
        retry_after_seconds: wait_sec,
      })
      return
    }

    let code = generateNumericCode(cfg.verification_code_length)
    let link_token = generateRandomToken(32)
    createVerificationToken(db, cfg, {
      code: code,
      link_token: link_token,
      purpose: purpose,
      target_email: target_email,
      ttl_minutes: cfg.verification_code_ttl_minutes,
      user_id: target_user.id,
    })

    let origin = resolveAuthRequestOrigin(req, cfg.public_origin)
    let verify_url = `${origin}/?auth_verify=${encodeURIComponent(link_token)}`
    let delivery = await sendAuthEmailAsync({
      code: code,
      config: cfg,
      display_name: target_user.display_name,
      expires_minutes: cfg.verification_code_ttl_minutes,
      locale: locale,
      purpose: purpose,
      root_dir: root_dir,
      to_email: target_email,
      verify_url: verify_url,
    })

    if (!delivery.delivered) {
      sendAuthJson(res, 502, { code: 'EMAIL_DELIVERY_FAILED', error: delivery.error || 'Could not send verification e-mail.' })
      return
    }

    let expose_dev = Boolean(
      delivery.mode === 'dev' &&
      cfg.email.dev_expose_code_in_non_public &&
      isDirectLoopbackRequest(req)
    )
    sendAuthJson(res, 200, {
      ...(expose_dev ? { dev_preview: { code: delivery.dev_code, link: delivery.dev_link } } : {}),
      ok: true,
    })
    return
  }

  //Route 9: POST /api/auth/login
  if (norm_path === '/auth/login' && req.method === 'POST') {
    if (!checkAuthRateLimit(req, 'auth_login', cfg.rate_limit_auth_max_per_minute, cfg.rate_limit_window_ms)) {
      sendAuthJson(res, 429, { code: 'RATE_LIMITED', error: 'Too many sign-in attempts. Please wait a moment.' })
      return
    }

    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let email = normaliseEmailAddress(String(body.payload.email || ''))
    let password = String(body.payload.password || '')

    if (!isValidEmailAddress(email) || !password) {
      sendAuthJson(res, 400, { code: 'INVALID_CREDENTIALS', error: 'Invalid e-mail address or password.' })
      return
    }

    let user = findUserByEmail(db, email)
    if (!user || !user.password_hash || !verifyPassword(password, user.password_hash)) {
      sendAuthJson(res, 401, { code: 'INVALID_CREDENTIALS', error: 'Invalid e-mail address or password.' })
      return
    }

    if (user.email_verified_at === null) {
      sendAuthJson(res, 403, {
        code: 'EMAIL_NOT_VERIFIED',
        email: user.email,
        error: 'Please verify your e-mail address before signing in.',
      })
      return
    }

    user = ensureConfiguredOwnerRole(db, cfg, user)
    if (user.is_suspended) {
      sendAuthJson(res, 403, {
        code: 'ACCOUNT_SUSPENDED',
        error: user.suspended_reason
          ? `Account suspended: ${user.suspended_reason}`
          : 'This account has been suspended by an administrator.',
      })
      return
    }

    let created_session = createSession(db, cfg, {
      ip_address: getClientIp(req),
      user_agent: String(req.headers['user-agent'] || ''),
      user_id: user.id,
    })
    setSessionCookie(req, res, cfg, created_session.session_token)
    invalidateQueueAuthCache()
    sendAuthJson(res, 200, {
      ok: true,
      user: getPublicUserAccount(db, user, config_dir),
    })
    return
  }

  //Route 10: POST /api/auth/forgot-password
  if (norm_path === '/auth/forgot-password' && req.method === 'POST') {
    if (!checkAuthRateLimit(req, 'auth_email', cfg.rate_limit_email_max_per_minute, cfg.rate_limit_window_ms)) {
      sendAuthJson(res, 429, { code: 'RATE_LIMITED', error: 'Too many password reset requests. Please wait a moment.' })
      return
    }

    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let email = normaliseEmailAddress(String(body.payload.email || ''))
    let locale = String(body.payload.locale || 'en-GB')
    if (!isValidEmailAddress(email)) {
      sendAuthJson(res, 400, { code: 'INVALID_EMAIL', error: 'Please enter a valid e-mail address.' })
      return
    }

    let user = findUserByEmail(db, email)
    if (!user || user.email_verified_at === null) {
      sendAuthJson(res, 200, { ok: true })
      return
    }

    let last_sent = getLatestVerificationCreatedAt(db, email, 'reset_password')
    let cooldown_ms = cfg.verification_resend_cooldown_seconds*1000
    if (last_sent && (Date.now() - last_sent) < cooldown_ms) {
      sendAuthJson(res, 200, { ok: true })
      return
    }

    let code = generateNumericCode(cfg.verification_code_length)
    let link_token = generateRandomToken(32)
    createVerificationToken(db, cfg, {
      code: code,
      link_token: link_token,
      purpose: 'reset_password',
      target_email: email,
      ttl_minutes: cfg.password_reset_ttl_minutes,
      user_id: user.id,
    })

    let origin = resolveAuthRequestOrigin(req, cfg.public_origin)
    let verify_url = `${origin}/?auth_reset=${encodeURIComponent(link_token)}`
    let delivery = await sendAuthEmailAsync({
      code: code,
      config: cfg,
      display_name: user.display_name,
      expires_minutes: cfg.password_reset_ttl_minutes,
      locale: locale,
      purpose: 'reset_password',
      root_dir: root_dir,
      to_email: email,
      verify_url: verify_url,
    })

    let expose_dev = Boolean(
      delivery.delivered &&
      delivery.mode === 'dev' &&
      cfg.email.dev_expose_code_in_non_public &&
      isDirectLoopbackRequest(req)
    )
    sendAuthJson(res, 200, {
      ...(expose_dev ? { dev_preview: { code: delivery.dev_code, link: delivery.dev_link } } : {}),
      ok: true,
    })
    return
  }

  //Route 11: POST /api/auth/reset-password
  if (norm_path === '/auth/reset-password' && req.method === 'POST') {
    if (!checkAuthRateLimit(req, 'auth_reset', cfg.rate_limit_auth_max_per_minute, cfg.rate_limit_window_ms)) {
      sendAuthJson(res, 429, { code: 'RATE_LIMITED', error: 'Too many reset attempts. Please wait a moment.' })
      return
    }

    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let new_password = String(body.payload.new_password || '')
    if (new_password.length < cfg.min_password_length || new_password.length > cfg.max_password_length) {
      sendAuthJson(res, 400, {
        code: 'INVALID_PASSWORD_LENGTH',
        error: `Password must be between ${cfg.min_password_length} and ${cfg.max_password_length} characters.`,
      })
      return
    }

    let raw_token = typeof body.payload.token === 'string' ? body.payload.token.trim() : ''
    let raw_code = typeof body.payload.code === 'string' ? body.payload.code.trim() : ''
    let email = normaliseEmailAddress(String(body.payload.email || ''))

    let consumed = raw_token
      ? consumeVerificationByLinkToken(db, cfg, raw_token, ['reset_password'])
      : (() => {
          if (!isValidEmailAddress(email) || !raw_code)
            return { error: 'invalid_code' as const, ok: false }
          return consumeVerificationByCode(db, cfg, email, 'reset_password', raw_code)
        })()

    if (!consumed.ok || !consumed.user_id) {
      let err_code = (consumed.error === 'expired') ? 'VERIFICATION_EXPIRED' : 'INVALID_VERIFICATION_CODE'
      sendAuthJson(res, 400, {
        code: err_code,
        error: (consumed.error === 'expired')
          ? 'Password reset code or link has expired.'
          : 'Password reset code or link is invalid.',
      })
      return
    }

    let user = findUserById(db, consumed.user_id)
    if (!user) {
      sendAuthJson(res, 404, { code: 'ACCOUNT_NOT_FOUND', error: 'Account no longer exists.' })
      return
    }

    let updated = ensureConfiguredOwnerRole(db, cfg, updateUserPasswordHash(db, user.id, hashPassword(new_password)) || user)
    if (updated.is_suspended) {
      sendAuthJson(res, 403, { code: 'ACCOUNT_SUSPENDED', error: 'This account has been suspended.' })
      return
    }
    deleteUserSessions(db, user.id)
    let created_session = createSession(db, cfg, {
      ip_address: getClientIp(req),
      user_agent: String(req.headers['user-agent'] || ''),
      user_id: updated.id,
    })
    setSessionCookie(req, res, cfg, created_session.session_token)
    invalidateQueueAuthCache()
    sendAuthJson(res, 200, {
      ok: true,
      user: getPublicUserAccount(db, updated, config_dir),
    })
    return
  }

  sendAuthJson(res, 404, { code: 'NOT_FOUND', error: 'Unknown auth route.' })
}
