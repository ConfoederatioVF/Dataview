import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { COORDINATE_SYSTEM } from '@deck.gl/core'
import { GeoJsonLayer, ScatterplotLayer } from '@deck.gl/layers'
import { projectEqualEarth, transformGeometryToEqualEarth } from '@framework/geopng/equal_earth.ts'
import { sanitizePolygonGeometry } from '@framework/geopng/polygon_sanitizer.ts'
import { getPaletteLUT } from '@framework/geopng/palettes.ts'
import { ColorPalette, ProjectionType } from '@framework/geopng/types.ts'
import { subscribeQueueAdmitted } from '@framework/queue/queue_client.ts'
import { fetchRsnaJsonResilientAsync } from '@framework/rsna/rsna_fetch_utils.ts'
import { isGlobePointVisible } from '@framework/stadester/stadester_heuristics'
import { GlobeAntipodeCullExtension } from './layers/GlobeAntipodeCullExtension'
import { SafeSolidPolygonLayer } from './layers/SafeSolidPolygonLayer'

let EMPTY_RSNA_EXTENSIONS: any[] = []
let GLOBE_RSNA_CULL_EXTENSIONS: any[] = [new GlobeAntipodeCullExtension({ cullThreshold: -0.005 })]
let rsna_proj_geom_cache: WeakMap<object, Map<string, any[]>> = new WeakMap()

export type RsnaDatasetMode = 'all' | 'harmonised' | 'br_mitchell' | 'wid' | 'global_collaboratory'

export interface RsnaConfig {
  bucket: string
  granularity: 'active' | 'country' | 'subadmin' | 'city'
  indicator: string
  pinnedTerritoryIds: string[]
  selectedTerritoryId: string | null
  source: RsnaDatasetMode
  windowYears: number
}

export interface MapRsnaIndicatorOptions {
  granularity?: RsnaConfig['granularity']
  yearDomain?: [number, number] | null
}

export interface RsnaSliceData {
  bucket: string
  bucket_name?: string
  count: number
  default_granularity?: string
  fallback_count?: number
  indicator: string
  indicator_name?: string
  max: number
  min: number
  section_name?: string
  source_masks_used?: string[]
  sources?: string[]
  unit?: string
  values: Record<string, {
    fallback_method?: 'direct' | 'pop_share'
    fallback_region_code?: string
    fallback_region_name?: string
    interp_from?: number
    interp_to?: number
    is_carried_forward?: boolean
    is_fallback?: boolean
    is_interpolated?: boolean
    mask_id?: string
    raw_unit: string
    raw_value: number
    source: string
    value: number
    year_matched: number
  }>
  year?: number
}

export interface HoveredRsnaInfo {
  activeMode?: RsnaDatasetMode
  corpus?: string
  effectiveEnvelope?: [number, number] | null
  fallbackMethod?: 'direct' | 'pop_share'
  fallbackRegionCode?: string
  fallbackRegionName?: string
  id: string
  indicatorName: string
  interpFrom?: number
  interpTo?: number
  isCarriedForward?: boolean
  isFallback?: boolean
  isInterpolated?: boolean
  iso2?: string | null
  maskSourceLabel?: string
  name: string
  source?: string
  tableName?: string
  unit?: string
  value: number | null
  yearMatched?: number
}

export interface RsnaCatalogBrowserTarget {
  bucket?: string
  indicator?: string
  nonce: number
  tab?: 'catalog' | 'territories'
  territoryId?: string
}

export interface EvaluatedRsnaClientSeriesPoint {
  domainEnd: number
  domainStart: number
  interpFrom?: number
  interpTo?: number
  isCarriedForward: boolean
  isInterpolated: boolean
  value: number
  yearMatched: number
}

export interface UseRsnaLayerOptions {
  catalogRequested?: boolean
  config: RsnaConfig
  enabled: boolean
  isPlaying?: boolean
  timelineYear: number
}

export interface UseRsnaLayerResult {
  catalog: any | null
  geometries: any | null
  isLoading: boolean
  slice: RsnaSliceData | null
}

/**
 * Extracts raw source observation value from either a 4-element per-source tuple or 6-element harmonised tuple.
 *
 * @param {any[]} arg0_pt
 *
 * @returns {number}
 */
export function extractRsnaPointRawValue (arg0_pt: any[]): number {
  let pt = arg0_pt
  if (!Array.isArray(pt) || pt.length < 2)
    return NaN
  let is_harmonised = pt.length >= 5 && typeof pt[2] === 'string'
  return Number(is_harmonised ? (pt[3] ?? pt[1]) : (pt[2] ?? pt[1]))
}


/**
 * Evaluates a chronological series array at `arg1_year` using linear interpolation between bounding keyframes
 * and forward hold from the last keyframe, strictly returning `null` before the series' first observation.
 *
 * @param {any[]|undefined} arg0_pts
 * @param {number} arg1_year
 * @param {boolean} [arg2_show_raw=false]
 *
 * @returns {EvaluatedRsnaClientSeriesPoint | null}
 */
export function evaluateRsnaSeriesAtYear (
  arg0_pts: any[] | undefined,
  arg1_year: number,
  arg2_show_raw: boolean = false
): EvaluatedRsnaClientSeriesPoint | null {
  let arr = arg0_pts
  let target_year = arg1_year
  let show_raw = Boolean(arg2_show_raw)
  if (!arr || arr.length === 0 || !Number.isFinite(target_year))
    return null

  let pts: Array<{ raw_unit: string; value: number; year: number }> = []
  for (let i = 0; i < arr.length; i++) {
    let pt = arr[i]
    let y = Number(pt?.[0])
    let v = show_raw ? extractRsnaPointRawValue(pt) : Number(pt?.[1])
    if (!Number.isFinite(y) || !Number.isFinite(v))
      continue
    let is_harm = pt.length >= 5 && typeof pt[2] === 'string'
    let raw_unit = String(is_harm ? (pt[4] ?? '') : (pt[3] ?? ''))
    pts.push({ raw_unit: raw_unit, value: v, year: y })
  }
  if (pts.length === 0)
    return null

  let is_sorted = true
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].year < pts[i - 1].year) {
      is_sorted = false
      break
    }
  }
  if (!is_sorted)
    pts.sort((arg0_a, arg1_b) => arg0_a.year - arg1_b.year)

  let domain_start = pts[0].year
  let domain_end = pts[pts.length - 1].year
  if (target_year < domain_start)
    return null

  let prev = pts[0]
  let next: typeof prev | null = null
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].year === target_year) {
      return {
        domainEnd: domain_end,
        domainStart: domain_start,
        isCarriedForward: false,
        isInterpolated: false,
        value: pts[i].value,
        yearMatched: pts[i].year,
      }
    }
    if (pts[i].year < target_year) {
      prev = pts[i]
    } else {
      next = pts[i]
      break
    }
  }

  if (next) {
    let alpha = (target_year - prev.year) / (next.year - prev.year)
    let interp_val = prev.value + (next.value - prev.value)*alpha
    return {
      domainEnd: domain_end,
      domainStart: domain_start,
      interpFrom: prev.year,
      interpTo: next.year,
      isCarriedForward: false,
      isInterpolated: true,
      value: interp_val,
      yearMatched: target_year,
    }
  }

  //Return statement
  return {
    domainEnd: domain_end,
    domainStart: domain_start,
    isCarriedForward: true,
    isInterpolated: false,
    value: prev.value,
    yearMatched: prev.year,
  }
}


/**
 * Formats numbers using European decimal commas and compact SI suffixes.
 *
 * @param {number} arg0_val
 *
 * @returns {string}
 */
export function formatRsnaNumber (arg0_val: number): string {
  let v = arg0_val
  if (!Number.isFinite(v))
    return 'NA'
  let abs = Math.abs(v)
  if (abs >= 1e12) return `${(v / 1e12).toFixed(2).replace('.', ',')}T`
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2).replace('.', ',')}B`
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2).replace('.', ',')}M`
  if (abs >= 1e3) return `${(v / 1e3).toFixed(1).replace('.', ',')}k`
  return v.toFixed(2).replace('.', ',')
}


/**
 * Returns uniform compact action button classes for rSNA Explorer controls (View Tables / Show on map / Active).
 *
 * @param {boolean} [arg0_is_active=false]
 *
 * @returns {string}
 */
export function getRsnaActionButtonClass (arg0_is_active: boolean = false): string {
  //Convert from parameters
  let is_active = Boolean(arg0_is_active)

  //Declare local instance variables
  let base_cls = 'inline-flex items-center justify-center h-[20px] px-1.5 text-[10px] leading-none whitespace-nowrap border cursor-pointer transition-colors shrink-0'

  //Return statement
  return is_active
    ? `${base_cls} border-[rgb(200,40,40)] bg-[rgb(200,40,40)]/20 text-foreground font-bold`
    : `${base_cls} border-border/60 bg-card/40 text-muted-foreground hover:border-[rgb(200,40,40)] hover:text-foreground`
}


/**
 * Builds concise hover tooltip payload for a hovered rSNA feature using the current slice.
 *
 * @param {any | null} arg0_feature
 * @param {RsnaSliceData | null} arg1_slice
 * @param {RsnaConfig} arg2_config
 *
 * @returns {HoveredRsnaInfo | null}
 */
export function computeHoveredRsnaInfo (
  arg0_feature: any | null,
  arg1_slice: RsnaSliceData | null,
  arg2_config: RsnaConfig
): HoveredRsnaInfo | null {
  if (!arg0_feature)
    return null
  let fid = String(arg0_feature.id || arg0_feature.properties?.id || '')
  if (!fid)
    return null
  let rec = arg1_slice?.values?.[fid]
  return {
    activeMode: arg2_config.source,
    corpus: arg0_feature.properties?.corpus || undefined,
    effectiveEnvelope: Array.isArray(arg0_feature.properties?.effective_envelope) ? arg0_feature.properties.effective_envelope : null,
    fallbackMethod: rec?.fallback_method,
    fallbackRegionCode: rec?.fallback_region_code,
    fallbackRegionName: rec?.fallback_region_name,
    id: fid,
    indicatorName: arg1_slice?.indicator_name || arg2_config.indicator,
    interpFrom: rec?.interp_from,
    interpTo: rec?.interp_to,
    isCarriedForward: Boolean(rec?.is_carried_forward),
    isFallback: Boolean(rec?.is_fallback),
    isInterpolated: Boolean(rec?.is_interpolated),
    iso2: arg0_feature.properties?.iso2 || null,
    maskSourceLabel: arg0_feature.properties?.mask_source_label || undefined,
    name: arg0_feature.properties?.name || fid,
    source: rec?.source,
    tableName: arg1_slice?.bucket_name || arg2_config.bucket,
    unit: arg1_slice?.unit || rec?.raw_unit,
    value: rec && Number.isFinite(rec.value) ? rec.value : null,
    yearMatched: rec?.year_matched,
  }
}


/**
 * Projects a selected rSNA geographic anchor coordinate into viewport screen pixels for popup anchoring.
 *
 * @param {React.RefObject<any>} arg0_deck_ref
 * @param {Record<string, any>} arg1_proj_view_states
 * @param {ProjectionType} arg2_projection
 * @param {[number, number] | null} arg3_anchor_coord
 *
 * @returns {{ x: number; y: number } | null}
 */
export function calculateSelectedRsnaAnchor (
  arg0_deck_ref: React.RefObject<any>,
  arg1_proj_view_states: Record<string, any>,
  arg2_projection: ProjectionType,
  arg3_anchor_coord: [number, number] | null
): { x: number; y: number } | null {
  if (!arg3_anchor_coord || !arg0_deck_ref.current || !arg1_proj_view_states[arg2_projection])
    return null
  try {
    let vp = arg0_deck_ref.current.deck?.getViewports?.()[0]
    if (!vp)
      return null
    let [c_lon, c_lat] = arg3_anchor_coord
    let px = c_lon
    let py = c_lat
    if (arg2_projection === 'EqualEarth') {
      let proj = projectEqualEarth(c_lon, c_lat)
      px = proj[0]
      py = proj[1]
    } else if (arg2_projection === 'Globe') {
      if (!isGlobePointVisible(c_lon, c_lat, vp, -0.005))
        return null
    }
    let projected = vp.project(arg2_projection === 'EqualEarth' ? [px, py, 0] : [px, py])
    if (projected && projected.length >= 2 && Number.isFinite(projected[0]) && Number.isFinite(projected[1])) {
      if (projected[0] >= 0 && projected[0] <= vp.width && projected[1] >= 0 && projected[1] <= vp.height)
        return { x: projected[0], y: projected[1] }
    }
  } catch {
    //Ignore projection errors
  }

  //Return statement
  return null
}


/**
 * Resolves a concise dataset tag from an rSNA feature's corpus or mask_source_label.
 *
 * @param {any} arg0_feat
 *
 * @returns {string | undefined}
 */
function resolveRsnaShortSourceLabel (arg0_feat: any): string | undefined {
  let corpus = arg0_feat?.properties?.corpus
  if (corpus === 'brm')
    return 'BRM'
  if (corpus === 'gc')
    return 'GC'
  if (corpus === 'wid')
    return 'WID'
  let raw_lbl = arg0_feat?.properties?.mask_source_label
  if (typeof raw_lbl === 'string' && raw_lbl.trim())
    return raw_lbl.replace(/\s*Areal Mask$/i, '').trim()
  return undefined
}


/**
 * Encapsulates rSNA hover, territory selection, popup anchor tracking, and map indicator switching for MapViewer.
 *
 * @param {object} arg0_options
 *
 * @returns {object}
 */
export function useRsnaInteraction (arg0_options: {
  activeLayer: any
  deckRef: React.RefObject<any>
  isPlaying?: boolean
  isRsnaActive: boolean
  onChangeRsnaConfig?: React.Dispatch<React.SetStateAction<RsnaConfig>>
  onOpenRsnaPanel?: (arg0_id: string, arg1_coord?: [number, number] | null, arg2_screen?: { x: number; y: number } | null, arg3_label?: string, arg4_source_label?: string, arg5_focus?: { bucket?: string; indicator?: string }) => void
  projViewStates: Record<string, any>
  projection: ProjectionType
  rsnaConfig?: RsnaConfig
  setCursorPos: (arg0_pos: { x: number; y: number } | null) => void
  timelineYear: number
}) {
  //Convert from parameters
  let active_layer_obj = arg0_options.activeLayer
  let deck_ref = arg0_options.deckRef
  let is_rsna_active = arg0_options.isRsnaActive
  let on_change_rsna_config = arg0_options.onChangeRsnaConfig
  let on_open_rsna_panel = arg0_options.onOpenRsnaPanel
  let proj_view_states = arg0_options.projViewStates
  let projection = arg0_options.projection
  let set_cursor_pos = arg0_options.setCursorPos

  //Declare local instance variables
  let [catalog_browser_target, set_catalog_browser_target] = useState<RsnaCatalogBrowserTarget | null>(null)
  let [hovered_rsna_feature, set_hovered_rsna_feature] = useState<any | null>(null)
  let [is_catalog_browser_open, set_is_catalog_browser_open] = useState<boolean>(false)
  let [selected_rsna_anchor_coord, set_selected_rsna_anchor_coord] = useState<[number, number] | null>(null)
  let [selected_rsna_anchor_screen, set_selected_rsna_anchor_screen] = useState<{ x: number; y: number } | null>(null)

  let default_rsna_cfg = useMemo<RsnaConfig>(() => ({
    bucket: active_layer_obj?.bucket || 'J_NATIONAL_ACCOUNTS',
    granularity: 'active',
    indicator: active_layer_obj?.default_indicator || 'gdp_fy2000',
    pinnedTerritoryIds: [],
    selectedTerritoryId: null,
    source: (active_layer_obj?.default_source || 'harmonised') as RsnaConfig['source'],
    windowYears: 5,
  }), [active_layer_obj?.bucket, active_layer_obj?.default_indicator, active_layer_obj?.default_source])
  let effective_rsna_cfg = arg0_options.rsnaConfig || default_rsna_cfg
  let hovered_rsna_territory_id = hovered_rsna_feature
    ? (hovered_rsna_feature.id || hovered_rsna_feature.properties?.id || null)
    : null
  let rsna_result = useRsnaLayer({
    catalogRequested: is_catalog_browser_open,
    config: effective_rsna_cfg,
    enabled: is_rsna_active,
    isPlaying: Boolean(arg0_options.isPlaying),
    timelineYear: arg0_options.timelineYear || 1950,
  })

  let handle_hover_rsna_territory = useCallback((arg0_feat: any | null, arg1_info_or_pos?: any) => {
    set_hovered_rsna_feature(arg0_feat || null)
    if (arg1_info_or_pos && arg1_info_or_pos.x !== undefined && arg1_info_or_pos.y !== undefined)
      set_cursor_pos({ x: arg1_info_or_pos.x, y: arg1_info_or_pos.y })
  }, [set_cursor_pos])

  let handle_select_rsna_territory = useCallback((arg0_feat: any, arg1_coord_or_info?: any, arg2_screen?: { x: number; y: number } | null) => {
    let tid = arg0_feat?.id || arg0_feat?.properties?.id || null
    if (!tid || !on_change_rsna_config)
      return
    let coord: [number, number] | null = null
    let screen: { x: number; y: number } | null = arg2_screen || null

    if (Array.isArray(arg1_coord_or_info)) {
      coord = [arg1_coord_or_info[0], arg1_coord_or_info[1]]
    } else if (arg1_coord_or_info && typeof arg1_coord_or_info === 'object') {
      if (arg1_coord_or_info.coordinate)
        coord = [arg1_coord_or_info.coordinate[0], arg1_coord_or_info.coordinate[1]]
      if (arg1_coord_or_info.x !== undefined && arg1_coord_or_info.y !== undefined)
        screen = { x: arg1_coord_or_info.x, y: arg1_coord_or_info.y }
    }
    if (!coord && Array.isArray(arg0_feat?.properties?.centroid))
      coord = [arg0_feat.properties.centroid[0], arg0_feat.properties.centroid[1]]

    set_selected_rsna_anchor_coord(coord)
    set_selected_rsna_anchor_screen(screen)
    let feat_name = arg0_feat?.properties?.name || tid
    let src_lbl = resolveRsnaShortSourceLabel(arg0_feat)
    if (on_open_rsna_panel)
      on_open_rsna_panel(tid, coord, screen, feat_name, src_lbl)
    on_change_rsna_config((arg0_prev) => ({
      ...arg0_prev,
      selectedTerritoryId: tid,
    }))
  }, [on_change_rsna_config, on_open_rsna_panel])

  let handle_close_rsna_panel = useCallback(() => {
    if (on_change_rsna_config)
      on_change_rsna_config((arg0_prev) => ({ ...arg0_prev, selectedTerritoryId: null }))
  }, [on_change_rsna_config])

  let handle_change_rsna_source = useCallback((arg0_source: RsnaDatasetMode) => {
    if (on_change_rsna_config)
      on_change_rsna_config((arg0_prev) => ({ ...arg0_prev, source: arg0_source }))
  }, [on_change_rsna_config])

  let handle_map_rsna_indicator = useCallback((
    arg0_bucket: string,
    arg1_indicator: string,
    arg2_source?: RsnaConfig['source'],
    arg3_options?: MapRsnaIndicatorOptions
  ) => {
    if (on_change_rsna_config) {
      on_change_rsna_config((arg0_prev) => {
        let next_gran = arg0_prev.granularity
        let req_gran = arg3_options?.granularity
        if (req_gran === 'subadmin' || req_gran === 'city')
          next_gran = req_gran
        else if (req_gran === 'country' && (arg0_prev.granularity === 'subadmin' || arg0_prev.granularity === 'city'))
          next_gran = 'active'
        else if (req_gran === 'active')
          next_gran = 'active'

        return {
          ...arg0_prev,
          bucket: arg0_bucket,
          granularity: next_gran,
          indicator: arg1_indicator,
          source: arg2_source || arg0_prev.source,
        }
      })
    }
  }, [on_change_rsna_config])

  let handle_pin_rsna_territory = useCallback((arg0_id: string) => {
    if (on_change_rsna_config) {
      on_change_rsna_config((arg0_prev) => {
        let exists = arg0_prev.pinnedTerritoryIds.includes(arg0_id)
        let next_pins = exists
          ? arg0_prev.pinnedTerritoryIds.filter((arg0_p) => arg0_p !== arg0_id)
          : [...arg0_prev.pinnedTerritoryIds, arg0_id]
        return { ...arg0_prev, pinnedTerritoryIds: next_pins }
      })
    }
  }, [on_change_rsna_config])

  let handle_select_rsna_id = useCallback((arg0_id: string, arg1_screen?: { x: number; y: number } | null, arg2_label?: string, arg3_source_label?: string, arg4_focus?: { bucket?: string; indicator?: string }) => {
    if (on_open_rsna_panel)
      on_open_rsna_panel(arg0_id, null, arg1_screen || null, arg2_label, arg3_source_label, arg4_focus)
    if (on_change_rsna_config)
      on_change_rsna_config((arg0_prev) => ({ ...arg0_prev, selectedTerritoryId: arg0_id }))
  }, [on_change_rsna_config, on_open_rsna_panel])

  let clear_hovered_rsna = useCallback(() => {
    set_hovered_rsna_feature(null)
  }, [])

  let open_catalog_browser = useCallback((arg0_opts?: { bucket?: string; indicator?: string; tab?: 'catalog' | 'territories'; territoryId?: string }) => {
    if (arg0_opts) {
      set_catalog_browser_target({
        bucket: arg0_opts.bucket,
        indicator: arg0_opts.indicator,
        nonce: Date.now(),
        tab: arg0_opts.tab,
        territoryId: arg0_opts.territoryId,
      })
    }
    set_is_catalog_browser_open(true)
  }, [])

  let toggle_catalog_browser = useCallback(() => {
    set_is_catalog_browser_open((arg0_prev) => !arg0_prev)
  }, [])

  let hovered_rsna_info = is_rsna_active
    ? computeHoveredRsnaInfo(hovered_rsna_feature, rsna_result.slice, effective_rsna_cfg)
    : null
  let selected_rsna_anchor = calculateSelectedRsnaAnchor(deck_ref, proj_view_states, projection, selected_rsna_anchor_coord) || selected_rsna_anchor_screen

  //Return statement
  return useMemo(() => ({
    catalogBrowserTarget: catalog_browser_target,
    clearHoveredRsna: clear_hovered_rsna,
    effectiveRsnaConfig: effective_rsna_cfg,
    handleChangeRsnaSource: handle_change_rsna_source,
    handleCloseRsnaPanel: handle_close_rsna_panel,
    handleHoverRsnaTerritory: handle_hover_rsna_territory,
    handleMapRsnaIndicator: handle_map_rsna_indicator,
    handlePinRsnaTerritory: handle_pin_rsna_territory,
    handleSelectRsnaId: handle_select_rsna_id,
    handleSelectRsnaTerritory: handle_select_rsna_territory,
    hoveredRsnaInfo: hovered_rsna_info,
    hoveredRsnaTerritoryId: hovered_rsna_territory_id,
    isCatalogBrowserOpen: is_catalog_browser_open,
    openCatalogBrowser: open_catalog_browser,
    rsnaResult: rsna_result,
    selectedRsnaAnchor: selected_rsna_anchor,
    setCatalogBrowserOpen: set_is_catalog_browser_open,
    toggleCatalogBrowser: toggle_catalog_browser,
  }), [
    catalog_browser_target,
    clear_hovered_rsna,
    effective_rsna_cfg,
    handle_change_rsna_source,
    handle_close_rsna_panel,
    handle_hover_rsna_territory,
    handle_map_rsna_indicator,
    handle_pin_rsna_territory,
    handle_select_rsna_id,
    handle_select_rsna_territory,
    hovered_rsna_info,
    hovered_rsna_territory_id,
    is_catalog_browser_open,
    open_catalog_browser,
    rsna_result,
    selected_rsna_anchor,
    toggle_catalog_browser,
  ])
}


let MAX_RSNA_GEOM_CACHE = 32
let MAX_RSNA_SLICE_CACHE = 128
let rsna_geom_cache = new Map<string, any>()
let rsna_slice_cache = new Map<string, RsnaSliceData>()

/**
 * Inserts a value into a bounded LRU Map cache.
 *
 * @param {Map<string, T>} arg0_map
 * @param {string} arg1_key
 * @param {T} arg2_val
 * @param {number} arg3_limit
 *
 * @returns {void}
 */
function setBoundedRsnaCache<T> (arg0_map: Map<string, T>, arg1_key: string, arg2_val: T, arg3_limit: number): void {
  if (arg0_map.has(arg1_key))
    arg0_map.delete(arg1_key)
  for (; arg0_map.size >= arg3_limit;) {
    let oldest = arg0_map.keys().next().value
    if (oldest !== undefined)
      arg0_map.delete(oldest)
    else
      break
  }
  arg0_map.set(arg1_key, arg2_val)
}


/**
 * React hook managing rSNA_Eoscala catalog metadata, non-overlapping territory geometries, and year-sliced indicators.
 *
 * @param {UseRsnaLayerOptions} arg0_options
 *
 * @returns {UseRsnaLayerResult}
 */
export function useRsnaLayer (arg0_options: UseRsnaLayerOptions): UseRsnaLayerResult {
  let options = arg0_options
  let catalog_requested = Boolean(options.catalogRequested)
  let config = options.config
  let enabled = options.enabled
  let is_playing = Boolean(options.isPlaying)
  let timeline_year = options.timelineYear

  let [catalog, set_catalog] = useState<any | null>(null)
  let [geometries, set_geometries] = useState<any | null>(null)
  let [slice, set_slice] = useState<RsnaSliceData | null>(null)
  let [is_loading, set_is_loading] = useState<boolean>(false)
  let [recovery_tick, set_recovery_tick] = useState<number>(0)
  let last_geom_ref = useRef<any | null>(null)
  let last_slice_ref = useRef<RsnaSliceData | null>(null)

  useEffect(() => {
    if (!enabled || typeof window === 'undefined')
      return
    let trigger = () => set_recovery_tick((arg0_v) => arg0_v + 1)
    let unsub_queue = subscribeQueueAdmitted(trigger)
    window.addEventListener('online', trigger)
    return () => {
      unsub_queue()
      window.removeEventListener('online', trigger)
    }
  }, [enabled])

  useEffect(() => {
    if ((!enabled && !catalog_requested) || catalog?.ready)
      return
    let controller = new AbortController()
    let active = true
    void fetchRsnaJsonResilientAsync('/api/rsna/catalog', controller.signal, 2).then((arg0_data) => {
      if (active && arg0_data)
        set_catalog(arg0_data)
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [enabled, catalog_requested, catalog?.ready, recovery_tick])

  let rounded_year = Math.round(timeline_year || 1950)
  let geom_url = `/api/rsna/geometries?lod=1&granularity=${encodeURIComponent(config.granularity || 'active')}&year=${rounded_year}&section=${encodeURIComponent(config.bucket)}&indicator=${encodeURIComponent(config.indicator)}&source=${encodeURIComponent(config.source)}`
  let slice_url = `/api/rsna/slice?section=${encodeURIComponent(config.bucket)}&indicator=${encodeURIComponent(config.indicator)}&year=${rounded_year}&source=${encodeURIComponent(config.source)}`

  useEffect(() => {
    if (!enabled)
      return
    let cached_geom = rsna_geom_cache.get(geom_url)
    if (cached_geom) {
      last_geom_ref.current = cached_geom
      if (!is_playing)
        set_geometries(cached_geom)
      return
    }
    let controller = new AbortController()
    let active = true
    void fetchRsnaJsonResilientAsync(geom_url, controller.signal, is_playing ? 1 : 3).then((arg0_data) => {
      if (arg0_data)
        setBoundedRsnaCache(rsna_geom_cache, geom_url, arg0_data, MAX_RSNA_GEOM_CACHE)
      if (active && arg0_data) {
        last_geom_ref.current = arg0_data
        set_geometries(arg0_data)
      }
    })
    return () => {
      active = false
      if (!is_playing)
        controller.abort()
    }
  }, [enabled, geom_url, is_playing, recovery_tick])

  useEffect(() => {
    if (!enabled)
      return
    let cached_slice = rsna_slice_cache.get(slice_url)
    let active = true
    if (cached_slice) {
      last_slice_ref.current = cached_slice
      if (!is_playing) {
        set_slice(cached_slice)
        set_is_loading(false)
      }
    } else {
      let controller = new AbortController()
      set_is_loading(true)
      void fetchRsnaJsonResilientAsync(slice_url, controller.signal, is_playing ? 1 : 3).then((arg0_data) => {
        if (arg0_data)
          setBoundedRsnaCache(rsna_slice_cache, slice_url, arg0_data, MAX_RSNA_SLICE_CACHE)
        if (active) {
          if (arg0_data) {
            last_slice_ref.current = arg0_data
            set_slice(arg0_data)
          }
          set_is_loading(false)
        }
      })
      if (!is_playing) {
        return () => {
          active = false
          controller.abort()
        }
      }
    }

    //Lookahead prefetch next 4 years during playback so rSNA stays in sync
    if (is_playing) {
      for (let i = 1; i <= 4; i++) {
        let ny = Math.min(2026, rounded_year + i)
        let pf_url = `/api/rsna/slice?section=${encodeURIComponent(config.bucket)}&indicator=${encodeURIComponent(config.indicator)}&year=${ny}&source=${encodeURIComponent(config.source)}`
        if (!rsna_slice_cache.has(pf_url)) {
          fetch(pf_url)
            .then((arg0_r) => arg0_r.ok ? arg0_r.json() : null)
            .then((arg0_d) => { if (arg0_d) setBoundedRsnaCache(rsna_slice_cache, pf_url, arg0_d, MAX_RSNA_SLICE_CACHE) })
            .catch(() => {})
        }
      }
    }
    return () => { active = false }
  }, [enabled, config.bucket, config.indicator, config.source, is_playing, recovery_tick, rounded_year, slice_url])

  let sync_geom = enabled ? rsna_geom_cache.get(geom_url) : undefined
  let sync_slice = enabled ? rsna_slice_cache.get(slice_url) : undefined
  if (sync_geom)
    last_geom_ref.current = sync_geom
  if (sync_slice)
    last_slice_ref.current = sync_slice
  let resolved_geom = sync_geom || last_geom_ref.current || geometries
  let resolved_slice = sync_slice || last_slice_ref.current || slice

  //Return statement
  return useMemo(() => ({
    catalog: (enabled || catalog_requested) ? catalog : null,
    geometries: enabled ? resolved_geom : null,
    isLoading: enabled && !sync_slice && is_loading,
    slice: enabled ? resolved_slice : null,
  }), [catalog, catalog_requested, enabled, is_loading, resolved_geom, resolved_slice, sync_slice])
}

export interface BuildRsnaLayersParams {
  config: RsnaConfig
  geometries: any | null
  hoveredTerritoryId: string | null
  invertPalette?: boolean
  isDrawing?: boolean
  onHoverTerritory: (arg0_feat: any | null, arg1_info?: any) => void
  onSelectTerritory?: (arg0_feat: any, arg1_info?: any) => void
  opacity: number
  openTerritoryIds?: string[]
  palette: ColorPalette
  projection: ProjectionType
  slice: RsnaSliceData | null
}

/**
 * Builds Deck.gl choropleth / city scatterplot layers for rSNA vectorised areal masks.
 *
 * @param {BuildRsnaLayersParams} arg0_params
 *
 * @returns {any[]}
 */
export function buildRsnaDeckLayers (arg0_params: BuildRsnaLayersParams): any[] {
  let params = arg0_params
  let geoms = params.geometries
  if (!geoms || !Array.isArray(geoms.features) || geoms.features.length === 0)
    return []

  let is_cartesian = (params.projection === 'Equirectangular' || params.projection === 'EqualEarth')
  let lut = getPaletteLUT(params.palette || 'Viridis', Boolean(params.invertPalette))
  let slice = params.slice
  let values = slice?.values || {}
  let min_v = slice?.min ?? 0
  let max_v = slice?.max ?? 1
  let span = (max_v > min_v) ? (max_v - min_v) : 1
  let use_log = (min_v >= 0 && max_v > min_v * 100)
  let log_min = use_log ? Math.log10(Math.max(1e-6, min_v + 1)) : 0
  let log_span = use_log ? Math.max(1e-6, Math.log10(max_v + 1) - log_min) : 1
  let is_all_mode = params.config.source === 'all'
  let open_set = new Set<string>(params.openTerritoryIds || [])
  let alpha = is_all_mode
    ? Math.round(Math.max(0.2, params.opacity) * 165)
    : Math.round(Math.max(0.25, params.opacity) * 235)

  let lookupRgba = function (arg0_tid: string): [number, number, number, number] {
    let rec = values[arg0_tid]
    if (!rec || !Number.isFinite(rec.value))
      return is_all_mode
        ? [38, 44, 56, 95]
        : [34, 40, 52, Math.round(Math.max(0.25, params.opacity) * 225)]
    let t = use_log
      ? (Math.log10(Math.max(1e-6, rec.value + 1)) - log_min) / log_span
      : (rec.value - min_v) / span
    let idx = Math.max(0, Math.min(255, Math.round(t * 255)))
    return [lut[idx * 3], lut[idx * 3 + 1], lut[idx * 3 + 2], alpha]
  }

  let out: any[] = []
  let first_type = geoms.features[0]?.geometry?.type

  if (first_type === 'Point') {
    out.push(
      new ScatterplotLayer({
        id: `rsna-cities-${params.projection}-${params.config.bucket}-${params.config.indicator}`,
        data: geoms.features,
        coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
        extensions: (params.projection === 'Globe') ? GLOBE_RSNA_CULL_EXTENSIONS : EMPTY_RSNA_EXTENSIONS,
        getFillColor: (arg0_f: any) => lookupRgba(arg0_f.id || arg0_f.properties?.id),
        getPosition: (arg0_f: any) => {
          let c = arg0_f.geometry.coordinates
          if (params.projection === 'EqualEarth') {
            let p = transformGeometryToEqualEarth({ type: 'Point', coordinates: c })
            return p.coordinates
          }
          return c
        },
        getRadius: 4,
        pickable: !params.isDrawing,
        radiusMinPixels: 3,
        radiusMaxPixels: 10,
        radiusUnits: 'pixels',
        onClick: (arg0_info: any) => {
          if (!params.isDrawing && params.onSelectTerritory && arg0_info.object) {
            params.onSelectTerritory(arg0_info.object, arg0_info)
            return true
          }
          return false
        },
        onHover: (arg0_info: any) => params.onHoverTerritory(arg0_info.object || null, arg0_info),
      })
    )
    return out
  }

  let proj_map = rsna_proj_geom_cache.get(geoms)
  if (!proj_map) {
    proj_map = new Map<string, any[]>()
    rsna_proj_geom_cache.set(geoms, proj_map)
  }
  let feat_data = proj_map.get(params.projection)
  if (!feat_data) {
    let built: any[] = geoms.features.map((arg0_f: any) => {
      let clean_geom = sanitizePolygonGeometry(arg0_f.geometry)
      return {
        ...arg0_f,
        geometry: params.projection === 'EqualEarth' ? transformGeometryToEqualEarth(clean_geom) : clean_geom,
        raw_feature: arg0_f,
      }
    })
    proj_map.set(params.projection, built)
    feat_data = built
  }

  out.push(
    new GeoJsonLayer({
      id: `rsna-territories-${params.projection}-${params.config.granularity}-${params.config.bucket}-${params.config.indicator}-${params.config.source}-${geoms.features.length}`,
      data: feat_data,
      coordinateSystem: (is_cartesian) ? COORDINATE_SYSTEM.CARTESIAN : COORDINATE_SYSTEM.LNGLAT,
      extensions: (params.projection === 'Globe') ? GLOBE_RSNA_CULL_EXTENSIONS : EMPTY_RSNA_EXTENSIONS,
      filled: true,
      getFillColor: (arg0_f: any) => lookupRgba(arg0_f.id || arg0_f.properties?.id),
      getLineColor: (arg0_f: any) => {
        let fid = arg0_f.id || arg0_f.properties?.id
        if (fid === params.config.selectedTerritoryId || open_set.has(fid))
          return [200, 40, 40, 255]
        if (fid === params.hoveredTerritoryId)
          return [255, 255, 255, 255]
        if (is_all_mode) {
          let c = arg0_f.properties?.corpus
          if (c === 'brm') return [255, 225, 165, 130]
          if (c === 'wid') return [185, 220, 255, 115]
          if (c === 'gc') return [220, 185, 255, 145]
        }
        return [255, 255, 255, 70]
      },
      getLineWidth: (arg0_f: any) => {
        let fid = arg0_f.id || arg0_f.properties?.id
        if (fid === params.config.selectedTerritoryId)
          return 2.5
        if (open_set.has(fid))
          return 2.2
        if (fid === params.hoveredTerritoryId)
          return 2.0
        return 0.75
      },
      lineCapRounded: true,
      lineJointRounded: true,
      lineWidthMinPixels: 0.6,
      lineWidthUnits: 'pixels',
      onClick: (arg0_info: any) => {
        if (!params.isDrawing && params.onSelectTerritory && arg0_info.object) {
          params.onSelectTerritory(arg0_info.object.raw_feature || arg0_info.object, arg0_info)
          return true
        }
        return false
      },
      onHover: (arg0_info: any) => {
        if (!params.isDrawing)
          params.onHoverTerritory(arg0_info.object?.raw_feature || arg0_info.object || null, arg0_info)
      },
      parameters: { depthTest: false },
      pickable: !params.isDrawing,
      stroked: true,
      updateTriggers: {
        getFillColor: [slice, params.palette, params.invertPalette, params.opacity, params.config.source],
        getLineColor: [params.config.selectedTerritoryId, params.hoveredTerritoryId, params.openTerritoryIds, params.config.source],
        getLineWidth: [params.config.selectedTerritoryId, params.hoveredTerritoryId, params.openTerritoryIds],
      },
      _subLayerProps: {
        'polygons-fill': {
          type: SafeSolidPolygonLayer as any,
        },
      },
    })
  )

  return out
}
