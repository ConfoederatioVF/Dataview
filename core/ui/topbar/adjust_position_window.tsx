/**
 * Standalone draggable & resizable Adjust Position window popped out from the
 * top-right Map Controls toolbar button. Portalled to `document.body` via
 * `DraggableInfoPopup` so it floats freely above the map across all projections.
 *
 * @module core/ui/topbar/adjust_position_window
 */

import React from 'react'
import { createPortal } from 'react-dom'
import type { ProjectionType } from '@framework/geopng/types.ts'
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
}


/**
 * Renders the draggable, resizable Adjust Position floating window containing Lock Position,
 * Longitude/Latitude/Zoom/Bearing/Pitch controls, and Reset View.
 *
 * @param {AdjustPositionWindowProps} arg0_props
 *
 * @returns {React.ReactPortal | null}
 */
export let AdjustPositionWindow: React.FC<AdjustPositionWindowProps> = function (
  arg0_props: AdjustPositionWindowProps
): React.ReactPortal | null {
  //Convert from parameters
  let anchor_pos = arg0_props.anchorPos
  let is_mobile = Boolean(arg0_props.isMobile)
  let is_open = Boolean(arg0_props.isOpen)
  let on_close = arg0_props.onClose
  let on_reset_view = arg0_props.onResetView
  let projection = arg0_props.projection

  //Declare local instance variables
  let { t } = useLocalisation()
  let close_label = t.infoPanel.closeWindow || t.settings.close || 'Close'
  let title = t.infoPanel.fineTunePosition || 'Adjust Position'

  //Guard clauses
  if (!is_open || typeof document === 'undefined')
    return null

  //Function body
  let window_header = (
    <div
      onContextMenu={(arg0_e) => arg0_e.stopPropagation()}
      className="flex items-center justify-between gap-2 px-2.5 py-2 border-b border-border bg-card/95 shrink-0"
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <Icon name="my_location" size={15} className="text-primary shrink-0" />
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
      defaultWidth={316}
      minWidth={260}
      minHeight={220}
      maxHeight={620}
      sidebarWidth={is_mobile ? 0 : 16}
      header={window_header}
      resizable={true}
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

export default AdjustPositionWindow
