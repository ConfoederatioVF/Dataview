/**
 * Uniform Dataview custom colour picker replacing native `<input type="color">`.
 * Renders an anchored floating popover on desktop and a touch-friendly themed modal on mobile,
 * with a left-hand vertical opacity slider, 2D saturation/value pad, hue bar, and RGBA input/output.
 *
 * @module core/ui/components/color_picker
 */

import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  areCssColoursEqual,
  formatRgbaColour,
  parseCssColour,
  type RgbaColour,
} from '@framework/utils/colour_utils.ts'
import { Icon } from '@ui/components/icon'

export interface ColorPickerPreset {
  hex: string
  label?: string
}

export interface ColorPickerProps {
  allowAuto?: boolean
  autoLabel?: string
  className?: string
  doneLabel?: string
  isAuto?: boolean
  label?: string
  onChange: (arg0_rgba: string) => void
  presets?: ColorPickerPreset[]
  title?: string
  triggerClassName?: string
  triggerVariant?: 'icon' | 'swatch'
  value: string
}

interface HsvaColour {
  a: number // 0..1
  h: number // 0..360
  s: number // 0..1
  v: number // 0..1
}

let CHECKERBOARD_GRADIENTS = 'linear-gradient(45deg, #5a5a5a 25%, transparent 25%), linear-gradient(-45deg, #5a5a5a 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #5a5a5a 75%), linear-gradient(-45deg, transparent 75%, #5a5a5a 75%)'

let CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundClip: 'padding-box',
  backgroundColor: '#2a2a2a',
  backgroundImage: CHECKERBOARD_GRADIENTS,
  backgroundPosition: '0 0, 0 4px, 4px -4px, -4px 0',
  backgroundSize: '8px 8px',
}

/**
 * Builds flush CSS background styling for a colour swatch without inner 1px checkerboard bleed.
 *
 * @param {RgbaColour} arg0_rgba
 * @param {string} arg1_rgba_str
 * @param {'border-box' | 'padding-box'} [arg2_clip='padding-box']
 *
 * @returns {React.CSSProperties}
 */
function buildSwatchStyle (
  arg0_rgba: RgbaColour,
  arg1_rgba_str: string,
  arg2_clip: 'border-box' | 'padding-box' = 'padding-box'
): React.CSSProperties {
  //Convert from parameters
  let clip = arg2_clip
  let rgba = arg0_rgba
  let rgba_str = arg1_rgba_str

  //Guard clauses
  if (rgba.a >= 0.995) {
    return {
      backgroundClip: clip,
      backgroundColor: rgba_str,
    }
  }

  //Return statement
  return {
    backgroundClip: clip,
    backgroundColor: '#2a2a2a',
    backgroundImage: `linear-gradient(${rgba_str}, ${rgba_str}), ${CHECKERBOARD_GRADIENTS}`,
    backgroundPosition: '0 0, 0 0, 0 4px, 4px -4px, -4px 0',
    backgroundSize: '100% 100%, 8px 8px, 8px 8px, 8px 8px, 8px 8px',
  }
}

let DEFAULT_COLOR_PICKER_PRESETS: ColorPickerPreset[] = [
  { hex: '#ffffff', label: 'White' },
  { hex: '#0f0f0f', label: 'Black' },
  { hex: '#facc15', label: 'Yellow' },
  { hex: '#fb923c', label: 'Orange' },
  { hex: '#c82828', label: 'Red' },
  { hex: '#38bdf8', label: 'Cyan' },
  { hex: '#a78bfa', label: 'Mauve' },
  { hex: '#3c963c', label: 'Green' },
  { hex: '#9ca3af', label: 'Grey' },
]

let POPOVER_EST_HEIGHT = 286
let POPOVER_WIDTH = 296


/**
 * Converts an HSVA colour into an integer-channel `RgbaColour` object.
 *
 * @param {number} arg0_h
 * @param {number} arg1_s
 * @param {number} arg2_v
 * @param {number} arg3_a
 *
 * @returns {RgbaColour}
 */
function hsvaToRgba (arg0_h: number, arg1_s: number, arg2_v: number, arg3_a: number): RgbaColour {
  //Convert from parameters
  let a = Math.max(0, Math.min(1, Math.round(arg3_a*100)/100))
  let h = ((arg0_h%360) + 360)%360
  let s = Math.max(0, Math.min(1, arg1_s))
  let v = Math.max(0, Math.min(1, arg2_v))

  //Declare local instance variables
  let b1 = 0
  let c = v*s
  let g1 = 0
  let m = v - c
  let r1 = 0
  let x = c*(1 - Math.abs(((h/60)%2) - 1))

  //Function body
  if (h < 60) {
    r1 = c
    g1 = x
  } else if (h < 120) {
    r1 = x
    g1 = c
  } else if (h < 180) {
    g1 = c
    b1 = x
  } else if (h < 240) {
    g1 = x
    b1 = c
  } else if (h < 300) {
    r1 = x
    b1 = c
  } else {
    r1 = c
    b1 = x
  }

  //Return statement
  return {
    a,
    b: Math.max(0, Math.min(255, Math.round((b1 + m)*255))),
    g: Math.max(0, Math.min(255, Math.round((g1 + m)*255))),
    r: Math.max(0, Math.min(255, Math.round((r1 + m)*255))),
  }
}


/**
 * Converts a parsed `RgbaColour` into HSVA (`h` in 0..360, `s`, `v`, `a` in 0..1).
 *
 * @param {RgbaColour} arg0_rgba
 *
 * @returns {HsvaColour}
 */
function rgbaToHsva (arg0_rgba: RgbaColour): HsvaColour {
  //Convert from parameters
  let rgba = arg0_rgba

  //Declare local instance variables
  let a = Math.max(0, Math.min(1, Math.round(rgba.a*100)/100))
  let b = Math.max(0, Math.min(255, rgba.b))/255
  let g = Math.max(0, Math.min(255, rgba.g))/255
  let r = Math.max(0, Math.min(255, rgba.r))/255
  let max_c = Math.max(r, g, b)
  let min_c = Math.min(r, g, b)
  let delta = max_c - min_c
  let h = 0
  let s = max_c === 0 ? 0 : delta/max_c
  let v = max_c

  //Function body
  if (delta > 0) {
    if (max_c === r)
      h = 60*(((g - b)/delta)%6)
    else if (max_c === g)
      h = 60*((b - r)/delta + 2)
    else
      h = 60*((r - g)/delta + 4)
    if (h < 0)
      h += 360
  }

  //Return statement
  return { a, h, s, v }
}


/**
 * Custom Dataview colour picker component supporting desktop popovers, mobile modals,
 * a left-hand opacity slider, and canonical RGBA formatting.
 *
 * @param {ColorPickerProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let ColorPicker: React.FC<ColorPickerProps> = function (arg0_props) {
  //Convert from parameters
  let allow_auto = Boolean(arg0_props.allowAuto)
  let auto_label = arg0_props.autoLabel || 'Auto'
  let class_name = arg0_props.className || ''
  let done_label = arg0_props.doneLabel || 'Done'
  let is_auto = arg0_props.isAuto !== undefined ? arg0_props.isAuto : arg0_props.value === 'auto'
  let label = arg0_props.label || 'Colour Picker'
  let on_change = arg0_props.onChange
  let presets = arg0_props.presets && arg0_props.presets.length > 0 ? arg0_props.presets : DEFAULT_COLOR_PICKER_PRESETS
  let title = arg0_props.title || label
  let trigger_class = arg0_props.triggerClassName || ''
  let trigger_variant = arg0_props.triggerVariant || 'swatch'
  let safe_rgba: RgbaColour = parseCssColour(arg0_props.value) || { a: 1, b: 255, g: 255, r: 255 }
  let safe_rgba_str = formatRgbaColour(safe_rgba)

  //Declare local instance variables
  let alpha_bar_ref = useRef<HTMLDivElement>(null)
  let [hsva, set_hsva] = useState<HsvaColour>(() => rgbaToHsva(safe_rgba))
  let hue_bar_ref = useRef<HTMLDivElement>(null)
  let [is_mobile, set_is_mobile] = useState<boolean>(() => typeof window !== 'undefined' ? window.innerWidth < 768 : false)
  let [is_open, set_is_open] = useState<boolean>(false)
  let popover_ref = useRef<HTMLDivElement>(null)
  let [popover_pos, set_popover_pos] = useState<{ left: number; top: number }>({ left: 16, top: 16 })
  let [rgba_draft, set_rgba_draft] = useState<string>(safe_rgba_str)
  let sv_pad_ref = useRef<HTMLDivElement>(null)
  let trigger_ref = useRef<HTMLButtonElement>(null)

  //Function body
  let syncFromExternalColour = useCallback((arg0_raw: string) => {
    let parsed = parseCssColour(arg0_raw) || { a: 1, b: 255, g: 255, r: 255 }
    let formatted = formatRgbaColour(parsed)
    let current_rgba = hsvaToRgba(hsva.h, hsva.s, hsva.v, hsva.a)
    let current_formatted = formatRgbaColour(current_rgba)
    if (formatted !== current_formatted)
      set_hsva(rgbaToHsva(parsed))
    set_rgba_draft(formatted)
  }, [hsva.a, hsva.h, hsva.s, hsva.v])

  let recomputePopoverPos = useCallback(() => {
    if (typeof window === 'undefined')
      return
    let mobile_now = window.innerWidth < 768
    set_is_mobile(mobile_now)
    if (mobile_now || !trigger_ref.current)
      return

    let tr = trigger_ref.current.getBoundingClientRect()
    let vw = window.innerWidth
    let vh = window.innerHeight
    let pop_h = popover_ref.current?.offsetHeight || POPOVER_EST_HEIGHT

    let left = Math.max(12, Math.min(vw - POPOVER_WIDTH - 12, tr.right - POPOVER_WIDTH))
    let top = tr.bottom + 6
    if (top + pop_h > vh - 12)
      top = Math.max(12, tr.top - pop_h - 6)

    set_popover_pos({ left: Math.round(left), top: Math.round(top) })
  }, [])

  useEffect(() => {
    if (!is_open)
      return
    let raf_id = requestAnimationFrame(() => recomputePopoverPos())
    let handle_resize = () => recomputePopoverPos()
    let handle_keydown = (arg0_e: KeyboardEvent) => {
      if (arg0_e.key === 'Escape')
        set_is_open(false)
    }
    let handle_pointer_down = (arg0_e: PointerEvent) => {
      let target = arg0_e.target as Node | null
      if (!target)
        return
      if (popover_ref.current?.contains(target) || trigger_ref.current?.contains(target))
        return
      set_is_open(false)
    }

    window.addEventListener('resize', handle_resize)
    window.addEventListener('keydown', handle_keydown)
    if (!is_mobile)
      window.addEventListener('pointerdown', handle_pointer_down, true)

    return () => {
      cancelAnimationFrame(raf_id)
      window.removeEventListener('resize', handle_resize)
      window.removeEventListener('keydown', handle_keydown)
      window.removeEventListener('pointerdown', handle_pointer_down, true)
    }
  }, [is_mobile, is_open, recomputePopoverPos])

  let emitHsva = (arg0_next: HsvaColour) => {
    let next_rgba = hsvaToRgba(arg0_next.h, arg0_next.s, arg0_next.v, arg0_next.a)
    let next_str = formatRgbaColour(next_rgba)
    set_hsva(arg0_next)
    set_rgba_draft(next_str)
    on_change(next_str)
  }

  let updateAlphaFromClient = (arg0_client_y: number) => {
    let bar = alpha_bar_ref.current
    if (!bar)
      return
    let rect = bar.getBoundingClientRect()
    let frac = Math.max(0, Math.min(1, 1 - (arg0_client_y - rect.top)/Math.max(1, rect.height)))
    let next_a = Math.round(frac*100)/100
    emitHsva({ a: next_a, h: hsva.h, s: hsva.s, v: hsva.v })
  }

  let updateSvFromClient = (arg0_client_x: number, arg1_client_y: number) => {
    let pad = sv_pad_ref.current
    if (!pad)
      return
    let rect = pad.getBoundingClientRect()
    let next_s = Math.max(0, Math.min(1, (arg0_client_x - rect.left)/Math.max(1, rect.width)))
    let next_v = Math.max(0, Math.min(1, 1 - (arg1_client_y - rect.top)/Math.max(1, rect.height)))
    emitHsva({ a: hsva.a, h: hsva.h, s: next_s, v: next_v })
  }

  let updateHueFromClient = (arg0_client_x: number) => {
    let bar = hue_bar_ref.current
    if (!bar)
      return
    let rect = bar.getBoundingClientRect()
    let frac = Math.max(0, Math.min(1, (arg0_client_x - rect.left)/Math.max(1, rect.width)))
    emitHsva({ a: hsva.a, h: frac*360, s: hsva.s, v: hsva.v })
  }

  let handleAlphaPointerDown = (arg0_e: React.PointerEvent<HTMLDivElement>) => {
    arg0_e.preventDefault()
    arg0_e.stopPropagation()
    arg0_e.currentTarget.setPointerCapture(arg0_e.pointerId)
    updateAlphaFromClient(arg0_e.clientY)
  }

  let handleAlphaPointerMove = (arg0_e: React.PointerEvent<HTMLDivElement>) => {
    if (!arg0_e.currentTarget.hasPointerCapture(arg0_e.pointerId))
      return
    arg0_e.preventDefault()
    updateAlphaFromClient(arg0_e.clientY)
  }

  let handleSvPointerDown = (arg0_e: React.PointerEvent<HTMLDivElement>) => {
    arg0_e.preventDefault()
    arg0_e.stopPropagation()
    arg0_e.currentTarget.setPointerCapture(arg0_e.pointerId)
    updateSvFromClient(arg0_e.clientX, arg0_e.clientY)
  }

  let handleSvPointerMove = (arg0_e: React.PointerEvent<HTMLDivElement>) => {
    if (!arg0_e.currentTarget.hasPointerCapture(arg0_e.pointerId))
      return
    arg0_e.preventDefault()
    updateSvFromClient(arg0_e.clientX, arg0_e.clientY)
  }

  let handleHuePointerDown = (arg0_e: React.PointerEvent<HTMLDivElement>) => {
    arg0_e.preventDefault()
    arg0_e.stopPropagation()
    arg0_e.currentTarget.setPointerCapture(arg0_e.pointerId)
    updateHueFromClient(arg0_e.clientX)
  }

  let handleHuePointerMove = (arg0_e: React.PointerEvent<HTMLDivElement>) => {
    if (!arg0_e.currentTarget.hasPointerCapture(arg0_e.pointerId))
      return
    arg0_e.preventDefault()
    updateHueFromClient(arg0_e.clientX)
  }

  let handleRgbaInputChange = (arg0_raw: string) => {
    set_rgba_draft(arg0_raw)
    let parsed = parseCssColour(arg0_raw)
    if (parsed) {
      let next_str = formatRgbaColour(parsed)
      set_hsva(rgbaToHsva(parsed))
      on_change(next_str)
    }
  }

  let handleRgbaInputBlur = () => {
    let parsed = parseCssColour(rgba_draft)
    if (parsed)
      set_rgba_draft(formatRgbaColour(parsed))
    else
      set_rgba_draft(safe_rgba_str)
  }

  let handleToggleOpen = (arg0_e: React.MouseEvent<HTMLButtonElement>) => {
    arg0_e.stopPropagation()
    if (!is_open) {
      syncFromExternalColour(safe_rgba_str)
      recomputePopoverPos()
    }
    set_is_open((arg0_prev) => !arg0_prev)
  }

  let active_rgba = hsvaToRgba(hsva.h, hsva.s, hsva.v, hsva.a)
  let active_rgba_str = formatRgbaColour(active_rgba)
  let active_opaque_css = `rgb(${active_rgba.r}, ${active_rgba.g}, ${active_rgba.b})`
  let active_transparent_css = `rgba(${active_rgba.r}, ${active_rgba.g}, ${active_rgba.b}, 0)`
  let alpha_pct = Math.round(hsva.a*100)
  let pure_hue_css = `hsl(${Math.round(hsva.h)}, 100%, 50%)`
  let preset_cols = Math.max(1, Math.min(9, presets.length))

  let default_trigger_size = trigger_variant === 'icon' ? 'w-5 h-5' : 'w-4 h-4'
  let trigger_size_class = trigger_class ? trigger_class : default_trigger_size

  let picker_body = (
    <div className="space-y-2.5 select-none font-sans">
      {/* Left-Hand Vertical Opacity Slider + 2D Saturation/Value Pad */}
      <div className="flex items-stretch gap-2">
        <div
          ref={alpha_bar_ref}
          data-color-picker-alpha-bar="true"
          role="slider"
          aria-label="Opacity"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={alpha_pct}
          title={`Opacity: ${alpha_pct}%`}
          onPointerDown={handleAlphaPointerDown}
          onPointerMove={handleAlphaPointerMove}
          className={`relative ${is_mobile ? 'w-6 h-44' : 'w-4 h-32'} border border-border cursor-ns-resize shrink-0`}
          style={{
            ...CHECKERBOARD_STYLE,
            touchAction: 'none',
          }}
        >
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background: `linear-gradient(to bottom, ${active_opaque_css} 0%, ${active_transparent_css} 100%)`,
            }}
          />
          <div
            className="pointer-events-none"
            style={{
              backgroundColor: '#ffffff',
              border: '1px solid rgba(0, 0, 0, 0.85)',
              height: '6px',
              left: '-1px',
              position: 'absolute',
              right: '-1px',
              top: `${(1 - hsva.a)*100}%`,
              transform: 'translateY(-50%)',
            }}
          />
        </div>

        <div
          ref={sv_pad_ref}
          onPointerDown={handleSvPointerDown}
          onPointerMove={handleSvPointerMove}
          className={`relative flex-1 min-w-0 border border-border cursor-crosshair overflow-hidden ${is_mobile ? 'h-44' : 'h-32'}`}
          style={{
            backgroundClip: 'padding-box',
            backgroundColor: pure_hue_css,
            backgroundImage: 'linear-gradient(to top, #000000, transparent), linear-gradient(to right, #ffffff, transparent)',
            touchAction: 'none',
          }}
        >
          <div
            className="pointer-events-none"
            style={{
              border: '2px solid #ffffff',
              boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.85)',
              height: '12px',
              left: `${hsva.s*100}%`,
              position: 'absolute',
              top: `${(1 - hsva.v)*100}%`,
              transform: 'translate(-50%, -50%)',
              width: '12px',
            }}
          />
        </div>
      </div>

      {/* Hue Slider Bar */}
      <div
        ref={hue_bar_ref}
        onPointerDown={handleHuePointerDown}
        onPointerMove={handleHuePointerMove}
        className={`relative w-full border border-border cursor-ew-resize ${is_mobile ? 'h-6' : 'h-4'}`}
        style={{
          background: 'linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)',
          backgroundClip: 'padding-box',
          touchAction: 'none',
        }}
      >
        <div
          className="pointer-events-none"
          style={{
            backgroundColor: '#ffffff',
            border: '1px solid rgba(0, 0, 0, 0.85)',
            bottom: '-1px',
            left: `${(hsva.h/360)*100}%`,
            position: 'absolute',
            top: '-1px',
            transform: 'translateX(-50%)',
            width: '6px',
          }}
        />
      </div>

      {/* Live Preview Swatch + RGBA Input + Optional Auto */}
      <div className="flex items-center gap-1.5">
        <div
          data-color-picker-preview-swatch="true"
          className={`${is_mobile ? 'w-8 h-8' : 'w-7 h-7'} border border-border shrink-0`}
          style={buildSwatchStyle(active_rgba, active_rgba_str, 'padding-box')}
          title={active_rgba_str}
        />
        <input
          type="text"
          data-color-picker-rgba-input="true"
          value={rgba_draft}
          onChange={(arg0_e) => handleRgbaInputChange(arg0_e.target.value)}
          onBlur={handleRgbaInputBlur}
          maxLength={32}
          spellCheck={false}
          aria-label="RGBA colour"
          className={`flex-1 min-w-0 ${is_mobile ? 'h-8' : 'h-7'} px-2 bg-background border border-border rounded-none text-xs font-medium tabular-nums text-foreground focus:outline-none focus:ring-1 focus:ring-ring`}
        />
        {allow_auto && (
          <button
            type="button"
            onClick={() => {
              on_change('auto')
              set_is_open(false)
            }}
            className={`${is_mobile ? 'h-8 px-2.5' : 'h-7 px-2'} inline-flex items-center justify-center text-xs font-medium rounded-none border cursor-pointer transition-colors shrink-0 ${
              is_auto
                ? 'bg-primary text-primary-foreground border-primary font-bold'
                : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
            }`}
          >
            {auto_label}
          </button>
        )}
      </div>

      {/* Preset Swatches (1:1 squares) */}
      <div
        className={`grid ${is_mobile ? 'gap-1.5' : (preset_cols <= 8 ? 'gap-1.5' : 'gap-1')}`}
        style={{ gridTemplateColumns: `repeat(${preset_cols}, minmax(0, 1fr))` }}
      >
        {presets.map((arg0_p) => {
          let parsed_p = parseCssColour(arg0_p.hex) || { a: 1, b: 255, g: 255, r: 255 }
          let rgba_p = formatRgbaColour(parsed_p)
          let selected = !is_auto && areCssColoursEqual(active_rgba_str, rgba_p)
          return (
            <button
              key={arg0_p.hex}
              type="button"
              data-color-picker-preset="true"
              data-ui-micro="true"
              title={arg0_p.label || rgba_p}
              onClick={() => {
                set_hsva(rgbaToHsva(parsed_p))
                set_rgba_draft(rgba_p)
                on_change(rgba_p)
              }}
              className={`aspect-square w-full border rounded-none cursor-pointer p-0 transition-opacity ${
                selected ? 'border-primary ring-1 ring-primary' : 'border-foreground/30 hover:opacity-85'
              }`}
              style={buildSwatchStyle(parsed_p, rgba_p, 'padding-box')}
            />
          )
        })}
      </div>
    </div>
  )

  let portal_layer = is_open && typeof document !== 'undefined'
    ? createPortal(
      is_mobile ? (
        <div
          data-color-picker-modal="true"
          onClick={() => set_is_open(false)}
          onMouseDown={(arg0_e) => arg0_e.stopPropagation()}
          className="fixed inset-0 z-[9600] bg-black/65 backdrop-blur-xs flex items-center justify-center p-3 font-sans"
        >
          <div
            ref={popover_ref}
            onClick={(arg0_e) => arg0_e.stopPropagation()}
            className="w-full max-w-[360px] bg-card/95 backdrop-blur-md border border-border shadow-2xl rounded-none text-card-foreground flex flex-col"
          >
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-border">
              <div className="flex items-center gap-1.5 min-w-0">
                <Icon name="palette" size={16} className="text-primary shrink-0" />
                <span className="font-bold text-sm truncate">{label}</span>
              </div>
              <button
                type="button"
                onClick={() => set_is_open(false)}
                className="w-7 h-7 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer transition-colors"
                aria-label="Close colour picker"
              >
                <Icon name="close" size={16} />
              </button>
            </div>
            <div className="p-3 space-y-3">
              {picker_body}
              <button
                type="button"
                onClick={() => set_is_open(false)}
                className="w-full h-8 inline-flex items-center justify-center bg-primary text-primary-foreground border border-primary hover:brightness-110 text-xs font-bold uppercase tracking-wide rounded-none cursor-pointer transition-all"
              >
                {done_label}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          ref={popover_ref}
          data-color-picker-popover="true"
          onMouseDown={(arg0_e) => arg0_e.stopPropagation()}
          onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
          onContextMenu={(arg0_e) => arg0_e.stopPropagation()}
          className="fixed z-[9500] bg-card/95 backdrop-blur-md border border-border shadow-2xl rounded-none p-2.5 text-card-foreground font-sans"
          style={{
            left: `${popover_pos.left}px`,
            top: `${popover_pos.top}px`,
            width: `${POPOVER_WIDTH}px`,
          }}
        >
          <div className="flex items-center justify-between pb-1.5 mb-2 border-b border-border/70">
            <div className="flex items-center gap-1.5 min-w-0">
              <Icon name="palette" size={14} className="text-primary shrink-0" />
              <span className="font-bold text-xs truncate">{label}</span>
            </div>
            <button
              type="button"
              onClick={() => set_is_open(false)}
              className="w-6 h-6 flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer transition-colors"
              aria-label="Close colour picker"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
          {picker_body}
        </div>
      ),
      document.body
    )
    : null

  //Return statement
  return (
    <span className={`inline-flex items-center ${class_name}`}>
      <button
        ref={trigger_ref}
        type="button"
        data-color-picker-trigger="true"
        data-ui-micro="true"
        onClick={handleToggleOpen}
        title={title}
        aria-label={title}
        aria-expanded={is_open}
        className={
          trigger_variant === 'icon'
            ? `${trigger_size_class} min-w-[1rem] min-h-[1rem] border border-border bg-background hover:bg-muted rounded-none cursor-pointer shrink-0 flex items-center justify-center transition-colors`
            : `${trigger_size_class} min-w-[1rem] min-h-[1rem] border border-border rounded-none cursor-pointer shrink-0 p-0 transition-opacity hover:opacity-90`
        }
        style={trigger_variant === 'swatch' ? buildSwatchStyle(safe_rgba, safe_rgba_str, 'border-box') : undefined}
      >
        {trigger_variant === 'icon' && (
          <Icon name="colorize" size={13} className="text-foreground pointer-events-none" />
        )}
      </button>
      {portal_layer}
    </span>
  )
}

export default ColorPicker
