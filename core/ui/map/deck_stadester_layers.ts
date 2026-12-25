import { COORDINATE_SYSTEM } from '@deck.gl/core'
import { IconLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers'
import { projectEqualEarth } from '@framework/geopng/equal_earth.ts'
import { getGrowthRgb, getPopRgb, isKnownRegionAlias, REGION_DEFINITIONS, resolveRegionColorRgb, resolveRegionIndex } from '@framework/stadester/stadester_colours.ts'
import {
  calcLabelFontSizePx,
  clampLabelCountryRatio,
  compareLabelsByPriorityAsc,
  LABEL_DOT_GAP_PX,
} from '@framework/stadester/stadester_label_metrics.ts'
import { computeCssColourLuminance, parseCssColour } from '@framework/utils/colour_utils.ts'
import type { CityPoint, ProjectionType, StadesterConfig } from '@framework/geopng/types.ts'
import { resolveColumnarPickedCity } from '@framework/stadester/stadester_worker_columnar.ts'
import type {
  WorkerBinaryAttributes,
  WorkerPickTable,
  WorkerProcessedPoint,
} from '@framework/stadester/stadester.worker.ts'
import { GlobeAntipodeCullExtension } from './layers/GlobeAntipodeCullExtension'
import {
  computeHaloSpritePixelOffset,
  ensureStadesterLabelAtlasForItems,
  type StadesterLabelAtlasChannel,
  type StadesterLabelSpriteRequest,
} from './deck_stadester_label_atlas.ts'
import { UnderlinedTextLayer } from './underlined_text_layer'
import {
  getCapitalColorRgba,
} from './deck_layer_palette_utils'
import {
  getShortCityLabel,
  reconcileCitiesWithAuthoritativeBorders,
} from './deck_capital_reconciliation.ts'

export { getGrowthRgb, getPopRgb }

let binary_scatterplot_data_cache = new WeakMap<WorkerBinaryAttributes, any>()
let EMPTY_EXTENSIONS: any[] = []
let FIREFOX_CITY_CHARSET: string[] = ['●', '○']
let FIREFOX_FONT_SETTINGS = { buffer: 8, fontSize: 128, sdf: true }
let FIREFOX_RING_CHARSET: string[] = ['○']
let FLAT_LAYER_PARAMS: any = {
  cullMode: 'none',
  depthCompare: 'always',
  depthMask: false,
  depthTest: false,
  depthWriteEnabled: false,
}
let GLOBE_ANTIPODE_EXTENSIONS: any[] = [new GlobeAntipodeCullExtension({ cullThreshold: -0.005 })]
let persistent_label_charset: string[] | null = null
let persistent_label_charset_set: Set<string> | null = null


/**
 * Returns a persistent, monotonically growing character set array for Deck.gl `TextLayer`
 * pre-seeded with ASCII, Latin-1, and Latin Extended-A/B/Additional glyphs.
 * Preserves exact array reference identity across pan/zoom frames unless a genuinely unseen glyph appears,
 * eliminating per-frame FontAtlas rebuilds and synchronous canvas `fillText`/`getImageData` stalls.
 *
 * @param {any[]} arg0_labels
 *
 * @returns {string[]}
 */
function getPersistentLabelCharacterSet (arg0_labels: any[]): string[] {
  //Convert from parameters
  let labels = arg0_labels

  //Function body
  if (!persistent_label_charset || !persistent_label_charset_set) {
    let chars: string[] = []
    let char_set = new Set<string>()
    for (let cp = 0x0020; cp <= 0x007E; cp++) {
      let ch = String.fromCharCode(cp)
      chars.push(ch)
      char_set.add(ch)
    }
    for (let cp = 0x00A0; cp <= 0x024F; cp++) {
      let ch = String.fromCharCode(cp)
      chars.push(ch)
      char_set.add(ch)
    }
    for (let cp = 0x1E00; cp <= 0x1EFF; cp++) {
      let ch = String.fromCharCode(cp)
      chars.push(ch)
      char_set.add(ch)
    }
    let extra_punct = '–—’‘ʻʼ·•'
    for (let i = 0; i < extra_punct.length; i++) {
      let ch = extra_punct[i]
      if (!char_set.has(ch)) {
        chars.push(ch)
        char_set.add(ch)
      }
    }
    persistent_label_charset = chars
    persistent_label_charset_set = char_set
  }

  let c_set = persistent_label_charset_set
  let extra: string[] | null = null
  for (let i = 0; i < labels.length; i++) {
    let s = labels[i]?.shortName
    if (!s)
      continue
    for (let c = 0; c < s.length; c++) {
      let ch = s[c]
      let code = ch.charCodeAt(0)
      if (code >= 0xD800 && code <= 0xDBFF && c + 1 < s.length) {
        ch = s.slice(c, c + 2)
        c++
      }
      if (!c_set.has(ch)) {
        c_set.add(ch)
        if (!extra)
          extra = []
        extra.push(ch)
      }
    }
  }
  if (extra)
    persistent_label_charset = [...persistent_label_charset, ...extra]

  //Return statement
  return persistent_label_charset
}


/**
 * Returns a stable Deck.gl binary `data` wrapper for a `WorkerBinaryAttributes` buffer set
 * so unchanged frames preserve object identity and avoid GPU buffer re-uploads.
 *
 * @param {WorkerBinaryAttributes} arg0_attrs
 *
 * @returns {any}
 */
function getStableBinaryScatterplotData (arg0_attrs: WorkerBinaryAttributes): any {
  //Convert from parameters
  let attrs = arg0_attrs

  //Declare local instance variables
  let cached = binary_scatterplot_data_cache.get(attrs)

  //Guard clauses
  if (cached)
    return cached

  //Function body
  cached = {
    attributes: {
      getFillColor: { normalized: true, size: 4, value: attrs.fillColors },
      getLineColor: { normalized: true, size: 4, value: attrs.lineColors },
      getPosition: { size: 3, value: attrs.positions },
      getRadius: { size: 1, value: attrs.radii },
    },
    length: attrs.length,
  }
  binary_scatterplot_data_cache.set(attrs, cached)

  //Return statement
  return cached
}

/**
 * Checks whether a city region matches the currently hovered region string.
 *
 * @param {string | undefined} arg0_city_region
 * @param {string | null} arg1_hovered_region
 *
 * @returns {boolean}
 */
function isCityRegionHighlighted (arg0_city_region: string | undefined, arg1_hovered_region: string | null): boolean {
  //Convert from parameters
  let city_region = arg0_city_region
  let hovered_region = arg1_hovered_region

  //Guard clauses
  if (!hovered_region || !city_region)
    return false

  //Function body
  if (isKnownRegionAlias(city_region) && isKnownRegionAlias(hovered_region))
    return resolveRegionIndex(city_region) === resolveRegionIndex(hovered_region)

  //Return statement
  return city_region.toLowerCase().trim() === hovered_region.toLowerCase().trim()
}


export interface BuildStadesterPointsOptions {
  b_scale: number
  color_mode: string
  excluded_regions?: string[]
  growth_palette: string
  is_cities_enabled: boolean
  is_mobile: boolean
  population_palette?: string
  projection: ProjectionType
  region_palette?: string
  selected_regions?: string[]
  stadester_cities?: CityPoint[]
}

/**
 * Builds memoized Stadestér city points formatted for Deck.gl coordinate space and visual styling.
 *
 * @param {BuildStadesterPointsOptions} arg0_options
 *
 * @returns {any[]}
 */
export function buildStadesterCityPoints (arg0_options: BuildStadesterPointsOptions): any[] {
  //Convert from parameters
  let b_scale = arg0_options.b_scale
  let color_mode = arg0_options.color_mode
  let excluded_regions = arg0_options.excluded_regions
  let growth_palette = arg0_options.growth_palette
  let is_cities_enabled = arg0_options.is_cities_enabled
  let is_mobile = arg0_options.is_mobile
  let population_palette = arg0_options.population_palette || 'Plasma'
  let projection = arg0_options.projection
  let region_palette = arg0_options.region_palette || 'Default'
  let selected_regions = arg0_options.selected_regions
  let stadester_cities = arg0_options.stadester_cities

  //Guard clauses
  if (!is_cities_enabled || !stadester_cities || stadester_cities.length === 0)
    return []

  //Function body
  let source_cities = stadester_cities
  let has_included_regions = Array.isArray(selected_regions) && selected_regions.length > 0
  let has_excluded_regions = Array.isArray(excluded_regions) && excluded_regions.length > 0
  if ((color_mode === 'region' || color_mode === 'continent') && (has_included_regions || has_excluded_regions)) {
    let excluded_set = new Set<string>(has_excluded_regions ? excluded_regions! : [])
    let region_set = new Set<string>(has_included_regions ? selected_regions! : [])
    source_cities = stadester_cities.filter((arg0_city) => {
      let c_lat = (arg0_city.lat !== undefined) ? arg0_city.lat : arg0_city.coords[0]
      let c_lon = (arg0_city.lon !== undefined) ? arg0_city.lon : arg0_city.coords[1]
      let r_idx = resolveRegionIndex(arg0_city.region, [c_lat, c_lon])
      let r_key = REGION_DEFINITIONS[r_idx]?.key
      if (!r_key)
        return !has_included_regions
      if (excluded_set.has(r_key))
        return false
      return !has_included_regions || region_set.has(r_key)
    })
  }
  let city_points: any[] = source_cities.map((city) => {
    let c_lat = (city.lat !== undefined) ? city.lat : city.coords[0]
    let c_lon = (city.lon !== undefined) ? city.lon : city.coords[1]
    let fill_color: [number, number, number, number] = [255, 255, 255, 220]
    let px = c_lon
    let py = c_lat

    if (projection === 'EqualEarth') {
      let projected = projectEqualEarth(c_lon, c_lat)
      px = projected[0]
      py = projected[1]
    }

    // Equal-area pixel radius scaled by sqrt(population) with calibrated minimum bubble size for mobile / desktop
    let min_radius = (is_mobile ? 2.0 : 3.25) * b_scale
    let pop_scaled = (is_mobile ? 0.70 : 1.0) * b_scale
    let pop_radius = Math.sqrt(Math.max(0, city.population)) * 0.0115 * pop_scaled
    let max_radius = is_mobile ? 32.0 : 65.0
    let pixel_radius = Math.max(min_radius, Math.min(max_radius, min_radius + pop_radius))

    if (color_mode === 'growth') {
      let growth_rate = (city.growthRate !== undefined) ? city.growthRate : 0
      let growth_rgb = getGrowthRgb(growth_rate, growth_palette)
      fill_color = [growth_rgb[0], growth_rgb[1], growth_rgb[2], 220]
    } else if (color_mode === 'population') {
      let pop_rgb = getPopRgb(city.population, population_palette)
      fill_color = [pop_rgb[0], pop_rgb[1], pop_rgb[2], 220]
    } else if (color_mode === 'region' || color_mode === 'continent') {
      let reg_rgb = resolveRegionColorRgb(city.region, [c_lat, c_lon], region_palette)
      fill_color = [reg_rgb[0], reg_rgb[1], reg_rgb[2], 220]
    }

    // Truncate name to the first word prior to semicolon
    let short_name = getShortCityLabel(city.name)

    return {
      ...city,
      color: fill_color,
      pixelRadius: pixel_radius,
      position: [px, py, 0] as [number, number, number],
      projection: projection,
      rawCoords: [c_lon, c_lat],
      shortName: short_name,
    }
  })

  //Sort ascending by population and pixel radius so smaller cities are drawn first and larger cities render in front
  city_points.sort((arg0_a, arg0_b) => {
    let a_pop = (arg0_a.population !== undefined && !isNaN(arg0_a.population)) ? arg0_a.population : 0
    let b_pop = (arg0_b.population !== undefined && !isNaN(arg0_b.population)) ? arg0_b.population : 0
    if (a_pop !== b_pop)
      return a_pop - b_pop

    let a_rad = (arg0_a.pixelRadius !== undefined && !isNaN(arg0_a.pixelRadius)) ? arg0_a.pixelRadius : 0
    let b_rad = (arg0_b.pixelRadius !== undefined && !isNaN(arg0_b.pixelRadius)) ? arg0_b.pixelRadius : 0
    return a_rad - b_rad
  })

  //Return statement
  return city_points
}


/**
 * Constructs a `CityPoint` on demand from a worker pick table or pre-built points array for hover/click picking.
 *
 * @param {number} arg0_index
 * @param {any[]} arg1_points
 * @param {WorkerPickTable} [arg2_pick_table]
 *
 * @returns {CityPoint | null}
 */
export function resolvePickedCity (
  arg0_index: number,
  arg1_points: any[],
  arg2_pick_table?: WorkerPickTable
): CityPoint | null {
  return resolveColumnarPickedCity(arg0_index, arg1_points, arg2_pick_table)
}


export interface BuildStadesterCityLayersOptions {
  acapital_state_ids: Set<string>
  active_capitals_by_key: Map<string, any>
  active_capitals_by_name: Map<string, any>
  active_capitals_list: any[]
  active_polity_names: Set<string>
  active_state_capitals_by_sid: Map<string, { cap_coords?: [number, number]; capkey?: string; capname?: string }>
  active_state_ids: Set<string>
  authoritative_capitals_by_city: Map<string, any>
  binary_attributes?: WorkerBinaryAttributes
  effective_points: any[]
  font_ready?: boolean
  hoveredCity?: CityPoint | null
  hovered_region?: string | null
  is_cartesian: boolean
  is_drawing: boolean
  is_mobile: boolean
  is_playing?: boolean
  onHoverCity?: (city: CityPoint | null, x?: number, y?: number) => void
  onSelectCity?: (city: CityPoint, coord?: [number, number], screen_x?: number, screen_y?: number) => void
  pick_table?: WorkerPickTable
  polity_features?: { by_name?: Map<string, any>; by_sid?: Map<string, any> }
  projection: ProjectionType
  reconciled_labels?: any[]
  selectedCityKey?: string | null
  selected_city_point?: WorkerProcessedPoint | null
  stadesterConfig?: StadesterConfig
  stadesterLabels?: any[]
}

/**
 * Builds all Deck.gl layers for Stadestér cities: circles/markers, selection ring, and text labels.
 *
 * @param {BuildStadesterCityLayersOptions} arg0_options
 *
 * @returns {any[]}
 */
export function buildStadesterCityLayers (arg0_options: BuildStadesterCityLayersOptions): any[] {
  //Convert from parameters
  let acapital_state_ids = arg0_options.acapital_state_ids
  let active_capitals_by_key = arg0_options.active_capitals_by_key
  let active_capitals_by_name = arg0_options.active_capitals_by_name
  let active_capitals_list = arg0_options.active_capitals_list
  let active_polity_names = arg0_options.active_polity_names
  let active_state_capitals_by_sid = arg0_options.active_state_capitals_by_sid
  let active_state_ids = arg0_options.active_state_ids
  let authoritative_capitals_by_city = arg0_options.authoritative_capitals_by_city
  let effective_points = arg0_options.effective_points
  let hovered_region = (arg0_options.hovered_region !== undefined)
    ? arg0_options.hovered_region
    : (arg0_options.hoveredCity?.region ? arg0_options.hoveredCity.region.toLowerCase().trim() : null)
  let is_cartesian = arg0_options.is_cartesian
  let is_drawing = arg0_options.is_drawing
  let is_mobile = arg0_options.is_mobile
  let is_playing = Boolean(arg0_options.is_playing)
  let is_pickable = !is_drawing && !is_playing
  let options = arg0_options
  let projection = arg0_options.projection

  //Declare local instance variables
  let layers_array: any[] = []
  let sorted_city_points: any[]

  //Guard clauses
  let has_binary_points = Boolean(options.binary_attributes && options.binary_attributes.length > 0)
  let has_object_points = Boolean(effective_points && effective_points.length > 0)
  if (!options.stadesterConfig?.enabled || (!has_binary_points && !has_object_points))
    return []

  //Function body
  let is_firefox = typeof navigator !== 'undefined' && /firefox|fxios/i.test(navigator.userAgent)
  let is_halo = options.stadesterConfig.halo !== false && !options.stadesterConfig.filled
  let is_labels_visible = (options.stadesterConfig.showLabels !== undefined) ? options.stadesterConfig.showLabels : true

  //Preserve effective_points array reference (already pre-sorted ascending by population and pixelRadius) so Deck.gl avoids re-uploading GPU buffers
  sorted_city_points = effective_points

  let circle_opacity = (options.stadesterConfig.opacity !== undefined) ? options.stadesterConfig.opacity : 0.7
  let fill_alpha = Math.round(255 * circle_opacity)
  let stroke_alpha = Math.min(255, Math.round(255 * Math.min(1.0, circle_opacity * 1.25)))

  // City circles layer (ScatterplotLayer for Chrome/WebKit, TextLayer for Firefox)
  if (is_firefox) {
    layers_array.push(
      new TextLayer({
        id: `stadester-cities-ff-${projection}`,
        data: sorted_city_points,
        getText: () => (is_halo) ? '○' : '●',
        characterSet: FIREFOX_CITY_CHARSET,
        fontFamily: 'Segoe UI Symbol, Arial, sans-serif',
        fontSettings: FIREFOX_FONT_SETTINGS,
        getPosition: (d: any) => d.position,
        getSize: (d: any) => d.pixelRadius * 2,
        getColor: (d: any) => {
          if (isCityRegionHighlighted(d.region, hovered_region)) {
            let r = Math.round(d.color[0] * 0.7 + 255 * 0.3)
            let g = Math.round(d.color[1] * 0.7 + 255 * 0.3)
            let b = Math.round(d.color[2] * 0.7 + 255 * 0.3)
            return [r, g, b, Math.min(255, fill_alpha + 35)]
          }
          return [d.color[0], d.color[1], d.color[2], (is_halo) ? stroke_alpha : fill_alpha]
        },
        updateTriggers: {
          getColor: [hovered_region, fill_alpha, stroke_alpha, is_halo],
          getText: [is_halo],
        },
        getTextAnchor: 'middle',
        getAlignmentBaseline: 'center',
        sizeUnits: 'pixels',
        sizeScale: 1,
        sizeMinPixels: is_mobile ? 4.5 : 6.5,
        sizeMaxPixels: is_mobile ? 65.0 : 130.0,
        coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
        billboard: true,
        pickable: is_pickable,
        autoHighlight: is_pickable,
        highlightColor: [255, 255, 255, 100],
        background: false,
        onClick: (info: any) => {
          if (is_drawing || !options.onSelectCity)
            return false
          if (info.object) {
            options.onSelectCity(
              info.object,
              info.coordinate ? [info.coordinate[0], info.coordinate[1]] : undefined,
              info.x,
              info.y
            )
            return true
          }
          return false
        },
        onHover: (info: any) => {
          if (is_drawing)
            return
          if (options.onHoverCity)
            options.onHoverCity(info.object || null, info.x, info.y)
        },
        parameters: FLAT_LAYER_PARAMS,
        extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_EXTENSIONS : EMPTY_EXTENSIONS,
      })
    )
  } else {
    let has_matching_object_points = Boolean(
      sorted_city_points.length > 0 &&
      (!options.binary_attributes || options.binary_attributes.length === sorted_city_points.length)
    )
    let use_binary_attrs = Boolean(
      options.binary_attributes &&
      options.binary_attributes.length > 0 &&
      (!hovered_region || !has_matching_object_points) &&
      (sorted_city_points.length === 0 || options.binary_attributes.length === sorted_city_points.length)
    )
    let scatterplot_data: any = use_binary_attrs
      ? getStableBinaryScatterplotData(options.binary_attributes!)
      : sorted_city_points

    layers_array.push(
      new ScatterplotLayer({
        id: `stadester-cities-${projection}`,
        data: scatterplot_data,
        ...(use_binary_attrs
          ? {}
          : {
              getPosition: (d: any) => d.position,
              getRadius: (d: any) => d.pixelRadius,
              getFillColor: (d: any) => {
                if (isCityRegionHighlighted(d.region, hovered_region)) {
                  let r = Math.round(d.color[0] * 0.7 + 255 * 0.3)
                  let g = Math.round(d.color[1] * 0.7 + 255 * 0.3)
                  let b = Math.round(d.color[2] * 0.7 + 255 * 0.3)
                  return [r, g, b, Math.min(255, fill_alpha + 35)]
                }
                return [d.color[0], d.color[1], d.color[2], fill_alpha]
              },
              getLineColor: (d: any) => {
                if (isCityRegionHighlighted(d.region, hovered_region)) {
                  let r = Math.round(d.color[0] * 0.7 + 255 * 0.3)
                  let g = Math.round(d.color[1] * 0.7 + 255 * 0.3)
                  let b = Math.round(d.color[2] * 0.7 + 255 * 0.3)
                  return [r, g, b, 255]
                }
                return [d.color[0], d.color[1], d.color[2], stroke_alpha]
              },
              updateTriggers: {
                getFillColor: [hovered_region, fill_alpha],
                getLineColor: [hovered_region, stroke_alpha],
              },
            }),
        getLineWidth: 1.5,
        lineWidthUnits: 'pixels',
        lineWidthMinPixels: 1.5,
        stroked: is_halo,
        filled: !is_halo,
        radiusUnits: 'pixels',
        radiusMinPixels: is_mobile ? 2.0 : 3.25,
        radiusMaxPixels: is_mobile ? 32.0 : 65.0,
        coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
        billboard: true,
        pickable: is_pickable,
        autoHighlight: is_pickable,
        highlightColor: [255, 255, 255, 100],
        onClick: (info: any) => {
          if (is_drawing || !options.onSelectCity)
            return false
          let picked_obj = info.object || resolvePickedCity(info.index, sorted_city_points, options.pick_table)
          if (picked_obj) {
            options.onSelectCity(
              picked_obj,
              info.coordinate ? [info.coordinate[0], info.coordinate[1]] : undefined,
              info.x,
              info.y
            )
            return true
          }
          return false
        },
        onHover: (info: any) => {
          if (is_drawing)
            return
          let picked_obj = info.object || resolvePickedCity(info.index, sorted_city_points, options.pick_table)
          if (options.onHoverCity)
            options.onHoverCity(picked_obj || null, info.x, info.y)
        },
        parameters: FLAT_LAYER_PARAMS,
        extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_EXTENSIONS : EMPTY_EXTENSIONS,
      })
    )
  }

  // City selection highlight ring
  if (options.selectedCityKey) {
    let selected_city_item = options.selected_city_point ||
      effective_points.find((arg0_c: any) => arg0_c.key === options.selectedCityKey) ||
      (options.reconciled_labels ? options.reconciled_labels.find((arg0_c: any) => arg0_c.key === options.selectedCityKey) : undefined)
    if (selected_city_item) {
      if (is_firefox) {
        layers_array.push(
          new TextLayer({
            id: `stadester-selected-ring-ff-${projection}`,
            data: [selected_city_item],
            getText: () => '○',
            characterSet: FIREFOX_RING_CHARSET,
            fontFamily: 'Segoe UI Symbol, Arial, sans-serif',
            fontSettings: FIREFOX_FONT_SETTINGS,
            getPosition: (d: any) => d.position,
            getSize: (d: any) => (is_mobile ? (d.pixelRadius * 0.70 + 2.5) : (d.pixelRadius + 4)) * 2,
            getColor: [239, 68, 68, 255],
            getTextAnchor: 'middle',
            getAlignmentBaseline: 'center',
            sizeUnits: 'pixels',
            sizeScale: 1,
            coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
            billboard: true,
            background: false,
            extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_EXTENSIONS : EMPTY_EXTENSIONS,
            parameters: FLAT_LAYER_PARAMS,
            pickable: false,
          })
        )
      } else {
        layers_array.push(
          new ScatterplotLayer({
            id: `stadester-selected-ring-${projection}`,
            data: [selected_city_item],
            getPosition: (d: any) => d.position,
            getRadius: (d: any) => is_mobile ? (d.pixelRadius * 0.70 + 2.5) : (d.pixelRadius + 4),
            stroked: true,
            filled: false,
            getLineColor: [239, 68, 68, 255],
            getLineWidth: 2.5,
            lineWidthUnits: 'pixels',
            radiusUnits: 'pixels',
            coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
            billboard: true,
            extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_EXTENSIONS : EMPTY_EXTENSIONS,
            parameters: FLAT_LAYER_PARAMS,
            pickable: false,
          })
        )
      }
    }
  }

  // City text labels
  if (is_labels_visible) {
    let visible_label_cities = options.reconciled_labels

    if (visible_label_cities === undefined) {
      visible_label_cities = options.stadesterLabels

      if (visible_label_cities && visible_label_cities.length > 0) {
        if (visible_label_cities[0]?.projection && visible_label_cities[0].projection !== projection)
          visible_label_cities = undefined
      }

      if (visible_label_cities && visible_label_cities.length > 0) {
        visible_label_cities = visible_label_cities.filter((arg0_c: any) =>
          arg0_c &&
          arg0_c.position &&
          Number.isFinite(arg0_c.position[0]) &&
          Number.isFinite(arg0_c.position[1]) &&
          typeof arg0_c.shortName === 'string' &&
          arg0_c.shortName.trim().length > 0
        )

        //Reconcile capital cities isomorphically with authoritative historical border features
        if (active_capitals_by_key.size > 0 || active_capitals_by_name.size > 0 || active_capitals_list.length > 0 || acapital_state_ids.size > 0 || active_state_ids.size > 0) {
          visible_label_cities = reconcileCitiesWithAuthoritativeBorders(
            visible_label_cities,
            active_capitals_by_key,
            active_capitals_by_name,
            acapital_state_ids,
            active_state_capitals_by_sid,
            active_state_ids,
            active_polity_names,
            authoritative_capitals_by_city,
            active_capitals_list,
            options.polity_features
          )
        }

        //Sort labels ascending by priority so non-capitals render first and capitals / larger cities render on top
        visible_label_cities = [...visible_label_cities].sort(compareLabelsByPriorityAsc)
      }
    }

    if (visible_label_cities && visible_label_cities.length > 0) {
      let enable_underlines = Boolean(
        options.stadesterConfig?.showCapitals !== false &&
        options.stadesterConfig?.showCapitalUnderlines !== false
      )
      let label_bg_color = options.stadesterConfig?.labelBackgroundColor || '#000000'
      let label_bg_lum = computeCssColourLuminance(label_bg_color, 0)
      let label_charset = getPersistentLabelCharacterSet(visible_label_cities)
      let label_font_scale = (options.stadesterConfig?.labelFontSize !== undefined && Number.isFinite(options.stadesterConfig.labelFontSize))
        ? Math.max(0.5, Math.min(2.0, options.stadesterConfig.labelFontSize))
        : 1.0
      let label_border_radius = 2*label_font_scale
      let label_country_ratio = clampLabelCountryRatio(options.stadesterConfig?.labelCountryRatio)
      let label_opacity = (options.stadesterConfig?.labelOpacity !== undefined && Number.isFinite(options.stadesterConfig.labelOpacity))
        ? Math.max(0, Math.min(1, options.stadesterConfig.labelOpacity))
        : 1.0
      let label_force_middle = options.stadesterConfig?.labelForceMiddle !== false
      let use_label_halo = Boolean(options.stadesterConfig?.labelHalo)
      let parsed_bg = parseCssColour(label_bg_color) || { a: 1, b: 0, g: 0, has_explicit_alpha: false, r: 0 }
      let is_light_label_bg = parsed_bg.a >= 0.35 && label_bg_lum >= 140
      let label_bg_alpha = Math.max(0, Math.min(255, Math.round(230*parsed_bg.a*label_opacity)))
      let has_label_bg = !use_label_halo && label_bg_alpha > 0
      let label_pad_x = has_label_bg ? 4*label_font_scale : 0
      let label_pad_y = has_label_bg ? 2*label_font_scale : 0
      let label_bg_rgba: [number, number, number, number] = [parsed_bg.r, parsed_bg.g, parsed_bg.b, label_bg_alpha]
      let min_label_px = Math.max(5, Math.round(9*label_font_scale))

      let buildSpriteIconLayer = (
        arg0_items: any[],
        arg1_layer_id: string,
        arg2_channel: StadesterLabelAtlasChannel,
        arg3_use_bg_pill: boolean
      ): any | null => {
        if (arg0_items.length === 0 || label_opacity <= 0)
          return null
        let halo_alpha = arg3_use_bg_pill ? 0 : parsed_bg.a*(is_light_label_bg ? 0.88 : 0.84)
        let halo_rgb: [number, number, number] = [parsed_bg.r, parsed_bg.g, parsed_bg.b]
        let default_text_rgb: [number, number, number] = is_light_label_bg ? [15, 15, 15] : [255, 255, 255]
        let sprite_requests: StadesterLabelSpriteRequest[] = new Array(arg0_items.length)

        for (let i = 0; i < arg0_items.length; i++) {
          let d = arg0_items[i]
          let font_sz = Math.max(min_label_px, calcLabelFontSizePx(d.population, label_font_scale))
          let is_cap_styled = Boolean(d.isCapital && options.stadesterConfig?.showCapitals !== false)
          let text_rgb = default_text_rgb
          let text_alpha = 0.97
          let ul_rgb: [number, number, number] | undefined
          let ul_alpha: number | undefined

          if (is_cap_styled) {
            let cap_rgba = getCapitalColorRgba(d, options.stadesterConfig, undefined, is_light_label_bg)
            text_rgb = [cap_rgba[0], cap_rgba[1], cap_rgba[2]]
            text_alpha = (cap_rgba[3]/255)*0.99
            if (enable_underlines) {
              ul_rgb = text_rgb
              ul_alpha = text_alpha
            }
          }

          let sub_text = typeof d.nationalSublabel === 'string' && d.nationalSublabel.length > 0 ? d.nationalSublabel : undefined
          sprite_requests[i] = {
            backgroundBorderRadius: arg3_use_bg_pill ? label_border_radius : undefined,
            backgroundPadX: arg3_use_bg_pill ? label_pad_x : undefined,
            backgroundPadY: arg3_use_bg_pill ? label_pad_y : undefined,
            backgroundRgba: arg3_use_bg_pill ? label_bg_rgba : undefined,
            fontSizePx: font_sz,
            haloAlpha: halo_alpha,
            haloRgb: halo_rgb,
            sublabelFontSizePx: sub_text ? Math.max(5, font_sz*label_country_ratio) : undefined,
            sublabelPlacement: d.nationalSublabelPlacement === 'above' ? 'above' : 'below',
            sublabelText: sub_text,
            text: d.shortName,
            textAlpha: text_alpha,
            textRgb: text_rgb,
            underline: Boolean(d.isCapital && enable_underlines),
            underlineAlpha: ul_alpha,
            underlineRgb: ul_rgb,
          }
        }

        let atlas_result = ensureStadesterLabelAtlasForItems(sprite_requests, Boolean(options.font_ready), arg2_channel)
        if (!atlas_result)
          return null

        let sprite_items: any[] = []
        for (let i = 0; i < arg0_items.length; i++) {
          let d = arg0_items[i]
          let sprite = atlas_result.entries[i]
          if (!sprite)
            continue
          let base_offset: [number, number] = (
            d.labelOffsetX !== undefined && d.labelOffsetY !== undefined
              ? [d.labelOffsetX, d.labelOffsetY]
              : [d.pixelRadius + LABEL_DOT_GAP_PX + (arg3_use_bg_pill ? label_pad_x : 0), 0]
          )
          let anchor = d.labelAnchor || 'start'
          let baseline = label_force_middle ? 'center' : (d.labelBaseline || 'center')
          let sprite_offset = computeHaloSpritePixelOffset(base_offset, sprite, anchor, baseline)
          sprite_items.push({
            ...d,
            _haloPixelOffset: sprite_offset,
            _haloSpriteHeight: sprite.cssHeight,
            _haloSpriteKey: sprite.key,
          })
        }

        if (sprite_items.length === 0)
          return null

        return new IconLayer({
          alphaCutoff: 0.01,
          autoHighlight: is_pickable,
          billboard: true,
          coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
          data: sprite_items,
          extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_EXTENSIONS : EMPTY_EXTENSIONS,
          getIcon: (arg0_d: any) => arg0_d._haloSpriteKey || '',
          getPixelOffset: (arg0_d: any) => arg0_d._haloPixelOffset,
          getPosition: (arg0_d: any) => arg0_d.position,
          getSize: (arg0_d: any) => arg0_d._haloSpriteHeight || 18,
          highlightColor: is_light_label_bg ? [0, 0, 0, 45] : [255, 255, 255, 60],
          iconAtlas: atlas_result.snapshot.canvas as any,
          iconMapping: atlas_result.snapshot.mapping,
          id: arg1_layer_id,
          onClick: (info: any) => {
            if (is_drawing || !options.onSelectCity)
              return false
            if (info.object) {
              options.onSelectCity(
                info.object,
                info.coordinate ? [info.coordinate[0], info.coordinate[1]] : undefined,
                info.x,
                info.y
              )
              return true
            }
            return false
          },
          onHover: (info: any) => {
            if (is_drawing)
              return
            if (options.onHoverCity)
              options.onHoverCity(info.object || null, info.x, info.y)
          },
          opacity: label_opacity,
          parameters: FLAT_LAYER_PARAMS,
          pickable: is_pickable,
          sizeScale: 1,
          sizeUnits: 'pixels',
          textureParameters: {
            magFilter: 'linear',
            minFilter: 'linear',
          } as any,
          updateTriggers: {
            getIcon: [atlas_result.snapshot.version],
            getPixelOffset: [atlas_result.snapshot.version, label_font_scale, label_force_middle, label_country_ratio],
            getSize: [atlas_result.snapshot.version],
          },
        })
      }

      if (use_label_halo) {
        let halo_layer = buildSpriteIconLayer(visible_label_cities, `stadester-labels-halo-${projection}`, 'stadester-halo', false)
        if (halo_layer)
          layers_array.push(halo_layer)
      } else {
        let single_line_labels: any[] = []
        let stacked_capital_labels: any[] = []
        for (let i = 0; i < visible_label_cities.length; i++) {
          let item = visible_label_cities[i]
          if (item && typeof item.nationalSublabel === 'string' && item.nationalSublabel.length > 0)
            stacked_capital_labels.push(item)
          else
            single_line_labels.push(item)
        }

        if (single_line_labels.length > 0) {
          layers_array.push(
            new UnderlinedTextLayer({
              id: `stadester-labels-${projection}`,
              data: single_line_labels,
              enableUnderlines: enable_underlines,
              extensions: (projection === 'Globe') ? GLOBE_ANTIPODE_EXTENSIONS : EMPTY_EXTENSIONS,
              getPosition: (d: any) => d.position,
              getText: (d: any) => d.shortName,
              getSize: (d: any) => calcLabelFontSizePx(d.population, label_font_scale),
              sizeUnits: 'pixels',
              sizeMinPixels: min_label_px,
              isUnderlined: (d: any) => Boolean(d.isCapital && enable_underlines),
              getUnderlineColor: (d: any) => {
                if (!d.isCapital || !enable_underlines || label_opacity <= 0)
                  return [0, 0, 0, 0]

                let rgba = getCapitalColorRgba(d, options.stadesterConfig, undefined, is_light_label_bg)
                return label_opacity >= 0.999 ? rgba : [rgba[0], rgba[1], rgba[2], Math.round(rgba[3]*label_opacity)]
              },
              getColor: (d: any) => {
                if (label_opacity <= 0)
                  return [0, 0, 0, 0]

                let alpha = Math.round(255*label_opacity)
                if (!d.isCapital || options.stadesterConfig?.showCapitals === false)
                  return is_light_label_bg ? [15, 15, 15, alpha] : [255, 255, 255, alpha]

                let rgba = getCapitalColorRgba(d, options.stadesterConfig, undefined, is_light_label_bg)
                return label_opacity >= 0.999 ? rgba : [rgba[0], rgba[1], rgba[2], Math.round(rgba[3]*label_opacity)]
              },
              getTextAnchor: (d: any) => d.labelAnchor || 'start',
              getAlignmentBaseline: (d: any) => label_force_middle ? 'center' : (d.labelBaseline || 'center'),
              updateTriggers: {
                getAlignmentBaseline: [
                  label_force_middle,
                ],
                getBackgroundColor: [
                  label_bg_color,
                  label_opacity,
                ],
                getColor: [
                  options.stadesterConfig?.showCapitals,
                  options.stadesterConfig?.capitalColorMode,
                  options.stadesterConfig?.capitalConstantColor,
                  label_bg_color,
                  label_opacity,
                  is_playing ? null : options.polity_features,
                ],
                getPixelOffset: [
                  label_font_scale,
                  label_force_middle,
                ],
                getSize: [
                  label_font_scale,
                ],
                getTextAnchor: [
                  options.stadesterConfig?.labelAlignment ?? 'left',
                ],
                getUnderlineColor: [
                  enable_underlines,
                  options.stadesterConfig?.capitalColorMode,
                  options.stadesterConfig?.capitalConstantColor,
                  label_bg_color,
                  label_opacity,
                  is_playing ? null : options.polity_features,
                ],
                isUnderlined: [
                  enable_underlines,
                ],
              },
              getPixelOffset: (d: any) => (
                d.labelOffsetX !== undefined && d.labelOffsetY !== undefined
                  ? [d.labelOffsetX, d.labelOffsetY]
                  : [d.pixelRadius + LABEL_DOT_GAP_PX + label_pad_x, 0]
              ),
              background: label_bg_alpha > 0,
              getBackgroundColor: label_bg_rgba,
              backgroundPadding: [label_pad_x, label_pad_y],
              backgroundBorderRadius: label_border_radius,
              fontFamily: options.font_ready ? 'Karla, sans-serif' : 'Karla, Arial, sans-serif',
              fontWeight: 600,
              billboard: true,
              coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
              characterSet: label_charset,
              pickable: is_pickable,
              autoHighlight: is_pickable,
              highlightColor: is_light_label_bg ? [0, 0, 0, 45] : [255, 255, 255, 60],
              onClick: (info: any) => {
                if (is_drawing || !options.onSelectCity)
                  return false
                if (info.object) {
                  options.onSelectCity(
                    info.object,
                    info.coordinate ? [info.coordinate[0], info.coordinate[1]] : undefined,
                    info.x,
                    info.y
                  )
                  return true
                }
                return false
              },
              onHover: (info: any) => {
                if (is_drawing)
                  return
                if (options.onHoverCity)
                  options.onHoverCity(info.object || null, info.x, info.y)
              },
              parameters: FLAT_LAYER_PARAMS,
            })
          )
        }

        if (stacked_capital_labels.length > 0) {
          let stacked_bg_layer = buildSpriteIconLayer(stacked_capital_labels, `stadester-labels-stacked-${projection}`, 'stadester-stacked-bg', true)
          if (stacked_bg_layer)
            layers_array.push(stacked_bg_layer)
        }
      }
    }
  }

  //Return statement
  return layers_array
}
