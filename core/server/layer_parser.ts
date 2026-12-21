import fs from 'fs'
import path from 'path'
import JSON5 from 'json5'
import type { BorderPropertyFields, StadesterVersionDefinition } from '../framework/geopng/types.ts'
import { FilepathDefines } from './filepath_defines.ts'
import { resolveStadesterVersionsList } from './stadester_config_loader.ts'

export interface LayerVariableOption {
  name: string
  discounted?: boolean
  legend?: {
    colourscheme?: string
    inverted?: boolean
    midpoint?: number
    steepness?: number
    type?: string
  }
  midpoint?: number
}

export interface LayerVariableSelector {
  category_type?: 'continuous' | 'discrete'
  name: string
  options: Record<string, LayerVariableOption>
  type?: 'continuous' | 'discrete'
}

export interface LayerFilepathItem {
  domain: [number, number]
  path: string
  type: string
}

export interface CategoricalLegendEntry {
  code: string
  group?: string
  id: number
  name: string
  rgb: [number, number, number]
}

export interface CategoricalLegendGroup {
  id: string
  name: string
}

export interface ParsedDataLayer {
  adm_level?: number
  available_years: number[]
  bucket?: string
  can_be_uninhabited?: boolean
  category?: string
  category_open?: boolean
  category_type?: 'continuous' | 'discrete'
  composite_datasets?: string[]
  default_indicator?: string
  default_render_mode?: 'raster' | 'vector'
  default_source?: string
  default_unified_tiers?: Record<string, any>
  dejure?: boolean
  description?: string
  display_options?: Record<string, any>
  domain?: [number, number]
  encoding: 'float32' | 'float32_preserve_zero' | 'int32' | 'uint32'
  filepath_template: string
  filepaths?: LayerFilepathItem[]
  hide_colourbar?: boolean
  hide_description?: boolean
  icon?: string
  id: string
  interpolation?: 'linear' | 'phase_sdf' | 'categorical_sdf'
  is_nested?: boolean
  is_subadmin?: boolean
  legend?: {
    categories?: CategoricalLegendEntry[]
    colourscheme?: string
    groups?: CategoricalLegendGroup[]
    inverted?: boolean
    midpoint?: number
    steepness?: number
    type?: string
  }
  midpoint?: number
  name: string
  non_land_mask_layer?: string | null
  non_land_opacity?: number
  parent_id?: string
  permissions: string[]
  pixel_offset?: number | { covariate?: string; x?: number; y?: number }
  property_fields?: BorderPropertyFields
  render_modes?: Array<'raster' | 'vector'>
  requires_spatial_join?: boolean
  sub_layers?: ParsedDataLayer[]
  sync_month_with_timeline?: boolean
  threshold?: number
  type: string
  unit?: string
  variable_selectors?: Record<string, LayerVariableSelector>
  vector_filepath_template?: string
  versions?: StadesterVersionDefinition[]
}

export interface LayerRegistryCache {
  file_cache: Map<string, string> // key: `${layer_id}:${var_combo}:${year}` -> absolute_path
  layers: Record<string, ParsedDataLayer>
  resolved_roots: Record<string, string>
}

/**
 * Normalises a resolved filesystem path and eliminates accidental duplicate path segments.
 *
 * @param {string} arg0_path
 *
 * @returns {string}
 */
export let normaliseLayerPath = function (arg0_path: string): string {
  //Return statement
  return FilepathDefines.normalisePath(arg0_path)
}


/**
 * Resolves templated root folder paths recursively.
 *
 * @param {Record<string, string>} arg0_root_folders
 * @param {Record<string, string>} [arg1_base_tokens]
 *
 * @returns {Record<string, string>}
 */
export let resolveRootFolders = function (
  arg0_root_folders: Record<string, string>,
  arg1_base_tokens?: Record<string, string>
): Record<string, string> {
  //Return statement
  return FilepathDefines.resolveTokens(arg0_root_folders, arg1_base_tokens)
}

/**
 * Generates all Cartesian combinations of selector key-value pairs for a layer.
 *
 * @param {Record<string, LayerVariableSelector>} [arg0_selectors]
 *
 * @returns {Array<Record<string, string>>}
 */
export let generateSelectorCombinations = function (
  arg0_selectors?: Record<string, LayerVariableSelector>
): Array<Record<string, string>> {
  //Convert from parameters
  let selectors = arg0_selectors

  //Declare local instance variables
  let all_combos: Array<Record<string, string>> = [{}]
  let sel_keys: string[]

  //Guard clauses
  if (!selectors)
    return [{}]

  //Function body
  sel_keys = Object.keys(selectors)
  if (sel_keys.length === 0)
    return [{}]

  for (let i = 0; i < sel_keys.length; i++) {
    let key = sel_keys[i]
    let new_combos: Array<Record<string, string>> = []
    let opt_keys = Object.keys(selectors[key].options)

    for (let x = 0; x < all_combos.length; x++) {
      let base = all_combos[x]
      for (let y = 0; y < opt_keys.length; y++) {
        let opt = opt_keys[y]
        new_combos.push({
          ...base,
          [key]: opt,
        })
      }
    }

    all_combos = new_combos
  }

  //Return statement
  return all_combos
}

/**
 * Scans filesystem for raster files matching a layer template and its variable selectors, populating the cache.
 *
 * @param {string} arg0_template
 * @param {string} arg1_layer_id
 * @param {Map<string, string>} arg2_file_cache
 * @param {Record<string, LayerVariableSelector>} [arg3_selectors]
 * @param {Map<string, string[] | null>} [arg4_dir_cache]
 *
 * @returns {number[]} - List of unique sorted available years
 */
export let scanLayerTemplate = function (
  arg0_template: string,
  arg1_layer_id: string,
  arg2_file_cache: Map<string, string>,
  arg3_selectors?: Record<string, LayerVariableSelector>,
  arg4_dir_cache?: Map<string, string[] | null>
): number[] {
  //Convert from parameters
  let dir_cache = arg4_dir_cache
  let file_cache = arg2_file_cache
  let layer_id = arg1_layer_id
  let selectors = arg3_selectors
  let template = arg0_template

  //Declare local instance variables
  let all_combos: Array<Record<string, string>> = []
  let available_years_set = new Set<number>()

  let readDirCached = function (arg0_dir: string): string[] | null {
    let target_dir = arg0_dir
    if (dir_cache && dir_cache.has(target_dir))
      return dir_cache.get(target_dir)!
    if (!fs.existsSync(target_dir)) {
      if (dir_cache)
        dir_cache.set(target_dir, null)
      return null
    }
    try {
      let entries = fs.readdirSync(target_dir)
      if (dir_cache)
        dir_cache.set(target_dir, entries)
      return entries
    } catch (arg0_err) {
      console.error(`[LayerParser] Error reading directory ${target_dir}:`, arg0_err)
      if (dir_cache)
        dir_cache.set(target_dir, null)
      return null
    }
  }

  //Function body
  all_combos = generateSelectorCombinations(selectors)

  for (let i = 0; i < all_combos.length; i++) {
    let combo = all_combos[i]
    let concrete_template = template
    let keys = Object.keys(combo)

    for (let x = 0; x < keys.length; x++) {
      let k = keys[x]
      concrete_template = concrete_template.replace(new RegExp(`(\\$\\{${k}\\}|\\{${k}\\})`, 'g'), combo[k])
    }
    concrete_template = normaliseLayerPath(concrete_template)

    let dir_path = path.dirname(concrete_template)
    let file_pattern = path.basename(concrete_template)
    let dir_files = readDirCached(dir_path)

    if (dir_files === null) {
      //Attempt fallback: look for similarly named directory in parent folder
      let parent_dir = path.dirname(dir_path)
      let target_dir_name = path.basename(dir_path)
      let sub_dirs = readDirCached(parent_dir)
      if (sub_dirs) {
        let lower_target = target_dir_name.toLowerCase()
        let matched_dir = sub_dirs.find((arg0_d) => {
          let lower_d = arg0_d.toLowerCase()
          return lower_d.includes(lower_target) || lower_target.includes(lower_d)
        })
        if (matched_dir) {
          dir_path = path.join(parent_dir, matched_dir)
          dir_files = readDirCached(dir_path)
        }
      }
    }

    if (dir_files === null) {
      console.warn(`[LayerParser] Directory does not exist on disk: ${dir_path}`)
      continue
    }

    let has_hyde_suffix = /(\$\{year\}\$\{hs\}|\{year\}\{hs\}|\$\{year\}\{hs\}|\{year\}\$\{hs\}|\$\{hs\}|\{hs\})/.test(file_pattern)

    //Construct regex from file pattern supporting both ${token} and {token} formats
    let regex_str = file_pattern
      .replace(/[.*+?^${}()|[\]\\]/g, (arg0_match) => {
        if (arg0_match === '$' || arg0_match === '{' || arg0_match === '}')
          return arg0_match
        return `\\${arg0_match}`
      })
      .replace(/(\$\{year\}\$\{hs\}|\{year\}\{hs\}|\$\{year\}\{hs\}|\{year\}\$\{hs\})/g, '(\\d+)(BC|AD)(?:_number)?')
      .replace(/(\$\{year\}|\{year\})/g, '(-?\\d+)')
      .replace(/(\$\{profession\}|\{profession\})/g, '([a-zA-Z0-9_-]+)')
      .replace(/(\$\{gender\}|\{gender\})/g, '([a-zA-Z0-9_-]+)')
      .replace(/(\$\{indicator\}|\{indicator\})/g, '([a-zA-Z0-9_-]+)')
      .replace(/(\$\{age\}|\{age\})/g, '([a-zA-Z0-9_-]+)')
      .replace(/(\$\{hs\}|\{hs\})/g, '(BC|AD)(?:_number)?')

    let is_first_combo = i === 0
    let scan_regex = new RegExp(`^${regex_str}$`, 'i')
    let sorted_keys = keys.length > 0 ? keys.slice().sort() : []
    let sorted_pairs = sorted_keys.length > 0 ? sorted_keys.map((arg0_k) => `${arg0_k}=${combo[arg0_k]}`).join(':') : ''
    let sorted_values = sorted_keys.length > 0 ? sorted_keys.map((arg0_k) => combo[arg0_k]).join(':') : ''
    let single_val = keys.length === 1 ? combo[keys[0]] : ''
    let has_prof_gender = Boolean(combo.profession && combo.gender)

    for (let x = 0; x < dir_files.length; x++) {
      let filename = dir_files[x]
      let match = filename.match(scan_regex)
      if (match) {
        let full_path = path.join(dir_path, filename)
        let yr: number

        if (has_hyde_suffix && match[2]) {
          let era = match[2].toUpperCase()
          let num_val = parseInt(match[1], 10)
          yr = (era === 'BC') ? -num_val : num_val
        } else {
          yr = parseInt(match[1], 10)
        }

        if (!Number.isNaN(yr)) {
          let canonical_yr = (yr === 0) ? 1 : yr
          available_years_set.add(canonical_yr)

          let cache_years = (yr === 0) ? [0, 1] : (yr === 1 ? [1, 0] : [yr])

          for (let cy = 0; cy < cache_years.length; cy++) {
            let target_yr = cache_years[cy]

            //Cache mapping strategies
            if (keys.length > 0) {
              //Strategy 1: Canonical sorted key (e.g. layer:indicator=net_wealth:1950)
              file_cache.set(`${layer_id}:${sorted_pairs}:${target_yr}`, full_path)

              //Strategy 2: Sorted values key (e.g. layer:net_wealth:1950)
              file_cache.set(`${layer_id}:${sorted_values}:${target_yr}`, full_path)

              //Strategy 3: Legacy positional (e.g. layer:profession:gender:1950)
              if (has_prof_gender)
                file_cache.set(`${layer_id}:${combo.profession}:${combo.gender}:${target_yr}`, full_path)
              if (keys.length === 1)
                file_cache.set(`${layer_id}:${single_val}:${target_yr}`, full_path)

              //Strategy 4: Default fallback key (first combo)
              if (is_first_combo) {
                file_cache.set(`${layer_id}:${target_yr}`, full_path)
                if (has_prof_gender)
                  file_cache.set(`${layer_id}:agriculture:t:${target_yr}`, full_path)
              }
            } else {
              file_cache.set(`${layer_id}:${target_yr}`, full_path)
            }
          }
        }
      }
    }
  }

  //Return statement
  return Array.from(available_years_set).sort((arg0_a, arg0_b) => arg0_a - arg0_b)
}

/**
 * Parses and indexes a directory of GeoPNG files corresponding to a data layer.
 *
 * @param {string} arg0_dir_path
 * @param {string} arg1_pattern
 * @param {string} arg2_layer_id
 * @param {Map<string, string>} arg3_file_cache
 *
 * @returns {number[]} - List of unique sorted available years
 */
export let scanLayerDirectory = function (
  arg0_dir_path: string,
  arg1_pattern: string,
  arg2_layer_id: string,
  arg3_file_cache: Map<string, string>
): number[] {
  //Convert from parameters
  let dir_path = normaliseLayerPath(arg0_dir_path)
  let file_cache = arg3_file_cache
  let layer_id = arg2_layer_id
  let pattern = arg1_pattern

  //Return statement
  return scanLayerTemplate(path.join(dir_path, pattern), layer_id, file_cache)
}

/**
 * Determines the primary semantic icon for a layer based on its identifier and category.
 *
 * @param {string} arg0_layer_id
 *
 * @returns {string}
 */
export let getLayerIcon = function (arg0_layer_id: string): string {
  //Convert from parameters
  let id = arg0_layer_id.toLowerCase()

  //Return statement
  if (id.includes('anthrome'))
    return 'forest'
  if (id.includes('carrying_capacity'))
    return 'groups'
  if (id.includes('climate') || id.includes('koeppen') || id.includes('trewartha'))
    return 'thermostat'
  if (id.includes('elevation'))
    return 'landscape'
  if (id.includes('evapotranspiration'))
    return 'water'
  if (id.includes('holdridge'))
    return 'eco'
  if (id.includes('land_surface'))
    return 'public'
  if (id.includes('precipitation'))
    return 'rainy'
  if (id.includes('rsna'))
    return 'account_balance'
  if (id.includes('temperature'))
    return 'device_thermostat'
  if (id.includes('water_availability'))
    return 'opacity'
  if (id.includes('gdp'))
    return 'trending-up'
  if (id.includes('gini'))
    return 'percent'
  if (id.includes('labourforce') || id.includes('lfpr'))
    return 'users'
  if (id.includes('profession'))
    return 'work'
  if (id.includes('age_sex'))
    return 'people'
  if (id.includes('birth'))
    return 'child_care'
  if (id.includes('death'))
    return 'heart_broken'
  if (id.includes('migration'))
    return 'flight_takeoff'
  if (id.includes('density'))
    return 'grain'
  if (id.includes('rural'))
    return 'park'
  if (id.includes('stadester') || id.includes('city') || id.includes('cities'))
    return 'location_city'
  if (id.includes('urban'))
    return 'apartment'
  if (id.includes('population'))
    return 'groups'
  if (id.includes('wealth') || id.includes('income'))
    return 'payments'
  if (id.includes('cropland') || id.includes('cultivation') || id.includes('crop'))
    return 'agriculture'
  if (id.includes('pasture') || id.includes('grazing') || id.includes('rangeland'))
    return 'grass'
  if (id.includes('rice'))
    return 'grain'
  if (id.includes('irri') || id.includes('rainfed'))
    return 'water_drop'
  if (id.includes('alcc') || id.includes('landuse') || id.includes('shifting'))
    return 'terrain'
  if (id.includes('border') || id.includes('atlas'))
    return 'flag'
  if (id.includes('basemap'))
    return 'map'
  return 'layers'
}

/**
 * Main parser function to load, resolve, and cache layers from config/layers.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {LayerRegistryCache}
 */
export let loadAndParseLayers = function (arg0_config_dir: string): LayerRegistryCache {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let all_layer_files: string[] = []
  let dir_cache = new Map<string, string[] | null>()
  let file_cache = new Map<string, string>()
  let layers_dir = path.join(config_dir, 'layers')
  let parsed_layers: Record<string, ParsedDataLayer> = {}
  let resolved_roots: Record<string, string> = {}

  //Guard clauses
  if (!fs.existsSync(layers_dir)) {
    console.warn(`[LayerParser] Layers directory not found: ${layers_dir}`)
    return { file_cache, layers: parsed_layers, resolved_roots }
  }

  //Function body
  //1. Parse single source of truth root folders from filepath_defines.json5 if present
  resolved_roots = loadResolvedRootFolders(config_dir)

  //2. Read all layer definition files alphabetically, excluding filepath_defines.json5
  all_layer_files = fs.readdirSync(layers_dir)
    .filter((arg0_f) => arg0_f.endsWith('.json5') && arg0_f !== 'filepath_defines.json5')
    .sort((arg0_a, arg0_b) => arg0_a.localeCompare(arg0_b))

  for (let i = 0; i < all_layer_files.length; i++) {
    let file_name = all_layer_files[i]
    let full_path = path.join(layers_dir, file_name)
    let raw_text = fs.readFileSync(full_path, 'utf-8')
    let parsed_json = JSON5.parse(raw_text)
    let dataset_name = (typeof parsed_json.name === 'string') ? parsed_json.name : path.basename(file_name, '.json5')
    let file_roots: Record<string, string> = resolved_roots

    //Extract file-local root_folders override without mutating shared resolved_roots
    if (parsed_json.root_folders) {
      let raw_roots = parsed_json.root_folders || {}
      let local_overrides = resolveRootFolders(raw_roots, resolved_roots)
      file_roots = { ...resolved_roots, ...local_overrides }
    }

    //Iterate over layer definitions alphabetically
    let category_open = parsed_json.open !== undefined ? Boolean(parsed_json.open) : undefined
    let layer_keys = Object.keys(parsed_json)
      .filter((arg0_k) => ![
        'appearance',
        'border_appearance',
        'can_be_uninhabited',
        'category_type',
        'display_options',
        'expressions',
        'filepath',
        'min_threshold',
        'name',
        'non_land_mask_layer',
        'non_land_opacity',
        'open',
        'property_fields',
        'root_folders',
        'threshold',
      ].includes(arg0_k))
      .sort((arg0_a, arg1_b) => arg0_a.localeCompare(arg1_b))
    let metadata_keys = [
      'adm_level',
      'appearance',
      'border_appearance',
      'bucket',
      'category_type',
      'composite_datasets',
      'default_indicator',
      'default_render_mode',
      'default_source',
      'default_unified_tiers',
      'dejure',
      'description',
      'display_options',
      'domain',
      'encoding',
      'fill_opacity',
      'fill_opacity_range',
      'filepath',
      'filepaths',
      'hide_colorbar',
      'hide_colourbar',
      'hide_description',
      'icon',
      'interpolation',
      'is_subadmin',
      'legend',
      'log_sigma',
      'midpoint',
      'name',
      'non_land_mask_layer',
      'non_land_opacity',
      'open',
      'palette',
      'permissions',
      'pixel_offset',
      'property_fields',
      'render_modes',
      'requires_spatial_join',
      'root_folders',
      'scale',
      'show_colorbar',
      'show_colourbar',
      'slider_range',
      'stroke_color',
      'stroke_colour',
      'stroke_width',
      'stroke_width_range',
      'sync_month_with_timeline',
      'type',
      'unit',
      'variable_selectors',
      'vector_filepath',
      'versions',
    ]

    for (let x = 0; x < layer_keys.length; x++) {
      let k = layer_keys[x]
      let item = parsed_json[k]

      if (typeof item !== 'object' || item === null)
        continue

      let has_filepath = Boolean(item.filepath)
      let has_filepaths = Array.isArray(item.filepaths) && item.filepaths.length > 0
      let has_versions = Boolean(item.versions && typeof item.versions === 'object')
      let sub_keys = Object.keys(item)
        .filter(
          (arg0_sk) =>
            typeof item[arg0_sk] === 'object' &&
            item[arg0_sk] !== null &&
            item[arg0_sk].filepath &&
            !metadata_keys.includes(arg0_sk)
        )
        .sort((arg0_a, arg0_b) => arg0_a.localeCompare(arg0_b))
      let has_sub_layers = sub_keys.length > 0
      let is_vector_layer =
        (typeof item.type === 'string' && item.type.startsWith('vector.')) ||
        (has_filepaths && item.filepaths.some((arg0_fp: any) => typeof arg0_fp.type === 'string' && arg0_fp.type.startsWith('vector.')))

      if (has_filepath || has_filepaths || has_versions || has_sub_layers || is_vector_layer) {
        //Resolve filepath template with file-local root folders
        let parsed_versions = has_versions ? resolveStadesterVersionsList(item.versions, file_roots) : undefined
        let resolved_filepaths: LayerFilepathItem[] = []
        let resolved_template = item.filepath || ''
        let resolved_vector_template = typeof item.vector_filepath === 'string' ? item.vector_filepath : undefined
        let root_keys = Object.keys(file_roots)

        if (has_filepath) {
          for (let y = 0; y < root_keys.length; y++) {
            let rk = root_keys[y]
            resolved_template = resolved_template.replace(new RegExp(`(\\$\\{${rk}\\}|\\{${rk}\\})`, 'g'), file_roots[rk])
          }
          resolved_template = normaliseLayerPath(resolved_template)
        } else if (item.type === 'vector.rsna' && typeof parsed_json.filepath === 'string') {
          resolved_template = parsed_json.filepath
          for (let y = 0; y < root_keys.length; y++) {
            let rk = root_keys[y]
            resolved_template = resolved_template.replace(new RegExp(`(\\$\\{${rk}\\}|\\{${rk}\\})`, 'g'), file_roots[rk])
          }
          resolved_template = normaliseLayerPath(resolved_template)
        }

        if (resolved_vector_template) {
          for (let y = 0; y < root_keys.length; y++) {
            let rk = root_keys[y]
            resolved_vector_template = resolved_vector_template.replace(new RegExp(`(\\$\\{${rk}\\}|\\{${rk}\\})`, 'g'), file_roots[rk])
          }
          resolved_vector_template = normaliseLayerPath(resolved_vector_template)
        }

        if (has_filepaths) {
          let default_fp_domain: [number, number] = Array.isArray(item.domain) && item.domain.length >= 2
            ? [Number(item.domain[0]), Number(item.domain[1])]
            : [-10000, 2026]
          for (let f = 0; f < item.filepaths.length; f++) {
            let fp = item.filepaths[f]
            let resolved_fp_path = fp.path || ''
            for (let y = 0; y < root_keys.length; y++) {
              let rk = root_keys[y]
              resolved_fp_path = resolved_fp_path.replace(new RegExp(`(\\$\\{${rk}\\}|\\{${rk}\\})`, 'g'), file_roots[rk])
            }
            resolved_fp_path = normaliseLayerPath(resolved_fp_path)
            resolved_filepaths.push({
              domain: fp.domain || default_fp_domain,
              path: resolved_fp_path,
              type: fp.type || item.type || 'vector.naissance',
            })
          }
          if (!resolved_template && resolved_filepaths.length > 0)
            resolved_template = resolved_filepaths[0].path
        }

        if (!resolved_template && parsed_versions && parsed_versions.length > 0) {
          let first_avail = parsed_versions.find((arg0_v) => arg0_v.available !== false) || parsed_versions[0]
          resolved_template = first_avail.path
        }

        //Extract variable selectors (either from variable_selectors or top-level properties)
        let selectors: Record<string, LayerVariableSelector> | undefined = undefined
        if (item.variable_selectors) {
          selectors = {}
          let sel_keys = Object.keys(item.variable_selectors)
          for (let z = 0; z < sel_keys.length; z++) {
            let sk = sel_keys[z]
            let sel_def = item.variable_selectors[sk]
            let cat_type = (sel_def.category_type || (sel_def.type === 'continuous' || sel_def.type === 'discrete' ? sel_def.type : undefined) || 'continuous') as 'continuous' | 'discrete'
            let opt_keys = Object.keys(sel_def).filter((arg0_opt) => !['category_type', 'description', 'mode', 'name', 'type'].includes(arg0_opt))
            if (opt_keys.length > 0 && opt_keys.every((arg0_opt) => !Number.isNaN(parseInt(arg0_opt, 10))))
              opt_keys.sort((arg0_a, arg0_b) => parseInt(arg0_a, 10) - parseInt(arg0_b, 10))
            let options_record: Record<string, LayerVariableOption> = {}

            for (let a = 0; a < opt_keys.length; a++) {
              let ok = opt_keys[a]
              let opt_val = sel_def[ok]
              options_record[ok] = {
                discounted: opt_val.discounted,
                legend: opt_val.legend,
                midpoint: opt_val.midpoint !== undefined ? Number(opt_val.midpoint) : (opt_val.legend?.midpoint !== undefined ? Number(opt_val.legend.midpoint) : undefined),
                name: opt_val.name || ok,
              }
            }

            selectors[sk] = {
              category_type: cat_type,
              name: sel_def.name || sk,
              options: options_record,
              type: cat_type,
            }
          }
        } else {
          //Check top-level properties for selectors (e.g. gender and age in age_sex)
          let item_keys = Object.keys(item)
          for (let z = 0; z < item_keys.length; z++) {
            let ik = item_keys[z]
            if (metadata_keys.includes(ik))
              continue
            let candidate_sel = item[ik]
            if (typeof candidate_sel === 'object' && candidate_sel !== null && !Array.isArray(candidate_sel) && !candidate_sel.filepath) {
              let cat_type = (candidate_sel.category_type || (candidate_sel.type === 'continuous' || candidate_sel.type === 'discrete' ? candidate_sel.type : undefined) || 'continuous') as 'continuous' | 'discrete'
              let opt_keys = Object.keys(candidate_sel).filter((arg0_opt) => !['category_type', 'description', 'mode', 'name', 'type'].includes(arg0_opt))
              if (opt_keys.length > 0) {
                if (opt_keys.every((arg0_opt) => !Number.isNaN(parseInt(arg0_opt, 10))))
                  opt_keys.sort((arg0_a, arg0_b) => parseInt(arg0_a, 10) - parseInt(arg0_b, 10))
                if (!selectors)
                  selectors = {}
                let options_record: Record<string, LayerVariableOption> = {}
                for (let a = 0; a < opt_keys.length; a++) {
                  let ok = opt_keys[a]
                  let opt_val = candidate_sel[ok]
                  options_record[ok] = {
                    discounted: opt_val.discounted,
                    legend: opt_val.legend,
                    midpoint: opt_val.midpoint !== undefined ? Number(opt_val.midpoint) : (opt_val.legend?.midpoint !== undefined ? Number(opt_val.legend.midpoint) : undefined),
                    name: opt_val.name || ok,
                  }
                }
                selectors[ik] = {
                  category_type: cat_type,
                  name: candidate_sel.name || ik,
                  options: options_record,
                  type: cat_type,
                }
              }
            }
          }
        }

        //Determine layer type
        let layer_type = 'raster'
        if (item.type) {
          layer_type = item.type
        } else if (has_filepaths && resolved_filepaths.length > 0) {
          layer_type = resolved_filepaths[0].type
        } else if (k.includes('professions') || k.includes('profession')) {
          layer_type = 'raster.category_profession'
        } else if (k.includes('age_sex') || item.type === 'raster.age_sex') {
          layer_type = 'raster.age_sex'
        } else if (k.includes('population') || k.includes('birth') || k.includes('death') || k.includes('migration')) {
          layer_type = 'raster.population'
        }

        //Scan files and discover available years using scanLayerTemplate if template exists and is raster
        let years: number[] = []
        if (layer_type === 'vector.rsna' && Array.isArray(item.domain) && item.domain.length >= 2) {
          years = [Number(item.domain[0]), Number(item.domain[1])]
          if (resolved_template)
            file_cache.set(k, resolved_template)
        } else if (has_filepaths && resolved_filepaths.length > 0) {
          let min_domain = Infinity
          let max_domain = -Infinity
          for (let f = 0; f < resolved_filepaths.length; f++) {
            let dom = resolved_filepaths[f].domain
            if (dom[0] < min_domain)
              min_domain = dom[0]
            if (dom[1] > max_domain)
              max_domain = dom[1]
          }
          years = [min_domain, max_domain]
          file_cache.set(k, resolved_template)
        } else if (layer_type.startsWith('vector.')) {
          years = [-10000, new Date().getUTCFullYear()]
          if (resolved_template)
            file_cache.set(k, resolved_template)
        } else if (has_filepath) {
          years = scanLayerTemplate(resolved_template, k, file_cache, selectors, dir_cache)
        }

        //Determine description
        let desc_text: string | undefined = undefined
        if (Array.isArray(item.description)) {
          desc_text = item.description.join('\n')
        } else if (typeof item.description === 'string') {
          desc_text = item.description
        }

        //Check for sub-layers (e.g. labourforce_female/male, lfpr_female/male)
        let sub_layer_list: ParsedDataLayer[] = []

        for (let b = 0; b < sub_keys.length; b++) {
          let sub_k = sub_keys[b]
          let sub_item = item[sub_k]
          let sub_template = sub_item.filepath

          for (let y = 0; y < root_keys.length; y++) {
            let rk = root_keys[y]
            sub_template = sub_template.replace(new RegExp(`(\\$\\{${rk}\\}|\\{${rk}\\})`, 'g'), file_roots[rk])
          }
          sub_template = normaliseLayerPath(sub_template)

          let sub_full_id = `${k}.${sub_k}`
          let sub_years = scanLayerTemplate(sub_template, sub_full_id, file_cache, sub_item.variable_selectors || selectors, dir_cache)

          let sub_desc_text: string | undefined = undefined
          if (Array.isArray(sub_item.description)) {
            sub_desc_text = sub_item.description.join('\n')
          } else if (typeof sub_item.description === 'string') {
            sub_desc_text = sub_item.description
          } else {
            sub_desc_text = desc_text
          }

          sub_layer_list.push({
            available_years: sub_years,
            can_be_uninhabited: Boolean(sub_item.can_be_uninhabited ?? item.can_be_uninhabited ?? parsed_json.can_be_uninhabited),
            category: dataset_name,
            category_open: sub_item.open !== undefined ? Boolean(sub_item.open) : category_open,
            category_type: (sub_item.category_type || item.category_type || parsed_json.category_type) as 'continuous' | 'discrete' | undefined,
            dejure: sub_item.dejure !== undefined ? Boolean(sub_item.dejure) : (item.dejure !== undefined ? Boolean(item.dejure) : undefined),
            description: sub_desc_text,
            encoding: sub_item.encoding || 'float32',
            filepath_template: sub_template,
            hide_colourbar: Boolean(sub_item.hide_colourbar ?? sub_item.hide_colorbar ?? item.hide_colourbar ?? item.hide_colorbar ?? (sub_item.show_colourbar === false || sub_item.show_colorbar === false || item.show_colourbar === false || item.show_colorbar === false)),
            hide_description: Boolean(sub_item.hide_description ?? item.hide_description),
            icon: getLayerIcon(sub_k),
            id: sub_full_id,
            is_nested: true,
            legend: sub_item.legend,
            midpoint: sub_item.midpoint !== undefined ? Number(sub_item.midpoint) : (sub_item.legend?.midpoint !== undefined ? Number(sub_item.legend.midpoint) : undefined),
            name: sub_item.name || sub_k,
            non_land_mask_layer: sub_item.non_land_mask_layer !== undefined
              ? (sub_item.non_land_mask_layer === false || sub_item.non_land_mask_layer === null ? null : String(sub_item.non_land_mask_layer))
              : (item.non_land_mask_layer !== undefined
                ? (item.non_land_mask_layer === false || item.non_land_mask_layer === null ? null : String(item.non_land_mask_layer))
                : (parsed_json.non_land_mask_layer !== undefined
                  ? (parsed_json.non_land_mask_layer === false || parsed_json.non_land_mask_layer === null ? null : String(parsed_json.non_land_mask_layer))
                  : undefined)),
            non_land_opacity: sub_item.non_land_opacity !== undefined
              ? Number(sub_item.non_land_opacity)
              : (item.non_land_opacity !== undefined
                ? Number(item.non_land_opacity)
                : (parsed_json.non_land_opacity !== undefined ? Number(parsed_json.non_land_opacity) : undefined)),
            parent_id: k,
            permissions: sub_item.permissions ? (Array.isArray(sub_item.permissions) ? sub_item.permissions : [sub_item.permissions]) : ['default'],
            pixel_offset: sub_item.pixel_offset ?? item.pixel_offset,
            property_fields: sub_item.property_fields || item.property_fields || parsed_json.property_fields,
            threshold: sub_item.threshold !== undefined
              ? Number(sub_item.threshold)
              : (sub_item.min_threshold !== undefined
                ? Number(sub_item.min_threshold)
                : (item.threshold !== undefined
                  ? Number(item.threshold)
                  : (item.min_threshold !== undefined
                    ? Number(item.min_threshold)
                    : (parsed_json.threshold !== undefined
                      ? Number(parsed_json.threshold)
                      : (parsed_json.min_threshold !== undefined ? Number(parsed_json.min_threshold) : undefined))))),
            type: sub_item.type || layer_type,
            unit: sub_item.unit || item.unit,
          })
        }

        //If parent has no direct filepath, inherit years from sublayers
        if (!has_filepath && sub_layer_list.length > 0) {
          let year_set = new Set<number>()
          for (let s = 0; s < sub_layer_list.length; s++) {
            for (let y = 0; y < sub_layer_list[s].available_years.length; y++) {
              year_set.add(sub_layer_list[s].available_years[y])
            }
          }
          years = Array.from(year_set).sort((arg0_a, arg0_b) => arg0_a - arg0_b)
          resolved_template = sub_layer_list[0].filepath_template
        }

        let merged_display_options = (
          parsed_json.appearance ||
          parsed_json.border_appearance ||
          parsed_json.display_options ||
          item.appearance ||
          item.border_appearance ||
          item.display_options
        )
          ? {
              ...(parsed_json.appearance || {}),
              ...(parsed_json.border_appearance || {}),
              ...(parsed_json.display_options || {}),
              ...(item.appearance || {}),
              ...(item.border_appearance || {}),
              ...(item.display_options || {}),
            }
          : undefined

        parsed_layers[k] = {
          adm_level: item.adm_level !== undefined ? Number(item.adm_level) : undefined,
          available_years: years,
          bucket: item.bucket,
          can_be_uninhabited: Boolean(item.can_be_uninhabited ?? parsed_json.can_be_uninhabited),
          category: dataset_name,
          category_open: item.open !== undefined ? Boolean(item.open) : category_open,
          category_type: (item.category_type || parsed_json.category_type) as 'continuous' | 'discrete' | undefined,
          composite_datasets: Array.isArray(item.composite_datasets) ? item.composite_datasets : undefined,
          default_indicator: item.default_indicator,
          default_render_mode: item.default_render_mode,
          default_source: item.default_source,
          default_unified_tiers: item.default_unified_tiers,
          dejure: item.dejure !== undefined ? Boolean(item.dejure) : undefined,
          description: desc_text,
          display_options: merged_display_options,
          domain: Array.isArray(item.domain) ? item.domain : undefined,
          encoding: item.encoding || 'float32',
          filepath_template: resolved_template,
          filepaths: has_filepaths ? resolved_filepaths : undefined,
          hide_colourbar: Boolean(item.hide_colourbar ?? item.hide_colorbar ?? (item.show_colourbar === false || item.show_colorbar === false)),
          hide_description: Boolean(item.hide_description),
          icon: item.icon || getLayerIcon(k),
          id: k,
          interpolation: item.interpolation,
          is_subadmin: item.is_subadmin !== undefined ? Boolean(item.is_subadmin) : undefined,
          legend: item.legend,
          midpoint: item.midpoint !== undefined ? Number(item.midpoint) : (item.legend?.midpoint !== undefined ? Number(item.legend.midpoint) : undefined),
          name: item.name || k,
          non_land_mask_layer: item.non_land_mask_layer !== undefined
            ? (item.non_land_mask_layer === false || item.non_land_mask_layer === null ? null : String(item.non_land_mask_layer))
            : (parsed_json.non_land_mask_layer !== undefined
              ? (parsed_json.non_land_mask_layer === false || parsed_json.non_land_mask_layer === null ? null : String(parsed_json.non_land_mask_layer))
              : undefined),
          non_land_opacity: item.non_land_opacity !== undefined
            ? Number(item.non_land_opacity)
            : (parsed_json.non_land_opacity !== undefined ? Number(parsed_json.non_land_opacity) : undefined),
          permissions: item.permissions ? (Array.isArray(item.permissions) ? item.permissions : [item.permissions]) : ['default'],
          pixel_offset: item.pixel_offset,
          property_fields: item.property_fields || parsed_json.property_fields,
          render_modes: Array.isArray(item.render_modes) ? item.render_modes : undefined,
          requires_spatial_join: item.requires_spatial_join !== undefined ? Boolean(item.requires_spatial_join) : undefined,
          sub_layers: sub_layer_list.length > 0 ? sub_layer_list : undefined,
          sync_month_with_timeline: item.sync_month_with_timeline !== undefined ? Boolean(item.sync_month_with_timeline) : undefined,
          threshold: item.threshold !== undefined
            ? Number(item.threshold)
            : (item.min_threshold !== undefined
              ? Number(item.min_threshold)
              : (parsed_json.threshold !== undefined
                ? Number(parsed_json.threshold)
                : (parsed_json.min_threshold !== undefined ? Number(parsed_json.min_threshold) : undefined))),
          type: layer_type,
          unit: item.unit,
          variable_selectors: selectors,
          vector_filepath_template: resolved_vector_template,
          versions: parsed_versions,
        }
      }
    }
  }

  console.log(`[LayerParser] Successfully parsed ${Object.keys(parsed_layers).length} primary layers with ${file_cache.size} indexed raster keyframe files.`)

  //Return statement
  return {
    file_cache,
    layers: parsed_layers,
    resolved_roots,
  }
}


/**
 * Loads and resolves root folder definitions from common/layers/filepath_defines.json5.
 *
 * @param {string} [arg0_config_dir]
 *
 * @returns {Record<string, string>}
 */
export let loadResolvedRootFolders = function (
  arg0_config_dir?: string
): Record<string, string> {
  //Return statement
  return FilepathDefines.get(arg0_config_dir).root_folders
}
