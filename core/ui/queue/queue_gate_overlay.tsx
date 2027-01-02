/**
 * In-app load-management Queue Gate Overlay and active-slot heartbeat controller.
 *
 * Maintains active visitor slots via lightweight periodic heartbeats while the tab is
 * visible. If an active visitor is evicted by an administrator or expires while idle
 * during a traffic surge, displays a localised Dataview waiting-room overlay with
 * live position polling and an Owner/Administrator sign-in bypass shortcut.
 *
 * @module core/ui/queue/queue_gate_overlay
 */

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '@framework/auth/use_auth'
import {
  fetchQueueStatusAsync,
  leaveQueueAsync,
  notifyQueueAdmitted,
  sendQueueHeartbeatAsync,
  subscribeQueueRequired,
  type QueuePublicStatus,
} from '@framework/queue/queue_client'
import { UI_LAYOUT } from '@framework/utils/ui_layout'
import { useLocalisation } from '@localisation'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'

let QUEUE_OVERLAY_Z_INDEX = 9150
let ACTIVE_HEARTBEAT_INTERVAL_MS = 25000
let IDLE_OFF_HEARTBEAT_INTERVAL_MS = 60000


/**
 * Renders the in-app Queue Gate Overlay when the active session is held in the waiting queue.
 *
 * @returns {React.ReactElement | null}
 */
export let QueueGateOverlay: React.FC = function () {
  //Declare local instance variables
  let {
    openAccountModal: open_account_modal,
    user,
  } = useAuth()
  let { formatString, t } = useLocalisation()
  let [has_left, set_has_left] = useState<boolean>(false)
  let [initial_pos, set_initial_pos] = useState<number>(0)
  let [queue_status, set_queue_status] = useState<QueuePublicStatus | null>(null)
  let mode_ref = useRef<QueuePublicStatus['mode']>('auto')
  let was_held_ref = useRef<boolean>(false)

  let can_user_bypass = Boolean(user && (user.can_bypass_queue || user.is_owner || user.has_admin_access))
  let is_held = Boolean(
    !can_user_bypass &&
    queue_status &&
    (queue_status.status === 'waiting' || queue_status.status === 'full')
  )

  //Notify active data pipelines when transitioning from held -> admitted so 503-interrupted layers recover automatically
  useEffect(() => {
    if (was_held_ref.current && !is_held)
      notifyQueueAdmitted()
    was_held_ref.current = is_held
  }, [is_held])

  //Function body
  let apply_status = useCallback((arg0_next: QueuePublicStatus) => {
    mode_ref.current = arg0_next.mode
    if (arg0_next.status === 'waiting' || arg0_next.status === 'full') {
      if (typeof arg0_next.position === 'number' && arg0_next.position > 0) {
        let next_pos = arg0_next.position
        set_initial_pos((arg0_prev) => Math.max(arg0_prev, next_pos))
      }
      set_queue_status(arg0_next)
      return
    }
    set_initial_pos(0)
    set_has_left(false)
    set_queue_status((arg0_prev) => {
      if (arg0_prev && (arg0_prev.status === 'waiting' || arg0_prev.status === 'full'))
        return null
      return arg0_next.mode === 'off' ? null : arg0_next
    })
  }, [])

  //Subscribe to out-of-band 503 QUEUE_REQUIRED notifications
  useEffect(() => {
    return subscribeQueueRequired((arg0_status) => {
      if (!can_user_bypass)
        apply_status(arg0_status)
    })
  }, [apply_status, can_user_bypass])

  //Observe HTTP 503 QUEUE_REQUIRED / QUEUE_FULL JSON responses so mid-session eviction pops the overlay immediately
  useEffect(() => {
    if (can_user_bypass || typeof window === 'undefined' || typeof window.fetch !== 'function')
      return

    let native_fetch = window.fetch.bind(window)
    let wrapped_fetch: typeof window.fetch = async function (...arg0_args) {
      let response = await native_fetch(...arg0_args)
      if (response.status === 503) {
        let ct = response.headers.get('content-type') || ''
        if (ct.includes('application/json')) {
          void response.clone().json().then((arg0_body: any) => {
            if (
              arg0_body &&
              (arg0_body.code === 'QUEUE_REQUIRED' || arg0_body.code === 'QUEUE_FULL') &&
              arg0_body.queue
            )
              apply_status(arg0_body.queue)
          }).catch(() => {})
        }
      }
      return response
    }
    window.fetch = wrapped_fetch

    return () => {
      if (window.fetch === wrapped_fetch)
        window.fetch = native_fetch
    }
  }, [apply_status, can_user_bypass])

  //Clear any waiting overlay immediately once user signs into an Owner/Admin bypass account
  useEffect(() => {
    if (!can_user_bypass)
      return
    let clear_timer = setTimeout(() => {
      set_initial_pos(0)
      set_has_left(false)
      set_queue_status(null)
    }, 0)
    return () => clearTimeout(clear_timer)
  }, [can_user_bypass])

  //Keepactive heartbeat while admitted / normal browsing (skipped for Owner/Admin bypass users)
  useEffect(() => {
    if (can_user_bypass || is_held || typeof window === 'undefined')
      return

    let cancelled = false
    let timer_handle: ReturnType<typeof setTimeout> | null = null

    let schedule_next = () => {
      if (cancelled)
        return
      let delay = (mode_ref.current === 'off')
        ? IDLE_OFF_HEARTBEAT_INTERVAL_MS
        : ACTIVE_HEARTBEAT_INTERVAL_MS
      timer_handle = setTimeout(() => {
        void run_heartbeat()
      }, delay)
    }

    let run_heartbeat = async () => {
      if (cancelled)
        return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        schedule_next()
        return
      }
      let res = await sendQueueHeartbeatAsync()
      if (!cancelled && res.ok && res.queue)
        apply_status(res.queue)
      schedule_next()
    }

    //Initial delayed check so boot frame stays completely uncontended
    timer_handle = setTimeout(() => {
      void run_heartbeat()
    }, 4000)

    return () => {
      cancelled = true
      if (timer_handle)
        clearTimeout(timer_handle)
    }
  }, [apply_status, can_user_bypass, is_held])

  //Fast waiting-room status polling when held in the queue overlay
  useEffect(() => {
    if (!is_held || has_left || can_user_bypass)
      return

    let cancelled = false
    let poll_ms = Math.max(1000, Math.min(30000, queue_status?.poll_interval_ms || 3000))
    let timer_handle = setTimeout(() => {
      void (async () => {
        let res = await fetchQueueStatusAsync()
        if (!cancelled && res.ok && res.queue)
          apply_status(res.queue)
      })()
    }, poll_ms)

    return () => {
      cancelled = true
      clearTimeout(timer_handle)
    }
  }, [apply_status, can_user_bypass, has_left, is_held, queue_status])

  let handle_check_now_async = async () => {
    set_has_left(false)
    let res = await fetchQueueStatusAsync()
    if (res.ok && res.queue)
      apply_status(res.queue)
  }

  let handle_leave_async = async () => {
    set_has_left(true)
    await leaveQueueAsync(false)
  }

  //Guard clauses
  if (!is_held || !queue_status || typeof document === 'undefined')
    return null

  let q = t.queue!
  let is_full = queue_status.status === 'full'
  let pos = queue_status.position || 1
  let total = Math.max(pos, queue_status.queue_length || pos)
  let eta_sec = queue_status.estimated_wait_seconds
  let eta_label = q.etaPaused
  if (is_full) {
    eta_label = '—'
  } else if (eta_sec !== null && eta_sec !== undefined && !queue_status.admissions_paused) {
    eta_label = (eta_sec < 60)
      ? q.etaUnderMin
      : formatString(q.etaMinutes, Math.ceil(eta_sec/60))
  }
  let init_pos = Math.max(pos, initial_pos || pos)
  let progress_pct = is_full
    ? 8
    : (init_pos <= 1 ? 85 : Math.max(10, Math.min(95, Math.round(((init_pos - pos + 1)/(init_pos + 1))*100))))
  let poll_sec = Math.max(1, Math.round((queue_status.poll_interval_ms || 3000)/1000))
  let pill_label = is_full
    ? q.statusFull
    : (queue_status.admissions_paused ? q.statusPaused : q.statusWaiting)

  let overlay_node = (
    <div
      id="dataview-queue-gate-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={q.title}
      style={{
        WebkitBackdropFilter: 'blur(8px)',
        alignItems: 'center',
        backdropFilter: 'blur(8px)',
        backgroundColor: 'rgba(0, 0, 0, 0.78)',
        bottom: 0,
        display: 'flex',
        justifyContent: 'center',
        left: 0,
        padding: `${UI_LAYOUT.margin}px`,
        position: 'fixed',
        right: 0,
        top: 0,
        zIndex: QUEUE_OVERLAY_Z_INDEX,
      }}
      className="font-sans"
    >
      <div
        style={{
          maxWidth: `calc(100vw - ${UI_LAYOUT.margin*2}px)`,
          width: `min(540px, calc(100vw - ${UI_LAYOUT.margin*2}px))`,
        }}
        className="bg-card border border-border shadow-2xl text-[var(--body-font-size)] text-card-foreground rounded-none flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <Icon name="schedule" className="text-primary shrink-0" />
            <h2 className="m-0 font-bold text-foreground text-[var(--header-font-size)] truncate">
              {q.title}
            </h2>
          </div>
          <span className="px-2 py-0.5 text-xs font-semibold border border-primary bg-primary/15 text-foreground leading-none shrink-0">
            {pill_label}
          </span>
        </div>

        {/* Body */}
        <div className="p-4 flex flex-col gap-3">
          <p className="m-0 text-xs text-muted-foreground leading-relaxed">
            {q.subtitle}
          </p>

          {queue_status.custom_message && (
            <div className="p-2.5 border border-primary/60 bg-primary/15 text-xs text-foreground flex items-start gap-2">
              <Icon name="info" className="text-primary shrink-0 mt-0.5" />
              <span>{queue_status.custom_message}</span>
            </div>
          )}

          {/* KPI Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div className="p-2.5 bg-background/70 border border-border">
              <div className="text-xs text-muted-foreground">{q.labelPosition}</div>
              <div className="text-base font-bold text-foreground tabular-nums">
                {is_full ? q.statusFull : formatString(q.positionOf, pos, total)}
              </div>
            </div>
            <div className="p-2.5 bg-background/70 border border-border">
              <div className="text-xs text-muted-foreground">{q.labelEstimatedWait}</div>
              <div className="text-base font-bold text-foreground tabular-nums">{eta_label}</div>
            </div>
            <div className="p-2.5 bg-background/70 border border-border">
              <div className="text-xs text-muted-foreground">{q.labelActiveVisitors}</div>
              <div className="text-base font-bold text-foreground tabular-nums">
                {queue_status.active_sessions} / {queue_status.max_active_sessions}
              </div>
            </div>
          </div>

          {/* Progress Bar */}
          <div className="w-full h-2 bg-muted border border-border overflow-hidden">
            <div
              style={{ width: `${progress_pct}%` }}
              className="h-full bg-primary transition-all duration-300"
            />
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap text-xs text-muted-foreground">
            <span>
              {has_left
                ? q.leftNotice
                : formatString(is_full ? q.fullPollHint : q.pollHint, poll_sec)}
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                id="dataview-queue-overlay-refresh"
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                onClick={() => void handle_check_now_async()}
              >
                <Icon name="refresh" className="text-current shrink-0" />
                <span>{q.actionCheckNow}</span>
              </Button>
              <Button
                id="dataview-queue-overlay-leave"
                type="button"
                size="sm"
                variant="outline"
                data-keep-border="true"
                onClick={() => void handle_leave_async()}
              >
                <Icon name="exit_to_app" className="text-current shrink-0" />
                <span>{q.actionLeave}</span>
              </Button>
            </div>
          </div>

          {/* Owner / Admin Bypass Sign-In */}
          <div className="pt-3 border-t border-border flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs text-muted-foreground">{q.adminBypassHint}</span>
            <Button
              id="dataview-queue-overlay-admin-signin"
              type="button"
              size="sm"
              onClick={open_account_modal}
            >
              <Icon name="security" className="text-current shrink-0" />
              <span>{q.actionAdminSignIn}</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  )

  //Return statement
  return createPortal(overlay_node, document.body)
}

export default QueueGateOverlay
