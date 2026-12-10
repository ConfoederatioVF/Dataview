import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import readline from 'readline'
import zlib from 'zlib'
import { computeGeometryBBox, cullAndSimplifyGeometry } from '../core/server/atlas_geometry_utils.ts'
import { sanitizePolygonGeometry } from '../core/framework/geopng/polygon_sanitizer.ts'
import { FilepathDefines } from '../core/server/filepath_defines.ts'

let TILE_DEG_BY_LEVEL: Record<string, number> = {
  adm1: 30,
  adm2: 30,
  adm3: 10,
}

let LOD_TOLERANCES: Record<string, number> = {
  lod0: 0.05,
  lod1: 0.008,
  lod2: 0.0008,
}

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
 *
 * @param {string} arg0_name
 *
 * @returns {string}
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
 *
 * @param {[number, number, number, number]} arg0_a
 * @param {[number, number, number, number]} arg1_b
 *
 * @returns {number}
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
 *
 * @param {[number, number, number, number]} arg0_a
 * @param {[number, number, number, number]} arg1_b
 * @param {number} [arg2_pad=0.02]
 *
 * @returns {boolean}
 */
function bboxAdjacentOrOverlap (
  arg0_a: [number, number, number, number],
  arg1_b: [number, number, number, number],
  arg2_pad: number = 0.02
): boolean {
  //Detect antimeridian-spanning box (>300 deg width) and treat as coastal seam edge
  let span_a = arg0_a[2] - arg0_a[0]
  let span_b = arg1_b[2] - arg1_b[0]
  if (span_a > 300 || span_b > 300) {
    return !(arg0_a[3] + arg2_pad < arg1_b[1] || arg1_b[3] + arg2_pad < arg0_a[1])
  }
  return !(
    arg0_a[2] + arg2_pad < arg1_b[0] ||
    arg1_b[2] + arg2_pad < arg0_a[0] ||
    arg0_a[3] + arg2_pad < arg1_b[1] ||
    arg1_b[3] + arg2_pad < arg0_a[1]
  )
}

/**
 * Computes spatial tile keys overlapping a bounding box.
 *
 * @param {[number, number, number, number]} arg0_bbox
 * @param {number} arg1_tile_deg
 *
 * @returns {string[]}
 */
function getTileKeysForBBox (
  arg0_bbox: [number, number, number, number],
  arg1_tile_deg: number
): string[] {
  let tx0 = Math.floor((Math.max(-180, arg0_bbox[0]) + 180) / arg1_tile_deg)
  let tx1 = Math.floor((Math.min(179.999, arg0_bbox[2]) + 180) / arg1_tile_deg)
  let ty0 = Math.floor((Math.max(-90, arg0_bbox[1]) + 90) / arg1_tile_deg)
  let ty1 = Math.floor((Math.min(89.999, arg0_bbox[3]) + 90) / arg1_tile_deg)

  //Guard against antimeridian full-globe sweep on split polygons: pin endpoints instead of all 36 cols
  let keys: string[] = []
  if (tx1 - tx0 > Math.floor(180 / arg1_tile_deg)) {
    for (let ty = ty0; ty <= ty1; ty++) {
      keys.push(`${tx0}_${ty}`)
      keys.push(`${tx1}_${ty}`)
    }
    return keys
  }

  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++)
      keys.push(`${tx}_${ty}`)
  }
  return keys
}

/**
 * Decodes Naissance keyframe history deltas into concrete geometry-resolved keyframe intervals.
 *
 * @param {any} arg0_ent
 *
 * @returns {{ keyframes: Array<{ geom: any | null; props: Record<string, any>; symbol: any; ts: number }>; start_ts: number; end_ts: number }}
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
    frames.push({ geom: geom, props: props, symbol: sym, ts: ts })
  }

  let start_ts = frames.length > 0 ? frames[0].ts : 0
  let last_frame = frames.length > 0 ? frames[frames.length - 1] : null
  let end_ts = (last_frame && last_frame.geom === null) ? last_frame.ts : 999999999999

  return { end_ts: end_ts, keyframes: frames, start_ts: start_ts }
}

/**
 * Merges two valid Polygon/MultiPolygon geometries into a unified MultiPolygon coordinate array.
 *
 * @param {any} arg0_a
 * @param {any} arg1_b
 *
 * @returns {any}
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
 * Streams entities from one .naissance file, invoking callback per valid entity line.
 *
 * @param {string} arg0_file
 * @param {(arg0_raw_id: string, arg1_ent: any) => void} arg1_on_entity
 *
 * @returns {Promise<number>}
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
 * Compiles ADM1, ADM2, and 14x ADM3 Naissance files into a 3-tier LOD spatial-temporal cache
 * with cross-macroregion ADM3 spatial joins and merged source citations.
 *
 * @returns {Promise<void>}
 */
async function compileAtlasSubadmin (): Promise<void> {
  let t0 = Date.now()
  let sources_only = process.argv.includes('--sources-only')
  let levels_arg = process.argv.find((arg0_a) => arg0_a.startsWith('--levels='))
  let requested_levels = levels_arg
    ? new Set(levels_arg.replace('--levels=', '').split(',').map((arg0_s) => arg0_s.trim().toLowerCase()).filter(Boolean))
    : new Set(['adm1', 'adm2', 'adm3'])
  let defines = FilepathDefines.get()
  let atlas_dir = defines.root_folders.l_atlas
  let cache_root = path.join(atlas_dir, 'cache', 'subadmin')
  let diag_path = path.resolve(FilepathDefines.getProjectRoot(), 'tests/diagnostics/atlas_adm3_spatial_join_report.json')
  if (!fs.existsSync(cache_root))
    fs.mkdirSync(cache_root, { recursive: true })
  if (!fs.existsSync(path.dirname(diag_path)))
    fs.mkdirSync(path.dirname(diag_path), { recursive: true })

  //1. Merge all *_subadmin_sources.json globally (verified 0 conflicts across 799 IDs)
  let source_files = fs.readdirSync(atlas_dir).filter((arg0_f) => arg0_f.endsWith('_subadmin_sources.json')).sort()
  let merged_sources: Record<string, string> = {}
  let source_conflicts: any[] = []
  let mtimes: Record<string, number> = {}

  for (let i = 0; i < source_files.length; i++) {
    let fp = path.join(atlas_dir, source_files[i])
    mtimes[source_files[i]] = fs.statSync(fp).mtimeMs
    let obj = JSON.parse(fs.readFileSync(fp, 'utf8'))
    let entries = Object.entries(obj.sources || {}) as [string, string][]
    for (let k = 0; k < entries.length; k++) {
      let [sid, label] = entries[k]
      if (merged_sources[sid] && merged_sources[sid] !== label)
        source_conflicts.push({ a: merged_sources[sid], b: label, file: source_files[i], id: sid })
      else
        merged_sources[sid] = label
    }
  }
  fs.writeFileSync(path.join(cache_root, 'subadmin_sources.json'), JSON.stringify({
    citation_format: 'MLA-9-Markdown',
    conflict_count: source_conflicts.length,
    schema_version: '2.0',
    sources: merged_sources,
    total_sources: Object.keys(merged_sources).length,
  }, null, 2))
  console.log(`[CompileAtlas] Merged ${Object.keys(merged_sources).length} subadmin source citations (${source_conflicts.length} conflicts).`)

  if (sources_only) {
    let manifest_fp = path.join(cache_root, 'manifest.json')
    let existing_mtimes: Record<string, number> = {}
    if (fs.existsSync(manifest_fp)) {
      try {
        let existing_manifest = JSON.parse(fs.readFileSync(manifest_fp, 'utf8'))
        existing_mtimes = existing_manifest.mtimes || {}
      } catch {
        existing_mtimes = {}
      }
    }
    fs.writeFileSync(manifest_fp, JSON.stringify({
      compiled_at_gmt0: new Date().toISOString(),
      mtimes: {
        ...existing_mtimes,
        ...mtimes,
      },
      version: 1,
    }, null, 2))
    console.log(`[CompileAtlas] Updated subadmin_sources.json and manifest (--sources-only) in ${((Date.now() - t0) / 1000).toFixed(2)}s.`)
    return
  }

  //2. ADM3 Pass 1: Discover cross-macroregion spatial joins & seam overlaps (only needed when compiling ADM3)
  let adm3_files = fs.readdirSync(atlas_dir).filter((arg0_f) => /^atlas_adm3_.+\.naissance$/.test(arg0_f)).sort()
  let seam_metas: CompactSeamMeta[] = []
  let by_norm_name = new Map<string, CompactSeamMeta[]>()
  let state_sets_by_id = new Map<string, Set<number>>()
  let adm3_id_count = 0
  let join_target_by_id = new Map<string, { joined_id: string; is_primary: boolean }>()
  let skip_duplicate_ids = new Set<string>()
  let joined_groups_report: any[] = []
  let dedup_report: any[] = []

  if (requested_levels.has('adm3')) {
  for (let i = 0; i < adm3_files.length; i++) {
    let fn = adm3_files[i]
    let slug = fn.replace(/^atlas_adm3_/, '').replace(/\.naissance$/, '')
    let fp = path.join(atlas_dir, fn)
    mtimes[fn] = fs.statSync(fp).mtimeMs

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
        bbox: bbox,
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

  //Join Pass 1: Cross-macroregion units sharing norm_name + overlapping time + adjacent/overlapping seam bbox (preferring shared state_id across any keyframe)
  by_norm_name.forEach((arg0_group) => {
    let macros = new Set(arg0_group.map((arg0_m) => arg0_m.macro))
    if (macros.size < 2)
      return

    let visited = new Uint8Array(arg0_group.length)
    for (let i = 0; i < arg0_group.length; i++) {
      if (visited[i])
        continue
      let cluster = [arg0_group[i]]
      visited[i] = 1
      let sa = state_sets_by_id.get(arg0_group[i].id) || new Set<number>()

      for (let j = i + 1; j < arg0_group.length; j++) {
        if (visited[j])
          continue
        let a = arg0_group[i]
        let b = arg0_group[j]
        if (a.macro === b.macro)
          continue
        let time_overlap = Math.min(a.end_ts, b.end_ts) > Math.max(a.start_ts, b.start_ts)
        if (!time_overlap)
          continue
        let sb = state_sets_by_id.get(b.id) || new Set<number>()
        let shares_state = (sa.size === 0 || sb.size === 0)
        if (!shares_state) {
          sa.forEach((arg0_sid) => {
            if (sb.has(arg0_sid))
              shares_state = true
          })
        }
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
          join_target_by_id.set(cluster[c].id, { is_primary: c === 0, joined_id: joined_id })
        joined_groups_report.push({
          joined_id: joined_id,
          macroregions: Array.from(cluster_macros),
          members: cluster.map((arg0_c) => arg0_c.id),
          norm_name: cluster[0].norm_name,
          state_id: cluster[0].state_id,
        })
      }
    }
  })

  //Join Pass 2: Spatial grid hashing every 1-deg cell in bbox for cross-macroregion high-IoU (>= 0.50) overlap duplicates
  let deg_grid = new Map<string, CompactSeamMeta[]>()
  for (let i = 0; i < seam_metas.length; i++) {
    let m = seam_metas[i]
    if (join_target_by_id.has(m.id))
      continue
    if ((m.bbox[2] - m.bbox[0]) > 15 || (m.bbox[3] - m.bbox[1]) > 15)
      continue
    let gx0 = Math.floor(m.bbox[0])
    let gx1 = Math.floor(m.bbox[2])
    let gy0 = Math.floor(m.bbox[1])
    let gy1 = Math.floor(m.bbox[3])
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        let k = `${gx}_${gy}`
        let arr = deg_grid.get(k)
        if (!arr) {
          arr = []
          deg_grid.set(k, arr)
        }
        arr.push(m)
      }
    }
  }

  let checked_pairs = new Set<string>()
  deg_grid.forEach((arg0_cell) => {
    if (arg0_cell.length < 2)
      return
    for (let i = 0; i < arg0_cell.length; i++) {
      let a = arg0_cell[i]
      if (skip_duplicate_ids.has(a.id))
        continue
      for (let j = i + 1; j < arg0_cell.length; j++) {
        let b = arg0_cell[j]
        if (a.macro === b.macro || skip_duplicate_ids.has(b.id))
          continue
        let pk = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`
        if (checked_pairs.has(pk))
          continue
        checked_pairs.add(pk)
        let time_overlap = Math.min(a.end_ts, b.end_ts) > Math.max(a.start_ts, b.start_ts)
        if (!time_overlap)
          continue
        let iou = bboxIoU(a.bbox, b.bbox)
        if (iou >= 0.5) {
          let pa = MACROREGION_PRIORITY.indexOf(a.macro)
          let pb = MACROREGION_PRIORITY.indexOf(b.macro)
          let loser = (pa <= pb) ? b : a
          let winner = (pa <= pb) ? a : b
          skip_duplicate_ids.add(loser.id)
          dedup_report.push({
            iou: Number(iou.toFixed(3)),
            kept: winner.id,
            skipped: loser.id,
          })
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

  //3. Compile per-level spatial-temporal 3-tier LOD tiles (adm1, adm2, adm3)
  let compileLevel = async function (
    arg0_level: 'adm1' | 'adm2' | 'adm3',
    arg1_files: Array<{ file: string; prefix: string }>
  ) {
    let level_dir = path.join(cache_root, arg0_level)
    let tile_deg = TILE_DEG_BY_LEVEL[arg0_level]
    for (let l_name of ['tiles_lod0', 'tiles_lod1', 'tiles_lod2']) {
      let ld = path.join(level_dir, l_name)
      if (!fs.existsSync(ld))
        fs.mkdirSync(ld, { recursive: true })
    }

    let tile_buckets: Record<string, Record<string, any[]>> = {
      lod0: {},
      lod1: {},
      lod2: {},
    }
    let index_rows: any[] = []
    let joined_accum = new Map<string, any>()
    let entity_count = 0

    let pushCompiledEntity = function (arg0_id: string, arg1_frames: any[], arg2_start: number, arg3_end: number) {
      let geom_cache = new Map<string, { bbox: [number, number, number, number]; g0: any; g1: any; g2: any }>()
      let compiled_kfs: Array<{ end_ts?: number; geom_key: string | null; props: any; start_ts: number; sym: any }> = []
      let ent_bbox: [number, number, number, number] = [180, 90, -180, -90]

      for (let i = 0; i < arg1_frames.length; i++) {
        let kf = arg1_frames[i]
        if (!kf.geom) {
          compiled_kfs.push({ geom_key: null, props: kf.props, start_ts: kf.ts, sym: kf.symbol })
          continue
        }

        let g_str = JSON.stringify(kf.geom)
        let g_hash = crypto.createHash('md5').update(g_str).digest('hex').slice(0, 12)
        if (!geom_cache.has(g_hash)) {
          let san = sanitizePolygonGeometry(kf.geom)
          let bb = computeGeometryBBox(san)
          let g2 = cullAndSimplifyGeometry(san, LOD_TOLERANCES.lod2)
          let g1 = cullAndSimplifyGeometry(g2, LOD_TOLERANCES.lod1)
          let g0 = cullAndSimplifyGeometry(g1, LOD_TOLERANCES.lod0)
          geom_cache.set(g_hash, { bbox: bb, g0: g0, g1: g1, g2: g2 })
        }

        let entry = geom_cache.get(g_hash)!
        ent_bbox[0] = Math.min(ent_bbox[0], entry.bbox[0])
        ent_bbox[1] = Math.min(ent_bbox[1], entry.bbox[1])
        ent_bbox[2] = Math.max(ent_bbox[2], entry.bbox[2])
        ent_bbox[3] = Math.max(ent_bbox[3], entry.bbox[3])
        compiled_kfs.push({ geom_key: g_hash, props: kf.props, start_ts: kf.ts, sym: kf.symbol })
      }

      if (geom_cache.size === 0 || ent_bbox[0] > ent_bbox[2])
        return

      let tile_keys = getTileKeysForBBox(ent_bbox, tile_deg)
      index_rows.push([
        arg0_id,
        arg2_start,
        arg3_end,
        Number(ent_bbox[0].toFixed(3)),
        Number(ent_bbox[1].toFixed(3)),
        Number(ent_bbox[2].toFixed(3)),
        Number(ent_bbox[3].toFixed(3)),
        tile_keys,
      ])

      for (let lod_idx = 0; lod_idx < 3; lod_idx++) {
        let lod_name = `lod${lod_idx}`
        let lod_geoms: Record<string, any> = {}
        geom_cache.forEach((arg0_v, arg1_k) => {
          lod_geoms[arg1_k] = (lod_idx === 0) ? arg0_v.g0 : (lod_idx === 1 ? arg0_v.g1 : arg0_v.g2)
        })
        let rec = {
          end_ts: arg3_end,
          geoms: lod_geoms,
          id: arg0_id,
          kfs: compiled_kfs,
          start_ts: arg2_start,
        }
        for (let t = 0; t < tile_keys.length; t++) {
          let tk = tile_keys[t]
          if (!tile_buckets[lod_name][tk])
            tile_buckets[lod_name][tk] = []
          tile_buckets[lod_name][tk].push(rec)
        }
      }
      entity_count++
      if (entity_count % 25000 === 0)
        console.log(`[CompileAtlas] Level ${arg0_level}: processed ${entity_count} entities...`)
    }

    for (let f = 0; f < arg1_files.length; f++) {
      let spec = arg1_files[f]
      if (!fs.existsSync(spec.file))
        continue
      let stat = fs.statSync(spec.file)
      mtimes[path.basename(spec.file)] = stat.mtimeMs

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
            //Union overlapping keyframes across full temporal history & merge semicolon sources
            for (let fk_idx = 0; fk_idx < existing.frames.length; fk_idx++) {
              let ef = existing.frames[fk_idx]
              if (!ef.geom)
                continue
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
    }

    joined_accum.forEach((arg0_val, arg1_jid) => {
      pushCompiledEntity(arg1_jid, arg0_val.frames, arg0_val.start_ts, arg0_val.end_ts)
    })

    for (let lod_name of ['lod0', 'lod1', 'lod2']) {
      let tk_list = Object.keys(tile_buckets[lod_name])
      for (let i = 0; i < tk_list.length; i++) {
        let tk = tk_list[i]
        let out_tile = path.join(level_dir, `tiles_${lod_name}`, `${tk}.json.gz`)
        fs.writeFileSync(out_tile, zlib.gzipSync(Buffer.from(JSON.stringify(tile_buckets[lod_name][tk]))))
      }
    }

    fs.writeFileSync(path.join(level_dir, 'index.json'), JSON.stringify({
      entity_count: entity_count,
      rows: index_rows,
      tile_deg: tile_deg,
    }))
    console.log(`[CompileAtlas] Level ${arg0_level}: compiled ${entity_count} entities into ${Object.keys(tile_buckets.lod0).length} tiles per LOD.`)
  }

  if (requested_levels.has('adm1'))
    await compileLevel('adm1', [{ file: defines.filepaths.atlas_adm1, prefix: 'adm1_' }])
  if (requested_levels.has('adm2'))
    await compileLevel('adm2', [{ file: defines.filepaths.atlas_adm2, prefix: 'adm2_' }])
  if (requested_levels.has('adm3')) {
    await compileLevel('adm3', adm3_files.map((arg0_f) => ({
      file: path.join(atlas_dir, arg0_f),
      prefix: `adm3_${arg0_f.replace(/^atlas_adm3_/, '').replace(/\.naissance$/, '')}_`,
    })))
  }

  fs.writeFileSync(path.join(cache_root, 'manifest.json'), JSON.stringify({
    compiled_at_gmt0: new Date().toISOString(),
    mtimes: mtimes,
    version: 1,
  }, null, 2))
  console.log(`[CompileAtlas] All ADM1-ADM3 levels compiled in ${((Date.now() - t0) / 1000).toFixed(1)}s.`)
}

compileAtlasSubadmin().catch((arg0_err) => {
  console.error('[CompileAtlas] Fatal error:', arg0_err)
  process.exit(1)
})
