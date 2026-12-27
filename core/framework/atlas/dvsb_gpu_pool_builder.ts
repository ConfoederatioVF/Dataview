import type {
  DvtlGpuTimelinePool,
  DvtlParsedTimeline,
  DvtlTierStrokePool,
} from './dvsb_timeline_format.ts'

export let DEFAULT_DVTL_MAX_POOL_VERTS = 900000


/**
 * Packs a single deduplicated stroke tier (`ADM0`–`ADM3`) with 128-bit active-frame bitmasks
 * from a parsed `DVTL1` timeline pool, or returns `null` when empty or exceeding `arg3_max_verts`.
 *
 * @param {DvtlParsedTimeline} arg0_tl
 * @param {Uint8Array} arg1_seen
 * @param {Uint32Array} arg2_masks
 * @param {number} arg3_max_verts
 *
 * @returns {DvtlTierStrokePool | null}
 */
function buildTierStrokePool (
  arg0_tl: DvtlParsedTimeline,
  arg1_seen: Uint8Array,
  arg2_masks: Uint32Array,
  arg3_max_verts: number
): DvtlTierStrokePool | null {
  //Convert from parameters
  let masks = arg2_masks
  let max_verts = arg3_max_verts
  let seen = arg1_seen
  let tl = arg0_tl

  //Declare local instance variables
  let total_rings = 0
  let total_verts = 0

  //Function body
  for (let gid = 0; gid < tl.num_geoms; gid++) {
    if (!seen[gid])
      continue
    total_rings += tl.geom_ring_starts[gid + 1] - tl.geom_ring_starts[gid]
    total_verts += tl.geom_vert_starts[gid + 1] - tl.geom_vert_starts[gid]
  }

  if (total_verts === 0 || total_rings === 0 || total_verts > max_verts)
    return null

  let ee_stroke_positions = tl.pool_ee_positions ? new Float32Array(total_verts*2) : null
  let sr_cur = 0
  let stroke_frame_masks = new Uint32Array(total_verts*4)
  let stroke_positions = new Float32Array(total_verts*2)
  let stroke_start_indices = new Uint32Array(total_rings + 1)
  let sv_cur = 0

  for (let gid = 0; gid < tl.num_geoms; gid++) {
    if (!seen[gid])
      continue
    let gr0 = tl.geom_ring_starts[gid]
    let gr1 = tl.geom_ring_starts[gid + 1]
    let gv0 = tl.geom_vert_starts[gid]
    let gv1 = tl.geom_vert_starts[gid + 1]
    let gvc = gv1 - gv0
    let v_base = sv_cur

    for (let r = gr0; r < gr1; r++) {
      stroke_start_indices[sr_cur++] = sv_cur
      sv_cur += tl.ring_vert_counts[r]
    }
    if (gvc > 0) {
      stroke_positions.set(tl.pool_positions.subarray(gv0*2, gv1*2), v_base*2)
      if (ee_stroke_positions && tl.pool_ee_positions)
        ee_stroke_positions.set(tl.pool_ee_positions.subarray(gv0*2, gv1*2), v_base*2)
      let m0 = masks[gid*4 + 0]
      let m1 = masks[gid*4 + 1]
      let m2 = masks[gid*4 + 2]
      let m3 = masks[gid*4 + 3]
      let m_end = (v_base + gvc)*4
      for (let o = v_base*4; o < m_end; o += 4) {
        stroke_frame_masks[o + 0] = m0
        stroke_frame_masks[o + 1] = m1
        stroke_frame_masks[o + 2] = m2
        stroke_frame_masks[o + 3] = m3
      }
    }
  }
  stroke_start_indices[sr_cur] = sv_cur

  //Return statement
  return {
    equal_earth_stroke_positions: ee_stroke_positions,
    stroke_frame_masks,
    stroke_positions,
    stroke_ring_count: total_rings,
    stroke_start_indices,
  }
}


/**
 * Builds a single GPU-resident deduplicated timeline pool (`<= 128` frames) with 128-bit per-vertex
 * visibility bitmasks across ADM0 fills/strokes and ADM1–ADM3 subadmin strokes so switching years
 * updates only 16-byte GPU uniforms with zero buffer uploads.
 *
 * @param {DvtlParsedTimeline} arg0_tl
 * @param {[number, number, number, number]} arg1_fallback_rgba
 * @param {number} [arg2_max_verts=900000]
 *
 * @returns {DvtlGpuTimelinePool | null}
 */
export function buildDvtlGpuTimelinePool (
  arg0_tl: DvtlParsedTimeline,
  arg1_fallback_rgba: [number, number, number, number],
  arg2_max_verts: number = DEFAULT_DVTL_MAX_POOL_VERTS
): DvtlGpuTimelinePool | null {
  //Convert from parameters
  let fb_rgba = arg1_fallback_rgba
  let max_verts = Math.max(100000, Math.round(arg2_max_verts || DEFAULT_DVTL_MAX_POOL_VERTS))
  let tl = arg0_tl

  //Guard clauses
  if (tl.num_frames <= 0 || tl.num_frames > 128)
    return null

  //Declare local instance variables
  let fb_b = fb_rgba[2]
  let fb_g = fb_rgba[1]
  let fb_r = fb_rgba[0]
  let fill_entries: Array<{ gid: number; m0: number; m1: number; m2: number; m3: number; rgba: number }> = []
  let fill_key_to_idx = new Map<string, number>()
  let has_adm0_tri_source = Boolean(
    tl.geom_fill_poly_starts &&
    tl.geom_fill_vert_starts &&
    tl.geom_tri_starts &&
    tl.pool_fill_positions &&
    tl.pool_fill_poly_vert_counts &&
    tl.pool_tri_indices_local
  )
  let tier_has_any = [false, false, false, false]
  let tier_masks: Array<Uint32Array | null> = [null, null, null, null]
  let tier_seen: Array<Uint8Array | null> = [null, null, null, null]

  //Function body
  //Pass 1: accumulate 128-bit active-frame bitmasks per unique geometry per tier and per unique ADM0 (geom, fill_rgba) pair
  for (let fi = 0; fi < tl.num_frames; fi++) {
    let bit = (1 << (fi & 31)) >>> 0
    let r0 = tl.frame_ref_starts[fi]
    let r1 = tl.frame_ref_starts[fi + 1]
    let word = fi >>> 5
    for (let i = r0; i < r1; i++) {
      let mid = tl.ref_meta_idx[i]
      let adm = tl.meta_adm_levels[mid]
      if (adm > 3)
        continue
      let gid = tl.ref_geom_idx[i]
      if (!tier_seen[adm]) {
        tier_seen[adm] = new Uint8Array(tl.num_geoms)
        tier_masks[adm] = new Uint32Array(tl.num_geoms*4)
      }
      tier_has_any[adm] = true
      tier_seen[adm]![gid] = 1
      let t_masks = tier_masks[adm]!
      t_masks[gid*4 + word] = (t_masks[gid*4 + word] | bit) >>> 0

      if (adm === 0 && has_adm0_tri_source) {
        let rgba = tl.meta_fill_rgba[mid]
        let fk = `${gid}:${rgba}`
        let e_idx = fill_key_to_idx.get(fk)
        let entry: { gid: number; m0: number; m1: number; m2: number; m3: number; rgba: number }
        if (e_idx === undefined) {
          entry = { gid, m0: 0, m1: 0, m2: 0, m3: 0, rgba }
          fill_key_to_idx.set(fk, fill_entries.length)
          fill_entries.push(entry)
        } else {
          entry = fill_entries[e_idx]
        }
        if (word === 0) entry.m0 = (entry.m0 | bit) >>> 0
        else if (word === 1) entry.m1 = (entry.m1 | bit) >>> 0
        else if (word === 2) entry.m2 = (entry.m2 | bit) >>> 0
        else entry.m3 = (entry.m3 | bit) >>> 0
      }
    }
  }

  //Pass 2: build Tier 0 stroke + fill pools (when present and within vertex cap)
  let t0_stroke = (tier_has_any[0] && tier_seen[0] && tier_masks[0])
    ? buildTierStrokePool(tl, tier_seen[0]!, tier_masks[0]!, max_verts)
    : null

  let ee_fill_positions: Float32Array | null = null
  let fill_frame_masks = new Uint32Array(0)
  let fill_poly_vert_starts = new Uint32Array(0)
  let fill_positions = new Float32Array(0)
  let fill_rgba_u8 = new Uint8Array(0)
  let fill_tri_indices = new Uint32Array(0)
  let total_fill_polys = 0
  let total_fill_tris = 0
  let total_fill_verts = 0

  if (t0_stroke && has_adm0_tri_source && fill_entries.length > 0) {
    for (let i = 0; i < fill_entries.length; i++) {
      let gid = fill_entries[i].gid
      let g_tc = tl.geom_tri_starts![gid + 1] - tl.geom_tri_starts![gid]
      if (g_tc <= 0)
        continue
      total_fill_polys += tl.geom_fill_poly_starts![gid + 1] - tl.geom_fill_poly_starts![gid]
      total_fill_verts += tl.geom_fill_vert_starts![gid + 1] - tl.geom_fill_vert_starts![gid]
      total_fill_tris += g_tc
    }

    if (total_fill_verts > 0 && total_fill_tris > 0 && total_fill_verts <= max_verts) {
      ee_fill_positions = tl.pool_ee_fill_positions ? new Float32Array(total_fill_verts*2) : null
      fill_frame_masks = new Uint32Array(total_fill_verts*4)
      fill_poly_vert_starts = new Uint32Array(total_fill_polys + 1)
      fill_positions = new Float32Array(total_fill_verts*2)
      fill_rgba_u8 = new Uint8Array(total_fill_verts*4)
      fill_tri_indices = new Uint32Array(total_fill_tris)
      let fp_cur = 0
      let ft_cur = 0
      let fv_cur = 0

      for (let i = 0; i < fill_entries.length; i++) {
        let e = fill_entries[i]
        let gid = e.gid
        let gt0 = tl.geom_tri_starts![gid]
        let gt1 = tl.geom_tri_starts![gid + 1]
        if (gt1 <= gt0)
          continue
        let gfp0 = tl.geom_fill_poly_starts![gid]
        let gfp1 = tl.geom_fill_poly_starts![gid + 1]
        let gfv0 = tl.geom_fill_vert_starts![gid]
        let gfv1 = tl.geom_fill_vert_starts![gid + 1]
        let g_fvc = gfv1 - gfv0
        let fv_base = fv_cur

        for (let fp = gfp0; fp < gfp1; fp++) {
          fill_poly_vert_starts[fp_cur++] = fv_cur
          fv_cur += tl.pool_fill_poly_vert_counts![fp]
        }
        if (g_fvc > 0) {
          fill_positions.set(tl.pool_fill_positions!.subarray(gfv0*2, gfv1*2), fv_base*2)
          if (ee_fill_positions && tl.pool_ee_fill_positions)
            ee_fill_positions.set(tl.pool_ee_fill_positions.subarray(gfv0*2, gfv1*2), fv_base*2)
          let rgba = e.rgba
          let cr = rgba !== 0 ? ((rgba >>> 24) & 255) : fb_r
          let cg = rgba !== 0 ? ((rgba >>> 16) & 255) : fb_g
          let cb = rgba !== 0 ? ((rgba >>> 8) & 255) : fb_b
          let ca = rgba !== 0 ? 255 : 90
          let m0 = e.m0
          let m1 = e.m1
          let m2 = e.m2
          let m3 = e.m3
          let o_end = (fv_base + g_fvc)*4
          for (let o = fv_base*4; o < o_end; o += 4) {
            fill_rgba_u8[o + 0] = cr
            fill_rgba_u8[o + 1] = cg
            fill_rgba_u8[o + 2] = cb
            fill_rgba_u8[o + 3] = ca
            fill_frame_masks[o + 0] = m0
            fill_frame_masks[o + 1] = m1
            fill_frame_masks[o + 2] = m2
            fill_frame_masks[o + 3] = m3
          }
        }
        for (let k = gt0; k < gt1; k++)
          fill_tri_indices[ft_cur++] = tl.pool_tri_indices_local![k] + fv_base
      }
      fill_poly_vert_starts[fp_cur] = fv_cur
    } else {
      //Fill exceeded vertex cap -> abort Tier 0 pool so fill & stroke stay lockstep
      t0_stroke = null
      total_fill_polys = 0
      total_fill_tris = 0
      total_fill_verts = 0
    }
  } else if (tier_has_any[0]) {
    t0_stroke = null
  }

  //Pass 3: build per-tier deduplicated GPU stroke pools for ADM1–ADM3 subadmin tiers
  let any_subadmin_pool = false
  let tier_stroke_pools: Array<DvtlTierStrokePool | null> = [null, null, null, null]
  for (let t = 1; t <= 3; t++) {
    if (!tier_has_any[t] || !tier_seen[t] || !tier_masks[t])
      continue
    let sp = buildTierStrokePool(tl, tier_seen[t]!, tier_masks[t]!, max_verts)
    if (sp) {
      tier_stroke_pools[t] = sp
      any_subadmin_pool = true
    }
  }

  if (!t0_stroke && !any_subadmin_pool)
    return null

  //Return statement
  return {
    equal_earth_fill_positions: ee_fill_positions,
    equal_earth_stroke_positions: t0_stroke ? t0_stroke.equal_earth_stroke_positions : null,
    fill_frame_masks,
    fill_poly_count: total_fill_polys,
    fill_poly_vert_starts,
    fill_positions,
    fill_rgba_u8,
    fill_tri_indices,
    num_frames: tl.num_frames,
    stroke_frame_masks: t0_stroke ? t0_stroke.stroke_frame_masks : new Uint32Array(0),
    stroke_positions: t0_stroke ? t0_stroke.stroke_positions : new Float32Array(0),
    stroke_ring_count: t0_stroke ? t0_stroke.stroke_ring_count : 0,
    stroke_start_indices: t0_stroke ? t0_stroke.stroke_start_indices : new Uint32Array(0),
    tier_stroke_pools: any_subadmin_pool ? tier_stroke_pools : undefined,
  }
}
