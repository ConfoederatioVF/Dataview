/**
 * Server-side permissions catalogue loader and effective capability evaluator.
 *
 * Reads `common/permissions/permissions.json5` directly via Node `fs` (cached by mtime)
 * so Node/Vite server modules remain decoupled from browser Vite `?raw` imports.
 *
 * @module core/server/auth_permissions_server
 */

import fs from 'fs'
import JSON5 from 'json5'
import path from 'path'

export interface ServerPermissionEntry {
  category: 'administration' | 'data' | 'security'
  description: string
  id: string
  label: string
}

export interface ServerRoleEntry {
  allowed_layers: string[]
  description: string
  features: string[]
  id: string
  name: string
}

export interface ServerPermissionsSchema {
  catalogue: ServerPermissionEntry[]
  roles: Record<string, ServerRoleEntry>
}

let FALLBACK_CATALOGUE: ServerPermissionEntry[] = [
  { category: 'administration', description: 'Open the Dataview Administration & Security Dashboard.', id: 'admin_dashboard', label: 'Admin Dashboard' },
  { category: 'administration', description: 'Create, edit, suspend, and delete user accounts.', id: 'manage_users', label: 'Manage Users' },
  { category: 'administration', description: 'Assign user roles and override individual permissions.', id: 'manage_permissions', label: 'Manage Permissions' },
  { category: 'security', description: 'Issue and lift IP bans, IP delistings, and session revocations.', id: 'manage_moderation', label: 'Moderation & IP Rules' },
  { category: 'security', description: 'Inspect live traffic metrics, audit logs, and DDoS safeguards.', id: 'manage_security', label: 'Security & Traffic Controls' },
  { category: 'security', description: 'Exempt account from standard API/auth rate-limit buckets.', id: 'bypass_rate_limits', label: 'Bypass Rate Limits' },
  { category: 'data', description: 'Access privileged and sensitive internal research data layers.', id: 'privileged_layers', label: 'Privileged Layers' },
  { category: 'data', description: 'Participate in collaborative border/city/dataset editing projects.', id: 'collaborative_editing', label: 'Collaborative Editing' },
  { category: 'data', description: 'Export raw underlying data and diagnostic tables.', id: 'raw_export', label: 'Raw Data Export' },
  { category: 'data', description: 'Access headless timelapse video export tools.', id: 'video_export', label: 'Video Export' },
]

let OWNER_GUARANTEED_PERMISSIONS = [
  'admin_dashboard',
  'manage_users',
  'manage_permissions',
  'manage_moderation',
  'manage_security',
  'bypass_rate_limits',
  'privileged_layers',
  'collaborative_editing',
  'raw_export',
  'video_export',
]

let cached_schema = new Map<string, { mtime: number; schema: ServerPermissionsSchema }>()


/**
 * Clears the cached server permissions schema.
 *
 * @returns {void}
 */
export function clearServerPermissionsCache (): void {
  //Function body
  cached_schema.clear()
}


/**
 * Computes the sorted effective permissions list for a user given their role defaults
 * plus explicit per-user grants and revocations.
 *
 * @param {string} arg0_config_dir
 * @param {string} arg1_role
 * @param {string[]} arg2_grants
 * @param {string[]} arg3_revokes
 *
 * @returns {string[]}
 */
export function computeEffectivePermissions (
  arg0_config_dir: string,
  arg1_role: string,
  arg2_grants: string[],
  arg3_revokes: string[]
): string[] {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let grants = Array.isArray(arg2_grants) ? arg2_grants : []
  let revokes = Array.isArray(arg3_revokes) ? arg3_revokes : []
  let role = String(arg1_role || 'member')

  //Declare local instance variables
  let schema = loadServerPermissionsSchema(config_dir)
  let role_def = schema.roles[role]
  let effective = new Set<string>()

  //Function body
  if (role_def && Array.isArray(role_def.features)) {
    for (let i = 0; i < role_def.features.length; i++)
      effective.add(role_def.features[i])
  }

  for (let i = 0; i < grants.length; i++) {
    let g = String(grants[i] || '').trim()
    if (g)
      effective.add(g)
  }

  if (role !== 'owner') {
    for (let i = 0; i < revokes.length; i++) {
      let r = String(revokes[i] || '').trim()
      if (r)
        effective.delete(r)
    }
  } else {
    for (let i = 0; i < OWNER_GUARANTEED_PERMISSIONS.length; i++)
      effective.add(OWNER_GUARANTEED_PERMISSIONS[i])
  }

  //Return statement
  return Array.from(effective).sort()
}


/**
 * Checks whether a user holds a specific effective capability (Owner always passes).
 *
 * @param {string} arg0_config_dir
 * @param {{ permission_grants?: string[]; permission_revokes?: string[]; role: string }} arg1_user
 * @param {string} arg2_permission
 *
 * @returns {boolean}
 */
export function hasServerPermission (
  arg0_config_dir: string,
  arg1_user: { permission_grants?: string[]; permission_revokes?: string[]; role: string },
  arg2_permission: string
): boolean {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let permission = arg2_permission
  let user = arg1_user

  //Guard clauses
  if (user.role === 'owner')
    return true

  //Declare local instance variables
  let perms = computeEffectivePermissions(
    config_dir,
    user.role,
    user.permission_grants || [],
    user.permission_revokes || []
  )

  //Return statement
  return perms.includes(permission)
}


/**
 * Loads `common/permissions/permissions.json5` with mtime caching for server-side evaluation.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {ServerPermissionsSchema}
 */
export function loadServerPermissionsSchema (arg0_config_dir: string): ServerPermissionsSchema {
  //Convert from parameters
  let config_dir = path.resolve(arg0_config_dir)

  //Declare local instance variables
  let perm_path = fs.existsSync(path.join(config_dir, 'permissions', 'permissions.json5'))
    ? path.join(config_dir, 'permissions', 'permissions.json5')
    : path.join(config_dir, 'permissions.json5')
  let cached = cached_schema.get(perm_path)

  //Function body
  try {
    let st = fs.statSync(perm_path)
    let mtime = Math.round(st.mtimeMs)
    if (cached && cached.mtime === mtime)
      return cached.schema

    let parsed = JSON5.parse(fs.readFileSync(perm_path, 'utf-8'))
    let catalogue: ServerPermissionEntry[] = Array.isArray(parsed?.permission_catalogue) && parsed.permission_catalogue.length > 0
      ? parsed.permission_catalogue.map((arg0_p: any) => ({
          category: (arg0_p.category === 'administration' || arg0_p.category === 'security') ? arg0_p.category : 'data',
          description: String(arg0_p.description || ''),
          id: String(arg0_p.id || '').trim(),
          label: String(arg0_p.label || arg0_p.id || ''),
        })).filter((arg0_p: ServerPermissionEntry) => arg0_p.id.length > 0)
      : [...FALLBACK_CATALOGUE]

    let roles: Record<string, ServerRoleEntry> = {}
    if (parsed?.roles && typeof parsed.roles === 'object') {
      let keys = Object.keys(parsed.roles)
      for (let i = 0; i < keys.length; i++) {
        let k = keys[i]
        let r = parsed.roles[k]
        if (!r || typeof r !== 'object')
          continue
        roles[k] = {
          allowed_layers: Array.isArray(r.allowed_layers) ? r.allowed_layers.map(String) : ['default'],
          description: String(r.description || ''),
          features: Array.isArray(r.features) ? r.features.map(String) : [],
          id: String(r.id || k),
          name: String(r.name || k),
        }
      }
    }

    let schema: ServerPermissionsSchema = {
      catalogue: catalogue,
      roles: roles,
    }
    cached_schema.set(perm_path, { mtime: mtime, schema: schema })
    return schema
  } catch {
    return {
      catalogue: [...FALLBACK_CATALOGUE],
      roles: {},
    }
  }
}


/**
 * Filters a raw permission ID array down to known catalogue IDs (deduplicated and sorted).
 *
 * @param {string} arg0_config_dir
 * @param {any} arg1_raw_list
 *
 * @returns {string[]}
 */
export function sanitisePermissionList (arg0_config_dir: string, arg1_raw_list: any): string[] {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let raw_list = arg1_raw_list

  //Guard clauses
  if (!Array.isArray(raw_list))
    return []

  //Declare local instance variables
  let schema = loadServerPermissionsSchema(config_dir)
  let valid_ids = new Set<string>(schema.catalogue.map((arg0_c) => arg0_c.id))
  let cleaned = new Set<string>()

  //Function body
  for (let i = 0; i < raw_list.length; i++) {
    let candidate = String(raw_list[i] || '').trim()
    if (candidate && valid_ids.has(candidate))
      cleaned.add(candidate)
  }

  //Return statement
  return Array.from(cleaned).sort()
}
