import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import { onBordersUpdate } from '@framework/config/config_hot_reload'
import { binRasterByCountryMemoized, type CountryFeature, type CountryStats } from '@framework/geopng/polygon_binning.ts'
import { calculateFeatureArea } from '@framework/geopng/polygon_area.ts'
import type { BorderPropertyFields, DecodedRaster, CityPoint } from '@framework/geopng/types.ts'
import { DraggableInfoPopup } from '@ui/components/draggable_info_popup'
import { Icon } from '@ui/components/icon'
import { MarkdownRenderer } from '@ui/components/markdown_renderer'
import { SourcesSection } from '@ui/components/sources_section'
import { resolveCapitalCityClick } from './historical_border_capital_utils'
import {
  isUnrecordedKeyframe,
  mergeHydratedKeyframes,
  resolveKeyframeDescriptor,
} from './historical_border_keyframe_utils'
import { HistoricalBorderPropertyList } from './historical_border_property_list'
import { UfDate } from '@framework/utils/uf_date'
import {
  readLocalStorageItem,
  writeLocalStorageItem,
} from '@framework/utils/user_settings_storage.ts'
import { useLocalisation } from '@localisation'

export interface HistoricalBorderDetailsPanelProps {
  anchorPos?: { x: number; y: number } | null
  cascadeIndex?: number
  cities?: CityPoint[]
  countryStats?: CountryStats | null
  currentYear: number
  embedded?: boolean
  feature: HistoricalBorderFeature | null
  focusPulse?: number
  hideDescription?: boolean
  isCalculatingStats?: boolean
  onBack?: () => void
  onClearPolygon?: () => void
  onClose: () => void
  onEditPolygon?: (arg0_feature: CountryFeature) => void
  onFocus?: () => void
  onJumpToYear?: (arg0_year: number) => void
  onOpenAnalytics?: () => void
  onOpenRsnaPanel?: (arg0_id: string, arg1_screen?: { x: number; y: number } | null, arg2_label?: string, arg3_source_label?: string) => void
  onSelectCity?: (city: CityPoint) => void
  panelId?: string
  propertyFields?: BorderPropertyFields
  raster?: DecodedRaster | null
  sidebarWidth?: number
  zIndex?: number
}

let entity_details_cache = new Map<string, any>()
let global_is_description_collapsed = false
let global_is_info_collapsed = false
let global_is_keyframes_collapsed = false
let rsna_state_link_cache = new Map<string, any>()

/**
 * Returns whether polity descriptions are collapsed globally across all polities.
 *
 * @returns {boolean}
 */
export let isPolityDescriptionCollapsed = function (): boolean {
  let stored = readLocalStorageItem('dataview_polity_desc_collapsed')
  if (stored !== null)
    return stored === 'true'

  //Return statement
  return global_is_description_collapsed
}


/**
 * Returns whether polity information sections are collapsed globally across all polities.
 *
 * @returns {boolean}
 */
export let isPolityInfoCollapsed = function (): boolean {
  let stored = readLocalStorageItem('dataview_polity_info_collapsed')
  if (stored !== null)
    return stored === 'true'

  //Return statement
  return global_is_info_collapsed
}


/**
 * Returns whether polity keyframes sections are collapsed globally across all polities.
 *
 * @returns {boolean}
 */
export let isPolityKeyframesCollapsed = function (): boolean {
  let stored = readLocalStorageItem('dataview_polity_keyframes_collapsed')
  if (stored !== null)
    return stored === 'true'

  //Return statement
  return global_is_keyframes_collapsed
}


/**
 * Resets in-memory global collapse flags for polity details panel sections.
 *
 * @returns {void}
 */
export let resetPolitySectionCollapsedDefaults = function (): void {
  global_is_description_collapsed = false
  global_is_info_collapsed = false
  global_is_keyframes_collapsed = false
}


/**
 * Synchronises in-memory global collapse flags for polity details panel sections from `localStorage`.
 *
 * @returns {void}
 */
export let syncPolitySectionCollapsedFromStorage = function (): void {
  global_is_description_collapsed = readLocalStorageItem('dataview_polity_desc_collapsed') === 'true'
  global_is_info_collapsed = readLocalStorageItem('dataview_polity_info_collapsed') === 'true'
  global_is_keyframes_collapsed = readLocalStorageItem('dataview_polity_keyframes_collapsed') === 'true'
}


/**
 * Sets whether polity descriptions are collapsed globally across all polities.
 *
 * @param {boolean} arg0_collapsed
 *
 * @returns {void}
 */
export let setPolityDescriptionCollapsed = function (arg0_collapsed: boolean): void {
  //Convert from parameters
  let collapsed = arg0_collapsed

  //Function body
  global_is_description_collapsed = collapsed
  writeLocalStorageItem('dataview_polity_desc_collapsed', String(collapsed))
}


/**
 * Sets whether polity information sections are collapsed globally across all polities.
 *
 * @param {boolean} arg0_collapsed
 *
 * @returns {void}
 */
export let setPolityInfoCollapsed = function (arg0_collapsed: boolean): void {
  //Convert from parameters
  let collapsed = arg0_collapsed

  //Function body
  global_is_info_collapsed = collapsed
  writeLocalStorageItem('dataview_polity_info_collapsed', String(collapsed))
}


/**
 * Sets whether polity keyframes sections are collapsed globally across all polities.
 *
 * @param {boolean} arg0_collapsed
 *
 * @returns {void}
 */
export let setPolityKeyframesCollapsed = function (arg0_collapsed: boolean): void {
  //Convert from parameters
  let collapsed = arg0_collapsed

  //Function body
  global_is_keyframes_collapsed = collapsed
  writeLocalStorageItem('dataview_polity_keyframes_collapsed', String(collapsed))
}


/**
 * Historical country details panel displaying temporally sliced attributes,
 * SVEA keyframe timelines, and regional raster statistics.
 * Anchored to the map click location with sidebar collision avoidance.
 *
 * @param {HistoricalBorderDetailsPanelProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let HistoricalBorderDetailsPanel: React.FC<HistoricalBorderDetailsPanelProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let anchor_pos = props.anchorPos
  let cascade_index = props.cascadeIndex ?? 0
  let cities = props.cities
  let country_stats = props.countryStats
  let current_year = props.currentYear
  let embedded = Boolean(props.embedded)
  let feature = props.feature
  let focus_pulse = props.focusPulse ?? 0
  let hide_description = Boolean(props.hideDescription)
  let is_calculating_stats = props.isCalculatingStats
  let on_back = props.onBack
  let on_clear_polygon = props.onClearPolygon
  let on_close = props.onClose
  let on_edit_polygon = props.onEditPolygon
  let on_focus = props.onFocus
  let on_jump_to_year = props.onJumpToYear
  let on_open_analytics = props.onOpenAnalytics
  let on_open_rsna_panel = props.onOpenRsnaPanel
  let on_select_city = props.onSelectCity
  let panel_id = props.panelId || 'dataview-historical-border-panel'
  let property_fields = props.propertyFields
  let raster = props.raster
  let sidebar_width = props.sidebarWidth
  let z_index = props.zIndex

  //Hooks
  let active_keyframe_ref = useRef<HTMLDivElement | null>(null)
  let [borders_refresh_nonce, set_borders_refresh_nonce] = useState<number>(0)
  let [fetched_description, set_fetched_description] = useState<string | null>(null)
  let [hydrated_entity_details, set_hydrated_entity_details] = useState<any | null>(null)
  let [is_desc_collapsed, set_is_desc_collapsed] = useState<boolean>(isPolityDescriptionCollapsed)
  let [is_info_collapsed, set_is_info_collapsed] = useState<boolean>(isPolityInfoCollapsed)
  let [is_keyframes_collapsed, set_is_keyframes_collapsed] = useState<boolean>(isPolityKeyframesCollapsed)
  let [linked_rsna_primary, set_linked_rsna_primary] = useState<any | null>(null)
  let keyframes_container_ref = useRef<HTMLDivElement | null>(null)
  let localisation = useLocalisation()

  //Determine effective keyframes and active keyframe index for current timeline timestamp
  let current_date = useMemo(() => UfDate.fromFractionalYear(current_year), [current_year])
  let current_ts = useMemo(() => UfDate.getTimestamp(current_date), [current_date])
  let current_feature_id = useMemo(() => {
    if (!feature)
      return null
    let fallback_state_id = (feature.properties?.state_id !== undefined && feature.properties?.state_id !== null)
      ? String(feature.properties.state_id)
      : ''
    return String(feature.id || feature.properties?.id || fallback_state_id || feature.properties?.name || '')
  }, [feature])
  let has_inline_kfs = Boolean(feature?.properties?.keyframes && feature.properties.keyframes.length > 0)
  let is_subadmin_feature = Boolean(
    feature?.properties?.is_subadmin ||
    (feature?.properties?.adm_level !== undefined && Number(feature.properties.adm_level) >= 1) ||
    /^adm[123]_/.test(String(feature?.id || ''))
  )
  let raw_state_id = (feature?.properties?.state_id !== undefined && feature?.properties?.state_id !== null)
    ? Number(feature.properties.state_id)
    : undefined
  let rounded_rsna_year = Math.round(current_year || 1950)

  //Resolve linked rSNA territory mask for de facto state polities
  useEffect(() => {
    if (
      raw_state_id === undefined ||
      !Number.isFinite(raw_state_id) ||
      is_subadmin_feature ||
      Boolean(feature?.properties?.dejure) ||
      Boolean(feature?.properties?.is_drawn)
    ) {
      set_linked_rsna_primary(null)
      return
    }

    let cache_key = `${raw_state_id}|${rounded_rsna_year}`
    if (rsna_state_link_cache.has(cache_key)) {
      set_linked_rsna_primary(rsna_state_link_cache.get(cache_key) || null)
      return
    }

    let controller = new AbortController()
    let is_cancelled = false
    fetch(`/api/rsna/by-state?state_id=${encodeURIComponent(String(raw_state_id))}&year=${rounded_rsna_year}`, {
      signal: controller.signal,
    })
      .then((arg0_res) => (arg0_res.ok ? arg0_res.json() : null))
      .then((arg0_data) => {
        if (is_cancelled)
          return
        if (!arg0_data) {
          set_linked_rsna_primary(null)
          return
        }
        let primary = arg0_data.primary_mask || null
        if (rsna_state_link_cache.size >= 300) {
          let oldest = rsna_state_link_cache.keys().next().value
          if (oldest !== undefined)
            rsna_state_link_cache.delete(oldest)
        }
        rsna_state_link_cache.set(cache_key, primary)
        set_linked_rsna_primary(primary)
      })
      .catch(() => {
        if (!is_cancelled)
          set_linked_rsna_primary(null)
      })

    return () => {
      is_cancelled = true
      controller.abort()
    }
  }, [raw_state_id, rounded_rsna_year, is_subadmin_feature, feature?.properties?.dejure, feature?.properties?.is_drawn])
  let keyframes_list = useMemo(() => {
    if (feature?.properties?.keyframes && feature.properties.keyframes.length > 0)
      return feature.properties.keyframes
    if (hydrated_entity_details?.keyframes && hydrated_entity_details.keyframes.length > 0)
      return mergeHydratedKeyframes(hydrated_entity_details.keyframes, hydrated_entity_details.keyframes_summary)
    if (hydrated_entity_details?.keyframes_summary && hydrated_entity_details.keyframes_summary.length > 0)
      return hydrated_entity_details.keyframes_summary
    return []
  }, [feature, hydrated_entity_details])

  let active_kf_index = useMemo(() => {
    let active_idx = -1
    for (let i = 0; i < keyframes_list.length; i++) {
      let kf = keyframes_list[i]
      let kf_ts = kf.timestamp !== undefined
        ? kf.timestamp
        : UfDate.getTimestamp({
          day: kf.day || 1,
          month: kf.month || 1,
          year: kf.year,
        })
      if (kf_ts <= current_ts) {
        active_idx = i
      } else {
        break
      }
    }
    if (active_idx === -1 && keyframes_list.length > 0)
      active_idx = 0
    return active_idx
  }, [keyframes_list, current_ts])

  //Invalidate cached entity details whenever Atlas border or source archives update
  useEffect(() => {
    let unsubscribe = onBordersUpdate(() => {
      entity_details_cache.clear()
      set_hydrated_entity_details(null)
      set_borders_refresh_nonce((arg0_prev) => arg0_prev + 1)
    })
    return () => {
      unsubscribe()
    }
  }, [])

  //Lazily fetch full entity details (description + subadmin keyframes + resolved_sources) when clicked
  useEffect(() => {
    let current_id = current_feature_id
    let has_desc = Boolean(
      feature?.properties?.description ||
      feature?.properties?.metadata?.description ||
      (feature as any)?.description ||
      (feature as any)?.metadata?.description
    )
    let needs_entity_hydration = !has_inline_kfs
    let needs_desc = !has_desc && !hide_description
    if (
      !current_id ||
      Boolean(feature?.properties?.is_drawn) ||
      Boolean(feature?.properties?.is_custom) ||
      (!needs_entity_hydration && !needs_desc)
    )
      return

    let clean_id = current_id.replace(/^(naissance_|detailed_|adm0_defacto_|defacto_)/, '')
    if (entity_details_cache.has(clean_id)) {
      let cached = entity_details_cache.get(clean_id)
      set_hydrated_entity_details(cached)
      let c_desc = cached?.description || cached?.metadata?.description || cached?.descriptions
      if (c_desc)
        set_fetched_description(typeof c_desc === 'string' ? c_desc : Array.isArray(c_desc) ? c_desc.join('\n') : JSON.stringify(c_desc))
      return () => {
        set_hydrated_entity_details(null)
        set_fetched_description(null)
      }
    }

    let controller = new AbortController()
    let is_cancelled = false
    fetch(`/api/atlas/entity?id=${encodeURIComponent(clean_id)}`, { cache: 'no-cache', signal: controller.signal })
      .then((arg0_res) => (arg0_res.ok ? arg0_res.json() : null))
      .then((arg0_data) => {
        if (is_cancelled || !arg0_data)
          return
        if (entity_details_cache.size >= 200) {
          let oldest = entity_details_cache.keys().next().value
          if (oldest !== undefined)
            entity_details_cache.delete(oldest)
        }
        entity_details_cache.set(clean_id, arg0_data)
        set_hydrated_entity_details(arg0_data)
        let desc = arg0_data?.description || arg0_data?.metadata?.description || arg0_data?.descriptions
        if (desc)
          set_fetched_description(typeof desc === 'string' ? desc : Array.isArray(desc) ? desc.join('\n') : JSON.stringify(desc))
      })
      .catch(() => {})

    return () => {
      is_cancelled = true
      controller.abort()
      set_hydrated_entity_details(null)
      set_fetched_description(null)
    }
  }, [borders_refresh_nonce, current_feature_id, has_inline_kfs, hide_description, is_subadmin_feature, feature?.properties?.is_custom, feature?.properties?.is_drawn, feature?.properties?.description, feature?.properties?.metadata?.description, (feature as any)?.description, (feature as any)?.metadata?.description])

  //Scroll keyframes list to current keyframe
  useEffect(() => {
    let scrollToActive = () => {
      let active_el = active_keyframe_ref.current
      let container = keyframes_container_ref.current
      if (container && active_el) {
        let relative_y = (active_el.offsetParent === container)
          ? active_el.offsetTop
          : (active_el.getBoundingClientRect().top - container.getBoundingClientRect().top) + container.scrollTop
        let target_scroll = Math.max(0, Math.round(relative_y - (container.clientHeight - active_el.clientHeight) / 2))
        container.scrollTop = target_scroll
      }
    }

    let raf_id = requestAnimationFrame(scrollToActive)
    let timer1 = setTimeout(scrollToActive, 40)
    let timer2 = setTimeout(scrollToActive, 200)

    return () => {
      cancelAnimationFrame(raf_id)
      clearTimeout(timer1)
      clearTimeout(timer2)
    }
  }, [current_feature_id, active_kf_index])

  //Determine effective raster statistics for this specific feature panel (isolated across concurrent popups)
  let effective_stats = useMemo(() => {
    let feat_name = feature?.properties?.name || ''
    if (country_stats && feat_name && country_stats.name === feat_name)
      return country_stats
    if (raster && feature?.geometry) {
      try {
        return binRasterByCountryMemoized(raster, feature as unknown as CountryFeature)
      } catch {
        return null
      }
    }
    return country_stats || null
  }, [country_stats, raster, feature])

  //Calculate geodesic area clientside from geometry
  let calculated_geom_area = useMemo(() => {
    if (!feature?.geometry)
      return null
    if (feature.properties?.calculated_area && typeof feature.properties.calculated_area === 'number')
      return feature.properties.calculated_area

    let area_km2 = calculateFeatureArea(feature)
    if (area_km2 > 0) {
      let rounded = Math.round(area_km2)
      if (!feature.properties)
        feature.properties = {} as any
      feature.properties.calculated_area = rounded
      feature.properties.area = rounded
      return rounded
    }
    return null
  }, [feature])

  //Guard clauses
  if (!feature)
    return null

  //Declare local instance variables
  let alt_names_str: string | undefined
  let area_val_str: string
  let cap_name: string | undefined
  let cap_names: string[] = []
  let country_name: string
  let display_year: string
  let end_year: number | undefined
  let format = localisation.format
  let handle_single_capital_click: (arg0_cap_name: string, arg0_e: React.MouseEvent) => void
  let handle_toggle_description: () => void
  let handle_toggle_info: () => void
  let handle_toggle_keyframes: () => void
  let is_acapital = false
  let is_drawn_feature = Boolean(feature?.properties?.is_drawn)
  let adm_level_num = feature?.properties?.adm_level !== undefined ? Number(feature.properties.adm_level) : NaN
  let is_subadmin = Boolean(
    feature?.properties?.is_subadmin ||
    (Number.isFinite(adm_level_num) && adm_level_num >= 1) ||
    /^adm[123]_/.test(String(feature?.id || ''))
  )
  let active_kf_props = active_kf_index >= 0 ? keyframes_list[active_kf_index]?.properties : undefined
  let resolved_sources: string[] = (Array.isArray(active_kf_props?.resolved_sources) && active_kf_props.resolved_sources.length > 0)
    ? active_kf_props.resolved_sources
    : ((Array.isArray(feature?.properties?.resolved_sources) && feature.properties.resolved_sources.length > 0)
      ? feature.properties.resolved_sources
      : (Array.isArray(hydrated_entity_details?.resolved_sources) ? hydrated_entity_details.resolved_sources : []))
  let resolved_source_ids = String(active_kf_props?.source ?? feature?.properties?.source ?? '')
  let effective_parent_state_name = feature.properties?.parent_state_name || hydrated_entity_details?.parent_state_name
  let polity_description: string | undefined
  let raster_detail_str: string | undefined
  let raster_metric_str: string
  let raster_metric_tooltip: string
  let raw_description: any
  let resolved_property_values = feature.properties
  let rsna_row_slot: React.ReactNode = null
  let source_label: string
  let start_year: number | undefined
  let state_id: number | undefined
  let t = localisation.t
  let target_x: number
  let target_y: number
  let validity_str: string
  let vertices_count: number

  //Function body
  if (active_kf_props || (effective_parent_state_name && !feature.properties?.parent_state_name)) {
    resolved_property_values = {
      ...(active_kf_props || {}),
      ...feature.properties,
      ...(effective_parent_state_name && !feature.properties?.parent_state_name
        ? { parent_state_name: effective_parent_state_name }
        : {}),
    }
  }
  cap_name = feature.properties?.capname
  country_name = feature.properties?.name || t.mapPanels.historicalBorders.historicalEntity
  display_year = (current_year !== Math.floor(current_year))
    ? UfDate.formatDate(current_date)
    : UfDate.formatYear(current_year)
  end_year = feature.properties?.endYear
  is_acapital = Boolean(feature.properties?.is_acapital)
  start_year = feature.properties?.startYear
  state_id = (feature.properties?.state_id !== undefined && feature.properties?.state_id !== null)
    ? Number(feature.properties.state_id)
    : undefined
  vertices_count = is_drawn_feature
    ? (feature?.geometry?.type === 'Polygon' ? Math.max(0, (feature.geometry.coordinates?.[0]?.length || 1) - 1) : 0)
    : 0

  if (cap_name) {
    cap_names = cap_name.split(/[,/]/).map((arg0_s) => arg0_s.trim()).filter(Boolean)
  } else if (!is_acapital && cities && cities.length > 0) {
    let c_norm = (country_name || '').toLowerCase().trim()
    let matching_cities = cities.filter((arg0_c) => {
      if (!arg0_c.isCapital)
        return false
      if (state_id !== undefined && (arg0_c.capitalStateId === state_id || arg0_c.capitalStateId === Number(state_id)))
        return true
      if (state_id === undefined && c_norm) {
        let cap_of = (arg0_c.capitalOf || arg0_c.capital_state_name || '').toLowerCase().trim()
        if (cap_of && cap_of === c_norm)
          return true
      }
      return false
    })
    if (matching_cities.length > 0) {
      cap_names = Array.from(new Set(matching_cities.map((arg0_c) => arg0_c.name).filter(Boolean)))
    }
  }

  handle_single_capital_click = (arg0_cap_name: string, arg0_e: React.MouseEvent) => {
    arg0_e.stopPropagation()
    if (feature) {
      resolveCapitalCityClick({
        capName: arg0_cap_name,
        cities,
        countryName: country_name,
        currentYear: current_year,
        feature,
        onSelectCity: on_select_city,
        stateId: state_id,
      })
    }
  }

  handle_toggle_description = () => {
    let next_state = !is_desc_collapsed
    setPolityDescriptionCollapsed(next_state)
    set_is_desc_collapsed(next_state)
  }

  handle_toggle_info = () => {
    let next_state = !is_info_collapsed
    setPolityInfoCollapsed(next_state)
    set_is_info_collapsed(next_state)
  }

  handle_toggle_keyframes = () => {
    let next_state = !is_keyframes_collapsed
    setPolityKeyframesCollapsed(next_state)
    set_is_keyframes_collapsed(next_state)
  }

  raw_description = feature.properties?.description ||
    feature.properties?.metadata?.description ||
    (feature as any)?.description ||
    (feature as any)?.metadata?.description ||
    feature.properties?.descriptions ||
    (feature as any)?.descriptions ||
    (keyframes_list[active_kf_index] && ((keyframes_list[active_kf_index] as any).description || (keyframes_list[active_kf_index] as any).properties?.description)) ||
    hydrated_entity_details?.description ||
    hydrated_entity_details?.metadata?.description ||
    hydrated_entity_details?.descriptions ||
    fetched_description

  if (Array.isArray(raw_description)) {
    polity_description = raw_description.join('\n').trim()
  } else if (typeof raw_description === 'string') {
    polity_description = raw_description.trim()
  } else if (raw_description && typeof raw_description === 'object') {
    polity_description = JSON.stringify(raw_description)
  }

  let is_iso3_mask = Boolean((feature.properties as any)?.is_iso3_mask)

  if (is_iso3_mask) {
    source_label = t.mapPanels.disambiguation?.mask || 'Mask'
  } else if (feature.id?.toString().startsWith('defacto')) {
    source_label = 'atlas_defacto.naissance'
  } else {
    source_label = 'atlas_dejure.naissance'
  }

  if (is_iso3_mask) {
    validity_str = String(feature.properties?.iso_a3 || feature.properties?.adm0_a3 || 'ISO3')
  } else if (start_year !== undefined && end_year !== undefined) {
    validity_str = `${UfDate.formatYear(start_year)} – ${UfDate.formatYear(end_year)}`
  } else if (feature.properties?.date) {
    validity_str = feature.properties.date
  } else {
    validity_str = format(t.mapPanels.historicalBorders.activeAt, display_year)
  }

  //Assemble recorded names if distinct
  if (feature.properties?.name_long && feature.properties.name_long !== country_name) {
    alt_names_str = feature.properties.name_long
  } else if (feature.properties?.adm0_a3 && feature.properties.adm0_a3 !== country_name) {
    alt_names_str = feature.properties.adm0_a3
  }

  //Format area value
  if (calculated_geom_area !== null && calculated_geom_area > 0) {
    area_val_str = `${calculated_geom_area.toLocaleString('de-DE')}`
  } else if (feature.properties?.area && typeof feature.properties.area === 'number') {
    area_val_str = `${Math.round(feature.properties.area).toLocaleString('de-DE')}`
  } else if (effective_stats?.validCount) {
    area_val_str = `${effective_stats.validCount.toLocaleString('de-DE')} ${t.mapPanels.historicalBorders.cells}`
  } else {
    area_val_str = t.mapPanels.historicalBorders.estimated
  }

  //Format raster statistic value
  if (effective_stats) {
    let abs_val: number
    let sum_val = (effective_stats.total !== undefined && Number.isFinite(effective_stats.total))
      ? effective_stats.total
      : effective_stats.mean * effective_stats.validCount

    abs_val = Math.abs(sum_val)
    raster_detail_str = `${effective_stats.validCount.toLocaleString('de-DE')} ${t.mapPanels.historicalBorders.cells}`
    raster_metric_tooltip = `${t.mapPanels.historicalBorders.sum} ${sum_val.toLocaleString('de-DE', { maximumFractionDigits: 2 })}\n${t.mapPanels.historicalBorders.mean} ${effective_stats.mean.toLocaleString('de-DE', { maximumFractionDigits: 2 })}\n${t.mapPanels.historicalBorders.validCells} ${effective_stats.validCount.toLocaleString('de-DE')}`

    if (abs_val >= 1e12) {
      raster_metric_str = `${(sum_val / 1e12).toLocaleString('de-DE', { maximumFractionDigits: 2 })} T`
    } else if (abs_val >= 1e9) {
      raster_metric_str = `${(sum_val / 1e9).toLocaleString('de-DE', { maximumFractionDigits: 2 })} B`
    } else if (abs_val >= 1e6) {
      raster_metric_str = `${(sum_val / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 2 })} M`
    } else if (abs_val >= 1e3) {
      raster_metric_str = `${(sum_val / 1e3).toLocaleString('de-DE', { maximumFractionDigits: 2 })} k`
    } else {
      raster_metric_str = sum_val.toLocaleString('de-DE', { maximumFractionDigits: 2 })
    }
  } else if (is_calculating_stats) {
    raster_detail_str = undefined
    raster_metric_str = t.mapPanels.historicalBorders.computing
    raster_metric_tooltip = t.mapPanels.historicalBorders.computingStats
  } else {
    raster_detail_str = display_year || undefined
    raster_metric_str = t.mapPanels.historicalBorders.noData
    raster_metric_tooltip = t.mapPanels.historicalBorders.noRasterData
  }

  if (linked_rsna_primary && on_open_rsna_panel) {
    rsna_row_slot = (
      <React.Fragment key="rsna-launch-row">
        <span className="text-muted-foreground">{t.rsna?.rowLabel || 'rSNA'}</span>
        <button
          type="button"
          data-ui-micro="true"
          onClick={(arg0_e) => {
            on_open_rsna_panel(
              linked_rsna_primary.id,
              { x: arg0_e.clientX, y: arg0_e.clientY },
              linked_rsna_primary.name,
              linked_rsna_primary.short_source_label
            )
          }}
          className="inline-flex items-center gap-0.5 text-[11px] font-medium leading-tight text-[rgb(200,40,40)] hover:underline cursor-pointer min-w-0 text-left"
          title={`${linked_rsna_primary.name}${linked_rsna_primary.mask_source_label ? ` (${linked_rsna_primary.mask_source_label})` : ''}`}
        >
          <span className="truncate">{t.rsna?.browseTables || 'Launch Accounts Explorer'}</span>
          <Icon name="open_in_new" size={10} className="shrink-0 text-[rgb(200,40,40)]" />
        </button>
      </React.Fragment>
    )
  }

  let header_el = !embedded ? (
    <div className="flex items-start justify-between border-b border-border/70 px-2.5 pt-2.5 pb-2 mb-0 shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        {on_back && (
          <button
            type="button"
            onClick={on_back}
            className="w-8 h-8 rounded-none bg-muted/40 border border-border hover:bg-muted/80 hover:border-primary/60 flex items-center justify-center shrink-0 text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
            title={t.mapPanels.historicalBorders.back || 'Back'}
          >
            <Icon name="arrow_back" className="text-sm" />
          </button>
        )}
        <div className="w-8 h-8 rounded-none bg-muted/40 border border-border flex items-center justify-center shrink-0">
          <Icon name="flag" className="text-foreground text-base" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <h3 className="text-sm font-bold text-foreground truncate" title={country_name}>
              {country_name}
            </h3>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground font-mono">
            {is_subadmin ? (
              <span className="text-foreground font-semibold truncate">
                {(t as any).subadmin?.parentState || 'Parent State'}: {effective_parent_state_name || state_id || 'Unknown'}
              </span>
            ) : state_id !== undefined ? (
              is_acapital || cap_names.length === 0 ? (
                <span className="text-foreground font-semibold">Capital: None</span>
              ) : (
                <span className="text-foreground font-semibold">
                  {cap_names.length > 1 ? 'Capitals: ' : 'Capital: '}
                  {cap_names.map((single_cap, idx) => (
                    <React.Fragment key={single_cap}>
                      {idx > 0 && <span className="text-muted-foreground font-normal">, </span>}
                      <button
                        type="button"
                        data-ui-micro="true"
                        onClick={(arg0_e) => handle_single_capital_click(single_cap, arg0_e)}
                        className="text-[11px] font-semibold underline text-foreground hover:text-primary cursor-pointer transition-colors"
                        title={single_cap}
                      >
                        {single_cap}
                      </button>
                    </React.Fragment>
                  ))}
                </span>
              )
            ) : (
              <span className="text-foreground font-semibold">{source_label}</span>
            )}
            <span>•</span>
            <span className="truncate">{validity_str}</span>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={on_close}
        className="p-1 text-muted-foreground hover:text-foreground cursor-pointer shrink-0 transition-colors"
        title={t.mapPanels.historicalBorders.closeHistoricalDetails}
      >
        <Icon name="close" className="text-sm" />
      </button>
    </div>
  ) : null

  //Return statement
  return (
    <DraggableInfoPopup
      id={panel_id}
      anchorPos={anchor_pos}
      cascadeIndex={cascade_index}
      className="animate-in fade-in-0 zoom-in-95 duration-150"
      defaultWidth={384}
      embedded={embedded}
      embeddedClassName="w-full text-foreground select-none font-sans animate-in fade-in-0 duration-150 flex flex-col p-0"
      focusPulse={focus_pulse}
      header={header_el}
      maxHeight={480}
      minHeight={240}
      minWidth={320}
      onFocus={on_focus}
      sidebarWidth={sidebar_width}
      zIndex={z_index}
    >

      {embedded && (
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground font-mono border-b border-border/70 px-2.5 pt-2 pb-2 mb-0 shrink-0">
          {on_back && (
            <button
              type="button"
              onClick={on_back}
              className="p-0.5 text-muted-foreground hover:text-foreground cursor-pointer shrink-0 transition-colors"
              title={t.mapPanels.historicalBorders.back || 'Back'}
            >
              <Icon name="arrow_back" className="text-xs" />
            </button>
          )}
          {state_id !== undefined ? (
            is_acapital || cap_names.length === 0 ? (
              <span className="text-foreground font-semibold">Capital: None</span>
            ) : (
              <span className="text-foreground font-semibold">
                {cap_names.length > 1 ? 'Capitals: ' : 'Capital: '}
                {cap_names.map((single_cap, idx) => (
                  <React.Fragment key={single_cap}>
                    {idx > 0 && <span className="text-muted-foreground font-normal">, </span>}
                    <button
                      type="button"
                      data-ui-micro="true"
                      onClick={(arg0_e) => handle_single_capital_click(single_cap, arg0_e)}
                      className="text-[11px] font-semibold underline text-foreground hover:text-primary cursor-pointer transition-colors"
                      title={single_cap}
                    >
                      {single_cap}
                    </button>
                  </React.Fragment>
                ))}
              </span>
            )
          ) : (
            <span className="text-foreground font-semibold">{source_label}</span>
          )}
          <span>•</span>
          <span className="truncate">{validity_str}</span>
        </div>
      )}

      {/* Scrollable Content Body */}
      <div className={embedded
        ? 'p-2.5 space-y-2.5'
        : 'flex-1 min-h-0 bg-card overflow-y-auto overflow-x-hidden custom-scrollbar p-2.5 space-y-2.5'
      }>

      {/* 1. Information Collapsible */}
      <div className="border border-border bg-card/50">
        <button
          type="button"
          onClick={handle_toggle_info}
          className="w-full flex items-center justify-between text-xs font-semibold text-foreground py-2 px-2.5 bg-muted/40 hover:bg-muted/70 cursor-pointer select-none transition-colors group"
          title={is_info_collapsed
            ? (t.mapPanels.historicalBorders.expandInformation || 'Expand information')
            : (t.mapPanels.historicalBorders.collapseInformation || 'Collapse information')
          }
        >
          <div className="flex items-center gap-2">
            <Icon name="info" className="text-sm text-foreground" />
            <span className="uppercase tracking-wider font-mono text-[11px]">
              {t.mapPanels.historicalBorders.information || 'Information'}
            </span>
          </div>
          <div className="flex items-center gap-1 text-muted-foreground group-hover:text-foreground">
            <Icon
              name={is_info_collapsed ? 'expand_more' : 'expand_less'}
              className="text-base transition-transform"
            />
          </div>
        </button>

        {!is_info_collapsed && (
          <div className="p-2 space-y-2 border-t border-border">
            {/* Alternate names */}
            {alt_names_str && (
              <div className="text-[11px] text-muted-foreground space-y-0.5">
                <div>
                  <span className="text-muted-foreground/80">{t.mapPanels.historicalBorders.alsoRecordedAs} </span>
                  <span className="text-foreground font-medium">{alt_names_str}</span>
                </div>
              </div>
            )}

            {/* Primary Metrics (Area & Raster Sum) and Keyframe Properties */}
            <div className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-0.5 p-2 bg-muted/20 border border-border/50 text-[11px] animate-in fade-in-0 duration-150">
              <span className="text-muted-foreground">{t.mapPanels.historicalBorders.areaKm2}</span>
              <span className="font-mono font-bold text-foreground truncate" title={area_val_str}>
                {area_val_str}
              </span>

              <span className="text-muted-foreground">{t.mapPanels.historicalBorders.rasterSum}</span>
              <span className="font-mono font-bold text-primary truncate" title={raster_metric_tooltip}>
                {raster_metric_str}
                {raster_detail_str && (
                  <span className="font-normal text-muted-foreground ml-1.5">
                    <span className="inline-block -translate-y-[0.4px]">(</span>{raster_detail_str}<span className="inline-block -translate-y-[0.4px]">)</span>
                  </span>
                )}
              </span>

              <HistoricalBorderPropertyList
                asFragment={true}
                beforeKeySlot={rsna_row_slot ? { content: rsna_row_slot, targetKey: 'link' } : undefined}
                fields={property_fields}
                properties={resolved_property_values}
                showDivider={true}
              />
            </div>

            {/* Raster Statistics & Full Calculator Header */}
            {effective_stats ? (
              <div className="p-2 bg-muted/20 border border-border/50 text-xs space-y-1 animate-in fade-in-0 duration-150">
                <div className="flex items-center justify-between text-[11px] font-semibold text-foreground">
                  <span className="flex items-center gap-1">
                    <Icon name="bar_chart" className="text-xs text-primary" />
                    <span>{format(t.mapPanels.historicalBorders.statisticsAt, display_year)}</span>
                  </span>
                  {on_open_analytics && (
                    <button
                      type="button"
                      data-ui-micro="true"
                      onClick={on_open_analytics}
                      className="p-0 m-0 text-[11px] font-medium leading-tight text-red-500 hover:text-red-400 hover:underline cursor-pointer"
                    >
                      {t.mapPanels.historicalBorders.fullCalculator}
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1 text-[10px] font-mono pt-1">
                  <div>
                    <span className="text-muted-foreground">{t.mapPanels.historicalBorders.sum} </span>
                    <span className="font-bold text-foreground">
                      {(effective_stats.total !== undefined ? effective_stats.total : effective_stats.mean * effective_stats.validCount).toLocaleString('de-DE', { maximumFractionDigits: 1 })}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t.mapPanels.historicalBorders.mean} </span>
                    <span className="font-bold text-foreground">
                      {effective_stats.mean.toLocaleString('de-DE', { maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t.mapPanels.historicalBorders.median} </span>
                    <span className="font-bold text-foreground">
                      {effective_stats.median.toLocaleString('de-DE', { maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t.mapPanels.historicalBorders.stdDev} </span>
                    <span className="font-bold text-foreground">
                      {effective_stats.stdDev.toLocaleString('de-DE', { maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t.mapPanels.historicalBorders.minMax} </span>
                    <span className="font-bold text-foreground">
                      {effective_stats.min.toFixed(1)}/{effective_stats.max.toFixed(1)}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t.mapPanels.historicalBorders.validCells} </span>
                    <span className="font-bold text-foreground">
                      {effective_stats.validCount.toLocaleString('de-DE')}
                    </span>
                  </div>
                </div>
              </div>
            ) : is_calculating_stats ? (
              <div className="p-2 bg-muted/20 border border-border/50 text-xs flex items-center justify-center gap-2 text-muted-foreground animate-in fade-in-0 duration-150">
                <Icon name="sync" className="animate-spin text-xs text-primary" />
                <span className="text-[11px] font-mono">{t.mapPanels.historicalBorders.computingStats}</span>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* 2. Keyframes Collapsible */}
      <div className="border border-border bg-card/50">
        <button
          type="button"
          onClick={handle_toggle_keyframes}
          className="w-full flex items-center justify-between text-xs font-semibold text-foreground py-2 px-2.5 bg-muted/40 hover:bg-muted/70 cursor-pointer select-none transition-colors group"
          title={is_keyframes_collapsed
            ? (t.mapPanels.historicalBorders.expandKeyframes || 'Expand keyframes')
            : (t.mapPanels.historicalBorders.collapseKeyframes || 'Collapse keyframes')
          }
        >
          <div className="flex items-center gap-2 min-w-0">
            <Icon name={is_drawn_feature ? 'polyline' : 'timeline'} className="text-sm text-foreground shrink-0" />
            <span className="uppercase tracking-wider font-mono text-[11px] truncate">
              {is_drawn_feature
                ? `${t.mapPanels.historicalBorders.polygonActions || 'Polygon Actions'} (${vertices_count})`
                : `${t.mapPanels.historicalBorders.historicalTrajectory || 'Keyframes'} (${keyframes_list.length})`}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {on_open_analytics && !effective_stats && !is_drawn_feature && (
              <span
                role="button"
                tabIndex={0}
                onClick={(arg0_e) => {
                  arg0_e.stopPropagation()
                  on_open_analytics()
                }}
                onKeyDown={(arg0_e) => {
                  if (arg0_e.key === 'Enter' || arg0_e.key === ' ') {
                    arg0_e.preventDefault()
                    arg0_e.stopPropagation()
                    on_open_analytics()
                  }
                }}
                className="p-0 m-0 text-[11px] text-red-500 hover:text-red-400 hover:underline cursor-pointer"
              >
                {t.mapPanels.historicalBorders.analyticsDrawer || 'Statistics'}
              </span>
            )}
            <div className="flex items-center gap-1 text-muted-foreground group-hover:text-foreground">
              <Icon
                name={is_keyframes_collapsed ? 'expand_more' : 'expand_less'}
                className="text-base transition-transform"
              />
            </div>
          </div>
        </button>

        {!is_keyframes_collapsed && (
          is_drawn_feature ? (
            <div className="p-2.5 grid grid-cols-2 gap-2 bg-muted/10 border-t border-border animate-in fade-in-0 duration-150">
              <button
                type="button"
                onClick={() => {
                  if (on_edit_polygon && feature)
                    on_edit_polygon(feature as unknown as CountryFeature)
                }}
                className="px-2 py-1.5 text-xs font-semibold flex items-center justify-center gap-1.5 bg-muted/60 hover:bg-muted text-foreground border border-border transition-colors cursor-pointer rounded-none"
                title={t.mapPanels.historicalBorders.editPolygon}
              >
                <Icon name="edit" className="text-xs text-[rgb(200,40,40)]" />
                <span>{t.mapPanels.historicalBorders.editPolygon || 'Edit Polygon'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (on_clear_polygon)
                    on_clear_polygon()
                }}
                className="px-2 py-1.5 text-xs font-semibold flex items-center justify-center gap-1.5 bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/40 transition-colors cursor-pointer rounded-none"
                title={t.mapPanels.historicalBorders.clearPolygon}
              >
                <Icon name="delete_sweep" className="text-xs text-red-400" />
                <span>{t.mapPanels.historicalBorders.clearPolygon || 'Clear Polygon'}</span>
              </button>
            </div>
          ) : keyframes_list.length > 0 ? (
            <div
              ref={keyframes_container_ref}
              className="max-h-[168px] overflow-y-auto overflow-x-hidden custom-scrollbar p-1.5 space-y-1 bg-muted/10 border-t border-border animate-in fade-in-0 duration-150"
            >
              {keyframes_list.map((arg0_kf: any, arg1_idx: number) => {
                let is_curr = arg1_idx === active_kf_index
                let is_unrecorded = isUnrecordedKeyframe(arg0_kf)
                let kf = arg0_kf
                let kf_date_str = kf.date || UfDate.formatYear(kf.year)
                let kf_label = resolveKeyframeDescriptor(kf, kf_date_str, arg1_idx, t.mapPanels.historicalBorders, format)

                return (
                  <div
                    key={`${kf.timestamp || kf.year}-${arg1_idx}`}
                    ref={is_curr ? active_keyframe_ref : undefined}
                    className={`w-full text-left px-2 py-1.5 text-[var(--body-font-size)] flex items-center justify-between transition-colors border ${is_curr
                      ? 'bg-red-500/20 border-red-500/60 text-red-400 font-bold shadow-xs'
                      : is_unrecorded
                        ? 'bg-muted/30 border-border/40 text-muted-foreground'
                        : 'bg-card border-border/40 text-muted-foreground'
                      }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${is_curr ? 'bg-red-500' : (is_unrecorded ? 'bg-muted-foreground/40' : 'bg-muted-foreground/60')
                          }`}
                      />
                      <span className="font-mono font-semibold shrink-0 text-foreground text-[var(--body-font-size)]">{kf_date_str}</span>
                      <span className="truncate text-muted-foreground ml-1 text-[var(--body-font-size)]" title={kf_label}>{kf_label}</span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 ml-2">
                      {is_unrecorded && (
                        <span className="text-[var(--body-font-size)] px-1.5 py-0.5 bg-muted text-muted-foreground border border-border/60 font-mono">
                          {t.mapPanels.historicalBorders.unrecorded}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={(arg0_e: React.MouseEvent) => {
                          arg0_e.stopPropagation()
                          if (on_jump_to_year) {
                            if (kf.timestamp !== undefined) {
                              let kf_date_obj = UfDate.convertTimestampToDate(kf.timestamp)
                              let kf_frac = UfDate.toFractionalYear(kf_date_obj)
                              on_jump_to_year(kf_frac)
                            } else if (kf.year !== undefined) {
                              let kf_frac = UfDate.toFractionalYear({
                                day: kf.day || 1,
                                month: kf.month || 1,
                                year: kf.year,
                              })
                              on_jump_to_year(kf_frac)
                            }
                          }
                        }}
                        className="p-0 m-0 leading-normal text-[var(--body-font-size)] text-red-500 hover:text-red-400 hover:underline font-mono cursor-pointer transition-colors"
                        title={format(t.mapPanels.historicalBorders.jumpTimelineTo, kf_date_str)}
                      >
                        {t.mapPanels.historicalBorders.jump}
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="p-3 bg-muted/10 border-t border-border text-[var(--body-font-size)] text-muted-foreground italic text-center animate-in fade-in-0 duration-150">
              {t.mapPanels.historicalBorders.noKeyframeEvents}
            </div>
          )
        )}
      </div>

      {/* 3. Description Collapsible */}
      {!hide_description && polity_description && (
        <div className="border border-border bg-card/50">
          <button
            type="button"
            onClick={handle_toggle_description}
            className="w-full flex items-center justify-between text-xs font-semibold text-foreground py-2 px-2.5 bg-muted/40 hover:bg-muted/70 cursor-pointer select-none transition-colors group"
            title={is_desc_collapsed
              ? (t.mapPanels.historicalBorders.expandDescription || 'Expand description')
              : (t.mapPanels.historicalBorders.collapseDescription || 'Collapse description')
            }
          >
            <div className="flex items-center gap-2">
              <Icon name="description" className="text-sm text-foreground" />
              <span className="uppercase tracking-wider font-mono text-[11px]">
                {t.mapPanels.historicalBorders.description || 'Description'}
              </span>
            </div>
            <div className="flex items-center gap-1 text-muted-foreground group-hover:text-foreground">
              <Icon
                name={is_desc_collapsed ? 'expand_more' : 'expand_less'}
                className="text-base transition-transform"
              />
            </div>
          </button>
          {!is_desc_collapsed && (
            <div className="text-[var(--body-font-size)] text-muted-foreground leading-relaxed select-text overflow-hidden p-3 bg-muted/10 border-t border-border animate-in fade-in-0 duration-150">
              <MarkdownRenderer content={polity_description} />
            </div>
          )}
        </div>
      )}

      {/* 4. Sources Collapsible */}
      {is_subadmin && resolved_sources.length > 0 && (
        <SourcesSection
          label={(t as any).subadmin?.sources || t.mapPanels.historicalBorders.sources || 'Sources'}
          sourceIds={resolved_source_ids}
          sources={resolved_sources}
        />
      )}
      </div>
    </DraggableInfoPopup>
  )
}
