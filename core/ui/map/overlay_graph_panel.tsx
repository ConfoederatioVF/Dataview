/**
 * Completely transparent, draggable, 8-edge resizable 2x2 cinematic statistics overlay panel
 * anchored in the bottom-left by default and prioritised for 60 FPS Timelapse playbacks.
 *
 * Right-clicking anywhere on the panel (even when locked into place) opens its Appearance panel.
 *
 * @module core/ui/map/overlay_graph_panel
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { OVERLAY_GRAPH_CONFIG } from '@common'
import { onServerReconnect, onStadesterUpdate } from '@framework/config/config_hot_reload.ts'
import type { OverlayGraphConfig } from '@framework/geopng/types.ts'
import {
  clearOverlayGraphClientCache,
  evaluateOverlayGraphFrame,
  fetchOverlayGraphStore,
  getCachedOverlayGraphStore,
  type IndexedOverlayGraphStore,
} from '@framework/overlay_graph/overlay_graph_client.ts'
import { UfDate } from '@framework/utils/uf_date.ts'
import { Icon } from '@ui/components/icon'
import {
  renderOverlayGraphCanvas,
  type OverlayGraphHitTarget,
} from './overlay_graph_renderer.ts'
import { OverlayGraphAppearancePanel } from './overlay_graph_appearance_panel.tsx'
import { useLocalisation } from '@localisation'

export interface OverlayGraphPanelProps {
  appearanceOpenNonce?: number
  config: OverlayGraphConfig
  currentYear: number
  defaultLeftOffset?: number
  isHeadlessExport?: boolean
  isLightMode?: boolean
  isPlaying?: boolean
  isTimelineBarVisible?: boolean
  isTimelapseExporting?: boolean
  setConfig: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
  showTooltips?: boolean
  stadesterDataset?: string
}

type ResizeDirection = 'e' | 'n' | 'ne' | 'nw' | 's' | 'se' | 'sw' | 'w'

interface HoverTooltipState {
  target: OverlayGraphHitTarget
  x: number
  y: number
}


/**
 * Transparent draggable/resizable 2x2 Overlay Graph canvas panel with right-click Appearance menu.
 *
 * @param {OverlayGraphPanelProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let OverlayGraphPanel: React.FC<OverlayGraphPanelProps> = function (arg0_props) {
  //Convert from parameters
  let appearance_open_nonce = arg0_props.appearanceOpenNonce || 0
  let config = arg0_props.config
  let current_year = arg0_props.currentYear
  let default_left_offset = arg0_props.defaultLeftOffset
  let is_headless_export = Boolean(arg0_props.isHeadlessExport)
  let is_light_mode = Boolean(arg0_props.isLightMode)
  let is_playing = Boolean(arg0_props.isPlaying)
  let is_timelapse_exporting = Boolean(arg0_props.isTimelapseExporting)
  let is_timeline_visible = arg0_props.isTimelineBarVisible !== false
  let set_config = arg0_props.setConfig
  let show_tooltips = arg0_props.showTooltips !== false
  let stadester_dataset = arg0_props.stadesterDataset || 'stadester_2.0'

  //Declare local instance variables
  let [appearance_anchor, set_appearance_anchor] = useState<{ x: number; y: number } | null>(null)
  let canvas_ref = useRef<HTMLCanvasElement>(null)
  let container_ref = useRef<HTMLDivElement>(null)
  let { format, locale, t } = useLocalisation()
  let hit_targets_ref = useRef<OverlayGraphHitTarget[]>([])
  let [hover_tip, set_hover_tip] = useState<HoverTooltipState | null>(null)
  let [is_dragging, set_is_dragging] = useState<boolean>(false)
  let [is_hovered, set_is_hovered] = useState<boolean>(false)
  let [is_loading, set_is_loading] = useState<boolean>(false)
  let [load_error, set_load_error] = useState<string | null>(null)
  let og_t = t.overlayGraph!
  let right_down_pos_ref = useRef<{ x: number; y: number } | null>(null)
  let [fetched_store, set_fetched_store] = useState<IndexedOverlayGraphStore | null>(null)
  let [store_revision, set_store_revision] = useState<number>(0)
  let [viewport, set_viewport] = useState<{ h: number; w: number }>(() => ({
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
    w: typeof window !== 'undefined' ? window.innerWidth : 1600,
  }))

  let cached_store = getCachedOverlayGraphStore(config.borderMode, stadester_dataset)
  let store: IndexedOverlayGraphStore | null = cached_store || (
    fetched_store &&
    fetched_store.border_mode === config.borderMode &&
    fetched_store.stadester_dataset === stadester_dataset
      ? fetched_store
      : null
  )

  //Function body
  //Track viewport resizes to keep panel cleanly inside screen bounds
  useEffect(() => {
    let handleResize = () => {
      set_viewport({ h: window.innerHeight, w: window.innerWidth })
    }
    window.addEventListener('resize', handleResize)
    return () => {
      window.removeEventListener('resize', handleResize)
    }
  }, [])

  //Allow external triggers (e.g. "Appearance" button in Analysis settings) to open Appearance panel
  let prev_nonce_ref = useRef<number>(appearance_open_nonce)
  useEffect(() => {
    if (appearance_open_nonce > 0 && appearance_open_nonce !== prev_nonce_ref.current) {
      prev_nonce_ref.current = appearance_open_nonce
      let rect = container_ref.current?.getBoundingClientRect()
      if (rect)
        set_appearance_anchor({ x: rect.right + 12, y: Math.max(24, rect.top) })
      else
        set_appearance_anchor({ x: Math.max(24, viewport.w/2 - 160), y: Math.max(24, viewport.h/2 - 220) })
    }
  }, [appearance_open_nonce, viewport.h, viewport.w])

  //Clear cached Overlay Graph store whenever Stadestér rebuilds or the dev server reconnects
  useEffect(() => {
    let invalidate = () => {
      clearOverlayGraphClientCache()
      set_fetched_store(null)
      set_store_revision((arg0_prev) => arg0_prev + 1)
    }
    let unsub_stad = onStadesterUpdate(invalidate)
    let unsub_reconn = onServerReconnect(invalidate)
    return () => {
      unsub_stad()
      unsub_reconn()
    }
  }, [])

  //Load prebaked cache whenever enabled or borderMode / stadesterDataset changes
  useEffect(() => {
    if (!config.enabled) {
      ;(window as any).__overlayGraphReady = true
      return
    }

    if (getCachedOverlayGraphStore(config.borderMode, stadester_dataset))
      return

    let cancelled = false
    ;(window as any).__overlayGraphReady = false

    fetchOverlayGraphStore(config.borderMode, stadester_dataset)
      .then((arg0_loaded) => {
        if (cancelled)
          return
        set_load_error(null)
        set_fetched_store(arg0_loaded)
        set_is_loading(false)
      })
      .catch((arg0_err) => {
        if (cancelled)
          return
        console.error('[OverlayGraphPanel] Failed fetching prebaked cache:', arg0_err)
        set_load_error(String(arg0_err?.message || 'Failed loading overlay cache'))
        set_is_loading(false)
      })

    return () => {
      cancelled = true
    }
  }, [config.borderMode, config.enabled, stadester_dataset, store_revision])

  //Compute clamped bottom-left geometry
  let layout_defaults = OVERLAY_GRAPH_CONFIG.defaultLayout
  let max_w = Math.max(layout_defaults.minWidth, Math.min(layout_defaults.maxWidth, viewport.w - 16))
  let max_h = Math.max(layout_defaults.minHeight, Math.min(layout_defaults.maxHeight, viewport.h - 24))
  let panel_w = Math.max(layout_defaults.minWidth, Math.min(max_w, Math.round(config.size.width || layout_defaults.width)))
  let panel_h = Math.max(layout_defaults.minHeight, Math.min(max_h, Math.round(config.size.height || layout_defaults.height)))

  let default_bottom = (is_timeline_visible && !is_headless_export && !is_timelapse_exporting)
    ? layout_defaults.bottomOffset
    : layout_defaults.bottomOffsetCollapsed

  let raw_left = config.position !== null
    ? config.position.left
    : (default_left_offset !== undefined ? default_left_offset : layout_defaults.leftOffset)
  let raw_bottom = config.position !== null ? config.position.bottom : default_bottom
  let panel_left = Math.max(8, Math.min(Math.max(8, viewport.w - panel_w - 8), Math.round(raw_left)))
  let panel_bottom = Math.max(8, Math.min(Math.max(8, viewport.h - panel_h - 8), Math.round(raw_bottom)))

  //Window-level right-click capture so right-clicking opens Appearance EVEN WHEN LOCKED (`pointer-events: none`)
  useEffect(() => {
    if (!config.enabled || is_headless_export)
      return

    let handleMouseDown = (arg0_e: MouseEvent) => {
      if (arg0_e.button === 2)
        right_down_pos_ref.current = { x: arg0_e.clientX, y: arg0_e.clientY }
    }

    let handleContextMenu = (arg0_e: MouseEvent) => {
      let el = container_ref.current
      if (!el)
        return
      //Ignore right-drag gestures (Deck.gl camera pitch/rotate)
      let down = right_down_pos_ref.current
      if (down && Math.hypot(arg0_e.clientX - down.x, arg0_e.clientY - down.y) > 6)
        return

      let target_el = arg0_e.target as HTMLElement | null
      if (target_el && typeof target_el.closest === 'function' && target_el.closest('[data-overlay-date-panel="true"]'))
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
        set_hover_tip(null)
        set_appearance_anchor({ x: arg0_e.clientX + 8, y: arg0_e.clientY + 8 })
      }
    }

    window.addEventListener('mousedown', handleMouseDown, true)
    window.addEventListener('contextmenu', handleContextMenu, true)
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true)
      window.removeEventListener('contextmenu', handleContextMenu, true)
    }
  }, [config.enabled, is_headless_export])

  //Localised continent names (strictly excluding Antarctica)
  let continent_names = useMemo<Record<string, string>>(() => ({
    africa: og_t.continentAfrica || 'Africa',
    asia: og_t.continentAsia || 'Asia',
    europe: og_t.continentEurope || 'Europe',
    north_america: og_t.continentNorthAmerica || 'North America',
    oceania: og_t.continentOceania || 'Oceania',
    south_america: og_t.continentSouthAmerica || 'South America',
  }), [og_t])

  //Chart quadrant localised titles
  let titles = useMemo(() => {
    let yr_label = UfDate.formatYear(UfDate.fromFractionalYear(current_year).year, locale)
    return {
      ne: format(og_t.chartNeTitle, String(config.counts.ne)),
      neContinent: og_t.chartNeContinentTitle || 'Population by Continent',
      noData: format(og_t.noDataAtYear, yr_label),
      nw: format(og_t.chartNwTitle, String(config.counts.nw)),
      nwContinent: og_t.chartNwContinentTitle || 'Economies by Continent (GDP PPP, FY$2000)',
      se: format(og_t.chartSeTitle, String(config.counts.se)),
      sw: format(og_t.chartSwTitle, String(config.counts.sw)),
      swContinent: og_t.chartSwContinentTitle || 'Gini by Continent (GDP PPP)',
      worldGdpTitle: og_t.worldGdpTitle || 'GDP PPP, FY$2000',
      worldPopTitle: og_t.worldPopTitle || 'Population',
      worldPrefix: og_t.worldPrefix || '(World)',
    }
  }, [config.counts.ne, config.counts.nw, config.counts.se, config.counts.sw, current_year, format, locale, og_t])

  //Synchronous 60 FPS Canvas 2D draw whenever year, config, theme, or size changes
  useLayoutEffect(() => {
    if (!config.enabled)
      return

    let canvas = canvas_ref.current
    if (!canvas || !store) {
      ;(window as any).__overlayGraphReady = false
      return
    }

    let dpr = Math.min(2, window.devicePixelRatio || 1)
    let target_pw = Math.max(1, Math.round(panel_w*dpr))
    let target_ph = Math.max(1, Math.round(panel_h*dpr))
    if (canvas.width !== target_pw || canvas.height !== target_ph) {
      canvas.width = target_pw
      canvas.height = target_ph
    }

    let ctx = canvas.getContext('2d')
    if (!ctx)
      return

    let evaluated = evaluateOverlayGraphFrame(store, current_year, config, continent_names)
    hit_targets_ref.current = renderOverlayGraphCanvas(ctx, {
      config,
      dpr,
      frame: evaluated,
      height: panel_h,
      isLightMode: is_light_mode,
      titles,
      width: panel_w,
    })

    ;(window as any).__overlayGraphReady = true
    ;(window as any).__overlayGraphYear = current_year
  }, [config, continent_names, current_year, is_light_mode, panel_h, panel_w, store, titles])

  let show_loading_banner = Boolean((!store && !load_error) || is_loading)
  let effective_hover_tip = (!is_playing && !config.locked && !is_dragging) ? hover_tip : null

  //Drag-to-reposition handler (unlocked only)
  let handleBodyPointerDown = useCallback((arg0_e: React.PointerEvent<HTMLDivElement>) => {
    if (arg0_e.button !== 0 || config.locked || is_headless_export)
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

    set_hover_tip(null)

    let handleMove = (arg0_mv: PointerEvent) => {
      let dx = arg0_mv.clientX - start_x
      let dy = arg0_mv.clientY - start_y
      if (!moved && Math.hypot(dx, dy) > 3) {
        moved = true
        set_is_dragging(true)
      }
      if (!moved)
        return

      pending_left = Math.max(8, Math.min(window.innerWidth - panel_w - 8, Math.round(orig_left + dx)))
      pending_bottom = Math.max(8, Math.min(window.innerHeight - panel_h - 8, Math.round(orig_bottom - dy)))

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
  }, [config.locked, is_headless_export, panel_bottom, panel_h, panel_left, panel_w, set_config])

  //8-direction edge/corner resize handler
  let startResize = useCallback((arg0_dir: ResizeDirection, arg1_e: React.PointerEvent<HTMLDivElement>) => {
    if (arg1_e.button !== 0 || config.locked || is_headless_export)
      return
    arg1_e.preventDefault()
    arg1_e.stopPropagation()

    let dir = arg0_dir
    let start_x = arg1_e.clientX
    let start_y = arg1_e.clientY
    let orig_w = panel_w
    let orig_h = panel_h
    let orig_left = panel_left
    let orig_bottom = panel_bottom
    let raf_id = 0

    let next_w = orig_w
    let next_h = orig_h
    let next_left = orig_left
    let next_bottom = orig_bottom

    set_is_dragging(true)
    set_hover_tip(null)

    let handleMove = (arg0_mv: PointerEvent) => {
      let dx = arg0_mv.clientX - start_x
      let dy = arg0_mv.clientY - start_y
      let vw = window.innerWidth
      let vh = window.innerHeight
      let min_w = layout_defaults.minWidth
      let min_h = layout_defaults.minHeight
      let cap_w = Math.min(layout_defaults.maxWidth, vw - 16)
      let cap_h = Math.min(layout_defaults.maxHeight, vh - 24)

      next_w = orig_w
      next_h = orig_h
      next_left = orig_left
      next_bottom = orig_bottom

      if (dir.includes('e')) {
        next_w = Math.max(min_w, Math.min(cap_w, Math.min(vw - orig_left - 8, Math.round(orig_w + dx))))
      }
      if (dir.includes('w')) {
        let max_expand_left = orig_left - 8
        let delta_w = Math.max(-(orig_w - min_w), Math.min(Math.min(cap_w - orig_w, max_expand_left), Math.round(-dx)))
        next_w = orig_w + delta_w
        next_left = orig_left - delta_w
      }
      if (dir.includes('n')) {
        next_h = Math.max(min_h, Math.min(cap_h, Math.min(vh - orig_bottom - 8, Math.round(orig_h - dy))))
      }
      if (dir.includes('s')) {
        let max_expand_down = orig_bottom - 8
        let delta_h = Math.max(-(orig_h - min_h), Math.min(Math.min(cap_h - orig_h, max_expand_down), Math.round(dy)))
        next_h = orig_h + delta_h
        next_bottom = orig_bottom - delta_h
      }

      if (!raf_id) {
        raf_id = requestAnimationFrame(() => {
          raf_id = 0
          set_config((arg0_prev) => ({
            ...arg0_prev,
            position: { bottom: next_bottom, left: next_left },
            size: { height: next_h, width: next_w },
          }))
        })
      }
    }

    let handleUp = () => {
      if (raf_id)
        cancelAnimationFrame(raf_id)
      set_config((arg0_prev) => ({
        ...arg0_prev,
        position: { bottom: next_bottom, left: next_left },
        size: { height: next_h, width: next_w },
      }))
      set_is_dragging(false)
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
  }, [config.locked, is_headless_export, layout_defaults, panel_bottom, panel_h, panel_left, panel_w, set_config])

  //Hover tooltip hit-test (unlocked, idle)
  let handlePointerMove = useCallback((arg0_e: React.PointerEvent<HTMLDivElement>) => {
    if (config.locked || is_dragging || is_playing || is_headless_export || is_timelapse_exporting || !show_tooltips) {
      if (hover_tip)
        set_hover_tip(null)
      return
    }

    let el = container_ref.current
    if (!el)
      return
    let rect = el.getBoundingClientRect()
    let mx = arg0_e.clientX - rect.left
    let my = arg0_e.clientY - rect.top
    let targets = hit_targets_ref.current
    let matched: OverlayGraphHitTarget | null = null

    for (let i = targets.length - 1; i >= 0; i--) {
      let tr = targets[i].rect
      if (mx >= tr.x && mx <= tr.x + tr.w && my >= tr.y && my <= tr.y + tr.h) {
        matched = targets[i]
        break
      }
    }

    if (matched) {
      set_hover_tip({
        target: matched,
        x: arg0_e.clientX,
        y: arg0_e.clientY,
      })
    } else if (hover_tip) {
      set_hover_tip(null)
    }
  }, [config.locked, hover_tip, is_dragging, is_headless_export, is_playing, is_timelapse_exporting, show_tooltips])

  //Guard clauses
  if (!config.enabled)
    return null

  let show_edit_chrome = !config.locked && !is_playing && !is_headless_export && !is_timelapse_exporting && (is_hovered || is_dragging)
  let panel_top = viewport.h - panel_bottom - panel_h
  let place_handle_inside = panel_top < 28

  //Return statement
  return (
    <>
      <div
        ref={container_ref}
        data-overlay-graph-panel="true"
        onPointerEnter={() => set_is_hovered(true)}
        onPointerLeave={() => {
          set_is_hovered(false)
          set_hover_tip(null)
        }}
        onPointerDown={handleBodyPointerDown}
        onPointerMove={handlePointerMove}
        className={`fixed z-[25] select-none font-sans ${
          config.locked ? 'pointer-events-none' : (is_dragging ? 'cursor-grabbing' : 'cursor-grab')
        }`}
        style={{
          backgroundColor: 'transparent',
          bottom: `${panel_bottom}px`,
          height: `${panel_h}px`,
          left: `${panel_left}px`,
          width: `${panel_w}px`,
        }}
      >
        {/* Pure Transparent High-DPI 2x2 Canvas */}
        <canvas
          ref={canvas_ref}
          className="block w-full h-full pointer-events-none"
          style={{ backgroundColor: 'transparent' }}
        />

        {/* Loading / Error Indicator */}
        {(show_loading_banner || load_error) && (
          <div
            className="flex items-center justify-center pointer-events-none"
            style={{ inset: '0px', position: 'absolute' }}
          >
            <div className="px-2.5 py-1 bg-card/95 backdrop-blur-md border border-border shadow-md text-xs text-card-foreground flex items-center gap-1.5">
              <Icon name={load_error ? 'error_outline' : 'hourglass_empty'} size={14} className="text-primary" />
              <span>{load_error || og_t.loadingCache}</span>
            </div>
          </div>
        )}

        {/* Hover-Only Subtle Outline & Top-Right Handle (Never visible during playback or when locked) */}
        {show_edit_chrome && (
          <>
            <div
              className="border border-dashed border-foreground/35 pointer-events-none"
              style={{ inset: '0px', position: 'absolute' }}
            />
            <div
              data-overlay-graph-handle="true"
              onPointerDown={handleBodyPointerDown}
              className={`z-20 flex items-center gap-1.5 px-2 h-6 bg-card/95 backdrop-blur-md border border-border shadow-md text-xs text-muted-foreground whitespace-nowrap select-none ${
                is_dragging ? 'cursor-grabbing' : 'cursor-grab'
              }`}
              style={{
                position: 'absolute',
                right: place_handle_inside ? '14px' : '0px',
                top: place_handle_inside ? '6px' : '-24px',
              }}
            >
              <Icon name="drag_indicator" size={14} className="text-primary shrink-0" />
              <span className="text-foreground font-medium">
                {config.borderMode === 'defacto' ? og_t.bordersDefacto : og_t.bordersDejure}
              </span>
              <span className="opacity-60">·</span>
              <span>{og_t.rightClickHint}</span>
            </div>
          </>
        )}

        {!config.locked && !is_headless_export && (
          <>
            {/* Edge Resize Handles (explicit coordinates immune to utility purging) */}
            <div
              onPointerDown={(arg0_e) => startResize('n', arg0_e)}
              className="cursor-ns-resize"
              style={{ height: '8px', left: '10px', position: 'absolute', right: '10px', top: '-4px' }}
            />
            <div
              onPointerDown={(arg0_e) => startResize('s', arg0_e)}
              className="cursor-ns-resize"
              style={{ bottom: '-4px', height: '8px', left: '10px', position: 'absolute', right: '10px' }}
            />
            <div
              onPointerDown={(arg0_e) => startResize('w', arg0_e)}
              className="cursor-ew-resize"
              style={{ bottom: '10px', left: '-4px', position: 'absolute', top: '10px', width: '8px' }}
            />
            <div
              onPointerDown={(arg0_e) => startResize('e', arg0_e)}
              className="cursor-ew-resize"
              style={{ bottom: '10px', position: 'absolute', right: '-4px', top: '10px', width: '8px' }}
            />

            {/* Corner Resize Handles (4 symmetric crisp corner marks aligned to dashed frame) */}
            <div
              onPointerDown={(arg0_e) => startResize('nw', arg0_e)}
              className="cursor-nwse-resize"
              style={{ height: '12px', left: '-4px', position: 'absolute', top: '-4px', width: '12px' }}
            >
              {show_edit_chrome && (
                <span
                  className="block border-t-2 border-l-2 border-primary pointer-events-none"
                  style={{ height: '8px', left: '4px', position: 'absolute', top: '4px', width: '8px' }}
                />
              )}
            </div>
            <div
              onPointerDown={(arg0_e) => startResize('ne', arg0_e)}
              className="cursor-nesw-resize"
              style={{ height: '12px', position: 'absolute', right: '-4px', top: '-4px', width: '12px' }}
            >
              {show_edit_chrome && (
                <span
                  className="block border-t-2 border-r-2 border-primary pointer-events-none"
                  style={{ height: '8px', position: 'absolute', right: '4px', top: '4px', width: '8px' }}
                />
              )}
            </div>
            <div
              onPointerDown={(arg0_e) => startResize('sw', arg0_e)}
              className="cursor-nesw-resize"
              style={{ bottom: '-4px', height: '12px', left: '-4px', position: 'absolute', width: '12px' }}
            >
              {show_edit_chrome && (
                <span
                  className="block border-b-2 border-l-2 border-primary pointer-events-none"
                  style={{ bottom: '4px', height: '8px', left: '4px', position: 'absolute', width: '8px' }}
                />
              )}
            </div>
            <div
              onPointerDown={(arg0_e) => startResize('se', arg0_e)}
              className="cursor-nwse-resize"
              style={{ bottom: '-4px', height: '12px', position: 'absolute', right: '-4px', width: '12px' }}
            >
              {show_edit_chrome && (
                <span
                  className="block border-b-2 border-r-2 border-primary pointer-events-none"
                  style={{ bottom: '4px', height: '8px', position: 'absolute', right: '4px', width: '8px' }}
                />
              )}
            </div>
          </>
        )}
      </div>

      {/* Interactive Hover Tooltip (unlocked & idle) */}
      {effective_hover_tip && (
        <div
          className="fixed z-[60] pointer-events-none bg-card/95 backdrop-blur-md border border-border px-2 py-1.5 shadow-xl text-xs font-sans text-card-foreground max-w-[240px]"
          style={{
            left: `${Math.min(viewport.w - 250, effective_hover_tip.x + 14)}px`,
            top: `${Math.max(8, effective_hover_tip.y - 44)}px`,
          }}
        >
          <div className="flex items-center gap-1.5 font-bold">
            <span className="w-2.5 h-2.5 shrink-0 inline-block" style={{ backgroundColor: effective_hover_tip.target.color }} />
            <span className="truncate">{effective_hover_tip.target.title}</span>
          </div>
          {effective_hover_tip.target.detailLines.map((arg0_line, arg1_idx) => (
            <div key={arg1_idx} className="text-muted-foreground leading-tight mt-0.5">
              {arg0_line}
            </div>
          ))}
        </div>
      )}

      {/* Right-Click Appearance Panel */}
      {appearance_anchor && !is_headless_export && (
        <OverlayGraphAppearancePanel
          anchor={appearance_anchor}
          config={config}
          onClose={() => set_appearance_anchor(null)}
          setConfig={set_config}
        />
      )}
    </>
  )
}

export default OverlayGraphPanel
