/**
 * Client-side event dispatcher and listener management for real-time config hot reloading.
 *
 * @module framework/config/config_hot_reload
 */

import { applyServerDataVersions } from '../stadester/stadester_cache_version.ts'

export type BordersUpdateListener = (arg0_data: any) => void
export type ConfigUpdateListener = (arg0_data: any) => void
export type LayersUpdateListener = (arg0_layers: Record<string, any>, arg1_sig?: string) => void
export type OverlayGraphUpdateListener = (arg0_data: any) => void
export type ServerReconnectListener = () => void
export type StadesterUpdateListener = (arg0_data: any) => void
export type StatisticalRegionsUpdateListener = (arg0_data: any) => void

let all_borders_listeners: Set<BordersUpdateListener> = new Set()
let all_config_listeners: Map<string, Set<ConfigUpdateListener>> = new Map()
let all_layers_listeners: Set<LayersUpdateListener> = new Set()
let all_overlay_graph_listeners: Set<OverlayGraphUpdateListener> = new Set()
let all_server_reconnect_listeners: Set<ServerReconnectListener> = new Set()
let all_stadester_listeners: Set<StadesterUpdateListener> = new Set()
let all_statistical_regions_listeners: Set<StatisticalRegionsUpdateListener> = new Set()
let ws_was_disconnected = false

/**
 * Notifies all registered listeners for Atlas historical border updates.
 *
 * @param {any} arg0_data
 */
export function notifyBordersUpdate (arg0_data: any): void {
  //Convert from parameters
  let data = arg0_data

  //Guard clauses
  if (!all_borders_listeners || all_borders_listeners.size === 0)
    return

  //Function body
  all_borders_listeners.forEach((arg0_cb) => {
    try {
      arg0_cb(data)
    } catch (arg0_err) {
      console.error('[ConfigHotReload] Error executing borders listener:', arg0_err)
    }
  })
}

/**
 * Notifies all registered listeners for a specific config category.
 *
 * @param {string} arg0_category
 * @param {any} arg1_data
 */
export function notifyConfigUpdate (arg0_category: string, arg1_data: any): void {
  //Convert from parameters
  let category = arg0_category
  let data = arg1_data

  //Declare local instance variables
  let category_listeners = all_config_listeners.get(category)

  //Guard clauses
  if (!category_listeners || category_listeners.size === 0)
    return

  //Function body
  category_listeners.forEach((arg0_cb) => {
    try {
      arg0_cb(data)
    } catch (arg0_err) {
      console.error(`[ConfigHotReload] Error executing listener for category '${category}':`, arg0_err)
    }
  })
}

/**
 * Notifies all registered listeners for layers updates.
 *
 * @param {Record<string, any>} arg0_layers
 * @param {string} [arg1_sig]
 */
export function notifyLayersUpdate (arg0_layers: Record<string, any>, arg1_sig?: string): void {
  //Convert from parameters
  let layers = arg0_layers
  let sig = arg1_sig

  //Guard clauses
  if (!all_layers_listeners || all_layers_listeners.size === 0)
    return

  //Function body
  all_layers_listeners.forEach((arg0_cb) => {
    try {
      arg0_cb(layers, sig)
    } catch (arg0_err) {
      console.error('[ConfigHotReload] Error executing layers listener:', arg0_err)
    }
  })
}


/**
 * Notifies all registered listeners that the dev server HMR WebSocket reconnected after a restart/reload.
 *
 * @returns {void}
 */
export function notifyServerReconnect (): void {
  //Guard clauses
  if (!all_server_reconnect_listeners || all_server_reconnect_listeners.size === 0)
    return

  //Function body
  all_server_reconnect_listeners.forEach((arg0_cb) => {
    try {
      arg0_cb()
    } catch (arg0_err) {
      console.error('[ConfigHotReload] Error executing server reconnect listener:', arg0_err)
    }
  })
}


/**
 * Notifies all registered listeners that newly compiled Graph Overlay caches are ready.
 *
 * @param {any} arg0_data
 */
export function notifyOverlayGraphUpdate (arg0_data: any): void {
  //Convert from parameters
  let data = arg0_data

  //Guard clauses
  if (!all_overlay_graph_listeners || all_overlay_graph_listeners.size === 0)
    return

  //Function body
  all_overlay_graph_listeners.forEach((arg0_cb) => {
    try {
      arg0_cb(data)
    } catch (arg0_err) {
      console.error('[ConfigHotReload] Error executing overlay graph listener:', arg0_err)
    }
  })
}


/**
 * Notifies all registered listeners that statistical region definitions or geometries changed.
 *
 * @param {any} arg0_data
 */
export function notifyStatisticalRegionsUpdate (arg0_data: any): void {
  //Convert from parameters
  let data = arg0_data

  //Guard clauses
  if (!all_statistical_regions_listeners || all_statistical_regions_listeners.size === 0)
    return

  //Function body
  all_statistical_regions_listeners.forEach((arg0_cb) => {
    try {
      arg0_cb(data)
    } catch (arg0_err) {
      console.error('[ConfigHotReload] Error executing statistical regions listener:', arg0_err)
    }
  })
}


/**
 * Notifies all registered listeners for compiled Stadestér cache updates.
 *
 * @param {any} arg0_data
 */
export function notifyStadesterUpdate (arg0_data: any): void {
  //Convert from parameters
  let data = arg0_data

  //Guard clauses
  if (!all_stadester_listeners || all_stadester_listeners.size === 0)
    return

  //Function body
  all_stadester_listeners.forEach((arg0_cb) => {
    try {
      arg0_cb(data)
    } catch (arg0_err) {
      console.error('[ConfigHotReload] Error executing stadester listener:', arg0_err)
    }
  })
}

/**
 * Subscribes a callback to hot updates for a specific configuration category.
 * Returns an unsubscribe function.
 *
 * @param {string} arg0_category
 * @param {ConfigUpdateListener} arg1_callback
 *
 * @returns {() => void}
 */
export function onConfigUpdate (
  arg0_category: string,
  arg1_callback: ConfigUpdateListener
): () => void {
  //Convert from parameters
  let callback = arg1_callback
  let category = arg0_category

  //Declare local instance variables
  let listeners_set: Set<ConfigUpdateListener>

  //Function body
  if (!all_config_listeners.has(category))
    all_config_listeners.set(category, new Set())

  listeners_set = all_config_listeners.get(category)!
  listeners_set.add(callback)

  //Return statement
  return function () {
    listeners_set.delete(callback)
  }
}

/**
 * Subscribes a callback to hot updates for Atlas historical borders.
 * Returns an unsubscribe function.
 *
 * @param {BordersUpdateListener} arg0_callback
 *
 * @returns {() => void}
 */
export function onBordersUpdate (arg0_callback: BordersUpdateListener): () => void {
  //Convert from parameters
  let callback = arg0_callback

  //Function body
  all_borders_listeners.add(callback)

  //Return statement
  return function () {
    all_borders_listeners.delete(callback)
  }
}

/**
 * Subscribes a callback to hot updates for layers definitions.
 * Returns an unsubscribe function.
 *
 * @param {LayersUpdateListener} arg0_callback
 *
 * @returns {() => void}
 */
export function onLayersUpdate (arg0_callback: LayersUpdateListener): () => void {
  //Convert from parameters
  let callback = arg0_callback

  //Function body
  all_layers_listeners.add(callback)

  //Return statement
  return function () {
    all_layers_listeners.delete(callback)
  }
}


/**
 * Subscribes a callback to dev server WebSocket reconnect events after a server-side reload/restart.
 * Returns an unsubscribe function.
 *
 * @param {ServerReconnectListener} arg0_callback
 *
 * @returns {() => void}
 */
export function onServerReconnect (arg0_callback: ServerReconnectListener): () => void {
  //Convert from parameters
  let callback = arg0_callback

  //Function body
  all_server_reconnect_listeners.add(callback)

  //Return statement
  return function () {
    all_server_reconnect_listeners.delete(callback)
  }
}


/**
 * Subscribes a callback to live Graph Overlay cache swap updates.
 * Returns an unsubscribe function.
 *
 * @param {OverlayGraphUpdateListener} arg0_callback
 *
 * @returns {() => void}
 */
export function onOverlayGraphUpdate (arg0_callback: OverlayGraphUpdateListener): () => void {
  //Convert from parameters
  let callback = arg0_callback

  //Function body
  all_overlay_graph_listeners.add(callback)

  //Return statement
  return function () {
    all_overlay_graph_listeners.delete(callback)
  }
}


/**
 * Subscribes a callback to live Statistical Regions definition or geometry updates.
 * Returns an unsubscribe function.
 *
 * @param {StatisticalRegionsUpdateListener} arg0_callback
 *
 * @returns {() => void}
 */
export function onStatisticalRegionsUpdate (arg0_callback: StatisticalRegionsUpdateListener): () => void {
  //Convert from parameters
  let callback = arg0_callback

  //Function body
  all_statistical_regions_listeners.add(callback)

  //Return statement
  return function () {
    all_statistical_regions_listeners.delete(callback)
  }
}


/**
 * Subscribes a callback to hot updates for compiled Stadestér binary caches.
 * Returns an unsubscribe function.
 *
 * @param {StadesterUpdateListener} arg0_callback
 *
 * @returns {() => void}
 */
export function onStadesterUpdate (arg0_callback: StadesterUpdateListener): () => void {
  //Convert from parameters
  let callback = arg0_callback

  //Function body
  all_stadester_listeners.add(callback)

  //Return statement
  return function () {
    all_stadester_listeners.delete(callback)
  }
}

//Initialise Vite HMR listener if running in development environment
if (import.meta.hot) {
  import.meta.hot.on('vite:ws:disconnect', () => {
    ws_was_disconnected = true
  })
  import.meta.hot.on('vite:ws:connect', () => {
    if (ws_was_disconnected) {
      ws_was_disconnected = false
      console.log('[ConfigHotReload] Vite HMR WebSocket reconnected after server reload; notifying listeners.')
      notifyServerReconnect()
    }
  })
  import.meta.hot.on('dataview:stadester-update', (arg0_payload: any) => {
    let payload = arg0_payload
    if (payload?.data_versions)
      applyServerDataVersions(payload.data_versions)
    console.log(`[ConfigHotReload] Received dataview:stadester-update for: ${payload?.dataset || payload?.file || 'stadester cache'}.`)
    notifyStadesterUpdate(payload)
  })
  import.meta.hot.on('dataview:overlay-graph-update', (arg0_payload: any) => {
    let payload = arg0_payload
    if (payload?.data_versions)
      applyServerDataVersions(payload.data_versions)
    else if (typeof payload?.statistical_regions === 'string')
      applyServerDataVersions({ statistical_regions: payload.statistical_regions })
    console.log(`[ConfigHotReload] Received dataview:overlay-graph-update (${payload?.reason || 'refresh'}).`)
    notifyOverlayGraphUpdate(payload)
  })
  import.meta.hot.on('dataview:statistical-regions-update', (arg0_payload: any) => {
    let payload = arg0_payload
    if (typeof payload?.statistical_regions === 'string')
      applyServerDataVersions({ statistical_regions: payload.statistical_regions })
    console.log(`[ConfigHotReload] Received dataview:statistical-regions-update (${payload?.reason || 'refresh'}).`)
    notifyStatisticalRegionsUpdate(payload)
  })
  import.meta.hot.on('dataview:layers-update', (arg0_payload: any) => {
    let payload = arg0_payload
    if (payload?.data_versions)
      applyServerDataVersions(payload.data_versions)
    let next_layers = payload?.layers || payload?.data?.layers || (payload && !payload.type ? payload : null)
    let next_sig = typeof payload?.sig === 'string' ? payload.sig : undefined
    if (next_layers && typeof next_layers === 'object') {
      console.log(`[ConfigHotReload] Received dataview:layers-update for ${Object.keys(next_layers).length} layers.`)
      notifyLayersUpdate(next_layers, next_sig)
    }
  })

  import.meta.hot.on('dataview:borders-update', (arg0_payload: any) => {
    let payload = arg0_payload
    console.log(`[ConfigHotReload] Received dataview:borders-update for: ${payload?.file || payload?.filename || 'atlas boundary data'}.`)
    notifyBordersUpdate(payload)
  })

  import.meta.hot.on('dataview:config-update', (arg0_payload: any) => {
    let payload = arg0_payload
    let category = payload?.category || payload?.data?.category
    let data = payload?.data !== undefined ? payload.data : payload
    if (category) {
      console.log(`[ConfigHotReload] Hot reloaded config category '${category}' in real time.`)
      if (category === 'localisation') {
        notifyConfigUpdate(category, {
          data: data,
          dictionary: payload.dictionary || payload.data || data,
          locale: payload.locale,
        })
      } else {
        notifyConfigUpdate(category, data)
      }
    }
  })
}
