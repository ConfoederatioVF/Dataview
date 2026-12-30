/**
 * Automatic genuine-upstream-change freshness monitor and non-blocking background recompilation manager
 * for Dataview raster caches (`DVTP1` timelapse packs, `DVRS v2` contiguous `.dvpk` archive,
 * legacy `.dvras` pyramids, and Hollinger land-surface vector archives).
 *
 * Mirrors `atlas_subadmin_refresh.ts` and `overlay_graph_refresh.ts`:
 * - Uses stat-gated SHA-1 verification (`raster_source_fingerprint.ts`) so timestamp-only touches
 *   or identical re-exports are absorbed without triggering redundant rebuilds.
 * - Enforces a quiet-window settle delay (`raster_streaming.refresh_settle_ms`) so active multi-timestep
 *   Hollinger/SVEA batch pipelines finish writing before background pack compilers launch.
 * - Runs compilers single-flight at `BelowNormal` priority after yielding to foreground HTTP I/O,
 *   then swaps runtime handles/caches atomically and notifies listeners.
 *
 * @module core/server/raster_pack_refresh
 */

import { spawn } from 'node:child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { DEFAULT_RESOURCE_LIMITS_CONFIG, getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import { FilepathDefines } from './filepath_defines.ts'
import { clearHollingerVectorStore, prewarmHollingerVectorAsync } from './hollinger_vector_store.ts'
import { loadAndParseLayers, type LayerRegistryCache } from './layer_parser.ts'
import {
  ensureRasterPackLoaded,
  getRasterPackPaths,
  listRasterPackEntries,
  touchRasterPackEntryMtimeAsync,
} from './raster_pack_store.ts'
import { readDvrasDiskHeaderAsync } from './raster_pyramid_format.ts'
import {
  clearRasterPyramidCaches,
  getRasterStreamingConfig,
  PYRAMIDS_CACHE_DIR,
} from './raster_pyramid_service.ts'
import {
  loadTimelapseSidecarManifest,
  saveTimelapseSidecarManifest,
  verifyGenuineFileChangeSync,
} from './raster_source_fingerprint.ts'
import {
  closeAllTimelapsePacks,
  DVTP_HEADER_BYTES,
  DVTP_MAGIC,
  DVTP_VERSION,
  registerTimelapseStaleCallback,
  setTimelapseRebuildStateChecker,
} from './raster_timelapse_pack.ts'
import { clearRasterV2RamCache } from './raster_v2_service.ts'
import { waitForBackgroundIoSlotAsync } from './server_io_priority.ts'

export interface RasterCacheFreshnessReport {
  checked_at: string
  hollinger_vector_stale: boolean
  is_fresh: boolean
  needs_dvpk_compaction: boolean
  newest_change_mtime_ms: number
  stale_dvpk_count: number
  stale_dvpk_layers: string[]
  stale_pyramids_removed: number
  stale_timelapse_layers: string[]
  touched_absorbed: number
}

export interface RasterCacheRefreshStatus extends RasterCacheFreshnessReport {
  active_step: string | null
  active_timelapse_layers: string[]
  compiling: boolean
  last_completed_at: string | null
  last_error: string | null
  waiting_settle: boolean
}

export interface RasterCacheRefreshEvent {
  hollinger_vector_rebuilt: boolean
  reason: string
  rebuilt_dvpk: boolean
  rebuilt_timelapse_layers: string[]
  timestamp: number
}

let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')
let CHECK_TTL_MS = 4000
let RETRY_COOLDOWN_MS = 30000
let TOC_BLOAT_LINE_THRESHOLD = 64

let active_compile_promise: Promise<RasterCacheRefreshStatus> | null = null
let active_step_desc: string | null = null
let active_timelapse_layers = new Set<string>()
let cached_report: { config_dir: string; report: RasterCacheFreshnessReport } | null = null
let last_check_ms = 0
let last_completed_at: string | null = null
let last_error: string | null = null
let last_failed_ms = 0
let monitor_cleanup: (() => void) | null = null
let monitor_registry_getter: (() => LayerRegistryCache) | null = null
let monitor_started = false
let pending_recheck = false
let refresh_listeners = new Set<(arg0_ev: RasterCacheRefreshEvent) => void>()
let settle_timer: NodeJS.Timeout | null = null

setTimelapseRebuildStateChecker((arg0_layer_id: string) => active_timelapse_layers.has(arg0_layer_id))
registerTimelapseStaleCallback((arg0_layer_id: string, arg1_registry?: LayerRegistryCache) => {
  void ensureRasterCachesFreshness(`dvtp-stale-hit:${arg0_layer_id}`, {
    registry: arg1_registry,
  })
})


/**
 * Computes the deterministic Hollinger vector source signature matching `scripts/compile_hollinger_vector.ts`.
 *
 * @param {string} arg0_src_dir
 * @param {number[]} arg1_years
 *
 * @returns {{ max_mtime_ms: number; sig: string }}
 */
function computeHollingerVectorSourceSig (
  arg0_src_dir: string,
  arg1_years: number[]
): { max_mtime_ms: number; sig: string } {
  //Convert from parameters
  let src_dir = arg0_src_dir
  let years = arg1_years

  //Declare local instance variables
  let h = crypto.createHash('md5')
  let max_mtime_ms = 0

  //Function body
  for (let i = 0; i < years.length; i++) {
    let fp = path.join(src_dir, `land_surface_${years[i]}.geojson.gz`)
    try {
      let st = fs.statSync(fp)
      if (st.mtimeMs > max_mtime_ms)
        max_mtime_ms = st.mtimeMs
      h.update(`${years[i]}:${st.size}:${Math.round(st.mtimeMs)}|`)
    } catch {}
  }

  //Return statement
  return { max_mtime_ms, sig: h.digest('hex') }
}


/**
 * Resolves the population mask PNG path for a packed `RasterPackEntry` when uninhabited masking applies.
 *
 * @param {LayerRegistryCache} arg0_registry
 * @param {string} arg1_cache_key
 *
 * @returns {string | undefined}
 */
function resolvePackEntryMaskPath (arg0_registry: LayerRegistryCache, arg1_cache_key: string): string | undefined {
  //Convert from parameters
  let cache_key = arg1_cache_key
  let registry = arg0_registry

  //Declare local instance variables
  let parts = cache_key.split('|')
  let yr = parts[3] || ''
  let can_be_uninhabited = parts[5] === 'u1'
  let is_pop = parts[6] === 'p1'

  //Guard clauses
  if (can_be_uninhabited || is_pop || !yr)
    return undefined

  //Return statement
  return (
    registry.file_cache.get(`population_total:${yr}`) ||
    (yr === '1' ? registry.file_cache.get('population_total:0') : undefined) ||
    (yr === '0' ? registry.file_cache.get('population_total:1') : undefined)
  )
}


/**
 * Checks whether any existing `.dvtp` timelapse pack has undergone genuine upstream GeoPNG changes.
 * Absorbs timestamp-only touches (identical SHA-1) into the sidecar manifest without flagging staleness.
 *
 * @param {LayerRegistryCache} arg0_registry
 * @param {string} arg1_pack_dir
 *
 * @returns {{ newest_change_mtime_ms: number; stale_layers: string[]; touched_absorbed: number }}
 */
function scanTimelapsePacksFreshness (
  arg0_registry: LayerRegistryCache,
  arg1_pack_dir: string
): { newest_change_mtime_ms: number; stale_layers: string[]; touched_absorbed: number } {
  //Convert from parameters
  let pack_dir = arg1_pack_dir
  let registry = arg0_registry

  //Declare local instance variables
  let newest_change_mtime_ms = 0
  let stale_layers: string[] = []
  let touched_absorbed = 0

  //Guard clauses
  if (!fs.existsSync(pack_dir))
    return { newest_change_mtime_ms, stale_layers, touched_absorbed }

  //Function body
  let files: string[] = []
  try {
    files = fs.readdirSync(pack_dir).filter((arg0_f) => arg0_f.startsWith('timelapse_') && arg0_f.endsWith('.dvtp'))
  } catch {
    return { newest_change_mtime_ms, stale_layers, touched_absorbed }
  }

  for (let fi = 0; fi < files.length; fi++) {
    let fname = files[fi]
    let layer_id = fname.slice('timelapse_'.length, -'.dvtp'.length)
    let layer = registry.layers[layer_id]
    if (!layer)
      continue

    let pack_path = path.join(pack_dir, fname)
    let st: fs.Stats
    try {
      st = fs.statSync(pack_path)
    } catch {
      continue
    }

    let recorded_src_mtime = st.mtimeMs
    let existing_frames = -1
    let valid_hdr = false
    if (st.size >= DVTP_HEADER_BYTES) {
      let fd = -1
      try {
        fd = fs.openSync(pack_path, 'r')
        let hdr = Buffer.allocUnsafe(DVTP_HEADER_BYTES)
        if (fs.readSync(fd, hdr, 0, DVTP_HEADER_BYTES, 0) === DVTP_HEADER_BYTES) {
          if (hdr.readUInt32LE(0) === DVTP_MAGIC && hdr.readUInt32LE(4) === DVTP_VERSION) {
            valid_hdr = true
            existing_frames = hdr.readUInt32LE(24)
            let hdr_src = hdr.readDoubleLE(56)
            if (Number.isFinite(hdr_src) && hdr_src > 0)
              recorded_src_mtime = hdr_src
          }
        }
      } catch {} finally {
        if (fd >= 0) {
          try {
            fs.closeSync(fd)
          } catch {}
        }
      }
    }

    let years = [...(layer.available_years || (layer as any).years || [])].sort((arg0_a, arg1_b) => arg0_a - arg1_b)
    let src_entries: Array<{ fp: string; yr: number }> = []
    for (let i = 0; i < years.length; i++) {
      let yr = years[i]
      let fp = registry.file_cache.get(`${layer_id}:${yr}`)
      if (fp && fs.existsSync(fp))
        src_entries.push({ fp, yr })
    }
    if (src_entries.length === 0)
      continue

    if (!valid_hdr || existing_frames !== src_entries.length) {
      stale_layers.push(layer_id)
      for (let i = 0; i < src_entries.length; i++) {
        try {
          let mt = fs.statSync(src_entries[i].fp).mtimeMs
          if (mt > newest_change_mtime_ms)
            newest_change_mtime_ms = mt
        } catch {}
      }
      continue
    }

    let sidecar = loadTimelapseSidecarManifest(pack_path)
    let has_valid_sidecar = Boolean(
      sidecar &&
      sidecar.layer_id === layer_id &&
      sidecar.frame_count === src_entries.length &&
      sidecar.pack_size === st.size &&
      Math.abs(sidecar.pack_mtime_ms - st.mtimeMs) <= 2.0
    )

    let layer_changed = false
    let sidecar_dirty = false
    let max_seen_mtime = 0

    for (let i = 0; i < src_entries.length; i++) {
      let item = src_entries[i]
      if (has_valid_sidecar && sidecar) {
        let rec = sidecar.sources[String(item.yr)]
        if (!rec) {
          layer_changed = true
          try {
            let mt = fs.statSync(item.fp).mtimeMs
            if (mt > max_seen_mtime)
              max_seen_mtime = mt
          } catch {}
          continue
        }
        let chk = verifyGenuineFileChangeSync(item.fp, rec)
        if (chk.mtime_ms > max_seen_mtime)
          max_seen_mtime = chk.mtime_ms
        if (chk.changed) {
          layer_changed = true
        } else if (chk.touched_only) {
          sidecar.sources[String(item.yr)] = {
            mtime_ms: chk.mtime_ms,
            sha1: rec.sha1,
            size: chk.size,
          }
          sidecar_dirty = true
          touched_absorbed++
        }
      } else {
        try {
          let mt = fs.statSync(item.fp).mtimeMs
          if (mt > max_seen_mtime)
            max_seen_mtime = mt
          if (mt > recorded_src_mtime + 1.0)
            layer_changed = true
        } catch {}
      }
    }

    if (sidecar_dirty && sidecar && !layer_changed) {
      sidecar.max_source_mtime_ms = Math.max(sidecar.max_source_mtime_ms, max_seen_mtime)
      saveTimelapseSidecarManifest(pack_path, sidecar)
    }

    if (layer_changed) {
      stale_layers.push(layer_id)
      if (max_seen_mtime > newest_change_mtime_ms)
        newest_change_mtime_ms = max_seen_mtime
    }
  }

  //Return statement
  return { newest_change_mtime_ms, stale_layers, touched_absorbed }
}


/**
 * Scans `raster_v2.toc` entries for genuine upstream GeoPNG or mask changes and TOC superseded-line bloat.
 *
 * @param {LayerRegistryCache} arg0_registry
 *
 * @returns {{ needs_compaction: boolean; newest_change_mtime_ms: number; stale_count: number; stale_layers: string[]; touched_absorbed: number }}
 */
function scanRasterV2PackFreshness (arg0_registry: LayerRegistryCache): {
  needs_compaction: boolean
  newest_change_mtime_ms: number
  stale_count: number
  stale_layers: string[]
  touched_absorbed: number
} {
  //Convert from parameters
  let registry = arg0_registry

  //Declare local instance variables
  let entries = listRasterPackEntries()
  let needs_compaction = false
  let newest_change_mtime_ms = 0
  let pack_paths = getRasterPackPaths()
  let stale_count = 0
  let stale_layer_set = new Set<string>()
  let touched_absorbed = 0

  //Function body
  for (let i = 0; i < entries.length; i++) {
    let e = entries[i]
    let parts = e.cache_key.split('|')
    let layer_id = parts[1] || ''
    let fp = parts[parts.length - 1] || ''
    let entry_stale = false
    let entry_touched = false
    let next_src_mtime = e.source_mtime_ms
    let next_mask_mtime = e.mask_mtime_ms

    let src_chk = verifyGenuineFileChangeSync(fp, {
      mtime_ms: e.source_mtime_ms,
      sha1: e.source_sha1,
      size: e.source_size || 0,
    })
    if (src_chk.changed) {
      entry_stale = true
      if (src_chk.mtime_ms > newest_change_mtime_ms)
        newest_change_mtime_ms = src_chk.mtime_ms
    } else if (src_chk.touched_only) {
      next_src_mtime = src_chk.mtime_ms
      entry_touched = true
    }

    if (!entry_stale) {
      let mask_fp = resolvePackEntryMaskPath(registry, e.cache_key)
      if (mask_fp) {
        if (e.mask_mtime_ms <= 0) {
          entry_stale = true
        } else {
          let mchk = verifyGenuineFileChangeSync(mask_fp, {
            mtime_ms: e.mask_mtime_ms,
            sha1: e.mask_sha1,
            size: e.mask_size || 0,
          })
          if (mchk.changed) {
            entry_stale = true
            if (mchk.mtime_ms > newest_change_mtime_ms)
              newest_change_mtime_ms = mchk.mtime_ms
          } else if (mchk.touched_only) {
            next_mask_mtime = mchk.mtime_ms
            entry_touched = true
          }
        }
      }
    }

    if (entry_stale) {
      stale_count++
      if (layer_id)
        stale_layer_set.add(layer_id)
    } else if (entry_touched) {
      touched_absorbed++
      void touchRasterPackEntryMtimeAsync(e.cache_key, {
        mask_mtime_ms: next_mask_mtime,
        source_mtime_ms: next_src_mtime,
      })
    }
  }

  //Check TOC superseded-line bloat from on-demand Option B background appends
  if (fs.existsSync(pack_paths.toc_path)) {
    try {
      let raw = fs.readFileSync(pack_paths.toc_path, 'utf8')
      let line_count = 0
      for (let i = 0; i < raw.length; i++) {
        if (raw.charCodeAt(i) === 10)
          line_count++
      }
      if (line_count > entries.length + TOC_BLOAT_LINE_THRESHOLD)
        needs_compaction = true
    } catch {}
  }

  //Return statement
  return {
    needs_compaction,
    newest_change_mtime_ms,
    stale_count,
    stale_layers: Array.from(stale_layer_set).sort(),
    touched_absorbed,
  }
}


/**
 * Checks whether the compiled Hollinger Land Surface vector archive (`data/hollinger/land_surface_v1`)
 * is behind upstream `landarea/4.vectors/land_surface_*.geojson.gz`.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {{ newest_change_mtime_ms: number; stale: boolean }}
 */
function scanHollingerVectorFreshness (arg0_config_dir: string): {
  newest_change_mtime_ms: number
  stale: boolean
} {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let defines = FilepathDefines.get(config_dir)
  let out_root = path.join(defines.root_folders.l_hollinger_cache || path.join(defines.root_folders.l_data, 'hollinger'), 'land_surface_v1')
  let manifest_path = path.join(out_root, 'manifest.json')
  let src_dir = defines.root_folders.hollinger_vector

  //Guard clauses
  if (!fs.existsSync(manifest_path))
    return { newest_change_mtime_ms: 0, stale: false }
  if (!src_dir || !fs.existsSync(src_dir)) {
    let la_dir = defines.root_folders.hollinger_landarea
    if (la_dir) {
      let sibling = path.resolve(la_dir, '../4.vectors')
      if (fs.existsSync(sibling))
        src_dir = sibling
    }
  }
  if (!src_dir || !fs.existsSync(src_dir))
    return { newest_change_mtime_ms: 0, stale: false }

  //Function body
  try {
    let manifest = JSON.parse(fs.readFileSync(manifest_path, 'utf8'))
    let years: number[] = Array.isArray(manifest.years) ? manifest.years : []
    if (years.length === 0 || !manifest.source_sig)
      return { newest_change_mtime_ms: 0, stale: false }

    let { max_mtime_ms, sig } = computeHollingerVectorSourceSig(src_dir, years)
    let compiled_ms = manifest.compiled_at ? Date.parse(manifest.compiled_at) : 0
    if (sig !== manifest.source_sig && max_mtime_ms > compiled_ms + 1000)
      return { newest_change_mtime_ms: max_mtime_ms, stale: true }
  } catch {}

  //Return statement
  return { newest_change_mtime_ms: 0, stale: false }
}


/**
 * Evicts any stale legacy `.dvras` files in `data/raster_cache/pyramids/` whose source PNGs are newer on disk.
 *
 * @param {LayerRegistryCache} arg0_registry
 *
 * @returns {Promise<number>}
 */
async function evictStaleLegacyPyramidsAsync (arg0_registry: LayerRegistryCache): Promise<number> {
  //Convert from parameters
  let registry = arg0_registry

  //Guard clauses
  if (!fs.existsSync(PYRAMIDS_CACHE_DIR))
    return 0

  //Declare local instance variables
  let removed = 0

  //Function body
  try {
    let files = await fs.promises.readdir(PYRAMIDS_CACHE_DIR)
    for (let i = 0; i < files.length; i++) {
      let f = files[i]
      if (!f.endsWith('.dvras'))
        continue
      let fp = path.join(PYRAMIDS_CACHE_DIR, f)
      let hdr = await readDvrasDiskHeaderAsync(fp)
      if (!hdr) {
        await fs.promises.unlink(fp).catch(() => {})
        removed++
        continue
      }
      let m = f.match(/^(.+)_(-?\d+)_[0-9a-f]{16}\.dvras$/i)
      if (!m)
        continue
      let layer_id = m[1]
      let yr = m[2]
      let src_fp = registry.file_cache.get(`${layer_id}:${yr}`)
      if (src_fp && fs.existsSync(src_fp)) {
        let src_st = fs.statSync(src_fp)
        if (src_st.mtimeMs > hdr.source_mtime_ms + 1.0) {
          await fs.promises.unlink(fp).catch(() => {})
          removed++
        }
      }
    }
    if (removed > 0)
      clearRasterPyramidCaches()
  } catch {}

  //Return statement
  return removed
}


/**
 * Inspects all raster cache layers (`DVTP1`, `DVRS v2`, Hollinger vectors) for genuine upstream changes.
 *
 * @param {{ config_dir?: string; force?: boolean; registry?: LayerRegistryCache }} [arg0_options]
 *
 * @returns {RasterCacheFreshnessReport}
 */
export function checkRasterCachesFreshness (arg0_options?: {
  config_dir?: string
  force?: boolean
  registry?: LayerRegistryCache
}): RasterCacheFreshnessReport {
  //Convert from parameters
  let options = arg0_options || {}
  let config_dir = options.config_dir || path.join(PROJECT_ROOT, 'common')
  let force = Boolean(options.force)

  //Declare local instance variables
  let now_ms = Date.now()

  //Guard clauses
  if (
    !force &&
    cached_report &&
    cached_report.config_dir === config_dir &&
    (now_ms - last_check_ms) < CHECK_TTL_MS
  ) {
    return cached_report.report
  }

  //Function body
  let registry = options.registry || (monitor_registry_getter ? monitor_registry_getter() : loadAndParseLayers(config_dir))
  let defines = FilepathDefines.get(config_dir)
  let pack_dir = defines.root_folders.l_raster_packs || path.join(defines.root_folders.l_raster_cache, 'packs')

  let dvtp_res = scanTimelapsePacksFreshness(registry, pack_dir)
  let dvpk_res = scanRasterV2PackFreshness(registry)
  let vec_res = scanHollingerVectorFreshness(config_dir)

  let newest_change_mtime_ms = Math.max(
    dvtp_res.newest_change_mtime_ms,
    dvpk_res.newest_change_mtime_ms,
    vec_res.newest_change_mtime_ms
  )

  let is_fresh =
    dvtp_res.stale_layers.length === 0 &&
    dvpk_res.stale_count === 0 &&
    !dvpk_res.needs_compaction &&
    !vec_res.stale

  let report: RasterCacheFreshnessReport = {
    checked_at: new Date(now_ms).toISOString(),
    hollinger_vector_stale: vec_res.stale,
    is_fresh,
    needs_dvpk_compaction: dvpk_res.needs_compaction,
    newest_change_mtime_ms,
    stale_dvpk_count: dvpk_res.stale_count,
    stale_dvpk_layers: dvpk_res.stale_layers,
    stale_pyramids_removed: 0,
    stale_timelapse_layers: dvtp_res.stale_layers,
    touched_absorbed: dvtp_res.touched_absorbed + dvpk_res.touched_absorbed,
  }

  last_check_ms = now_ms
  cached_report = { config_dir, report }

  //Return statement
  return report
}


/**
 * Returns the latest raster cache freshness and background rebuild status.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {RasterCacheRefreshStatus}
 */
export function getRasterCacheRefreshStatus (arg0_config_dir?: string): RasterCacheRefreshStatus {
  //Convert from parameters
  let config_dir = arg0_config_dir || path.join(PROJECT_ROOT, 'common')

  //Declare local instance variables
  let report = (cached_report && cached_report.config_dir === config_dir)
    ? cached_report.report
    : checkRasterCachesFreshness({ config_dir })

  //Return statement
  return {
    ...report,
    active_step: active_step_desc,
    active_timelapse_layers: Array.from(active_timelapse_layers),
    compiling: Boolean(active_compile_promise),
    last_completed_at,
    last_error,
    waiting_settle: Boolean(settle_timer),
  }
}


/**
 * Registers a listener invoked whenever one or more raster caches complete background recompilation.
 *
 * @param {(arg0_ev: RasterCacheRefreshEvent) => void} arg0_listener
 *
 * @returns {() => void}
 */
export function registerRasterCacheRefreshListener (
  arg0_listener: (arg0_ev: RasterCacheRefreshEvent) => void
): () => void {
  //Convert from parameters
  let listener = arg0_listener

  //Function body
  refresh_listeners.add(listener)

  //Return statement
  return () => {
    refresh_listeners.delete(listener)
  }
}


/**
 * Spawns a single compiler script in an isolated below-normal priority child process.
 *
 * @param {string[]} arg0_args
 * @param {string} arg1_label
 * @param {boolean} arg2_below_normal
 *
 * @returns {Promise<void>}
 */
function runRasterCompilerSubprocessAsync (
  arg0_args: string[],
  arg1_label: string,
  arg2_below_normal: boolean
): Promise<void> {
  //Convert from parameters
  let args = arg0_args
  let below_normal = arg2_below_normal
  let label = arg1_label

  //Return statement
  return new Promise<void>((arg0_resolve, arg1_reject) => {
    let child = spawn(process.execPath, args, {
      cwd: PROJECT_ROOT,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (child.pid && below_normal) {
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL)
      } catch {}
    }

    let err_tail = ''
    let onChunk = (arg0_buf: Buffer, arg1_is_err: boolean) => {
      let text = arg0_buf.toString('utf8')
      if (arg1_is_err)
        err_tail = (err_tail + text).slice(-2000)
      let lines = text.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        let line = lines[i].trim()
        if (line)
          console.log(`[RasterAutoRefresh:${label}] ${line}`)
      }
    }

    child.stdout?.on('data', (arg0_b: Buffer) => onChunk(arg0_b, false))
    child.stderr?.on('data', (arg0_b: Buffer) => onChunk(arg0_b, true))
    child.once('error', (arg0_err) => arg1_reject(arg0_err))
    child.once('close', (arg0_code) => {
      if (arg0_code === 0)
        arg0_resolve()
      else
        arg1_reject(new Error(`${label} exited with code ${arg0_code}${err_tail ? `: ${err_tail.trim()}` : ''}`))
    })
  })
}


/**
 * Checks raster cache freshness and triggers non-blocking background rebuilds upon genuine upstream changes,
 * honouring the quiet-window settle delay so active multi-timestep pipelines finish writing first.
 *
 * @param {string} [arg0_reason='stale-check']
 * @param {{ config_dir?: string; force?: boolean; registry?: LayerRegistryCache; skip_settle?: boolean }} [arg1_options]
 *
 * @returns {RasterCacheRefreshStatus}
 */
export function ensureRasterCachesFreshness (
  arg0_reason?: string,
  arg1_options?: {
    config_dir?: string
    force?: boolean
    registry?: LayerRegistryCache
    skip_settle?: boolean
  }
): RasterCacheRefreshStatus {
  //Convert from parameters
  let options = arg1_options || {}
  let config_dir = options.config_dir || path.join(PROJECT_ROOT, 'common')
  let reason = arg0_reason || 'stale-check'

  //Guard clauses
  if (process.env.DATAVIEW_DISABLE_AUTO_COMPILE === '1')
    return getRasterCacheRefreshStatus(config_dir)

  let cfg = getRasterStreamingConfig()
  if (!cfg.auto_refresh_stale_caches && !options.force)
    return getRasterCacheRefreshStatus(config_dir)

  if (active_compile_promise) {
    if (options.force)
      pending_recheck = true
    return getRasterCacheRefreshStatus(config_dir)
  }

  //Function body
  let report = checkRasterCachesFreshness({
    config_dir,
    force: options.force,
    registry: options.registry,
  })

  if (report.is_fresh)
    return getRasterCacheRefreshStatus(config_dir)

  let cooldown_ok = options.force || (Date.now() - last_failed_ms) >= RETRY_COOLDOWN_MS
  if (!cooldown_ok)
    return getRasterCacheRefreshStatus(config_dir)

  //Quiet-window settle guard: wait until active Hollinger/SVEA batch writes stop advancing mtimes
  let settle_ms = options.skip_settle ? 0 : cfg.refresh_settle_ms
  let age_ms = report.newest_change_mtime_ms > 0 ? (Date.now() - report.newest_change_mtime_ms) : settle_ms
  if (settle_ms > 0 && age_ms >= 0 && age_ms < settle_ms) {
    if (!settle_timer) {
      let delay_ms = Math.max(500, Math.round(settle_ms - age_ms) + 250)
      settle_timer = setTimeout(() => {
        settle_timer = null
        ensureRasterCachesFreshness(`${reason}:settled`, {
          config_dir,
          force: true,
          registry: options.registry,
        })
      }, delay_ms)
      if (typeof settle_timer.unref === 'function')
        settle_timer.unref()
    }
    return getRasterCacheRefreshStatus(config_dir)
  }

  void triggerRasterCachesRefreshAsync({
    config_dir,
    reason,
    registry: options.registry,
  })

  //Return statement
  return getRasterCacheRefreshStatus(config_dir)
}


/**
 * Executes single-flight background compilation for all genuinely stale raster caches,
 * atomically swapping runtime handles/caches and notifying listeners upon completion.
 *
 * @param {{ config_dir?: string; reason?: string; registry?: LayerRegistryCache }} [arg0_options]
 *
 * @returns {Promise<RasterCacheRefreshStatus>}
 */
export function triggerRasterCachesRefreshAsync (arg0_options?: {
  config_dir?: string
  reason?: string
  registry?: LayerRegistryCache
}): Promise<RasterCacheRefreshStatus> {
  //Convert from parameters
  let options = arg0_options || {}
  let config_dir = options.config_dir || path.join(PROJECT_ROOT, 'common')
  let reason = options.reason || 'auto-refresh'

  //Guard clauses
  if (active_compile_promise) {
    pending_recheck = true
    return active_compile_promise
  }

  let registry = options.registry || (monitor_registry_getter ? monitor_registry_getter() : loadAndParseLayers(config_dir))
  let report = checkRasterCachesFreshness({ config_dir, force: true, registry })
  if (report.is_fresh)
    return Promise.resolve(getRasterCacheRefreshStatus(config_dir))

  let limits = getOptimisationConfig().config.resource_limits || DEFAULT_RESOURCE_LIMITS_CONFIG
  let heap_mb = Math.max(4096, limits.compiler_max_heap_mb ?? 8192)
  let below_normal = limits.compiler_below_normal_priority !== false

  for (let i = 0; i < report.stale_timelapse_layers.length; i++)
    active_timelapse_layers.add(report.stale_timelapse_layers[i])

  console.log(
    `[RasterAutoRefresh] Genuine upstream change detected (reason=${reason}): ` +
    `dvtp=[${report.stale_timelapse_layers.join(',') || 'none'}], ` +
    `dvpk_stale=${report.stale_dvpk_count} (compact=${report.needs_dvpk_compaction}), ` +
    `hollinger_vector=${report.hollinger_vector_stale}. Rebuilding in background...`
  )

  active_compile_promise = (async () => {
    let rebuilt_timelapse_layers: string[] = []
    let rebuilt_dvpk = false
    let hollinger_vector_rebuilt = false

    try {
      //1. Evict any stale legacy .dvras pyramid files immediately
      let removed_pyrs = await evictStaleLegacyPyramidsAsync(registry)
      if (removed_pyrs > 0)
        console.log(`[RasterAutoRefresh] Evicted ${removed_pyrs} stale legacy .dvras pyramid file(s).`)

      //2. Rebuild genuinely stale DVTP1 timelapse packs (fastest user-visible path: ~5-15 s)
      if (report.stale_timelapse_layers.length > 0) {
        let dvtp_script = path.join(PROJECT_ROOT, 'scripts', 'compile_timelapse_raster_packs.ts')
        if (fs.existsSync(dvtp_script)) {
          active_step_desc = `timelapse packs [${report.stale_timelapse_layers.join(',')}]`
          await waitForBackgroundIoSlotAsync()
          await runRasterCompilerSubprocessAsync(
            [
              `--max-old-space-size=${heap_mb}`,
              dvtp_script,
              `--layers=${report.stale_timelapse_layers.join(',')}`,
            ],
            'DVTP1',
            below_normal
          )
          closeAllTimelapsePacks()
          rebuilt_timelapse_layers = [...report.stale_timelapse_layers]
        }
      }

      //3. Prune genuinely stale DVRS v2 entries, refresh prewarm frames, and compact .dvpk
      if (report.stale_dvpk_count > 0 || report.needs_dvpk_compaction) {
        let dvpk_script = path.join(PROJECT_ROOT, 'scripts', 'compile_raster_packs.ts')
        if (fs.existsSync(dvpk_script)) {
          active_step_desc = `DVRS v2 pack (${report.stale_dvpk_count} stale)`
          await waitForBackgroundIoSlotAsync()
          await runRasterCompilerSubprocessAsync(
            [`--max-old-space-size=${heap_mb}`, dvpk_script, '--prune-stale'],
            'DVRSv2',
            below_normal
          )
          clearRasterV2RamCache()
          ensureRasterPackLoaded()
          rebuilt_dvpk = true
        }
      }

      //4. Rebuild Hollinger Land Surface vector archive if upstream 4.vectors changed
      if (report.hollinger_vector_stale) {
        let vec_script = path.join(PROJECT_ROOT, 'scripts', 'compile_hollinger_vector.ts')
        if (fs.existsSync(vec_script)) {
          active_step_desc = 'Hollinger land-surface vectors'
          await waitForBackgroundIoSlotAsync()
          await runRasterCompilerSubprocessAsync(
            [`--max-old-space-size=${heap_mb}`, vec_script],
            'HollingerVector',
            below_normal
          )
          clearHollingerVectorStore()
          void prewarmHollingerVectorAsync().catch(() => {})
          hollinger_vector_rebuilt = true
        }
      }

      last_completed_at = new Date().toISOString()
      last_error = null
      cached_report = null
      last_check_ms = 0

      let ev: RasterCacheRefreshEvent = {
        hollinger_vector_rebuilt,
        reason,
        rebuilt_dvpk,
        rebuilt_timelapse_layers,
        timestamp: Date.now(),
      }
      for (let listener of refresh_listeners) {
        try {
          listener(ev)
        } catch {}
      }

      console.log(`[RasterAutoRefresh] Background raster cache refresh complete (${reason}).`)
    } catch (arg0_err: any) {
      last_failed_ms = Date.now()
      last_error = arg0_err?.message || String(arg0_err)
      console.error('[RasterAutoRefresh] Background rebuild failed:', last_error)
    } finally {
      active_compile_promise = null
      active_step_desc = null
      active_timelapse_layers.clear()
      if (pending_recheck) {
        pending_recheck = false
        let recheck_timer = setTimeout(() => {
          ensureRasterCachesFreshness('post-compile-recheck', { config_dir, force: true })
        }, 1500)
        if (typeof recheck_timer.unref === 'function')
          recheck_timer.unref()
      }
    }

    return getRasterCacheRefreshStatus(config_dir)
  })()

  //Return statement
  return active_compile_promise
}


/**
 * Starts the idempotent startup and periodic background upstream-change monitor for all raster caches.
 *
 * @param {string} arg0_config_dir
 * @param {() => LayerRegistryCache} [arg1_registry_getter]
 *
 * @returns {() => void}
 */
export function startRasterPackRefreshMonitor (
  arg0_config_dir?: string,
  arg1_registry_getter?: () => LayerRegistryCache
): () => void {
  //Guard clauses
  if (monitor_started && monitor_cleanup)
    return monitor_cleanup

  //Convert from parameters
  let config_dir = arg0_config_dir || path.join(PROJECT_ROOT, 'common')
  monitor_registry_getter = arg1_registry_getter || null

  //Declare local instance variables
  let cfg = getRasterStreamingConfig()
  let interval_ms = Math.max(10000, cfg.refresh_check_interval_ms)

  //Function body
  monitor_started = true

  let boot_timer = setTimeout(() => {
    void (async () => {
      try {
        await waitForBackgroundIoSlotAsync()
        ensureRasterCachesFreshness('boot-freshness-check', { config_dir })
      } catch (arg0_err) {
        console.warn('[RasterAutoRefresh] Boot freshness check error:', arg0_err)
      }
    })()
  }, 5500)
  if (typeof boot_timer.unref === 'function')
    boot_timer.unref()

  let periodic_timer: NodeJS.Timeout | null = null
  if (cfg.refresh_check_interval_ms > 0) {
    periodic_timer = setInterval(() => {
      ensureRasterCachesFreshness('periodic-monitor', { config_dir })
    }, interval_ms)
    if (typeof periodic_timer.unref === 'function')
      periodic_timer.unref()
  }

  monitor_cleanup = () => {
    clearTimeout(boot_timer)
    if (periodic_timer)
      clearInterval(periodic_timer)
    if (settle_timer) {
      clearTimeout(settle_timer)
      settle_timer = null
    }
    monitor_started = false
    monitor_cleanup = null
  }

  //Return statement
  return monitor_cleanup
}
