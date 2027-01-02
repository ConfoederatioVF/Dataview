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
  type AdminMapmodeEntry,
  type AdminOverviewStats,
  type AdminPermissionEntry,
  type AdminRoleDefinition,
  type AdminRuntimeMetrics,
  type AdminUserItem,
  type QueueAdminSnapshot,
  type QueueOverviewSummary,
} from '@framework/auth/admin_client'
import { useAuth } from '@framework/auth/use_auth'
import { useLocalisation } from '@localisation'
import { resolveRoleDisplayLabel } from '@ui/account/account_messages'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import {
  readInitialBlackoutPreference,
  saveBlackoutPreference,
} from './admin_blackout_utils'
import { AdminIpRulesPanel } from './admin_ip_rules_panel'
import { AdminQueuePanel } from './admin_queue_panel'
import { AdminRolesPanel } from './admin_roles_panel'
import { AdminSecurityAuditPanel } from './admin_security_audit_panel'
import { SensitiveBlackout, SensitiveText } from './admin_sensitive_blackout'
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
  let { formatString, t } = useLocalisation()
  let [active_tab, set_active_tab] = useState<'audit' | 'ip' | 'queue' | 'roles' | 'users'>('users')
  let [actor_caps, set_actor_caps] = useState<AdminActorCapabilities>(DEFAULT_ACTOR_CAPS)
  let [audit_entries, set_audit_entries] = useState<AdminAuditLogItem[]>([])
  let [blackout_sensitive, set_blackout_sensitive] = useState<boolean>(readInitialBlackoutPreference)
  let [current_actor_ip, set_current_actor_ip] = useState<string>('')
  let [error_msg, set_error_msg] = useState<string>('')
  let [ip_draft_prefill, set_ip_draft_prefill] = useState<{ ip: string; reason: string; ruleType: AdminIpRuleType } | null>(null)
  let [ip_rules, set_ip_rules] = useState<AdminIpRuleItem[]>([])
  let [is_loading, set_is_loading] = useState<boolean>(false)
  let [mapmode_catalogue, set_mapmode_catalogue] = useState<AdminMapmodeEntry[]>([])
  let [mobile_sidebar_open, set_mobile_sidebar_open] = useState<boolean>(false)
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
  let handle_toggle_blackout = () => {
    set_blackout_sensitive((arg0_prev) => {
      let next = !arg0_prev
      saveBlackoutPreference(next)
      return next
    })
  }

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
      if (ov_res.mapmode_catalogue)
        set_mapmode_catalogue(ov_res.mapmode_catalogue)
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

  let sidebar_kpis: Array<{ accent?: boolean; icon: string; id: string; label: string; value: number | string }> = [
    {
      icon: 'people',
      id: 'users',
      label: adm.statTotalUsers,
      value: stats ? stats.total_users : '-',
    },
    {
      accent: live_waiting_count > 0,
      icon: 'schedule',
      id: 'queue',
      label: adm.statLoadQueue,
      value: live_queue_mode === 'off'
        ? adm.queueModeOff
        : `${live_active_count}/${live_max_active}${live_waiting_count > 0 ? ` (+${live_waiting_count})` : ''}`,
    },
    {
      accent: Boolean(stats && stats.active_bans > 0),
      icon: 'lock',
      id: 'bans',
      label: adm.statActiveBans,
      value: stats ? stats.active_bans : '-',
    },
    {
      icon: 'warning',
      id: 'delistings',
      label: adm.statActiveDelistings,
      value: stats ? stats.active_delistings : '-',
    },
    {
      icon: 'security',
      id: 'blocked_hits',
      label: adm.statBlockedHits,
      value: stats ? stats.total_blocked_hits : '-',
    },
  ]

  let nav_tabs: Array<{
    badge?: number
    icon: string
    id: 'audit' | 'ip' | 'queue' | 'roles' | 'users'
    label: string
  }> = [
    { icon: 'people', id: 'users', label: adm.tabUsers },
    { icon: 'verified_user', id: 'roles', label: adm.tabRoles },
    { badge: live_waiting_count, icon: 'schedule', id: 'queue', label: adm.tabLoadQueue },
    { icon: 'lock', id: 'ip', label: adm.tabIpRules },
    { icon: 'history', id: 'audit', label: adm.tabSecurityAudit },
  ]

  let modal_node = (
    <div
      id="dataview-admin-modal-backdrop"
      style={{
        WebkitBackdropFilter: 'blur(6px)',
        backdropFilter: 'blur(6px)',
        backgroundColor: 'rgba(0, 0, 0, 0.70)',
        zIndex: ADMIN_MODAL_Z_INDEX,
      }}
      className="fixed inset-0 flex items-center justify-center p-0 md:p-4 lg:p-6 font-sans"
    >
      <div
        id="dataview-admin-modal"
        role="dialog"
        aria-modal="true"
        aria-label={adm.title}
        className="w-full h-full md:w-[94vw] md:max-w-[1520px] md:h-[92dvh] md:max-h-[960px] bg-card border-0 md:border md:border-border shadow-2xl text-[var(--body-font-size)] font-sans text-card-foreground rounded-none flex flex-col overflow-hidden"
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
              id="dataview-admin-mobile-sidebar-toggle"
              type="button"
              size="sm"
              variant={mobile_sidebar_open ? 'default' : 'outline'}
              data-keep-border="true"
              aria-expanded={mobile_sidebar_open}
              aria-controls="dataview-admin-sidebar"
              onClick={() => set_mobile_sidebar_open((arg0_prev) => !arg0_prev)}
              className="md:hidden"
            >
              <Icon name="analytics" className="text-current shrink-0" />
              <span className="hidden sm:inline">{adm.sidebarToggleOverview}</span>
            </Button>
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

        {/* Main Split Layout: Left Metadata Sidebar + Right Workspace */}
        <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
          {/* Metadata Sidebar (always visible on md+, toggleable drawer on mobile) */}
          <aside
            id="dataview-admin-sidebar"
            aria-label={adm.sidebarOverviewTitle}
            className={`${
              mobile_sidebar_open ? 'flex' : 'hidden'
            } md:flex flex-col gap-3 shrink-0 w-full md:w-[228px] lg:w-[244px] border-b md:border-b-0 md:border-r border-border bg-background/50 p-3 max-h-[42dvh] md:max-h-none overflow-y-auto custom-scrollbar`}
          >
            <div className="space-y-1.5">
              <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                {adm.sidebarOverviewTitle}
              </div>
              <div className="grid grid-cols-2 md:grid-cols-1 gap-1.5">
                {sidebar_kpis.map((arg0_kpi) => (
                  <div
                    key={arg0_kpi.id}
                    data-admin-kpi={arg0_kpi.id}
                    className="px-2.5 py-2 bg-card border border-border flex items-center justify-between gap-2 min-w-0"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Icon name={arg0_kpi.icon} className="text-muted-foreground shrink-0" />
                      <span className="text-xs text-muted-foreground truncate">{arg0_kpi.label}</span>
                    </div>
                    <strong className={`tabular-nums shrink-0 ${arg0_kpi.accent ? 'text-primary' : 'text-foreground'}`}>
                      {arg0_kpi.value}
                    </strong>
                  </div>
                ))}
              </div>
            </div>

            <div className="pt-2.5 border-t border-border space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--body-font-size)] font-bold text-foreground leading-snug">
                  {adm.blackoutLabel}
                </span>
                <button
                  id="dataview-admin-blackout-toggle"
                  type="button"
                  role="switch"
                  aria-checked={blackout_sensitive}
                  data-admin-blackout-state={blackout_sensitive ? 'enabled' : 'disabled'}
                  onClick={handle_toggle_blackout}
                  className={`px-2 py-0.5 rounded-none text-xs font-bold cursor-pointer transition-colors shrink-0 min-w-[74px] text-center ${
                    blackout_sensitive
                      ? 'bg-[var(--toggled-on-colour)] text-white hover:brightness-110 shadow-xs'
                      : 'bg-muted text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {blackout_sensitive ? adm.blackoutEnabled : adm.blackoutDisabled}
                </button>
              </div>
              <span className="text-xs text-muted-foreground block leading-normal">
                {adm.blackoutDesc}
              </span>
            </div>

            <div className="pt-2.5 border-t border-border space-y-1.5 md:mt-auto">
              <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider">
                {adm.sidebarSessionTitle}
              </div>
              <div className="p-2 bg-card border border-border space-y-0.5 text-xs">
                <div className="font-semibold text-foreground truncate">{user.display_name}</div>
                <div className="text-muted-foreground truncate">
                  <SensitiveBlackout active={blackout_sensitive} kind="email" label={adm.blackoutRedacted}>
                    <span className="select-text">{user.email}</span>
                  </SensitiveBlackout>
                </div>
                {current_actor_ip && (
                  <div className="pt-0.5 text-muted-foreground truncate">
                    <SensitiveText
                      active={blackout_sensitive}
                      label={adm.blackoutRedacted}
                      text={formatString(adm.yourCurrentIp, current_actor_ip)}
                    />
                  </div>
                )}
              </div>
            </div>
          </aside>

          {/* Right Workspace: Flex Button Tabs + Scrollable Body */}
          <div className="flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden">
            {/* Flex Navigation Tabs */}
            <div className="px-3.5 py-2 border-b border-border bg-background/40 shrink-0">
              <div
                id="dataview-admin-tablist"
                role="tablist"
                aria-label={adm.title}
                className="flex items-center flex-wrap gap-1.5"
              >
                {nav_tabs.map((arg0_tab) => {
                  let is_active = active_tab === arg0_tab.id
                  return (
                    <button
                      key={arg0_tab.id}
                      id={`dataview-admin-tab-${arg0_tab.id}`}
                      type="button"
                      role="tab"
                      aria-selected={is_active}
                      data-keep-border="true"
                      onClick={() => {
                        set_active_tab(arg0_tab.id)
                        set_success_msg('')
                      }}
                      className={`h-[var(--ui-control-height)] px-2.5 text-xs font-semibold rounded-none border inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        is_active
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-background/70 text-muted-foreground border-border hover:text-foreground hover:bg-muted/50'
                      }`}
                    >
                      <Icon name={arg0_tab.icon} className="text-current shrink-0" />
                      <span>{arg0_tab.label}</span>
                      {arg0_tab.badge !== undefined && arg0_tab.badge > 0 && (
                        <span
                          className={`px-1 py-0.5 text-xs font-bold leading-none tabular-nums shrink-0 ${
                            is_active ? 'bg-background/25 text-primary-foreground' : 'bg-primary text-primary-foreground'
                          }`}
                        >
                          {arg0_tab.badge}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="p-3.5 overflow-y-auto custom-scrollbar flex-1 flex flex-col gap-3 min-h-0">
              {error_msg && (
                <div className="flex items-start gap-2 p-2 border border-primary/60 bg-primary/15 text-xs text-foreground">
                  <Icon name="error" className="text-primary shrink-0 mt-0.5" />
                  <span>
                    <SensitiveText active={blackout_sensitive} label={adm.blackoutRedacted} text={error_msg} />
                  </span>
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
                    <span>
                      <SensitiveText active={blackout_sensitive} label={adm.blackoutRedacted} text={success_msg} />
                    </span>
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
                  blackoutSensitive={blackout_sensitive}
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
                  mapmodeCatalogue={mapmode_catalogue}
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
                  blackoutSensitive={blackout_sensitive}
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
                  blackoutSensitive={blackout_sensitive}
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
                  blackoutSensitive={blackout_sensitive}
                  roles={roles_map}
                  runtime={runtime}
                  stats={stats}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )

  //Return statement
  return createPortal(modal_node, document.body)
}

export default AdminDashboardModal
