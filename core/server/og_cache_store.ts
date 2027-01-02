/**
 * Two-tier RAM LRU + persistent disk cache and hash-to-canonical-path index
 * for OpenGraph dynamic preview JPEGs (`/og/<hash>.jpg`).
 *
 * @module core/server/og_cache_store
 */

import fs from 'fs'
import path from 'path'
import { loadOgConfig } from './og_meta_service.ts'

export interface OgPreviewHeadInfo {
  content_length: number
  etag: string
}

export interface OgHashIndexRecord {
  canonical_path: string
  is_now: boolean
  updated_at_ms: number
}

interface RamCacheEntry {
  buffer: Buffer
  cached_at_ms: number
  etag: string
}

let MAX_HASH_INDEX_ENTRIES = 2000
let MAX_RAM_CACHE_ENTRIES = 64

let hash_index_dirty = false
let hash_index_flush_timer: NodeJS.Timeout | null = null
let hash_index_loaded_dir = ''
let hash_index_map = new Map<string, OgHashIndexRecord>()
let ram_jpeg_cache = new Map<string, RamCacheEntry>()


/**
 * Loads `data/0.socials/og_cache/index.json` once into memory so `/og/<hash>.jpg` resolves across restarts.
 *
 * @param {string} arg0_cache_dir
 *
 * @returns {void}
 */
export function ensureOgHashIndexLoaded (arg0_cache_dir: string): void {
  //Convert from parameters
  let cache_dir = arg0_cache_dir

  //Guard clauses
  if (hash_index_loaded_dir === cache_dir)
    return

  //Declare local instance variables
  let index_path = path.join(cache_dir, 'index.json')

  //Function body
  hash_index_loaded_dir = cache_dir
  try {
    if (fs.existsSync(index_path)) {
      let raw = JSON.parse(fs.readFileSync(index_path, 'utf-8'))
      if (raw && typeof raw === 'object') {
        let keys = Object.keys(raw)
        for (let i = 0; i < keys.length; i++) {
          let h = keys[i]
          let rec = raw[h]
          if (rec && typeof rec.canonical_path === 'string' && !hash_index_map.has(h)) {
            hash_index_map.set(h, {
              canonical_path: rec.canonical_path,
              is_now: Boolean(rec.is_now),
              updated_at_ms: Number(rec.updated_at_ms) || Date.now(),
            })
          }
        }
      }
    }
  } catch {}
}


/**
 * Flushes any pending hash-index updates atomically to `data/0.socials/og_cache/index.json`.
 *
 * @param {string} [arg0_cache_dir]
 *
 * @returns {void}
 */
export function flushOgHashIndexToDisk (arg0_cache_dir?: string): void {
  //Convert from parameters
  let cache_dir = arg0_cache_dir || hash_index_loaded_dir

  //Guard clauses
  if (hash_index_flush_timer) {
    clearTimeout(hash_index_flush_timer)
    hash_index_flush_timer = null
  }
  if (!hash_index_dirty || !cache_dir)
    return

  //Function body
  hash_index_dirty = false
  try {
    if (!fs.existsSync(cache_dir))
      fs.mkdirSync(cache_dir, { recursive: true })
    let out_obj: Record<string, OgHashIndexRecord> = {}
    hash_index_map.forEach((arg0_val, arg1_key) => {
      out_obj[arg1_key] = arg0_val
    })
    let index_path = path.join(cache_dir, 'index.json')
    let tmp_path = `${index_path}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp_path, JSON.stringify(out_obj))
    fs.renameSync(tmp_path, index_path)
  } catch (arg0_err) {
    console.warn('[OgCacheStore] Failed flushing hash index:', arg0_err)
  }
}


/**
 * Checks whether a fresh JPEG exists in RAM or disk cache for fast, accurate `HEAD /og/<hash>.jpg` responses.
 *
 * @param {string} arg0_root_dir
 * @param {string} arg1_config_dir
 * @param {string} arg2_preview_hash
 *
 * @returns {OgPreviewHeadInfo | null}
 */
export function getCachedOgPreviewHead (
  arg0_root_dir: string,
  arg1_config_dir: string,
  arg2_preview_hash: string
): OgPreviewHeadInfo | null {
  //Convert from parameters
  let config_dir = arg1_config_dir
  let preview_hash = arg2_preview_hash
  let root_dir = arg0_root_dir

  //Declare local instance variables
  let og_cfg = loadOgConfig(config_dir)
  let cache_dir = path.resolve(root_dir, og_cfg.cache_dir || 'data/0.socials/og_cache')

  //Function body
  ensureOgHashIndexLoaded(cache_dir)
  let index_rec = hash_index_map.get(preview_hash)
  let ttl_ms = index_rec?.is_now
    ? (og_cfg.cache_ttl_now_ms || 1800000)
    : (og_cfg.cache_ttl_historical_ms || 86400000)

  let mem_entry = ram_jpeg_cache.get(preview_hash)
  if (mem_entry && (Date.now() - mem_entry.cached_at_ms) < ttl_ms)
    return { content_length: mem_entry.buffer.length, etag: mem_entry.etag }

  let disk_path = path.join(cache_dir, `${preview_hash}.jpg`)
  try {
    if (fs.existsSync(disk_path)) {
      let st = fs.statSync(disk_path)
      if (st.size > 512 && (Date.now() - st.mtimeMs) < ttl_ms)
        return { content_length: st.size, etag: `"og-${preview_hash}"` }
    }
  } catch {}

  //Return statement
  return null
}


/**
 * Returns the full hash-index record for a preview hash if registered.
 *
 * @param {string} arg0_cache_dir
 * @param {string} arg1_preview_hash
 *
 * @returns {OgHashIndexRecord | null}
 */
export function getOgHashIndexRecord (
  arg0_cache_dir: string,
  arg1_preview_hash: string
): OgHashIndexRecord | null {
  //Convert from parameters
  let cache_dir = arg0_cache_dir
  let preview_hash = arg1_preview_hash.trim().toLowerCase()

  //Guard clauses
  if (!preview_hash)
    return null

  //Function body
  ensureOgHashIndexLoaded(cache_dir)

  //Return statement
  return hash_index_map.get(preview_hash) || null
}


/**
 * Reads a fresh JPEG buffer from RAM LRU or persistent disk cache, promoting disk hits into RAM.
 *
 * @param {string} arg0_cache_dir
 * @param {string} arg1_preview_hash
 * @param {number} arg2_ttl_ms
 *
 * @returns {{ buffer: Buffer; etag: string } | null}
 */
export function getOgCachedJpeg (
  arg0_cache_dir: string,
  arg1_preview_hash: string,
  arg2_ttl_ms: number
): { buffer: Buffer; etag: string } | null {
  //Convert from parameters
  let cache_dir = arg0_cache_dir
  let preview_hash = arg1_preview_hash
  let ttl_ms = arg2_ttl_ms

  //Declare local instance variables
  let disk_path = path.join(cache_dir, `${preview_hash}.jpg`)
  let etag = `"og-${preview_hash}"`
  let mem_entry = ram_jpeg_cache.get(preview_hash)

  //Function body
  if (mem_entry && (Date.now() - mem_entry.cached_at_ms) < ttl_ms) {
    ram_jpeg_cache.delete(preview_hash)
    ram_jpeg_cache.set(preview_hash, mem_entry)
    return { buffer: mem_entry.buffer, etag: mem_entry.etag }
  }

  try {
    if (fs.existsSync(disk_path)) {
      let st = fs.statSync(disk_path)
      if (st.size > 512 && (Date.now() - st.mtimeMs) < ttl_ms) {
        let disk_buf = fs.readFileSync(disk_path)
        setOgRamCacheEntry(preview_hash, disk_buf, etag)
        return { buffer: disk_buf, etag }
      }
    }
  } catch {}

  //Return statement
  return null
}


/**
 * Reads the root generic banner JPEG from the repository root (or `dist/` fallback).
 *
 * @param {string} arg0_root_dir
 * @param {string} [arg1_filename='og_banner.jpg']
 *
 * @returns {Buffer}
 */
export function readRootBannerBuffer (arg0_root_dir: string, arg1_filename: string = 'og_banner.jpg'): Buffer {
  //Convert from parameters
  let filename = arg1_filename
  let root_dir = arg0_root_dir

  //Declare local instance variables
  let dist_path = path.join(root_dir, 'dist', filename)
  let root_path = path.join(root_dir, filename)

  //Function body
  try {
    if (fs.existsSync(root_path))
      return fs.readFileSync(root_path)
    if (fs.existsSync(dist_path))
      return fs.readFileSync(dist_path)
  } catch {}

  //Return statement
  return Buffer.alloc(0)
}


/**
 * Registers a `<hash> -> canonical_path` mapping in memory and queues an atomic disk flush so
 * clean path-only `/og/<hash>.jpg` URLs resolve immediately with zero query parameters.
 *
 * @param {string} arg0_root_dir
 * @param {string} arg1_config_dir
 * @param {string} arg2_preview_hash
 * @param {string} arg3_canonical_path
 * @param {boolean} [arg4_is_now=false]
 *
 * @returns {void}
 */
export function registerOgPreviewTarget (
  arg0_root_dir: string,
  arg1_config_dir: string,
  arg2_preview_hash: string,
  arg3_canonical_path: string,
  arg4_is_now: boolean = false
): void {
  //Convert from parameters
  let canonical_path = arg3_canonical_path
  let config_dir = arg1_config_dir
  let is_now = Boolean(arg4_is_now)
  let preview_hash = arg2_preview_hash.trim().toLowerCase()
  let root_dir = arg0_root_dir

  //Guard clauses
  if (!preview_hash || !canonical_path)
    return

  //Declare local instance variables
  let og_cfg = loadOgConfig(config_dir)
  let cache_dir = path.resolve(root_dir, og_cfg.cache_dir || 'data/0.socials/og_cache')

  //Function body
  ensureOgHashIndexLoaded(cache_dir)
  let existing = hash_index_map.get(preview_hash)
  if (existing && existing.canonical_path === canonical_path && existing.is_now === is_now)
    return

  if (hash_index_map.has(preview_hash))
    hash_index_map.delete(preview_hash)
  for (; hash_index_map.size >= MAX_HASH_INDEX_ENTRIES;) {
    let oldest = hash_index_map.keys().next().value
    if (oldest !== undefined)
      hash_index_map.delete(oldest)
    else
      break
  }

  hash_index_map.set(preview_hash, { canonical_path, is_now, updated_at_ms: Date.now() })
  hash_index_dirty = true

  if (!hash_index_flush_timer) {
    hash_index_flush_timer = setTimeout(() => {
      hash_index_flush_timer = null
      flushOgHashIndexToDisk(cache_dir)
    }, 300)
    if (typeof hash_index_flush_timer.unref === 'function')
      hash_index_flush_timer.unref()
  }
}


/**
 * Resolves a stored canonical path from a preview hash via the persistent hash index.
 *
 * @param {string} arg0_root_dir
 * @param {string} arg1_config_dir
 * @param {string} arg2_preview_hash
 *
 * @returns {string | null}
 */
export function resolveOgPreviewTargetByHash (
  arg0_root_dir: string,
  arg1_config_dir: string,
  arg2_preview_hash: string
): string | null {
  //Convert from parameters
  let config_dir = arg1_config_dir
  let preview_hash = arg2_preview_hash.trim().toLowerCase()
  let root_dir = arg0_root_dir

  //Guard clauses
  if (!preview_hash)
    return null

  //Declare local instance variables
  let og_cfg = loadOgConfig(config_dir)
  let cache_dir = path.resolve(root_dir, og_cfg.cache_dir || 'data/0.socials/og_cache')
  let rec = getOgHashIndexRecord(cache_dir, preview_hash)

  //Return statement
  return rec ? rec.canonical_path : null
}


/**
 * Inserts a JPEG buffer into the bounded in-memory LRU preview cache.
 *
 * @param {string} arg0_key
 * @param {Buffer} arg1_buffer
 * @param {string} arg2_etag
 *
 * @returns {void}
 */
export function setOgRamCacheEntry (arg0_key: string, arg1_buffer: Buffer, arg2_etag: string): void {
  //Convert from parameters
  let buffer = arg1_buffer
  let etag = arg2_etag
  let key = arg0_key

  //Function body
  if (ram_jpeg_cache.has(key))
    ram_jpeg_cache.delete(key)
  for (; ram_jpeg_cache.size >= MAX_RAM_CACHE_ENTRIES;) {
    let oldest = ram_jpeg_cache.keys().next().value
    if (oldest !== undefined)
      ram_jpeg_cache.delete(oldest)
    else
      break
  }
  ram_jpeg_cache.set(key, { buffer, cached_at_ms: Date.now(), etag })
}


/**
 * Persists a rendered JPEG buffer atomically to disk and prunes oldest entries beyond `arg3_max_entries`.
 *
 * @param {string} arg0_cache_dir
 * @param {string} arg1_preview_hash
 * @param {Buffer} arg2_buffer
 * @param {number} arg3_max_entries
 *
 * @returns {void}
 */
export function writeOgDiskCache (
  arg0_cache_dir: string,
  arg1_preview_hash: string,
  arg2_buffer: Buffer,
  arg3_max_entries: number
): void {
  //Convert from parameters
  let buffer = arg2_buffer
  let cache_dir = arg0_cache_dir
  let disk_path = path.join(cache_dir, `${arg1_preview_hash}.jpg`)
  let max_entries = Math.max(20, arg3_max_entries)

  //Function body
  try {
    if (!fs.existsSync(cache_dir))
      fs.mkdirSync(cache_dir, { recursive: true })
    let tmp_path = `${disk_path}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp_path, buffer)
    fs.renameSync(tmp_path, disk_path)

    let files = fs.readdirSync(cache_dir).filter((arg0_f) => arg0_f.endsWith('.jpg'))
    if (files.length > max_entries) {
      let stats_array = files
        .map((arg0_f) => {
          let full_p = path.join(cache_dir, arg0_f)
          try {
            return { mtime: fs.statSync(full_p).mtimeMs, path: full_p }
          } catch {
            return { mtime: 0, path: full_p }
          }
        })
        .sort((arg0_a, arg1_b) => arg0_a.mtime - arg1_b.mtime)

      let remove_count = stats_array.length - max_entries
      for (let i = 0; i < remove_count; i++) {
        try {
          fs.unlinkSync(stats_array[i].path)
        } catch {}
      }
    }
  } catch (arg0_err) {
    console.warn('[OgCacheStore] Disk cache write failed:', arg0_err)
  }
}
