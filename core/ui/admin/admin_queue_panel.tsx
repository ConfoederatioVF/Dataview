/**
 * Administration Panel Load Queue Oversight & Management tab.
 *
 * Provides live server-load telemetry, mode switching (Off / Auto / Enforced),
 * admission pause/resume panic control, threshold & capacity tuning, and real-time
 * tables for Waiting Queue visitors, Active Visitor slots, and Bypassed Owners/Admins.
 *
 * @module core/ui/admin/admin_queue_panel
 */

import React, { useEffect, useState } from 'react'
import {
  admitAdminQueueAsync,
  evictAdminQueueAsync,
  fetchAdminQueueAsync,
  prioritiseAdminQueueTicketAsync,
  resetAdminQueueConfigAsync,
  updateAdminQueueConfigAsync,
  type AdminActorCapabilities,
  type AdminIpRuleType,
  type AdminRoleDefinition,
  type QueueAdminSnapshot,
  type QueueConfig,
  type QueueMode,
} from '@framework/auth/admin_client'
import { useLocalisation } from '@localisation'
import { resolveRoleDisplayLabel } from '@ui/account/account_messages'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { Input } from '@ui/components/input'
import { OnOffToggle } from '@ui/components/on_off_toggle'
import { AdminQueueConfigForm } from './admin_queue_config_form'
import { SensitiveBlackout } from './admin_sensitive_blackout'

export interface AdminQueuePanelProps {
  actorCapabilities: AdminActorCapabilities
  blackoutSensitive?: boolean
  onChangedAsync: (arg0_message: string) => Promise<void>
  onQuickIpAction: (arg0_ip: string, arg1_type: AdminIpRuleType, arg2_reason: string) => void
  onSnapshotUpdated: (arg0_snapshot: QueueAdminSnapshot) => void
  roles: Record<string, AdminRoleDefinition>
  snapshot: QueueAdminSnapshot | null
}


/**
 * Formats a duration in seconds into a compact human-readable label (`Xs`, `Xm Ys`, `Xh Ym`).
 *
 * @param {number} arg0_seconds
 *
 * @returns {string}
 */
function formatShortDuration (arg0_seconds: number): string {
  //Convert from parameters
  let total = Math.max(0, Math.floor(arg0_seconds || 0))

  //Function body
  if (total < 60)
    return `${total}s`
  let mins = Math.floor(total/60)
  let secs = total % 60
  if (mins < 60)
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
  let hours = Math.floor(mins/60)
  let rem_mins = mins % 60

  //Return statement
  return rem_mins > 0 ? `${hours}h ${rem_mins}m` : `${hours}h`
}


/**
 * Renders the Load Queue management and real-time oversight interface inside the Admin Panel.
 *
 * @param {AdminQueuePanelProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AdminQueuePanel: React.FC<AdminQueuePanelProps> = function (arg0_props) {
  //Convert from parameters
  let actor_caps = arg0_props.actorCapabilities
  let blackout_sensitive = Boolean(arg0_props.blackoutSensitive)
  let on_changed_async = arg0_props.onChangedAsync
  let on_quick_ip_action = arg0_props.onQuickIpAction
  let on_snapshot_updated = arg0_props.onSnapshotUpdated
  let roles_map = arg0_props.roles
  let snapshot = arg0_props.snapshot

  //Declare local instance variables
  let { formatString, t } = useLocalisation()
  let adm = t.admin!
  let [active_pool, set_active_pool] = useState<'active' | 'bypass' | 'waiting'>('waiting')
  let [auto_poll, set_auto_poll] = useState<boolean>(true)
  let [busy_ticket, set_busy_ticket] = useState<string | null>(null)
  let [config_expanded, set_config_expanded] = useState<boolean>(false)
  let [error_msg, set_error_msg] = useState<string>('')
  let [is_submitting, set_is_submitting] = useState<boolean>(false)
  let [search_q, set_search_q] = useState<string>('')

  let can_mutate = Boolean(
    actor_caps.is_owner ||
    actor_caps.can_manage_security ||
    actor_caps.can_manage_moderation
  )

  //Function body
  //Live 3-second oversight polling while the Load Queue tab is open
  useEffect(() => {
    if (!auto_poll)
      return
    let cancelled = false
    let timer = setInterval(() => {
      void (async () => {
        let res = await fetchAdminQueueAsync()
        if (!cancelled && res.ok && res.snapshot)
          on_snapshot_updated(res.snapshot)
      })()
    }, 3000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [auto_poll, on_snapshot_updated])

  let run_config_patch_async = async (
    arg0_patch: Partial<QueueConfig>,
    arg1_success_msg: string
  ) => {
    if (!can_mutate || is_submitting)
      return
    set_error_msg('')
    set_is_submitting(true)
    try {
      let res = await updateAdminQueueConfigAsync(arg0_patch)
      if (!res.ok) {
        set_error_msg(res.error || 'Failed to update load queue settings.')
        return
      }
      if (res.snapshot)
        on_snapshot_updated(res.snapshot)
      await on_changed_async(arg1_success_msg)
    } finally {
      set_is_submitting(false)
    }
  }

  let handle_mode_change_async = async (arg0_mode: QueueMode) => {
    let mode_label = arg0_mode === 'off'
      ? adm.queueModeOff
      : (arg0_mode === 'always' ? adm.queueModeAlways : adm.queueModeAuto)
    await run_config_patch_async(
      { mode: arg0_mode },
      formatString(adm.queueModeUpdated, mode_label)
    )
  }

  let handle_toggle_pause_async = async () => {
    if (!snapshot)
      return
    let next_paused = !snapshot.config.admissions_paused
    await run_config_patch_async(
      { admissions_paused: next_paused },
      next_paused ? adm.queueAdmissionsPausedMsg : adm.queueAdmissionsResumedMsg
    )
  }

  let handle_reset_defaults_async = async () => {
    if (!can_mutate || is_submitting)
      return
    set_error_msg('')
    set_is_submitting(true)
    try {
      let res = await resetAdminQueueConfigAsync()
      if (!res.ok) {
        set_error_msg(res.error || 'Failed to reset queue settings.')
        return
      }
      if (res.snapshot)
        on_snapshot_updated(res.snapshot)
      await on_changed_async(adm.queueConfigResetSuccess)
    } finally {
      set_is_submitting(false)
    }
  }

  let handle_admit_async = async (arg0_payload: { all?: boolean; count?: number; ticket_id?: string }) => {
    if (!can_mutate || is_submitting)
      return
    set_error_msg('')
    set_is_submitting(true)
    set_busy_ticket(arg0_payload.ticket_id || '__batch__')
    try {
      let res = await admitAdminQueueAsync(arg0_payload)
      if (!res.ok) {
        set_error_msg(res.error || 'Failed to admit waiting visitors.')
        return
      }
      if (res.snapshot)
        on_snapshot_updated(res.snapshot)
      await on_changed_async(formatString(adm.queueAdmittedSuccess, res.admitted_count || 0))
    } finally {
      set_busy_ticket(null)
      set_is_submitting(false)
    }
  }

  let handle_prioritise_async = async (arg0_ticket_id: string) => {
    if (!can_mutate || is_submitting)
      return
    set_error_msg('')
    set_is_submitting(true)
    set_busy_ticket(arg0_ticket_id)
    try {
      let res = await prioritiseAdminQueueTicketAsync(arg0_ticket_id)
      if (!res.ok) {
        set_error_msg(res.error || 'Failed to prioritise ticket.')
        return
      }
      if (res.snapshot)
        on_snapshot_updated(res.snapshot)
      await on_changed_async(adm.queuePrioritisedSuccess)
    } finally {
      set_busy_ticket(null)
      set_is_submitting(false)
    }
  }

  let handle_evict_async = async (arg0_payload: {
    all_active?: boolean
    all_waiting?: boolean
    scope?: 'active' | 'waiting'
    ticket_id?: string
  }) => {
    if (!can_mutate || is_submitting)
      return
    set_error_msg('')
    set_is_submitting(true)
    set_busy_ticket(arg0_payload.ticket_id || '__batch__')
    try {
      let res = await evictAdminQueueAsync(arg0_payload)
      if (!res.ok) {
        set_error_msg(res.error || 'Failed to evict queue entry.')
        return
      }
      if (res.snapshot)
        on_snapshot_updated(res.snapshot)
      await on_changed_async(formatString(adm.queueEvictedSuccess, res.evicted_count || 0))
    } finally {
      set_busy_ticket(null)
      set_is_submitting(false)
    }
  }

  //Guard clauses
  if (!snapshot) {
    return (
      <div className="p-6 text-center text-xs text-muted-foreground border border-dashed border-border">
        {adm.loading}
      </div>
    )
  }

  let cfg = snapshot.config
  let rt = snapshot.runtime
  let q_lower = search_q.trim().toLowerCase()

  let filtered_waiting = snapshot.waiting_entries.filter((arg0_w) => {
    if (!q_lower)
      return true
    return (
      arg0_w.ip_address.toLowerCase().includes(q_lower) ||
      arg0_w.ticket_id.toLowerCase().includes(q_lower) ||
      (arg0_w.user_email || '').toLowerCase().includes(q_lower) ||
      (arg0_w.user_name || '').toLowerCase().includes(q_lower) ||
      arg0_w.target_path.toLowerCase().includes(q_lower)
    )
  })

  let filtered_active = snapshot.active_entries.filter((arg0_a) => {
    if (!q_lower)
      return true
    return (
      arg0_a.ip_address.toLowerCase().includes(q_lower) ||
      arg0_a.ticket_id.toLowerCase().includes(q_lower) ||
      (arg0_a.user_email || '').toLowerCase().includes(q_lower) ||
      (arg0_a.user_name || '').toLowerCase().includes(q_lower)
    )
  })

  let filtered_bypass = snapshot.bypass_entries.filter((arg0_b) => {
    if (!q_lower)
      return true
    return (
      arg0_b.ip_address.toLowerCase().includes(q_lower) ||
      arg0_b.user_email.toLowerCase().includes(q_lower) ||
      arg0_b.user_name.toLowerCase().includes(q_lower) ||
      arg0_b.user_role.toLowerCase().includes(q_lower)
    )
  })

  let state_badge_label = adm.queueStateStandby
  let state_badge_style: React.CSSProperties | undefined = {
    backgroundColor: 'rgba(60, 150, 60, 0.16)',
    borderColor: 'rgba(60, 150, 60, 0.55)',
    color: 'var(--toggled-on-colour)',
  }
  if (cfg.mode === 'off') {
    state_badge_label = adm.queueStateOff
    state_badge_style = undefined
  } else if (cfg.admissions_paused) {
    state_badge_label = adm.queueStatePaused
    state_badge_style = {
      backgroundColor: 'rgba(200, 40, 40, 0.18)',
      borderColor: 'rgba(200, 40, 40, 0.6)',
    }
  } else if (rt.is_load_triggered && cfg.mode === 'auto') {
    state_badge_label = adm.queueStateLoadTriggered
    state_badge_style = {
      backgroundColor: 'rgba(200, 40, 40, 0.18)',
      borderColor: 'rgba(200, 40, 40, 0.6)',
    }
  } else if (snapshot.is_enforcing) {
    state_badge_label = cfg.mode === 'always' ? adm.queueStateEnforced : adm.queueStateCapacityActive
    state_badge_style = {
      backgroundColor: 'rgba(200, 40, 40, 0.18)',
      borderColor: 'rgba(200, 40, 40, 0.6)',
    }
  }

  let http_hot = cfg.auto_trigger_active_http > 0 && rt.active_http >= cfg.auto_trigger_active_http
  let rss_hot = cfg.auto_trigger_rss_mb > 0 && rt.rss_mb >= cfg.auto_trigger_rss_mb

  //Return statement
  return (
    <div id="dataview-admin-queue-panel" className="flex flex-col gap-3">
      {error_msg && (
        <div className="flex items-start gap-2 p-2 border border-primary/60 bg-primary/15 text-xs text-foreground">
          <Icon name="error" className="text-primary shrink-0 mt-0.5" />
          <span>{error_msg}</span>
        </div>
      )}

      {/* Top Live Status & Mode Controls */}
      <div className="p-3 bg-background/70 border border-border space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <Icon name="schedule" className="text-primary shrink-0" />
            <span className="font-bold text-foreground">{adm.queuePanelTitle}</span>
            <span
              id="dataview-admin-queue-state-badge"
              style={state_badge_style}
              className="px-2 py-0.5 text-xs border border-border font-semibold leading-none bg-muted/50 text-foreground"
            >
              {state_badge_label}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">{adm.queueLiveAutoRefresh}</span>
            <OnOffToggle
              id="dataview-admin-queue-autopoll-toggle"
              checked={auto_poll}
              onToggle={set_auto_poll}
              ariaLabel={adm.queueLiveAutoRefresh}
            />
          </div>
        </div>

        {/* Live Telemetry Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <div className="p-2 bg-card border border-border">
            <div className="text-xs text-muted-foreground">{adm.queueStatActiveSlots}</div>
            <div className="text-base font-bold text-foreground tabular-nums">
              {snapshot.active_entries.length} / {cfg.max_active_sessions}
            </div>
            <div className="text-xs text-muted-foreground tabular-nums">
              {formatString(adm.queuePeakLabel, snapshot.counters.peak_active)}
            </div>
          </div>

          <div className="p-2 bg-card border border-border">
            <div className="text-xs text-muted-foreground">{adm.queueStatWaiting}</div>
            <div className={`text-base font-bold tabular-nums ${snapshot.waiting_entries.length > 0 ? 'text-primary' : 'text-foreground'}`}>
              {snapshot.waiting_entries.length}
            </div>
            <div className="text-xs text-muted-foreground tabular-nums">
              {formatString(adm.queuePeakLabel, snapshot.counters.peak_waiting)}
            </div>
          </div>

          <div className="p-2 bg-card border border-border">
            <div className="text-xs text-muted-foreground">{adm.queueStatBypassedAdmins}</div>
            <div style={{ color: 'var(--toggled-on-colour)' }} className="text-base font-bold tabular-nums">
              {snapshot.bypass_entries.length}
            </div>
            <div className="text-xs text-muted-foreground tabular-nums">
              {formatString(adm.queueTotalShort, snapshot.counters.total_bypassed)}
            </div>
          </div>

          <div className="p-2 bg-card border border-border">
            <div className="text-xs text-muted-foreground">{adm.queueStatThroughput}</div>
            <div className="text-base font-bold text-foreground tabular-nums">
              {snapshot.admitted_last_minute} / {cfg.admit_rate_per_minute}
            </div>
            <div className="text-xs text-muted-foreground tabular-nums">
              {formatString(adm.queueTotalShort, snapshot.counters.total_admitted)}
            </div>
          </div>

          <div className="p-2 bg-card border border-border col-span-2 sm:col-span-1">
            <div className="text-xs text-muted-foreground">{adm.queueStatServerLoad}</div>
            <div className="text-xs font-bold tabular-nums flex flex-col gap-0.5 pt-0.5">
              <span className={http_hot ? 'text-primary' : 'text-foreground'}>
                HTTP: {rt.active_http}{cfg.auto_trigger_active_http > 0 ? ` / ${cfg.auto_trigger_active_http}` : ''}
              </span>
              <span className={rss_hot ? 'text-primary' : 'text-foreground'}>
                RSS: {rt.rss_mb} MB
              </span>
            </div>
          </div>
        </div>

        {/* Mode Selector & Quick Emergency Actions */}
        {can_mutate ? (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
            <div className="grid grid-cols-3 gap-0.5 bg-card border border-border p-0.5">
              {(['off', 'auto', 'always'] as QueueMode[]).map((arg0_m) => {
                let label = arg0_m === 'off'
                  ? adm.queueModeOff
                  : (arg0_m === 'always' ? adm.queueModeAlways : adm.queueModeAuto)
                let is_selected = cfg.mode === arg0_m
                return (
                  <button
                    key={arg0_m}
                    id={`dataview-admin-queue-mode-${arg0_m}`}
                    type="button"
                    disabled={is_submitting}
                    onClick={() => void handle_mode_change_async(arg0_m)}
                    className={`h-[var(--ui-control-height-sm)] px-2.5 text-xs font-semibold rounded-none cursor-pointer transition-colors whitespace-nowrap ${
                      is_selected
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
                    }`}
                  >
                    {label}
                  </button>
                )
              })}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <Button
                id="dataview-admin-queue-pause-btn"
                type="button"
                size="sm"
                variant={cfg.admissions_paused ? 'default' : 'outline'}
                data-keep-border="true"
                disabled={is_submitting || cfg.mode === 'off'}
                onClick={() => void handle_toggle_pause_async()}
              >
                <Icon name={cfg.admissions_paused ? 'play_arrow' : 'pause'} className="text-current shrink-0" />
                <span>{cfg.admissions_paused ? adm.queueActionResume : adm.queueActionPause}</span>
              </Button>

              <Button
                id="dataview-admin-queue-admit-next-btn"
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                disabled={is_submitting || snapshot.waiting_entries.length === 0}
                onClick={() => void handle_admit_async({ count: 5 })}
              >
                <Icon name="skip_next" className="text-current shrink-0" />
                <span>{adm.queueActionAdmitNext5}</span>
              </Button>

              <Button
                id="dataview-admin-queue-admit-all-btn"
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                disabled={is_submitting || snapshot.waiting_entries.length === 0}
                onClick={() => void handle_admit_async({ all: true })}
              >
                <Icon name="check_circle" className="text-current shrink-0" />
                <span>{adm.queueActionAdmitAll}</span>
              </Button>

              <Button
                id="dataview-admin-queue-clear-waiting-btn"
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                disabled={is_submitting || snapshot.waiting_entries.length === 0}
                onClick={() => void handle_evict_async({ all_waiting: true })}
              >
                <Icon name="delete_sweep" className="text-current shrink-0" />
                <span>{adm.queueActionClearWaiting}</span>
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-start gap-2 p-2 border border-border bg-card text-xs text-muted-foreground">
            <Icon name="info" className="text-muted-foreground shrink-0 mt-0.5" />
            <span>{adm.queueReadOnlyNotice}</span>
          </div>
        )}

        {/* Owner / Admin Bypass Guarantee Banner */}
        <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-border text-xs text-muted-foreground">
          <div className="flex items-center gap-1.5">
            <Icon name="verified_user" style={{ color: 'var(--toggled-on-colour)' }} className="shrink-0" />
            <span>{adm.queueBypassPolicyNote}</span>
          </div>
          <button
            id="dataview-admin-queue-toggle-config"
            type="button"
            data-keep-border="true"
            onClick={() => set_config_expanded((arg0_prev) => !arg0_prev)}
            className="h-[var(--ui-control-height-sm)] px-2.5 border border-border bg-card text-xs font-semibold text-foreground hover:bg-muted/40 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <Icon name="tune" className="text-current shrink-0" />
            <span>{adm.queueConfigTitle}</span>
            <Icon name={config_expanded ? 'expand_less' : 'expand_more'} className="text-current shrink-0" />
          </button>
        </div>
      </div>

      {/* Collapsible Queue Configuration Form */}
      {config_expanded && (
        <AdminQueueConfigForm
          canMutate={can_mutate}
          config={cfg}
          hasCustomOverride={snapshot.has_custom_override}
          isSubmitting={is_submitting}
          onResetDefaultsAsync={handle_reset_defaults_async}
          onSaveConfigAsync={(arg0_patch) => run_config_patch_async(arg0_patch, adm.queueConfigSavedSuccess)}
        />
      )}

      {/* Live Visitor Pools Sub-Tabs & Search */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="grid grid-cols-3 gap-0.5 bg-background/80 border border-border p-0.5">
            <button
              id="dataview-admin-queue-pool-waiting"
              type="button"
              onClick={() => set_active_pool('waiting')}
              className={`h-[var(--ui-control-height-sm)] px-2.5 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                active_pool === 'waiting'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
            >
              <span>{adm.queuePoolWaiting}</span>
              <span className="tabular-nums">({snapshot.waiting_entries.length})</span>
            </button>
            <button
              id="dataview-admin-queue-pool-active"
              type="button"
              onClick={() => set_active_pool('active')}
              className={`h-[var(--ui-control-height-sm)] px-2.5 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                active_pool === 'active'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
            >
              <span>{adm.queuePoolActive}</span>
              <span className="tabular-nums">({snapshot.active_entries.length})</span>
            </button>
            <button
              id="dataview-admin-queue-pool-bypass"
              type="button"
              onClick={() => set_active_pool('bypass')}
              className={`h-[var(--ui-control-height-sm)] px-2.5 text-xs font-semibold rounded-none inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                active_pool === 'bypass'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
            >
              <span>{adm.queuePoolBypass}</span>
              <span className="tabular-nums">({snapshot.bypass_entries.length})</span>
            </button>
          </div>

          <div className="flex items-center gap-2 flex-1 sm:max-w-[320px]">
            <div className="relative flex-1">
              <Input
                type="text"
                placeholder={adm.queueSearchPlaceholder}
                value={search_q}
                onChange={(arg0_e) => set_search_q(arg0_e.target.value)}
                className="pl-7"
              />
              <Icon name="search" className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
            </div>
            {active_pool === 'active' && can_mutate && snapshot.active_entries.length > 0 && (
              <Button
                id="dataview-admin-queue-evict-all-active-btn"
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                disabled={is_submitting}
                onClick={() => void handle_evict_async({ all_active: true })}
                className="shrink-0"
              >
                <Icon name="exit_to_app" className="text-current shrink-0" />
                <span>{adm.queueActionEvictAll}</span>
              </Button>
            )}
          </div>
        </div>

        {/* Waiting Queue List */}
        {active_pool === 'waiting' && (
          filtered_waiting.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground border border-dashed border-border">
              {adm.queueEmptyWaiting}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {filtered_waiting.map((arg0_w) => (
                <div
                  key={arg0_w.ticket_id}
                  data-queue-waiting-ticket={arg0_w.ticket_id}
                  className="p-2.5 bg-background/60 border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-1.5 py-0.5 text-xs bg-primary text-primary-foreground font-bold leading-none tabular-nums">
                        #{arg0_w.position}
                      </span>
                      <span className="font-bold text-foreground truncate">
                        {arg0_w.user_name ? arg0_w.user_name : (
                          arg0_w.user_email ? (
                            <SensitiveBlackout active={blackout_sensitive} kind="email" label={adm.blackoutRedacted}>
                              {arg0_w.user_email}
                            </SensitiveBlackout>
                          ) : adm.queueGuestLabel
                        )}
                      </span>
                      {arg0_w.user_role && (
                        <span className="px-1.5 py-0.5 text-xs border border-border bg-card text-muted-foreground font-semibold leading-none">
                          {resolveRoleDisplayLabel(arg0_w.user_role, t, roles_map)}
                        </span>
                      )}
                      {arg0_w.priority > 0 && (
                        <span
                          style={{
                            backgroundColor: 'rgba(60, 150, 60, 0.16)',
                            borderColor: 'rgba(60, 150, 60, 0.55)',
                            color: 'var(--toggled-on-colour)',
                          }}
                          className="px-1.5 py-0.5 text-xs border font-semibold leading-none"
                        >
                          {adm.queuePriorityBadge}
                        </span>
                      )}
                      <SensitiveBlackout active={blackout_sensitive} kind="ip" label={adm.blackoutRedacted}>
                        <code className="px-1.5 py-0.5 bg-card border border-border text-foreground">
                          {arg0_w.ip_address}
                        </code>
                      </SensitiveBlackout>
                    </div>
                    <div className="text-xs text-muted-foreground flex items-center gap-2 flex-wrap">
                      {arg0_w.user_email && (
                        <SensitiveBlackout active={blackout_sensitive} kind="email" label={adm.blackoutRedacted}>
                          <span>{arg0_w.user_email}</span>
                        </SensitiveBlackout>
                      )}
                      <span>{formatString(adm.queueWaitingForLabel, formatShortDuration(arg0_w.wait_seconds))}</span>
                      <span>·</span>
                      <span className="truncate max-w-[240px]">{arg0_w.target_path}</span>
                      <span>·</span>
                      <SensitiveBlackout active={blackout_sensitive} kind="session" label={adm.blackoutRedacted}>
                        <code>{arg0_w.ticket_id.slice(0, 10)}</code>
                      </SensitiveBlackout>
                    </div>
                  </div>

                  {can_mutate && (
                    <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy_ticket === arg0_w.ticket_id || is_submitting}
                        onClick={() => void handle_admit_async({ ticket_id: arg0_w.ticket_id })}
                      >
                        <Icon name="check" className="text-current shrink-0" />
                        <span>{adm.queueActionAdmitNow}</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-keep-border="true"
                        disabled={busy_ticket === arg0_w.ticket_id || is_submitting}
                        onClick={() => void handle_prioritise_async(arg0_w.ticket_id)}
                        title={adm.queueActionPrioritise}
                      >
                        <Icon name="arrow_upward" className="text-current shrink-0" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-keep-border="true"
                        disabled={busy_ticket === arg0_w.ticket_id || is_submitting}
                        onClick={() => void handle_evict_async({ scope: 'waiting', ticket_id: arg0_w.ticket_id })}
                        title={adm.queueActionRemove}
                      >
                        <Icon name="delete" className="text-current shrink-0" />
                      </Button>
                      {arg0_w.ip_address && arg0_w.ip_address !== 'unknown' && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-keep-border="true"
                          onClick={() => on_quick_ip_action(arg0_w.ip_address, 'ban', 'High-traffic queue flood')}
                          title={adm.actionBanIp}
                        >
                          <Icon name="lock" className="text-current shrink-0" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )
        )}

        {/* Active Visitor Slots List */}
        {active_pool === 'active' && (
          filtered_active.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground border border-dashed border-border">
              {adm.queueEmptyActive}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {filtered_active.map((arg0_a) => (
                <div
                  key={arg0_a.ticket_id}
                  data-queue-active-ticket={arg0_a.ticket_id}
                  className="p-2.5 bg-background/60 border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-foreground truncate">
                        {arg0_a.user_name ? arg0_a.user_name : (
                          arg0_a.user_email ? (
                            <SensitiveBlackout active={blackout_sensitive} kind="email" label={adm.blackoutRedacted}>
                              {arg0_a.user_email}
                            </SensitiveBlackout>
                          ) : adm.queueGuestLabel
                        )}
                      </span>
                      {arg0_a.user_role && (
                        <span className="px-1.5 py-0.5 text-xs border border-border bg-card text-muted-foreground font-semibold leading-none">
                          {resolveRoleDisplayLabel(arg0_a.user_role, t, roles_map)}
                        </span>
                      )}
                      {arg0_a.admitted_by === 'manual' && (
                        <span
                          style={{
                            backgroundColor: 'rgba(60, 150, 60, 0.16)',
                            borderColor: 'rgba(60, 150, 60, 0.55)',
                            color: 'var(--toggled-on-colour)',
                          }}
                          className="px-1.5 py-0.5 text-xs border font-semibold leading-none"
                        >
                          {adm.queueManualAdmitBadge}
                        </span>
                      )}
                      <SensitiveBlackout active={blackout_sensitive} kind="ip" label={adm.blackoutRedacted}>
                        <code className="px-1.5 py-0.5 bg-card border border-border text-foreground">
                          {arg0_a.ip_address}
                        </code>
                      </SensitiveBlackout>
                    </div>
                    <div className="text-xs text-muted-foreground flex items-center gap-2 flex-wrap">
                      {arg0_a.user_email && (
                        <SensitiveBlackout active={blackout_sensitive} kind="email" label={adm.blackoutRedacted}>
                          <span>{arg0_a.user_email}</span>
                        </SensitiveBlackout>
                      )}
                      <SensitiveBlackout active={blackout_sensitive} kind="session" label={adm.blackoutRedacted}>
                        <span>
                          {formatString(adm.queueActiveDurationLabel, formatShortDuration(arg0_a.active_seconds))} · {formatString(adm.queueIdleLabel, formatShortDuration(arg0_a.idle_seconds))} · {formatString(adm.queueRequestsLabel, arg0_a.request_count)}
                        </span>
                      </SensitiveBlackout>
                    </div>
                  </div>

                  {can_mutate && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-keep-border="true"
                        disabled={busy_ticket === arg0_a.ticket_id || is_submitting}
                        onClick={() => void handle_evict_async({ scope: 'active', ticket_id: arg0_a.ticket_id })}
                      >
                        <Icon name="exit_to_app" className="text-current shrink-0" />
                        <span>{adm.queueActionEvict}</span>
                      </Button>
                      {arg0_a.ip_address && arg0_a.ip_address !== 'unknown' && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-keep-border="true"
                          onClick={() => on_quick_ip_action(arg0_a.ip_address, 'ban', 'Active slot abuse')}
                          title={adm.actionBanIp}
                        >
                          <Icon name="lock" className="text-current shrink-0" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )
        )}

        {/* Bypassed Owners & Admins List */}
        {active_pool === 'bypass' && (
          filtered_bypass.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground border border-dashed border-border">
              {adm.queueEmptyBypass}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {filtered_bypass.map((arg0_b) => {
                let reason_label = arg0_b.bypass_reason === 'owner'
                  ? adm.queueBypassReasonOwner
                  : (arg0_b.bypass_reason === 'admin' ? adm.queueBypassReasonAdmin : adm.queueBypassReasonPerm)
                return (
                  <div
                    key={arg0_b.user_id}
                    data-queue-bypass-user={arg0_b.user_email}
                    className="p-2.5 bg-background/60 border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-foreground truncate">{arg0_b.user_name}</span>
                        <span className="px-1.5 py-0.5 text-xs bg-primary text-primary-foreground font-semibold leading-none">
                          {resolveRoleDisplayLabel(arg0_b.user_role, t, roles_map)}
                        </span>
                        <span
                          style={{
                            backgroundColor: 'rgba(60, 150, 60, 0.16)',
                            borderColor: 'rgba(60, 150, 60, 0.55)',
                            color: 'var(--toggled-on-colour)',
                          }}
                          className="px-1.5 py-0.5 text-xs border font-semibold leading-none"
                        >
                          {reason_label}
                        </span>
                        <SensitiveBlackout active={blackout_sensitive} kind="ip" label={adm.blackoutRedacted}>
                          <code className="px-1.5 py-0.5 bg-card border border-border text-foreground">
                            {arg0_b.ip_address}
                          </code>
                        </SensitiveBlackout>
                      </div>
                      <div className="text-xs text-muted-foreground flex items-center gap-2 flex-wrap">
                        <SensitiveBlackout active={blackout_sensitive} kind="email" label={adm.blackoutRedacted}>
                          <span>{arg0_b.user_email}</span>
                        </SensitiveBlackout>
                        <span>·</span>
                        <SensitiveBlackout active={blackout_sensitive} kind="session" label={adm.blackoutRedacted}>
                          <span>
                            {formatString(adm.queueIdleLabel, formatShortDuration(arg0_b.idle_seconds))} · {formatString(adm.queueRequestsLabel, arg0_b.request_count)}
                          </span>
                        </SensitiveBlackout>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )
        )}
      </div>
    </div>
  )
}

export default AdminQueuePanel
