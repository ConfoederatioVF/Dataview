/**
 * IP Moderation panel (IP Bans & IP Delistings) supporting exact IPv4/IPv6 and
 * CIDR ranges, expiry durations, hit counters, and instant rule lifting.
 *
 * @module core/ui/admin/admin_ip_rules_panel
 */

import React, { useState } from 'react'
import {
  createAdminIpRuleAsync,
  deleteAdminIpRuleAsync,
  type AdminActorCapabilities,
  type AdminIpRuleItem,
  type AdminIpRuleType,
} from '@framework/auth/admin_client'
import { useLocalisation } from '@localisation'
import { formatAccountDateGmt } from '@ui/account/account_messages'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { Input } from '@ui/components/input'
import { Label } from '@ui/components/label'
import { SensitiveBlackout, SensitiveText } from './admin_sensitive_blackout'

export interface AdminIpRulesPanelProps {
  actorCapabilities: AdminActorCapabilities
  blackoutSensitive?: boolean
  currentActorIp: string
  draftPrefill?: { ip: string; reason: string; ruleType: AdminIpRuleType } | null
  onChangedAsync: (arg0_message: string) => Promise<void>
  onClearDraftPrefill: () => void
  rules: AdminIpRuleItem[]
}


/**
 * Renders the IP Bans & IP Delistings management console.
 *
 * @param {AdminIpRulesPanelProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AdminIpRulesPanel: React.FC<AdminIpRulesPanelProps> = function (arg0_props) {
  //Convert from parameters
  let actor_caps = arg0_props.actorCapabilities
  let blackout_sensitive = Boolean(arg0_props.blackoutSensitive)
  let current_actor_ip = arg0_props.currentActorIp
  let draft_prefill = arg0_props.draftPrefill || null
  let on_changed_async = arg0_props.onChangedAsync
  let on_clear_draft_prefill = arg0_props.onClearDraftPrefill
  let rules = arg0_props.rules

  //Declare local instance variables
  let { formatString, locale, t } = useLocalisation()
  let adm = t.admin!
  let [busy_id, set_busy_id] = useState<string | null>(null)
  let [duration_hours, set_duration_hours] = useState<string>('')
  let [error_msg, set_error_msg] = useState<string>('')
  let [filter_q, set_filter_q] = useState<string>('')
  let [filter_type, set_filter_type] = useState<'' | AdminIpRuleType>('')
  let [ip_draft, set_ip_draft] = useState<string | null>(null)
  let [is_submitting, set_is_submitting] = useState<boolean>(false)
  let [reason_draft, set_reason_draft] = useState<string | null>(null)
  let [rule_type_draft, set_rule_type_draft] = useState<AdminIpRuleType | null>(null)

  let effective_ip = (ip_draft !== null) ? ip_draft : (draft_prefill?.ip || '')
  let effective_reason = (reason_draft !== null) ? reason_draft : (draft_prefill?.reason || '')
  let effective_rule_type: AdminIpRuleType = (rule_type_draft !== null)
    ? rule_type_draft
    : (draft_prefill?.ruleType || 'ban')
  let can_mutate = actor_caps.can_manage_moderation || actor_caps.can_manage_security

  let filtered_rules = rules.filter((arg0_r) => {
    if (filter_type && arg0_r.rule_type !== filter_type)
      return false
    let q = filter_q.trim().toLowerCase()
    if (!q)
      return true
    return arg0_r.ip_pattern.toLowerCase().includes(q) || arg0_r.reason.toLowerCase().includes(q)
  })

  //Function body
  let handle_add_rule = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (is_submitting || !can_mutate)
      return
    set_error_msg('')
    set_is_submitting(true)
    try {
      let res = await createAdminIpRuleAsync({
        duration_hours: duration_hours ? Number(duration_hours) : null,
        ip_pattern: effective_ip.trim(),
        reason: effective_reason.trim(),
        rule_type: effective_rule_type,
      })
      if (!res.ok) {
        set_error_msg(res.error || 'Failed to add IP rule.')
        return
      }
      set_ip_draft('')
      set_reason_draft('')
      set_rule_type_draft(null)
      set_duration_hours('')
      on_clear_draft_prefill()
      await on_changed_async(`${effective_rule_type === 'ban' ? adm.banBadge : adm.delistBadge}: ${res.rule?.ip_pattern || effective_ip.trim()}`)
    } finally {
      set_is_submitting(false)
    }
  }

  let handle_lift_rule = async (arg0_rule: AdminIpRuleItem) => {
    if (!can_mutate)
      return
    set_busy_id(arg0_rule.id)
    set_error_msg('')
    try {
      let res = await deleteAdminIpRuleAsync(arg0_rule.id)
      if (!res.ok) {
        set_error_msg(res.error || 'Failed to lift IP rule.')
        return
      }
      await on_changed_async(`${adm.actionLiftRule}: ${arg0_rule.ip_pattern}`)
    } finally {
      set_busy_id(null)
    }
  }

  //Return statement
  return (
    <div className="flex flex-col gap-3">
      {/* Create IP Ban / IP Delist Form */}
      {can_mutate && (
        <form
          id="dataview-admin-ip-form"
          onSubmit={(arg0_e) => void handle_add_rule(arg0_e)}
          className="p-3 bg-background/70 border border-border space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-bold text-foreground">{adm.ipAddButton}</span>
            {current_actor_ip && (
              <span className="text-xs text-muted-foreground">
                <SensitiveText
                  active={blackout_sensitive}
                  label={adm.blackoutRedacted}
                  text={formatString(adm.yourCurrentIp, current_actor_ip)}
                />
              </span>
            )}
          </div>

          {error_msg && (
            <div className="flex items-start gap-2 p-2 border border-primary/60 bg-primary/15 text-xs text-foreground">
              <Icon name="error" className="text-primary shrink-0 mt-0.5" />
              <span>{error_msg}</span>
            </div>
          )}

          {/* Mode Toggle: Ban vs Delist */}
          <div className="space-y-1">
            <Label>{adm.ipRuleTypeLabel}</Label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 bg-card border border-border p-0.5">
              <button
                id="dataview-admin-ip-mode-ban"
                type="button"
                onClick={() => set_rule_type_draft('ban')}
                className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                  effective_rule_type === 'ban'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
                }`}
              >
                <Icon name="lock" className="text-current shrink-0" />
                <span>{adm.ipRuleTypeBan}</span>
              </button>
              <button
                id="dataview-admin-ip-mode-delist"
                type="button"
                onClick={() => set_rule_type_draft('delist')}
                className={`h-[var(--ui-control-height-sm)] px-2 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                  effective_rule_type === 'delist'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
                }`}
              >
                <Icon name="warning" className="text-current shrink-0" />
                <span>{adm.ipRuleTypeDelist}</span>
              </button>
            </div>
            <p className="m-0 text-xs text-muted-foreground leading-snug">
              {effective_rule_type === 'ban' ? adm.banDesc : adm.delistDesc}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="space-y-1">
              <Label htmlFor="dataview-admin-ip-pattern">{adm.ipPatternLabel}</Label>
              <Input
                id="dataview-admin-ip-pattern"
                type="text"
                required
                placeholder={adm.ipPatternPlaceholder}
                value={effective_ip}
                onChange={(arg0_e) => set_ip_draft(arg0_e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="dataview-admin-ip-duration">{adm.durationLabel}</Label>
              <select
                id="dataview-admin-ip-duration"
                value={duration_hours}
                onChange={(arg0_e) => set_duration_hours(arg0_e.target.value)}
                className="h-[var(--ui-control-height)] w-full rounded-none border border-input bg-background px-2 text-xs text-foreground"
              >
                <option value="">{adm.durationPermanent}</option>
                <option value="1">{adm.duration1h}</option>
                <option value="24">{adm.duration24h}</option>
                <option value="168">{adm.duration7d}</option>
                <option value="720">{adm.duration30d}</option>
              </select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="dataview-admin-ip-reason">{adm.reasonLabel}</Label>
              <Input
                id="dataview-admin-ip-reason"
                type="text"
                placeholder={adm.ipReasonPlaceholder}
                value={effective_reason}
                onChange={(arg0_e) => set_reason_draft(arg0_e.target.value)}
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button id="dataview-admin-ip-submit" type="submit" size="sm" disabled={is_submitting || !effective_ip.trim()}>
              <Icon name="add" className="text-current shrink-0" />
              <span>{adm.ipAddButton}</span>
            </Button>
          </div>
        </form>
      )}

      {/* Filter Bar */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Input
            type="text"
            placeholder={adm.ipSearchPlaceholder}
            value={filter_q}
            onChange={(arg0_e) => set_filter_q(arg0_e.target.value)}
            className="pl-7"
          />
          <Icon name="search" className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
        </div>
        <select
          value={filter_type}
          onChange={(arg0_e) => set_filter_type(arg0_e.target.value as '' | AdminIpRuleType)}
          className="h-[var(--ui-control-height)] rounded-none border border-input bg-background px-2 text-xs text-foreground"
        >
          <option value="">{adm.allRules}</option>
          <option value="ban">{adm.banBadge}</option>
          <option value="delist">{adm.delistBadge}</option>
        </select>
      </div>

      {/* Rules List */}
      {filtered_rules.length === 0 ? (
        <div className="p-6 text-center text-xs text-muted-foreground border border-dashed border-border">
          {adm.ipEmpty}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {filtered_rules.map((arg0_rule) => (
            <div
              key={arg0_rule.id}
              data-admin-ip-rule={arg0_rule.ip_pattern}
              className="p-2.5 bg-background/60 border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <SensitiveBlackout active={blackout_sensitive} kind="ip" label={adm.blackoutRedacted}>
                    <code className="px-1.5 py-0.5 bg-card border border-border font-bold text-foreground select-all">
                      {arg0_rule.ip_pattern}
                    </code>
                  </SensitiveBlackout>
                  <span
                    className={`px-1.5 py-0.5 text-xs border font-semibold leading-none ${
                      arg0_rule.rule_type === 'ban'
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-muted text-foreground border-border'
                    }`}
                  >
                    {arg0_rule.rule_type === 'ban' ? adm.banBadge : adm.delistBadge}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {formatString(adm.hitsLabel, arg0_rule.hit_count)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {arg0_rule.expires_at ? formatAccountDateGmt(arg0_rule.expires_at, locale) : adm.expiresNever}
                  </span>
                </div>
                <div className="text-xs text-muted-foreground flex items-center gap-2 flex-wrap">
                  {arg0_rule.reason && (
                    <span className="text-foreground/85">
                      <SensitiveText active={blackout_sensitive} label={adm.blackoutRedacted} text={arg0_rule.reason} />
                    </span>
                  )}
                  {arg0_rule.created_by_email && (
                    <span className="inline-flex items-center gap-1">
                      <span>·</span>
                      <SensitiveBlackout active={blackout_sensitive} kind="email" label={adm.blackoutRedacted}>
                        <span>{arg0_rule.created_by_email}</span>
                      </SensitiveBlackout>
                    </span>
                  )}
                  <span>· {formatAccountDateGmt(arg0_rule.created_at, locale)}</span>
                </div>
              </div>

              {can_mutate && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-keep-border="true"
                  disabled={busy_id === arg0_rule.id}
                  onClick={() => void handle_lift_rule(arg0_rule)}
                  className="shrink-0"
                >
                  <Icon name="delete" className="text-current shrink-0" />
                  <span>{adm.actionLiftRule}</span>
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
