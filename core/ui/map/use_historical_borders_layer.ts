import { COORDINATE_SYSTEM } from '@deck.gl/core'
import { PathStyleExtension } from '@deck.gl/extensions'
import { GeoJsonLayer, PathLayer } from '@deck.gl/layers'
import {
  getBinaryIdMap,
  type SubadminBinarySlice,
} from '@framework/atlas/dvsb_format.ts'
import { transformGeometryToEqualEarth } from '@framework/geopng/equal_earth.ts'
import { sanitizePolygonGeometry } from '@framework/geopng/polygon_sanitizer.ts'
import {
  getBinaryFeaturePathData,
  getBinaryTierFillData,
  getBinaryTierStrokeData,
} from './historical_borders_binary_data.ts'
import {
  createGpuPoolFillLayer,
  createGpuPoolStrokeLayer,
  getStandbyGpuTimelinePool,
  resolveSubpixelStrokeStyle,
} from './historical_borders_gpu_pool.ts'
import { GlobeAntipodeCullExtension } from './layers/GlobeAntipodeCullExtension'
import { SafeSolidPolygonLayer } from './layers/SafeSolidPolygonLayer'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import {
  parseCssColour,
  parseCssColourToRgbaBytes,
} from '@framework/utils/colour_utils.ts'
import { DEFAULT_UNIFIED_TIERS, normaliseBorderDatasetId, type HistoricalBordersConfig, type ProjectionType } from '@framework/geopng/types.ts'
import { ATLAS_CONFIG } from '@common'

export interface HistoricalBordersLayerOptions {
  config?: HistoricalBordersConfig
  hoveredHistoricalId?: string | number | null
  historicalBordersData?: {
    binary?: SubadminBinarySlice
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

//Module-level singleton extensions so Deck.gl never recompiles shader programs across renders
let GLOBE_CULL_EXTENSION = new GlobeAntipodeCullExtension({ cullThreshold: -0.005 })
let DASH_PATH_EXTENSION = new PathStyleExtension({ dash: true })
let EXT_NONE: any[] = []
let EXT_GLOBE: any[] = [GLOBE_CULL_EXTENSION]
let EXT_DASH: any[] = [DASH_PATH_EXTENSION]
let EXT_GLOBE_DASH: any[] = [GLOBE_CULL_EXTENSION, DASH_PATH_EXTENSION]

let cached_layer_data_map: WeakMap<object, Map<string, any[]>> = new WeakMap()

/**
 * Parses a hex or RGBA colour string into an [r, g, b, a] tuple, scaling `arg1_alpha` by explicit alpha when present.
 *
 * @param {string} arg0_colour
 * @param {number} [arg1_alpha=255]
 *
 * @returns {[number, number, number, number]}
 */
function parseHexToRgba (arg0_colour: string, arg1_alpha: number = 255): [number, number, number, number] {
  //Convert from parameters
  let alpha = arg1_alpha
  let colour = arg0_colour || '#d4af37'

  //Return statement
  return parseCssColourToRgbaBytes(colour, alpha, [212, 175, 55, alpha])
}

/**
 * Resolves unified subadmin stroke widths for ADM0–ADM3 from `ATLAS_CONFIG.subadmin_borders`, scaled proportionally by the active Stroke Width slider value.
 *
 * @param {number} [arg0_stroke_width]
 *
 * @returns {{ adm0: number; adm1: number; adm2: number; adm3: number }}
 */
function resolveUnifiedTierWidths (
  arg0_stroke_width?: number
): { adm0: number; adm1: number; adm2: number; adm3: number } {
  //Convert from parameters
  let stroke_width = arg0_stroke_width

  //Declare local instance variables
  let base_cfg = ATLAS_CONFIG?.subadmin_borders
  let base_stroke: number
  let effective_stroke: number
  let raw_base_stroke = Number(base_cfg?.display_options?.stroke_width)
  let scale: number
  let tier_cfg = base_cfg?.default_unified_tiers

  //Function body
  if (Number.isFinite(raw_base_stroke) && raw_base_stroke > 0) {
    base_stroke = raw_base_stroke
  } else {
    base_stroke = 1.0
  }

  if (stroke_width !== undefined && Number.isFinite(stroke_width)) {
    effective_stroke = stroke_width
  } else {
    effective_stroke = base_stroke
  }

  scale = effective_stroke > 0 ? effective_stroke/base_stroke : 0

  let getTierWidth = (arg0_key: 'adm0' | 'adm1' | 'adm2' | 'adm3', arg1_fallback: number): number => {
    let raw_w = Number(tier_cfg?.[arg0_key]?.stroke_width)
    let default_w = (Number.isFinite(raw_w) && raw_w >= 0) ? raw_w : arg1_fallback

    //Return statement
    return default_w*scale
  }

  //Return statement
  return {
    adm0: getTierWidth('adm0', 1.0),
    adm1: getTierWidth('adm1', 0.5),
    adm2: getTierWidth('adm2', 0.5),
    adm3: getTierWidth('adm3', 0.5),
  }
}

/**
 * Builds immutable static base Deck.gl layers for historical borders (zero hover/selection dependencies
 * so pointer movement never triggers base WebGL buffer re-uploads or tessellation).
 *
 * @param {HistoricalBordersLayerOptions} arg0_options
 *
 * @returns {any[] | null}
 */
export function createHistoricalBordersBaseLayers (
  arg0_options: HistoricalBordersLayerOptions
): any[] | null {
  return buildHistoricalBordersLayersInternal(arg0_options, { includeBase: true, includeFills: true, includeOverlays: false, includeStrokes: true })
}

/**
 * Builds static fill-only Deck.gl layers for historical borders (rendered beneath settlements when
 * border strokes are elevated into their own Layer Order tier).
 *
 * @param {HistoricalBordersLayerOptions} arg0_options
 *
 * @returns {any[] | null}
 */
export function createHistoricalBordersFillLayers (
  arg0_options: HistoricalBordersLayerOptions
): any[] | null {
  return buildHistoricalBordersLayersInternal(arg0_options, { includeBase: true, includeFills: true, includeOverlays: false, includeStrokes: false })
}

/**
 * Builds static stroke-only Deck.gl layers for historical borders (ADM0–ADM3 borders, independently
 * positionable above settlements via Layer Order).
 *
 * @param {HistoricalBordersLayerOptions} arg0_options
 *
 * @returns {any[] | null}
 */
export function createHistoricalBordersStrokeLayers (
  arg0_options: HistoricalBordersLayerOptions
): any[] | null {
  return buildHistoricalBordersLayersInternal(arg0_options, { includeBase: true, includeFills: false, includeOverlays: false, includeStrokes: true })
}

/**
 * Builds lightweight overlay Deck.gl layers for hovered/selected historical border outlines.
 *
 * @param {HistoricalBordersLayerOptions} arg0_options
 *
 * @returns {any[] | null}
 */
export function createHistoricalBordersOverlayLayers (
  arg0_options: HistoricalBordersLayerOptions
): any[] | null {
  return buildHistoricalBordersLayersInternal(arg0_options, { includeBase: false, includeFills: false, includeOverlays: true, includeStrokes: false })
}

/**
 * Builds Deck.gl layers for zero-copy DVSB SubadminBinarySlice or standard GeoJSON borders,
 * using stable layer IDs and singleton extensions so pan/zoom never tears down WebGL programs.
 *
 * @param {HistoricalBordersLayerOptions} arg0_options
 *
 * @returns {any[] | null}
 */
export function createHistoricalBordersDeckLayer (
  arg0_options: HistoricalBordersLayerOptions
): any[] | null {
  return buildHistoricalBordersLayersInternal(arg0_options, { includeBase: true, includeFills: true, includeOverlays: true, includeStrokes: true })
}

function buildHistoricalBordersLayersInternal (
  arg0_options: HistoricalBordersLayerOptions,
  arg1_flags: { includeBase: boolean; includeFills?: boolean; includeOverlays: boolean; includeStrokes?: boolean }
): any[] | null {
  //Convert from parameters
  let options = arg0_options || ({} as HistoricalBordersLayerOptions)
  let borders_data = options.historicalBordersData
  let config = options.config
  let hovered_id = options.hoveredHistoricalId
  let include_base = arg1_flags.includeBase
  let include_fills = arg1_flags.includeFills !== false
  let include_overlays = arg1_flags.includeOverlays
  let include_strokes = arg1_flags.includeStrokes !== false
  let on_hover = options.onHoverHistoricalFeature
  let on_select = options.onSelectHistoricalFeature
  let projection = options.projection
  let selected_id = options.selectedHistoricalId

  //Guard clauses
  if (!borders_data)
    return null
  let binary_slice = borders_data.binary
  let has_geojson = Boolean(borders_data.features && borders_data.features.length > 0)
  if (!binary_slice && !has_geojson)
    return null
  if (include_overlays && !include_base && !selected_id && (!hovered_id || options.isDrawing))
    return null

  //Declare local instance variables
  let data_tag = (borders_data as any).tag || (borders_data as any).date || (borders_data as any).year || ''
  let clean_tag = data_tag ? String(data_tag).replace(/[^a-zA-Z0-9_-]/g, '_') : 'slice'
  let fill_opacity = (config?.fillOpacity !== undefined) ? config.fillOpacity : 0.0
  let fill_alpha = Math.round(fill_opacity * 255)
  let is_cartesian = (projection === 'Equirectangular' || projection === 'EqualEarth')
  let is_equal_earth = (projection === 'EqualEarth')
  let is_drawing = Boolean(options.isDrawing)
  let stroke_color = config?.strokeColor || '#d4af37'
  let parsed_stroke = parseCssColour(stroke_color)
  let stroke_alpha_scale = parsed_stroke ? parsed_stroke.a : 1
  let stroke_width = (config?.strokeWidth !== undefined) ? config.strokeWidth : 1.25
  let base_rgba = parseHexToRgba(stroke_color, 200)
  let base_layer_id = `historical-borders-${projection}${config?.dataset ? `-${config.dataset}` : ''}`
  let layers_array: any[] = []
  let coord_sys = is_cartesian ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT

  //A. Zero-Copy Binary DVSB Subadmin Render Path (binary PathLayer + SafeSolidPolygonLayer, pickable: false)
  if (binary_slice) {
    let slice = binary_slice
    let bin_base_id = `${base_layer_id}-bin`

    if (include_base) {
      let norm_ds = normaliseBorderDatasetId(config?.dataset, 'defacto_borders')
      let standby_tag = (typeof data_tag === 'string' && data_tag.includes(':'))
        ? `${norm_ds}:${data_tag.split(':').slice(2).join(':') || 'z0:'}`
        : `${norm_ds}:z0:`
      let standby_pool = getStandbyGpuTimelinePool(standby_tag)

      let hasTierStrokePool = (arg0_pool: any, arg1_tier_idx: number): boolean => {
        if (!arg0_pool)
          return false
        if (arg1_tier_idx === 0)
          return Boolean(arg0_pool.stroke_ring_count > 0)
        return Boolean(arg0_pool.tier_stroke_pools?.[arg1_tier_idx]?.stroke_ring_count > 0)
      }

      let pushBinaryStrokeLayer = (
        arg0_id: string,
        arg1_tier_idx: number,
        arg2_width: number,
        arg3_line_alpha: number,
        arg4_dash: [number, number] | null
      ) => {
        let tier = slice.tiers[arg1_tier_idx]
        if (tier.ring_count === 0 || arg2_width <= 0)
          return
        let gpu_pool = (
          slice.gpu_timeline_pool &&
          slice.gpu_timeline_frame_idx !== undefined &&
          slice.gpu_timeline_frame_idx >= 0 &&
          hasTierStrokePool(slice.gpu_timeline_pool, arg1_tier_idx)
        )
          ? slice.gpu_timeline_pool
          : null
        let effective_line_alpha = Math.max(0, Math.min(255, Math.round(arg3_line_alpha*stroke_alpha_scale)))
        let has_dash = Boolean(arg4_dash && arg4_dash.length >= 2)
        let use_round_joins = arg2_width > 2.0

        if (gpu_pool) {
          layers_array.push(createGpuPoolStrokeLayer({
            base_rgba,
            coord_sys,
            dash: arg4_dash,
            frame_idx: slice.gpu_timeline_frame_idx!,
            id: arg0_id,
            is_equal_earth,
            line_alpha: effective_line_alpha,
            pool: gpu_pool,
            projection,
            stroke_color,
            tier_idx: arg1_tier_idx,
            visible: true,
            width: arg2_width,
          }))
          return
        }

        //Keep resident GPU timeline stroke layer mounted (hidden) when paused on a non-pool date so Play resumes with zero GPU re-upload
        if (hasTierStrokePool(standby_pool, arg1_tier_idx)) {
          layers_array.push(createGpuPoolStrokeLayer({
            base_rgba,
            coord_sys,
            dash: arg4_dash,
            frame_idx: 0,
            id: arg0_id,
            is_equal_earth,
            line_alpha: effective_line_alpha,
            pool: standby_pool!,
            projection,
            stroke_color,
            tier_idx: arg1_tier_idx,
            visible: false,
            width: arg2_width,
          }))
        }

        let stroke_data = getBinaryTierStrokeData(slice, arg1_tier_idx, projection)
        let resolved_stroke = resolveSubpixelStrokeStyle(arg2_width, effective_line_alpha)
        let resolved_round_joins = resolved_stroke.width > 2.0
        let exts = projection === 'Globe'
          ? (has_dash ? EXT_GLOBE_DASH : EXT_GLOBE)
          : (has_dash ? EXT_DASH : EXT_NONE)
        let path_props: any = {
          _pathType: 'open',
          autoHighlight: false,
          capRounded: resolved_round_joins,
          coordinateSystem: coord_sys,
          data: stroke_data,
          extensions: exts,
          getColor: [base_rgba[0], base_rgba[1], base_rgba[2], resolved_stroke.alpha],
          getWidth: resolved_stroke.width,
          id: arg0_id,
          jointRounded: resolved_round_joins,
          parameters: { depthTest: false },
          pickable: false,
          updateTriggers: {
            getColor: [stroke_color, resolved_stroke.alpha],
            getWidth: [resolved_stroke.width],
          },
          widthMinPixels: resolved_stroke.width,
          widthUnits: 'pixels',
        }
        if (has_dash) {
          path_props.dashJustified = true
          path_props.dashUnits = 'pixels'
          path_props.getDashArray = arg4_dash
        }
        layers_array.push(new PathLayer(path_props))
      }

      let pushBinaryFillLayer = (arg0_id: string, arg1_tier_idx: number) => {
        if (fill_opacity <= 0)
          return
        let tier = slice.tiers[arg1_tier_idx]
        if (tier.poly_count === 0)
          return
        let gpu_pool = (
          arg1_tier_idx === 0 &&
          slice.gpu_timeline_pool &&
          slice.gpu_timeline_frame_idx !== undefined &&
          slice.gpu_timeline_frame_idx >= 0 &&
          slice.gpu_timeline_pool.fill_poly_count > 0 &&
          slice.gpu_timeline_pool.fill_tri_indices.length > 0
        )
          ? slice.gpu_timeline_pool
          : null
        if (gpu_pool) {
          layers_array.push(createGpuPoolFillLayer({
            coord_sys,
            fill_opacity,
            frame_idx: slice.gpu_timeline_frame_idx!,
            id: arg0_id,
            is_equal_earth,
            pool: gpu_pool,
            projection,
            visible: fill_opacity > 0,
          }))
          return
        }
        if (arg1_tier_idx === 0 && standby_pool && standby_pool.fill_poly_count > 0 && standby_pool.fill_tri_indices.length > 0) {
          layers_array.push(createGpuPoolFillLayer({
            coord_sys,
            fill_opacity,
            frame_idx: 0,
            id: arg0_id,
            is_equal_earth,
            pool: standby_pool,
            projection,
            visible: false,
          }))
        }
        let fill_desc = getBinaryTierFillData(slice, arg1_tier_idx, projection)
        let fill_props: any = {
          _normalize: !fill_desc.is_pretriangulated,
          autoHighlight: false,
          coordinateSystem: coord_sys,
          data: fill_desc.data,
          extensions: projection === 'Globe' ? EXT_GLOBE : EXT_NONE,
          filled: true,
          id: arg0_id,
          opacity: fill_opacity,
          parameters: { depthTest: false },
          pickable: false,
          positionFormat: 'XY',
          visible: fill_opacity > 0,
        }
        if (!fill_desc.is_pretriangulated) {
          fill_props.getFillColor = (arg0_d: any) => {
            let rgba = slice.feature_fill_rgba[arg0_d.feature_idx]
            if (rgba !== 0)
              return [(rgba >>> 24) & 255, (rgba >>> 16) & 255, (rgba >>> 8) & 255, 255]
            return [base_rgba[0], base_rgba[1], base_rgba[2], 90]
          }
          fill_props.getPolygon = (arg0_d: any) => arg0_d.polygon
          fill_props.updateTriggers = {
            getFillColor: [stroke_color, clean_tag],
          }
        }
        layers_array.push(new SafeSolidPolygonLayer(fill_props))
      }

      if (config?.dataset === 'adm_unified_borders' || config?.dataset === 'subadmin_borders') {
        let tiers = {
          ...DEFAULT_UNIFIED_TIERS,
          ...(config.unifiedTiers || {}),
        }
        let show_adm0 = Boolean((tiers.adm0Visible ?? true) && slice.tiers[0].feat_count > 0)
        let sub_fill_enabled = !show_adm0 && fill_alpha > 0
        let tier_widths = resolveUnifiedTierWidths(config?.strokeWidth)

        if (show_adm0 && include_fills)
          pushBinaryFillLayer(`${bin_base_id}-adm0-fill`, 0)
        if ((tiers.adm3Visible ?? true) && slice.tiers[3].feat_count > 0) {
          if (sub_fill_enabled && include_fills)
            pushBinaryFillLayer(`${bin_base_id}-adm3-fill`, 3)
          if (include_strokes)
            pushBinaryStrokeLayer(`${bin_base_id}-adm3`, 3, tier_widths.adm3, 165, [2, 3])
        }
        if ((tiers.adm2Visible ?? true) && slice.tiers[2].feat_count > 0) {
          if (sub_fill_enabled && include_fills)
            pushBinaryFillLayer(`${bin_base_id}-adm2-fill`, 2)
          if (include_strokes)
            pushBinaryStrokeLayer(`${bin_base_id}-adm2`, 2, tier_widths.adm2, 185, [6, 4])
        }
        if ((tiers.adm1Visible ?? true) && slice.tiers[1].feat_count > 0) {
          if (sub_fill_enabled && include_fills)
            pushBinaryFillLayer(`${bin_base_id}-adm1-fill`, 1)
          if (include_strokes)
            pushBinaryStrokeLayer(`${bin_base_id}-adm1`, 1, tier_widths.adm1, 215, null)
        }
        if (show_adm0 && include_strokes && tier_widths.adm0 > 0)
          pushBinaryStrokeLayer(`${bin_base_id}-adm0-stroke`, 0, tier_widths.adm0, 255, null)
      } else {
        let ds_norm = String(config?.dataset || '').toLowerCase()
        let active_tier = ds_norm === 'adm1_borders'
          ? 1
          : (ds_norm === 'adm2_borders'
            ? 2
            : (ds_norm === 'adm3_borders'
              ? 3
              : (slice.tiers[0].feat_count > 0 ? 0 : 1)))
        let single_dash: [number, number] | null = (active_tier === 2)
          ? [6, 4]
          : (active_tier === 3 ? [2, 3] : null)
        if (include_fills && (active_tier === 0 || fill_alpha > 0))
          pushBinaryFillLayer(`${bin_base_id}-adm${active_tier}-fill`, active_tier)
        if (include_strokes) {
          let stroke_id = active_tier === 0
            ? `${bin_base_id}-adm0-stroke`
            : `${bin_base_id}-adm${active_tier}`
          pushBinaryStrokeLayer(stroke_id, active_tier, stroke_width, 200, single_dash)
        }
      }
    }

    //Zero-earcut O(1) Highlight / Selection overlays on binary slice
    if (include_overlays && (selected_id || (!is_drawing && hovered_id))) {
      let id_map = getBinaryIdMap(slice)
      let exts_highlight = projection === 'Globe' ? EXT_GLOBE : EXT_NONE

      if (selected_id) {
        let clean_sel = String(selected_id).replace(/^(naissance_|detailed_|defacto_|dejure_)/, '')
        let sel_idx = id_map.get(String(selected_id)) ?? id_map.get(clean_sel)
        if (sel_idx !== undefined) {
          let sel_path = getBinaryFeaturePathData(slice, sel_idx, projection)
          if (sel_path) {
            layers_array.push(
              new PathLayer({
                _pathType: 'open',
                capRounded: true,
                coordinateSystem: coord_sys,
                data: sel_path,
                extensions: exts_highlight,
                getColor: [220, 38, 38, 255],
                getWidth: Math.max(stroke_width * 2.0, 2.5),
                id: `historical-borders-bin-selected-${projection}`,
                jointRounded: true,
                parameters: { depthTest: false },
                pickable: false,
                widthMinPixels: 2,
                widthUnits: 'pixels',
              })
            )
          }
        }
      }

      if (!is_drawing && hovered_id && hovered_id !== selected_id) {
        let clean_hov = String(hovered_id).replace(/^(naissance_|detailed_|defacto_|dejure_)/, '')
        let hov_idx = id_map.get(String(hovered_id)) ?? id_map.get(clean_hov)
        if (hov_idx !== undefined) {
          let hov_path = getBinaryFeaturePathData(slice, hov_idx, projection)
          if (hov_path) {
            layers_array.push(
              new PathLayer({
                _pathType: 'open',
                capRounded: true,
                coordinateSystem: coord_sys,
                data: hov_path,
                extensions: exts_highlight,
                getColor: [255, 255, 255, 240],
                getWidth: Math.max(stroke_width * 1.5, 2.0),
                id: `historical-borders-bin-hover-${projection}`,
                jointRounded: true,
                parameters: { depthTest: false },
                pickable: false,
                widthMinPixels: 1.5,
                widthUnits: 'pixels',
              })
            )
          }
        }
      }
    }

    return layers_array
  }

  //B. Legacy GeoJSON Sovereign / Fallback Path
  if (!cached_layer_data_map.has(borders_data))
    cached_layer_data_map.set(borders_data, new Map())

  let layer_data: any[]
  let proj_map = cached_layer_data_map.get(borders_data)!
  if (proj_map.has(projection)) {
    layer_data = proj_map.get(projection)!
  } else {
    if (is_equal_earth) {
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
    let raw_line_alpha = tier_opts.lineAlpha !== undefined
      ? Math.max(0, Math.min(255, Math.round(tier_opts.lineAlpha*stroke_alpha_scale)))
      : base_rgba[3]
    let resolved_geo_stroke = resolveSubpixelStrokeStyle(arg2_width, raw_line_alpha)
    let tier_line_rgba: [number, number, number, number] = [
      base_rgba[0],
      base_rgba[1],
      base_rgba[2],
      resolved_geo_stroke.alpha,
    ]
    let tier_pickable = tier_opts.pickable !== undefined ? (tier_opts.pickable && !is_drawing) : !is_drawing
    let tier_stroked = tier_opts.strokeEnabled !== undefined ? (tier_opts.strokeEnabled && arg2_width > 0) : (arg2_width > 0)
    let has_dash = Boolean(arg3_dash && arg3_dash.length >= 2)
    let extensions = projection === 'Globe'
      ? (has_dash ? EXT_GLOBE_DASH : EXT_GLOBE)
      : (has_dash ? EXT_DASH : EXT_NONE)

    let layer_props: any = {
      id: arg0_id,
      data: arg1_data,
      coordinateSystem: coord_sys,
      pickable: tier_pickable,
      autoHighlight: tier_pickable,
      highlightColor: [255, 255, 255, 50],
      stroked: tier_stroked,
      filled: tier_fill,
      lineCapRounded: true,
      lineJointRounded: true,
      lineWidthUnits: 'pixels',
      lineWidthMinPixels: tier_stroked ? resolved_geo_stroke.width : 0,
      getLineWidth: resolved_geo_stroke.width,
      getLineColor: tier_line_rgba,
      getFillColor: (arg0_d: any) => {
        let polity_color = arg0_d.properties?.polygonFill || arg0_d.properties?.fillColor || arg0_d.properties?.fill_color || arg0_d.properties?.symbol?.polygonFill || arg0_d.properties?.symbol?.fillColor || arg0_d.properties?.color
        if (polity_color && fill_alpha > 0)
          return parseHexToRgba(polity_color, fill_alpha)
        return [0, 0, 0, 0]
      },
      updateTriggers: {
        getFillColor: [stroke_color, fill_opacity, clean_tag],
        getLineColor: [stroke_color, resolved_geo_stroke.alpha, clean_tag],
        getLineWidth: [resolved_geo_stroke.width],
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
      extensions,
      _subLayerProps: {
        'polygons-fill': {
          type: SafeSolidPolygonLayer as any,
        },
      },
      parameters: {
        depthTest: false,
      },
    }

    if (has_dash) {
      layer_props.dashJustified = true
      layer_props.dashUnits = 'pixels'
      layer_props.getDashArray = arg3_dash
    }

    return new GeoJsonLayer(layer_props)
  }

  if (include_base && (config?.dataset === 'adm_unified_borders' || config?.dataset === 'subadmin_borders')) {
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
    let tier_widths = resolveUnifiedTierWidths(config?.strokeWidth)

    if (show_adm0 && include_fills) {
      layers_array.push(buildTierLayer(`${base_layer_id}-adm0-fill`, adm0_data, 0, null, {
        fillEnabled: true,
        pickable: true,
        strokeEnabled: false,
      }))
    }
    if ((tiers.adm3Visible ?? true) && adm3_data.length > 0) {
      let adm3_fill = include_fills && sub_fill_enabled
      if (adm3_fill || include_strokes) {
        let adm3_id = (include_strokes && !include_fills) ? `${base_layer_id}-adm3-stroke` : `${base_layer_id}-adm3`
        layers_array.push(buildTierLayer(adm3_id, adm3_data, tier_widths.adm3, [2, 3], {
          fillEnabled: adm3_fill,
          lineAlpha: 165,
          pickable: include_fills,
          strokeEnabled: include_strokes,
        }))
      }
    }
    if ((tiers.adm2Visible ?? true) && adm2_data.length > 0) {
      let adm2_fill = include_fills && sub_fill_enabled
      if (adm2_fill || include_strokes) {
        let adm2_id = (include_strokes && !include_fills) ? `${base_layer_id}-adm2-stroke` : `${base_layer_id}-adm2`
        layers_array.push(buildTierLayer(adm2_id, adm2_data, tier_widths.adm2, [6, 4], {
          fillEnabled: adm2_fill,
          lineAlpha: 185,
          pickable: include_fills,
          strokeEnabled: include_strokes,
        }))
      }
    }
    if ((tiers.adm1Visible ?? true) && adm1_data.length > 0) {
      let adm1_fill = include_fills && sub_fill_enabled
      if (adm1_fill || include_strokes) {
        let adm1_id = (include_strokes && !include_fills) ? `${base_layer_id}-adm1-stroke` : `${base_layer_id}-adm1`
        layers_array.push(buildTierLayer(adm1_id, adm1_data, tier_widths.adm1, null, {
          fillEnabled: adm1_fill,
          lineAlpha: 215,
          pickable: include_fills,
          strokeEnabled: include_strokes,
        }))
      }
    }
    if (show_adm0 && include_strokes && tier_widths.adm0 > 0) {
      layers_array.push(buildTierLayer(`${base_layer_id}-adm0-stroke`, adm0_data, tier_widths.adm0, null, {
        fillEnabled: false,
        lineAlpha: 255,
        pickable: false,
        strokeEnabled: true,
      }))
    }
  } else if (include_base) {
    let single_dash: [number, number] | null = (config?.dataset === 'adm2_borders')
      ? [6, 4]
      : (config?.dataset === 'adm3_borders' ? [2, 3] : null)
    let single_id = (include_strokes && !include_fills) ? `${base_layer_id}-stroke` : base_layer_id
    if (include_fills || include_strokes) {
      layers_array.push(buildTierLayer(single_id, layer_data, stroke_width, single_dash, {
        fillEnabled: include_fills && fill_alpha > 0,
        pickable: include_fills,
        strokeEnabled: include_strokes,
      }))
    }
  }

  if (include_overlays && selected_id) {
    let clean_sel_id = String(selected_id).replace(/^naissance_/, '')
    let selected_feat = layer_data.find((arg0_d: any) => {
      let d_id = String(arg0_d.id || arg0_d.properties?.id || '').replace(/^naissance_/, '')
      let raw_id = String(arg0_d.raw_feature?.id || arg0_d.raw_feature?.properties?.id || '').replace(/^naissance_/, '')
      return (d_id && d_id === clean_sel_id) || (raw_id && raw_id === clean_sel_id)
    })

    if (selected_feat) {
      layers_array.push(
        new GeoJsonLayer({
          id: `historical-borders-selected-${projection}`,
          data: [selected_feat],
          coordinateSystem: coord_sys,
          pickable: false,
          stroked: true,
          filled: true,
          getLineWidth: Math.max(stroke_width * 2.0, 2.5),
          getLineColor: [220, 38, 38, 255],
          getFillColor: [220, 38, 38, Math.max(fill_alpha, 55)],
          lineCapRounded: true,
          lineJointRounded: true,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 2,
          extensions: projection === 'Globe' ? EXT_GLOBE : EXT_NONE,
          _subLayerProps: { 'polygons-fill': { type: SafeSolidPolygonLayer as any } },
          parameters: { depthTest: false },
        })
      )
    }
  }

  if (include_overlays && !is_drawing && hovered_id && hovered_id !== selected_id) {
    let clean_hov_id = String(hovered_id).replace(/^naissance_/, '')
    let hovered_feat = layer_data.find((arg0_d: any) => {
      let d_id = String(arg0_d.id || arg0_d.properties?.id || '').replace(/^naissance_/, '')
      let raw_id = String(arg0_d.raw_feature?.id || arg0_d.raw_feature?.properties?.id || '').replace(/^naissance_/, '')
      return (d_id && d_id === clean_hov_id) || (raw_id && raw_id === clean_hov_id)
    })

    if (hovered_feat) {
      layers_array.push(
        new GeoJsonLayer({
          id: `historical-borders-hovered-${projection}`,
          data: [hovered_feat],
          coordinateSystem: coord_sys,
          pickable: false,
          stroked: true,
          filled: false,
          getLineWidth: Math.max(stroke_width * 1.5, 2.0),
          getLineColor: [255, 255, 255, 240],
          lineCapRounded: true,
          lineJointRounded: true,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1.5,
          extensions: projection === 'Globe' ? EXT_GLOBE : EXT_NONE,
          _subLayerProps: { 'polygons-fill': { type: SafeSolidPolygonLayer as any } },
          parameters: { depthTest: false },
        })
      )
    }
  }

  return layers_array
}
