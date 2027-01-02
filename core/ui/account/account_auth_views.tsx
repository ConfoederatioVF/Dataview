/**
 * Unauthenticated account registration, sign-in, e-mail verification, and password
 * recovery views inside the Dataview Account modal.
 *
 * Supports both Google OAuth 2.0 and manual e-mail/password registration verified via
 * 6-digit code or clickable verification link.
 *
 * @module core/ui/account/account_auth_views
 */

import React, { useEffect, useState } from 'react'
import {
  buildGoogleStartUrl,
  forgotPasswordAsync,
  loginWithEmailAsync,
  registerWithEmailAsync,
  resendVerificationEmailAsync,
  resetPasswordAsync,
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
import { resolveAuthMessage } from './account_messages'

export type AuthViewMode = 'forgot' | 'register' | 'reset' | 'signin' | 'verify'

export interface AccountAuthViewsProps {
  capabilities: AuthCapabilities
  onAuthenticated: (arg0_user: AuthUser, arg1_banner?: AuthBannerState | null) => void
  onClearPendingResetToken: () => void
  onModeChange?: (arg0_mode: AuthViewMode) => void
  onSetBanner: (arg0_banner: AuthBannerState | null) => void
  pendingResetToken: string | null
}


/**
 * Renders the crisp 4-colour Google "G" emblem for the Google sign-in button.
 *
 * @returns {React.ReactElement}
 */
export function GoogleEmblem (): React.ReactElement {
  //Return statement
  return (
    <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  )
}


/**
 * Renders the Register / Sign In / Verify E-mail / Reset Password workflow.
 *
 * @param {AccountAuthViewsProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AccountAuthViews: React.FC<AccountAuthViewsProps> = function (arg0_props) {
  //Convert from parameters
  let capabilities = arg0_props.capabilities
  let on_authenticated = arg0_props.onAuthenticated
  let on_clear_pending_reset_token = arg0_props.onClearPendingResetToken
  let on_mode_change = arg0_props.onModeChange
  let on_set_banner = arg0_props.onSetBanner
  let pending_reset_token = arg0_props.pendingResetToken

  //Declare local instance variables
  let { formatString, locale, t } = useLocalisation()
  let [code, set_code] = useState<string>('')
  let [confirm_password, set_confirm_password] = useState<string>('')
  let [dev_preview, set_dev_preview] = useState<AuthDevPreview | null>(null)
  let [display_name, set_display_name] = useState<string>('')
  let [email, set_email] = useState<string>('')
  let [error_msg, set_error_msg] = useState<string>('')
  let [info_msg, set_info_msg] = useState<string>('')
  let [is_submitting, set_is_submitting] = useState<boolean>(false)
  let [mode, set_mode] = useState<AuthViewMode>(() => (pending_reset_token ? 'reset' : 'register'))
  let active_mode: AuthViewMode = pending_reset_token ? 'reset' : mode
  let [password, set_password] = useState<string>('')
  let [resend_cooldown, set_resend_cooldown] = useState<number>(0)
  let [show_password, set_show_password] = useState<boolean>(false)

  let acc = t.account!

  //Function body
  useEffect(() => {
    if (on_mode_change)
      on_mode_change(active_mode)
  }, [active_mode, on_mode_change])

  useEffect(() => {
    if (resend_cooldown <= 0)
      return
    let timer = setTimeout(() => {
      set_resend_cooldown((arg0_prev) => Math.max(0, arg0_prev - 1))
    }, 1000)
    return () => clearTimeout(timer)
  }, [resend_cooldown])

  let switch_mode = (arg0_next: AuthViewMode) => {
    set_mode(arg0_next)
    set_error_msg('')
    set_info_msg('')
    if (arg0_next !== 'verify' && arg0_next !== 'reset')
      set_dev_preview(null)
    if (arg0_next !== 'reset' && pending_reset_token)
      on_clear_pending_reset_token()
  }

  let handle_google_continue = () => {
    if (!capabilities.google_enabled || typeof window === 'undefined')
      return
    window.location.assign(buildGoogleStartUrl('login', locale))
  }

  let handle_register_submit = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_submitting)
      return

    set_error_msg('')
    set_info_msg('')
    on_set_banner(null)

    let trimmed_email = email.trim().toLowerCase()
    if (!trimmed_email || !trimmed_email.includes('@')) {
      set_error_msg(acc.errors.invalidEmail)
      return
    }
    if (password.length < capabilities.min_password_length) {
      set_error_msg(formatString(acc.errors.invalidPasswordLength, capabilities.min_password_length))
      return
    }
    if (password !== confirm_password) {
      set_error_msg(acc.errors.passwordMismatch)
      return
    }

    set_is_submitting(true)
    try {
      let res = await registerWithEmailAsync({
        display_name: display_name.trim(),
        email: trimmed_email,
        locale: locale,
        password: password,
      })
      if (!res.ok) {
        if (res.code === 'RESEND_COOLDOWN') {
          set_email(trimmed_email)
          set_resend_cooldown(res.retry_after_seconds || capabilities.verification_resend_cooldown_seconds)
          set_mode('verify')
          set_info_msg(res.error || '')
          return
        }
        set_error_msg(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      set_email(res.email || trimmed_email)
      set_code('')
      set_dev_preview(res.dev_preview || null)
      set_resend_cooldown(capabilities.verification_resend_cooldown_seconds)
      set_mode('verify')
    } finally {
      set_is_submitting(false)
    }
  }

  let handle_signin_submit = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_submitting)
      return

    set_error_msg('')
    set_info_msg('')
    on_set_banner(null)

    let trimmed_email = email.trim().toLowerCase()
    if (!trimmed_email || !password) {
      set_error_msg(acc.errors.invalidCredentials)
      return
    }

    set_is_submitting(true)
    try {
      let res = await loginWithEmailAsync({
        email: trimmed_email,
        password: password,
      })
      if (!res.ok) {
        if (res.code === 'EMAIL_NOT_VERIFIED') {
          let target_email = res.email || trimmed_email
          set_email(target_email)
          set_code('')
          set_mode('verify')
          set_info_msg(formatString(acc.emailNotVerifiedNotice, target_email))
          return
        }
        set_error_msg(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      if (res.user)
        on_authenticated(res.user, null)
    } finally {
      set_is_submitting(false)
    }
  }

  let handle_verify_submit = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_submitting)
      return

    set_error_msg('')
    set_info_msg('')
    on_set_banner(null)

    let cleaned_code = code.replace(/\s+/g, '')
    if (!cleaned_code) {
      set_error_msg(acc.errors.invalidVerificationCode)
      return
    }

    set_is_submitting(true)
    try {
      let res = await verifyEmailAsync({
        code: cleaned_code,
        email: email.trim().toLowerCase(),
        purpose: 'verify_email',
      })
      if (!res.ok) {
        set_error_msg(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      if (res.user)
        on_authenticated(res.user, { code: 'email_verified', kind: 'success' })
    } finally {
      set_is_submitting(false)
    }
  }

  let handle_resend_verification = async () => {
    if (is_submitting || resend_cooldown > 0)
      return
    set_error_msg('')
    set_info_msg('')
    set_is_submitting(true)
    try {
      let res = await resendVerificationEmailAsync({
        email: email.trim().toLowerCase(),
        locale: locale,
        purpose: 'verify_email',
      })
      if (!res.ok) {
        if (res.retry_after_seconds)
          set_resend_cooldown(res.retry_after_seconds)
        set_error_msg(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      if (res.dev_preview)
        set_dev_preview(res.dev_preview)
      set_resend_cooldown(capabilities.verification_resend_cooldown_seconds)
      set_info_msg(acc.resendSuccess)
    } finally {
      set_is_submitting(false)
    }
  }

  let handle_forgot_submit = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_submitting)
      return

    set_error_msg('')
    set_info_msg('')
    let trimmed_email = email.trim().toLowerCase()
    if (!trimmed_email || !trimmed_email.includes('@')) {
      set_error_msg(acc.errors.invalidEmail)
      return
    }

    set_is_submitting(true)
    try {
      let res = await forgotPasswordAsync({
        email: trimmed_email,
        locale: locale,
      })
      if (!res.ok) {
        set_error_msg(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      set_email(trimmed_email)
      set_code('')
      set_password('')
      set_confirm_password('')
      set_dev_preview(res.dev_preview || null)
      set_info_msg(formatString(acc.forgotPasswordSent, trimmed_email))
      set_mode('reset')
    } finally {
      set_is_submitting(false)
    }
  }

  let handle_reset_submit = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_submitting)
      return

    set_error_msg('')
    set_info_msg('')
    if (password.length < capabilities.min_password_length) {
      set_error_msg(formatString(acc.errors.invalidPasswordLength, capabilities.min_password_length))
      return
    }
    if (password !== confirm_password) {
      set_error_msg(acc.errors.passwordMismatch)
      return
    }

    set_is_submitting(true)
    try {
      let res = await resetPasswordAsync(
        pending_reset_token
          ? { new_password: password, token: pending_reset_token }
          : { code: code.replace(/\s+/g, ''), email: email.trim().toLowerCase(), new_password: password }
      )
      if (!res.ok) {
        set_error_msg(resolveAuthMessage(res.code || '', t, formatString, capabilities, res.error))
        return
      }
      on_clear_pending_reset_token()
      if (res.user)
        on_authenticated(res.user, { code: 'password_reset', kind: 'success' })
    } finally {
      set_is_submitting(false)
    }
  }

  //Return statement
  return (
    <div className="flex flex-col gap-3">
      {/* Register / Sign in Segmented Switcher */}
      {(active_mode === 'register' || active_mode === 'signin') && (
        <div
          role="tablist"
          aria-label={acc.authTitle}
          className="grid grid-cols-2 gap-0.5 bg-background/80 border border-border p-0.5 rounded-none"
        >
          <button
            id="dataview-account-tab-register"
            type="button"
            role="tab"
            aria-selected={active_mode === 'register'}
            onClick={() => switch_mode('register')}
            className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              active_mode === 'register'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
            }`}
          >
            <Icon name="person" className="text-current shrink-0" />
            <span>{acc.registerTab}</span>
          </button>
          <button
            id="dataview-account-tab-signin"
            type="button"
            role="tab"
            aria-selected={active_mode === 'signin'}
            onClick={() => switch_mode('signin')}
            className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              active_mode === 'signin'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
            }`}
          >
            <Icon name="vpn_key" className="text-current shrink-0" />
            <span>{acc.signInTab}</span>
          </button>
        </div>
      )}

      {/* Inline Error / Info Alerts */}
      {error_msg && (
        <div className="flex items-start gap-2 p-2 border border-primary/60 bg-primary/15 text-xs text-foreground leading-snug">
          <Icon name="error" className="text-primary shrink-0 mt-0.5" />
          <span className="select-text">{error_msg}</span>
        </div>
      )}

      {info_msg && (
        <div className="flex items-start gap-2 p-2 border border-border bg-muted/50 text-xs text-foreground leading-snug">
          <Icon name="info" className="text-foreground/80 shrink-0 mt-0.5" />
          <span className="select-text">{info_msg}</span>
        </div>
      )}

      {/* Local Development E-mail Preview Box (loopback dev fallback only) */}
      {dev_preview && (dev_preview.code || dev_preview.link) && (
        <div
          id="dataview-account-dev-preview"
          style={{
            backgroundColor: 'rgba(60, 150, 60, 0.12)',
            borderColor: 'rgba(60, 150, 60, 0.55)',
          }}
          className="p-2.5 border text-xs text-foreground space-y-1.5"
        >
          <div style={{ color: 'var(--toggled-on-colour)' }} className="font-bold flex items-center gap-1.5">
            <Icon name="mail" className="text-current shrink-0" />
            <span>{acc.devPreviewTitle}</span>
          </div>
          {dev_preview.code && (
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">{acc.devPreviewCodeLabel}</span>
              <code className="px-1.5 py-0.5 bg-background border border-border font-bold select-all">
                {dev_preview.code}
              </code>
            </div>
          )}
          {dev_preview.link && (
            <div>
              <a
                href={dev_preview.link}
                className="text-primary hover:underline inline-flex items-center gap-1"
              >
                <Icon name="open_in_new" className="text-xs" />
                <span>{acc.devPreviewLinkLabel}</span>
              </a>
            </div>
          )}
        </div>
      )}

      {/* Google OAuth Button + Divider (Register & Sign In views) */}
      {(active_mode === 'register' || active_mode === 'signin') && (
        <>
          <div className="space-y-1">
            <Button
              id="dataview-account-google-btn"
              type="button"
              variant="outline"
              disabled={!capabilities.google_enabled || is_submitting}
              onClick={handle_google_continue}
              data-keep-border="true"
              className="w-full h-[var(--ui-control-height-lg)] justify-center gap-2 bg-background hover:bg-muted border-border"
              title={capabilities.google_enabled ? acc.continueWithGoogle : acc.googleNotConfiguredHint}
            >
              <GoogleEmblem />
              <span>{acc.continueWithGoogle}</span>
            </Button>
            {!capabilities.google_enabled && (
              <p className="text-xs text-muted-foreground leading-snug m-0">
                {acc.googleNotConfiguredHint}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <div className="flex-1 h-px bg-border" />
            <span>{acc.orContinueWithEmail}</span>
            <div className="flex-1 h-px bg-border" />
          </div>
        </>
      )}

      {/* View 1: Manual E-mail Registration */}
      {active_mode === 'register' && (
        <form onSubmit={(arg0_e) => void handle_register_submit(arg0_e)} className="flex flex-col gap-2.5">
          <div className="space-y-1">
            <Label htmlFor="dataview-reg-name">{acc.displayNameLabel}</Label>
            <Input
              id="dataview-reg-name"
              type="text"
              autoComplete="name"
              maxLength={capabilities.max_display_name_length}
              placeholder={acc.displayNamePlaceholder}
              value={display_name}
              onChange={(arg0_e) => set_display_name(arg0_e.target.value)}
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="dataview-reg-email">{acc.emailLabel}</Label>
            <Input
              id="dataview-reg-email"
              type="email"
              required
              autoComplete="email"
              placeholder={acc.emailPlaceholder}
              value={email}
              onChange={(arg0_e) => set_email(arg0_e.target.value)}
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="dataview-reg-password">{acc.passwordLabel}</Label>
            <div className="relative flex items-center">
              <Input
                id="dataview-reg-password"
                type={show_password ? 'text' : 'password'}
                required
                minLength={capabilities.min_password_length}
                maxLength={capabilities.max_password_length}
                autoComplete="new-password"
                placeholder={formatString(acc.newPasswordPlaceholder, capabilities.min_password_length)}
                value={password}
                onChange={(arg0_e) => set_password(arg0_e.target.value)}
                className="pr-8"
              />
              <button
                type="button"
                onClick={() => set_show_password((arg0_v) => !arg0_v)}
                className="absolute right-1 h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer"
                aria-label={show_password ? 'Hide password' : 'Show password'}
              >
                <Icon name={show_password ? 'visibility_off' : 'visibility'} className="text-current" />
              </button>
            </div>
            <p className="text-xs text-muted-foreground m-0">
              {formatString(acc.passwordHint, capabilities.min_password_length)}
            </p>
          </div>

          <div className="space-y-1">
            <Label htmlFor="dataview-reg-confirm">{acc.confirmPasswordLabel}</Label>
            <Input
              id="dataview-reg-confirm"
              type={show_password ? 'text' : 'password'}
              required
              minLength={capabilities.min_password_length}
              maxLength={capabilities.max_password_length}
              autoComplete="new-password"
              placeholder={acc.confirmPasswordPlaceholder}
              value={confirm_password}
              onChange={(arg0_e) => set_confirm_password(arg0_e.target.value)}
            />
          </div>

          <Button
            id="dataview-reg-submit"
            type="submit"
            disabled={is_submitting}
            className="w-full mt-1"
          >
            <Icon name="mail" className="text-current shrink-0" />
            <span>{acc.createAccountButton}</span>
          </Button>
        </form>
      )}

      {/* View 2: Sign In */}
      {active_mode === 'signin' && (
        <form onSubmit={(arg0_e) => void handle_signin_submit(arg0_e)} className="flex flex-col gap-2.5">
          <div className="space-y-1">
            <Label htmlFor="dataview-login-email">{acc.emailLabel}</Label>
            <Input
              id="dataview-login-email"
              type="email"
              required
              autoComplete="email"
              placeholder={acc.emailPlaceholder}
              value={email}
              onChange={(arg0_e) => set_email(arg0_e.target.value)}
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="dataview-login-password">{acc.passwordLabel}</Label>
              <button
                type="button"
                onClick={() => switch_mode('forgot')}
                className="text-xs text-primary hover:underline cursor-pointer"
              >
                {acc.forgotPasswordLink}
              </button>
            </div>
            <div className="relative flex items-center">
              <Input
                id="dataview-login-password"
                type={show_password ? 'text' : 'password'}
                required
                autoComplete="current-password"
                placeholder={acc.passwordPlaceholder}
                value={password}
                onChange={(arg0_e) => set_password(arg0_e.target.value)}
                className="pr-8"
              />
              <button
                type="button"
                onClick={() => set_show_password((arg0_v) => !arg0_v)}
                className="absolute right-1 h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer"
                aria-label={show_password ? 'Hide password' : 'Show password'}
              >
                <Icon name={show_password ? 'visibility_off' : 'visibility'} className="text-current" />
              </button>
            </div>
          </div>

          <Button
            id="dataview-login-submit"
            type="submit"
            disabled={is_submitting}
            className="w-full mt-1"
          >
            <Icon name="account_circle" className="text-current shrink-0" />
            <span>{acc.signInButton}</span>
          </Button>
        </form>
      )}

      {/* View 3: Verify E-mail (6-digit Code or Link) */}
      {active_mode === 'verify' && (
        <form onSubmit={(arg0_e) => void handle_verify_submit(arg0_e)} className="flex flex-col gap-2.5">
          <p className="m-0 text-xs text-muted-foreground leading-snug">
            {formatString(acc.verifyDesc, email)}
          </p>

          <div className="space-y-1">
            <Label htmlFor="dataview-verify-code">{acc.codeLabel}</Label>
            <Input
              id="dataview-verify-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              maxLength={capabilities.verification_code_length}
              placeholder={acc.codePlaceholder}
              value={code}
              onChange={(arg0_e) => set_code(arg0_e.target.value.replace(/[^0-9]/g, ''))}
              style={{ letterSpacing: '0.25em' }}
              className="text-center font-bold"
            />
          </div>

          <div className="flex items-center gap-2 mt-1">
            <Button
              id="dataview-verify-submit"
              type="submit"
              disabled={is_submitting || code.length < capabilities.verification_code_length}
              className="flex-1"
            >
              <Icon name="check_circle" className="text-current shrink-0" />
              <span>{acc.verifyButton}</span>
            </Button>
            <Button
              id="dataview-verify-resend"
              type="button"
              variant="outline"
              data-keep-border="true"
              disabled={is_submitting || resend_cooldown > 0}
              onClick={() => void handle_resend_verification()}
              className="shrink-0"
            >
              {resend_cooldown > 0
                ? formatString(acc.resendCooldown, resend_cooldown)
                : acc.resendButton}
            </Button>
          </div>

          <button
            type="button"
            onClick={() => switch_mode('signin')}
            className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1 self-start cursor-pointer mt-1"
          >
            <Icon name="arrow_back" className="text-xs" />
            <span>{acc.backToSignIn}</span>
          </button>
        </form>
      )}

      {/* View 4: Forgot Password Request */}
      {active_mode === 'forgot' && (
        <form onSubmit={(arg0_e) => void handle_forgot_submit(arg0_e)} className="flex flex-col gap-2.5">
          <div className="space-y-1">
            <h3 className="m-0 font-bold text-foreground">{acc.forgotPasswordTitle}</h3>
            <p className="m-0 text-xs text-muted-foreground leading-snug">
              {acc.forgotPasswordDesc}
            </p>
          </div>

          <div className="space-y-1">
            <Label htmlFor="dataview-forgot-email">{acc.emailLabel}</Label>
            <Input
              id="dataview-forgot-email"
              type="email"
              required
              autoComplete="email"
              placeholder={acc.emailPlaceholder}
              value={email}
              onChange={(arg0_e) => set_email(arg0_e.target.value)}
            />
          </div>

          <Button
            id="dataview-forgot-submit"
            type="submit"
            disabled={is_submitting}
            className="w-full mt-1"
          >
            <Icon name="mail" className="text-current shrink-0" />
            <span>{acc.sendResetButton}</span>
          </Button>

          <button
            type="button"
            onClick={() => switch_mode('signin')}
            className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1 self-start cursor-pointer mt-1"
          >
            <Icon name="arrow_back" className="text-xs" />
            <span>{acc.backToSignIn}</span>
          </button>
        </form>
      )}

      {/* View 5: Complete Password Reset (Code or Token Link) */}
      {active_mode === 'reset' && (
        <form onSubmit={(arg0_e) => void handle_reset_submit(arg0_e)} className="flex flex-col gap-2.5">
          <h3 className="m-0 font-bold text-foreground">{acc.forgotPasswordTitle}</h3>

          {!pending_reset_token && (
            <>
              <div className="space-y-1">
                <Label htmlFor="dataview-reset-email">{acc.emailLabel}</Label>
                <Input
                  id="dataview-reset-email"
                  type="email"
                  required
                  value={email}
                  onChange={(arg0_e) => set_email(arg0_e.target.value)}
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="dataview-reset-code">{acc.codeLabel}</Label>
                <Input
                  id="dataview-reset-code"
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={capabilities.verification_code_length}
                  placeholder={acc.codePlaceholder}
                  value={code}
                  onChange={(arg0_e) => set_code(arg0_e.target.value.replace(/[^0-9]/g, ''))}
                  style={{ letterSpacing: '0.25em' }}
                  className="text-center font-bold"
                />
              </div>
            </>
          )}

          <div className="space-y-1">
            <Label htmlFor="dataview-reset-password">{acc.newPasswordLabel}</Label>
            <Input
              id="dataview-reset-password"
              type={show_password ? 'text' : 'password'}
              required
              minLength={capabilities.min_password_length}
              maxLength={capabilities.max_password_length}
              autoComplete="new-password"
              placeholder={formatString(acc.newPasswordPlaceholder, capabilities.min_password_length)}
              value={password}
              onChange={(arg0_e) => set_password(arg0_e.target.value)}
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="dataview-reset-confirm">{acc.confirmPasswordLabel}</Label>
            <Input
              id="dataview-reset-confirm"
              type={show_password ? 'text' : 'password'}
              required
              minLength={capabilities.min_password_length}
              maxLength={capabilities.max_password_length}
              autoComplete="new-password"
              placeholder={acc.confirmPasswordPlaceholder}
              value={confirm_password}
              onChange={(arg0_e) => set_confirm_password(arg0_e.target.value)}
            />
          </div>

          <Button
            id="dataview-reset-submit"
            type="submit"
            disabled={is_submitting}
            className="w-full mt-1"
          >
            <Icon name="vpn_key" className="text-current shrink-0" />
            <span>{acc.resetPasswordSubmitCode}</span>
          </Button>

          <button
            type="button"
            onClick={() => switch_mode('signin')}
            className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1 self-start cursor-pointer mt-1"
          >
            <Icon name="arrow_back" className="text-xs" />
            <span>{acc.backToSignIn}</span>
          </button>
        </form>
      )}
    </div>
  )
}
