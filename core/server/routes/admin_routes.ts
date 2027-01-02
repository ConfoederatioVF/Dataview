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
  deleteCustomRoleDefinition,
  deleteIpRule,
  findIpRuleById,
  getAdminOverviewStats,
  listAdminUsers,
  listIpRules,
  listModerationAuditLog,
  resetRoleDefinition,
  updateAdminUserRecord,
  upsertIpRule,
  upsertRoleDefinition,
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
  buildMapmodeCatalogueFromLayers,
  hasServerPermission,
  isValidRoleIdFormat,
  loadEffectivePermissionsSchema,
  sanitiseAllowedLayersList,
  sanitiseMaxConcurrentRasters,
  sanitisePermissionList,
  sanitiseRoleFeatureList,
} from '../auth_permissions_server.ts'
import type { ParsedDataLayer } from '../layer_parser.ts'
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
import { getQueueManager, invalidateQueueAuthCache } from '../queue_manager.ts'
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
  get_layers?: () => Record<string, ParsedDataLayer>
  pathname: string
  query: Record<string, string | string[] | undefined>
  req: IncomingMessage
  res: ServerResponse
  root_dir: string
}

let IP_RULE_ID_ROUTE_REGEX = /^\/admin\/ip-rules\/([A-Za-z0-9_-]{6,64})\/?$/
let OWNER_GATED_PERMISSIONS = ['admin_dashboard', 'manage_permissions']
let ROLE_ID_ROUTE_REGEX = /^\/admin\/roles\/([a-z][a-z0-9_-]{1,31})\/?$/
let ROLE_RESET_ROUTE_REGEX = /^\/admin\/roles\/([a-z][a-z0-9_-]{1,31})\/reset\/?$/
let USER_ID_ROUTE_REGEX = /^\/admin\/users\/([A-Za-z0-9_-]{6,64})\/?$/
let USER_REVOKE_ROUTE_REGEX = /^\/admin\/users\/([A-Za-z0-9_-]{6,64})\/revoke-sessions\/?$/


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
  if (!hasServerPermission(config_dir, actor, 'admin_dashboard', db)) {
    sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Administration privileges required.' })
    return
  }

  let is_owner_actor = actor.role === 'owner'
  let can_manage_users = hasServerPermission(config_dir, actor, 'manage_users', db)
  let can_manage_permissions = hasServerPermission(config_dir, actor, 'manage_permissions', db)
  let can_manage_moderation = hasServerPermission(config_dir, actor, 'manage_moderation', db)
  let can_manage_security = hasServerPermission(config_dir, actor, 'manage_security', db)
  let owner_email_set = new Set<string>(cfg.owner_emails)
  let live_schema = loadEffectivePermissionsSchema(config_dir, db)
  let mapmode_catalogue = buildMapmodeCatalogueFromLayers(
    context.get_layers ? context.get_layers() : {}
  )
  let valid_mapmode_ids = mapmode_catalogue.length > 0
    ? new Set<string>(mapmode_catalogue.map((arg0_m) => arg0_m.id))
    : undefined
  let assignable_role_ids = new Set<string>(
    Object.keys(live_schema.roles).filter((arg0_k) => arg0_k !== 'default')
  )

  //Function body
  //1. GET /api/admin/overview
  if (norm_path === '/admin/overview' && req.method === 'GET') {
    let stats = getAdminOverviewStats(db)
    let io_snap = getForegroundIoSnapshot()
    let mem = process.memoryUsage()
    let queue_summary = getQueueManager(root_dir, config_dir).getOverviewSummary()

    sendAuthJson(res, 200, {
      actor_capabilities: {
        can_manage_moderation: can_manage_moderation,
        can_manage_permissions: can_manage_permissions,
        can_manage_security: can_manage_security,
        can_manage_users: can_manage_users,
        is_owner: is_owner_actor,
      },
      mapmode_catalogue: mapmode_catalogue,
      ok: true,
      owner_emails: cfg.owner_emails,
      permission_catalogue: live_schema.catalogue,
      queue_summary: queue_summary,
      roles: live_schema.roles,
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
    if (!assignable_role_ids.has(raw_role)) {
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
    invalidateQueueAuthCache()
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
      invalidateQueueAuthCache()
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
      if (!assignable_role_ids.has(next_role)) {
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
    invalidateQueueAuthCache()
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

  //9. GET /api/admin/roles
  if (norm_path === '/admin/roles' && req.method === 'GET') {
    sendAuthJson(res, 200, {
      mapmode_catalogue: mapmode_catalogue,
      ok: true,
      permission_catalogue: live_schema.catalogue,
      roles: live_schema.roles,
    })
    return
  }

  //10. POST /api/admin/roles (Create custom role)
  if (norm_path === '/admin/roles' && req.method === 'POST') {
    if (!can_manage_permissions) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Permission management privilege required.' })
      return
    }

    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let role_id = String(body.payload.id || '').trim().toLowerCase()
    let role_name = String(body.payload.name || '').trim().slice(0, 48)
    let role_desc = String(body.payload.description || '').trim().slice(0, 240)

    if (!isValidRoleIdFormat(role_id)) {
      sendAuthJson(res, 400, {
        code: 'INVALID_ROLE_ID',
        error: 'Role ID must start with a letter and use 2-32 lowercase letters, digits, hyphens, or underscores.',
      })
      return
    }
    if (live_schema.roles[role_id]) {
      sendAuthJson(res, 409, { code: 'ROLE_EXISTS', error: 'A role with this ID already exists.' })
      return
    }
    if (!role_name) {
      sendAuthJson(res, 400, { code: 'INVALID_ROLE_NAME', error: 'Please enter a role display name.' })
      return
    }

    let features = sanitiseRoleFeatureList(
      config_dir,
      body.payload.features,
      ['account_management', 'timeline_scrubbing', 'view_default_layers']
    )
    if (!is_owner_actor) {
      features = features.filter((arg0_p) => !OWNER_GATED_PERMISSIONS.includes(arg0_p))
    }
    let allowed_layers = sanitiseAllowedLayersList(body.payload.allowed_layers, valid_mapmode_ids)
    let max_concurrent_rasters = sanitiseMaxConcurrentRasters(body.payload.max_concurrent_rasters)

    upsertRoleDefinition(db, {
      allowed_layers: allowed_layers,
      description: role_desc,
      features: features,
      id: role_id,
      is_builtin: false,
      max_concurrent_rasters: max_concurrent_rasters,
      name: role_name,
      updated_by_email: actor.email,
    })
    invalidateQueueAuthCache()

    appendModerationAuditLog(db, {
      action: 'role.create',
      actor_email: actor.email,
      actor_user_id: actor.id,
      metadata: { allowed_layers: allowed_layers, features: features, max_concurrent_rasters: max_concurrent_rasters, name: role_name },
      summary: `Created role "${role_name}" (${role_id}) with ${features.length} features`,
      target_id: role_id,
      target_type: 'role',
    })

    let next_schema = loadEffectivePermissionsSchema(config_dir, db)
    sendAuthJson(res, 201, {
      ok: true,
      role: next_schema.roles[role_id] || null,
      roles: next_schema.roles,
    })
    return
  }

  //11. POST /api/admin/roles/:id/reset (Reset built-in role to permissions_defines.json5 defaults)
  let role_reset_match = norm_path.match(ROLE_RESET_ROUTE_REGEX)
  if (role_reset_match && req.method === 'POST') {
    if (!can_manage_permissions) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Permission management privilege required.' })
      return
    }

    let role_id = role_reset_match[1]
    let existing_role = live_schema.roles[role_id]
    if (!existing_role) {
      sendAuthJson(res, 404, { code: 'ROLE_NOT_FOUND', error: 'Role not found.' })
      return
    }
    if (existing_role.is_protected || role_id === 'owner') {
      sendAuthJson(res, 403, { code: 'OWNER_PROTECTED', error: 'The Owner role is protected and cannot be modified.' })
      return
    }
    if (!existing_role.is_builtin) {
      sendAuthJson(res, 400, { code: 'NOT_BUILTIN_ROLE', error: 'Only built-in roles can be reset to factory defaults.' })
      return
    }
    if (!is_owner_actor) {
      let cur_set = new Set<string>(existing_role.features)
      let def_set = new Set<string>(existing_role.default_features || [])
      let touches_owner_gated = OWNER_GATED_PERMISSIONS.some((arg0_p) => cur_set.has(arg0_p) !== def_set.has(arg0_p))
      if (touches_owner_gated) {
        sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Only an Owner can change admin dashboard or permission management privileges.' })
        return
      }
    }

    resetRoleDefinition(db, role_id)
    invalidateQueueAuthCache()
    appendModerationAuditLog(db, {
      action: 'role.reset',
      actor_email: actor.email,
      actor_user_id: actor.id,
      metadata: { role_id: role_id },
      summary: `Reset built-in role "${role_id}" to default privileges`,
      target_id: role_id,
      target_type: 'role',
    })

    let next_schema = loadEffectivePermissionsSchema(config_dir, db)
    sendAuthJson(res, 200, {
      ok: true,
      role: next_schema.roles[role_id] || null,
      roles: next_schema.roles,
    })
    return
  }

  //12. PATCH or DELETE /api/admin/roles/:id
  let role_match = norm_path.match(ROLE_ID_ROUTE_REGEX)
  if (role_match && (req.method === 'PATCH' || req.method === 'DELETE')) {
    if (!can_manage_permissions) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Permission management privilege required.' })
      return
    }

    let role_id = role_match[1]
    let existing_role = live_schema.roles[role_id]
    if (!existing_role) {
      sendAuthJson(res, 404, { code: 'ROLE_NOT_FOUND', error: 'Role not found.' })
      return
    }
    if (existing_role.is_protected || role_id === 'owner') {
      sendAuthJson(res, 403, { code: 'OWNER_PROTECTED', error: 'The Owner role is protected and cannot be modified or deleted.' })
      return
    }

    if (req.method === 'DELETE') {
      if (existing_role.is_builtin) {
        sendAuthJson(res, 400, { code: 'BUILTIN_ROLE_PROTECTED', error: 'Built-in roles cannot be deleted.' })
        return
      }
      if (!is_owner_actor && OWNER_GATED_PERMISSIONS.some((arg0_p) => existing_role.features.includes(arg0_p))) {
        sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Only an Owner can delete a role with administration privileges.' })
        return
      }

      let del_result = deleteCustomRoleDefinition(db, role_id)
      invalidateQueueAuthCache()
      appendModerationAuditLog(db, {
        action: 'role.delete',
        actor_email: actor.email,
        actor_user_id: actor.id,
        metadata: { name: existing_role.name, reassigned_users: del_result.reassigned_users },
        summary: `Deleted custom role "${existing_role.name}" (${role_id})${del_result.reassigned_users > 0 ? ` — reassigned ${del_result.reassigned_users} account(s) to member` : ''}`,
        target_id: role_id,
        target_type: 'role',
      })

      let next_schema = loadEffectivePermissionsSchema(config_dir, db)
      sendAuthJson(res, 200, {
        ok: true,
        reassigned_users: del_result.reassigned_users,
        roles: next_schema.roles,
      })
      return
    }

    //PATCH /api/admin/roles/:id
    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }

    let payload = body.payload
    let next_name = (typeof payload.name === 'string')
      ? payload.name.trim().slice(0, 48)
      : existing_role.name
    if (!next_name) {
      sendAuthJson(res, 400, { code: 'INVALID_ROLE_NAME', error: 'Please enter a role display name.' })
      return
    }
    let next_desc = (typeof payload.description === 'string')
      ? payload.description.trim().slice(0, 240)
      : existing_role.description

    let next_features = existing_role.features
    if (Array.isArray(payload.features)) {
      next_features = sanitiseRoleFeatureList(
        config_dir,
        payload.features,
        existing_role.default_features || ['account_management', 'timeline_scrubbing', 'view_default_layers']
      )
      if (!is_owner_actor) {
        let existing_set = new Set<string>(existing_role.features)
        let next_set = new Set<string>(next_features)
        for (let i = 0; i < OWNER_GATED_PERMISSIONS.length; i++) {
          let gp = OWNER_GATED_PERMISSIONS[i]
          if (existing_set.has(gp))
            next_set.add(gp)
          else
            next_set.delete(gp)
        }
        next_features = Array.from(next_set).sort()
      }
    }

    let next_layers = Array.isArray(payload.allowed_layers)
      ? sanitiseAllowedLayersList(payload.allowed_layers, valid_mapmode_ids)
      : existing_role.allowed_layers
    let next_max_concurrent_rasters = (payload.max_concurrent_rasters !== undefined)
      ? sanitiseMaxConcurrentRasters(payload.max_concurrent_rasters)
      : (existing_role.max_concurrent_rasters ?? null)

    let prev_cat = new Set<string>(sanitisePermissionList(config_dir, existing_role.features))
    let next_cat = new Set<string>(sanitisePermissionList(config_dir, next_features))
    let added = Array.from(next_cat).filter((arg0_p) => !prev_cat.has(arg0_p))
    let removed = Array.from(prev_cat).filter((arg0_p) => !next_cat.has(arg0_p))

    upsertRoleDefinition(db, {
      allowed_layers: next_layers,
      description: next_desc,
      features: next_features,
      id: role_id,
      is_builtin: Boolean(existing_role.is_builtin),
      max_concurrent_rasters: next_max_concurrent_rasters,
      name: next_name,
      updated_by_email: actor.email,
    })
    invalidateQueueAuthCache()

    let delta_parts: string[] = []
    if (next_name !== existing_role.name)
      delta_parts.push(`name="${next_name}"`)
    if (added.length > 0)
      delta_parts.push(`+${added.join(', +')}`)
    if (removed.length > 0)
      delta_parts.push(`-${removed.join(', -')}`)
    if (JSON.stringify(next_layers) !== JSON.stringify(existing_role.allowed_layers))
      delta_parts.push(`layers=[${next_layers.join(',')}]`)
    if (next_max_concurrent_rasters !== (existing_role.max_concurrent_rasters ?? null))
      delta_parts.push(`concurrent_rasters=${next_max_concurrent_rasters === null ? 'unlimited' : next_max_concurrent_rasters}`)

    appendModerationAuditLog(db, {
      action: 'role.update',
      actor_email: actor.email,
      actor_user_id: actor.id,
      metadata: {
        added: added,
        allowed_layers: next_layers,
        max_concurrent_rasters: next_max_concurrent_rasters,
        name: next_name,
        removed: removed,
      },
      summary: `Updated role "${next_name}" (${role_id}): ${delta_parts.join('; ') || 'metadata updated'}`,
      target_id: role_id,
      target_type: 'role',
    })

    let next_schema = loadEffectivePermissionsSchema(config_dir, db)
    sendAuthJson(res, 200, {
      ok: true,
      role: next_schema.roles[role_id] || null,
      roles: next_schema.roles,
    })
    return
  }

  //13. GET /api/admin/audit-log
  if (norm_path === '/admin/audit-log' && req.method === 'GET') {
    let raw_limit = Array.isArray(query.limit) ? query.limit[0] : query.limit
    let entries = listModerationAuditLog(db, raw_limit ? parseInt(raw_limit, 10) : 100)
    sendAuthJson(res, 200, { entries: entries, ok: true })
    return
  }

  //14. GET /api/admin/queue (Live load-queue telemetry, config, waiting/active/bypassed entries)
  if (norm_path === '/admin/queue' && req.method === 'GET') {
    let queue_mgr = getQueueManager(root_dir, config_dir)
    sendAuthJson(res, 200, {
      ok: true,
      snapshot: queue_mgr.buildAdminSnapshot(),
    })
    return
  }

  //15. PATCH /api/admin/queue/config (Update and persist load-queue settings)
  if (norm_path === '/admin/queue/config' && req.method === 'PATCH') {
    if (!can_manage_security && !can_manage_moderation && !is_owner_actor) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Security or moderation privilege required to manage queue settings.' })
      return
    }
    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }
    let queue_mgr = getQueueManager(root_dir, config_dir)
    let next_cfg = queue_mgr.updateConfig(body.payload, actor.email)
    appendModerationAuditLog(db, {
      action: 'queue.config_update',
      actor_email: actor.email,
      actor_user_id: actor.id,
      metadata: {
        admissions_paused: next_cfg.admissions_paused,
        admit_rate_per_minute: next_cfg.admit_rate_per_minute,
        auto_trigger_active_http: next_cfg.auto_trigger_active_http,
        auto_trigger_rss_mb: next_cfg.auto_trigger_rss_mb,
        max_active_sessions: next_cfg.max_active_sessions,
        max_queue_size: next_cfg.max_queue_size,
        mode: next_cfg.mode,
      },
      summary: `Updated load queue (mode=${next_cfg.mode}, cap=${next_cfg.max_active_sessions}, paused=${next_cfg.admissions_paused ? 'yes' : 'no'})`,
      target_id: 'default',
      target_type: 'queue',
    })
    sendAuthJson(res, 200, {
      ok: true,
      snapshot: queue_mgr.buildAdminSnapshot(),
    })
    return
  }

  //16. POST /api/admin/queue/config/reset (Reset queue settings to queue_defines.json5 factory defaults)
  if (norm_path === '/admin/queue/config/reset' && req.method === 'POST') {
    if (!can_manage_security && !can_manage_moderation && !is_owner_actor) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Security or moderation privilege required.' })
      return
    }
    let queue_mgr = getQueueManager(root_dir, config_dir)
    let reset_cfg = queue_mgr.resetConfigToDefaults()
    appendModerationAuditLog(db, {
      action: 'queue.config_reset',
      actor_email: actor.email,
      actor_user_id: actor.id,
      metadata: { max_active_sessions: reset_cfg.max_active_sessions, mode: reset_cfg.mode },
      summary: `Reset load queue settings to defaults (mode=${reset_cfg.mode}, cap=${reset_cfg.max_active_sessions})`,
      target_id: 'default',
      target_type: 'queue',
    })
    sendAuthJson(res, 200, {
      ok: true,
      snapshot: queue_mgr.buildAdminSnapshot(),
    })
    return
  }

  //17. POST /api/admin/queue/admit (Manually admit specific ticket, next N, or all waiting visitors)
  if (norm_path === '/admin/queue/admit' && req.method === 'POST') {
    if (!can_manage_security && !can_manage_moderation && !is_owner_actor) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Security or moderation privilege required.' })
      return
    }
    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }
    let queue_mgr = getQueueManager(root_dir, config_dir)
    let payload = body.payload
    let admit_res = queue_mgr.admitWaiting({
      all: Boolean(payload.all === true),
      count: typeof payload.count === 'number' ? payload.count : undefined,
      ticket_id: typeof payload.ticket_id === 'string' ? payload.ticket_id : undefined,
    })
    if (admit_res.admitted_count > 0) {
      appendModerationAuditLog(db, {
        action: 'queue.admit',
        actor_email: actor.email,
        actor_user_id: actor.id,
        metadata: { admitted_count: admit_res.admitted_count, all: Boolean(payload.all), ticket_id: payload.ticket_id || null },
        summary: payload.ticket_id
          ? `Manually admitted queued ticket ${String(payload.ticket_id).slice(0, 10)}`
          : `Manually admitted ${admit_res.admitted_count} waiting visitor(s)`,
        target_id: String(payload.ticket_id || 'waiting_queue'),
        target_type: 'queue',
      })
    }
    sendAuthJson(res, 200, {
      admitted_count: admit_res.admitted_count,
      ok: true,
      snapshot: queue_mgr.buildAdminSnapshot(),
    })
    return
  }

  //18. POST /api/admin/queue/prioritise (Bump a queued visitor to the front of the waiting line)
  if (norm_path === '/admin/queue/prioritise' && req.method === 'POST') {
    if (!can_manage_security && !can_manage_moderation && !is_owner_actor) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Security or moderation privilege required.' })
      return
    }
    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload || typeof body.payload.ticket_id !== 'string') {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: 'Ticket ID required.' })
      return
    }
    let queue_mgr = getQueueManager(root_dir, config_dir)
    let prio_res = queue_mgr.prioritiseWaitingTicket(body.payload.ticket_id)
    if (!prio_res.ok) {
      sendAuthJson(res, 404, { code: 'TICKET_NOT_FOUND', error: 'Waiting queue ticket not found.' })
      return
    }
    appendModerationAuditLog(db, {
      action: 'queue.prioritise',
      actor_email: actor.email,
      actor_user_id: actor.id,
      metadata: { priority: prio_res.priority, ticket_id: body.payload.ticket_id },
      summary: `Prioritised queued ticket ${body.payload.ticket_id.slice(0, 10)} (priority ${prio_res.priority})`,
      target_id: body.payload.ticket_id,
      target_type: 'queue',
    })
    sendAuthJson(res, 200, {
      ok: true,
      snapshot: queue_mgr.buildAdminSnapshot(),
    })
    return
  }

  //19. POST /api/admin/queue/evict (Evict specific active/waiting ticket or clear waiting/active pools)
  if (norm_path === '/admin/queue/evict' && req.method === 'POST') {
    if (!can_manage_security && !can_manage_moderation && !is_owner_actor) {
      sendAuthJson(res, 403, { code: 'FORBIDDEN', error: 'Security or moderation privilege required.' })
      return
    }
    let body = await readJsonBodyAsync(req)
    if (!body.ok || !body.payload) {
      sendAuthJson(res, body.status || 400, { code: 'INVALID_BODY', error: body.error || 'Invalid request body.' })
      return
    }
    let payload = body.payload
    let scope: 'active' | 'waiting' | undefined = (payload.scope === 'active' || payload.scope === 'waiting')
      ? payload.scope
      : undefined
    let queue_mgr = getQueueManager(root_dir, config_dir)
    let evict_res = queue_mgr.evictEntries({
      all_active: Boolean(payload.all_active === true),
      all_waiting: Boolean(payload.all_waiting === true),
      scope: scope,
      ticket_id: typeof payload.ticket_id === 'string' ? payload.ticket_id : undefined,
    })
    if (evict_res.evicted_count > 0) {
      let summary_text = payload.all_waiting
        ? `Cleared ${evict_res.evicted_count} waiting visitor(s) from queue`
        : (payload.all_active
          ? `Evicted all ${evict_res.evicted_count} active non-admin visitor slot(s)`
          : `Evicted ${scope || 'queue'} ticket ${String(payload.ticket_id || '').slice(0, 10)}`)
      appendModerationAuditLog(db, {
        action: 'queue.evict',
        actor_email: actor.email,
        actor_user_id: actor.id,
        metadata: {
          all_active: Boolean(payload.all_active),
          all_waiting: Boolean(payload.all_waiting),
          evicted_count: evict_res.evicted_count,
          scope: scope || null,
          ticket_id: payload.ticket_id || null,
        },
        summary: summary_text,
        target_id: String(payload.ticket_id || (payload.all_active ? 'active_sessions' : 'waiting_queue')),
        target_type: 'queue',
      })
    }
    sendAuthJson(res, 200, {
      evicted_count: evict_res.evicted_count,
      ok: true,
      snapshot: queue_mgr.buildAdminSnapshot(),
    })
    return
  }

  sendAuthJson(res, 404, { code: 'NOT_FOUND', error: 'Unknown administration route.' })
}
