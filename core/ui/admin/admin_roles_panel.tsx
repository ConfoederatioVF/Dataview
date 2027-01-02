/**
 * Role Management & Permissions GUI panel for the Dataview Administration Panel.
 *
 * Provides a master-detail interface to configure granular privileges by category
 * (Administration, Security & Moderation, Data & Tools) and data layer access tiers
 * for every built-in and custom role, create/delete custom roles, and reset modified
 * built-in roles back to factory defaults.
 *
 * @module core/ui/admin/admin_roles_panel
 */

import React, { useMemo, useState } from 'react'
import {
  createAdminRoleAsync,
  deleteAdminRoleAsync,
  resetAdminRoleAsync,
  sortAdminRolesList,
  updateAdminRoleAsync,
  type AdminActorCapabilities,
  type AdminMapmodeEntry,
  type AdminPermissionEntry,
  type AdminRoleDefinition,
} from '@framework/auth/admin_client'
import { useLocalisation } from '@localisation'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { Input } from '@ui/components/input'
import { Label } from '@ui/components/label'
import { NumberInput } from '@ui/components/number_input'
import { AdminRoleMapmodesSection } from './admin_role_mapmodes_section'

export interface AdminRolesPanelProps {
  actorCapabilities: AdminActorCapabilities
  mapmodeCatalogue: AdminMapmodeEntry[]
  onChangedAsync: (arg0_message: string) => Promise<void>
  permissionCatalogue: AdminPermissionEntry[]
  roles: Record<string, AdminRoleDefinition>
}

interface RoleDraftState {
  allowed_layers: string[]
  description: string
  features: string[]
  id: string
  id_manually_edited: boolean
  max_concurrent_rasters: number | null
  name: string
}

let CATEGORY_ORDER: Array<'administration' | 'data' | 'security'> = ['administration', 'security', 'data']
let OWNER_GATED_PERMISSIONS = new Set<string>(['admin_dashboard', 'manage_permissions'])


/**
 * Builds a lowercase role slug from a human-readable display name.
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
function buildRoleSlug (arg0_name: string): string {
  //Convert from parameters
  let raw = String(arg0_name || '').trim().toLowerCase()

  //Function body
  let slug = raw
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32)

  //Return statement
  return slug
}


/**
 * Compares two string arrays as unordered sets for equality.
 *
 * @param {string[]} arg0_a
 * @param {string[]} arg1_b
 *
 * @returns {boolean}
 */
function haveSameSetElements (arg0_a: string[], arg1_b: string[]): boolean {
  //Convert from parameters
  let a = new Set<string>(arg0_a)
  let b = new Set<string>(arg1_b)

  //Guard clauses
  if (a.size !== b.size)
    return false

  //Function body
  let a_vals = Array.from(a)
  for (let i = 0; i < a_vals.length; i++) {
    if (!b.has(a_vals[i]))
      return false
  }

  //Return statement
  return true
}


/**
 * Filters a role's feature array down to known catalogue privilege IDs.
 *
 * @param {string[]} arg0_features
 * @param {Set<string>} arg1_catalogue_ids
 *
 * @returns {string[]}
 */
function filterCatalogueFeatures (
  arg0_features: string[],
  arg1_catalogue_ids: Set<string>
): string[] {
  //Convert from parameters
  let catalogue_ids = arg1_catalogue_ids
  let features = arg0_features

  //Return statement
  return features.filter((arg0_f) => catalogue_ids.has(arg0_f))
}


/**
 * Renders the Role Management & Privilege Configuration GUI inside the Administration Panel.
 *
 * @param {AdminRolesPanelProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AdminRolesPanel: React.FC<AdminRolesPanelProps> = function (arg0_props) {
  //Convert from parameters
  let actor_caps = arg0_props.actorCapabilities
  let mapmode_catalogue = arg0_props.mapmodeCatalogue
  let on_changed_async = arg0_props.onChangedAsync
  let permission_catalogue = arg0_props.permissionCatalogue
  let roles_map = arg0_props.roles

  //Declare local instance variables
  let { formatString, t } = useLocalisation()
  let acc = t.account!
  let adm = t.admin!
  let [confirming_delete, set_confirming_delete] = useState<boolean>(false)
  let [draft, set_draft] = useState<RoleDraftState | null>(null)
  let [error_msg, set_error_msg] = useState<string>('')
  let [is_creating, set_is_creating] = useState<boolean>(false)
  let [is_submitting, set_is_submitting] = useState<boolean>(false)
  let [selected_role_id, set_selected_role_id] = useState<string>('member')

  let catalogue_ids = useMemo(
    () => new Set<string>(permission_catalogue.map((arg0_p) => arg0_p.id)),
    [permission_catalogue]
  )
  let ordered_roles = useMemo(() => sortAdminRolesList(roles_map), [roles_map])
  let effective_selected_id = roles_map[selected_role_id]
    ? selected_role_id
    : (ordered_roles[0]?.id || 'member')
  let selected_role = (!is_creating && roles_map[effective_selected_id]) ? roles_map[effective_selected_id] : null

  let grouped_catalogue = useMemo(() => {
    let groups: Record<'administration' | 'data' | 'security', AdminPermissionEntry[]> = {
      administration: [],
      data: [],
      security: [],
    }
    for (let i = 0; i < permission_catalogue.length; i++) {
      let entry = permission_catalogue[i]
      if (entry.category === 'administration')
        groups.administration.push(entry)
      else if (entry.category === 'security')
        groups.security.push(entry)
      else
        groups.data.push(entry)
    }
    return groups
  }, [permission_catalogue])

  let current_draft: RoleDraftState = useMemo(() => {
    if (draft)
      return draft
    if (is_creating) {
      return {
        allowed_layers: ['*'],
        description: '',
        features: [],
        id: '',
        id_manually_edited: false,
        max_concurrent_rasters: null,
        name: '',
      }
    }
    if (selected_role) {
      return {
        allowed_layers: [...selected_role.allowed_layers],
        description: selected_role.description,
        features: filterCatalogueFeatures(selected_role.features, catalogue_ids),
        id: selected_role.id,
        id_manually_edited: true,
        max_concurrent_rasters: selected_role.max_concurrent_rasters ?? null,
        name: selected_role.name,
      }
    }
    return {
      allowed_layers: ['*'],
      description: '',
      features: [],
      id: '',
      id_manually_edited: false,
      max_concurrent_rasters: null,
      name: '',
    }
  }, [catalogue_ids, draft, is_creating, selected_role])

  let is_protected_role = Boolean(!is_creating && (selected_role?.is_protected || selected_role?.id === 'owner'))
  let is_read_only = !actor_caps.can_manage_permissions || is_protected_role

  let is_dirty = useMemo(() => {
    if (is_creating)
      return Boolean(
        current_draft.name.trim() ||
        current_draft.id.trim() ||
        current_draft.features.length > 0 ||
        current_draft.max_concurrent_rasters !== null
      )
    if (!selected_role || !draft)
      return false
    let base_cat_features = filterCatalogueFeatures(selected_role.features, catalogue_ids)
    return (
      draft.name.trim() !== selected_role.name.trim() ||
      draft.description.trim() !== selected_role.description.trim() ||
      !haveSameSetElements(draft.features, base_cat_features) ||
      !haveSameSetElements(draft.allowed_layers, selected_role.allowed_layers) ||
      draft.max_concurrent_rasters !== (selected_role.max_concurrent_rasters ?? null)
    )
  }, [catalogue_ids, current_draft, draft, is_creating, selected_role])

  //Function body
  let get_category_label = (arg0_cat: 'administration' | 'data' | 'security'): string => {
    if (arg0_cat === 'administration')
      return adm.roleCategoryAdministration
    if (arg0_cat === 'security')
      return adm.roleCategorySecurity
    return adm.roleCategoryData
  }

  let is_perm_locked = (arg0_perm_id: string): boolean => {
    if (is_read_only)
      return true
    if (!actor_caps.is_owner && OWNER_GATED_PERMISSIONS.has(arg0_perm_id))
      return true
    return false
  }

  let handle_select_role = (arg0_role_id: string) => {
    set_is_creating(false)
    set_selected_role_id(arg0_role_id)
    set_draft(null)
    set_confirming_delete(false)
    set_error_msg('')
  }

  let handle_start_create = () => {
    if (!actor_caps.can_manage_permissions)
      return
    set_is_creating(true)
    set_confirming_delete(false)
    set_error_msg('')
    set_draft({
      allowed_layers: ['*'],
      description: '',
      features: [],
      id: '',
      id_manually_edited: false,
      max_concurrent_rasters: null,
      name: '',
    })
  }

  let update_draft = (arg0_updater: (arg0_prev: RoleDraftState) => RoleDraftState) => {
    set_error_msg('')
    set_draft((arg0_prev) => arg0_updater(arg0_prev || current_draft))
  }

  let handle_toggle_permission = (arg0_perm_id: string) => {
    if (is_perm_locked(arg0_perm_id))
      return
    update_draft((arg0_prev) => {
      let next_set = new Set<string>(arg0_prev.features)
      if (next_set.has(arg0_perm_id))
        next_set.delete(arg0_perm_id)
      else
        next_set.add(arg0_perm_id)
      return {
        ...arg0_prev,
        features: Array.from(next_set).sort(),
      }
    })
  }

  let handle_set_category_permissions = (
    arg0_entries: AdminPermissionEntry[],
    arg1_enabled: boolean
  ) => {
    if (is_read_only)
      return
    update_draft((arg0_prev) => {
      let next_set = new Set<string>(arg0_prev.features)
      for (let i = 0; i < arg0_entries.length; i++) {
        let pid = arg0_entries[i].id
        if (is_perm_locked(pid))
          continue
        if (arg1_enabled)
          next_set.add(pid)
        else
          next_set.delete(pid)
      }
      return {
        ...arg0_prev,
        features: Array.from(next_set).sort(),
      }
    })
  }

  let handle_change_allowed_layers = (arg0_next_layers: string[]) => {
    if (is_read_only)
      return
    update_draft((arg0_prev) => ({
      ...arg0_prev,
      allowed_layers: arg0_next_layers,
    }))
  }

  let handle_change_concurrent_rasters_input = (arg0_raw: string) => {
    if (is_read_only)
      return
    let trimmed = String(arg0_raw || '').trim()
    if (trimmed === '') {
      update_draft((arg0_prev) => ({
        ...arg0_prev,
        max_concurrent_rasters: null,
      }))
      return
    }
    let parsed = Number(trimmed)
    if (!Number.isFinite(parsed))
      return
    let clamped = Math.max(0, Math.min(999, Math.trunc(parsed)))
    update_draft((arg0_prev) => ({
      ...arg0_prev,
      max_concurrent_rasters: clamped,
    }))
  }

  let handle_toggle_concurrent_rasters_unlimited = () => {
    if (is_read_only)
      return
    update_draft((arg0_prev) => {
      if (arg0_prev.max_concurrent_rasters === null) {
        let fallback_cap = (selected_role?.default_max_concurrent_rasters !== null && selected_role?.default_max_concurrent_rasters !== undefined)
          ? selected_role.default_max_concurrent_rasters
          : 2
        return {
          ...arg0_prev,
          max_concurrent_rasters: fallback_cap,
        }
      }
      return {
        ...arg0_prev,
        max_concurrent_rasters: null,
      }
    })
  }

  let handle_save_async = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_submitting || is_read_only)
      return

    let clean_name = current_draft.name.trim()
    if (!clean_name) {
      set_error_msg('Please enter a role display name.')
      return
    }

    set_error_msg('')
    set_is_submitting(true)
    try {
      if (is_creating) {
        let clean_id = current_draft.id.trim().toLowerCase()
        let res = await createAdminRoleAsync({
          allowed_layers: current_draft.allowed_layers,
          description: current_draft.description.trim(),
          features: current_draft.features,
          id: clean_id,
          max_concurrent_rasters: current_draft.max_concurrent_rasters,
          name: clean_name,
        })
        if (!res.ok) {
          set_error_msg(res.error || 'Failed to create role.')
          return
        }
        set_is_creating(false)
        set_selected_role_id(res.role?.id || clean_id)
        set_draft(null)
        await on_changed_async(formatString(adm.roleCreatedSuccess, clean_name))
      } else if (selected_role) {
        let res = await updateAdminRoleAsync(selected_role.id, {
          allowed_layers: current_draft.allowed_layers,
          description: current_draft.description.trim(),
          features: current_draft.features,
          max_concurrent_rasters: current_draft.max_concurrent_rasters,
          name: clean_name,
        })
        if (!res.ok) {
          set_error_msg(res.error || 'Failed to update role.')
          return
        }
        set_draft(null)
        await on_changed_async(formatString(adm.roleUpdatedSuccess, clean_name))
      }
    } finally {
      set_is_submitting(false)
    }
  }

  let handle_reset_defaults_async = async () => {
    if (!selected_role || !selected_role.is_builtin || is_read_only || is_submitting)
      return
    set_error_msg('')
    set_is_submitting(true)
    try {
      let res = await resetAdminRoleAsync(selected_role.id)
      if (!res.ok) {
        set_error_msg(res.error || 'Failed to reset role defaults.')
        return
      }
      set_draft(null)
      await on_changed_async(formatString(adm.roleResetSuccess, selected_role.name))
    } finally {
      set_is_submitting(false)
    }
  }

  let handle_delete_role_async = async () => {
    if (!selected_role || selected_role.is_builtin || is_read_only || is_submitting)
      return
    let target = selected_role
    set_error_msg('')
    set_is_submitting(true)
    try {
      let res = await deleteAdminRoleAsync(target.id)
      if (!res.ok) {
        set_error_msg(res.error || 'Failed to delete role.')
        return
      }
      set_confirming_delete(false)
      set_draft(null)
      set_selected_role_id('member')
      await on_changed_async(formatString(adm.roleDeletedSuccess, target.name))
    } finally {
      set_is_submitting(false)
    }
  }

  //Return statement
  return (
    <div id="dataview-admin-roles-panel" className="flex flex-col lg:flex-row gap-3 items-start">
      {/* Left Pane: Role Directory */}
      <div className="w-full lg:w-[248px] shrink-0 lg:sticky lg:top-0 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-foreground uppercase tracking-wider">
            {adm.roleListTitle} ({ordered_roles.length})
          </span>
          {actor_caps.can_manage_permissions && (
            <Button
              id="dataview-admin-create-role-btn"
              type="button"
              size="sm"
              onClick={handle_start_create}
            >
              <Icon name="add" className="text-current shrink-0" />
              <span>{adm.roleCreateButton}</span>
            </Button>
          )}
        </div>

        <div className="flex flex-col gap-1">
          {ordered_roles.map((arg0_role) => {
            let is_active = !is_creating && selected_role?.id === arg0_role.id
            let priv_count = filterCatalogueFeatures(arg0_role.features, catalogue_ids).length
            let badge_label = arg0_role.is_protected
              ? adm.ownerProtectedBadge
              : (!arg0_role.is_builtin
                ? adm.roleBadgeCustom
                : (arg0_role.is_customised ? adm.roleBadgeModified : adm.roleBadgeBuiltin))

            return (
              <button
                key={arg0_role.id}
                id={`dataview-admin-role-item-${arg0_role.id}`}
                type="button"
                data-admin-role-id={arg0_role.id}
                data-keep-border="true"
                onClick={() => handle_select_role(arg0_role.id)}
                className={`w-full p-2.5 border text-left rounded-none cursor-pointer transition-colors flex flex-col gap-1 ${
                  is_active
                    ? 'border-primary bg-primary/10 text-foreground'
                    : 'border-border bg-background/60 text-foreground hover:bg-muted/40'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5 min-w-0">
                  <span className="font-bold text-foreground truncate">{arg0_role.name}</span>
                  <span
                    className={`px-1.5 py-0.5 text-xs border font-semibold leading-none shrink-0 ${
                      arg0_role.is_protected
                        ? 'bg-primary text-primary-foreground border-primary'
                        : (arg0_role.is_customised || !arg0_role.is_builtin
                          ? 'bg-primary/15 text-foreground border-primary/50'
                          : 'bg-muted/60 text-muted-foreground border-border')
                    }`}
                  >
                    {badge_label}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>{formatString(adm.rolePrivilegesCount, priv_count, permission_catalogue.length)}</span>
                  {arg0_role.id !== 'default' && (
                    <span>{formatString(adm.roleAccountsCount, arg0_role.user_count || 0)}</span>
                  )}
                </div>

                {arg0_role.max_concurrent_rasters !== null && arg0_role.max_concurrent_rasters !== undefined && (
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {formatString(adm.roleConcurrentRastersBadge, arg0_role.max_concurrent_rasters)}
                  </div>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* Right Pane: Privilege Configuration Form */}
      <form
        id="dataview-admin-role-editor"
        onSubmit={(arg0_e) => void handle_save_async(arg0_e)}
        className="flex-1 min-w-0 w-full p-3 bg-background/70 border border-border flex flex-col gap-3"
      >
        {/* Role Editor Header */}
        <div className="flex items-center justify-between gap-2 flex-wrap pb-2 border-b border-border">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <Icon name={is_creating ? 'add_box' : 'verified_user'} className="text-primary shrink-0" />
            <span className="font-bold text-foreground truncate">
              {is_creating ? adm.roleCreateTitle : (selected_role?.name || '')}
            </span>
            {!is_creating && selected_role && (
              <code className="px-1.5 py-0.5 bg-card border border-border text-foreground select-all">
                {selected_role.id}
              </code>
            )}
            {!is_creating && selected_role && selected_role.id !== 'default' && (
              <span className="text-xs text-muted-foreground">
                {formatString(adm.roleAccountsCount, selected_role.user_count || 0)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!is_creating && selected_role && selected_role.is_builtin && selected_role.is_customised && !is_read_only && (
              <Button
                id="dataview-admin-role-reset-btn"
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                disabled={is_submitting}
                onClick={() => void handle_reset_defaults_async()}
              >
                <Icon name="restart_alt" className="text-current shrink-0" />
                <span>{adm.roleResetDefaults}</span>
              </Button>
            )}

            {!is_creating && selected_role && !selected_role.is_builtin && !is_read_only && (
              <Button
                id="dataview-admin-role-delete-btn"
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                disabled={is_submitting}
                onClick={() => set_confirming_delete(true)}
                className="border-primary/60 text-primary hover:bg-primary hover:text-primary-foreground"
              >
                <Icon name="delete" className="text-current shrink-0" />
                <span>{adm.roleDeleteButton}</span>
              </Button>
            )}

            {is_creating && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                onClick={() => {
                  set_is_creating(false)
                  set_draft(null)
                  set_error_msg('')
                }}
              >
                {acc.cancel}
              </Button>
            )}
          </div>
        </div>

        {/* Notices & Errors */}
        {error_msg && (
          <div className="flex items-start gap-2 p-2 border border-primary/60 bg-primary/15 text-xs text-foreground">
            <Icon name="error" className="text-primary shrink-0 mt-0.5" />
            <span>{error_msg}</span>
          </div>
        )}

        {is_protected_role && (
          <div className="flex items-start gap-2 p-2 border border-border bg-card text-xs text-muted-foreground">
            <Icon name="lock" className="text-primary shrink-0 mt-0.5" />
            <span>{adm.roleOwnerLockedNotice}</span>
          </div>
        )}

        {!is_protected_role && !actor_caps.can_manage_permissions && (
          <div className="flex items-start gap-2 p-2 border border-border bg-card text-xs text-muted-foreground">
            <Icon name="info" className="text-muted-foreground shrink-0 mt-0.5" />
            <span>{adm.roleReadOnlyNotice}</span>
          </div>
        )}

        {!is_read_only && !actor_caps.is_owner && (
          <div className="flex items-start gap-2 p-2 border border-border bg-card text-xs text-muted-foreground">
            <Icon name="lock" className="text-muted-foreground shrink-0 mt-0.5" />
            <span>{adm.roleOwnerOnlyHint}</span>
          </div>
        )}

        {/* Delete Custom Role Confirmation Banner */}
        {confirming_delete && selected_role && !selected_role.is_builtin && (
          <div
            id="dataview-admin-role-delete-confirm"
            className="p-2.5 border border-primary/70 bg-primary/10 space-y-2"
          >
            <div className="font-bold text-foreground flex items-center gap-1.5">
              <Icon name="warning" className="text-primary shrink-0" />
              <span>{adm.roleConfirmDeleteTitle}</span>
            </div>
            <p className="m-0 text-xs text-foreground/90 leading-snug">
              {(selected_role.user_count || 0) > 0
                ? formatString(adm.roleConfirmDeleteDescWithUsers, selected_role.name, selected_role.user_count || 0)
                : formatString(adm.roleConfirmDeleteDesc, selected_role.name)}
            </p>
            <div className="flex items-center gap-2 pt-0.5">
              <Button
                id="dataview-admin-role-delete-confirm-btn"
                type="button"
                size="sm"
                variant="destructive"
                disabled={is_submitting}
                onClick={() => void handle_delete_role_async()}
              >
                <Icon name="delete" className="text-current shrink-0" />
                <span>{adm.roleDeleteButton}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                onClick={() => set_confirming_delete(false)}
              >
                {acc.cancel}
              </Button>
            </div>
          </div>
        )}

        {/* Identity Metadata */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <Label htmlFor="dataview-admin-role-name">{adm.roleNameLabel}</Label>
            <Input
              id="dataview-admin-role-name"
              type="text"
              required
              maxLength={48}
              disabled={is_read_only}
              placeholder={adm.roleNamePlaceholder}
              value={current_draft.name}
              onChange={(arg0_e) => {
                let next_name = arg0_e.target.value
                update_draft((arg0_prev) => ({
                  ...arg0_prev,
                  id: (is_creating && !arg0_prev.id_manually_edited)
                    ? buildRoleSlug(next_name)
                    : arg0_prev.id,
                  name: next_name,
                }))
              }}
            />
          </div>

          {is_creating ? (
            <div className="space-y-1">
              <Label htmlFor="dataview-admin-role-create-id">{adm.roleIdLabel}</Label>
              <Input
                id="dataview-admin-role-create-id"
                type="text"
                required
                maxLength={32}
                placeholder={adm.roleIdPlaceholder}
                value={current_draft.id}
                onChange={(arg0_e) => {
                  let next_id = arg0_e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '')
                  update_draft((arg0_prev) => ({
                    ...arg0_prev,
                    id: next_id,
                    id_manually_edited: true,
                  }))
                }}
              />
              <div className="text-xs text-muted-foreground">{adm.roleIdHint}</div>
            </div>
          ) : (
            <div className="space-y-1">
              <Label htmlFor="dataview-admin-role-desc">{adm.roleDescriptionLabel}</Label>
              <Input
                id="dataview-admin-role-desc"
                type="text"
                maxLength={240}
                disabled={is_read_only}
                placeholder={adm.roleDescriptionPlaceholder}
                value={current_draft.description}
                onChange={(arg0_e) => {
                  let next_desc = arg0_e.target.value
                  update_draft((arg0_prev) => ({ ...arg0_prev, description: next_desc }))
                }}
              />
            </div>
          )}

          {is_creating && (
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="dataview-admin-role-desc">{adm.roleDescriptionLabel}</Label>
              <Input
                id="dataview-admin-role-desc"
                type="text"
                maxLength={240}
                placeholder={adm.roleDescriptionPlaceholder}
                value={current_draft.description}
                onChange={(arg0_e) => {
                  let next_desc = arg0_e.target.value
                  update_draft((arg0_prev) => ({ ...arg0_prev, description: next_desc }))
                }}
              />
            </div>
          )}
        </div>

        {/* WYSIWYG Individual Mapmode Access */}
        <AdminRoleMapmodesSection
          allowedLayers={current_draft.allowed_layers}
          isReadOnly={is_read_only}
          mapmodeCatalogue={mapmode_catalogue}
          onChangeAllowedLayers={handle_change_allowed_layers}
        />

        {/* Concurrent Rasters Limit */}
        <div id="dataview-admin-role-concurrent-rasters-section" className="space-y-1.5 pt-2 border-t border-border">
          <div className="text-xs font-bold text-foreground uppercase tracking-wider">
            {adm.roleConcurrentRastersTitle}
          </div>
          <div className="w-full px-2.5 py-2 border border-border bg-card flex items-center justify-between gap-3 flex-wrap">
            <div className="min-w-0 flex-1">
              <Label htmlFor="dataview-admin-role-concurrent-rasters" className="text-xs font-semibold text-foreground block">
                {adm.roleConcurrentRastersTitle}
              </Label>
              <div className="text-xs text-muted-foreground leading-snug">
                {adm.roleConcurrentRastersDesc}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <NumberInput
                id="dataview-admin-role-concurrent-rasters"
                min={0}
                max={999}
                step={1}
                precision={0}
                disabled={is_read_only}
                placeholder={adm.roleConcurrentRastersUnlimited}
                containerClassName="w-[104px] shrink-0"
                value={current_draft.max_concurrent_rasters === null ? '' : String(current_draft.max_concurrent_rasters)}
                onChange={handle_change_concurrent_rasters_input}
              />

              <button
                id="dataview-admin-role-concurrent-rasters-unlimited"
                type="button"
                role="switch"
                aria-checked={current_draft.max_concurrent_rasters === null}
                disabled={is_read_only}
                data-keep-border="true"
                onClick={handle_toggle_concurrent_rasters_unlimited}
                style={current_draft.max_concurrent_rasters === null
                  ? {
                      backgroundColor: 'rgba(60, 150, 60, 0.16)',
                      borderColor: 'rgba(60, 150, 60, 0.5)',
                      color: 'var(--toggled-on-colour)',
                    }
                  : undefined}
                className={`h-[var(--ui-control-height)] px-2.5 border text-xs font-semibold inline-flex items-center gap-1.5 rounded-none transition-colors shrink-0 ${
                  is_read_only ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer hover:bg-muted/40'
                } ${current_draft.max_concurrent_rasters === null ? '' : 'border-border bg-muted/40 text-muted-foreground'}`}
              >
                <Icon name={current_draft.max_concurrent_rasters === null ? 'check' : 'all_inclusive'} className="text-current shrink-0" />
                <span>{adm.roleConcurrentRastersUnlimited}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Granular Privilege Configuration by Category */}
        <div className="space-y-2.5 pt-2 border-t border-border">
          <div className="text-xs font-bold text-foreground uppercase tracking-wider">
            {adm.rolePrivilegesTitle}
          </div>

          {CATEGORY_ORDER.map((arg0_cat) => {
            let entries = grouped_catalogue[arg0_cat]
            if (entries.length === 0)
              return null
            let enabled_count = entries.filter((arg0_p) => current_draft.features.includes(arg0_p.id)).length
            let has_editable_entries = entries.some((arg0_p) => !is_perm_locked(arg0_p.id))

            return (
              <div key={arg0_cat} data-admin-perm-category={arg0_cat} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-foreground">{get_category_label(arg0_cat)}</span>
                    <span className="text-xs text-muted-foreground">
                      ({enabled_count}/{entries.length})
                    </span>
                  </div>

                  {has_editable_entries && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-keep-border="true"
                        onClick={() => handle_set_category_permissions(entries, true)}
                        className="h-[var(--ui-control-height-sm)] px-2 border border-border bg-card text-xs text-muted-foreground hover:text-foreground hover:bg-muted/50 rounded-none cursor-pointer transition-colors"
                      >
                        {adm.roleEnableAll}
                      </button>
                      <button
                        type="button"
                        data-keep-border="true"
                        onClick={() => handle_set_category_permissions(entries, false)}
                        className="h-[var(--ui-control-height-sm)] px-2 border border-border bg-card text-xs text-muted-foreground hover:text-foreground hover:bg-muted/50 rounded-none cursor-pointer transition-colors"
                      >
                        {adm.roleClearAll}
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-1">
                  {entries.map((arg0_perm) => {
                    let is_enabled = current_draft.features.includes(arg0_perm.id)
                    let locked = is_perm_locked(arg0_perm.id)
                    let badge_style: React.CSSProperties | undefined = is_enabled
                      ? {
                          backgroundColor: 'rgba(60, 150, 60, 0.16)',
                          borderColor: 'rgba(60, 150, 60, 0.5)',
                          color: 'var(--toggled-on-colour)',
                        }
                      : undefined

                    return (
                      <button
                        key={arg0_perm.id}
                        id={`dataview-admin-role-perm-${arg0_perm.id}`}
                        type="button"
                        role="switch"
                        aria-checked={is_enabled}
                        disabled={locked}
                        data-admin-role-perm={arg0_perm.id}
                        data-keep-border="true"
                        onClick={() => handle_toggle_permission(arg0_perm.id)}
                        className={`w-full px-2.5 py-2 border text-left flex items-center justify-between gap-3 rounded-none transition-colors ${
                          locked ? 'opacity-65 cursor-not-allowed' : 'cursor-pointer hover:bg-muted/40'
                        } border-border bg-card`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-foreground">{arg0_perm.label}</span>
                            {locked && !is_read_only && (
                              <Icon name="lock" size={13} className="text-muted-foreground shrink-0" />
                            )}
                          </div>
                          <div className="text-xs text-muted-foreground leading-snug">
                            {arg0_perm.description}
                          </div>
                        </div>

                        <span
                          style={badge_style}
                          className={`min-w-[84px] px-2 py-1 text-xs border font-semibold leading-none text-center shrink-0 ${
                            is_enabled ? '' : 'border-border bg-muted/40 text-muted-foreground'
                          }`}
                        >
                          {is_enabled ? adm.rolePrivilegeEnabled : adm.rolePrivilegeDisabled}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>

        {/* Save / Discard Footer */}
        {!is_read_only && (
          <div className="flex items-center justify-between gap-2 flex-wrap pt-2.5 border-t border-border">
            <div className="text-xs text-muted-foreground">
              {is_dirty && (
                <span className="text-primary font-semibold">{adm.roleUnsavedChanges}</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {!is_creating && (
                <Button
                  id="dataview-admin-role-discard"
                  type="button"
                  size="sm"
                  variant="outline"
                  data-keep-border="true"
                  disabled={!is_dirty || is_submitting}
                  onClick={() => {
                    set_draft(null)
                    set_error_msg('')
                  }}
                >
                  {adm.roleDiscardChanges}
                </Button>
              )}
              <Button
                id="dataview-admin-role-save"
                type="submit"
                size="sm"
                disabled={is_submitting || !current_draft.name.trim() || (!is_creating && !is_dirty) || (is_creating && !current_draft.id.trim())}
              >
                <Icon name="check" className="text-current shrink-0" />
                <span>{is_creating ? adm.roleCreateSubmit : adm.roleSaveButton}</span>
              </Button>
            </div>
          </div>
        )}
      </form>
    </div>
  )
}
