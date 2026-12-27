import { decodeDeltaInt16ToFloat32 } from '../framework/atlas/dvsb_format.ts'
import { UfDate } from '../framework/utils/uf_date.ts'
import { getStateCapitalInfo } from './atlas_city_resolver.ts'
import type { HistoricalBorderFeature } from './atlas_naissance_loader.ts'
import { matchSubadminEntitiesIntoScratch, snapshotScratchBatch } from './atlas_subadmin_matcher.ts'
import {
  ensureSubadminLevelsAsync,
  resolveRequestedLevelSpec,
  type SubadminBinaryQueryInput,
} from './atlas_subadmin_query.ts'
import { resolveNeededPagesAsync, resolveSubadminCitationsCached } from './atlas_subadmin_store.ts'

/**
 * Reconstructs GeoJSON features directly from compiled subadmin/ADM0 DVSB archives asynchronously
 * (for `.json` route compatibility without parsing legacy `.naissance` files).
 *
 * @param {SubadminBinaryQueryInput} arg0_opts
 *
 * @returns {Promise<HistoricalBorderFeature[]>}
 */
export async function querySubadminGeoJsonV2Async (arg0_opts: SubadminBinaryQueryInput): Promise<HistoricalBorderFeature[]> {
  //Convert from parameters
  let opts = arg0_opts

  //Declare local instance variables
  let { adm0_compiled_in_v3, include_adm0, level_names, lod_idx, max_per_level: raw_max } = resolveRequestedLevelSpec(opts)
  let formatted_date = UfDate.formatDate(opts.dateObj)
  let out: HistoricalBorderFeature[] = []
  let use_external_adm0 = Boolean(include_adm0 && opts.adm0Features)
  let query_level_names = (adm0_compiled_in_v3 && use_external_adm0) ? level_names.slice(1) : level_names
  let query_max = (adm0_compiled_in_v3 && use_external_adm0) ? raw_max.slice(1) : raw_max

  //Function body
  let { levels: levels_to_query, max_per_level } = await ensureSubadminLevelsAsync(query_level_names, query_max)

  if (use_external_adm0 && opts.adm0Features) {
    let bb = opts.bbox
    for (let i = 0; i < opts.adm0Features.length; i++) {
      let f = opts.adm0Features[i]
      if (bb && Array.isArray(f.bbox) && f.bbox.length >= 4) {
        if (f.bbox[2] < bb[0] || f.bbox[0] > bb[2] || f.bbox[3] < bb[1] || f.bbox[1] > bb[3])
          continue
      }
      out.push({
        ...f,
        properties: {
          ...f.properties,
          adm_level: 0,
          is_subadmin: false,
        },
      })
    }
  }

  let match_summary = matchSubadminEntitiesIntoScratch(levels_to_query, opts.ts, opts.bbox, max_per_level, opts.getStateById)
  if (match_summary.f_cnt === 0)
    return out

  let snap = snapshotScratchBatch(match_summary)
  let page_maps = await resolveNeededPagesAsync(levels_to_query, lod_idx, snap.lvl_idx, snap.geom_id, snap.f_cnt, opts.signal)
  for (let i = 0; i < snap.f_cnt; i++) {
    let li = snap.lvl_idx[i]
    let lvl = levels_to_query[li]
    let eidx = snap.ent_idx[i]
    let kidx = snap.kf_idx[i]
    let gid = snap.geom_id[i]
    let arch = lvl.geom_archives[lod_idx] || lvl.geom_archives[lvl.geom_archives.length - 1]
    let pid = arch.geom_page_id[gid]
    let page = page_maps[li].get(pid)!
    let word_off = arch.geom_page_off[gid] >>> 2
    let pc = arch.geom_poly_count[gid]
    let rc = arch.geom_ring_count[gid]
    let vc = arch.geom_vert_count[gid]
    let d_bytes = arch.geom_delta_bytes[gid]

    let r_word = word_off + pc
    let v_i16_start = (r_word + rc) << 1
    let delta_i16 = page.i16.subarray(v_i16_start, v_i16_start + (d_bytes >>> 1))
    let decoded_verts = decodeDeltaInt16ToFloat32(delta_i16, vc)
    let v_cursor = 0

    let polys: number[][][][] = new Array(pc)
    for (let p = 0; p < pc; p++) {
      let num_rings = page.u32[word_off + p]
      let rings: number[][][] = new Array(num_rings)
      for (let r = 0; r < num_rings; r++) {
        let nv = page.u32[r_word++]
        let ring: number[][] = new Array(nv)
        for (let v = 0; v < nv; v++)
          ring[v] = [decoded_verts[v_cursor++], decoded_verts[v_cursor++]]
        rings[r] = ring
      }
      polys[p] = rings
    }

    let geometry: { coordinates: any; type: 'Polygon' | 'MultiPolygon' } = (pc === 1)
      ? { coordinates: polys[0] || [], type: 'Polygon' }
      : { coordinates: polys, type: 'MultiPolygon' }

    let id_si = lvl.ent_id_str_idx[eidx]
    let eid = lvl.str_bytes.toString('utf8', lvl.str_offsets[id_si], lvl.str_offsets[id_si + 1])
    let s_name_idx = lvl.kf_name_str_idx[kidx]
    let s_endo_idx = lvl.kf_endonym_str_idx[kidx]
    let s_src_idx = lvl.kf_source_str_idx[kidx]
    let name = lvl.str_bytes.toString('utf8', lvl.str_offsets[s_name_idx], lvl.str_offsets[s_name_idx + 1]) || eid
    let endonym = lvl.str_bytes.toString('utf8', lvl.str_offsets[s_endo_idx], lvl.str_offsets[s_endo_idx + 1])
    let src_str = lvl.str_bytes.toString('utf8', lvl.str_offsets[s_src_idx], lvl.str_offsets[s_src_idx + 1])
    let st_id = lvl.kf_state_id[kidx] >= 0 ? lvl.kf_state_id[kidx] : undefined
    let start_d = UfDate.convertTimestampToDate(lvl.ent_start_ts[eidx])
    let end_ts = lvl.ent_end_ts[eidx]
    let end_d = end_ts < 999999999990 ? UfDate.convertTimestampToDate(end_ts) : null
    let feat_bbox: [number, number, number, number] = [
      arch.geom_bbox[gid*4 + 0],
      arch.geom_bbox[gid*4 + 1],
      arch.geom_bbox[gid*4 + 2],
      arch.geom_bbox[gid*4 + 3],
    ]

    if (lvl.adm_num === 0) {
      let sym_si = lvl.kf_sym_str_idx[kidx]
      let raw_sym = lvl.str_bytes.toString('utf8', lvl.str_offsets[sym_si], lvl.str_offsets[sym_si + 1])
      let parsed_meta: any = null
      if (raw_sym) {
        try {
          parsed_meta = JSON.parse(raw_sym)
        } catch {}
      }
      let base_props: Record<string, any> = parsed_meta?.properties ? { ...parsed_meta.properties } : {}
      let cap_info = getStateCapitalInfo(st_id, opts.dateObj.year, name, opts.getFullStateById || opts.getStateById, lvl.level === 'adm0_defacto')
      let rgba = lvl.kf_fill_rgba[kidx]
      let fill_hex = (rgba !== 0)
        ? `#${((rgba >>> 24) & 255).toString(16).padStart(2, '0')}${((rgba >>> 16) & 255).toString(16).padStart(2, '0')}${((rgba >>> 8) & 255).toString(16).padStart(2, '0')}`
        : (base_props.polygonFill || cap_info.fill_color)
      out.push({
        bbox: feat_bbox,
        geometry,
        id: parsed_meta?.raw_id || eid,
        properties: {
          ...base_props,
          _sanitized: true,
          adm_level: 0,
          cap_coords: cap_info.cap_coords,
          capkey: cap_info.capkey,
          caplat: cap_info.cap_coords ? cap_info.cap_coords[1] : undefined,
          caplong: cap_info.cap_coords ? cap_info.cap_coords[0] : undefined,
          capname: cap_info.capname,
          color: fill_hex || base_props.color,
          date: formatted_date,
          endDate: end_d ? UfDate.formatDate(end_d) : 'Present',
          endYear: end_d ? end_d.year : 2026,
          fillColor: fill_hex || base_props.fillColor,
          fill_color: fill_hex || base_props.fill_color,
          id: base_props.id ?? eid,
          is_acapital: cap_info.is_acapital,
          is_subadmin: false,
          keyframes: [],
          name,
          polygonFill: fill_hex || base_props.polygonFill,
          startDate: UfDate.formatDate(start_d),
          startYear: start_d.year,
          state_id: st_id ?? base_props.state_id,
        },
        type: 'Feature',
      })
      continue
    }

    let parent_st = (st_id !== undefined && opts.getStateById) ? opts.getStateById(st_id) : null
    out.push({
      bbox: feat_bbox,
      geometry,
      id: eid,
      properties: {
        _sanitized: true,
        adm_level: lvl.adm_num,
        endDate: end_d ? UfDate.formatDate(end_d) : 'Present',
        endYear: end_d ? end_d.year : 2026,
        endonym: endonym || undefined,
        id: eid,
        is_subadmin: true,
        name,
        parent_state_name: parent_st?.name || undefined,
        resolved_sources: resolveSubadminCitationsCached(src_str),
        source: src_str || undefined,
        startDate: UfDate.formatDate(start_d),
        startYear: start_d.year,
        state_id: st_id,
      },
      type: 'Feature',
    })
  }

  //Return statement
  return out
}
