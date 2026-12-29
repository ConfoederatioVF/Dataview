/**
 * Draggable & resizable popout windows (desktop) and embedded tab bodies (mobile)
 * for individual mapmode appearance settings. Replaces inline settings panels
 * previously embedded inside `MapmodesTray`.
 *
 * @module core/ui/rightbar/mapmodes/mapmode_settings_popout
 */

import React from 'react'
import { createPortal } from 'react-dom'
import type { CountryFeature, CountryStats } from '@framework/geopng/polygon_binning.ts'
import {
  resolveBorderLayerFromDataset,
  type CircleOverlayConfig,
  type HeightmapConfig,
  type HistoricalBordersConfig,
  type OverlayGraphConfig,
  type RasterLayerVisualState,
  type StadesterConfig,
} from '@framework/geopng/types.ts'
import { buildDefaultRasterVisualState, resolveLayerById } from '@framework/raster/use_multi_raster_pipeline.ts'
import type { ParsedDataLayer } from '@server/layer_parser'
import { DraggableInfoPopup } from '@ui/components/draggable_info_popup'
import { Icon } from '@ui/components/icon'
import { TooltipProvider } from '@ui/components/tooltip'
import { RasterVisualisationControls } from '@ui/leftbar/raster_visualisation_controls'
import type { RsnaConfig } from '@ui/map/use_rsna_layer'
import { useLocalisation } from '@localisation'
import { AtlasOverlaysSettings } from './atlas_overlays_settings'
import { CircleOverlaySettings } from './circle_overlay_settings'
import { CountryModeSettings } from './country_mode_settings'
import { HistoricalBordersSettings } from './historical_borders_settings'
import { OverlayGraphSettings } from './overlay_graph_settings'
import { RsnaSettings } from './rsna_settings'
import { SpikeMapSettings } from './spike_map_settings'
import { StadesterSettings } from './stadester_settings'

export type MapmodeSettingsKey =
  | 'atlas_overlays'
  | 'circle_sizing'
  | 'country_analysis'
  | 'historical_borders'
  | 'overlay_graph'
  | 'rsna'
  | 'spike_map'
  | 'stadester'
  | `raster:${string}`

export interface MapmodeSettingsContextProps {
  activeLayerId?: string | null
  allCountries: CountryFeature[]
  basemap?: string
  cameraTilt?: number
  circleOverlayConfig: CircleOverlayConfig
  countriesMode: boolean
  countryStats?: CountryStats | null
  heightmapConfig: HeightmapConfig
  historicalBordersConfig?: HistoricalBordersConfig
  isCalculatingStats?: boolean
  landOpacityByLayer?: Record<string, number>
  landSurfaceMode?: 'raster' | 'vector'
  layers?: Record<string, ParsedDataLayer>
  nonLandOpacityByLayer?: Record<string, number>
  onChangeLandOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeLandSurfaceMode?: (arg0_mode: 'raster' | 'vector') => void
  onChangeNonLandOpacity?: (arg0_layer_id: string, arg1_opacity: number) => void
  onChangeRsnaConfig?: React.Dispatch<React.SetStateAction<RsnaConfig>>
  onClearCountries: () => void
  onOpenOverlayGraphAppearance?: () => void
  onSetCameraTilt?: (arg0_tilt: number) => void
  onToggleCountriesMode?: (arg0_enabled: boolean) => void
  onToggleCountry: (arg0_country: CountryFeature) => void
  onToggleRsnaBrowser?: () => void
  onUpdateRasterVisualState?: (arg0_layer_id: string, arg1_patch: Partial<RasterLayerVisualState>) => void
  overlayGraphConfig?: OverlayGraphConfig
  primaryRasterVisualState?: RasterLayerVisualState
  rasterStates?: Record<string, RasterLayerVisualState>
  rsnaBrowserOpen?: boolean
  rsnaCatalog?: any | null
  rsnaConfig?: RsnaConfig
  rsnaSliceCount?: number
  rsnaSliceUnit?: string
  selectedCountries: CountryFeature[]
  setCircleOverlayConfig: React.Dispatch<React.SetStateAction<CircleOverlayConfig>>
  setHeightmapConfig: React.Dispatch<React.SetStateAction<HeightmapConfig>>
  setHistoricalBordersConfig?: React.Dispatch<React.SetStateAction<HistoricalBordersConfig>>
  setOverlayGraphConfig?: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
  setStadesterConfig?: React.Dispatch<React.SetStateAction<StadesterConfig>>
  stadesterCityCount?: number
  stadesterConfig?: StadesterConfig
}

export interface MapmodeSettingsContentProps {
  context: MapmodeSettingsContextProps
  settingsKey: MapmodeSettingsKey
}

export interface MapmodeSettingsPopoutWindowProps {
  anchorPos?: { x: number; y: number } | null
  cascadeIndex?: number
  context: MapmodeSettingsContextProps
  focusPulse?: number
  icon: string
  onClose: () => void
  onFocus: () => void
  panelId: string
  settingsKey: MapmodeSettingsKey
  sidebarWidth?: number
  title: string
  zIndex: number
}


/**
 * Renders the settings body for a single mapmode or active raster layer.
 * Used inside both desktop draggable popout windows and mobile browser-like tabs.
 *
 * @param {MapmodeSettingsContentProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let MapmodeSettingsContent: React.FC<MapmodeSettingsContentProps> = function (
  arg0_props: MapmodeSettingsContentProps
): React.ReactElement | null {
  //Convert from parameters
  let ctx = arg0_props.context
  let key = arg0_props.settingsKey

  //Declare local instance variables
  let { t } = useLocalisation()

  //Function body
  if (key === 'atlas_overlays' && ctx.historicalBordersConfig && ctx.setHistoricalBordersConfig) {
    return (
      <TooltipProvider delayDuration={150}>
        <AtlasOverlaysSettings
          config={ctx.historicalBordersConfig}
          onChangeConfig={ctx.setHistoricalBordersConfig}
        />
      </TooltipProvider>
    )
  }

  if (key === 'historical_borders' && ctx.historicalBordersConfig && ctx.setHistoricalBordersConfig) {
    let border_layer = resolveBorderLayerFromDataset(ctx.layers, ctx.historicalBordersConfig.dataset)
    return (
      <TooltipProvider delayDuration={150}>
        <HistoricalBordersSettings
          basemap={ctx.basemap}
          config={ctx.historicalBordersConfig}
          displayOptions={border_layer?.display_options || ctx.historicalBordersConfig.display_options}
          onChangeConfig={ctx.setHistoricalBordersConfig}
        />
      </TooltipProvider>
    )
  }

  if (key === 'stadester' && ctx.stadesterConfig && ctx.setStadesterConfig) {
    return (
      <TooltipProvider delayDuration={150}>
        <StadesterSettings
          cityCount={ctx.stadesterCityCount ?? 0}
          config={ctx.stadesterConfig}
          layer={ctx.layers?.stadester}
          onChangeConfig={ctx.setStadesterConfig}
        />
      </TooltipProvider>
    )
  }

  if (key === 'rsna' && ctx.rsnaConfig && ctx.onChangeRsnaConfig) {
    return (
      <TooltipProvider delayDuration={150}>
        <RsnaSettings
          catalog={ctx.rsnaCatalog ?? null}
          config={ctx.rsnaConfig}
          isBrowserOpen={ctx.rsnaBrowserOpen}
          onChangeConfig={ctx.onChangeRsnaConfig}
          onToggleBrowser={ctx.onToggleRsnaBrowser}
          sliceCount={ctx.rsnaSliceCount}
          sliceUnit={ctx.rsnaSliceUnit}
        />
      </TooltipProvider>
    )
  }

  if (key === 'country_analysis') {
    return (
      <TooltipProvider delayDuration={150}>
        <CountryModeSettings
          allCountries={ctx.allCountries}
          countriesMode={ctx.countriesMode}
          countryStats={ctx.countryStats}
          isCalculatingStats={ctx.isCalculatingStats}
          onClearCountries={ctx.onClearCountries}
          onToggleCountriesMode={ctx.onToggleCountriesMode}
          onToggleCountry={ctx.onToggleCountry}
          selectedCountries={ctx.selectedCountries}
        />
      </TooltipProvider>
    )
  }

  if (key === 'spike_map') {
    return (
      <TooltipProvider delayDuration={150}>
        <SpikeMapSettings
          cameraTilt={ctx.cameraTilt}
          heightmapConfig={ctx.heightmapConfig}
          onSetCameraTilt={ctx.onSetCameraTilt}
          setHeightmapConfig={ctx.setHeightmapConfig}
        />
      </TooltipProvider>
    )
  }

  if (key === 'circle_sizing') {
    return (
      <TooltipProvider delayDuration={150}>
        <CircleOverlaySettings
          circleOverlayConfig={ctx.circleOverlayConfig}
          setCircleOverlayConfig={ctx.setCircleOverlayConfig}
        />
      </TooltipProvider>
    )
  }

  if (key === 'overlay_graph' && ctx.overlayGraphConfig && ctx.setOverlayGraphConfig) {
    return (
      <TooltipProvider delayDuration={150}>
        <OverlayGraphSettings
          onOpenAppearance={() => {
            if (ctx.onOpenOverlayGraphAppearance)
              ctx.onOpenOverlayGraphAppearance()
          }}
          overlayGraphConfig={ctx.overlayGraphConfig}
          setOverlayGraphConfig={ctx.setOverlayGraphConfig}
        />
      </TooltipProvider>
    )
  }

  if (key.startsWith('raster:')) {
    let rid = key.slice('raster:'.length)
    let layer_obj = ctx.layers ? resolveLayerById(ctx.layers, rid) : null
    let is_primary = rid === ctx.activeLayerId
    let fallback_state = layer_obj
      ? buildDefaultRasterVisualState(layer_obj, t.hollinger?.categoryUnit || 'classes', 0.85)
      : null
    let st: RasterLayerVisualState | null = (is_primary && ctx.primaryRasterVisualState)
      ? ctx.primaryRasterVisualState
      : (ctx.rasterStates?.[rid] || fallback_state)

    if (!st || !ctx.onUpdateRasterVisualState)
      return null

    let is_cat = Boolean(
      layer_obj?.legend?.type === 'categorical' ||
      layer_obj?.legend?.type === 'land_surface_triphase'
    )
    let update = (arg0_patch: Partial<RasterLayerVisualState>) => {
      ctx.onUpdateRasterVisualState!(rid, arg0_patch)
    }

    return (
      <TooltipProvider delayDuration={150}>
        <RasterVisualisationControls
          absoluteBreaks={st.absoluteBreaks}
          boundsMode={st.boundsMode}
          clipMax={st.clipMax}
          colorPalette={st.colorPalette}
          invertPalette={st.invertPalette}
          isCategorical={is_cat}
          landOpacity={ctx.landOpacityByLayer?.[rid] ?? st.landOpacity ?? 1.0}
          landSurfaceMode={ctx.landSurfaceMode}
          layer={layer_obj}
          legendOpacity={st.legendOpacity}
          legendSubtitle={st.legendSubtitle}
          legendTitle={st.legendTitle}
          logSigma={st.logSigma}
          maxValOverride={st.maxValOverride}
          minValOverride={st.minValOverride}
          nonLandOpacity={ctx.nonLandOpacityByLayer?.[rid] ?? st.nonLandOpacity ?? layer_obj?.non_land_opacity ?? 1.0}
          onChangeLandOpacity={ctx.onChangeLandOpacity ? (arg0_o) => ctx.onChangeLandOpacity!(rid, arg0_o) : undefined}
          onChangeLandSurfaceMode={ctx.onChangeLandSurfaceMode}
          onChangeNonLandOpacity={ctx.onChangeNonLandOpacity ? (arg0_o) => ctx.onChangeNonLandOpacity!(rid, arg0_o) : undefined}
          opacity={st.opacity}
          percentileList={st.percentileList}
          scaleType={st.scaleType}
          setAbsoluteBreaks={(arg0_p) => update({ absoluteBreaks: arg0_p })}
          setBoundsMode={(arg0_b) => update({ boundsMode: arg0_b })}
          setClipMax={(arg0_c) => update({ clipMax: arg0_c })}
          setColorPalette={(arg0_p) => update({ colorPalette: arg0_p })}
          setInvertPalette={(arg0_inv) => update({ invertPalette: arg0_inv })}
          setLegendOpacity={(arg0_o) => update({ legendOpacity: arg0_o })}
          setLegendSubtitle={(arg0_s) => update({ legendSubtitle: arg0_s })}
          setLegendTitle={(arg0_title) => update({ legendTitle: arg0_title })}
          setLogSigma={(arg0_sig) => update({ logSigma: arg0_sig })}
          setMaxValOverride={(arg0_v) => update({ maxValOverride: arg0_v })}
          setMinValOverride={(arg0_v) => update({ minValOverride: arg0_v })}
          setOpacity={(arg0_o) => update({ opacity: arg0_o })}
          setPercentileList={(arg0_p) => update({ percentileList: arg0_p })}
          setScaleType={(arg0_st) => update({ scaleType: arg0_st })}
          t={t}
        />
      </TooltipProvider>
    )
  }

  //Return statement
  return null
}


/**
 * Desktop draggable + resizable floating popout window for an individual mapmode's appearance settings.
 *
 * @param {MapmodeSettingsPopoutWindowProps} arg0_props
 *
 * @returns {React.ReactPortal | null}
 */
export let MapmodeSettingsPopoutWindow: React.FC<MapmodeSettingsPopoutWindowProps> = function (
  arg0_props: MapmodeSettingsPopoutWindowProps
): React.ReactPortal | null {
  //Convert from parameters
  let anchor_pos = arg0_props.anchorPos
  let cascade_index = arg0_props.cascadeIndex ?? 0
  let context = arg0_props.context
  let focus_pulse = arg0_props.focusPulse ?? 0
  let icon = arg0_props.icon
  let on_close = arg0_props.onClose
  let on_focus = arg0_props.onFocus
  let panel_id = arg0_props.panelId
  let settings_key = arg0_props.settingsKey
  let sidebar_width = arg0_props.sidebarWidth
  let title = arg0_props.title
  let z_index = arg0_props.zIndex

  //Declare local instance variables
  let { t } = useLocalisation()
  let close_label = t.infoPanel.closeWindow || t.settings.close || 'Close'

  //Guard clauses
  if (typeof document === 'undefined')
    return null

  let header = (
    <div
      onContextMenu={(arg0_e) => arg0_e.stopPropagation()}
      className="flex items-center justify-between gap-2 px-2.5 py-2 border-b border-border bg-card/95 shrink-0"
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <Icon name={icon} size={15} className="text-primary shrink-0" />
        <span className="font-bold text-foreground text-sm tracking-tight truncate">
          {title}
        </span>
      </div>
      <button
        type="button"
        data-mapmode-settings-close={settings_key}
        onMouseDown={(arg0_e) => arg0_e.stopPropagation()}
        onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
        onClick={on_close}
        title={close_label}
        aria-label={close_label}
        className="flex items-center justify-center h-[var(--ui-control-height)] w-[var(--ui-control-height)] text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer shrink-0"
      >
        <Icon name="close" className="text-sm" />
      </button>
    </div>
  )

  let popup = (
    <DraggableInfoPopup
      id={`dataview-mapmode-settings-${panel_id.replace(/[^A-Za-z0-9_-]/g, '_')}`}
      anchorPos={anchor_pos}
      cascadeIndex={cascade_index}
      defaultWidth={352}
      focusPulse={focus_pulse}
      header={header}
      maxHeight={460}
      minHeight={220}
      minWidth={280}
      onFocus={on_focus}
      resizable={true}
      sidebarWidth={sidebar_width}
      zIndex={z_index}
    >
      <div
        data-mapmode-settings-window={settings_key}
        className="flex-1 min-h-0 overflow-y-auto p-2.5 custom-scrollbar"
      >
        <MapmodeSettingsContent
          context={context}
          settingsKey={settings_key}
        />
      </div>
    </DraggableInfoPopup>
  )

  //Return statement
  return createPortal(popup, document.body)
}

export default MapmodeSettingsPopoutWindow
