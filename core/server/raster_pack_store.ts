import fs from 'fs'
import type { ServerResponse } from 'http'
import path from 'path'
import { FilepathDefines } from './filepath_defines.ts'
import { DVRS_HEADER_BYTES } from './raster_pyramid_format.ts'
import { verifyGenuineFileChangeAsync } from './raster_source_fingerprint.ts'
import { decodeDvrsV2StripeToFloat32, parseDvrsV2HeaderTable } from './raster_v2_codec.ts'

export interface RasterPackEntry {
  cache_key: string
  codec: number
  etag: string
  length: number
  mask_mtime_ms: number
  mask_sha1?: string
  mask_size?: number
  offset: number
  source_mtime_ms: number
  source_sha1?: string
  source_size?: number
}

let PACK_ACTIVE_FILENAME = 'raster_v2.active'
let PACK_ALIGNMENT_BYTES = 4096
let PACK_DATA_FILENAME = 'raster_v2.dvpk'
let PACK_TOC_FILENAME = 'raster_v2.toc'

let initial_defines = FilepathDefines.get()
let pack_dir =
  initial_defines.root_folders.l_raster_packs ||
  path.join(initial_defines.root_folders.l_raster_cache, 'packs')
let pack_active_path = path.join(pack_dir, PACK_ACTIVE_FILENAME)
let pack_data_path = path.join(pack_dir, PACK_DATA_FILENAME)
let pack_toc_path = path.join(pack_dir, PACK_TOC_FILENAME)

interface PackFdHandle {
  close_requested: boolean
  closed: boolean
  fd: number
  refs: number
}

let is_toc_loaded = false
let last_pack_freshness_check_ms = 0
let loaded_active_name = ''
let loaded_toc_mtime_ms = 0
let pack_fd_handle: PackFdHandle | null = null
let pack_toc_map = new Map<string, RasterPackEntry>()
let pack_write_tail_offset = 0
let write_serial_chain: Promise<void> = Promise.resolve()


/**
 * Acquires a reference-counted handle to the current pack read FD so concurrent reloads or compactions
 * never close an FD while async `fs.read` operations are in flight.
 *
 * @returns {PackFdHandle | null}
 */
function acquirePackFdHandle (): PackFdHandle | null {
  //Function body
  if (!pack_fd_handle || pack_fd_handle.closed)
    return null
  pack_fd_handle.refs++

  //Return statement
  return pack_fd_handle
}


/**
 * Releases a previously acquired pack FD reference and closes the OS descriptor if closure was deferred.
 *
 * @param {PackFdHandle | null} arg0_handle
 *
 * @returns {void}
 */
function releasePackFdHandle (arg0_handle: PackFdHandle | null): void {
  //Convert from parameters
  let handle = arg0_handle

  //Guard clauses
  if (!handle)
    return

  //Function body
  handle.refs = Math.max(0, handle.refs - 1)
  if (handle.close_requested && handle.refs === 0 && !handle.closed) {
    handle.closed = true
    try {
      fs.closeSync(handle.fd)
    } catch {}
  }
}


/**
 * Requests deferred closure of a pack FD handle once all in-flight readers release their references.
 *
 * @param {PackFdHandle | null} arg0_handle
 *
 * @returns {void}
 */
function retirePackFdHandle (arg0_handle: PackFdHandle | null): void {
  //Convert from parameters
  let handle = arg0_handle

  //Guard clauses
  if (!handle || handle.closed)
    return

  //Function body
  handle.close_requested = true
  if (handle.refs === 0) {
    handle.closed = true
    try {
      fs.closeSync(handle.fd)
    } catch {}
  }
}


/**
 * Refreshes `loaded_toc_mtime_ms` after in-process TOC appends so our own writes
 * never falsely trigger a full store reload and FD closure two seconds later.
 *
 * @param {string} arg0_toc_path
 *
 * @returns {void}
 */
function syncLoadedTocMtime (arg0_toc_path: string): void {
  //Convert from parameters
  let toc_path = arg0_toc_path

  //Guard clauses
  if (toc_path !== pack_toc_path)
    return

  //Function body
  try {
    loaded_toc_mtime_ms = fs.statSync(toc_path).mtimeMs
    last_pack_freshness_check_ms = Date.now()
  } catch {}
}

/**
 * Aligns a byte offset upward to the 4 KiB disk sector boundary.
 *
 * @param {number} arg0_bytes
 *
 * @returns {number}
 */
function align4096 (arg0_bytes: number): number {
  //Convert from parameters
  let bytes = arg0_bytes

  //Return statement
  return Math.ceil(bytes/PACK_ALIGNMENT_BYTES)*PACK_ALIGNMENT_BYTES
}


/**
 * Appends a compiled DVRS v2 frame contiguously (4 KiB aligned) to the pack archive and records its TOC entry.
 *
 * @param {string} arg0_cache_key
 * @param {Buffer} arg1_v2_buf
 * @param {object} arg2_meta
 * @param {number} arg2_meta.codec
 * @param {string} arg2_meta.etag
 * @param {number} arg2_meta.mask_mtime_ms
 * @param {number} arg2_meta.source_mtime_ms
 *
 * @returns {Promise<RasterPackEntry>}
 */
export function appendRasterPackEntryAsync (
  arg0_cache_key: string,
  arg1_v2_buf: Buffer,
  arg2_meta: {
    codec: number
    etag: string
    mask_mtime_ms: number
    mask_sha1?: string
    mask_size?: number
    source_mtime_ms: number
    source_sha1?: string
    source_size?: number
  }
): Promise<RasterPackEntry> {
  //Convert from parameters
  let cache_key = arg0_cache_key
  let meta = arg2_meta
  let v2_buf = arg1_v2_buf

  //Declare local instance variables
  let result_promise: Promise<RasterPackEntry>

  //Function body
  ensureRasterPackLoaded()
  let target_data_path = pack_data_path
  let target_dir = pack_dir
  let target_toc_path = pack_toc_path

  result_promise = new Promise<RasterPackEntry>((arg0_resolve, arg1_reject) => {
    write_serial_chain = write_serial_chain.then(async () => {
      try {
        await fs.promises.mkdir(target_dir, { recursive: true })

        let aligned_offset = align4096(pack_write_tail_offset)
        let pad_before = aligned_offset - pack_write_tail_offset
        let padded_len = align4096(v2_buf.length)
        let pad_after = padded_len - v2_buf.length

        let out_fh = await fs.promises.open(target_data_path, fs.existsSync(target_data_path) ? 'r+' : 'w+')
        try {
          if (pad_before > 0) {
            let pre_pad = Buffer.alloc(pad_before)
            await out_fh.write(pre_pad, 0, pad_before, pack_write_tail_offset)
          }
          await out_fh.write(v2_buf, 0, v2_buf.length, aligned_offset)
          if (pad_after > 0) {
            let post_pad = Buffer.alloc(pad_after)
            await out_fh.write(post_pad, 0, pad_after, aligned_offset + v2_buf.length)
          }
        } finally {
          await out_fh.close()
        }

        pack_write_tail_offset = aligned_offset + padded_len

        let entry: RasterPackEntry = {
          cache_key,
          codec: meta.codec,
          etag: meta.etag,
          length: v2_buf.length,
          mask_mtime_ms: meta.mask_mtime_ms,
          mask_sha1: meta.mask_sha1,
          mask_size: meta.mask_size,
          offset: aligned_offset,
          source_mtime_ms: meta.source_mtime_ms,
          source_sha1: meta.source_sha1,
          source_size: meta.source_size,
        }

        let toc_line = `${JSON.stringify(entry)}\n`
        await fs.promises.appendFile(target_toc_path, toc_line, 'utf8')
        if (target_toc_path === pack_toc_path) {
          pack_toc_map.set(cache_key, entry)
          if (!pack_fd_handle && fs.existsSync(target_data_path)) {
            pack_fd_handle = {
              close_requested: false,
              closed: false,
              fd: fs.openSync(target_data_path, 'r'),
              refs: 0,
            }
          }
          syncLoadedTocMtime(target_toc_path)
        }

        arg0_resolve(entry)
      } catch (arg0_err) {
        arg1_reject(arg0_err)
      }
    })
  })

  //Return statement
  return result_promise
}


/**
 * Absorbs a timestamp-only touch (identical SHA-1 content) by updating a TOC entry's stored mtime
 * in memory and appending a metadata-only TOC record without duplicating `.dvpk` payload bytes.
 *
 * @param {string} arg0_cache_key
 * @param {{ mask_mtime_ms?: number; mask_sha1?: string; mask_size?: number; source_mtime_ms?: number; source_sha1?: string; source_size?: number }} arg1_updates
 *
 * @returns {Promise<void>}
 */
export function touchRasterPackEntryMtimeAsync (
  arg0_cache_key: string,
  arg1_updates: {
    mask_mtime_ms?: number
    mask_sha1?: string
    mask_size?: number
    source_mtime_ms?: number
    source_sha1?: string
    source_size?: number
  }
): Promise<void> {
  //Convert from parameters
  let cache_key = arg0_cache_key
  let updates = arg1_updates

  //Function body
  ensureRasterPackLoaded()
  let existing = pack_toc_map.get(cache_key)
  if (!existing)
    return Promise.resolve()

  let updated: RasterPackEntry = {
    ...existing,
    mask_mtime_ms: updates.mask_mtime_ms !== undefined ? updates.mask_mtime_ms : existing.mask_mtime_ms,
    mask_sha1: updates.mask_sha1 !== undefined ? updates.mask_sha1 : existing.mask_sha1,
    mask_size: updates.mask_size !== undefined ? updates.mask_size : existing.mask_size,
    source_mtime_ms: updates.source_mtime_ms !== undefined ? updates.source_mtime_ms : existing.source_mtime_ms,
    source_sha1: updates.source_sha1 !== undefined ? updates.source_sha1 : existing.source_sha1,
    source_size: updates.source_size !== undefined ? updates.source_size : existing.source_size,
  }
  let target_toc_path = pack_toc_path
  pack_toc_map.set(cache_key, updated)

  //Return statement
  return new Promise<void>((arg0_resolve) => {
    write_serial_chain = write_serial_chain.then(async () => {
      try {
        await fs.promises.appendFile(target_toc_path, `${JSON.stringify(updated)}\n`, 'utf8')
        syncLoadedTocMtime(target_toc_path)
      } catch {}
      arg0_resolve()
    })
  })
}


/**
 * Returns a snapshot array of all currently indexed `RasterPackEntry` records from RAM TOC.
 *
 * @returns {RasterPackEntry[]}
 */
export function listRasterPackEntries (): RasterPackEntry[] {
  //Function body
  ensureRasterPackLoaded()

  //Return statement
  return Array.from(pack_toc_map.values())
}


/**
 * Removes pack TOC entries whose underlying source GeoPNG or population mask PNG has genuinely changed
 * (size/SHA-1 verified when mtime advanced) or is missing on disk. Timestamp-only touches with identical
 * SHA-1 bytes are absorbed in-place without dropping the entry.
 * Call `compactRasterPackContiguousAsync()` afterwards to physically reclaim disk space in `.dvpk`.
 *
 * @param {object} [arg0_options]
 * @param {(arg0_entry: RasterPackEntry) => string | undefined} [arg0_options.resolve_mask_path]
 *
 * @returns {Promise<{ kept: number; removed: number; removed_entries: RasterPackEntry[]; touched_refreshed: number }>}
 */
export async function pruneStaleRasterPackEntriesAsync (arg0_options?: {
  resolve_mask_path?: (arg0_entry: RasterPackEntry) => string | undefined
}): Promise<{ kept: number; removed: number; removed_entries: RasterPackEntry[]; touched_refreshed: number }> {
  //Convert from parameters
  let options = arg0_options ? arg0_options : {}

  //Function body
  ensureRasterPackLoaded()

  let kept = 0
  let removed = 0
  let removed_entries: RasterPackEntry[] = []
  let touched_refreshed = 0

  for (let [cache_key, entry] of Array.from(pack_toc_map.entries())) {
    let parts = cache_key.split('|')
    let file_path = parts[parts.length - 1] || ''
    let is_stale = false
    let touched = false
    let next_src_mtime = entry.source_mtime_ms
    let next_mask_mtime = entry.mask_mtime_ms

    if (!file_path) {
      is_stale = true
    } else {
      let src_chk = await verifyGenuineFileChangeAsync(file_path, {
        mtime_ms: entry.source_mtime_ms,
        sha1: entry.source_sha1,
        size: entry.source_size || 0,
      })
      if (src_chk.changed) {
        is_stale = true
      } else if (src_chk.touched_only) {
        next_src_mtime = src_chk.mtime_ms
        touched = true
      }
    }

    if (!is_stale && options.resolve_mask_path) {
      let mask_path = options.resolve_mask_path(entry)
      if (mask_path) {
        if (entry.mask_mtime_ms <= 0) {
          is_stale = true
        } else {
          let mask_chk = await verifyGenuineFileChangeAsync(mask_path, {
            mtime_ms: entry.mask_mtime_ms,
            sha1: entry.mask_sha1,
            size: entry.mask_size || 0,
          })
          if (mask_chk.changed) {
            is_stale = true
          } else if (mask_chk.touched_only) {
            next_mask_mtime = mask_chk.mtime_ms
            touched = true
          }
        }
      }
    }

    if (is_stale) {
      pack_toc_map.delete(cache_key)
      removed_entries.push(entry)
      removed++
    } else {
      if (touched) {
        pack_toc_map.set(cache_key, {
          ...entry,
          mask_mtime_ms: next_mask_mtime,
          source_mtime_ms: next_src_mtime,
        })
        touched_refreshed++
      }
      kept++
    }
  }

  //Return statement
  return { kept, removed, removed_entries, touched_refreshed }
}


/**
 * Compacts and rewrites the pack archive into a single preallocated contiguous NTFS extent,
 * eliminating fragmentation and superseded entries on spinning HDDs.
 *
 * @param {object} [arg0_options]
 * @param {boolean} [arg0_options.prune_stale=false]
 * @param {(arg0_entry: RasterPackEntry) => string | undefined} [arg0_options.resolve_mask_path]
 *
 * @returns {Promise<{ bytes: number; entry_count: number; pruned_count: number }>}
 */
export async function compactRasterPackContiguousAsync (arg0_options?: {
  prune_stale?: boolean
  resolve_mask_path?: (arg0_entry: RasterPackEntry) => string | undefined
}): Promise<{ bytes: number; entry_count: number; pruned_count: number }> {
  //Convert from parameters
  let options = arg0_options ? arg0_options : {}

  //Return statement
  return new Promise<{ bytes: number; entry_count: number; pruned_count: number }>((arg0_resolve, arg1_reject) => {
    write_serial_chain = write_serial_chain.then(async () => {
      try {
        let res = await compactRasterPackContiguousInternalAsync(options)
        arg0_resolve(res)
      } catch (arg0_err) {
        arg1_reject(arg0_err)
      }
    })
  })
}


/**
 * Internal serialised compaction worker executed exclusively inside `write_serial_chain`.
 *
 * @param {{ prune_stale?: boolean; resolve_mask_path?: (arg0_entry: RasterPackEntry) => string | undefined }} arg0_options
 *
 * @returns {Promise<{ bytes: number; entry_count: number; pruned_count: number }>}
 */
async function compactRasterPackContiguousInternalAsync (arg0_options: {
  prune_stale?: boolean
  resolve_mask_path?: (arg0_entry: RasterPackEntry) => string | undefined
}): Promise<{ bytes: number; entry_count: number; pruned_count: number }> {
  //Convert from parameters
  let options = arg0_options

  //Function body
  ensureRasterPackLoaded()

  let pruned_count = 0
  if (options.prune_stale) {
    let pruned = await pruneStaleRasterPackEntriesAsync({
      resolve_mask_path: options.resolve_mask_path,
    })
    pruned_count = pruned.removed
  }

  let entries = Array.from(pack_toc_map.values())
  if (entries.length === 0) {
    if (pruned_count > 0) {
      await fs.promises.mkdir(pack_dir, { recursive: true })
      await fs.promises.writeFile(pack_toc_path, '', 'utf8')
      let prev_pack_path = pack_data_path
      closeRasterPackStore()
      await fs.promises.unlink(prev_pack_path).catch(() => {})
      await fs.promises.unlink(pack_active_path).catch(() => {})
    }
    return { bytes: 0, entry_count: 0, pruned_count }
  }
  let src_handle = acquirePackFdHandle()
  if (!src_handle)
    return { bytes: 0, entry_count: 0, pruned_count }

  //Sort by year first, then layer priority/name so all mapmodes for a given year sit inside one contiguous ~57 MB HDD cylinder
  let priority_layers = [
    'anthromes',
    'land_surface',
    'GDP_nominal_pc',
    'GDP_PPP_pc',
    'population_total',
    'precipitation',
    'temperature',
    'elevation',
  ]
  entries.sort((arg0_a, arg1_b) => {
    let pa = arg0_a.cache_key.split('|')
    let pb = arg1_b.cache_key.split('|')
    let yr_a = pa[3] || ''
    let yr_b = pb[3] || ''
    if (yr_a !== yr_b)
      return yr_a.localeCompare(yr_b)
    let ia = priority_layers.indexOf(pa[1] || '')
    let ib = priority_layers.indexOf(pb[1] || '')
    if (ia !== -1 && ib !== -1 && ia !== ib)
      return ia - ib
    if (ia !== -1 && ib === -1)
      return -1
    if (ib !== -1 && ia === -1)
      return 1
    return arg0_a.cache_key.localeCompare(arg1_b.cache_key)
  })

  let total_bytes = 0
  let plan: Array<{ entry: RasterPackEntry; new_offset: number; padded_len: number }> = []
  for (let i = 0; i < entries.length; i++) {
    let e = entries[i]
    let padded_len = align4096(e.length)
    plan.push({ entry: e, new_offset: total_bytes, padded_len })
    total_bytes += padded_len
  }

  let next_pack_filename = `raster_v2_g${Date.now()}.dvpk`
  let next_pack_path = path.join(pack_dir, next_pack_filename)
  let prev_pack_path = pack_data_path
  let new_toc_lines: string[] = []
  let out_fh = await fs.promises.open(next_pack_path, 'w')

  try {
    //Preallocate full contiguous file extent upfront to prevent NTFS cluster fragmentation
    await out_fh.truncate(total_bytes)
    for (let i = 0; i < plan.length; i++) {
      let item = plan[i]
      let src_buf = await readFdSpanAsync(src_handle.fd, item.entry.offset, item.entry.length)
      if (!src_buf)
        throw new Error(`Failed to read pack entry during compaction: ${item.entry.cache_key}`)
      await out_fh.write(src_buf, 0, src_buf.length, item.new_offset)
      let pad = item.padded_len - src_buf.length
      if (pad > 0)
        await out_fh.write(Buffer.alloc(pad), 0, pad, item.new_offset + src_buf.length)
      let next_entry: RasterPackEntry = {
        ...item.entry,
        offset: item.new_offset,
      }
      new_toc_lines.push(JSON.stringify(next_entry))
    }
    await out_fh.sync()
  } finally {
    await out_fh.close()
    releasePackFdHandle(src_handle)
  }

  let toc_text = `${new_toc_lines.join('\n')}\n`
  let tmp_toc = `${pack_toc_path}.${process.pid}.tmp`
  await fs.promises.writeFile(tmp_toc, toc_text, 'utf8')
  try {
    await fs.promises.rename(tmp_toc, pack_toc_path)
  } catch {
    await fs.promises.writeFile(pack_toc_path, toc_text, 'utf8')
    await fs.promises.unlink(tmp_toc).catch(() => {})
  }
  await fs.promises.writeFile(pack_active_path, next_pack_filename, 'utf8')

  //Swap active pack pointer cleanly and reopen persistent read fd (never blocked by external file locks on Windows)
  closeRasterPackStore()
  pack_data_path = next_pack_path
  ensureRasterPackLoaded()

  //Best-effort cleanup of superseded pack files
  if (prev_pack_path !== next_pack_path)
    await fs.promises.unlink(prev_pack_path).catch(() => {})
  try {
    let files = await fs.promises.readdir(pack_dir)
    for (let i = 0; i < files.length; i++) {
      let f = files[i]
      if (f.startsWith('raster_v2') && f.endsWith('.dvpk') && f !== next_pack_filename)
        await fs.promises.unlink(path.join(pack_dir, f)).catch(() => {})
    }
  } catch {}

  //Return statement
  return { bytes: total_bytes, entry_count: pack_toc_map.size, pruned_count }
}


/**
 * Closes the persistent read file descriptor and resets in-memory pack TOC state.
 *
 * @returns {void}
 */
export function closeRasterPackStore (): void {
  //Function body
  if (pack_fd_handle) {
    let closing = pack_fd_handle
    pack_fd_handle = null
    retirePackFdHandle(closing)
  }
  is_toc_loaded = false
  pack_toc_map.clear()
  pack_write_tail_offset = 0
}


/**
 * Lazily loads the lightweight pack TOC into RAM (< 1 ms) and opens the persistent read-only pack file descriptor.
 *
 * @returns {void}
 */
export function ensureRasterPackLoaded (): void {
  //Guard clauses
  if (is_toc_loaded) {
    //Throttled live freshness check: if another process compacted/updated raster_v2.active or raster_v2.toc,
    //cleanly reopen the pack fd and reload the TOC so a long-lived dev server never wedges on stale file handles.
    let now_ms = Date.now()
    if ((now_ms - last_pack_freshness_check_ms) < 2000)
      return
    last_pack_freshness_check_ms = now_ms
    try {
      let cur_active = fs.existsSync(pack_active_path) ? fs.readFileSync(pack_active_path, 'utf8').trim() : ''
      let cur_toc_mtime = fs.existsSync(pack_toc_path) ? fs.statSync(pack_toc_path).mtimeMs : 0
      if (cur_active === loaded_active_name && cur_toc_mtime === loaded_toc_mtime_ms)
        return
      closeRasterPackStore()
    } catch {
      return
    }
  }

  //Function body
  is_toc_loaded = true
  last_pack_freshness_check_ms = Date.now()
  pack_toc_map.clear()
  pack_write_tail_offset = 0

  try {
    if (!fs.existsSync(pack_dir))
      fs.mkdirSync(pack_dir, { recursive: true })

    if (fs.existsSync(pack_active_path)) {
      let active_name = fs.readFileSync(pack_active_path, 'utf8').trim()
      loaded_active_name = active_name
      if (active_name) {
        let candidate = path.join(pack_dir, active_name)
        if (fs.existsSync(candidate))
          pack_data_path = candidate
      }
    } else {
      loaded_active_name = ''
    }

    let file_size = 0
    if (fs.existsSync(pack_data_path)) {
      let st = fs.statSync(pack_data_path)
      file_size = st.size
      pack_write_tail_offset = file_size
      pack_fd_handle = {
        close_requested: false,
        closed: false,
        fd: fs.openSync(pack_data_path, 'r'),
        refs: 0,
      }
    }

    if (fs.existsSync(pack_toc_path) && file_size > 0) {
      loaded_toc_mtime_ms = fs.statSync(pack_toc_path).mtimeMs
      let raw = fs.readFileSync(pack_toc_path, 'utf8')
      let lines = raw.split('\n')
      for (let i = 0; i < lines.length; i++) {
        let line = lines[i].trim()
        if (!line)
          continue
        try {
          let parsed = JSON.parse(line) as RasterPackEntry
          if (
            parsed &&
            typeof parsed.cache_key === 'string' &&
            Number.isFinite(parsed.offset) &&
            Number.isFinite(parsed.length) &&
            parsed.offset >= 0 &&
            parsed.length >= DVRS_HEADER_BYTES &&
            parsed.offset + parsed.length <= file_size
          ) {
            pack_toc_map.set(parsed.cache_key, parsed)
            let end_aligned = align4096(parsed.offset + parsed.length)
            if (end_aligned > pack_write_tail_offset)
              pack_write_tail_offset = end_aligned
          }
        } catch {}
      }
    }
  } catch (arg0_err) {
    console.warn('[RasterPackStore] Failed to load pack TOC:', arg0_err)
  }
}


/**
 * Returns the current pack archive directory and data file paths.
 *
 * @returns {{ data_path: string; dir: string; entry_count: number; toc_path: string }}
 */
export function getRasterPackPaths (): {
  data_path: string
  dir: string
  entry_count: number
  toc_path: string
} {
  //Function body
  ensureRasterPackLoaded()

  //Return statement
  return {
    data_path: pack_data_path,
    dir: pack_dir,
    entry_count: pack_toc_map.size,
    toc_path: pack_toc_path,
  }
}


/**
 * Looks up a packed DVRS v2 entry in O(1) from the in-RAM TOC without touching disk.
 *
 * @param {string} arg0_cache_key
 *
 * @returns {RasterPackEntry | null}
 */
export function lookupRasterPackEntry (arg0_cache_key: string): RasterPackEntry | null {
  //Convert from parameters
  let cache_key = arg0_cache_key

  //Function body
  ensureRasterPackLoaded()

  //Return statement
  return pack_toc_map.get(cache_key) || null
}


/**
 * Reads an entire packed DVRS v2 frame into a Buffer using the persistent file descriptor.
 *
 * @param {RasterPackEntry} arg0_entry
 *
 * @returns {Promise<Buffer | null>}
 */
export async function readRasterPackBufferAsync (arg0_entry: RasterPackEntry): Promise<Buffer | null> {
  //Convert from parameters
  let entry = arg0_entry

  //Function body
  ensureRasterPackLoaded()
  let handle = acquirePackFdHandle()
  if (!handle)
    return null

  try {
    //Return statement
    return await readFdSpanAsync(handle.fd, entry.offset, entry.length)
  } finally {
    releasePackFdHandle(handle)
  }
}


/**
 * Refreshes the pack store paths from common/layers/filepath_defines.json5.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {void}
 */
export function refreshRasterPackPaths (arg0_config_dir?: string): void {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let defines = FilepathDefines.get(config_dir)

  //Function body
  closeRasterPackStore()
  pack_dir =
    defines.root_folders.l_raster_packs ||
    path.join(defines.root_folders.l_raster_cache, 'packs')
  pack_active_path = path.join(pack_dir, PACK_ACTIVE_FILENAME)
  pack_data_path = path.join(pack_dir, PACK_DATA_FILENAME)
  pack_toc_path = path.join(pack_dir, PACK_TOC_FILENAME)
  ensureRasterPackLoaded()
}


/**
 * Samples a single full-resolution pixel directly from disk by reading only the 1024-byte header
 * and the single matching compressed stripe from the persistent pack file descriptor.
 *
 * @param {RasterPackEntry} arg0_entry
 * @param {number} arg1_pixel_x
 * @param {number} arg2_pixel_y
 *
 * @returns {Promise<{ height: number; value: number | null; width: number } | null>}
 */
export async function sampleRasterPackPixelAsync (
  arg0_entry: RasterPackEntry,
  arg1_pixel_x: number,
  arg2_pixel_y: number
): Promise<{ height: number; value: number | null; width: number } | null> {
  //Convert from parameters
  let entry = arg0_entry
  let px = arg1_pixel_x
  let py = arg2_pixel_y

  //Function body
  ensureRasterPackLoaded()
  let handle = acquirePackFdHandle()
  if (!handle)
    return null

  try {
    let fd = handle.fd
    let hdr_buf = await readFdSpanAsync(fd, entry.offset, DVRS_HEADER_BYTES)
    if (!hdr_buf)
      return null

    let table = parseDvrsV2HeaderTable(hdr_buf)
    if (!table || px < 0 || px >= table.width || py < 0 || py >= table.height)
      return null

    for (let s = 0; s < table.stripes.length; s++) {
      let st = table.stripes[s]
      if (py >= st.y0 && py < st.y0 + st.rows) {
        let comp = await readFdSpanAsync(fd, entry.offset + st.offset, st.comp_len)
        if (!comp)
          return null
        let stripe_f32 = decodeDvrsV2StripeToFloat32(comp, table.width, st.rows, table.codec)
        let val = stripe_f32[(py - st.y0)*table.width + px]
        return {
          height: table.height,
          value: Number.isFinite(val) ? val : null,
          width: table.width,
        }
      }
    }

    //Return statement
    return null
  } finally {
    releasePackFdHandle(handle)
  }
}


/**
 * Helper to read an exact byte span from an open file descriptor.
 *
 * @param {number} arg0_fd
 * @param {number} arg1_offset
 * @param {number} arg2_length
 *
 * @returns {Promise<Buffer | null>}
 */
function readFdSpanAsync (arg0_fd: number, arg1_offset: number, arg2_length: number): Promise<Buffer | null> {
  //Convert from parameters
  let fd = arg0_fd
  let length = arg2_length
  let offset = arg1_offset

  //Declare local instance variables
  let out = Buffer.allocUnsafe(length)
  let total = 0

  //Return statement
  return new Promise<Buffer | null>((arg0_resolve) => {
    function step () {
      fs.read(fd, out, total, length - total, offset + total, (arg0_err, arg1_bytes) => {
        if (arg0_err || arg1_bytes <= 0) {
          arg0_resolve(null)
          return
        }
        total += arg1_bytes
        if (total >= length)
          arg0_resolve(out)
        else
          step()
      })
    }
    step()
  })
}


/**
 * Streams a contiguous DVRS v2 pack entry directly from the persistent pack file descriptor
 * to an HTTP ServerResponse using double-buffered pipelined pread chunks (zero open/stat/decompress).
 *
 * @param {RasterPackEntry} arg0_entry
 * @param {ServerResponse} arg1_res
 * @param {AbortSignal} [arg2_signal]
 * @param {number} [arg3_chunk_bytes=1048576]
 *
 * @returns {Promise<boolean>}
 */
export async function streamRasterPackEntryToResponseAsync (
  arg0_entry: RasterPackEntry,
  arg1_res: ServerResponse,
  arg2_signal?: AbortSignal,
  arg3_chunk_bytes?: number
): Promise<boolean> {
  //Convert from parameters
  let chunk_bytes = Math.max(262144, arg3_chunk_bytes || 1048576)
  let entry = arg0_entry
  let res = arg1_res
  let signal = arg2_signal

  //Function body
  ensureRasterPackLoaded()
  if (signal?.aborted || res.writableEnded || res.destroyed)
    return false

  let handle = acquirePackFdHandle()
  if (!handle)
    return false

  try {
    let fd = handle.fd

    //Single-read fast path for compact frames (e.g. anthromes, land_surface <= chunk_bytes)
    if (entry.length <= chunk_bytes) {
      let buf = await readFdSpanAsync(fd, entry.offset, entry.length)
      if (!buf || signal?.aborted || res.writableEnded || res.destroyed)
        return false
      res.end(buf)
      return true
    }

    //3-deep UASP-friendly overlapped streaming:
    //Send a 1 MiB head chunk immediately for fast TTFB while queuing two 4 MiB body reads concurrently
    let file_cursor = entry.offset
    let head_bytes = Math.min(1048576, chunk_bytes, entry.length)
    let remaining = entry.length
    let queue: Array<Promise<Buffer | null>> = []

    let enqueueNextRead = (arg0_max_len: number): void => {
      if (remaining <= 0)
        return
      let want = Math.min(arg0_max_len, remaining)
      let off = file_cursor
      file_cursor += want
      remaining -= want
      queue.push(readFdSpanAsync(fd, off, want))
    }

    //Keep 3 contiguous reads in flight at all times so spinning HDD UASP NCQ never misses a platter rotation
    enqueueNextRead(head_bytes)
    enqueueNextRead(chunk_bytes)
    enqueueNextRead(chunk_bytes)

    for (; queue.length > 0; ) {
      let chunk = await queue.shift()!
      if (!chunk || signal?.aborted || res.writableEnded || res.destroyed)
        return false

      if (remaining > 0)
        enqueueNextRead(chunk_bytes)

      if (queue.length === 0) {
        res.end(chunk)
        return true
      }

      let ok = res.write(chunk)
      if (!ok) {
        await new Promise<void>((arg0_resolve) => {
          if (res.writableEnded || res.destroyed || signal?.aborted) {
            arg0_resolve()
            return
          }
          let on_finish = () => {
            res.off('drain', on_finish)
            res.off('close', on_finish)
            res.off('error', on_finish)
            signal?.removeEventListener('abort', on_finish)
            arg0_resolve()
          }
          res.once('drain', on_finish)
          res.once('close', on_finish)
          res.once('error', on_finish)
          signal?.addEventListener('abort', on_finish, { once: true })
        })
      }
    }

    //Return statement
    return true
  } finally {
    releasePackFdHandle(handle)
  }
}
