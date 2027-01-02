/**
 * Upstream filesystem signature collection and refresh manifest persistence helpers
 * for automatic Graph Overlay cache freshness detection.
 *
 * @module core/server/overlay_graph_upstream_signatures
 */

import fs from 'fs'
import path from 'path'
import {
  OVERLAY_GRAPH_REGION_PRESET_IDS,
  type OverlayGraphRegionPresetId,
} from '../framework/geopng/types.ts'
import { getSubadminV3Root } from './atlas_subadmin_store.ts'
import { FilepathDefines } from './filepath_defines.ts'
import { loadAndParseLayers } from './layer_parser.ts'
import {
  getCitiesCachePath,
  getPolityCachePath,
  loadOverlayGraphPrebakeSettings,
} from './overlay_graph_compiler.ts'
import { getPyramidsCachePath } from './overlay_graph_pyramids_compiler.ts'
import {
  getOverlayGraphCacheDir,
  loadRegionalPresetDefinitions,
} from './overlay_graph_region_mask.ts'
import { getSectorsCachePath } from './overlay_graph_sectors_compiler.ts'
import { getWorldTotalsCachePath } from './overlay_graph_world_totals_compiler.ts'
import { BAKED_DEMOGRAPHICS_PATH, BAKED_SECTORS_PATH, CUBES_CACHE_DIR } from './raster_cube_service.ts'

export type OverlayGraphCacheTargetKind =
  | 'cities'
  | 'polities_defacto'
  | 'polities_dejure'
  | 'pyramids_defacto'
  | 'pyramids_dejure'
  | 'sectors_defacto'
  | 'sectors_dejure'
  | 'world_totals'

export interface RefreshManifestFile {
  records: Record<string, RefreshManifestRecord>
  version: number
}

export interface RefreshManifestRecord {
  cache_sig: string
  compiled_at: string
  upstream_sig: string
}

export interface UpstreamPartSig {
  max_mtime_ms: number
  sig: string
}

export interface UpstreamSnapshot {
  atlas_adm1: UpstreamPartSig
  atlas_defacto: UpstreamPartSig
  atlas_dejure: UpstreamPartSig
  config_global: UpstreamPartSig
  config_regional: Map<OverlayGraphRegionPresetId, UpstreamPartSig>
  demographics_cubes: UpstreamPartSig
  natural_earth: UpstreamPartSig
  rasters_core: UpstreamPartSig
  sectors_cubes: UpstreamPartSig
  stadester: UpstreamPartSig
  stadester_dataset: string
}

let PROJECT_ROOT = path.resolve(import.meta.dirname, '../..')
let RASTER_SCAN_TTL_MS = 15000

let cached_cubes_sig: { checked_at_ms: number; demo: UpstreamPartSig; sectors: UpstreamPartSig } | null = null
let cached_raster_core_sig: { checked_at_ms: number; config_dir: string; sig: UpstreamPartSig } | null = null


/**
 * Collects live upstream filesystem signatures across Atlas, Stadestér, rasters, cubes, and configs.
 *
 * @param {string} arg0_config_dir
 * @param {boolean} arg1_force
 *
 * @returns {UpstreamSnapshot}
 */
export function collectUpstreamSnapshot (arg0_config_dir: string, arg1_force: boolean): UpstreamSnapshot {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let force = arg1_force

  //Declare local instance variables
  let defines = FilepathDefines.get(config_dir)
  let settings = loadOverlayGraphPrebakeSettings(config_dir)
  let stadester_dataset = (settings.defaultStadesterDataset || 'stadester_2.0').trim()
  let v3_root = getSubadminV3Root()

  //Function body
  let atlas_defacto = combineFileSigs([
    path.join(v3_root, 'adm0_defacto', 'meta.dvsb'),
    path.join(v3_root, 'adm0_defacto', 'entity_details.dvsb'),
  ])
  let atlas_dejure = combineFileSigs([
    path.join(v3_root, 'adm0_dejure', 'meta.dvsb'),
    path.join(v3_root, 'adm0_dejure', 'entity_details.dvsb'),
  ])
  let atlas_adm1 = combineFileSigs([
    path.join(v3_root, 'adm1', 'meta.dvsb'),
  ])
  let natural_earth = combineFileSigs([
    defines.filepaths.natural_earth || path.join(PROJECT_ROOT, 'public', 'data', 'ne_50m_admin_0_countries.geojson'),
  ])

  let stad_cache_dir = path.join(defines.root_folders.l_stad_cache || path.join(PROJECT_ROOT, 'data', 'stadester', 'cache'), stadester_dataset)
  let stadester = combineFileSigs([
    path.join(stad_cache_dir, 'hot_index.bin'),
    path.join(stad_cache_dir, 'build_manifest.json'),
  ])

  let polity_short_names_path = defines.filepaths.atlas_polity_short_names
    || path.join(defines.root_folders.l_atlas || path.join(PROJECT_ROOT, 'data', 'atlas'), 'polity_short_names.json5')
  let config_global = combineFileSigs([
    path.join(config_dir, 'overlay_graph', 'overlay_graph.json5'),
    polity_short_names_path,
  ])

  let rp_path = path.join(config_dir, 'overlay_graph', 'regional_presets.json5')
  let rp_stat = readFileStatSig(rp_path)
  let rp_mtime = rp_stat ? rp_stat.mtime_ms : 0
  let config_regional = new Map<OverlayGraphRegionPresetId, UpstreamPartSig>()
  let all_presets = loadRegionalPresetDefinitions(config_dir)
  for (let i = 0; i < all_presets.length; i++) {
    let p = all_presets[i]
    let hashed = fnv1aHex(JSON.stringify(p))
    config_regional.set(p.id, { max_mtime_ms: rp_mtime, sig: `rp_${p.id}_${hashed}` })
  }

  let rasters_core = collectCoreRastersSig(config_dir, settings.rasterLayers, force)
  let cubes = collectCubesSig(force)

  //Return statement
  return {
    atlas_adm1,
    atlas_defacto,
    atlas_dejure,
    config_global,
    config_regional,
    demographics_cubes: cubes.demo,
    natural_earth,
    rasters_core,
    sectors_cubes: cubes.sectors,
    stadester,
    stadester_dataset,
  }
}


/**
 * Combines the exact upstream dependencies for a single `(region, kind)` Graph Overlay cache target.
 *
 * @param {OverlayGraphRegionPresetId} arg0_region
 * @param {OverlayGraphCacheTargetKind} arg1_kind
 * @param {UpstreamSnapshot} arg2_snap
 *
 * @returns {UpstreamPartSig}
 */
export function computeTargetUpstreamSig (
  arg0_region: OverlayGraphRegionPresetId,
  arg1_kind: OverlayGraphCacheTargetKind,
  arg2_snap: UpstreamSnapshot
): UpstreamPartSig {
  //Convert from parameters
  let kind = arg1_kind
  let region = arg0_region
  let snap = arg2_snap

  //Declare local instance variables
  let deps: UpstreamPartSig[] = [snap.config_global]

  //Function body
  if (kind === 'cities') {
    deps.push(snap.stadester)
  } else if (kind === 'polities_defacto') {
    deps.push(snap.atlas_defacto, snap.rasters_core)
  } else if (kind === 'polities_dejure') {
    deps.push(snap.atlas_dejure, snap.rasters_core)
  } else if (kind === 'world_totals') {
    deps.push(snap.rasters_core, snap.natural_earth)
  } else if (kind === 'pyramids_defacto') {
    deps.push(snap.atlas_defacto, snap.demographics_cubes)
  } else if (kind === 'pyramids_dejure') {
    deps.push(snap.atlas_dejure, snap.demographics_cubes)
  } else if (kind === 'sectors_defacto') {
    deps.push(snap.atlas_defacto, snap.sectors_cubes, snap.rasters_core)
  } else if (kind === 'sectors_dejure') {
    deps.push(snap.atlas_dejure, snap.sectors_cubes, snap.rasters_core)
  }

  if (region !== 'world') {
    let reg_cfg = snap.config_regional.get(region)
    if (reg_cfg)
      deps.push(reg_cfg)
    deps.push(snap.atlas_adm1, snap.natural_earth)
  }

  let max_mtime_ms = 0
  let sig_parts: string[] = []
  for (let i = 0; i < deps.length; i++) {
    if (deps[i].max_mtime_ms > max_mtime_ms)
      max_mtime_ms = deps[i].max_mtime_ms
    sig_parts.push(deps[i].sig)
  }

  //Return statement
  return {
    max_mtime_ms,
    sig: fnv1aHex(sig_parts.join('|')),
  }
}


/**
 * Computes a fast deterministic 64-bit FNV-1a hex digest for a string.
 *
 * @param {string} arg0_str
 *
 * @returns {string}
 */
export function fnv1aHex (arg0_str: string): string {
  //Convert from parameters
  let str = arg0_str

  //Declare local instance variables
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9

  //Function body
  for (let i = 0; i < str.length; i++) {
    let ch = str.charCodeAt(i)
    h1 = ((h1 ^ ch)*0x01000193) >>> 0
    h2 = ((h2 ^ (ch + i))*0x01000193) >>> 0
  }

  //Return statement
  return `${h1.toString(16)}_${h2.toString(16)}`
}


/**
 * Returns the path to `data/0.socials/overlay_graph/refresh_manifest.json`.
 *
 * @returns {string}
 */
export function getRefreshManifestPath (): string {
  //Return statement
  return path.join(getOverlayGraphCacheDir('world'), 'refresh_manifest.json')
}


/**
 * Loads `data/0.socials/overlay_graph/refresh_manifest.json` safely, returning an empty manifest if absent or malformed.
 *
 * @param {string} [arg0_manifest_path]
 *
 * @returns {RefreshManifestFile}
 */
export function loadRefreshManifest (arg0_manifest_path?: string): RefreshManifestFile {
  //Declare local instance variables
  let fp = arg0_manifest_path || getRefreshManifestPath()

  //Function body
  try {
    if (fs.existsSync(fp)) {
      let parsed = JSON.parse(fs.readFileSync(fp, 'utf-8'))
      if (parsed && parsed.version === 1 && parsed.records && typeof parsed.records === 'object')
        return parsed as RefreshManifestFile
    }
  } catch {}

  //Return statement
  return { records: {}, version: 1 }
}


/**
 * Reads `{ mtime_ms, sig }` for an on-disk file or directory, or `null` if absent.
 *
 * @param {string | undefined} arg0_fp
 *
 * @returns {{ mtime_ms: number; sig: string } | null}
 */
export function readFileStatSig (arg0_fp?: string): { mtime_ms: number; sig: string } | null {
  //Convert from parameters
  let fp = arg0_fp

  //Guard clauses
  if (!fp || !fs.existsSync(fp))
    return null

  //Function body
  try {
    let st = fs.statSync(fp)
    let mtime = Math.round(st.mtimeMs)
    return {
      mtime_ms: mtime,
      sig: `${st.size}:${mtime}`,
    }
  } catch {
    return null
  }
}


/**
 * Returns all active region preset IDs (`world` + configured presets in `regional_presets.json5`).
 *
 * @param {string} arg0_config_dir
 *
 * @returns {OverlayGraphRegionPresetId[]}
 */
export function resolveActiveRegionIds (arg0_config_dir: string): OverlayGraphRegionPresetId[] {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let defs = loadRegionalPresetDefinitions(config_dir)
  let ids: OverlayGraphRegionPresetId[] = ['world']

  //Function body
  for (let i = 0; i < defs.length; i++) {
    let id = defs[i].id
    if (id && id !== 'world' && !ids.includes(id))
      ids.push(id)
  }
  if (ids.length === 1)
    return OVERLAY_GRAPH_REGION_PRESET_IDS.slice()

  //Return statement
  return ids
}


/**
 * Resolves the on-disk `.json.gz` path for a given `(region, kind)` cache target.
 *
 * @param {OverlayGraphRegionPresetId} arg0_region
 * @param {OverlayGraphCacheTargetKind} arg1_kind
 * @param {string} arg2_dataset
 *
 * @returns {string}
 */
export function resolveCacheFilePath (
  arg0_region: OverlayGraphRegionPresetId,
  arg1_kind: OverlayGraphCacheTargetKind,
  arg2_dataset: string
): string {
  //Convert from parameters
  let dataset = arg2_dataset
  let kind = arg1_kind
  let region = arg0_region

  //Function body
  if (kind === 'cities')
    return getCitiesCachePath(dataset, region)
  if (kind === 'polities_defacto')
    return getPolityCachePath('defacto', region)
  if (kind === 'polities_dejure')
    return getPolityCachePath('dejure', region)
  if (kind === 'world_totals')
    return getWorldTotalsCachePath(region)
  if (kind === 'pyramids_defacto')
    return getPyramidsCachePath('defacto', region)
  if (kind === 'pyramids_dejure')
    return getPyramidsCachePath('dejure', region)
  if (kind === 'sectors_defacto')
    return getSectorsCachePath('defacto', region)

  //Return statement
  return getSectorsCachePath('dejure', region)
}


/**
 * Atomically persists `data/0.socials/overlay_graph/refresh_manifest.json`.
 *
 * @param {RefreshManifestFile} arg0_manifest
 * @param {string} [arg1_manifest_path]
 *
 * @returns {void}
 */
export function saveRefreshManifest (arg0_manifest: RefreshManifestFile, arg1_manifest_path?: string): void {
  //Convert from parameters
  let manifest = arg0_manifest

  //Declare local instance variables
  let fp = arg1_manifest_path || getRefreshManifestPath()
  let tmp = `${fp}.tmp.${process.pid}.${Date.now()}`

  //Function body
  try {
    fs.mkdirSync(path.dirname(fp), { recursive: true })
    fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2), 'utf-8')
    fs.renameSync(tmp, fp)
  } catch (arg0_err) {
    console.warn('[OverlayGraphAutoRefresh] Failed saving refresh_manifest.json:', arg0_err)
  }
}


let cached_core_layer_paths: {
  config_dir: string
  config_mtime_sig: string
  layers: Map<string, { dirs: string[]; sample_files: string[]; year_count: number }>
} | null = null


/**
 * Computes a lightweight mtime signature over `common/layers/*.json5` so periodic freshness ticks
 * avoid calling uncached synchronous `loadAndParseLayers()` on the main event loop every 30 s.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {string}
 */
function readLayersConfigMtimeSig (arg0_config_dir: string): string {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let layers_dir = path.join(config_dir, 'layers')
  let parts: string[] = []

  //Function body
  try {
    let entries = fs.readdirSync(layers_dir).sort()
    for (let i = 0; i < entries.length; i++) {
      let name = entries[i]
      if (!name.endsWith('.json5') && !name.endsWith('.json'))
        continue
      try {
        let st = fs.statSync(path.join(layers_dir, name))
        parts.push(`${name}:${Math.round(st.mtimeMs)}:${st.size}`)
      } catch {}
    }
  } catch {}

  //Return statement
  return parts.join('|')
}


/**
 * Computes fast directory/file freshness signatures for GDP, population, and Gini source rasters.
 *
 * @param {string} arg0_config_dir
 * @param {{ gdp: string; gini: string; population: string }} arg1_raster_layers
 * @param {boolean} arg2_force
 *
 * @returns {UpstreamPartSig}
 */
function collectCoreRastersSig (
  arg0_config_dir: string,
  arg1_raster_layers: { gdp: string; gini: string; population: string },
  arg2_force: boolean
): UpstreamPartSig {
  //Convert from parameters
  let config_dir = arg0_config_dir
  let force = arg2_force
  let raster_layers = arg1_raster_layers

  //Declare local instance variables
  let now_ms = Date.now()

  //Guard clauses
  if (
    !force &&
    cached_raster_core_sig &&
    cached_raster_core_sig.config_dir === config_dir &&
    (now_ms - cached_raster_core_sig.checked_at_ms) < RASTER_SCAN_TTL_MS
  ) {
    return cached_raster_core_sig.sig
  }

  //Function body
  let max_mtime_ms = 0
  let parts: string[] = []
  let target_ids = [raster_layers.gdp, raster_layers.population, raster_layers.gini]

  try {
    let cfg_sig = readLayersConfigMtimeSig(config_dir)
    if (
      force ||
      !cached_core_layer_paths ||
      cached_core_layer_paths.config_dir !== config_dir ||
      cached_core_layer_paths.config_mtime_sig !== cfg_sig
    ) {
      let registry = loadAndParseLayers(config_dir)
      let mapped = new Map<string, { dirs: string[]; sample_files: string[]; year_count: number }>()
      for (let i = 0; i < target_ids.length; i++) {
        let lid = target_ids[i]
        let layer = registry.layers[lid]
        let layer_dirs = new Set<string>()
        let sample_files: string[] = []
        let year_count = 0
        if (layer && Array.isArray(layer.available_years) && layer.available_years.length > 0) {
          let yrs = layer.available_years
          year_count = yrs.length
          let first_f = registry.file_cache.get(`${layer.id}:${Math.trunc(yrs[0])}`)
          let mid_f = registry.file_cache.get(`${layer.id}:${Math.trunc(yrs[yrs.length >>> 1])}`)
          let last_f = registry.file_cache.get(`${layer.id}:${Math.trunc(yrs[yrs.length - 1])}`)
          if (typeof first_f === 'string') {
            layer_dirs.add(path.dirname(first_f))
            sample_files.push(first_f)
          }
          if (typeof mid_f === 'string') {
            layer_dirs.add(path.dirname(mid_f))
            sample_files.push(mid_f)
          }
          if (typeof last_f === 'string') {
            layer_dirs.add(path.dirname(last_f))
            sample_files.push(last_f)
          }
        }
        mapped.set(lid, { dirs: Array.from(layer_dirs), sample_files, year_count })
      }
      cached_core_layer_paths = { config_dir, config_mtime_sig: cfg_sig, layers: mapped }
    }

    for (let i = 0; i < target_ids.length; i++) {
      let lid = target_ids[i]
      let cached_layer = cached_core_layer_paths.layers.get(lid)
      if (!cached_layer)
        continue
      if (cached_layer.year_count > 0)
        parts.push(`${lid}:n=${cached_layer.year_count}`)
      for (let d = 0; d < cached_layer.dirs.length; d++) {
        let ds = readFileStatSig(cached_layer.dirs[d])
        if (ds) {
          if (ds.mtime_ms > max_mtime_ms)
            max_mtime_ms = ds.mtime_ms
          parts.push(`d=${ds.mtime_ms}`)
        }
      }
      for (let x = 0; x < cached_layer.sample_files.length; x++) {
        let fsig = readFileStatSig(cached_layer.sample_files[x])
        if (fsig) {
          if (fsig.mtime_ms > max_mtime_ms)
            max_mtime_ms = fsig.mtime_ms
          parts.push(fsig.sig)
        }
      }
    }
  } catch {}

  let result: UpstreamPartSig = {
    max_mtime_ms,
    sig: `rc_${fnv1aHex(parts.join('|'))}`,
  }
  cached_raster_core_sig = { checked_at_ms: now_ms, config_dir, sig: result }

  //Return statement
  return result
}


/**
 * Computes fast freshness signatures for demographic and sector `.dvcube` caches and baked globals.
 *
 * @param {boolean} arg0_force
 *
 * @returns {{ demo: UpstreamPartSig; sectors: UpstreamPartSig }}
 */
function collectCubesSig (arg0_force: boolean): { demo: UpstreamPartSig; sectors: UpstreamPartSig } {
  //Convert from parameters
  let force = arg0_force

  //Declare local instance variables
  let now_ms = Date.now()

  //Guard clauses
  if (!force && cached_cubes_sig && (now_ms - cached_cubes_sig.checked_at_ms) < RASTER_SCAN_TTL_MS)
    return { demo: cached_cubes_sig.demo, sectors: cached_cubes_sig.sectors }

  //Function body
  let demo_max = 0
  let demo_parts: string[] = []
  let sec_max = 0
  let sec_parts: string[] = []

  let baked_demo = readFileStatSig(BAKED_DEMOGRAPHICS_PATH)
  if (baked_demo) {
    demo_max = Math.max(demo_max, baked_demo.mtime_ms)
    demo_parts.push(`bd=${baked_demo.sig}`)
  }
  let baked_sec = readFileStatSig(BAKED_SECTORS_PATH)
  if (baked_sec) {
    sec_max = Math.max(sec_max, baked_sec.mtime_ms)
    sec_parts.push(`bs=${baked_sec.sig}`)
  }

  try {
    if (fs.existsSync(CUBES_CACHE_DIR)) {
      let entries = fs.readdirSync(CUBES_CACHE_DIR)
      let demo_cnt = 0
      let demo_latest = 0
      let sec_cnt = 0
      let sec_latest = 0
      for (let i = 0; i < entries.length; i++) {
        let name = entries[i]
        if (name.startsWith('demo_') && name.endsWith('.dvcube')) {
          demo_cnt++
          let st = readFileStatSig(path.join(CUBES_CACHE_DIR, name))
          if (st && st.mtime_ms > demo_latest)
            demo_latest = st.mtime_ms
        } else if (name.startsWith('sect_') && name.endsWith('.dvcube')) {
          sec_cnt++
          let st = readFileStatSig(path.join(CUBES_CACHE_DIR, name))
          if (st && st.mtime_ms > sec_latest)
            sec_latest = st.mtime_ms
        }
      }
      demo_max = Math.max(demo_max, demo_latest)
      demo_parts.push(`dc=${demo_cnt}:${demo_latest}`)
      sec_max = Math.max(sec_max, sec_latest)
      sec_parts.push(`sc=${sec_cnt}:${sec_latest}`)
    }
  } catch {}

  let demo: UpstreamPartSig = { max_mtime_ms: demo_max, sig: `dm_${fnv1aHex(demo_parts.join('|'))}` }
  let sectors: UpstreamPartSig = { max_mtime_ms: sec_max, sig: `sc_${fnv1aHex(sec_parts.join('|'))}` }
  cached_cubes_sig = { checked_at_ms: now_ms, demo, sectors }

  //Return statement
  return { demo, sectors }
}


/**
 * Combines file `size:mtimeMs` signatures across multiple upstream file paths.
 *
 * @param {string[]} arg0_paths
 *
 * @returns {UpstreamPartSig}
 */
function combineFileSigs (arg0_paths: string[]): UpstreamPartSig {
  //Convert from parameters
  let paths = arg0_paths

  //Declare local instance variables
  let max_mtime_ms = 0
  let parts: string[] = []

  //Function body
  for (let i = 0; i < paths.length; i++) {
    let st = readFileStatSig(paths[i])
    if (st) {
      if (st.mtime_ms > max_mtime_ms)
        max_mtime_ms = st.mtime_ms
      parts.push(st.sig)
    } else {
      parts.push('missing')
    }
  }

  //Return statement
  return {
    max_mtime_ms,
    sig: parts.join('+'),
  }
}
