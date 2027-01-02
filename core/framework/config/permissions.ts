import JSON5 from 'json5'
import rawPermissionsConfig from '../../../common/defines/permissions_defines.json5?raw'
import { onConfigUpdate } from './config_hot_reload'

export interface PermissionCatalogueEntry {
  category: 'administration' | 'data' | 'security'
  description: string
  id: string
  label: string
}

export interface RoleDefinition {
  id: string
  name: string
  description: string
  features: string[]
  allowed_layers: string[]
  max_concurrent_rasters?: number | null
  discord?: {
    channel_id?: string
    role_ids?: string[]
  }
}

export interface PermissionsConfig {
  allowed_roles_in_public?: string[]
  default_role: string
  is_public_build?: boolean
  permission_catalogue?: PermissionCatalogueEntry[]
  roles: Record<string, RoleDefinition>
}

export type UserRole = 'default' | 'member' | 'owner' | (string & {})

export let PERMISSIONS_CONFIG: PermissionsConfig = JSON5.parse(rawPermissionsConfig)

//Keep in-place object reference synchronised on hot reload
onConfigUpdate('permissions', (arg0_next_config) => {
  if (arg0_next_config && typeof arg0_next_config === 'object')
    Object.assign(PERMISSIONS_CONFIG, arg0_next_config)
})

/**
 * Returns the configured baseline concurrent raster limit for a role from `permissions_defines.json5`,
 * or `null` when unrestricted (Owner is always unrestricted).
 *
 * @param {string} [arg0_role]
 *
 * @returns {number | null}
 */
export let getDefaultMaxConcurrentRasters = function (arg0_role?: string): number | null {
  //Convert from parameters
  let role = String(arg0_role || 'default').trim().toLowerCase()

  //Guard clauses
  if (role === 'owner')
    return null

  //Declare local instance variables
  let raw_limit = PERMISSIONS_CONFIG.roles?.[role]?.max_concurrent_rasters

  //Function body
  if (raw_limit === null || raw_limit === undefined)
    return null
  let parsed = Number(raw_limit)
  if (!Number.isFinite(parsed) || parsed < 0)
    return null

  //Return statement
  return Math.max(0, Math.min(999, Math.trunc(parsed)))
}

/**
 * Evaluates whether a mapmode layer is accessible given a role's resolved `allowed_layers`
 * list (`['*']` grants unrestricted access; otherwise matches individual mapmode IDs or
 * their parent mapmode ID). The base map view (`default_basemap`) is always accessible.
 *
 * @param {{ id: string; parent_id?: string }} arg0_layer
 * @param {string[] | null | undefined} arg1_allowed_layers
 *
 * @returns {boolean}
 */
export let isLayerAllowedByList = function (
  arg0_layer: { id: string; parent_id?: string },
  arg1_allowed_layers?: string[] | null
): boolean {
  //Convert from parameters
  let allowed_layers = arg1_allowed_layers
  let layer = arg0_layer

  //Guard clauses
  if (!layer || layer.id === 'default_basemap' || layer.id === 'basemap_only')
    return true
  if (!Array.isArray(allowed_layers))
    return true
  if (allowed_layers.includes('*'))
    return true

  //Return statement
  if (allowed_layers.includes(layer.id))
    return true
  if (layer.parent_id && allowed_layers.includes(layer.parent_id))
    return true
  return false
}


/**
 * Returns whether the application is running in a public build instance.
 *
 * @returns {boolean}
 */
export let isPublicBuild = function () {
  //Convert from parameters

  //Declare local instance variables
  let env_public: string | undefined
  let is_public: boolean

  //Function body
  env_public = typeof import.meta !== 'undefined' && import.meta.env ? (import.meta.env.VITE_PUBLIC_BUILD as string | undefined) : undefined
  is_public = PERMISSIONS_CONFIG.is_public_build === true || env_public === 'true'

  //Return statement
  return is_public
}


/**
 * Validates whether a specific role is allowed in the current instance.
 *
 * @param {UserRole} arg0_role
 *
 * @returns {boolean}
 */
export let isRoleAllowed = function (arg0_role: UserRole) {
  //Convert from parameters
  let role = arg0_role

  //Declare local instance variables
  let allowed_roles: string[]
  let is_allowed: boolean

  //Function body
  if (isPublicBuild()) {
    allowed_roles = PERMISSIONS_CONFIG.allowed_roles_in_public || ['default']
    is_allowed = allowed_roles.includes(role)

    //Return statement
    return is_allowed
  }

  //Return statement
  return true
}
