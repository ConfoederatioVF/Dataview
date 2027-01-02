/**
 * Floating drawing-mode HUD banner displaying active polygon-selection prompts
 * and quick Finish/Undo/Cancel controls.
 *
 * Positions cleanly below `MobileNavBar` on mobile viewports (`< 768px`) within
 * the horizontal corridor left of `#dataview-top-right-toolbar`, reporting its
 * rendered height so top-docked legends shift downwards without occlusion.
 *
 * @module core/ui/topbar/drawing_hud_banner
 */

import React, { useLayoutEffect, useRef } from 'react'
import { useLocalisation } from '@localisation'
import { Button } from '@ui/components/button'
import { Icon } from '@ui/components/icon'

export type DrawingHudMobileAlign = 'center' | 'left' | 'right'

export interface DrawingHudBannerProps {
  drawPointsCount: number
  isEditingShape: boolean
  isMobile: boolean
  mobileAlign?: DrawingHudMobileAlign
  mobileRightOffset?: number
  mobileSlotWidth?: number
  mobileTop?: number
  onCancelDraw?: () => void
  onDeleteLastDrawPoint?: () => void
  onFinishDraw?: () => void
  onHeightChange?: (arg0_height: number) => void
}


/**
 * Renders the floating drawing-mode prompt and action banner for desktop and
 * mobile viewports.
 *
 * @param {DrawingHudBannerProps} arg0_props
 *
 * @returns {React.ReactElement}
 */
export let DrawingHudBanner: React.FC<DrawingHudBannerProps> = function (
  arg0_props: DrawingHudBannerProps
): React.ReactElement {
  //Convert from parameters
  let draw_points_count = arg0_props.drawPointsCount
  let is_editing_shape = Boolean(arg0_props.isEditingShape)
  let is_mobile = Boolean(arg0_props.isMobile)
  let mobile_align = arg0_props.mobileAlign ?? 'center'
  let mobile_right_offset = arg0_props.mobileRightOffset ?? 62
  let mobile_slot_width = arg0_props.mobileSlotWidth ?? 320
  let mobile_top = arg0_props.mobileTop ?? 54
  let on_cancel_draw = arg0_props.onCancelDraw
  let on_delete_last_draw_point = arg0_props.onDeleteLastDrawPoint
  let on_finish_draw = arg0_props.onFinishDraw
  let on_height_change = arg0_props.onHeightChange

  //Declare local instance variables
  let banner_ref = useRef<HTMLDivElement | null>(null)
  let has_wide_actions = is_editing_shape || draw_points_count >= 3
  let is_stacked_mobile = is_mobile && (is_editing_shape || (has_wide_actions && mobile_slot_width < 480))
  let mobile_justify_class: string
  let prompt_text: string
  let { t } = useLocalisation()

  //Function body
  if (is_editing_shape) {
    prompt_text = t.hud.editShapePrompt || 'Drag red squares to adjust shape. Double-tap to delete point.'
  } else if (draw_points_count === 0) {
    prompt_text = t.hud.drawStartPrompt
  } else {
    prompt_text = `${draw_points_count} ${t.mapPanels.historicalBorders.vertices || 'vertices'}`
  }

  if (mobile_align === 'left') {
    mobile_justify_class = 'justify-start'
  } else if (mobile_align === 'right') {
    mobile_justify_class = 'justify-end'
  } else {
    mobile_justify_class = 'justify-center'
  }

  useLayoutEffect(() => {
    if (!on_height_change)
      return
    if (!is_mobile) {
      on_height_change(0)
      return
    }

    let banner_el = banner_ref.current
    if (!banner_el)
      return

    let reportHeight = () => {
      if (!banner_ref.current)
        return
      let next_height = Math.ceil(banner_ref.current.getBoundingClientRect().height)
      on_height_change(next_height)
    }

    reportHeight()

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(reportHeight)
      ro.observe(banner_el)
    }
    window.addEventListener('resize', reportHeight)

    return () => {
      if (ro)
        ro.disconnect()
      window.removeEventListener('resize', reportHeight)
      on_height_change(0)
    }
  }, [draw_points_count, is_editing_shape, is_mobile, is_stacked_mobile, mobile_right_offset, on_height_change, prompt_text])

  let finish_button = draw_points_count >= 3 ? (
    <Button
      size="sm"
      variant="secondary"
      onClick={(arg0_e) => {
        arg0_e.stopPropagation()
        if (on_finish_draw)
          on_finish_draw()
      }}
      className={`h-7 ${is_stacked_mobile ? 'px-2 gap-1' : 'px-3 gap-1.5'} text-xs bg-emerald-600 hover:bg-emerald-500 text-white rounded-none cursor-pointer font-bold flex items-center shadow-xs max-w-full`}
    >
      <Icon name="check" className="text-sm shrink-0" />
      <span className="truncate">{t.hud.finishDraw}</span>
    </Button>
  ) : null

  let undo_button = (draw_points_count > 0 && !is_editing_shape) ? (
    <Button
      size="sm"
      variant="ghost"
      onClick={on_delete_last_draw_point}
      className={`h-7 ${is_stacked_mobile ? 'px-1.5' : 'px-2'} text-xs text-muted-foreground hover:text-foreground hover:bg-muted/40 rounded-none cursor-pointer flex items-center gap-1 max-w-full`}
      title={t.hud.deleteLastPoint}
      aria-label={t.hud.deleteLastPoint}
    >
      <Icon name="undo" className="text-xs shrink-0" />
      <span className="truncate">{t.hud.undo}</span>
    </Button>
  ) : null

  let cancel_button = (
    <Button
      size="icon"
      variant="ghost"
      onClick={on_cancel_draw}
      className="h-7 w-7 p-0 text-red-400 hover:text-red-300 hover:bg-red-500/10 rounded-none cursor-pointer flex items-center justify-center shrink-0"
      title={t.hud.cancel}
      aria-label={t.hud.cancel}
    >
      <Icon name="close" className="text-sm" />
    </Button>
  )

  let banner_body = is_stacked_mobile ? (
    <div
      ref={banner_ref}
      id="dataview-drawing-hud-banner"
      onClick={(arg0_e) => arg0_e.stopPropagation()}
      onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
      onTouchStart={(arg0_e) => arg0_e.stopPropagation()}
      className="pointer-events-auto bg-card/95 backdrop-blur-md border border-[rgb(200,40,40)] shadow-2xl py-1.5 px-2.5 flex flex-col gap-1.5 text-[var(--body-font-size)] font-sans select-none w-full max-w-full"
    >
      <div className="flex items-center justify-between gap-2 min-w-0 w-full">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <div className="w-5 h-5 flex items-center justify-center shrink-0">
            <Icon name="edit" className="text-sm text-[rgb(200,40,40)]" />
          </div>
          <span className="font-semibold text-foreground text-xs leading-snug break-words">
            {prompt_text}
          </span>
        </div>
        <div className="flex items-center border-l border-border pl-2 shrink-0">
          {cancel_button}
        </div>
      </div>

      {(finish_button || undo_button) && (
        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-border/70 min-w-0 max-w-full">
          {finish_button}
          {undo_button}
        </div>
      )}
    </div>
  ) : (
    <div
      ref={banner_ref}
      id="dataview-drawing-hud-banner"
      onClick={(arg0_e) => arg0_e.stopPropagation()}
      onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
      onTouchStart={(arg0_e) => arg0_e.stopPropagation()}
      className={is_mobile
        ? 'pointer-events-auto bg-card/95 backdrop-blur-md border border-[rgb(200,40,40)] shadow-2xl py-1.5 px-2.5 flex items-center gap-2 text-[var(--body-font-size)] font-sans select-none w-fit max-w-full'
        : 'absolute top-3 left-1/2 -translate-x-1/2 z-40 pointer-events-auto bg-card border border-[rgb(200,40,40)] shadow-2xl py-1.5 px-3.5 flex items-center gap-3 text-[var(--body-font-size)] font-sans select-none w-fit max-w-[calc(100vw-32px)]'
      }
    >
      <div
        className={is_mobile
          ? 'flex items-center gap-1.5 min-w-0 flex-1'
          : 'flex items-center gap-2 min-w-0'
        }
      >
        <div className="w-5 h-5 flex items-center justify-center shrink-0">
          <Icon name="edit" className="text-sm text-[rgb(200,40,40)]" />
        </div>
        <span
          className={is_mobile
            ? 'font-semibold text-foreground text-xs leading-snug break-words'
            : 'font-semibold text-foreground whitespace-nowrap truncate text-xs'
          }
        >
          {prompt_text}
        </span>
      </div>

      <div
        className={is_mobile
          ? 'flex items-center gap-1 border-l border-border pl-2 shrink-0 max-w-full'
          : 'flex items-center gap-1.5 border-l border-border pl-2.5 shrink-0'
        }
      >
        {finish_button}
        {undo_button}
        {cancel_button}
      </div>
    </div>
  )

  //Return statement
  if (is_mobile) {
    return (
      <div
        id="dataview-drawing-hud-slot"
        style={{
          left: '8px',
          right: `${mobile_right_offset}px`,
          top: `${mobile_top}px`,
          zIndex: 35,
        }}
        className={`absolute pointer-events-none flex ${mobile_justify_class}`}
      >
        {banner_body}
      </div>
    )
  }

  return banner_body
}

export default DrawingHudBanner
