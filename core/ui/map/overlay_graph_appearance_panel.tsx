/**
 * Floating draggable Appearance panel opened by right-clicking the transparent Overlay Graph
 * (or from the Analysis settings tray). Styled uniformly with Dataview's settings controls.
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
  type OverlayGraphFontColourMode,
  type OverlayGraphGiniSortMode,
  type OverlayGraphScaleMode,
  type OverlayGraphStrokeColourMode,
  type OverlayGraphTimeWindow,
} from '@framework/geopng/types.ts'
import { Icon } from '@ui/components/icon'
import { NumberInput } from '@ui/components/number_input'
import { Slider } from '@ui/components/slider'
import { useLocalisation } from '@localisation'

export interface OverlayGraphAppearancePanelProps {
  anchor: { x: number; y: number }
  config: OverlayGraphConfig
  onClose: () => void
  setConfig: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
}

let ACTIVE_BTN_CLASS = 'bg-primary text-primary-foreground border-primary font-bold'
let INACTIVE_BTN_CLASS = 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
let PANEL_MAX_EST_HEIGHT = 600
let PANEL_WIDTH = 324
let SEGMENTED_BTN_BASE = 'h-6 px-1.5 inline-flex items-center justify-center text-xs leading-none font-medium rounded-none border whitespace-nowrap truncate transition-colors cursor-pointer'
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
  label?: string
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
      {label && (
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">{label}</span>
          <span className="text-foreground/80 font-medium uppercase tabular-nums">
            {is_auto ? auto_label : picker_hex}
          </span>
        </div>
      )}
      <div className="flex items-center gap-1 flex-wrap">
        {allow_auto && (
          <button
            type="button"
            data-flat-control={is_auto ? undefined : 'true'}
            onClick={() => on_change('auto')}
            className={`h-6 px-1.5 inline-flex items-center justify-center text-xs leading-none font-medium border rounded-none cursor-pointer transition-colors ${
              is_auto ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS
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
        <label
          className="w-5 h-5 border border-border cursor-pointer shrink-0 flex items-center justify-center bg-background hover:bg-muted transition-colors"
          style={{ position: 'relative' }}
        >
          <Icon name="colorize" size={13} className="text-foreground pointer-events-none" />
          <input
            type="color"
            value={picker_hex}
            onChange={(arg0_e) => on_change(arg0_e.target.value)}
            className="cursor-pointer"
            style={{
              height: '100%',
              inset: '0px',
              opacity: 0,
              position: 'absolute',
              width: '100%',
            }}
          />
        </label>
      </div>
    </div>
  )
}


/**
 * Uniform Dataview rectangular ON/OFF boolean toggle button.
 *
 * @param {any} arg0_props
 *
 * @returns {React.ReactElement}
 */
function DataviewToggleButton (arg0_props: {
  checked: boolean
  offLabel: string
  onLabel: string
  onToggle: (arg0_next: boolean) => void
}): React.ReactElement {
  //Convert from parameters
  let checked = arg0_props.checked
  let off_label = arg0_props.offLabel
  let on_label = arg0_props.onLabel
  let on_toggle = arg0_props.onToggle

  //Return statement
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-flat-control={checked ? undefined : 'true'}
      onClick={() => on_toggle(!checked)}
      className={`h-6 min-w-[44px] px-2 inline-flex items-center justify-center text-xs leading-none font-bold uppercase rounded-none border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
        checked
          ? 'bg-[var(--toggled-on-colour)] text-white border-[var(--toggled-on-colour)] hover:brightness-110'
          : INACTIVE_BTN_CLASS
      }`}
    >
      {checked ? on_label : off_label}
    </button>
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
  let font_colour_mode: OverlayGraphFontColourMode = app.fontColourMode === 'constant' || app.fontColour !== 'auto'
    ? 'constant'
    : 'polity'
  let graph_width_pct = Math.max(45, Math.min(85, Math.round(app.graphWidthPct ?? 66)))

  //Return statement
  return (
    <div
      ref={panel_ref}
      onContextMenu={(arg0_e) => arg0_e.stopPropagation()}
      onMouseDown={(arg0_e) => arg0_e.stopPropagation()}
      className="fixed z-[65] bg-card/95 backdrop-blur-md border border-border shadow-2xl flex flex-col select-none font-sans text-card-foreground"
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
        className="flex items-center justify-between px-2.5 py-2 border-b border-border cursor-move shrink-0"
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
      <div className="p-2.5 space-y-2.5 overflow-y-auto text-xs">
        {/* Lock into Place (clean single row, no description) */}
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-border/60">
          <div className="flex items-center gap-1.5 font-medium text-foreground min-w-0">
            <Icon name={config.locked ? 'lock' : 'lock_open'} className="text-sm text-primary shrink-0" />
            <span className="truncate">{og_t.lockPosition}</span>
          </div>
          <DataviewToggleButton
            checked={config.locked}
            offLabel={t.mapmodes.off}
            onLabel={t.mapmodes.on}
            onToggle={(arg0_next) =>
              set_config((arg0_prev) => ({ ...arg0_prev, locked: arg0_next }))
            }
          />
        </div>

        {/* Border Dataset: De facto vs De jure (Red active selection matching Dataview UI) */}
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">{og_t.borderMode}</span>
            <span className="text-[11px] text-muted-foreground/80 truncate">{og_t.militaryExcludedNote}</span>
          </div>
          <div className="grid grid-cols-2 gap-1">
            {(['defacto', 'dejure'] as OverlayGraphBorderMode[]).map((arg0_bm) => {
              let active = config.borderMode === arg0_bm
              return (
                <button
                  key={arg0_bm}
                  type="button"
                  data-flat-control={active ? undefined : 'true'}
                  onClick={() => set_config((arg0_prev) => ({ ...arg0_prev, borderMode: arg0_bm }))}
                  className={`${SEGMENTED_BTN_BASE} ${active ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS}`}
                >
                  {arg0_bm === 'defacto' ? og_t.bordersDefacto : og_t.bordersDejure}
                </button>
              )
            })}
          </div>
        </div>

        {/* Top-N Counts (2x2) */}
        <div className="space-y-1 pt-1.5 border-t border-border/60">
          <span className="text-muted-foreground block">{og_t.chartCounts}</span>
          <div className="grid grid-cols-2 gap-1.5">
            {([
              { key: 'nw' as const, label: og_t.chartNwCount },
              { key: 'ne' as const, label: og_t.chartNeCount },
              { key: 'sw' as const, label: og_t.chartSwCount },
              { key: 'se' as const, label: og_t.chartSeCount },
            ]).map((arg0_item) => (
              <div key={arg0_item.key} className="flex items-center justify-between gap-1 bg-background/50 border border-border/60 px-1.5 py-1">
                <span className="text-xs text-muted-foreground whitespace-nowrap">{arg0_item.label}</span>
                <NumberInput
                  compact
                  min={1}
                  max={50}
                  step={1}
                  precision={0}
                  value={counts[arg0_item.key]}
                  onChange={(arg0_v) => updateCount(arg0_item.key, arg0_v)}
                  containerClassName="w-16 h-6 shrink-0"
                  className="font-bold text-center text-xs tabular-nums"
                />
              </div>
            ))}
          </div>
        </div>

        {/* Font Colour (Polity / Theme vs Constant Text Colour) */}
        <div className="space-y-2 pt-1.5 border-t border-border/60">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">{og_t.fontColour}</span>
              <span className="text-foreground/80 font-medium uppercase tabular-nums">
                {font_colour_mode === 'polity'
                  ? og_t.autoTheme
                  : (app.fontColour === 'auto' ? og_t.autoTheme : app.fontColour)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1">
              {(['polity', 'constant'] as OverlayGraphFontColourMode[]).map((arg0_fm) => {
                let active = font_colour_mode === arg0_fm
                return (
                  <button
                    key={arg0_fm}
                    type="button"
                    data-flat-control={active ? undefined : 'true'}
                    onClick={() => {
                      if (arg0_fm === 'polity')
                        updateAppearance({ fontColour: 'auto', fontColourMode: 'polity' })
                      else
                        updateAppearance({ fontColourMode: 'constant' })
                    }}
                    className={`${SEGMENTED_BTN_BASE} ${active ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS}`}
                  >
                    {arg0_fm === 'polity'
                      ? (og_t.polityTextColour || 'Polity / Theme')
                      : (og_t.constantTextColour || 'Constant')}
                  </button>
                )
              })}
            </div>
            {font_colour_mode === 'constant' && (
              <ColourPickerRow
                allowAuto
                autoLabel={og_t.autoTheme}
                value={app.fontColour}
                onChange={(arg0_hex) => updateAppearance({ fontColour: arg0_hex, fontColourMode: 'constant' })}
              />
            )}
          </div>

          {/* Stroke Colour */}
          <div className="space-y-1.5">
            <span className="text-muted-foreground block">{og_t.strokeColourMode}</span>
            <div className="grid grid-cols-2 gap-1">
              {(['polity', 'custom'] as OverlayGraphStrokeColourMode[]).map((arg0_mode) => {
                let active = app.strokeColourMode === arg0_mode
                return (
                  <button
                    key={arg0_mode}
                    type="button"
                    data-flat-control={active ? undefined : 'true'}
                    onClick={() => updateAppearance({ strokeColourMode: arg0_mode })}
                    className={`${SEGMENTED_BTN_BASE} ${active ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS}`}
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

        {/* Sliders: Graph Width, Line Width, Bar Opacity, Font Scale, Background Opacity */}
        <div className="space-y-2 pt-1.5 border-t border-border/60">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{og_t.graphWidth || 'Graph Width'}</span>
              <span className="font-bold tabular-nums">{graph_width_pct}%</span>
            </div>
            <Slider
              value={[graph_width_pct]}
              min={45}
              max={85}
              step={1}
              onValueChange={(arg0_v: number[]) => updateAppearance({ graphWidthPct: arg0_v[0] })}
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{og_t.lineWidth}</span>
              <span className="font-bold tabular-nums">{app.lineWidth.toFixed(1).replace('.', ',')} px</span>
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
              <span className="font-bold tabular-nums">{Math.round(app.barOpacity*100)}%</span>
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
              <span className="font-bold tabular-nums">{app.fontScale.toFixed(2).replace('.', ',')}×</span>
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
              <span className="font-bold tabular-nums">{Math.round(app.backgroundOpacity*100)}%</span>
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

        {/* Toggles & Scales (Uniform Dataview ON/OFF buttons) */}
        <div className="space-y-2 pt-1.5 border-t border-border/60">
          <div className="flex items-center justify-between gap-2">
            <span className="text-foreground font-medium">{og_t.textHalo}</span>
            <DataviewToggleButton
              checked={app.showTextHalo}
              offLabel={t.mapmodes.off}
              onLabel={t.mapmodes.on}
              onToggle={(arg0_v) => updateAppearance({ showTextHalo: arg0_v })}
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-foreground font-medium">{og_t.gridlines}</span>
            <DataviewToggleButton
              checked={app.showGridlines}
              offLabel={t.mapmodes.off}
              onLabel={t.mapmodes.on}
              onToggle={(arg0_v) => updateAppearance({ showGridlines: arg0_v })}
            />
          </div>

          <div className="space-y-1">
            <span className="text-muted-foreground block">{og_t.yScale}</span>
            <div className="grid grid-cols-2 gap-1">
              {(['linear', 'log'] as OverlayGraphScaleMode[]).map((arg0_sc) => {
                let active = app.yScale === arg0_sc
                return (
                  <button
                    key={arg0_sc}
                    type="button"
                    data-flat-control={active ? undefined : 'true'}
                    onClick={() => updateAppearance({ yScale: arg0_sc })}
                    className={`${SEGMENTED_BTN_BASE} ${active ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS}`}
                  >
                    {arg0_sc === 'linear' ? og_t.linearScale : og_t.logScale}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="space-y-1">
            <span className="text-muted-foreground block">{og_t.giniSort}</span>
            <div className="grid grid-cols-2 gap-1">
              {(['gdp_rank', 'gini_desc'] as OverlayGraphGiniSortMode[]).map((arg0_gs) => {
                let active = app.giniSortMode === arg0_gs
                return (
                  <button
                    key={arg0_gs}
                    type="button"
                    data-flat-control={active ? undefined : 'true'}
                    onClick={() => updateAppearance({ giniSortMode: arg0_gs })}
                    className={`${SEGMENTED_BTN_BASE} ${active ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS}`}
                  >
                    {arg0_gs === 'gdp_rank' ? og_t.giniSortByGdp : og_t.giniSortByGini}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="space-y-1">
            <span className="text-muted-foreground block">{og_t.timeWindow}</span>
            <div className="grid grid-cols-6 gap-1">
              {TIME_WINDOW_OPTIONS.map((arg0_tw) => {
                let active = app.timeWindow === arg0_tw
                let lbl = arg0_tw === 'auto'
                  ? og_t.timeWindowAuto
                  : (arg0_tw === 'all' ? og_t.allTime : format(og_t.timeWindowYears, arg0_tw))
                return (
                  <button
                    key={arg0_tw}
                    type="button"
                    data-flat-control={active ? undefined : 'true'}
                    onClick={() => updateAppearance({ timeWindow: arg0_tw })}
                    className={`${SEGMENTED_BTN_BASE} ${active ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS}`}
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
            data-flat-control="true"
            onClick={() =>
              set_config((arg0_prev) => ({
                ...arg0_prev,
                position: null,
                size: { ...DEFAULT_OVERLAY_GRAPH_CONFIG.size },
              }))
            }
            className="h-7 px-2 inline-flex items-center justify-center text-xs font-medium whitespace-nowrap border border-border bg-background hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors"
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
            className="h-7 px-2 inline-flex items-center justify-center text-xs font-medium whitespace-nowrap border border-primary/70 bg-primary/15 hover:bg-primary/25 text-foreground rounded-none cursor-pointer transition-colors"
          >
            {og_t.resetAppearance}
          </button>
        </div>
      </div>
    </div>
  )
}

export default OverlayGraphAppearancePanel
