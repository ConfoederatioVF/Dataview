import fs from 'fs'
import { encodeFloat32ToDeltaInt16 } from '../core/framework/atlas/dvsb_format.ts'
import { DVG2_HEADER_BYTES, DVG2_MAGIC, DVG2_VERSION, DVM2_HEADER_BYTES, DVM2_MAGIC } from '../core/server/atlas_subadmin_store.ts'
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
 * Writes Hilbert-sorted 256 KB Int16-delta geometry pages (`geom_lod{0,1,2}.dvsb`, DVG2 v2) atomically.
 */
export function writeGeomLodArchive (
  arg0_file_path: string,
  arg1_lod_idx: 0 | 1 | 2,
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
  let geom_bbox = new Float32Array(geom_count * 4)

  let pages: Buffer[] = []
  let cur_entries: Array<{ delta: Int16Array; gid: number; pack: WorkerFlatLod }> = []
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
      let u32_view = new Uint32Array(page_ab, p_off, pc + rc)
      u32_view.set(g.poly_ring_counts, 0)
      u32_view.set(g.ring_vert_counts, pc)
      p_off += (pc + rc) * 4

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
    geom_poly_count[gid] = pc
    geom_ring_count[gid] = rc
    geom_vert_count[gid] = vc
    geom_delta_bytes[gid] = delta.byteLength
    geom_bbox[gid * 4 + 0] = g.bbox[0]
    geom_bbox[gid * 4 + 1] = g.bbox[1]
    geom_bbox[gid * 4 + 2] = g.bbox[2]
    geom_bbox[gid * 4 + 3] = g.bbox[3]

    let padded_delta = (delta.byteLength + 3) & ~3
    let slot_bytes = (pc + rc) * 4 + padded_delta
    if (slot_bytes > 64 * 1024) {
      flushPage()
      cur_entries.push({ delta, gid, pack: g })
      cur_bytes = slot_bytes
      flushPage()
      continue
    }
    if (cur_bytes + slot_bytes > PAGE_TARGET)
      flushPage()
    cur_entries.push({ delta, gid, pack: g })
    cur_bytes += slot_bytes
  }
  flushPage()

  let page_count = pages.length
  let page_file_off = new Float64Array(page_count)
  let page_byte_len = new Uint32Array(page_count)
  let data_start = DVG2_HEADER_BYTES + geom_count * 40 + page_count * 12
  let cursor = data_start
  for (let p = 0; p < page_count; p++) {
    page_file_off[p] = cursor
    page_byte_len[p] = pages[p].length
    cursor += pages[p].length
  }

  let header_and_dir = Buffer.from(new ArrayBuffer(data_start))
  header_and_dir.fill(0, 0, DVG2_HEADER_BYTES)
  header_and_dir.writeUInt32LE(DVG2_MAGIC, 0)
  header_and_dir.writeUInt32LE(DVG2_VERSION, 4)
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
