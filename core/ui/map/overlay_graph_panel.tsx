/**
 * Completely transparent, draggable, 8-edge resizable Overlay Graph compositor window
 * prioritised for 60 FPS Timelapse playbacks.
 *
 * Supports:
 * - 1 to 8 charts per window (`economy`, `population`, `gini`, `cities`, `pyramids`, `area`, `sectors`, `events`)
 * - On-hover Detach chart chips (`open_in_new`) to split charts into independent draggable windows
 * - Cross-window drag-and-drop Merge drop zones (`Left`, `Right`, `Top`, `Bottom`, `Into Grid`)
 * - Right-clicking anywhere on the window (even when locked) opens its Appearance & JSON Preset menu
 *
 * @module core/ui/map/overlay_graph_panel
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { OVERLAY_GRAPH_CONFIG, OVERLAY_GRAPH_REGIONAL_PRESETS } from '@common'
import { onOverlayGraphUpdate, onServerReconnect } from '@framework/config/config_hot_reload.ts'
import {
  normaliseOverlayGraphRegionPreset,
  type OverlayCompositorWindow,
  type OverlayGraphChartId,
  type OverlayGraphConfig,
} from '@framework/geopng/types.ts'
import {
  clearOverlayGraphClientCache,
  evaluateOverlayGraphFrame,
  fetchOverlayGraphStore,
  getCachedOverlayGraphStore,
  type IndexedOverlayGraphStore,
} from '@framework/overlay_graph/overlay_graph_client.ts'
import {
  evaluateOverlayEventsAtYear,
  evaluateOverlayEventsByCategoryAtYear,
  evaluateOverlayPyramidsAtYear,
  evaluateOverlaySectorsAtYear,
} from '@framework/overlay_graph/overlay_graph_extra_client.ts'
import type {
  OverlayGraphEventsCache,
  OverlayGraphPyramidsCache,
  OverlayGraphSectorsCache,
} from '../../server/overlay_graph_cache_types.ts'
import { UfDate } from '@framework/utils/uf_date.ts'
import { useUiSurfaceZ } from '@framework/utils/ui_surface_z.ts'
import { Icon } from '@ui/components/icon'
import {
  computeOverlayGraphLayout,
  type OverlayGraphSlotLayout,
} from './overlay_graph_layout.ts'
import {
  renderOverlayGraphCanvas,
  type OverlayGraphHitTarget,
} from './overlay_graph_renderer.ts'
import { OverlayGraphAppearancePanel } from './overlay_graph_appearance_panel.tsx'
import { registerOverlayWindowDrawHandle } from '@framework/video_render/render_frame_compositor.ts'
import { useLocalisation } from '@localisation'

export type CompositorMergeZone = 'bottom' | 'into' | 'left' | 'right' | 'top'

export interface OverlayGraphPanelProps {
  appearanceOpenNonce?: number
  config: OverlayGraphConfig
  currentYear: number
  defaultLeftOffset?: number
  isHeadlessExport?: boolean
  isLightMode?: boolean
  isPlaying?: boolean
  isPrimaryWindow?: boolean
  isRenderDriver?: boolean
  isTimelineBarVisible?: boolean
  isTimelapseExporting?: boolean
  managedMode?: boolean
  mergeDropZone?: CompositorMergeZone | null
  onCloseWindow?: (arg0_win_id: string) => void
  onDetachChart?: (arg0_win_id: string, arg1_chart_id: OverlayGraphChartId, arg2_pos?: { bottom: number; left: number }) => void
  onRegisterRect?: (arg0_win_id: string, arg1_rect: DOMRect | null, arg2_slots?: OverlayGraphSlotLayout[]) => void
  onRequestAppearance?: (arg0_anchor: { x: number; y: number }) => void
  onUpdateWindow?: (arg0_win_id: string, arg1_patch: Partial<OverlayCompositorWindow>) => void
  onWindowDragEnd?: (arg0_win_id: string) => boolean | void
  onWindowDragMove?: (arg0_win_id: string, arg1_client_x: number, arg2_client_y: number) => void
  setConfig: React.Dispatch<React.SetStateAction<OverlayGraphConfig>>
  sharedEvents?: OverlayGraphEventsCache | null
  sharedLoadError?: string | null
  sharedPyramids?: OverlayGraphPyramidsCache | null
  sharedSectors?: OverlayGraphSectorsCache | null
  sharedStore?: IndexedOverlayGraphStore | null
  showTooltips?: boolean
  stadesterDataset?: string
  windowConfig?: OverlayCompositorWindow
  windowCount?: number
}

type ResizeDirection = 'e' | 'n' | 'ne' | 'nw' | 's' | 'se' | 'sw' | 'w'

interface HoverTooltipState {
  target: OverlayGraphHitTarget
  x: number
  y: number
}


/**
 * Transparent draggable/resizable Overlay Graph compositor window with detach/merge controls.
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
  let is_primary = arg0_props.isPrimaryWindow !== false
  let is_render_driver = Boolean(arg0_props.isRenderDriver)
  let is_timelapse_exporting = Boolean(arg0_props.isTimelapseExporting)
  let is_timeline_visible = arg0_props.isTimelineBarVisible !== false
  let managed_mode = Boolean(arg0_props.managedMode)
  let merge_drop_zone = arg0_props.mergeDropZone || null
  let on_close_window = arg0_props.onCloseWindow
  let on_detach_chart = arg0_props.onDetachChart
  let on_register_rect = arg0_props.onRegisterRect
  let on_request_appearance = arg0_props.onRequestAppearance
  let on_update_window = arg0_props.onUpdateWindow
  let on_window_drag_end = arg0_props.onWindowDragEnd
  let on_window_drag_move = arg0_props.onWindowDragMove
  let set_config = arg0_props.setConfig
  let shared_events = arg0_props.sharedEvents ?? null
  let shared_load_error = arg0_props.sharedLoadError ?? null
  let shared_pyramids = arg0_props.sharedPyramids ?? null
  let shared_sectors = arg0_props.sharedSectors ?? null
  let shared_store = arg0_props.sharedStore
  let show_tooltips = arg0_props.showTooltips !== false
  let stadester_dataset = arg0_props.stadesterDataset || 'stadester_2.0'
  let win_cfg = arg0_props.windowConfig
  let window_count = arg0_props.windowCount || 1

  //Declare local instance variables
  let [appearance_anchor, set_appearance_anchor] = useState<{ x: number; y: number } | null>(null)
  let canvas_ref = useRef<HTMLCanvasElement>(null)
  let container_ref = useRef<HTMLDivElement>(null)
  let { format, locale, t } = useLocalisation()
  let hit_targets_ref = useRef<OverlayGraphHitTarget[]>([])
  let last_draw_ms_ref = useRef<number>(0)
  let last_draw_static_sig_ref = useRef<string>('')
  let render_driver_hydrated_ref = useRef<boolean>(false)
  let [hover_tip, set_hover_tip] = useState<HoverTooltipState | null>(null)
  let [is_dragging, set_is_dragging] = useState<boolean>(false)
  let [is_hovered, set_is_hovered] = useState<boolean>(false)
  let [local_load_error, set_local_load_error] = useState<string | null>(null)
  let [local_store, set_local_store] = useState<IndexedOverlayGraphStore | null>(null)
  let og_t = t.overlayGraph!
  let right_down_pos_ref = useRef<{ x: number; y: number } | null>(null)
  let [store_revision, set_store_revision] = useState<number>(0)
  let [viewport, set_viewport] = useState<{ h: number; w: number }>(() => ({
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
    w: typeof window !== 'undefined' ? window.innerWidth : 1600,
  }))

  let window_id = win_cfg?.id || 'main'
  let overlay_surface = useUiSurfaceZ(`overlay_graph:${window_id}`, 32, { bringToFrontOnMount: true })
  let window_charts = (win_cfg && win_cfg.charts.length > 0) ? win_cfg.charts : config.chartOrder
  let is_locked = win_cfg?.locked !== undefined ? Boolean(win_cfg.locked) : Boolean(config.locked)
  let eff_bg_opacity = Math.max(0, Math.min(0.95, win_cfg?.backgroundOpacity ?? config.appearance.backgroundOpacity ?? 0))
  let eff_font_scale = Math.max(0.7, Math.min(1.6, win_cfg?.fontScale ?? config.appearance.fontScale ?? 1.0))
  let eff_graph_width_pct = Math.max(45, Math.min(85, win_cfg?.graphWidthPct ?? config.appearance.graphWidthPct ?? 66))
  let eff_event_box_w = win_cfg?.eventBoxWidthPx ?? config.eventBoxWidthPx
  let eff_event_bg_op = win_cfg?.eventBoxBgOpacity ?? config.appearance.eventBoxBgOpacity ?? 0.55
  let is_single_chart = window_charts.length === 1
  let is_single_events = is_single_chart && window_charts[0] === 'events'
  let region_preset = normaliseOverlayGraphRegionPreset(config.regionPreset)
  let region_preset_meta = OVERLAY_GRAPH_REGIONAL_PRESETS.find((arg0_p) => arg0_p.id === region_preset)
  let region_short_label = region_preset === 'world'
    ? (og_t.worldLabel || 'World')
    : ((region_preset_meta && (og_t as Record<string, string | undefined>)[region_preset_meta.shortLabelKey]) || region_preset_meta?.shortName || region_preset)

  let cached_store = getCachedOverlayGraphStore(config.borderMode, stadester_dataset, region_preset)
  let store: IndexedOverlayGraphStore | null = managed_mode
    ? (shared_store || cached_store || null)
    : (cached_store || (
        local_store &&
        local_store.border_mode === config.borderMode &&
        local_store.stadester_dataset === stadester_dataset &&
        local_store.region_preset === region_preset
          ? local_store
          : null
      ))
  let load_error = managed_mode ? shared_load_error : local_load_error

  //Function body
  useEffect(() => {
    let handleResize = () => {
      set_viewport({ h: window.innerHeight, w: window.innerWidth })
    }
    window.addEventListener('resize', handleResize)
    return () => {
      window.removeEventListener('resize', handleResize)
    }
  }, [])

  //Standalone fallback listeners when used outside OverlayCompositorManager
  let prev_nonce_ref = useRef<number>(appearance_open_nonce)
  useEffect(() => {
    if (managed_mode)
      return
    if (appearance_open_nonce > 0 && appearance_open_nonce !== prev_nonce_ref.current) {
      prev_nonce_ref.current = appearance_open_nonce
      let rect = container_ref.current?.getBoundingClientRect()
      if (rect)
        set_appearance_anchor({ x: rect.right + 12, y: Math.max(24, rect.top) })
      else
        set_appearance_anchor({ x: Math.max(24, viewport.w/2 - 160), y: Math.max(24, viewport.h/2 - 220) })
    }
  }, [appearance_open_nonce, managed_mode, viewport.h, viewport.w])

  useEffect(() => {
    if (managed_mode)
      return
    let invalidate = () => {
      clearOverlayGraphClientCache()
      set_store_revision((arg0_prev) => arg0_prev + 1)
    }
    let unsub_og = onOverlayGraphUpdate(invalidate)
    let unsub_reconn = onServerReconnect(invalidate)
    return () => {
      unsub_og()
      unsub_reconn()
    }
  }, [managed_mode])

  useEffect(() => {
    if (managed_mode || !config.enabled)
      return
    let cached = getCachedOverlayGraphStore(config.borderMode, stadester_dataset, region_preset)
    if (cached) {
      set_local_load_error(null)
      set_local_store(cached)
      return
    }

    let cancelled = false
    fetchOverlayGraphStore(config.borderMode, stadester_dataset, region_preset)
      .then((arg0_loaded) => {
        if (!cancelled) {
          set_local_load_error(null)
          set_local_store(arg0_loaded)
        }
      })
      .catch((arg0_err) => {
        if (!cancelled)
          set_local_load_error(String(arg0_err?.message || 'Failed loading overlay cache'))
      })
    return () => {
      cancelled = true
    }
  }, [config.borderMode, config.enabled, managed_mode, region_preset, stadester_dataset, store_revision])

  //Compute clamped window geometry (single-chart detached windows allow compact dimensions)
  let layout_defaults = OVERLAY_GRAPH_CONFIG.defaultLayout
  let min_w = is_single_chart ? (is_single_events ? 180 : 220) : layout_defaults.minWidth
  let min_h = is_single_chart ? 150 : layout_defaults.minHeight
  let max_w = Math.max(min_w, Math.min(layout_defaults.maxWidth, viewport.w - 16))
  let max_h = Math.max(min_h, Math.min(layout_defaults.maxHeight, viewport.h - 24))
  let raw_size = win_cfg?.size || config.size
  let panel_w = Math.max(min_w, Math.min(max_w, Math.round(raw_size.width || layout_defaults.width)))
  let panel_h = Math.max(min_h, Math.min(max_h, Math.round(raw_size.height || layout_defaults.height)))

  let default_bottom = (is_timeline_visible && !is_headless_export && !is_timelapse_exporting)
    ? layout_defaults.bottomOffset
    : layout_defaults.bottomOffsetCollapsed

  let raw_pos = win_cfg ? win_cfg.position : config.position
  let raw_left = raw_pos !== null
    ? raw_pos.left
    : (default_left_offset !== undefined ? default_left_offset : layout_defaults.leftOffset)
  let raw_bottom = raw_pos !== null ? raw_pos.bottom : default_bottom
  let panel_left = Math.max(8, Math.min(Math.max(8, viewport.w - panel_w - 8), Math.round(raw_left)))
  let panel_bottom = Math.max(8, Math.min(Math.max(8, viewport.h - panel_h - 8), Math.round(raw_bottom)))

  //Standalone right-click capture only when rendered outside OverlayCompositorManager (manager handles Z-ordered capture)
  useEffect(() => {
    if (managed_mode || !config.enabled || is_headless_export)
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
        let anchor_pt = { x: arg0_e.clientX + 8, y: arg0_e.clientY + 8 }
        if (on_request_appearance)
          on_request_appearance(anchor_pt)
        else
          set_appearance_anchor(anchor_pt)
      }
    }

    window.addEventListener('mousedown', handleMouseDown, true)
    window.addEventListener('contextmenu', handleContextMenu, true)
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true)
      window.removeEventListener('contextmenu', handleContextMenu, true)
    }
  }, [config.enabled, is_headless_export, managed_mode, on_request_appearance])

  let continent_names = useMemo<Record<string, string>>(() => ({
    africa: og_t.continentAfrica || 'Africa',
    asia: og_t.continentAsia || 'Asia',
    europe: og_t.continentEurope || 'Europe',
    north_america: og_t.continentNorthAmerica || 'North America',
    oceania: og_t.continentOceania || 'Oceania',
    south_america: og_t.continentSouthAmerica || 'South America',
  }), [og_t])

  let titles = useMemo(() => {
    let yr_label = UfDate.formatYear(UfDate.fromFractionalYear(current_year).year, locale)
    let area_count = config.counts.area ?? 20
    let pyr_count = config.counts.pyramids ?? 10
    let sec_count = config.counts.sectors ?? 10
    return {
      area: og_t.chartAreaTitle ? format(og_t.chartAreaTitle, String(area_count)) : `Top ${area_count} Area (km²)`,
      eventLabels: {
        inventions: og_t.eventCatInventions || 'Science',
        politics: og_t.eventCatPolitics || 'Politics',
        society: og_t.eventCatSociety || 'Society',
      },
      events: og_t.chartEventsTitle || 'Historical Events',
      femaleLabel: og_t.pyramidFemale || 'Female',
      maleLabel: og_t.pyramidMale || 'Male',
      ne: format(og_t.chartNeTitle, String(config.counts.ne)),
      neContinent: region_preset === 'world'
        ? (og_t.chartNeContinentTitle || 'Population by Continent')
        : (og_t.chartNeSubregionTitle || 'Population by Subregion'),
      noData: format(og_t.noDataAtYear, yr_label),
      nw: format(og_t.chartNwTitle, String(config.counts.nw)),
      nwContinent: region_preset === 'world'
        ? (og_t.chartNwContinentTitle || 'Economies by Continent (GDP PPP, FY$2000)')
        : (og_t.chartNwSubregionTitle || 'Economies by Subregion (GDP PPP, FY$2000)'),
      pyramids: og_t.chartPyramidsTitle ? format(og_t.chartPyramidsTitle, String(pyr_count)) : `Top ${pyr_count} Population Pyramids`,
      se: format(og_t.chartSeTitle, String(config.counts.se)),
      sectorLabels: {
        agriculture: og_t.sectorAgriculture || 'Agriculture',
        informal: og_t.sectorInformal || 'Informal',
        manufacturing: og_t.sectorManufacturing || 'Manufacturing',
        services: og_t.sectorServices || 'Services',
      },
      sectors: og_t.chartSectorsTitle ? format(og_t.chartSectorsTitle, String(sec_count)) : `Top ${sec_count} Economies by Sector`,
      sw: format(og_t.chartSwTitle, String(config.counts.sw)),
      swContinent: region_preset === 'world'
        ? (og_t.chartSwContinentTitle || 'Gini by Continent (GDP PPP)')
        : (og_t.chartSwSubregionTitle || 'Gini by Subregion (GDP PPP)'),
      worldGdpTitle: og_t.worldGdpTitle || 'GDP PPP, FY$2000',
      worldPopTitle: og_t.worldPopTitle || 'Population',
      worldPrefix: region_preset === 'world'
        ? (og_t.worldPrefix || '(World)')
        : `(${region_short_label})`,
    }
  }, [
    config.counts.area,
    config.counts.ne,
    config.counts.nw,
    config.counts.pyramids,
    config.counts.se,
    config.counts.sectors,
    config.counts.sw,
    current_year,
    format,
    locale,
    og_t,
    region_preset,
    region_short_label,
  ])

  let slot_layouts = useMemo<OverlayGraphSlotLayout[]>(() => {
    let computed = computeOverlayGraphLayout({
      chartOrder: window_charts,
      columns: win_cfg?.columns,
      eventBoxWidthPx: eff_event_box_w,
      graphWidthPct: eff_graph_width_pct,
      height: panel_h,
      scale: eff_font_scale,
      width: panel_w,
    })
    return computed.slots
  }, [
    eff_event_box_w,
    eff_font_scale,
    eff_graph_width_pct,
    panel_h,
    panel_w,
    win_cfg?.columns,
    window_charts,
  ])

  //Keep parent compositor rect + pane slot map synced for Z-ordered right-click menus, merge hit-testing, and native-label exclusion
  useLayoutEffect(() => {
    if (!on_register_rect)
      return
    let el = container_ref.current
    if (el)
      on_register_rect(window_id, el.getBoundingClientRect(), slot_layouts)
    return () => {
      on_register_rect(window_id, null)
    }
  }, [on_register_rect, panel_bottom, panel_h, panel_left, panel_w, slot_layouts, viewport.h, viewport.w, window_id])

  //Synchronous 60 FPS Canvas 2D draw
  useLayoutEffect(() => {
    if (!config.enabled)
      return

    let canvas = canvas_ref.current
    if (!canvas || !store) {
      if (is_render_driver)
      render_driver_hydrated_ref.current = true
    if (is_primary) {
        ;(window as any).__overlayGraphReady = false
      }
      return
    }

    let dpr = Math.min(2, window.devicePixelRatio || 1)
    let static_sig = `${region_preset}:${panel_w}x${panel_h}:${dpr}:${is_light_mode ? 1 : 0}:${eff_bg_opacity}:${eff_font_scale}:${eff_graph_width_pct}:${window_charts.join(',')}:${win_cfg?.columns || 0}`
    //In deterministic ?render_driver=1 mode, RenderFrameCompositor calls `redrawAtYear` directly per frame;
    //skip redundant React-triggered canvas repaints after initial hydration when layout/static config is unchanged.
    if (is_render_driver && render_driver_hydrated_ref.current && last_draw_static_sig_ref.current === static_sig)
      return
    let now_ms = performance.now()
    //During live interactive playback, pace 8-chart Canvas 2D redraws to ~30 Hz so map vector rendering stays smooth
    if (
      is_playing &&
      !is_render_driver &&
      !is_headless_export &&
      !is_timelapse_exporting &&
      last_draw_static_sig_ref.current === static_sig &&
      (now_ms - last_draw_ms_ref.current) < 33
    ) {
      return
    }
    last_draw_ms_ref.current = now_ms
    last_draw_static_sig_ref.current = static_sig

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
    let baseline_label = region_short_label
    let eval_pyramids = window_charts.includes('pyramids')
      ? evaluateOverlayPyramidsAtYear(shared_pyramids, current_year, config.counts.pyramids ?? 10, baseline_label)
      : null
    let eval_sectors = window_charts.includes('sectors')
      ? evaluateOverlaySectorsAtYear(shared_sectors, current_year, config.counts.sectors ?? 10, baseline_label)
      : null
    let eval_events = window_charts.includes('events')
      ? evaluateOverlayEventsAtYear(shared_events, current_year, 36)
      : []
    let eval_events_by_cat = window_charts.includes('events')
      ? evaluateOverlayEventsByCategoryAtYear(shared_events, current_year, 18)
      : null

    hit_targets_ref.current = renderOverlayGraphCanvas(ctx, {
      backgroundOpacity: eff_bg_opacity,
      chartOrder: window_charts,
      columns: win_cfg?.columns,
      config,
      dpr,
      eventBoxBgOpacity: eff_event_bg_op,
      eventBoxWidthPx: eff_event_box_w,
      events: eval_events,
      eventsByCategory: eval_events_by_cat,
      fontScale: eff_font_scale,
      frame: evaluated,
      graphWidthPct: eff_graph_width_pct,
      height: panel_h,
      isLightMode: is_light_mode,
      pyramids: eval_pyramids,
      sectors: eval_sectors,
      titles,
      width: panel_w,
    })

    if (is_render_driver)
      render_driver_hydrated_ref.current = true
    if (is_primary) {
      ;(window as any).__overlayGraphReady = true
      ;(window as any).__overlayGraphYear = current_year
    }
  }, [
    config,
    continent_names,
    current_year,
    is_light_mode,
    is_primary,
    is_render_driver,
    og_t.worldLabel,
    panel_h,
    panel_w,
    region_preset,
    region_short_label,
    shared_events,
    shared_pyramids,
    shared_sectors,
    store,
    titles,
    eff_bg_opacity,
    eff_event_bg_op,
    eff_event_box_w,
    eff_font_scale,
    eff_graph_width_pct,
    win_cfg?.columns,
    window_charts,
  ])

  //Register synchronous direct-canvas redraw handle strictly in deterministic ?render_driver=1 mode
  let direct_draw_state_ref = useRef({
    config,
    continent_names,
    eff_bg_opacity,
    eff_event_bg_op,
    eff_event_box_w,
    eff_font_scale,
    eff_graph_width_pct,
    format,
    is_light_mode,
    locale,
    og_t,
    panel_h,
    panel_w,
    region_short_label,
    shared_events,
    shared_pyramids,
    shared_sectors,
    store,
    titles,
    win_columns: win_cfg?.columns,
    window_charts,
  })
  direct_draw_state_ref.current = {
    config,
    continent_names,
    eff_bg_opacity,
    eff_event_bg_op,
    eff_event_box_w,
    eff_font_scale,
    eff_graph_width_pct,
    format,
    is_light_mode,
    locale,
    og_t,
    panel_h,
    panel_w,
    region_short_label,
    shared_events,
    shared_pyramids,
    shared_sectors,
    store,
    titles,
    win_columns: win_cfg?.columns,
    window_charts,
  }

  useLayoutEffect(() => {
    if (!is_render_driver || !config.enabled)
      return
    let canvas = canvas_ref.current
    if (!canvas)
      return

    let last_events_only_sig = ''

    registerOverlayWindowDrawHandle(window_id, {
      canvas,
      getContainerRect: () => container_ref.current?.getBoundingClientRect() || null,
      isReady: () => {
        let st = direct_draw_state_ref.current
        if (!st.store)
          return false
        if (st.window_charts.includes('pyramids') && !st.shared_pyramids)
          return false
        if (st.window_charts.includes('sectors') && !st.shared_sectors)
          return false
        if (st.window_charts.includes('events') && !st.shared_events)
          return false
        return true
      },
      redrawAtYear: (arg0_year: number) => {
        let st = direct_draw_state_ref.current
        let cur_canvas = canvas_ref.current
        if (!cur_canvas || !st.store)
          return false
        let dpr = Math.min(2, window.devicePixelRatio || 1)
        let target_pw = Math.max(1, Math.round(st.panel_w*dpr))
        let target_ph = Math.max(1, Math.round(st.panel_h*dpr))
        let resized = cur_canvas.width !== target_pw || cur_canvas.height !== target_ph
        if (resized) {
          cur_canvas.width = target_pw
          cur_canvas.height = target_ph
          last_events_only_sig = ''
        }

        let is_events_only = st.window_charts.length === 1 && st.window_charts[0] === 'events'
        let has_events = is_events_only || st.window_charts.includes('events')
        let eval_events = has_events
          ? evaluateOverlayEventsAtYear(st.shared_events, arg0_year, 36)
          : []
        let eval_events_by_cat = has_events
          ? evaluateOverlayEventsByCategoryAtYear(st.shared_events, arg0_year, 18)
          : null

        if (is_events_only && eval_events_by_cat) {
          let p_arr = eval_events_by_cat.politics
          let s_arr = eval_events_by_cat.society
          let i_arr = eval_events_by_cat.science
          let ev_sig_parts: string[] = [`${target_pw}x${target_ph}|${st.eff_event_bg_op}|${st.eff_font_scale}|${st.is_light_mode ? 1 : 0}`]
          let buckets = [p_arr, s_arr, i_arr]
          for (let b = 0; b < buckets.length; b++) {
            let arr = buckets[b]
            let tail = Math.max(0, arr.length - 8)
            ev_sig_parts.push(`#${b}:${arr.length}`)
            for (let k = tail; k < arr.length; k++)
              ev_sig_parts.push(`${arr[k].date_label}|${arr[k].is_recent ? 1 : 0}|${arr[k].text}`)
          }
          let ev_sig = ev_sig_parts.join('\x01')
          if (!resized && ev_sig === last_events_only_sig)
            return false
          last_events_only_sig = ev_sig
        }

        let ctx = cur_canvas.getContext('2d')
        if (!ctx)
          return false
        let evaluated = is_events_only
          ? {
              area_series: [],
              area_window_start: arg0_year,
              cities_se: [],
              current_year: arg0_year,
              evicted_area_series: [],
              evicted_gdp_nw: [],
              evicted_pop_ne: [],
              first_gdp_polity_year: null,
              first_pop_polity_year: null,
              gdp_is_continent: false,
              gdp_nw: [],
              gdp_window_start: arg0_year,
              gini_is_continent: false,
              gini_sw: [],
              max_world_gdp: 0,
              max_world_pop: 0,
              pop_is_continent: false,
              pop_ne: [],
              pop_window_start: arg0_year,
              window_end: arg0_year,
              window_start: arg0_year,
              world_gdp: 0,
              world_pop: 0,
            }
          : evaluateOverlayGraphFrame(st.store, arg0_year, st.config, st.continent_names)
        let eval_pyramids = st.window_charts.includes('pyramids')
          ? evaluateOverlayPyramidsAtYear(st.shared_pyramids, arg0_year, st.config.counts.pyramids ?? 10, st.region_short_label)
          : null
        let eval_sectors = st.window_charts.includes('sectors')
          ? evaluateOverlaySectorsAtYear(st.shared_sectors, arg0_year, st.config.counts.sectors ?? 10, st.region_short_label)
          : null
        let yr_lbl = UfDate.formatYear(UfDate.fromFractionalYear(arg0_year).year, st.locale)
        renderOverlayGraphCanvas(ctx, {
          backgroundOpacity: st.eff_bg_opacity,
          chartOrder: st.window_charts,
          columns: st.win_columns,
          config: st.config,
          dpr,
          enableSlotCache: true,
          eventBoxBgOpacity: st.eff_event_bg_op,
          eventBoxWidthPx: st.eff_event_box_w,
          events: eval_events,
          eventsByCategory: eval_events_by_cat,
          fontScale: st.eff_font_scale,
          frame: evaluated,
          graphWidthPct: st.eff_graph_width_pct,
          height: st.panel_h,
          isLightMode: st.is_light_mode,
          pyramids: eval_pyramids,
          sectors: eval_sectors,
          skipHitTargets: true,
          slotCachePrefix: window_id,
          titles: {
            ...st.titles,
            noData: st.format(st.og_t.noDataAtYear, yr_lbl),
          },
          width: st.panel_w,
        })
        return true
      },
      windowId: window_id,
    })

    return () => {
      registerOverlayWindowDrawHandle(window_id, null)
    }
  }, [config.enabled, is_render_driver, window_id])

  let show_loading_banner = Boolean(!store && !load_error)
  let effective_hover_tip = (!is_playing && !is_locked && !is_dragging) ? hover_tip : null

  let commitPosition = useCallback((arg0_pos: { bottom: number; left: number }) => {
    if (on_update_window) {
      on_update_window(window_id, { position: arg0_pos })
    } else {
      set_config((arg0_prev) => ({ ...arg0_prev, position: arg0_pos }))
    }
  }, [on_update_window, set_config, window_id])

  let commitBounds = useCallback((
    arg0_pos: { bottom: number; left: number },
    arg1_size: { height: number; width: number }
  ) => {
    if (on_update_window) {
      on_update_window(window_id, {
        ...(is_single_events ? { eventBoxWidthPx: arg1_size.width } : {}),
        position: arg0_pos,
        size: arg1_size,
      })
    } else {
      set_config((arg0_prev) => ({
        ...arg0_prev,
        position: arg0_pos,
        size: arg1_size,
      }))
    }
  }, [is_single_events, on_update_window, set_config, window_id])

  //Drag-to-reposition (and cross-window compositor merge) handler
  let handleBodyPointerDown = useCallback((arg0_e: React.PointerEvent<HTMLDivElement>) => {
    if (arg0_e.button !== 0 || is_locked || is_headless_export)
      return
    let target_el = arg0_e.target as HTMLElement | null
    if (target_el && target_el.closest('[data-overlay-detach-btn="true"]'))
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

      if (on_window_drag_move && window_count > 1)
        on_window_drag_move(window_id, arg0_mv.clientX, arg0_mv.clientY)

      if (!raf_id) {
        raf_id = requestAnimationFrame(() => {
          raf_id = 0
          commitPosition({ bottom: pending_bottom, left: pending_left })
        })
      }
    }

    let handleUp = () => {
      if (raf_id)
        cancelAnimationFrame(raf_id)
      if (moved) {
        let did_merge = Boolean(on_window_drag_end && window_count > 1 && on_window_drag_end(window_id))
        if (!did_merge)
          commitPosition({ bottom: pending_bottom, left: pending_left })
      }
      set_is_dragging(false)
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
  }, [
    commitPosition,
    is_headless_export,
    is_locked,
    on_window_drag_end,
    on_window_drag_move,
    panel_bottom,
    panel_h,
    panel_left,
    panel_w,
    window_count,
    window_id,
  ])

  //8-direction edge/corner resize handler
  let startResize = useCallback((arg0_dir: ResizeDirection, arg1_e: React.PointerEvent<HTMLDivElement>) => {
    if (arg1_e.button !== 0 || is_locked || is_headless_export)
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
      let cap_w = Math.min(layout_defaults.maxWidth, vw - 16)
      let cap_h = Math.min(layout_defaults.maxHeight, vh - 24)

      next_w = orig_w
      next_h = orig_h
      next_left = orig_left
      next_bottom = orig_bottom

      if (dir.includes('e'))
        next_w = Math.max(min_w, Math.min(cap_w, Math.min(vw - orig_left - 8, Math.round(orig_w + dx))))
      if (dir.includes('w')) {
        let max_expand_left = orig_left - 8
        let delta_w = Math.max(-(orig_w - min_w), Math.min(Math.min(cap_w - orig_w, max_expand_left), Math.round(-dx)))
        next_w = orig_w + delta_w
        next_left = orig_left - delta_w
      }
      if (dir.includes('n'))
        next_h = Math.max(min_h, Math.min(cap_h, Math.min(vh - orig_bottom - 8, Math.round(orig_h - dy))))
      if (dir.includes('s')) {
        let max_expand_down = orig_bottom - 8
        let delta_h = Math.max(-(orig_h - min_h), Math.min(Math.min(cap_h - orig_h, max_expand_down), Math.round(dy)))
        next_h = orig_h + delta_h
        next_bottom = orig_bottom - delta_h
      }

      if (!raf_id) {
        raf_id = requestAnimationFrame(() => {
          raf_id = 0
          commitBounds({ bottom: next_bottom, left: next_left }, { height: next_h, width: next_w })
        })
      }
    }

    let handleUp = () => {
      if (raf_id)
        cancelAnimationFrame(raf_id)
      commitBounds({ bottom: next_bottom, left: next_left }, { height: next_h, width: next_w })
      set_is_dragging(false)
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
    }

    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
  }, [commitBounds, is_headless_export, is_locked, layout_defaults, min_h, min_w, panel_bottom, panel_h, panel_left, panel_w])

  //Hover tooltip hit-test
  let handlePointerMove = useCallback((arg0_e: React.PointerEvent<HTMLDivElement>) => {
    if (is_locked || is_dragging || is_playing || is_headless_export || is_timelapse_exporting || !show_tooltips) {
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

    if (matched)
      set_hover_tip({ target: matched, x: arg0_e.clientX, y: arg0_e.clientY })
    else if (hover_tip)
      set_hover_tip(null)
  }, [hover_tip, is_dragging, is_headless_export, is_locked, is_playing, is_timelapse_exporting, show_tooltips])

  //Guard clauses
  if (!config.enabled)
    return null

  let show_edit_chrome = !is_locked && !is_playing && !is_headless_export && !is_timelapse_exporting && (is_hovered || is_dragging)
  let panel_top = viewport.h - panel_bottom - panel_h
  let place_handle_inside = panel_top < 28

  let merge_zone_style: React.CSSProperties | null = null
  let merge_zone_label = ''
  if (merge_drop_zone) {
    if (merge_drop_zone === 'left') {
      merge_zone_style = { bottom: 0, left: 0, position: 'absolute', top: 0, width: '35%' }
      merge_zone_label = og_t.mergeLeft || 'Merge Left'
    } else if (merge_drop_zone === 'right') {
      merge_zone_style = { bottom: 0, position: 'absolute', right: 0, top: 0, width: '35%' }
      merge_zone_label = og_t.mergeRight || 'Merge Right'
    } else if (merge_drop_zone === 'top') {
      merge_zone_style = { height: '35%', left: 0, position: 'absolute', right: 0, top: 0 }
      merge_zone_label = og_t.mergeTop || 'Merge Top'
    } else if (merge_drop_zone === 'bottom') {
      merge_zone_style = { bottom: 0, height: '35%', left: 0, position: 'absolute', right: 0 }
      merge_zone_label = og_t.mergeBottom || 'Merge Bottom'
    } else {
      merge_zone_style = { inset: '6px', position: 'absolute' }
      merge_zone_label = og_t.mergeIntoGrid || 'Merge Into Window'
    }
  }

  //Return statement
  return (
    <>
      <div
        ref={container_ref}
        data-overlay-graph-panel="true"
        data-overlay-window-id={window_id}
        onMouseDownCapture={overlay_surface.bringToFront}
        onPointerDownCapture={overlay_surface.bringToFront}
        onPointerEnter={() => set_is_hovered(true)}
        onPointerLeave={() => {
          set_is_hovered(false)
          set_hover_tip(null)
        }}
        onPointerDown={handleBodyPointerDown}
        onPointerMove={handlePointerMove}
        className={`fixed select-none font-sans ${
          is_locked ? 'pointer-events-none' : (is_dragging ? 'cursor-grabbing' : 'cursor-grab')
        }`}
        style={{
          backgroundColor: 'transparent',
          bottom: `${panel_bottom}px`,
          height: `${panel_h}px`,
          left: `${panel_left}px`,
          width: `${panel_w}px`,
          zIndex: overlay_surface.zIndex,
        }}
      >
        {/* Pure Transparent High-DPI Canvas */}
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

        {/* Compositor Merge Drop-Zone Highlight */}
        {merge_drop_zone && merge_zone_style && (
          <div
            data-overlay-merge-zone={merge_drop_zone}
            className="pointer-events-none border-2 border-primary bg-primary/25 backdrop-blur-[2px] flex items-center justify-center z-30"
            style={merge_zone_style}
          >
            <span className="px-2 py-1 bg-card/95 border border-primary text-xs font-bold text-foreground shadow-md flex items-center gap-1">
              <Icon name="merge" size={14} className="text-primary" />
              <span>{merge_zone_label}</span>
            </span>
          </div>
        )}

        {/* Hover-Only Subtle Outline, Window Drag Handle, and Per-Chart Detach Chips */}
        {show_edit_chrome && (
          <>
            <div
              className="border border-dashed border-foreground/35 pointer-events-none"
              style={{ inset: '0px', position: 'absolute' }}
            />
            <div
              data-overlay-graph-handle="true"
              onPointerDown={handleBodyPointerDown}
              className={`z-20 flex items-center gap-1.5 px-2 h-[var(--ui-control-height-sm)] bg-card/95 backdrop-blur-md border border-border shadow-md text-xs text-muted-foreground whitespace-nowrap select-none ${
                is_dragging ? 'cursor-grabbing' : 'cursor-grab'
              }`}
              style={{
                position: 'absolute',
                right: place_handle_inside ? '14px' : '0px',
                top: place_handle_inside ? '6px' : '-26px',
              }}
            >
              <Icon name="drag_indicator" size={14} className="text-primary shrink-0" />
              <span className="text-foreground font-medium">
                {config.borderMode === 'defacto' ? og_t.bordersDefacto : og_t.bordersDejure}
              </span>
              {window_count > 1 && (
                <>
                  <span className="opacity-60">·</span>
                  <span>{og_t.dragToMergeHint || 'Drag onto window to merge'}</span>
                </>
              )}
              {window_count <= 1 && (
                <>
                  <span className="opacity-60">·</span>
                  <span>{og_t.rightClickHint}</span>
                </>
              )}
              {on_close_window && (
                <button
                  type="button"
                  data-overlay-window-close-btn={window_id}
                  onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
                  onClick={(arg0_e) => {
                    arg0_e.stopPropagation()
                    on_close_window(window_id)
                  }}
                  title={og_t.closeWindow || 'Close Window'}
                  aria-label={og_t.closeWindow || 'Close Window'}
                  className="ml-0.5 w-5 h-5 inline-flex items-center justify-center text-muted-foreground hover:text-red-400 hover:bg-muted/70 cursor-pointer shrink-0 transition-colors"
                >
                  <Icon name="close" size={13} />
                </button>
              )}
            </div>

            {/* Per-Slot Detach Chips (only when window holds 2+ charts) */}
            {on_detach_chart && window_charts.length > 1 && !is_dragging && slot_layouts.map((arg0_slot) => (
              <button
                key={`detach_${arg0_slot.chart_id}`}
                type="button"
                data-overlay-detach-btn="true"
                data-overlay-detach-chart={arg0_slot.chart_id}
                onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
                onClick={(arg0_e) => {
                  arg0_e.stopPropagation()
                  on_detach_chart(window_id, arg0_slot.chart_id)
                }}
                title={og_t.detachChart || 'Detach into window'}
                aria-label={`${og_t.detachChart || 'Detach into window'}: ${arg0_slot.chart_id}`}
                className="z-20 h-[var(--ui-control-height-sm)] px-1.5 inline-flex items-center gap-1 bg-card/90 hover:bg-primary hover:text-primary-foreground text-foreground border border-border shadow-sm text-xs rounded-none cursor-pointer transition-colors"
                style={{
                  left: `${Math.max(4, Math.min(panel_w - 72, Math.round(arg0_slot.box.x + arg0_slot.box.w - 66)))}px`,
                  position: 'absolute',
                  top: `${Math.max(4, Math.round(arg0_slot.box.y + 2))}px`,
                }}
              >
                <Icon name="open_in_new" size={13} />
                <span>{og_t.detachShort || 'Detach'}</span>
              </button>
            ))}
          </>
        )}

        {!is_locked && !is_headless_export && (
          <>
            <div onPointerDown={(arg0_e) => startResize('n', arg0_e)} className="cursor-ns-resize" style={{ height: '8px', left: '10px', position: 'absolute', right: '10px', top: '-4px' }} />
            <div onPointerDown={(arg0_e) => startResize('s', arg0_e)} className="cursor-ns-resize" style={{ bottom: '-4px', height: '8px', left: '10px', position: 'absolute', right: '10px' }} />
            <div onPointerDown={(arg0_e) => startResize('w', arg0_e)} className="cursor-ew-resize" style={{ bottom: '10px', left: '-4px', position: 'absolute', top: '10px', width: '8px' }} />
            <div onPointerDown={(arg0_e) => startResize('e', arg0_e)} className="cursor-ew-resize" style={{ bottom: '10px', position: 'absolute', right: '-4px', top: '10px', width: '8px' }} />

            <div onPointerDown={(arg0_e) => startResize('nw', arg0_e)} className="cursor-nwse-resize" style={{ height: '12px', left: '-4px', position: 'absolute', top: '-4px', width: '12px' }}>
              {show_edit_chrome && <span className="block border-t-2 border-l-2 border-primary pointer-events-none" style={{ height: '8px', left: '4px', position: 'absolute', top: '4px', width: '8px' }} />}
            </div>
            <div onPointerDown={(arg0_e) => startResize('ne', arg0_e)} className="cursor-nesw-resize" style={{ height: '12px', position: 'absolute', right: '-4px', top: '-4px', width: '12px' }}>
              {show_edit_chrome && <span className="block border-t-2 border-r-2 border-primary pointer-events-none" style={{ height: '8px', position: 'absolute', right: '4px', top: '4px', width: '8px' }} />}
            </div>
            <div onPointerDown={(arg0_e) => startResize('sw', arg0_e)} className="cursor-nesw-resize" style={{ bottom: '-4px', height: '12px', left: '-4px', position: 'absolute', width: '12px' }}>
              {show_edit_chrome && <span className="block border-b-2 border-l-2 border-primary pointer-events-none" style={{ bottom: '4px', height: '8px', left: '4px', position: 'absolute', width: '8px' }} />}
            </div>
            <div onPointerDown={(arg0_e) => startResize('se', arg0_e)} className="cursor-nwse-resize" style={{ bottom: '-4px', height: '12px', position: 'absolute', right: '-4px', width: '12px' }}>
              {show_edit_chrome && <span className="block border-b-2 border-r-2 border-primary pointer-events-none" style={{ bottom: '4px', height: '8px', right: '4px', position: 'absolute', width: '8px' }} />}
            </div>
          </>
        )}
      </div>

      {/* Interactive Hover Tooltip (unlocked & idle) */}
      {effective_hover_tip && (
        <div
          className="fixed z-[9650] pointer-events-none bg-card/95 backdrop-blur-md border border-border px-2 py-1.5 shadow-xl text-xs font-sans text-card-foreground max-w-[260px]"
          style={{
            left: `${Math.min(viewport.w - 270, effective_hover_tip.x + 14)}px`,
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

      {/* Standalone fallback Appearance Panel when not rendered by OverlayCompositorManager */}
      {!managed_mode && appearance_anchor && !is_headless_export && (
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
