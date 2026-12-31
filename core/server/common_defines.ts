import fs from 'fs'
import JSON5 from 'json5'
import path from 'path'

export interface CommonDefinesConfig {
  port: number
  video_render_port: number
}

export interface ResolvedCommonDefines extends CommonDefinesConfig {
  mtimeMs: number
}

export let DEFAULT_COMMON_DEFINES: CommonDefinesConfig = {
  port: 15000,
  video_render_port: 15001,
}

let cached_defines_by_dir = new Map<string, ResolvedCommonDefines>()
let project_root_dir = path.resolve(import.meta.dirname, '../..')

export let CommonDefines = {
  /**
   * Clears cached common definitions so subsequent lookups re-parse from disk.
   *
   * @returns {void}
   */
  clearCache: function (): void {
    //Function body
    cached_defines_by_dir.clear()
  },


  /**
   * Loads and resolves common definitions from `common/defines/common_defines.json5`,
   * automatically invalidating cache entries if the file modification timestamp changes.
   *
   * @param {string} [arg0_config_dir]
   *
   * @returns {ResolvedCommonDefines}
   */
  get: function (arg0_config_dir?: string): ResolvedCommonDefines {
    //Convert from parameters
    let config_dir = arg0_config_dir
      ? path.resolve(arg0_config_dir)
      : path.join(project_root_dir, 'common')

    //Declare local instance variables
    let cached_entry = cached_defines_by_dir.get(config_dir)
    let current_mtime = 0
    let defines_path = path.join(config_dir, 'defines', 'common_defines.json5')
    let parsed_json: any
    let raw_text: string
    let resolved_entry: ResolvedCommonDefines
    let resolved_port = DEFAULT_COMMON_DEFINES.port
    let resolved_video_render_port = DEFAULT_COMMON_DEFINES.video_render_port

    //Guard clauses
    if (!fs.existsSync(defines_path)) {
      return {
        mtimeMs: 0,
        port: resolved_port,
        video_render_port: resolved_video_render_port,
      }
    }

    //Function body
    try {
      current_mtime = fs.statSync(defines_path).mtimeMs
      if (cached_entry && cached_entry.mtimeMs === current_mtime)
        return cached_entry

      raw_text = fs.readFileSync(defines_path, 'utf-8')
      parsed_json = JSON5.parse(raw_text)
      if (parsed_json && typeof parsed_json === 'object' && parsed_json.port !== undefined) {
        let parsed_port = Number(parsed_json.port)
        if (Number.isInteger(parsed_port) && parsed_port >= 1 && parsed_port <= 65535) {
          resolved_port = parsed_port
        } else {
          console.error(
            '[CommonDefines] Invalid port in common/defines/common_defines.json5; falling back to default:',
            parsed_json.port
          )
        }
      }
      if (parsed_json && typeof parsed_json === 'object' && parsed_json.video_render_port !== undefined) {
        let parsed_render_port = Number(parsed_json.video_render_port)
        if (Number.isInteger(parsed_render_port) && parsed_render_port >= 1 && parsed_render_port <= 65535) {
          resolved_video_render_port = parsed_render_port
        } else {
          console.error(
            '[CommonDefines] Invalid video_render_port in common/defines/common_defines.json5; falling back to default:',
            parsed_json.video_render_port
          )
        }
      }
    } catch (arg0_err) {
      console.error('[CommonDefines] Failed to parse common/defines/common_defines.json5:', arg0_err)
    }

    resolved_entry = {
      mtimeMs: current_mtime,
      port: resolved_port,
      video_render_port: resolved_video_render_port,
    }
    cached_defines_by_dir.set(config_dir, resolved_entry)

    //Return statement
    return resolved_entry
  },


  /**
   * Returns the configured TCP port from `common/defines/common_defines.json5`.
   *
   * @param {string} [arg0_config_dir]
   *
   * @returns {number}
   */
  getPort: function (arg0_config_dir?: string): number {
    //Convert from parameters
    let config_dir = arg0_config_dir

    //Return statement
    return CommonDefines.get(config_dir).port
  },


  /**
   * Returns the resolved Dataview repository root directory.
   *
   * @returns {string}
   */
  getProjectRoot: function (): string {
    //Return statement
    return project_root_dir
  },


  /**
   * Returns the dedicated TCP port required for URL-based video render pathways from `common/defines/common_defines.json5`.
   *
   * @param {string} [arg0_config_dir]
   *
   * @returns {number}
   */
  getVideoRenderPort: function (arg0_config_dir?: string): number {
    //Convert from parameters
    let config_dir = arg0_config_dir

    //Return statement
    return CommonDefines.get(config_dir).video_render_port
  },
}
