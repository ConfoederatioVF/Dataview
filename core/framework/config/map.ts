import JSON5 from 'json5'
import rawAtlasConfig from '../../../common/layers/atlas.json5?raw'
import rawMapConfig from '../../../common/defines/map_defines.json5?raw'
import rawStadesterConfig from '../../../common/layers/stadester.json5?raw'
import { onConfigUpdate, onLayersUpdate } from './config_hot_reload'

export interface BasemapDefinition {
  attribution?: string
  default_border_color?: string
  default_border_colour?: string
  defaultBorderColor?: string
  defaultBorderColour?: string
  id: 'dark' | 'light' | 'satellite' | 'topo' | 'none'
  label: string
  url?: string
}

export interface MapDefines {
  initialMercator: {
    longitude: number
    latitude: number
    zoom: number
    pitch: number
    bearing: number
    maxZoom: number
    minZoom: number
    pixelOffset?: number
  }
  initialGlobe: {
    longitude: number
    latitude: number
    zoom: number
    pitch: number
    bearing: number
    maxZoom: number
    minZoom: number
    pixelOffset?: number
  }
  initialEquirectangular: {
    target: [number, number, number]
    zoom: number
    minZoom: number
    maxZoom: number
    pixelOffset?: number
  }
  initialEqualEarth?: {
    target: [number, number, number]
    zoom: number
    minZoom: number
    maxZoom: number
    pixelOffset?: number
  }
  graticule: {
    latInterval: number
    lngInterval: number
    color: [number, number, number, number]
  }
}

export interface MapConfig {
  basemapLayers: BasemapDefinition[]
  defaultDataLayers?: string[]
  defaultPercentileBreaks: string
  desktopDisambiguationRadius?: number
  desktopPickRadius?: number
  equalEarthPixelOffset?: number
  equirectangularPixelOffset?: number
  globePixelOffset?: number
  mapDefines: MapDefines
  mercatorPixelOffset?: number
  touchBorderDisambiguationRadius?: number
  touchDisambiguationRadius?: number
  touchPickRadius?: number
}

export let ATLAS_CONFIG: Record<string, any> = JSON5.parse(rawAtlasConfig)
export let MAP_CONFIG: MapConfig = JSON5.parse(rawMapConfig)
export let STADESTER_CONFIG: Record<string, any> = JSON5.parse(rawStadesterConfig)

//Keep in-place object reference synchronised on hot reload
onConfigUpdate('map', (arg0_next_config) => {
  if (arg0_next_config && typeof arg0_next_config === 'object')
    Object.assign(MAP_CONFIG, arg0_next_config)
})

onLayersUpdate((arg0_next_layers) => {
  if (arg0_next_layers && typeof arg0_next_layers === 'object') {
    if (arg0_next_layers.atlas_overlays)
      ATLAS_CONFIG.atlas_overlays = arg0_next_layers.atlas_overlays
    if (arg0_next_layers.dejure_borders)
      ATLAS_CONFIG.dejure_borders = arg0_next_layers.dejure_borders
    if (arg0_next_layers.defacto_borders)
      ATLAS_CONFIG.defacto_borders = arg0_next_layers.defacto_borders
    if (arg0_next_layers.subadmin_borders)
      ATLAS_CONFIG.subadmin_borders = arg0_next_layers.subadmin_borders
    if (arg0_next_layers.stadester)
      STADESTER_CONFIG.stadester = arg0_next_layers.stadester
  }
})

/**
 * Returns the configured default border stroke colour for a given basemap id from `map_defines.json5`.
 * Falls back to `arg1_fallback` (or `'#ffffff'`) when no basemap-specific default is configured.
 *
 * @param {string} [arg0_basemap_id]
 * @param {string} [arg1_fallback='#ffffff']
 *
 * @returns {string}
 */
export function getDefaultBorderColourForBasemap (
  arg0_basemap_id?: string,
  arg1_fallback?: string
): string {
  //Convert from parameters
  let basemap_id = arg0_basemap_id
  let fallback = (arg1_fallback && arg1_fallback.trim().length > 0) ? arg1_fallback.trim() : '#ffffff'

  //Declare local instance variables
  let layers = Array.isArray(MAP_CONFIG.basemapLayers) ? MAP_CONFIG.basemapLayers : []
  let matched: BasemapDefinition | undefined
  let raw_colour: any

  //Guard clauses
  if (layers.length === 0)
    return fallback

  //Function body
  matched = basemap_id
    ? layers.find((arg0_l) => arg0_l.id === basemap_id)
    : layers[0]

  raw_colour = matched
    ? (matched.defaultBorderColour ?? matched.defaultBorderColor ?? matched.default_border_colour ?? matched.default_border_color)
    : undefined

  //Return statement
  return (typeof raw_colour === 'string' && raw_colour.trim().length > 0)
    ? raw_colour.trim()
    : fallback
}


/**
 * Returns the configured pixel offset for a given projection mode.
 * Defaults to 0 if unspecified.
 *
 * @param {string} arg0_projection
 *
 * @returns {number}
 */
export function getPixelOffset (arg0_projection: string): number {
  //Convert from parameters
  let projection = arg0_projection

  //Declare local instance variables
  let defs = MAP_CONFIG.mapDefines as any

  //Guard clauses
  if (!defs)
    return 0

  //Function body
  if (projection === 'Mercator') {
    return defs.initialMercator?.pixelOffset ?? defs.mercator?.pixelOffset ?? MAP_CONFIG.mercatorPixelOffset ?? 0
  } else if (projection === 'Globe') {
    return defs.initialGlobe?.pixelOffset ?? defs.globe?.pixelOffset ?? MAP_CONFIG.globePixelOffset ?? 0
  } else if (projection === 'Equirectangular') {
    return defs.initialEquirectangular?.pixelOffset ?? defs.equirectangular?.pixelOffset ?? MAP_CONFIG.equirectangularPixelOffset ?? 0
  } else if (projection === 'EqualEarth') {
    return defs.initialEqualEarth?.pixelOffset ?? defs.equalEarth?.pixelOffset ?? MAP_CONFIG.equalEarthPixelOffset ?? 0
  }

  //Return statement
  return 0
}


/**
 * Resolves the effective border stroke colour for a basemap while preserving a user's explicit custom override.
 *
 * @param {string} [arg0_basemap_id]
 * @param {string} [arg1_fallback='#ffffff']
 * @param {string} [arg2_current_stroke]
 * @param {boolean} [arg3_has_custom_stroke=false]
 *
 * @returns {string}
 */
export function resolveEffectiveBorderStrokeColour (
  arg0_basemap_id?: string,
  arg1_fallback?: string,
  arg2_current_stroke?: string,
  arg3_has_custom_stroke?: boolean
): string {
  //Convert from parameters
  let basemap_id = arg0_basemap_id
  let current_stroke = arg2_current_stroke
  let fallback = arg1_fallback
  let has_custom_stroke = Boolean(arg3_has_custom_stroke)

  //Guard clauses
  if (has_custom_stroke && typeof current_stroke === 'string' && current_stroke.trim().length > 0)
    return current_stroke.trim()

  //Return statement
  return getDefaultBorderColourForBasemap(basemap_id, fallback)
}
