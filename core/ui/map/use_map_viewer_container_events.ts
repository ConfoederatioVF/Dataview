import { useCallback, useEffect, useRef } from 'react'
import { clearStuckControllerState } from './smooth_controllers'

export interface UseMapViewerContainerEventsOptions {
  countries_mode?: boolean
  deck_ref?: React.MutableRefObject<any>
  drawing_system: any
  hover_raf_ref: React.MutableRefObject<number | null>
  hovered_city_pos: { x: number; y: number } | null
  is_drawing: boolean
  is_interacting_ref: React.MutableRefObject<boolean>
  last_pointer_type_ref?: React.MutableRefObject<string | null>
  on_hover_clickable_tier_change?: (arg0_tier: 0 | 1 | 2) => void
  on_hover_country?: (arg0_c: any) => void
  on_hover_raster_data_change?: (arg0_has_data: boolean) => void
  pending_pointer_pos_ref: React.MutableRefObject<{ x: number; y: number } | null>
  pending_touch_pos_ref: React.MutableRefObject<{ x: number; y: number } | null>
  sample_pointer_at: (arg0_x: number, arg1_y: number) => void
  set_cursor_pos: (arg0_pos: { x: number; y: number } | null) => void
  set_hovered_city: (arg0_city: any) => void
  set_hovered_city_pos: (arg0_pos: { x: number; y: number } | null) => void
  set_hovered_historical_feature: (arg0_feat: any) => void
  set_inspect_data: (arg0_data: any) => void
  show_tooltips: boolean
  touch_pick_raf_ref: React.MutableRefObject<number | null>
}

/**
 * Hook to manage pointer and touch event orchestration on the outer map container div.
 *
 * @param {UseMapViewerContainerEventsOptions} arg0_options
 *
 * @returns {object}
 */
export function useMapViewerContainerEvents (arg0_options: UseMapViewerContainerEventsOptions) {
  //Convert from parameters
  let countries_mode = arg0_options.countries_mode
  let deck_ref = arg0_options.deck_ref
  let drawing_system = arg0_options.drawing_system
  let hover_raf_ref = arg0_options.hover_raf_ref
  let hovered_city_pos = arg0_options.hovered_city_pos
  let is_drawing = arg0_options.is_drawing
  let is_interacting_ref = arg0_options.is_interacting_ref
  let last_pointer_type_ref = arg0_options.last_pointer_type_ref
  let on_hover_clickable_tier_change = arg0_options.on_hover_clickable_tier_change
  let on_hover_country = arg0_options.on_hover_country
  let on_hover_raster_data_change = arg0_options.on_hover_raster_data_change
  let pending_pointer_pos_ref = arg0_options.pending_pointer_pos_ref
  let pending_touch_pos_ref = arg0_options.pending_touch_pos_ref
  let sample_pointer_at = arg0_options.sample_pointer_at
  let set_cursor_pos = arg0_options.set_cursor_pos
  let set_hovered_city = arg0_options.set_hovered_city
  let set_hovered_city_pos = arg0_options.set_hovered_city_pos
  let set_hovered_historical_feature = arg0_options.set_hovered_historical_feature
  let set_inspect_data = arg0_options.set_inspect_data
  let show_tooltips = arg0_options.show_tooltips
  let touch_pick_raf_ref = arg0_options.touch_pick_raf_ref

  //Function body
  useEffect(() => {
    if (typeof window === 'undefined')
      return

    let handle_visibility_change = () => {
      if (typeof document !== 'undefined' && document.hidden)
        handle_window_reset()
    }

    let handle_window_reset = () => {
      clearStuckControllerState(deck_ref?.current)
      is_interacting_ref.current = false
    }

    let handle_window_touch_end = (arg0_e: TouchEvent) => {
      let e = arg0_e
      if (!e.touches || e.touches.length === 0) {
        clearStuckControllerState(deck_ref?.current)
        is_interacting_ref.current = false
      }
    }

    window.addEventListener('touchend', handle_window_touch_end, { passive: true })
    window.addEventListener('touchcancel', handle_window_reset, { passive: true })
    window.addEventListener('blur', handle_window_reset)
    document.addEventListener('visibilitychange', handle_visibility_change)

    return () => {
      window.removeEventListener('touchend', handle_window_touch_end)
      window.removeEventListener('touchcancel', handle_window_reset)
      window.removeEventListener('blur', handle_window_reset)
      document.removeEventListener('visibilitychange', handle_visibility_change)
    }
  }, [deck_ref, is_interacting_ref])

  let on_pointer_cancel = useCallback((arg0_e: React.PointerEvent<HTMLDivElement>) => {
    let e = arg0_e
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // Ignore pointer release error
    }
    is_interacting_ref.current = false
    if (e.pointerType === 'touch')
      clearStuckControllerState(deck_ref?.current)
    drawing_system.set_dragged_vertex_idx(null)
    drawing_system.dragged_vertex_idx_ref.current = null
    drawing_system.drag_start_pos_ref.current = null
  }, [deck_ref, drawing_system, is_interacting_ref])

  let on_pointer_leave = useCallback(() => {
    if (hover_raf_ref.current !== null) {
      cancelAnimationFrame(hover_raf_ref.current)
      hover_raf_ref.current = null
    }
    pending_pointer_pos_ref.current = null
    set_cursor_pos(null)
    set_hovered_city(null)
    set_hovered_city_pos(null)
    set_hovered_historical_feature(null)
    set_inspect_data(null)
    if (on_hover_clickable_tier_change)
      on_hover_clickable_tier_change(0)
    if (on_hover_raster_data_change)
      on_hover_raster_data_change(false)
    if (countries_mode && on_hover_country)
      on_hover_country(null)
  }, [countries_mode, hover_raf_ref, on_hover_clickable_tier_change, on_hover_country, on_hover_raster_data_change, pending_pointer_pos_ref, set_cursor_pos, set_hovered_city, set_hovered_city_pos, set_hovered_historical_feature, set_inspect_data])

  let on_pointer_move = useCallback((arg0_e: React.PointerEvent<HTMLDivElement>) => {
    let e = arg0_e
    let rect = e.currentTarget.getBoundingClientRect()
    let x = e.clientX - rect.left
    let y = e.clientY - rect.top

    let target_el = e.target as HTMLElement | null
    let is_over_map = target_el ? Boolean(target_el.closest('#deckgl-overlay, #deckgl-overlay-wrapper') || target_el.id === 'dataview-map-container') : true

    if (!is_over_map) {
      if (hover_raf_ref.current !== null) {
        cancelAnimationFrame(hover_raf_ref.current)
        hover_raf_ref.current = null
      }
      pending_pointer_pos_ref.current = null
      set_cursor_pos(null)
      set_hovered_city(null)
      set_hovered_city_pos(null)
      set_hovered_historical_feature(null)
      set_inspect_data(null)
      if (on_hover_clickable_tier_change)
        on_hover_clickable_tier_change(0)
      if (on_hover_raster_data_change)
        on_hover_raster_data_change(false)
      return
    }

    set_cursor_pos({ x, y })

    if (drawing_system.handlePointerMove(e, x, y))
      return

    if (e.pointerType === 'touch' || e.buttons !== 0 || is_interacting_ref.current)
      return

    pending_pointer_pos_ref.current = { x, y }
    if (hover_raf_ref.current !== null)
      return

    hover_raf_ref.current = requestAnimationFrame(() => {
      hover_raf_ref.current = null
      if (is_interacting_ref.current)
        return
      let cur_pos = pending_pointer_pos_ref.current
      if (cur_pos)
        sample_pointer_at(cur_pos.x, cur_pos.y)
    })
  }, [drawing_system, hover_raf_ref, is_interacting_ref, on_hover_clickable_tier_change, on_hover_raster_data_change, pending_pointer_pos_ref, sample_pointer_at, set_cursor_pos, set_hovered_city, set_hovered_city_pos, set_hovered_historical_feature, set_inspect_data])

  let on_pointer_down = useCallback((arg0_e: React.PointerEvent<HTMLDivElement>) => {
    let e = arg0_e
    if (last_pointer_type_ref)
      last_pointer_type_ref.current = e.pointerType || null
    if (e.button !== 0 || is_drawing)
      return
  }, [is_drawing, last_pointer_type_ref])

  let on_pointer_up = useCallback((arg0_e: React.PointerEvent<HTMLDivElement>) => {
    let e = arg0_e
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      // Ignore pointer capture release error
    }
    is_interacting_ref.current = false
    let rect = e.currentTarget.getBoundingClientRect()
    let x = e.clientX - rect.left
    let y = e.clientY - rect.top
    drawing_system.handlePointerUp(e, x, y)
  }, [drawing_system, is_interacting_ref])

  let on_touch_cancel = useCallback((arg0_e: React.TouchEvent<HTMLDivElement>) => {
    let e = arg0_e
    clearStuckControllerState(deck_ref?.current)
    is_interacting_ref.current = false
    if (touch_pick_raf_ref.current !== null) {
      cancelAnimationFrame(touch_pick_raf_ref.current)
      touch_pick_raf_ref.current = null
    }
    pending_touch_pos_ref.current = null
    drawing_system.handleTouchEnd(e)
  }, [deck_ref, drawing_system, is_interacting_ref, pending_touch_pos_ref, touch_pick_raf_ref])

  let on_touch_end = useCallback((arg0_e: React.TouchEvent<HTMLDivElement>) => {
    let e = arg0_e
    if (e.touches.length === 0) {
      clearStuckControllerState(deck_ref?.current)
      is_interacting_ref.current = false
    }
    if (touch_pick_raf_ref.current !== null) {
      cancelAnimationFrame(touch_pick_raf_ref.current)
      touch_pick_raf_ref.current = null
    }
    pending_touch_pos_ref.current = null
    drawing_system.handleTouchEnd(e)
  }, [deck_ref, drawing_system, is_interacting_ref, pending_touch_pos_ref, touch_pick_raf_ref])

  let on_touch_move = useCallback((arg0_e: React.TouchEvent<HTMLDivElement>) => {
    let e = arg0_e
    if (e.touches.length > 1)
      return

    if (drawing_system.handleTouchMove(e))
      return

    if (!show_tooltips)
      return
    let touch = e.touches[0]
    if (!touch)
      return
    let rect = e.currentTarget.getBoundingClientRect()
    let x = touch.clientX - rect.left
    let y = touch.clientY - rect.top
    set_cursor_pos({ x, y })

    pending_touch_pos_ref.current = { x, y }
    if (touch_pick_raf_ref.current !== null)
      return

    touch_pick_raf_ref.current = requestAnimationFrame(() => {
      touch_pick_raf_ref.current = null
      let cur_pos = pending_touch_pos_ref.current
      if (cur_pos)
        sample_pointer_at(cur_pos.x, cur_pos.y)
    })
  }, [drawing_system, pending_touch_pos_ref, sample_pointer_at, set_cursor_pos, show_tooltips, touch_pick_raf_ref])

  let on_touch_start = useCallback((arg0_e: React.TouchEvent<HTMLDivElement>) => {
    let e = arg0_e
    if (last_pointer_type_ref)
      last_pointer_type_ref.current = 'touch'
    if (e.touches.length > 1) {
      if (touch_pick_raf_ref.current !== null) {
        cancelAnimationFrame(touch_pick_raf_ref.current)
        touch_pick_raf_ref.current = null
      }
      pending_touch_pos_ref.current = null
      return
    }

    if (!show_tooltips || is_drawing)
      return
    let touch = e.touches[0]
    if (!touch)
      return
    let rect = e.currentTarget.getBoundingClientRect()
    let x = touch.clientX - rect.left
    let y = touch.clientY - rect.top
    set_cursor_pos({ x, y })

    pending_touch_pos_ref.current = { x, y }
    if (touch_pick_raf_ref.current !== null) {
      cancelAnimationFrame(touch_pick_raf_ref.current)
      touch_pick_raf_ref.current = null
    }
    touch_pick_raf_ref.current = requestAnimationFrame(() => {
      touch_pick_raf_ref.current = null
      let cur_pos = pending_touch_pos_ref.current
      if (cur_pos)
        sample_pointer_at(cur_pos.x, cur_pos.y)
    })
  }, [hovered_city_pos, is_drawing, last_pointer_type_ref, pending_touch_pos_ref, sample_pointer_at, set_cursor_pos, set_hovered_city_pos, show_tooltips, touch_pick_raf_ref])

  //Return statement
  return {
    on_pointer_cancel,
    on_pointer_down,
    on_pointer_leave,
    on_pointer_move,
    on_pointer_up,
    on_touch_cancel,
    on_touch_end,
    on_touch_move,
    on_touch_start,
  }
}
