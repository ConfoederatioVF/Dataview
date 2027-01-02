/**
 * Shared pure TypeScript interfaces for the Dataview load-management queue system
 * (safe for both Node server modules and browser Vite bundles).
 *
 * @module core/framework/config/queue_types
 */

export type QueueBypassReason = 'admin' | 'owner' | 'permission'
export type QueueLoadReason = 'http' | 'rss'
export type QueueMode = 'always' | 'auto' | 'off'
export type QueueVisitorStatus = 'active' | 'admitted' | 'bypassed' | 'disabled' | 'full' | 'waiting'

export interface QueueConfig {
  active_session_ttl_seconds: number
  admit_rate_per_minute: number
  admissions_paused: boolean
  auto_trigger_active_http: number
  auto_trigger_rss_mb: number
  cookie_name: string
  custom_message: string
  max_active_sessions: number
  max_queue_size: number
  mode: QueueMode
  poll_interval_seconds: number
  waiting_heartbeat_timeout_seconds: number
}

export interface QueueRuntimePressure {
  active_disk_io: number
  active_http: number
  heap_used_mb: number
  is_load_triggered: boolean
  load_reasons: QueueLoadReason[]
  rss_mb: number
}

export interface QueuePublicStatus {
  active_sessions: number
  admissions_paused: boolean
  bypass_reason?: QueueBypassReason | null
  custom_message: string
  estimated_wait_seconds: number | null
  max_active_sessions: number
  max_queue_size: number
  mode: QueueMode
  poll_interval_ms: number
  position: number | null
  queue_length: number
  status: QueueVisitorStatus
  target_path?: string | null
  ticket_id?: string | null
}

export interface QueueWaitingItem {
  enqueued_at: number
  estimated_wait_seconds: number | null
  ip_address: string
  last_poll_at: number
  position: number
  priority: number
  target_path: string
  ticket_id: string
  user_agent: string
  user_email: string | null
  user_id: string | null
  user_name: string | null
  user_role: string | null
  wait_seconds: number
}

export interface QueueActiveItem {
  admitted_at: number
  admitted_by: 'auto' | 'manual'
  active_seconds: number
  enqueued_at: number | null
  idle_seconds: number
  ip_address: string
  last_seen_at: number
  request_count: number
  ticket_id: string
  user_agent: string
  user_email: string | null
  user_id: string | null
  user_name: string | null
  user_role: string | null
}

export interface QueueBypassItem {
  bypass_reason: QueueBypassReason
  idle_seconds: number
  ip_address: string
  last_seen_at: number
  request_count: number
  user_email: string
  user_id: string
  user_name: string
  user_role: string
}

export interface QueueCounters {
  peak_active: number
  peak_waiting: number
  total_admitted: number
  total_bypassed: number
  total_evicted: number
  total_expired: number
  total_queued: number
  total_rejected_full: number
}

export interface QueueOverviewSummary {
  active_count: number
  admissions_paused: boolean
  bypass_count: number
  is_enforcing: boolean
  is_load_triggered: boolean
  max_active_sessions: number
  mode: QueueMode
  waiting_count: number
}

export interface QueueAdminSnapshot {
  active_entries: QueueActiveItem[]
  admitted_last_minute: number
  bypass_entries: QueueBypassItem[]
  config: QueueConfig
  counters: QueueCounters
  defaults: QueueConfig
  has_custom_override: boolean
  is_enforcing: boolean
  runtime: QueueRuntimePressure
  updated_at: number | null
  updated_by_email: string | null
  waiting_entries: QueueWaitingItem[]
}
