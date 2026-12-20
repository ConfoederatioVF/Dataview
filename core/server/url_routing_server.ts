/**
 * Server-side mtime-cached loader and startup budget validator for `common/url/url_routing.json5`.
 *
 * @module core/server/url_routing_server
 */

import fs from 'fs'
import JSON5 from 'json5'
import path from 'path'
import {
  DEFAULT_URL_ROUTING_CONFIG,
  assertDisplayUrlBudget,
  normaliseUrlRoutingConfig,
  type UrlRoutingConfig,
} from '../framework/utils/url_hash_codec.ts'

let cached_routing_config: { config: UrlRoutingConfig; last_check_ms: number; mtime: number; path: string } = {
  config: DEFAULT_URL_ROUTING_CONFIG,
  last_check_ms: 0,
  mtime: -1,
  path: '',
}


/**
 * Loads `common/url/url_routing.json5` with a 2-second mtime throttle, falling back cleanly to defaults.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {UrlRoutingConfig}
 */
export function loadUrlRoutingConfig (arg0_config_dir: string): UrlRoutingConfig {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let cfg_path = path.join(config_dir, 'url', 'url_routing.json5')
  let now_ms = Date.now()

  //Guard clauses
  if (
    cached_routing_config.path === cfg_path &&
    cached_routing_config.mtime >= 0 &&
    (now_ms - cached_routing_config.last_check_ms) < 2000
  )
    return cached_routing_config.config

  //Function body
  cached_routing_config.last_check_ms = now_ms
  cached_routing_config.path = cfg_path
  try {
    if (fs.existsSync(cfg_path)) {
      let st = fs.statSync(cfg_path)
      let mtime = Math.round(st.mtimeMs)
      if (mtime !== cached_routing_config.mtime) {
        let parsed = JSON5.parse(fs.readFileSync(cfg_path, 'utf-8')) as Partial<UrlRoutingConfig>
        cached_routing_config = {
          config: normaliseUrlRoutingConfig(parsed),
          last_check_ms: now_ms,
          mtime: mtime,
          path: cfg_path,
        }
      }
    } else {
      cached_routing_config = {
        config: DEFAULT_URL_ROUTING_CONFIG,
        last_check_ms: now_ms,
        mtime: 0,
        path: cfg_path,
      }
    }
  } catch (arg0_err) {
    console.error('[UrlRoutingServer] Error reading common/url/url_routing.json5:', arg0_err)
  }

  //Return statement
  return cached_routing_config.config
}


/**
 * Validates that the configured hash prefix and maximum collision-extended length satisfy the display-URL budget.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {boolean}
 */
export function validateServerUrlRoutingConfig (arg0_config_dir: string): boolean {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let cfg = loadUrlRoutingConfig(config_dir)
  let worst_case_path = `${cfg.hash_prefix}${'0'.repeat(cfg.hash_max_length)}`
  let within_budget = assertDisplayUrlBudget(cfg.public_origin, worst_case_path, cfg.max_display_url_length)

  //Function body
  if (!within_budget) {
    let full_len = cfg.public_origin.length + worst_case_path.length
    console.error(
      `[UrlRoutingServer] Worst-case hash URL length (${full_len} chars) exceeds max_display_url_length (${cfg.max_display_url_length}).`
    )
  }

  //Return statement
  return within_budget
}

