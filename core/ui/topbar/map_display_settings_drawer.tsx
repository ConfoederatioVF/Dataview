/**
 * Map Display Settings flyout drawer opened from the top-right Settings button
 * or the mobile Settings navigation tab.
 *
 * @module core/ui/topbar/map_display_settings_drawer
 */

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MAP_CONFIG } from '@common'
import type { ProjectionType } from '@framework/geopng/types.ts'
import {
  setTopRightFlyoutDocked,
  UI_LAYOUT,
  useTopRightFlyoutRail,
} from '@framework/utils/ui_layout'
import { useUiSurfaceZ } from '@framework/utils/ui_surface_z.ts'
import {
  readLocalStorageItem,
  removeLocalStorageItem,
  writeLocalStorageItem,
} from '@framework/utils/user_settings_storage.ts'
import { useLocalisation, type SupportedLocale } from '@localisation'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui/components/select'
import { MapSettingsIoRow } from './map_settings_io_row'

export interface MapDisplaySettingsContentProps {
  basemap: string
  embedded?: boolean
  legendPosition: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right'
  lightMode: boolean
  onChangeLegendPosition?: (arg0_pos: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right') => void
  onExportSettings?: () => boolean
  onImportSettings?: (arg0_raw_json: string) => { error?: string; ok: boolean }
  onResetDefaults?: () => void
  onSetLightMode?: (arg0_light: boolean) => void
  onToggleLightMode?: () => void
  onToggleTooltips?: () => void
  projection: ProjectionType
  setBasemap: (arg0_id: string) => void
  setProjection: (arg0_p: ProjectionType) => void
  setShowGraticule: React.Dispatch<React.SetStateAction<boolean>>
  showGraticule: boolean
  showTooltips: boolean
}

export interface MapDisplaySettingsDrawerProps extends MapDisplaySettingsContentProps {
  isMobile: boolean
  isOpen: boolean
  onClose: () => void
  topRightClearance: number
}


let DEFAULT_SETTINGS_DRAWER_HEIGHT_REM = 26
let SETTINGS_DRAWER_HEIGHT_STORAGE_KEY = 'dataview_settings_drawer_height_rem'


/**
 * Reads the persisted settings drawer max-height in `rem`, falling back to `26rem`
 * (the exact distance from the drawer top to the divider before Graticules).
 *
 * @returns {number}
 */
function readSavedSettingsDrawerHeightRem (): number {
  let saved = readLocalStorageItem(SETTINGS_DRAWER_HEIGHT_STORAGE_KEY)
  let parsed = saved ? parseFloat(saved) : NaN

  //Return statement
  return Number.isFinite(parsed)
    ? Math.max(12.5, Math.min(80, parsed))
    : DEFAULT_SETTINGS_DRAWER_HEIGHT_REM
}


/**
 * Renders the Map Display Settings controls body (basemap, language, legend position,
 * projection, theme, graticules, tooltips, and JSON import/export/reset). Shared by
 * both the desktop flyout drawer and the mobile tab docked inside `MapmodesTray`.
 *
 * @param {MapDisplaySettingsContentProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let MapDisplaySettingsContent: React.FC<MapDisplaySettingsContentProps> = function (
  arg0_props: MapDisplaySettingsContentProps
): React.ReactElement {
  //Convert from parameters
  let basemap = arg0_props.basemap
  let embedded = Boolean(arg0_props.embedded)
  let legend_position = arg0_props.legendPosition
  let light_mode = arg0_props.lightMode
  let on_change_legend_position = arg0_props.onChangeLegendPosition
  let on_export_settings = arg0_props.onExportSettings
  let on_import_settings = arg0_props.onImportSettings
  let on_reset_defaults = arg0_props.onResetDefaults
  let on_set_light_mode = arg0_props.onSetLightMode
  let on_toggle_light_mode = arg0_props.onToggleLightMode
  let on_toggle_tooltips = arg0_props.onToggleTooltips
  let projection = arg0_props.projection
  let set_basemap = arg0_props.setBasemap
  let set_projection = arg0_props.setProjection
  let set_show_graticule = arg0_props.setShowGraticule
  let show_graticule = arg0_props.showGraticule
  let show_tooltips = arg0_props.showTooltips

  //Declare local instance variables
  let { locale, setLocale, t } = useLocalisation()
  let label_text_class = embedded ? 'text-xs' : 'text-[var(--body-font-size)]'

  //Function body
  let handle_reset_defaults = on_reset_defaults
    ? () => {
        removeLocalStorageItem(SETTINGS_DRAWER_HEIGHT_STORAGE_KEY)
        on_reset_defaults()
      }
    : undefined

  //Return statement
  return (
    <div
      data-settings-drawer-body="true"
      className={embedded
        ? 'space-y-2.5 text-xs text-card-foreground font-sans'
        : 'flex-1 min-h-0 overflow-y-auto custom-scrollbar p-[var(--padding)] space-y-[var(--padding)]'
      }
    >
      {/* Basemap Layer */}
      <div className="space-y-1.5">
        <span className={`${label_text_class} font-bold text-foreground flex items-center gap-1.5`}>
          <span>{t.settings.basemapLayer}</span>
        </span>
        <Select value={basemap} onValueChange={(arg0_val) => set_basemap(arg0_val)}>
          <SelectTrigger className={`w-full rounded-none h-8 ${label_text_class} bg-background/80 border border-border`}>
            <SelectValue placeholder={t.settings.basemapLayer} />
          </SelectTrigger>
          <SelectContent className="rounded-none border border-border bg-card">
            {MAP_CONFIG.basemapLayers.map((arg0_item: { id: string; label: string }) => {
              let basemap_label = (t.settings.basemaps as Record<string, string> | undefined)?.[arg0_item.id] || arg0_item.label
              return (
                <SelectItem key={arg0_item.id} value={arg0_item.id}>
                  {basemap_label}
                </SelectItem>
              )
            })}
          </SelectContent>
        </Select>
      </div>

      {/* Language Selector (Endonymic Select) */}
      <div className="space-y-1.5">
        <span className={`${label_text_class} font-bold text-foreground flex items-center gap-1.5`}>
          <span>{t.settings.language}</span>
        </span>
        <Select value={locale} onValueChange={(arg0_val) => setLocale(arg0_val as SupportedLocale)}>
          <SelectTrigger className={`w-full rounded-none h-8 ${label_text_class} bg-background/80 border border-border`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="rounded-none border border-border bg-card">
            <SelectItem value="en-GB">English (EN-GB)</SelectItem>
            <SelectItem value="fr">Français</SelectItem>
            <SelectItem value="de">Deutsch</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Legend / Colourbar Position */}
      <div className="space-y-1.5">
        <span className={`${label_text_class} font-bold text-foreground`}>{t.settings.colourbarPosition}</span>
        <div className="grid grid-cols-3 gap-1 bg-background/60 p-[var(--cell-padding)] rounded-none border border-border">
          {[
            { id: 'top-left', label: t.settings.positions.topLeft },
            { id: 'top-center', label: t.settings.positions.topCenter },
            { id: 'top-right', label: t.settings.positions.topRight },
            { id: 'bottom-left', label: t.settings.positions.bottomLeft },
            { id: 'bottom-center', label: t.settings.positions.bottomCenter },
            { id: 'bottom-right', label: t.settings.positions.bottomRight },
          ].map((arg0_pos) => (
            <button
              key={arg0_pos.id}
              type="button"
              onClick={() => on_change_legend_position && on_change_legend_position(arg0_pos.id as any)}
              className={`px-1.5 py-1 rounded-none text-[10px] font-medium transition-colors cursor-pointer text-center ${legend_position === arg0_pos.id
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground'
                }`}
            >
              {arg0_pos.label}
            </button>
          ))}
        </div>
      </div>

      {/* Projection Mode */}
      <div className="space-y-1.5">
        <span className={`${label_text_class} font-bold text-foreground flex items-center gap-1.5`}>
          <span>{t.settings.projectionMode}</span>
        </span>
        <Select value={projection} onValueChange={(arg0_val) => set_projection(arg0_val as ProjectionType)}>
          <SelectTrigger className={`w-full rounded-none h-8 ${label_text_class} bg-background/80 border border-border`}>
            <SelectValue placeholder={t.settings.projectionMode} />
          </SelectTrigger>
          <SelectContent className="rounded-none border border-border bg-card">
            <SelectItem value="Mercator">{t.settings.projections.mercator}</SelectItem>
            <SelectItem value="Equirectangular">{t.settings.projections.equirectangular}</SelectItem>
            <SelectItem value="Globe">{t.settings.projections.globe}</SelectItem>
            <SelectItem value="EqualEarth">{t.settings.projections.equalEarth}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Theme */}
      {(on_set_light_mode || on_toggle_light_mode) && (
        <div className="space-y-1.5">
          <span className={`${label_text_class} font-bold text-foreground flex items-center gap-1.5`}>
            <span>{t.settings.theme || 'Theme'}</span>
          </span>
          <Select
            value={light_mode ? 'light' : 'dark'}
            onValueChange={(arg0_val) => {
              let wants_light = arg0_val === 'light'
              if (on_set_light_mode)
                on_set_light_mode(wants_light)
              else if (wants_light !== light_mode && on_toggle_light_mode)
                on_toggle_light_mode()
            }}
          >
            <SelectTrigger
              id="dataview-theme-select"
              className={`w-full rounded-none h-8 ${label_text_class} bg-background/80 border border-border`}
            >
              <SelectValue placeholder={t.settings.theme || 'Theme'} />
            </SelectTrigger>
            <SelectContent className="rounded-none border border-border bg-card">
              <SelectItem value="dark">{t.settings.themes?.dark || 'Dark Mode'}</SelectItem>
              <SelectItem value="light">{t.settings.themes?.light || 'Light Mode'}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Graticule Grid Lines */}
      <div className="space-y-1.5 pt-1 border-t border-border">
        <div className="flex items-center justify-between">
          <span className={`${label_text_class} font-bold text-foreground flex items-center gap-1.5`}>
            <span>{t.settings.graticules || t.hud.graticule}</span>
          </span>
          <button
            type="button"
            onClick={() => set_show_graticule(!show_graticule)}
            className={`px-2 py-0.5 rounded-none text-[10px] font-bold cursor-pointer transition-colors ${show_graticule
              ? 'bg-[var(--toggled-on-colour)] text-white hover:brightness-110 shadow-xs'
              : 'bg-muted text-muted-foreground hover:text-foreground'
              }`}
          >
            {show_graticule ? t.settings.enabled : t.settings.disabled}
          </button>
        </div>
        <span className="text-[10px] text-muted-foreground block leading-normal">
          {t.settings.graticulesDesc || t.hud.graticule}
        </span>
      </div>

      {/* On-Map Inspection Tooltips */}
      <div className="space-y-1.5 pt-1 border-t border-border">
        <div className="flex items-center justify-between">
          <span className={`${label_text_class} font-bold text-foreground flex items-center gap-1.5`}>
            <span>{t.settings.tooltips || t.hud.tooltips}</span>
          </span>
          <button
            type="button"
            onClick={on_toggle_tooltips}
            className={`px-2 py-0.5 rounded-none text-[10px] font-bold cursor-pointer transition-colors ${show_tooltips
              ? 'bg-[var(--toggled-on-colour)] text-white hover:brightness-110 shadow-xs'
              : 'bg-muted text-muted-foreground hover:text-foreground'
              }`}
          >
            {show_tooltips ? t.settings.enabled : t.settings.disabled}
          </button>
        </div>
        <span className="text-[10px] text-muted-foreground block leading-normal">
          {t.settings.tooltipsDesc || (t.hud.hideTooltips || 'Disable Tooltips')}
        </span>
      </div>

      {/* Import/Export Settings & Reset Default */}
      {(on_import_settings || on_export_settings || handle_reset_defaults) && (
        <div className="pt-2 border-t border-border space-y-1.5">
          {(on_import_settings || on_export_settings) && (
            <MapSettingsIoRow
              onExportSettings={on_export_settings}
              onImportSettings={on_import_settings}
            />
          )}
          {handle_reset_defaults && (
            <Button
              id="dataview-reset-defaults-btn"
              type="button"
              variant="outline"
              onClick={handle_reset_defaults}
              className={`w-full h-8 rounded-none border-border bg-background/80 hover:bg-muted ${label_text_class} text-foreground gap-1.5`}
            >
              <Icon name="restart_alt" />
              <span>{t.settings.resetDefault || 'Reset Default'}</span>
            </Button>
          )}
        </div>
      )}
    </div>
  )
}


/**
 * Renders the desktop Map Display Settings flyout drawer (on mobile, display settings
 * dock inside `MapmodesTray` via `MobileDetailsTabsTray` instead of popping out).
 *
 * @param {MapDisplaySettingsDrawerProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let MapDisplaySettingsDrawer: React.FC<MapDisplaySettingsDrawerProps> = function (
  arg0_props: MapDisplaySettingsDrawerProps
): React.ReactElement | null {
  //Convert from parameters
  let basemap = arg0_props.basemap
  let is_mobile = arg0_props.isMobile
  let is_open = arg0_props.isOpen
  let legend_position = arg0_props.legendPosition
  let light_mode = arg0_props.lightMode
  let on_change_legend_position = arg0_props.onChangeLegendPosition
  let on_close = arg0_props.onClose
  let on_export_settings = arg0_props.onExportSettings
  let on_import_settings = arg0_props.onImportSettings
  let on_reset_defaults = arg0_props.onResetDefaults
  let on_set_light_mode = arg0_props.onSetLightMode
  let on_toggle_light_mode = arg0_props.onToggleLightMode
  let on_toggle_tooltips = arg0_props.onToggleTooltips
  let projection = arg0_props.projection
  let set_basemap = arg0_props.setBasemap
  let set_projection = arg0_props.setProjection
  let set_show_graticule = arg0_props.setShowGraticule
  let show_graticule = arg0_props.showGraticule
  let show_tooltips = arg0_props.showTooltips
  let top_right_clearance = arg0_props.topRightClearance

  //Declare local instance variables
  let [drawer_height_rem, set_drawer_height_rem] = useState<number>(() => readSavedSettingsDrawerHeightRem())
  let drawer_ref = useRef<HTMLDivElement | null>(null)
  let is_docked_in_rail = Boolean(is_open && !is_mobile)
  let rail = useTopRightFlyoutRail()
  let settings_surface = useUiSurfaceZ('settings', 35, { isOpen: is_docked_in_rail })
  let { t } = useLocalisation()
  let [viewport_w, set_viewport_w] = useState<number>(() => (typeof window !== 'undefined' ? window.innerWidth : 1280))

  //Synchronise docked presence in the horizontal top-right flyout rail before paint
  useLayoutEffect(() => {
    setTopRightFlyoutDocked('settings', is_docked_in_rail, UI_LAYOUT.settingsDrawerWidth)
  }, [is_docked_in_rail])

  //Ensure rail slot is always released if the component unmounts
  useLayoutEffect(() => {
    return () => {
      setTopRightFlyoutDocked('settings', false)
    }
  }, [])

  //Keep displaced drawer safely clamped within narrow desktop viewports on resize
  useEffect(() => {
    if (!is_docked_in_rail || typeof window === 'undefined')
      return
    let handle_resize = () => set_viewport_w(window.innerWidth)
    handle_resize()
    window.addEventListener('resize', handle_resize)
    return () => window.removeEventListener('resize', handle_resize)
  }, [is_docked_in_rail])

  //Guard clauses
  if (!is_open || is_mobile)
    return null

  //Function body
  let effective_right = Math.max(
    UI_LAYOUT.settingsDrawerRight,
    Math.min(
      rail.settingsRight,
      Math.max(UI_LAYOUT.settingsDrawerRight, viewport_w - UI_LAYOUT.settingsDrawerWidth - UI_LAYOUT.margin)
    )
  )
  let handle_resize_bottom = function (arg0_e: React.MouseEvent) {
    arg0_e.preventDefault()
    arg0_e.stopPropagation()
    let drawer_el = drawer_ref.current
    let root_px = (typeof document !== 'undefined' ? parseFloat(getComputedStyle(document.documentElement).fontSize) : 16) || 16
    let start_h = drawer_el ? drawer_el.getBoundingClientRect().height : drawer_height_rem*root_px
    let start_y = arg0_e.clientY

    let on_mouse_move = function (arg0_move_e: MouseEvent) {
      let delta_y = arg0_move_e.clientY - start_y
      let max_h_px = Math.max(240, window.innerHeight - top_right_clearance - 24)
      let next_h_px = Math.max(200, Math.min(max_h_px, start_h + delta_y))
      let next_rem = Math.round((next_h_px/root_px)*100)/100
      set_drawer_height_rem(next_rem)
      writeLocalStorageItem(SETTINGS_DRAWER_HEIGHT_STORAGE_KEY, String(next_rem))
    }

    let on_mouse_up = function () {
      window.removeEventListener('mousemove', on_mouse_move)
      window.removeEventListener('mouseup', on_mouse_up)
    }

    window.addEventListener('mousemove', on_mouse_move)
    window.addEventListener('mouseup', on_mouse_up)
  }

  let handle_import_settings = on_import_settings
    ? (arg0_raw_json: string) => {
        let result = on_import_settings(arg0_raw_json)
        if (result.ok)
          set_drawer_height_rem(readSavedSettingsDrawerHeightRem())
        return result
      }
    : undefined

  let handle_reset_defaults = on_reset_defaults
    ? () => {
        set_drawer_height_rem(DEFAULT_SETTINGS_DRAWER_HEIGHT_REM)
        removeLocalStorageItem(SETTINGS_DRAWER_HEIGHT_STORAGE_KEY)
        on_reset_defaults()
      }
    : undefined

  //Return statement
  return (
    <div
      ref={drawer_ref}
      id="dataview-settings-drawer"
      onMouseDownCapture={settings_surface.bringToFront}
      onPointerDownCapture={settings_surface.bringToFront}
      style={{
        maxHeight: `min(${drawer_height_rem}rem, calc(100dvh - ${top_right_clearance + 24}px))`,
        right: `${effective_right}px`,
        top: `${top_right_clearance}px`,
        width: `${UI_LAYOUT.settingsDrawerWidth}px`,
        zIndex: settings_surface.zIndex,
      }}
      className={`absolute flex flex-col bg-card border border-border rounded-none shadow-2xl text-[var(--body-font-size)] text-card-foreground font-sans overflow-hidden ${rail.isResizing ? '' : 'transition-[right] duration-150 ease-out'}`}
    >
      <div className="flex items-center justify-between px-[var(--padding)] pt-[var(--padding)] pb-1.5 border-b border-border shrink-0">
        <span className="text-[var(--body-font-size)] font-bold text-foreground flex items-center gap-1.5">
          <Icon name="settings" />
          <span>{t.settings.title}</span>
        </span>
        <button
          type="button"
          onClick={on_close}
          className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer flex items-center justify-center"
          title={t.settings.close}
          aria-label={t.settings.close}
        >
          <Icon name="close" size="1.2rem" />
        </button>
      </div>

      <MapDisplaySettingsContent
        basemap={basemap}
        legendPosition={legend_position}
        lightMode={light_mode}
        onChangeLegendPosition={on_change_legend_position}
        onExportSettings={on_export_settings}
        onImportSettings={handle_import_settings}
        onResetDefaults={handle_reset_defaults}
        onSetLightMode={on_set_light_mode}
        onToggleLightMode={on_toggle_light_mode}
        onToggleTooltips={on_toggle_tooltips}
        projection={projection}
        setBasemap={set_basemap}
        setProjection={set_projection}
        setShowGraticule={set_show_graticule}
        showGraticule={show_graticule}
        showTooltips={show_tooltips}
      />

      {/* Bottom Edge Resize Handle (Desktop, matching MapmodesTray) */}
      <div
        data-settings-drawer-resize-bottom="true"
        onMouseDown={handle_resize_bottom}
        className="absolute left-0 right-0 bottom-0 h-2 cursor-ns-resize hover:bg-primary/40 active:bg-primary z-30 transition-colors"
        title="Drag bottom edge to resize height"
      />
    </div>
  )
}

export default MapDisplaySettingsDrawer
