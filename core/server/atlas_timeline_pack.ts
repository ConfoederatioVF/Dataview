import {
  DVTL_HEADER_BYTES,
  DVTL_MAGIC,
  DVTL_VERSION,
} from '../framework/atlas/dvsb_timeline_format.ts'
import { normaliseBorderDatasetId } from '../framework/geopng/types.ts'
import { UfDate, type UfDateObject } from '../framework/utils/uf_date.ts'
import { getStateCapitalInfo, type StateCapitalInfo } from './atlas_city_resolver.ts'
import {
  matchSubadminEntitiesIntoScratch,
  wrapScratchView,
} from './atlas_subadmin_matcher.ts'
import {
  ensureSubadminLevelsAsync,
  resolveRequestedLevelSpec,
} from './atlas_subadmin_query.ts'
import {
  type LoadedGeomPage,
  type LoadedSubadminLevel,
  packHexColorUint32,
  registerSubadminStoreClearer,
  resolveNeededPagesAsync,
} from './atlas_subadmin_store.ts'
import { getStateById } from './stadester_metadata.ts'
import { isForegroundIoBusy, waitForBackgroundIoSlotAsync } from './server_io_priority.ts'

export interface AtlasTimelinePackInput {
  background?: boolean
  bbox?: [number, number, number, number]
  dataset: string
  endYear: number
  getFullStateById?: (arg0_sid: number) => any
  getStateById?: (arg0_sid: number) => any
  maxFrames?: number
  minZoomAdm0?: number
  minZoomAdm1?: number
  minZoomAdm2?: number
  minZoomAdm3?: number
  signal?: AbortSignal
  startTs?: number
  startYear: number
  step?: number
  subannual?: boolean
  zoom?: number
}

interface Adm0MetaTemplate {
  fallback_name: string
  has_fill: boolean
  prefix_buf: Buffer
  raw_fallback: any
  suffix_buf: Buffer
}

interface CachedCapitalDyn {
  dyn_base_buf: Buffer
  dyn_with_fill_buf: Buffer
  id: number
  packed_rgba: number
}

interface UniqueGeomEntry {
  gid: number
  li: number
}

interface UniqueMetaEntry {
  adm: number
  adm0_json_buf: Buffer
  eidx: number
  end_y: number
  fill_rgba: number
  kidx: number
  li: number
  pstate_buf: Buffer
  start_y: number
  state_id: number
}

interface FrameMatchRecord {
  day: number
  geom_pool_ids: number[]
  meta_pool_ids: number[]
  month: number
  timestamp: number
  valid_from_ts: number
  valid_until_ts: number
  year: number
}

let EMPTY_BUF = Buffer.alloc(0)
let MAX_CAP_DYN_CACHE_ENTRIES = 4096
let MAX_TIMELINE_FRAMES = 128
let MAX_TIMELINE_PACK_CACHE_BYTES = 256*1024*1024
let MAX_TIMELINE_PACK_CACHE_ENTRIES = 48

let adm0_meta_template_cache = new WeakMap<LoadedSubadminLevel, Array<Adm0MetaTemplate | null | undefined>>()
let cap_dyn_by_sig = new Map<string, CachedCapitalDyn>()
let default_atlas_prewarm_promise: Promise<void> | null = null
let next_cap_dyn_id = 1
let timeline_pack_cache = new Map<string, Buffer>()
let timeline_pack_cache_bytes = 0


let bg_atlas_packs_started = false

/**
 * Clears all cached `DVTL1` Atlas timeline pack Buffers.
 *
 * @returns {void}
 */
export function clearAtlasTimelinePackCache (): void {
  //Function body
  timeline_pack_cache.clear()
  timeline_pack_cache_bytes = 0
  cap_dyn_by_sig.clear()
  default_atlas_prewarm_promise = null
  bg_atlas_packs_started = false
}

registerSubadminStoreClearer(() => {
  clearAtlasTimelinePackCache()
})


/**
 * Reads a cached `DVTL1` timeline pack Buffer and refreshes LRU recency.
 *
 * @param {string} arg0_key
 *
 * @returns {Buffer | undefined}
 */
export function getCachedAtlasTimelinePack (arg0_key: string): Buffer | undefined {
  //Convert from parameters
  let key = arg0_key

  //Declare local instance variables
  let hit = timeline_pack_cache.get(key)

  //Guard clauses
  if (!hit)
    return undefined

  //Function body
  timeline_pack_cache.delete(key)
  timeline_pack_cache.set(key, hit)

  //Return statement
  return hit
}


/**
 * Inserts a packed `DVTL1` Buffer into the bounded RAM LRU cache.
 *
 * @param {string} arg0_key
 * @param {Buffer} arg1_buf
 *
 * @returns {void}
 */
function putAtlasTimelinePackCache (arg0_key: string, arg1_buf: Buffer): void {
  //Convert from parameters
  let buf = arg1_buf
  let key = arg0_key

  //Guard clauses
  if (buf.byteLength > 64*1024*1024)
    return

  //Function body
  let prev = timeline_pack_cache.get(key)
  if (prev) {
    timeline_pack_cache_bytes = Math.max(0, timeline_pack_cache_bytes - prev.byteLength)
    timeline_pack_cache.delete(key)
  }

  for (; timeline_pack_cache.size >= MAX_TIMELINE_PACK_CACHE_ENTRIES ||
    (timeline_pack_cache.size > 0 && (timeline_pack_cache_bytes + buf.byteLength) > MAX_TIMELINE_PACK_CACHE_BYTES);) {
    let oldest = timeline_pack_cache.keys().next().value
    if (oldest === undefined)
      break
    let ev = timeline_pack_cache.get(oldest)!
    timeline_pack_cache_bytes = Math.max(0, timeline_pack_cache_bytes - ev.byteLength)
    timeline_pack_cache.delete(oldest)
  }

  timeline_pack_cache.set(key, buf)
  timeline_pack_cache_bytes += buf.byteLength
}


/**
 * Builds canonical cache key for a `DVTL1` timeline pack request.
 *
 * @param {AtlasTimelinePackInput} arg0_opts
 * @param {number} arg1_lod
 *
 * @returns {string}
 */
export function buildAtlasTimelinePackKey (arg0_opts: AtlasTimelinePackInput, arg1_lod: number): string {
  //Convert from parameters
  let lod = arg1_lod
  let opts = arg0_opts

  //Declare local instance variables
  let bbox_tag = opts.bbox ? opts.bbox.join(',') : ''
  let ds = normaliseBorderDatasetId(opts.dataset, 'defacto_borders')
  let m_tag = (ds === 'adm_unified_borders' || ds === 'subadmin_borders')
    ? `:${opts.minZoomAdm0 ?? 0},${opts.minZoomAdm1 ?? 0},${opts.minZoomAdm2 ?? 3.5},${opts.minZoomAdm3 ?? 6}`
    : ''
  let step = Math.max(1, Math.min(200, Math.round(opts.step ?? 1)))

  //Return statement
  if (opts.subannual) {
    let mf = Math.max(1, Math.min(MAX_TIMELINE_FRAMES, Math.round(opts.maxFrames ?? MAX_TIMELINE_FRAMES)))
    let st = (typeof opts.startTs === 'number' && Number.isFinite(opts.startTs)) ? Math.round(opts.startTs) : opts.startYear
    return `${ds}:l${lod}${m_tag}:sub:${st}:${opts.endYear}:m${mf}:${bbox_tag}`
  }
  return `${ds}:l${lod}${m_tag}:${opts.startYear}:${opts.endYear}:${step}:${bbox_tag}`
}


/**
 * Resolves cached UTF-8 property fragments and unique integer identity for one `StateCapitalInfo` object.
 *
 * @param {StateCapitalInfo} arg0_cap
 *
 * @returns {CachedCapitalDyn}
 */
function getCachedCapitalDyn (arg0_cap: StateCapitalInfo): CachedCapitalDyn {
  //Convert from parameters
  let cap = arg0_cap

  //Declare local instance variables
  let coord_sig = cap.cap_coords ? `${cap.cap_coords[0]},${cap.cap_coords[1]}` : ''
  let sig = `${cap.is_acapital ? 1 : 0}|${cap.capkey ?? ''}|${cap.capname ?? ''}|${cap.fill_color ?? ''}|${coord_sig}`
  let hit = cap_dyn_by_sig.get(sig)

  //Guard clauses
  if (hit)
    return hit

  if (cap_dyn_by_sig.size >= MAX_CAP_DYN_CACHE_ENTRIES) {
    let oldest_sig = cap_dyn_by_sig.keys().next().value
    if (oldest_sig !== undefined)
      cap_dyn_by_sig.delete(oldest_sig)
  }

  //Function body
  let base = `,"is_acapital":${cap.is_acapital ? 'true' : 'false'}`
  if (cap.cap_coords)
    base += `,"cap_coords":[${cap.cap_coords[0]},${cap.cap_coords[1]}],"caplat":${cap.cap_coords[1]},"caplong":${cap.cap_coords[0]}`
  if (cap.capkey !== undefined)
    base += `,"capkey":${JSON.stringify(cap.capkey)}`
  if (cap.capname !== undefined)
    base += `,"capname":${JSON.stringify(cap.capname)}`

  let dyn_base_buf = Buffer.from(base, 'utf8')
  let dyn_with_fill_buf = dyn_base_buf
  let packed_rgba = 0
  if (cap.fill_color) {
    let fc_j = JSON.stringify(cap.fill_color)
    dyn_with_fill_buf = Buffer.from(`${base},"polygonFill":${fc_j},"fillColor":${fc_j},"fill_color":${fc_j},"color":${fc_j}`, 'utf8')
    packed_rgba = packHexColorUint32(cap.fill_color)
  }

  let built: CachedCapitalDyn = {
    dyn_base_buf,
    dyn_with_fill_buf,
    id: next_cap_dyn_id++,
    packed_rgba,
  }
  cap_dyn_by_sig.set(sig, built)

  //Return statement
  return built
}


/**
 * Resolves cached zero-parse prefix/suffix splicing templates for compiled `adm0_*` metadata strings.
 *
 * @param {LoadedSubadminLevel} arg0_lvl
 * @param {number} arg1_kidx
 *
 * @returns {Adm0MetaTemplate | null}
 */
function getAdm0MetaTemplateCached (arg0_lvl: LoadedSubadminLevel, arg1_kidx: number): Adm0MetaTemplate | null {
  //Convert from parameters
  let kidx = arg1_kidx
  let lvl = arg0_lvl

  //Function body
  let arr = adm0_meta_template_cache.get(lvl)
  if (!arr) {
    arr = new Array(lvl.kf_sym_str_idx.length)
    adm0_meta_template_cache.set(lvl, arr)
  }
  let cached = arr[kidx]
  if (cached !== undefined)
    return cached

  let si = lvl.kf_sym_str_idx[kidx]
  let raw = lvl.str_bytes.toString('utf8', lvl.str_offsets[si], lvl.str_offsets[si + 1])
  if (!raw) {
    arr[kidx] = null
    return null
  }

  let split_idx = raw.lastIndexOf('},"raw_id":')
  if (split_idx > 0) {
    let tpl: Adm0MetaTemplate = {
      fallback_name: '',
      has_fill: raw.includes('"polygonFill":"'),
      prefix_buf: Buffer.from(raw.slice(0, split_idx), 'utf8'),
      raw_fallback: null,
      suffix_buf: Buffer.from(raw.slice(split_idx), 'utf8'),
    }
    arr[kidx] = tpl
    return tpl
  }

  try {
    let parsed = JSON.parse(raw)
    let tpl: Adm0MetaTemplate = {
      fallback_name: String(parsed?.properties?.name || ''),
      has_fill: Boolean(parsed?.properties?.polygonFill),
      prefix_buf: EMPTY_BUF,
      raw_fallback: parsed,
      suffix_buf: EMPTY_BUF,
    }
    arr[kidx] = tpl
    return tpl
  } catch {
    arr[kidx] = null
    return null
  }
}


/**
 * Builds the list of canonical integer years for a timeline window, skipping astronomical year 0.
 *
 * @param {number} arg0_start_year
 * @param {number} arg1_end_year
 * @param {number} arg2_step
 *
 * @returns {number[]}
 */
function buildTimelineYearList (arg0_start_year: number, arg1_end_year: number, arg2_step: number): number[] {
  //Convert from parameters
  let end_y = Math.max(-10000, Math.min(2026, Math.floor(arg1_end_year)))
  let start_y = Math.max(-10000, Math.min(2026, Math.floor(arg0_start_year)))
  let step = Math.max(1, Math.min(200, Math.round(arg2_step)))

  //Guard clauses
  if (end_y < start_y) {
    let tmp = start_y
    start_y = end_y
    end_y = tmp
  }

  //Declare local instance variables
  let years: number[] = []

  //Function body
  for (let y = start_y; y <= end_y && years.length < MAX_TIMELINE_FRAMES; y += step) {
    let adj = (y === 0) ? 1 : y
    if (years.length === 0 || years[years.length - 1] !== adj)
      years.push(adj)
  }
  if (years.length > 0 && years[years.length - 1] < end_y && years.length < MAX_TIMELINE_FRAMES) {
    let last_y = (end_y === 0) ? 1 : end_y
    if (years[years.length - 1] !== last_y)
      years.push(last_y)
  }

  //Return statement
  return years
}


let inflight_atlas_packs = new Map<string, Promise<Buffer | null>>()

/**
 * Assembles a deduplicated `DVTL1` binary timeline pack across `[startYear..endYear]` directly from compiled DVSB v3/v2 archives.
 *
 * @param {AtlasTimelinePackInput} arg0_opts
 *
 * @returns {Promise<Buffer | null>}
 */
export async function buildAtlasTimelinePackAsync (arg0_opts: AtlasTimelinePackInput): Promise<Buffer | null> {
  //Convert from parameters
  let opts = arg0_opts

  //Declare local instance variables
  let bbox = opts.bbox
  let dataset = normaliseBorderDatasetId(opts.dataset, 'defacto_borders')
  let step = Math.max(1, Math.min(200, Math.round(opts.step ?? 1)))
  let zoom = opts.zoom ?? 0

  //Function body
  let spec = resolveRequestedLevelSpec({
    bbox,
    dataset,
    minZoomAdm0: opts.minZoomAdm0,
    minZoomAdm1: opts.minZoomAdm1,
    minZoomAdm2: opts.minZoomAdm2,
    minZoomAdm3: opts.minZoomAdm3,
    zoom,
  })
  if (spec.level_names.length === 0 || (spec.include_adm0 && !spec.adm0_compiled_in_v3))
    return null

  let cache_key = buildAtlasTimelinePackKey(opts, spec.lod_idx)
  let cached = getCachedAtlasTimelinePack(cache_key)
  if (cached)
    return cached

  let existing_inflight = inflight_atlas_packs.get(cache_key)
  if (existing_inflight)
    return existing_inflight

  let shared_promise = buildAtlasTimelinePackUncachedAsync(
    opts.background ? opts : { ...opts, signal: undefined },
    spec,
    cache_key,
    step
  ).finally(() => {
    if (inflight_atlas_packs.get(cache_key) === shared_promise)
      inflight_atlas_packs.delete(cache_key)
  })
  inflight_atlas_packs.set(cache_key, shared_promise)

  //Return statement
  return shared_promise
}


/**
 * Internal uncached assembler for a deduplicated `DVTL1` binary timeline pack.
 *
 * @param {AtlasTimelinePackInput} arg0_opts
 * @param {any} arg1_spec
 * @param {string} arg2_cache_key
 * @param {number} arg3_step
 *
 * @returns {Promise<Buffer | null>}
 */
async function buildAtlasTimelinePackUncachedAsync (
  arg0_opts: AtlasTimelinePackInput,
  arg1_spec: any,
  arg2_cache_key: string,
  arg3_step: number
): Promise<Buffer | null> {
  //Convert from parameters
  let cache_key = arg2_cache_key
  let opts = arg0_opts
  let spec = arg1_spec
  let step = arg3_step

  //Declare local instance variables
  let bbox = opts.bbox
  let get_full_state_by_id = opts.getFullStateById || getStateById
  let get_state_by_id = opts.getStateById || getStateById

  //Function body

  let { levels, max_per_level } = await ensureSubadminLevelsAsync(spec.level_names, spec.max_per_level)
  if (levels.length === 0 || opts.signal?.aborted)
    return null

  let is_subannual = Boolean(opts.subannual)
  let years = is_subannual ? [] : buildTimelineYearList(opts.startYear, opts.endYear, step)
  if (!is_subannual && years.length === 0)
    return null

  let lod_idx = spec.lod_idx
  let geom_key_to_pool = new Map<number, number>()
  let unique_geoms: UniqueGeomEntry[] = []
  let meta_key_to_pool = new Map<string, number>()
  let unique_metas: UniqueMetaEntry[] = []
  let frames: FrameMatchRecord[] = []
  let total_frame_refs = 0

  let sub_max_frames = Math.max(1, Math.min(MAX_TIMELINE_FRAMES, Math.round(opts.maxFrames ?? MAX_TIMELINE_FRAMES)))
  let sub_cur_ts = (typeof opts.startTs === 'number' && Number.isFinite(opts.startTs))
    ? opts.startTs
    : UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year: opts.startYear })
  let sub_end_ts = UfDate.getTimestamp({ day: 31, hour: 23, minute: 59, month: 12, year: Math.max(-10000, Math.min(2026, Math.floor(opts.endYear))) })
  let max_iter = is_subannual ? sub_max_frames : years.length

  //Pass 1: match all target keyframes against resident metadata & deduplicate geometries + metadata
  for (let fi = 0; fi < max_iter; fi++) {
    if (opts.signal?.aborted)
      return null
    if (is_subannual && (!Number.isFinite(sub_cur_ts) || sub_cur_ts > sub_end_ts))
      break
    if (fi > 0) {
      if (opts.background && isForegroundIoBusy())
        await waitForBackgroundIoSlotAsync({ should_abort: () => Boolean(opts.signal?.aborted) })
      else if ((fi & 3) === 0 && max_iter > 8)
        await new Promise<void>((arg0_r) => setImmediate(arg0_r))
    }
    if (opts.signal?.aborted)
      return null

    let date_obj: UfDateObject
    let ts: number
    let yr: number
    if (is_subannual) {
      ts = sub_cur_ts
      let conv = UfDate.convertTimestampToDate(ts)
      yr = conv.year === 0 ? 1 : conv.year
      date_obj = { day: conv.day, hour: 0, minute: 0, month: conv.month, year: yr }
    } else {
      yr = years[fi]
      date_obj = { day: 1, hour: 0, minute: 0, month: 1, year: yr }
      ts = UfDate.getTimestamp(date_obj)
    }
    let summary = matchSubadminEntitiesIntoScratch(levels, ts, bbox, max_per_level, get_state_by_id)
    let snap = wrapScratchView(summary)

    let f_cnt = snap.f_cnt
    let g_ids: number[] = new Array(f_cnt)
    let m_ids: number[] = new Array(f_cnt)
    let has_adm0 = false

    for (let i = 0; i < f_cnt; i++) {
      let li = snap.lvl_idx[i]
      let lvl = levels[li]
      let gid = snap.geom_id[i]
      let eidx = snap.ent_idx[i]
      let kidx = snap.kf_idx[i]
      let adm = snap.adm[i]
      let st_id = snap.state_id[i]
      let base_rgba = snap.fill_rgba[i]

      let g_key = (li*16777216) + gid
      let g_pool_idx = geom_key_to_pool.get(g_key)
      if (g_pool_idx === undefined) {
        g_pool_idx = unique_geoms.length
        geom_key_to_pool.set(g_key, g_pool_idx)
        unique_geoms.push({ gid, li })
      }
      g_ids[i] = g_pool_idx

      let cap_id = 0
      let cap_dyn: CachedCapitalDyn | null = null
      let cap_info: StateCapitalInfo | null = null
      if (adm === 0) {
        has_adm0 = true
        let n_si = lvl.kf_name_str_idx[kidx]
        let feat_name = lvl.str_bytes.toString('utf8', lvl.str_offsets[n_si], lvl.str_offsets[n_si + 1])
        cap_info = getStateCapitalInfo(st_id, yr, feat_name, get_full_state_by_id, lvl.level === 'adm0_defacto')
        cap_dyn = getCachedCapitalDyn(cap_info)
        cap_id = cap_dyn.id
      }

      let m_key = `${li}:${kidx}:${cap_id}`
      let m_pool_idx = meta_key_to_pool.get(m_key)
      if (m_pool_idx === undefined) {
        m_pool_idx = unique_metas.length
        meta_key_to_pool.set(m_key, m_pool_idx)
        let eff_rgba = (adm === 0 && base_rgba === 0 && cap_dyn && cap_dyn.packed_rgba !== 0)
          ? cap_dyn.packed_rgba
          : base_rgba
        let adm0_json_buf = EMPTY_BUF
        if (adm === 0 && cap_info && cap_dyn) {
          let tpl = getAdm0MetaTemplateCached(lvl, kidx)
          if (tpl && tpl.prefix_buf.length > 0) {
            let dyn_buf = (!tpl.has_fill && cap_info.fill_color) ? cap_dyn.dyn_with_fill_buf : cap_dyn.dyn_base_buf
            adm0_json_buf = Buffer.concat([tpl.prefix_buf, dyn_buf, tpl.suffix_buf])
          } else {
            let base_props = tpl?.raw_fallback?.properties ? { ...tpl.raw_fallback.properties } : { adm_level: 0, is_subadmin: false }
            base_props.cap_coords = cap_info.cap_coords
            base_props.capkey = cap_info.capkey
            base_props.caplat = cap_info.cap_coords ? cap_info.cap_coords[1] : undefined
            base_props.caplong = cap_info.cap_coords ? cap_info.cap_coords[0] : undefined
            base_props.capname = cap_info.capname
            base_props.is_acapital = cap_info.is_acapital
            if (!base_props.polygonFill && cap_info.fill_color) {
              base_props.polygonFill = cap_info.fill_color
              base_props.fillColor = base_props.fillColor || cap_info.fill_color
              base_props.fill_color = base_props.fill_color || cap_info.fill_color
              base_props.color = base_props.color || cap_info.fill_color
            }
            adm0_json_buf = Buffer.from(JSON.stringify({ properties: base_props, raw_id: tpl?.raw_fallback?.raw_id }), 'utf8')
          }
        }
        unique_metas.push({
          adm,
          adm0_json_buf,
          eidx,
          end_y: Math.max(-32768, Math.min(32767, snap.end_y[i])),
          fill_rgba: eff_rgba,
          kidx,
          li,
          pstate_buf: snap.pstate_buf[i],
          start_y: Math.max(-32768, Math.min(32767, snap.start_y[i])),
          state_id: st_id,
        })
      }
      m_ids[i] = m_pool_idx
    }

    let out_valid_from = snap.valid_from_ts
    let out_valid_until = snap.valid_until_ts
    if (has_adm0) {
      let year_start_ts = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year: yr })
      let next_yr = (yr === -1) ? 1 : (yr + 1)
      let next_year_ts = UfDate.getTimestamp({ day: 1, hour: 0, minute: 0, month: 1, year: next_yr })
      out_valid_from = Math.max(out_valid_from, is_subannual ? year_start_ts : ts)
      out_valid_until = Math.min(out_valid_until, next_year_ts)
      if (out_valid_until <= ts)
        out_valid_until = ts + 1440
    } else if (is_subannual && (!Number.isFinite(out_valid_until) || out_valid_until <= ts)) {
      out_valid_until = ts + 1440
    }

    //Sub-annual playback queries midnight-aligned daily timestamps (00:00); snap any intra-day
    //expiration (e.g. 23:59) up to the next midnight (00:00) so 1-minute phantom slices never
    //collide with the day's primary 00:00 cache key or deadlock the readiness barrier.
    if (is_subannual && Number.isFinite(out_valid_until) && out_valid_until > ts) {
      let conv_u = UfDate.convertTimestampToDate(out_valid_until)
      if (conv_u.hour !== 0 || conv_u.minute !== 0) {
        let u_yr = conv_u.year === 0 ? 1 : conv_u.year
        let day_midnight_u = UfDate.getTimestamp({ day: conv_u.day, hour: 0, minute: 0, month: conv_u.month, year: u_yr })
        out_valid_until = Math.max(ts + 1440, day_midnight_u + 1440)
      }
    }

    frames.push({
      day: date_obj.day,
      geom_pool_ids: g_ids,
      meta_pool_ids: m_ids,
      month: date_obj.month,
      timestamp: ts,
      valid_from_ts: out_valid_from,
      valid_until_ts: out_valid_until,
      year: yr,
    })
    total_frame_refs += f_cnt
    if (is_subannual) {
      if (!Number.isFinite(out_valid_until) || out_valid_until <= ts)
        break
      sub_cur_ts = out_valid_until
    }
  }
  if (frames.length === 0)
    return null

  //Pass 2: resolve any non-resident geometry pages across all unique geometries in one batch
  let page_maps: Array<Map<number, LoadedGeomPage>> = levels.map(() => new Map())
  let needed_pages_by_level: Array<Set<number>> = levels.map(() => new Set())
  let total_geom_polys = 0
  let total_geom_rings = 0
  let total_geom_verts = 0
  let total_pos_delta_bytes = 0
  let total_fill_polys = 0
  let total_fill_verts = 0
  let total_fill_delta_bytes = 0
  let total_tri_indices = 0

  for (let u = 0; u < unique_geoms.length; u++) {
    let ug = unique_geoms[u]
    let lvl = levels[ug.li]
    let arch = lvl.geom_archives[lod_idx] || lvl.geom_archives[lvl.geom_archives.length - 1]
    let gid = ug.gid
    let pid = arch.geom_page_id[gid]
    let resident = arch.resident_pages ? arch.resident_pages[pid] : arch.loaded_pages[pid]
    if (resident)
      page_maps[ug.li].set(pid, resident)
    else
      needed_pages_by_level[ug.li].add(pid)

    total_geom_polys += arch.geom_poly_count[gid]
    total_geom_rings += arch.geom_ring_count[gid]
    total_geom_verts += arch.geom_vert_count[gid]
    total_pos_delta_bytes += arch.geom_delta_bytes[gid]
    if (lvl.adm_num === 0 && arch.geom_tri_count.length > 0) {
      let tc = arch.geom_tri_count[gid]
      if (tc > 0) {
        total_fill_polys += arch.geom_fill_poly_count[gid]
        total_fill_verts += arch.geom_fill_vert_count[gid]
        total_fill_delta_bytes += arch.geom_fill_delta_bytes[gid]
        total_tri_indices += tc
      }
    }
  }

  let any_missing_pages = needed_pages_by_level.some((arg0_s) => arg0_s.size > 0)
  if (any_missing_pages && unique_geoms.length > 0) {
    let u_lvl_idxs = new Uint8Array(unique_geoms.length)
    let u_geom_ids = new Uint32Array(unique_geoms.length)
    for (let u = 0; u < unique_geoms.length; u++) {
      u_lvl_idxs[u] = unique_geoms[u].li
      u_geom_ids[u] = unique_geoms[u].gid
    }
    let resolved_maps = await resolveNeededPagesAsync(
      levels,
      lod_idx as 0 | 1 | 2 | 3,
      u_lvl_idxs,
      u_geom_ids,
      unique_geoms.length,
      opts.signal
    )
    for (let li = 0; li < resolved_maps.length; li++) {
      let rmap = resolved_maps[li]
      let pmap = page_maps[li]
      rmap.forEach((arg0_page, arg1_pid) => pmap.set(arg1_pid, arg0_page))
    }
  }
  if (opts.signal?.aborted)
    return null

  let total_str_bytes = 0
  let total_adm0_meta_bytes = 0
  for (let m = 0; m < unique_metas.length; m++) {
    let um = unique_metas[m]
    let lvl = levels[um.li]
    let so = lvl.str_offsets
    let id_si = lvl.ent_id_str_idx[um.eidx]
    let n_si = lvl.kf_name_str_idx[um.kidx]
    let en_si = lvl.kf_endonym_str_idx[um.kidx]
    total_str_bytes +=
      (so[id_si + 1] - so[id_si]) +
      (so[n_si + 1] - so[n_si]) +
      (so[en_si + 1] - so[en_si]) +
      um.pstate_buf.length
    total_adm0_meta_bytes += um.adm0_json_buf.length
  }

  let num_frames = frames.length
  let num_geoms = unique_geoms.length
  let num_metas = unique_metas.length
  let has_tri = total_tri_indices > 0 && total_fill_verts > 0 && total_fill_polys > 0

  //Compute exact byte size matching `parseDvtlTimelinePacket` layout
  let aligned_pos_delta = (total_pos_delta_bytes + 3) & ~3
  let aligned_fill_delta = has_tri ? ((total_fill_delta_bytes + 3) & ~3) : 0
  let aligned_meta_adm = (num_metas + 3) & ~3
  let aligned_meta_sy = (num_metas*2 + 3) & ~3
  let aligned_meta_ey = (num_metas*2 + 3) & ~3
  let aligned_str_bytes = (total_str_bytes + 3) & ~3
  let aligned_adm0_bytes = (total_adm0_meta_bytes + 3) & ~3

  let sz = DVTL_HEADER_BYTES
  sz += (num_geoms + 1)*4*3 + num_geoms*16 + total_geom_polys*4 + total_geom_rings*4 + aligned_pos_delta
  if (has_tri)
    sz += (num_geoms + 1)*4*3 + total_fill_polys*4 + aligned_fill_delta + total_tri_indices*4
  sz += aligned_meta_adm + num_metas*4 + aligned_meta_sy + aligned_meta_ey + num_metas*4
  sz += (num_metas*4 + 1)*4 + aligned_str_bytes + (num_metas + 1)*4 + aligned_adm0_bytes
  sz += num_frames*4*3
  sz = (sz + 7) & ~7
  sz += num_frames*8*3 + (num_frames + 1)*4 + total_frame_refs*4*2

  let out = Buffer.allocUnsafeSlow(sz)
  out.writeUInt32LE(DVTL_MAGIC, 0)
  out.writeUInt32LE(DVTL_VERSION, 4)
  out.writeUInt32LE(lod_idx, 8)
  out.writeInt32LE(frames[0].year, 12)
  out.writeInt32LE(frames[frames.length - 1].year, 16)
  out.writeInt32LE(step, 20)
  out.writeInt32LE(-3500, 24)
  out.writeInt32LE(2026, 28)
  out.writeUInt32LE(num_frames, 32)
  out.writeUInt32LE(num_geoms, 36)
  out.writeUInt32LE(num_metas, 40)
  out.writeUInt32LE(total_geom_polys, 44)
  out.writeUInt32LE(total_geom_rings, 48)
  out.writeUInt32LE(total_geom_verts, 52)
  out.writeUInt32LE(total_pos_delta_bytes, 56)
  out.writeUInt32LE(has_tri ? total_fill_polys : 0, 60)
  out.writeUInt32LE(has_tri ? total_fill_verts : 0, 64)
  out.writeUInt32LE(has_tri ? total_fill_delta_bytes : 0, 68)
  out.writeUInt32LE(has_tri ? total_tri_indices : 0, 72)
  out.writeUInt32LE(total_str_bytes, 76)
  out.writeUInt32LE(total_adm0_meta_bytes, 80)
  out.writeUInt32LE(total_frame_refs, 84)
  out.writeUInt32LE(has_tri ? 1 : 0, 88)
  out.writeUInt32LE(0, 92)

  let ab = out.buffer
  let bo = out.byteOffset
  let off = DVTL_HEADER_BYTES

  //Section 1 views
  let g_poly_starts = new Uint32Array(ab, bo + off, num_geoms + 1); off += (num_geoms + 1)*4
  let g_ring_starts = new Uint32Array(ab, bo + off, num_geoms + 1); off += (num_geoms + 1)*4
  let g_vert_starts = new Uint32Array(ab, bo + off, num_geoms + 1); off += (num_geoms + 1)*4
  let g_bbox = new Float32Array(ab, bo + off, num_geoms*4); off += num_geoms*16
  let poly_ring_cnts = new Uint32Array(ab, bo + off, total_geom_polys); off += total_geom_polys*4
  let ring_vert_cnts = new Uint32Array(ab, bo + off, total_geom_rings); off += total_geom_rings*4
  let pos_delta_start = off
  if (aligned_pos_delta > total_pos_delta_bytes)
    out.fill(0, pos_delta_start + total_pos_delta_bytes, pos_delta_start + aligned_pos_delta)
  off += aligned_pos_delta

  let g_fpoly_starts = has_tri ? new Uint32Array(ab, bo + off, num_geoms + 1) : null
  if (has_tri) off += (num_geoms + 1)*4
  let g_fvert_starts = has_tri ? new Uint32Array(ab, bo + off, num_geoms + 1) : null
  if (has_tri) off += (num_geoms + 1)*4
  let g_tri_starts = has_tri ? new Uint32Array(ab, bo + off, num_geoms + 1) : null
  if (has_tri) off += (num_geoms + 1)*4
  let fpoly_vert_cnts = has_tri ? new Uint32Array(ab, bo + off, total_fill_polys) : null
  if (has_tri) off += total_fill_polys*4
  let fill_delta_start = off
  if (has_tri && aligned_fill_delta > total_fill_delta_bytes)
    out.fill(0, fill_delta_start + total_fill_delta_bytes, fill_delta_start + aligned_fill_delta)
  if (has_tri) off += aligned_fill_delta
  let tri_local_out = has_tri ? new Uint32Array(ab, bo + off, total_tri_indices) : null
  if (has_tri) off += total_tri_indices*4

  //Write Section 1
  let gp_cur = 0
  let gr_cur = 0
  let gv_cur = 0
  let pd_cur = 0
  let gfp_cur = 0
  let gfv_cur = 0
  let fd_cur = 0
  let gt_cur = 0

  for (let u = 0; u < num_geoms; u++) {
    let ug = unique_geoms[u]
    let lvl = levels[ug.li]
    let arch = lvl.geom_archives[lod_idx] || lvl.geom_archives[lvl.geom_archives.length - 1]
    let gid = ug.gid
    let pid = arch.geom_page_id[gid]
    let page = page_maps[ug.li].get(pid) || arch.loaded_pages[pid]!
    let word_off = arch.geom_page_off[gid] >>> 2
    let pc = arch.geom_poly_count[gid]
    let rc = arch.geom_ring_count[gid]
    let vc = arch.geom_vert_count[gid]
    let d_bytes = arch.geom_delta_bytes[gid]
    let page_u32 = page.u32

    g_poly_starts[u] = gp_cur
    g_ring_starts[u] = gr_cur
    g_vert_starts[u] = gv_cur
    g_bbox[u*4 + 0] = arch.geom_bbox[gid*4 + 0]
    g_bbox[u*4 + 1] = arch.geom_bbox[gid*4 + 1]
    g_bbox[u*4 + 2] = arch.geom_bbox[gid*4 + 2]
    g_bbox[u*4 + 3] = arch.geom_bbox[gid*4 + 3]

    for (let p = 0; p < pc; p++)
      poly_ring_cnts[gp_cur++] = page_u32[word_off + p]
    let r_word = word_off + pc
    for (let r = 0; r < rc; r++)
      ring_vert_cnts[gr_cur++] = page_u32[r_word + r]
    gv_cur += vc

    if (d_bytes > 0) {
      let src_b = (r_word + rc) << 2
      page.buf.copy(out, pos_delta_start + pd_cur, src_b, src_b + d_bytes)
      pd_cur += d_bytes
    }

    if (has_tri) {
      g_fpoly_starts![u] = gfp_cur
      g_fvert_starts![u] = gfv_cur
      g_tri_starts![u] = gt_cur
      if (lvl.adm_num === 0 && arch.geom_tri_count.length > 0) {
        let tc = arch.geom_tri_count[gid]
        if (tc > 0) {
          let f_pc = arch.geom_fill_poly_count[gid]
          let f_vc = arch.geom_fill_vert_count[gid]
          let f_d_bytes = arch.geom_fill_delta_bytes[gid]
          let after_ring_word = word_off + pc + rc + (((d_bytes + 3) & ~3) >>> 2)
          for (let fp = 0; fp < f_pc; fp++)
            fpoly_vert_cnts![gfp_cur++] = page_u32[after_ring_word + fp]
          gfv_cur += f_vc
          let f_delta_word = after_ring_word + f_pc
          if (f_d_bytes > 0) {
            let src_fb = f_delta_word << 2
            page.buf.copy(out, fill_delta_start + fd_cur, src_fb, src_fb + f_d_bytes)
            fd_cur += f_d_bytes
          }
          let tri_word = f_delta_word + (((f_d_bytes + 3) & ~3) >>> 2)
          if (f_vc <= 65535) {
            let u16_off = tri_word << 1
            let p_u16 = page.u16
            for (let k = 0; k < tc; k++)
              tri_local_out![gt_cur++] = p_u16[u16_off + k]
          } else {
            for (let k = 0; k < tc; k++)
              tri_local_out![gt_cur++] = page_u32[tri_word + k]
          }
        }
      }
    }
  }
  g_poly_starts[num_geoms] = gp_cur
  g_ring_starts[num_geoms] = gr_cur
  g_vert_starts[num_geoms] = gv_cur
  if (has_tri) {
    g_fpoly_starts![num_geoms] = gfp_cur
    g_fvert_starts![num_geoms] = gfv_cur
    g_tri_starts![num_geoms] = gt_cur
  }

  //Section 2: Unique feature metadata pool
  let m_adms = new Uint8Array(ab, bo + off, num_metas)
  if (aligned_meta_adm > num_metas) out.fill(0, off + num_metas, off + aligned_meta_adm)
  off += aligned_meta_adm
  let m_states = new Int32Array(ab, bo + off, num_metas); off += num_metas*4
  let m_start_ys = new Int16Array(ab, bo + off, num_metas)
  if (aligned_meta_sy > num_metas*2) out.fill(0, off + num_metas*2, off + aligned_meta_sy)
  off += aligned_meta_sy
  let m_end_ys = new Int16Array(ab, bo + off, num_metas)
  if (aligned_meta_ey > num_metas*2) out.fill(0, off + num_metas*2, off + aligned_meta_ey)
  off += aligned_meta_ey
  let m_rgbas = new Uint32Array(ab, bo + off, num_metas); off += num_metas*4
  let m_str_offs = new Uint32Array(ab, bo + off, num_metas*4 + 1); off += (num_metas*4 + 1)*4
  let m_str_start = off
  if (aligned_str_bytes > total_str_bytes) out.fill(0, m_str_start + total_str_bytes, m_str_start + aligned_str_bytes)
  off += aligned_str_bytes
  let m_adm0_offs = new Uint32Array(ab, bo + off, num_metas + 1); off += (num_metas + 1)*4
  let m_adm0_start = off
  if (aligned_adm0_bytes > total_adm0_meta_bytes) out.fill(0, m_adm0_start + total_adm0_meta_bytes, m_adm0_start + aligned_adm0_bytes)
  off += aligned_adm0_bytes

  let str_rel = 0
  let so_cur = 0
  let adm0_rel = 0
  for (let m = 0; m < num_metas; m++) {
    let um = unique_metas[m]
    let lvl = levels[um.li]
    let src_s = lvl.str_bytes
    let src_so = lvl.str_offsets
    let id_si = lvl.ent_id_str_idx[um.eidx]
    let n_si = lvl.kf_name_str_idx[um.kidx]
    let en_si = lvl.kf_endonym_str_idx[um.kidx]

    m_adms[m] = um.adm
    m_states[m] = um.state_id
    m_start_ys[m] = um.start_y
    m_end_ys[m] = um.end_y
    m_rgbas[m] = um.fill_rgba

    m_str_offs[so_cur++] = str_rel
    let id_len = src_so[id_si + 1] - src_so[id_si]
    if (id_len > 0) { src_s.copy(out, m_str_start + str_rel, src_so[id_si], src_so[id_si + 1]); str_rel += id_len }

    m_str_offs[so_cur++] = str_rel
    let n_len = src_so[n_si + 1] - src_so[n_si]
    if (n_len > 0) { src_s.copy(out, m_str_start + str_rel, src_so[n_si], src_so[n_si + 1]); str_rel += n_len }

    m_str_offs[so_cur++] = str_rel
    let en_len = src_so[en_si + 1] - src_so[en_si]
    if (en_len > 0) { src_s.copy(out, m_str_start + str_rel, src_so[en_si], src_so[en_si + 1]); str_rel += en_len }

    m_str_offs[so_cur++] = str_rel
    if (um.pstate_buf.length > 0) { um.pstate_buf.copy(out, m_str_start + str_rel); str_rel += um.pstate_buf.length }

    m_adm0_offs[m] = adm0_rel
    if (um.adm0_json_buf.length > 0) {
      um.adm0_json_buf.copy(out, m_adm0_start + adm0_rel)
      adm0_rel += um.adm0_json_buf.length
    }
  }
  m_str_offs[so_cur] = str_rel
  m_adm0_offs[num_metas] = adm0_rel

  //Section 3: Per-frame manifest
  let f_years = new Int32Array(ab, bo + off, num_frames); off += num_frames*4
  let f_months = new Int32Array(ab, bo + off, num_frames); off += num_frames*4
  let f_days = new Int32Array(ab, bo + off, num_frames); off += num_frames*4
  let next_off_8 = (off + 7) & ~7
  if (next_off_8 > off)
    out.fill(0, off, next_off_8)
  off = next_off_8
  let f_ts = new Float64Array(ab, bo + off, num_frames); off += num_frames*8
  let f_vf = new Float64Array(ab, bo + off, num_frames); off += num_frames*8
  let f_vu = new Float64Array(ab, bo + off, num_frames); off += num_frames*8
  let f_ref_starts = new Uint32Array(ab, bo + off, num_frames + 1); off += (num_frames + 1)*4
  let ref_m_out = new Uint32Array(ab, bo + off, total_frame_refs); off += total_frame_refs*4
  let ref_g_out = new Uint32Array(ab, bo + off, total_frame_refs)

  let ref_cur = 0
  for (let fi = 0; fi < num_frames; fi++) {
    let fr = frames[fi]
    f_years[fi] = fr.year
    f_months[fi] = fr.month
    f_days[fi] = fr.day
    f_ts[fi] = fr.timestamp
    f_vf[fi] = fr.valid_from_ts
    f_vu[fi] = fr.valid_until_ts
    f_ref_starts[fi] = ref_cur
    let n_r = fr.geom_pool_ids.length
    for (let i = 0; i < n_r; i++) {
      ref_m_out[ref_cur] = fr.meta_pool_ids[i]
      ref_g_out[ref_cur] = fr.geom_pool_ids[i]
      ref_cur++
    }
  }
  f_ref_starts[num_frames] = ref_cur

  putAtlasTimelinePackCache(cache_key, out)

  //Return statement
  return out
}


/**
 * Non-blockingly prewarms the default global `defacto_borders` `1950..2025` LOD0 `DVTL1` pack on startup
 * so even a cold client gets `< 2 ms` server latency on first Play click.
 *
 * @returns {Promise<void>}
 */
/**
 * Background-warms historical & de jure global Atlas timeline buckets cleanly in idle slots.
 *
 * @returns {void}
 */
export function startBackgroundAtlasTimelinePacks (): void {
  if (bg_atlas_packs_started)
    return
  bg_atlas_packs_started = true

  let bg_packs: Array<{ dataset: string; endYear: number; startYear: number; step: number; zoom: number }> = [
    { dataset: 'adm_unified_borders', endYear: 2026, startYear: 1950, step: 1, zoom: 1.5 },
    { dataset: 'defacto_borders', endYear: 1949, startYear: 1870, step: 1, zoom: 0 },
    { dataset: 'adm_unified_borders', endYear: 1949, startYear: 1870, step: 1, zoom: 1.5 },
    { dataset: 'defacto_borders', endYear: 1869, startYear: 1790, step: 1, zoom: 0 },
    { dataset: 'dejure_borders', endYear: 2026, startYear: 1950, step: 1, zoom: 0 },
    { dataset: 'dejure_borders', endYear: 1949, startYear: 1870, step: 1, zoom: 0 },
    { dataset: 'dejure_borders', endYear: 1869, startYear: 1790, step: 1, zoom: 0 },
    { dataset: 'defacto_borders', endYear: 1789, startYear: 1390, step: 5, zoom: 0 },
    { dataset: 'defacto_borders', endYear: 1389, startYear: 1000, step: 5, zoom: 0 },
    { dataset: 'defacto_borders', endYear: 999, startYear: 200, step: 10, zoom: 0 },
    { dataset: 'defacto_borders', endYear: 199, startYear: -600, step: 10, zoom: 0 },
    { dataset: 'defacto_borders', endYear: -601, startYear: -1000, step: 10, zoom: 0 },
    { dataset: 'defacto_borders', endYear: -1001, startYear: -3500, step: 50, zoom: 0 },
    { dataset: 'defacto_borders', endYear: -3501, startYear: -10000, step: 100, zoom: 0 },
  ]
  let runNextBg = (arg0_idx: number) => {
    if (arg0_idx >= bg_packs.length)
      return
    let t = setTimeout(async () => {
      try {
        await waitForBackgroundIoSlotAsync()
        let p = bg_packs[arg0_idx]
        await buildAtlasTimelinePackAsync({
          background: true,
          bbox: [-180, -90, 180, 90],
          dataset: p.dataset,
          endYear: p.endYear,
          startYear: p.startYear,
          step: p.step,
          zoom: p.zoom,
        })
      } catch {}
      runNextBg(arg0_idx + 1)
    }, 30)
    if (typeof t.unref === 'function')
      t.unref()
  }
  runNextBg(0)
}


/**
 * Non-blockingly prewarms the default global `defacto_borders` `1950..2026` LOD0 `DVTL1` pack on startup
 * so even a cold client gets `< 2 ms` server latency on first Play click.
 *
 * @param {{ defer_historical?: boolean }} [arg0_options]
 *
 * @returns {Promise<void>}
 */
export function prewarmDefaultAtlasTimelinePackAsync (arg0_options?: { defer_historical?: boolean }): Promise<void> {
  if (default_atlas_prewarm_promise)
    return default_atlas_prewarm_promise

  let defer_historical = Boolean(arg0_options?.defer_historical)

  //Function body
  default_atlas_prewarm_promise = (async () => {
    try {
      await waitForBackgroundIoSlotAsync()
      await buildAtlasTimelinePackAsync({
        background: true,
        bbox: [-180, -90, 180, 90],
        dataset: 'defacto_borders',
        endYear: 2026,
        startYear: 1950,
        step: 1,
        zoom: 0,
      })

      if (!defer_historical)
        startBackgroundAtlasTimelinePacks()
    } catch {
      //Non-fatal startup prewarm error
    }
  })()

  return default_atlas_prewarm_promise
}
