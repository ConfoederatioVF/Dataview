import fs from 'fs'
import path from 'path'
import { Worker } from 'worker_threads'
import {
  DEFAULT_DEMOGRAPHICS_SCALING_CONFIG,
  getOptimisationConfig,
  type DemographicsScalingConfig,
} from '../../common/optimisation/optimisation.ts'
import { FilepathDefines } from './filepath_defines.ts'
import {
  decodeRasterCubeBuffer,
  encodeRasterCubeBuffer,
  readRasterCubeHeaderAsync,
  type DecodedRasterCube,
  type RasterCubeHeaderInfo,
  type RasterCubeKind,
} from './raster_cube_format.ts'
import type { CubeDecodeResult, CubeDecodeTask } from './raster_cube_worker.ts'

export let AGE_COHORTS = [
  '00', '01', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55', '60', '65', '70', '75', '80',
]

export let SECTOR_KEYS = [
  'agriculture', 'informal_labour', 'manufacturing', 'services', 'not_in_work',
]

let initial_defines = FilepathDefines.get()

export let BAKED_DEMOGRAPHICS_PATH = initial_defines.filepaths.baked_demographics
export let BAKED_SECTORS_PATH = initial_defines.filepaths.baked_sectors
export let COHORTS_DIR = initial_defines.root_folders.age_sex
export let CUBES_CACHE_DIR = initial_defines.root_folders.l_raster_cubes || path.join(initial_defines.root_folders.l_raster_cache, 'cubes')
export let NATURAL_EARTH_PATH = initial_defines.filepaths.natural_earth
export let PROFESSIONS_DIR = initial_defines.root_folders.prof_tot

if (!fs.existsSync(CUBES_CACHE_DIR))
  fs.mkdirSync(CUBES_CACHE_DIR, { recursive: true })

interface MtimeCacheEntry {
  checked_at_ms: number
  mtime_ms: number
}

interface PoolSlot {
  active_reject?: ((arg0_err: Error) => void) | null
  busy: boolean
  dead: boolean
  worker: Worker
}

interface QueuedCompileJob {
  priority: 'high' | 'low'
  reject: (arg0_err: Error) => void
  resolve: (arg0_cube: DecodedRasterCube | null) => void
  run: () => Promise<DecodedRasterCube | null>
  signal?: AbortSignal
}

let available_demographic_years: number[] | null = null
let available_sector_years: number[] | null = null
let compile_job_queue: QueuedCompileJob[] = []
let compile_queue_active = 0
let demo_cube_lru = new Map<string, DecodedRasterCube>()
let demo_mtime_cache = new Map<number, MtimeCacheEntry>()
let in_flight_compiles = new Map<string, Promise<DecodedRasterCube | null>>()
let in_flight_loads = new Map<string, Promise<DecodedRasterCube | null>>()
let pool_idle_timer: NodeJS.Timeout | null = null
let pool_slots: PoolSlot[] = []
let pool_slot_waiters: Array<{
  max_workers: number
  resolve: (arg0_slot: PoolSlot | null) => void
  worker_url: URL
}> = []
let sector_cube_lru = new Map<string, DecodedRasterCube>()
let sector_mtime_cache = new Map<number, MtimeCacheEntry>()

/**
 * Clears all in-memory cube LRUs, source mtime caches, and available year lists.
 *
 * @returns {void}
 */
export function clearRasterCubeCaches (): void {
  //Function body
  available_demographic_years = null
  available_sector_years = null
  demo_cube_lru.clear()
  demo_mtime_cache.clear()
  sector_cube_lru.clear()
  sector_mtime_cache.clear()
}

/**
 * Finds the closest available keyframe year to the requested target year.
 *
 * @param {number} arg0_year
 * @param {number[]} arg1_years
 *
 * @returns {number}
 */
export function findClosestYear (arg0_year: number, arg1_years: number[]): number {
  //Convert from parameters
  let target_year = arg0_year
  let years = arg1_years

  //Guard clauses
  if (!years || years.length === 0)
    return target_year

  //Declare local instance variables
  let closest = years[0]
  let min_diff = Math.abs(target_year - closest)

  //Function body
  for (let i = 1; i < years.length; i++) {
    let diff = Math.abs(target_year - years[i])
    if (diff < min_diff) {
      min_diff = diff
      closest = years[i]
    }
  }

  //Return statement
  return closest
}

/**
 * Returns the sorted list of available keyframe years for demographic age/sex cohorts.
 *
 * @returns {number[]}
 */
export function getAvailableDemographicYears (): number[] {
  //Guard clauses
  if (available_demographic_years)
    return available_demographic_years

  //Declare local instance variables
  let years_set = new Set<number>()

  //Function body
  try {
    if (fs.existsSync(COHORTS_DIR)) {
      let all_files = fs.readdirSync(COHORTS_DIR)
      for (let i = 0; i < all_files.length; i++) {
        let f = all_files[i]
        if (f.startsWith('f_00_') && f.endsWith('.png')) {
          let yr = parseInt(f.slice(5, -4), 10)
          if (!Number.isNaN(yr))
            years_set.add(yr)
        }
      }
    }
  } catch (arg0_err) {
    console.error('[RasterCubeService] Failed reading demographic years:', arg0_err)
  }

  available_demographic_years = Array.from(years_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  //Return statement
  return available_demographic_years
}

/**
 * Returns the sorted list of available keyframe years for sector breakdown rasters.
 *
 * @returns {number[]}
 */
export function getAvailableSectorYears (): number[] {
  //Guard clauses
  if (available_sector_years)
    return available_sector_years

  //Declare local instance variables
  let years_set = new Set<number>()

  //Function body
  try {
    if (fs.existsSync(PROFESSIONS_DIR)) {
      let all_files = fs.readdirSync(PROFESSIONS_DIR)
      for (let i = 0; i < all_files.length; i++) {
        let f = all_files[i]
        if (f.startsWith('agriculture_t_') && f.endsWith('.png')) {
          let yr = parseInt(f.slice(14, -4), 10)
          if (!Number.isNaN(yr))
            years_set.add(yr)
        }
      }
    }
  } catch (arg0_err) {
    console.error('[RasterCubeService] Failed reading sector years:', arg0_err)
  }

  available_sector_years = Array.from(years_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)

  //Return statement
  return available_sector_years
}

/**
 * Resolves the on-disk .dvcube file path for a given cube kind and keyframe year.
 *
 * @param {RasterCubeKind} arg0_kind
 * @param {number} arg1_year
 *
 * @returns {string}
 */
export function getCubeFilePath (arg0_kind: RasterCubeKind, arg1_year: number): string {
  //Convert from parameters
  let kind = arg0_kind
  let year = arg1_year

  //Declare local instance variables
  let prefix = kind === 'sectors' ? 'sect' : 'demo'

  //Return statement
  return path.join(CUBES_CACHE_DIR, `${prefix}_${year}.dvcube`)
}

/**
 * Returns the latest modification timestamp (mtimeMs) among all 36 demographic GeoPNGs for a keyframe year,
 * using a bounded TTL cache to avoid repeated synchronous stat syscalls on hot HTTP paths.
 *
 * @param {number} arg0_year
 * @param {boolean} [arg1_force_refresh=false]
 *
 * @returns {Promise<number>}
 */
export async function getDemographicSourceMaxMtimeAsync (
  arg0_year: number,
  arg1_force_refresh?: boolean
): Promise<number> {
  //Convert from parameters
  let force_refresh = Boolean(arg1_force_refresh)
  let year = arg0_year

  //Declare local instance variables
  let cached = demo_mtime_cache.get(year)
  let max_mtime = 0
  let now_ms = Date.now()
  let scaling = getDemographicsScalingConfig()

  //Guard clauses
  if (!force_refresh && cached && (now_ms - cached.checked_at_ms) < scaling.source_mtime_ttl_ms)
    return cached.mtime_ms

  //Function body
  let paths: string[] = []
  for (let i = 0; i < AGE_COHORTS.length; i++) {
    let cid = AGE_COHORTS[i]
    paths.push(path.join(COHORTS_DIR, `f_${cid}_${year}.png`))
    paths.push(path.join(COHORTS_DIR, `m_${cid}_${year}.png`))
  }

  let stats_list = await Promise.all(
    paths.map((arg0_p) => fs.promises.stat(arg0_p).catch(() => null))
  )
  for (let i = 0; i < stats_list.length; i++) {
    let st = stats_list[i]
    if (st && st.mtimeMs > max_mtime)
      max_mtime = st.mtimeMs
  }

  demo_mtime_cache.set(year, { checked_at_ms: now_ms, mtime_ms: max_mtime })

  //Return statement
  return max_mtime
}

/**
 * Returns resolved demographics scaling parameters from common/optimisation/optimisation.json5.
 *
 * @returns {Required<DemographicsScalingConfig>}
 */
export function getDemographicsScalingConfig (): Required<DemographicsScalingConfig> {
  //Declare local instance variables
  let opt = getOptimisationConfig()
  let raw = opt.config.demographics_scaling || {}

  //Return statement
  return {
    background_recompile: raw.background_recompile ?? DEFAULT_DEMOGRAPHICS_SCALING_CONFIG.background_recompile,
    compile_concurrency: Math.max(1, raw.compile_concurrency ?? DEFAULT_DEMOGRAPHICS_SCALING_CONFIG.compile_concurrency),
    io_concurrency: Math.max(1, raw.io_concurrency ?? DEFAULT_DEMOGRAPHICS_SCALING_CONFIG.io_concurrency),
    max_demo_cubes_in_ram: Math.max(1, raw.max_demo_cubes_in_ram ?? DEFAULT_DEMOGRAPHICS_SCALING_CONFIG.max_demo_cubes_in_ram),
    max_response_cache_entries: Math.max(10, raw.max_response_cache_entries ?? DEFAULT_DEMOGRAPHICS_SCALING_CONFIG.max_response_cache_entries),
    max_sector_cubes_in_ram: Math.max(1, raw.max_sector_cubes_in_ram ?? DEFAULT_DEMOGRAPHICS_SCALING_CONFIG.max_sector_cubes_in_ram),
    max_span_cache_entries: Math.max(10, raw.max_span_cache_entries ?? DEFAULT_DEMOGRAPHICS_SCALING_CONFIG.max_span_cache_entries),
    prewarm_on_raster_file: raw.prewarm_on_raster_file ?? DEFAULT_DEMOGRAPHICS_SCALING_CONFIG.prewarm_on_raster_file,
    source_mtime_ttl_ms: Math.max(0, raw.source_mtime_ttl_ms ?? DEFAULT_DEMOGRAPHICS_SCALING_CONFIG.source_mtime_ttl_ms),
  }
}

/**
 * Returns the latest modification timestamp for either demographics or professions at a given keyframe year.
 *
 * @param {string} arg0_layer
 * @param {number} arg1_year
 * @param {boolean} [arg2_force_refresh=false]
 *
 * @returns {Promise<number>}
 */
export async function getLayerYearSourceMtimeAsync (
  arg0_layer: string,
  arg1_year: number,
  arg2_force_refresh?: boolean
): Promise<number> {
  //Convert from parameters
  let force_refresh = Boolean(arg2_force_refresh)
  let layer = arg0_layer
  let year = arg1_year

  //Function body
  if (layer === 'age_sex') {
    let kf_demo = findClosestYear(year, getAvailableDemographicYears())
    return getDemographicSourceMaxMtimeAsync(kf_demo, force_refresh)
  }
  if (layer.includes('profession')) {
    let kf_sec = findClosestYear(year, getAvailableSectorYears())
    return getSectorSourceMaxMtimeAsync(kf_sec, force_refresh)
  }

  //Return statement
  return 0
}

/**
 * Retrieves an up-to-date decoded sparse cube from RAM LRU, disk .dvcube cache, or off-thread worker compilation.
 * Coalesces duplicate concurrent requests and respects AbortSignal cancellation.
 *
 * @param {object} arg0_options
 * @param {boolean} [arg0_options.force_refresh=false]
 * @param {RasterCubeKind} arg0_options.kind
 * @param {'high' | 'low'} [arg0_options.priority='high']
 * @param {AbortSignal} [arg0_options.signal]
 * @param {number} arg0_options.year
 *
 * @returns {Promise<DecodedRasterCube | null>}
 */
export async function getOrBuildRasterCubeAsync (arg0_options: {
  force_refresh?: boolean
  kind: RasterCubeKind
  priority?: 'high' | 'low'
  signal?: AbortSignal
  year: number
}): Promise<DecodedRasterCube | null> {
  //Convert from parameters
  let options = arg0_options
  let force_refresh = Boolean(options.force_refresh)
  let kind = options.kind
  let priority = options.priority || 'high'
  let signal = options.signal
  let year = options.year

  //Guard clauses
  if (signal?.aborted)
    return null

  //Declare local instance variables
  let cube_path = getCubeFilePath(kind, year)
  let lru = kind === 'sectors' ? sector_cube_lru : demo_cube_lru
  let opt = getOptimisationConfig()
  let ram_key = `${kind}:${year}:${opt.rasterConfigSig}`
  let scaling = getDemographicsScalingConfig()
  let src_mtime: number

  //Function body
  src_mtime = kind === 'sectors'
    ? await getSectorSourceMaxMtimeAsync(year, force_refresh)
    : await getDemographicSourceMaxMtimeAsync(year, force_refresh)

  if (signal?.aborted)
    return null

  //1. Check in-RAM LRU
  if (!force_refresh && lru.has(ram_key)) {
    let cached_cube = lru.get(ram_key)!
    if (
      cached_cube.width === opt.width &&
      cached_cube.height === opt.height &&
      cached_cube.method === opt.method &&
      (src_mtime <= 0 || cached_cube.source_max_mtime_ms >= src_mtime)
    ) {
      //Touch LRU entry
      lru.delete(ram_key)
      lru.set(ram_key, cached_cube)
      return cached_cube
    }
    lru.delete(ram_key)
  }

  //2. Coalesce disk load or compilation
  let inflight_key = `${ram_key}:${force_refresh ? 'f' : 'n'}`
  if (in_flight_loads.has(inflight_key)) {
    let pending = in_flight_loads.get(inflight_key)!
    return raceWithAbort(pending, signal)
  }

  let load_promise = (async (): Promise<DecodedRasterCube | null> => {
    try {
      //2a. Check on-disk .dvcube header before reading full payload
      let expected_ch = kind === 'sectors' ? SECTOR_KEYS.length : AGE_COHORTS.length*2
      let hdr: RasterCubeHeaderInfo | null = force_refresh
        ? null
        : await readRasterCubeHeaderAsync(cube_path, expected_ch)

      let is_disk_fresh = Boolean(
        hdr &&
        hdr.width === opt.width &&
        hdr.height === opt.height &&
        hdr.method === opt.method &&
        (src_mtime <= 0 || hdr.source_max_mtime_ms >= src_mtime)
      )

      if (is_disk_fresh) {
        let disk_buf = await fs.promises.readFile(cube_path)
        let decoded = decodeRasterCubeBuffer(disk_buf)
        if (decoded) {
          insertCubeIntoLru(kind, ram_key, decoded)
          return decoded
        }
      }

      //2b. Optional stale-while-revalidate when existing disk cube has matching resolution
      if (
        !force_refresh &&
        scaling.background_recompile &&
        hdr &&
        hdr.width === opt.width &&
        hdr.height === opt.height &&
        hdr.method === opt.method
      ) {
        let stale_buf = await fs.promises.readFile(cube_path)
        let stale_decoded = decodeRasterCubeBuffer(stale_buf)
        if (stale_decoded) {
          insertCubeIntoLru(kind, ram_key, stale_decoded)
          void compileCubeSingleFlightAsync(kind, year, 'low').catch(() => {})
          return stale_decoded
        }
      }

      //2c. Off-thread worker compilation (do not bind shared single-flight build to one caller's abort signal)
      let compiled = await compileCubeSingleFlightAsync(kind, year, priority)
      if (compiled)
        insertCubeIntoLru(kind, ram_key, compiled)
      return compiled
    } finally {
      in_flight_loads.delete(inflight_key)
    }
  })()

  in_flight_loads.set(inflight_key, load_promise)
  return raceWithAbort(load_promise, signal)
}

/**
 * Returns the latest modification timestamp (mtimeMs) among all 5 sector GeoPNGs for a keyframe year,
 * using a bounded TTL cache.
 *
 * @param {number} arg0_year
 * @param {boolean} [arg1_force_refresh=false]
 *
 * @returns {Promise<number>}
 */
export async function getSectorSourceMaxMtimeAsync (
  arg0_year: number,
  arg1_force_refresh?: boolean
): Promise<number> {
  //Convert from parameters
  let force_refresh = Boolean(arg1_force_refresh)
  let year = arg0_year

  //Declare local instance variables
  let cached = sector_mtime_cache.get(year)
  let max_mtime = 0
  let now_ms = Date.now()
  let scaling = getDemographicsScalingConfig()

  //Guard clauses
  if (!force_refresh && cached && (now_ms - cached.checked_at_ms) < scaling.source_mtime_ttl_ms)
    return cached.mtime_ms

  //Function body
  let paths = SECTOR_KEYS.map((arg0_s) => path.join(PROFESSIONS_DIR, `${arg0_s}_t_${year}.png`))
  let stats_list = await Promise.all(
    paths.map((arg0_p) => fs.promises.stat(arg0_p).catch(() => null))
  )
  for (let i = 0; i < stats_list.length; i++) {
    let st = stats_list[i]
    if (st && st.mtimeMs > max_mtime)
      max_mtime = st.mtimeMs
  }

  sector_mtime_cache.set(year, { checked_at_ms: now_ms, mtime_ms: max_mtime })

  //Return statement
  return max_mtime
}

/**
 * Inserts a decoded cube into its bounded RAM LRU.
 *
 * @param {RasterCubeKind} arg0_kind
 * @param {string} arg1_key
 * @param {DecodedRasterCube} arg2_cube
 *
 * @returns {void}
 */
function insertCubeIntoLru (
  arg0_kind: RasterCubeKind,
  arg1_key: string,
  arg2_cube: DecodedRasterCube
): void {
  //Convert from parameters
  let cube = arg2_cube
  let key = arg1_key
  let kind = arg0_kind

  //Declare local instance variables
  let lru = kind === 'sectors' ? sector_cube_lru : demo_cube_lru
  let scaling = getDemographicsScalingConfig()
  let max_entries = kind === 'sectors' ? scaling.max_sector_cubes_in_ram : scaling.max_demo_cubes_in_ram

  //Function body
  if (lru.has(key))
    lru.delete(key)
  while (lru.size >= max_entries) {
    let oldest = lru.keys().next().value
    if (oldest !== undefined)
      lru.delete(oldest)
    else
      break
  }
  lru.set(key, cube)
}

/**
 * Asynchronously prewarms an already-compiled .dvcube from disk into RAM LRU when map tiles serve a year.
 * Never triggers PNG decoding or worker compilation.
 *
 * @param {RasterCubeKind} arg0_kind
 * @param {number} arg1_year
 *
 * @returns {Promise<void>}
 */
export async function prewarmCubeAsync (
  arg0_kind: RasterCubeKind,
  arg1_year: number
): Promise<void> {
  //Convert from parameters
  let kind = arg0_kind
  let raw_year = arg1_year

  //Declare local instance variables
  let available = kind === 'sectors' ? getAvailableSectorYears() : getAvailableDemographicYears()
  let kf_year = findClosestYear(raw_year, available)
  let cube_path = getCubeFilePath(kind, kf_year)
  let lru = kind === 'sectors' ? sector_cube_lru : demo_cube_lru
  let opt = getOptimisationConfig()
  let ram_key = `${kind}:${kf_year}:${opt.rasterConfigSig}`

  //Guard clauses
  if (lru.has(ram_key))
    return
  if (in_flight_loads.has(`${ram_key}:n`))
    return

  //Function body
  try {
    let expected_ch = kind === 'sectors' ? SECTOR_KEYS.length : AGE_COHORTS.length*2
    let hdr = await readRasterCubeHeaderAsync(cube_path, expected_ch)
    if (!hdr || hdr.width !== opt.width || hdr.height !== opt.height || hdr.method !== opt.method)
      return
    let buf = await fs.promises.readFile(cube_path)
    let decoded = decodeRasterCubeBuffer(buf)
    if (decoded)
      insertCubeIntoLru(kind, ram_key, decoded)
  } catch {}
}

/**
 * Refreshes all raster cube, source, and baked paths from common/layers/filepath_defines.json5.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {void}
 */
export function refreshRasterCubePaths (arg0_config_dir?: string): void {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let defines = FilepathDefines.get(config_dir)

  //Function body
  BAKED_DEMOGRAPHICS_PATH = defines.filepaths.baked_demographics
  BAKED_SECTORS_PATH = defines.filepaths.baked_sectors
  COHORTS_DIR = defines.root_folders.age_sex
  CUBES_CACHE_DIR = defines.root_folders.l_raster_cubes || path.join(defines.root_folders.l_raster_cache, 'cubes')
  NATURAL_EARTH_PATH = defines.filepaths.natural_earth
  PROFESSIONS_DIR = defines.root_folders.prof_tot

  if (!fs.existsSync(CUBES_CACHE_DIR))
    fs.mkdirSync(CUBES_CACHE_DIR, { recursive: true })

  clearRasterCubeCaches()
}

/**
 * Shuts down any active worker pool threads immediately (primarily for CLI scripts).
 *
 * @returns {Promise<void>}
 */
export async function shutdownRasterCubeWorkersAsync (): Promise<void> {
  //Function body
  if (pool_idle_timer) {
    clearTimeout(pool_idle_timer)
    pool_idle_timer = null
  }
  let pending_waiters = pool_slot_waiters
  pool_slot_waiters = []
  for (let i = 0; i < pending_waiters.length; i++)
    pending_waiters[i].resolve(null)

  let to_close = pool_slots
  pool_slots = []
  for (let i = 0; i < to_close.length; i++) {
    let s = to_close[i]
    s.dead = true
    if (s.active_reject) {
      let rej = s.active_reject
      s.active_reject = null
      rej(new Error('Raster cube worker pool shut down'))
    }
  }
  await Promise.all(to_close.map((arg0_slot) => arg0_slot.worker.terminate().catch(() => {})))
}

/**
 * Runs a single-flight off-thread compilation of a (kind, year) .dvcube file.
 */
async function compileCubeSingleFlightAsync (
  arg0_kind: RasterCubeKind,
  arg1_year: number,
  arg2_priority: 'high' | 'low',
  arg3_signal?: AbortSignal
): Promise<DecodedRasterCube | null> {
  //Convert from parameters
  let kind = arg0_kind
  let priority = arg2_priority
  let signal = arg3_signal
  let year = arg1_year

  //Declare local instance variables
  let opt = getOptimisationConfig()
  let compile_key = `${kind}:${year}:${opt.rasterConfigSig}`

  //Guard clauses
  if (in_flight_compiles.has(compile_key))
    return raceWithAbort(in_flight_compiles.get(compile_key)!, signal)

  //Function body
  let compile_promise = enqueueCompileJob(priority, signal, async () => {
    let cube_path = getCubeFilePath(kind, year)
    let channels = kind === 'sectors' ? SECTOR_KEYS.length : AGE_COHORTS.length*2
    let file_paths: string[] = []

    if (kind === 'sectors') {
      for (let i = 0; i < SECTOR_KEYS.length; i++)
        file_paths.push(path.join(PROFESSIONS_DIR, `${SECTOR_KEYS[i]}_t_${year}.png`))
    } else {
      for (let i = 0; i < AGE_COHORTS.length; i++)
        file_paths.push(path.join(COHORTS_DIR, `f_${AGE_COHORTS[i]}_${year}.png`))
      for (let i = 0; i < AGE_COHORTS.length; i++)
        file_paths.push(path.join(COHORTS_DIR, `m_${AGE_COHORTS[i]}_${year}.png`))
    }

    let planes = new Array<Float32Array>(channels)
    let global_sums = new Float64Array(channels)
    let max_mtime = 0
    let valid_count = 0
    let next_idx = 0

    let worker_count = Math.min(channels, getDemographicsScalingConfig().compile_concurrency)
    let tasks: Promise<void>[] = []

    for (let w_idx = 0; w_idx < worker_count; w_idx++) {
      tasks.push((async () => {
        while (true) {
          let idx = next_idx++
          if (idx >= file_paths.length)
            break
          let res = await runWorkerDecodeTaskAsync({
            dst_h: opt.height,
            dst_w: opt.width,
            file_path: file_paths[idx],
            idx,
            method: opt.method,
          })
          if (res.ok && res.data) {
            planes[idx] = res.data
            global_sums[idx] = res.global_sum
            valid_count++
            if (res.mtime_ms > max_mtime)
              max_mtime = res.mtime_ms
          } else {
            planes[idx] = new Float32Array(opt.width*opt.height)
          }
        }
      })())
    }

    await Promise.all(tasks)
    if (valid_count === 0)
      return null

    let cube_buf = encodeRasterCubeBuffer({
      channels,
      global_sums,
      height: opt.height,
      kind,
      method: opt.method,
      planes,
      source_max_mtime_ms: max_mtime,
      width: opt.width,
    })

    await fs.promises.mkdir(CUBES_CACHE_DIR, { recursive: true })
    let tmp_path = `${cube_path}.${process.pid}.${Date.now()}.tmp`
    await fs.promises.writeFile(tmp_path, cube_buf)
    await fs.promises.rename(tmp_path, cube_path)

    //Refresh mtime cache so subsequent hits avoid re-statting immediately
    if (kind === 'sectors')
      sector_mtime_cache.set(year, { checked_at_ms: Date.now(), mtime_ms: max_mtime })
    else
      demo_mtime_cache.set(year, { checked_at_ms: Date.now(), mtime_ms: max_mtime })

    //Return statement
    return decodeRasterCubeBuffer(cube_buf)
  }).finally(() => {
    in_flight_compiles.delete(compile_key)
  })

  in_flight_compiles.set(compile_key, compile_promise)
  return raceWithAbort(compile_promise, signal)
}

/**
 * Schedules a cube build in the priority queue (interactive 'high' jobs run before 'low' background jobs).
 */
function enqueueCompileJob (
  arg0_priority: 'high' | 'low',
  arg1_signal: AbortSignal | undefined,
  arg2_run: () => Promise<DecodedRasterCube | null>
): Promise<DecodedRasterCube | null> {
  //Convert from parameters
  let priority = arg0_priority
  let run = arg2_run
  let signal = arg1_signal

  //Guard clauses
  if (signal?.aborted)
    return Promise.resolve(null)

  //Return statement
  return new Promise<DecodedRasterCube | null>((resolve, reject) => {
    let job: QueuedCompileJob = { priority, reject, resolve, run, signal }
    if (priority === 'high') {
      let insert_idx = compile_job_queue.findIndex((arg0_j) => arg0_j.priority === 'low')
      if (insert_idx === -1)
        compile_job_queue.push(job)
      else
        compile_job_queue.splice(insert_idx, 0, job)
    } else {
      compile_job_queue.push(job)
    }
    pumpCompileQueue()
  })
}

/**
 * Pumps queued compile jobs up to 1 concurrent year build (to let all worker threads focus on that year).
 */
function pumpCompileQueue (): void {
  //Function body
  while (compile_queue_active < 2 && compile_job_queue.length > 0) {
    let job = compile_job_queue.shift()!
    if (job.signal?.aborted) {
      job.resolve(null)
      continue
    }
    compile_queue_active++
    job.run()
      .then(job.resolve)
      .catch(job.reject)
      .finally(() => {
        compile_queue_active--
        pumpCompileQueue()
      })
  }
}

/**
 * Races an async promise against an optional AbortSignal without mutating the shared in-flight promise.
 */
function raceWithAbort<T> (arg0_promise: Promise<T>, arg1_signal?: AbortSignal): Promise<T | null> {
  //Convert from parameters
  let promise = arg0_promise
  let signal = arg1_signal

  //Guard clauses
  if (!signal)
    return promise
  if (signal.aborted)
    return Promise.resolve(null)

  //Return statement
  return new Promise<T | null>((resolve, reject) => {
    let on_abort = () => {
      resolve(null)
    }
    signal.addEventListener('abort', on_abort, { once: true })
    promise.then(
      (arg0_val) => {
        signal.removeEventListener('abort', on_abort)
        resolve(arg0_val)
      },
      (arg0_err) => {
        signal.removeEventListener('abort', on_abort)
        reject(arg0_err)
      }
    )
  })
}

/**
 * Creates a supervised decode worker slot with permanent error/exit eviction listeners.
 *
 * @param {URL} arg0_worker_url
 *
 * @returns {PoolSlot}
 */
function createCubeWorkerSlot (arg0_worker_url: URL): PoolSlot {
  //Convert from parameters
  let worker_url = arg0_worker_url

  //Declare local instance variables
  let w = new Worker(worker_url)
  let slot: PoolSlot = {
    active_reject: null,
    busy: false,
    dead: false,
    worker: w,
  }

  //Function body
  if (typeof w.unref === 'function')
    w.unref()

  let evictDeadSlot = (arg0_reason: string) => {
    if (slot.dead)
      return
    slot.dead = true
    let idx = pool_slots.indexOf(slot)
    if (idx !== -1)
      pool_slots.splice(idx, 1)
    let reject_active = slot.active_reject
    slot.active_reject = null
    slot.busy = false
    if (reject_active)
      reject_active(new Error(arg0_reason))
    pumpCubeSlotWaiters()
  }

  w.on('error', (arg0_err) => {
    console.warn('[RasterCubeService] Worker thread error; evicting slot:', arg0_err)
    evictDeadSlot(String(arg0_err))
  })
  w.on('exit', (arg0_code) => {
    evictDeadSlot(`Cube worker exited with code ${arg0_code}`)
  })

  //Return statement
  return slot
}


/**
 * Dispatches queued cube-decode waiters synchronously while marking slots busy before handoff.
 *
 * @returns {void}
 */
function pumpCubeSlotWaiters (): void {
  //Function body
  for (; pool_slot_waiters.length > 0; ) {
    let free = pool_slots.find((arg0_s) => !arg0_s.busy && !arg0_s.dead)
    if (!free) {
      let next_peek = pool_slot_waiters[0]
      if (pool_slots.length < next_peek.max_workers) {
        free = createCubeWorkerSlot(next_peek.worker_url)
        pool_slots.push(free)
      } else {
        break
      }
    }
    let waiter = pool_slot_waiters.shift()!
    free.busy = true
    waiter.resolve(free)
  }
}


/**
 * Schedules a PNG decode task onto an idle worker thread from the auto-scaling pool.
 */
async function runWorkerDecodeTaskAsync (arg0_task: CubeDecodeTask): Promise<CubeDecodeResult> {
  //Convert from parameters
  let task = arg0_task

  //Declare local instance variables
  let max_workers = Math.max(1, getDemographicsScalingConfig().compile_concurrency)
  let worker_url = new URL('./raster_cube_worker.ts', import.meta.url)

  //Function body
  if (pool_idle_timer) {
    clearTimeout(pool_idle_timer)
    pool_idle_timer = null
  }

  let slot = pool_slots.find((arg0_s) => !arg0_s.busy && !arg0_s.dead)
  if (!slot && pool_slots.length < max_workers) {
    slot = createCubeWorkerSlot(worker_url)
    pool_slots.push(slot)
  }

  if (slot) {
    slot.busy = true
  } else {
    let acquired = await new Promise<PoolSlot | null>((arg0_resolve) => {
      pool_slot_waiters.push({ max_workers, resolve: arg0_resolve, worker_url })
    })
    if (!acquired)
      return { error: 'Raster cube worker pool shut down', global_sum: 0, idx: task.idx, mtime_ms: 0, ok: false }
    slot = acquired
  }

  try {
    //Return statement
    return await new Promise<CubeDecodeResult>((arg0_resolve) => {
      let settled = false
      let settle = (arg0_res: CubeDecodeResult) => {
        if (settled)
          return
        settled = true
        slot!.active_reject = null
        slot!.worker.removeListener('message', on_msg)
        arg0_resolve(arg0_res)
      }
      let on_msg = (arg0_res: CubeDecodeResult) => {
        settle(arg0_res)
      }
      slot!.active_reject = (arg0_err: Error) => {
        settle({ error: arg0_err.message, global_sum: 0, idx: task.idx, mtime_ms: 0, ok: false })
      }
      if (slot!.dead) {
        settle({ error: 'Cube worker closed before dispatch', global_sum: 0, idx: task.idx, mtime_ms: 0, ok: false })
        return
      }
      slot!.worker.once('message', on_msg)
      try {
        slot!.worker.postMessage(task)
      } catch (arg0_post_err) {
        settle({ error: String(arg0_post_err), global_sum: 0, idx: task.idx, mtime_ms: 0, ok: false })
      }
    })
  } finally {
    if (!slot.dead) {
      slot.busy = false
      pumpCubeSlotWaiters()
    }
    if (!pool_slots.some((arg0_s) => arg0_s.busy) && pool_slot_waiters.length === 0) {
      if (pool_idle_timer)
        clearTimeout(pool_idle_timer)
      pool_idle_timer = setTimeout(() => {
        if (!pool_slots.some((arg0_s) => arg0_s.busy) && pool_slot_waiters.length === 0)
          void shutdownRasterCubeWorkersAsync()
      }, 30000)
      if (typeof pool_idle_timer.unref === 'function')
        pool_idle_timer.unref()
    }
  }
}
