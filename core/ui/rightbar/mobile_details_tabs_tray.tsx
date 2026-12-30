import React, { useEffect, useRef } from 'react'
import type { CountryFeature, CountryStats } from '@framework/geopng/polygon_binning.ts'
import {
  resolveBorderFeatureHideDescription,
  resolveBorderLayerFromDataset,
  type CityFullRecord,
  type CityPoint,
  type DecodedRaster,
} from '@framework/geopng/types.ts'
import { Icon } from '@ui/components/icon'
import { CityDetailsPanel } from '@ui/map/city_details_panel'
import { HistoricalBorderDetailsPanel } from '@ui/map/historical_border_details_panel'
import { RsnaTerritoryPanel } from '@ui/map/rsna_territory_panel'
import {
  MapmodeSettingsContent,
  type MapmodeSettingsContextProps,
} from '@ui/rightbar/mapmodes/mapmode_settings_popout'
import {
  MapDisplaySettingsContent,
  type MapDisplaySettingsContentProps,
} from '@ui/topbar/map_display_settings_drawer'
import type { FloatingInfoPanelItem } from '@ui/map/use_floating_info_panels'
import type { FetchFullCityHints } from '@ui/map/use_stadester_cities'
import type { MapRsnaIndicatorOptions, RsnaConfig } from '@ui/map/use_rsna_layer'
import { useLocalisation } from '@localisation'
import type { ParsedDataLayer } from '@server/layer_parser'

export interface MobileDetailsTabsTrayProps {
  bordersData?: { features?: any[] } | null
  countryStats?: CountryStats | null
  displaySettingsCtx?: MapDisplaySettingsContentProps
  fetchFullCityRecord?: (arg0_key: string, arg1_hints?: FetchFullCityHints) => Promise<CityFullRecord | null>
  focusedPanelId: string | null
  historicalBordersConfig?: { dataset?: string } | null
  isCalculatingStats?: boolean
  isSubadminBordersActive?: boolean
  layers?: Record<string, ParsedDataLayer>
  mapmodeSettingsCtx?: MapmodeSettingsContextProps
  onBackToMapmodes: () => void
  onClearPolygon?: () => void
  onCloseAllPanels: () => void
  onClosePanel: (arg0_id: string) => void
  onCollapseTray: () => void
  onEditPolygon?: (arg0_feature: CountryFeature) => void
  onFocusPanel: (arg0_id: string) => void
  onJumpToYear?: (arg0_year: number) => void
  onMapRsnaIndicator?: (
    arg0_bucket: string,
    arg1_indicator: string,
    arg2_source?: RsnaConfig['source'],
    arg3_options?: MapRsnaIndicatorOptions
  ) => void
  onOpenAnalytics?: () => void
  onOpenGlobalRsnaExplorer?: (arg0_opts?: { bucket?: string; indicator?: string; tab?: 'catalog' | 'territories'; territoryId?: string }) => void
  onOpenRsnaPanel?: (arg0_id: string, arg1_screen?: { x: number; y: number } | null, arg2_label?: string, arg3_source_label?: string, arg4_focus?: { bucket?: string; indicator?: string }) => void
  onSelectCity?: (arg0_city: CityPoint) => void
  onSelectCountry?: (arg0_state_id?: number | string, arg1_country_name?: string) => void
  openPanels: FloatingInfoPanelItem[]
  raster?: DecodedRaster | null
  rsnaConfig?: RsnaConfig
  rsnaGeometries?: { features?: any[] } | null
  stadesterCities?: CityPoint[]
  timelineYear: number
}

/**
 * Resolves concise tab title, icon, and duplicate-disambiguated badge for a mobile tab.
 *
 * @param {FloatingInfoPanelItem} arg0_panel
 * @param {any[]} arg1_rsna_features
 * @param {any} arg2_t
 *
 * @returns {{ icon: string; name: string; sourceBadge?: string }}
 */
function resolveMobileTabMeta (
  arg0_panel: FloatingInfoPanelItem,
  arg1_rsna_features: any[],
  arg2_t: any
): { icon: string; name: string; sourceBadge?: string } {
  if (arg0_panel.type === 'city') {
    let c = arg0_panel.cityPoint as any
    return {
      icon: 'location_city',
      name: String(c?.shortName || c?.name || arg2_t.mapPanels.cityDetails.settlement || 'Settlement'),
    }
  }
  if (arg0_panel.type === 'country') {
    let f = arg0_panel.feature
    return {
      icon: 'flag',
      name: String(f?.properties?.name || arg2_t.mapPanels.historicalBorders.historicalEntity || 'Entity'),
    }
  }
  if (arg0_panel.type === 'display_settings') {
    return {
      icon: 'settings',
      name: String(arg2_t.settings?.title || 'Map Display Settings'),
    }
  }
  if (arg0_panel.type === 'mapmode_settings') {
    return {
      icon: arg0_panel.icon || 'tune',
      name: String(arg0_panel.title || arg0_panel.settingsKey),
    }
  }
  let name = arg0_panel.label
  let src_badge = arg0_panel.sourceLabel
  if ((!name || !src_badge) && arg1_rsna_features.length > 0) {
    let feat = arg1_rsna_features.find((arg0_f) => (arg0_f?.id || arg0_f?.properties?.id) === arg0_panel.territoryId)
    if (feat) {
      if (!name)
        name = feat.properties?.name || arg0_panel.territoryId
      if (!src_badge) {
        let corpus = feat.properties?.corpus
        if (corpus === 'brm') src_badge = 'BRM'
        else if (corpus === 'gc') src_badge = 'GC'
        else if (corpus === 'wid') src_badge = 'WID'
        else if (feat.properties?.mask_source_label)
          src_badge = String(feat.properties.mask_source_label).replace(/\s*Areal Mask$/i, '').trim()
      }
    }
  }
  return {
    icon: 'texture',
    name: String(name || arg0_panel.territoryId),
    sourceBadge: src_badge,
  }
}

/**
 * Renders the multi-tab bottom-right mobile docked details tray across concurrent
 * city, historical border/subadmin, and rSNA territory windows.
 *
 * @param {MobileDetailsTabsTrayProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let MobileDetailsTabsTray: React.FC<MobileDetailsTabsTrayProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let borders_data = props.bordersData
  let country_stats = props.countryStats
  let display_settings_ctx = props.displaySettingsCtx
  let fetch_full_city_record = props.fetchFullCityRecord
  let focused_panel_id = props.focusedPanelId
  let historical_borders_config = props.historicalBordersConfig
  let is_calculating_stats = props.isCalculatingStats
  let is_subadmin_borders_active = Boolean(props.isSubadminBordersActive)
  let layers = props.layers
  let mapmode_settings_ctx = props.mapmodeSettingsCtx
  let on_back_to_mapmodes = props.onBackToMapmodes
  let on_clear_polygon = props.onClearPolygon
  let on_close_all_panels = props.onCloseAllPanels
  let on_close_panel = props.onClosePanel
  let on_collapse_tray = props.onCollapseTray
  let on_edit_polygon = props.onEditPolygon
  let on_focus_panel = props.onFocusPanel
  let on_jump_to_year = props.onJumpToYear
  let on_map_rsna_indicator = props.onMapRsnaIndicator
  let on_open_analytics = props.onOpenAnalytics
  let on_open_global_rsna_explorer = props.onOpenGlobalRsnaExplorer
  let on_open_rsna_panel = props.onOpenRsnaPanel
  let on_select_city = props.onSelectCity
  let on_select_country = props.onSelectCountry
  let open_panels = props.openPanels
  let raster = props.raster
  let rsna_config = props.rsnaConfig
  let rsna_features = props.rsnaGeometries?.features || []
  let stadester_cities = props.stadesterCities
  let timeline_year = props.timelineYear

  //Hooks
  let active_tab_ref = useRef<HTMLDivElement | null>(null)
  let { t } = useLocalisation()

  //Resolve active tab
  let active_index = open_panels.findIndex((arg0_p) => arg0_p.id === focused_panel_id)
  if (active_index < 0)
    active_index = open_panels.length - 1
  let active_panel = open_panels[active_index] || null

  useEffect(() => {
    if (active_tab_ref.current && typeof active_tab_ref.current.scrollIntoView === 'function') {
      active_tab_ref.current.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [active_panel?.id, open_panels.length])

  //Guard clauses
  if (!active_panel)
    return null

  let tab_metas = open_panels.map((arg0_p) => resolveMobileTabMeta(arg0_p, rsna_features, t))
  let name_counts = new Map<string, number>()
  for (let i = 0; i < tab_metas.length; i++) {
    let nm = tab_metas[i].name
    name_counts.set(nm, (name_counts.get(nm) || 0) + 1)
  }

  let active_border_layer = resolveBorderLayerFromDataset(layers, historical_borders_config?.dataset)
  let border_hide_desc = (active_panel.type === 'country')
    ? resolveBorderFeatureHideDescription(layers, historical_borders_config?.dataset, active_panel.feature)
    : Boolean(active_border_layer?.hide_description)
  let border_prop_fields = active_border_layer?.property_fields

  let stepTab = function (arg0_delta: number) {
    if (open_panels.length < 2)
      return
    let next_idx = (active_index + arg0_delta + open_panels.length)%open_panels.length
    on_focus_panel(open_panels[next_idx].id)
  }

  //Return statement
  return (
    <div className="flex-1 flex flex-col min-h-0 space-y-1.5">
      {/* Header Controls Row */}
      <div className="flex items-center justify-between gap-1 border-b border-border pb-1.5 shrink-0">
        <button
          type="button"
          onClick={on_back_to_mapmodes}
          className="flex items-center gap-1 h-[var(--ui-control-height-sm)] text-xs font-semibold text-[rgb(200,40,40)] hover:text-foreground transition-colors cursor-pointer px-1 touch-manipulation shrink-0"
          title={t.mapPanels.window?.backToMapmodes || 'Mapmodes'}
        >
          <Icon name="arrow_back" className="text-sm" />
          <span>{t.mapPanels.window?.backToMapmodes || 'Mapmodes'}</span>
        </button>

        {open_panels.length >= 2 && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => stepTab(-1)}
              className="h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center border border-border/60 text-muted-foreground hover:text-foreground hover:border-[rgb(200,40,40)] cursor-pointer transition-colors touch-manipulation"
              title={t.mapPanels.window?.previousTab || 'Previous tab'}
            >
              <Icon name="chevron_left" className="text-sm" />
            </button>
            <span className="text-xs tabular-nums text-muted-foreground px-1">
              {active_index + 1}/{open_panels.length}
            </span>
            <button
              type="button"
              onClick={() => stepTab(1)}
              className="h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center border border-border/60 text-muted-foreground hover:text-foreground hover:border-[rgb(200,40,40)] cursor-pointer transition-colors touch-manipulation"
              title={t.mapPanels.window?.nextTab || 'Next tab'}
            >
              <Icon name="chevron_right" className="text-sm" />
            </button>
          </div>
        )}

        <div className="flex items-center gap-1 shrink-0">
          {open_panels.length >= 2 && (
            <button
              type="button"
              id="dataview-mobile-close-all-btn"
              onClick={on_close_all_panels}
              className="flex items-center gap-0.5 h-[var(--ui-control-height-sm)] px-1.5 text-xs font-semibold border border-[rgb(200,40,40)]/60 bg-[rgb(200,40,40)]/15 text-foreground hover:bg-[rgb(200,40,40)]/30 cursor-pointer transition-colors touch-manipulation"
              title={t.mapPanels.window?.closeAll || 'Close All'}
            >
              <Icon name="close" className="text-xs" />
              <span>{t.mapPanels.window?.closeAll || 'Close All'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={on_collapse_tray}
            className="h-[var(--ui-control-height-sm)] w-[var(--ui-control-height-sm)] inline-flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer touch-manipulation"
            title={t.mapmodes.collapse}
          >
            <Icon name="expand_more" className="text-sm" />
          </button>
        </div>
      </div>

      {/* Browser-Like Tab Strip (always visible whenever 1+ tabs are open) */}
      <div
        id="dataview-mobile-details-tabs"
        role="tablist"
        className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-border/60 shrink-0 custom-scrollbar"
      >
        {open_panels.map((arg0_panel, arg1_idx) => {
          let is_active = arg0_panel.id === active_panel.id
          let meta = tab_metas[arg1_idx]
          let show_src_suffix = Boolean(meta.sourceBadge && (name_counts.get(meta.name) || 0) > 1)
          let tab_title = show_src_suffix ? `${meta.name} · ${meta.sourceBadge}` : meta.name

          return (
            <div
              key={arg0_panel.id}
              ref={is_active ? active_tab_ref : undefined}
              role="tab"
              aria-selected={is_active}
              data-mobile-tab-id={arg0_panel.id}
              onClick={() => on_focus_panel(arg0_panel.id)}
              className={`flex items-center gap-1 h-[var(--ui-control-height)] px-2 border text-xs shrink-0 ${open_panels.length === 1 ? 'max-w-full' : 'max-w-[210px]'} cursor-pointer transition-colors touch-manipulation ${
                is_active
                  ? 'bg-[rgb(200,40,40)]/20 border-[rgb(200,40,40)] text-foreground font-semibold'
                  : 'bg-muted/25 border-border/60 text-muted-foreground hover:text-foreground'
              }`}
              title={tab_title}
            >
              <Icon name={meta.icon} className="text-xs shrink-0" />
              <span className="truncate">{tab_title}</span>
              <button
                type="button"
                onClick={(arg0_e) => {
                  arg0_e.stopPropagation()
                  on_close_panel(arg0_panel.id)
                }}
                data-mobile-tab-close={arg0_panel.id}
                className="ml-0.5 p-0.5 text-muted-foreground hover:text-foreground cursor-pointer shrink-0 touch-manipulation"
                title={t.mapPanels.window?.closeTab || 'Close tab'}
              >
                <Icon name="close" className="text-xs" />
              </button>
            </div>
          )
        })}
      </div>

      {/* Active Embedded Tab Body */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 custom-scrollbar">
        {active_panel.type === 'display_settings' && display_settings_ctx && (
          <div id="dataview-settings-drawer" data-mobile-display-settings="true" className="p-1">
            <MapDisplaySettingsContent
              {...display_settings_ctx}
              embedded={true}
            />
          </div>
        )}
        {active_panel.type === 'mapmode_settings' && mapmode_settings_ctx && (
          <div data-mobile-mapmode-settings={active_panel.settingsKey} className="p-1">
            <MapmodeSettingsContent
              context={mapmode_settings_ctx}
              settingsKey={active_panel.settingsKey}
            />
          </div>
        )}
        {active_panel.type === 'city' && (
          <CityDetailsPanel
            key={active_panel.id}
            bordersData={is_subadmin_borders_active ? null : borders_data}
            city={active_panel.cityPoint}
            cityKey={active_panel.cityKey}
            currentYear={timeline_year}
            embedded={true}
            fetchFullCityRecord={fetch_full_city_record}
            onClose={() => on_close_panel(active_panel.id)}
            onSelectCountry={on_select_country}
          />
        )}

        {active_panel.type === 'country' && (
          <HistoricalBorderDetailsPanel
            key={active_panel.id}
            cities={stadester_cities}
            countryStats={country_stats}
            currentYear={timeline_year}
            embedded={true}
            feature={active_panel.feature}
            hideDescription={border_hide_desc}
            isCalculatingStats={is_calculating_stats}
            onClearPolygon={on_clear_polygon}
            onClose={() => on_close_panel(active_panel.id)}
            onEditPolygon={on_edit_polygon}
            onJumpToYear={on_jump_to_year}
            onOpenAnalytics={on_open_analytics}
            onOpenRsnaPanel={on_open_rsna_panel}
            onSelectCity={on_select_city}
            propertyFields={border_prop_fields}
            raster={raster}
          />
        )}

        {active_panel.type === 'rsna' && (
          <RsnaTerritoryPanel
            key={active_panel.id}
            activeBucket={rsna_config?.bucket || 'J_NATIONAL_ACCOUNTS'}
            activeIndicator={rsna_config?.indicator || 'gdp_fy2000'}
            activeSource={rsna_config?.source || 'harmonised'}
            currentYear={timeline_year}
            embedded={true}
            initialBucket={active_panel.initialBucket}
            initialIndicator={active_panel.initialIndicator}
            onClose={() => on_close_panel(active_panel.id)}
            onMapIndicator={on_map_rsna_indicator}
            onOpenGlobalExplorer={on_open_global_rsna_explorer}
            onSelectTerritoryId={(arg0_tid, arg1_screen, arg2_label, arg3_source_label) => {
              if (on_open_rsna_panel)
                on_open_rsna_panel(arg0_tid, arg1_screen, arg2_label, arg3_source_label)
            }}
            territoryId={active_panel.territoryId}
          />
        )}
      </div>
    </div>
  )
}

export default MobileDetailsTabsTray
