/**
 * Server-side permissions catalogue loader and effective capability evaluator.
 *
 * Reads `common/defines/permissions_defines.json5` directly via Node `fs` (cached by mtime)
 * so Node/Vite server modules remain decoupled from browser Vite `?raw` imports.
 *
 * @module core/server/auth_permissions_server
 */

import fs from 'fs'
import JSON5 from 'json5'
import type { DatabaseSync } from 'node:sqlite'
import path from 'path'
import type { QueueBypassReason } from '../framework/config/queue_types.ts'

export interface ServerPermissionEntry {
  category: 'administration' | 'data' | 'security'
  description: string
  id: string
  label: string
}

export interface ServerRoleEntry {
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
  max_concurrent_rasters: number | null
  name: string
  updated_at?: number | null
  updated_by_email?: string | null
  user_count?: number
}

export interface ServerMapmodeCatalogueEntry {
  category: string
  icon?: string
  id: string
  name: string
  short_name?: string
  type: string
}

export interface ServerPermissionsSchema {
  catalogue: ServerPermissionEntry[]
  roles: Record<string, ServerRoleEntry>
}

export let ROLE_ID_REGEX = /^[a-z][a-z0-9_-]{1,31}$/

let BASE_RUNTIME_FEATURES = new Set<string>([
  'account_management',
  'all_layers',
  'timeline_scrubbing',
  'view_default_layers',
])
let LEGACY_LAYER_TIER_SET = new Set<string>(['default', 'developer', 'member', 'privileged'])
let MAPMODE_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/

let ADMIN_QUEUE_BYPASS_PERMISSIONS = [
  'admin_dashboard',
  'manage_users',
  'manage_permissions',
  'manage_moderation',
  'manage_security',
]

let FALLBACK_CATALOGUE: ServerPermissionEntry[] = [
  { category: 'administration', description: 'Open the Dataview Administration & Security Dashboard.', id: 'admin_dashboard', label: 'Admin Dashboard' },
  { category: 'administration', description: 'Create, edit, suspend, and delete user accounts.', id: 'manage_users', label: 'Manage Users' },
  { category: 'administration', description: 'Assign user roles and override individual permissions.', id: 'manage_permissions', label: 'Manage Permissions' },
  { category: 'security', description: 'Issue and lift IP bans, IP delistings, and session revocations.', id: 'manage_moderation', label: 'Moderation & IP Rules' },
  { category: 'security', description: 'Inspect live traffic metrics, audit logs, and DDoS safeguards.', id: 'manage_security', label: 'Security & Traffic Controls' },
  { category: 'security', description: 'Exempt account from standard API/auth rate-limit buckets.', id: 'bypass_rate_limits', label: 'Bypass Rate Limits' },
  { category: 'security', description: 'Bypass the high-traffic admission queue without consuming a visitor slot.', id: 'bypass_queue', label: 'Bypass Load Queue' },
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
  'bypass_queue',
  'privileged_layers',
  'collaborative_editing',
  'raw_export',
  'video_export',
]

let cached_schema = new Map<string, { mtime: number; schema: ServerPermissionsSchema }>()


/**
 * Builds a sorted, category-labelled mapmode catalogue for the Administration Panel from
 * the server's parsed layer registry (excluding the always-accessible blank base map).
 *
 * @param {Record<string, { category?: string; icon?: string; id: string; name?: string; short_name?: string; type?: string }>} arg0_layers
 *
 * @returns {ServerMapmodeCatalogueEntry[]}
 */
export function buildMapmodeCatalogueFromLayers (
  arg0_layers: Record<string, {
    category?: string
    icon?: string
    id: string
    name?: string
    short_name?: string
    type?: string
  }>
): ServerMapmodeCatalogueEntry[] {
  //Convert from parameters
  let layers = arg0_layers || {}

  //Declare local instance variables
  let entries: ServerMapmodeCatalogueEntry[] = []
  let keys = Object.keys(layers)

  //Function body
  for (let i = 0; i < keys.length; i++) {
    let layer = layers[keys[i]]
    if (!layer || !layer.id || layer.id === 'default_basemap' || layer.id === 'basemap_only')
      continue
    entries.push({
      category: String(layer.category || 'General'),
      icon: layer.icon ? String(layer.icon) : undefined,
      id: String(layer.id),
      name: String(layer.name || layer.id),
      short_name: layer.short_name ? String(layer.short_name) : undefined,
      type: String(layer.type || 'raster'),
    })
  }

  entries.sort((arg0_a, arg1_b) => {
    let cat_cmp = arg0_a.category.localeCompare(arg1_b.category, undefined, { sensitivity: 'base' })
    if (cat_cmp !== 0)
      return cat_cmp
    return arg0_a.name.localeCompare(arg1_b.name, undefined, { sensitivity: 'base' })
  })

  //Return statement
  return entries
}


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
 * Computes the effective `allowed_layers` list (`['*']` or individual mapmode IDs) for a
 * user or Guest (`default`) role using live SQLite role overrides.
 *
 * @param {string} arg0_config_dir
 * @param {string} arg1_role
 * @param {string[]} arg2_grants
 * @param {string[]} arg3_revokes
 * @param {DatabaseSync} [arg4_db]
 *
 * @returns {string[]}
 */
export function computeEffectiveAllowedLayers (
  arg0_config_dir: string,
  arg1_role: string,
  arg2_grants: string[],
  arg3_revokes: string[],
  arg4_db?: DatabaseSync
): string[] {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let db = arg4_db
  let grants = Array.isArray(arg2_grants) ? arg2_grants : []
  let revokes = Array.isArray(arg3_revokes) ? arg3_revokes : []
  let role = String(arg1_role || 'default')

  //Guard clauses
  if (role === 'owner')
    return ['*']

  //Declare local instance variables
  let perms = computeEffectivePermissions(config_dir, role, grants, revokes, db)
  if (perms.includes('all_layers'))
    return ['*']

  let schema = db ? loadEffectivePermissionsSchema(config_dir, db) : loadServerPermissionsSchema(config_dir)
  let role_def = schema.roles[role]

  //Return statement
  return (role_def && Array.isArray(role_def.allowed_layers))
    ? [...role_def.allowed_layers]
    : ['*']
}


/**
 * Computes the effective concurrent raster limit (`number | null`, where `null` means unlimited)
 * for a user or Guest (`default`) role using live SQLite role overrides.
 *
 * @param {string} arg0_config_dir
 * @param {string} arg1_role
 * @param {DatabaseSync} [arg2_db]
 *
 * @returns {number | null}
 */
export function computeEffectiveMaxConcurrentRasters (
  arg0_config_dir: string,
  arg1_role: string,
  arg2_db?: DatabaseSync
): number | null {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let db = arg2_db
  let role = String(arg1_role || 'default').trim().toLowerCase()

  //Guard clauses
  if (role === 'owner')
    return null

  //Declare local instance variables
  let schema = db ? loadEffectivePermissionsSchema(config_dir, db) : loadServerPermissionsSchema(config_dir)
  let role_def = schema.roles[role]

  //Return statement
  return role_def ? (role_def.max_concurrent_rasters ?? null) : null
}


/**
 * Resolves the live display name of a role (merging SQLite overrides and custom roles).
 *
 * @param {string} arg0_config_dir
 * @param {string} arg1_role
 * @param {DatabaseSync} [arg2_db]
 *
 * @returns {string}
 */
export function resolveEffectiveRoleName (
  arg0_config_dir: string,
  arg1_role: string,
  arg2_db?: DatabaseSync
): string {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let db = arg2_db
  let role = String(arg1_role || 'default').trim().toLowerCase()

  //Declare local instance variables
  let schema = db ? loadEffectivePermissionsSchema(config_dir, db) : loadServerPermissionsSchema(config_dir)
  let role_def = schema.roles[role]

  //Return statement
  if (role_def && role_def.name)
    return role_def.name
  if (role === 'owner')
    return 'Owner'
  if (role === 'member')
    return 'Member'
  if (role === 'default')
    return 'Guest'
  return role
}


/**
 * Computes the sorted effective permissions list for a user given their live role
 * defaults (merging SQLite overrides when `arg4_db` is provided) plus explicit
 * per-user grants and revocations.
 *
 * @param {string} arg0_config_dir
 * @param {string} arg1_role
 * @param {string[]} arg2_grants
 * @param {string[]} arg3_revokes
 * @param {DatabaseSync} [arg4_db]
 *
 * @returns {string[]}
 */
export function computeEffectivePermissions (
  arg0_config_dir: string,
  arg1_role: string,
  arg2_grants: string[],
  arg3_revokes: string[],
  arg4_db?: DatabaseSync
): string[] {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let db = arg4_db
  let grants = Array.isArray(arg2_grants) ? arg2_grants : []
  let revokes = Array.isArray(arg3_revokes) ? arg3_revokes : []
  let role = String(arg1_role || 'member')

  //Declare local instance variables
  let schema = db ? loadEffectivePermissionsSchema(config_dir, db) : loadServerPermissionsSchema(config_dir)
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
 * Evaluates whether a user account may bypass the high-traffic admission queue.
 *
 * `Role: Owner`, any administrative user (holding `admin_dashboard`, `manage_users`,
 * `manage_permissions`, `manage_moderation`, or `manage_security`), and any user
 * explicitly granted `bypass_queue` are exempt from queuing.
 *
 * @param {string} arg0_config_dir
 * @param {{ is_suspended?: boolean; permission_grants?: string[]; permission_revokes?: string[]; role: string }} arg1_user
 * @param {DatabaseSync} [arg2_db]
 *
 * @returns {{ allowed: boolean; reason: QueueBypassReason | null }}
 */
export function evaluateQueueBypassEligibility (
  arg0_config_dir: string,
  arg1_user: {
    is_suspended?: boolean
    permission_grants?: string[]
    permission_revokes?: string[]
    role: string
  },
  arg2_db?: DatabaseSync
): { allowed: boolean; reason: QueueBypassReason | null } {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let db = arg2_db
  let user = arg1_user

  //Guard clauses
  if (!user || user.is_suspended)
    return { allowed: false, reason: null }
  if (user.role === 'owner')
    return { allowed: true, reason: 'owner' }

  //Declare local instance variables
  let perms = computeEffectivePermissions(
    config_dir,
    user.role,
    user.permission_grants || [],
    user.permission_revokes || [],
    db
  )

  //Function body
  for (let i = 0; i < ADMIN_QUEUE_BYPASS_PERMISSIONS.length; i++) {
    if (perms.includes(ADMIN_QUEUE_BYPASS_PERMISSIONS[i]))
      return { allowed: true, reason: 'admin' }
  }
  if (perms.includes('bypass_queue'))
    return { allowed: true, reason: 'permission' }

  //Return statement
  return { allowed: false, reason: null }
}


/**
 * Checks whether a user holds a specific effective capability (Owner always passes).
 *
 * @param {string} arg0_config_dir
 * @param {{ permission_grants?: string[]; permission_revokes?: string[]; role: string }} arg1_user
 * @param {string} arg2_permission
 * @param {DatabaseSync} [arg3_db]
 *
 * @returns {boolean}
 */
export function hasServerPermission (
  arg0_config_dir: string,
  arg1_user: { permission_grants?: string[]; permission_revokes?: string[]; role: string },
  arg2_permission: string,
  arg3_db?: DatabaseSync
): boolean {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let db = arg3_db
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
    user.permission_revokes || [],
    db
  )

  //Return statement
  return perms.includes(permission)
}


/**
 * Validates whether a string matches the canonical Dataview role ID slug format.
 *
 * @param {string} arg0_role_id
 *
 * @returns {boolean}
 */
export function isValidRoleIdFormat (arg0_role_id: string): boolean {
  //Convert from parameters
  let role_id = String(arg0_role_id || '').trim().toLowerCase()

  //Return statement
  return ROLE_ID_REGEX.test(role_id)
}


/**
 * Loads the live permissions schema by merging SQLite `role_definitions` overrides and
 * custom roles over the baseline `common/defines/permissions_defines.json5` defaults.
 *
 * @param {string} arg0_config_dir
 * @param {DatabaseSync} [arg1_db]
 *
 * @returns {ServerPermissionsSchema}
 */
export function loadEffectivePermissionsSchema (
  arg0_config_dir: string,
  arg1_db?: DatabaseSync
): ServerPermissionsSchema {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let db = arg1_db

  //Declare local instance variables
  let base = loadServerPermissionsSchema(config_dir)
  let roles: Record<string, ServerRoleEntry> = {}
  let base_keys = Object.keys(base.roles)

  //Function body
  for (let i = 0; i < base_keys.length; i++) {
    let k = base_keys[i]
    let r = base.roles[k]
    let base_features = Array.isArray(r.features) ? [...r.features] : []
    if (k === 'owner') {
      let owner_feat_set = new Set<string>(base_features)
      for (let x = 0; x < OWNER_GUARANTEED_PERMISSIONS.length; x++)
        owner_feat_set.add(OWNER_GUARANTEED_PERMISSIONS[x])
      base_features = Array.from(owner_feat_set)
    }
    let raw_base_layers = Array.isArray(r.allowed_layers) ? r.allowed_layers : ['*']
    let is_legacy_only_base = raw_base_layers.length > 0 && raw_base_layers.every((arg0_t) => LEGACY_LAYER_TIER_SET.has(String(arg0_t).toLowerCase()))
    let base_layers = (k === 'owner' || is_legacy_only_base)
      ? ['*']
      : [...raw_base_layers]

    let base_max_rasters = (k === 'owner')
      ? null
      : sanitiseMaxConcurrentRasters(r.max_concurrent_rasters)

    roles[k] = {
      allowed_layers: [...base_layers],
      default_allowed_layers: [...base_layers],
      default_features: [...base_features],
      default_max_concurrent_rasters: base_max_rasters,
      description: r.description,
      features: [...base_features],
      id: r.id || k,
      is_assignable: k !== 'default',
      is_builtin: true,
      is_customised: false,
      is_protected: k === 'owner',
      max_concurrent_rasters: base_max_rasters,
      name: r.name || k,
      updated_at: null,
      updated_by_email: null,
      user_count: 0,
    }
  }

  if (db) {
    try {
      let stored_rows = db.prepare('SELECT * FROM role_definitions ORDER BY id ASC').all() as any[]
      for (let i = 0; i < stored_rows.length; i++) {
        let row = stored_rows[i]
        let id = String(row.id || '').trim().toLowerCase()
        if (!isValidRoleIdFormat(id) || id === 'owner')
          continue

        let parsed_features: string[] = []
        let parsed_layers: string[] = ['*']
        try {
          let raw_f = JSON.parse(String(row.features_json || '[]'))
          if (Array.isArray(raw_f))
            parsed_features = raw_f.map((arg0_v) => String(arg0_v || '').trim()).filter(Boolean)
        } catch {}
        try {
          let raw_l = JSON.parse(String(row.allowed_layers_json || '["*"]'))
          if (Array.isArray(raw_l)) {
            let cleaned_l = raw_l.map((arg0_v) => String(arg0_v || '').trim()).filter(Boolean)
            let is_legacy_only = cleaned_l.length > 0 && cleaned_l.every((arg0_t) => LEGACY_LAYER_TIER_SET.has(arg0_t.toLowerCase()))
            parsed_layers = is_legacy_only ? ['*'] : cleaned_l
          }
        } catch {}

        let existing_builtin = roles[id]
        //In SQLite `role_definitions.max_concurrent_rasters`:
        //  NULL -> pre-migration row without explicit cap -> inherit built-in default
        //  -1   -> explicitly Unlimited (`null` in JS/API)
        //  >= 0 -> finite concurrent raster cap
        let has_stored_raster_cap = row.max_concurrent_rasters !== null && row.max_concurrent_rasters !== undefined
        let parsed_max_rasters: number | null = has_stored_raster_cap
          ? (Number(row.max_concurrent_rasters) < 0 ? null : sanitiseMaxConcurrentRasters(row.max_concurrent_rasters))
          : (existing_builtin ? (existing_builtin.default_max_concurrent_rasters ?? null) : null)

        if (existing_builtin) {
          roles[id] = {
            ...existing_builtin,
            allowed_layers: parsed_layers,
            description: String(row.description ?? existing_builtin.description),
            features: parsed_features,
            is_customised: true,
            max_concurrent_rasters: parsed_max_rasters,
            name: String(row.name || existing_builtin.name),
            updated_at: Number(row.updated_at || 0) || null,
            updated_by_email: row.updated_by_email ? String(row.updated_by_email) : null,
          }
        } else if (!Number(row.is_builtin || 0)) {
          roles[id] = {
            allowed_layers: parsed_layers,
            default_allowed_layers: ['*'],
            default_features: [],
            default_max_concurrent_rasters: null,
            description: String(row.description || ''),
            features: parsed_features,
            id: id,
            is_assignable: true,
            is_builtin: false,
            is_customised: true,
            is_protected: false,
            max_concurrent_rasters: parsed_max_rasters,
            name: String(row.name || id),
            updated_at: Number(row.updated_at || 0) || null,
            updated_by_email: row.updated_by_email ? String(row.updated_by_email) : null,
            user_count: 0,
          }
        }
      }
    } catch {}

    try {
      let count_rows = db.prepare('SELECT role, COUNT(*) AS cnt FROM users GROUP BY role').all() as any[]
      for (let i = 0; i < count_rows.length; i++) {
        let rk = String(count_rows[i].role || '')
        if (roles[rk])
          roles[rk].user_count = Number(count_rows[i].cnt || 0)
      }
    } catch {}
  }

  //Return statement
  return {
    catalogue: base.catalogue,
    roles: roles,
  }
}


/**
 * Loads `common/defines/permissions_defines.json5` with mtime caching for server-side evaluation.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {ServerPermissionsSchema}
 */
export function loadServerPermissionsSchema (arg0_config_dir: string): ServerPermissionsSchema {
  //Convert from parameters
  let config_dir = path.resolve(arg0_config_dir)

  //Declare local instance variables
  let perm_path = fs.existsSync(path.join(config_dir, 'defines', 'permissions_defines.json5'))
    ? path.join(config_dir, 'defines', 'permissions_defines.json5')
    : path.join(config_dir, 'permissions_defines.json5')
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
          allowed_layers: Array.isArray(r.allowed_layers) ? r.allowed_layers.map(String) : ['*'],
          description: String(r.description || ''),
          features: Array.isArray(r.features) ? r.features.map(String) : [],
          id: String(r.id || k),
          max_concurrent_rasters: k === 'owner' ? null : sanitiseMaxConcurrentRasters(r.max_concurrent_rasters),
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
 * Filters a raw allowed mapmode ID array down to valid mapmode IDs (preserving case) or
 * `['*']` for unrestricted access. An empty array is permitted and represents no extra
 * mapmodes enabled beyond the blank base map.
 *
 * @param {any} arg0_raw_list
 * @param {Set<string> | string[]} [arg1_valid_mapmode_ids]
 *
 * @returns {string[]}
 */
export function sanitiseAllowedLayersList (
  arg0_raw_list: any,
  arg1_valid_mapmode_ids?: Set<string> | string[]
): string[] {
  //Convert from parameters
  let raw_list = arg0_raw_list
  let valid_set: Set<string> | null = (arg1_valid_mapmode_ids instanceof Set)
    ? arg1_valid_mapmode_ids
    : (Array.isArray(arg1_valid_mapmode_ids) && arg1_valid_mapmode_ids.length > 0
      ? new Set<string>(arg1_valid_mapmode_ids)
      : null)

  //Guard clauses
  if (!Array.isArray(raw_list))
    return ['*']

  //Declare local instance variables
  let cleaned = new Set<string>()

  //Function body
  for (let i = 0; i < raw_list.length; i++) {
    let token = String(raw_list[i] || '').trim()
    if (!token)
      continue
    if (token === '*')
      return ['*']
    if (valid_set) {
      if (valid_set.has(token))
        cleaned.add(token)
    } else if (MAPMODE_ID_REGEX.test(token)) {
      cleaned.add(token)
    }
  }

  //Return statement
  return Array.from(cleaned).sort((arg0_a, arg1_b) => arg0_a.localeCompare(arg1_b, undefined, { sensitivity: 'base' }))
}


/**
 * Sanitises a role's concurrent raster limit into either `null` (unlimited) or a non-negative
 * integer clamped to `[0, 999]`.
 *
 * @param {any} arg0_raw_limit
 *
 * @returns {number | null}
 */
export function sanitiseMaxConcurrentRasters (arg0_raw_limit: any): number | null {
  //Convert from parameters
  let raw_limit = arg0_raw_limit

  //Guard clauses
  if (raw_limit === null || raw_limit === undefined || raw_limit === '')
    return null

  //Declare local instance variables
  let parsed = Number(raw_limit)

  //Guard clauses
  if (!Number.isFinite(parsed) || parsed < 0)
    return null

  //Return statement
  return Math.max(0, Math.min(999, Math.trunc(parsed)))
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


/**
 * Sanitises a role's full feature list (catalogue privileges + preserved base runtime features).
 *
 * @param {string} arg0_config_dir
 * @param {any} arg1_raw_list
 * @param {string[]} [arg2_preserve_base_features]
 *
 * @returns {string[]}
 */
export function sanitiseRoleFeatureList (
  arg0_config_dir: string,
  arg1_raw_list: any,
  arg2_preserve_base_features?: string[]
): string[] {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let preserve_base = Array.isArray(arg2_preserve_base_features) ? arg2_preserve_base_features : []
  let raw_list = Array.isArray(arg1_raw_list) ? arg1_raw_list : []

  //Declare local instance variables
  let cleaned = new Set<string>(sanitisePermissionList(config_dir, raw_list))

  //Function body
  for (let i = 0; i < raw_list.length; i++) {
    let candidate = String(raw_list[i] || '').trim()
    if (BASE_RUNTIME_FEATURES.has(candidate))
      cleaned.add(candidate)
  }
  for (let i = 0; i < preserve_base.length; i++) {
    let base_feat = String(preserve_base[i] || '').trim()
    if (BASE_RUNTIME_FEATURES.has(base_feat))
      cleaned.add(base_feat)
  }

  //Return statement
  return Array.from(cleaned).sort()
}
