/**
 * Floating draggable Appearance panel opened by right-clicking the undocked Overlay Date.
 * Controls lock state, date format, text alignment (Left, Centre, Right, Justified with
 * adjustable padding), font colour, size, halo, and backdrop opacity.
 *
 * @module core/ui/bottombar/overlay_date_appearance_panel
 */

import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { OVERLAY_GRAPH_CONFIG } from '@common'
import {
  DEFAULT_OVERLAY_DATE_CONFIG,
  type OverlayDateConfig,
  type OverlayDateFormat,
  type OverlayDateTextAlign,
  type OverlayGraphConfig,
} from '@framework/geopng/types.ts'
import {
  areCssColoursEqual,
  formatHexColour,
  normaliseCssColourToRgba,
} from '@framework/utils/colour_utils.ts'
import { ColorPicker } from '@ui/components/color_picker'
import { Icon } from '@ui/components/icon'
import { OnOffToggle } from '@ui/components/on_off_toggle'
import { OverlayPresetIoSection } from '@ui/components/overlay_preset_io_section'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ui/components/select'
import { Slider } from '@ui/components/slider'
import { getNextTopZIndex } from '@ui/components/window'
import { useLocalisation } from '@localisation'
import { OVERLAY_DATE_FORMAT_OPTIONS } from './overlay_date_utils'

export interface OverlayDateAppearancePanelProps {
  anchor: { x: number; y: number }
  config: OverlayDateConfig
  onClose: () => void
  onRedock: () => void
  overlayGraphConfig?: OverlayGraphConfig
  setConfig: React.Dispatch<React.SetStateAction<OverlayDateConfig>>
  setOverlayGraphConfig?: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
}

let ACTIVE_BTN_CLASS = 'bg-primary text-primary-foreground border-primary font-bold'
let INACTIVE_BTN_CLASS = 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
let PANEL_MAX_EST_HEIGHT = 520
let PANEL_WIDTH = 320
let SEGMENTED_BTN_BASE = 'h-6 px-1.5 inline-flex items-center justify-center text-xs leading-none font-medium rounded-none border whitespace-nowrap truncate transition-colors cursor-pointer'


/**
 * Uniform Dataview borderless rectangular ON/OFF toggle button delegating to `OnOffToggle`.
 *
 * @param {any} arg0_props
 *
 * @returns {React.ReactElement}
 */
function DateToggleButton (arg0_props: {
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
    <OnOffToggle
      checked={checked}
      offLabel={off_label}
      onLabel={on_label}
      onToggle={on_toggle}
    />
  )
}


/**
 * Floating Appearance settings panel for customising the undocked Overlay Date.
 *
 * @param {OverlayDateAppearancePanelProps} arg0_props
 *
 * @returns {React.ReactPortal | null}
 */
export let OverlayDateAppearancePanel: React.FC<OverlayDateAppearancePanelProps> = function (arg0_props) {
  //Convert from parameters
  let anchor = arg0_props.anchor
  let config = arg0_props.config
  let on_close = arg0_props.onClose
  let on_redock = arg0_props.onRedock
  let overlay_graph_config = arg0_props.overlayGraphConfig
  let set_config = arg0_props.setConfig
  let set_overlay_graph_config = arg0_props.setOverlayGraphConfig

  //Declare local instance variables
  let drag_state_ref = useRef<{ ox: number; oy: number; px: number; py: number } | null>(null)
  let [presets_open, set_presets_open] = useState<boolean>(false)
  let { t } = useLocalisation()
  let od_t = (t.timeline as any)?.overlayDate || {}
  let og_t = t.overlayGraph!
  let panel_ref = useRef<HTMLDivElement>(null)
  let presets = OVERLAY_GRAPH_CONFIG.colourPresets
  let [z_index, set_z_index] = useState<number>(() => getNextTopZIndex())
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
      let ph = panel_ref.current?.offsetHeight || 380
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

  //Guard clauses
  if (typeof document === 'undefined')
    return null

  let is_auto = config.fontColour === 'auto'
  let picker_hex = formatHexColour(config.fontColour, '#ffffff')
  let picker_rgba = normaliseCssColourToRgba(config.fontColour, '#ffffff')
  let active_format: OverlayDateFormat = config.dateFormat || DEFAULT_OVERLAY_DATE_CONFIG.dateFormat
  let active_align: OverlayDateTextAlign = config.textAlign || DEFAULT_OVERLAY_DATE_CONFIG.textAlign
  let justified_pad = Math.max(0, Math.min(48, Math.round(config.justifiedPadding ?? DEFAULT_OVERLAY_DATE_CONFIG.justifiedPadding)))

  let align_options: Array<{ id: OverlayDateTextAlign; label: string }> = [
    { id: 'left', label: od_t.alignLeft || 'Left' },
    { id: 'center', label: od_t.alignCentre || 'Centre' },
    { id: 'right', label: od_t.alignRight || 'Right' },
    { id: 'justified', label: od_t.alignJustified || 'Justified' },
  ]

  let content = (
    <div
      ref={panel_ref}
      data-overlay-date-appearance="true"
      onContextMenu={(arg0_e) => arg0_e.stopPropagation()}
      onMouseDown={(arg0_e) => {
        arg0_e.stopPropagation()
        set_z_index(getNextTopZIndex())
      }}
      className="fixed bg-card/95 backdrop-blur-md border border-border shadow-2xl flex flex-col select-none font-sans text-card-foreground"
      style={{
        left: `${pos.x}px`,
        maxHeight: 'calc(100vh - 24px)',
        top: `${pos.y}px`,
        width: `${PANEL_WIDTH}px`,
        zIndex: z_index,
      }}
    >
      {/* Draggable Header */}
      <div
        onPointerDown={handleHeaderPointerDown}
        className="flex items-center justify-between px-2.5 py-2 border-b border-border cursor-move shrink-0"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Icon name="event" size={16} className="text-primary shrink-0" />
          <span className="font-bold text-sm truncate">{od_t.appearanceTitle || 'Overlay Date Appearance'}</span>
        </div>
        <button
          type="button"
          onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
          onClick={on_close}
          title={og_t.closeAppearance}
          className="w-6 h-6 flex items-center justify-center hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
        >
          <Icon name="close" size={16} />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="p-2.5 space-y-2.5 overflow-y-auto text-xs">
        {/* Lock into Place */}
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-border/60">
          <div className="flex items-center gap-1.5 font-medium text-foreground min-w-0">
            <Icon name={config.locked ? 'lock' : 'lock_open'} size={15} className="text-primary shrink-0" />
            <span className="truncate">{og_t.lockPosition}</span>
          </div>
          <DateToggleButton
            checked={config.locked}
            offLabel={t.mapmodes.off}
            onLabel={t.mapmodes.on}
            onToggle={(arg0_next) => set_config((arg0_prev) => ({ ...arg0_prev, locked: arg0_next }))}
          />
        </div>

        {/* Date Format Selector */}
        <div className="space-y-1">
          <span className="text-muted-foreground block">{od_t.dateFormat || 'Date Format'}</span>
          <Select
            value={active_format}
            onValueChange={(arg0_val) =>
              set_config((arg0_prev) => ({ ...arg0_prev, dateFormat: arg0_val as OverlayDateFormat }))
            }
          >
            <SelectTrigger
              data-overlay-date-format-select="true"
              className="w-full h-7 rounded-none text-xs bg-background border border-border tabular-nums"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="z-[9500] rounded-none border border-border bg-card">
              {OVERLAY_DATE_FORMAT_OPTIONS.map((arg0_opt) => (
                <SelectItem key={arg0_opt.id} value={arg0_opt.id} className="tabular-nums text-xs">
                  {arg0_opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Text Alignment (Left, Centre, Right, Justified) + Adjustable Padding */}
        <div className="space-y-2 pb-2 border-b border-border/60">
          <div className="space-y-1">
            <span className="text-muted-foreground block">{od_t.textAlignment || 'Text Alignment'}</span>
            <div className="grid grid-cols-4 gap-1" data-overlay-date-align-group="true">
              {align_options.map((arg0_opt) => {
                let active = active_align === arg0_opt.id
                return (
                  <button
                    key={arg0_opt.id}
                    type="button"
                    data-overlay-date-align={arg0_opt.id}
                    data-flat-control={active ? undefined : 'true'}
                    onClick={() => set_config((arg0_prev) => ({ ...arg0_prev, textAlign: arg0_opt.id }))}
                    className={`${SEGMENTED_BTN_BASE} ${active ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS}`}
                  >
                    {arg0_opt.label}
                  </button>
                )
              })}
            </div>
          </div>

          {active_align === 'justified' && (
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{od_t.justifiedPadding || 'Slot Padding'}</span>
                <span className="font-bold tabular-nums">{justified_pad} px</span>
              </div>
              <Slider
                value={[justified_pad]}
                min={0}
                max={48}
                step={1}
                onValueChange={(arg0_v: number[]) =>
                  set_config((arg0_prev) => ({ ...arg0_prev, justifiedPadding: arg0_v[0] }))
                }
              />
            </div>
          )}
        </div>

        {/* Font Colour */}
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground shrink-0">{og_t.fontColour}</span>
            <span className="text-foreground/80 font-medium uppercase tabular-nums truncate">
              {is_auto ? og_t.autoTheme : picker_hex}
            </span>
          </div>
          <div className="flex items-center gap-1 flex-wrap">
            <button
              type="button"
              data-flat-control={is_auto ? undefined : 'true'}
              onClick={() => set_config((arg0_prev) => ({ ...arg0_prev, fontColour: 'auto' }))}
              className={`h-6 px-1.5 inline-flex items-center justify-center text-xs leading-none font-medium border rounded-none cursor-pointer transition-colors ${
                is_auto ? ACTIVE_BTN_CLASS : INACTIVE_BTN_CLASS
              }`}
            >
              {og_t.autoTheme}
            </button>
            {presets.map((arg0_p) => {
              let preset_rgba = normaliseCssColourToRgba(arg0_p.hex)
              let active = !is_auto && areCssColoursEqual(picker_rgba, preset_rgba)
              return (
                <button
                  key={arg0_p.hex}
                  type="button"
                  title={preset_rgba}
                  onClick={() => set_config((arg0_prev) => ({ ...arg0_prev, fontColour: preset_rgba }))}
                  className={`w-5 h-5 border rounded-none cursor-pointer shrink-0 transition-opacity ${
                    active ? 'border-primary ring-1 ring-primary' : 'border-foreground/30 hover:opacity-85'
                  }`}
                  style={{ backgroundColor: preset_rgba }}
                />
              )
            })}
            <ColorPicker
              allowAuto
              autoLabel={og_t.autoTheme}
              isAuto={is_auto}
              label={og_t.fontColour}
              presets={presets.map((arg0_p) => ({ hex: arg0_p.hex }))}
              triggerVariant="icon"
              value={config.fontColour}
              onChange={(arg0_hex) => set_config((arg0_prev) => ({ ...arg0_prev, fontColour: arg0_hex }))}
            />
          </div>
        </div>

        {/* Font Size & Background Opacity */}
        <div className="space-y-2 pt-1.5 border-t border-border/60">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{od_t.fontSize || 'Font Size'}</span>
              <span className="font-bold tabular-nums">{Math.round(config.fontSize)} px</span>
            </div>
            <Slider
              value={[Math.round(config.fontSize)]}
              min={14}
              max={72}
              step={1}
              onValueChange={(arg0_v: number[]) => set_config((arg0_prev) => ({ ...arg0_prev, fontSize: arg0_v[0] }))}
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{og_t.backgroundOpacity}</span>
              <span className="font-bold tabular-nums">{Math.round(config.backgroundOpacity*100)}%</span>
            </div>
            <Slider
              value={[Math.round(config.backgroundOpacity*100)]}
              min={0}
              max={95}
              step={1}
              onValueChange={(arg0_v: number[]) => set_config((arg0_prev) => ({ ...arg0_prev, backgroundOpacity: arg0_v[0]/100 }))}
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="text-foreground font-medium">{og_t.textHalo}</span>
            <DateToggleButton
              checked={config.showTextHalo}
              offLabel={t.mapmodes.off}
              onLabel={t.mapmodes.on}
              onToggle={(arg0_v) => set_config((arg0_prev) => ({ ...arg0_prev, showTextHalo: arg0_v }))}
            />
          </div>
        </div>

        {/* JSON Preset Import/Export */}
        <div className="pt-1.5 border-t border-border/60">
          <div className="border border-border bg-card/50">
            <button
              type="button"
              data-overlay-presets-section="true"
              onClick={() => set_presets_open((arg0_prev) => !arg0_prev)}
              className="w-full h-[var(--ui-control-height)] px-2 flex items-center justify-between text-xs font-bold text-foreground bg-muted/40 hover:bg-muted/70 rounded-none cursor-pointer transition-colors"
            >
              <span className="flex items-center gap-1.5">
                <Icon name="data_object" size={14} className="text-primary" />
                <span>{og_t.sectionPresets || 'JSON Presets'}</span>
              </span>
              <Icon name={presets_open ? 'expand_less' : 'expand_more'} size={15} className="text-muted-foreground" />
            </button>
            {presets_open && (
              <div className="p-2 border-t border-border bg-background/40">
                <OverlayPresetIoSection
                  defaultScope={overlay_graph_config ? 'both' : 'date'}
                  overlayDateConfig={config}
                  overlayGraphConfig={overlay_graph_config}
                  setOverlayDateConfig={set_config}
                  setOverlayGraphConfig={set_overlay_graph_config}
                />
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions: Redock, Reset Layout, Reset Appearance */}
        <div className="space-y-1.5 pt-2 border-t border-border/60">
          <button
            type="button"
            onClick={() => {
              on_close()
              on_redock()
            }}
            className="w-full h-7 px-2 inline-flex items-center justify-center gap-1.5 text-xs font-bold bg-primary text-primary-foreground border border-primary hover:brightness-110 rounded-none cursor-pointer transition-all"
          >
            <Icon name="south_west" size={14} />
            <span>{od_t.redockTimeline || 'Redock Timeline Bar'}</span>
          </button>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              data-flat-control="true"
              onClick={() =>
                set_config((arg0_prev) => ({
                  ...arg0_prev,
                  position: null,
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
                  backgroundOpacity: DEFAULT_OVERLAY_DATE_CONFIG.backgroundOpacity,
                  dateFormat: DEFAULT_OVERLAY_DATE_CONFIG.dateFormat,
                  fontColour: DEFAULT_OVERLAY_DATE_CONFIG.fontColour,
                  fontSize: DEFAULT_OVERLAY_DATE_CONFIG.fontSize,
                  justifiedPadding: DEFAULT_OVERLAY_DATE_CONFIG.justifiedPadding,
                  showTextHalo: DEFAULT_OVERLAY_DATE_CONFIG.showTextHalo,
                  textAlign: DEFAULT_OVERLAY_DATE_CONFIG.textAlign,
                }))
              }
              className="h-7 px-2 inline-flex items-center justify-center text-xs font-medium whitespace-nowrap border border-primary/70 bg-primary/15 hover:bg-primary/25 text-foreground rounded-none cursor-pointer transition-colors"
            >
              {og_t.resetAppearance}
            </button>
          </div>
        </div>
      </div>
    </div>
  )

  //Return statement
  return createPortal(content, document.body)
}

export default OverlayDateAppearancePanel
