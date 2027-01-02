/**
 * Authenticated account management HTTP route handlers under `/api/auth/account/*`:
 * - `PATCH /api/auth/account/profile` (update display name)
 * - `POST /api/auth/account/email` (request verified e-mail change)
 * - `POST /api/auth/account/email/cancel` (cancel pending e-mail change)
 * - `POST /api/auth/account/password` (set or change password)
 * - `POST /api/auth/account/google/unlink` (unlink Google account)
 * - `POST /api/auth/account/delete` (permanently delete account)
 *
 * @module core/server/routes/auth_account_routes
 */

import type { DatabaseSync } from 'node:sqlite'
import { deleteLocalAvatarFile, saveUserAvatarAsync } from '../auth_avatar_service.ts'
import type { ServerAuthConfig } from '../auth_config_loader.ts'
import {
  generateNumericCode,
  generateRandomToken,
  hashPassword,
  isValidEmailAddress,
  normaliseDisplayName,
  normaliseEmailAddress,
  verifyPassword,
} from '../auth_crypto.ts'
import { sendAuthEmailAsync } from '../auth_email_service.ts'
import { invalidateQueueAuthCache } from '../queue_manager.ts'
import {
  createVerificationToken,
  deleteUser,
  deleteUserSessions,
  findUserByEmail,
  getLatestVerificationCreatedAt,
  getPublicUserAccount,
  unlinkOAuthIdentity,
  updateUserAvatarUrl,
  updateUserDisplayName,
  updateUserPasswordHash,
  updateUserPendingEmail,
} from '../auth_store.ts'
import {
  authenticateSessionFromReq,
  checkAuthRateLimit,
  clearSessionCookie,
  isDirectLoopbackRequest,
  readBinaryBodyAsync,
  readJsonBodyAsync,
  resolveAuthRequestOrigin,
  sendAuthJson,
  verifySameOriginCsrf,
  type AuthRouteContext,
} from './auth_route_utils.ts'


/**
 * Dispatches authenticated account management endpoints under `/api/auth/account/*`.
 *
 * @param {AuthRouteContext} arg0_context
 * @param {DatabaseSync} arg1_db
 * @param {ServerAuthConfig} arg2_cfg
 *
 * @returns {Promise<void>}
 */
export async function handleAuthAccountRouteAsync (
  arg0_context: AuthRouteContext,
  arg1_db: DatabaseSync,
  arg2_cfg: ServerAuthConfig
): Promise<void> {
  //Convert from parameters
  let cfg = arg2_cfg
  let context = arg0_context
  let config_dir = context.config_dir
  let db = arg1_db
  let pathname = context.pathname
  let req = context.req
  let res = context.res
  let root_dir = context.root_dir

  //Guard clauses
  if (!verifySameOriginCsrf(req, cfg)) {
    sendAuthJson(res, 403, { code: 'CSRF_REJECTED', error: 'Cross-origin request rejected.' })
    return
  }

  let auth = authenticateSessionFromReq(req, res, db, cfg)
  if (!auth) {
    sendAuthJson(res, 401, { code: 'UNAUTHENTICATED', error: 'Sign in required.' })
    return
  }

  let norm_path = pathname.startsWith('/api/') ? pathname.slice(4) : pathname

  //Function body
  //1. PATCH /api/auth/account/profile
  if (norm_path === '/auth/account/profile' && (req.method === 'PATCH' || req.method === 'POST')) {
    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let raw_name = typeof body.payload.display_name === 'string' ? body.payload.display_name.trim() : ''
    if (!raw_name) {
      sendAuthJson(res, 400, { code: 'INVALID_DISPLAY_NAME', error: 'Display name cannot be empty.' })
      return
    }

    let next_name = normaliseDisplayName(raw_name, auth.user.email, cfg.max_display_name_length)
    let updated = updateUserDisplayName(db, auth.user.id, next_name)
    sendAuthJson(res, 200, {
      ok: true,
      user: getPublicUserAccount(db, updated || auth.user, config_dir),
    })
    return
  }

  //1b. POST /api/auth/account/avatar (upload & auto-resize profile picture <= 512 kB, <= 512x512)
  if (norm_path === '/auth/account/avatar' && req.method === 'POST') {
    if (!checkAuthRateLimit(req, 'auth_avatar', cfg.rate_limit_auth_max_per_minute, cfg.rate_limit_window_ms)) {
      sendAuthJson(res, 429, { code: 'RATE_LIMITED', error: 'Too many upload attempts. Please wait a moment.' })
      return
    }

    let raw_body = await readBinaryBodyAsync(req, cfg.avatar_max_bytes)
    if (!raw_body.ok || !raw_body.buffer) {
      let err_code = (raw_body.status === 413) ? 'AVATAR_TOO_LARGE' : 'INVALID_AVATAR_IMAGE'
      sendAuthJson(res, raw_body.status || 400, {
        code: err_code,
        error: raw_body.error || 'Invalid profile picture upload.',
      })
      return
    }

    let saved = await saveUserAvatarAsync(
      root_dir,
      cfg,
      auth.user.id,
      raw_body.buffer,
      auth.user.avatar_url
    )
    if (!saved.ok || !saved.avatar_url) {
      sendAuthJson(res, saved.status || 400, {
        code: saved.code || 'INVALID_AVATAR_IMAGE',
        error: saved.error || 'Could not process profile picture.',
      })
      return
    }

    let updated = updateUserAvatarUrl(db, auth.user.id, saved.avatar_url)
    sendAuthJson(res, 200, {
      bytes: saved.bytes,
      height: saved.height,
      ok: true,
      resized: Boolean(saved.resized),
      user: getPublicUserAccount(db, updated || auth.user, config_dir),
      width: saved.width,
    })
    return
  }

  //1c. DELETE /api/auth/account/avatar (remove profile picture)
  if (norm_path === '/auth/account/avatar' && req.method === 'DELETE') {
    deleteLocalAvatarFile(root_dir, cfg, auth.user.avatar_url)
    let updated = updateUserAvatarUrl(db, auth.user.id, null)
    sendAuthJson(res, 200, {
      ok: true,
      user: getPublicUserAccount(db, updated || auth.user, config_dir),
    })
    return
  }

  //2. POST /api/auth/account/email (start verified e-mail change)
  if (norm_path === '/auth/account/email' && req.method === 'POST') {
    if (!checkAuthRateLimit(req, 'auth_email', cfg.rate_limit_email_max_per_minute, cfg.rate_limit_window_ms)) {
      sendAuthJson(res, 429, { code: 'RATE_LIMITED', error: 'Too many e-mail requests. Please wait a moment.' })
      return
    }

    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let new_email = normaliseEmailAddress(String(body.payload.new_email || ''))
    let current_password = String(body.payload.current_password || '')
    let locale = String(body.payload.locale || 'en-GB')

    if (!isValidEmailAddress(new_email)) {
      sendAuthJson(res, 400, { code: 'INVALID_EMAIL', error: 'Please enter a valid e-mail address.' })
      return
    }
    if (new_email === auth.user.email) {
      sendAuthJson(res, 400, { code: 'EMAIL_UNCHANGED', error: 'That is already your current e-mail address.' })
      return
    }
    if (auth.user.password_hash && !verifyPassword(current_password, auth.user.password_hash)) {
      sendAuthJson(res, 403, { code: 'INVALID_PASSWORD', error: 'Current password is incorrect.' })
      return
    }

    let existing_owner = findUserByEmail(db, new_email)
    if (existing_owner && existing_owner.id !== auth.user.id && existing_owner.email_verified_at !== null) {
      sendAuthJson(res, 409, { code: 'EMAIL_TAKEN', error: 'That e-mail address is already registered to another account.' })
      return
    }

    let last_sent = getLatestVerificationCreatedAt(db, new_email, 'change_email')
    let cooldown_ms = cfg.verification_resend_cooldown_seconds*1000
    if (last_sent && (Date.now() - last_sent) < cooldown_ms) {
      let wait_sec = Math.ceil((cooldown_ms - (Date.now() - last_sent))/1000)
      sendAuthJson(res, 429, {
        code: 'RESEND_COOLDOWN',
        error: `Please wait ${wait_sec} seconds before requesting another verification e-mail.`,
        retry_after_seconds: wait_sec,
      })
      return
    }

    let updated = updateUserPendingEmail(db, auth.user.id, new_email)
    let code = generateNumericCode(cfg.verification_code_length)
    let link_token = generateRandomToken(32)
    createVerificationToken(db, cfg, {
      code: code,
      link_token: link_token,
      purpose: 'change_email',
      target_email: new_email,
      ttl_minutes: cfg.verification_code_ttl_minutes,
      user_id: auth.user.id,
    })

    let origin = resolveAuthRequestOrigin(req, cfg.public_origin)
    let verify_url = `${origin}/?auth_verify=${encodeURIComponent(link_token)}`
    let delivery = await sendAuthEmailAsync({
      code: code,
      config: cfg,
      display_name: auth.user.display_name,
      expires_minutes: cfg.verification_code_ttl_minutes,
      locale: locale,
      purpose: 'change_email',
      root_dir: root_dir,
      to_email: new_email,
      verify_url: verify_url,
    })

    if (!delivery.delivered) {
      sendAuthJson(res, 502, { code: 'EMAIL_DELIVERY_FAILED', error: delivery.error || 'Failed to send verification e-mail.' })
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
      pending_email: new_email,
      user: getPublicUserAccount(db, updated || auth.user, config_dir),
    })
    return
  }

  //3. POST /api/auth/account/email/cancel
  if (norm_path === '/auth/account/email/cancel' && req.method === 'POST') {
    let updated = updateUserPendingEmail(db, auth.user.id, null)
    sendAuthJson(res, 200, {
      ok: true,
      user: getPublicUserAccount(db, updated || auth.user, config_dir),
    })
    return
  }

  //4. POST /api/auth/account/password (set initial password or change password)
  if (norm_path === '/auth/account/password' && req.method === 'POST') {
    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let current_password = String(body.payload.current_password || '')
    let new_password = String(body.payload.new_password || '')

    if (new_password.length < cfg.min_password_length || new_password.length > cfg.max_password_length) {
      sendAuthJson(res, 400, {
        code: 'INVALID_PASSWORD_LENGTH',
        error: `Password must be between ${cfg.min_password_length} and ${cfg.max_password_length} characters.`,
      })
      return
    }

    if (auth.user.password_hash) {
      if (!verifyPassword(current_password, auth.user.password_hash)) {
        sendAuthJson(res, 403, { code: 'INVALID_PASSWORD', error: 'Current password is incorrect.' })
        return
      }
    }

    let next_hash = hashPassword(new_password)
    let updated = updateUserPasswordHash(db, auth.user.id, next_hash)
    deleteUserSessions(db, auth.user.id, auth.session.id)
    invalidateQueueAuthCache()

    sendAuthJson(res, 200, {
      ok: true,
      user: getPublicUserAccount(db, updated || auth.user, config_dir),
    })
    return
  }

  //5. POST /api/auth/account/google/unlink
  if (norm_path === '/auth/account/google/unlink' && req.method === 'POST') {
    if (!auth.user.password_hash) {
      sendAuthJson(res, 400, {
        code: 'PASSWORD_REQUIRED_TO_UNLINK',
        error: 'Set an account password before unlinking Google so you do not lose access to your account.',
      })
      return
    }

    let removed = unlinkOAuthIdentity(db, auth.user.id, 'google')
    if (!removed) {
      sendAuthJson(res, 400, { code: 'GOOGLE_NOT_LINKED', error: 'No Google account is currently linked.' })
      return
    }

    sendAuthJson(res, 200, {
      ok: true,
      user: getPublicUserAccount(db, auth.user, config_dir),
    })
    return
  }

  //6. POST /api/auth/account/delete
  if (norm_path === '/auth/account/delete' && req.method === 'POST') {
    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    if (auth.user.password_hash) {
      let current_password = String(body.payload.current_password || '')
      if (!verifyPassword(current_password, auth.user.password_hash)) {
        sendAuthJson(res, 403, { code: 'INVALID_PASSWORD', error: 'Current password is incorrect.' })
        return
      }
    } else {
      let confirm_email = normaliseEmailAddress(String(body.payload.confirm_email || ''))
      if (confirm_email !== auth.user.email) {
        sendAuthJson(res, 400, { code: 'EMAIL_CONFIRM_MISMATCH', error: 'Please type your e-mail address to confirm account deletion.' })
        return
      }
    }

    deleteLocalAvatarFile(root_dir, cfg, auth.user.avatar_url)
    deleteUser(db, auth.user.id)
    clearSessionCookie(req, res, cfg)
    invalidateQueueAuthCache()
    sendAuthJson(res, 200, { ok: true })
    return
  }

  sendAuthJson(res, 404, { code: 'NOT_FOUND', error: 'Unknown account route.' })
}
