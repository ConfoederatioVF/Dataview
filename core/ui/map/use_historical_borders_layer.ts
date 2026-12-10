import { COORDINATE_SYSTEM } from '@deck.gl/core'
import { PathStyleExtension } from '@deck.gl/extensions'
import { GeoJsonLayer } from '@deck.gl/layers'
import { transformGeometryToEqualEarth } from '@framework/geopng/equal_earth.ts'
import { sanitizePolygonGeometry } from '@framework/geopng/polygon_sanitizer.ts'
import { GlobeAntipodeCullExtension } from './layers/GlobeAntipodeCullExtension'
import { SafeSolidPolygonLayer } from './layers/SafeSolidPolygonLayer'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import { DEFAULT_UNIFIED_TIERS, type HistoricalBordersConfig, type ProjectionType } from '@framework/geopng/types.ts'

export interface HistoricalBordersLayerOptions {
  config?: HistoricalBordersConfig
  hoveredHistoricalId?: string | number | null
  historicalBordersData?: {
    count?: number
    date?: string
    features: HistoricalBorderFeature[]
    source?: 'naissance' | null
    tag?: string
    type: 'FeatureCollection'
    year?: number
    [key: string]: any
  } | null
  isDrawing?: boolean
  onHoverHistoricalFeature?: (arg0_feature: HistoricalBorderFeature | null, arg1_x?: number, arg2_y?: number) => void
  onSelectHistoricalFeature?: (arg0_feature: HistoricalBorderFeature, arg1_coord?: [number, number], arg2_x?: number, arg3_y?: number) => void
  projection: ProjectionType
  selectedHistoricalId?: string | number | null
  timelineYear: number
}

/**
 * Parses a hex colour string into an [r, g, b, a] tuple.
 *
 * @param {string} arg0_hex
 * @param {number} [arg1_alpha=255]
 *
 * @returns {[number, number, number, number]}
 */
function parseHexToRgba (arg0_hex: string, arg1_alpha: number = 255): [number, number, number, number] {
  //Convert from parameters
  let alpha = arg1_alpha
  let hex = (arg0_hex || '#d4af37').replace('#', '')

  //Function body
  if (hex.length === 3)
    hex = hex.split('').map((arg0_c) => arg0_c + arg0_c).join('')

  let num = parseInt(hex, 16)
  if (Number.isNaN(num))
    return [212, 175, 55, alpha]

  //Return statement
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255, alpha]
}

let cached_layer_data_map: WeakMap<object, Map<string, any[]>> = new WeakMap()

/**
 * Builds deck.gl GeoJsonLayers rendering temporally sliced historical borders from atlas_dejure.naissance and atlas_defacto.naissance.
 * Memoises transformed geometries and isolates hover and selection into lightweight overlay layers for optimal FPS.
 *
 * @param {HistoricalBordersLayerOptions} arg0_options
 *
 * @returns {GeoJsonLayer[] | null}
 */
export function createHistoricalBordersDeckLayer (
  arg0_options: HistoricalBordersLayerOptions
): GeoJsonLayer[] | null {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : ({} as HistoricalBordersLayerOptions)
  let borders_data = options.historicalBordersData
  let config = options.config
  let hovered_id = options.hoveredHistoricalId
  let on_hover = options.onHoverHistoricalFeature
  let on_select = options.onSelectHistoricalFeature
  let projection = options.projection
  let selected_id = options.selectedHistoricalId
  let _timeline_year = options.timelineYear

  //Declare local instance variables
  let base_layer: GeoJsonLayer
  let base_rgba: [number, number, number, number]
  let clean_tag: string
  let data_tag: string
  let feature_count: number
  let fill_alpha: number
  let fill_opacity: number
  let hovered_feat: any
  let is_cartesian: boolean
  let is_drawing: boolean = Boolean(options.isDrawing)
  let layer_data: any[]
  let layer_id: string
  let layers_array: GeoJsonLayer[] = []
  let proj_map: Map<string, any[]>
  let selected_feat: any
  let stroke_color: string
  let stroke_width: number

  //Guard clauses
  if (!borders_data || !borders_data.features || borders_data.features.length === 0)
    return null

  //Function body
  data_tag = (borders_data as any).tag || (borders_data as any).date || borders_data.features[0]?.properties?.date || (borders_data as any).year || ''
  clean_tag = data_tag ? String(data_tag).replace(/[^a-zA-Z0-9_-]/g, '_') : 'slice'
  feature_count = borders_data.features.length
  fill_opacity = (config?.fillOpacity !== undefined) ? config.fillOpacity : 0.0
  fill_alpha = Math.round(fill_opacity * 255)
  is_cartesian = (projection === 'Equirectangular' || projection === 'EqualEarth')
  stroke_color = config?.strokeColor || '#d4af37'
  stroke_width = (config?.strokeWidth !== undefined) ? config.strokeWidth : 1.25
  base_rgba = parseHexToRgba(stroke_color, 200)

  layer_id = `historical-borders-${projection}${config?.dataset ? `-${config.dataset}` : ''}-${clean_tag}-${feature_count}`

  //Retrieve or create memoised layer data with stable reference across renders
  if (!cached_layer_data_map.has(borders_data))
    cached_layer_data_map.set(borders_data, new Map())

  proj_map = cached_layer_data_map.get(borders_data)!
  if (proj_map.has(projection)) {
    layer_data = proj_map.get(projection)!
  } else {
    if (projection === 'EqualEarth') {
      layer_data = borders_data.features.map((arg0_f) => {
        let base_g = arg0_f.properties?._sanitized ? arg0_f.geometry : sanitizePolygonGeometry(arg0_f.geometry)
        return {
          ...arg0_f,
          geometry: transformGeometryToEqualEarth(base_g),
          raw_feature: arg0_f,
        }
      })
    } else {
      layer_data = borders_data.features.map((arg0_f) => ({
        ...arg0_f,
        geometry: arg0_f.properties?._sanitized ? arg0_f.geometry : sanitizePolygonGeometry(arg0_f.geometry),
        raw_feature: arg0_f,
      }))
    }
    proj_map.set(projection, layer_data)
  }

  let buildTierLayer = function (
    arg0_id: string,
    arg1_data: any[],
    arg2_width: number,
    arg3_dash?: [number, number] | null,
    arg4_tier_opts?: {
      fillEnabled?: boolean
      lineAlpha?: number
      pickable?: boolean
      strokeEnabled?: boolean
    }
  ): GeoJsonLayer {
    let tier_opts = arg4_tier_opts || {}
    let tier_fill = tier_opts.fillEnabled !== undefined ? tier_opts.fillEnabled : (fill_alpha > 0)
    let tier_line_rgba: [number, number, number, number] = tier_opts.lineAlpha !== undefined
      ? [base_rgba[0], base_rgba[1], base_rgba[2], tier_opts.lineAlpha]
      : base_rgba
    let tier_pickable = tier_opts.pickable !== undefined ? (tier_opts.pickable && !is_drawing) : !is_drawing
    let tier_stroked = tier_opts.strokeEnabled !== undefined ? (tier_opts.strokeEnabled && arg2_width > 0) : (arg2_width > 0)
    let extensions: any[] = []
    if (projection === 'Globe')
      extensions.push(new GlobeAntipodeCullExtension({ cullThreshold: -0.005 }))
    if (arg3_dash && arg3_dash.length >= 2)
      extensions.push(new PathStyleExtension({ dash: true }))

    let layer_props: any = {
      id: arg0_id,
      data: arg1_data,
      coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
      pickable: tier_pickable,
      autoHighlight: tier_pickable,
      highlightColor: [255, 255, 255, 50],
      stroked: tier_stroked,
      filled: tier_fill,
      lineWidthUnits: 'pixels',
      lineWidthMinPixels: tier_stroked ? Math.min(0.75, arg2_width) : 0,
      getLineWidth: arg2_width,
      getLineColor: tier_line_rgba,
      getFillColor: (arg0_d: any) => {
        let polity_color = arg0_d.properties?.polygonFill || arg0_d.properties?.fillColor || arg0_d.properties?.fill_color || arg0_d.properties?.symbol?.polygonFill || arg0_d.properties?.symbol?.fillColor || arg0_d.properties?.color
        if (polity_color && fill_alpha > 0)
          return parseHexToRgba(polity_color, fill_alpha)
        return [0, 0, 0, 0]
      },
      updateTriggers: {
        getFillColor: [stroke_color, fill_opacity, clean_tag],
        getLineColor: [stroke_color, tier_opts.lineAlpha ?? 200, clean_tag],
        getLineWidth: [arg2_width],
      },
      onClick: (arg0_info: any) => {
        if (is_drawing)
          return false
        if (arg0_info.object && on_select) {
          let coord: [number, number] | undefined = arg0_info.coordinate
            ? [arg0_info.coordinate[0], arg0_info.coordinate[1]]
            : undefined
          let raw_feat = arg0_info.object.raw_feature || arg0_info.object
          on_select(raw_feat, coord, arg0_info.x, arg0_info.y)
          return true
        }
        return false
      },
      onHover: (arg0_info: any) => {
        if (is_drawing)
          return
        if (on_hover) {
          let raw_feat = arg0_info.object?.raw_feature || arg0_info.object || null
          on_hover(raw_feat, arg0_info.x, arg0_info.y)
        }
      },
      extensions: extensions,
      _subLayerProps: {
        'polygons-fill': {
          type: SafeSolidPolygonLayer as any,
        },
      },
      parameters: {
        depthTest: false,
      },
    }

    if (arg3_dash && arg3_dash.length >= 2) {
      layer_props.dashJustified = true
      layer_props.dashUnits = 'pixels'
      layer_props.getDashArray = arg3_dash
    }

    return new GeoJsonLayer(layer_props)
  }

  //1. Base historical borders layer (Unified stacked ADM0 fill -> ADM3 -> ADM2 -> ADM1 -> ADM0 stroke, or single styled tier)
  if (config?.dataset === 'adm_unified_borders') {
    let tiers = {
      ...DEFAULT_UNIFIED_TIERS,
      ...(config.unifiedTiers || {}),
    }
    let adm0_data = layer_data.filter((arg0_f: any) => (
      Number(arg0_f.properties?.adm_level) === 0 ||
      (arg0_f.properties?.adm_level === undefined && !arg0_f.properties?.is_subadmin)
    ))
    let adm1_data = layer_data.filter((arg0_f: any) => Number(arg0_f.properties?.adm_level) === 1)
    let adm2_data = layer_data.filter((arg0_f: any) => Number(arg0_f.properties?.adm_level) === 2)
    let adm3_data = layer_data.filter((arg0_f: any) => Number(arg0_f.properties?.adm_level) === 3)
    let show_adm0 = Boolean((tiers.adm0Visible ?? true) && adm0_data.length > 0)
    let sub_fill_enabled = !show_adm0 && fill_alpha > 0
    let w_adm0 = stroke_width > 0 ? Math.max(stroke_width*1.5, 1.35) : 0
    let w_adm1 = stroke_width
    let w_adm2 = stroke_width > 0 ? Math.max(0.6, stroke_width*0.75) : 0
    let w_adm3 = stroke_width > 0 ? Math.max(0.45, stroke_width*0.55) : 0

    if (show_adm0) {
      layers_array.push(buildTierLayer(`${layer_id}-adm0-fill`, adm0_data, 0, null, {
        fillEnabled: true,
        pickable: true,
        strokeEnabled: false,
      }))
    }
    if ((tiers.adm3Visible ?? true) && adm3_data.length > 0) {
      layers_array.push(buildTierLayer(`${layer_id}-adm3`, adm3_data, w_adm3, [2, 3], {
        fillEnabled: sub_fill_enabled,
        lineAlpha: 165,
      }))
    }
    if ((tiers.adm2Visible ?? true) && adm2_data.length > 0) {
      layers_array.push(buildTierLayer(`${layer_id}-adm2`, adm2_data, w_adm2, [6, 4], {
        fillEnabled: sub_fill_enabled,
        lineAlpha: 185,
      }))
    }
    if ((tiers.adm1Visible ?? true) && adm1_data.length > 0) {
      layers_array.push(buildTierLayer(`${layer_id}-adm1`, adm1_data, w_adm1, null, {
        fillEnabled: sub_fill_enabled,
        lineAlpha: 215,
      }))
    }
    if (show_adm0 && w_adm0 > 0) {
      layers_array.push(buildTierLayer(`${layer_id}-adm0-stroke`, adm0_data, w_adm0, null, {
        fillEnabled: false,
        lineAlpha: 255,
        pickable: false,
        strokeEnabled: true,
      }))
    }
  } else {
    let single_dash: [number, number] | null = (config?.dataset === 'adm2_borders')
      ? [6, 4]
      : (config?.dataset === 'adm3_borders' ? [2, 3] : null)
    base_layer = buildTierLayer(layer_id, layer_data, stroke_width, single_dash)
    layers_array.push(base_layer)
  }

  //2. Selected historical feature overlay (single feature, zero impact on base layer)
  if (selected_id) {
    let clean_sel_id = String(selected_id).replace(/^naissance_/, '')
    selected_feat = layer_data.find((arg0_d: any) => {
      let d_id = String(arg0_d.id || arg0_d.properties?.id || '').replace(/^naissance_/, '')
      let raw_id = String(arg0_d.raw_feature?.id || arg0_d.raw_feature?.properties?.id || '').replace(/^naissance_/, '')
      return (d_id && d_id === clean_sel_id) || (raw_id && raw_id === clean_sel_id)
    })

    if (selected_feat) {
      layers_array.push(
        new GeoJsonLayer({
          id: `historical-borders-selected-${projection}-${selected_id}`,
          data: [selected_feat],
          coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
          pickable: false,
          stroked: true,
          filled: true,
          getLineWidth: Math.max(stroke_width * 2.0, 2.5),
          getLineColor: [220, 38, 38, 255],
          getFillColor: [220, 38, 38, Math.max(fill_alpha, 55)],
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 2,
          extensions: (projection === 'Globe') ? [new GlobeAntipodeCullExtension({ cullThreshold: -0.005 })] : [],
          _subLayerProps: {
            'polygons-fill': {
              type: SafeSolidPolygonLayer as any,
            },
          },
          parameters: {
            depthTest: false,
          },
        })
      )
    }
  }

  //3. Hovered historical feature outline overlay (single feature stroke outline)
  if (!is_drawing && hovered_id && hovered_id !== selected_id) {
    let clean_hov_id = String(hovered_id).replace(/^naissance_/, '')
    hovered_feat = layer_data.find((arg0_d: any) => {
      let d_id = String(arg0_d.id || arg0_d.properties?.id || '').replace(/^naissance_/, '')
      let raw_id = String(arg0_d.raw_feature?.id || arg0_d.raw_feature?.properties?.id || '').replace(/^naissance_/, '')
      return (d_id && d_id === clean_hov_id) || (raw_id && raw_id === clean_hov_id)
    })

    if (hovered_feat) {
      layers_array.push(
        new GeoJsonLayer({
          id: `historical-borders-hovered-${projection}-${hovered_id}`,
          data: [hovered_feat],
          coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
          pickable: false,
          stroked: true,
          filled: false,
          getLineWidth: Math.max(stroke_width * 1.5, 2.0),
          getLineColor: [255, 255, 255, 240],
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1.5,
          extensions: (projection === 'Globe') ? [new GlobeAntipodeCullExtension({ cullThreshold: -0.005 })] : [],
          _subLayerProps: {
            'polygons-fill': {
              type: SafeSolidPolygonLayer as any,
            },
          },
          parameters: {
            depthTest: false,
          },
        })
      )
    }
  }

  //Return statement
  return layers_array
}
