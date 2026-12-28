/**
 * Lossless FFmpeg chunk assembly (`-f concat -c copy`), video verification probe,
 * crash-safe resumable manifest management, and full-master concat list generation.
 *
 * @module core/server/video_render/render_chunk_assembler
 */

import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import ffmpegPath from 'ffmpeg-static'
import type { PlannedRenderChunk, RenderPlan } from './render_schedule_planner.ts'

export interface ProbedVideoInfo {
  codec: string
  durationSec: number
  fpsStr: string
  height: number
  ok: boolean
  pixFmt: string
  rawSummary: string
  sizeBytes: number
  width: number
}

export interface ChunkManifestRecord {
  chunkIndex: number
  durationSec: number
  endFrameExclusive: number
  endSec: number
  filename: string
  frameCount: number
  probed?: ProbedVideoInfo
  realtimeMultiplier?: number
  renderWallSec?: number
  sizeBytes?: number
  startFrame: number
  startSec: number
  status: 'complete' | 'pending'
}

export interface RenderManifest {
  backend: string
  codec: string
  createdAt: string
  fpsDen: number
  fpsNum: number
  height: number
  presetName: string
  presetPath: string
  totalDurationSec: number
  updatedAt: string
  width: number
  chunks: ChunkManifestRecord[]
}


/**
 * Spawns `ffmpeg-static` and resolves with stderr output on exit code 0.
 *
 * @param {string[]} arg0_args
 *
 * @returns {Promise<{ code: number; stderr: string }>}
 */
export function runFfmpegCommand (arg0_args: string[]): Promise<{ code: number; stderr: string }> {
  //Convert from parameters
  let args = arg0_args
  let ff_bin = (ffmpegPath as unknown) as string

  //Return statement
  return new Promise((arg0_resolve, arg1_reject) => {
    let proc = spawn(ff_bin, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr_parts: string[] = []
    proc.stderr?.on('data', (arg0_d: Buffer) => stderr_parts.push(arg0_d.toString('utf8')))
    proc.once('error', (arg0_err) => arg1_reject(arg0_err))
    proc.once('close', (arg0_code) => {
      arg0_resolve({ code: arg0_code ?? 1, stderr: stderr_parts.join('') })
    })
  })
}


/**
 * Probes a rendered video file with `ffmpeg -i` to extract dimensions, codec, pixel format, fps, and duration.
 *
 * @param {string} arg0_video_path
 *
 * @returns {Promise<ProbedVideoInfo>}
 */
export async function probeVideoFile (arg0_video_path: string): Promise<ProbedVideoInfo> {
  //Convert from parameters
  let video_path = arg0_video_path

  //Guard clauses
  if (!fs.existsSync(video_path)) {
    return {
      codec: '',
      durationSec: 0,
      fpsStr: '',
      height: 0,
      ok: false,
      pixFmt: '',
      rawSummary: 'missing',
      sizeBytes: 0,
      width: 0,
    }
  }

  //Function body
  let size_bytes = fs.statSync(video_path).size
  let res = await runFfmpegCommand(['-hide_banner', '-i', video_path])
  let stderr = res.stderr

  let dur_match = stderr.match(/Duration:\s*(\d+):(\d+):([\d.]+)/)
  let duration_sec = dur_match
    ? Number(dur_match[1])*3600 + Number(dur_match[2])*60 + Number(dur_match[3])
    : 0
  let stream_line = stderr.split(/\r?\n/).find((arg0_l) => arg0_l.includes('Video:')) || ''
  let res_match = stream_line.match(/(\d{3,5})x(\d{3,5})/)
  let fps_match = stream_line.match(/([\d.]+)\s*fps/)
  let codec_match = stream_line.match(/Video:\s*([a-zA-Z0-9_]+)/)
  let pix_match = stream_line.match(/,\s*(yuv[a-z0-9_]+(?:\([^)]*\))?)/)

  let width = res_match ? Number(res_match[1]) : 0
  let height = res_match ? Number(res_match[2]) : 0

  //Return statement
  return {
    codec: codec_match ? codec_match[1] : '',
    durationSec: Math.round(duration_sec*100)/100,
    fpsStr: fps_match ? fps_match[1] : '',
    height,
    ok: size_bytes > 4096 && width > 0 && height > 0 && duration_sec > 0,
    pixFmt: pix_match ? pix_match[1] : '',
    rawSummary: stream_line.trim(),
    sizeBytes: size_bytes,
    width,
  }
}


/**
 * Verifies container/bitstream packet integrity across the entire file (`-c:v copy -f null -`, ~1–2 s)
 * plus real H.264/HEVC pixel-decode verification across distributed GOP windows (start, quartiles, end).
 * Pass `arg1_full_pixel_decode = true` to decode every frame in the file.
 *
 * @param {string} arg0_video_path
 * @param {boolean} [arg1_full_pixel_decode=false]
 *
 * @returns {Promise<{ errors: string; ok: boolean }>}
 */
export async function verifyVideoDecodeIntegrity (
  arg0_video_path: string,
  arg1_full_pixel_decode: boolean = false
): Promise<{ errors: string; ok: boolean }> {
  //Convert from parameters
  let full_decode = Boolean(arg1_full_pixel_decode)
  let video_path = arg0_video_path

  //Function body
  if (full_decode) {
    let res = await runFfmpegCommand(['-hide_banner', '-v', 'error', '-i', video_path, '-f', 'null', '-'])
    let trimmed = res.stderr.trim()
    return {
      errors: trimmed,
      ok: res.code === 0 && trimmed.length === 0,
    }
  }

  //1. Full-file container & bitstream packet integrity check (all 100% of packets)
  let copy_res = await runFfmpegCommand(['-hide_banner', '-v', 'error', '-i', video_path, '-c:v', 'copy', '-f', 'null', '-'])
  if (copy_res.code !== 0 || copy_res.stderr.trim().length > 0) {
    return {
      errors: copy_res.stderr.trim() || `FFmpeg packet scan exited with code ${copy_res.code}`,
      ok: false,
    }
  }

  //2. Real pixel-decode spot-check across 6 distributed GOP windows (start, 20%, 40%, 60%, 80%, tail)
  let probed = await probeVideoFile(video_path)
  if (!probed.ok)
    return { errors: 'Probe failed during decode verification.', ok: false }

  let dur = probed.durationSec
  let sample_secs: number[] = dur <= 15
    ? [0]
    : [0, Math.floor(dur*0.2), Math.floor(dur*0.4), Math.floor(dur*0.6), Math.floor(dur*0.8), Math.max(0, Math.floor(dur - 2))]

  let checks = await Promise.all(
    sample_secs.map((arg0_s) =>
      runFfmpegCommand([
        '-hide_banner',
        '-v', 'error',
        '-noaccurate_seek',
        '-ss', String(arg0_s),
        '-i', video_path,
        '-frames:v', '4',
        '-f', 'null',
        '-',
      ])
    )
  )

  for (let i = 0; i < checks.length; i++) {
    let c = checks[i]
    let err = c.stderr.trim()
    if (c.code !== 0 || err.length > 0) {
      return {
        errors: `Window @${sample_secs[i].toFixed(1)}s: ${err || `code ${c.code}`}`,
        ok: false,
      }
    }
  }

  //Return statement
  return {
    errors: '',
    ok: true,
  }
}


/**
 * Losslessly stitches ordered GOP-aligned slice videos into a single 1-hour chunk file.
 *
 * @param {string[]} arg0_slice_paths
 * @param {string} arg1_chunk_output_path
 * @param {{ format: 'mkv' | 'mp4'; silentAudio?: boolean }} arg2_options
 *
 * @returns {Promise<ProbedVideoInfo>}
 */
export async function assembleChunkFromSlices (
  arg0_slice_paths: string[],
  arg1_chunk_output_path: string,
  arg2_options: { format: 'mkv' | 'mp4'; silentAudio?: boolean }
): Promise<ProbedVideoInfo> {
  //Convert from parameters
  let chunk_out = path.resolve(arg1_chunk_output_path)
  let opts = arg2_options
  let slice_paths = arg0_slice_paths

  //Guard clauses
  if (slice_paths.length === 0)
    throw new Error('[RenderChunkAssembler] Cannot assemble chunk with 0 slices.')

  //Function body
  fs.mkdirSync(path.dirname(chunk_out), { recursive: true })
  let tmp_out = `${chunk_out}.assembling.${opts.format}`

  if (slice_paths.length === 1 && !opts.silentAudio && opts.format === 'mkv') {
    fs.copyFileSync(slice_paths[0], tmp_out)
  } else {
    let list_path = `${chunk_out}.concat.txt`
    let list_lines = slice_paths.map((arg0_p) => `file '${path.resolve(arg0_p).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
    fs.writeFileSync(list_path, list_lines.join('\n') + '\n', 'utf8')

    let args: string[] = [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'concat',
      '-safe', '0',
      '-i', list_path,
    ]
    if (opts.silentAudio) {
      args.push(
        '-f', 'lavfi',
        '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
        '-map', '0:v:0',
        '-map', '1:a:0',
        '-c:v', 'copy',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-shortest'
      )
    } else {
      args.push('-c:v', 'copy')
    }
    if (opts.format === 'mp4')
      args.push('-movflags', '+faststart')
    args.push(tmp_out)

    try {
      let res = await runFfmpegCommand(args)
      if (res.code !== 0)
        throw new Error(`[RenderChunkAssembler] FFmpeg concat failed (code ${res.code}): ${res.stderr}`)
    } finally {
      if (fs.existsSync(list_path))
        fs.unlinkSync(list_path)
    }
  }

  let probed = await probeVideoFile(tmp_out)
  if (!probed.ok) {
    if (fs.existsSync(tmp_out))
      fs.unlinkSync(tmp_out)
    throw new Error(`[RenderChunkAssembler] Assembled chunk failed probe: ${chunk_out}`)
  }

  if (fs.existsSync(chunk_out))
    fs.unlinkSync(chunk_out)
  fs.renameSync(tmp_out, chunk_out)

  //Return statement
  return probed
}


/**
 * Loads an existing manifest for resume or initialises a fresh manifest for `arg0_plan`.
 *
 * @param {RenderPlan} arg0_plan
 * @param {string} arg1_output_dir
 * @param {{ backend: string; codec: string; height: number; width: number }} arg2_meta
 *
 * @returns {RenderManifest}
 */
export function loadOrCreateRenderManifest (
  arg0_plan: RenderPlan,
  arg1_output_dir: string,
  arg2_meta: { backend: string; codec: string; height: number; width: number }
): RenderManifest {
  //Convert from parameters
  let meta = arg2_meta
  let output_dir = arg1_output_dir
  let plan = arg0_plan

  //Declare local instance variables
  let manifest_path = path.join(output_dir, `${plan.presetName}_manifest.json`)
  let now_iso = new Date().toISOString()

  //Function body
  if (fs.existsSync(manifest_path)) {
    try {
      let existing = JSON.parse(fs.readFileSync(manifest_path, 'utf8')) as RenderManifest
      if (existing && Array.isArray(existing.chunks) && existing.chunks.length === plan.chunks.length)
        return existing
    } catch {}
  }

  let fresh: RenderManifest = {
    backend: meta.backend,
    chunks: plan.chunks.map((arg0_c: PlannedRenderChunk) => ({
      chunkIndex: arg0_c.chunkIndex,
      durationSec: Math.round(arg0_c.durationSec*100)/100,
      endFrameExclusive: arg0_c.endFrameExclusive,
      endSec: Math.round(arg0_c.endSec*100)/100,
      filename: arg0_c.filename,
      frameCount: arg0_c.frameCount,
      startFrame: arg0_c.startFrame,
      startSec: Math.round(arg0_c.startSec*100)/100,
      status: 'pending',
    })),
    codec: meta.codec,
    createdAt: now_iso,
    fpsDen: plan.fpsDen,
    fpsNum: plan.fpsNum,
    height: meta.height,
    presetName: plan.presetName,
    presetPath: plan.presetPath,
    totalDurationSec: Math.round(plan.windowDurationSec*100)/100,
    updatedAt: now_iso,
    width: meta.width,
  }

  //Return statement
  return fresh
}


/**
 * Persists the render manifest and updates the FFmpeg master concat list (`<preset>_concat.txt`).
 *
 * @param {RenderManifest} arg0_manifest
 * @param {string} arg1_output_dir
 *
 * @returns {void}
 */
export function saveRenderManifestAndConcatList (
  arg0_manifest: RenderManifest,
  arg1_output_dir: string
): void {
  //Convert from parameters
  let manifest = arg0_manifest
  let output_dir = arg1_output_dir

  //Function body
  fs.mkdirSync(output_dir, { recursive: true })
  manifest.updatedAt = new Date().toISOString()
  let manifest_path = path.join(output_dir, `${manifest.presetName}_manifest.json`)
  fs.writeFileSync(manifest_path, JSON.stringify(manifest, null, 2) + '\n', 'utf8')

  let concat_path = path.join(output_dir, `${manifest.presetName}_concat.txt`)
  let lines = manifest.chunks.map((arg0_c) => `file '${arg0_c.filename.replace(/'/g, "'\\''")}'`)
  fs.writeFileSync(concat_path, lines.join('\n') + '\n', 'utf8')
}

