import fs from 'fs'
import type { IncomingMessage, ServerResponse } from 'http'
import {
  appendRasterPackEntryAsync,
  ensureRasterPackLoaded,
  lookupRasterPackEntry,
  readRasterPackBufferAsync,
  sampleRasterPackPixelAsync,
  streamRasterPackEntryToResponseAsync,
  touchRasterPackEntryMtimeAsync,
  type RasterPackEntry,
} from './raster_pack_store.ts'
import { verifyGenuineFileChangeAsync } from './raster_source_fingerprint.ts'
import {
  enqueueCompileJob,
  promoteQueuedCompileJob,
  raceWithAbort,
  runWorkerPyramidTaskAsync,
  type CompiledPyramidBuffers,
} from './raster_pyramid_pool.ts'
import {
  getRasterStreamingConfig,
  type RasterWireLookupOptions,
} from './raster_pyramid_service.ts'
import type { PyramidCompileTask } from './raster_pyramid_worker.ts'
import { sampleDvrsV2WirePixel } from './raster_v2_codec.ts'

interface V2RamEntry {
  buffer: Buffer
  bytes: number
  codec: number
  etag: string
  mask_mtime_ms: number
  mask_sha1?: string
  mask_size?: number
  source_mtime_ms: number
  source_sha1?: string
  source_size?: number
}

interface MtimeCacheItem {
  checked_at_ms: number
  mtime_ms: number
}

interface InFlightV2Compile {
  abort_controller: AbortController
  promise: Promise<CompiledPyramidBuffers | null>
  waiters: number
}

let in_flight_v2_compiles = new Map<string, InFlightV2Compile>()
let v2_mtime_cache = new Map<string, MtimeCacheItem>()
let v2_ram_bytes = 0
let v2_ram_lru = new Map<string, V2RamEntry>()

/**
 * Builds the deterministic pack cache key for a full-resolution DVRS v2 raster request.
 *
 * @param {RasterWireLookupOptions} arg0_opts
 * @param {number} arg1_stripe_count
 *
 * @returns {string}
 */
export function buildRasterV2CacheKey (
  arg0_opts: RasterWireLookupOptions,
  arg1_stripe_count: number
): string {
  //Convert from parameters
  let opts = arg0_opts
  let stripe_count = arg1_stripe_count

  //Declare local instance variables
  let mask_thr_str = opts.mask_threshold !== undefined ? String(opts.mask_threshold) : 'none'
  let thr_str = opts.min_threshold !== undefined ? String(opts.min_threshold) : 'none'

  //Return statement
  return [
    'v2',
    opts.layer_id,
    opts.selector_sig || 'default',
    opts.year,
    opts.encoding,
    opts.can_be_uninhabited ? 'u1' : 'u0',
    opts.is_pop_layer ? 'p1' : 'p0',
    opts.is_categorical ? 'c1' : 'c0',
    opts.is_land_surface ? 'ls1' : 'ls0',
    `t${thr_str}`,
    `mt${mask_thr_str}`,
    opts.pixel_offset_key || 'po0',
    `s${stripe_count}`,
    opts.file_path,
  ].join('|')
}


/**
 * Clears all in-RAM DVRS v2 frame caches and mtime revalidation caches.
 *
 * @returns {void}
 */
export function clearRasterV2RamCache (): void {
  //Function body
  v2_mtime_cache.clear()
  v2_ram_bytes = 0
  v2_ram_lru.clear()
}


/**
 * Compiles a source GeoPNG off-thread into a 16-stripe 0-ULP DVRS v2 buffer and persists it to the contiguous pack.
 *
 * @param {RasterWireLookupOptions} arg0_opts
 * @param {'high' | 'low'} [arg1_priority='high']
 *
 * @returns {Promise<{ buffer: Buffer; codec: number; etag: string; mask_mtime_ms: number; source_mtime_ms: number } | null>}
 */
export async function compileRasterV2ToPackAsync (
  arg0_opts: RasterWireLookupOptions,
  arg1_priority?: 'high' | 'low'
): Promise<{
  buffer: Buffer
  codec: number
  etag: string
  mask_mtime_ms: number
  mask_sha1?: string
  mask_size?: number
  source_mtime_ms: number
  source_sha1?: string
  source_size?: number
} | null> {
  //Convert from parameters
  let opts = arg0_opts
  let priority: 'high' | 'low' = arg1_priority || 'high'

  //Declare local instance variables
  let cfg = getRasterStreamingConfig()
  let cache_key = buildRasterV2CacheKey(opts, cfg.stripe_count)
  let compiled = await compileV2SingleFlightAsync(opts, cache_key, cfg.stripe_count, priority)

  //Guard clauses
  if (!compiled || !compiled.full_v2_wire)
    return null

  //Function body
  let buf = compiled.full_v2_wire
  let codec = compiled.codec ?? buf.readUInt32LE(12)
  let etag = `"dvrs2-${Math.round(compiled.source_mtime_ms)}-${Math.round(compiled.mask_mtime_ms)}-${buf.length}"`

  if (cfg.enable_pack_archive) {
    await appendRasterPackEntryAsync(cache_key, buf, {
      codec,
      etag,
      mask_mtime_ms: compiled.mask_mtime_ms,
      mask_sha1: compiled.mask_sha1,
      mask_size: compiled.mask_size,
      source_mtime_ms: compiled.source_mtime_ms,
      source_sha1: compiled.source_sha1,
      source_size: compiled.source_size,
    }).catch((arg0_err) => {
      console.warn('[RasterV2Service] Pack append warning:', arg0_err)
    })
  }

  //Return statement
  return {
    buffer: buf,
    codec,
    etag,
    mask_mtime_ms: compiled.mask_mtime_ms,
    mask_sha1: compiled.mask_sha1,
    mask_size: compiled.mask_size,
    source_mtime_ms: compiled.source_mtime_ms,
    source_sha1: compiled.source_sha1,
    source_size: compiled.source_size,
  }
}


/**
 * Single-flight worker compilation for a DVRS v2 striped full-4K frame with waiter-counted abort and priority promotion.
 *
 * @param {RasterWireLookupOptions} arg0_opts
 * @param {string} arg1_cache_key
 * @param {number} arg2_stripe_count
 * @param {'high' | 'low'} arg3_priority
 *
 * @returns {Promise<CompiledPyramidBuffers | null>}
 */
function compileV2SingleFlightAsync (
  arg0_opts: RasterWireLookupOptions,
  arg1_cache_key: string,
  arg2_stripe_count: number,
  arg3_priority: 'high' | 'low'
): Promise<CompiledPyramidBuffers | null> {
  //Convert from parameters
  let cache_key = arg1_cache_key
  let opts = arg0_opts
  let priority = arg3_priority
  let stripe_count = arg2_stripe_count

  //Declare local instance variables
  let caller_signal = opts.signal
  let entry = in_flight_v2_compiles.get(cache_key)
  let max_workers = getRasterStreamingConfig().compile_concurrency

  //Guard clauses
  if (caller_signal?.aborted)
    return Promise.resolve(null)

  //Function body
  if (entry) {
    if (priority === 'high')
      promoteQueuedCompileJob(entry.abort_controller.signal)
  } else {
    let job_abort = new AbortController()
    let promise = enqueueCompileJob(priority, max_workers, job_abort.signal, async () => {
      if (job_abort.signal.aborted)
        return null
      let task: PyramidCompileTask = {
        can_be_uninhabited: opts.can_be_uninhabited,
        covariate_path: opts.covariate_path,
        covariate_y_offset: opts.covariate_y_offset,
        disk_path: '',
        encoding: opts.encoding,
        file_path: opts.file_path,
        is_categorical: opts.is_categorical,
        is_land_surface: opts.is_land_surface,
        is_pop_layer: opts.is_pop_layer,
        lod0_h: 120,
        lod0_w: 240,
        mask_path: opts.mask_path,
        mask_threshold: opts.mask_threshold,
        min_threshold: opts.min_threshold,
        pixel_offset_y: opts.pixel_offset_y,
        stripe_count,
        v2_only: true,
      }
      let res = await runWorkerPyramidTaskAsync(task, max_workers)
      if (!res.ok || !res.full_v2_wire) {
        if (res.error)
          console.error(`[RasterV2Service] Worker compile failed for ${opts.layer_id}:${opts.year}:`, res.error)
        return null
      }
      let v2_buf = Buffer.from(
        res.full_v2_wire.buffer,
        res.full_v2_wire.byteOffset,
        res.full_v2_wire.byteLength
      )
      return {
        codec: res.codec,
        full_v2_wire: v2_buf,
        full_wire: v2_buf,
        lod0_wire: Buffer.alloc(0),
        mask_mtime_ms: res.mask_mtime_ms,
        mask_sha1: res.mask_sha1,
        mask_size: res.mask_size,
        source_mtime_ms: res.source_mtime_ms,
        source_sha1: res.source_sha1,
        source_size: res.source_size,
      }
    }).finally(() => {
      if (in_flight_v2_compiles.get(cache_key)?.promise === promise)
        in_flight_v2_compiles.delete(cache_key)
    })

    entry = {
      abort_controller: job_abort,
      promise,
      waiters: 0,
    }
    in_flight_v2_compiles.set(cache_key, entry)
  }

  let active_entry = entry
  active_entry.waiters++
  let released = false
  let releaseWaiter = (arg0_aborted: boolean) => {
    if (released)
      return
    released = true
    active_entry.waiters = Math.max(0, active_entry.waiters - 1)
    if (arg0_aborted && active_entry.waiters === 0)
      active_entry.abort_controller.abort()
  }

  if (caller_signal) {
    let on_abort = () => releaseWaiter(true)
    caller_signal.addEventListener('abort', on_abort, { once: true })
    active_entry.promise.finally(() => {
      caller_signal.removeEventListener('abort', on_abort)
      releaseWaiter(false)
    })
  } else {
    active_entry.promise.finally(() => releaseWaiter(false))
  }

  //Return statement
  return active_entry.promise
}


/**
 * Inserts a DVRS v2 frame into the bounded server RAM LRU.
 *
 * @param {string} arg0_cache_key
 * @param {V2RamEntry} arg1_entry
 *
 * @returns {void}
 */
function insertV2RamLru (arg0_cache_key: string, arg1_entry: V2RamEntry): void {
  //Convert from parameters
  let cache_key = arg0_cache_key
  let entry = arg1_entry

  //Declare local instance variables
  let cfg = getRasterStreamingConfig()
  let max_bytes = cfg.max_full_ram_mb*1024*1024

  //Guard clauses
  if (max_bytes <= 0 || entry.bytes > max_bytes)
    return

  //Function body
  if (v2_ram_lru.has(cache_key)) {
    let prev = v2_ram_lru.get(cache_key)!
    v2_ram_bytes = Math.max(0, v2_ram_bytes - prev.bytes)
    v2_ram_lru.delete(cache_key)
  }

  for (; v2_ram_bytes + entry.bytes > max_bytes && v2_ram_lru.size > 0; ) {
    let oldest = v2_ram_lru.keys().next().value
    if (oldest === undefined)
      break
    let evicted = v2_ram_lru.get(oldest)!
    v2_ram_lru.delete(oldest)
    v2_ram_bytes = Math.max(0, v2_ram_bytes - evicted.bytes)
  }

  v2_ram_lru.set(cache_key, entry)
  v2_ram_bytes += entry.bytes
}


/**
 * Probes a file mtime asynchronously with a TTL cache for background freshness revalidation.
 *
 * @param {string | undefined} arg0_file_path
 * @param {number} arg1_ttl_ms
 *
 * @returns {Promise<number>}
 */
async function probeMtimeAsync (arg0_file_path: string | undefined, arg1_ttl_ms: number): Promise<number> {
  //Convert from parameters
  let file_path = arg0_file_path
  let ttl_ms = arg1_ttl_ms

  //Guard clauses
  if (!file_path)
    return 0

  //Declare local instance variables
  let cached = v2_mtime_cache.get(file_path)
  let now_ms = Date.now()

  if (cached && (now_ms - cached.checked_at_ms) < ttl_ms)
    return cached.mtime_ms

  //Function body
  try {
    let st = await fs.promises.stat(file_path)
    let mtime_ms = st.mtimeMs
    if (v2_mtime_cache.size > 4000) {
      let oldest = v2_mtime_cache.keys().next().value
      if (oldest !== undefined)
        v2_mtime_cache.delete(oldest)
    }
    v2_mtime_cache.set(file_path, { checked_at_ms: now_ms, mtime_ms })
    return mtime_ms
  } catch {
    return 0
  }
}


/**
 * Samples an exact full-resolution pixel at (lng, lat) using RAM LRU or single-stripe pack disk read.
 *
 * @param {RasterWireLookupOptions} arg0_opts
 * @param {number} arg1_lng
 * @param {number} arg2_lat
 *
 * @returns {Promise<{ pixel_x: number; pixel_y: number; value: number | null } | null>}
 */
export async function sampleRasterV2ExactPixelAsync (
  arg0_opts: RasterWireLookupOptions,
  arg1_lng: number,
  arg2_lat: number
): Promise<{ pixel_x: number; pixel_y: number; value: number | null } | null> {
  //Convert from parameters
  let lat = arg2_lat
  let lng = arg1_lng
  let opts = arg0_opts

  //Declare local instance variables
  let cfg = getRasterStreamingConfig()
  let cache_key = buildRasterV2CacheKey(opts, cfg.stripe_count)
  let ram_hit = v2_ram_lru.get(cache_key)

  //Function body
  if (ram_hit) {
    scheduleBackgroundFreshnessCheck(opts, cache_key, ram_hit)
    let w = ram_hit.buffer.readUInt32LE(16)
    let h = ram_hit.buffer.readUInt32LE(20)
    let px = Math.max(0, Math.min(w - 1, Math.floor(((lng + 180)/360)*w)))
    let py = Math.max(0, Math.min(h - 1, Math.floor(((90 - lat)/180)*h)))
    let val = sampleDvrsV2WirePixel(ram_hit.buffer, px, py)
    return { pixel_x: px, pixel_y: py, value: val }
  }

  let pack_entry = cfg.enable_pack_archive ? lookupRasterPackEntry(cache_key) : null
  if (pack_entry) {
    scheduleBackgroundFreshnessCheck(opts, cache_key, pack_entry)
    let px_default = Math.max(0, Math.min(4319, Math.floor(((lng + 180)/360)*4320)))
    let py_default = Math.max(0, Math.min(2159, Math.floor(((90 - lat)/180)*2160)))
    let sampled = await sampleRasterPackPixelAsync(pack_entry, px_default, py_default)
    if (sampled && sampled.width === 4320 && sampled.height === 2160)
      return { pixel_x: px_default, pixel_y: py_default, value: sampled.value }
    let full_buf = await readRasterPackBufferAsync(pack_entry)
    if (full_buf) {
      let w = full_buf.readUInt32LE(16)
      let h = full_buf.readUInt32LE(20)
      let px = Math.max(0, Math.min(w - 1, Math.floor(((lng + 180)/360)*w)))
      let py = Math.max(0, Math.min(h - 1, Math.floor(((90 - lat)/180)*h)))
      let val = sampleDvrsV2WirePixel(full_buf, px, py)
      return { pixel_x: px, pixel_y: py, value: val }
    }
  }

  let compiled = await compileRasterV2ToPackAsync(opts, 'high')
  if (!compiled)
    return null

  let w = compiled.buffer.readUInt32LE(16)
  let h = compiled.buffer.readUInt32LE(20)
  let px = Math.max(0, Math.min(w - 1, Math.floor(((lng + 180)/360)*w)))
  let py = Math.max(0, Math.min(h - 1, Math.floor(((90 - lat)/180)*h)))
  let val = sampleDvrsV2WirePixel(compiled.buffer, px, py)

  //Return statement
  return { pixel_x: px, pixel_y: py, value: val }
}


/**
 * Synchronous in-memory staleness check against cached mtime probes and active background compiles.
 * Zero disk syscalls; used under Option B (stale-while-revalidate) to downgrade transitional stale HTTP responses to `no-store`.
 *
 * @param {RasterWireLookupOptions} arg0_opts
 * @param {string} arg1_cache_key
 * @param {number} arg2_stored_src_mtime
 * @param {number} arg3_stored_mask_mtime
 *
 * @returns {boolean}
 */
function isKnownStaleV2Entry (
  arg0_opts: RasterWireLookupOptions,
  arg1_cache_key: string,
  arg2_stored_src_mtime: number,
  arg3_stored_mask_mtime: number
): boolean {
  //Convert from parameters
  let cache_key = arg1_cache_key
  let opts = arg0_opts
  let stored_mask_mtime = arg3_stored_mask_mtime
  let stored_src_mtime = arg2_stored_src_mtime

  //Guard clauses
  if (in_flight_v2_compiles.has(cache_key))
    return true

  //Declare local instance variables
  let mask_needed = Boolean(!opts.can_be_uninhabited && !opts.is_pop_layer && opts.mask_path)
  let src_probe = v2_mtime_cache.get(opts.file_path)

  //Function body
  if (src_probe && src_probe.mtime_ms > stored_src_mtime + 1.0)
    return true

  if (mask_needed) {
    let mask_probe = v2_mtime_cache.get(opts.mask_path!)
    if (mask_probe && mask_probe.mtime_ms > stored_mask_mtime + 1.0)
      return true
  }

  //Return statement
  return false
}


interface StoredFreshnessMeta {
  mask_mtime_ms: number
  mask_sha1?: string
  mask_size?: number
  source_mtime_ms: number
  source_sha1?: string
  source_size?: number
}

/**
 * Schedules non-blocking background freshness revalidation against source GeoPNG and mask PNG.
 * Uses SHA-1 content verification whenever mtime advances so timestamp-only touches absorb cleanly
 * without recompiling or bloating `.dvpk`, while genuine upstream byte changes recompile in the background.
 *
 * @param {RasterWireLookupOptions} arg0_opts
 * @param {string} arg1_cache_key
 * @param {StoredFreshnessMeta} arg2_stored
 *
 * @returns {void}
 */
function scheduleBackgroundFreshnessCheck (
  arg0_opts: RasterWireLookupOptions,
  arg1_cache_key: string,
  arg2_stored: StoredFreshnessMeta
): void {
  //Convert from parameters
  let cache_key = arg1_cache_key
  let opts = arg0_opts
  let stored = arg2_stored
  let stored_mask_mtime = stored.mask_mtime_ms
  let stored_src_mtime = stored.source_mtime_ms

  //Declare local instance variables
  let cfg = getRasterStreamingConfig()
  let mask_needed = Boolean(!opts.can_be_uninhabited && !opts.is_pop_layer && opts.mask_path)
  let now_ms = Date.now()
  let src_probe = v2_mtime_cache.get(opts.file_path)
  let mask_probe = mask_needed ? v2_mtime_cache.get(opts.mask_path!) : undefined

  //Guard clauses
  if (!cfg.background_recompile)
    return

  let already_detected_stale =
    Boolean(src_probe && src_probe.mtime_ms > stored_src_mtime + 1.0) ||
    Boolean(mask_needed && mask_probe && mask_probe.mtime_ms > stored_mask_mtime + 1.0)

  let needs_probe =
    (!src_probe || (now_ms - src_probe.checked_at_ms) >= cfg.source_mtime_ttl_ms) ||
    (mask_needed && (!mask_probe || (now_ms - mask_probe.checked_at_ms) >= cfg.source_mtime_ttl_ms))

  if (!needs_probe && !already_detected_stale)
    return

  //Function body
  setImmediate(() => {
    void Promise.all([
      probeMtimeAsync(opts.file_path, cfg.source_mtime_ttl_ms),
      mask_needed ? probeMtimeAsync(opts.mask_path, cfg.source_mtime_ttl_ms) : Promise.resolve(0),
    ]).then(async ([arg0_sm, arg1_mm]) => {
      let src_advanced = arg0_sm > 0 && stored_src_mtime < arg0_sm - 1.0
      let mask_advanced = mask_needed && arg1_mm > 0 && stored_mask_mtime < arg1_mm - 1.0
      if (!src_advanced && !mask_advanced)
        return

      //Confirm genuine byte change via size + SHA-1 before triggering worker recompilation
      let src_changed = false
      let mask_changed = false
      let next_src_mtime = stored_src_mtime
      let next_mask_mtime = stored_mask_mtime

      if (src_advanced) {
        let chk = await verifyGenuineFileChangeAsync(opts.file_path, {
          mtime_ms: stored_src_mtime,
          sha1: stored.source_sha1,
          size: stored.source_size || 0,
        })
        src_changed = chk.changed
        if (chk.touched_only)
          next_src_mtime = chk.mtime_ms
      }

      if (mask_advanced && opts.mask_path) {
        let mchk = await verifyGenuineFileChangeAsync(opts.mask_path, {
          mtime_ms: stored_mask_mtime,
          sha1: stored.mask_sha1,
          size: stored.mask_size || 0,
        })
        mask_changed = mchk.changed
        if (mchk.touched_only)
          next_mask_mtime = mchk.mtime_ms
      }

      if (!src_changed && !mask_changed) {
        //Timestamp-only touch with identical bytes: absorb updated mtime in RAM & TOC without recompiling
        let ram_cur = v2_ram_lru.get(cache_key)
        if (ram_cur) {
          ram_cur.source_mtime_ms = next_src_mtime
          ram_cur.mask_mtime_ms = next_mask_mtime
        }
        if (cfg.enable_pack_archive) {
          await touchRasterPackEntryMtimeAsync(cache_key, {
            mask_mtime_ms: next_mask_mtime,
            source_mtime_ms: next_src_mtime,
          })
        }
        return
      }

      let fresh = await compileRasterV2ToPackAsync(opts, 'low')
      if (!fresh)
        return
      insertV2RamLru(cache_key, {
        buffer: fresh.buffer,
        bytes: fresh.buffer.length,
        codec: fresh.codec,
        etag: fresh.etag,
        mask_mtime_ms: fresh.mask_mtime_ms,
        mask_sha1: fresh.mask_sha1,
        mask_size: fresh.mask_size,
        source_mtime_ms: fresh.source_mtime_ms,
        source_sha1: fresh.source_sha1,
        source_size: fresh.source_size,
      })
    }).catch(() => {})
  })
}


/**
 * Serves a full-resolution DVRS v2 binary frame directly over HTTP with zero-stat, zero-open,
 * double-buffered contiguous pack streaming from disk on cold hits.
 *
 * @param {RasterWireLookupOptions} arg0_opts
 * @param {IncomingMessage} arg1_req
 * @param {ServerResponse} arg2_res
 * @param {boolean} [arg3_bypass_ram=false]
 *
 * @returns {Promise<boolean>}
 */
export async function serveRasterV2ToHttpAsync (
  arg0_opts: RasterWireLookupOptions,
  arg1_req: IncomingMessage,
  arg2_res: ServerResponse,
  arg3_bypass_ram?: boolean
): Promise<boolean> {
  //Convert from parameters
  let bypass_ram = Boolean(arg3_bypass_ram)
  let opts = arg0_opts
  let req = arg1_req
  let res = arg2_res

  //Declare local instance variables
  let cfg = getRasterStreamingConfig()
  let cache_key = buildRasterV2CacheKey(opts, cfg.stripe_count)

  //Guard clauses
  if (opts.signal?.aborted || res.writableEnded)
    return false

  //Function body
  ensureRasterPackLoaded()

  //1. In-RAM LRU fast path (skipped when bypass_ram is explicitly requested for cold-disk testing)
  if (!bypass_ram) {
    let ram_hit = v2_ram_lru.get(cache_key)
    if (ram_hit) {
      v2_ram_lru.delete(cache_key)
      v2_ram_lru.set(cache_key, ram_hit)
      let is_known_stale = isKnownStaleV2Entry(opts, cache_key, ram_hit.source_mtime_ms, ram_hit.mask_mtime_ms)
      scheduleBackgroundFreshnessCheck(opts, cache_key, ram_hit)

      if (!is_known_stale && req.headers['if-none-match'] === ram_hit.etag) {
        res.statusCode = 304
        res.setHeader('ETag', ram_hit.etag)
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate')
        res.end()
        return true
      }

      res.statusCode = 200
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Length', ram_hit.buffer.length)
      res.setHeader('ETag', ram_hit.etag)
      res.setHeader('Cache-Control', is_known_stale ? 'no-store' : 'public, max-age=0, must-revalidate')
      if (is_known_stale)
        res.setHeader('X-Raster-Stale', '1')
      res.setHeader('X-Raster-Lod', 'full')
      res.setHeader('X-Raster-Version', '2')
      res.setHeader('X-Raster-Source', 'ram-lru')
      res.end(ram_hit.buffer)
      return true
    }
  }

  //2. Contiguous single-fd pack archive fast path (ZERO open, ZERO stat, ZERO decompress, double-buffered stream!)
  let pack_entry: RasterPackEntry | null = cfg.enable_pack_archive ? lookupRasterPackEntry(cache_key) : null
  if (pack_entry) {
    let is_known_stale = isKnownStaleV2Entry(opts, cache_key, pack_entry.source_mtime_ms, pack_entry.mask_mtime_ms)
    if (!bypass_ram)
      scheduleBackgroundFreshnessCheck(opts, cache_key, pack_entry)

    if (!is_known_stale && req.headers['if-none-match'] === pack_entry.etag) {
      res.statusCode = 304
      res.setHeader('ETag', pack_entry.etag)
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate')
      res.end()
      return true
    }

    res.statusCode = 200
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Length', pack_entry.length)
    res.setHeader('ETag', pack_entry.etag)
    res.setHeader('Cache-Control', is_known_stale ? 'no-store' : 'public, max-age=0, must-revalidate')
    if (is_known_stale)
      res.setHeader('X-Raster-Stale', '1')
    res.setHeader('X-Raster-Lod', 'full')
    res.setHeader('X-Raster-Version', '2')
    res.setHeader('X-Raster-Source', 'pack-disk')

    let streamed = await streamRasterPackEntryToResponseAsync(
      pack_entry,
      res,
      opts.signal,
      cfg.stream_chunk_bytes
    )

    if (streamed)
      return true
    if (opts.signal?.aborted || res.writableEnded || res.destroyed)
      return false
    if (res.headersSent) {
      //Headers/partial bytes already flushed; cannot fall back to step 3 without throwing ERR_HTTP_HEADERS_SENT
      try {
        res.destroy()
      } catch {}
      return true
    }
  }

  //3. First-time cold GeoPNG compile off-thread -> immediate serve + atomic append to contiguous pack
  let compiled = await raceWithAbort(compileRasterV2ToPackAsync(opts, opts.priority || 'high'), opts.signal)
  if (!compiled || opts.signal?.aborted || res.writableEnded)
    return false

  if (!bypass_ram) {
    insertV2RamLru(cache_key, {
      buffer: compiled.buffer,
      bytes: compiled.buffer.length,
      codec: compiled.codec,
      etag: compiled.etag,
      mask_mtime_ms: compiled.mask_mtime_ms,
      mask_sha1: compiled.mask_sha1,
      mask_size: compiled.mask_size,
      source_mtime_ms: compiled.source_mtime_ms,
      source_sha1: compiled.source_sha1,
      source_size: compiled.source_size,
    })
  }

  if (req.headers['if-none-match'] === compiled.etag) {
    res.statusCode = 304
    res.setHeader('ETag', compiled.etag)
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate')
    res.end()
    return true
  }

  res.statusCode = 200
  res.setHeader('Content-Type', 'application/octet-stream')
  res.setHeader('Content-Length', compiled.buffer.length)
  res.setHeader('ETag', compiled.etag)
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate')
  res.setHeader('X-Raster-Lod', 'full')
  res.setHeader('X-Raster-Version', '2')
  res.setHeader('X-Raster-Source', 'compiled')
  res.end(compiled.buffer)

  //Return statement
  return true
}
