import React, { Suspense, lazy } from 'react'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import type { CountryFeature, CountryStats } from '@framework/geopng/polygon_binning.ts'
import {
  resolveBorderFeatureHideDescription,
  resolveBorderLayerFromDataset,
  type CityFullRecord,
  type CityPoint,
  type DecodedRaster,
  type ProjectionType,
} from '@framework/geopng/types.ts'
import { HistoricalBorderDetailsPanel } from './historical_border_details_panel'
import {
  calculateSelectedCityAnchor,
  calculateSelectedHistoricalAnchor,
} from './map_viewer_anchors.ts'
import {
  calculateSelectedRsnaAnchor,
  type MapRsnaIndicatorOptions,
  type RsnaConfig,
  type RsnaDatasetMode,
} from './use_rsna_layer'
import {
  MapmodeSettingsPopoutWindow,
  type MapmodeSettingsContextProps,
} from '@ui/rightbar/mapmodes/mapmode_settings_popout'
import type { FloatingInfoPanelItem } from './use_floating_info_panels'
import type { FetchFullCityHints } from './use_stadester_cities'

let CityDetailsPanel = lazy(() =>
  import('./city_details_panel').then((arg0_m) => ({ default: arg0_m.CityDetailsPanel }))
)
let RsnaTerritoryPanel = lazy(() =>
  import('./rsna_territory_panel').then((arg0_m) => ({ default: arg0_m.RsnaTerritoryPanel }))
)

export interface FloatingInfoPanelsOverlayProps {
  activeRsnaBucket: string
  activeRsnaIndicator: string
  activeRsnaSource: RsnaDatasetMode
  bordersData?: { features?: any[] } | null
  cities?: CityPoint[]
  countryStats?: CountryStats | null
  currentYear: number
  dataLayers?: Record<string, any> | null
  deckRef: React.RefObject<any>
  fetchFullCityRecord?: (arg0_key: string, arg1_hints?: FetchFullCityHints) => Promise<CityFullRecord | null>
  historicalBordersConfig?: { dataset?: string } | null
  isCalculatingStats?: boolean
  isSubadminBordersActive?: boolean
  mapmodeSettingsCtx?: MapmodeSettingsContextProps
  onCenterCoordinates?: (arg0_lon: number, arg1_lat: number) => void
  onChangeYear?: (arg0_year: number) => void
  onClearPolygon?: () => void
  onClosePanel: (arg0_id: string) => void
  onEditPolygon?: (arg0_feature: CountryFeature) => void
  onFocusPanel: (arg0_id: string) => void
  onMapRsnaIndicator?: (
    arg0_bucket: string,
    arg1_indicator: string,
    arg2_source?: RsnaConfig['source'],
    arg3_options?: MapRsnaIndicatorOptions
  ) => void
  onOpenAnalytics?: () => void
  onOpenGlobalRsnaExplorer?: (arg0_opts?: { bucket?: string; indicator?: string; tab?: 'catalog' | 'territories'; territoryId?: string }) => void
  onOpenRsnaPanel?: (arg0_id: string, arg1_screen?: { x: number; y: number } | null, arg2_label?: string, arg3_source_label?: string, arg4_focus?: { bucket?: string; indicator?: string }) => void
  onSelectCityFromCountry?: (arg0_city: CityPoint) => void
  onSelectCountryFromCity?: (arg0_state_id?: number | string, arg1_country_name?: string) => void
  openPanels: FloatingInfoPanelItem[]
  projViewStates: Record<string, any>
  projection: ProjectionType
  raster?: DecodedRaster | null
  sidebarWidth?: number
}

/**
 * Resolves numeric [lon, lat] coordinates for a city record or point.
 *
 * @param {CityPoint | CityFullRecord} arg0_city
 *
 * @returns {[number, number] | null}
 */
function resolveCityCoord (arg0_city: CityPoint | CityFullRecord): [number, number] | null {
  //Convert from parameters
  let city = arg0_city as any
  let raw = city?.rawCoords
  let coords = city?.coords

  //Function body
  if (raw && Number.isFinite(raw[0]) && Number.isFinite(raw[1]))
    return [raw[0], raw[1]]
  if (coords && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
    if (Math.abs(coords[0]) > 90 && Math.abs(coords[1]) <= 90)
      return [coords[0], coords[1]]
    return [coords[1], coords[0]]
  }

  //Return statement
  return null
}

/**
 * Renders an uncapped stack of concurrent, independently draggable floating popups for
 * Stadestér cities, historical borders/subadmins, and rSNA masks, plus a Close All (N) pill.
 *
 * @param {FloatingInfoPanelsOverlayProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let FloatingInfoPanelsOverlay: React.FC<FloatingInfoPanelsOverlayProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let active_rsna_bucket = props.activeRsnaBucket
  let active_rsna_indicator = props.activeRsnaIndicator
  let active_rsna_source = props.activeRsnaSource
  let borders_data = props.bordersData
  let cities = props.cities
  let country_stats = props.countryStats
  let current_year = props.currentYear
  let data_layers = props.dataLayers
  let deck_ref = props.deckRef
  let fetch_full_city_record = props.fetchFullCityRecord
  let historical_borders_config = props.historicalBordersConfig
  let is_calculating_stats = props.isCalculatingStats
  let is_subadmin_borders_active = Boolean(props.isSubadminBordersActive)
  let mapmode_settings_ctx = props.mapmodeSettingsCtx
  let on_center_coordinates = props.onCenterCoordinates
  let on_change_year = props.onChangeYear
  let on_clear_polygon = props.onClearPolygon
  let on_close_panel = props.onClosePanel
  let on_edit_polygon = props.onEditPolygon
  let on_focus_panel = props.onFocusPanel
  let on_map_rsna_indicator = props.onMapRsnaIndicator
  let on_open_analytics = props.onOpenAnalytics
  let on_open_global_rsna_explorer = props.onOpenGlobalRsnaExplorer
  let on_open_rsna_panel = props.onOpenRsnaPanel
  let on_select_city_from_country = props.onSelectCityFromCountry
  let on_select_country_from_city = props.onSelectCountryFromCity
  let open_panels = props.openPanels
  let proj_view_states = props.projViewStates
  let projection = props.projection
  let raster = props.raster
  let sidebar_width = props.sidebarWidth

  //Guard clauses
  if (!open_panels || open_panels.length === 0)
    return null

  //Function body
  let active_border_layer = resolveBorderLayerFromDataset(data_layers, historical_borders_config?.dataset)
  let border_prop_fields = active_border_layer?.property_fields

  //Return statement
  return (
    <Suspense fallback={null}>
      {open_panels.map((arg0_panel) => {
        if (arg0_panel.type === 'city') {
          let anchor_pos = arg0_panel.anchorScreen || calculateSelectedCityAnchor({
            deck_ref,
            proj_view_states,
            projection,
            selected_city: arg0_panel.cityPoint,
            selected_city_anchor_coord: arg0_panel.anchorCoord || null,
          }) || null

          return (
            <CityDetailsPanel
              key={arg0_panel.id}
              anchorPos={anchor_pos}
              bordersData={is_subadmin_borders_active ? null : borders_data}
              cascadeIndex={arg0_panel.cascadeIndex}
              city={arg0_panel.cityPoint}
              cityKey={arg0_panel.cityKey}
              currentYear={current_year}
              fetchFullCityRecord={fetch_full_city_record}
              focusPulse={arg0_panel.focusPulse}
              onCenterCity={() => {
                let c_coord = arg0_panel.anchorCoord || resolveCityCoord(arg0_panel.cityPoint)
                if (c_coord && on_center_coordinates)
                  on_center_coordinates(c_coord[0], c_coord[1])
              }}
              onClose={() => on_close_panel(arg0_panel.id)}
              onFocus={() => on_focus_panel(arg0_panel.id)}
              onSelectCountry={on_select_country_from_city}
              panelId={arg0_panel.id}
              sidebarWidth={sidebar_width}
              zIndex={arg0_panel.zIndex}
            />
          )
        }

        if (arg0_panel.type === 'country') {
          let anchor_pos = arg0_panel.anchorScreen || calculateSelectedHistoricalAnchor({
            deck_ref,
            proj_view_states,
            projection,
            selected_historical_anchor_coord: arg0_panel.anchorCoord || null,
            selected_historical_feature: arg0_panel.feature as HistoricalBorderFeature,
          }) || null

          let feature_hide_desc = resolveBorderFeatureHideDescription(
            data_layers,
            historical_borders_config?.dataset,
            arg0_panel.feature
          )

          return (
            <HistoricalBorderDetailsPanel
              key={arg0_panel.id}
              anchorPos={anchor_pos}
              cascadeIndex={arg0_panel.cascadeIndex}
              cities={cities}
              countryStats={country_stats}
              currentYear={current_year}
              feature={arg0_panel.feature}
              focusPulse={arg0_panel.focusPulse}
              hideDescription={feature_hide_desc}
              isCalculatingStats={is_calculating_stats}
              onClearPolygon={on_clear_polygon}
              onClose={() => on_close_panel(arg0_panel.id)}
              onEditPolygon={on_edit_polygon}
              onFocus={() => on_focus_panel(arg0_panel.id)}
              onJumpToYear={(arg0_yr) => {
                if (on_change_year)
                  on_change_year(arg0_yr)
              }}
              onOpenAnalytics={on_open_analytics}
              onOpenRsnaPanel={on_open_rsna_panel}
              onSelectCity={on_select_city_from_country}
              panelId={arg0_panel.id}
              propertyFields={border_prop_fields}
              raster={raster}
              sidebarWidth={sidebar_width}
              zIndex={arg0_panel.zIndex}
            />
          )
        }

        if (arg0_panel.type === 'mapmode_settings') {
          if (!mapmode_settings_ctx)
            return null

          return (
            <MapmodeSettingsPopoutWindow
              key={arg0_panel.id}
              anchorPos={arg0_panel.anchorScreen || null}
              cascadeIndex={arg0_panel.cascadeIndex}
              context={mapmode_settings_ctx}
              focusPulse={arg0_panel.focusPulse}
              icon={arg0_panel.icon}
              onClose={() => on_close_panel(arg0_panel.id)}
              onFocus={() => on_focus_panel(arg0_panel.id)}
              panelId={arg0_panel.id}
              settingsKey={arg0_panel.settingsKey}
              sidebarWidth={sidebar_width}
              title={arg0_panel.title}
              zIndex={arg0_panel.zIndex}
            />
          )
        }

        if (arg0_panel.type === 'display_settings')
          return null

        let rsna_anchor = arg0_panel.anchorScreen || calculateSelectedRsnaAnchor(
          deck_ref,
          proj_view_states,
          projection,
          arg0_panel.anchorCoord || null
        ) || null

        return (
          <RsnaTerritoryPanel
            key={arg0_panel.id}
            activeBucket={active_rsna_bucket}
            activeIndicator={active_rsna_indicator}
            activeSource={active_rsna_source}
            anchorPos={rsna_anchor}
            cascadeIndex={arg0_panel.cascadeIndex}
            currentYear={current_year}
            focusPulse={arg0_panel.focusPulse}
            initialBucket={arg0_panel.initialBucket}
            initialIndicator={arg0_panel.initialIndicator}
            onClose={() => on_close_panel(arg0_panel.id)}
            onFocus={() => on_focus_panel(arg0_panel.id)}
            onMapIndicator={on_map_rsna_indicator}
            onOpenGlobalExplorer={on_open_global_rsna_explorer}
            onSelectTerritoryId={(arg0_tid, arg1_screen, arg2_label, arg3_source_label) => {
              if (on_open_rsna_panel)
                on_open_rsna_panel(arg0_tid, arg1_screen, arg2_label, arg3_source_label)
            }}
            panelId={arg0_panel.id}
            sidebarWidth={sidebar_width}
            territoryId={arg0_panel.territoryId}
            zIndex={arg0_panel.zIndex}
          />
        )
      })}
    </Suspense>
  )
}
