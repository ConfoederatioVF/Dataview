import type { IncomingMessage, ServerResponse } from 'http'
import type { ParsedUrlQuery } from 'querystring'
import { promisify } from 'node:util'
import {
  brotliCompress as brotliCallback,
  constants as zlibConstants,
  createBrotliCompress,
  createGzip,
  gzip as gzipCallback,
} from 'node:zlib'
import { DEFAULT_STADESTER_SCALING_CONFIG, getOptimisationConfig } from '../../../common/optimisation/optimisation.ts'
import { AtlasBordersService, registerAtlasCacheClearer } from '../AtlasBordersService.ts'
import { safePipeFileToResponse, safeSendJsonError } from '../http_stream_utils.ts'
import { getStadesterModernMaxYear, normalizeStadesterCalendarYear } from '../stadester_binary_format.ts'
import { packBinaryCitiesResponse } from '../stadester_binary_queries.ts'
import { getDefaultStadesterDatasetId } from '../stadester_config_loader.ts'
import { StadesterService } from '../stadester_service.ts'
import {
  buildStadesterTimelinePackAsync,
  clearStadesterTimelinePackCache,
} from '../stadester_timeline_pack.ts'

export interface StadesterRouteContext {
  pathname: string
  query: ParsedUrlQuery
  req: IncomingMessage
  res: ServerResponse
}

let MAX_CACHED_SINGLE_ITEM_BYTES = 48*1024*1024
let atlas_cache_gen = 0
let brotliAsync = promisify(brotliCallback)
let gzipAsync = promisify(gzipCallback)
let http_response_cache = new Map<string, Buffer>()
let http_response_cache_bytes = 0
let in_flight_http_buffers = new Map<string, Promise<{ buf: Buffer; is_stream?: boolean }>>()
let in_flight_timeline_packs = new Map<string, Promise<Buffer | null>>()


/**
 * Stores a response Buffer in the byte-bounded and entry-bounded LRU HTTP cache.
 *
 * @param {string} arg0_key
 * @param {Buffer} arg1_buf
 *
 * @returns {void}
 */
function putHttpResponseCache (arg0_key: string, arg1_buf: Buffer): void {
  //Convert from parameters
  let buf = arg1_buf
  let key = arg0_key

  //Guard clauses
  if (buf.byteLength > MAX_CACHED_SINGLE_ITEM_BYTES)
    return

  //Declare local instance variables
  let opt_scaling = getOptimisationConfig().config?.stadester_scaling || DEFAULT_STADESTER_SCALING_CONFIG
  let max_bytes = Math.max(16, opt_scaling.max_response_cache_mb ?? 192)*1024*1024
  let max_entries = Math.max(32, opt_scaling.max_response_cache_entries ?? 400)

  //Function body
  if (http_response_cache.has(key)) {
    let prev = http_response_cache.get(key)!
    http_response_cache_bytes -= prev.byteLength
    http_response_cache.delete(key)
  }

  for (; http_response_cache.size >= max_entries || (http_response_cache_bytes + buf.byteLength) > max_bytes; ) {
    let oldest_key = http_response_cache.keys().next().value
    if (oldest_key === undefined)
      break
    let old_buf = http_response_cache.get(oldest_key)!
    http_response_cache_bytes = Math.max(0, http_response_cache_bytes - old_buf.byteLength)
    http_response_cache.delete(oldest_key)
  }

  http_response_cache.set(key, buf)
  http_response_cache_bytes += buf.byteLength
}


/**
 * Reads an entry from the LRU HTTP cache while refreshing recency.
 *
 * @param {string} arg0_key
 *
 * @returns {Buffer | undefined}
 */
function getHttpResponseCache (arg0_key: string): Buffer | undefined {
  //Convert from parameters
  let key = arg0_key
  let cached = http_response_cache.get(key)

  //Guard clauses
  if (!cached)
    return undefined

  //Function body
  http_response_cache.delete(key)
  http_response_cache.set(key, cached)

  //Return statement
  return cached
}


/**
 * Clears cached HTTP response Buffers, optionally scoped to one dataset stem.
 *
 * @param {string} [arg0_dataset_stem]
 *
 * @returns {void}
 */
export function clearCompressedCitiesCache (arg0_dataset_stem?: string): void {
  //Convert from parameters
  let dataset_stem = (arg0_dataset_stem) ? arg0_dataset_stem : ''

  //Function body
  if (!dataset_stem) {
    http_response_cache.clear()
    http_response_cache_bytes = 0
    clearStadesterTimelinePackCache()
    return
  }

  let clean_stem = dataset_stem.endsWith('.json') ? dataset_stem.slice(0, -5) : dataset_stem
  let prefixes = [
    `${clean_stem}:`,
    `${clean_stem}.json:`,
    `tl:${clean_stem}:`,
    `tl:${clean_stem}.json:`,
    `stream:${clean_stem}:`,
    `stream:${clean_stem}.json:`,
    `tile:${clean_stem}:`,
    `tile:${clean_stem}.json:`,
    `city:${clean_stem}:`,
    `city:${clean_stem}.json:`,
    `largest:${clean_stem}:`,
    `largest:${clean_stem}.json:`,
  ]

  clearStadesterTimelinePackCache()

  for (let [key, val] of http_response_cache) {
    let hit = false
    for (let i = 0; i < prefixes.length; i++) {
      if (key.startsWith(prefixes[i])) {
        hit = true
        break
      }
    }
    if (hit) {
      http_response_cache_bytes -= val.byteLength
      http_response_cache.delete(key)
    }
  }
}

StadesterService.registerBinaryStoreSwapListener((arg0_dataset_stem) => {
  clearCompressedCitiesCache(arg0_dataset_stem)
})
registerAtlasCacheClearer(() => {
  atlas_cache_gen++
  clearCompressedCitiesCache()
})


/**
 * Detects direct loopback requests (localhost / 127.0.0.1 / ::1) with no forwarding proxy so CPU-heavy
 * Brotli/gzip compression is skipped cleanly when network bandwidth is infinite.
 *
 * @param {IncomingMessage} arg0_req
 *
 * @returns {boolean}
 */
function isLoopbackRequest (arg0_req: IncomingMessage): boolean {
  //Convert from parameters
  let req = arg0_req

  //Guard clauses
  if (req.headers['x-forwarded-for'] || req.headers['cf-ray'] || req.headers['force-compression'])
    return false

  //Declare local instance variables
  let addr = req.socket?.remoteAddress || ''

  //Return statement
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1' || addr === ''
}


/**
 * Selects optimal transport encoding (`raw` on localhost loopback, otherwise `br` / `gzip` / `raw`).
 *
 * @param {IncomingMessage} arg0_req
 *
 * @returns {'br' | 'gzip' | 'raw'}
 */
function selectTransportEncoding (arg0_req: IncomingMessage): 'br' | 'gzip' | 'raw' {
  //Convert from parameters
  let req = arg0_req

  //Guard clauses
  if (isLoopbackRequest(req))
    return 'raw'

  //Declare local instance variables
  let accept_encoding = (req.headers['accept-encoding'] as string) || ''

  //Return statement
  if (accept_encoding.includes('br'))
    return 'br'
  if (accept_encoding.includes('gzip'))
    return 'gzip'
  return 'raw'
}


/**
 * Compresses a response Buffer using Brotli (quality 4) or gzip (level 4) for non-loopback transfers.
 *
 * @param {Buffer} arg0_buf
 * @param {'br' | 'gzip' | 'raw'} arg1_encoding
 *
 * @returns {Promise<Buffer>}
 */
async function compressCitiesBuffer (
  arg0_buf: Buffer,
  arg1_encoding: 'br' | 'gzip' | 'raw'
): Promise<Buffer> {
  //Convert from parameters
  let buf = arg0_buf
  let encoding = arg1_encoding

  //Function body
  if (encoding === 'br') {
    return await brotliAsync(buf, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
    })
  }
  if (encoding === 'gzip')
    return await gzipAsync(buf, { level: 4 })

  //Return statement
  return buf
}


/**
 * Sends an already-materialised response Buffer synchronously with optional encoding headers.
 *
 * @param {ServerResponse} arg0_res
 * @param {Buffer} arg1_buf
 * @param {string} arg2_content_type
 * @param {'br' | 'gzip' | 'raw'} arg3_encoding
 * @param {boolean} [arg4_is_stream=false]
 *
 * @returns {void}
 */
function sendBufferSync (
  arg0_res: ServerResponse,
  arg1_buf: Buffer,
  arg2_content_type: string,
  arg3_encoding: 'br' | 'gzip' | 'raw',
  arg4_is_stream: boolean = false
): void {
  //Convert from parameters
  let buf = arg1_buf
  let content_type = arg2_content_type
  let encoding = arg3_encoding
  let is_stream = arg4_is_stream
  let res = arg0_res

  //Guard clauses
  if (res.destroyed || res.writableEnded)
    return

  //Function body
  res.socket?.setNoDelay?.(true)
  res.statusCode = 200
  res.setHeader('Content-Type', content_type)
  if (is_stream)
    res.setHeader('X-Stadwire-Stream', '1')
  if (encoding !== 'raw')
    res.setHeader('Content-Encoding', encoding)
  res.setHeader('Content-Length', buf.byteLength)
  res.end(buf)
}


/**
 * Sends a raw Buffer, compressing asynchronously only when `encoding !== 'raw'` and caching the wire result.
 *
 * @param {ServerResponse} arg0_res
 * @param {string} arg1_cache_key
 * @param {Buffer} arg2_raw_buf
 * @param {string} arg3_content_type
 * @param {'br' | 'gzip' | 'raw'} arg4_encoding
 * @param {boolean} [arg5_should_cache=true]
 * @param {boolean} [arg6_is_stream=false]
 *
 * @returns {void}
 */
function sendRawOrCompressed (
  arg0_res: ServerResponse,
  arg1_cache_key: string,
  arg2_raw_buf: Buffer,
  arg3_content_type: string,
  arg4_encoding: 'br' | 'gzip' | 'raw',
  arg5_should_cache: boolean = true,
  arg6_is_stream: boolean = false
): void {
  //Convert from parameters
  let cache_key = arg1_cache_key
  let content_type = arg3_content_type
  let encoding = arg4_encoding
  let is_stream = arg6_is_stream
  let raw_buf = arg2_raw_buf
  let res = arg0_res
  let should_cache = arg5_should_cache

  //Guard clauses
  if (res.destroyed || res.writableEnded)
    return

  //Function body
  if (encoding === 'raw') {
    if (should_cache)
      putHttpResponseCache(cache_key, raw_buf)
    sendBufferSync(res, raw_buf, content_type, 'raw', is_stream)
    return
  }

  compressCitiesBuffer(raw_buf, encoding).then((arg0_compressed) => {
    if (should_cache)
      putHttpResponseCache(cache_key, arg0_compressed)
    sendBufferSync(res, arg0_compressed, content_type, encoding, is_stream)
  }).catch(() => {
    sendBufferSync(res, raw_buf, content_type, 'raw', is_stream)
  })
}


/**
 * Converts slippy tile indices (z, x, y) into a geographic bounding box [west, south, east, north].
 *
 * @param {number} arg0_z
 * @param {number} arg1_x
 * @param {number} arg2_y
 *
 * @returns {[number, number, number, number]}
 */
function tileToGeoBBox (arg0_z: number, arg1_x: number, arg2_y: number): [number, number, number, number] {
  //Convert from parameters
  let x = arg1_x
  let y = arg2_y
  let z = Math.max(0, Math.min(18, arg0_z))

  //Declare local instance variables
  let n = Math.pow(2, z)
  let tile_lon = function (arg0_tx: number): number {
    return (arg0_tx/n)*360 - 180
  }
  let tile_lat = function (arg0_ty: number): number {
    let rad = Math.atan(Math.sinh(Math.PI*(1 - (2*arg0_ty)/n)))
    return (rad*180)/Math.PI
  }

  //Function body
  let west = Math.max(-180, tile_lon(x) - 0.5)
  let east = Math.min(180, tile_lon(x + 1) + 0.5)
  let north = Math.min(90, tile_lat(y) + 0.5)
  let south = Math.max(-90, tile_lat(y + 1) - 0.5)

  //Return statement
  return [west, south, east, north]
}


/**
 * Handles Stadestér historical cities API endpoints with sync-hot-store fast path, localhost compression bypass,
 * byte-bounded RAM LRU caching, single-flight deduplication, and `STADWIR3` binary streaming.
 *
 * @param {StadesterRouteContext} arg0_context
 *
 * @returns {void}
 */
export function handleStadesterRoute (arg0_context: StadesterRouteContext): void {
  //Convert from parameters
  let context = arg0_context
  let pathname = context.pathname
  let query = context.query
  let req = context.req
  let res = context.res

  //Function body
  req.socket?.setNoDelay?.(true)

  //Route 11b: GET /api/stadester/timeline.bin (Deduplicated multi-year STADTL01 binary pack for zero-stutter timelapse)
  if (pathname === '/stadester/timeline.bin' || pathname === '/api/stadester/timeline.bin') {
    let raw_border_ds = String(query.borderDataset ?? query.border_dataset ?? '')
    let border_dataset = (
      raw_border_ds === 'dejure_borders' ||
      raw_border_ds === 'simplified_borders' ||
      raw_border_ds === 'statistical_borders'
    ) ? 'dejure_borders' : 'defacto_borders'
    let dataset = (query.dataset as string) || getDefaultStadesterDatasetId()
    let modern_max_year = getStadesterModernMaxYear()
    let parsed_start = parseInt(String(query.startYear ?? query.start_year ?? '1950'), 10)
    let start_year = Math.max(-10000, Math.min(modern_max_year, Number.isFinite(parsed_start) ? parsed_start : 1950))
    let parsed_end = parseInt(String(query.endYear ?? query.end_year ?? '2025'), 10)
    let end_year = Math.max(-10000, Math.min(modern_max_year, Number.isFinite(parsed_end) ? parsed_end : 2025))
    let step = Math.max(1, Math.min(200, parseInt(String(query.step ?? '1'), 10) || 1))
    let min_pop = Math.max(0.01, parseFloat(String(query.minPop ?? '0.01')) || 0.01)
    let raw_max = query.maxCities !== undefined ? parseInt(String(query.maxCities), 10) : 4000
    let max_cities = Number.isFinite(raw_max) ? Math.max(0, raw_max) : 4000
    let include_aliases = query.includeAliases === '1' || query.includeAliases === 'true'
    let bbox: [number, number, number, number] | undefined = undefined
    if (query.bbox) {
      let b_parts = String(query.bbox).split(',').map(Number)
      if (b_parts.length === 4 && !b_parts.some(Number.isNaN))
        bbox = [b_parts[0], b_parts[1], b_parts[2], b_parts[3]]
    }
    let encoding = selectTransportEncoding(req)
    void StadesterService.getBinaryDatasetStoreAsync(dataset).then((arg0_load_res) => {
      if (req.destroyed || res.destroyed || res.writableEnded)
        return
      let active_sig = StadesterService.getBinaryStoreSignature(dataset)
      let cache_key = `tl:${dataset}:${active_sig}:${border_dataset}:${start_year}:${end_year}:s${step}:${min_pop}:${max_cities}:${include_aliases ? 1 : 0}:${bbox ? bbox.join(',') : ''}:${encoding}:a${atlas_cache_gen}`
      let etag = `"tl-${dataset}-${active_sig}-a${atlas_cache_gen}-${border_dataset}-${start_year}-${end_year}-s${step}-${min_pop}-${max_cities}-${include_aliases ? 1 : 0}-${bbox ? bbox.join('_') : 'all'}-${encoding}"`

      res.setHeader('Vary', 'Accept-Encoding')
      res.setHeader('ETag', etag)
      res.setHeader('Cache-Control', 'private, no-cache, must-revalidate')
      res.setHeader('CDN-Cache-Control', 'no-store')
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
      res.setHeader('X-Stadester-Cache', arg0_load_res.cache_status)

      if (req.headers['if-none-match'] === etag) {
        res.statusCode = 304
        res.end()
        return
      }

      let cached = getHttpResponseCache(cache_key)
      if (cached) {
        sendBufferSync(res, cached, 'application/octet-stream', encoding, false)
        return
      }

      let tl_flight = in_flight_timeline_packs.get(cache_key)
      if (!tl_flight) {
        tl_flight = buildStadesterTimelinePackAsync({
          bbox,
          borderDataset: border_dataset,
          dataset,
          endYear: end_year,
          includeAliases: include_aliases,
          maxCities: max_cities,
          minPop: min_pop,
          startYear: start_year,
          step,
        }).finally(() => {
          in_flight_timeline_packs.delete(cache_key)
        })
        in_flight_timeline_packs.set(cache_key, tl_flight)
      }

      return tl_flight.then((arg0_buf) => {
        if (req.destroyed || res.destroyed || res.writableEnded)
          return
        if (!arg0_buf) {
          safeSendJsonError(res, 404, { error: 'Binary Stadestér dataset store unavailable' })
          return
        }
        sendRawOrCompressed(res, cache_key, arg0_buf, 'application/octet-stream', encoding, true, false)
      })
    }).catch((arg0_err: any) => {
      safeSendJsonError(res, 500, { error: arg0_err?.message || 'Error building Stadestér timeline pack' })
    })
    return
  }

  //Route 12: GET /api/stadester/lite
  if (pathname === '/stadester/lite' || pathname === '/api/stadester/lite') {
    let dataset = (query.dataset as string) || getDefaultStadesterDatasetId()
    let lite_path: string

    try {
      lite_path = StadesterService.ensureLiteCache(dataset)
    } catch (arg0_err) {
      console.error('[ApiMiddleware] Error generating lite cache:', arg0_err)
      safeSendJsonError(res, 500, { error: 'Failed to generate lightweight cache' })
      return
    }

    safePipeFileToResponse(lite_path, req, res, {
      cache_control: 'public, max-age=86400',
      content_type: 'application/json',
    })
    return
  }

  //Route 13: GET /api/stadester/cities
  if (
    pathname === '/stadester/cities' ||
    pathname === '/stadester/cities.json' ||
    pathname === '/api/stadester/cities' ||
    pathname === '/api/stadester/cities.json'
  ) {
    let bbox_param = query.bbox as string
    let bbox: [number, number, number, number] | undefined = undefined
    if (bbox_param) {
      let parts = bbox_param.split(',').map(Number)
      if (parts.length === 4 && !parts.some(Number.isNaN))
        bbox = [parts[0], parts[1], parts[2], parts[3]]
    }
    let raw_border_ds = String(query.borderDataset ?? query.border_dataset ?? '')
    let border_dataset = (
      raw_border_ds === 'dejure_borders' ||
      raw_border_ds === 'simplified_borders' ||
      raw_border_ds === 'statistical_borders'
    ) ? 'dejure_borders' : 'defacto_borders'
    let dataset = (query.dataset as string) || getDefaultStadesterDatasetId()
    let day = query.day !== undefined ? parseInt(query.day as string, 10) : undefined
    let format = (query.format as string) || 'standard'
    let include_aliases = query.includeAliases === '1' || query.includeAliases === 'true'
    let is_streaming = query.stream === '1' || query.stream === 'true'
    let parsed_max = query.maxCities !== undefined ? parseInt(query.maxCities as string, 10) : 4000
    let max_cities = Number.isNaN(parsed_max) ? 4000 : parsed_max
    let parsed_min_pop = query.minPop !== undefined ? parseFloat(query.minPop as string) : 0.01
    let min_pop = Number.isFinite(parsed_min_pop) ? Math.max(0.01, parsed_min_pop) : 0.01
    let month = query.month !== undefined ? parseInt(query.month as string, 10) : undefined
    let raw_year = parseFloat(query.year as string)
    let use_wire_v2 = query.wireVersion === '2'
    let year = Number.isNaN(raw_year) ? 1950 : raw_year

    let best_encoding = selectTransportEncoding(req)
    let opt_scaling = getOptimisationConfig().config?.stadester_scaling || DEFAULT_STADESTER_SCALING_CONFIG
    let use_v3 = !use_wire_v2 && opt_scaling.enable_wire_v3 !== false
    let stream_threshold = opt_scaling.stream_min_cities_threshold ?? DEFAULT_STADESTER_SCALING_CONFIG.stream_min_cities_threshold
    let use_multi_chunk_stream = format === 'bin' && is_streaming && (max_cities === 0 || max_cities >= stream_threshold)
    let wire_tag = (format === 'bin') ? (use_v3 ? 'v3' : 'v2') : format

    let hot = StadesterService.getHotBinaryStoreSync(dataset)

    let serveWithStore = function (
      arg0_sig: string,
      arg1_cache_status: string,
      arg2_store: any
    ): void {
      let active_sig = arg0_sig
      let active_store = arg2_store
      let base_key = `${dataset}:${border_dataset}:${active_sig}:a${atlas_cache_gen}:${year}:${month ?? 1}:${day ?? 1}:${min_pop}:${max_cities}:${wire_tag}:${include_aliases ? '1' : '0'}:${bbox ? bbox.join(',') : ''}`
      let stream_cache_key = `stream:${base_key}:${best_encoding}`
      let single_cache_key = `${base_key}:${best_encoding}`
      let etag = `"${dataset}-${border_dataset}-${active_sig}-a${atlas_cache_gen}-${year}-${month ?? 1}-${day ?? 1}-${wire_tag}-${min_pop}-${max_cities}-${include_aliases ? '1' : '0'}-${bbox ? bbox.join('_') : 'all'}-${best_encoding}"`

      res.setHeader('Vary', 'Accept-Encoding')
      res.setHeader('ETag', etag)
      res.setHeader('Cache-Control', 'private, no-cache, must-revalidate')
      res.setHeader('CDN-Cache-Control', 'no-store')
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
      res.setHeader('X-Stadester-Cache', arg1_cache_status)

      if (!is_streaming && req.headers['if-none-match'] === etag) {
        res.statusCode = 304
        res.end()
        return
      }

      if (format === 'bin') {
        if (use_multi_chunk_stream) {
          let cached_stream = getHttpResponseCache(stream_cache_key)
          if (cached_stream) {
            sendBufferSync(res, cached_stream, 'application/octet-stream', best_encoding, true)
            return
          }

          let initial_chunk_sz = opt_scaling.stream_initial_chunk_size ?? DEFAULT_STADESTER_SCALING_CONFIG.stream_initial_chunk_size
          let chunk_sz = opt_scaling.stream_chunk_size ?? DEFAULT_STADESTER_SCALING_CONFIG.stream_chunk_size
          let aborted = false
          let compressor: any = null

          let abortStream = () => {
            aborted = true
            if (compressor && !compressor.destroyed) {
              try {
                compressor.unpipe(res)
                compressor.destroy()
              } catch {}
            }
          }

          req.once('aborted', abortStream)
          res.once('close', () => {
            if (!res.writableFinished)
              abortStream()
          })

          res.statusCode = 200
          res.setHeader('Content-Type', 'application/octet-stream')
          res.setHeader('Transfer-Encoding', 'chunked')
          res.setHeader('X-Stadwire-Stream', '1')

          if (best_encoding === 'br') {
            res.setHeader('Content-Encoding', 'br')
            compressor = createBrotliCompress({ params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 3 } })
          } else if (best_encoding === 'gzip') {
            res.setHeader('Content-Encoding', 'gzip')
            compressor = createGzip({ level: 4 })
          }
          if (compressor) {
            compressor.on('error', (arg0_comp_err: unknown) => {
              console.warn('[ApiMiddleware] Stadestér compressor error:', arg0_comp_err)
              abortStream()
              safeSendJsonError(res, 500, { error: 'Compression stream error' })
            })
            compressor.pipe(res)
          }

          let onChunk = function (arg0_wire_buf: Buffer): void {
            if (aborted || res.destroyed || res.writableEnded)
              return
            if (compressor && (compressor.destroyed || compressor.writableEnded))
              return
            let len_hdr = Buffer.allocUnsafe(4)
            len_hdr.writeUInt32LE(arg0_wire_buf.length, 0)
            if (compressor) {
              compressor.write(len_hdr)
              compressor.write(arg0_wire_buf)
              compressor.flush(best_encoding === 'br' ? zlibConstants.BROTLI_OPERATION_FLUSH : zlibConstants.Z_SYNC_FLUSH)
            } else {
              res.write(len_hdr)
              res.write(arg0_wire_buf)
            }
          }

          let query_opts = { bbox, dataset: border_dataset, day, include_other_names: include_aliases, max_cities, min_pop, month }
          let collect_raw_cache = best_encoding === 'raw'
          let stream_promise = use_v3
            ? StadesterService.streamCompactBinaryV3CitiesAtYear(
                dataset,
                year,
                query_opts,
                initial_chunk_sz,
                chunk_sz,
                onChunk,
                () => aborted || res.destroyed || res.writableEnded,
                collect_raw_cache
              )
            : StadesterService.streamCompactBinaryCitiesAtYear(
                dataset,
                year,
                query_opts,
                initial_chunk_sz,
                chunk_sz,
                onChunk,
                () => aborted || res.destroyed || res.writableEnded
              ).then(() => ({ framed_buf: null }))

          stream_promise.then((arg0_stream_res) => {
            if (aborted || res.destroyed) {
              abortStream()
              return
            }
            if (arg0_stream_res?.framed_buf && best_encoding === 'raw')
              putHttpResponseCache(stream_cache_key, arg0_stream_res.framed_buf)
            if (compressor) {
              if (!compressor.destroyed && !compressor.writableEnded)
                compressor.end()
            } else if (!res.destroyed && !res.writableEnded) {
              res.end()
            }
          }).catch((arg0_err) => {
            console.error('[ApiMiddleware] Binary stream error:', arg0_err)
            abortStream()
            safeSendJsonError(res, 500, { error: 'Binary stream error' })
          })
          return
        }

        let cached_single = getHttpResponseCache(single_cache_key)
        if (cached_single) {
          sendBufferSync(res, cached_single, 'application/octet-stream', best_encoding, false)
          return
        }

        let query_opts = { bbox, dataset: border_dataset, day, include_other_names: include_aliases, max_cities, min_pop, month }
        if (active_store && active_store.count > 0 && use_v3) {
          let bin_buf = StadesterService.queryStadwir3Sync(active_store, dataset, year, query_opts)
          sendRawOrCompressed(
            res,
            single_cache_key,
            bin_buf,
            'application/octet-stream',
            best_encoding,
            true,
            false
          )
          return
        }

        let flight = in_flight_http_buffers.get(single_cache_key)
        if (!flight) {
          flight = (async () => {
            let raw_buf = use_v3
              ? await StadesterService.queryStadwir3AtYear(dataset, year, query_opts)
              : packBinaryCitiesResponse(StadesterService.getCompactCitiesAtYear(dataset, year, query_opts))
            let encoded = best_encoding === 'raw' ? raw_buf : await compressCitiesBuffer(raw_buf, best_encoding)
            putHttpResponseCache(single_cache_key, encoded)
            return { buf: encoded }
          })().finally(() => {
            in_flight_http_buffers.delete(single_cache_key)
          })
          in_flight_http_buffers.set(single_cache_key, flight)
        }
        flight.then((arg0_res) => {
          sendBufferSync(res, arg0_res.buf, 'application/octet-stream', best_encoding, false)
        }).catch((arg0_err) => {
          console.error('[ApiMiddleware] Binary single query error:', arg0_err)
          if (!res.destroyed && !res.writableEnded) {
            res.statusCode = 500
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify({ error: arg0_err?.message || 'Error encoding cities' }))
          }
        })
        return
      }

      if (format === 'compact') {
        let cached_compact = getHttpResponseCache(single_cache_key)
        if (cached_compact) {
          sendBufferSync(res, cached_compact, 'application/json', best_encoding, false)
          return
        }

        let compact_payload = StadesterService.getCompactCitiesAtYear(dataset, year, {
          bbox,
          dataset: border_dataset,
          day,
          include_other_names: include_aliases,
          max_cities,
          min_pop,
          month,
        })
        let raw_buf = Buffer.from(JSON.stringify(compact_payload), 'utf-8')
        sendRawOrCompressed(
          res,
          single_cache_key,
          raw_buf,
          'application/json',
          best_encoding,
          true,
          false
        )
        return
      }

      let cities = StadesterService.getCitiesAtYear(dataset, year, {
        bbox,
        dataset: border_dataset,
        day,
        include_other_names: include_aliases,
        max_cities,
        min_pop,
        month,
      })

      if (is_streaming) {
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json')
        res.setHeader('Transfer-Encoding', 'chunked')
        res.write('[\n')
        for (let i = 0; i < cities.length; i++) {
          if (res.destroyed || res.writableEnded)
            return
          let is_last = i === cities.length - 1
          res.write(JSON.stringify(cities[i]) + (is_last ? '\n' : ',\n'))
        }
        if (!res.destroyed && !res.writableEnded) {
          res.write(']')
          res.end()
        }
        return
      }

      let raw_json = Buffer.from(JSON.stringify({ cities, count: cities.length, dataset, year }), 'utf-8')
      sendRawOrCompressed(res, single_cache_key, raw_json, 'application/json', best_encoding, false, false)
    }

    if (hot) {
      try {
        serveWithStore(hot.sig, hot.cache_status, hot.store)
      } catch (arg0_err: any) {
        console.error('[ApiMiddleware] Error querying stadester cities:', arg0_err)
        safeSendJsonError(res, 500, { error: arg0_err?.message || 'Error fetching cities' })
      }
      return
    }

    StadesterService.getBinaryDatasetStoreAsync(dataset).then((arg0_load_res) => {
      if (res.destroyed || res.writableEnded)
        return
      serveWithStore(
        StadesterService.getBinaryStoreSignature(dataset),
        arg0_load_res.cache_status,
        arg0_load_res.store
      )
    }).catch((arg0_err: any) => {
      console.error('[ApiMiddleware] Error querying stadester cities:', arg0_err)
      safeSendJsonError(res, 500, { error: arg0_err?.message || 'Error fetching cities' })
    })
    return
  }

  //Route 13b: GET /api/stadester/tile
  if (pathname === '/stadester/tile' || pathname === '/api/stadester/tile') {
    let dataset = (query.dataset as string) || getDefaultStadesterDatasetId()
    let day = query.day !== undefined ? parseInt(query.day as string, 10) : undefined
    let format = (query.format as string) || 'bin'
    let parsed_tile_max = query.maxCities !== undefined ? parseInt(query.maxCities as string, 10) : 2500
    let max_cities = Number.isFinite(parsed_tile_max) ? parsed_tile_max : 2500
    let parsed_tile_min_pop = query.minPop !== undefined ? parseFloat(query.minPop as string) : 0.01
    let min_pop = Number.isFinite(parsed_tile_min_pop) ? Math.max(0.01, parsed_tile_min_pop) : 0.01
    let month = query.month !== undefined ? parseInt(query.month as string, 10) : undefined
    let raw_year = parseFloat(query.year as string)
    let tile_x = parseInt(query.x as string, 10)
    let tile_y = parseInt(query.y as string, 10)
    let tile_z = parseInt(query.z as string, 10)
    let year = Number.isNaN(raw_year) ? 1950 : raw_year
    let bbox: [number, number, number, number] | undefined = undefined

    if (query.bbox) {
      let parts = String(query.bbox).split(',').map(Number)
      if (parts.length === 4 && !parts.some(Number.isNaN))
        bbox = [parts[0], parts[1], parts[2], parts[3]]
    } else if (!Number.isNaN(tile_z) && !Number.isNaN(tile_x) && !Number.isNaN(tile_y)) {
      bbox = tileToGeoBBox(tile_z, tile_x, tile_y)
    }

    let best_encoding = selectTransportEncoding(req)
    let opt_scaling = getOptimisationConfig().config?.stadester_scaling || DEFAULT_STADESTER_SCALING_CONFIG
    let use_v3 = query.wireVersion !== '2' && opt_scaling.enable_wire_v3 !== false
    let hot = StadesterService.getHotBinaryStoreSync(dataset)

    let serveTileWithStore = function (
      arg0_sig: string,
      arg1_cache_status: string,
      arg2_store: any
    ): void {
      let active_sig = arg0_sig
      let active_store = arg2_store
      let tile_fmt_tag = format === 'bin' ? (use_v3 ? 'v3' : 'v2') : format
      let tile_cache_key = `tile:${dataset}:${active_sig}:a${atlas_cache_gen}:${year}:${month ?? 1}:${day ?? 1}:${min_pop}:${max_cities}:${tile_fmt_tag}:${bbox ? bbox.join(',') : ''}:${best_encoding}`
      let etag = `"tile-${dataset}-${active_sig}-a${atlas_cache_gen}-${year}-${month ?? 1}-${day ?? 1}-${tile_fmt_tag}-${min_pop}-${max_cities}-${bbox ? bbox.join('_') : 'all'}-${best_encoding}"`
      let content_type = format === 'bin' ? 'application/octet-stream' : 'application/json'

      res.setHeader('Vary', 'Accept-Encoding')
      res.setHeader('ETag', etag)
      res.setHeader('Cache-Control', 'private, no-cache, must-revalidate')
      res.setHeader('CDN-Cache-Control', 'no-store')
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
      res.setHeader('X-Stadester-Cache', arg1_cache_status)

      if (req.headers['if-none-match'] === etag) {
        res.statusCode = 304
        res.end()
        return
      }

      let cached_tile = getHttpResponseCache(tile_cache_key)
      if (cached_tile) {
        sendBufferSync(res, cached_tile, content_type, best_encoding, false)
        return
      }

      let tile_opts = { bbox, day, max_cities, min_pop, month, preserve_capitals: true }
      let raw_buf: Buffer
      if (format === 'bin') {
        if (active_store && active_store.count > 0 && use_v3) {
          raw_buf = StadesterService.queryStadwir3Sync(active_store, dataset, year, tile_opts)
        } else {
          let compact_payload = StadesterService.getCompactCitiesAtYear(dataset, year, tile_opts)
          raw_buf = packBinaryCitiesResponse(compact_payload)
        }
      } else {
        raw_buf = Buffer.from(JSON.stringify(StadesterService.getCompactCitiesAtYear(dataset, year, tile_opts)), 'utf-8')
      }

      sendRawOrCompressed(
        res,
        tile_cache_key,
        raw_buf,
        content_type,
        best_encoding,
        true,
        false
      )
    }

    if (hot) {
      try {
        serveTileWithStore(hot.sig, hot.cache_status, hot.store)
      } catch (arg0_err: any) {
        console.error('[ApiMiddleware] Error querying stadester tile:', arg0_err)
        safeSendJsonError(res, 500, { error: arg0_err?.message || 'Error fetching city tile' })
      }
      return
    }

    StadesterService.getBinaryDatasetStoreAsync(dataset).then((arg0_load_res) => {
      if (res.destroyed || res.writableEnded)
        return
      serveTileWithStore(
        StadesterService.getBinaryStoreSignature(dataset),
        arg0_load_res.cache_status,
        arg0_load_res.store
      )
    }).catch((arg0_err: any) => {
      console.error('[ApiMiddleware] Error querying stadester tile:', arg0_err)
      safeSendJsonError(res, 500, { error: arg0_err?.message || 'Error fetching city tile' })
    })
    return
  }

  //Route 14: GET /api/stadester/city (Full historical details for one city)
  if (pathname === '/stadester/city' || pathname === '/api/stadester/city') {
    let city_key = (query.key as string) || ''
    let city_name = (query.name as string) || ''
    let country = (query.country as string) || ''
    let dataset = (query.dataset as string) || getDefaultStadesterDatasetId()
    let day = query.day !== undefined ? parseInt(query.day as string, 10) : undefined
    let lat = query.lat !== undefined ? parseFloat(query.lat as string) : undefined
    let lon = query.lon !== undefined ? parseFloat(query.lon as string) : undefined
    let month = query.month !== undefined ? parseInt(query.month as string, 10) : undefined
    let state_id = query.state_id !== undefined
      ? (typeof query.state_id === 'string' && !isNaN(Number(query.state_id)) ? Number(query.state_id) : query.state_id as string)
      : undefined
    let year = (query.year !== undefined && !isNaN(Number(query.year))) ? parseFloat(query.year as string) : (query.year ? (query.year as string) : 1950)
    let coords: [number, number] | undefined = (lat !== undefined && !isNaN(lat) && lon !== undefined && !isNaN(lon)) ? [lat, lon] : undefined

    if (!coords && city_name && !city_key) {
      let resolved_coords = AtlasBordersService.findCityCoordsByName(city_name, country)
      if (resolved_coords?.coords)
        coords = [resolved_coords.coords[1], resolved_coords.coords[0]]
    }

    if (!city_key && !city_name && !coords) {
      res.statusCode = 400
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Missing city key, name, or coords parameter' }))
      return
    }

    let hot = StadesterService.getHotBinaryStoreSync(dataset)

    let serveCityDetail = function (arg0_sig: string, arg1_cache_status: string): void {
      res.setHeader('X-Stadester-Cache', arg1_cache_status)
      res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate')
      res.setHeader('CDN-Cache-Control', 'no-store')
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
      res.setHeader('Pragma', 'no-cache')
      res.setHeader('Expires', '0')

      let detail_cache_key = `city:${dataset}:${arg0_sig}:a${atlas_cache_gen}:${city_key}:${city_name}:${country}:${state_id ?? ''}:${year}:${month ?? ''}:${day ?? ''}:${coords ? coords.join(',') : ''}`
      let cached_detail = getHttpResponseCache(detail_cache_key)
      if (cached_detail) {
        sendBufferSync(res, cached_detail, 'application/json', 'raw', false)
        return
      }

      let city_options = { coords, country, name: city_name, state_id }
      let city = city_key ? StadesterService.getCityByKey(dataset, city_key, year, month, day, city_options) : null
      if (!city && city_name)
        city = StadesterService.getCityByKey(dataset, city_name, year, month, day, city_options)
      if (!city && coords)
        city = StadesterService.getCityByKey(dataset, '', year, month, day, city_options)

      if (!city) {
        res.statusCode = 404
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: `City not found: ${city_key || city_name || (coords ? coords.join(',') : '')}` }))
        return
      }

      let out_buf = Buffer.from(JSON.stringify(city), 'utf-8')
      putHttpResponseCache(detail_cache_key, out_buf)
      sendBufferSync(res, out_buf, 'application/json', 'raw', false)
    }

    if (hot) {
      try {
        serveCityDetail(hot.sig, hot.cache_status)
      } catch (arg0_err: any) {
        console.error('[ApiMiddleware] Error retrieving city details:', arg0_err)
        safeSendJsonError(res, 500, { error: arg0_err?.message || 'Error fetching city details' })
      }
      return
    }

    StadesterService.getBinaryDatasetStoreAsync(dataset).then((arg0_load_res) => {
      if (res.destroyed || res.writableEnded)
        return
      serveCityDetail(StadesterService.getBinaryStoreSignature(dataset), arg0_load_res.cache_status)
    }).catch((arg0_err: any) => {
      console.error('[ApiMiddleware] Error retrieving city details:', arg0_err)
      safeSendJsonError(res, 500, { error: arg0_err?.message || 'Error fetching city details' })
    })
    return
  }

  //Route 15: GET /api/stadester/largest
  if (pathname === '/stadester/largest' || pathname === '/api/stadester/largest') {
    let dataset = (query.dataset as string) || getDefaultStadesterDatasetId()
    let day = query.day !== undefined ? parseInt(query.day as string, 10) : undefined
    let parsed_limit = query.limit !== undefined ? parseInt(query.limit as string, 10) : 20
    let limit = Math.max(1, Math.min(200, Number.isFinite(parsed_limit) ? parsed_limit : 20))
    let month = query.month !== undefined ? parseInt(query.month as string, 10) : undefined
    let raw_year = parseFloat(query.year as string)
    let year = normalizeStadesterCalendarYear(raw_year, 1950)
    let safe_day = (day !== undefined && Number.isFinite(day)) ? day : undefined
    let safe_month = (month !== undefined && Number.isFinite(month)) ? month : undefined
    let hot = StadesterService.getHotBinaryStoreSync(dataset)

    let serveLargest = function (arg0_sig: string, arg1_cache_status: string): void {
      res.setHeader('Cache-Control', 'private, no-cache, must-revalidate')
      res.setHeader('CDN-Cache-Control', 'no-store')
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store')
      res.setHeader('X-Stadester-Cache', arg1_cache_status)
      let largest_cache_key = `largest:${dataset}:${arg0_sig}:a${atlas_cache_gen}:${year}:${safe_month ?? 1}:${safe_day ?? 1}:${limit}`
      let cached_largest = getHttpResponseCache(largest_cache_key)
      if (cached_largest) {
        sendBufferSync(res, cached_largest, 'application/json', 'raw', false)
        return
      }

      let largest = StadesterService.getLargestCitiesAtYear(dataset, year, limit, {
        day: safe_day,
        month: safe_month,
      })
      let out_buf = Buffer.from(JSON.stringify({ cities: largest, dataset, limit, year }), 'utf-8')
      putHttpResponseCache(largest_cache_key, out_buf)
      sendBufferSync(res, out_buf, 'application/json', 'raw', false)
    }

    if (hot) {
      try {
        serveLargest(hot.sig, hot.cache_status)
      } catch (arg0_err: any) {
        console.error('[ApiMiddleware] Error fetching largest cities:', arg0_err)
        safeSendJsonError(res, 500, { error: arg0_err?.message || 'Error fetching largest cities' })
      }
      return
    }

    StadesterService.getBinaryDatasetStoreAsync(dataset).then((arg0_load_res) => {
      if (res.destroyed || res.writableEnded)
        return
      serveLargest(StadesterService.getBinaryStoreSignature(dataset), arg0_load_res.cache_status)
    }).catch((arg0_err: any) => {
      console.error('[ApiMiddleware] Error fetching largest cities:', arg0_err)
      safeSendJsonError(res, 500, { error: arg0_err?.message || 'Error fetching largest cities' })
    })
    return
  }

  //Fallback: never leave unmatched /api/stadester/* requests hanging open
  safeSendJsonError(res, 404, { error: `Unknown Stadestér route: ${pathname}` })
}
