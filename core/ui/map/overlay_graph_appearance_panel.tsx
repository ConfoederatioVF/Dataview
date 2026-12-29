/**
 * Floating draggable, resizable Appearance window opened by right-clicking the transparent
 * Overlay Graph (or from the Analysis settings tray). Uses Dataview's canonical
 * `<DraggableInfoPopup>` container, collapsible sections, `<Select>` dropdowns, and
 * `.custom-scrollbar` vertical scroll area.
 *
 * @module core/ui/map/overlay_graph_appearance_panel
 */

import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { OVERLAY_GRAPH_CONFIG, useOverlayGraphRegionalPresets } from '@common'
import {
  DEFAULT_OVERLAY_GRAPH_APPEARANCE,
  DEFAULT_OVERLAY_GRAPH_CHART_ORDER,
  DEFAULT_OVERLAY_GRAPH_CONFIG,
  normaliseOverlayGraphRegionPreset,
  type OverlayCompositorWindow,
  type OverlayDateConfig,
  type OverlayGraphAppearanceConfig,
  type OverlayGraphBorderMode,
  type OverlayGraphChartId,
  type OverlayGraphConfig,
  type OverlayGraphFontColourMode,
  type OverlayGraphGiniSortMode,
  type OverlayGraphRegionPresetId,
  type OverlayGraphScaleMode,
  type OverlayGraphStrokeColourMode,
  type OverlayGraphTimeWindow,
  type OverlayGraphWorldIndicatorMode,
} from '@framework/geopng/types.ts'
import {
  areCssColoursEqual,
  normaliseCssColourToRgba,
} from '@framework/utils/colour_utils.ts'
import { ColorPicker } from '@ui/components/color_picker'
import { DraggableInfoPopup } from '@ui/components/draggable_info_popup'
import { Icon } from '@ui/components/icon'
import { NumberInput } from '@ui/components/number_input'
import { OnOffToggle } from '@ui/components/on_off_toggle'
import { OverlayPresetIoSection } from '@ui/components/overlay_preset_io_section'
import { normaliseOverlayCompositorWindows } from './overlay_graph_layout.ts'
import { OverlayWindowPanesSection } from './overlay_window_panes_section.tsx'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui/components/select'
import { Slider } from '@ui/components/slider'
import { useLocalisation } from '@localisation'

export interface OverlayGraphAppearancePanelProps {
  anchor: { x: number; y: number }
  config: OverlayGraphConfig
  initialOpenPanes?: boolean
  onChangeTargetWindowId?: (arg0_win_id: string) => void
  onClose: () => void
  onCloseWindow?: (arg0_win_id: string) => void
  onCreateWindow?: (arg0_chart_id?: OverlayGraphChartId) => void
  onMergeIntoWindow?: (arg0_src_id: string, arg1_dst_id: string) => void
  onSplitPane?: (arg0_win_id: string, arg1_chart_id: OverlayGraphChartId) => void
  onUpdateWindow?: (arg0_win_id: string, arg1_patch: Partial<OverlayCompositorWindow>) => void
  overlayDateConfig?: OverlayDateConfig
  setConfig: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
  setOverlayDateConfig?: React.Dispatch<React.SetStateAction<OverlayDateConfig>>
  targetWindowId?: string
}

let ACTIVE_BTN_CLASS = 'bg-primary text-primary-foreground border-primary font-bold'
let INACTIVE_BTN_CLASS = 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
let SELECT_CONTENT_CLASS = 'rounded-none z-[9700]'
let TIME_WINDOW_OPTIONS: OverlayGraphTimeWindow[] = ['auto', '50', '100', '250', '500', 'all']


/**
 * Collapsible settings folder matching Dataview's sidebar dropdown section styling.
 *
 * @param {any} arg0_props
 *
 * @returns {React.ReactElement}
 */
function CollapsibleSection (arg0_props: {
  children: React.ReactNode
  icon: string
  isOpen: boolean
  onToggle: () => void
  sectionKey?: string
  title: string
}): React.ReactElement {
  //Convert from parameters
  let children = arg0_props.children
  let icon = arg0_props.icon
  let is_open = arg0_props.isOpen
  let on_toggle = arg0_props.onToggle
  let section_key = arg0_props.sectionKey
  let title = arg0_props.title

  //Return statement
  return (
    <div className="border border-border bg-card/50">
      <button
        type="button"
        data-overlay-section={section_key}
        data-overlay-presets-section={section_key === 'presets' ? 'true' : undefined}
        onClick={on_toggle}
        className="w-full h-8 px-2.5 flex items-center justify-between text-xs font-bold text-foreground bg-muted/40 hover:bg-muted/70 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon name={icon} className="text-primary text-sm shrink-0" />
          <span className="truncate">{title}</span>
        </div>
        <Icon name={is_open ? 'expand_less' : 'expand_more'} className="text-muted-foreground shrink-0" />
      </button>
      {is_open && (
        <div className="p-2.5 space-y-2.5 border-t border-border">
          {children}
        </div>
      )}
    </div>
  )
}


/**
 * Compact colour swatch row with optional Auto theme toggle and native colour picker.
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
  let picker_rgba = normaliseCssColourToRgba(value, '#ffffff')
  let presets = OVERLAY_GRAPH_CONFIG.colourPresets

  //Return statement
  return (
    <div className="space-y-1">
      {label && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground shrink-0">{label}</span>
          <span className="text-foreground/80 font-medium tabular-nums truncate">
            {is_auto ? auto_label : picker_rgba}
          </span>
        </div>
      )}
      <div className="flex items-center gap-1 flex-wrap">
        {allow_auto && (
          <button
            type="button"
            data-flat-control={is_auto ? undefined : 'true'}
            onClick={() => on_change('auto')}
            className={`h-[var(--ui-control-height-sm)] px-1.5 inline-flex items-center justify-center text-xs leading-none font-medium border rounded-none cursor-pointer transition-colors ${
              is_auto ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS
            }`}
          >
            {auto_label}
          </button>
        )}
        {presets.map((arg0_p) => {
          let preset_rgba = normaliseCssColourToRgba(arg0_p.hex)
          let active = !is_auto && areCssColoursEqual(picker_rgba, preset_rgba)
          return (
            <button
              key={arg0_p.hex}
              type="button"
              title={preset_rgba}
              onClick={() => on_change(preset_rgba)}
              className={`w-5 h-5 border rounded-none cursor-pointer shrink-0 transition-opacity ${
                active ? 'border-primary ring-1 ring-primary' : 'border-foreground/30 hover:opacity-85'
              }`}
              style={{ backgroundColor: preset_rgba }}
            />
          )
        })}
        <ColorPicker
          allowAuto={allow_auto}
          autoLabel={auto_label}
          isAuto={is_auto}
          label={label || 'Colour Picker'}
          presets={presets.map((arg0_p) => ({ hex: arg0_p.hex }))}
          triggerVariant="icon"
          value={value}
          onChange={on_change}
        />
      </div>
    </div>
  )
}


/**
 * Compact signed historical year selector (`YYYY` + `BC`/`AD` toggle) for Display After thresholds.
 *
 * @param {any} arg0_props
 *
 * @returns {React.ReactElement}
 */
function DisplayAfterYearInput (arg0_props: {
  adLabel: string
  bcLabel: string
  label: string
  onChange: (arg0_year: number) => void
  value: number
}): React.ReactElement {
  //Convert from parameters
  let ad_label = arg0_props.adLabel
  let bc_label = arg0_props.bcLabel
  let label = arg0_props.label
  let on_change = arg0_props.onChange
  let value = Number.isFinite(arg0_props.value) ? Math.round(arg0_props.value) : -3500

  //Declare local instance variables
  let era: 'AD' | 'BC' = value < 0 ? 'BC' : 'AD'
  let abs_year = Math.max(1, Math.min(10000, Math.abs(value === 0 ? 1 : value)))

  //Function body
  let handleToggleEra = () => {
    let next_year = era === 'BC' ? Math.min(9999, abs_year) : -Math.min(10000, abs_year)
    on_change(next_year)
  }

  let handleYearChange = (arg0_raw: string) => {
    let parsed = parseInt(arg0_raw.trim(), 10)
    if (!Number.isFinite(parsed) || parsed < 1)
      return
    let clamped = Math.max(1, Math.min(10000, Math.abs(parsed)))
    on_change(era === 'BC' ? -clamped : Math.min(9999, clamped))
  }

  //Return statement
  return (
    <div className="flex items-center justify-between gap-2 pl-2 border-l-2 border-primary/40">
      <span className="text-muted-foreground whitespace-nowrap shrink-0">{label}</span>
      <div className="flex items-center gap-1 min-w-0">
        <NumberInput
          compact
          min={1}
          max={10000}
          step={50}
          precision={0}
          value={abs_year}
          onChange={handleYearChange}
          aria-label={label}
          containerClassName="w-20 h-[var(--ui-control-height)] shrink-0"
          className="px-1.5 text-right tabular-nums"
        />
        <button
          type="button"
          onClick={handleToggleEra}
          className="h-[var(--ui-control-height)] px-2 text-xs leading-none font-bold bg-background hover:bg-muted text-foreground border border-border rounded-none cursor-pointer transition-colors whitespace-nowrap shrink-0"
          title={`${bc_label}/${ad_label}`}
        >
          {era === 'BC' ? bc_label : ad_label}
        </button>
      </div>
    </div>
  )
}


/**
 * Floating draggable and resizable Appearance window for customising Overlay Graph visuals,
 * counts, borders, World Indicator rules, and lock state.
 *
 * @param {OverlayGraphAppearancePanelProps} arg0_props
 *
 * @returns {React.ReactPortal | React.ReactElement}
 */
export let OverlayGraphAppearancePanel: React.FC<OverlayGraphAppearancePanelProps> = function (arg0_props) {
  //Convert from parameters
  let anchor = arg0_props.anchor
  let config = arg0_props.config
  let initial_open_panes = Boolean(arg0_props.initialOpenPanes)
  let on_change_target_win = arg0_props.onChangeTargetWindowId
  let on_close = arg0_props.onClose
  let on_close_window = arg0_props.onCloseWindow
  let on_create_window = arg0_props.onCreateWindow
  let on_merge_into_window = arg0_props.onMergeIntoWindow
  let on_split_pane = arg0_props.onSplitPane
  let on_update_window = arg0_props.onUpdateWindow
  let overlay_date_config = arg0_props.overlayDateConfig
  let set_config = arg0_props.setConfig
  let set_overlay_date_config = arg0_props.setOverlayDateConfig
  let target_window_id_prop = arg0_props.targetWindowId

  //Declare local instance variables
  let { format, t } = useLocalisation()
  let og_t = t.overlayGraph!
  let regional_presets = useOverlayGraphRegionalPresets()
  let windows = normaliseOverlayCompositorWindows(config)
  let active_win_idx = Math.max(0, windows.findIndex((arg0_w) => arg0_w.id === target_window_id_prop))
  let active_win = windows[active_win_idx] || windows[0] || null
  let active_win_id = active_win?.id || ''
  let is_multi_window = windows.length > 1

  let [open_sections, set_open_sections] = useState<{
    colours: boolean
    general: boolean
    layout: boolean
    panes: boolean
    presets: boolean
    world: boolean
  }>({
    colours: false,
    general: !initial_open_panes,
    layout: initial_open_panes,
    panes: initial_open_panes || is_multi_window,
    presets: false,
    world: !initial_open_panes,
  })

  //Function body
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

  let toggleSection = (arg0_key: 'colours' | 'general' | 'layout' | 'panes' | 'presets' | 'world') => {
    set_open_sections((arg0_prev) => ({
      ...arg0_prev,
      [arg0_key]: !arg0_prev[arg0_key],
    }))
  }

  let updateActiveWindow = (arg0_patch: Partial<OverlayCompositorWindow>) => {
    if (!active_win_id)
      return
    if (on_update_window) {
      on_update_window(active_win_id, arg0_patch)
      return
    }
    set_config((arg0_prev) => {
      let cur_wins = normaliseOverlayCompositorWindows(arg0_prev)
      if (cur_wins.length === 0)
        return arg0_prev
      let next_wins = cur_wins.map((arg0_w) =>
        arg0_w.id === active_win_id ? { ...arg0_w, ...arg0_patch } : arg0_w
      )
      let first = next_wins[0]
      return {
        ...arg0_prev,
        chartOrder: next_wins.length === 1 ? [...first.charts] : arg0_prev.chartOrder,
        position: next_wins.length === 1 ? first.position : arg0_prev.position,
        size: next_wins.length === 1 ? first.size : arg0_prev.size,
        windows: next_wins,
      }
    })
  }

  let updateAppearance = (arg0_patch: Partial<OverlayGraphAppearanceConfig>) => {
    set_config((arg0_prev) => ({
      ...arg0_prev,
      appearance: {
        ...arg0_prev.appearance,
        ...arg0_patch,
      },
    }))
  }

  let updateCount = (arg0_key: 'area' | 'ne' | 'nw' | 'pyramids' | 'se' | 'sectors' | 'sw', arg1_raw: string) => {
    let parsed = parseInt(arg1_raw, 10)
    if (!Number.isFinite(parsed))
      return
    let cap = (arg0_key === 'pyramids' || arg0_key === 'sectors') ? 15 : 50
    let clamped = Math.max(1, Math.min(cap, parsed))
    set_config((arg0_prev) => ({
      ...arg0_prev,
      counts: {
        ...arg0_prev.counts,
        [arg0_key]: clamped,
      },
    }))
  }

  let app = config.appearance
  let counts = config.counts
  let font_colour_mode: OverlayGraphFontColourMode = app.fontColourMode === 'constant' || app.fontColour !== 'auto'
    ? 'constant'
    : 'polity'
  let active_win_bg_op = Math.max(0, Math.min(0.95, active_win?.backgroundOpacity ?? app.backgroundOpacity ?? 0))
  let active_win_event_bg_op = Math.max(0, Math.min(0.95, active_win?.eventBoxBgOpacity ?? app.eventBoxBgOpacity ?? 0.55))
  let active_win_event_w = Math.max(240, Math.min(1200, Math.round(active_win?.eventBoxWidthPx ?? config.eventBoxWidthPx ?? 540)))
  let active_win_font_scale = Math.max(0.7, Math.min(1.6, active_win?.fontScale ?? app.fontScale ?? 1.0))
  let active_win_locked = active_win?.locked !== undefined ? Boolean(active_win.locked) : Boolean(config.locked)
  let active_win_title = og_t.windowLabel
    ? og_t.windowLabel.replace('£1£', String(active_win_idx + 1))
    : `Window ${active_win_idx + 1}`
  let graph_width_pct = Math.max(45, Math.min(85, Math.round(active_win?.graphWidthPct ?? app.graphWidthPct ?? 66)))
  let show_world_indicators = app.showWorldIndicators !== false
  let world_gdp_mode: OverlayGraphWorldIndicatorMode = app.worldGdpMode || 'first_polities'
  let world_indicator_scale = Math.max(1.0, Math.min(2.4, app.worldIndicatorScale ?? 1.45))
  let world_pop_mode: OverlayGraphWorldIndicatorMode = app.worldPopMode || 'always'

  let world_mode_options: Array<{ label: string; value: OverlayGraphWorldIndicatorMode }> = [
    { label: og_t.worldModeFirstPolities || 'Once Polities Exist', value: 'first_polities' },
    { label: og_t.worldModeAlways || 'Always', value: 'always' },
    { label: og_t.worldModeAfterYear || 'Display After Date', value: 'after_year' },
    { label: og_t.worldModeOff || 'Hidden', value: 'off' },
  ]

  let window_header = (
    <div
      onContextMenu={(arg0_e) => arg0_e.stopPropagation()}
      className="flex items-center justify-between px-2.5 py-2 border-b border-border bg-card/95 shrink-0"
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <Icon name="tune" className="text-primary text-sm shrink-0" />
        <span className="font-bold text-sm text-foreground truncate">{og_t.appearanceTitle}</span>
      </div>
      <button
        type="button"
        onMouseDown={(arg0_e) => arg0_e.stopPropagation()}
        onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
        onClick={on_close}
        title={og_t.closeAppearance}
        aria-label={og_t.closeAppearance}
        className="w-[var(--ui-control-height)] h-[var(--ui-control-height)] flex items-center justify-center hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-colors shrink-0"
      >
        <Icon name="close" className="text-sm" />
      </button>
    </div>
  )

  let popup = (
    <DraggableInfoPopup
      id="dataview-overlay-graph-appearance-window"
      anchorPos={anchor}
      defaultWidth={372}
      defaultHeight={500}
      minWidth={320}
      minHeight={260}
      maxHeight={760}
      sidebarWidth={16}
      header={window_header}
      resizable={true}
    >
      <div
        onContextMenu={(arg0_e) => arg0_e.stopPropagation()}
        className="flex-1 flex flex-col min-h-0 bg-card"
      >
        {/* Bounded Vertical Scrollable Body with Visible Custom Scrollbar */}
        <div className="flex-1 min-h-0 overflow-y-scroll custom-scrollbar mr-1.5 p-2.5 space-y-2 text-xs">
          {/* Lock into Place (scoped strictly to this window when multiple windows exist) */}
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-border/60">
            <div className="flex items-center gap-1.5 font-medium text-foreground min-w-0">
              <Icon name={active_win_locked ? 'lock' : 'lock_open'} className="text-sm text-primary shrink-0" />
              <span className="truncate">
                {is_multi_window ? `${og_t.lockPosition} (${active_win_title})` : og_t.lockPosition}
              </span>
            </div>
            <OnOffToggle
              checked={active_win_locked}
              offLabel={t.mapmodes.off}
              onLabel={t.mapmodes.on}
              onToggle={(arg0_next) => {
                updateActiveWindow({ locked: arg0_next })
                if (!is_multi_window)
                  set_config((arg0_prev) => ({ ...arg0_prev, locked: arg0_next }))
              }}
            />
          </div>

          {/* 0. Window Panes & Per-Window Compositor Management */}
          <CollapsibleSection
            icon="dashboard_customize"
            isOpen={open_sections.panes}
            onToggle={() => toggleSection('panes')}
            sectionKey="panes"
            title={is_multi_window
              ? `${og_t.sectionWindowPanes || 'Window Panes'} · ${active_win_title}`
              : (og_t.sectionWindowPanes || 'Window Panes & Split')}
          >
            <OverlayWindowPanesSection
              onCloseWindow={(arg0_id) => on_close_window?.(arg0_id)}
              onCreateWindow={(arg0_cid) => on_create_window?.(arg0_cid)}
              onMergeIntoWindow={(arg0_s, arg1_d) => on_merge_into_window?.(arg0_s, arg1_d)}
              onSelectWindow={(arg0_id) => on_change_target_win?.(arg0_id)}
              onSplitPane={(arg0_wid, arg1_cid) => on_split_pane?.(arg0_wid, arg1_cid)}
              onUpdateWindow={(arg0_wid, arg1_patch) => {
                if (on_update_window)
                  on_update_window(arg0_wid, arg1_patch)
                else
                  updateActiveWindow(arg1_patch)
              }}
              targetWindowId={active_win_id}
              windows={windows}
            />
          </CollapsibleSection>

          {/* 1. General & Data */}
          <CollapsibleSection
            icon="bar_chart"
            isOpen={open_sections.general}
            onToggle={() => toggleSection('general')}
            title={og_t.sectionGeneral || 'General & Data'}
          >
            {/* Regional Preset */}
            <div className="space-y-1">
              <span className="text-muted-foreground block">{og_t.regionPreset || 'Regional Preset'}</span>
              <Select
                value={normaliseOverlayGraphRegionPreset(config.regionPreset)}
                onValueChange={(arg0_val) =>
                  set_config((arg0_prev) => ({
                    ...arg0_prev,
                    regionPreset: normaliseOverlayGraphRegionPreset(arg0_val) as OverlayGraphRegionPresetId,
                  }))
                }
              >
                <SelectTrigger
                  data-overlay-region-preset-select="true"
                  className="rounded-none h-[var(--ui-control-height)] text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={SELECT_CONTENT_CLASS}>
                  {regional_presets.map((arg0_preset) => {
                    let label = (og_t as Record<string, string | undefined>)[arg0_preset.labelKey] || arg0_preset.name
                    return (
                      <SelectItem key={arg0_preset.id} value={arg0_preset.id} className="rounded-none text-xs">
                        {label}
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
            </div>

            {/* Border Dataset */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">{og_t.borderMode}</span>
                <span className="text-[11px] text-muted-foreground/80 truncate">{og_t.militaryExcludedNote}</span>
              </div>
              <Select
                value={config.borderMode}
                onValueChange={(arg0_val) =>
                  set_config((arg0_prev) => ({ ...arg0_prev, borderMode: arg0_val as OverlayGraphBorderMode }))
                }
              >
                <SelectTrigger className="rounded-none h-[var(--ui-control-height)] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={SELECT_CONTENT_CLASS}>
                  <SelectItem value="defacto" className="rounded-none text-xs">{og_t.bordersDefacto}</SelectItem>
                  <SelectItem value="dejure" className="rounded-none text-xs">{og_t.bordersDejure}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Top-N Counts */}
            <div className="space-y-1">
              <span className="text-muted-foreground block">{og_t.chartCounts}</span>
              <div className="grid grid-cols-2 gap-1.5">
                {([
                  { key: 'nw' as const, label: og_t.chartNwCount, max: 50, val: counts.nw },
                  { key: 'ne' as const, label: og_t.chartNeCount, max: 50, val: counts.ne },
                  { key: 'sw' as const, label: og_t.chartSwCount, max: 50, val: counts.sw },
                  { key: 'se' as const, label: og_t.chartSeCount, max: 50, val: counts.se },
                  { key: 'area' as const, label: og_t.chartAreaCount || 'Area', max: 50, val: counts.area ?? 20 },
                  { key: 'pyramids' as const, label: og_t.chartPyramidsCount || 'Pyramids', max: 15, val: counts.pyramids ?? 10 },
                  { key: 'sectors' as const, label: og_t.chartSectorsCount || 'Sectors', max: 15, val: counts.sectors ?? 10 },
                ]).map((arg0_item) => (
                  <div key={arg0_item.key} className="flex items-center justify-between gap-1 bg-background/50 border border-border/60 px-1.5 py-1">
                    <span className="text-xs text-muted-foreground whitespace-nowrap truncate">{arg0_item.label}</span>
                    <NumberInput
                      compact
                      min={1}
                      max={arg0_item.max}
                      step={1}
                      precision={0}
                      value={arg0_item.val}
                      onChange={(arg0_v) => updateCount(arg0_item.key, arg0_v)}
                      containerClassName="w-16 h-[var(--ui-control-height-sm)] shrink-0"
                      className="font-bold text-center text-xs tabular-nums"
                    />
                  </div>
                ))}
              </div>
            </div>

            {/* Y-Axis Scale & Gini Bar Order */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <span className="text-muted-foreground block truncate">{og_t.yScale}</span>
                <Select
                  value={app.yScale}
                  onValueChange={(arg0_val) => updateAppearance({ yScale: arg0_val as OverlayGraphScaleMode })}
                >
                  <SelectTrigger className="rounded-none h-[var(--ui-control-height)] text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className={SELECT_CONTENT_CLASS}>
                    <SelectItem value="linear" className="rounded-none text-xs">{og_t.linearScale}</SelectItem>
                    <SelectItem value="log" className="rounded-none text-xs">{og_t.logScale}</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <span className="text-muted-foreground block truncate">{og_t.giniSort}</span>
                <Select
                  value={app.giniSortMode}
                  onValueChange={(arg0_val) => updateAppearance({ giniSortMode: arg0_val as OverlayGraphGiniSortMode })}
                >
                  <SelectTrigger className="rounded-none h-[var(--ui-control-height)] text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className={SELECT_CONTENT_CLASS}>
                    <SelectItem value="gdp_rank" className="rounded-none text-xs">{og_t.giniSortByGdp}</SelectItem>
                    <SelectItem value="gini_desc" className="rounded-none text-xs">{og_t.giniSortByGini}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Line History Window */}
            <div className="space-y-1">
              <span className="text-muted-foreground block">{og_t.timeWindow}</span>
              <Select
                value={app.timeWindow}
                onValueChange={(arg0_val) => updateAppearance({ timeWindow: arg0_val as OverlayGraphTimeWindow })}
              >
                <SelectTrigger className="rounded-none h-[var(--ui-control-height)] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={SELECT_CONTENT_CLASS}>
                  {TIME_WINDOW_OPTIONS.map((arg0_tw) => {
                    let lbl = arg0_tw === 'auto'
                      ? og_t.timeWindowAuto
                      : (arg0_tw === 'all' ? og_t.allTime : format(og_t.timeWindowYears, arg0_tw))
                    return (
                      <SelectItem key={arg0_tw} value={arg0_tw} className="rounded-none text-xs">
                        {lbl}
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
            </div>
          </CollapsibleSection>

          {/* 2. World Indicators */}
          <CollapsibleSection
            icon="public"
            isOpen={open_sections.world}
            onToggle={() => toggleSection('world')}
            title={og_t.worldIndicators || 'World Indicators'}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-foreground font-medium">{og_t.worldIndicators || 'World Indicators'}</span>
              <OnOffToggle
                checked={show_world_indicators}
                offLabel={t.mapmodes.off}
                onLabel={t.mapmodes.on}
                onToggle={(arg0_v) => updateAppearance({ showWorldIndicators: arg0_v })}
              />
            </div>

            {show_world_indicators && (
              <div className="space-y-2.5 pt-1 border-t border-border/60">
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{og_t.worldIndicatorSize || 'World Indicator Size'}</span>
                    <span className="font-bold tabular-nums">{world_indicator_scale.toFixed(2).replace('.', ',')}×</span>
                  </div>
                  <Slider
                    value={[Math.round(world_indicator_scale*100)]}
                    min={100}
                    max={240}
                    step={5}
                    onValueChange={(arg0_v: number[]) => updateAppearance({ worldIndicatorScale: arg0_v[0]/100 })}
                  />
                </div>

                {/* World GDP (PPP) Visibility Mode */}
                <div className="space-y-1.5">
                  <span className="text-muted-foreground block">{og_t.worldGdpVisibility || 'World GDP (PPP)'}</span>
                  <Select
                    value={world_gdp_mode}
                    onValueChange={(arg0_val) => {
                      let next_mode = arg0_val as OverlayGraphWorldIndicatorMode
                      let patch: Partial<OverlayGraphAppearanceConfig> = { worldGdpMode: next_mode }
                      if (next_mode === 'after_year' && (app.worldGdpAfterYear === null || app.worldGdpAfterYear === undefined))
                        patch.worldGdpAfterYear = -3500
                      updateAppearance(patch)
                    }}
                  >
                    <SelectTrigger className="rounded-none h-[var(--ui-control-height)] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className={SELECT_CONTENT_CLASS}>
                      {world_mode_options.map((arg0_opt) => (
                        <SelectItem key={arg0_opt.value} value={arg0_opt.value} className="rounded-none text-xs">
                          {arg0_opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {world_gdp_mode === 'after_year' && (
                    <DisplayAfterYearInput
                      adLabel={t.timeline.ad}
                      bcLabel={t.timeline.bc}
                      label={og_t.displayAfter || 'Display After'}
                      value={app.worldGdpAfterYear ?? -3500}
                      onChange={(arg0_yr) => updateAppearance({ worldGdpAfterYear: arg0_yr })}
                    />
                  )}
                </div>

                {/* World Population Visibility Mode */}
                <div className="space-y-1.5">
                  <span className="text-muted-foreground block">{og_t.worldPopVisibility || 'World Population'}</span>
                  <Select
                    value={world_pop_mode}
                    onValueChange={(arg0_val) => {
                      let next_mode = arg0_val as OverlayGraphWorldIndicatorMode
                      let patch: Partial<OverlayGraphAppearanceConfig> = { worldPopMode: next_mode }
                      if (next_mode === 'after_year' && (app.worldPopAfterYear === null || app.worldPopAfterYear === undefined))
                        patch.worldPopAfterYear = -3500
                      updateAppearance(patch)
                    }}
                  >
                    <SelectTrigger className="rounded-none h-[var(--ui-control-height)] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className={SELECT_CONTENT_CLASS}>
                      {world_mode_options.map((arg0_opt) => (
                        <SelectItem key={arg0_opt.value} value={arg0_opt.value} className="rounded-none text-xs">
                          {arg0_opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {world_pop_mode === 'after_year' && (
                    <DisplayAfterYearInput
                      adLabel={t.timeline.ad}
                      bcLabel={t.timeline.bc}
                      label={og_t.displayAfter || 'Display After'}
                      value={app.worldPopAfterYear ?? -3500}
                      onChange={(arg0_yr) => updateAppearance({ worldPopAfterYear: arg0_yr })}
                    />
                  )}
                </div>
              </div>
            )}
          </CollapsibleSection>

          {/* 3. Layout & Sizing (per-window compression & typography stay isolated to active window) */}
          <CollapsibleSection
            icon="straighten"
            isOpen={open_sections.layout}
            onToggle={() => toggleSection('layout')}
            title={is_multi_window
              ? `${og_t.sectionLayout || 'Layout & Sizing'} · ${active_win_title}`
              : (og_t.sectionLayout || 'Layout & Sizing')}
          >
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{og_t.eventBoxWidth || 'Event Box Width'}</span>
                <span className="font-bold tabular-nums">{active_win_event_w} px</span>
              </div>
              <Slider
                value={[active_win_event_w]}
                min={240}
                max={1200}
                step={10}
                onValueChange={(arg0_v: number[]) => {
                  let next_w = arg0_v[0]
                  if (active_win) {
                    let prev_ev_w = active_win.eventBoxWidthPx ?? config.eventBoxWidthPx ?? 540
                    let is_single_events = active_win.charts.length === 1 && active_win.charts[0] === 'events'
                    let has_events_in_win = active_win.charts.includes('events')
                    let next_win_size = active_win.size
                    if (is_single_events) {
                      next_win_size = { ...active_win.size, width: next_w }
                    } else if (has_events_in_win) {
                      let delta = next_w - prev_ev_w
                      let eff_cols = active_win.columns || (active_win.charts.length <= 4 ? 2 : (active_win.charts.length <= 6 ? 3 : 4))
                      let min_needed = eff_cols > 1 ? (next_w + (eff_cols - 1)*220 + 24) : (next_w + 16)
                      let grown_w = Math.max(min_needed, Math.round(active_win.size.width + delta))
                      let max_vp_w = typeof window !== 'undefined' ? Math.max(480, window.innerWidth - 24) : 1600
                      next_win_size = { ...active_win.size, width: Math.max(360, Math.min(max_vp_w, grown_w)) }
                    }
                    updateActiveWindow({
                      eventBoxWidthPx: next_w,
                      ...(has_events_in_win ? { size: next_win_size } : {}),
                    })
                  }
                  if (!is_multi_window)
                    set_config((arg0_prev) => ({ ...arg0_prev, eventBoxWidthPx: next_w }))
                }}
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{og_t.eventBoxBgOpacity || 'Event Box Underlay Opacity'}</span>
                <span className="font-bold tabular-nums">{Math.round(active_win_event_bg_op*100)}%</span>
              </div>
              <Slider
                value={[Math.round(active_win_event_bg_op*100)]}
                min={0}
                max={95}
                step={1}
                onValueChange={(arg0_v: number[]) => {
                  let next_op = arg0_v[0]/100
                  updateActiveWindow({ eventBoxBgOpacity: next_op })
                  if (!is_multi_window)
                    updateAppearance({ eventBoxBgOpacity: next_op })
                }}
              />
            </div>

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
                onValueChange={(arg0_v: number[]) => {
                  updateActiveWindow({ graphWidthPct: arg0_v[0] })
                  if (!is_multi_window)
                    updateAppearance({ graphWidthPct: arg0_v[0] })
                }}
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
                <span className="font-bold tabular-nums">{active_win_font_scale.toFixed(2).replace('.', ',')}×</span>
              </div>
              <Slider
                value={[Math.round(active_win_font_scale*100)]}
                min={70}
                max={160}
                step={5}
                onValueChange={(arg0_v: number[]) => {
                  updateActiveWindow({ fontScale: arg0_v[0]/100 })
                  if (!is_multi_window)
                    updateAppearance({ fontScale: arg0_v[0]/100 })
                }}
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">
                  {is_multi_window ? `${og_t.backgroundOpacity} (${active_win_title})` : og_t.backgroundOpacity}
                </span>
                <span className="font-bold tabular-nums">{Math.round(active_win_bg_op*100)}%</span>
              </div>
              <Slider
                aria-label={is_multi_window ? `${og_t.backgroundOpacity} (${active_win_title})` : og_t.backgroundOpacity}
                data-overlay-window-bg-opacity-slider={active_win_id}
                value={[Math.round(active_win_bg_op*100)]}
                min={0}
                max={95}
                step={1}
                onValueChange={(arg0_v: number[]) => {
                  let next_op = arg0_v[0]/100
                  updateActiveWindow({ backgroundOpacity: next_op })
                  if (!is_multi_window)
                    updateAppearance({ backgroundOpacity: next_op })
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/60">
              <span className="text-foreground font-medium">{og_t.textHalo}</span>
              <OnOffToggle
                checked={app.showTextHalo}
                offLabel={t.mapmodes.off}
                onLabel={t.mapmodes.on}
                onToggle={(arg0_v) => updateAppearance({ showTextHalo: arg0_v })}
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-foreground font-medium">{og_t.gridlines}</span>
              <OnOffToggle
                checked={app.showGridlines}
                offLabel={t.mapmodes.off}
                onLabel={t.mapmodes.on}
                onToggle={(arg0_v) => updateAppearance({ showGridlines: arg0_v })}
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-foreground font-medium">{og_t.clipUnderlyingLabels || 'Clip Underlying Labels'}</span>
              <OnOffToggle
                checked={app.clipUnderlyingLabels !== false}
                offLabel={t.mapmodes.off}
                onLabel={t.mapmodes.on}
                onToggle={(arg0_v) => updateAppearance({ clipUnderlyingLabels: arg0_v })}
              />
            </div>
          </CollapsibleSection>

          {/* 4. Colours */}
          <CollapsibleSection
            icon="palette"
            isOpen={open_sections.colours}
            onToggle={() => toggleSection('colours')}
            title={og_t.sectionColours || 'Colours'}
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground shrink-0">{og_t.fontColour}</span>
                <span className="text-foreground/80 font-medium tabular-nums truncate">
                  {font_colour_mode === 'polity'
                    ? og_t.autoTheme
                    : (app.fontColour === 'auto' ? og_t.autoTheme : normaliseCssColourToRgba(app.fontColour))}
                </span>
              </div>
              <Select
                value={font_colour_mode}
                onValueChange={(arg0_fm) => {
                  if (arg0_fm === 'polity')
                    updateAppearance({ fontColour: 'auto', fontColourMode: 'polity' })
                  else
                    updateAppearance({ fontColourMode: 'constant' })
                }}
              >
                <SelectTrigger className="rounded-none h-[var(--ui-control-height)] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={SELECT_CONTENT_CLASS}>
                  <SelectItem value="polity" className="rounded-none text-xs">
                    {og_t.polityTextColour || 'Polity/Theme'}
                  </SelectItem>
                  <SelectItem value="constant" className="rounded-none text-xs">
                    {og_t.constantTextColour || 'Constant'}
                  </SelectItem>
                </SelectContent>
              </Select>
              {font_colour_mode === 'constant' && (
                <ColourPickerRow
                  allowAuto
                  autoLabel={og_t.autoTheme}
                  value={app.fontColour}
                  onChange={(arg0_hex) => updateAppearance({ fontColour: arg0_hex, fontColourMode: 'constant' })}
                />
              )}
            </div>

            <div className="space-y-1.5">
              <span className="text-muted-foreground block">{og_t.strokeColourMode}</span>
              <Select
                value={app.strokeColourMode}
                onValueChange={(arg0_mode) => updateAppearance({ strokeColourMode: arg0_mode as OverlayGraphStrokeColourMode })}
              >
                <SelectTrigger className="rounded-none h-[var(--ui-control-height)] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={SELECT_CONTENT_CLASS}>
                  <SelectItem value="polity" className="rounded-none text-xs">{og_t.polityColours}</SelectItem>
                  <SelectItem value="custom" className="rounded-none text-xs">{og_t.customColour}</SelectItem>
                </SelectContent>
              </Select>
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
          </CollapsibleSection>

          {/* 5. JSON Preset Import/Export */}
          <CollapsibleSection
            icon="data_object"
            isOpen={open_sections.presets}
            onToggle={() => toggleSection('presets')}
            sectionKey="presets"
            title={og_t.sectionPresets || 'JSON Presets'}
          >
            <OverlayPresetIoSection
              defaultScope={overlay_date_config ? 'both' : 'graph'}
              overlayDateConfig={overlay_date_config}
              overlayGraphConfig={config}
              setOverlayDateConfig={set_overlay_date_config}
              setOverlayGraphConfig={set_config}
            />
          </CollapsibleSection>
        </div>

        {/* Pinned Footer: Reset Actions */}
        <div className="grid grid-cols-2 gap-1.5 p-2.5 border-t border-border shrink-0 bg-card">
          <button
            type="button"
            data-flat-control="true"
            onClick={() => {
              if (is_multi_window) {
                updateActiveWindow({
                  columns: undefined,
                  eventBoxWidthPx: undefined,
                  fontScale: undefined,
                  graphWidthPct: undefined,
                })
              } else {
                set_config((arg0_prev) => ({
                  ...arg0_prev,
                  chartOrder: [...DEFAULT_OVERLAY_GRAPH_CHART_ORDER],
                  eventBoxWidthPx: DEFAULT_OVERLAY_GRAPH_CONFIG.eventBoxWidthPx,
                  position: null,
                  size: { ...DEFAULT_OVERLAY_GRAPH_CONFIG.size },
                  windows: undefined,
                }))
              }
            }}
            className="h-[var(--ui-control-height)] min-w-0 px-2 inline-flex items-center justify-center text-xs font-medium border border-border bg-background hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors overflow-hidden"
          >
            <span className="truncate">{og_t.resetLayout}</span>
          </button>
          <button
            type="button"
            onClick={() =>
              set_config((arg0_prev) => {
                let cur_wins = normaliseOverlayCompositorWindows(arg0_prev)
                let next_wins = cur_wins.map((arg0_w) => {
                  if (!is_multi_window || arg0_w.id === active_win_id) {
                    return {
                      ...arg0_w,
                      backgroundOpacity: DEFAULT_OVERLAY_GRAPH_APPEARANCE.backgroundOpacity,
                      eventBoxBgOpacity: undefined,
                    }
                  }
                  return {
                    ...arg0_w,
                    backgroundOpacity: arg0_w.backgroundOpacity ?? arg0_prev.appearance.backgroundOpacity ?? DEFAULT_OVERLAY_GRAPH_APPEARANCE.backgroundOpacity,
                  }
                })
                return {
                  ...arg0_prev,
                  appearance: { ...DEFAULT_OVERLAY_GRAPH_APPEARANCE },
                  windows: next_wins,
                }
              })
            }
            className="h-[var(--ui-control-height)] min-w-0 px-2 inline-flex items-center justify-center text-xs font-medium border border-primary/70 bg-primary/15 hover:bg-primary/25 text-foreground rounded-none cursor-pointer transition-colors overflow-hidden"
          >
            <span className="truncate">{og_t.resetAppearance}</span>
          </button>
        </div>
      </div>
    </DraggableInfoPopup>
  )

  //Return statement
  return typeof document !== 'undefined' ? createPortal(popup, document.body) : popup
}

export default OverlayGraphAppearancePanel
