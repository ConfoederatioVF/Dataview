import fs from 'fs'
import type { IncomingMessage, ServerResponse } from 'http'
import type { ParsedUrlQuery } from 'querystring'
import { brotliCompress, constants as zlibConstants, gunzipSync, gzip } from 'node:zlib'
import { promisify } from 'node:util'
import { getOptimisationConfig } from '../../../common/optimisation/optimisation.ts'
import type { ParsedDataLayer } from '../layer_parser.ts'
import { AtlasBordersService, registerAtlasCacheClearer } from '../AtlasBordersService.ts'
import {
  buildAtlasTimelinePackAsync,
  buildAtlasTimelinePackKey,
  clearAtlasTimelinePackCache,
  getCachedAtlasTimelinePack,
} from '../atlas_timeline_pack.ts'
import {
  ensureSubadminFreshness,
  getSubadminManifestSignature,
  triggerSubadminRefreshAsync,
} from '../atlas_subadmin_refresh.ts'
import {
  isSubadminLevelArchiveAvailable,
  isSubadminV2Available,
  isSubadminV3Available,
  type SubadminArchiveLevel,
} from '../atlas_subadmin_store.ts'
import { isSubadminDatasetId } from '../AtlasSubadminService.ts'
import { isBinaryBorderDatasetId, normaliseBorderDatasetId } from '../../framework/geopng/types.ts'
import { FilepathDefines } from '../filepath_defines.ts'
import { UfDate } from '../../framework/utils/uf_date.ts'

let brotli_async = promisify(brotliCompress)
let gzip_async = promisify(gzip)

interface CachedBordersEntry {
  content_type: string
  encoding?: 'br' | 'gzip'
  is_empty_warning: boolean
  payload: Buffer
}

interface InFlightBordersEntry {
  controller: AbortController
  promise: Promise<CachedBordersEntry>
  subscribers: number
}

let atlas_response_lru = new Map<string, CachedBordersEntry>()
let atlas_response_lru_bytes = 0
let in_flight_atlas_requests = new Map<string, InFlightBordersEntry>()

/**
 * Clears the in-memory compressed/binary borders response cache.
 *
 * @returns {void}
 */
export function clearCompressedBordersCache (): void {
  //Function body
  atlas_response_lru.clear()
  atlas_response_lru_bytes = 0
  clearAtlasTimelinePackCache()
}

registerAtlasCacheClearer(() => {
  clearCompressedBordersCache()
})

export interface AtlasRouteContext {
  layers: Record<string, ParsedDataLayer>
  pathname: string
  query: ParsedUrlQuery
  req: IncomingMessage
  res: ServerResponse
}

/**
 * Computes a canonical zoom/tier cache tag so zoom steps within the same LOD and tier mask share one cache entry.
 */
function resolveCanonicalBordersZoomTag (
  arg0_dataset: string,
  arg1_zoom: number | undefined,
  arg2_min_z0: number | undefined,
  arg3_min_z1: number | undefined,
  arg4_min_z2: number | undefined,
  arg5_min_z3: number | undefined
): string {
  if (!isBinaryBorderDatasetId(arg0_dataset))
    return `z${arg1_zoom ?? 'none'}`
  let z = arg1_zoom ?? 2
  let lod: number
  if (isSubadminV3Available()) {
    let thrs = getOptimisationConfig().config.atlas_subadmin_scaling?.lod_zoom_thresholds ?? [2.8, 4.5, 7.0]
    lod = z >= thrs[2] ? 3 : (z >= thrs[1] ? 2 : (z >= thrs[0] ? 1 : 0))
  } else {
    lod = z >= 7 ? 2 : (z >= 4 ? 1 : 0)
  }
  if (arg0_dataset === 'adm_unified_borders' || arg0_dataset === 'subadmin_borders') {
    let m0 = z >= (arg2_min_z0 ?? 0) ? 1 : 0
    let m1 = z >= (arg3_min_z1 ?? 0) ? 2 : 0
    let m2 = z >= (arg4_min_z2 ?? 3.5) ? 4 : 0
    let m3 = z >= (arg5_min_z3 ?? 6.0) ? 8 : 0
    return `l${lod}_m${m0 | m1 | m2 | m3}`
  }
  return `l${lod}`
}

/**
 * Inserts an entry into the count-and-byte bounded server response LRU cache.
 */
function setAtlasResponseLru (arg0_key: string, arg1_entry: CachedBordersEntry): void {
  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling
  let max_entries = cfg?.max_response_cache_entries ?? 600
  let max_bytes = Math.max(32, cfg?.max_response_cache_mb ?? 256)*1024*1024
  let existing = atlas_response_lru.get(arg0_key)
  if (existing) {
    atlas_response_lru_bytes = Math.max(0, atlas_response_lru_bytes - existing.payload.length)
    atlas_response_lru.delete(arg0_key)
  }
  let entry_len = arg1_entry.payload.length
  if (entry_len > Math.floor(max_bytes/4))
    return
  while (
    atlas_response_lru.size >= max_entries ||
    (atlas_response_lru.size > 0 && (atlas_response_lru_bytes + entry_len) > max_bytes)
  ) {
    let oldest = atlas_response_lru.keys().next().value
    if (oldest !== undefined) {
      let ev = atlas_response_lru.get(oldest)
      if (ev)
        atlas_response_lru_bytes = Math.max(0, atlas_response_lru_bytes - ev.payload.length)
      atlas_response_lru.delete(oldest)
    } else {
      break
    }
  }
  atlas_response_lru.set(arg0_key, arg1_entry)
  atlas_response_lru_bytes += entry_len
}

/**
 * Checks whether an incoming HTTP request originates directly from localhost loopback without a proxy or forced compression.
 *
 * @param {IncomingMessage} arg0_req
 *
 * @returns {boolean}
 */
function isLocalhostRequest (arg0_req: IncomingMessage): boolean {
  //Convert from parameters
  let req = arg0_req

  //Guard clauses
  if (
    (process.env.NODE_ENV === 'production' && process.env.VITE_PUBLIC_BUILD) ||
    req.headers['x-forwarded-for'] ||
    req.headers['cf-ray'] ||
    req.headers['force-compression']
  ) {
    return false
  }

  //Declare local instance variables
  let addr = String(req.socket?.remoteAddress || '')
  let host = String(req.headers.host || '').toLowerCase()

  //Return statement
  return (
    host.startsWith('localhost') ||
    host.startsWith('127.0.0.1') ||
    host.startsWith('[::1]') ||
    addr === '127.0.0.1' ||
    addr === '::1' ||
    addr === '::ffff:127.0.0.1'
  )
}

/**
 * Handles Atlas and GIS vector and border endpoints: single border, async binary/JSON batch/streamed borders, entity keyframes, and raw GIS files.
 *
 * @param {AtlasRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleAtlasRoute (arg0_context: AtlasRouteContext): void {
  //Convert from parameters
  let context = arg0_context

  //Declare local instance variables
  let layers = context.layers
  let pathname = context.pathname
  let query = context.query
  let req = context.req
  let res = context.res

  //Route 14b: GET /api/atlas/native-names (Prebaked Nelson worldhistorymaps.com non-settled indigenous people labels)
  if (pathname === '/atlas/native-names' || pathname === '/api/atlas/native-names') {
    let defines = FilepathDefines.get()
    let gz_path = defines.filepaths.atlas_nelson_native_names
    if (!gz_path || !fs.existsSync(gz_path)) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Nelson native names cache not yet compiled. Run npm run compile:nelson.' }))
      return
    }

    try {
      let stat = fs.statSync(gz_path)
      let etag = `W/"${stat.size}-${Math.trunc(stat.mtimeMs)}"`
      res.setHeader('Cache-Control', 'no-cache')
      res.setHeader('ETag', etag)
      res.setHeader('Vary', 'Accept-Encoding')
      if (req.headers['if-none-match'] === etag) {
        res.statusCode = 304
        res.end()
        return
      }
      let gz_buf = fs.readFileSync(gz_path)
      let accept_encoding = String(req.headers['accept-encoding'] || '')
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      if (accept_encoding.includes('gzip')) {
        res.setHeader('Content-Encoding', 'gzip')
        res.setHeader('Content-Length', gz_buf.byteLength)
        res.end(gz_buf)
      } else {
        let raw_buf = gunzipSync(gz_buf)
        res.setHeader('Content-Length', raw_buf.byteLength)
        res.end(raw_buf)
      }
      return
    } catch (arg0_err: any) {
      console.error('[ApiMiddleware] Error serving Nelson native names:', arg0_err)
      res.statusCode = 500
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: arg0_err?.message || 'Error serving native names' }))
      return
    }
  }

  //Route 15: GET /api/atlas/border or /api/gis/border (Single country/state boundary feature)
  if (
    pathname === '/atlas/border' ||
    pathname === '/api/atlas/border' ||
    pathname === '/gis/border' ||
    pathname === '/api/gis/border'
  ) {
    let dataset = normaliseBorderDatasetId(query.dataset as string, 'defacto_borders')
    let day_param = query.day ? parseInt(query.day as string, 10) : undefined
    let month_param = query.month ? parseInt(query.month as string, 10) : undefined
    let day = Number.isInteger(day_param) ? day_param : undefined
    let month = Number.isInteger(month_param) ? month_param : undefined
    let raw_year = parseFloat(query.year as string)
    let year = Number.isNaN(raw_year) ? 1950 : raw_year
    let state_id = query.state_id !== undefined ? (query.state_id as string) : (query.id as string)
    let raw_name = query.name ?? query.country
    let name = raw_name !== undefined ? String(raw_name) : undefined

    if (day === undefined || month === undefined) {
      if (!Number.isInteger(year)) {
        let parsed_date = UfDate.fromFractionalYear(year)
        day = parsed_date.day
        month = parsed_date.month
        year = parsed_date.year
      }
    }

    try {
      AtlasBordersService.ensureDatasetFreshness(dataset, year)
      let border_feat = AtlasBordersService.getBorderFeature(year, state_id, name, { dataset, day, month })
      if (!border_feat) {
        res.statusCode = 404
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: `Border feature not found for state_id=${state_id} name=${name} at year=${year}` }))
        return
      }

      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Cache-Control', 'public, max-age=3600')
      res.end(JSON.stringify(border_feat))
      return
    } catch (arg0_err: any) {
      console.error('[ApiMiddleware] Error querying single border feature:', arg0_err)
      res.statusCode = 500
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: arg0_err?.message || 'Error fetching border feature' }))
      return
    }
  }

  //Route 15b: GET/POST /api/atlas/subadmin/status or /api/atlas/subadmin/refresh
  if (
    pathname === '/atlas/subadmin/status' ||
    pathname === '/api/atlas/subadmin/status' ||
    pathname === '/atlas/subadmin/refresh' ||
    pathname === '/api/atlas/subadmin/refresh'
  ) {
    let force_refresh = pathname.endsWith('/refresh') || query.refresh === '1' || query.refresh === 'true'
    let wait_for_done = query.wait === '1' || query.wait === 'true'
    if (wait_for_done) {
      void triggerSubadminRefreshAsync({ force: true, reason: 'api-refresh-wait' })
        .then((arg0_status) => {
          if (!res.writableEnded) {
            res.statusCode = 200
            res.setHeader('Content-Type', 'application/json')
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
            res.end(JSON.stringify(arg0_status))
          }
        })
        .catch((arg0_err: any) => {
          if (!res.writableEnded) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: arg0_err?.message || 'Error refreshing subadmin caches' }))
          }
        })
      return
    }

    let status = force_refresh
      ? ensureSubadminFreshness('api-refresh', { force: true })
      : ensureSubadminFreshness('api-status')
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
    res.end(JSON.stringify(status))
    return
  }

  //Route 15c: GET /api/atlas/borders_timeline.bin (Deduplicated multi-year DVTL1 binary pack for zero-stutter timelapse playback)
  if (
    pathname === '/atlas/borders_timeline.bin' ||
    pathname === '/api/atlas/borders_timeline.bin' ||
    pathname === '/gis/borders_timeline.bin' ||
    pathname === '/api/gis/borders_timeline.bin'
  ) {
    let dataset = normaliseBorderDatasetId(query.dataset as string, 'defacto_borders')
    let start_year = Math.max(-10000, Math.min(2026, parseInt(String(query.startYear ?? query.start_year ?? '1950'), 10) || 1950))
    let end_year = Math.max(-10000, Math.min(2026, parseInt(String(query.endYear ?? query.end_year ?? '2025'), 10) || 2025))
    let step = Math.max(1, Math.min(200, parseInt(String(query.step ?? '1'), 10) || 1))
    let subannual = query.subannual === '1' || query.subannual === 'true'
    let start_ts_raw = query.start_ts !== undefined ? Number(query.start_ts) : undefined
    let start_ts = (start_ts_raw !== undefined && Number.isFinite(start_ts_raw)) ? start_ts_raw : undefined
    let max_frames_raw = query.max_frames !== undefined ? parseInt(String(query.max_frames), 10) : undefined
    let max_frames = (max_frames_raw !== undefined && Number.isFinite(max_frames_raw)) ? Math.max(1, Math.min(128, max_frames_raw)) : undefined
    let zoom_raw = query.zoom !== undefined ? parseFloat(String(query.zoom)) : 0
    let zoom = Number.isFinite(zoom_raw) ? zoom_raw : 0
    let min_zoom_adm0 = query.min_zoom_adm0 !== undefined ? parseFloat(String(query.min_zoom_adm0)) : undefined
    let min_zoom_adm1 = query.min_zoom_adm1 !== undefined ? parseFloat(String(query.min_zoom_adm1)) : undefined
    let min_zoom_adm2 = query.min_zoom_adm2 !== undefined ? parseFloat(String(query.min_zoom_adm2)) : undefined
    let min_zoom_adm3 = query.min_zoom_adm3 !== undefined ? parseFloat(String(query.min_zoom_adm3)) : undefined
    let bbox: [number, number, number, number] | undefined = undefined
    if (query.bbox) {
      let parts = String(query.bbox).split(',').map(Number)
      if (parts.length === 4 && parts.every(Number.isFinite)) {
        let bx0 = Math.max(-180, Math.min(180, parts[0]))
        let by0 = Math.max(-90, Math.min(90, parts[1]))
        let bx1 = Math.max(-180, Math.min(180, parts[2]))
        let by1 = Math.max(-90, Math.min(90, parts[3]))
        bbox = (bx0 < bx1 && by0 < by1) ? [bx0, by0, bx1, by1] : [-180, -90, 180, 90]
      }
    }

    let refresh_status = ensureSubadminFreshness(dataset)
    let manifest_sig = refresh_status.manifest_sig
    let accept_encoding = String(req.headers['accept-encoding'] || '')
    let is_local = isLocalhostRequest(req)
    let enc_mode: 'br' | 'gzip' | 'raw' = is_local
      ? 'raw'
      : (accept_encoding.includes('br') ? 'br' : (accept_encoding.includes('gzip') ? 'gzip' : 'raw'))
    let zoom_tag = resolveCanonicalBordersZoomTag(dataset, zoom, min_zoom_adm0, min_zoom_adm1, min_zoom_adm2, min_zoom_adm3)
    let sub_tag = subannual ? `:sub:${start_ts !== undefined ? Math.round(start_ts) : start_year}:m${max_frames ?? 128}` : ''
    let tl_cache_key = `dvtl:${dataset}:${enc_mode}:${start_year}-${end_year}:s${step}${sub_tag}:${zoom_tag}:${bbox ? bbox.join(',') : ''}`
    let tl_cc = (process.env.NODE_ENV === 'production' && process.env.VITE_PUBLIC_BUILD)
      ? 'public, max-age=86400, stale-while-revalidate=604800'
      : 'no-cache, must-revalidate'

    let sendTimelineBuffer = (arg0_payload: Buffer, arg1_enc: 'br' | 'gzip' | 'raw') => {
      if (res.writableEnded || res.destroyed)
        return
      req.socket?.setNoDelay?.(true)
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('X-Atlas-Format', 'dvtl-v1')
      res.setHeader('X-Atlas-Cache-Status', 'fresh')
      res.setHeader('X-Atlas-Manifest-Sig', manifest_sig)
      res.setHeader('Cache-Control', tl_cc)
      res.setHeader('Vary', 'Accept-Encoding')
      if (arg1_enc !== 'raw')
        res.setHeader('Content-Encoding', arg1_enc)
      res.setHeader('Content-Length', arg0_payload.byteLength)
      res.end(arg0_payload)
    }

    if (atlas_response_lru.has(tl_cache_key)) {
      let hit = atlas_response_lru.get(tl_cache_key)!
      atlas_response_lru.delete(tl_cache_key)
      atlas_response_lru.set(tl_cache_key, hit)
      sendTimelineBuffer(hit.payload, enc_mode)
      return
    }

    if (enc_mode === 'raw') {
      let lod_num = parseInt(zoom_tag.slice(1), 10) || 0
      let raw_pack_key = buildAtlasTimelinePackKey({
        bbox,
        dataset,
        endYear: end_year,
        maxFrames: max_frames,
        minZoomAdm0: Number.isFinite(min_zoom_adm0) ? min_zoom_adm0 : undefined,
        minZoomAdm1: Number.isFinite(min_zoom_adm1) ? min_zoom_adm1 : undefined,
        minZoomAdm2: Number.isFinite(min_zoom_adm2) ? min_zoom_adm2 : undefined,
        minZoomAdm3: Number.isFinite(min_zoom_adm3) ? min_zoom_adm3 : undefined,
        startTs: start_ts,
        startYear: start_year,
        step,
        subannual,
        zoom,
      }, lod_num)
      let prewarmed_raw = getCachedAtlasTimelinePack(raw_pack_key)
      if (prewarmed_raw) {
        sendTimelineBuffer(prewarmed_raw, 'raw')
        return
      }
    }

    let controller = new AbortController()
    let onReqClose = () => {
      if (!res.writableEnded)
        controller.abort()
    }
    req.once('close', onReqClose)

    void buildAtlasTimelinePackAsync({
      bbox,
      dataset,
      endYear: end_year,
      getFullStateById: AtlasBordersService.getStateById,
      getStateById: AtlasBordersService.getStateById,
      maxFrames: max_frames,
      minZoomAdm0: Number.isFinite(min_zoom_adm0) ? min_zoom_adm0 : undefined,
      minZoomAdm1: Number.isFinite(min_zoom_adm1) ? min_zoom_adm1 : undefined,
      minZoomAdm2: Number.isFinite(min_zoom_adm2) ? min_zoom_adm2 : undefined,
      minZoomAdm3: Number.isFinite(min_zoom_adm3) ? min_zoom_adm3 : undefined,
      signal: controller.signal,
      startTs: start_ts,
      startYear: start_year,
      step,
      subannual,
      zoom,
    })
      .then(async (arg0_raw) => {
        req.removeListener('close', onReqClose)
        if (res.writableEnded || res.destroyed)
          return
        if (!arg0_raw) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: 'Compiled timeline archive unavailable for dataset' }))
          return
        }
        let wire_buf = arg0_raw
        if (enc_mode === 'br')
          wire_buf = await brotli_async(arg0_raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } })
        else if (enc_mode === 'gzip')
          wire_buf = await gzip_async(arg0_raw, { level: 4 })
        if (wire_buf.byteLength <= 48*1024*1024) {
          setAtlasResponseLru(tl_cache_key, {
            content_type: 'application/octet-stream',
            encoding: enc_mode === 'raw' ? undefined : enc_mode,
            is_empty_warning: false,
            payload: wire_buf,
          })
        }
        sendTimelineBuffer(wire_buf, enc_mode)
      })
      .catch((arg0_err: any) => {
        req.removeListener('close', onReqClose)
        if (!res.writableEnded && !res.destroyed) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: arg0_err?.message || 'Error building Atlas timeline pack' }))
        }
      })
    return
  }

  //Route 16: GET /api/atlas/borders(.json|.bin) or /api/gis/borders(.json|.bin)
  if (
    pathname === '/atlas/borders' ||
    pathname === '/atlas/borders.json' ||
    pathname === '/atlas/borders.bin' ||
    pathname === '/api/atlas/borders' ||
    pathname === '/api/atlas/borders.json' ||
    pathname === '/api/atlas/borders.bin' ||
    pathname === '/gis/borders' ||
    pathname === '/gis/borders.json' ||
    pathname === '/gis/borders.bin' ||
    pathname === '/api/gis/borders' ||
    pathname === '/api/gis/borders.json' ||
    pathname === '/api/gis/borders.bin'
  ) {
    let bbox_param = query.bbox as string
    let bbox: [number, number, number, number] | undefined = undefined
    if (bbox_param) {
      let parts = bbox_param.split(',').map(Number)
      if (parts.length === 4 && parts.every(Number.isFinite)) {
        let bx0 = Math.max(-180, Math.min(180, parts[0]))
        let by0 = Math.max(-90, Math.min(90, parts[1]))
        let bx1 = Math.max(-180, Math.min(180, parts[2]))
        let by1 = Math.max(-90, Math.min(90, parts[3]))
        if (bx0 < bx1 && by0 < by1)
          bbox = [bx0, by0, bx1, by1]
        else
          bbox = [-180, -90, 180, 90]
      } else {
        bbox = [-180, -90, 180, 90]
      }
    }
    let dataset = normaliseBorderDatasetId(query.dataset as string, 'dejure_borders')
    let day_param = query.day ? parseInt(query.day as string, 10) : undefined
    let month_param = query.month ? parseInt(query.month as string, 10) : undefined
    let day = Number.isInteger(day_param) ? day_param : undefined
    let is_streaming = query.stream === '1' || query.stream === 'true'
    let min_zoom_adm0 = query.min_zoom_adm0 !== undefined ? parseFloat(query.min_zoom_adm0 as string) : undefined
    let min_zoom_adm1 = query.min_zoom_adm1 !== undefined ? parseFloat(query.min_zoom_adm1 as string) : undefined
    let min_zoom_adm2 = query.min_zoom_adm2 !== undefined ? parseFloat(query.min_zoom_adm2 as string) : undefined
    let min_zoom_adm3 = query.min_zoom_adm3 !== undefined ? parseFloat(query.min_zoom_adm3 as string) : undefined
    let month = Number.isInteger(month_param) ? month_param : undefined
    let raw_year = parseFloat(query.year as string)
    let year = Number.isNaN(raw_year) ? 1950 : raw_year
    let zoom_param = query.zoom !== undefined ? parseFloat(query.zoom as string) : undefined
    let zoom = (zoom_param !== undefined && Number.isFinite(zoom_param)) ? zoom_param : undefined

    if (day === undefined || month === undefined) {
      if (!Number.isInteger(year)) {
        let parsed_date = UfDate.fromFractionalYear(year)
        day = parsed_date.day
        month = parsed_date.month
        year = parsed_date.year
      }
    }

    if (is_streaming) {
      try {
        AtlasBordersService.ensureDatasetFreshness(dataset, year)
        AtlasBordersService.streamBorders(res, year, {
          bbox,
          dataset,
          day,
          minZoomAdm0: Number.isFinite(min_zoom_adm0) ? min_zoom_adm0 : undefined,
          minZoomAdm1: Number.isFinite(min_zoom_adm1) ? min_zoom_adm1 : undefined,
          minZoomAdm2: Number.isFinite(min_zoom_adm2) ? min_zoom_adm2 : undefined,
          minZoomAdm3: Number.isFinite(min_zoom_adm3) ? min_zoom_adm3 : undefined,
          month,
          zoom,
        })
      } catch (arg0_err: any) {
        if (!res.writableEnded) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: arg0_err?.message || 'Error streaming historical borders' }))
        }
      }
      return
    }

    let accept_encoding = String(req.headers['accept-encoding'] || '')
    let atlas_cache_status: 'fresh' | 'stale-revalidating' | 'compiling' = 'fresh'
    let has_missing_subadmin_levels = false
    let manifest_sig = getSubadminManifestSignature()
    let is_binary_ds = isBinaryBorderDatasetId(dataset)
    let is_adm0_ds = dataset === 'defacto_borders' || dataset === 'dejure_borders'
    if (is_binary_ds) {
      let refresh_status = ensureSubadminFreshness(dataset)
      manifest_sig = refresh_status.manifest_sig
      let needed_levels: SubadminArchiveLevel[] = dataset === 'defacto_borders'
        ? ['adm0_defacto']
        : (dataset === 'dejure_borders'
          ? ['adm0_dejure']
          : (dataset === 'adm1_borders'
            ? ['adm1']
            : (dataset === 'adm2_borders'
              ? ['adm2']
              : (dataset === 'adm3_borders' ? ['adm3'] : ['adm0_defacto', 'adm1', 'adm2', 'adm3']))))
      let has_missing = is_adm0_ds
        ? (!isSubadminV3Available() || !isSubadminLevelArchiveAvailable(needed_levels[0]))
        : (!isSubadminV2Available() || needed_levels.some((arg0_l) => refresh_status.missing_levels.includes(arg0_l)))
      let has_stale = refresh_status.sources_stale || needed_levels.some((arg0_l) => refresh_status.stale_levels.includes(arg0_l))
      has_missing_subadmin_levels = has_missing
      if (has_missing)
        atlas_cache_status = refresh_status.compiling ? 'compiling' : 'stale-revalidating'
      else if (has_stale || refresh_status.compiling)
        atlas_cache_status = 'stale-revalidating'
    }

    let can_serve_binary = is_adm0_ds
      ? Boolean(isSubadminV3Available() && isSubadminLevelArchiveAvailable(dataset === 'defacto_borders' ? 'adm0_defacto' : 'adm0_dejure'))
      : Boolean(isSubadminDatasetId(dataset) && isSubadminV2Available())
    let wants_binary = Boolean(
      (pathname.endsWith('.bin') || query.format === 'bin') &&
      can_serve_binary
    )

    let supports_br = accept_encoding.includes('br')
    let supports_gzip = accept_encoding.includes('gzip')
    let is_local = isLocalhostRequest(req)
    let enc_mode: 'br' | 'gzip' | 'raw' = is_local
      ? 'raw'
      : (supports_br ? 'br' : (supports_gzip ? 'gzip' : 'raw'))
    let fmt_tag = wants_binary ? `bin-${enc_mode}` : `json-${enc_mode}`
    let zoom_tag = resolveCanonicalBordersZoomTag(dataset, zoom, min_zoom_adm0, min_zoom_adm1, min_zoom_adm2, min_zoom_adm3)
    let cache_key = `${dataset}:${fmt_tag}:${year}-${month || 1}-${day || 1}:${zoom_tag}:${bbox ? bbox.join(',') : ''}`
    let cache_control_header = (process.env.NODE_ENV === 'production' && process.env.VITE_PUBLIC_BUILD)
      ? 'public, max-age=86400, stale-while-revalidate=604800'
      : 'no-cache, must-revalidate'

    let sendCachedEntry = (arg0_entry: CachedBordersEntry) => {
      if (res.writableEnded || res.destroyed)
        return
      req.socket?.setNoDelay?.(true)
      res.statusCode = 200
      res.setHeader('Content-Type', arg0_entry.content_type)
      res.setHeader('X-Atlas-Cache-Status', atlas_cache_status)
      res.setHeader('X-Atlas-Manifest-Sig', manifest_sig)
      if (wants_binary) {
        let ver = (!arg0_entry.encoding && arg0_entry.payload.length >= 8)
          ? arg0_entry.payload.readUInt32LE(4)
          : (isSubadminV3Available() ? 3 : 2)
        res.setHeader('X-Atlas-Format', ver === 3 ? 'dvsb-v3' : 'dvsb-v2')
      }
      res.setHeader(
        'Cache-Control',
        (arg0_entry.is_empty_warning || atlas_cache_status !== 'fresh') ? 'no-store, no-cache, must-revalidate' : cache_control_header
      )
      res.setHeader('Vary', 'Accept-Encoding')
      if (arg0_entry.encoding)
        res.setHeader('Content-Encoding', arg0_entry.encoding)
      res.setHeader('Content-Length', arg0_entry.payload.length)
      res.end(arg0_entry.payload)
    }

    if (atlas_cache_status === 'fresh' && atlas_response_lru.has(cache_key)) {
      let cached = atlas_response_lru.get(cache_key)!
      if (!cached.is_empty_warning) {
        atlas_response_lru.delete(cache_key)
        atlas_response_lru.set(cache_key, cached)
        sendCachedEntry(cached)
        return
      }
      atlas_response_lru.delete(cache_key)
    }

    //Synchronous warm fast path bypasses Promises/AbortController when DVSB v2 caches are hot in RAM
    if (wants_binary && enc_mode === 'raw' && !in_flight_atlas_requests.has(cache_key)) {
      let sync_buf = AtlasBordersService.tryGetBordersBinarySync(year, {
        bbox,
        dataset,
        day,
        minZoomAdm0: Number.isFinite(min_zoom_adm0) ? min_zoom_adm0 : undefined,
        minZoomAdm1: Number.isFinite(min_zoom_adm1) ? min_zoom_adm1 : undefined,
        minZoomAdm2: Number.isFinite(min_zoom_adm2) ? min_zoom_adm2 : undefined,
        minZoomAdm3: Number.isFinite(min_zoom_adm3) ? min_zoom_adm3 : undefined,
        month,
        zoom,
      })
      if (sync_buf !== null) {
        let sync_entry: CachedBordersEntry = {
          content_type: 'application/octet-stream',
          is_empty_warning: has_missing_subadmin_levels,
          payload: sync_buf,
        }
        if (atlas_cache_status === 'fresh' && !has_missing_subadmin_levels)
          setAtlasResponseLru(cache_key, sync_entry)
        sendCachedEntry(sync_entry)
        return
      }
    }

    //Coalesce concurrent identical requests via single-flight with refcounted abort
    let flight = in_flight_atlas_requests.get(cache_key)
    if (flight && flight.controller.signal.aborted) {
      in_flight_atlas_requests.delete(cache_key)
      flight = undefined
    }
    if (!flight) {
      let controller = new AbortController()
      let created_flight: InFlightBordersEntry = {
        controller,
        promise: Promise.resolve(null as unknown as CachedBordersEntry),
        subscribers: 0,
      }
      let promise = (async (): Promise<CachedBordersEntry> => {
        try {
          if (wants_binary) {
            let bin_buf = await AtlasBordersService.getBordersBinaryAsync(year, {
              bbox,
              dataset,
              day,
              minZoomAdm0: Number.isFinite(min_zoom_adm0) ? min_zoom_adm0 : undefined,
              minZoomAdm1: Number.isFinite(min_zoom_adm1) ? min_zoom_adm1 : undefined,
              minZoomAdm2: Number.isFinite(min_zoom_adm2) ? min_zoom_adm2 : undefined,
              minZoomAdm3: Number.isFinite(min_zoom_adm3) ? min_zoom_adm3 : undefined,
              month,
              signal: controller.signal,
              zoom,
            })
            let payload_buf = enc_mode === 'br'
              ? await brotli_async(bin_buf, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } })
              : (enc_mode === 'gzip' ? await gzip_async(bin_buf, { level: 1 }) : bin_buf)
            let entry: CachedBordersEntry = {
              content_type: 'application/octet-stream',
              encoding: enc_mode === 'raw' ? undefined : enc_mode,
              is_empty_warning: has_missing_subadmin_levels,
              payload: payload_buf,
            }
            if (atlas_cache_status === 'fresh' && !has_missing_subadmin_levels)
              setAtlasResponseLru(cache_key, entry)
            return entry
          }

          let borders_payload = await AtlasBordersService.getBordersAtYearAsync(year, {
            bbox,
            dataset,
            day,
            minZoomAdm0: Number.isFinite(min_zoom_adm0) ? min_zoom_adm0 : undefined,
            minZoomAdm1: Number.isFinite(min_zoom_adm1) ? min_zoom_adm1 : undefined,
            minZoomAdm2: Number.isFinite(min_zoom_adm2) ? min_zoom_adm2 : undefined,
            minZoomAdm3: Number.isFinite(min_zoom_adm3) ? min_zoom_adm3 : undefined,
            month,
            signal: controller.signal,
            zoom,
          })

          let json_str = JSON.stringify(borders_payload)
          let raw_buf = Buffer.from(json_str, 'utf8')
          let payload_buf = enc_mode === 'br'
            ? await brotli_async(raw_buf, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } })
            : (enc_mode === 'gzip' ? await gzip_async(raw_buf, { level: 1 }) : raw_buf)
          let is_empty_json = isSubadminDatasetId(dataset)
            ? (borders_payload.features.length === 0 || has_missing_subadmin_levels)
            : (borders_payload.features.length === 0 && year >= -3000)
          let entry: CachedBordersEntry = {
            content_type: 'application/json',
            encoding: enc_mode === 'raw' ? undefined : enc_mode,
            is_empty_warning: is_empty_json,
            payload: payload_buf,
          }
          if (!is_empty_json && atlas_cache_status === 'fresh')
            setAtlasResponseLru(cache_key, entry)
          return entry
        } finally {
          if (in_flight_atlas_requests.get(cache_key) === created_flight)
            in_flight_atlas_requests.delete(cache_key)
        }
      })()
      created_flight.promise = promise
      flight = created_flight
      in_flight_atlas_requests.set(cache_key, created_flight)
    }

    flight.subscribers++
    let client_aborted = false
    let onDisconnect = () => {
      if (res.writableEnded || client_aborted)
        return
      client_aborted = true
      flight!.subscribers = Math.max(0, flight!.subscribers - 1)
      if (flight!.subscribers === 0) {
        if (in_flight_atlas_requests.get(cache_key) === flight)
          in_flight_atlas_requests.delete(cache_key)
        flight!.controller.abort()
      }
    }
    req.once('aborted', onDisconnect)
    res.once('close', onDisconnect)

    flight.promise
      .then((arg0_entry) => {
        req.off('aborted', onDisconnect)
        res.off('close', onDisconnect)
        if (!client_aborted)
          sendCachedEntry(arg0_entry)
      })
      .catch((arg0_err: any) => {
        req.off('aborted', onDisconnect)
        res.off('close', onDisconnect)
        if (client_aborted)
          return
        if (arg0_err?.name === 'AbortError') {
          if (!res.writableEnded) {
            res.statusCode = 503
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: 'Request superseded; please retry' }))
          }
          return
        }
        console.error('[ApiMiddleware] Error querying historical borders:', arg0_err)
        if (!res.writableEnded) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: arg0_err?.message || 'Error fetching historical borders' }))
        }
      })
    return
  }

  //Route 17: GET /api/atlas/entity or /api/gis/entity (Detailed temporal keyframe history of an entity)
  if (
    pathname === '/atlas/entity' ||
    pathname === '/api/atlas/entity' ||
    pathname === '/borders/entity' ||
    pathname === '/api/borders/entity' ||
    pathname === '/gis/entity' ||
    pathname === '/api/gis/entity'
  ) {
    let entity_id = (query.id as string) || (query.key as string) || ''
    if (!entity_id) {
      res.statusCode = 400
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Missing entity id parameter' }))
      return
    }

    try {
      if (!/^adm[123]_/.test(entity_id)) {
        AtlasBordersService.ensureDatasetFreshness('dejure_borders')
        AtlasBordersService.ensureDatasetFreshness('defacto_borders')
      }

      let details = AtlasBordersService.getEntityDetails(entity_id)
      if (!details) {
        res.statusCode = 404
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: `Entity not found: ${entity_id}` }))
        return
      }

      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.setHeader(
        'Cache-Control',
        (process.env.NODE_ENV === 'production' && process.env.VITE_PUBLIC_BUILD)
          ? 'public, max-age=3600'
          : 'no-cache, must-revalidate'
      )
      res.end(JSON.stringify(details))
      return
    } catch (arg0_err: any) {
      console.error('[ApiMiddleware] Error querying entity details:', arg0_err)
      res.statusCode = 500
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: arg0_err?.message || 'Error fetching entity details' }))
      return
    }
  }

  //Route 18: GET /api/gis/file (Safely serve static GIS file by layer identifier)
  if (pathname === '/gis/file' || pathname === '/api/gis/file') {
    let layer_id = (query.layer as string) || ''
    let target_layer = layers[layer_id]

    if (!target_layer) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: `Layer not found: ${layer_id}` }))
      return
    }

    let file_path = target_layer.filepath_template
    if (!file_path || !fs.existsSync(file_path)) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: `File not found on disk for layer: ${layer_id}` }))
      return
    }

    try {
      let stats = fs.statSync(file_path)
      let etag = `"${layer_id}-${stats.mtimeMs}"`
      if (req.headers['if-none-match'] === etag) {
        res.statusCode = 304
        res.end()
        return
      }

      res.statusCode = 200
      res.setHeader('Content-Type', file_path.endsWith('.geojson') || file_path.endsWith('.json') || file_path.endsWith('.naissance') ? 'application/json' : 'application/octet-stream')
      res.setHeader('Content-Length', stats.size)
      res.setHeader('ETag', etag)
      res.setHeader('Cache-Control', 'public, max-age=86400')

      let stream = fs.createReadStream(file_path)
      stream.pipe(res)
      return
    } catch (arg0_err: any) {
      console.error('[ApiMiddleware] Error streaming static GIS file:', arg0_err)
      res.statusCode = 500
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Failed to stream static GIS file' }))
      return
    }
  }

  //Return statement
  return
}
