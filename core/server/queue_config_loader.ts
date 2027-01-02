/**
 * Server-side loader and sanitiser for Dataview load-queue configuration.
 *
 * Reads factory defaults from `common/defines/queue_defines.json5` (cached by mtime) and merges
 * optional runtime SQLite overrides saved from the Administration Panel.
 *
 * @module core/server/queue_config_loader
 */

import fs from 'fs'
import JSON5 from 'json5'
import type { DatabaseSync } from 'node:sqlite'
import path from 'path'
import type { QueueConfig, QueueMode } from '../framework/config/queue_types.ts'
import { getStoredQueueSettingsOverride } from './admin_store.ts'

export interface EffectiveQueueConfigResult {
  config: QueueConfig
  defaults: QueueConfig
  has_custom_override: boolean
  updated_at: number | null
  updated_by_email: string | null
}

let DEFAULT_QUEUE_CONFIG: QueueConfig = {
  active_session_ttl_seconds: 300,
  admit_rate_per_minute: 60,
  admissions_paused: false,
  auto_trigger_active_http: 60,
  auto_trigger_rss_mb: 12288,
  cookie_name: 'dataview_queue_ticket',
  custom_message: '',
  max_active_sessions: 100,
  max_queue_size: 2000,
  mode: 'auto',
  poll_interval_seconds: 3,
  waiting_heartbeat_timeout_seconds: 35,
}

let VALID_QUEUE_MODES = new Set<string>(['always', 'auto', 'off'])
let default_config_cache = new Map<string, { config: QueueConfig; mtime: number }>()


/**
 * Clamps a numeric config field safely into `[arg1_min, arg2_max]`, falling back to `arg3_fallback`.
 *
 * @param {any} arg0_raw
 * @param {number} arg1_min
 * @param {number} arg2_max
 * @param {number} arg3_fallback
 *
 * @returns {number}
 */
function clampIntField (
  arg0_raw: any,
  arg1_min: number,
  arg2_max: number,
  arg3_fallback: number
): number {
  //Convert from parameters
  let fallback = arg3_fallback
  let max_val = arg2_max
  let min_val = arg1_min
  let raw = arg0_raw

  //Guard clauses
  if (raw === undefined || raw === null || raw === '')
    return fallback

  //Declare local instance variables
  let parsed = Number(raw)

  //Function body
  if (!Number.isFinite(parsed))
    return fallback

  //Return statement
  return Math.max(min_val, Math.min(max_val, Math.trunc(parsed)))
}


/**
 * Clears the cached default queue config (called on hot reload or server shutdown).
 *
 * @returns {void}
 */
export function clearQueueConfigCache (): void {
  //Function body
  default_config_cache.clear()
}


/**
 * Loads factory queue defaults from `common/defines/queue_defines.json5` with mtime caching.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {QueueConfig}
 */
export function loadDefaultQueueConfig (arg0_config_dir: string): QueueConfig {
  //Convert from parameters
  let config_dir = path.resolve(arg0_config_dir)

  //Declare local instance variables
  let queue_file = path.join(config_dir, 'defines', 'queue_defines.json5')
  let cached = default_config_cache.get(queue_file)

  //Function body
  try {
    if (!fs.existsSync(queue_file))
      return { ...DEFAULT_QUEUE_CONFIG }
    let st = fs.statSync(queue_file)
    let mtime = Math.round(st.mtimeMs)
    if (cached && cached.mtime === mtime)
      return { ...cached.config }

    let raw = fs.readFileSync(queue_file, 'utf-8')
    let parsed = JSON5.parse(raw)
    let sanitised = sanitiseQueueConfigPatch(DEFAULT_QUEUE_CONFIG, parsed)
    default_config_cache.set(queue_file, { config: sanitised, mtime: mtime })
    return { ...sanitised }
  } catch (arg0_err) {
    console.error(`[QueueConfig] Failed reading ${queue_file}:`, arg0_err)
    return { ...DEFAULT_QUEUE_CONFIG }
  }
}


/**
 * Loads the live effective queue configuration by merging any persisted SQLite override
 * row over the factory defaults in `common/defines/queue_defines.json5`.
 *
 * @param {string} arg0_config_dir
 * @param {DatabaseSync} [arg1_db]
 *
 * @returns {EffectiveQueueConfigResult}
 */
export function loadEffectiveQueueConfig (
  arg0_config_dir: string,
  arg1_db?: DatabaseSync
): EffectiveQueueConfigResult {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let db = arg1_db

  //Declare local instance variables
  let defaults = loadDefaultQueueConfig(config_dir)

  //Guard clauses
  if (!db) {
    return {
      config: { ...defaults },
      defaults: defaults,
      has_custom_override: false,
      updated_at: null,
      updated_by_email: null,
    }
  }

  //Function body
  let override = getStoredQueueSettingsOverride(db)
  if (!override) {
    return {
      config: { ...defaults },
      defaults: defaults,
      has_custom_override: false,
      updated_at: null,
      updated_by_email: null,
    }
  }

  //Return statement
  return {
    config: sanitiseQueueConfigPatch(defaults, override.config),
    defaults: defaults,
    has_custom_override: true,
    updated_at: override.updated_at,
    updated_by_email: override.updated_by_email,
  }
}


/**
 * Merges and validates a partial queue configuration patch onto a base `QueueConfig`.
 *
 * @param {QueueConfig} arg0_base
 * @param {any} arg1_patch
 *
 * @returns {QueueConfig}
 */
export function sanitiseQueueConfigPatch (arg0_base: QueueConfig, arg1_patch: any): QueueConfig {
  //Convert from parameters
  let base = arg0_base
  let patch = (arg1_patch && typeof arg1_patch === 'object') ? arg1_patch : {}

  //Declare local instance variables
  let raw_cookie = typeof patch.cookie_name === 'string' ? patch.cookie_name.trim() : ''
  let cookie_name = /^[A-Za-z0-9_-]{4,64}$/.test(raw_cookie) ? raw_cookie : base.cookie_name
  let raw_mode = typeof patch.mode === 'string' ? patch.mode.trim().toLowerCase() : ''
  let mode: QueueMode = VALID_QUEUE_MODES.has(raw_mode) ? (raw_mode as QueueMode) : base.mode
  let custom_message = (typeof patch.custom_message === 'string')
    ? patch.custom_message.replace(/[\r\n]+/g, ' ').trim().slice(0, 400)
    : base.custom_message

  //Return statement
  return {
    active_session_ttl_seconds: clampIntField(patch.active_session_ttl_seconds, 15, 7200, base.active_session_ttl_seconds),
    admit_rate_per_minute: clampIntField(patch.admit_rate_per_minute, 1, 10000, base.admit_rate_per_minute),
    admissions_paused: (typeof patch.admissions_paused === 'boolean')
      ? patch.admissions_paused
      : base.admissions_paused,
    auto_trigger_active_http: clampIntField(patch.auto_trigger_active_http, 0, 10000, base.auto_trigger_active_http),
    auto_trigger_rss_mb: clampIntField(patch.auto_trigger_rss_mb, 0, 262144, base.auto_trigger_rss_mb),
    cookie_name: cookie_name,
    custom_message: custom_message,
    max_active_sessions: clampIntField(patch.max_active_sessions, 0, 100000, base.max_active_sessions),
    max_queue_size: clampIntField(patch.max_queue_size, 1, 100000, base.max_queue_size),
    mode: mode,
    poll_interval_seconds: clampIntField(patch.poll_interval_seconds, 1, 30, base.poll_interval_seconds),
    waiting_heartbeat_timeout_seconds: clampIntField(patch.waiting_heartbeat_timeout_seconds, 10, 600, base.waiting_heartbeat_timeout_seconds),
  }
}
