import fs from 'fs'
import path from 'path'
import { performance } from 'perf_hooks'
import { getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import { UfDate } from '../framework/utils/uf_date.ts'
import type { HistoricalBorderKeyframe } from './atlas_naissance_loader.ts'
import { prewarmCityResolver } from './atlas_city_resolver.ts'
import {
  DVE1_HEADER_BYTES,
  DVE1_MAGIC,
  ensureEntityIdMap,
  getSubadminV3Root,
  isSubadminV3Available,
  loadSubadminLevel,
  loadSubadminLevelAsync,
  registerSubadminStoreClearer,
  resolveSubadminCitationsCached,
  type SubadminArchiveLevel,
} from './atlas_subadmin_store.ts'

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
      return JSON.parse(json_buf.toString('utf8', 0, total_read))
    } catch {
      return null
    }
  }

  return null
}

/**
 * Asynchronously prewarms `meta.dvsb` and `geom_lod0.dvsb` for configured subadmin & ADM0 levels on server startup
 * so the user's first Unified Subadmin request hits warm RAM in `< 5 ms` without blocking boot.
 *
 * @returns {Promise<void>}
 */
export async function prewarmSubadminV3Async (): Promise<void> {
  if (prewarm_promise)
    return prewarm_promise

  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling
  if (cfg?.prewarm_on_boot === false)
    return

  let target_levels = (Array.isArray(cfg?.prewarm_levels) && cfg.prewarm_levels.length > 0)
    ? cfg.prewarm_levels as SubadminArchiveLevel[]
    : (['adm0_defacto', 'adm1', 'adm2', 'adm3'] as SubadminArchiveLevel[])

  prewarm_promise = (async () => {
    let t0 = performance.now()
    let loaded_names: string[] = []
    await Promise.all(target_levels.map(async (arg0_lvl) => {
      try {
        let res = await loadSubadminLevelAsync(arg0_lvl)
        if (res) {
          if (res.adm_num === 0 || res.adm_num === 1)
            ensureEntityIdMap(res)
          loaded_names.push(`${arg0_lvl}(${res.ent_count})`)
        }
      } catch {
        //Ignore missing optional level during startup prewarm
      }
    }))
    try {
      prewarmCityResolver()
    } catch {
      //Non-fatal city prewarm fallback
    }
    if (loaded_names.length > 0) {
      console.log(
        `[SubadminStore] Prewarmed meta + LOD0 in ${(performance.now() - t0).toFixed(1)} ms: ${loaded_names.join(', ')}`
      )
    }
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
