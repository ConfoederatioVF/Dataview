import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import { UfDate } from '../framework/utils/uf_date.ts'
import type { HistoricalBorderKeyframe } from './atlas_naissance_loader.ts'
import { FilepathDefines } from './filepath_defines.ts'

export let DVM2_MAGIC = 0x324D5644
export let DVM2_HEADER_BYTES = 64
export let DVG2_MAGIC = 0x32475644
export let DVG2_VERSION = 2
export let DVG3_VERSION = 3
export let DVG2_HEADER_BYTES = 32
export let DVG3_DIR_ENTRY_BYTES = 56
export let DVE1_MAGIC = 0x31455644
export let DVE1_HEADER_BYTES = 32

export type SubadminArchiveLevel = 'adm0_defacto' | 'adm0_dejure' | 'adm1' | 'adm2' | 'adm3'

export interface LoadedGeomPage {
  buf: Buffer
  i16: Int16Array
  u16: Uint16Array
  u32: Uint32Array
}

export interface GeomLodArchive {
  archive_version: number
  file_path: string
  fh: fsp.FileHandle | null
  fh_promise: Promise<fsp.FileHandle> | null
  geom_bbox: Float32Array
  geom_count: number
  geom_delta_bytes: Uint32Array
  geom_fill_delta_bytes: Uint32Array
  geom_fill_poly_count: Uint32Array
  geom_fill_vert_count: Uint32Array
  geom_page_id: Uint32Array
  geom_page_off: Uint32Array
  geom_poly_count: Uint32Array
  geom_ring_count: Uint32Array
  geom_tri_count: Uint32Array
  geom_vert_count: Uint32Array
  in_flight_pages: Map<number, Promise<LoadedGeomPage>>
  loaded_pages: Array<LoadedGeomPage | undefined>
  lod_idx: 0 | 1 | 2 | 3
  page_byte_len: Uint32Array
  page_count: number
  page_file_off: Float64Array
  resident_pages: LoadedGeomPage[] | null
}

export interface LoadedSubadminLevel {
  adm_num: 0 | 1 | 2 | 3
  cell_deg: number
  cell_ent_ids: Uint32Array
  cell_offsets: Uint32Array
  ent_bbox: Float32Array
  ent_count: number
  ent_end_ts: Float64Array
  ent_end_year: Int32Array
  ent_id_by_idx: string[] | null
  ent_id_map: Map<string, number> | null
  ent_id_str_idx: Uint32Array
  ent_kf_start: Uint32Array
  ent_start_ts: Float64Array
  ent_start_year: Int32Array
  geom_archives: GeomLodArchive[]
  grid_h: number
  grid_w: number
  kf_end_ts: Float64Array
  kf_endonym_str_idx: Uint32Array
  kf_fill_rgba: Uint32Array
  kf_geom_idx: Int32Array
  kf_name_str_idx: Uint32Array
  kf_source_str_idx: Uint32Array
  kf_start_ts: Float64Array
  kf_state_id: Int32Array
  kf_sym_str_idx: Uint32Array
  large_ent_ids: Uint32Array
  level: SubadminArchiveLevel
  seen_gen: Uint32Array
  str_bytes: Buffer
  str_offsets: Uint32Array
}

interface PageLruEntry {
  arch: GeomLodArchive
  page: LoadedGeomPage
  pid: number
}

let EMPTY_U32 = new Uint32Array(0)
let ALL_ARCHIVE_LEVELS: SubadminArchiveLevel[] = ['adm0_defacto', 'adm0_dejure', 'adm1', 'adm2', 'adm3']
let YEAR_SENTINEL = -2147483648
let cached_levels: Partial<Record<SubadminArchiveLevel, LoadedSubadminLevel>> = {}
let cached_sources_map: Record<string, string> | null = null
let cached_sources_last_check_ms = 0
let cached_sources_mtime = 0
let cached_v3_avail: { checked_ms: number; ok: boolean } | null = null
let loading_level_promises: Partial<Record<SubadminArchiveLevel, Promise<LoadedSubadminLevel | null>>> = {}
let page_lru = new Map<string, PageLruEntry>()

function getStoreClearers (): Array<() => void> {
  let g = globalThis as any
  if (!Array.isArray(g.__atlas_subadmin_clearers))
    g.__atlas_subadmin_clearers = []
  return g.__atlas_subadmin_clearers
}

/**
 * Registers an external clearer callback invoked when `clearSubadminBinaryStore()` runs.
 *
 * @param {() => void} arg0_fn
 *
 * @returns {void}
 */
export function registerSubadminStoreClearer (arg0_fn: () => void): void {
  getStoreClearers().push(arg0_fn)
}

/**
 * Resolves the root folder for DVSB v2 compiled archives (`data/atlas/cache/subadmin_v2`).
 *
 * @returns {string}
 */
export function getSubadminV2Root (): string {
  let defines = FilepathDefines.get()
  return path.join(defines.root_folders.l_atlas, 'cache', 'subadmin_v2')
}

/**
 * Resolves the root folder for DVSB v3 compiled archives (`data/atlas/cache/subadmin_v3`).
 *
 * @returns {string}
 */
export function getSubadminV3Root (): string {
  let defines = FilepathDefines.get()
  return path.join(defines.root_folders.l_atlas, 'cache', 'subadmin_v3')
}

/**
 * Checks whether a specific compiled DVSB v3 level directory has both `meta.dvsb` and `geom_lod0.dvsb` on disk.
 *
 * @param {SubadminArchiveLevel} arg0_level
 *
 * @returns {boolean}
 */
export function isSubadminLevelArchiveAvailable (arg0_level: SubadminArchiveLevel): boolean {
  //Convert from parameters
  let level = arg0_level

  //Declare local instance variables
  let lvl_dir = path.join(getSubadminV3Root(), level)

  //Return statement
  return fs.existsSync(path.join(lvl_dir, 'meta.dvsb')) && fs.existsSync(path.join(lvl_dir, 'geom_lod0.dvsb'))
}

/**
 * Checks whether the compiled DVSB v3 archive exists on disk and `enable_v3_archive` is enabled.
 * Never caches a negative (`false`) result so newly compiled archives are detected immediately.
 *
 * @returns {boolean}
 */
export function isSubadminV3Available (): boolean {
  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling
  if (cfg && (cfg.enable_binary_store === false || cfg.enable_v3_archive === false))
    return false
  let now = Date.now()
  if (cached_v3_avail && cached_v3_avail.ok && (now - cached_v3_avail.checked_ms) < (cfg?.source_mtime_ttl_ms ?? 30000))
    return true
  let ok = isSubadminLevelArchiveAvailable('adm1')
  cached_v3_avail = ok ? { checked_ms: now, ok: true } : null
  return ok
}

/**
 * Resolves the active subadmin binary store root (`subadmin_v3` when available, else `subadmin_v2`).
 *
 * @returns {string}
 */
export function getActiveSubadminRoot (): string {
  if (isSubadminV3Available())
    return getSubadminV3Root()
  let v2_meta = path.join(getSubadminV2Root(), 'adm1', 'meta.dvsb')
  return fs.existsSync(v2_meta) ? getSubadminV2Root() : getSubadminV3Root()
}

/**
 * Checks whether either the compiled DVSB v3 or v2 archive exists on disk and binary store is enabled.
 *
 * @returns {boolean}
 */
export function isSubadminV2Available (): boolean {
  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling
  if (cfg && cfg.enable_binary_store === false)
    return false
  if (isSubadminV3Available())
    return true
  let root = getSubadminV2Root()
  return fs.existsSync(path.join(root, 'adm1', 'meta.dvsb'))
}

/**
 * Parses a hex colour `#rrggbb` into packed `0xRRGGBBff` (`Uint32`), returning `0` if invalid.
 *
 * @param {string} [arg0_hex]
 *
 * @returns {number}
 */
export function packHexColorUint32 (arg0_hex?: string): number {
  if (!arg0_hex || typeof arg0_hex !== 'string')
    return 0
  let s = arg0_hex.trim().replace('#', '')
  if (s.length === 3)
    s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2]
  if (s.length !== 6)
    return 0
  let n = parseInt(s, 16)
  if (Number.isNaN(n))
    return 0
  return (((n >>> 0) << 8) | 0xff) >>> 0
}

/**
 * Loads `subadmin_sources.json` with a configurable TTL stat cache (`source_mtime_ttl_ms`).
 *
 * @returns {Record<string, string>}
 */
export function getSubadminSourcesMapCached (): Record<string, string> {
  let now = Date.now()
  let ttl = getOptimisationConfig().config.atlas_subadmin_scaling?.source_mtime_ttl_ms ?? 30000
  if (cached_sources_map && (now - cached_sources_last_check_ms) < ttl)
    return cached_sources_map

  cached_sources_last_check_ms = now
  let v3_fp = path.join(getSubadminV3Root(), 'subadmin_sources.json')
  let v2_fp = path.join(getSubadminV2Root(), 'subadmin_sources.json')
  let v1_fp = path.join(FilepathDefines.get().root_folders.l_atlas, 'cache', 'subadmin', 'subadmin_sources.json')
  let fp = fs.existsSync(v3_fp) ? v3_fp : (fs.existsSync(v2_fp) ? v2_fp : v1_fp)
  if (!fs.existsSync(fp)) {
    cached_sources_map = {}
    cached_sources_mtime = 0
    return cached_sources_map
  }

  try {
    let mtime = fs.statSync(fp).mtimeMs
    if (cached_sources_map && mtime === cached_sources_mtime)
      return cached_sources_map
    let parsed = JSON.parse(fs.readFileSync(fp, 'utf8'))
    cached_sources_map = parsed.sources || {}
    cached_sources_mtime = mtime
  } catch {
    cached_sources_map = {}
    cached_sources_mtime = 0
  }
  return cached_sources_map!
}

/**
 * Resolves semicolon-separated citation IDs into deduplicated MLA-9 Markdown citations.
 *
 * @param {string | number} [arg0_raw_source]
 *
 * @returns {string[]}
 */
export function resolveSubadminCitationsCached (arg0_raw_source?: string | number): string[] {
  if (arg0_raw_source === undefined || arg0_raw_source === null || arg0_raw_source === '')
    return []
  let dict = getSubadminSourcesMapCached()
  let parts = String(arg0_raw_source).split(';')
  let out: string[] = []
  let seen = new Set<string>()
  for (let i = 0; i < parts.length; i++) {
    let trimmed = parts[i].trim()
    if (!trimmed)
      continue
    let citation = dict[trimmed] || trimmed
    if (!seen.has(citation)) {
      seen.add(citation)
      out.push(citation)
    }
  }
  return out
}

/**
 * Clears all in-memory DVSB level caches, closes open FileHandles, and clears LRU buffers.
 *
 * @returns {void}
 */
/**
 * Releases open OS file handles for loaded geometry archives without evicting resident RAM pages.
 *
 * @param {SubadminArchiveLevel[]} [arg0_levels]
 *
 * @returns {void}
 */
export function closeSubadminFileHandles (arg0_levels?: SubadminArchiveLevel[]): void {
  let targets = (arg0_levels && arg0_levels.length > 0) ? arg0_levels : ALL_ARCHIVE_LEVELS
  for (let i = 0; i < targets.length; i++) {
    let lvl = cached_levels[targets[i]]
    if (!lvl)
      continue
    for (let a = 0; a < lvl.geom_archives.length; a++) {
      let arch = lvl.geom_archives[a]
      if (arch.fh) {
        let closing = arch.fh
        arch.fh = null
        arch.fh_promise = null
        closing.close().catch(() => {})
      }
    }
  }
}

export function clearSubadminBinaryStore (): void {
  closeSubadminFileHandles()
  for (let i = 0; i < ALL_ARCHIVE_LEVELS.length; i++) {
    let lvl = cached_levels[ALL_ARCHIVE_LEVELS[i]]
    if (!lvl)
      continue
    for (let a = 0; a < lvl.geom_archives.length; a++) {
      let arch = lvl.geom_archives[a]
      arch.fh_promise = null
      arch.in_flight_pages.clear()
      arch.loaded_pages.fill(undefined)
      arch.resident_pages = null
    }
  }
  cached_levels = {}
  loading_level_promises = {}
  cached_sources_map = null
  cached_sources_last_check_ms = 0
  cached_sources_mtime = 0
  cached_v3_avail = null
  page_lru.clear()

  let clearers = getStoreClearers()
  for (let i = 0; i < clearers.length; i++) {
    try {
      clearers[i]()
    } catch {}
  }
}

/**
 * Returns the cached `LoadedSubadminLevel` immediately if already loaded, else `undefined`.
 */
export function getLoadedSubadminLevel (arg0_level: SubadminArchiveLevel): LoadedSubadminLevel | undefined {
  return cached_levels[arg0_level]
}

/**
 * Lazily computes and caches an entity's start year in GMT+0.
 */
export function getEntityStartYear (arg0_lvl: LoadedSubadminLevel, arg1_eidx: number): number {
  let y = arg0_lvl.ent_start_year[arg1_eidx]
  if (y === YEAR_SENTINEL) {
    y = UfDate.convertTimestampToDate(arg0_lvl.ent_start_ts[arg1_eidx]).year
    arg0_lvl.ent_start_year[arg1_eidx] = y
  }
  return y
}

/**
 * Lazily computes and caches an entity's end year in GMT+0.
 */
export function getEntityEndYear (arg0_lvl: LoadedSubadminLevel, arg1_eidx: number): number {
  let y = arg0_lvl.ent_end_year[arg1_eidx]
  if (y === YEAR_SENTINEL) {
    let end_ts = arg0_lvl.ent_end_ts[arg1_eidx]
    y = end_ts < 999999999990 ? UfDate.convertTimestampToDate(end_ts).year : 2026
    arg0_lvl.ent_end_year[arg1_eidx] = y
  }
  return y
}

/**
 * Lazily builds `ent_id_by_idx` and `ent_id_map` on first entity-details lookup.
 */
export function ensureEntityIdMap (arg0_lvl: LoadedSubadminLevel): Map<string, number> {
  if (arg0_lvl.ent_id_map)
    return arg0_lvl.ent_id_map
  let n = arg0_lvl.ent_count
  let id_by_idx: string[] = new Array(n)
  let id_map = new Map<string, number>()
  let str_bytes = arg0_lvl.str_bytes
  let str_offsets = arg0_lvl.str_offsets
  let id_str_idx = arg0_lvl.ent_id_str_idx
  for (let i = 0; i < n; i++) {
    let sidx = id_str_idx[i]
    let id_str = str_bytes.toString('utf8', str_offsets[sidx], str_offsets[sidx + 1])
    id_by_idx[i] = id_str
    id_map.set(id_str, i)
  }
  arg0_lvl.ent_id_by_idx = id_by_idx
  arg0_lvl.ent_id_map = id_map
  return id_map
}

/**
 * Wraps a raw Buffer into an 8-byte-aligned TypedArray page (`u32`, `i16`).
 */
function wrapLoadedPage (arg0_buf: Buffer): LoadedGeomPage {
  let buf = arg0_buf
  if ((buf.byteOffset & 7) !== 0) {
    let aligned = Buffer.from(new ArrayBuffer(buf.length))
    buf.copy(aligned)
    buf = aligned
  }
  return {
    buf,
    i16: new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 1),
    u16: new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 1),
    u32: new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 2),
  }
}

/**
 * Parses a DVG2/DVG3 header + directory buffer and builds the `GeomLodArchive` descriptor.
 */
function buildGeomArchiveDescriptor (
  arg0_file_path: string,
  arg1_lod_idx: 0 | 1 | 2 | 3,
  arg2_version: number,
  arg3_geom_count: number,
  arg4_page_count: number,
  arg5_dir_buf: Buffer,
  arg6_resident_pages: LoadedGeomPage[] | null,
  arg7_fh: fsp.FileHandle | null
): GeomLodArchive {
  let gc = arg3_geom_count
  let pc = arg4_page_count
  let dir_buf = arg5_dir_buf
  if ((dir_buf.byteOffset & 7) !== 0) {
    let aligned = Buffer.from(new ArrayBuffer(dir_buf.length))
    dir_buf.copy(aligned)
    dir_buf = aligned
  }
  let ab = dir_buf.buffer
  let bo = dir_buf.byteOffset
  let off = 0

  let geom_page_id = new Uint32Array(ab, bo + off, gc); off += gc * 4
  let geom_page_off = new Uint32Array(ab, bo + off, gc); off += gc * 4
  let geom_poly_count = new Uint32Array(ab, bo + off, gc); off += gc * 4
  let geom_ring_count = new Uint32Array(ab, bo + off, gc); off += gc * 4
  let geom_vert_count = new Uint32Array(ab, bo + off, gc); off += gc * 4
  let geom_delta_bytes = new Uint32Array(ab, bo + off, gc); off += gc * 4
  let geom_fill_poly_count = arg2_version >= DVG3_VERSION ? new Uint32Array(ab, bo + off, gc) : EMPTY_U32
  if (arg2_version >= DVG3_VERSION) off += gc * 4
  let geom_fill_vert_count = arg2_version >= DVG3_VERSION ? new Uint32Array(ab, bo + off, gc) : EMPTY_U32
  if (arg2_version >= DVG3_VERSION) off += gc * 4
  let geom_fill_delta_bytes = arg2_version >= DVG3_VERSION ? new Uint32Array(ab, bo + off, gc) : EMPTY_U32
  if (arg2_version >= DVG3_VERSION) off += gc * 4
  let geom_tri_count = arg2_version >= DVG3_VERSION ? new Uint32Array(ab, bo + off, gc) : EMPTY_U32
  if (arg2_version >= DVG3_VERSION) off += gc * 4
  let geom_bbox = new Float32Array(ab, bo + off, gc * 4); off += gc * 16
  let page_file_off = new Float64Array(ab, bo + off, pc); off += pc * 8
  let page_byte_len = new Uint32Array(ab, bo + off, pc)

  let loaded_pages: Array<LoadedGeomPage | undefined> = new Array(pc)
  if (arg6_resident_pages) {
    for (let p = 0; p < pc; p++)
      loaded_pages[p] = arg6_resident_pages[p]
  }

  return {
    archive_version: arg2_version,
    file_path: arg0_file_path,
    fh: arg7_fh,
    fh_promise: arg7_fh ? Promise.resolve(arg7_fh) : null,
    geom_bbox,
    geom_count: gc,
    geom_delta_bytes,
    geom_fill_delta_bytes,
    geom_fill_poly_count,
    geom_fill_vert_count,
    geom_page_id,
    geom_page_off,
    geom_poly_count,
    geom_ring_count,
    geom_tri_count,
    geom_vert_count,
    in_flight_pages: new Map(),
    loaded_pages,
    lod_idx: arg1_lod_idx,
    page_byte_len,
    page_count: pc,
    page_file_off,
    resident_pages: arg6_resident_pages,
  }
}

/**
 * Synchronously opens and parses the directory header of a `geom_lod{0..3}.dvsb` archive.
 */
function openGeomArchive (arg0_file_path: string, arg1_lod_idx: 0 | 1 | 2 | 3, arg2_prewarm_lod0: boolean): GeomLodArchive {
  let buf_header = Buffer.allocUnsafe(DVG2_HEADER_BYTES)
  let fd = fs.openSync(arg0_file_path, 'r')
  fs.readSync(fd, buf_header, 0, DVG2_HEADER_BYTES, 0)

  let magic = buf_header.readUInt32LE(0)
  let version = buf_header.readUInt32LE(4)
  if (magic !== DVG2_MAGIC || (version !== DVG2_VERSION && version !== DVG3_VERSION)) {
    fs.closeSync(fd)
    throw new Error(`Invalid DVG archive ${arg0_file_path} (v=${version})`)
  }

  let geom_count = buf_header.readUInt32LE(12)
  let page_count = buf_header.readUInt32LE(16)
  let dir_stride = version >= DVG3_VERSION ? DVG3_DIR_ENTRY_BYTES : 40
  let dir_bytes = geom_count * dir_stride + page_count * 12
  let dir_buf = Buffer.from(new ArrayBuffer(dir_bytes))
  fs.readSync(fd, dir_buf, 0, dir_bytes, DVG2_HEADER_BYTES)

  let arch = buildGeomArchiveDescriptor(arg0_file_path, arg1_lod_idx, version, geom_count, page_count, dir_buf, null, null)
  if (arg1_lod_idx === 0 && arg2_prewarm_lod0 && page_count > 0) {
    let data_start = arch.page_file_off[0]
    let last_end = arch.page_file_off[page_count - 1] + arch.page_byte_len[page_count - 1]
    let all_len = last_end - data_start
    let all_buf = Buffer.from(new ArrayBuffer(all_len))
    fs.readSync(fd, all_buf, 0, all_len, data_start)
    let resident_pages = new Array<LoadedGeomPage>(page_count)
    for (let p = 0; p < page_count; p++) {
      let rel = arch.page_file_off[p] - data_start
      let p_len = arch.page_byte_len[p]
      let wrapped = wrapLoadedPage(all_buf.subarray(rel, rel + p_len))
      resident_pages[p] = wrapped
      arch.loaded_pages[p] = wrapped
    }
    arch.resident_pages = resident_pages
  }
  fs.closeSync(fd)
  return arch
}

/**
 * Asynchronously opens and parses the directory header of a `geom_lod{0..3}.dvsb` archive,
 * keeping its async FileHandle ready without blocking the event loop.
 */
async function openGeomArchiveAsync (arg0_file_path: string, arg1_lod_idx: 0 | 1 | 2 | 3, arg2_prewarm_lod0: boolean): Promise<GeomLodArchive> {
  let fh = await fsp.open(arg0_file_path, 'r')
  try {
    let buf_header = Buffer.allocUnsafe(DVG2_HEADER_BYTES)
    await fh.read(buf_header, 0, DVG2_HEADER_BYTES, 0)
    let magic = buf_header.readUInt32LE(0)
    let version = buf_header.readUInt32LE(4)
    if (magic !== DVG2_MAGIC || (version !== DVG2_VERSION && version !== DVG3_VERSION))
      throw new Error(`Invalid DVG archive ${arg0_file_path} (v=${version})`)

    let geom_count = buf_header.readUInt32LE(12)
    let page_count = buf_header.readUInt32LE(16)
    let dir_stride = version >= DVG3_VERSION ? DVG3_DIR_ENTRY_BYTES : 40
    let dir_bytes = geom_count * dir_stride + page_count * 12
    let dir_buf = Buffer.from(new ArrayBuffer(dir_bytes))
    let dir_read = 0
    while (dir_read < dir_bytes) {
      let r = await fh.read(dir_buf, dir_read, dir_bytes - dir_read, DVG2_HEADER_BYTES + dir_read)
      if (r.bytesRead <= 0)
        break
      dir_read += r.bytesRead
    }

    let arch = buildGeomArchiveDescriptor(arg0_file_path, arg1_lod_idx, version, geom_count, page_count, dir_buf, null, fh)
    if (arg1_lod_idx === 0 && arg2_prewarm_lod0 && page_count > 0) {
      let data_start = arch.page_file_off[0]
      let last_end = arch.page_file_off[page_count - 1] + arch.page_byte_len[page_count - 1]
      let all_len = last_end - data_start
      let all_buf = Buffer.from(new ArrayBuffer(all_len))
      let total_read = 0
      while (total_read < all_len) {
        let r = await fh.read(all_buf, total_read, all_len - total_read, data_start + total_read)
        if (r.bytesRead <= 0)
          break
        total_read += r.bytesRead
      }
      let resident_pages = new Array<LoadedGeomPage>(page_count)
      await new Promise<void>((arg0_resolve) => setImmediate(arg0_resolve))
      for (let p = 0; p < page_count; p++) {
        let rel = arch.page_file_off[p] - data_start
        let p_len = arch.page_byte_len[p]
        let wrapped = wrapLoadedPage(all_buf.subarray(rel, rel + p_len))
        resident_pages[p] = wrapped
        arch.loaded_pages[p] = wrapped
      }
      arch.resident_pages = resident_pages
      arch.fh = null
      arch.fh_promise = null
      await fh.close().catch(() => {})
    }
    return arch
  } catch (arg0_err) {
    await fh.close().catch(() => {})
    throw arg0_err
  }
}

/**
 * Parses an already-read `meta.dvsb` Buffer into typed views with lazy year/ID indexing.
 */
function parseMetaArchiveBuffer (
  arg0_buf: Buffer,
  arg1_meta_path: string,
  arg2_level: SubadminArchiveLevel,
  arg3_geom_archives: GeomLodArchive[]
): LoadedSubadminLevel {
  let buf = arg0_buf
  if ((buf.byteOffset & 7) !== 0) {
    let aligned = Buffer.from(new ArrayBuffer(buf.length))
    buf.copy(aligned)
    buf = aligned
  }
  if (buf.length < DVM2_HEADER_BYTES || buf.readUInt32LE(0) !== DVM2_MAGIC)
    throw new Error(`Invalid DVM2 file: ${arg1_meta_path}`)

  let adm_num = buf.readUInt32LE(8) as 0 | 1 | 2 | 3
  let cell_deg = buf.readUInt32LE(12)
  let grid_w = buf.readUInt32LE(16)
  let grid_h = buf.readUInt32LE(20)
  let ent_count = buf.readUInt32LE(24)
  let kf_count = buf.readUInt32LE(28)
  let large_count = buf.readUInt32LE(36)
  let cell_ref_count = buf.readUInt32LE(40)
  let str_count = buf.readUInt32LE(44)
  let str_bytes_len = buf.readUInt32LE(48)

  let ab = buf.buffer
  let bo = buf.byteOffset
  let off = DVM2_HEADER_BYTES

  //All 4 Float64 arrays appear immediately after the 64-byte header (guaranteed 8-byte aligned)
  let ent_start_ts = new Float64Array(ab, bo + off, ent_count); off += ent_count * 8
  let ent_end_ts = new Float64Array(ab, bo + off, ent_count); off += ent_count * 8
  let kf_start_ts = new Float64Array(ab, bo + off, kf_count); off += kf_count * 8
  let kf_end_ts = new Float64Array(ab, bo + off, kf_count); off += kf_count * 8

  let ent_bbox = new Float32Array(ab, bo + off, ent_count * 4); off += ent_count * 16
  let ent_kf_start = new Uint32Array(ab, bo + off, ent_count + 1); off += (ent_count + 1) * 4
  let ent_id_str_idx = new Uint32Array(ab, bo + off, ent_count); off += ent_count * 4

  let kf_geom_idx = new Int32Array(ab, bo + off, kf_count); off += kf_count * 4
  let kf_name_str_idx = new Uint32Array(ab, bo + off, kf_count); off += kf_count * 4
  let kf_endonym_str_idx = new Uint32Array(ab, bo + off, kf_count); off += kf_count * 4
  let kf_source_str_idx = new Uint32Array(ab, bo + off, kf_count); off += kf_count * 4
  let kf_state_id = new Int32Array(ab, bo + off, kf_count); off += kf_count * 4
  let kf_fill_rgba = new Uint32Array(ab, bo + off, kf_count); off += kf_count * 4
  let kf_sym_str_idx = new Uint32Array(ab, bo + off, kf_count); off += kf_count * 4

  let cell_offsets = new Uint32Array(ab, bo + off, grid_w * grid_h + 1); off += (grid_w * grid_h + 1) * 4
  let cell_ent_ids = new Uint32Array(ab, bo + off, cell_ref_count); off += cell_ref_count * 4
  let large_ent_ids = new Uint32Array(ab, bo + off, large_count); off += large_count * 4

  let str_offsets = new Uint32Array(ab, bo + off, str_count + 1); off += (str_count + 1) * 4
  let str_bytes = buf.subarray(off, off + str_bytes_len)

  let ent_start_year = new Int32Array(ent_count)
  let ent_end_year = new Int32Array(ent_count)
  ent_start_year.fill(YEAR_SENTINEL)
  ent_end_year.fill(YEAR_SENTINEL)

  return {
    adm_num,
    cell_deg,
    cell_ent_ids,
    cell_offsets,
    ent_bbox,
    ent_count,
    ent_end_ts,
    ent_end_year,
    ent_id_by_idx: null,
    ent_id_map: null,
    ent_id_str_idx,
    ent_kf_start,
    ent_start_ts,
    ent_start_year,
    geom_archives: arg3_geom_archives,
    grid_h,
    grid_w,
    kf_end_ts,
    kf_endonym_str_idx,
    kf_fill_rgba,
    kf_geom_idx,
    kf_name_str_idx,
    kf_source_str_idx,
    kf_start_ts,
    kf_state_id,
    kf_sym_str_idx,
    large_ent_ids,
    level: arg2_level,
    seen_gen: new Uint32Array(ent_count),
    str_bytes,
    str_offsets,
  }
}

/**
 * Loads `meta.dvsb` (synchronously, for legacy/utility callers) and opens its LOD archives (3 in v2, 4 in v3).
 */
export function loadSubadminLevel (arg0_level: SubadminArchiveLevel): LoadedSubadminLevel | null {
  if (cached_levels[arg0_level])
    return cached_levels[arg0_level]!

  let lvl_dir = path.join(getActiveSubadminRoot(), arg0_level)
  let meta_path = path.join(lvl_dir, 'meta.dvsb')
  if (!fs.existsSync(meta_path))
    return null

  let buf = fs.readFileSync(meta_path)
  let prewarm_lod0 = getOptimisationConfig().config.atlas_subadmin_scaling?.prewarm_lod0 ?? true
  let geom_archives: GeomLodArchive[] = [
    openGeomArchive(path.join(lvl_dir, 'geom_lod0.dvsb'), 0, prewarm_lod0),
    openGeomArchive(path.join(lvl_dir, 'geom_lod1.dvsb'), 1, false),
    openGeomArchive(path.join(lvl_dir, 'geom_lod2.dvsb'), 2, false),
  ]
  let lod3_path = path.join(lvl_dir, 'geom_lod3.dvsb')
  if (fs.existsSync(lod3_path))
    geom_archives.push(openGeomArchive(lod3_path, 3, false))

  let loaded = parseMetaArchiveBuffer(buf, meta_path, arg0_level, geom_archives)
  cached_levels[arg0_level] = loaded
  return loaded
}

/**
 * Asynchronously loads `meta.dvsb` and opens all LOD archives with single-flight deduplication (zero event-loop stall).
 */
export async function loadSubadminLevelAsync (arg0_level: SubadminArchiveLevel): Promise<LoadedSubadminLevel | null> {
  if (cached_levels[arg0_level])
    return cached_levels[arg0_level]!
  if (loading_level_promises[arg0_level])
    return loading_level_promises[arg0_level]!

  let promise = (async () => {
    try {
      let lvl_dir = path.join(getActiveSubadminRoot(), arg0_level)
      let meta_path = path.join(lvl_dir, 'meta.dvsb')
      let prewarm_lod0 = getOptimisationConfig().config.atlas_subadmin_scaling?.prewarm_lod0 ?? true
      let lod3_path = path.join(lvl_dir, 'geom_lod3.dvsb')
      let has_lod3 = fs.existsSync(lod3_path)
      let [meta_buf, a0, a1, a2, a3] = await Promise.all([
        fsp.readFile(meta_path),
        openGeomArchiveAsync(path.join(lvl_dir, 'geom_lod0.dvsb'), 0, prewarm_lod0),
        openGeomArchiveAsync(path.join(lvl_dir, 'geom_lod1.dvsb'), 1, false),
        openGeomArchiveAsync(path.join(lvl_dir, 'geom_lod2.dvsb'), 2, false),
        has_lod3 ? openGeomArchiveAsync(lod3_path, 3, false) : Promise.resolve(null),
      ])
      let archives: GeomLodArchive[] = a3 ? [a0, a1, a2, a3] : [a0, a1, a2]
      let loaded = parseMetaArchiveBuffer(meta_buf, meta_path, arg0_level, archives)
      cached_levels[arg0_level] = loaded
      return loaded
    } catch (arg0_err: any) {
      if (arg0_err?.code === 'ENOENT')
        return null
      throw arg0_err
    } finally {
      delete loading_level_promises[arg0_level]
    }
  })()

  loading_level_promises[arg0_level] = promise
  return promise
}

/**
 * Ensures an async `FileHandle` is open for a geometry archive with single-flight protection.
 */
async function ensureArchiveFileHandle (arg0_arch: GeomLodArchive): Promise<fsp.FileHandle> {
  if (arg0_arch.fh)
    return arg0_arch.fh
  if (!arg0_arch.fh_promise) {
    arg0_arch.fh_promise = fsp.open(arg0_arch.file_path, 'r').then((arg0_fh) => {
      arg0_arch.fh = arg0_fh
      return arg0_fh
    }).catch((arg0_err) => {
      arg0_arch.fh_promise = null
      throw arg0_err
    })
  }
  return arg0_arch.fh_promise
}

/**
 * Asynchronously fetches a geometry page from resident RAM, global LRU, or async disk read with single-flight deduplication.
 *
 * @param {'adm1' | 'adm2' | 'adm3'} arg0_level
 * @param {GeomLodArchive} arg1_arch
 * @param {number} arg2_page_id
 * @param {AbortSignal} [arg3_signal]
 *
 * @returns {Promise<LoadedGeomPage>}
 */
export async function loadGeomPageAsync (
  arg0_level: SubadminArchiveLevel,
  arg1_arch: GeomLodArchive,
  arg2_page_id: number,
  arg3_signal?: AbortSignal
): Promise<LoadedGeomPage> {
  if (arg3_signal?.aborted)
    throw new DOMException('Aborted', 'AbortError')

  if (arg1_arch.loaded_pages[arg2_page_id])
    return arg1_arch.loaded_pages[arg2_page_id]!

  let cache_key = `${arg0_level}:${arg1_arch.lod_idx}:${arg2_page_id}`
  let hit = page_lru.get(cache_key)
  if (hit) {
    page_lru.delete(cache_key)
    page_lru.set(cache_key, hit)
    arg1_arch.loaded_pages[arg2_page_id] = hit.page
    return hit.page
  }

  let existing_flight = arg1_arch.in_flight_pages.get(arg2_page_id)
  if (existing_flight)
    return existing_flight

  let p_len = arg1_arch.page_byte_len[arg2_page_id]
  let p_off = arg1_arch.page_file_off[arg2_page_id]

  let promise = (async () => {
    try {
      let fh = await ensureArchiveFileHandle(arg1_arch)
      if (arg3_signal?.aborted)
        throw new DOMException('Aborted', 'AbortError')
      let raw = Buffer.from(new ArrayBuffer(p_len))
      let total_read = 0
      while (total_read < p_len) {
        let res = await fh.read(raw, total_read, p_len - total_read, p_off + total_read)
        if (res.bytesRead <= 0)
          break
        total_read += res.bytesRead
      }
      let page = wrapLoadedPage(raw)
      let max_pages = getOptimisationConfig().config.atlas_subadmin_scaling?.max_geometry_pages_in_ram ?? 512
      while (page_lru.size >= max_pages) {
        let oldest = page_lru.keys().next().value
        if (oldest !== undefined) {
          let ev = page_lru.get(oldest)
          if (ev)
            ev.arch.loaded_pages[ev.pid] = undefined
          page_lru.delete(oldest)
        } else {
          break
        }
      }
      page_lru.set(cache_key, { arch: arg1_arch, page, pid: arg2_page_id })
      arg1_arch.loaded_pages[arg2_page_id] = page
      return page
    } finally {
      arg1_arch.in_flight_pages.delete(arg2_page_id)
    }
  })()

  arg1_arch.in_flight_pages.set(arg2_page_id, promise)
  return promise
}

/**
 * Ensures any non-resident geometry pages needed by the current batch are loaded into `arch.loaded_pages[pid]`.
 */
export async function loadMissingPagesAsync (
  arg0_levels: LoadedSubadminLevel[],
  arg1_lod: 0 | 1 | 2 | 3,
  arg2_lvl_idxs: Uint8Array,
  arg3_geom_ids: Uint32Array,
  arg4_f_cnt: number,
  arg5_signal?: AbortSignal
): Promise<void> {
  await resolveNeededPagesAsync(arg0_levels, arg1_lod, arg2_lvl_idxs, arg3_geom_ids, arg4_f_cnt, arg5_signal)
}

/**
 * Ensures all geometry pages needed for a matched feature batch are loaded concurrently with contiguous
 * page-run coalescing (turning dozens of random 256 KB reads into sequential multi-MB transfers) while
 * pinning references into `page_maps` against LRU eviction.
 */
export async function resolveNeededPagesAsync (
  arg0_levels: LoadedSubadminLevel[],
  arg1_lod: 0 | 1 | 2 | 3,
  arg2_lvl_idxs: Uint8Array,
  arg3_geom_ids: Uint32Array,
  arg4_f_cnt: number,
  arg5_signal?: AbortSignal
): Promise<Map<number, LoadedGeomPage>[]> {
  let page_maps: Map<number, LoadedGeomPage>[] = arg0_levels.map(() => new Map<number, LoadedGeomPage>())
  let missing_pids: number[][] = arg0_levels.map(() => [])
  let max_pages = getOptimisationConfig().config.atlas_subadmin_scaling?.max_geometry_pages_in_ram ?? 1024

  for (let i = 0; i < arg4_f_cnt; i++) {
    let li = arg2_lvl_idxs[i]
    let gid = arg3_geom_ids[i]
    let lvl = arg0_levels[li]
    let arch = lvl.geom_archives[arg1_lod] || lvl.geom_archives[lvl.geom_archives.length - 1]
    let pid = arch.geom_page_id[gid]
    let map_for_lvl = page_maps[li]
    if (map_for_lvl.has(pid))
      continue

    let loaded_hit = arch.loaded_pages[pid]
    if (loaded_hit) {
      map_for_lvl.set(pid, loaded_hit)
      continue
    }

    let cache_key = `${lvl.level}:${arch.lod_idx}:${pid}`
    let lru_hit = page_lru.get(cache_key)
    if (lru_hit) {
      page_lru.delete(cache_key)
      page_lru.set(cache_key, lru_hit)
      arch.loaded_pages[pid] = lru_hit.page
      map_for_lvl.set(pid, lru_hit.page)
      continue
    }

    map_for_lvl.set(pid, undefined as unknown as LoadedGeomPage)
    missing_pids[li].push(pid)
  }

  let pending: Promise<void>[] = []
  let MAX_RUN_BYTES = 4 * 1024 * 1024

  for (let li = 0; li < arg0_levels.length; li++) {
    let pids = missing_pids[li]
    if (pids.length === 0)
      continue
    pids.sort((arg0_a, arg1_b) => arg0_a - arg1_b)
    let lvl = arg0_levels[li]
    let arch = lvl.geom_archives[arg1_lod] || lvl.geom_archives[lvl.geom_archives.length - 1]
    let map_for_lvl = page_maps[li]

    //Handle in-flight pages individually, coalesce everything else into contiguous disk read runs
    let batch_pids: number[] = []
    for (let k = 0; k < pids.length; k++) {
      let pid = pids[k]
      if (arch.in_flight_pages.has(pid)) {
        pending.push(
          loadGeomPageAsync(lvl.level, arch, pid, arg5_signal).then((arg0_p) => {
            map_for_lvl.set(pid, arg0_p)
          })
        )
      } else {
        batch_pids.push(pid)
      }
    }

    let r_i = 0
    while (r_i < batch_pids.length) {
      let run_start_idx = r_i
      let first_pid = batch_pids[r_i]
      let run_bytes = arch.page_byte_len[first_pid]
      r_i++
      while (r_i < batch_pids.length) {
        let next_pid = batch_pids[r_i]
        let prev_pid = batch_pids[r_i - 1]
        let next_len = arch.page_byte_len[next_pid]
        if (next_pid !== prev_pid + 1 || (run_bytes + next_len) > MAX_RUN_BYTES)
          break
        run_bytes += next_len
        r_i++
      }

      if (r_i - run_start_idx === 1) {
        pending.push(
          loadGeomPageAsync(lvl.level, arch, first_pid, arg5_signal).then((arg0_p) => {
            map_for_lvl.set(first_pid, arg0_p)
          })
        )
        continue
      }

      let run_pids = batch_pids.slice(run_start_idx, r_i)
      let run_off = arch.page_file_off[first_pid]
      pending.push((async () => {
        if (arg5_signal?.aborted)
          throw new DOMException('Aborted', 'AbortError')
        let fh = await ensureArchiveFileHandle(arch)
        let raw_run = Buffer.from(new ArrayBuffer(run_bytes))
        let total_read = 0
        while (total_read < run_bytes) {
          let res = await fh.read(raw_run, total_read, run_bytes - total_read, run_off + total_read)
          if (res.bytesRead <= 0)
            break
          total_read += res.bytesRead
        }
        let cursor = 0
        for (let k = 0; k < run_pids.length; k++) {
          let pid = run_pids[k]
          let p_len = arch.page_byte_len[pid]
          let page_buf = Buffer.from(new ArrayBuffer(p_len))
          raw_run.copy(page_buf, 0, cursor, cursor + p_len)
          let page = wrapLoadedPage(page_buf)
          cursor += p_len
          let cache_key = `${lvl.level}:${arch.lod_idx}:${pid}`
          while (page_lru.size >= max_pages) {
            let oldest = page_lru.keys().next().value
            if (oldest !== undefined) {
              let ev = page_lru.get(oldest)
              if (ev)
                ev.arch.loaded_pages[ev.pid] = undefined
              page_lru.delete(oldest)
            } else {
              break
            }
          }
          page_lru.set(cache_key, { arch, page, pid })
          arch.loaded_pages[pid] = page
          map_for_lvl.set(pid, page)
        }
      })())
    }
  }

  if (pending.length > 0)
    await Promise.all(pending)
  return page_maps
}

export { closeAdm0EntityDetailFds, getAdm0EntityDetailsV3, getSubadminEntityDetailsV2, prewarmSubadminV3Async } from './atlas_subadmin_v3_extras.ts'
