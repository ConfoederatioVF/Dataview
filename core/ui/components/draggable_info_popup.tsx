import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { getNextTopZIndex } from '@ui/components/window'
import { useLocalisation } from '@localisation'

export interface DraggableInfoPopupProps {
  anchorPos?: { x: number; y: number } | null
  cascadeIndex?: number
  centerOnScreen?: boolean
  children: React.ReactNode
  className?: string
  defaultHeight?: number
  defaultWidth?: number
  dockedPosition?: { right: number; top: number } | null
  dockedTransitionDisabled?: boolean
  embedded?: boolean
  embeddedClassName?: string
  focusPulse?: number
  header?: React.ReactNode
  id?: string
  initialPos?: { x: number; y: number } | null
  maxHeight?: number
  minHeight?: number
  minTop?: number
  minWidth?: number
  onDetach?: () => void
  onFocus?: () => void
  onResizeStateChange?: (arg0_resizing: boolean) => void
  onWidthChange?: (arg0_width: number) => void
  resizable?: boolean
  sidebarWidth?: number
  zIndex?: number
}

/**
 * Computes initial clamped viewport coordinates { x, y } for a newly opened floating popup
 * with collision avoidance against left sidebar, colourbar legend, mapmodes tray, and timeline.
 *
 * @param {{ x: number; y: number } | null | undefined} arg0_anchor
 * @param {number} arg1_panel_w
 * @param {number} arg2_panel_h
 * @param {number} arg3_sidebar_w
 * @param {number} arg4_cascade_idx
 *
 * @returns {{ x: number; y: number }}
 */
function computeInitialPopupPosition (
  arg0_anchor: { x: number; y: number } | null | undefined,
  arg1_panel_w: number,
  arg2_panel_h: number,
  arg3_sidebar_w: number,
  arg4_cascade_idx: number
): { x: number; y: number } {
  let vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  let vh = typeof window !== 'undefined' ? window.innerHeight : 800
  let min_x = arg3_sidebar_w > 0 ? arg3_sidebar_w + 16 : 20
  let min_y = 60
  let max_x = Math.max(min_x, vw - arg1_panel_w - 60)
  let max_y = Math.max(min_y, vh - arg2_panel_h - 60)
  let tl_rect: DOMRect | null = null

  if (typeof document !== 'undefined') {
    let tray_el = document.getElementById('dataview-mapmodes-tray')
    if (tray_el) {
      let tr = tray_el.getBoundingClientRect()
      if (tr.width > 0 && tr.height > 0 && tr.top < vh - 120)
        max_x = Math.max(min_x, Math.min(max_x, tr.left - arg1_panel_w - 16))
    }
    let tl_el = document.getElementById('dataview-timelinebar-container')
    if (tl_el) {
      let tlr = tl_el.getBoundingClientRect()
      if (tlr.width > 0 && tlr.top > min_y + 180)
        tl_rect = tlr
    }
  }

  let stagger = (arg4_cascade_idx % 8)*28
  let target_x = max_x
  let target_y = min_y

  if (arg0_anchor && Number.isFinite(arg0_anchor.x) && Number.isFinite(arg0_anchor.y)) {
    target_x = arg0_anchor.x
    target_y = arg0_anchor.y
  } else {
    target_x = Math.max(min_x, max_x - stagger)
    target_y = Math.min(max_y, min_y + stagger)
  }

  target_x = Math.max(min_x, Math.min(max_x, Math.round(target_x)))
  if (tl_rect && target_x < tl_rect.right + 4 && (target_x + arg1_panel_w) > tl_rect.left - 4)
    max_y = Math.max(min_y, Math.min(max_y, tl_rect.top - arg2_panel_h - 12))
  target_y = Math.max(min_y, Math.min(max_y, Math.round(target_y)))

  //Return statement
  return { x: target_x, y: target_y }
}


/**
 * Shared floating popup container providing draggable headers, resize handles, viewport clamping,
 * stable screen placement across map pans, and z-index stacking across concurrent entity windows.
 *
 * @param {DraggableInfoPopupProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let DraggableInfoPopup: React.FC<DraggableInfoPopupProps> = function (arg0_props) {
  //Convert from parameters
  let props = arg0_props
  let anchor_pos = props.anchorPos
  let cascade_index = props.cascadeIndex ?? 0
  let center_on_screen = Boolean(props.centerOnScreen)
  let children = props.children
  let class_name = props.className || ''
  let default_height = props.defaultHeight
  let default_width = props.defaultWidth ?? 384
  let docked_position = props.dockedPosition ?? null
  let docked_transition_disabled = Boolean(props.dockedTransitionDisabled)
  let embedded = Boolean(props.embedded)
  let embedded_class = props.embeddedClassName || 'w-full text-foreground select-none font-sans'
  let focus_pulse = props.focusPulse ?? 0
  let header = props.header
  let id = props.id
  let initial_pos = props.initialPos
  let is_docked = Boolean(docked_position)
  let max_height = props.maxHeight ?? 540
  let min_height = props.minHeight ?? 200
  let min_top = props.minTop !== undefined ? props.minTop : 48
  let min_width = props.minWidth ?? 300
  let on_detach = props.onDetach
  let on_focus = props.onFocus
  let on_resize_state_change = props.onResizeStateChange
  let on_width_change = props.onWidthChange
  let resizable = props.resizable !== false
  let sidebar_width = props.sidebarWidth !== undefined ? props.sidebarWidth : 336

  //Declare local instance variables
  let drag_ref = useRef<{
    active: boolean
    currH: number
    currW: number
    currX: number
    currY: number
    detachedDuringDrag: boolean
    dockedRight: number
    initH: number
    initW: number
    initX: number
    initY: number
    startX: number
    startY: number
    type: 'move' | 'resize-e' | 'resize-s' | 'resize-se' | 'resize-sw' | 'resize-w' | null
    wasDocked: boolean
  }>({
    active: false,
    currH: 0,
    currW: 0,
    currX: 0,
    currY: 0,
    detachedDuringDrag: false,
    dockedRight: 0,
    initH: 0,
    initW: 0,
    initX: 0,
    initY: 0,
    startX: 0,
    startY: 0,
    type: null,
    wasDocked: false,
  })
  let on_detach_ref = useRef(on_detach)
  let on_resize_state_change_ref = useRef(on_resize_state_change)
  let on_width_change_ref = useRef(on_width_change)
  let [viewport_w, set_viewport_w] = useState<number>(() => (typeof window !== 'undefined' ? window.innerWidth : 1280))

  useLayoutEffect(() => {
    on_detach_ref.current = on_detach
    on_resize_state_change_ref.current = on_resize_state_change
    on_width_change_ref.current = on_width_change
  }, [on_detach, on_resize_state_change, on_width_change])
  let [internal_z, set_internal_z] = useState<number>(() => props.zIndex ?? getNextTopZIndex())
  let [is_interacting, set_is_interacting] = useState<boolean>(false)
  let [is_pulsing, set_is_pulsing] = useState<boolean>(false)
  let panel_ref = useRef<HTMLDivElement | null>(null)
  let [pos, set_pos] = useState<{ x: number; y: number }>(() => {
    let vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    let vh = typeof window !== 'undefined' ? window.innerHeight : 800
    let init_w = Math.min(default_width, Math.max(280, vw - 32))
    let init_h = default_height !== undefined ? Math.min(default_height, Math.max(240, vh - 96)) : undefined

    if (initial_pos && Number.isFinite(initial_pos.x) && Number.isFinite(initial_pos.y)) {
      let max_x = Math.max(12, vw - init_w - 12)
      let max_y = Math.max(12, vh - min_height - 12)
      return {
        x: Math.max(12, Math.min(max_x, Math.round(initial_pos.x))),
        y: Math.max(12, Math.min(max_y, Math.round(initial_pos.y))),
      }
    }

    if (center_on_screen) {
      let est_h = init_h !== undefined ? init_h : Math.min(max_height, Math.max(240, vh - 96))
      return {
        x: Math.max(16, Math.round((vw - init_w)/2)),
        y: Math.max(48, Math.round((vh - est_h)/2)),
      }
    }

    return computeInitialPopupPosition(anchor_pos, init_w, init_h ?? Math.min(max_height, 440), sidebar_width, cascade_index)
  })
  let [size, set_size] = useState<{ height?: number; width: number }>(() => {
    let vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    let vh = typeof window !== 'undefined' ? window.innerHeight : 800
    let init_w = Math.min(default_width, Math.max(280, vw - 32))
    let init_h = default_height !== undefined ? Math.min(default_height, Math.max(240, vh - 96)) : undefined

    return init_h !== undefined ? { height: init_h, width: init_w } : { width: init_w }
  })
  let { t } = useLocalisation()

  let effective_z = props.zIndex !== undefined ? props.zIndex : internal_z

  let bringToFront = useCallback(() => {
    if (on_focus) {
      on_focus()
    } else {
      let next_z = getNextTopZIndex()
      set_internal_z(next_z)
    }
  }, [on_focus])

  //Pulse highlight briefly and raise to front when an already-open popup is refocused by a trigger button or map click
  useEffect(() => {
    if (focus_pulse <= 0)
      return
    if (props.zIndex === undefined)
      bringToFront()
    set_is_pulsing(true)
    let timer = setTimeout(() => {
      set_is_pulsing(false)
    }, 450)
    return () => clearTimeout(timer)
  }, [bringToFront, focus_pulse, props.zIndex])

  //Keep dragged/docked popup inside viewport bounds if the browser window resizes
  useEffect(() => {
    if (embedded || typeof window === 'undefined')
      return
    let handle_resize = () => {
      set_viewport_w(window.innerWidth)
      if (is_docked)
        return
      let max_x = Math.max(16, window.innerWidth - 120)
      let max_y = Math.max(min_top, window.innerHeight - 80)
      set_pos((arg0_prev) => ({
        x: Math.max(12, Math.min(max_x, arg0_prev.x)),
        y: Math.max(min_top, Math.min(max_y, arg0_prev.y)),
      }))
    }
    window.addEventListener('resize', handle_resize)
    return () => window.removeEventListener('resize', handle_resize)
  }, [embedded, is_docked, min_top])

  //RAF-accelerated drag & resize handler
  useEffect(() => {
    if (!is_interacting || typeof window === 'undefined')
      return

    let raf_id: number | null = null

    let handle_mouse_move = function (arg0_e: MouseEvent) {
      let drag = drag_ref.current
      if (!drag.active)
        return
      let dx = arg0_e.clientX - drag.startX
      let dy = arg0_e.clientY - drag.startY

      if (drag.type === 'move') {
        if (drag.wasDocked && !drag.detachedDuringDrag) {
          if (Math.abs(dx) < 3 && Math.abs(dy) < 3)
            return
          drag.detachedDuringDrag = true
          let max_x_init = Math.max(16, window.innerWidth - 96)
          let max_y_init = Math.max(min_top, window.innerHeight - 64)
          drag.currX = Math.max(8, Math.min(max_x_init, drag.initX + dx))
          drag.currY = Math.max(min_top, Math.min(max_y_init, drag.initY + dy))
          set_pos({ x: Math.round(drag.currX), y: Math.round(drag.currY) })
          if (on_detach_ref.current)
            on_detach_ref.current()
        } else {
          let max_x = Math.max(16, window.innerWidth - 96)
          let max_y = Math.max(min_top, window.innerHeight - 64)
          drag.currX = Math.max(8, Math.min(max_x, drag.initX + dx))
          drag.currY = Math.max(min_top, Math.min(max_y, drag.initY + dy))
        }
      } else if (drag.type === 'resize-e') {
        let max_w = Math.max(min_width, window.innerWidth - drag.initX - 12)
        drag.currW = Math.max(min_width, Math.min(max_w, drag.initW + dx))
      } else if (drag.type === 'resize-w') {
        let max_w = Math.max(min_width, window.innerWidth - drag.dockedRight - 12)
        drag.currW = Math.max(min_width, Math.min(max_w, drag.initW - dx))
      } else if (drag.type === 'resize-s') {
        let max_h = Math.max(min_height, window.innerHeight - drag.initY - 12)
        drag.currH = Math.max(min_height, Math.min(max_h, drag.initH + dy))
      } else if (drag.type === 'resize-se') {
        let max_w = Math.max(min_width, window.innerWidth - drag.initX - 12)
        let max_h = Math.max(min_height, window.innerHeight - drag.initY - 12)
        drag.currW = Math.max(min_width, Math.min(max_w, drag.initW + dx))
        drag.currH = Math.max(min_height, Math.min(max_h, drag.initH + dy))
      } else if (drag.type === 'resize-sw') {
        let max_w = Math.max(min_width, window.innerWidth - drag.dockedRight - 12)
        let max_h = Math.max(min_height, window.innerHeight - drag.initY - 12)
        drag.currW = Math.max(min_width, Math.min(max_w, drag.initW - dx))
        drag.currH = Math.max(min_height, Math.min(max_h, drag.initH + dy))
      }

      if (raf_id === null) {
        raf_id = requestAnimationFrame(() => {
          let el = panel_ref.current
          if (el) {
            if (drag.type === 'move') {
              el.style.right = ''
              el.style.left = `${Math.round(drag.currX)}px`
              el.style.top = `${Math.round(drag.currY)}px`
            } else if (drag.type === 'resize-e' || drag.type === 'resize-w') {
              let rounded_w = Math.round(drag.currW)
              el.style.width = `${rounded_w}px`
              if (on_width_change_ref.current)
                on_width_change_ref.current(rounded_w)
            } else if (drag.type === 'resize-s') {
              el.style.height = `${Math.round(drag.currH)}px`
              el.style.maxHeight = `${Math.round(drag.currH)}px`
            } else if (drag.type === 'resize-se' || drag.type === 'resize-sw') {
              let rounded_w = Math.round(drag.currW)
              el.style.width = `${rounded_w}px`
              el.style.height = `${Math.round(drag.currH)}px`
              el.style.maxHeight = `${Math.round(drag.currH)}px`
              if (on_width_change_ref.current)
                on_width_change_ref.current(rounded_w)
            }
          }
          raf_id = null
        })
      }
    }

    let handle_mouse_up = function () {
      let drag = drag_ref.current
      let was_resize = drag.type !== null && drag.type !== 'move'
      drag.active = false
      if (raf_id !== null) {
        cancelAnimationFrame(raf_id)
        raf_id = null
      }
      if (drag.type === 'move') {
        if (!drag.wasDocked || drag.detachedDuringDrag)
          set_pos({ x: Math.round(drag.currX), y: Math.round(drag.currY) })
      } else if (drag.type === 'resize-e' || drag.type === 'resize-w') {
        let rounded_w = Math.round(drag.currW)
        set_size((arg0_prev) => ({ ...arg0_prev, width: rounded_w }))
        if (on_width_change_ref.current)
          on_width_change_ref.current(rounded_w)
      } else if (drag.type === 'resize-s') {
        set_size((arg0_prev) => ({ ...arg0_prev, height: Math.round(drag.currH) }))
      } else if (drag.type === 'resize-se' || drag.type === 'resize-sw') {
        let rounded_w = Math.round(drag.currW)
        set_size({ height: Math.round(drag.currH), width: rounded_w })
        if (on_width_change_ref.current)
          on_width_change_ref.current(rounded_w)
      }
      if (was_resize && on_resize_state_change_ref.current)
        on_resize_state_change_ref.current(false)
      set_is_interacting(false)
    }

    window.addEventListener('mousemove', handle_mouse_move, { passive: true })
    window.addEventListener('mouseup', handle_mouse_up)
    return () => {
      if (raf_id !== null)
        cancelAnimationFrame(raf_id)
      window.removeEventListener('mousemove', handle_mouse_move)
      window.removeEventListener('mouseup', handle_mouse_up)
    }
  }, [is_interacting, min_height, min_top, min_width])

  if (embedded) {
    return (
      <div id={id} className={embedded_class}>
        {header}
        {children}
      </div>
    )
  }

  let handle_header_mouse_down = function (arg0_e: React.MouseEvent) {
    let e = arg0_e
    if (e.button !== 0)
      return
    let target = e.target as HTMLElement | null
    if (target && target.closest('button, input, a, select, textarea, [data-no-drag="true"]'))
      return
    let el = panel_ref.current
    if (!el)
      return
    e.preventDefault()
    e.stopPropagation()
    bringToFront()
    let rect = el.getBoundingClientRect()
    drag_ref.current = {
      active: true,
      currH: rect.height,
      currW: rect.width,
      currX: rect.left,
      currY: rect.top,
      detachedDuringDrag: false,
      dockedRight: is_docked ? Math.max(12, Math.round(window.innerWidth - rect.right)) : 0,
      initH: rect.height,
      initW: rect.width,
      initX: rect.left,
      initY: rect.top,
      startX: e.clientX,
      startY: e.clientY,
      type: 'move',
      wasDocked: is_docked,
    }
    set_is_interacting(true)
  }

  let handle_resize_start = function (
    arg0_e: React.MouseEvent,
    arg1_type: 'resize-e' | 'resize-s' | 'resize-se' | 'resize-sw' | 'resize-w'
  ) {
    if (!resizable || arg0_e.button !== 0)
      return
    let el = panel_ref.current
    if (!el)
      return
    arg0_e.preventDefault()
    arg0_e.stopPropagation()
    bringToFront()
    let rect = el.getBoundingClientRect()
    drag_ref.current = {
      active: true,
      currH: rect.height,
      currW: rect.width,
      currX: rect.left,
      currY: rect.top,
      detachedDuringDrag: false,
      dockedRight: is_docked ? Math.max(12, Math.round(window.innerWidth - rect.right)) : 0,
      initH: rect.height,
      initW: rect.width,
      initX: rect.left,
      initY: rect.top,
      startX: arg0_e.clientX,
      startY: arg0_e.clientY,
      type: arg1_type,
      wasDocked: is_docked,
    }
    if (on_resize_state_change_ref.current)
      on_resize_state_change_ref.current(true)
    set_is_interacting(true)
  }

  let effective_docked_right = (is_docked && docked_position)
    ? Math.max(12, Math.min(Math.round(docked_position.right), Math.max(12, viewport_w - Math.round(size.width) - 12)))
    : 0
  let effective_top = (is_docked && docked_position) ? Math.round(docked_position.top) : Math.round(pos.y)
  let effective_max_h = size.height
    ? `${size.height}px`
    : ((typeof window !== 'undefined') ? `min(calc(100dvh - ${effective_top + (is_docked ? 24 : 12)}px), ${max_height}px)` : `${max_height}px`)

  let drag_cursor = drag_ref.current.type === 'move'
    ? 'move'
    : (drag_ref.current.type === 'resize-e' || drag_ref.current.type === 'resize-w')
      ? 'ew-resize'
      : drag_ref.current.type === 'resize-s'
        ? 'ns-resize'
        : drag_ref.current.type === 'resize-sw'
          ? 'nesw-resize'
          : 'nwse-resize'

  let position_style: React.CSSProperties = is_docked
    ? {
        height: size.height ? `${size.height}px` : undefined,
        maxHeight: effective_max_h,
        overflow: 'hidden',
        position: 'fixed',
        right: `${effective_docked_right}px`,
        top: `${effective_top}px`,
        width: `${Math.round(size.width)}px`,
        zIndex: effective_z,
      }
    : {
        height: size.height ? `${size.height}px` : undefined,
        left: `${Math.round(pos.x)}px`,
        maxHeight: effective_max_h,
        overflow: 'hidden',
        position: 'fixed',
        top: `${effective_top}px`,
        width: `${Math.round(size.width)}px`,
        zIndex: effective_z,
      }

  let transition_class = (is_docked && !is_interacting && !docked_transition_disabled)
    ? 'transition-[right,border-color,box-shadow] duration-150 ease-out'
    : 'transition-colors duration-150'

  let max_h_class = (is_docked || min_top < 48)
    ? 'max-h-[calc(100dvh-24px)]'
    : 'max-h-[calc(100vh-64px)]'

  //Return statement
  return (
    <>
      {is_interacting && (
        <div
          className="fixed inset-0 z-[99999] select-none"
          style={{ cursor: drag_cursor }}
        />
      )}

      <div
        ref={panel_ref}
        id={id}
        data-floating-popup="true"
        data-docked-popup={is_docked ? 'true' : 'false'}
        onMouseDown={(arg0_e) => arg0_e.stopPropagation()}
        onMouseDownCapture={() => bringToFront()}
        onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
        onWheel={(arg0_e) => arg0_e.stopPropagation()}
        style={position_style}
        className={`flex flex-col bg-card/95 backdrop-blur-md border shadow-2xl text-foreground select-none font-sans pointer-events-auto max-w-[calc(100vw-32px)] ${max_h_class} ${transition_class} ${
          is_pulsing ? 'border-[rgb(200,40,40)] shadow-[0_0_0_1px_rgba(200,40,40,0.45)]' : 'border-border'
        } ${class_name}`}
      >
        {header && (
          <div
            onMouseDown={handle_header_mouse_down}
            className="cursor-move select-none shrink-0 flex items-stretch"
            title={(t.mapPanels as any)?.window?.dragToMove || 'Drag to move window'}
          >
            <div className="flex-1 min-w-0">
              {header}
            </div>
          </div>
        )}

        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {children}
        </div>

        {resizable && (
          is_docked ? (
            <>
              <div
                onMouseDown={(arg0_e) => handle_resize_start(arg0_e, 'resize-w')}
                className="absolute top-0 left-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-[rgb(200,40,40)]/40 transition-colors z-20"
                title={(t.mapPanels as any)?.window?.resizeWindow || 'Resize window'}
              />
              <div
                onMouseDown={(arg0_e) => handle_resize_start(arg0_e, 'resize-s')}
                className="absolute left-0 right-0 bottom-0 h-1.5 cursor-ns-resize hover:bg-[rgb(200,40,40)]/40 transition-colors z-20"
                title={(t.mapPanels as any)?.window?.resizeWindow || 'Resize window'}
              />
              <div
                onMouseDown={(arg0_e) => handle_resize_start(arg0_e, 'resize-sw')}
                className="absolute left-0 bottom-0 w-3 h-3 cursor-nesw-resize hover:bg-[rgb(200,40,40)]/60 transition-colors z-30 flex items-end justify-start p-0.5"
                title={(t.mapPanels as any)?.window?.resizeWindow || 'Resize window'}
              >
                <div className="w-1.5 h-1.5 border-l-2 border-b-2 border-white/50" />
              </div>
            </>
          ) : (
            <>
              <div
                onMouseDown={(arg0_e) => handle_resize_start(arg0_e, 'resize-e')}
                className="absolute top-0 right-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-[rgb(200,40,40)]/40 transition-colors z-20"
                title={(t.mapPanels as any)?.window?.resizeWindow || 'Resize window'}
              />
              <div
                onMouseDown={(arg0_e) => handle_resize_start(arg0_e, 'resize-s')}
                className="absolute left-0 right-0 bottom-0 h-1.5 cursor-ns-resize hover:bg-[rgb(200,40,40)]/40 transition-colors z-20"
                title={(t.mapPanels as any)?.window?.resizeWindow || 'Resize window'}
              />
              <div
                onMouseDown={(arg0_e) => handle_resize_start(arg0_e, 'resize-se')}
                className="absolute right-0 bottom-0 w-3 h-3 cursor-nwse-resize hover:bg-[rgb(200,40,40)]/60 transition-colors z-30 flex items-end justify-end p-0.5"
                title={(t.mapPanels as any)?.window?.resizeWindow || 'Resize window'}
              >
                <div className="w-1.5 h-1.5 border-r-2 border-b-2 border-white/50" />
              </div>
            </>
          )
        )}
      </div>
    </>
  )
}

export default DraggableInfoPopup
