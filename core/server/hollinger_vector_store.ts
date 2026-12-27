import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import {
  DEFAULT_HOLLINGER_VECTOR_SCALING_CONFIG,
  getOptimisationConfig,
} from '../../common/optimisation/optimisation.ts'
import {
  DVHT_HEADER_BYTES,
  DVHT_MAGIC,
  DVHV_HEADER_BYTES,
  DVHV_MAGIC,
  DVHV_PHASE_LAND,
  DVHV_TILE_HEADER_BYTES,
  DVHV_VERSION,
} from '../framework/hollinger/dvhv_format.ts'
import { FilepathDefines } from './filepath_defines.ts'

let DHX_INDEX_MAGIC = 0x31584844 // 'DHX1'
let DHX_INDEX_VERSION = 1

export interface HollingerLodIndex {
  blob_lengths: Uint32Array
  blob_offsets: Float64Array
  blob_phases: Uint8Array
  blob_tx: Uint16Array
  blob_ty: Uint16Array
  cols: number
  fd: number | null
  lod_idx: number
  num_unique: number
  num_years: number
  ram_tiles_buf: Buffer | null
  rows: number
  tile_deg: number
  tiles_path: string
  year_blob_ids: Uint32Array
  year_ref_starts: Uint32Array
  years: Int32Array
}

export interface HollingerArchiveState {
  archive_dir: string
  lods: Array<HollingerLodIndex | null>
  manifest_mtime: number
  years: number[]
}

export interface HollingerBinaryResponse {
  end_year?: number
  frame_count?: number
  gz: Buffer
  lod_idx: number
  raw: Buffer
  snap_year: number
  start_year?: number
}

interface TileCacheEntry {
  buf: Buffer
  bytes: number
}

let archive_state: HollingerArchiveState | null = null
let last_manifest_probe_ms = 0
let response_cache = new Map<string, { bytes: number; res: HollingerBinaryResponse }>()
let response_cache_bytes = 0
let tile_cache = new Map<string, TileCacheEntry>()
let tile_cache_bytes = 0


/**
 * Releases all open file descriptors and RAM caches for the Hollinger vector archive.
 *
 * @returns {void}
 */
export function clearHollingerVectorStore (): void {
  //Function body
  if (archive_state) {
    for (let i = 0; i < archive_state.lods.length; i++) {
      let lod = archive_state.lods[i]
      if (lod && lod.fd !== null) {
        try {
          fs.closeSync(lod.fd)
        } catch {}
        lod.fd = null
      }
    }
    archive_state = null
  }
  response_cache.clear()
  response_cache_bytes = 0
  tile_cache.clear()
  tile_cache_bytes = 0
  last_manifest_probe_ms = 0
}


/**
 * Finds the index of the keyframe year in a sorted `Int32Array` or `number[]` using either
 * nearest-keyframe snapping (`'nearest'`) or floor-keyframe snapping (`'floor'`, largest `<= target`).
 *
 * @param {Int32Array | number[]} arg0_years
 * @param {number} arg1_target
 * @param {'nearest' | 'floor'} [arg2_snap_mode='nearest']
 *
 * @returns {number}
 */
export function findNearestYearIndex (
  arg0_years: Int32Array | number[],
  arg1_target: number,
  arg2_snap_mode: 'nearest' | 'floor' = 'nearest'
): number {
  //Convert from parameters
  let snap_mode = arg2_snap_mode || 'nearest'
  let target = arg1_target
  let years = arg0_years

  //Guard clauses
  if (!years || years.length === 0)
    return -1

  //Declare local instance variables
  let hi = years.length - 1
  let lo = 0

  //Function body
  if (target <= years[0])
    return 0
  if (target >= years[hi])
    return hi

  for (; lo <= hi;) {
    let mid = (lo + hi) >>> 1
    let y = years[mid]
    if (y === target)
      return mid
    if (y < target)
      lo = mid + 1
    else
      hi = mid - 1
  }

  if (snap_mode === 'floor')
    return hi

  let d_lo = Math.abs(years[lo] - target)
  let d_hi = Math.abs(years[hi] - target)

  //Return statement
  return d_hi <= d_lo ? hi : lo
}


/**
 * Resolves the Hollinger binary vector cache directory (`data/hollinger/land_surface_v1`).
 *
 * @returns {string}
 */
function resolveHollingerArchiveDir (): string {
  //Declare local instance variables
  let defines = FilepathDefines.get()

  //Return statement
  return path.resolve(
    FilepathDefines.getProjectRoot(),
    defines.root_folders.l_hollinger_cache || './data/hollinger',
    'land_surface_v1'
  )
}


/**
 * Parses a single `lod<k>_index.bin` file into zero-copy TypedArray views.
 *
 * @param {string} arg0_index_path
 * @param {string} arg1_tiles_path
 * @param {number} arg2_lod_idx
 * @param {boolean} arg3_preload_ram
 *
 * @returns {HollingerLodIndex | null}
 */
function loadLodIndex (
  arg0_index_path: string,
  arg1_tiles_path: string,
  arg2_lod_idx: number,
  arg3_preload_ram: boolean
): HollingerLodIndex | null {
  //Convert from parameters
  let index_path = arg0_index_path
  let lod_idx = arg2_lod_idx
  let preload_ram = arg3_preload_ram
  let tiles_path = arg1_tiles_path

  //Guard clauses
  if (!fs.existsSync(index_path) || !fs.existsSync(tiles_path))
    return null

  //Declare local instance variables
  let buf = fs.readFileSync(index_path)

  if (buf.byteLength < 24)
    return null
  let magic = buf.readUInt32LE(0)
  let version = buf.readUInt32LE(4)
  if (magic !== DHX_INDEX_MAGIC || version !== DHX_INDEX_VERSION)
    return null

  let num_years = buf.readUInt32LE(8)
  let num_unique = buf.readUInt32LE(12)
  let total_refs = buf.readUInt32LE(16)
  let tile_deg = buf.readUInt32LE(20)

  let off_years = 24
  let off_offsets = (off_years + num_years*4 + 7) & ~7
  let off_lengths = off_offsets + num_unique*8
  let off_phases = off_lengths + num_unique*4
  let off_tx = off_phases + ((num_unique + 3) & ~3)
  let off_ty = off_tx + ((num_unique*2 + 3) & ~3)
  let off_ref_starts = off_ty + ((num_unique*2 + 3) & ~3)
  let off_ref_ids = off_ref_starts + (num_years + 1)*4

  //Ensure aligned standalone ArrayBuffer for Float64Array views
  let ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  let years = new Int32Array(ab, off_years, num_years)
  let blob_offsets = new Float64Array(ab, off_offsets, num_unique)
  let blob_lengths = new Uint32Array(ab, off_lengths, num_unique)
  let blob_phases = new Uint8Array(ab, off_phases, num_unique)
  let blob_tx = new Uint16Array(ab, off_tx, num_unique)
  let blob_ty = new Uint16Array(ab, off_ty, num_unique)
  let year_ref_starts = new Uint32Array(ab, off_ref_starts, num_years + 1)
  let year_blob_ids = new Uint32Array(ab, off_ref_ids, total_refs)

  let fd: number | null = null
  let ram_tiles_buf: Buffer | null = null
  if (preload_ram) {
    ram_tiles_buf = fs.readFileSync(tiles_path)
  }

  //Return statement
  return {
    blob_lengths,
    blob_offsets,
    blob_phases,
    blob_tx,
    blob_ty,
    cols: Math.round(360/tile_deg),
    fd,
    lod_idx,
    num_unique,
    num_years,
    ram_tiles_buf,
    rows: Math.round(180/tile_deg),
    tile_deg,
    tiles_path,
    year_blob_ids,
    year_ref_starts,
    years,
  }
}


/**
 * Ensures the compiled Hollinger DVHV archive is loaded and checks manifest freshness periodically.
 *
 * @returns {HollingerArchiveState | null}
 */
export function ensureHollingerArchiveLoaded (): HollingerArchiveState | null {
  //Declare local instance variables
  let now = Date.now()
  let opt_cfg = {
    ...DEFAULT_HOLLINGER_VECTOR_SCALING_CONFIG,
    ...(getOptimisationConfig().config.hollinger_vector_scaling || {}),
  }

  //Guard clauses
  if (!opt_cfg.enable_binary_wire)
    return null

  if (archive_state && (now - last_manifest_probe_ms) < 10000)
    return archive_state

  let archive_dir = resolveHollingerArchiveDir()
  let manifest_path = path.join(archive_dir, 'manifest.json')
  last_manifest_probe_ms = now

  if (!fs.existsSync(manifest_path))
    return null

  //Function body
  try {
    let st = fs.statSync(manifest_path)
    if (archive_state && archive_state.manifest_mtime === st.mtimeMs)
      return archive_state

    clearHollingerVectorStore()
    let manifest = JSON.parse(fs.readFileSync(manifest_path, 'utf8'))
    let years = Array.isArray(manifest.years)
      ? manifest.years.map((arg0_y: any) => Number(arg0_y)).filter((arg0_y: number) => Number.isFinite(arg0_y))
      : []
    if (years.length === 0)
      return null

    let manifest_lods = Array.isArray(manifest.lods) ? manifest.lods : []
    let lods: Array<HollingerLodIndex | null> = [0, 1, 2, 3].map((arg0_l) => {
      let lod_meta = manifest_lods[arg0_l] || null
      let idx_name = typeof lod_meta?.index_file === 'string' && lod_meta.index_file.length > 0
        ? lod_meta.index_file
        : `lod${arg0_l}_index.bin`
      let tiles_name = typeof lod_meta?.tiles_file === 'string' && lod_meta.tiles_file.length > 0
        ? lod_meta.tiles_file
        : `lod${arg0_l}_tiles.bin`
      return loadLodIndex(
        path.join(archive_dir, idx_name),
        path.join(archive_dir, tiles_name),
        arg0_l,
        arg0_l === 0 && Boolean(opt_cfg.prewarm_lod0_on_boot)
      )
    })

    if (!lods[0])
      return null

    archive_state = {
      archive_dir,
      lods,
      manifest_mtime: st.mtimeMs,
      years,
    }
    return archive_state
  } catch (arg0_err) {
    console.warn('[HollingerVectorStore] Failed to load DVHV archive:', arg0_err)
    return null
  }
}


/**
 * Prewarms the Hollinger LOD0 archive into RAM asynchronously on server startup.
 *
 * @returns {Promise<void>}
 */
export async function prewarmHollingerVectorAsync (): Promise<void> {
  //Function body
  try {
    let st = ensureHollingerArchiveLoaded()
    if (st && st.lods[0]) {
      //Warm default 1950 LOD0 binary packet so the very first client load hits RAM in < 1 ms
      getHollingerFrameBinaryPacket(1950, 0, null)
    }
  } catch {}
}


/**
 * Reads a batch of unique tile blobs for a LOD, serving from RAM or coalesced sequential disk reads + LRU cache.
 *
 * @param {HollingerLodIndex} arg0_lod
 * @param {number[]} arg1_blob_ids
 *
 * @returns {Buffer[]}
 */
function readTileBlobsBatch (arg0_lod: HollingerLodIndex, arg1_blob_ids: number[]): Buffer[] {
  //Convert from parameters
  let blob_ids = arg1_blob_ids
  let lod = arg0_lod

  //Declare local instance variables
  let out: Buffer[] = new Array(blob_ids.length)

  //Fast path: entire LOD0 file is resident in RAM -> zero-copy subarray views!
  if (lod.ram_tiles_buf) {
    let ram = lod.ram_tiles_buf
    for (let i = 0; i < blob_ids.length; i++) {
      let bid = blob_ids[i]
      let off = lod.blob_offsets[bid]
      let len = lod.blob_lengths[bid]
      out[i] = ram.subarray(off, off + len)
    }
    return out
  }

  let opt_cfg = {
    ...DEFAULT_HOLLINGER_VECTOR_SCALING_CONFIG,
    ...(getOptimisationConfig().config.hollinger_vector_scaling || {}),
  }
  let max_cache_bytes = Math.max(16, opt_cfg.max_tile_cache_mb || 256)*1048576
  let missing: Array<{ bid: number; len: number; off: number; slot: number }> = []

  for (let i = 0; i < blob_ids.length; i++) {
    let bid = blob_ids[i]
    let ck = `${lod.lod_idx}:${bid}`
    let hit = tile_cache.get(ck)
    if (hit) {
      tile_cache.delete(ck)
      tile_cache.set(ck, hit)
      out[i] = hit.buf
    } else {
      missing.push({
        bid,
        len: lod.blob_lengths[bid],
        off: lod.blob_offsets[bid],
        slot: i,
      })
    }
  }

  if (missing.length === 0)
    return out

  //Sort missing blobs by ascending file offset and coalesce nearby reads (256 KB gap bridge, 4 MB max span)
  missing.sort((arg0_a, arg1_b) => arg0_a.off - arg1_b.off)
  let gap_bridge = 262144
  let max_span = 4194304
  let i = 0
  //Open-read-close per batch so Windows never holds a persistent file lock blocking archive recompilation
  let batch_fd = fs.openSync(lod.tiles_path, 'r')
  try {
    for (; i < missing.length;) {
      let run_start = missing[i].off
      let run_end = run_start + missing[i].len
      let j = i + 1
      for (; j < missing.length;) {
        let next_off = missing[j].off
        let next_end = next_off + missing[j].len
        if ((next_off - run_end) <= gap_bridge && (next_end - run_start) <= max_span) {
          if (next_end > run_end)
            run_end = next_end
          j++
        } else {
          break
        }
      }

      let span_len = run_end - run_start
      let run_buf = Buffer.allocUnsafe(span_len)
      fs.readSync(batch_fd, run_buf, 0, span_len, run_start)

      for (let k = i; k < j; k++) {
        let m = missing[k]
        let rel = m.off - run_start
        let copy_buf = Buffer.allocUnsafe(m.len)
        run_buf.copy(copy_buf, 0, rel, rel + m.len)
        out[m.slot] = copy_buf

        let ck = `${lod.lod_idx}:${m.bid}`
        for (; tile_cache.size > 0 && (tile_cache_bytes + m.len) > max_cache_bytes;) {
          let oldest = tile_cache.keys().next().value
          if (oldest === undefined)
            break
          let ev = tile_cache.get(oldest)!
          tile_cache_bytes = Math.max(0, tile_cache_bytes - ev.bytes)
          tile_cache.delete(oldest)
        }
        tile_cache.set(ck, { buf: copy_buf, bytes: m.len })
        tile_cache_bytes += m.len
      }

      i = j
    }
  } finally {
    fs.closeSync(batch_fd)
  }

  //Return statement
  return out
}


/**
 * Tests whether tile cell `(arg0_tx, arg1_ty)` overlaps a normalized geographic bbox `[west, south, east, north]`.
 *
 * @param {number} arg0_tx
 * @param {number} arg1_ty
 * @param {number} arg2_tile_deg
 * @param {[number, number, number, number]} arg3_bbox
 *
 * @returns {boolean}
 */
function tileOverlapsBBox (
  arg0_tx: number,
  arg1_ty: number,
  arg2_tile_deg: number,
  arg3_bbox: [number, number, number, number]
): boolean {
  //Convert from parameters
  let bbox = arg3_bbox
  let tile_deg = arg2_tile_deg
  let tx = arg0_tx
  let ty = arg1_ty

  //Declare local instance variables
  let east = bbox[2]
  let north = bbox[3]
  let south = bbox[1]
  let t_max_x = (tx + 1)*tile_deg - 180
  let t_max_y = (ty + 1)*tile_deg - 90
  let t_min_x = tx*tile_deg - 180
  let t_min_y = ty*tile_deg - 90
  let west = bbox[0]

  //Guard clauses
  if (north > south) {
    if (t_max_y <= south || t_min_y >= north)
      return false
  } else if (t_max_y < south || t_min_y > north) {
    return false
  }

  //Function body
  if (west < east) {
    return t_max_x > west && t_min_x < east
  }
  if (west === east) {
    return t_max_x >= west && t_min_x <= east
  }

  //Antimeridian-spanning bbox `[west..180]` U `[-180..east]`
  //Return statement
  return t_max_x > west || t_min_x < east
}


/**
 * Inserts a serialized binary response into the bounded HTTP response LRU cache.
 *
 * @param {string} arg0_key
 * @param {HollingerBinaryResponse} arg1_res
 *
 * @returns {void}
 */
function putResponseCache (arg0_key: string, arg1_res: HollingerBinaryResponse): void {
  //Convert from parameters
  let key = arg0_key
  let res = arg1_res

  //Declare local instance variables
  let bytes = res.raw.byteLength + res.gz.byteLength
  let opt_cfg = {
    ...DEFAULT_HOLLINGER_VECTOR_SCALING_CONFIG,
    ...(getOptimisationConfig().config.hollinger_vector_scaling || {}),
  }
  let max_bytes = Math.max(16, opt_cfg.max_response_cache_mb || 128)*1048576

  //Guard clauses
  if (bytes > max_bytes*0.5)
    return

  //Function body
  let prev = response_cache.get(key)
  if (prev) {
    response_cache_bytes = Math.max(0, response_cache_bytes - prev.bytes)
    response_cache.delete(key)
  }
  for (; response_cache.size > 0 && (response_cache_bytes + bytes) > max_bytes;) {
    let oldest = response_cache.keys().next().value
    if (oldest === undefined)
      break
    let ev = response_cache.get(oldest)!
    response_cache_bytes = Math.max(0, response_cache_bytes - ev.bytes)
    response_cache.delete(oldest)
  }
  response_cache.set(key, { bytes, res })
  response_cache_bytes += bytes
}


/**
 * Builds or retrieves a cached single-frame `DVHV1` binary mesh packet for `(year, lod, bbox?, snap_mode?)`
 * using zero-decode tile delta-stream concatenation.
 *
 * @param {number} arg0_requested_year
 * @param {number} arg1_lod_idx
 * @param {[number, number, number, number] | null} arg2_bbox
 * @param {'nearest' | 'floor'} [arg3_snap_mode='nearest']
 *
 * @returns {HollingerBinaryResponse | null}
 */
export function getHollingerFrameBinaryPacket (
  arg0_requested_year: number,
  arg1_lod_idx: number,
  arg2_bbox: [number, number, number, number] | null,
  arg3_snap_mode: 'nearest' | 'floor' = 'nearest'
): HollingerBinaryResponse | null {
  //Convert from parameters
  let bbox = arg2_bbox
  let requested_lod = Math.max(0, Math.min(3, Math.floor(arg1_lod_idx || 0)))
  let requested_year = arg0_requested_year
  let snap_mode = arg3_snap_mode || 'nearest'

  //Declare local instance variables
  let st = ensureHollingerArchiveLoaded()

  //Guard clauses
  if (!st)
    return null

  let lod = st.lods[requested_lod] || st.lods[0]
  if (!lod)
    return null

  let y_idx = findNearestYearIndex(lod.years, requested_year, snap_mode)
  if (y_idx < 0)
    return null
  let snap_year = lod.years[y_idx]

  //Snap bbox onto tile indices for ultra-high response cache hit rate across small pans
  let is_full_world = !bbox || ((bbox[2] - bbox[0]) >= 355 && (bbox[3] - bbox[1]) >= 175)
  let bbox_key = is_full_world
    ? 'world'
    : `${Math.floor((bbox![0] + 180)/lod.tile_deg)},${Math.floor((bbox![1] + 90)/lod.tile_deg)},${Math.floor((bbox![2] + 180)/lod.tile_deg)},${Math.floor((bbox![3] + 90)/lod.tile_deg)}`
  let cache_key = `f:${snap_year}:l${lod.lod_idx}:${bbox_key}`
  let cached = response_cache.get(cache_key)
  if (cached) {
    response_cache.delete(cache_key)
    response_cache.set(cache_key, cached)
    return cached.res
  }

  //Function body
  let r0 = lod.year_ref_starts[y_idx]
  let r1 = lod.year_ref_starts[y_idx + 1]
  let land_bids: number[] = []
  let glacier_bids: number[] = []

  for (let i = r0; i < r1; i++) {
    let bid = lod.year_blob_ids[i]
    if (!is_full_world && !tileOverlapsBBox(lod.blob_tx[bid], lod.blob_ty[bid], lod.tile_deg, bbox!))
      continue
    if (lod.blob_phases[bid] === DVHV_PHASE_LAND)
      land_bids.push(bid)
    else
      glacier_bids.push(bid)
  }

  let ordered_bids = land_bids.concat(glacier_bids)
  let land_count = land_bids.length
  let blobs = readTileBlobsBatch(lod, ordered_bids)

  //Pass 1: measure exact concatenated section lengths from 24-byte tile headers
  let fill_delta_cnt = 0
  let fill_idx_cnt = 0
  let fill_land_vc = 0
  let fill_vc = 0
  let stroke_delta_cnt = 0
  let stroke_idx_cnt = 0
  let stroke_land_vc = 0
  let stroke_vc = 0

  for (let i = 0; i < blobs.length; i++) {
    let b = blobs[i]
    let f_vc = b.readUInt32LE(0)
    let f_ic = b.readUInt32LE(4)
    let f_dc = b.readUInt32LE(8)
    let s_vc = b.readUInt32LE(12)
    let s_ic = b.readUInt32LE(16)
    let s_dc = b.readUInt32LE(20)
    fill_vc += f_vc
    fill_idx_cnt += f_ic
    fill_delta_cnt += f_dc
    stroke_vc += s_vc
    stroke_idx_cnt += s_ic
    stroke_delta_cnt += s_dc
    if (i < land_count) {
      fill_land_vc += f_vc
      stroke_land_vc += s_vc
    }
  }

  let fill_delta_bytes = (fill_delta_cnt*2 + 3) & ~3
  let fill_idx_bytes = fill_idx_cnt*4
  let stroke_delta_bytes = (stroke_delta_cnt*2 + 3) & ~3
  let stroke_idx_bytes = stroke_idx_cnt*4
  let total_bytes = DVHV_HEADER_BYTES + fill_delta_bytes + fill_idx_bytes + stroke_delta_bytes + stroke_idx_bytes

  let out = Buffer.alloc(total_bytes)
  out.writeUInt32LE(DVHV_MAGIC, 0)
  out.writeUInt32LE(DVHV_VERSION, 4)
  out.writeInt32LE(snap_year, 8)
  out.writeUInt32LE(lod.lod_idx, 12)
  out.writeUInt32LE(fill_vc, 16)
  out.writeUInt32LE(fill_land_vc, 20)
  out.writeUInt32LE(fill_idx_cnt, 24)
  out.writeUInt32LE(fill_delta_cnt, 28)
  out.writeUInt32LE(stroke_vc, 32)
  out.writeUInt32LE(stroke_land_vc, 36)
  out.writeUInt32LE(stroke_idx_cnt, 40)
  out.writeUInt32LE(stroke_delta_cnt, 44)

  let off_f_delta = DVHV_HEADER_BYTES
  let off_f_idx = off_f_delta + fill_delta_bytes
  let off_s_delta = off_f_idx + fill_idx_bytes
  let off_s_idx = off_s_delta + stroke_delta_bytes

  let dst_f_idx = new Uint32Array(out.buffer, out.byteOffset + off_f_idx, fill_idx_cnt)
  let dst_s_idx = new Uint32Array(out.buffer, out.byteOffset + off_s_idx, stroke_idx_cnt)

  let cur_f_delta_byte = off_f_delta
  let cur_f_idx = 0
  let cur_f_vert = 0
  let cur_s_delta_byte = off_s_delta
  let cur_s_idx = 0
  let cur_s_vert = 0

  //Pass 2: zero-decode copy of delta streams + fast vertex-offset shifting of indices
  for (let i = 0; i < blobs.length; i++) {
    let b = blobs[i]
    let f_vc = b.readUInt32LE(0)
    let f_ic = b.readUInt32LE(4)
    let f_dc = b.readUInt32LE(8)
    let s_vc = b.readUInt32LE(12)
    let s_ic = b.readUInt32LE(16)
    let s_dc = b.readUInt32LE(20)

    let b_off = DVHV_TILE_HEADER_BYTES
    let f_db_raw = f_dc*2
    let f_db_pad = (f_db_raw + 3) & ~3
    if (f_db_raw > 0) {
      b.copy(out, cur_f_delta_byte, b_off, b_off + f_db_raw)
      cur_f_delta_byte += f_db_raw
    }
    b_off += f_db_pad

    if (f_ic > 0) {
      for (let k = 0; k < f_ic; k++)
        dst_f_idx[cur_f_idx++] = b.readUInt32LE(b_off + k*4) + cur_f_vert
      b_off += f_ic*4
    }
    cur_f_vert += f_vc

    let s_db_raw = s_dc*2
    let s_db_pad = (s_db_raw + 3) & ~3
    if (s_db_raw > 0) {
      b.copy(out, cur_s_delta_byte, b_off, b_off + s_db_raw)
      cur_s_delta_byte += s_db_raw
    }
    b_off += s_db_pad

    if (s_ic > 0) {
      for (let k = 0; k < s_ic; k++)
        dst_s_idx[cur_s_idx++] = b.readUInt32LE(b_off + k*4) + cur_s_vert
    }
    cur_s_vert += s_vc
  }

  let gz = zlib.gzipSync(out, { level: 1 })
  let res: HollingerBinaryResponse = {
    gz,
    lod_idx: lod.lod_idx,
    raw: out,
    snap_year,
  }
  putResponseCache(cache_key, res)

  //Return statement
  return res
}


/**
 * Builds or retrieves a cached deduplicated multi-frame `DVHT1` timeline packet covering an aligned
 * window of consecutive keyframes (default 32 frames) for zero-upload GPU playback.
 *
 * @param {number} arg0_anchor_year
 * @param {number} arg1_lod_idx
 * @param {number} [arg2_window_size]
 * @param {[number, number, number, number] | null} [arg3_bbox=null]
 *
 * @returns {HollingerBinaryResponse | null}
 */
export function getHollingerTimelineBinaryPacket (
  arg0_anchor_year: number,
  arg1_lod_idx: number,
  arg2_window_size?: number,
  arg3_bbox: [number, number, number, number] | null = null,
  arg4_snap_mode: 'nearest' | 'floor' = 'nearest'
): HollingerBinaryResponse | null {
  //Convert from parameters
  let anchor_year = arg0_anchor_year
  let bbox = arg3_bbox
  let requested_lod = Math.max(0, Math.min(3, Math.floor(arg1_lod_idx || 0)))
  let snap_mode = arg4_snap_mode || 'nearest'

  //Declare local instance variables
  let opt_cfg = {
    ...DEFAULT_HOLLINGER_VECTOR_SCALING_CONFIG,
    ...(getOptimisationConfig().config.hollinger_vector_scaling || {}),
  }
  let st = ensureHollingerArchiveLoaded()
  let win_size = Math.max(4, Math.min(128, Math.floor(arg2_window_size || opt_cfg.timeline_window_frames || 32)))

  //Guard clauses
  if (!st)
    return null
  let lod = st.lods[requested_lod] || st.lods[0]
  if (!lod || lod.num_years === 0)
    return null

  let anchor_idx = findNearestYearIndex(lod.years, anchor_year, snap_mode)
  if (anchor_idx < 0)
    return null

  //Align window on deterministic era-aware chunk boundaries so 1950..2026 fits cleanly in one pool
  let modern_idx = findNearestYearIndex(lod.years, 1950)
  let start_idx: number
  let end_idx: number
  if (modern_idx >= 0 && anchor_idx >= modern_idx && lod.years[modern_idx] === 1950) {
    let rel = anchor_idx - modern_idx
    start_idx = modern_idx + Math.floor(rel/win_size)*win_size
    end_idx = Math.min(lod.num_years - 1, start_idx + win_size - 1)
  } else {
    start_idx = Math.floor(anchor_idx/win_size)*win_size
    let pre_limit = (modern_idx > 0 && lod.years[modern_idx] === 1950) ? (modern_idx - 1) : (lod.num_years - 1)
    end_idx = Math.min(pre_limit, start_idx + win_size - 1)
  }
  //Include 1 bridge frame across window boundaries so inter-keyframe years (e.g. 1941..1949) always have both prev and next keyframes inside one pool
  if (end_idx < lod.num_years - 1)
    end_idx = end_idx + 1
  let num_frames = end_idx - start_idx + 1
  let start_year = lod.years[start_idx]
  let end_year = lod.years[end_idx]

  let is_full_world = !bbox || ((bbox[2] - bbox[0]) >= 355 && (bbox[3] - bbox[1]) >= 175)
  let bbox_key = is_full_world
    ? 'world'
    : `${Math.floor((bbox![0] + 180)/lod.tile_deg)},${Math.floor((bbox![1] + 90)/lod.tile_deg)},${Math.floor((bbox![2] + 180)/lod.tile_deg)},${Math.floor((bbox![3] + 90)/lod.tile_deg)}`
  let cache_key = `tl:${start_idx}-${end_idx}:l${lod.lod_idx}:${bbox_key}`
  let cached = response_cache.get(cache_key)
  if (cached) {
    response_cache.delete(cache_key)
    response_cache.set(cache_key, cached)
    return cached.res
  }

  //Function body
  //Deduplicate tile blob IDs across all frames in [start_idx..end_idx]
  let bid_to_tid = new Map<number, number>()
  let frame_ref_starts = new Uint32Array(num_frames + 1)
  let frame_tile_refs_arr: number[] = []
  let frame_years = new Int32Array(num_frames)
  let unique_bids: number[] = []

  for (let fi = 0; fi < num_frames; fi++) {
    let yi = start_idx + fi
    frame_years[fi] = lod.years[yi]
    frame_ref_starts[fi] = frame_tile_refs_arr.length
    let r0 = lod.year_ref_starts[yi]
    let r1 = lod.year_ref_starts[yi + 1]
    for (let i = r0; i < r1; i++) {
      let bid = lod.year_blob_ids[i]
      if (!is_full_world && !tileOverlapsBBox(lod.blob_tx[bid], lod.blob_ty[bid], lod.tile_deg, bbox!))
        continue
      let tid = bid_to_tid.get(bid)
      if (tid === undefined) {
        tid = unique_bids.length
        bid_to_tid.set(bid, tid)
        unique_bids.push(bid)
      }
      frame_tile_refs_arr.push(tid)
    }
  }
  frame_ref_starts[num_frames] = frame_tile_refs_arr.length

  let blobs = readTileBlobsBatch(lod, unique_bids)
  let num_unique = unique_bids.length
  let tile_phase = new Uint8Array(num_unique)
  let tile_fill_vert_starts = new Uint32Array(num_unique + 1)
  let tile_fill_tri_starts = new Uint32Array(num_unique + 1)
  let tile_stroke_vert_starts = new Uint32Array(num_unique + 1)
  let tile_stroke_line_starts = new Uint32Array(num_unique + 1)

  let total_fill_delta = 0
  let total_fill_tris = 0
  let total_fill_verts = 0
  let total_stroke_delta = 0
  let total_stroke_lines = 0
  let total_stroke_verts = 0

  for (let i = 0; i < num_unique; i++) {
    let b = blobs[i]
    tile_phase[i] = lod.blob_phases[unique_bids[i]]
    tile_fill_vert_starts[i] = total_fill_verts
    tile_fill_tri_starts[i] = total_fill_tris
    tile_stroke_vert_starts[i] = total_stroke_verts
    tile_stroke_line_starts[i] = total_stroke_lines

    total_fill_verts += b.readUInt32LE(0)
    total_fill_tris += b.readUInt32LE(4)
    total_fill_delta += b.readUInt32LE(8)
    total_stroke_verts += b.readUInt32LE(12)
    total_stroke_lines += b.readUInt32LE(16)
    total_stroke_delta += b.readUInt32LE(20)
  }
  tile_fill_vert_starts[num_unique] = total_fill_verts
  tile_fill_tri_starts[num_unique] = total_fill_tris
  tile_stroke_vert_starts[num_unique] = total_stroke_verts
  tile_stroke_line_starts[num_unique] = total_stroke_lines

  let phase_bytes = (num_unique + 3) & ~3
  let starts_bytes = (num_unique + 1)*4
  let fill_delta_bytes = (total_fill_delta*2 + 3) & ~3
  let fill_tri_bytes = total_fill_tris*4
  let stroke_delta_bytes = (total_stroke_delta*2 + 3) & ~3
  let stroke_line_bytes = total_stroke_lines*4
  let total_refs = frame_tile_refs_arr.length

  let total_bytes =
    DVHT_HEADER_BYTES +
    phase_bytes +
    starts_bytes*4 +
    fill_delta_bytes +
    fill_tri_bytes +
    stroke_delta_bytes +
    stroke_line_bytes +
    num_frames*4 +
    (num_frames + 1)*4 +
    total_refs*4

  let out = Buffer.alloc(total_bytes)
  out.writeUInt32LE(DVHT_MAGIC, 0)
  out.writeUInt32LE(DVHV_VERSION, 4)
  out.writeUInt32LE(lod.lod_idx, 8)
  out.writeUInt32LE(num_frames, 12)
  out.writeUInt32LE(num_unique, 16)
  out.writeUInt32LE(total_fill_verts, 20)
  out.writeUInt32LE(total_fill_delta, 24)
  out.writeUInt32LE(total_fill_tris, 28)
  out.writeUInt32LE(total_stroke_verts, 32)
  out.writeUInt32LE(total_stroke_delta, 36)
  out.writeUInt32LE(total_stroke_lines, 40)
  out.writeUInt32LE(total_refs, 44)

  let off = DVHT_HEADER_BYTES
  out.set(tile_phase, off); off += phase_bytes
  new Uint32Array(out.buffer, out.byteOffset + off, num_unique + 1).set(tile_fill_vert_starts); off += starts_bytes
  new Uint32Array(out.buffer, out.byteOffset + off, num_unique + 1).set(tile_fill_tri_starts); off += starts_bytes
  new Uint32Array(out.buffer, out.byteOffset + off, num_unique + 1).set(tile_stroke_vert_starts); off += starts_bytes
  new Uint32Array(out.buffer, out.byteOffset + off, num_unique + 1).set(tile_stroke_line_starts); off += starts_bytes

  let cur_f_delta = off; off += fill_delta_bytes
  let cur_f_tri = off; off += fill_tri_bytes
  let cur_s_delta = off; off += stroke_delta_bytes
  let cur_s_line = off; off += stroke_line_bytes

  for (let i = 0; i < num_unique; i++) {
    let b = blobs[i]
    let f_ic = b.readUInt32LE(4)
    let f_dc = b.readUInt32LE(8)
    let s_ic = b.readUInt32LE(16)
    let s_dc = b.readUInt32LE(20)

    let b_off = DVHV_TILE_HEADER_BYTES
    let f_db_raw = f_dc*2
    let f_db_pad = (f_db_raw + 3) & ~3
    if (f_db_raw > 0) {
      b.copy(out, cur_f_delta, b_off, b_off + f_db_raw)
      cur_f_delta += f_db_raw
    }
    b_off += f_db_pad

    if (f_ic > 0) {
      let bytes = f_ic*4
      b.copy(out, cur_f_tri, b_off, b_off + bytes)
      cur_f_tri += bytes
      b_off += bytes
    }

    let s_db_raw = s_dc*2
    let s_db_pad = (s_db_raw + 3) & ~3
    if (s_db_raw > 0) {
      b.copy(out, cur_s_delta, b_off, b_off + s_db_raw)
      cur_s_delta += s_db_raw
    }
    b_off += s_db_pad

    if (s_ic > 0) {
      let bytes = s_ic*4
      b.copy(out, cur_s_line, b_off, b_off + bytes)
      cur_s_line += bytes
    }
  }

  new Int32Array(out.buffer, out.byteOffset + off, num_frames).set(frame_years); off += num_frames*4
  new Uint32Array(out.buffer, out.byteOffset + off, num_frames + 1).set(frame_ref_starts); off += (num_frames + 1)*4
  new Uint32Array(out.buffer, out.byteOffset + off, total_refs).set(frame_tile_refs_arr)

  let gz = zlib.gzipSync(out, { level: 1 })
  let res: HollingerBinaryResponse = {
    end_year,
    frame_count: num_frames,
    gz,
    lod_idx: lod.lod_idx,
    raw: out,
    snap_year: lod.years[anchor_idx],
    start_year,
  }
  putResponseCache(cache_key, res)

  //Return statement
  return res
}
