/**
 * High-speed client streaming & sliding pre-decode ring buffer for `DVTP1` Timelapse Raster Packs.
 *
 * Accelerates full-4K (`4320x2160`) multi-raster timelapse playback (e.g. Holdridge Lifezones + Elevation)
 * by 10x-50x via:
 * - Batching 32 consecutive compressed keyframes per contiguous sequential HTTP request (~7-10 MB/batch).
 * - Decoding Elevation once (`1950AD` base R32F) + lightweight 1m Int16 RG8 deltas (~0,1-0,6 MB/frame)
 *   with zero-cost 0-byte identity references for all 77 static post-1950 years (`1950-2026`).
 * - Keeping a sliding lookahead window of 6 pre-decoded frames ahead of the playhead via the persistent
 *   12-thread DVRS Web Worker pool so playhead frame transitions resolve synchronously in < 0,05 ms.
 *
 * @module core/framework/raster/timelapse_pack_client
 */

import { dispatchStripeToWorker } from '@framework/geopng/dvrs_v2_stream_decoder.ts'
import type { DecodedRaster } from '@framework/geopng/types.ts'

let BATCH_FRAME_COUNT = 32
let DVRS_CODEC_V2_DENSE_DELTA1_DEFLATE = 13
let DVRS_CODEC_V2_INT16_DELTA_RG8 = 15
let DVRS_CODEC_V2_UINT8_DEFLATE = 10
let DVTP_FLAG_IDENTITY_BASE = 1
let DVTP_FLAG_INT16_DELTA = 2
let DVTP_MODE_F32_BASE_I16_DELTA = 1
let MAX_COMPRESSED_BATCHES_AHEAD = 2
let MAX_COMPRESSED_BATCHES_BEHIND = 1
let MAX_DECODED_RING_PER_LAYER = 8
let PREDECODE_AHEAD_COUNT = 4

export interface DvtpClientFrameMeta {
  flags: number
  length: number
  max: number
  mean: number
  min: number
  offset: number
  std_dev: number
  year: number
}

export interface DvtpClientManifest {
  available: boolean
  base_length: number
  base_max: number
  base_min: number
  base_year: number
  frame_count: number
  frames: DvtpClientFrameMeta[]
  height: number
  layer: string
  max_source_mtime_ms?: number
  mode: number
  pack_version?: string
  stripe_count: number
  total_bytes: number
  width: number
}

interface LayerTimelapseState {
  basePromise: Promise<DecodedRaster | null> | null
  baseRaster: DecodedRaster | null
  batchPromises: Map<number, Promise<void>>
  compressedByIdx: Map<number, Uint8Array>
  decodedByYear: Map<number, DecodedRaster>
  decodePromises: Map<number, Promise<DecodedRaster | null>>
  loadedBatches: Map<number, { endIdx: number; startIdx: number }>
  manifest: DvtpClientManifest | null
  manifestPromise: Promise<DvtpClientManifest | null> | null
  missingUntilMs: number
  yearToIdx: Map<number, number>
}

let DVTP_HEADER_TIMEOUT_MS = 45000
let DVTP_MAX_TOTAL_TIMEOUT_MS = 180000
let DVTP_META_TIMEOUT_MS = 15000
let DVTP_STALL_TIMEOUT_MS = 25000
let MISSING_BACKOFF_MS = 60000
let REBUILDING_BACKOFF_MS = 4500
let layer_states = new Map<string, LayerTimelapseState>()


/**
 * Fetches a binary `DVTP1` payload using an activity/stall-aware watchdog so slow remote links
 * never time out while actively receiving bytes, while wedged connections fail cleanly.
 *
 * @param {string} arg0_url
 *
 * @returns {Promise<{ buffer: ArrayBuffer; headers: Headers } | null>}
 */
async function fetchBinaryWithStallWatchdogAsync (
  arg0_url: string
): Promise<{ buffer: ArrayBuffer; headers: Headers } | null> {
  //Convert from parameters
  let url = arg0_url

  //Declare local instance variables
  let ctrl = new AbortController()
  let max_timer: ReturnType<typeof setTimeout> | null = null
  let stall_timer: ReturnType<typeof setTimeout> | null = null

  let clear_timers = () => {
    if (stall_timer !== null) {
      clearTimeout(stall_timer)
      stall_timer = null
    }
    if (max_timer !== null) {
      clearTimeout(max_timer)
      max_timer = null
    }
  }
  let reset_stall = (arg0_ms: number) => {
    if (stall_timer !== null)
      clearTimeout(stall_timer)
    stall_timer = setTimeout(() => {
      try {
        ctrl.abort(new DOMException('Timelapse pack fetch stall timeout', 'TimeoutError'))
      } catch {}
    }, arg0_ms)
  }

  //Function body
  reset_stall(DVTP_HEADER_TIMEOUT_MS)
  max_timer = setTimeout(() => {
    try {
      ctrl.abort(new DOMException('Timelapse pack fetch max timeout', 'TimeoutError'))
    } catch {}
  }, DVTP_MAX_TOTAL_TIMEOUT_MS)

  try {
    let resp = await fetch(url, { signal: ctrl.signal })
    if (!resp.ok)
      return null

    reset_stall(DVTP_STALL_TIMEOUT_MS)
    if (!resp.body) {
      let ab = await resp.arrayBuffer()
      return { buffer: ab, headers: resp.headers }
    }

    let chunks: Uint8Array[] = []
    let reader = resp.body.getReader()
    let total_bytes = 0
    for (; ; ) {
      let step = await reader.read()
      if (step.value && step.value.byteLength > 0) {
        reset_stall(DVTP_STALL_TIMEOUT_MS)
        chunks.push(step.value)
        total_bytes += step.value.byteLength
      }
      if (step.done)
        break
    }

    let out = new Uint8Array(total_bytes)
    let off = 0
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], off)
      off += chunks[i].byteLength
    }
    return { buffer: out.buffer, headers: resp.headers }
  } catch {
    return null
  } finally {
    clear_timers()
  }
}


/**
 * Clears cached manifest, compressed batches, and decoded frames for specific (or all) timelapse layers
 * so subsequent requests immediately adopt a newly rebuilt `.dvtp` pack version.
 *
 * @param {string[]} [arg0_layer_ids]
 *
 * @returns {void}
 */
export function invalidateTimelapsePackClient (arg0_layer_ids?: string[]): void {
  //Convert from parameters
  let layer_ids = arg0_layer_ids

  //Function body
  if (!layer_ids || layer_ids.length === 0) {
    layer_states.clear()
    return
  }
  for (let i = 0; i < layer_ids.length; i++)
    layer_states.delete(layer_ids[i])
}


if ((import.meta as any)?.hot) {
  ;(import.meta as any).hot.dispose(() => {
    layer_states.clear()
  })
  ;(import.meta as any).hot.on('dataview:raster-cache-refreshed', (arg0_payload: any) => {
    let rebuilt = Array.isArray(arg0_payload?.rebuilt_timelapse_layers) ? arg0_payload.rebuilt_timelapse_layers : []
    if (rebuilt.length > 0)
      invalidateTimelapsePackClient(rebuilt)
  })
}


/**
 * Returns or creates the mutable per-layer timelapse pack state container.
 *
 * @param {string} arg0_layer_id
 *
 * @returns {LayerTimelapseState}
 */
function getOrCreateLayerState (arg0_layer_id: string): LayerTimelapseState {
  let st = layer_states.get(arg0_layer_id)
  if (!st) {
    st = {
      basePromise: null,
      baseRaster: null,
      batchPromises: new Map(),
      compressedByIdx: new Map(),
      decodedByYear: new Map(),
      decodePromises: new Map(),
      loadedBatches: new Map(),
      manifest: null,
      manifestPromise: null,
      missingUntilMs: 0,
      yearToIdx: new Map(),
    }
    layer_states.set(arg0_layer_id, st)
  }
  return st
}


/**
 * Evicts compressed 32-frame batch buffers outside `[cur_batch - 1, cur_batch + 2]` so long
 * multi-hour timelapse runs never retain hundreds of megabytes of past compressed `ArrayBuffer`s.
 *
 * @param {LayerTimelapseState} arg0_st
 * @param {number} arg1_cur_batch
 *
 * @returns {void}
 */
function evictDistantCompressedBatches (
  arg0_st: LayerTimelapseState,
  arg1_cur_batch: number
): void {
  //Convert from parameters
  let cur_batch = arg1_cur_batch
  let st = arg0_st

  //Declare local instance variables
  let max_keep = cur_batch + MAX_COMPRESSED_BATCHES_AHEAD
  let min_keep = cur_batch - MAX_COMPRESSED_BATCHES_BEHIND

  //Function body
  for (let [b_idx, range] of Array.from(st.loadedBatches.entries())) {
    if (b_idx < min_keep || b_idx > max_keep) {
      for (let i = range.startIdx; i < range.endIdx; i++)
        st.compressedByIdx.delete(i)
      st.loadedBatches.delete(b_idx)
    }
  }
}


/**
 * Releases decoded ring buffers, compressed batches, and static base rasters for any layer no
 * longer present in `arg0_active_layer_ids`.
 *
 * @param {string[]} arg0_active_layer_ids
 *
 * @returns {void}
 */
export function pruneInactiveTimelapseLayers (arg0_active_layer_ids: string[]): void {
  //Convert from parameters
  let active_set = new Set<string>(arg0_active_layer_ids || [])

  //Function body
  for (let [layer_id, st] of Array.from(layer_states.entries())) {
    if (active_set.has(layer_id))
      continue
    st.baseRaster = null
    st.compressedByIdx.clear()
    st.decodedByYear.clear()
    st.loadedBatches.clear()
    if (!st.manifestPromise && st.batchPromises.size === 0 && st.decodePromises.size === 0)
      layer_states.delete(layer_id)
  }
}


/**
 * Fetches and caches the compact `DVTP1` JSON manifest for a raster layer (memoising 404 misses).
 *
 * @param {string} arg0_layer_id
 *
 * @returns {Promise<DvtpClientManifest | null>}
 */
function ensureManifestAsync (arg0_layer_id: string): Promise<DvtpClientManifest | null> {
  let st = getOrCreateLayerState(arg0_layer_id)
  if (st.missingUntilMs > Date.now())
    return Promise.resolve(null)
  if (st.manifest)
    return Promise.resolve(st.manifest)
  if (st.manifestPromise)
    return st.manifestPromise

  let p = (async () => {
    let ctrl = new AbortController()
    let timer = setTimeout(() => {
      try {
        ctrl.abort(new DOMException('Timelapse manifest timeout', 'TimeoutError'))
      } catch {}
    }, DVTP_META_TIMEOUT_MS)
    try {
      let resp = await fetch(`/api/raster/timelapse_pack?layer=${encodeURIComponent(arg0_layer_id)}&meta=1`, {
        signal: ctrl.signal,
      })
      if (!resp.ok) {
        let is_rebuilding = false
        try {
          let err_json = await resp.json()
          is_rebuilding = Boolean(err_json?.rebuilding)
        } catch {}
        st.missingUntilMs = Date.now() + (is_rebuilding ? REBUILDING_BACKOFF_MS : MISSING_BACKOFF_MS)
        return null
      }
      let json = (await resp.json()) as DvtpClientManifest & { rebuilding?: boolean }
      if (!json || !json.available || !Array.isArray(json.frames) || json.frames.length === 0) {
        let is_rebuilding = Boolean(json?.rebuilding)
        st.missingUntilMs = Date.now() + (is_rebuilding ? REBUILDING_BACKOFF_MS : MISSING_BACKOFF_MS)
        return null
      }
      st.missingUntilMs = 0
      st.manifest = json
      st.yearToIdx.clear()
      for (let i = 0; i < json.frames.length; i++)
        st.yearToIdx.set(json.frames[i].year, i)
      return json
    } catch {
      return null
    } finally {
      clearTimeout(timer)
      st.manifestPromise = null
    }
  })()

  st.manifestPromise = p
  return p
}


/**
 * Decodes a striped compressed frame blob (`uint32[stripeCount]` lengths + compressed stripes) in parallel Web Workers.
 *
 * @param {Uint8Array} arg0_blob
 * @param {number} arg1_width
 * @param {number} arg2_height
 * @param {number} arg3_stripe_count
 * @param {number} arg4_codec
 *
 * @returns {Promise<Array<{ f32?: Float32Array; rg8?: Uint8Array; rows: number; u8?: Uint8Array; y0: number }>>}
 */
async function decodeStripedBlobInWorkersAsync (
  arg0_blob: Uint8Array,
  arg1_width: number,
  arg2_height: number,
  arg3_stripe_count: number,
  arg4_codec: number
): Promise<Array<{ f32?: Float32Array; rg8?: Uint8Array; rows: number; u8?: Uint8Array; y0: number }>> {
  let blob = arg0_blob
  let codec = arg4_codec
  let h = arg2_height
  let sc = arg3_stripe_count
  let w = arg1_width

  let dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
  let base_rows = Math.floor(h/sc)
  let rem = h - base_rows*sc
  let cursor = sc*4
  let jobs: Promise<{ f32?: Float32Array; rg8?: Uint8Array; rows: number; u8?: Uint8Array; y0: number }>[] = []
  let y0 = 0

  for (let s = 0; s < sc; s++) {
    let comp_len = dv.getUint32(s*4, true)
    let rows = base_rows + (s < rem ? 1 : 0)
    let comp_slice = blob.slice(cursor, cursor + comp_len)
    cursor += comp_len
    let cur_y0 = y0
    y0 += rows

    let p = dispatchStripeToWorker(s, cur_y0, rows, w, codec, comp_slice.buffer).then((arg0_res) => {
      if (arg0_res.isRg8)
        return { rg8: new Uint8Array(arg0_res.outBuf), rows: arg0_res.rows, y0: arg0_res.y0 }
      if (arg0_res.isU8)
        return { rows: arg0_res.rows, u8: new Uint8Array(arg0_res.outBuf), y0: arg0_res.y0 }
      return { f32: new Float32Array(arg0_res.outBuf), rows: arg0_res.rows, y0: arg0_res.y0 }
    })
    jobs.push(p)
  }

  return Promise.all(jobs)
}


/**
 * Downloads and decodes the Mode 1 static base Float32 raster ONCE per session (e.g. Elevation 1950AD).
 *
 * @param {LayerTimelapseState} arg0_st
 * @param {DvtpClientManifest} arg1_manifest
 *
 * @returns {Promise<DecodedRaster | null>}
 */
function ensureBaseRasterAsync (
  arg0_st: LayerTimelapseState,
  arg1_manifest: DvtpClientManifest
): Promise<DecodedRaster | null> {
  let manifest = arg1_manifest
  let st = arg0_st

  if (manifest.mode !== DVTP_MODE_F32_BASE_I16_DELTA)
    return Promise.resolve(null)
  if (st.baseRaster)
    return Promise.resolve(st.baseRaster)
  if (st.basePromise)
    return st.basePromise

  let p = (async () => {
    try {
      let v_param = manifest.pack_version ? `&v=${encodeURIComponent(manifest.pack_version)}` : ''
      let fetched = await fetchBinaryWithStallWatchdogAsync(
        `/api/raster/timelapse_pack?layer=${encodeURIComponent(manifest.layer)}&base=1${v_param}`
      )
      if (!fetched)
        return null
      let ab = fetched.buffer
      let stripes = await decodeStripedBlobInWorkersAsync(
        new Uint8Array(ab),
        manifest.width,
        manifest.height,
        manifest.stripe_count,
        DVRS_CODEC_V2_DENSE_DELTA1_DEFLATE
      )
      let total_cells = manifest.width*manifest.height
      let cached_f32: Float32Array | null = null
      let base_raster: DecodedRaster = {
        bounds: [-180, -90, 180, 90],
        data: null as any,
        fullHeight: manifest.height,
        fullWidth: manifest.width,
        gpuTextureFormat: 'r32float',
        height: manifest.height,
        max: manifest.base_max,
        mean: 0,
        min: manifest.base_min,
        stdDev: 1,
        stripeViews: stripes.map((arg0_s) => ({ f32: arg0_s.f32, rows: arg0_s.rows, y0: arg0_s.y0 })),
        totalCells: total_cells,
        validCount: total_cells,
        width: manifest.width,
      }
      Object.defineProperty(base_raster, 'data', {
        configurable: true,
        enumerable: true,
        get () {
          if (cached_f32)
            return cached_f32
          let out = new Float32Array(total_cells)
          let w = manifest.width
          for (let i = 0; i < stripes.length; i++) {
            let sv = stripes[i]
            if (sv && sv.f32)
              out.set(sv.f32, sv.y0*w)
          }
          cached_f32 = out
          base_raster.stripeViews = undefined
          Object.defineProperty(base_raster, 'data', {
            configurable: true,
            enumerable: true,
            value: out,
            writable: true,
          })
          return out
        },
      })
      st.baseRaster = base_raster
      return base_raster
    } catch {
      return null
    } finally {
      st.basePromise = null
    }
  })()

  st.basePromise = p
  return p
}


/**
 * Streams one contiguous 32-keyframe compressed batch from the server into `st.compressedByIdx`.
 *
 * @param {LayerTimelapseState} arg0_st
 * @param {DvtpClientManifest} arg1_manifest
 * @param {number} arg2_batch_idx
 *
 * @returns {Promise<void>}
 */
function ensureBatchLoadedAsync (
  arg0_st: LayerTimelapseState,
  arg1_manifest: DvtpClientManifest,
  arg2_batch_idx: number
): Promise<void> {
  let batch_idx = arg2_batch_idx
  let manifest = arg1_manifest
  let st = arg0_st

  let start_idx = batch_idx*BATCH_FRAME_COUNT
  if (start_idx >= manifest.frame_count)
    return Promise.resolve()

  let end_idx = Math.min(manifest.frame_count, start_idx + BATCH_FRAME_COUNT)
  let needs_fetch = false
  for (let i = start_idx; i < end_idx; i++) {
    let fm = manifest.frames[i]
    if (fm.length > 0 && !st.compressedByIdx.has(i)) {
      needs_fetch = true
      break
    }
  }
  if (!needs_fetch)
    return Promise.resolve()

  let existing = st.batchPromises.get(batch_idx)
  if (existing)
    return existing

  let count = end_idx - start_idx
  let v_param = manifest.pack_version ? `&v=${encodeURIComponent(manifest.pack_version)}` : ''
  let p = (async () => {
    try {
      let fetched = await fetchBinaryWithStallWatchdogAsync(
        `/api/raster/timelapse_pack?layer=${encodeURIComponent(manifest.layer)}&start_idx=${start_idx}&count=${count}${v_param}`
      )
      if (!fetched)
        return
      let base_off = parseInt(fetched.headers.get('x-dvtp-base-offset') || '0', 10) || 0
      let ab = fetched.buffer
      let u8 = new Uint8Array(ab)
      for (let i = start_idx; i < end_idx; i++) {
        let fm = manifest.frames[i]
        if (fm.length <= 0)
          continue
        let rel = fm.offset - base_off
        if (rel >= 0 && rel + fm.length <= u8.byteLength)
          st.compressedByIdx.set(i, u8.subarray(rel, rel + fm.length))
      }
      st.loadedBatches.set(batch_idx, { endIdx: end_idx, startIdx: start_idx })
      evictDistantCompressedBatches(st, batch_idx)
    } catch {
      //Ignore transient batch prefetch errors; caller falls back cleanly
    } finally {
      st.batchPromises.delete(batch_idx)
    }
  })()

  st.batchPromises.set(batch_idx, p)
  return p
}


/**
 * Builds a DecodedRaster for a single frame index inside the pack (Uint8, Identity, or GPU Int16 Delta).
 *
 * @param {LayerTimelapseState} arg0_st
 * @param {DvtpClientManifest} arg1_manifest
 * @param {number} arg2_frame_idx
 *
 * @returns {Promise<DecodedRaster | null>}
 */
function decodeFrameByIdxAsync (
  arg0_st: LayerTimelapseState,
  arg1_manifest: DvtpClientManifest,
  arg2_frame_idx: number
): Promise<DecodedRaster | null> {
  let frame_idx = arg2_frame_idx
  let manifest = arg1_manifest
  let st = arg0_st

  let fm = manifest.frames[frame_idx]
  if (!fm)
    return Promise.resolve(null)

  let cached = st.decodedByYear.get(fm.year)
  if (cached)
    return Promise.resolve(cached)

  let existing = st.decodePromises.get(fm.year)
  if (existing)
    return existing

  let batch_idx = Math.floor(frame_idx/BATCH_FRAME_COUNT)
  let total_cells = manifest.width*manifest.height

  let p = (async () => {
    try {
      //1. Ensure static base (mode 1) and containing compressed batch in parallel
      let [base_raster] = await Promise.all([
        manifest.mode === DVTP_MODE_F32_BASE_I16_DELTA ? ensureBaseRasterAsync(st, manifest) : Promise.resolve(null),
        fm.length > 0 ? ensureBatchLoadedAsync(st, manifest, batch_idx) : Promise.resolve(),
      ])

      if (manifest.mode === DVTP_MODE_F32_BASE_I16_DELTA && !base_raster)
        return null

      let result: DecodedRaster

      if (fm.flags === DVTP_FLAG_IDENTITY_BASE && base_raster) {
        //0-byte static frame (e.g. Elevation 1950..2026): zero decode, zero GPU upload!
        result = {
          bounds: [-180, -90, 180, 90],
          data: null as any,
          deltaBaseRaster: base_raster,
          deltaIsIdentity: true,
          fullHeight: manifest.height,
          fullWidth: manifest.width,
          gpuTextureFormat: 'r32float',
          height: manifest.height,
          max: fm.max,
          mean: fm.mean,
          min: fm.min,
          stdDev: fm.std_dev,
          totalCells: total_cells,
          validCount: total_cells,
          width: manifest.width,
        }
        Object.defineProperty(result, 'data', {
          configurable: true,
          enumerable: true,
          get () {
            return base_raster!.data
          },
        })
      } else if (fm.flags === DVTP_FLAG_INT16_DELTA && base_raster) {
        let comp = st.compressedByIdx.get(frame_idx)
        if (!comp)
          return null
        let stripes = await decodeStripedBlobInWorkersAsync(
          comp,
          manifest.width,
          manifest.height,
          manifest.stripe_count,
          DVRS_CODEC_V2_INT16_DELTA_RG8
        )
        let delta_stripes = stripes.map((arg0_s) => ({
          rg8: arg0_s.rg8!,
          rows: arg0_s.rows,
          y0: arg0_s.y0,
        }))
        let cached_f32: Float32Array | null = null
        result = {
          bounds: [-180, -90, 180, 90],
          data: null as any,
          deltaBaseRaster: base_raster,
          deltaIsIdentity: false,
          deltaStripeViews: delta_stripes,
          fullHeight: manifest.height,
          fullWidth: manifest.width,
          gpuTextureFormat: 'r32float',
          height: manifest.height,
          max: fm.max,
          mean: fm.mean,
          min: fm.min,
          stdDev: fm.std_dev,
          totalCells: total_cells,
          validCount: total_cells,
          width: manifest.width,
        }
        Object.defineProperty(result, 'data', {
          configurable: true,
          enumerable: true,
          get () {
            if (cached_f32)
              return cached_f32
            let base_f32 = base_raster!.data
            let out = new Float32Array(total_cells)
            let w = manifest.width
            for (let s = 0; s < delta_stripes.length; s++) {
              let sv = delta_stripes[s]
              let rg8 = sv.rg8
              let off = sv.y0*w
              let cnt = sv.rows*w
              for (let i = 0; i < cnt; i++) {
                let u16 = (rg8[i << 1] << 8) | rg8[(i << 1) + 1]
                let s16 = u16 >= 32768 ? (u16 - 65536) : u16
                out[off + i] = base_f32[off + i] + s16
              }
            }
            cached_f32 = out
            Object.defineProperty(result, 'data', {
              configurable: true,
              enumerable: true,
              value: out,
              writable: true,
            })
            return out
          },
        })
      } else {
        //Mode 0: full-4K Uint8 categorical stripes (Holdridge Lifezones)
        let comp = st.compressedByIdx.get(frame_idx)
        if (!comp)
          return null
        let stripes = await decodeStripedBlobInWorkersAsync(
          comp,
          manifest.width,
          manifest.height,
          manifest.stripe_count,
          DVRS_CODEC_V2_UINT8_DEFLATE
        )
        let u8_stripes = stripes.map((arg0_s) => ({
          rows: arg0_s.rows,
          u8: arg0_s.u8!,
          y0: arg0_s.y0,
        }))
        let cached_f32: Float32Array | null = null
        let cached_u8: Uint8Array | null = null
        result = {
          bounds: [-180, -90, 180, 90],
          data: null as any,
          fullHeight: manifest.height,
          fullWidth: manifest.width,
          gpuTextureFormat: 'r8unorm',
          height: manifest.height,
          max: fm.max,
          mean: fm.mean,
          min: fm.min,
          stdDev: fm.std_dev,
          stripeViews: u8_stripes,
          totalCells: total_cells,
          validCount: total_cells,
          width: manifest.width,
        }
        Object.defineProperty(result, 'data', {
          configurable: true,
          enumerable: true,
          get () {
            if (cached_f32)
              return cached_f32
            let out = new Float32Array(total_cells)
            let w = manifest.width
            for (let s = 0; s < u8_stripes.length; s++) {
              let sv = u8_stripes[s]
              let off = sv.y0*w
              let src = sv.u8
              for (let i = 0; i < src.length; i++)
                out[off + i] = src[i]
            }
            cached_f32 = out
            Object.defineProperty(result, 'data', {
              configurable: true,
              enumerable: true,
              value: out,
              writable: true,
            })
            return out
          },
        })
        Object.defineProperty(result, 'rawUint8Data', {
          configurable: true,
          enumerable: true,
          get () {
            if (cached_u8)
              return cached_u8
            let out = new Uint8Array(total_cells)
            let w = manifest.width
            for (let s = 0; s < u8_stripes.length; s++) {
              let sv = u8_stripes[s]
              out.set(sv.u8, sv.y0*w)
            }
            cached_u8 = out
            Object.defineProperty(result, 'rawUint8Data', {
              configurable: true,
              enumerable: true,
              value: out,
              writable: true,
            })
            return out
          },
        })
      }

      //Insert into bounded LRU decoded ring buffer
      if (st.decodedByYear.has(fm.year))
        st.decodedByYear.delete(fm.year)
      st.decodedByYear.set(fm.year, result)
      for (; st.decodedByYear.size > MAX_DECODED_RING_PER_LAYER; ) {
        let oldest_yr = st.decodedByYear.keys().next().value
        if (oldest_yr === undefined || oldest_yr === fm.year)
          break
        st.decodedByYear.delete(oldest_yr)
      }

      return result
    } finally {
      st.decodePromises.delete(fm.year)
    }
  })()

  st.decodePromises.set(fm.year, p)
  return p
}


/**
 * Proactively warms the next compressed 32-frame batch and pre-decodes the next `PREDECODE_AHEAD_COUNT`
 * frames ahead of `arg1_current_year` in parallel Web Workers so playback frame flips stay < 0,05 ms.
 *
 * @param {string} arg0_layer_id
 * @param {number} arg1_current_year
 *
 * @returns {void}
 */
export function warmTimelapsePackLookahead (arg0_layer_id: string, arg1_current_year: number): void {
  let layer_id = arg0_layer_id
  let yr = Math.round(arg1_current_year)
  let st = getOrCreateLayerState(layer_id)
  if (st.missingUntilMs > Date.now())
    return

  void ensureManifestAsync(layer_id).then((arg0_manifest) => {
    if (!arg0_manifest)
      return
    let idx = st.yearToIdx.get(yr)
    if (idx === undefined) {
      //Snap to largest year <= yr
      idx = 0
      for (let i = 0; i < arg0_manifest.frames.length; i++) {
        if (arg0_manifest.frames[i].year <= yr)
          idx = i
        else
          break
      }
    }

    let cur_batch = Math.floor(idx/BATCH_FRAME_COUNT)
    evictDistantCompressedBatches(st, cur_batch)
    void ensureBatchLoadedAsync(st, arg0_manifest, cur_batch)
    //Prefetch next 32-frame batch once inside second half of current batch
    if ((idx % BATCH_FRAME_COUNT) >= (BATCH_FRAME_COUNT >> 1))
      void ensureBatchLoadedAsync(st, arg0_manifest, cur_batch + 1)

    if (arg0_manifest.mode === DVTP_MODE_F32_BASE_I16_DELTA && !st.baseRaster)
      void ensureBaseRasterAsync(st, arg0_manifest)

    //Pre-decode up to PREDECODE_AHEAD_COUNT frames ahead into the sliding ring buffer
    let max_idx = Math.min(arg0_manifest.frame_count - 1, idx + PREDECODE_AHEAD_COUNT)
    for (let k = idx; k <= max_idx; k++) {
      let fy = arg0_manifest.frames[k].year
      if (!st.decodedByYear.has(fy) && !st.decodePromises.has(fy))
        void decodeFrameByIdxAsync(st, arg0_manifest, k)
    }
  })
}


/**
 * Synchronous O(1) lookup of a pre-decoded `DVTP1` timelapse frame (< 0,02 ms).
 * Automatically pumps lookahead pre-decoding on hit when requested.
 *
 * @param {string} arg0_layer_id
 * @param {number} arg1_year
 * @param {{ warmLookahead?: boolean }} [arg2_options]
 *
 * @returns {DecodedRaster | null}
 */
export function getTimelapsePackFrameSync (
  arg0_layer_id: string,
  arg1_year: number,
  arg2_options?: { warmLookahead?: boolean }
): DecodedRaster | null {
  //Convert from parameters
  let layer_id = arg0_layer_id
  let options = arg2_options || {}
  let year = arg1_year

  //Declare local instance variables
  let st = layer_states.get(layer_id)

  //Guard clauses
  if (!st || st.missingUntilMs > Date.now() || !st.manifest)
    return null

  //Function body
  let hit = st.decodedByYear.get(year) || null
  if (hit) {
    //Touch LRU + keep next frames pre-decoded ahead during playback
    st.decodedByYear.delete(year)
    st.decodedByYear.set(year, hit)
    if (options.warmLookahead !== false)
      warmTimelapsePackLookahead(layer_id, year)
    return hit
  }

  //Return statement
  return null
}


/**
 * Fetches and decodes a keyframe via the layer's `DVTP1` timelapse pack if available,
 * returning `null` cleanly when no `.dvtp` pack exists (or when paused without cached pack data)
 * so single-frame clicks use fast progressive `/api/raster/bin` streaming instead of downloading
 * multi-frame 32-keyframe batches.
 *
 * @param {string} arg0_layer_id
 * @param {number} arg1_year
 * @param {{ allowNetworkLoad?: boolean; signal?: AbortSignal }} [arg2_options]
 *
 * @returns {Promise<DecodedRaster | null>}
 */
export async function fetchTimelapsePackFrameAsync (
  arg0_layer_id: string,
  arg1_year: number,
  arg2_options?: { allowNetworkLoad?: boolean; signal?: AbortSignal }
): Promise<DecodedRaster | null> {
  //Convert from parameters
  let layer_id = arg0_layer_id
  let options = arg2_options || {}
  let year = arg1_year

  //Declare local instance variables
  let allow_network_load = Boolean(options.allowNetworkLoad)
  let signal = options.signal
  let st = getOrCreateLayerState(layer_id)

  //Guard clauses
  if (signal?.aborted || st.missingUntilMs > Date.now())
    return null

  let sync_hit = getTimelapsePackFrameSync(layer_id, year, { warmLookahead: allow_network_load })
  if (sync_hit)
    return sync_hit

  //When paused (single click), only decode from already-loaded pack buffers; otherwise let /api/raster/bin stream a single frame
  if (!allow_network_load) {
    if (!st.manifest)
      return null
    let cached_idx = st.yearToIdx.get(year)
    if (cached_idx === undefined)
      return null
    let fm = st.manifest.frames[cached_idx]
    if (!fm)
      return null
    let can_decode_locally = (st.manifest.mode === DVTP_MODE_F32_BASE_I16_DELTA)
      ? Boolean(st.baseRaster && (fm.flags === DVTP_FLAG_IDENTITY_BASE || st.compressedByIdx.has(cached_idx)))
      : st.compressedByIdx.has(cached_idx)
    if (!can_decode_locally)
      return null
    return decodeFrameByIdxAsync(st, st.manifest, cached_idx)
  }

  //Function body
  let race_with_signal = async <T>(arg0_promise: Promise<T>): Promise<T | null> => {
    if (!signal)
      return arg0_promise
    if (signal.aborted)
      return null
    let on_abort: (() => void) | null = null
    let abort_p = new Promise<null>((arg0_resolve) => {
      on_abort = () => arg0_resolve(null)
      signal.addEventListener('abort', on_abort, { once: true })
    })
    try {
      return await Promise.race([arg0_promise, abort_p])
    } finally {
      if (on_abort)
        signal.removeEventListener('abort', on_abort)
    }
  }

  let manifest = await race_with_signal(ensureManifestAsync(layer_id))
  if (!manifest || signal?.aborted)
    return null

  let idx = st.yearToIdx.get(year)
  if (idx === undefined)
    return null

  let raster = await race_with_signal(decodeFrameByIdxAsync(st, manifest, idx))
  if (raster && !signal?.aborted)
    warmTimelapsePackLookahead(layer_id, year)

  //Return statement
  return raster
}
