/**
 * Draggable & resizable popout windows (desktop) and embedded tab bodies (mobile)
 * for individual mapmode appearance settings. Replaces inline settings panels
 * previously embedded inside `MapmodesTray`.
 *
 * @module core/ui/rightbar/mapmodes/mapmode_settings_popout
 */

import React, { useState } from 'react'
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
import { UI_LAYOUT } from '@framework/utils/ui_layout.ts'
import { readLocalStorageItem } from '@framework/utils/user_settings_storage.ts'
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

interface MapmodeSettingsPlacement {
  initialPos: { x: number; y: number } | null
  maxHeight: number
}

let MAPMODE_SETTINGS_DEFAULT_MAX_HEIGHT = 520
let MAPMODE_SETTINGS_DEFAULT_WIDTH = 352
let MAPMODE_SETTINGS_MIN_HEIGHT = 220
let MAPMODE_SETTINGS_MIN_WIDTH = 280


/**
 * Resolves the target default maximum height for a mapmode settings popout window,
 * matching the expanded `#dataview-mapmodes-tray` height (or its persisted/default
 * height when collapsed or unmounted), bounded by viewport height.
 *
 * @param {DOMRect | null} [arg0_tray_rect]
 *
 * @returns {number}
 */
function resolveMapmodesTrayMaxHeight (arg0_tray_rect?: DOMRect | null): number {
  //Convert from parameters
  let tray_rect = arg0_tray_rect

  //Declare local instance variables
  let target_h = MAPMODE_SETTINGS_DEFAULT_MAX_HEIGHT
  let vh = typeof window !== 'undefined' ? window.innerHeight : 800

  //Function body
  if (tray_rect && tray_rect.height >= 120) {
    target_h = Math.round(tray_rect.height)
  } else if (typeof document !== 'undefined') {
    let tray_el = document.getElementById('dataview-mapmodes-tray')
    let live_rect = tray_el ? tray_el.getBoundingClientRect() : null
    if (live_rect && live_rect.height >= 120) {
      target_h = Math.round(live_rect.height)
    } else {
      let saved = readLocalStorageItem('dataview_mapmodes_height')
      let parsed = saved ? parseInt(saved, 10) : NaN
      if (Number.isFinite(parsed))
        target_h = Math.max(260, Math.min(900, parsed))
    }
  }

  let viewport_cap = Math.max(MAPMODE_SETTINGS_MIN_HEIGHT, vh - UI_LAYOUT.margin*2)

  //Return statement
  return Math.max(MAPMODE_SETTINGS_MIN_HEIGHT, Math.min(target_h, viewport_cap))
}


/**
 * Computes initial desktop placement for a mapmode settings popout window.
 * When horizontal room exists beside the expanded Mapmodes tray, aligns the popout
 * flush with the top edge of `#dataview-mapmodes-tray` (tiling leftwards if another
 * settings popout already occupies the slot), matches the tray's height as the default
 * maximum height when room permits, and constrains height above any horizontally
 * overlapping timeline bar rather than shoving the popout awkwardly above the tray.
 *
 * @param {string} arg0_self_id
 * @param {number} arg1_sidebar_width
 * @param {number} arg2_cascade_index
 *
 * @returns {MapmodeSettingsPlacement}
 */
function computeMapmodeSettingsPlacement (
  arg0_self_id: string,
  arg1_sidebar_width: number,
  arg2_cascade_index: number
): MapmodeSettingsPlacement {
  //Convert from parameters
  let cascade_index = arg2_cascade_index
  let self_id = arg0_self_id
  let sidebar_width = arg1_sidebar_width

  //Guard clauses
  if (typeof window === 'undefined' || typeof document === 'undefined')
    return { initialPos: null, maxHeight: MAPMODE_SETTINGS_DEFAULT_MAX_HEIGHT }

  //Declare local instance variables
  let gap = UI_LAYOUT.gap
  let margin = UI_LAYOUT.margin
  let tray_el = document.getElementById('dataview-mapmodes-tray')
  let vh = window.innerHeight
  let vw = window.innerWidth
  let panel_w = Math.min(MAPMODE_SETTINGS_DEFAULT_WIDTH, Math.max(MAPMODE_SETTINGS_MIN_WIDTH, vw - 32))

  if (!tray_el)
    return { initialPos: null, maxHeight: resolveMapmodesTrayMaxHeight(null) }

  let tr = tray_el.getBoundingClientRect()
  let target_max_h = resolveMapmodesTrayMaxHeight(tr)
  if (tr.width <= 0 || tr.height < 120 || tr.left >= vw)
    return { initialPos: null, maxHeight: target_max_h }

  //Function body
  let tray_top = Math.max(margin, Math.round(tr.top))
  let left_bound = margin
  let sidebar_el = document.getElementById('dataview-sidebar-panel')
  if (sidebar_el) {
    let sr = sidebar_el.getBoundingClientRect()
    if (sr.width > 0 && sr.height > 0 && sr.right > 0 && sr.bottom > tray_top - gap)
      left_bound = Math.max(left_bound, Math.round(sr.right) + gap)
  } else if (sidebar_width > 0) {
    left_bound = Math.max(left_bound, margin + sidebar_width + gap)
  }

  let primary_x = Math.round(tr.left - panel_w - gap)
  if (primary_x < left_bound) {
    let above_avail_h = Math.round(tr.top) - gap - margin
    if (above_avail_h >= MAPMODE_SETTINGS_MIN_HEIGHT) {
      let above_max_h = Math.min(target_max_h, above_avail_h)
      let above_x = Math.max(margin, Math.min(vw - panel_w - margin, Math.round(tr.right - panel_w)))
      let above_y = Math.max(margin, Math.round(tr.top) - above_max_h - gap)
      return {
        initialPos: { x: above_x, y: above_y },
        maxHeight: above_max_h,
      }
    }
    return { initialPos: null, maxHeight: target_max_h }
  }

  let existing_rects: DOMRect[] = []
  let existing_nodes = document.querySelectorAll('[data-mapmode-settings-window]')
  for (let i = 0; i < existing_nodes.length; i++) {
    let popup_el = existing_nodes[i].closest('[data-floating-popup="true"]')
    if (popup_el && popup_el.id !== self_id) {
      let r = popup_el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0)
        existing_rects.push(r)
    }
  }

  let placed_tiled = false
  let target_x = primary_x
  let target_y = tray_top
  for (let i = 0; i < 8; i++) {
    let colliding = existing_rects.find(
      (arg0_r) =>
        target_x < arg0_r.right + 4 &&
        (target_x + panel_w) > arg0_r.left - 4 &&
        Math.abs(arg0_r.top - target_y) < 40
    )
    if (!colliding) {
      placed_tiled = true
      break
    }
    let next_x = Math.round(colliding.left - panel_w - gap)
    if (next_x < left_bound)
      break
    target_x = next_x
  }

  if (!placed_tiled) {
    let step_idx = existing_rects.length > 0 ? ((existing_rects.length - 1) % 6) + 1 : ((cascade_index % 6) + 1)
    let step = step_idx*28
    target_x = Math.max(left_bound, primary_x - step)
    target_y = tray_top + step
  }

  let bottom_limit = vh - margin
  let tl_el = document.getElementById('dataview-timelinebar-container')
  if (tl_el) {
    let tlr = tl_el.getBoundingClientRect()
    let overlaps_timeline = (
      tlr.width > 0 &&
      tlr.height > 0 &&
      target_x < tlr.right + 4 &&
      (target_x + panel_w) > tlr.left - 4
    )
    if (overlaps_timeline && tlr.top > margin + MAPMODE_SETTINGS_MIN_HEIGHT)
      bottom_limit = Math.min(bottom_limit, Math.round(tlr.top) - gap)
  }

  let available_h = bottom_limit - target_y
  let effective_max_h = target_max_h
  if (available_h >= MAPMODE_SETTINGS_MIN_HEIGHT) {
    effective_max_h = Math.min(target_max_h, available_h)
  } else {
    effective_max_h = Math.min(target_max_h, Math.max(MAPMODE_SETTINGS_MIN_HEIGHT, bottom_limit - margin))
    target_y = Math.max(margin, bottom_limit - effective_max_h)
  }

  //Return statement
  return {
    initialPos: { x: target_x, y: target_y },
    maxHeight: effective_max_h,
  }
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
  let popup_id = `dataview-mapmode-settings-${panel_id.replace(/[^A-Za-z0-9_-]/g, '_')}`
  let [initial_placement] = useState<MapmodeSettingsPlacement>(() => {
    if (anchor_pos && Number.isFinite(anchor_pos.x) && Number.isFinite(anchor_pos.y))
      return { initialPos: null, maxHeight: resolveMapmodesTrayMaxHeight(null) }
    return computeMapmodeSettingsPlacement(popup_id, sidebar_width ?? UI_LAYOUT.sidebarWidth, cascade_index)
  })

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
      id={popup_id}
      anchorPos={anchor_pos}
      cascadeIndex={cascade_index}
      defaultWidth={MAPMODE_SETTINGS_DEFAULT_WIDTH}
      focusPulse={focus_pulse}
      header={header}
      initialPos={initial_placement.initialPos}
      maxHeight={initial_placement.maxHeight}
      minHeight={MAPMODE_SETTINGS_MIN_HEIGHT}
      minWidth={MAPMODE_SETTINGS_MIN_WIDTH}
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
