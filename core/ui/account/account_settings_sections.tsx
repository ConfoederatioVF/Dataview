/**
 * Searchable alphabetical Account Settings accordion (`E-mail`, `Password`,
 * `Sign-in Methods`, and warning-styled `Dangerous Settings`) rendered inside the
 * `Account` tab of `AccountManageViews`.
 *
 * Operates as a single-open accordion during normal browsing; when a search query is
 * active, all matching panels auto-expand and highlight matched settings and text in
 * yellow without highlighting the accordion header/container itself.
 *
 * @module core/ui/account/account_settings_sections
 */

import React, { useEffect, useState } from 'react'
import { ALERT_CONFIGS } from '@common'
import {
  buildGoogleStartUrl,
  cancelPendingEmailChangeAsync,
  changeAccountPasswordAsync,
  deleteAccountAsync,
  requestEmailChangeAsync,
  resendVerificationEmailAsync,
  unlinkGoogleAccountAsync,
  verifyEmailAsync,
} from '@framework/auth/auth_client'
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
import { GoogleEmblem } from './account_auth_views'
import { resolveAuthMessage } from './account_messages'

export type AccountSettingSectionId = 'dangerous' | 'email' | 'password' | 'signin_methods'

export interface AccountSettingsSectionsProps {
  capabilities: AuthCapabilities
  isBusy: boolean
  onClearFeedback: () => void
  onSetBanner: (arg0_banner: AuthBannerState | null) => void
  onSetBusy: (arg0_busy: boolean) => void
  onSetDevPreview: (arg0_preview: AuthDevPreview | null) => void
  onSetError: (arg0_error: string) => void
  onSetSuccess: (arg0_success: string) => void
  onUpdateUser: (arg0_user: AuthUser | null) => void
  user: AuthUser
}

interface AccountSettingSectionMeta {
  icon: string
  id: AccountSettingSectionId
  keywords: string
  title: string
}


/**
 * Escapes special RegExp metacharacters in a user search token.
 *
 * @param {string} arg0_value
 *
 * @returns {string}
 */
function escapeRegExp (arg0_value: string): string {
  //Convert from parameters
  let value = arg0_value

  //Return statement
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}


/**
 * Highlights matching search tokens inside a text label in yellow.
 *
 * @param {string} arg0_text
 * @param {string[]} arg1_tokens
 *
 * @returns {React.ReactNode}
 */
function renderHighlightedText (arg0_text: string, arg1_tokens: string[]): React.ReactNode {
  //Convert from parameters
  let text = arg0_text
  let tokens = arg1_tokens

  //Guard clauses
  if (!text || tokens.length === 0)
    return text

  //Declare local instance variables
  let escaped = tokens.map(escapeRegExp).filter(Boolean)
  if (escaped.length === 0)
    return text
  let pattern = new RegExp(`(${escaped.join('|')})`, 'gi')
  let parts = text.split(pattern)

  //Guard clauses
  if (parts.length <= 1)
    return text

  //Return statement
  return parts.map((arg0_part, arg1_idx) => {
    let lower = arg0_part.toLowerCase()
    let is_match = tokens.some((arg0_tok) => lower === arg0_tok)
    if (!is_match)
      return <React.Fragment key={arg1_idx}>{arg0_part}</React.Fragment>
    return (
      <mark
        key={arg1_idx}
        style={{
          backgroundColor: 'rgba(234, 179, 8, 0.35)',
          color: 'inherit',
          padding: '0 2px',
        }}
      >
        {arg0_part}
      </mark>
    )
  })
}


/**
 * Renders the searchable, alphabetically sorted Account Settings dropdown sections.
 *
 * @param {AccountSettingsSectionsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AccountSettingsSections: React.FC<AccountSettingsSectionsProps> = function (arg0_props) {
  //Convert from parameters
  let capabilities = arg0_props.capabilities
  let is_busy = arg0_props.isBusy
  let on_clear_feedback = arg0_props.onClearFeedback
  let on_set_banner = arg0_props.onSetBanner
  let on_set_busy = arg0_props.onSetBusy
  let on_set_dev_preview = arg0_props.onSetDevPreview
  let on_set_error = arg0_props.onSetError
  let on_set_success = arg0_props.onSetSuccess
  let on_update_user = arg0_props.onUpdateUser
  let user = arg0_props.user

  //Declare local instance variables
  let { formatString, locale, t } = useLocalisation()
  let [confirm_new_password, set_confirm_new_password] = useState<string>('')
  let [current_password, set_current_password] = useState<string>('')
  let [delete_confirm_input, set_delete_confirm_input] = useState<string>('')
  let [delete_form_open, set_delete_form_open] = useState<boolean>(false)
  let [email_change_password, set_email_change_password] = useState<string>('')
  let [new_email, set_new_email] = useState<string>('')
  let [new_password, set_new_password] = useState<string>('')
  let [open_section, set_open_section] = useState<AccountSettingSectionId | null>(() => (
    user.pending_email ? 'email' : null
  ))
  let [pending_code, set_pending_code] = useState<string>('')
  let [resend_cooldown, set_resend_cooldown] = useState<number>(0)
  let [search_closed_override, set_search_closed_override] = useState<{
    closed: Partial<Record<AccountSettingSectionId, boolean>>
    query: string
  }>({ closed: {}, query: '' })
  let [settings_search, set_settings_search] = useState<string>('')

  let acc = t.account!

  let primary_sections: AccountSettingSectionMeta[] = [
    {
      icon: 'mail',
      id: 'email',
      keywords: [
        acc.sectionEmailTitle || 'E-mail',
        acc.changeEmailLabel,
        acc.changeEmailDesc,
        'email',
        'e-mail',
        'mail',
        'address',
        'adresse',
        'verify',
      ].join(' ').toLowerCase(),
      title: acc.sectionEmailTitle || 'E-mail',
    },
    {
      icon: 'vpn_key',
      id: 'password',
      keywords: [
        acc.sectionPasswordTitle || 'Password',
        acc.changePasswordTitle,
        acc.setPasswordTitle,
        acc.changePasswordDesc,
        'password',
        'passwort',
        'mot de passe',
        'security',
        'reset',
      ].join(' ').toLowerCase(),
      title: acc.sectionPasswordTitle || 'Password',
    },
    {
      icon: 'link',
      id: 'signin_methods',
      keywords: [
        acc.sectionSignInMethodsTitle || 'Sign-in Methods',
        acc.connectedMethodsTitle,
        acc.googleMethod,
        acc.emailPasswordMethod,
        'sign-in',
        'signin',
        'login',
        'google',
        'oauth',
        'link',
        'unlink',
        'connexion',
        'anmeldung',
      ].join(' ').toLowerCase(),
      title: acc.sectionSignInMethodsTitle || 'Sign-in Methods',
    },
  ]
  primary_sections.sort((arg0_a, arg1_b) => arg0_a.title.localeCompare(arg1_b.title, locale, { sensitivity: 'base' }))

  let dangerous_section: AccountSettingSectionMeta = {
    icon: 'warning',
    id: 'dangerous',
    keywords: [
      acc.sectionDangerousSettingsTitle || 'Dangerous Settings',
      acc.dangerZoneTitle,
      acc.deleteAccountToggle,
      'dangerous',
      'danger',
      'delete',
      'remove',
      'permanently',
      'supprimer',
      'löschen',
      'gefährlich',
    ].join(' ').toLowerCase(),
    title: acc.sectionDangerousSettingsTitle || 'Dangerous Settings',
  }

  let trimmed_search = settings_search.trim().toLowerCase()
  let search_tokens = trimmed_search.split(/\s+/).filter(Boolean)
  let is_searching = search_tokens.length > 0

  let matches_keywords = (arg0_haystack: string): boolean => {
    if (!is_searching)
      return false
    let lower_haystack = arg0_haystack.toLowerCase()
    for (let i = 0; i < search_tokens.length; i++) {
      if (!lower_haystack.includes(search_tokens[i]))
        return false
    }
    return true
  }

  let matches_search = (arg0_meta: AccountSettingSectionMeta): boolean => {
    if (!is_searching)
      return true
    return matches_keywords(arg0_meta.keywords)
  }

  let filtered_primary_sections = primary_sections.filter(matches_search)
  let show_dangerous_section = matches_search(dangerous_section)

  let is_section_expanded = (arg0_id: AccountSettingSectionId): boolean => {
    if (is_searching) {
      if (search_closed_override.query === trimmed_search && search_closed_override.closed[arg0_id])
        return false
      return true
    }
    return open_section === arg0_id
  }

  //Function body
  useEffect(() => {
    if (resend_cooldown <= 0)
      return
    let timer = setTimeout(() => {
      set_resend_cooldown((arg0_prev) => Math.max(0, arg0_prev - 1))
    }, 1000)
    return () => clearTimeout(timer)
  }, [resend_cooldown])

  let toggle_section = (arg0_id: AccountSettingSectionId) => {
    if (is_searching) {
      set_search_closed_override((arg0_prev) => {
        let base_closed = (arg0_prev.query === trimmed_search) ? arg0_prev.closed : {}
        return {
          closed: {
            ...base_closed,
            [arg0_id]: !base_closed[arg0_id],
          },
          query: trimmed_search,
        }
      })
      return
    }
    set_open_section((arg0_prev) => (arg0_prev === arg0_id ? null : arg0_id))
  }

  let handle_request_email_change = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_busy)
      return
    on_clear_feedback()
    let target = new_email.trim().toLowerCase()
    if (!target || !target.includes('@')) {
      on_set_error(acc.errors.invalidEmail)
      return
    }
    on_set_busy(true)
    try {
      let res = await requestEmailChangeAsync({
        ...(user.has_password ? { current_password: email_change_password } : {}),
        locale: locale,
        new_email: target,
      })
      if (!res.ok) {
        if (res.retry_after_seconds)
          set_resend_cooldown(res.retry_after_seconds)
        on_set_error(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      if (res.user)
        on_update_user(res.user)
      set_new_email('')
      set_email_change_password('')
      set_pending_code('')
      set_open_section('email')
      on_set_dev_preview(res.dev_preview || null)
      set_resend_cooldown(capabilities.verification_resend_cooldown_seconds)
      on_set_success(formatString(acc.changeEmailSent, res.pending_email || target))
    } finally {
      on_set_busy(false)
    }
  }

  let handle_verify_pending_email = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_busy || !user.pending_email)
      return
    on_clear_feedback()
    on_set_busy(true)
    try {
      let res = await verifyEmailAsync({
        code: pending_code.replace(/\s+/g, ''),
        email: user.pending_email,
        purpose: 'change_email',
      })
      if (!res.ok) {
        on_set_error(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      if (res.user)
        on_update_user(res.user)
      set_pending_code('')
      on_set_dev_preview(null)
      on_set_success(acc.emailChangedSuccess)
    } finally {
      on_set_busy(false)
    }
  }

  let handle_resend_pending_email = async () => {
    if (is_busy || resend_cooldown > 0 || !user.pending_email)
      return
    on_clear_feedback()
    on_set_busy(true)
    try {
      let res = await resendVerificationEmailAsync({
        locale: locale,
        purpose: 'change_email',
      })
      if (!res.ok) {
        if (res.retry_after_seconds)
          set_resend_cooldown(res.retry_after_seconds)
        on_set_error(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      if (res.dev_preview)
        on_set_dev_preview(res.dev_preview)
      set_resend_cooldown(capabilities.verification_resend_cooldown_seconds)
      on_set_success(acc.resendSuccess)
    } finally {
      on_set_busy(false)
    }
  }

  let handle_cancel_pending_email = async () => {
    if (is_busy)
      return
    on_clear_feedback()
    on_set_busy(true)
    try {
      let res = await cancelPendingEmailChangeAsync()
      if (res.ok && res.user)
        on_update_user(res.user)
      on_set_dev_preview(null)
      set_pending_code('')
    } finally {
      on_set_busy(false)
    }
  }

  let handle_link_google = () => {
    if (!capabilities.google_enabled || typeof window === 'undefined')
      return
    window.location.assign(buildGoogleStartUrl('link', locale))
  }

  let handle_unlink_google = async () => {
    if (is_busy)
      return
    on_clear_feedback()
    on_set_busy(true)
    try {
      let res = await unlinkGoogleAccountAsync()
      if (!res.ok) {
        on_set_error(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      if (res.user)
        on_update_user(res.user)
      on_set_success(acc.googleUnlinkedSuccess)
    } finally {
      on_set_busy(false)
    }
  }

  let handle_update_password = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_busy)
      return
    on_clear_feedback()
    if (new_password.length < capabilities.min_password_length) {
      on_set_error(formatString(acc.errors.invalidPasswordLength, capabilities.min_password_length))
      return
    }
    if (new_password !== confirm_new_password) {
      on_set_error(acc.errors.passwordMismatch)
      return
    }
    on_set_busy(true)
    try {
      let res = await changeAccountPasswordAsync({
        ...(user.has_password ? { current_password: current_password } : {}),
        new_password: new_password,
      })
      if (!res.ok) {
        on_set_error(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      if (res.user)
        on_update_user(res.user)
      set_current_password('')
      set_new_password('')
      set_confirm_new_password('')
      on_set_success(acc.changePasswordSuccess)
    } finally {
      on_set_busy(false)
    }
  }

  let handle_delete_account = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_busy)
      return
    on_clear_feedback()
    on_set_busy(true)
    try {
      let res = await deleteAccountAsync(
        user.has_password
          ? { current_password: delete_confirm_input }
          : { confirm_email: delete_confirm_input.trim().toLowerCase() }
      )
      if (!res.ok) {
        on_set_error(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      on_update_user(null)
      on_set_banner({ code: 'account_deleted', kind: 'info' })
    } finally {
      on_set_busy(false)
    }
  }

  let email_sub_highlighted = matches_keywords(`${acc.sectionEmailTitle || 'E-mail'} ${acc.changeEmailLabel} email e-mail mail address adresse verify`)
  let password_sub_highlighted = matches_keywords(`${acc.sectionPasswordTitle || 'Password'} ${acc.changePasswordTitle} ${acc.setPasswordTitle} password passwort mot de passe reset`)
  let google_sub_highlighted = matches_keywords(`${acc.googleMethod} google oauth link unlink`)
  let email_pw_sub_highlighted = matches_keywords(`${acc.emailPasswordMethod} email e-mail password passwort mot de passe`)
  let delete_sub_highlighted = matches_keywords(`${acc.dangerZoneTitle} ${acc.deleteAccountToggle} delete remove permanently supprimer löschen`)
  let yellow_highlight_style: React.CSSProperties = {
    backgroundColor: 'rgba(234, 179, 8, 0.14)',
    borderColor: 'rgba(234, 179, 8, 0.72)',
  }
  let warning_alert = ALERT_CONFIGS.WARNING
  let visible_sections = show_dangerous_section
    ? [...filtered_primary_sections, dangerous_section]
    : filtered_primary_sections
  let has_any_visible_section = visible_sections.length > 0

  //Return statement
  return (
    <div className="flex flex-col gap-2">
      {/* Settings Search Bar */}
      <div className="relative flex items-center">
        <Icon
          name="search"
          className="absolute left-2 text-muted-foreground pointer-events-none"
        />
        <Input
          id="dataview-account-settings-search"
          type="text"
          autoComplete="off"
          placeholder={acc.accountSettingsSearchPlaceholder || 'Search settings...'}
          value={settings_search}
          onChange={(arg0_e) => set_settings_search(arg0_e.target.value)}
          className="pl-7 pr-7"
        />
        {settings_search && (
          <button
            type="button"
            onClick={() => set_settings_search('')}
            className="absolute right-1 h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer"
            aria-label={acc.cancel}
          >
            <Icon name="close" className="text-xs" />
          </button>
        )}
      </div>

      {/* Account Settings Accordions (single-open normally; multi-open during search) */}
      {has_any_visible_section ? (
        <div
          id="dataview-account-settings-accordion"
          className="space-y-2"
        >
          {visible_sections.map((arg0_sec) => {
            let is_dangerous = arg0_sec.id === 'dangerous'
            let is_section_open = is_section_expanded(arg0_sec.id)
            let has_pending_badge = arg0_sec.id === 'email' && Boolean(user.pending_email)

            return (
              <div
                key={arg0_sec.id}
                data-account-section={arg0_sec.id}
                className={`min-w-0 border rounded-none transition-colors ${
                  is_dangerous
                    ? 'border-amber-500/30'
                    : 'border-border bg-background/60'
                }`}
              >
                <button
                  id={`dataview-account-section-toggle-${arg0_sec.id}`}
                  type="button"
                  aria-expanded={is_section_open}
                  data-alert-type={is_dangerous ? 'WARNING' : undefined}
                  onClick={() => toggle_section(arg0_sec.id)}
                  className={`w-full cursor-pointer font-bold text-[var(--body-font-size)] p-2 flex items-center justify-between gap-2 transition-colors select-none text-left ${
                    is_dangerous
                      ? `${warning_alert.bgColour} ${warning_alert.titleColour} hover:bg-amber-500/15`
                      : 'text-foreground hover:bg-muted/40'
                  }`}
                >
                  <span
                    data-alert-header={is_dangerous ? '' : undefined}
                    className="flex items-center gap-2 min-w-0"
                  >
                    <Icon
                      name="chevron_right"
                      className={`transition-transform duration-200 shrink-0 ${
                        is_dangerous ? warning_alert.iconColour : 'text-primary'
                      } ${is_section_open ? 'rotate-90' : ''}`}
                    />
                    <Icon
                      name={arg0_sec.icon}
                      className={`${is_dangerous ? warning_alert.iconColour : 'text-foreground'} shrink-0`}
                    />
                    <span className="truncate">{arg0_sec.title}</span>
                    {has_pending_badge && (
                      <span className="px-1 py-0.5 text-xs bg-primary text-primary-foreground leading-none shrink-0">
                        1
                      </span>
                    )}
                  </span>
                </button>

                {is_section_open && (
                  <div
                    className={`p-2.5 border-t text-[var(--body-font-size)] flex flex-col gap-2.5 ${
                      is_dangerous ? 'bg-background/60 border-amber-500/30' : 'border-border/40'
                    }`}
                  >
                    {arg0_sec.id === 'email' && (
                      <>
                        {user.pending_email && (
                          <div className="p-2 border border-primary/50 bg-primary/10 space-y-2">
                            <div className="text-xs font-semibold text-foreground">
                              {formatString(acc.pendingEmailBanner, user.pending_email)}
                            </div>
                            <form onSubmit={(arg0_e) => void handle_verify_pending_email(arg0_e)} className="flex items-center gap-1.5">
                              <Input
                                id="dataview-pending-email-code"
                                type="text"
                                inputMode="numeric"
                                required
                                maxLength={capabilities.verification_code_length}
                                placeholder={acc.pendingEmailVerifyPlaceholder}
                                value={pending_code}
                                onChange={(arg0_e) => set_pending_code(arg0_e.target.value.replace(/[^0-9]/g, ''))}
                                style={{ letterSpacing: '0.2em' }}
                                className="flex-1 min-w-0 text-center font-bold"
                              />
                              <Button
                                id="dataview-pending-email-verify"
                                type="submit"
                                size="sm"
                                disabled={is_busy || pending_code.length < capabilities.verification_code_length}
                              >
                                {acc.verifyButton}
                              </Button>
                            </form>
                            <div className="flex items-center justify-between gap-2">
                              <button
                                type="button"
                                disabled={is_busy || resend_cooldown > 0}
                                onClick={() => void handle_resend_pending_email()}
                                className="text-xs text-primary hover:underline disabled:opacity-50 cursor-pointer"
                              >
                                {resend_cooldown > 0
                                  ? formatString(acc.resendCooldown, resend_cooldown)
                                  : acc.resendButton}
                              </button>
                              <button
                                type="button"
                                disabled={is_busy}
                                onClick={() => void handle_cancel_pending_email()}
                                className="text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                              >
                                {acc.cancelEmailChange}
                              </button>
                            </div>
                          </div>
                        )}

                        <form
                          data-setting-highlighted={email_sub_highlighted ? 'true' : 'false'}
                          style={email_sub_highlighted ? yellow_highlight_style : undefined}
                          onSubmit={(arg0_e) => void handle_request_email_change(arg0_e)}
                          className={`space-y-1.5 ${
                            email_sub_highlighted ? 'p-2 border' : ''
                          }`}
                        >
                          <p className="text-xs text-muted-foreground m-0 leading-snug">
                            {renderHighlightedText(acc.changeEmailDesc, search_tokens)}
                          </p>
                          <Input
                            id="dataview-new-email"
                            name="dataview_new_email"
                            type="email"
                            autoComplete="off"
                            required
                            placeholder={acc.changeEmailPlaceholder}
                            value={new_email}
                            onChange={(arg0_e) => set_new_email(arg0_e.target.value)}
                          />
                          {user.has_password && (
                            <Input
                              id="dataview-new-email-password"
                              name="dataview_email_change_pw"
                              type="password"
                              autoComplete="current-password"
                              required
                              placeholder={acc.changeEmailCurrentPasswordPlaceholder}
                              value={email_change_password}
                              onChange={(arg0_e) => set_email_change_password(arg0_e.target.value)}
                            />
                          )}
                          <Button
                            id="dataview-change-email-submit"
                            type="submit"
                            size="sm"
                            variant="outline"
                            data-keep-border="true"
                            disabled={is_busy || !new_email.trim()}
                          >
                            <Icon name="mail" className="text-current shrink-0" />
                            <span>{acc.changeEmailButton}</span>
                          </Button>
                        </form>
                      </>
                    )}

                    {arg0_sec.id === 'password' && (
                      <form
                        data-setting-highlighted={password_sub_highlighted ? 'true' : 'false'}
                        style={password_sub_highlighted ? yellow_highlight_style : undefined}
                        onSubmit={(arg0_e) => void handle_update_password(arg0_e)}
                        className={`space-y-2 ${
                          password_sub_highlighted ? 'p-2 border' : ''
                        }`}
                      >
                        <p className="text-xs text-muted-foreground m-0 leading-snug">
                          {renderHighlightedText(
                            user.has_password ? acc.changePasswordDesc : acc.setPasswordDesc,
                            search_tokens
                          )}
                        </p>

                        {user.has_password && (
                          <div className="space-y-1">
                            <Label htmlFor="dataview-sec-current-pw">{acc.currentPasswordLabel}</Label>
                            <Input
                              id="dataview-sec-current-pw"
                              type="password"
                              required
                              autoComplete="current-password"
                              value={current_password}
                              onChange={(arg0_e) => set_current_password(arg0_e.target.value)}
                            />
                          </div>
                        )}

                        <div className="space-y-1">
                          <Label htmlFor="dataview-sec-new-pw">{acc.newPasswordLabel}</Label>
                          <Input
                            id="dataview-sec-new-pw"
                            type="password"
                            required
                            minLength={capabilities.min_password_length}
                            maxLength={capabilities.max_password_length}
                            autoComplete="new-password"
                            placeholder={formatString(acc.newPasswordPlaceholder, capabilities.min_password_length)}
                            value={new_password}
                            onChange={(arg0_e) => set_new_password(arg0_e.target.value)}
                          />
                        </div>

                        <div className="space-y-1">
                          <Label htmlFor="dataview-sec-confirm-pw">{acc.confirmPasswordLabel}</Label>
                          <Input
                            id="dataview-sec-confirm-pw"
                            type="password"
                            required
                            minLength={capabilities.min_password_length}
                            maxLength={capabilities.max_password_length}
                            autoComplete="new-password"
                            placeholder={acc.confirmPasswordPlaceholder}
                            value={confirm_new_password}
                            onChange={(arg0_e) => set_confirm_new_password(arg0_e.target.value)}
                          />
                        </div>

                        <Button
                          id="dataview-sec-password-submit"
                          type="submit"
                          size="sm"
                          disabled={is_busy}
                        >
                          <Icon name="vpn_key" className="text-current shrink-0" />
                          <span>{user.has_password ? acc.changePasswordButton : acc.setPasswordButton}</span>
                        </Button>
                      </form>
                    )}

                    {arg0_sec.id === 'signin_methods' && (
                      <div className="space-y-2">
                        {/* Google Provider Row */}
                        <div
                          data-setting-highlighted={google_sub_highlighted ? 'true' : 'false'}
                          style={google_sub_highlighted ? yellow_highlight_style : undefined}
                          className={`p-2 border flex items-center justify-between gap-2 ${
                            google_sub_highlighted ? '' : 'bg-card border-border'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <GoogleEmblem />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-foreground">
                                {renderHighlightedText(acc.googleMethod, search_tokens)}
                              </div>
                              <div className="text-xs text-muted-foreground truncate">
                                {user.google_linked
                                  ? formatString(acc.googleConnectedAs, user.google_email || user.email)
                                  : acc.googleNotConnected}
                              </div>
                            </div>
                          </div>
                          {user.google_linked ? (
                            <Button
                              id="dataview-google-unlink-btn"
                              type="button"
                              size="sm"
                              variant="outline"
                              data-keep-border="true"
                              disabled={is_busy || !user.has_password}
                              onClick={() => void handle_unlink_google()}
                              title={user.has_password ? acc.unlinkGoogleButton : acc.errors.passwordRequiredToUnlink}
                              className="shrink-0"
                            >
                              <Icon name="link_off" className="text-current shrink-0" />
                              <span>{acc.unlinkGoogleButton}</span>
                            </Button>
                          ) : (
                            <Button
                              id="dataview-google-link-btn"
                              type="button"
                              size="sm"
                              variant="outline"
                              data-keep-border="true"
                              disabled={is_busy || !capabilities.google_enabled}
                              onClick={handle_link_google}
                              title={capabilities.google_enabled ? acc.linkGoogleButton : acc.googleNotConfiguredHint}
                              className="shrink-0"
                            >
                              <Icon name="link" className="text-current shrink-0" />
                              <span>{acc.linkGoogleButton}</span>
                            </Button>
                          )}
                        </div>

                        {/* E-mail & Password Row */}
                        <div
                          data-setting-highlighted={email_pw_sub_highlighted ? 'true' : 'false'}
                          style={email_pw_sub_highlighted ? yellow_highlight_style : undefined}
                          className={`p-2 border flex items-center justify-between gap-2 ${
                            email_pw_sub_highlighted ? '' : 'bg-card border-border'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Icon name="vpn_key" className="text-foreground shrink-0" />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-foreground">
                                {renderHighlightedText(acc.emailPasswordMethod, search_tokens)}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                {user.has_password ? acc.passwordEnabled : acc.noPasswordSet}
                              </div>
                            </div>
                          </div>
                          {user.has_password ? (
                            <span
                              style={{
                                backgroundColor: 'rgba(60, 150, 60, 0.15)',
                                borderColor: 'rgba(60, 150, 60, 0.45)',
                                color: 'var(--toggled-on-colour)',
                              }}
                              className="px-1.5 py-0.5 text-xs border font-semibold leading-none shrink-0"
                            >
                              {acc.passwordEnabled}
                            </span>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-keep-border="true"
                              onClick={() => {
                                set_open_section('password')
                                setTimeout(() => {
                                  let pw_el = document.getElementById('dataview-sec-new-pw')
                                  if (pw_el)
                                    pw_el.focus()
                                }, 0)
                              }}
                              className="shrink-0"
                            >
                              {acc.setPasswordButton}
                            </Button>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Warning-Styled Accordion Section: Dangerous Settings (destructive actions inside remain red) */}
                    {arg0_sec.id === 'dangerous' && (
                      <div
                        data-setting-highlighted={delete_sub_highlighted ? 'true' : 'false'}
                        style={delete_sub_highlighted ? yellow_highlight_style : undefined}
                        className={`p-2 border space-y-2 ${
                          delete_sub_highlighted ? '' : 'border-primary/50 bg-primary/10'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-primary">
                            {renderHighlightedText(acc.dangerZoneTitle, search_tokens)}
                          </span>
                          {!delete_form_open && (
                            <Button
                              id="dataview-delete-account-open"
                              type="button"
                              size="sm"
                              variant="outline"
                              data-keep-border="true"
                              onClick={() => {
                                set_delete_form_open(true)
                                set_delete_confirm_input('')
                                on_clear_feedback()
                              }}
                              className="border-primary/60 text-primary hover:bg-primary hover:text-primary-foreground shrink-0"
                            >
                              <Icon name="delete" className="text-current shrink-0" />
                              <span>{acc.deleteAccountToggle}</span>
                            </Button>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground m-0 leading-snug">
                          {renderHighlightedText(acc.dangerZoneDesc, search_tokens)}
                        </p>

                        {delete_form_open && (
                          <form
                            onSubmit={(arg0_e) => void handle_delete_account(arg0_e)}
                            className="pt-2 border-t border-primary/40 space-y-2"
                          >
                            <Label htmlFor="dataview-delete-confirm-input">
                              {user.has_password
                                ? acc.confirmDeletePasswordLabel
                                : formatString(acc.confirmDeleteEmailLabel, user.email)}
                            </Label>
                            <Input
                              id="dataview-delete-confirm-input"
                              type={user.has_password ? 'password' : 'email'}
                              autoComplete="off"
                              required
                              placeholder={user.has_password ? acc.passwordPlaceholder : user.email}
                              value={delete_confirm_input}
                              onChange={(arg0_e) => set_delete_confirm_input(arg0_e.target.value)}
                            />
                            <div className="flex items-center gap-2">
                              <Button
                                id="dataview-delete-account-confirm"
                                type="submit"
                                size="sm"
                                variant="destructive"
                                disabled={is_busy || !delete_confirm_input.trim()}
                                className="flex-1"
                              >
                                <Icon name="delete" className="text-current shrink-0" />
                                <span>{acc.confirmDeleteButton}</span>
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                data-keep-border="true"
                                disabled={is_busy}
                                onClick={() => {
                                  set_delete_form_open(false)
                                  set_delete_confirm_input('')
                                }}
                              >
                                {acc.cancel}
                              </Button>
                            </div>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="p-3 text-center text-xs text-muted-foreground border border-dashed border-border">
          {acc.noMatchingSettings || 'No matching settings.'}
        </div>
      )}
    </div>
  )
}
