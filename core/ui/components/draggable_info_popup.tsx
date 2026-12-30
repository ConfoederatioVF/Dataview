import React, { useCallback, useEffect, useRef, useState } from 'react'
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
  embedded?: boolean
  embeddedClassName?: string
  focusPulse?: number
  header?: React.ReactNode
  id?: string
  initialPos?: { x: number; y: number } | null
  maxHeight?: number
  minHeight?: number
  minWidth?: number
  onFocus?: () => void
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
  let embedded = Boolean(props.embedded)
  let embedded_class = props.embeddedClassName || 'w-full text-foreground select-none font-sans'
  let focus_pulse = props.focusPulse ?? 0
  let header = props.header
  let id = props.id
  let initial_pos = props.initialPos
  let max_height = props.maxHeight ?? 540
  let min_height = props.minHeight ?? 200
  let min_width = props.minWidth ?? 300
  let on_focus = props.onFocus
  let resizable = props.resizable !== false
  let sidebar_width = props.sidebarWidth !== undefined ? props.sidebarWidth : 336

  //Declare local instance variables
  let drag_ref = useRef<{
    active: boolean
    currH: number
    currW: number
    currX: number
    currY: number
    initH: number
    initW: number
    initX: number
    initY: number
    startX: number
    startY: number
    type: 'move' | 'resize-e' | 'resize-s' | 'resize-se' | null
  }>({
    active: false,
    currH: 0,
    currW: 0,
    currX: 0,
    currY: 0,
    initH: 0,
    initW: 0,
    initX: 0,
    initY: 0,
    startX: 0,
    startY: 0,
    type: null,
  })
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

  //Pulse highlight briefly when an already-open popup is refocused by clicking on the map
  useEffect(() => {
    if (focus_pulse <= 0)
      return
    set_is_pulsing(true)
    let timer = setTimeout(() => {
      set_is_pulsing(false)
    }, 450)
    return () => clearTimeout(timer)
  }, [focus_pulse])

  //Keep dragged/open popup inside viewport bounds if the browser window resizes
  useEffect(() => {
    if (embedded || typeof window === 'undefined')
      return
    let handle_resize = () => {
      let max_x = Math.max(16, window.innerWidth - 120)
      let max_y = Math.max(48, window.innerHeight - 80)
      set_pos((arg0_prev) => ({
        x: Math.max(12, Math.min(max_x, arg0_prev.x)),
        y: Math.max(48, Math.min(max_y, arg0_prev.y)),
      }))
    }
    window.addEventListener('resize', handle_resize)
    return () => window.removeEventListener('resize', handle_resize)
  }, [embedded])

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
        let max_x = Math.max(16, window.innerWidth - 96)
        let max_y = Math.max(48, window.innerHeight - 64)
        drag.currX = Math.max(8, Math.min(max_x, drag.initX + dx))
        drag.currY = Math.max(48, Math.min(max_y, drag.initY + dy))
      } else if (drag.type === 'resize-e') {
        let max_w = Math.max(min_width, window.innerWidth - drag.initX - 12)
        drag.currW = Math.max(min_width, Math.min(max_w, drag.initW + dx))
      } else if (drag.type === 'resize-s') {
        let max_h = Math.max(min_height, window.innerHeight - drag.initY - 12)
        drag.currH = Math.max(min_height, Math.min(max_h, drag.initH + dy))
      } else if (drag.type === 'resize-se') {
        let max_w = Math.max(min_width, window.innerWidth - drag.initX - 12)
        let max_h = Math.max(min_height, window.innerHeight - drag.initY - 12)
        drag.currW = Math.max(min_width, Math.min(max_w, drag.initW + dx))
        drag.currH = Math.max(min_height, Math.min(max_h, drag.initH + dy))
      }

      if (raf_id === null) {
        raf_id = requestAnimationFrame(() => {
          let el = panel_ref.current
          if (el) {
            if (drag.type === 'move') {
              el.style.left = `${Math.round(drag.currX)}px`
              el.style.top = `${Math.round(drag.currY)}px`
            } else if (drag.type === 'resize-e') {
              el.style.width = `${Math.round(drag.currW)}px`
            } else if (drag.type === 'resize-s') {
              el.style.height = `${Math.round(drag.currH)}px`
              el.style.maxHeight = `${Math.round(drag.currH)}px`
            } else if (drag.type === 'resize-se') {
              el.style.width = `${Math.round(drag.currW)}px`
              el.style.height = `${Math.round(drag.currH)}px`
              el.style.maxHeight = `${Math.round(drag.currH)}px`
            }
          }
          raf_id = null
        })
      }
    }

    let handle_mouse_up = function () {
      let drag = drag_ref.current
      drag.active = false
      if (raf_id !== null) {
        cancelAnimationFrame(raf_id)
        raf_id = null
      }
      if (drag.type === 'move')
        set_pos({ x: Math.round(drag.currX), y: Math.round(drag.currY) })
      else if (drag.type === 'resize-e')
        set_size((arg0_prev) => ({ ...arg0_prev, width: Math.round(drag.currW) }))
      else if (drag.type === 'resize-s')
        set_size((arg0_prev) => ({ ...arg0_prev, height: Math.round(drag.currH) }))
      else if (drag.type === 'resize-se')
        set_size({ height: Math.round(drag.currH), width: Math.round(drag.currW) })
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
  }, [is_interacting, min_height, min_width])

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
      initH: rect.height,
      initW: rect.width,
      initX: rect.left,
      initY: rect.top,
      startX: e.clientX,
      startY: e.clientY,
      type: 'move',
    }
    set_is_interacting(true)
  }

  let handle_resize_start = function (arg0_e: React.MouseEvent, arg1_type: 'resize-e' | 'resize-s' | 'resize-se') {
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
      initH: rect.height,
      initW: rect.width,
      initX: rect.left,
      initY: rect.top,
      startX: arg0_e.clientX,
      startY: arg0_e.clientY,
      type: arg1_type,
    }
    set_is_interacting(true)
  }

  let effective_max_h = size.height
    ? `${size.height}px`
    : ((typeof window !== 'undefined') ? `min(calc(100vh - ${Math.round(pos.y) + 12}px), ${max_height}px)` : `${max_height}px`)

  let drag_cursor = drag_ref.current.type === 'move'
    ? 'move'
    : drag_ref.current.type === 'resize-e'
      ? 'ew-resize'
      : drag_ref.current.type === 'resize-s'
        ? 'ns-resize'
        : 'nwse-resize'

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
        onMouseDown={(arg0_e) => arg0_e.stopPropagation()}
        onMouseDownCapture={() => bringToFront()}
        onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
        onWheel={(arg0_e) => arg0_e.stopPropagation()}
        style={{
          height: size.height ? `${size.height}px` : undefined,
          left: `${Math.round(pos.x)}px`,
          maxHeight: effective_max_h,
          overflow: 'hidden',
          position: 'fixed',
          top: `${Math.round(pos.y)}px`,
          width: `${Math.round(size.width)}px`,
          zIndex: effective_z,
        }}
        className={`flex flex-col bg-card/95 backdrop-blur-md border shadow-2xl text-foreground select-none font-sans pointer-events-auto max-w-[calc(100vw-32px)] max-h-[calc(100vh-64px)] transition-colors duration-150 ${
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
        )}
      </div>
    </>
  )
}

export default DraggableInfoPopup
