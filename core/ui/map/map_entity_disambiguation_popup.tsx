import React, { useEffect, useRef } from 'react'
import type { ProjectionType } from '@framework/geopng/types.ts'
import { getAppViewportSize } from '@framework/utils/mobile_viewport.ts'
import { Icon } from '@ui/components/icon'
import { projectMapCoordinateToScreen } from './map_viewer_anchors.ts'
import type {
  MapDisambiguationCandidate,
  MapDisambiguationState,
} from './map_click_disambiguation.ts'

export interface MapEntityDisambiguationPopupProps {
  deckRef: React.RefObject<any>
  isMobile: boolean
  isTouch?: boolean
  onClose: () => void
  onSelectCandidate: (arg0_candidate: MapDisambiguationCandidate) => void
  projViewStates: Record<string, any>
  projection: ProjectionType
  state: MapDisambiguationState | null
}

/**
 * Map-bound vertical selector popup displayed when clicking/tapping an area with multiple
 * overlapping clickable entities (e.g. settlements, rSNA masks, subadmins, or polities).
 *
 * @param {MapEntityDisambiguationPopupProps} arg0_props
 *
 * @returns {React.ReactElement | null}
 */
export let MapEntityDisambiguationPopup: React.FC<MapEntityDisambiguationPopupProps> = function (arg0_props) {
  //Convert from parameters
  let deck_ref = arg0_props.deckRef
  let is_mobile = arg0_props.isMobile
  let is_touch = Boolean(arg0_props.isTouch || is_mobile)
  let on_close = arg0_props.onClose
  let on_select_candidate = arg0_props.onSelectCandidate
  let proj_view_states = arg0_props.projViewStates
  let projection = arg0_props.projection
  let state = arg0_props.state

  //Hooks
  let interacted_inside_ref = useRef<boolean>(false)
  let mounted_at_ref = useRef<number>(Date.now())
  let popup_ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!state || typeof window === 'undefined')
      return

    interacted_inside_ref.current = false
    mounted_at_ref.current = Date.now()

    let handle_key_down = function (arg0_e: KeyboardEvent) {
      if (arg0_e.key === 'Escape')
        on_close()
    }

    let handle_outside_pointer = function (arg0_e: PointerEvent) {
      let target = arg0_e.target as HTMLElement | null
      if (!target)
        return
      if (popup_ref.current && popup_ref.current.contains(target))
        return
      if (target.closest('#deckgl-overlay') || target.id === 'dataview-map-container')
        return
      on_close()
    }

    window.addEventListener('keydown', handle_key_down)
    document.addEventListener('pointerdown', handle_outside_pointer, true)
    return () => {
      window.removeEventListener('keydown', handle_key_down)
      document.removeEventListener('pointerdown', handle_outside_pointer, true)
    }
  }, [state, on_close])

  //Guard clauses
  if (!state || !state.candidates || state.candidates.length < 2)
    return null

  //Project geographic coordinate live so the popup tracks pan/zoom on the map canvas
  let projected_anchor = state.anchorCoord
    ? projectMapCoordinateToScreen({
        coord: state.anchorCoord,
        deck_ref,
        proj_view_states,
        projection,
      })
    : state.anchorScreen

  if (!projected_anchor)
    return null

  //Clamp panel within safe viewport bounds near the clicked map location
  let vp_size = getAppViewportSize()
  let vw = vp_size.width
  let vh = vp_size.height
  let popup_w = is_mobile ? Math.min(290, vw - 24) : 316
  let est_h = Math.min(260, state.candidates.length*(is_touch ? 44 : 38) + 4)
  let min_top = is_mobile ? 56 : 52
  let max_left = Math.max(12, vw - popup_w - 12)
  let max_top = Math.max(min_top, vh - est_h - (is_mobile ? 76 : 24))

  let raw_left = projected_anchor.x + 10
  if (raw_left > max_left)
    raw_left = projected_anchor.x - popup_w - 10
  let left = Math.max(12, Math.min(max_left, Math.round(raw_left)))

  let spans_anchor_x = projected_anchor.x >= left - 4 && projected_anchor.x <= left + popup_w + 4
  let raw_top = spans_anchor_x ? projected_anchor.y + 16 : projected_anchor.y - 12
  if (raw_top > max_top)
    raw_top = spans_anchor_x ? projected_anchor.y - est_h - 16 : projected_anchor.y - est_h - 10
  let top = Math.max(min_top, Math.min(max_top, Math.round(raw_top)))

  //Return statement
  return (
    <div
      ref={popup_ref}
      id="dataview-entity-disambiguation-popup"
      onClick={(arg0_e) => arg0_e.stopPropagation()}
      onMouseDown={(arg0_e) => arg0_e.stopPropagation()}
      onPointerDown={(arg0_e) => arg0_e.stopPropagation()}
      onPointerDownCapture={() => {
        interacted_inside_ref.current = true
      }}
      onTouchStart={(arg0_e) => arg0_e.stopPropagation()}
      onTouchStartCapture={() => {
        interacted_inside_ref.current = true
      }}
      onWheel={(arg0_e) => arg0_e.stopPropagation()}
      style={{
        left: `${left}px`,
        top: `${top}px`,
        width: `${popup_w}px`,
      }}
      className="fixed z-[9000] bg-card/95 backdrop-blur-md border border-border shadow-2xl rounded-none text-foreground font-sans select-none pointer-events-auto animate-in fade-in-0 zoom-in-95 duration-100"
    >
      <div className="max-h-[240px] overflow-y-auto custom-scrollbar divide-y divide-border/40">
        {state.candidates.map((arg0_cand) => (
          <button
            key={arg0_cand.id}
            type="button"
            data-disambiguation-option={arg0_cand.id}
            onClick={(arg0_e) => {
              if (arg0_e.detail > 0 && !interacted_inside_ref.current && (Date.now() - mounted_at_ref.current) < 450) {
                arg0_e.preventDefault()
                arg0_e.stopPropagation()
                return
              }
              on_select_candidate(arg0_cand)
            }}
            className={`w-full flex items-center gap-2 px-2.5 text-left hover:bg-[rgb(200,40,40)]/20 active:bg-[rgb(200,40,40)]/30 transition-colors cursor-pointer touch-manipulation ${
              is_touch ? 'min-h-[40px] py-2' : 'min-h-[32px] py-1.5'
            }`}
          >
            <Icon
              name={arg0_cand.icon}
              className={arg0_cand.kind === 'city' ? 'text-sm text-primary shrink-0' : 'text-sm text-foreground shrink-0'}
            />
            <div className="min-w-0 flex-1 text-xs leading-snug whitespace-normal break-words">
              <span className="text-foreground font-medium">{arg0_cand.displayName}</span>
              <span className="text-muted-foreground"> ({arg0_cand.categoryLabel})</span>
            </div>
          </button>
        ))}
      </div>
    </div>
  )
}

export default MapEntityDisambiguationPopup
