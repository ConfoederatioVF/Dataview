/**
 * Floating draggable Appearance panel opened by right-clicking the transparent Overlay Graph
 * (or from the Analysis settings tray). Controls colours, typography, line/bar styling,
 * border dataset (De facto / De jure), Top-N counts, and position locking.
 *
 * @module core/ui/map/overlay_graph_appearance_panel
 */

import React, { useEffect, useRef, useState } from 'react'
import { OVERLAY_GRAPH_CONFIG } from '@common'
import {
  DEFAULT_OVERLAY_GRAPH_APPEARANCE,
  DEFAULT_OVERLAY_GRAPH_CONFIG,
  type OverlayGraphAppearanceConfig,
  type OverlayGraphBorderMode,
  type OverlayGraphConfig,
  type OverlayGraphGiniSortMode,
  type OverlayGraphScaleMode,
  type OverlayGraphStrokeColourMode,
  type OverlayGraphTimeWindow,
} from '@framework/geopng/types.ts'
import { Icon } from '@ui/components/icon'
import { NumberInput } from '@ui/components/number_input'
import { Slider } from '@ui/components/slider'
import { Switch } from '@ui/components/switch'
import { useLocalisation } from '@localisation'

export interface OverlayGraphAppearancePanelProps {
  anchor: { x: number; y: number }
  config: OverlayGraphConfig
  onClose: () => void
  setConfig: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
}

let PANEL_WIDTH = 324
let PANEL_MAX_EST_HEIGHT = 560
let TIME_WINDOW_OPTIONS: OverlayGraphTimeWindow[] = ['auto', '50', '100', '250', '500', 'all']


/**
 * Compact colour swatch row with optional Auto theme toggle and native hex picker.
 *
 * @param {any} arg0_props
 *
 * @returns {React.ReactElement}
 */
function ColourPickerRow (arg0_props: {
  allowAuto?: boolean
  autoLabel: string
  label: string
  onChange: (arg0_hex: string) => void
  value: string
}): React.ReactElement {
  //Convert from parameters
  let allow_auto = Boolean(arg0_props.allowAuto)
  let auto_label = arg0_props.autoLabel
  let label = arg0_props.label
  let on_change = arg0_props.onChange
  let value = arg0_props.value

  //Declare local instance variables
  let is_auto = value === 'auto'
  let picker_hex = /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#ffffff'
  let presets = OVERLAY_GRAPH_CONFIG.colourPresets

  //Return statement
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[var(--body-font-size)]">
        <span className="text-muted-foreground">{label}</span>
        <span className="text-foreground/80 font-medium text-xs uppercase">
          {is_auto ? auto_label : picker_hex}
        </span>
      </div>
      <div className="flex items-center gap-1 flex-wrap">
        {allow_auto && (
          <button
            type="button"
            onClick={() => on_change('auto')}
            className={`h-6 px-1.5 text-[11px] font-medium border rounded-none cursor-pointer transition-colors ${
              is_auto
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-background hover:bg-muted text-muted-foreground border-foreground/25'
            }`}
          >
            {auto_label}
          </button>
        )}
        {presets.map((arg0_p) => {
          let active = !is_auto && picker_hex.toLowerCase() === arg0_p.hex.toLowerCase()
          return (
            <button
              key={arg0_p.hex}
              type="button"
              title={arg0_p.hex}
              onClick={() => on_change(arg0_p.hex)}
              className={`w-5 h-5 border rounded-none cursor-pointer shrink-0 transition-opacity ${
                active ? 'border-primary ring-1 ring-primary' : 'border-foreground/30 hover:opacity-85'
              }`}
              style={{ backgroundColor: arg0_p.hex }}
            />
          )
        })}
        <label className="relative w-5 h-5 border border-foreground/30 cursor-pointer shrink-0 flex items-center justify-center bg-card hover:bg-muted">
          <Icon name="colorize" className="text-[12px] text-foreground pointer-events-none" />
          <input
            type="color"
            value={picker_hex}
            onChange={(arg0_e) => on_change(arg0_e.target.value)}
            className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
          />
        </label>
      </div>
    </div>
  )
}


/**
 * Floating Appearance settings panel for customising Overlay Graph visuals, counts, borders, and lock state.
 *
 * @param {OverlayGraphAppearancePanelProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let OverlayGraphAppearancePanel: React.FC<OverlayGraphAppearancePanelProps> = function (arg0_props) {
  //Convert from parameters
  let anchor = arg0_props.anchor
  let config = arg0_props.config
  let on_close = arg0_props.onClose
  let set_config = arg0_props.setConfig

  //Declare local instance variables
  let drag_state_ref = useRef<{ ox: number; oy: number; px: number; py: number } | null>(null)
  let { format, t } = useLocalisation()
  let og_t = t.overlayGraph!
  let panel_ref = useRef<HTMLDivElement>(null)
  let [pos, set_pos] = useState<{ x: number; y: number }>(() => {
    let vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    let vh = typeof window !== 'undefined' ? window.innerHeight : 720
    return {
      x: Math.max(12, Math.min(vw - PANEL_WIDTH - 12, anchor.x)),
      y: Math.max(12, Math.min(vh - Math.min(PANEL_MAX_EST_HEIGHT, vh - 24) - 12, anchor.y)),
    }
  })

  //Function body
  useEffect(() => {
    let vw = window.innerWidth
    let vh = window.innerHeight
    let actual_h = panel_ref.current?.offsetHeight || PANEL_MAX_EST_HEIGHT
    set_pos({
      x: Math.max(12, Math.min(vw - PANEL_WIDTH - 12, anchor.x)),
      y: Math.max(12, Math.min(vh - Math.min(actual_h, vh - 24) - 12, anchor.y)),
    })
  }, [anchor.x, anchor.y])

  useEffect(() => {
    let handle_keydown = (arg0_e: KeyboardEvent) => {
      if (arg0_e.key === 'Escape')
        on_close()
    }
    window.addEventListener('keydown', handle_keydown)
    return () => {
      window.removeEventListener('keydown', handle_keydown)
    }
  }, [on_close])

  let updateAppearance = (arg0_patch: Partial<OverlayGraphAppearanceConfig>) => {
    set_config((arg0_prev) => ({
      ...arg0_prev,
      appearance: {
        ...arg0_prev.appearance,
        ...arg0_patch,
      },
    }))
  }

  let updateCount = (arg0_key: 'ne' | 'nw' | 'se' | 'sw', arg1_raw: string) => {
    let parsed = parseInt(arg1_raw, 10)
    if (!Number.isFinite(parsed))
      return
    let clamped = Math.max(1, Math.min(50, parsed))
    set_config((arg0_prev) => ({
      ...arg0_prev,
      counts: {
        ...arg0_prev.counts,
        [arg0_key]: clamped,
      },
    }))
  }

  let handleHeaderPointerDown = (arg0_e: React.PointerEvent<HTMLDivElement>) => {
    if (arg0_e.button !== 0)
      return
    arg0_e.preventDefault()
    drag_state_ref.current = {
      ox: arg0_e.clientX,
      oy: arg0_e.clientY,
      px: pos.x,
      py: pos.y,
    }
    let handleMove = (arg0_mv: PointerEvent) => {
      let st = drag_state_ref.current
      if (!st)
        return
      let vw = window.innerWidth
      let vh = window.innerHeight
      let ph = panel_ref.current?.offsetHeight || 400
      let nx = Math.max(8, Math.min(vw - PANEL_WIDTH - 8, st.px + (arg0_mv.clientX - st.ox)))
      let ny = Math.max(8, Math.min(vh - Math.min(ph, vh - 16) - 8, st.py + (arg0_mv.clientY - st.oy)))
      set_pos({ x: nx, y: ny })
    }
    let handleUp = () => {
      drag_state_ref.current = null
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
    }
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
  }

  let app = config.appearance
  let counts = config.counts

  //Return statement
  return (
    <div
      ref={panel_ref}
      onContextMenu={(arg0_e) => arg0_e.stopPropagation()}
      onMouseDown={(arg0_e) => arg0_e.stopPropagation()}
      className="fixed z-[65] ui-lcd-surface border border-border shadow-2xl flex flex-col select-none font-sans text-foreground"
      style={{
        left: `${pos.x}px`,
        maxHeight: 'calc(100vh - 24px)',
        top: `${pos.y}px`,
        width: `${PANEL_WIDTH}px`,
      }}
    >
      {/* Draggable Header */}
      <div
        onPointerDown={handleHeaderPointerDown}
        className="flex items-center justify-between px-2.5 py-2 bg-card border-b border-border cursor-move shrink-0"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon name="tune" className="text-primary text-sm shrink-0" />
          <span className="font-bold text-sm truncate">{og_t.appearanceTitle}</span>
        </div>
        <button
          type="button"
          onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
          onClick={on_close}
          title={og_t.closeAppearance}
          className="w-6 h-6 flex items-center justify-center hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
        >
          <Icon name="close" className="text-sm" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="p-2.5 space-y-3 bg-card overflow-y-auto text-[var(--body-font-size)]">
        {/* Lock into Place */}
        <div className="p-2 border border-border/80 bg-card/50 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-bold text-foreground">
              <Icon name={config.locked ? 'lock' : 'lock_open'} className="text-sm text-primary" />
              <span>{og_t.lockPosition}</span>
            </div>
            <Switch
              checked={config.locked}
              onCheckedChange={(arg0_checked: boolean) =>
                set_config((arg0_prev) => ({ ...arg0_prev, locked: arg0_checked }))
              }
            />
          </div>
          <p className="text-xs text-muted-foreground leading-snug">
            {og_t.lockDesc}
          </p>
        </div>

        {/* Border Dataset: De facto vs De jure */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground font-medium">{og_t.borderMode}</span>
            <span className="text-[11px] text-muted-foreground/80">{og_t.militaryExcludedNote}</span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            {(['defacto', 'dejure'] as OverlayGraphBorderMode[]).map((arg0_bm) => {
              let active = config.borderMode === arg0_bm
              return (
                <button
                  key={arg0_bm}
                  type="button"
                  onClick={() => set_config((arg0_prev) => ({ ...arg0_prev, borderMode: arg0_bm }))}
                  className={`h-7 px-2 text-xs font-bold border rounded-none cursor-pointer transition-colors ${
                    active
                      ? 'bg-[var(--toggled-on-colour)] text-white border-[var(--toggled-on-colour)]'
                      : 'bg-background hover:bg-muted text-muted-foreground border-foreground/25'
                  }`}
                >
                  {arg0_bm === 'defacto' ? og_t.bordersDefacto : og_t.bordersDejure}
                </button>
              )
            })}
          </div>
        </div>

        {/* Top-N Counts (2x2) */}
        <div className="space-y-1.5 pt-1 border-t border-border/60">
          <span className="text-muted-foreground font-medium block">{og_t.chartCounts}</span>
          <div className="grid grid-cols-2 gap-1.5">
            {([
              { key: 'nw' as const, label: og_t.chartNwCount },
              { key: 'ne' as const, label: og_t.chartNeCount },
              { key: 'sw' as const, label: og_t.chartSwCount },
              { key: 'se' as const, label: og_t.chartSeCount },
            ]).map((arg0_item) => (
              <div key={arg0_item.key} className="flex items-center justify-between gap-1 bg-card/40 border border-border/60 px-1.5 py-1">
                <span className="text-xs text-muted-foreground truncate">{arg0_item.label}</span>
                <NumberInput
                  compact
                  min={1}
                  max={50}
                  step={1}
                  precision={0}
                  value={counts[arg0_item.key]}
                  onChange={(arg0_v) => updateCount(arg0_item.key, arg0_v)}
                  containerClassName="w-16 h-6 shrink-0"
                  className="font-bold text-center text-xs"
                />
              </div>
            ))}
          </div>
        </div>

        {/* Stroke & Font Colours */}
        <div className="space-y-2.5 pt-1 border-t border-border/60">
          <ColourPickerRow
            allowAuto
            autoLabel={og_t.autoTheme}
            label={og_t.fontColour}
            value={app.fontColour}
            onChange={(arg0_hex) => updateAppearance({ fontColour: arg0_hex })}
          />

          <div className="space-y-1.5">
            <span className="text-muted-foreground block">{og_t.strokeColourMode}</span>
            <div className="grid grid-cols-2 gap-1">
              {(['polity', 'custom'] as OverlayGraphStrokeColourMode[]).map((arg0_mode) => {
                let active = app.strokeColourMode === arg0_mode
                return (
                  <button
                    key={arg0_mode}
                    type="button"
                    onClick={() => updateAppearance({ strokeColourMode: arg0_mode })}
                    className={`h-6 px-2 text-xs font-medium border rounded-none cursor-pointer transition-colors ${
                      active
                        ? 'bg-primary text-primary-foreground border-primary font-bold'
                        : 'bg-background hover:bg-muted text-muted-foreground border-foreground/25'
                    }`}
                  >
                    {arg0_mode === 'polity' ? og_t.polityColours : og_t.customColour}
                  </button>
                )
              })}
            </div>
            {app.strokeColourMode === 'custom' && (
              <ColourPickerRow
                autoLabel={og_t.autoTheme}
                label={og_t.customStroke}
                value={app.customStrokeColour}
                onChange={(arg0_hex) => updateAppearance({ customStrokeColour: arg0_hex })}
              />
            )}
          </div>

          <ColourPickerRow
            allowAuto
            autoLabel={og_t.autoTheme}
            label={og_t.axisColour}
            value={app.axisColour}
            onChange={(arg0_hex) => updateAppearance({ axisColour: arg0_hex })}
          />

          <ColourPickerRow
            allowAuto
            autoLabel={og_t.autoTheme}
            label={og_t.gridColour}
            value={app.gridColour}
            onChange={(arg0_hex) => updateAppearance({ gridColour: arg0_hex })}
          />
        </div>

        {/* Sliders: Line Width, Bar Opacity, Font Scale, Background Opacity */}
        <div className="space-y-2.5 pt-1 border-t border-border/60">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{og_t.lineWidth}</span>
              <span className="font-bold">{app.lineWidth.toFixed(1).replace('.', ',')} px</span>
            </div>
            <Slider
              value={[Math.round(app.lineWidth*10)]}
              min={5}
              max={50}
              step={1}
              onValueChange={(arg0_v: number[]) => updateAppearance({ lineWidth: arg0_v[0]/10 })}
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{og_t.barOpacity}</span>
              <span className="font-bold">{Math.round(app.barOpacity*100)}%</span>
            </div>
            <Slider
              value={[Math.round(app.barOpacity*100)]}
              min={15}
              max={100}
              step={1}
              onValueChange={(arg0_v: number[]) => updateAppearance({ barOpacity: arg0_v[0]/100 })}
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{og_t.fontScale}</span>
              <span className="font-bold">{app.fontScale.toFixed(2).replace('.', ',')}×</span>
            </div>
            <Slider
              value={[Math.round(app.fontScale*100)]}
              min={70}
              max={160}
              step={5}
              onValueChange={(arg0_v: number[]) => updateAppearance({ fontScale: arg0_v[0]/100 })}
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{og_t.backgroundOpacity}</span>
              <span className="font-bold">{Math.round(app.backgroundOpacity*100)}%</span>
            </div>
            <Slider
              value={[Math.round(app.backgroundOpacity*100)]}
              min={0}
              max={95}
              step={1}
              onValueChange={(arg0_v: number[]) => updateAppearance({ backgroundOpacity: arg0_v[0]/100 })}
            />
          </div>
        </div>

        {/* Toggles & Scales */}
        <div className="space-y-2 pt-1 border-t border-border/60">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">{og_t.textHalo}</span>
            <Switch
              checked={app.showTextHalo}
              onCheckedChange={(arg0_v: boolean) => updateAppearance({ showTextHalo: arg0_v })}
            />
          </div>

          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">{og_t.gridlines}</span>
            <Switch
              checked={app.showGridlines}
              onCheckedChange={(arg0_v: boolean) => updateAppearance({ showGridlines: arg0_v })}
            />
          </div>

          <div className="space-y-1">
            <span className="text-muted-foreground block">{og_t.yScale}</span>
            <div className="grid grid-cols-2 gap-1">
              {(['linear', 'log'] as OverlayGraphScaleMode[]).map((arg0_sc) => (
                <button
                  key={arg0_sc}
                  type="button"
                  onClick={() => updateAppearance({ yScale: arg0_sc })}
                  className={`h-6 px-2 text-xs font-medium border rounded-none cursor-pointer transition-colors ${
                    app.yScale === arg0_sc
                      ? 'bg-primary text-primary-foreground border-primary font-bold'
                      : 'bg-background hover:bg-muted text-muted-foreground border-foreground/25'
                  }`}
                >
                  {arg0_sc === 'linear' ? og_t.linearScale : og_t.logScale}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <span className="text-muted-foreground block">{og_t.giniSort}</span>
            <div className="grid grid-cols-2 gap-1">
              {(['gdp_rank', 'gini_desc'] as OverlayGraphGiniSortMode[]).map((arg0_gs) => (
                <button
                  key={arg0_gs}
                  type="button"
                  onClick={() => updateAppearance({ giniSortMode: arg0_gs })}
                  className={`h-6 px-2 text-xs font-medium border rounded-none cursor-pointer transition-colors ${
                    app.giniSortMode === arg0_gs
                      ? 'bg-primary text-primary-foreground border-primary font-bold'
                      : 'bg-background hover:bg-muted text-muted-foreground border-foreground/25'
                  }`}
                >
                  {arg0_gs === 'gdp_rank' ? og_t.giniSortByGdp : og_t.giniSortByGini}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <span className="text-muted-foreground block">{og_t.timeWindow}</span>
            <div className="grid grid-cols-6 gap-1">
              {TIME_WINDOW_OPTIONS.map((arg0_tw) => {
                let lbl = arg0_tw === 'auto'
                  ? og_t.timeWindowAuto
                  : (arg0_tw === 'all' ? og_t.allTime : format(og_t.timeWindowYears, arg0_tw))
                return (
                  <button
                    key={arg0_tw}
                    type="button"
                    onClick={() => updateAppearance({ timeWindow: arg0_tw })}
                    className={`h-6 px-1 text-[11px] font-medium border rounded-none cursor-pointer transition-colors ${
                      app.timeWindow === arg0_tw
                        ? 'bg-primary text-primary-foreground border-primary font-bold'
                        : 'bg-background hover:bg-muted text-muted-foreground border-foreground/25'
                    }`}
                  >
                    {lbl}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        {/* Reset Actions */}
        <div className="grid grid-cols-2 gap-1.5 pt-2 border-t border-border/60">
          <button
            type="button"
            onClick={() =>
              set_config((arg0_prev) => ({
                ...arg0_prev,
                position: null,
                size: { ...DEFAULT_OVERLAY_GRAPH_CONFIG.size },
              }))
            }
            className="h-7 px-2 text-xs font-medium border border-foreground/25 bg-card hover:bg-muted text-foreground cursor-pointer transition-colors"
          >
            {og_t.resetLayout}
          </button>
          <button
            type="button"
            onClick={() =>
              set_config((arg0_prev) => ({
                ...arg0_prev,
                appearance: { ...DEFAULT_OVERLAY_GRAPH_APPEARANCE },
              }))
            }
            className="h-7 px-2 text-xs font-medium border border-primary/70 bg-primary/15 hover:bg-primary/25 text-foreground cursor-pointer transition-colors"
          >
            {og_t.resetAppearance}
          </button>
        </div>
      </div>
    </div>
  )
}

export default OverlayGraphAppearancePanel
