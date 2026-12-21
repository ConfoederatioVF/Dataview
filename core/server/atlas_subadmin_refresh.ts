import { spawn } from 'node:child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { DEFAULT_ATLAS_SUBADMIN_SCALING_CONFIG, DEFAULT_RESOURCE_LIMITS_CONFIG, getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import {
  clearSubadminBinaryStore,
  closeAdm0EntityDetailFds,
  closeSubadminFileHandles,
  getSubadminV3Root,
  prewarmSubadminV3Async,
  type SubadminArchiveLevel,
} from './atlas_subadmin_store.ts'
import { FilepathDefines } from './filepath_defines.ts'
import { waitForBackgroundIoSlotAsync } from './server_io_priority.ts'

export interface SubadminFreshnessReport {
  is_fresh: boolean
  manifest_sig: string
  missing_levels: SubadminArchiveLevel[]
  reasons: string[]
  sources_stale: boolean
  stale_levels: SubadminArchiveLevel[]
}

export interface SubadminRefreshStatus extends SubadminFreshnessReport {
  active_levels: SubadminArchiveLevel[]
  compiling: boolean
  last_completed_at: string | null
  last_error: string | null
}

export interface SubadminRefreshEvent {
  levels: string[]
  manifest_sig: string
  reason: string
}

let ALL_SUBADMIN_LEVELS: SubadminArchiveLevel[] = ['adm0_defacto', 'adm0_dejure', 'adm1', 'adm2', 'adm3']
let DEFAULT_LOD_TOLERANCES: [number, number, number, number] = [0.14, 0.045, 0.008, 0.0008]
let DEFAULT_LOD_SKERRIES: [number, number, number, number] = [0.15, 0.04, 0.008, 0.001]

let active_compile_promise: Promise<SubadminRefreshStatus> | null = null
let active_levels: SubadminArchiveLevel[] = []
let cached_report: SubadminFreshnessReport | null = null
let last_applied_manifest_sig = ''
let last_check_ms = 0
let last_completed_at: string | null = null
let last_error: string | null = null
let last_failed_ms = 0
let last_manifest_sig_check_ms = 0
let last_manifest_sig_value = ''
let monitor_cleanup: (() => void) | null = null
let monitor_started = false
let pending_recheck = false
let refresh_listeners = new Set<(arg0_info: SubadminRefreshEvent) => void>()
let runtime_reloaders = new Set<() => void | Promise<void>>()

/**
 * Compares two 4-element numeric LOD arrays with floating-point tolerance.
 *
 * @param {number[] | undefined} arg0_a
 * @param {number[] | undefined} arg1_b
 *
 * @returns {boolean}
 */
function arraysNearlyEqual (arg0_a: number[] | undefined, arg1_b: number[] | undefined): boolean {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b

  //Guard clauses
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 4 || b.length < 4)
    return false

  //Function body
  for (let i = 0; i < 4; i++) {
    if (Math.abs(Number(a[i]) - Number(b[i])) > 1e-7)
      return false
  }

  //Return statement
  return true
}

/**
 * Computes `{ mtime_ms, size }` for an existing filesystem file, or `null` when absent.
 *
 * @param {string | undefined} arg0_file_path
 *
 * @returns {{ mtime_ms: number; size: number } | null}
 */
function readFileSig (arg0_file_path?: string): { mtime_ms: number; size: number } | null {
  //Convert from parameters
  let file_path = arg0_file_path

  //Guard clauses
  if (!file_path || !fs.existsSync(file_path))
    return null

  //Function body
  try {
    let st = fs.statSync(file_path)
    //Return statement
    return {
      mtime_ms: st.mtimeMs,
      size: st.size,
    }
  } catch {
    //Return statement
    return null
  }
}

/**
 * Verifies whether a source file signature matches its recorded manifest entry.
 *
 * @param {string | undefined} arg0_file_path
 * @param {any} arg1_manifest
 *
 * @returns {boolean}
 */
function doesFileMatchManifest (arg0_file_path: string | undefined, arg1_manifest: any): boolean {
  //Convert from parameters
  let file_path = arg0_file_path
  let manifest = arg1_manifest

  //Declare local instance variables
  let base: string
  let sig = readFileSig(file_path)

  //Guard clauses
  if (!file_path || !sig || !manifest)
    return false

  //Function body
  base = path.basename(file_path)
  if (manifest.file_sigs && manifest.file_sigs[base]) {
    let rec = manifest.file_sigs[base]
    return rec.size === sig.size && Math.abs(Math.round(rec.mtime_ms) - Math.round(sig.mtime_ms)) <= 2
  }
  if (manifest.mtimes && manifest.mtimes[base] !== undefined)
    return Math.abs(Math.round(Number(manifest.mtimes[base])) - Math.round(sig.mtime_ms)) <= 2

  //Return statement
  return false
}

/**
 * Checks whether all compiled DVSB archive files required for a subadmin level exist on disk.
 *
 * @param {string} arg0_v3_root
 * @param {SubadminArchiveLevel} arg1_level
 *
 * @returns {boolean}
 */
function hasCompiledLevelFiles (arg0_v3_root: string, arg1_level: SubadminArchiveLevel): boolean {
  //Convert from parameters
  let level = arg1_level
  let v3_root = arg0_v3_root

  //Declare local instance variables
  let lvl_dir = path.join(v3_root, level)
  let required_files = ['meta.dvsb', 'geom_lod0.dvsb', 'geom_lod1.dvsb', 'geom_lod2.dvsb', 'geom_lod3.dvsb']

  //Function body
  if (level === 'adm0_defacto' || level === 'adm0_dejure')
    required_files.push('entity_details.dvsb')

  for (let i = 0; i < required_files.length; i++) {
    if (!fs.existsSync(path.join(lvl_dir, required_files[i])))
      return false
  }

  //Return statement
  return true
}

/**
 * Reloads server subadmin binary stores, clears dependent caches, re-prewarms v3 stores, and notifies listeners.
 *
 * @param {string} arg0_reason
 * @param {string[]} [arg1_levels]
 *
 * @returns {Promise<void>}
 */
async function reloadSubadminRuntimeCaches (arg0_reason: string, arg1_levels?: string[]): Promise<void> {
  //Convert from parameters
  let levels = arg1_levels || ALL_SUBADMIN_LEVELS
  let reason = arg0_reason

  //Declare local instance variables
  let next_sig = getSubadminManifestSignature(true)

  //Function body
  clearSubadminBinaryStore()
  for (let reloader of runtime_reloaders) {
    try {
      await reloader()
    } catch (arg0_err) {
      console.warn('[SubadminAutoRefresh] Runtime reloader error:', arg0_err)
    }
  }

  last_applied_manifest_sig = next_sig
  cached_report = null
  last_check_ms = 0
  checkSubadminFreshness({ force: true })

  void prewarmSubadminV3Async()

  let event_payload: SubadminRefreshEvent = {
    levels: [...levels],
    manifest_sig: next_sig,
    reason,
  }
  for (let listener of refresh_listeners) {
    try {
      listener(event_payload)
    } catch {}
  }
}

/**
 * Checks compiled `subadmin_v3` archive freshness against `.naissance` inputs, `*_subadmin_sources.json`,
 * `states.json`, and LOD simplification tolerances using a fast TTL check unless forced.
 *
 * @param {{ force?: boolean }} [arg0_options]
 *
 * @returns {SubadminFreshnessReport}
 */
export function checkSubadminFreshness (arg0_options?: { force?: boolean }): SubadminFreshnessReport {
  //Convert from parameters
  let options = arg0_options || {}

  //Declare local instance variables
  let atlas_dir: string
  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling || DEFAULT_ATLAS_SUBADMIN_SCALING_CONFIG
  let current_sig = getSubadminManifestSignature(Boolean(options.force))
  let defines = FilepathDefines.get()
  let globe_deg = cfg.globe_subdivision_deg ?? DEFAULT_ATLAS_SUBADMIN_SCALING_CONFIG.globe_subdivision_deg
  let manifest: any = null
  let manifest_path: string
  let missing_levels: SubadminArchiveLevel[] = []
  let now_ms = Date.now()
  let reasons: string[] = []
  let sources_stale = false
  let stale_levels: SubadminArchiveLevel[] = []
  let ttl_ms = cfg.source_mtime_ttl_ms ?? DEFAULT_ATLAS_SUBADMIN_SCALING_CONFIG.source_mtime_ttl_ms
  let v3_root = getSubadminV3Root()

  //Guard clauses
  if (!active_compile_promise) {
    if (last_applied_manifest_sig && last_applied_manifest_sig !== 'missing' && current_sig === 'missing') {
      //Cache directory was deleted externally while server was running; immediately evict stale RAM/LRU handles
      last_applied_manifest_sig = 'missing'
      cached_report = null
      clearSubadminBinaryStore()
      void reloadSubadminRuntimeCaches('external-cache-deleted')
    } else if (last_applied_manifest_sig && current_sig !== 'missing' && current_sig !== last_applied_manifest_sig) {
      //Manifest appeared after missing state or changed externally; clear RAM store synchronously so this request sees v3 immediately
      last_applied_manifest_sig = current_sig
      cached_report = null
      clearSubadminBinaryStore()
      void reloadSubadminRuntimeCaches('external-manifest-update')
    }
  }
  if (!options.force && cached_report && cached_report.manifest_sig === current_sig && (now_ms - last_check_ms) < ttl_ms)
    return cached_report

  //Function body
  last_check_ms = now_ms
  if (!last_applied_manifest_sig)
    last_applied_manifest_sig = current_sig

  atlas_dir = defines.root_folders.l_atlas
  manifest_path = path.join(v3_root, 'manifest.json')
  if (fs.existsSync(manifest_path)) {
    try {
      let parsed = JSON.parse(fs.readFileSync(manifest_path, 'utf8'))
      if (parsed && parsed.version === 3)
        manifest = parsed
    } catch {
      manifest = null
    }
  }

  let skerry_lods = (Array.isArray(cfg.lod_skerry_deg) && cfg.lod_skerry_deg.length >= 4) ? cfg.lod_skerry_deg : DEFAULT_LOD_SKERRIES
  let tol_lods = (Array.isArray(cfg.lod_simplify_deg) && cfg.lod_simplify_deg.length >= 4) ? cfg.lod_simplify_deg : DEFAULT_LOD_TOLERANCES

  let checkLodParamsMatch = (arg0_lvl: SubadminArchiveLevel): boolean => {
    if (!manifest)
      return false
    let lvl_meta = manifest.levels?.[arg0_lvl]
    let m_globe = lvl_meta?.globe_subdivision_deg ?? manifest.globe_subdivision_deg
    let m_skerry = lvl_meta?.skerry_lods ?? manifest.skerry_lods
    let m_tol = lvl_meta?.tol_lods ?? manifest.tol_lods
    if (m_globe !== undefined && m_globe !== globe_deg)
      return false
    if (m_skerry && !arraysNearlyEqual(m_skerry, skerry_lods))
      return false
    if (m_tol && !arraysNearlyEqual(m_tol, tol_lods))
      return false
    return true
  }

  //Check ADM0..ADM2 single-source levels
  let single_levels: Array<{ file_path?: string; level: SubadminArchiveLevel }> = [
    { file_path: defines.filepaths.atlas_defacto, level: 'adm0_defacto' },
    { file_path: defines.filepaths.atlas_dejure, level: 'adm0_dejure' },
    { file_path: defines.filepaths.atlas_adm1, level: 'adm1' },
    { file_path: defines.filepaths.atlas_adm2, level: 'adm2' },
  ]
  for (let i = 0; i < single_levels.length; i++) {
    let spec = single_levels[i]
    if (!spec.file_path || !fs.existsSync(spec.file_path))
      continue
    if (!hasCompiledLevelFiles(v3_root, spec.level)) {
      missing_levels.push(spec.level)
      reasons.push(`${spec.level}:archive_missing`)
      continue
    }
    if (!manifest) {
      stale_levels.push(spec.level)
      reasons.push(`${spec.level}:manifest_missing`)
      continue
    }
    if (!doesFileMatchManifest(spec.file_path, manifest)) {
      stale_levels.push(spec.level)
      reasons.push(`${spec.level}:source_modified(${path.basename(spec.file_path)})`)
      continue
    }
    if ((spec.level === 'adm0_defacto' || spec.level === 'adm0_dejure') && manifest.states_sig && defines.filepaths.atlas_states) {
      let cur_states = readFileSig(defines.filepaths.atlas_states)
      if (cur_states && (cur_states.size !== manifest.states_sig.size || Math.round(cur_states.mtime_ms) !== Math.round(manifest.states_sig.mtime_ms))) {
        stale_levels.push(spec.level)
        reasons.push(`${spec.level}:states_modified`)
        continue
      }
    }
    if (!checkLodParamsMatch(spec.level)) {
      stale_levels.push(spec.level)
      reasons.push(`${spec.level}:lod_config_changed`)
    }
  }

  //Check ADM3 multi-macroregion files
  let adm3_files = fs.existsSync(atlas_dir)
    ? fs.readdirSync(atlas_dir).filter((arg0_f) => /^atlas_adm3_.+\.naissance$/.test(arg0_f)).sort()
    : []
  if (adm3_files.length > 0) {
    if (!hasCompiledLevelFiles(v3_root, 'adm3')) {
      missing_levels.push('adm3')
      reasons.push('adm3:archive_missing')
    } else if (!manifest) {
      stale_levels.push('adm3')
      reasons.push('adm3:manifest_missing')
    } else {
      let adm3_stale = false
      for (let i = 0; i < adm3_files.length; i++) {
        let fp = path.join(atlas_dir, adm3_files[i])
        if (!doesFileMatchManifest(fp, manifest)) {
          stale_levels.push('adm3')
          reasons.push(`adm3:source_modified(${adm3_files[i]})`)
          adm3_stale = true
          break
        }
      }
      if (!adm3_stale) {
        let cur_set = new Set(adm3_files)
        let known_keys = Object.keys(manifest.file_sigs || manifest.mtimes || {})
        for (let i = 0; i < known_keys.length; i++) {
          let k = known_keys[i]
          if (/^atlas_adm3_.+\.naissance$/.test(k) && !cur_set.has(k)) {
            stale_levels.push('adm3')
            reasons.push(`adm3:source_removed(${k})`)
            adm3_stale = true
            break
          }
        }
      }
      if (!adm3_stale && !checkLodParamsMatch('adm3')) {
        stale_levels.push('adm3')
        reasons.push('adm3:lod_config_changed')
      }
    }
  }

  //Check *_subadmin_sources.json freshness
  let src_files = fs.existsSync(atlas_dir)
    ? fs.readdirSync(atlas_dir).filter((arg0_f) => arg0_f.endsWith('_subadmin_sources.json')).sort()
    : []
  if (src_files.length > 0) {
    let v3_sources_fp = path.join(v3_root, 'subadmin_sources.json')
    if (!fs.existsSync(v3_sources_fp)) {
      sources_stale = true
      reasons.push('sources:merged_missing')
    } else if (manifest) {
      for (let i = 0; i < src_files.length; i++) {
        if (!doesFileMatchManifest(path.join(atlas_dir, src_files[i]), manifest)) {
          sources_stale = true
          reasons.push(`sources:modified(${src_files[i]})`)
          break
        }
      }
      if (!sources_stale) {
        let cur_src_set = new Set(src_files)
        let known_keys = Object.keys(manifest.file_sigs || manifest.mtimes || {})
        for (let i = 0; i < known_keys.length; i++) {
          let k = known_keys[i]
          if (k.endsWith('_subadmin_sources.json') && !cur_src_set.has(k)) {
            sources_stale = true
            reasons.push(`sources:removed(${k})`)
            break
          }
        }
      }
    }
  }

  let report: SubadminFreshnessReport = {
    is_fresh: missing_levels.length === 0 && stale_levels.length === 0 && !sources_stale,
    manifest_sig: current_sig,
    missing_levels,
    reasons,
    sources_stale,
    stale_levels,
  }
  cached_report = report

  //Return statement
  return report
}

/**
 * Ensures subadmin archives are fresh, automatically scheduling non-blocking background recompilation when stale or missing.
 *
 * @param {string} [arg0_dataset]
 * @param {{ force?: boolean }} [arg1_options]
 *
 * @returns {SubadminRefreshStatus}
 */
export function ensureSubadminFreshness (
  arg0_dataset?: string,
  arg1_options?: { force?: boolean }
): SubadminRefreshStatus {
  //Convert from parameters
  let dataset = arg0_dataset
  let options = arg1_options || {}

  //Declare local instance variables
  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling || DEFAULT_ATLAS_SUBADMIN_SCALING_CONFIG
  let report = checkSubadminFreshness({ force: options.force })

  //Function body
  if (
    !report.is_fresh &&
    cfg.auto_refresh_stale_caches !== false &&
    process.env.DATAVIEW_DISABLE_AUTO_COMPILE !== '1'
  ) {
    let cooldown_ok = options.force || (Date.now() - last_failed_ms) >= 30000
    if (!active_compile_promise && cooldown_ok) {
      void triggerSubadminRefreshAsync({
        force: options.force,
        reason: dataset || 'stale-check',
      })
    }
  }

  //Return statement
  return getSubadminRefreshStatus()
}

/**
 * Computes a compact filesystem signature (`size:mtimeMs`) for `data/atlas/cache/subadmin_v3/manifest.json`,
 * cached for 2 s on hot paths to eliminate redundant per-request NTFS `statSync` calls.
 *
 * @param {boolean} [arg0_force=false]
 *
 * @returns {string}
 */
export function getSubadminManifestSignature (arg0_force: boolean = false): string {
  let now_ms = Date.now()
  if (!arg0_force && last_manifest_sig_value && (now_ms - last_manifest_sig_check_ms) < 2000)
    return last_manifest_sig_value

  //Declare local instance variables
  let manifest_fp = path.join(getSubadminV3Root(), 'manifest.json')
  let sig = readFileSig(manifest_fp)
  let computed = sig ? `${sig.size}:${Math.round(sig.mtime_ms)}` : 'missing'
  last_manifest_sig_check_ms = now_ms
  last_manifest_sig_value = computed

  //Return statement
  return computed
}

/**
 * Returns the current subadmin cache freshness report alongside active background compilation state.
 *
 * @returns {SubadminRefreshStatus}
 */
export function getSubadminRefreshStatus (): SubadminRefreshStatus {
  //Declare local instance variables
  let report = cached_report || checkSubadminFreshness()

  //Return statement
  return {
    ...report,
    active_levels: [...active_levels],
    compiling: Boolean(active_compile_promise),
    last_completed_at,
    last_error,
  }
}

/**
 * Registers a callback invoked whenever stale or newly compiled subadmin caches are swapped into RAM.
 *
 * @param {(arg0_info: SubadminRefreshEvent) => void} arg0_listener
 *
 * @returns {() => void} Unsubscribe callback.
 */
export function registerSubadminRefreshListener (
  arg0_listener: (arg0_info: SubadminRefreshEvent) => void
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
 * Registers a runtime cache clearer/prewarmer hook executed when compiled subadmin archives swap on disk.
 *
 * @param {() => void | Promise<void>} arg0_reloader
 *
 * @returns {() => void} Unsubscribe callback.
 */
export function registerSubadminRuntimeReloader (arg0_reloader: () => void | Promise<void>): () => void {
  //Convert from parameters
  let reloader = arg0_reloader

  //Function body
  runtime_reloaders.add(reloader)

  //Return statement
  return () => {
    runtime_reloaders.delete(reloader)
  }
}

/**
 * Starts the idempotent startup check, prewarm, and periodic background freshness monitor for `subadmin_v3`.
 *
 * @returns {() => void} Cleanup callback cancelling timers.
 */
export function startSubadminRefreshMonitor (): () => void {
  //Guard clauses
  if (monitor_started && monitor_cleanup)
    return monitor_cleanup

  //Declare local instance variables
  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling || DEFAULT_ATLAS_SUBADMIN_SCALING_CONFIG
  let interval_ms = Math.max(10000, cfg.refresh_check_interval_ms ?? DEFAULT_ATLAS_SUBADMIN_SCALING_CONFIG.refresh_check_interval_ms)
  let periodic_timer: NodeJS.Timeout | null = null

  //Function body
  monitor_started = true

  let boot_timer = setTimeout(() => {
    void (async () => {
      try {
        await waitForBackgroundIoSlotAsync()
        let report = checkSubadminFreshness({ force: true })
        if (
          !report.is_fresh &&
          cfg.auto_refresh_stale_caches !== false &&
          process.env.DATAVIEW_DISABLE_AUTO_COMPILE !== '1'
        ) {
          void triggerSubadminRefreshAsync({ force: true, reason: 'boot-freshness-check' })
        }
      } catch (arg0_err) {
        console.warn('[SubadminAutoRefresh] Boot freshness check error:', arg0_err)
      }
    })()
  }, 1800)
  if (typeof boot_timer.unref === 'function')
    boot_timer.unref()

  if ((cfg.refresh_check_interval_ms ?? 60000) > 0) {
    periodic_timer = setInterval(() => {
      ensureSubadminFreshness('periodic-monitor')
    }, interval_ms)
    if (typeof periodic_timer.unref === 'function')
      periodic_timer.unref()
  }

  monitor_cleanup = () => {
    clearTimeout(boot_timer)
    if (periodic_timer)
      clearInterval(periodic_timer)
    monitor_started = false
    monitor_cleanup = null
  }

  //Return statement
  return monitor_cleanup
}

/**
 * Spawns an isolated, single-flight background child process to compile stale or missing `subadmin_v3` levels,
 * then atomically swaps runtime caches and broadcasts updates upon completion.
 *
 * @param {{ force?: boolean; levels?: SubadminArchiveLevel[]; reason?: string }} [arg0_options]
 *
 * @returns {Promise<SubadminRefreshStatus>}
 */
export function triggerSubadminRefreshAsync (arg0_options?: {
  force?: boolean
  levels?: SubadminArchiveLevel[]
  reason?: string
}): Promise<SubadminRefreshStatus> {
  //Convert from parameters
  let options = arg0_options || {}

  //Guard clauses
  if (active_compile_promise) {
    pending_recheck = true
    return active_compile_promise
  }

  //Declare local instance variables
  let cfg = getOptimisationConfig().config.atlas_subadmin_scaling || DEFAULT_ATLAS_SUBADMIN_SCALING_CONFIG
  let dirty_set = new Set<SubadminArchiveLevel>()
  let limits = getOptimisationConfig().config.resource_limits || DEFAULT_RESOURCE_LIMITS_CONFIG
  let project_root = FilepathDefines.getProjectRoot()
  let reason = options.reason || 'manual'
  let report = checkSubadminFreshness({ force: true })
  let script_path = path.join(project_root, 'scripts', 'compile_atlas_subadmin.ts')

  //Function body
  for (let i = 0; i < report.missing_levels.length; i++)
    dirty_set.add(report.missing_levels[i])
  for (let i = 0; i < report.stale_levels.length; i++)
    dirty_set.add(report.stale_levels[i])

  let dirty_levels: SubadminArchiveLevel[]
  if (Array.isArray(options.levels) && options.levels.length > 0) {
    dirty_levels = options.levels
  } else {
    dirty_levels = ALL_SUBADMIN_LEVELS.filter((arg0_l) => dirty_set.has(arg0_l))
  }

  if (dirty_levels.length === 0 && !report.sources_stale)
    return Promise.resolve(getSubadminRefreshStatus())

  if (!fs.existsSync(script_path)) {
    last_error = `Missing compiler script at ${script_path}`
    last_failed_ms = Date.now()
    return Promise.resolve(getSubadminRefreshStatus())
  }

  active_levels = dirty_levels.length > 0 ? [...dirty_levels] : []
  closeSubadminFileHandles(dirty_levels)
  if (dirty_levels.includes('adm0_defacto') || dirty_levels.includes('adm0_dejure'))
    closeAdm0EntityDetailFds()

  let heap_mb = dirty_levels.length === 0
    ? 4096
    : Math.max(8192, limits.compiler_max_heap_mb ?? 8192)
  let spawn_args = dirty_levels.length === 0
    ? [`--max-old-space-size=${heap_mb}`, script_path, '--sources-only']
    : [
      `--max-old-space-size=${heap_mb}`,
      script_path,
      `--levels=${dirty_levels.join(',')}`,
      `--concurrency=${Math.max(1, cfg.compile_concurrency ?? 8)}`,
      '--below-normal',
    ]

  let mode_desc = dirty_levels.length > 0 ? dirty_levels.join(',') : 'sources-only'
  console.log(`[SubadminAutoRefresh] Compiling subadmin_v3 (${mode_desc}; reason=${reason}; details=${report.reasons.join(', ')})`)

  active_compile_promise = (async () => {
    try {
      await new Promise<void>((arg0_resolve, arg1_reject) => {
        let child = spawn(process.execPath, spawn_args, {
          cwd: project_root,
          env: { ...process.env },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        if (child.pid && limits.compiler_below_normal_priority !== false) {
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
              console.log(`[SubadminCompile] ${line}`)
          }
        }
        child.stdout?.on('data', (arg0_b: Buffer) => onChunk(arg0_b, false))
        child.stderr?.on('data', (arg0_b: Buffer) => onChunk(arg0_b, true))
        child.once('error', (arg0_err) => arg1_reject(arg0_err))
        child.once('close', (arg0_code) => {
          if (arg0_code === 0)
            arg0_resolve()
          else
            arg1_reject(new Error(`compile_atlas_subadmin exited with code ${arg0_code}${err_tail ? `: ${err_tail.trim()}` : ''}`))
        })
      })

      last_completed_at = new Date().toISOString()
      last_error = null
      await reloadSubadminRuntimeCaches(reason, dirty_levels.length > 0 ? dirty_levels : ['sources'])
      console.log(`[SubadminAutoRefresh] Refreshed subadmin_v3 caches (${mode_desc}) successfully.`)
    } catch (arg0_err: any) {
      last_failed_ms = Date.now()
      last_error = arg0_err?.message || String(arg0_err)
      console.error('[SubadminAutoRefresh] Background compilation failed:', last_error)
    } finally {
      active_compile_promise = null
      active_levels = []
      if (pending_recheck) {
        pending_recheck = false
        let recheck_timer = setTimeout(() => {
          void ensureSubadminFreshness('post-compile-recheck', { force: true })
        }, 500)
        if (typeof recheck_timer.unref === 'function')
          recheck_timer.unref()
      }
    }

    return getSubadminRefreshStatus()
  })()

  //Return statement
  return active_compile_promise
}
