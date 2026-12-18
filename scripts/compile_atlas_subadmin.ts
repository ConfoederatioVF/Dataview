import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { performance } from 'perf_hooks'
import readline from 'readline'
import { Worker } from 'worker_threads'
import { getOptimisationConfig } from '../common/optimisation/optimisation.ts'
import { packHexColorUint32 } from '../core/server/atlas_subadmin_store.ts'
import { computeGeometryBBox } from '../core/server/atlas_geometry_utils.ts'
import { FilepathDefines } from '../core/server/filepath_defines.ts'
import { compileAdm0LevelV3 } from './compile_atlas_adm0_v3.ts'
import type { WorkerFlatLod } from './subadmin_geom_worker.ts'
import { commitTempArchiveFile, createSubadminManifestTracker, writeGeomLodArchive, writeMetaArchive } from './subadmin_archive_writer.ts'

let GRID_DEG_BY_LEVEL: Record<'adm1' | 'adm2' | 'adm3', number> = {
  adm1: 10,
  adm2: 5,
  adm3: 2,
}

let DEFAULT_LOD_TOLERANCES: [number, number, number, number] = [0.14, 0.045, 0.008, 0.0008]
let DEFAULT_LOD_SKERRIES: [number, number, number, number] = [0.15, 0.04, 0.008, 0.001]

let MACROREGION_PRIORITY = [
  'handbook', 'castle', 'saray', 'indus', 'mandala', 'jade', 'preta',
  'nicethi', 'magnetic', 'jaguar', 'quipu', 'polaris', 'centaur', 'austral',
]

interface CompactSeamMeta {
  bbox: [number, number, number, number]
  end_ts: number
  id: string
  macro: string
  norm_name: string
  raw_id: string
  start_ts: number
  state_id: number | null
}

/**
 * Normalises a unit name for cross-macroregion matching.
 */
function normaliseUnitName (arg0_name: string): string {
  return String(arg0_name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '')
}

/**
 * Computes Intersection-over-Union of two [minX, minY, maxX, maxY] bounding boxes.
 */
function bboxIoU (
  arg0_a: [number, number, number, number],
  arg1_b: [number, number, number, number]
): number {
  let ix0 = Math.max(arg0_a[0], arg1_b[0])
  let iy0 = Math.max(arg0_a[1], arg1_b[1])
  let ix1 = Math.min(arg0_a[2], arg1_b[2])
  let iy1 = Math.min(arg0_a[3], arg1_b[3])
  if (ix1 <= ix0 || iy1 <= iy0)
    return 0
  let inter = (ix1 - ix0) * (iy1 - iy0)
  let area_a = Math.max(1e-9, (arg0_a[2] - arg0_a[0]) * (arg0_a[3] - arg0_a[1]))
  let area_b = Math.max(1e-9, (arg1_b[2] - arg1_b[0]) * (arg1_b[3] - arg1_b[1]))
  return inter / (area_a + area_b - inter)
}

/**
 * Checks whether two bounding boxes intersect or lie within a small seam tolerance.
 */
function bboxAdjacentOrOverlap (
  arg0_a: [number, number, number, number],
  arg1_b: [number, number, number, number],
  arg2_pad: number = 0.02
): boolean {
  let span_a = arg0_a[2] - arg0_a[0]
  let span_b = arg1_b[2] - arg1_b[0]
  if (span_a > 300 || span_b > 300)
    return !(arg0_a[3] + arg2_pad < arg1_b[1] || arg1_b[3] + arg2_pad < arg0_a[1])
  return !(
    arg0_a[2] + arg2_pad < arg1_b[0] ||
    arg1_b[2] + arg2_pad < arg0_a[0] ||
    arg0_a[3] + arg2_pad < arg1_b[1] ||
    arg1_b[3] + arg2_pad < arg0_a[1]
  )
}

/**
 * Decodes Naissance keyframe history deltas into concrete geometry-resolved keyframe intervals.
 */
function decodeEntityHistory (arg0_ent: any): {
  end_ts: number
  keyframes: Array<{ geom: any | null; props: Record<string, any>; symbol: any; ts: number }>
  start_ts: number
} {
  let hist = arg0_ent.history || {}
  let ts_keys = Object.keys(hist).map(Number).filter(Number.isFinite).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  let prev_geom: any = null
  let prev_props: Record<string, any> = {}
  let prev_sym: any = {}
  let frames: Array<{ geom: any | null; props: Record<string, any>; symbol: any; ts: number }> = []

  for (let i = 0; i < ts_keys.length; i++) {
    let ts = ts_keys[i]
    let entry = hist[String(ts)]
    if (!Array.isArray(entry))
      continue

    let raw_g = entry[0]
    let raw_s = entry[1]
    let raw_p = entry[2]

    let geom: any = prev_geom
    if (raw_g === null)
      geom = null
    else if (raw_g !== undefined && raw_g !== 'undefined')
      geom = raw_g

    let sym = prev_sym
    if (raw_s !== undefined && raw_s !== 'undefined' && typeof raw_s === 'object' && raw_s !== null)
      sym = { ...prev_sym, ...raw_s }

    let props = { ...prev_props }
    if (raw_p && raw_p !== 'undefined' && typeof raw_p === 'object') {
      let p_keys = Object.keys(raw_p)
      for (let k = 0; k < p_keys.length; k++) {
        let pk = p_keys[k]
        if (raw_p[pk] !== undefined && raw_p[pk] !== 'undefined')
          props[pk] = raw_p[pk]
      }
    }

    prev_geom = geom
    prev_sym = sym
    prev_props = props
    frames.push({ geom, props, symbol: sym, ts })
  }

  let start_ts = frames.length > 0 ? frames[0].ts : 0
  let last_frame = frames.length > 0 ? frames[frames.length - 1] : null
  let end_ts = (last_frame && last_frame.geom === null) ? last_frame.ts : 999999999999

  return { end_ts, keyframes: frames, start_ts }
}

/**
 * Merges two valid Polygon/MultiPolygon geometries into a unified MultiPolygon coordinate array.
 */
function mergeMultiPolygons (arg0_a: any, arg1_b: any): any {
  if (!arg0_a) return arg1_b
  if (!arg1_b) return arg0_a
  let toMulti = function (arg0_g: any): any[] {
    if (arg0_g.type === 'Polygon')
      return [arg0_g.coordinates]
    if (arg0_g.type === 'MultiPolygon')
      return arg0_g.coordinates
    return []
  }
  return {
    coordinates: [...toMulti(arg0_a), ...toMulti(arg1_b)],
    type: 'MultiPolygon',
  }
}

/**
 * Streams entities from one `.naissance` file, invoking callback per valid entity line.
 */
async function streamNaissanceEntities (
  arg0_file: string,
  arg1_on_entity: (arg0_raw_id: string, arg1_ent: any) => void
): Promise<number> {
  let rl = readline.createInterface({
    crlfDelay: Infinity,
    input: fs.createReadStream(arg0_file, 'utf8'),
  })

  let count = 0
  for await (let line of rl) {
    let trimmed = line.trim()
    if (!trimmed.startsWith('"') || trimmed.startsWith('"map_settings"'))
      continue
    let m = trimmed.match(/^"([^"]+)":(\{.+\}),?$/)
    if (!m)
      continue
    try {
      let ent = JSON.parse(m[2])
      arg1_on_entity(m[1], ent)
      count++
    } catch {
      //Skip malformed line
    }
  }
  return count
}

/**
 * Lightweight worker pool for parallel geometry sanitisation, RDP simplification, and Float32 flattening.
 */
class GeomWorkerPool {
  private idle: Worker[] = []
  private next_job_id = 1
  private pending = new Map<number, { reject: (arg0_e: any) => void; resolve: (arg0_r: any[]) => void; worker: Worker }>()
  private queue: Array<() => void> = []
  private workers: Worker[] = []

  constructor (arg0_size: number) {
    let worker_url = new URL('./subadmin_geom_worker.ts', import.meta.url)
    for (let i = 0; i < arg0_size; i++) {
      let w = new Worker(worker_url)
      w.on('message', (arg0_msg: { job_id: number; results: any[] }) => {
        let entry = this.pending.get(arg0_msg.job_id)
        if (!entry)
          return
        this.pending.delete(arg0_msg.job_id)
        this.idle.push(entry.worker)
        let next_fn = this.queue.shift()
        if (next_fn) next_fn()
        entry.resolve(arg0_msg.results)
      })
      w.on('error', (arg0_err) => {
        console.error('[CompileAtlas] Worker error:', arg0_err)
      })
      this.workers.push(w)
      this.idle.push(w)
    }
  }

  runBatch (
    arg0_geoms: any[],
    arg1_skerry_lods: [number, number, number, number],
    arg2_tol_lods: [number, number, number, number],
    arg3_pretriangulate: boolean = false,
    arg4_globe_subdivision_deg: number = 10
  ): Promise<Array<{
    bbox: [number, number, number, number]
    l0: WorkerFlatLod
    l1: WorkerFlatLod
    l2: WorkerFlatLod
    l3: WorkerFlatLod
  }>> {
    return new Promise((arg0_resolve, arg1_reject) => {
      let dispatch = () => {
        let w = this.idle.pop()!
        let job_id = this.next_job_id++
        this.pending.set(job_id, { reject: arg1_reject, resolve: arg0_resolve, worker: w })
        w.postMessage({
          geoms: arg0_geoms,
          globe_subdivision_deg: arg4_globe_subdivision_deg,
          job_id,
          pretriangulate: arg3_pretriangulate,
          skerry_lods: arg1_skerry_lods,
          tol_lods: arg2_tol_lods,
        })
      }
      if (this.idle.length > 0)
        dispatch()
      else
        this.queue.push(dispatch)
    })
  }

  async close (): Promise<void> {
    await Promise.all(this.workers.map((arg0_w) => arg0_w.terminate()))
    this.workers = []
    this.idle = []
  }
}

/**
 * Compiles ADM0 (de facto & de jure), ADM1, ADM2, and 14x ADM3 Naissance files into
 * `data/atlas/cache/subadmin_v3/` DVSB v3 4-LOD archives with pre-triangulated ADM0 fills,
 * entity details indexes, cross-macroregion ADM3 spatial joins, and merged MLA-9 citations.
 */
async function compileAtlasSubadmin (): Promise<void> {
  let t0 = performance.now()
  let sources_only = process.argv.includes('--sources-only')
  let prune_legacy = process.argv.includes('--prune-legacy-json')
  let levels_arg = process.argv.find((arg0_a) => arg0_a.startsWith('--levels='))
  let requested_levels = levels_arg
    ? new Set(levels_arg.replace('--levels=', '').split(',').map((arg0_s) => arg0_s.trim().toLowerCase()).filter(Boolean))
    : new Set(['adm0_defacto', 'adm0_dejure', 'adm1', 'adm2', 'adm3'])

  let opt_full = getOptimisationConfig().config
  let opt_cfg = opt_full.atlas_subadmin_scaling
  if (opt_full.resource_limits?.compiler_below_normal_priority !== false || process.argv.includes('--below-normal')) {
    try {
      os.setPriority(process.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
    } catch {}
  }

  let conc_arg = process.argv.find((arg0_a) => arg0_a.startsWith('--concurrency='))
  let parsed_conc = conc_arg ? parseInt(conc_arg.replace('--concurrency=', ''), 10) : NaN
  let compile_concurrency = Number.isFinite(parsed_conc) && parsed_conc >= 1
    ? parsed_conc
    : Math.max(1, opt_cfg?.compile_concurrency ?? 8)
  let globe_subdivision_deg = opt_cfg?.globe_subdivision_deg ?? 10
  let tol_lods: [number, number, number, number] = (Array.isArray(opt_cfg?.lod_simplify_deg) && opt_cfg.lod_simplify_deg.length >= 4)
    ? [opt_cfg.lod_simplify_deg[0], opt_cfg.lod_simplify_deg[1], opt_cfg.lod_simplify_deg[2], opt_cfg.lod_simplify_deg[3]]
    : DEFAULT_LOD_TOLERANCES
  let skerry_lods: [number, number, number, number] = (Array.isArray(opt_cfg?.lod_skerry_deg) && opt_cfg.lod_skerry_deg.length >= 4)
    ? [opt_cfg.lod_skerry_deg[0], opt_cfg.lod_skerry_deg[1], opt_cfg.lod_skerry_deg[2], opt_cfg.lod_skerry_deg[3]]
    : DEFAULT_LOD_SKERRIES

  let defines = FilepathDefines.get()
  let atlas_dir = defines.root_folders.l_atlas
  let v3_root = path.join(atlas_dir, 'cache', 'subadmin_v3')
  let legacy_root = path.join(atlas_dir, 'cache', 'subadmin')
  let diag_path = path.resolve(FilepathDefines.getProjectRoot(), 'tests/diagnostics/atlas_adm3_spatial_join_report.json')
  let manifest_fp = path.join(v3_root, 'manifest.json')

  if (!fs.existsSync(v3_root))
    fs.mkdirSync(v3_root, { recursive: true })
  if (!fs.existsSync(path.dirname(diag_path)))
    fs.mkdirSync(path.dirname(diag_path), { recursive: true })

  let man = createSubadminManifestTracker(manifest_fp)

  //1. Merge all *_subadmin_sources.json globally
  let source_files = fs.readdirSync(atlas_dir).filter((arg0_f) => arg0_f.endsWith('_subadmin_sources.json')).sort()
  let merged_sources: Record<string, string> = {}
  let source_conflicts: any[] = []
  let seen_source_hashes = new Set<string>()
  man.pruneKeys((arg0_k) => arg0_k.endsWith('_subadmin_sources.json'))

  for (let i = 0; i < source_files.length; i++) {
    let fp = path.join(atlas_dir, source_files[i])
    man.recordFileSig(fp)
    let obj = JSON.parse(fs.readFileSync(fp, 'utf8'))
    if (obj.global_source_hash)
      seen_source_hashes.add(String(obj.global_source_hash))
    let entries = Object.entries(obj.sources || {}) as [string, string][]
    for (let k = 0; k < entries.length; k++) {
      let [sid, label] = entries[k]
      if (merged_sources[sid] && merged_sources[sid] !== label)
        source_conflicts.push({ a: merged_sources[sid], b: label, file: source_files[i], id: sid })
      else
        merged_sources[sid] = label
    }
  }
  if (seen_source_hashes.size > 1)
    console.warn(`[CompileAtlas] WARNING: Mixed global_source_hash across *_subadmin_sources.json: ${Array.from(seen_source_hashes).join(', ')}`)
  if (source_conflicts.length > 0)
    console.warn(`[CompileAtlas] WARNING: ${source_conflicts.length} source ID citation conflict(s) detected across *_subadmin_sources.json!`)
  let sources_payload = JSON.stringify({
    citation_format: 'MLA-9-Markdown',
    conflict_count: source_conflicts.length,
    global_source_hash: seen_source_hashes.size === 1 ? Array.from(seen_source_hashes)[0] : undefined,
    schema_version: '2.0',
    sources: merged_sources,
    total_sources: Object.keys(merged_sources).length,
  }, null, 2)
  let v3_sources_fp = path.join(v3_root, 'subadmin_sources.json')
  let tmp_v3_sources = `${v3_sources_fp}.tmp.${process.pid}`
  fs.writeFileSync(tmp_v3_sources, sources_payload)
  commitTempArchiveFile(tmp_v3_sources, v3_sources_fp)
  if (fs.existsSync(legacy_root))
    fs.writeFileSync(path.join(legacy_root, 'subadmin_sources.json'), sources_payload)
  console.log(`[CompileAtlas] Merged ${Object.keys(merged_sources).length} subadmin source citations (${source_conflicts.length} conflicts).`)

  if (sources_only) {
    man.writeAtomic({
      compiled_at_gmt0: new Date().toISOString(),
      file_sigs: man.file_sigs,
      format: 'DVSB-v3',
      globe_subdivision_deg: man.prev_manifest?.globe_subdivision_deg ?? globe_subdivision_deg,
      levels: man.levels,
      mtimes: man.mtimes,
      skerry_lods: man.prev_manifest?.skerry_lods ?? skerry_lods,
      states_sig: man.states_sig,
      tol_lods: man.prev_manifest?.tol_lods ?? tol_lods,
      version: 3,
    })
    console.log(`[CompileAtlas] Updated subadmin_sources.json (--sources-only) in ${((performance.now() - t0) / 1000).toFixed(2)}s.`)
    return
  }

  //2. ADM3 spatial join state (run immediately before ADM3 so ADM1/ADM2 become live within seconds)
  let adm3_files = fs.readdirSync(atlas_dir).filter((arg0_f) => /^atlas_adm3_.+\.naissance$/.test(arg0_f)).sort()
  let join_target_by_id = new Map<string, { joined_id: string; is_primary: boolean }>()
  let skip_duplicate_ids = new Set<string>()

  let runAdm3SpatialJoinScan = async function (): Promise<void> {
    let seam_metas: CompactSeamMeta[] = []
    let by_norm_name = new Map<string, CompactSeamMeta[]>()
    let state_sets_by_id = new Map<string, Set<number>>()
    let adm3_id_count = 0
    let joined_groups_report: any[] = []
    let dedup_report: any[] = []

    man.pruneKeys((arg0_k) => /^atlas_adm3_.+\.naissance$/.test(arg0_k))
    for (let i = 0; i < adm3_files.length; i++) {
      let fn = adm3_files[i]
      let slug = fn.replace(/^atlas_adm3_/, '').replace(/\.naissance$/, '')
      let fp = path.join(atlas_dir, fn)
      man.recordFileSig(fp)

      await streamNaissanceEntities(fp, (arg0_raw_id, arg1_ent) => {
        let hist = decodeEntityHistory(arg1_ent)
        let first_valid = hist.keyframes.find((arg0_k) => arg0_k.geom !== null)
        if (!first_valid)
          return
        let bbox = computeGeometryBBox(first_valid.geom)
        let st_ids = new Set<number>()
        for (let k = 0; k < hist.keyframes.length; k++) {
          let s = hist.keyframes[k].props?.state_id
          if (s !== undefined && s !== null && Number.isFinite(Number(s)))
            st_ids.add(Number(s))
        }
        let st_id = (first_valid.props.state_id !== undefined && first_valid.props.state_id !== null)
          ? Number(first_valid.props.state_id)
          : null
        let unit_name = first_valid.props.name || first_valid.props.endonym || ''
        let n_name = normaliseUnitName(unit_name)
        let cid = `adm3_${slug}_${arg0_raw_id}`
        let meta: CompactSeamMeta = {
          bbox,
          end_ts: hist.end_ts,
          id: cid,
          macro: slug,
          norm_name: n_name,
          raw_id: arg0_raw_id,
          start_ts: hist.start_ts,
          state_id: st_id,
        }
        seam_metas.push(meta)
        state_sets_by_id.set(cid, st_ids)
        adm3_id_count++

        if (n_name) {
          let arr = by_norm_name.get(n_name)
          if (!arr) {
            arr = []
            by_norm_name.set(n_name, arr)
          }
          arr.push(meta)
        }
      })
    }

    by_norm_name.forEach((arg0_group) => {
      let macros = new Set(arg0_group.map((arg0_m) => arg0_m.macro))
      if (macros.size < 2)
        return
      let visited = new Uint8Array(arg0_group.length)
      for (let i = 0; i < arg0_group.length; i++) {
        if (visited[i]) continue
        let cluster = [arg0_group[i]]
        visited[i] = 1
        let sa = state_sets_by_id.get(arg0_group[i].id) || new Set<number>()
        for (let j = i + 1; j < arg0_group.length; j++) {
          if (visited[j]) continue
          let a = arg0_group[i]
          let b = arg0_group[j]
          if (a.macro === b.macro) continue
          if (Math.min(a.end_ts, b.end_ts) <= Math.max(a.start_ts, b.start_ts)) continue
          let sb = state_sets_by_id.get(b.id) || new Set<number>()
          let shares_state = (sa.size === 0 || sb.size === 0)
          if (!shares_state)
            sa.forEach((arg0_sid) => { if (sb.has(arg0_sid)) shares_state = true })
          if (shares_state && bboxAdjacentOrOverlap(a.bbox, b.bbox, 0.05)) {
            visited[j] = 1
            cluster.push(b)
          }
        }
        let cluster_macros = new Set(cluster.map((arg0_c) => arg0_c.macro))
        if (cluster_macros.size >= 2) {
          let hash = crypto.createHash('md5').update(cluster.map((arg0_c) => arg0_c.id).sort().join('|')).digest('hex').slice(0, 10)
          let joined_id = `adm3_joined_${hash}`
          cluster.sort((arg0_x, arg1_y) => MACROREGION_PRIORITY.indexOf(arg0_x.macro) - MACROREGION_PRIORITY.indexOf(arg1_y.macro))
          for (let c = 0; c < cluster.length; c++)
            join_target_by_id.set(cluster[c].id, { is_primary: c === 0, joined_id })
          joined_groups_report.push({
            joined_id,
            macroregions: Array.from(cluster_macros),
            members: cluster.map((arg0_c) => arg0_c.id),
            norm_name: cluster[0].norm_name,
            state_id: cluster[0].state_id,
          })
        }
      }
    })

    let deg_grid = new Map<string, CompactSeamMeta[]>()
    for (let i = 0; i < seam_metas.length; i++) {
      let m = seam_metas[i]
      if (join_target_by_id.has(m.id)) continue
      if ((m.bbox[2] - m.bbox[0]) > 15 || (m.bbox[3] - m.bbox[1]) > 15) continue
      let gx0 = Math.floor(m.bbox[0])
      let gx1 = Math.floor(m.bbox[2])
      let gy0 = Math.floor(m.bbox[1])
      let gy1 = Math.floor(m.bbox[3])
      for (let gy = gy0; gy <= gy1; gy++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          let k = `${gx}_${gy}`
          let arr = deg_grid.get(k)
          if (!arr) { arr = []; deg_grid.set(k, arr) }
          arr.push(m)
        }
      }
    }

    let checked_pairs = new Set<string>()
    deg_grid.forEach((arg0_cell) => {
      if (arg0_cell.length < 2) return
      for (let i = 0; i < arg0_cell.length; i++) {
        let a = arg0_cell[i]
        if (skip_duplicate_ids.has(a.id)) continue
        for (let j = i + 1; j < arg0_cell.length; j++) {
          let b = arg0_cell[j]
          if (a.macro === b.macro || skip_duplicate_ids.has(b.id)) continue
          let pk = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`
          if (checked_pairs.has(pk)) continue
          checked_pairs.add(pk)
          if (Math.min(a.end_ts, b.end_ts) <= Math.max(a.start_ts, b.start_ts)) continue
          let iou = bboxIoU(a.bbox, b.bbox)
          if (iou >= 0.5) {
            let pa = MACROREGION_PRIORITY.indexOf(a.macro)
            let pb = MACROREGION_PRIORITY.indexOf(b.macro)
            let loser = (pa <= pb) ? b : a
            let winner = (pa <= pb) ? a : b
            skip_duplicate_ids.add(loser.id)
            dedup_report.push({ iou: Number(iou.toFixed(3)), kept: winner.id, skipped: loser.id })
          }
        }
      }
    })

    fs.writeFileSync(diag_path, JSON.stringify({
      adm3_total_scanned: adm3_id_count,
      dedup_overlap_count: dedup_report.length,
      dedup_samples: dedup_report.slice(0, 100),
      generated_at_gmt0: new Date().toISOString(),
      joined_cross_macroregion_groups: joined_groups_report.length,
      joined_groups: joined_groups_report.slice(0, 200),
      source_conflicts: source_conflicts.length,
      total_sources_resolved: Object.keys(merged_sources).length,
    }, null, 2))
    console.log(`[CompileAtlas] ADM3 Spatial Join: ${joined_groups_report.length} seam joins, ${dedup_report.length} overlap dedups across ${adm3_id_count} entities.`)
  }

  let pool = new GeomWorkerPool(compile_concurrency)

  //3. Compile each level into DVM2 + DVG3 4-LOD binaries
  let compileLevelV3 = async function (
    arg0_level: 'adm1' | 'adm2' | 'adm3',
    arg1_files: Array<{ file: string; prefix: string }>
  ) {
    let t_lvl = performance.now()
    let adm_num = arg0_level === 'adm1' ? 1 : (arg0_level === 'adm2' ? 2 : 3)
    let level_dir = path.join(v3_root, arg0_level)
    if (!fs.existsSync(level_dir))
      fs.mkdirSync(level_dir, { recursive: true })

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
      if (batch_len === 0 || (!arg0_force && batch_len < 256))
        return
      let geoms_copy = pending_geoms
      let base_gid = pending_base_gid
      pending_geoms = []
      pending_base_gid = geom_count

      let p = pool.runBatch(geoms_copy, skerry_lods, tol_lods, false, globe_subdivision_deg).then((arg0_res) => {
        for (let i = 0; i < arg0_res.length; i++) {
          l0_packs[base_gid + i] = arg0_res[i].l0
          l1_packs[base_gid + i] = arg0_res[i].l1
          l2_packs[base_gid + i] = arg0_res[i].l2
          l3_packs[base_gid + i] = arg0_res[i].l3
        }
      })
      batch_promises.push(p)
    }

    let joined_accum = new Map<string, any>()
    let entity_count = 0

    let pushCompiledEntity = function (arg0_id: string, arg1_frames: any[], arg2_start: number, arg3_end: number) {
      let local_ref_map = new Map<any, number>()
      let local_hash_map = new Map<string, number>()
      let ent_min_x = 180
      let ent_min_y = 90
      let ent_max_x = -180
      let ent_max_y = -90
      let has_any_geom = false

      let frame_gids: number[] = new Array(arg1_frames.length)
      for (let i = 0; i < arg1_frames.length; i++) {
        let kf = arg1_frames[i]
        if (!kf.geom) {
          frame_gids[i] = -1
          continue
        }
        has_any_geom = true
        let gid = local_ref_map.get(kf.geom)
        if (gid === undefined) {
          let g_hash = crypto.createHash('md5').update(JSON.stringify(kf.geom)).digest('hex').slice(0, 12)
          gid = local_hash_map.get(g_hash)
          if (gid === undefined) {
            gid = geom_count++
            local_hash_map.set(g_hash, gid)
            let bb = computeGeometryBBox(kf.geom)
            if (bb[0] < ent_min_x) ent_min_x = bb[0]
            if (bb[1] < ent_min_y) ent_min_y = bb[1]
            if (bb[2] > ent_max_x) ent_max_x = bb[2]
            if (bb[3] > ent_max_y) ent_max_y = bb[3]
            pending_geoms.push(kf.geom)
            flushGeomBatch(false)
          }
          local_ref_map.set(kf.geom, gid)
        }
        frame_gids[i] = gid
      }

      if (!has_any_geom || ent_min_x > ent_max_x)
        return

      ent_id_str_list.push(internStr(arg0_id))
      ent_start_list.push(arg2_start)
      ent_end_list.push(arg3_end)
      ent_bbox_list.push(ent_min_x, ent_min_y, ent_max_x, ent_max_y)
      ent_kf_start_list.push(kf_start_list.length)

      for (let i = 0; i < arg1_frames.length; i++) {
        let kf = arg1_frames[i]
        let k_end = (i + 1 < arg1_frames.length) ? arg1_frames[i + 1].ts : arg3_end
        let props = kf.props || {}
        let sym = kf.symbol || {}
        let fill_hex = sym.polygonFill || props.polygonFill || sym.fillColor || props.fillColor || props.fill_color || props.color
        let st_id = (props.state_id !== undefined && props.state_id !== null && Number.isFinite(Number(props.state_id)))
          ? Number(props.state_id)
          : -1

        kf_start_list.push(kf.ts)
        kf_end_list.push(k_end)
        kf_geom_idx_list.push(frame_gids[i])
        kf_name_str_list.push(internStr(String(props.name || props.endonym || arg0_id)))
        kf_endo_str_list.push(internStr(String(props.endonym || '')))
        kf_src_str_list.push(internStr(props.source !== undefined && props.source !== null ? String(props.source) : ''))
        kf_state_id_list.push(st_id)
        kf_fill_rgba_list.push(packHexColorUint32(fill_hex))
        kf_sym_str_list.push(internStr(Object.keys(sym).length > 0 ? JSON.stringify(sym) : ''))
      }

      entity_count++
      if (entity_count % 25000 === 0)
        console.log(`[CompileAtlas] Level ${arg0_level}: queued ${entity_count} entities (${geom_count} unique geoms)...`)
    }

    for (let f = 0; f < arg1_files.length; f++) {
      let spec = arg1_files[f]
      if (!fs.existsSync(spec.file))
        continue
      man.recordFileSig(spec.file)

      await streamNaissanceEntities(spec.file, (arg0_raw_id, arg1_ent) => {
        let cid = `${spec.prefix}${arg0_raw_id}`
        if (skip_duplicate_ids.has(cid))
          return

        let hist = decodeEntityHistory(arg1_ent)
        if (hist.keyframes.length === 0)
          return

        let join_info = join_target_by_id.get(cid)
        if (join_info) {
          let existing = joined_accum.get(join_info.joined_id)
          if (!existing) {
            joined_accum.set(join_info.joined_id, {
              end_ts: hist.end_ts,
              frames: hist.keyframes,
              start_ts: hist.start_ts,
            })
          } else {
            for (let fk_idx = 0; fk_idx < existing.frames.length; fk_idx++) {
              let ef = existing.frames[fk_idx]
              if (!ef.geom) continue
              let matching_src = null
              for (let sk_idx = hist.keyframes.length - 1; sk_idx >= 0; sk_idx--) {
                if (hist.keyframes[sk_idx].ts <= ef.ts) {
                  matching_src = hist.keyframes[sk_idx]
                  break
                }
              }
              if (!matching_src)
                matching_src = hist.keyframes.find((arg0_k) => arg0_k.geom !== null) || null
              if (matching_src && matching_src.geom)
                ef.geom = mergeMultiPolygons(ef.geom, matching_src.geom)
              if (ef.props?.source || matching_src?.props?.source) {
                let sset = new Set([
                  ...String(ef.props?.source || '').split(';').filter(Boolean),
                  ...String(matching_src?.props?.source || '').split(';').filter(Boolean),
                ])
                ef.props.source = Array.from(sset).join(';')
              }
            }
            existing.start_ts = Math.min(existing.start_ts, hist.start_ts)
            existing.end_ts = Math.max(existing.end_ts, hist.end_ts)
          }
          return
        }

        pushCompiledEntity(cid, hist.keyframes, hist.start_ts, hist.end_ts)
      })

      //Drain worker promises periodically per macroregion file to bound RAM
      if (batch_promises.length >= compile_concurrency * 2) {
        await Promise.all(batch_promises)
        batch_promises = []
      }
    }

    joined_accum.forEach((arg0_val, arg1_jid) => {
      pushCompiledEntity(arg1_jid, arg0_val.frames, arg0_val.start_ts, arg0_val.end_ts)
    })
    joined_accum.clear()
    flushGeomBatch(true)
    await Promise.all(batch_promises)
    batch_promises = []

    ent_kf_start_list.push(kf_start_list.length)

    //Refine exact entity bboxes from simplified LOD2 geometry packs & build spatial grid CSR
    let grid_deg = GRID_DEG_BY_LEVEL[arg0_level]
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
      adm_num,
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

    //Write geom_lod0/1/2/3.dvsb
    let b0 = writeGeomLodArchive(path.join(level_dir, 'geom_lod0.dvsb'), 0, l0_packs)
    l0_packs = []
    let b1 = writeGeomLodArchive(path.join(level_dir, 'geom_lod1.dvsb'), 1, l1_packs)
    l1_packs = []
    let b2 = writeGeomLodArchive(path.join(level_dir, 'geom_lod2.dvsb'), 2, l2_packs)
    l2_packs = []
    let b3 = writeGeomLodArchive(path.join(level_dir, 'geom_lod3.dvsb'), 3, l3_packs)
    l3_packs = []

    let tot_mb = (meta_size + b0 + b1 + b2 + b3) / 1048576
    console.log(
      `[CompileAtlas] Level ${arg0_level}: ${entity_count} entities, ${geom_count} geoms, ${large_ent_ids_arr.length} large-overflow -> ${tot_mb.toFixed(2)} MB (meta=${(meta_size / 1048576).toFixed(1)}, lod0=${(b0 / 1048576).toFixed(1)}, lod1=${(b1 / 1048576).toFixed(1)}, lod2=${(b2 / 1048576).toFixed(1)}, lod3=${(b3 / 1048576).toFixed(1)}) in ${((performance.now() - t_lvl) / 1000).toFixed(2)}s.`
    )
  }

  let states_src_path = defines.filepaths.atlas_states
  let state_fill_by_id = new Map<number, string>()
  if (states_src_path && fs.existsSync(states_src_path)) {
    try {
      let states_stat = fs.statSync(states_src_path)
      let raw_states = JSON.parse(fs.readFileSync(states_src_path, 'utf-8'))
      let names_map: Record<string, string> = {}
      if (Array.isArray(raw_states)) {
        for (let i = 0; i < raw_states.length; i++) {
          let s = raw_states[i]
          if (s && s.state_id !== undefined && s.name)
            names_map[String(s.state_id)] = String(s.name)
          let fill_col = s?.fill_color || s?.polygonFill || s?.color
          if (s && s.state_id !== undefined && fill_col)
            state_fill_by_id.set(Number(s.state_id), String(fill_col))
        }
      }
      fs.writeFileSync(path.join(v3_root, 'state_names.json'), JSON.stringify({ mtime: states_stat.mtimeMs, names: names_map }))
    } catch (arg0_err) {
      console.warn('[CompileAtlas] Could not read/write states.json metadata:', arg0_err)
    }
  }

  try {
    if (states_src_path && fs.existsSync(states_src_path) && (requested_levels.has('adm0_defacto') || requested_levels.has('adm0_dejure'))) {
      try {
        let st_stat = fs.statSync(states_src_path)
        man.states_sig = { mtime_ms: st_stat.mtimeMs, size: st_stat.size }
      } catch {}
    }
    if (requested_levels.has('adm1')) {
      await compileLevelV3('adm1', [{ file: defines.filepaths.atlas_adm1, prefix: 'adm1_' }])
      man.recordFileSig(defines.filepaths.atlas_adm1)
      man.recordLevelMeta('adm1', globe_subdivision_deg, skerry_lods, tol_lods)
    }
    if (requested_levels.has('adm2')) {
      await compileLevelV3('adm2', [{ file: defines.filepaths.atlas_adm2, prefix: 'adm2_' }])
      man.recordFileSig(defines.filepaths.atlas_adm2)
      man.recordLevelMeta('adm2', globe_subdivision_deg, skerry_lods, tol_lods)
    }
    if (requested_levels.has('adm3')) {
      await runAdm3SpatialJoinScan()
      await compileLevelV3('adm3', adm3_files.map((arg0_f) => ({
        file: path.join(atlas_dir, arg0_f),
        prefix: `adm3_${arg0_f.replace(/^atlas_adm3_/, '').replace(/\.naissance$/, '')}_`,
      })))
      for (let i = 0; i < adm3_files.length; i++)
        man.recordFileSig(path.join(atlas_dir, adm3_files[i]))
      man.recordLevelMeta('adm3', globe_subdivision_deg, skerry_lods, tol_lods)
    }
    if (requested_levels.has('adm0_defacto')) {
      let mt = await compileAdm0LevelV3({
        compile_concurrency,
        file_path: defines.filepaths.atlas_defacto,
        globe_subdivision_deg,
        id_prefix: 'defacto_',
        is_defacto: true,
        is_dejure: false,
        level_name: 'adm0_defacto',
        out_root: v3_root,
        pool,
        skerry_lods,
        state_fill_by_id,
        tol_lods,
      })
      if (mt > 0) {
        man.recordFileSig(defines.filepaths.atlas_defacto)
        man.recordLevelMeta('adm0_defacto', globe_subdivision_deg, skerry_lods, tol_lods)
      }
    }
    if (requested_levels.has('adm0_dejure')) {
      let mt = await compileAdm0LevelV3({
        compile_concurrency,
        file_path: defines.filepaths.atlas_dejure,
        globe_subdivision_deg,
        id_prefix: 'naissance_',
        is_defacto: false,
        is_dejure: true,
        level_name: 'adm0_dejure',
        out_root: v3_root,
        pool,
        skerry_lods,
        state_fill_by_id,
        tol_lods,
      })
      if (mt > 0) {
        man.recordFileSig(defines.filepaths.atlas_dejure)
        man.recordLevelMeta('adm0_dejure', globe_subdivision_deg, skerry_lods, tol_lods)
      }
    }
  } finally {
    await pool.close()
  }

  man.writeAtomic({
    compiled_at_gmt0: new Date().toISOString(),
    file_sigs: man.file_sigs,
    format: 'DVSB-v3',
    globe_subdivision_deg,
    levels: man.levels,
    mtimes: man.mtimes,
    skerry_lods,
    states_sig: man.states_sig,
    tol_lods,
    version: 3,
  })

  if (prune_legacy && fs.existsSync(legacy_root)) {
    fs.rmSync(legacy_root, { force: true, recursive: true })
    console.log('[CompileAtlas] Pruned legacy data/atlas/cache/subadmin/ (--prune-legacy-json).')
  }

  console.log(`[CompileAtlas] All requested ADM levels compiled to subadmin_v3 in ${((performance.now() - t0) / 1000).toFixed(1)}s.`)
}

compileAtlasSubadmin().catch((arg0_err) => {
  console.error('[CompileAtlas] Fatal error:', arg0_err)
  process.exit(1)
})
