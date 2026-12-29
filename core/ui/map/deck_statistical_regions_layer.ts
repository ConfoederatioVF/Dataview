/**
 * Deck.gl overlay builder and reactive data hook for Graph Overlay Statistical Regions
 * (translucent subregion/continent fills, haloed outer & internal statistical border arcs,
 * and sharp Karla region badges across Mercator, Globe, Equirectangular, and Equal Earth).
 *
 * @module core/ui/map/deck_statistical_regions_layer
 */

import { useEffect, useState } from 'react'
import { COORDINATE_SYSTEM } from '@deck.gl/core'
import { PathStyleExtension } from '@deck.gl/extensions'
import { GeoJsonLayer, PathLayer, TextLayer } from '@deck.gl/layers'
import {
  projectEqualEarth,
  transformGeometryToEqualEarth,
} from '@framework/geopng/equal_earth.ts'
import {
  normaliseOverlayGraphRegionPreset,
  type OverlayGraphRegionPresetId,
  type ProjectionType,
} from '@framework/geopng/types.ts'
import {
  clearStatisticalRegionsClientCache,
  fetchStatisticalRegionsAsync,
  getCachedStatisticalRegions,
  type StatisticalBorderArc,
  type StatisticalRegionsPayload,
} from '@framework/overlay_graph/statistical_regions_client.ts'
import {
  onBordersUpdate,
  onConfigUpdate,
  onServerReconnect,
  onStatisticalRegionsUpdate,
} from '@framework/config/config_hot_reload'
import { hexToRgb } from './deck_layer_palette_utils'
import { DECK_TEXT_FONT_SETTINGS, getDeckSafeFontRenderer } from './deck_text_font_renderer'
import { GlobeAntipodeCullExtension } from './layers/GlobeAntipodeCullExtension'
import { SafeSolidPolygonLayer } from './layers/SafeSolidPolygonLayer'

export interface BuildStatisticalRegionsLayersOptions {
  continentNames?: Record<string, string>
  fontReady?: boolean
  isLightMode?: boolean
  payload: StatisticalRegionsPayload | null
  projection: ProjectionType
}

export interface StatisticalRegionsLayerBuckets {
  fills: any[]
  overlays: any[]
}

interface ProjectedArcDatum {
  kind: 'internal' | 'outer'
  leftRgb: [number, number, number]
  path: [number, number][]
}

interface ProjectedLabelDatum {
  colourRgb: [number, number, number]
  id: string
  name: string
  position: [number, number]
}

interface ProjectedRegionCacheEntry {
  features: any[]
  internalArcs: ProjectedArcDatum[]
  labels: ProjectedLabelDatum[]
  outerArcs: ProjectedArcDatum[]
}

let DASH_EXTENSION = new PathStyleExtension({ dash: true })
let EMPTY_EXTENSIONS: any[] = []
let EXT_DASH: any[] = [DASH_EXTENSION]
let FLAT_PARAMS: any = {
  cullMode: 'none',
  depthMask: false,
  depthTest: false,
}
let GLOBE_CULL_EXTENSION = new GlobeAntipodeCullExtension({ cullThreshold: -0.005 })
let EXT_GLOBE: any[] = [GLOBE_CULL_EXTENSION]
let EXT_GLOBE_DASH: any[] = [GLOBE_CULL_EXTENSION, DASH_EXTENSION]

let projected_cache = new WeakMap<StatisticalRegionsPayload, Map<string, ProjectedRegionCacheEntry>>()


/**
 * Builds Deck.gl fill, border-stroke (outer + internal dashed), and label layers for the active
 * Graph Overlay statistical region preset across all 4 map projections.
 *
 * @param {BuildStatisticalRegionsLayersOptions} arg0_options
 *
 * @returns {StatisticalRegionsLayerBuckets}
 */
export function buildStatisticalRegionsLayers (
  arg0_options: BuildStatisticalRegionsLayersOptions
): StatisticalRegionsLayerBuckets {
  //Convert from parameters
  let continent_names = arg0_options.continentNames || {}
  let font_ready = Boolean(arg0_options.fontReady)
  let is_light_mode = Boolean(arg0_options.isLightMode)
  let payload = arg0_options.payload
  let projection = arg0_options.projection

  //Guard clauses
  if (!payload || !Array.isArray(payload.features) || payload.features.length === 0)
    return { fills: [], overlays: [] }

  //Declare local instance variables
  let coord_sys = (projection === 'Equirectangular' || projection === 'EqualEarth')
    ? COORDINATE_SYSTEM.CARTESIAN
    : COORDINATE_SYSTEM.LNGLAT
  let fill_alpha = is_light_mode ? 42 : 36
  let halo_colour: [number, number, number, number] = is_light_mode
    ? [15, 20, 28, 175]
    : [10, 14, 20, 215]
  let is_globe = projection === 'Globe'
  let label_bg_colour: [number, number, number, number] = is_light_mode
    ? [248, 250, 252, 228]
    : [12, 16, 22, 210]
  let label_text_colour: [number, number, number, number] = is_light_mode
    ? [15, 15, 15, 245]
    : [255, 255, 255, 248]
  let projected = getProjectedRegionData(payload, projection)
  let region_tag = payload.regionId

  //Function body
  let fill_layer = new GeoJsonLayer({
    coordinateSystem: coord_sys,
    data: projected.features,
    extensions: is_globe ? EXT_GLOBE : EMPTY_EXTENSIONS,
    filled: true,
    getFillColor: (arg0_d: any) => {
      let rgb = arg0_d._rgb || [200, 40, 40]
      return [rgb[0], rgb[1], rgb[2], fill_alpha]
    },
    id: `statistical-regions-fill-${region_tag}-${projection}`,
    parameters: FLAT_PARAMS,
    pickable: false,
    stroked: false,
    updateTriggers: {
      getFillColor: [fill_alpha, region_tag],
    },
    _subLayerProps: {
      'polygons-fill': {
        parameters: FLAT_PARAMS,
        pickable: false,
        tessellationResolution: is_globe ? 2 : 0,
        type: SafeSolidPolygonLayer as any,
      },
    },
  })

  let all_arcs = projected.outerArcs.length > 0 || projected.internalArcs.length > 0
    ? [...projected.outerArcs, ...projected.internalArcs]
    : []

  let overlay_layers: any[] = []

  if (all_arcs.length > 0) {
    overlay_layers.push(
      new PathLayer({
        capRounded: true,
        coordinateSystem: coord_sys,
        data: all_arcs,
        extensions: is_globe ? EXT_GLOBE : EMPTY_EXTENSIONS,
        getColor: halo_colour,
        getPath: (arg0_d: ProjectedArcDatum) => arg0_d.path,
        getWidth: (arg0_d: ProjectedArcDatum) => arg0_d.kind === 'internal' ? 4.2 : 3.6,
        id: `statistical-regions-halo-${region_tag}-${projection}`,
        jointRounded: true,
        parameters: FLAT_PARAMS,
        pickable: false,
        updateTriggers: {
          getColor: [is_light_mode],
        },
        widthUnits: 'pixels',
      })
    )
  }

  if (projected.outerArcs.length > 0) {
    overlay_layers.push(
      new PathLayer({
        capRounded: true,
        coordinateSystem: coord_sys,
        data: projected.outerArcs,
        extensions: is_globe ? EXT_GLOBE : EMPTY_EXTENSIONS,
        getColor: (arg0_d: ProjectedArcDatum) => [arg0_d.leftRgb[0], arg0_d.leftRgb[1], arg0_d.leftRgb[2], 245],
        getPath: (arg0_d: ProjectedArcDatum) => arg0_d.path,
        getWidth: 2.0,
        id: `statistical-regions-outer-${region_tag}-${projection}`,
        jointRounded: true,
        parameters: FLAT_PARAMS,
        pickable: false,
        widthUnits: 'pixels',
      })
    )
  }

  if (projected.internalArcs.length > 0) {
    overlay_layers.push(
      new PathLayer({
        capRounded: true,
        coordinateSystem: coord_sys,
        dashJustified: true,
        data: projected.internalArcs,
        extensions: is_globe ? EXT_GLOBE_DASH : EXT_DASH,
        getColor: [255, 255, 255, 245],
        getDashArray: [6, 4],
        getPath: (arg0_d: ProjectedArcDatum) => arg0_d.path,
        getWidth: 2.2,
        id: `statistical-regions-internal-${region_tag}-${projection}`,
        jointRounded: true,
        parameters: FLAT_PARAMS,
        pickable: false,
        widthUnits: 'pixels',
      })
    )
  }

  if (projected.labels.length > 0) {
    let label_data = projected.labels.map((arg0_l) => ({
      ...arg0_l,
      displayName: (payload.regionId === 'world' && continent_names[arg0_l.id])
        ? continent_names[arg0_l.id]
        : arg0_l.name,
    }))
    let char_set_items = new Set<string>()
    for (let i = 0; i < label_data.length; i++) {
      let txt = label_data[i].displayName
      for (let x = 0; x < txt.length; x++)
        char_set_items.add(txt[x])
    }

    overlay_layers.push(
      new TextLayer({
        background: true,
        backgroundBorderRadius: 0,
        backgroundPadding: [6, 3],
        billboard: true,
        characterSet: Array.from(char_set_items),
        coordinateSystem: coord_sys,
        data: label_data,
        extensions: is_globe ? EXT_GLOBE : EMPTY_EXTENSIONS,
        fontFamily: font_ready ? 'Karla, sans-serif' : 'Karla, Arial, sans-serif',
        fontSettings: DECK_TEXT_FONT_SETTINGS,
        fontWeight: 700,
        _getFontRenderer: getDeckSafeFontRenderer,
        getAlignmentBaseline: 'center',
        getBackgroundColor: label_bg_colour,
        getBorderColor: (arg0_d: any) => [arg0_d.colourRgb[0], arg0_d.colourRgb[1], arg0_d.colourRgb[2], 240],
        getBorderWidth: 1.5,
        getColor: label_text_colour,
        getPosition: (arg0_d: any) => arg0_d.position,
        getSize: 13,
        getText: (arg0_d: any) => arg0_d.displayName,
        getTextAnchor: 'middle',
        id: `statistical-regions-labels-${region_tag}-${projection}`,
        parameters: FLAT_PARAMS,
        pickable: false,
        sizeUnits: 'pixels',
        updateTriggers: {
          getBackgroundColor: [is_light_mode],
          getColor: [is_light_mode],
          getText: [payload.regionId, continent_names],
        },
      })
    )
  }

  //Return statement
  return {
    fills: [fill_layer],
    overlays: overlay_layers,
  }
}


/**
 * React hook that lazily fetches and caches the statistical region border geometry
 * for the active Graph Overlay region preset when the user toggles 'View Statistical Regions' on.
 *
 * @param {boolean} arg0_enabled
 * @param {OverlayGraphRegionPresetId | string | null | undefined} arg1_region_preset
 *
 * @returns {StatisticalRegionsPayload | null}
 */
export function useStatisticalRegionsData (
  arg0_enabled: boolean,
  arg1_region_preset?: OverlayGraphRegionPresetId | string | null
): StatisticalRegionsPayload | null {
  //Convert from parameters
  let enabled = Boolean(arg0_enabled)
  let region_preset = normaliseOverlayGraphRegionPreset(arg1_region_preset)

  //Declare local instance variables
  let [payload, set_payload] = useState<StatisticalRegionsPayload | null>(() =>
    enabled ? getCachedStatisticalRegions(region_preset) : null
  )
  let [refresh_rev, set_refresh_rev] = useState<number>(0)

  //Function body
  //Invalidate client cache and trigger seamless background re-fetch whenever live statistical region
  //defines (`regional_presets.json5`, `overlay_graph.json5`) or upstream geometries (`adm1`, NE50m) refresh.
  useEffect(() => {
    let triggerRefresh = () => {
      clearStatisticalRegionsClientCache()
      set_refresh_rev((arg0_v) => arg0_v + 1)
    }
    let unsub_sr = onStatisticalRegionsUpdate(triggerRefresh)
    let unsub_rp = onConfigUpdate('regional_presets', triggerRefresh)
    let unsub_og = onConfigUpdate('overlay_graph', triggerRefresh)
    let unsub_bd = onBordersUpdate(triggerRefresh)
    let unsub_rc = onServerReconnect(triggerRefresh)

    return () => {
      unsub_sr()
      unsub_rp()
      unsub_og()
      unsub_bd()
      unsub_rc()
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      set_payload(null)
      return
    }

    let is_refresh = refresh_rev > 0
    let cached = !is_refresh ? getCachedStatisticalRegions(region_preset) : null
    if (cached) {
      set_payload(cached)
      return
    }

    let cancelled = false
    //Keep displaying the previous payload until the freshly computed regions finish loading (zero flicker)
    void fetchStatisticalRegionsAsync(region_preset, { force: is_refresh })
      .then((arg0_data) => {
        if (!cancelled)
          set_payload(arg0_data)
      })
      .catch((arg0_err) => {
        console.error('[StatisticalRegions] Failed fetching statistical region borders:', arg0_err)
      })

    return () => {
      cancelled = true
    }
  }, [enabled, refresh_rev, region_preset])

  //Return statement
  return enabled ? payload : null
}


/**
 * Transforms and memoises a `StatisticalRegionsPayload` for a specific map projection.
 *
 * @param {StatisticalRegionsPayload} arg0_payload
 * @param {ProjectionType} arg1_projection
 *
 * @returns {ProjectedRegionCacheEntry}
 */
function getProjectedRegionData (
  arg0_payload: StatisticalRegionsPayload,
  arg1_projection: ProjectionType
): ProjectedRegionCacheEntry {
  //Convert from parameters
  let payload = arg0_payload
  let projection = arg1_projection

  //Declare local instance variables
  let by_proj = projected_cache.get(payload)
  if (!by_proj) {
    by_proj = new Map<string, ProjectedRegionCacheEntry>()
    projected_cache.set(payload, by_proj)
  }

  let hit = by_proj.get(projection)
  if (hit)
    return hit

  //Function body
  let is_equal_earth = projection === 'EqualEarth'
  let is_globe = projection === 'Globe'

  let features = payload.features.map((arg0_f) => ({
    ...arg0_f,
    _rgb: hexToRgb(arg0_f.properties.colour),
    geometry: is_equal_earth
      ? transformGeometryToEqualEarth(arg0_f.geometry)
      : arg0_f.geometry,
  }))

  let internal_arcs: ProjectedArcDatum[] = []
  let outer_arcs: ProjectedArcDatum[] = []
  let src_arcs: StatisticalBorderArc[] = Array.isArray(payload.arcs) ? payload.arcs : []

  for (let i = 0; i < src_arcs.length; i++) {
    let arc = src_arcs[i]
    let path_pts: [number, number][]
    if (is_equal_earth) {
      path_pts = arc.path.map((arg0_pt) => projectEqualEarth(arg0_pt[0], arg0_pt[1]))
    } else if (is_globe) {
      path_pts = subdividePathForGlobe(arc.path, 2.0)
    } else {
      path_pts = arc.path
    }
    let datum: ProjectedArcDatum = {
      kind: arc.kind,
      leftRgb: hexToRgb(arc.leftColour),
      path: path_pts,
    }
    if (arc.kind === 'internal')
      internal_arcs.push(datum)
    else
      outer_arcs.push(datum)
  }

  let labels: ProjectedLabelDatum[] = payload.features.map((arg0_f) => {
    let pt = arg0_f.properties.labelPoint || [0, 0]
    let pos: [number, number] = is_equal_earth
      ? projectEqualEarth(pt[0], pt[1])
      : [pt[0], pt[1]]
    return {
      colourRgb: hexToRgb(arg0_f.properties.colour),
      id: arg0_f.properties.id,
      name: arg0_f.properties.name,
      position: pos,
    }
  })

  let built: ProjectedRegionCacheEntry = {
    features,
    internalArcs: internal_arcs,
    labels,
    outerArcs: outer_arcs,
  }
  by_proj.set(projection, built)

  //Return statement
  return built
}


/**
 * Subdivides polyline segments exceeding `arg1_max_step_deg` so long straight statistical dividers
 * (such as the 60°E Ural line or 131°E Wallacea line) hug the curved 3D Globe surface cleanly.
 *
 * @param {[number, number][]} arg0_path
 * @param {number} arg1_max_step_deg
 *
 * @returns {[number, number][]}
 */
function subdividePathForGlobe (
  arg0_path: [number, number][],
  arg1_max_step_deg: number
): [number, number][] {
  //Convert from parameters
  let max_step = arg1_max_step_deg
  let path_pts = arg0_path

  //Guard clauses
  if (path_pts.length < 2)
    return path_pts

  //Declare local instance variables
  let out: [number, number][] = [path_pts[0]]

  //Function body
  for (let i = 1; i < path_pts.length; i++) {
    let a = path_pts[i - 1]
    let b = path_pts[i]
    let dx = b[0] - a[0]
    let dy = b[1] - a[1]
    let span = Math.max(Math.abs(dx), Math.abs(dy))
    if (span > max_step && span < 180) {
      let steps = Math.ceil(span/max_step)
      for (let s = 1; s < steps; s++) {
        let t = s/steps
        out.push([a[0] + dx*t, a[1] + dy*t])
      }
    }
    out.push(b)
  }

  //Return statement
  return out
}
