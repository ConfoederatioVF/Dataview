/**
 * Administration, permissions management, IP moderation (bans & delistings), and
 * security/audit HTTP route handlers under `/api/admin/*`.
 *
 * Strictly gated behind `Role: Owner` or explicit `admin_dashboard` + action-level
 * permissions (`manage_users`, `manage_permissions`, `manage_moderation`, `manage_security`).
 *
 * @module core/server/routes/admin_routes
 */

import type { IncomingMessage, ServerResponse } from 'http'
import {
  appendModerationAuditLog,
  deleteIpRule,
  findIpRuleById,
  getAdminOverviewStats,
  listAdminUsers,
  listIpRules,
  listModerationAuditLog,
  updateAdminUserRecord,
  upsertIpRule,
  type IpRuleType,
} from '../admin_store.ts'
import { deleteLocalAvatarFile } from '../auth_avatar_service.ts'
import { loadServerAuthConfig } from '../auth_config_loader.ts'
import {
  hashPassword,
  isValidEmailAddress,
  normaliseDisplayName,
  normaliseEmailAddress,
} from '../auth_crypto.ts'
import {
  hasServerPermission,
  loadServerPermissionsSchema,
  sanitisePermissionList,
} from '../auth_permissions_server.ts'
import {
  createUser,
  deleteUser,
  deleteUserSessions,
  ensureConfiguredOwnerRole,
  findUserByEmail,
  findUserById,
  getOrInitAuthDatabase,
  type StoredAccountRole,
} from '../auth_store.ts'
import {
  doesIpMatchPattern,
  invalidateIpGuardCache,
  isLoopbackIpPattern,
  parseIpOrCidrPattern,
} from '../security_ip_guard.ts'
import { getForegroundIoSnapshot } from '../server_io_priority.ts'
import {
  authenticateSessionFromReq,
  getClientIp,
  readJsonBodyAsync,
  sendAuthJson,
  verifySameOriginCsrf,
} from './auth_route_utils.ts'

export interface AdminRouteContext {
  config_dir: string
  pathname: string
  query: Record<string, string | string[] | undefined>
  req: IncomingMessage
  res: ServerResponse
  root_dir: string
}

let VALID_EDITABLE_ROLES = new Set<string>(['developer', 'member', 'owner', 'privileged'])
let USER_ID_ROUTE_REGEX = /^\/admin\/users\/([A-Za-z0-9_-]{6,64})\/?$/
let USER_REVOKE_ROUTE_REGEX = /^\/admin\/users\/([A-Za-z0-9_-]{6,64})\/revoke-sessions\/?$/
let IP_RULE_ID_ROUTE_REGEX = /^\/admin\/ip-rules\/([A-Za-z0-9_-]{6,64})\/?$/


/**
 * Handles all `/api/admin/*` HTTP requests.
 *
 * @param {AdminRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleAdminRoute (arg0_context: AdminRouteContext): void {
  //Convert from parameters
  let context = arg0_context

  //Function body
  void handleAdminRouteAsync(context).catch((arg0_err) => {
    console.error('[AdminRoutes] Unhandled async error:', arg0_err)
    sendAuthJson(context.res, 500, { code: 'INTERNAL_ERROR', error: 'Internal administration error.' })
  })
}


/**
 * Asynchronous dispatcher for `/api/admin/*` endpoints.
 *
 * @param {AdminRouteContext} arg0_context
 *
 * @returns {Promise<void>}
 */
async function handleAdminRouteAsync (arg0_context: AdminRouteContext): Promise<void> {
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
  let db = getOrInitAuthDatabase(root_dir, cfg)
  let norm_path = pathname.startsWith('/api/') ? pathname.slice(4) : pathname

  //Guard clauses
  if (req.method !== 'GET' && req.method !== 'HEAD' && !verifySameOriginCsrf(req, cfg)) {
    sendAuthJson(res, 403, { code: 'CSRF_REJECTED', error: 'Cross-origin request rejected.' })
    return
  }

  let auth = authenticateSessionFromReq(req, res, db, cfg)
  if (!auth) {
    sendAuthJson(res, 401, { code: 'UNAUTHENTICATED', error: 'Sign in required.' })
    return
  }

  let actor = ensureConfiguredOwnerRole(db, cfg, auth.user)
  if (!hasServerPermission(config_dir, actor, 'admin_dashboard')) {
    sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Administration privileges required.' })
    return
  }

  let is_owner_actor = actor.role === 'owner'
  let can_manage_users = hasServerPermission(config_dir, actor, 'manage_users')
  let can_manage_permissions = hasServerPermission(config_dir, actor, 'manage_permissions')
  let can_manage_moderation = hasServerPermission(config_dir, actor, 'manage_moderation')
  let can_manage_security = hasServerPermission(config_dir, actor, 'manage_security')
  let owner_email_set = new Set<string>(cfg.owner_emails)

  //Function body
  //1. GET /api/admin/overview
  if (norm_path === '/admin/overview' && req.method === 'GET') {
    let stats = getAdminOverviewStats(db)
    let schema = loadServerPermissionsSchema(config_dir)
    let io_snap = getForegroundIoSnapshot()
    let mem = process.memoryUsage()

    sendAuthJson(res, 200, {
      actor_capabilities: {
        can_manage_moderation: can_manage_moderation,
        can_manage_permissions: can_manage_permissions,
        can_manage_security: can_manage_security,
        can_manage_users: can_manage_users,
        is_owner: is_owner_actor,
      },
      ok: true,
      owner_emails: cfg.owner_emails,
      permission_catalogue: schema.catalogue,
      roles: schema.roles,
      runtime: {
        active_disk_io: io_snap.active_disk_io,
        active_http: io_snap.active_http,
        heap_used_mb: Math.round(mem.heapUsed/(1024*1024)),
        rss_mb: Math.round(mem.rss/(1024*1024)),
        uptime_s: Math.round(process.uptime()),
      },
      stats: stats,
    })
    return
  }

  //2. GET /api/admin/users
  if (norm_path === '/admin/users' && req.method === 'GET') {
    let raw_limit = Array.isArray(query.limit) ? query.limit[0] : query.limit
    let raw_offset = Array.isArray(query.offset) ? query.offset[0] : query.offset
    let raw_q = Array.isArray(query.q) ? query.q[0] : query.q
    let raw_role = Array.isArray(query.role) ? query.role[0] : query.role
    let raw_sort_by = Array.isArray(query.sort_by) ? query.sort_by[0] : query.sort_by
    let raw_sort_dir = Array.isArray(query.sort_dir) ? query.sort_dir[0] : query.sort_dir
    let raw_status = Array.isArray(query.status) ? query.status[0] : query.status

    let result = listAdminUsers(db, config_dir, cfg, {
      limit: raw_limit ? parseInt(raw_limit, 10) : 100,
      offset: raw_offset ? parseInt(raw_offset, 10) : 0,
      q: raw_q || '',
      role: raw_role || '',
      sort_by: raw_sort_by || '',
      sort_dir: raw_sort_dir || '',
      status: raw_status || '',
    })
    sendAuthJson(res, 200, {
      ok: true,
      total: result.total,
      users: result.users,
    })
    return
  }

  //3. POST /api/admin/users (Create user account via Admin CRUD)
  if (norm_path === '/admin/users' && req.method === 'POST') {
    if (!can_manage_users) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'User management permission required.' })
      return
    }

    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let email = normaliseEmailAddress(String(body.payload.email || ''))
    let password = String(body.payload.password || '')
    let raw_name = String(body.payload.display_name || '')
    let raw_role = String(body.payload.role || 'member').trim().toLowerCase()
    let mark_verified = body.payload.email_verified !== false

    if (!isValidEmailAddress(email)) {
      sendAuthJson(res, 400, { code: 'INVALID_EMAIL', error: 'Please enter a valid e-mail address.' })
      return
    }
    if (password && (password.length < cfg.min_password_length || password.length > cfg.max_password_length)) {
      sendAuthJson(res, 400, {
        code: 'INVALID_PASSWORD_LENGTH',
        error: `Password must be between ${cfg.min_password_length} and ${cfg.max_password_length} characters.`,
      })
      return
    }
    if (!VALID_EDITABLE_ROLES.has(raw_role)) {
      sendAuthJson(res, 400, { code: 'INVALID_ROLE', error: 'Unsupported role specified.' })
      return
    }
    if (raw_role === 'owner' && !is_owner_actor) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Only an Owner can assign the Owner role.' })
      return
    }
    if (findUserByEmail(db, email)) {
      sendAuthJson(res, 409, { code: 'EMAIL_TAKEN', error: 'An account with this e-mail address already exists.' })
      return
    }

    let grants = can_manage_permissions ? sanitisePermissionList(config_dir, body.payload.permission_grants) : []
    let revokes = can_manage_permissions ? sanitisePermissionList(config_dir, body.payload.permission_revokes) : []
    if (!is_owner_actor) {
      grants = grants.filter((arg0_p) => arg0_p !== 'admin_dashboard' && arg0_p !== 'manage_permissions')
    }

    let effective_role: StoredAccountRole = (mark_verified && owner_email_set.has(email))
      ? 'owner'
      : (raw_role as StoredAccountRole)
    let display_name = normaliseDisplayName(raw_name, email, cfg.max_display_name_length)

    let created = createUser(db, {
      display_name: display_name,
      email: email,
      email_verified_at: mark_verified ? Date.now() : null,
      password_hash: password ? hashPassword(password) : null,
      permission_grants: grants,
      permission_revokes: revokes,
      role: effective_role,
    })

    appendModerationAuditLog(db, {
      action: 'user.create',
      actor_email: actor.email,
      actor_user_id: actor.id,
      metadata: { email: created.email, role: created.role },
      summary: `Created account ${created.email} (${created.role})`,
      target_id: created.id,
      target_type: 'user',
    })

    let refreshed = listAdminUsers(db, config_dir, cfg, { limit: 1, q: created.email })
    sendAuthJson(res, 201, {
      ok: true,
      user: refreshed.users.find((arg0_u) => arg0_u.id === created.id) || null,
    })
    return
  }

  //4. POST /api/admin/users/:id/revoke-sessions
  let revoke_match = norm_path.match(USER_REVOKE_ROUTE_REGEX)
  if (revoke_match && req.method === 'POST') {
    if (!can_manage_moderation && !can_manage_users) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Moderation permission required.' })
      return
    }
    let target_id = revoke_match[1]
    let target = findUserById(db, target_id)
    if (!target) {
      sendAuthJson(res, 404, { code: 'ACCOUNT_NOT_FOUND', error: 'Account not found.' })
      return
    }
    deleteUserSessions(db, target.id, target.id === actor.id ? auth.session.id : undefined)
    appendModerationAuditLog(db, {
      action: 'sessions.revoke_user',
      actor_email: actor.email,
      actor_user_id: actor.id,
      metadata: { email: target.email },
      summary: `Revoked active sessions for ${target.email}`,
      target_id: target.id,
      target_type: 'user',
    })
    sendAuthJson(res, 200, { ok: true })
    return
  }

  //5. PATCH or DELETE /api/admin/users/:id
  let user_match = norm_path.match(USER_ID_ROUTE_REGEX)
  if (user_match && (req.method === 'PATCH' || req.method === 'DELETE')) {
    let target_id = user_match[1]
    let target = findUserById(db, target_id)
    if (!target) {
      sendAuthJson(res, 404, { code: 'ACCOUNT_NOT_FOUND', error: 'Account not found.' })
      return
    }

    let is_target_protected_owner = owner_email_set.has(target.email.toLowerCase())

    if (req.method === 'DELETE') {
      if (!can_manage_users && !can_manage_moderation) {
        sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'User management or moderation permission required.' })
        return
      }
      if (target.id === actor.id) {
        sendAuthJson(res, 400, { code: 'CANNOT_DELETE_SELF', error: 'You cannot delete your own active account from the Admin Dashboard.' })
        return
      }
      if (is_target_protected_owner || (target.role === 'owner' && !is_owner_actor)) {
        sendAuthJson(res, 403, { code: 'OWNER_PROTECTED', error: 'Configured Owner accounts cannot be deleted.' })
        return
      }

      let body = await readJsonBodyAsync(req)
      let payload = (body.ok && body.payload) ? body.payload : {}
      let ip_action = String(payload.ip_action || '').trim().toLowerCase()
      let reason = String(payload.reason || '').trim().slice(0, 300)
      let applied_ip_rule: string | null = null

      if ((ip_action === 'ban' || ip_action === 'delist') && target.last_ip && can_manage_moderation) {
        let parsed_ip = parseIpOrCidrPattern(target.last_ip)
        let actor_ip = getClientIp(req)
        if (
          parsed_ip &&
          !isLoopbackIpPattern(parsed_ip.canonical) &&
          !(ip_action === 'ban' && doesIpMatchPattern(actor_ip, parsed_ip.canonical))
        ) {
          upsertIpRule(db, {
            created_by_email: actor.email,
            created_by_user_id: actor.id,
            expires_at: null,
            ip_pattern: parsed_ip.canonical,
            reason: reason || `Account deleted (${target.email})`,
            rule_type: ip_action,
          })
          invalidateIpGuardCache()
          applied_ip_rule = `${ip_action}:${parsed_ip.canonical}`
        }
      }

      deleteLocalAvatarFile(root_dir, cfg, target.avatar_url)
      deleteUser(db, target.id)
      appendModerationAuditLog(db, {
        action: 'user.delete',
        actor_email: actor.email,
        actor_user_id: actor.id,
        metadata: { applied_ip_rule: applied_ip_rule, email: target.email, last_ip: target.last_ip, reason: reason },
        summary: `Deleted account ${target.email}${applied_ip_rule ? ` (${applied_ip_rule})` : ''}`,
        target_id: target.id,
        target_type: 'user',
      })
      sendAuthJson(res, 200, { applied_ip_rule: applied_ip_rule, ok: true })
      return
    }

    //PATCH /api/admin/users/:id
    if (!can_manage_users && !can_manage_permissions) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'User or permissions management privilege required.' })
      return
    }

    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }
    let payload = body.payload
    let updates: Parameters<typeof updateAdminUserRecord>[2] = {}
    let changes_summary: string[] = []

    if (typeof payload.display_name === 'string' && can_manage_users) {
      let cleaned = normaliseDisplayName(payload.display_name, target.email, cfg.max_display_name_length)
      if (cleaned && cleaned !== target.display_name) {
        updates.display_name = cleaned
        changes_summary.push(`name="${cleaned}"`)
      }
    }

    if (typeof payload.email_verified === 'boolean' && can_manage_users) {
      let next_verified = payload.email_verified ? (target.email_verified_at || Date.now()) : null
      if (is_target_protected_owner && !payload.email_verified) {
        sendAuthJson(res, 403, { code: 'OWNER_PROTECTED', error: 'Configured Owner accounts cannot be unverified.' })
        return
      }
      updates.email_verified_at = next_verified
      changes_summary.push(`verified=${payload.email_verified}`)
    }

    if (typeof payload.role === 'string') {
      if (!can_manage_permissions) {
        sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Permission management privilege required to change roles.' })
        return
      }
      let next_role = payload.role.trim().toLowerCase()
      if (!VALID_EDITABLE_ROLES.has(next_role)) {
        sendAuthJson(res, 400, { code: 'INVALID_ROLE', error: 'Unsupported role specified.' })
        return
      }
      if (is_target_protected_owner && next_role !== 'owner') {
        sendAuthJson(res, 403, { code: 'OWNER_PROTECTED', error: 'Configured Owner accounts cannot be demoted.' })
        return
      }
      if ((next_role === 'owner' || target.role === 'owner') && !is_owner_actor) {
        sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Only an Owner can assign or modify the Owner role.' })
        return
      }
      if (next_role !== target.role) {
        updates.role = next_role as StoredAccountRole
        changes_summary.push(`role=${next_role}`)
      }
    }

    if (payload.permission_grants !== undefined || payload.permission_revokes !== undefined) {
      if (!can_manage_permissions) {
        sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Permission management privilege required.' })
        return
      }
      let next_grants = payload.permission_grants !== undefined
        ? sanitisePermissionList(config_dir, payload.permission_grants)
        : target.permission_grants
      let next_revokes = payload.permission_revokes !== undefined
        ? sanitisePermissionList(config_dir, payload.permission_revokes)
        : target.permission_revokes
      if (!is_owner_actor) {
        next_grants = next_grants.filter((arg0_p) => arg0_p !== 'admin_dashboard' && arg0_p !== 'manage_permissions')
      }
      if (is_target_protected_owner)
        next_revokes = []
      updates.permission_grants = next_grants
      updates.permission_revokes = next_revokes
      changes_summary.push(`perms(+${next_grants.length}/-${next_revokes.length})`)
    }

    if (typeof payload.is_suspended === 'boolean') {
      if (!can_manage_moderation && !can_manage_users) {
        sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Moderation permission required.' })
        return
      }
      if (payload.is_suspended && (is_target_protected_owner || target.id === actor.id)) {
        sendAuthJson(res, 403, { code: 'OWNER_PROTECTED', error: 'This account cannot be suspended.' })
        return
      }
      updates.is_suspended = payload.is_suspended
      updates.suspended_reason = payload.is_suspended
        ? String(payload.suspended_reason || '').trim().slice(0, 300) || null
        : null
      changes_summary.push(payload.is_suspended ? 'suspended' : 'unsuspended')
      if (payload.is_suspended)
        deleteUserSessions(db, target.id)
    }

    if (typeof payload.new_password === 'string' && payload.new_password.length > 0 && can_manage_users) {
      let np = payload.new_password
      if (np.length < cfg.min_password_length || np.length > cfg.max_password_length) {
        sendAuthJson(res, 400, {
          code: 'INVALID_PASSWORD_LENGTH',
          error: `Password must be between ${cfg.min_password_length} and ${cfg.max_password_length} characters.`,
        })
        return
      }
      if (is_target_protected_owner && target.id !== actor.id) {
        sendAuthJson(res, 403, { code: 'OWNER_PROTECTED', error: 'Cannot overwrite another Owner password.' })
        return
      }
      updates.password_hash = hashPassword(np)
      deleteUserSessions(db, target.id, target.id === actor.id ? auth.session.id : undefined)
      changes_summary.push('password_reset')
    }

    updateAdminUserRecord(db, target.id, updates)
    appendModerationAuditLog(db, {
      action: 'user.update',
      actor_email: actor.email,
      actor_user_id: actor.id,
      metadata: { changes: changes_summary, email: target.email },
      summary: `Updated ${target.email}: ${changes_summary.join(', ') || 'no-op'}`,
      target_id: target.id,
      target_type: 'user',
    })

    let refreshed = listAdminUsers(db, config_dir, cfg, { limit: 10, q: target.email })
    sendAuthJson(res, 200, {
      ok: true,
      user: refreshed.users.find((arg0_u) => arg0_u.id === target.id) || null,
    })
    return
  }

  //6. GET /api/admin/ip-rules
  if (norm_path === '/admin/ip-rules' && req.method === 'GET') {
    let raw_type = Array.isArray(query.type) ? query.type[0] : query.type
    let raw_q = Array.isArray(query.q) ? query.q[0] : query.q
    let include_expired = (Array.isArray(query.include_expired) ? query.include_expired[0] : query.include_expired) === '1'
    let rule_type: IpRuleType | '' = (raw_type === 'ban' || raw_type === 'delist') ? raw_type : ''

    let rules = listIpRules(db, {
      include_expired: include_expired,
      q: raw_q || '',
      rule_type: rule_type,
    })
    sendAuthJson(res, 200, {
      current_actor_ip: getClientIp(req),
      ok: true,
      rules: rules,
    })
    return
  }

  //7. POST /api/admin/ip-rules (Create or update IP ban / IP delisting)
  if (norm_path === '/admin/ip-rules' && req.method === 'POST') {
    if (!can_manage_moderation && !can_manage_security) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Moderation permission required.' })
      return
    }

    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let raw_ip = String(body.payload.ip_pattern || '').trim()
    let raw_type = String(body.payload.rule_type || 'ban').trim().toLowerCase()
    let reason = String(body.payload.reason || '').trim().slice(0, 300)
    let duration_hours_raw = body.payload.duration_hours

    if (raw_type !== 'ban' && raw_type !== 'delist') {
      sendAuthJson(res, 400, { code: 'INVALID_RULE_TYPE', error: 'Rule type must be "ban" or "delist".' })
      return
    }

    let parsed = parseIpOrCidrPattern(raw_ip)
    if (!parsed) {
      sendAuthJson(res, 400, { code: 'INVALID_IP_PATTERN', error: 'Enter a valid IPv4, IPv6, or CIDR address (e.g. 203.0.113.5 or 203.0.113.0/24).' })
      return
    }

    if (isLoopbackIpPattern(parsed.canonical)) {
      sendAuthJson(res, 400, { code: 'LOOPBACK_PROTECTED', error: 'Loopback addresses (127.0.0.1 / ::1) cannot be banned or delisted.' })
      return
    }

    let actor_ip = getClientIp(req)
    if (raw_type === 'ban' && doesIpMatchPattern(actor_ip, parsed.canonical)) {
      sendAuthJson(res, 400, { code: 'SELF_IP_PROTECTED', error: 'You cannot IP-ban your own active IP address.' })
      return
    }

    let expires_at: number | null = null
    if (duration_hours_raw !== null && duration_hours_raw !== undefined && duration_hours_raw !== '') {
      let hours = Number(duration_hours_raw)
      if (!Number.isFinite(hours) || hours <= 0 || hours > 87600) {
        sendAuthJson(res, 400, { code: 'INVALID_DURATION', error: 'Duration must be a positive number of hours or blank for permanent.' })
        return
      }
      expires_at = Date.now() + Math.round(hours*3600000)
    }

    let saved = upsertIpRule(db, {
      created_by_email: actor.email,
      created_by_user_id: actor.id,
      expires_at: expires_at,
      ip_pattern: parsed.canonical,
      reason: reason,
      rule_type: raw_type,
    })
    invalidateIpGuardCache()

    appendModerationAuditLog(db, {
      action: raw_type === 'ban' ? 'ip.ban' : 'ip.delist',
      actor_email: actor.email,
      actor_user_id: actor.id,
      metadata: { expires_at: expires_at, ip_pattern: saved.ip_pattern, reason: saved.reason, rule_type: saved.rule_type },
      summary: `${raw_type === 'ban' ? 'IP banned' : 'IP delisted'} ${saved.ip_pattern}${saved.reason ? ` - ${saved.reason}` : ''}`,
      target_id: saved.id,
      target_type: 'ip_rule',
    })

    sendAuthJson(res, 200, { ok: true, rule: saved })
    return
  }

  //8. DELETE /api/admin/ip-rules/:id
  let ip_match = norm_path.match(IP_RULE_ID_ROUTE_REGEX)
  if (ip_match && req.method === 'DELETE') {
    if (!can_manage_moderation && !can_manage_security) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Moderation permission required.' })
      return
    }
    let rule_id = ip_match[1]
    let existing = findIpRuleById(db, rule_id)
    if (!existing) {
      sendAuthJson(res, 404, { code: 'RULE_NOT_FOUND', error: 'IP rule not found.' })
      return
    }

    deleteIpRule(db, rule_id)
    invalidateIpGuardCache()

    appendModerationAuditLog(db, {
      action: 'ip.remove',
      actor_email: actor.email,
      actor_user_id: actor.id,
      metadata: { ip_pattern: existing.ip_pattern, rule_type: existing.rule_type },
      summary: `Removed ${existing.rule_type} rule for ${existing.ip_pattern}`,
      target_id: existing.id,
      target_type: 'ip_rule',
    })

    sendAuthJson(res, 200, { ok: true })
    return
  }

  //9. GET /api/admin/audit-log
  if (norm_path === '/admin/audit-log' && req.method === 'GET') {
    let raw_limit = Array.isArray(query.limit) ? query.limit[0] : query.limit
    let entries = listModerationAuditLog(db, raw_limit ? parseInt(raw_limit, 10) : 100)
    sendAuthJson(res, 200, { entries: entries, ok: true })
    return
  }

  sendAuthJson(res, 404, { code: 'NOT_FOUND', error: 'Unknown administration route.' })
}
