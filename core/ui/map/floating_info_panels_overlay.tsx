import React from 'react'
import type { HistoricalBorderFeature } from '@server/AtlasBordersService'
import type { CountryFeature, CountryStats } from '@framework/geopng/polygon_binning.ts'
import type {
  CityFullRecord,
  CityPoint,
  DecodedRaster,
  ProjectionType,
} from '@framework/geopng/types.ts'
import { Icon } from '@ui/components/icon'
import { formatLocalisedString, useLocalisation } from '@localisation'
import { CityDetailsPanel } from './city_details_panel'
import { HistoricalBorderDetailsPanel } from './historical_border_details_panel'
import { RsnaTerritoryPanel } from './rsna_territory_panel'
import {
  calculateSelectedCityAnchor,
  calculateSelectedHistoricalAnchor,
} from './map_viewer_anchors.ts'
import {
  calculateSelectedRsnaAnchor,
  type RsnaConfig,
  type RsnaDatasetMode,
} from './use_rsna_layer'
import type { FloatingInfoPanelItem } from './use_floating_info_panels'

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
  fetchFullCityRecord?: (arg0_key: string) => Promise<CityFullRecord | null>
  historicalBordersConfig?: { dataset?: string } | null
  isCalculatingStats?: boolean
  isSubadminBordersActive?: boolean
  onCenterCoordinates?: (arg0_lon: number, arg1_lat: number) => void
  onChangeYear?: (arg0_year: number) => void
  onClearPolygon?: () => void
  onCloseAll: () => void
  onClosePanel: (arg0_id: string) => void
  onEditPolygon?: (arg0_feature: CountryFeature) => void
  onFocusPanel: (arg0_id: string) => void
  onMapRsnaIndicator?: (arg0_bucket: string, arg1_indicator: string, arg2_source?: RsnaConfig['source']) => void
  onOpenAnalytics?: () => void
  onOpenRsnaPanel?: (arg0_id: string) => void
  onPinRsnaTerritory?: (arg0_id: string) => void
  onSelectCityFromCountry?: (arg0_city: CityPoint) => void
  onSelectCountryFromCity?: (arg0_state_id?: number | string, arg1_country_name?: string) => void
  openPanels: FloatingInfoPanelItem[]
  pinnedRsnaIds?: string[]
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
  let on_center_coordinates = props.onCenterCoordinates
  let on_change_year = props.onChangeYear
  let on_clear_polygon = props.onClearPolygon
  let on_close_all = props.onCloseAll
  let on_close_panel = props.onClosePanel
  let on_edit_polygon = props.onEditPolygon
  let on_focus_panel = props.onFocusPanel
  let on_map_rsna_indicator = props.onMapRsnaIndicator
  let on_open_analytics = props.onOpenAnalytics
  let on_open_rsna_panel = props.onOpenRsnaPanel
  let on_pin_rsna_territory = props.onPinRsnaTerritory
  let on_select_city_from_country = props.onSelectCityFromCountry
  let on_select_country_from_city = props.onSelectCountryFromCity
  let open_panels = props.openPanels
  let pinned_rsna_ids = props.pinnedRsnaIds
  let proj_view_states = props.projViewStates
  let projection = props.projection
  let raster = props.raster
  let sidebar_width = props.sidebarWidth

  //Declare local instance variables
  let { t } = useLocalisation()

  //Guard clauses
  if (!open_panels || open_panels.length === 0)
    return null

  //Function body
  let active_border_dataset = historical_borders_config?.dataset
  let border_hide_desc = active_border_dataset ? data_layers?.[active_border_dataset]?.hide_description : undefined
  let border_prop_fields = active_border_dataset ? data_layers?.[active_border_dataset]?.property_fields : undefined
  let close_all_label = formatLocalisedString(
    t.mapPanels?.window?.closeAll || 'Close All (£1£)',
    open_panels.length
  )

  //Return statement
  return (
    <>
      {open_panels.map((arg0_panel) => {
        if (arg0_panel.type === 'city') {
          let anchor_pos = calculateSelectedCityAnchor({
            deck_ref,
            proj_view_states,
            projection,
            selected_city: arg0_panel.cityPoint,
            selected_city_anchor_coord: arg0_panel.anchorCoord || null,
          }) || arg0_panel.anchorScreen || null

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
          let anchor_pos = calculateSelectedHistoricalAnchor({
            deck_ref,
            proj_view_states,
            projection,
            selected_historical_anchor_coord: arg0_panel.anchorCoord || null,
            selected_historical_feature: arg0_panel.feature as HistoricalBorderFeature,
          }) || arg0_panel.anchorScreen || null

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
              hideDescription={border_hide_desc}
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
              onSelectCity={on_select_city_from_country}
              panelId={arg0_panel.id}
              propertyFields={border_prop_fields}
              raster={raster}
              sidebarWidth={sidebar_width}
              zIndex={arg0_panel.zIndex}
            />
          )
        }

        let rsna_anchor = calculateSelectedRsnaAnchor(
          deck_ref,
          proj_view_states,
          projection,
          arg0_panel.anchorCoord || null
        ) || arg0_panel.anchorScreen || null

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
            onClose={() => on_close_panel(arg0_panel.id)}
            onFocus={() => on_focus_panel(arg0_panel.id)}
            onMapIndicator={on_map_rsna_indicator}
            onOpenAnalytics={on_open_analytics}
            onPinTerritory={on_pin_rsna_territory}
            onSelectTerritoryId={(arg0_tid) => {
              if (on_open_rsna_panel)
                on_open_rsna_panel(arg0_tid)
            }}
            panelId={arg0_panel.id}
            pinnedIds={pinned_rsna_ids}
            sidebarWidth={sidebar_width}
            territoryId={arg0_panel.territoryId}
            zIndex={arg0_panel.zIndex}
          />
        )
      })}

      {open_panels.length >= 2 && (
        <button
          id="dataview-close-all-popups-btn"
          type="button"
          onClick={on_close_all}
          className="fixed bottom-16 right-4 z-[950] flex items-center gap-1.5 px-3 py-1.5 bg-card/90 backdrop-blur-md border border-[rgb(200,40,40)]/70 hover:bg-[rgb(200,40,40)] text-white text-xs font-sans font-bold shadow-lg cursor-pointer transition-colors select-none"
          title={close_all_label}
        >
          <Icon name="layers_clear" className="text-sm shrink-0" />
          <span>{close_all_label}</span>
        </button>
      )}
    </>
  )
}
