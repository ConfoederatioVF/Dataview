import fsp from 'fs/promises'
import path from 'path'
import { performance } from 'perf_hooks'
import { encodeFloat32ToDeltaInt16 } from '../framework/atlas/dvsb_format.ts'
import { UfDate, type UfDateObject } from '../framework/utils/uf_date.ts'
import { cullAndSimplifyGeometry } from './atlas_geometry_utils.ts'
import type { HistoricalBorderFeature } from './atlas_naissance_loader.ts'
import { getSubadminV2Root, packHexColorUint32, registerSubadminStoreClearer } from './atlas_subadmin_store.ts'

export interface Adm0LodGeom {
  delta_buf: Buffer
  poly_ring_counts: Uint32Array
  ring_vert_counts: Uint32Array
  vert_count: number
}

export interface Adm0PackedEntry {
  bbox: [number, number, number, number]
  end_year: number
  lods: [Adm0LodGeom, Adm0LodGeom, Adm0LodGeom]
  meta_json_buf: Buffer
  rgba: number
  start_year: number
  state_id: number
  str_bufs: [Buffer, Buffer, Buffer, Buffer]
}

export interface Adm0PrepackedYear {
  date_str: string
  entries: Adm0PackedEntry[]
  full_meta_json: Buffer | null
}

let DVA0_MAGIC = 0x30415644
let DVA0_HEADER_BYTES = 24
let EMPTY_BUF = Buffer.alloc(0)
let cached_adm0_pack_lru = new Map<string, Adm0PrepackedYear>()
let in_flight_adm0_packs = new Map<string, Promise<Adm0PrepackedYear>>()

/**
 * Clears cached ADM0 binary pre-packs and any pending pack map references.
 *
 * @returns {void}
 */
export function clearAdm0BinaryPackCache (): void {
  cached_adm0_pack_lru.clear()
  in_flight_adm0_packs.clear()
}

registerSubadminStoreClearer(() => {
  clearAdm0BinaryPackCache()
})

/**
 * Returns a cached `Adm0PrepackedYear` synchronously if warm in LRU, touching its recency.
 *
 * @param {string} arg0_cache_key
 *
 * @returns {Adm0PrepackedYear | undefined}
 */
export function getCachedAdm0Pack (arg0_cache_key: string): Adm0PrepackedYear | undefined {
  let existing = cached_adm0_pack_lru.get(arg0_cache_key)
  if (!existing)
    return undefined
  cached_adm0_pack_lru.delete(arg0_cache_key)
  cached_adm0_pack_lru.set(arg0_cache_key, existing)
  return existing
}

/**
 * Inserts a pack into the bounded ADM0 LRU cache.
 */
function setCachedAdm0Pack (arg0_key: string, arg1_pack: Adm0PrepackedYear): void {
  while (cached_adm0_pack_lru.size >= 24) {
    let oldest = cached_adm0_pack_lru.keys().next().value
    if (oldest !== undefined)
      cached_adm0_pack_lru.delete(oldest)
    else
      break
  }
  cached_adm0_pack_lru.set(arg0_key, arg1_pack)
}

/**
 * Flattens one GeoJSON Polygon/MultiPolygon with optional secondary-skerry culling into Int16-delta buffers.
 */
function flattenAdm0GeomToDelta (arg0_geom: any, arg1_skerry_tol_deg: number): Adm0LodGeom {
  let g = arg0_geom
  let tol = arg1_skerry_tol_deg
  let polys_raw: any[] = g?.type === 'Polygon' ? [g.coordinates] : (g?.type === 'MultiPolygon' ? g.coordinates : [])
  let poly_spans: number[] = new Array(polys_raw.length)
  let best_poly_idx = 0
  let best_span = -1

  for (let p = 0; p < polys_raw.length; p++) {
    let outer = polys_raw[p]?.[0]
    let p_min_x = 180
    let p_min_y = 90
    let p_max_x = -180
    let p_max_y = -90
    if (Array.isArray(outer)) {
      for (let v = 0; v < outer.length; v++) {
        let px = outer[v][0]
        let py = outer[v][1]
        if (px < p_min_x) p_min_x = px
        if (px > p_max_x) p_max_x = px
        if (py < p_min_y) p_min_y = py
        if (py > p_max_y) p_max_y = py
      }
    }
    let span = Math.max(p_max_x - p_min_x, p_max_y - p_min_y)
    poly_spans[p] = span
    if (span > best_span) {
      best_span = span
      best_poly_idx = p
    }
  }

  let kept_polys: any[] = []
  for (let p = 0; p < polys_raw.length; p++) {
    if (tol > 0 && p !== best_poly_idx && poly_spans[p] < tol)
      continue
    kept_polys.push(polys_raw[p])
  }
  if (kept_polys.length === 0 && polys_raw.length > 0)
    kept_polys.push(polys_raw[best_poly_idx])

  let prc: number[] = []
  let rvc: number[] = []
  let kept_rings: number[][][][] = []
  let total_verts = 0

  for (let p = 0; p < kept_polys.length; p++) {
    let poly = kept_polys[p]
    let poly_rings: number[][][] = []
    for (let r = 0; r < poly.length; r++) {
      let ring = poly[r]
      if (!Array.isArray(ring) || ring.length < 2)
        continue
      if (r > 0 && tol > 0) {
        let r_min_x = 180
        let r_min_y = 90
        let r_max_x = -180
        let r_max_y = -90
        for (let v = 0; v < ring.length; v++) {
          let px = ring[v][0]
          let py = ring[v][1]
          if (px < r_min_x) r_min_x = px
          if (px > r_max_x) r_max_x = px
          if (py < r_min_y) r_min_y = py
          if (py > r_max_y) r_max_y = py
        }
        if (Math.max(r_max_x - r_min_x, r_max_y - r_min_y) < tol)
          continue
      }
      poly_rings.push(ring)
      rvc.push(ring.length)
      total_verts += ring.length
    }
    if (poly_rings.length > 0) {
      prc.push(poly_rings.length)
      kept_rings.push(poly_rings)
    }
  }

  let verts = new Float32Array(total_verts * 2)
  let off = 0
  for (let p = 0; p < kept_rings.length; p++) {
    let rings = kept_rings[p]
    for (let r = 0; r < rings.length; r++) {
      let ring = rings[r]
      for (let v = 0; v < ring.length; v++) {
        verts[off++] = ring[v][0]
        verts[off++] = ring[v][1]
      }
    }
  }

  let delta_i16 = encodeFloat32ToDeltaInt16(verts)
  let delta_buf = Buffer.from(delta_i16.buffer, delta_i16.byteOffset, delta_i16.byteLength)

  return {
    delta_buf,
    poly_ring_counts: new Uint32Array(prc),
    ring_vert_counts: new Uint32Array(rvc),
    vert_count: total_verts,
  }
}

/**
 * Strips heavy timeline arrays and redundant blobs from ADM0 properties so only compact map/click metadata travels over DVSB.
 */
function buildLeanAdm0MetaJsonBuffer (arg0_feat: HistoricalBorderFeature): Buffer {
  let src = arg0_feat.properties || {}
  let lean_props: Record<string, any> = {
    adm_level: 0,
    is_subadmin: false,
  }
  let keep_keys = [
    'adm0_a3',
    'area',
    'cap_coords',
    'capkey',
    'capname',
    'color',
    'date',
    'endDate',
    'endYear',
    'fillColor',
    'fill_color',
    'gwcode',
    'id',
    'is_acapital',
    'iso_a3',
    'link',
    'name',
    'name_long',
    'polygonFill',
    'startDate',
    'startYear',
    'state_id',
    'symbol',
  ]
  for (let i = 0; i < keep_keys.length; i++) {
    let k = keep_keys[i]
    if (src[k] !== undefined)
      lean_props[k] = src[k]
  }
  return Buffer.from(JSON.stringify({ properties: lean_props, raw_id: arg0_feat.id }), 'utf8')
}

/**
 * Resolves disk cache path for a binary `.dva0` ADM0 pack.
 */
function getAdm0DiskCachePath (arg0_cache_key: string): string {
  return path.join(getSubadminV2Root(), 'adm0_packs', `adm0_${arg0_cache_key}.dva0`)
}

/**
 * Attempts to load an already-compiled binary `.dva0` pack asynchronously (zero JSON.parse, < 2 ms).
 */
async function tryLoadAdm0PackFromDiskAsync (
  arg0_cache_key: string,
  arg1_date_obj: UfDateObject,
  arg2_source_mtime?: number
): Promise<Adm0PrepackedYear | null> {
  let fp = getAdm0DiskCachePath(arg0_cache_key)
  let buf: Buffer
  try {
    buf = await fsp.readFile(fp)
  } catch {
    return null
  }
  if (buf.length < DVA0_HEADER_BYTES || buf.readUInt32LE(0) !== DVA0_MAGIC || buf.readUInt32LE(4) !== 1)
    return null

  let stored_mtime = buf.readDoubleLE(16)
  if (arg2_source_mtime && arg2_source_mtime > 0 && stored_mtime > 0 && stored_mtime < arg2_source_mtime)
    return null

  let entry_count = buf.readUInt32LE(8)
  let full_meta_len = buf.readUInt32LE(12)
  let off = DVA0_HEADER_BYTES
  if (off + full_meta_len > buf.length)
    return null

  let full_meta_json: Buffer | null = full_meta_len > 0 ? buf.subarray(off, off + full_meta_len) : null
  off += full_meta_len

  let entries: Adm0PackedEntry[] = new Array(entry_count)
  let copyU32 = (arg0_count: number): Uint32Array => {
    if (arg0_count === 0)
      return new Uint32Array(0)
    let ab = new ArrayBuffer(arg0_count * 4)
    buf.copy(Buffer.from(ab), 0, off, off + arg0_count * 4)
    off += arg0_count * 4
    return new Uint32Array(ab)
  }

  for (let i = 0; i < entry_count; i++) {
    if (i > 0 && (i & 63) === 0)
      await new Promise<void>((arg0_resolve) => setImmediate(arg0_resolve))
    let b0 = buf.readFloatLE(off + 0)
    let b1 = buf.readFloatLE(off + 4)
    let b2 = buf.readFloatLE(off + 8)
    let b3 = buf.readFloatLE(off + 12)
    let start_year = buf.readInt32LE(off + 16)
    let end_year = buf.readInt32LE(off + 20)
    let rgba = buf.readUInt32LE(off + 24)
    let s0_len = buf.readUInt32LE(off + 28)
    let s1_len = buf.readUInt32LE(off + 32)
    let meta_len = buf.readUInt32LE(off + 36)
    off += 40

    let str0 = s0_len > 0 ? buf.subarray(off, off + s0_len) : EMPTY_BUF; off += s0_len
    let str1 = s1_len > 0 ? buf.subarray(off, off + s1_len) : EMPTY_BUF; off += s1_len
    let meta_json_buf = meta_len > 0 ? buf.subarray(off, off + meta_len) : EMPTY_BUF; off += meta_len

    let lods: Adm0LodGeom[] = new Array(3)
    for (let l = 0; l < 3; l++) {
      let pc = buf.readUInt32LE(off + 0)
      let rc = buf.readUInt32LE(off + 4)
      let vc = buf.readUInt32LE(off + 8)
      let d_len = buf.readUInt32LE(off + 12)
      off += 16
      let poly_ring_counts = copyU32(pc)
      let ring_vert_counts = copyU32(rc)
      let delta_buf = d_len > 0 ? buf.subarray(off, off + d_len) : EMPTY_BUF
      off += d_len
      lods[l] = { delta_buf, poly_ring_counts, ring_vert_counts, vert_count: vc }
    }

    let state_id = -1
    if (meta_json_buf.length > 0) {
      try {
        let m_obj = JSON.parse(meta_json_buf.toString('utf8'))
        let sid_raw = m_obj?.properties?.state_id
        if (sid_raw !== undefined && sid_raw !== null && Number.isFinite(Number(sid_raw)))
          state_id = Number(sid_raw)
      } catch {}
    }

    entries[i] = {
      bbox: [b0, b1, b2, b3],
      end_year,
      lods: lods as [Adm0LodGeom, Adm0LodGeom, Adm0LodGeom],
      meta_json_buf,
      rgba,
      start_year,
      state_id,
      str_bufs: [str0, str1, EMPTY_BUF, EMPTY_BUF],
    }
  }

  return {
    date_str: UfDate.formatDate(arg1_date_obj),
    entries,
    full_meta_json,
  }
}

/**
 * Serialises an `Adm0PrepackedYear` atomically to `.dva0` binary disk cache asynchronously.
 */
async function writeAdm0PackToDiskAsync (
  arg0_cache_key: string,
  arg1_pack: Adm0PrepackedYear,
  arg2_source_mtime?: number
): Promise<void> {
  let fp = getAdm0DiskCachePath(arg0_cache_key)
  let dir = path.dirname(fp)
  let full_meta_len = arg1_pack.full_meta_json ? arg1_pack.full_meta_json.length : 0
  let total_bytes = DVA0_HEADER_BYTES + full_meta_len

  for (let i = 0; i < arg1_pack.entries.length; i++) {
    let e = arg1_pack.entries[i]
    total_bytes += 40 + e.str_bufs[0].length + e.str_bufs[1].length + e.meta_json_buf.length
    for (let l = 0; l < 3; l++) {
      let g = e.lods[l]
      total_bytes += 16 + g.poly_ring_counts.byteLength + g.ring_vert_counts.byteLength + g.delta_buf.length
    }
  }

  let out = Buffer.allocUnsafe(total_bytes)
  out.writeUInt32LE(DVA0_MAGIC, 0)
  out.writeUInt32LE(1, 4)
  out.writeUInt32LE(arg1_pack.entries.length, 8)
  out.writeUInt32LE(full_meta_len, 12)
  out.writeDoubleLE(arg2_source_mtime || Date.now(), 16)

  let off = DVA0_HEADER_BYTES
  if (arg1_pack.full_meta_json && full_meta_len > 0) {
    arg1_pack.full_meta_json.copy(out, off)
    off += full_meta_len
  }

  for (let i = 0; i < arg1_pack.entries.length; i++) {
    let e = arg1_pack.entries[i]
    out.writeFloatLE(e.bbox[0], off + 0)
    out.writeFloatLE(e.bbox[1], off + 4)
    out.writeFloatLE(e.bbox[2], off + 8)
    out.writeFloatLE(e.bbox[3], off + 12)
    out.writeInt32LE(e.start_year, off + 16)
    out.writeInt32LE(e.end_year, off + 20)
    out.writeUInt32LE(e.rgba >>> 0, off + 24)
    out.writeUInt32LE(e.str_bufs[0].length, off + 28)
    out.writeUInt32LE(e.str_bufs[1].length, off + 32)
    out.writeUInt32LE(e.meta_json_buf.length, off + 36)
    off += 40

    if (e.str_bufs[0].length > 0) {
      e.str_bufs[0].copy(out, off)
      off += e.str_bufs[0].length
    }
    if (e.str_bufs[1].length > 0) {
      e.str_bufs[1].copy(out, off)
      off += e.str_bufs[1].length
    }
    if (e.meta_json_buf.length > 0) {
      e.meta_json_buf.copy(out, off)
      off += e.meta_json_buf.length
    }

    for (let l = 0; l < 3; l++) {
      let g = e.lods[l]
      out.writeUInt32LE(g.poly_ring_counts.length, off + 0)
      out.writeUInt32LE(g.ring_vert_counts.length, off + 4)
      out.writeUInt32LE(g.vert_count, off + 8)
      out.writeUInt32LE(g.delta_buf.length, off + 12)
      off += 16

      if (g.poly_ring_counts.byteLength > 0) {
        Buffer.from(g.poly_ring_counts.buffer, g.poly_ring_counts.byteOffset, g.poly_ring_counts.byteLength).copy(out, off)
        off += g.poly_ring_counts.byteLength
      }
      if (g.ring_vert_counts.byteLength > 0) {
        Buffer.from(g.ring_vert_counts.buffer, g.ring_vert_counts.byteOffset, g.ring_vert_counts.byteLength).copy(out, off)
        off += g.ring_vert_counts.byteLength
      }
      if (g.delta_buf.length > 0) {
        g.delta_buf.copy(out, off)
        off += g.delta_buf.length
      }
    }
  }

  try {
    await fsp.mkdir(dir, { recursive: true })
    let tmp = `${fp}.tmp`
    await fsp.writeFile(tmp, out)
    await fsp.rename(tmp, fp)
  } catch {
    //Non-fatal disk cache write failure
  }
}

/**
 * Resolves or builds a cached LOD-simplified, delta-encoded ADM0 binary pre-pack asynchronously,
 * reading pre-packed `.dva0` from disk when available or time-slicing cleanly so cold startup never blocks.
 *
 * @param {string} arg0_cache_key
 * @param {UfDateObject} arg1_date_obj
 * @param {() => Promise<HistoricalBorderFeature[]> | HistoricalBorderFeature[]} arg2_provider
 * @param {number} [arg3_source_mtime]
 *
 * @returns {Promise<Adm0PrepackedYear>}
 */
export async function getOrBuildAdm0PackAsync (
  arg0_cache_key: string,
  arg1_date_obj: UfDateObject,
  arg2_provider: () => Promise<HistoricalBorderFeature[]> | HistoricalBorderFeature[],
  arg3_source_mtime?: number
): Promise<Adm0PrepackedYear> {
  let cached = getCachedAdm0Pack(arg0_cache_key)
  if (cached)
    return cached

  let existing_flight = in_flight_adm0_packs.get(arg0_cache_key)
  if (existing_flight)
    return existing_flight

  let build_promise = (async (): Promise<Adm0PrepackedYear> => {
    try {
      let disk_pack = await tryLoadAdm0PackFromDiskAsync(arg0_cache_key, arg1_date_obj, arg3_source_mtime)
      if (disk_pack) {
        setCachedAdm0Pack(arg0_cache_key, disk_pack)
        return disk_pack
      }

      let features = await arg2_provider()
      await new Promise<void>((arg0_resolve) => setImmediate(arg0_resolve))
      let entries: Adm0PackedEntry[] = []
      let meta_bufs: Buffer[] = []
      let slice_t0 = performance.now()

      for (let i = 0; i < features.length; i++) {
        if (i > 0 && performance.now() - slice_t0 >= 3) {
          await new Promise<void>((arg0_resolve) => setImmediate(arg0_resolve))
          slice_t0 = performance.now()
        }

        let f = features[i]
        let g2 = flattenAdm0GeomToDelta(f.geometry, 0)
        if (g2.poly_ring_counts.length === 0 || g2.vert_count === 0)
          continue

        let g1_raw = cullAndSimplifyGeometry(f.geometry, 0.008)
        let g0_raw = cullAndSimplifyGeometry(f.geometry, 0.04)
        let g1 = flattenAdm0GeomToDelta(g1_raw, 0.006)
        let g0 = flattenAdm0GeomToDelta(g0_raw, 0.04)

        let bb: [number, number, number, number] = (Array.isArray(f.bbox) && f.bbox.length >= 4)
          ? [f.bbox[0], f.bbox[1], f.bbox[2], f.bbox[3]]
          : [-180, -90, 180, 90]
        let raw_fill = f.properties?.polygonFill || f.properties?.symbol?.polygonFill || f.properties?.fillColor || f.properties?.symbol?.fillColor || f.properties?.fill_color || f.properties?.color
        let sid_raw = f.properties?.state_id
        let state_id = (sid_raw !== undefined && sid_raw !== null && Number.isFinite(Number(sid_raw))) ? Number(sid_raw) : -1
        let meta_json_buf = buildLeanAdm0MetaJsonBuffer(f)
        meta_bufs.push(meta_json_buf)

        entries.push({
          bbox: bb,
          end_year: Number(f.properties?.endYear ?? 2026),
          lods: [g0.vert_count > 0 ? g0 : g2, g1.vert_count > 0 ? g1 : g2, g2],
          meta_json_buf,
          rgba: packHexColorUint32(raw_fill),
          start_year: Number(f.properties?.startYear ?? arg1_date_obj.year),
          state_id,
          str_bufs: [
            Buffer.from(String(f.id || ''), 'utf8'),
            Buffer.from(String(f.properties?.name || f.id || ''), 'utf8'),
            EMPTY_BUF,
            EMPTY_BUF,
          ],
        })
      }

      let full_meta_json: Buffer | null = null
      if (meta_bufs.length > 0) {
        let sep_bytes = meta_bufs.length - 1
        let json_len = 2 + sep_bytes
        for (let i = 0; i < meta_bufs.length; i++)
          json_len += meta_bufs[i].length
        let full_buf = Buffer.allocUnsafe(json_len)
        let cursor = 0
        full_buf[cursor++] = 91 //'['
        for (let i = 0; i < meta_bufs.length; i++) {
          if (i > 0)
            full_buf[cursor++] = 44 //','
          meta_bufs[i].copy(full_buf, cursor)
          cursor += meta_bufs[i].length
        }
        full_buf[cursor++] = 93 //']'
        full_meta_json = full_buf
      }

      let pack: Adm0PrepackedYear = {
        date_str: UfDate.formatDate(arg1_date_obj),
        entries,
        full_meta_json,
      }
      setCachedAdm0Pack(arg0_cache_key, pack)
      await writeAdm0PackToDiskAsync(arg0_cache_key, pack, arg3_source_mtime)
      return pack
    } finally {
      in_flight_adm0_packs.delete(arg0_cache_key)
    }
  })()

  in_flight_adm0_packs.set(arg0_cache_key, build_promise)
  return build_promise
}
