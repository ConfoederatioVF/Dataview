/**
 * Typed HTTP client wrappers for Dataview `/api/admin/*` administration,
 * permissions CRUD, IP moderation, and security audit endpoints.
 *
 * @module core/framework/auth/admin_client
 */

import type {
  QueueActiveItem,
  QueueAdminSnapshot,
  QueueBypassItem,
  QueueBypassReason,
  QueueConfig,
  QueueCounters,
  QueueMode,
  QueueOverviewSummary,
  QueueRuntimePressure,
  QueueWaitingItem,
} from '@framework/config/queue_types.ts'
import type { AuthAccountRole } from './auth_types.ts'

export type {
  QueueActiveItem,
  QueueAdminSnapshot,
  QueueBypassItem,
  QueueBypassReason,
  QueueConfig,
  QueueCounters,
  QueueMode,
  QueueOverviewSummary,
  QueueRuntimePressure,
  QueueWaitingItem,
}

export type AdminIpRuleType = 'ban' | 'delist'
export type AdminUserSortDirection = 'asc' | 'desc'
export type AdminUserSortField = '' | 'email' | 'name'

export interface AdminMapmodeEntry {
  category: string
  icon?: string
  id: string
  name: string
  short_name?: string
  type: string
}

export interface AdminPermissionEntry {
  category: 'administration' | 'data' | 'security'
  description: string
  id: string
  label: string
}

export interface AdminRoleDefinition {
  allowed_layers: string[]
  default_allowed_layers?: string[]
  default_features?: string[]
  default_max_concurrent_rasters?: number | null
  description: string
  features: string[]
  id: string
  is_assignable?: boolean
  is_builtin?: boolean
  is_customised?: boolean
  is_protected?: boolean
  max_concurrent_rasters?: number | null
  name: string
  updated_at?: number | null
  updated_by_email?: string | null
  user_count?: number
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
  mapmode_catalogue?: AdminMapmodeEntry[]
  ok: boolean
  owner_emails?: string[]
  permission_catalogue?: AdminPermissionEntry[]
  queue_summary?: QueueOverviewSummary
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
  target_type: 'ip_rule' | 'queue' | 'role' | 'system' | 'user'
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
 * Creates a new custom role with configured privileges, data layer access, and concurrent raster limit.
 *
 * @param {{ allowed_layers: string[]; description?: string; features: string[]; id: string; max_concurrent_rasters?: number | null; name: string }} arg0_payload
 *
 * @returns {Promise<{ error?: string; ok: boolean; role?: AdminRoleDefinition; roles?: Record<string, AdminRoleDefinition> }>}
 */
export function createAdminRoleAsync (arg0_payload: {
  allowed_layers: string[]
  description?: string
  features: string[]
  id: string
  max_concurrent_rasters?: number | null
  name: string
}): Promise<{ error?: string; ok: boolean; role?: AdminRoleDefinition; roles?: Record<string, AdminRoleDefinition> }> {
  //Return statement
  return adminFetchJsonAsync('/api/admin/roles', {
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
 * Deletes a custom role definition and reassigns any accounts holding it to `member`.
 *
 * @param {string} arg0_role_id
 *
 * @returns {Promise<{ error?: string; ok: boolean; reassigned_users?: number; roles?: Record<string, AdminRoleDefinition> }>}
 */
export function deleteAdminRoleAsync (
  arg0_role_id: string
): Promise<{ error?: string; ok: boolean; reassigned_users?: number; roles?: Record<string, AdminRoleDefinition> }> {
  //Return statement
  return adminFetchJsonAsync(`/api/admin/roles/${encodeURIComponent(arg0_role_id)}`, {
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
 * Fetches live role definitions, mapmode catalogue, and permission catalogue.
 *
 * @returns {Promise<{ error?: string; mapmode_catalogue?: AdminMapmodeEntry[]; ok: boolean; permission_catalogue?: AdminPermissionEntry[]; roles?: Record<string, AdminRoleDefinition> }>}
 */
export function fetchAdminRolesAsync (): Promise<{
  error?: string
  mapmode_catalogue?: AdminMapmodeEntry[]
  ok: boolean
  permission_catalogue?: AdminPermissionEntry[]
  roles?: Record<string, AdminRoleDefinition>
}> {
  //Return statement
  return adminFetchJsonAsync('/api/admin/roles')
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
 * Resets a customised built-in role back to its `permissions_defines.json5` defaults.
 *
 * @param {string} arg0_role_id
 *
 * @returns {Promise<{ error?: string; ok: boolean; role?: AdminRoleDefinition; roles?: Record<string, AdminRoleDefinition> }>}
 */
export function resetAdminRoleAsync (
  arg0_role_id: string
): Promise<{ error?: string; ok: boolean; role?: AdminRoleDefinition; roles?: Record<string, AdminRoleDefinition> }> {
  //Return statement
  return adminFetchJsonAsync(`/api/admin/roles/${encodeURIComponent(arg0_role_id)}/reset`, {
    body: {},
    method: 'POST',
  })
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


let BUILTIN_ROLE_ORDER = ['owner', 'member', 'default']


/**
 * Sorts roles in canonical Dataview hierarchy order (built-ins first, custom roles A-Z).
 *
 * @param {Record<string, AdminRoleDefinition>} arg0_roles
 *
 * @returns {AdminRoleDefinition[]}
 */
export function sortAdminRolesList (
  arg0_roles: Record<string, AdminRoleDefinition>
): AdminRoleDefinition[] {
  //Convert from parameters
  let roles_map = arg0_roles || {}

  //Declare local instance variables
  let list = Object.values(roles_map)

  //Function body
  list.sort((arg0_a, arg1_b) => {
    let idx_a = BUILTIN_ROLE_ORDER.indexOf(arg0_a.id)
    let idx_b = BUILTIN_ROLE_ORDER.indexOf(arg1_b.id)
    if (idx_a >= 0 && idx_b >= 0)
      return idx_a - idx_b
    if (idx_a >= 0)
      return -1
    if (idx_b >= 0)
      return 1
    return arg0_a.name.localeCompare(arg1_b.name, undefined, { sensitivity: 'base' })
  })

  //Return statement
  return list
}


/**
 * Updates a role's display name, description, privileges, allowed layers, and concurrent raster limit.
 *
 * @param {string} arg0_role_id
 * @param {{ allowed_layers?: string[]; description?: string; features?: string[]; max_concurrent_rasters?: number | null; name?: string }} arg1_updates
 *
 * @returns {Promise<{ error?: string; ok: boolean; role?: AdminRoleDefinition; roles?: Record<string, AdminRoleDefinition> }>}
 */
export function updateAdminRoleAsync (
  arg0_role_id: string,
  arg1_updates: {
    allowed_layers?: string[]
    description?: string
    features?: string[]
    max_concurrent_rasters?: number | null
    name?: string
  }
): Promise<{ error?: string; ok: boolean; role?: AdminRoleDefinition; roles?: Record<string, AdminRoleDefinition> }> {
  //Return statement
  return adminFetchJsonAsync(`/api/admin/roles/${encodeURIComponent(arg0_role_id)}`, {
    body: arg1_updates,
    method: 'PATCH',
  })
}


/**
 * Manually admits a specific waiting ticket, the next `count` visitors, or all waiting visitors.
 *
 * @param {{ all?: boolean; count?: number; ticket_id?: string }} arg0_payload
 *
 * @returns {Promise<{ admitted_count?: number; error?: string; ok: boolean; snapshot?: QueueAdminSnapshot }>}
 */
export function admitAdminQueueAsync (arg0_payload: {
  all?: boolean
  count?: number
  ticket_id?: string
}): Promise<{ admitted_count?: number; error?: string; ok: boolean; snapshot?: QueueAdminSnapshot }> {
  //Return statement
  return adminFetchJsonAsync('/api/admin/queue/admit', {
    body: arg0_payload,
    method: 'POST',
  })
}


/**
 * Evicts a specific waiting/active ticket, clears the waiting queue, or clears all active visitor slots.
 *
 * @param {{ all_active?: boolean; all_waiting?: boolean; scope?: 'active' | 'waiting'; ticket_id?: string }} arg0_payload
 *
 * @returns {Promise<{ error?: string; evicted_count?: number; ok: boolean; snapshot?: QueueAdminSnapshot }>}
 */
export function evictAdminQueueAsync (arg0_payload: {
  all_active?: boolean
  all_waiting?: boolean
  scope?: 'active' | 'waiting'
  ticket_id?: string
}): Promise<{ error?: string; evicted_count?: number; ok: boolean; snapshot?: QueueAdminSnapshot }> {
  //Return statement
  return adminFetchJsonAsync('/api/admin/queue/evict', {
    body: arg0_payload,
    method: 'POST',
  })
}


/**
 * Fetches the full live load-queue snapshot (config, telemetry, waiting/active/bypassed visitors).
 *
 * @returns {Promise<{ error?: string; ok: boolean; snapshot?: QueueAdminSnapshot }>}
 */
export function fetchAdminQueueAsync (): Promise<{
  error?: string
  ok: boolean
  snapshot?: QueueAdminSnapshot
}> {
  //Return statement
  return adminFetchJsonAsync('/api/admin/queue')
}


/**
 * Bumps a queued visitor to the front of the waiting queue.
 *
 * @param {string} arg0_ticket_id
 *
 * @returns {Promise<{ error?: string; ok: boolean; snapshot?: QueueAdminSnapshot }>}
 */
export function prioritiseAdminQueueTicketAsync (
  arg0_ticket_id: string
): Promise<{ error?: string; ok: boolean; snapshot?: QueueAdminSnapshot }> {
  //Return statement
  return adminFetchJsonAsync('/api/admin/queue/prioritise', {
    body: { ticket_id: arg0_ticket_id },
    method: 'POST',
  })
}


/**
 * Resets runtime load-queue configuration back to `common/defines/queue_defines.json5` factory defaults.
 *
 * @returns {Promise<{ error?: string; ok: boolean; snapshot?: QueueAdminSnapshot }>}
 */
export function resetAdminQueueConfigAsync (): Promise<{
  error?: string
  ok: boolean
  snapshot?: QueueAdminSnapshot
}> {
  //Return statement
  return adminFetchJsonAsync('/api/admin/queue/config/reset', {
    body: {},
    method: 'POST',
  })
}


/**
 * Updates and persists load-queue configuration settings from the Administration Panel.
 *
 * @param {Partial<QueueConfig>} arg0_patch
 *
 * @returns {Promise<{ error?: string; ok: boolean; snapshot?: QueueAdminSnapshot }>}
 */
export function updateAdminQueueConfigAsync (
  arg0_patch: Partial<QueueConfig>
): Promise<{ error?: string; ok: boolean; snapshot?: QueueAdminSnapshot }> {
  //Return statement
  return adminFetchJsonAsync('/api/admin/queue/config', {
    body: arg0_patch,
    method: 'PATCH',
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
