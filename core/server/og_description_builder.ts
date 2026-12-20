/**
 * Modular OpenGraph description sentence builder driven by `common/og/og.json5`.
 *
 * Composes the active mapmodes sentence (terminated with a full stop) followed by
 * configurable modular sentences summarising enabled user settings (projection,
 * basemap, camera tilt, palette, scale, binning, isolated category, Stadestér /
 * Atlas / analytical overlay overrides) using `£token£` placeholders and European
 * decimal semantic abbreviations (`k`, `M`, `B`, `T`).
 *
 * @module core/server/og_description_builder
 */

import type { ParsedUrlState } from '../framework/utils/url_state.ts'
import type { ParsedDataLayer } from './layer_parser.ts'

export interface OgDescriptionSentenceGroup {
  clauses: string[]
  id: string
  prefix?: string
}

export interface OgDescriptionFormatConfig {
  clause_separator: string
  clauses: Record<string, string>
  fallback_mapmode: string
  final_clause_conjunction: string
  include_default_projection: boolean
  labels: {
    basemaps: Record<string, string>
    border_line_styles: Record<string, string>
    downsample_methods: Record<string, string>
    projections: Record<string, string>
    rsna_granularities: Record<string, string>
    rsna_sources: Record<string, string>
    spike_scale_modes: Record<string, string>
    stadester_color_modes: Record<string, string>
  }
  mapmodes_separator: string
  mapmodes_template: string
  max_description_length: number
  sentence_groups: OgDescriptionSentenceGroup[]
  sentence_separator: string
  sentence_terminator: string
}

export let DEFAULT_OG_DESCRIPTION_FORMAT: OgDescriptionFormatConfig = {
  clause_separator: ', ',
  clauses: {
    basemap: '£basemap£ basemap',
    basemap_none: 'no basemap',
    binning: 'binned to £width£×£height£ (£method£)',
    borders_style: '£style£ borders',
    bounds_absolute: 'absolute bounds',
    bounds_manual: 'manual bounds (£range£)',
    bounds_percentile: 'percentile bounds',
    camera_bearing: 'rotated £bearing£°',
    camera_tilt: 'tilted £pitch£°',
    camera_tilt_bearing: 'tilted £pitch£° (bearing £bearing£°)',
    clip_max: 'clipped upper bound',
    graticule_off: 'graticule hidden',
    isolated_category: 'isolating £category£',
    manual_month: 'manual month selection',
    opacity: '£opacity£% opacity',
    outlier_settings: 'top £top_pct£% outliers',
    palette: '£palette£ palette',
    palette_inverted: 'inverted £palette£ palette',
    performant_mode: 'performant mode',
    projection: '£projection£ projection',
    rsna_settings: 'rSNA (£details£)',
    scale_linear: 'linear scale',
    scale_pseudo_log: 'pseudo-log scale',
    selected_countries: 'countries: £countries£',
    snap_to_keyframes: 'keyframe snapping',
    spike_settings: '£details£ elevation',
    stadester_all_cities: 'with all settlements displayed',
    stadester_capitals_off: 'capitals hidden',
    stadester_capitals_underlined: 'underlined capitals',
    stadester_color_mode: 'cities by £mode£',
    stadester_halo: 'hollow city halos',
    stadester_labels_off: 'city labels hidden',
    stadester_max_cities: 'up to £count£ cities',
    stadester_min_pop: 'min. city pop. £pop£',
    ui_hidden: 'UI hidden',
  },
  fallback_mapmode: 'Default',
  final_clause_conjunction: ' and ',
  include_default_projection: false,
  labels: {
    basemaps: {
      dark: 'Dark',
      light: 'Light',
      none: 'No',
      satellite: 'Satellite',
      topo: 'Topographic',
    },
    border_line_styles: {
      dashed: 'dashed',
      dotted: 'dotted',
      solid: 'solid',
    },
    downsample_methods: {
      average: 'average',
      maximum: 'maximum',
      minimum: 'minimum',
      near: 'nearest',
    },
    projections: {
      EqualEarth: 'Equal Earth',
      Equirectangular: 'Equirectangular',
      Globe: 'Globe',
      Mercator: 'Mercator',
    },
    rsna_granularities: {
      active: 'active',
      city: 'city',
      country: 'country',
      subadmin: 'subadmin',
    },
    rsna_sources: {
      all: 'all sources',
      br_mitchell: 'BR Mitchell',
      global_collaboratory: 'Global Collaboratory',
      harmonised: 'harmonised',
      wid: 'WID',
    },
    spike_scale_modes: {
      blend: 'blended',
      linear: 'linear',
      percentile: 'percentile',
    },
    stadester_color_modes: {
      continent: 'continent',
      growth: 'growth',
      population: 'population',
      region: 'region',
    },
  },
  mapmodes_separator: ', ',
  mapmodes_template: '£mapmodes£.',
  max_description_length: 300,
  sentence_groups: [
    {
      clauses: ['projection', 'basemap', 'camera_tilt', 'graticule_off', 'performant_mode', 'ui_hidden'],
      id: 'view_and_projection',
      prefix: '',
    },
    {
      clauses: ['palette', 'scale', 'bounds', 'opacity', 'clip_max', 'binning', 'isolated_category', 'manual_month', 'snap_to_keyframes'],
      id: 'visualisation_and_binning',
      prefix: '',
    },
    {
      clauses: ['stadester_color_mode', 'stadester_min_pop', 'stadester_max_cities', 'stadester_style', 'stadester_labels_off', 'stadester_capitals', 'borders_style', 'spike_settings', 'outlier_settings', 'selected_countries', 'rsna_settings'],
      id: 'overlay_settings',
      prefix: '',
    },
  ],
  sentence_separator: ' ',
  sentence_terminator: '.',
}


/**
 * Builds the complete modular OpenGraph description string from active mapmode labels
 * and non-default/enabled user settings according to `common/og/og.json5`.
 *
 * @param {string[]} arg0_mapmode_items
 * @param {ParsedUrlState} arg1_parsed
 * @param {ParsedDataLayer | null} arg2_primary_layer
 * @param {OgDescriptionFormatConfig} [arg3_format_cfg]
 *
 * @returns {string}
 */
export function buildModularOgDescription (
  arg0_mapmode_items: string[],
  arg1_parsed: ParsedUrlState,
  arg2_primary_layer: ParsedDataLayer | null,
  arg3_format_cfg?: Partial<OgDescriptionFormatConfig>
): string {
  //Convert from parameters
  let fmt = mergeDescriptionFormat(arg3_format_cfg)
  let mapmode_items = Array.isArray(arg0_mapmode_items) ? arg0_mapmode_items.filter(Boolean) : []
  let parsed = arg1_parsed
  let primary_layer = arg2_primary_layer

  //Declare local instance variables
  let mapmodes_joined = mapmode_items.length > 0
    ? mapmode_items.join(fmt.mapmodes_separator)
    : (primary_layer?.name || fmt.fallback_mapmode || 'Default')
  let mapmodes_sentence = interpolateTemplate(fmt.mapmodes_template || '£mapmodes£.', {
    mapmodes: mapmodes_joined,
  }).trim()
  let sentences: string[] = [mapmodes_sentence]

  //Function body
  let resolved_clauses = resolveActiveSettingClauses(parsed, primary_layer, fmt)
  let groups = Array.isArray(fmt.sentence_groups) ? fmt.sentence_groups : []

  for (let i = 0; i < groups.length; i++) {
    let group = groups[i]
    if (!group || !Array.isArray(group.clauses))
      continue

    let active_group_clauses: string[] = []
    for (let x = 0; x < group.clauses.length; x++) {
      let clause_id = group.clauses[x]
      let text = resolved_clauses[clause_id]
      if (text && text.trim().length > 0)
        active_group_clauses.push(text.trim())
    }

    if (active_group_clauses.length === 0)
      continue

    let joined = joinClausesNaturally(active_group_clauses, fmt.clause_separator, fmt.final_clause_conjunction)
    let prefixed = group.prefix ? `${group.prefix}${joined}` : capitaliseSentence(joined)
    let terminated = ensureTerminator(prefixed, fmt.sentence_terminator)
    sentences.push(terminated)
  }

  let combined = sentences.join(fmt.sentence_separator)
  let max_len = Math.max(80, fmt.max_description_length || 300)
  if (combined.length > max_len) {
    //Drop trailing optional setting sentences gracefully before falling back to ellipsis truncation
    let trimmed_sentences = [sentences[0]]
    for (let i = 1; i < sentences.length; i++) {
      let candidate = `${trimmed_sentences.join(fmt.sentence_separator)}${fmt.sentence_separator}${sentences[i]}`
      if (candidate.length <= max_len)
        trimmed_sentences.push(sentences[i])
      else
        break
    }
    combined = trimmed_sentences.join(fmt.sentence_separator)
    if (combined.length > max_len)
      combined = `${combined.slice(0, max_len - 1).trimEnd()}…`
  }

  //Return statement
  return combined
}


/**
 * Capitalises the first alphabetic character of a sentence unless it begins with a known case-sensitive prefix (`rSNA`).
 *
 * @param {string} arg0_text
 *
 * @returns {string}
 */
function capitaliseSentence (arg0_text: string): string {
  //Convert from parameters
  let text = String(arg0_text || '').trim()

  //Guard clauses
  if (!text)
    return ''
  if (text.startsWith('rSNA'))
    return text

  //Return statement
  return text.charAt(0).toUpperCase() + text.slice(1)
}


/**
 * Ensures a sentence finishes with the configured terminator without doubling punctuation.
 *
 * @param {string} arg0_text
 * @param {string} arg1_terminator
 *
 * @returns {string}
 */
function ensureTerminator (arg0_text: string, arg1_terminator: string): string {
  //Convert from parameters
  let terminator = arg1_terminator ?? '.'
  let text = String(arg0_text || '').trim()

  //Guard clauses
  if (!text || !terminator)
    return text
  if (text.endsWith('.') || text.endsWith('!') || text.endsWith('?'))
    return text

  //Return statement
  return `${text}${terminator}`
}


/**
 * Formats numbers using European decimals and semantic abbreviations (`k`, `M`, `B`, `T`).
 *
 * @param {number} arg0_value
 *
 * @returns {string}
 */
function formatSemanticNumber (arg0_value: number): string {
  //Convert from parameters
  let value = arg0_value

  //Guard clauses
  if (!Number.isFinite(value))
    return '0'

  //Declare local instance variables
  let abs_val = Math.abs(value)
  let sign = value < 0 ? '-' : ''

  //Function body
  let formatDec = (arg0_scaled: number, arg1_suffix: string): string => {
    let rounded = arg0_scaled >= 100 ? Math.round(arg0_scaled).toString() : arg0_scaled.toFixed(1).replace(/\.0$/, '')
    return `${sign}${rounded.replace('.', ',')}${arg1_suffix}`
  }

  //Return statement
  if (abs_val >= 1e12)
    return formatDec(abs_val/1e12, 'T')
  if (abs_val >= 1e9)
    return formatDec(abs_val/1e9, 'B')
  if (abs_val >= 1e6)
    return formatDec(abs_val/1e6, 'M')
  if (abs_val >= 1e3)
    return formatDec(abs_val/1e3, 'k')
  return `${sign}${String(Math.round(abs_val*10)/10).replace('.', ',')}`
}


/**
 * Replaces `£token£` placeholders inside a clause template string.
 *
 * @param {string} arg0_template
 * @param {Record<string, string>} arg1_vars
 *
 * @returns {string}
 */
function interpolateTemplate (arg0_template: string, arg1_vars: Record<string, string>): string {
  //Convert from parameters
  let template = String(arg0_template || '')
  let vars = arg1_vars || {}

  //Guard clauses
  if (!template)
    return ''

  //Return statement
  return template.replace(/£([a-zA-Z0-9_]+)£/g, (arg0_full, arg1_key) => {
    if (vars[arg1_key] !== undefined)
      return vars[arg1_key]
    return arg0_full
  })
}


/**
 * Joins an array of clause strings cleanly with `, ` and a non-Oxford British English final ` and `.
 *
 * @param {string[]} arg0_clauses
 * @param {string} arg1_sep
 * @param {string} arg2_conjunction
 *
 * @returns {string}
 */
function joinClausesNaturally (
  arg0_clauses: string[],
  arg1_sep: string,
  arg2_conjunction: string
): string {
  //Convert from parameters
  let clauses = arg0_clauses
  let conjunction = arg2_conjunction || ' and '
  let sep = arg1_sep || ', '

  //Guard clauses
  if (clauses.length === 0)
    return ''
  if (clauses.length === 1)
    return clauses[0]

  //Function body
  let last_clause = clauses[clauses.length - 1]
  let is_prepositional_tail = /^(?:with|without)\s+/i.test(last_clause)
  if (is_prepositional_tail) {
    if (clauses.length === 2)
      return `${clauses[0]} ${last_clause}`
    return `${joinClausesNaturally(clauses.slice(0, -1), sep, conjunction)}${sep}${last_clause}`
  }

  if (clauses.length === 2)
    return `${clauses[0]}${conjunction}${last_clause}`

  //Return statement
  return `${clauses.slice(0, -1).join(sep)}${conjunction}${last_clause}`
}


/**
 * Deep-merges user overrides from `common/og/og.json5` onto `DEFAULT_OG_DESCRIPTION_FORMAT`.
 *
 * @param {Partial<OgDescriptionFormatConfig>} [arg0_override]
 *
 * @returns {OgDescriptionFormatConfig}
 */
export function mergeDescriptionFormat (
  arg0_override?: Partial<OgDescriptionFormatConfig>
): OgDescriptionFormatConfig {
  //Convert from parameters
  let ov = arg0_override || {}

  //Return statement
  return {
    clause_separator: ov.clause_separator ?? DEFAULT_OG_DESCRIPTION_FORMAT.clause_separator,
    clauses: {
      ...DEFAULT_OG_DESCRIPTION_FORMAT.clauses,
      ...(ov.clauses && typeof ov.clauses === 'object' ? ov.clauses : {}),
    },
    fallback_mapmode: ov.fallback_mapmode ?? DEFAULT_OG_DESCRIPTION_FORMAT.fallback_mapmode,
    final_clause_conjunction: ov.final_clause_conjunction ?? DEFAULT_OG_DESCRIPTION_FORMAT.final_clause_conjunction,
    include_default_projection: ov.include_default_projection ?? DEFAULT_OG_DESCRIPTION_FORMAT.include_default_projection,
    labels: {
      basemaps: { ...DEFAULT_OG_DESCRIPTION_FORMAT.labels.basemaps, ...(ov.labels?.basemaps || {}) },
      border_line_styles: { ...DEFAULT_OG_DESCRIPTION_FORMAT.labels.border_line_styles, ...(ov.labels?.border_line_styles || {}) },
      downsample_methods: { ...DEFAULT_OG_DESCRIPTION_FORMAT.labels.downsample_methods, ...(ov.labels?.downsample_methods || {}) },
      projections: { ...DEFAULT_OG_DESCRIPTION_FORMAT.labels.projections, ...(ov.labels?.projections || {}) },
      rsna_granularities: { ...DEFAULT_OG_DESCRIPTION_FORMAT.labels.rsna_granularities, ...(ov.labels?.rsna_granularities || {}) },
      rsna_sources: { ...DEFAULT_OG_DESCRIPTION_FORMAT.labels.rsna_sources, ...(ov.labels?.rsna_sources || {}) },
      spike_scale_modes: { ...DEFAULT_OG_DESCRIPTION_FORMAT.labels.spike_scale_modes, ...(ov.labels?.spike_scale_modes || {}) },
      stadester_color_modes: { ...DEFAULT_OG_DESCRIPTION_FORMAT.labels.stadester_color_modes, ...(ov.labels?.stadester_color_modes || {}) },
    },
    mapmodes_separator: ov.mapmodes_separator ?? DEFAULT_OG_DESCRIPTION_FORMAT.mapmodes_separator,
    mapmodes_template: ov.mapmodes_template ?? DEFAULT_OG_DESCRIPTION_FORMAT.mapmodes_template,
    max_description_length: ov.max_description_length ?? DEFAULT_OG_DESCRIPTION_FORMAT.max_description_length,
    sentence_groups: Array.isArray(ov.sentence_groups) ? ov.sentence_groups : DEFAULT_OG_DESCRIPTION_FORMAT.sentence_groups,
    sentence_separator: ov.sentence_separator ?? DEFAULT_OG_DESCRIPTION_FORMAT.sentence_separator,
    sentence_terminator: ov.sentence_terminator ?? DEFAULT_OG_DESCRIPTION_FORMAT.sentence_terminator,
  }
}


/**
 * Evaluates all modular setting clauses for a parsed share URL against the configured templates.
 *
 * @param {ParsedUrlState} arg0_parsed
 * @param {ParsedDataLayer | null} arg1_primary_layer
 * @param {OgDescriptionFormatConfig} arg2_fmt
 *
 * @returns {Record<string, string>}
 */
function resolveActiveSettingClauses (
  arg0_parsed: ParsedUrlState,
  arg1_primary_layer: ParsedDataLayer | null,
  arg2_fmt: OgDescriptionFormatConfig
): Record<string, string> {
  //Convert from parameters
  let fmt = arg2_fmt
  let parsed = arg0_parsed
  let primary_layer = arg1_primary_layer

  //Declare local instance variables
  let clauses = fmt.clauses
  let labels = fmt.labels
  let out: Record<string, string> = {}

  //Function body
  //1. View & projection settings
  let proj = parsed.projection || 'Mercator'
  if (proj !== 'Mercator' || fmt.include_default_projection) {
    let proj_label = labels.projections[proj] || proj
    if (clauses.projection)
      out.projection = interpolateTemplate(clauses.projection, { projection: proj_label })
  }

  if (parsed.display?.basemap && parsed.display.basemap !== 'dark') {
    if (parsed.display.basemap === 'none') {
      if (clauses.basemap_none)
        out.basemap = clauses.basemap_none
    } else if (clauses.basemap) {
      let bm_label = labels.basemaps[parsed.display.basemap] || parsed.display.basemap
      out.basemap = interpolateTemplate(clauses.basemap, { basemap: bm_label })
    }
  }

  let pitch = parsed.camera?.pitch !== undefined ? Math.round(Math.abs(parsed.camera.pitch)) : 0
  let bearing = parsed.camera?.bearing !== undefined ? Math.round(parsed.camera.bearing) : 0
  if (pitch >= 5 && Math.abs(bearing) >= 5 && clauses.camera_tilt_bearing) {
    out.camera_tilt = interpolateTemplate(clauses.camera_tilt_bearing, {
      bearing: String(bearing),
      pitch: String(pitch),
    })
  } else if (pitch >= 5 && clauses.camera_tilt) {
    out.camera_tilt = interpolateTemplate(clauses.camera_tilt, { pitch: String(pitch) })
  } else if (Math.abs(bearing) >= 5 && clauses.camera_bearing) {
    out.camera_tilt = interpolateTemplate(clauses.camera_bearing, { bearing: String(bearing) })
  }

  if (parsed.display?.showGraticule === false && clauses.graticule_off)
    out.graticule_off = clauses.graticule_off
  if (parsed.display?.performantMode === true && clauses.performant_mode)
    out.performant_mode = clauses.performant_mode
  if (parsed.display?.uiVisible === false && clauses.ui_hidden)
    out.ui_hidden = clauses.ui_hidden

  //2. Visualisation & binning settings
  let vis = parsed.visualisation
  if (vis?.colorPalette) {
    let pal_tpl = vis.invertPalette ? (clauses.palette_inverted || clauses.palette) : clauses.palette
    if (pal_tpl)
      out.palette = interpolateTemplate(pal_tpl, { palette: vis.colorPalette })
  } else if (vis?.invertPalette && clauses.palette_inverted) {
    out.palette = interpolateTemplate(clauses.palette_inverted, { palette: 'default' })
  }

  if (vis?.scaleType === 'linear' && clauses.scale_linear)
    out.scale = clauses.scale_linear
  else if (vis?.scaleType === 'pseudo-log' && clauses.scale_pseudo_log)
    out.scale = clauses.scale_pseudo_log

  if (vis?.boundsMode === 'Percentile' && clauses.bounds_percentile) {
    out.bounds = clauses.bounds_percentile
  } else if (vis?.boundsMode === 'Absolute' && clauses.bounds_absolute) {
    out.bounds = clauses.bounds_absolute
  } else if ((vis?.minValOverride !== undefined || vis?.maxValOverride !== undefined) && clauses.bounds_manual) {
    let min_s = vis.minValOverride !== undefined ? vis.minValOverride.replace('.', ',') : 'auto'
    let max_s = vis.maxValOverride !== undefined ? vis.maxValOverride.replace('.', ',') : 'auto'
    out.bounds = interpolateTemplate(clauses.bounds_manual, { range: `${min_s}–${max_s}` })
  }

  if (vis?.opacity !== undefined && clauses.opacity)
    out.opacity = interpolateTemplate(clauses.opacity, { opacity: String(Math.round(vis.opacity*100)) })
  if (vis?.clipMax && clauses.clip_max)
    out.clip_max = clauses.clip_max
  if (vis?.snapToKeyframes && clauses.snap_to_keyframes)
    out.snap_to_keyframes = clauses.snap_to_keyframes

  if (parsed.binning?.enabled && clauses.binning) {
    let method_key = parsed.binning.method || 'average'
    let method_label = labels.downsample_methods[method_key] || method_key
    out.binning = interpolateTemplate(clauses.binning, {
      height: String(parsed.binning.height || 360),
      method: method_label,
      width: String(parsed.binning.width || 720),
    })
  }

  if (parsed.isolatedCategoryId !== undefined && parsed.isolatedCategoryId !== null && clauses.isolated_category) {
    let cat_name = resolveCategoryName(primary_layer, parsed.isolatedCategoryId)
    out.isolated_category = interpolateTemplate(clauses.isolated_category, { category: cat_name })
  }

  if (parsed.syncMonthWithTimeline === false && clauses.manual_month)
    out.manual_month = clauses.manual_month

  //3. Overlay-specific user settings
  let stad = parsed.stadester
  if (stad && stad.enabled !== false) {
    if (stad.colorMode && clauses.stadester_color_mode) {
      let mode_label = labels.stadester_color_modes[stad.colorMode] || stad.colorMode
      out.stadester_color_mode = interpolateTemplate(clauses.stadester_color_mode, { mode: mode_label })
    }
    if (stad.minPop !== undefined && clauses.stadester_min_pop)
      out.stadester_min_pop = interpolateTemplate(clauses.stadester_min_pop, { pop: formatSemanticNumber(stad.minPop) })
    if (stad.maxCities !== undefined) {
      if (stad.maxCities <= 0) {
        if (clauses.stadester_all_cities)
          out.stadester_max_cities = clauses.stadester_all_cities
      } else if (clauses.stadester_max_cities) {
        out.stadester_max_cities = interpolateTemplate(clauses.stadester_max_cities, { count: formatSemanticNumber(stad.maxCities) })
      }
    }
    if ((stad.filled === false || stad.halo === true) && clauses.stadester_halo)
      out.stadester_style = clauses.stadester_halo
    if (stad.showLabels === false && clauses.stadester_labels_off)
      out.stadester_labels_off = clauses.stadester_labels_off
    if (stad.showCapitals === false && clauses.stadester_capitals_off)
      out.stadester_capitals = clauses.stadester_capitals_off
    else if (stad.showCapitalUnderlines === true && clauses.stadester_capitals_underlined)
      out.stadester_capitals = clauses.stadester_capitals_underlined
  }

  let bord = parsed.borders
  if (bord && bord.enabled !== false && bord.lineStyle && bord.lineStyle !== 'solid' && clauses.borders_style) {
    let style_label = labels.border_line_styles[bord.lineStyle] || bord.lineStyle
    out.borders_style = interpolateTemplate(clauses.borders_style, { style: style_label })
  }

  if (parsed.heightmap?.enabled && clauses.spike_settings) {
    let sp_bits: string[] = []
    if (parsed.heightmap.resolutionArcmin !== undefined)
      sp_bits.push(`${parsed.heightmap.resolutionArcmin}-arcmin`)
    if (parsed.heightmap.heightScaleMode)
      sp_bits.push(labels.spike_scale_modes[parsed.heightmap.heightScaleMode] || parsed.heightmap.heightScaleMode)
    if (sp_bits.length > 0)
      out.spike_settings = interpolateTemplate(clauses.spike_settings, { details: sp_bits.join(' ') })
  }

  if (parsed.circleOverlay?.enabled && parsed.circleOverlay.percentileCutoff !== undefined && clauses.outlier_settings) {
    let top_pct = Math.max(0.1, Math.round((100 - parsed.circleOverlay.percentileCutoff)*10)/10)
    out.outlier_settings = interpolateTemplate(clauses.outlier_settings, {
      top_pct: String(top_pct).replace('.', ','),
    })
  }

  if (parsed.countriesMode && parsed.selectedCountryKeys && parsed.selectedCountryKeys.length > 0 && clauses.selected_countries) {
    let c_list = parsed.selectedCountryKeys.length <= 3
      ? parsed.selectedCountryKeys.join(', ')
      : `${parsed.selectedCountryKeys.slice(0, 2).join(', ')} +${parsed.selectedCountryKeys.length - 2}`
    out.selected_countries = interpolateTemplate(clauses.selected_countries, { countries: c_list })
  }

  if (parsed.rsna && clauses.rsna_settings) {
    let r_bits: string[] = []
    if (parsed.rsna.source)
      r_bits.push(labels.rsna_sources[parsed.rsna.source] || parsed.rsna.source)
    if (parsed.rsna.granularity)
      r_bits.push(labels.rsna_granularities[parsed.rsna.granularity] || parsed.rsna.granularity)
    if (parsed.rsna.windowYears !== undefined)
      r_bits.push(`${parsed.rsna.windowYears}-year window`)
    if (r_bits.length > 0)
      out.rsna_settings = interpolateTemplate(clauses.rsna_settings, { details: r_bits.join(', ') })
  }

  //Return statement
  return out
}


/**
 * Resolves a human-readable category name for `iso=<id>` from the primary layer's categorical legend.
 *
 * @param {ParsedDataLayer | null} arg0_layer
 * @param {number} arg1_category_id
 *
 * @returns {string}
 */
function resolveCategoryName (arg0_layer: ParsedDataLayer | null, arg1_category_id: number): string {
  //Convert from parameters
  let category_id = arg1_category_id
  let layer = arg0_layer

  //Function body
  let cats = layer?.legend?.categories
  if (Array.isArray(cats)) {
    for (let i = 0; i < cats.length; i++) {
      if (cats[i]?.id === category_id && cats[i]?.name)
        return String(cats[i].name)
    }
  }

  //Return statement
  return `Class ${category_id}`
}

