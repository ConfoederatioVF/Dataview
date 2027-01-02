/**
 * Authenticated Account Settings views (`Account` & `Profile` tabs) inside the Dataview
 * Account modal: searchable alphabetical settings dropdowns (delegated to
 * `account_settings_sections.tsx`), display name, sign out, and Admin Dashboard entry.
 *
 * @module core/ui/account/account_manage_views
 */

import React, { useRef, useState } from 'react'
import {
  deleteAccountAvatarAsync,
  updateAccountProfileAsync,
  uploadAccountAvatarAsync,
} from '@framework/auth/auth_client'
import { prepareAvatarUploadAsync } from '@framework/auth/avatar_upload_utils'
import type {
  AuthBannerState,
  AuthCapabilities,
  AuthDevPreview,
  AuthUser,
} from '@framework/auth/auth_types'
import { useLocalisation } from '@localisation'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { Input } from '@ui/components/input'
import { Label } from '@ui/components/label'
import {
  formatAccountDateGmt,
  resolveAuthMessage,
  resolveRoleDisplayLabel,
} from './account_messages'
import { AccountSettingsSections } from './account_settings_sections'

export interface AccountManageViewsProps {
  capabilities: AuthCapabilities
  onLogoutAsync: () => Promise<void>
  onOpenAdminDashboard?: () => void
  onSetBanner: (arg0_banner: AuthBannerState | null) => void
  onUpdateUser: (arg0_user: AuthUser | null) => void
  user: AuthUser
}


/**
 * Renders the authenticated Account Settings panel (`Account` & `Profile` tabs).
 *
 * @param {AccountManageViewsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AccountManageViews: React.FC<AccountManageViewsProps> = function (arg0_props) {
  //Convert from parameters
  let capabilities = arg0_props.capabilities
  let on_logout_async = arg0_props.onLogoutAsync
  let on_open_admin_dashboard = arg0_props.onOpenAdminDashboard
  let on_set_banner = arg0_props.onSetBanner
  let on_update_user = arg0_props.onUpdateUser
  let user = arg0_props.user

  //Declare local instance variables
  let { formatString, locale, t } = useLocalisation()
  let [active_tab, set_active_tab] = useState<'account' | 'profile'>('account')
  let avatar_file_input_ref = useRef<HTMLInputElement | null>(null)
  let [dev_preview, set_dev_preview] = useState<AuthDevPreview | null>(null)
  let [display_name_draft, set_display_name_draft] = useState<string | null>(null)
  let display_name = (display_name_draft !== null) ? display_name_draft : user.display_name
  let [error_msg, set_error_msg] = useState<string>('')
  let [is_busy, set_is_busy] = useState<boolean>(false)
  let [success_msg, set_success_msg] = useState<string>('')

  let acc = t.account!
  let avatar_max_kb = Math.round((capabilities.avatar_max_bytes || 524288)/1024)
  let avatar_max_dim = capabilities.avatar_max_dimension || 512
  let initials = (user.display_name || user.email || 'M').trim().slice(0, 2).toUpperCase()
  let role_label = resolveRoleDisplayLabel(user.role, t)

  //Function body
  let clear_feedback = () => {
    set_error_msg('')
    set_success_msg('')
    on_set_banner(null)
  }

  let handle_avatar_file_change = async (arg0_e: React.ChangeEvent<HTMLInputElement>) => {
    let file = arg0_e.target.files?.[0] || null
    arg0_e.target.value = ''
    if (!file || is_busy)
      return

    clear_feedback()
    set_is_busy(true)
    try {
      let prepared = await prepareAvatarUploadAsync(file, {
        max_bytes: capabilities.avatar_max_bytes || 524288,
        max_dimension: avatar_max_dim,
      })
      if (!prepared.ok || !prepared.blob || !prepared.content_type) {
        set_error_msg(resolveAuthMessage(prepared.code || 'INVALID_AVATAR_IMAGE', t, formatString, capabilities))
        return
      }

      let res = await uploadAccountAvatarAsync(prepared.blob, prepared.content_type)
      if (!res.ok) {
        set_error_msg(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      if (res.user)
        on_update_user(res.user)

      let was_resized = Boolean(prepared.resized || (res as any).resized)
      if (was_resized && prepared.width && prepared.height) {
        set_success_msg(
          formatString(
            acc.avatarResizedSuccess || 'Profile picture resized to £1£×£2£ px and updated.',
            prepared.width,
            prepared.height
          )
        )
      } else {
        set_success_msg(acc.avatarUpdatedSuccess || 'Profile picture updated.')
      }
    } finally {
      set_is_busy(false)
    }
  }

  let handle_remove_avatar = async () => {
    if (is_busy || !user.avatar_url)
      return
    clear_feedback()
    set_is_busy(true)
    try {
      let res = await deleteAccountAvatarAsync()
      if (!res.ok) {
        set_error_msg(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      if (res.user)
        on_update_user(res.user)
      set_success_msg(acc.avatarRemovedSuccess || 'Profile picture removed.')
    } finally {
      set_is_busy(false)
    }
  }

  let handle_save_profile = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_busy)
      return
    clear_feedback()
    let trimmed = display_name.trim()
    if (!trimmed)
      return
    set_is_busy(true)
    try {
      let res = await updateAccountProfileAsync({ display_name: trimmed })
      if (!res.ok) {
        set_error_msg(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      if (res.user)
        on_update_user(res.user)
      set_display_name_draft(null)
      set_success_msg(acc.profileSaved)
    } finally {
      set_is_busy(false)
    }
  }

  //Return statement
  return (
    <div className="flex flex-col gap-3">
      {/* Signed-in Account Summary Header */}
      <div className="p-2.5 bg-background/70 border border-border flex items-center gap-3">
        {user.avatar_url ? (
          <img
            src={user.avatar_url}
            alt={user.display_name}
            referrerPolicy="no-referrer"
            className="w-10 h-10 object-cover border border-border shrink-0"
          />
        ) : (
          <div className="w-10 h-10 bg-primary/20 border border-primary/50 text-foreground font-bold flex items-center justify-center shrink-0">
            {initials}
          </div>
        )}

        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-bold text-foreground truncate">{user.display_name}</span>
            <span className="px-1.5 py-0.5 text-xs bg-primary/20 text-foreground border border-primary/50 font-semibold leading-none">
              {role_label}
            </span>
          </div>
          <div className="text-xs text-muted-foreground truncate select-text">
            {user.email}
          </div>
        </div>
      </div>

      {/* Account / Profile Tab Bar */}
      <div
        role="tablist"
        aria-label={acc.manageTitle}
        className="grid grid-cols-2 gap-0.5 bg-background/80 border border-border p-0.5 rounded-none"
      >
        <button
          id="dataview-account-tab-account"
          type="button"
          role="tab"
          aria-selected={active_tab === 'account'}
          onClick={() => {
            set_active_tab('account')
            clear_feedback()
          }}
          className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
            active_tab === 'account'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
          }`}
        >
          <Icon name="settings" className="text-current shrink-0" />
          <span>{acc.accountTab || 'Account'}</span>
        </button>
        <button
          id="dataview-account-tab-profile"
          type="button"
          role="tab"
          aria-selected={active_tab === 'profile'}
          onClick={() => {
            set_active_tab('profile')
            clear_feedback()
          }}
          className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
            active_tab === 'profile'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
          }`}
        >
          <Icon name="person" className="text-current shrink-0" />
          <span>{acc.profileTab}</span>
        </button>
      </div>

      {/* Inline Feedback */}
      {error_msg && (
        <div className="flex items-start gap-2 p-2 border border-primary/60 bg-primary/15 text-xs text-foreground leading-snug">
          <Icon name="error" className="text-primary shrink-0 mt-0.5" />
          <span className="select-text">{error_msg}</span>
        </div>
      )}

      {success_msg && (
        <div
          style={{
            backgroundColor: 'rgba(60, 150, 60, 0.15)',
            borderColor: 'rgba(60, 150, 60, 0.55)',
          }}
          className="flex items-start gap-2 p-2 border text-xs text-foreground leading-snug"
        >
          <Icon name="check_circle" style={{ color: 'var(--toggled-on-colour)' }} className="shrink-0 mt-0.5" />
          <span className="select-text">{success_msg}</span>
        </div>
      )}

      {dev_preview && (dev_preview.code || dev_preview.link) && (
        <div
          style={{
            backgroundColor: 'rgba(60, 150, 60, 0.12)',
            borderColor: 'rgba(60, 150, 60, 0.55)',
          }}
          className="p-2 border text-xs text-foreground space-y-1"
        >
          <div style={{ color: 'var(--toggled-on-colour)' }} className="font-bold">{acc.devPreviewTitle}</div>
          {dev_preview.code && (
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">{acc.devPreviewCodeLabel}</span>
              <code className="px-1.5 py-0.5 bg-background border border-border font-bold select-all">
                {dev_preview.code}
              </code>
            </div>
          )}
          {dev_preview.link && (
            <a href={dev_preview.link} className="text-primary hover:underline inline-flex items-center gap-1">
              <Icon name="open_in_new" className="text-xs" />
              <span>{acc.devPreviewLinkLabel}</span>
            </a>
          )}
        </div>
      )}

      {/* TAB 1: ACCOUNT (Searchable Alphabetical Dropdowns) */}
      {active_tab === 'account' && (
        <AccountSettingsSections
          capabilities={capabilities}
          isBusy={is_busy}
          onClearFeedback={clear_feedback}
          onSetBanner={on_set_banner}
          onSetBusy={set_is_busy}
          onSetDevPreview={set_dev_preview}
          onSetError={set_error_msg}
          onSetSuccess={set_success_msg}
          onUpdateUser={on_update_user}
          user={user}
        />
      )}

      {/* TAB 2: PROFILE */}
      {active_tab === 'profile' && (
        <div className="flex flex-col gap-3">
          {/* Profile Picture Upload */}
          <div className="space-y-1.5 pb-2.5 border-b border-border">
            <Label>{acc.avatarLabel || 'Profile picture'}</Label>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={is_busy}
                onClick={() => avatar_file_input_ref.current?.click()}
                title={acc.uploadAvatarButton || 'Upload'}
                className="w-12 h-12 p-0 bg-background border border-border hover:border-primary/70 transition-colors cursor-pointer shrink-0 overflow-hidden flex items-center justify-center"
              >
                {user.avatar_url ? (
                  <img
                    id="dataview-profile-avatar-preview"
                    src={user.avatar_url}
                    alt={user.display_name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="w-full h-full bg-primary/20 text-foreground font-bold flex items-center justify-center">
                    {initials}
                  </span>
                )}
              </button>

              <div className="flex-1 min-w-0 space-y-1.5">
                <input
                  ref={avatar_file_input_ref}
                  id="dataview-avatar-file-input"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(arg0_e) => void handle_avatar_file_change(arg0_e)}
                  className="hidden"
                />
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Button
                    id="dataview-avatar-upload-btn"
                    type="button"
                    size="sm"
                    variant="outline"
                    data-keep-border="true"
                    disabled={is_busy}
                    onClick={() => avatar_file_input_ref.current?.click()}
                  >
                    <Icon name="upload" className="text-current shrink-0" />
                    <span>{acc.uploadAvatarButton || 'Upload'}</span>
                  </Button>
                  {user.avatar_url && (
                    <Button
                      id="dataview-avatar-remove-btn"
                      type="button"
                      size="sm"
                      variant="outline"
                      data-keep-border="true"
                      disabled={is_busy}
                      onClick={() => void handle_remove_avatar()}
                    >
                      <Icon name="delete" className="text-current shrink-0" />
                      <span>{acc.removeAvatarButton || 'Remove'}</span>
                    </Button>
                  )}
                </div>
                <p className="text-xs text-muted-foreground m-0 leading-snug">
                  {formatString(
                    acc.avatarHint || 'Max. £1£ kB, £2£×£2£ px (larger images resize automatically).',
                    avatar_max_kb,
                    avatar_max_dim
                  )}
                </p>
              </div>
            </div>
          </div>

          <form onSubmit={(arg0_e) => void handle_save_profile(arg0_e)} className="space-y-1.5">
            <Label htmlFor="dataview-profile-name">{acc.displayNameLabel}</Label>
            <div className="flex items-center gap-1.5">
              <Input
                id="dataview-profile-name"
                type="text"
                required
                maxLength={capabilities.max_display_name_length}
                value={display_name}
                onChange={(arg0_e) => set_display_name_draft(arg0_e.target.value)}
                className="flex-1 min-w-0"
              />
              <Button
                id="dataview-profile-save"
                type="submit"
                size="sm"
                disabled={is_busy || display_name.trim() === user.display_name || !display_name.trim()}
                className="shrink-0"
              >
                {acc.saveProfileButton}
              </Button>
            </div>
            <div className="flex items-center gap-2 flex-wrap pt-0.5 text-xs text-muted-foreground">
              {user.email_verified && (
                <span
                  style={{
                    backgroundColor: 'rgba(60, 150, 60, 0.15)',
                    borderColor: 'rgba(60, 150, 60, 0.45)',
                    color: 'var(--toggled-on-colour)',
                  }}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-semibold leading-none"
                >
                  <Icon name="check_circle" className="text-xs" />
                  <span>{acc.emailVerifiedBadge}</span>
                </span>
              )}
              <span>
                {formatString(acc.memberSince, formatAccountDateGmt(user.created_at, locale))}
              </span>
            </div>
          </form>
        </div>
      )}

      {/* Footer: Admin Dashboard (Owner/Admin) & Sign Out */}
      <div className="pt-2.5 border-t border-border flex items-center justify-between gap-2">
        {(user.has_admin_access || user.role === 'owner') && on_open_admin_dashboard ? (
          <Button
            id="dataview-open-admin-dashboard-btn"
            type="button"
            size="sm"
            onClick={on_open_admin_dashboard}
            className="gap-1.5"
          >
            <Icon name="security" className="text-current shrink-0" />
            <span>{acc.adminDashboardButton || 'Admin Dashboard'}</span>
          </Button>
        ) : (
          <span />
        )}
        <Button
          id="dataview-account-signout-btn"
          type="button"
          size="sm"
          variant="outline"
          data-keep-border="true"
          disabled={is_busy}
          onClick={() => void on_logout_async()}
          className="gap-1.5"
        >
          <Icon name="exit_to_app" className="text-current shrink-0" />
          <span>{acc.signOutButton}</span>
        </Button>
      </div>
    </div>
  )
}
