/**
 * Offline multi-threaded compiler for contiguous `DVTP1` Timelapse Raster Packs
 * (`data/0.cache/raster_cache/packs/timelapse_<layer_id>.dvtp`).
 *
 * Builds:
 * - `holdridge_lifezones`: Mode 0 (full-4K 8-stripe Uint8 raw-deflate, ~0,23 MB/frame, ~50 MB for all 219 years).
 * - `elevation`: Mode 1 (1 static full-4K 1950AD ETOPO 2022 Float32 base frame + 0-byte identity markers
 *   for static 1950-2026 years + 8-stripe 1m-exact Int16 spatial-delta frames for pre-1950 years,
 *   ~0,10-0,63 MB/frame vs 23,23 MB previously -> 40x-200x reduction!).
 *
 * Usage:
 *   node --max-old-space-size=8192 ./scripts/compile_timelapse_raster_packs.ts [--layers=holdridge_lifezones,elevation] [--force]
 *
 * @module scripts/compile_timelapse_raster_packs
 */

import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { performance } from 'perf_hooks'
import { Worker } from 'worker_threads'
import zlib from 'zlib'
import { loadAndParseLayers, type ParsedDataLayer } from '../core/server/layer_parser.ts'
import {
  DVTP_FLAG_IDENTITY_BASE,
  DVTP_FRAME_REC_BYTES,
  DVTP_HEADER_BYTES,
  DVTP_MAGIC,
  DVTP_MODE_F32_BASE_I16_DELTA,
  DVTP_MODE_UINT8_STRIPES,
  DVTP_VERSION,
  getTimelapsePackPath,
} from '../core/server/raster_timelapse_pack.ts'
import {
  computeFileSha1Sync,
  loadTimelapseSidecarManifest,
  saveTimelapseSidecarManifest,
  verifyGenuineFileChangeSync,
  type DvtpSidecarManifest,
  type RasterFileFingerprint,
} from '../core/server/raster_source_fingerprint.ts'

let STRIPE_COUNT = 8

interface CompiledFrameBlob {
  blob: Buffer
  flags: number
  max: number
  mean: number
  min: number
  sha1: string
  std_dev: number
  year: number
}

//Inline worker thread source for parallel PNG inflate + unfilter + 8-stripe raw-deflate encoding
let WORKER_CODE = `
const fs = require('fs');
const zlib = require('zlib');
const { parentPort, workerData } = require('worker_threads');

const baseF32 = workerData && workerData.baseSharedBuf ? new Float32Array(workerData.baseSharedBuf) : null;
const baseSha1 = workerData ? workerData.baseSha1 : '';
const crypto = require('crypto');

function decodePngToBuffer(filePath, mode) {
  const buf = fs.readFileSync(filePath);
  const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
  if (mode === 1 && baseSha1 && sha1 === baseSha1) {
    return { identical: true, sha1, w: 4320, h: 2160 };
  }
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  const idats = [];
  let pos = 8;
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const typ = buf.readUInt32BE(pos + 4);
    if (typ === 0x49444154) idats.push(buf.subarray(pos + 8, pos + 8 + len));
    else if (typ === 0x49454e44) break;
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(idats.length === 1 ? idats[0] : Buffer.concat(idats));
  const rowBytes = w * 4;
  const stride = rowBytes + 1;
  for (let y = 0; y < h; y++) {
    const ro = y * stride;
    const ft = raw[ro];
    if (ft === 0) continue;
    const po = ro + 1;
    const pr = po - stride;
    if (ft === 1) {
      for (let x = 4; x < rowBytes; x++) raw[po + x] = (raw[po + x] + raw[po + x - 4]) & 0xff;
    } else if (ft === 2 && y > 0) {
      for (let x = 0; x < rowBytes; x++) raw[po + x] = (raw[po + x] + raw[pr + x]) & 0xff;
    } else if (ft === 3) {
      for (let x = 0; x < rowBytes; x++) {
        const a = x >= 4 ? raw[po + x - 4] : 0;
        const b = y > 0 ? raw[pr + x] : 0;
        raw[po + x] = (raw[po + x] + ((a + b) >>> 1)) & 0xff;
      }
    } else if (ft === 4) {
      for (let x = 0; x < rowBytes; x++) {
        const a = x >= 4 ? raw[po + x - 4] : 0;
        const b = y > 0 ? raw[pr + x] : 0;
        const c = (x >= 4 && y > 0) ? raw[pr + x - 4] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        raw[po + x] = (raw[po + x] + (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c))) & 0xff;
      }
    }
  }
  return { identical: false, raw, sha1, stride, w, h };
}

parentPort.on('message', (job) => {
  try {
    const { year, filePath, mode, stripeCount, baseMin, baseMax } = job;
    const dec = decodePngToBuffer(filePath, mode);
    if (dec.identical) {
      parentPort.postMessage({
        ok: true,
        year,
        flags: 1,
        min: baseMin,
        max: baseMax,
        mean: 0,
        sha1: dec.sha1,
        std_dev: 1,
        blob: new Uint8Array(0),
      });
      return;
    }

    const { raw, stride, w, h } = dec;
    const baseRows = Math.floor(h / stripeCount);
    const rem = h - baseRows * stripeCount;
    const stripes = [];
    let min = Infinity, max = -Infinity, sum = 0, sumSq = 0, valid = 0;
    let y0 = 0;

    if (mode === 0) {
      // Uint8 categorical stripes
      for (let s = 0; s < stripeCount; s++) {
        const rows = baseRows + (s < rem ? 1 : 0);
        const n = w * rows;
        const plane = Buffer.allocUnsafe(n);
        let p = 0;
        for (let y = y0; y < y0 + rows; y++) {
          let so = y * stride + 1;
          for (let x = 0; x < w; x++) {
            const v = raw[so + 3];
            so += 4;
            plane[p++] = v;
            if (v < min) min = v;
            if (v > max) max = v;
            sum += v;
            valid++;
          }
        }
        stripes.push(zlib.deflateRawSync(plane, { level: 6 }));
        y0 += rows;
      }
      const header = Buffer.allocUnsafe(stripeCount * 4);
      for (let s = 0; s < stripeCount; s++) header.writeUInt32LE(stripes[s].length, s * 4);
      const full = Buffer.concat([header, ...stripes]);
      const mean = valid > 0 ? sum / valid : 0;
      parentPort.postMessage({
        ok: true,
        year,
        flags: 0,
        min: Number.isFinite(min) ? min : 0,
        max: Number.isFinite(max) ? max : 38,
        mean,
        sha1: dec.sha1,
        std_dev: 1,
        blob: full,
      });
      return;
    }

    // Mode 1: Int16 1-metre spatial-delta vs baseF32
    const tmpF32 = new Float32Array(1);
    const tmpU32 = new Uint32Array(tmpF32.buffer);
    let anyNonZero = false;
    for (let s = 0; s < stripeCount; s++) {
      const rows = baseRows + (s < rem ? 1 : 0);
      const n = w * rows;
      const hi = Buffer.allocUnsafe(n);
      const lo = Buffer.allocUnsafe(n);
      let prev = 0;
      let idx = 0;
      for (let y = y0; y < y0 + rows; y++) {
        let so = y * stride + 1;
        let bo = y * w;
        for (let x = 0; x < w; x++) {
          tmpU32[0] = ((raw[so] << 24) | (raw[so + 1] << 16) | (raw[so + 2] << 8) | raw[so + 3]) >>> 0;
          so += 4;
          const v = tmpF32[0];
          const bv = baseF32[bo + x];
          let q = 0;
          if (Number.isFinite(v) && Number.isFinite(bv)) {
            if (v < min) min = v;
            if (v > max) max = v;
            sum += v;
            valid++;
            q = Math.max(-32767, Math.min(32767, Math.round(v - bv)));
            if (q !== 0) anyNonZero = true;
          }
          const d = q - prev;
          prev = q;
          const zz = ((d << 1) ^ (d >> 31)) & 0xffff;
          hi[idx] = zz >>> 8;
          lo[idx] = zz & 0xff;
          idx++;
        }
      }
      stripes.push(zlib.deflateRawSync(Buffer.concat([hi, lo]), { level: 6 }));
      y0 += rows;
    }

    if (!anyNonZero) {
      parentPort.postMessage({
        ok: true,
        year,
        flags: 1,
        min: Number.isFinite(min) ? min : baseMin,
        max: Number.isFinite(max) ? max : baseMax,
        mean: valid > 0 ? sum / valid : 0,
        sha1: dec.sha1,
        std_dev: 1,
        blob: new Uint8Array(0),
      });
      return;
    }

    const header = Buffer.allocUnsafe(stripeCount * 4);
    for (let s = 0; s < stripeCount; s++) header.writeUInt32LE(stripes[s].length, s * 4);
    const full = Buffer.concat([header, ...stripes]);
    parentPort.postMessage({
      ok: true,
      year,
      flags: 2,
      min: Number.isFinite(min) ? min : baseMin,
      max: Number.isFinite(max) ? max : baseMax,
      mean: valid > 0 ? sum / valid : 0,
      sha1: dec.sha1,
      std_dev: 1,
      blob: full,
    });
  } catch (err) {
    parentPort.postMessage({ ok: false, year: job.year, error: String(err && err.message || err) });
  }
});
`


/**
 * Decodes a Float32 GeoPNG synchronously on main thread (used once for the static base frame).
 *
 * @param {string} arg0_file_path
 *
 * @returns {{ f32: Float32Array; h: number; max: number; min: number; sha1: string; w: number }}
 */
function decodeBaseFloat32Png (arg0_file_path: string): {
  f32: Float32Array
  h: number
  max: number
  min: number
  sha1: string
  w: number
} {
  let buf = fs.readFileSync(arg0_file_path)
  let sha1 = crypto.createHash('sha1').update(buf).digest('hex')
  let w = buf.readUInt32BE(16)
  let h = buf.readUInt32BE(20)
  let idats: Buffer[] = []
  let pos = 8
  while (pos + 12 <= buf.length) {
    let len = buf.readUInt32BE(pos)
    let typ = buf.readUInt32BE(pos + 4)
    if (typ === 0x49444154)
      idats.push(buf.subarray(pos + 8, pos + 8 + len))
    else if (typ === 0x49454e44)
      break
    pos += 12 + len
  }
  let raw = zlib.inflateSync(idats.length === 1 ? idats[0] : Buffer.concat(idats))
  let row_bytes = w*4
  let stride = row_bytes + 1
  for (let y = 0; y < h; y++) {
    let ro = y*stride
    let ft = raw[ro]
    if (ft === 0)
      continue
    let po = ro + 1
    let pr = po - stride
    if (ft === 1) {
      for (let x = 4; x < row_bytes; x++) raw[po + x] = (raw[po + x] + raw[po + x - 4]) & 0xff
    } else if (ft === 2 && y > 0) {
      for (let x = 0; x < row_bytes; x++) raw[po + x] = (raw[po + x] + raw[pr + x]) & 0xff
    } else if (ft === 3) {
      for (let x = 0; x < row_bytes; x++) {
        let a = x >= 4 ? raw[po + x - 4] : 0
        let b = y > 0 ? raw[pr + x] : 0
        raw[po + x] = (raw[po + x] + ((a + b) >>> 1)) & 0xff
      }
    } else if (ft === 4) {
      for (let x = 0; x < row_bytes; x++) {
        let a = x >= 4 ? raw[po + x - 4] : 0
        let b = y > 0 ? raw[pr + x] : 0
        let c = (x >= 4 && y > 0) ? raw[pr + x - 4] : 0
        let p = a + b - c
        let pa = Math.abs(p - a)
        let pb = Math.abs(p - b)
        let pc = Math.abs(p - c)
        raw[po + x] = (raw[po + x] + (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c))) & 0xff
      }
    }
  }
  let f32 = new Float32Array(w*h)
  let u32 = new Uint32Array(f32.buffer)
  let min = Infinity
  let max = -Infinity
  for (let y = 0; y < h; y++) {
    let so = y*stride + 1
    let dr = y*w
    for (let x = 0; x < w; x++) {
      u32[dr + x] = ((raw[so] << 24) | (raw[so + 1] << 16) | (raw[so + 2] << 8) | raw[so + 3]) >>> 0
      so += 4
      let v = f32[dr + x]
      if (Number.isFinite(v)) {
        if (v < min) min = v
        if (v > max) max = v
      }
    }
  }
  return { f32, h, max, min, sha1, w }
}


/**
 * Encodes the static Float32 base raster into 8 compressed stripes matching DVRS v2 codec 13 (dense delta1).
 *
 * @param {Float32Array} arg0_f32
 * @param {number} arg1_w
 * @param {number} arg2_h
 * @param {number} arg3_stripe_count
 *
 * @returns {Buffer}
 */
function encodeBaseFloat32Stripes (
  arg0_f32: Float32Array,
  arg1_w: number,
  arg2_h: number,
  arg3_stripe_count: number
): Buffer {
  let f32 = arg0_f32
  let h = arg2_h
  let sc = arg3_stripe_count
  let u32 = new Uint32Array(f32.buffer, f32.byteOffset, f32.length)
  let w = arg1_w

  let base_rows = Math.floor(h/sc)
  let rem = h - base_rows*sc
  let stripes: Buffer[] = []
  let y0 = 0

  for (let s = 0; s < sc; s++) {
    let rows = base_rows + (s < rem ? 1 : 0)
    let n = w*rows
    let start_idx = y0*w
    let raw = Buffer.allocUnsafe(n*4)
    let prev = 0
    for (let i = 0; i < n; i++) {
      let bits = u32[start_idx + i]
      let st = (bits & 0x80000000) ? (~bits >>> 0) : ((bits ^ 0x80000000) >>> 0)
      let d = (st - prev) | 0
      prev = st
      let zz = ((d << 1) ^ (d >> 31)) >>> 0
      raw[i] = (zz >>> 24) & 0xff
      raw[n + i] = (zz >>> 16) & 0xff
      raw[n*2 + i] = (zz >>> 8) & 0xff
      raw[n*3 + i] = zz & 0xff
    }
    stripes.push(zlib.deflateRawSync(raw, { level: 6 }))
    y0 += rows
  }

  let hdr = Buffer.allocUnsafe(sc*4)
  for (let s = 0; s < sc; s++)
    hdr.writeUInt32LE(stripes[s].length, s*4)

  return Buffer.concat([hdr, ...stripes])
}


/**
 * Compiles one layer's entire multi-millennium timeline into an atomic `timelapse_<layer>.dvtp` archive.
 *
 * @param {any} arg0_registry
 * @param {ParsedDataLayer} arg1_layer
 * @param {boolean} arg2_force
 *
 * @returns {Promise<void>}
 */
async function compileLayerTimelapsePackAsync (
  arg0_registry: any,
  arg1_layer: ParsedDataLayer,
  arg2_force: boolean
): Promise<void> {
  let force = arg2_force
  let layer = arg1_layer
  let registry = arg0_registry

  let out_path = getTimelapsePackPath(layer.id)
  let is_cat = layer.legend?.type === 'categorical' || layer.encoding === 'uint32'
  let mode = is_cat ? DVTP_MODE_UINT8_STRIPES : DVTP_MODE_F32_BASE_I16_DELTA
  let years: number[] = [...(layer.available_years || (layer as any).years || [])].sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  let entries: Array<{ filePath: string; mtimeMs: number; size: number; year: number }> = []
  let max_src_mtime_ms = 0

  for (let i = 0; i < years.length; i++) {
    let yr = years[i]
    let fp = registry.file_cache.get(`${layer.id}:${yr}`)
    if (fp && fs.existsSync(fp)) {
      let fst = fs.statSync(fp)
      if (fst.mtimeMs > max_src_mtime_ms)
        max_src_mtime_ms = fst.mtimeMs
      entries.push({ filePath: fp, mtimeMs: fst.mtimeMs, size: fst.size, year: yr })
    }
  }

  if (entries.length === 0) {
    console.warn(`[CompileTimelapsePacks] No source PNGs found for ${layer.id}`)
    return
  }

  if (!force && fs.existsSync(out_path)) {
    let st = fs.statSync(out_path)
    let recorded_src_mtime = st.mtimeMs
    let existing_frame_count = -1
    let valid_hdr = false
    if (st.size >= DVTP_HEADER_BYTES) {
      let fd = fs.openSync(out_path, 'r')
      try {
        let existing_hdr = Buffer.allocUnsafe(DVTP_HEADER_BYTES)
        if (fs.readSync(fd, existing_hdr, 0, DVTP_HEADER_BYTES, 0) === DVTP_HEADER_BYTES) {
          if (existing_hdr.readUInt32LE(0) === DVTP_MAGIC && existing_hdr.readUInt32LE(4) === DVTP_VERSION) {
            valid_hdr = true
            existing_frame_count = existing_hdr.readUInt32LE(24)
            let hdr_src_mtime = existing_hdr.readDoubleLE(56)
            if (Number.isFinite(hdr_src_mtime) && hdr_src_mtime > 0)
              recorded_src_mtime = hdr_src_mtime
          }
        }
      } finally {
        fs.closeSync(fd)
      }
    }

    if (valid_hdr && existing_frame_count === entries.length) {
      let sidecar = loadTimelapseSidecarManifest(out_path)
      let sidecar_matches_pack = Boolean(
        sidecar &&
        sidecar.layer_id === layer.id &&
        sidecar.frame_count === entries.length &&
        sidecar.pack_size === st.size &&
        Math.abs(sidecar.pack_mtime_ms - st.mtimeMs) <= 2.0
      )

      if (sidecar_matches_pack && sidecar) {
        let genuine_changes = 0
        let touched_only_count = 0
        for (let i = 0; i < entries.length; i++) {
          let e = entries[i]
          let rec = sidecar.sources[String(e.year)]
          if (!rec) {
            genuine_changes++
            break
          }
          let chk = verifyGenuineFileChangeSync(e.filePath, rec)
          if (chk.changed) {
            genuine_changes++
            break
          }
          if (chk.touched_only) {
            sidecar.sources[String(e.year)] = {
              mtime_ms: chk.mtime_ms,
              sha1: rec.sha1,
              size: chk.size,
            }
            touched_only_count++
          }
        }
        if (genuine_changes === 0) {
          if (touched_only_count > 0) {
            sidecar.max_source_mtime_ms = Math.max(sidecar.max_source_mtime_ms, max_src_mtime_ms)
            saveTimelapseSidecarManifest(out_path, sidecar)
            console.log(
              `[CompileTimelapsePacks] Skipping ${layer.id}: absorbed ${touched_only_count} timestamp-only touch(es) with identical SHA-1.`
            )
          } else {
            console.log(
              `[CompileTimelapsePacks] Skipping ${layer.id} (fresh: ${(st.size/1048576).toFixed(2)} MB, ` +
              `src=${new Date(recorded_src_mtime).toISOString()}). Pass --force to rebuild.`
            )
          }
          return
        }
        console.log(
          `[CompileTimelapsePacks] Rebuilding ${layer.id}: detected genuine upstream byte change(s) ` +
          `(diskSrc=${new Date(max_src_mtime_ms).toISOString()})...`
        )
      } else if (recorded_src_mtime >= max_src_mtime_ms - 1.0) {
        //Pack is already fresh by mtime but lacks a SHA-1 sidecar manifest: seed sidecar cleanly without rebuilding pack
        let seeded_sources: Record<string, RasterFileFingerprint> = {}
        for (let i = 0; i < entries.length; i++) {
          let e = entries[i]
          seeded_sources[String(e.year)] = {
            mtime_ms: e.mtimeMs,
            sha1: computeFileSha1Sync(e.filePath) || undefined,
            size: e.size,
          }
        }
        let seeded_manifest: DvtpSidecarManifest = {
          frame_count: entries.length,
          layer_id: layer.id,
          max_source_mtime_ms: max_src_mtime_ms,
          pack_mtime_ms: st.mtimeMs,
          pack_size: st.size,
          sources: seeded_sources,
          version: 1,
        }
        saveTimelapseSidecarManifest(out_path, seeded_manifest)
        console.log(
          `[CompileTimelapsePacks] Skipping ${layer.id} (fresh: ${(st.size/1048576).toFixed(2)} MB; seeded SHA-1 sidecar manifest).`
        )
        return
      } else {
        console.log(
          `[CompileTimelapsePacks] Rebuilding stale pack ${layer.id} ` +
          `(packSrc=${new Date(recorded_src_mtime).toISOString()} < diskSrc=${new Date(max_src_mtime_ms).toISOString()}, ` +
          `frames=${existing_frame_count}/${entries.length})...`
        )
      }
    } else {
      console.log(
        `[CompileTimelapsePacks] Rebuilding stale pack ${layer.id} ` +
        `(packSrc=${new Date(recorded_src_mtime).toISOString()} < diskSrc=${new Date(max_src_mtime_ms).toISOString()}, ` +
        `frames=${existing_frame_count}/${entries.length})...`
      )
    }
  }

  let t0 = performance.now()
  let base_year = 0
  let base_blob = Buffer.alloc(0)
  let base_min = 0
  let base_max = 38
  let base_shared_buf: SharedArrayBuffer | null = null
  let base_sha1 = ''
  let width = 4320
  let height = 2160

  if (mode === DVTP_MODE_F32_BASE_I16_DELTA) {
    let base_entry = entries.find((arg0_e) => arg0_e.year === 1950) || entries[entries.length - 1]
    base_year = base_entry.year
    console.log(`[CompileTimelapsePacks] ${layer.id}: decoding static base year ${base_year}...`)
    let dec_base = decodeBaseFloat32Png(base_entry.filePath)
    width = dec_base.w
    height = dec_base.h
    base_min = dec_base.min
    base_max = dec_base.max
    base_sha1 = dec_base.sha1
    base_shared_buf = new SharedArrayBuffer(dec_base.f32.byteLength)
    new Float32Array(base_shared_buf).set(dec_base.f32)
    base_blob = encodeBaseFloat32Stripes(dec_base.f32, width, height, STRIPE_COUNT)
    console.log(
      `[CompileTimelapsePacks] ${layer.id}: base ${base_year} encoded (${(base_blob.length/1048576).toFixed(2)} MB). Compiling ${entries.length} frames...`
    )
  } else {
    console.log(`[CompileTimelapsePacks] ${layer.id}: compiling ${entries.length} Uint8 frames...`)
  }

  //Dispatch all frames across parallel Node worker_threads
  let num_workers = Math.max(2, Math.min(8, os.cpus().length - 2))
  let results = new Map<number, CompiledFrameBlob>()
  let cursor = 0
  let done = 0
  let id_count = 0

  let workers: Promise<void>[] = []
  for (let w_idx = 0; w_idx < num_workers; w_idx++) {
    workers.push(new Promise<void>((arg0_resolve, arg1_reject) => {
      let worker = new Worker(WORKER_CODE, {
        eval: true,
        workerData: { baseSha1: base_sha1, baseSharedBuf: base_shared_buf },
      })

      let sendNext = () => {
        if (cursor >= entries.length) {
          void worker.terminate().then(() => arg0_resolve())
          return
        }
        let item = entries[cursor++]
        worker.postMessage({
          baseMax: base_max,
          baseMin: base_min,
          filePath: item.filePath,
          mode,
          stripeCount: STRIPE_COUNT,
          year: item.year,
        })
      }

      worker.on('message', (arg0_msg: any) => {
        if (!arg0_msg.ok) {
          void worker.terminate()
          arg1_reject(new Error(`Frame ${arg0_msg.year} failed: ${arg0_msg.error}`))
          return
        }
        let blob_buf = Buffer.from(arg0_msg.blob.buffer, arg0_msg.blob.byteOffset, arg0_msg.blob.byteLength)
        results.set(arg0_msg.year, {
          blob: blob_buf,
          flags: arg0_msg.flags,
          max: arg0_msg.max,
          mean: arg0_msg.mean,
          min: arg0_msg.min,
          sha1: String(arg0_msg.sha1 || ''),
          std_dev: arg0_msg.std_dev,
          year: arg0_msg.year,
        })
        if (arg0_msg.flags === DVTP_FLAG_IDENTITY_BASE)
          id_count++
        done++
        if (done % 40 === 0 || done === entries.length) {
          console.log(
            `  [${layer.id}] ${done}/${entries.length} frames (${id_count} identity, ${((performance.now() - t0)/1000).toFixed(1)}s)`
          )
        }
        sendNext()
      })

      worker.on('error', (arg0_err) => {
        void worker.terminate()
        arg1_reject(arg0_err)
      })

      sendNext()
    }))
  }

  await Promise.all(workers)

  //Assemble contiguous DVTP1 binary file atomically via .tmp -> rename
  let ordered_frames: CompiledFrameBlob[] = []
  for (let i = 0; i < entries.length; i++) {
    let r = results.get(entries[i].year)
    if (r)
      ordered_frames.push(r)
  }

  let frame_count = ordered_frames.length
  let toc_bytes = frame_count*DVTP_FRAME_REC_BYTES
  let hdr = Buffer.alloc(DVTP_HEADER_BYTES)
  hdr.writeUInt32LE(DVTP_MAGIC, 0)
  hdr.writeUInt32LE(DVTP_VERSION, 4)
  hdr.writeUInt32LE(mode, 8)
  hdr.writeUInt32LE(width, 12)
  hdr.writeUInt32LE(height, 16)
  hdr.writeUInt32LE(STRIPE_COUNT, 20)
  hdr.writeUInt32LE(frame_count, 24)
  hdr.writeInt32LE(base_year, 28)
  hdr.writeUInt32LE(0, 32) // base_offset relative to payload_start
  hdr.writeUInt32LE(base_blob.length, 36)
  hdr.writeDoubleLE(base_min, 40)
  hdr.writeDoubleLE(base_max, 48)
  hdr.writeDoubleLE(max_src_mtime_ms, 56)

  let toc = Buffer.alloc(toc_bytes)
  let payload_cursor = base_blob.length
  let delta_bytes_total = 0

  for (let i = 0; i < frame_count; i++) {
    let f = ordered_frames[i]
    let o = i*DVTP_FRAME_REC_BYTES
    let f_off = f.blob.length > 0 ? payload_cursor : 0
    toc.writeInt32LE(f.year, o)
    toc.writeUInt32LE(f.flags, o + 4)
    toc.writeUInt32LE(f_off, o + 8)
    toc.writeUInt32LE(f.blob.length, o + 12)
    toc.writeFloatLE(f.min, o + 16)
    toc.writeFloatLE(f.max, o + 20)
    toc.writeFloatLE(f.mean, o + 24)
    toc.writeFloatLE(f.std_dev, o + 28)
    payload_cursor += f.blob.length
    delta_bytes_total += f.blob.length
  }

  let out_dir = path.dirname(out_path)
  if (!fs.existsSync(out_dir))
    fs.mkdirSync(out_dir, { recursive: true })

  let tmp_path = `${out_path}.${process.pid}.tmp`
  let fh = await fs.promises.open(tmp_path, 'w')
  try {
    await fh.write(hdr, 0, hdr.length)
    await fh.write(toc, 0, toc.length)
    if (base_blob.length > 0)
      await fh.write(base_blob, 0, base_blob.length)
    for (let i = 0; i < frame_count; i++) {
      let b = ordered_frames[i].blob
      if (b.length > 0)
        await fh.write(b, 0, b.length)
    }
    await fh.sync()
  } finally {
    await fh.close()
  }

  try {
    await fs.promises.rename(tmp_path, out_path)
  } catch {
    await fs.promises.copyFile(tmp_path, out_path)
    await fs.promises.unlink(tmp_path).catch(() => {})
  }

  let final_st = fs.statSync(out_path)
  let source_fingerprints: Record<string, RasterFileFingerprint> = {}
  for (let i = 0; i < entries.length; i++) {
    let e = entries[i]
    let r = results.get(e.year)
    source_fingerprints[String(e.year)] = {
      mtime_ms: e.mtimeMs,
      sha1: (r && r.sha1) ? r.sha1 : undefined,
      size: e.size,
    }
  }
  saveTimelapseSidecarManifest(out_path, {
    frame_count,
    layer_id: layer.id,
    max_source_mtime_ms: max_src_mtime_ms,
    pack_mtime_ms: final_st.mtimeMs,
    pack_size: final_st.size,
    sources: source_fingerprints,
    version: 1,
  })

  let total_mb = ((DVTP_HEADER_BYTES + toc_bytes + payload_cursor)/1048576).toFixed(2)
  let avg_kb = ((delta_bytes_total/Math.max(1, frame_count - id_count))/1024).toFixed(0)
  let elapsed_s = ((performance.now() - t0)/1000).toFixed(1)
  console.log(
    `[CompileTimelapsePacks] Wrote ${path.basename(out_path)} | ${frame_count} frames (${id_count} identity) | ` +
    `avgFrame=${avg_kb} KB | total=${total_mb} MB in ${elapsed_s}s.`
  )
}


async function main (): Promise<void> {
  let argv = process.argv.slice(2)
  let force = argv.includes('--force')
  let layer_arg = argv.find((arg0_a) => arg0_a.startsWith('--layers='))
  let target_ids = layer_arg
    ? layer_arg.slice('--layers='.length).split(',').map((arg0_s) => arg0_s.trim()).filter(Boolean)
    : ['holdridge_lifezones', 'elevation']

  let registry = loadAndParseLayers(path.resolve('./common'))
  for (let i = 0; i < target_ids.length; i++) {
    let lid = target_ids[i]
    let layer = registry.layers[lid]
    if (!layer) {
      console.warn(`[CompileTimelapsePacks] Layer '${lid}' not found in registry.`)
      continue
    }
    await compileLayerTimelapsePackAsync(registry, layer, force)
  }
}

void main().catch((arg0_err) => {
  console.error('[CompileTimelapsePacks] Fatal error:', arg0_err)
  process.exit(1)
})
