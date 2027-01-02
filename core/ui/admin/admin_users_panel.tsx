/**
 * Users & Permissions CRUD panel for the Dataview Administration Panel.
 *
 * Provides search, role/status filtering, name/e-mail sorting, account creation,
 * role & granular permission editing, session revocation, and a Security menu for
 * IP delisting/banning and account deletion.
 *
 * @module core/ui/admin/admin_users_panel
 */

import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  deleteAdminUserAsync,
  revokeAdminUserSessionsAsync,
  sortAdminRolesList,
  type AdminActorCapabilities,
  type AdminPermissionEntry,
  type AdminRoleDefinition,
  type AdminUserItem,
  type AdminUserSortDirection,
  type AdminUserSortField,
} from '@framework/auth/admin_client'
import { useLocalisation } from '@localisation'
import { formatAccountDateGmt, resolveRoleDisplayLabel } from '@ui/account/account_messages'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { Input } from '@ui/components/input'
import { SensitiveBlackout, SensitiveText } from './admin_sensitive_blackout'
import { AdminUserEditor } from './admin_user_editor'

let ADMIN_SECURITY_MENU_Z_INDEX = 9400

export interface AdminUsersFilterState {
  q: string
  role: string
  sort_by: AdminUserSortField
  sort_dir: AdminUserSortDirection
  status: string
}

export interface AdminUsersPanelProps {
  actorCapabilities: AdminActorCapabilities
  blackoutSensitive?: boolean
  currentUserId: string
  minPasswordLength: number
  onChangedAsync: (arg0_message: string) => Promise<void>
  onQuickIpAction: (arg0_ip: string, arg1_rule_type: 'ban' | 'delist', arg2_reason: string) => void
  onSearchChange: (arg0_next: AdminUsersFilterState) => void
  permissionCatalogue: AdminPermissionEntry[]
  roles: Record<string, AdminRoleDefinition>
  searchFilter: AdminUsersFilterState
  users: AdminUserItem[]
}

interface SecurityMenuState {
  bottom?: number
  left: number
  top?: number
  user_id: string
}


/**
 * Renders the searchable Users & Permissions CRUD table and inline editor.
 *
 * @param {AdminUsersPanelProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AdminUsersPanel: React.FC<AdminUsersPanelProps> = function (arg0_props) {
  //Convert from parameters
  let actor_caps = arg0_props.actorCapabilities
  let blackout_sensitive = Boolean(arg0_props.blackoutSensitive)
  let current_user_id = arg0_props.currentUserId
  let min_pw_len = arg0_props.minPasswordLength
  let on_changed_async = arg0_props.onChangedAsync
  let on_quick_ip_action = arg0_props.onQuickIpAction
  let on_search_change = arg0_props.onSearchChange
  let permission_catalogue = arg0_props.permissionCatalogue
  let roles_map = arg0_props.roles
  let search_filter = arg0_props.searchFilter
  let users = arg0_props.users

  //Declare local instance variables
  let { formatString, locale, t } = useLocalisation()
  let acc = t.account!
  let adm = t.admin!
  let [busy_id, set_busy_id] = useState<string | null>(null)
  let delete_confirm_ref = useRef<HTMLDivElement | null>(null)
  let [deleting_user, set_deleting_user] = useState<AdminUserItem | null>(null)
  let [editor_mode, set_editor_mode] = useState<'closed' | 'create' | 'edit'>('closed')
  let [editing_user, set_editing_user] = useState<AdminUserItem | null>(null)
  let [error_msg, set_error_msg] = useState<string>('')
  let [security_menu, set_security_menu] = useState<SecurityMenuState | null>(null)
  let security_menu_ref = useRef<HTMLDivElement | null>(null)

  let assignable_roles = useMemo(() => {
    let sorted = sortAdminRolesList(roles_map).filter((arg0_r) => arg0_r.id !== 'default')
    if (sorted.length > 0)
      return sorted.map((arg0_r) => arg0_r.id)
    return ['owner', 'member']
  }, [roles_map])

  let displayed_users = useMemo(() => {
    if (search_filter.sort_by !== 'name' && search_filter.sort_by !== 'email')
      return users
    let dir_mul = (search_filter.sort_dir === 'desc') ? -1 : 1
    let sorted = [...users]
    sorted.sort((arg0_a, arg1_b) => {
      let a_primary = (search_filter.sort_by === 'name') ? arg0_a.display_name : arg0_a.email
      let b_primary = (search_filter.sort_by === 'name') ? arg1_b.display_name : arg1_b.email
      let primary_cmp = a_primary.localeCompare(b_primary, locale, { sensitivity: 'base' })
      if (primary_cmp !== 0)
        return primary_cmp*dir_mul
      let a_secondary = (search_filter.sort_by === 'name') ? arg0_a.email : arg0_a.display_name
      let b_secondary = (search_filter.sort_by === 'name') ? arg1_b.email : arg1_b.display_name
      return a_secondary.localeCompare(b_secondary, locale, { sensitivity: 'base' })
    })
    return sorted
  }, [locale, search_filter.sort_by, search_filter.sort_dir, users])

  //Function body
  let get_row_security_caps = (arg0_u: AdminUserItem) => {
    let can_ip_moderate = Boolean(arg0_u.last_ip && actor_caps.can_manage_moderation && !arg0_u.is_protected_owner)
    let can_delete = (actor_caps.can_manage_users || actor_caps.can_manage_moderation) &&
      !arg0_u.is_protected_owner &&
      arg0_u.id !== current_user_id &&
      (arg0_u.role !== 'owner' || actor_caps.is_owner)

    //Return statement
    return {
      can_delete: can_delete,
      can_ip_moderate: can_ip_moderate,
      has_any: can_ip_moderate || can_delete,
    }
  }

  let handle_toggle_security_menu = (
    arg0_user: AdminUserItem,
    arg1_event: React.MouseEvent<HTMLButtonElement>
  ) => {
    if (security_menu && security_menu.user_id === arg0_user.id) {
      set_security_menu(null)
      return
    }
    let rect = arg1_event.currentTarget.getBoundingClientRect()
    let menu_width = 200
    let est_height = 128
    let left = Math.max(8, Math.min(window.innerWidth - menu_width - 8, rect.right - menu_width))
    let open_upward = (rect.bottom + 4 + est_height > window.innerHeight - 8) && (rect.top > est_height + 12)
    if (open_upward) {
      set_security_menu({
        bottom: window.innerHeight - rect.top + 4,
        left: left,
        user_id: arg0_user.id,
      })
    } else {
      set_security_menu({
        left: left,
        top: rect.bottom + 4,
        user_id: arg0_user.id,
      })
    }
  }

  useEffect(() => {
    if (!security_menu)
      return

    let handle_pointer_down = (arg0_e: MouseEvent) => {
      let target = arg0_e.target as HTMLElement | null
      if (!target)
        return
      if (security_menu_ref.current && security_menu_ref.current.contains(target))
        return
      if (target.closest('[data-admin-security-trigger]'))
        return
      set_security_menu(null)
    }

    let handle_key_down = (arg0_e: KeyboardEvent) => {
      if (arg0_e.key === 'Escape')
        set_security_menu(null)
    }

    let handle_scroll_or_resize = (arg0_e: Event) => {
      if (
        arg0_e.type === 'scroll' &&
        security_menu_ref.current &&
        security_menu_ref.current.contains(arg0_e.target as Node)
      )
        return
      set_security_menu(null)
    }

    document.addEventListener('mousedown', handle_pointer_down, true)
    window.addEventListener('keydown', handle_key_down)
    window.addEventListener('resize', handle_scroll_or_resize)
    window.addEventListener('scroll', handle_scroll_or_resize, true)
    return () => {
      document.removeEventListener('mousedown', handle_pointer_down, true)
      window.removeEventListener('keydown', handle_key_down)
      window.removeEventListener('resize', handle_scroll_or_resize)
      window.removeEventListener('scroll', handle_scroll_or_resize, true)
    }
  }, [security_menu])

  useEffect(() => {
    if (deleting_user && delete_confirm_ref.current)
      delete_confirm_ref.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [deleting_user])

  let active_security_user = security_menu
    ? (displayed_users.find((arg0_u) => arg0_u.id === security_menu.user_id) || null)
    : null
  let active_security_caps = active_security_user ? get_row_security_caps(active_security_user) : null
  let handle_revoke_sessions = async (arg0_u: AdminUserItem) => {
    set_busy_id(arg0_u.id)
    set_error_msg('')
    try {
      let res = await revokeAdminUserSessionsAsync(arg0_u.id)
      if (!res.ok) {
        set_error_msg(res.error || 'Failed to revoke sessions.')
        return
      }
      await on_changed_async(`${adm.actionRevokeSessions}: ${arg0_u.email}`)
    } finally {
      set_busy_id(null)
    }
  }

  let handle_confirm_delete = async (arg0_ip_action: '' | 'ban' | 'delist') => {
    if (!deleting_user)
      return
    let target = deleting_user
    set_busy_id(target.id)
    set_error_msg('')
    try {
      let res = await deleteAdminUserAsync(target.id, {
        ip_action: arg0_ip_action,
        reason: `Account deleted (${target.email})`,
      })
      if (!res.ok) {
        set_error_msg(res.error || 'Failed to delete account.')
        return
      }
      set_deleting_user(null)
      await on_changed_async(`${adm.userDeletedSuccess} (${target.email})`)
    } finally {
      set_busy_id(null)
    }
  }

  //Return statement
  return (
    <div className="flex flex-col gap-3">
      {/* Filter & Sort Toolbar */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[180px]">
          <Input
            id="dataview-admin-users-search"
            type="text"
            placeholder={adm.searchUsersPlaceholder}
            value={search_filter.q}
            onChange={(arg0_e) => on_search_change({ ...search_filter, q: arg0_e.target.value })}
            className="pl-7"
          />
          <Icon name="search" className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
        </div>

        <select
          id="dataview-admin-users-role-filter"
          value={search_filter.role}
          onChange={(arg0_e) => on_search_change({ ...search_filter, role: arg0_e.target.value })}
          className="h-[var(--ui-control-height)] rounded-none border border-input bg-background px-2 text-xs text-foreground"
        >
          <option value="">{adm.allRoles}</option>
          {assignable_roles.map((arg0_r) => (
            <option key={arg0_r} value={arg0_r}>
              {resolveRoleDisplayLabel(arg0_r, t, roles_map)}
            </option>
          ))}
        </select>

        <select
          id="dataview-admin-users-status-filter"
          value={search_filter.status}
          onChange={(arg0_e) => on_search_change({ ...search_filter, status: arg0_e.target.value })}
          className="h-[var(--ui-control-height)] rounded-none border border-input bg-background px-2 text-xs text-foreground"
        >
          <option value="">{adm.allStatuses}</option>
          <option value="verified">{adm.filterVerified}</option>
          <option value="unverified">{adm.filterUnverified}</option>
          <option value="suspended">{adm.filterSuspended}</option>
        </select>

        <div className="flex items-center gap-1 shrink-0">
          <select
            id="dataview-admin-users-sort-field"
            aria-label={adm.sortByLabel}
            value={search_filter.sort_by}
            onChange={(arg0_e) => {
              let next_sort = arg0_e.target.value as AdminUserSortField
              on_search_change({
                ...search_filter,
                sort_by: next_sort,
                sort_dir: next_sort ? 'asc' : search_filter.sort_dir,
              })
            }}
            className="h-[var(--ui-control-height)] rounded-none border border-input bg-background px-2 text-xs text-foreground"
          >
            <option value="">{adm.sortDefault}</option>
            <option value="name">{adm.sortName}</option>
            <option value="email">{adm.sortEmail}</option>
          </select>

          <Button
            id="dataview-admin-users-sort-dir"
            type="button"
            size="icon"
            variant="outline"
            data-keep-border="true"
            disabled={!search_filter.sort_by}
            onClick={() => on_search_change({
              ...search_filter,
              sort_dir: (search_filter.sort_dir === 'asc') ? 'desc' : 'asc',
            })}
            title={(search_filter.sort_dir === 'asc') ? adm.sortAscending : adm.sortDescending}
            aria-label={(search_filter.sort_dir === 'asc') ? adm.sortAscending : adm.sortDescending}
          >
            <Icon
              name={(search_filter.sort_dir === 'asc') ? 'arrow_upward' : 'arrow_downward'}
              className="text-current shrink-0"
            />
          </Button>
        </div>

        {actor_caps.can_manage_users && (
          <Button
            id="dataview-admin-create-user-btn"
            type="button"
            size="sm"
            onClick={() => {
              set_security_menu(null)
              set_deleting_user(null)
              set_editing_user(null)
              set_editor_mode('create')
            }}
            className="shrink-0"
          >
            <Icon name="add" className="text-current shrink-0" />
            <span>{adm.actionCreateUser}</span>
          </Button>
        )}
      </div>

      {error_msg && (
        <div className="flex items-start gap-2 p-2 border border-primary/60 bg-primary/15 text-xs text-foreground">
          <Icon name="error" className="text-primary shrink-0 mt-0.5" />
          <span>{error_msg}</span>
        </div>
      )}

      {/* Inline Create / Edit Editor */}
      {editor_mode !== 'closed' && (
        <AdminUserEditor
          actorCapabilities={actor_caps}
          blackoutSensitive={blackout_sensitive}
          minPasswordLength={min_pw_len}
          mode={editor_mode}
          onCancel={() => {
            set_editor_mode('closed')
            set_editing_user(null)
          }}
          onSaved={async (arg0_msg) => {
            set_editor_mode('closed')
            set_editing_user(null)
            await on_changed_async(arg0_msg)
          }}
          permissionCatalogue={permission_catalogue}
          roles={roles_map}
          targetUser={editing_user}
        />
      )}

      {/* Delete Confirmation Bar (optional simultaneous IP ban / IP delist) */}
      {deleting_user && (
        <div
          ref={delete_confirm_ref}
          id="dataview-admin-delete-confirm"
          className="p-3 border border-primary/70 bg-primary/10 space-y-2"
        >
          <div className="font-bold text-foreground flex items-center gap-1.5">
            <Icon name="warning" className="text-primary shrink-0" />
            <span>{adm.confirmDeleteTitle}</span>
          </div>
          <p className="m-0 text-xs text-foreground/90 leading-snug">
            <SensitiveText
              active={blackout_sensitive}
              label={adm.blackoutRedacted}
              text={formatString(adm.confirmDeleteDesc, deleting_user.email)}
            />
          </p>
          <div className="flex items-center gap-2 flex-wrap pt-1">
            <Button
              id="dataview-admin-delete-only-btn"
              type="button"
              size="sm"
              variant="destructive"
              disabled={busy_id === deleting_user.id}
              onClick={() => void handle_confirm_delete('')}
            >
              <Icon name="delete" className="text-current shrink-0" />
              <span>{adm.confirmDeleteNoIp}</span>
            </Button>
            {deleting_user.last_ip && actor_caps.can_manage_moderation && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={busy_id === deleting_user.id}
                  onClick={() => void handle_confirm_delete('ban')}
                >
                  <span>
                    <SensitiveText
                      active={blackout_sensitive}
                      label={adm.blackoutRedacted}
                      text={formatString(adm.confirmDeleteWithBan, deleting_user.last_ip)}
                    />
                  </span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-keep-border="true"
                  disabled={busy_id === deleting_user.id}
                  onClick={() => void handle_confirm_delete('delist')}
                >
                  <span>
                    <SensitiveText
                      active={blackout_sensitive}
                      label={adm.blackoutRedacted}
                      text={formatString(adm.confirmDeleteWithDelist, deleting_user.last_ip)}
                    />
                  </span>
                </Button>
              </>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-keep-border="true"
              onClick={() => set_deleting_user(null)}
            >
              {acc.cancel}
            </Button>
          </div>
        </div>
      )}

      {/* User Rows */}
      {displayed_users.length === 0 ? (
        <div className="p-6 text-center text-xs text-muted-foreground border border-dashed border-border">
          {adm.noUsersFound}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {displayed_users.map((arg0_u) => {
            let row_sec = get_row_security_caps(arg0_u)
            let is_security_open = Boolean(security_menu && security_menu.user_id === arg0_u.id)
            let custom_perm_count = arg0_u.permission_grants.length + arg0_u.permission_revokes.length

            return (
              <div
                key={arg0_u.id}
                data-admin-user-email={arg0_u.email}
                data-admin-user-name={arg0_u.display_name}
                className="p-2.5 bg-background/60 border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-bold text-foreground truncate">{arg0_u.display_name}</span>
                    <span
                      className={`px-1.5 py-0.5 text-xs border font-semibold leading-none ${
                        arg0_u.role === 'owner'
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-primary/15 text-foreground border-primary/40'
                      }`}
                    >
                      {resolveRoleDisplayLabel(arg0_u.role, t, roles_map)}
                    </span>
                    {arg0_u.is_suspended ? (
                      <span className="px-1.5 py-0.5 text-xs bg-primary/20 text-primary border border-primary/60 font-semibold leading-none">
                        {adm.statusSuspended}
                      </span>
                    ) : arg0_u.email_verified ? (
                      <span
                        style={{
                          backgroundColor: 'rgba(60, 150, 60, 0.15)',
                          borderColor: 'rgba(60, 150, 60, 0.45)',
                          color: 'var(--toggled-on-colour)',
                        }}
                        className="px-1.5 py-0.5 text-xs border font-semibold leading-none"
                      >
                        {adm.statusVerified}
                      </span>
                    ) : (
                      <span className="px-1.5 py-0.5 text-xs bg-muted text-muted-foreground border border-border font-semibold leading-none">
                        {adm.statusUnverified}
                      </span>
                    )}
                    {arg0_u.google_linked && (
                      <span className="px-1.5 py-0.5 text-xs bg-muted/60 text-foreground border border-border leading-none">
                        Google
                      </span>
                    )}
                    {custom_perm_count > 0 && (
                      <span className="px-1.5 py-0.5 text-xs bg-muted/60 text-foreground border border-border leading-none">
                        +{arg0_u.permission_grants.length}/-{arg0_u.permission_revokes.length}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3 flex-wrap text-xs text-muted-foreground">
                    <SensitiveBlackout active={blackout_sensitive} kind="email" label={adm.blackoutRedacted}>
                      <span className="select-text text-foreground/85">{arg0_u.email}</span>
                    </SensitiveBlackout>
                    <span>
                      {adm.lastIpLabel}:{' '}
                      {arg0_u.last_ip ? (
                        <SensitiveBlackout active={blackout_sensitive} kind="ip" label={adm.blackoutRedacted}>
                          <code className="px-1 py-0.5 bg-card border border-border text-foreground select-all">
                            {arg0_u.last_ip}
                          </code>
                        </SensitiveBlackout>
                      ) : (
                        adm.noIpRecorded
                      )}
                    </span>
                    <SensitiveBlackout active={blackout_sensitive} kind="session" label={adm.blackoutRedacted}>
                      <span>{formatString(adm.sessionsCount, arg0_u.active_sessions_count)}</span>
                    </SensitiveBlackout>
                    <span>{formatAccountDateGmt(arg0_u.created_at, locale)}</span>
                  </div>
                </div>

                {/* Row Actions */}
                <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                  {(actor_caps.can_manage_users || actor_caps.can_manage_permissions) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-keep-border="true"
                      onClick={() => {
                        set_security_menu(null)
                        set_deleting_user(null)
                        set_editing_user(arg0_u)
                        set_editor_mode('edit')
                      }}
                    >
                      <Icon name="edit" className="text-current shrink-0" />
                      <span>{adm.actionEdit}</span>
                    </Button>
                  )}

                  {arg0_u.active_sessions_count > 0 && (actor_caps.can_manage_moderation || actor_caps.can_manage_users) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-keep-border="true"
                      disabled={busy_id === arg0_u.id}
                      onClick={() => void handle_revoke_sessions(arg0_u)}
                      title={adm.actionRevokeSessions}
                    >
                      <Icon name="exit_to_app" className="text-current shrink-0" />
                    </Button>
                  )}

                  {row_sec.has_any && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-admin-security-trigger={arg0_u.id}
                      data-keep-border="true"
                      aria-expanded={is_security_open}
                      aria-haspopup="menu"
                      onClick={(arg0_e) => handle_toggle_security_menu(arg0_u, arg0_e)}
                    >
                      <Icon name="security" className="text-current shrink-0" />
                      <span>{adm.actionSecurity}</span>
                      <Icon
                        name={is_security_open ? 'expand_less' : 'expand_more'}
                        className="text-current shrink-0"
                      />
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Security Dropdown Menu (Portalled to avoid modal scroll clipping) */}
      {security_menu && active_security_user && active_security_caps && active_security_caps.has_any && typeof document !== 'undefined' && createPortal(
        <div
          ref={security_menu_ref}
          role="menu"
          aria-label={adm.actionSecurity}
          data-admin-security-menu={active_security_user.id}
          style={{
            ...(security_menu.bottom !== undefined ? { bottom: `${security_menu.bottom}px` } : {}),
            ...(security_menu.top !== undefined ? { top: `${security_menu.top}px` } : {}),
            left: `${security_menu.left}px`,
            minWidth: '200px',
            zIndex: ADMIN_SECURITY_MENU_Z_INDEX,
          }}
          className="fixed bg-popover text-popover-foreground border border-border shadow-xl p-1 flex flex-col gap-0.5 rounded-none font-sans"
        >
          {active_security_caps.can_ip_moderate && (
            <>
              <button
                type="button"
                role="menuitem"
                data-admin-security-action="delist"
                onClick={() => {
                  let target_user = active_security_user
                  set_security_menu(null)
                  on_quick_ip_action(target_user.last_ip!, 'delist', `Delisted via ${target_user.email}`)
                }}
                className="w-full h-[var(--ui-control-height)] px-2 inline-flex items-center gap-2 text-xs font-medium text-foreground hover:bg-muted/70 rounded-none cursor-pointer transition-colors whitespace-nowrap text-left"
              >
                <Icon name="warning" className="text-current shrink-0" />
                <span>{adm.actionDelistIp}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-admin-security-action="ban"
                onClick={() => {
                  let target_user = active_security_user
                  set_security_menu(null)
                  on_quick_ip_action(target_user.last_ip!, 'ban', `Banned via ${target_user.email}`)
                }}
                className="w-full h-[var(--ui-control-height)] px-2 inline-flex items-center gap-2 text-xs font-medium text-primary hover:bg-primary hover:text-primary-foreground rounded-none cursor-pointer transition-colors whitespace-nowrap text-left"
              >
                <Icon name="lock" className="text-current shrink-0" />
                <span>{adm.actionBanIp}</span>
              </button>
            </>
          )}

          {active_security_caps.can_ip_moderate && active_security_caps.can_delete && (
            <div className="my-0.5 border-t border-border" />
          )}

          {active_security_caps.can_delete && (
            <button
              type="button"
              role="menuitem"
              data-admin-security-action="delete"
              onClick={() => {
                let target_user = active_security_user
                set_security_menu(null)
                set_editor_mode('closed')
                set_deleting_user(target_user)
              }}
              className="w-full h-[var(--ui-control-height)] px-2 inline-flex items-center gap-2 text-xs font-medium text-primary hover:bg-primary hover:text-primary-foreground rounded-none cursor-pointer transition-colors whitespace-nowrap text-left"
            >
              <Icon name="delete" className="text-current shrink-0" />
              <span>{adm.actionDeleteAccount}</span>
            </button>
          )}
        </div>,
        document.body
      )}
    </div>
  )
}
