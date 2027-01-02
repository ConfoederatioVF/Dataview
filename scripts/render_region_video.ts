/**
 * CLI entrypoint for high-throughput 3840x2160 regional video rendering from
 * `dataview_map_settings_v1` JSON presets (e.g. `E:\Videos\project_icarus\region_settings\world.json`).
 *
 * Usage:
 *   npm run render:region -- --preset E:\Videos\project_icarus\region_settings\world.json
 *   npm run render:region -- --preset world.json --start-sec 0 --duration-sec 1800 --workers 6
 *   npm run render:region -- --all-presets --resume
 *
 * @module scripts/render_region_video
 */

import fs from 'fs'
import path from 'path'
import {
  getVideoRenderConfig,
  type VideoRenderBackendId,
  type VideoRenderCodec,
  type VideoRenderFormat,
} from '../core/framework/config/video_render.ts'
import { runRegionRenderJob } from '../core/server/video_render/render_orchestrator.ts'

interface ParsedCliArgs {
  allPresets: boolean
  backend?: VideoRenderBackendId
  bitrateBps?: number
  chunkDurationSec?: number
  codec?: VideoRenderCodec
  concatMaster: boolean
  cq?: number
  dpr?: number
  durationSec?: number
  format?: VideoRenderFormat
  fpsDen?: number
  fpsNum?: number
  height?: number
  keepSlices: boolean
  nvencPreset?: string
  outputDir?: string
  preset?: string
  profile?: string
  resume: boolean
  serverUrl?: string
  silentAudio: boolean
  slicesPerChunk?: number
  startSec?: number
  verifyDecode: boolean
  width?: number
  workers?: number
}


/**
 * Parses a human-friendly bitrate flag (e.g. `28M`, `28000k`, `28000000`) into bits per second.
 *
 * @param {string} arg0_raw
 *
 * @returns {number}
 */
function parseBitrateFlag (arg0_raw: string): number {
  //Convert from parameters
  let s = arg0_raw.trim().toLowerCase()

  //Function body
  if (s.endsWith('m'))
    return Math.round(Number(s.slice(0, -1))*1000000)
  if (s.endsWith('k'))
    return Math.round(Number(s.slice(0, -1))*1000)
  return Math.round(Number(s))
}


/**
 * Parses a framerate flag (`23.976`, `24000/1001`, `24`, `30`, `60`) into exact rational integers.
 *
 * @param {string} arg0_raw
 *
 * @returns {{ fpsDen: number; fpsNum: number }}
 */
function parseFpsFlag (arg0_raw: string): { fpsDen: number; fpsNum: number } {
  //Convert from parameters
  let s = arg0_raw.trim()

  //Function body
  if (s.includes('/')) {
    let parts = s.split('/')
    let num = Math.round(Number(parts[0]))
    let den = Math.round(Number(parts[1]))
    if (num > 0 && den > 0)
      return { fpsDen: den, fpsNum: num }
  }
  let val = Number(s)
  if (Math.abs(val - 23.976) < 0.01 || Math.abs(val - 23.98) < 0.01)
    return { fpsDen: 1001, fpsNum: 24000 }
  if (Math.abs(val - 29.97) < 0.01)
    return { fpsDen: 1001, fpsNum: 30000 }
  if (Math.abs(val - 59.94) < 0.01)
    return { fpsDen: 1001, fpsNum: 60000 }
  return { fpsDen: 1, fpsNum: Math.max(1, Math.round(val)) }
}


/**
 * Parses CLI flags into strongly typed job options.
 *
 * @param {string[]} arg0_argv
 *
 * @returns {ParsedCliArgs}
 */
function parseCliArgs (arg0_argv: string[]): ParsedCliArgs {
  //Convert from parameters
  let argv = arg0_argv

  //Declare local instance variables
  let parsed: ParsedCliArgs = {
    allPresets: false,
    concatMaster: false,
    keepSlices: false,
    resume: false,
    silentAudio: false,
    verifyDecode: true,
  }

  //Function body
  for (let i = 0; i < argv.length; i++) {
    let token = argv[i]
    let eq_idx = token.indexOf('=')
    let key = eq_idx >= 0 ? token.slice(0, eq_idx) : token
    let val = eq_idx >= 0 ? token.slice(eq_idx + 1) : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : '')

    if (key === '--preset') parsed.preset = val
    else if (key === '--all-presets') parsed.allPresets = true
    else if (key === '--output-dir') parsed.outputDir = val
    else if (key === '--profile') parsed.profile = val
    else if (key === '--backend' && (val === 'webcodecs-nvenc' || val === 'webgl-nv12-ffmpeg')) parsed.backend = val
    else if (key === '--codec' && (val === 'h264' || val === 'hevc' || val === 'av1')) parsed.codec = val
    else if (key === '--format' && (val === 'mkv' || val === 'mp4')) parsed.format = val
    else if (key === '--bitrate') parsed.bitrateBps = parseBitrateFlag(val)
    else if (key === '--cq') parsed.cq = Number(val)
    else if (key === '--nvenc-preset') parsed.nvencPreset = val
    else if (key === '--fps') {
      let r = parseFpsFlag(val)
      parsed.fpsNum = r.fpsNum
      parsed.fpsDen = r.fpsDen
    }
    else if (key === '--dpr') parsed.dpr = Number(val)
    else if (key === '--width') parsed.width = Number(val)
    else if (key === '--height') parsed.height = Number(val)
    else if (key === '--chunk-sec') parsed.chunkDurationSec = Number(val)
    else if (key === '--start-sec') parsed.startSec = Number(val)
    else if (key === '--duration-sec') parsed.durationSec = Number(val)
    else if (key === '--workers') parsed.workers = Number(val)
    else if (key === '--slices-per-chunk') parsed.slicesPerChunk = Number(val)
    else if (key === '--server-url') parsed.serverUrl = val
    else if (key === '--resume') parsed.resume = true
    else if (key === '--silent-audio') parsed.silentAudio = true
    else if (key === '--concat-master') parsed.concatMaster = true
    else if (key === '--keep-slices') parsed.keepSlices = true
    else if (key === '--no-verify-decode') parsed.verifyDecode = false
  }

  //Return statement
  return parsed
}


/**
 * CLI main entrypoint.
 *
 * @returns {Promise<void>}
 */
async function main (): Promise<void> {
  //Declare local instance variables
  let args = parseCliArgs(process.argv.slice(2))
  let root_dir = path.resolve(import.meta.dirname, '..')
  let cfg = getVideoRenderConfig(root_dir)
  let preset_paths: string[] = []

  //Function body
  if (args.allPresets) {
    let dir = cfg.default_region_settings_dir
    if (!fs.existsSync(dir))
      throw new Error(`[RenderCLI] Region settings directory not found: ${dir}`)
    let files = fs.readdirSync(dir).filter((arg0_f) => arg0_f.endsWith('.json')).sort()
    for (let i = 0; i < files.length; i++)
      preset_paths.push(path.join(dir, files[i]))
  } else {
    let target = args.preset || 'world.json'
    let resolved = fs.existsSync(target)
      ? path.resolve(target)
      : path.join(cfg.default_region_settings_dir, target.endsWith('.json') ? target : `${target}.json`)
    if (!fs.existsSync(resolved))
      throw new Error(`[RenderCLI] Preset file not found: ${resolved}`)
    preset_paths.push(resolved)
  }

  for (let i = 0; i < preset_paths.length; i++) {
    let preset_fp = preset_paths[i]
    let preset_name = path.basename(preset_fp, path.extname(preset_fp))
    let out_dir = args.outputDir
      ? (preset_paths.length > 1 ? path.join(args.outputDir, preset_name) : args.outputDir)
      : path.join(cfg.default_output_root, preset_name)

    console.log(`\n=== Rendering Region Preset: ${preset_name} ===`)
    let result = await runRegionRenderJob({
      backend: args.backend,
      bitrateBps: args.bitrateBps,
      chunkDurationSec: args.chunkDurationSec,
      codec: args.codec,
      concatMaster: args.concatMaster,
      cq: args.cq,
      dpr: args.dpr,
      durationSec: args.durationSec,
      format: args.format,
      fpsDen: args.fpsDen,
      fpsNum: args.fpsNum,
      height: args.height,
      keepSlices: args.keepSlices,
      nvencPreset: args.nvencPreset,
      outputDir: out_dir,
      presetPath: preset_fp,
      profile: args.profile,
      resume: args.resume,
      rootDir: root_dir,
      serverUrl: args.serverUrl,
      silentAudio: args.silentAudio,
      slicesPerChunk: args.slicesPerChunk,
      startSec: args.startSec,
      verifyDecode: args.verifyDecode,
      width: args.width,
      workers: args.workers,
    })

    console.log(
      `=== Completed ${preset_name}: ${result.chunkPaths.length} chunk(s) in ${result.totalWallSec.toFixed(1)}s | ` +
      `AGG=${result.aggregateFps.toFixed(1)} fps (${result.realtimeMultiplier.toFixed(2)}x RT) | out=${result.outputDir} ===`
    )
  }
  process.exit(0)
}

main().catch((arg0_err) => {
  console.error('[RenderCLI] Fatal error:', arg0_err)
  process.exit(1)
})

