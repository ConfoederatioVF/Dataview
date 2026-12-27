import fs from 'fs'
import os from 'os'
import path from 'path'
import { performance } from 'perf_hooks'
import { getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import { decodeDeltaInt16ToFloat32 } from '../framework/atlas/dvsb_format.ts'
import { UfDate, type UfDateObject } from '../framework/utils/uf_date.ts'
import { buildSubadminKeyframeLabel, type HistoricalBorderFeature, type HistoricalBorderKeyframe } from './atlas_naissance_loader.ts'
import { getStateCapitalInfo, prewarmCityResolverAsync } from './atlas_city_resolver.ts'
import { allocAlignedBuffer, isForegroundIoBusy, waitForBackgroundIoSlotAsync } from './server_io_priority.ts'
import {
  DVE1_HEADER_BYTES,
  DVE1_MAGIC,
  ensureArchiveFileHandle,
  ensureEntityIdMap,
  type GeomLodArchive,
  getLoadedSubadminLevel,
  getSubadminStoreGeneration,
  getSubadminV3Root,
  isSubadminLevelArchiveAvailable,
  isSubadminV3Available,
  type LoadedGeomPage,
  loadSubadminLevel,
  loadSubadminLevelAsync,
  registerSubadminStoreClearer,
  releaseArchiveLruEntries,
  resolveSubadminCitationsCached,
  type SubadminArchiveLevel,
  wrapLoadedPage,
} from './atlas_subadmin_store.ts'

let high_lod_prewarm_promise: Promise<void> | null = null
let prewarm_promise: Promise<void> | null = null
let entity_detail_fds = new Map<string, { ent_count: number; fd: number }>()

/**
 * Closes cached `entity_details.dvsb` file descriptors so background ADM0 recompilation never hits Windows locks.
 *
 * @returns {void}
 */
export function closeAdm0EntityDetailFds (): void {
  entity_detail_fds.forEach((arg0_entry) => {
    try {
      fs.closeSync(arg0_entry.fd)
    } catch {}
  })
  entity_detail_fds.clear()
}

registerSubadminStoreClearer(() => {
  high_lod_prewarm_promise = null
  prewarm_promise = null
  closeAdm0EntityDetailFds()
})

/**
 * Resolves cached open file descriptor and entity count for a `entity_details.dvsb` binary file.
 */
function openEntityDetailsFd (arg0_level: 'adm0_defacto' | 'adm0_dejure'): { ent_count: number; fd: number } | null {
  let cached = entity_detail_fds.get(arg0_level)
  if (cached)
    return cached

  let fp = path.join(getSubadminV3Root(), arg0_level, 'entity_details.dvsb')
  if (!fs.existsSync(fp))
    return null

  let fd: number | null = null
  try {
    fd = fs.openSync(fp, 'r')
    let hdr = Buffer.allocUnsafe(DVE1_HEADER_BYTES)
    fs.readSync(fd, hdr, 0, DVE1_HEADER_BYTES, 0)
    if (hdr.readUInt32LE(0) !== DVE1_MAGIC || hdr.readUInt32LE(4) !== 1) {
      fs.closeSync(fd)
      return null
    }
    let ent_count = hdr.readUInt32LE(8)
    let entry = { ent_count, fd }
    entity_detail_fds.set(arg0_level, entry)
    return entry
  } catch {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {}
    }
    return null
  }
}

/**
 * Looks up full entity details (description, keyframes, metadata) for an ADM0 polity from compiled
 * `subadmin_v3` `entity_details.dvsb` in `< 1 ms` without parsing `599 MiB` `atlas_defacto.naissance`.
 *
 * @param {string} arg0_entity_id
 *
 * @returns {any | null}
 */
export function getAdm0EntityDetailsV3 (arg0_entity_id: string): any | null {
  //Guard clauses
  if (!isSubadminV3Available())
    return null

  let raw_id = String(arg0_entity_id || '')
  let clean_id = raw_id.replace(/^(naissance_|detailed_|defacto_|dejure_)/, '')
  if (!clean_id)
    return null

  let level_order: Array<'adm0_defacto' | 'adm0_dejure'> = raw_id.startsWith('dejure_')
    ? ['adm0_dejure', 'adm0_defacto']
    : ['adm0_defacto', 'adm0_dejure']

  for (let i = 0; i < level_order.length; i++) {
    let lvl_name = level_order[i]
    let lvl = loadSubadminLevel(lvl_name)
    if (!lvl)
      continue
    let id_map = ensureEntityIdMap(lvl)
    let eidx = id_map.get(raw_id) ??
      id_map.get(clean_id) ??
      id_map.get(`defacto_${clean_id}`) ??
      id_map.get(`dejure_${clean_id}`) ??
      id_map.get(`naissance_${clean_id}`)
    if (eidx === undefined)
      continue

    let det = openEntityDetailsFd(lvl_name)
    if (!det || eidx >= det.ent_count)
      continue

    try {
      let off_buf = Buffer.allocUnsafe(16)
      fs.readSync(det.fd, off_buf, 0, 16, DVE1_HEADER_BYTES + eidx * 8)
      let start_off = off_buf.readDoubleLE(0)
      let end_off = off_buf.readDoubleLE(8)
      let byte_len = Math.max(0, Math.round(end_off - start_off))
      if (byte_len <= 0)
        return null
      let json_buf = Buffer.allocUnsafe(byte_len)
      let total_read = 0
      while (total_read < byte_len) {
        let r = fs.readSync(det.fd, json_buf, total_read, byte_len - total_read, start_off + total_read)
        if (r <= 0)
          break
        total_read += r
      }
      let parsed = JSON.parse(json_buf.toString('utf8', 0, total_read))
      if (parsed && Array.isArray(parsed.keyframes)) {
        let summary_list: any[] = Array.isArray(parsed.keyframes_summary) ? parsed.keyframes_summary : []
        let summary_by_ts = new Map<number, any>()
        for (let s = 0; s < summary_list.length; s++) {
          if (summary_list[s]?.timestamp !== undefined)
            summary_by_ts.set(Number(summary_list[s].timestamp), summary_list[s])
        }
        for (let x = 0; x < parsed.keyframes.length; x++) {
          let kf = parsed.keyframes[x]
          if (!kf)
            continue
          let match = (summary_list[x] && summary_list[x].timestamp === kf.timestamp)
            ? summary_list[x]
            : summary_by_ts.get(Number(kf.timestamp))
          if (match) {
            if (!kf.label && match.label)
              kf.label = String(match.label).replace(/\s*\/\s*/g, '/')
            if (kf.day === undefined && match.day !== undefined)
              kf.day = match.day
            if (kf.month === undefined && match.month !== undefined)
              kf.month = match.month
          }
          if (!kf.label) {
            if (kf.hasGeometry === false || kf.properties?.hidden === true)
              kf.label = 'Boundary unrecorded/hidden'
            else if (x === 0)
              kf.label = 'Recorded keyframe'
            else if (kf.properties?.name)
              kf.label = `Renamed to ${String(kf.properties.name).replace(/\n+/g, ' ')}`
            else
              kf.label = 'Boundary updated'
          }
        }
      }
      return parsed
    } catch {
      return null
    }
  }

  return null
}

/**
 * Sequentially streams a single LOD geometry archive into `arch.resident_pages` in yieldable chunks,
 * pausing immediately whenever any HTTP request or foreground disk read is active.
 *
 * @param {SubadminArchiveLevel} arg0_level
 * @param {GeomLodArchive} arg1_arch
 * @param {number} arg2_gen
 *
 * @returns {Promise<{ active_io_ms: number; bytes: number; paused_ms: number }>}
 */
async function prewarmSingleArchiveSequentialAsync (
  arg0_level: SubadminArchiveLevel,
  arg1_arch: GeomLodArchive,
  arg2_gen: number
): Promise<{ active_io_ms: number; bytes: number; paused_ms: number }> {
  //Convert from parameters
  let arch = arg1_arch
  let expected_gen = arg2_gen
  let level = arg0_level

  //Guard clauses
  if (arch.resident_pages || arch.page_count === 0)
    return { active_io_ms: 0, bytes: 0, paused_ms: 0 }
  if (getSubadminStoreGeneration() !== expected_gen)
    return { active_io_ms: 0, bytes: 0, paused_ms: 0 }

  //Declare local instance variables
  let active_io_ms = 0
  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling
  let chunk_size = Math.max(512*1024, (cfg?.prewarm_background_chunk_kb ?? 2048)*1024)
  let data_start = arch.page_file_off[0]
  let grace_ms = cfg?.prewarm_foreground_grace_ms ?? 400
  let last_end = arch.page_file_off[arch.page_count - 1] + arch.page_byte_len[arch.page_count - 1]
  let paused_ms = 0
  let total_bytes = last_end - data_start

  //Guard clauses
  if (total_bytes <= 0)
    return { active_io_ms: 0, bytes: 0, paused_ms: 0 }

  //Function body
  let all_buf = allocAlignedBuffer(total_bytes)
  let fh = await ensureArchiveFileHandle(arch)
  let total_read = 0

  while (total_read < total_bytes) {
    if (getSubadminStoreGeneration() !== expected_gen)
      return { active_io_ms, bytes: 0, paused_ms }
    if (isForegroundIoBusy(grace_ms)) {
      let pause_t0 = performance.now()
      let ok = await waitForBackgroundIoSlotAsync({
        grace_ms,
        should_abort: () => getSubadminStoreGeneration() !== expected_gen,
      })
      paused_ms += performance.now() - pause_t0
      if (!ok)
        return { active_io_ms, bytes: 0, paused_ms }
    }
    let to_read = Math.min(chunk_size, total_bytes - total_read)
    let read_t0 = performance.now()
    let res = await fh.read(all_buf, total_read, to_read, data_start + total_read)
    active_io_ms += performance.now() - read_t0
    if (res.bytesRead <= 0)
      break
    total_read += res.bytesRead
    await new Promise<void>((arg0_r) => setImmediate(arg0_r))
  }

  if (getSubadminStoreGeneration() !== expected_gen || total_read < total_bytes)
    return { active_io_ms, bytes: 0, paused_ms }

  let wrap_t0 = performance.now()
  let resident_pages = new Array<LoadedGeomPage>(arch.page_count)
  for (let p = 0; p < arch.page_count; p++) {
    let rel = arch.page_file_off[p] - data_start
    let p_len = arch.page_byte_len[p]
    let wrapped = wrapLoadedPage(all_buf.subarray(rel, rel + p_len))
    resident_pages[p] = wrapped
    arch.loaded_pages[p] = wrapped
    if ((p & 511) === 511)
      await new Promise<void>((arg0_r) => setImmediate(arg0_r))
  }
  active_io_ms += performance.now() - wrap_t0
  arch.resident_pages = resident_pages
  releaseArchiveLruEntries(level, arch.lod_idx)

  if (arch.fh) {
    let closing = arch.fh
    arch.fh = null
    arch.fh_promise = null
    await closing.close().catch(() => {})
  }

  //Return statement
  return { active_io_ms, bytes: total_bytes, paused_ms }
}

/**
 * Phase 2 background sequential prewarm: waits for boot/HTTP traffic to settle, then streams
 * LOD1 -> LOD2 -> LOD3 archives breadth-first into native Buffer RAM on high-RAM hosts while
 * immediately yielding on every chunk whenever an incoming HTTP or foreground disk request arrives.
 *
 * @param {SubadminArchiveLevel[]} [arg0_levels]
 *
 * @returns {Promise<void>}
 */
export function startHighLodBackgroundPrewarm (arg0_levels?: SubadminArchiveLevel[]): Promise<void> {
  if (high_lod_prewarm_promise)
    return high_lod_prewarm_promise

  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling
  if (cfg?.prewarm_background_lods === false)
    return Promise.resolve()

  let min_ram_gb = cfg?.prewarm_high_lods_min_ram_gb ?? 24
  let total_gb = os.totalmem()/(1024*1024*1024)
  if (total_gb < min_ram_gb)
    return Promise.resolve()

  let target_levels = (Array.isArray(arg0_levels) && arg0_levels.length > 0)
    ? arg0_levels
    : ((Array.isArray(cfg?.prewarm_levels) && cfg.prewarm_levels.length > 0)
      ? cfg.prewarm_levels as SubadminArchiveLevel[]
      : (['adm0_defacto', 'adm0_dejure', 'adm1', 'adm2', 'adm3'] as SubadminArchiveLevel[]))

  let expected_gen = getSubadminStoreGeneration()
  let idle_delay_ms = Math.max(0, cfg?.prewarm_background_idle_delay_ms ?? 2000)
  //Stream breadth-first by LOD tier (LOD1 across all levels first, then LOD2, then LOD3), smaller levels first within each tier
  let priority_order: SubadminArchiveLevel[] = ['adm1', 'adm2', 'adm3', 'adm0_dejure', 'adm0_defacto']
  let ordered_levels = priority_order.filter((arg0_l) => target_levels.includes(arg0_l))

  high_lod_prewarm_promise = (async () => {
    if (idle_delay_ms > 0) {
      let ok_idle = await waitForBackgroundIoSlotAsync({
        grace_ms: idle_delay_ms,
        poll_ms: 50,
        should_abort: () => getSubadminStoreGeneration() !== expected_gen,
      })
      if (!ok_idle)
        return
    }

    let t0 = performance.now()
    let total_active_io_ms = 0
    let total_paused_ms = 0
    let total_streamed_bytes = 0
    let streamed_count = 0

    for (let lod = 1; lod <= 3; lod++) {
      for (let i = 0; i < ordered_levels.length; i++) {
        if (getSubadminStoreGeneration() !== expected_gen)
          return
        let lvl = getLoadedSubadminLevel(ordered_levels[i])
        if (!lvl || lod >= lvl.geom_archives.length)
          continue
        let free_gb = os.freemem()/(1024*1024*1024)
        if (free_gb < 4)
          return
        let arch = lvl.geom_archives[lod]
        if (!arch || arch.resident_pages)
          continue
        try {
          let stats = await prewarmSingleArchiveSequentialAsync(lvl.level, arch, expected_gen)
          total_active_io_ms += stats.active_io_ms
          total_paused_ms += stats.paused_ms
          if (stats.bytes > 0) {
            total_streamed_bytes += stats.bytes
            streamed_count++
          }
        } catch {
          //Non-fatal background prewarm error; on-demand elevator I/O remains available
        }
      }
    }

    if (streamed_count > 0 && getSubadminStoreGeneration() === expected_gen) {
      let wall_ms = performance.now() - t0
      let pause_note = total_paused_ms >= 50 ? `, yielded ${total_paused_ms.toFixed(0)} ms to HTTP` : ''
      console.log(
        `[SubadminStore] Background sequential prewarm cached ${streamed_count} LOD1-3 archives (${(total_streamed_bytes/1048576).toFixed(1)} MB) in ${total_active_io_ms.toFixed(1)} ms I/O (${wall_ms.toFixed(1)} ms wall${pause_note})`
      )
    }
  })()

  return high_lod_prewarm_promise
}

/**
 * Awaits completion of both Phase 1 (meta + LOD0) and Phase 2 (background sequential LOD1–LOD3) prewarm.
 *
 * @returns {Promise<void>}
 */
export async function waitForSubadminFullPrewarmAsync (): Promise<void> {
  if (prewarm_promise)
    await prewarm_promise
  if (high_lod_prewarm_promise)
    await high_lod_prewarm_promise
}

/**
 * Asynchronously prewarms `meta.dvsb` and `geom_lod0.dvsb` sequentially (prioritising `adm0_defacto` first)
 * in yieldable chunks so incoming HTTP requests are never starved by parallel HDD seek storms.
 *
 * @param {{ defer_high_lods?: boolean }} [arg0_options]
 *
 * @returns {Promise<void>}
 */
export async function prewarmSubadminV3Async (arg0_options?: { defer_high_lods?: boolean }): Promise<void> {
  if (prewarm_promise)
    return prewarm_promise

  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling
  if (cfg?.prewarm_on_boot === false)
    return

  let defer_high_lods = Boolean(arg0_options?.defer_high_lods)
  let target_levels = (Array.isArray(cfg?.prewarm_levels) && cfg.prewarm_levels.length > 0)
    ? cfg.prewarm_levels as SubadminArchiveLevel[]
    : (['adm0_defacto', 'adm0_dejure', 'adm1', 'adm2', 'adm3'] as SubadminArchiveLevel[])

  //Always prioritise adm0_defacto first so default global view hits warm RAM immediately
  let ordered_targets: SubadminArchiveLevel[] = []
  if (target_levels.includes('adm0_defacto'))
    ordered_targets.push('adm0_defacto')
  for (let i = 0; i < target_levels.length; i++) {
    if (!ordered_targets.includes(target_levels[i]))
      ordered_targets.push(target_levels[i])
  }

  prewarm_promise = (async () => {
    let t0 = performance.now()
    let loaded_names: string[] = []
    for (let i = 0; i < ordered_targets.length; i++) {
      let lvl_name = ordered_targets[i]
      try {
        let res = await loadSubadminLevelAsync(lvl_name, { background: true })
        if (res) {
          if (res.adm_num === 0 || res.adm_num === 1)
            ensureEntityIdMap(res)
          loaded_names.push(`${lvl_name}(${res.ent_count})`)
        }
      } catch {
        //Ignore missing optional level during startup prewarm
      }
      if (lvl_name === 'adm0_defacto')
        await prewarmCityResolverAsync().catch(() => {})
    }
    if (!ordered_targets.includes('adm0_defacto'))
      await prewarmCityResolverAsync().catch(() => {})

    if (loaded_names.length > 0) {
      console.log(
        `[SubadminStore] Prewarmed meta + LOD0 in ${(performance.now() - t0).toFixed(1)} ms: ${loaded_names.join(', ')}`
      )
    }
    if (!defer_high_lods)
      void startHighLodBackgroundPrewarm(ordered_targets)
  })()

  return prewarm_promise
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
  let prev_geom_idx: number | undefined = undefined
  let prev_name = ''
  let prev_parent_state: any = null
  let prev_state_id: number | undefined = undefined

  for (let k = kf0; k < kf1; k++) {
    let ts = lvl.kf_start_ts[k]
    let d = UfDate.convertTimestampToDate(ts)
    let geom_idx = lvl.kf_geom_idx[k]
    let has_geometry = geom_idx >= 0
    let n_si = lvl.kf_name_str_idx[k]
    let e_si = lvl.kf_endonym_str_idx[k]
    let s_si = lvl.kf_source_str_idx[k]
    let name = lvl.str_bytes.toString('utf8', lvl.str_offsets[n_si], lvl.str_offsets[n_si + 1])
    let endonym = lvl.str_bytes.toString('utf8', lvl.str_offsets[e_si], lvl.str_offsets[e_si + 1])
    let source = lvl.str_bytes.toString('utf8', lvl.str_offsets[s_si], lvl.str_offsets[s_si + 1])
    let state_id = lvl.kf_state_id[k] >= 0 ? lvl.kf_state_id[k] : undefined
    let cur_parent_state = (state_id !== undefined && arg1_get_state_by_id)
      ? arg1_get_state_by_id(state_id)
      : null
    let kf_label = buildSubadminKeyframeLabel({
      geom_changed: prev_geom_idx !== undefined && geom_idx !== prev_geom_idx,
      has_geometry,
      index: k - kf0,
      name,
      parent_state: cur_parent_state,
      prev_name,
      prev_parent_state,
      prev_state_id,
      state_id,
    })

    if (k === kf0) {
      first_name = name || endonym || clean_id
      first_endo = endonym
      first_src = source
      first_state_id = state_id
    }

    keyframes.push({
      date: UfDate.formatDate(d),
      day: d.day,
      hasGeometry: has_geometry,
      label: kf_label,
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

    prev_geom_idx = geom_idx
    if (name)
      prev_name = name
    if (state_id !== undefined) {
      prev_state_id = state_id
      prev_parent_state = cur_parent_state
    }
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

/**
 * Reconstructs lightweight ADM0 border metadata directly from resident `meta.dvsb` in `< 0,5 ms`
 * without touching disk JSON caches or the 599 MiB `.naissance` file.
 *
 * @param {'defacto_borders' | 'dejure_borders'} arg0_dataset
 * @param {UfDateObject} arg1_date_obj
 * @param {number} arg2_ts
 * @param {(arg0_sid: number) => any} [arg3_get_state_by_id]
 *
 * @returns {Array<{ bbox?: number[]; id?: any; properties: Record<string, any> }> | null}
 */
export function queryAdm0MetadataFromV3Sync (
  arg0_dataset: string,
  arg1_date_obj: UfDateObject,
  arg2_ts: number,
  arg3_get_state_by_id?: (arg0_sid: number) => any
): Array<{ bbox?: number[]; id?: any; properties: Record<string, any> }> | null {
  let lvl_name: 'adm0_defacto' | 'adm0_dejure' | null = arg0_dataset === 'defacto_borders'
    ? 'adm0_defacto'
    : (arg0_dataset === 'dejure_borders' ? 'adm0_dejure' : null)
  if (!lvl_name || !isSubadminV3Available() || !isSubadminLevelArchiveAvailable(lvl_name))
    return null

  let lvl = getLoadedSubadminLevel(lvl_name) || loadSubadminLevel(lvl_name)
  if (!lvl)
    return null

  let n_ent = lvl.ent_count
  let ent_start = lvl.ent_start_ts
  let ent_end = lvl.ent_end_ts
  let ent_kf_s = lvl.ent_kf_start
  let kf_s_arr = lvl.kf_start_ts
  let kf_g_arr = lvl.kf_geom_idx
  let kf_n_arr = lvl.kf_name_str_idx
  let kf_st_arr = lvl.kf_state_id
  let kf_rgb_arr = lvl.kf_fill_rgba
  let arch0 = lvl.geom_archives[0]
  let str_bytes = lvl.str_bytes
  let str_offs = lvl.str_offsets
  let out: Array<{ bbox?: number[]; id?: any; properties: Record<string, any> }> = []

  for (let eidx = 0; eidx < n_ent; eidx++) {
    if (arg2_ts < ent_start[eidx] || arg2_ts >= ent_end[eidx])
      continue
    let kf0 = ent_kf_s[eidx]
    let kf1 = ent_kf_s[eidx + 1]
    let active_k = -1
    for (let k = kf1 - 1; k >= kf0; k--) {
      if (kf_s_arr[k] <= arg2_ts) {
        active_k = k
        break
      }
    }
    if (active_k === -1)
      continue
    let gid = kf_g_arr[active_k]
    if (gid < 0)
      continue

    let id_si = lvl.ent_id_str_idx[eidx]
    let eid = str_bytes.toString('utf8', str_offs[id_si], str_offs[id_si + 1])
    let n_si = kf_n_arr[active_k]
    let name = str_bytes.toString('utf8', str_offs[n_si], str_offs[n_si + 1]) || eid
    let st_id = kf_st_arr[active_k] >= 0 ? kf_st_arr[active_k] : undefined
    let cap_info = getStateCapitalInfo(st_id, arg1_date_obj.year, name, arg3_get_state_by_id, lvl_name === 'adm0_defacto')
    let rgba = kf_rgb_arr[active_k]
    let fill_hex = (rgba !== 0)
      ? `#${((rgba >>> 24) & 255).toString(16).padStart(2, '0')}${((rgba >>> 16) & 255).toString(16).padStart(2, '0')}${((rgba >>> 8) & 255).toString(16).padStart(2, '0')}`
      : cap_info.fill_color
    let gb4 = gid*4
    let bbox: [number, number, number, number] = [
      arch0.geom_bbox[gb4 + 0],
      arch0.geom_bbox[gb4 + 1],
      arch0.geom_bbox[gb4 + 2],
      arch0.geom_bbox[gb4 + 3],
    ]

    out.push({
      bbox,
      id: eid,
      properties: {
        cap_coords: cap_info.cap_coords,
        capkey: cap_info.capkey,
        caplat: cap_info.cap_coords ? cap_info.cap_coords[1] : undefined,
        caplong: cap_info.cap_coords ? cap_info.cap_coords[0] : undefined,
        capname: cap_info.capname,
        fill_color: fill_hex,
        id: eid,
        is_acapital: cap_info.is_acapital,
        name,
        name_long: name,
        polygonFill: fill_hex,
        state_id: st_id ?? cap_info.state_id,
      },
    })
  }

  return out
}

/**
 * Extracts a live `state_id -> #rrggbb` fill-colour map directly from resident `meta.dvsb`
 * at timestamp `arg1_ts` in `< 0,15 ms` without JSON parsing or geometry decoding.
 *
 * @param {string} arg0_dataset
 * @param {number} arg1_ts
 *
 * @returns {Map<number, string> | null}
 */
export function queryAdm0ActiveStateColorsFromV3Sync (
  arg0_dataset: string,
  arg1_ts: number
): Map<number, string> | null {
  //Convert from parameters
  let dataset = arg0_dataset
  let target_ts = arg1_ts

  //Declare local instance variables
  let lvl_name: 'adm0_defacto' | 'adm0_dejure' | null = dataset === 'defacto_borders'
    ? 'adm0_defacto'
    : (dataset === 'dejure_borders' ? 'adm0_dejure' : null)

  //Guard clauses
  if (!lvl_name || !isSubadminV3Available() || !isSubadminLevelArchiveAvailable(lvl_name))
    return null

  let lvl = getLoadedSubadminLevel(lvl_name) || loadSubadminLevel(lvl_name)
  if (!lvl)
    return null

  let ent_end = lvl.ent_end_ts
  let ent_kf_s = lvl.ent_kf_start
  let ent_start = lvl.ent_start_ts
  let kf_g_arr = lvl.kf_geom_idx
  let kf_rgb_arr = lvl.kf_fill_rgba
  let kf_s_arr = lvl.kf_start_ts
  let kf_st_arr = lvl.kf_state_id
  let n_ent = lvl.ent_count
  let out = new Map<number, string>()

  //Function body
  for (let eidx = 0; eidx < n_ent; eidx++) {
    if (target_ts < ent_start[eidx] || target_ts >= ent_end[eidx])
      continue
    let kf0 = ent_kf_s[eidx]
    let kf1 = ent_kf_s[eidx + 1]
    let active_k = -1
    for (let k = kf1 - 1; k >= kf0; k--) {
      if (kf_s_arr[k] <= target_ts) {
        active_k = k
        break
      }
    }
    if (active_k === -1 || kf_g_arr[active_k] < 0)
      continue
    let st_id = kf_st_arr[active_k]
    let rgba = kf_rgb_arr[active_k]
    if (st_id >= 0 && rgba !== 0) {
      let fill_hex = `#${((rgba >>> 24) & 255).toString(16).padStart(2, '0')}${((rgba >>> 16) & 255).toString(16).padStart(2, '0')}${((rgba >>> 8) & 255).toString(16).padStart(2, '0')}`
      out.set(st_id, fill_hex)
    }
  }

  //Return statement
  return out
}

/**
 * Looks up a single historical ADM0 border feature directly from compiled `subadmin_v3` archives
 * in `< 1 ms` (never parsing 599 MiB `.naissance` files on `/api/atlas/border`).
 *
 * @param {string} arg0_dataset
 * @param {UfDateObject} arg1_date_obj
 * @param {number} arg2_ts
 * @param {string | undefined} arg3_state_id
 * @param {string | undefined} arg4_name
 * @param {(arg0_sid: number) => any} [arg5_get_state_by_id]
 *
 * @returns {HistoricalBorderFeature | null}
 */
export function queryAdm0SingleFeatureFromV3Sync (
  arg0_dataset: string,
  arg1_date_obj: UfDateObject,
  arg2_ts: number,
  arg3_state_id?: string,
  arg4_name?: string,
  arg5_get_state_by_id?: (arg0_sid: number) => any
): HistoricalBorderFeature | null {
  let lvl_name: 'adm0_defacto' | 'adm0_dejure' | null = arg0_dataset === 'defacto_borders'
    ? 'adm0_defacto'
    : (arg0_dataset === 'dejure_borders' ? 'adm0_dejure' : null)
  if (!lvl_name || !isSubadminV3Available() || !isSubadminLevelArchiveAvailable(lvl_name))
    return null

  let lvl = getLoadedSubadminLevel(lvl_name) || loadSubadminLevel(lvl_name)
  if (!lvl)
    return null

  let clean_sid = arg3_state_id !== undefined ? String(arg3_state_id).replace(/^(naissance_|detailed_|defacto_|dejure_)/, '') : undefined
  let q_name_lower = arg4_name ? arg4_name.toLowerCase().trim() : ''
  let n_ent = lvl.ent_count
  let str_bytes = lvl.str_bytes
  let str_offs = lvl.str_offsets

  let matched_eidx = -1
  let matched_kidx = -1
  let partial_eidx = -1
  let partial_kidx = -1

  for (let eidx = 0; eidx < n_ent; eidx++) {
    if (arg2_ts < lvl.ent_start_ts[eidx] || arg2_ts >= lvl.ent_end_ts[eidx])
      continue
    let kf0 = lvl.ent_kf_start[eidx]
    let kf1 = lvl.ent_kf_start[eidx + 1]
    let active_k = -1
    for (let k = kf1 - 1; k >= kf0; k--) {
      if (lvl.kf_start_ts[k] <= arg2_ts) {
        active_k = k
        break
      }
    }
    if (active_k === -1 || lvl.kf_geom_idx[active_k] < 0)
      continue

    let id_si = lvl.ent_id_str_idx[eidx]
    let eid = str_bytes.toString('utf8', str_offs[id_si], str_offs[id_si + 1])
    let clean_eid = eid.replace(/^(naissance_|detailed_|defacto_|dejure_)/, '')
    let n_si = lvl.kf_name_str_idx[active_k]
    let nm = str_bytes.toString('utf8', str_offs[n_si], str_offs[n_si + 1])
    let nm_lower = nm.toLowerCase().trim()
    let st_id = lvl.kf_state_id[active_k] >= 0 ? String(lvl.kf_state_id[active_k]) : ''

    let id_hit = Boolean(clean_sid !== undefined && (clean_eid === clean_sid || st_id === clean_sid))
    let exact_name_hit = Boolean(q_name_lower && nm_lower === q_name_lower)

    if ((clean_sid !== undefined && !q_name_lower && id_hit) || (q_name_lower && exact_name_hit && (clean_sid === undefined || id_hit))) {
      matched_eidx = eidx
      matched_kidx = active_k
      break
    }
    if (partial_eidx === -1 && q_name_lower && nm_lower && (nm_lower.includes(q_name_lower) || q_name_lower.includes(nm_lower))) {
      partial_eidx = eidx
      partial_kidx = active_k
    }
  }

  let final_eidx = matched_eidx !== -1 ? matched_eidx : partial_eidx
  let final_kidx = matched_eidx !== -1 ? matched_kidx : partial_kidx
  if (final_eidx === -1 || final_kidx === -1)
    return null

  let gid = lvl.kf_geom_idx[final_kidx]
  //Prefer highest resident LOD (falls back to resident LOD0 for instant < 0,5 ms sync decode)
  let arch = lvl.geom_archives[0]
  for (let l = lvl.geom_archives.length - 1; l >= 0; l--) {
    let cand = lvl.geom_archives[l]
    if (cand && cand.loaded_pages[cand.geom_page_id[gid]]) {
      arch = cand
      break
    }
  }
  let pid = arch.geom_page_id[gid]
  let page = arch.loaded_pages[pid]
  if (!page) {
    let p_len = arch.page_byte_len[pid]
    let p_off = arch.page_file_off[pid]
    let raw = Buffer.from(new ArrayBuffer(p_len))
    let fd = fs.openSync(arch.file_path, 'r')
    try {
      fs.readSync(fd, raw, 0, p_len, p_off)
    } finally {
      fs.closeSync(fd)
    }
    page = wrapLoadedPage(raw)
  }

  let word_off = arch.geom_page_off[gid] >>> 2
  let pc = arch.geom_poly_count[gid]
  let rc = arch.geom_ring_count[gid]
  let vc = arch.geom_vert_count[gid]
  let d_bytes = arch.geom_delta_bytes[gid]
  let r_word = word_off + pc
  let v_i16_start = (r_word + rc) << 1
  let delta_i16 = page.i16.subarray(v_i16_start, v_i16_start + (d_bytes >>> 1))
  let decoded_verts = decodeDeltaInt16ToFloat32(delta_i16, vc)
  let v_cursor = 0
  let polys: number[][][][] = new Array(pc)
  for (let p = 0; p < pc; p++) {
    let num_rings = page.u32[word_off + p]
    let rings: number[][][] = new Array(num_rings)
    for (let r = 0; r < num_rings; r++) {
      let nv = page.u32[r_word++]
      let ring: number[][] = new Array(nv)
      for (let v = 0; v < nv; v++)
        ring[v] = [decoded_verts[v_cursor++], decoded_verts[v_cursor++]]
      rings[r] = ring
    }
    polys[p] = rings
  }
  let geometry: { coordinates: any; type: 'Polygon' | 'MultiPolygon' } = (pc === 1)
    ? { coordinates: polys[0] || [], type: 'Polygon' }
    : { coordinates: polys, type: 'MultiPolygon' }

  let id_si = lvl.ent_id_str_idx[final_eidx]
  let eid = str_bytes.toString('utf8', str_offs[id_si], str_offs[id_si + 1])
  let n_si = lvl.kf_name_str_idx[final_kidx]
  let name = str_bytes.toString('utf8', str_offs[n_si], str_offs[n_si + 1]) || eid
  let sym_si = lvl.kf_sym_str_idx[final_kidx]
  let raw_sym = str_bytes.toString('utf8', str_offs[sym_si], str_offs[sym_si + 1])
  let parsed_meta: any = null
  if (raw_sym) {
    try {
      parsed_meta = JSON.parse(raw_sym)
    } catch {}
  }
  let base_props: Record<string, any> = parsed_meta?.properties ? { ...parsed_meta.properties } : {}
  let st_id = lvl.kf_state_id[final_kidx] >= 0 ? lvl.kf_state_id[final_kidx] : undefined
  let cap_info = getStateCapitalInfo(st_id, arg1_date_obj.year, name, arg5_get_state_by_id, lvl_name === 'adm0_defacto')
  let rgba = lvl.kf_fill_rgba[final_kidx]
  let fill_hex = (rgba !== 0)
    ? `#${((rgba >>> 24) & 255).toString(16).padStart(2, '0')}${((rgba >>> 16) & 255).toString(16).padStart(2, '0')}${((rgba >>> 8) & 255).toString(16).padStart(2, '0')}`
    : (base_props.polygonFill || cap_info.fill_color)
  let start_d = UfDate.convertTimestampToDate(lvl.ent_start_ts[final_eidx])
  let end_ts = lvl.ent_end_ts[final_eidx]
  let end_d = end_ts < 999999999990 ? UfDate.convertTimestampToDate(end_ts) : null

  return {
    bbox: [
      arch.geom_bbox[gid*4 + 0],
      arch.geom_bbox[gid*4 + 1],
      arch.geom_bbox[gid*4 + 2],
      arch.geom_bbox[gid*4 + 3],
    ],
    geometry,
    id: parsed_meta?.raw_id || eid,
    properties: {
      ...base_props,
      _sanitized: true,
      adm_level: 0,
      cap_coords: cap_info.cap_coords,
      capkey: cap_info.capkey,
      caplat: cap_info.cap_coords ? cap_info.cap_coords[1] : undefined,
      caplong: cap_info.cap_coords ? cap_info.cap_coords[0] : undefined,
      capname: cap_info.capname,
      color: fill_hex || base_props.color,
      date: UfDate.formatDate(arg1_date_obj),
      endDate: end_d ? UfDate.formatDate(end_d) : 'Present',
      endYear: end_d ? end_d.year : 2026,
      fillColor: fill_hex || base_props.fillColor,
      fill_color: fill_hex || base_props.fill_color,
      id: base_props.id ?? eid,
      is_acapital: cap_info.is_acapital,
      is_subadmin: false,
      keyframes: [],
      name,
      polygonFill: fill_hex || base_props.polygonFill,
      startDate: UfDate.formatDate(start_d),
      startYear: start_d.year,
      state_id: st_id ?? base_props.state_id,
    },
    type: 'Feature',
  }
}
