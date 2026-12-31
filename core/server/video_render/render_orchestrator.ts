/**
 * Top-level regional video rendering orchestrator coordinating:
 * - Self-contained production `vite preview` server lifecycle (or attaching to `--server-url`).
 * - Server-side API warm-up (`/api/layers`).
 * - Schedule planning (`1h` chunks subdivided into GOP-aligned parallel work slices).
 * - Resumable chunk execution through `RenderWorkerPool` + `RenderFrameServer`.
 * - Lossless FFmpeg chunk assembly, `ffprobe`/bitstream verification, and manifest persistence.
 *
 * @module core/server/video_render/render_orchestrator
 */

import fs from 'fs'
import path from 'path'
import { preview, type PreviewServer } from 'vite'
import {
  getVideoRenderConfig,
  resolveVideoRenderProfile,
  type VideoRenderBackendId,
  type VideoRenderCodec,
  type VideoRenderFormat,
} from '../../../common/video_render/video_render.ts'
import { CommonDefines } from '../common_defines.ts'
import { extractPortFromUrl, isVideoRenderPort } from '../../framework/video_render/video_render_port_guard.ts'
import {
  assembleChunkFromSlices,
  loadOrCreateRenderManifest,
  probeVideoFile,
  saveRenderManifestAndConcatList,
  verifyVideoDecodeIntegrity,
  type RenderManifest,
} from './render_chunk_assembler.ts'
import { RenderFrameServer } from './render_frame_server.ts'
import {
  buildRenderPlan,
  type PlannedRenderChunk,
  type RenderPlan,
} from './render_schedule_planner.ts'
import {
  RenderWorkerPool,
  type RenderSliceWorkItem,
  type RenderWorkerPoolResult,
} from './RenderWorkerPool.ts'

export interface RenderRegionJobOptions {
  backend?: VideoRenderBackendId
  bitrateBps?: number
  chunkDurationSec?: number
  codec?: VideoRenderCodec
  concatMaster?: boolean
  cq?: number
  dpr?: number
  durationSec?: number
  format?: VideoRenderFormat
  fpsDen?: number
  fpsNum?: number
  gopFrames?: number
  height?: number
  keepSlices?: boolean
  nvencPreset?: string
  outputDir?: string
  presetPath: string
  profile?: string
  resume?: boolean
  rootDir?: string
  serverUrl?: string
  silentAudio?: boolean
  slicesPerChunk?: number
  startSec?: number
  verifyDecode?: boolean
  width?: number
  workers?: number
}

export interface RenderRegionJobResult {
  aggregateFps: number
  chunkPaths: string[]
  manifest: RenderManifest
  outputDir: string
  plan: RenderPlan
  realtimeMultiplier: number
  totalWallSec: number
  workerResult: RenderWorkerPoolResult | null
}


/**
 * Starts an isolated production `vite preview` server bound strictly to `127.0.0.1:15001`
 * (or the configured `video_render_port`) serving `dist/` and the full Dataview backend API middleware.
 *
 * @param {string} arg0_root_dir
 *
 * @returns {Promise<{ origin: string; server: PreviewServer }>}
 */
export async function startIsolatedPreviewServer (
  arg0_root_dir: string
): Promise<{ origin: string; server: PreviewServer }> {
  //Convert from parameters
  let root_dir = path.resolve(arg0_root_dir)
  let dist_index = path.join(root_dir, 'dist', 'index.html')
  let render_port = CommonDefines.getVideoRenderPort(path.join(root_dir, 'common'))

  //Guard clauses
  if (!fs.existsSync(dist_index))
    throw new Error(`[RenderOrchestrator] Production build not found at ${dist_index}. Run "npm run build" first.`)

  //Function body
  let srv: PreviewServer
  try {
    srv = await preview({
      configFile: path.join(root_dir, 'vite.config.ts'),
      logLevel: 'error',
      preview: {
        host: '127.0.0.1',
        open: false,
        port: render_port,
        strictPort: true,
      },
      root: root_dir,
    })
  } catch (arg0_err: any) {
    throw new Error(
      `[RenderOrchestrator] Failed binding isolated render server to 127.0.0.1:${render_port} (${arg0_err?.message || arg0_err}). ` +
      `Free port ${render_port} or pass --server-url http://127.0.0.1:${render_port}.`
    )
  }

  let addr = srv.httpServer.address()
  let port = (addr && typeof addr === 'object' && addr.port)
    ? addr.port
    : render_port
  let origin = `http://127.0.0.1:${port}`

  //Prewarm `/api/layers` registry before spawning parallel Chrome workers
  try {
    let res = await fetch(`${origin}/api/layers`)
    if (!res.ok)
      console.warn(`[RenderOrchestrator] /api/layers prewarm returned HTTP ${res.status}`)
  } catch (arg0_err) {
    console.warn('[RenderOrchestrator] /api/layers prewarm warning:', arg0_err)
  }

  //Return statement
  return { origin, server: srv }
}


/**
 * Runs a complete (or windowed 30m smoke) 4K regional render job from a `dataview_map_settings_v1` JSON preset.
 *
 * @param {RenderRegionJobOptions} arg0_options
 *
 * @returns {Promise<RenderRegionJobResult>}
 */
export async function runRegionRenderJob (arg0_options: RenderRegionJobOptions): Promise<RenderRegionJobResult> {
  //Convert from parameters
  let opts = arg0_options
  let root_dir = path.resolve(opts.rootDir || process.cwd())
  let cfg = getVideoRenderConfig(root_dir)
  let profile = resolveVideoRenderProfile(cfg, opts.profile)

  //Declare local instance variables
  let backend: VideoRenderBackendId = opts.backend || cfg.default_backend
  let bitrate_bps = opts.bitrateBps ?? profile.bitrate_bps
  let chunk_sec = opts.chunkDurationSec ?? cfg.chunk_duration_sec
  let codec: VideoRenderCodec = opts.codec || profile.codec
  let cq = opts.cq ?? profile.cq
  let dpr = opts.dpr ?? profile.dpr
  let format: VideoRenderFormat = opts.format || profile.format
  let fps_den = opts.fpsDen ?? profile.fps_den
  let fps_num = opts.fpsNum ?? profile.fps_num
  let gop_frames = opts.gopFrames ?? profile.gop_frames
  let height = opts.height ?? profile.height
  let maxrate_bps = Math.max(bitrate_bps, profile.maxrate_bps)
  let nvenc_preset = opts.nvencPreset || profile.nvenc_preset
  let preset_name = path.basename(opts.presetPath, path.extname(opts.presetPath))
  let output_dir = path.resolve(opts.outputDir || path.join(cfg.default_output_root, preset_name))
  let tile_cache_dir = path.resolve(root_dir, cfg.tile_cache_dir)
  let width = opts.width ?? profile.width
  let workers = Math.max(1, Math.min(cfg.max_workers, opts.workers ?? cfg.default_workers))
  //Use 2x workers GOP-aligned slices on long chunks (>= 10 min) so faster slices dynamically
  //pick up remaining work and eliminate tail-straggler idle time across workers.
  let default_slices = (opts.durationSec === undefined || opts.durationSec >= 600)
    ? Math.max(workers, workers*2)
    : workers
  let slices_per_chunk = Math.max(1, opts.slicesPerChunk ?? default_slices)
  let wall_t0 = Date.now()

  //Function body
  fs.mkdirSync(output_dir, { recursive: true })
  let plan = buildRenderPlan({
    chunkDurationSec: chunk_sec,
    durationSec: opts.durationSec,
    format,
    fpsDen: fps_den,
    fpsNum: fps_num,
    gopFrames: gop_frames,
    prerollMaxSteps: cfg.preroll_max_steps,
    prerollYears: cfg.preroll_years,
    presetPath: opts.presetPath,
    slicesPerChunk: slices_per_chunk,
    startSec: opts.startSec,
  })

  let manifest = loadOrCreateRenderManifest(plan, output_dir, {
    backend,
    codec,
    height,
    width,
  })
  saveRenderManifestAndConcatList(manifest, output_dir)

  //Identify pending chunks (skip verified completed chunks when `--resume` is active)
  let pending_chunks: PlannedRenderChunk[] = []
  for (let i = 0; i < plan.chunks.length; i++) {
    let ch = plan.chunks[i]
    let out_fp = path.join(output_dir, ch.filename)
    let m_rec = manifest.chunks[i]
    if (opts.resume && m_rec?.status === 'complete' && fs.existsSync(out_fp)) {
      let probed = await probeVideoFile(out_fp)
      if (probed.ok && Math.abs(probed.durationSec - ch.durationSec) < 2.0) {
        console.log(`[RenderOrchestrator] Resume: skipping completed chunk ${ch.filename} (${probed.durationSec.toFixed(1)}s)`)
        continue
      }
    }
    pending_chunks.push(ch)
  }

  let chunk_paths = plan.chunks.map((arg0_c) => path.join(output_dir, arg0_c.filename))
  if (pending_chunks.length === 0) {
    return {
      aggregateFps: 0,
      chunkPaths: chunk_paths,
      manifest,
      outputDir: output_dir,
      plan,
      realtimeMultiplier: 0,
      totalWallSec: (Date.now() - wall_t0)/1000,
      workerResult: null,
    }
  }

  let preview_server: PreviewServer | null = null
  let dataview_origin = opts.serverUrl || ''
  let required_render_port = CommonDefines.getVideoRenderPort(path.join(root_dir, 'common'))
  let frame_server = new RenderFrameServer(tile_cache_dir)
  let pool: RenderWorkerPool | null = null
  let worker_result: RenderWorkerPoolResult | null = null
  let slices_tmp_dir = path.join(output_dir, '_slices_tmp')

  if (dataview_origin && !isVideoRenderPort(extractPortFromUrl(dataview_origin), required_render_port))
    throw new Error(`[RenderOrchestrator] Video render pathways are disabled unless the port is set to ${required_render_port} (got --server-url "${dataview_origin}").`)

  try {
    if (!dataview_origin) {
      let booted = await startIsolatedPreviewServer(root_dir)
      dataview_origin = booted.origin
      preview_server = booted.server
    }

    await frame_server.start()
    fs.mkdirSync(slices_tmp_dir, { recursive: true })

    pool = new RenderWorkerPool({
      backend,
      bitrateBps: bitrate_bps,
      codec,
      cq,
      dataviewOrigin: dataview_origin,
      dpr,
      fpsDen: fps_den,
      fpsNum: fps_num,
      frameReadyTimeoutMs: cfg.frame_ready_timeout_ms,
      frameServer: frame_server,
      gopFrames: gop_frames,
      height,
      maxRetries: cfg.slice_max_retries,
      maxrateBps: maxrate_bps,
      nvencPreset: nvenc_preset,
      rawSettingsJson: plan.rawSettingsJson,
      stallTimeoutMs: cfg.slice_stall_timeout_ms,
      width,
      workers,
    })

    //Process pending chunks sequentially so each 1-hour chunk finishes, verifies, and frees temp slices cleanly
    //while ALL `workers` run at 100% utilisation in parallel across that chunk's sub-slices!
    let all_slice_stats: RenderWorkerPoolResult['sliceStats'] = []
    let total_rendered_frames = 0
    let total_unique_map = 0
    let total_cached_map = 0
    let total_skipped_ident = 0

    for (let i = 0; i < pending_chunks.length; i++) {
      let chunk = pending_chunks[i]
      let chunk_t0 = Date.now()
      console.log(
        `[RenderOrchestrator] Starting chunk ${chunk.chunkIndex + 1}/${plan.chunks.length}: ${chunk.filename} ` +
        `(${chunk.frameCount} frames, ${(chunk.durationSec/60).toFixed(1)}m, ${chunk.slices.length} slices across ${workers} workers, backend=${backend})`
      )

      let work_items: RenderSliceWorkItem[] = chunk.slices.map((arg0_s) => ({
        outputPath: path.join(slices_tmp_dir, `${arg0_s.sliceId}.mkv`),
        slice: arg0_s,
      }))

      let chunk_pool_res = await pool.runSlices(work_items)
      all_slice_stats.push(...chunk_pool_res.sliceStats)
      total_rendered_frames += chunk_pool_res.totalFrames
      total_unique_map += chunk_pool_res.uniqueMapFrames
      total_cached_map += chunk_pool_res.cachedMapFrames
      total_skipped_ident += chunk_pool_res.skippedIdenticalFrames

      let chunk_out_path = path.join(output_dir, chunk.filename)
      let ordered_slice_paths = work_items.map((arg0_w) => arg0_w.outputPath)
      let probed = await assembleChunkFromSlices(ordered_slice_paths, chunk_out_path, {
        format,
        silentAudio: opts.silentAudio,
      })

      if (opts.verifyDecode) {
        let integ = await verifyVideoDecodeIntegrity(chunk_out_path)
        if (!integ.ok)
          throw new Error(`[RenderOrchestrator] Decode verification failed for ${chunk.filename}: ${integ.errors}`)
      }

      if (!opts.keepSlices) {
        for (let s = 0; s < ordered_slice_paths.length; s++) {
          if (fs.existsSync(ordered_slice_paths[s]))
            fs.unlinkSync(ordered_slice_paths[s])
        }
      }

      let chunk_wall_s = Math.max(0.01, (Date.now() - chunk_t0)/1000)
      let chunk_rt = chunk.durationSec/chunk_wall_s
      let m_rec = manifest.chunks[chunk.chunkIndex]
      if (m_rec) {
        m_rec.probed = probed
        m_rec.realtimeMultiplier = Math.round(chunk_rt*100)/100
        m_rec.renderWallSec = Math.round(chunk_wall_s*100)/100
        m_rec.sizeBytes = probed.sizeBytes
        m_rec.status = 'complete'
      }
      saveRenderManifestAndConcatList(manifest, output_dir)

      console.log(
        `[RenderOrchestrator] Completed ${chunk.filename}: ${(probed.sizeBytes/(1024*1024)).toFixed(1)} MB, ` +
        `${probed.width}x${probed.height} @ ${probed.fpsStr} fps, dur=${probed.durationSec.toFixed(2)}s | ` +
        `wall=${chunk_wall_s.toFixed(1)}s (${chunk_rt.toFixed(2)}x RT)`
      )
    }

    if (!opts.keepSlices && fs.existsSync(slices_tmp_dir)) {
      try {
        fs.rmSync(slices_tmp_dir, { force: true, recursive: true })
      } catch {}
    }

    if (opts.concatMaster && plan.chunks.length > 1) {
      let master_out = path.join(output_dir, `${plan.presetName}_full.${format}`)
      await assembleChunkFromSlices(chunk_paths, master_out, { format, silentAudio: false })
      console.log(`[RenderOrchestrator] Assembled lossless full master: ${master_out}`)
    }

    let total_wall_ms = Math.max(1, Date.now() - wall_t0)
    let target_fps = fps_num/fps_den
    let agg_fps = (total_rendered_frames*1000)/total_wall_ms
    worker_result = {
      aggregateFps: Math.round(agg_fps*100)/100,
      cachedMapFrames: total_cached_map,
      realtimeMultiplier: Math.round((agg_fps/target_fps)*100)/100,
      skippedIdenticalFrames: total_skipped_ident,
      sliceStats: all_slice_stats,
      totalFrames: total_rendered_frames,
      uniqueMapFrames: total_unique_map,
      wallMs: total_wall_ms,
    }
  } finally {
    if (pool)
      await pool.dispose()
    await frame_server.stop()
    if (preview_server) {
      let srv_any = preview_server.httpServer as any
      await new Promise<void>((arg0_resolve) => {
        let settled = false
        let finish = () => {
          if (settled)
            return
          settled = true
          arg0_resolve()
        }
        let close_timer = setTimeout(finish, 2000)
        preview_server!.httpServer.close(() => {
          clearTimeout(close_timer)
          finish()
        })
        if (typeof srv_any.closeIdleConnections === 'function')
          srv_any.closeIdleConnections()
        if (typeof srv_any.closeAllConnections === 'function')
          srv_any.closeAllConnections()
      })
    }
  }

  let total_wall_sec = Math.max(0.01, (Date.now() - wall_t0)/1000)

  //Return statement
  return {
    aggregateFps: worker_result ? worker_result.aggregateFps : 0,
    chunkPaths: chunk_paths,
    manifest,
    outputDir: output_dir,
    plan,
    realtimeMultiplier: worker_result ? worker_result.realtimeMultiplier : 0,
    totalWallSec: Math.round(total_wall_sec*100)/100,
    workerResult: worker_result,
  }
}

