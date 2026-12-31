import fsp from 'fs/promises'
import os from 'os'
import { getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import {
  allocAlignedBuffer,
  beginForegroundDiskIo,
  isForegroundIoBusy,
} from './server_io_priority.ts'
import type {
  GeomLodArchive,
  LoadedGeomPage,
  LoadedSubadminLevel,
  SubadminArchiveLevel,
} from './atlas_subadmin_store.ts'

interface PageLruEntry {
  arch: GeomLodArchive
  page: LoadedGeomPage
  pid: number
}

let page_lru = new Map<string, PageLruEntry>()

/**
 * Clears all global geometry page LRU entries.
 *
 * @returns {void}
 */
export function clearSubadminPageLru (): void {
  page_lru.clear()
}

/**
 * Ensures an async `FileHandle` is open for a geometry archive with single-flight protection.
 *
 * @param {GeomLodArchive} arg0_arch
 *
 * @returns {Promise<fsp.FileHandle>}
 */
export async function ensureArchiveFileHandle (arg0_arch: GeomLodArchive): Promise<fsp.FileHandle> {
  //Convert from parameters
  let arch = arg0_arch

  //Guard clauses
  if (arch.fh && !arch.fh_close_pending)
    return arch.fh

  //Function body
  if (!arch.fh_promise) {
    let open_promise = fsp.open(arch.file_path, 'r').then((arg0_fh) => {
      if (arch.fh_promise !== open_promise) {
        arg0_fh.close().catch(() => {})
        throw new Error('Archive handle retired during open')
      }
      arch.fh = arg0_fh
      arch.fh_close_pending = false
      return arg0_fh
    }).catch((arg0_err) => {
      if (arch.fh_promise === open_promise)
        arch.fh_promise = null
      throw arg0_err
    })
    arch.fh_promise = open_promise
  }

  //Return statement
  return arch.fh_promise
}


/**
 * Releases an active reader reference on a geometry archive FileHandle and closes it if retirement was pending.
 *
 * @param {GeomLodArchive} arg0_arch
 * @param {fsp.FileHandle | null} arg1_fh
 *
 * @returns {void}
 */
function releaseArchiveFileHandleRef (arg0_arch: GeomLodArchive, arg1_fh: fsp.FileHandle | null): void {
  //Convert from parameters
  let arch = arg0_arch
  let fh = arg1_fh

  //Guard clauses
  if (!fh)
    return

  //Function body
  arch.fh_readers = Math.max(0, arch.fh_readers - 1)
  if (arch.fh_close_pending && arch.fh_readers === 0 && arch.fh === fh) {
    arch.fh = null
    arch.fh_promise = null
    arch.fh_close_pending = false
    fh.close().catch(() => {})
  }
}

/**
 * Reports whether any foreground HTTP request or DVSB page disk read is currently active
 * so background prewarm yields immediately.
 *
 * @returns {boolean}
 */
export function isForegroundDiskIoActive (): boolean {
  //Declare local instance variables
  let grace_ms = getOptimisationConfig().config.atlas_subadmin_scaling?.prewarm_foreground_grace_ms ?? 400

  //Return statement
  return isForegroundIoBusy(grace_ms)
}

/**
 * Asynchronously fetches a geometry page from resident RAM, global LRU, or async disk read with single-flight deduplication.
 *
 * @param {SubadminArchiveLevel} arg0_level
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
  //Convert from parameters
  let arch = arg1_arch
  let level = arg0_level
  let page_id = arg2_page_id
  let signal = arg3_signal

  //Guard clauses
  if (signal?.aborted)
    throw new DOMException('Aborted', 'AbortError')
  if (arch.loaded_pages[page_id])
    return arch.loaded_pages[page_id]!

  //Declare local instance variables
  let cache_key = `${level}:${arch.lod_idx}:${page_id}`
  let existing_flight = arch.in_flight_pages.get(page_id)
  let hit = page_lru.get(cache_key)
  let p_len = arch.page_byte_len[page_id]
  let p_off = arch.page_file_off[page_id]

  //Function body
  if (hit) {
    page_lru.delete(cache_key)
    page_lru.set(cache_key, hit)
    arch.loaded_pages[page_id] = hit.page
    return hit.page
  }

  if (existing_flight)
    return existing_flight

  let promise = (async () => {
    let release_fg = beginForegroundDiskIo()
    let acquired_fh: fsp.FileHandle | null = null
    try {
      let fh = await ensureArchiveFileHandle(arch)
      if (signal?.aborted)
        throw new DOMException('Aborted', 'AbortError')
      arch.fh_readers++
      acquired_fh = fh
      let raw = allocAlignedBuffer(p_len)
      let total_read = 0
      while (total_read < p_len) {
        let res = await fh.read(raw, total_read, p_len - total_read, p_off + total_read)
        if (res.bytesRead <= 0)
          break
        total_read += res.bytesRead
      }
      let page = wrapLoadedPage(raw)
      let max_pages = resolveAdaptiveMaxGeometryPages()
      while (page_lru.size >= max_pages) {
        let oldest = page_lru.keys().next().value
        if (oldest !== undefined) {
          let ev = page_lru.get(oldest)
          if (ev && !ev.arch.resident_pages)
            ev.arch.loaded_pages[ev.pid] = undefined
          page_lru.delete(oldest)
        } else {
          break
        }
      }
      page_lru.set(cache_key, { arch, page, pid: page_id })
      arch.loaded_pages[page_id] = page
      return page
    } finally {
      releaseArchiveFileHandleRef(arch, acquired_fh)
      release_fg()
      arch.in_flight_pages.delete(page_id)
    }
  })()

  arch.in_flight_pages.set(page_id, promise)

  //Return statement
  return promise
}

/**
 * Ensures any non-resident geometry pages needed by the current batch are loaded into `arch.loaded_pages[pid]`.
 *
 * @param {LoadedSubadminLevel[]} arg0_levels
 * @param {0 | 1 | 2 | 3} arg1_lod
 * @param {Uint8Array} arg2_lvl_idxs
 * @param {Uint32Array} arg3_geom_ids
 * @param {number} arg4_f_cnt
 * @param {AbortSignal} [arg5_signal]
 *
 * @returns {Promise<void>}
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
 * Removes all LRU entries belonging to a specific `(level, lod)` once that archive becomes fully resident.
 *
 * @param {SubadminArchiveLevel} arg0_level
 * @param {number} arg1_lod_idx
 *
 * @returns {void}
 */
export function releaseArchiveLruEntries (arg0_level: SubadminArchiveLevel, arg1_lod_idx: number): void {
  //Convert from parameters
  let level = arg0_level
  let lod_idx = arg1_lod_idx

  //Declare local instance variables
  let prefix = `${level}:${lod_idx}:`

  //Function body
  for (let key of page_lru.keys()) {
    if (key.startsWith(prefix))
      page_lru.delete(key)
  }
}

/**
 * Resolves an adaptive RAM page budget clamped safely by host total physical memory.
 *
 * @returns {number}
 */
export function resolveAdaptiveMaxGeometryPages (): number {
  //Declare local instance variables
  let cfg_max = getOptimisationConfig().config.atlas_subadmin_scaling?.max_geometry_pages_in_ram ?? 12000
  let total_gb = os.totalmem()/(1024*1024*1024)

  //Return statement
  if (total_gb >= 32)
    return cfg_max
  if (total_gb >= 16)
    return Math.min(cfg_max, 4096)
  return Math.min(cfg_max, 1024)
}

/**
 * Ensures all geometry pages needed for a matched feature batch are loaded concurrently with gap-bridging
 * monotonic elevator run coalescing (minimising HDD seeks) while pinning references into `page_maps`.
 *
 * @param {LoadedSubadminLevel[]} arg0_levels
 * @param {0 | 1 | 2 | 3} arg1_lod
 * @param {Uint8Array} arg2_lvl_idxs
 * @param {Uint32Array} arg3_geom_ids
 * @param {number} arg4_f_cnt
 * @param {AbortSignal} [arg5_signal]
 *
 * @returns {Promise<Map<number, LoadedGeomPage>[]>}
 */
export async function resolveNeededPagesAsync (
  arg0_levels: LoadedSubadminLevel[],
  arg1_lod: 0 | 1 | 2 | 3,
  arg2_lvl_idxs: Uint8Array,
  arg3_geom_ids: Uint32Array,
  arg4_f_cnt: number,
  arg5_signal?: AbortSignal
): Promise<Map<number, LoadedGeomPage>[]> {
  //Convert from parameters
  let f_cnt = arg4_f_cnt
  let geom_ids = arg3_geom_ids
  let levels = arg0_levels
  let lod = arg1_lod
  let lvl_idxs = arg2_lvl_idxs
  let signal = arg5_signal

  //Declare local instance variables
  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling
  let in_flight_waits: Promise<void>[] = []
  let io_concurrency = Math.max(1, Math.min(8, cfg?.io_concurrency ?? 2))
  let max_gap_bytes = Math.max(0, cfg?.io_gap_bridge_bytes ?? 1572864)
  let max_pages = resolveAdaptiveMaxGeometryPages()
  let max_run_bytes = Math.max(512*1024, cfg?.io_max_run_bytes ?? 8388608)
  let missing_pids: number[][] = levels.map(() => [])
  let page_maps: Map<number, LoadedGeomPage>[] = levels.map(() => new Map<number, LoadedGeomPage>())
  let read_runs: Array<{
    arch: GeomLodArchive
    first_pid: number
    last_pid: number
    lvl: LoadedSubadminLevel
    map_for_lvl: Map<number, LoadedGeomPage>
    needed_set: Set<number>
    run_bytes: number
    run_off: number
  }> = []

  //Function body
  for (let i = 0; i < f_cnt; i++) {
    let li = lvl_idxs[i]
    let gid = geom_ids[i]
    let lvl = levels[li]
    let arch = lvl.geom_archives[lod] || lvl.geom_archives[lvl.geom_archives.length - 1]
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

  for (let li = 0; li < levels.length; li++) {
    let pids = missing_pids[li]
    if (pids.length === 0)
      continue
    pids.sort((arg0_a, arg1_b) => arg0_a - arg1_b)
    let lvl = levels[li]
    let arch = lvl.geom_archives[lod] || lvl.geom_archives[lvl.geom_archives.length - 1]
    let map_for_lvl = page_maps[li]

    let batch_pids: number[] = []
    for (let k = 0; k < pids.length; k++) {
      let pid = pids[k]
      if (arch.in_flight_pages.has(pid)) {
        in_flight_waits.push(
          loadGeomPageAsync(lvl.level, arch, pid, signal).then((arg0_p) => {
            map_for_lvl.set(pid, arg0_p)
          })
        )
      } else {
        batch_pids.push(pid)
      }
    }

    //Coalesce nearby pages across small gaps into monotonic elevator runs to minimise HDD head seeks
    let r_i = 0
    while (r_i < batch_pids.length) {
      let first_pid = batch_pids[r_i]
      let first_off = arch.page_file_off[first_pid]
      let last_pid = first_pid
      let last_end = first_off + arch.page_byte_len[first_pid]
      let needed_set = new Set<number>([first_pid])
      r_i++
      while (r_i < batch_pids.length) {
        let next_pid = batch_pids[r_i]
        let next_off = arch.page_file_off[next_pid]
        let next_end = next_off + arch.page_byte_len[next_pid]
        let gap_bytes = next_off - last_end
        if (gap_bytes > max_gap_bytes || (next_end - first_off) > max_run_bytes)
          break
        needed_set.add(next_pid)
        last_pid = next_pid
        last_end = next_end
        r_i++
      }
      read_runs.push({
        arch,
        first_pid,
        last_pid,
        lvl,
        map_for_lvl,
        needed_set,
        run_bytes: last_end - first_off,
        run_off: first_off,
      })
    }
  }

  let insertLruPage = (
    arg0_lvl: LoadedSubadminLevel,
    arg1_arch: GeomLodArchive,
    arg2_pid: number,
    arg3_page: LoadedGeomPage,
    arg4_required: boolean
  ) => {
    if (arg1_arch.resident_pages)
      return
    let cache_key = `${arg0_lvl.level}:${arg1_arch.lod_idx}:${arg2_pid}`
    if (!arg4_required && page_lru.size >= max_pages)
      return
    while (page_lru.size >= max_pages) {
      let oldest = page_lru.keys().next().value
      if (oldest !== undefined) {
        let ev = page_lru.get(oldest)
        if (ev && !ev.arch.resident_pages)
          ev.arch.loaded_pages[ev.pid] = undefined
        page_lru.delete(oldest)
      } else {
        break
      }
    }
    page_lru.set(cache_key, { arch: arg1_arch, page: arg3_page, pid: arg2_pid })
    arg1_arch.loaded_pages[arg2_pid] = arg3_page
  }

  let executeRun = async (arg0_run: typeof read_runs[number]): Promise<void> => {
    if (signal?.aborted)
      throw new DOMException('Aborted', 'AbortError')
    let arch = arg0_run.arch
    let all_warm = true
    for (let pid of arg0_run.needed_set) {
      let existing = arch.loaded_pages[pid]
      if (existing) {
        arg0_run.map_for_lvl.set(pid, existing)
      } else {
        all_warm = false
      }
    }
    if (all_warm)
      return

    let fh = await ensureArchiveFileHandle(arch)
    if (signal?.aborted)
      throw new DOMException('Aborted', 'AbortError')
    let raw_run = allocAlignedBuffer(arg0_run.run_bytes)
    let total_read = 0
    arch.fh_readers++
    try {
      while (total_read < arg0_run.run_bytes) {
        let res = await fh.read(raw_run, total_read, arg0_run.run_bytes - total_read, arg0_run.run_off + total_read)
        if (res.bytesRead <= 0)
          break
        total_read += res.bytesRead
      }
    } finally {
      releaseArchiveFileHandleRef(arch, fh)
    }
    for (let pid = arg0_run.first_pid; pid <= arg0_run.last_pid; pid++) {
      let is_needed = arg0_run.needed_set.has(pid)
      let already = arch.loaded_pages[pid]
      if (already) {
        if (is_needed)
          arg0_run.map_for_lvl.set(pid, already)
        continue
      }
      if (!is_needed && page_lru.size >= max_pages)
        continue
      let rel_off = arch.page_file_off[pid] - arg0_run.run_off
      let p_len = arch.page_byte_len[pid]
      if (rel_off < 0 || rel_off + p_len > total_read)
        continue
      let page_buf = allocAlignedBuffer(p_len)
      raw_run.copy(page_buf, 0, rel_off, rel_off + p_len)
      let page = wrapLoadedPage(page_buf)
      insertLruPage(arg0_run.lvl, arch, pid, page, is_needed)
      if (is_needed)
        arg0_run.map_for_lvl.set(pid, page)
    }
  }

  if (read_runs.length > 0 || in_flight_waits.length > 0) {
    let release_fg = beginForegroundDiskIo()
    try {
      let run_cursor = 0
      let worker_cnt = Math.min(io_concurrency, read_runs.length)
      let workers: Promise<void>[] = [...in_flight_waits]
      for (let w = 0; w < worker_cnt; w++) {
        workers.push((async () => {
          while (run_cursor < read_runs.length) {
            let idx = run_cursor++
            await executeRun(read_runs[idx])
          }
        })())
      }
      await Promise.all(workers)
    } finally {
      release_fg()
    }
  }

  //Return statement
  return page_maps
}

/**
 * Wraps a raw Buffer into an 8-byte-aligned TypedArray page (`u32`, `u16`, `i16`).
 *
 * @param {Buffer} arg0_buf
 *
 * @returns {LoadedGeomPage}
 */
export function wrapLoadedPage (arg0_buf: Buffer): LoadedGeomPage {
  //Convert from parameters
  let buf = arg0_buf

  //Function body
  if ((buf.byteOffset & 7) !== 0) {
    let aligned = Buffer.from(new ArrayBuffer(buf.length))
    buf.copy(aligned)
    buf = aligned
  }

  //Return statement
  return {
    buf,
    i16: new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 1),
    u16: new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 1),
    u32: new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 2),
  }
}
