import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import fs from 'fs'
import path from 'path'
import JSON5 from 'json5'
import { clearOptimisationConfigCache } from './core/framework/config/optimisation.ts'
import { createApiMiddleware } from './core/server/api_middleware.ts'
import { clearAtlasConfigCache } from './core/server/atlas_config_loader.ts'
import { AtlasBordersService } from './core/server/AtlasBordersService.ts'
import { ensureSubadminFreshness, registerSubadminRefreshListener } from './core/server/atlas_subadmin_refresh.ts'
import { shutdownActiveCompilerSubprocesses } from './core/server/compiler_subprocess_utils.ts'
import { CommonDefines } from './core/server/common_defines.ts'
import { FilepathDefines } from './core/server/filepath_defines.ts'
import { clearHollingerVectorStore } from './core/server/hollinger_vector_store.ts'
import { loadAndParseLayers } from './core/server/layer_parser.ts'
import { refreshRasterBmpPaths } from './core/server/raster_bmp_cache.ts'
import { refreshRasterCubePaths } from './core/server/raster_cube_service.ts'
import {
  ensureOverlayGraphFreshness,
  registerOverlayGraphRefreshListener,
} from './core/server/overlay_graph_refresh.ts'
import { clearRegionalMaskCaches } from './core/server/overlay_graph_region_mask.ts'
import { clearOverlayGraphServerCache } from './core/server/overlay_graph_service.ts'
import {
  clearStatisticalRegionsServerCache,
  getStatisticalRegionsVersionToken,
} from './core/server/overlay_graph_statistical_regions.ts'
import { clearRasterPyramidCaches, refreshRasterPyramidPaths } from './core/server/raster_pyramid_service.ts'
import { closeRasterPackStore } from './core/server/raster_pack_store.ts'
import { closeAllTimelapsePacks } from './core/server/raster_timelapse_pack.ts'
import {
  ensureRasterCachesFreshness,
  registerRasterCacheRefreshListener,
} from './core/server/raster_pack_refresh.ts'
import { clearDemographicsServiceCaches } from './core/server/raster_demographics_service.ts'
import { clearCompressedBordersCache } from './core/server/routes/atlas_routes.ts'
import { clearCompressedCitiesCache } from './core/server/routes/stadester_routes.ts'
import { clearStadesterConfigCache } from './core/server/stadester_config_loader.ts'
import { clearStadesterLoaderCache } from './core/server/stadester_loader.ts'
import { clearCityMetadataCache } from './core/server/stadester_metadata.ts'
import { clearStadesterQueryCaches } from './core/server/stadester_queries.ts'
import { shutdownOgPreviewService } from './core/server/og_preview_service.ts'
import { clearAuthConfigCache } from './core/server/auth_config_loader.ts'
import { clearServerPermissionsCache } from './core/server/auth_permissions_server.ts'
import { closeAllAuthStores } from './core/server/auth_store.ts'
import { reloadAllQueueManagersConfig, shutdownAllQueueManagers } from './core/server/queue_manager.ts'
import { flushAndResetIpGuardCache } from './core/server/security_ip_guard.ts'
import { shutdownUrlHashStore } from './core/server/url_hash_store.ts'

let active_dev_api_middleware: any = null
let atlas_file_mtimes = new Map<string, number>()
let dataview_hot_timeouts = new Map<string, NodeJS.Timeout>()
let default_server_port = CommonDefines.getPort(path.resolve(import.meta.dirname, './common'))
let stadester_manifest_mtimes = new Map<string, number>()
let subadmin_manifest_mtime = 0
let tailwind_css_hmr_timeout: NodeJS.Timeout | null = null


/**
 * Configures production-safe HTTP socket timeouts and error handling on a Vite HTTP server
 * to prevent slowloris/zombie keep-alive socket exhaustion under reverse proxies (e.g. cloudflared).
 *
 * @param {any} arg0_http_server
 *
 * @returns {void}
 */
function configureHttpServerHardening (arg0_http_server: any): void {
  //Convert from parameters
  let http_server = arg0_http_server

  //Guard clauses
  if (!http_server)
    return

  //Function body
  if (typeof http_server.keepAliveTimeout === 'number')
    http_server.keepAliveTimeout = 65000
  if (typeof http_server.headersTimeout === 'number')
    http_server.headersTimeout = 66000
  if (typeof http_server.requestTimeout === 'number')
    http_server.requestTimeout = 120000
  if (typeof http_server.connectionsCheckingInterval === 'number')
    http_server.connectionsCheckingInterval = 15000

  if (typeof http_server.on === 'function') {
    http_server.on('clientError', (arg0_err: NodeJS.ErrnoException, arg1_socket: any) => {
      if (arg0_err?.code === 'ECONNRESET' || !arg1_socket?.writable)
        return
      try {
        arg1_socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      } catch {}
    })
  }
}


/**
 * Broadcasts an HMR custom payload across all available Vite server hot channels.
 *
 * @param {any} arg0_server
 * @param {string} arg1_event
 * @param {any} arg2_data
 *
 * @returns {void}
 */
function broadcastHotMessage (arg0_server: any, arg1_event: string, arg2_data: any): void {
  //Convert from parameters
  let server = arg0_server
  let event = arg1_event
  let data = arg2_data

  //Declare local instance variables
  let payload = {
    data: data,
    event: event,
    type: 'custom',
  }

  //Function body
  try {
    let client_hot = server.environments?.client?.hot
    if (client_hot && typeof client_hot.send === 'function') {
      client_hot.send(event, data)
    } else if (server.ws && typeof server.ws.send === 'function') {
      server.ws.send(payload)
    } else if (server.hot && typeof server.hot.send === 'function') {
      server.hot.send(event, data)
    }
  } catch (arg0_err) {
    console.error(`[HMR] Failed to broadcast event '${event}':`, arg0_err)
  }
}


/**
 * Custom Vite plugin providing backend API middleware, hot update handling,
 * and prevention of forced client-side hard reloads.
 *
 * @returns {Plugin}
 */
function dataviewBackendPlugin (): Plugin {
  //Return statement
  return {
    name: 'dataview-backend',
    enforce: 'pre',
    closeBundle () {
      let banner_src = path.resolve(import.meta.dirname, './og_banner.jpg')
      let banner_dst = path.resolve(import.meta.dirname, './dist/og_banner.jpg')
      if (fs.existsSync(banner_src) && fs.existsSync(path.dirname(banner_dst))) {
        try {
          fs.copyFileSync(banner_src, banner_dst)
        } catch (arg0_err) {
          console.error('[Build] Failed copying og_banner.jpg into dist/:', arg0_err)
        }
      }
    },
    configurePreviewServer (arg0_server) {
      //Convert from parameters
      let server = arg0_server

      //Declare local instance variables
      let get_local_origin = () => {
        let addr = server.httpServer?.address()
        let port = (addr && typeof addr === 'object' && addr.port)
          ? addr.port
          : CommonDefines.getPort(path.resolve(import.meta.dirname, './common'))
        return `http://127.0.0.1:${port}`
      }

      //Function body
      let preview_stadester_watchers: fs.FSWatcher[] = []
      let preview_manifest_mtimes = new Map<string, number>()

      try {
        let defines = FilepathDefines.get()
        let stadester_cache_root = path.resolve(import.meta.dirname, defines.root_folders.l_stad_cache || './data/stadester/cache')
        if (fs.existsSync(stadester_cache_root)) {
          let cache_dirs = fs.readdirSync(stadester_cache_root, { withFileTypes: true })
          for (let i = 0; i < cache_dirs.length; i++) {
            if (!cache_dirs[i].isDirectory())
              continue
            let cache_dir_path = path.join(stadester_cache_root, cache_dirs[i].name)
            let manifest_file = path.join(cache_dir_path, 'build_manifest.json')
            let norm_man = manifest_file.replace(/\\/g, '/')
            if (fs.existsSync(manifest_file)) {
              try {
                preview_manifest_mtimes.set(norm_man, fs.statSync(manifest_file).mtimeMs)
              } catch {}
            }
            try {
              let dir_watcher = fs.watch(cache_dir_path, (_arg0_evt, arg1_filename) => {
                if (arg1_filename && String(arg1_filename).replace(/\\/g, '/') !== 'build_manifest.json')
                  return
                if (!fs.existsSync(manifest_file))
                  return
                try {
                  let cur_mtime = fs.statSync(manifest_file).mtimeMs
                  if (preview_manifest_mtimes.get(norm_man) === cur_mtime)
                    return
                  preview_manifest_mtimes.set(norm_man, cur_mtime)
                  clearStadesterConfigCache()
                  clearStadesterLoaderCache()
                  clearStadesterQueryCaches()
                  clearCityMetadataCache()
                  clearCompressedCitiesCache()
                  ensureOverlayGraphFreshness('preview-stadester-rebuild', { force: true })
                  console.log(`[Preview] Cleared Stadestér caches and scheduled Graph Overlay auto-refresh after rebuild: ${norm_man}`)
                } catch {}
              })
              dir_watcher.on('error', (arg0_err) => {
                console.warn(`[Preview] Stadestér fs.watch error (${cache_dir_path}):`, arg0_err)
              })
              preview_stadester_watchers.push(dir_watcher)
            } catch {}
          }
        }
      } catch {}

      let preview_api_middleware = createApiMiddleware({
        configDir: path.resolve(import.meta.dirname, './common'),
        exportsDir: path.resolve(import.meta.dirname, './exports'),
        getLocalOrigin: get_local_origin,
        isPreview: true,
        rootDir: import.meta.dirname,
      })

      if (server.httpServer) {
        configureHttpServerHardening(server.httpServer)
        server.httpServer.once('close', () => {
          for (let i = 0; i < preview_stadester_watchers.length; i++) {
            try {
              preview_stadester_watchers[i].close()
            } catch {}
          }
          preview_stadester_watchers = []
          if (typeof (preview_api_middleware as any).dispose === 'function')
            (preview_api_middleware as any).dispose()
          shutdownActiveCompilerSubprocesses()
          flushAndResetIpGuardCache()
          shutdownAllQueueManagers()
          closeAllAuthStores()
          closeRasterPackStore()
          closeAllTimelapsePacks()
          shutdownUrlHashStore(path.resolve(import.meta.dirname, './common'))
          void shutdownOgPreviewService()
        })
      }

      server.middlewares.use(preview_api_middleware)
    },
    configureServer (arg0_server) {
      //Convert from parameters
      let server = arg0_server

      //Declare local instance variables
      let env_values: any[]
      let heartbeat_interval: NodeJS.Timeout

      //Function body
      patchHotChannelSend(server.ws, server)
      patchHotChannelSend(server.hot, server)
      if (server.environments) {
        env_values = Object.values(server.environments)
        for (let i = 0; i < env_values.length; i++)
          patchHotChannelSend(env_values[i]?.hot, server)
      }

      //Keep HMR WebSocket connections alive across reverse proxies and mobile NATs
      heartbeat_interval = setInterval(() => {
        broadcastHotMessage(server, 'dataview:heartbeat', { t: Date.now() })
      }, 25000)
      if (typeof heartbeat_interval.unref === 'function')
        heartbeat_interval.unref()

      let unsubscribe_subadmin = registerSubadminRefreshListener((arg0_info) => {
        let config_dir = path.resolve(import.meta.dirname, './common')
        clearRegionalMaskCaches()
        clearStatisticalRegionsServerCache()
        broadcastHotMessage(server, 'dataview:borders-update', {
          file: 'data/atlas/cache/subadmin_v3/manifest.json',
          filename: 'manifest.json',
          levels: arg0_info.levels,
          manifest_sig: arg0_info.manifest_sig,
          reason: arg0_info.reason,
          timestamp: Date.now(),
        })
        broadcastHotMessage(server, 'dataview:statistical-regions-update', {
          reason: arg0_info.reason,
          statistical_regions: getStatisticalRegionsVersionToken(config_dir),
          timestamp: Date.now(),
        })
      })

      let unsubscribe_overlay_graph = registerOverlayGraphRefreshListener((arg0_info) => {
        let config_dir = path.resolve(import.meta.dirname, './common')
        let reloaded = (active_dev_api_middleware && typeof active_dev_api_middleware.reloadLayersRegistry === 'function')
          ? active_dev_api_middleware.reloadLayersRegistry()
          : null
        broadcastHotMessage(server, 'dataview:overlay-graph-update', {
          data_versions: reloaded?.data_versions,
          reason: arg0_info.reason,
          rebuilt_targets: arg0_info.rebuilt_targets,
          statistical_regions: getStatisticalRegionsVersionToken(config_dir),
          timestamp: arg0_info.timestamp,
        })
      })

      let unsubscribe_raster_packs = registerRasterCacheRefreshListener((arg0_info) => {
        broadcastHotMessage(server, 'dataview:raster-cache-refreshed', {
          hollinger_vector_rebuilt: arg0_info.hollinger_vector_rebuilt,
          reason: arg0_info.reason,
          rebuilt_dvpk: arg0_info.rebuilt_dvpk,
          rebuilt_timelapse_layers: arg0_info.rebuilt_timelapse_layers,
          timestamp: arg0_info.timestamp,
        })
      })

      let layers_fs_watcher: fs.FSWatcher | null = null
      let overlay_graph_cfg_watcher: fs.FSWatcher | null = null
      let stadester_fs_watchers: fs.FSWatcher[] = []

      if (server.httpServer) {
        configureHttpServerHardening(server.httpServer)
        server.httpServer.once('close', () => {
          clearInterval(heartbeat_interval)
          dataview_hot_timeouts.forEach((arg0_t) => clearTimeout(arg0_t))
          dataview_hot_timeouts.clear()
          if (tailwind_css_hmr_timeout) {
            clearTimeout(tailwind_css_hmr_timeout)
            tailwind_css_hmr_timeout = null
          }
          unsubscribe_subadmin()
          unsubscribe_overlay_graph()
          unsubscribe_raster_packs()
          shutdownActiveCompilerSubprocesses()
          flushAndResetIpGuardCache()
          shutdownAllQueueManagers()
          closeAllAuthStores()
          closeRasterPackStore()
          closeAllTimelapsePacks()
          shutdownUrlHashStore(path.resolve(import.meta.dirname, './common'))
          void shutdownOgPreviewService()
          if (layers_fs_watcher) {
            try {
              layers_fs_watcher.close()
            } catch {}
            layers_fs_watcher = null
          }
          if (overlay_graph_cfg_watcher) {
            try {
              overlay_graph_cfg_watcher.close()
            } catch {}
            overlay_graph_cfg_watcher = null
          }
          for (let i = 0; i < stadester_fs_watchers.length; i++) {
            try {
              stadester_fs_watchers[i].close()
            } catch {}
          }
          stadester_fs_watchers = []
          if (active_dev_api_middleware && typeof active_dev_api_middleware.dispose === 'function')
            active_dev_api_middleware.dispose()
          active_dev_api_middleware = null
        })
      }

      //Explicitly watch common/ and localisation/ directories to ensure non-module JSON5 edits trigger HMR
      let common_layers_dir = path.resolve(import.meta.dirname, './common/layers')
      server.watcher.add(path.resolve(import.meta.dirname, './common'))
      server.watcher.add(path.resolve(import.meta.dirname, './common/defines'))
      server.watcher.add(common_layers_dir)
      server.watcher.add(path.resolve(import.meta.dirname, './localisation'))

      //Direct fs.watch on common/layers guarantees instant Windows detection even on atomic editor saves
      if (fs.existsSync(common_layers_dir)) {
        try {
          layers_fs_watcher = fs.watch(common_layers_dir, (_arg0_evt, arg1_filename) => {
            if (!arg1_filename)
              return
            let fname = String(arg1_filename).replace(/\\/g, '/')
            if (!fname.endsWith('.json5') && !fname.endsWith('.json'))
              return
            debouncedHandleDataviewHotUpdate(path.join(common_layers_dir, fname), server)
          })
          layers_fs_watcher.on('error', (arg0_err) => {
            console.warn('[HMR] common/layers fs.watch error:', arg0_err)
          })
        } catch {}
      }

      //Direct fs.watch on common/overlay_graph guarantees instant live refresh for regional_presets.json5 & overlay_graph.json5
      let common_og_dir = path.resolve(import.meta.dirname, './common/overlay_graph')
      if (fs.existsSync(common_og_dir)) {
        server.watcher.add(common_og_dir)
        try {
          overlay_graph_cfg_watcher = fs.watch(common_og_dir, (_arg0_evt, arg1_filename) => {
            if (!arg1_filename)
              return
            let fname = String(arg1_filename).replace(/\\/g, '/')
            if (!fname.endsWith('.json5') && !fname.endsWith('.json'))
              return
            debouncedHandleDataviewHotUpdate(path.join(common_og_dir, fname), server)
          })
          overlay_graph_cfg_watcher.on('error', (arg0_err) => {
            console.warn('[HMR] common/overlay_graph fs.watch error:', arg0_err)
          })
        } catch {}
      }

      let ne_countries_fp = path.resolve(import.meta.dirname, './public/data/ne_50m_admin_0_countries.geojson')
      if (fs.existsSync(ne_countries_fp))
        server.watcher.add(ne_countries_fp)

      try {
        let defines = FilepathDefines.get()
        let atlas_root = path.resolve(import.meta.dirname, defines.root_folders.l_atlas || './data/atlas')
        if (fs.existsSync(atlas_root)) {
          let atlas_entries = fs.readdirSync(atlas_root)
          for (let i = 0; i < atlas_entries.length; i++) {
            let entry_name = atlas_entries[i]
            if (entry_name.endsWith('.naissance') || entry_name.endsWith('.geojson') || entry_name.endsWith('_subadmin_sources.json')) {
              let full_entry_path = path.join(atlas_root, entry_name)
              let norm_entry = full_entry_path.replace(/\\/g, '/')
              try {
                atlas_file_mtimes.set(norm_entry, fs.statSync(full_entry_path).mtimeMs)
                server.watcher.add(full_entry_path)
              } catch {}
            } else if (entry_name === 'polity_abbreviations.json5' || entry_name === 'polity_short_names.json5') {
              try {
                server.watcher.add(path.join(atlas_root, entry_name))
              } catch {}
            }
          }
          let states_file = defines.filepaths.atlas_states
          if (states_file && fs.existsSync(states_file)) {
            try {
              atlas_file_mtimes.set(states_file.replace(/\\/g, '/'), fs.statSync(states_file).mtimeMs)
              server.watcher.add(states_file)
            } catch {}
          }
          let subadmin_v3_dir = path.join(atlas_root, 'cache', 'subadmin_v3')
          let subadmin_manifest_fp = path.join(subadmin_v3_dir, 'manifest.json')
          if (fs.existsSync(subadmin_manifest_fp)) {
            try {
              subadmin_manifest_mtime = fs.statSync(subadmin_manifest_fp).mtimeMs
              server.watcher.add(subadmin_manifest_fp)
            } catch {}
          } else if (fs.existsSync(subadmin_v3_dir)) {
            server.watcher.add(subadmin_v3_dir)
          }
        }
        let stadester_cache_root = path.resolve(import.meta.dirname, defines.root_folders.l_stad_cache || './data/stadester/cache')
        if (fs.existsSync(stadester_cache_root)) {
          let cache_dirs = fs.readdirSync(stadester_cache_root, { withFileTypes: true })
          for (let i = 0; i < cache_dirs.length; i++) {
            if (!cache_dirs[i].isDirectory())
              continue
            let cache_dir_path = path.join(stadester_cache_root, cache_dirs[i].name)
            let manifest_file = path.join(cache_dir_path, 'build_manifest.json')
            if (fs.existsSync(manifest_file)) {
              let norm_man = manifest_file.replace(/\\/g, '/')
              try {
                stadester_manifest_mtimes.set(norm_man, fs.statSync(manifest_file).mtimeMs)
                server.watcher.add(manifest_file)
              } catch {}
            }
            try {
              let dir_watcher = fs.watch(cache_dir_path, (_arg0_evt, arg1_filename) => {
                if (arg1_filename && String(arg1_filename).replace(/\\/g, '/') !== 'build_manifest.json')
                  return
                if (fs.existsSync(manifest_file))
                  debouncedHandleDataviewHotUpdate(manifest_file, server)
              })
              dir_watcher.on('error', (arg0_err) => {
                console.warn(`[HMR] Stadestér fs.watch error (${cache_dir_path}):`, arg0_err)
              })
              stadester_fs_watchers.push(dir_watcher)
            } catch {}
          }
        }
      } catch {}

      server.watcher.on('all', (arg0_event, arg1_file_path) => {
        if (arg0_event === 'change' || arg0_event === 'unlink' || arg0_event === 'add') {
          debouncedHandleDataviewHotUpdate(arg1_file_path, server)
          if (isTailwindSourceFile(arg1_file_path)) {
            if (arg0_event === 'add' || arg0_event === 'unlink') {
              scheduleTailwindCssHmr(server, `tailwind-source-${arg0_event}`)
            } else {
              let norm_fp = String(arg1_file_path).replace(/\\/g, '/')
              let is_js_file = /\.[cm]?[jt]sx?$/i.test(norm_fp)
              let client_graph = server.environments?.client?.moduleGraph || server.moduleGraph
              let tracked_mods = client_graph?.getModulesByFile?.(norm_fp)
              if (!is_js_file || !tracked_mods || tracked_mods.size === 0)
                scheduleTailwindCssHmr(server, 'tailwind-source-change')
            }
          }
        }
      })

      let get_dev_local_origin = () => {
        let addr = server.httpServer?.address()
        let port = (addr && typeof addr === 'object' && addr.port)
          ? addr.port
          : CommonDefines.getPort(path.resolve(import.meta.dirname, './common'))
        return `http://127.0.0.1:${port}`
      }

      let dev_api_middleware = createApiMiddleware({
        configDir: path.resolve(import.meta.dirname, './common'),
        exportsDir: path.resolve(import.meta.dirname, './exports'),
        getLocalOrigin: get_dev_local_origin,
        isPreview: false,
        rootDir: import.meta.dirname,
        transformHtml: (arg0_url, arg1_html) => server.transformIndexHtml(arg0_url, arg1_html),
      })
      active_dev_api_middleware = dev_api_middleware
      server.middlewares.use(dev_api_middleware)
    },
    handleHotUpdate (arg0_ctx) {
      //Convert from parameters
      let ctx = arg0_ctx

      //Return statement
      return debouncedHandleDataviewHotUpdate(ctx.file, ctx.server) as any
    },
    hotUpdate: {
      order: 'pre',
      handler (arg0_ctx) {
        //Convert from parameters
        let ctx = arg0_ctx

        //Return statement
        return debouncedHandleDataviewHotUpdate(ctx.file, ctx.server) as any
      },
    },
    transform (arg0_code, arg1_id) {
      //Convert from parameters
      let code = arg0_code
      let id = arg1_id

      //Declare local instance variables
      let normalized_id = id.replace(/\\/g, '/')
      let patched_code: string

      //Guard clauses
      if (!normalized_id.includes('/vite/dist/client/') || !normalized_id.endsWith('.mjs'))
        return null

      //Function body
      //1. Reconnect WebSocket silently on disconnect (calling disconnect first to clear previous pingIntervalId)
      patched_code = code.replace(
        /await\s+waitForSuccessfulPing\(url\.href\);\s*location\.reload\(\);/g,
        'await waitForSuccessfulPing(url.href); try { await transport.disconnect?.(); } catch {} try { await transport.connect(createHMRHandler(handleMessage)); } catch {}'
      )

      //2. Neutralise all remaining forced page reloads in the Vite client runtime
      patched_code = patched_code.replace(/location\.reload\(\)/g, 'void 0')

      //Return statement
      return {
        code: patched_code,
        map: null,
      }
    },
  }
}


/**
 * Debounced wrapper for processing hot update events for configuration, layer, and localisation files.
 *
 * @param {string} arg0_file
 * @param {any} arg1_server
 *
 * @returns {Array<any> | undefined}
 */
function debouncedHandleDataviewHotUpdate (arg0_file: string, arg1_server: any): any[] | void {
  //Convert from parameters
  let file = arg0_file
  let server = arg1_server

  //Declare local instance variables
  let existing_timeout: NodeJS.Timeout | undefined
  let normalized_file = path.resolve(file).replace(/\\/g, '/')
  let normalized_lower = normalized_file.toLowerCase()
  let is_atlas_file = Boolean(
    !normalized_lower.includes('/data/atlas/cache/') &&
    !normalized_lower.includes('/data/atlas/temp/') &&
    (
      normalized_lower.endsWith('.naissance') ||
      (normalized_lower.includes('/data/atlas/') && normalized_lower.endsWith('.geojson')) ||
      (normalized_lower.includes('/data/atlas/') && normalized_lower.endsWith('_subadmin_sources.json'))
    )
  )
  let is_atlas_polity_names = (
    normalized_lower.endsWith('/data/atlas/polity_abbreviations.json5') ||
    normalized_lower.endsWith('/data/atlas/polity_short_names.json5')
  )
  let is_atlas_states = normalized_lower.endsWith('/data/atlas/temp/states.json')
  let is_natural_earth = normalized_lower.endsWith('/public/data/ne_50m_admin_0_countries.geojson')
  let is_subadmin_manifest = normalized_lower.endsWith('/data/atlas/cache/subadmin_v3/manifest.json')
  let is_stadester_cache = normalized_lower.includes('/data/stadester/cache/') && normalized_lower.endsWith('/build_manifest.json')
  let timeout_handle: NodeJS.Timeout

  //Guard clauses
  if (is_atlas_polity_names)
    return undefined

  if (
    !is_atlas_file &&
    !is_atlas_states &&
    !is_natural_earth &&
    !is_subadmin_manifest &&
    !is_stadester_cache &&
    (
      normalized_lower.includes('/data/') ||
      normalized_lower.includes('/dist/') ||
      normalized_lower.includes('/exports/') ||
      normalized_lower.includes('/.agents/') ||
      normalized_lower.includes('/docs/') ||
      normalized_lower.includes('/tests/') ||
      normalized_lower.endsWith('.log') ||
      normalized_lower.includes('/.git/')
    )
  )
    return []

  if (!is_atlas_file && !is_atlas_states && !is_natural_earth && !is_subadmin_manifest && !is_stadester_cache && !normalized_lower.includes('/common/') && !normalized_lower.includes('/localisation/'))
    return undefined

  //Function body
  existing_timeout = dataview_hot_timeouts.get(normalized_file)
  if (existing_timeout)
    clearTimeout(existing_timeout)

  let debounce_delay = normalized_file.endsWith('.naissance') ? 1000 : 100
  timeout_handle = setTimeout(() => {
    dataview_hot_timeouts.delete(normalized_file)
    handleDataviewHotUpdate(file, server)
  }, debounce_delay)
  dataview_hot_timeouts.set(normalized_file, timeout_handle)

  //Return statement
  return []
}


/**
 * Processes hot update events for configuration, layer, and localisation files.
 *
 * @param {string} arg0_file
 * @param {any} arg1_server
 *
 * @returns {Array<any> | undefined}
 */
function handleDataviewHotUpdate (arg0_file: string, arg1_server: any): any[] | void {
  //Convert from parameters
  let file = arg0_file
  let server = arg1_server

  //Declare local instance variables
  let normalized_file = path.resolve(file).replace(/\\/g, '/')
  let normalized_lower = normalized_file.toLowerCase()
  let is_atlas_file = Boolean(
    !normalized_lower.includes('/data/atlas/cache/') &&
    !normalized_lower.includes('/data/atlas/temp/') &&
    (
      normalized_lower.endsWith('.naissance') ||
      (normalized_lower.includes('/data/atlas/') && normalized_lower.endsWith('.geojson')) ||
      (normalized_lower.includes('/data/atlas/') && normalized_lower.endsWith('_subadmin_sources.json'))
    )
  )
  let is_atlas_polity_names = (
    normalized_lower.endsWith('/data/atlas/polity_abbreviations.json5') ||
    normalized_lower.endsWith('/data/atlas/polity_short_names.json5')
  )
  let is_atlas_states = normalized_lower.endsWith('/data/atlas/temp/states.json')
  let is_natural_earth = normalized_lower.endsWith('/public/data/ne_50m_admin_0_countries.geojson')
  let is_subadmin_manifest = normalized_lower.endsWith('/data/atlas/cache/subadmin_v3/manifest.json')
  let is_stadester_cache = normalized_lower.includes('/data/stadester/cache/') && normalized_lower.endsWith('/build_manifest.json')

  //Guard clauses
  if (is_atlas_polity_names)
    return undefined

  if (
    !is_atlas_file &&
    !is_atlas_states &&
    !is_natural_earth &&
    !is_subadmin_manifest &&
    !is_stadester_cache &&
    (
      normalized_lower.includes('/data/') ||
      normalized_lower.includes('/dist/') ||
      normalized_lower.includes('/exports/') ||
      normalized_lower.includes('/.agents/') ||
      normalized_lower.includes('/docs/') ||
      normalized_lower.includes('/tests/') ||
      normalized_lower.endsWith('.log') ||
      normalized_lower.includes('/.git/')
    )
  )
    return []

  //Function body

  //00. Handle Natural Earth country geometry changes (live statistical regions + Graph Overlay refresh)
  if (is_natural_earth) {
    try {
      let config_dir = path.resolve(import.meta.dirname, './common')
      clearRegionalMaskCaches()
      clearStatisticalRegionsServerCache()
      ensureOverlayGraphFreshness('hmr-natural-earth-change', { config_dir, force: true })
      broadcastHotMessage(server, 'dataview:statistical-regions-update', {
        reason: 'natural-earth-change',
        statistical_regions: getStatisticalRegionsVersionToken(config_dir),
        timestamp: Date.now(),
      })
    } catch (arg0_err) {
      console.error('[HMR] Error reloading Natural Earth statistical regions:', arg0_err)
    }

    //Return statement
    return []
  }

  //0a. Handle compiled Stadester binary cache build_manifest.json updates
  if (is_stadester_cache) {
    try {
      let current_mtime = fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0
      let prev_mtime = stadester_manifest_mtimes.get(normalized_file)
      if (prev_mtime !== undefined && current_mtime === prev_mtime)
        return []
      if (current_mtime > 0)
        stadester_manifest_mtimes.set(normalized_file, current_mtime)

      clearStadesterConfigCache()
      clearStadesterLoaderCache()
      clearStadesterQueryCaches()
      clearCityMetadataCache()
      clearCompressedCitiesCache()
      ensureOverlayGraphFreshness('hmr-stadester-rebuild', { force: true })

      let config_dir = path.resolve(import.meta.dirname, './common')
      let reloaded = (active_dev_api_middleware && typeof active_dev_api_middleware.reloadLayersRegistry === 'function')
        ? active_dev_api_middleware.reloadLayersRegistry()
        : (() => {
            let registry = loadAndParseLayers(config_dir)
            return {
              layers: registry.layers,
              sig: '',
              total: Object.keys(registry.layers).length,
            }
          })()
      let dataset_dir_name = path.basename(path.dirname(file))
      broadcastHotMessage(server, 'dataview:layers-update', {
        data_versions: reloaded.data_versions,
        layers: reloaded.layers,
        sig: reloaded.sig,
        total: reloaded.total,
      })
      broadcastHotMessage(server, 'dataview:stadester-update', {
        data_versions: reloaded.data_versions,
        dataset: dataset_dir_name,
        file: normalized_file,
        filename: path.basename(file),
        timestamp: Date.now(),
      })
      console.log(`[HMR] Cleared Stadester caches and broadcasted dataview:stadester-update for: ${normalized_file}`)
    } catch (arg0_err) {
      console.error('[HMR] Error reloading Stadester cache:', arg0_err)
    }

    //Return statement
    return []
  }

  //0. Handle Atlas .naissance, subadmin sources, states, and subadmin_v3 manifest hot updates
  if (is_subadmin_manifest) {
    try {
      let current_mtime = fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0
      if (subadmin_manifest_mtime > 0 && current_mtime === subadmin_manifest_mtime)
        return []
      if (current_mtime > 0)
        subadmin_manifest_mtime = current_mtime

      AtlasBordersService.clearCache()
      clearCompressedBordersCache()
      clearRegionalMaskCaches()
      clearStatisticalRegionsServerCache()
      void ensureSubadminFreshness('hmr-subadmin-manifest', { force: true })
      ensureOverlayGraphFreshness('hmr-subadmin-manifest', { force: true })
      broadcastHotMessage(server, 'dataview:borders-update', {
        file: normalized_file,
        filename: path.basename(file),
        reason: 'subadmin-manifest-update',
        timestamp: Date.now(),
      })
      broadcastHotMessage(server, 'dataview:statistical-regions-update', {
        reason: 'subadmin-manifest-update',
        statistical_regions: getStatisticalRegionsVersionToken(path.resolve(import.meta.dirname, './common')),
        timestamp: Date.now(),
      })
    } catch (arg0_err) {
      console.error('[HMR] Error reloading subadmin_v3 manifest:', arg0_err)
    }

    //Return statement
    return []
  }

  if (is_atlas_file || is_atlas_states) {
    try {
      let current_mtime = fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0
      let prev_mtime = atlas_file_mtimes.get(normalized_file)
      if (prev_mtime !== undefined && current_mtime === prev_mtime)
        return []
      if (current_mtime > 0)
        atlas_file_mtimes.set(normalized_file, current_mtime)

      console.log(`[HMR] Detected Atlas boundary dataset change: ${normalized_file}`)
      AtlasBordersService.clearCache()
      clearCompressedBordersCache()
      ensureSubadminFreshness('hmr-atlas-source-change', { force: true })

      broadcastHotMessage(server, 'dataview:borders-update', {
        file: normalized_file,
        filename: path.basename(file),
        timestamp: Date.now(),
      })
      console.log(`[HMR] Cleared Atlas caches and broadcasted dataview:borders-update for: ${normalized_file}`)
    } catch (arg0_err) {
      console.error('[HMR] Error updating Atlas caches:', arg0_err)
    }

    //Return statement
    return []
  }

  //Handle common/ and localisation/ hot updates
  if (normalized_lower.includes('/common/') || normalized_lower.includes('/localisation/')) {
    //1. Layers update: common/layers/ (including filepath_defines.json5 and individual layer configs)
    if (normalized_lower.includes('/common/layers/')) {
      try {
        let config_dir = path.resolve(import.meta.dirname, './common')
        let is_stadester_cfg = normalized_lower.endsWith('/stadester.json5') || normalized_lower.endsWith('/filepath_defines.json5')

        FilepathDefines.clearCache()
        clearAtlasConfigCache()
        clearCompressedBordersCache()
        clearHollingerVectorStore()
        if (is_stadester_cfg) {
          clearStadesterConfigCache()
          clearStadesterLoaderCache()
          clearStadesterQueryCaches()
          clearCityMetadataCache()
          clearCompressedCitiesCache()
        }
        refreshRasterBmpPaths(config_dir)
        refreshRasterCubePaths(config_dir)
        refreshRasterPyramidPaths(config_dir)
        clearOverlayGraphServerCache()
        clearDemographicsServiceCaches()

        let reloaded = (active_dev_api_middleware && typeof active_dev_api_middleware.reloadLayersRegistry === 'function')
          ? active_dev_api_middleware.reloadLayersRegistry()
          : (() => {
              let registry = loadAndParseLayers(config_dir)
              return {
                layers: registry.layers,
                sig: '',
                total: Object.keys(registry.layers).length,
              }
            })()

        broadcastHotMessage(server, 'dataview:layers-update', {
          data_versions: reloaded.data_versions,
          layers: reloaded.layers,
          sig: reloaded.sig,
          total: reloaded.total,
        })
        ensureOverlayGraphFreshness('hmr-layers-config-change', { config_dir, force: true })
        ensureRasterCachesFreshness('hmr-layers-config-change', { config_dir, force: true })
        console.log(`[HMR] Reloaded layers config and broadcasted dataview:layers-update (${reloaded.total} layers) for: ${normalized_file}`)
      } catch (arg0_err) {
        console.error('[HMR] Error reloading layers:', arg0_err)
      }

      //Return statement
      return []
    }

    //2. Localisation update: localisation/*.json5 or *.json
    if (normalized_lower.includes('/localisation/') && (normalized_lower.endsWith('.json5') || normalized_lower.endsWith('.json'))) {
      try {
        let base_name = path.basename(file, path.extname(file))
        let normalized_base = base_name.toLowerCase()
        let locale_key = (normalized_base === 'en_gb' || normalized_base === 'en-gb') ? 'en-GB' : normalized_base
        let raw_content = fs.readFileSync(file, 'utf-8')
        let parsed_dict = JSON5.parse(raw_content)

        broadcastHotMessage(server, 'dataview:config-update', {
          category: 'localisation',
          data: parsed_dict,
          dictionary: parsed_dict,
          file: normalized_file,
          locale: locale_key,
        })
      } catch (arg0_err) {
        console.error('[HMR] Error reloading localisation:', arg0_err)
      }

      //Return statement
      return []
    }

    //3. Common config files: panes/info, panes/alerts, etc.
    if (normalized_file.endsWith('.json5') || normalized_file.endsWith('.json')) {
      try {
        let base_name = path.basename(file, path.extname(file))
        let hmr_category = (
          normalized_lower.includes('/common/defines/') &&
          base_name.endsWith('_defines') &&
          base_name !== 'common_defines' &&
          base_name !== 'social_defines'
        )
          ? base_name.slice(0, -'_defines'.length)
          : base_name
        let raw_content = fs.readFileSync(file, 'utf-8')
        let parsed_data = JSON5.parse(raw_content)

        if (normalized_file.endsWith('/common_defines.json5'))
          CommonDefines.clearCache()

        if (normalized_lower.endsWith('/common/defines/auth_defines.json5')) {
          clearAuthConfigCache()
          closeAllAuthStores()
        }
        if (normalized_lower.endsWith('/common/defines/permissions_defines.json5'))
          clearServerPermissionsCache()
        if (normalized_lower.endsWith('/common/defines/queue_defines.json5'))
          reloadAllQueueManagersConfig()

        if (normalized_file.endsWith('/optimisation_defines.json5')) {
          clearOptimisationConfigCache()
          clearDemographicsServiceCaches()
          clearHollingerVectorStore()
          clearRasterPyramidCaches()
          ensureSubadminFreshness('optimisation-config-change', { force: true })
          ensureRasterCachesFreshness('optimisation-config-change', {
            config_dir: path.resolve(import.meta.dirname, './common'),
            force: true,
          })
        }

        if (normalized_lower.includes('/common/overlay_graph/')) {
          let config_dir = path.resolve(import.meta.dirname, './common')
          clearRegionalMaskCaches()
          clearStatisticalRegionsServerCache()
          ensureOverlayGraphFreshness(`hmr-${base_name}-change`, { config_dir, force: true })
          broadcastHotMessage(server, 'dataview:statistical-regions-update', {
            reason: `config-${base_name}`,
            statistical_regions: getStatisticalRegionsVersionToken(config_dir),
            timestamp: Date.now(),
          })
        }

        broadcastHotMessage(server, 'dataview:config-update', {
          category: hmr_category,
          data: parsed_data,
          file: normalized_file,
        })
      } catch (arg0_err) {
        console.error(`[HMR] Error reloading config ${file}:`, arg0_err)
      }

      //Return statement
      return []
    }

    //4. Markdown documentation or notes in common/ or localisation/
    if (normalized_file.endsWith('.md')) {
      try {
        let base_name = path.basename(file, '.md')
        let raw_content = fs.readFileSync(file, 'utf-8')

        broadcastHotMessage(server, 'dataview:config-update', {
          category: base_name,
          data: raw_content,
          file: normalized_file,
        })
      } catch (arg0_err) {
        console.error(`[HMR] Error reloading markdown ${file}:`, arg0_err)
      }

      //Return statement
      return []
    }

    //For other non-script data files in common, prevent full-page reload
    if (!normalized_file.endsWith('.ts') && !normalized_file.endsWith('.tsx') && !normalized_file.endsWith('.js') && !normalized_file.endsWith('.jsx')) {
      //Return statement
      return []
    }
  }

  //Return statement
  return undefined
}


/**
 * Checks whether a filesystem path falls inside any Tailwind `@source` scan root declared in `core/index.css`.
 *
 * @param {string} arg0_file_path
 *
 * @returns {boolean}
 */
function isTailwindSourceFile (arg0_file_path: string): boolean {
  //Convert from parameters
  let file_path = arg0_file_path

  //Guard clauses
  if (!file_path)
    return false

  //Declare local instance variables
  let norm_path = path.resolve(file_path).replace(/\\/g, '/').toLowerCase()
  let norm_root = import.meta.dirname.replace(/\\/g, '/').toLowerCase()

  //Guard clauses
  if (!norm_path.startsWith(norm_root + '/'))
    return false

  let rel = norm_path.slice(norm_root.length + 1)

  //Return statement
  return (
    rel.startsWith('core/ui/') ||
    rel.startsWith('common/panes/') ||
    rel === 'core/main.tsx' ||
    rel === 'index.html'
  )
}


/**
 * Patches a Vite hot/WebSocket channel's send method so `full-reload` payloads are suppressed
 * while still ensuring `core/index.css` receives a fresh Tailwind CSS HMR update.
 *
 * @param {any} arg0_channel
 * @param {any} [arg1_server]
 *
 * @returns {void}
 */
function patchHotChannelSend (arg0_channel: any, arg1_server?: any): void {
  //Convert from parameters
  let channel = arg0_channel
  let server = arg1_server

  //Declare local instance variables
  let original_send: any

  //Guard clauses
  if (!channel || typeof channel.send !== 'function' || channel.__dataview_patched)
    return

  //Function body
  original_send = channel.send.bind(channel)
  channel.__dataview_patched = true
  channel.send = function (...arg0_args: any[]) {
    let first_arg = arg0_args[0]
    if (first_arg && typeof first_arg === 'object' && first_arg.type === 'full-reload') {
      if (server)
        scheduleTailwindCssHmr(server, 'suppressed-full-reload')
      return
    }
    return original_send(...arg0_args)
  }
}


/**
 * Debounces invalidation of `core/index.css` across Vite's module graph and pushes a CSS HMR
 * update to connected clients so newly added files or suppressed full-reloads never leave stale Tailwind styles.
 *
 * @param {any} arg0_server
 * @param {string} arg1_reason
 *
 * @returns {void}
 */
function scheduleTailwindCssHmr (arg0_server: any, arg1_reason: string): void {
  //Convert from parameters
  let reason = arg1_reason
  let server = arg0_server

  //Guard clauses
  if (!server)
    return

  //Function body
  if (tailwind_css_hmr_timeout)
    clearTimeout(tailwind_css_hmr_timeout)

  tailwind_css_hmr_timeout = setTimeout(() => {
    tailwind_css_hmr_timeout = null
    try {
      let css_abs = path.resolve(import.meta.dirname, './core/index.css').replace(/\\/g, '/')
      let client_env = server.environments?.client
      let graphs: any[] = []
      if (client_env?.moduleGraph)
        graphs.push(client_env.moduleGraph)
      if (server.moduleGraph && server.moduleGraph !== client_env?.moduleGraph)
        graphs.push(server.moduleGraph)

      let now = Date.now()
      let seen_urls = new Set<string>()
      let updates: any[] = []

      for (let i = 0; i < graphs.length; i++) {
        let g = graphs[i]
        let mods = g.getModulesByFile?.(css_abs)
        if (!mods)
          continue
        let invalidated = new Set()
        for (let m of mods) {
          g.invalidateModule(m, invalidated, now, true)
          let mod_url = m.url || '/core/index.css'
          if (!seen_urls.has(mod_url)) {
            seen_urls.add(mod_url)
            updates.push({
              acceptedPath: mod_url,
              explicitImportRequired: false,
              isWithinCircularImport: false,
              path: mod_url,
              timestamp: now,
              type: 'js-update',
            })
          }
        }
      }

      if (updates.length === 0) {
        updates.push({
          acceptedPath: '/core/index.css',
          explicitImportRequired: false,
          isWithinCircularImport: false,
          path: '/core/index.css',
          timestamp: now,
          type: 'js-update',
        })
      }

      let hot_channel = client_env?.hot || server.hot || server.ws
      if (hot_channel && typeof hot_channel.send === 'function') {
        hot_channel.send({
          type: 'update',
          updates: updates,
        })
      }
    } catch (arg0_err) {
      console.error(`[HMR] Failed refreshing Tailwind CSS (${reason}):`, arg0_err)
    }
  }, 80)
}

// https://vite.dev/config/
export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks (arg0_id) {
          let norm = arg0_id.replace(/\\/g, '/')
          if (!norm.includes('/node_modules/'))
            return undefined
          if (norm.includes('/@deck.gl/') || norm.includes('/@luma.gl/') || norm.includes('/@loaders.gl/') || norm.includes('/@math.gl/'))
            return 'vendor-deckgl'
          if (norm.includes('/react-dom/') || norm.includes('/react/') || norm.includes('/scheduler/'))
            return 'vendor-react'
          if (norm.includes('/@radix-ui/') || norm.includes('/@floating-ui/'))
            return 'vendor-radix'
          if (norm.includes('/d3-'))
            return 'vendor-d3'
          return undefined
        },
      },
    },
  },
  optimizeDeps: {
    entries: ['index.html'],
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'echarts',
      'echarts-for-react',
    ],
  },
  server: {
    port: default_server_port,
    strictPort: true,
    host: true,
    allowedHosts: true,
    hmr: {
      timeout: 30000,
    },
    warmup: {
      clientFiles: [
        './index.html',
        './core/main.tsx',
        './core/ui/app.tsx',
        './core/ui/map/map_viewer.tsx',
      ],
    },
    watch: {
      ignored: [
        '**/data/**',
        '**/dist/**',
        '**/exports/**',
        '**/.agents/**',
        '**/docs/**',
        '**/scripts/**',
        '**/tests/**',
        '**/*.log',
        '**/*.local',
      ],
    },
  },
  preview: {
    port: default_server_port,
    strictPort: true,
    host: true,
    allowedHosts: true,
  },
  plugins: [dataviewBackendPlugin(), react(), tailwindcss()],
  resolve: {
    dedupe: [
      'react',
      'react-dom',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
    ],
    alias: [
      { find: /^@common$/, replacement: path.resolve(import.meta.dirname, './core/framework/config/index.ts') },
      { find: /^@config$/, replacement: path.resolve(import.meta.dirname, './core/framework/config/index.ts') },
      { find: /^config$/, replacement: path.resolve(import.meta.dirname, './core/framework/config/index.ts') },
      { find: '@common', replacement: path.resolve(import.meta.dirname, './common') },
      { find: '@config', replacement: path.resolve(import.meta.dirname, './core/framework/config') },
      { find: 'config', replacement: path.resolve(import.meta.dirname, './core/framework/config') },
      { find: '@core', replacement: path.resolve(import.meta.dirname, './core') },
      { find: '@framework', replacement: path.resolve(import.meta.dirname, './core/framework') },
      { find: '@server', replacement: path.resolve(import.meta.dirname, './core/server') },
      { find: '@ui', replacement: path.resolve(import.meta.dirname, './core/ui') },
      { find: '@localisation', replacement: path.resolve(import.meta.dirname, './localisation') },
      { find: '@', replacement: path.resolve(import.meta.dirname, './core') },
    ],
  },
})

