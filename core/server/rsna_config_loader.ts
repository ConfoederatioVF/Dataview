import fs from 'fs'
import path from 'path'
import JSON5 from 'json5'
import { FilepathDefines } from './filepath_defines.ts'

export interface RsnaDatasetPaths {
  admin_dir: string
  catalog_path: string
  cities_path: string
  config_signature: string
  geometries_lod0_path: string
  geometries_lod1_path: string
  registry_path: string
  root_dir: string
  subadmin_tables_dir: string
  tables_dir: string
  wid_regions_dir: string
  wid_regions_manifest_path: string
}

let cached_rsna_paths: RsnaDatasetPaths | null = null

/**
 * Clears the cached rSNA dataset paths so subsequent lookups re-parse from disk.
 *
 * @returns {void}
 */
export let clearRsnaConfigCache = function (): void {
  //Function body
  cached_rsna_paths = null
}


/**
 * Resolves filesystem paths for rSNA (`vector.rsna`) datasets dynamically from the single
 * root `filepath` in `common/layers/eoscala_rsna.json5` (falling back to `root_folders.rsna`).
 *
 * @returns {RsnaDatasetPaths}
 */
export let getRsnaDatasetPaths = function (): RsnaDatasetPaths {
  //Declare local instance variables
  let admin_dir: string
  let config_mtime = 0
  let config_path = path.join(FilepathDefines.getProjectRoot(), 'common', 'layers', 'eoscala_rsna.json5')
  let config_signature = ''
  let defines = FilepathDefines.get()
  let parsed_rsna: any = {}
  let root_dir = defines.root_folders.rsna || path.resolve(FilepathDefines.getProjectRoot(), '../Project 1509 - SVEA/histmap/3.data_transform/rSNA_Eoscala')
  let subadmin_tables_dir: string
  let tables_dir: string
  let token_roots: Record<string, string> = { ...defines.root_folders, ...defines.filepaths }
  let wid_regions_dir: string

  //Function body
  if (fs.existsSync(config_path)) {
    try {
      config_mtime = Math.round(fs.statSync(config_path).mtimeMs)
    } catch {}
  }
  config_signature = `${Math.round(defines.mtimeMs)}:${config_mtime}`
  if (cached_rsna_paths && cached_rsna_paths.config_signature === config_signature)
    return cached_rsna_paths

  if (fs.existsSync(config_path)) {
    try {
      let raw_text = fs.readFileSync(config_path, 'utf-8')
      parsed_rsna = JSON5.parse(raw_text) || {}
      if (parsed_rsna.root_folders) {
        let local_roots = FilepathDefines.resolveTokens(parsed_rsna.root_folders, token_roots)
        token_roots = { ...token_roots, ...local_roots }
      }
      if (typeof parsed_rsna.filepath === 'string' && parsed_rsna.filepath.trim())
        root_dir = FilepathDefines.resolveTokens({ target: parsed_rsna.filepath }, token_roots).target
    } catch (arg0_err) {
      console.error('[RsnaConfigLoader] Failed to parse eoscala_rsna.json5:', arg0_err)
    }
  }

  admin_dir = path.join(root_dir, 'admin_rSNA')
  subadmin_tables_dir = path.join(root_dir, 'subadmin_tables')
  tables_dir = path.join(root_dir, 'tables')
  wid_regions_dir = path.join(tables_dir, 'wid_regions')

  cached_rsna_paths = {
    admin_dir,
    catalog_path: path.join(tables_dir, 'catalog.json'),
    cities_path: path.join(admin_dir, 'cities.geojson.gz'),
    config_signature,
    geometries_lod0_path: path.join(admin_dir, 'lod0.geojson.gz'),
    geometries_lod1_path: path.join(admin_dir, 'lod1.geojson.gz'),
    registry_path: path.join(admin_dir, 'registry.json'),
    root_dir,
    subadmin_tables_dir,
    tables_dir,
    wid_regions_dir,
    wid_regions_manifest_path: path.join(wid_regions_dir, 'manifest.json'),
  }

  //Return statement
  return cached_rsna_paths
}
