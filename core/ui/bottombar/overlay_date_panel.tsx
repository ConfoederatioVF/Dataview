/**
 * Transparent, draggable, customisable Overlay Date rendered when the Timeline Bar is undocked.
 * Supports customisable date formats, 4-way text alignment (Left, Centre, Right, Justified with
 * automatic exact glyph-measured slot widths + adjustable padding), right-click Appearance
 * customisation, and a bottom-left arrow icon to redock the timeline bar.
 *
 * @module core/ui/bottombar/overlay_date_panel
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_OVERLAY_DATE_CONFIG,
  type OverlayDateConfig,
  type OverlayDateFormat,
  type OverlayDateTextAlign,
  type OverlayGraphConfig,
} from '@framework/geopng/types.ts'
import { computeCssColourLuminance } from '@framework/utils/colour_utils.ts'
import { UfDate } from '@framework/utils/uf_date.ts'
import { getUiSurfaceZ, useUiSurfaceZ } from '@framework/utils/ui_surface_z.ts'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'
import { OverlayDateAppearancePanel } from './overlay_date_appearance_panel'
import { buildFormattedOverlayDate } from './overlay_date_utils'

export let OVERLAY_DATE_RECT_EVENT = 'dataview:overlay-date-rect'

export interface OverlayDatePanelProps {
  config: OverlayDateConfig
  currentYear: number
  isHeadlessExport?: boolean
  isLightMode?: boolean
  isPlaying?: boolean
  isTimelapseExporting?: boolean
  onRedock: () => void
  overlayGraphConfig?: OverlayGraphConfig
  setConfig: React.Dispatch<React.SetStateAction<OverlayDateConfig>>
  setOverlayGraphConfig?: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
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
  let overlay_graph_config = arg0_props.overlayGraphConfig
  let set_config = arg0_props.setConfig
  let set_overlay_graph_config = arg0_props.setOverlayGraphConfig

  //Declare local instance variables
  let [appearance_anchor, set_appearance_anchor] = useState<{ x: number; y: number } | null>(null)
  let container_ref = useRef<HTMLDivElement>(null)
  let [font_ready_tick, set_font_ready_tick] = useState<number>(0)
  let [is_dragging, set_is_dragging] = useState<boolean>(false)
  let [is_hovered, set_is_hovered] = useState<boolean>(false)
  let [measured_size, set_measured_size] = useState<{ h: number; w: number } | null>(null)
  let overlay_date_surface = useUiSurfaceZ('overlay_date', 45)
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
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined' && container_ref.current) {
      ro = new ResizeObserver((arg0_entries) => {
        let entry = arg0_entries[0]
        if (!entry)
          return
        let box_w = Math.ceil((entry.target as HTMLElement).offsetWidth || entry.contentRect.width)
        let box_h = Math.ceil((entry.target as HTMLElement).offsetHeight || entry.contentRect.height)
        if (box_w > 0 && box_h > 0) {
          set_measured_size((arg0_prev) =>
            arg0_prev && arg0_prev.w === box_w && arg0_prev.h === box_h
              ? arg0_prev
              : { h: box_h, w: box_w }
          )
        }
      })
      ro.observe(container_ref.current)
    }
    let mounted = true
    if (typeof document !== 'undefined' && document.fonts && document.fonts.status !== 'loaded') {
      document.fonts.ready.then(() => {
        if (mounted)
          set_font_ready_tick((arg0_prev) => arg0_prev + 1)
      }).catch(() => {})
    }
    return () => {
      mounted = false
      if (ro)
        ro.disconnect()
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

      let target_el = arg0_e.target as HTMLElement | null
      if (target_el && typeof target_el.closest === 'function') {
        if (
          target_el.closest('[data-overlay-date-appearance="true"]') ||
          target_el.closest('#dataview-overlay-graph-appearance-window') ||
          target_el.closest('[data-overlay-context-menu="true"]') ||
          target_el.closest('[data-floating-popup="true"]')
        )
          return

        let date_z = getUiSurfaceZ('overlay_date', 45)
        let ui_surface_checks: Array<{ defaultZ: number; id: string; selector: string }> = [
          { defaultZ: 28, id: 'sidebar', selector: '#dataview-sidebar-panel' },
          { defaultZ: 30, id: 'mapmodes', selector: '#dataview-mapmodes-tray' },
          { defaultZ: 30, id: 'timeline', selector: '#dataview-timelinebar-container' },
          { defaultZ: 30, id: 'legend', selector: '#dataview-legend-card-container' },
          { defaultZ: 35, id: 'settings', selector: '#dataview-settings-drawer' },
          { defaultZ: 38, id: 'adjust_position', selector: '#dataview-adjust-position-window' },
          { defaultZ: 40, id: 'analytics', selector: '#dataview-analytics-drawer' },
          { defaultZ: 30, id: 'top_right_toolbar', selector: '#dataview-top-right-toolbar' },
        ]
        for (let i = 0; i < ui_surface_checks.length; i++) {
          if (target_el.closest(ui_surface_checks[i].selector)) {
            if (getUiSurfaceZ(ui_surface_checks[i].id, ui_surface_checks[i].defaultZ) > date_z)
              return
            break
          }
        }
        let graph_el = target_el.closest('[data-overlay-graph-panel="true"]') as HTMLElement | null
        if (graph_el) {
          let win_id = graph_el.getAttribute('data-overlay-window-id') || 'main'
          if (getUiSurfaceZ(`overlay_graph:${win_id}`, 32) > date_z)
            return
        }
      }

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
  let est_width = Math.max(40, content_w + 20)
  let est_height = Math.round(font_size*1.45 + 12)
  let effective_width = measured_size ? measured_size.w : est_width
  let effective_height = measured_size ? measured_size.h : est_height

  let use_right_anchor = Boolean(
    config.position &&
    (config.position.anchorX === 'right' || (config.position.right !== undefined && text_align === 'right'))
  )
  let default_left = Math.max(0, Math.round((viewport.w - effective_width)/2))
  let default_bottom = 20
  let raw_left = config.position !== null ? config.position.left : default_left
  let raw_right = (config.position !== null && config.position.right !== undefined)
    ? config.position.right
    : Math.max(0, viewport.w - Math.round(raw_left) - effective_width)
  let raw_bottom = config.position !== null ? config.position.bottom : default_bottom
  let max_left = Math.max(0, viewport.w - Math.min(effective_width, viewport.w))
  let max_right = Math.max(0, viewport.w - Math.min(effective_width, viewport.w))
  let panel_left = Math.max(0, Math.min(max_left, Math.round(raw_left)))
  let panel_right = Math.max(0, Math.min(max_right, Math.round(raw_right)))
  let panel_bottom = Math.max(0, Math.min(Math.max(0, viewport.h - effective_height), Math.round(raw_bottom)))
  let panel_top = viewport.h - panel_bottom - effective_height
  let place_handle_below = panel_top < 32

  //Broadcast live screen rect whenever the Date Overlay mounts, drags, resizes, or unmounts so the top-right tray can auto-hide when occluded
  useLayoutEffect(() => {
    if (typeof window === 'undefined')
      return
    let el = container_ref.current
    let rect = el ? el.getBoundingClientRect() : null
    window.dispatchEvent(new CustomEvent(OVERLAY_DATE_RECT_EVENT, { detail: rect }))
  }, [effective_height, effective_width, panel_bottom, panel_left, panel_right, use_right_anchor, viewport.h, viewport.w])

  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined')
        window.dispatchEvent(new CustomEvent(OVERLAY_DATE_RECT_EVENT, { detail: null }))
    }
  }, [])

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
    let rect = container_ref.current?.getBoundingClientRect()
    let rect_w = rect ? Math.ceil(rect.width) : effective_width
    let rect_h = rect ? Math.ceil(rect.height) : effective_height
    let orig_left = rect ? Math.round(rect.left) : (use_right_anchor ? Math.max(0, viewport.w - panel_right - rect_w) : panel_left)
    let orig_bottom = panel_bottom
    let raf_id = 0
    let pending_left = orig_left
    let pending_right = Math.max(0, window.innerWidth - orig_left - rect_w)
    let pending_bottom = orig_bottom
    let pending_anchor: 'left' | 'right' = use_right_anchor ? 'right' : 'left'
    let moved = false

    let handleMove = (arg0_mv: PointerEvent) => {
      let dx = arg0_mv.clientX - start_x
      let dy = arg0_mv.clientY - start_y
      if (!moved && Math.hypot(dx, dy) > 3) {
        moved = true
        set_is_dragging(true)
      }
      if (!moved)
        return

      let max_x = Math.max(0, window.innerWidth - rect_w)
      let max_y = Math.max(0, window.innerHeight - rect_h)
      pending_left = Math.max(0, Math.min(max_x, Math.round(orig_left + dx)))
      pending_right = Math.max(0, Math.round(window.innerWidth - pending_left - rect_w))
      pending_bottom = Math.max(0, Math.min(max_y, Math.round(orig_bottom - dy)))
      //Anchor to the right edge whenever right-aligned or positioned in the right half so playback never shifts it leftward
      pending_anchor = (text_align === 'right' || pending_right < pending_left) ? 'right' : 'left'

      if (!raf_id) {
        raf_id = requestAnimationFrame(() => {
          raf_id = 0
          set_config((arg0_prev) => ({
            ...arg0_prev,
            position: {
              anchorX: pending_anchor,
              bottom: pending_bottom,
              left: pending_left,
              right: pending_right,
            },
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
          position: {
            anchorX: pending_anchor,
            bottom: pending_bottom,
            left: pending_left,
            right: pending_right,
          },
        }))
      }
      set_is_dragging(false)
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
  }, [config.locked, effective_height, effective_width, is_headless_export, panel_bottom, panel_left, panel_right, set_config, text_align, use_right_anchor, viewport.w])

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
        onMouseDownCapture={overlay_date_surface.bringToFront}
        onPointerDownCapture={overlay_date_surface.bringToFront}
        onPointerEnter={() => set_is_hovered(true)}
        onPointerLeave={() => set_is_hovered(false)}
        onPointerDown={handleBodyPointerDown}
        className={`fixed select-none font-sans px-2.5 py-1 ${
          config.locked ? 'pointer-events-none' : (is_dragging ? 'cursor-grabbing' : 'cursor-grab')
        }`}
        style={{
          backgroundColor: bg_css,
          bottom: `${panel_bottom}px`,
          zIndex: overlay_date_surface.zIndex,
          ...(use_right_anchor ? { right: `${panel_right}px` } : { left: `${panel_left}px` }),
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
          overlayGraphConfig={overlay_graph_config}
          setConfig={set_config}
          setOverlayGraphConfig={set_overlay_graph_config}
        />
      )}
    </>
  )
}

export default OverlayDatePanel
