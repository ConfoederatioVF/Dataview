/**
 * Optimised two-tier URL hash store for Confoederatio Dataview's dual-routing
 * architecture, with a strictly enforced 1 GiB (1 073 741 824 bytes) maximum
 * on-disk footprint:
 *
 * - **Tier 1 (RAM-only passive LRU — 0 bytes on disk):** Casual camera panning
 *   and timeline scrubbing (`pin: false`) stay purely in a bounded in-memory LRU
 *   (`store_ram_ephemeral_max_entries`), eliminating disk write amplification.
 * - **Tier 2 (256-shard gzip-compressed persistent disk store — <= 1 GiB max):**
 *   Only explicitly shared (`pin: true`) or externally visited (`GET /v/<hash>`)
 *   URLs are persisted into compact TSV-in-gzip shards (`shards/<00..ff>.gz`,
 *   ~20 bytes/URL compressed, holding ~50M unique links within 1 GiB).
 *   Total on-disk bytes are tracked in O(1) and enforced via oldest-accessed
 *   shard pruning whenever disk usage exceeds `store_max_disk_bytes`.
 *
 * @module core/server/url_hash_store
 */

import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import {
  HASH_TOKEN_REGEX,
  computeShortUrlHash,
  formatHashUrlPath,
  type UrlRoutingConfig,
} from '../framework/utils/url_hash_codec.ts'
import { loadUrlRoutingConfig } from './url_routing_server.ts'

export interface UrlHashRecord {
  created_ms: number
  last_accessed_ms: number
  pinned: boolean
  semantic_path: string
}

export interface RegisterHashOptions {
  max_disk_bytes_override?: number
  now_ms?: number
  pin?: boolean
}

export interface RegisterHashResult {
  created: boolean
  hash: string
  pinned: boolean
  public_path: string
  semantic_path: string
}

export interface ResolveHashOptions {
  max_disk_bytes_override?: number
  now_ms?: number
  promote_on_hit?: boolean
}

export interface UrlHashStoreStats {
  disk_bytes: number
  ephemeral_ram: number
  max_disk_bytes: number
  persistent_ram_cache: number
  shard_files: number
}

interface ShardRecord {
  accessed_sec: number
  created_sec: number
  semantic_path: string
}

interface StoreInstance {
  dirty_shards: Map<number, Map<string, ShardRecord>>
  ephemeral_ram: Map<string, UrlHashRecord>
  flush_timer: NodeJS.Timeout | null
  persistent_ram: Map<string, UrlHashRecord>
  shard_count: number
  shard_sizes: Map<number, number>
  shards_dir: string
  store_dir: string
  total_disk_bytes: number
}

let ACCESS_TOUCH_INTERVAL_SEC = 3600
let DIRTY_SHARD_FLUSH_DEBOUNCE_MS = 250
let MAX_HARD_DISK_CAP_BYTES = 1073741824
let store_instances = new Map<string, StoreInstance>()


/**
 * Computes a deterministic shard bucket index in `[0, arg1_shard_count)` for a Base62 hash token.
 *
 * @param {string} arg0_hash
 * @param {number} arg1_shard_count
 *
 * @returns {number}
 */
function computeShardIndex (arg0_hash: string, arg1_shard_count: number): number {
  //Convert from parameters
  let hash = arg0_hash
  let shard_count = Math.max(1, Math.trunc(arg1_shard_count))

  //Declare local instance variables
  let h = 2166136261

  //Function body
  for (let i = 0; i < hash.length; i++) {
    h ^= hash.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }

  //Return statement
  return h % shard_count
}


/**
 * Formats a shard index into its filename (`00.gz`..`ff.gz`).
 *
 * @param {number} arg0_shard_idx
 *
 * @returns {string}
 */
function formatShardFilename (arg0_shard_idx: number): string {
  //Convert from parameters
  let shard_idx = Math.max(0, Math.trunc(arg0_shard_idx))

  //Return statement
  return `${shard_idx.toString(16).padStart(2, '0')}.gz`
}


/**
 * Resolves the effective on-disk byte budget, strictly capped at 1 GiB (1 073 741 824 bytes).
 *
 * @param {UrlRoutingConfig} arg0_cfg
 * @param {number} [arg1_override]
 *
 * @returns {number}
 */
function resolveEffectiveMaxDiskBytes (
  arg0_cfg: UrlRoutingConfig,
  arg1_override?: number
): number {
  //Convert from parameters
  let cfg = arg0_cfg
  let override = arg1_override

  //Declare local instance variables
  let raw = (override !== undefined && Number.isFinite(override) && override > 0)
    ? Math.trunc(override)
    : cfg.store_max_disk_bytes

  //Return statement
  return Math.max(512, Math.min(MAX_HARD_DISK_CAP_BYTES, raw))
}


/**
 * Inserts or refreshes an entry inside a bounded in-memory LRU `Map`.
 *
 * @param {Map<string, UrlHashRecord>} arg0_map
 * @param {string} arg1_hash
 * @param {UrlHashRecord} arg2_record
 * @param {number} arg3_max_entries
 *
 * @returns {void}
 */
function setBoundedLruEntry (
  arg0_map: Map<string, UrlHashRecord>,
  arg1_hash: string,
  arg2_record: UrlHashRecord,
  arg3_max_entries: number
): void {
  //Convert from parameters
  let hash = arg1_hash
  let map = arg0_map
  let max_entries = Math.max(64, Math.trunc(arg3_max_entries))
  let record = arg2_record

  //Function body
  if (map.has(hash))
    map.delete(hash)
  for (; map.size >= max_entries;) {
    let oldest = map.keys().next().value
    if (oldest !== undefined)
      map.delete(oldest)
    else
      break
  }
  map.set(hash, record)
}


/**
 * Reads and decompresses a single shard file (`shards/<xx>.gz`) into a `Map<hash, ShardRecord>`.
 *
 * @param {StoreInstance} arg0_store
 * @param {number} arg1_shard_idx
 *
 * @returns {Map<string, ShardRecord>}
 */
function readShardFromDisk (
  arg0_store: StoreInstance,
  arg1_shard_idx: number
): Map<string, ShardRecord> {
  //Convert from parameters
  let shard_idx = arg1_shard_idx
  let store = arg0_store

  //Declare local instance variables
  let dirty_pending = store.dirty_shards.get(shard_idx)
  let records = new Map<string, ShardRecord>()
  let shard_path = path.join(store.shards_dir, formatShardFilename(shard_idx))

  //Function body
  if (fs.existsSync(shard_path)) {
    try {
      let compressed = fs.readFileSync(shard_path)
      let raw_text = zlib.gunzipSync(compressed).toString('utf-8')
      let lines = raw_text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        let line = lines[i]
        if (!line)
          continue
        let t1 = line.indexOf('\t')
        if (t1 <= 0)
          continue
        let t2 = line.indexOf('\t', t1 + 1)
        if (t2 <= t1 + 1)
          continue
        let t3 = line.indexOf('\t', t2 + 1)
        if (t3 <= t2 + 1)
          continue
        let h = line.slice(0, t1)
        let c_sec = parseInt(line.slice(t1 + 1, t2), 10)
        let a_sec = parseInt(line.slice(t2 + 1, t3), 10)
        let p = line.slice(t3 + 1)
        if (HASH_TOKEN_REGEX.test(h) && p.startsWith('/')) {
          records.set(h, {
            accessed_sec: Number.isFinite(a_sec) ? a_sec : Math.floor(Date.now()/1000),
            created_sec: Number.isFinite(c_sec) ? c_sec : Math.floor(Date.now()/1000),
            semantic_path: p,
          })
        }
      }
    } catch (arg0_err) {
      console.error(`[UrlHashStore] Failed reading shard ${formatShardFilename(shard_idx)}:`, arg0_err)
    }
  }

  if (dirty_pending) {
    dirty_pending.forEach((arg0_rec, arg1_hash) => {
      records.set(arg1_hash, arg0_rec)
    })
  }

  //Return statement
  return records
}


/**
 * Atomically compresses and writes a shard `Map<hash, ShardRecord>` to `shards/<xx>.gz`,
 * updating O(1) disk byte accounting. Deletes the shard file if empty.
 *
 * @param {StoreInstance} arg0_store
 * @param {number} arg1_shard_idx
 * @param {Map<string, ShardRecord>} arg2_records
 *
 * @returns {number}
 */
function writeShardToDisk (
  arg0_store: StoreInstance,
  arg1_shard_idx: number,
  arg2_records: Map<string, ShardRecord>
): number {
  //Convert from parameters
  let records = arg2_records
  let shard_idx = arg1_shard_idx
  let store = arg0_store

  //Declare local instance variables
  let prev_size = store.shard_sizes.get(shard_idx) || 0
  let shard_path = path.join(store.shards_dir, formatShardFilename(shard_idx))

  //Function body
  if (records.size === 0) {
    try {
      if (fs.existsSync(shard_path))
        fs.unlinkSync(shard_path)
    } catch {}
    store.shard_sizes.delete(shard_idx)
    store.total_disk_bytes = Math.max(0, store.total_disk_bytes - prev_size)
    return 0
  }

  let lines: string[] = []
  records.forEach((arg0_rec, arg1_hash) => {
    lines.push(`${arg1_hash}\t${arg0_rec.created_sec}\t${arg0_rec.accessed_sec}\t${arg0_rec.semantic_path}\n`)
  })

  try {
    if (!fs.existsSync(store.shards_dir))
      fs.mkdirSync(store.shards_dir, { recursive: true })
    let compressed = zlib.gzipSync(Buffer.from(lines.join(''), 'utf-8'), { level: 6 })
    let tmp_path = `${shard_path}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp_path, compressed)
    fs.renameSync(tmp_path, shard_path)

    let next_size = compressed.length
    store.shard_sizes.set(shard_idx, next_size)
    store.total_disk_bytes = Math.max(0, store.total_disk_bytes - prev_size) + next_size
    return next_size
  } catch (arg0_err) {
    console.error(`[UrlHashStore] Failed writing shard ${formatShardFilename(shard_idx)}:`, arg0_err)
    return prev_size
  }
}


/**
 * Enforces the hard on-disk byte budget (`<= 1 GiB`) by trimming oldest-accessed entries
 * from the largest shards until total disk footprint falls to `target_ratio * max_disk_bytes`.
 *
 * @param {StoreInstance} arg0_store
 * @param {UrlRoutingConfig} arg1_cfg
 * @param {number} arg2_max_disk_bytes
 *
 * @returns {number}
 */
function enforceDiskCap (
  arg0_store: StoreInstance,
  arg1_cfg: UrlRoutingConfig,
  arg2_max_disk_bytes: number
): number {
  //Convert from parameters
  let cfg = arg1_cfg
  let max_disk_bytes = arg2_max_disk_bytes
  let store = arg0_store

  //Guard clauses
  if (store.total_disk_bytes <= max_disk_bytes)
    return 0

  //Declare local instance variables
  let evicted_count = 0
  let target_bytes = Math.max(256, Math.floor(max_disk_bytes*cfg.store_disk_evict_target_ratio))

  //Function body
  for (let pass = 0; pass < 8 && store.total_disk_bytes > target_bytes; pass++) {
    let ranked_shards = Array.from(store.shard_sizes.entries())
      .filter((arg0_pair) => arg0_pair[1] > 0)
      .sort((arg0_a, arg1_b) => arg1_b[1] - arg0_a[1])

    if (ranked_shards.length === 0)
      break

    let bytes_before_pass = store.total_disk_bytes

    for (let i = 0; i < ranked_shards.length && store.total_disk_bytes > target_bytes; i++) {
      let shard_idx = ranked_shards[i][0]
      let shard_map = readShardFromDisk(store, shard_idx)
      if (shard_map.size === 0) {
        writeShardToDisk(store, shard_idx, shard_map)
        continue
      }

      //Sort oldest-accessed first and evict at least 25% (minimum 1) of this shard
      let ordered = Array.from(shard_map.entries()).sort(
        (arg0_a, arg1_b) => arg0_a[1].accessed_sec - arg1_b[1].accessed_sec
      )
      let drop_count = (shard_map.size === 1)
        ? 1
        : Math.max(1, Math.ceil(ordered.length*0.25))

      for (let x = 0; x < drop_count; x++) {
        let drop_hash = ordered[x][0]
        shard_map.delete(drop_hash)
        store.persistent_ram.delete(drop_hash)
        evicted_count += 1
      }

      store.dirty_shards.delete(shard_idx)
      writeShardToDisk(store, shard_idx, shard_map)
    }

    if (store.total_disk_bytes >= bytes_before_pass)
      break
  }

  //Return statement
  return evicted_count
}


/**
 * Flushes all queued dirty persistent shard mutations atomically to disk and enforces the disk cap.
 *
 * @param {StoreInstance} arg0_store
 * @param {UrlRoutingConfig} arg1_cfg
 * @param {number} [arg2_max_disk_bytes_override]
 *
 * @returns {void}
 */
function flushDirtyShardsToDisk (
  arg0_store: StoreInstance,
  arg1_cfg: UrlRoutingConfig,
  arg2_max_disk_bytes_override?: number
): void {
  //Convert from parameters
  let cfg = arg1_cfg
  let max_override = arg2_max_disk_bytes_override
  let store = arg0_store

  //Function body
  if (store.flush_timer) {
    clearTimeout(store.flush_timer)
    store.flush_timer = null
  }

  if (store.dirty_shards.size === 0)
    return

  let shard_indices = Array.from(store.dirty_shards.keys())
  for (let i = 0; i < shard_indices.length; i++) {
    let shard_idx = shard_indices[i]
    let merged = readShardFromDisk(store, shard_idx)
    store.dirty_shards.delete(shard_idx)
    writeShardToDisk(store, shard_idx, merged)
  }

  let effective_cap = resolveEffectiveMaxDiskBytes(cfg, max_override)
  if (store.total_disk_bytes > effective_cap)
    enforceDiskCap(store, cfg, effective_cap)
}


/**
 * Migrates any pinned records from legacy `snapshot.json`/`journal.ndjson` into the compressed
 * shard store and deletes those legacy uncompressed files cleanly.
 *
 * @param {StoreInstance} arg0_store
 * @param {UrlRoutingConfig} arg1_cfg
 *
 * @returns {void}
 */
function migrateLegacyNdjsonIfPresent (arg0_store: StoreInstance, arg1_cfg: UrlRoutingConfig): void {
  //Convert from parameters
  let cfg = arg1_cfg
  let store = arg0_store

  //Declare local instance variables
  let legacy_journal = path.join(store.store_dir, 'journal.ndjson')
  let legacy_snapshot = path.join(store.store_dir, 'snapshot.json')
  let migrated_count = 0

  //Guard clauses
  if (!fs.existsSync(legacy_journal) && !fs.existsSync(legacy_snapshot))
    return

  //Function body
  let stageRecord = (arg0_hash: string, arg1_path: string, arg2_created_ms: number, arg3_accessed_ms: number, arg4_pinned: boolean) => {
    if (!arg4_pinned || !HASH_TOKEN_REGEX.test(arg0_hash) || !arg1_path.startsWith('/'))
      return
    let shard_idx = computeShardIndex(arg0_hash, store.shard_count)
    let dirty_map = store.dirty_shards.get(shard_idx)
    if (!dirty_map) {
      dirty_map = new Map<string, ShardRecord>()
      store.dirty_shards.set(shard_idx, dirty_map)
    }
    dirty_map.set(arg0_hash, {
      accessed_sec: Math.floor((arg3_accessed_ms || Date.now())/1000),
      created_sec: Math.floor((arg2_created_ms || Date.now())/1000),
      semantic_path: arg1_path,
    })
    migrated_count += 1
  }

  if (fs.existsSync(legacy_snapshot)) {
    try {
      let raw = JSON.parse(fs.readFileSync(legacy_snapshot, 'utf-8'))
      let entries = raw?.entries
      if (entries && typeof entries === 'object') {
        let keys = Object.keys(entries)
        for (let i = 0; i < keys.length; i++) {
          let h = keys[i]
          let rec = entries[h]
          if (rec && typeof rec.p === 'string')
            stageRecord(h, rec.p, Number(rec.c) || Date.now(), Number(rec.a) || Date.now(), Boolean(rec.n))
        }
      }
    } catch {}
  }

  if (fs.existsSync(legacy_journal)) {
    try {
      let lines = fs.readFileSync(legacy_journal, 'utf-8').split('\n')
      for (let i = 0; i < lines.length; i++) {
        let line = lines[i].trim()
        if (!line)
          continue
        try {
          let op = JSON.parse(line)
          if (op && typeof op.h === 'string' && typeof op.p === 'string')
            stageRecord(op.h, op.p, Number(op.c) || Date.now(), Number(op.a) || Date.now(), Boolean(op.n))
        } catch {}
      }
    } catch {}
  }

  if (migrated_count > 0)
    flushDirtyShardsToDisk(store, cfg)

  try {
    if (fs.existsSync(legacy_journal))
      fs.unlinkSync(legacy_journal)
  } catch {}
  try {
    if (fs.existsSync(legacy_snapshot))
      fs.unlinkSync(legacy_snapshot)
  } catch {}
}


/**
 * Returns (or lazily initialises) the `StoreInstance` bound to `arg0_store_dir`,
 * scanning only shard file sizes on startup (O(256) stats, zero full-table RAM bloat).
 *
 * @param {string} arg0_store_dir
 * @param {UrlRoutingConfig} arg1_cfg
 *
 * @returns {StoreInstance}
 */
function getOrInitStoreInstance (arg0_store_dir: string, arg1_cfg: UrlRoutingConfig): StoreInstance {
  //Convert from parameters
  let cfg = arg1_cfg
  let store_dir = path.resolve(arg0_store_dir)

  //Declare local instance variables
  let existing = store_instances.get(store_dir)

  //Guard clauses
  if (existing)
    return existing

  //Function body
  let shards_dir = path.join(store_dir, 'shards')
  let instance: StoreInstance = {
    dirty_shards: new Map<number, Map<string, ShardRecord>>(),
    ephemeral_ram: new Map<string, UrlHashRecord>(),
    flush_timer: null,
    persistent_ram: new Map<string, UrlHashRecord>(),
    shard_count: cfg.store_shard_count,
    shard_sizes: new Map<number, number>(),
    shards_dir: shards_dir,
    store_dir: store_dir,
    total_disk_bytes: 0,
  }

  if (fs.existsSync(shards_dir)) {
    try {
      let files = fs.readdirSync(shards_dir)
      for (let i = 0; i < files.length; i++) {
        let fname = files[i]
        let m = fname.match(/^([0-9a-f]{2,4})\.gz$/i)
        if (!m)
          continue
        let shard_idx = parseInt(m[1], 16)
        if (!Number.isFinite(shard_idx) || shard_idx < 0 || shard_idx >= instance.shard_count)
          continue
        try {
          let st = fs.statSync(path.join(shards_dir, fname))
          instance.shard_sizes.set(shard_idx, st.size)
          instance.total_disk_bytes += st.size
        } catch {}
      }
    } catch (arg0_err) {
      console.error('[UrlHashStore] Failed scanning shard directory:', arg0_err)
    }
  }

  store_instances.set(store_dir, instance)
  migrateLegacyNdjsonIfPresent(instance, cfg)

  //Return statement
  return instance
}


/**
 * Looks up a hash across RAM tiers first and then the single corresponding gzipped shard on disk.
 *
 * @param {StoreInstance} arg0_store
 * @param {UrlRoutingConfig} arg1_cfg
 * @param {string} arg2_hash
 *
 * @returns {{ record: UrlHashRecord; tier: 'ephemeral' | 'persistent' } | null}
 */
function lookupAcrossTiers (
  arg0_store: StoreInstance,
  arg1_cfg: UrlRoutingConfig,
  arg2_hash: string
): { record: UrlHashRecord; tier: 'ephemeral' | 'persistent' } | null {
  //Convert from parameters
  let cfg = arg1_cfg
  let hash = arg2_hash
  let store = arg0_store

  //Function body
  let pers_hit = store.persistent_ram.get(hash)
  if (pers_hit)
    return { record: pers_hit, tier: 'persistent' }

  let eph_hit = store.ephemeral_ram.get(hash)
  if (eph_hit)
    return { record: eph_hit, tier: 'ephemeral' }

  let shard_idx = computeShardIndex(hash, store.shard_count)
  if (!store.dirty_shards.has(shard_idx) && !store.shard_sizes.has(shard_idx))
    return null

  let shard_map = readShardFromDisk(store, shard_idx)
  let disk_rec = shard_map.get(hash)
  if (!disk_rec)
    return null

  let hydrated: UrlHashRecord = {
    created_ms: disk_rec.created_sec*1000,
    last_accessed_ms: disk_rec.accessed_sec*1000,
    pinned: true,
    semantic_path: disk_rec.semantic_path,
  }
  setBoundedLruEntry(store.persistent_ram, hash, hydrated, cfg.store_ram_persistent_cache_max_entries)

  //Return statement
  return { record: hydrated, tier: 'persistent' }
}


/**
 * Stages a persistent hash record into its shard queue and either flushes immediately
 * (`flush_now = true`, e.g. Share pin) or batches within 250 ms.
 *
 * @param {StoreInstance} arg0_store
 * @param {UrlRoutingConfig} arg1_cfg
 * @param {string} arg2_hash
 * @param {UrlHashRecord} arg3_record
 * @param {boolean} arg4_flush_now
 * @param {number} [arg5_max_disk_bytes_override]
 *
 * @returns {void}
 */
function persistHashRecord (
  arg0_store: StoreInstance,
  arg1_cfg: UrlRoutingConfig,
  arg2_hash: string,
  arg3_record: UrlHashRecord,
  arg4_flush_now: boolean,
  arg5_max_disk_bytes_override?: number
): void {
  //Convert from parameters
  let cfg = arg1_cfg
  let flush_now = Boolean(arg4_flush_now)
  let hash = arg2_hash
  let max_override = arg5_max_disk_bytes_override
  let record = arg3_record
  let store = arg0_store

  //Declare local instance variables
  let shard_idx = computeShardIndex(hash, store.shard_count)
  let shard_rec: ShardRecord = {
    accessed_sec: Math.floor(record.last_accessed_ms/1000),
    created_sec: Math.floor(record.created_ms/1000),
    semantic_path: record.semantic_path,
  }

  //Function body
  store.ephemeral_ram.delete(hash)
  setBoundedLruEntry(store.persistent_ram, hash, record, cfg.store_ram_persistent_cache_max_entries)

  let dirty_map = store.dirty_shards.get(shard_idx)
  if (!dirty_map) {
    dirty_map = new Map<string, ShardRecord>()
    store.dirty_shards.set(shard_idx, dirty_map)
  }
  dirty_map.set(hash, shard_rec)

  if (flush_now) {
    flushDirtyShardsToDisk(store, cfg, max_override)
    return
  }

  if (!store.flush_timer) {
    store.flush_timer = setTimeout(() => {
      store.flush_timer = null
      flushDirtyShardsToDisk(store, cfg, max_override)
    }, DIRTY_SHARD_FLUSH_DEBOUNCE_MS)
    if (typeof store.flush_timer.unref === 'function')
      store.flush_timer.unref()
  }
}


/**
 * Returns live RAM and on-disk storage diagnostics for a store directory.
 *
 * @param {string} arg0_root_dir
 * @param {string} arg1_config_dir
 *
 * @returns {UrlHashStoreStats}
 */
export function getUrlHashStoreStats (
  arg0_root_dir: string,
  arg1_config_dir: string
): UrlHashStoreStats {
  //Convert from parameters
  let config_dir = arg1_config_dir
  let root_dir = arg0_root_dir

  //Declare local instance variables
  let cfg = loadUrlRoutingConfig(config_dir)
  let store_dir = path.resolve(root_dir, cfg.store_dir)
  let store = getOrInitStoreInstance(store_dir, cfg)

  //Return statement
  return {
    disk_bytes: store.total_disk_bytes,
    ephemeral_ram: store.ephemeral_ram.size,
    max_disk_bytes: resolveEffectiveMaxDiskBytes(cfg),
    persistent_ram_cache: store.persistent_ram.size,
    shard_files: store.shard_sizes.size,
  }
}


/**
 * Registers a validated semantic path in the dual-tier hash store:
 * - `pin: false` (passive map repositioning): stored purely in the bounded RAM LRU (0 disk writes).
 * - `pin: true` (Share button): persisted immediately into its compressed on-disk shard (<= 1 GiB cap).
 * Automatically extends hash length up to `hash_max_length` if a theoretical collision ever occurs.
 *
 * @param {string} arg0_root_dir
 * @param {string} arg1_config_dir
 * @param {string} arg2_semantic_path
 * @param {RegisterHashOptions} [arg3_options]
 *
 * @returns {RegisterHashResult}
 */
export function registerShortUrlMapping (
  arg0_root_dir: string,
  arg1_config_dir: string,
  arg2_semantic_path: string,
  arg3_options?: RegisterHashOptions
): RegisterHashResult {
  //Convert from parameters
  let config_dir = arg1_config_dir
  let options = (arg3_options) ? arg3_options : {}
  let root_dir = arg0_root_dir
  let semantic_path = arg2_semantic_path

  //Declare local instance variables
  let cfg = loadUrlRoutingConfig(config_dir)
  let max_disk_override = options.max_disk_bytes_override
  let now_ms = (options.now_ms !== undefined) ? options.now_ms : Date.now()
  let pin = Boolean(options.pin)
  let store_dir = path.resolve(root_dir, cfg.store_dir)
  let store = getOrInitStoreInstance(store_dir, cfg)

  //Function body
  let chosen_hash = ''
  let matched_hit: { record: UrlHashRecord; tier: 'ephemeral' | 'persistent' } | null = null

  for (let len = cfg.hash_length; len <= cfg.hash_max_length; len++) {
    let candidate = computeShortUrlHash(semantic_path, len, cfg.hash_version)
    let hit = lookupAcrossTiers(store, cfg, candidate)
    if (!hit) {
      chosen_hash = candidate
      break
    }
    if (hit.record.semantic_path === semantic_path) {
      chosen_hash = candidate
      matched_hit = hit
      break
    }
  }

  if (!chosen_hash) {
    chosen_hash = computeShortUrlHash(semantic_path, cfg.hash_max_length, cfg.hash_version)
    matched_hit = lookupAcrossTiers(store, cfg, chosen_hash)
  }

  if (matched_hit && matched_hit.record.semantic_path === semantic_path) {
    if (matched_hit.tier === 'persistent') {
      let prev_sec = Math.floor(matched_hit.record.last_accessed_ms/1000)
      let now_sec = Math.floor(now_ms/1000)
      if ((now_sec - prev_sec) >= ACCESS_TOUCH_INTERVAL_SEC) {
        matched_hit.record.last_accessed_ms = now_ms
        persistHashRecord(store, cfg, chosen_hash, matched_hit.record, false, max_disk_override)
      }

      //Return statement
      return {
        created: false,
        hash: chosen_hash,
        pinned: true,
        public_path: formatHashUrlPath(chosen_hash, cfg.hash_prefix),
        semantic_path: semantic_path,
      }
    }

    //Matched in RAM-only ephemeral tier
    matched_hit.record.last_accessed_ms = now_ms
    if (pin) {
      matched_hit.record.pinned = true
      persistHashRecord(store, cfg, chosen_hash, matched_hit.record, true, max_disk_override)
    } else {
      setBoundedLruEntry(store.ephemeral_ram, chosen_hash, matched_hit.record, cfg.store_ram_ephemeral_max_entries)
    }

    //Return statement
    return {
      created: false,
      hash: chosen_hash,
      pinned: matched_hit.record.pinned,
      public_path: formatHashUrlPath(chosen_hash, cfg.hash_prefix),
      semantic_path: semantic_path,
    }
  }

  let new_record: UrlHashRecord = {
    created_ms: now_ms,
    last_accessed_ms: now_ms,
    pinned: pin,
    semantic_path: semantic_path,
  }

  if (pin) {
    persistHashRecord(store, cfg, chosen_hash, new_record, true, max_disk_override)
  } else {
    //Passive map repositioning stays strictly RAM-only (zero disk writes)
    setBoundedLruEntry(store.ephemeral_ram, chosen_hash, new_record, cfg.store_ram_ephemeral_max_entries)
  }

  //Return statement
  return {
    created: true,
    hash: chosen_hash,
    pinned: pin,
    public_path: formatHashUrlPath(chosen_hash, cfg.hash_prefix),
    semantic_path: semantic_path,
  }
}


/**
 * Resets the in-memory store cache for a given directory (used in test harnesses to simulate server restarts).
 *
 * @param {string} [arg0_store_dir]
 * @param {string} [arg1_config_dir]
 *
 * @returns {void}
 */
export function resetUrlHashStoreMemoryForTests (
  arg0_store_dir?: string,
  arg1_config_dir?: string
): void {
  //Convert from parameters
  let cfg = loadUrlRoutingConfig(arg1_config_dir || path.resolve(process.cwd(), 'common'))
  let target_dir = arg0_store_dir ? path.resolve(arg0_store_dir) : ''

  //Function body
  if (target_dir) {
    let inst = store_instances.get(target_dir)
    if (inst) {
      flushDirtyShardsToDisk(inst, cfg)
      store_instances.delete(target_dir)
    }
    return
  }

  store_instances.forEach((arg0_inst) => {
    flushDirtyShardsToDisk(arg0_inst, cfg)
  })
  store_instances.clear()
}


/**
 * Resolves a short Base62 hash from RAM or its compressed on-disk shard, promoting any
 * matched RAM-only passive entry to persistent disk storage when visited externally.
 *
 * @param {string} arg0_root_dir
 * @param {string} arg1_config_dir
 * @param {string} arg2_hash
 * @param {ResolveHashOptions} [arg3_options]
 *
 * @returns {UrlHashRecord | null}
 */
export function resolveShortUrlMapping (
  arg0_root_dir: string,
  arg1_config_dir: string,
  arg2_hash: string,
  arg3_options?: ResolveHashOptions
): UrlHashRecord | null {
  //Convert from parameters
  let config_dir = arg1_config_dir
  let hash = String(arg2_hash || '').trim()
  let options = (arg3_options) ? arg3_options : {}
  let root_dir = arg0_root_dir

  //Guard clauses
  if (!HASH_TOKEN_REGEX.test(hash))
    return null

  //Declare local instance variables
  let cfg = loadUrlRoutingConfig(config_dir)
  let max_disk_override = options.max_disk_bytes_override
  let now_ms = (options.now_ms !== undefined) ? options.now_ms : Date.now()
  let promote_on_hit = options.promote_on_hit !== false
  let store_dir = path.resolve(root_dir, cfg.store_dir)
  let store = getOrInitStoreInstance(store_dir, cfg)
  let hit = lookupAcrossTiers(store, cfg, hash)

  //Guard clauses
  if (!hit)
    return null

  //Function body
  if (hit.tier === 'ephemeral' && promote_on_hit) {
    hit.record.pinned = true
    hit.record.last_accessed_ms = now_ms
    persistHashRecord(store, cfg, hash, hit.record, true, max_disk_override)
  } else if (hit.tier === 'persistent') {
    let prev_sec = Math.floor(hit.record.last_accessed_ms/1000)
    let now_sec = Math.floor(now_ms/1000)
    if ((now_sec - prev_sec) >= ACCESS_TOUCH_INTERVAL_SEC) {
      hit.record.last_accessed_ms = now_ms
      persistHashRecord(store, cfg, hash, hit.record, false, max_disk_override)
    }
  }

  //Return statement
  return { ...hit.record }
}


/**
 * Flushes all pending dirty persistent shards cleanly during server shutdown.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {void}
 */
export function shutdownUrlHashStore (arg0_config_dir?: string): void {
  //Convert from parameters
  let config_dir = arg0_config_dir || ''

  //Declare local instance variables
  let cfg = loadUrlRoutingConfig(config_dir || path.resolve(process.cwd(), 'common'))

  //Function body
  store_instances.forEach((arg0_store) => {
    flushDirtyShardsToDisk(arg0_store, cfg)
  })
}
