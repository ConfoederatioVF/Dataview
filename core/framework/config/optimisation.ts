import fs from 'fs'
import path from 'path'
import JSON5 from 'json5'

export interface AtlasSubadminScalingConfig {
  auto_refresh_stale_caches?: boolean
  background_recompile?: boolean
  compile_concurrency?: number
  enable_binary_store?: boolean
  enable_binary_wire?: boolean
  enable_v3_archive?: boolean
  globe_subdivision_deg?: number
  io_concurrency?: number
  io_gap_bridge_bytes?: number
  io_max_run_bytes?: number
  lod_simplify_deg?: [number, number, number, number]
  lod_skerry_deg?: [number, number, number, number]
  lod_zoom_thresholds?: [number, number, number]
  max_geometry_pages_in_ram?: number
  max_response_cache_entries?: number
  max_response_cache_mb?: number
  overscan_pad_factor?: number
  prewarm_background_chunk_kb?: number
  prewarm_background_idle_delay_ms?: number
  prewarm_background_lods?: boolean
  prewarm_foreground_grace_ms?: number
  prewarm_high_lods_min_ram_gb?: number
  prewarm_levels?: string[]
  prewarm_lod0?: boolean
  prewarm_on_boot?: boolean
  refresh_check_interval_ms?: number
  skerry_cull_lod0_deg?: number
  skerry_cull_lod1_deg?: number
  source_mtime_ttl_ms?: number
}

export interface DemographicsScalingConfig {
  background_recompile?: boolean
  compile_concurrency?: number
  io_concurrency?: number
  max_demo_cubes_in_ram?: number
  max_response_cache_entries?: number
  max_sector_cubes_in_ram?: number
  max_span_cache_entries?: number
  prewarm_on_raster_file?: boolean
  source_mtime_ttl_ms?: number
}

export interface RasterStreamingConfig {
  auto_refresh_stale_caches?: boolean
  background_recompile?: boolean
  compile_concurrency?: number
  enable_binary_wire?: boolean
  enable_gpu_shader?: boolean
  enable_lod_progressive?: boolean
  enable_pack_archive?: boolean
  enable_striped_wire_v2?: boolean
  enabled?: boolean
  io_concurrency?: number
  lod0_resolution?: [number, number]
  max_full_ram_mb?: number
  max_lod0_ram_mb?: number
  prewarm_on_boot?: boolean
  prewarm_years?: number[]
  refresh_check_interval_ms?: number
  refresh_settle_ms?: number
  source_mtime_ttl_ms?: number
  stream_chunk_bytes?: number
  stripe_count?: number
  worker_decode_threads?: number
}

export interface ResourceLimitsConfig {
  compiler_below_normal_priority?: boolean
  compiler_max_heap_mb?: number
  compiler_yield_ms?: number
  lint_max_threads?: number
  server_max_heap_mb?: number
}

export interface StadesterScalingConfig {
  background_recompile?: boolean
  compile_concurrency?: number
  enable_accel_sidecar?: boolean
  enable_binary_store?: boolean
  enable_progressive_streaming?: boolean
  enable_viewport_tiles?: boolean
  enable_wire_v3?: boolean
  label_candidate_multiplier?: number
  label_collision_cell_h?: number
  label_collision_cell_w?: number
  label_min_pop_base?: number
  max_response_cache_entries?: number
  max_response_cache_mb?: number
  source_mtime_ttl_ms?: number
  stream_chunk_size?: number
  stream_initial_chunk_size?: number
  stream_min_cities_threshold?: number
  tile_fetch_zoom_threshold?: number
  tile_max_cities_per_tile?: number
  timeseries_log_thin_rel_tol?: number
  worker_chunk_coalesce_ms?: number
  worker_defer_during_interaction_ms?: number
}

export interface HollingerVectorScalingConfig {
  background_recompile?: boolean
  compile_concurrency?: number
  enable_binary_wire?: boolean
  globe_subdivision_deg?: number
  lod_hole_deg?: [number, number, number, number]
  lod_simplify_deg?: [number, number, number, number]
  lod_skerry_deg?: [number, number, number, number]
  lod_tile_deg?: [number, number, number, number]
  lod_zoom_thresholds?: [number, number, number]
  max_response_cache_mb?: number
  max_tile_cache_mb?: number
  overscan_pad_factor?: number
  prewarm_lod0_on_boot?: boolean
  timeline_window_frames?: number
}

export interface OptimisationConfig {
  atlas_subadmin_scaling?: AtlasSubadminScalingConfig
  demographics_scaling?: DemographicsScalingConfig
  downsampling_method?: 'average' | 'sum'
  downsampling_resolution?: [number, number]
  enabled?: boolean
  hollinger_vector_scaling?: HollingerVectorScalingConfig
  raster_streaming?: RasterStreamingConfig
  resource_limits?: ResourceLimitsConfig
  stadester_scaling?: StadesterScalingConfig
}

export interface OptimisationInfo {
  config: OptimisationConfig
  height: number
  method: 'average' | 'sum'
  mtimeMs: number
  rasterConfigSig: string
  width: number
}

export let DEFAULT_ATLAS_SUBADMIN_SCALING_CONFIG: Required<AtlasSubadminScalingConfig> = {
  auto_refresh_stale_caches: true,
  background_recompile: true,
  compile_concurrency: 8,
  enable_binary_store: true,
  enable_binary_wire: true,
  enable_v3_archive: true,
  globe_subdivision_deg: 10,
  io_concurrency: 2,
  io_gap_bridge_bytes: 1572864,
  io_max_run_bytes: 8388608,
  lod_simplify_deg: [0.14, 0.045, 0.008, 0.0008],
  lod_skerry_deg: [0.15, 0.04, 0.008, 0.001],
  lod_zoom_thresholds: [2.8, 4.5, 7.0],
  max_geometry_pages_in_ram: 12000,
  max_response_cache_entries: 600,
  max_response_cache_mb: 256,
  overscan_pad_factor: 0.5,
  prewarm_background_chunk_kb: 2048,
  prewarm_background_idle_delay_ms: 2000,
  prewarm_background_lods: true,
  prewarm_foreground_grace_ms: 400,
  prewarm_high_lods_min_ram_gb: 24,
  prewarm_levels: ['adm0_defacto', 'adm0_dejure', 'adm1', 'adm2', 'adm3'],
  prewarm_lod0: true,
  prewarm_on_boot: true,
  refresh_check_interval_ms: 60000,
  skerry_cull_lod0_deg: 0.04,
  skerry_cull_lod1_deg: 0.006,
  source_mtime_ttl_ms: 30000,
}

export let DEFAULT_DEMOGRAPHICS_SCALING_CONFIG: Required<DemographicsScalingConfig> = {
  background_recompile: false,
  compile_concurrency: 12,
  io_concurrency: 3,
  max_demo_cubes_in_ram: 12,
  max_response_cache_entries: 500,
  max_sector_cubes_in_ram: 32,
  max_span_cache_entries: 500,
  prewarm_on_raster_file: true,
  source_mtime_ttl_ms: 30000,
}

export let DEFAULT_RASTER_STREAMING_CONFIG: Required<RasterStreamingConfig> = {
  auto_refresh_stale_caches: true,
  background_recompile: true,
  compile_concurrency: 6,
  enable_binary_wire: true,
  enable_gpu_shader: true,
  enable_lod_progressive: false,
  enable_pack_archive: true,
  enable_striped_wire_v2: true,
  enabled: true,
  io_concurrency: 2,
  lod0_resolution: [240, 120],
  max_full_ram_mb: 512,
  max_lod0_ram_mb: 128,
  prewarm_on_boot: false,
  prewarm_years: [1950],
  refresh_check_interval_ms: 60000,
  refresh_settle_ms: 8000,
  source_mtime_ttl_ms: 30000,
  stream_chunk_bytes: 4194304,
  stripe_count: 16,
  worker_decode_threads: 12,
}

export let DEFAULT_RESOURCE_LIMITS_CONFIG: Required<ResourceLimitsConfig> = {
  compiler_below_normal_priority: true,
  compiler_max_heap_mb: 2048,
  compiler_yield_ms: 15,
  lint_max_threads: 2,
  server_max_heap_mb: 16384,
}

export let DEFAULT_STADESTER_SCALING_CONFIG: Required<StadesterScalingConfig> = {
  background_recompile: true,
  compile_concurrency: 4,
  enable_accel_sidecar: true,
  enable_binary_store: true,
  enable_progressive_streaming: true,
  enable_viewport_tiles: true,
  enable_wire_v3: true,
  label_candidate_multiplier: 3,
  label_collision_cell_h: 32,
  label_collision_cell_w: 72,
  label_min_pop_base: 500000,
  max_response_cache_entries: 400,
  max_response_cache_mb: 192,
  source_mtime_ttl_ms: 30000,
  stream_chunk_size: 40000,
  stream_initial_chunk_size: 400,
  stream_min_cities_threshold: 25001,
  tile_fetch_zoom_threshold: 3.5,
  tile_max_cities_per_tile: 2500,
  timeseries_log_thin_rel_tol: 0.0025,
  worker_chunk_coalesce_ms: 40,
  worker_defer_during_interaction_ms: 40,
}

export let DEFAULT_HOLLINGER_VECTOR_SCALING_CONFIG: Required<HollingerVectorScalingConfig> = {
  background_recompile: true,
  compile_concurrency: 8,
  enable_binary_wire: true,
  globe_subdivision_deg: 7.5,
  lod_hole_deg: [0.35, 0.10, 0.025, 0.0],
  lod_simplify_deg: [0.15, 0.045, 0.016, 0.0],
  lod_skerry_deg: [0.30, 0.08, 0.024, 0.0],
  lod_tile_deg: [15, 10, 10, 10],
  lod_zoom_thresholds: [2.8, 4.7, 6.6],
  max_response_cache_mb: 128,
  max_tile_cache_mb: 256,
  overscan_pad_factor: 0.25,
  prewarm_lod0_on_boot: true,
  timeline_window_frames: 80,
}

export let DEFAULT_OPTIMISATION_CONFIG: OptimisationConfig = {
  atlas_subadmin_scaling: DEFAULT_ATLAS_SUBADMIN_SCALING_CONFIG,
  demographics_scaling: DEFAULT_DEMOGRAPHICS_SCALING_CONFIG,
  downsampling_method: 'sum',
  downsampling_resolution: [1920, 1080],
  enabled: true,
  hollinger_vector_scaling: DEFAULT_HOLLINGER_VECTOR_SCALING_CONFIG,
  raster_streaming: DEFAULT_RASTER_STREAMING_CONFIG,
  resource_limits: DEFAULT_RESOURCE_LIMITS_CONFIG,
  stadester_scaling: DEFAULT_STADESTER_SCALING_CONFIG,
}

let cached_last_check_ms = 0
let cached_mtime = 0
let cached_opt_info: OptimisationInfo | null = null

/**
 * Clears cached optimisation configuration so the next read re-parses from disk immediately.
 *
 * @returns {void}
 */
export function clearOptimisationConfigCache (): void {
  //Function body
  cached_last_check_ms = 0
  cached_mtime = 0
  cached_opt_info = null
}

/**
 * Returns current downsampling and optimisation configuration, tracking file modification timestamp.
 *
 * @returns {OptimisationInfo}
 */
export function getOptimisationConfig (): OptimisationInfo {
  //Declare local instance variables
  let config: OptimisationConfig = DEFAULT_OPTIMISATION_CONFIG
  let config_path = path.resolve(process.cwd(), 'common/defines/optimisation_defines.json5')
  let current_mtime = 0
  let dst_h = 1080
  let dst_w = 1920
  let method: 'average' | 'sum' = 'sum'
  let now_ms = Date.now()

  //Guard clauses
  if (cached_opt_info && (now_ms - cached_last_check_ms) < 1000)
    return cached_opt_info

  //Function body
  cached_last_check_ms = now_ms
  try {
    if (typeof fs !== 'undefined' && fs.existsSync && fs.existsSync(config_path)) {
      let st = fs.statSync(config_path)
      current_mtime = st.mtimeMs

      if (cached_opt_info && cached_mtime === current_mtime)
        return cached_opt_info

      let raw = fs.readFileSync(config_path, 'utf8')
      config = JSON5.parse(raw)
      cached_mtime = current_mtime
    }
  } catch (arg0_err) {
    console.error('[OptimisationConfig] Error reading optimisation_defines.json5:', arg0_err)
  }

  if (Array.isArray(config.downsampling_resolution) && config.downsampling_resolution.length >= 2) {
    dst_w = config.downsampling_resolution[0]
    dst_h = config.downsampling_resolution[1]
  }
  if (config.downsampling_method === 'average' || config.downsampling_method === 'sum')
    method = config.downsampling_method

  cached_opt_info = {
    config,
    height: dst_h,
    method,
    mtimeMs: current_mtime,
    rasterConfigSig: `${dst_w}x${dst_h}:${method}`,
    width: dst_w,
  }

  //Return statement
  return cached_opt_info
}
