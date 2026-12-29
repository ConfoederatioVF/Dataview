/**
 * Automatic upstream freshness monitor and non-blocking background recompilation manager
 * for Graph Overlay caches (`world` and all regional presets).
 *
 * Monitors Atlas `subadmin_v3` archives, Stadestér binary stores, core economic/demographic/sector
 * rasters and cubes, Natural Earth geometries, and `common/overlay_graph/*.json5` configs.
 * When upstream changes are detected, existing on-disk & in-memory caches continue serving
 * uninterrupted while targeted background child processes recompile stale caches atomically,
 * swapping to the new caches and broadcasting live update events immediately upon completion.
 *
 * @module core/server/overlay_graph_refresh
 */

import { spawn } from 'node:child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { DEFAULT_RESOURCE_LIMITS_CONFIG, getOptimisationConfig } from '../../common/optimisation/optimisation.ts'
import type { OverlayGraphRegionPresetId } from '../framework/geopng/types.ts'
import { getSubadminRefreshStatus } from './atlas_subadmin_refresh.ts'
import { loadOverlayGraphPrebakeSettings } from './overlay_graph_compiler.ts'
import { clearRegionalMaskCaches } from './overlay_graph_region_mask.ts'
import { clearStatisticalRegionsServerCache } from './overlay_graph_statistical_regions.ts'
import {
  collectUpstreamSnapshot,
  computeTargetUpstreamSig,
  loadRefreshManifest,
  type OverlayGraphCacheTargetKind,
  readFileStatSig,
  resolveActiveRegionIds,
  resolveCacheFilePath,
  saveRefreshManifest,
} from './overlay_graph_upstream_signatures.ts'
import { waitForBackgroundIoSlotAsync } from './server_io_priority.ts'

export type { OverlayGraphCacheTargetKind }

export interface OverlayGraphStaleTarget {
  cache_path: string
  kind: OverlayGraphCacheTargetKind
  reason: string
  region: OverlayGraphRegionPresetId
  upstream_sig: string
}

export interface OverlayGraphFreshnessReport {
  checked_at: string
  is_fresh: boolean
  missing_targets: OverlayGraphStaleTarget[]
  stale_targets: OverlayGraphStaleTarget[]
}

export interface OverlayGraphRefreshStatus extends OverlayGraphFreshnessReport {
  active_step: string | null
  compiling: boolean
  last_completed_at: string | null
  last_error: string | null
}

export interface OverlayGraphRefreshEvent {
  reason: string
  rebuilt_targets: Array<{ kind: OverlayGraphCacheTargetKind; region: OverlayGraphRegionPresetId }>
  timestamp: number
}

interface CompileStepPlan {
  args: string[]
  description: string
  targets: OverlayGraphStaleTarget[]
}

let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')
let CHECK_TTL_MS = 4000
let MTIME_TOLERANCE_MS = 2000
let RETRY_COOLDOWN_MS = 30000

let active_compile_promise: Promise<OverlayGraphRefreshStatus> | null = null
let active_step_desc: string | null = null
let cached_report: { config_dir: string; report: OverlayGraphFreshnessReport } | null = null
let last_check_ms = 0
let last_completed_at: string | null = null
let last_error: string | null = null
let last_failed_ms = 0
let monitor_cleanup: (() => void) | null = null
let monitor_started = false
let pending_recheck = false
let refresh_listeners = new Set<(arg0_ev: OverlayGraphRefreshEvent) => void>()
let runtime_reloaders = new Set<() => void>()


/**
 * Checks freshness of all Graph Overlay prebaked caches (world + regional presets) against
 * live upstream Atlas borders, Stadestér cities, rasters, demographic/sector cubes, and configs.
 *
 * @param {{ config_dir?: string; force?: boolean; manifest_path?: string; persist_manifest?: boolean }} [arg0_options]
 *
 * @returns {OverlayGraphFreshnessReport}
 */
export function checkOverlayGraphFreshness (arg0_options?: {
  config_dir?: string
  force?: boolean
  manifest_path?: string
  persist_manifest?: boolean
}): OverlayGraphFreshnessReport {
  //Convert from parameters
  let options = arg0_options || {}
  let config_dir = options.config_dir || path.join(PROJECT_ROOT, 'common')
  let force = Boolean(options.force)
  let manifest_path = options.manifest_path
  let persist_manifest = options.persist_manifest !== false

  //Declare local instance variables
  let now_ms = Date.now()

  //Guard clauses
  if (
    !force &&
    !manifest_path &&
    cached_report &&
    cached_report.config_dir === config_dir &&
    (now_ms - last_check_ms) < CHECK_TTL_MS
  ) {
    return cached_report.report
  }

  //Function body
  let snapshot = collectUpstreamSnapshot(config_dir, force)
  let manifest = loadRefreshManifest(manifest_path)
  let manifest_dirty = false
  let missing_targets: OverlayGraphStaleTarget[] = []
  let stale_targets: OverlayGraphStaleTarget[] = []

  let active_regions = resolveActiveRegionIds(config_dir)
  let all_kinds: OverlayGraphCacheTargetKind[] = [
    'polities_defacto',
    'polities_dejure',
    'world_totals',
    'cities',
    'pyramids_defacto',
    'pyramids_dejure',
    'sectors_defacto',
    'sectors_dejure',
  ]

  for (let r = 0; r < active_regions.length; r++) {
    let region = active_regions[r]
    for (let k = 0; k < all_kinds.length; k++) {
      let kind = all_kinds[k]
      let cache_path = resolveCacheFilePath(region, kind, snapshot.stadester_dataset)
      let dep = computeTargetUpstreamSig(region, kind, snapshot)
      let rec_key = `${region}|${kind}`
      let cache_stat = readFileStatSig(cache_path)

      if (!cache_stat) {
        missing_targets.push({
          cache_path,
          kind,
          reason: 'cache_missing',
          region,
          upstream_sig: dep.sig,
        })
        continue
      }

      let recorded = manifest.records[rec_key]
      if (recorded && recorded.cache_sig === cache_stat.sig) {
        if (recorded.upstream_sig !== dep.sig) {
          stale_targets.push({
            cache_path,
            kind,
            reason: 'upstream_signature_changed',
            region,
            upstream_sig: dep.sig,
          })
        }
        continue
      }

      //Legacy or externally rebuilt cache with no matching manifest entry: check mtime against upstream sources
      if (dep.max_mtime_ms > cache_stat.mtime_ms + MTIME_TOLERANCE_MS) {
        stale_targets.push({
          cache_path,
          kind,
          reason: 'upstream_newer_than_cache',
          region,
          upstream_sig: dep.sig,
        })
      } else {
        //Seed baseline manifest record so subsequent edits to upstream files or individual regional presets trigger refresh immediately
        manifest.records[rec_key] = {
          cache_sig: cache_stat.sig,
          compiled_at: new Date(cache_stat.mtime_ms).toISOString(),
          upstream_sig: dep.sig,
        }
        manifest_dirty = true
      }
    }
  }

  if (manifest_dirty && persist_manifest)
    saveRefreshManifest(manifest, manifest_path)

  let report: OverlayGraphFreshnessReport = {
    checked_at: new Date(now_ms).toISOString(),
    is_fresh: missing_targets.length === 0 && stale_targets.length === 0,
    missing_targets,
    stale_targets,
  }
  if (!manifest_path) {
    last_check_ms = now_ms
    cached_report = { config_dir, report }
  }

  //Return statement
  return report
}


/**
 * Checks Graph Overlay cache freshness and schedules non-blocking background recompilation when
 * upstream data has refreshed, while continuing to serve existing caches uninterrupted until ready.
 *
 * @param {string} [arg0_reason='check']
 * @param {{ config_dir?: string; force?: boolean }} [arg1_options]
 *
 * @returns {OverlayGraphRefreshStatus}
 */
export function ensureOverlayGraphFreshness (
  arg0_reason?: string,
  arg1_options?: { config_dir?: string; force?: boolean }
): OverlayGraphRefreshStatus {
  //Convert from parameters
  let options = arg1_options || {}
  let reason = arg0_reason || 'stale-check'

  //Guard clauses
  if (process.env.DATAVIEW_DISABLE_AUTO_COMPILE === '1')
    return getOverlayGraphRefreshStatus(options.config_dir)

  //Function body
  if (active_compile_promise) {
    if (options.force)
      pending_recheck = true
    return getOverlayGraphRefreshStatus(options.config_dir)
  }

  //Wait until any active Atlas subadmin compilation finishes so we compile against fresh subadmin_v3
  if (getSubadminRefreshStatus().compiling)
    return getOverlayGraphRefreshStatus(options.config_dir)

  let report = checkOverlayGraphFreshness({ config_dir: options.config_dir, force: options.force })
  if (!report.is_fresh) {
    let cooldown_ok = options.force || (Date.now() - last_failed_ms) >= RETRY_COOLDOWN_MS
    if (cooldown_ok)
      void triggerOverlayGraphRefreshAsync({ config_dir: options.config_dir, force: options.force, reason })
  }

  //Return statement
  return getOverlayGraphRefreshStatus(options.config_dir)
}


/**
 * Returns the latest Graph Overlay freshness and background compilation status.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {OverlayGraphRefreshStatus}
 */
export function getOverlayGraphRefreshStatus (arg0_config_dir?: string): OverlayGraphRefreshStatus {
  //Convert from parameters
  let config_dir = arg0_config_dir || path.join(PROJECT_ROOT, 'common')

  //Declare local instance variables
  let report = (cached_report && cached_report.config_dir === config_dir)
    ? cached_report.report
    : checkOverlayGraphFreshness({ config_dir })

  //Return statement
  return {
    ...report,
    active_step: active_step_desc,
    compiling: Boolean(active_compile_promise),
    last_completed_at,
    last_error,
  }
}


/**
 * Registers a callback invoked whenever one or more Graph Overlay caches finish recompiling
 * and have been atomically swapped on disk.
 *
 * @param {(arg0_ev: OverlayGraphRefreshEvent) => void} arg0_listener
 *
 * @returns {() => void}
 */
export function registerOverlayGraphRefreshListener (
  arg0_listener: (arg0_ev: OverlayGraphRefreshEvent) => void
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
 * Registers a synchronous server cache invalidator invoked right after newly compiled
 * Graph Overlay caches finish writing atomically to disk.
 *
 * @param {() => void} arg0_reloader
 *
 * @returns {() => void}
 */
export function registerOverlayGraphRuntimeReloader (arg0_reloader: () => void): () => void {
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
 * Starts the idempotent startup check and periodic background freshness monitor for Graph Overlay caches.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {() => void}
 */
export function startOverlayGraphRefreshMonitor (arg0_config_dir?: string): () => void {
  //Guard clauses
  if (monitor_started && monitor_cleanup)
    return monitor_cleanup

  //Convert from parameters
  let config_dir = arg0_config_dir || path.join(PROJECT_ROOT, 'common')

  //Function body
  monitor_started = true

  let boot_timer = setTimeout(() => {
    void (async () => {
      try {
        await waitForBackgroundIoSlotAsync()
        ensureOverlayGraphFreshness('boot-freshness-check', { config_dir, force: true })
      } catch (arg0_err) {
        console.warn('[OverlayGraphAutoRefresh] Boot freshness check error:', arg0_err)
      }
    })()
  }, 4500)
  if (typeof boot_timer.unref === 'function')
    boot_timer.unref()

  let periodic_timer = setInterval(() => {
    ensureOverlayGraphFreshness('periodic-monitor', { config_dir })
  }, 30000)
  if (typeof periodic_timer.unref === 'function')
    periodic_timer.unref()

  monitor_cleanup = () => {
    clearTimeout(boot_timer)
    clearInterval(periodic_timer)
    monitor_started = false
    monitor_cleanup = null
  }

  //Return statement
  return monitor_cleanup
}


/**
 * Spawns targeted background compilation steps for all stale/missing Graph Overlay caches.
 * Existing caches stay untouched and continue serving until each new cache atomically replaces it.
 *
 * @param {{ config_dir?: string; force?: boolean; reason?: string }} [arg0_options]
 *
 * @returns {Promise<OverlayGraphRefreshStatus>}
 */
export function triggerOverlayGraphRefreshAsync (arg0_options?: {
  config_dir?: string
  force?: boolean
  reason?: string
}): Promise<OverlayGraphRefreshStatus> {
  //Convert from parameters
  let options = arg0_options || {}
  let config_dir = options.config_dir || path.join(PROJECT_ROOT, 'common')
  let reason = options.reason || 'auto-refresh'

  //Guard clauses
  if (active_compile_promise) {
    pending_recheck = true
    return active_compile_promise
  }

  let report = checkOverlayGraphFreshness({ config_dir, force: true })
  let all_dirty = [...report.missing_targets, ...report.stale_targets]
  if (all_dirty.length === 0)
    return Promise.resolve(getOverlayGraphRefreshStatus(config_dir))

  let script_path = path.join(PROJECT_ROOT, 'scripts', 'compile_overlay_graph_cache.ts')
  if (!fs.existsSync(script_path)) {
    last_error = `Missing compiler script at ${script_path}`
    last_failed_ms = Date.now()
    return Promise.resolve(getOverlayGraphRefreshStatus(config_dir))
  }

  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let dataset = (settings.defaultStadesterDataset || 'stadester_2.0').trim()
  let limits = getOptimisationConfig().config.resource_limits || DEFAULT_RESOURCE_LIMITS_CONFIG
  let heap_mb = Math.max(8192, limits.compiler_max_heap_mb ?? 8192)
  let steps = buildCompileStepPlans(all_dirty, script_path, heap_mb, dataset)

  if (steps.length === 0)
    return Promise.resolve(getOverlayGraphRefreshStatus(config_dir))

  console.log(
    `[OverlayGraphAutoRefresh] Scheduling ${steps.length} background compile step(s) for ${all_dirty.length} stale target(s) ` +
    `(reason=${reason}); existing caches remain live until swap.`
  )

  active_compile_promise = (async () => {
    try {
      for (let i = 0; i < steps.length; i++) {
        let step = steps[i]
        active_step_desc = step.description
        await waitForBackgroundIoSlotAsync()
        console.log(`[OverlayGraphAutoRefresh] Running step ${i + 1}/${steps.length}: ${step.description}`)

        await runCompilerSubprocessAsync(step.args, limits.compiler_below_normal_priority !== false)

        //Record freshly compiled target signatures and atomically swap runtime caches immediately after each step
        let manifest = loadRefreshManifest()
        let rebuilt: Array<{ kind: OverlayGraphCacheTargetKind; region: OverlayGraphRegionPresetId }> = []
        for (let t = 0; t < step.targets.length; t++) {
          let tgt = step.targets[t]
          let st = readFileStatSig(tgt.cache_path)
          if (st) {
            manifest.records[`${tgt.region}|${tgt.kind}`] = {
              cache_sig: st.sig,
              compiled_at: new Date().toISOString(),
              upstream_sig: tgt.upstream_sig,
            }
            rebuilt.push({ kind: tgt.kind, region: tgt.region })
          }
        }
        saveRefreshManifest(manifest)
        swapRuntimeCachesAndNotify(reason, rebuilt)
      }

      last_completed_at = new Date().toISOString()
      last_error = null
      cached_report = null
      last_check_ms = 0
      checkOverlayGraphFreshness({ config_dir, force: true })
      console.log(`[OverlayGraphAutoRefresh] Background refresh complete (${reason}).`)
    } catch (arg0_err: any) {
      last_failed_ms = Date.now()
      last_error = arg0_err?.message || String(arg0_err)
      console.error('[OverlayGraphAutoRefresh] Background compilation failed:', last_error)
    } finally {
      active_compile_promise = null
      active_step_desc = null
      if (pending_recheck) {
        pending_recheck = false
        let recheck_timer = setTimeout(() => {
          ensureOverlayGraphFreshness('post-compile-recheck', { config_dir, force: true })
        }, 1000)
        if (typeof recheck_timer.unref === 'function')
          recheck_timer.unref()
      }
    }

    return getOverlayGraphRefreshStatus(config_dir)
  })()

  //Return statement
  return active_compile_promise
}


/**
 * Groups dirty targets into minimal targeted CLI invocations (fastest targets first so cities & polities swap first).
 *
 * @param {OverlayGraphStaleTarget[]} arg0_dirty
 * @param {string} arg1_script_path
 * @param {number} arg2_heap_mb
 * @param {string} arg3_dataset
 *
 * @returns {CompileStepPlan[]}
 */
function buildCompileStepPlans (
  arg0_dirty: OverlayGraphStaleTarget[],
  arg1_script_path: string,
  arg2_heap_mb: number,
  arg3_dataset: string
): CompileStepPlan[] {
  //Convert from parameters
  let dataset = arg3_dataset
  let dirty = arg0_dirty
  let heap_mb = arg2_heap_mb
  let script_path = arg1_script_path

  //Declare local instance variables
  let base_args = [`--max-old-space-size=${heap_mb}`, script_path]
  let plans: CompileStepPlan[] = []
  let reg_dirty = dirty.filter((arg0_t) => arg0_t.region !== 'world')
  let world_dirty = dirty.filter((arg0_t) => arg0_t.region === 'world')

  //Function body
  //1. World cities (fast: ~2 s)
  let world_cities = world_dirty.filter((arg0_t) => arg0_t.kind === 'cities')
  if (world_cities.length > 0) {
    plans.push({
      args: [...base_args, '--cities-only', '--stadester', dataset],
      description: `world cities (${dataset})`,
      targets: world_cities,
    })
  }

  //2. Regional cities (fast shared binary scan)
  let reg_cities = reg_dirty.filter((arg0_t) => arg0_t.kind === 'cities')
  if (reg_cities.length > 0) {
    let r_ids = Array.from(new Set(reg_cities.map((arg0_t) => arg0_t.region)))
    plans.push({
      args: [...base_args, '--region', r_ids.join(','), '--cities-only', '--stadester', dataset],
      description: `regional cities [${r_ids.join(',')}] (${dataset})`,
      targets: reg_cities,
    })
  }

  //3. World totals
  let world_totals = world_dirty.filter((arg0_t) => arg0_t.kind === 'world_totals')
  if (world_totals.length > 0) {
    plans.push({
      args: [...base_args, '--world-only'],
      description: 'world totals',
      targets: world_totals,
    })
  }

  //4. World polities
  let world_pol = world_dirty.filter((arg0_t) => arg0_t.kind === 'polities_defacto' || arg0_t.kind === 'polities_dejure')
  if (world_pol.length > 0) {
    let has_df = world_pol.some((arg0_t) => arg0_t.kind === 'polities_defacto')
    let has_dj = world_pol.some((arg0_t) => arg0_t.kind === 'polities_dejure')
    let b_flag = (has_df && has_dj) ? 'both' : (has_df ? 'defacto' : 'dejure')
    plans.push({
      args: [...base_args, '--polities-only', '--borders', b_flag],
      description: `world polities (${b_flag})`,
      targets: world_pol,
    })
  }

  //5. Regional polities + totals (shared single raster pass)
  let reg_pol_or_tot = reg_dirty.filter(
    (arg0_t) => arg0_t.kind === 'polities_defacto' || arg0_t.kind === 'polities_dejure' || arg0_t.kind === 'world_totals'
  )
  if (reg_pol_or_tot.length > 0) {
    let r_ids = Array.from(new Set(reg_pol_or_tot.map((arg0_t) => arg0_t.region)))
    let has_df = reg_pol_or_tot.some((arg0_t) => arg0_t.kind === 'polities_defacto')
    let has_dj = reg_pol_or_tot.some((arg0_t) => arg0_t.kind === 'polities_dejure')
    if (!has_df && !has_dj) {
      plans.push({
        args: [...base_args, '--region', r_ids.join(','), '--world-only'],
        description: `regional totals [${r_ids.join(',')}]`,
        targets: reg_pol_or_tot,
      })
    } else {
      let b_flag = (has_df && has_dj) ? 'both' : (has_df ? 'defacto' : 'dejure')
      plans.push({
        args: [...base_args, '--region', r_ids.join(','), '--polities-only', '--borders', b_flag],
        description: `regional polities+totals [${r_ids.join(',')}] (${b_flag})`,
        targets: reg_pol_or_tot,
      })
    }
  }

  //6. World pyramids
  let world_pyr = world_dirty.filter((arg0_t) => arg0_t.kind === 'pyramids_defacto' || arg0_t.kind === 'pyramids_dejure')
  if (world_pyr.length > 0) {
    let has_df = world_pyr.some((arg0_t) => arg0_t.kind === 'pyramids_defacto')
    let has_dj = world_pyr.some((arg0_t) => arg0_t.kind === 'pyramids_dejure')
    let b_flag = (has_df && has_dj) ? 'both' : (has_df ? 'defacto' : 'dejure')
    plans.push({
      args: [...base_args, '--pyramids-only', '--borders', b_flag],
      description: `world pyramids (${b_flag})`,
      targets: world_pyr,
    })
  }

  //7. Regional pyramids
  let reg_pyr = reg_dirty.filter((arg0_t) => arg0_t.kind === 'pyramids_defacto' || arg0_t.kind === 'pyramids_dejure')
  if (reg_pyr.length > 0) {
    let r_ids = Array.from(new Set(reg_pyr.map((arg0_t) => arg0_t.region)))
    let has_df = reg_pyr.some((arg0_t) => arg0_t.kind === 'pyramids_defacto')
    let has_dj = reg_pyr.some((arg0_t) => arg0_t.kind === 'pyramids_dejure')
    let b_flag = (has_df && has_dj) ? 'both' : (has_df ? 'defacto' : 'dejure')
    plans.push({
      args: [...base_args, '--region', r_ids.join(','), '--pyramids-only', '--borders', b_flag],
      description: `regional pyramids [${r_ids.join(',')}] (${b_flag})`,
      targets: reg_pyr,
    })
  }

  //8. World sectors
  let world_sec = world_dirty.filter((arg0_t) => arg0_t.kind === 'sectors_defacto' || arg0_t.kind === 'sectors_dejure')
  if (world_sec.length > 0) {
    let has_df = world_sec.some((arg0_t) => arg0_t.kind === 'sectors_defacto')
    let has_dj = world_sec.some((arg0_t) => arg0_t.kind === 'sectors_dejure')
    let b_flag = (has_df && has_dj) ? 'both' : (has_df ? 'defacto' : 'dejure')
    plans.push({
      args: [...base_args, '--sectors-only', '--borders', b_flag],
      description: `world sectors (${b_flag})`,
      targets: world_sec,
    })
  }

  //9. Regional sectors
  let reg_sec = reg_dirty.filter((arg0_t) => arg0_t.kind === 'sectors_defacto' || arg0_t.kind === 'sectors_dejure')
  if (reg_sec.length > 0) {
    let r_ids = Array.from(new Set(reg_sec.map((arg0_t) => arg0_t.region)))
    let has_df = reg_sec.some((arg0_t) => arg0_t.kind === 'sectors_defacto')
    let has_dj = reg_sec.some((arg0_t) => arg0_t.kind === 'sectors_dejure')
    let b_flag = (has_df && has_dj) ? 'both' : (has_df ? 'defacto' : 'dejure')
    plans.push({
      args: [...base_args, '--region', r_ids.join(','), '--sectors-only', '--borders', b_flag],
      description: `regional sectors [${r_ids.join(',')}] (${b_flag})`,
      targets: reg_sec,
    })
  }

  //Return statement
  return plans
}


/**
 * Spawns `scripts/compile_overlay_graph_cache.ts` in an isolated below-normal priority child process.
 *
 * @param {string[]} arg0_args
 * @param {boolean} arg1_below_normal
 *
 * @returns {Promise<void>}
 */
function runCompilerSubprocessAsync (arg0_args: string[], arg1_below_normal: boolean): Promise<void> {
  //Convert from parameters
  let args = arg0_args
  let below_normal = arg1_below_normal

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
          console.log(`[OverlayGraphCompile] ${line}`)
      }
    }

    child.stdout?.on('data', (arg0_b: Buffer) => onChunk(arg0_b, false))
    child.stderr?.on('data', (arg0_b: Buffer) => onChunk(arg0_b, true))
    child.once('error', (arg0_err) => arg1_reject(arg0_err))
    child.once('close', (arg0_code) => {
      if (arg0_code === 0)
        arg0_resolve()
      else
        arg1_reject(new Error(`compile_overlay_graph_cache exited with code ${arg0_code}${err_tail ? `: ${err_tail.trim()}` : ''}`))
    })
  })
}


/**
 * Evicts stale server RAM caches once new `.json.gz` files are atomically on disk,
 * and broadcasts refresh events to live listeners (Vite HMR + API middleware).
 *
 * @param {string} arg0_reason
 * @param {Array<{ kind: OverlayGraphCacheTargetKind; region: OverlayGraphRegionPresetId }>} arg1_rebuilt
 *
 * @returns {void}
 */
function swapRuntimeCachesAndNotify (
  arg0_reason: string,
  arg1_rebuilt: Array<{ kind: OverlayGraphCacheTargetKind; region: OverlayGraphRegionPresetId }>
): void {
  //Convert from parameters
  let reason = arg0_reason
  let rebuilt = arg1_rebuilt

  //Function body
  clearRegionalMaskCaches()
  clearStatisticalRegionsServerCache()
  for (let reloader of runtime_reloaders) {
    try {
      reloader()
    } catch (arg0_err) {
      console.warn('[OverlayGraphAutoRefresh] Runtime reloader error:', arg0_err)
    }
  }

  let ev: OverlayGraphRefreshEvent = {
    reason,
    rebuilt_targets: rebuilt,
    timestamp: Date.now(),
  }
  for (let listener of refresh_listeners) {
    try {
      listener(ev)
    } catch {}
  }
}
