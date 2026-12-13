import fs from 'fs'
import { encodeFloat32ToDeltaInt16 } from '../core/framework/atlas/dvsb_format.ts'
import {
  DVE1_HEADER_BYTES,
  DVE1_MAGIC,
  DVG2_HEADER_BYTES,
  DVG2_MAGIC,
  DVG3_DIR_ENTRY_BYTES,
  DVG3_VERSION,
  DVM2_HEADER_BYTES,
  DVM2_MAGIC,
} from '../core/server/atlas_subadmin_store.ts'
import type { WorkerFlatLod } from './subadmin_geom_worker.ts'

export interface SubadminMetaWriteInput {
  adm_num: number
  cell_ent_ids: Uint32Array
  cell_offsets: Uint32Array
  ent_bbox_list: number[]
  ent_end_list: number[]
  ent_id_str_list: number[]
  ent_kf_start_list: number[]
  ent_start_list: number[]
  entity_count: number
  geom_count: number
  grid_deg: number
  grid_h: number
  grid_w: number
  kf_end_list: number[]
  kf_endo_str_list: number[]
  kf_fill_rgba_list: number[]
  kf_geom_idx_list: number[]
  kf_name_str_list: number[]
  kf_src_str_list: number[]
  kf_start_list: number[]
  kf_state_id_list: number[]
  kf_sym_str_list: number[]
  large_ent_ids_arr: number[]
  str_chunks: Buffer[]
  str_offsets: number[]
  total_str_bytes: number
}

/**
 * Writes `meta.dvsb` atomically with all Float64 arrays placed directly after the 64-byte header
 * and a 0-offset ArrayBuffer allocation so 8-byte alignment is always preserved.
 */
export function writeMetaArchive (arg0_file_path: string, arg1_data: SubadminMetaWriteInput): number {
  let d = arg1_data
  let kf_count = d.kf_start_list.length
  let str_count = d.str_offsets.length - 1
  let aligned_str_bytes = (d.total_str_bytes + 3) & ~3
  let meta_size =
    DVM2_HEADER_BYTES +
    d.entity_count * 8 +
    d.entity_count * 8 +
    kf_count * 8 +
    kf_count * 8 +
    d.entity_count * 16 +
    (d.entity_count + 1) * 4 +
    d.entity_count * 4 +
    kf_count * 4 * 7 +
    (d.grid_w * d.grid_h + 1) * 4 +
    d.cell_ent_ids.length * 4 +
    d.large_ent_ids_arr.length * 4 +
    (str_count + 1) * 4 +
    aligned_str_bytes

  let ab = new ArrayBuffer(meta_size)
  let meta_buf = Buffer.from(ab)
  meta_buf.fill(0, 0, DVM2_HEADER_BYTES)
  meta_buf.writeUInt32LE(DVM2_MAGIC, 0)
  meta_buf.writeUInt32LE(1, 4)
  meta_buf.writeUInt32LE(d.adm_num, 8)
  meta_buf.writeUInt32LE(d.grid_deg, 12)
  meta_buf.writeUInt32LE(d.grid_w, 16)
  meta_buf.writeUInt32LE(d.grid_h, 20)
  meta_buf.writeUInt32LE(d.entity_count, 24)
  meta_buf.writeUInt32LE(kf_count, 28)
  meta_buf.writeUInt32LE(d.geom_count, 32)
  meta_buf.writeUInt32LE(d.large_ent_ids_arr.length, 36)
  meta_buf.writeUInt32LE(d.cell_ent_ids.length, 40)
  meta_buf.writeUInt32LE(str_count, 44)
  meta_buf.writeUInt32LE(d.total_str_bytes, 48)

  let m_off = DVM2_HEADER_BYTES
  //All 4 Float64 arrays first (guaranteed 8-byte aligned since DVM2_HEADER_BYTES === 64)
  new Float64Array(ab, m_off, d.entity_count).set(d.ent_start_list); m_off += d.entity_count * 8
  new Float64Array(ab, m_off, d.entity_count).set(d.ent_end_list); m_off += d.entity_count * 8
  new Float64Array(ab, m_off, kf_count).set(d.kf_start_list); m_off += kf_count * 8
  new Float64Array(ab, m_off, kf_count).set(d.kf_end_list); m_off += kf_count * 8

  new Float32Array(ab, m_off, d.entity_count * 4).set(d.ent_bbox_list); m_off += d.entity_count * 16
  new Uint32Array(ab, m_off, d.entity_count + 1).set(d.ent_kf_start_list); m_off += (d.entity_count + 1) * 4
  new Uint32Array(ab, m_off, d.entity_count).set(d.ent_id_str_list); m_off += d.entity_count * 4

  new Int32Array(ab, m_off, kf_count).set(d.kf_geom_idx_list); m_off += kf_count * 4
  new Uint32Array(ab, m_off, kf_count).set(d.kf_name_str_list); m_off += kf_count * 4
  new Uint32Array(ab, m_off, kf_count).set(d.kf_endo_str_list); m_off += kf_count * 4
  new Uint32Array(ab, m_off, kf_count).set(d.kf_src_str_list); m_off += kf_count * 4
  new Int32Array(ab, m_off, kf_count).set(d.kf_state_id_list); m_off += kf_count * 4
  new Uint32Array(ab, m_off, kf_count).set(d.kf_fill_rgba_list); m_off += kf_count * 4
  new Uint32Array(ab, m_off, kf_count).set(d.kf_sym_str_list); m_off += kf_count * 4

  new Uint32Array(ab, m_off, d.cell_offsets.length).set(d.cell_offsets); m_off += d.cell_offsets.length * 4
  new Uint32Array(ab, m_off, d.cell_ent_ids.length).set(d.cell_ent_ids); m_off += d.cell_ent_ids.length * 4
  new Uint32Array(ab, m_off, d.large_ent_ids_arr.length).set(d.large_ent_ids_arr); m_off += d.large_ent_ids_arr.length * 4

  new Uint32Array(ab, m_off, d.str_offsets.length).set(d.str_offsets); m_off += d.str_offsets.length * 4
  Buffer.concat(d.str_chunks, d.total_str_bytes).copy(meta_buf, m_off)

  let tmp_path = `${arg0_file_path}.tmp`
  fs.writeFileSync(tmp_path, meta_buf)
  fs.renameSync(tmp_path, arg0_file_path)
  return meta_size
}

/**
 * Writes Hilbert-sorted 256 KB Int16-delta geometry pages (`geom_lod{0..3}.dvsb`, DVG3 v3) atomically,
 * optionally packing grid-subdivided fill vertices & earcut triangle indices (`Uint16` when `verts <= 65535`).
 */
export function writeGeomLodArchive (
  arg0_file_path: string,
  arg1_lod_idx: 0 | 1 | 2 | 3,
  arg2_packs: WorkerFlatLod[]
): number {
  let geom_count = arg2_packs.length
  let order = Array.from({ length: geom_count }, (_, arg1_i) => arg1_i)
  order.sort((arg0_a, arg1_b) => arg2_packs[arg0_a].hilbert - arg2_packs[arg1_b].hilbert)

  let PAGE_TARGET = 256 * 1024
  let geom_page_id = new Uint32Array(geom_count)
  let geom_page_off = new Uint32Array(geom_count)
  let geom_poly_count = new Uint32Array(geom_count)
  let geom_ring_count = new Uint32Array(geom_count)
  let geom_vert_count = new Uint32Array(geom_count)
  let geom_delta_bytes = new Uint32Array(geom_count)
  let geom_fill_poly_count = new Uint32Array(geom_count)
  let geom_fill_vert_count = new Uint32Array(geom_count)
  let geom_fill_delta_bytes = new Uint32Array(geom_count)
  let geom_tri_count = new Uint32Array(geom_count)
  let geom_bbox = new Float32Array(geom_count * 4)

  let pages: Buffer[] = []
  let cur_entries: Array<{ delta: Int16Array; fill_delta: Int16Array; gid: number; pack: WorkerFlatLod }> = []
  let cur_bytes = 0

  let flushPage = function () {
    if (cur_entries.length === 0)
      return
    let pid = pages.length
    let page_ab = new ArrayBuffer(cur_bytes)
    let page_buf = Buffer.from(page_ab)
    let p_off = 0
    for (let i = 0; i < cur_entries.length; i++) {
      let item = cur_entries[i]
      let g = item.pack
      geom_page_id[item.gid] = pid
      geom_page_off[item.gid] = p_off

      let pc = g.poly_ring_counts.length
      let rc = g.ring_vert_counts.length
      if (pc + rc > 0) {
        let u32_view = new Uint32Array(page_ab, p_off, pc + rc)
        u32_view.set(g.poly_ring_counts, 0)
        u32_view.set(g.ring_vert_counts, pc)
        p_off += (pc + rc) * 4
      }

      let d_bytes = item.delta.byteLength
      if (d_bytes > 0) {
        Buffer.from(item.delta.buffer, item.delta.byteOffset, d_bytes).copy(page_buf, p_off)
        p_off += d_bytes
        if ((d_bytes & 3) !== 0) {
          let pad = 4 - (d_bytes & 3)
          page_buf.fill(0, p_off, p_off + pad)
          p_off += pad
        }
      }

      let tri_cnt = g.tri_indices.length
      if (tri_cnt > 0) {
        let fill_pc = g.fill_poly_vert_counts.length
        let fill_vc = g.fill_verts.length >>> 1
        if (fill_pc > 0) {
          new Uint32Array(page_ab, p_off, fill_pc).set(g.fill_poly_vert_counts)
          p_off += fill_pc * 4
        }
        let fd_bytes = item.fill_delta.byteLength
        if (fd_bytes > 0) {
          Buffer.from(item.fill_delta.buffer, item.fill_delta.byteOffset, fd_bytes).copy(page_buf, p_off)
          p_off += fd_bytes
          if ((fd_bytes & 3) !== 0) {
            let fpad = 4 - (fd_bytes & 3)
            page_buf.fill(0, p_off, p_off + fpad)
            p_off += fpad
          }
        }
        if (fill_vc <= 65535) {
          let u16_view = new Uint16Array(page_ab, p_off, tri_cnt)
          for (let k = 0; k < tri_cnt; k++)
            u16_view[k] = g.tri_indices[k]
          let t_bytes = tri_cnt * 2
          p_off += t_bytes
          if ((t_bytes & 3) !== 0) {
            let tpad = 4 - (t_bytes & 3)
            page_buf.fill(0, p_off, p_off + tpad)
            p_off += tpad
          }
        } else {
          new Uint32Array(page_ab, p_off, tri_cnt).set(g.tri_indices)
          p_off += tri_cnt * 4
        }
      }
    }
    pages.push(page_buf)
    cur_entries = []
    cur_bytes = 0
  }

  for (let i = 0; i < geom_count; i++) {
    let gid = order[i]
    let g = arg2_packs[gid]
    let pc = g.poly_ring_counts.length
    let rc = g.ring_vert_counts.length
    let vc = g.verts.length >> 1
    let delta = encodeFloat32ToDeltaInt16(g.verts)
    let fill_pc = g.fill_poly_vert_counts.length
    let fill_vc = g.fill_verts.length >>> 1
    let tri_cnt = g.tri_indices.length
    let fill_delta = tri_cnt > 0 ? encodeFloat32ToDeltaInt16(g.fill_verts) : new Int16Array(0)

    geom_poly_count[gid] = pc
    geom_ring_count[gid] = rc
    geom_vert_count[gid] = vc
    geom_delta_bytes[gid] = delta.byteLength
    geom_fill_poly_count[gid] = fill_pc
    geom_fill_vert_count[gid] = fill_vc
    geom_fill_delta_bytes[gid] = fill_delta.byteLength
    geom_tri_count[gid] = tri_cnt
    geom_bbox[gid * 4 + 0] = g.bbox[0]
    geom_bbox[gid * 4 + 1] = g.bbox[1]
    geom_bbox[gid * 4 + 2] = g.bbox[2]
    geom_bbox[gid * 4 + 3] = g.bbox[3]

    let padded_delta = (delta.byteLength + 3) & ~3
    let slot_bytes = (pc + rc) * 4 + padded_delta
    if (tri_cnt > 0) {
      let padded_fill_delta = (fill_delta.byteLength + 3) & ~3
      let tri_bytes = fill_vc <= 65535 ? ((tri_cnt * 2 + 3) & ~3) : (tri_cnt * 4)
      slot_bytes += fill_pc * 4 + padded_fill_delta + tri_bytes
    }

    if (slot_bytes > 128 * 1024) {
      flushPage()
      cur_entries.push({ delta, fill_delta, gid, pack: g })
      cur_bytes = slot_bytes
      flushPage()
      continue
    }
    if (cur_bytes + slot_bytes > PAGE_TARGET)
      flushPage()
    cur_entries.push({ delta, fill_delta, gid, pack: g })
    cur_bytes += slot_bytes
  }
  flushPage()

  let page_count = pages.length
  let page_file_off = new Float64Array(page_count)
  let page_byte_len = new Uint32Array(page_count)
  let data_start = DVG2_HEADER_BYTES + geom_count * DVG3_DIR_ENTRY_BYTES + page_count * 12
  let cursor = data_start
  for (let p = 0; p < page_count; p++) {
    page_file_off[p] = cursor
    page_byte_len[p] = pages[p].length
    cursor += pages[p].length
  }

  let header_and_dir = Buffer.from(new ArrayBuffer(data_start))
  header_and_dir.fill(0, 0, DVG2_HEADER_BYTES)
  header_and_dir.writeUInt32LE(DVG2_MAGIC, 0)
  header_and_dir.writeUInt32LE(DVG3_VERSION, 4)
  header_and_dir.writeUInt32LE(arg1_lod_idx, 8)
  header_and_dir.writeUInt32LE(geom_count, 12)
  header_and_dir.writeUInt32LE(page_count, 16)

  let off = DVG2_HEADER_BYTES
  Buffer.from(geom_page_id.buffer).copy(header_and_dir, off); off += geom_count * 4
  Buffer.from(geom_page_off.buffer).copy(header_and_dir, off); off += geom_count * 4
  Buffer.from(geom_poly_count.buffer).copy(header_and_dir, off); off += geom_count * 4
  Buffer.from(geom_ring_count.buffer).copy(header_and_dir, off); off += geom_count * 4
  Buffer.from(geom_vert_count.buffer).copy(header_and_dir, off); off += geom_count * 4
  Buffer.from(geom_delta_bytes.buffer).copy(header_and_dir, off); off += geom_count * 4
  Buffer.from(geom_fill_poly_count.buffer).copy(header_and_dir, off); off += geom_count * 4
  Buffer.from(geom_fill_vert_count.buffer).copy(header_and_dir, off); off += geom_count * 4
  Buffer.from(geom_fill_delta_bytes.buffer).copy(header_and_dir, off); off += geom_count * 4
  Buffer.from(geom_tri_count.buffer).copy(header_and_dir, off); off += geom_count * 4
  Buffer.from(geom_bbox.buffer).copy(header_and_dir, off); off += geom_count * 16
  Buffer.from(page_file_off.buffer).copy(header_and_dir, off); off += page_count * 8
  Buffer.from(page_byte_len.buffer).copy(header_and_dir, off)

  let tmp_path = `${arg0_file_path}.tmp`
  let fd = fs.openSync(tmp_path, 'w')
  fs.writeSync(fd, header_and_dir)
  for (let p = 0; p < page_count; p++)
    fs.writeSync(fd, pages[p])
  fs.closeSync(fd)
  fs.renameSync(tmp_path, arg0_file_path)

  return cursor
}

/**
 * Writes `entity_details.dvsb` (DVE1 format) storing byte-offset indexed UTF-8 JSON detail records
 * for instant `< 1 ms` single-entity lookups without parsing 599 MiB `.naissance` files.
 */
export function writeEntityDetailsArchive (
  arg0_file_path: string,
  arg1_details_bufs: Buffer[]
): number {
  let n = arg1_details_bufs.length
  let data_start = DVE1_HEADER_BYTES + (n + 1) * 8
  let header_and_offs = Buffer.from(new ArrayBuffer(data_start))
  header_and_offs.fill(0, 0, DVE1_HEADER_BYTES)
  header_and_offs.writeUInt32LE(DVE1_MAGIC, 0)
  header_and_offs.writeUInt32LE(1, 4)
  header_and_offs.writeUInt32LE(n, 8)

  let offsets = new Float64Array(header_and_offs.buffer, DVE1_HEADER_BYTES, n + 1)
  let cursor = data_start
  for (let i = 0; i < n; i++) {
    offsets[i] = cursor
    cursor += arg1_details_bufs[i].length
  }
  offsets[n] = cursor

  let tmp_path = `${arg0_file_path}.tmp`
  let fd = fs.openSync(tmp_path, 'w')
  fs.writeSync(fd, header_and_offs)
  for (let i = 0; i < n; i++) {
    if (arg1_details_bufs[i].length > 0)
      fs.writeSync(fd, arg1_details_bufs[i])
  }
  fs.closeSync(fd)
  fs.renameSync(tmp_path, arg0_file_path)
  return cursor
}
