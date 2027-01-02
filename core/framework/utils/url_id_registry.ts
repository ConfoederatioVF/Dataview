/**
 * Isomorphic permanent numeric URL ID registry and taken-ranges validator.
 *
 * Pure TypeScript module with zero DOM or Node.js `fs` dependencies so both client
 * bundles (via `core/framework/config/url_ids_client.ts`) and Node.js server middleware
 * (via `core/server/url_ids_server.ts`) share identical bidirectional resolution,
 * `legacy_keys` aliasing, `redirect_to` chain following, and integrity checks.
 *
 * @module core/framework/utils/url_id_registry
 */

export type UrlIdStatus = 'active' | 'aliased' | 'retired'

export interface UrlIdRangeEntry {
  allocated_date: string
  max: number
  min: number
  notes?: string
  owner: string
  status: 'active' | 'reserved' | 'retired'
}

export interface UrlIdEntry {
  id: number
  key: string
  legacy_keys?: string[]
  redirect_to?: number
  since: string
  status: UrlIdStatus
}

export type UrlIdNamespace =
  | 'basemaps'
  | 'border_datasets'
  | 'border_line_styles'
  | 'bounds_modes'
  | 'capital_color_modes'
  | 'downsample_methods'
  | 'layers'
  | 'legend_positions'
  | 'palettes'
  | 'projections'
  | 'render_modes'
  | 'rsna_buckets'
  | 'rsna_granularities'
  | 'rsna_sources'
  | 'scale_types'
  | 'spike_scale_modes'
  | 'stadester_color_modes'
  | 'stadester_datasets'
  | 'variable_selector_keys'

export interface UrlIdRegistryData {
  namespaces: Record<UrlIdNamespace, UrlIdEntry[]>
  schema_version: number
  taken_ranges: Record<string, UrlIdRangeEntry[]>
  variable_selector_options: Record<string, UrlIdEntry[]>
}

export interface UrlIdValidationResult {
  errors: string[]
  valid: boolean
  warnings: string[]
}

interface CompiledNamespaceIndex {
  by_id: Map<number, UrlIdEntry>
  by_key: Map<string, UrlIdEntry>
  by_key_lower: Map<string, UrlIdEntry>
}

interface CompiledRegistry {
  namespaces: Record<string, CompiledNamespaceIndex>
  raw: UrlIdRegistryData
  selector_options: Record<string, CompiledNamespaceIndex>
}

let compiled_registry: CompiledRegistry | null = null
let warned_unregistered_keys = new Set<string>()


/**
 * Builds fast lookup maps for an array of `UrlIdEntry` items.
 *
 * @param {UrlIdEntry[]} arg0_entries
 *
 * @returns {CompiledNamespaceIndex}
 */
function compileNamespaceEntries (arg0_entries: UrlIdEntry[]): CompiledNamespaceIndex {
  //Convert from parameters
  let entries = Array.isArray(arg0_entries) ? arg0_entries : []

  //Declare local instance variables
  let by_id = new Map<number, UrlIdEntry>()
  let by_key = new Map<string, UrlIdEntry>()
  let by_key_lower = new Map<string, UrlIdEntry>()

  //Function body
  for (let i = 0; i < entries.length; i++) {
    let entry = entries[i]
    if (!entry || !Number.isInteger(entry.id) || typeof entry.key !== 'string')
      continue

    by_id.set(entry.id, entry)

    if (!by_key.has(entry.key))
      by_key.set(entry.key, entry)
    let lower_key = entry.key.toLowerCase()
    if (!by_key_lower.has(lower_key))
      by_key_lower.set(lower_key, entry)

    if (Array.isArray(entry.legacy_keys)) {
      for (let x = 0; x < entry.legacy_keys.length; x++) {
        let legacy = entry.legacy_keys[x]
        if (!legacy)
          continue
        if (!by_key.has(legacy))
          by_key.set(legacy, entry)
        let lower_legacy = legacy.toLowerCase()
        if (!by_key_lower.has(lower_legacy))
          by_key_lower.set(lower_legacy, entry)
      }
    }
  }

  //Return statement
  return { by_id, by_key, by_key_lower }
}


/**
 * Follows optional `redirect_to` pointers safely (with cycle detection) to return the terminal active entry.
 *
 * @param {CompiledNamespaceIndex} arg0_index
 * @param {UrlIdEntry} arg1_entry
 *
 * @returns {UrlIdEntry}
 */
function followRedirectChain (
  arg0_index: CompiledNamespaceIndex,
  arg1_entry: UrlIdEntry
): UrlIdEntry {
  //Convert from parameters
  let current = arg1_entry
  let index = arg0_index

  //Declare local instance variables
  let visited = new Set<number>()

  //Function body
  for (let i = 0; i < 16; i++) {
    if (current.redirect_to === undefined || !Number.isInteger(current.redirect_to))
      break
    if (visited.has(current.id))
      break
    visited.add(current.id)
    let next_entry = index.by_id.get(current.redirect_to)
    if (!next_entry)
      break
    current = next_entry
  }

  //Return statement
  return current
}


/**
 * Returns the raw `UrlIdRegistryData` currently installed, or `null` if uninitialised.
 *
 * @returns {UrlIdRegistryData | null}
 */
export function getUrlIdRegistryData (): UrlIdRegistryData | null {
  //Return statement
  return compiled_registry ? compiled_registry.raw : null
}


/**
 * Initialises (or hot-reloads) the shared in-memory numeric URL ID registry.
 *
 * @param {UrlIdRegistryData} arg0_data
 *
 * @returns {void}
 */
export function initUrlIdRegistry (arg0_data: UrlIdRegistryData): void {
  //Convert from parameters
  let data = arg0_data

  //Guard clauses
  if (!data || typeof data !== 'object' || !data.namespaces) {
    console.error('[UrlIdRegistry] Invalid registry payload supplied to initUrlIdRegistry().')
    return
  }

  //Declare local instance variables
  let namespaces: Record<string, CompiledNamespaceIndex> = {}
  let ns_keys = Object.keys(data.namespaces)
  let selector_options: Record<string, CompiledNamespaceIndex> = {}

  //Function body
  for (let i = 0; i < ns_keys.length; i++) {
    let ns_key = ns_keys[i]
    namespaces[ns_key] = compileNamespaceEntries((data.namespaces as Record<string, UrlIdEntry[]>)[ns_key] || [])
  }

  if (data.variable_selector_options && typeof data.variable_selector_options === 'object') {
    let opt_keys = Object.keys(data.variable_selector_options)
    for (let i = 0; i < opt_keys.length; i++) {
      let opt_key = opt_keys[i]
      selector_options[opt_key] = compileNamespaceEntries(data.variable_selector_options[opt_key] || [])
    }
  }

  compiled_registry = {
    namespaces,
    raw: data,
    selector_options,
  }
}


/**
 * Resolves a numeric ID (or legacy/canonical string token) inside a namespace into its active canonical key.
 * Follows `redirect_to` chains and `legacy_keys` aliases transparently.
 *
 * @param {UrlIdNamespace} arg0_namespace
 * @param {string | number | undefined | null} arg1_token
 *
 * @returns {string | undefined}
 */
export function resolveUrlTokenToKey (
  arg0_namespace: UrlIdNamespace,
  arg1_token: string | number | undefined | null
): string | undefined {
  //Convert from parameters
  let namespace = arg0_namespace
  let raw_token = arg1_token

  //Guard clauses
  if (raw_token === undefined || raw_token === null || raw_token === '')
    return undefined
  if (!compiled_registry)
    return undefined

  //Declare local instance variables
  let index = compiled_registry.namespaces[namespace]
  let str_token = String(raw_token).trim()

  //Guard clauses
  if (!index || !str_token)
    return undefined

  //Function body
  if (/^\d+$/.test(str_token)) {
    let num_id = parseInt(str_token, 10)
    let entry = index.by_id.get(num_id)
    if (entry)
      return followRedirectChain(index, entry).key
    return undefined
  }

  let exact_entry = index.by_key.get(str_token) || index.by_key_lower.get(str_token.toLowerCase())
  if (exact_entry)
    return followRedirectChain(index, exact_entry).key

  //Return statement
  return undefined
}


/**
 * Resolves a live string key inside a namespace into its permanent numeric ID.
 * Returns `undefined` when not registered (allowing callers to fall back gracefully to string encoding).
 *
 * @param {UrlIdNamespace} arg0_namespace
 * @param {string | undefined | null} arg1_key
 * @param {boolean} [arg2_warn_if_missing=false]
 *
 * @returns {number | undefined}
 */
export function resolveUrlKeyToId (
  arg0_namespace: UrlIdNamespace,
  arg1_key: string | undefined | null,
  arg2_warn_if_missing: boolean = false
): number | undefined {
  //Convert from parameters
  let key = arg1_key ? String(arg1_key).trim() : ''
  let namespace = arg0_namespace
  let warn_if_missing = Boolean(arg2_warn_if_missing)

  //Guard clauses
  if (!key || !compiled_registry)
    return undefined

  //Declare local instance variables
  let index = compiled_registry.namespaces[namespace]

  //Guard clauses
  if (!index)
    return undefined

  //Function body
  let entry = index.by_key.get(key) || index.by_key_lower.get(key.toLowerCase())
  if (entry)
    return followRedirectChain(index, entry).id

  if (warn_if_missing) {
    let warn_sig = `${namespace}:${key}`
    if (!warned_unregistered_keys.has(warn_sig)) {
      warned_unregistered_keys.add(warn_sig)
      console.warn(`[UrlIdRegistry] Unregistered key "${key}" in namespace "${namespace}"; falling back to string token. Assign a permanent ID in common/url/url_ids.json5.`)
    }
  }

  //Return statement
  return undefined
}


/**
 * Resolves a variable selector option key (`"agriculture"`, `"f"`, `"05"`, etc.) to its permanent numeric ID.
 *
 * @param {string} arg0_selector_key
 * @param {string} arg1_option_key
 *
 * @returns {number | undefined}
 */
export function resolveSelectorOptionKeyToId (
  arg0_selector_key: string,
  arg1_option_key: string
): number | undefined {
  //Convert from parameters
  let option_key = String(arg1_option_key || '').trim()
  let selector_key = String(arg0_selector_key || '').trim()

  //Guard clauses
  if (!selector_key || !option_key || !compiled_registry)
    return undefined

  //Declare local instance variables
  let index = compiled_registry.selector_options[selector_key]

  //Guard clauses
  if (!index)
    return undefined

  //Function body
  let entry = index.by_key.get(option_key) || index.by_key_lower.get(option_key.toLowerCase())

  //Return statement
  return entry ? followRedirectChain(index, entry).id : undefined
}


/**
 * Resolves a variable selector option token (numeric ID or string) into its canonical option key.
 *
 * @param {string} arg0_selector_key
 * @param {string | number} arg1_token
 *
 * @returns {string | undefined}
 */
export function resolveSelectorOptionTokenToKey (
  arg0_selector_key: string,
  arg1_token: string | number
): string | undefined {
  //Convert from parameters
  let selector_key = String(arg0_selector_key || '').trim()
  let str_token = String(arg1_token ?? '').trim()

  //Guard clauses
  if (!selector_key || !str_token || !compiled_registry)
    return undefined

  //Declare local instance variables
  let index = compiled_registry.selector_options[selector_key]

  //Guard clauses
  if (!index)
    return undefined

  //Function body
  //Note: Age/month string keys like "01", "05", "10" have leading zeroes or collide with integer IDs.
  //Only interpret as numeric ID when matching canonical option ID; note age/month legacy strings with leading zero
  //like "00" / "01" / "05" / "09" are checked as exact string keys first when two digits with leading zero!
  if (/^0\d$/.test(str_token)) {
    let padded_entry = index.by_key.get(str_token)
    if (padded_entry)
      return followRedirectChain(index, padded_entry).key
  }

  if (/^\d+$/.test(str_token)) {
    let num_id = parseInt(str_token, 10)
    let entry = index.by_id.get(num_id)
    if (entry)
      return followRedirectChain(index, entry).key
    //Fallback if legacy string like "25" or "80" exceeded numeric ID range
    let fallback_entry = index.by_key.get(str_token)
    if (fallback_entry)
      return followRedirectChain(index, fallback_entry).key
    return undefined
  }

  let exact_entry = index.by_key.get(str_token) || index.by_key_lower.get(str_token.toLowerCase())

  //Return statement
  return exact_entry ? followRedirectChain(index, exact_entry).key : undefined
}


/**
 * Validates the permanent numeric URL ID registry for duplicates, range overlaps,
 * out-of-range IDs, dangling redirects, and optional coverage against live layer definitions.
 *
 * @param {UrlIdRegistryData} [arg0_data]
 * @param {string[]} [arg1_live_layer_ids]
 *
 * @returns {UrlIdValidationResult}
 */
export function validateUrlIdRegistry (
  arg0_data?: UrlIdRegistryData,
  arg1_live_layer_ids?: string[]
): UrlIdValidationResult {
  //Convert from parameters
  let data = arg0_data || (compiled_registry ? compiled_registry.raw : null)
  let live_layer_ids = Array.isArray(arg1_live_layer_ids) ? arg1_live_layer_ids : []

  //Declare local instance variables
  let errors: string[] = []
  let warnings: string[] = []

  //Guard clauses
  if (!data || !data.namespaces) {
    errors.push('URL ID registry data is missing or uninitialised.')
    return { errors, valid: false, warnings }
  }

  //Function body
  //1. Validate taken_ranges for overlaps and invalid bounds
  let range_groups = Object.keys(data.taken_ranges || {})
  for (let i = 0; i < range_groups.length; i++) {
    let group_name = range_groups[i]
    let ranges = data.taken_ranges[group_name] || []
    let sorted = [...ranges].sort((arg0_a, arg1_b) => arg0_a.min - arg1_b.min)
    for (let x = 0; x < sorted.length; x++) {
      let cur = sorted[x]
      if (!Number.isInteger(cur.min) || !Number.isInteger(cur.max) || cur.min > cur.max || cur.min < 0)
        errors.push(`Invalid range [${cur.min}, ${cur.max}] in taken_ranges.${group_name}.`)
      if (x > 0 && cur.min <= sorted[x - 1].max)
        errors.push(`Overlapping ranges [${sorted[x - 1].min}, ${sorted[x - 1].max}] and [${cur.min}, ${cur.max}] in taken_ranges.${group_name}.`)
    }
  }

  //2. Validate every namespace for duplicate IDs, duplicate active keys, dangling redirects, and range compliance
  let ns_keys = Object.keys(data.namespaces) as UrlIdNamespace[]
  for (let i = 0; i < ns_keys.length; i++) {
    let ns_key = ns_keys[i]
    let entries = data.namespaces[ns_key] || []
    let ranges = data.taken_ranges[ns_key] || data.taken_ranges.display_enums || []
    let seen_ids = new Set<number>()
    let seen_active_keys = new Set<string>()
    let id_set = new Set<number>(entries.map((arg0_e) => arg0_e.id))

    for (let x = 0; x < entries.length; x++) {
      let entry = entries[x]
      if (!Number.isInteger(entry.id) || entry.id < 0)
        errors.push(`Invalid numeric ID "${entry.id}" in namespace "${ns_key}".`)
      if (seen_ids.has(entry.id))
        errors.push(`Duplicate numeric ID ${entry.id} in namespace "${ns_key}".`)
      seen_ids.add(entry.id)

      if (entry.status === 'active') {
        if (seen_active_keys.has(entry.key))
          errors.push(`Duplicate active key "${entry.key}" in namespace "${ns_key}".`)
        seen_active_keys.add(entry.key)
      }

      if (entry.redirect_to !== undefined && !id_set.has(entry.redirect_to))
        errors.push(`Entry ${entry.id} ("${entry.key}") in "${ns_key}" redirects to unknown ID ${entry.redirect_to}.`)

      if (ranges.length > 0) {
        let in_range = ranges.some((arg0_r) => entry.id >= arg0_r.min && entry.id <= arg0_r.max)
        if (!in_range)
          errors.push(`ID ${entry.id} ("${entry.key}") in "${ns_key}" falls outside declared taken_ranges.`)
      }
    }
  }

  //3. Validate variable_selector_options for duplicate IDs and keys per dimension
  let opt_dims = Object.keys(data.variable_selector_options || {})
  for (let i = 0; i < opt_dims.length; i++) {
    let dim = opt_dims[i]
    let entries = data.variable_selector_options[dim] || []
    let seen_ids = new Set<number>()
    let seen_keys = new Set<string>()
    for (let x = 0; x < entries.length; x++) {
      let entry = entries[x]
      if (seen_ids.has(entry.id))
        errors.push(`Duplicate option ID ${entry.id} in variable_selector_options.${dim}.`)
      seen_ids.add(entry.id)
      if (entry.status === 'active' && seen_keys.has(entry.key))
        errors.push(`Duplicate active option key "${entry.key}" in variable_selector_options.${dim}.`)
      seen_keys.add(entry.key)
    }
  }

  //4. Warn on any live layer ID missing a permanent numeric assignment
  if (live_layer_ids.length > 0) {
    let layer_index = compileNamespaceEntries(data.namespaces.layers || [])
    for (let i = 0; i < live_layer_ids.length; i++) {
      let lid = live_layer_ids[i]
      if (!layer_index.by_key.has(lid))
        warnings.push(`Live layer "${lid}" has no permanent numeric ID in common/url/url_ids.json5.`)
    }
  }

  //Return statement
  return {
    errors,
    valid: errors.length === 0,
    warnings,
  }
}
