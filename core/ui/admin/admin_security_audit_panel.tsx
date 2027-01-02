/**
 * Live server traffic/security telemetry and immutable moderation audit log panel.
 *
 * Designed as the foundation for ongoing DDoS response, traffic load supervision,
 * and administrative accountability.
 *
 * @module core/ui/admin/admin_security_audit_panel
 */

import React from 'react'
import {
  sortAdminRolesList,
  type AdminAuditLogItem,
  type AdminOverviewStats,
  type AdminRoleDefinition,
  type AdminRuntimeMetrics,
} from '@framework/auth/admin_client'
import { useLocalisation } from '@localisation'
import { resolveRoleDisplayLabel } from '@ui/account/account_messages'
import { SensitiveBlackout, SensitiveText } from './admin_sensitive_blackout'

export interface AdminSecurityAuditPanelProps {
  auditEntries: AdminAuditLogItem[]
  blackoutSensitive?: boolean
  roles?: Record<string, AdminRoleDefinition>
  runtime: AdminRuntimeMetrics | null
  stats: AdminOverviewStats | null
}


/**
 * Formats an uptime duration in seconds into a concise human-readable string (`Xd Xh Xm`).
 *
 * @param {number} arg0_seconds
 *
 * @returns {string}
 */
function formatUptime (arg0_seconds: number): string {
  //Convert from parameters
  let total = Math.max(0, Math.floor(arg0_seconds || 0))

  //Declare local instance variables
  let days = Math.floor(total/86400)
  let hours = Math.floor((total % 86400)/3600)
  let mins = Math.floor((total % 3600)/60)
  let secs = total % 60

  //Function body
  if (days > 0)
    return `${days}d ${hours}h ${mins}m`
  if (hours > 0)
    return `${hours}h ${mins}m`
  if (mins > 0)
    return `${mins}m ${secs}s`

  //Return statement
  return `${secs}s`
}


/**
 * Formats an epoch timestamp into a precise GMT+0 ISO-like date/time string.
 *
 * @param {number} arg0_epoch_ms
 *
 * @returns {string}
 */
function formatAuditTimestampGmt (arg0_epoch_ms: number): string {
  //Convert from parameters
  let epoch_ms = arg0_epoch_ms

  //Guard clauses
  if (!Number.isFinite(epoch_ms) || epoch_ms <= 0)
    return '-'

  //Return statement
  return `${new Date(epoch_ms).toISOString().replace('T', ' ').slice(0, 19)} GMT+0`
}


/**
 * Renders live server security/traffic telemetry cards and the recent audit log.
 *
 * @param {AdminSecurityAuditPanelProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AdminSecurityAuditPanel: React.FC<AdminSecurityAuditPanelProps> = function (arg0_props) {
  //Convert from parameters
  let audit_entries = arg0_props.auditEntries
  let blackout_sensitive = Boolean(arg0_props.blackoutSensitive)
  let roles_map = arg0_props.roles || {}
  let runtime = arg0_props.runtime
  let stats = arg0_props.stats

  //Declare local instance variables
  let { t } = useLocalisation()
  let adm = t.admin!
  let role_count_keys = (() => {
    let ordered = sortAdminRolesList(roles_map)
      .filter((arg0_r) => arg0_r.id !== 'default')
      .map((arg0_r) => arg0_r.id)
    if (ordered.length > 0)
      return ordered
    return ['owner', 'member']
  })()

  //Return statement
  return (
    <div className="flex flex-col gap-3">
      {/* Live Runtime & Traffic Telemetry */}
      <div className="space-y-2">
        <div className="text-xs font-bold text-foreground uppercase tracking-wider">
          {adm.runtimeTitle}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="p-2.5 bg-background/70 border border-border">
            <div className="text-xs text-muted-foreground">{adm.runtimeActiveHttp}</div>
            <div className="text-base font-bold text-foreground">{runtime ? runtime.active_http : '-'}</div>
          </div>
          <div className="p-2.5 bg-background/70 border border-border">
            <div className="text-xs text-muted-foreground">{adm.runtimeActiveDiskIo}</div>
            <div className="text-base font-bold text-foreground">{runtime ? runtime.active_disk_io : '-'}</div>
          </div>
          <div className="p-2.5 bg-background/70 border border-border">
            <div className="text-xs text-muted-foreground">{adm.runtimeMemory}</div>
            <div className="text-base font-bold text-foreground">{runtime ? `${runtime.rss_mb} MB` : '-'}</div>
          </div>
          <div className="p-2.5 bg-background/70 border border-border">
            <div className="text-xs text-muted-foreground">{adm.runtimeUptime}</div>
            <div className="text-base font-bold text-foreground">{runtime ? formatUptime(runtime.uptime_s) : '-'}</div>
          </div>
        </div>
        {stats && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {role_count_keys.map((arg0_rk) => (
              <div key={arg0_rk} className="p-2 bg-background/50 border border-border text-xs text-muted-foreground flex items-center justify-between gap-2">
                <span className="truncate">{resolveRoleDisplayLabel(arg0_rk, t, roles_map)}</span>
                <strong className="text-foreground shrink-0">{stats.role_counts[arg0_rk] || 0}</strong>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Audit Log */}
      <div className="space-y-2 pt-2 border-t border-border">
        <div className="text-xs font-bold text-foreground uppercase tracking-wider">
          {adm.auditTitle}
        </div>
        {audit_entries.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground border border-dashed border-border">
            {adm.auditEmpty}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {audit_entries.map((arg0_entry) => (
              <div
                key={arg0_entry.id}
                className="p-2 bg-background/60 border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  <code className="px-1.5 py-0.5 bg-card border border-border text-foreground font-semibold shrink-0">
                    {arg0_entry.action}
                  </code>
                  <span className="text-foreground truncate">
                    <SensitiveText active={blackout_sensitive} label={adm.blackoutRedacted} text={arg0_entry.summary} />
                  </span>
                </div>
                <div className="text-muted-foreground shrink-0 flex items-center gap-2">
                  <SensitiveBlackout active={blackout_sensitive} kind="email" label={adm.blackoutRedacted}>
                    <span>{arg0_entry.actor_email}</span>
                  </SensitiveBlackout>
                  <span>·</span>
                  <span>{formatAuditTimestampGmt(arg0_entry.created_at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
