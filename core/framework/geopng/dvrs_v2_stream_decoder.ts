import {
  beginGpuStreamingTarget,
  uploadGpuStripe,
  type GpuStreamingUploadTarget,
} from '@ui/map/layers/gpu_raster_helpers.ts'
import { parseDvrsBuffer, type ParsedDvrsResult } from './dvras_decoder.ts'
import type { DecodedRaster } from './types.ts'

let DVRS_CODEC_V2_UINT8_DEFLATE = 10
let DVRS_FLAG_IS_LOD0 = 1
let DVRS_FLAG_SERVER_PROCESSED = 2
let DVRS_HEADER_BYTES = 1024
let DVRS_HIST_BIN_COUNT = 60
let DVRS_MAGIC = 0x53525644 //'DVRS'
let DVRS_PERCENTILE_COUNT = 101
let DVRS_V2_MAX_STRIPES = 30
let DVRS_V2_STRIPE_COUNT_OFFSET = 772
let DVRS_V2_STRIPE_TABLE_OFFSET = 780
let DVRS_VERSION_V1 = 1
let DVRS_VERSION_V2 = 2
let STRIPE_DECODE_TIMEOUT_MS = 30000

interface DvrsV2HeaderMeta {
  bin_edges: number[]
  codec: number
  flags: number
  full_height: number
  full_max: number
  full_mean: number
  full_min: number
  full_std_dev: number
  full_total: number
  full_total_cells: number
  full_valid_count: number
  full_width: number
  height: number
  hist_counts: number[]
  hist_max: number
  hist_min: number
  percentiles101: Float32Array
  quantiles: Record<number, number>
  stripe_count: number
  stripes: Array<{ comp_len: number; rows: number; y0: number }>
  width: number
}

interface PendingStripeJob {
  reject: (arg0_err: Error) => void
  resolve: (arg0_res: { isRg8?: boolean; isU8: boolean; outBuf: ArrayBuffer; rows: number; stripeIdx: number; width: number; y0: number }) => void
  timeoutId: ReturnType<typeof setTimeout>
  workerIdx: number
}

let next_worker_job_id = 1
let pending_jobs = new Map<number, PendingStripeJob>()
let worker_pool: Worker[] | null = null

/**
 * Builds a DecodedRaster backed by decoded stripes with a lazy zero-stall Float32Array stitcher on `.data`.
 * Accessing `.data` stitches the stripes once (~3 ms) and caches the contiguous Float32Array permanently;
 * GpuNumericRasterLayer uses the pre-uploaded WebGL2 texture directly without triggering the stitch before paint.
 *
 * @param {DvrsV2HeaderMeta} arg0_meta
 * @param {Array<{ f32?: Float32Array; rows: number; u8?: Uint8Array; y0: number }>} arg1_stripe_views
 * @param {GpuStreamingUploadTarget | null} arg2_gpu_target
 *
 * @returns {DecodedRaster}
 */
function buildLazyStitchedRaster (
  arg0_meta: DvrsV2HeaderMeta,
  arg1_stripe_views: Array<{ f32?: Float32Array; rows: number; u8?: Uint8Array; y0: number }>,
  arg2_gpu_target: GpuStreamingUploadTarget | null
): DecodedRaster {
  //Convert from parameters
  let gpu_target = arg2_gpu_target
  let meta = arg0_meta
  let stripe_views = arg1_stripe_views

  //Declare local instance variables
  let cached_f32: Float32Array | null = null
  let cached_u8: Uint8Array | null = null
  let is_u8_codec = meta.codec === DVRS_CODEC_V2_UINT8_DEFLATE
  let total_cells = meta.width*meta.height

  //Function body
  let raster: DecodedRaster = {
    bounds: [-180, -90, 180, 90],
    data: null as any,
    fullHeight: meta.full_height,
    fullWidth: meta.full_width,
    gpuPreUploadedTexture: gpu_target ? gpu_target.texture : undefined,
    gpuTextureFormat: is_u8_codec ? 'r8unorm' : 'r32float',
    gpuUploadToken: gpu_target ? gpu_target.upload_token : undefined,
    height: meta.height,
    histogram: {
      bins: meta.bin_edges,
      counts: meta.hist_counts,
      max: meta.hist_max,
      min: meta.hist_min,
    },
    isLodPreview: (meta.flags & DVRS_FLAG_IS_LOD0) !== 0,
    max: meta.full_max,
    mean: meta.full_mean,
    min: meta.full_min,
    percentiles101: meta.percentiles101,
    quantiles: meta.quantiles,
    stdDev: meta.full_std_dev,
    stripeViews: stripe_views,
    total: meta.full_total,
    totalCells: meta.full_total_cells,
    validCount: meta.full_valid_count,
    width: meta.width,
  }

  Object.defineProperty(raster, 'data', {
    configurable: true,
    enumerable: true,
    get () {
      if (cached_f32)
        return cached_f32
      let out = new Float32Array(total_cells)
      let w = meta.width
      for (let s = 0; s < stripe_views.length; s++) {
        let sv = stripe_views[s]
        if (!sv)
          continue
        let dst_off = sv.y0*w
        if (sv.f32) {
          out.set(sv.f32, dst_off)
        } else if (sv.u8) {
          let src = sv.u8
          for (let i = 0; i < src.length; i++)
            out[dst_off + i] = src[i]
        }
      }
      cached_f32 = out
      if (!is_u8_codec)
        raster.stripeViews = undefined
      Object.defineProperty(raster, 'data', {
        configurable: true,
        enumerable: true,
        value: out,
        writable: true,
      })
      return out
    },
    set (arg0_next: Float32Array) {
      cached_f32 = arg0_next
      Object.defineProperty(raster, 'data', {
        configurable: true,
        enumerable: true,
        value: arg0_next,
        writable: true,
      })
    },
  })

  if (is_u8_codec) {
    Object.defineProperty(raster, 'rawUint8Data', {
      configurable: true,
      enumerable: true,
      get () {
        if (cached_u8)
          return cached_u8
        let out = new Uint8Array(total_cells)
        let w = meta.width
        for (let s = 0; s < stripe_views.length; s++) {
          let sv = stripe_views[s]
          if (sv && sv.u8)
            out.set(sv.u8, sv.y0*w)
        }
        cached_u8 = out
        Object.defineProperty(raster, 'rawUint8Data', {
          configurable: true,
          enumerable: true,
          value: out,
          writable: true,
        })
        return out
      },
    })
  }

  //Return statement
  return raster
}


/**
 * Spawns one DVRS v2 stripe decoder Web Worker with automatic crash recovery and pending-job rejection.
 *
 * @param {number} arg0_worker_idx
 *
 * @returns {Worker}
 */
function createStripeWorker (arg0_worker_idx: number): Worker {
  //Convert from parameters
  let worker_idx = arg0_worker_idx

  //Declare local instance variables
  let w = new Worker(new URL('./dvrs_v2_stripe.worker.ts', import.meta.url), { type: 'module' })

  let handle_worker_failure = (arg0_label: string, arg1_err: any) => {
    console.error(`[DvrsV2Pool] Worker #${worker_idx} ${arg0_label}:`, arg1_err)
    let failure_err = new Error(`Stripe worker #${worker_idx} ${arg0_label}`)
    for (let [job_id, job] of Array.from(pending_jobs.entries())) {
      if (job.workerIdx === worker_idx) {
        clearTimeout(job.timeoutId)
        pending_jobs.delete(job_id)
        job.reject(failure_err)
      }
    }
    try {
      w.terminate()
    } catch {}
    if (worker_pool && worker_pool[worker_idx] === w) {
      try {
        worker_pool[worker_idx] = createStripeWorker(worker_idx)
      } catch (arg0_respawn_err) {
        console.error(`[DvrsV2Pool] Failed to respawn worker #${worker_idx}:`, arg0_respawn_err)
      }
    }
  }

  //Function body
  w.onmessage = (arg0_ev: MessageEvent<any>) => {
    let data = arg0_ev.data
    if (!data || data.pong)
      return
    let pending = pending_jobs.get(data.jobId)
    if (!pending)
      return
    clearTimeout(pending.timeoutId)
    pending_jobs.delete(data.jobId)
    if (data.ok)
      pending.resolve(data)
    else
      pending.reject(new Error(data.error || 'Stripe worker decode failed'))
  }
  w.onerror = (arg0_err) => {
    handle_worker_failure('error', arg0_err)
  }
  w.onmessageerror = (arg0_err) => {
    handle_worker_failure('messageerror', arg0_err)
  }

  //Return statement
  return w
}


/**
 * Returns or initialises the persistent pool of parallel DVRS v2 stripe decoder Web Workers.
 *
 * @returns {Worker[]}
 */
function getOrInitWorkerPool (): Worker[] {
  //Guard clauses
  if (worker_pool)
    return worker_pool

  //Declare local instance variables
  let hc = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 4) : 4
  let pool_size = Math.max(2, Math.min(12, hc))
  let workers: Worker[] = []

  //Function body
  for (let i = 0; i < pool_size; i++)
    workers.push(createStripeWorker(i))

  worker_pool = workers

  //Return statement
  return workers
}


/**
 * Dispatches a single compressed stripe ArrayBuffer to a Web Worker from the persistent pool.
 *
 * @param {number} arg0_stripe_idx
 * @param {number} arg1_y0
 * @param {number} arg2_rows
 * @param {number} arg3_width
 * @param {number} arg4_codec
 * @param {ArrayBuffer} arg5_comp_buf
 *
 * @returns {Promise<{ isU8: boolean; outBuf: ArrayBuffer; rows: number; stripeIdx: number; width: number; y0: number }>}
 */
export function dispatchStripeToWorker (
  arg0_stripe_idx: number,
  arg1_y0: number,
  arg2_rows: number,
  arg3_width: number,
  arg4_codec: number,
  arg5_comp_buf: ArrayBuffer
): Promise<{ isRg8?: boolean; isU8: boolean; outBuf: ArrayBuffer; rows: number; stripeIdx: number; width: number; y0: number }> {
  //Convert from parameters
  let codec = arg4_codec
  let comp_buf = arg5_comp_buf
  let rows = arg2_rows
  let stripe_idx = arg0_stripe_idx
  let width = arg3_width
  let y0 = arg1_y0

  //Declare local instance variables
  let job_id = next_worker_job_id++
  let pool = getOrInitWorkerPool()
  let worker_idx = stripe_idx % pool.length
  let worker = pool[worker_idx]

  //Return statement
  return new Promise((arg0_resolve, arg1_reject) => {
    let timeout_id = setTimeout(() => {
      let stale = pending_jobs.get(job_id)
      if (!stale)
        return
      pending_jobs.delete(job_id)
      stale.reject(new Error(`Stripe worker #${worker_idx} timed out after ${STRIPE_DECODE_TIMEOUT_MS} ms`))
    }, STRIPE_DECODE_TIMEOUT_MS)

    pending_jobs.set(job_id, {
      reject: arg1_reject,
      resolve: arg0_resolve,
      timeoutId: timeout_id,
      workerIdx: worker_idx,
    })

    try {
      worker.postMessage(
        {
          codec,
          compBuf: comp_buf,
          jobId: job_id,
          rows,
          stripeIdx: stripe_idx,
          width,
          y0,
        },
        [comp_buf]
      )
    } catch (arg0_post_err: any) {
      clearTimeout(timeout_id)
      pending_jobs.delete(job_id)
      arg1_reject(arg0_post_err instanceof Error ? arg0_post_err : new Error(String(arg0_post_err)))
    }
  })
}


/**
 * Parses the 1024-byte DVRS v2 header including global statistics, histogram, percentiles, and stripe table.
 *
 * @param {DataView} arg0_dv
 *
 * @returns {DvrsV2HeaderMeta | null}
 */
function parseDvrsV2Header (arg0_dv: DataView): DvrsV2HeaderMeta | null {
  //Convert from parameters
  let dv = arg0_dv

  //Guard clauses
  if (dv.byteLength < DVRS_HEADER_BYTES)
    return null
  if (dv.getUint32(0, true) !== DVRS_MAGIC || dv.getUint32(4, true) !== DVRS_VERSION_V2)
    return null

  //Declare local instance variables
  let bin_count = dv.getUint32(52, true) || DVRS_HIST_BIN_COUNT
  let codec = dv.getUint32(12, true)
  let flags = dv.getUint32(8, true)
  let full_height = dv.getUint32(28, true)
  let full_max = dv.getFloat64(64, true)
  let full_mean = dv.getFloat64(72, true)
  let full_min = dv.getFloat64(56, true)
  let full_std_dev = dv.getFloat64(80, true)
  let full_total = dv.getFloat64(88, true)
  let full_total_cells = dv.getUint32(48, true)
  let full_valid_count = dv.getUint32(44, true)
  let full_width = dv.getUint32(24, true)
  let height = dv.getUint32(20, true)
  let hist_max = dv.getFloat64(104, true)
  let hist_min = dv.getFloat64(96, true)
  let stripe_count = dv.getUint32(DVRS_V2_STRIPE_COUNT_OFFSET, true)
  let width = dv.getUint32(16, true)

  if (stripe_count < 1 || stripe_count > DVRS_V2_MAX_STRIPES)
    return null

  //Function body
  let hist_counts = new Array<number>(bin_count)
  for (let i = 0; i < bin_count; i++)
    hist_counts[i] = dv.getUint32(128 + i*4, true)

  let bin_edges = new Array<number>(bin_count + 1)
  let bin_width = (hist_max - hist_min)/bin_count || 1
  for (let i = 0; i <= bin_count; i++)
    bin_edges[i] = hist_min + i*bin_width

  let percentiles101 = new Float32Array(DVRS_PERCENTILE_COUNT)
  for (let i = 0; i < DVRS_PERCENTILE_COUNT; i++)
    percentiles101[i] = dv.getFloat32(368 + i*4, true)

  let quantiles: Record<number, number> = {}
  if (full_valid_count > 0) {
    let p_keys = [0, 5, 10, 25, 50, 75, 90, 95, 100]
    for (let i = 0; i < p_keys.length; i++) {
      let p = p_keys[i]
      quantiles[p] = percentiles101[p]
    }
  }

  let stripes: Array<{ comp_len: number; rows: number; y0: number }> = []
  for (let s = 0; s < stripe_count; s++) {
    let off = DVRS_V2_STRIPE_TABLE_OFFSET + s*8
    stripes.push({
      comp_len: dv.getUint32(off, true),
      rows: dv.getUint16(off + 6, true),
      y0: dv.getUint16(off + 4, true),
    })
  }

  //Return statement
  return {
    bin_edges,
    codec,
    flags,
    full_height,
    full_max,
    full_mean,
    full_min,
    full_std_dev,
    full_total,
    full_total_cells,
    full_valid_count,
    full_width,
    height,
    hist_counts,
    hist_max,
    hist_min,
    percentiles101,
    quantiles,
    stripe_count,
    stripes,
    width,
  }
}


/**
 * Awaits a promise while racing against an optional AbortSignal so cancelled streams exit immediately.
 *
 * @template T
 * @param {Promise<T>} arg0_promise
 * @param {AbortSignal} [arg1_signal]
 *
 * @returns {Promise<{ aborted: boolean; value?: T }>}
 */
async function awaitWithAbortSignal<T> (
  arg0_promise: Promise<T>,
  arg1_signal?: AbortSignal
): Promise<{ aborted: boolean; value?: T }> {
  //Convert from parameters
  let promise = arg0_promise
  let signal = arg1_signal

  //Guard clauses
  if (!signal) {
    let val = await promise
    return { aborted: false, value: val }
  }
  if (signal.aborted) {
    promise.catch(() => {})
    return { aborted: true }
  }

  //Function body
  let on_abort: (() => void) | null = null
  let abort_promise = new Promise<{ aborted: boolean }>((arg0_resolve) => {
    on_abort = () => arg0_resolve({ aborted: true })
    signal.addEventListener('abort', on_abort, { once: true })
  })

  try {
    let res = await Promise.race([
      promise.then((arg0_val) => ({ aborted: false, value: arg0_val })),
      abort_promise,
    ])
    if (res.aborted)
      promise.catch(() => {})
    return res
  } finally {
    if (on_abort)
      signal.removeEventListener('abort', on_abort)
  }
}


/**
 * Streams a DVRS binary HTTP Response directly into the parallel Web Worker pool and incrementally uploads
 * each decoded stripe straight to the WebGL2 back-buffer texture via texSubImage2D.
 * Seamlessly falls back to DVRS v1 if the server returns a v1 frame.
 *
 * @param {Response} arg0_response
 * @param {object} [arg1_options]
 * @param {boolean} [arg1_options.enableDirectGpuUpload=true]
 * @param {string} [arg1_options.gpuSlotId]
 * @param {(arg0_bytes: number) => void} [arg1_options.onProgress]
 * @param {AbortSignal} [arg1_options.signal]
 *
 * @returns {Promise<ParsedDvrsResult | null>}
 */
export async function decodeDvrsResponseStreamAsync (
  arg0_response: Response,
  arg1_options?: {
    enableDirectGpuUpload?: boolean
    gpuSlotId?: string
    onProgress?: (arg0_bytes: number) => void
    signal?: AbortSignal
  }
): Promise<ParsedDvrsResult | null> {
  //Convert from parameters
  let options = arg1_options || {}
  let response = arg0_response

  //Declare local instance variables
  let enable_gpu_upload = options.enableDirectGpuUpload !== false
  let gpu_slot_id = options.gpuSlotId
  let on_progress = options.onProgress
  let signal = options.signal

  //Guard clauses
  if (!response.body || typeof Worker === 'undefined' || typeof DecompressionStream === 'undefined') {
    let ab = await response.arrayBuffer()
    if (on_progress && ab.byteLength > 0)
      on_progress(ab.byteLength)
    return decodeDvrsArrayBufferAsync(ab, enable_gpu_upload, gpu_slot_id)
  }

  let reader = response.body.getReader()
  let avail = 0
  let chunks: Uint8Array[] = []
  let gpu_target: GpuStreamingUploadTarget | null = null
  let header_meta: DvrsV2HeaderMeta | null = null
  let is_v1_fallback = false
  let next_dispatch = 0
  let stripe_promises: Promise<void>[] = []
  let stripe_views: Array<{ f32?: Float32Array; rows: number; u8?: Uint8Array; y0: number }> = []

  function takeBytes (arg0_needed: number): Uint8Array | null {
    if (avail < arg0_needed)
      return null
    if (chunks[0].byteLength === arg0_needed) {
      avail -= arg0_needed
      return chunks.shift()!
    }
    if (chunks[0].byteLength > arg0_needed) {
      let head = chunks[0]
      let slice = head.subarray(0, arg0_needed)
      chunks[0] = head.subarray(arg0_needed)
      avail -= arg0_needed
      return slice
    }
    let out = new Uint8Array(arg0_needed)
    let off = 0
    for (; off < arg0_needed; ) {
      let h = chunks[0]
      let n = Math.min(h.byteLength, arg0_needed - off)
      out.set(h.subarray(0, n), off)
      off += n
      if (n === h.byteLength)
        chunks.shift()
      else
        chunks[0] = h.subarray(n)
    }
    avail -= arg0_needed
    return out
  }

  //Function body
  try {
    for (; ; ) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {})
        return null
      }
      let step = await reader.read()
      if (step.value && step.value.byteLength > 0) {
        if (on_progress)
          on_progress(step.value.byteLength)
        chunks.push(step.value)
        avail += step.value.byteLength

        if (!header_meta && !is_v1_fallback && avail >= DVRS_HEADER_BYTES) {
          let hdr_u8 = takeBytes(DVRS_HEADER_BYTES)!
          let dv = new DataView(hdr_u8.buffer, hdr_u8.byteOffset, DVRS_HEADER_BYTES)
          let magic = dv.getUint32(0, true)
          let version = dv.getUint32(4, true)
          if (magic !== DVRS_MAGIC) {
            await reader.cancel().catch(() => {})
            return null
          }
          if (version === DVRS_VERSION_V1) {
            is_v1_fallback = true
            chunks.unshift(hdr_u8)
            avail += hdr_u8.byteLength
          } else if (version === DVRS_VERSION_V2) {
            header_meta = parseDvrsV2Header(dv)
            if (!header_meta) {
              await reader.cancel().catch(() => {})
              return null
            }
            stripe_views = new Array(header_meta.stripe_count)
            if (enable_gpu_upload) {
              gpu_target = beginGpuStreamingTarget(
                header_meta.width,
                header_meta.height,
                header_meta.codec === DVRS_CODEC_V2_UINT8_DEFLATE,
                gpu_slot_id
              )
            }
          } else {
            await reader.cancel().catch(() => {})
            return null
          }
        }

        if (header_meta) {
          for (; next_dispatch < header_meta.stripe_count && avail >= header_meta.stripes[next_dispatch].comp_len; ) {
            let s_idx = next_dispatch++
            let st = header_meta.stripes[s_idx]
            let comp_u8 = takeBytes(st.comp_len)!
            let comp_buf =
              (comp_u8.byteOffset === 0 && comp_u8.byteLength === comp_u8.buffer.byteLength)
                ? (comp_u8.buffer as ArrayBuffer)
                : (comp_u8.slice().buffer as ArrayBuffer)

            let target_ref = gpu_target
            let p = dispatchStripeToWorker(s_idx, st.y0, st.rows, header_meta.width, header_meta.codec, comp_buf)
              .then((arg0_dec) => {
                if (signal?.aborted)
                  return
                if (arg0_dec.isU8) {
                  let u8 = new Uint8Array(arg0_dec.outBuf)
                  stripe_views[arg0_dec.stripeIdx] = { rows: arg0_dec.rows, u8, y0: arg0_dec.y0 }
                  if (target_ref)
                    uploadGpuStripe(target_ref, arg0_dec.y0, arg0_dec.rows, u8)
                } else {
                  let f32 = new Float32Array(arg0_dec.outBuf)
                  stripe_views[arg0_dec.stripeIdx] = { f32, rows: arg0_dec.rows, y0: arg0_dec.y0 }
                  if (target_ref)
                    uploadGpuStripe(target_ref, arg0_dec.y0, arg0_dec.rows, f32)
                }
              })
            stripe_promises.push(p)
          }
        }
      }

      if (step.done)
        break
    }
  } catch (arg0_err: any) {
    for (let i = 0; i < stripe_promises.length; i++)
      stripe_promises[i].catch(() => {})
    if (arg0_err?.name === 'AbortError' || signal?.aborted)
      return null
    throw arg0_err
  }

  if (is_v1_fallback) {
    let full_u8 = new Uint8Array(avail)
    let off = 0
    for (let i = 0; i < chunks.length; i++) {
      full_u8.set(chunks[i], off)
      off += chunks[i].byteLength
    }
    return parseDvrsBuffer(full_u8.buffer)
  }

  if (!header_meta || stripe_promises.length < header_meta.stripe_count) {
    for (let i = 0; i < stripe_promises.length; i++)
      stripe_promises[i].catch(() => {})
    return null
  }

  let stripes_done = await awaitWithAbortSignal(Promise.all(stripe_promises), signal)
  if (stripes_done.aborted || signal?.aborted)
    return null

  let raster = buildLazyStitchedRaster(header_meta, stripe_views, gpu_target)

  //Return statement
  return {
    isLod0: (header_meta.flags & DVRS_FLAG_IS_LOD0) !== 0,
    isServerProcessed: (header_meta.flags & DVRS_FLAG_SERVER_PROCESSED) !== 0,
    raster,
  }
}


/**
 * Decodes a full DVRS v1 or v2 ArrayBuffer using the parallel worker pool for v2 frames.
 *
 * @param {ArrayBuffer} arg0_buffer
 * @param {boolean} [arg1_enable_gpu_upload=false]
 *
 * @returns {Promise<ParsedDvrsResult | null>}
 */
export async function decodeDvrsArrayBufferAsync (
  arg0_buffer: ArrayBuffer,
  arg1_enable_gpu_upload?: boolean,
  arg2_gpu_slot_id?: string
): Promise<ParsedDvrsResult | null> {
  //Convert from parameters
  let buffer = arg0_buffer
  let enable_gpu_upload = Boolean(arg1_enable_gpu_upload)
  let gpu_slot_id = arg2_gpu_slot_id

  //Guard clauses
  if (!buffer || buffer.byteLength < DVRS_HEADER_BYTES)
    return null

  //Declare local instance variables
  let dv = new DataView(buffer)
  let version = dv.getUint32(4, true)

  if (version === DVRS_VERSION_V1)
    return parseDvrsBuffer(buffer)

  let meta = parseDvrsV2Header(dv)
  if (!meta)
    return null

  //Function body
  let gpu_target = enable_gpu_upload
    ? beginGpuStreamingTarget(meta.width, meta.height, meta.codec === DVRS_CODEC_V2_UINT8_DEFLATE, gpu_slot_id)
    : null
  let off = DVRS_HEADER_BYTES
  let stripe_promises: Promise<void>[] = []
  let stripe_views = new Array<{ f32?: Float32Array; rows: number; u8?: Uint8Array; y0: number }>(meta.stripe_count)

  for (let s = 0; s < meta.stripe_count; s++) {
    let st = meta.stripes[s]
    let comp_buf = buffer.slice(off, off + st.comp_len)
    off += st.comp_len
    let p = dispatchStripeToWorker(s, st.y0, st.rows, meta.width, meta.codec, comp_buf).then((arg0_dec) => {
      if (arg0_dec.isU8) {
        let u8 = new Uint8Array(arg0_dec.outBuf)
        stripe_views[arg0_dec.stripeIdx] = { rows: arg0_dec.rows, u8, y0: arg0_dec.y0 }
        if (gpu_target)
          uploadGpuStripe(gpu_target, arg0_dec.y0, arg0_dec.rows, u8)
      } else {
        let f32 = new Float32Array(arg0_dec.outBuf)
        stripe_views[arg0_dec.stripeIdx] = { f32, rows: arg0_dec.rows, y0: arg0_dec.y0 }
        if (gpu_target)
          uploadGpuStripe(gpu_target, arg0_dec.y0, arg0_dec.rows, f32)
      }
    })
    stripe_promises.push(p)
  }

  await Promise.all(stripe_promises)
  let raster = buildLazyStitchedRaster(meta, stripe_views, gpu_target)

  //Return statement
  return {
    isLod0: (meta.flags & DVRS_FLAG_IS_LOD0) !== 0,
    isServerProcessed: (meta.flags & DVRS_FLAG_SERVER_PROCESSED) !== 0,
    raster,
  }
}


/**
 * Pre-warms the persistent Web Worker pool at app boot so the first user click pays 0 ms worker spin-up latency.
 *
 * @returns {void}
 */
export function warmupDvrsV2WorkerPool (): void {
  //Guard clauses
  if (typeof window === 'undefined' || typeof Worker === 'undefined')
    return

  //Function body
  let pool = getOrInitWorkerPool()
  for (let i = 0; i < pool.length; i++)
    pool[i].postMessage({ ping: true })
}
