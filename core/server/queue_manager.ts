/**
 * In-memory admission queue & waiting-room load-management engine for Confoederatio Dataview.
 *
 * Manages concurrent visitor slots, FIFO + priority-boosted waiting queues, admission rate
 * pacing, automatic HTTP/RSS load-pressure gating with hysteresis, signed HMAC queue ticket
 * cookies, and zero-overhead Owner/Admin queue bypass with instant auth cache invalidation.
 *
 * @module core/server/queue_manager
 */

import type { IncomingMessage, ServerResponse } from 'http'
import path from 'path'
import type {
  QueueActiveItem,
  QueueAdminSnapshot,
  QueueBypassItem,
  QueueBypassReason,
  QueueConfig,
  QueueCounters,
  QueueLoadReason,
  QueueOverviewSummary,
  QueuePublicStatus,
  QueueRuntimePressure,
  QueueWaitingItem,
} from '../framework/config/queue_types.ts'
import {
  deleteStoredQueueSettingsOverride,
  upsertStoredQueueSettingsOverride,
} from './admin_store.ts'
import { loadServerAuthConfig, type ServerAuthConfig } from './auth_config_loader.ts'
import {
  buildSetCookieHeader,
  generateRandomToken,
  hashSecretToken,
  parseCookieHeader,
  safeStringEqual,
} from './auth_crypto.ts'
import { evaluateQueueBypassEligibility } from './auth_permissions_server.ts'
import {
  ensureConfiguredOwnerRole,
  findSessionAndUser,
  getOrInitAuthDatabase,
} from './auth_store.ts'
import {
  clearQueueConfigCache,
  loadEffectiveQueueConfig,
  sanitiseQueueConfigPatch,
} from './queue_config_loader.ts'
import { appendSetCookie, getClientIp, isSecureRequest } from './routes/auth_route_utils.ts'
import { getForegroundIoSnapshot } from './server_io_priority.ts'

interface AuthResolutionCacheEntry {
  bypass: boolean
  bypass_reason: QueueBypassReason | null
  display_name: string | null
  email: string | null
  expires_at_ms: number
  role: string | null
  user_id: string | null
}

interface InternalActiveEntry {
  admitted_at: number
  admitted_by: 'auto' | 'manual'
  enqueued_at: number | null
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

interface InternalWaitingEntry {
  enqueued_at: number
  ip_address: string
  last_poll_at: number
  priority: number
  target_path: string
  ticket_id: string
  user_agent: string
  user_email: string | null
  user_id: string | null
  user_name: string | null
  user_role: string | null
}

interface InternalBypassEntry {
  bypass_reason: QueueBypassReason
  ip_address: string
  last_seen_at: number
  request_count: number
  user_email: string
  user_id: string
  user_name: string
  user_role: string
}

export interface QueueEvaluationResult {
  action: 'allow' | 'queue' | 'reject_full'
  bypass_reason: QueueBypassReason | null
  bypassed: boolean
  public_status: QueuePublicStatus
  ticket_id: string | null
}

let AUTH_CACHE_TTL_MS = 5000
let CONFIG_SYNC_INTERVAL_MS = 10000
let MAINTENANCE_THROTTLE_MS = 500
let MAX_AUTH_CACHE_ENTRIES = 4096
let PRESSURE_SAMPLE_INTERVAL_MS = 500
let RECENT_WAIT_SAMPLE_LIMIT = 50
let TICKET_COOKIE_MAX_AGE_SEC = 86400

let queue_managers = new Map<string, QueueManager>()


/**
 * Core stateful load-management queue manager scoped to a Dataview instance root.
 */
export class QueueManager {
  private active_sessions = new Map<string, InternalActiveEntry>()
  private auth_cache = new Map<string, AuthResolutionCacheEntry>()
  private bypass_sessions = new Map<string, InternalBypassEntry>()
  private config: QueueConfig
  private config_dir: string
  private config_synced_at_ms = 0
  private counters: QueueCounters = {
    peak_active: 0,
    peak_waiting: 0,
    total_admitted: 0,
    total_bypassed: 0,
    total_evicted: 0,
    total_expired: 0,
    total_queued: 0,
    total_rejected_full: 0,
  }
  private defaults: QueueConfig
  private has_custom_override = false
  private http_pressure_latched = false
  private last_maintenance_ms = 0
  private last_pressure_sample_ms = 0
  private last_pressure_snapshot: QueueRuntimePressure = {
    active_disk_io: 0,
    active_http: 0,
    heap_used_mb: 0,
    is_load_triggered: false,
    load_reasons: [],
    rss_mb: 0,
  }
  private maintenance_timer: NodeJS.Timeout | null = null
  private recent_admissions_ms: number[] = []
  private recent_wait_durations_ms: number[] = []
  private root_dir: string
  private rss_pressure_latched = false
  private updated_at: number | null = null
  private updated_by_email: string | null = null
  private waiting_queue = new Map<string, InternalWaitingEntry>()


  /**
   * Creates a QueueManager bound to `(arg0_root_dir, arg1_config_dir)` and loads persisted settings.
   *
   * @param {string} arg0_root_dir
   * @param {string} arg1_config_dir
   */
  constructor (arg0_root_dir: string, arg1_config_dir: string) {
    //Convert from parameters
    let config_dir = path.resolve(arg1_config_dir)
    let root_dir = path.resolve(arg0_root_dir)

    //Function body
    this.config_dir = config_dir
    this.root_dir = root_dir

    let loaded = this.loadConfigFromDiskAndDb()
    this.config = loaded.config
    this.defaults = loaded.defaults
    this.has_custom_override = loaded.has_custom_override
    this.updated_at = loaded.updated_at
    this.updated_by_email = loaded.updated_by_email
    this.config_synced_at_ms = Date.now()

    this.maintenance_timer = setInterval(() => {
      this.runMaintenance(Date.now(), true)
    }, 5000)
    if (typeof this.maintenance_timer.unref === 'function')
      this.maintenance_timer.unref()
  }


  /**
   * Manually admits a specific waiting ticket, the next `count` waiting tickets, or all waiting tickets.
   *
   * @param {{ all?: boolean; count?: number; ticket_id?: string }} arg0_options
   *
   * @returns {{ admitted_count: number; admitted_tickets: string[] }}
   */
  public admitWaiting (arg0_options: {
    all?: boolean
    count?: number
    ticket_id?: string
  }): { admitted_count: number; admitted_tickets: string[] } {
    //Convert from parameters
    let options = arg0_options || {}

    //Declare local instance variables
    let admitted_tickets: string[] = []
    let now_ms = Date.now()

    //Function body
    this.pruneExpiredEntries(now_ms)

    if (typeof options.ticket_id === 'string' && options.ticket_id.trim()) {
      let tid = options.ticket_id.trim()
      let waiting_entry = this.waiting_queue.get(tid)
      if (waiting_entry) {
        this.promoteSingleEntry(waiting_entry, now_ms, 'manual')
        admitted_tickets.push(tid)
      }
      return {
        admitted_count: admitted_tickets.length,
        admitted_tickets: admitted_tickets,
      }
    }

    let ordered = this.getOrderedWaitingEntries()
    let target_count = options.all
      ? ordered.length
      : Math.max(0, Math.min(ordered.length, Math.trunc(options.count || 0)))

    for (let i = 0; i < target_count; i++) {
      this.promoteSingleEntry(ordered[i], now_ms, 'manual')
      admitted_tickets.push(ordered[i].ticket_id)
    }

    //Return statement
    return {
      admitted_count: admitted_tickets.length,
      admitted_tickets: admitted_tickets,
    }
  }


  /**
   * Builds the complete live Administration Panel snapshot (config, telemetry, waiting/active/bypassed lists).
   *
   * @returns {QueueAdminSnapshot}
   */
  public buildAdminSnapshot (): QueueAdminSnapshot {
    //Declare local instance variables
    let now_ms = Date.now()

    //Function body
    this.syncConfigIfStale(now_ms)
    this.runMaintenance(now_ms, true)
    let pressure = this.sampleRuntimePressure(now_ms, true)
    this.pruneAdmissionRateWindow(now_ms)

    let ordered_waiting = this.getOrderedWaitingEntries()
    let waiting_entries: QueueWaitingItem[] = []
    for (let i = 0; i < ordered_waiting.length; i++) {
      let w = ordered_waiting[i]
      let pos = i + 1
      waiting_entries.push({
        enqueued_at: w.enqueued_at,
        estimated_wait_seconds: this.estimateWaitSeconds(pos, pressure),
        ip_address: w.ip_address,
        last_poll_at: w.last_poll_at,
        position: pos,
        priority: w.priority,
        target_path: w.target_path,
        ticket_id: w.ticket_id,
        user_agent: w.user_agent,
        user_email: w.user_email,
        user_id: w.user_id,
        user_name: w.user_name,
        user_role: w.user_role,
        wait_seconds: Math.max(0, Math.round((now_ms - w.enqueued_at)/1000)),
      })
    }

    let active_entries: QueueActiveItem[] = []
    this.active_sessions.forEach((arg0_a) => {
      active_entries.push({
        active_seconds: Math.max(0, Math.round((now_ms - arg0_a.admitted_at)/1000)),
        admitted_at: arg0_a.admitted_at,
        admitted_by: arg0_a.admitted_by,
        enqueued_at: arg0_a.enqueued_at,
        idle_seconds: Math.max(0, Math.round((now_ms - arg0_a.last_seen_at)/1000)),
        ip_address: arg0_a.ip_address,
        last_seen_at: arg0_a.last_seen_at,
        request_count: arg0_a.request_count,
        ticket_id: arg0_a.ticket_id,
        user_agent: arg0_a.user_agent,
        user_email: arg0_a.user_email,
        user_id: arg0_a.user_id,
        user_name: arg0_a.user_name,
        user_role: arg0_a.user_role,
      })
    })
    active_entries.sort((arg0_a, arg1_b) => arg1_b.last_seen_at - arg0_a.last_seen_at)

    let bypass_entries: QueueBypassItem[] = []
    this.bypass_sessions.forEach((arg0_b) => {
      bypass_entries.push({
        bypass_reason: arg0_b.bypass_reason,
        idle_seconds: Math.max(0, Math.round((now_ms - arg0_b.last_seen_at)/1000)),
        ip_address: arg0_b.ip_address,
        last_seen_at: arg0_b.last_seen_at,
        request_count: arg0_b.request_count,
        user_email: arg0_b.user_email,
        user_id: arg0_b.user_id,
        user_name: arg0_b.user_name,
        user_role: arg0_b.user_role,
      })
    })
    bypass_entries.sort((arg0_a, arg1_b) => arg1_b.last_seen_at - arg0_a.last_seen_at)

    //Return statement
    return {
      active_entries: active_entries,
      admitted_last_minute: this.recent_admissions_ms.length,
      bypass_entries: bypass_entries,
      config: { ...this.config },
      counters: { ...this.counters },
      defaults: { ...this.defaults },
      has_custom_override: this.has_custom_override,
      is_enforcing: this.isActivelyEnforcing(pressure),
      runtime: pressure,
      updated_at: this.updated_at,
      updated_by_email: this.updated_by_email,
      waiting_entries: waiting_entries,
    }
  }


  /**
   * Releases background timers and in-memory maps cleanly on server shutdown.
   *
   * @returns {void}
   */
  public dispose (): void {
    //Function body
    if (this.maintenance_timer) {
      clearInterval(this.maintenance_timer)
      this.maintenance_timer = null
    }
    this.active_sessions.clear()
    this.waiting_queue.clear()
    this.bypass_sessions.clear()
    this.auth_cache.clear()
    this.recent_admissions_ms = []
    this.recent_wait_durations_ms = []
  }


  /**
   * Evaluates an incoming HTTP request against queue capacity, load triggers, and Owner/Admin bypass.
   *
   * @param {IncomingMessage} arg0_req
   * @param {ServerResponse} arg1_res
   * @param {{ auto_enqueue?: boolean; count_request?: boolean; target_path?: string }} [arg2_options]
   *
   * @returns {QueueEvaluationResult}
   */
  public evaluateRequest (
    arg0_req: IncomingMessage,
    arg1_res: ServerResponse,
    arg2_options?: {
      auto_enqueue?: boolean
      count_request?: boolean
      target_path?: string
    }
  ): QueueEvaluationResult {
    //Convert from parameters
    let options = (arg2_options) ? arg2_options : {}
    let req = arg0_req
    let res = arg1_res

    //Declare local instance variables
    let auto_enqueue = options.auto_enqueue !== false
    let count_request = options.count_request !== false
    let now_ms = Date.now()
    let target_path = normaliseTargetPath(options.target_path || '/')

    //Function body
    this.syncConfigIfStale(now_ms)

    //Fast path: queue disabled
    if (this.config.mode === 'off') {
      if (this.waiting_queue.size > 0)
        this.runMaintenance(now_ms, true)
      return {
        action: 'allow',
        bypass_reason: null,
        bypassed: false,
        public_status: this.buildPublicStatus('disabled', null, null, null, null, this.last_pressure_snapshot),
        ticket_id: null,
      }
    }

    let auth_cfg = loadServerAuthConfig(this.config_dir, this.root_dir)
    let auth_info = this.resolveRequestAuth(req, auth_cfg, now_ms)
    let client_ip = getClientIp(req)
    let user_agent = String(req.headers['user-agent'] || '').slice(0, 180)
    let existing_ticket_id = this.readSignedTicketCookie(req, auth_cfg)

    //Role: Owner, administrative users, and explicit `bypass_queue` holders ALWAYS bypass
    if (auth_info.bypass && auth_info.user_id && auth_info.bypass_reason) {
      if (existing_ticket_id) {
        this.waiting_queue.delete(existing_ticket_id)
        this.active_sessions.delete(existing_ticket_id)
        this.clearTicketCookie(req, res)
      }
      this.touchBypassSession(auth_info, client_ip, now_ms, count_request)
      return {
        action: 'allow',
        bypass_reason: auth_info.bypass_reason,
        bypassed: true,
        public_status: this.buildPublicStatus(
          'bypassed',
          null,
          auth_info.bypass_reason,
          null,
          null,
          this.last_pressure_snapshot
        ),
        ticket_id: null,
      }
    }

    this.runMaintenance(now_ms, false)
    let pressure = this.sampleRuntimePressure(now_ms, false)

    //1. Check existing active slot
    if (existing_ticket_id) {
      let active_entry = this.active_sessions.get(existing_ticket_id)
      if (active_entry) {
        active_entry.last_seen_at = now_ms
        if (count_request)
          active_entry.request_count += 1
        active_entry.ip_address = client_ip
        if (auth_info.user_id) {
          active_entry.user_id = auth_info.user_id
          active_entry.user_email = auth_info.email
          active_entry.user_name = auth_info.display_name
          active_entry.user_role = auth_info.role
        }
        return {
          action: 'allow',
          bypass_reason: null,
          bypassed: false,
          public_status: this.buildPublicStatus('active', null, null, active_entry.ticket_id, null, pressure),
          ticket_id: active_entry.ticket_id,
        }
      }

      //2. Check existing waiting ticket
      let waiting_entry = this.waiting_queue.get(existing_ticket_id)
      if (waiting_entry) {
        waiting_entry.last_poll_at = now_ms
        waiting_entry.ip_address = client_ip
        if (auth_info.user_id) {
          waiting_entry.user_id = auth_info.user_id
          waiting_entry.user_email = auth_info.email
          waiting_entry.user_name = auth_info.display_name
          waiting_entry.user_role = auth_info.role
        }
        //Re-check promotion immediately in case a slot just opened
        this.promoteWaitingVisitors(now_ms, pressure)
        if (this.active_sessions.has(existing_ticket_id)) {
          let promoted = this.active_sessions.get(existing_ticket_id)!
          promoted.last_seen_at = now_ms
          return {
            action: 'allow',
            bypass_reason: null,
            bypassed: false,
            public_status: this.buildPublicStatus(
              'admitted',
              null,
              null,
              promoted.ticket_id,
              waiting_entry.target_path,
              pressure
            ),
            ticket_id: promoted.ticket_id,
          }
        }
        let pos = this.computeWaitingPosition(existing_ticket_id)
        return {
          action: 'queue',
          bypass_reason: null,
          bypassed: false,
          public_status: this.buildPublicStatus(
            'waiting',
            pos,
            null,
            waiting_entry.ticket_id,
            waiting_entry.target_path,
            pressure
          ),
          ticket_id: waiting_entry.ticket_id,
        }
      }
    }

    //3. New visitor (or expired/evicted ticket): check whether immediate admission is permitted
    this.pruneAdmissionRateWindow(now_ms)
    let can_admit_immediately = (
      !this.config.admissions_paused &&
      this.waiting_queue.size === 0 &&
      this.active_sessions.size < this.config.max_active_sessions &&
      !(this.config.mode === 'auto' && pressure.is_load_triggered) &&
      !(this.config.mode === 'always' && this.recent_admissions_ms.length >= this.config.admit_rate_per_minute)
    )

    if (can_admit_immediately) {
      let new_ticket_id = generateRandomToken(18)
      this.active_sessions.set(new_ticket_id, {
        admitted_at: now_ms,
        admitted_by: 'auto',
        enqueued_at: null,
        ip_address: client_ip,
        last_seen_at: now_ms,
        request_count: count_request ? 1 : 0,
        ticket_id: new_ticket_id,
        user_agent: user_agent,
        user_email: auth_info.email,
        user_id: auth_info.user_id,
        user_name: auth_info.display_name,
        user_role: auth_info.role,
      })
      this.counters.total_admitted += 1
      if (this.active_sessions.size > this.counters.peak_active)
        this.counters.peak_active = this.active_sessions.size
      if (this.config.mode === 'always')
        this.recent_admissions_ms.push(now_ms)
      this.setSignedTicketCookie(req, res, auth_cfg, new_ticket_id)

      return {
        action: 'allow',
        bypass_reason: null,
        bypassed: false,
        public_status: this.buildPublicStatus('active', null, null, new_ticket_id, null, pressure),
        ticket_id: new_ticket_id,
      }
    }

    //4. Queue is full or admission not available
    if (!auto_enqueue) {
      return {
        action: 'queue',
        bypass_reason: null,
        bypassed: false,
        public_status: this.buildPublicStatus('waiting', this.waiting_queue.size + 1, null, null, target_path, pressure),
        ticket_id: null,
      }
    }

    if (this.waiting_queue.size >= this.config.max_queue_size) {
      this.counters.total_rejected_full += 1
      return {
        action: 'reject_full',
        bypass_reason: null,
        bypassed: false,
        public_status: this.buildPublicStatus('full', null, null, null, target_path, pressure),
        ticket_id: null,
      }
    }

    let queued_ticket_id = generateRandomToken(18)
    this.waiting_queue.set(queued_ticket_id, {
      enqueued_at: now_ms,
      ip_address: client_ip,
      last_poll_at: now_ms,
      priority: 0,
      target_path: target_path,
      ticket_id: queued_ticket_id,
      user_agent: user_agent,
      user_email: auth_info.email,
      user_id: auth_info.user_id,
      user_name: auth_info.display_name,
      user_role: auth_info.role,
    })
    this.counters.total_queued += 1
    if (this.waiting_queue.size > this.counters.peak_waiting)
      this.counters.peak_waiting = this.waiting_queue.size
    this.setSignedTicketCookie(req, res, auth_cfg, queued_ticket_id)

    let pos = this.computeWaitingPosition(queued_ticket_id)

    //Return statement
    return {
      action: 'queue',
      bypass_reason: null,
      bypassed: false,
      public_status: this.buildPublicStatus('waiting', pos, null, queued_ticket_id, target_path, pressure),
      ticket_id: queued_ticket_id,
    }
  }


  /**
   * Evicts a specific waiting or active ticket, or clears all waiting/active sessions.
   *
   * @param {{ all_active?: boolean; all_waiting?: boolean; scope?: 'active' | 'waiting'; ticket_id?: string }} arg0_options
   *
   * @returns {{ evicted_count: number }}
   */
  public evictEntries (arg0_options: {
    all_active?: boolean
    all_waiting?: boolean
    scope?: 'active' | 'waiting'
    ticket_id?: string
  }): { evicted_count: number } {
    //Convert from parameters
    let options = arg0_options || {}

    //Declare local instance variables
    let evicted = 0
    let now_ms = Date.now()

    //Function body
    if (options.all_waiting) {
      evicted += this.waiting_queue.size
      this.waiting_queue.clear()
    }
    if (options.all_active) {
      evicted += this.active_sessions.size
      this.active_sessions.clear()
    }
    if (typeof options.ticket_id === 'string' && options.ticket_id.trim()) {
      let tid = options.ticket_id.trim()
      if (options.scope === 'active') {
        if (this.active_sessions.delete(tid))
          evicted += 1
      } else if (options.scope === 'waiting') {
        if (this.waiting_queue.delete(tid))
          evicted += 1
      } else {
        if (this.active_sessions.delete(tid))
          evicted += 1
        if (this.waiting_queue.delete(tid))
          evicted += 1
      }
    }

    if (evicted > 0) {
      this.counters.total_evicted += evicted
      let pressure = this.sampleRuntimePressure(now_ms, false)
      this.promoteWaitingVisitors(now_ms, pressure)
    }

    //Return statement
    return { evicted_count: evicted }
  }


  /**
   * Returns lightweight summary counters for `/api/admin/overview`.
   *
   * @returns {QueueOverviewSummary}
   */
  public getOverviewSummary (): QueueOverviewSummary {
    //Declare local instance variables
    let now_ms = Date.now()

    //Function body
    this.syncConfigIfStale(now_ms)
    this.runMaintenance(now_ms, false)
    let pressure = this.sampleRuntimePressure(now_ms, false)

    //Return statement
    return {
      active_count: this.active_sessions.size,
      admissions_paused: this.config.admissions_paused,
      bypass_count: this.bypass_sessions.size,
      is_enforcing: this.isActivelyEnforcing(pressure),
      is_load_triggered: pressure.is_load_triggered,
      max_active_sessions: this.config.max_active_sessions,
      mode: this.config.mode,
      waiting_count: this.waiting_queue.size,
    }
  }


  /**
   * Clears the short-TTL RAM auth/bypass resolution cache immediately (called on login/logout/role changes).
   *
   * @returns {void}
   */
  public invalidateAuthCache (): void {
    //Function body
    this.auth_cache.clear()
  }


  /**
   * Removes the caller's ticket from the waiting queue (and optionally active slots) and clears the cookie.
   *
   * @param {IncomingMessage} arg0_req
   * @param {ServerResponse} arg1_res
   * @param {boolean} [arg2_release_active]
   *
   * @returns {{ removed: boolean }}
   */
  public leaveQueue (
    arg0_req: IncomingMessage,
    arg1_res: ServerResponse,
    arg2_release_active?: boolean
  ): { removed: boolean } {
    //Convert from parameters
    let release_active = Boolean(arg2_release_active)
    let req = arg0_req
    let res = arg1_res

    //Declare local instance variables
    let auth_cfg = loadServerAuthConfig(this.config_dir, this.root_dir)
    let ticket_id = this.readSignedTicketCookie(req, auth_cfg)
    let removed = false

    //Function body
    if (ticket_id) {
      if (this.waiting_queue.delete(ticket_id))
        removed = true
      if (release_active && this.active_sessions.delete(ticket_id)) {
        removed = true
        let now_ms = Date.now()
        this.promoteWaitingVisitors(now_ms, this.sampleRuntimePressure(now_ms, false))
      }
    }
    this.clearTicketCookie(req, res)

    //Return statement
    return { removed: removed }
  }


  /**
   * Bumps a waiting ticket's priority so it moves to the front of the waiting queue.
   *
   * @param {string} arg0_ticket_id
   *
   * @returns {{ ok: boolean; priority: number }}
   */
  public prioritiseWaitingTicket (arg0_ticket_id: string): { ok: boolean; priority: number } {
    //Convert from parameters
    let ticket_id = String(arg0_ticket_id || '').trim()

    //Declare local instance variables
    let entry = this.waiting_queue.get(ticket_id)

    //Guard clauses
    if (!entry)
      return { ok: false, priority: 0 }

    //Function body
    let max_priority = 0
    this.waiting_queue.forEach((arg0_w) => {
      if (arg0_w.priority > max_priority)
        max_priority = arg0_w.priority
    })
    entry.priority = max_priority + 1

    //Return statement
    return { ok: true, priority: entry.priority }
  }


  /**
   * Resets runtime queue settings back to `common/defines/queue_defines.json5` factory defaults and persists in SQLite.
   *
   * @returns {QueueConfig}
   */
  public resetConfigToDefaults (): QueueConfig {
    //Declare local instance variables
    let auth_cfg = loadServerAuthConfig(this.config_dir, this.root_dir)
    let db = getOrInitAuthDatabase(this.root_dir, auth_cfg)
    let now_ms = Date.now()

    //Function body
    deleteStoredQueueSettingsOverride(db)
    clearQueueConfigCache()
    let loaded = this.loadConfigFromDiskAndDb()
    this.config = loaded.config
    this.defaults = loaded.defaults
    this.has_custom_override = false
    this.updated_at = null
    this.updated_by_email = null
    this.config_synced_at_ms = now_ms

    let pressure = this.sampleRuntimePressure(now_ms, true)
    this.promoteWaitingVisitors(now_ms, pressure)

    //Return statement
    return { ...this.config }
  }


  /**
   * Forces a reload of default `queue_defines.json5` and persisted SQLite overrides (used by HMR).
   *
   * @returns {void}
   */
  public reloadConfig (): void {
    //Declare local instance variables
    let now_ms = Date.now()

    //Function body
    clearQueueConfigCache()
    let loaded = this.loadConfigFromDiskAndDb()
    this.config = loaded.config
    this.defaults = loaded.defaults
    this.has_custom_override = loaded.has_custom_override
    this.updated_at = loaded.updated_at
    this.updated_by_email = loaded.updated_by_email
    this.config_synced_at_ms = now_ms
    this.runMaintenance(now_ms, true)
  }


  /**
   * Applies and persists a partial queue configuration update from the Administration Panel.
   *
   * @param {Record<string, any>} arg0_patch
   * @param {string | null} [arg1_actor_email]
   *
   * @returns {QueueConfig}
   */
  public updateConfig (
    arg0_patch: Record<string, any>,
    arg1_actor_email?: string | null
  ): QueueConfig {
    //Convert from parameters
    let actor_email = arg1_actor_email || null
    let patch = arg0_patch

    //Declare local instance variables
    let auth_cfg = loadServerAuthConfig(this.config_dir, this.root_dir)
    let db = getOrInitAuthDatabase(this.root_dir, auth_cfg)
    let now_ms = Date.now()

    //Function body
    let next_config = sanitiseQueueConfigPatch(this.config, patch)
    let saved = upsertStoredQueueSettingsOverride(db, next_config, actor_email)
    this.config = next_config
    this.has_custom_override = true
    this.updated_at = saved.updated_at
    this.updated_by_email = saved.updated_by_email
    this.config_synced_at_ms = now_ms

    let pressure = this.sampleRuntimePressure(now_ms, true)
    this.promoteWaitingVisitors(now_ms, pressure)

    //Return statement
    return { ...this.config }
  }


  /**
   * Builds a visitor-safe `QueuePublicStatus` payload.
   *
   * @param {QueuePublicStatus['status']} arg0_status
   * @param {number | null} arg1_position
   * @param {QueueBypassReason | null} arg2_bypass_reason
   * @param {string | null} arg3_ticket_id
   * @param {string | null} arg4_target_path
   * @param {QueueRuntimePressure} arg5_pressure
   *
   * @returns {QueuePublicStatus}
   */
  private buildPublicStatus (
    arg0_status: QueuePublicStatus['status'],
    arg1_position: number | null,
    arg2_bypass_reason: QueueBypassReason | null,
    arg3_ticket_id: string | null,
    arg4_target_path: string | null,
    arg5_pressure: QueueRuntimePressure
  ): QueuePublicStatus {
    //Convert from parameters
    let bypass_reason = arg2_bypass_reason
    let position = arg1_position
    let pressure = arg5_pressure
    let status = arg0_status
    let target_path = arg4_target_path
    let ticket_id = arg3_ticket_id

    //Return statement
    return {
      active_sessions: this.active_sessions.size,
      admissions_paused: this.config.admissions_paused,
      bypass_reason: bypass_reason,
      custom_message: this.config.custom_message,
      estimated_wait_seconds: (position !== null) ? this.estimateWaitSeconds(position, pressure) : null,
      max_active_sessions: this.config.max_active_sessions,
      max_queue_size: this.config.max_queue_size,
      mode: this.config.mode,
      poll_interval_ms: this.config.poll_interval_seconds*1000,
      position: position,
      queue_length: this.waiting_queue.size,
      status: status,
      target_path: target_path,
      ticket_id: ticket_id,
    }
  }


  /**
   * Clears the signed queue ticket cookie on the response.
   *
   * @param {IncomingMessage} arg0_req
   * @param {ServerResponse} arg1_res
   *
   * @returns {void}
   */
  private clearTicketCookie (arg0_req: IncomingMessage, arg1_res: ServerResponse): void {
    //Convert from parameters
    let req = arg0_req
    let res = arg1_res

    //Function body
    if (res.headersSent || res.writableEnded)
      return
    appendSetCookie(
      res,
      buildSetCookieHeader(this.config.cookie_name, '', {
        http_only: true,
        max_age_sec: 0,
        path: '/',
        same_site: 'Lax',
        secure: isSecureRequest(req),
      })
    )
  }


  /**
   * Computes 1-indexed effective position for a ticket in `waiting_queue` (priority DESC, enqueued_at ASC).
   *
   * @param {string} arg0_ticket_id
   *
   * @returns {number}
   */
  private computeWaitingPosition (arg0_ticket_id: string): number {
    //Convert from parameters
    let ticket_id = arg0_ticket_id

    //Declare local instance variables
    let ordered = this.getOrderedWaitingEntries()

    //Function body
    for (let i = 0; i < ordered.length; i++) {
      if (ordered[i].ticket_id === ticket_id)
        return i + 1
    }

    //Return statement
    return ordered.length + 1
  }


  /**
   * Estimates wait duration in seconds for a 1-indexed queue position.
   *
   * @param {number} arg0_position
   * @param {QueueRuntimePressure} arg1_pressure
   *
   * @returns {number | null}
   */
  private estimateWaitSeconds (
    arg0_position: number,
    arg1_pressure: QueueRuntimePressure
  ): number | null {
    //Convert from parameters
    let position = Math.max(1, Math.trunc(arg0_position))
    let pressure = arg1_pressure

    //Guard clauses
    if (this.config.admissions_paused || this.config.max_active_sessions <= 0)
      return null

    //Declare local instance variables
    let max_rate_per_sec = Math.max(1/60, this.config.admit_rate_per_minute/60)
    let estimated_rate = max_rate_per_sec

    //Function body
    if (this.active_sessions.size >= this.config.max_active_sessions) {
      let turnover_rate = Math.max(1/60, this.config.max_active_sessions/Math.max(30, this.config.active_session_ttl_seconds*0.6))
      estimated_rate = Math.min(max_rate_per_sec, turnover_rate)
    }

    let base_eta = Math.ceil(position/estimated_rate)
    if (this.config.mode === 'auto' && pressure.is_load_triggered)
      base_eta = Math.max(base_eta, this.config.poll_interval_seconds*3)

    //Return statement
    return Math.max(this.config.poll_interval_seconds, Math.min(3600, base_eta))
  }


  /**
   * Returns waiting queue entries sorted by `priority DESC, enqueued_at ASC`.
   *
   * @returns {InternalWaitingEntry[]}
   */
  private getOrderedWaitingEntries (): InternalWaitingEntry[] {
    //Declare local instance variables
    let list = Array.from(this.waiting_queue.values())

    //Function body
    list.sort((arg0_a, arg1_b) => {
      if (arg1_b.priority !== arg0_a.priority)
        return arg1_b.priority - arg0_a.priority
      return arg0_a.enqueued_at - arg1_b.enqueued_at
    })

    //Return statement
    return list
  }


  /**
   * Reports whether the queue is currently holding or gating new regular visitors.
   *
   * @param {QueueRuntimePressure} arg0_pressure
   *
   * @returns {boolean}
   */
  private isActivelyEnforcing (arg0_pressure: QueueRuntimePressure): boolean {
    //Convert from parameters
    let pressure = arg0_pressure

    //Guard clauses
    if (this.config.mode === 'off')
      return false
    if (this.config.mode === 'always')
      return true

    //Return statement
    return Boolean(
      this.config.admissions_paused ||
      this.waiting_queue.size > 0 ||
      this.active_sessions.size >= this.config.max_active_sessions ||
      pressure.is_load_triggered
    )
  }


  /**
   * Loads merged defaults + SQLite overrides safely.
   *
   * @returns {ReturnType<typeof loadEffectiveQueueConfig>}
   */
  private loadConfigFromDiskAndDb () {
    //Function body
    try {
      let auth_cfg = loadServerAuthConfig(this.config_dir, this.root_dir)
      let db = getOrInitAuthDatabase(this.root_dir, auth_cfg)
      return loadEffectiveQueueConfig(this.config_dir, db)
    } catch {
      return loadEffectiveQueueConfig(this.config_dir)
    }
  }


  /**
   * Moves a single waiting entry into `active_sessions` and records wait/admission metrics.
   *
   * @param {InternalWaitingEntry} arg0_entry
   * @param {number} arg1_now_ms
   * @param {'auto' | 'manual'} arg2_admitted_by
   *
   * @returns {void}
   */
  private promoteSingleEntry (
    arg0_entry: InternalWaitingEntry,
    arg1_now_ms: number,
    arg2_admitted_by: 'auto' | 'manual'
  ): void {
    //Convert from parameters
    let admitted_by = arg2_admitted_by
    let entry = arg0_entry
    let now_ms = arg1_now_ms

    //Function body
    this.waiting_queue.delete(entry.ticket_id)
    this.active_sessions.set(entry.ticket_id, {
      admitted_at: now_ms,
      admitted_by: admitted_by,
      enqueued_at: entry.enqueued_at,
      ip_address: entry.ip_address,
      last_seen_at: now_ms,
      request_count: 0,
      ticket_id: entry.ticket_id,
      user_agent: entry.user_agent,
      user_email: entry.user_email,
      user_id: entry.user_id,
      user_name: entry.user_name,
      user_role: entry.user_role,
    })

    this.counters.total_admitted += 1
    if (this.active_sessions.size > this.counters.peak_active)
      this.counters.peak_active = this.active_sessions.size
    if (admitted_by === 'auto')
      this.recent_admissions_ms.push(now_ms)

    let wait_ms = Math.max(0, now_ms - entry.enqueued_at)
    this.recent_wait_durations_ms.push(wait_ms)
    if (this.recent_wait_durations_ms.length > RECENT_WAIT_SAMPLE_LIMIT)
      this.recent_wait_durations_ms.shift()
  }


  /**
   * Promotes waiting visitors in priority + FIFO order according to capacity, load pressure, and rate limits.
   *
   * @param {number} arg0_now_ms
   * @param {QueueRuntimePressure} arg1_pressure
   *
   * @returns {void}
   */
  private promoteWaitingVisitors (arg0_now_ms: number, arg1_pressure: QueueRuntimePressure): void {
    //Convert from parameters
    let now_ms = arg0_now_ms
    let pressure = arg1_pressure

    //Guard clauses
    if (this.waiting_queue.size === 0)
      return

    //Function body
    if (this.config.mode === 'off') {
      let all_waiting = this.getOrderedWaitingEntries()
      for (let i = 0; i < all_waiting.length; i++)
        this.promoteSingleEntry(all_waiting[i], now_ms, 'auto')
      return
    }

    if (this.config.admissions_paused)
      return
    if (this.config.mode === 'auto' && pressure.is_load_triggered)
      return

    let available_slots = Math.max(0, this.config.max_active_sessions - this.active_sessions.size)
    if (available_slots <= 0)
      return

    this.pruneAdmissionRateWindow(now_ms)
    let rate_remaining = Math.max(0, this.config.admit_rate_per_minute - this.recent_admissions_ms.length)
    let admit_count = Math.min(available_slots, rate_remaining, this.waiting_queue.size)
    if (admit_count <= 0)
      return

    let ordered = this.getOrderedWaitingEntries()
    for (let i = 0; i < admit_count; i++)
      this.promoteSingleEntry(ordered[i], now_ms, 'auto')
  }


  /**
   * Prunes admission timestamps older than 60 seconds from the rolling admission rate window.
   *
   * @param {number} arg0_now_ms
   *
   * @returns {void}
   */
  private pruneAdmissionRateWindow (arg0_now_ms: number): void {
    //Convert from parameters
    let cutoff_ms = arg0_now_ms - 60000

    //Function body
    let first_valid = 0
    for (; first_valid < this.recent_admissions_ms.length && this.recent_admissions_ms[first_valid] <= cutoff_ms;)
      first_valid += 1
    if (first_valid > 0)
      this.recent_admissions_ms.splice(0, first_valid)
  }


  /**
   * Expires idle active slots, abandoned waiting-room tabs, and stale bypassed admin sessions.
   *
   * @param {number} arg0_now_ms
   *
   * @returns {void}
   */
  private pruneExpiredEntries (arg0_now_ms: number): void {
    //Convert from parameters
    let now_ms = arg0_now_ms

    //Declare local instance variables
    let active_ttl_ms = this.config.active_session_ttl_seconds*1000
    let waiting_ttl_ms = this.config.waiting_heartbeat_timeout_seconds*1000

    //Function body
    this.active_sessions.forEach((arg0_entry, arg1_key) => {
      if ((now_ms - arg0_entry.last_seen_at) > active_ttl_ms) {
        this.active_sessions.delete(arg1_key)
        this.counters.total_expired += 1
      }
    })

    this.waiting_queue.forEach((arg0_entry, arg1_key) => {
      if ((now_ms - arg0_entry.last_poll_at) > waiting_ttl_ms) {
        this.waiting_queue.delete(arg1_key)
        this.counters.total_expired += 1
      }
    })

    this.bypass_sessions.forEach((arg0_entry, arg1_key) => {
      if ((now_ms - arg0_entry.last_seen_at) > active_ttl_ms)
        this.bypass_sessions.delete(arg1_key)
    })
  }


  /**
   * Reads and HMAC-verifies the signed `dataview_queue_ticket` cookie from an incoming request.
   *
   * @param {IncomingMessage} arg0_req
   * @param {ServerAuthConfig} arg1_auth_cfg
   *
   * @returns {string | null}
   */
  private readSignedTicketCookie (arg0_req: IncomingMessage, arg1_auth_cfg: ServerAuthConfig): string | null {
    //Convert from parameters
    let auth_cfg = arg1_auth_cfg
    let req = arg0_req

    //Declare local instance variables
    let cookies = parseCookieHeader(req.headers.cookie)
    let raw_val = cookies[this.config.cookie_name]

    //Guard clauses
    if (!raw_val)
      return null

    //Function body
    let dot_idx = raw_val.indexOf('.')
    if (dot_idx <= 0)
      return null
    let ticket_id = raw_val.slice(0, dot_idx)
    let sig = raw_val.slice(dot_idx + 1)
    if (!/^[A-Za-z0-9_-]{12,64}$/.test(ticket_id) || !sig)
      return null

    let expected_sig = hashSecretToken(`queue_ticket:${ticket_id}`, auth_cfg.secrets.auth_secret).slice(0, 32)
    if (!safeStringEqual(sig, expected_sig))
      return null

    //Return statement
    return ticket_id
  }


  /**
   * Resolves the authenticated account & queue-bypass eligibility for a request using a 5s RAM cache.
   *
   * @param {IncomingMessage} arg0_req
   * @param {ServerAuthConfig} arg1_auth_cfg
   * @param {number} arg2_now_ms
   *
   * @returns {AuthResolutionCacheEntry}
   */
  private resolveRequestAuth (
    arg0_req: IncomingMessage,
    arg1_auth_cfg: ServerAuthConfig,
    arg2_now_ms: number
  ): AuthResolutionCacheEntry {
    //Convert from parameters
    let auth_cfg = arg1_auth_cfg
    let now_ms = arg2_now_ms
    let req = arg0_req

    //Declare local instance variables
    let cookies = parseCookieHeader(req.headers.cookie)
    let session_token = cookies[auth_cfg.session_cookie_name]

    //Guard clauses
    if (!session_token) {
      return {
        bypass: false,
        bypass_reason: null,
        display_name: null,
        email: null,
        expires_at_ms: now_ms,
        role: null,
        user_id: null,
      }
    }

    let cached = this.auth_cache.get(session_token)
    if (cached && cached.expires_at_ms > now_ms)
      return cached

    //Function body
    let resolved: AuthResolutionCacheEntry = {
      bypass: false,
      bypass_reason: null,
      display_name: null,
      email: null,
      expires_at_ms: now_ms + AUTH_CACHE_TTL_MS,
      role: null,
      user_id: null,
    }

    try {
      let db = getOrInitAuthDatabase(this.root_dir, auth_cfg)
      let found = findSessionAndUser(db, auth_cfg, session_token)
      if (found) {
        let user = ensureConfiguredOwnerRole(db, auth_cfg, found.user)
        if (!user.is_suspended) {
          let bypass_eval = evaluateQueueBypassEligibility(this.config_dir, user, db)
          resolved = {
            bypass: bypass_eval.allowed,
            bypass_reason: bypass_eval.reason,
            display_name: user.display_name,
            email: user.email,
            expires_at_ms: now_ms + AUTH_CACHE_TTL_MS,
            role: user.role,
            user_id: user.id,
          }
        }
      }
    } catch (arg0_err) {
      console.error('[QueueManager] Failed resolving session bypass:', arg0_err)
    }

    this.auth_cache.set(session_token, resolved)
    if (this.auth_cache.size > MAX_AUTH_CACHE_ENTRIES) {
      for (; this.auth_cache.size > MAX_AUTH_CACHE_ENTRIES;) {
        let oldest = this.auth_cache.keys().next().value
        if (oldest !== undefined)
          this.auth_cache.delete(oldest)
        else
          break
      }
    }

    //Return statement
    return resolved
  }


  /**
   * Runs expiration pruning and waiting-queue promotion (throttled on hot paths unless forced).
   *
   * @param {number} arg0_now_ms
   * @param {boolean} arg1_force
   *
   * @returns {void}
   */
  private runMaintenance (arg0_now_ms: number, arg1_force: boolean): void {
    //Convert from parameters
    let force = arg1_force
    let now_ms = arg0_now_ms

    //Guard clauses
    if (!force && (now_ms - this.last_maintenance_ms) < MAINTENANCE_THROTTLE_MS)
      return

    //Function body
    this.last_maintenance_ms = now_ms
    this.pruneExpiredEntries(now_ms)
    let pressure = this.sampleRuntimePressure(now_ms, force)
    this.promoteWaitingVisitors(now_ms, pressure)
  }


  /**
   * Samples live foreground HTTP/disk I/O and RSS memory pressure with hysteresis to avoid flapping.
   *
   * @param {number} arg0_now_ms
   * @param {boolean} arg1_force
   *
   * @returns {QueueRuntimePressure}
   */
  private sampleRuntimePressure (arg0_now_ms: number, arg1_force: boolean): QueueRuntimePressure {
    //Convert from parameters
    let force = arg1_force
    let now_ms = arg0_now_ms

    //Guard clauses
    if (!force && (now_ms - this.last_pressure_sample_ms) < PRESSURE_SAMPLE_INTERVAL_MS)
      return this.last_pressure_snapshot

    //Declare local instance variables
    let io_snap = getForegroundIoSnapshot()
    let mem = process.memoryUsage()
    let heap_used_mb = Math.round(mem.heapUsed/(1024*1024))
    let rss_mb = Math.round(mem.rss/(1024*1024))
    let load_reasons: QueueLoadReason[] = []

    //Function body
    if (this.config.auto_trigger_active_http > 0) {
      let release_http = Math.floor(this.config.auto_trigger_active_http*0.8)
      if (io_snap.active_http >= this.config.auto_trigger_active_http)
        this.http_pressure_latched = true
      else if (io_snap.active_http <= release_http)
        this.http_pressure_latched = false
    } else {
      this.http_pressure_latched = false
    }

    if (this.config.auto_trigger_rss_mb > 0) {
      let release_rss = Math.floor(this.config.auto_trigger_rss_mb*0.9)
      if (rss_mb >= this.config.auto_trigger_rss_mb)
        this.rss_pressure_latched = true
      else if (rss_mb <= release_rss)
        this.rss_pressure_latched = false
    } else {
      this.rss_pressure_latched = false
    }

    if (this.http_pressure_latched)
      load_reasons.push('http')
    if (this.rss_pressure_latched)
      load_reasons.push('rss')

    this.last_pressure_sample_ms = now_ms
    this.last_pressure_snapshot = {
      active_disk_io: io_snap.active_disk_io,
      active_http: io_snap.active_http,
      heap_used_mb: heap_used_mb,
      is_load_triggered: load_reasons.length > 0,
      load_reasons: load_reasons,
      rss_mb: rss_mb,
    }

    //Return statement
    return this.last_pressure_snapshot
  }


  /**
   * Appends a signed `HttpOnly` queue ticket cookie to the HTTP response.
   *
   * @param {IncomingMessage} arg0_req
   * @param {ServerResponse} arg1_res
   * @param {ServerAuthConfig} arg2_auth_cfg
   * @param {string} arg3_ticket_id
   *
   * @returns {void}
   */
  private setSignedTicketCookie (
    arg0_req: IncomingMessage,
    arg1_res: ServerResponse,
    arg2_auth_cfg: ServerAuthConfig,
    arg3_ticket_id: string
  ): void {
    //Convert from parameters
    let auth_cfg = arg2_auth_cfg
    let req = arg0_req
    let res = arg1_res
    let ticket_id = arg3_ticket_id

    //Guard clauses
    if (res.headersSent || res.writableEnded)
      return

    //Declare local instance variables
    let sig = hashSecretToken(`queue_ticket:${ticket_id}`, auth_cfg.secrets.auth_secret).slice(0, 32)
    let cookie_val = `${ticket_id}.${sig}`

    //Function body
    appendSetCookie(
      res,
      buildSetCookieHeader(this.config.cookie_name, cookie_val, {
        http_only: true,
        max_age_sec: TICKET_COOKIE_MAX_AGE_SEC,
        path: '/',
        same_site: 'Lax',
        secure: isSecureRequest(req),
      })
    )
  }


  /**
   * Periodically refreshes factory defaults from `common/defines/queue_defines.json5` if modified on disk.
   *
   * @param {number} arg0_now_ms
   *
   * @returns {void}
   */
  private syncConfigIfStale (arg0_now_ms: number): void {
    //Convert from parameters
    let now_ms = arg0_now_ms

    //Guard clauses
    if ((now_ms - this.config_synced_at_ms) < CONFIG_SYNC_INTERVAL_MS)
      return

    //Function body
    this.config_synced_at_ms = now_ms
    let loaded = this.loadConfigFromDiskAndDb()
    this.defaults = loaded.defaults
    this.has_custom_override = loaded.has_custom_override
    this.updated_at = loaded.updated_at
    this.updated_by_email = loaded.updated_by_email
    this.config = loaded.config
  }


  /**
   * Records or updates an active bypassed Owner/Admin session entry for Admin Panel visibility.
   *
   * @param {AuthResolutionCacheEntry} arg0_auth
   * @param {string} arg1_ip
   * @param {number} arg2_now_ms
   * @param {boolean} arg3_count_request
   *
   * @returns {void}
   */
  private touchBypassSession (
    arg0_auth: AuthResolutionCacheEntry,
    arg1_ip: string,
    arg2_now_ms: number,
    arg3_count_request: boolean
  ): void {
    //Convert from parameters
    let auth = arg0_auth
    let count_request = arg3_count_request
    let ip = arg1_ip
    let now_ms = arg2_now_ms

    //Guard clauses
    if (!auth.user_id || !auth.bypass_reason)
      return

    //Function body
    let existing = this.bypass_sessions.get(auth.user_id)
    if (existing) {
      existing.bypass_reason = auth.bypass_reason
      existing.ip_address = ip
      existing.last_seen_at = now_ms
      existing.user_email = auth.email || existing.user_email
      existing.user_name = auth.display_name || existing.user_name
      existing.user_role = auth.role || existing.user_role
      if (count_request)
        existing.request_count += 1
    } else {
      this.counters.total_bypassed += 1
      this.bypass_sessions.set(auth.user_id, {
        bypass_reason: auth.bypass_reason,
        ip_address: ip,
        last_seen_at: now_ms,
        request_count: count_request ? 1 : 0,
        user_email: auth.email || '',
        user_id: auth.user_id,
        user_name: auth.display_name || auth.email || 'Admin',
        user_role: auth.role || 'owner',
      })
    }
  }
}


/**
 * Normalises a requested map URL path for safe storage and post-admission redirect.
 *
 * @param {string} arg0_raw_path
 *
 * @returns {string}
 */
function normaliseTargetPath (arg0_raw_path: string): string {
  //Convert from parameters
  let raw = String(arg0_raw_path || '/').trim()

  //Guard clauses
  if (!raw.startsWith('/') || raw.startsWith('//'))
    return '/'

  //Return statement
  return raw.slice(0, 512)
}


/**
 * Returns (or lazily instantiates) the singleton `QueueManager` for a Dataview instance root.
 *
 * @param {string} arg0_root_dir
 * @param {string} arg1_config_dir
 *
 * @returns {QueueManager}
 */
export function getQueueManager (arg0_root_dir: string, arg1_config_dir: string): QueueManager {
  //Convert from parameters
  let config_dir = path.resolve(arg1_config_dir)
  let root_dir = path.resolve(arg0_root_dir)

  //Declare local instance variables
  let key = `${root_dir}::${config_dir}`
  let existing = queue_managers.get(key)

  //Function body
  if (existing)
    return existing

  let created = new QueueManager(root_dir, config_dir)
  queue_managers.set(key, created)

  //Return statement
  return created
}


/**
 * Invalidates auth/bypass resolution caches across all active queue managers (called on login/logout/role changes).
 *
 * @returns {void}
 */
export function invalidateQueueAuthCache (): void {
  //Function body
  queue_managers.forEach((arg0_mgr) => {
    arg0_mgr.invalidateAuthCache()
  })
}


/**
 * Reloads queue configuration files across all active queue managers (called on `common/defines/queue_defines.json5` HMR).
 *
 * @returns {void}
 */
export function reloadAllQueueManagersConfig (): void {
  //Function body
  clearQueueConfigCache()
  queue_managers.forEach((arg0_mgr) => {
    arg0_mgr.reloadConfig()
  })
}


/**
 * Disposes and clears all active queue managers cleanly on server shutdown.
 *
 * @returns {void}
 */
export function shutdownAllQueueManagers (): void {
  //Function body
  queue_managers.forEach((arg0_mgr) => {
    arg0_mgr.dispose()
  })
  queue_managers.clear()
  clearQueueConfigCache()
}
