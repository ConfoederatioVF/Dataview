/**
 * Client-side loader for `common/url/url_ids.json5`.
 *
 * Imports the JSON5 registry via Vite's `?raw` pipeline (avoiding Node `fs`
 * bundling warnings) and hydrates the shared `url_id_registry` synchronously
 * at module evaluation time, keeping it synchronised on config hot-reload.
 *
 * @module core/framework/config/url_ids_client
 */

import JSON5 from 'json5'
import { onConfigUpdate } from './config_hot_reload'
import {
  initUrlIdRegistry,
  type UrlIdRegistryData,
} from '@framework/utils/url_id_registry'
import rawUrlIdsConfig from '../../../common/url/url_ids.json5?raw'

export let URL_ID_REGISTRY_DATA: UrlIdRegistryData = JSON5.parse(rawUrlIdsConfig)

initUrlIdRegistry(URL_ID_REGISTRY_DATA)

onConfigUpdate('url_ids', (arg0_next_config) => {
  if (arg0_next_config && typeof arg0_next_config === 'object') {
    URL_ID_REGISTRY_DATA = arg0_next_config as UrlIdRegistryData
    initUrlIdRegistry(URL_ID_REGISTRY_DATA)
  }
})
