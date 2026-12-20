/**
 * Transparent, draggable, customisable Overlay Date rendered when the Timeline Bar is undocked.
 * Supports customisable date formats, 4-way text alignment (Left, Centre, Right, Justified with
 * automatic exact glyph-measured slot widths + adjustable padding), right-click Appearance
 * customisation, and a bottom-left arrow icon to redock the timeline bar.
 *
 * @module core/ui/bottombar/overlay_date_panel
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_OVERLAY_DATE_CONFIG,
  type OverlayDateConfig,
  type OverlayDateFormat,
  type OverlayDateTextAlign,
} from '@framework/geopng/types.ts'
import { computeCssColourLuminance } from '@framework/utils/colour_utils.ts'
import { UfDate } from '@framework/utils/uf_date.ts'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'
import { OverlayDateAppearancePanel } from './overlay_date_appearance_panel'
import { buildFormattedOverlayDate } from './overlay_date_utils'

export interface OverlayDatePanelProps {
  config: OverlayDateConfig
  currentYear: number
  isHeadlessExport?: boolean
  isLightMode?: boolean
  isPlaying?: boolean
  isTimelapseExporting?: boolean
  onRedock: () => void
  setConfig: React.Dispatch<React.SetStateAction<OverlayDateConfig>>
}


/**
 * Computes perceived luminance (0..255) for a hex or RGB/RGBA colour string.
 *
 * @param {string} arg0_colour
 *
 * @returns {number}
 */
function hexLuminance (arg0_colour: string): number {
  //Return statement
  return computeCssColourLuminance(arg0_colour, 255)
}


/**
 * Transparent draggable Overlay Date component with custom formats, alignment, and redock button.
 *
 * @param {OverlayDatePanelProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let OverlayDatePanel: React.FC<OverlayDatePanelProps> = function (arg0_props) {
  //Convert from parameters
  let config = arg0_props.config
  let current_year = arg0_props.currentYear
  let is_headless_export = Boolean(arg0_props.isHeadlessExport)
  let is_light_mode = Boolean(arg0_props.isLightMode)
  let is_playing = Boolean(arg0_props.isPlaying)
  let is_timelapse_exporting = Boolean(arg0_props.isTimelapseExporting)
  let on_redock = arg0_props.onRedock
  let set_config = arg0_props.setConfig

  //Declare local instance variables
  let [appearance_anchor, set_appearance_anchor] = useState<{ x: number; y: number } | null>(null)
  let container_ref = useRef<HTMLDivElement>(null)
  let [font_ready_tick, set_font_ready_tick] = useState<number>(0)
  let [is_dragging, set_is_dragging] = useState<boolean>(false)
  let [is_hovered, set_is_hovered] = useState<boolean>(false)
  let right_down_pos_ref = useRef<{ x: number; y: number } | null>(null)
  let { t } = useLocalisation()
  let od_t = (t.timeline as any)?.overlayDate || {}
  let [viewport, set_viewport] = useState<{ h: number; w: number }>(() => ({
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
    w: typeof window !== 'undefined' ? window.innerWidth : 1600,
  }))

  let date_format: OverlayDateFormat = config.dateFormat || DEFAULT_OVERLAY_DATE_CONFIG.dateFormat
  let font_size = Math.max(14, Math.min(72, Math.round(config.fontSize || DEFAULT_OVERLAY_DATE_CONFIG.fontSize)))
  let justified_padding = Math.max(0, Math.min(48, Math.round(config.justifiedPadding ?? DEFAULT_OVERLAY_DATE_CONFIG.justifiedPadding)))
  let text_align: OverlayDateTextAlign = config.textAlign || DEFAULT_OVERLAY_DATE_CONFIG.textAlign

  //Function body
  useEffect(() => {
    let handleResize = () => {
      set_viewport({ h: window.innerHeight, w: window.innerWidth })
    }
    window.addEventListener('resize', handleResize)
    let mounted = true
    if (typeof document !== 'undefined' && document.fonts && document.fonts.status !== 'loaded') {
      document.fonts.ready.then(() => {
        if (mounted)
          set_font_ready_tick((arg0_prev) => arg0_prev + 1)
      }).catch(() => {})
    }
    return () => {
      mounted = false
      window.removeEventListener('resize', handleResize)
    }
  }, [])

  //Window-level right-click capture so right-clicking opens Appearance EVEN WHEN LOCKED
  useEffect(() => {
    if (is_headless_export)
      return

    let handleMouseDown = (arg0_e: MouseEvent) => {
      if (arg0_e.button === 2)
        right_down_pos_ref.current = { x: arg0_e.clientX, y: arg0_e.clientY }
    }

    let handleContextMenu = (arg0_e: MouseEvent) => {
      let el = container_ref.current
      if (!el)
        return
      let down = right_down_pos_ref.current
      if (down && Math.hypot(arg0_e.clientX - down.x, arg0_e.clientY - down.y) > 6)
        return

      let rect = el.getBoundingClientRect()
      let inside =
        arg0_e.clientX >= rect.left &&
        arg0_e.clientX <= rect.right &&
        arg0_e.clientY >= rect.top &&
        arg0_e.clientY <= rect.bottom

      if (inside) {
        arg0_e.preventDefault()
        arg0_e.stopPropagation()
        set_appearance_anchor({ x: arg0_e.clientX + 8, y: arg0_e.clientY + 8 })
      }
    }

    window.addEventListener('mousedown', handleMouseDown, true)
    window.addEventListener('contextmenu', handleContextMenu, true)
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true)
      window.removeEventListener('contextmenu', handleContextMenu, true)
    }
  }, [is_headless_export])

  let formatted = useMemo(() => {
    void font_ready_tick
    let d_obj = UfDate.fromFractionalYear(current_year)
    return buildFormattedOverlayDate(d_obj, date_format, font_size, 700)
  }, [current_year, date_format, font_ready_tick, font_size])

  let slot_count = formatted.slots.length
  let is_space_sep = formatted.separator === ' '
  let justified_content_w = useMemo(() => {
    let total = 0
    for (let i = 0; i < formatted.slots.length; i++) {
      total += formatted.slots[i].maxGlyphWidth
      if (i > 0)
        total += is_space_sep ? justified_padding : (formatted.separatorWidth + justified_padding)
    }
    return total
  }, [formatted, is_space_sep, justified_padding])

  let content_w = text_align === 'justified' ? justified_content_w : formatted.maxFullWidth
  let est_width = Math.max(80, content_w + 20)
  let est_height = Math.round(font_size*1.45 + 12)

  let default_left = Math.max(12, Math.round((viewport.w - est_width)/2))
  let default_bottom = 20
  let raw_left = config.position !== null ? config.position.left : default_left
  let raw_bottom = config.position !== null ? config.position.bottom : default_bottom
  let panel_left = Math.max(8, Math.min(Math.max(8, viewport.w - Math.min(est_width, viewport.w - 16) - 8), Math.round(raw_left)))
  let panel_bottom = Math.max(8, Math.min(Math.max(8, viewport.h - est_height - 8), Math.round(raw_bottom)))
  let panel_top = viewport.h - panel_bottom - est_height
  let place_handle_below = panel_top < 32

  let handleBodyPointerDown = useCallback((arg0_e: React.PointerEvent<HTMLDivElement>) => {
    if (arg0_e.button !== 0 || config.locked || is_headless_export)
      return
    let target = arg0_e.target as HTMLElement | null
    if (target && target.closest('button'))
      return
    arg0_e.preventDefault()
    arg0_e.stopPropagation()

    let start_x = arg0_e.clientX
    let start_y = arg0_e.clientY
    let orig_left = panel_left
    let orig_bottom = panel_bottom
    let raf_id = 0
    let pending_left = orig_left
    let pending_bottom = orig_bottom
    let moved = false
    let rect_w = container_ref.current?.offsetWidth || est_width
    let rect_h = container_ref.current?.offsetHeight || est_height

    let handleMove = (arg0_mv: PointerEvent) => {
      let dx = arg0_mv.clientX - start_x
      let dy = arg0_mv.clientY - start_y
      if (!moved && Math.hypot(dx, dy) > 3) {
        moved = true
        set_is_dragging(true)
      }
      if (!moved)
        return

      pending_left = Math.max(8, Math.min(window.innerWidth - rect_w - 8, Math.round(orig_left + dx)))
      pending_bottom = Math.max(8, Math.min(window.innerHeight - rect_h - 8, Math.round(orig_bottom - dy)))

      if (!raf_id) {
        raf_id = requestAnimationFrame(() => {
          raf_id = 0
          set_config((arg0_prev) => ({
            ...arg0_prev,
            position: { bottom: pending_bottom, left: pending_left },
          }))
        })
      }
    }

    let handleUp = () => {
      if (raf_id)
        cancelAnimationFrame(raf_id)
      if (moved) {
        set_config((arg0_prev) => ({
          ...arg0_prev,
          position: { bottom: pending_bottom, left: pending_left },
        }))
      }
      set_is_dragging(false)
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
  }, [config.locked, est_height, est_width, is_headless_export, panel_bottom, panel_left, set_config])

  let resolved_font_colour = config.fontColour === 'auto'
    ? (is_light_mode ? '#0f0f0f' : '#ffffff')
    : config.fontColour
  let is_light_text = hexLuminance(resolved_font_colour) >= 115
  let text_shadow = config.showTextHalo
    ? (is_light_text
      ? '0 0 3px rgba(0,0,0,0.92), 1px 1px 2px rgba(0,0,0,0.88), -1px -1px 2px rgba(0,0,0,0.88)'
      : '0 0 3px rgba(255,255,255,0.92), 1px 1px 2px rgba(255,255,255,0.88), -1px -1px 2px rgba(255,255,255,0.88)')
    : 'none'
  let bg_op = Math.max(0, Math.min(0.95, config.backgroundOpacity || 0))
  let bg_css = bg_op > 0.004
    ? (is_light_mode ? `rgba(248, 248, 250, ${bg_op})` : `rgba(12, 12, 14, ${bg_op})`)
    : 'transparent'

  let show_edit_chrome = !config.locked && !is_playing && !is_headless_export && !is_timelapse_exporting && (is_hovered || is_dragging)

  //Return statement
  return (
    <>
      <div
        ref={container_ref}
        data-overlay-date-panel="true"
        data-overlay-date-align-active={text_align}
        data-overlay-date-format-active={date_format}
        onPointerEnter={() => set_is_hovered(true)}
        onPointerLeave={() => set_is_hovered(false)}
        onPointerDown={handleBodyPointerDown}
        className={`fixed z-[26] select-none font-sans px-2.5 py-1 ${
          config.locked ? 'pointer-events-none' : (is_dragging ? 'cursor-grabbing' : 'cursor-grab')
        }`}
        style={{
          backgroundColor: bg_css,
          bottom: `${panel_bottom}px`,
          left: `${panel_left}px`,
        }}
      >
        {/* Subtle hover dashed border */}
        {show_edit_chrome && (
          <div
            className="border border-dashed border-foreground/35 pointer-events-none"
            style={{ inset: '0px', position: 'absolute' }}
          />
        )}

        {/* Top-Right Hover Handle + Bottom-Left Redock Arrow */}
        {show_edit_chrome && (
          <div
            data-overlay-date-handle="true"
            className="z-20 flex items-center gap-1.5 pl-2 pr-1 h-6 bg-card/95 backdrop-blur-md border border-border shadow-md text-xs text-muted-foreground whitespace-nowrap select-none"
            style={{
              position: 'absolute',
              right: '0px',
              ...(place_handle_below ? { bottom: '-24px' } : { top: '-24px' }),
            }}
          >
            <Icon name="drag_indicator" size={14} className="text-primary shrink-0" />
            <span>{od_t.rightClickHint || 'Right-click for Appearance'}</span>
            <button
              type="button"
              data-overlay-date-redock="true"
              onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
              onClick={(arg0_e) => {
                arg0_e.stopPropagation()
                on_redock()
              }}
              className="w-6 h-6 -mr-1 inline-flex items-center justify-center border-l border-border text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer transition-colors"
              title={od_t.redockTimeline || 'Redock Timeline Bar'}
              aria-label={od_t.redockTimeline || 'Redock Timeline Bar'}
            >
              <Icon name="south_west" size={14} />
            </button>
          </div>
        )}

        {/* Date Content (Justified glyph-measured slots OR Left/Centre/Right aligned text) */}
        {text_align === 'justified' ? (
          <div
            className="flex items-baseline font-bold leading-tight tabular-nums whitespace-nowrap"
            style={{
              color: resolved_font_colour,
              fontSize: `${font_size}px`,
              textShadow: text_shadow,
            }}
          >
            {formatted.slots.map((arg0_slot, arg1_idx) => {
              let slot_align: 'center' | 'left' | 'right' =
                slot_count === 1
                  ? 'center'
                  : arg1_idx === 0
                    ? 'left'
                    : arg1_idx === slot_count - 1
                      ? 'right'
                      : 'center'
              let pad_half = justified_padding/2

              return (
                <React.Fragment key={`${arg0_slot.key}_${arg1_idx}`}>
                  {arg1_idx > 0 && (
                    is_space_sep ? (
                      <span
                        className="inline-block shrink-0"
                        style={{ width: `${justified_padding}px` }}
                      />
                    ) : (
                      <span
                        className="inline-block text-center shrink-0"
                        style={{
                          paddingLeft: `${pad_half}px`,
                          paddingRight: `${pad_half}px`,
                        }}
                      >
                        {formatted.separator}
                      </span>
                    )
                  )}
                  <span
                    data-overlay-date-part={arg0_slot.key}
                    className="inline-block shrink-0"
                    style={{
                      textAlign: slot_align,
                      width: `${arg0_slot.maxGlyphWidth}px`,
                    }}
                  >
                    {arg0_slot.text}
                  </span>
                </React.Fragment>
              )
            })}
          </div>
        ) : (
          <div
            className="font-bold leading-tight tabular-nums whitespace-nowrap"
            style={{
              color: resolved_font_colour,
              fontSize: `${font_size}px`,
              minWidth: `${formatted.maxFullWidth}px`,
              textAlign: text_align,
              textShadow: text_shadow,
            }}
          >
            {formatted.fullText}
          </div>
        )}
      </div>

      {/* Right-Click Appearance Panel */}
      {appearance_anchor && !is_headless_export && (
        <OverlayDateAppearancePanel
          anchor={appearance_anchor}
          config={config}
          onClose={() => set_appearance_anchor(null)}
          onRedock={on_redock}
          setConfig={set_config}
        />
      )}
    </>
  )
}

export default OverlayDatePanel
