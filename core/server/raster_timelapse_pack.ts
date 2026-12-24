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
  base_length: number
  base_max: number
  base_min: number
  base_offset: number
  base_year: number
  etag: string
  fd: number
  file_path: string
  file_size: number
  frame_count: number
  frames: DvtpFrameIndexEntry[]
  height: number
  last_checked_ms: number
  layer_id: string
  mode: number
  mtime_ms: number
  payload_start: number
  stripe_count: number
  width: number
}

let open_packs = new Map<string, DvtpPackHandle | null>()
let pack_miss_checked_at = new Map<string, number>()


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
  let defines = FilepathDefines.get()
  let pack_dir = defines.root_folders.l_raster_packs || path.join(defines.root_folders.l_raster_cache, 'packs')

  //Return statement
  return path.join(pack_dir, `timelapse_${layer_id}.dvtp`)
}


/**
 * Closes all open `.dvtp` file descriptors cleanly (used on shutdown or test cleanup).
 *
 * @returns {void}
 */
export function closeAllTimelapsePacks (): void {
  //Function body
  open_packs.forEach((arg0_handle) => {
    if (arg0_handle && arg0_handle.fd >= 0) {
      try {
        fs.closeSync(arg0_handle.fd)
      } catch {}
    }
  })
  open_packs.clear()
  pack_miss_checked_at.clear()
}


/**
 * Opens or revalidates a `DVTP1` timelapse pack handle, automatically picking up newly compiled packs on disk.
 *
 * @param {string} arg0_layer_id
 *
 * @returns {DvtpPackHandle | null}
 */
export function getOrOpenTimelapsePack (arg0_layer_id: string): DvtpPackHandle | null {
  //Convert from parameters
  let layer_id = arg0_layer_id

  //Declare local instance variables
  let file_path = getTimelapsePackPath(layer_id)
  let now_ms = Date.now()
  let cached = open_packs.get(layer_id)

  //Guard clauses
  if (cached) {
    if ((now_ms - cached.last_checked_ms) < 2500)
      return cached
    cached.last_checked_ms = now_ms
    try {
      let st = fs.statSync(file_path)
      if (st.mtimeMs === cached.mtime_ms && st.size === cached.file_size)
        return cached
    } catch {
      return cached
    }
    try {
      fs.closeSync(cached.fd)
    } catch {}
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

    let handle: DvtpPackHandle = {
      base_length,
      base_max,
      base_min,
      base_offset,
      base_year,
      etag: `"dvtp1-${layer_id}-${Math.round(st.mtimeMs)}-${st.size}"`,
      fd,
      file_path,
      file_size: st.size,
      frame_count,
      frames,
      height,
      last_checked_ms: now_ms,
      layer_id,
      mode,
      mtime_ms: st.mtimeMs,
      payload_start: DVTP_HEADER_BYTES + toc_bytes,
      stripe_count,
      width,
    }
    open_packs.set(layer_id, handle)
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
  arg0_fd: number,
  arg1_offset: number,
  arg2_length: number,
  arg3_res: ServerResponse,
  arg4_signal: AbortSignal
): Promise<void> {
  //Convert from parameters
  let fd = arg0_fd
  let length = arg2_length
  let offset = arg1_offset
  let res = arg3_res
  let signal = arg4_signal

  //Declare local instance variables
  let chunk_size = 2*1024*1024
  let pos = 0

  //Function body
  for (; pos < length; ) {
    if (signal.aborted || res.writableEnded)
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
    if (bytes_read <= 0)
      break
    pos += bytes_read
    let slice = bytes_read === to_read ? buf : buf.subarray(0, bytes_read)
    let ok = res.write(slice)
    if (!ok && !signal.aborted && !res.writableEnded) {
      await new Promise<void>((arg0_resolve) => {
        res.once('drain', arg0_resolve)
      })
    }
  }
  if (!res.writableEnded)
    res.end()
}


/**
 * HTTP route handler for `GET /api/raster/timelapse_pack`:
 * - `?layer=<id>&meta=1`: returns compact JSON frame TOC (< 8 KB, < 1 ms).
 * - `?layer=<id>&base=1`: streams the static Float32 base frame (mode 1 only, cached once per session).
 * - `?layer=<id>&start_idx=<i>&count=<n>`: streams a contiguous multi-frame compressed batch in 1 sequential read.
 *
 * @param {IncomingMessage} arg0_req
 * @param {ServerResponse} arg1_res
 * @param {Record<string, any>} arg2_query
 *
 * @returns {void}
 */
export function handleRasterTimelapsePack (
  arg0_req: IncomingMessage,
  arg1_res: ServerResponse,
  arg2_query: Record<string, any>
): void {
  //Convert from parameters
  let query = arg2_query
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

  let handle = getOrOpenTimelapsePack(layer_id)
  if (!handle) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ available: false, layer: layer_id }))
    return
  }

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
      mode: handle.mode,
      stripe_count: handle.stripe_count,
      total_bytes: handle.file_size,
      width: handle.width,
    })
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('ETag', handle.etag)
    res.setHeader('Cache-Control', 'public, max-age=300')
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
      res.end()
      return
    }
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Length', handle.base_length)
    res.setHeader('ETag', base_etag)
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    void streamFdSpanToResponseAsync(
      handle.fd,
      handle.payload_start + handle.base_offset,
      handle.base_length,
      res,
      abort_ctrl.signal
    ).catch(() => {
      if (!res.writableEnded)
        res.end()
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
    res.end()
    return
  }

  res.statusCode = 200
  res.setHeader('Content-Type', 'application/octet-stream')
  res.setHeader('Content-Length', span_len)
  res.setHeader('ETag', span_etag)
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  res.setHeader('X-Dvtp-Base-Offset', String(span_offset))

  void streamFdSpanToResponseAsync(
    handle.fd,
    handle.payload_start + span_offset,
    span_len,
    res,
    abort_ctrl.signal
  ).catch(() => {
    if (!res.writableEnded)
      res.end()
  })
}
