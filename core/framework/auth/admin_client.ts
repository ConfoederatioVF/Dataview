/**
 * Typed HTTP client wrappers for Dataview `/api/admin/*` administration,
 * permissions CRUD, IP moderation, and security audit endpoints.
 *
 * @module core/framework/auth/admin_client
 */

import type { AuthAccountRole } from './auth_types.ts'

export type AdminIpRuleType = 'ban' | 'delist'
export type AdminUserSortDirection = 'asc' | 'desc'
export type AdminUserSortField = '' | 'email' | 'name'

export interface AdminPermissionEntry {
  category: 'administration' | 'data' | 'security'
  description: string
  id: string
  label: string
}

export interface AdminRoleDefinition {
  allowed_layers: string[]
  description: string
  features: string[]
  id: string
  name: string
}

export interface AdminActorCapabilities {
  can_manage_moderation: boolean
  can_manage_permissions: boolean
  can_manage_security: boolean
  can_manage_users: boolean
  is_owner: boolean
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

export interface AdminRuntimeMetrics {
  active_disk_io: number
  active_http: number
  heap_used_mb: number
  rss_mb: number
  uptime_s: number
}

export interface AdminOverviewResponse {
  actor_capabilities?: AdminActorCapabilities
  error?: string
  ok: boolean
  owner_emails?: string[]
  permission_catalogue?: AdminPermissionEntry[]
  roles?: Record<string, AdminRoleDefinition>
  runtime?: AdminRuntimeMetrics
  stats?: AdminOverviewStats
}

export interface AdminUserItem {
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
  role: AuthAccountRole
  suspended_reason: string | null
  updated_at: number
}

export interface AdminIpRuleItem {
  created_at: number
  created_by_email: string | null
  created_by_user_id: string | null
  expires_at: number | null
  hit_count: number
  id: string
  ip_pattern: string
  last_hit_at: number | null
  reason: string
  rule_type: AdminIpRuleType
}

export interface AdminAuditLogItem {
  action: string
  actor_email: string
  actor_user_id: string | null
  created_at: number
  id: string
  metadata: Record<string, any>
  summary: string
  target_id: string
  target_type: 'ip_rule' | 'system' | 'user'
}


/**
 * Shared JSON request helper for `/api/admin/*` routes.
 *
 * @param {string} arg0_url
 * @param {{ body?: any; method?: 'DELETE' | 'GET' | 'PATCH' | 'POST' }} [arg1_options]
 *
 * @returns {Promise<any>}
 */
async function adminFetchJsonAsync (
  arg0_url: string,
  arg1_options?: { body?: any; method?: 'DELETE' | 'GET' | 'PATCH' | 'POST' }
): Promise<any> {
  //Convert from parameters
  let options = (arg1_options) ? arg1_options : {}
  let method = options.method || 'GET'
  let url = arg0_url

  //Function body
  try {
    let headers: Record<string, string> = { Accept: 'application/json' }
    let body_str: string | undefined = undefined
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      body_str = JSON.stringify(options.body)
    }

    let response = await fetch(url, {
      ...(body_str !== undefined ? { body: body_str } : {}),
      cache: 'no-store',
      credentials: 'same-origin',
      headers: headers,
      method: method,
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
      ...parsed,
      ok: true,
    }
  } catch {
    return {
      code: 'NETWORK_ERROR',
      error: 'Unable to reach the Dataview administration server.',
      ok: false,
    }
  }
}


/**
 * Creates or updates an IP ban or IP delisting rule.
 *
 * @param {{ duration_hours?: number | null; ip_pattern: string; reason?: string; rule_type: AdminIpRuleType }} arg0_payload
 *
 * @returns {Promise<{ error?: string; ok: boolean; rule?: AdminIpRuleItem }>}
 */
export function createAdminIpRuleAsync (arg0_payload: {
  duration_hours?: number | null
  ip_pattern: string
  reason?: string
  rule_type: AdminIpRuleType
}): Promise<{ error?: string; ok: boolean; rule?: AdminIpRuleItem }> {
  //Return statement
  return adminFetchJsonAsync('/api/admin/ip-rules', {
    body: arg0_payload,
    method: 'POST',
  })
}


/**
 * Creates a new user account directly from the Admin CRUD dashboard.
 *
 * @param {{ display_name?: string; email: string; email_verified?: boolean; password?: string; permission_grants?: string[]; permission_revokes?: string[]; role: AuthAccountRole }} arg0_payload
 *
 * @returns {Promise<{ error?: string; ok: boolean; user?: AdminUserItem }>}
 */
export function createAdminUserAsync (arg0_payload: {
  display_name?: string
  email: string
  email_verified?: boolean
  password?: string
  permission_grants?: string[]
  permission_revokes?: string[]
  role: AuthAccountRole
}): Promise<{ error?: string; ok: boolean; user?: AdminUserItem }> {
  //Return statement
  return adminFetchJsonAsync('/api/admin/users', {
    body: arg0_payload,
    method: 'POST',
  })
}


/**
 * Deletes/lifts an IP ban or delisting rule by ID.
 *
 * @param {string} arg0_rule_id
 *
 * @returns {Promise<{ error?: string; ok: boolean }>}
 */
export function deleteAdminIpRuleAsync (arg0_rule_id: string): Promise<{ error?: string; ok: boolean }> {
  //Return statement
  return adminFetchJsonAsync(`/api/admin/ip-rules/${encodeURIComponent(arg0_rule_id)}`, {
    method: 'DELETE',
  })
}


/**
 * Permanently deletes a user account, optionally banning or delisting its last seen IP.
 *
 * @param {string} arg0_user_id
 * @param {{ ip_action?: 'ban' | 'delist' | ''; reason?: string }} [arg1_options]
 *
 * @returns {Promise<{ applied_ip_rule?: string | null; error?: string; ok: boolean }>}
 */
export function deleteAdminUserAsync (
  arg0_user_id: string,
  arg1_options?: { ip_action?: 'ban' | 'delist' | ''; reason?: string }
): Promise<{ applied_ip_rule?: string | null; error?: string; ok: boolean }> {
  //Return statement
  return adminFetchJsonAsync(`/api/admin/users/${encodeURIComponent(arg0_user_id)}`, {
    body: arg1_options || {},
    method: 'DELETE',
  })
}


/**
 * Fetches recent moderation and administration audit log entries.
 *
 * @param {number} [arg0_limit]
 *
 * @returns {Promise<{ entries?: AdminAuditLogItem[]; error?: string; ok: boolean }>}
 */
export function fetchAdminAuditLogAsync (
  arg0_limit?: number
): Promise<{ entries?: AdminAuditLogItem[]; error?: string; ok: boolean }> {
  //Declare local instance variables
  let limit = arg0_limit || 100

  //Return statement
  return adminFetchJsonAsync(`/api/admin/audit-log?limit=${limit}`)
}


/**
 * Fetches active/historical IP ban and delisting rules.
 *
 * @param {{ include_expired?: boolean; q?: string; type?: AdminIpRuleType | '' }} [arg0_params]
 *
 * @returns {Promise<{ current_actor_ip?: string; error?: string; ok: boolean; rules?: AdminIpRuleItem[] }>}
 */
export function fetchAdminIpRulesAsync (arg0_params?: {
  include_expired?: boolean
  q?: string
  type?: AdminIpRuleType | ''
}): Promise<{ current_actor_ip?: string; error?: string; ok: boolean; rules?: AdminIpRuleItem[] }> {
  //Declare local instance variables
  let params = new URLSearchParams()
  if (arg0_params?.include_expired)
    params.set('include_expired', '1')
  if (arg0_params?.q)
    params.set('q', arg0_params.q)
  if (arg0_params?.type)
    params.set('type', arg0_params.type)
  let qs = params.toString()

  //Return statement
  return adminFetchJsonAsync(`/api/admin/ip-rules${qs ? `?${qs}` : ''}`)
}


/**
 * Fetches Admin Dashboard summary statistics, runtime traffic telemetry, and permission schema.
 *
 * @returns {Promise<AdminOverviewResponse>}
 */
export function fetchAdminOverviewAsync (): Promise<AdminOverviewResponse> {
  //Return statement
  return adminFetchJsonAsync('/api/admin/overview')
}


/**
 * Fetches filtered and sorted user accounts for the Admin CRUD table.
 *
 * @param {{ limit?: number; offset?: number; q?: string; role?: string; sort_by?: AdminUserSortField; sort_dir?: AdminUserSortDirection; status?: string }} [arg0_params]
 *
 * @returns {Promise<{ error?: string; ok: boolean; total?: number; users?: AdminUserItem[] }>}
 */
export function fetchAdminUsersAsync (arg0_params?: {
  limit?: number
  offset?: number
  q?: string
  role?: string
  sort_by?: AdminUserSortField
  sort_dir?: AdminUserSortDirection
  status?: string
}): Promise<{ error?: string; ok: boolean; total?: number; users?: AdminUserItem[] }> {
  //Declare local instance variables
  let params = new URLSearchParams()
  if (arg0_params?.q)
    params.set('q', arg0_params.q)
  if (arg0_params?.role)
    params.set('role', arg0_params.role)
  if (arg0_params?.status)
    params.set('status', arg0_params.status)
  if (arg0_params?.sort_by)
    params.set('sort_by', arg0_params.sort_by)
  if (arg0_params?.sort_by && arg0_params?.sort_dir)
    params.set('sort_dir', arg0_params.sort_dir)
  if (arg0_params?.limit)
    params.set('limit', String(arg0_params.limit))
  if (arg0_params?.offset)
    params.set('offset', String(arg0_params.offset))
  let qs = params.toString()

  //Return statement
  return adminFetchJsonAsync(`/api/admin/users${qs ? `?${qs}` : ''}`)
}


/**
 * Force-revokes all active sessions for a specific user account.
 *
 * @param {string} arg0_user_id
 *
 * @returns {Promise<{ error?: string; ok: boolean }>}
 */
export function revokeAdminUserSessionsAsync (arg0_user_id: string): Promise<{ error?: string; ok: boolean }> {
  //Return statement
  return adminFetchJsonAsync(`/api/admin/users/${encodeURIComponent(arg0_user_id)}/revoke-sessions`, {
    body: {},
    method: 'POST',
  })
}


/**
 * Updates a user account's display name, role, verification status, suspension, or permissions.
 *
 * @param {string} arg0_user_id
 * @param {{ display_name?: string; email_verified?: boolean; is_suspended?: boolean; new_password?: string; permission_grants?: string[]; permission_revokes?: string[]; role?: AuthAccountRole; suspended_reason?: string }} arg1_updates
 *
 * @returns {Promise<{ error?: string; ok: boolean; user?: AdminUserItem }>}
 */
export function updateAdminUserAsync (
  arg0_user_id: string,
  arg1_updates: {
    display_name?: string
    email_verified?: boolean
    is_suspended?: boolean
    new_password?: string
    permission_grants?: string[]
    permission_revokes?: string[]
    role?: AuthAccountRole
    suspended_reason?: string
  }
): Promise<{ error?: string; ok: boolean; user?: AdminUserItem }> {
  //Return statement
  return adminFetchJsonAsync(`/api/admin/users/${encodeURIComponent(arg0_user_id)}`, {
    body: arg1_updates,
    method: 'PATCH',
  })
}
