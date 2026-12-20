/**
 * Uniform Dataview custom colour picker replacing native `<input type="color">`.
 * Renders an anchored floating popover on desktop and a touch-friendly themed modal on mobile.
 *
 * @module core/ui/components/color_picker
 */

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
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
  onChange: (arg0_hex: string) => void
  presets?: ColorPickerPreset[]
  title?: string
  triggerClassName?: string
  triggerVariant?: 'icon' | 'swatch'
  value: string
}

interface HsvColour {
  h: number // 0..360
  s: number // 0..1
  v: number // 0..1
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

let POPOVER_EST_HEIGHT = 278
let POPOVER_WIDTH = 248


/**
 * Normalises a 3- or 6-digit hex colour string into lowercase `#rrggbb`, returning `null` if invalid.
 *
 * @param {string} arg0_raw
 *
 * @returns {string | null}
 */
function normaliseHexInput (arg0_raw: string): string | null {
  //Convert from parameters
  let cleaned = String(arg0_raw || '').trim().replace(/^#/, '')

  //Guard clauses
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    let expanded = `${cleaned[0]}${cleaned[0]}${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}`
    return `#${expanded.toLowerCase()}`
  }
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned))
    return null

  //Return statement
  return `#${cleaned.toLowerCase()}`
}


/**
 * Converts a `#rrggbb` hex colour string into HSV (`h` in 0..360, `s` and `v` in 0..1).
 *
 * @param {string} arg0_hex
 *
 * @returns {HsvColour}
 */
function hexToHsv (arg0_hex: string): HsvColour {
  //Convert from parameters
  let norm = normaliseHexInput(arg0_hex) || '#ffffff'

  //Declare local instance variables
  let b = parseInt(norm.slice(5, 7), 16)/255
  let g = parseInt(norm.slice(3, 5), 16)/255
  let r = parseInt(norm.slice(1, 3), 16)/255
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
  return { h, s, v }
}


/**
 * Converts an HSV colour into a lowercase `#rrggbb` hex string.
 *
 * @param {number} arg0_h
 * @param {number} arg1_s
 * @param {number} arg2_v
 *
 * @returns {string}
 */
function hsvToHex (arg0_h: number, arg1_s: number, arg2_v: number): string {
  //Convert from parameters
  let h = ((arg0_h%360) + 360)%360
  let s = Math.max(0, Math.min(1, arg1_s))
  let v = Math.max(0, Math.min(1, arg2_v))

  //Declare local instance variables
  let c = v*s
  let m = v - c
  let x = c*(1 - Math.abs(((h/60)%2) - 1))
  let r1 = 0
  let g1 = 0
  let b1 = 0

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

  let toHex = (arg0_ch: number) => Math.max(0, Math.min(255, Math.round((arg0_ch + m)*255))).toString(16).padStart(2, '0')

  //Return statement
  return `#${toHex(r1)}${toHex(g1)}${toHex(b1)}`
}


/**
 * Custom Dataview colour picker component supporting desktop popovers and mobile modals.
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
  let safe_hex = normaliseHexInput(arg0_props.value) || '#ffffff'

  //Declare local instance variables
  let [hex_draft, set_hex_draft] = useState<string>(safe_hex.toUpperCase())
  let [hsv, set_hsv] = useState<HsvColour>(() => hexToHsv(safe_hex))
  let hue_bar_ref = useRef<HTMLDivElement>(null)
  let [is_mobile, set_is_mobile] = useState<boolean>(() => typeof window !== 'undefined' ? window.innerWidth < 768 : false)
  let [is_open, set_is_open] = useState<boolean>(false)
  let popover_ref = useRef<HTMLDivElement>(null)
  let [popover_pos, set_popover_pos] = useState<{ left: number; top: number }>({ left: 16, top: 16 })
  let sv_pad_ref = useRef<HTMLDivElement>(null)
  let trigger_ref = useRef<HTMLButtonElement>(null)

  //Function body
  let syncFromExternalHex = useCallback((arg0_hex: string) => {
    let norm = normaliseHexInput(arg0_hex) || '#ffffff'
    let current_hex = hsvToHex(hsv.h, hsv.s, hsv.v)
    if (norm !== current_hex)
      set_hsv(hexToHsv(norm))
    set_hex_draft(norm.toUpperCase())
  }, [hsv.h, hsv.s, hsv.v])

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

  useLayoutEffect(() => {
    if (!is_open)
      return
    recomputePopoverPos()
  }, [is_open, recomputePopoverPos])

  useEffect(() => {
    if (!is_open)
      return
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
      window.removeEventListener('resize', handle_resize)
      window.removeEventListener('keydown', handle_keydown)
      window.removeEventListener('pointerdown', handle_pointer_down, true)
    }
  }, [is_mobile, is_open, recomputePopoverPos])

  let emitHsv = (arg0_next: HsvColour) => {
    let next_hex = hsvToHex(arg0_next.h, arg0_next.s, arg0_next.v)
    set_hsv(arg0_next)
    set_hex_draft(next_hex.toUpperCase())
    on_change(next_hex)
  }

  let updateSvFromClient = (arg0_client_x: number, arg1_client_y: number) => {
    let pad = sv_pad_ref.current
    if (!pad)
      return
    let rect = pad.getBoundingClientRect()
    let next_s = Math.max(0, Math.min(1, (arg0_client_x - rect.left)/Math.max(1, rect.width)))
    let next_v = Math.max(0, Math.min(1, 1 - (arg1_client_y - rect.top)/Math.max(1, rect.height)))
    emitHsv({ h: hsv.h, s: next_s, v: next_v })
  }

  let updateHueFromClient = (arg0_client_x: number) => {
    let bar = hue_bar_ref.current
    if (!bar)
      return
    let rect = bar.getBoundingClientRect()
    let frac = Math.max(0, Math.min(1, (arg0_client_x - rect.left)/Math.max(1, rect.width)))
    emitHsv({ h: frac*360, s: hsv.s, v: hsv.v })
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

  let handleHexInputChange = (arg0_raw: string) => {
    set_hex_draft(arg0_raw)
    let norm = normaliseHexInput(arg0_raw)
    if (norm) {
      set_hsv(hexToHsv(norm))
      on_change(norm)
    }
  }

  let handleHexInputBlur = () => {
    let norm = normaliseHexInput(hex_draft)
    if (norm)
      set_hex_draft(norm.toUpperCase())
    else
      set_hex_draft(safe_hex.toUpperCase())
  }

  let handleToggleOpen = (arg0_e: React.MouseEvent<HTMLButtonElement>) => {
    arg0_e.stopPropagation()
    if (!is_open)
      syncFromExternalHex(safe_hex)
    set_is_open((arg0_prev) => !arg0_prev)
  }

  let active_hex = hsvToHex(hsv.h, hsv.s, hsv.v)
  let pure_hue_css = `hsl(${Math.round(hsv.h)}, 100%, 50%)`

  let picker_body = (
    <div className="space-y-2.5 select-none font-sans">
      {/* 2D Saturation/Value Pad */}
      <div
        ref={sv_pad_ref}
        onPointerDown={handleSvPointerDown}
        onPointerMove={handleSvPointerMove}
        className={`relative w-full border border-border cursor-crosshair overflow-hidden ${is_mobile ? 'h-44' : 'h-32'}`}
        style={{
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
            left: `${hsv.s*100}%`,
            position: 'absolute',
            top: `${(1 - hsv.v)*100}%`,
            transform: 'translate(-50%, -50%)',
            width: '12px',
          }}
        />
      </div>

      {/* Hue Slider Bar */}
      <div
        ref={hue_bar_ref}
        onPointerDown={handleHuePointerDown}
        onPointerMove={handleHuePointerMove}
        className={`relative w-full border border-border cursor-ew-resize ${is_mobile ? 'h-6' : 'h-4'}`}
        style={{
          background: 'linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)',
          touchAction: 'none',
        }}
      >
        <div
          className="pointer-events-none"
          style={{
            backgroundColor: '#ffffff',
            border: '1px solid rgba(0, 0, 0, 0.85)',
            bottom: '-1px',
            left: `${(hsv.h/360)*100}%`,
            position: 'absolute',
            top: '-1px',
            transform: 'translateX(-50%)',
            width: '6px',
          }}
        />
      </div>

      {/* Live Preview Swatch + Hex Input + Optional Auto */}
      <div className="flex items-center gap-1.5">
        <div
          className={`${is_mobile ? 'w-8 h-8' : 'w-7 h-7'} border border-border shrink-0`}
          style={{ backgroundColor: active_hex }}
          title={active_hex.toUpperCase()}
        />
        <input
          type="text"
          value={hex_draft}
          onChange={(arg0_e) => handleHexInputChange(arg0_e.target.value)}
          onBlur={handleHexInputBlur}
          maxLength={7}
          spellCheck={false}
          aria-label="Hex colour"
          className={`flex-1 min-w-0 ${is_mobile ? 'h-8' : 'h-7'} px-2 bg-background border border-border rounded-none text-xs font-medium uppercase tabular-nums text-foreground focus:outline-none focus:ring-1 focus:ring-ring`}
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

      {/* Preset Swatches */}
      <div className={`grid ${is_mobile ? 'grid-cols-9 gap-1.5' : 'grid-cols-9 gap-1'}`}>
        {presets.map((arg0_p) => {
          let norm_p = normaliseHexInput(arg0_p.hex) || arg0_p.hex
          let selected = !is_auto && active_hex.toLowerCase() === norm_p.toLowerCase()
          return (
            <button
              key={arg0_p.hex}
              type="button"
              title={arg0_p.label || norm_p.toUpperCase()}
              onClick={() => {
                set_hsv(hexToHsv(norm_p))
                set_hex_draft(norm_p.toUpperCase())
                on_change(norm_p)
              }}
              className={`${is_mobile ? 'h-7' : 'h-6'} w-full border rounded-none cursor-pointer transition-opacity ${
                selected ? 'border-primary ring-1 ring-primary' : 'border-foreground/30 hover:opacity-85'
              }`}
              style={{ backgroundColor: norm_p }}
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
            ? `w-5 h-5 border border-border bg-background hover:bg-muted rounded-none cursor-pointer shrink-0 flex items-center justify-center transition-colors ${trigger_class}`
            : `w-6 h-6 border border-border rounded-none cursor-pointer shrink-0 transition-opacity hover:opacity-90 ${trigger_class}`
        }
        style={trigger_variant === 'swatch' ? { backgroundColor: safe_hex } : undefined}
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
