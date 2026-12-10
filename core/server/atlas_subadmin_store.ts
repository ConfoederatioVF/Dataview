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
export let DVG2_HEADER_BYTES = 32

export interface LoadedGeomPage {
  buf: Buffer
  i16: Int16Array
  u32: Uint32Array
}

export interface GeomLodArchive {
  file_path: string
  fh: fsp.FileHandle | null
  fh_promise: Promise<fsp.FileHandle> | null
  geom_bbox: Float32Array
  geom_count: number
  geom_delta_bytes: Uint32Array
  geom_page_id: Uint32Array
  geom_page_off: Uint32Array
  geom_poly_count: Uint32Array
  geom_ring_count: Uint32Array
  geom_vert_count: Uint32Array
  in_flight_pages: Map<number, Promise<LoadedGeomPage>>
  loaded_pages: Array<LoadedGeomPage | undefined>
  lod_idx: 0 | 1 | 2
  page_byte_len: Uint32Array
  page_count: number
  page_file_off: Float64Array
  resident_pages: LoadedGeomPage[] | null
}

export interface LoadedSubadminLevel {
  adm_num: 1 | 2 | 3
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
  geom_archives: [GeomLodArchive, GeomLodArchive, GeomLodArchive]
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
  level: 'adm1' | 'adm2' | 'adm3'
  seen_gen: Uint32Array
  str_bytes: Buffer
  str_offsets: Uint32Array
}

interface PageLruEntry {
  arch: GeomLodArchive
  page: LoadedGeomPage
  pid: number
}

let YEAR_SENTINEL = -2147483648
let all_store_clearers: Array<() => void> = []
let cached_levels: Partial<Record<'adm1' | 'adm2' | 'adm3', LoadedSubadminLevel>> = {}
let cached_sources_map: Record<string, string> | null = null
let cached_sources_last_check_ms = 0
let cached_sources_mtime = 0
let loading_level_promises: Partial<Record<'adm1' | 'adm2' | 'adm3', Promise<LoadedSubadminLevel | null>>> = {}
let page_lru = new Map<string, PageLruEntry>()

/**
 * Registers an external clearer callback invoked when `clearSubadminBinaryStore()` runs.
 *
 * @param {() => void} arg0_fn
 *
 * @returns {void}
 */
export function registerSubadminStoreClearer (arg0_fn: () => void): void {
  all_store_clearers.push(arg0_fn)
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
 * Checks whether the compiled DVSB v2 archive exists on disk and binary store is enabled.
 *
 * @returns {boolean}
 */
export function isSubadminV2Available (): boolean {
  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling
  if (cfg && cfg.enable_binary_store === false)
    return false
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
  let v2_fp = path.join(getSubadminV2Root(), 'subadmin_sources.json')
  let v1_fp = path.join(FilepathDefines.get().root_folders.l_atlas, 'cache', 'subadmin', 'subadmin_sources.json')
  let fp = fs.existsSync(v2_fp) ? v2_fp : v1_fp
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
export function clearSubadminBinaryStore (): void {
  for (let lvl_key of ['adm1', 'adm2', 'adm3'] as const) {
    let lvl = cached_levels[lvl_key]
    if (!lvl)
      continue
    for (let a = 0; a < lvl.geom_archives.length; a++) {
      let arch = lvl.geom_archives[a]
      if (arch.fh) {
        let closing = arch.fh
        arch.fh = null
        closing.close().catch(() => {})
      }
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
  page_lru.clear()

  for (let i = 0; i < all_store_clearers.length; i++) {
    try {
      all_store_clearers[i]()
    } catch {}
  }
}

/**
 * Returns the cached `LoadedSubadminLevel` immediately if already loaded, else `undefined`.
 */
export function getLoadedSubadminLevel (arg0_level: 'adm1' | 'adm2' | 'adm3'): LoadedSubadminLevel | undefined {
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
    u32: new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 2),
  }
}

/**
 * Parses a DVG2 v2 header + directory buffer and builds the `GeomLodArchive` descriptor.
 */
function buildGeomArchiveDescriptor (
  arg0_file_path: string,
  arg1_lod_idx: 0 | 1 | 2,
  arg2_geom_count: number,
  arg3_page_count: number,
  arg4_dir_buf: Buffer,
  arg5_resident_pages: LoadedGeomPage[] | null,
  arg6_fh: fsp.FileHandle | null
): GeomLodArchive {
  let off = 0
  let gc = arg2_geom_count
  let pc = arg3_page_count
  let dir_buf = arg4_dir_buf

  let geom_page_id = new Uint32Array(gc)
  let geom_page_off = new Uint32Array(gc)
  let geom_poly_count = new Uint32Array(gc)
  let geom_ring_count = new Uint32Array(gc)
  let geom_vert_count = new Uint32Array(gc)
  let geom_delta_bytes = new Uint32Array(gc)
  let geom_bbox = new Float32Array(gc * 4)
  let page_file_off = new Float64Array(pc)
  let page_byte_len = new Uint32Array(pc)

  dir_buf.copy(Buffer.from(geom_page_id.buffer), 0, off, off + gc * 4); off += gc * 4
  dir_buf.copy(Buffer.from(geom_page_off.buffer), 0, off, off + gc * 4); off += gc * 4
  dir_buf.copy(Buffer.from(geom_poly_count.buffer), 0, off, off + gc * 4); off += gc * 4
  dir_buf.copy(Buffer.from(geom_ring_count.buffer), 0, off, off + gc * 4); off += gc * 4
  dir_buf.copy(Buffer.from(geom_vert_count.buffer), 0, off, off + gc * 4); off += gc * 4
  dir_buf.copy(Buffer.from(geom_delta_bytes.buffer), 0, off, off + gc * 4); off += gc * 4
  dir_buf.copy(Buffer.from(geom_bbox.buffer), 0, off, off + gc * 16); off += gc * 16
  dir_buf.copy(Buffer.from(page_file_off.buffer), 0, off, off + pc * 8); off += pc * 8
  dir_buf.copy(Buffer.from(page_byte_len.buffer), 0, off, off + pc * 4)

  let loaded_pages: Array<LoadedGeomPage | undefined> = new Array(pc)
  if (arg5_resident_pages) {
    for (let p = 0; p < pc; p++)
      loaded_pages[p] = arg5_resident_pages[p]
  }

  return {
    file_path: arg0_file_path,
    fh: arg6_fh,
    fh_promise: arg6_fh ? Promise.resolve(arg6_fh) : null,
    geom_bbox,
    geom_count: gc,
    geom_delta_bytes,
    geom_page_id,
    geom_page_off,
    geom_poly_count,
    geom_ring_count,
    geom_vert_count,
    in_flight_pages: new Map(),
    loaded_pages,
    lod_idx: arg1_lod_idx,
    page_byte_len,
    page_count: pc,
    page_file_off,
    resident_pages: arg5_resident_pages,
  }
}

/**
 * Synchronously opens and parses the directory header of a `geom_lod{0,1,2}.dvsb` archive.
 */
function openGeomArchive (arg0_file_path: string, arg1_lod_idx: 0 | 1 | 2, arg2_prewarm_lod0: boolean): GeomLodArchive {
  let buf_header = Buffer.allocUnsafe(DVG2_HEADER_BYTES)
  let fd = fs.openSync(arg0_file_path, 'r')
  fs.readSync(fd, buf_header, 0, DVG2_HEADER_BYTES, 0)

  let magic = buf_header.readUInt32LE(0)
  let version = buf_header.readUInt32LE(4)
  if (magic !== DVG2_MAGIC || version !== DVG2_VERSION) {
    fs.closeSync(fd)
    throw new Error(`Invalid DVG2 archive ${arg0_file_path} (v=${version})`)
  }

  let geom_count = buf_header.readUInt32LE(12)
  let page_count = buf_header.readUInt32LE(16)
  let dir_bytes = geom_count * 40 + page_count * 12
  let dir_buf = Buffer.from(new ArrayBuffer(dir_bytes))
  fs.readSync(fd, dir_buf, 0, dir_bytes, DVG2_HEADER_BYTES)

  let arch = buildGeomArchiveDescriptor(arg0_file_path, arg1_lod_idx, geom_count, page_count, dir_buf, null, null)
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
 * Asynchronously opens and parses the directory header of a `geom_lod{0,1,2}.dvsb` archive,
 * keeping its async FileHandle ready without blocking the event loop.
 */
async function openGeomArchiveAsync (arg0_file_path: string, arg1_lod_idx: 0 | 1 | 2, arg2_prewarm_lod0: boolean): Promise<GeomLodArchive> {
  let fh = await fsp.open(arg0_file_path, 'r')
  try {
    let buf_header = Buffer.allocUnsafe(DVG2_HEADER_BYTES)
    await fh.read(buf_header, 0, DVG2_HEADER_BYTES, 0)
    let magic = buf_header.readUInt32LE(0)
    let version = buf_header.readUInt32LE(4)
    if (magic !== DVG2_MAGIC || version !== DVG2_VERSION)
      throw new Error(`Invalid DVG2 archive ${arg0_file_path} (v=${version})`)

    let geom_count = buf_header.readUInt32LE(12)
    let page_count = buf_header.readUInt32LE(16)
    let dir_bytes = geom_count * 40 + page_count * 12
    let dir_buf = Buffer.from(new ArrayBuffer(dir_bytes))
    let dir_read = 0
    while (dir_read < dir_bytes) {
      let r = await fh.read(dir_buf, dir_read, dir_bytes - dir_read, DVG2_HEADER_BYTES + dir_read)
      if (r.bytesRead <= 0)
        break
      dir_read += r.bytesRead
    }

    let arch = buildGeomArchiveDescriptor(arg0_file_path, arg1_lod_idx, geom_count, page_count, dir_buf, null, fh)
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
      for (let p = 0; p < page_count; p++) {
        let rel = arch.page_file_off[p] - data_start
        let p_len = arch.page_byte_len[p]
        let wrapped = wrapLoadedPage(all_buf.subarray(rel, rel + p_len))
        resident_pages[p] = wrapped
        arch.loaded_pages[p] = wrapped
      }
      arch.resident_pages = resident_pages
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
  arg2_level: 'adm1' | 'adm2' | 'adm3',
  arg3_geom_archives: [GeomLodArchive, GeomLodArchive, GeomLodArchive]
): LoadedSubadminLevel {
  let buf = arg0_buf
  if ((buf.byteOffset & 7) !== 0) {
    let aligned = Buffer.from(new ArrayBuffer(buf.length))
    buf.copy(aligned)
    buf = aligned
  }
  if (buf.length < DVM2_HEADER_BYTES || buf.readUInt32LE(0) !== DVM2_MAGIC)
    throw new Error(`Invalid DVM2 file: ${arg1_meta_path}`)

  let adm_num = buf.readUInt32LE(8) as 1 | 2 | 3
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
 * Loads `meta.dvsb` (synchronously, for legacy/utility callers) and opens the 3 LOD archives.
 */
export function loadSubadminLevel (arg0_level: 'adm1' | 'adm2' | 'adm3'): LoadedSubadminLevel | null {
  if (cached_levels[arg0_level])
    return cached_levels[arg0_level]!

  let lvl_dir = path.join(getSubadminV2Root(), arg0_level)
  let meta_path = path.join(lvl_dir, 'meta.dvsb')
  if (!fs.existsSync(meta_path))
    return null

  let buf = fs.readFileSync(meta_path)
  let prewarm_lod0 = getOptimisationConfig().config.atlas_subadmin_scaling?.prewarm_lod0 ?? true
  let geom_archives: [GeomLodArchive, GeomLodArchive, GeomLodArchive] = [
    openGeomArchive(path.join(lvl_dir, 'geom_lod0.dvsb'), 0, prewarm_lod0),
    openGeomArchive(path.join(lvl_dir, 'geom_lod1.dvsb'), 1, false),
    openGeomArchive(path.join(lvl_dir, 'geom_lod2.dvsb'), 2, false),
  ]

  let loaded = parseMetaArchiveBuffer(buf, meta_path, arg0_level, geom_archives)
  cached_levels[arg0_level] = loaded
  return loaded
}

/**
 * Asynchronously loads `meta.dvsb` and opens all 3 LOD archives with single-flight deduplication (zero event-loop stall).
 */
export async function loadSubadminLevelAsync (arg0_level: 'adm1' | 'adm2' | 'adm3'): Promise<LoadedSubadminLevel | null> {
  if (cached_levels[arg0_level])
    return cached_levels[arg0_level]!
  if (loading_level_promises[arg0_level])
    return loading_level_promises[arg0_level]!

  let promise = (async () => {
    try {
      let lvl_dir = path.join(getSubadminV2Root(), arg0_level)
      let meta_path = path.join(lvl_dir, 'meta.dvsb')
      let prewarm_lod0 = getOptimisationConfig().config.atlas_subadmin_scaling?.prewarm_lod0 ?? true
      let [meta_buf, a0, a1, a2] = await Promise.all([
        fsp.readFile(meta_path),
        openGeomArchiveAsync(path.join(lvl_dir, 'geom_lod0.dvsb'), 0, prewarm_lod0),
        openGeomArchiveAsync(path.join(lvl_dir, 'geom_lod1.dvsb'), 1, false),
        openGeomArchiveAsync(path.join(lvl_dir, 'geom_lod2.dvsb'), 2, false),
      ])
      let loaded = parseMetaArchiveBuffer(meta_buf, meta_path, arg0_level, [a0, a1, a2])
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
  arg0_level: 'adm1' | 'adm2' | 'adm3',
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
  arg1_lod: 0 | 1 | 2,
  arg2_lvl_idxs: Uint8Array,
  arg3_geom_ids: Uint32Array,
  arg4_f_cnt: number,
  arg5_signal?: AbortSignal
): Promise<void> {
  let pending: Promise<LoadedGeomPage>[] = []
  let queued = arg0_levels.map(() => new Set<number>())

  for (let i = 0; i < arg4_f_cnt; i++) {
    let li = arg2_lvl_idxs[i]
    let gid = arg3_geom_ids[i]
    let lvl = arg0_levels[li]
    let arch = lvl.geom_archives[arg1_lod]
    let pid = arch.geom_page_id[gid]
    if (arch.loaded_pages[pid] || queued[li].has(pid))
      continue
    queued[li].add(pid)
    pending.push(loadGeomPageAsync(lvl.level, arch, pid, arg5_signal))
  }

  if (pending.length > 0)
    await Promise.all(pending)
}

/**
 * Ensures all geometry pages needed for a matched feature batch are loaded concurrently before packing,
 * pinning references into the returned `page_maps` so LRU eviction during `Promise.all` cannot drop in-use pages.
 */
export async function resolveNeededPagesAsync (
  arg0_levels: LoadedSubadminLevel[],
  arg1_lod: 0 | 1 | 2,
  arg2_lvl_idxs: Uint8Array,
  arg3_geom_ids: Uint32Array,
  arg4_f_cnt: number,
  arg5_signal?: AbortSignal
): Promise<Map<number, LoadedGeomPage>[]> {
  let page_maps: Map<number, LoadedGeomPage>[] = arg0_levels.map(() => new Map<number, LoadedGeomPage>())
  let pending: Promise<void>[] = []

  for (let i = 0; i < arg4_f_cnt; i++) {
    let li = arg2_lvl_idxs[i]
    let gid = arg3_geom_ids[i]
    let lvl = arg0_levels[li]
    let arch = lvl.geom_archives[arg1_lod]
    let pid = arch.geom_page_id[gid]
    let map_for_lvl = page_maps[li]
    if (map_for_lvl.has(pid))
      continue

    let loaded_hit = arch.loaded_pages[pid]
    if (loaded_hit) {
      map_for_lvl.set(pid, loaded_hit)
      continue
    }

    map_for_lvl.set(pid, undefined as unknown as LoadedGeomPage)
    pending.push(
      loadGeomPageAsync(lvl.level, arch, pid, arg5_signal).then((arg0_page) => {
        map_for_lvl.set(pid, arg0_page)
      })
    )
  }

  if (pending.length > 0)
    await Promise.all(pending)
  return page_maps
}

/**
 * O(1) subadmin entity timeline lookup from `meta.dvsb` (no full tile scan or gunzip).
 */
export function getSubadminEntityDetailsV2 (
  arg0_entity_id: string,
  arg1_get_state_by_id?: (arg0_sid: number) => any
): any | null {
  let clean_id = String(arg0_entity_id || '').replace(/^naissance_/, '')
  let level: 'adm1' | 'adm2' | 'adm3' | null = clean_id.startsWith('adm1_')
    ? 'adm1'
    : clean_id.startsWith('adm2_')
      ? 'adm2'
      : clean_id.startsWith('adm3_')
        ? 'adm3'
        : null
  if (!level)
    return null

  let lvl = loadSubadminLevel(level)
  if (!lvl)
    return null

  let id_map = ensureEntityIdMap(lvl)
  let eidx = id_map.get(clean_id)
  if (eidx === undefined)
    return null

  let kf0 = lvl.ent_kf_start[eidx]
  let kf1 = lvl.ent_kf_start[eidx + 1]
  let keyframes: HistoricalBorderKeyframe[] = []
  let first_name = clean_id
  let first_endo = ''
  let first_src = ''
  let first_state_id: number | undefined = undefined

  for (let k = kf0; k < kf1; k++) {
    let ts = lvl.kf_start_ts[k]
    let d = UfDate.convertTimestampToDate(ts)
    let n_si = lvl.kf_name_str_idx[k]
    let e_si = lvl.kf_endonym_str_idx[k]
    let s_si = lvl.kf_source_str_idx[k]
    let name = lvl.str_bytes.toString('utf8', lvl.str_offsets[n_si], lvl.str_offsets[n_si + 1])
    let endonym = lvl.str_bytes.toString('utf8', lvl.str_offsets[e_si], lvl.str_offsets[e_si + 1])
    let source = lvl.str_bytes.toString('utf8', lvl.str_offsets[s_si], lvl.str_offsets[s_si + 1])
    let state_id = lvl.kf_state_id[k] >= 0 ? lvl.kf_state_id[k] : undefined

    if (k === kf0) {
      first_name = name || endonym || clean_id
      first_endo = endonym
      first_src = source
      first_state_id = state_id
    }

    keyframes.push({
      date: UfDate.formatDate(d),
      day: d.day,
      label: UfDate.formatDate(d),
      month: d.month,
      properties: {
        adm_level: lvl.adm_num,
        endonym: endonym || undefined,
        name: name || undefined,
        resolved_sources: resolveSubadminCitationsCached(source),
        source: source || undefined,
        state_id,
      },
      timestamp: ts,
      year: d.year,
    })
  }

  let parent_state = (first_state_id !== undefined && arg1_get_state_by_id)
    ? arg1_get_state_by_id(first_state_id)
    : null

  return {
    adm_level: lvl.adm_num,
    endonym: first_endo || undefined,
    id: clean_id,
    is_subadmin: true,
    keyframes,
    name: first_name,
    parent_state_name: parent_state?.name || undefined,
    resolved_sources: resolveSubadminCitationsCached(first_src),
  }
}
