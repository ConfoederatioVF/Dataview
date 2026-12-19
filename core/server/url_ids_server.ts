/**
 * Server-side mtime-cached loader and startup validator for `common/url/url_ids.json5`.
 *
 * Hydrates the shared isomorphic `url_id_registry` for Node.js server middleware,
 * OpenGraph meta formatting, and preview routing without Vite-specific `?raw` imports.
 *
 * @module core/server/url_ids_server
 */

import fs from 'fs'
import JSON5 from 'json5'
import path from 'path'
import {
  getUrlIdRegistryData,
  initUrlIdRegistry,
  validateUrlIdRegistry,
  type UrlIdRegistryData,
} from '../framework/utils/url_id_registry.ts'
import type { ParsedDataLayer } from './layer_parser.ts'

let cached_server_registry: { data: UrlIdRegistryData | null; last_check_ms: number; mtime: number } = {
  data: null,
  last_check_ms: 0,
  mtime: -1,
}


/**
 * Collects all top-level and nested sub-layer IDs from the server's parsed layer map.
 *
 * @param {Record<string, ParsedDataLayer>} arg0_layers
 *
 * @returns {string[]}
 */
function collectLiveLayerIds (arg0_layers: Record<string, ParsedDataLayer>): string[] {
  //Convert from parameters
  let layers = arg0_layers || {}

  //Declare local instance variables
  let ids: string[] = []
  let keys = Object.keys(layers)

  //Function body
  for (let i = 0; i < keys.length; i++) {
    let layer = layers[keys[i]]
    if (!layer || !layer.id)
      continue
    ids.push(layer.id)
    if (Array.isArray(layer.sub_layers)) {
      for (let x = 0; x < layer.sub_layers.length; x++) {
        if (layer.sub_layers[x]?.id)
          ids.push(layer.sub_layers[x].id)
      }
    }
  }

  //Return statement
  return ids
}


/**
 * Loads `common/url/url_ids.json5` with a 2-second mtime stat throttle and installs it into `url_id_registry`.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {UrlIdRegistryData | null}
 */
export function ensureServerUrlIdRegistryLoaded (arg0_config_dir: string): UrlIdRegistryData | null {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let now_ms = Date.now()
  let registry_path = path.join(config_dir, 'url', 'url_ids.json5')

  //Guard clauses
  if (
    cached_server_registry.data &&
    cached_server_registry.mtime >= 0 &&
    (now_ms - cached_server_registry.last_check_ms) < 2000 &&
    getUrlIdRegistryData()
  )
    return cached_server_registry.data

  //Function body
  cached_server_registry.last_check_ms = now_ms
  try {
    if (fs.existsSync(registry_path)) {
      let st = fs.statSync(registry_path)
      let mtime = Math.round(st.mtimeMs)
      if (mtime !== cached_server_registry.mtime || !cached_server_registry.data || !getUrlIdRegistryData()) {
        let parsed = JSON5.parse(fs.readFileSync(registry_path, 'utf-8')) as UrlIdRegistryData
        cached_server_registry = {
          data: parsed,
          last_check_ms: now_ms,
          mtime: mtime,
        }
        initUrlIdRegistry(parsed)
      }
    }
  } catch (arg0_err) {
    console.error('[UrlIdsServer] Failed reading common/url/url_ids.json5:', arg0_err)
  }

  //Return statement
  return cached_server_registry.data
}


/**
 * Loads the URL ID registry and runs integrity + live-layer coverage checks, logging any errors or warnings.
 *
 * @param {string} arg0_config_dir
 * @param {Record<string, ParsedDataLayer>} [arg1_layers]
 *
 * @returns {boolean}
 */
export function validateServerUrlIdRegistry (
  arg0_config_dir: string,
  arg1_layers?: Record<string, ParsedDataLayer>
): boolean {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let layers = arg1_layers || {}

  //Declare local instance variables
  let data = ensureServerUrlIdRegistryLoaded(config_dir)

  //Guard clauses
  if (!data) {
    console.error('[UrlIdsServer] Could not load common/url/url_ids.json5 during startup validation.')
    return false
  }

  //Function body
  let live_ids = collectLiveLayerIds(layers)
  let validation = validateUrlIdRegistry(data, live_ids)

  for (let i = 0; i < validation.errors.length; i++)
    console.error(`[UrlIdsServer] Registry error: ${validation.errors[i]}`)
  for (let i = 0; i < validation.warnings.length; i++)
    console.warn(`[UrlIdsServer] Registry warning: ${validation.warnings[i]}`)

  //Return statement
  return validation.valid
}
