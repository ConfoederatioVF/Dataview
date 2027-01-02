import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { performance } from 'perf_hooks'
import { clearNaissanceCache, getEntityKeyframesSummary, loadNaissance } from '../core/server/atlas_naissance_loader.ts'
import { computeGeometryBBox } from '../core/server/atlas_geometry_utils.ts'
import { packHexColorUint32 } from '../core/server/atlas_subadmin_store.ts'
import { UfDate } from '../core/framework/utils/uf_date.ts'
import { writeEntityDetailsArchive, writeGeomLodArchive, writeMetaArchive } from './subadmin_archive_writer.ts'
import type { WorkerFlatLod } from './subadmin_geom_worker.ts'

export interface Adm0CompileWorkerPool {
  runBatch: (
    arg0_geoms: any[],
    arg1_skerry_lods: [number, number, number, number],
    arg2_tol_lods: [number, number, number, number],
    arg3_pretriangulate: boolean,
    arg4_globe_subdivision_deg: number
  ) => Promise<Array<{
    bbox: [number, number, number, number]
    l0: WorkerFlatLod
    l1: WorkerFlatLod
    l2: WorkerFlatLod
    l3: WorkerFlatLod
  }>>
}

export interface CompileAdm0LevelV3Options {
  compile_concurrency: number
  file_path: string
  globe_subdivision_deg: number
  id_prefix: string
  is_defacto: boolean
  is_dejure: boolean
  level_name: 'adm0_defacto' | 'adm0_dejure'
  out_root: string
  pool: Adm0CompileWorkerPool
  skerry_lods: [number, number, number, number]
  state_fill_by_id: Map<number, string>
  tol_lods: [number, number, number, number]
}

/**
 * Compiles `atlas_defacto.naissance` or `atlas_dejure.naissance` into a paged DVSB v3 binary archive
 * (`meta.dvsb`, `geom_lod0..3.dvsb` with pre-triangulated Grid-Subdivided Earcut indices, and `entity_details.dvsb`).
 *
 * @param {CompileAdm0LevelV3Options} arg0_opts
 *
 * @returns {Promise<number>} Mtime of the compiled `.naissance` source file.
 */
export async function compileAdm0LevelV3 (arg0_opts: CompileAdm0LevelV3Options): Promise<number> {
  let t_lvl = performance.now()
  let opts = arg0_opts
  if (!fs.existsSync(opts.file_path)) {
    console.warn(`[CompileAtlas] Skipping ${opts.level_name}: file not found at ${opts.file_path}`)
    return 0
  }

  let mtime = fs.statSync(opts.file_path).mtimeMs
  let level_dir = path.join(opts.out_root, opts.level_name)
  if (!fs.existsSync(level_dir))
    fs.mkdirSync(level_dir, { recursive: true })

  let entities = loadNaissance(opts.file_path)

  let str_map = new Map<string, number>()
  let str_chunks: Buffer[] = []
  let str_offsets: number[] = [0]
  let total_str_bytes = 0
  let internStr = function (arg0_s: string): number {
    let s = arg0_s || ''
    let existing = str_map.get(s)
    if (existing !== undefined)
      return existing
    let idx = str_offsets.length - 1
    str_map.set(s, idx)
    let buf = Buffer.from(s, 'utf8')
    str_chunks.push(buf)
    total_str_bytes += buf.length
    str_offsets.push(total_str_bytes)
    return idx
  }
  internStr('')

  let ent_start_list: number[] = []
  let ent_end_list: number[] = []
  let ent_bbox_list: number[] = []
  let ent_kf_start_list: number[] = []
  let ent_id_str_list: number[] = []
  let detail_bufs: Buffer[] = []

  let kf_start_list: number[] = []
  let kf_end_list: number[] = []
  let kf_geom_idx_list: number[] = []
  let kf_name_str_list: number[] = []
  let kf_endo_str_list: number[] = []
  let kf_src_str_list: number[] = []
  let kf_state_id_list: number[] = []
  let kf_fill_rgba_list: number[] = []
  let kf_sym_str_list: number[] = []

  let l0_packs: WorkerFlatLod[] = []
  let l1_packs: WorkerFlatLod[] = []
  let l2_packs: WorkerFlatLod[] = []
  let l3_packs: WorkerFlatLod[] = []
  let pending_geoms: any[] = []
  let pending_base_gid = 0
  let geom_count = 0
  let batch_promises: Promise<void>[] = []

  let flushGeomBatch = function (arg0_force: boolean) {
    let batch_len = pending_geoms.length
    if (batch_len === 0 || (!arg0_force && batch_len < 128))
      return
    let geoms_copy = pending_geoms
    let base_gid = pending_base_gid
    pending_geoms = []
    pending_base_gid = geom_count

    let p = opts.pool.runBatch(
      geoms_copy,
      opts.skerry_lods,
      opts.tol_lods,
      true,
      opts.globe_subdivision_deg
    ).then((arg0_res) => {
      for (let i = 0; i < arg0_res.length; i++) {
        l0_packs[base_gid + i] = arg0_res[i].l0
        l1_packs[base_gid + i] = arg0_res[i].l1
        l2_packs[base_gid + i] = arg0_res[i].l2
        l3_packs[base_gid + i] = arg0_res[i].l3
      }
    })
    batch_promises.push(p)
  }

  let global_geom_hash_map = new Map<string, number>()
  let entity_count = 0

  for (let [ent_id, ent] of entities.entries()) {
    let ts_list = ent.sorted_timestamps
    if (!ts_list || ts_list.length === 0)
      continue

    let current_geom: any = null
    let current_props: Record<string, any> = {}
    let current_symbol: Record<string, any> = {}
    let resolved_frames: Array<{ geom: any | null; props: Record<string, any>; symbol: Record<string, any>; ts: number }> = []

    for (let k = 0; k < ts_list.length; k++) {
      let ts = ts_list[k]
      let kf = ent.keyframes.get(ts)
      if (!kf)
        continue
      if (kf[0] !== undefined && kf[0] !== 'undefined')
        current_geom = kf[0]
      if (kf[1] !== undefined && kf[1] !== 'undefined' && typeof kf[1] === 'object' && kf[1] !== null)
        current_symbol = { ...current_symbol, ...kf[1] }
      if (kf[2] !== undefined && kf[2] !== 'undefined' && typeof kf[2] === 'object' && kf[2] !== null)
        current_props = { ...current_props, ...kf[2] }

      let hidden_or_empty = current_props.hidden === true || !current_geom
      let g = hidden_or_empty
        ? null
        : (current_geom.feature?.geometry || current_geom.geometry || (current_geom.type && current_geom.coordinates ? current_geom : null))
      resolved_frames.push({
        geom: (g && g.coordinates) ? g : null,
        props: { ...current_props },
        symbol: { ...current_symbol },
        ts,
      })
    }

    if (resolved_frames.length === 0)
      continue

    let local_ref_map = new Map<any, number>()
    let ent_min_x = 180
    let ent_min_y = 90
    let ent_max_x = -180
    let ent_max_y = -90
    let has_any_geom = false
    let frame_gids: number[] = new Array(resolved_frames.length)

    for (let i = 0; i < resolved_frames.length; i++) {
      let g = resolved_frames[i].geom
      if (!g) {
        frame_gids[i] = -1
        continue
      }
      has_any_geom = true
      let gid = local_ref_map.get(g)
      if (gid === undefined) {
        let hash = crypto.createHash('md5').update(JSON.stringify(g)).digest('hex').slice(0, 12)
        gid = global_geom_hash_map.get(hash)
        if (gid === undefined) {
          gid = geom_count++
          global_geom_hash_map.set(hash, gid)
          pending_geoms.push(g)
          flushGeomBatch(false)
        }
        let bb = computeGeometryBBox(g)
        if (bb[0] < ent_min_x) ent_min_x = bb[0]
        if (bb[1] < ent_min_y) ent_min_y = bb[1]
        if (bb[2] > ent_max_x) ent_max_x = bb[2]
        if (bb[3] > ent_max_y) ent_max_y = bb[3]
        local_ref_map.set(g, gid)
      }
      frame_gids[i] = gid
    }

    if (!has_any_geom || ent_min_x > ent_max_x)
      continue

    let raw_id = `${opts.id_prefix}${ent_id}`
    let start_ts = resolved_frames[0].ts
    let last_f = resolved_frames[resolved_frames.length - 1]
    let end_ts = last_f.geom === null ? last_f.ts : 999999999999
    let end_y = end_ts < 999999999990 ? UfDate.convertTimestampToDate(end_ts).year : 2026
    let start_y = UfDate.convertTimestampToDate(start_ts).year

    ent_id_str_list.push(internStr(raw_id))
    ent_start_list.push(start_ts)
    ent_end_list.push(end_ts)
    ent_bbox_list.push(ent_min_x, ent_min_y, ent_max_x, ent_max_y)
    ent_kf_start_list.push(kf_start_list.length)

    //Pack full keyframe history for instant <1 ms /api/atlas/entity hydration
    let keyframes_detail: any[] = []
    let keyframes_summary = getEntityKeyframesSummary(ent)
    for (let x = 0; x < ent.sorted_timestamps.length; x++) {
      let k_ts = ent.sorted_timestamps[x]
      let raw_kf = ent.keyframes.get(k_ts)
      let date_obj = UfDate.convertTimestampToDate(k_ts)
      let summary_item = keyframes_summary[x]
      keyframes_detail.push({
        date: UfDate.formatDate(date_obj),
        day: date_obj.day,
        hasGeometry: Boolean(raw_kf && raw_kf[0] && raw_kf[0] !== null && raw_kf[0] !== 'undefined'),
        label: summary_item?.label || (x === 0 ? 'Recorded keyframe' : 'Boundary updated'),
        month: date_obj.month,
        properties: raw_kf?.[2] || {},
        symbol: raw_kf?.[1] || {},
        timestamp: k_ts,
        year: date_obj.year,
      })
    }
    let detail_json = JSON.stringify({
      class_name: ent.class_name,
      description: ent.description || ent.metadata?.description || (ent as any).descriptions,
      id: ent.id,
      keyframes: keyframes_detail,
      keyframes_summary,
      metadata: ent.metadata,
      name: ent.name,
      source: 'naissance',
      totalKeyframes: keyframes_detail.length,
    })
    detail_bufs.push(Buffer.from(detail_json, 'utf8'))

    for (let i = 0; i < resolved_frames.length; i++) {
      let rf = resolved_frames[i]
      let k_end = (i + 1 < resolved_frames.length) ? resolved_frames[i + 1].ts : end_ts
      let props = rf.props
      let sym = rf.symbol
      let raw_name = props.name || ent.name || `Entity ${ent_id}`
      let entity_name = typeof raw_name === 'string' ? raw_name.replace(/\n+/g, ' ') : `Entity ${ent_id}`
      let explicit_sid = props.state_id !== undefined && props.state_id !== null && Number.isFinite(Number(props.state_id))
        ? Number(props.state_id)
        : (opts.is_defacto && Number.isFinite(Number(ent_id)) ? Number(ent_id) : -1)
      let fallback_fill = explicit_sid >= 0 ? opts.state_fill_by_id.get(explicit_sid) : undefined
      let fill_hex = sym.polygonFill ||
        props.polygonFill ||
        sym.fillColor ||
        props.fillColor ||
        props.fill_color ||
        props.color ||
        (opts.is_defacto ? fallback_fill : undefined)

      let lean_sym = { ...sym }
      if (fill_hex && !lean_sym.polygonFill)
        lean_sym.polygonFill = fill_hex

      let lean_props: Record<string, any> = {
        adm0_a3: entity_name,
        adm_level: 0,
        area: props.area,
        atlas_id: props.atlas_id,
        color: fill_hex,
        control_type: props.control_type,
        cow: props.cow || props.cow_code,
        cow_code: props.cow_code || props.cow,
        cow_id: props.cow_id || props.cow || props.cow_code,
        dejure: opts.is_dejure,
        endYear: end_y,
        fillColor: fill_hex,
        fill_color: fill_hex,
        flags: props.flags,
        gwcode: props.gwcode,
        id: ent_id,
        is_subadmin: false,
        iso_a3: entity_name,
        label: props.label,
        link: props.link,
        name: entity_name,
        name_long: entity_name,
        parent: props.parent,
        polygonFill: fill_hex,
        seshat_id: props.seshat_id || props.seshatId || props.seshat,
        startYear: start_y,
        state_id: explicit_sid >= 0 ? explicit_sid : undefined,
        symbol: lean_sym,
      }
      let lean_meta_json = JSON.stringify({ properties: lean_props, raw_id })

      kf_start_list.push(rf.ts)
      kf_end_list.push(k_end)
      kf_geom_idx_list.push(frame_gids[i])
      kf_name_str_list.push(internStr(entity_name))
      kf_endo_str_list.push(internStr(String(props.endonym || '')))
      kf_src_str_list.push(internStr(props.source !== undefined && props.source !== null ? String(props.source) : ''))
      kf_state_id_list.push(explicit_sid)
      kf_fill_rgba_list.push(packHexColorUint32(fill_hex))
      kf_sym_str_list.push(internStr(lean_meta_json))
    }

    entity_count++
    if (batch_promises.length >= opts.compile_concurrency * 2) {
      await Promise.all(batch_promises)
      batch_promises = []
    }
  }

  flushGeomBatch(true)
  await Promise.all(batch_promises)
  batch_promises = []
  clearNaissanceCache(opts.file_path)

  ent_kf_start_list.push(kf_start_list.length)

  let grid_deg = 10
  let grid_w = Math.ceil(360 / grid_deg)
  let grid_h = Math.ceil(180 / grid_deg)
  let cell_buckets: number[][] = Array.from({ length: grid_w * grid_h }, () => [])
  let large_ent_ids_arr: number[] = []

  for (let i = 0; i < entity_count; i++) {
    let k0 = ent_kf_start_list[i]
    let k1 = ent_kf_start_list[i + 1]
    let min_x = 180
    let min_y = 90
    let max_x = -180
    let max_y = -90
    for (let k = k0; k < k1; k++) {
      let gid = kf_geom_idx_list[k]
      if (gid < 0) continue
      let bb = l3_packs[gid].bbox
      if (bb[0] < min_x) min_x = bb[0]
      if (bb[1] < min_y) min_y = bb[1]
      if (bb[2] > max_x) max_x = bb[2]
      if (bb[3] > max_y) max_y = bb[3]
    }
    if (min_x <= max_x && min_y <= max_y) {
      ent_bbox_list[i * 4 + 0] = min_x
      ent_bbox_list[i * 4 + 1] = min_y
      ent_bbox_list[i * 4 + 2] = max_x
      ent_bbox_list[i * 4 + 3] = max_y
    } else {
      min_x = ent_bbox_list[i * 4 + 0]
      min_y = ent_bbox_list[i * 4 + 1]
      max_x = ent_bbox_list[i * 4 + 2]
      max_y = ent_bbox_list[i * 4 + 3]
    }
    let cx0 = Math.max(0, Math.min(grid_w - 1, Math.floor((min_x + 180) / grid_deg)))
    let cx1 = Math.max(0, Math.min(grid_w - 1, Math.floor((max_x + 180) / grid_deg)))
    let cy0 = Math.max(0, Math.min(grid_h - 1, Math.floor((min_y + 90) / grid_deg)))
    let cy1 = Math.max(0, Math.min(grid_h - 1, Math.floor((max_y + 90) / grid_deg)))
    let span_cells = (cx1 - cx0 + 1) * (cy1 - cy0 + 1)
    if (span_cells > 24 || (cx1 - cx0) > Math.floor(grid_w * 0.45)) {
      large_ent_ids_arr.push(i)
    } else {
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++)
          cell_buckets[cy * grid_w + cx].push(i)
      }
    }
  }

  let total_cell_refs = 0
  for (let c = 0; c < cell_buckets.length; c++)
    total_cell_refs += cell_buckets[c].length
  let cell_offsets = new Uint32Array(cell_buckets.length + 1)
  let cell_ent_ids = new Uint32Array(total_cell_refs)
  let coff = 0
  for (let c = 0; c < cell_buckets.length; c++) {
    cell_offsets[c] = coff
    let b = cell_buckets[c]
    for (let j = 0; j < b.length; j++)
      cell_ent_ids[coff++] = b[j]
  }
  cell_offsets[cell_buckets.length] = coff

  let meta_size = writeMetaArchive(path.join(level_dir, 'meta.dvsb'), {
    adm_num: 0,
    cell_ent_ids,
    cell_offsets,
    ent_bbox_list,
    ent_end_list,
    ent_id_str_list,
    ent_kf_start_list,
    ent_start_list,
    entity_count,
    geom_count,
    grid_deg,
    grid_h,
    grid_w,
    kf_end_list,
    kf_endo_str_list,
    kf_fill_rgba_list,
    kf_geom_idx_list,
    kf_name_str_list,
    kf_src_str_list,
    kf_start_list,
    kf_state_id_list,
    kf_sym_str_list,
    large_ent_ids_arr,
    str_chunks,
    str_offsets,
    total_str_bytes,
  })

  let detail_size = writeEntityDetailsArchive(path.join(level_dir, 'entity_details.dvsb'), detail_bufs)
  let b0 = writeGeomLodArchive(path.join(level_dir, 'geom_lod0.dvsb'), 0, l0_packs)
  l0_packs = []
  let b1 = writeGeomLodArchive(path.join(level_dir, 'geom_lod1.dvsb'), 1, l1_packs)
  l1_packs = []
  let b2 = writeGeomLodArchive(path.join(level_dir, 'geom_lod2.dvsb'), 2, l2_packs)
  l2_packs = []
  let b3 = writeGeomLodArchive(path.join(level_dir, 'geom_lod3.dvsb'), 3, l3_packs)
  l3_packs = []

  let tot_mb = (meta_size + detail_size + b0 + b1 + b2 + b3) / 1048576
  console.log(
    `[CompileAtlas] Level ${opts.level_name}: ${entity_count} entities, ${geom_count} geoms -> ${tot_mb.toFixed(2)} MB (meta=${(meta_size / 1048576).toFixed(1)}, details=${(detail_size / 1048576).toFixed(1)}, lod0=${(b0 / 1048576).toFixed(1)}, lod1=${(b1 / 1048576).toFixed(1)}, lod2=${(b2 / 1048576).toFixed(1)}, lod3=${(b3 / 1048576).toFixed(1)}) in ${((performance.now() - t_lvl) / 1000).toFixed(2)}s.`
  )
  return mtime
}
