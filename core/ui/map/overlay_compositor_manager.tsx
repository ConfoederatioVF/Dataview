/**
 * Multi-window Overlay Compositor manager that coordinates:
 * - Single shared fetch/cache for base Overlay Graph store + lazy Pyramids, Sectors, and Events caches.
 * - Independent draggable/resizable `<OverlayGraphPanel>` windows (`config.windows`) where modifying
 *   one window's panes, columns, width, font scale, or lock state never affects sibling windows.
 * - Authoritative Z-ordered Right-Click Context Menu on any pane to split off into a new window,
 *   add/remove/rearrange panes in that window, lock/close/merge that window, or open Appearance.
 * - Dragging any overlay window over another overlay window to merge (Left, Right, Top, Bottom, Into Grid).
 * - Live viewport screen-box reporting so Nelson Native Names never occlude enabled Overlay Graph windows.
 *
 * @module core/ui/map/overlay_compositor_manager
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { onOverlayGraphUpdate, onServerReconnect } from '@framework/config/config_hot_reload.ts'
import {
  DEFAULT_OVERLAY_GRAPH_APPEARANCE,
  normaliseOverlayGraphRegionPreset,
  type OverlayCompositorWindow,
  type OverlayDateConfig,
  type OverlayGraphChartId,
  type OverlayGraphConfig,
} from '@framework/geopng/types.ts'
import {
  clearOverlayGraphClientCache,
  fetchOverlayGraphStore,
  getCachedOverlayGraphStore,
  type IndexedOverlayGraphStore,
} from '@framework/overlay_graph/overlay_graph_client.ts'
import {
  clearOverlayGraphExtraCaches,
  fetchOverlayGraphEvents,
  fetchOverlayGraphPyramids,
  fetchOverlayGraphSectors,
  getCachedOverlayGraphEvents,
  getCachedOverlayGraphPyramids,
  getCachedOverlayGraphSectors,
} from '@framework/overlay_graph/overlay_graph_extra_client.ts'
import { Icon } from '@ui/components/icon'
import { getUiSurfaceZ } from '@framework/utils/ui_surface_z.ts'
import { useLocalisation } from '@localisation'
import type {
  OverlayGraphEventsCache,
  OverlayGraphPyramidsCache,
  OverlayGraphSectorsCache,
} from '../../server/overlay_graph_cache_types.ts'
import { OverlayGraphAppearancePanel } from './overlay_graph_appearance_panel.tsx'
import {
  ALL_OVERLAY_GRAPH_CHART_IDS,
  normaliseOverlayCompositorWindows,
  type OverlayGraphSlotLayout,
} from './overlay_graph_layout.ts'
import { OverlayGraphPanel, type CompositorMergeZone } from './overlay_graph_panel.tsx'
import { getOverlayChartMetaMap } from './overlay_window_panes_section.tsx'

export interface OverlayCompositorRect {
  x1: number
  x2: number
  y1: number
  y2: number
}

export interface OverlayCompositorManagerProps {
  appearanceOpenNonce?: number
  config: OverlayGraphConfig
  currentYear: number
  defaultLeftOffset?: number
  isHeadlessExport?: boolean
  isLightMode?: boolean
  isPlaying?: boolean
  isRenderDriver?: boolean
  isTimelineBarVisible?: boolean
  isTimelapseExporting?: boolean
  onOverlayRectsChange?: (arg0_rects: OverlayCompositorRect[]) => void
  overlayDateConfig?: OverlayDateConfig
  setConfig: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
  setOverlayDateConfig?: React.Dispatch<React.SetStateAction<OverlayDateConfig>>
  showTooltips?: boolean
  stadesterDataset?: string
}

interface ActiveMergeTarget {
  targetWindowId: string
  zone: CompositorMergeZone
}

interface ContextMenuState {
  clickedChartId: OverlayGraphChartId | null
  windowId: string
  x: number
  y: number
}

interface AppearanceOpenState {
  anchor: { x: number; y: number }
  openPanes: boolean
  windowId: string
}

let CONTEXT_MENU_EST_H = 480
let CONTEXT_MENU_MARGIN = 8
let CONTEXT_MENU_OFFSET = 4
let CONTEXT_MENU_W = 248


/**
 * Computes viewport-safe fixed coordinates for the Graph Overlay right-click context menu,
 * flipping above or left of the pointer when space is constrained and clamping all four edges
 * inside the visible viewport.
 *
 * @param {number} arg0_anchor_x
 * @param {number} arg1_anchor_y
 * @param {number} arg2_menu_w
 * @param {number} arg3_menu_h
 * @param {number} arg4_vw
 * @param {number} arg5_vh
 *
 * @returns {{ left: number; top: number }}
 */
function computeContextMenuPosition (
  arg0_anchor_x: number,
  arg1_anchor_y: number,
  arg2_menu_w: number,
  arg3_menu_h: number,
  arg4_vw: number,
  arg5_vh: number
): { left: number; top: number } {
  //Convert from parameters
  let anchor_x = arg0_anchor_x
  let anchor_y = arg1_anchor_y
  let menu_h = arg3_menu_h
  let menu_w = arg2_menu_w
  let vh = arg5_vh
  let vw = arg4_vw

  //Declare local instance variables
  let avail_h = Math.max(120, vh - CONTEXT_MENU_MARGIN*2)
  let avail_w = Math.max(160, vw - CONTEXT_MENU_MARGIN*2)
  let eff_h = Math.min(Math.max(0, menu_h), avail_h)
  let eff_w = Math.min(Math.max(0, menu_w), avail_w)
  let max_left = Math.max(CONTEXT_MENU_MARGIN, vw - eff_w - CONTEXT_MENU_MARGIN)
  let max_top = Math.max(CONTEXT_MENU_MARGIN, vh - eff_h - CONTEXT_MENU_MARGIN)
  let raw_left: number
  let raw_top: number
  let space_above = (anchor_y - CONTEXT_MENU_OFFSET) - CONTEXT_MENU_MARGIN
  let space_below = (vh - CONTEXT_MENU_MARGIN) - (anchor_y + CONTEXT_MENU_OFFSET)
  let space_left = (anchor_x - CONTEXT_MENU_OFFSET) - CONTEXT_MENU_MARGIN
  let space_right = (vw - CONTEXT_MENU_MARGIN) - (anchor_x + CONTEXT_MENU_OFFSET)

  //Function body
  if (anchor_x + CONTEXT_MENU_OFFSET + eff_w <= vw - CONTEXT_MENU_MARGIN)
    raw_left = anchor_x + CONTEXT_MENU_OFFSET
  else if (anchor_x - CONTEXT_MENU_OFFSET - eff_w >= CONTEXT_MENU_MARGIN)
    raw_left = anchor_x - CONTEXT_MENU_OFFSET - eff_w
  else if (space_right >= space_left)
    raw_left = max_left
  else
    raw_left = CONTEXT_MENU_MARGIN

  if (anchor_y + CONTEXT_MENU_OFFSET + eff_h <= vh - CONTEXT_MENU_MARGIN)
    raw_top = anchor_y + CONTEXT_MENU_OFFSET
  else if (anchor_y - CONTEXT_MENU_OFFSET - eff_h >= CONTEXT_MENU_MARGIN)
    raw_top = anchor_y - CONTEXT_MENU_OFFSET - eff_h
  else if (space_below >= space_above)
    raw_top = max_top
  else
    raw_top = CONTEXT_MENU_MARGIN

  //Return statement
  return {
    left: Math.round(Math.max(CONTEXT_MENU_MARGIN, Math.min(max_left, raw_left))),
    top: Math.round(Math.max(CONTEXT_MENU_MARGIN, Math.min(max_top, raw_top))),
  }
}


/**
 * Computes a clean viewport-safe spawn position for a newly split/created overlay window
 * without tucking it behind the right-hand Mapmodes tray.
 *
 * @param {OverlayCompositorWindow | null} arg0_src_win
 * @param {number} arg1_new_w
 * @param {number} arg2_new_h
 * @param {number} [arg3_default_left]
 * @param {{ bottom: number; left: number }} [arg4_override_pos]
 *
 * @returns {{ bottom: number; left: number }}
 */
function computeSpawnPosition (
  arg0_src_win: OverlayCompositorWindow | null,
  arg1_new_w: number,
  arg2_new_h: number,
  arg3_default_left?: number,
  arg4_override_pos?: { bottom: number; left: number }
): { bottom: number; left: number } {
  let new_h = arg2_new_h
  let new_w = arg1_new_w
  let vw = typeof window !== 'undefined' ? window.innerWidth : 1440
  let vh = typeof window !== 'undefined' ? window.innerHeight : 900
  let mapmodes_el = typeof document !== 'undefined' ? document.querySelector('#dataview-mapmodes-tray') : null
  let mapmodes_left = mapmodes_el ? mapmodes_el.getBoundingClientRect().left : (vw - 16)
  let right_safe_edge = mapmodes_left > 400 ? Math.min(vw - 16, mapmodes_left - 12) : (vw - 16)
  let left_safe_edge = Math.max(16, arg3_default_left ?? 16)

  if (arg4_override_pos) {
    return {
      bottom: Math.max(12, Math.min(vh - new_h - 12, Math.round(arg4_override_pos.bottom))),
      left: Math.max(12, Math.min(right_safe_edge - new_w, Math.round(arg4_override_pos.left))),
    }
  }

  let base_left = arg0_src_win?.position?.left ?? left_safe_edge
  let base_bottom = arg0_src_win?.position?.bottom ?? 112
  let src_w = arg0_src_win?.size?.width ?? 420
  let right_edge = base_left + src_w + 16
  let computed_left: number
  if (right_edge + new_w <= right_safe_edge)
    computed_left = right_edge
  else if (base_left - new_w - 16 >= left_safe_edge)
    computed_left = base_left - new_w - 16
  else
    computed_left = Math.max(left_safe_edge, right_safe_edge - new_w)

  return {
    bottom: Math.max(16, Math.min(vh - new_h - 16, Math.round(base_bottom + 24))),
    left: Math.max(12, Math.round(computed_left)),
  }
}


/**
 * Multi-window Overlay Graph Compositor orchestrating right-click context splitting,
 * independent per-window pane management, drag-over merging, and native-label exclusion boxes.
 *
 * @param {OverlayCompositorManagerProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let OverlayCompositorManager: React.FC<OverlayCompositorManagerProps> = function (arg0_props) {
  //Convert from parameters
  let appearance_open_nonce = arg0_props.appearanceOpenNonce || 0
  let config = arg0_props.config
  let current_year = arg0_props.currentYear
  let default_left_offset = arg0_props.defaultLeftOffset
  let is_headless_export = Boolean(arg0_props.isHeadlessExport)
  let is_light_mode = Boolean(arg0_props.isLightMode)
  let is_playing = Boolean(arg0_props.isPlaying)
  let is_render_driver = Boolean(arg0_props.isRenderDriver)
  let is_timelapse_exporting = Boolean(arg0_props.isTimelapseExporting)
  let is_timeline_visible = arg0_props.isTimelineBarVisible !== false
  let on_overlay_rects_change = arg0_props.onOverlayRectsChange
  let overlay_date_config = arg0_props.overlayDateConfig
  let set_config = arg0_props.setConfig
  let set_overlay_date_config = arg0_props.setOverlayDateConfig
  let show_tooltips = arg0_props.showTooltips !== false
  let stadester_dataset = arg0_props.stadesterDataset || 'stadester_2.0'

  //Declare local instance variables
  let { t } = useLocalisation()
  let og_t = t.overlayGraph!
  let chart_meta = getOverlayChartMetaMap(og_t)
  let region_preset = normaliseOverlayGraphRegionPreset(config.regionPreset)

  let [appearance_state, set_appearance_state] = useState<AppearanceOpenState | null>(null)
  let [context_menu, set_context_menu] = useState<ContextMenuState | null>(null)
  let [context_menu_pos, set_context_menu_pos] = useState<{
    anchorX: number
    anchorY: number
    left: number
    top: number
  } | null>(null)
  let context_menu_ref = useRef<HTMLDivElement | null>(null)
  let [dragging_window_id, set_dragging_window_id] = useState<string | null>(null)
  let [events_cache, set_events_cache] = useState<OverlayGraphEventsCache | null>(() => getCachedOverlayGraphEvents(region_preset))
  let [fetched_store, set_fetched_store] = useState<IndexedOverlayGraphStore | null>(null)
  let last_emitted_rects_sig_ref = useRef<string>('')
  let [load_error, set_load_error] = useState<string | null>(null)
  let [merge_target, set_merge_target] = useState<ActiveMergeTarget | null>(null)
  let merge_target_ref = useRef<ActiveMergeTarget | null>(null)
  let prev_nonce_ref = useRef<number>(appearance_open_nonce)
  let [pyramids_cache, set_pyramids_cache] = useState<OverlayGraphPyramidsCache | null>(() => getCachedOverlayGraphPyramids(config.borderMode, region_preset))
  let right_down_pos_ref = useRef<{ x: number; y: number } | null>(null)
  let [sectors_cache, set_sectors_cache] = useState<OverlayGraphSectorsCache | null>(() => getCachedOverlayGraphSectors(config.borderMode, region_preset))
  let [store_revision, set_store_revision] = useState<number>(0)
  let window_rects_ref = useRef<Map<string, DOMRect>>(new Map())
  let window_slots_ref = useRef<Map<string, OverlayGraphSlotLayout[]>>(new Map())

  let windows = useMemo(() => normaliseOverlayCompositorWindows(config), [config])
  let windows_ref = useRef<OverlayCompositorWindow[]>(windows)
  windows_ref.current = windows

  let active_charts_set = useMemo(() => {
    let set = new Set<OverlayGraphChartId>()
    for (let i = 0; i < windows.length; i++) {
      for (let c = 0; c < windows[i].charts.length; c++)
        set.add(windows[i].charts[c])
    }
    return set
  }, [windows])

  let needs_pyramids = active_charts_set.has('pyramids')
  let needs_sectors = active_charts_set.has('sectors')
  let needs_events = active_charts_set.has('events')

  let cached_store = getCachedOverlayGraphStore(config.borderMode, stadester_dataset, region_preset)
  let store: IndexedOverlayGraphStore | null = cached_store || (
    fetched_store &&
    fetched_store.border_mode === config.borderMode &&
    fetched_store.stadester_dataset === stadester_dataset &&
    fetched_store.region_preset === region_preset
      ? fetched_store
      : null
  )

  let active_pyramids = getCachedOverlayGraphPyramids(config.borderMode, region_preset) || (
    pyramids_cache &&
    pyramids_cache.border_mode === config.borderMode &&
    normaliseOverlayGraphRegionPreset(pyramids_cache.region_preset) === region_preset
      ? pyramids_cache
      : null
  )
  let active_sectors = getCachedOverlayGraphSectors(config.borderMode, region_preset) || (
    sectors_cache &&
    sectors_cache.border_mode === config.borderMode &&
    normaliseOverlayGraphRegionPreset(sectors_cache.region_preset) === region_preset
      ? sectors_cache
      : null
  )
  let active_events = getCachedOverlayGraphEvents(region_preset) || (
    events_cache && normaliseOverlayGraphRegionPreset(events_cache.region_preset) === region_preset
      ? events_cache
      : null
  )

  //Function body
  let emitOverlayRects = useCallback(() => {
    if (!on_overlay_rects_change)
      return
    let rects: OverlayCompositorRect[] = []
    if (config.enabled) {
      window_rects_ref.current.forEach((arg0_r) => {
        if (arg0_r.width > 0 && arg0_r.height > 0) {
          rects.push({
            x1: Math.round(arg0_r.left),
            x2: Math.round(arg0_r.right),
            y1: Math.round(arg0_r.top),
            y2: Math.round(arg0_r.bottom),
          })
        }
      })
    }
    let sig = rects.map((arg0_b) => `${arg0_b.x1},${arg0_b.y1},${arg0_b.x2},${arg0_b.y2}`).join('|')
    if (sig !== last_emitted_rects_sig_ref.current) {
      last_emitted_rects_sig_ref.current = sig
      on_overlay_rects_change(rects)
    }
  }, [config.enabled, on_overlay_rects_change])

  useEffect(() => {
    if (!config.enabled || windows.length === 0) {
      window_rects_ref.current.clear()
      window_slots_ref.current.clear()
      emitOverlayRects()
      if (config.enabled && windows.length === 0) {
        let win_any = window as any
        win_any.__overlayGraphReady = true
      }
    }
    return () => {
      if (on_overlay_rects_change) {
        last_emitted_rects_sig_ref.current = ''
        on_overlay_rects_change([])
      }
    }
  }, [config.enabled, emitOverlayRects, on_overlay_rects_change, windows.length])

  //Open Appearance menu when triggered externally (e.g. from Analysis -> Overlay Graph settings)
  useEffect(() => {
    if (appearance_open_nonce > 0 && appearance_open_nonce !== prev_nonce_ref.current) {
      prev_nonce_ref.current = appearance_open_nonce
      let first_id = windows[0]?.id || 'main'
      let first_rect = window_rects_ref.current.get(first_id)
      set_context_menu(null)
      set_appearance_state({
        anchor: first_rect
          ? { x: first_rect.right + 12, y: Math.max(24, first_rect.top) }
          : { x: Math.max(24, window.innerWidth/2 - 180), y: Math.max(24, window.innerHeight/2 - 240) },
        openPanes: true,
        windowId: first_id,
      })
    }
  }, [appearance_open_nonce, windows])

  //Authoritative Z-ordered window-level right-click capture across ALL compositor windows (works even when locked!)
  useEffect(() => {
    if (!config.enabled || is_headless_export)
      return

    let handleMouseDown = (arg0_e: MouseEvent) => {
      if (arg0_e.button === 2)
        right_down_pos_ref.current = { x: arg0_e.clientX, y: arg0_e.clientY }
    }

    let handleContextMenu = (arg0_e: MouseEvent) => {
      let down = right_down_pos_ref.current
      if (down && Math.hypot(arg0_e.clientX - down.x, arg0_e.clientY - down.y) > 6)
        return

      let target_el = arg0_e.target as HTMLElement | null
      if (
        target_el &&
        typeof target_el.closest === 'function' &&
        (
          target_el.closest('[data-overlay-date-panel="true"]') ||
          target_el.closest('#dataview-overlay-graph-appearance-window') ||
          target_el.closest('[data-overlay-context-menu="true"]') ||
          target_el.closest('[data-floating-popup="true"]')
        )
      )
        return

      //Determine whether the right-click landed on an elevated UI surface (e.g. Sidebar, Mapmodes, Timeline)
      let hit_ui_surface_z = -1
      if (target_el && typeof target_el.closest === 'function') {
        let ui_surface_checks: Array<{ id: string; selector: string }> = [
          { id: 'sidebar', selector: '#dataview-sidebar-panel' },
          { id: 'mapmodes', selector: '#dataview-mapmodes-tray' },
          { id: 'timeline', selector: '#dataview-timelinebar-container' },
          { id: 'legend', selector: '#dataview-legend-card-container' },
          { id: 'settings', selector: '#dataview-settings-drawer' },
          { id: 'adjust_position', selector: '#dataview-adjust-position-window' },
          { id: 'analytics', selector: '#dataview-analytics-drawer' },
          { id: 'top_right_toolbar', selector: '#dataview-top-right-toolbar' },
        ]
        for (let u = 0; u < ui_surface_checks.length; u++) {
          if (target_el.closest(ui_surface_checks[u].selector)) {
            hit_ui_surface_z = Math.max(hit_ui_surface_z, getUiSurfaceZ(ui_surface_checks[u].id, 30))
            break
          }
        }
      }

      //Scan in descending UI surface z-order so topmost overlapping graph overlay window wins
      let cur_wins = [...windows_ref.current].sort(
        (arg0_a, arg1_b) => getUiSurfaceZ(`overlay_graph:${arg1_b.id}`, 32) - getUiSurfaceZ(`overlay_graph:${arg0_a.id}`, 32)
      )
      for (let i = 0; i < cur_wins.length; i++) {
        let win = cur_wins[i]
        let rect = window_rects_ref.current.get(win.id)
        if (!rect)
          continue
        if (
          arg0_e.clientX >= rect.left &&
          arg0_e.clientX <= rect.right &&
          arg0_e.clientY >= rect.top &&
          arg0_e.clientY <= rect.bottom
        ) {
          let win_z = getUiSurfaceZ(`overlay_graph:${win.id}`, 32)
          if (hit_ui_surface_z >= win_z)
            return

          arg0_e.preventDefault()
          arg0_e.stopPropagation()

          let local_x = arg0_e.clientX - rect.left
          let local_y = arg0_e.clientY - rect.top
          let slots = window_slots_ref.current.get(win.id) || []
          let clicked_chart: OverlayGraphChartId | null = win.charts[0] || null
          for (let s = 0; s < slots.length; s++) {
            let b = slots[s].box
            if (local_x >= b.x && local_x <= b.x + b.w && local_y >= b.y && local_y <= b.y + b.h) {
              clicked_chart = slots[s].chart_id
              break
            }
          }

          set_context_menu({
            clickedChartId: clicked_chart,
            windowId: win.id,
            x: arg0_e.clientX,
            y: arg0_e.clientY,
          })
          return
        }
      }
    }

    window.addEventListener('mousedown', handleMouseDown, true)
    window.addEventListener('contextmenu', handleContextMenu, true)
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true)
      window.removeEventListener('contextmenu', handleContextMenu, true)
    }
  }, [config.enabled, is_headless_export])

  let ctx_layout_sig = context_menu
    ? `${context_menu.windowId}:${context_menu.x}:${context_menu.y}:${windows.length}:${windows.find((arg0_w) => arg0_w.id === context_menu!.windowId)?.charts.length ?? 0}`
    : ''

  //Measure actual rendered context menu dimensions synchronously before paint and keep all four edges inside viewport
  useLayoutEffect(() => {
    if (!context_menu || is_headless_export) {
      set_context_menu_pos(null)
      return
    }
    let el = context_menu_ref.current
    if (!el)
      return

    let reposition = () => {
      let cur_el = context_menu_ref.current
      if (!cur_el)
        return
      let rect = cur_el.getBoundingClientRect()
      let measured_w = rect.width > 0 ? rect.width : CONTEXT_MENU_W
      let measured_h = rect.height > 0 ? rect.height : CONTEXT_MENU_EST_H
      let next = computeContextMenuPosition(
        context_menu.x,
        context_menu.y,
        measured_w,
        measured_h,
        window.innerWidth,
        window.innerHeight
      )
      cur_el.style.left = `${next.left}px`
      cur_el.style.top = `${next.top}px`
      set_context_menu_pos((arg0_prev) => {
        if (
          arg0_prev &&
          arg0_prev.anchorX === context_menu.x &&
          arg0_prev.anchorY === context_menu.y &&
          arg0_prev.left === next.left &&
          arg0_prev.top === next.top
        )
          return arg0_prev
        return {
          anchorX: context_menu.x,
          anchorY: context_menu.y,
          left: next.left,
          top: next.top,
        }
      })
    }

    reposition()

    let resize_observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      resize_observer = new ResizeObserver(() => reposition())
      resize_observer.observe(el)
    }
    window.addEventListener('resize', reposition)
    return () => {
      if (resize_observer)
        resize_observer.disconnect()
      window.removeEventListener('resize', reposition)
    }
  }, [context_menu, ctx_layout_sig, is_headless_export])

  //Close context menu on outside click or Escape
  useEffect(() => {
    if (!context_menu)
      return
    let handleGlobalDown = (arg0_e: MouseEvent) => {
      let el = arg0_e.target as HTMLElement | null
      if (el && typeof el.closest === 'function' && el.closest('[data-overlay-context-menu="true"]'))
        return
      set_context_menu(null)
    }
    let handleKey = (arg0_e: KeyboardEvent) => {
      if (arg0_e.key === 'Escape')
        set_context_menu(null)
    }
    window.addEventListener('mousedown', handleGlobalDown, true)
    window.addEventListener('keydown', handleKey)
    return () => {
      window.removeEventListener('mousedown', handleGlobalDown, true)
      window.removeEventListener('keydown', handleKey)
    }
  }, [context_menu])

  //Hot-swap Graph Overlay caches seamlessly when background server recompilation finishes or reconnects
  //(retains current rendered stores in React state while fetching the new caches so charts never flash blank)
  useEffect(() => {
    let invalidateAndHotSwap = () => {
      clearOverlayGraphClientCache()
      clearOverlayGraphExtraCaches()
      set_store_revision((arg0_prev) => arg0_prev + 1)
    }
    let unsub_og = onOverlayGraphUpdate(invalidateAndHotSwap)
    let unsub_reconn = onServerReconnect(invalidateAndHotSwap)
    return () => {
      unsub_og()
      unsub_reconn()
    }
  }, [])

  //Fetch base Graph Overlay prebaked cache (skip when all windows are closed)
  useEffect(() => {
    if (!config.enabled || windows.length === 0) {
      ;(window as any).__overlayGraphReady = true
      return
    }
    let cached = getCachedOverlayGraphStore(config.borderMode, stadester_dataset, region_preset)
    if (cached) {
      set_load_error(null)
      set_fetched_store(cached)
      return
    }

    let cancelled = false
    ;(window as any).__overlayGraphReady = false

    fetchOverlayGraphStore(config.borderMode, stadester_dataset, region_preset)
      .then((arg0_loaded) => {
        if (cancelled)
          return
        set_load_error(null)
        set_fetched_store(arg0_loaded)
      })
      .catch((arg0_err) => {
        if (cancelled)
          return
        console.error('[OverlayCompositorManager] Failed fetching base cache:', arg0_err)
        set_load_error(String(arg0_err?.message || 'Failed loading overlay cache'))
      })

    return () => {
      cancelled = true
    }
  }, [config.borderMode, config.enabled, region_preset, stadester_dataset, store_revision, windows.length])

  //Lazily fetch Pyramids cache only when a window contains 'pyramids'
  useEffect(() => {
    if (!config.enabled || !needs_pyramids)
      return
    let cached = getCachedOverlayGraphPyramids(config.borderMode, region_preset)
    if (cached) {
      set_pyramids_cache(cached)
      return
    }
    let cancelled = false
    fetchOverlayGraphPyramids(config.borderMode, region_preset)
      .then((arg0_data) => {
        if (!cancelled)
          set_pyramids_cache(arg0_data)
      })
      .catch((arg0_err) => {
        console.error('[OverlayCompositorManager] Failed fetching pyramids cache:', arg0_err)
      })
    return () => {
      cancelled = true
    }
  }, [config.borderMode, config.enabled, needs_pyramids, region_preset, store_revision])

  //Lazily fetch Sectors cache only when a window contains 'sectors'
  useEffect(() => {
    if (!config.enabled || !needs_sectors)
      return
    let cached = getCachedOverlayGraphSectors(config.borderMode, region_preset)
    if (cached) {
      set_sectors_cache(cached)
      return
    }
    let cancelled = false
    fetchOverlayGraphSectors(config.borderMode, region_preset)
      .then((arg0_data) => {
        if (!cancelled)
          set_sectors_cache(arg0_data)
      })
      .catch((arg0_err) => {
        console.error('[OverlayCompositorManager] Failed fetching sectors cache:', arg0_err)
      })
    return () => {
      cancelled = true
    }
  }, [config.borderMode, config.enabled, needs_sectors, region_preset, store_revision])

  //Lazily fetch Historical Events cache only when a window contains 'events'
  useEffect(() => {
    if (!config.enabled || !needs_events)
      return
    let cached = getCachedOverlayGraphEvents(region_preset)
    if (cached) {
      set_events_cache(cached)
      return
    }
    let cancelled = false
    fetchOverlayGraphEvents(region_preset)
      .then((arg0_data) => {
        if (!cancelled)
          set_events_cache(arg0_data)
      })
      .catch((arg0_err) => {
        console.error('[OverlayCompositorManager] Failed fetching events cache:', arg0_err)
      })
    return () => {
      cancelled = true
    }
  }, [config.enabled, needs_events, region_preset, store_revision])

  let registerWindowRect = useCallback((
    arg0_id: string,
    arg1_rect: DOMRect | null,
    arg2_slots?: OverlayGraphSlotLayout[]
  ) => {
    if (arg1_rect) {
      window_rects_ref.current.set(arg0_id, arg1_rect)
      if (arg2_slots)
        window_slots_ref.current.set(arg0_id, arg2_slots)
    } else {
      window_rects_ref.current.delete(arg0_id)
      window_slots_ref.current.delete(arg0_id)
    }
    emitOverlayRects()
  }, [emitOverlayRects])

  //Persist an isolated update to a SINGLE compositor window without altering any sibling window
  let handleUpdateWindow = useCallback((
    arg0_win_id: string,
    arg1_patch: Partial<OverlayCompositorWindow>
  ) => {
    set_config((arg0_prev) => {
      let cur_wins = normaliseOverlayCompositorWindows(arg0_prev)
      let next_wins = cur_wins.map((arg0_w) =>
        arg0_w.id === arg0_win_id ? { ...arg0_w, ...arg1_patch } : arg0_w
      )
      let first = next_wins[0]
      let next_event_w = arg0_prev.eventBoxWidthPx
      if (next_wins.length === 1 && arg1_patch.eventBoxWidthPx !== undefined)
        next_event_w = arg1_patch.eventBoxWidthPx
      else if (arg1_patch.size?.width) {
        let target_w = next_wins.find((arg0_w) => arg0_w.id === arg0_win_id)
        if (target_w && target_w.charts.length === 1 && target_w.charts[0] === 'events' && next_wins.length === 1)
          next_event_w = arg1_patch.size.width
      }
      return {
        ...arg0_prev,
        chartOrder: next_wins.length === 1 ? [...first.charts] : arg0_prev.chartOrder,
        eventBoxWidthPx: next_event_w,
        position: next_wins.length === 1 ? first.position : arg0_prev.position,
        size: next_wins.length === 1 ? first.size : arg0_prev.size,
        windows: next_wins,
      }
    })
  }, [set_config])

  //Split a single pane out of `arg0_source_win_id` into its own independent draggable window without compressing or resizing the source window
  let handleDetachChart = useCallback((
    arg0_source_win_id: string,
    arg1_chart_id: OverlayGraphChartId,
    arg2_spawn_pos?: { bottom: number; left: number }
  ): string | null => {
    let created_id = `win_${arg1_chart_id}_${Date.now().toString(36)}`
    let did_create = false

    set_config((arg0_prev) => {
      let cur_wins = normaliseOverlayCompositorWindows(arg0_prev)
      let src_win = cur_wins.find((arg0_w) => arg0_w.id === arg0_source_win_id)
      if (!src_win || src_win.charts.length <= 1 || !src_win.charts.includes(arg1_chart_id))
        return arg0_prev

      did_create = true
      let remaining_charts = src_win.charts.filter((arg0_c) => arg0_c !== arg1_chart_id)
      let is_events = arg1_chart_id === 'events'
      let new_w = is_events ? Math.max(260, Math.min(1200, src_win.eventBoxWidthPx ?? arg0_prev.eventBoxWidthPx ?? 540)) : 380
      let new_h = is_events ? 320 : 250
      let spawn_pos = computeSpawnPosition(src_win, new_w, new_h, default_left_offset, arg2_spawn_pos)

      let src_bg_op = Math.max(0, Math.min(0.95, src_win.backgroundOpacity ?? arg0_prev.appearance.backgroundOpacity ?? DEFAULT_OVERLAY_GRAPH_APPEARANCE.backgroundOpacity))
      let new_win: OverlayCompositorWindow = {
        backgroundOpacity: src_bg_op,
        charts: [arg1_chart_id],
        columns: 1,
        eventBoxWidthPx: is_events ? new_w : undefined,
        fontScale: src_win.fontScale,
        graphWidthPct: src_win.graphWidthPct,
        id: created_id,
        locked: false,
        position: spawn_pos,
        size: { height: new_h, width: new_w },
      }

      //Keep source window's exact size, position, columns, backgroundOpacity, graphWidthPct, fontScale intact!
      let next_wins: OverlayCompositorWindow[] = cur_wins.map((arg0_w) =>
        arg0_w.id === arg0_source_win_id
          ? { ...arg0_w, backgroundOpacity: src_bg_op, charts: remaining_charts }
          : {
              ...arg0_w,
              backgroundOpacity: arg0_w.backgroundOpacity ?? arg0_prev.appearance.backgroundOpacity ?? DEFAULT_OVERLAY_GRAPH_APPEARANCE.backgroundOpacity,
            }
      )
      next_wins.push(new_win)

      return {
        ...arg0_prev,
        windows: next_wins,
      }
    })

    return did_create ? created_id : null
  }, [default_left_offset, set_config])

  //Create a brand-new independent window containing an unused (or requested) pane without touching existing windows
  let handleCreateNewWindow = useCallback((arg0_chart_id?: OverlayGraphChartId): string => {
    let created_id = `win_new_${Date.now().toString(36)}`
    set_config((arg0_prev) => {
      let cur_wins = normaliseOverlayCompositorWindows(arg0_prev)
      let used = new Set<OverlayGraphChartId>()
      for (let i = 0; i < cur_wins.length; i++) {
        for (let c = 0; c < cur_wins[i].charts.length; c++)
          used.add(cur_wins[i].charts[c])
      }
      let chosen: OverlayGraphChartId = arg0_chart_id ||
        ALL_OVERLAY_GRAPH_CHART_IDS.find((arg0_c) => !used.has(arg0_c)) ||
        'pyramids'
      let is_events = chosen === 'events'
      let new_w = is_events ? 540 : 380
      let new_h = is_events ? 320 : 250
      let spawn_pos = computeSpawnPosition(cur_wins[cur_wins.length - 1] || null, new_w, new_h, default_left_offset)

      let preserved_wins = cur_wins.map((arg0_w) => ({
        ...arg0_w,
        backgroundOpacity: arg0_w.backgroundOpacity ?? arg0_prev.appearance.backgroundOpacity ?? DEFAULT_OVERLAY_GRAPH_APPEARANCE.backgroundOpacity,
      }))
      let new_win: OverlayCompositorWindow = {
        backgroundOpacity: DEFAULT_OVERLAY_GRAPH_APPEARANCE.backgroundOpacity,
        charts: [chosen],
        columns: 1,
        eventBoxWidthPx: is_events ? new_w : undefined,
        id: created_id,
        locked: false,
        position: spawn_pos,
        size: { height: new_h, width: new_w },
      }
      return {
        ...arg0_prev,
        windows: [...preserved_wins, new_win],
      }
    })
    return created_id
  }, [default_left_offset, set_config])

  //Close any compositor window (including the last remaining window) without touching siblings
  let handleCloseWindow = useCallback((arg0_win_id: string) => {
    set_config((arg0_prev) => {
      let cur_wins = normaliseOverlayCompositorWindows(arg0_prev)
      let next_wins = cur_wins.filter((arg0_w) => arg0_w.id !== arg0_win_id)
      if (next_wins.length === 0) {
        return {
          ...arg0_prev,
          chartOrder: [],
          windows: [],
        }
      }
      let first = next_wins[0]
      let next_app = (next_wins.length === 1 && first.backgroundOpacity !== undefined)
        ? { ...arg0_prev.appearance, backgroundOpacity: first.backgroundOpacity }
        : arg0_prev.appearance
      return {
        ...arg0_prev,
        appearance: next_app,
        chartOrder: next_wins.length === 1 ? [...first.charts] : arg0_prev.chartOrder,
        position: next_wins.length === 1 ? first.position : arg0_prev.position,
        size: next_wins.length === 1 ? first.size : arg0_prev.size,
        windows: next_wins,
      }
    })
    window_rects_ref.current.delete(arg0_win_id)
    window_slots_ref.current.delete(arg0_win_id)
    emitOverlayRects()
    set_appearance_state((arg0_prev) => {
      if (!arg0_prev || arg0_prev.windowId !== arg0_win_id)
        return arg0_prev
      let fallback = windows_ref.current.find((arg0_w) => arg0_w.id !== arg0_win_id)
      return { ...arg0_prev, windowId: fallback ? fallback.id : '' }
    })
  }, [emitOverlayRects, set_config])

  //Merge `arg0_src_id` into `arg1_dst_id` at an explicit zone (drag-over or right-click menu)
  let mergeWindows = useCallback((
    arg0_src_id: string,
    arg1_dst_id: string,
    arg2_zone: CompositorMergeZone = 'into'
  ) => {
    if (arg0_src_id === arg1_dst_id)
      return
    set_config((arg0_prev) => {
      let cur_wins = normaliseOverlayCompositorWindows(arg0_prev)
      let src = cur_wins.find((arg0_w) => arg0_w.id === arg0_src_id)
      let dst = cur_wins.find((arg0_w) => arg0_w.id === arg1_dst_id)
      if (!src || !dst)
        return arg0_prev

      let merged_charts: OverlayGraphChartId[] = (arg2_zone === 'left' || arg2_zone === 'top')
        ? [...src.charts, ...dst.charts]
        : [...dst.charts, ...src.charts]

      let unique_charts: OverlayGraphChartId[] = []
      for (let i = 0; i < merged_charts.length; i++) {
        if (!unique_charts.includes(merged_charts[i]))
          unique_charts.push(merged_charts[i])
      }

      let next_cols: number | undefined = dst.columns
      let next_w = dst.size.width
      let next_h = dst.size.height
      let vw = typeof window !== 'undefined' ? window.innerWidth : 1600
      let vh = typeof window !== 'undefined' ? window.innerHeight : 900

      if (arg2_zone === 'left' || arg2_zone === 'right') {
        next_cols = Math.min(4, Math.max(2, (dst.columns || 1) + 1))
        next_w = Math.min(vw - 24, Math.round(dst.size.width + Math.min(src.size.width, 360)))
      } else if (arg2_zone === 'top' || arg2_zone === 'bottom') {
        next_h = Math.min(vh - 32, Math.round(dst.size.height + Math.min(src.size.height, 240)))
      } else {
        next_cols = undefined
        if (unique_charts.length >= 3 && next_w < 500)
          next_w = Math.min(vw - 24, 540)
        if (unique_charts.length >= 3 && next_h < 460)
          next_h = Math.min(vh - 32, 540)
      }

      let next_wins = cur_wins
        .filter((arg0_w) => arg0_w.id !== arg0_src_id)
        .map((arg0_w) =>
          arg0_w.id === arg1_dst_id
            ? {
                ...arg0_w,
                charts: unique_charts,
                columns: next_cols,
                size: { height: next_h, width: next_w },
              }
            : arg0_w
        )

      let first = next_wins[0]
      let next_app = (next_wins.length === 1 && first.backgroundOpacity !== undefined)
        ? { ...arg0_prev.appearance, backgroundOpacity: first.backgroundOpacity }
        : arg0_prev.appearance
      return {
        ...arg0_prev,
        appearance: next_app,
        chartOrder: next_wins.length === 1 ? [...first.charts] : arg0_prev.chartOrder,
        position: next_wins.length === 1 ? first.position : arg0_prev.position,
        size: next_wins.length === 1 ? first.size : arg0_prev.size,
        windows: next_wins,
      }
    })
  }, [set_config])

  //Hit-test cursor against sibling compositor windows during drag to preview Merge drop zones
  let handleWindowDragMove = useCallback((arg0_dragged_id: string, arg1_client_x: number, arg2_client_y: number) => {
    set_dragging_window_id(arg0_dragged_id)
    let matched: ActiveMergeTarget | null = null
    window_rects_ref.current.forEach((arg0_rect, arg1_id) => {
      if (arg1_id === arg0_dragged_id || matched)
        return
      if (
        arg1_client_x >= arg0_rect.left &&
        arg1_client_x <= arg0_rect.right &&
        arg2_client_y >= arg0_rect.top &&
        arg2_client_y <= arg0_rect.bottom
      ) {
        let rx = (arg1_client_x - arg0_rect.left)/Math.max(1, arg0_rect.width)
        let ry = (arg2_client_y - arg0_rect.top)/Math.max(1, arg0_rect.height)
        let zone: CompositorMergeZone = 'into'
        if (rx < 0.25) zone = 'left'
        else if (rx > 0.75) zone = 'right'
        else if (ry < 0.25) zone = 'top'
        else if (ry > 0.75) zone = 'bottom'
        matched = { targetWindowId: arg1_id, zone }
      }
    })
    merge_target_ref.current = matched
    set_merge_target(matched)
  }, [])

  //Merge dragged window into target window on drop
  let handleWindowDragEnd = useCallback((arg0_dragged_id: string): boolean => {
    set_dragging_window_id(null)
    let active_target = merge_target_ref.current
    merge_target_ref.current = null
    set_merge_target(null)
    if (!active_target || active_target.targetWindowId === arg0_dragged_id)
      return false
    mergeWindows(arg0_dragged_id, active_target.targetWindowId, active_target.zone)
    return true
  }, [mergeWindows])

  //Guard clauses
  if (!config.enabled)
    return null

  //Build compact Right-Click Context Menu
  let ctx_menu_el: React.ReactPortal | null = null
  if (context_menu && !is_headless_export && typeof document !== 'undefined') {
    let ctx_idx = windows.findIndex((arg0_w) => arg0_w.id === context_menu!.windowId)
    let ctx_win = ctx_idx >= 0 ? windows[ctx_idx] : windows[0]
    if (ctx_win) {
      let vw = window.innerWidth
      let vh = window.innerHeight
      let fallback_pos = computeContextMenuPosition(
        context_menu.x,
        context_menu.y,
        CONTEXT_MENU_W,
        CONTEXT_MENU_EST_H,
        vw,
        vh
      )
      let has_measured_pos = Boolean(
        context_menu_pos &&
        context_menu_pos.anchorX === context_menu.x &&
        context_menu_pos.anchorY === context_menu.y
      )
      let menu_x = has_measured_pos ? context_menu_pos!.left : fallback_pos.left
      let menu_y = has_measured_pos ? context_menu_pos!.top : fallback_pos.top
      let clicked_cid = context_menu.clickedChartId && ctx_win.charts.includes(context_menu.clickedChartId)
        ? context_menu.clickedChartId
        : ctx_win.charts[0]
      let clicked_meta = clicked_cid ? chart_meta[clicked_cid] : null
      let win_title = og_t.windowLabel ? og_t.windowLabel.replace('£1£', String(ctx_idx + 1)) : `Window ${ctx_idx + 1}`
      let is_win_locked = ctx_win.locked !== undefined ? Boolean(ctx_win.locked) : Boolean(config.locked)
      let ctx_chart_set = new Set<OverlayGraphChartId>(ctx_win.charts)
      let siblings = windows
        .map((arg0_w, arg1_i) => ({ idx: arg1_i, win: arg0_w }))
        .filter((arg0_x) => arg0_x.win.id !== ctx_win.id)

      ctx_menu_el = createPortal(
        <div
          ref={context_menu_ref}
          data-overlay-context-menu="true"
          onContextMenu={(arg0_e) => arg0_e.preventDefault()}
          className="fixed z-[9600] flex flex-col bg-card border border-border shadow-2xl text-xs font-sans text-card-foreground select-none p-1.5 overflow-hidden"
          style={{
            left: `${menu_x}px`,
            maxHeight: `calc(100dvh - ${CONTEXT_MENU_MARGIN*2}px)`,
            maxWidth: `calc(100vw - ${CONTEXT_MENU_MARGIN*2}px)`,
            top: `${menu_y}px`,
            width: `min(${CONTEXT_MENU_W}px, calc(100vw - ${CONTEXT_MENU_MARGIN*2}px))`,
          }}
        >
          {/* Context Header */}
          <div className="flex items-center justify-between gap-1.5 px-1.5 py-1 border-b border-border/70 shrink-0">
            <span className="font-bold text-foreground truncate">
              {win_title}{clicked_meta ? ` · ${clicked_meta.label}` : ''}
            </span>
            <button
              type="button"
              onClick={() => set_context_menu(null)}
              className="w-5 h-5 flex items-center justify-center text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
            >
              <Icon name="close" size={14} />
            </button>
          </div>

          {/* Scrollable Actions Body (scrolls cleanly only when viewport is shorter than menu content) */}
          <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar pt-1 space-y-1">
            {/* 1. Split Clicked Pane Into New Window */}
            {clicked_cid && ctx_win.charts.length > 1 && (
              <button
                type="button"
                data-overlay-context-split-chart={clicked_cid}
                onClick={() => {
                  let spawn_bottom = Math.max(16, window.innerHeight - context_menu!.y - 140)
                  let spawn_left = context_menu!.x + 16
                  handleDetachChart(ctx_win.id, clicked_cid, { bottom: spawn_bottom, left: spawn_left })
                  set_context_menu(null)
                }}
                className="w-full h-[var(--ui-control-height)] px-2 flex items-center gap-2 text-left bg-primary/15 hover:bg-primary hover:text-primary-foreground text-foreground border border-primary/60 rounded-none cursor-pointer transition-colors font-semibold"
              >
                <Icon name="open_in_new" size={14} className="shrink-0" />
                <span className="truncate">
                  {og_t.splitPaneIntoNewWindow
                    ? og_t.splitPaneIntoNewWindow.replace('£1£', clicked_meta?.label || clicked_cid)
                    : `Split "${clicked_meta?.label || clicked_cid}" into New Window`}
                </span>
              </button>
            )}

            {/* 2. Quick Add / Remove Panes in THIS Window */}
            <div className="px-1 pt-0.5 pb-1 space-y-1 border-b border-border/60">
              <div className="flex items-center justify-between text-[11px] text-muted-foreground px-0.5">
                <span>{og_t.windowPanesToggle || 'Panes in This Window'}</span>
                <span className="tabular-nums">{ctx_win.charts.length}</span>
              </div>
              <div className="grid grid-cols-2 gap-1">
                {ALL_OVERLAY_GRAPH_CHART_IDS.map((arg0_cid) => {
                  let m = chart_meta[arg0_cid]
                  let is_on = ctx_chart_set.has(arg0_cid)
                  return (
                    <button
                      key={arg0_cid}
                      type="button"
                      data-overlay-context-toggle-chart={arg0_cid}
                      onClick={() => {
                        if (is_on) {
                          if (ctx_win.charts.length <= 1) {
                            handleCloseWindow(ctx_win.id)
                            set_context_menu(null)
                            return
                          }
                          handleUpdateWindow(ctx_win.id, {
                            charts: ctx_win.charts.filter((arg0_c) => arg0_c !== arg0_cid),
                          })
                        } else {
                          handleUpdateWindow(ctx_win.id, {
                            charts: [...ctx_win.charts, arg0_cid],
                          })
                        }
                      }}
                      className={`h-[var(--ui-control-height-sm)] px-1.5 inline-flex items-center gap-1 text-xs border rounded-none cursor-pointer transition-colors min-w-0 ${
                        is_on
                          ? 'bg-primary text-primary-foreground border-primary font-bold'
                          : 'bg-background hover:bg-muted text-muted-foreground hover:text-foreground border-border'
                      }`}
                    >
                      <Icon name={m.icon} size={12} className="shrink-0" />
                      <span className="truncate">{m.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* 3. Window Actions: Manage Panes & Rearrange, New Window, Lock, Merge, Close */}
            <button
              type="button"
              data-overlay-context-manage-panes="true"
              onClick={() => {
                set_appearance_state({
                  anchor: { x: context_menu!.x + 8, y: context_menu!.y + 8 },
                  openPanes: true,
                  windowId: ctx_win.id,
                })
                set_context_menu(null)
              }}
              className="w-full h-[var(--ui-control-height)] px-2 flex items-center gap-2 text-left hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors"
            >
              <Icon name="dashboard_customize" size={14} className="text-primary shrink-0" />
              <span className="truncate">{og_t.manageWindowPanes || 'Rearrange Panes & Window Layout…'}</span>
            </button>

            <button
              type="button"
              data-overlay-context-new-window="true"
              onClick={() => {
                let nid = handleCreateNewWindow()
                set_appearance_state({
                  anchor: { x: context_menu!.x + 8, y: context_menu!.y + 8 },
                  openPanes: true,
                  windowId: nid,
                })
                set_context_menu(null)
              }}
              className="w-full h-[var(--ui-control-height)] px-2 flex items-center gap-2 text-left hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors"
            >
              <Icon name="add_box" size={14} className="text-primary shrink-0" />
              <span className="truncate">{og_t.newWindow || 'New Window'}</span>
            </button>

            <button
              type="button"
              data-overlay-context-lock="true"
              onClick={() => {
                handleUpdateWindow(ctx_win.id, { locked: !is_win_locked })
                if (windows.length === 1)
                  set_config((arg0_prev) => ({ ...arg0_prev, locked: !is_win_locked }))
                set_context_menu(null)
              }}
              className="w-full h-[var(--ui-control-height)] px-2 flex items-center gap-2 text-left hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors"
            >
              <Icon name={is_win_locked ? 'lock_open' : 'lock'} size={14} className="text-primary shrink-0" />
              <span className="truncate">
                {is_win_locked ? (og_t.unlockWindow || 'Unlock This Window') : (og_t.lockWindow || 'Lock This Window')}
              </span>
            </button>

            {siblings.map((arg0_sib) => {
              let sib_lbl = og_t.windowLabel ? og_t.windowLabel.replace('£1£', String(arg0_sib.idx + 1)) : `Window ${arg0_sib.idx + 1}`
              return (
                <button
                  key={arg0_sib.win.id}
                  type="button"
                  data-overlay-context-merge-into={arg0_sib.win.id}
                  onClick={() => {
                    mergeWindows(ctx_win.id, arg0_sib.win.id, 'into')
                    set_context_menu(null)
                  }}
                  className="w-full h-[var(--ui-control-height)] px-2 flex items-center gap-2 text-left hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors"
                >
                  <Icon name="merge" size={14} className="text-primary shrink-0" />
                  <span className="truncate">
                    {og_t.mergeIntoWindow ? og_t.mergeIntoWindow.replace('£1£', sib_lbl) : `Merge into ${sib_lbl}`}
                  </span>
                </button>
              )
            })}

            <button
              type="button"
              data-overlay-context-close-window="true"
              onClick={() => {
                handleCloseWindow(ctx_win.id)
                set_context_menu(null)
              }}
              className="w-full h-[var(--ui-control-height)] px-2 flex items-center gap-2 text-left hover:bg-red-500/15 text-red-400 rounded-none cursor-pointer transition-colors"
            >
              <Icon name="delete_outline" size={14} className="shrink-0" />
              <span className="truncate">{og_t.closeWindow || 'Close Window'}</span>
            </button>

            {/* 4. Full Appearance & JSON Presets */}
            <div className="pt-1 border-t border-border/60">
              <button
                type="button"
                data-overlay-context-appearance="true"
                onClick={() => {
                  set_appearance_state({
                    anchor: { x: context_menu!.x + 8, y: context_menu!.y + 8 },
                    openPanes: false,
                    windowId: ctx_win.id,
                  })
                  set_context_menu(null)
                }}
                className="w-full h-[var(--ui-control-height)] px-2 flex items-center gap-2 text-left hover:bg-muted text-foreground rounded-none cursor-pointer transition-colors font-medium"
              >
                <Icon name="tune" size={14} className="text-primary shrink-0" />
                <span className="truncate">{og_t.appearanceTitle || 'Graph Overlay Appearance'}…</span>
              </button>
            </div>
          </div>
        </div>,
        document.body
      )
    }
  }

  //Return statement
  return (
    <>
      {windows.map((arg0_win, arg1_idx) => (
        <OverlayGraphPanel
          key={arg0_win.id}
          config={config}
          currentYear={current_year}
          defaultLeftOffset={arg1_idx === 0 ? default_left_offset : (default_left_offset ?? 16) + arg1_idx*44}
          isHeadlessExport={is_headless_export}
          isLightMode={is_light_mode}
          isPlaying={is_playing}
          isPrimaryWindow={arg1_idx === 0}
          isRenderDriver={is_render_driver}
          isTimelineBarVisible={is_timeline_visible}
          isTimelapseExporting={is_timelapse_exporting}
          managedMode={true}
          mergeDropZone={merge_target && merge_target.targetWindowId === arg0_win.id ? merge_target.zone : null}
          onCloseWindow={handleCloseWindow}
          onDetachChart={handleDetachChart}
          onRegisterRect={registerWindowRect}
          onRequestAppearance={(arg0_pt) => set_appearance_state({ anchor: arg0_pt, openPanes: false, windowId: arg0_win.id })}
          onUpdateWindow={handleUpdateWindow}
          onWindowDragEnd={handleWindowDragEnd}
          onWindowDragMove={handleWindowDragMove}
          setConfig={set_config}
          sharedEvents={active_events}
          sharedLoadError={load_error}
          sharedPyramids={active_pyramids}
          sharedSectors={active_sectors}
          sharedStore={store}
          showTooltips={show_tooltips && !dragging_window_id && !context_menu}
          stadesterDataset={stadester_dataset}
          windowConfig={arg0_win}
          windowCount={windows.length}
        />
      ))}

      {ctx_menu_el}

      {/* Shared Right-Click Appearance & Per-Window Panes Panel */}
      {appearance_state && !is_headless_export && (
        <OverlayGraphAppearancePanel
          anchor={appearance_state.anchor}
          config={config}
          initialOpenPanes={appearance_state.openPanes}
          onChangeTargetWindowId={(arg0_id) => set_appearance_state((arg0_prev) => arg0_prev ? { ...arg0_prev, windowId: arg0_id } : null)}
          onClose={() => set_appearance_state(null)}
          onCloseWindow={handleCloseWindow}
          onCreateWindow={(arg0_cid) => {
            let nid = handleCreateNewWindow(arg0_cid)
            set_appearance_state((arg0_prev) => arg0_prev ? { ...arg0_prev, openPanes: true, windowId: nid } : null)
          }}
          onMergeIntoWindow={(arg0_src, arg1_dst) => {
            mergeWindows(arg0_src, arg1_dst, 'into')
            set_appearance_state((arg0_prev) => arg0_prev ? { ...arg0_prev, windowId: arg1_dst } : null)
          }}
          onSplitPane={(arg0_win_id, arg1_cid) => {
            let nid = handleDetachChart(arg0_win_id, arg1_cid)
            if (nid)
              set_appearance_state((arg0_prev) => arg0_prev ? { ...arg0_prev, openPanes: true, windowId: nid } : null)
          }}
          onUpdateWindow={handleUpdateWindow}
          overlayDateConfig={overlay_date_config}
          setConfig={set_config}
          setOverlayDateConfig={set_overlay_date_config}
          targetWindowId={appearance_state.windowId}
        />
      )}
    </>
  )
}

export default OverlayCompositorManager
