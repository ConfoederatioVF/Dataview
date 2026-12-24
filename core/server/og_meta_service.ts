/**
 * Server-side OpenGraph, Twitter Card, and social embed metadata formatter and HTML injector.
 *
 * Enforces base metadata at the root domain (with local root `og_banner.jpg`) and generates
 * dynamic date/mapmode metadata with dynamic preview screenshot URLs for shareable map links.
 *
 * @module core/server/og_meta_service
 */

import crypto from 'crypto'
import fs from 'fs'
import type { IncomingMessage } from 'http'
import JSON5 from 'json5'
import path from 'path'
import {
  normaliseBorderDatasetId,
  resolveBorderLayerFromDataset,
} from '../framework/geopng/types.ts'
import { resolveDefaultStadesterDataset, resolveStadesterVersionLabel } from '../framework/stadester/stadester_versions.ts'
import { UfDate } from '../framework/utils/uf_date.ts'
import {
  buildCanonicalCapturePath,
  isDateLockedToNow,
  parseUrlState,
  type ParsedUrlState,
} from '../framework/utils/url_state.ts'
import type { ParsedDataLayer } from './layer_parser.ts'
import {
  buildModularOgDescription,
  DEFAULT_OG_DESCRIPTION_FORMAT,
  mergeDescriptionFormat,
  type OgDescriptionFormatConfig,
} from './og_description_builder.ts'
import { ensureServerUrlIdRegistryLoaded } from './url_ids_server.ts'

export interface OgConfig {
  banner_filename: string
  banner_height: number
  banner_width: number
  base_description: string
  base_site_name: string
  base_title: string
  base_url: string
  cache_dir: string
  cache_max_entries: number
  cache_ttl_historical_ms: number
  cache_ttl_now_ms: number
  capture_browser_idle_ms: number
  capture_concurrency: number
  capture_height: number
  capture_jpeg_quality: number
  capture_prewarm_browser_on_boot: boolean
  capture_sync_budget_ms: number
  capture_tile_grace_ms: number
  capture_timeout_ms: number
  capture_viewport_height: number
  capture_viewport_width: number
  capture_width: number
  description_format: OgDescriptionFormatConfig
  dynamic_site_name: string
  image_alt: string
  theme_color: string
  twitter_card: string
}

export interface OgMetaBundle {
  canonical_path: string
  description: string
  document_title: string
  image_alt: string
  image_height: number
  image_url: string
  image_width: number
  is_dynamic: boolean
  preview_hash: string
  site_name: string
  theme_color: string
  title: string
  twitter_card: string
  url: string
}

let DEFAULT_OG_CONFIG: OgConfig = {
  banner_filename: 'og_banner.jpg',
  banner_height: 656,
  banner_width: 1280,
  base_description: 'All Confoederatio datasets from 10000BC to Now. The world at 5-arcmin.',
  base_site_name: 'Confoederatio',
  base_title: 'Confoederatio Dataview',
  base_url: 'https://dataview.confoederatio.org',
  cache_dir: 'data/og_cache',
  cache_max_entries: 400,
  cache_ttl_historical_ms: 86400000,
  cache_ttl_now_ms: 1800000,
  capture_browser_idle_ms: 1800000,
  capture_concurrency: 2,
  capture_height: 630,
  capture_jpeg_quality: 84,
  capture_prewarm_browser_on_boot: true,
  capture_sync_budget_ms: 4800,
  capture_tile_grace_ms: 7500,
  capture_timeout_ms: 22000,
  capture_viewport_height: 1008,
  capture_viewport_width: 1920,
  capture_width: 1200,
  description_format: DEFAULT_OG_DESCRIPTION_FORMAT,
  dynamic_site_name: 'Confoederatio Dataview',
  image_alt: 'Naissance World Model by Confoederatio',
  theme_color: '#2f45bf',
  twitter_card: 'summary_large_image',
}

let cached_map_defaults: { default_data_layers: string[]; last_check_ms: number; mtime: number } = {
  default_data_layers: ['defacto_borders', 'stadester'],
  last_check_ms: 0,
  mtime: -1,
}
let cached_mapmode_labels: { labels: Record<string, string>; last_check_ms: number; mtime: number } = {
  labels: {
    circle_sizing: 'Outlier View',
    country_analysis: 'Country Statistics',
    spike_map: '3D Elevation',
  },
  last_check_ms: 0,
  mtime: -1,
}
let cached_og_config: { config: OgConfig; last_check_ms: number; mtime: number } = {
  config: DEFAULT_OG_CONFIG,
  last_check_ms: 0,
  mtime: -1,
}


export interface BuildOgMetaOptions {
  publicPathOverride?: string
}

export interface BootUrlStateInjectionOptions {
  dataVersions?: {
    overlay_graph?: Record<string, string>
    sig?: string
    stadester?: Record<string, string>
  }
  hashNotFound?: boolean
  resolvedHash?: string
  resolvedSemanticPath?: string
}


/**
 * Builds the OpenGraph & Twitter Card metadata bundle for either the base root URL or a dynamic shareable link.
 *
 * @param {string} arg0_raw_url
 * @param {Record<string, ParsedDataLayer>} arg1_layers
 * @param {string} arg2_config_dir
 * @param {IncomingMessage} [arg3_req]
 * @param {Date} [arg4_now]
 * @param {BuildOgMetaOptions} [arg5_options]
 *
 * @returns {{ meta: OgMetaBundle; parsed: ParsedUrlState }}
 */
export function buildOgMetaForUrl (
  arg0_raw_url: string,
  arg1_layers: Record<string, ParsedDataLayer>,
  arg2_config_dir: string,
  arg3_req?: IncomingMessage,
  arg4_now?: Date,
  arg5_options?: BuildOgMetaOptions
): { meta: OgMetaBundle; parsed: ParsedUrlState } {
  //Convert from parameters
  let config_dir = arg2_config_dir
  let layers = arg1_layers || {}
  let now = (arg4_now) ? arg4_now : new Date()
  let options = (arg5_options) ? arg5_options : {}
  let raw_url = arg0_raw_url || '/'
  let req = arg3_req

  //Declare local instance variables
  ensureServerUrlIdRegistryLoaded(config_dir)
  let og_cfg = loadOgConfig(config_dir)
  let parsed_url = new URL(raw_url, 'http://localhost')
  let parsed_state = parseUrlState(parsed_url.pathname, parsed_url.search, now)
  let public_origin = resolvePublicOrigin(req, og_cfg.base_url)

  //Guard clauses
  if (!parsed_state.isDynamicUrl) {
    let base_origin = og_cfg.base_url.replace(/\/+$/, '')
    let banner_url = `${base_origin}/${og_cfg.banner_filename}`

    //Return statement
    return {
      meta: {
        canonical_path: '/',
        description: og_cfg.base_description,
        document_title: og_cfg.base_title,
        image_alt: og_cfg.image_alt,
        image_height: og_cfg.banner_height,
        image_url: banner_url,
        image_width: og_cfg.banner_width,
        is_dynamic: false,
        preview_hash: '',
        site_name: og_cfg.base_site_name,
        theme_color: og_cfg.theme_color,
        title: og_cfg.base_title,
        twitter_card: og_cfg.twitter_card,
        url: base_origin,
      },
      parsed: parsed_state,
    }
  }

  //Function body
  let canonical_path = buildCanonicalCapturePath(parsed_state)
  let preview_hash = computePreviewHash(canonical_path, Boolean(parsed_state.isNow), now)
  let og_title = formatDynamicOgTitle(parsed_state, now)
  let og_description = formatDynamicOgDescription(parsed_state, layers, config_dir)
  let image_url = `${public_origin}/og/${preview_hash}.jpg`
  let public_path = (options.publicPathOverride && options.publicPathOverride.startsWith('/'))
    ? options.publicPathOverride
    : canonical_path
  let page_url = `${public_origin}${public_path}`

  //Return statement
  return {
    meta: {
      canonical_path: canonical_path,
      description: og_description,
      document_title: og_cfg.base_title,
      image_alt: og_cfg.image_alt,
      image_height: og_cfg.capture_height,
      image_url: image_url,
      image_width: og_cfg.capture_width,
      is_dynamic: true,
      preview_hash: preview_hash,
      site_name: og_cfg.dynamic_site_name,
      theme_color: og_cfg.theme_color,
      title: og_title,
      twitter_card: og_cfg.twitter_card,
      url: page_url,
    },
    parsed: parsed_state,
  }
}


/**
 * Computes a deterministic 16-character SHA-256 preview key for a canonical map URL
 * (salted with the GMT calendar day when locked to `Now` so daily embeds stay fresh).
 *
 * @param {string} arg0_canonical_path
 * @param {boolean} arg1_is_now
 * @param {Date} [arg2_now]
 *
 * @returns {string}
 */
export function computePreviewHash (
  arg0_canonical_path: string,
  arg1_is_now: boolean,
  arg2_now?: Date
): string {
  //Convert from parameters
  let canonical_path = arg0_canonical_path
  let is_now = arg1_is_now
  let now = (arg2_now) ? arg2_now : new Date()

  //Declare local instance variables
  let day_salt = is_now ? `|now:${UfDate.getCurrentGmtDayKey(now)}` : ''
  let hash_input = `v4|${canonical_path}${day_salt}`

  //Return statement
  return crypto.createHash('sha256').update(hash_input).digest('hex').slice(0, 16)
}


/**
 * Escapes HTML special characters for safe injection inside meta tag attribute values and `<title>`.
 *
 * @param {string} arg0_text
 *
 * @returns {string}
 */
export function escapeHtmlAttr (arg0_text: string): string {
  //Convert from parameters
  let text = String(arg0_text || '')

  //Return statement
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}


/**
 * Formats the dynamic `og:description` listing active mapmodes as `(<Dataset>) <Mapmode Name>`
 * with dataset round brackets removed, e.g. `(Hollinger) Anthromes, Stadestér 2.0, Borders (de facto)`.
 *
 * @param {ParsedUrlState} arg0_parsed
 * @param {Record<string, ParsedDataLayer>} arg1_layers
 * @param {string} arg2_config_dir
 *
 * @returns {string}
 */
export function formatDynamicOgDescription (
  arg0_parsed: ParsedUrlState,
  arg1_layers: Record<string, ParsedDataLayer>,
  arg2_config_dir: string
): string {
  //Convert from parameters
  let config_dir = arg2_config_dir
  let layers = arg1_layers || {}
  let parsed = arg0_parsed

  //Declare local instance variables
  let default_data_layers = loadDefaultDataLayers(config_dir)
  let items_array: string[] = []
  let mapmode_labels = loadMapmodeLabels(config_dir)
  let og_cfg = loadOgConfig(config_dir)

  //Function body
  //1. Primary data layer (omitting default basemap when overlays are active)
  let primary_id = parsed.activeLayerId || 'default_basemap'
  let primary_layer = resolveLayerById(layers, primary_id)
  if (primary_layer && primary_layer.id !== 'default_basemap' && primary_layer.type !== 'vector.basemap') {
    let clean_dataset = stripRoundBrackets(primary_layer.category || '')
    let mapmode_name = formatPrimaryLayerDisplayName(primary_layer, parsed)

    if (
      clean_dataset &&
      clean_dataset.toLowerCase() !== 'default' &&
      !mapmode_name.toLowerCase().startsWith(clean_dataset.toLowerCase())
    ) {
      items_array.push(`(${clean_dataset}) ${mapmode_name}`)
    } else {
      items_array.push(mapmode_name)
    }
  }

  //2. Stadestér cities overlay (enabled by default unless explicitly disabled with stad=0)
  let default_stad_enabled = default_data_layers.some((arg0_l) => arg0_l === 'stadester' || arg0_l === 'stadester_cities' || arg0_l.startsWith('stadester_'))
  let stad_enabled = (parsed.stadester?.enabled !== undefined) ? parsed.stadester.enabled : default_stad_enabled
  if (stad_enabled) {
    let stad_layer = layers.stadester
    let stad_dataset = parsed.stadester?.dataset || resolveDefaultStadesterDataset(stad_layer)
    let raw_ver_label = resolveStadesterVersionLabel(stad_dataset, stad_layer?.versions, 'en-GB')
    let clean_stad_label = stripSquareStatusTags(raw_ver_label)
    if (!clean_stad_label || clean_stad_label === stad_dataset) {
      let ver_match = stad_dataset.match(/stadester[_-]?([0-9.]+)/i)
      clean_stad_label = ver_match ? `Stadestér ${ver_match[1]}` : 'Stadestér'
    }
    items_array.push(clean_stad_label)
  }

  //3. Atlas historical / subadmin borders overlay (enabled by default unless explicitly disabled with bord=0)
  let default_bord_layer = default_data_layers.find((arg0_l) =>
    arg0_l === 'defacto_borders' ||
    arg0_l === 'dejure_borders' ||
    arg0_l === 'detailed_borders' ||
    arg0_l === 'simplified_borders' ||
    arg0_l === 'statistical_borders' ||
    arg0_l === 'subadmin_borders'
  )
  let default_bord_enabled = Boolean(default_bord_layer)
  let bord_enabled = (parsed.borders?.enabled !== undefined) ? parsed.borders.enabled : default_bord_enabled
  if (bord_enabled) {
    let bord_ds = normaliseBorderDatasetId(parsed.borders?.dataset, normaliseBorderDatasetId(default_bord_layer, 'defacto_borders'))
    let bord_label = formatBorderOverlayLabel(bord_ds, layers)
    if (bord_label)
      items_array.push(bord_label)
  }

  //4. Analytical overlays (3D Elevation, Outlier View, Country Statistics)
  if (parsed.heightmap?.enabled)
    items_array.push(mapmode_labels.spike_map || '3D Elevation')
  if (parsed.circleOverlay?.enabled)
    items_array.push(mapmode_labels.circle_sizing || 'Outlier View')
  if (parsed.countriesMode)
    items_array.push(mapmode_labels.country_analysis || 'Country Statistics')

  //Return statement
  return buildModularOgDescription(
    items_array,
    parsed,
    primary_layer,
    og_cfg.description_format
  )
}


/**
 * Formats the dynamic `og:title` from the snapshot date (`14 November 1583AD`) or `Now` when locked to the present.
 *
 * @param {ParsedUrlState} arg0_parsed
 * @param {Date} [arg1_now]
 *
 * @returns {string}
 */
export function formatDynamicOgTitle (arg0_parsed: ParsedUrlState, arg1_now?: Date): string {
  //Convert from parameters
  let now = (arg1_now) ? arg1_now : new Date()
  let parsed = arg0_parsed

  //Guard clauses
  if (parsed.isNow)
    return 'Now'

  //Declare local instance variables
  let timeline_year = (parsed.timelineYear !== undefined) ? parsed.timelineYear : 1950

  //Function body
  if (parsed.ufTimestamp !== undefined && Number.isFinite(parsed.ufTimestamp)) {
    let ts_date = UfDate.convertTimestampToDate(parsed.ufTimestamp)
    let today = UfDate.getCurrentGmtDate(now)
    let today_ts = UfDate.getTimestamp(today)
    if (
      parsed.ufTimestamp >= today_ts ||
      (ts_date.year === today.year && ts_date.month === today.month && ts_date.day === today.day)
    )
      return 'Now'
    return UfDate.formatDate(ts_date)
  }

  if (isDateLockedToNow(timeline_year, now))
    return 'Now'

  let date_obj = parsed.dateObj || UfDate.fromFractionalYear(timeline_year)

  //Return statement
  return UfDate.formatDate(date_obj)
}


/**
 * Formats an Atlas border dataset identifier into its display label (e.g. `Borders (de facto)`, `Subadmin (ADM1)`).
 *
 * @param {string} arg0_dataset
 * @param {Record<string, ParsedDataLayer>} arg1_layers
 *
 * @returns {string}
 */
function formatBorderOverlayLabel (
  arg0_dataset: string,
  arg1_layers: Record<string, ParsedDataLayer>
): string {
  //Convert from parameters
  let dataset = arg0_dataset
  let layers = arg1_layers

  //Function body
  if (dataset === 'adm1_borders')
    return 'Subadmin (ADM1)'
  if (dataset === 'adm2_borders')
    return 'Subadmin (ADM2)'
  if (dataset === 'adm3_borders')
    return 'Subadmin (ADM3)'

  let resolved = resolveBorderLayerFromDataset(layers, dataset)
  if (resolved?.name)
    return resolved.name

  if (dataset === 'dejure_borders')
    return 'Borders (de jure)'
  if (dataset === 'adm_unified_borders' || dataset === 'subadmin_borders')
    return 'Subadmin'

  //Return statement
  return 'Borders (de facto)'
}


/**
 * Formats a primary mapmode layer name, appending concise active selector labels when relevant.
 *
 * @param {ParsedDataLayer} arg0_layer
 * @param {ParsedUrlState} arg1_parsed
 *
 * @returns {string}
 */
function formatPrimaryLayerDisplayName (
  arg0_layer: ParsedDataLayer,
  arg1_parsed: ParsedUrlState
): string {
  //Convert from parameters
  let layer = arg0_layer
  let parsed = arg1_parsed

  //Declare local instance variables
  let base_name = layer.name || layer.id

  //Function body
  if (layer.id === 'land_surface' && parsed.landSurfaceMode === 'vector')
    return `${base_name} (Vector)`

  if (layer.variable_selectors && parsed.activeVariableSelectors) {
    let sel_keys = Object.keys(layer.variable_selectors)
    let chosen_labels: string[] = []
    for (let i = 0; i < sel_keys.length; i++) {
      let sk = sel_keys[i]
      //Skip timeline-synced month selector because the exact day/month/year is already the og:title
      if (sk === 'month' && layer.sync_month_with_timeline && parsed.syncMonthWithTimeline !== false)
        continue
      let raw_vals = parsed.activeVariableSelectors[sk]
      if (!raw_vals || raw_vals.length === 0)
        continue
      let opt_names: string[] = []
      for (let x = 0; x < raw_vals.length; x++) {
        let opt = layer.variable_selectors[sk]?.options?.[raw_vals[x]]
        if (opt?.name && !(opt.name === 'Total' && sel_keys.length > 1))
          opt_names.push(opt.name)
      }
      if (opt_names.length > 0) {
        if (opt_names.length <= 2)
          chosen_labels.push(opt_names.join(', '))
        else
          chosen_labels.push(`${opt_names.slice(0, 2).join(', ')} +${opt_names.length - 2}`)
      }
    }
    if (chosen_labels.length > 0)
      return `${base_name} (${chosen_labels.join(', ')})`
  }

  //Return statement
  return base_name
}


/**
 * Safely encodes a JS value for inline `<script>` injection, escaping `<`, `>`, `&`,
 * and JS line separators so untrusted characters can never break out of a `<script>` tag.
 *
 * @param {any} arg0_value
 *
 * @returns {string}
 */
function serialiseSafeInlineJs (arg0_value: any): string {
  //Convert from parameters
  let value = arg0_value

  //Return statement
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}


/**
 * Injects resolved server-side short-hash and data-version boot globals (`window.__DATAVIEW_RESOLVED_URL__`,
 * `window.__DATAVIEW_RESOLVED_HASH__`, `window.__DATAVIEW_HASH_NOT_FOUND__`, `window.__DATAVIEW_DATA_VERSIONS__`)
 * before the inline boot script in `index.html` so shared links and cache-busted API URLs hydrate synchronously.
 *
 * @param {string} arg0_html
 * @param {BootUrlStateInjectionOptions} arg1_options
 *
 * @returns {string}
 */
export function injectBootUrlStateIntoHtml (
  arg0_html: string,
  arg1_options: BootUrlStateInjectionOptions
): string {
  //Convert from parameters
  let html = arg0_html
  let options = (arg1_options) ? arg1_options : {}

  //Declare local instance variables
  let marker = '<!-- DATAVIEW_BOOT_STATE -->'
  let statements: string[] = []

  //Function body
  if (options.resolvedSemanticPath)
    statements.push(`window.__DATAVIEW_RESOLVED_URL__=${serialiseSafeInlineJs(String(options.resolvedSemanticPath))};`)
  if (options.resolvedHash)
    statements.push(`window.__DATAVIEW_RESOLVED_HASH__=${serialiseSafeInlineJs(String(options.resolvedHash))};`)
  if (options.hashNotFound)
    statements.push('window.__DATAVIEW_HASH_NOT_FOUND__=true;')
  if (options.dataVersions)
    statements.push(`window.__DATAVIEW_DATA_VERSIONS__=${serialiseSafeInlineJs(options.dataVersions)};`)

  if (statements.length === 0)
    return html

  let script_tag = `<script>${statements.join('')}</script>`
  if (html.includes(marker))
    return html.replace(marker, script_tag)

  let script_idx = html.search(/<script\b/i)
  if (script_idx !== -1)
    return `${html.slice(0, script_idx)}${script_tag}\n  ${html.slice(script_idx)}`

  //Return statement
  return html.replace(/<head([^>]*)>/i, `<head$1>\n  ${script_tag}`)
}


/**
 * Injects the generated OpenGraph, Twitter Card, and `<title>` tags into an HTML document string.
 *
 * @param {string} arg0_html
 * @param {OgMetaBundle} arg1_meta
 *
 * @returns {string}
 */
export function injectOgMetaIntoHtml (arg0_html: string, arg1_meta: OgMetaBundle): string {
  //Convert from parameters
  let html = arg0_html
  let meta = arg1_meta

  //Declare local instance variables
  let escaped_desc = escapeHtmlAttr(meta.description)
  let escaped_doc_title = escapeHtmlAttr(meta.document_title)
  let escaped_img = escapeHtmlAttr(meta.image_url)
  let escaped_img_alt = escapeHtmlAttr(meta.image_alt)
  let escaped_site = escapeHtmlAttr(meta.site_name)
  let escaped_theme = escapeHtmlAttr(meta.theme_color)
  let escaped_title = escapeHtmlAttr(meta.title)
  let escaped_twitter_card = escapeHtmlAttr(meta.twitter_card)
  let escaped_url = escapeHtmlAttr(meta.url)
  let escaped_img_secure = meta.image_url.startsWith('https://')
    ? `  <meta property="og:image:secure_url" content="${escaped_img}">`
    : ''
  let og_block_lines = [
    '<!-- DATAVIEW_OG_START -->',
    `  <meta property="og:type" content="website">`,
    `  <meta property="og:site_name" content="${escaped_site}">`,
    `  <meta name="theme-color" content="${escaped_theme}">`,
    `  <meta property="og:title" content="${escaped_title}">`,
    `  <meta property="og:description" content="${escaped_desc}">`,
    `  <meta property="og:image" content="${escaped_img}">`,
    ...(escaped_img_secure ? [escaped_img_secure] : []),
    `  <meta property="og:image:type" content="image/jpeg">`,
    `  <meta property="og:image:width" content="${meta.image_width}">`,
    `  <meta property="og:image:height" content="${meta.image_height}">`,
    `  <meta property="og:image:alt" content="${escaped_img_alt}">`,
    `  <meta property="og:url" content="${escaped_url}">`,
    `  <meta name="twitter:card" content="${escaped_twitter_card}">`,
    `  <meta name="twitter:title" content="${escaped_title}">`,
    `  <meta name="twitter:description" content="${escaped_desc}">`,
    `  <meta name="twitter:image" content="${escaped_img}">`,
    `  <meta name="twitter:image:alt" content="${escaped_img_alt}">`,
    `  <meta name="description" content="${escaped_desc}">`,
    `  <link rel="canonical" href="${escaped_url}">`,
    '  <!-- DATAVIEW_OG_END -->',
  ]
  let og_block = og_block_lines.join('\n')
  let result = html

  //Function body
  let start_marker = '<!-- DATAVIEW_OG_START -->'
  let end_marker = '<!-- DATAVIEW_OG_END -->'
  let start_idx = result.indexOf(start_marker)
  let end_idx = result.indexOf(end_marker)

  if (start_idx !== -1 && end_idx !== -1 && end_idx > start_idx) {
    result = `${result.slice(0, start_idx)}${og_block}${result.slice(end_idx + end_marker.length)}`
  } else {
    //Fallback if comments were stripped during HTML minification
    result = result
      .replace(/<meta\s+(?:property|name)="(?:og:[^"]+|twitter:[^"]+|theme-color|description)"[^>]*>\s*/gi, '')
      .replace(/<link\s+rel="canonical"[^>]*>\s*/gi, '')
    result = result.replace(/<head([^>]*)>/i, `<head$1>\n  ${og_block}`)
  }

  result = result.replace(/<title>[^<]*<\/title>/i, `<title>${escaped_doc_title}</title>`)

  //Return statement
  return result
}


/**
 * Loads `defaultDataLayers` from `common/map/map.json5` with mtime caching.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {string[]}
 */
function loadDefaultDataLayers (arg0_config_dir: string): string[] {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let map_path = path.join(config_dir, 'map', 'map.json5')
  let now_ms = Date.now()

  //Guard clauses
  if (cached_map_defaults.mtime >= 0 && (now_ms - cached_map_defaults.last_check_ms) < 2000)
    return cached_map_defaults.default_data_layers

  //Function body
  cached_map_defaults.last_check_ms = now_ms
  try {
    if (fs.existsSync(map_path)) {
      let st = fs.statSync(map_path)
      let mtime = Math.round(st.mtimeMs)
      if (mtime !== cached_map_defaults.mtime) {
        let parsed = JSON5.parse(fs.readFileSync(map_path, 'utf-8'))
        cached_map_defaults = {
          default_data_layers: Array.isArray(parsed?.defaultDataLayers)
            ? parsed.defaultDataLayers
            : ['defacto_borders', 'stadester'],
          last_check_ms: now_ms,
          mtime: mtime,
        }
      }
    }
  } catch {}

  //Return statement
  return cached_map_defaults.default_data_layers
}


/**
 * Loads analytical mapmode labels from `common/panes/mapmodes.json5` with mtime caching.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {Record<string, string>}
 */
function loadMapmodeLabels (arg0_config_dir: string): Record<string, string> {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let mapmodes_path = path.join(config_dir, 'panes', 'mapmodes.json5')
  let now_ms = Date.now()

  //Guard clauses
  if (cached_mapmode_labels.mtime >= 0 && (now_ms - cached_mapmode_labels.last_check_ms) < 2000)
    return cached_mapmode_labels.labels

  //Function body
  cached_mapmode_labels.last_check_ms = now_ms
  try {
    if (fs.existsSync(mapmodes_path)) {
      let st = fs.statSync(mapmodes_path)
      let mtime = Math.round(st.mtimeMs)
      if (mtime !== cached_mapmode_labels.mtime) {
        let parsed = JSON5.parse(fs.readFileSync(mapmodes_path, 'utf-8'))
        let next_labels: Record<string, string> = { ...cached_mapmode_labels.labels }
        if (Array.isArray(parsed?.modes)) {
          for (let i = 0; i < parsed.modes.length; i++) {
            let m = parsed.modes[i]
            if (m?.id && m?.label)
              next_labels[m.id] = String(m.label)
          }
        }
        cached_mapmode_labels = { labels: next_labels, last_check_ms: now_ms, mtime: mtime }
      }
    }
  } catch {}

  //Return statement
  return cached_mapmode_labels.labels
}


/**
 * Loads `common/og/og.json5` with mtime caching, falling back cleanly to `DEFAULT_OG_CONFIG`.
 *
 * @param {string} arg0_config_dir
 *
 * @returns {OgConfig}
 */
export function loadOgConfig (arg0_config_dir: string): OgConfig {
  //Convert from parameters
  let config_dir = arg0_config_dir

  //Declare local instance variables
  let cfg_path = path.join(config_dir, 'og', 'og.json5')
  let now_ms = Date.now()

  //Guard clauses
  if (cached_og_config.mtime >= 0 && (now_ms - cached_og_config.last_check_ms) < 2000)
    return cached_og_config.config

  //Function body
  cached_og_config.last_check_ms = now_ms
  try {
    if (fs.existsSync(cfg_path)) {
      let st = fs.statSync(cfg_path)
      let mtime = Math.round(st.mtimeMs)
      if (mtime !== cached_og_config.mtime) {
        let parsed = JSON5.parse(fs.readFileSync(cfg_path, 'utf-8'))
        cached_og_config = {
          config: {
            ...DEFAULT_OG_CONFIG,
            ...(parsed && typeof parsed === 'object' ? parsed : {}),
            description_format: mergeDescriptionFormat(parsed?.description_format),
          },
          last_check_ms: now_ms,
          mtime: mtime,
        }
      }
    }
  } catch (arg0_err) {
    console.error('[OgMetaService] Error reading common/og/og.json5:', arg0_err)
  }

  //Return statement
  return cached_og_config.config
}


/**
 * Renders a minimal, zero-script HTML5 document (< 1,2 kB) tailored for social media embed crawlers
 * (`Discordbot`, `Twitterbot`, `Slackbot`, `TelegramBot`, `WhatsApp`, `facebookexternalhit`, etc.).
 * Places `<meta charset="utf-8">` and OpenGraph/Twitter tags immediately inside `<head>` with no JS preamble.
 *
 * @param {OgMetaBundle} arg0_meta
 *
 * @returns {string}
 */
export function renderBotOgHtml (arg0_meta: OgMetaBundle): string {
  //Convert from parameters
  let meta = arg0_meta

  //Declare local instance variables
  let escaped_desc = escapeHtmlAttr(meta.description)
  let escaped_doc_title = escapeHtmlAttr(meta.document_title)
  let escaped_img = escapeHtmlAttr(meta.image_url)
  let escaped_img_alt = escapeHtmlAttr(meta.image_alt)
  let escaped_site = escapeHtmlAttr(meta.site_name)
  let escaped_theme = escapeHtmlAttr(meta.theme_color)
  let escaped_title = escapeHtmlAttr(meta.title)
  let escaped_twitter_card = escapeHtmlAttr(meta.twitter_card)
  let escaped_url = escapeHtmlAttr(meta.url)
  let secure_img_line = meta.image_url.startsWith('https://')
    ? `  <meta property="og:image:secure_url" content="${escaped_img}">`
    : ''

  //Return statement
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    `  <title>${escaped_doc_title}</title>`,
    `  <meta name="theme-color" content="${escaped_theme}">`,
    `  <meta name="description" content="${escaped_desc}">`,
    '  <meta property="og:type" content="website">',
    `  <meta property="og:site_name" content="${escaped_site}">`,
    `  <meta property="og:title" content="${escaped_title}">`,
    `  <meta property="og:description" content="${escaped_desc}">`,
    `  <meta property="og:image" content="${escaped_img}">`,
    ...(secure_img_line ? [secure_img_line] : []),
    '  <meta property="og:image:type" content="image/jpeg">',
    `  <meta property="og:image:width" content="${meta.image_width}">`,
    `  <meta property="og:image:height" content="${meta.image_height}">`,
    `  <meta property="og:image:alt" content="${escaped_img_alt}">`,
    `  <meta property="og:url" content="${escaped_url}">`,
    `  <meta name="twitter:card" content="${escaped_twitter_card}">`,
    `  <meta name="twitter:title" content="${escaped_title}">`,
    `  <meta name="twitter:description" content="${escaped_desc}">`,
    `  <meta name="twitter:image" content="${escaped_img}">`,
    `  <meta name="twitter:image:alt" content="${escaped_img_alt}">`,
    `  <link rel="canonical" href="${escaped_url}">`,
    '</head>',
    '<body>',
    `  <h1>${escaped_title}</h1>`,
    `  <p>${escaped_desc}</p>`,
    '</body>',
    '</html>',
  ].join('\n')
}


/**
 * Looks up a parsed layer or nested sub-layer by ID in the backend layer registry.
 *
 * @param {Record<string, ParsedDataLayer>} arg0_layers
 * @param {string} arg1_layer_id
 *
 * @returns {ParsedDataLayer | null}
 */
function resolveLayerById (
  arg0_layers: Record<string, ParsedDataLayer>,
  arg1_layer_id: string
): ParsedDataLayer | null {
  //Convert from parameters
  let layer_id = arg1_layer_id
  let layers = arg0_layers

  //Guard clauses
  if (!layer_id || !layers)
    return null

  //Function body
  if (layers[layer_id])
    return layers[layer_id]

  if (layer_id.includes('.')) {
    let parent = layers[layer_id.split('.')[0]]
    if (parent && Array.isArray(parent.sub_layers)) {
      for (let i = 0; i < parent.sub_layers.length; i++) {
        if (parent.sub_layers[i].id === layer_id)
          return parent.sub_layers[i]
      }
    }
  }

  //Return statement
  return null
}


/**
 * Resolves the canonical public origin (`https://dataview.confoederatio.org` in production,
 * or the incoming loopback origin during local development/testing).
 *
 * @param {IncomingMessage | undefined} arg0_req
 * @param {string} arg1_default_base_url
 *
 * @returns {string}
 */
export function resolvePublicOrigin (
  arg0_req: IncomingMessage | undefined,
  arg1_default_base_url: string
): string {
  //Convert from parameters
  let default_base = arg1_default_base_url.replace(/\/+$/, '')
  let req = arg0_req

  //Guard clauses
  if (!req || !req.headers)
    return default_base

  //Declare local instance variables
  let forwarded_host = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()
  let host = forwarded_host || String(req.headers.host || '').trim()

  //Guard clauses
  if (!host)
    return default_base

  //Function body
  let lower_host = host.toLowerCase()
  if (lower_host.startsWith('localhost') || lower_host.startsWith('127.0.0.1') || lower_host.startsWith('[::1]')) {
    let proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim()
    return `${proto}://${host}`
  }

  //Check Cloudflare CF-Visitor or X-Forwarded-Proto
  let proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
  if (!proto && req.headers['cf-visitor']) {
    try {
      let cf = JSON.parse(String(req.headers['cf-visitor']))
      if (cf?.scheme)
        proto = String(cf.scheme).toLowerCase()
    } catch {}
  }
  if (!proto)
    proto = 'https'

  //Return statement
  return `${proto}://${host}`
}


/**
 * Removes all parenthesised round-bracket annotations from a dataset name (e.g. `Hollinger (Ecology)` -> `Hollinger`).
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
export function stripRoundBrackets (arg0_name: string): string {
  //Convert from parameters
  let name = String(arg0_name || '')

  //Return statement
  return name
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}


/**
 * Removes trailing square-bracket status tags such as `[WIP]` from a version label.
 *
 * @param {string} arg0_label
 *
 * @returns {string}
 */
function stripSquareStatusTags (arg0_label: string): string {
  //Convert from parameters
  let label = String(arg0_label || '')

  //Return statement
  return label
    .replace(/\s*\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
