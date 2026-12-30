import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import {
  DEFAULT_RASTER_STREAMING_CONFIG,
  getOptimisationConfig,
  type RasterStreamingConfig,
} from '../../common/optimisation/optimisation.ts'
import { FilepathDefines } from './filepath_defines.ts'
import type { LayerRegistryCache, ParsedDataLayer } from './layer_parser.ts'
import {
  ensureRasterPackLoaded,
  refreshRasterPackPaths,
} from './raster_pack_store.ts'
import { refreshTimelapsePackPaths } from './raster_timelapse_pack.ts'
import {
  readDvrasDiskHeaderAsync,
  readDvrasFullWireAsync,
  readDvrasLod0WireAsync,
  sampleDvrsFullWirePixel,
  type RasterEncodingName,
} from './raster_pyramid_format.ts'
import {
  enqueueCompileJob,
  raceWithAbort,
  runWorkerPyramidTaskAsync,
  shutdownRasterPyramidWorkersAsync,
  type CompiledPyramidBuffers,
} from './raster_pyramid_pool.ts'
import type { PyramidCompileTask } from './raster_pyramid_worker.ts'

export { shutdownRasterPyramidWorkersAsync }

export interface RasterWireLookupOptions {
  can_be_uninhabited: boolean
  covariate_path?: string
  covariate_y_offset?: number
  encoding: RasterEncodingName
  file_path: string
  is_categorical: boolean
  is_land_surface: boolean
  is_pop_layer: boolean
  layer_id: string
  lod: '0' | 'full'
  mask_path?: string
  mask_threshold?: number
  min_threshold?: number
  pixel_offset_key: string
  pixel_offset_y?: number
  priority?: 'high' | 'low'
  selector_sig: string
  signal?: AbortSignal
  year: string
}

export interface RasterWireResponse {
  buffer: Buffer
  etag: string
  is_stale?: boolean
  mask_mtime_ms: number
  source_mtime_ms: number
}

interface LruBufferEntry {
  buffer: Buffer
  bytes: number
  etag: string
  mask_mtime_ms: number
  source_mtime_ms: number
}

interface MtimeProbeEntry {
  checked_at_ms: number
  mtime_ms: number
}

let initial_defines = FilepathDefines.get()

export let PYRAMIDS_CACHE_DIR =
  initial_defines.root_folders.l_raster_pyramids ||
  path.join(initial_defines.root_folders.l_raster_cache, 'pyramids')

if (!fs.existsSync(PYRAMIDS_CACHE_DIR))
  fs.mkdirSync(PYRAMIDS_CACHE_DIR, { recursive: true })

let full_ram_bytes = 0
let full_ram_lru = new Map<string, LruBufferEntry>()
let in_flight_compiles = new Map<string, Promise<CompiledPyramidBuffers | null>>()
let in_flight_loads = new Map<string, Promise<RasterWireResponse | null>>()
let lod0_ram_bytes = 0
let lod0_ram_lru = new Map<string, LruBufferEntry>()
let mtime_probe_cache = new Map<string, MtimeProbeEntry>()

/**
 * Clears all in-RAM raster pyramid LRU caches and mtime probe caches.
 *
 * @returns {void}
 */
export function clearRasterPyramidCaches (): void {
  //Function body
  full_ram_bytes = 0
  full_ram_lru.clear()
  lod0_ram_bytes = 0
  lod0_ram_lru.clear()
  mtime_probe_cache.clear()
}


/**
 * Returns the number of LOD0 raster frames currently resident in server RAM LRU.
 *
 * @returns {number}
 */
export function getLod0RamEntryCount (): number {
  //Return statement
  return lod0_ram_lru.size
}


/**
 * Builds the deterministic cache key and on-disk .dvras file path for a raster request.
 *
 * @param {RasterWireLookupOptions} arg0_opts
 * @param {number} arg1_lod0_w
 * @param {number} arg2_lod0_h
 *
 * @returns {{ cache_key: string; disk_path: string }}
 */
function buildPyramidCacheIdentity (
  arg0_opts: RasterWireLookupOptions,
  arg1_lod0_w: number,
  arg2_lod0_h: number
): { cache_key: string; disk_path: string } {
  //Convert from parameters
  let lod0_h = arg2_lod0_h
  let lod0_w = arg1_lod0_w
  let opts = arg0_opts

  //Declare local instance variables
  let cache_key: string
  let disk_path: string
  let hash: string
  let safe_layer = opts.layer_id.replace(/[^a-zA-Z0-9._-]/g, '_')
  let thr_str = opts.min_threshold !== undefined ? String(opts.min_threshold) : 'none'
  let mask_thr_str = opts.mask_threshold !== undefined ? String(opts.mask_threshold) : 'none'

  //Function body
  cache_key = [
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
    `${lod0_w}x${lod0_h}`,
    opts.file_path,
  ].join('|')

  hash = crypto.createHash('sha1').update(cache_key).digest('hex').slice(0, 16)
  disk_path = path.join(PYRAMIDS_CACHE_DIR, `${safe_layer}_${opts.year}_${hash}.dvras`)

  //Return statement
  return { cache_key, disk_path }
}


/**
 * Returns resolved raster streaming configuration from common/optimisation/optimisation.json5.
 *
 * @returns {Required<RasterStreamingConfig>}
 */
export function getRasterStreamingConfig (): Required<RasterStreamingConfig> {
  //Declare local instance variables
  let opt = getOptimisationConfig()
  let raw = opt.config.raster_streaming || {}
  let raw_res = Array.isArray(raw.lod0_resolution) && raw.lod0_resolution.length >= 2
    ? [Math.max(64, Number(raw.lod0_resolution[0]) || 540), Math.max(32, Number(raw.lod0_resolution[1]) || 270)] as [number, number]
    : DEFAULT_RASTER_STREAMING_CONFIG.lod0_resolution

  //Return statement
  return {
    auto_refresh_stale_caches: raw.auto_refresh_stale_caches ?? DEFAULT_RASTER_STREAMING_CONFIG.auto_refresh_stale_caches,
    background_recompile: raw.background_recompile ?? DEFAULT_RASTER_STREAMING_CONFIG.background_recompile,
    compile_concurrency: Math.max(1, raw.compile_concurrency ?? DEFAULT_RASTER_STREAMING_CONFIG.compile_concurrency),
    enable_binary_wire: raw.enable_binary_wire ?? DEFAULT_RASTER_STREAMING_CONFIG.enable_binary_wire,
    enable_gpu_shader: raw.enable_gpu_shader ?? DEFAULT_RASTER_STREAMING_CONFIG.enable_gpu_shader,
    enable_lod_progressive: raw.enable_lod_progressive ?? DEFAULT_RASTER_STREAMING_CONFIG.enable_lod_progressive,
    enable_pack_archive: raw.enable_pack_archive ?? DEFAULT_RASTER_STREAMING_CONFIG.enable_pack_archive,
    enable_striped_wire_v2: raw.enable_striped_wire_v2 ?? DEFAULT_RASTER_STREAMING_CONFIG.enable_striped_wire_v2,
    enabled: raw.enabled ?? DEFAULT_RASTER_STREAMING_CONFIG.enabled,
    io_concurrency: Math.max(1, raw.io_concurrency ?? DEFAULT_RASTER_STREAMING_CONFIG.io_concurrency),
    lod0_resolution: raw_res,
    max_full_ram_mb: Math.max(0, raw.max_full_ram_mb ?? DEFAULT_RASTER_STREAMING_CONFIG.max_full_ram_mb),
    max_lod0_ram_mb: Math.max(0, raw.max_lod0_ram_mb ?? DEFAULT_RASTER_STREAMING_CONFIG.max_lod0_ram_mb),
    prewarm_on_boot: raw.prewarm_on_boot ?? DEFAULT_RASTER_STREAMING_CONFIG.prewarm_on_boot,
    prewarm_years: Array.isArray(raw.prewarm_years) ? raw.prewarm_years : DEFAULT_RASTER_STREAMING_CONFIG.prewarm_years,
    refresh_check_interval_ms: Math.max(0, raw.refresh_check_interval_ms ?? DEFAULT_RASTER_STREAMING_CONFIG.refresh_check_interval_ms),
    refresh_settle_ms: Math.max(0, raw.refresh_settle_ms ?? DEFAULT_RASTER_STREAMING_CONFIG.refresh_settle_ms),
    source_mtime_ttl_ms: Math.max(0, raw.source_mtime_ttl_ms ?? DEFAULT_RASTER_STREAMING_CONFIG.source_mtime_ttl_ms),
    stream_chunk_bytes: Math.max(262144, raw.stream_chunk_bytes ?? DEFAULT_RASTER_STREAMING_CONFIG.stream_chunk_bytes),
    stripe_count: Math.max(1, Math.min(30, raw.stripe_count ?? DEFAULT_RASTER_STREAMING_CONFIG.stripe_count)),
    worker_decode_threads: Math.max(1, Math.min(16, raw.worker_decode_threads ?? DEFAULT_RASTER_STREAMING_CONFIG.worker_decode_threads)),
  }
}


/**
 * Probes a file's modification timestamp with a bounded TTL cache to avoid repeated stat syscalls on hot hits.
 *
 * @param {string | undefined} arg0_file_path
 * @param {number} arg1_ttl_ms
 *
 * @returns {Promise<number>}
 */
async function probeMtimeCachedAsync (
  arg0_file_path: string | undefined,
  arg1_ttl_ms: number
): Promise<number> {
  //Convert from parameters
  let file_path = arg0_file_path
  let ttl_ms = arg1_ttl_ms

  //Guard clauses
  if (!file_path)
    return 0

  //Declare local instance variables
  let cached = mtime_probe_cache.get(file_path)
  let now_ms = Date.now()

  //Function body
  if (cached && (now_ms - cached.checked_at_ms) < ttl_ms)
    return cached.mtime_ms

  try {
    let st = await fs.promises.stat(file_path)
    let mtime_ms = st.mtimeMs
    if (mtime_probe_cache.size > 4000) {
      let oldest = mtime_probe_cache.keys().next().value
      if (oldest !== undefined)
        mtime_probe_cache.delete(oldest)
    }
    mtime_probe_cache.set(file_path, { checked_at_ms: now_ms, mtime_ms })
    return mtime_ms
  } catch {
    return 0
  }
}


/**
 * Inserts a DVRS wire buffer into the bounded LOD0 or Full-Res server RAM LRU.
 *
 * @param {'0' | 'full'} arg0_lod
 * @param {string} arg1_key
 * @param {LruBufferEntry} arg2_entry
 *
 * @returns {void}
 */
function insertWireIntoRamLru (
  arg0_lod: '0' | 'full',
  arg1_key: string,
  arg2_entry: LruBufferEntry
): void {
  //Convert from parameters
  let entry = arg2_entry
  let key = arg1_key
  let lod = arg0_lod

  //Declare local instance variables
  let cfg = getRasterStreamingConfig()
  let max_bytes = (lod === '0' ? cfg.max_lod0_ram_mb : cfg.max_full_ram_mb)*1024*1024
  let map = lod === '0' ? lod0_ram_lru : full_ram_lru

  //Function body
  if (map.has(key)) {
    let prev = map.get(key)!
    if (lod === '0')
      lod0_ram_bytes = Math.max(0, lod0_ram_bytes - prev.bytes)
    else
      full_ram_bytes = Math.max(0, full_ram_bytes - prev.bytes)
    map.delete(key)
  }

  for (; (lod === '0' ? lod0_ram_bytes : full_ram_bytes) + entry.bytes > max_bytes && map.size > 0; ) {
    let oldest_key = map.keys().next().value
    if (oldest_key === undefined)
      break
    let evicted = map.get(oldest_key)!
    map.delete(oldest_key)
    if (lod === '0')
      lod0_ram_bytes = Math.max(0, lod0_ram_bytes - evicted.bytes)
    else
      full_ram_bytes = Math.max(0, full_ram_bytes - evicted.bytes)
  }

  map.set(key, entry)
  if (lod === '0')
    lod0_ram_bytes += entry.bytes
  else
    full_ram_bytes += entry.bytes
}


/**
 * Retrieves an up-to-date DVRS binary wire frame (LOD0 or full-res) from RAM LRU, disk .dvras cache,
 * or off-thread native-zlib worker compilation.
 *
 * @param {RasterWireLookupOptions} arg0_options
 *
 * @returns {Promise<RasterWireResponse | null>}
 */
export async function getRasterBinaryWireAsync (
  arg0_options: RasterWireLookupOptions
): Promise<RasterWireResponse | null> {
  //Convert from parameters
  let opts = arg0_options

  //Guard clauses
  if (opts.signal?.aborted)
    return null

  //Declare local instance variables
  let cfg = getRasterStreamingConfig()
  let [lod0_w, lod0_h] = cfg.lod0_resolution
  let { cache_key, disk_path } = buildPyramidCacheIdentity(opts, lod0_w, lod0_h)
  let lod = opts.lod
  let lru = lod === '0' ? lod0_ram_lru : full_ram_lru
  let priority = opts.priority || 'high'

  //Function body
  //1. Instant in-RAM LRU fast path (< 0,05 ms, zero disk stat blocking on hot hits!)
  let ram_hit = lru.get(cache_key)
  if (ram_hit && cfg.background_recompile) {
    lru.delete(cache_key)
    lru.set(cache_key, ram_hit)
    let now_ms = Date.now()
    let src_probe = mtime_probe_cache.get(opts.file_path)
    let mask_needed = Boolean(!opts.can_be_uninhabited && !opts.is_pop_layer && opts.mask_path)
    let mask_probe = mask_needed ? mtime_probe_cache.get(opts.mask_path!) : undefined
    let is_known_stale =
      in_flight_compiles.has(cache_key) ||
      Boolean(src_probe && src_probe.mtime_ms > ram_hit.source_mtime_ms + 1.0) ||
      Boolean(mask_needed && mask_probe && mask_probe.mtime_ms > ram_hit.mask_mtime_ms + 1.0)
    let needs_bg_probe =
      (!src_probe || (now_ms - src_probe.checked_at_ms) >= cfg.source_mtime_ttl_ms) ||
      (mask_needed && (!mask_probe || (now_ms - mask_probe.checked_at_ms) >= cfg.source_mtime_ttl_ms))
    if (needs_bg_probe || is_known_stale) {
      void Promise.all([
        probeMtimeCachedAsync(opts.file_path, cfg.source_mtime_ttl_ms),
        mask_needed ? probeMtimeCachedAsync(opts.mask_path, cfg.source_mtime_ttl_ms) : Promise.resolve(0),
      ]).then(([arg0_sm, arg1_mm]) => {
        let stale = (arg0_sm > 0 && ram_hit!.source_mtime_ms < arg0_sm - 1.0) || (arg1_mm > 0 && ram_hit!.mask_mtime_ms < arg1_mm - 1.0)
        if (stale) {
          void compilePyramidSingleFlightAsync(opts, cache_key, disk_path, lod0_w, lod0_h, 'low')
            .then((arg0_comp) => {
              if (!arg0_comp)
                return
              let l_etag = `"dvrs-0-${Math.round(arg0_comp.source_mtime_ms)}-${Math.round(arg0_comp.mask_mtime_ms)}-${arg0_comp.lod0_wire.length}"`
              let f_etag = `"dvrs-full-${Math.round(arg0_comp.source_mtime_ms)}-${Math.round(arg0_comp.mask_mtime_ms)}-${arg0_comp.full_wire.length}"`
              insertWireIntoRamLru('0', cache_key, { buffer: arg0_comp.lod0_wire, bytes: arg0_comp.lod0_wire.length, etag: l_etag, mask_mtime_ms: arg0_comp.mask_mtime_ms, source_mtime_ms: arg0_comp.source_mtime_ms })
              insertWireIntoRamLru('full', cache_key, { buffer: arg0_comp.full_wire, bytes: arg0_comp.full_wire.length, etag: f_etag, mask_mtime_ms: arg0_comp.mask_mtime_ms, source_mtime_ms: arg0_comp.source_mtime_ms })
            })
            .catch(() => {})
        }
      }).catch(() => {})
    }
    return {
      buffer: ram_hit.buffer,
      etag: ram_hit.etag,
      is_stale: is_known_stale,
      mask_mtime_ms: ram_hit.mask_mtime_ms,
      source_mtime_ms: ram_hit.source_mtime_ms,
    }
  }

  let [src_mtime, mask_mtime] = await Promise.all([
    probeMtimeCachedAsync(opts.file_path, cfg.source_mtime_ttl_ms),
    (!opts.can_be_uninhabited && !opts.is_pop_layer && opts.mask_path)
      ? probeMtimeCachedAsync(opts.mask_path, cfg.source_mtime_ttl_ms)
      : Promise.resolve(0),
  ])

  if (opts.signal?.aborted)
    return null

  if (ram_hit) {
    let is_fresh = (src_mtime <= 0 || ram_hit.source_mtime_ms >= src_mtime) && (mask_mtime <= 0 || ram_hit.mask_mtime_ms >= mask_mtime)
    if (is_fresh) {
      lru.delete(cache_key)
      lru.set(cache_key, ram_hit)
      return { buffer: ram_hit.buffer, etag: ram_hit.etag, mask_mtime_ms: ram_hit.mask_mtime_ms, source_mtime_ms: ram_hit.source_mtime_ms }
    }
  }

  //2. Coalesce concurrent disk read or worker compilation
  let load_key = `${lod}:${cache_key}`
  if (in_flight_loads.has(load_key))
    return raceWithAbort(in_flight_loads.get(load_key)!, opts.signal)

  let load_promise = (async (): Promise<RasterWireResponse | null> => {
    try {
      //2a. Check persistent .dvras disk file header (only 64 bytes)
      let hdr = await readDvrasDiskHeaderAsync(disk_path)
      let matches_dims = Boolean(hdr && hdr.lod0_w === lod0_w && hdr.lod0_h === lod0_h)
      let is_disk_fresh = Boolean(
        hdr &&
        matches_dims &&
        (src_mtime <= 0 || hdr.source_mtime_ms >= src_mtime) &&
        (mask_mtime <= 0 || hdr.mask_mtime_ms >= mask_mtime)
      )

      if (hdr && (is_disk_fresh || (matches_dims && cfg.background_recompile))) {
        let wire_buf = lod === '0'
          ? await readDvrasLod0WireAsync(disk_path, hdr)
          : await readDvrasFullWireAsync(disk_path, hdr)
        if (wire_buf) {
          let etag = `"dvrs-${lod}-${Math.round(hdr.source_mtime_ms)}-${Math.round(hdr.mask_mtime_ms)}-${wire_buf.length}"`
          insertWireIntoRamLru(lod, cache_key, {
            buffer: wire_buf,
            bytes: wire_buf.length,
            etag,
            mask_mtime_ms: hdr.mask_mtime_ms,
            source_mtime_ms: hdr.source_mtime_ms,
          })
          if (!is_disk_fresh && cfg.background_recompile)
            void compilePyramidSingleFlightAsync(opts, cache_key, disk_path, lod0_w, lod0_h, 'low').catch(() => {})
          return {
            buffer: wire_buf,
            etag,
            is_stale: !is_disk_fresh,
            mask_mtime_ms: hdr.mask_mtime_ms,
            source_mtime_ms: hdr.source_mtime_ms,
          }
        }
      }

      //2b. Compile from source GeoPNG off-thread via native zlib worker_threads
      let compiled = await compilePyramidSingleFlightAsync(opts, cache_key, disk_path, lod0_w, lod0_h, priority)
      if (!compiled)
        return null

      let lod0_etag = `"dvrs-0-${Math.round(compiled.source_mtime_ms)}-${Math.round(compiled.mask_mtime_ms)}-${compiled.lod0_wire.length}"`
      let full_etag = `"dvrs-full-${Math.round(compiled.source_mtime_ms)}-${Math.round(compiled.mask_mtime_ms)}-${compiled.full_wire.length}"`

      insertWireIntoRamLru('0', cache_key, {
        buffer: compiled.lod0_wire,
        bytes: compiled.lod0_wire.length,
        etag: lod0_etag,
        mask_mtime_ms: compiled.mask_mtime_ms,
        source_mtime_ms: compiled.source_mtime_ms,
      })
      insertWireIntoRamLru('full', cache_key, {
        buffer: compiled.full_wire,
        bytes: compiled.full_wire.length,
        etag: full_etag,
        mask_mtime_ms: compiled.mask_mtime_ms,
        source_mtime_ms: compiled.source_mtime_ms,
      })

      let selected_buf = lod === '0' ? compiled.lod0_wire : compiled.full_wire
      let selected_etag = lod === '0' ? lod0_etag : full_etag

      return {
        buffer: selected_buf,
        etag: selected_etag,
        mask_mtime_ms: compiled.mask_mtime_ms,
        source_mtime_ms: compiled.source_mtime_ms,
      }
    } finally {
      in_flight_loads.delete(load_key)
    }
  })()

  in_flight_loads.set(load_key, load_promise)

  //Return statement
  return raceWithAbort(load_promise, opts.signal)
}


/**
 * Samples an exact full-resolution pixel value at (lng, lat) using the cached full-resolution DVRS buffer.
 *
 * @param {RasterWireLookupOptions} arg0_options
 * @param {number} arg1_lng
 * @param {number} arg2_lat
 *
 * @returns {Promise<{ pixel_x: number; pixel_y: number; value: number | null } | null>}
 */
export async function sampleRasterExactPixelAsync (
  arg0_options: RasterWireLookupOptions,
  arg1_lng: number,
  arg2_lat: number
): Promise<{ pixel_x: number; pixel_y: number; value: number | null } | null> {
  //Convert from parameters
  let lat = arg2_lat
  let lng = arg1_lng
  let opts = arg0_options

  //Function body
  let wire = await getRasterBinaryWireAsync({ ...opts, lod: 'full', priority: 'high' })
  if (!wire)
    return null

  let w = wire.buffer.readUInt32LE(16)
  let h = wire.buffer.readUInt32LE(20)
  let px = Math.max(0, Math.min(w - 1, Math.floor(((lng + 180)/360)*w)))
  let py = Math.max(0, Math.min(h - 1, Math.floor(((90 - lat)/180)*h)))
  let val = sampleDvrsFullWirePixel(wire.buffer, px, py)

  //Return statement
  return { pixel_x: px, pixel_y: py, value: val }
}


/**
 * Resolves metadata flags and source/mask paths for a given layer, selector map, and year string.
 *
 * @param {LayerRegistryCache} arg0_registry
 * @param {string} arg1_layer_id
 * @param {string} arg2_year
 * @param {Record<string, string>} arg3_selectors
 * @param {string} arg4_file_path
 *
 * @returns {RasterWireLookupOptions}
 */
export function buildLookupOptionsFromLayer (
  arg0_registry: LayerRegistryCache,
  arg1_layer_id: string,
  arg2_year: string,
  arg3_selectors: Record<string, string>,
  arg4_file_path: string
): RasterWireLookupOptions {
  //Convert from parameters
  let file_path = arg4_file_path
  let layer_id = arg1_layer_id
  let registry = arg0_registry
  let selectors = arg3_selectors
  let year = arg2_year

  //Declare local instance variables
  let target_layer: ParsedDataLayer | undefined = registry.layers[layer_id]

  //Function body
  if (!target_layer && layer_id.includes('.')) {
    let parent_id = layer_id.split('.')[0]
    let parent = registry.layers[parent_id]
    if (parent && parent.sub_layers)
      target_layer = parent.sub_layers.find((arg0_sub) => arg0_sub.id === layer_id)
  }

  let can_be_uninhabited = Boolean(target_layer?.can_be_uninhabited)
  let encoding: RasterEncodingName = (target_layer?.encoding as RasterEncodingName) || 'float32'
  let is_categorical = Boolean(target_layer?.legend?.type === 'categorical' || encoding === 'uint32')
  let is_land_surface = Boolean(target_layer?.legend?.type === 'land_surface_triphase' || layer_id === 'land_surface')
  let is_pop_layer = (
    layer_id === 'population_total' ||
    layer_id.endsWith('.population_total') ||
    layer_id === 'population_rural' ||
    layer_id.endsWith('.population_rural') ||
    layer_id === 'population_urban' ||
    layer_id.endsWith('.population_urban') ||
    layer_id === 'population_density' ||
    layer_id.endsWith('.population_density') ||
    layer_id.includes('stadester')
  )
  let layer_threshold = target_layer?.threshold !== undefined ? Number(target_layer.threshold) : undefined
  let min_threshold = layer_threshold !== undefined ? layer_threshold : (is_pop_layer ? 0.01 : undefined)
  let mask_threshold = layer_threshold !== undefined ? layer_threshold : 0.01

  let pixel_offset = target_layer?.pixel_offset
  let pixel_offset_y: number | undefined = undefined
  let covariate_path: string | undefined = undefined
  let covariate_y_offset: number | undefined = undefined
  let pixel_offset_key = 'po0'

  if (typeof pixel_offset === 'number' && pixel_offset !== 0) {
    pixel_offset_y = Math.max(0, Math.round(pixel_offset))
    pixel_offset_key = `po${pixel_offset}`
  } else if (pixel_offset && typeof pixel_offset === 'object' && pixel_offset.covariate) {
    covariate_y_offset = pixel_offset.y ? Math.max(0, Math.round(pixel_offset.y)) : 0
    covariate_path =
      registry.file_cache.get(`${pixel_offset.covariate}:${year}`) ||
      (year === '1' ? registry.file_cache.get(`${pixel_offset.covariate}:0`) : undefined) ||
      (year === '0' ? registry.file_cache.get(`${pixel_offset.covariate}:1`) : undefined)
    pixel_offset_key = `po${pixel_offset.y || 0}_${pixel_offset.covariate}`
  }

  let mask_path: string | undefined = undefined
  if (!can_be_uninhabited && !is_pop_layer) {
    mask_path =
      registry.file_cache.get(`population_total:${year}`) ||
      (year === '1' ? registry.file_cache.get('population_total:0') : undefined) ||
      (year === '0' ? registry.file_cache.get('population_total:1') : undefined)
  }

  let sel_keys = Object.keys(selectors).sort()
  let selector_sig = sel_keys.map((arg0_k) => `${arg0_k}=${selectors[arg0_k]}`).join(':')

  //Return statement
  return {
    can_be_uninhabited,
    covariate_path,
    covariate_y_offset,
    encoding,
    file_path,
    is_categorical,
    is_land_surface,
    is_pop_layer,
    layer_id,
    lod: '0',
    mask_path,
    mask_threshold,
    min_threshold,
    pixel_offset_key,
    pixel_offset_y,
    selector_sig,
    year,
  }
}


/**
 * Non-blocking background prewarm of default-year raster pyramids (LOD0 + persistent .dvras cache)
 * so switching between mapmodes hits server RAM immediately in < 1 ms.
 *
 * @param {LayerRegistryCache} arg0_registry
 *
 * @returns {Promise<void>}
 */
export async function prewarmDefaultRasterPyramidsAsync (arg0_registry: LayerRegistryCache): Promise<void> {
  //Convert from parameters
  let registry = arg0_registry

  //Declare local instance variables
  let cfg = getRasterStreamingConfig()
  let jobs: RasterWireLookupOptions[] = []
  let layers = Object.values(registry.layers)
  let prewarm_years = cfg.prewarm_years

  //Guard clauses
  if (cfg.enable_pack_archive)
    ensureRasterPackLoaded()
  if (!cfg.enabled || !cfg.enable_binary_wire || !cfg.prewarm_on_boot)
    return

  //Function body
  //Prioritise primary interactive layers first (population_total first so worker mask cache hits immediately!)
  let priority_order = [
    'population_total',
    'temperature',
    'GDP_nominal_pc',
    'GDP_PPP_pc',
    'elevation',
    'precipitation',
    'anthromes',
    'land_surface',
    'GDP_nominal',
    'GDP_PPP',
    'population_density',
    'climate_koeppen_geiger',
    'climate_trewartha',
    'holdridge_lifezones',
    'evapotranspiration',
    'gini',
    'cropland',
    'alcc',
  ]

  let all_raster_layers: ParsedDataLayer[] = []
  for (let i = 0; i < layers.length; i++) {
    let l = layers[i]
    if (String(l.type || '').startsWith('vector.'))
      continue
    if (l.sub_layers && l.sub_layers.length > 0) {
      for (let x = 0; x < l.sub_layers.length; x++)
        all_raster_layers.push(l.sub_layers[x])
    } else {
      all_raster_layers.push(l)
    }
  }

  all_raster_layers.sort((arg0_a, arg1_b) => {
    let ia = priority_order.indexOf(arg0_a.id)
    let ib = priority_order.indexOf(arg1_b.id)
    if (ia !== -1 && ib !== -1)
      return ia - ib
    if (ia !== -1)
      return -1
    if (ib !== -1)
      return 1
    return arg0_a.id.localeCompare(arg1_b.id)
  })

  for (let y_idx = 0; y_idx < prewarm_years.length; y_idx++) {
    let target_yr = String(prewarm_years[y_idx])
    for (let i = 0; i < all_raster_layers.length; i++) {
      let layer = all_raster_layers[i]
      let default_sels: Record<string, string> = {}
      let sel_variants: Array<Record<string, string>> = []

      if (layer.variable_selectors) {
        let sks = Object.keys(layer.variable_selectors)
        for (let x = 0; x < sks.length; x++) {
          let sk = sks[x]
          let opt_keys = Object.keys(layer.variable_selectors[sk]?.options || {})
          if (opt_keys.length > 0) {
            if (opt_keys.includes('annual'))
              default_sels[sk] = 'annual'
            else
              default_sels[sk] = opt_keys[0]
          }
        }
        //Prioritise month=01 first for sync_month_with_timeline layers (year 1950.0 -> January!)
        if (layer.sync_month_with_timeline && layer.variable_selectors.month?.options?.['01']) {
          sel_variants.push({
            ...default_sels,
            month: '01',
          })
        }
        sel_variants.push(default_sels)
      } else {
        sel_variants.push({})
      }

      for (let v_idx = 0; v_idx < sel_variants.length; v_idx++) {
        let sels = sel_variants[v_idx]
        let sks = Object.keys(sels).sort()
        let file_path: string | undefined = undefined
        if (sks.length > 0) {
          let combo = sks.map((arg0_k) => `${arg0_k}=${sels[arg0_k]}`).join(':')
          file_path = registry.file_cache.get(`${layer.id}:${combo}:${target_yr}`)
          if (!file_path) {
            let vals = sks.map((arg0_k) => sels[arg0_k]).join(':')
            file_path = registry.file_cache.get(`${layer.id}:${vals}:${target_yr}`)
          }
        }
        if (!file_path)
          file_path = registry.file_cache.get(`${layer.id}:${target_yr}`)

        if (file_path) {
          let lookup = buildLookupOptionsFromLayer(registry, layer.id, target_yr, sels, file_path)
          lookup.lod = '0'
          lookup.priority = 'low'
          jobs.push(lookup)
        }
      }
    }
  }

  //Pass 1: Hydrate already-compiled .dvras LOD0 headers into RAM LRU immediately (< 30 ms total, zero PNG compile)
  let [lod0_w, lod0_h] = cfg.lod0_resolution
  let uncompiled_jobs: RasterWireLookupOptions[] = []
  for (let i = 0; i < jobs.length; i++) {
    let job = jobs[i]
    let { cache_key, disk_path } = buildPyramidCacheIdentity(job, lod0_w, lod0_h)
    if (lod0_ram_lru.has(cache_key))
      continue
    try {
      let hdr = await readDvrasDiskHeaderAsync(disk_path)
      if (hdr && hdr.lod0_w === lod0_w && hdr.lod0_h === lod0_h) {
        let mask_needed = Boolean(!job.can_be_uninhabited && !job.is_pop_layer && job.mask_path)
        let [src_mtime, mask_mtime] = await Promise.all([
          probeMtimeCachedAsync(job.file_path, cfg.source_mtime_ttl_ms),
          mask_needed ? probeMtimeCachedAsync(job.mask_path, cfg.source_mtime_ttl_ms) : Promise.resolve(0),
        ])
        let is_fresh =
          (src_mtime <= 0 || hdr.source_mtime_ms >= src_mtime - 1.0) &&
          (mask_mtime <= 0 || hdr.mask_mtime_ms >= mask_mtime - 1.0)
        if (is_fresh) {
          let wire_buf = await readDvrasLod0WireAsync(disk_path, hdr)
          if (wire_buf) {
            let etag = `"dvrs-0-${Math.round(hdr.source_mtime_ms)}-${Math.round(hdr.mask_mtime_ms)}-${wire_buf.length}"`
            insertWireIntoRamLru('0', cache_key, {
              buffer: wire_buf,
              bytes: wire_buf.length,
              etag,
              mask_mtime_ms: hdr.mask_mtime_ms,
              source_mtime_ms: hdr.source_mtime_ms,
            })
            continue
          }
        }
      }
    } catch {}
    uncompiled_jobs.push(job)
  }

  //Pass 2: Compile any remaining uncached priority pyramids off-thread at bounded I/O concurrency
  let next_idx = 0
  let concurrency = Math.max(1, Math.min(cfg.io_concurrency, uncompiled_jobs.length))
  let workers: Promise<void>[] = []

  for (let w = 0; w < concurrency; w++) {
    workers.push((async () => {
      for (; next_idx < uncompiled_jobs.length; ) {
        let job = uncompiled_jobs[next_idx++]
        try {
          await getRasterBinaryWireAsync(job)
        } catch {}
      }
    })())
  }

  await Promise.all(workers)
}


/**
 * Refreshes the pyramids cache directory path from common/layers/filepath_defines.json5.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {void}
 */
export function refreshRasterPyramidPaths (arg0_config_dir?: string): void {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let defines = FilepathDefines.get(config_dir)

  //Function body
  PYRAMIDS_CACHE_DIR =
    defines.root_folders.l_raster_pyramids ||
    path.join(defines.root_folders.l_raster_cache, 'pyramids')

  if (!fs.existsSync(PYRAMIDS_CACHE_DIR))
    fs.mkdirSync(PYRAMIDS_CACHE_DIR, { recursive: true })

  refreshRasterPackPaths(config_dir)
  refreshTimelapsePackPaths(config_dir)
  clearRasterPyramidCaches()
}


/**
 * Runs a single-flight off-thread compilation of a raster's LOD0 + Full-Res DVRS pyramid.
 */
async function compilePyramidSingleFlightAsync (
  arg0_opts: RasterWireLookupOptions,
  arg1_cache_key: string,
  arg2_disk_path: string,
  arg3_lod0_w: number,
  arg4_lod0_h: number,
  arg5_priority: 'high' | 'low'
): Promise<CompiledPyramidBuffers | null> {
  //Convert from parameters
  let cache_key = arg1_cache_key
  let disk_path = arg2_disk_path
  let lod0_h = arg4_lod0_h
  let lod0_w = arg3_lod0_w
  let opts = arg0_opts
  let priority = arg5_priority

  //Guard clauses
  if (in_flight_compiles.has(cache_key))
    return in_flight_compiles.get(cache_key)!

  //Function body
  let max_workers = getRasterStreamingConfig().compile_concurrency
  let compile_promise = enqueueCompileJob(priority, max_workers, undefined, async () => {
    await fs.promises.mkdir(PYRAMIDS_CACHE_DIR, { recursive: true })
    let task: PyramidCompileTask = {
      can_be_uninhabited: opts.can_be_uninhabited,
      covariate_path: opts.covariate_path,
      covariate_y_offset: opts.covariate_y_offset,
      disk_path,
      encoding: opts.encoding,
      file_path: opts.file_path,
      is_categorical: opts.is_categorical,
      is_land_surface: opts.is_land_surface,
      is_pop_layer: opts.is_pop_layer,
      lod0_h,
      lod0_w,
      mask_path: opts.mask_path,
      mask_threshold: opts.mask_threshold,
      min_threshold: opts.min_threshold,
      pixel_offset_y: opts.pixel_offset_y,
    }
    let res = await runWorkerPyramidTaskAsync(task, max_workers)
    if (!res.ok || !res.lod0_wire || !res.full_wire) {
      if (res.error)
        console.error(`[RasterPyramidService] Worker compile failed for ${opts.layer_id}:${opts.year}:`, res.error)
      return null
    }
    return {
      full_wire: Buffer.from(res.full_wire.buffer, res.full_wire.byteOffset, res.full_wire.byteLength),
      lod0_wire: Buffer.from(res.lod0_wire.buffer, res.lod0_wire.byteOffset, res.lod0_wire.byteLength),
      mask_mtime_ms: res.mask_mtime_ms,
      source_mtime_ms: res.source_mtime_ms,
    }
  }).finally(() => {
    in_flight_compiles.delete(cache_key)
  })

  in_flight_compiles.set(cache_key, compile_promise)

  //Return statement
  return compile_promise
}
