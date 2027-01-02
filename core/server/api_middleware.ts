import crypto from 'crypto'
import fs from 'fs'
import type { IncomingMessage, ServerResponse } from 'http'
import JSON5 from 'json5'
import path from 'path'
import type { ParsedUrlQuery } from 'querystring'
import { getOptimisationConfig } from '../framework/config/optimisation.ts'
import {
  extractHashFromPathname,
  formatHashUrlPath,
  isShareableMapPathname,
} from '../framework/utils/url_state.ts'
import {
  isVideoRenderPort,
  resolveRequestServerPort,
} from '../framework/video_render/video_render_port_guard.ts'
import { CommonDefines } from './common_defines.ts'
import { FilepathDefines } from './filepath_defines.ts'
import { loadAndParseLayers, type LayerRegistryCache } from './layer_parser.ts'
import {
  renderGoogleCrawlerHomeHtml,
  renderLegalPageHtml,
  renderRobotsTxt,
  resolveLegalPageKind,
} from './legal_pages_service.ts'
import {
  buildOgMetaForUrl,
  injectBootUrlStateIntoHtml,
  injectOgMetaIntoHtml,
  loadOgConfig,
  renderBotOgHtml,
  type BootUrlStateInjectionOptions,
} from './og_meta_service.ts'
import {
  prewarmOgPreview,
  readRootBannerBuffer,
  registerOgPreviewTarget,
  scheduleWarmBrowserBoot,
} from './og_preview_service.ts'
import { resolveShortUrlMapping } from './url_hash_store.ts'
import { validateServerUrlIdRegistry } from './url_ids_server.ts'
import { loadUrlRoutingConfig, validateServerUrlRoutingConfig } from './url_routing_server.ts'
import { clearCompressedBordersCache, handleAtlasRoute } from './routes/atlas_routes.ts'
import { clearAuthConfigCache, getPublicAuthCapabilities, loadServerAuthConfig } from './auth_config_loader.ts'
import { clearServerPermissionsCache } from './auth_permissions_server.ts'
import { closeAllAuthStores } from './auth_store.ts'
import { getQueueManager, shutdownAllQueueManagers } from './queue_manager.ts'
import { renderWaitingRoomHtml } from './queue_waiting_room_html.ts'
import { handleAdminRoute } from './routes/admin_routes.ts'
import { handleAuthRoute } from './routes/auth_routes.ts'
import { handleQueueRoute } from './routes/queue_routes.ts'
import { getClientIp, isDirectLoopbackRequest, resolveAuthRequestOrigin, sendAuthJson } from './routes/auth_route_utils.ts'
import { checkIpRuleMatch, flushAndResetIpGuardCache, recordIpRuleHit } from './security_ip_guard.ts'
import { handleExportRoute } from './routes/export_routes.ts'
import { clearHollingerVectorStore, prewarmHollingerVectorAsync } from './hollinger_vector_store.ts'
import { handleHollingerRoute } from './routes/hollinger_routes.ts'
import { handleOgRoute } from './routes/og_routes.ts'
import { clearOverlayGraphServerCache, getOverlayGraphVersionTokens } from './overlay_graph_service.ts'
import {
  ensureOverlayGraphFreshness,
  registerOverlayGraphRefreshListener,
  startOverlayGraphRefreshMonitor,
} from './overlay_graph_refresh.ts'
import { clearRegionalMaskCaches } from './overlay_graph_region_mask.ts'
import {
  clearStatisticalRegionsServerCache,
  getStatisticalRegionsVersionToken,
} from './overlay_graph_statistical_regions.ts'
import { handleOverlayGraphRoute } from './routes/overlay_graph_routes.ts'
import { handleRsnaRoute } from './routes/rsna_routes.ts'
import { handleUrlRoute } from './routes/url_routes.ts'
import { clearRsnaCache } from './RsnaService.ts'
import { handleRasterLandMask } from './routes/raster_land_mask_route.ts'
import {
  ensureRasterCachesFreshness,
  getRasterCacheRefreshStatus,
  registerRasterCacheRefreshListener,
  startRasterPackRefreshMonitor,
} from './raster_pack_refresh.ts'
import {
  clearRasterCubeCaches,
  shutdownRasterCubeWorkersAsync,
} from './raster_cube_service.ts'
import { closeRasterPackStore } from './raster_pack_store.ts'
import { shutdownRasterPyramidWorkersAsync } from './raster_pyramid_pool.ts'
import {
  clearRasterPyramidCaches,
  getLod0RamEntryCount,
  prewarmDefaultRasterPyramidsAsync,
} from './raster_pyramid_service.ts'
import { closeAllTimelapsePacks, handleRasterTimelapsePack } from './raster_timelapse_pack.ts'
import { clearRasterV2RamCache } from './raster_service.ts'
import {
  handleRasterBin,
  handleRasterBounding,
  handleRasterBreakdown,
  handleRasterFile,
  handleRasterSample,
} from './routes/raster_routes.ts'
import { clearCompressedCitiesCache, handleStadesterRoute } from './routes/stadester_routes.ts'
import { clearBinaryDatasetStoreCache, isBinaryDatasetFresh } from './stadester_compiler.ts'
import { getDefaultStadesterDatasetId } from './stadester_config_loader.ts'
import { clearStadesterLoaderCache } from './stadester_loader.ts'
import { clearCityMetadataCache } from './stadester_metadata.ts'
import { clearStadesterQueryCaches } from './stadester_queries.ts'
import { StadesterService } from './stadester_service.ts'
import { prewarmDefaultStadesterTimelinePackAsync } from './stadester_timeline_pack.ts'
import { AtlasBordersService } from './AtlasBordersService.ts'
import { registerSubadminRefreshListener, registerSubadminRuntimeReloader, startSubadminRefreshMonitor } from './atlas_subadmin_refresh.ts'
import {
  clearSubadminBinaryStore,
  closeAdm0EntityDetailFds,
  prewarmSubadminV3Async,
  startHighLodBackgroundPrewarm,
} from './atlas_subadmin_store.ts'
import { prewarmDefaultAtlasTimelinePackAsync, startBackgroundAtlasTimelinePacks } from './atlas_timeline_pack.ts'
import { beginForegroundHttpRequest, getForegroundIoSnapshot, waitForBackgroundIoSlotAsync } from './server_io_priority.ts'
import { safeSendJsonError } from './http_stream_utils.ts'

let has_scheduled_raster_prewarm = false
let has_scheduled_stadester_prewarm = false
let has_scheduled_subadmin_prewarm = false

export interface ApiMiddlewareOptions {
  configDir: string
  exportsDir: string
  getLocalOrigin?: () => string
  isPreview?: boolean
  rootDir?: string
  transformHtml?: (arg0_url: string, arg1_html: string) => Promise<string>
}

let GOOGLE_CRAWLER_UA_REGEX = /(googlebot|apis-google|google-safety|google-inspectiontool|googleother|adsbot-google|mediapartners-google|google-site-verification|google-read-aloud|feedfetcher-google|google-oauth|google-cloud|google-extended|googleproducer)/i
let SOCIAL_BOT_UA_REGEX = /(discordbot|twitterbot|slackbot|facebookexternalhit|facebot|whatsapp|telegrambot|linkedinbot|embedly|applebot|bluesky|mastodon|synapse|matrix|redditbot|pinterest|vkshare|skypeuripreview|bingpreview|baiduspider|crawler|spider|preview)/i


/**
 * Computes a fast mtime+size signature over `common/layers/*.json5` so `GET /api/layers`
 * avoids re-scanning tens of thousands of raster files on every HTTP request.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {string}
 */
function computeLayersConfigSignature (arg0_config_dir: string): string {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let layers_dir = path.join(config_dir, 'layers')
  let parts: string[] = []

  //Guard clauses
  if (!fs.existsSync(layers_dir))
    return 'missing'

  //Function body
  try {
    let entries = fs.readdirSync(layers_dir).filter((arg0_f) => arg0_f.endsWith('.json5')).sort()
    for (let i = 0; i < entries.length; i++) {
      let full_p = path.join(layers_dir, entries[i])
      try {
        let st = fs.statSync(full_p)
        parts.push(`${entries[i]}:${st.size}:${Math.round(st.mtimeMs)}`)
      } catch {}
    }
  } catch {
    return 'error'
  }

  //Return statement
  return parts.join('|')
}


/**
 * Creates Connect/Express compatible HTTP middleware for Vite backend routes.
 *
 * @param {ApiMiddlewareOptions} arg0_options
 *
 * @returns {(req: IncomingMessage, res: ServerResponse, next: () => void) => void}
 */
export let createApiMiddleware = function (arg0_options: ApiMiddlewareOptions) {
  //Convert from parameters
  let options = arg0_options

  //Declare local instance variables
  let breakdown_cache = new Map<string, { etag?: string; mtime: number; payload: any; payload_json?: string }>()
  let cached_data_versions: {
    checked_at_ms: number
    overlay_graph: Record<string, string>
    sig: string
    stadester: Record<string, string>
    statistical_regions: string
  } | null = null
  let cached_layers_combined_sig = ''
  let cached_layers_json = ''
  let cached_layers_sig = ''
  let prev_stadester_tokens = new Map<string, string>()
  let cached_permissions_json = JSON.stringify({ default_role: 'default', roles: {} })
  let cached_permissions_mtime = -1
  let cached_permissions_public = process.env.VITE_PUBLIC_BUILD === 'true'
  let config_dir = path.resolve(options.configDir)
  let exports_dir = path.resolve(options.exportsDir)
  let get_local_origin = options.getLocalOrigin || (() => `http://127.0.0.1:${CommonDefines.getPort(config_dir)}`)
  let is_preview = Boolean(options.isPreview)
  let root_dir = path.resolve(options.rootDir || path.dirname(config_dir))
  let transform_html = options.transformHtml
  let cached_preview_html = ''
  let cached_preview_html_mtime = -1
  let is_public_instance: () => boolean
  let permissions_path = fs.existsSync(path.join(config_dir, 'defines', 'permissions_defines.json5'))
    ? path.join(config_dir, 'defines', 'permissions_defines.json5')
    : path.join(config_dir, 'permissions_defines.json5')
  let refresh_permissions_cache: () => void
  let registry: LayerRegistryCache

  //Function body
  refresh_permissions_cache = function () {
    let env_public = process.env.VITE_PUBLIC_BUILD === 'true'
    try {
      let st = fs.statSync(permissions_path)
      let mtime_ms = Math.round(st.mtimeMs)
      if (mtime_ms === cached_permissions_mtime)
        return
      let raw = fs.readFileSync(permissions_path, 'utf-8')
      let parsed = JSON5.parse(raw)
      cached_permissions_mtime = mtime_ms
      cached_permissions_json = JSON.stringify(parsed)
      cached_permissions_public = Boolean(env_public || parsed?.is_public_build)
    } catch {
      cached_permissions_mtime = 0
      cached_permissions_json = JSON.stringify({ default_role: 'default', roles: {} })
      cached_permissions_public = env_public
    }
  }

  is_public_instance = function () {
    refresh_permissions_cache()
    //Return statement
    return cached_permissions_public
  }

  //Check fallback for config_dir once at startup
  if (!fs.existsSync(path.join(config_dir, 'layers')) && fs.existsSync(path.resolve(process.cwd(), 'common/layers'))) {
    config_dir = path.resolve(process.cwd(), 'common')
    permissions_path = fs.existsSync(path.join(config_dir, 'defines', 'permissions_defines.json5'))
      ? path.join(config_dir, 'defines', 'permissions_defines.json5')
      : path.join(config_dir, 'permissions_defines.json5')
  }

  //Initialise registry
  let reloadRegistry = function () {
    clearRsnaCache()
    try {
      registry = loadAndParseLayers(config_dir)
    } catch (arg0_err) {
      console.error('[ApiMiddleware] Error initialising layer registry:', arg0_err)
      registry = {
        file_cache: new Map(),
        layers: {},
        resolved_roots: {},
      }
    }
    cached_layers_sig = computeLayersConfigSignature(config_dir)
    cached_layers_json = JSON.stringify({
      layers: registry.layers,
      sig: cached_layers_sig,
      total: Object.keys(registry.layers).length,
    })
    validateServerUrlIdRegistry(config_dir, registry.layers)
    validateServerUrlRoutingConfig(config_dir)
  }

  let ensureFreshLayersRegistry = function (arg0_force?: boolean): boolean {
    let current_sig = computeLayersConfigSignature(config_dir)
    if (arg0_force || current_sig !== cached_layers_sig) {
      reloadRegistry()
      return true
    }
    return false
  }
  let getLiveDataCacheVersions = function (arg0_force?: boolean): {
    overlay_graph: Record<string, string>
    sig: string
    stadester: Record<string, string>
    statistical_regions: string
  } {
    let now_ms = Date.now()
    if (!arg0_force && cached_data_versions && (now_ms - cached_data_versions.checked_at_ms) < 1500) {
      return {
        overlay_graph: cached_data_versions.overlay_graph,
        sig: cached_data_versions.sig,
        stadester: cached_data_versions.stadester,
        statistical_regions: cached_data_versions.statistical_regions,
      }
    }

    let stad_versions = registry?.layers?.stadester?.versions
    let stems: string[] = []
    if (Array.isArray(stad_versions)) {
      for (let i = 0; i < stad_versions.length; i++) {
        let raw_id = String(stad_versions[i]?.id || '').trim()
        if (raw_id)
          stems.push(raw_id.endsWith('.json') ? raw_id.slice(0, -5) : raw_id)
      }
    } else if (stad_versions && typeof stad_versions === 'object') {
      let keys = Object.keys(stad_versions)
      for (let i = 0; i < keys.length; i++) {
        let raw_k = keys[i].trim()
        if (raw_k)
          stems.push(raw_k.endsWith('.json') ? raw_k.slice(0, -5) : raw_k)
      }
    }
    if (stems.length === 0)
      stems = ['stadester_2.0', 'stadester_1.1', 'stadester_1.0']
    stems.sort()

    let stad_cache_root = FilepathDefines.get(config_dir).root_folders.l_stad_cache
    let stadester_map: Record<string, string> = {}
    let sig_parts: string[] = []
    let swapped_stems: string[] = []

    for (let i = 0; i < stems.length; i++) {
      let stem = stems[i]
      let hot_fp = path.join(stad_cache_root, stem, 'hot_index.bin')
      let token = '0'
      try {
        if (fs.existsSync(hot_fp)) {
          let st = fs.statSync(hot_fp)
          token = `${st.size}_${Math.round(st.mtimeMs)}`
        }
      } catch {
        token = '0'
      }
      stadester_map[stem] = token
      sig_parts.push(`s:${stem}=${token}`)
      let prev_tok = prev_stadester_tokens.get(stem)
      if (prev_tok !== undefined && prev_tok !== token)
        swapped_stems.push(stem)
      prev_stadester_tokens.set(stem, token)
    }

    if (swapped_stems.length > 0) {
      clearStadesterLoaderCache()
      clearStadesterQueryCaches()
      clearCityMetadataCache()
      for (let i = 0; i < swapped_stems.length; i++)
        clearCompressedCitiesCache(swapped_stems[i])
      ensureOverlayGraphFreshness('stadester-version-change', { config_dir, force: true })
    }

    let overlay_graph_map = getOverlayGraphVersionTokens(stems)
    let og_keys = Object.keys(overlay_graph_map).sort()
    for (let i = 0; i < og_keys.length; i++)
      sig_parts.push(`og:${og_keys[i]}=${overlay_graph_map[og_keys[i]]}`)

    let statistical_regions_token = getStatisticalRegionsVersionToken(config_dir)
    sig_parts.push(`sr:${statistical_regions_token}`)

    let sig = sig_parts.join('|')
    cached_data_versions = {
      checked_at_ms: now_ms,
      overlay_graph: overlay_graph_map,
      sig,
      stadester: stadester_map,
      statistical_regions: statistical_regions_token,
    }

    return {
      overlay_graph: overlay_graph_map,
      sig,
      stadester: stadester_map,
      statistical_regions: statistical_regions_token,
    }
  }

  let getFreshLayersResponse = function (arg0_force?: boolean): {
    combined_sig: string
    data_versions: {
      overlay_graph: Record<string, string>
      sig: string
      stadester: Record<string, string>
      statistical_regions: string
    }
    json: string
  } {
    ensureFreshLayersRegistry(arg0_force)
    let data_versions = getLiveDataCacheVersions(arg0_force)
    let raw_combined_sig = `${cached_layers_sig}|dv:${data_versions.sig}`
    let combined_sig = crypto.createHash('sha1').update(raw_combined_sig).digest('hex')
    if (arg0_force || combined_sig !== cached_layers_combined_sig || !cached_layers_json) {
      cached_layers_combined_sig = combined_sig
      cached_layers_json = JSON.stringify({
        data_versions,
        layers: registry.layers,
        sig: combined_sig,
        total: Object.keys(registry.layers).length,
      })
    }
    return {
      combined_sig,
      data_versions,
      json: cached_layers_json,
    }
  }

  reloadRegistry()
  getLiveDataCacheVersions(true)
  refresh_permissions_cache()
  scheduleWarmBrowserBoot(config_dir)

  //Ensure exports directory exists
  if (!fs.existsSync(exports_dir))
    fs.mkdirSync(exports_dir, { recursive: true })

  //Register subadmin runtime reloader, non-blocking startup prewarm, and automatic stale-cache refresh monitor
  let disposed = false
  let scheduled_timers: NodeJS.Timeout[] = []
  let cleanup_callbacks: Array<() => void> = []

  if (!has_scheduled_subadmin_prewarm) {
    has_scheduled_subadmin_prewarm = true
    registerSubadminRuntimeReloader(async () => {
      if (disposed)
        return
      AtlasBordersService.clearCache()
      clearRegionalMaskCaches()
      clearStatisticalRegionsServerCache()
      await AtlasBordersService.ensureStateNamesFastAsync()
      AtlasBordersService.getStateById(1)
    })
    cleanup_callbacks.push(registerSubadminRefreshListener(() => {
      if (disposed)
        return
      cached_data_versions = null
      clearRegionalMaskCaches()
      clearStatisticalRegionsServerCache()
      ensureOverlayGraphFreshness('atlas-subadmin-refresh', { config_dir, force: true })
      void (async () => {
        try {
          if (disposed)
            return
          await prewarmSubadminV3Async({ defer_high_lods: true })
          if (disposed)
            return
          await waitForBackgroundIoSlotAsync({ should_abort: () => disposed })
          if (disposed)
            return
          await prewarmDefaultAtlasTimelinePackAsync({ defer_historical: false })
        } catch {}
      })()
    }))
    cleanup_callbacks.push(registerOverlayGraphRefreshListener(() => {
      cached_data_versions = null
    }))
    cleanup_callbacks.push(registerRasterCacheRefreshListener(() => {
      if (disposed)
        return
      cached_data_versions = null
      ensureOverlayGraphFreshness('raster-pack-refresh', { config_dir, force: true })
    }))
    cleanup_callbacks.push(startSubadminRefreshMonitor())
    cleanup_callbacks.push(startOverlayGraphRefreshMonitor(config_dir))
    cleanup_callbacks.push(startRasterPackRefreshMonitor(config_dir, () => registry))

    let sub_prewarm_timer = setTimeout(() => {
      void (async () => {
        try {
          if (disposed)
            return
          await AtlasBordersService.ensureStateNamesFastAsync()
          if (disposed)
            return
          AtlasBordersService.getStateById(1)
          await prewarmSubadminV3Async({ defer_high_lods: true })
          if (disposed)
            return
          await waitForBackgroundIoSlotAsync({ should_abort: () => disposed })
          if (disposed)
            return
          await AtlasBordersService.getBordersBinaryAsync(1950, { dataset: 'adm_unified_borders', zoom: 1.5 })
          if (disposed)
            return
          await waitForBackgroundIoSlotAsync({ should_abort: () => disposed })
          if (disposed)
            return
          await prewarmDefaultAtlasTimelinePackAsync({ defer_historical: true })
          if (disposed)
            return
          //Finish Phase 2 LOD1-3 background streaming completely uncontended before background Stadester/historical era packs run
          await startHighLodBackgroundPrewarm()
          if (disposed)
            return
          startBackgroundAtlasTimelinePacks()
          if (isBinaryDatasetFresh(getDefaultStadesterDatasetId())) {
            await waitForBackgroundIoSlotAsync({ should_abort: () => disposed })
            if (disposed)
              return
            void prewarmDefaultStadesterTimelinePackAsync()
          }
        } catch {}
      })()
    }, 150)
    if (typeof sub_prewarm_timer.unref === 'function')
      sub_prewarm_timer.unref()
    scheduled_timers.push(sub_prewarm_timer)
  }

  //Schedule non-blocking background prewarm of default-year raster pyramids (also re-runs if Vite restarted with empty RAM LRU)
  if (!has_scheduled_raster_prewarm || getLod0RamEntryCount() === 0) {
    has_scheduled_raster_prewarm = true
    let raster_prewarm_timer = setTimeout(() => {
      if (disposed)
        return
      void prewarmDefaultRasterPyramidsAsync(registry).catch(() => {})
      void prewarmHollingerVectorAsync().catch(() => {})
    }, 200)
    if (typeof raster_prewarm_timer.unref === 'function')
      raster_prewarm_timer.unref()
    scheduled_timers.push(raster_prewarm_timer)
  }

  //In production preview mode only, asynchronously load already-fresh binary stores after startup settles (never block dev startup or spawn compilers)
  if (is_preview && !has_scheduled_stadester_prewarm) {
    has_scheduled_stadester_prewarm = true
    let prewarm_timer = setTimeout(() => {
      ;(async () => {
        for (let ds of ['stadester_1.1', 'stadester_2.0']) {
          if (disposed)
            return
          try {
            if (isBinaryDatasetFresh(ds))
              await StadesterService.getBinaryDatasetStoreAsync(ds)
          } catch {}
        }
      })()
    }, 3000)
    if (typeof prewarm_timer.unref === 'function')
      prewarm_timer.unref()
    scheduled_timers.push(prewarm_timer)
  }

  //Middleware handler
  let middleware = function (req: IncomingMessage, res: ServerResponse, next: () => void) {
    let raw_url = req.url || '/'

    //Zero-I/O liveness endpoint for supervisor health watchdog and reverse-proxy checks
    if (
      (req.method === 'GET' || req.method === 'HEAD') &&
      (raw_url === '/api/health' || raw_url === '/health' || raw_url.startsWith('/api/health?'))
    ) {
      let io_snap = getForegroundIoSnapshot()
      let mem = process.memoryUsage()
      let payload = JSON.stringify({
        active_disk_io: io_snap.active_disk_io,
        active_http: io_snap.active_http,
        heap_used_mb: Math.round(mem.heapUsed/(1024*1024)),
        ok: true,
        pid: process.pid,
        rss_mb: Math.round(mem.rss/(1024*1024)),
        timestamp: new Date().toISOString(),
        uptime_s: Math.round(process.uptime()),
      })
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Content-Length', String(Buffer.byteLength(payload, 'utf-8')))
      if (req.method === 'HEAD')
        res.end()
      else
        res.end(payload)
      return
    }

    if (res.writableEnded || res.destroyed)
      return

    //Early zero-I/O IP ban enforcement before any raster, border, OG, or HTML work
    let client_ip = getClientIp(req)
    let active_ban = checkIpRuleMatch(root_dir, config_dir, client_ip, 'ban')
    if (active_ban) {
      recordIpRuleHit(root_dir, config_dir, active_ban.id)
      res.statusCode = 403
      res.setHeader('Cache-Control', 'no-store, private')
      res.setHeader('CDN-Cache-Control', 'no-store')
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
      if (raw_url.startsWith('/api/') || raw_url.startsWith('/auth/') || raw_url.startsWith('/admin/')) {
        let ban_json = JSON.stringify({
          code: 'IP_BANNED',
          error: 'Access from this IP address has been restricted.',
        })
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Content-Length', String(Buffer.byteLength(ban_json, 'utf-8')))
        res.end(ban_json)
      } else {
        let ban_html = '<!doctype html><html><head><meta charset="utf-8"><title>403 Forbidden - Confoederatio Dataview</title></head><body style="margin:0;padding:40px;background:#111;color:#fff;font-family:sans-serif;"><div style="max-width:460px;margin:60px auto;background:#232323;border:1px solid rgba(255,255,255,0.18);padding:24px;"><h1 style="margin:0 0 10px 0;font-size:18px;color:#c82828;">403 Forbidden</h1><p style="margin:0;font-size:14px;line-height:1.5;color:rgba(255,255,255,0.8);">Access to Confoederatio Dataview from this network address is currently restricted.</p></div></body></html>'
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.setHeader('Content-Length', String(Buffer.byteLength(ban_html, 'utf-8')))
        res.end(ban_html)
      }
      return
    }

    let release_http_fg = beginForegroundHttpRequest()
    res.once('finish', release_http_fg)
    res.once('close', release_http_fg)
    res.once('error', release_http_fg)

    //Immutable long-lived caching for self-hosted static font files
    if (raw_url.startsWith('/fonts/')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      next()
      return
    }

    //Fast-path bypass for Vite dev modules, HMR internals, and static assets (zero URL parsing or disk stat)
    if (
      raw_url.startsWith('/core/') ||
      raw_url.startsWith('/node_modules/') ||
      raw_url.startsWith('/assets/') ||
      raw_url.startsWith('/gfx/') ||
      raw_url.startsWith('/data/') ||
      raw_url.startsWith('/common/') ||
      raw_url.startsWith('/localisation/') ||
      raw_url.startsWith('/@vite/') ||
      raw_url.startsWith('/@react-refresh') ||
      raw_url.startsWith('/@fs/') ||
      raw_url.startsWith('/@id/') ||
      raw_url.startsWith('/favicon') ||
      raw_url.startsWith('/icons')
    ) {
      next()
      return
    }

    let parsed_url: URL
    try {
      parsed_url = new URL(raw_url, 'http://localhost')
    } catch {
      safeSendJsonError(res, 400, { error: 'Malformed request URL' })
      return
    }
    let pathname = parsed_url.pathname

    try {

    //Route 0a: Serve root generic OG banner JPEG directly from repository root (with dist/ fallback)
    if (
      (req.method === 'GET' || req.method === 'HEAD') &&
      pathname.endsWith('.jpg') &&
      pathname.indexOf('/', 1) === -1
    ) {
      let og_cfg = loadOgConfig(config_dir)
      if (pathname === `/${og_cfg.banner_filename}`) {
        let banner_buf = readRootBannerBuffer(root_dir, og_cfg.banner_filename)
        if (banner_buf.length > 0) {
          res.statusCode = 200
          res.setHeader('Content-Type', 'image/jpeg')
          res.setHeader('Content-Length', String(banner_buf.length))
          res.setHeader('Cache-Control', 'public, max-age=86400')
          if (req.method === 'HEAD') {
            res.end()
          } else {
            res.end(banner_buf)
          }
          return
        }
      }
    }

    //Route 0a1: Serve robots.txt welcoming verification & search crawlers to /, /privacy, /terms
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/robots.txt') {
      let robots_buf = Buffer.from(renderRobotsTxt(), 'utf-8')
      res.statusCode = 200
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.setHeader('Content-Length', String(robots_buf.length))
      res.setHeader('Cache-Control', 'public, max-age=3600')
      if (req.method === 'HEAD')
        res.end()
      else
        res.end(robots_buf)
      return
    }

    //Route 0a2: Serve static zero-JS Privacy Policy (/privacy) and Terms of Service (/terms) pages
    let legal_page_kind = (req.method === 'GET' || req.method === 'HEAD')
      ? resolveLegalPageKind(pathname)
      : null
    if (legal_page_kind) {
      let req_origin = resolveAuthRequestOrigin(req, 'https://dataview.confoederatio.org')
      let legal_html = renderLegalPageHtml(legal_page_kind, req_origin, root_dir)
      let legal_buf = Buffer.from(legal_html, 'utf-8')
      res.statusCode = 200
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.setHeader('Content-Length', String(legal_buf.length))
      res.setHeader('Cache-Control', 'public, max-age=3600')
      if (req.method === 'HEAD')
        res.end()
      else
        res.end(legal_buf)
      return
    }

    //Route 0b: Serve SPA index.html (or minimal zero-script HTML for social bots) with enforced base or dynamic OpenGraph/Twitter meta tags
    let routing_cfg = loadUrlRoutingConfig(config_dir)
    let route_hash_token = extractHashFromPathname(pathname, routing_cfg.hash_prefix)
    let is_html_navigation = (
      (req.method === 'GET' || req.method === 'HEAD') &&
      (pathname === '/' || pathname === '/index.html' || isShareableMapPathname(pathname) || route_hash_token !== null)
    )
    if (is_html_navigation) {
      ensureFreshLayersRegistry()
      let nav_start_ms = Date.now()
      let boot_injection: BootUrlStateInjectionOptions | null = null
      let html_status_code = 200
      let og_target_url = raw_url
      let public_path_override: string | undefined = undefined

      if (route_hash_token !== null) {
        let resolved_rec = resolveShortUrlMapping(root_dir, config_dir, route_hash_token, { promote_on_hit: true })
        if (resolved_rec) {
          og_target_url = resolved_rec.semantic_path
          public_path_override = formatHashUrlPath(route_hash_token, routing_cfg.hash_prefix)
          boot_injection = {
            resolvedHash: route_hash_token,
            resolvedSemanticPath: resolved_rec.semantic_path,
          }
        } else {
          og_target_url = '/'
          html_status_code = 404
          boot_injection = {
            hashNotFound: true,
            resolvedHash: route_hash_token,
          }
        }
      }

      let required_render_port = CommonDefines.getVideoRenderPort(config_dir)
      let is_video_render_port = isVideoRenderPort(resolveRequestServerPort(req, get_local_origin), required_render_port)
      let is_active_render_driver = is_video_render_port && parsed_url.searchParams.get('render_driver') === '1'
      let og_result = buildOgMetaForUrl(
        og_target_url,
        registry.layers,
        config_dir,
        req,
        undefined,
        {
          allowVideoRender: is_video_render_port,
          ...(public_path_override ? { publicPathOverride: public_path_override } : {}),
        }
      )
      let ua = String(req.headers['user-agent'] || '')
      let is_google_crawler = GOOGLE_CRAWLER_UA_REGEX.test(ua)
      let is_social_bot = !is_google_crawler && SOCIAL_BOT_UA_REGEX.test(ua)

      //Register <hash> -> canonical_path immediately so clean `/og/<hash>.jpg` resolves before the HTML response completes
      if (
        og_result.meta.is_dynamic &&
        og_result.meta.preview_hash &&
        !og_result.parsed.isOgCapture &&
        !og_result.parsed.isHeadlessExport &&
        !is_active_render_driver
      ) {
        registerOgPreviewTarget(
          root_dir,
          config_dir,
          og_result.meta.preview_hash,
          og_result.meta.canonical_path,
          Boolean(og_result.parsed.isNow)
        )
      }

      //Pre-warm dynamic OG preview JPEG in background for social media crawlers so the follow-up image fetch is instantaneous
      if (
        og_result.meta.is_dynamic &&
        !og_result.parsed.isOgCapture &&
        !og_result.parsed.isHeadlessExport &&
        !is_active_render_driver &&
        is_social_bot
      ) {
        prewarmOgPreview({
          config_dir: config_dir,
          local_origin: get_local_origin(),
          preview_hash: og_result.meta.preview_hash,
          root_dir: root_dir,
          target_path: og_result.meta.canonical_path,
        })
      }

      //Google search & OAuth Brand Verification crawlers: serve complete zero-JS overview HTML with OG tags + WebApplication JSON-LD + Privacy/Terms links
      if (is_google_crawler && !og_result.parsed.isOgCapture && !og_result.parsed.isHeadlessExport && !is_active_render_driver) {
        let req_origin = resolveAuthRequestOrigin(req, 'https://dataview.confoederatio.org')
        let crawler_html = renderGoogleCrawlerHomeHtml(og_result.meta, req_origin, root_dir)
        let crawler_buf = Buffer.from(crawler_html, 'utf-8')
        let short_ua = ua.replace(/[\r\n]+/g, ' ').trim().slice(0, 64)
        console.log(`[Crawler] html bot="${short_ua}" path=${og_result.meta.canonical_path} status=${html_status_code} bytes=${crawler_buf.length} ms=${Date.now() - nav_start_ms}`)
        res.statusCode = html_status_code
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.setHeader('Content-Length', String(crawler_buf.length))
        res.setHeader('Cache-Control', html_status_code === 200 ? 'public, max-age=300' : 'no-store')
        res.setHeader('Vary', 'User-Agent')
        if (req.method === 'HEAD')
          res.end()
        else
          res.end(crawler_buf)
        return
      }

      //Dedicated social-embed bot minimal static HTML fast-path (< 1,2 kB, <meta charset> first, zero <script> preamble, exact Content-Length)
      if (is_social_bot && !og_result.parsed.isOgCapture && !og_result.parsed.isHeadlessExport && !is_active_render_driver) {
        let bot_html = renderBotOgHtml(og_result.meta)
        let bot_buf = Buffer.from(bot_html, 'utf-8')
        let short_ua = ua.replace(/[\r\n]+/g, ' ').trim().slice(0, 64)
        console.log(`[OG] html bot="${short_ua}" path=${og_result.meta.canonical_path} hash=${og_result.meta.preview_hash || 'base'} status=${html_status_code} bytes=${bot_buf.length} ms=${Date.now() - nav_start_ms}`)
        res.statusCode = html_status_code
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.setHeader('Content-Length', String(bot_buf.length))
        res.setHeader('Cache-Control', html_status_code === 200 ? 'public, max-age=300' : 'no-store')
        res.setHeader('Vary', 'User-Agent')
        if (req.method === 'HEAD')
          res.end()
        else
          res.end(bot_buf)
        return
      }

      if (req.method === 'HEAD') {
        res.statusCode = html_status_code
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.setHeader('Cache-Control', 'no-cache')
        res.setHeader('CDN-Cache-Control', 'no-store')
        res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
        res.setHeader('Vary', 'User-Agent')
        res.end()
        return
      }

      //Load-management queue gate for browser HTML navigations (Owner & administrative users always bypass)
      let is_internal_render_or_capture = Boolean(
        og_result.parsed.isOgCapture ||
        og_result.parsed.isHeadlessExport ||
        is_active_render_driver
      )
      if (!is_internal_render_or_capture) {
        let queue_mgr = getQueueManager(root_dir, config_dir)
        let queue_eval = queue_mgr.evaluateRequest(req, res, {
          auto_enqueue: true,
          count_request: true,
          target_path: raw_url,
        })
        if (queue_eval.action === 'queue' || queue_eval.action === 'reject_full') {
          let auth_caps = getPublicAuthCapabilities(loadServerAuthConfig(config_dir, root_dir))
          let waiting_html = renderWaitingRoomHtml({
            accept_language: typeof req.headers['accept-language'] === 'string' ? req.headers['accept-language'] : '',
            google_enabled: auth_caps.google_enabled,
            root_dir: root_dir,
            status: queue_eval.public_status,
            target_path: raw_url,
          })
          let waiting_buf = Buffer.from(waiting_html, 'utf-8')
          let retry_after_s = Math.max(2, Math.round(queue_eval.public_status.poll_interval_ms/1000))
          res.statusCode = 503
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.setHeader('Content-Length', String(waiting_buf.length))
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private')
          res.setHeader('CDN-Cache-Control', 'no-store')
          res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
          res.setHeader('Retry-After', String(retry_after_s))
          res.end(waiting_buf)
          return
        }
      }

      void (async () => {
        try {
          let base_html = ''
          if (is_preview) {
            let dist_html_path = path.join(root_dir, 'dist', 'index.html')
            let html_path = fs.existsSync(dist_html_path) ? dist_html_path : path.join(root_dir, 'index.html')
            let st = fs.statSync(html_path)
            let mtime = Math.round(st.mtimeMs)
            if (mtime !== cached_preview_html_mtime || !cached_preview_html) {
              cached_preview_html = fs.readFileSync(html_path, 'utf-8')
              cached_preview_html_mtime = mtime
            }
            base_html = cached_preview_html
          } else {
            let dev_html_path = path.join(root_dir, 'index.html')
            let raw_html = fs.readFileSync(dev_html_path, 'utf-8')
            base_html = transform_html ? await transform_html('/', raw_html) : raw_html
          }

          let final_html = injectOgMetaIntoHtml(base_html, og_result.meta)
          let live_versions = getLiveDataCacheVersions(false)
          let effective_boot_injection: BootUrlStateInjectionOptions = (boot_injection && !og_result.parsed.isHeadlessExport && !og_result.parsed.isOgCapture && !is_active_render_driver)
            ? { ...boot_injection, dataVersions: live_versions, videoRenderAllowed: is_video_render_port }
            : { dataVersions: live_versions, videoRenderAllowed: is_video_render_port }
          final_html = injectBootUrlStateIntoHtml(final_html, effective_boot_injection)

          if (!res.writableEnded) {
            res.statusCode = html_status_code
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            res.setHeader('Cache-Control', 'no-cache')
            res.setHeader('CDN-Cache-Control', 'no-store')
            res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
            res.setHeader('Vary', 'User-Agent')
            res.end(final_html)
          }
        } catch (arg0_err) {
          console.error('[ApiMiddleware] Failed rendering HTML with OG tags:', arg0_err)
          if (!res.writableEnded && !res.destroyed && !res.headersSent) {
            try {
              next()
            } catch {
              safeSendJsonError(res, 500, { error: 'Internal server error rendering HTML' })
            }
          }
        }
      })()
      return
    }

    if (
      !raw_url.startsWith('/api/') &&
      !raw_url.startsWith('/admin/') &&
      !raw_url.startsWith('/auth/') &&
      !raw_url.startsWith('/queue/') &&
      !raw_url.startsWith('/layers') &&
      !raw_url.startsWith('/permissions') &&
      !raw_url.startsWith('/optimisation') &&
      !raw_url.startsWith('/raster/') &&
      !raw_url.startsWith('/export/') &&
      !raw_url.startsWith('/stadester/') &&
      !raw_url.startsWith('/atlas/') &&
      !raw_url.startsWith('/borders/') &&
      !raw_url.startsWith('/gis/') &&
      !raw_url.startsWith('/hollinger/') &&
      !raw_url.startsWith('/rsna/') &&
      !raw_url.startsWith('/og/') &&
      !raw_url.startsWith('/overlay-graph/') &&
      !raw_url.startsWith('/url/')
    ) {
      next()
      return
    }

    let query: ParsedUrlQuery = {}
    parsed_url.searchParams.forEach((arg0_val, arg1_key) => {
      let existing = query[arg1_key]
      if (existing === undefined)
        query[arg1_key] = arg0_val
      else if (Array.isArray(existing))
        existing.push(arg0_val)
      else
        query[arg1_key] = [existing, arg0_val]
    })

    //Exempt Routes: Auth, Admin, Queue status/heartbeat, OG images, Export (dedicated render port), Permissions, and Optimisation
    if (pathname.startsWith('/queue/') || pathname.startsWith('/api/queue/')) {
      handleQueueRoute({
        config_dir: config_dir,
        pathname: pathname,
        query: query,
        req: req,
        res: res,
        root_dir: root_dir,
      })
      return
    }

    if (pathname.startsWith('/auth/') || pathname.startsWith('/api/auth/')) {
      handleAuthRoute({
        config_dir: config_dir,
        is_public: is_public_instance(),
        pathname: pathname,
        query: query,
        req: req,
        res: res,
        root_dir: root_dir,
      })
      return
    }

    if (pathname.startsWith('/admin/') || pathname.startsWith('/api/admin/')) {
      handleAdminRoute({
        config_dir: config_dir,
        get_layers: () => {
          ensureFreshLayersRegistry(false)
          return registry.layers
        },
        pathname: pathname,
        query: query,
        req: req,
        res: res,
        root_dir: root_dir,
      })
      return
    }

    //Route 2: GET /api/permissions (lightweight config — always exempt)
    if (pathname === '/permissions' || pathname === '/api/permissions') {
      refresh_permissions_cache()
      res.setHeader('Content-Type', 'application/json')
      res.statusCode = 200
      res.end(cached_permissions_json)
      return
    }

    //Route 2b: GET /api/optimisation (lightweight config — always exempt)
    if (pathname === '/optimisation' || pathname === '/api/optimisation') {
      let opt_info = getOptimisationConfig()
      res.setHeader('Content-Type', 'application/json')
      res.statusCode = 200
      res.end(JSON.stringify(opt_info))
      return
    }

    //Route 21: OpenGraph dynamic preview image, diagnostics, and cache pre-warming routes (exempt for social bots)
    if (pathname.startsWith('/og/') || pathname.startsWith('/api/og/')) {
      handleOgRoute({
        config_dir: config_dir,
        get_local_origin: get_local_origin,
        is_public: is_public_instance(),
        layers: registry.layers,
        pathname: pathname,
        query: query,
        req: req,
        res: res,
        root_dir: root_dir,
      })
      return
    }

    //Guard Clause: Block video render export endpoints unless served on dedicated video render port (15001) and non-public
    if (pathname.startsWith('/export/') || pathname.startsWith('/api/export/')) {
      let required_render_port = CommonDefines.getVideoRenderPort(config_dir)
      if (!isVideoRenderPort(resolveRequestServerPort(req, get_local_origin), required_render_port)) {
        res.statusCode = 403
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({
          error: `Video render pathways are disabled unless the port is set to ${required_render_port}.`,
        }))
        return
      }

      if (is_public_instance()) {
        res.statusCode = 403
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: 'Developer export tools are disabled on public instances.' }))
        return
      }

      handleExportRoute({ exports_dir, get_local_origin, layers: registry.layers, pathname, query, req, res })
      return
    }

    //Load-management queue gate for heavy data API endpoints (Owner & administrative users always bypass)
    {
      let required_render_port = CommonDefines.getVideoRenderPort(config_dir)
      let is_render_port_req = isVideoRenderPort(resolveRequestServerPort(req, get_local_origin), required_render_port)
      let referer_str = String(req.headers.referer || '')
      let is_internal_og_subrequest = isDirectLoopbackRequest(req) && /[?&](og_capture|headless_export)=1\b/.test(referer_str)
      if (!is_render_port_req && !is_internal_og_subrequest) {
        let queue_mgr = getQueueManager(root_dir, config_dir)
        let queue_eval = queue_mgr.evaluateRequest(req, res, {
          auto_enqueue: true,
          count_request: true,
          target_path: '/',
        })
        if (queue_eval.action === 'queue' || queue_eval.action === 'reject_full') {
          let retry_after_s = Math.max(2, Math.round(queue_eval.public_status.poll_interval_ms/1000))
          res.setHeader('Retry-After', String(retry_after_s))
          sendAuthJson(res, 503, {
            code: queue_eval.action === 'reject_full' ? 'QUEUE_FULL' : 'QUEUE_REQUIRED',
            error: queue_eval.action === 'reject_full'
              ? 'Server waiting room is currently at capacity. Please retry shortly.'
              : 'Server is currently managing high traffic. Please wait in the admission queue.',
            queue: queue_eval.public_status,
          })
          return
        }
      }
    }

    //Route 1: GET /api/layers
    if (pathname === '/layers' || pathname === '/api/layers') {
      let force_refresh = query.refresh === '1' && !is_public_instance()
      let layers_resp = getFreshLayersResponse(force_refresh)

      let req_etag_raw = String(req.headers['if-none-match'] || '').trim().replace(/^W\//, '').replace(/^"|"$/g, '')
      let req_sig = typeof query.sig === 'string' ? query.sig.trim() : ''
      let client_sig = req_sig || req_etag_raw

      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
      res.setHeader('CDN-Cache-Control', 'no-store')
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
      res.setHeader('ETag', `"${layers_resp.combined_sig}"`)
      res.setHeader('X-Dataview-Layers-Sig', layers_resp.combined_sig)

      if (!force_refresh && client_sig && client_sig === layers_resp.combined_sig) {
        res.statusCode = 304
        res.end()
        return
      }

      res.setHeader('Content-Type', 'application/json')
      res.statusCode = 200
      res.end(layers_resp.json)
      return
    }

    //Route 3: GET /api/raster/bounding
    if (pathname === '/raster/bounding' || pathname === '/api/raster/bounding') {
      handleRasterBounding({ breakdown_cache, query, registry, req, res })
      return
    }

    //Route 4: GET /api/raster/file
    if (pathname === '/raster/file' || pathname === '/api/raster/file') {
      handleRasterFile({ breakdown_cache, query, registry, req, res })
      return
    }

    //Route 4b: GET /api/raster/bin (DVRS binary numeric pyramid wire stream)
    if (pathname === '/raster/bin' || pathname === '/api/raster/bin') {
      handleRasterBin({ breakdown_cache, query, registry, req, res })
      return
    }

    //Route 4b2: GET /api/raster/timelapse_pack (DVTP1 contiguous multi-frame timelapse pack stream)
    if (pathname === '/raster/timelapse_pack' || pathname === '/api/raster/timelapse_pack') {
      handleRasterTimelapsePack(req, res, query, registry)
      return
    }

    //Route 4b3: GET /api/raster/refresh_status (automatic genuine-upstream-change refresh status & optional manual check)
    if (pathname === '/raster/refresh_status' || pathname === '/api/raster/refresh_status') {
      let allow_manual_refresh = !is_public_instance() && (query.refresh === '1' || query.refresh === 'true')
      let status = allow_manual_refresh
        ? ensureRasterCachesFreshness('api-refresh', {
            config_dir,
            force: true,
            registry,
            skip_settle: query.skip_settle === '1' || query.skip_settle === 'true',
          })
        : getRasterCacheRefreshStatus(config_dir)
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Cache-Control', 'no-cache')
      res.end(JSON.stringify(status))
      return
    }

    //Route 4c: GET /api/raster/sample (exact full-resolution single-pixel query)
    if (pathname === '/raster/sample' || pathname === '/api/raster/sample') {
      handleRasterSample({ breakdown_cache, query, registry, req, res })
      return
    }

    //Route 4d: GET /api/raster/land_mask (1-bit packed land/ocean mask for continuous non-land opacity)
    if (pathname === '/raster/land_mask' || pathname === '/api/raster/land_mask') {
      handleRasterLandMask({ query, registry, req, res })
      return
    }

    //Route 5: GET / POST /api/raster/breakdown
    if (pathname === '/raster/breakdown' || pathname === '/api/raster/breakdown') {
      handleRasterBreakdown({ breakdown_cache, query, registry, req, res })
      return
    }

    //Route 12 - 15: Stadester historical city routes
    if (pathname.startsWith('/stadester/') || pathname.startsWith('/api/stadester/')) {
      handleStadesterRoute({ pathname, query, req, res })
      return
    }

    //Route 15 - 18: Atlas / GIS historical border routes
    if (
      pathname.startsWith('/atlas/') ||
      pathname.startsWith('/api/atlas/') ||
      pathname.startsWith('/gis/') ||
      pathname.startsWith('/api/gis/')
    ) {
      handleAtlasRoute({ is_public: is_public_instance(), layers: registry.layers, pathname, query, req, res })
      return
    }

    //Route 19: Hollinger vector / climate routes
    if (pathname.startsWith('/hollinger/') || pathname.startsWith('/api/hollinger/')) {
      handleHollingerRoute({ layers: registry.layers, pathname, query, req, res })
      return
    }

    //Route 20: rSNA National Accounting Explorer routes
    if (pathname.startsWith('/rsna/') || pathname.startsWith('/api/rsna/')) {
      handleRsnaRoute({ pathname, query, req, res })
      return
    }

    //Route 22: Prebaked Overlay Graph cinematic statistics cache routes
    if (pathname.startsWith('/overlay-graph/') || pathname.startsWith('/api/overlay-graph/')) {
      handleOverlayGraphRoute({ pathname, query, req, res })
      return
    }

    //Route 23: Dual-routing URL hash registration and resolution routes
    if (pathname.startsWith('/url/') || pathname.startsWith('/api/url/')) {
      handleUrlRoute({
        config_dir: config_dir,
        pathname: pathname,
        req: req,
        res: res,
        root_dir: root_dir,
      })
      return
    }

    //Continue to next middleware
    next()
    } catch (arg0_dispatch_err) {
      console.error(`[ApiMiddleware] Unhandled synchronous error for ${raw_url}:`, arg0_dispatch_err)
      safeSendJsonError(res, 500, { error: 'Internal server error' })
    }
  }

  ;(middleware as any).dispose = function () {
    if (disposed)
      return
    disposed = true

    for (let i = 0; i < scheduled_timers.length; i++)
      clearTimeout(scheduled_timers[i])
    scheduled_timers = []

    for (let i = 0; i < cleanup_callbacks.length; i++) {
      try {
        cleanup_callbacks[i]()
      } catch {}
    }
    cleanup_callbacks = []

    has_scheduled_subadmin_prewarm = false
    has_scheduled_raster_prewarm = false
    has_scheduled_stadester_prewarm = false

    //Release multi-GB module-scoped native Buffers & open FDs so Vite in-process dev restarts never leak RAM
    try { clearSubadminBinaryStore() } catch {}
    try { closeAdm0EntityDetailFds() } catch {}
    try { AtlasBordersService.clearCache() } catch {}
    try { clearCompressedBordersCache() } catch {}
    try { clearCompressedCitiesCache() } catch {}
    try { clearBinaryDatasetStoreCache() } catch {}
    try { clearStadesterLoaderCache() } catch {}
    try { clearStadesterQueryCaches() } catch {}
    try { clearCityMetadataCache() } catch {}
    try { clearRasterV2RamCache() } catch {}
    try { closeRasterPackStore() } catch {}
    try { closeAllTimelapsePacks() } catch {}
    try { clearRasterPyramidCaches() } catch {}
    try { clearRasterCubeCaches() } catch {}
    try { clearOverlayGraphServerCache() } catch {}
    try { clearRsnaCache() } catch {}
    try { clearHollingerVectorStore() } catch {}
    try { clearAuthConfigCache() } catch {}
    try { clearServerPermissionsCache() } catch {}
    try { flushAndResetIpGuardCache() } catch {}
    try { shutdownAllQueueManagers() } catch {}
    try { closeAllAuthStores() } catch {}
    void shutdownRasterPyramidWorkersAsync().catch(() => {})
    void shutdownRasterCubeWorkersAsync().catch(() => {})

    breakdown_cache.clear()
    cached_layers_json = ''
    cached_data_versions = null
  }

  ;(middleware as any).reloadLayersRegistry = function () {
    let layers_resp = getFreshLayersResponse(true)
    return {
      data_versions: layers_resp.data_versions,
      layers: registry.layers,
      sig: layers_resp.combined_sig,
      total: Object.keys(registry.layers).length,
    }
  }

  //Return statement
  return middleware
}
