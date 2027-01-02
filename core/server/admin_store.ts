/**
 * Administrative CRUD persistence helpers for Dataview user management, granular
 * permissions overrides, IP bans/delistings, and the immutable moderation audit log.
 *
 * @module core/server/admin_store
 */

import type { DatabaseSync } from 'node:sqlite'
import type { ServerAuthConfig } from './auth_config_loader.ts'
import { generateRandomToken } from './auth_crypto.ts'
import { computeEffectivePermissions, isValidRoleIdFormat } from './auth_permissions_server.ts'
import type { StoredAccountRole } from './auth_store.ts'

export type IpRuleType = 'ban' | 'delist'

export interface AdminUserListItem {
  active_sessions_count: number
  avatar_url: string | null
  created_at: number
  display_name: string
  effective_permissions: string[]
  email: string
  email_verified: boolean
  google_email: string | null
  google_linked: boolean
  has_password: boolean
  id: string
  is_protected_owner: boolean
  is_suspended: boolean
  last_ip: string | null
  last_login_at: number | null
  pending_email: string | null
  permission_grants: string[]
  permission_revokes: string[]
  role: StoredAccountRole
  suspended_reason: string | null
  updated_at: number
}

export interface StoredIpRule {
  created_at: number
  created_by_email: string | null
  created_by_user_id: string | null
  expires_at: number | null
  hit_count: number
  id: string
  ip_pattern: string
  last_hit_at: number | null
  reason: string
  rule_type: IpRuleType
}

export interface ModerationAuditEntry {
  action: string
  actor_email: string
  actor_user_id: string | null
  created_at: number
  id: string
  metadata: Record<string, any>
  summary: string
  target_id: string
  target_type: 'ip_rule' | 'queue' | 'role' | 'system' | 'user'
}

export interface StoredQueueSettingsOverride {
  config: Record<string, any>
  updated_at: number
  updated_by_email: string | null
}

export interface AdminOverviewStats {
  active_bans: number
  active_delistings: number
  active_sessions: number
  role_counts: Record<string, number>
  suspended_users: number
  total_blocked_hits: number
  total_users: number
  verified_users: number
}


/**
 * Appends a structured moderation/administration event to `moderation_audit_log`.
 *
 * @param {DatabaseSync} arg0_db
 * @param {{ action: string; actor_email: string; actor_user_id?: string | null; metadata?: Record<string, any>; summary: string; target_id: string; target_type: 'ip_rule' | 'queue' | 'role' | 'system' | 'user' }} arg1_entry
 *
 * @returns {void}
 */
export function appendModerationAuditLog (
  arg0_db: DatabaseSync,
  arg1_entry: {
    action: string
    actor_email: string
    actor_user_id?: string | null
    metadata?: Record<string, any>
    summary: string
    target_id: string
    target_type: 'ip_rule' | 'queue' | 'role' | 'system' | 'user'
  }
): void {
  //Convert from parameters
  let db = arg0_db
  let entry = arg1_entry

  //Declare local instance variables
  let id = generateRandomToken(16)
  let now_ms = Date.now()
  let metadata_json = '{}'

  //Function body
  try {
    if (entry.metadata && typeof entry.metadata === 'object')
      metadata_json = JSON.stringify(entry.metadata)
  } catch {}

  db.prepare(`
    INSERT INTO moderation_audit_log (
      id, actor_user_id, actor_email, action, target_type, target_id, summary, metadata_json, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    entry.actor_user_id || null,
    entry.actor_email,
    entry.action,
    entry.target_type,
    entry.target_id,
    entry.summary,
    metadata_json,
    now_ms
  )
}


/**
 * Deletes a custom role definition from SQLite and reassigns any accounts holding it to `'member'`.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_role_id
 *
 * @returns {{ deleted: boolean; reassigned_users: number }}
 */
export function deleteCustomRoleDefinition (
  arg0_db: DatabaseSync,
  arg1_role_id: string
): { deleted: boolean; reassigned_users: number } {
  //Convert from parameters
  let db = arg0_db
  let role_id = String(arg1_role_id || '').trim().toLowerCase()

  //Declare local instance variables
  let now_ms = Date.now()

  //Function body
  let reassign_res = db.prepare(`
    UPDATE users
    SET role = 'member', updated_at = ?
    WHERE role = ?
  `).run(now_ms, role_id)
  let del_res = db.prepare('DELETE FROM role_definitions WHERE id = ? AND is_builtin = 0').run(role_id)

  //Return statement
  return {
    deleted: Number(del_res.changes || 0) > 0,
    reassigned_users: Number(reassign_res.changes || 0),
  }
}


/**
 * Deletes an IP ban/delist rule by ID.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_rule_id
 *
 * @returns {boolean}
 */
export function deleteIpRule (arg0_db: DatabaseSync, arg1_rule_id: string): boolean {
  //Convert from parameters
  let db = arg0_db
  let rule_id = arg1_rule_id

  //Function body
  let res = db.prepare('DELETE FROM ip_rules WHERE id = ?').run(rule_id)

  //Return statement
  return Number(res.changes || 0) > 0
}


/**
 * Looks up a single IP rule by its primary ID.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_rule_id
 *
 * @returns {StoredIpRule | null}
 */
export function findIpRuleById (arg0_db: DatabaseSync, arg1_rule_id: string): StoredIpRule | null {
  //Convert from parameters
  let db = arg0_db
  let rule_id = arg1_rule_id

  //Declare local instance variables
  let row = db.prepare('SELECT * FROM ip_rules WHERE id = ? LIMIT 1').get(rule_id) as any

  //Return statement
  return row ? mapIpRuleRow(row) : null
}


/**
 * Computes aggregate user, session, role, and IP moderation statistics for the Admin Dashboard.
 *
 * @param {DatabaseSync} arg0_db
 *
 * @returns {AdminOverviewStats}
 */
export function getAdminOverviewStats (arg0_db: DatabaseSync): AdminOverviewStats {
  //Convert from parameters
  let db = arg0_db

  //Declare local instance variables
  let now_ms = Date.now()
  let role_counts: Record<string, number> = {
    member: 0,
    owner: 0,
  }

  //Function body
  let u_row = db.prepare(`
    SELECT
      COUNT(*) AS total_users,
      SUM(CASE WHEN email_verified_at IS NOT NULL THEN 1 ELSE 0 END) AS verified_users,
      SUM(CASE WHEN is_suspended != 0 THEN 1 ELSE 0 END) AS suspended_users
    FROM users
  `).get() as any

  let r_rows = db.prepare('SELECT role, COUNT(*) AS cnt FROM users GROUP BY role').all() as any[]
  for (let i = 0; i < r_rows.length; i++) {
    let rk = String(r_rows[i].role || 'member')
    role_counts[rk] = Number(r_rows[i].cnt || 0)
  }

  let s_row = db.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE expires_at > ?').get(now_ms) as any
  let ip_row = db.prepare(`
    SELECT
      SUM(CASE WHEN rule_type = 'ban' AND (expires_at IS NULL OR expires_at > ?) THEN 1 ELSE 0 END) AS active_bans,
      SUM(CASE WHEN rule_type = 'delist' AND (expires_at IS NULL OR expires_at > ?) THEN 1 ELSE 0 END) AS active_delistings,
      COALESCE(SUM(hit_count), 0) AS total_blocked_hits
    FROM ip_rules
  `).get(now_ms, now_ms) as any

  //Return statement
  return {
    active_bans: Number(ip_row?.active_bans || 0),
    active_delistings: Number(ip_row?.active_delistings || 0),
    active_sessions: Number(s_row?.cnt || 0),
    role_counts: role_counts,
    suspended_users: Number(u_row?.suspended_users || 0),
    total_blocked_hits: Number(ip_row?.total_blocked_hits || 0),
    total_users: Number(u_row?.total_users || 0),
    verified_users: Number(u_row?.verified_users || 0),
  }
}


/**
 * Lists users for the Admin CRUD table with search, role, status filtering, and sorting.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_config_dir
 * @param {ServerAuthConfig} arg2_cfg
 * @param {{ limit?: number; offset?: number; q?: string; role?: string; sort_by?: string; sort_dir?: string; status?: string }} [arg3_options]
 *
 * @returns {{ total: number; users: AdminUserListItem[] }}
 */
export function listAdminUsers (
  arg0_db: DatabaseSync,
  arg1_config_dir: string,
  arg2_cfg: ServerAuthConfig,
  arg3_options?: {
    limit?: number
    offset?: number
    q?: string
    role?: string
    sort_by?: string
    sort_dir?: string
    status?: string
  }
): { total: number; users: AdminUserListItem[] } {
  //Convert from parameters
  let cfg = arg2_cfg
  let config_dir = arg1_config_dir
  let db = arg0_db
  let options = (arg3_options) ? arg3_options : {}

  //Declare local instance variables
  let limit = Math.max(1, Math.min(200, Math.trunc(options.limit || 100)))
  let now_ms = Date.now()
  let offset = Math.max(0, Math.trunc(options.offset || 0))
  let params: any[] = []
  let sort_by = String(options.sort_by || '').trim().toLowerCase()
  let sort_dir = String(options.sort_dir || '').trim().toLowerCase()
  let where_clauses: string[] = []

  //Function body
  let q = String(options.q || '').trim().toLowerCase()
  if (q) {
    let like_q = `%${q}%`
    where_clauses.push('(LOWER(u.email) LIKE ? OR LOWER(u.display_name) LIKE ? OR LOWER(COALESCE(u.last_ip, \'\')) LIKE ?)')
    params.push(like_q, like_q, like_q)
  }

  let role_filter = String(options.role || '').trim().toLowerCase()
  if (role_filter && isValidRoleIdFormat(role_filter)) {
    where_clauses.push('u.role = ?')
    params.push(role_filter)
  }

  let status_filter = String(options.status || '').trim().toLowerCase()
  if (status_filter === 'verified') {
    where_clauses.push('u.email_verified_at IS NOT NULL AND u.is_suspended = 0')
  } else if (status_filter === 'unverified') {
    where_clauses.push('u.email_verified_at IS NULL')
  } else if (status_filter === 'suspended') {
    where_clauses.push('u.is_suspended != 0')
  }

  let sort_dir_sql = (sort_dir === 'desc') ? 'DESC' : 'ASC'
  let order_sql = `
      CASE u.role
        WHEN 'owner' THEN 0
        WHEN 'member' THEN 2
        ELSE 1
      END ASC,
      u.created_at DESC
  `
  if (sort_by === 'name') {
    order_sql = `LOWER(u.display_name) ${sort_dir_sql}, LOWER(u.email) ASC`
  } else if (sort_by === 'email') {
    order_sql = `LOWER(u.email) ${sort_dir_sql}, LOWER(u.display_name) ASC`
  }

  let where_sql = where_clauses.length > 0 ? `WHERE ${where_clauses.join(' AND ')}` : ''
  let count_row = db.prepare(`SELECT COUNT(*) AS total FROM users u ${where_sql}`).get(...params) as any
  let total = Number(count_row?.total || 0)

  let rows = db.prepare(`
    SELECT
      u.*,
      oi.provider_email AS google_email,
      (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS active_sessions_count
    FROM users u
    LEFT JOIN oauth_identities oi ON oi.user_id = u.id AND oi.provider = 'google'
    ${where_sql}
    ORDER BY ${order_sql}
    LIMIT ? OFFSET ?
  `).all(now_ms, ...params, limit, offset) as any[]

  let owner_set = new Set<string>(cfg.owner_emails)
  let users: AdminUserListItem[] = []

  for (let i = 0; i < rows.length; i++) {
    let row = rows[i]
    let raw_role = String(row.role || 'member').trim().toLowerCase()
    let role: StoredAccountRole = (isValidRoleIdFormat(raw_role) && raw_role !== 'default')
      ? (raw_role as StoredAccountRole)
      : 'member'
    let grants = parseJsonStringArray(row.permission_grants)
    let revokes = parseJsonStringArray(row.permission_revokes)
    let email = String(row.email || '')

    users.push({
      active_sessions_count: Number(row.active_sessions_count || 0),
      avatar_url: row.avatar_url ? String(row.avatar_url) : null,
      created_at: Number(row.created_at),
      display_name: String(row.display_name || ''),
      effective_permissions: computeEffectivePermissions(config_dir, role, grants, revokes, db),
      email: email,
      email_verified: row.email_verified_at !== null && row.email_verified_at !== undefined,
      google_email: row.google_email ? String(row.google_email) : null,
      google_linked: Boolean(row.google_email),
      has_password: Boolean(row.password_hash),
      id: String(row.id),
      is_protected_owner: owner_set.has(email.toLowerCase()),
      is_suspended: Boolean(row.is_suspended),
      last_ip: row.last_ip ? String(row.last_ip) : null,
      last_login_at: (row.last_login_at !== null && row.last_login_at !== undefined) ? Number(row.last_login_at) : null,
      pending_email: row.pending_email ? String(row.pending_email) : null,
      permission_grants: grants,
      permission_revokes: revokes,
      role: role,
      suspended_reason: row.suspended_reason ? String(row.suspended_reason) : null,
      updated_at: Number(row.updated_at),
    })
  }

  //Return statement
  return { total: total, users: users }
}


/**
 * Lists IP ban and delisting rules, optionally filtered by rule type or search pattern.
 *
 * @param {DatabaseSync} arg0_db
 * @param {{ include_expired?: boolean; q?: string; rule_type?: IpRuleType | '' }} [arg1_options]
 *
 * @returns {StoredIpRule[]}
 */
export function listIpRules (
  arg0_db: DatabaseSync,
  arg1_options?: { include_expired?: boolean; q?: string; rule_type?: IpRuleType | '' }
): StoredIpRule[] {
  //Convert from parameters
  let db = arg0_db
  let options = (arg1_options) ? arg1_options : {}

  //Declare local instance variables
  let now_ms = Date.now()
  let params: any[] = []
  let where_clauses: string[] = []

  //Function body
  if (!options.include_expired) {
    where_clauses.push('(expires_at IS NULL OR expires_at > ?)')
    params.push(now_ms)
  }
  if (options.rule_type === 'ban' || options.rule_type === 'delist') {
    where_clauses.push('rule_type = ?')
    params.push(options.rule_type)
  }
  let q = String(options.q || '').trim().toLowerCase()
  if (q) {
    let like_q = `%${q}%`
    where_clauses.push('(LOWER(ip_pattern) LIKE ? OR LOWER(reason) LIKE ?)')
    params.push(like_q, like_q)
  }

  let where_sql = where_clauses.length > 0 ? `WHERE ${where_clauses.join(' AND ')}` : ''
  let rows = db.prepare(`
    SELECT * FROM ip_rules
    ${where_sql}
    ORDER BY created_at DESC
    LIMIT 500
  `).all(...params) as any[]

  //Return statement
  return rows.map(mapIpRuleRow)
}


/**
 * Returns recent moderation, permission, and security audit log entries (newest first).
 *
 * @param {DatabaseSync} arg0_db
 * @param {number} [arg1_limit]
 *
 * @returns {ModerationAuditEntry[]}
 */
export function listModerationAuditLog (
  arg0_db: DatabaseSync,
  arg1_limit?: number
): ModerationAuditEntry[] {
  //Convert from parameters
  let db = arg0_db
  let limit = Math.max(1, Math.min(250, Math.trunc(arg1_limit || 100)))

  //Declare local instance variables
  let rows = db.prepare(`
    SELECT * FROM moderation_audit_log
    ORDER BY created_at DESC
    LIMIT ?
  `).all(limit) as any[]

  //Return statement
  return rows.map((arg0_row) => {
    let meta: Record<string, any> = {}
    try {
      let parsed = JSON.parse(String(arg0_row.metadata_json || '{}'))
      if (parsed && typeof parsed === 'object')
        meta = parsed
    } catch {}
    let raw_target_type = String(arg0_row.target_type || 'system')
    let target_type: 'ip_rule' | 'queue' | 'role' | 'system' | 'user' = (
      raw_target_type === 'user' ||
      raw_target_type === 'ip_rule' ||
      raw_target_type === 'queue' ||
      raw_target_type === 'role'
    )
      ? raw_target_type
      : 'system'
    return {
      action: String(arg0_row.action || ''),
      actor_email: String(arg0_row.actor_email || ''),
      actor_user_id: arg0_row.actor_user_id ? String(arg0_row.actor_user_id) : null,
      created_at: Number(arg0_row.created_at),
      id: String(arg0_row.id),
      metadata: meta,
      summary: String(arg0_row.summary || ''),
      target_id: String(arg0_row.target_id || ''),
      target_type: target_type,
    }
  })
}


/**
 * Maps a raw SQLite row from `ip_rules` to `StoredIpRule`.
 *
 * @param {Record<string, any>} arg0_row
 *
 * @returns {StoredIpRule}
 */
function mapIpRuleRow (arg0_row: Record<string, any>): StoredIpRule {
  //Convert from parameters
  let row = arg0_row

  //Return statement
  return {
    created_at: Number(row.created_at),
    created_by_email: row.created_by_email ? String(row.created_by_email) : null,
    created_by_user_id: row.created_by_user_id ? String(row.created_by_user_id) : null,
    expires_at: (row.expires_at !== null && row.expires_at !== undefined) ? Number(row.expires_at) : null,
    hit_count: Number(row.hit_count || 0),
    id: String(row.id),
    ip_pattern: String(row.ip_pattern || ''),
    last_hit_at: (row.last_hit_at !== null && row.last_hit_at !== undefined) ? Number(row.last_hit_at) : null,
    reason: String(row.reason || ''),
    rule_type: row.rule_type === 'delist' ? 'delist' : 'ban',
  }
}


/**
 * Parses a JSON array column safely into a string array.
 *
 * @param {any} arg0_raw
 *
 * @returns {string[]}
 */
export function parseJsonStringArray (arg0_raw: any): string[] {
  //Convert from parameters
  let raw = arg0_raw

  //Guard clauses
  if (typeof raw !== 'string' || !raw.trim())
    return []

  //Function body
  try {
    let parsed = JSON.parse(raw)
    if (Array.isArray(parsed))
      return parsed.map((arg0_s) => String(arg0_s || '').trim()).filter(Boolean)
  } catch {}

  //Return statement
  return []
}


/**
 * Updates editable administrative attributes on a user account in SQLite.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_user_id
 * @param {{ display_name?: string; email_verified_at?: number | null; is_suspended?: boolean; password_hash?: string | null; permission_grants?: string[]; permission_revokes?: string[]; role?: StoredAccountRole; suspended_reason?: string | null }} arg2_updates
 *
 * @returns {void}
 */
export function updateAdminUserRecord (
  arg0_db: DatabaseSync,
  arg1_user_id: string,
  arg2_updates: {
    display_name?: string
    email_verified_at?: number | null
    is_suspended?: boolean
    password_hash?: string | null
    permission_grants?: string[]
    permission_revokes?: string[]
    role?: StoredAccountRole
    suspended_reason?: string | null
  }
): void {
  //Convert from parameters
  let db = arg0_db
  let updates = arg2_updates
  let user_id = arg1_user_id

  //Declare local instance variables
  let now_ms = Date.now()
  let params: any[] = []
  let set_clauses: string[] = []

  //Function body
  if (updates.display_name !== undefined) {
    set_clauses.push('display_name = ?')
    params.push(updates.display_name)
  }
  if (updates.role !== undefined && isValidRoleIdFormat(updates.role) && updates.role !== 'default') {
    set_clauses.push('role = ?')
    params.push(updates.role.trim().toLowerCase())
  }
  if (updates.email_verified_at !== undefined) {
    set_clauses.push('email_verified_at = ?')
    params.push(updates.email_verified_at)
  }
  if (updates.is_suspended !== undefined) {
    set_clauses.push('is_suspended = ?')
    params.push(updates.is_suspended ? 1 : 0)
  }
  if (updates.suspended_reason !== undefined) {
    set_clauses.push('suspended_reason = ?')
    params.push(updates.suspended_reason)
  }
  if (updates.permission_grants !== undefined) {
    set_clauses.push('permission_grants = ?')
    params.push(JSON.stringify(updates.permission_grants))
  }
  if (updates.permission_revokes !== undefined) {
    set_clauses.push('permission_revokes = ?')
    params.push(JSON.stringify(updates.permission_revokes))
  }
  if (updates.password_hash !== undefined) {
    set_clauses.push('password_hash = ?')
    params.push(updates.password_hash)
  }

  if (set_clauses.length === 0)
    return

  set_clauses.push('updated_at = ?')
  params.push(now_ms)
  params.push(user_id)

  db.prepare(`UPDATE users SET ${set_clauses.join(', ')} WHERE id = ?`).run(...params)
}


/**
 * Removes any SQLite override row for a built-in role so it reverts to `permissions_defines.json5` defaults.
 *
 * @param {DatabaseSync} arg0_db
 * @param {string} arg1_role_id
 *
 * @returns {boolean}
 */
export function resetRoleDefinition (arg0_db: DatabaseSync, arg1_role_id: string): boolean {
  //Convert from parameters
  let db = arg0_db
  let role_id = String(arg1_role_id || '').trim().toLowerCase()

  //Function body
  let res = db.prepare('DELETE FROM role_definitions WHERE id = ? AND is_builtin = 1').run(role_id)

  //Return statement
  return Number(res.changes || 0) > 0
}


/**
 * Inserts or updates a built-in role override or custom role definition in SQLite.
 *
 * @param {DatabaseSync} arg0_db
 * @param {{ allowed_layers: string[]; description: string; features: string[]; id: string; is_builtin: boolean; max_concurrent_rasters?: number | null; name: string; updated_by_email?: string | null }} arg1_role
 *
 * @returns {void}
 */
export function upsertRoleDefinition (
  arg0_db: DatabaseSync,
  arg1_role: {
    allowed_layers: string[]
    description: string
    features: string[]
    id: string
    is_builtin: boolean
    max_concurrent_rasters?: number | null
    name: string
    updated_by_email?: string | null
  }
): void {
  //Convert from parameters
  let db = arg0_db
  let role = arg1_role

  //Declare local instance variables
  let now_ms = Date.now()
  let stored_max_rasters = (role.max_concurrent_rasters === null || role.max_concurrent_rasters === undefined)
    ? -1
    : role.max_concurrent_rasters

  //Function body
  db.prepare(`
    INSERT INTO role_definitions (
      id, name, description, features_json, allowed_layers_json,
      max_concurrent_rasters, is_builtin, updated_at, updated_by_email
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      features_json = excluded.features_json,
      allowed_layers_json = excluded.allowed_layers_json,
      max_concurrent_rasters = excluded.max_concurrent_rasters,
      is_builtin = excluded.is_builtin,
      updated_at = excluded.updated_at,
      updated_by_email = excluded.updated_by_email
  `).run(
    role.id,
    role.name,
    role.description,
    JSON.stringify(role.features),
    JSON.stringify(role.allowed_layers),
    stored_max_rasters,
    role.is_builtin ? 1 : 0,
    now_ms,
    role.updated_by_email || null
  )
}


/**
 * Inserts or updates an IP ban/delisting rule by normalised `ip_pattern`.
 *
 * @param {DatabaseSync} arg0_db
 * @param {{ created_by_email?: string | null; created_by_user_id?: string | null; expires_at?: number | null; ip_pattern: string; reason?: string; rule_type: IpRuleType }} arg1_rule
 *
 * @returns {StoredIpRule}
 */
export function upsertIpRule (
  arg0_db: DatabaseSync,
  arg1_rule: {
    created_by_email?: string | null
    created_by_user_id?: string | null
    expires_at?: number | null
    ip_pattern: string
    reason?: string
    rule_type: IpRuleType
  }
): StoredIpRule {
  //Convert from parameters
  let db = arg0_db
  let rule = arg1_rule

  //Declare local instance variables
  let id = generateRandomToken(16)
  let now_ms = Date.now()
  let reason = String(rule.reason || '').trim().slice(0, 300)

  //Function body
  db.prepare(`
    INSERT INTO ip_rules (
      id, ip_pattern, rule_type, reason, created_by_user_id, created_by_email,
      created_at, expires_at, hit_count, last_hit_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
    ON CONFLICT(ip_pattern) DO UPDATE SET
      rule_type = excluded.rule_type,
      reason = excluded.reason,
      created_by_user_id = excluded.created_by_user_id,
      created_by_email = excluded.created_by_email,
      created_at = excluded.created_at,
      expires_at = excluded.expires_at
  `).run(
    id,
    rule.ip_pattern,
    rule.rule_type,
    reason,
    rule.created_by_user_id || null,
    rule.created_by_email || null,
    now_ms,
    rule.expires_at ?? null
  )

  let saved = db.prepare('SELECT * FROM ip_rules WHERE ip_pattern = ? LIMIT 1').get(rule.ip_pattern) as any

  //Return statement
  return mapIpRuleRow(saved)
}


/**
 * Deletes any stored SQLite queue settings override so factory `queue_defines.json5` defaults apply.
 *
 * @param {DatabaseSync} arg0_db
 *
 * @returns {boolean}
 */
export function deleteStoredQueueSettingsOverride (arg0_db: DatabaseSync): boolean {
  //Convert from parameters
  let db = arg0_db

  //Function body
  let res = db.prepare("DELETE FROM queue_settings WHERE id = 'default'").run()

  //Return statement
  return Number(res.changes || 0) > 0
}


/**
 * Reads the persisted SQLite queue settings override row, or `null` if defaults are in effect.
 *
 * @param {DatabaseSync} arg0_db
 *
 * @returns {StoredQueueSettingsOverride | null}
 */
export function getStoredQueueSettingsOverride (arg0_db: DatabaseSync): StoredQueueSettingsOverride | null {
  //Convert from parameters
  let db = arg0_db

  //Declare local instance variables
  let row = db.prepare("SELECT config_json, updated_at, updated_by_email FROM queue_settings WHERE id = 'default' LIMIT 1").get() as any

  //Guard clauses
  if (!row)
    return null

  //Function body
  try {
    let parsed = JSON.parse(String(row.config_json || '{}'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        config: parsed,
        updated_at: Number(row.updated_at || 0),
        updated_by_email: row.updated_by_email ? String(row.updated_by_email) : null,
      }
    }
  } catch {}

  //Return statement
  return null
}


/**
 * Persists runtime queue settings overrides into SQLite `queue_settings`.
 *
 * @param {DatabaseSync} arg0_db
 * @param {Record<string, any>} arg1_config
 * @param {string | null} [arg2_updated_by_email]
 *
 * @returns {{ updated_at: number; updated_by_email: string | null }}
 */
export function upsertStoredQueueSettingsOverride (
  arg0_db: DatabaseSync,
  arg1_config: Record<string, any>,
  arg2_updated_by_email?: string | null
): { updated_at: number; updated_by_email: string | null } {
  //Convert from parameters
  let config = arg1_config
  let db = arg0_db
  let updated_by_email = arg2_updated_by_email || null

  //Declare local instance variables
  let now_ms = Date.now()

  //Function body
  db.prepare(`
    INSERT INTO queue_settings (id, config_json, updated_at, updated_by_email)
    VALUES ('default', ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      config_json = excluded.config_json,
      updated_at = excluded.updated_at,
      updated_by_email = excluded.updated_by_email
  `).run(JSON.stringify(config), now_ms, updated_by_email)

  //Return statement
  return {
    updated_at: now_ms,
    updated_by_email: updated_by_email,
  }
}
