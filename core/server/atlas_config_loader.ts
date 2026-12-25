import fs from 'fs'
import path from 'path'
import JSON5 from 'json5'
import { FilepathDefines } from './filepath_defines.ts'

export interface AtlasSubDatasetConfig {
  adm_level?: number
  composite_datasets?: string[]
  dash_array?: number[]
  default_unified_tiers?: Record<string, any>
  display_options?: Record<string, any>
  filepaths: string[]
  is_subadmin?: boolean
  line_style?: string
  type?: string
}

export interface AtlasDatasetPaths {
  cacheDir: string
  datasets: Record<string, AtlasSubDatasetConfig>
  defactoNaissancePath: string
  dejureDatasets: Record<string, boolean>
  dejureNaissancePath: string
  detailedDir: string
  displayOptions?: Record<string, Record<string, any>>
  naissancePath: string
}

let cached_dataset_paths: AtlasDatasetPaths | null = null

/**
 * Clears the cached Atlas dataset paths to force reloading configuration from disk.
 *
 * @returns {void}
 */
export let clearAtlasConfigCache = function (): void {
  //Function body
  cached_dataset_paths = null
}


/**
 * Resolves absolute file paths for GIS and boundary datasets dynamically from common/layers/atlas.json5.
 * Supports relative path resolution, root folder variable replacement, and backwards-compatible fallbacks.
 *
 * @returns {AtlasDatasetPaths}
 */
export let getAtlasDatasetPaths = function (): AtlasDatasetPaths {
  //Guard clauses
  if (cached_dataset_paths)
    return cached_dataset_paths

  //Declare local instance variables
  let defines = FilepathDefines.get()
  let atlas_config_path = path.join(FilepathDefines.getProjectRoot(), 'common/layers/atlas.json5')
  let atlas_data_dir = defines.root_folders.l_atlas
  let cache_dir = path.join(atlas_data_dir, 'cache')
  let defacto_naissance_path = defines.filepaths.atlas_defacto
  let datasets: Record<string, AtlasSubDatasetConfig> = {}
  let dejure_datasets: Record<string, boolean> = {
    defacto_borders: false,
    dejure_borders: true,
    detailed_borders: false,
    simplified_borders: true,
    statistical_borders: true,
  }
  let dejure_naissance_path = defines.filepaths.atlas_dejure
  let detailed_dir = path.join(atlas_data_dir, 'detailed')
  let display_options: Record<string, Record<string, any>> = {}
  let legacy_naissance_path = defines.filepaths.atlas_legacy
  let naissance_path: string
  let root_folders: Record<string, string> = { ...defines.root_folders }

  //Function body
  if (fs.existsSync(atlas_config_path)) {
    try {
      let raw_text = fs.readFileSync(atlas_config_path, 'utf-8')
      let parsed_atlas = JSON5.parse(raw_text)
      let defacto_entry = parsed_atlas.defacto_borders || parsed_atlas.detailed_borders
      let dejure_entry = parsed_atlas.dejure_borders || parsed_atlas.simplified_borders

      if (parsed_atlas.root_folders) {
        let local_roots = FilepathDefines.resolveTokens(parsed_atlas.root_folders, root_folders)
        root_folders = { ...root_folders, ...local_roots }
      }

      let resolveToken = (arg0_raw_path: string): string => {
        return FilepathDefines.resolveTokens({ target: arg0_raw_path }, root_folders).target
      }

      if (parsed_atlas.cache_dir)
        cache_dir = resolveToken(parsed_atlas.cache_dir)
      if (parsed_atlas.detailed_dir)
        detailed_dir = resolveToken(parsed_atlas.detailed_dir)

      if (dejure_entry?.dejure !== undefined) {
        let is_dj = Boolean(dejure_entry.dejure)
        dejure_datasets.dejure_borders = is_dj
        dejure_datasets.simplified_borders = is_dj
        dejure_datasets.statistical_borders = is_dj
      }
      if (defacto_entry?.dejure !== undefined) {
        let is_df = Boolean(defacto_entry.dejure)
        dejure_datasets.defacto_borders = is_df
        dejure_datasets.detailed_borders = is_df
      }

      if (dejure_entry?.display_options)
        display_options.dejure_borders = dejure_entry.display_options
      if (defacto_entry?.display_options)
        display_options.defacto_borders = defacto_entry.display_options

      let simp_fps = dejure_entry?.filepaths
      if (Array.isArray(simp_fps)) {
        for (let i = 0; i < simp_fps.length; i++) {
          let fp = simp_fps[i]
          let p = fp.path || fp
          if (typeof p === 'string' && (p.endsWith('.naissance') || fp.type === 'vector.naissance')) {
            dejure_naissance_path = resolveToken(p)
          }
        }
      }

        let det_fps = defacto_entry?.filepaths
        if (Array.isArray(det_fps)) {
          for (let i = 0; i < det_fps.length; i++) {
            let fp = det_fps[i]
            let p = fp.path || fp
            if (typeof p === 'string' && (p.endsWith('.naissance') || fp.type === 'vector.naissance'))
              defacto_naissance_path = resolveToken(p)
          }
        }

        //Populate dynamic map across all registered datasets (adm1/2/3/unified/defacto/dejure)
        let reserved_keys = new Set(['atlas_overlays', 'name', 'open', 'category_type', 'cache_dir', 'detailed_dir', 'root_folders'])
        let parsed_keys = Object.keys(parsed_atlas)
        for (let k = 0; k < parsed_keys.length; k++) {
          let dk = parsed_keys[k]
          let entry = parsed_atlas[dk]
          if (reserved_keys.has(dk) || !entry || typeof entry !== 'object' || entry.type === 'vector.atlas_overlays')
            continue
          let resolved_fps: string[] = []
          if (Array.isArray(entry.filepaths)) {
            for (let f = 0; f < entry.filepaths.length; f++) {
              let fp = entry.filepaths[f]
              let p = fp?.path || fp
              if (typeof p === 'string')
                resolved_fps.push(resolveToken(p))
            }
          }
          datasets[dk] = {
            adm_level: entry.adm_level,
            composite_datasets: entry.composite_datasets,
            dash_array: entry.dash_array,
            default_unified_tiers: entry.default_unified_tiers,
            display_options: entry.display_options,
            filepaths: resolved_fps,
            is_subadmin: Boolean(entry.is_subadmin),
            line_style: entry.line_style,
            type: entry.type,
          }
          if (entry.display_options)
            display_options[dk] = entry.display_options
        }
    } catch (arg0_err) {
      console.error('[AtlasConfigLoader] Failed to parse atlas.json5:', arg0_err)
    }
  }

  naissance_path = fs.existsSync(dejure_naissance_path)
    ? dejure_naissance_path
    : (fs.existsSync(legacy_naissance_path) ? legacy_naissance_path : dejure_naissance_path)

  if (!fs.existsSync(cache_dir))
    fs.mkdirSync(cache_dir, { recursive: true })

  cached_dataset_paths = {
    cacheDir: cache_dir,
    datasets: datasets,
    defactoNaissancePath: defacto_naissance_path,
    dejureDatasets: dejure_datasets,
    dejureNaissancePath: dejure_naissance_path,
    detailedDir: detailed_dir,
    displayOptions: display_options,
    naissancePath: naissance_path,
  }

  //Return statement
  return cached_dataset_paths
}
