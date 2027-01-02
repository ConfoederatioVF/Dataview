/**
 * Node-compatible loader for project-wide 4K regional video rendering configuration.
 *
 * @module core/framework/config/video_render
 */

import fs from 'fs'
import path from 'path'
import JSON5 from 'json5'

export type VideoRenderBackendId = 'webcodecs-nvenc' | 'webgl-nv12-ffmpeg'
export type VideoRenderCodec = 'av1' | 'h264' | 'hevc'
export type VideoRenderFormat = 'mkv' | 'mp4'

export interface VideoRenderProfileConfig {
  bitrate_bps: number
  codec: VideoRenderCodec
  cq: number
  dpr: number
  format: VideoRenderFormat
  fps_den: number
  fps_num: number
  gop_frames: number
  height: number
  maxrate_bps: number
  nvenc_preset: string
  width: number
}

export interface VideoRenderConfig {
  chunk_duration_sec: number
  default_backend: VideoRenderBackendId
  default_output_root: string
  default_profile: string
  default_region_settings_dir: string
  default_workers: number
  frame_ready_timeout_ms: number
  max_workers: number
  preroll_max_steps: number
  preroll_years: number
  profiles: Record<string, VideoRenderProfileConfig>
  slice_max_retries: number
  slice_stall_timeout_ms: number
  tile_cache_dir: string
}

export let DEFAULT_VIDEO_RENDER_PROFILE: VideoRenderProfileConfig = {
  bitrate_bps: 28000000,
  codec: 'h264',
  cq: 18,
  dpr: 1.5,
  format: 'mkv',
  fps_den: 1001,
  fps_num: 24000,
  gop_frames: 48,
  height: 2160,
  maxrate_bps: 42000000,
  nvenc_preset: 'p3',
  width: 3840,
}

export let DEFAULT_VIDEO_RENDER_CONFIG: VideoRenderConfig = {
  chunk_duration_sec: 3600,
  default_backend: 'webcodecs-nvenc',
  default_output_root: 'E:/Videos/project_icarus/v2_renders',
  default_profile: 'icarus_4k_23976',
  default_region_settings_dir: 'E:/Videos/project_icarus/region_settings',
  default_workers: 4,
  frame_ready_timeout_ms: 30000,
  max_workers: 8,
  preroll_max_steps: 24,
  preroll_years: 25,
  profiles: {
    icarus_4k_23976: DEFAULT_VIDEO_RENDER_PROFILE,
  },
  slice_max_retries: 2,
  slice_stall_timeout_ms: 90000,
  tile_cache_dir: 'data/0.cache/render_tile_cache',
}

let cached_config: VideoRenderConfig | null = null
let cached_mtime = 0


/**
 * Clears cached video render configuration so the next lookup reloads from disk.
 *
 * @returns {void}
 */
export function clearVideoRenderConfigCache (): void {
  //Function body
  cached_config = null
  cached_mtime = 0
}


/**
 * Loads `common/defines/video_render_defines.json5` with fallback to built-in defaults.
 *
 * @param {string} [arg0_root_dir]
 *
 * @returns {VideoRenderConfig}
 */
export function getVideoRenderConfig (arg0_root_dir?: string): VideoRenderConfig {
  //Convert from parameters
  let root_dir = arg0_root_dir || process.cwd()

  //Declare local instance variables
  let cfg_path = path.resolve(root_dir, 'common/defines/video_render_defines.json5')

  //Function body
  try {
    if (typeof fs !== 'undefined' && fs.existsSync(cfg_path)) {
      let st = fs.statSync(cfg_path)
      if (cached_config && cached_mtime === st.mtimeMs)
        return cached_config
      let parsed = JSON5.parse(fs.readFileSync(cfg_path, 'utf8')) as Partial<VideoRenderConfig>
      cached_config = {
        ...DEFAULT_VIDEO_RENDER_CONFIG,
        ...parsed,
        profiles: {
          ...DEFAULT_VIDEO_RENDER_CONFIG.profiles,
          ...(parsed.profiles || {}),
        },
      }
      cached_mtime = st.mtimeMs
      return cached_config
    }
  } catch (arg0_err) {
    console.error('[VideoRenderConfig] Failed reading video_render_defines.json5:', arg0_err)
  }

  //Return statement
  return DEFAULT_VIDEO_RENDER_CONFIG
}


/**
 * Resolves a named profile from `VideoRenderConfig`, falling back to `default_profile`.
 *
 * @param {VideoRenderConfig} arg0_cfg
 * @param {string} [arg1_profile_name]
 *
 * @returns {VideoRenderProfileConfig}
 */
export function resolveVideoRenderProfile (
  arg0_cfg: VideoRenderConfig,
  arg1_profile_name?: string
): VideoRenderProfileConfig {
  //Convert from parameters
  let cfg = arg0_cfg
  let profile_name = arg1_profile_name || cfg.default_profile || 'icarus_4k_23976'

  //Declare local instance variables
  let matched = cfg.profiles[profile_name] || cfg.profiles[cfg.default_profile] || DEFAULT_VIDEO_RENDER_PROFILE

  //Return statement
  return {
    ...DEFAULT_VIDEO_RENDER_PROFILE,
    ...matched,
  }
}

