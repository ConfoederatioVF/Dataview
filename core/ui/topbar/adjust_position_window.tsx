/**
 * Standalone draggable & resizable Adjust Position window popped out from the
 * top-right Map Controls toolbar button. Portalled to `document.body` via
 * `DraggableInfoPopup` so it docks cleanly in the top-right flyout rail upon
 * opening (displacing sibling top-right flyouts without occlusion) and floats
 * freely once manually dragged.
 *
 * @module core/ui/topbar/adjust_position_window
 */

import React, { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectionType } from '@framework/geopng/types.ts'
import {
  setTopRightFlyoutDocked,
  setTopRightFlyoutResizing,
  setTopRightFlyoutWidth,
  UI_LAYOUT,
  useTopRightFlyoutRail,
} from '@framework/utils/ui_layout'
import { useUiSurfaceZ } from '@framework/utils/ui_surface_z.ts'
import { DraggableInfoPopup } from '@ui/components/draggable_info_popup'
import { Icon } from '@ui/components/icon'
import { useLocalisation } from '@localisation'
import { AdjustPositionControls } from './fine_tune_position_section'

export interface AdjustPositionWindowProps {
  anchorPos?: { x: number; y: number } | null
  isMobile?: boolean
  isOpen: boolean
  onClose: () => void
  onResetView?: () => void
  projection?: ProjectionType
  topRightClearance?: number
}


/**
 * Mounted inner body for the open Adjust Position window. Unmounting on close
 * naturally resets detached/resized state and releases its top-right rail slot.
 *
 * @param {Omit<AdjustPositionWindowProps, 'isOpen'>} arg0_props
 *
 * @returns {React.ReactPortal}
 */
function AdjustPositionWindowBody (
  arg0_props: Omit<AdjustPositionWindowProps, 'isOpen'>
): React.ReactPortal {
  //Convert from parameters
  let anchor_pos = arg0_props.anchorPos
  let is_mobile = Boolean(arg0_props.isMobile)
  let on_close = arg0_props.onClose
  let on_reset_view = arg0_props.onResetView
  let projection = arg0_props.projection
  let top_right_clearance = arg0_props.topRightClearance ?? UI_LAYOUT.margin

  //Declare local instance variables
  let adjust_surface = useUiSurfaceZ('adjust_position', 38, { bringToFrontOnMount: !is_mobile })
  let [is_detached, set_is_detached] = useState<boolean>(false)
  let is_docked_in_rail = Boolean(!is_mobile && !is_detached)
  let rail = useTopRightFlyoutRail()
  let { t } = useLocalisation()
  let close_label = t.infoPanel.closeWindow || t.settings.close || 'Close'
  let title = t.infoPanel.fineTunePosition || 'Adjust Position'

  //Synchronise docked presence in the horizontal top-right flyout rail before paint
  useLayoutEffect(() => {
    setTopRightFlyoutDocked('adjust_position', is_docked_in_rail)
  }, [is_docked_in_rail])

  //Ensure rail slot, resize state, and width reset cleanly when the window closes
  useLayoutEffect(() => {
    return () => {
      setTopRightFlyoutResizing('adjust_position', false)
      setTopRightFlyoutWidth('adjust_position', UI_LAYOUT.adjustPositionWidth)
      setTopRightFlyoutDocked('adjust_position', false)
    }
  }, [])

  //Function body
  let handle_detach = function () {
    set_is_detached(true)
    setTopRightFlyoutDocked('adjust_position', false)
  }

  let handle_resize_state_change = function (arg0_resizing: boolean) {
    if (!is_detached && !is_mobile)
      setTopRightFlyoutResizing('adjust_position', arg0_resizing)
  }

  let handle_width_change = function (arg0_width: number) {
    if (!is_detached && !is_mobile)
      setTopRightFlyoutWidth('adjust_position', arg0_width)
  }

  let window_header = (
    <div
      onContextMenu={(arg0_e) => arg0_e.stopPropagation()}
      className="flex items-center justify-between gap-2 px-2.5 py-2 border-b border-border bg-card/95 shrink-0"
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <Icon name="my_location" size={15} className="text-foreground shrink-0" />
        <span className="font-bold text-foreground text-sm tracking-tight truncate">
          {title}
        </span>
      </div>
      <button
        id="dataview-adjust-position-close-btn"
        type="button"
        onMouseDown={(arg0_e) => arg0_e.stopPropagation()}
        onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
        onClick={on_close}
        title={close_label}
        aria-label={close_label}
        className="flex items-center justify-center h-[var(--ui-control-height)] w-[var(--ui-control-height)] text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors cursor-pointer shrink-0"
      >
        <Icon name="close" className="text-sm" />
      </button>
    </div>
  )

  let popup = (
    <DraggableInfoPopup
      id="dataview-adjust-position-window"
      anchorPos={anchor_pos}
      defaultWidth={UI_LAYOUT.adjustPositionWidth}
      dockedPosition={is_docked_in_rail ? { right: rail.adjustPositionRight, top: top_right_clearance } : null}
      dockedTransitionDisabled={rail.isResizing}
      minWidth={260}
      minHeight={220}
      minTop={is_mobile ? 54 : UI_LAYOUT.margin}
      maxHeight={620}
      onDetach={handle_detach}
      onFocus={is_docked_in_rail ? adjust_surface.bringToFront : undefined}
      onResizeStateChange={handle_resize_state_change}
      onWidthChange={handle_width_change}
      sidebarWidth={is_mobile ? 0 : 16}
      header={window_header}
      resizable={true}
      zIndex={is_docked_in_rail ? adjust_surface.zIndex : undefined}
    >
      <AdjustPositionControls
        onResetView={on_reset_view}
        projection={projection}
        scrollable={true}
      />
    </DraggableInfoPopup>
  )

  //Return statement
  return createPortal(popup, document.body)
}


/**
 * Renders the draggable, resizable Adjust Position floating window containing Lock Position,
 * Longitude/Latitude/Zoom/Bearing/Pitch controls, and Reset View.
 *
 * @param {AdjustPositionWindowProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let AdjustPositionWindow: React.FC<AdjustPositionWindowProps> = function (
  arg0_props: AdjustPositionWindowProps
): React.ReactElement | null {
  //Convert from parameters
  let is_open = Boolean(arg0_props.isOpen)

  //Guard clauses
  if (!is_open || typeof document === 'undefined')
    return null

  //Return statement
  return (
    <AdjustPositionWindowBody
      anchorPos={arg0_props.anchorPos}
      isMobile={arg0_props.isMobile}
      onClose={arg0_props.onClose}
      onResetView={arg0_props.onResetView}
      projection={arg0_props.projection}
      topRightClearance={arg0_props.topRightClearance}
    />
  )
}

export default AdjustPositionWindow
