/**
 * Centred Dataview Owner & Administration Dashboard modal.
 *
 * Provides full Users & Permissions CRUD, IP Moderation (IP Bans & IP Delistings),
 * and live Security Telemetry & Audit Logs. Closes strictly via its explicit close
 * button (blurred backdrop clicks do not dismiss it).
 *
 * @module core/ui/admin/admin_dashboard_modal
 */

import React, { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  fetchAdminAuditLogAsync,
  fetchAdminIpRulesAsync,
  fetchAdminOverviewAsync,
  fetchAdminQueueAsync,
  fetchAdminUsersAsync,
  type AdminActorCapabilities,
  type AdminAuditLogItem,
  type AdminIpRuleItem,
  type AdminIpRuleType,
  type AdminOverviewStats,
  type AdminPermissionEntry,
  type AdminRoleDefinition,
  type AdminRuntimeMetrics,
  type AdminUserItem,
  type QueueAdminSnapshot,
  type QueueOverviewSummary,
} from '@framework/auth/admin_client'
import { useAuth } from '@framework/auth/use_auth'
import { UI_LAYOUT } from '@framework/utils/ui_layout'
import { useLocalisation } from '@localisation'
import { resolveRoleDisplayLabel } from '@ui/account/account_messages'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { AdminIpRulesPanel } from './admin_ip_rules_panel'
import { AdminQueuePanel } from './admin_queue_panel'
import { AdminRolesPanel } from './admin_roles_panel'
import { AdminSecurityAuditPanel } from './admin_security_audit_panel'
import { AdminUsersPanel, type AdminUsersFilterState } from './admin_users_panel'

let ADMIN_MODAL_Z_INDEX = 9250

let DEFAULT_ACTOR_CAPS: AdminActorCapabilities = {
  can_manage_moderation: false,
  can_manage_permissions: false,
  can_manage_security: false,
  can_manage_users: false,
  is_owner: false,
}


/**
 * Renders the Owner/Admin CRUD & Security Dashboard modal when open.
 *
 * @returns {React.ReactElement | null}
 */
export let AdminDashboardModal: React.FC = function () {
  //Declare local instance variables
  let {
    adminDashboardOpen: is_open,
    capabilities,
    closeAdminDashboard: close_dashboard,
    refreshSessionAsync: refresh_session_async,
    user,
  } = useAuth()
  let { t } = useLocalisation()
  let [active_tab, set_active_tab] = useState<'audit' | 'ip' | 'queue' | 'roles' | 'users'>('users')
  let [actor_caps, set_actor_caps] = useState<AdminActorCapabilities>(DEFAULT_ACTOR_CAPS)
  let [audit_entries, set_audit_entries] = useState<AdminAuditLogItem[]>([])
  let [current_actor_ip, set_current_actor_ip] = useState<string>('')
  let [error_msg, set_error_msg] = useState<string>('')
  let [ip_draft_prefill, set_ip_draft_prefill] = useState<{ ip: string; reason: string; ruleType: AdminIpRuleType } | null>(null)
  let [ip_rules, set_ip_rules] = useState<AdminIpRuleItem[]>([])
  let [is_loading, set_is_loading] = useState<boolean>(false)
  let [layer_tiers, set_layer_tiers] = useState<string[]>(['*', 'default', 'member', 'privileged', 'developer'])
  let [permission_catalogue, set_permission_catalogue] = useState<AdminPermissionEntry[]>([])
  let [queue_snapshot, set_queue_snapshot] = useState<QueueAdminSnapshot | null>(null)
  let [queue_summary, set_queue_summary] = useState<QueueOverviewSummary | null>(null)
  let [roles_map, set_roles_map] = useState<Record<string, AdminRoleDefinition>>({})
  let [runtime, set_runtime] = useState<AdminRuntimeMetrics | null>(null)
  let [search_filter, set_search_filter] = useState<AdminUsersFilterState>({
    q: '',
    role: '',
    sort_by: '',
    sort_dir: 'asc',
    status: '',
  })
  let [stats, set_stats] = useState<AdminOverviewStats | null>(null)
  let [success_msg, set_success_msg] = useState<string>('')
  let [users, set_users] = useState<AdminUserItem[]>([])

  //Function body
  let refresh_all_async = useCallback(async (arg0_filter?: AdminUsersFilterState) => {
    let active_filter = arg0_filter || search_filter
    set_is_loading(true)
    set_error_msg('')
    try {
      let [ov_res, users_res, ip_res, audit_res, queue_res] = await Promise.all([
        fetchAdminOverviewAsync(),
        fetchAdminUsersAsync({
          limit: 150,
          q: active_filter.q,
          role: active_filter.role,
          sort_by: active_filter.sort_by,
          sort_dir: active_filter.sort_dir,
          status: active_filter.status,
        }),
        fetchAdminIpRulesAsync({ include_expired: false }),
        fetchAdminAuditLogAsync(100),
        fetchAdminQueueAsync(),
      ])

      if (!ov_res.ok) {
        set_error_msg(ov_res.error || 'Failed to load administration dashboard.')
        return
      }
      if (ov_res.actor_capabilities)
        set_actor_caps(ov_res.actor_capabilities)
      if (ov_res.layer_tiers && ov_res.layer_tiers.length > 0)
        set_layer_tiers(ov_res.layer_tiers)
      if (ov_res.permission_catalogue)
        set_permission_catalogue(ov_res.permission_catalogue)
      if (ov_res.queue_summary)
        set_queue_summary(ov_res.queue_summary)
      if (ov_res.roles)
        set_roles_map(ov_res.roles)
      if (ov_res.runtime)
        set_runtime(ov_res.runtime)
      if (ov_res.stats)
        set_stats(ov_res.stats)

      if (users_res.ok && users_res.users)
        set_users(users_res.users)
      if (ip_res.ok && ip_res.rules) {
        set_ip_rules(ip_res.rules)
        set_current_actor_ip(ip_res.current_actor_ip || '')
      }
      if (audit_res.ok && audit_res.entries)
        set_audit_entries(audit_res.entries)
      if (queue_res.ok && queue_res.snapshot)
        set_queue_snapshot(queue_res.snapshot)
    } finally {
      set_is_loading(false)
    }
  }, [search_filter])

  useEffect(() => {
    if (!is_open || !user?.has_admin_access)
      return
    let cancelled = false
    void Promise.resolve().then(() => {
      if (!cancelled)
        void refresh_all_async(search_filter)
    })
    return () => {
      cancelled = true
    }
  }, [is_open, refresh_all_async, search_filter, user?.has_admin_access])

  //Guard clauses
  if (!is_open || !user || !user.has_admin_access || typeof document === 'undefined')
    return null

  let adm = t.admin!
  let role_label = resolveRoleDisplayLabel(user.role, t, roles_map)
  let live_waiting_count = queue_snapshot
    ? queue_snapshot.waiting_entries.length
    : (queue_summary?.waiting_count || 0)
  let live_active_count = queue_snapshot
    ? queue_snapshot.active_entries.length
    : (queue_summary?.active_count || 0)
  let live_max_active = queue_snapshot
    ? queue_snapshot.config.max_active_sessions
    : (queue_summary?.max_active_sessions ?? 0)
  let live_queue_mode = queue_snapshot
    ? queue_snapshot.config.mode
    : (queue_summary?.mode || 'auto')

  let modal_node = (
    <div
      id="dataview-admin-modal-backdrop"
      style={{
        WebkitBackdropFilter: 'blur(6px)',
        alignItems: 'center',
        backdropFilter: 'blur(6px)',
        backgroundColor: 'rgba(0, 0, 0, 0.70)',
        bottom: 0,
        display: 'flex',
        justifyContent: 'center',
        left: 0,
        padding: `${UI_LAYOUT.margin}px`,
        position: 'fixed',
        right: 0,
        top: 0,
        zIndex: ADMIN_MODAL_Z_INDEX,
      }}
      className="font-sans"
    >
      <div
        id="dataview-admin-modal"
        role="dialog"
        aria-modal="true"
        aria-label={adm.title}
        style={{
          height: `min(740px, calc(100dvh - ${UI_LAYOUT.margin*2}px))`,
          maxHeight: `calc(100dvh - ${UI_LAYOUT.margin*2}px)`,
          maxWidth: `calc(100vw - ${UI_LAYOUT.margin*2}px)`,
          width: `min(960px, calc(100vw - ${UI_LAYOUT.margin*2}px))`,
        }}
        className="bg-card border border-border shadow-2xl text-[var(--body-font-size)] font-sans text-card-foreground rounded-none flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-3.5 py-2.5 border-b border-border flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Icon name="security" className="text-primary shrink-0" />
            <h2 className="m-0 font-bold text-foreground text-[var(--header-font-size)] truncate">
              {adm.title}
            </h2>
            <span className="px-1.5 py-0.5 text-xs bg-primary text-primary-foreground font-semibold leading-none shrink-0">
              {role_label}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              id="dataview-admin-refresh-btn"
              type="button"
              size="sm"
              variant="outline"
              data-keep-border="true"
              disabled={is_loading}
              onClick={() => void refresh_all_async(search_filter)}
            >
              <Icon name="refresh" className="text-current shrink-0" />
              <span className="hidden sm:inline">{adm.actionRefresh}</span>
            </Button>
            <button
              id="dataview-admin-modal-close"
              type="button"
              onClick={close_dashboard}
              className="h-[var(--ui-control-height)] w-[var(--ui-control-height)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted/60 rounded-none cursor-pointer transition-colors shrink-0"
              title={adm.close}
              aria-label={adm.close}
            >
              <Icon name="close" className="text-current" />
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="px-3.5 py-2 border-b border-border bg-background/50 grid grid-cols-2 sm:grid-cols-5 gap-2 shrink-0">
          <div className="px-2.5 py-1.5 bg-card border border-border flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{adm.statTotalUsers}</span>
            <strong className="text-foreground tabular-nums">{stats ? stats.total_users : '-'}</strong>
          </div>
          <div className="px-2.5 py-1.5 bg-card border border-border flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{adm.statLoadQueue}</span>
            <strong className={`tabular-nums ${live_waiting_count > 0 ? 'text-primary' : 'text-foreground'}`}>
              {live_queue_mode === 'off'
                ? adm.queueModeOff
                : `${live_active_count}/${live_max_active}${live_waiting_count > 0 ? ` (+${live_waiting_count})` : ''}`}
            </strong>
          </div>
          <div className="px-2.5 py-1.5 bg-card border border-border flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{adm.statActiveBans}</span>
            <strong className="text-primary tabular-nums">{stats ? stats.active_bans : '-'}</strong>
          </div>
          <div className="px-2.5 py-1.5 bg-card border border-border flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{adm.statActiveDelistings}</span>
            <strong className="text-foreground tabular-nums">{stats ? stats.active_delistings : '-'}</strong>
          </div>
          <div className="px-2.5 py-1.5 bg-card border border-border flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">{adm.statBlockedHits}</span>
            <strong className="text-foreground tabular-nums">{stats ? stats.total_blocked_hits : '-'}</strong>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-3.5 pt-2.5 shrink-0">
          <div
            role="tablist"
            aria-label={adm.title}
            className="grid grid-cols-2 sm:grid-cols-5 gap-0.5 bg-background/80 border border-border p-0.5 rounded-none"
          >
            <button
              id="dataview-admin-tab-users"
              type="button"
              role="tab"
              aria-selected={active_tab === 'users'}
              onClick={() => {
                set_active_tab('users')
                set_success_msg('')
              }}
              className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors truncate ${
                active_tab === 'users'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
            >
              <Icon name="people" className="text-current shrink-0" />
              <span className="truncate">{adm.tabUsers}</span>
            </button>
            <button
              id="dataview-admin-tab-roles"
              type="button"
              role="tab"
              aria-selected={active_tab === 'roles'}
              onClick={() => {
                set_active_tab('roles')
                set_success_msg('')
              }}
              className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors truncate ${
                active_tab === 'roles'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
            >
              <Icon name="verified_user" className="text-current shrink-0" />
              <span className="truncate">{adm.tabRoles}</span>
            </button>
            <button
              id="dataview-admin-tab-queue"
              type="button"
              role="tab"
              aria-selected={active_tab === 'queue'}
              onClick={() => {
                set_active_tab('queue')
                set_success_msg('')
              }}
              className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors truncate ${
                active_tab === 'queue'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
            >
              <Icon name="schedule" className="text-current shrink-0" />
              <span className="truncate">{adm.tabLoadQueue}</span>
              {live_waiting_count > 0 && (
                <span className={`px-1 py-0.5 text-xs font-bold leading-none tabular-nums shrink-0 ${
                  active_tab === 'queue' ? 'bg-background/25 text-primary-foreground' : 'bg-primary text-primary-foreground'
                }`}>
                  {live_waiting_count}
                </span>
              )}
            </button>
            <button
              id="dataview-admin-tab-ip"
              type="button"
              role="tab"
              aria-selected={active_tab === 'ip'}
              onClick={() => {
                set_active_tab('ip')
                set_success_msg('')
              }}
              className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors truncate ${
                active_tab === 'ip'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
            >
              <Icon name="lock" className="text-current shrink-0" />
              <span className="truncate">{adm.tabIpRules}</span>
            </button>
            <button
              id="dataview-admin-tab-audit"
              type="button"
              role="tab"
              aria-selected={active_tab === 'audit'}
              onClick={() => {
                set_active_tab('audit')
                set_success_msg('')
              }}
              className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors truncate ${
                active_tab === 'audit'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
            >
              <Icon name="history" className="text-current shrink-0" />
              <span className="truncate">{adm.tabSecurityAudit}</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-3.5 overflow-y-auto custom-scrollbar flex-1 flex flex-col gap-3 min-h-0">
          {error_msg && (
            <div className="flex items-start gap-2 p-2 border border-primary/60 bg-primary/15 text-xs text-foreground">
              <Icon name="error" className="text-primary shrink-0 mt-0.5" />
              <span>{error_msg}</span>
            </div>
          )}

          {success_msg && (
            <div
              style={{
                backgroundColor: 'rgba(60, 150, 60, 0.15)',
                borderColor: 'rgba(60, 150, 60, 0.55)',
              }}
              className="flex items-center justify-between gap-2 p-2 border text-xs text-foreground"
            >
              <div className="flex items-center gap-2">
                <Icon name="check_circle" style={{ color: 'var(--toggled-on-colour)' }} className="shrink-0" />
                <span>{success_msg}</span>
              </div>
              <button
                type="button"
                onClick={() => set_success_msg('')}
                className="text-muted-foreground hover:text-foreground cursor-pointer"
                aria-label="Dismiss"
              >
                <Icon name="close" className="text-xs" />
              </button>
            </div>
          )}

          {active_tab === 'users' && (
            <AdminUsersPanel
              actorCapabilities={actor_caps}
              currentUserId={user.id}
              minPasswordLength={capabilities.min_password_length}
              onChangedAsync={async (arg0_msg) => {
                set_success_msg(arg0_msg)
                await refresh_all_async(search_filter)
              }}
              onQuickIpAction={(arg0_ip, arg1_type, arg2_reason) => {
                set_ip_draft_prefill({ ip: arg0_ip, reason: arg2_reason, ruleType: arg1_type })
                set_active_tab('ip')
              }}
              onSearchChange={set_search_filter}
              permissionCatalogue={permission_catalogue}
              roles={roles_map}
              searchFilter={search_filter}
              users={users}
            />
          )}

          {active_tab === 'roles' && (
            <AdminRolesPanel
              actorCapabilities={actor_caps}
              layerTiers={layer_tiers}
              onChangedAsync={async (arg0_msg) => {
                set_success_msg(arg0_msg)
                await Promise.all([
                  refresh_all_async(search_filter),
                  refresh_session_async(),
                ])
              }}
              permissionCatalogue={permission_catalogue}
              roles={roles_map}
            />
          )}

          {active_tab === 'queue' && (
            <AdminQueuePanel
              actorCapabilities={actor_caps}
              onChangedAsync={async (arg0_msg) => {
                set_success_msg(arg0_msg)
                await refresh_all_async(search_filter)
              }}
              onQuickIpAction={(arg0_ip, arg1_type, arg2_reason) => {
                set_ip_draft_prefill({ ip: arg0_ip, reason: arg2_reason, ruleType: arg1_type })
                set_active_tab('ip')
              }}
              onSnapshotUpdated={(arg0_next) => {
                set_queue_snapshot(arg0_next)
                set_queue_summary({
                  active_count: arg0_next.active_entries.length,
                  admissions_paused: arg0_next.config.admissions_paused,
                  bypass_count: arg0_next.bypass_entries.length,
                  is_enforcing: arg0_next.is_enforcing,
                  is_load_triggered: arg0_next.runtime.is_load_triggered,
                  max_active_sessions: arg0_next.config.max_active_sessions,
                  mode: arg0_next.config.mode,
                  waiting_count: arg0_next.waiting_entries.length,
                })
              }}
              roles={roles_map}
              snapshot={queue_snapshot}
            />
          )}

          {active_tab === 'ip' && (
            <AdminIpRulesPanel
              actorCapabilities={actor_caps}
              currentActorIp={current_actor_ip}
              draftPrefill={ip_draft_prefill}
              onChangedAsync={async (arg0_msg) => {
                set_success_msg(arg0_msg)
                await refresh_all_async(search_filter)
              }}
              onClearDraftPrefill={() => set_ip_draft_prefill(null)}
              rules={ip_rules}
            />
          )}

          {active_tab === 'audit' && (
            <AdminSecurityAuditPanel
              auditEntries={audit_entries}
              roles={roles_map}
              runtime={runtime}
              stats={stats}
            />
          )}
        </div>
      </div>
    </div>
  )

  //Return statement
  return createPortal(modal_node, document.body)
}

export default AdminDashboardModal
