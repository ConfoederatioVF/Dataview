import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { performance } from 'perf_hooks'
import { Worker } from 'worker_threads'
import {
  DEFAULT_HOLLINGER_VECTOR_SCALING_CONFIG,
  getOptimisationConfig,
} from '../core/framework/config/optimisation.ts'
import { FilepathDefines } from '../core/server/filepath_defines.ts'
import {
  HOLLINGER_VECTOR_ALGO_SIG,
  type CompiledTileOutput,
  type HollingerLodSpec,
  type HollingerWorkerYearResult,
} from './hollinger_vector_worker.ts'

export let DHX_INDEX_MAGIC = 0x31584844 // 'DHX1'
export let DHX_INDEX_VERSION = 1

/**
 * Resolves the source directory containing Hollinger `land_surface_${year}.geojson.gz` keyframes.
 *
 * @returns {string}
 */
function resolveSourceVectorDir (): string {
  //Declare local instance variables
  let defines = FilepathDefines.get()
  let raw_dir = defines.root_folders.hollinger_vector

  //Function body
  if (raw_dir && fs.existsSync(raw_dir))
    return raw_dir
  let raster_dir = defines.root_folders.hollinger_landarea
  if (raster_dir) {
    let sibling = path.resolve(raster_dir, '../4.vectors')
    if (fs.existsSync(sibling))
      return sibling
  }

  //Return statement
  throw new Error(`Hollinger vector source directory not found: ${raw_dir || '(unconfigured)'}`)
}

/**
 * Computes a deterministic source signature over `manifest.json` and all keyframe `.geojson.gz` sizes/mtimes.
 *
 * @param {string} arg0_src_dir
 * @param {number[]} arg1_years
 *
 * @returns {string}
 */
function computeSourceSignature (arg0_src_dir: string, arg1_years: number[]): string {
  //Convert from parameters
  let src_dir = arg0_src_dir
  let years = arg1_years

  //Declare local instance variables
  let h = crypto.createHash('md5')

  //Function body
  for (let i = 0; i < years.length; i++) {
    let p = path.join(src_dir, `land_surface_${years[i]}.geojson.gz`)
    try {
      let st = fs.statSync(p)
      h.update(`${years[i]}:${st.size}:${Math.round(st.mtimeMs)}|`)
    } catch {}
  }

  //Return statement
  return h.digest('hex')
}

/**
 * Writes a single LOD's binary index file (`lod<k>_index.bin`) atomically.
 *
 * @param {string} arg0_out_path
 * @param {object} arg1_data
 *
 * @returns {void}
 */
function writeLodIndexBin (
  arg0_out_path: string,
  arg1_data: {
    blob_lengths: number[]
    blob_offsets: number[]
    blob_phases: number[]
    blob_tx: number[]
    blob_ty: number[]
    tile_deg: number
    year_blob_ids: number[]
    year_ref_starts: number[]
    years: number[]
  }
): void {
  //Convert from parameters
  let d = arg1_data
  let out_path = arg0_out_path

  //Declare local instance variables
  let num_unique = d.blob_offsets.length
  let num_years = d.years.length
  let phases_bytes = (num_unique + 3) & ~3
  let total_refs = d.year_blob_ids.length
  let tx_bytes = (num_unique*2 + 3) & ~3
  let ty_bytes = (num_unique*2 + 3) & ~3

  //Header (24 bytes) + years + aligned Float64 offsets + lengths + phases + tx + ty + ref_starts + ref_ids
  let off_years = 24
  let off_offsets = (off_years + num_years*4 + 7) & ~7
  let off_lengths = off_offsets + num_unique*8
  let off_phases = off_lengths + num_unique*4
  let off_tx = off_phases + phases_bytes
  let off_ty = off_tx + tx_bytes
  let off_ref_starts = off_ty + ty_bytes
  let off_ref_ids = off_ref_starts + (num_years + 1)*4
  let total_bytes = off_ref_ids + total_refs*4

  //Function body
  let buf = Buffer.alloc(total_bytes)
  buf.writeUInt32LE(DHX_INDEX_MAGIC, 0)
  buf.writeUInt32LE(DHX_INDEX_VERSION, 4)
  buf.writeUInt32LE(num_years, 8)
  buf.writeUInt32LE(num_unique, 12)
  buf.writeUInt32LE(total_refs, 16)
  buf.writeUInt32LE(d.tile_deg, 20)

  new Int32Array(buf.buffer, buf.byteOffset + off_years, num_years).set(d.years)
  new Float64Array(buf.buffer, buf.byteOffset + off_offsets, num_unique).set(d.blob_offsets)
  new Uint32Array(buf.buffer, buf.byteOffset + off_lengths, num_unique).set(d.blob_lengths)
  new Uint8Array(buf.buffer, buf.byteOffset + off_phases, num_unique).set(d.blob_phases)
  new Uint16Array(buf.buffer, buf.byteOffset + off_tx, num_unique).set(d.blob_tx)
  new Uint16Array(buf.buffer, buf.byteOffset + off_ty, num_unique).set(d.blob_ty)
  new Uint32Array(buf.buffer, buf.byteOffset + off_ref_starts, num_years + 1).set(d.year_ref_starts)
  new Uint32Array(buf.buffer, buf.byteOffset + off_ref_ids, total_refs).set(d.year_blob_ids)

  let tmp_path = `${out_path}.tmp`
  fs.writeFileSync(tmp_path, buf)
  fs.renameSync(tmp_path, out_path)
}

/**
 * Compiles all Hollinger Land Surface vector keyframes into a deduplicated 4-LOD spatial-tiled
 * binary archive under `data/hollinger/land_surface_v1/`.
 *
 * @returns {Promise<void>}
 */
async function compileAllHollingerVectors (): Promise<void> {
  //Declare local instance variables
  let defines = FilepathDefines.get()
  let opt = getOptimisationConfig().config
  let cfg = {
    ...DEFAULT_HOLLINGER_VECTOR_SCALING_CONFIG,
    ...(opt.hollinger_vector_scaling || {}),
  }
  let out_root = path.resolve(
    FilepathDefines.getProjectRoot(),
    defines.root_folders.l_hollinger_cache || './data/hollinger',
    'land_surface_v1'
  )
  let src_dir = resolveSourceVectorDir()
  let t_start = performance.now()

  //Function body
  if (opt.resource_limits?.compiler_below_normal_priority !== false) {
    try {
      os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL)
    } catch {}
  }

  let manifest_path = path.join(src_dir, 'manifest.json')
  let years: number[] = []
  if (fs.existsSync(manifest_path)) {
    let manifest = JSON.parse(fs.readFileSync(manifest_path, 'utf8'))
    if (Array.isArray(manifest.years))
      years = manifest.years.map((arg0_y: any) => Number(arg0_y)).filter((arg0_y: number) => Number.isFinite(arg0_y))
  }
  if (years.length === 0) {
    let files = fs.readdirSync(src_dir)
    for (let i = 0; i < files.length; i++) {
      let m = files[i].match(/^land_surface_(-?\d+)\.geojson\.gz$/)
      if (m)
        years.push(parseInt(m[1], 10))
    }
  }
  years.sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  if (years.length === 0)
    throw new Error(`No land_surface_*.geojson.gz files found in ${src_dir}`)

  let lods: HollingerLodSpec[] = [0, 1, 2, 3].map((arg0_i) => ({
    hole_deg: cfg.lod_hole_deg[arg0_i],
    lod_idx: arg0_i,
    skerry_deg: cfg.lod_skerry_deg[arg0_i],
    tile_deg: cfg.lod_tile_deg[arg0_i],
    tol_deg: cfg.lod_simplify_deg[arg0_i],
  }))

  let source_sig = computeSourceSignature(src_dir, years)
  let config_sig = JSON.stringify({ algo: HOLLINGER_VECTOR_ALGO_SIG, lods })
  let out_manifest_path = path.join(out_root, 'manifest.json')
  let force = process.argv.includes('--force')

  if (!force && fs.existsSync(out_manifest_path)) {
    try {
      let existing = JSON.parse(fs.readFileSync(out_manifest_path, 'utf8'))
      if (
        existing.version === 1 &&
        existing.source_sig === source_sig &&
        existing.config_sig === config_sig
      ) {
        let existing_lods = Array.isArray(existing.lods) ? existing.lods : []
        let all_exist = [0, 1, 2, 3].every((arg0_i) => {
          let meta = existing_lods[arg0_i] || null
          let idx_name = typeof meta?.index_file === 'string' && meta.index_file.length > 0
            ? meta.index_file
            : `lod${arg0_i}_index.bin`
          let tiles_name = typeof meta?.tiles_file === 'string' && meta.tiles_file.length > 0
            ? meta.tiles_file
            : `lod${arg0_i}_tiles.bin`
          return fs.existsSync(path.join(out_root, idx_name)) &&
            fs.existsSync(path.join(out_root, tiles_name))
        })
        if (all_exist) {
          console.log(`[CompileHollingerVector] Archive already fresh (${years.length} years). Use --force to rebuild.`)
          return
        }
      }
    } catch {}
  }

  fs.mkdirSync(out_root, { recursive: true })

  //Open streaming tile writers for each LOD so peak RAM stays tiny (< 300 MB) even across 219 years!
  interface LodWriterState {
    blob_lengths: number[]
    blob_offsets: number[]
    blob_phases: number[]
    blob_tx: number[]
    blob_ty: number[]
    dedup_map: Map<string, number>
    fd: number
    file_offset: number
    per_year_refs: number[][]
    tmp_path: string
    total_raw_tiles: number
  }

  let archive_gen = crypto
    .createHash('md5')
    .update(`${config_sig}|${source_sig}|${Date.now()}`)
    .digest('hex')
    .slice(0, 8)

  let writers: LodWriterState[] = lods.map((arg0_spec) => {
    let tmp_path = path.join(out_root, `lod${arg0_spec.lod_idx}_tiles_${archive_gen}.bin.tmp`)
    let fd = fs.openSync(tmp_path, 'w')
    return {
      blob_lengths: [],
      blob_offsets: [],
      blob_phases: [],
      blob_tx: [],
      blob_ty: [],
      dedup_map: new Map(),
      fd,
      file_offset: 0,
      per_year_refs: new Array(years.length),
      tmp_path,
      total_raw_tiles: 0,
    }
  })

  let concurrency = Math.max(1, Math.min(cfg.compile_concurrency || 8, os.cpus().length, years.length))
  let worker_url = new URL('./hollinger_vector_worker.ts', import.meta.url)
  let next_year_idx = 0
  let completed_count = 0
  let sample_1950_stats: HollingerWorkerYearResult['stats'] | null = null
  let total_fallbacks_per_lod = [0, 0, 0, 0]
  let max_area_err_per_lod = [0, 0, 0, 0]

  console.log(`[CompileHollingerVector] Compiling ${years.length} keyframes across 4 LODs (${HOLLINGER_VECTOR_ALGO_SIG}) with ${concurrency} workers...`)

  let ingestYearResult = (arg0_y_idx: number, arg1_res: HollingerWorkerYearResult) => {
    if (arg1_res.year === 1950)
      sample_1950_stats = arg1_res.stats

    for (let l = 0; l < lods.length; l++) {
      let ls = arg1_res.stats[l]
      if (ls) {
        total_fallbacks_per_lod[l] += ls.fallbacks || 0
        if (ls.max_area_err > max_area_err_per_lod[l])
          max_area_err_per_lod[l] = ls.max_area_err
      }
      let w = writers[l]
      let tiles: CompiledTileOutput[] = arg1_res.lod_tiles[l]
      let refs: number[] = new Array(tiles.length)
      w.total_raw_tiles += tiles.length

      for (let i = 0; i < tiles.length; i++) {
        let t = tiles[i]
        let key = `${t.phase}:${t.tx}:${t.ty}:${t.hash}`
        let blob_id = w.dedup_map.get(key)
        if (blob_id === undefined) {
          blob_id = w.blob_offsets.length
          w.dedup_map.set(key, blob_id)
          let buf = Buffer.from(t.blob.buffer, t.blob.byteOffset, t.blob.byteLength)
          let pad_len = (buf.length + 3) & ~3
          w.blob_offsets.push(w.file_offset)
          w.blob_lengths.push(buf.length)
          w.blob_phases.push(t.phase)
          w.blob_tx.push(t.tx)
          w.blob_ty.push(t.ty)
          fs.writeSync(w.fd, buf)
          if (pad_len > buf.length)
            fs.writeSync(w.fd, Buffer.alloc(pad_len - buf.length))
          w.file_offset += pad_len
        }
        refs[i] = blob_id
      }
      w.per_year_refs[arg0_y_idx] = refs
    }

    completed_count++
    if (completed_count % 25 === 0 || completed_count === years.length) {
      let elapsed_s = ((performance.now() - t_start)/1000).toFixed(1)
      console.log(
        `[CompileHollingerVector] ${completed_count}/${years.length} years (${elapsed_s}s) | ` +
        `LOD0 uniq=${writers[0].blob_offsets.length} (${(writers[0].file_offset/1048576).toFixed(1)} MB) | ` +
        `LOD3 uniq=${writers[3].blob_offsets.length} (${(writers[3].file_offset/1048576).toFixed(1)} MB)`
      )
    }
  }

  let runWorkerLoop = (): Promise<void> => {
    return new Promise((arg0_resolve, arg1_reject) => {
      let worker = new Worker(worker_url)
      let current_idx = -1

      let dispatch = () => {
        if (next_year_idx >= years.length) {
          void worker.terminate().then(() => arg0_resolve(), () => arg0_resolve())
          return
        }
        current_idx = next_year_idx++
        let y = years[current_idx]
        worker.postMessage({
          file_path: path.join(src_dir, `land_surface_${y}.geojson.gz`),
          job_id: current_idx,
          lods,
          year: y,
        })
      }

      worker.on('message', (arg0_msg: any) => {
        if (arg0_msg.error) {
          void worker.terminate().finally(() => arg1_reject(new Error(`Year ${arg0_msg.year}: ${arg0_msg.error}`)))
          return
        }
        ingestYearResult(arg0_msg.job_id, arg0_msg as HollingerWorkerYearResult)
        dispatch()
      })

      worker.on('error', (arg0_err) => {
        void worker.terminate().finally(() => arg1_reject(arg0_err))
      })

      dispatch()
    })
  }

  let pool_promises: Promise<void>[] = []
  for (let i = 0; i < concurrency; i++)
    pool_promises.push(runWorkerLoop())

  await Promise.all(pool_promises)

  //Finalise binary files atomically and write manifest.json
  let active_files = new Set<string>(['manifest.json'])
  let lod_summaries: any[] = []
  for (let l = 0; l < lods.length; l++) {
    let w = writers[l]
    let spec = lods[l]
    fs.closeSync(w.fd)
    let index_file = `lod${l}_index_${archive_gen}.bin`
    let tiles_file = `lod${l}_tiles_${archive_gen}.bin`
    let final_tiles_path = path.join(out_root, tiles_file)
    fs.renameSync(w.tmp_path, final_tiles_path)
    active_files.add(index_file)
    active_files.add(tiles_file)

    let year_ref_starts: number[] = new Array(years.length + 1)
    let year_blob_ids: number[] = []
    for (let y = 0; y < years.length; y++) {
      year_ref_starts[y] = year_blob_ids.length
      let refs = w.per_year_refs[y] || []
      for (let i = 0; i < refs.length; i++)
        year_blob_ids.push(refs[i])
    }
    year_ref_starts[years.length] = year_blob_ids.length

    writeLodIndexBin(path.join(out_root, index_file), {
      blob_lengths: w.blob_lengths,
      blob_offsets: w.blob_offsets,
      blob_phases: w.blob_phases,
      blob_tx: w.blob_tx,
      blob_ty: w.blob_ty,
      tile_deg: spec.tile_deg,
      year_blob_ids,
      year_ref_starts,
      years,
    })

    lod_summaries.push({
      cols: Math.round(360/spec.tile_deg),
      dedup_ratio: w.blob_offsets.length > 0 ? Number((w.total_raw_tiles/w.blob_offsets.length).toFixed(2)) : 1,
      hole_deg: spec.hole_deg,
      index_file,
      lod: l,
      rows: Math.round(180/spec.tile_deg),
      skerry_deg: spec.skerry_deg,
      tile_deg: spec.tile_deg,
      tiles_bytes: w.file_offset,
      tiles_file,
      tol_deg: spec.tol_deg,
      total_refs: year_blob_ids.length,
      unique_tiles: w.blob_offsets.length,
    })
  }

  let manifest_out = {
    algo: HOLLINGER_VECTOR_ALGO_SIG,
    archive_gen,
    compiled_at: new Date().toISOString(),
    config_sig,
    lods: lod_summaries,
    max_area_err_per_lod,
    sample_1950_stats,
    source_sig,
    total_fallbacks_per_lod,
    version: 1,
    years,
  }
  let tmp_manifest = `${out_manifest_path}.tmp`
  fs.writeFileSync(tmp_manifest, JSON.stringify(manifest_out, null, 2))
  fs.renameSync(tmp_manifest, out_manifest_path)

  //Best-effort cleanup of previous generations and leftover .tmp files (ignore Windows EPERM locks)
  try {
    let entries = fs.readdirSync(out_root)
    for (let i = 0; i < entries.length; i++) {
      let name = entries[i]
      if (!active_files.has(name) && (/^lod\d+_(tiles|index).*\.bin(\.tmp)?$/.test(name) || name === 'manifest.json.tmp')) {
        try {
          fs.unlinkSync(path.join(out_root, name))
        } catch {}
      }
    }
  } catch {}

  let total_s = ((performance.now() - t_start)/1000).toFixed(1)
  console.log(`[CompileHollingerVector] Done in ${total_s}s! Archive written to ${out_root}`)
  console.log(JSON.stringify({ lod_summaries, max_area_err_per_lod, sample_1950_stats, total_fallbacks_per_lod }, null, 2))
}

void compileAllHollingerVectors().catch((arg0_err) => {
  console.error('[CompileHollingerVector] Fatal error:', arg0_err)
  process.exit(1)
})
