/**
 * Client-side loader for `common/url/url_routing.json5`.
 *
 * Imports the JSON5 dual-routing configuration via Vite's `?raw` pipeline
 * (avoiding Node `fs` bundling warnings) and keeps it synchronised on
 * configuration hot-reload.
 *
 * @module core/framework/config/url_routing_client
 */

import JSON5 from 'json5'
import { onConfigUpdate } from './config_hot_reload'
import {
  DEFAULT_URL_ROUTING_CONFIG,
  normaliseUrlRoutingConfig,
  type UrlRoutingConfig,
} from '@framework/utils/url_hash_codec.ts'
import rawUrlRoutingConfig from '../../../common/url/url_routing.json5?raw'

let parsed_initial_config: Partial<UrlRoutingConfig> = {}

try {
  parsed_initial_config = JSON5.parse(rawUrlRoutingConfig)
} catch (arg0_err) {
  console.error('[UrlRoutingClient] Failed parsing common/url/url_routing.json5:', arg0_err)
  parsed_initial_config = DEFAULT_URL_ROUTING_CONFIG
}

export let URL_ROUTING_CONFIG: UrlRoutingConfig = normaliseUrlRoutingConfig(parsed_initial_config)

onConfigUpdate('url_routing', (arg0_next_config) => {
  if (arg0_next_config && typeof arg0_next_config === 'object')
    URL_ROUTING_CONFIG = normaliseUrlRoutingConfig(arg0_next_config as Partial<UrlRoutingConfig>)
})

