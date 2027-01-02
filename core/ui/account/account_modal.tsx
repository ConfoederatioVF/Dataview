/**
 * Root Account registration, verification, and account management modal dialog.
 *
 * Renders as a centred screen-space modal with a blurred backdrop at `zIndex: 9200`
 * (strictly above docked UI surfaces `[25..750]`, hover tooltips `900`, and floating
 * windows `1000+`, while remaining below Radix selects `9500` and tooltips `9700`),
 * with the dialog box fixed strictly to `UI_LAYOUT.sidebarWidth` (336 px).
 *
 * @module core/ui/account/account_modal
 */

import React, { useState } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '@framework/auth/use_auth'
import { UI_LAYOUT } from '@framework/utils/ui_layout'
import { useLocalisation } from '@localisation'
import { Icon } from '@ui/components/icon'
import { AccountAuthViews, type AuthViewMode } from './account_auth_views'
import { AccountManageViews } from './account_manage_views'
import { resolveAuthMessage } from './account_messages'

let ACCOUNT_MODAL_Z_INDEX = 9200


/**
 * Renders the centred Dataview Account modal when `auth.accountModalOpen` is true.
 *
 * @returns {React.ReactElement | null}
 */
export let AccountModal: React.FC = function () {
  //Declare local instance variables
  let {
    accountModalOpen: is_open,
    banner,
    capabilities,
    clearBanner: clear_banner,
    clearPendingResetToken: clear_pending_reset_token,
    closeAccountModal: close_modal,
    isAuthenticated: is_authenticated,
    logoutAsync: logout_async,
    openAdminDashboard: open_admin_dashboard,
    pendingResetToken: pending_reset_token,
    setAuthenticatedUser: set_authenticated_user,
    setBanner: set_banner,
    user,
  } = useAuth()
  let [auth_view_mode, set_auth_view_mode] = useState<AuthViewMode>('register')
  let { formatString, t } = useLocalisation()

  //Guard clauses
  if (!is_open || typeof document === 'undefined')
    return null

  let acc = t.account
  let effective_auth_mode: AuthViewMode = pending_reset_token ? 'reset' : auth_view_mode
  let modal_title = acc?.authTitle || 'Dataview Account'
  if (is_authenticated) {
    modal_title = acc?.manageTitle || 'Account Settings'
  } else if (effective_auth_mode === 'verify') {
    modal_title = acc?.verifyModalTitle || 'E-mail Verification'
  }
  let header_icon = (!is_authenticated && effective_auth_mode === 'verify')
    ? 'mail'
    : 'account_circle'
  let close_label = acc?.close || 'Close account window'
  let handle_close_modal = () => {
    set_auth_view_mode('register')
    close_modal()
  }
  let banner_text = banner
    ? resolveAuthMessage(banner.code, t, formatString, capabilities, banner.message)
    : ''

  let banner_classes = 'border-border bg-muted/50 text-foreground'
  let banner_icon = 'info'
  let banner_icon_class = 'text-foreground/80'
  let banner_icon_style: React.CSSProperties | undefined = undefined
  let banner_style: React.CSSProperties | undefined = undefined
  if (banner?.kind === 'error') {
    banner_classes = 'border-primary/60 bg-primary/15 text-foreground'
    banner_icon = 'error'
    banner_icon_class = 'text-primary'
  } else if (banner?.kind === 'success') {
    banner_classes = 'text-foreground'
    banner_icon = 'check_circle'
    banner_icon_class = ''
    banner_icon_style = { color: 'var(--toggled-on-colour)' }
    banner_style = {
      backgroundColor: 'rgba(60, 150, 60, 0.15)',
      borderColor: 'rgba(60, 150, 60, 0.55)',
    }
  }

  let modal_node = (
    <div
      id="dataview-account-modal-backdrop"
      style={{
        WebkitBackdropFilter: 'blur(6px)',
        alignItems: 'center',
        backdropFilter: 'blur(6px)',
        backgroundColor: 'rgba(0, 0, 0, 0.65)',
        bottom: 0,
        display: 'flex',
        justifyContent: 'center',
        left: 0,
        padding: `${UI_LAYOUT.margin}px`,
        position: 'fixed',
        right: 0,
        top: 0,
        zIndex: ACCOUNT_MODAL_Z_INDEX,
      }}
      className="font-sans"
    >
      <div
        id="dataview-account-modal"
        role="dialog"
        aria-modal="true"
        aria-label={modal_title}
        style={{
          maxHeight: `calc(100dvh - ${UI_LAYOUT.margin*2}px)`,
          maxWidth: `calc(100vw - ${UI_LAYOUT.margin*2}px)`,
          width: `${UI_LAYOUT.sidebarWidth}px`,
        }}
        className="bg-card border border-border shadow-2xl text-[var(--body-font-size)] font-sans text-card-foreground rounded-none flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-3 py-2 border-b border-border flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Icon name={header_icon} className="text-primary shrink-0" />
            <h2 className="m-0 font-bold text-foreground text-[var(--header-font-size)] truncate">
              {modal_title}
            </h2>
          </div>
          <button
            id="dataview-account-modal-close"
            type="button"
            onClick={handle_close_modal}
            className="h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 rounded-none cursor-pointer transition-colors shrink-0"
            title={close_label}
            aria-label={close_label}
          >
            <Icon name="close" className="text-current" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-3 overflow-y-auto custom-scrollbar flex flex-col gap-2.5">
          {banner && banner_text && (
            <div
              id="dataview-account-banner"
              style={banner_style}
              className={`flex items-start justify-between gap-2 p-2 border text-xs leading-snug ${banner_classes}`}
            >
              <div className="flex items-start gap-2 min-w-0">
                <Icon name={banner_icon} style={banner_icon_style} className={`${banner_icon_class} shrink-0 mt-0.5`} />
                <span className="select-text">{banner_text}</span>
              </div>
              <button
                type="button"
                onClick={clear_banner}
                className="text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                aria-label="Dismiss"
              >
                <Icon name="close" className="text-xs" />
              </button>
            </div>
          )}

          {is_authenticated && user ? (
            <AccountManageViews
              capabilities={capabilities}
              onLogoutAsync={logout_async}
              onOpenAdminDashboard={open_admin_dashboard}
              onSetBanner={set_banner}
              onUpdateUser={set_authenticated_user}
              user={user}
            />
          ) : (
            <AccountAuthViews
              capabilities={capabilities}
              onAuthenticated={(arg0_user, arg1_banner) => {
                set_auth_view_mode('register')
                set_authenticated_user(arg0_user)
                if (arg1_banner !== undefined)
                  set_banner(arg1_banner)
              }}
              onClearPendingResetToken={clear_pending_reset_token}
              onModeChange={set_auth_view_mode}
              onSetBanner={set_banner}
              pendingResetToken={pending_reset_token}
            />
          )}
        </div>
      </div>
    </div>
  )

  //Return statement
  return createPortal(modal_node, document.body)
}

export default AccountModal
