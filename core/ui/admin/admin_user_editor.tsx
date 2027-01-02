/**
 * Inline Create / Edit User & Granular Permissions editor for the Admin Dashboard.
 *
 * @module core/ui/admin/admin_user_editor
 */

import React, { useState } from 'react'
import {
  createAdminUserAsync,
  sortAdminRolesList,
  updateAdminUserAsync,
  type AdminActorCapabilities,
  type AdminPermissionEntry,
  type AdminRoleDefinition,
  type AdminUserItem,
} from '@framework/auth/admin_client'
import type { AuthAccountRole } from '@framework/auth/auth_types'
import { useLocalisation } from '@localisation'
import { resolveRoleDisplayLabel } from '@ui/account/account_messages'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { Input } from '@ui/components/input'
import { Label } from '@ui/components/label'
import { SensitiveBlackout } from './admin_sensitive_blackout'

export interface AdminUserEditorProps {
  actorCapabilities: AdminActorCapabilities
  blackoutSensitive?: boolean
  minPasswordLength: number
  mode: 'create' | 'edit'
  onCancel: () => void
  onSaved: (arg0_message: string) => Promise<void>
  permissionCatalogue: AdminPermissionEntry[]
  roles: Record<string, AdminRoleDefinition>
  targetUser?: AdminUserItem | null
}

type PermissionOverrideMode = 'default' | 'grant' | 'revoke'


/**
 * Renders the Create / Edit Account & Permissions form inside the Admin Users panel.
 *
 * @param {AdminUserEditorProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AdminUserEditor: React.FC<AdminUserEditorProps> = function (arg0_props) {
  //Convert from parameters
  let actor_caps = arg0_props.actorCapabilities
  let blackout_sensitive = Boolean(arg0_props.blackoutSensitive)
  let min_pw_len = arg0_props.minPasswordLength
  let mode = arg0_props.mode
  let on_cancel = arg0_props.onCancel
  let on_saved = arg0_props.onSaved
  let permission_catalogue = arg0_props.permissionCatalogue
  let roles_map = arg0_props.roles
  let target_user = arg0_props.targetUser || null

  //Declare local instance variables
  let { formatString, t } = useLocalisation()
  let adm = t.admin!
  let acc = t.account!
  let is_create = mode === 'create'
  let is_protected_owner = Boolean(target_user?.is_protected_owner)

  let [display_name, set_display_name] = useState<string>(target_user?.display_name || '')
  let [email, set_email] = useState<string>(target_user?.email || '')
  let [email_verified, set_email_verified] = useState<boolean>(is_create ? true : Boolean(target_user?.email_verified))
  let [error_msg, set_error_msg] = useState<string>('')
  let [grants, set_grants] = useState<string[]>(target_user?.permission_grants || [])
  let [is_submitting, set_is_submitting] = useState<boolean>(false)
  let [is_suspended, set_is_suspended] = useState<boolean>(Boolean(target_user?.is_suspended))
  let [password, set_password] = useState<string>('')
  let [revokes, set_revokes] = useState<string[]>(target_user?.permission_revokes || [])
  let [role, set_role] = useState<AuthAccountRole>(target_user?.role || 'member')
  let [suspended_reason, set_suspended_reason] = useState<string>(target_user?.suspended_reason || '')

  let role_default_features = new Set<string>(roles_map[role]?.features || [])
  let live_assignable = sortAdminRolesList(roles_map)
    .filter((arg0_r) => arg0_r.id !== 'default' && (actor_caps.is_owner || arg0_r.id !== 'owner'))
    .map((arg0_r) => arg0_r.id as AuthAccountRole)
  let selectable_roles: AuthAccountRole[] = live_assignable.length > 0
    ? live_assignable
    : (actor_caps.is_owner
      ? ['member', 'owner']
      : ['member'])

  //Function body
  let get_perm_state = (arg0_perm_id: string): PermissionOverrideMode => {
    if (grants.includes(arg0_perm_id))
      return 'grant'
    if (revokes.includes(arg0_perm_id))
      return 'revoke'
    return 'default'
  }

  let cycle_perm_state = (arg0_perm_id: string) => {
    if (!actor_caps.can_manage_permissions || is_protected_owner)
      return
    let perm_id = arg0_perm_id
    if (!actor_caps.is_owner && (perm_id === 'admin_dashboard' || perm_id === 'manage_permissions'))
      return

    let cur = get_perm_state(perm_id)
    let in_default = role_default_features.has(perm_id)
    let next_grants = grants.filter((arg0_p) => arg0_p !== perm_id)
    let next_revokes = revokes.filter((arg0_p) => arg0_p !== perm_id)

    if (cur === 'default') {
      if (in_default)
        next_revokes.push(perm_id)
      else
        next_grants.push(perm_id)
    } else if (cur === 'grant') {
      if (in_default)
        next_revokes.push(perm_id)
    }
    //If cur === 'revoke', returning to default clears both arrays

    set_grants(next_grants.sort())
    set_revokes(next_revokes.sort())
  }

  let handle_submit = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_submitting)
      return
    set_error_msg('')

    if (is_create && (!email.trim() || !email.includes('@'))) {
      set_error_msg(acc.errors.invalidEmail)
      return
    }
    if (password && password.length < min_pw_len) {
      set_error_msg(formatString(acc.errors.invalidPasswordLength, min_pw_len))
      return
    }

    set_is_submitting(true)
    try {
      if (is_create) {
        let res = await createAdminUserAsync({
          display_name: display_name.trim(),
          email: email.trim().toLowerCase(),
          email_verified: email_verified,
          password: password || undefined,
          permission_grants: grants,
          permission_revokes: revokes,
          role: role,
        })
        if (!res.ok) {
          set_error_msg(res.error || 'Failed to create account.')
          return
        }
        await on_saved(formatString(adm.userCreatedSuccess, email.trim().toLowerCase()))
      } else if (target_user) {
        let res = await updateAdminUserAsync(target_user.id, {
          display_name: display_name.trim(),
          email_verified: email_verified,
          is_suspended: is_suspended,
          ...(password ? { new_password: password } : {}),
          permission_grants: grants,
          permission_revokes: revokes,
          role: role,
          suspended_reason: suspended_reason.trim(),
        })
        if (!res.ok) {
          set_error_msg(res.error || 'Failed to update account.')
          return
        }
        await on_saved(adm.userUpdatedSuccess)
      }
    } finally {
      set_is_submitting(false)
    }
  }

  //Return statement
  return (
    <form
      id="dataview-admin-user-editor"
      onSubmit={(arg0_e) => void handle_submit(arg0_e)}
      className="p-3 border border-primary/50 bg-background/80 space-y-3"
    >
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-border">
        <div className="flex items-center gap-2 min-w-0">
          <Icon name={is_create ? 'person' : 'edit'} className="text-primary shrink-0" />
          <span className="font-bold text-foreground truncate flex items-center gap-1.5">
            {is_create ? adm.createUserTitle : (
              <>
                <span>{adm.editUserTitle} -</span>
                <SensitiveBlackout active={blackout_sensitive} kind="email" label={adm.blackoutRedacted}>
                  <span>{target_user?.email}</span>
                </SensitiveBlackout>
              </>
            )}
          </span>
          {is_protected_owner && (
            <span className="px-1.5 py-0.5 text-xs bg-primary/20 text-foreground border border-primary/50 font-semibold leading-none shrink-0">
              {adm.ownerProtectedBadge}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={on_cancel}
          className="h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer shrink-0"
          aria-label={acc.cancel}
        >
          <Icon name="close" className="text-current" />
        </button>
      </div>

      {error_msg && (
        <div className="flex items-start gap-2 p-2 border border-primary/60 bg-primary/15 text-xs text-foreground">
          <Icon name="error" className="text-primary shrink-0 mt-0.5" />
          <span>{error_msg}</span>
        </div>
      )}

      {/* Identity & Role Fields */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {is_create && (
          <div className="space-y-1">
            <Label htmlFor="dataview-admin-edit-email">{acc.emailLabel}</Label>
            <Input
              id="dataview-admin-edit-email"
              type="email"
              required
              placeholder={acc.emailPlaceholder}
              value={email}
              onChange={(arg0_e) => set_email(arg0_e.target.value)}
            />
          </div>
        )}

        <div className="space-y-1">
          <Label htmlFor="dataview-admin-edit-name">{acc.displayNameLabel}</Label>
          <Input
            id="dataview-admin-edit-name"
            type="text"
            placeholder={acc.displayNamePlaceholder}
            value={display_name}
            onChange={(arg0_e) => set_display_name(arg0_e.target.value)}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="dataview-admin-edit-role">{adm.roleLabel}</Label>
          <select
            id="dataview-admin-edit-role"
            value={role}
            disabled={!actor_caps.can_manage_permissions || is_protected_owner}
            onChange={(arg0_e) => set_role(arg0_e.target.value as AuthAccountRole)}
            className="h-[var(--ui-control-height)] w-full rounded-none border border-input bg-background px-2 text-xs text-foreground focus:outline-none focus:border-primary disabled:opacity-50"
          >
            {selectable_roles.map((arg0_r) => (
              <option key={arg0_r} value={arg0_r}>
                {resolveRoleDisplayLabel(arg0_r, t, roles_map)}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <Label htmlFor="dataview-admin-edit-password">{acc.passwordLabel}</Label>
          <Input
            id="dataview-admin-edit-password"
            type="password"
            placeholder={is_create ? formatString(acc.newPasswordPlaceholder, min_pw_len) : adm.optionalPasswordPlaceholder}
            value={password}
            onChange={(arg0_e) => set_password(arg0_e.target.value)}
          />
        </div>
      </div>

      {/* Verification & Suspension Switches */}
      <div className="flex items-center gap-4 flex-wrap pt-1">
        <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
          <input
            id="dataview-admin-edit-verified"
            type="checkbox"
            checked={email_verified}
            disabled={is_protected_owner}
            onChange={(arg0_e) => set_email_verified(arg0_e.target.checked)}
            className="accent-primary cursor-pointer"
          />
          <span>{adm.emailVerifiedLabel}</span>
        </label>

        {!is_create && (
          <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
            <input
              id="dataview-admin-edit-suspended"
              type="checkbox"
              checked={is_suspended}
              disabled={is_protected_owner}
              onChange={(arg0_e) => set_is_suspended(arg0_e.target.checked)}
              className="accent-primary cursor-pointer"
            />
            <span className={is_suspended ? 'text-primary font-bold' : ''}>{adm.statusSuspended}</span>
          </label>
        )}
      </div>

      {!is_create && is_suspended && (
        <div className="space-y-1">
          <Label htmlFor="dataview-admin-suspend-reason">{adm.reasonLabel}</Label>
          <Input
            id="dataview-admin-suspend-reason"
            type="text"
            placeholder={adm.suspendedReasonPlaceholder}
            value={suspended_reason}
            onChange={(arg0_e) => set_suspended_reason(arg0_e.target.value)}
          />
        </div>
      )}

      {/* Granular Permissions Override Grid */}
      {permission_catalogue.length > 0 && (
        <div className="space-y-1.5 pt-2 border-t border-border">
          <div className="text-xs font-bold text-foreground">{adm.permissionsTitle}</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {permission_catalogue.map((arg0_perm) => {
              let override_mode = get_perm_state(arg0_perm.id)
              let in_role_default = role === 'owner' || role_default_features.has(arg0_perm.id)
              let is_effective = role === 'owner'
                ? true
                : (override_mode === 'grant' ? true : (override_mode === 'revoke' ? false : in_role_default))
              let locked = !actor_caps.can_manage_permissions || is_protected_owner || role === 'owner' || (
                !actor_caps.is_owner && (arg0_perm.id === 'admin_dashboard' || arg0_perm.id === 'manage_permissions')
              )

              let badge_text = adm.permissionDefault
              let badge_style: React.CSSProperties | undefined = undefined
              let badge_class = 'border-border text-muted-foreground bg-muted/40'
              if (override_mode === 'grant') {
                badge_text = adm.permissionGranted
                badge_class = ''
                badge_style = {
                  backgroundColor: 'rgba(60, 150, 60, 0.16)',
                  borderColor: 'rgba(60, 150, 60, 0.5)',
                  color: 'var(--toggled-on-colour)',
                }
              } else if (override_mode === 'revoke') {
                badge_text = adm.permissionRevoked
                badge_class = 'border-primary/60 bg-primary/15 text-primary'
              } else if (is_effective) {
                badge_class = ''
                badge_style = {
                  backgroundColor: 'rgba(60, 150, 60, 0.10)',
                  borderColor: 'rgba(60, 150, 60, 0.35)',
                  color: 'var(--toggled-on-colour)',
                }
              }

              return (
                <button
                  key={arg0_perm.id}
                  id={`dataview-admin-perm-${arg0_perm.id}`}
                  type="button"
                  disabled={locked}
                  onClick={() => cycle_perm_state(arg0_perm.id)}
                  data-keep-border="true"
                  title={arg0_perm.description}
                  className={`p-2 border text-left flex items-center justify-between gap-2 transition-colors ${
                    locked ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:bg-muted/40'
                  } border-border bg-card`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-foreground truncate">{arg0_perm.label}</div>
                    <div className="text-xs text-muted-foreground truncate">{arg0_perm.description}</div>
                  </div>
                  <span
                    style={badge_style}
                    className={`px-1.5 py-0.5 text-xs border font-semibold leading-none shrink-0 ${badge_class}`}
                  >
                    {is_effective ? 'ON' : 'OFF'} · {badge_text}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* Actions */}
      <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
        <Button type="button" size="sm" variant="outline" data-keep-border="true" onClick={on_cancel}>
          {acc.cancel}
        </Button>
        <Button id="dataview-admin-user-save" type="submit" size="sm" disabled={is_submitting}>
          <Icon name="check" className="text-current shrink-0" />
          <span>{adm.actionSave}</span>
        </Button>
      </div>
    </form>
  )
}
