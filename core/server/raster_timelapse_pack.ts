/**
 * Contiguous binary Timelapse Raster Pack (`DVTP1`) format, persistent single-fd reader,
 * and HTTP batch-window streaming server for 10x-50x faster multi-raster timelapse playback.
 *
 * Pack modes:
 * - Mode 0 (`uint8_stripes`): Full-4K 8-stripe raw-deflate Uint8 categorical frames (e.g. Holdridge Lifezones:
 *   ~0,23 MB/frame, ~50 MB total across all 219 keyframes 10000BC-2026AD).
 * - Mode 1 (`base_f32_plus_i16_delta`): One full-4K exact Float32 base frame (e.g. Elevation 1950AD ETOPO 2022)
 *   plus 0-byte identity markers for static post-1950 years and 8-stripe 1m-exact Int16 spatial-delta frames
 *   for dynamic glacial-isostatic pre-1950 years (~0,10-0,63 MB/frame vs 23,23 MB before -> 40x-200x smaller).
 *
 * @module core/server/raster_timelapse_pack
 */

import fs from 'fs'
import type { IncomingMessage, ServerResponse } from 'http'
import path from 'path'
import { FilepathDefines } from './filepath_defines.ts'
import type { LayerRegistryCache } from './layer_parser.ts'
import { getRasterStreamingConfig } from './raster_pyramid_service.ts'
import {
  loadTimelapseSidecarManifest,
  saveTimelapseSidecarManifest,
  type DvtpSidecarManifest,
} from './raster_source_fingerprint.ts'

export let DVTP_FLAG_UINT8 = 0
export let DVTP_FLAG_IDENTITY_BASE = 1
export let DVTP_FLAG_INT16_DELTA = 2
export let DVTP_FRAME_REC_BYTES = 32
export let DVTP_HEADER_BYTES = 64
export let DVTP_MAGIC = 0x50545644 //'DVTP'
export let DVTP_MODE_F32_BASE_I16_DELTA = 1
export let DVTP_MODE_UINT8_STRIPES = 0
export let DVTP_VERSION = 1

export interface DvtpFrameIndexEntry {
  flags: number
  length: number
  max: number
  mean: number
  min: number
  offset: number
  std_dev: number
  year: number
}

export interface DvtpPackHandle {
  active_readers: number
  base_length: number
  base_max: number
  base_min: number
  base_offset: number
  base_year: number
  close_pending: boolean
  etag: string
  fd: number
  file_path: string
  file_size: number
  frame_count: number
  frames: DvtpFrameIndexEntry[]
  height: number
  last_checked_ms: number
  last_source_check_ms: number
  layer_id: string
  max_source_mtime_ms: number
  mode: number
  mtime_ms: number
  pack_version: string
  payload_start: number
  sidecar_manifest: DvtpSidecarManifest | null
  stripe_count: number
  width: number
}

interface StalePackCheckEntry {
  checked_at_ms: number
  is_stale: boolean
  pack_mtime_ms: number
}

let on_stale_timelapse_pack_cb: ((arg0_layer_id: string, arg1_registry?: LayerRegistryCache) => void) | null = null
let open_packs = new Map<string, DvtpPackHandle | null>()
let pack_dir_override: string | null = null
let pack_miss_checked_at = new Map<string, number>()
let rebuild_state_checker: ((arg0_layer_id: string) => boolean) | null = null
let stale_pack_checks = new Map<string, StalePackCheckEntry>()
let stale_pack_warned = new Set<string>()


/**
 * Refreshes the `.dvtp` pack directory path from `common/layers/filepath_defines.json5`
 * and closes any open handles so subsequent lookups read from the updated root.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {void}
 */
export function refreshTimelapsePackPaths (arg0_config_dir?: string): void {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let defines = FilepathDefines.get(config_dir)

  //Function body
  closeAllTimelapsePacks()
  pack_dir_override =
    defines.root_folders.l_raster_packs ||
    path.join(defines.root_folders.l_raster_cache, 'packs')
}


/**
 * Registers a callback invoked when a `.dvtp` pack is found genuinely stale against upstream GeoPNGs
 * so the background refresh service can schedule an automatic rebuild without circular imports.
 *
 * @param {(arg0_layer_id: string, arg1_registry?: LayerRegistryCache) => void} arg0_cb
 *
 * @returns {void}
 */
export function registerTimelapseStaleCallback (
  arg0_cb: (arg0_layer_id: string, arg1_registry?: LayerRegistryCache) => void
): void {
  //Function body
  on_stale_timelapse_pack_cb = arg0_cb
}


/**
 * Registers a predicate reporting whether a given layer's `.dvtp` pack is currently rebuilding in the background.
 *
 * @param {(arg0_layer_id: string) => boolean} arg0_checker
 *
 * @returns {void}
 */
export function setTimelapseRebuildStateChecker (arg0_checker: (arg0_layer_id: string) => boolean): void {
  //Function body
  rebuild_state_checker = arg0_checker
}


/**
 * Resolves the canonical on-disk `.dvtp` pack file path for a raster layer ID.
 *
 * @param {string} arg0_layer_id
 *
 * @returns {string}
 */
export function getTimelapsePackPath (arg0_layer_id: string): string {
  //Convert from parameters
  let layer_id = String(arg0_layer_id || '').replace(/[^a-zA-Z0-9._-]/g, '_')

  //Declare local instance variables
  let pack_dir = pack_dir_override
  if (!pack_dir) {
    let defines = FilepathDefines.get()
    pack_dir = defines.root_folders.l_raster_packs || path.join(defines.root_folders.l_raster_cache, 'packs')
  }

  //Return statement
  return path.join(pack_dir, `timelapse_${layer_id}.dvtp`)
}


/**
 * Defers OS FD closure on a timelapse pack handle until all in-flight async streams finish.
 *
 * @param {DvtpPackHandle} arg0_handle
 *
 * @returns {void}
 */
function retireTimelapseHandle (arg0_handle: DvtpPackHandle): void {
  //Convert from parameters
  let handle = arg0_handle

  //Guard clauses
  if (!handle || handle.fd < 0)
    return

  //Function body
  handle.close_pending = true
  if (handle.active_readers <= 0) {
    let fd_to_close = handle.fd
    handle.fd = -1
    try {
      fs.closeSync(fd_to_close)
    } catch {}
  }
}


/**
 * Releases an active reader reference on a timelapse pack handle and closes its FD if retired.
 *
 * @param {DvtpPackHandle} arg0_handle
 *
 * @returns {void}
 */
function releaseTimelapseReader (arg0_handle: DvtpPackHandle): void {
  //Convert from parameters
  let handle = arg0_handle

  //Function body
  handle.active_readers = Math.max(0, handle.active_readers - 1)
  if (handle.close_pending && handle.active_readers === 0 && handle.fd >= 0) {
    let fd_to_close = handle.fd
    handle.fd = -1
    try {
      fs.closeSync(fd_to_close)
    } catch {}
  }
}


/**
 * Closes all open `.dvtp` file descriptors cleanly (used on shutdown or test cleanup).
 *
 * @returns {void}
 */
export function closeAllTimelapsePacks (): void {
  //Function body
  open_packs.forEach((arg0_handle) => {
    if (arg0_handle)
      retireTimelapseHandle(arg0_handle)
  })
  open_packs.clear()
  pack_miss_checked_at.clear()
  stale_pack_checks.clear()
  stale_pack_warned.clear()
}


/**
 * Probes representative source GeoPNG mtimes for a `.dvtp` pack (throttled by `source_mtime_ttl_ms`)
 * and returns true when any underlying source PNG is newer than the pack's recorded `max_source_mtime_ms`.
 *
 * @param {DvtpPackHandle} arg0_handle
 * @param {LayerRegistryCache} [arg1_registry]
 *
 * @returns {boolean}
 */
function isTimelapsePackStaleAgainstSources (
  arg0_handle: DvtpPackHandle,
  arg1_registry?: LayerRegistryCache
): boolean {
  //Convert from parameters
  let handle = arg0_handle
  let registry = arg1_registry

  //Guard clauses
  if (!registry || !handle || handle.frames.length === 0)
    return false

  //Declare local instance variables
  let now_ms = Date.now()
  let ttl_ms = Math.max(1000, getRasterStreamingConfig().source_mtime_ttl_ms)
  let cached_check = stale_pack_checks.get(handle.layer_id)

  if (
    cached_check &&
    cached_check.pack_mtime_ms === handle.mtime_ms &&
    (now_ms - cached_check.checked_at_ms) < ttl_ms
  )
    return cached_check.is_stale

  //Function body
  //Sample evenly spaced keyframes across the full timeline plus modern anchor years (keeps HDD stat count tiny)
  let sample_years = new Set<number>()
  let n_frames = handle.frames.length
  let stride = Math.max(1, Math.floor(n_frames/10))
  for (let i = 0; i < n_frames; i += stride)
    sample_years.add(handle.frames[i].year)
  sample_years.add(handle.frames[0].year)
  sample_years.add(handle.frames[n_frames - 1].year)

  let anchor_years = [-6000, 0, 1500, 1950, 2000, 2025, 2026]
  for (let i = 0; i < anchor_years.length; i++)
    sample_years.add(anchor_years[i])

  let is_stale = false
  let newest_src_ms = 0
  let newest_src_year = 0
  let sidecar = handle.sidecar_manifest
  let sidecar_dirty = false

  for (let yr of sample_years) {
    let fp = registry.file_cache.get(`${handle.layer_id}:${yr}`)
    if (!fp)
      continue
    if (sidecar && sidecar.sources[String(yr)]) {
      let rec = sidecar.sources[String(yr)]
      //Keep HTTP hot path strictly stat-only (zero sync full-file SHA-1 reads on main thread; background refresh verifies SHA-1)
      try {
        let st = fs.statSync(fp)
        if (st.mtimeMs > newest_src_ms) {
          newest_src_ms = st.mtimeMs
          newest_src_year = yr
        }
        if (st.size !== rec.size) {
          is_stale = true
          break
        }
        if (st.mtimeMs > rec.mtime_ms + 1.0) {
          if (on_stale_timelapse_pack_cb) {
            try {
              on_stale_timelapse_pack_cb(handle.layer_id, registry)
            } catch {}
          }
        }
      } catch {
        is_stale = true
        break
      }
    } else {
      try {
        let src_mtime = fs.statSync(fp).mtimeMs
        if (src_mtime > newest_src_ms) {
          newest_src_ms = src_mtime
          newest_src_year = yr
        }
        if (src_mtime > handle.max_source_mtime_ms + 1.0) {
          is_stale = true
          break
        }
      } catch {}
    }
  }

  if (sidecar_dirty && sidecar && !is_stale) {
    sidecar.max_source_mtime_ms = Math.max(sidecar.max_source_mtime_ms, newest_src_ms)
    saveTimelapseSidecarManifest(handle.file_path, sidecar)
  }

  handle.last_source_check_ms = now_ms
  stale_pack_checks.set(handle.layer_id, {
    checked_at_ms: now_ms,
    is_stale,
    pack_mtime_ms: handle.mtime_ms,
  })

  if (is_stale) {
    let warn_key = `${handle.layer_id}:${Math.round(handle.mtime_ms)}`
    if (!stale_pack_warned.has(warn_key)) {
      stale_pack_warned.add(warn_key)
      console.warn(
        `[TimelapsePack] Genuine upstream change detected for ${path.basename(handle.file_path)} ` +
        `(packSrc=${new Date(handle.max_source_mtime_ms).toISOString()} < ` +
        `disk yr=${newest_src_year} ${new Date(newest_src_ms).toISOString()}); ` +
        `bypassing to /api/raster/bin while scheduling background rebuild.`
      )
    }
    if (on_stale_timelapse_pack_cb) {
      try {
        on_stale_timelapse_pack_cb(handle.layer_id, registry)
      } catch {}
    }
  }

  //Return statement
  return is_stale
}


/**
 * Opens or revalidates a `DVTP1` timelapse pack handle, automatically picking up newly compiled packs on disk
 * and bypassing stale packs whose source GeoPNGs have been updated more recently.
 *
 * @param {string} arg0_layer_id
 * @param {LayerRegistryCache} [arg1_registry]
 *
 * @returns {DvtpPackHandle | null}
 */
export function getOrOpenTimelapsePack (
  arg0_layer_id: string,
  arg1_registry?: LayerRegistryCache
): DvtpPackHandle | null {
  //Convert from parameters
  let layer_id = arg0_layer_id
  let registry = arg1_registry

  //Declare local instance variables
  let file_path = getTimelapsePackPath(layer_id)
  let now_ms = Date.now()
  let cached = open_packs.get(layer_id)

  //Guard clauses
  if (cached) {
    let pack_changed = false
    if ((now_ms - cached.last_checked_ms) >= 2500) {
      cached.last_checked_ms = now_ms
      try {
        let st = fs.statSync(file_path)
        if (st.mtimeMs !== cached.mtime_ms || st.size !== cached.file_size)
          pack_changed = true
      } catch {
        pack_changed = true
      }
    }
    if (!pack_changed) {
      if (isTimelapsePackStaleAgainstSources(cached, registry))
        return null
      return cached
    }
    retireTimelapseHandle(cached)
    open_packs.delete(layer_id)
  } else if (cached === null) {
    let last_miss = pack_miss_checked_at.get(layer_id) || 0
    if ((now_ms - last_miss) < 3000)
      return null
  }

  //Function body
  if (!fs.existsSync(file_path)) {
    open_packs.set(layer_id, null)
    pack_miss_checked_at.set(layer_id, now_ms)
    return null
  }

  let fd = -1
  try {
    let st = fs.statSync(file_path)
    if (st.size < DVTP_HEADER_BYTES)
      return null
    fd = fs.openSync(file_path, 'r')
    let hdr = Buffer.allocUnsafe(DVTP_HEADER_BYTES)
    let hr = fs.readSync(fd, hdr, 0, DVTP_HEADER_BYTES, 0)
    if (hr < DVTP_HEADER_BYTES)
      throw new Error('Truncated DVTP header')

    let magic = hdr.readUInt32LE(0)
    let version = hdr.readUInt32LE(4)
    if (magic !== DVTP_MAGIC || version !== DVTP_VERSION)
      throw new Error(`Invalid DVTP magic/version: ${magic}/${version}`)

    let mode = hdr.readUInt32LE(8)
    let width = hdr.readUInt32LE(12)
    let height = hdr.readUInt32LE(16)
    let stripe_count = hdr.readUInt32LE(20)
    let frame_count = hdr.readUInt32LE(24)
    let base_year = hdr.readInt32LE(28)
    let base_offset = hdr.readUInt32LE(32)
    let base_length = hdr.readUInt32LE(36)
    let base_min = hdr.readDoubleLE(40)
    let base_max = hdr.readDoubleLE(48)
    let raw_max_src_mtime = hdr.readDoubleLE(56)
    let max_source_mtime_ms =
      Number.isFinite(raw_max_src_mtime) && raw_max_src_mtime > 0 ? raw_max_src_mtime : st.mtimeMs
    let pack_version = `${Math.round(st.mtimeMs)}-${st.size}`

    let toc_bytes = frame_count*DVTP_FRAME_REC_BYTES
    let toc_buf = Buffer.allocUnsafe(toc_bytes)
    let tr = fs.readSync(fd, toc_buf, 0, toc_bytes, DVTP_HEADER_BYTES)
    if (tr < toc_bytes)
      throw new Error('Truncated DVTP frame TOC')

    let frames: DvtpFrameIndexEntry[] = new Array(frame_count)
    for (let i = 0; i < frame_count; i++) {
      let o = i*DVTP_FRAME_REC_BYTES
      frames[i] = {
        flags: toc_buf.readUInt32LE(o + 4),
        length: toc_buf.readUInt32LE(o + 12),
        max: toc_buf.readFloatLE(o + 20),
        mean: toc_buf.readFloatLE(o + 24),
        min: toc_buf.readFloatLE(o + 16),
        offset: toc_buf.readUInt32LE(o + 8),
        std_dev: toc_buf.readFloatLE(o + 28),
        year: toc_buf.readInt32LE(o),
      }
    }

    let loaded_sidecar = loadTimelapseSidecarManifest(file_path)
    let valid_sidecar = (
      loaded_sidecar &&
      loaded_sidecar.layer_id === layer_id &&
      loaded_sidecar.frame_count === frame_count &&
      loaded_sidecar.pack_size === st.size &&
      Math.abs(loaded_sidecar.pack_mtime_ms - st.mtimeMs) <= 2.0
    ) ? loaded_sidecar : null

    let handle: DvtpPackHandle = {
      active_readers: 0,
      base_length,
      base_max,
      base_min,
      base_offset,
      base_year,
      close_pending: false,
      etag: `"dvtp1-${layer_id}-${pack_version}"`,
      fd,
      file_path,
      file_size: st.size,
      frame_count,
      frames,
      height,
      last_checked_ms: now_ms,
      last_source_check_ms: 0,
      layer_id,
      max_source_mtime_ms,
      mode,
      mtime_ms: st.mtimeMs,
      pack_version,
      payload_start: DVTP_HEADER_BYTES + toc_bytes,
      sidecar_manifest: valid_sidecar,
      stripe_count,
      width,
    }
    open_packs.set(layer_id, handle)
    if (isTimelapsePackStaleAgainstSources(handle, registry))
      return null
    return handle
  } catch (arg0_err) {
    if (fd >= 0) {
      try {
        fs.closeSync(fd)
      } catch {}
    }
    console.warn(`[TimelapsePack] Failed opening ${file_path}:`, arg0_err)
    open_packs.set(layer_id, null)
    pack_miss_checked_at.set(layer_id, now_ms)
    return null
  }
}


/**
 * Streams a contiguous byte span from an open `.dvtp` file descriptor directly to an HTTP response.
 *
 * @param {number} arg0_fd
 * @param {number} arg1_offset
 * @param {number} arg2_length
 * @param {ServerResponse} arg3_res
 * @param {AbortSignal} arg4_signal
 *
 * @returns {Promise<void>}
 */
async function streamFdSpanToResponseAsync (
  arg0_handle: DvtpPackHandle,
  arg1_offset: number,
  arg2_length: number,
  arg3_res: ServerResponse,
  arg4_signal: AbortSignal
): Promise<void> {
  //Convert from parameters
  let handle = arg0_handle
  let length = arg2_length
  let offset = arg1_offset
  let res = arg3_res
  let signal = arg4_signal

  //Guard clauses
  if (handle.fd < 0 || signal.aborted || res.writableEnded || res.destroyed)
    return

  //Declare local instance variables
  let chunk_size = 2*1024*1024
  let fd = handle.fd
  let pos = 0

  //Function body
  handle.active_readers++
  try {
    for (; pos < length; ) {
      if (signal.aborted || res.writableEnded || res.destroyed)
        return
      let to_read = Math.min(chunk_size, length - pos)
      let buf = Buffer.allocUnsafe(to_read)
      let bytes_read = await new Promise<number>((arg0_resolve, arg1_reject) => {
        fs.read(fd, buf, 0, to_read, offset + pos, (arg0_err, arg1_n) => {
          if (arg0_err)
            arg1_reject(arg0_err)
          else
            arg0_resolve(arg1_n)
        })
      })
      if (bytes_read <= 0 || signal.aborted || res.writableEnded || res.destroyed)
        break
      pos += bytes_read
      let slice = bytes_read === to_read ? buf : buf.subarray(0, bytes_read)
      let ok = res.write(slice)
      if (!ok && !signal.aborted && !res.writableEnded && !res.destroyed) {
        await new Promise<void>((arg0_resolve) => {
          if (signal.aborted || res.writableEnded || res.destroyed) {
            arg0_resolve()
            return
          }
          let on_resume = () => {
            res.off('drain', on_resume)
            res.off('close', on_resume)
            res.off('error', on_resume)
            signal.removeEventListener('abort', on_resume)
            arg0_resolve()
          }
          res.once('drain', on_resume)
          res.once('close', on_resume)
          res.once('error', on_resume)
          signal.addEventListener('abort', on_resume, { once: true })
        })
      }
    }
    if (!signal.aborted && !res.writableEnded && !res.destroyed)
      res.end()
  } finally {
    releaseTimelapseReader(handle)
  }
}


/**
 * HTTP route handler for `GET /api/raster/timelapse_pack`:
 * - `?layer=<id>&meta=1`: returns compact JSON frame TOC (< 8 KB, < 1 ms) with `pack_version`.
 * - `?layer=<id>&base=1[&v=<pack_version>]`: streams the static Float32 base frame (mode 1 only).
 * - `?layer=<id>&start_idx=<i>&count=<n>[&v=<pack_version>]`: streams a contiguous multi-frame compressed batch.
 *
 * @param {IncomingMessage} arg0_req
 * @param {ServerResponse} arg1_res
 * @param {Record<string, any>} arg2_query
 * @param {LayerRegistryCache} [arg3_registry]
 *
 * @returns {void}
 */
export function handleRasterTimelapsePack (
  arg0_req: IncomingMessage,
  arg1_res: ServerResponse,
  arg2_query: Record<string, any>,
  arg3_registry?: LayerRegistryCache
): void {
  //Convert from parameters
  let query = arg2_query
  let registry = arg3_registry
  let req = arg0_req
  let res = arg1_res

  //Declare local instance variables
  let abort_ctrl = new AbortController()
  let layer_id = String(query.layer || '').trim()

  //Guard clauses
  if (!layer_id) {
    res.statusCode = 400
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ error: 'Missing layer parameter' }))
    return
  }

  let handle = getOrOpenTimelapsePack(layer_id, registry)
  if (!handle) {
    let is_meta_query = query.meta === '1' || query.meta === 'true'
    let rebuilding = Boolean(rebuild_state_checker && rebuild_state_checker(layer_id))
    res.statusCode = is_meta_query ? 200 : 404
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-cache')
    res.end(JSON.stringify({ available: false, layer: layer_id, rebuilding }))
    return
  }

  let has_matching_version = typeof query.v === 'string' && query.v === handle.pack_version
  let payload_cache_control = has_matching_version
    ? 'public, max-age=31536000, immutable'
    : 'public, max-age=0, must-revalidate'

  req.on('aborted', () => abort_ctrl.abort())
  res.on('close', () => {
    if (!res.writableFinished)
      abort_ctrl.abort()
  })
  if (req.socket && typeof req.socket.setNoDelay === 'function')
    req.socket.setNoDelay(true)

  //1. Compact JSON manifest
  if (query.meta === '1' || query.meta === 'true') {
    if (req.headers['if-none-match'] === handle.etag) {
      res.statusCode = 304
      res.setHeader('ETag', handle.etag)
      res.setHeader('Cache-Control', 'no-cache')
      res.end()
      return
    }
    let payload = JSON.stringify({
      available: true,
      base_length: handle.base_length,
      base_max: handle.base_max,
      base_min: handle.base_min,
      base_year: handle.base_year,
      frame_count: handle.frame_count,
      frames: handle.frames,
      height: handle.height,
      layer: handle.layer_id,
      max_source_mtime_ms: handle.max_source_mtime_ms,
      mode: handle.mode,
      pack_version: handle.pack_version,
      stripe_count: handle.stripe_count,
      total_bytes: handle.file_size,
      width: handle.width,
    })
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('ETag', handle.etag)
    res.setHeader('Cache-Control', 'no-cache')
    res.end(payload)
    return
  }

  //2. Static base frame stream (Mode 1: e.g. Elevation 1950AD)
  if (query.base === '1' || query.base === 'true') {
    if (handle.base_length <= 0) {
      res.statusCode = 404
      res.end()
      return
    }
    let base_etag = `${handle.etag.slice(0, -1)}-base"`
    if (req.headers['if-none-match'] === base_etag) {
      res.statusCode = 304
      res.setHeader('ETag', base_etag)
      res.setHeader('Cache-Control', payload_cache_control)
      res.end()
      return
    }
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Length', handle.base_length)
    res.setHeader('ETag', base_etag)
    res.setHeader('Cache-Control', payload_cache_control)
    void streamFdSpanToResponseAsync(
      handle,
      handle.payload_start + handle.base_offset,
      handle.base_length,
      res,
      abort_ctrl.signal
    ).catch(() => {
      if (!res.writableEnded && !res.destroyed)
        res.destroy()
    })
    return
  }

  //3. Contiguous multi-frame batch stream (`start_idx` .. `start_idx + count - 1`)
  let start_idx = Math.max(0, Math.min(handle.frame_count - 1, parseInt(String(query.start_idx || '0'), 10) || 0))
  let count = Math.max(1, Math.min(handle.frame_count - start_idx, parseInt(String(query.count || '32'), 10) || 32))
  let first_non_empty: DvtpFrameIndexEntry | null = null
  let last_non_empty: DvtpFrameIndexEntry | null = null

  for (let i = start_idx; i < start_idx + count; i++) {
    let f = handle.frames[i]
    if (f && f.length > 0) {
      if (!first_non_empty)
        first_non_empty = f
      last_non_empty = f
    }
  }

  if (!first_non_empty || !last_non_empty) {
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Length', 0)
    res.setHeader('X-Dvtp-Base-Offset', '0')
    res.end()
    return
  }

  let span_offset = first_non_empty.offset
  let span_end = last_non_empty.offset + last_non_empty.length
  let span_len = span_end - span_offset
  let span_etag = `${handle.etag.slice(0, -1)}-s${start_idx}-c${count}"`

  if (req.headers['if-none-match'] === span_etag) {
    res.statusCode = 304
    res.setHeader('ETag', span_etag)
    res.setHeader('Cache-Control', payload_cache_control)
    res.end()
    return
  }

  res.statusCode = 200
  res.setHeader('Content-Type', 'application/octet-stream')
  res.setHeader('Content-Length', span_len)
  res.setHeader('ETag', span_etag)
  res.setHeader('Cache-Control', payload_cache_control)
  res.setHeader('X-Dvtp-Base-Offset', String(span_offset))

  void streamFdSpanToResponseAsync(
    handle,
    handle.payload_start + span_offset,
    span_len,
    res,
    abort_ctrl.signal
  ).catch(() => {
    if (!res.writableEnded && !res.destroyed)
      res.destroy()
  })
}
