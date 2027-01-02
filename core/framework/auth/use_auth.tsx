/**
 * React authentication context, session hydrator, and callback URL interceptor
 * (`?auth_verify=`, `?auth_reset=`, `?auth_notice=`, `?auth_error=`) for Dataview.
 *
 * @module core/framework/auth/use_auth
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { getDefaultMaxConcurrentRasters } from '../config/permissions.ts'
import {
  fetchAuthSessionAsync,
  logoutAccountAsync,
  verifyEmailAsync,
} from './auth_client.ts'
import type {
  AuthBannerState,
  AuthCapabilities,
  AuthUser,
} from './auth_types.ts'

export interface AuthContextValue {
  accountModalOpen: boolean
  adminDashboardOpen: boolean
  banner: AuthBannerState | null
  capabilities: AuthCapabilities
  clearBanner: () => void
  clearPendingResetToken: () => void
  closeAccountModal: () => void
  closeAdminDashboard: () => void
  effectiveAllowedLayers: string[]
  effectiveMaxConcurrentRasters: number | null
  guestAllowedLayers: string[]
  guestMaxConcurrentRasters: number | null
  guestRoleName: string
  isAuthenticated: boolean
  isLoadingSession: boolean
  logoutAsync: () => Promise<void>
  openAccountModal: () => void
  openAdminDashboard: () => void
  pendingResetToken: string | null
  refreshSessionAsync: () => Promise<void>
  setAuthenticatedUser: (arg0_user: AuthUser | null) => void
  setBanner: (arg0_banner: AuthBannerState | null) => void
  toggleAccountModal: () => void
  user: AuthUser | null
}

interface CapturedBootAuthParams {
  authError: string | null
  authNotice: string | null
  authReset: string | null
  authVerify: string | null
}

let DEFAULT_CAPABILITIES: AuthCapabilities = {
  avatar_max_bytes: 524288,
  avatar_max_dimension: 512,
  email_delivery_mode: 'dev',
  google_enabled: false,
  max_display_name_length: 64,
  max_password_length: 128,
  min_password_length: 8,
  verification_code_length: 6,
  verification_resend_cooldown_seconds: 60,
}

let default_auth_context: AuthContextValue = {
  accountModalOpen: false,
  adminDashboardOpen: false,
  banner: null,
  capabilities: DEFAULT_CAPABILITIES,
  clearBanner: () => {},
  clearPendingResetToken: () => {},
  closeAccountModal: () => {},
  closeAdminDashboard: () => {},
  effectiveAllowedLayers: ['*'],
  effectiveMaxConcurrentRasters: getDefaultMaxConcurrentRasters('default'),
  guestAllowedLayers: ['*'],
  guestMaxConcurrentRasters: getDefaultMaxConcurrentRasters('default'),
  guestRoleName: 'Guest',
  isAuthenticated: false,
  isLoadingSession: true,
  logoutAsync: async () => {},
  openAccountModal: () => {},
  openAdminDashboard: () => {},
  pendingResetToken: null,
  refreshSessionAsync: async () => {},
  setAuthenticatedUser: () => {},
  setBanner: () => {},
  toggleAccountModal: () => {},
  user: null,
}

let AuthContext = createContext<AuthContextValue>(default_auth_context)


/**
 * Synchronously captures and strips one-shot `auth_*` query parameters from the browser
 * URL before map URL synchronisation runs.
 *
 * @returns {CapturedBootAuthParams}
 */
function captureAndStripBootAuthParams (): CapturedBootAuthParams {
  //Guard clauses
  if (typeof window === 'undefined') {
    return {
      authError: null,
      authNotice: null,
      authReset: null,
      authVerify: null,
    }
  }

  //Declare local instance variables
  let params = new URLSearchParams(window.location.search || '')
  let auth_error = params.get('auth_error')
  let auth_notice = params.get('auth_notice')
  let auth_reset = params.get('auth_reset')
  let auth_verify = params.get('auth_verify')

  //Function body
  if (auth_error || auth_notice || auth_reset || auth_verify) {
    params.delete('auth_error')
    params.delete('auth_notice')
    params.delete('auth_reset')
    params.delete('auth_verify')
    let remaining = params.toString()
    let next_url = `${window.location.pathname || '/'}${remaining ? `?${remaining}` : ''}${window.location.hash || ''}`
    try {
      window.history.replaceState(window.history.state, '', next_url)
    } catch {}
  }

  //Return statement
  return {
    authError: auth_error,
    authNotice: auth_notice,
    authReset: auth_reset,
    authVerify: auth_verify,
  }
}


/**
 * Root authentication provider managing live session state, verification link completion,
 * OAuth redirect notices, and the global Account modal open flag.
 *
 * @param {{ children: React.ReactNode }} arg0_props
 *
 * @returns {React.ReactElement}
 */
export function AuthProvider (arg0_props: { children: React.ReactNode }): React.ReactElement {
  //Convert from parameters
  let props = arg0_props

  //Declare local instance variables
  let [boot_params] = useState<CapturedBootAuthParams>(captureAndStripBootAuthParams)
  let [account_modal_open, set_account_modal_open] = useState<boolean>(() => {
    return Boolean(
      boot_params.authError ||
      boot_params.authNotice ||
      boot_params.authReset ||
      boot_params.authVerify
    )
  })
  let [admin_dashboard_open, set_admin_dashboard_open] = useState<boolean>(false)
  let [banner, set_banner] = useState<AuthBannerState | null>(() => {
    if (boot_params.authError)
      return { code: boot_params.authError, kind: 'error' }
    if (boot_params.authNotice)
      return { code: boot_params.authNotice, kind: 'success' }
    return null
  })
  let [capabilities, set_capabilities] = useState<AuthCapabilities>(DEFAULT_CAPABILITIES)
  let [guest_allowed_layers, set_guest_allowed_layers] = useState<string[]>(['*'])
  let [guest_max_concurrent_rasters, set_guest_max_concurrent_rasters] = useState<number | null>(() => getDefaultMaxConcurrentRasters('default'))
  let [guest_role_name, set_guest_role_name] = useState<string>('Guest')
  let [is_loading_session, set_is_loading_session] = useState<boolean>(true)
  let last_session_sync_ms_ref = useRef<number>(0)
  let [pending_reset_token, set_pending_reset_token] = useState<string | null>(() => boot_params.authReset || null)
  let [user, set_user] = useState<AuthUser | null>(null)

  //Function body
  let sync_session_silent_async = useCallback(async () => {
    let data = await fetchAuthSessionAsync()
    last_session_sync_ms_ref.current = Date.now()
    set_capabilities(data.config)
    set_guest_allowed_layers(Array.isArray(data.guest_allowed_layers) ? data.guest_allowed_layers : ['*'])
    set_guest_max_concurrent_rasters(
      data.guest_max_concurrent_rasters === undefined
        ? getDefaultMaxConcurrentRasters('default')
        : data.guest_max_concurrent_rasters
    )
    set_guest_role_name(
      (typeof data.guest_role_name === 'string' && data.guest_role_name.trim()) ? data.guest_role_name.trim() : 'Guest'
    )
    set_user(data.authenticated ? data.user : null)
  }, [])

  let refresh_session_async = useCallback(async () => {
    set_is_loading_session(true)
    try {
      await sync_session_silent_async()
    } finally {
      set_is_loading_session(false)
    }
  }, [sync_session_silent_async])

  useEffect(() => {
    let cancelled = false

    let runBootAsync = async () => {
      try {
        if (boot_params.authVerify) {
          let verify_res = await verifyEmailAsync({ token: boot_params.authVerify })
          if (cancelled)
            return
          if (verify_res.ok) {
            if (verify_res.user)
              set_user(verify_res.user)
            let success_code = (verify_res.purpose === 'change_email')
              ? 'email_changed'
              : 'email_verified'
            set_banner({ code: success_code, kind: 'success' })
            set_account_modal_open(true)
          } else {
            set_banner({
              code: verify_res.code || 'INVALID_VERIFICATION_CODE',
              kind: 'error',
              message: verify_res.error,
            })
            set_account_modal_open(true)
          }
        }

        let session_data = await fetchAuthSessionAsync()
        if (cancelled)
          return
        last_session_sync_ms_ref.current = Date.now()
        set_capabilities(session_data.config)
        set_guest_allowed_layers(
          Array.isArray(session_data.guest_allowed_layers) ? session_data.guest_allowed_layers : ['*']
        )
        set_guest_max_concurrent_rasters(
          session_data.guest_max_concurrent_rasters === undefined
            ? getDefaultMaxConcurrentRasters('default')
            : session_data.guest_max_concurrent_rasters
        )
        set_guest_role_name(
          (typeof session_data.guest_role_name === 'string' && session_data.guest_role_name.trim())
            ? session_data.guest_role_name.trim()
            : 'Guest'
        )
        set_user(session_data.authenticated ? session_data.user : null)
      } finally {
        if (!cancelled)
          set_is_loading_session(false)
      }
    }

    void runBootAsync()
    return () => {
      cancelled = true
    }
  }, [boot_params.authVerify])

  //Keep live role/permission changes (e.g. Owner promotion or admin edits) synced when
  //reopening the Account modal or returning to the browser tab.
  useEffect(() => {
    if (!account_modal_open)
      return
    void sync_session_silent_async()
  }, [account_modal_open, sync_session_silent_async])

  useEffect(() => {
    if (typeof document === 'undefined')
      return
    let on_visibility_change = () => {
      if (document.visibilityState !== 'visible')
        return
      if ((Date.now() - last_session_sync_ms_ref.current) < 10000)
        return
      void sync_session_silent_async()
    }
    document.addEventListener('visibilitychange', on_visibility_change)
    return () => {
      document.removeEventListener('visibilitychange', on_visibility_change)
    }
  }, [sync_session_silent_async])

  let logout_async = useCallback(async () => {
    await logoutAccountAsync()
    set_admin_dashboard_open(false)
    set_user(null)
    set_banner({ code: 'signed_out', kind: 'info' })
  }, [])

  let clear_banner = useCallback(() => {
    set_banner(null)
  }, [])

  let clear_pending_reset_token = useCallback(() => {
    set_pending_reset_token(null)
  }, [])

  let open_account_modal = useCallback(() => {
    set_account_modal_open(true)
  }, [])

  let close_account_modal = useCallback(() => {
    set_account_modal_open(false)
  }, [])

  let open_admin_dashboard = useCallback(() => {
    set_account_modal_open(false)
    set_admin_dashboard_open(true)
  }, [])

  let close_admin_dashboard = useCallback(() => {
    set_admin_dashboard_open(false)
  }, [])

  let toggle_account_modal = useCallback(() => {
    set_account_modal_open((arg0_prev) => !arg0_prev)
  }, [])

  let set_authenticated_user = useCallback((arg0_next_user: AuthUser | null) => {
    set_user(arg0_next_user)
  }, [])

  let effective_allowed_layers = useMemo<string[]>(() => {
    if (user) {
      if (user.role === 'owner' || user.effective_permissions?.includes('all_layers'))
        return ['*']
      return Array.isArray(user.allowed_layers) ? user.allowed_layers : ['*']
    }
    return guest_allowed_layers
  }, [guest_allowed_layers, user])

  let effective_max_concurrent_rasters = useMemo<number | null>(() => {
    if (user) {
      if (user.role === 'owner')
        return null
      return (user.max_concurrent_rasters === null || user.max_concurrent_rasters === undefined)
        ? null
        : user.max_concurrent_rasters
    }
    return guest_max_concurrent_rasters
  }, [guest_max_concurrent_rasters, user])

  let context_value = useMemo<AuthContextValue>(() => ({
    accountModalOpen: account_modal_open,
    adminDashboardOpen: admin_dashboard_open,
    banner: banner,
    capabilities: capabilities,
    clearBanner: clear_banner,
    clearPendingResetToken: clear_pending_reset_token,
    closeAccountModal: close_account_modal,
    closeAdminDashboard: close_admin_dashboard,
    effectiveAllowedLayers: effective_allowed_layers,
    effectiveMaxConcurrentRasters: effective_max_concurrent_rasters,
    guestAllowedLayers: guest_allowed_layers,
    guestMaxConcurrentRasters: guest_max_concurrent_rasters,
    guestRoleName: guest_role_name,
    isAuthenticated: Boolean(user),
    isLoadingSession: is_loading_session,
    logoutAsync: logout_async,
    openAccountModal: open_account_modal,
    openAdminDashboard: open_admin_dashboard,
    pendingResetToken: pending_reset_token,
    refreshSessionAsync: refresh_session_async,
    setAuthenticatedUser: set_authenticated_user,
    setBanner: set_banner,
    toggleAccountModal: toggle_account_modal,
    user: user,
  }), [
    account_modal_open,
    admin_dashboard_open,
    banner,
    capabilities,
    clear_banner,
    clear_pending_reset_token,
    close_account_modal,
    close_admin_dashboard,
    effective_allowed_layers,
    effective_max_concurrent_rasters,
    guest_allowed_layers,
    guest_max_concurrent_rasters,
    guest_role_name,
    is_loading_session,
    logout_async,
    open_account_modal,
    open_admin_dashboard,
    pending_reset_token,
    refresh_session_async,
    set_authenticated_user,
    toggle_account_modal,
    user,
  ])

  //Return statement
  return (
    <AuthContext.Provider value={context_value}>
      {props.children}
    </AuthContext.Provider>
  )
}


/**
 * React hook returning live Dataview account & authentication state.
 *
 * @returns {AuthContextValue}
 */
export function useAuth (): AuthContextValue {
  //Return statement
  return useContext(AuthContext)
}
