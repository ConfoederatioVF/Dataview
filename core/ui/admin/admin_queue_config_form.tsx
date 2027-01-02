/**
 * Load-queue capacity, load-trigger threshold, and waiting-room configuration form
 * rendered inside the Administration Panel's Load Queue tab.
 *
 * Uses Dataview's shared `<NumberInput>` primitive for all numeric thresholds.
 *
 * @module core/ui/admin/admin_queue_config_form
 */

import React, { useMemo, useState } from 'react'
import type { QueueConfig } from '@framework/auth/admin_client'
import { useLocalisation } from '@localisation'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import { Input } from '@ui/components/input'
import { Label } from '@ui/components/label'
import { NumberInput } from '@ui/components/number_input'

export interface AdminQueueConfigFormProps {
  canMutate: boolean
  config: QueueConfig
  hasCustomOverride: boolean
  isSubmitting: boolean
  onResetDefaultsAsync: () => Promise<void>
  onSaveConfigAsync: (arg0_patch: Partial<QueueConfig>) => Promise<void>
}

interface QueueConfigDraft {
  active_session_ttl_seconds: string
  admit_rate_per_minute: string
  auto_trigger_active_http: string
  auto_trigger_rss_mb: string
  custom_message: string
  max_active_sessions: string
  max_queue_size: string
  poll_interval_seconds: string
  waiting_heartbeat_timeout_seconds: string
}


/**
 * Builds a string-backed form draft from a canonical `QueueConfig` object.
 *
 * @param {QueueConfig} arg0_cfg
 *
 * @returns {QueueConfigDraft}
 */
function toConfigDraft (arg0_cfg: QueueConfig): QueueConfigDraft {
  //Convert from parameters
  let cfg = arg0_cfg

  //Return statement
  return {
    active_session_ttl_seconds: String(cfg.active_session_ttl_seconds),
    admit_rate_per_minute: String(cfg.admit_rate_per_minute),
    auto_trigger_active_http: String(cfg.auto_trigger_active_http),
    auto_trigger_rss_mb: String(cfg.auto_trigger_rss_mb),
    custom_message: cfg.custom_message || '',
    max_active_sessions: String(cfg.max_active_sessions),
    max_queue_size: String(cfg.max_queue_size),
    poll_interval_seconds: String(cfg.poll_interval_seconds),
    waiting_heartbeat_timeout_seconds: String(cfg.waiting_heartbeat_timeout_seconds),
  }
}


/**
 * Renders the editable queue capacity, threshold, timeout, and waiting-room message form.
 *
 * @param {AdminQueueConfigFormProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let AdminQueueConfigForm: React.FC<AdminQueueConfigFormProps> = function (arg0_props) {
  //Convert from parameters
  let can_mutate = arg0_props.canMutate
  let config = arg0_props.config
  let has_custom_override = arg0_props.hasCustomOverride
  let is_submitting = arg0_props.isSubmitting
  let on_reset_defaults_async = arg0_props.onResetDefaultsAsync
  let on_save_config_async = arg0_props.onSaveConfigAsync

  //Declare local instance variables
  let { t } = useLocalisation()
  let adm = t.admin!
  let [draft, set_draft] = useState<QueueConfigDraft | null>(null)

  let current_draft = useMemo<QueueConfigDraft>(
    () => draft || toConfigDraft(config),
    [config, draft]
  )

  let is_dirty = useMemo<boolean>(() => {
    if (!draft)
      return false
    let base = toConfigDraft(config)
    return (
      draft.max_active_sessions !== base.max_active_sessions ||
      draft.max_queue_size !== base.max_queue_size ||
      draft.admit_rate_per_minute !== base.admit_rate_per_minute ||
      draft.active_session_ttl_seconds !== base.active_session_ttl_seconds ||
      draft.waiting_heartbeat_timeout_seconds !== base.waiting_heartbeat_timeout_seconds ||
      draft.poll_interval_seconds !== base.poll_interval_seconds ||
      draft.auto_trigger_active_http !== base.auto_trigger_active_http ||
      draft.auto_trigger_rss_mb !== base.auto_trigger_rss_mb ||
      draft.custom_message.trim() !== base.custom_message.trim()
    )
  }, [config, draft])

  //Function body
  let patch_field = (arg0_key: keyof QueueConfigDraft, arg1_value: string) => {
    set_draft((arg0_prev) => ({
      ...(arg0_prev || toConfigDraft(config)),
      [arg0_key]: arg1_value,
    }))
  }

  let handle_submit_async = async (arg0_e: React.FormEvent) => {
    arg0_e.preventDefault()
    if (!can_mutate || is_submitting)
      return

    let parseNum = (arg0_raw: string, arg1_fallback: number): number => {
      let n = Number(arg0_raw)
      return Number.isFinite(n) ? Math.trunc(n) : arg1_fallback
    }

    await on_save_config_async({
      active_session_ttl_seconds: parseNum(current_draft.active_session_ttl_seconds, config.active_session_ttl_seconds),
      admit_rate_per_minute: parseNum(current_draft.admit_rate_per_minute, config.admit_rate_per_minute),
      auto_trigger_active_http: parseNum(current_draft.auto_trigger_active_http, config.auto_trigger_active_http),
      auto_trigger_rss_mb: parseNum(current_draft.auto_trigger_rss_mb, config.auto_trigger_rss_mb),
      custom_message: current_draft.custom_message.trim(),
      max_active_sessions: parseNum(current_draft.max_active_sessions, config.max_active_sessions),
      max_queue_size: parseNum(current_draft.max_queue_size, config.max_queue_size),
      poll_interval_seconds: parseNum(current_draft.poll_interval_seconds, config.poll_interval_seconds),
      waiting_heartbeat_timeout_seconds: parseNum(current_draft.waiting_heartbeat_timeout_seconds, config.waiting_heartbeat_timeout_seconds),
    })
    set_draft(null)
  }

  let handle_reset_async = async () => {
    if (!can_mutate || is_submitting)
      return
    await on_reset_defaults_async()
    set_draft(null)
  }

  //Return statement
  return (
    <form
      id="dataview-admin-queue-config-form"
      onSubmit={(arg0_e) => void handle_submit_async(arg0_e)}
      className="p-3 bg-background/70 border border-border space-y-3"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
          <Icon name="tune" className="text-primary shrink-0" />
          <span className="text-xs font-bold text-foreground uppercase tracking-wider">
            {adm.queueConfigTitle}
          </span>
          {has_custom_override && (
            <span className="px-1.5 py-0.5 text-xs bg-primary/15 text-foreground border border-primary/50 font-semibold leading-none">
              {adm.roleBadgeModified}
            </span>
          )}
        </div>

        {can_mutate && (
          <div className="flex items-center gap-1.5">
            {is_dirty && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                disabled={is_submitting}
                onClick={() => set_draft(null)}
              >
                {adm.roleDiscardChanges}
              </Button>
            )}
            {has_custom_override && (
              <Button
                id="dataview-admin-queue-reset-btn"
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                disabled={is_submitting}
                onClick={() => void handle_reset_async()}
              >
                <Icon name="restart_alt" className="text-current shrink-0" />
                <span>{adm.roleResetDefaults}</span>
              </Button>
            )}
            <Button
              id="dataview-admin-queue-save-btn"
              type="submit"
              size="sm"
              disabled={is_submitting || !is_dirty}
            >
              <Icon name="check" className="text-current shrink-0" />
              <span>{adm.actionSave}</span>
            </Button>
          </div>
        )}
      </div>

      {/* Capacity & Pacing */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        <div className="space-y-1">
          <Label htmlFor="dataview-admin-queue-max-active">{adm.queueMaxActiveLabel}</Label>
          <NumberInput
            id="dataview-admin-queue-max-active"
            min={0}
            max={100000}
            step={5}
            disabled={!can_mutate || is_submitting}
            value={current_draft.max_active_sessions}
            onChange={(arg0_v) => patch_field('max_active_sessions', arg0_v)}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="dataview-admin-queue-max-waiting">{adm.queueMaxWaitingLabel}</Label>
          <NumberInput
            id="dataview-admin-queue-max-waiting"
            min={1}
            max={100000}
            step={50}
            disabled={!can_mutate || is_submitting}
            value={current_draft.max_queue_size}
            onChange={(arg0_v) => patch_field('max_queue_size', arg0_v)}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="dataview-admin-queue-admit-rate">{adm.queueAdmitRateLabel}</Label>
          <NumberInput
            id="dataview-admin-queue-admit-rate"
            min={1}
            max={10000}
            step={5}
            suffix="/min"
            disabled={!can_mutate || is_submitting}
            value={current_draft.admit_rate_per_minute}
            onChange={(arg0_v) => patch_field('admit_rate_per_minute', arg0_v)}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="dataview-admin-queue-poll-interval">{adm.queuePollIntervalLabel}</Label>
          <NumberInput
            id="dataview-admin-queue-poll-interval"
            min={1}
            max={30}
            step={1}
            suffix="s"
            disabled={!can_mutate || is_submitting}
            value={current_draft.poll_interval_seconds}
            onChange={(arg0_v) => patch_field('poll_interval_seconds', arg0_v)}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="dataview-admin-queue-active-ttl">{adm.queueActiveTtlLabel}</Label>
          <NumberInput
            id="dataview-admin-queue-active-ttl"
            min={15}
            max={7200}
            step={30}
            suffix="s"
            disabled={!can_mutate || is_submitting}
            value={current_draft.active_session_ttl_seconds}
            onChange={(arg0_v) => patch_field('active_session_ttl_seconds', arg0_v)}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="dataview-admin-queue-waiting-ttl">{adm.queueWaitingTtlLabel}</Label>
          <NumberInput
            id="dataview-admin-queue-waiting-ttl"
            min={10}
            max={600}
            step={5}
            suffix="s"
            disabled={!can_mutate || is_submitting}
            value={current_draft.waiting_heartbeat_timeout_seconds}
            onChange={(arg0_v) => patch_field('waiting_heartbeat_timeout_seconds', arg0_v)}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="dataview-admin-queue-http-trigger">{adm.queueAutoHttpLabel}</Label>
          <NumberInput
            id="dataview-admin-queue-http-trigger"
            min={0}
            max={10000}
            step={5}
            disabled={!can_mutate || is_submitting}
            value={current_draft.auto_trigger_active_http}
            onChange={(arg0_v) => patch_field('auto_trigger_active_http', arg0_v)}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor="dataview-admin-queue-rss-trigger">{adm.queueAutoRssLabel}</Label>
          <NumberInput
            id="dataview-admin-queue-rss-trigger"
            min={0}
            max={262144}
            step={512}
            suffix="MB"
            disabled={!can_mutate || is_submitting}
            value={current_draft.auto_trigger_rss_mb}
            onChange={(arg0_v) => patch_field('auto_trigger_rss_mb', arg0_v)}
          />
        </div>
      </div>

      {/* Custom Waiting-Room Notice */}
      <div className="space-y-1">
        <Label htmlFor="dataview-admin-queue-custom-message">{adm.queueCustomMessageLabel}</Label>
        <Input
          id="dataview-admin-queue-custom-message"
          type="text"
          maxLength={400}
          disabled={!can_mutate || is_submitting}
          placeholder={adm.queueCustomMessagePlaceholder}
          value={current_draft.custom_message}
          onChange={(arg0_e) => patch_field('custom_message', arg0_e.target.value)}
        />
        <p className="m-0 text-xs text-muted-foreground">{adm.queueThresholdsHint}</p>
      </div>
    </form>
  )
}

export default AdminQueueConfigForm
